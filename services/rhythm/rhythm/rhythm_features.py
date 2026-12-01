"""Rhythm-structure features: what a rhythm IS, rather than what it sounds like.

The analyser's first feature set was a 512-d CLAP embedding plus one full-band
groove fingerprint. CLAP describes timbre and genre semantics, so two rhythm
families played on similar instruments look alike to it, and one family played
on different instruments looks unlike itself. That is the opposite of what a
rhythm classifier needs. This module measures STRUCTURE instead - where in the
beat and where in the bar energy falls, in which frequency band, and how the
pulse subdivides - normalised to the measured tempo so the same groove at 100
and at 120 bpm produces the same pattern.

Blocks, each named so evaluation can ablate it (see FEATURE_LAYOUT):

- beat_pattern   per-beat onset pattern in three bands (low/mid/high), 24 steps
                 per beat. Separates a backbeat from a one-drop from a clave.
- bar_pattern    the same over the bar, 48 steps. Bar-level accent placement:
                 kick on 1 and 3, kick on 3 only, kick on every beat.
- bar_spectrum   magnitudes of the bar pattern's Fourier series (harmonics
                 1..12). Invariant to where the tracker put beat one, so a
                 downbeat error rotates bar_pattern but leaves this alone.
- periodicity    onset autocorrelation sampled at lags measured IN BEATS
                 (1/4 beat .. 8 beats, log-spaced): tempo-invariant periodicity.
- ioi            inter-onset intervals in beat units (1/8 .. 2 beats).
- subdivision    share of energy at on-beat, duple, triplet and sixteenth
                 positions inside the beat: binary versus ternary feel.
- asymmetry      unequal beat lengths inside the bar - the signature of additive
                 meters such as 7/8 = 2+2+3, which a pulse count cannot see.
- density        onsets per beat in each band, and each band's energy share.
- tempo_meter    tempo (log and octave-folded), confidence, meter one-hot,
                 pulses per bar, grid regularity.
- timbre         spectral centroid and flatness statistics. Deliberately small:
                 kept so an ablation can show how much instrumentation alone
                 explains, which is exactly what a rhythm classifier must not
                 rely on.

Bump FEATURE_VERSION on ANY change that alters the vector for identical input.
A trained head records the version it was fitted on and refuses a mismatch.
"""

from __future__ import annotations

from dataclasses import dataclass, field

import librosa
import numpy as np
import numpy.typing as npt

from rhythm.beats import BeatGrid, beat_spans, pulses_per_bar

FEATURE_VERSION = "rf@2.0.0"

HOP_LENGTH = 512
N_FFT = 2048
N_MELS = 96
FMIN = 30.0
FMAX = 16_000.0
TARGET_RMS_DBFS = -20.0

#: (name, low Hz, high Hz). Low holds kick and bass, mid the snare, toms and
#: hand drums, high the hi-hats, shakers and bells.
BANDS: tuple[tuple[str, float, float], ...] = (
    ("low", 30.0, 200.0),
    ("mid", 200.0, 2000.0),
    ("high", 2000.0, 16_000.0),
)

BEAT_STEPS = 24
BAR_STEPS = 48
SUBDIVISION_STEPS = 48
BAR_HARMONICS = 12
#: Oversampling used to integrate the envelope over each step instead of
#: point-sampling it; a narrow onset peak between two sample points would
#: otherwise vanish.
_INTEGRATION = 4

#: Lags at which periodicity is read, in beats: 2^(k/8) for k in -16..24.
PERIODICITY_LAGS_BEATS: npt.NDArray[np.float64] = 2.0 ** (np.arange(-16, 25) / 8.0)
IOI_CENTRES_BEATS: tuple[float, ...] = (
    1 / 8,
    1 / 6,
    1 / 4,
    1 / 3,
    1 / 2,
    2 / 3,
    3 / 4,
    1.0,
    3 / 2,
    2.0,
)
_IOI_SIGMA_OCTAVES = 0.08

METER_ORDER: tuple[str, ...] = (
    "2/4",
    "3/4",
    "4/4",
    "5/4",
    "6/8",
    "7/8",
    "9/8",
    "12/8",
    "16-beat",
)

