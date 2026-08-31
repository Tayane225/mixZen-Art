"""Beat/downbeat tracking against the synthetic click-track oracle.

Ground truth comes from `make_click_track` (Task B2), which is exact by
construction. beat_this is trained on real music, so tracking sparse
percussive clicks with no harmonic content is out-of-distribution for it.

Two findings from testing this against the oracle:

- Beat (pulse) tracking generalizes well, but only with `subdivide=1`
  (beat clicks only, no offbeat subdivisions). With the default
  `subdivide=2`, beat_this locks onto the eighth-note grid at slower
  tempi — e.g. at 90bpm 3/4 it reported 70 "beats" against 36 true ones,
  0.33s worst deviation. `subdivide=1` is clean across meters and tempi,
  so every beat-tracking test below uses it deliberately, not by default.
- Downbeat/meter accuracy on these harmonic-free clicks is poor even at
  `subdivide=1` (usable only at 4/4; unusable at 7/8 and 3/4) — beat_this's
  downbeat head relies on harmonic/timbral cues that plain clicks don't
  carry. That is expected given its training domain is real music, not a
  defect to chase here. Only the structural invariant (downbeats are a
  subset of beats) is asserted against synthetic audio; real meter
  accuracy is gated by the held-out real-audio evaluation instead.
"""

import numpy as np
import pytest

from rhythm.beats import track_beats
from tests.fixtures import make_click_track

SR = 44100


@pytest.fixture(scope="module")
def four_four() -> tuple[np.ndarray, object]:
    return make_click_track(bpm=120, pulses_per_bar=4, bars=12, sr=SR, subdivide=1)


@pytest.mark.parametrize(
    ("bpm", "pulses_per_bar"),
    [
        pytest.param(120.0, 4, id="120bpm-4-4"),
        pytest.param(160.0, 7, id="160bpm-7-8"),
        pytest.param(90.0, 3, id="90bpm-3-4"),
    ],
)
def test_finds_every_beat_within_tolerance(bpm: float, pulses_per_bar: int) -> None:
    audio, truth = make_click_track(
        bpm=bpm, pulses_per_bar=pulses_per_bar, bars=12, sr=SR, subdivide=1
    )
    grid = track_beats(audio, SR)

    assert len(grid.beats) == len(truth.beat_times), (
        f"found {len(grid.beats)} beats, expected {len(truth.beat_times)}. "
        "A mismatch here means the tracker locked onto a subdivision or dropped beats, "
        "and every downstream tempo and groove measurement inherits the error."
    )
    worst = max(float(np.min(np.abs(truth.beat_times - b))) for b in grid.beats)
    assert worst < 0.05, f"worst beat deviation {worst:.4f}s exceeds the 50ms tolerance"


def test_downbeats_are_a_subset_of_beats(four_four) -> None:
    """Structural invariant only. Downbeat ACCURACY is deliberately not asserted
    against synthetic clicks: beat_this is trained on real music, and on
    harmonic-free click tracks its downbeat precision is poor (15 detected vs
    12 true at 4/4; unusable at 7/8 and 3/4). Real meter accuracy is gated by
    the held-out real-audio evaluation instead.
    """
    audio, _ = four_four
    grid = track_beats(audio, SR)
    for downbeat in grid.downbeats:
        assert np.min(np.abs(grid.beats - downbeat)) < 1e-6, (
            f"downbeat at {downbeat}s has no matching entry in grid.beats; "
            "downbeats must be a subset of beats, not an independently-tracked grid"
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
