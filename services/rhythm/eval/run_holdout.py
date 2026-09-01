"""Score the analyzer against held-out real audio.

Synthetic fixtures prove the analyzer is not broken; this proves it works.
"""

from __future__ import annotations

import csv
import json
from dataclasses import dataclass
from pathlib import Path
from typing import Any

from sklearn.metrics import f1_score

from rhythm.tempo import resolve_octave

TEMPO_TOLERANCE_BPM = 2.0


@dataclass(frozen=True)
class ManifestRow:
    path: str
    slug: str
    true_bpm: float
    true_meter: str
    licence: str
    source_url: str


def load_manifest(manifest: Path) -> list[ManifestRow]:
    rows: list[ManifestRow] = []
    with manifest.open(newline="", encoding="utf-8") as handle:
        for line_number, raw in enumerate(csv.DictReader(handle), start=2):
            if not (raw.get("licence") or "").strip():
                raise ValueError(
                    f"{manifest}:{line_number}: missing licence for {raw.get('path')!r}. "
                    "Every evaluation clip must record its licence and source."
                )
            rows.append(
                ManifestRow(
                    path=raw["path"],
                    slug=raw["slug"],
                    true_bpm=float(raw["trueBpm"]),
                    true_meter=raw["trueMeter"],
                    licence=raw["licence"].strip(),
                    source_url=raw.get("sourceUrl", "").strip(),
                )
            )
    return rows


def score_holdout(measured: list[dict[str, Any]]) -> dict[str, Any]:
    if not measured:
        raise ValueError("score_holdout: no measurements")

    tempo_hits = sum(
        abs(resolve_octave(m["bpm"], m["trueBpm"]) - m["trueBpm"]) <= TEMPO_TOLERANCE_BPM
        for m in measured
    )
    meter_hits = sum(m["meter"] == m["trueMeter"] for m in measured)

    truth = [m["slug"] for m in measured]
    predicted = [m["label"] or "__unnamed__" for m in measured]
    classes = sorted(set(truth))

    return {
        "n": len(measured),
        "tempoAccuracy": tempo_hits / len(measured),
        "meterAccuracy": meter_hits / len(measured),
        "macroF1": float(
            f1_score(truth, predicted, average="macro", labels=classes, zero_division=0)
        ),
    }


def run_holdout(
    manifest: Path, audio_root: Path, out_report: Path, *, generated_on: str
) -> dict[str, Any]:
    import json as _json

    from rhythm.analyze import analyze

    taxonomy = _json.loads((audio_root / "taxonomy.json").read_text(encoding="utf-8"))

    measured = []
    for row in load_manifest(manifest):
        profile = analyze((audio_root / row.path).read_bytes(), taxonomy)
        measured.append(
            {
                "slug": row.slug,
                "trueBpm": row.true_bpm,
                "bpm": profile.tempo_bpm,
                "trueMeter": row.true_meter,
                "meter": profile.meter,
                "label": profile.label,
            }
        )

    report = score_holdout(measured) | {"generatedOn": generated_on}
    out_report.parent.mkdir(parents=True, exist_ok=True)
    out_report.write_text(json.dumps(report, indent=2) + "\n", encoding="utf-8")
    return report
