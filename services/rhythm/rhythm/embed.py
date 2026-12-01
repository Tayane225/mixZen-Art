"""CLAP embeddings, made deterministic.

Three upstream traps are handled here, all of them silent failures:

1. ClapProcessor defaults to truncation="rand_trunc" and RANDOMLY CROPS any
   clip longer than the 10 s window, so the same file embeds differently on
   every call. We slice into fixed windows ourselves and mean-pool, so no
   single call ever exceeds the window.
2. The processor's audio kwarg was renamed across transformers versions:
   `audio=` on the pinned 4.57.1, `audios=` on others (e.g. what ACE-Step
   pulls in when generating the training corpus on Kaggle). The wrong name is
   silently accepted and yields no audio features, so we pick whichever the
   installed processor actually exposes rather than hard-coding one.
3. get_audio_features() returns an output object, not a bare tensor, in
   current transformers. Read .pooler_output when present.

Checkpoint: laion/larger_clap_music (Apache-2.0, music-trained). The
music-native alternatives — MERT, MuQ, AudioMAE — are all CC-BY-NC and
cannot ship in this product.

The taxonomy text vectors are cached to disk because every analysis re-encodes
the same static descriptions. The cache is keyed on a hash of the checkpoint
AND of the description strings themselves: the taxonomy is still being edited,
and a stale vector would not fail loudly — it would quietly name the rhythm
wrong, which is worse than being slow. Anything unreadable in the cache is
recomputed rather than raised, because a cache is an optimisation and must
never be able to fail an analysis.
"""

from __future__ import annotations

import contextlib
import hashlib
import os
import zipfile
from collections.abc import Sequence
from functools import lru_cache
from inspect import signature
from pathlib import Path
from typing import TYPE_CHECKING, Any, cast

import librosa
import numpy as np
import numpy.typing as npt
import torch

from rhythm.models import CLAP_EMBEDDING_DIM, CLAP_SAMPLE_RATE, CLAP_WINDOW_SEC

if TYPE_CHECKING:
    from transformers import ClapModel, ClapProcessor

CLAP_CHECKPOINT = "laion/larger_clap_music"
_WINDOW_SAMPLES = CLAP_SAMPLE_RATE * CLAP_WINDOW_SEC

TEXT_CACHE_DIR_ENV = "RHYTHM_CACHE_DIR"

# Bounded rather than unbounded: the service embeds one fixed taxonomy, but
# embed_texts takes arbitrary caller text, and an unbounded memo keyed on
# caller input is a slow leak in a long-lived process.
_TEXT_CACHE_ENTRIES = 8


def _from_cache_first(loader: Any) -> Any:
    """`loader.from_pretrained(CLAP_CHECKPOINT)`, preferring the local cache.

    A plain from_pretrained asks the Hub whether a newer revision exists before
    it reads the copy already on disk. Offline - a venue's wifi, a laptop on a
    train - every one of those HEAD requests waits out five retries with
    back-off, and warm-up stalls for minutes on a model that was never missing.
    So the cache is tried first with the network forbidden, and the Hub is only
    asked when the files are genuinely absent (a fresh machine), which is the
    one case where waiting for the network is correct.
    """
    try:
        return loader.from_pretrained(CLAP_CHECKPOINT, local_files_only=True)
    except OSError:
        return loader.from_pretrained(CLAP_CHECKPOINT)


@lru_cache(maxsize=1)
def load_clap() -> tuple[ClapModel, ClapProcessor]:
    from transformers import ClapModel, ClapProcessor

    model = _from_cache_first(ClapModel)
    model.eval()
    return model, _from_cache_first(ClapProcessor)


def _as_vector(output: Any) -> torch.Tensor:
    return cast(torch.Tensor, getattr(output, "pooler_output", output))


def _l2(vector: npt.NDArray[np.float64]) -> npt.NDArray[np.float64]:
    norm = float(np.linalg.norm(vector))
    return vector / norm if norm > 0 else vector


