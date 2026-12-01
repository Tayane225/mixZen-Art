"""Train and evaluate the rhythm head on REAL recordings, and report it honestly.

    python -m train.train_real                         # verified labels only (the default)
    python -m train.train_real --labels unverified     # provisional: metadata labels
    python -m train.train_real --labels unverified --include-suspect   # sensitivity run

What it does, in order:

1. Takes the rows of eval/manifest.csv allowed by the label policy, with the
   features eval/extract.py cached for them. `verified` (the default) means a
   person listened; `unverified` adds metadata labels, and then every figure
   is reported as AGREEMENT WITH METADATA, never as accuracy, and the head it
   writes may suggest candidates but never assert a name.
2. Compares candidate classifiers (logistic regression, linear and RBF SVMs,
   random forest, gradient boosting, nearest centroid, k-NN) across feature
   sets (rhythm structure, CLAP, both, the v1 groove block, rhythm + v1) with
   GROUP-AWARE leave-one-group-out cross-validation: an artist, a source item
   or a near-duplicate pair is held out whole, so no test recording has a
   sibling in training.
3. Estimates what the whole procedure would score on unseen recordings with
   NESTED cross-validation: model and feature set are chosen inside each
   training fold, so the selection itself cannot leak into the estimate.
4. Scores the zero-shot and legacy (generated-audio) heads on the same rows.
5. Chooses naming thresholds and an out-of-distribution cutoff from the
   held-out predictions - never from the training fit - and writes a v2 head
   with all of it recorded, plus a Markdown and JSON report.

Nothing is tuned against the held-out recording it is scored on, and the
report prints the confidence interval beside every headline figure.
"""

from __future__ import annotations

import argparse
import contextlib
import json
import sys
import warnings
from collections import Counter
from collections.abc import Callable, Iterator, Sequence
from dataclasses import asdict, dataclass, field
from datetime import date
from pathlib import Path
from typing import Any

import numpy as np
import numpy.typing as npt

HERE = Path(__file__).resolve().parent
SERVICE_ROOT = HERE.parent
EVAL_DIR = SERVICE_ROOT / "eval"

FEATURE_SETS: dict[str, list[str]] = {
    "rhythm": ["rhythm"],
    "clap": ["clap"],
    "rhythm+clap": ["rhythm", "clap"],
    "groove-v1": ["groove"],
    "rhythm+groove-v1": ["rhythm", "groove"],
}

#: Selective-accuracy target a naming floor must reach on held-out data.
TARGET_SELECTIVE_ACCURACY = 0.8
#: ...on at least this many held-out recordings, or the floor is not trusted.
MIN_ACCEPTED_FOR_FLOOR = 5
OOD_QUANTILE = 0.95
OOD_SLACK = 1.25
MIN_CLASS_GROUPS = 2


def candidate_models() -> dict[str, Callable[[], Any]]:
    """Every model here trains in well under a second on this corpus, on CPU."""
    from sklearn.ensemble import GradientBoostingClassifier, RandomForestClassifier
    from sklearn.linear_model import LogisticRegression
    from sklearn.neighbors import KNeighborsClassifier
    from sklearn.pipeline import Pipeline
    from sklearn.preprocessing import StandardScaler
    from sklearn.svm import SVC

    from rhythm.estimators import CentroidSoftmax, DecisionSoftmax

    def scaled(model: Any) -> Any:
        return Pipeline([("scale", StandardScaler()), ("model", model)])

    return {
        "logistic-regression": lambda: scaled(
            LogisticRegression(C=0.5, max_iter=5000, class_weight="balanced")
        ),
        "linear-svm": lambda: scaled(
            DecisionSoftmax(SVC(kernel="linear", C=0.05, class_weight="balanced"))
        ),
        "rbf-svm": lambda: scaled(
            DecisionSoftmax(SVC(kernel="rbf", C=1.0, gamma="scale", class_weight="balanced"))
        ),
        "random-forest": lambda: RandomForestClassifier(
            n_estimators=200, class_weight="balanced", random_state=0, n_jobs=1
        ),
        "gradient-boosting": lambda: GradientBoostingClassifier(
            n_estimators=50, max_depth=2, learning_rate=0.1, random_state=0
        ),
        "nearest-centroid": lambda: scaled(CentroidSoftmax(temperature=0.5)),
        "knn-3": lambda: scaled(KNeighborsClassifier(n_neighbors=3, weights="distance")),
    }


@dataclass
class Example:
    path: str
    slug: str
    group: str
    status: str
    source: str
    arrays: dict[str, npt.NDArray[np.float64]]
    meta: dict[str, Any]


@dataclass
class Prediction:
    path: str
    truth: str
    predicted: str
    score: float
    margin: float
    ranked: list[str]
    config: str = ""
    ood: bool = False


