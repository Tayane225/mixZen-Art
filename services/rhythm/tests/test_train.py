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
    assert result["macro_f1"] > 0.9, (
        f"macro F1 was {result['macro_f1']:.3f} on two clearly separable clusters; a correctly "
        "working trainer must score well here, so a low score means the training loop itself is "
        "broken, not that the underlying classification problem is hard"
    )


def test_training_is_reproducible() -> None:
    x, y = _separable()
    first = train_from_arrays(x, y, max_iter=120)["macro_f1"]
    second = train_from_arrays(x, y, max_iter=120)["macro_f1"]
    assert first == pytest.approx(second), (
        f"two runs on identical data produced different macro F1 ({first} vs {second}); an "
        "unseeded run makes every ablation comparison in the eval report meaningless, since a "
        "difference between arms could just be training noise rather than a real signal"
    )


def test_evaluate_reports_all_three_ablations() -> None:
    x, y = _separable()
    report = evaluate_from_arrays(x, y, max_iter=120)
    assert set(report["ablations"]) == {"concatenated", "clap_only", "rhythm_only"}, (
        f"got ablation keys {set(report['ablations'])}, expected exactly "
        "{'concatenated', 'clap_only', 'rhythm_only'}; the spec requires measuring all three "
        "arms so the rhythm-features claim is measured, not assumed"
    )
    for name, scores in report["ablations"].items():
        assert 0.0 <= scores["macro_f1"] <= 1.0, (
            f"{name} ablation reported macro_f1={scores['macro_f1']}, outside the valid [0, 1] "
            "range for an F1 score; a value outside this range means the scoring itself is "
            "broken, not that this ablation performed unusually well or badly"
        )


def test_evaluate_includes_per_class_scores() -> None:
    x, y = _separable()
    report = evaluate_from_arrays(x, y, max_iter=120)
    per_class = report["ablations"]["concatenated"]["per_class_f1"]
    assert set(per_class) == {"amapiano", "samba"}, (
        f"per_class_f1 keys were {set(per_class)}, expected exactly {{'amapiano', 'samba'}}; a "
        "missing or extra class here means the report can't be trusted to show which specific "
        "rhythm family the classifier is actually struggling with"
    )


def test_evaluate_records_the_analyzer_version() -> None:
    from rhythm.version import ANALYZER_VERSION

    x, y = _separable()
    report_version = evaluate_from_arrays(x, y, max_iter=60)["analyzerVersion"]
    assert report_version == ANALYZER_VERSION, (
        f"report recorded analyzerVersion={report_version!r}, expected {ANALYZER_VERSION!r}; "
        "without this stamp, a regression seen in a future eval report can't be attributed to "
        "a specific model version"
    )


def test_report_is_json_serialisable() -> None:
    x, y = _separable()
    json.dumps(evaluate_from_arrays(x, y, max_iter=60))


def test_training_rejects_a_class_with_too_few_examples() -> None:
    x, y = _separable(n_per_class=40)
    x = np.vstack([x, np.zeros((1, FEATURE_DIM))])
    y = y + ["gnawa"]
    with pytest.raises(ValueError, match="at least"):
        train_from_arrays(x, y, max_iter=60, min_per_class=5)


def test_training_rejects_too_few_folds() -> None:
    x, y = _separable()
    with pytest.raises(ValueError, match="folds"):
        train_from_arrays(x, y, max_iter=60, folds=1)
