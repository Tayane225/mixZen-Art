"""The HTTP surface: one process, one worker, one analysis at a time.

Three things here are not negotiable, and each of them is a bug that unit tests
would pass straight over.

ONE PROCESS, ONE WORKER. The model handles are lru_cache process-globals, so a
second uvicorn worker means a second 776MB CLAP and a second warm-up on a
machine with 16GB and two cores.

async def, NOT def. Declaring the endpoint `def` would hand it to starlette's
forty-thread pool, which would cheerfully run forty analyses at once on two
cores and make every one of them time out. The analysis goes to a
max_workers=1 executor instead, which also keeps the event loop free so
/healthz still answers while a nineteen-second analysis is running.

FLUSHED, NOT BUFFERED. Each event is yielded as its own chunk the moment it
exists. Collect them and return the list and every assertion still passes -
the client just receives four events simultaneously at t+19s instead of one at
t+0.5s, three at t+10s and so on. That is a correct answer at the wrong time,
and it silently destroys the only thing standing between the user and a
nineteen-second blank screen.
"""

from __future__ import annotations

import asyncio
import logging
import time
from collections.abc import AsyncGenerator, AsyncIterator, Callable, Iterator
from concurrent.futures import ThreadPoolExecutor
from contextlib import asynccontextmanager
from typing import TYPE_CHECKING

from fastapi import FastAPI, Request, Response
from fastapi.responses import JSONResponse, StreamingResponse
from starlette.datastructures import UploadFile
from starlette.formparsers import MultiPartException, MultiPartParser

from rhythm import profile_cache
from rhythm.service import warmup
from rhythm.service.state import AdmissionGate, ServiceState
from rhythm.service.wire import (
    AnalysisEvent,
    AnalysisFn,
    AnalysisRejection,
    BeatsEvent,
    Busy,
    CachedAnalysis,
    DecodedEvent,
    DoneEvent,
    ErrorEvent,
    Excerpt,
    GrooveEvent,
    Health,
    Measurement,
    Readiness,
    Taxonomy,
    WarmupFn,
    ndjson_line,
    replay_events,
)
from rhythm.version import ANALYZER_VERSION

if TYPE_CHECKING:
    from starlette.datastructures import FormData

logger = logging.getLogger("rhythm.service")

NDJSON_MEDIA_TYPE = "application/x-ndjson"

# A ceiling on the request body, checked as the bytes arrive rather than after
# starlette has spooled them: its multipart parser bounds ordinary form fields
# but NOT file parts, so without this a large upload is written to a temporary
# file in full before anything gets to object. 48MB is roughly twenty minutes
# of 320kbps MP3, comfortably past the ten-minute duration limit that decode()
# enforces once the file is actually open.
MAX_UPLOAD_BYTES = 48 * 1024 * 1024

# The field name the web app is expected to use. Any other file part is
# accepted too - see _first_file - because failing a demonstration over a form
# key would be an absurd way to lose.
UPLOAD_FIELD = "file"


class MalformedUpload(Exception):
    """The request was not a multipart form with a file in it.

    Deliberately NOT an AnalysisRejection. Nothing about the user's audio is
    wrong here - the request never carried any - so answering with a
    JobErrorCode would tell them their file had been rejected when it was never
    sent. That is a caller bug, and it gets a 400.
    """


class _UploadTooLarge(Exception):
    """Raised from inside the body stream once the cap is passed.

    Internal: the caller turns it into the AnalysisRejection the user sees, so
    this message only ever reaches the log.
    """

    def __init__(self, seen: int, limit: int) -> None:
        super().__init__(f"upload passed the {limit} byte cap after {seen} bytes")
        self.seen = seen


# ---------------------------------------------------------------------------
# The staged pipeline
# ---------------------------------------------------------------------------


