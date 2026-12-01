"""A listener's verdict, applied to a manifest row - and the inputs it refuses."""

from __future__ import annotations

import pytest

from eval.corpus import CorpusRow
from eval.verify_labels import apply_verdict

FAMILIES = {"samba", "cumbia", "baiao"}
ROW = CorpusRow(path="samba/x.mp3", slug="samba", labelStatus="suspect", labelNotes="audit note")


def test_confirming_makes_the_row_ground_truth_and_records_who_and_when() -> None:
    row = apply_verdict(ROW, {"verdict": "confirm", "verifier": "Ama"}, FAMILIES, "2026-11-18")
    assert (row.labelStatus, row.slug, row.verifiedBy, row.verifiedOn) == (
        "verified",
        "samba",
        "Ama",
        "2026-11-18",
    )
    assert row.is_ground_truth


def test_relabelling_changes_the_family_and_says_what_it_was() -> None:
    row = apply_verdict(
        ROW, {"verdict": "relabel", "slug": "baiao", "verifier": "Ama"}, FAMILIES, "2026-11-18"
    )
    assert (row.labelStatus, row.slug) == ("verified", "baiao")
    assert "from samba" in row.labelNotes


def test_a_mixture_records_both_families() -> None:
    row = apply_verdict(
        ROW,
        {"verdict": "mixed", "slug": "samba", "secondarySlug": "baiao", "verifier": "Ama"},
        FAMILIES,
        "2026-11-18",
    )
    assert (row.slug, row.secondarySlug) == ("samba", "baiao")


def test_rejecting_removes_the_row_from_ground_truth() -> None:
    row = apply_verdict(ROW, {"verdict": "reject", "verifier": "Ama"}, FAMILIES, "2026-11-18")
    assert row.labelStatus == "rejected"
    assert not row.is_ground_truth


def test_tapped_tempo_and_meter_are_stored() -> None:
    row = apply_verdict(
        ROW,
        {"verdict": "confirm", "verifier": "Ama", "trueBpm": "104.0", "trueMeter": "2/4"},
        FAMILIES,
        "2026-11-18",
    )
    assert (row.trueBpm, row.trueMeter) == ("104", "2/4")


@pytest.mark.parametrize(
    "verdict",
    [
        {"verdict": "confirm"},
        {"verdict": "relabel", "slug": "techno", "verifier": "Ama"},
        {"verdict": "mixed", "slug": "samba", "secondarySlug": "samba", "verifier": "Ama"},
        {"verdict": "confirm", "verifier": "Ama", "trueBpm": "900"},
        {"verdict": "confirm", "verifier": "Ama", "trueMeter": "11/16"},
        {"verdict": "probably", "verifier": "Ama"},
    ],
    ids=["no-name", "unknown-family", "same-family-twice", "absurd-tempo", "bad-meter", "bad-kind"],
)
def test_bad_verdicts_are_refused(verdict: dict[str, str]) -> None:
    with pytest.raises(ValueError):
        apply_verdict(ROW, verdict, FAMILIES, "2026-11-18")
