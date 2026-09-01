import numpy as np
import pytest

from rhythm.beats import BeatGrid, track_beats
from rhythm.tempo import estimate_tempo, resolve_octave
from tests.fixtures import make_click_track

SR = 44100


@pytest.mark.parametrize("bpm", [70.0, 90.0, 101.0, 120.0, 128.0, 140.0, 174.0, 200.0])
def test_recovers_the_true_tempo_within_two_bpm(bpm: float) -> None:
    """subdivide=1 is REQUIRED. The spread of tempi is deliberate: 140 and 128
    both FAIL under a median-of-intervals estimator, so a narrow
    parametrisation would hide a real regression.
    """
    audio, _ = make_click_track(bpm=bpm, pulses_per_bar=4, bars=12, sr=SR, subdivide=1)
    estimate = estimate_tempo(track_beats(audio, SR))
    resolved = resolve_octave(estimate.bpm, bpm)
    assert abs(resolved - bpm) <= 2.0, (
        f"tempo {resolved:.2f} bpm differs from the true {bpm} by "
        f"{abs(resolved - bpm):.2f}, outside the 2 bpm product gate"
    )


def test_a_140_bpm_track_is_not_reported_as_70() -> None:
    audio, _ = make_click_track(bpm=140, pulses_per_bar=4, bars=12, sr=SR, subdivide=1)
    estimate = estimate_tempo(track_beats(audio, SR))
    resolved = resolve_octave(estimate.bpm, 140.0)
    assert abs(resolved - 140.0) <= 2.0, (
        f"resolved tempo {resolved:.2f} bpm strayed from 140 bpm; a half-time octave error "
        "here means the track would ship at the wrong tempo"
    )


@pytest.mark.parametrize(
    ("label", "extra"),
    [
        pytest.param("midpoint", [10.25, 14.75, 20.25], id="spurious-at-midpoint"),
        pytest.param("off-centre", [10.3, 14.8, 20.3], id="spurious-off-centre"),
        pytest.param("near-beat", [10.15, 14.85], id="spurious-near-beat"),
    ],
)
def test_spurious_beats_do_not_inflate_the_tempo(label: str, extra: list[float]) -> None:
    """Off-centre spurious beats are the hard case: a gap of 0.6 periods rounds
    to 1 and would be counted as a whole period, reading +3.14bpm. Only a
    closeness-to-integer test rejects it.
    """
    clean = np.arange(48) * 0.5  # exactly 120 bpm
    beats = np.sort(np.append(clean, extra))
    grid = BeatGrid(beats=beats, downbeats=beats[::4])

    estimate = estimate_tempo(grid)

    assert abs(estimate.bpm - 120.0) <= 2.0, (
        f"{label} spurious beats moved the tempo to {estimate.bpm:.2f}, outside the 2bpm gate"
    )


@pytest.mark.parametrize(
    "drop_indices",
    [
        pytest.param([20], id="dropped-beat"),
        pytest.param([10, 20, 30], id="dropped-beat-x3"),
    ],
)
def test_dropped_beats_do_not_deflate_the_tempo(drop_indices: list[int]) -> None:
    clean = np.arange(48) * 0.5
    with_gaps = np.delete(clean, drop_indices)
    grid = BeatGrid(beats=with_gaps, downbeats=with_gaps[::4])

    estimate_bpm = estimate_tempo(grid).bpm

    assert abs(estimate_bpm - 120.0) <= 2.0, (
        f"dropping beats at {drop_indices} moved the tempo to {estimate_bpm:.2f}, "
        "outside the 2bpm gate"
    )


def test_confidence_collapses_when_spurious_beats_are_the_majority() -> None:
    """The seed is a median, so a majority of spurious fragments corrupts it and
    the tempo goes wrong. That is unavoidable - what matters is that confidence
    says so rather than the caller trusting a bad number.
    """
    clean = np.arange(48) * 0.5
    beats = np.sort(np.append(clean, clean[:-1] + 0.3))
    grid = BeatGrid(beats=beats, downbeats=beats[::4])

    estimate = estimate_tempo(grid)

    assert estimate.confidence < 0.4, (
        f"confidence {estimate.confidence:.3f} is too high for a majority-spurious grid; "
        "a caller would trust a tempo the seed cannot support"
    )


