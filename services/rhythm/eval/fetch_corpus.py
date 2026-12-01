"""Fetch openly licensed audio from the Internet Archive into the eval corpus.

Every rhythm test in this service runs on a synthetic click track. That proves
the analyser is not broken; it says nothing about how it behaves on a recording
of people playing in a room. `run_holdout.py` was written to answer that and
has had nothing to run on. This fills the corpus it reads.

The audio is NOT committed. This script plus `manifest.csv` is the reproducible
artefact: the manifest names every item, its licence and its SHA-256, so a
second run on another machine can be checked byte for byte against the first.
Redistributing the audio itself is a permission we do not hold for every
licence on the accept list, and re-fetching costs one command.

What this produces is a corpus of REAL recordings with WEAK labels. The family
slug on each row comes from an uploader's subject tag on archive.org - a track
tagged "afrobeat" may not be afrobeat - and `trueBpm` and `trueMeter` are left
empty because nobody has tapped along to these yet. See the METHODOLOGY section
of README.md for what that does and does not let the corpus support. Nothing
here invents a ground-truth value.
"""

from __future__ import annotations

import argparse
import csv
import hashlib
import json
import re
import sys
import time
import urllib.parse
import urllib.request
from collections.abc import Callable, Sequence
from dataclasses import dataclass
from pathlib import Path
from typing import Any

SEARCH_ENDPOINT = "https://archive.org/advancedsearch.php"
METADATA_ENDPOINT = "https://archive.org/metadata/"
DOWNLOAD_ENDPOINT = "https://archive.org/download/"
DETAILS_ENDPOINT = "https://archive.org/details/"

# Identifies the fetcher in archive.org's logs. An anonymous scraper is the
# thing rate limiters exist to stop; a named one asking for a few dozen files
# is not.
USER_AGENT = "mixzen-art-eval-corpus/1.0 (final-year project; rhythm analyser evaluation)"

RETRY_PAUSE_SEC = 3.0
REQUEST_PAUSE_SEC = 0.4  # between requests, so a whole run stays a polite trickle

# A single track, not a DJ set and not a jingle. The analyser takes a 30s
# excerpt (see rhythm/excerpt.py), so anything under ~45s leaves it no room to
# choose one; anything over seven minutes is usually a radio show, a live set or
# a whole side of a record, where one subject tag describes none of it.
MIN_TRACK_SECONDS = 45.0
MAX_TRACK_SECONDS = 420.0
MAX_FILE_BYTES = 40 * 1024 * 1024

SEARCH_ROWS = 80
DEFAULT_PER_FAMILY = 3

# Formats librosa decodes without help. Ranked by nothing: the smallest
# acceptable file wins, which in practice picks a derived MP3 over a FLAC
# original of the same performance and costs the archive less bandwidth.
AUDIO_FORMATS = frozenset(
    {
        "VBR MP3",
        "MP3",
        "64Kbps MP3",
        "96Kbps MP3",
        "128Kbps MP3",
        "192Kbps MP3",
        "256Kbps MP3",
        "320Kbps MP3",
        "Flac",
        "24bit Flac",
        "Ogg Vorbis",
        "WAVE",
    }
)

# Subject tags to search per taxonomy family. Slugs are not tags: nobody labels
# a recording "reggae-one-drop" or "son-clave", and several families are known
# on archive.org under a neighbouring or parent genre name. Each term is
# recorded on the row it produced, in `slugEvidence`, so the distance between
# the tag someone typed and the family we filed it under stays visible.
FAMILY_SEARCH_TERMS: dict[str, tuple[str, ...]] = {
    "makossa": ("makossa",),
    "bikutsi": ("bikutsi",),
    "soukous": ("soukous", "rumba congolaise"),
    "coupe-decale": ("coupe decale", "coupé-décalé"),
    "afrobeat": ("afrobeat", "afro-beat"),
    "highlife": ("highlife", "high life"),
    "mbalax": ("mbalax", "sabar"),
    "amapiano": ("amapiano",),
    "gnawa": ("gnawa", "gnaoua"),
    "maqsum": ("maqsum", "baladi", "darbuka"),
    "dabke": ("dabke", "debke", "dabkeh"),
    "son-clave": ("son cubano", "salsa", "clave"),
    "reggae-one-drop": ("reggae", "roots reggae", "dub"),
    "samba": ("samba", "pagode"),
    "baiao": ("baiao", "baião", "forró"),
    "cumbia": ("cumbia",),
    "bhangra": ("bhangra", "dhol"),
    "teental": ("teental", "tabla", "hindustani"),
    "gamelan-kotekan": ("gamelan", "kotekan"),
    "rachenitsa": ("rachenitsa", "ruchenitsa", "bulgarian folk"),
}