FEATURE_LAYOUT: tuple[tuple[str, int], ...] = (
    ("beat_pattern", len(BANDS) * BEAT_STEPS),
    ("bar_pattern", len(BANDS) * BAR_STEPS),
    ("bar_spectrum", len(BANDS) * BAR_HARMONICS),
    ("periodicity", int(PERIODICITY_LAGS_BEATS.size)),
    ("ioi", len(IOI_CENTRES_BEATS)),
    ("subdivision", 4),
    ("asymmetry", 3),
    ("density", 2 * len(BANDS)),
    ("tempo_meter", 3 + len(METER_ORDER) + 3),
    ("timbre", 4),
)
FEATURE_DIM = sum(width for _, width in FEATURE_LAYOUT)

_EPS = 1e-12


def feature_slices() -> dict[str, slice]:
    """Where each named block sits in the vector."""
    slices: dict[str, slice] = {}
    start = 0
    for name, width in FEATURE_LAYOUT:
        slices[name] = slice(start, start + width)
        start += width
    return slices


@dataclass(frozen=True)
class OnsetBands:
    """Onset strength per band, plus the spectral statistics read alongside it."""

    bands: npt.NDArray[np.float64]  # (len(BANDS), frames)
    full: npt.NDArray[np.float64]  # (frames,)
    times: npt.NDArray[np.float64]  # (frames,) seconds
    frame_rate: float
    band_energy: npt.NDArray[np.float64]  # (len(BANDS),) shares summing to 1
    timbre: npt.NDArray[np.float64]  # (4,) centroid mean/std (log2 kHz), flatness mean/std


@dataclass(frozen=True)
class RhythmStructure:
    """The feature vector and the human-readable readings behind it."""

    vector: npt.NDArray[np.float64]
    meter: str
    meter_basis: str
    pulses_per_bar: int
    ternary_index: float
    asymmetry_ratio: float
    #: 1-based pulse numbers carrying the strongest low-band (kick/bass) energy.
    low_accents: tuple[int, ...]
    #: True when the high band (hats, shakers) leans on the off-beats.
    high_offbeat: bool
    descriptors: dict[str, float] = field(default_factory=dict)


def _normalise_level(audio: npt.NDArray[np.float32]) -> npt.NDArray[np.float32]:
    """Scale to a fixed RMS so envelopes do not depend on how loud the file is."""
    rms = float(np.sqrt(np.mean(np.square(audio, dtype=np.float64))))
    if rms <= 1e-8:
        return audio
    target = 10.0 ** (TARGET_RMS_DBFS / 20.0)
    return np.asarray(audio * (target / rms), dtype=np.float32)


def onset_bands(audio: npt.NDArray[np.float32], sr: int) -> OnsetBands:
    """Band-limited onset envelopes from one mel spectrogram.

    One STFT feeds everything here - the three band envelopes, the full-band
    envelope, band energy shares and the timbre statistics - because on two
    cores the STFT is the expensive part and the rest is arithmetic on it.
    """
    if audio.size == 0:
        raise ValueError("onset_bands: audio is empty")
    y = _normalise_level(audio)
    power = np.abs(librosa.stft(y, n_fft=N_FFT, hop_length=HOP_LENGTH)) ** 2
    fmax = min(FMAX, sr / 2.0)
    mel = librosa.feature.melspectrogram(S=power, sr=sr, n_mels=N_MELS, fmin=FMIN, fmax=fmax)
    mel_db = librosa.power_to_db(mel, ref=1.0)
    centres = librosa.mel_frequencies(n_mels=N_MELS, fmin=FMIN, fmax=fmax)

    boundaries = [0]
    for _, _, high in BANDS[:-1]:
        boundaries.append(int(np.searchsorted(centres, high)))
    boundaries.append(N_MELS)
    bands = np.asarray(
        librosa.onset.onset_strength_multi(S=mel_db, sr=sr, channels=boundaries), dtype=np.float64
    )
    full = np.asarray(librosa.onset.onset_strength(S=mel_db, sr=sr), dtype=np.float64)

    # One scale for every band, so a quiet band stays quiet relative to a loud
    # one instead of being stretched to the same height.
    scale = float(full.max()) if full.size and full.max() > 0 else 1.0
    bands = bands / scale
    full = full / scale

    band_power = np.array(
        [float(mel[boundaries[i] : boundaries[i + 1]].sum()) for i in range(len(BANDS))]
    )
    band_energy = band_power / max(float(band_power.sum()), _EPS)

    magnitude = np.sqrt(power)
    centroid = librosa.feature.spectral_centroid(S=magnitude, sr=sr)[0]
    flatness = librosa.feature.spectral_flatness(S=magnitude)[0]
    log_centroid = np.log2(np.maximum(centroid, 1.0) / 1000.0)
    timbre = np.array(
        [
            float(np.mean(log_centroid)),
            float(np.std(log_centroid)),
            float(np.mean(flatness)),
            float(np.std(flatness)),
        ]
    )

    frames = full.size
    times = librosa.frames_to_time(np.arange(frames), sr=sr, hop_length=HOP_LENGTH)
    return OnsetBands(
        bands=bands[:, :frames],
        full=full,
        times=np.asarray(times, dtype=np.float64),
        frame_rate=sr / HOP_LENGTH,
        band_energy=band_energy,
        timbre=timbre,
    )


