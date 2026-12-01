"""The shared naming step: three honest states, candidates, and an explanation."""

from __future__ import annotations

import json
from pathlib import Path

import numpy as np
import numpy.typing as npt
import pytest

from rhythm import naming as naming_module
from rhythm.meter import MeterReading
from rhythm.naming import (
    GrooveReading,
    explain,
    feature_vector,
    name_rhythm,
    zero_shot_decision,
)
from rhythm.rhythm_features import FEATURE_DIM, extract_rhythm_structure
from tests.pattern_fixtures import SR, make_pattern

PACKAGE_ROOT = Path(__file__).resolve().parents[1]
TAXONOMY_JSON = PACKAGE_ROOT.parents[1] / "packages" / "core" / "schema" / "taxonomy.json"


def _taxonomy() -> list[dict[str, str]]:
    raw = json.loads(TAXONOMY_JSON.read_text(encoding="utf-8"))
    return [{"slug": e["slug"], "description": e["description"]} for e in raw]


SLUGS = [entry["slug"] for entry in _taxonomy()]


def _groove(meter: MeterReading | None = None, swing: float = 0.5) -> GrooveReading:
    return GrooveReading(
        tempo_bpm=112.0,
        tempo_confidence=0.9,
        meter=meter or MeterReading("4/4", "pulse-count"),
        swing_ratio=swing,
        syncopation_index=0.2,
        fingerprint=np.zeros(192),
    )


def _peaked(index: int, peak: float) -> npt.NDArray[np.float64]:
    scores = np.full(len(SLUGS), (1.0 - peak) / (len(SLUGS) - 1))
    scores[index] = peak
    return scores


def test_the_taxonomy_has_twenty_families() -> None:
    assert len(SLUGS) == 20


@pytest.mark.parametrize("slug", SLUGS)
def test_every_family_can_be_named_when_the_evidence_is_strong(slug: str) -> None:
    """Every supported family is reachable through the naming step, by slug."""
    decision = zero_shot_decision(_peaked(SLUGS.index(slug), 0.6), SLUGS, threshold=0.15)
    assert decision.state == "named"
    assert decision.label == slug
    assert decision.candidates[0].slug == slug


@pytest.mark.parametrize("slug", SLUGS)
def test_every_family_is_only_suggested_when_the_evidence_is_weak(slug: str) -> None:
    decision = zero_shot_decision(_peaked(SLUGS.index(slug), 0.10), SLUGS, threshold=0.15)
    assert decision.state == "uncertain"
    assert decision.label is None
    assert decision.candidates[0].slug == slug


def test_scores_indistinguishable_from_chance_are_unknown() -> None:
    flat = np.full(len(SLUGS), 1.0 / len(SLUGS))
    flat[0] += 0.001
    decision = zero_shot_decision(flat / flat.sum(), SLUGS, threshold=0.15)
    assert decision.state == "unknown"
    assert decision.label is None


def test_without_a_head_naming_falls_back_to_zero_shot(monkeypatch: pytest.MonkeyPatch) -> None:
    import rhythm.zeroshot as zeroshot

    taxonomy = _taxonomy()
    monkeypatch.setattr(zeroshot, "zero_shot_scores", lambda _e, _t: _peaked(3, 0.08))
    result = name_rhythm(
        embedding=np.zeros(512), groove=_groove(), structure=None, taxonomy=taxonomy, head=None
    )
    assert result.source == "zero_shot"
    assert result.state == "uncertain"
    assert result.label is None, "a below-floor guess must never travel as the label"
    assert result.candidates[0].slug == SLUGS[3]
    assert result.confidence_kind == "uncalibrated"


def test_a_named_zero_shot_result_carries_the_label(monkeypatch: pytest.MonkeyPatch) -> None:
    import rhythm.zeroshot as zeroshot

    monkeypatch.setattr(zeroshot, "zero_shot_scores", lambda _e, _t: _peaked(5, 0.7))
    result = name_rhythm(
        embedding=np.zeros(512), groove=_groove(), structure=None, taxonomy=_taxonomy(), head=None
    )
    assert (result.state, result.label) == ("named", SLUGS[5])


def test_the_explanation_says_how_the_meter_was_found() -> None:
    assert "counted from the bar lines" in explain(_groove(), None)
    compound = explain(_groove(MeterReading("6/8", "compound")), None)
    assert "divides in three" in compound
    default = explain(_groove(MeterReading("4/4", "default")), None)
    assert "not measured" in default


def test_the_explanation_describes_the_low_end_and_the_feel() -> None:
    audio, grid = make_pattern(
        bpm=112.0, pulses_per_bar=4, bars=12, kick_beats=(0.0, 1.0, 2.0, 3.0), hat_fractions=(0.5,)
    )
    structure = extract_rhythm_structure(
        audio, SR, grid, tempo_bpm=112.0, tempo_confidence=0.9, meter="4/4"
    )
    text = explain(_groove(swing=0.68), structure)
    assert "112 bpm" in text
    assert "every beat" in text
    assert "off-beats" in text
    assert "swung" in text.lower()
    assert "syncopation 0.20 (low)" in text.lower()


def test_feature_blocks_are_assembled_in_the_order_the_head_recorded() -> None:
    audio, grid = make_pattern(
        bpm=120.0, pulses_per_bar=4, bars=8, kick_beats=(0.0,), hat_fractions=(0.5,)
    )
    structure = extract_rhythm_structure(
        audio, SR, grid, tempo_bpm=120.0, tempo_confidence=1.0, meter="4/4"
    )
    embedding = np.arange(512, dtype=np.float64)
    vector = feature_vector(
        ["clap", "rhythm"], structure=structure, embedding=embedding, groove=_groove()
    )
    assert vector is not None
    assert vector.shape == (512 + FEATURE_DIM,)
    assert np.array_equal(vector[:512], embedding)
    assert feature_vector(["rhythm"], structure=None, embedding=embedding, groove=_groove()) is None


def test_an_unknown_feature_block_is_an_error_not_a_silent_zero() -> None:
    with pytest.raises(ValueError, match="block"):
        feature_vector(["tempo"], structure=None, embedding=np.zeros(512), groove=_groove())


def test_zero_shot_model_name_is_stated() -> None:
    assert "zero-shot" in naming_module.ZERO_SHOT_MODEL
