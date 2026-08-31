import numpy as np

from tests.fixtures import make_click_track


def test_beat_count_matches_the_requested_grid() -> None:
    _, truth = make_click_track(bpm=120, pulses_per_bar=4, bars=8)
    assert len(truth.beat_times) == 32
    assert len(truth.downbeat_times) == 8


def test_beat_spacing_matches_the_requested_tempo() -> None:
    _, truth = make_click_track(bpm=120, pulses_per_bar=4, bars=4)
    gaps = np.diff(truth.beat_times)
    assert np.allclose(gaps, 0.5, atol=1e-9)  # 120 bpm -> 0.5 s per beat


def test_downbeats_fall_on_every_bar_boundary() -> None:
    _, truth = make_click_track(bpm=140, pulses_per_bar=7, bars=5)
    assert np.allclose(truth.downbeat_times, truth.beat_times[::7], atol=1e-9)


def test_audio_length_covers_the_whole_grid() -> None:
    audio, truth = make_click_track(bpm=100, pulses_per_bar=4, bars=4, sr=44100)
    expected_sec = truth.beat_times[-1] + 0.6
    assert abs(len(audio) / 44100 - expected_sec) < 0.05


def test_audio_is_mono_float32_and_bounded() -> None:
    audio, _ = make_click_track(bpm=120, pulses_per_bar=4, bars=2)
    assert audio.ndim == 1
    assert audio.dtype == np.float32
    assert np.max(np.abs(audio)) <= 1.0


def test_downbeats_are_accented_louder_than_offbeats() -> None:
    audio, truth = make_click_track(bpm=120, pulses_per_bar=4, bars=2, sr=44100)

    def peak_at(t: float) -> float:
        start = int(t * 44100)
        return float(np.max(np.abs(audio[start : start + 800])))

    assert peak_at(truth.downbeat_times[0]) > peak_at(truth.beat_times[1]) * 1.5


def test_swing_delays_the_offbeat_subdivision() -> None:
    straight, _ = make_click_track(bpm=120, pulses_per_bar=4, bars=2, swing=0.5, subdivide=2)
    swung, _ = make_click_track(bpm=120, pulses_per_bar=4, bars=2, swing=0.667, subdivide=2)
    # The two differ only in where the offbeat sits, so the waveforms must differ.
    assert not np.allclose(straight[: len(swung)], swung[: len(straight)], atol=1e-6)


def test_is_deterministic() -> None:
    a, _ = make_click_track(bpm=133, pulses_per_bar=5, bars=3)
    b, _ = make_click_track(bpm=133, pulses_per_bar=5, bars=3)
    assert np.array_equal(a, b)
