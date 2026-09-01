"""The rhythm-family classifier: a small MLP over
[CLAP embedding ⊕ hand-crafted rhythm features].

The concatenation is load-bearing. CLAP is timbre- and semantics-biased and
confuses rhythms that share instrumentation; the hand-crafted block encodes
what actually distinguishes one rhythm from another. Task B9 measures all
three ablations rather than taking that on faith.

Training runs on PRECOMPUTED embeddings, so it completes in minutes on CPU
and can be rerun whenever user corrections accumulate.
"""

from __future__ import annotations

from dataclasses import dataclass
from pathlib import Path
from typing import Any

import numpy as np
import numpy.typing as npt

from rhythm.models import CLAP_EMBEDDING_DIM, GROOVE_FINGERPRINT_LENGTH

METER_ORDER: tuple[str, ...] = (
    "2/4", "3/4", "4/4", "5/4", "6/8", "7/8", "9/8", "12/8", "16-beat",
)

# 1 tempo + 9 meter one-hot + 1 swing + 1 syncopation + 192 fingerprint
RHYTHM_FEATURE_DIM = 1 + len(METER_ORDER) + 1 + 1 + GROOVE_FINGERPRINT_LENGTH
FEATURE_DIM = CLAP_EMBEDDING_DIM + RHYTHM_FEATURE_DIM

TEMPO_MIN_BPM = 40.0
TEMPO_MAX_BPM = 300.0
DEFAULT_MIN_CONFIDENCE = 0.45


def build_features(
    *,
    embedding: npt.NDArray[np.float64],
    tempo_bpm: float,
    meter: str,
    swing_ratio: float,
    syncopation_index: float,
    fingerprint: npt.NDArray[np.float64],
    use_embedding: bool = True,
    use_rhythm: bool = True,
) -> npt.NDArray[np.float64]:
    if not use_embedding and not use_rhythm:
        raise ValueError("build_features: at least one feature block must be enabled")
    if meter not in METER_ORDER:
        raise ValueError(f"build_features: unknown meter {meter!r}")
    if fingerprint.shape != (GROOVE_FINGERPRINT_LENGTH,):
        raise ValueError(
            f"build_features: fingerprint must be {GROOVE_FINGERPRINT_LENGTH} long, "
            f"got {fingerprint.shape}"
        )

    blocks: list[npt.NDArray[np.float64]] = []

    if use_embedding:
        if embedding.shape != (CLAP_EMBEDDING_DIM,):
            raise ValueError(
                f"build_features: embedding must be {CLAP_EMBEDDING_DIM} long, "
                f"got {embedding.shape}"
            )
        blocks.append(np.asarray(embedding, dtype=np.float64))

    if use_rhythm:
        scaled_tempo = (float(tempo_bpm) - TEMPO_MIN_BPM) / (TEMPO_MAX_BPM - TEMPO_MIN_BPM)
        meter_one_hot = np.zeros(len(METER_ORDER), dtype=np.float64)
        meter_one_hot[METER_ORDER.index(meter)] = 1.0
        blocks.append(
            np.concatenate(
                [
                    np.array([float(np.clip(scaled_tempo, 0.0, 1.0))]),
                    meter_one_hot,
                    np.array([float(swing_ratio), float(syncopation_index)]),
                    np.asarray(fingerprint, dtype=np.float64),
                ]
            )
        )

    return np.concatenate(blocks)


@dataclass
class RhythmClassifier:
    pipeline: Any  # sklearn Pipeline

    @classmethod
    def fit(
        cls, features: npt.NDArray[np.float64], labels: list[str], max_iter: int = 400
    ) -> RhythmClassifier:
        from sklearn.neural_network import MLPClassifier
        from sklearn.pipeline import Pipeline
        from sklearn.preprocessing import StandardScaler

        pipeline = Pipeline(
            [
                ("scale", StandardScaler()),
                (
                    "mlp",
                    MLPClassifier(
                        hidden_layer_sizes=(256, 128),
                        max_iter=max_iter,
                        random_state=0,  # reproducible training runs
                        early_stopping=False,
                    ),
                ),
            ]
        )
        pipeline.fit(features, labels)
        return cls(pipeline=pipeline)

    def predict(
        self, features: npt.NDArray[np.float64], min_confidence: float = DEFAULT_MIN_CONFIDENCE
    ) -> tuple[str | None, float]:
        """Returns (label, confidence), or (None, confidence) when the model is
        not confident enough — the caller then falls back to zero-shot."""
        probabilities = self.pipeline.predict_proba(features.reshape(1, -1))[0]
        index = int(np.argmax(probabilities))
        confidence = float(probabilities[index])
        if confidence < min_confidence:
            return None, confidence
        return str(self.pipeline.classes_[index]), confidence

    def save(self, path: str | Path) -> None:
        import joblib

        joblib.dump(self.pipeline, path)

    @classmethod
    def load(cls, path: str | Path) -> RhythmClassifier:
        import joblib

        return cls(pipeline=joblib.load(path))
