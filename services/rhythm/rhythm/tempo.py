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

    # A gap must be close to an integer number of periods to be trusted. A
    # spurious detection leaves fractional gaps (0.6 and 0.4 of a period for a
    # beat at 0.3); rounding alone keeps the 0.6 side and counts it as a whole
    # period, reading +3.14bpm. Genuine beats, including after a dropped one,
    # sit within a few percent of an integer multiple.
    ratio = gaps / seed
    steps = np.round(ratio)
    usable = (steps >= 1) & (np.abs(ratio - steps) <= 0.25)
    if not bool(usable.any()):
        # Degenerate grid: fall back to whatever spans at least one period
        # rather than raising, so a noisy input still yields an estimate whose
        # low confidence the caller can act on.
        usable = steps >= 1
    if not bool(usable.any()):
        raise ValueError("estimate_tempo: no usable beat intervals")
    period = float(gaps[usable].sum() / float(steps[usable].sum()))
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
