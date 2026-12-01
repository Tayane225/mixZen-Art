"""The service, with both slow things replaced by fakes.

Nothing in this module loads a model, and the fixture below is what proves it
rather than what asserts it politely: 776MB of CLAP in a test suite is not a
slow test, it is a suite nobody runs.

The concurrency tests drive real requests through real threads on purpose. The
whole point of the admission gate is what happens when two callers arrive at
once, and a single-threaded test of it would be a test of the arithmetic rather
than of the service.

One test does not use TestClient at all. TestClient reads a streaming response
to completion before returning it, so it can report what the body was but never
when any of it arrived - which makes it blind to the single most important
property of this service. test_each_event_is_flushed_as_its_own_write calls the
ASGI app directly instead, and watches the messages go out.
"""

from __future__ import annotations

import asyncio
import json
import logging
import os
import socket
import subprocess
import sys
import threading
import time
from collections.abc import Callable, Iterator
from concurrent.futures import ThreadPoolExecutor
from contextlib import contextmanager
from pathlib import Path
from typing import Any

import pytest
from starlette.testclient import TestClient

from rhythm import profile_cache
from rhythm.runtime import THREAD_ENV_VARS
from rhythm.service.app import (
    MAX_UPLOAD_BYTES,
    MalformedUpload,
    _beats_rejection,
    _decode_rejection,
    create_app,
    meter_was_measured,
)
from rhythm.service.state import AdmissionGate, ServiceState
from rhythm.service.warmup import (
    EMIT_COMMAND,
    HEAD_PATH_ENV,
    TAXONOMY_PATH_ENV,
    WARMUP_SECONDS,
    TaxonomyUnavailableError,
    click_track_wav,
    head_path,
    load_head,
    load_taxonomy,
    naming_path_detail,
    taxonomy_path,
)
from rhythm.service.wire import AnalysisFn, AnalysisRejection, WarmupFn
from tests.service_fakes import (
    TAXONOMY,
    GatedAnalysis,
    GatedWarmup,
    cached_analysis,
    exploding_analysis,
    rejecting_analysis,
    succeeding_analysis,
    warmup_failing,
    warmup_returning,
)

PACKAGE_ROOT = Path(__file__).resolve().parents[1]

# Anything whose presence means a model, or the machinery to run one, got
# loaded. torch alone costs tens of seconds to import.
HEAVY_MODULES = ("torch", "transformers", "beat_this", "librosa", "rhythm.embed")


# ---------------------------------------------------------------------------
# The guard
# ---------------------------------------------------------------------------


def _clap_load_count() -> int:
    """How many times CLAP has been constructed, WITHOUT importing anything.

    Read through sys.modules rather than by importing rhythm.embed, because
    that import is itself the cost this is here to prove we never pay. Absent
    module means absent model, which is zero.
    """
    module = sys.modules.get("rhythm.embed")
    if module is None:
        return 0
    info: Any = module.load_clap.cache_info()
    return int(info.misses)


@pytest.fixture(scope="session", autouse=True)
def clap_is_never_loaded() -> Iterator[None]:
    """Fail this module if any test in it constructs CLAP.

    Measured as a DELTA rather than as an absolute. Other modules in this suite
    - test_embed.py in particular - legitimately load CLAP, and pytest runs
    them first, so asserting "CLAP is not loaded" would pass or fail on file
    ordering instead of on this module's behaviour.

    Import ordering makes this weaker in a full-suite run than when this file
    runs alone, which is why test_the_service_never_touches_the_model_stack
    asks the same question in a fresh interpreter where the answer cannot be
    contaminated.
    """
    loads_before = _clap_load_count()
    modules_before = set(sys.modules)
    yield
    newly_imported = sorted(
        name
        for name in set(sys.modules) - modules_before
        if any(name == heavy or name.startswith(f"{heavy}.") for heavy in HEAVY_MODULES)
    )
    assert _clap_load_count() == loads_before, (
        "a test in this module constructed CLAP; 776MB and twenty seconds is not something "
        "the fast suite may spend to check an HTTP status code"
    )
    assert newly_imported == [], (
        f"this module caused {newly_imported} to be imported; `import rhythm.analyze` alone "
        "costs 32 seconds, and the service exists precisely so that cost is paid once at "
        "startup rather than by anything that merely touches the service"
    )


# ---------------------------------------------------------------------------
# Helpers
# ---------------------------------------------------------------------------


@pytest.fixture(autouse=True)
def isolated_cache(tmp_path: Path, monkeypatch: pytest.MonkeyPatch) -> Path:
    """Every test gets an empty cache, so a hit is always something this test did."""
    monkeypatch.setenv(profile_cache.CACHE_DIR_ENV, str(tmp_path))
    return tmp_path


@pytest.fixture(autouse=True)
def isolated_head(tmp_path: Path, monkeypatch: pytest.MonkeyPatch) -> Iterator[Path]:
    """No trained head unless the test puts one there. Yields where to put it.

    Two things need isolating. The path, because a real head.joblib left on this
    machine by a training run would otherwise decide what every test in this
    file sees; and load_head's cache, because it is a process global and would
    carry one test's answer into the next.
    """
    path = tmp_path / "head.joblib"
    monkeypatch.setenv(HEAD_PATH_ENV, str(path))
    load_head.cache_clear()
    yield path
    load_head.cache_clear()


class StubPipeline:
    """A fitted sklearn Pipeline, as far as load_head() inspects one.

    A stand-in rather than a trained model because what is under test is the
    inspection, not the arithmetic: fitting a real MLP over 716 features here
    would cost seconds per test and prove nothing this does not.
    """

    def __init__(self, n_features_in: int) -> None:
        self.n_features_in_ = n_features_in

    def predict_proba(self, features: Any) -> Any:
        raise AssertionError("load_head must inspect a head, never run it")


def put_head(monkeypatch: pytest.MonkeyPatch, path: Path, pipeline: object) -> None:
    """Make load_head() find a file at `path` and unpickle `pipeline` from it.

    The file's contents are irrelevant because the unpickling is stubbed; what
    matters is that it exists, since that is the test load_head applies first.
    A bare pipeline is what a legacy (v1) head file unpickles as.
    """
    from rhythm.head import LegacyHead
    from rhythm.service import warmup as warmup_module

    path.write_bytes(b"stands in for a joblib file")
    monkeypatch.setattr(
        warmup_module,
        "load_head_file",
        lambda _path: LegacyHead(pipeline=pipeline, model_id="stub"),
    )


