"""The ablation report.

The spec requires three ablations — features only, CLAP only, concatenated —
so the claim that hand-crafted rhythm features carry the signal is MEASURED
rather than assumed. The output is a committed markdown report, not a
pass/fail test, so model versions stay comparable over time.
"""

from __future__ import annotations

import json
from pathlib import Path
from typing import Any

import numpy as np
import numpy.typing as npt

from rhythm.classify import RHYTHM_FEATURE_DIM
from rhythm.models import CLAP_EMBEDDING_DIM
from rhythm.version import ANALYZER_VERSION
from train.train_head import train_from_arrays

ABLATIONS = {
    "concatenated": slice(None),
    "clap_only": slice(0, CLAP_EMBEDDING_DIM),
    "rhythm_only": slice(CLAP_EMBEDDING_DIM, CLAP_EMBEDDING_DIM + RHYTHM_FEATURE_DIM),
}


def evaluate_from_arrays(
    features: npt.NDArray[np.float64], labels: list[str], *, max_iter: int = 400
) -> dict[str, Any]:
    results: dict[str, Any] = {}
    for name, columns in ABLATIONS.items():
        scored = train_from_arrays(features[:, columns], labels, max_iter=max_iter)
        scored.pop("model")
        results[name] = scored
    return {"analyzerVersion": ANALYZER_VERSION, "ablations": results}


def evaluate(dataset: Path, out_report: Path, *, generated_on: str) -> dict[str, Any]:
    from train.build_dataset import load_dataset

    features, labels = load_dataset(dataset)
    report = evaluate_from_arrays(features, labels)
    report["generatedOn"] = generated_on

    lines = [
        f"# Rhythm classifier evaluation — {generated_on}",
        "",
        f"Analyzer version: `{report['analyzerVersion']}`",
        f"Examples: {len(labels)} across {len(set(labels))} classes",
        "",
        "| Ablation | Macro F1 |",
        "|---|---|",
    ]
    for name, scores in report["ablations"].items():
        lines.append(f"| {name} | {scores['macro_f1']:.3f} |")

    lines += [
        "",
        "## Per-class F1 (concatenated)",
        "",
        "| Class | F1 | Examples |",
        "|---|---|---|",
    ]
    concatenated = report["ablations"]["concatenated"]
    for label, score in sorted(concatenated["per_class_f1"].items()):
        lines.append(f"| {label} | {score:.3f} | {concatenated['class_counts'][label]} |")

    out_report.parent.mkdir(parents=True, exist_ok=True)
    out_report.write_text("\n".join(lines) + "\n", encoding="utf-8")
    out_report.with_suffix(".json").write_text(
        json.dumps(report, indent=2) + "\n", encoding="utf-8"
    )
    return report
