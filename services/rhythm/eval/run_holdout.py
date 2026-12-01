"""Score the analyzer against held-out real audio.

Synthetic fixtures prove the analyzer is not broken; this proves it works - as
far as the manifest has been verified by hand, and no further. Clips with no
established trueBpm or trueMeter are left out of those gates rather than scored
against a stand-in, and the report says how many were scored. README.md's
METHODOLOGY section sets out what today's corpus does and does not support.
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
    #: None when nobody has tapped this clip out against a metronome yet.
    true_bpm: float | None
    #: None when nobody has counted this clip's bar lines yet.
    true_meter: str | None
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
                    # An empty cell means UNKNOWN, and unknown is a fact worth
                    # keeping. eval/fetch_corpus.py writes both columns empty
                    # for every clip it fetches, because the only honest values
                    # come from a person tapping along. Reading a blank as 0.0,
                    # or refusing to load the row at all, would push the corpus
                    # back towards being filled with invented ground truth.
                    true_bpm=_optional_float(raw.get("trueBpm")),
                    true_meter=(raw.get("trueMeter") or "").strip() or None,
                    licence=raw["licence"].strip(),
                    source_url=raw.get("sourceUrl", "").strip(),
                )
            )
    return rows


def _optional_float(raw: str | None) -> float | None:
    return float(raw) if raw is not None and raw.strip() else None


def score_holdout(measured: list[dict[str, Any]]) -> dict[str, Any]:
    """Tempo, meter and classifier accuracy over the clips that can be scored.

    A clip whose trueBpm or trueMeter is unknown is left out of that gate's
    DENOMINATOR rather than counted as a miss or scored against a stand-in.
    `tempoScored` and `meterScored` report how many clips each figure actually
    rests on, so a 100% tempo accuracy over two verified clips out of forty
    cannot be read as the acceptance gate having been met. Both accuracies are
    null when nothing at all has been verified, which is the state the corpus
    fetched by eval/fetch_corpus.py starts in.
    """
    if not measured:
        raise ValueError("score_holdout: no measurements")

    with_tempo = [m for m in measured if m["trueBpm"] is not None]
    with_meter = [m for m in measured if m["trueMeter"]]

    tempo_hits = sum(
        abs(resolve_octave(m["bpm"], m["trueBpm"]) - m["trueBpm"]) <= TEMPO_TOLERANCE_BPM
        for m in with_tempo
    )
    meter_hits = sum(m["meter"] == m["trueMeter"] for m in with_meter)

    truth = [m["slug"] for m in measured]
    predicted = [m["label"] or "__unnamed__" for m in measured]
    classes = sorted(set(truth))

    # An agreement figure of 0.0 has two completely different causes and the
    # figure alone cannot tell them apart: a classifier that declines to name
    # anything scores the same as one that names everything wrongly. The first
    # is a threshold behaving conservatively; the second is a broken model. Any
    # reading of the number needs this breakdown beside it.
    named = [m for m in measured if m["label"]]
    agreed = [m for m in named if m["label"] == m["slug"]]

    return {
        "n": len(measured),
        "clipsNamed": len(named),
        "clipsUnnamed": len(measured) - len(named),
        "namedAndAgreedWithSourceTag": len(agreed),
        "namesGiven": sorted({str(m["label"]) for m in named}),
        "tempoScored": len(with_tempo),
        "tempoAccuracy": tempo_hits / len(with_tempo) if with_tempo else None,
        "meterScored": len(with_meter),
        "meterAccuracy": meter_hits / len(with_meter) if with_meter else None,
        # NOT macroF1, deliberately. The name would invite reading this as
        # classifier accuracy against the README's 0.70 gate, and it is not
        # that: every `slug` in the corpus fetch_corpus.py builds is an
        # uploader's metadata tag that nobody has listened to and confirmed.
        # This measures how often the analyser agrees with a stranger's tag.
        # A key that says so cannot be quoted as the gate by accident.
        "labelAgreementWithSourceTags": float(
            f1_score(truth, predicted, average="macro", labels=classes, zero_division=0)
        ),
        "labelAgreementIsNotAccuracy": (
            "Macro-F1 against the source's own genre tags, which are unverified. "
            "This is not the classifier gate in eval/README.md; that needs slugs "
            "someone has listened to and confirmed."
        ),
    }


class ContaminatedHoldoutError(RuntimeError):
    """The head under test was trained on this corpus, so this is not a holdout."""


def refuse_contaminated(head: object) -> None:
    """Refuse to score a head on the recordings it was trained on.

    Since November 2026 train/train_real.py fits the second-generation head on
    this corpus, evaluating it by nested leave-one-group-out instead. Scoring
    that head here would grade it on its own training data and produce exactly
    the kind of figure this harness exists to prevent. Its model card records
    `trainedOn`; a legacy head (fitted on generated audio) has no card and may
    still be scored here.
    """
    from rhythm.head import RhythmHead

    if isinstance(head, RhythmHead) and "trainedOn" in head.card:
        raise ContaminatedHoldoutError(
            "The trained head was fitted by train/train_real.py on recordings from this "
            "corpus, so scoring it here would grade it on its own training data. Its "
            "held-out figures are the nested estimates in eval/reports/. Point "
            "RHYTHM_HEAD_PATH at a head not trained on this corpus, or at a missing file "
            "to measure zero-shot."
        )


def run_holdout(
    manifest: Path, audio_root: Path, out_report: Path, *, generated_on: str
) -> dict[str, Any]:
    import json as _json

    from rhythm.analyze import analyze
    from rhythm.beats import NoBeatDetectedError
    from rhythm.decode import UnsupportedAudioError
    from rhythm.service.warmup import load_head

    # The whole point of this harness is to say whether training a head helped,
    # and it could not: analyze() takes a classifier and this passed none, so
    # every run re-measured zero-shot no matter what sat in train/. The before
    # and after figures were the same measurement twice.
    #
    # load_head() returns None when there is no model, which is exactly the
    # zero-shot path, so a repository with no trained head behaves as it always
    # did. namingPath goes in the report because two runs with identical
    # numbers and different naming paths would otherwise be indistinguishable.
    head = load_head()
    refuse_contaminated(head)

    taxonomy = _json.loads((audio_root / "taxonomy.json").read_text(encoding="utf-8"))

    measured = []
    refused: list[dict[str, str]] = []

    for row in load_manifest(manifest):
        # A clip the analyser will not measure is a RESULT, not a crash. Real
        # recordings include spoken word, ambient live mixes and material with
        # no steady pulse at all, and the first such clip used to end the whole
        # run with a traceback - which is how a corpus of synthetic click
        # tracks lets you believe this path does not exist. Record the refusal,
        # keep going, and report how many there were: a corpus the analyser
        # declines a third of is itself a finding worth reading.
        try:
            profile = analyze(
                (audio_root / row.path).read_bytes(), taxonomy, classifier=head
            )
        except (UnsupportedAudioError, NoBeatDetectedError) as refusal:
            refused.append({"path": row.path, "slug": row.slug, "reason": str(refusal)})
            continue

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

    report = score_holdout(measured) | {
        "generatedOn": generated_on,
        "namingPath": "trained head" if head is not None else "zero-shot",
        "clipsInManifest": len(measured) + len(refused),
        "clipsMeasured": len(measured),
        "clipsRefused": refused,
    }
    out_report.parent.mkdir(parents=True, exist_ok=True)
    out_report.write_text(json.dumps(report, indent=2) + "\n", encoding="utf-8")
    return report
