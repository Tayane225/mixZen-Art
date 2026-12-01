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

# Multiple of chance (1/N) a naming must clear. An ABSOLUTE floor cannot work:
# these are softmax probabilities over the taxonomy, so chance level is 1/N and
# moves as the taxonomy grows. At today's 20 families this reproduces the
# previous 0.15 exactly; at 60 families a fixed 0.15 would be nine times chance
# and would silently stop naming rhythms the model does recognise.
ZERO_SHOT_CHANCE_MULTIPLE = 3.0
ZERO_SHOT_MAX_THRESHOLD = 0.9
ZERO_SHOT_TEMPERATURE = 20.0


def _threshold_for(
    taxonomy_size: int, *, chance_multiple: float = ZERO_SHOT_CHANCE_MULTIPLE
) -> float:
    """The per-class confidence bar, scaled to how many candidates are in play.

    A tiny taxonomy (e.g. 2 entries) makes even a coin flip score 0.5, so the
    bar is capped at ZERO_SHOT_MAX_THRESHOLD rather than exceeding it and
    becoming unreachable.
    """
    return min(chance_multiple / taxonomy_size, ZERO_SHOT_MAX_THRESHOLD)


def zero_shot_threshold(taxonomy_size: int) -> float:
    """The floor a zero-shot naming must clear, for a taxonomy of this size."""
    return _threshold_for(taxonomy_size)


def zero_shot_scores(
    embedding: npt.NDArray[np.float64], taxonomy: Sequence[dict[str, str]]
) -> npt.NDArray[np.float64]:
    """Softmax over the audio's cosine similarity to every family description.

    Returned in taxonomy order. These are similarity scores pushed through a
    fixed-temperature softmax, NOT calibrated probabilities, and every caller
    that shows them says so.
    """
    if not taxonomy:
        raise ValueError("zero_shot_scores: empty taxonomy")
    # The taxonomy `description` doubles as the text prompt — one source of
    # truth for both the UI and the zero-shot encoder.
    text_vectors = embed_texts([entry["description"] for entry in taxonomy])
    similarities = text_vectors @ embedding  # both sides are L2-normalised
    scaled = similarities * ZERO_SHOT_TEMPERATURE
    weights = np.exp(scaled - scaled.max())
    return np.asarray(weights / weights.sum(), dtype=np.float64)


def zero_shot_label(
    embedding: npt.NDArray[np.float64],
    taxonomy: Sequence[dict[str, str]],
    *,
    chance_multiple: float = ZERO_SHOT_CHANCE_MULTIPLE,
) -> tuple[str | None, float]:
    if not taxonomy:
        return None, 0.0

    probabilities = zero_shot_scores(embedding, taxonomy)
    index = int(np.argmax(probabilities))
    confidence = float(probabilities[index])
    threshold = _threshold_for(len(taxonomy), chance_multiple=chance_multiple)
    if confidence < threshold:
        return None, confidence
    return str(taxonomy[index]["slug"]), confidence
