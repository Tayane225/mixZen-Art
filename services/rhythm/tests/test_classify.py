import numpy as np
import pytest

from rhythm.classify import (
    FEATURE_DIM,
    METER_ORDER,
    RHYTHM_FEATURE_DIM,
    RhythmClassifier,
    build_features,
)
from rhythm.models import CLAP_EMBEDDING_DIM, GROOVE_FINGERPRINT_LENGTH


def _parts(meter: str = "4/4", tempo: float = 120.0) -> dict:
    return {
        "embedding": np.full(CLAP_EMBEDDING_DIM, 0.01),
        "tempo_bpm": tempo,
        "meter": meter,
        "swing_ratio": 0.5,
        "syncopation_index": 0.3,
        "fingerprint": np.full(GROOVE_FINGERPRINT_LENGTH, 0.5),
    }


def test_full_feature_vector_has_the_contracted_width() -> None:
    assert build_features(**_parts()).shape == (FEATURE_DIM,)
    assert FEATURE_DIM == CLAP_EMBEDDING_DIM + RHYTHM_FEATURE_DIM


def test_embedding_only_ablation_drops_the_rhythm_block() -> None:
    features = build_features(**_parts(), use_rhythm=False)
    assert features.shape == (CLAP_EMBEDDING_DIM,)


def test_rhythm_only_ablation_drops_the_embedding() -> None:
    features = build_features(**_parts(), use_embedding=False)
    assert features.shape == (RHYTHM_FEATURE_DIM,)


def test_at_least_one_feature_block_is_required() -> None:
    with pytest.raises(ValueError, match="at least one"):
        build_features(**_parts(), use_embedding=False, use_rhythm=False)


def test_meter_is_one_hot_encoded_in_a_fixed_order() -> None:
    assert len(METER_ORDER) == 9
    a = build_features(**_parts(meter="4/4"), use_embedding=False)
    b = build_features(**_parts(meter="7/8"), use_embedding=False)
    assert not np.array_equal(a, b)
    # exactly one meter position set in each
    assert a[1:10].sum() == pytest.approx(1.0)
    assert b[1:10].sum() == pytest.approx(1.0)


def test_tempo_is_scaled_into_a_comparable_range() -> None:
    slow = build_features(**_parts(tempo=60.0), use_embedding=False)
    fast = build_features(**_parts(tempo=180.0), use_embedding=False)
    assert 0.0 <= slow[0] <= 1.0 and 0.0 <= fast[0] <= 1.0
    assert fast[0] > slow[0]


def test_rejects_a_wrong_length_fingerprint() -> None:
    parts = _parts()
    parts["fingerprint"] = np.zeros(10)
    with pytest.raises(ValueError, match="fingerprint"):
        build_features(**parts)


def test_rejects_an_unknown_meter() -> None:
    with pytest.raises(ValueError, match="meter"):
        build_features(**_parts(meter="11/16"))


def test_classifier_round_trips_through_disk(tmp_path) -> None:
    rng = np.random.default_rng(0)
    x = rng.normal(size=(60, FEATURE_DIM))
    y = ["amapiano"] * 30 + ["samba"] * 30

    model = RhythmClassifier.fit(x, y, max_iter=60)
    path = tmp_path / "head.joblib"
    model.save(path)

    label, confidence = RhythmClassifier.load(path).predict(x[0])
    assert label in {"amapiano", "samba"}
    assert 0.0 <= confidence <= 1.0


def test_predict_returns_none_below_the_confidence_floor(tmp_path) -> None:
    rng = np.random.default_rng(1)
    x = rng.normal(size=(60, FEATURE_DIM))
    y = ["amapiano"] * 30 + ["samba"] * 30
    model = RhythmClassifier.fit(x, y, max_iter=60)

    label, confidence = model.predict(x[0], min_confidence=1.01)
    assert label is None
    assert confidence <= 1.0
