"""Audit the corpus labels against their own metadata - everything short of listening.

This cannot verify a label. Only a person listening can, and that is what
`eval/verify_labels.py` is for. What metadata CAN do is catch labels that
contradict themselves, and grade how much evidence stands behind the rest:

- name        the item was tagged with the family's own name ("bikutsi")
- parent      a broader genre containing the family ("reggae" for one-drop)
- instrument  an instrument associated with the family ("tabla" is not a taal)
- ambiguous   a word with other meanings ("sabar" is also Indonesian for
              "patient", which is how a Christian song entered the mbalax set)

A row is marked `suspect` when its title or description names a different
genre, when it is a DJ mix or mixtape, or when its only evidence is an
instrument or ambiguous term with nothing corroborating it. Suspect rows stay
in the manifest - they are what a listening session should check first - but
are reported apart from the rest. Nothing here ever writes `verified`.

It also fills `group` (the item's creator, normalised) so that two tracks by
one artist can never sit on both sides of a train/test split, and
`collection` for per-source results.

    python -m eval.audit_labels            # fetch metadata (cached), update manifest
    python -m eval.audit_labels --offline  # use cached metadata only
"""

from __future__ import annotations

import argparse
import json
import re
import sys
import time
from dataclasses import dataclass, replace
from pathlib import Path
from typing import Any

from eval.corpus import CorpusRow, duplicate_audio, read_manifest, write_manifest
from eval.fetch_corpus import (
    METADATA_ENDPOINT,
    REQUEST_PAUSE_SEC,
    FetchError,
    Licence,
    SearchHit,
    http_get,
    implausible,
)

HERE = Path(__file__).resolve().parent
CACHE_DIR = HERE / ".cache" / "ia-metadata"

#: How much each search term says about the family it was filed under.
EVIDENCE_STRENGTH: dict[str, str] = {
    "makossa": "name",
    "bikutsi": "name",
    "soukous": "name",
    "rumba congolaise": "name",
    "coupe decale": "name",
    "coupé-décalé": "name",
    "afrobeat": "name",
    "afro-beat": "name",
    "highlife": "name",
    "high life": "name",
    "mbalax": "name",
    "sabar": "ambiguous",
    "amapiano": "name",
    "gnawa": "name",
    "gnaoua": "name",
    "maqsum": "name",
    "baladi": "parent",
    "darbuka": "instrument",
    "dabke": "name",
    "debke": "name",
    "dabkeh": "name",
    "son cubano": "name",
    "salsa": "parent",
    "clave": "ambiguous",
    "reggae": "parent",
    "roots reggae": "parent",
    "dub": "parent",
    "samba": "name",
    "pagode": "parent",
    "baiao": "name",
    "baião": "name",
    "forró": "parent",
    "cumbia": "name",
    "bhangra": "name",
    "dhol": "instrument",
    "teental": "name",
    "tabla": "instrument",
    "hindustani": "parent",
    "gamelan": "parent",
    "kotekan": "name",
    "rachenitsa": "name",
    "ruchenitsa": "name",
    "bulgarian folk": "parent",
}

#: Words that name each family unambiguously, used to find corroboration and
#: contradiction in titles and descriptions.
FAMILY_NAMES: dict[str, tuple[str, ...]] = {
    "makossa": ("makossa",),
    "bikutsi": ("bikutsi",),
    "soukous": ("soukous", "rumba congolaise", "congolese rumba"),
    "coupe-decale": ("coupe decale", "coupé-décalé", "coupe-decale"),
    "afrobeat": ("afrobeat", "afro-beat", "fela"),
    "highlife": ("highlife",),
    "mbalax": ("mbalax", "senegal", "sénégal", "wolof", "dakar", "youssou"),
    "amapiano": ("amapiano",),
    "gnawa": ("gnawa", "gnaoua", "guembri", "gimbri"),
    "maqsum": ("maqsum", "maksum", "baladi", "raqs", "belly dance", "bellydance"),
    "dabke": ("dabke", "debke", "dabkeh"),
    "son-clave": ("son cubano", "salsa", "son montuno", "timba"),
    "reggae-one-drop": ("reggae", "one drop", "one-drop", "roots"),
    "samba": ("samba", "pagode", "batucada"),
    "baiao": ("baião", "baiao", "forró", "forro", "xote"),
    "cumbia": ("cumbia",),
    "bhangra": ("bhangra", "punjabi"),
    "teental": ("teental", "tintal", "teentaal", "tintaal"),
    "gamelan-kotekan": ("gamelan", "kotekan", "gong kebyar", "bali", "balinese"),
    "rachenitsa": ("rachenitsa", "ruchenitsa", "ръченица"),
}

