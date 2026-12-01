"""Every shape that crosses the boundary to the web app.

The authority for all of this is apps/web/lib/analysis/types.ts, which was
written first and is not ours to change. These models are its Python mirror:
the field names here are snake_case and become camelCase through Wire's alias
generator, exactly as RhythmProfile already does, so neither side needs a
translation layer.

Kept free of numpy, torch and FastAPI on purpose. rhythm.profile_cache imports
this module to read and write stored analyses, and it must stay cheap enough to
import from a script that is not going to analyse anything.
"""

from __future__ import annotations

from collections.abc import Callable, Iterator, Sequence
from typing import Annotated, Literal

from pydantic import Field

from rhythm.models import Meter, MeterBasis, RhythmProfile, Wire

# Mirror of packages/core/src/schemas.ts JobErrorCode. Values, not a free
# string: the web app turns each of these into different words for the user,
# and a typo would surface there as a missing case rather than as a failure
# here.
JobErrorCode = Literal[
    "unsupported_codec",
    "too_long",
    "silent_audio",
    "no_beat_detected",
    "moderation_rejected",
    "quota_exceeded",
    "infra_failure",
    "verification_failed",
]

AnalysisStage = Literal["decoded", "beats", "groove", "done", "error"]

# Mirror of AnalyserState in types.ts, minus `down`: that is the web app's own
# word for "I could not reach it at all", which this process can never say
# about itself.
ServiceStatus = Literal["warming", "ready", "failed"]


class Excerpt(Wire):
    """The slice of the recording the measurement was taken from."""

    start_sec: float
    end_sec: float


class DecodedEvent(Wire):
    """Sent as soon as the file is open, roughly half a second in.

    The excerpt named here is the one about to be analysed. It can still change:
    a grid too thin to measure triggers one widened second pass, and only the
    Measurement in the done event reports what was finally used. Emitting this
    early with the excerpt we intend is the whole point of the event - waiting
    for certainty would push it past the beat tracker and cost ten seconds of
    the user staring at nothing.
    """

    stage: Literal["decoded"] = "decoded"
    source_duration_sec: float
    excerpt: Excerpt


class BeatsEvent(Wire):
    """Tempo, meter and the grid, which all fall out of beat tracking at once."""

    stage: Literal["beats"] = "beats"
    tempo_bpm: float
    tempo_confidence: float
    meter: Meter
    pulses_per_bar: int
    # False when the tracker found no bar lines, so `meter` is the 4/4 default
    # rather than something measured. It rides on this event alone and is
    # deliberately NOT a RhythmProfile field: that model is mirrored in Zod with
    # extra="forbid", and adding a field on one side only is schema drift.
    meter_measured: bool
    # How the meter was arrived at: a plain count of beats per bar, or a
    # refinement from uneven beat lengths (additive) or triplet subdivision
    # (compound). The UI says which, so an inference is never shown as a count.
    meter_basis: MeterBasis = "pulse-count"


class GrooveEvent(Wire):
    stage: Literal["groove"] = "groove"
    groove_fingerprint: list[Annotated[float, Field(allow_inf_nan=False)]]
    swing_ratio: float
    syncopation_index: float


class Measurement(Wire):
    """What the analyser did, as opposed to what it found."""

    source_duration_sec: float
    analyzed_duration_sec: float
    excerpt: Excerpt
    elapsed_ms: int
    analyzer_version: str
    cache_hit: bool


class DoneEvent(Wire):
    stage: Literal["done"] = "done"
    profile: RhythmProfile
    measurement: Measurement


class ErrorEvent(Wire):
    """The last line when something went wrong. One plain sentence, no stack."""

    stage: Literal["error"] = "error"
    code: JobErrorCode
    message: str


AnalysisEvent = DecodedEvent | BeatsEvent | GrooveEvent | DoneEvent | ErrorEvent


class Readiness(Wire):
    """GET /readyz. Always 200 - the answer is the body, not the status code.

    A non-200 here would be indistinguishable from the service being absent,
    and "still warming up" is precisely the state the operator needs told
    apart from "not running".
    """

    status: ServiceStatus
    warmup_elapsed_sec: float
    warmup_expected_sec: float
    busy: bool
    last_analysis_sec: float | None
    detail: str | None


class Health(Wire):
    """GET /healthz. No dependencies, never gated, answerable mid-analysis."""

    ok: bool


class Busy(Wire):
    """The 429 body.

    Deliberately NOT an ErrorEvent. Every JobErrorCode either blames the user's
    file or claims something broke, and neither is true here - the service is
    working and simply occupied. A client that saw `code` on this would be
    entitled to tell the user their audio was rejected, which would be a lie.
    The 429 and the Retry-After carry the meaning instead.
    """

    status: Literal["busy"] = "busy"
    message: str
    retry_after_sec: int


class CachedAnalysis(Wire):
    """A previous run of this exact upload, stored whole.

    The four events are kept as they were SENT rather than rebuilt from the
    profile. Reconstruction would be a second implementation of the wire format
    that only ever runs on a cache hit - the one path nobody watches during a
    rehearsal - and it would quietly drop the two beats-stage fields the profile
    does not carry.
    """

    decoded: DecodedEvent
    beats: BeatsEvent
    groove: GrooveEvent
    done: DoneEvent


class AnalysisRejection(Exception):
    """The upload cannot be analysed, and we can say why in the user's terms.

    Mirrors AnalysisRejected in apps/web/lib/analysis/types.ts. Raised only for
    reasons the user can act on; anything else is an infra_failure and is not
    this exception's business.
    """

    def __init__(self, code: JobErrorCode, message: str) -> None:
        super().__init__(message)
        self.code: JobErrorCode = code
        self.message = message


# The rhythm families the analyser can name, projected down to the two keys it
# reads. taxonomy.json also carries display names and tempo ranges, and those
# are lists - dropping them is what lets this be a mapping of strings honestly.
# Spelled the same way rhythm.zeroshot and rhythm.analyze already spell it, so
# a taxonomy can be handed to any of the three without a conversion.
Taxonomy = Sequence[dict[str, str]]

# The two seams the tests inject at. Both are ordinary callables rather than
# classes so a fake is three lines, which is the difference between a test suite
# that never loads CLAP and one that quietly does.
AnalysisFn = Callable[[bytes, Taxonomy], Iterator[AnalysisEvent]]
WarmupFn = Callable[[], Taxonomy]


def ndjson_line(event: AnalysisEvent) -> bytes:
    """One event as one line, ready to be written and flushed."""
    return event.model_dump_json(by_alias=True).encode("utf-8") + b"\n"


def replay_events(cached: CachedAnalysis) -> list[AnalysisEvent]:
    """The stored run, restated as this run.

    Only cacheHit changes. Saying "cacheHit: true" is the whole of the honesty
    here: the bytes were identical and the analyser version was identical, so
    the numbers are this file's own measurements - just taken earlier.
    """
    done = cached.done.model_copy(
        update={"measurement": cached.done.measurement.model_copy(update={"cache_hit": True})}
    )
    return [cached.decoded, cached.beats, cached.groove, done]