MANIFEST_FIELDS = (
    # The six run_holdout.load_manifest reads, in the order it has always
    # written them, then four this fetcher adds for the person who will one day
    # verify a row by ear.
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
)

# Fetching one URL and returning its bytes. Injected so the search and metadata
# paths can be exercised without a network.
Fetcher = Callable[[str], bytes]


class FetchError(Exception):
    """A request failed after every retry, or returned something unusable."""


# ----------------------------------------------------------------------------
# Licensing
# ----------------------------------------------------------------------------


@dataclass(frozen=True)
class Licence:
    """A licence URL that passed the filter, and the short id recorded for it."""

    identifier: str
    url: str


# The whole accept list, and nothing else is accepted. NoDerivatives is absent
# by construction rather than by exclusion.
_ACCEPTED_CC_CODES = {
    "by": "CC-BY",
    "by-sa": "CC-BY-SA",
    "by-nc": "CC-BY-NC",
    "by-nc-sa": "CC-BY-NC-SA",
}

# Every public-domain URL archive.org still emits, including the retired
# /licenses/publicdomain/ form on older items.
_PUBLIC_DOMAIN_PATHS = {
    "publicdomain/zero/1.0": "CC0-1.0",
    "publicdomain/mark/1.0": "PDM-1.0",
    "licenses/publicdomain": "public-domain",
}

_VERSION = re.compile(r"\d+\.\d+")


def classify_licence(licence_url: str | None) -> Licence | None:
    """The licence `licence_url` grants, or None if we may not use the item.

    None is returned for everything that is not a Creative Commons or public
    domain URL we recognise exactly, which includes an empty field, a link to
    an artist's own terms page, and any URL we cannot parse. Unrecognised means
    unusable: an evaluation corpus assembled on a guess about permission is a
    liability that grows every time the report is published.
    """
    if licence_url is None or not licence_url.strip():
        return None

    url = licence_url.strip()
    parsed = urllib.parse.urlsplit(url)
    if parsed.netloc.lower().removeprefix("www.") != "creativecommons.org":
        return None

    path = parsed.path.strip("/").lower()
    if (public_domain := _PUBLIC_DOMAIN_PATHS.get(path)) is not None:
        return Licence(public_domain, url)

    segments = path.split("/")
    if len(segments) < 3 or segments[0] != "licenses":
        return None
    code, version = segments[1], segments[2]

    # NoDerivatives is rejected here as well as by _ACCEPTED_CC_CODES not
    # containing it. We cut 30-60 second excerpts out of these recordings and an
    # excerpt is a derivative work, so ND is the one clause that makes an
    # otherwise open item unusable for this corpus. The duplicated check is a
    # tripwire: it means a later edit that adds a code to the accept list cannot
    # admit an ND variant by accident.
    if "nd" in code.split("-"):
        return None

    name = _ACCEPTED_CC_CODES.get(code)
    if name is None or not _VERSION.fullmatch(version):
        return None

    # Ported licences (by-sa/3.0/es) keep their jurisdiction in the id. Dropping
    # it would record a licence the item is not actually under.
    jurisdiction = segments[3].upper() if len(segments) > 3 and segments[3] else ""
    return Licence(f"{name}-{version}{'-' + jurisdiction if jurisdiction else ''}", url)


# ----------------------------------------------------------------------------
# Internet Archive
# ----------------------------------------------------------------------------


@dataclass(frozen=True)
class SearchHit:
    identifier: str
    title: str
    licence: Licence
    subject: str


@dataclass(frozen=True)
class AudioFile:
    name: str
    seconds: float
    size: int