def client_for(
    *,
    run_analysis: AnalysisFn | None = None,
    run_warmup: WarmupFn | None = None,
    state: ServiceState | None = None,
    gate: AdmissionGate | None = None,
    max_upload_bytes: int = MAX_UPLOAD_BYTES,
) -> TestClient:
    app = create_app(
        run_analysis=run_analysis if run_analysis is not None else succeeding_analysis(),
        run_warmup=run_warmup if run_warmup is not None else warmup_returning(),
        state=state,
        gate=gate,
        max_upload_bytes=max_upload_bytes,
    )
    return TestClient(app)


@contextmanager
def ready_client(**kwargs: Any) -> Iterator[TestClient]:
    """A client whose service has already finished warming up.

    Warm-up runs on the executor and reports back through the event loop, so
    "started" is not "finished"; this polls /readyz rather than sleeping.
    """
    with client_for(**kwargs) as client:
        wait_until(
            lambda: client.get("/readyz").json()["status"] == "ready", what="warm-up to finish"
        )
        yield client


def wait_until(predicate: Callable[[], bool], *, what: str, timeout: float = 10.0) -> None:
    deadline = time.monotonic() + timeout
    while time.monotonic() < deadline:
        if predicate():
            return
        time.sleep(0.01)
    raise AssertionError(f"timed out after {timeout}s waiting for {what}")


def upload(data: bytes = b"pretend this is audio", name: str = "track.wav") -> dict[str, Any]:
    return {"file": (name, data, "audio/wav")}


def lines(body: str) -> list[dict[str, Any]]:
    return [json.loads(line) for line in body.splitlines() if line]


def post_audio(client: TestClient, data: bytes = b"pretend this is audio") -> list[dict[str, Any]]:
    response = client.post("/analyze", files=upload(data))
    assert response.status_code == 200, response.text
    return lines(response.text)


# ---------------------------------------------------------------------------
# Readiness
# ---------------------------------------------------------------------------


def test_readiness_reports_warming_before_the_models_are_loaded() -> None:
    """The operator has to be able to tell "not started yet" from "broken".
    A spinner cannot, which is why warm-up publishes progress."""
    warmup = GatedWarmup()
    try:
        with client_for(run_warmup=warmup) as client:
            body = client.get("/readyz").json()
            assert body["status"] == "warming", body
            assert body["warmupExpectedSec"] > 0, (
                "no expected warm-up duration was published, so the UI can only draw a "
                "spinner where it could have drawn a progress bar"
            )
            assert body["detail"] is None
    finally:
        warmup.release.set()


def test_readiness_reports_ready_once_warm_up_finishes() -> None:
    with ready_client() as client:
        body = client.get("/readyz").json()
        assert body["status"] == "ready"
        assert body["busy"] is False
        assert body["lastAnalysisSec"] is None, (
            "an analysis time was reported before any analysis had run"
        )


def test_a_failed_warm_up_leaves_the_process_answering() -> None:
    """A dead process and a broken process look identical to an operator, and
    only one of them can explain itself."""
    with client_for(run_warmup=warmup_failing("taxonomy.json is not where I looked")) as client:
        wait_until(
            lambda: client.get("/readyz").json()["status"] == "failed", what="warm-up to fail"
        )
        body = client.get("/readyz").json()
        assert body["detail"] == "taxonomy.json is not where I looked", body
        assert client.get("/healthz").json() == {"ok": True}, (
            "liveness stopped answering after a failed warm-up; the process is alive and "
            "must say so, or a supervisor will restart it into the same failure forever"
        )


def test_the_warm_up_detail_is_one_line() -> None:
    """It is read in a terminal beside a spinner. A traceback pasted into a
    JSON field is not a detail, it is a wall."""
    with client_for(run_warmup=warmup_failing("first line\nsecond line\n  third")) as client:
        wait_until(
            lambda: client.get("/readyz").json()["status"] == "failed", what="warm-up to fail"
        )
        detail = client.get("/readyz").json()["detail"]
        assert "\n" not in detail and detail == "first line second line third"


def test_analysis_is_refused_while_warming() -> None:
    warmup = GatedWarmup()
    try:
        with client_for(run_warmup=warmup) as client:
            response = client.post("/analyze", files=upload())
            assert response.status_code == 503, response.text
            assert response.json()["status"] == "warming", (
                "the 503 did not say why, so the web app has to make a second request to "
                "find out whether to wait or to give up"
            )
            assert "Retry-After" in response.headers
    finally:
        warmup.release.set()


def test_analysis_is_refused_after_a_failed_warm_up() -> None:
    with client_for(run_warmup=warmup_failing("no taxonomy")) as client:
        wait_until(
            lambda: client.get("/readyz").json()["status"] == "failed", what="warm-up to fail"
        )
        response = client.post("/analyze", files=upload())
        assert response.status_code == 503
        assert "Retry-After" not in response.headers, (
            "a failed warm-up told the caller to come back later; there is nothing to wait "
            "for, and the detail explaining what to fix is what they should be reading"
        )


def test_readiness_is_camel_case_on_the_wire() -> None:
    with ready_client() as client:
        body = client.get("/readyz").json()
    assert set(body) == {
        "status",
        "warmupElapsedSec",
        "warmupExpectedSec",
        "busy",
        "lastAnalysisSec",
        "detail",
    }, f"readiness keys are {sorted(body)}; the web app reads camelCase and only camelCase"


# ---------------------------------------------------------------------------
# The happy path and the wire format
# ---------------------------------------------------------------------------


def test_a_successful_analysis_streams_the_four_documented_stages() -> None:
    with ready_client() as client:
        events = post_audio(client)
    assert [event["stage"] for event in events] == ["decoded", "beats", "groove", "done"]


def test_every_event_is_camel_case() -> None:
    with ready_client() as client:
        events = post_audio(client)
    decoded, beats, groove, done = events
    assert set(decoded) == {"stage", "sourceDurationSec", "excerpt"}
    assert set(decoded["excerpt"]) == {"startSec", "endSec"}
    assert set(beats) == {
        "stage",
        "tempoBpm",
        "tempoConfidence",
        "meter",
        "pulsesPerBar",
        "meterMeasured",
        # rhythm@1.2.0: how the meter was decided (pulse count, additive or
        # compound refinement, or the default), so an inferred 7/8 is never
        # shown as a plain count of beats. Parsed by apps/web/lib/analysis.
        "meterBasis",
    }
    assert set(groove) == {"stage", "grooveFingerprint", "swingRatio", "syncopationIndex"}
    assert set(done) == {"stage", "profile", "measurement"}
    assert set(done["measurement"]) == {
        "sourceDurationSec",
        "analyzedDurationSec",
        "excerpt",
        "elapsedMs",
        "analyzerVersion",
        "cacheHit",
    }


