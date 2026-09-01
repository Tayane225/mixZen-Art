"""Compose every measurement into one RhythmProfile.

This is the only module that knows the order the others run in; each of them
stays independently testable.
"""

from __future__ import annotations

from collections.abc import Sequence
from pathlib import Path
from typing import cast

import numpy as np

from rhythm.beats import track_beats
from rhythm.classify import RhythmClassifier, build_features
from rhythm.decode import decode
from rhythm.embed import embed_audio
from rhythm.groove import analyze_groove
from rhythm.meter import detect_meter
from rhythm.models import ANALYSIS_SAMPLE_RATE, LabelSource, Meter, RhythmProfile
from rhythm.tempo import estimate_tempo
from rhythm.version import ANALYZER_VERSION
from rhythm.zeroshot import zero_shot_label


def analyze(
    source: bytes | str | Path,
    taxonomy: Sequence[dict[str, str]],
    *,
    classifier: RhythmClassifier | None = None,
    device: str = "cpu",
) -> RhythmProfile:
    audio, sr = decode(source, ANALYSIS_SAMPLE_RATE)
    grid = track_beats(audio, sr, device=device)

    tempo = estimate_tempo(grid)
    meter = detect_meter(grid)
    groove = analyze_groove(audio, sr, grid)
    embedding = embed_audio(audio, sr)

    # Phase of the first downbeat relative to the start of the recording.
    downbeat_offset_ms = float(grid.downbeats[0] * 1000.0) if grid.downbeats.size else 0.0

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