#: Public-domain dedications and marks. On a commercially released record these
#: are almost never the uploader's to make.
_PUBLIC_DOMAIN_IDS = frozenset({"CC0-1.0", "PDM-1.0", "public-domain"})
#: Recording years at the start of an item name, as archive uploads of old
#: commercial records are usually titled ("1955-a-historia-do-nordeste...").
_RELEASE_YEAR = re.compile(r"^\s*(19\d{2}|200\d)(?:\D|$)")
_SPEECH_WORDS = ("interview", "podcast", "lecture", "talk", "documentary", "news", "radio show")
#: A website's name in the item name: a promo or aggregator re-upload, whose
#: uploader is rarely the rights holder of the recording.
_WEBSITE = re.compile(r"www\.|\.(?:com|net|org|app|info|biz)(?:\W|$)")
#: A date-stamped identifier (show_20260504) is the shape of a broadcast or
#: podcast episode, which usually plays other people's records.
_BROADCAST = re.compile(r"[_-](?:19|20)\d{4}(?:\d{2})?$")


def implausible(hit: SearchHit) -> str | None:
    """Why an item must not enter the corpus despite passing the licence filter.

    The licence filter checks that a licence URL is one we accept; it cannot
    check that the uploader had the right to grant it. Two patterns are refused
    outright because the claim is implausible on its face, and one because the
    item is not music at all:

    - a public-domain dedication or mark on an item titled with a pre-2000
      recording year: an old commercial record, which the uploader cannot
      release into the public domain;
    - speech: an interview or talk ABOUT a genre is not a recording OF it.
    """
    name = f"{hit.identifier} {hit.title}".lower()
    if hit.licence.identifier in _PUBLIC_DOMAIN_IDS and (
        _RELEASE_YEAR.match(hit.identifier) or _RELEASE_YEAR.match(hit.title)
    ):
        return "public-domain claim on what looks like an old commercial release"
    if hit.licence.identifier in _PUBLIC_DOMAIN_IDS and _BROADCAST.search(hit.identifier):
        return "public-domain claim on a date-stamped, broadcast-style upload"
    if hit.licence.identifier in _PUBLIC_DOMAIN_IDS and "remaster" in name:
        return "public-domain claim on a remastered release"
    for word in _SPEECH_WORDS:
        if re.search(rf"(?<![a-z]){re.escape(word)}", name):
            return f"speech, not music ('{word}')"
    if _WEBSITE.search(name):
        return "uploaded under a website's name; ownership of the recording is unclear"
    return None


def http_get(url: str, *, timeout: float = 120.0, attempts: int = 3) -> bytes:
    """GET `url`, retrying a few times before giving up.

    archive.org answers a burst of requests with a timeout or a 503 often
    enough that a single failure says nothing about whether the item exists.
    """
    last: OSError | None = None
    for attempt in range(attempts):
        request = urllib.request.Request(url, headers={"User-Agent": USER_AGENT})
        try:
            with urllib.request.urlopen(request, timeout=timeout) as response:
                return bytes(response.read())
        except OSError as exc:  # urllib.error.URLError and HTTPError are OSErrors
            last = exc
            time.sleep(RETRY_PAUSE_SEC * (attempt + 1))
    raise FetchError(f"{url}: {last}")


def _docs(payload: object) -> list[dict[str, Any]]:
    if not isinstance(payload, dict):
        return []
    response = payload.get("response")
    if not isinstance(response, dict):
        return []
    docs = response.get("docs")
    return [doc for doc in docs if isinstance(doc, dict)] if isinstance(docs, list) else []


def _text(value: object) -> str:
    """archive.org returns a field as a string, a list of strings, or nothing."""
    if isinstance(value, str):
        return value
    if isinstance(value, list) and value and isinstance(value[0], str):
        return value[0]
    return ""


def search_subject(
    subject: str, *, fetch: Fetcher, rows: int = SEARCH_ROWS, field: str = "subject"
) -> list[SearchHit]:
    """Items whose `field` (subject tag, or title) names `subject`, with a usable licence.

    `licenseurl:[* TO *]` drops the majority of the archive's audio, which
    carries no licence field at all and so cannot be used here whatever it is.
    The accept list is applied to what comes back rather than expressed in the
    query: a Solr wildcard over a URL field is not something to trust a
    licensing decision to.

    `field="title"` widens the search for families that uploaders rarely tag
    but do name in titles; the evidence recorded on the row says which field
    matched, so a title match is never mistaken for a subject tag.
    """
    if field not in {"subject", "title"}:
        raise ValueError(f"search_subject: cannot search field {field!r}")
    query = f'mediatype:audio AND licenseurl:[* TO *] AND {field}:"{subject}"'
    url = (
        f"{SEARCH_ENDPOINT}?"
        + urllib.parse.urlencode({"q": query, "rows": rows, "output": "json"})
        + "&fl[]=identifier&fl[]=title&fl[]=licenseurl"
    )

    hits: list[SearchHit] = []
    evidence = subject if field == "subject" else f"title:{subject}"
    for doc in _docs(json.loads(fetch(url))):
        licence = classify_licence(_text(doc.get("licenseurl")))
        identifier = _text(doc.get("identifier"))
        if licence is not None and identifier:
            hits.append(SearchHit(identifier, _text(doc.get("title")), licence, evidence))
    return hits


