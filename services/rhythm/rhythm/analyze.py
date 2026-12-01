"""Compose every measurement into one RhythmProfile.

This is the only module that knows the order the others run in; each of them
stays independently testable.

Measurement runs on an EXCERPT, not the whole upload. Every heavy stage scales
linearly with duration, so a ten-minute file would cost ten times a one-minute
file for no gain in accuracy - a groove is legible in half a minute. Excerpting
turns wall-clock from a property of the file into a constant, which is what
makes the analyser safe to demonstrate on a file nobody chose in advance.

The service streams the same stages one event at a time (rhythm/service/app.py)
and calls the stage functions defined here, so the two pipelines share every
decision rather than each restating it.
"""

from __future__ import annotations

from collections.abc import Sequence
from dataclasses import dataclass
from pathlib import Path
from typing import Any, cast

import numpy as np
import numpy.typing as npt

from rhythm.beats import BeatGrid, beat_spans, track_beats
from rhythm.decode import decode
from rhythm.embed import embed_audio
from rhythm.excerpt import EXCERPT_SEC, WIDENED_EXCERPT_SEC, choose_excerpt
from rhythm.groove import GrooveFeatures, analyze_groove
from rhythm.head import AnyHead, LegacyHead, RhythmHead
from rhythm.meter import MeterReading, refine_meter
from rhythm.models import (
    ANALYSIS_SAMPLE_RATE,
    LabelCandidate,
    Meter,
    NamingDetail,
    RhythmProfile,
)
from rhythm.naming import GrooveReading, NamingResult, name_rhythm
from rhythm.rhythm_features import (
    OnsetBands,
    RhythmStructure,
    extract_rhythm_structure,
    onset_bands,
    subdivision_shares,
    ternary_index,
)
from rhythm.tempo import TempoEstimate, estimate_tempo
from rhythm.version import ANALYZER_VERSION

# Below these, the excerpt did not catch enough structure to measure from: the
# meter needs several bars to decide a pulse count, and the tempo needs enough
# inter-beat gaps that one bad gap cannot move the median. A slow 6/8 piece is
# the case that trips this - its bars are long, so 30 seconds may hold only a
# handful of them.
MIN_SPANS_FOR_METER = 8
MIN_GAPS_FOR_TEMPO = 24


def _grid_is_thin(grid: BeatGrid) -> bool:
    return (
        len(beat_spans(grid)) < MIN_SPANS_FOR_METER or int(grid.beats.size) - 1 < MIN_GAPS_FOR_TEMPO
    )


def as_head(classifier: object | None) -> AnyHead | None:
    """Accept a v2 head, a legacy head, or the old RhythmClassifier wrapper."""
    if classifier is None or isinstance(classifier, RhythmHead | LegacyHead):
        return classifier
    pipeline = getattr(classifier, "pipeline", None)
    if pipeline is not None and callable(getattr(pipeline, "predict_proba", None)):
        return LegacyHead(pipeline=pipeline)
    raise TypeError(f"cannot use {type(classifier).__name__} as a rhythm head")


def track_with_widening(
    audio: npt.NDArray[np.float32], sr: int, *, device: str = "cpu"
) -> tuple[BeatGrid, int, int]:
    """Track beats on the chosen excerpt, widening ONCE if the grid is thin.

    Never in a loop: if 60 seconds still will not yield a usable grid, the
    recording is the problem and a third pass only spends time.
    """
    start, end = choose_excerpt(audio, sr, EXCERPT_SEC)
    grid = track_beats(audio[start:end], sr, device=device)
    if _grid_is_thin(grid) and end - start < len(audio):
        start, end = choose_excerpt(audio, sr, WIDENED_EXCERPT_SEC)
        grid = track_beats(audio[start:end], sr, device=device)
    return grid, start, end


def measure_meter(
    excerpt: npt.NDArray[np.float32], sr: int, grid: BeatGrid
) -> tuple[OnsetBands, MeterReading]:
    """Band onsets for this excerpt, and the meter refined with their help.

    The onsets are computed here, at the beats stage, rather than later with
    the other rhythm features, because the compound-meter check needs the
    in-beat subdivision - and the meter reported with the tempo must be the
    same one the profile ends with.
    """
    onsets = onset_bands(excerpt, sr)
    ternary = ternary_index(*subdivision_shares(onsets.full, onsets.times, grid.beats))
    return onsets, refine_meter(grid, ternary)