def _fixed_windows(
    audio: npt.NDArray[np.float32],
) -> tuple[list[npt.NDArray[np.float32]], npt.NDArray[np.float64]]:
    """Deterministic 10s windows covering the whole clip, with the number of
    NOVEL samples each contributes.

    The final window is aligned to the end of the clip rather than zero-padded,
    so no audio is discarded and no window contains padding. But when the
    natural remainder is small that window nearly duplicates its predecessor -
    measured at 99.0% identical for a 4,801-sample remainder - and pooling at
    equal weight would let 0.1s of new audio count for a quarter of the
    embedding. Weighting by novel content makes each window's influence
    proportional to what it actually adds, and varies continuously with clip
    length instead of jumping at a threshold.
    """
    n = audio.size
    window = _WINDOW_SAMPLES
    if n <= window:
        padded = np.zeros(window, dtype=np.float32)
        padded[:n] = audio
        return [padded], np.array([float(n)])

    starts = list(range(0, n - window + 1, window))
    weights = [float(window)] * len(starts)

    covered = starts[-1] + window
    if covered < n:
        starts.append(n - window)
        weights.append(float(n - covered))

    windows = [audio[s : s + window].astype(np.float32, copy=False) for s in starts]
    return windows, np.asarray(weights, dtype=np.float64)


def embed_audio(audio: npt.NDArray[np.float32], sr: int) -> npt.NDArray[np.float64]:
    if audio.size == 0:
        raise ValueError("embed_audio: audio is empty")

    if sr != CLAP_SAMPLE_RATE:
        audio = librosa.resample(
            audio.astype(np.float32, copy=False), orig_sr=sr, target_sr=CLAP_SAMPLE_RATE
        )

    model, processor = load_clap()
    windows, weights = _fixed_windows(audio.astype(np.float32, copy=False))

    # Pick the audio kwarg the installed transformers exposes — `audio` on the
    # pinned 4.57.1, `audios` elsewhere. Same mel extractor, so identical
    # embeddings; only the keyword differs. See the module docstring, point 2.
    audio_kw = "audio" if "audio" in signature(processor.__call__).parameters else "audios"
    inputs = processor(
        **{audio_kw: windows},
        sampling_rate=CLAP_SAMPLE_RATE,
        return_tensors="pt",
    )
    with torch.no_grad():
        features = _as_vector(model.get_audio_features(**inputs))

    stacked = features.cpu().numpy().astype(np.float64)
    pooled = (stacked * weights[:, None]).sum(axis=0) / weights.sum()
    if pooled.shape != (CLAP_EMBEDDING_DIM,):
        raise ValueError(
            f"CLAP audio features have shape {pooled.shape}, expected ({CLAP_EMBEDDING_DIM},); "
            "audio and text embeddings must share a space for zero-shot matching to mean anything"
        )
    return _l2(pooled)


def _text_cache_dir() -> Path:
    """Where the encoded taxonomy lives.

    Read from the environment on every call rather than resolved at import, so
    a test or an operator can redirect it after this module is loaded.
    """
    root = os.environ.get(TEXT_CACHE_DIR_ENV)
    base = Path(root) if root else Path.home() / ".cache" / "mixzen-rhythm"
    return base / "text-embeddings"


def _text_cache_key(texts: tuple[str, ...]) -> str:
    """A content hash over the checkpoint and the exact texts, in order.

    Each part is length-prefixed before hashing. Plain concatenation would let
    ("swing", "feel") and ("swing feel",) collide, so an edit that only moved a
    word across a description boundary would silently reuse the wrong vectors —
    the exact failure this key exists to prevent.
    """
    digest = hashlib.sha256()
    for part in (CLAP_CHECKPOINT, *texts):
        encoded = part.encode("utf-8")
        digest.update(f"{len(encoded)}:".encode("ascii"))
        digest.update(encoded)
    return digest.hexdigest()


