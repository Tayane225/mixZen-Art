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
    close = np.abs(ratio - steps) <= 0.25
    usable = (steps >= 1) & close

    degraded = False
    if not bool(usable.any()):
        # Every gap missed the closeness window - pervasive jitter, or a seed
        # corrupted by majority-spurious detections. Fall back so a caller still
        # gets a number, but cap confidence hard: this path uses the round-only
        # filter that measured 122.55-123.14 bpm on spurious grids, and must
        # never be mistaken for a trustworthy reading.
        usable = steps >= 1
        degraded = True
    if not bool(usable.any()):
        raise ValueError("estimate_tempo: no usable beat intervals")

    period = float(gaps[usable].sum() / float(steps[usable].sum()))
    bpm = 60.0 / period

    # Confidence describes the tempo ACTUALLY returned: dispersion of the
    # usable gaps, each reduced to a single period, around that period.
    per_period = gaps[usable] / steps[usable]
    mad = float(np.median(np.abs(per_period - period)))
    confidence = float(np.clip(1.0 - (mad / period) * 4.0, 0.0, 1.0))

    # Discarding gaps is itself evidence of an unreliable grid, so it must cost
    # confidence rather than being invisible.
    confidence *= float(usable.sum()) / float(gaps.size)
    if degraded:
        confidence = min(confidence, 0.3)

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
