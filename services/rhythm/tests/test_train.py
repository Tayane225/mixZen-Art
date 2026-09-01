import json

import numpy as np
import pytest

from rhythm.classify import FEATURE_DIM
from train.evaluate import evaluate_from_arrays
from train.train_head import train_from_arrays


def _separable(n_per_class: int = 40, seed: int = 0) -> tuple[np.ndarray, list[str]]:
    """Two linearly separable clusters, so a working trainer must score well."""
    rng = np.random.default_rng(seed)
    a = rng.normal(loc=0.0, scale=0.4, size=(n_per_class, FEATURE_DIM))
    b = rng.normal(loc=2.5, scale=0.4, size=(n_per_class, FEATURE_DIM))
    return np.vstack([a, b]), ["amapiano"] * n_per_class + ["samba"] * n_per_class


def test_training_learns_a_separable_problem() -> None:
    x, y = _separable()
    result = train_from_arrays(x, y, max_iter=200)
    assert result["macro_f1"] > 0.9


def test_training_is_reproducible() -> None:
    x, y = _separable()
    first = train_from_arrays(x, y, max_iter=120)["macro_f1"]
    second = train_from_arrays(x, y, max_iter=120)["macro_f1"]
    assert first == pytest.approx(second)


def test_evaluate_reports_all_three_ablations() -> None:
    x, y = _separable()
    report = evaluate_from_arrays(x, y, max_iter=120)
    assert set(report["ablations"]) == {"concatenated", "clap_only", "rhythm_only"}
    for name, scores in report["ablations"].items():
        assert 0.0 <= scores["macro_f1"] <= 1.0, name


def test_evaluate_includes_per_class_scores() -> None:
    x, y = _separable()
    report = evaluate_from_arrays(x, y, max_iter=120)
    per_class = report["ablations"]["concatenated"]["per_class_f1"]
    assert set(per_class) == {"amapiano", "samba"}


def test_evaluate_records_the_analyzer_version() -> None:
    from rhythm.version import ANALYZER_VERSION

    x, y = _separable()
    assert evaluate_from_arrays(x, y, max_iter=60)["analyzerVersion"] == ANALYZER_VERSION


def test_report_is_json_serialisable() -> None:
    x, y = _separable()
    json.dumps(evaluate_from_arrays(x, y, max_iter=60))


def test_training_rejects_a_class_with_too_few_examples() -> None:
    x, y = _separable(n_per_class=40)
    x = np.vstack([x, np.zeros((1, FEATURE_DIM))])
    y = y + ["gnawa"]
    with pytest.raises(ValueError, match="at least"):
        train_from_arrays(x, y, max_iter=60, min_per_class=5)
