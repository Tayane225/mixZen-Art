"""Audio decoding to mono float32 at a target sample rate.

Two decoders, tried in order.

libsndfile (through librosa and soundfile) reads WAV, FLAC, OGG and most MP3
straight from memory, and is fast. It does not read every container - AAC/M4A,
some MP3 variants with unusual headers - and when it is handed a BYTE BUFFER
librosa has no second decoder to fall back to: its audioread path needs a file
name. Every upload reaches this module as bytes, so before this fallback existed
a file libsndfile refused was refused outright, even on a machine with ffmpeg
installed. That is how one corpus clip came back "Format not recognised" while
ffmpeg could play it.

So a buffer libsndfile refuses is written to a temporary file and decoded by
ffmpeg, which downmixes and resamples in the same pass. ffmpeg is optional: on a
machine without it the original libsndfile error is what the caller sees.
"""

from __future__ import annotations

import io
import os
import shutil
import subprocess
import tempfile
from pathlib import Path

import librosa
import numpy as np
import numpy.typing as npt

from rhythm.errors import (
    MAX_UPLOAD_DURATION_SEC,
    MIN_ANALYSIS_DURATION_SEC,
    AudioTooLongError,
    AudioTooShortError,
    UnsupportedAudioError,
)

__all__ = [
    "MAX_UPLOAD_DURATION_SEC",
    "MIN_ANALYSIS_DURATION_SEC",
    "AudioTooLongError",
    "AudioTooShortError",
    "UnsupportedAudioError",
    "decode",
    "ffmpeg_path",
]

FFMPEG_ENV = "RHYTHM_FFMPEG"
_WINDOWS_FFMPEG = Path(r"C:\ffmpeg\bin\ffmpeg.exe")
FFMPEG_TIMEOUT_SEC = 120


def ffmpeg_path() -> str | None:
    """Where ffmpeg is, or None when this machine has none.

    RHYTHM_FFMPEG wins, then PATH, then the fixed Windows location the video
    renderer documents, so one install serves both services.
    """
    override = os.environ.get(FFMPEG_ENV)
    if override:
        return override if Path(override).is_file() else None
    found = shutil.which("ffmpeg")
    if found:
        return found
    return str(_WINDOWS_FFMPEG) if _WINDOWS_FFMPEG.is_file() else None


def _decode_with_ffmpeg(data: bytes, target_sr: int) -> npt.NDArray[np.float32]:
    """Decode `data` with ffmpeg to mono float32 at `target_sr`.

    `-t` caps the decode one second past the length limit, so a three-hour file
    costs a bounded amount of memory and still reads as "too long" afterwards
    rather than being decoded whole first.
    """
    exe = ffmpeg_path()
    if exe is None:
        raise UnsupportedAudioError("could not decode audio, and ffmpeg is not installed")

    with tempfile.TemporaryDirectory(prefix="rhythm-decode-") as scratch:
        source = Path(scratch) / "upload.bin"
        source.write_bytes(data)
        try:
            completed = subprocess.run(
                [
                    exe,
                    "-hide_banner",
                    "-loglevel",
                    "error",
                    "-nostdin",
                    "-i",
                    str(source),
                    "-t",
                    str(MAX_UPLOAD_DURATION_SEC + 1),
                    "-vn",
                    "-ac",
                    "1",
                    "-ar",
                    str(target_sr),
                    "-f",
                    "f32le",
                    "pipe:1",
                ],
                capture_output=True,
                timeout=FFMPEG_TIMEOUT_SEC,
                check=False,
                # No console window flashing over a presentation on Windows.
                creationflags=getattr(subprocess, "CREATE_NO_WINDOW", 0),
            )
        except (OSError, subprocess.TimeoutExpired) as exc:
            raise UnsupportedAudioError(f"could not decode audio: ffmpeg failed: {exc}") from exc

    if completed.returncode != 0 or not completed.stdout:
        detail = completed.stderr.decode("utf-8", "replace").strip().splitlines()
        reason = detail[-1] if detail else f"exit code {completed.returncode}"
        raise UnsupportedAudioError(f"could not decode audio: {reason}")

    usable = len(completed.stdout) - len(completed.stdout) % 4
    return np.frombuffer(completed.stdout[:usable], dtype="<f4").astype(np.float32)


def decode(source: bytes | str | Path, target_sr: int) -> tuple[npt.NDArray[np.float32], int]:
    try:
        handle = io.BytesIO(source) if isinstance(source, bytes) else source
        audio, sr = librosa.load(handle, sr=target_sr, mono=True)
    except Exception as first:  # noqa: BLE001 - librosa surfaces backend errors untyped; re-raised below
        if isinstance(source, bytes):
            data = source
        else:
            try:
                data = Path(source).read_bytes()
            except OSError as exc:
                raise UnsupportedAudioError(f"could not decode audio: {exc}") from exc
        try:
            audio = _decode_with_ffmpeg(data, target_sr)
        except UnsupportedAudioError as fallback:
            raise UnsupportedAudioError(f"could not decode audio: {first}") from fallback
        sr = target_sr

    if audio.size == 0:
        raise UnsupportedAudioError("decoded audio is empty")
    if not np.all(np.isfinite(audio)):
        # A corrupted stream can decode to NaN or inf samples. Every later stage
        # would turn them into NaN features, and the profile would fail its own
        # finite-number validation at the very end - after twenty seconds.
        raise UnsupportedAudioError("decoded audio contains non-finite samples")
    duration = audio.size / sr
    if duration > MAX_UPLOAD_DURATION_SEC:
        raise AudioTooLongError(
            f"audio is {duration:.0f}s, longer than the {MAX_UPLOAD_DURATION_SEC}s limit"
        )
    if duration < MIN_ANALYSIS_DURATION_SEC:
        raise AudioTooShortError(
            f"audio is {duration:.1f}s, shorter than the {MIN_ANALYSIS_DURATION_SEC:.0f}s "
            "needed to measure a rhythm"
        )
    return audio.astype(np.float32, copy=False), int(sr)