@dataclass
class ConfigResult:
    model: str
    features: str
    accuracy: float
    balanced_accuracy: float
    macro_f1: float
    top3: float


@dataclass
class Report:
    label_policy: str
    include_suspect: bool
    generated_on: str
    dataset: dict[str, Any]
    diagnostics: dict[str, Any]
    configs: list[ConfigResult] = field(default_factory=list)
    nested: dict[str, Any] = field(default_factory=dict)
    baselines: dict[str, Any] = field(default_factory=dict)
    head: dict[str, Any] = field(default_factory=dict)


# ---------------------------------------------------------------------------
# Data
# ---------------------------------------------------------------------------


def _source_of(collection: str, creator: str) -> str:
    """The recording's source for per-source results: its archive collection."""
    if collection:
        return collection
    return "uncollected (single uploads)" if creator else "unknown"


def load_examples(
    manifest: Path, *, policy: str, include_suspect: bool
) -> tuple[list[Example], dict[str, Any]]:
    from eval.corpus import duplicate_audio, read_manifest
    from eval.extract import read_cached

    allowed = {"verified"} if policy == "verified" else {"verified", "unverified"}
    if include_suspect:
        allowed.add("suspect")

    rows = [r for r in read_manifest(manifest) if r.origin == "real"]
    # Byte-identical audio is one recording whatever its status: counted twice
    # it inflates a family, and in two groups it leaks across folds.
    duplicates = duplicate_audio(rows)
    examples: list[Example] = []
    refused: list[dict[str, str]] = []
    missing: list[str] = []
    skipped_duplicates: list[str] = []
    excluded = Counter(r.labelStatus for r in rows if r.labelStatus not in allowed)
    for row in rows:
        if row.labelStatus not in allowed:
            continue
        if row.path in duplicates:
            skipped_duplicates.append(row.path)
            continue
        cached = read_cached(row.sha256) if row.sha256 else None
        if cached is None:
            missing.append(row.path)
            continue
        if not cached.arrays:
            refused.append(
                {
                    "path": row.path,
                    "stage": str(cached.meta.get("stage_failed")),
                    "error": str(cached.meta.get("error")),
                }
            )
            continue
        examples.append(
            Example(
                path=row.path,
                slug=row.slug,
                group=row.split_group,
                status=row.labelStatus,
                source=_source_of(row.collection, row.creator),
                arrays={k: np.asarray(v, dtype=np.float64) for k, v in cached.arrays.items()},
                meta=cached.meta,
            )
        )

    per_family: dict[str, dict[str, int]] = {}
    for example in examples:
        entry = per_family.setdefault(example.slug, {"recordings": 0, "groups": 0})
        entry["recordings"] += 1
    for slug in per_family:
        per_family[slug]["groups"] = len({e.group for e in examples if e.slug == slug})

    dataset = {
        "manifestRows": len(rows),
        "statusCounts": dict(Counter(r.labelStatus for r in rows)),
        "excludedByPolicy": dict(excluded),
        "usable": len(examples),
        "groups": len({e.group for e in examples}),
        "families": len(per_family),
        "perFamily": dict(sorted(per_family.items())),
        "refused": refused,
        "notExtracted": missing,
        "duplicateAudio": skipped_duplicates,
    }
    return examples, dataset


def matrix(examples: Sequence[Example], blocks: Sequence[str]) -> npt.NDArray[np.float64]:
    return np.vstack([np.concatenate([e.arrays[b] for b in blocks]) for e in examples])


# ---------------------------------------------------------------------------
# Cross-validation
# ---------------------------------------------------------------------------


@contextlib.contextmanager
def _quiet() -> Iterator[None]:
    """Silence convergence chatter from fits on two-example classes."""
    from sklearn.exceptions import ConvergenceWarning

    with warnings.catch_warnings():
        warnings.simplefilter("ignore", ConvergenceWarning)
        warnings.simplefilter("ignore", UserWarning)
        yield


def _rank(model: Any, x: npt.NDArray[np.float64]) -> list[tuple[list[str], list[float]]]:
    proba = np.asarray(model.predict_proba(x), dtype=np.float64)
    classes = [str(c) for c in model.classes_]
    out = []
    for row in proba:
        order = np.argsort(row)[::-1]
        out.append(([classes[i] for i in order], [float(row[i]) for i in order]))
    return out


def logo_predictions(
    x: npt.NDArray[np.float64],
    y: Sequence[str],
    groups: Sequence[str],
    make: Callable[[], Any],
    paths: Sequence[str],
) -> list[Prediction]:
    """Leave-one-group-out: every recording predicted by a model that never saw its group."""
    labels = np.asarray(y)
    group_array = np.asarray(groups)
    predictions: list[Prediction | None] = [None] * len(y)
    for group in sorted(set(groups)):
        test = group_array == group
        train = ~test
        if len(set(labels[train])) < 2:
            continue
        model = make().fit(x[train], labels[train])
        for index, (ranked, scores) in zip(
            np.flatnonzero(test), _rank(model, x[test]), strict=True
        ):
            predictions[index] = Prediction(
                path=paths[index],
                truth=str(labels[index]),
                predicted=ranked[0],
                score=scores[0],
                margin=scores[0] - (scores[1] if len(scores) > 1 else 0.0),
                ranked=ranked[:3],
            )
    return [p for p in predictions if p is not None]


