"""Meter from the number of beats between consecutive downbeats.

A note on compound meters: beat_this reports a beat-level pulse, so a 6/8 bar
arrives as six pulses rather than two dotted-quarter beats. The mapping below
is therefore pulse-count based and is exact for the synthetic fixtures. How
well it holds on real compound-meter recordings is an empirical question the
eval harness (Task B11) measures rather than assumes.
"""

from __future__ import annotations

from collections import Counter

import numpy as np

from rhythm.beats import BeatGrid

METER_BY_PULSES: dict[int, str] = {
    2: "2/4",
    3: "3/4",
    4: "4/4",
    5: "5/4",
    6: "6/8",
    7: "7/8",
    9: "9/8",
    12: "12/8",
    16: "16-beat",
}

DEFAULT_METER = "4/4"


def detect_meter(grid: BeatGrid) -> str:
    if grid.downbeats.size < 2 or grid.beats.size < 2:
        return DEFAULT_METER

    # Count beats between successive downbeats by locating each downbeat on the
    # beat grid, which is robust to small timing differences between the arrays.
    indices = [int(np.argmin(np.abs(grid.beats - d))) for d in grid.downbeats]
    spans = [b - a for a, b in zip(indices, indices[1:], strict=False) if b > a]
    if not spans:
        return DEFAULT_METER

    most_common, _ = Counter(spans).most_common(1)[0]
    return METER_BY_PULSES.get(most_common, DEFAULT_METER)
