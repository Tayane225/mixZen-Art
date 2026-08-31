"""Tempo from inter-beat intervals, with octave-error correction.

Mirrors packages/core/src/tempo.ts. Keep the two in step: one runs when a
song is generated, the other when it is verified.
"""

from __future__ import annotations

import math
from dataclasses import dataclass

import numpy as np

from rhythm.beats import BeatGrid

OCTAVE_FACTORS = (1.0, 2.0, 0.5, 3.0, 1.0 / 3.0)


@dataclass(frozen=True)
class TempoEstimate:
    bpm: float
    confidence: float


def estimate_tempo(grid: BeatGrid) -> TempoEstimate:
    beats = grid.beats
    gaps = np.diff(beats)
    if gaps.size == 0:
        raise ValueError("estimate_tempo: need at least two beats")

    seed = float(np.median(gaps))
    if seed <= 0:
        raise ValueError("estimate_tempo: non-positive median beat interval")

    # Count how many beat-periods each gap spans - 1 normally, 2 where the
    # tracker dropped a beat - then divide the FULL span by that total.
    # 60/median(gaps) instead inherits beat_this's ~20ms frame quantisation on
    # EVERY interval: at 140bpm the true 0.42857s period snaps to 0.42s, a
    # 2.9bpm error with no bug anywhere. Spreading the same quantisation across
    # the whole grid reduces it to hundredths of a bpm.
    steps = np.maximum(np.round(gaps / seed), 1.0)
    period = float((beats[-1] - beats[0]) / float(steps.sum()))
    bpm = 60.0 / period

    # Confidence still comes from interval regularity, which is what actually
    # degrades on rubato or a mistracked grid.
    mad = float(np.median(np.abs(gaps - seed)))
    confidence = float(np.clip(1.0 - (mad / seed) * 4.0, 0.0, 1.0))
    return TempoEstimate(bpm=bpm, confidence=confidence)


def resolve_octave(candidate: float, reference: float) -> float:
    """Return whichever multiple of `candidate` sits closest to `reference`
    in log space, so 70-vs-140 and 280-vs-140 both resolve to 140."""
    if candidate <= 0:
        raise ValueError("resolve_octave: candidate must be positive")
    if reference <= 0:
        raise ValueError("resolve_octave: reference must be positive")

    best, best_distance = candidate, math.inf
    for factor in OCTAVE_FACTORS:
        scaled = candidate * factor
        distance = abs(math.log2(scaled / reference))
        if distance < best_distance:
            best, best_distance = scaled, distance
    return best
