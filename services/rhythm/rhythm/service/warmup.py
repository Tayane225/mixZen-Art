"""Paying the first-call cost once, at startup, instead of on the first upload.

`import rhythm.analyze` alone costs 32 seconds on the machine this is
demonstrated on, and loading beat_this and CLAP adds roughly twenty more. That
is why this is a long-lived service rather than a subprocess per request: the
bill is unavoidable, so it gets paid where nobody is watching.

Constructing the models is NOT enough. Roughly half the first-call cost is
lazy work that only happens when audio actually flows through them - librosa's
resampler tables, CLAP's mel filterbank, and torch choosing a convolution
algorithm the first time it sees a given input shape. Skip it and that half
lands on the first upload of the demonstration, which is the one moment it must
not. So warm-up runs a real analysis, through the same function the endpoint
calls, on a click track generated here.

Warm-up also decides HOW rhythms get named. A trained head is loaded from disk
when there is one and the analysis uses it; when there is not, or when the file
on disk will not load, naming falls back to zero-shot CLAP. Both are working
states, they are not equally trustworthy, and they are indistinguishable from
outside - so which one is live is logged and published on /readyz.
"""

from __future__ import annotations

import json
import logging
import os
from functools import lru_cache
from pathlib import Path
from typing import TYPE_CHECKING

from rhythm.service.wire import AnalysisFn, Taxonomy

if TYPE_CHECKING:
    from rhythm.head import AnyHead

logger = logging.getLogger("rhythm.service.warmup")

# taxonomy.json is generated from the TypeScript source and is the one
# canonical copy; the Python side reads it rather than keeping a second list
# that could disagree about what a rhythm is called.
TAXONOMY_PATH_ENV = "RHYTHM_TAXONOMY_PATH"
EMIT_COMMAND = "pnpm --filter @repo/core schema:emit"

# Where a trained head is expected to be. Overridable because the file is
# produced by a training run that may not have happened on this machine. The
# v2 head written by train/train_real.py wins over the legacy v1 head.joblib
# when both exist; the legacy file is never overwritten or deleted.
HEAD_PATH_ENV = "RHYTHM_HEAD_PATH"

# Resolved from __file__, never the cwd: the service is started from whatever
# directory the operator happens to be in, and a relative path would work in
# development and fail in the room.
_REPO_ROOT = Path(__file__).resolve().parents[4]
_SERVICE_ROOT = Path(__file__).resolve().parents[2]
DEFAULT_TAXONOMY_PATH = _REPO_ROOT / "packages" / "core" / "schema" / "taxonomy.json"
DEFAULT_HEAD_PATH = _SERVICE_ROOT / "train" / "rhythm-head.joblib"
LEGACY_HEAD_PATH = _SERVICE_ROOT / "train" / "head.joblib"

# Long enough to be a real analysis and short enough not to dominate startup.
# 20s at 120bpm in 4/4 gives 40 beats and 10 bars - past MIN_GAPS_FOR_TEMPO and
# MIN_SPANS_FOR_METER, so warm-up exercises the ordinary path rather than the
# widened retry - and spans two CLAP windows, so the multi-window pooling runs
# too.
WARMUP_SECONDS = 20.0
WARMUP_BPM = 120.0
WARMUP_PULSES_PER_BAR = 4


class TaxonomyUnavailableError(RuntimeError):
    """taxonomy.json is missing or unusable, so nothing can be named."""


def taxonomy_path() -> Path:
    override = os.environ.get(TAXONOMY_PATH_ENV)
    return Path(override) if override else DEFAULT_TAXONOMY_PATH


