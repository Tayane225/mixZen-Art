import numpy as np
import pytest

from tests.fixtures import make_click_track


def test_beat_count_matches_the_requested_grid() -> None:
    _, truth = make_click_track(bpm=120, pulses_per_bar=4, bars=8)
    assert len(truth.beat_times) == 32, (
        "expected 32 beats (4 pulses/bar x 8 bars); downstream beat-counting tests "
        "assume the grid has exactly pulses_per_bar * bars entries"
    )
    assert len(truth.downbeat_times) == 8, (
        "expected 8 downbeats (one per bar); downstream meter-detection tests "
        "assume exactly one downbeat per bar"
    )


def test_beat_spacing_matches_the_requested_tempo() -> None:
    _, truth = make_click_track(bpm=120, pulses_per_bar=4, bars=4)
    gaps = np.diff(truth.beat_times)
    assert np.allclose(gaps, 0.5, atol=1e-9), (
        "120 bpm must give exactly 0.5s between beats; downstream tempo-estimation "
        "tests score their error against this exact spacing"
    )


def test_downbeats_fall_on_every_bar_boundary() -> None:
    _, truth = make_click_track(bpm=140, pulses_per_bar=7, bars=5)
    assert np.allclose(truth.downbeat_times, truth.beat_times[::7], atol=1e-9), (
        "downbeat_times must be exactly every 7th beat_times entry for a 7-pulse "
        "meter; a mismatch here would corrupt every downstream meter-detection test"
    )


def test_audio_length_covers_the_whole_grid() -> None:
    audio, truth = make_click_track(bpm=100, pulses_per_bar=4, bars=4, sr=44100)
    expected_sec = truth.beat_times[-1] + 0.6
    assert abs(len(audio) / 44100 - expected_sec) < 0.05, (
        "audio must extend to the last beat plus its tail, or downstream tests "
        "would hold ground truth for beats with no corresponding audio to measure"
    )


def test_audio_is_mono_float32_and_bounded() -> None:
    audio, _ = make_click_track(bpm=120, pulses_per_bar=4, bars=2)
    assert audio.ndim == 1, (
        "audio must be mono (1-D); a stereo shape would break every downstream loader"
    )
    assert audio.dtype == np.float32, (
        "audio must be float32; downstream DSP code assumes this exact dtype"
    )
    assert np.max(np.abs(audio)) <= 1.0, (
        "audio must stay within [-1, 1]; unbounded samples would clip or corrupt "
        "any downstream pipeline stage that assumes normalized input"
    )


def test_downbeats_are_accented_louder_than_offbeats() -> None:
    audio, truth = make_click_track(bpm=120, pulses_per_bar=4, bars=2, sr=44100)

    def peak_at(t: float) -> float:
        start = int(t * 44100)
        return float(np.max(np.abs(audio[start : start + 800])))

    assert peak_at(truth.downbeat_times[0]) > peak_at(truth.beat_times[1]) * 1.5, (
        "the downbeat must be clearly louder than a plain beat; downstream onset "
        "and accent detection depends on this amplitude contrast to find bar boundaries"
    )


def _first_offbeat_sec(audio: np.ndarray, sr: int) -> float:
    loud = np.flatnonzero(np.abs(audio) > 0.15)
    starts = loud[np.concatenate(([True], np.diff(loud) > 200))]
    return float(starts[1]) / sr


def test_swing_places_the_offbeat_later_than_straight() -> None:
    sr = 44100
    straight, _ = make_click_track(bpm=120, pulses_per_bar=4, bars=2, swing=0.5, subdivide=2, sr=sr)
    swung, _ = make_click_track(bpm=120, pulses_per_bar=4, bars=2, swing=0.667, subdivide=2, sr=sr)

    straight_at = _first_offbeat_sec(straight, sr)
    swung_at = _first_offbeat_sec(swung, sr)

    assert straight_at == pytest.approx(0.25, abs=0.005), (
        f"straight offbeat landed at {straight_at:.4f}s, expected 0.25s "
        "(half of a 0.5s beat at 120bpm)"
    )
    assert swung_at == pytest.approx(0.3335, abs=0.005), (
        f"swung offbeat landed at {swung_at:.4f}s, expected 0.3335s (0.667 x 0.5s). "
        "Downstream swing and groove tests measure exactly this displacement."
    )
    assert swung_at > straight_at, "swing must delay the offbeat, not advance it"


def test_is_deterministic() -> None:
    a, _ = make_click_track(bpm=133, pulses_per_bar=5, bars=3)
    b, _ = make_click_track(bpm=133, pulses_per_bar=5, bars=3)
    assert np.array_equal(a, b), (
        "identical arguments must produce bit-identical audio; nondeterminism here "
        "would make every downstream test flaky through no fault of its own"
    )


def test_non_positive_bpm_is_rejected() -> None:
    with pytest.raises(ValueError, match="bpm must be positive"):
        make_click_track(bpm=-60, pulses_per_bar=4, bars=1)


def test_swing_argument_is_rejected_when_it_would_be_ignored() -> None:
    with pytest.raises(ValueError, match="ignored when subdivide"):
        make_click_track(bpm=120, pulses_per_bar=4, bars=1, subdivide=3, swing=0.667)
