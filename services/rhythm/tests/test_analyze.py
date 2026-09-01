import io

import numpy as np
import pytest
import soundfile as sf

from rhythm.analyze import analyze
from rhythm.models import CLAP_EMBEDDING_DIM, GROOVE_FINGERPRINT_LENGTH, RhythmProfile
from rhythm.version import ANALYZER_VERSION
from tests.fixtures import make_click_track

SR = 44100

TAXONOMY = [
    {
        "slug": "amapiano",
        "description": (
            "South African house with a deep resonant log-drum bassline and airy piano chords."
        ),
    },
    {
        "slug": "reggae-one-drop",
        "description": (
            "Jamaican groove with an empty first beat and offbeat skank guitar over deep bass."
        ),
    },
]


@pytest.fixture(scope="module")
def wav_bytes() -> bytes:
    audio, _ = make_click_track(bpm=120, pulses_per_bar=4, bars=16, sr=SR)
    buffer = io.BytesIO()
    sf.write(buffer, audio, SR, format="WAV")
    return buffer.getvalue()


def test_returns_a_schema_valid_profile(wav_bytes) -> None:
    profile = analyze(wav_bytes, TAXONOMY)
    assert isinstance(profile, RhythmProfile), (
        f"analyze() must return a RhythmProfile, got {type(profile)!r}"
    )
    RhythmProfile.model_validate(profile.model_dump(by_alias=True))


def test_stamps_the_analyzer_version(wav_bytes) -> None:
    profile = analyze(wav_bytes, TAXONOMY)
    assert profile.analyzer_version == ANALYZER_VERSION, (
        f"expected analyzer_version {ANALYZER_VERSION!r}, got {profile.analyzer_version!r}; "
        "every profile must be attributable to the model version that produced it"
    )


def test_recovers_tempo_and_meter(wav_bytes) -> None:
    profile = analyze(wav_bytes, TAXONOMY)
    assert abs(profile.tempo_bpm - 120.0) <= 2.0, (
        f"expected ~120 bpm for the 120 bpm click track, got {profile.tempo_bpm}"
    )
    assert profile.meter == "4/4", (
        f"expected 4/4 for a 4-pulse-per-bar click track, got {profile.meter!r}"
    )


def test_vector_widths_match_the_contract(wav_bytes) -> None:
    profile = analyze(wav_bytes, TAXONOMY)
    assert len(profile.groove_fingerprint) == GROOVE_FINGERPRINT_LENGTH, (
        f"groove_fingerprint must be {GROOVE_FINGERPRINT_LENGTH} long to match the wire contract, "
        f"got {len(profile.groove_fingerprint)}"
    )
    assert len(profile.embedding) == CLAP_EMBEDDING_DIM, (
        f"embedding must be {CLAP_EMBEDDING_DIM} long to match the wire contract, "
        f"got {len(profile.embedding)}"
    )


def test_falls_back_to_zero_shot_when_no_classifier_is_supplied(wav_bytes) -> None:
    profile = analyze(wav_bytes, TAXONOMY)
    assert profile.label_source == "zero_shot", (
        f"with no classifier supplied, labelSource must be 'zero_shot', "
        f"got {profile.label_source!r}"
    )
    assert profile.label is None, (
        "the zero-shot threshold scales with taxonomy size (chance_multiple / N), "
        "so a naming from this 2-entry fixture would score at best ~0.5 confidence "
        "and cannot clear the >0.5 bar that guards against a coin flip; "
        f"got label {profile.label!r}"
    )


def test_serialises_to_camel_case(wav_bytes) -> None:
    payload = analyze(wav_bytes, TAXONOMY).model_dump(by_alias=True)
    for key in ("analyzerVersion", "tempoBpm", "grooveFingerprint", "labelSource", "swingRatio"):
        assert key in payload, f"camelCase key {key!r} missing from wire payload {sorted(payload)}"
    assert "analyzer_version" not in payload, (
        "snake_case key 'analyzer_version' leaked onto the wire; there must be no "
        "snake_case translation layer"
    )


def test_confidence_values_are_bounded(wav_bytes) -> None:
    profile = analyze(wav_bytes, TAXONOMY)
    assert 0.0 <= profile.tempo_confidence <= 1.0, (
        f"tempo_confidence must be a probability, got {profile.tempo_confidence}"
    )
    assert 0.0 <= profile.label_confidence <= 1.0, (
        f"label_confidence must be a probability, got {profile.label_confidence}"
    )


def test_rejects_silent_audio() -> None:
    from rhythm.beats import NoBeatDetectedError

    buffer = io.BytesIO()
    sf.write(buffer, np.zeros(SR * 10, dtype=np.float32), SR, format="WAV")
    with pytest.raises(NoBeatDetectedError):
        analyze(buffer.getvalue(), TAXONOMY)