#: Genres outside the taxonomy whose appearance in a title contradicts a label.
#: Deliberately excludes words that describe in-taxonomy music too ("house" for
#: amapiano, "trance" for gnawa).
OTHER_GENRES: tuple[str, ...] = (
    "swing",
    "boogie",
    "jazz",
    "rock",
    "metal",
    "punk",
    "techno",
    "hip hop",
    "hip-hop",
    "rap",
    "kyuchek",
    "kuchek",
    "кючек",
    "chalga",
    "manele",
    "polka",
    "waltz",
    "tango",
    "blues",
    "country",
    "ambient",
    "lullaby",
    "dubstep",
    "drum and bass",
)

MIX_WORDS: tuple[str, ...] = ("mixtape", "dj mix", "dj set", "megamix", "compilation", "radio show")

GENERIC_COLLECTIONS = {"opensource_audio", "audio_music", "community", "audio"}


@dataclass(frozen=True)
class Finding:
    status: str
    notes: str
    group: str
    collection: str
    creator: str


def _contains(text: str, word: str) -> bool:
    return re.search(rf"(?<!\w){re.escape(word)}(?!\w)", text, flags=re.IGNORECASE) is not None


def _text(value: object) -> str:
    if isinstance(value, str):
        return value
    if isinstance(value, list):
        return " ".join(v for v in value if isinstance(v, str))
    return ""


def _first(value: object) -> str:
    if isinstance(value, str):
        return value
    if isinstance(value, list):
        for item in value:
            if isinstance(item, str):
                return item
    return ""


def _normalise(name: str) -> str:
    # \w is Unicode-aware, so a Cyrillic or accented creator name survives
    # instead of normalising to nothing and merging unrelated artists.
    return re.sub(r"[^\w]+", "-", name.lower()).strip("-_")


def fetch_metadata(identifier: str, *, offline: bool) -> dict[str, Any] | None:
    """The item's archive.org metadata block, cached on disk."""
    cached = CACHE_DIR / f"{identifier}.json"
    if cached.exists():
        loaded = json.loads(cached.read_text(encoding="utf-8"))
        return loaded if isinstance(loaded, dict) else None
    if offline:
        return None
    try:
        payload = json.loads(http_get(f"{METADATA_ENDPOINT}{identifier}", timeout=60.0))
    except (FetchError, json.JSONDecodeError):
        return None
    time.sleep(REQUEST_PAUSE_SEC)
    metadata = payload.get("metadata") if isinstance(payload, dict) else None
    if not isinstance(metadata, dict):
        return None
    # Only what the audit uses. Uploader e-mail addresses and the like are not
    # kept: nothing here needs them and the cache should not hold them.
    keep = {
        k: metadata.get(k)
        for k in ("title", "description", "subject", "creator", "collection", "date")
    }
    CACHE_DIR.mkdir(parents=True, exist_ok=True)
    cached.write_text(json.dumps(keep, ensure_ascii=False, indent=1), encoding="utf-8")
    return keep