def naming_detail(result: NamingResult, meter: MeterReading) -> NamingDetail:
    return NamingDetail(
        state=result.state,
        candidates=[LabelCandidate(slug=c.slug, score=c.score) for c in result.candidates],
        confidence_kind=cast(Any, result.confidence_kind),
        model=result.model,
        reason=result.reason,
        explanation=result.explanation,
        meter_basis=cast(Any, meter.basis),
    )


@dataclass(frozen=True)
class Measured:
    """Everything one analysis measured - the profile and what it was built from."""

    profile: RhythmProfile
    grid: BeatGrid
    excerpt_start: int
    excerpt_end: int
    source_duration_sec: float
    tempo: TempoEstimate
    meter: MeterReading
    groove: GrooveFeatures
    structure: RhythmStructure
    embedding: npt.NDArray[np.float64]
    naming: NamingResult


def measure(
    source: bytes | str | Path,
    taxonomy: Sequence[dict[str, str]],
    *,
    classifier: object | None = None,
    device: str = "cpu",
) -> Measured:
    head = as_head(classifier)
    audio, sr = decode(source, ANALYSIS_SAMPLE_RATE)

    # The whole signal is decoded because the excerpt search needs to see all of
    # it, and because decode() carries the upload-duration guard. Only the
    # excerpt reaches the expensive stages.
    grid, start, end = track_with_widening(audio, sr, device=device)
    excerpt = audio[start:end]

    tempo = estimate_tempo(grid)
    onsets, meter = measure_meter(excerpt, sr, grid)
    groove = analyze_groove(excerpt, sr, grid)
    structure = extract_rhythm_structure(
        excerpt,
        sr,
        grid,
        tempo_bpm=tempo.bpm,
        tempo_confidence=tempo.confidence,
        meter=meter.meter,
        meter_basis=meter.basis,
        onsets=onsets,
    )
    embedding = embed_audio(excerpt, sr)

    reading = GrooveReading(
        tempo_bpm=float(tempo.bpm),
        tempo_confidence=float(tempo.confidence),
        meter=meter,
        # UNCLIPPED swing and syncopation, as the heads were fitted on.
        swing_ratio=float(groove.swing_ratio),
        syncopation_index=float(groove.syncopation_index),
        fingerprint=groove.fingerprint,
    )
    result = name_rhythm(
        embedding=embedding, groove=reading, structure=structure, taxonomy=taxonomy, head=head
    )

    # Phase of the first downbeat relative to the start of the RECORDING. The
    # grid is measured against the excerpt, so the excerpt's own offset has to
    # be added back or this field would silently start meaning something else -
    # it is compared against a 30ms threshold downstream, and an excerpt taken
    # a minute into a track would be wrong by a minute.
    downbeat_offset_ms = (
        float((start / sr + grid.downbeats[0]) * 1000.0) if grid.downbeats.size else 0.0
    )

    profile = RhythmProfile(
        analyzer_version=ANALYZER_VERSION,
        tempo_bpm=float(tempo.bpm),
        tempo_confidence=float(tempo.confidence),
        meter=cast(Meter, meter.meter),
        downbeat_offset_ms=downbeat_offset_ms,
        swing_ratio=float(np.clip(groove.swing_ratio, 0.0, 1.0)),
        syncopation_index=float(np.clip(groove.syncopation_index, 0.0, 1.0)),
        groove_fingerprint=groove.fingerprint.tolist(),
        embedding=embedding.tolist(),
        label=result.label,
        label_confidence=result.confidence,
        label_source=result.source,
        naming=naming_detail(result, meter),
    )
    return Measured(
        profile=profile,
        grid=grid,
        excerpt_start=start,
        excerpt_end=end,
        source_duration_sec=audio.size / sr,
        tempo=tempo,
        meter=meter,
        groove=groove,
        structure=structure,
        embedding=embedding,
        naming=result,
    )


def analyze(
    source: bytes | str | Path,
    taxonomy: Sequence[dict[str, str]],
    *,
    classifier: object | None = None,
    device: str = "cpu",
) -> RhythmProfile:
    return measure(source, taxonomy, classifier=classifier, device=device).profile
