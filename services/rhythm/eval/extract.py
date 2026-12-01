"""Measure every corpus recording once, cache the features, and record what each stage did.

Two jobs in one pass, because both need the whole analysis and the analysis is
the expensive part (about 25 seconds a clip on the target machine):

1. DIAGNOSIS. For every recording: did it decode, and with which decoder; how
   many beats and bar lines did the tracker find; what tempo, meter and meter
   basis; did the tempo fall inside the labelled family's typical range (raw,
   and octave-resolved); where did the labelled family rank in the zero-shot
   scores and in the legacy head's. This is what attributes a naming failure to
   a stage instead of to "the classifier".
2. FEATURES. The rhythm-structure vector, the CLAP embedding, the v1 groove
   block and the score vectors are cached per recording, keyed by its SHA-256
   and the analyser and feature versions, so training and evaluation can run
   in seconds and a version bump can never silently reuse stale features.

    python -m eval.extract                    # every row in eval/manifest.csv
    python -m eval.extract --limit 3          # a quick check
"""

from __future__ import annotations

import argparse
import hashlib
import io
import json
import sys
import time
from dataclasses import dataclass
from pathlib import Path
from typing import Any

HERE = Path(__file__).resolve().parent
SERVICE_ROOT = HERE.parent
TAXONOMY_PATH = SERVICE_ROOT.parents[1] / "packages" / "core" / "schema" / "taxonomy.json"
CACHE_ROOT = HERE / ".cache" / "features"
LEGACY_HEAD = SERVICE_ROOT / "train" / "head.joblib"


@dataclass(frozen=True)
class Cached:
    meta: dict[str, Any]
    arrays: dict[str, Any]


def cache_dir() -> Path:
    from rhythm.rhythm_features import FEATURE_VERSION
    from rhythm.version import ANALYZER_VERSION

    tag = f"{ANALYZER_VERSION}_{FEATURE_VERSION}".replace("@", "-")
    return CACHE_ROOT / tag


def load_taxonomy_entries() -> list[dict[str, Any]]:
    loaded = json.loads(TAXONOMY_PATH.read_text(encoding="utf-8"))
    return list(loaded)


def read_cached(sha: str) -> Cached | None:
    import numpy as np

    meta_path = cache_dir() / f"{sha}.json"
    if not meta_path.exists():
        return None
    meta = json.loads(meta_path.read_text(encoding="utf-8"))
    arrays: dict[str, Any] = {}
    npz = cache_dir() / f"{sha}.npz"
    if npz.exists():
        with np.load(npz, allow_pickle=False) as data:
            arrays = {k: data[k] for k in data.files}
    return Cached(meta, arrays)


def _decoder_for(data: bytes) -> str:
    import soundfile as sf

    try:
        sf.info(io.BytesIO(data))
    except (RuntimeError, sf.LibsndfileError):
        return "ffmpeg"
    return "libsndfile"


def _family_range(entries: list[dict[str, Any]], slug: str) -> tuple[float, float] | None:
    for entry in entries:
        if entry["slug"] == slug:
            low, high = entry["typicalTempoRange"]
            return float(low), float(high)
    return None