def analyze_streaming(upload: bytes, taxonomy: Taxonomy) -> Iterator[AnalysisEvent]:
    """Run the analysis, yielding each result the moment it exists.

    This deliberately mirrors rhythm.analyze.analyze() stage for stage rather
    than calling it, because analyze() returns one RhythmProfile at the end and
    the whole value of this service is that tempo arrives at ten seconds and the
    name at eighteen. analyze() stays untouched: it is what the eval harness and
    the Modal job run, and a generator would be a worse shape for both.

    The duplication is real and is the price. The rule that keeps the two in
    step is that every measurement decision is IMPORTED from the modules that
    own it - including the widening threshold - so what is repeated here is the
    order of the stages, not the arithmetic.

    Every heavy import is inside this function. Importing this module costs
    milliseconds so that the test suite, `--help` and rehearse.py's argument
    parsing do not pay the 32 seconds that `import rhythm.analyze` costs.
    """
    import numpy as np

    # The widening rule, the meter refinement and the naming step are
    # measurement policy owned by analyze.py and naming.py. Restating them here
    # would let the service and the offline analyser disagree, with neither of
    # them changing.
    from rhythm.analyze import _grid_is_thin, measure_meter, naming_detail
    from rhythm.beats import NoBeatDetectedError, pulses_per_bar, track_beats
    from rhythm.decode import MAX_UPLOAD_DURATION_SEC, UnsupportedAudioError, decode
    from rhythm.embed import embed_audio
    from rhythm.excerpt import EXCERPT_SEC, WIDENED_EXCERPT_SEC, choose_excerpt
    from rhythm.groove import analyze_groove
    from rhythm.models import ANALYSIS_SAMPLE_RATE, RhythmProfile
    from rhythm.naming import GrooveReading, name_rhythm
    from rhythm.rhythm_features import extract_rhythm_structure
    from rhythm.tempo import estimate_tempo
    from rhythm.version import ANALYZER_VERSION

    started = time.monotonic()

    try:
        audio, sr = decode(upload, ANALYSIS_SAMPLE_RATE)
    except UnsupportedAudioError as exc:
        logger.info("decode rejected an upload: %s", exc)
        raise _decode_rejection(exc, MAX_UPLOAD_DURATION_SEC) from exc

    source_duration_sec = audio.size / sr
    start, end = choose_excerpt(audio, sr, EXCERPT_SEC)

    # Sent now, with the excerpt we intend to analyse. The widened retry below
    # can move it, and only the Measurement at the end reports what was finally
    # used - waiting for that certainty would push this event past the beat
    # tracker and cost the user ten seconds of blank screen.
    yield DecodedEvent(
        source_duration_sec=source_duration_sec,
        excerpt=Excerpt(start_sec=start / sr, end_sec=end / sr),
    )

    try:
        grid = track_beats(audio[start:end], sr)
        # Widen ONCE, never in a loop, exactly as analyze() does: if 60 seconds
        # still will not yield a usable grid, the recording is the problem.
        if _grid_is_thin(grid) and end - start < audio.size:
            start, end = choose_excerpt(audio, sr, WIDENED_EXCERPT_SEC)
            grid = track_beats(audio[start:end], sr)
    except NoBeatDetectedError as exc:
        logger.info("beat tracking rejected an upload: %s", exc)
        raise _beats_rejection(exc) from exc

    excerpt = audio[start:end]

    # Checked only after the widened pass has had its turn. A first pass can
    # miss bar lines on a 30s window that a 60s one finds, and rejecting before
    # the retry would refuse recordings the analyser can actually measure.
    if grid.downbeats.size < 2:
        raise AnalysisRejection(
            "no_beat_detected",
            "The analyser found a pulse in that recording but no bar lines, "
            "so it cannot measure the rhythm.",
        )

    tempo = estimate_tempo(grid)
    onsets, meter_reading = measure_meter(excerpt, sr, grid)
    meter = meter_reading.meter
    pulses = pulses_per_bar(grid)
    yield BeatsEvent(
        tempo_bpm=float(tempo.bpm),
        tempo_confidence=float(tempo.confidence),
        meter=meter,  # type: ignore[arg-type]  # refine_meter returns a Meter value typed str
        pulses_per_bar=pulses,
        meter_measured=meter_was_measured(
            beats=int(grid.beats.size),
            downbeats=int(grid.downbeats.size),
            pulses_per_bar=pulses,
        ),
        meter_basis=meter_reading.basis,  # type: ignore[arg-type]
    )

    groove = analyze_groove(excerpt, sr, grid)
    # Clipped once and reused, so the groove event and the profile cannot report
    # different swing for the same recording. RhythmProfile bounds both to
    # [0, 1] and would otherwise reject a marginal value at the very last step.
    swing_ratio = float(np.clip(groove.swing_ratio, 0.0, 1.0))
    syncopation_index = float(np.clip(groove.syncopation_index, 0.0, 1.0))
    fingerprint = groove.fingerprint.tolist()
    yield GrooveEvent(
        groove_fingerprint=fingerprint,
        swing_ratio=swing_ratio,
        syncopation_index=syncopation_index,
    )

    structure = extract_rhythm_structure(
        excerpt,
        sr,
        grid,
        tempo_bpm=tempo.bpm,
        tempo_confidence=tempo.confidence,
        meter=meter,
        meter_basis=meter_reading.basis,
        onsets=onsets,
    )
    embedding = embed_audio(excerpt, sr)

    # One naming step, shared with rhythm.analyze.analyze(): the trained head
    # when there is one, zero-shot otherwise, and in every case a STATE -
    # named, uncertain or unknown - with ranked candidates and an explanation.
    # The heads get the UNCLIPPED swing and syncopation, because that is what
    # they were fitted on; the profile below carries the clipped pair.
    naming = name_rhythm(
        embedding=embedding,
        groove=GrooveReading(
            tempo_bpm=float(tempo.bpm),
            tempo_confidence=float(tempo.confidence),
            meter=meter_reading,
            swing_ratio=float(groove.swing_ratio),
            syncopation_index=float(groove.syncopation_index),
            fingerprint=groove.fingerprint,
        ),
        structure=structure,
        taxonomy=taxonomy,
        head=warmup.load_head(),
    )

    # Phase of the first downbeat relative to the start of the RECORDING. The
    # grid is measured against the excerpt, so the excerpt's own offset has to
    # be added back; downstream this is compared against a 30ms threshold, and
    # an excerpt taken a minute in would otherwise be wrong by a minute.
    downbeat_offset_ms = float((start / sr + grid.downbeats[0]) * 1000.0)

    profile = RhythmProfile(
        analyzer_version=ANALYZER_VERSION,
        tempo_bpm=float(tempo.bpm),
        tempo_confidence=float(tempo.confidence),
        meter=meter,  # type: ignore[arg-type]
        downbeat_offset_ms=downbeat_offset_ms,
        swing_ratio=swing_ratio,
        syncopation_index=syncopation_index,
        groove_fingerprint=fingerprint,
        embedding=embedding.tolist(),
        label=naming.label,
        label_confidence=naming.confidence,
        label_source=naming.source,
        naming=naming_detail(naming, meter_reading),
    )
    yield DoneEvent(
        profile=profile,
        measurement=Measurement(
            source_duration_sec=source_duration_sec,
            analyzed_duration_sec=(end - start) / sr,
            excerpt=Excerpt(start_sec=start / sr, end_sec=end / sr),
            elapsed_ms=int(round((time.monotonic() - started) * 1000)),
            analyzer_version=ANALYZER_VERSION,
            cache_hit=False,
        ),
    )