def _seconds(raw: object) -> float | None:
    """Parse the `length` field, which is seconds on some items and mm:ss on others."""
    text = _text(raw).strip()
    if not text:
        return None
    try:
        parts = [float(part) for part in text.split(":")]
    except ValueError:
        return None
    total = 0.0
    for part in parts:
        total = total * 60.0 + part
    return total


def choose_audio_file(files: Sequence[object]) -> AudioFile | None:
    """The smallest decodable file in the item that is one track long.

    Returns None when the item holds no such file, which is the common case:
    an hour-long radio show, a photo set with one audio derivative, an item
    whose only audio is a 20-second station ident.
    """
    usable: list[AudioFile] = []
    for entry in files:
        if not isinstance(entry, dict) or _text(entry.get("format")) not in AUDIO_FORMATS:
            continue
        seconds = _seconds(entry.get("length"))
        name = _text(entry.get("name"))
        try:
            size = int(_text(entry.get("size")) or "0")
        except ValueError:
            continue
        if not name or seconds is None or not 0 < size <= MAX_FILE_BYTES:
            continue
        if MIN_TRACK_SECONDS <= seconds <= MAX_TRACK_SECONDS:
            usable.append(AudioFile(name, seconds, size))

    # Ties broken on name so two runs of this script pick the same file.
    return min(usable, key=lambda f: (f.size, f.name)) if usable else None


def download_to(url: str, destination: Path, *, timeout: float = 300.0) -> str:
    """Stream `url` to `destination` and return its SHA-256.

    Written to a neighbouring `.part` file and renamed once complete, so an
    interrupted run leaves no truncated audio that a later run would mistake
    for a finished download and skip.
    """
    destination.parent.mkdir(parents=True, exist_ok=True)
    partial = destination.with_suffix(destination.suffix + ".part")
    digest = hashlib.sha256()

    request = urllib.request.Request(url, headers={"User-Agent": USER_AGENT})
    try:
        with (
            urllib.request.urlopen(request, timeout=timeout) as response,
            partial.open("wb") as handle,
        ):
            while chunk := response.read(1 << 16):
                digest.update(chunk)
                handle.write(chunk)
    except OSError as exc:
        partial.unlink(missing_ok=True)
        raise FetchError(f"{url}: {exc}") from exc

    partial.replace(destination)
    return digest.hexdigest()


def sha256_of(path: Path) -> str:
    digest = hashlib.sha256()
    with path.open("rb") as handle:
        while chunk := handle.read(1 << 16):
            digest.update(chunk)
    return digest.hexdigest()


# ----------------------------------------------------------------------------
# Manifest
# ----------------------------------------------------------------------------


@dataclass(frozen=True)
class CorpusClip:
    """One fetched recording, and everything known about it that is true."""

    path: str
    slug: str
    licence: str
    licence_url: str
    source_url: str
    #: The archive.org subject tag this row was filed under, e.g. `ia-subject:forró`.
    slug_evidence: str
    title: str
    sha256: str


