"""The extended manifest, its merge rule, and the metadata audit's judgements."""

from __future__ import annotations

from pathlib import Path

import pytest

from eval.audit_labels import Finding, audit_row, mark_duplicate
from eval.corpus import CorpusRow, duplicate_audio, merge_rows, read_manifest, write_manifest

HERE = Path(__file__).resolve().parent


def test_the_committed_manifest_reads_and_every_row_has_a_licence_and_group() -> None:
    rows = read_manifest(HERE / "manifest.csv")
    assert rows, "the committed manifest is empty"
    for row in rows:
        assert row.licence, f"{row.path} has no licence"
        assert row.split_group, f"{row.path} has no split group"
        assert row.origin == "real", "generated audio must never enter the evaluation manifest"


def test_an_old_manifest_without_the_new_columns_still_reads(tmp_path: Path) -> None:
    path = tmp_path / "manifest.csv"
    path.write_text(
        "path,slug,trueBpm,trueMeter,licence,sourceUrl\n"
        "samba/x.mp3,samba,,,CC-BY-4.0,https://archive.org/details/x\n",
        encoding="utf-8",
    )
    (row,) = read_manifest(path)
    assert (row.labelStatus, row.origin, row.split_group) == ("unverified", "real", "item:x")


def test_an_unknown_status_is_refused(tmp_path: Path) -> None:
    path = tmp_path / "manifest.csv"
    write_manifest([CorpusRow(path="a/b.mp3", slug="samba")], path)
    text = path.read_text(encoding="utf-8").replace("unverified", "probably-fine")
    path.write_text(text, encoding="utf-8")
    with pytest.raises(ValueError, match="labelStatus"):
        read_manifest(path)


def test_merging_a_refetch_never_undoes_a_listening_verdict() -> None:
    verified = CorpusRow(
        path="samba/x.mp3",
        slug="samba",
        labelStatus="verified",
        verifiedBy="tester",
        group="manual:band",
        sha256="old",
    )
    refetched = CorpusRow(path="samba/x.mp3", slug="samba", sha256="new", title="Fresh title")
    (merged,) = merge_rows([verified], [refetched])
    assert merged.labelStatus == "verified"
    assert merged.verifiedBy == "tester"
    assert merged.group == "manual:band"
    assert merged.sha256 == "new", "facts a fetch establishes are refreshed"


def test_merging_keeps_rows_of_families_not_fetched_this_time() -> None:
    existing = [CorpusRow(path="gnawa/a.mp3", slug="gnawa")]
    merged = merge_rows(existing, [CorpusRow(path="samba/b.mp3", slug="samba")])
    assert {r.path for r in merged} == {"gnawa/a.mp3", "samba/b.mp3"}


def _row(slug: str, evidence: str, title: str) -> CorpusRow:
    return CorpusRow(path=f"{slug}/item.mp3", slug=slug, slugEvidence=evidence, title=title)


def test_a_title_naming_another_family_makes_the_row_suspect() -> None:
    finding = audit_row(_row("afrobeat", "ia-subject:afrobeat", "Midday Reggae"), {})
    assert finding.status == "suspect"
    assert "reggae" in finding.notes


def test_an_ambiguous_term_without_corroboration_is_suspect() -> None:
    """The mbalax row: 'sabar' matched an Indonesian word."""
    finding = audit_row(_row("mbalax", "ia-subject:sabar", "Kasih itu sabar dan murah hati"), {})
    assert finding.status == "suspect"


def test_an_ambiguous_term_with_corroboration_is_not_suspect() -> None:
    finding = audit_row(_row("mbalax", "ia-subject:sabar", "Sabar drums of Dakar"), {})
    assert finding.status == "unverified"
    assert "also names the family" in finding.notes


def test_a_mixtape_is_suspect() -> None:
    finding = audit_row(_row("amapiano", "ia-subject:amapiano", "Days Like These Mixtape"), {})
    assert finding.status == "suspect"


def test_a_clean_name_tag_stays_unverified_never_verified() -> None:
    finding = audit_row(_row("cumbia", "ia-subject:cumbia", "Me enamore de ti"), {})
    assert finding.status == "unverified", "metadata can never verify a label"


def test_a_listening_verdict_outranks_every_heuristic() -> None:
    row = CorpusRow(
        path="afrobeat/x.mp3",
        slug="afrobeat",
        slugEvidence="ia-subject:afrobeat",
        title="Midday Reggae",
        labelStatus="verified",
    )
    assert audit_row(row, {}).status == "verified"


def test_the_creator_becomes_the_split_group() -> None:
    finding = audit_row(_row("bhangra", "ia-subject:bhangra", "x"), {"creator": "Thomas Park"})
    assert finding.group == "creator:thomas-park"


def test_a_non_latin_creator_still_gets_a_group() -> None:
    finding = audit_row(_row("maqsum", "ia-subject:darbuka", "x"), {"creator": "ЗОРА"})
    assert finding.group == "creator:зора"


def test_byte_identical_audio_is_a_duplicate_of_the_first_row() -> None:
    rows = [
        CorpusRow(path="samba/a.mp3", slug="samba", sha256="abc"),
        CorpusRow(path="samba/b.mp3", slug="samba", sha256="def"),
        CorpusRow(path="cumbia/c.mp3", slug="cumbia", sha256="abc"),
    ]
    assert duplicate_audio(rows) == {"cumbia/c.mp3": "samba/a.mp3"}


def test_rows_without_a_hash_are_never_called_duplicates() -> None:
    rows = [
        CorpusRow(path="samba/a.mp3", slug="samba"),
        CorpusRow(path="samba/b.mp3", slug="samba"),
    ]
    assert duplicate_audio(rows) == {}


def test_the_committed_manifest_holds_no_duplicate_audio() -> None:
    assert duplicate_audio(read_manifest(HERE / "manifest.csv")) == {}


def test_a_duplicate_becomes_suspect_and_names_the_original() -> None:
    finding = Finding("unverified", "evidence: tag 'samba' (name)", "creator:x", "", "")
    marked = mark_duplicate(finding, "samba/a.mp3")
    assert marked.status == "suspect"
    assert "samba/a.mp3" in marked.notes
    assert marked.notes.startswith("evidence:"), "the original notes are kept"


def test_a_listening_verdict_survives_being_marked_duplicate() -> None:
    finding = Finding("verified", "", "creator:x", "", "")
    assert mark_duplicate(finding, "samba/a.mp3").status == "verified"