def load_taxonomy() -> list[dict[str, str]]:
    """The rhythm families, projected to the two keys the analyser reads.

    Projected rather than passed through whole because the file also holds
    tempo ranges, which are lists - so the honest type of a raw entry is not
    Mapping[str, str], and zero_shot_label's signature says it is. Narrowing
    here keeps one lie out of the type system and makes the cache key, which
    hashes the descriptions, well defined.
    """
    path = taxonomy_path()
    try:
        raw = json.loads(path.read_text(encoding="utf-8"))
    except OSError as exc:
        raise TaxonomyUnavailableError(
            f"the rhythm taxonomy is not at {path}; it is generated from the TypeScript "
            f"source, so run `{EMIT_COMMAND}` from the repository root and start again"
        ) from exc
    except ValueError as exc:
        raise TaxonomyUnavailableError(
            f"the rhythm taxonomy at {path} is not valid JSON; regenerate it with "
            f"`{EMIT_COMMAND}`"
        ) from exc

    if not isinstance(raw, list) or not raw:
        raise TaxonomyUnavailableError(
            f"the rhythm taxonomy at {path} holds no entries; regenerate it with "
            f"`{EMIT_COMMAND}`"
        )

    entries: list[dict[str, str]] = []
    for index, entry in enumerate(raw):
        slug = entry.get("slug") if isinstance(entry, dict) else None
        description = entry.get("description") if isinstance(entry, dict) else None
        if not isinstance(slug, str) or not isinstance(description, str):
            raise TaxonomyUnavailableError(
                f"entry {index} in the rhythm taxonomy at {path} has no usable slug and "
                f"description; regenerate it with `{EMIT_COMMAND}`"
            )
        entries.append({"slug": slug, "description": description})
    return entries


def head_path() -> Path:
    override = os.environ.get(HEAD_PATH_ENV)
    if override:
        return Path(override)
    return DEFAULT_HEAD_PATH if DEFAULT_HEAD_PATH.exists() else LEGACY_HEAD_PATH


def load_head_file(path: Path) -> AnyHead:
    """Indirection over rhythm.head.load_head_file, so tests can stub one seam."""
    from rhythm.head import load_head_file as read

    return read(path)


@lru_cache(maxsize=1)
def load_head() -> AnyHead | None:
    """The trained classifier head, or None to name rhythms zero-shot instead.

    Cached for the same reason rhythm.embed.load_clap is: it is a process-wide
    model handle that warm-up pays for once and every analysis then reuses.

    NOTHING in here may raise. The file is written by a training run that
    happened elsewhere, so "there is no head" and "the head will not load" are
    both ordinary, and neither is a reason for the analyser to refuse to start -
    it named rhythms zero-shot for the whole of D1-D6 and can go on doing so.
    The failure is loud in the log and on /readyz instead of fatal.

    The import is deferred because a service with no head must not pay for
    numpy and sklearn to find that out; see rhythm/runtime.py for why the
    timing of the first numpy import in this process matters.
    """
    path = head_path()
    if not path.exists():
        logger.info("no trained head at %s; naming rhythms zero-shot", path)
        return None

    try:
        from rhythm.head import LegacyHead, RhythmHead

        head = load_head_file(path)
    except Exception as exc:
        # The message names what the file actually held - "a dict but not a
        # head file", "unpickled as str" - which is the one fact that tells an
        # operator they saved the wrong object.
        logger.exception(
            "the trained head at %s would not load (%s); naming rhythms zero-shot", path, exc
        )
        return None

    if isinstance(head, RhythmHead):
        from rhythm.rhythm_features import FEATURE_VERSION

        # A head fitted on a different rhythm-feature layout would score every
        # upload against the wrong columns. Refuse it once, here.
        if "rhythm" in head.feature_blocks and head.feature_version != FEATURE_VERSION:
            logger.error(
                "the trained head at %s was fitted on rhythm features %s, but this analyser "
                "builds %s; naming rhythms zero-shot",
                path,
                head.feature_version,
                FEATURE_VERSION,
            )
            return None
        logger.info("naming rhythms with the trained head at %s (%s)", path, head.description)
        return head

    if isinstance(head, LegacyHead):
        from rhythm.classify import FEATURE_DIM

        # The legacy head reads the full 716-d concatenated vector. A head fitted
        # on one of train/evaluate.py's ablations is a different width and would
        # raise on every single upload. One line here beats that.
        width = getattr(head.pipeline, "n_features_in_", None)
        if width != FEATURE_DIM:
            logger.error(
                "the trained head at %s reads %s features, not the %d this analyser builds; "
                "naming rhythms zero-shot",
                path,
                width,
                FEATURE_DIM,
            )
            return None
        logger.info("naming rhythms with the legacy trained head at %s (candidates only)", path)
        return head

    return None


def naming_identity() -> str:
    """What answers the naming question, as a short stable string.

    Part of every cached profile's key: swapping the head must not keep serving
    labels the previous model chose for identical bytes.
    """
    head = load_head()
    return "zero-shot" if head is None else f"head:{head.model_id}"