def audit_row(row: CorpusRow, metadata: dict[str, Any] | None) -> Finding:
    meta = metadata or {}
    title = row.title or _first(meta.get("title"))
    description = re.sub(r"<[^>]+>", " ", _text(meta.get("description")))
    subjects = _text(meta.get("subject"))
    haystack = f"{title} {description}"

    evidence = row.slugEvidence.split(":", 1)[-1].strip().lower()
    in_title = evidence.startswith("title:")
    term = evidence.removeprefix("title:")
    strength = EVIDENCE_STRENGTH.get(term, "unknown")
    where = "title" if in_title else "tag"
    notes: list[str] = [f"evidence: {where} '{term}' ({strength})"]
    suspect = False

    own_names = FAMILY_NAMES.get(row.slug, ())
    corroborated = any(_contains(f"{haystack} {subjects}", n) for n in own_names if n != term)

    for slug, names in FAMILY_NAMES.items():
        if slug == row.slug:
            continue
        clashes = [n for n in names if _contains(title, n)]
        if clashes and not any(_contains(title, n) for n in own_names):
            suspect = True
            notes.append(f"title names another family: '{clashes[0]}'")
    for genre in OTHER_GENRES:
        if _contains(title, genre):
            suspect = True
            notes.append(f"title names a genre outside the taxonomy: '{genre}'")
    for word in MIX_WORDS:
        if _contains(haystack, word):
            suspect = True
            notes.append(f"looks like a mix ('{word}'), which may not be one family throughout")
            break

    licence_doubt = implausible(
        SearchHit(row.identifier, title, Licence(row.licence, row.licenceUrl), term)
    )
    if licence_doubt is not None:
        suspect = True
        notes.append(f"rights unclear: {licence_doubt}")

    if strength in {"instrument", "ambiguous"} and not corroborated:
        suspect = True
        article = "an" if strength == "instrument" else "an"
        notes.append(
            f"only evidence is {article} {strength} term, with nothing in the metadata "
            "naming the family"
        )
    elif strength == "parent":
        notes.append("parent-genre tag: the recording may be a different style within it")
    if corroborated:
        notes.append("metadata also names the family")

    creator = _first(meta.get("creator")).strip()
    collections = [c for c in _text(meta.get("collection")).split() if c]
    collection = next((c for c in collections if c not in GENERIC_COLLECTIONS), "")
    normalised = _normalise(creator)
    group = f"creator:{normalised}" if normalised else f"item:{row.identifier}"

    # A group a person set (prefixed "manual:", e.g. two uploads they know are
    # the same band) survives a re-audit; a derived one is recomputed.
    if row.group.startswith("manual:"):
        group = row.group

    if row.labelStatus in {"verified", "rejected"}:
        # A listening verdict outranks any metadata heuristic, always.
        return Finding(row.labelStatus, row.labelNotes, group, collection, creator)
    return Finding(
        "suspect" if suspect else "unverified",
        "; ".join(notes),
        group,
        collection or row.collection,
        creator or row.creator,
    )


def mark_duplicate(finding: Finding, original: str) -> Finding:
    """Note that a row's audio is identical to another row's.

    An unverified row becomes suspect. A listener's verdict is left alone - it
    is about the label, and duplication is not - but the note is still added,
    and training skips duplicates whatever their status (train_real).
    """
    note = f"identical audio (SHA-256) to `{original}`: one recording, never counted twice"
    notes = f"{finding.notes}; {note}" if finding.notes else note
    status = "suspect" if finding.status == "unverified" else finding.status
    return replace(finding, status=status, notes=notes)


def main(argv: list[str] | None = None) -> int:
    parser = argparse.ArgumentParser(
        description=__doc__, formatter_class=argparse.RawTextHelpFormatter
    )
    parser.add_argument("--manifest", type=Path, default=HERE / "manifest.csv")
    parser.add_argument("--report", type=Path, default=HERE / "reports" / "label-audit.md")
    parser.add_argument("--offline", action="store_true", help="use cached metadata only")
    args = parser.parse_args(argv)

    rows = read_manifest(args.manifest)
    duplicates = duplicate_audio(rows)
    audited: list[CorpusRow] = []
    lines = [
        "# Label audit (metadata only — not a listening verification)",
        "",
        "| Path | Family | Status | Group | Notes |",
        "|---|---|---|---|---|",
    ]
    for row in rows:
        finding = audit_row(row, fetch_metadata(row.identifier, offline=args.offline))
        if row.path in duplicates:
            finding = mark_duplicate(finding, duplicates[row.path])
        audited.append(
            replace(
                row,
                labelStatus=finding.status,
                labelNotes=finding.notes,
                group=finding.group,
                collection=finding.collection,
                creator=finding.creator,
            )
        )
        lines.append(
            f"| `{row.path}` | {row.slug} | **{finding.status}** | {finding.group} | "
            f"{finding.notes} |"
        )

    write_manifest(audited, args.manifest)
    counts = {
        s: sum(r.labelStatus == s for r in audited)
        for s in ("unverified", "suspect", "verified", "rejected")
    }
    lines += ["", f"Totals: {counts}", ""]
    args.report.parent.mkdir(parents=True, exist_ok=True)
    args.report.write_text("\n".join(lines), encoding="utf-8")
    print(f"audited {len(audited)} rows: {counts}")
    print(f"wrote {args.manifest} and {args.report}")
    return 0


if __name__ == "__main__":
    sys.exit(main())