def _inner_score(
    x: npt.NDArray[np.float64],
    y: npt.NDArray[Any],
    groups: npt.NDArray[Any],
    make: Callable[[], Any],
) -> float:
    """Macro-F1 of grouped K-fold inside a training fold, for model selection."""
    from sklearn.model_selection import GroupKFold

    from eval.metrics import macro_f1

    folds = min(4, len(set(groups)))
    if folds < 2:
        return 0.0
    truth: list[str] = []
    predicted: list[str | None] = []
    for train, test in GroupKFold(n_splits=folds).split(x, y, groups):
        if len(set(y[train])) < 2:
            continue
        model = make().fit(x[train], y[train])
        truth.extend(str(v) for v in y[test])
        predicted.extend(str(v) for v in model.predict(x[test]))
    return macro_f1(truth, predicted) if truth else 0.0


def nested_predictions(
    examples: Sequence[Example], models: dict[str, Callable[[], Any]]
) -> list[Prediction]:
    """Outer leave-one-group-out; model and features chosen INSIDE each training fold."""
    from sklearn.decomposition import PCA
    from sklearn.pipeline import Pipeline
    from sklearn.preprocessing import StandardScaler

    labels = np.asarray([e.slug for e in examples])
    groups = np.asarray([e.group for e in examples])
    matrices = {name: matrix(examples, blocks) for name, blocks in FEATURE_SETS.items()}
    results: list[Prediction] = []

    for group in sorted(set(groups)):
        test = groups == group
        train = ~test
        if len(set(labels[train])) < 2:
            continue
        best: tuple[float, str, str] | None = None
        for features, x in matrices.items():
            for model_name, make in models.items():
                score = _inner_score(x[train], labels[train], groups[train], make)
                if best is None or score > best[0]:
                    best = (score, model_name, features)
        assert best is not None
        _, model_name, features = best
        x = matrices[features]
        model = models[model_name]().fit(x[train], labels[train])

        # The OOD check this fold's head would apply, built on its training data.
        components = max(1, min(10, int(train.sum()) - 1))
        transform = Pipeline(
            [("scale", StandardScaler()), ("pca", PCA(n_components=components))]
        ).fit(x[train])
        reference = transform.transform(x[train])
        threshold = _ood_threshold(reference)

        for index, (ranked, scores) in zip(
            np.flatnonzero(test), _rank(model, x[test]), strict=True
        ):
            point = transform.transform(x[index : index + 1])[0]
            distance = float(np.min(np.linalg.norm(reference - point, axis=1)))
            results.append(
                Prediction(
                    path=examples[index].path,
                    truth=str(labels[index]),
                    predicted=ranked[0],
                    score=scores[0],
                    margin=scores[0] - (scores[1] if len(scores) > 1 else 0.0),
                    ranked=ranked[:3],
                    config=f"{model_name} / {features}",
                    ood=distance > threshold,
                )
            )
    return results


def _ood_threshold(reference: npt.NDArray[np.float64]) -> float:
    """95th percentile of leave-one-out nearest-neighbour distances, with slack."""
    if reference.shape[0] < 3:
        return float("inf")
    distances = np.linalg.norm(reference[:, None, :] - reference[None, :, :], axis=2)
    np.fill_diagonal(distances, np.inf)
    nearest = distances.min(axis=1)
    return float(np.quantile(nearest, OOD_QUANTILE) * OOD_SLACK)


def choose_floor(predictions: Sequence[Prediction]) -> tuple[float, float, bool]:
    """The lowest score floor whose held-out selective accuracy meets the target.

    Returns (min_score, min_margin, achieved). When no floor reaches
    TARGET_SELECTIVE_ACCURACY on at least MIN_ACCEPTED_FOR_FLOOR recordings the
    floor is set above 1.0: the head can then only suggest, which is the
    honest consequence of scores that do not predict correctness.
    """
    for margin in (0.0, 0.1, 0.2):
        for threshold in sorted({p.score for p in predictions}):
            kept = [p for p in predictions if p.score >= threshold and p.margin >= margin]
            if len(kept) < MIN_ACCEPTED_FOR_FLOOR:
                break
            accuracy = sum(p.predicted == p.truth for p in kept) / len(kept)
            if accuracy >= TARGET_SELECTIVE_ACCURACY:
                return float(threshold), float(margin), True
    return 1.01, 0.1, False


