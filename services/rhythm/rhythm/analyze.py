"""Compose every measurement into one RhythmProfile.

This is the only module that knows the order the others run in; each of them
stays independently testable.

Measurement runs on an EXCERPT, not the whole upload. Every heavy stage scales
linearly with duration, so a ten-minute file would cost ten times a one-minute
file for no gain in accuracy - a groove is legible in half a minute. Excerpting
turns wall-clock from a property of the file into a constant, which is what
makes the analyser safe to demonstrate on a file nobody chose in advance.
"""

from __future__ import annotations

from collections.abc import Sequence
from pathlib import Path
from typing import cast

import numpy as np

from rhythm.beats import BeatGrid, beat_spans, track_beats
from rhythm.classify import RhythmClassifier, build_features
from rhythm.decode import decode
from rhythm.embed import embed_audio
from rhythm.excerpt import EXCERPT_SEC, WIDENED_EXCERPT_SEC, choose_excerpt
from rhythm.groove import analyze_groove
from rhythm.meter import detect_meter
from rhythm.models import ANALYSIS_SAMPLE_RATE, LabelSource, Meter, RhythmProfile
from rhythm.tempo import estimate_tempo
from rhythm.version import ANALYZER_VERSION
from rhythm.zeroshot import zero_shot_label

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


def analyze(
    source: bytes | str | Path,
    taxonomy: Sequence[dict[str, str]],
    *,
    classifier: RhythmClassifier | None = None,
    device: str = "cpu",
) -> RhythmProfile:
    audio, sr = decode(source, ANALYSIS_SAMPLE_RATE)

    # The whole signal is decoded because the excerpt search needs to see all of
    # it, and because decode() carries the upload-duration guard. Only the
    # excerpt reaches the expensive stages.
    start, end = choose_excerpt(audio, sr, EXCERPT_SEC)
    excerpt = audio[start:end]
    grid = track_beats(excerpt, sr, device=device)

    # Widen ONCE, never in a loop: if 60 seconds still will not yield a usable
    # grid, the recording is the problem and a third pass only spends time.
    if _grid_is_thin(grid) and end - start < len(audio):
        start, end = choose_excerpt(audio, sr, WIDENED_EXCERPT_SEC)
        excerpt = audio[start:end]
        grid = track_beats(excerpt, sr, device=device)

    tempo = estimate_tempo(grid)
    meter = detect_meter(grid)
    groove = analyze_groove(excerpt, sr, grid)
    embedding = embed_audio(excerpt, sr)

    # Phase of the first downbeat relative to the start of the RECORDING. The
    # grid is measured against the excerpt, so the excerpt's own offset has to
    # be added back or this field would silently start meaning something else -
    # it is compared against a 30ms threshold downstream, and an excerpt taken
    # a minute into a track would be wrong by a minute.
    downbeat_offset_ms = (
        float((start / sr + grid.downbeats[0]) * 1000.0) if grid.downbeats.size else 0.0
    )

    label: str | None = None
    confidence = 0.0
    source_kind: LabelSource = "zero_shot"

    if classifier is not None:
        features = build_features(
            embedding=embedding,
            tempo_bpm=tempo.bpm,
            meter=meter,
            swing_ratio=groove.swing_ratio,
            syncopation_index=groove.syncopation_index,
            fingerprint=groove.fingerprint,
        )
        label, confidence = classifier.predict(features)
        if label is not None:
            source_kind = "classifier"

    if label is None:
        label, confidence = zero_shot_label(embedding, taxonomy)
        source_kind = "zero_shot"

    return RhythmProfile(
        analyzer_version=ANALYZER_VERSION,
        tempo_bpm=float(tempo.bpm),
        tempo_confidence=float(tempo.confidence),
        meter=cast(Meter, meter),
        downbeat_offset_ms=downbeat_offset_ms,
        swing_ratio=float(np.clip(groove.swing_ratio, 0.0, 1.0)),
        syncopation_index=float(np.clip(groove.syncopation_index, 0.0, 1.0)),
        groove_fingerprint=groove.fingerprint.tolist(),
        embedding=embedding.tolist(),
        label=label,
        label_confidence=float(confidence),
        label_source=source_kind,
    )
