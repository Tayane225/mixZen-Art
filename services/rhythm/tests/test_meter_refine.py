"""Meter refinement: additive and compound bars, and only on strong evidence."""

from __future__ import annotations

import numpy as np
import pytest

from rhythm.beats import BeatGrid
from rhythm.meter import refine_meter
from tests.pattern_fixtures import additive_grid, isochronous_grid


@pytest.mark.parametrize("long_position", [0, 1, 2], ids=["3+2+2", "2+3+2", "2+2+3"])
def test_three_uneven_beats_are_seven_eight_not_three_four(long_position: int) -> None:
    """A rachenitsa tracked at its three felt beats: a pulse count says 3/4."""
    reading = refine_meter(additive_grid(long_position))
    assert (reading.meter, reading.basis) == ("7/8", "additive")


def test_four_beats_with_one_long_are_nine_eight() -> None:
    reading = refine_meter(additive_grid(3, pulses=4))
    assert (reading.meter, reading.basis) == ("9/8", "additive")


def test_three_even_beats_stay_three_four() -> None:
    reading = refine_meter(isochronous_grid(3))
    assert (reading.meter, reading.basis) == ("3/4", "pulse-count")


def test_a_loose_but_even_grid_is_not_called_additive() -> None:
    """Tracker jitter of ten percent is not a 3:2 long beat."""
    rng = np.random.default_rng(3)
    grid = isochronous_grid(3, bars=16)
    jittered = grid.beats + rng.uniform(-0.025, 0.025, grid.beats.size)
    reading = refine_meter(BeatGrid(beats=jittered, downbeats=jittered[::3]))
    assert reading.meter == "3/4"


def test_a_long_beat_that_wanders_around_the_bar_is_not_additive() -> None:
    """An additive meter repeats its shape; a long beat that cycles through every
    position of the bar is a ragged grid, not 7/8."""
    unit = 0.12
    beats = [0.5]
    for bar in range(12):
        lengths = [2 * unit] * 3
        lengths[bar % 3] = 3 * unit
        for length in lengths:
            beats.append(beats[-1] + length)
    array = np.asarray(beats, dtype=np.float64)
    assert refine_meter(BeatGrid(beats=array, downbeats=array[::3])).basis != "additive"


@pytest.mark.parametrize(
    ("pulses", "expected"),
    [(2, "6/8"), (4, "12/8"), (3, "9/8")],
    ids=["two-felt-beats", "four-felt-beats", "three-felt-beats"],
)
def test_triplet_subdivision_makes_a_compound_meter(pulses: int, expected: str) -> None:
    reading = refine_meter(isochronous_grid(pulses), ternary=0.8)
    assert (reading.meter, reading.basis) == (expected, "compound")


def test_duple_subdivision_keeps_the_simple_meter() -> None:
    reading = refine_meter(isochronous_grid(2), ternary=0.2)
    assert (reading.meter, reading.basis) == ("2/4", "pulse-count")


def test_no_bar_lines_is_the_default_and_says_so() -> None:
    beats = np.arange(20, dtype=np.float64) * 0.5
    reading = refine_meter(BeatGrid(beats=beats, downbeats=beats[:1]), ternary=0.9)
    assert (reading.meter, reading.basis) == ("4/4", "default")
