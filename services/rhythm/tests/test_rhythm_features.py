"""The rhythm-structure representation separates STRUCTURE, not timbre.

Every pattern here uses the same two sounds - one kick, one hat - so any
difference the features see comes from where those sounds are placed. That is
the property the classifier depends on: a one-drop and a four-on-the-floor
played on the same kit must look different, and the same groove at two tempos
must look the same.
"""

from __future__ import annotations

import numpy as np
import numpy.typing as npt
import pytest

from rhythm.beats import BeatGrid
from rhythm.rhythm_features import (
    FEATURE_DIM,
    FEATURE_LAYOUT,
    FEATURE_VERSION,
    RhythmStructure,
    extract_rhythm_structure,
    feature_slices,
    onset_bands,
)
from tests.pattern_fixtures import SR, make_pattern


def _cosine(a: npt.NDArray[np.float64], b: npt.NDArray[np.float64]) -> float:
    return float(a @ b / max(float(np.linalg.norm(a) * np.linalg.norm(b)), 1e-12))


def _structure(
    *,
    bpm: float = 120.0,
    kick_beats: tuple[float, ...] = (0.0, 1.0, 2.0, 3.0),
    hat_fractions: tuple[float, ...] = (0.5,),
    pulses: int = 4,
) -> RhythmStructure:
    audio, grid = make_pattern(
        bpm=bpm, pulses_per_bar=pulses, bars=12, kick_beats=kick_beats, hat_fractions=hat_fractions
    )
    return extract_rhythm_structure(
        audio, SR, grid, tempo_bpm=bpm, tempo_confidence=1.0, meter="4/4"
    )


def test_the_layout_covers_the_vector_exactly_once() -> None:
    slices = feature_slices()
    covered = sorted(i for s in slices.values() for i in range(s.start, s.stop))
    assert covered == list(range(FEATURE_DIM)), "feature blocks overlap or leave gaps"
    assert [name for name, _ in FEATURE_LAYOUT] == list(slices), "slice order drifted from layout"
    assert FEATURE_VERSION.startswith("rf@")


def test_four_on_the_floor_puts_the_low_end_on_every_beat() -> None:
    four = _structure(kick_beats=(0.0, 1.0, 2.0, 3.0))
    assert four.low_accents == (1, 2, 3, 4), f"low accents read as {four.low_accents}"


def test_a_one_drop_puts_the_low_end_on_beat_three_only() -> None:
    one_drop = _structure(kick_beats=(2.0,))
    assert one_drop.low_accents == (3,), f"low accents read as {one_drop.low_accents}"


def test_same_kit_different_placement_gives_different_bar_patterns() -> None:
    """The case CLAP cannot separate: identical sounds, different rhythm."""
    four = _structure(kick_beats=(0.0, 1.0, 2.0, 3.0))
    one_drop = _structure(kick_beats=(2.0,))
    bar = feature_slices()["bar_pattern"]
    similarity = _cosine(four.vector[bar], one_drop.vector[bar])
    assert similarity < 0.9, (
        f"bar patterns of a four-on-the-floor and a one-drop on the same kit are {similarity:.3f} "
        "similar; the representation is not seeing where the kick lands"
    )


def test_off_beat_hats_are_recognised_as_off_beat() -> None:
    assert _structure(hat_fractions=(0.5,)).high_offbeat is True
    assert _structure(hat_fractions=(0.0,)).high_offbeat is False


def test_triplet_subdivision_reads_as_ternary_and_eighths_do_not() -> None:
    triplets = _structure(hat_fractions=(1 / 3, 2 / 3), kick_beats=(0.0,))
    eighths = _structure(hat_fractions=(0.5,), kick_beats=(0.0,))
    assert triplets.ternary_index > 0.6, f"triplets read {triplets.ternary_index:.2f}"
    assert eighths.ternary_index < 0.3, f"eighths read {eighths.ternary_index:.2f}"


def test_the_same_groove_at_two_tempos_has_the_same_pattern() -> None:
    """Tempo normalisation: patterns are measured in beats, not seconds."""
    slow = _structure(bpm=100.0, kick_beats=(0.0, 2.0))
    fast = _structure(bpm=125.0, kick_beats=(0.0, 2.0))
    slices = feature_slices()
    for block in ("beat_pattern", "bar_pattern", "periodicity"):
        similarity = _cosine(slow.vector[slices[block]], fast.vector[slices[block]])
        assert similarity > 0.9, f"{block} changed with tempo: similarity {similarity:.3f}"


def test_the_vector_is_finite_and_the_right_width() -> None:
    vector = _structure().vector
    assert vector.shape == (FEATURE_DIM,)
    assert np.all(np.isfinite(vector))


def test_silence_produces_a_finite_zero_pattern_not_a_crash() -> None:
    beats = np.arange(17, dtype=np.float64) * 0.5 + 0.25
    grid = BeatGrid(beats=beats, downbeats=beats[::4])
    silent = np.zeros(int(10 * SR), dtype=np.float32)
    structure = extract_rhythm_structure(
        silent, SR, grid, tempo_bpm=120.0, tempo_confidence=0.0, meter="4/4"
    )
    assert np.all(np.isfinite(structure.vector))
    assert structure.low_accents == ()


@pytest.mark.parametrize("sr", [8_000, 22_050, 96_000], ids=["8k", "22k", "96k"])
def test_unusual_sample_rates_are_handled(sr: int) -> None:
    rng = np.random.default_rng(0)
    audio = (rng.standard_normal(sr * 6) * 0.1).astype(np.float32)
    reading = onset_bands(audio, sr)
    assert reading.bands.shape[0] == 3
    assert np.all(np.isfinite(reading.full))
    assert reading.band_energy.sum() == pytest.approx(1.0)


def test_fewer_than_two_beats_is_refused() -> None:
    audio, _ = make_pattern(
        bpm=120.0, pulses_per_bar=4, bars=4, kick_beats=(0.0,), hat_fractions=()
    )
    with pytest.raises(ValueError, match="two beats"):
        extract_rhythm_structure(
            audio,
            SR,
            BeatGrid(beats=np.array([0.5]), downbeats=np.array([0.5])),
            tempo_bpm=120.0,
            tempo_confidence=1.0,
            meter="4/4",
        )


def test_an_unknown_meter_is_refused() -> None:
    audio, grid = make_pattern(
        bpm=120.0, pulses_per_bar=4, bars=4, kick_beats=(0.0,), hat_fractions=()
    )
    with pytest.raises(ValueError, match="meter"):
        extract_rhythm_structure(
            audio, SR, grid, tempo_bpm=120.0, tempo_confidence=1.0, meter="11/16"
        )
