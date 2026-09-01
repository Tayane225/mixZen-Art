"""Open-vocabulary fallback for rhythms outside the trained taxonomy.

Honest about its limits: CLAP is timbre-biased, so a zero-shot naming is a
best-effort suggestion carrying a confidence score, never an assertion. The
API surfaces the low confidence and every user correction becomes a training
label.
"""

from __future__ import annotations

from collections.abc import Sequence

import numpy as np
import numpy.typing as npt

from rhythm.embed import embed_texts

ZERO_SHOT_MIN_CONFIDENCE = 0.15


def zero_shot_label(
    embedding: npt.NDArray[np.float64],
    taxonomy: Sequence[dict[str, str]],
    *,
    min_confidence: float = ZERO_SHOT_MIN_CONFIDENCE,
) -> tuple[str | None, float]:
    if not taxonomy:
        return None, 0.0

    # The taxonomy `description` doubles as the text prompt — one source of
    # truth for both the UI and the zero-shot encoder.
    text_vectors = embed_texts([entry["description"] for entry in taxonomy])
    similarities = text_vectors @ embedding  # both sides are L2-normalised

    # Softmax over cosine similarities gives a comparable confidence.
    scaled = similarities * 20.0
    weights = np.exp(scaled - scaled.max())
    probabilities = weights / weights.sum()

    index = int(np.argmax(probabilities))
    confidence = float(probabilities[index])
    if confidence < min_confidence:
        return None, confidence
    return str(taxonomy[index]["slug"]), confidence