def test_the_degraded_fallback_is_reported_as_untrustworthy() -> None:
    """When no gap sits close to an integer period, the fallback uses the
    round-only filter that measured 122.55-123.14bpm on spurious grids. It must
    never present as confident.
    """
    beats = np.cumsum(np.r_[0.0, np.tile([0.35, 0.65], 23)])
    grid = BeatGrid(beats=beats, downbeats=beats[::4])

    assert estimate_tempo(grid).confidence <= 0.3, "degraded fallback reported as trustworthy"


def test_discarded_gaps_cost_confidence() -> None:
    clean = np.arange(48) * 0.5
    spurious = np.sort(np.append(clean, [10.3, 14.8, 20.3]))

    clean_conf = estimate_tempo(BeatGrid(beats=clean, downbeats=clean[::4])).confidence
    spurious_conf = estimate_tempo(BeatGrid(beats=spurious, downbeats=spurious[::4])).confidence

    assert spurious_conf < clean_conf, (
        "discarding spurious gaps must cost confidence, or the caller cannot "
        "distinguish a clean grid from a salvaged one"
    )


def test_confidence_is_high_for_a_perfectly_regular_grid() -> None:
    grid = BeatGrid(beats=np.arange(32) * 0.5, downbeats=np.arange(8) * 2.0)
    confidence = estimate_tempo(grid).confidence
    assert confidence > 0.95, (
        f"confidence {confidence:.3f} is too low for a perfectly regular grid; "
        "a metronome-exact beat spacing should yield near-certain confidence"
    )


def test_confidence_drops_when_the_grid_is_irregular() -> None:
    jittered = np.cumsum(np.array([0.5, 0.62, 0.41, 0.71, 0.44, 0.66, 0.39, 0.70]))
    grid = BeatGrid(beats=jittered, downbeats=jittered[::4])
    confidence = estimate_tempo(grid).confidence
    assert confidence < 0.8, (
        f"confidence {confidence:.3f} is too high for a jittery grid; wildly uneven "
        "inter-beat intervals should be reflected as low confidence, not masked"
    )


def test_resolve_octave_matches_the_typescript_contract() -> None:
    assert resolve_octave(70.0, 140.0) == pytest.approx(140.0), (
        "a half-time detection (70 vs true 140) must double to 140, matching resolveTempoOctave"
    )
    assert resolve_octave(280.0, 140.0) == pytest.approx(140.0), (
        "a double-time detection (280 vs true 140) must halve to 140, matching resolveTempoOctave"
    )
    assert resolve_octave(44.0, 132.0) == pytest.approx(132.0), (
        "a third-time detection (44 vs true 132) must triple to 132, matching resolveTempoOctave"
    )
    assert resolve_octave(396.0, 132.0) == pytest.approx(132.0), (
        "a triplet-time detection (396 vs true 132) must divide by three to 132, matching "
        "resolveTempoOctave"
    )
    assert resolve_octave(100.0, 96.0) == pytest.approx(100.0), (
        "100 is already the closest candidate to reference 96 (ratio 1.04 beats halving's "
        "0.52), so resolve_octave must leave it unchanged, matching resolveTempoOctave"
    )


def test_resolve_octave_uses_log_space_not_linear() -> None:
    """The discriminating case: linear distance would pick 95
    (|95-140|=45 < |190-140|=50), log space correctly picks 190.

    Every other case above resolves identically under either metric, so
    without this one a regression to linear distance would pass silently —
    and this function gates whether a generated song may ship.
    """
    resolved = resolve_octave(95.0, 140.0)
    assert resolved == pytest.approx(190.0), (
        f"resolve_octave(95, 140) returned {resolved}, expected 190; a linear-distance "
        "implementation would wrongly return 95 here, which is exactly what this test guards "
        "against since it would let a divergence from the TypeScript twin ship silently"
    )


def test_resolve_octave_rejects_a_non_positive_reference() -> None:
    with pytest.raises(ValueError, match="must be positive"):
        resolve_octave(120.0, 0.0)
