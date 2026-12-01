"""The evaluation corpus manifest: one row per recording, and what is TRUE about it.

`run_holdout.load_manifest` reads the original six columns and ignores the
rest, so every column added here is backward compatible. What the new columns
record:

- labelStatus   how much the `slug` can be trusted:
                  unverified  taken from source metadata; nobody has listened
                  suspect     the metadata itself contradicts the slug, or the
                              only evidence is an ambiguous or instrument term
                  verified    a person listened and confirmed the family
                  rejected    a person listened and it is not usable (wrong
                              family with no right one, not music, a DJ mix...)
                Only `verified` rows are ground truth. Evaluation reports
                everything else separately and never calls it accuracy.
- labelNotes    why the status is what it is, in words.
- verifiedBy / verifiedOn
                who listened, and when. Empty unless verified or rejected.
- secondarySlug a second family for a recording that genuinely mixes two
                traditions; it is never scored as wrong for either.
- group         recordings that must never be split across train and test:
                the same artist, the same source item, near-duplicate audio.
- collection / creator
                where the recording came from, for per-source results.
- origin        `real` for recordings; `generated` for model output, which may
                be used in controlled experiments but never in a real-world
                evaluation.
"""

from __future__ import annotations

import csv
import os
from collections.abc import Iterable, Sequence
from dataclasses import asdict, dataclass, fields, replace
from pathlib import Path

LABEL_STATUSES = ("unverified", "suspect", "verified", "rejected")
ORIGINS = ("real", "generated")

#: The original columns first, in their original order, then the new ones.
MANIFEST_FIELDS: tuple[str, ...] = (
    "path",
    "slug",
    "trueBpm",
    "trueMeter",
    "licence",
    "sourceUrl",
    "licenceUrl",
    "slugEvidence",
    "title",
    "sha256",
    "labelStatus",
    "labelNotes",
    "verifiedBy",
    "verifiedOn",
    "secondarySlug",
    "group",
    "collection",
    "creator",
    "origin",
)


@dataclass(frozen=True)
class CorpusRow:
    path: str
    slug: str
    trueBpm: str = ""  # noqa: N815 - the manifest's own column names
    trueMeter: str = ""  # noqa: N815
    licence: str = ""
    sourceUrl: str = ""  # noqa: N815
    licenceUrl: str = ""  # noqa: N815
    slugEvidence: str = ""  # noqa: N815
    title: str = ""
    sha256: str = ""
    labelStatus: str = "unverified"  # noqa: N815
    labelNotes: str = ""  # noqa: N815
    verifiedBy: str = ""  # noqa: N815
    verifiedOn: str = ""  # noqa: N815
    secondarySlug: str = ""  # noqa: N815
    group: str = ""
    collection: str = ""
    creator: str = ""
    origin: str = "real"

    @property
    def identifier(self) -> str:
        """The archive item id, from the path's file stem."""
        return Path(self.path).stem

    @property
    def split_group(self) -> str:
        """The unit a split must keep whole: the recorded group, else the item."""
        return self.group or f"item:{self.identifier}"

    @property
    def is_ground_truth(self) -> bool:
        return self.labelStatus == "verified" and self.origin == "real"


def read_manifest(path: Path) -> list[CorpusRow]:
    """Every row, tolerating manifests written before the new columns existed."""
    known = {f.name for f in fields(CorpusRow)}
    rows: list[CorpusRow] = []
    with path.open(newline="", encoding="utf-8") as handle:
        for raw in csv.DictReader(handle):
            values = {k: (v or "").strip() for k, v in raw.items() if k in known and k}
            row = CorpusRow(**values)
            if row.labelStatus not in LABEL_STATUSES:
                raise ValueError(f"{path}: {row.path} has unknown labelStatus {row.labelStatus!r}")
            if row.origin not in ORIGINS:
                raise ValueError(f"{path}: {row.path} has unknown origin {row.origin!r}")
            rows.append(row)
    return rows


def write_manifest(rows: Iterable[CorpusRow], destination: Path) -> None:
    """Write atomically, sorted by path, so a diff shows only what changed."""
    destination.parent.mkdir(parents=True, exist_ok=True)
    temporary = destination.with_suffix(f".{os.getpid()}.tmp")
    with temporary.open("w", newline="", encoding="utf-8") as handle:
        writer = csv.DictWriter(handle, fieldnames=list(MANIFEST_FIELDS))
        writer.writeheader()
        for row in sorted(rows, key=lambda r: r.path):
            writer.writerow(asdict(row))
    temporary.replace(destination)


def duplicate_audio(rows: Sequence[CorpusRow]) -> dict[str, str]:
    """Rows whose audio is byte-identical to an earlier row's, by SHA-256.

    Maps each duplicate's path to the path of the row it copies (the first in
    manifest order). The same file uploaded twice under two identifiers is one
    recording: counted twice it inflates a family, and placed in two groups it
    leaks a held-out recording into training. Rows with no hash yet are never
    called duplicates.
    """
    first: dict[str, str] = {}
    duplicates: dict[str, str] = {}
    for row in rows:
        if not row.sha256:
            continue
        original = first.setdefault(row.sha256, row.path)
        if original != row.path:
            duplicates[row.path] = original
    return duplicates


def merge_rows(existing: Sequence[CorpusRow], incoming: Sequence[CorpusRow]) -> list[CorpusRow]:
    """Add newly fetched rows without discarding anything a person recorded.

    A row already present keeps its label status, notes, verification and
    group: re-fetching a file must never undo a listening session. Only the
    facts a fetch establishes (licence, URLs, hash, title) are refreshed.
    """
    by_path = {row.path: row for row in existing}
    for row in incoming:
        old = by_path.get(row.path)
        if old is None:
            by_path[row.path] = row
            continue
        by_path[row.path] = replace(
            old,
            licence=row.licence or old.licence,
            sourceUrl=row.sourceUrl or old.sourceUrl,
            licenceUrl=row.licenceUrl or old.licenceUrl,
            title=row.title or old.title,
            sha256=row.sha256 or old.sha256,
            collection=old.collection or row.collection,
            creator=old.creator or row.creator,
            group=old.group or row.group,
        )
    return list(by_path.values())