def test_meter_measured_rides_on_the_beats_event_and_not_on_the_profile() -> None:
    """RhythmProfile is mirrored in Zod with extra="forbid". A field added on
    the Python side only would be schema drift that fails on the wire."""
    with ready_client(run_analysis=succeeding_analysis(meter_measured=False)) as client:
        events = post_audio(client)
    beats, done = events[1], events[3]
    assert beats["meterMeasured"] is False
    assert "meterMeasured" not in done["profile"]
    assert "pulsesPerBar" not in done["profile"]


def test_a_defaulted_meter_is_never_reported_as_measured() -> None:
    """The field's whole job, and the case that actually occurs.

    detect_meter falls back to 4/4 for any pulse count it cannot map, so a grid
    with plenty of bar lines but a pulse count of 1 still yields an ASSUMED
    meter. Counting bar lines alone would call that measured and the UI would
    assert a 4/4 nobody measured. A run of the warm-up click track produces
    exactly this: pulsesPerBar 1, meter 4/4.
    """
    from rhythm.meter import METER_BY_PULSES

    assert meter_was_measured(beats=40, downbeats=10, pulses_per_bar=4) is True
    for pulses in (1, 8, 10, 11):
        assert pulses not in METER_BY_PULSES, f"{pulses} now maps to a meter; update this test"
        assert meter_was_measured(beats=40, downbeats=10, pulses_per_bar=pulses) is False, (
            f"a grid with {pulses} pulses per bar was called measured, but detect_meter cannot "
            "map that count and returns the 4/4 default"
        )


@pytest.mark.parametrize(("beats", "downbeats"), [(40, 1), (1, 10), (0, 0)])
def test_a_grid_without_bar_lines_is_never_reported_as_measured(beats: int, downbeats: int) -> None:
    assert meter_was_measured(beats=beats, downbeats=downbeats, pulses_per_bar=4) is False


def test_the_response_is_ndjson() -> None:
    with ready_client() as client:
        response = client.post("/analyze", files=upload())
    assert response.headers["content-type"].startswith("application/x-ndjson")


def test_a_successful_analysis_is_remembered_as_the_time_the_machine_takes() -> None:
    with ready_client(run_analysis=succeeding_analysis(elapsed_ms=19230)) as client:
        post_audio(client)
        wait_until(
            lambda: client.get("/readyz").json()["lastAnalysisSec"] is not None,
            what="the analysis time to be recorded",
        )
        assert client.get("/readyz").json()["lastAnalysisSec"] == pytest.approx(19.2)


# ---------------------------------------------------------------------------
# Flushing
# ---------------------------------------------------------------------------


MULTIPART_BODY = (
    b"--edge\r\n"
    b'Content-Disposition: form-data; name="file"; filename="t.wav"\r\n'
    b"Content-Type: audio/wav\r\n\r\n"
    b"pretend this is audio\r\n"
    b"--edge--\r\n"
)


async def drive_analyze(app: Any, *, on_chunk: Callable[[bytes], None]) -> list[dict[str, Any]]:
    """POST /analyze by calling the ASGI app directly, recording what it sends.

    Not TestClient, because TestClient reads the whole response before handing
    it back: it can see what the body ended up being but never WHEN any of it
    was sent, which is the only question that matters here. This is also the
    level uvicorn works at - one http.response.body message becomes one socket
    write - so an assertion made here is an assertion about the real server.

    `on_chunk` is called with each body chunk as it is sent, which lets a test
    react to a chunk while the analysis behind it is still running.
    """
    inbox: asyncio.Queue[dict[str, Any]] = asyncio.Queue()
    outbox: asyncio.Queue[dict[str, Any]] = asyncio.Queue()
    lifespan = asyncio.ensure_future(
        app({"type": "lifespan", "asgi": {"version": "3.0"}}, inbox.get, outbox.put)
    )
    await inbox.put({"type": "lifespan.startup"})
    await outbox.get()
    for _ in range(1000):
        if app.state.service_state.status == "ready":
            break
        await asyncio.sleep(0.01)

    sent: list[dict[str, Any]] = []
    delivered = False

    async def receive() -> dict[str, Any]:
        nonlocal delivered
        if not delivered:
            delivered = True
            return {"type": "http.request", "body": MULTIPART_BODY, "more_body": False}
        # The client stays connected; without this the app would see a
        # disconnect and could stop for the wrong reason.
        await asyncio.sleep(3600)
        return {"type": "http.disconnect"}

    async def send(message: dict[str, Any]) -> None:
        sent.append(message)
        if message["type"] == "http.response.body" and message.get("body"):
            on_chunk(message["body"])

    await app(
        {
            "type": "http",
            "asgi": {"version": "3.0"},
            "http_version": "1.1",
            "method": "POST",
            "path": "/analyze",
            "raw_path": b"/analyze",
            "query_string": b"",
            "root_path": "",
            "scheme": "http",
            "headers": [
                (b"host", b"testserver"),
                (b"content-type", b"multipart/form-data; boundary=edge"),
                (b"content-length", str(len(MULTIPART_BODY)).encode()),
            ],
            "client": ("test", 1),
            "server": ("testserver", 80),
        },
        receive,
        send,
    )

    await inbox.put({"type": "lifespan.shutdown"})
    await outbox.get()
    await lifespan
    return sent


def test_each_event_is_flushed_as_its_own_write() -> None:
    """The one behaviour a buffered implementation would break while passing
    every other test in this file.

    The analysis pauses after the decoded event and is released only when the
    test SEES that event go out. So the run can only complete if decoded was
    actually sent while the analysis was still paused. Buffer the response and
    the analysis waits for a release that cannot come until it has finished,
    which is a deadlock that ends in an error event instead of a done one.
    """
    analysis = GatedAnalysis(pause_after=1)
    app = create_app(run_analysis=analysis, run_warmup=warmup_returning())

    def release_once_the_first_event_is_out(chunk: bytes) -> None:
        if b'"decoded"' in chunk:
            analysis.release.set()

    try:
        messages = asyncio.run(drive_analyze(app, on_chunk=release_once_the_first_event_is_out))
    finally:
        analysis.release.set()

    assert messages[0]["type"] == "http.response.start"
    chunks = [m["body"] for m in messages if m["type"] == "http.response.body" and m.get("body")]

    assert [json.loads(chunk)["stage"] for chunk in chunks] == [
        "decoded",
        "beats",
        "groove",
        "done",
    ], (
        "the run did not finish, which means the decoded event was not delivered until the "
        "analysis behind it had already produced everything else - the response is buffered"
    )
    assert all(chunk.count(b"\n") == 1 for chunk in chunks), (
        f"an ASGI body message carried more than one event ({chunks}); one write per event is "
        "what makes tempo appear at ten seconds instead of everything at nineteen"
    )


