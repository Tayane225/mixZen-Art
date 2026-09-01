"""The cache that makes a rehearsed demonstration instant.

Every test here redirects RHYTHM_CACHE_DIR at a tmp_path. Without that these
would read and write the developer's real cache, and a passing suite would be
evidence about their laptop rather than about the code.
"""

from __future__ import annotations

import json
from pathlib import Path

import pytest

from rhythm import profile_cache
from rhythm.version import ANALYZER_VERSION
from tests.service_fakes import TAXONOMY, cached_analysis


@pytest.fixture(autouse=True)
def isolated_cache(tmp_path: Path, monkeypatch: pytest.MonkeyPatch) -> Path:
    monkeypatch.setenv(profile_cache.CACHE_DIR_ENV, str(tmp_path))
    return tmp_path


def test_the_same_bytes_and_taxonomy_give_the_same_key() -> None:
    first = profile_cache.cache_key(b"audio", TAXONOMY)
    second = profile_cache.cache_key(b"audio", TAXONOMY)
    assert first == second, (
        "the same upload hashed to two different keys, so nothing would ever hit the cache "
        "and every rehearsed file would still cost nineteen seconds"
    )


def test_different_bytes_give_different_keys() -> None:
    assert profile_cache.cache_key(b"audio", TAXONOMY) != profile_cache.cache_key(
        b"other audio", TAXONOMY
    ), (
        "two different uploads share a cache key; one file's groove would be reported as "
        "the other's, which is the one thing analysis must never do"
    )


def test_editing_a_taxonomy_description_invalidates_the_key() -> None:
    """The label is a nearest-neighbour match against these strings, so a
    reworded description can change the answer. A stale entry would not fail
    loudly - it would name the rhythm wrong."""
    edited = [{**TAXONOMY[0], "description": "something else entirely"}, *TAXONOMY[1:]]
    assert profile_cache.cache_key(b"audio", TAXONOMY) != profile_cache.cache_key(b"audio", edited)


def test_reordering_a_word_across_a_description_boundary_changes_the_key() -> None:
    """Length-prefixed hashing, as in embed.py: plain concatenation would let
    ("swing", "feel") and ("swing feel", "") collide."""
    a = [{"slug": "a", "description": "swing"}, {"slug": "b", "description": "feel"}]
    b = [{"slug": "a", "description": "swingfeel"}, {"slug": "b", "description": ""}]
    assert profile_cache.cache_key(b"audio", a) != profile_cache.cache_key(b"audio", b)


def test_the_analyzer_version_is_part_of_the_key(monkeypatch: pytest.MonkeyPatch) -> None:
    """ANALYZER_VERSION exists to mark changes that alter output for identical
    input. A cache that ignored it would serve the previous version's numbers
    under the new version's name."""
    before = profile_cache.cache_key(b"audio", TAXONOMY)
    monkeypatch.setattr(profile_cache, "ANALYZER_VERSION", "rhythm@9.9.9")
    assert profile_cache.cache_key(b"audio", TAXONOMY) != before, (
        f"the key did not move when the analyser version changed from {ANALYZER_VERSION}"
    )


def test_a_stored_analysis_comes_back_unchanged() -> None:
    stored = cached_analysis()
    profile_cache.store("key", stored)
    loaded = profile_cache.load("key")
    assert loaded == stored, (
        "the round trip through disk changed the analysis; a cache hit must be the same "
        "answer the live run gave, or cacheHit: true is a false claim"
    )


def test_a_missing_entry_is_a_miss_not_an_error() -> None:
    assert profile_cache.load("nothing-here") is None


def test_a_corrupt_entry_is_a_miss_not_an_error(isolated_cache: Path) -> None:
    """A half-written or hand-edited file must cost nineteen seconds, never the
    run. A cache is an optimisation and may not be a failure mode."""
    profile_cache.store("key", cached_analysis())
    (isolated_cache / "profiles" / "key.json").write_text("{ not json", encoding="utf-8")
    assert profile_cache.load("key") is None


def test_an_entry_of_the_wrong_shape_is_a_miss(isolated_cache: Path) -> None:
    """Valid JSON of the wrong shape is the dangerous case: it would otherwise
    reach the web app as a plausible wrong answer rather than as an error."""
    directory = isolated_cache / "profiles"
    directory.mkdir(parents=True, exist_ok=True)
    (directory / "key.json").write_text('{"decoded": {"stage": "decoded"}}', encoding="utf-8")
    assert profile_cache.load("key") is None


def test_a_fingerprint_of_the_wrong_length_is_rejected(isolated_cache: Path) -> None:
    """The dangerous corruption is the one that still parses. RhythmProfile pins
    the fingerprint at 192, and so does the web app's Zod mirror, so an entry
    that lost some would be rejected on the wire rather than here - after the
    user had waited for it."""
    payload = cached_analysis().model_dump(by_alias=True)
    payload["done"]["profile"]["grooveFingerprint"] = [0.0] * 8

    directory = isolated_cache / "profiles"
    directory.mkdir(parents=True, exist_ok=True)
    (directory / "key.json").write_text(json.dumps(payload), encoding="utf-8")

    assert profile_cache.load("key") is None


def test_storing_leaves_no_temporary_behind(isolated_cache: Path) -> None:
    profile_cache.store("key", cached_analysis())
    strays = list((isolated_cache / "profiles").glob("*.tmp"))
    assert strays == [], f"the atomic write left {strays} behind"


def test_an_unwritable_cache_directory_does_not_raise(monkeypatch: pytest.MonkeyPatch) -> None:
    """Rehearsal happens the night before a demonstration, often on a machine
    with a full disk or a synced folder. Failing to cache is acceptable;
    raising in the middle of an analysis is not."""

    def refuse(*_args: object, **_kwargs: object) -> None:
        raise OSError("read-only file system")

    monkeypatch.setattr(Path, "mkdir", refuse)
    profile_cache.store("key", cached_analysis())


def test_the_cache_directory_follows_the_environment(monkeypatch: pytest.MonkeyPatch) -> None:
    """Read on every call rather than resolved at import, so an operator can
    point it somewhere else without restarting anything."""
    monkeypatch.setenv(profile_cache.CACHE_DIR_ENV, "/somewhere/else")
    assert profile_cache.cache_dir() == Path("/somewhere/else") / "profiles"
