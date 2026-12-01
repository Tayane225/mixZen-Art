"""Evaluation metrics, written out rather than borrowed, so each one is checkable.

Every function takes plain lists so the report can say exactly what was
computed. "Accuracy" is only ever called that when the labels are verified;
the report builder renames everything to "agreement" otherwise.
"""

from __future__ import annotations

from collections.abc import Callable, Sequence
from dataclasses import dataclass

import numpy as np


@dataclass(frozen=True)
class ClassScores:
    precision: float
    recall: float
    f1: float
    support: int


@dataclass(frozen=True)
class Classification:
    n: int
    accuracy: float
    balanced_accuracy: float
    macro_f1: float
    per_class: dict[str, ClassScores]
    classes: list[str]
    #: confusion[i][j] = count of true classes[i] predicted as classes[j].
    #: The last column is "(none)" for predictions outside `classes`/rejections.
    confusion: list[list[int]]


def _safe(numerator: float, denominator: float) -> float:
    return numerator / denominator if denominator > 0 else 0.0


def classify(
    truth: Sequence[str], predicted: Sequence[str | None], classes: Sequence[str]
) -> Classification:
    """Standard multi-class metrics over the classes present in `truth`.

    A None prediction (a rejection) counts as wrong for accuracy and recall,
    and lands in the confusion matrix's "(none)" column.
    """
    if len(truth) != len(predicted):
        raise ValueError("classify: truth and predictions differ in length")
    order = list(classes)
    index = {c: i for i, c in enumerate(order)}
    confusion = [[0] * (len(order) + 1) for _ in order]
    for t, p in zip(truth, predicted, strict=True):
        column = index.get(p, len(order)) if p is not None else len(order)
        confusion[index[t]][column] += 1

    per_class: dict[str, ClassScores] = {}
    recalls: list[float] = []
    f1s: list[float] = []
    for c in order:
        tp = sum(1 for t, p in zip(truth, predicted, strict=True) if t == c and p == c)
        fp = sum(1 for t, p in zip(truth, predicted, strict=True) if t != c and p == c)
        fn = sum(1 for t, p in zip(truth, predicted, strict=True) if t == c and p != c)
        precision = _safe(tp, tp + fp)
        recall = _safe(tp, tp + fn)
        f1 = _safe(2 * precision * recall, precision + recall)
        support = tp + fn
        per_class[c] = ClassScores(precision, recall, f1, support)
        if support > 0:
            recalls.append(recall)
            f1s.append(f1)

    correct = sum(1 for t, p in zip(truth, predicted, strict=True) if t == p)
    return Classification(
        n=len(truth),
        accuracy=_safe(correct, len(truth)),
        balanced_accuracy=float(np.mean(recalls)) if recalls else 0.0,
        macro_f1=float(np.mean(f1s)) if f1s else 0.0,
        per_class=per_class,
        classes=order,
        confusion=confusion,
    )


def top_k_agreement(truth: Sequence[str], ranked: Sequence[Sequence[str]], k: int) -> float:
    """Share of items whose true class is among the first k ranked candidates."""
    hits = sum(1 for t, r in zip(truth, ranked, strict=True) if t in list(r)[:k])
    return _safe(hits, len(truth))


@dataclass(frozen=True)
class CoveragePoint:
    threshold: float
    coverage: float
    accepted: int
    selective_accuracy: float


def risk_coverage(
    truth: Sequence[str], predicted: Sequence[str], scores: Sequence[float]
) -> list[CoveragePoint]:
    """Accuracy on the items kept, as the score floor rises.

    One point per distinct score, plus the "accept everything" point. A
    trustworthy model's selective accuracy rises as coverage falls; a flat or
    falling curve means its scores carry no information about correctness.
    """
    points: list[CoveragePoint] = []
    thresholds = sorted({0.0, *(float(s) for s in scores)})
    for threshold in thresholds:
        kept = [(t, p) for t, p, s in zip(truth, predicted, scores, strict=True) if s >= threshold]
        if not kept:
            continue
        correct = sum(1 for t, p in kept if t == p)
        points.append(
            CoveragePoint(
                threshold=threshold,
                coverage=len(kept) / len(truth),
                accepted=len(kept),
                selective_accuracy=correct / len(kept),
            )
        )
    return points


def bootstrap_interval(
    truth: Sequence[str],
    predicted: Sequence[str | None],
    metric: Callable[[Sequence[str], Sequence[str | None]], float],
    *,
    resamples: int = 2000,
    seed: int = 0,
    level: float = 0.95,
) -> tuple[float, float]:
    """Percentile bootstrap interval over items.

    With a few dozen items this interval is wide, and that width is the point:
    it is what a reader needs to see before believing any single figure.
    """
    if not truth:
        return 0.0, 0.0
    rng = np.random.default_rng(seed)
    n = len(truth)
    values = []
    for _ in range(resamples):
        sample = rng.integers(0, n, n)
        values.append(metric([truth[i] for i in sample], [predicted[i] for i in sample]))
    tail = (1.0 - level) / 2.0
    return float(np.quantile(values, tail)), float(np.quantile(values, 1.0 - tail))


def accuracy(truth: Sequence[str], predicted: Sequence[str | None]) -> float:
    return _safe(sum(1 for t, p in zip(truth, predicted, strict=True) if t == p), len(truth))


def macro_f1(truth: Sequence[str], predicted: Sequence[str | None]) -> float:
    return classify(truth, predicted, sorted(set(truth))).macro_f1


def by_source(
    truth: Sequence[str], predicted: Sequence[str | None], sources: Sequence[str]
) -> dict[str, tuple[int, float]]:
    """(items, accuracy) for each recording source."""
    result: dict[str, tuple[int, float]] = {}
    for source in sorted(set(sources)):
        pairs = [(t, p) for t, p, s in zip(truth, predicted, sources, strict=True) if s == source]
        result[source] = (len(pairs), accuracy([t for t, _ in pairs], [p for _, p in pairs]))
    return result
