"""Groove fingerprint, swing ratio and syncopation index.

The fingerprint folds ONE BAR onto GROOVE_FINGERPRINT_LENGTH bins. Bar
normalisation (rather than a fixed four beats) is what lets 7/8 and 16-beat
cycles be represented; cross-meter comparison is prevented upstream by the
scorecard's meterMatch gate.

Onsets are measured on the percussive component only, which we separate here
rather than through librosa.effects.hpss: that function computes the harmonic
half as well - a second soft mask and a second inverse STFT - and we discard
it. `_percussive` below is hpss's percussive branch alone, reproduced
bit-for-bit; the equality tests in tests/test_groove.py are what hold it to
that promise.
"""

from __future__ import annotations

from dataclasses import dataclass

import librosa
import numpy as np
import numpy.typing as npt
from scipy.ndimage import median_filter

from rhythm.beats import BeatGrid, pulses_per_bar
from rhythm.models import GROOVE_FINGERPRINT_LENGTH

HOP_LENGTH = 512

# librosa.effects.hpss's own defaults. It forwards neither `window` nor
# `hop_length` to the STFT it runs internally, so those stay at the librosa
# defaults (hann, n_fft // 4) and are deliberately not named here.
_HPSS_N_FFT = 2048
_HPSS_KERNEL = 31
_HPSS_POWER = 2.0


@dataclass(frozen=True)
class GrooveFeatures:
    fingerprint: npt.NDArray[np.float64]
    swing_ratio: float
    syncopation_index: float


def _median_lanes(lanes: npt.NDArray[np.float32]) -> npt.NDArray[np.float32]:
    """Median-filter each row of `lanes` independently, as a 1-D signal.

    scipy sends a 2-D `size=(1, k)` or `(k, 1)` to its generic N-D filter; a
    genuinely 1-D input reaches a specialised path that is several times
    faster. The results are bit-identical, not merely close: an odd-length
    median *selects* one of its inputs rather than averaging them, so there is
    no arithmetic left to round differently.
    """
    filtered = np.empty_like(lanes)
    for index, lane in enumerate(lanes):
        filtered[index] = median_filter(lane, size=_HPSS_KERNEL, mode="reflect")
    return filtered


def _percussive(audio: npt.NDArray[np.float32]) -> npt.NDArray[np.float32]:
    """The percussive output of librosa.effects.hpss, bit-identical, for half the work.

    Only the percussive mask is built and only it is inverted; the harmonic
    mask and the harmonic inverse STFT never happen. Both median filters run
    lane-by-lane (see `_median_lanes`). Mono input only - the whole pipeline
    is mono, and `_median_lanes` assumes a 2-D spectrogram.
    """
    magnitude, phase = librosa.magphase(librosa.stft(audio, n_fft=_HPSS_N_FFT))

    # Smoothing across time survives sustained partials; smoothing across
    # frequency survives broadband transients. Hence the transposed pass.
    harmonic = _median_lanes(magnitude)
    percussive = np.empty_like(magnitude)
    percussive[:] = _median_lanes(np.ascontiguousarray(magnitude.T)).T

    # hpss defaults to margin=1.0 on both sides, which makes its `harmonic *
    # margin` scaling an exact no-op, so the un-scaled array can be passed
    # straight through. split_zeros follows from the same margin of 1.0.
    mask = librosa.util.softmask(percussive, harmonic, power=_HPSS_POWER, split_zeros=True)

    # `length` is what makes the result line up sample-for-sample with `audio`;
    # without it the ISTFT returns whole frames and the onset times shift.
    return librosa.istft(
        magnitude * mask * phase, dtype=audio.dtype, n_fft=_HPSS_N_FFT, length=audio.shape[-1]
    )


def _onset_envelope(
    audio: npt.NDArray[np.float32], sr: int
) -> tuple[npt.NDArray[np.float64], npt.NDArray[np.float64]]:
    """Percussive-only onset strength, so harmony does not colour the groove."""
    envelope = librosa.onset.onset_strength(y=_percussive(audio), sr=sr, hop_length=HOP_LENGTH)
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

    return GrooveFeatures(
        fingerprint=fingerprint,
        swing_ratio=_swing_ratio(envelope, times, grid),
        syncopation_index=_syncopation_index(fingerprint, pulses_per_bar(grid)),
    )