# ---------------------------------------------------------------------------
# Baselines and diagnostics
# ---------------------------------------------------------------------------


def baseline_predictions(
    examples: Sequence[Example], key: str, slugs: Sequence[str]
) -> list[Prediction]:
    """Rank the taxonomy by a cached score vector (zero-shot or legacy head)."""
    results = []
    for example in examples:
        scores = example.arrays.get(key)
        if scores is None or scores.size != len(slugs):
            continue
        order = np.argsort(scores)[::-1]
        ranked = [slugs[i] for i in order]
        results.append(
            Prediction(
                path=example.path,
                truth=example.slug,
                predicted=ranked[0],
                score=float(scores[order[0]]),
                margin=float(scores[order[0]] - scores[order[1]]),
                ranked=ranked[:3],
            )
        )
    return results


def prior_predictions(examples: Sequence[Example]) -> list[Prediction]:
    """The no-audio baseline: rank families by how common they are in training.

    Same leave-one-group-out split as everything else: each held-out group is
    ranked by the family counts of the OTHER groups (recordings, then groups,
    then name). A model that cannot beat this has learned nothing from the
    audio that the class balance did not already say.
    """
    labels = [e.slug for e in examples]
    groups = [e.group for e in examples]
    results: list[Prediction] = []
    for group in sorted(set(groups)):
        train = [i for i, g in enumerate(groups) if g != group]
        if not train:
            continue
        recordings = Counter(labels[i] for i in train)
        independent = Counter(slug for slug, _ in {(labels[i], groups[i]) for i in train})
        ranked = sorted(recordings, key=lambda s: (-recordings[s], -independent[s], s))
        total = sum(recordings.values())
        scores = [recordings[s] / total for s in ranked]
        for i, g in enumerate(groups):
            if g != group:
                continue
            results.append(
                Prediction(
                    path=examples[i].path,
                    truth=labels[i],
                    predicted=ranked[0],
                    score=scores[0],
                    margin=scores[0] - (scores[1] if len(scores) > 1 else 0.0),
                    ranked=ranked[:3],
                )
            )
    return results


def chance_levels(families: int) -> dict[str, float]:
    """Agreement a uniformly random ranking of `families` classes would reach."""
    if families < 1:
        return {"top1": 0.0, "top3": 0.0}
    return {"top1": 1 / families, "top3": min(3, families) / families}


def deployment_decision(
    nested_top3: float, baselines: dict[str, dict[str, Any]], *, no_deploy: bool
) -> tuple[bool, str]:
    """Deploy only a head whose nested top-3 beats EVERY baseline, prior included."""
    name, best = max(((n, float(s["top3"])) for n, s in baselines.items()), key=lambda b: b[1])
    better = nested_top3 > best
    deploy = better and not no_deploy
    verdict = (
        "better, so it is the live head"
        if deploy
        else "better, but --no-deploy was given, so it is NOT the live head"
        if better
        else "not better, so it is NOT the live head"
    )
    return deploy, (
        f"nested top-3 {nested_top3:.2f} vs the best baseline ({name}) {best:.2f}: {verdict}"
    )


def diagnose(examples: Sequence[Example], refused: Sequence[dict[str, str]]) -> dict[str, Any]:
    """Which stage is responsible for what - from the extraction metadata."""
    metas = [e.meta for e in examples]
    in_range = [m["tempoInFamilyRange"] for m in metas if m.get("tempoInFamilyRange")]
    zero_ranks = [m["zeroShotRankOfLabel"] for m in metas if m.get("zeroShotRankOfLabel")]
    legacy_ranks = [m["legacyHeadRankOfLabel"] for m in metas if m.get("legacyHeadRankOfLabel")]
    legacy_top = [m["legacyHeadTopScore"] for m in metas if m.get("legacyHeadTopScore") is not None]
    return {
        "measured": len(metas),
        "refused": [dict(r) for r in refused],
        "decodedByFfmpeg": sum(m.get("decoder") == "ffmpeg" for m in metas),
        "meterBasis": dict(Counter(m.get("meterBasis") for m in metas)),
        "meters": dict(Counter(m.get("meter") for m in metas)),
        "tempoInFamilyRangeRaw": sum(bool(r["raw"]) for r in in_range),
        "tempoInFamilyRangeOctaveResolved": sum(bool(r["octaveResolved"]) for r in in_range),
        "tempoChecked": len(in_range),
        "zeroShotStates": dict(Counter(m.get("zeroShotState") for m in metas)),
        "zeroShotMeanRankOfLabel": float(np.mean(zero_ranks)) if zero_ranks else None,
        "zeroShotLabelInTop3": sum(r <= 3 for r in zero_ranks),
        "zeroShotTopScoreMean": float(np.mean([m["zeroShotTopScore"] for m in metas]))
        if metas
        else None,
        "legacyMeanRankOfLabel": float(np.mean(legacy_ranks)) if legacy_ranks else None,
        "legacyLabelTop1": sum(r == 1 for r in legacy_ranks),
        "legacyTopScoreMean": float(np.mean(legacy_top)) if legacy_top else None,
        "chanceRank": 10.5,
    }


