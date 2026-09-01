"""Precompute embeddings and rhythm features once, so training is cheap.

Layout expected on disk:  root/<taxonomy-slug>/<anything>.wav
"""

from __future__ import annotations

from pathlib import Path

import numpy as np
import numpy.typing as npt

from rhythm.beats import track_beats
from rhythm.classify import build_features
from rhythm.decode import decode
from rhythm.embed import embed_audio
from rhythm.groove import analyze_groove
from rhythm.meter import detect_meter
from rhythm.models import ANALYSIS_SAMPLE_RATE
from rhythm.tempo import estimate_tempo

AUDIO_SUFFIXES = {".wav", ".flac", ".mp3", ".ogg", ".m4a"}


def build_dataset(root: Path, out: Path) -> int:
    embeddings: list[npt.NDArray[np.float64]] = []
    tempos: list[float] = []
    meters: list[str] = []
    swings: list[float] = []
    syncopations: list[float] = []
    fingerprints: list[npt.NDArray[np.float64]] = []
    labels: list[str] = []

    for path in sorted(root.rglob("*")):
        if path.suffix.lower() not in AUDIO_SUFFIXES or not path.is_file():
            continue
        audio, sr = decode(path, ANALYSIS_SAMPLE_RATE)
        grid = track_beats(audio, sr)
        groove = analyze_groove(audio, sr, grid)

        embeddings.append(embed_audio(audio, sr))
        tempos.append(estimate_tempo(grid).bpm)
        meters.append(detect_meter(grid))
        swings.append(groove.swing_ratio)
        syncopations.append(groove.syncopation_index)
        fingerprints.append(groove.fingerprint)
        labels.append(path.parent.name)

    out.parent.mkdir(parents=True, exist_ok=True)
    np.savez_compressed(
        out,
        embeddings=np.vstack(embeddings),
        tempos=np.array(tempos),
        meters=np.array(meters),
        swings=np.array(swings),
        syncopations=np.array(syncopations),
        fingerprints=np.vstack(fingerprints),
        labels=np.array(labels),
    )
    return len(labels)


def load_dataset(
    path: Path, *, use_embedding: bool = True, use_rhythm: bool = True
) -> tuple[npt.NDArray[np.float64], list[str]]:
    data = np.load(path, allow_pickle=False)
    rows = [
        build_features(
            embedding=data["embeddings"][i],
            tempo_bpm=float(data["tempos"][i]),
            meter=str(data["meters"][i]),
            swing_ratio=float(data["swings"][i]),
            syncopation_index=float(data["syncopations"][i]),
            fingerprint=data["fingerprints"][i],
            use_embedding=use_embedding,
            use_rhythm=use_rhythm,
        )
        for i in range(len(data["labels"]))
    ]
    return np.vstack(rows), [str(label) for label in data["labels"]]
