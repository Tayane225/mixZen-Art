"""Beat and downbeat tracking via beat_this.

dbn=False is MANDATORY: the DBN postprocessor routes through madmom, whose
model files are CC BY-NC-SA (non-commercial). The MIT guarantee that makes
beat_this usable in this product holds only on the default minimal
postprocessor. Task B1 has a CI guard.
"""

from __future__ import annotations

from collections import Counter
from dataclasses import dataclass
from functools import lru_cache
from typing import TYPE_CHECKING

import numpy as np
import numpy.typing as npt

if TYPE_CHECKING:
    from beat_this.inference import Audio2Beats

BEAT_THIS_CHECKPOINT = "final0"
MIN_BEATS_FOR_A_GRID = 4


class NoBeatDetectedError(ValueError):
    """The audio has no recoverable pulse — ambient, rubato or unaccompanied voice."""


@dataclass(frozen=True)
class BeatGrid:
    beats: npt.NDArray[np.float64]      # seconds
    downbeats: npt.NDArray[np.float64]  # seconds, a subset of `beats`


def beat_spans(grid: BeatGrid) -> list[int]:
    """Beats between consecutive downbeats, located on the beat grid.

    Shared by detect_meter and analyze_groove so the two cannot disagree about
    how many pulses a bar holds. They previously duplicated this and then
    aggregated differently - mode against median - which diverges on the noisy
    grids beat_this produces on out-of-distribution material.
    """
    if grid.downbeats.size < 2 or grid.beats.size < 2:
        return []
    indices = [int(np.argmin(np.abs(grid.beats - d))) for d in grid.downbeats]
    return [b - a for a, b in zip(indices, indices[1:], strict=False) if b > a]


def pulses_per_bar(grid: BeatGrid, default: int = 4) -> int:
    """The modal number of beats per bar. The MODE, not the mean or median: a
    dropped bar line produces one double-length span, and an average would
    report 4.6 pulses for a 4/4 track with one missed downbeat.
    """
    spans = beat_spans(grid)
    if not spans:
        return default
    return int(Counter(spans).most_common(1)[0][0])


@lru_cache(maxsize=1)
def _tracker(device: str) -> Audio2Beats:
    # Imported lazily so the licence guard can run without loading torch.
    from beat_this.inference import Audio2Beats

    return Audio2Beats(checkpoint_path=BEAT_THIS_CHECKPOINT, device=device, dbn=False)


def track_beats(
    audio: npt.NDArray[np.float32], sr: int, device: str = "cpu"
) -> BeatGrid:
    if audio.size == 0 or not np.any(np.abs(audio) > 1e-6):
        raise NoBeatDetectedError("audio is silent")

    beats, downbeats = _tracker(device)(audio.astype(np.float32, copy=False), sr)
    beats = np.asarray(beats, dtype=np.float64)
    downbeats = np.asarray(downbeats, dtype=np.float64)

    if beats.size < MIN_BEATS_FOR_A_GRID:
        raise NoBeatDetectedError(
            f"found only {beats.size} beats; need at least {MIN_BEATS_FOR_A_GRID}"
        )
    return BeatGrid(beats=beats, downbeats=downbeats)