def extract_one(
    data: bytes, slug: str, entries: list[dict[str, Any]], legacy: Any | None
) -> tuple[dict[str, Any], dict[str, Any]]:
    """Measure one recording. Returns (meta, arrays); arrays empty on refusal."""
    import numpy as np

    from rhythm.analyze import measure
    from rhythm.beats import NoBeatDetectedError, beat_spans
    from rhythm.classify import build_features
    from rhythm.errors import UnsupportedAudioError
    from rhythm.tempo import resolve_octave
    from rhythm.zeroshot import zero_shot_scores

    taxonomy = [{"slug": e["slug"], "description": e["description"]} for e in entries]
    slugs = [e["slug"] for e in entries]
    started = time.monotonic()
    meta: dict[str, Any] = {"decoder": _decoder_for(data)}

    try:
        measured = measure(data, taxonomy, classifier=None)
    except UnsupportedAudioError as exc:
        meta.update(stage_failed="decode", error=str(exc))
        return meta, {}
    except NoBeatDetectedError as exc:
        meta.update(stage_failed="beats", error=str(exc))
        return meta, {}

    grid = measured.grid
    gaps = np.diff(grid.beats)
    spans = beat_spans(grid)
    tempo = float(measured.tempo.bpm)
    family_range = _family_range(entries, slug)
    in_range = None
    resolved = None
    if family_range is not None:
        low, high = family_range
        resolved = resolve_octave(tempo, (low + high) / 2.0)
        in_range = {"raw": low <= tempo <= high, "octaveResolved": low <= resolved <= high}

    zero_shot = zero_shot_scores(measured.embedding, taxonomy)
    zs_order = [slugs[i] for i in np.argsort(zero_shot)[::-1]]

    groove_block = np.concatenate(
        [
            measured.groove.fingerprint,
            np.array([measured.groove.swing_ratio, measured.groove.syncopation_index]),
        ]
    )

    legacy_scores = np.zeros(0)
    legacy_rank = None
    if legacy is not None:
        legacy_vector = build_features(
            embedding=measured.embedding,
            tempo_bpm=tempo,
            meter=measured.meter.meter if measured.meter.basis == "pulse-count" else "4/4",
            swing_ratio=float(measured.groove.swing_ratio),
            syncopation_index=float(measured.groove.syncopation_index),
            fingerprint=measured.groove.fingerprint,
        )
        probabilities = legacy.pipeline.predict_proba(legacy_vector.reshape(1, -1))[0]
        classes = [str(c) for c in legacy.pipeline.classes_]
        legacy_scores = np.array(
            [probabilities[classes.index(s)] if s in classes else 0.0 for s in slugs]
        )
        order = [slugs[i] for i in np.argsort(legacy_scores)[::-1]]
        legacy_rank = order.index(slug) + 1 if slug in order else None

    meta.update(
        excerptSec=[measured.excerpt_start / 44_100, measured.excerpt_end / 44_100],
        sourceDurationSec=measured.source_duration_sec,
        beats=int(grid.beats.size),
        downbeats=int(grid.downbeats.size),
        ibiCv=float(np.std(gaps) / max(float(np.mean(gaps)), 1e-9)),
        modalSpanShare=(
            float(np.mean([s == max(set(spans), key=spans.count) for s in spans])) if spans else 0.0
        ),
        tempoBpm=tempo,
        tempoConfidence=float(measured.tempo.confidence),
        tempoResolvedBpm=resolved,
        tempoInFamilyRange=in_range,
        meter=measured.meter.meter,
        meterBasis=measured.meter.basis,
        pulsesPerBar=int(measured.structure.pulses_per_bar),
        ternaryIndex=float(measured.structure.ternary_index),
        asymmetryRatio=float(measured.structure.asymmetry_ratio),
        swing=float(measured.groove.swing_ratio),
        syncopation=float(measured.groove.syncopation_index),
        zeroShotTop=zs_order[:3],
        zeroShotTopScore=float(np.max(zero_shot)),
        zeroShotRankOfLabel=zs_order.index(slug) + 1 if slug in zs_order else None,
        zeroShotState=measured.naming.state,
        legacyHeadRankOfLabel=legacy_rank,
        legacyHeadTopScore=float(np.max(legacy_scores)) if legacy_scores.size else None,
        explanation=measured.naming.explanation,
        elapsedSec=round(time.monotonic() - started, 2),
    )
    arrays = {
        "rhythm": measured.structure.vector,
        "clap": measured.embedding,
        "groove": groove_block,
        "zeroshot": zero_shot,
        "legacy": legacy_scores,
    }
    return meta, arrays


def main(argv: list[str] | None = None) -> int:
    from rhythm.runtime import configure_threads

    configure_threads()

    import numpy as np

    from eval.corpus import read_manifest

    parser = argparse.ArgumentParser(
        description=__doc__, formatter_class=argparse.RawTextHelpFormatter
    )
    parser.add_argument("--manifest", type=Path, default=HERE / "manifest.csv")
    parser.add_argument("--corpus", type=Path, default=HERE / "corpus")
    parser.add_argument("--limit", type=int, default=0)
    parser.add_argument("--force", action="store_true", help="re-measure even when cached")
    args = parser.parse_args(argv)

    from rhythm.runtime import configure_torch

    configure_torch()
    entries = load_taxonomy_entries()
    legacy = None
    if LEGACY_HEAD.exists():
        from rhythm.head import LegacyHead, load_head_file

        loaded = load_head_file(LEGACY_HEAD)
        legacy = loaded if isinstance(loaded, LegacyHead) else None

    rows = read_manifest(args.manifest)
    if args.limit:
        rows = rows[: args.limit]
    directory = cache_dir()
    directory.mkdir(parents=True, exist_ok=True)

    for index, row in enumerate(rows, start=1):
        audio_path = args.corpus / row.path
        if not audio_path.exists():
            print(f"[{index}/{len(rows)}] {row.path}: MISSING (run python -m eval.fetch_corpus)")
            continue
        data = audio_path.read_bytes()
        sha = hashlib.sha256(data).hexdigest()
        if row.sha256 and sha != row.sha256:
            print(f"[{index}/{len(rows)}] {row.path}: SHA-256 differs from the manifest; skipped")
            continue
        if not args.force and read_cached(sha) is not None:
            print(f"[{index}/{len(rows)}] {row.path}: cached")
            continue

        meta, arrays = extract_one(data, row.slug, entries, legacy)
        meta.update(path=row.path, slug=row.slug, sha256=sha)
        (directory / f"{sha}.json").write_text(json.dumps(meta, indent=1), encoding="utf-8")
        if arrays:
            np.savez_compressed(directory / f"{sha}.npz", **arrays)
        state = meta.get("stage_failed") or meta.get("zeroShotState")
        print(
            f"[{index}/{len(rows)}] {row.path}: {state} tempo={meta.get('tempoBpm', 0):.1f} "
            f"meter={meta.get('meter')}({meta.get('meterBasis')}) "
            f"{meta.get('elapsedSec', 0)}s",
            flush=True,
        )
    print(f"cache: {directory}")
    return 0


if __name__ == "__main__":
    sys.exit(main())
