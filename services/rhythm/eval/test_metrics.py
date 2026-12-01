"""The evaluation metrics, checked against values worked out by hand."""

from __future__ import annotations

import pytest

from eval.metrics import (
    accuracy,
    bootstrap_interval,
    by_source,
    classify,
    risk_coverage,
    top_k_agreement,
)


def test_perfect_predictions_score_one_everywhere() -> None:
    result = classify(["a", "b", "b"], ["a", "b", "b"], ["a", "b"])
    assert (result.accuracy, result.balanced_accuracy, result.macro_f1) == (1.0, 1.0, 1.0)


def test_hand_computed_case() -> None:
    # truth a a b b ; predicted a b b b
    # a: tp1 fp0 fn1 -> P1 R.5 F.667 ; b: tp2 fp1 fn0 -> P.667 R1 F.8
    result = classify(["a", "a", "b", "b"], ["a", "b", "b", "b"], ["a", "b"])
    assert result.accuracy == pytest.approx(0.75)
    assert result.balanced_accuracy == pytest.approx(0.75)
    assert result.macro_f1 == pytest.approx((2 / 3 + 0.8) / 2)
    assert result.confusion == [[1, 1, 0], [0, 2, 0]]


def test_a_rejection_counts_as_wrong_and_lands_in_the_none_column() -> None:
    result = classify(["a", "b"], ["a", None], ["a", "b"])
    assert result.accuracy == pytest.approx(0.5)
    assert result.confusion[1] == [0, 0, 1]


def test_top_k_agreement() -> None:
    ranked = [["x", "a", "y"], ["b", "x", "y"], ["x", "y", "z"]]
    assert top_k_agreement(["a", "b", "c"], ranked, 1) == pytest.approx(1 / 3)
    assert top_k_agreement(["a", "b", "c"], ranked, 3) == pytest.approx(2 / 3)


def test_risk_coverage_rises_when_scores_predict_correctness() -> None:
    truth = ["a", "a", "a", "a"]
    predicted = ["a", "a", "b", "b"]
    scores = [0.9, 0.8, 0.3, 0.2]
    curve = risk_coverage(truth, predicted, scores)
    full = next(p for p in curve if p.coverage == 1.0)
    strict = next(p for p in curve if p.threshold == 0.8)
    assert full.selective_accuracy == pytest.approx(0.5)
    assert strict.selective_accuracy == pytest.approx(1.0)
    assert strict.coverage == pytest.approx(0.5)


def test_bootstrap_interval_contains_the_point_estimate_and_is_wide_on_few_items() -> None:
    truth = ["a", "b", "c", "d", "e", "f"]
    predicted: list[str | None] = ["a", "b", "x", "x", "x", "x"]
    low, high = bootstrap_interval(truth, predicted, accuracy, resamples=500)
    assert low <= accuracy(truth, predicted) <= high
    assert high - low > 0.3, "six items cannot support a narrow interval"


def test_by_source_reports_items_and_accuracy() -> None:
    result = by_source(["a", "a", "b"], ["a", "x", "b"], ["s1", "s1", "s2"])
    assert result == {"s1": (2, 0.5), "s2": (1, 1.0)}