def write_manifest(clips: Sequence[CorpusClip], destination: Path) -> None:
    """Write the corpus manifest `run_holdout.load_manifest` reads.

    `trueBpm` and `trueMeter` are written EMPTY, every row, deliberately. The
    README says those are established by hand - tap along, verify against a
    metronome, count bar lines - and nobody has done that for these recordings.
    Filling them from the family's typical tempo range would produce a corpus
    that scores well against its own assumptions and means nothing. Empty is
    the true value, `load_manifest` reads it as unknown, and `score_holdout`
    leaves those rows out of the gate rather than scoring them against a guess.

    Rows are sorted by path so the file is stable across runs and a re-fetch
    shows up in a diff as the rows that actually changed.
    """
    destination.parent.mkdir(parents=True, exist_ok=True)
    with destination.open("w", newline="", encoding="utf-8") as handle:
        writer = csv.DictWriter(handle, fieldnames=list(MANIFEST_FIELDS))
        writer.writeheader()
        for clip in sorted(clips, key=lambda c: c.path):
            writer.writerow(
                {
                    "path": clip.path,
                    "slug": clip.slug,
                    "trueBpm": "",
                    "trueMeter": "",
                    "licence": clip.licence,
                    "sourceUrl": clip.source_url,
                    "licenceUrl": clip.licence_url,
                    "slugEvidence": clip.slug_evidence,
                    "title": clip.title,
                    "sha256": clip.sha256,
                }
            )


def taxonomy_slugs(taxonomy: Path) -> list[str]:
    families = json.loads(taxonomy.read_text(encoding="utf-8"))
    return [str(family["slug"]) for family in families]


# ----------------------------------------------------------------------------
# Fetching a family
# ----------------------------------------------------------------------------


def fetch_family(
    slug: str,
    *,
    corpus: Path,
    wanted: int,
    fetch: Fetcher,
    taken: set[str],
    dry_run: bool,
    fields: Sequence[str] = ("subject",),
) -> list[CorpusClip]:
    """Fetch up to `wanted` clips for one family, skipping anything already taken.

    `taken` is shared across families: a track tagged both "salsa" and "cumbia"
    would otherwise be filed twice under two different families and quietly
    guarantee one of them wrong.
    """
    clips: list[CorpusClip] = []
    seen_titles: set[str] = set()

    searches = [(subject, field) for field in fields for subject in FAMILY_SEARCH_TERMS[slug]]
    for subject, field in searches:
        if len(clips) >= wanted:
            break
        try:
            hits = search_subject(subject, fetch=fetch, field=field)
        except (FetchError, json.JSONDecodeError) as exc:
            print(f"  search {field}:{subject!r} failed: {exc}", flush=True)
            continue

        for hit in hits:
            if len(clips) >= wanted:
                break
            if hit.identifier in taken:
                continue
            taken.add(hit.identifier)
            reason = implausible(hit)
            title_key = re.sub(r"\W+", " ", hit.title.lower()).strip()
            if reason is None and title_key and title_key in seen_titles:
                reason = "same title as an item already taken (a duplicate upload)"
            if reason is not None:
                print(f"  skipped {hit.identifier}: {reason}", flush=True)
                continue
            seen_titles.add(title_key)

            time.sleep(REQUEST_PAUSE_SEC)
            try:
                payload = json.loads(fetch(f"{METADATA_ENDPOINT}{hit.identifier}"))
            except (FetchError, json.JSONDecodeError) as exc:
                print(f"  metadata {hit.identifier} failed: {exc}", flush=True)
                continue

            files = payload.get("files") if isinstance(payload, dict) else None
            chosen = choose_audio_file(files if isinstance(files, list) else [])
            if chosen is None:
                continue

            path = f"{slug}/{hit.identifier}{Path(chosen.name).suffix.lower()}"
            source_url = f"{DETAILS_ENDPOINT}{hit.identifier}"
            if dry_run:
                print(f"  would fetch {path}  {chosen.seconds:.0f}s  {hit.licence.identifier}")
                clips.append(
                    CorpusClip(
                        path=path,
                        slug=slug,
                        licence=hit.licence.identifier,
                        licence_url=hit.licence.url,
                        source_url=source_url,
                        slug_evidence=f"ia-subject:{hit.subject}",
                        title=hit.title,
                        sha256="",
                    )
                )
                continue

            destination = corpus / path
            download = f"{DOWNLOAD_ENDPOINT}{hit.identifier}/{urllib.parse.quote(chosen.name)}"
            try:
                # Re-running this script must not re-download what is already on
                # disk: the corpus is tens of files and the archive is a charity.
                if destination.exists():
                    digest = sha256_of(destination)
                else:
                    digest = download_to(download, destination)
            except (FetchError, OSError) as exc:
                print(f"  download {hit.identifier} failed: {exc}", flush=True)
                continue

            print(f"  {path}  {chosen.seconds:.0f}s  {hit.licence.identifier}", flush=True)
            clips.append(
                CorpusClip(
                    path=path,
                    slug=slug,
                    licence=hit.licence.identifier,
                    licence_url=hit.licence.url,
                    source_url=source_url,
                    slug_evidence=f"ia-subject:{hit.subject}",
                    title=hit.title,
                    sha256=digest,
                )
            )

    return clips


