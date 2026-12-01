"""Tests for the corpus fetcher. No network: every request is a canned payload.

Two things here are worth failing a build over. The licence filter decides what
a published evaluation report is allowed to have been measured on, and the
manifest writer decides whether unknown ground truth stays visibly unknown.
Everything else in fetch_corpus.py is plumbing around those two.
"""

from __future__ import annotations

import json
from pathlib import Path

import pytest

from eval.fetch_corpus import (
    _ACCEPTED_CC_CODES,
    FAMILY_SEARCH_TERMS,
    MANIFEST_FIELDS,
    AudioFile,
    CorpusClip,
    Licence,
    SearchHit,
    choose_audio_file,
    classify_licence,
    implausible,
    search_subject,
    taxonomy_slugs,
    write_manifest,
)
from eval.run_holdout import load_manifest

PUBLIC_DOMAIN = Licence("CC0-1.0", "https://creativecommons.org/publicdomain/zero/1.0/")
BY = Licence("CC-BY-4.0", "https://creativecommons.org/licenses/by/4.0/")


@pytest.mark.parametrize(
    "identifier",
    [
        "1955-a-historia-do-nordeste-na-voz-de-luiz-gonzaga",
        "1976-this-is-marijata",
        "1977-banda-black-rio-maria-fumaca",
    ],
)
def test_a_public_domain_claim_on_an_old_commercial_release_is_refused(identifier: str) -> None:
    """Uploaders cannot release someone else's 1970s record into the public domain."""
    hit = SearchHit(identifier, identifier, PUBLIC_DOMAIN, "baiao")
    reason = implausible(hit)
    assert reason is not None and "commercial release" in reason


def test_the_same_year_prefix_under_a_cc_by_licence_is_not_refused_by_this_rule() -> None:
    assert implausible(SearchHit("1999-home-recording", "x", BY, "samba")) is None


def test_an_interview_about_a_genre_is_not_a_recording_of_it() -> None:
    hit = SearchHit("ReggaeMakossaZiggyMarleyInterview", "Interview on Reggae Makossa", BY, "x")
    reason = implausible(hit)
    assert reason is not None and "speech" in reason


@pytest.mark.parametrize("identifier", ["conectadosdoforro_20260504", "conectadosdoforro_202605"])
def test_a_public_domain_claim_on_a_dated_broadcast_upload_is_refused(identifier: str) -> None:
    reason = implausible(SearchHit(identifier, "x", PUBLIC_DOMAIN, "forró"))
    assert reason is not None and "broadcast" in reason


def test_a_public_domain_claim_on_a_remaster_is_refused() -> None:
    reason = implausible(SearchHit("forrock-remasterizado-2025", "x", PUBLIC_DOMAIN, "forró"))
    assert reason is not None and "remaster" in reason


def test_a_website_named_reupload_is_refused_as_unclear_ownership() -> None:
    hit = SearchHit("daro-malebouze-ici-cest-paris-www.-etoile.-app", "x", BY, "coupe decale")
    reason = implausible(hit)
    assert reason is not None and "ownership" in reason


def test_an_ordinary_open_recording_passes() -> None:
    assert implausible(SearchHit("MulherRendeiraAsaBranca80bpm", "Asa Branca", BY, "baiao")) is None

TAXONOMY = Path(__file__).resolve().parents[3] / "packages" / "core" / "schema" / "taxonomy.json"


def _clip(path: str = "samba/item-one.mp3", slug: str = "samba") -> CorpusClip:
    return CorpusClip(
        path=path,
        slug=slug,
        licence="CC-BY-SA-4.0",
        licence_url="https://creativecommons.org/licenses/by-sa/4.0/",
        source_url="https://archive.org/details/item-one",
        slug_evidence="ia-subject:samba",
        title="Item One",
        sha256="0" * 64,
    )


# ----------------------------------------------------------------------------
# The licence filter
# ----------------------------------------------------------------------------


@pytest.mark.parametrize(
    "url",
    [
        "http://creativecommons.org/licenses/by-nd/3.0/",
        "https://creativecommons.org/licenses/by-nd/4.0/",
        "http://creativecommons.org/licenses/by-nc-nd/3.0/",
        "https://creativecommons.org/licenses/by-nc-nd/4.0/",
        "http://creativecommons.org/licenses/by-nc-nd/2.0/uk/",
        "http://creativecommons.org/licenses/by-nd/2.5/ca/",
        "HTTPS://CREATIVECOMMONS.ORG/LICENSES/BY-ND/4.0/",
        "https://www.creativecommons.org/licenses/by-nc-nd/4.0/",
    ],
)
def test_every_noderivatives_licence_is_rejected(url: str) -> None:
    assert classify_licence(url) is None, (
        f"{url} was accepted. NoDerivatives forbids the one thing this corpus exists to do -- "
        "we cut a 30-60 second excerpt out of every clip, and an excerpt is a derivative work. "
        "An ND item reaching the manifest makes the published evaluation report a licence "
        "breach, not a lower-quality corpus, so this is the filter that must never soften"
    )