# ---------------------------------------------------------------------------
# Rejections
# ---------------------------------------------------------------------------


@pytest.mark.parametrize(
    ("code", "message"),
    [
        ("unsupported_codec", "The analyser could not decode that file as audio."),
        ("too_long", "That recording is longer than the 10-minute limit."),
        ("silent_audio", "That recording is silent."),
        ("no_beat_detected", "The analyser found too few beats in that recording."),
    ],
)
def test_a_rejected_file_ends_the_stream_with_its_documented_code(code: Any, message: str) -> None:
    """200 with an error line, not an HTTP error status. The contract says the
    LAST line is the error event, so a client has one code path for "your file
    cannot be analysed" whether it was found before decoding or during it."""
    with ready_client(run_analysis=rejecting_analysis(code, message)) as client:
        events = post_audio(client)
    assert events[-1] == {"stage": "error", "code": code, "message": message}


def test_a_failing_analysis_still_ends_the_stream() -> None:
    """Without this the client waits out its own timeout with no idea why."""
    with ready_client(run_analysis=exploding_analysis(RuntimeError("the model fell over"))) as c:
        events = post_audio(c)
    assert events[0]["stage"] == "decoded", "the events produced before the failure were lost"
    assert events[-1]["stage"] == "error"
    assert events[-1]["code"] == "infra_failure"
    assert "RuntimeError" in events[-1]["message"]
    assert "the model fell over" not in events[-1]["message"], (
        "the raw exception text reached the user; the log is where the detail belongs"
    )


def test_an_upload_that_declares_an_over_sized_body_is_refused_before_it_is_read() -> None:
    """Content-Length is free to check and covers the honest client, which is
    almost all of them."""
    with ready_client(max_upload_bytes=4096) as client:
        response = client.post("/analyze", files=upload(b"x" * 8192))
    assert response.status_code == 200
    events = lines(response.text)
    assert events[-1]["stage"] == "error"
    assert events[-1]["code"] == "too_long"
    assert "4096 bytes" in events[-1]["message"], events[-1]["message"]


def test_the_cap_still_holds_when_the_size_is_never_declared() -> None:
    """The gate that actually matters. A chunked upload has no Content-Length,
    and starlette's multipart parser bounds ordinary fields but not file parts,
    so nothing else here would stop a two-gigabyte body being spooled to disk in
    full before anyone objected."""

    def chunks() -> Iterator[bytes]:
        yield (b'--edge\r\nContent-Disposition: form-data; name="file"; filename="t.wav"\r\n\r\n')
        for _ in range(64):
            yield b"x" * 1024
        yield b"\r\n--edge--\r\n"

    with ready_client(max_upload_bytes=4096) as client:
        response = client.post(
            "/analyze",
            content=chunks(),
            headers={"content-type": "multipart/form-data; boundary=edge"},
        )
    assert "content-length" not in {k.lower() for k in response.request.headers}, (
        "httpx declared a length after all, so this test is silently checking the same "
        "gate as the one above rather than the streaming cap"
    )
    events = lines(response.text)
    assert events[-1]["code"] == "too_long", events


def test_the_byte_cap_is_checked_before_any_analysis_runs() -> None:
    """Cheapest gate first: an oversized upload must not reach the beat tracker,
    and must not occupy the single analysis slot while it is refused."""
    calls: list[bytes] = []

    def counting(data: bytes, _taxonomy: Any) -> Iterator[Any]:
        calls.append(data)
        yield from succeeding_analysis()(data, _taxonomy)

    with ready_client(run_analysis=counting, max_upload_bytes=4096) as client:
        client.post("/analyze", files=upload(b"x" * 8192))
        assert calls == [], "an over-sized upload was handed to the analyser anyway"
        assert client.get("/readyz").json()["busy"] is False


def test_a_multipart_form_with_no_file_part_is_a_client_error() -> None:
    """A JobErrorCode here would tell the user their audio was rejected when
    they never sent any. That is the caller's bug, and it gets a 400."""
    body = b'--edge\r\nContent-Disposition: form-data; name="notafile"\r\n\r\nx\r\n--edge--\r\n'
    with ready_client() as client:
        response = client.post(
            "/analyze",
            content=body,
            headers={"content-type": "multipart/form-data; boundary=edge"},
        )
    assert response.status_code == 400, response.text
    assert "stage" not in response.text


def test_a_body_that_is_not_multipart_at_all_is_a_client_error() -> None:
    with ready_client() as client:
        response = client.post("/analyze", data={"notafile": "x"})
    assert response.status_code == 400, response.text


def test_a_file_part_under_any_name_is_accepted() -> None:
    """Losing a demonstration over a form key would be an absurd way to lose."""
    with ready_client() as client:
        response = client.post("/analyze", files={"audio": ("t.wav", b"data", "audio/wav")})
    assert response.status_code == 200
    assert lines(response.text)[-1]["stage"] == "done"


# ---------------------------------------------------------------------------
# The rejection mapping, which is coupled to messages in other modules
# ---------------------------------------------------------------------------


def test_a_long_file_maps_to_too_long_and_anything_else_to_unsupported_codec() -> None:
    from rhythm.errors import AudioTooLongError, UnsupportedAudioError

    long_file = _decode_rejection(AudioTooLongError("audio is 700s, longer than the limit"), 600)
    broken = _decode_rejection(UnsupportedAudioError("could not decode audio: unknown format"), 600)
    assert long_file.code == "too_long"
    assert "10-minute" in long_file.message
    assert broken.code == "unsupported_codec"


def test_a_too_short_file_says_so_rather_than_blaming_the_beat_tracker() -> None:
    """A two-second clip used to reach beat_this and come back as "found only 3
    beats". The contract has no too_short code, so it travels as
    no_beat_detected - with a sentence that names the real reason."""
    from rhythm.errors import AudioTooShortError

    short = _decode_rejection(AudioTooShortError("audio is 1.2s, shorter than the 4s needed"), 600)
    assert short.code == "no_beat_detected"
    assert "too short" in short.message


def test_silence_maps_to_silent_audio_and_a_thin_grid_to_no_beat_detected() -> None:
    assert _beats_rejection(ValueError("audio is silent")).code == "silent_audio"
    assert _beats_rejection(ValueError("found only 2 beats; need at least 4")).code == (
        "no_beat_detected"
    )


