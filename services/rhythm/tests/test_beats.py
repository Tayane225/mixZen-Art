"""Beat/downbeat tracking against the synthetic click-track oracle.

Ground truth comes from `make_click_track` (Task B2), which is exact by
construction. beat_this is trained on real music, so tracking sparse
percussive clicks with no harmonic content is out-of-distribution for it —
these tests are the check for whether that generalizes, not a formality.
"""

import numpy as np
import pytest

from rhythm.beats import track_beats
from tests.fixtures import make_click_track

SR = 44100


@pytest.fixture(scope="module")
def four_four() -> tuple[np.ndarray, object]:
    return make_click_track(bpm=120, pulses_per_bar=4, bars=12, sr=SR)


def test_finds_approximately_the_right_number_of_beats(four_four) -> None:
    audio, truth = four_four
    grid = track_beats(audio, SR)
    assert abs(len(grid.beats) - len(truth.beat_times)) <= 2, (
        f"expected roughly {len(truth.beat_times)} beats (12 bars x 4/bar), "
        f"found {len(grid.beats)}; beat_this may be off its training distribution "
        "on sparse synthetic clicks"
    )


def test_downbeats_are_a_subset_of_beats(four_four) -> None:
    audio, _ = four_four
    grid = track_beats(audio, SR)
    for downbeat in grid.downbeats:
        assert np.min(np.abs(grid.beats - downbeat)) < 1e-6, (
            f"downbeat at {downbeat}s has no matching entry in grid.beats; "
            "downbeats must be a subset of beats, not an independently-tracked grid"
        )


def test_beats_land_close_to_the_true_grid(four_four) -> None:
    audio, truth = four_four
    grid = track_beats(audio, SR)
    for beat in grid.beats:
        deviation = np.min(np.abs(truth.beat_times - beat))
        assert deviation < 0.05, (
            f"tracked beat at {beat}s is {deviation:.4f}s from the nearest true beat, "
            "exceeding the 0.05s tolerance the downstream tempo/meter/groove tasks rely on"
        )


def test_beats_are_strictly_increasing(four_four) -> None:
    audio, _ = four_four
    grid = track_beats(audio, SR)
    assert np.all(np.diff(grid.beats) > 0), (
        "grid.beats is not strictly increasing; downstream code assumes a sorted, "
        "duplicate-free timeline"
    )


def test_raises_on_silence() -> None:
    from rhythm.beats import NoBeatDetectedError

    with pytest.raises(NoBeatDetectedError):
        track_beats(np.zeros(SR * 10, dtype=np.float32), SR)


def test_raises_when_audio_is_too_short_to_establish_a_grid() -> None:
    from rhythm.beats import NoBeatDetectedError

    audio, _ = make_click_track(bpm=120, pulses_per_bar=4, bars=1, sr=SR)
    with pytest.raises(NoBeatDetectedError):
        track_beats(audio[: SR // 2], SR)
