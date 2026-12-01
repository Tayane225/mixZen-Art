"""Small estimators the trained head can pickle, kept in the installed package.

A head is unpickled by the analyser, where only `rhythm` is importable - the
`train/` directory is not installed. Any class a pickled head references must
therefore live here, or the head would load on the training machine and fail
with ModuleNotFoundError in the service.

Both expose `predict_proba` as a softmax over decision values. These are SCORES
that sum to one, not calibrated probabilities, and the head records
`calibrated = False` for them.
"""

from __future__ import annotations

from typing import Any

import numpy as np
import numpy.typing as npt
from sklearn.base import BaseEstimator, ClassifierMixin, clone


def _softmax(values: npt.NDArray[np.float64], temperature: float) -> npt.NDArray[np.float64]:
    scaled = values / max(temperature, 1e-9)
    scaled = scaled - scaled.max(axis=1, keepdims=True)
    weights = np.exp(scaled)
    return np.asarray(weights / weights.sum(axis=1, keepdims=True))


class DecisionSoftmax(ClassifierMixin, BaseEstimator):  # type: ignore[misc]
    """Wrap any classifier with decision_function so it yields scores.

    Used for linear SVMs: sklearn's own probability=True runs an internal
    five-fold Platt calibration that cannot work when a class has two examples.
    """

    def __init__(self, estimator: Any = None, temperature: float = 1.0) -> None:
        self.estimator = estimator
        self.temperature = temperature

    def fit(self, x: npt.NDArray[np.float64], y: Any) -> DecisionSoftmax:
        self.estimator_ = clone(self.estimator).fit(x, y)
        self.classes_ = self.estimator_.classes_
        return self

    def decision_function(self, x: npt.NDArray[np.float64]) -> npt.NDArray[np.float64]:
        decision = np.asarray(self.estimator_.decision_function(x), dtype=np.float64)
        if decision.ndim == 1:  # binary: sklearn returns one column
            decision = np.stack([-decision, decision], axis=1)
        return decision

    def predict_proba(self, x: npt.NDArray[np.float64]) -> npt.NDArray[np.float64]:
        return _softmax(self.decision_function(x), self.temperature)

    def predict(self, x: npt.NDArray[np.float64]) -> npt.NDArray[Any]:
        return np.asarray(np.asarray(self.classes_)[np.argmax(self.decision_function(x), axis=1)])


class CentroidSoftmax(ClassifierMixin, BaseEstimator):  # type: ignore[misc]
    """Nearest class centroid, scored by a softmax over negative distance.

    The simplest model that can work with one or two examples per class, which
    is the regime this corpus is in. Expects standardised input.
    """

    def __init__(self, temperature: float = 1.0) -> None:
        self.temperature = temperature

    def fit(self, x: npt.NDArray[np.float64], y: Any) -> CentroidSoftmax:
        labels = np.asarray(y)
        self.classes_ = np.unique(labels)
        self.centroids_ = np.vstack([x[labels == c].mean(axis=0) for c in self.classes_])
        return self

    def decision_function(self, x: npt.NDArray[np.float64]) -> npt.NDArray[np.float64]:
        distances = np.linalg.norm(x[:, None, :] - self.centroids_[None, :, :], axis=2)
        # Scale by the dimension so the temperature means the same thing for a
        # 335-d and an 847-d feature set.
        return np.asarray(-distances / np.sqrt(x.shape[1]))

    def predict_proba(self, x: npt.NDArray[np.float64]) -> npt.NDArray[np.float64]:
        return _softmax(self.decision_function(x), self.temperature)

    def predict(self, x: npt.NDArray[np.float64]) -> npt.NDArray[Any]:
        return np.asarray(np.asarray(self.classes_)[np.argmax(self.decision_function(x), axis=1)])