def meter_was_measured(*, beats: int, downbeats: int, pulses_per_bar: int) -> bool:
    """Whether the meter on the beats event is a measurement or the 4/4 default.

    types.ts defines the field as False "when the tracker found no bar lines and
    the meter is the 4/4 default rather than a measurement", because the UI must
    not draw an assumed meter as though the machine asserted it.

    The first two clauses are the bar-lines test. The third is not redundant,
    and this is the part worth knowing about: detect_meter maps a pulse count to
    a meter through METER_BY_PULSES and falls back to 4/4 for anything not in
    it, so a grid with plenty of bar lines but a pulse count of 1, 8 or 11 still
    yields a DEFAULT 4/4. Without the third clause that case reports
    meterMeasured: true beside an assumed meter - precisely the claim the field
    exists to prevent. It is not hypothetical: a run of the warm-up click track
    produces pulsesPerBar 1 with meter 4/4.

    METER_BY_PULSES is imported here rather than at module scope because
    rhythm.meter reaches numpy through rhythm.beats, and this module must stay
    cheap to import.
    """
    from rhythm.meter import METER_BY_PULSES

    return beats >= 2 and downbeats >= 2 and pulses_per_bar in METER_BY_PULSES


def _decode_rejection(exc: Exception, max_duration_sec: int) -> AnalysisRejection:
    """Sort a decode failure into the codes the contract has for it.

    By exception type: rhythm.decode raises a dedicated subclass for each
    length bound, so rewording a message there can no longer silently turn a
    long file into an "undecodable" one. A too-short file has no code of its
    own in the contract; it is a file with too little pulse to measure, which
    is what no_beat_detected means, and the sentence says why.
    """
    from rhythm.errors import MIN_ANALYSIS_DURATION_SEC, AudioTooLongError, AudioTooShortError

    # The message check is a fallback for errors raised before the typed
    # subclasses existed; every error decode() raises today is typed.
    if isinstance(exc, AudioTooLongError) or (
        not isinstance(exc, AudioTooShortError) and "longer than" in str(exc)
    ):
        minutes = max_duration_sec // 60
        return AnalysisRejection(
            "too_long", f"That recording is longer than the {minutes}-minute limit."
        )
    if isinstance(exc, AudioTooShortError):
        return AnalysisRejection(
            "no_beat_detected",
            f"That recording is too short to measure: at least "
            f"{MIN_ANALYSIS_DURATION_SEC:.0f} seconds of audio are needed.",
        )
    return AnalysisRejection(
        "unsupported_codec", "The analyser could not decode that file as audio."
    )