def naming_path_detail() -> str:
    """One sentence saying which naming path is live, and how far it may go.

    Published on /readyz so the operator can tell which one answered without
    reading back through the log. It is worth publishing because the fallback is
    silent by design: a head that failed to load leaves a service that starts,
    answers and names rhythms - just not with the model somebody trained.
    """
    head = load_head()
    if head is None:
        return f"Naming rhythms zero-shot; no usable trained head at {head_path()}."

    # Imported only once a head has loaded, which has already paid for numpy: a
    # service with no head must not import it just to say so (see load_head).
    from rhythm.head import LegacyHead

    if isinstance(head, LegacyHead):
        return (
            f"Naming rhythms with the legacy trained head at {head_path()}: generated-audio "
            "MLP, uncalibrated, so it suggests candidates and never asserts a name."
        )
    scope = (
        "names a family when its thresholds pass"
        if head.assert_names
        else "suggests candidates only, because it was trained on labels nobody has verified"
    )
    return (
        f"Naming rhythms with the trained head at {head_path()} ({head.description}); "
        f"it {scope}."
    )


def click_track_wav(
    *,
    seconds: float = WARMUP_SECONDS,
    bpm: float = WARMUP_BPM,
    pulses_per_bar: int = WARMUP_PULSES_PER_BAR,
) -> bytes:
    """A WAV of accented clicks, built here rather than shipped as a fixture.

    Generated in-process so warm-up depends on nothing but this file: a missing
    or moved audio fixture would turn a startup that merely needs to be slow
    into one that fails. Encoded to WAV rather than handed over as an array so
    that decode() is warmed too - it is the first stage of every real request.

    numpy and soundfile are imported inside the function to keep importing this
    module cheap; see rhythm/runtime.py for why the timing of the first numpy
    import matters.
    """
    import io

    import numpy as np
    import soundfile as sf

    from rhythm.models import ANALYSIS_SAMPLE_RATE

    sr = ANALYSIS_SAMPLE_RATE
    audio = np.zeros(int(seconds * sr), dtype=np.float32)

    beat_sec = 60.0 / bpm
    click_samples = int(0.04 * sr)
    envelope = np.exp(-np.arange(click_samples, dtype=np.float64) / sr * 60.0)

    for index in range(int(seconds / beat_sec)):
        # An accented downbeat is what gives the tracker bar lines to find, so
        # the warm-up run reaches detect_meter with something to measure rather
        # than falling through to the default.
        accented = index % pulses_per_bar == 0
        frequency = 1800.0 if accented else 1200.0
        amplitude = 0.9 if accented else 0.45
        tone = np.sin(2 * np.pi * frequency * np.arange(click_samples) / sr)
        start = int(index * beat_sec * sr)
        end = min(start + click_samples, audio.size)
        audio[start:end] += (tone * envelope * amplitude)[: end - start].astype(np.float32)

    buffer = io.BytesIO()
    sf.write(buffer, audio, sr, format="WAV")
    return buffer.getvalue()


def run_warmup(analysis: AnalysisFn) -> Taxonomy:
    """Load the taxonomy, run one real analysis, and hand back the taxonomy.

    `analysis` is passed in rather than imported so that what gets warmed is
    provably the same function the endpoint calls. Warming a second code path
    that merely resembles it would leave the real one cold while reporting
    "ready", which is the one failure this whole module exists to prevent.

    Raises on any failure. The caller records that as status "failed" and keeps
    the process alive to explain itself.
    """
    from rhythm.runtime import configure_threads, configure_torch

    # Called again here, not only from __main__, because uvicorn can be pointed
    # at this app directly and that entrypoint would never have run it. Both
    # calls are idempotent, and this one still lands before the first numpy
    # import: every heavy import in this service is inside a function body.
    configure_threads()

    # Before configure_torch, which is what actually imports torch and costs ten
    # seconds. Reading a JSON file is free, and it is the failure that actually
    # happens - a checkout where nobody has run the emit script yet. Fail on it
    # first and the operator reads the fix immediately instead of watching a
    # progress bar advance towards a message that was already decided.
    taxonomy = load_taxonomy()

    # Before configure_torch too, and for the second half of the same reason:
    # this is cheap, and an operator who has just trained a head wants to know
    # whether it loaded now rather than after a minute of watching torch import.
    # It cannot fail the warm-up - load_head() swallows everything - so the only
    # thing being bought here is the timing of the message.
    load_head()

    configure_torch()

    # Drained rather than collected: the events are the endpoint's business,
    # and what matters here is only that every stage ran.
    for _ in analysis(click_track_wav(), taxonomy):
        pass
    return taxonomy