def _load_text_matrix(key: str, rows: int) -> npt.NDArray[np.float64] | None:
    """The cached matrix, or None if there is nothing trustworthy on disk.

    allow_pickle stays off: a .npy in a shared cache directory would otherwise
    be an arbitrary-code-execution vector. Shape and dtype are checked before
    the array is handed back, because a half-written or clipped file can still
    parse into a plausible-looking array of the wrong width, and that would
    reach the softmax as a silently wrong answer instead of an error.

    The handle is opened here rather than left to np.load(path): np.load hands
    ownership of the file to its .npz reader before constructing it, so a
    corrupt file whose first bytes happen to look like a zip leaks the handle
    and raises ResourceWarning from the garbage collector — under this repo's
    warnings-as-errors that would fail some unrelated call much later. Owning
    the handle closes it on every path.
    """
    path = _text_cache_dir() / f"{key}.npy"
    try:
        with path.open("rb") as handle:
            loaded: Any = np.load(handle, allow_pickle=False)
    except (OSError, ValueError, EOFError, zipfile.BadZipFile):
        # Missing, truncated, or not a .npy at all — all of them mean the same
        # thing here: recompute. Nothing about a cache miss is worth raising.
        # BadZipFile is in the list because np.load routes any file whose first
        # bytes look like a zip through the .npz reader.
        return None

    # An .npz would come back as an NpzFile rather than an array.
    if not isinstance(loaded, np.ndarray):
        return None
    if loaded.dtype != np.float64 or loaded.shape != (rows, CLAP_EMBEDDING_DIM):
        return None
    return cast(npt.NDArray[np.float64], loaded)


def _store_text_matrix(key: str, matrix: npt.NDArray[np.float64]) -> None:
    """Publish the matrix under `key`, atomically.

    The write goes to a process-unique temporary file and is then moved into
    place, so a reader can only ever see the whole file or no file — an
    interrupted write leaves a stray .tmp, never a half-array that loads as
    garbage. Path.replace is os.replace underneath (ruff's PTH105 bans the bare
    call), which is the atomic overwrite on both POSIX and Windows.
    """
    directory = _text_cache_dir()
    # The pid keeps two processes encoding the same taxonomy from writing over
    # each other's partial file; each publishes its own complete one.
    temporary = directory / f"{key}.{os.getpid()}.tmp"
    try:
        directory.mkdir(parents=True, exist_ok=True)
        with temporary.open("wb") as handle:
            # np.save appends .npy to a *path* but not to an open handle, which
            # is why the temporary keeps the name we gave it.
            np.save(handle, matrix)
        temporary.replace(directory / f"{key}.npy")
    except OSError:
        # A read-only or full cache directory must cost speed, never the run —
        # including when clearing up our own temporary is what fails.
        with contextlib.suppress(OSError):
            temporary.unlink(missing_ok=True)


def _encode_texts(texts: tuple[str, ...]) -> npt.NDArray[np.float64]:
    model, processor = load_clap()
    inputs = processor(text=list(texts), return_tensors="pt", padding=True)
    with torch.no_grad():
        features = _as_vector(model.get_text_features(**inputs))

    matrix = features.cpu().numpy().astype(np.float64)
    if matrix.shape[1] != CLAP_EMBEDDING_DIM:
        raise ValueError(
            f"CLAP text features have dimension {matrix.shape[1]}, expected {CLAP_EMBEDDING_DIM}; "
            "audio and text embeddings must share a space for zero-shot matching to mean anything"
        )
    return np.vstack([_l2(row) for row in matrix])


@lru_cache(maxsize=_TEXT_CACHE_ENTRIES)
def _embed_texts_cached(texts: tuple[str, ...]) -> npt.NDArray[np.float64]:
    """Encode `texts`, preferring the in-process memo, then disk, then CLAP.

    The tuple argument is what lru_cache needs: the public signature takes a
    Sequence, which is unhashable when it is the list the caller built.

    The result is returned read-only. Every caller after the first shares this
    one array, so a caller normalising it in place would corrupt the vectors
    for the rest of the process.
    """
    key = _text_cache_key(texts)
    matrix = _load_text_matrix(key, len(texts))
    if matrix is None:
        matrix = _encode_texts(texts)
        _store_text_matrix(key, matrix)
    matrix.setflags(write=False)
    return matrix


def embed_texts(texts: Sequence[str]) -> npt.NDArray[np.float64]:
    if not texts:
        raise ValueError("embed_texts: no texts given")

    return _embed_texts_cached(tuple(texts))