def test_the_accept_list_itself_contains_no_noderivatives_code() -> None:
    offenders = [code for code in _ACCEPTED_CC_CODES if "nd" in code.split("-")]
    assert offenders == [], (
        f"_ACCEPTED_CC_CODES admits {offenders}. The parametrised rejection test above only "
        "covers the ND URLs someone thought to write down; this one fails for any ND variant "
        "added to the accept list later, including one that does not exist yet"
    )


@pytest.mark.parametrize(
    ("url", "identifier"),
    [
        ("http://creativecommons.org/licenses/by/3.0/", "CC-BY-3.0"),
        ("https://creativecommons.org/licenses/by/4.0/", "CC-BY-4.0"),
        ("http://creativecommons.org/licenses/by-sa/2.5/", "CC-BY-SA-2.5"),
        ("http://creativecommons.org/licenses/by-nc/3.0/", "CC-BY-NC-3.0"),
        ("https://creativecommons.org/licenses/by-nc-sa/4.0/", "CC-BY-NC-SA-4.0"),
        ("https://creativecommons.org/publicdomain/zero/1.0/", "CC0-1.0"),
        ("http://creativecommons.org/publicdomain/mark/1.0/", "PDM-1.0"),
        ("http://creativecommons.org/licenses/publicdomain/", "public-domain"),
    ],
)
def test_open_licences_are_accepted_with_their_identifier(url: str, identifier: str) -> None:
    licence = classify_licence(url)
    assert licence is not None and licence.identifier == identifier, (
        f"{url} classified as {licence}. Rejecting a usable licence costs coverage the corpus "
        "cannot spare, and a wrong identifier misattributes what the recording is actually "
        "under in a file that exists to record exactly that"
    )
    assert licence.url == url, "the verbatim licence URL must survive into the manifest"


def test_a_ported_licence_keeps_its_jurisdiction() -> None:
    licence = classify_licence("http://creativecommons.org/licenses/by-sa/3.0/es/")
    assert licence is not None and licence.identifier == "CC-BY-SA-3.0-ES", (
        f"got {licence}. A Spanish port of CC BY-SA 3.0 is not the unported licence; recording "
        "it as one states a term the item was not released under"
    )


@pytest.mark.parametrize(
    "url",
    [
        None,
        "",
        "   ",
        "http://example.org/our-terms.html",
        "https://creativecommons.org/",
        "https://creativecommons.org/licenses/",
        "https://creativecommons.org/licenses/by/",
        "https://creativecommons.org/licenses/by/latest/",
        "https://creativecommons.org/licenses/sampling+/1.0/",
        "not a url at all",
    ],
)
def test_anything_unrecognised_is_rejected(url: str | None) -> None:
    assert classify_licence(url) is None, (
        f"{url!r} was accepted. Unrecognised has to mean unusable: the alternative is guessing "
        "at what an uploader's own terms page permits, and a corpus assembled on that guess is "
        "a liability that grows every time the report is published"
    )


def test_search_drops_hits_the_licence_filter_rejects() -> None:
    payload = json.dumps(
        {
            "response": {
                "docs": [
                    {
                        "identifier": "keep-me",
                        "title": "Keep Me",
                        "licenseurl": "https://creativecommons.org/licenses/by-nc-sa/4.0/",
                    },
                    {
                        "identifier": "drop-me",
                        "title": "Drop Me",
                        "licenseurl": "https://creativecommons.org/licenses/by-nc-nd/4.0/",
                    },
                    {"identifier": "no-licence", "title": "No Licence"},
                ]
            }
        }
    ).encode()

    hits = search_subject("samba", fetch=lambda _url: payload)
    assert [hit.identifier for hit in hits] == ["keep-me"], (
        f"got {[h.identifier for h in hits]}. The archive's search query cannot express the "
        "accept list, so the filter runs on the results; an ND or unlicensed item surviving "
        "this step reaches the download loop with nothing else standing in its way"
    )
    assert hits[0].subject == "samba", (
        "the tag that matched must travel with the hit, because slugEvidence is the only "
        "record of how far the family we filed the clip under is from the word someone typed"
    )


# ----------------------------------------------------------------------------
# Choosing a file
# ----------------------------------------------------------------------------


