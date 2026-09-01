"""Stand-ins for the two slow things, so the service suite loads no models.

A real analysis costs 18-23 seconds and 776MB of CLAP. Nothing the service
itself does - readiness, admission, the wire format, the cache - needs any of
that, and a suite that loaded the models to test an HTTP status code would be
too slow to run and would prove nothing extra.

The events below are constructed by hand rather than measured, so they carry no
numpy and no audio. They are shaped to satisfy RhythmProfile exactly, which is
the point: a fake that validated more loosely than the real thing would let a
wire bug through unnoticed.
"""

from __future__ import annotations

import threading
from collections.abc import Iterator

from rhythm.models import CLAP_EMBEDDING_DIM, GROOVE_FINGERPRINT_LENGTH, RhythmProfile
from rhythm.service.wire import (
    AnalysisEvent,
    AnalysisFn,
    AnalysisRejection,
    BeatsEvent,
    CachedAnalysis,
    DecodedEvent,
    DoneEvent,
    Excerpt,
    GrooveEvent,
    JobErrorCode,
    Measurement,
    Taxonomy,
    WarmupFn,
)
from rhythm.version import ANALYZER_VERSION

TAXONOMY: Taxonomy = [
    {"slug": "makossa", "description": "Cameroonian dance groove with a four-on-the-floor pulse."},
    {"slug": "bikutsi", "description": "Fast Cameroonian six-eight groove on log drum."},
]

EXCERPT = Excerpt(start_sec=0.0, end_sec=30.0)


def profile(*, label: str | None = "makossa") -> RhythmProfile:
    return RhythmProfile(
        analyzer_version=ANALYZER_VERSION,
        tempo_bpm=124.4,
        tempo_confidence=0.82,
        meter="4/4",
        downbeat_offset_ms=12.5,
        swing_ratio=0.5,
        syncopation_index=0.31,
        groove_fingerprint=[0.25] * GROOVE_FINGERPRINT_LENGTH,
        embedding=[0.01] * CLAP_EMBEDDING_DIM,
        label=label,
        label_confidence=0.61,
        label_source="zero_shot",
    )


def events(*, meter_measured: bool = True, elapsed_ms: int = 19230) -> list[AnalysisEvent]:
    """One complete run, in the order and shape the contract specifies."""
    return [
        DecodedEvent(source_duration_sec=59.9, excerpt=EXCERPT),
        BeatsEvent(
            tempo_bpm=124.4,
            tempo_confidence=0.82,
            meter="4/4",
            pulses_per_bar=4,
            meter_measured=meter_measured,
        ),
        GrooveEvent(
            groove_fingerprint=[0.25] * GROOVE_FINGERPRINT_LENGTH,
            swing_ratio=0.5,
            syncopation_index=0.31,
        ),
        DoneEvent(
            profile=profile(),
            measurement=Measurement(
                source_duration_sec=59.9,
                analyzed_duration_sec=30.0,
                excerpt=EXCERPT,
                elapsed_ms=elapsed_ms,
                analyzer_version=ANALYZER_VERSION,
                cache_hit=False,
            ),
        ),
    ]


def cached_analysis() -> CachedAnalysis:
    decoded, beats, groove, done = events()
    assert isinstance(decoded, DecodedEvent)
    assert isinstance(beats, BeatsEvent)
    assert isinstance(groove, GrooveEvent)
    assert isinstance(done, DoneEvent)
    return CachedAnalysis(decoded=decoded, beats=beats, groove=groove, done=done)


def succeeding_analysis(*, meter_measured: bool = True, elapsed_ms: int = 19230) -> AnalysisFn:
    """An analysis that finishes immediately with a complete, valid run."""

    def run(_upload: bytes, _taxonomy: Taxonomy) -> Iterator[AnalysisEvent]:
        yield from events(meter_measured=meter_measured, elapsed_ms=elapsed_ms)

    return run


def rejecting_analysis(code: JobErrorCode, message: str) -> AnalysisFn:
    """An analysis that refuses the file before producing anything."""

    def run(_upload: bytes, _taxonomy: Taxonomy) -> Iterator[AnalysisEvent]:
        raise AnalysisRejection(code, message)

    return run


def exploding_analysis(exception: Exception) -> AnalysisFn:
    """An analysis that fails partway through in a way nobody anticipated.

    Used to prove two things at once: the client still gets a final line, and
    the single analysis slot is handed back. A leaked slot would wedge the
    service for the rest of the demonstration.
    """

    def run(_upload: bytes, _taxonomy: Taxonomy) -> Iterator[AnalysisEvent]:
        yield events()[0]
        raise exception

    return run


class GatedAnalysis:
    """An analysis that stops partway until the test lets it continue.

    `started` is set once the worker thread is genuinely inside the analysis, so
    a test can know the single slot is held rather than guessing with a sleep.
    `release` lets the remaining events out.
    """

    def __init__(self, *, pause_after: int = 1) -> None:
        self.started = threading.Event()
        self.release = threading.Event()
        self._pause_after = pause_after

    def __call__(self, _upload: bytes, _taxonomy: Taxonomy) -> Iterator[AnalysisEvent]:
        produced = events()
        yield from produced[: self._pause_after]
        self.started.set()
        if not self.release.wait(timeout=30.0):
            raise TimeoutError("the test never released the gated analysis")
        yield from produced[self._pause_after :]


def warmup_returning(taxonomy: Taxonomy = TAXONOMY) -> WarmupFn:
    def run() -> Taxonomy:
        return taxonomy

    return run


def warmup_failing(message: str) -> WarmupFn:
    def run() -> Taxonomy:
        raise RuntimeError(message)

    return run


class GatedWarmup:
    """A warm-up that never finishes until told to, so `warming` can be observed."""

    def __init__(self) -> None:
        self.release = threading.Event()

    def __call__(self) -> Taxonomy:
        if not self.release.wait(timeout=30.0):
            raise TimeoutError("the test never released the gated warm-up")
        return TAXONOMY
