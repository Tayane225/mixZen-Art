"""The trained rhythm-family head: a classifier that can say it does not know.

Two on-disk formats are read.

**v2** (what train/train_real.py writes) is a dict carrying everything a
prediction needs to be honest about itself:

- the feature version and blocks it was fitted on, checked at load so a head
  fitted on one feature layout can never silently score another;
- the class list, in the classifier's own order;
- naming thresholds - a score floor, a top-1/top-2 margin, per-class floors -
  chosen from cross-validated predictions, never from the training fit;
- an out-of-distribution reference: the training set mapped into a reduced
  standardised space, and the nearest-neighbour distance beyond which a
  recording is "unlike anything this model was trained on";
- whether its scores are calibrated probabilities, and whether it may assert a
  name at all. A head fitted on labels nobody has verified by ear records
  `assert_names = False`: its guesses are candidates, never claims.

**v1** is the bare sklearn pipeline the first head was saved as (an MLP over
the 716-d CLAP+fingerprint vector, fitted on generated audio). It is still
loadable, so an existing install keeps working, but its scores are raw MLP
outputs with no OOD reference - it named 20 of 27 real recordings and agreed
with none. It is therefore only ever allowed to suggest candidates.
"""

from __future__ import annotations

import hashlib
from dataclasses import dataclass, field
from pathlib import Path
from typing import Any, Literal

import numpy as np
import numpy.typing as npt

HEAD_FORMAT = "mixzen-rhythm-head"
HEAD_FORMAT_VERSION = 2
TOP_CANDIDATES = 3

LabelState = Literal["named", "uncertain", "unknown"]
ConfidenceKind = Literal["calibrated", "uncalibrated"]


class HeadMismatchError(ValueError):
    """The head on disk cannot score the features this analyser builds."""


@dataclass(frozen=True)
class Candidate:
    slug: str
    score: float


@dataclass(frozen=True)
class HeadDecision:
    state: LabelState
    label: str | None
    score: float
    candidates: tuple[Candidate, ...]
    reason: str
    ood_distance: float | None = None


@dataclass
class Thresholds:
    #: Top-1 score floor. Above 1.0 means "never name" - the honest setting
    #: when cross-validation found no floor that made names trustworthy.
    min_score: float
    #: Minimum gap between the top two scores.
    min_margin: float
    #: Per-class floors, for classes whose CV evidence supports one.
    per_class: dict[str, float] = field(default_factory=dict)
    #: Training groups a class needs before the head may name it at all.
    min_class_groups: int = 3


@dataclass
class OodReference:
    """Training vectors in a reduced, standardised space, and a distance cutoff."""

    transform: Any  # sklearn transformer: raw features -> reduced space
    reference: npt.NDArray[np.float64]
    threshold: float

    def distance(self, features: npt.NDArray[np.float64]) -> float:
        point = np.asarray(self.transform.transform(features.reshape(1, -1)), dtype=np.float64)[0]
        return float(np.min(np.linalg.norm(self.reference - point, axis=1)))


def held_out_skill(card: dict[str, Any]) -> str | None:
    """What the head's suggestions are worth, from its own model card.

    Stated beside the candidates so they are never read as better than they
    are: when this figure is close to chance, the suggestions are close to a
    guess, and the person looking at them should know it.
    """
    top3 = card.get("nestedTop3")
    chance = card.get("chanceTop3")
    families = card.get("families")
    if not isinstance(top3, int | float) or not isinstance(chance, int | float):
        return None
    among = f" among its {families} families" if isinstance(families, int) else ""
    return (
        f"on recordings it had never heard, its three suggestions held the (unverified) label "
        f"{top3:.0%} of the time, against {chance:.0%} for a random guess{among}"
    )


