"""CLAP embeddings, made deterministic.

Three upstream traps are handled here, all of them silent failures:

1. ClapProcessor defaults to truncation="rand_trunc" and RANDOMLY CROPS any
   clip longer than the 10 s window, so the same file embeds differently on
   every call. We slice into fixed windows ourselves and mean-pool, so no
   single call ever exceeds the window.
2. The processor kwarg is `audio=`, not the `audios=` still shown on the
   model card. The wrong name is accepted and yields no audio features.
3. get_audio_features() returns an output object, not a bare tensor, in
   current transformers. Read .pooler_output when present.

Checkpoint: laion/larger_clap_music (Apache-2.0, music-trained). The
music-native alternatives — MERT, MuQ, AudioMAE — are all CC-BY-NC and
cannot ship in this product.
"""

from __future__ import annotations

from collections.abc import Sequence
from functools import lru_cache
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


@lru_cache(maxsize=1)
def load_clap() -> tuple[ClapModel, ClapProcessor]:
    from transformers import ClapModel, ClapProcessor

    model = ClapModel.from_pretrained(CLAP_CHECKPOINT)
    model.eval()
    return model, ClapProcessor.from_pretrained(CLAP_CHECKPOINT)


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

    inputs = processor(
        audio=windows,  # NOT audios= — see the module docstring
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


def embed_texts(texts: Sequence[str]) -> npt.NDArray[np.float64]:
    if not texts:
        raise ValueError("embed_texts: no texts given")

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