# ---------------------------------------------------------------------------
# The head
# ---------------------------------------------------------------------------


def build_head(
    examples: Sequence[Example],
    model_name: str,
    features: str,
    models: dict[str, Callable[[], Any]],
    nested: Sequence[Prediction],
    *,
    assert_names: bool,
    card: dict[str, Any],
) -> Any:
    from sklearn.decomposition import PCA
    from sklearn.pipeline import Pipeline
    from sklearn.preprocessing import StandardScaler

    from rhythm.head import OodReference, RhythmHead, Thresholds
    from rhythm.rhythm_features import FEATURE_VERSION

    blocks = FEATURE_SETS[features]
    x = matrix(examples, blocks)
    y = np.asarray([e.slug for e in examples])
    pipeline = models[model_name]().fit(x, y)

    components = max(1, min(10, len(examples) - 1))
    transform = Pipeline([("scale", StandardScaler()), ("pca", PCA(n_components=components))]).fit(
        x
    )
    reference = np.asarray(transform.transform(x), dtype=np.float64)

    min_score, min_margin, achieved = choose_floor(nested)
    class_groups = {
        str(c): len({e.group for e in examples if e.slug == c}) for c in pipeline.classes_
    }
    return RhythmHead(
        pipeline=pipeline,
        classes=[str(c) for c in pipeline.classes_],
        feature_version=FEATURE_VERSION if "rhythm" in blocks else "none",
        feature_blocks=blocks,
        feature_dim=int(x.shape[1]),
        thresholds=Thresholds(
            min_score=min_score, min_margin=min_margin, min_class_groups=MIN_CLASS_GROUPS
        ),
        ood=OodReference(
            transform=transform, reference=reference, threshold=_ood_threshold(reference)
        ),
        calibrated=False,
        assert_names=assert_names and achieved,
        class_groups=class_groups,
        card={**card, "floorAchievedOnHeldOut": achieved},
    )


# ---------------------------------------------------------------------------
# Reporting
# ---------------------------------------------------------------------------


def summarise(
    predictions: Sequence[Prediction],
    slugs_in_truth: Sequence[str],
    sources: dict[str, str],
) -> dict[str, Any]:
    from eval.metrics import (
        accuracy,
        bootstrap_interval,
        by_source,
        classify,
        macro_f1,
        risk_coverage,
        top_k_agreement,
    )

    truth = [p.truth for p in predictions]
    predicted: list[str | None] = [p.predicted for p in predictions]
    classes = sorted(set(slugs_in_truth))
    result = classify(truth, predicted, classes)
    curve = risk_coverage(truth, [p.predicted for p in predictions], [p.score for p in predictions])
    return {
        "n": result.n,
        "accuracy": result.accuracy,
        "accuracyCI95": bootstrap_interval(truth, predicted, accuracy),
        "balancedAccuracy": result.balanced_accuracy,
        "macroF1": result.macro_f1,
        "macroF1CI95": bootstrap_interval(truth, predicted, macro_f1),
        "top3": top_k_agreement(truth, [p.ranked for p in predictions], 3),
        "perClass": {k: asdict(v) for k, v in result.per_class.items()},
        "confusion": {"classes": result.classes, "matrix": result.confusion},
        "riskCoverage": [asdict(p) for p in curve],
        "ood": sum(p.ood for p in predictions),
        "oodCorrect": sum(p.ood and p.predicted == p.truth for p in predictions),
        "items": [asdict(p) for p in predictions],
        "bySource": by_source(
            truth, predicted, [sources.get(p.path, "unknown") for p in predictions]
        ),
    }


def _word(policy: str) -> str:
    return "accuracy" if policy == "verified" else "agreement with metadata labels"


