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


def _fixed_windows(audio: npt.NDArray[np.float32]) -> list[npt.NDArray[np.float32]]:
    """Deterministic, non-overlapping 10 s windows; the tail is zero-padded."""
    if audio.size <= _WINDOW_SAMPLES:
        padded = np.zeros(_WINDOW_SAMPLES, dtype=np.float32)
        padded[: audio.size] = audio
        return [padded]

    windows: list[npt.NDArray[np.float32]] = []
    for start in range(0, audio.size, _WINDOW_SAMPLES):
        chunk = audio[start : start + _WINDOW_SAMPLES]
        if chunk.size < _WINDOW_SAMPLES:
            if chunk.size < _WINDOW_SAMPLES // 4:
                break  # a sliver of tail adds noise, not signal
            padded = np.zeros(_WINDOW_SAMPLES, dtype=np.float32)
            padded[: chunk.size] = chunk
            chunk = padded
        windows.append(chunk.astype(np.float32, copy=False))
    return windows


def embed_audio(audio: npt.NDArray[np.float32], sr: int) -> npt.NDArray[np.float64]:
    if audio.size == 0:
        raise ValueError("embed_audio: audio is empty")

    if sr != CLAP_SAMPLE_RATE:
        audio = librosa.resample(
            audio.astype(np.float32, copy=False), orig_sr=sr, target_sr=CLAP_SAMPLE_RATE
        )

    model, processor = load_clap()
    windows = _fixed_windows(audio.astype(np.float32, copy=False))

    inputs = processor(
        audio=windows,  # NOT audios= — see the module docstring
        sampling_rate=CLAP_SAMPLE_RATE,
        return_tensors="pt",
    )
    with torch.no_grad():
        features = _as_vector(model.get_audio_features(**inputs))

    pooled = features.mean(dim=0).cpu().numpy().astype(np.float64)
    assert pooled.shape == (CLAP_EMBEDDING_DIM,), f"unexpected CLAP dim {pooled.shape}"
    return _l2(pooled)


def embed_texts(texts: Sequence[str]) -> npt.NDArray[np.float64]:
    if not texts:
        raise ValueError("embed_texts: no texts given")

    model, processor = load_clap()
    inputs = processor(text=list(texts), return_tensors="pt", padding=True)
    with torch.no_grad():
        features = _as_vector(model.get_text_features(**inputs))

    matrix = features.cpu().numpy().astype(np.float64)
    return np.vstack([_l2(row) for row in matrix])
