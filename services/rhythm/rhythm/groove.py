"""Groove fingerprint, swing ratio and syncopation index.

The fingerprint folds ONE BAR onto GROOVE_FINGERPRINT_LENGTH bins. Bar
normalisation (rather than a fixed four beats) is what lets 7/8 and 16-beat
cycles be represented; cross-meter comparison is prevented upstream by the
scorecard's meterMatch gate.
"""

from __future__ import annotations

from dataclasses import dataclass

import librosa
import numpy as np
import numpy.typing as npt

from rhythm.beats import BeatGrid
from rhythm.models import GROOVE_FINGERPRINT_LENGTH

HOP_LENGTH = 512


@dataclass(frozen=True)
class GrooveFeatures:
    fingerprint: npt.NDArray[np.float64]
    swing_ratio: float
    syncopation_index: float


def _onset_envelope(
    audio: npt.NDArray[np.float32], sr: int
) -> tuple[npt.NDArray[np.float64], npt.NDArray[np.float64]]:
    """Percussive-only onset strength, so harmony does not colour the groove."""
    _, percussive = librosa.effects.hpss(audio)
    envelope = librosa.onset.onset_strength(y=percussive, sr=sr, hop_length=HOP_LENGTH)
    times = librosa.times_like(envelope, sr=sr, hop_length=HOP_LENGTH)
    return envelope, times


def _fold_onto_bar(
    envelope: npt.NDArray[np.float64], times: npt.NDArray[np.float64], grid: BeatGrid
) -> npt.NDArray[np.float64]:
    length = GROOVE_FINGERPRINT_LENGTH
    if grid.downbeats.size < 2:
        return np.zeros(length, dtype=np.float64)

    # Continuous bar position; restrict to the span the downbeats actually
    # cover so np.interp never extrapolates beyond the observed grid.
    inside = (times >= grid.downbeats[0]) & (times <= grid.downbeats[-1])
    if not np.any(inside):
        return np.zeros(length, dtype=np.float64)

    bar_position = np.interp(
        times[inside], grid.downbeats, np.arange(grid.downbeats.size, dtype=np.float64)
    )
    fraction = np.mod(bar_position, 1.0)
    bins = np.minimum((fraction * length).astype(np.int64), length - 1)

    fingerprint = np.bincount(bins, weights=envelope[inside], minlength=length)
    peak = float(fingerprint.max())
    result = fingerprint / peak if peak > 0 else fingerprint
    return np.asarray(result, dtype=np.float64)


def _swing_ratio(
    envelope: npt.NDArray[np.float64], times: npt.NDArray[np.float64], grid: BeatGrid
) -> float:
    """Median position of offbeat onsets within their beat.

    0.5 is straight; ~0.667 is triplet swing. Returns 0.5 when there are no
    offbeats to measure, which is the correct reading for beat-only material.
    """
    peaks = librosa.util.peak_pick(
        envelope, pre_max=3, post_max=3, pre_avg=3, post_avg=5, delta=0.2, wait=3
    )
    if peaks.size == 0 or grid.beats.size < 2:
        return 0.5

    onset_times = times[peaks]
    inside = (onset_times >= grid.beats[0]) & (onset_times <= grid.beats[-1])
    if not np.any(inside):
        return 0.5

    beat_position = np.interp(
        onset_times[inside], grid.beats, np.arange(grid.beats.size, dtype=np.float64)
    )
    fraction = np.mod(beat_position, 1.0)
    offbeats = fraction[(fraction > 0.3) & (fraction < 0.8)]
    return float(np.median(offbeats)) if offbeats.size else 0.5


def _syncopation_index(fingerprint: npt.NDArray[np.float64], pulses_per_bar: int) -> float:
    """Share of onset energy landing away from the bar's pulse positions."""
    length = fingerprint.size
    total = float(fingerprint.sum())
    if total <= 0 or pulses_per_bar < 1:
        return 0.0

    tolerance = max(1, length // (pulses_per_bar * 8))
    on_pulse = np.zeros(length, dtype=bool)
    for pulse in range(pulses_per_bar):
        centre = round(pulse * length / pulses_per_bar)
        for offset in range(-tolerance, tolerance + 1):
            on_pulse[(centre + offset) % length] = True

    return float(fingerprint[~on_pulse].sum() / total)


def analyze_groove(audio: npt.NDArray[np.float32], sr: int, grid: BeatGrid) -> GrooveFeatures:
    envelope, times = _onset_envelope(audio, sr)
    fingerprint = _fold_onto_bar(envelope, times, grid)

    pulses_per_bar = 4
    if grid.downbeats.size >= 2 and grid.beats.size >= 2:
        indices = [int(np.argmin(np.abs(grid.beats - d))) for d in grid.downbeats]
        spans = [b - a for a, b in zip(indices, indices[1:], strict=False) if b > a]
        if spans:
            pulses_per_bar = int(np.median(spans))

    return GrooveFeatures(
        fingerprint=fingerprint,
        swing_ratio=_swing_ratio(envelope, times, grid),
        syncopation_index=_syncopation_index(fingerprint, pulses_per_bar),
    )
