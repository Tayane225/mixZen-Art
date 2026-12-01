"""Decoding: invalid, corrupted, silent, short, long, and unusual-rate input."""

from __future__ import annotations

import io
import subprocess
from pathlib import Path

import numpy as np
import pytest
import soundfile as sf

from rhythm import decode as decode_module
from rhythm.beats import NoBeatDetectedError, track_beats
from rhythm.decode import (
    AudioTooLongError,
    AudioTooShortError,
    UnsupportedAudioError,
    decode,
    ffmpeg_path,
)
from rhythm.models import ANALYSIS_SAMPLE_RATE
from tests.fixtures import make_click_track


def _wav(audio: np.ndarray, sr: int, subtype: str = "PCM_16") -> bytes:
    buffer = io.BytesIO()
    sf.write(buffer, audio, sr, format="WAV", subtype=subtype)
    return buffer.getvalue()


def test_bytes_that_are_not_audio_are_refused() -> None:
    with pytest.raises(UnsupportedAudioError):
        decode(b"definitely not an audio file " * 50, ANALYSIS_SAMPLE_RATE)


def test_a_truncated_wav_is_refused_or_decoded_never_crashes() -> None:
    audio, _ = make_click_track(bpm=120, pulses_per_bar=4, bars=8)
    corrupted = _wav(audio, 44_100)[:200]
    try:
        decoded, _ = decode(corrupted, ANALYSIS_SAMPLE_RATE)
    except UnsupportedAudioError:
        return
    # Some decoders salvage a header-plus-fragment; then it must still be sane.
    assert np.all(np.isfinite(decoded))


def test_a_clip_shorter_than_four_seconds_says_it_is_too_short() -> None:
    audio, _ = make_click_track(bpm=120, pulses_per_bar=4, bars=1)
    with pytest.raises(AudioTooShortError, match="shorter than"):
        decode(_wav(audio[:44_100], 44_100), ANALYSIS_SAMPLE_RATE)


def test_a_clip_longer_than_the_limit_is_refused_as_too_long(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    monkeypatch.setattr(decode_module, "MAX_UPLOAD_DURATION_SEC", 5)
    audio, _ = make_click_track(bpm=120, pulses_per_bar=4, bars=6)
    with pytest.raises(AudioTooLongError, match="longer than"):
        decode(_wav(audio, 44_100), ANALYSIS_SAMPLE_RATE)


def test_non_finite_samples_are_refused() -> None:
    audio = np.zeros(44_100 * 6, dtype=np.float32)
    audio[1000] = np.nan
    with pytest.raises(UnsupportedAudioError, match="non-finite"):
        decode(_wav(audio, 44_100, subtype="FLOAT"), ANALYSIS_SAMPLE_RATE)


def test_silence_decodes_and_is_then_refused_by_the_beat_tracker() -> None:
    silent = np.zeros(44_100 * 8, dtype=np.float32)
    decoded, sr = decode(_wav(silent, 44_100), ANALYSIS_SAMPLE_RATE)
    with pytest.raises(NoBeatDetectedError, match="silent"):
        track_beats(decoded, sr)


@pytest.mark.parametrize("rate", [8_000, 11_025, 22_050, 48_000, 96_000])
def test_unusual_sample_rates_are_resampled_to_the_analysis_rate(rate: int) -> None:
    seconds = 6
    t = np.arange(rate * seconds) / rate
    tone = (0.3 * np.sin(2 * np.pi * 440.0 * t)).astype(np.float32)
    decoded, sr = decode(_wav(tone, rate), ANALYSIS_SAMPLE_RATE)
    assert sr == ANALYSIS_SAMPLE_RATE
    assert decoded.size / sr == pytest.approx(seconds, abs=0.05)


def test_stereo_is_downmixed_to_mono() -> None:
    left = np.zeros(44_100 * 6, dtype=np.float32)
    right = np.full(44_100 * 6, 0.5, dtype=np.float32)
    decoded, _ = decode(_wav(np.stack([left, right], axis=1), 44_100), ANALYSIS_SAMPLE_RATE)
    assert decoded.ndim == 1
    assert float(np.mean(decoded)) == pytest.approx(0.25, abs=0.01)


@pytest.mark.skipif(ffmpeg_path() is None, reason="ffmpeg is not installed")
def test_a_format_libsndfile_cannot_read_from_memory_is_decoded_by_ffmpeg(tmp_path: Path) -> None:
    """The regression behind the corpus clip that failed with "Format not
    recognised": AAC in an MP4 container arrives as bytes, libsndfile refuses
    it, and the ffmpeg fallback reads it."""
    audio, _ = make_click_track(bpm=120, pulses_per_bar=4, bars=6)
    wav = tmp_path / "clip.wav"
    m4a = tmp_path / "clip.m4a"
    sf.write(wav, audio, 44_100)
    exe = ffmpeg_path()
    assert exe is not None
    subprocess.run(
        [exe, "-hide_banner", "-loglevel", "error", "-y", "-i", str(wav), "-c:a", "aac", str(m4a)],
        check=True,
        capture_output=True,
    )

    with pytest.raises(sf.LibsndfileError):
        sf.read(io.BytesIO(m4a.read_bytes()))

    decoded, sr = decode(m4a.read_bytes(), ANALYSIS_SAMPLE_RATE)
    assert sr == ANALYSIS_SAMPLE_RATE
    assert decoded.size / sr == pytest.approx(audio.size / 44_100, abs=0.15)


def test_without_ffmpeg_an_unreadable_buffer_reports_the_original_error(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    monkeypatch.setattr(decode_module, "ffmpeg_path", lambda: None)
    with pytest.raises(UnsupportedAudioError, match="could not decode"):
        decode(b"\x00\x01garbage" * 100, ANALYSIS_SAMPLE_RATE)