def test_the_smallest_track_length_audio_file_wins() -> None:
    chosen = choose_audio_file(
        [
            {"name": "cover.jpg", "format": "JPEG", "length": None, "size": "800"},
            {"name": "show.mp3", "format": "VBR MP3", "length": "3600.0", "size": "50000000"},
            {"name": "ident.mp3", "format": "VBR MP3", "length": "12.0", "size": "200000"},
            {"name": "track.flac", "format": "Flac", "length": "180.0", "size": "30000000"},
            {"name": "track.mp3", "format": "VBR MP3", "length": "180.0", "size": "4000000"},
        ]
    )
    assert chosen == AudioFile("track.mp3", 180.0, 4000000), (
        f"chose {chosen}. An hour-long file is a radio show or a live set, where one subject "
        "tag describes none of it; a twelve-second file leaves the analyser's 30s excerpt "
        "nothing to choose from; and taking the FLAC over the MP3 of the same performance "
        "costs the archive bandwidth for audio the analyser downmixes to mono anyway"
    )


def test_an_item_with_no_track_length_audio_yields_nothing() -> None:
    assert (
        choose_audio_file(
            [
                {"name": "talk.mp3", "format": "VBR MP3", "length": "5400", "size": "60000000"},
                {"name": "meta.xml", "format": "Metadata", "length": None, "size": "900"},
            ]
        )
        is None
    ), "an item with nothing usable must be skipped, not fall back to whatever it does have"


def test_a_length_written_as_minutes_and_seconds_is_understood() -> None:
    chosen = choose_audio_file(
        [{"name": "track.mp3", "format": "VBR MP3", "length": "3:24", "size": "4000000"}]
    )
    assert chosen is not None and chosen.seconds == pytest.approx(204.0), (
        f"got {chosen}. The archive writes `length` as seconds on some items and mm:ss on "
        "others; reading 3:24 as unparseable silently discards every item in the second form"
    )


# ----------------------------------------------------------------------------
# The manifest
# ----------------------------------------------------------------------------


def test_ground_truth_columns_are_written_empty(tmp_path: Path) -> None:
    manifest = tmp_path / "manifest.csv"
    write_manifest([_clip()], manifest)

    row = manifest.read_text(encoding="utf-8").splitlines()[1].split(",")
    assert row[2] == "" and row[3] == "", (
        f"trueBpm={row[2]!r} trueMeter={row[3]!r}. Nobody has tapped along to these recordings, "
        "so any value in those columns is invented. A corpus scored against invented ground "
        "truth produces a number that looks like evidence and is not, which is worse than the "
        "empty cell it replaced"
    )


def test_the_manifest_loads_back_through_the_holdout_reader(tmp_path: Path) -> None:
    manifest = tmp_path / "manifest.csv"
    write_manifest([_clip()], manifest)

    rows = load_manifest(manifest)
    assert len(rows) == 1
    assert rows[0].true_bpm is None and rows[0].true_meter is None, (
        f"load_manifest read {rows[0]}. Unknown must arrive as None so score_holdout can leave "
        "the row out of that gate's denominator; a 0.0 or a '' would be scored against"
    )
    assert rows[0].licence == "CC-BY-SA-4.0" and rows[0].source_url.startswith("https://"), (
        "load_manifest rejects a row with no licence by design, so the columns this fetcher "
        "writes have to line up with the ones it reads -- this is the only test that checks "
        "the two files agree"
    )


def test_extra_columns_do_not_disturb_the_six_the_reader_needs() -> None:
    assert MANIFEST_FIELDS[:6] == (
        "path",
        "slug",
        "trueBpm",
        "trueMeter",
        "licence",
        "sourceUrl",
    ), (
        f"MANIFEST_FIELDS starts {MANIFEST_FIELDS[:6]}. The columns after these six are for the "
        "person who will verify a row by ear; reordering the first six changes a file other "
        "tooling reads positionally and makes every committed manifest a different document"
    )


def test_rows_are_sorted_so_a_refetch_diffs_cleanly(tmp_path: Path) -> None:
    manifest = tmp_path / "manifest.csv"
    write_manifest(
        [
            _clip("samba/zebra.mp3"),
            _clip("cumbia/apple.mp3", slug="cumbia"),
            _clip("samba/apple.mp3"),
        ],
        manifest,
    )

    paths = [row.path for row in load_manifest(manifest)]
    assert paths == ["cumbia/apple.mp3", "samba/apple.mp3", "samba/zebra.mp3"], (
        f"got {paths}. Search results come back in whatever order the archive ranked them that "
        "day, so an unsorted manifest rewrites itself on every run and buries the rows that "
        "genuinely changed -- including a licence that changed underneath us"
    )


# ----------------------------------------------------------------------------
# Coverage of the taxonomy
# ----------------------------------------------------------------------------


def test_every_taxonomy_family_has_search_terms() -> None:
    missing = [slug for slug in taxonomy_slugs(TAXONOMY) if slug not in FAMILY_SEARCH_TERMS]
    assert missing == [], (
        f"no search terms for {missing}. taxonomy.json is canonical and FAMILY_SEARCH_TERMS is a "
        "hand-written companion to it, so a family added there is silently absent from the "
        "corpus until someone notices the coverage gap months later"
    )
