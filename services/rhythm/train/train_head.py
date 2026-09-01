"""Train the classifier head on PRECOMPUTED features.

Because embeddings are computed once by build_dataset and reused, training is
a matter of minutes on CPU and can be rerun every time user corrections
accumulate in rhythm_labels.
"""

from __future__ import annotations

from collections import Counter
from pathlib import Path
from typing import Any

import numpy as np
import numpy.typing as npt
from sklearn.metrics import f1_score
from sklearn.model_selection import StratifiedKFold

from rhythm.classify import RhythmClassifier

DEFAULT_MIN_PER_CLASS = 8


def train_from_arrays(
    features: npt.NDArray[np.float64],
    labels: list[str],
    *,
    max_iter: int = 400,
    folds: int = 4,
    min_per_class: int = DEFAULT_MIN_PER_CLASS,
) -> dict[str, Any]:
    counts = Counter(labels)
    thin = {label: n for label, n in counts.items() if n < min_per_class}
    if thin:
        raise ValueError(
            f"each class needs at least {min_per_class} examples; too few for: {thin}"
        )

    y = np.asarray(labels)
    n_splits = min(folds, min(counts.values()))
    if n_splits < 2:
        raise ValueError(
            f"cross-validation needs at least 2 folds, computed {n_splits} from "
            f"folds={folds} and the smallest class having {min(counts.values())} examples"
        )
    splitter = StratifiedKFold(n_splits=n_splits, shuffle=True, random_state=0)

    predictions = np.empty_like(y)
    for train_index, test_index in splitter.split(features, y):
        model = RhythmClassifier.fit(features[train_index], list(y[train_index]), max_iter=max_iter)
        for i in test_index:
            label, _ = model.predict(features[i], min_confidence=0.0)
            predictions[i] = label

    final = RhythmClassifier.fit(features, labels, max_iter=max_iter)
    classes = sorted(counts)
    return {
        "macro_f1": float(
            f1_score(y, predictions, average="macro", labels=classes, zero_division=0)
        ),
        "per_class_f1": {
            label: float(score)
            for label, score in zip(
                classes,
                f1_score(y, predictions, average=None, labels=classes, zero_division=0),
                strict=True,
            )
        },
        "class_counts": dict(counts),
        "model": final,
    }


def train_head(
    dataset: Path, out: Path, *, use_embedding: bool = True, use_rhythm: bool = True
) -> dict[str, Any]:
    from train.build_dataset import load_dataset

    features, labels = load_dataset(dataset, use_embedding=use_embedding, use_rhythm=use_rhythm)
    result = train_from_arrays(features, labels)
    result.pop("model").save(out)
    return result
