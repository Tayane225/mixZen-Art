import librosa
import numpy as np
import pytest

from rhythm.beats import BeatGrid, pulses_per_bar, track_beats
from rhythm.groove import _percussive, analyze_groove
from rhythm.meter import METER_BY_PULSES, detect_meter
from rhythm.models import GROOVE_FINGERPRINT_LENGTH
from tests.fixtures import make_click_track

SR = 44100


@pytest.fixture(scope="module")
def straight_four() -> tuple:
    audio, truth = make_click_track(bpm=120, pulses_per_bar=4, bars=12, sr=SR, subdivide=1)
    return audio, truth, track_beats(audio, SR)


@pytest.fixture(scope="module")
def broadband() -> np.ndarray:
    """Noise, sustained partials and a decaying strike train, all at once.

    A click track is mostly silence, so most of its spectrogram sits in
    softmask's degenerate branch. This signal has energy in every bin, which
    is where a divergence between `_percussive` and librosa would show first.
    """
    t = np.arange(int(2.0 * SR), dtype=np.float64) / SR
    noise = np.random.default_rng(20250901).standard_normal(t.size) * 0.25
    partials = 0.4 * np.sin(2 * np.pi * 220.0 * t) + 0.25 * np.sin(2 * np.pi * 441.0 * t)
    strikes = np.exp(-np.mod(t, 0.25) * 80.0) * np.sin(2 * np.pi * 3000.0 * t)
    return (noise + partials + 0.5 * strikes).astype(np.float32)


@pytest.fixture(scope="module")
def two_bars() -> np.ndarray:
    audio, _ = make_click_track(bpm=120, pulses_per_bar=4, bars=2, sr=SR, subdivide=2)
    return audio


def test_fingerprint_has_the_contracted_length(straight_four) -> None:
    audio, _, grid = straight_four
    shape = analyze_groove(audio, SR, grid).fingerprint.shape
    assert shape == (GROOVE_FINGERPRINT_LENGTH,), (
        f"fingerprint shape is {shape}, expected ({GROOVE_FINGERPRINT_LENGTH},); the "
        "scorecard compares fingerprints elementwise and a shape mismatch there is a "
        "schema failure far from this cause"
    )


def test_fingerprint_is_finite_and_non_negative(straight_four) -> None:
    audio, _, grid = straight_four
    fp = analyze_groove(audio, SR, grid).fingerprint
    assert np.all(np.isfinite(fp)), (
        "fingerprint contains a non-finite value; NaN/inf would poison any downstream "
        "cosine-similarity comparison in the scorecard"
    )
    assert np.all(fp >= 0.0), (
        "fingerprint contains a negative bin; it is folded onset energy, which cannot "
        "be negative, so a negative value indicates a sign error upstream"
    )


def test_fingerprint_peaks_on_the_four_beat_positions(straight_four) -> None:
    audio, _, grid = straight_four
    fp = analyze_groove(audio, SR, grid).fingerprint
    # 4/4 folded onto 192 bins puts beats at 0, 48, 96, 144.
    on_beat = np.concatenate([fp[(b - 3) % 192 : b + 4] if b else fp[:4] for b in (0, 48, 96, 144)])
    off_beat = fp[20:44]
    assert on_beat.max() > off_beat.max() * 3, (
        f"on-beat peak {on_beat.max():.4f} is not >3x the off-beat peak {off_beat.max():.4f}; "
        "a straight four-on-the-floor click track must fold its energy onto the four beat "
        "positions, not smear across the bar"
    )


def test_identical_input_gives_an_identical_fingerprint(straight_four) -> None:
    audio, _, grid = straight_four
    a = analyze_groove(audio, SR, grid).fingerprint
    b = analyze_groove(audio, SR, grid).fingerprint
    assert np.array_equal(a, b), (
        "two analyses of the same audio and grid produced different fingerprints; "
        "analyze_groove must be deterministic or a re-run would drift the scorecard score"
    )


@pytest.mark.parametrize(
    "target_swing",
    [
        pytest.param(0.5, id="straight-eighths"),
        pytest.param(0.6, id="light-swing"),
        pytest.param(0.667, id="triplet-swing"),
        pytest.param(0.75, id="hard-swing"),
    ],
)
def test_swing_ratio_recovers_the_generated_swing(target_swing: float) -> None:
    """Uses the GROUND-TRUTH grid, not beat_this's. beat_this tracks swung click
    tracks poorly (25/48 beats at 0.667, 13/48 at 0.6) because harmonic-free
    swung clicks are outside its training distribution; routing through it would
    measure the tracker, not the swing. Real-audio behaviour is gated by the
    held-out evaluation instead.

    A consistent +0.03 bias is expected and NOT corrected: the peak of a
    decaying click lags its true onset. Correcting a bias measured only on
    synthetic clicks would be overfitting to the fixture.
    """
    audio, truth = make_click_track(
        bpm=120, pulses_per_bar=4, bars=12, sr=SR, swing=target_swing, subdivide=2
    )
    grid = BeatGrid(beats=truth.beat_times, downbeats=truth.downbeat_times)

    features = analyze_groove(audio, SR, grid)

    assert features.swing_ratio == pytest.approx(target_swing, abs=0.06), (
        f"swing_ratio {features.swing_ratio:.4f} does not recover the generated "
        f"{target_swing}; this feature is a classifier input and a scorecard component"
    )


