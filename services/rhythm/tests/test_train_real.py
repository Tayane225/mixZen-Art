"""Training on real recordings: group-aware splits, honest floors, a loadable head."""

from __future__ import annotations

from pathlib import Path
from typing import Any

import numpy as np
import numpy.typing as npt
import pytest

from rhythm.head import RhythmHead, load_head_file, save_head
from rhythm.rhythm_features import FEATURE_DIM
from train.train_real import (
    Example,
    Prediction,
    build_head,
    candidate_models,
    chance_levels,
    choose_floor,
    deployment_decision,
    logo_predictions,
    nested_predictions,
    prior_predictions,
)


class RecordingModel:
    """Remembers which rows it was trained on, so leakage is observable."""

    seen: list[set[int]] = []

    def fit(self, x: npt.NDArray[np.float64], y: npt.NDArray[Any]) -> RecordingModel:
        RecordingModel.seen.append({int(v) for v in x[:, 0]})
        self.classes_ = np.unique(y)
        return self

    def predict_proba(self, x: npt.NDArray[np.float64]) -> npt.NDArray[np.float64]:
        return np.full((x.shape[0], self.classes_.size), 1.0 / self.classes_.size)


def test_leave_one_group_out_never_trains_on_the_held_out_group() -> None:
    RecordingModel.seen = []
    ids = np.arange(8, dtype=np.float64)
    x = np.column_stack([ids, np.zeros(8)])
    y = ["a", "a", "b", "b", "c", "c", "a", "b"]
    groups = ["g1", "g1", "g2", "g2", "g3", "g3", "g4", "g4"]
    predictions = logo_predictions(x, y, groups, RecordingModel, [str(i) for i in range(8)])

    assert len(predictions) == 8
    for group in sorted(set(groups)):
        members = {i for i, g in enumerate(groups) if g == group}
        trained_on = RecordingModel.seen[sorted(set(groups)).index(group)]
        assert not members & trained_on, f"group {group} leaked into its own training fold"


def _prediction(score: float, correct: bool) -> Prediction:
    return Prediction("p", "a", "a" if correct else "b", score, 0.5, ["a"])


def test_the_floor_is_the_lowest_that_meets_the_target() -> None:
    # Correct at >= 0.5. A 0.4 floor keeps six, five right: 83% meets the 80%
    # target. A 0.3 floor keeps seven, five right: 71% does not.
    predictions = [_prediction(s, s >= 0.5) for s in (0.9, 0.8, 0.7, 0.6, 0.55, 0.4, 0.3)]
    floor, _, achieved = choose_floor(predictions)
    assert achieved
    assert floor == pytest.approx(0.4)


def test_scores_that_do_not_predict_correctness_mean_no_floor() -> None:
    predictions = [_prediction(s, i % 2 == 0) for i, s in enumerate((0.9, 0.8, 0.7, 0.6, 0.5))]
    floor, _, achieved = choose_floor(predictions)
    assert not achieved
    assert floor > 1.0, "an unreachable floor is the honest setting"


def _examples() -> list[Example]:
    rng = np.random.default_rng(0)
    examples = []
    for family_index, family in enumerate(("cumbia", "gnawa", "samba")):
        for item in range(6):
            centre = family_index * 3.0
            examples.append(
                Example(
                    path=f"{family}/{item}.mp3",
                    slug=family,
                    group=f"{family}-artist-{item // 2}",
                    status="unverified",
                    source="test",
                    arrays={
                        "rhythm": rng.normal(centre, 0.3, FEATURE_DIM),
                        "clap": rng.normal(centre, 0.3, 512),
                        "groove": rng.normal(centre, 0.3, 194),
                        "zeroshot": np.full(20, 0.05),
                        "legacy": np.zeros(0),
                    },
                    meta={},
                )
            )
    return examples


def test_nested_evaluation_predicts_every_example_from_outside_its_group() -> None:
    examples = _examples()
    models = {"nearest-centroid": candidate_models()["nearest-centroid"]}
    predictions = nested_predictions(examples, models)
    assert len(predictions) == len(examples)
    accuracy = np.mean([p.predicted == p.truth for p in predictions])
    assert accuracy > 0.8, "well-separated families should be recovered across groups"


def test_a_head_trained_on_unverified_labels_never_asserts(tmp_path: Path) -> None:
    examples = _examples()
    models = candidate_models()
    nested = nested_predictions(examples, {"nearest-centroid": models["nearest-centroid"]})
    head = build_head(
        examples, "nearest-centroid", "rhythm", models, nested, assert_names=False, card={}
    )
    path = tmp_path / "rhythm-head.joblib"
    save_head(head, path)
    loaded = load_head_file(path)
    assert isinstance(loaded, RhythmHead)
    assert loaded.assert_names is False
    decision = loaded.decide(examples[0].arrays["rhythm"])
    assert decision.state in {"uncertain", "unknown"}
    assert decision.label is None


def test_a_head_on_verified_labels_may_name_when_held_out_scores_support_it(
    tmp_path: Path,
) -> None:
    examples = _examples()
    models = candidate_models()
    nested = nested_predictions(examples, {"nearest-centroid": models["nearest-centroid"]})
    head = build_head(
        examples, "nearest-centroid", "rhythm", models, nested, assert_names=True, card={}
    )
    assert head.assert_names, "held-out predictions on separable families should earn a floor"
    decision = head.decide(examples[0].arrays["rhythm"])
    assert (decision.state, decision.label) == ("named", "cumbia")


def _bare(path: str, slug: str, group: str) -> Example:
    return Example(
        path=path, slug=slug, group=group, status="unverified", source="test", arrays={}, meta={}
    )


def test_the_frequency_baseline_ranks_by_the_other_groups_only() -> None:
    examples = [
        _bare("a/1.mp3", "samba", "g1"),
        _bare("a/2.mp3", "samba", "g2"),
        _bare("a/3.mp3", "gnawa", "g3"),
        _bare("a/4.mp3", "cumbia", "g4"),
        _bare("a/5.mp3", "cumbia", "g4"),
    ]
    by_path = {p.path: p for p in prior_predictions(examples)}
    assert set(by_path) == {e.path for e in examples}
    # Held out g4 (both cumbias): only one family is left that is common - samba.
    assert by_path["a/4.mp3"].predicted == "samba"
    assert "cumbia" not in by_path["a/4.mp3"].ranked, "it saw its own held-out group"
    # Held out g1: cumbia (2 recordings) leads; gnawa and samba tie on one
    # recording in one group each and fall back to alphabetical order.
    assert by_path["a/1.mp3"].ranked == ["cumbia", "gnawa", "samba"]


def test_chance_is_one_in_the_number_of_families() -> None:
    assert chance_levels(12) == {"top1": 1 / 12, "top3": 3 / 12}
    assert chance_levels(2) == {"top1": 0.5, "top3": 1.0}


def test_a_head_that_does_not_beat_every_baseline_is_not_deployed() -> None:
    baselines = {"zero-shot": {"top3": 0.13}, "class frequency": {"top3": 0.30}}
    deploy, reason = deployment_decision(0.26, baselines, no_deploy=False)
    assert deploy is False
    assert "class frequency" in reason


def test_a_better_head_is_deployed_unless_told_not_to() -> None:
    baselines = {"zero-shot": {"top3": 0.13}, "class frequency": {"top3": 0.17}}
    assert deployment_decision(0.26, baselines, no_deploy=False)[0] is True
    deploy, reason = deployment_decision(0.26, baselines, no_deploy=True)
    assert deploy is False
    assert "--no-deploy" in reason