def test_decode_still_words_its_errors_the_way_the_mapping_expects() -> None:
    """The weak link in this service, pinned down.

    rhythm.decode raises one exception type for two conditions, so the service
    tells them apart by message. That coupling is invisible from decode.py, and
    a reword there would silently start reporting long recordings as
    undecodable ones. Read as text rather than imported, because importing
    decode costs librosa.
    """
    source = (PACKAGE_ROOT / "rhythm" / "decode.py").read_text(encoding="utf-8")
    # The length bounds are now typed exceptions, which is what the mapping
    # reads. These pin that decode still raises them rather than a bare error.
    assert "raise AudioTooLongError" in source, (
        "rhythm/decode.py no longer raises AudioTooLongError for long files, so "
        "_decode_rejection in rhythm/service/app.py will report them as unsupported_codec."
    )
    assert "raise AudioTooShortError" in source, (
        "rhythm/decode.py no longer raises AudioTooShortError for short files, so "
        "_decode_rejection will blame the codec for a clip that is merely too short."
    )
    beats_source = (PACKAGE_ROOT / "rhythm" / "beats.py").read_text(encoding="utf-8")
    assert "silent" in beats_source, (
        "rhythm/beats.py no longer says 'silent' for silent audio, so _beats_rejection in "
        "rhythm/service/app.py will report silence as no_beat_detected"
    )


# ---------------------------------------------------------------------------
# The cache
# ---------------------------------------------------------------------------


def test_a_first_analysis_is_a_miss_and_the_second_is_a_hit() -> None:
    with ready_client() as client:
        first = post_audio(client, b"the same bytes")
        assert first[-1]["measurement"]["cacheHit"] is False

        second = post_audio(client, b"the same bytes")
        assert second[-1]["measurement"]["cacheHit"] is True, (
            "an identical upload was analysed again; the rehearsed-file cache is the whole "
            "of the demonstration's insurance against a nineteen-second wait"
        )


def test_a_cache_hit_replays_the_same_numbers() -> None:
    """Only cacheHit may differ. Anything else would mean the stored answer is
    not this file's own measurement, and saying cacheHit: true would be false."""
    with ready_client() as client:
        first = post_audio(client, b"the same bytes")
        second = post_audio(client, b"the same bytes")

    assert [event["stage"] for event in second] == ["decoded", "beats", "groove", "done"]
    first[-1]["measurement"]["cacheHit"] = True
    assert second == first


def test_different_bytes_are_not_a_hit() -> None:
    with ready_client() as client:
        post_audio(client, b"one recording")
        second = post_audio(client, b"a different recording")
    assert second[-1]["measurement"]["cacheHit"] is False


def test_a_rejected_file_is_not_cached() -> None:
    with ready_client(run_analysis=rejecting_analysis("silent_audio", "silent")) as client:
        post_audio(client)
        assert list((profile_cache.cache_dir()).glob("*.json")) == [], (
            "a rejection was stored; a later run that could measure the file would be "
            "answered with the refusal instead"
        )


def test_a_cache_hit_does_not_count_as_an_analysis_time() -> None:
    """lastAnalysisSec answers "how long will the next upload take on this
    machine". A fifty-millisecond hit folded in would say the box is thirty
    times faster than it is, minutes before it is demonstrated that it is not."""
    with ready_client() as client:
        post_audio(client, b"rehearsed")
        wait_until(
            lambda: client.get("/readyz").json()["lastAnalysisSec"] is not None,
            what="the analysis time to be recorded",
        )
        before = client.get("/readyz").json()["lastAnalysisSec"]
        post_audio(client, b"rehearsed")
        assert client.get("/readyz").json()["lastAnalysisSec"] == before


def test_a_cached_analysis_written_by_rehearsal_is_served() -> None:
    """What rehearse.py stores the night before is exactly what the service
    reads on the day."""
    stored = cached_analysis()
    with ready_client() as client:
        profile_cache.store(profile_cache.cache_key(b"rehearsed", TAXONOMY), stored)
        events = post_audio(client, b"rehearsed")
    assert events[-1]["measurement"]["cacheHit"] is True
    assert events[-1]["profile"]["tempoBpm"] == stored.done.profile.tempo_bpm


# ---------------------------------------------------------------------------
# Concurrency
# ---------------------------------------------------------------------------


def test_health_answers_while_an_analysis_is_running() -> None:
    """`def` instead of `async def` on the endpoint would hand the analysis to
    starlette's thread pool and this would still pass; blocking the event loop
    is what it catches, and that is the thing that makes the service look dead
    for nineteen seconds at a time."""
    analysis = GatedAnalysis()
    with ready_client(run_analysis=analysis) as client, ThreadPoolExecutor(2) as pool:
        running = pool.submit(client.post, "/analyze", files=upload())
        try:
            assert analysis.started.wait(timeout=10), "the analysis never started"
            health = pool.submit(client.get, "/healthz").result(timeout=10)
            assert health.status_code == 200
            assert health.json() == {"ok": True}
            assert client.get("/readyz").json()["busy"] is True, (
                "readiness reported the service idle while an analysis held the only slot"
            )
        finally:
            analysis.release.set()
        assert running.result(timeout=10).status_code == 200


def test_a_third_concurrent_request_is_refused_with_a_retry_after() -> None:
    """One running, one queued, and the rest told to come back. A third would
    wait about forty seconds on two cores, by which time nobody is watching."""
    analysis = GatedAnalysis()
    gate = AdmissionGate()
    with ready_client(run_analysis=analysis, gate=gate) as client, ThreadPoolExecutor(2) as pool:
        first = pool.submit(client.post, "/analyze", files=upload(b"one"))
        try:
            assert analysis.started.wait(timeout=10), "the first analysis never started"
            second = pool.submit(client.post, "/analyze", files=upload(b"two"))
            wait_until(lambda: gate.queue_depth == 2, what="a second request to queue")

            refused = client.post("/analyze", files=upload(b"three"))
            assert refused.status_code == 429, refused.text
            assert int(refused.headers["Retry-After"]) >= 1
            assert refused.json()["status"] == "busy"
            assert "code" not in refused.json(), (
                "the busy reply carried a JobErrorCode; a client would be entitled to tell "
                "the user their file was rejected, which would be a lie about their audio"
            )
        finally:
            analysis.release.set()
        assert first.result(timeout=15).status_code == 200
        assert second.result(timeout=15).status_code == 200


def test_a_cached_file_is_served_even_while_the_analyser_is_busy() -> None:
    """The lookup costs milliseconds and no CPU, so it happens before admission.
    On the day this is what lets a rehearsed file answer instantly no matter
    what else is running."""
    analysis = GatedAnalysis()
    with ready_client(run_analysis=analysis) as client, ThreadPoolExecutor(1) as pool:
        profile_cache.store(profile_cache.cache_key(b"rehearsed", TAXONOMY), cached_analysis())
        running = pool.submit(client.post, "/analyze", files=upload(b"live"))
        try:
            assert analysis.started.wait(timeout=10), "the analysis never started"
            events = post_audio(client, b"rehearsed")
            assert events[-1]["measurement"]["cacheHit"] is True
        finally:
            analysis.release.set()
        assert running.result(timeout=10).status_code == 200