def main(argv: list[str] | None = None) -> int:
    here = Path(__file__).resolve().parent
    parser = argparse.ArgumentParser(
        description=__doc__, formatter_class=argparse.RawTextHelpFormatter
    )
    parser.add_argument("--corpus", type=Path, default=here / "corpus")
    parser.add_argument("--manifest", type=Path, default=here / "manifest.csv")
    parser.add_argument(
        "--taxonomy",
        type=Path,
        default=here.parents[2] / "packages" / "core" / "schema" / "taxonomy.json",
        help="the canonical family list; every slug fetched must appear in it",
    )
    parser.add_argument("--per-family", type=int, default=DEFAULT_PER_FAMILY)
    parser.add_argument(
        "--families",
        nargs="*",
        help="taxonomy slugs to fetch; default is all of them",
    )
    parser.add_argument(
        "--dry-run",
        action="store_true",
        help="search and filter licences, download nothing, write nothing",
    )
    parser.add_argument(
        "--search-titles",
        action="store_true",
        help="after subject tags, also search item titles (recorded as title:<term> evidence)",
    )
    args = parser.parse_args(argv)

    slugs = taxonomy_slugs(args.taxonomy)
    untermed = [slug for slug in slugs if slug not in FAMILY_SEARCH_TERMS]
    if untermed:
        # The taxonomy is canonical and this table is a hand-written companion
        # to it. Silently skipping a new family would show up much later as a
        # coverage gap nobody could explain.
        print(f"no search terms for: {', '.join(untermed)}", file=sys.stderr)
        return 1

    wanted = args.families or slugs
    unknown = [slug for slug in wanted if slug not in slugs]
    if unknown:
        print(f"not taxonomy families: {', '.join(unknown)}", file=sys.stderr)
        return 1

    from eval.corpus import CorpusRow, merge_rows, read_manifest
    from eval.corpus import write_manifest as write_rows

    existing = read_manifest(args.manifest) if args.manifest.exists() else []
    # Items already in the manifest are taken: a re-run must not file the same
    # recording twice, under the same or another family.
    taken: set[str] = {row.identifier for row in existing}
    already = {row.slug: sum(r.slug == row.slug for r in existing) for row in existing}
    fields = ("subject", "title") if args.search_titles else ("subject",)
    clips: list[CorpusClip] = []
    for slug in wanted:
        need = max(0, args.per_family - already.get(slug, 0))
        print(f"{slug}: have {already.get(slug, 0)}, fetching up to {need}", flush=True)
        if need == 0:
            continue
        clips.extend(
            fetch_family(
                slug,
                corpus=args.corpus,
                wanted=need,
                fetch=http_get,
                taken=taken,
                dry_run=args.dry_run,
                fields=fields,
            )
        )

    covered = {clip.slug for clip in clips}
    missing = [slug for slug in wanted if slug not in covered]
    print(f"\n{len(clips)} clip(s) across {len(covered)}/{len(wanted)} families")
    if missing:
        print(f"no usable licensed material found for: {', '.join(missing)}")

    if args.dry_run:
        print("dry run: manifest not written")
        return 0

    # MERGED into the existing manifest, never rewritten from this run alone:
    # fetching one family used to discard every other family's rows, and with
    # them any listening verdicts recorded there.
    incoming = [
        CorpusRow(
            path=c.path,
            slug=c.slug,
            licence=c.licence,
            sourceUrl=c.source_url,
            licenceUrl=c.licence_url,
            slugEvidence=c.slug_evidence,
            title=c.title,
            sha256=c.sha256,
        )
        for c in clips
    ]
    write_rows(merge_rows(existing, incoming), args.manifest)
    print(f"wrote {args.manifest} ({len(incoming)} new or refreshed row(s))")
    print(
        "New rows are labelStatus=unverified: run `python -m eval.audit_labels`, "
        "then verify by ear."
    )
    return 0


if __name__ == "__main__":
    sys.exit(main())