@dataclass
class RhythmHead:
    """A v2 head. Build with train/train_real.py; load with load_head_file."""

    pipeline: Any
    classes: list[str]
    feature_version: str
    feature_blocks: list[str]
    feature_dim: int
    thresholds: Thresholds
    ood: OodReference | None
    calibrated: bool
    assert_names: bool
    class_groups: dict[str, int]
    card: dict[str, Any]
    model_id: str = ""

    @property
    def confidence_kind(self) -> ConfidenceKind:
        return "calibrated" if self.calibrated else "uncalibrated"

    @property
    def description(self) -> str:
        blocks = "+".join(self.feature_blocks)
        version = f"v{HEAD_FORMAT_VERSION}"
        return f"rhythm-head {version} {self.model_id} ({self.feature_version}; {blocks})"

    def scores(self, features: npt.NDArray[np.float64]) -> npt.NDArray[np.float64]:
        if features.shape != (self.feature_dim,):
            raise HeadMismatchError(
                f"head expects {self.feature_dim} features, got {features.shape}"
            )
        probabilities = self.pipeline.predict_proba(features.reshape(1, -1))[0]
        return np.asarray(probabilities, dtype=np.float64)

    def decide(self, features: npt.NDArray[np.float64]) -> HeadDecision:
        scores = self.scores(features)
        order = np.argsort(scores)[::-1]
        candidates = tuple(
            Candidate(self.classes[int(i)], float(scores[int(i)])) for i in order[:TOP_CANDIDATES]
        )
        top = candidates[0]
        margin = top.score - (candidates[1].score if len(candidates) > 1 else 0.0)

        distance = self.ood.distance(features) if self.ood is not None else None
        if self.ood is not None and distance is not None and distance > self.ood.threshold:
            return HeadDecision(
                "unknown",
                None,
                top.score,
                candidates,
                "This recording is unlike every recording the model was trained on "
                f"(distance {distance:.2f} > {self.ood.threshold:.2f}), so it does not guess.",
                distance,
            )

        reasons: list[str] = []
        if not self.assert_names:
            reasons.append(
                "the model was trained on labels nobody has verified by ear, so it only suggests"
            )
            skill = held_out_skill(self.card)
            if skill is not None:
                reasons.append(skill)
        floor = self.thresholds.per_class.get(top.slug, self.thresholds.min_score)
        if top.score < floor:
            reasons.append(f"the top score {top.score:.2f} is below the {floor:.2f} floor")
        if margin < self.thresholds.min_margin:
            reasons.append(
                f"the top two candidates are only {margin:.2f} apart "
                f"(needs {self.thresholds.min_margin:.2f})"
            )
        if self.class_groups.get(top.slug, 0) < self.thresholds.min_class_groups:
            reasons.append(
                f"it has seen {top.slug} in only {self.class_groups.get(top.slug, 0)} "
                "independent recording(s)"
            )

        if reasons:
            return HeadDecision(
                "uncertain",
                None,
                top.score,
                candidates,
                "Not named: " + "; ".join(reasons) + ".",
                distance,
            )
        return HeadDecision(
            "named",
            top.slug,
            top.score,
            candidates,
            f"Named {top.slug}: score {top.score:.2f}, margin {margin:.2f}.",
            distance,
        )


@dataclass
class LegacyHead:
    """The v1 bare-pipeline head. Candidates only - see the module docstring."""

    pipeline: Any
    model_id: str = ""

    @property
    def classes(self) -> list[str]:
        return [str(c) for c in self.pipeline.classes_]

    @property
    def description(self) -> str:
        return f"legacy rhythm-head v1 {self.model_id} (generated-audio MLP, uncalibrated)"

    def decide(self, features: npt.NDArray[np.float64]) -> HeadDecision:
        scores = np.asarray(self.pipeline.predict_proba(features.reshape(1, -1))[0])
        order = np.argsort(scores)[::-1]
        candidates = tuple(
            Candidate(self.classes[int(i)], float(scores[int(i)])) for i in order[:TOP_CANDIDATES]
        )
        return HeadDecision(
            "uncertain",
            None,
            candidates[0].score,
            candidates,
            "Not named: the legacy head was trained on generated audio, has no "
            "out-of-distribution check and uncalibrated scores, so its top picks are "
            "shown as candidates only.",
        )