def _between(
    envelope: npt.NDArray[np.float64],
    times: npt.NDArray[np.float64],
    marks: npt.NDArray[np.float64],
    steps: int,
) -> npt.NDArray[np.float64]:
    """The envelope integrated over `steps` equal slices of each mark interval.

    Returns (intervals, steps). Each slice is the mean of _INTEGRATION evenly
    spaced samples, which approximates the integral and keeps a sharp onset
    that falls between two step centres from disappearing.
    """
    if marks.size < 2:
        return np.zeros((0, steps), dtype=np.float64)
    starts = marks[:-1]
    widths = np.diff(marks)
    fine = (np.arange(steps * _INTEGRATION) + 0.5) / (steps * _INTEGRATION)
    sample_times = starts[:, None] + widths[:, None] * fine[None, :]
    sampled = np.interp(sample_times, times, envelope, left=0.0, right=0.0)
    return np.asarray(sampled.reshape(marks.size - 1, steps, _INTEGRATION).mean(axis=2))


def _shape(pattern: npt.NDArray[np.float64]) -> npt.NDArray[np.float64]:
    """A pattern as a distribution over its steps (sums to 1, or all zero)."""
    total = float(pattern.sum())
    return pattern / total if total > _EPS else np.zeros_like(pattern)


def _window(pattern: npt.NDArray[np.float64], centre: int, radius: int = 1) -> float:
    size = pattern.size
    return float(sum(pattern[(centre + offset) % size] for offset in range(-radius, radius + 1)))