def _beats_rejection(exc: Exception) -> AnalysisRejection:
    """Silence and an unreadable pulse arrive as the same exception type."""
    if "silent" in str(exc):
        return AnalysisRejection("silent_audio", "That recording is silent.")
    return AnalysisRejection(
        "no_beat_detected", "The analyser found too few beats in that recording to measure it."
    )


# ---------------------------------------------------------------------------
# Reading the upload
# ---------------------------------------------------------------------------


async def _capped(stream: AsyncIterator[bytes], limit: int) -> AsyncGenerator[bytes, None]:
    """The request body, cut off the moment it goes past `limit`.

    The count is over the whole multipart body, envelope included. Being a few
    hundred bytes stricter than a cap on the file alone is the right trade for a
    check that can refuse a two-gigabyte upload after reading 48MB of it rather
    than after writing all two gigabytes to disk.
    """
    seen = 0
    async for chunk in stream:
        seen += len(chunk)
        if seen > limit:
            raise _UploadTooLarge(seen, limit)
        yield chunk


def _first_file(form: FormData) -> UploadFile:
    named = form.get(UPLOAD_FIELD)
    if isinstance(named, UploadFile):
        return named
    for value in form.values():
        if isinstance(value, UploadFile):
            return value
    raise MalformedUpload(f"no file part in the form (expected one named {UPLOAD_FIELD!r})")


async def _read_upload(request: Request, limit: int) -> bytes:
    """The uploaded bytes, or a rejection, without ever holding more than the cap.

    Content-Length is checked first because it is free and rejects the common
    case - a client that knows how big its file is - before a single byte of
    body is read. It is only a hint, so the streaming cap still stands behind it
    for a chunked or lying client.
    """
    declared = request.headers.get("content-length")
    if declared is not None and declared.isdigit() and int(declared) > limit:
        raise AnalysisRejection("too_long", _too_large_message(limit))

    parser = MultiPartParser(request.headers, _capped(request.stream(), limit))
    try:
        form = await parser.parse()
    except _UploadTooLarge as exc:
        raise AnalysisRejection("too_long", _too_large_message(limit)) from exc
    except MultiPartException as exc:
        raise MalformedUpload(str(exc)) from exc

    try:
        data = await _first_file(form).read()
    finally:
        # Releases the spooled temporary files the parser may have opened.
        await form.close()

    if not data:
        raise MalformedUpload("the uploaded file part was empty")
    return data