def write_markdown(report: Report, path: Path) -> None:
    word = _word(report.label_policy)
    d = report.dataset
    diag = report.diagnostics
    lines: list[str] = [
        f"# Rhythm-family recognition — evaluation report ({report.generated_on})",
        "",
        "Generated by `python -m train.train_real`. Every figure below is measured on",
        "held-out REAL recordings with leave-one-group-out cross-validation.",
        "",
    ]
    if report.label_policy != "verified":
        lines += [
            "> **These are not accuracy figures.** No label in this run was verified by",
            "> listening. Every number measures agreement with archive.org metadata,",
            "> which the label audit shows is wrong for at least some rows. The head",
            "> written by this run may suggest candidates but is not allowed to assert",
            "> a name.",
            "",
        ]
    lines += [
        "## Dataset",
        "",
        f"- Label policy: **{report.label_policy}**"
        + (" (suspect rows included as a sensitivity check)" if report.include_suspect else ""),
        f"- Manifest rows: {d['manifestRows']} — status counts {d['statusCounts']}",
        f"- Excluded by policy: {d['excludedByPolicy']}",
        f"- Usable recordings: **{d['usable']}** in **{d['groups']}** independent groups, "
        f"covering **{d['families']}** of 20 families",
        f"- Refused by the analyser: {len(d['refused'])}; "
        f"not yet extracted: {len(d['notExtracted'])}; "
        f"skipped as duplicate audio: {len(d.get('duplicateAudio', []))}",
        "",
        "| Family | Recordings | Independent groups |",
        "|---|---|---|",
    ]
    for slug, counts in d["perFamily"].items():
        lines.append(f"| {slug} | {counts['recordings']} | {counts['groups']} |")
    lines += [
        "",
        "A family with one independent group is unpredictable by construction under",
        "leave-one-group-out: when its only group is held out, the model has never",
        'seen the class. That is the honest reading of "previously unseen recordings".',
        "",
        "## Pipeline diagnosis",
        "",
        f"- Measured {diag['measured']} recordings; refused: "
        + (
            ", ".join(f"`{r['path']}` ({r['stage']}: {r['error']})" for r in diag["refused"])
            or "none"
        ),
        f"- Decoded only thanks to the ffmpeg fallback: {diag['decodedByFfmpeg']}",
        f"- Meter basis: {diag['meterBasis']}; meters: {diag['meters']}",
        f"- Tempo inside the labelled family's typical range: {diag['tempoInFamilyRangeRaw']}"
        f"/{diag['tempoChecked']} raw, {diag['tempoInFamilyRangeOctaveResolved']}"
        f"/{diag['tempoChecked']} after octave resolution",
        f"- Zero-shot CLAP: states {diag['zeroShotStates']}; mean rank of the labelled "
        f"family {diag['zeroShotMeanRankOfLabel']} of 20 (chance is {diag['chanceRank']}); "
        f"label in top 3 for {diag['zeroShotLabelInTop3']}; mean top score "
        f"{diag['zeroShotTopScoreMean']} (chance 0.05)",
        f"- Legacy head (MLP on generated audio): label ranked first for "
        f"{diag['legacyLabelTop1']}; mean rank {diag['legacyMeanRankOfLabel']}; mean top score "
        f"{diag['legacyTopScoreMean']} — high confidence, little agreement: overconfident",
        "",
        f"## Candidate comparison (plain leave-one-group-out, {word})",
        "",
        "Optimistic by construction: the best of these rows was chosen after seeing all of",
        "them. The nested estimate below is the honest one.",
        "",
        "| Model | Features | Accuracy | Balanced acc. | Macro-F1 | Top-3 |",
        "|---|---|---|---|---|---|",
    ]
    for c in sorted(report.configs, key=lambda r: -r.macro_f1):
        lines.append(
            f"| {c.model} | {c.features} | {c.accuracy:.2f} | {c.balanced_accuracy:.2f} | "
            f"{c.macro_f1:.2f} | {c.top3:.2f} |"
        )

    def block(title: str, summary: dict[str, Any]) -> list[str]:
        lo, hi = summary["accuracyCI95"]
        flo, fhi = summary["macroF1CI95"]
        out = [
            f"### {title}",
            "",
            f"- n = {summary['n']}",
            f"- {word}: **{summary['accuracy']:.2f}** (95% CI {lo:.2f}–{hi:.2f})",
            f"- balanced: {summary['balancedAccuracy']:.2f}; macro-F1: {summary['macroF1']:.2f} "
            f"(95% CI {flo:.2f}–{fhi:.2f}); top-3: {summary['top3']:.2f}",
            "",
        ]
        return out

    nested = report.nested
    lines += ["", f"## Nested estimate on unseen recordings ({word})", ""]
    if nested:
        lines += block("Selected model per outer fold", nested["summary"])
        chance = nested.get("chance")
        if chance:
            lines += [
                f"For scale: a uniformly random ranking of the {chance['families']} families "
                f"seen in training would reach top-1 {chance['top1']:.2f} and top-3 "
                f"{chance['top3']:.2f}. The class-frequency baseline below uses no audio at all.",
                "",
            ]
        lines += [
            f"Configurations chosen across folds: {nested['chosen']}",
            "",
            f"Held-out recordings the out-of-distribution check would have refused: "
            f"{nested['summary']['ood']} of {nested['summary']['n']} "
            f"({nested['summary']['oodCorrect']} of those were predicted correctly).",
            "",
            "### Per-class precision / recall / F1",
            "",
            "| Family | Precision | Recall | F1 | Support |",
            "|---|---|---|---|---|",
        ]
        for slug, s in nested["summary"]["perClass"].items():
            lines.append(
                f"| {slug} | {s['precision']:.2f} | {s['recall']:.2f} | {s['f1']:.2f} "
                f"| {s['support']} |"
            )
        conf = nested["summary"]["confusion"]
        header = " | ".join(c[:8] for c in conf["classes"]) + " | (none)"
        lines += [
            "",
            "### Confusion matrix (rows: label, columns: prediction)",
            "",
            f"| | {header} |",
        ]
        lines.append("|---" * (len(conf["classes"]) + 2) + "|")
        for name, row in zip(conf["classes"], conf["matrix"], strict=True):
            lines.append(f"| {name} | " + " | ".join(str(v) for v in row) + " |")
        lines += [
            "",
            "### Coverage versus selective " + word,
            "",
            "| Score floor | Coverage | Kept | Selective |",
            "|---|---|---|---|",
        ]
        for point in nested["summary"]["riskCoverage"]:
            lines.append(
                f"| {point['threshold']:.3f} | {point['coverage']:.2f} | {point['accepted']} | "
                f"{point['selective_accuracy']:.2f} |"
            )
        lines += [
            "",
            "### By source family folder",
            "",
            "| Source | n | " + word + " |",
            "|---|---|---|",
        ]
        for source, (n, acc) in nested["summary"]["bySource"].items():
            lines.append(f"| {source} | {n} | {acc:.2f} |")

    lines += ["", f"## Baselines on the same recordings ({word})", ""]
    for name, summary in report.baselines.items():
        lines += block(name, summary)

    head = report.head
    lines += [
        "## Head written",
        "",
        f"- File: `{head.get('path')}` — deployed: **{head.get('deployed')}**",
        f"- Final configuration: {head.get('model')} on {head.get('features')} "
        f"(best plain-LOGO macro-F1; selection-biased, see above)",
        f"- May assert names: **{head.get('assertNames')}** — {head.get('assertReason')}",
        f"- Naming floor: {head.get('minScore')} (margin {head.get('minMargin')}); "
        f"OOD cutoff {head.get('oodThreshold')}",
        "- Scores are **uncalibrated** (too little data to fit a calibrator); "
        "the UI labels them so.",
        f"- Deployment decision: {head.get('deployReason')}",
        "",
        "## Known limitations",
        "",
        "- No recording has been verified by listening; until some are, no figure here is",
        "  accuracy. `python -m eval.verify_labels` is the tool for that session.",
        "- Most families have one independent source or none; supervised learning cannot",
        "  generalise from one example, and the nested estimate shows it.",
        "- Makossa, bikutsi, soukous and coupé-décalé have no openly licensed recordings in",
        "  the corpus at all.",
        "- Generated (ACE-Step) audio appears here only as the legacy-head baseline, never",
        "  in training or as ground truth.",
        "",
        "## Recommended next steps",
        "",
        "1. Listen to every row with `python -m eval.verify_labels`; re-run this script with",
        "   the default `--labels verified`.",
        "2. Collect at least five recordings from five different artists per family before",
        "   expecting a supervised head to name anything; prioritise the empty families.",
        "3. Re-run `python -m eval.extract` after any analyser change; the cache is keyed by",
        "   analyser and feature version, so stale features cannot be reused.",
        "",
    ]
    path.parent.mkdir(parents=True, exist_ok=True)
    path.write_text("\n".join(lines), encoding="utf-8")


