"""Analyse files ahead of a demonstration so they answer instantly on the day.

Run this the day before, on the machine that will be used, with the files that
will be used:

    python scripts/rehearse.py demo/afrobeats.mp3 demo/makossa.wav

Each file is analysed exactly as the service would analyse it and the result is
written to the same cache the service reads, keyed on the file's bytes. On the
day those uploads come back in about fifty milliseconds instead of nineteen
seconds, and the service still reports cacheHit: true, so nothing about what is
shown is a pretence.

This is also the honest way to find out whether a file works at all. A recording
the analyser cannot measure fails here, in an empty room, rather than in front
of the tutors.
"""

from __future__ import annotations

from rhythm.runtime import configure_threads

# Before anything imports numpy or torch - see rhythm/runtime.py. This script
# is the entrypoint for its own process, so the same rule applies as in
# rhythm/service/__main__.py.
configure_threads()

import argparse  # noqa: E402
import sys  # noqa: E402
import time  # noqa: E402
from dataclasses import dataclass  # noqa: E402
from pathlib import Path  # noqa: E402

from rhythm import profile_cache  # noqa: E402
from rhythm.service.app import analyze_streaming  # noqa: E402
from rhythm.service.warmup import load_taxonomy, naming_identity  # noqa: E402
from rhythm.service.wire import (  # noqa: E402
    AnalysisEvent,
    AnalysisRejection,
    BeatsEvent,
    CachedAnalysis,
    DecodedEvent,
    DoneEvent,
    GrooveEvent,
    Taxonomy,
)


@dataclass(frozen=True)
class Outcome:
    path: Path
    elapsed_sec: float
    already_cached: bool
    tempo_bpm: float | None = None
    meter: str | None = None
    label: str | None = None
    label_confidence: float = 0.0
    failure: str | None = None

    @property
    def ok(self) -> bool:
        return self.failure is None


def rehearse_one(path: Path, taxonomy: Taxonomy, *, force: bool) -> Outcome:
    started = time.monotonic()
    try:
        upload = path.read_bytes()
    except OSError as exc:
        return Outcome(path, time.monotonic() - started, False, failure=str(exc))

    # The same key the service computes, naming model included, or a rehearsed
    # file would miss the cache on the day.
    key = profile_cache.cache_key(upload, taxonomy, naming_identity())
    if not force and (cached := profile_cache.load(key)) is not None:
        return Outcome(
            path,
            time.monotonic() - started,
            already_cached=True,
            tempo_bpm=cached.done.profile.tempo_bpm,
            meter=cached.done.profile.meter,
            label=cached.done.profile.label,
            label_confidence=cached.done.profile.label_confidence,
        )

    seen: dict[str, AnalysisEvent] = {}
    try:
        for event in analyze_streaming(upload, taxonomy):
            seen[event.stage] = event
    except AnalysisRejection as exc:
        # A rejection is a fact about the file, not a crash: report it, keep
        # going, and let the summary decide the exit status. The operator wants
        # every bad file named in one run, not the first one.
        return Outcome(
            path, time.monotonic() - started, False, failure=f"{exc.code}: {exc.message}"
        )

    elapsed = time.monotonic() - started
    decoded, beats = seen.get("decoded"), seen.get("beats")
    groove, done = seen.get("groove"), seen.get("done")
    if not (
        isinstance(decoded, DecodedEvent)
        and isinstance(beats, BeatsEvent)
        and isinstance(groove, GrooveEvent)
        and isinstance(done, DoneEvent)
    ):
        return Outcome(path, elapsed, False, failure="the analyser did not finish every stage")

    profile_cache.store(
        key, CachedAnalysis(decoded=decoded, beats=beats, groove=groove, done=done)
    )
    return Outcome(
        path,
        elapsed,
        already_cached=False,
        tempo_bpm=done.profile.tempo_bpm,
        meter=done.profile.meter,
        label=done.profile.label,
        label_confidence=done.profile.label_confidence,
    )


def _describe(outcome: Outcome) -> str:
    if not outcome.ok:
        return f"FAILED  {outcome.path.name}  {outcome.failure}"

    state = "already cached" if outcome.already_cached else "cached now"
    name = outcome.label or "no confident name"
    return (
        f"ok      {outcome.path.name}  {outcome.elapsed_sec:6.1f}s  "
        f"{outcome.tempo_bpm:.1f}bpm {outcome.meter}  "
        f"{name} ({outcome.label_confidence:.2f})  [{state}]"
    )


def main(argv: list[str] | None = None) -> int:
    parser = argparse.ArgumentParser(
        description=__doc__, formatter_class=argparse.RawTextHelpFormatter
    )
    parser.add_argument("files", nargs="+", type=Path, help="audio files to rehearse")
    parser.add_argument(
        "--force",
        action="store_true",
        help="re-analyse even files already in the cache, and overwrite them",
    )
    args = parser.parse_args(argv)

    taxonomy = load_taxonomy()
    print(f"cache: {profile_cache.cache_dir()}")
    print(f"taxonomy: {len(taxonomy)} rhythm families")

    # The first file also pays for loading the models, so it looks far slower
    # than the rest. Saying so up front stops that being read as a bad file.
    print("the first file includes model loading and will take about a minute longer\n")

    outcomes: list[Outcome] = []
    for path in args.files:
        outcome = rehearse_one(path, taxonomy, force=args.force)
        outcomes.append(outcome)
        print(_describe(outcome), flush=True)

    analysed = [o for o in outcomes if o.ok and not o.already_cached]
    failed = [o for o in outcomes if not o.ok]
    print(
        f"\n{len(outcomes)} file(s): {len(outcomes) - len(failed)} ready, "
        f"{len(failed)} failed, {len(analysed)} newly analysed"
    )
    if analysed:
        # The slowest newly analysed file is the honest headline: it is what a
        # cold upload will cost on the day if the operator picks a file they
        # did not rehearse.
        slowest = max(analysed, key=lambda o: o.elapsed_sec)
        print(f"slowest analysis: {slowest.elapsed_sec:.1f}s ({slowest.path.name})")

    for outcome in failed:
        print(f"still not usable: {outcome.path} - {outcome.failure}")

    # Non-zero on any failure, so this can be trusted from a checklist rather
    # than read carefully at midnight.
    return 1 if failed else 0


if __name__ == "__main__":
    sys.exit(main())
