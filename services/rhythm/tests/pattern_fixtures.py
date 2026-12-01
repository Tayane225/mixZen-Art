"""Band-separated rhythm patterns with an exact beat grid, built in code.

The click tracks in fixtures.py put every event in one register, which is all
beat tracking needs. Rhythm-structure features need more: WHERE the low end
lands in the bar and what the high percussion does inside the beat. So these
place a kick (a 55 Hz burst, low band) and a hat (high-passed noise, high band)
independently, on positions given in beats. The grid is returned as built, so a
test exercises the feature extractor without depending on the beat tracker.
"""

from __future__ import annotations

import numpy as np
import numpy.typing as npt

from rhythm.beats import BeatGrid

SR = 44_100


def _kick(amplitude: float = 0.9, duration: float = 0.14) -> npt.NDArray[np.float32]:
    t = np.arange(int(SR * duration), dtype=np.float64) / SR
    return (np.sin(2 * np.pi * 55.0 * t) * np.exp(-t * 28.0) * amplitude).astype(np.float32)


def _hat(seed: int, amplitude: float = 0.35, duration: float = 0.03) -> npt.NDArray[np.float32]:
    rng = np.random.default_rng(seed)
    noise = rng.standard_normal(int(SR * duration))
    # Two first differences: a crude but sufficient high-pass that moves the
    # burst's energy above the 2 kHz band edge.
    bright = np.diff(np.diff(noise, prepend=0.0), prepend=0.0)
    t = np.arange(bright.size, dtype=np.float64) / SR
    shaped = bright * np.exp(-t * 120.0)
    return (shaped / max(float(np.abs(shaped).max()), 1e-9) * amplitude).astype(np.float32)


def make_pattern(
    *,
    bpm: float,
    pulses_per_bar: int,
    bars: int,
    kick_beats: tuple[float, ...],
    hat_fractions: tuple[float, ...],
) -> tuple[npt.NDArray[np.float32], BeatGrid]:
    """Render `bars` bars and return the audio with its exact grid.

    `kick_beats` are positions in BEATS from the start of the bar (0 = beat 1,
    2 = beat 3). `hat_fractions` are positions inside EVERY beat (0.5 = the
    off-beat, 1/3 and 2/3 = triplets).
    """
    beat_sec = 60.0 / bpm
    total = pulses_per_bar * bars
    beats = np.arange(total, dtype=np.float64) * beat_sec + 0.25
    downbeats = beats[::pulses_per_bar]
    audio = np.zeros(int((beats[-1] + 2 * beat_sec + 0.5) * SR), dtype=np.float32)

    def place(at: float, sound: npt.NDArray[np.float32]) -> None:
        start = int(round(at * SR))
        end = min(start + sound.size, audio.size)
        audio[start:end] += sound[: end - start]

    kick = _kick()
    for bar in range(bars):
        for position in kick_beats:
            place(float(downbeats[bar]) + position * beat_sec, kick)
    for index, beat in enumerate(beats):
        for fraction in hat_fractions:
            place(float(beat) + fraction * beat_sec, _hat(seed=index))

    return audio, BeatGrid(beats=beats, downbeats=downbeats)


def additive_grid(
    long_position: int, *, pulses: int = 3, bars: int = 12, unit: float = 0.12
) -> BeatGrid:
    """A grid whose bars have one beat 3 units long and the rest 2 units.

    pulses=3 is 7/8 felt 2+2+3 (long_position=2) and its rotations; pulses=4 is
    9/8 felt 2+2+2+3.
    """
    lengths = [2.0 * unit] * pulses
    lengths[long_position] = 3.0 * unit
    beats: list[float] = []
    t = 0.5
    for _ in range(bars):
        for length in lengths:
            beats.append(t)
            t += length
    beats.append(t)
    beats_array = np.asarray(beats, dtype=np.float64)
    return BeatGrid(beats=beats_array, downbeats=beats_array[::pulses])


def isochronous_grid(pulses: int, *, bars: int = 12, beat: float = 0.5) -> BeatGrid:
    beats = np.arange(pulses * bars + 1, dtype=np.float64) * beat + 0.5
    return BeatGrid(beats=beats, downbeats=beats[::pulses])
