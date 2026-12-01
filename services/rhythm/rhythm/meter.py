"""Meter from the number of beats between consecutive downbeats - and when that
count is not enough, from how those beats are spaced and how they subdivide.

A note on compound meters: beat_this reports a beat-level pulse, so a 6/8 bar
arrives as six pulses rather than two dotted-quarter beats - OR as two, when the
tracker locks onto the dotted quarter. The pulse-count mapping below is exact
for the synthetic fixtures. Two cases it cannot see, and that refine_meter
covers when the evidence is strong:

- ADDITIVE meters. A 7/8 felt 2+2+3 is tracked as three beats of unequal
  length; the count alone says 3/4. Every bar having one beat about half again
  as long as the others, in the same place, is what says 7/8 instead.
- COMPOUND feel. Two or four tracked beats whose energy subdivides in THREE
  rather than two are 6/8 or 12/8, not 2/4 or 4/4.

Both refinements require consistent evidence across bars and otherwise leave
the pulse-count reading alone: a wrong exotic meter is worse than a plain one.
"""

from __future__ import annotations

from dataclasses import dataclass

from rhythm.beats import BeatGrid, pulses_per_bar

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

#: A 3:2 long beat measures 1.5. The window allows for tracker jitter while
#: excluding the ~1.0-1.2 ratios of an ordinary, slightly loose grid.
ADDITIVE_RATIO_RANGE = (1.3, 1.75)
#: Share of bars that must show the long beat in the same position.
ADDITIVE_MIN_CONSISTENCY = 0.7
ADDITIVE_MIN_BARS = 4
ADDITIVE_METER_BY_PULSES: dict[int, str] = {3: "7/8", 4: "9/8"}

#: Share of in-beat subdivision energy that must sit on triplet positions.
COMPOUND_MIN_TERNARY = 0.6
COMPOUND_METER_BY_PULSES: dict[int, str] = {2: "6/8", 3: "9/8", 4: "12/8"}

MeterBasis = str  # "pulse-count" | "additive" | "compound" | "default"


@dataclass(frozen=True)
class MeterReading:
    meter: str
    #: How the meter was arrived at. Shown to the user, so an inference from
    #: beat spacing is never presented as a plain count of beats.
    basis: MeterBasis


def detect_meter(grid: BeatGrid) -> str:
    if grid.downbeats.size < 2 or grid.beats.size < 2:
        return DEFAULT_METER

    return METER_BY_PULSES.get(pulses_per_bar(grid), DEFAULT_METER)


def _additive(grid: BeatGrid, pulses: int) -> str | None:
    meter = ADDITIVE_METER_BY_PULSES.get(pulses)
    if meter is None:
        return None
    # Imported here: rhythm_features pulls in librosa, and detect_meter must
    # stay cheap for callers that never refine.
    from rhythm.rhythm_features import _bar_intervals

    bars = _bar_intervals(grid, pulses)
    if len(bars) < ADDITIVE_MIN_BARS:
        return None

    low, high = ADDITIVE_RATIO_RANGE
    positions: list[int] = []
    for bar in bars:
        ordered = sorted(bar)
        longest, others = ordered[-1], ordered[:-1]
        typical = sum(others) / len(others)
        if typical <= 0 or not low <= longest / typical <= high:
            continue
        # The non-long beats must agree with each other, or this is a ragged
        # grid with one stray gap rather than an additive bar.
        if max(others) / max(min(others), 1e-9) > 1.2:
            continue
        positions.append(int(list(bar).index(longest)))

    if not positions:
        return None
    modal = max(set(positions), key=positions.count)
    if positions.count(modal) / len(bars) < ADDITIVE_MIN_CONSISTENCY:
        return None
    return meter


def refine_meter(grid: BeatGrid, ternary: float | None = None) -> MeterReading:
    """The meter, refined beyond a pulse count only on strong evidence.

    `ternary` is rhythm_features.ternary_index for this excerpt, or None when
    it was not measured; without it only the additive check runs.
    """
    if grid.downbeats.size < 2 or grid.beats.size < 2:
        return MeterReading(DEFAULT_METER, "default")

    pulses = pulses_per_bar(grid)
    counted = METER_BY_PULSES.get(pulses)
    if counted is None:
        return MeterReading(DEFAULT_METER, "default")

    additive = _additive(grid, pulses)
    if additive is not None:
        return MeterReading(additive, "additive")

    if ternary is not None and ternary >= COMPOUND_MIN_TERNARY:
        compound = COMPOUND_METER_BY_PULSES.get(pulses)
        if compound is not None:
            return MeterReading(compound, "compound")

    return MeterReading(counted, "pulse-count")
