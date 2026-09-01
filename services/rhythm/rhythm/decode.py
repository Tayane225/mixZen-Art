"""Audio decoding to mono float32 at a target sample rate."""

from __future__ import annotations

import io
from pathlib import Path

import librosa
import numpy as np
import numpy.typing as npt

MAX_UPLOAD_DURATION_SEC = 600  # 10 minutes; the spec rejects anything longer.


class UnsupportedAudioError(ValueError):
    """Raised for a codec we cannot decode, or audio outside the length bounds."""


def decode(source: bytes | str | Path, target_sr: int) -> tuple[npt.NDArray[np.float32], int]:
    handle = io.BytesIO(source) if isinstance(source, bytes) else source
    try:
        audio, sr = librosa.load(handle, sr=target_sr, mono=True)
    except Exception as exc:  # librosa surfaces backend errors untyped
        raise UnsupportedAudioError(f"could not decode audio: {exc}") from exc

    if audio.size == 0:
        raise UnsupportedAudioError("decoded audio is empty")
    if audio.size / sr > MAX_UPLOAD_DURATION_SEC:
        raise UnsupportedAudioError(
            f"audio is {audio.size / sr:.0f}s, longer than the {MAX_UPLOAD_DURATION_SEC}s limit"
        )
    return audio.astype(np.float32, copy=False), int(sr)