def subdivision_shares(
    full: npt.NDArray[np.float64], times: npt.NDArray[np.float64], beats: npt.NDArray[np.float64]
) -> tuple[float, float, float, float]:
    """Energy shares at on-beat, duple, triplet and sixteenth positions in the beat."""
    per_beat = _between(full, times, beats, SUBDIVISION_STEPS)
    if per_beat.shape[0] == 0:
        return 0.0, 0.0, 0.0, 0.0
    pattern = _shape(per_beat.mean(axis=0))
    step = SUBDIVISION_STEPS
    onbeat = _window(pattern, 0)
    duple = _window(pattern, step // 2)
    triplet = _window(pattern, step // 3) + _window(pattern, 2 * step // 3)
    sixteenth = _window(pattern, step // 4) + _window(pattern, 3 * step // 4)
    return onbeat, duple, triplet, sixteenth


def ternary_index(onbeat: float, duple: float, triplet: float, sixteenth: float) -> float:
    """How strongly the beat divides in three rather than two (0..1)."""
    del onbeat  # the beat itself says nothing about how it divides
    denominator = triplet + duple + sixteenth
    return float(triplet / denominator) if denominator > _EPS else 0.0


def _bar_intervals(grid: BeatGrid, pulses: int) -> list[npt.NDArray[np.float64]]:
    """Inter-beat intervals of every bar that holds exactly `pulses` beats."""
    if grid.downbeats.size < 2 or grid.beats.size < 2:
        return []
    indices = [int(np.argmin(np.abs(grid.beats - d))) for d in grid.downbeats]
    bars: list[npt.NDArray[np.float64]] = []
    for a, b in zip(indices, indices[1:], strict=False):
        if b - a == pulses:
            bars.append(np.diff(grid.beats[a : b + 1]))
    return bars


def asymmetry(grid: BeatGrid, pulses: int) -> tuple[float, float, float]:
    """(median long/short beat ratio, share of uneven bars, long-beat position consistency).

    An isochronous bar scores (1, 0, ~0). A 7/8 felt 2+2+3 scores about (1.5,
    1, 1): every bar has one beat half again as long as the others, always in
    the same place.
    """
    bars = _bar_intervals(grid, pulses)
    if len(bars) < 2 or pulses < 2:
        return 1.0, 0.0, 0.0
    ratios = np.array([float(bar.max() / max(bar.min(), _EPS)) for bar in bars])
    positions = [int(np.argmax(bar)) for bar in bars]
    uneven = ratios > 1.3
    if not np.any(uneven):
        consistency = 0.0
    else:
        uneven_positions = [p for p, flag in zip(positions, uneven, strict=True) if flag]
        modal = max(set(uneven_positions), key=uneven_positions.count)
        consistency = uneven_positions.count(modal) / len(bars)
    return float(np.median(ratios)), float(np.mean(uneven)), float(consistency)


def _periodicity(
    full: npt.NDArray[np.float64], beat_period_frames: float
) -> npt.NDArray[np.float64]:
    centred = full - float(full.mean())
    n = centred.size
    if n < 4 or beat_period_frames <= 0:
        return np.zeros(PERIODICITY_LAGS_BEATS.size, dtype=np.float64)
    spectrum = np.fft.rfft(centred, n=2 * n)
    autocorrelation = np.fft.irfft(np.abs(spectrum) ** 2)[:n]
    if autocorrelation[0] <= _EPS:
        return np.zeros(PERIODICITY_LAGS_BEATS.size, dtype=np.float64)
    autocorrelation = autocorrelation / autocorrelation[0]
    lags = PERIODICITY_LAGS_BEATS * beat_period_frames
    return np.asarray(np.interp(lags, np.arange(n, dtype=np.float64), autocorrelation, right=0.0))


def _peaks(envelope: npt.NDArray[np.float64]) -> npt.NDArray[np.intp]:
    if envelope.size < 8:
        return np.zeros(0, dtype=np.intp)
    peak = float(envelope.max())
    if peak <= _EPS:
        return np.zeros(0, dtype=np.intp)
    return np.asarray(
        librosa.util.peak_pick(
            envelope / peak, pre_max=3, post_max=3, pre_avg=3, post_avg=5, delta=0.05, wait=2
        ),
        dtype=np.intp,
    )


def _ioi_histogram(
    onset_times: npt.NDArray[np.float64], beat_period: float
) -> npt.NDArray[np.float64]:
    histogram = np.zeros(len(IOI_CENTRES_BEATS), dtype=np.float64)
    if onset_times.size < 2 or beat_period <= 0:
        return histogram
    intervals = np.diff(onset_times) / beat_period
    intervals = intervals[(intervals > 0.05) & (intervals < 4.0)]
    if intervals.size == 0:
        return histogram
    centres = np.log2(np.asarray(IOI_CENTRES_BEATS))
    distance = np.log2(intervals)[:, None] - centres[None, :]
    weights = np.exp(-0.5 * (distance / _IOI_SIGMA_OCTAVES) ** 2)
    histogram = weights.sum(axis=0)
    return _shape(histogram)


def _octave_fold(bpm: float) -> float:
    folded = bpm
    while folded >= 160.0:
        folded /= 2.0
    while folded < 80.0:
        folded *= 2.0
    return folded


def _low_accents(low_bar: npt.NDArray[np.float64], pulses: int) -> tuple[int, ...]:
    """Pulses (1-based) whose low-band energy is near the bar's strongest."""
    if pulses < 1 or float(low_bar.sum()) <= _EPS:
        return ()
    per_pulse = np.array(
        [_window(low_bar, round(p * low_bar.size / pulses)) for p in range(pulses)]
    )
    if float(per_pulse.max()) <= _EPS:
        return ()
    strong = np.flatnonzero(per_pulse >= 0.75 * per_pulse.max())
    return tuple(int(p) + 1 for p in strong)


def extract_rhythm_structure(
    audio: npt.NDArray[np.float32],
    sr: int,
    grid: BeatGrid,
    *,
    tempo_bpm: float,
    tempo_confidence: float,
    meter: str,
    meter_basis: str = "pulse-count",
    onsets: OnsetBands | None = None,
) -> RhythmStructure:
    """The rhythm-structure vector for one excerpt, and the readings behind it.

    `meter` is the analyser's (refined) meter for this grid; it is passed in
    rather than recomputed so the vector and the profile cannot disagree.
    """
    if grid.beats.size < 2:
        raise ValueError("extract_rhythm_structure: need at least two beats")
    if meter not in METER_ORDER:
        raise ValueError(f"extract_rhythm_structure: unknown meter {meter!r}")

    reading = onsets if onsets is not None else onset_bands(audio, sr)
    beats = grid.beats
    pulses = pulses_per_bar(grid)
    beat_period = float(np.median(np.diff(beats)))

    beat_rows: list[npt.NDArray[np.float64]] = []
    bar_rows: list[npt.NDArray[np.float64]] = []
    spectrum_rows: list[npt.NDArray[np.float64]] = []
    bar_means: list[npt.NDArray[np.float64]] = []
    for band in reading.bands:
        per_beat = _between(band, reading.times, beats, BEAT_STEPS)
        beat_rows.append(_shape(per_beat.mean(axis=0)) if per_beat.size else np.zeros(BEAT_STEPS))

        per_bar = _between(band, reading.times, grid.downbeats, BAR_STEPS)
        bar_mean = per_bar.mean(axis=0) if per_bar.size else np.zeros(BAR_STEPS)
        bar_shape = _shape(bar_mean)
        bar_means.append(bar_shape)
        bar_rows.append(bar_shape)
        harmonics = np.abs(np.fft.rfft(bar_shape))[1 : BAR_HARMONICS + 1]
        spectrum_rows.append(harmonics)

    onbeat, duple, triplet, sixteenth = subdivision_shares(reading.full, reading.times, beats)
    ternary = ternary_index(onbeat, duple, triplet, sixteenth)
    ratio, uneven_share, consistency = asymmetry(grid, pulses)

    full_peaks = _peaks(reading.full)
    ioi = _ioi_histogram(reading.times[full_peaks], beat_period)

    span = float(beats[-1] - beats[0])
    beats_in_span = max(span / beat_period, 1.0)
    density = np.array([_peaks(band).size / beats_in_span for band in reading.bands]) / 8.0
    density = np.clip(density, 0.0, 2.0)

    gaps = np.diff(beats)
    ibi_cv = float(np.clip(np.std(gaps) / max(float(np.mean(gaps)), _EPS), 0.0, 1.0))
    spans = beat_spans(grid)
    bar_consistency = float(np.mean([s == pulses for s in spans])) if spans else 0.0
    meter_one_hot = np.zeros(len(METER_ORDER), dtype=np.float64)
    meter_one_hot[METER_ORDER.index(meter)] = 1.0

    tempo_meter = np.concatenate(
        [
            np.array(
                [
                    float(np.clip(np.log2(max(tempo_bpm, 1.0) / 120.0), -2.0, 2.0) / 2.0),
                    (_octave_fold(max(tempo_bpm, 1.0)) - 80.0) / 80.0,
                    float(np.clip(tempo_confidence, 0.0, 1.0)),
                ]
            ),
            meter_one_hot,
            np.array([pulses / 16.0, ibi_cv, bar_consistency]),
        ]
    )

    vector = np.concatenate(
        [
            np.concatenate(beat_rows),
            np.concatenate(bar_rows),
            np.concatenate(spectrum_rows),
            _periodicity(reading.full, beat_period * reading.frame_rate),
            ioi,
            np.array([onbeat, duple, triplet, sixteenth]),
            np.array([float(np.clip(ratio - 1.0, 0.0, 2.0)), uneven_share, consistency]),
            np.concatenate([density, reading.band_energy]),
            tempo_meter,
            reading.timbre,
        ]
    )
    vector = np.nan_to_num(vector.astype(np.float64), nan=0.0, posinf=0.0, neginf=0.0)
    if vector.shape != (FEATURE_DIM,):
        raise ValueError(
            f"rhythm-structure vector has shape {vector.shape}, expected ({FEATURE_DIM},)"
        )

    high_beat = beat_rows[2]
    high_offbeat = _window(high_beat, BEAT_STEPS // 2) > _window(high_beat, 0)

    return RhythmStructure(
        vector=vector,
        meter=meter,
        meter_basis=meter_basis,
        pulses_per_bar=pulses,
        ternary_index=ternary,
        asymmetry_ratio=ratio,
        low_accents=_low_accents(bar_means[0], pulses),
        high_offbeat=bool(high_offbeat),
        descriptors={
            "onbeat_share": onbeat,
            "duple_share": duple,
            "triplet_share": triplet,
            "sixteenth_share": sixteenth,
            "uneven_bar_share": uneven_share,
            "low_energy_share": float(reading.band_energy[0]),
        },
    )