def test_a_raising_analysis_does_not_leak_the_slot() -> None:
    """The slot is released by the worker finishing, not by the handler
    returning. Released in the wrong place, one failed analysis wedges the
    service for the rest of the demonstration."""
    gate = AdmissionGate()
    with ready_client(run_analysis=exploding_analysis(RuntimeError("boom")), gate=gate) as client:
        for _ in range(3):
            events = post_audio(client)
            assert events[-1]["code"] == "infra_failure"
        wait_until(lambda: gate.queue_depth == 0, what="the slot to be handed back")
        assert client.get("/readyz").json()["busy"] is False


def test_a_rejected_upload_never_takes_the_slot() -> None:
    gate = AdmissionGate()
    with ready_client(run_analysis=rejecting_analysis("silent_audio", "silent"), gate=gate) as c:
        post_audio(c)
        wait_until(lambda: gate.queue_depth == 0, what="the slot to be handed back")


# ---------------------------------------------------------------------------
# The admission gate on its own
# ---------------------------------------------------------------------------


def test_the_gate_admits_two_and_refuses_the_third() -> None:
    async def scenario() -> tuple[bool, bool, bool]:
        gate = AdmissionGate()
        return gate.admit(), gate.admit(), gate.admit()

    assert asyncio.run(scenario()) == (True, True, False)


def test_finishing_makes_room_again() -> None:
    async def scenario() -> bool:
        gate = AdmissionGate(capacity=1)
        gate.admit()
        await gate.start()
        assert gate.admit() is False
        gate.finish()
        return gate.admit()

    assert asyncio.run(scenario()) is True


def test_a_caller_that_gives_up_while_queued_returns_its_place() -> None:
    """A client disconnecting while waiting must not permanently consume one of
    the two places, or the second such client wedges the service for good."""

    async def scenario() -> int:
        gate = AdmissionGate()
        gate.admit()
        await gate.start()

        gate.admit()
        queued = asyncio.ensure_future(gate.start())
        await asyncio.sleep(0)
        queued.cancel()
        with pytest.raises(asyncio.CancelledError):
            await queued

        gate.finish()
        return gate.queue_depth

    assert asyncio.run(scenario()) == 0


# ---------------------------------------------------------------------------
# The taxonomy, which warm-up loads and the cache key hashes
# ---------------------------------------------------------------------------


def test_the_taxonomy_loads_from_the_one_generated_copy() -> None:
    """packages/core/schema/taxonomy.json is generated from the TypeScript
    source and is the only copy. A second list on the Python side would let the
    two disagree about what a rhythm is called."""
    entries = load_taxonomy()
    assert entries, "the taxonomy came back empty"
    assert all(set(entry) == {"slug", "description"} for entry in entries), (
        "load_taxonomy returned keys other than slug and description; the extra ones include "
        "tempo ranges, which are lists, and Taxonomy claims to be a mapping of strings"
    )


def test_the_taxonomy_is_found_from_the_source_file_not_the_working_directory(
    monkeypatch: pytest.MonkeyPatch, tmp_path: Path
) -> None:
    """The service is started from whatever directory the operator happens to be
    in. A cwd-relative path works in development and fails in the room."""
    monkeypatch.chdir(tmp_path)
    assert taxonomy_path().is_absolute()
    assert load_taxonomy()


def test_a_missing_taxonomy_names_the_command_that_regenerates_it(
    monkeypatch: pytest.MonkeyPatch, tmp_path: Path
) -> None:
    """This message is the whole of what the operator has to go on: it arrives
    in /readyz as `detail` after warm-up has failed."""
    monkeypatch.setenv(TAXONOMY_PATH_ENV, str(tmp_path / "not-here.json"))
    with pytest.raises(TaxonomyUnavailableError) as raised:
        load_taxonomy()
    assert EMIT_COMMAND in str(raised.value)
    assert "not-here.json" in str(raised.value)


@pytest.mark.parametrize(
    ("content", "id"),
    [
        ("{ not json", "malformed"),
        ("[]", "empty"),
        ('[{"slug": "x"}]', "no-description"),
        ('[{"description": "x"}]', "no-slug"),
        ('[{"slug": 1, "description": "x"}]', "slug-not-a-string"),
    ],
)
def test_an_unusable_taxonomy_fails_warm_up_rather_than_naming_rhythms_wrong(
    monkeypatch: pytest.MonkeyPatch, tmp_path: Path, content: str, id: str
) -> None:
    path = tmp_path / "taxonomy.json"
    path.write_text(content, encoding="utf-8")
    monkeypatch.setenv(TAXONOMY_PATH_ENV, str(path))
    with pytest.raises(TaxonomyUnavailableError):
        load_taxonomy()


