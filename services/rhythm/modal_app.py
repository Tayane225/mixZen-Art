"""Modal deployment for the rhythm analysis service.

This image must NEVER be merged with services/compose: beat_this needs
torch 2.6 and ACE-Step 1.5 pins torch 2.10.0+cu128 from a custom index.
The pins are mutually exclusive; two images is the design.

BAKE_COMMANDS and ANALYZE_PROFILE_TIMEOUT_SECONDS are module-level constants
rather than inline literals so tests/test_modal_app.py can inspect exactly
what gets sent to Modal, without needing a Modal account or network access.
See that test module's docstring for why: modal==1.5.5's `Function.spec` is
deprecated with no `timeout` field, and `Image.dockerfile_commands()` is a
write-only builder call with no local way to read back an already-built
image's commands.
"""

from __future__ import annotations

from typing import Any

import modal

APP_NAME = "mixzen-rhythm"
WEIGHTS_VOLUME = "mixzen-rhythm-weights"
ANALYZE_PROFILE_TIMEOUT_SECONDS = 900

# Bake the weights into the image so a cold start does not fetch them.
BAKE_COMMANDS: tuple[str, ...] = (
    'python -c "from beat_this.inference import load_checkpoint; load_checkpoint(\'final0\')"',
    'python -c "from transformers import ClapModel, ClapProcessor; '
    "ClapModel.from_pretrained('laion/larger_clap_music'); "
    "ClapProcessor.from_pretrained('laion/larger_clap_music')\"",
)

image = (
    modal.Image.debian_slim(python_version="3.12")
    .apt_install("ffmpeg")
    .pip_install(
        "torch==2.6.0",
        "torchaudio==2.6.0",
        index_url="https://download.pytorch.org/whl/cpu",
    )
    .pip_install(
        "beat-this==1.1.0",
        "numpy==2.1.3",
        "soxr==1.1.0",
        "rotary-embedding-torch==0.9.1",
        "einops==0.8.1",
        "librosa==0.11.0",
        "soundfile==0.13.1",
        "transformers==4.57.1",
        "scikit-learn==1.7.2",
        "pydantic==2.12.3",
        "joblib==1.5.2",
    )
    .run_commands(*BAKE_COMMANDS)
    .add_local_python_source("rhythm")
)

app = modal.App(APP_NAME, image=image)
weights = modal.Volume.from_name(WEIGHTS_VOLUME, create_if_missing=True)


@app.function(
    timeout=ANALYZE_PROFILE_TIMEOUT_SECONDS,
    max_containers=8,
    scaledown_window=120,
    volumes={"/weights": weights},
)
def analyze_profile(audio_bytes: bytes, taxonomy: list[dict[str, str]]) -> dict[str, Any]:
    """Analyse one upload. CPU only — no GPU is requested, because beat
    tracking and a 512-d embedding do not need one and every upload would
    otherwise pay GPU rates."""
    from pathlib import Path

    from rhythm.analyze import analyze
    from rhythm.classify import RhythmClassifier

    head_path = Path("/weights/head.joblib")
    classifier = RhythmClassifier.load(head_path) if head_path.exists() else None

    profile = analyze(audio_bytes, taxonomy, classifier=classifier)
    return profile.model_dump(by_alias=True)


@app.function(timeout=ANALYZE_PROFILE_TIMEOUT_SECONDS)
def smoke() -> dict[str, Any]:
    """Run once in the real container before trusting this service.

    beat_this has NO upstream test CI — no Python-version matrix, no NumPy 2
    job — so the burden of proving the stack works on 3.12 with NumPy 2 is
    entirely ours.
    """
    import io

    import numpy as np
    import soundfile as sf

    from rhythm.beats import track_beats
    from rhythm.decode import decode
    from rhythm.models import ANALYSIS_SAMPLE_RATE

    sr = ANALYSIS_SAMPLE_RATE
    seconds = 30
    t = np.arange(sr * seconds) / sr
    click = np.zeros_like(t, dtype=np.float32)
    for beat in range(seconds * 2):  # 120 bpm
        start = int(beat * 0.5 * sr)
        click[start : start + 400] += np.float32(0.8)

    buffer = io.BytesIO()
    sf.write(buffer, click, sr, format="WAV")
    audio, rate = decode(buffer.getvalue(), ANALYSIS_SAMPLE_RATE)
    grid = track_beats(audio, rate)

    beats = {round(float(b), 6) for b in grid.beats}
    downbeats = {round(float(d), 6) for d in grid.downbeats}

    return {
        "numpy": np.__version__,
        "beats": len(beats),
        "downbeats": len(downbeats),
        "downbeatsSubsetOfBeats": downbeats.issubset(beats),
    }
