"""The v2 head: named only when it should be, uncertain or unknown otherwise."""

from __future__ import annotations

from pathlib import Path

import numpy as np
import numpy.typing as npt
import pytest
from sklearn.decomposition import PCA
from sklearn.linear_model import LogisticRegression
from sklearn.pipeline import Pipeline
from sklearn.preprocessing import StandardScaler

from rhythm.head import (
    HeadMismatchError,
    LegacyHead,
    OodReference,
    RhythmHead,
    Thresholds,
    load_head_file,
    save_head,
)

DIM = 6
CLASSES = ["cumbia", "gnawa", "samba"]


def _data() -> tuple[npt.NDArray[np.float64], list[str]]:
    rng = np.random.default_rng(0)
    centres = {"cumbia": 0.0, "gnawa": 4.0, "samba": 8.0}
    x = np.vstack([rng.normal(centres[c], 0.3, size=(12, DIM)) for c in CLASSES])
    y = [c for c in CLASSES for _ in range(12)]
    return x, y


def _head(*, assert_names: bool = True, min_score: float = 0.5, groups: int = 6) -> RhythmHead:
    x, y = _data()
    pipeline = Pipeline([("scale", StandardScaler()), ("lr", LogisticRegression(C=1.0))])
    pipeline.fit(x, y)
    transform = Pipeline([("scale", StandardScaler()), ("pca", PCA(n_components=3))]).fit(x)
    reference = np.asarray(transform.transform(x), dtype=np.float64)
    return RhythmHead(
        pipeline=pipeline,
        classes=list(pipeline.classes_),
        feature_version="rf@test",
        feature_blocks=["rhythm"],
        feature_dim=DIM,
        thresholds=Thresholds(min_score=min_score, min_margin=0.2, min_class_groups=3),
        ood=OodReference(transform=transform, reference=reference, threshold=2.0),
        calibrated=False,
        assert_names=assert_names,
        class_groups={c: groups for c in CLASSES},
        card={},
        model_id="test",
    )


def _point(centre: float) -> npt.NDArray[np.float64]:
    return np.full(DIM, centre, dtype=np.float64)


def test_a_clear_in_distribution_example_is_named() -> None:
    decision = _head().decide(_point(4.0))
    assert decision.state == "named"
    assert decision.label == "gnawa"
    assert decision.candidates[0].slug == "gnawa"
    assert len(decision.candidates) == 3


def test_a_head_on_unverified_labels_suggests_but_never_names() -> None:
    decision = _head(assert_names=False).decide(_point(4.0))
    assert decision.state == "uncertain"
    assert decision.label is None
    assert decision.candidates[0].slug == "gnawa", "the best guess should still be offered"
    assert "verified" in decision.reason


def test_suggestions_state_their_held_out_skill_against_chance() -> None:
    head = _head(assert_names=False)
    head.card = {"nestedTop3": 0.26, "chanceTop3": 0.25, "families": 12}
    reason = head.decide(_point(4.0)).reason
    assert "26%" in reason
    assert "25%" in reason
    assert "12 families" in reason


def test_a_head_without_a_skill_figure_says_nothing_about_one() -> None:
    reason = _head(assert_names=False).decide(_point(4.0)).reason
    assert "%" not in reason


def test_a_recording_unlike_the_training_set_is_unknown() -> None:
    decision = _head().decide(_point(60.0))
    assert decision.state == "unknown"
    assert decision.label is None
    assert decision.ood_distance is not None and decision.ood_distance > 2.0


def test_a_tie_between_two_families_is_uncertain() -> None:
    """Halfway between two clusters the model cannot tell them apart."""
    decision = _head().decide(_point(2.0))
    assert decision.state in {"uncertain", "unknown"}
    assert decision.label is None


def test_a_family_seen_in_too_few_recordings_is_never_named() -> None:
    decision = _head(groups=1).decide(_point(4.0))
    assert decision.state == "uncertain"
    assert "independent recording" in decision.reason


def test_an_unreachable_floor_means_candidates_only() -> None:
    """What training writes when CV found no trustworthy floor."""
    decision = _head(min_score=1.01).decide(_point(4.0))
    assert decision.state == "uncertain"


def test_the_wrong_feature_width_is_refused_not_scored() -> None:
    with pytest.raises(HeadMismatchError):
        _head().decide(np.zeros(DIM + 1))


def test_a_v2_head_round_trips_through_disk(tmp_path: Path) -> None:
    path = tmp_path / "rhythm-head.joblib"
    save_head(_head(), path)
    loaded = load_head_file(path)
    assert isinstance(loaded, RhythmHead)
    assert loaded.decide(_point(8.0)).label == "samba"
    assert loaded.model_id, "a loaded head must carry a content identity for the profile cache"


def test_a_bare_pipeline_loads_as_a_legacy_head_that_only_suggests(tmp_path: Path) -> None:
    import joblib

    x, y = _data()
    pipeline = Pipeline([("scale", StandardScaler()), ("lr", LogisticRegression())]).fit(x, y)
    path = tmp_path / "head.joblib"
    joblib.dump(pipeline, path)

    loaded = load_head_file(path)
    assert isinstance(loaded, LegacyHead)
    decision = loaded.decide(_point(4.0))
    assert decision.state == "uncertain"
    assert decision.label is None
    assert decision.candidates[0].slug == "gnawa"


def test_a_dict_that_is_not_a_head_is_refused(tmp_path: Path) -> None:
    import joblib

    path = tmp_path / "head.joblib"
    joblib.dump({"macro_f1": 0.7}, path)
    with pytest.raises(HeadMismatchError, match="dict"):
        load_head_file(path)
