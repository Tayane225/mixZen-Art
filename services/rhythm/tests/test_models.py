"""Wire-model validation that only makes sense to test at the Pydantic layer,
not through analyze()'s full audio pipeline.
"""

from __future__ import annotations

import math

import pytest
from pydantic import ValidationError

from rhythm.models import CLAP_EMBEDDING_DIM, GROOVE_FINGERPRINT_LENGTH, RhythmProfile


def _valid_kwargs() -> dict:
    return {
        "analyzer_version": "rhythm@1.0.0",
        "tempo_bpm": 120.0,
        "tempo_confidence": 0.9,
        "meter": "4/4",
        "downbeat_offset_ms": 0.0,
        "swing_ratio": 0.5,
        "syncopation_index": 0.3,
        "groove_fingerprint": [0.1] * GROOVE_FINGERPRINT_LENGTH,
        "embedding": [0.01] * CLAP_EMBEDDING_DIM,
        "label": "amapiano",
        "label_confidence": 0.8,
        "label_source": "classifier",
    }


def test_a_valid_profile_round_trips() -> None:
    RhythmProfile(**_valid_kwargs())


def test_nan_in_the_embedding_fails_validation() -> None:
    """Zod's z.number() is finite-only, so a NaN that slipped past Pydantic here
    would serialise as bare `NaN` (invalid JSON) and be rejected the moment the
    TypeScript mirror tried to parse it on the wire.
    """
    kwargs = _valid_kwargs()
    kwargs["embedding"] = [math.nan] + kwargs["embedding"][1:]
    with pytest.raises(ValidationError, match="finite"):
        RhythmProfile(**kwargs)


def test_infinity_in_the_groove_fingerprint_fails_validation() -> None:
    kwargs = _valid_kwargs()
    kwargs["groove_fingerprint"] = [math.inf] + kwargs["groove_fingerprint"][1:]
    with pytest.raises(ValidationError, match="finite"):
        RhythmProfile(**kwargs)


def test_infinite_tempo_fails_validation() -> None:
    kwargs = _valid_kwargs()
    kwargs["tempo_bpm"] = math.inf
    with pytest.raises(ValidationError, match="finite"):
        RhythmProfile(**kwargs)


def test_nan_downbeat_offset_fails_validation() -> None:
    kwargs = _valid_kwargs()
    kwargs["downbeat_offset_ms"] = math.nan
    with pytest.raises(ValidationError, match="finite"):
        RhythmProfile(**kwargs)