AnyHead = RhythmHead | LegacyHead


def file_identity(path: Path) -> str:
    """Short content hash of a head file - part of every cached profile's key."""
    digest = hashlib.sha256()
    with path.open("rb") as handle:
        while chunk := handle.read(1 << 16):
            digest.update(chunk)
    return digest.hexdigest()[:12]


def load_head_file(path: Path) -> AnyHead:
    """Read a v1 or v2 head. Raises HeadMismatchError for anything unusable."""
    import joblib

    loaded = joblib.load(path)
    identity = file_identity(path)

    if isinstance(loaded, dict):
        if loaded.get("format") != HEAD_FORMAT:
            raise HeadMismatchError(f"{path} is a dict but not a {HEAD_FORMAT} file")
        if loaded.get("format_version") != HEAD_FORMAT_VERSION:
            raise HeadMismatchError(
                f"{path} is head format v{loaded.get('format_version')}, "
                f"this analyser reads v{HEAD_FORMAT_VERSION}"
            )
        thresholds = Thresholds(**loaded["thresholds"])
        ood_data = loaded.get("ood")
        ood = (
            OodReference(
                transform=ood_data["transform"],
                reference=np.asarray(ood_data["reference"], dtype=np.float64),
                threshold=float(ood_data["threshold"]),
            )
            if ood_data
            else None
        )
        head = RhythmHead(
            pipeline=loaded["pipeline"],
            classes=[str(c) for c in loaded["classes"]],
            feature_version=str(loaded["feature_version"]),
            feature_blocks=[str(b) for b in loaded["feature_blocks"]],
            feature_dim=int(loaded["feature_dim"]),
            thresholds=thresholds,
            ood=ood,
            calibrated=bool(loaded["calibrated"]),
            assert_names=bool(loaded["assert_names"]),
            class_groups={str(k): int(v) for k, v in loaded["class_groups"].items()},
            card=dict(loaded.get("card", {})),
            model_id=identity,
        )
        if not callable(getattr(head.pipeline, "predict_proba", None)):
            raise HeadMismatchError(f"{path}: the stored pipeline cannot produce scores")
        if list(getattr(head.pipeline, "classes_", head.classes)) != head.classes:
            raise HeadMismatchError(f"{path}: stored class order disagrees with the pipeline")
        return head

    if not callable(getattr(loaded, "predict_proba", None)):
        raise HeadMismatchError(
            f"{path} unpickled as {type(loaded).__name__}, which cannot produce scores"
        )
    return LegacyHead(pipeline=loaded, model_id=identity)


def save_head(head: RhythmHead, path: Path) -> None:
    import joblib

    payload: dict[str, Any] = {
        "format": HEAD_FORMAT,
        "format_version": HEAD_FORMAT_VERSION,
        "pipeline": head.pipeline,
        "classes": head.classes,
        "feature_version": head.feature_version,
        "feature_blocks": head.feature_blocks,
        "feature_dim": head.feature_dim,
        "thresholds": {
            "min_score": head.thresholds.min_score,
            "min_margin": head.thresholds.min_margin,
            "per_class": head.thresholds.per_class,
            "min_class_groups": head.thresholds.min_class_groups,
        },
        "ood": (
            {
                "transform": head.ood.transform,
                "reference": head.ood.reference,
                "threshold": head.ood.threshold,
            }
            if head.ood is not None
            else None
        ),
        "calibrated": head.calibrated,
        "assert_names": head.assert_names,
        "class_groups": head.class_groups,
        "card": head.card,
    }
    path.parent.mkdir(parents=True, exist_ok=True)
    joblib.dump(payload, path)