def _too_large_message(limit: int) -> str:
    megabytes = limit / (1024 * 1024)
    # Megabytes read naturally at the real cap and absurdly at the small ones
    # the tests use ("larger than the 0MB limit"), so the unit follows the size.
    shown = f"{megabytes:.0f}MB" if megabytes >= 1 else f"{limit} bytes"
    return f"That upload is larger than the {shown} limit."


# ---------------------------------------------------------------------------
# Responses
# ---------------------------------------------------------------------------


def _ndjson(events: list[AnalysisEvent]) -> Response:
    """A complete, already-known stream. Used for the two cases that have
    nothing to stage: a rejection found before any work, and a cache hit."""
    return Response(
        content=b"".join(ndjson_line(event) for event in events),
        media_type=NDJSON_MEDIA_TYPE,
        headers={"Cache-Control": "no-store"},
    )


def _rejection_response(rejection: AnalysisRejection) -> Response:
    """A rejected file answers 200 with an error line, not an HTTP error.

    The contract says the LAST line of the stream is the error event, so a
    client that reads NDJSON has exactly one code path for "your file cannot be
    analysed" whether the reason was found before decoding or during it. HTTP
    statuses are reserved here for problems that are not about the file: 400 for
    a malformed request, 429 for busy, 503 for not ready.
    """
    return _ndjson([ErrorEvent(code=rejection.code, message=rejection.message)])


def _not_ready_response(state: ServiceState, *, busy: bool) -> Response:
    """503, with the readiness body so one request answers "why not" as well.

    Retry-After only while warming: after a failed warm-up there is nothing to
    wait for, and telling an operator to come back in a minute would send them
    away from the message that explains what to fix.
    """
    readiness = state.readiness(busy=busy)
    headers = {}
    if readiness.status == "warming":
        remaining = readiness.warmup_expected_sec - readiness.warmup_elapsed_sec
        headers["Retry-After"] = str(max(1, int(remaining) + 1))
    return JSONResponse(
        content=readiness.model_dump(by_alias=True), status_code=503, headers=headers
    )


def _busy_response(state: ServiceState, gate: AdmissionGate) -> Response:
    retry_after = state.retry_after_sec(queue_depth=gate.queue_depth)
    body = Busy(
        message=(
            "The analyser is already measuring another recording and one more is "
            "queued behind it. Try again shortly."
        ),
        retry_after_sec=retry_after,
    )
    return JSONResponse(
        content=body.model_dump(by_alias=True),
        status_code=429,
        headers={"Retry-After": str(retry_after)},
    )


# ---------------------------------------------------------------------------
# The app
# ---------------------------------------------------------------------------


