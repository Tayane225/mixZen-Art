"""Analyses of uploads we have already seen, byte for byte.

This is the demonstration's insurance. Analysis costs 18-23 seconds on the
machine it will be shown on, and that is a measured floor, not slack that can
be tuned away. A file rehearsed the day before comes back in about fifty
milliseconds instead.

It is not a trick, and it is not the generation cache's kind of fallback. That
one may answer with a DIFFERENT track when the generator is slow, because any
track in the right rhythm answers the request. This one may only ever answer
with the same file's own numbers: the key is a hash of the exact upload bytes,
so a hit means these measurements were taken from this audio by this analyser.
The service reports cacheHit: true either way, so the claim is checkable.

Anything unreadable is treated as a miss and re-analysed rather than raised. A
cache is an optimisation and must never be the reason an analysis fails.
"""

from __future__ import annotations

import contextlib
import hashlib
import os
from collections.abc import Mapping, Sequence
from pathlib import Path

from rhythm.service.wire import CachedAnalysis
from rhythm.version import ANALYZER_VERSION

# The same variable embed.py reads, so one setting moves every cache this
# service writes and an operator has one directory to clear.
CACHE_DIR_ENV = "RHYTHM_CACHE_DIR"


def cache_dir() -> Path:
    """Where stored analyses live.

    Read from the environment on every call rather than resolved at import, so
    a test or an operator can redirect it after this module is loaded.
    """
    root = os.environ.get(CACHE_DIR_ENV)
    base = Path(root) if root else Path.home() / ".cache" / "mixzen-rhythm"
    return base / "profiles"


def cache_key(
    upload: bytes, taxonomy: Sequence[Mapping[str, str]], naming: str = "zero-shot"
) -> str:
    """A content hash over everything that can change the answer.

    Four parts, and all four are load-bearing:

    - the raw upload bytes, which is what makes a hit the same file rather than
      a similar one;
    - ANALYZER_VERSION, because that constant exists precisely to mark changes
      that alter output for identical input;
    - the taxonomy descriptions, because the label is a nearest-neighbour match
      against those strings. The taxonomy is still being edited, and a stale
      label would not fail loudly - it would name the rhythm wrong, which is
      worse than being slow;
    - the naming model's identity (warmup.naming_identity: "zero-shot" or the
      head file's content hash). Without it, replacing a trained head kept
      serving the previous model's labels for every file analysed before the
      swap, because neither the bytes nor the analyser version had changed.

    Each part is length-prefixed before hashing, as in embed.py: plain
    concatenation would let two different taxonomies whose descriptions differ
    only by where a word sits across a boundary collide.
    """
    digest = hashlib.sha256()

    def absorb(part: bytes) -> None:
        digest.update(f"{len(part)}:".encode("ascii"))
        digest.update(part)

    absorb(ANALYZER_VERSION.encode("utf-8"))
    absorb(naming.encode("utf-8"))
    absorb(upload)
    for entry in taxonomy:
        absorb(entry["description"].encode("utf-8"))
    return digest.hexdigest()


def load(key: str) -> CachedAnalysis | None:
    """The stored analysis, or None when there is nothing trustworthy on disk.

    Validation is not a formality. A half-written or hand-edited file can still
    parse as JSON while holding a fingerprint of the wrong length, and pydantic
    rejecting that here is what stops it reaching the web app as a plausible
    wrong answer. Every failure mode - missing, unreadable, malformed, stale
    shape - means the same thing: analyse it properly.
    """
    path = cache_dir() / f"{key}.json"
    try:
        raw = path.read_bytes()
    except OSError:
        return None

    try:
        return CachedAnalysis.model_validate_json(raw)
    except ValueError:
        return None


def store(key: str, analysis: CachedAnalysis) -> None:
    """Publish `analysis` under `key`, atomically.

    The write goes to a process-unique temporary file and is then moved into
    place, so a reader can only ever see the whole file or no file. Path.replace
    is os.replace underneath (ruff's PTH105 bans the bare call), which is the
    atomic overwrite on both POSIX and Windows.

    A cache that cannot be written costs speed, never the run, so every OSError
    is swallowed - including one raised while clearing up our own temporary.
    """
    directory = cache_dir()
    # The pid keeps two processes rehearsing the same file from writing over
    # each other's partial file; each publishes its own complete one.
    temporary = directory / f"{key}.{os.getpid()}.tmp"
    try:
        directory.mkdir(parents=True, exist_ok=True)
        temporary.write_bytes(analysis.model_dump_json(by_alias=True).encode("utf-8"))
        temporary.replace(directory / f"{key}.json")
    except OSError:
        with contextlib.suppress(OSError):
            temporary.unlink(missing_ok=True)