# ---------------------------------------------------------------------------
# Entry point
# ---------------------------------------------------------------------------


def main(argv: list[str] | None = None) -> int:
    parser = argparse.ArgumentParser(
        description=__doc__, formatter_class=argparse.RawTextHelpFormatter
    )
    parser.add_argument("--manifest", type=Path, default=EVAL_DIR / "manifest.csv")
    parser.add_argument("--labels", choices=("verified", "unverified"), default="verified")
    parser.add_argument("--include-suspect", action="store_true")
    parser.add_argument("--out", type=Path, default=HERE / "rhythm-head.joblib")
    parser.add_argument("--report-dir", type=Path, default=EVAL_DIR / "reports")
    parser.add_argument(
        "--no-deploy",
        action="store_true",
        help="write the head beside the live one instead of replacing it, whatever the scores",
    )
    args = parser.parse_args(argv)

    from rhythm.head import save_head

    examples, dataset = load_examples(
        args.manifest, policy=args.labels, include_suspect=args.include_suspect
    )
    if args.labels == "verified" and not examples:
        print(
            "No verified labels yet: nothing to train or evaluate as ground truth.\n"
            "Verify recordings by ear with `python -m eval.verify_labels`, or run with\n"
            "`--labels unverified` for a provisional, metadata-labelled evaluation.",
            file=sys.stderr,
        )
        return 2
    if len({e.slug for e in examples}) < 2:
        print("Fewer than two families are usable; nothing can be compared.", file=sys.stderr)
        return 2

    taxonomy_path = SERVICE_ROOT.parents[1] / "packages" / "core" / "schema" / "taxonomy.json"
    entries = json.loads(taxonomy_path.read_text(encoding="utf-8"))
    slugs = [e["slug"] for e in entries]
    models = candidate_models()
    paths = [e.path for e in examples]
    y = [e.slug for e in examples]
    groups = [e.group for e in examples]
    sources = {e.path: e.source for e in examples}

    from eval.metrics import classify, top_k_agreement

    configs: list[ConfigResult] = []
    with _quiet():
        for features, blocks in FEATURE_SETS.items():
            x = matrix(examples, blocks)
            for model_name, make in models.items():
                predictions = logo_predictions(x, y, groups, make, paths)
                truth = [p.truth for p in predictions]
                result = classify(truth, [p.predicted for p in predictions], sorted(set(y)))
                configs.append(
                    ConfigResult(
                        model=model_name,
                        features=features,
                        accuracy=result.accuracy,
                        balanced_accuracy=result.balanced_accuracy,
                        macro_f1=result.macro_f1,
                        top3=top_k_agreement(truth, [p.ranked for p in predictions], 3),
                    )
                )
                print(
                    f"  {model_name:20s} {features:18s} macroF1={result.macro_f1:.2f}", flush=True
                )

        print("nested evaluation...", flush=True)
        nested = nested_predictions(examples, models)

    zero_shot = baseline_predictions(examples, "zeroshot", slugs)
    report = Report(
        label_policy=args.labels,
        include_suspect=args.include_suspect,
        generated_on=date.today().isoformat(),
        dataset=dataset,
        diagnostics=diagnose(examples, dataset["refused"]),
        configs=configs,
        nested={
            "summary": summarise(nested, y, sources),
            "chosen": dict(Counter(p.config for p in nested)),
        },
        baselines={"Zero-shot CLAP (no training)": summarise(zero_shot, y, sources)},
    )
    legacy = baseline_predictions(examples, "legacy", slugs)
    if legacy:
        report.baselines["Legacy head (MLP trained on generated audio)"] = summarise(
            legacy, y, sources
        )
    report.baselines["Class frequency (no audio at all)"] = summarise(
        prior_predictions(examples), y, sources
    )
    chance = chance_levels(dataset["families"])
    report.nested["chance"] = {**chance, "families": dataset["families"]}

    best = max(configs, key=lambda c: (c.macro_f1, c.top3))
    with _quiet():
        head = build_head(
            examples,
            best.model,
            best.features,
            models,
            nested,
            assert_names=args.labels == "verified",
            card={
                "labelPolicy": args.labels,
                "includeSuspect": args.include_suspect,
                "trainedOn": len(examples),
                "groups": dataset["groups"],
                "families": dataset["families"],
                "model": best.model,
                "features": best.features,
                "nestedAgreement": report.nested["summary"]["accuracy"],
                "nestedTop3": report.nested["summary"]["top3"],
                "chanceTop3": chance["top3"],
                "generatedOn": report.generated_on,
            },
        )

    nested_top3 = report.nested["summary"]["top3"]
    deploy, deploy_reason = deployment_decision(
        nested_top3, report.baselines, no_deploy=args.no_deploy
    )
    out = args.out if deploy else args.out.with_suffix(".provisional.joblib")
    save_head(head, out)
    report.head = {
        "path": str(out.relative_to(SERVICE_ROOT))
        if out.is_relative_to(SERVICE_ROOT)
        else str(out),
        "deployed": deploy,
        "deployReason": deploy_reason,
        "model": best.model,
        "features": best.features,
        "assertNames": head.assert_names,
        "assertReason": (
            "verified labels and a held-out floor that reaches the target"
            if head.assert_names
            else "labels are unverified, or no score floor reached "
            f"{TARGET_SELECTIVE_ACCURACY:.0%} selective {_word(args.labels)} on held-out data"
        ),
        "minScore": head.thresholds.min_score,
        "minMargin": head.thresholds.min_margin,
        "oodThreshold": round(head.ood.threshold, 3) if head.ood else None,
    }

    stamp = report.generated_on
    suffix = "" if args.labels == "verified" else "-provisional"
    suffix += "-with-suspect" if args.include_suspect else ""
    markdown = args.report_dir / f"rhythm-eval-{stamp}{suffix}.md"
    write_markdown(report, markdown)
    (args.report_dir / f"rhythm-eval-{stamp}{suffix}.json").write_text(
        json.dumps(asdict(report), indent=1, default=str), encoding="utf-8"
    )
    print(f"wrote {markdown}")
    print(f"head: {out} (deployed={deploy}, assertNames={head.assert_names})")
    return 0


if __name__ == "__main__":
    sys.exit(main())