def test_swing_ratio_increases_with_swing() -> None:
    """Monotonicity is the property the classifier depends on. It holds even
    under the +0.03 onset-lag bias, which absolute calibration does not.
    """

    def measured(target: float) -> float:
        audio, truth = make_click_track(
            bpm=120, pulses_per_bar=4, bars=12, sr=SR, swing=target, subdivide=2
        )
        grid = BeatGrid(beats=truth.beat_times, downbeats=truth.downbeat_times)
        return analyze_groove(audio, SR, grid).swing_ratio

    values = [measured(s) for s in (0.5, 0.6, 0.667, 0.75)]

    assert values == sorted(values), f"swing_ratio must rise monotonically with swing, got {values}"


def test_syncopation_is_low_for_an_on_beat_pattern(straight_four) -> None:
    audio, _, grid = straight_four
    index = analyze_groove(audio, SR, grid).syncopation_index
    assert index < 0.35, (
        f"syncopation_index {index:.4f} is not below 0.35 for a four-on-the-floor click track "
        "whose onsets sit exactly on the beat pulses; nearly all its energy should register "
        "as on-pulse, not syncopated"
    )


def test_syncopation_is_bounded_to_the_unit_interval() -> None:
    audio, _ = make_click_track(bpm=110, pulses_per_bar=4, bars=10, sr=SR, swing=0.62, subdivide=2)
    value = analyze_groove(audio, SR, track_beats(audio, SR)).syncopation_index
    assert 0.0 <= value <= 1.0, (
        f"syncopation_index {value} fell outside [0, 1]; it is defined as a share of total "
        "onset energy and the scorecard assumes it is a bounded proportion"
    )


def test_a_different_groove_produces_a_different_fingerprint(straight_four) -> None:
    audio_a, _, grid_a = straight_four
    fp_a = analyze_groove(audio_a, SR, grid_a).fingerprint
    audio_b, _ = make_click_track(bpm=120, pulses_per_bar=3, bars=12, sr=SR, subdivide=1)
    fp_b = analyze_groove(audio_b, SR, track_beats(audio_b, SR)).fingerprint
    denom = np.linalg.norm(fp_a) * np.linalg.norm(fp_b)
    cosine = float(fp_a @ fp_b) / denom
    assert cosine < 0.95, (
        f"cosine similarity {cosine:.4f} between a 4/4 and a 3/4 fingerprint is too high; "
        "a different bar structure must produce a distinguishable fingerprint or the "
        "scorecard could not tell the two grooves apart"
    )


def test_groove_and_meter_agree_on_pulses_per_bar() -> None:
    """The two used to duplicate this inference and aggregate differently -
    mode against median - which diverges on a noisy span list. A divergence
    means syncopation is computed against a different implied meter than
    detect_meter reports.
    """
    beats = np.arange(40) * 0.5
    downbeats = np.delete(beats[::4], 3)  # a dropped bar line, so spans are mixed
    grid = BeatGrid(beats=beats, downbeats=downbeats)

    assert METER_BY_PULSES.get(pulses_per_bar(grid)) == detect_meter(grid), (
        "analyze_groove and detect_meter disagree about the bar length; "
        "syncopation would be measured against the wrong meter"
    )


def test_percussive_equals_librosa_hpss_on_a_click_track(two_bars) -> None:
    """`_percussive` is a hand-rolled copy of librosa.effects.hpss's percussive
    branch, kept because hpss also computes the harmonic half we throw away.
    These two tests are the whole justification for that copy: they pin it to
    librosa exactly, so an unpinned librosa can never silently shift the
    192-bin fingerprint the scorecard is calibrated against.
    """
    _, expected = librosa.effects.hpss(two_bars)
    assert np.array_equal(_percussive(two_bars), expected), (
        "_percussive no longer reproduces librosa.effects.hpss on a click track"
    )


def test_percussive_equals_librosa_hpss_on_broadband_audio(broadband) -> None:
    _, expected = librosa.effects.hpss(broadband)
    assert np.array_equal(_percussive(broadband), expected), (
        "_percussive no longer reproduces librosa.effects.hpss on broadband audio; "
        "check the median-filter kernels, the softmask margin and the ISTFT length "
        "against the librosa source before touching the fingerprint contract"
    )