def create_app(
    *,
    run_analysis: AnalysisFn | None = None,
    run_warmup: WarmupFn | None = None,
    state: ServiceState | None = None,
    gate: AdmissionGate | None = None,
    max_upload_bytes: int = MAX_UPLOAD_BYTES,
) -> FastAPI:
    """Build the service.

    Both slow things are injectable, and the tests replace both. That is what
    lets the suite exercise readiness, admission and the wire format in a couple
    of seconds without ever constructing CLAP - and the warm-up default takes
    the analysis function as an argument precisely so that what warm-up
    exercises is provably the same function the endpoint calls.
    """
    analysis: AnalysisFn = run_analysis if run_analysis is not None else analyze_streaming
    warm: WarmupFn = run_warmup if run_warmup is not None else (lambda: warmup.run_warmup(analysis))
    service_state = state if state is not None else ServiceState()
    admission = gate if gate is not None else AdmissionGate()

    # max_workers=1 is the second half of the concurrency guarantee. The
    # semaphore stops requests piling up; this stops the ones that get through
    # from ever overlapping, and gives every analysis the same two cores.
    executor = ThreadPoolExecutor(max_workers=1, thread_name_prefix="rhythm-analysis")

    @asynccontextmanager
    async def lifespan(_: FastAPI) -> AsyncIterator[None]:
        service_state.warmup_started()
        loop = asyncio.get_running_loop()
        # Warm-up runs on the analysis executor, not on the loop: /readyz and
        # /healthz have to keep answering throughout the seventy-five seconds it
        # takes, which is the whole reason they exist.
        app.state.warmup_future = loop.run_in_executor(executor, _warmup_worker, loop)
        try:
            yield
        finally:
            # wait=False so shutdown is not held up by a queued job. A warm-up
            # or analysis already running still has to finish - a thread cannot
            # be interrupted - so Ctrl+C during warm-up takes as long as the
            # warm-up had left.
            executor.shutdown(wait=False, cancel_futures=True)

    def _warmup_worker(loop: asyncio.AbstractEventLoop) -> None:
        try:
            taxonomy = warm()
        except Exception as exc:
            # Every failure is caught, including the ones nobody predicted. A
            # warm-up that takes the process down leaves the operator with a
            # dead port and no explanation; one that survives can be asked what
            # happened, and /readyz answers "failed" with this sentence.
            logger.exception("warm-up failed")
            loop.call_soon_threadsafe(service_state.warmup_failed, _one_sentence(exc))
        else:
            logger.info("warm-up finished; %d rhythm families loaded", len(taxonomy))
            # The naming path rides on /readyz because both of its values are
            # working states that look identical from outside: a service whose
            # trained head failed to load still starts, still answers, and still
            # names rhythms - just not with the model somebody trained.
            loop.call_soon_threadsafe(
                service_state.warmup_succeeded, taxonomy, warmup.naming_path_detail()
            )

    def _analysis_worker(
        loop: asyncio.AbstractEventLoop,
        queue: asyncio.Queue[AnalysisEvent | None],
        upload: bytes,
        taxonomy: Taxonomy,
        key: str,
    ) -> None:
        """Run one analysis on the worker thread, posting events back to the loop."""
        seen: dict[str, AnalysisEvent] = {}

        def emit(event: AnalysisEvent | None) -> None:
            try:
                loop.call_soon_threadsafe(queue.put_nowait, event)
            except RuntimeError:
                # The loop is closed: the process is shutting down mid-analysis
                # and there is nobody left to read the stream. Not an error.
                logger.debug("dropping an event: the event loop has closed")

        try:
            for event in analysis(upload, taxonomy):
                seen[event.stage] = event
                emit(event)
        except AnalysisRejection as exc:
            emit(ErrorEvent(code=exc.code, message=exc.message))
        except Exception as exc:
            # An unhandled exception here would end the stream with no final
            # line at all, and the client would wait out its own timeout with no
            # idea why. Everything becomes an infra_failure event instead, with
            # the traceback in the log where it is useful.
            logger.exception("analysis failed")
            emit(
                ErrorEvent(
                    code="infra_failure",
                    message=(
                        f"The analyser failed while measuring this recording "
                        f"({type(exc).__name__}); the server log has the detail."
                    ),
                )
            )
        else:
            _remember(loop, key, seen)
        finally:
            emit(None)

    def _remember(
        loop: asyncio.AbstractEventLoop, key: str, seen: dict[str, AnalysisEvent]
    ) -> None:
        """Store a complete run, and record how long it took.

        Incomplete runs are simply not stored. A pipeline that skipped a stage
        would produce a cache entry that could not be replayed faithfully, and
        an unstored analysis costs nineteen seconds next time - which is the
        price of doing it properly, not a failure.
        """
        decoded, beats = seen.get("decoded"), seen.get("beats")
        groove, done = seen.get("groove"), seen.get("done")
        if not (
            isinstance(decoded, DecodedEvent)
            and isinstance(beats, BeatsEvent)
            and isinstance(groove, GrooveEvent)
            and isinstance(done, DoneEvent)
        ):
            return

        loop.call_soon_threadsafe(service_state.record_analysis, done.measurement.elapsed_ms / 1000)
        # Written from the worker thread on purpose: it is disk I/O, and the
        # event loop is busy delivering this analysis's last line.
        profile_cache.store(
            key, CachedAnalysis(decoded=decoded, beats=beats, groove=groove, done=done)
        )

    app = FastAPI(
        title="mixZen rhythm analyser",
        version=_analyzer_version(),
        lifespan=lifespan,
    )
    app.state.service_state = service_state
    app.state.gate = admission

    @app.get("/healthz")
    async def healthz() -> Health:
        """Liveness. No dependencies, never gated, answerable mid-analysis.

        It touches nothing that an analysis holds, so a reply proves the process
        is up and the event loop is not blocked - which is exactly the question
        that matters while an analysis is running.
        """
        return Health(ok=True)

    @app.get("/readyz")
    async def readyz() -> Readiness:
        return service_state.readiness(busy=admission.busy)

    @app.post("/analyze")
    async def analyze(request: Request) -> Response:
        if service_state.status != "ready":
            return _not_ready_response(service_state, busy=admission.busy)

        taxonomy = service_state.taxonomy
        if taxonomy is None:  # unreachable while ready; here so it cannot rot
            return _not_ready_response(service_state, busy=admission.busy)

        try:
            upload = await _read_upload(request, max_upload_bytes)
        except AnalysisRejection as rejection:
            return _rejection_response(rejection)
        except MalformedUpload as exc:
            return JSONResponse(content={"detail": str(exc)}, status_code=400)

        # Hashing and reading a stored analysis costs a few milliseconds, so it
        # happens inline rather than on the executor - and BEFORE admission, so
        # a rehearsed file answers instantly even while another analysis has the
        # slot. It uses no CPU worth queueing for.
        key = profile_cache.cache_key(upload, taxonomy, warmup.naming_identity())
        cached = profile_cache.load(key)
        if cached is not None:
            return _ndjson(replay_events(cached))

        if not admission.admit():
            return _busy_response(service_state, admission)

        # From here to add_done_callback, nothing may raise without giving the
        # slot back: no completion callback exists yet to do it for us. A
        # shutting-down executor is the case that really happens.
        await admission.start()
        try:
            queue: asyncio.Queue[AnalysisEvent | None] = asyncio.Queue()
            loop = asyncio.get_running_loop()
            future = loop.run_in_executor(
                executor, _analysis_worker, loop, queue, upload, taxonomy, key
            )
        except BaseException:
            admission.finish()
            raise

        # The slot is released by the WORKER finishing, not by this handler
        # returning: the handler returns immediately and the analysis runs for
        # another nineteen seconds. Hanging it on the future covers the raising
        # analysis and the disconnected client alike, both of which would
        # otherwise leak the slot and wedge the service for the rest of the demo.
        future.add_done_callback(_release(admission))

        return StreamingResponse(
            _drain(queue),
            media_type=NDJSON_MEDIA_TYPE,
            headers={"Cache-Control": "no-store"},
        )

    return app


def _release(gate: AdmissionGate) -> Callable[[asyncio.Future[None]], None]:
    """The completion callback that hands the analysis slot back.

    Typed against asyncio.Future rather than concurrent.futures.Future because
    run_in_executor wraps the executor's future in an asyncio one, and the
    callback therefore runs on the event loop - which is the only thread
    allowed to touch the gate.
    """

    def done(_future: asyncio.Future[None]) -> None:
        gate.finish()

    return done


async def _drain(queue: asyncio.Queue[AnalysisEvent | None]) -> AsyncIterator[bytes]:
    """One event, one chunk, flushed as it arrives. See the module docstring."""
    while True:
        event = await queue.get()
        if event is None:
            return
        yield ndjson_line(event)


def _one_sentence(exc: Exception) -> str:
    """A failure as one line an operator can act on.

    The exception's own message is preferred - TaxonomyUnavailableError's names
    the command that fixes it - and the type is used only when there is nothing
    else to say.
    """
    text = " ".join(str(exc).split())
    return text or f"{type(exc).__name__} with no message."


def _analyzer_version() -> str:
    """`1.1.0` from `rhythm@1.1.0`, for the OpenAPI document's version field."""
    return ANALYZER_VERSION.split("@", 1)[-1]
