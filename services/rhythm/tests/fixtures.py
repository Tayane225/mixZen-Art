"""Programmatic click tracks with ground truth known by construction.

No third-party audio is used anywhere in the test suite: labels are exact,
quantity is unlimited, and there are no rights questions.
"""

from __future__ import annotations

from dataclasses import dataclass

import numpy as np


@dataclass(frozen=True)
class ClickTruth:
    bpm: float
    pulses_per_bar: int
    beat_times: np.ndarray
    downbeat_times: np.ndarray
    swing: float


def _click(sr: int, freq: float, amplitude: float, duration: float = 0.04) -> np.ndarray:
    """A short decaying sine burst — a percussive transient with a clean onset."""
    n = int(sr * duration)
    t = np.arange(n, dtype=np.float64) / sr
    envelope = np.exp(-t * 60.0)
    return (np.sin(2 * np.pi * freq * t) * envelope * amplitude).astype(np.float32)


def make_click_track(
    bpm: float,
    pulses_per_bar: int,
    bars: int,
    swing: float = 0.5,
    sr: int = 44100,
    subdivide: int = 2,
) -> tuple[np.ndarray, ClickTruth]:
    """Render a click track and return it with its exact grid.

    `swing` places the offbeat subdivision as a fraction of the beat:
    0.5 is straight, 0.667 is triplet swing. It is only applied when
    `subdivide == 2` — passing a non-default `swing` with any other
    `subdivide` raises, since it would otherwise be silently ignored.
    `subdivide` is how many notes per beat (1 = beats only, 2 = eighths).
    """
    if bpm <= 0:
        raise ValueError(f"bpm must be positive, got {bpm}")
    if not 0.0 < swing < 1.0:
        raise ValueError(f"swing must be in (0, 1), got {swing}")
    if pulses_per_bar < 1 or bars < 1 or subdivide < 1:
        raise ValueError("pulses_per_bar, bars and subdivide must all be >= 1")
    if subdivide != 2 and swing != 0.5:
        raise ValueError(
            f"swing={swing} is ignored when subdivide={subdivide}; swing is only applied "
            "for subdivide=2. Pass subdivide=2, or leave swing at 0.5."
        )

    beat_sec = 60.0 / bpm
    total_beats = pulses_per_bar * bars
    beat_times = np.arange(total_beats, dtype=np.float64) * beat_sec
    downbeat_times = beat_times[::pulses_per_bar]

    tail = 0.6
    audio = np.zeros(int((beat_times[-1] + tail) * sr), dtype=np.float32)

    def place(at_sec: float, click: np.ndarray) -> None:
        start = int(round(at_sec * sr))
        if start < 0:
            raise ValueError(f"click placement at {at_sec}s falls before the track start")
        end = min(start + len(click), len(audio))
        audio[start:end] += click[: end - start]

    downbeat_click = _click(sr, freq=1800.0, amplitude=0.9)
    beat_click = _click(sr, freq=1200.0, amplitude=0.45)
    offbeat_click = _click(sr, freq=900.0, amplitude=0.22)

    downbeat_set = set(np.round(downbeat_times, 9).tolist())
    for beat_time in beat_times:
        is_downbeat = round(float(beat_time), 9) in downbeat_set
        place(beat_time, downbeat_click if is_downbeat else beat_click)
        # Offbeat subdivisions, positioned by the swing ratio.
        for k in range(1, subdivide):
            fraction = swing if subdivide == 2 else k / subdivide
            place(beat_time + fraction * beat_sec, offbeat_click)

    peak = float(np.max(np.abs(audio)))
    if peak > 1.0:
        audio = (audio / peak).astype(np.float32)

    return audio, ClickTruth(
        bpm=bpm,
        pulses_per_bar=pulses_per_bar,
        beat_times=beat_times,
        downbeat_times=downbeat_times,
        swing=swing,
    )