def test_warm_up_runs_the_same_function_the_endpoint_runs(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    """The real warm-up, with only the two thread-pool calls stubbed.

    Warming a code path that merely resembles the endpoint's would leave the
    real one cold while reporting "ready", which is the single failure this
    whole module exists to prevent. Here the analysis function is injected and
    warm-up is not, so what warm-up reaches for is what the endpoint would use.

    configure_torch is stubbed only because it imports torch, and this suite may
    not; the assertion below still pins the fact that it is called, and called
    second.
    """
    configured: list[str] = []
    calls: list[bytes] = []

    def fake_threads() -> int:
        configured.append("threads")
        return 2

    def fake_torch(threads: int | None = None) -> int:
        configured.append("torch")
        return 2

    monkeypatch.setattr("rhythm.runtime.configure_threads", fake_threads)
    monkeypatch.setattr("rhythm.runtime.configure_torch", fake_torch)

    def recording(data: bytes, taxonomy: Any) -> Iterator[Any]:
        calls.append(data)
        yield from succeeding_analysis()(data, taxonomy)

    with TestClient(create_app(run_analysis=recording)) as client:
        wait_until(
            lambda: client.get("/readyz").json()["status"] == "ready", what="warm-up to finish"
        )

    assert configured == ["threads", "torch"], (
        f"warm-up configured {configured}; the environment variables must be capped before "
        "torch loads, because torch reads them exactly once as it does"
    )
    assert len(calls) == 1, "warm-up did not run an analysis at all"
    assert calls[0].startswith(b"RIFF"), (
        "warm-up did not hand real encoded audio to the analyser, so decode() - the first "
        "stage of every request - stays cold until the first upload of the demonstration"
    )


def test_the_warm_up_click_track_is_audio_of_the_expected_shape() -> None:
    """Generated in-process rather than shipped as a fixture, so a startup that
    only needs to be slow cannot instead be one that fails on a missing file."""
    import io

    import soundfile

    from rhythm.models import ANALYSIS_SAMPLE_RATE

    audio, sample_rate = soundfile.read(io.BytesIO(click_track_wav()))
    assert sample_rate == ANALYSIS_SAMPLE_RATE
    assert audio.shape[0] == pytest.approx(WARMUP_SECONDS * ANALYSIS_SAMPLE_RATE, rel=0.01)
    assert float(abs(audio).max()) > 0.1, "the warm-up click track is silent"


# ---------------------------------------------------------------------------
# The trained head, which decides how rhythms get named
# ---------------------------------------------------------------------------


def test_the_head_is_found_from_the_source_file_not_the_working_directory(
    monkeypatch: pytest.MonkeyPatch, tmp_path: Path
) -> None:
    """Same reason as the taxonomy: the service is started from wherever the
    operator happens to be standing."""
    monkeypatch.delenv(HEAD_PATH_ENV)
    monkeypatch.chdir(tmp_path)
    assert head_path().is_absolute()
    # The v2 head written by train/train_real.py wins when it exists; otherwise
    # the legacy v1 file is where the head is looked for.
    assert head_path().name in {"rhythm-head.joblib", "head.joblib"}


def test_no_trained_head_names_rhythms_zero_shot(isolated_head: Path) -> None:
    """The state the service has been in since D1, and a working one. It must
    not be an error, and it must be visible - a missing head is silent."""
    assert not isolated_head.exists()
    assert load_head() is None
    assert "zero-shot" in naming_path_detail()
    assert str(isolated_head) in naming_path_detail(), (
        "the sentence on /readyz does not say WHERE the head was looked for, so an operator "
        "who has just trained one cannot tell whether they put it in the wrong place"
    )


def test_a_corrupt_head_file_is_refused_and_says_so(
    isolated_head: Path, caplog: pytest.LogCaptureFixture
) -> None:
    """The file is produced by a training run somewhere else, so a truncated or
    half-copied one is ordinary rather than exotic."""
    isolated_head.write_bytes(b"this is not a joblib file")

    with caplog.at_level(logging.ERROR, logger="rhythm.service.warmup"):
        assert load_head() is None

    assert str(isolated_head) in caplog.text, (
        "the load failure was swallowed without naming the file, which leaves an operator "
        "with a service that quietly names rhythms the old way and no idea why"
    )


def test_a_head_that_unpickles_as_the_wrong_object_is_refused(
    isolated_head: Path, caplog: pytest.LogCaptureFixture
) -> None:
    """train_from_arrays returns a dict with the model INSIDE it, so dumping the
    result rather than result["model"] is one keystroke away. It unpickles
    perfectly and cannot predict anything."""
    import joblib

    joblib.dump({"macro_f1": 0.71}, isolated_head)

    with caplog.at_level(logging.ERROR, logger="rhythm.service.warmup"):
        assert load_head() is None

    assert "dict" in caplog.text, (
        "the refusal did not say what the file actually held, which is the one fact that "
        "tells the operator they saved the wrong object"
    )


def test_a_head_fitted_on_the_wrong_features_is_refused(
    isolated_head: Path, monkeypatch: pytest.MonkeyPatch, caplog: pytest.LogCaptureFixture
) -> None:
    """train/evaluate.py fits two ablation heads that are narrower than the
    vector this analyser builds. Either would load and then raise on every
    upload, so it is caught once here instead of once per recording. 204 is the
    width of the rhythm_only arm."""
    put_head(monkeypatch, isolated_head, StubPipeline(n_features_in=204))

    with caplog.at_level(logging.ERROR, logger="rhythm.service.warmup"):
        assert load_head() is None

    assert "204" in caplog.text, "the refusal did not report the width that was actually found"


def test_a_usable_head_is_loaded_and_reported(
    isolated_head: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    from rhythm.classify import FEATURE_DIM

    put_head(monkeypatch, isolated_head, StubPipeline(n_features_in=FEATURE_DIM))

    assert load_head() is not None
    assert "trained head" in naming_path_detail()


def test_the_head_is_loaded_once_for_the_whole_process(
    isolated_head: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    """Every analysis asks for it, and reading a model off disk per upload would
    put file I/O on the one path that has nineteen seconds of work already."""
    from rhythm.classify import FEATURE_DIM

    put_head(monkeypatch, isolated_head, StubPipeline(n_features_in=FEATURE_DIM))

    first = load_head()
    assert first is not None
    assert load_head() is first


@pytest.mark.parametrize(
    ("write_head", "expected"),
    [(False, "zero-shot"), (True, "trained head")],
    ids=["zero-shot", "classifier"],
)
def test_readiness_reports_which_naming_path_is_live(
    isolated_head: Path, monkeypatch: pytest.MonkeyPatch, write_head: bool, expected: str
) -> None:
    """Both are working states and they are indistinguishable from outside: a
    service whose head failed to load starts, answers, and names rhythms - just
    not with the model somebody trained. /readyz is where that gets said."""
    if write_head:
        from rhythm.classify import FEATURE_DIM

        put_head(monkeypatch, isolated_head, StubPipeline(n_features_in=FEATURE_DIM))

    with ready_client() as client:
        detail = client.get("/readyz").json()["detail"]

    assert expected in detail, f"/readyz reported {detail!r}, which does not name a naming path"


def test_an_unusable_head_leaves_the_service_analysing(isolated_head: Path) -> None:
    """The point of every refusal above: naming falls back, nothing else does."""
    isolated_head.write_bytes(b"this is not a joblib file")

    with ready_client() as client:
        assert client.get("/readyz").json()["status"] == "ready"
        assert post_audio(client)[-1]["stage"] == "done", (
            "a head that would not load stopped the analyser from measuring anything; the "
            "fallback exists so that a bad model file costs a naming path, not the demo"
        )


# ---------------------------------------------------------------------------
# Import hygiene
# ---------------------------------------------------------------------------


def _probe(source: str) -> str:
    """Ask a question in a fresh interpreter.

    The thread-limit variables are stripped rather than inherited: the point of
    several of these probes is what the child process sets for ITSELF, and a
    developer's exported OMP_NUM_THREADS would answer for it.
    """
    env = {k: v for k, v in os.environ.items() if k not in THREAD_ENV_VARS}
    env["PYTHONPATH"] = str(PACKAGE_ROOT)
    result = subprocess.run(
        [sys.executable, "-c", source],
        env=env,
        capture_output=True,
        text=True,
        check=True,
        cwd=PACKAGE_ROOT,
    )
    return result.stdout.strip()


def test_importing_the_analyser_does_not_pull_in_the_service() -> None:
    """rhythm.analyze is what the eval harness and the Modal job import. FastAPI
    and uvicorn have no business in either, and a stray import here would put
    them in both.

    A subprocess is the only honest way to ask: by the time this suite runs,
    half of everything is already in sys.modules from some other test.
    """
    loaded = _probe(
        "import rhythm.analyze, sys; "
        "print(sorted(n for n in sys.modules if n.startswith('rhythm.service')))"
    )
    assert loaded == "[]", f"importing rhythm.analyze pulled in {loaded}"


def test_the_service_never_touches_the_model_stack() -> None:
    """The claim the session fixture can only partly make, asked where the
    answer cannot be contaminated by test ordering: a whole request served
    through the app, in a fresh interpreter, importing no model."""
    probe = """
import sys
from starlette.testclient import TestClient
from rhythm.service.app import create_app
from tests.service_fakes import succeeding_analysis, warmup_returning

app = create_app(run_analysis=succeeding_analysis(), run_warmup=warmup_returning())
with TestClient(app) as client:
    for _ in range(200):
        if client.get('/readyz').json()['status'] == 'ready':
            break
    assert client.post('/analyze', files={'file': ('t.wav', b'x', 'audio/wav')}).status_code == 200
print(sorted(m for m in ('torch', 'transformers', 'beat_this', 'librosa') if m in sys.modules))
"""
    assert _probe(probe) == "[]", (
        "serving one request loaded part of the model stack; the fast suite would then cost "
        "tens of seconds per run and nobody would run it"
    )


def test_importing_the_app_module_is_cheap() -> None:
    """Every heavy import in the service lives inside a function body. If one
    escapes to module scope, `python -m rhythm.service --help`, the test suite
    and rehearse.py's argument parsing all start paying 32 seconds."""
    loaded = _probe(
        "import rhythm.service.app, sys; "
        "print(sorted(m for m in ('torch', 'numpy', 'librosa', 'transformers') "
        "if m in sys.modules))"
    )
    assert loaded == "[]", f"importing rhythm.service.app pulled in {loaded}"


def test_the_entrypoint_caps_the_thread_pools_before_numpy_loads() -> None:
    """OMP_NUM_THREADS and friends are read exactly once, when the native
    library loads at `import numpy`. Set them afterwards and every later read is
    inert, so the two physical cores get four contending threads."""
    probe = """
import os, sys
import rhythm.service.__main__  # noqa: F401 - importing it is the whole test
print(os.environ.get('OMP_NUM_THREADS'), 'numpy' in sys.modules)
"""
    assert _probe(probe) == "2 False", (
        "the entrypoint either failed to cap the pools or let numpy load first; either way "
        "four compute threads end up contending for two physical cores"
    )


# ---------------------------------------------------------------------------
# Assorted
# ---------------------------------------------------------------------------


def test_liveness_has_no_dependencies() -> None:
    """It must answer before warm-up, during it, and after it fails - it is the
    question "is this process alive", and nothing else."""
    warmup = GatedWarmup()
    try:
        with client_for(run_warmup=warmup) as client:
            assert client.get("/healthz").json() == {"ok": True}
    finally:
        warmup.release.set()


def test_a_malformed_upload_is_not_a_kind_of_analysis_rejection() -> None:
    """If it were, a caller bug would reach the user as a JobErrorCode saying
    their recording had been refused."""
    assert not issubclass(MalformedUpload, AnalysisRejection)


def test_the_admission_gate_reports_business_for_readiness() -> None:
    gate = AdmissionGate()
    assert gate.busy is False
    assert gate.admit() is True
    assert gate.busy is False, (
        "a queued request was reported as busy; busy means an analysis is actually running"
    )


def test_threading_is_not_used_to_run_two_analyses_at_once() -> None:
    """Two overlapping analyses on two cores make both of them slower than one
    after the other, and the second one is what times out."""
    overlapping = threading.Semaphore(1)
    seen: list[bool] = []

    def exclusive(data: bytes, taxonomy: Any) -> Iterator[Any]:
        seen.append(overlapping.acquire(blocking=False))
        try:
            time.sleep(0.05)
            yield from succeeding_analysis()(data, taxonomy)
        finally:
            overlapping.release()

    with ready_client(run_analysis=exclusive) as client, ThreadPoolExecutor(2) as pool:
        responses = [
            pool.submit(client.post, "/analyze", files=upload(b"one")),
            pool.submit(client.post, "/analyze", files=upload(b"two")),
        ]
        for response in responses:
            assert response.result(timeout=20).status_code == 200

    assert seen == [True, True], (
        f"two analyses overlapped ({seen}); the max_workers=1 executor is what guarantees "
        "each one gets the whole machine"
    )


class TestPortCheck:
    """The pre-flight that turned a sixty-line bind traceback into a sentence."""

    def test_a_free_port_lets_the_service_proceed(self) -> None:
        from rhythm.service.__main__ import port_check

        # An ephemeral bind-and-release proves the port is genuinely free.
        probe = socket.socket()
        probe.bind(("127.0.0.1", 0))
        port = probe.getsockname()[1]
        probe.close()

        assert port_check("127.0.0.1", port) is None

    def test_a_port_held_by_something_else_is_one_clear_refusal(self) -> None:
        from rhythm.service.__main__ import port_check

        holder = socket.socket()
        holder.bind(("127.0.0.1", 0))
        holder.listen(1)
        port = holder.getsockname()[1]
        try:
            message = port_check("127.0.0.1", port)
        finally:
            holder.close()

        assert message is not None
        assert "not answering like the" in message
        assert "RHYTHM_PORT" in message

    def test_an_analyser_already_on_the_port_is_the_goal_already_met(self) -> None:
        import http.server
        import threading

        from rhythm.service.__main__ import port_check

        class Healthz(http.server.BaseHTTPRequestHandler):
            def do_GET(self) -> None:  # noqa: N802 - BaseHTTPRequestHandler's API
                self.send_response(200)
                self.end_headers()
                self.wfile.write(b'{"ok":true}')

            def log_message(self, *args: object) -> None:
                pass

        server = http.server.HTTPServer(("127.0.0.1", 0), Healthz)
        threading.Thread(target=server.serve_forever, daemon=True).start()
        try:
            message = port_check("127.0.0.1", server.server_address[1])
        finally:
            server.shutdown()
            # shutdown() only stops the serve loop; the listening socket stays
            # open until server_close(), and this suite turns that
            # ResourceWarning into a failure - correctly.
            server.server_close()

        assert message is not None
        assert "already running" in message
