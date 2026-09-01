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
    features = build_features(**_parts())
    assert features.shape == (FEATURE_DIM,), (
        f"concatenated feature vector has shape {features.shape}, expected ({FEATURE_DIM},); "
        "a wrong width here would silently misalign the ablation column slices in "
        "train/evaluate.py, which index into this vector by fixed ranges"
    )
    assert FEATURE_DIM == CLAP_EMBEDDING_DIM + RHYTHM_FEATURE_DIM, (
        f"FEATURE_DIM ({FEATURE_DIM}) has drifted from CLAP_EMBEDDING_DIM + RHYTHM_FEATURE_DIM "
        f"({CLAP_EMBEDDING_DIM + RHYTHM_FEATURE_DIM}); the ablation slices assume these two "
        "constants stay in lockstep with the vector this function actually produces"
    )


def test_embedding_only_ablation_drops_the_rhythm_block() -> None:
    features = build_features(**_parts(), use_rhythm=False)
    assert features.shape == (CLAP_EMBEDDING_DIM,), (
        f"embedding-only ablation returned shape {features.shape}, expected "
        f"({CLAP_EMBEDDING_DIM},); if rhythm features leak into this arm, the clap_only "
        "ablation no longer measures what its name claims"
    )


def test_rhythm_only_ablation_drops_the_embedding() -> None:
    features = build_features(**_parts(), use_embedding=False)
    assert features.shape == (RHYTHM_FEATURE_DIM,), (
        f"rhythm-only ablation returned shape {features.shape}, expected "
        f"({RHYTHM_FEATURE_DIM},); if the CLAP embedding leaks into this arm, the rhythm_only "
        "ablation can no longer show whether the hand-crafted features carry the signal alone"
    )


def test_at_least_one_feature_block_is_required() -> None:
    with pytest.raises(ValueError, match="at least one"):
        build_features(**_parts(), use_embedding=False, use_rhythm=False)


def test_meter_is_one_hot_encoded_in_a_fixed_order() -> None:
    assert len(METER_ORDER) == 9, (
        f"METER_ORDER has {len(METER_ORDER)} entries, expected 9; RHYTHM_FEATURE_DIM derives its "
        "one-hot block width from len(METER_ORDER), so a drift here silently changes the width "
        "of every feature vector this module produces"
    )
    a = build_features(**_parts(meter="4/4"), use_embedding=False)
    b = build_features(**_parts(meter="7/8"), use_embedding=False)
    assert not np.array_equal(a, b), (
        "features built for 4/4 and 7/8 are identical; the meter one-hot block is not actually "
        "encoding which meter was passed in, so the classifier could never distinguish them"
    )
    # exactly one meter position set in each
    assert a[1:10].sum() == pytest.approx(1.0), (
        f"4/4 meter one-hot block sums to {a[1:10].sum()}, expected exactly 1.0; more than one "
        "position set (or none) means the classifier would be trained on a malformed, "
        "non-one-hot meter signal"
    )
    assert b[1:10].sum() == pytest.approx(1.0), (
        f"7/8 meter one-hot block sums to {b[1:10].sum()}, expected exactly 1.0; more than one "
        "position set (or none) means the classifier would be trained on a malformed, "
        "non-one-hot meter signal"
    )


def test_tempo_is_scaled_into_a_comparable_range() -> None:
    slow = build_features(**_parts(tempo=60.0), use_embedding=False)
    fast = build_features(**_parts(tempo=180.0), use_embedding=False)
    assert 0.0 <= slow[0] <= 1.0 and 0.0 <= fast[0] <= 1.0, (
        f"scaled tempo left [0, 1]: slow(60bpm)={slow[0]}, fast(180bpm)={fast[0]}; StandardScaler "
        "expects comparably-ranged inputs, so an unclipped tempo would let raw BPM dominate the "
        "rest of the rhythm block"
    )
    assert fast[0] > slow[0], (
        f"scaled tempo did not preserve ordering: 180bpm scaled to {fast[0]}, 60bpm scaled to "
        f"{slow[0]}; a non-monotonic mapping would stop the classifier from learning anything "
        "meaningful from tempo"
    )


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
    assert label in {"amapiano", "samba"}, (
        f"loaded model predicted label {label!r}, expected one of the two trained classes; a "
        "save/load round-trip that changes the predicted label means the model on disk does not "
        "match the one that was actually trained"
    )
    assert 0.0 <= confidence <= 1.0, (
        f"predicted confidence {confidence} is outside [0, 1]; predict_proba must return a valid "
        "probability or the caller's confidence-floor check downstream is meaningless"
    )


def test_the_embedding_block_comes_first_in_the_feature_vector() -> None:
    """train/evaluate.py slices [0:512] as CLAP and [512:716] as rhythm. That is
    correct only while build_features concatenates embedding-first. A reordering
    would preserve every width, pass the whole suite, and silently swap the two
    arms of the ablation report that acceptance criterion 7 reads.
    """
    features = build_features(**_parts())

    assert np.allclose(features[:CLAP_EMBEDDING_DIM], 0.01), (
        "the first 512 columns are not the CLAP embedding; train/evaluate.py's "
        "ablation slices would attribute each block's contribution to the other"
    )


def test_predict_returns_none_below_the_confidence_floor(tmp_path) -> None:
    rng = np.random.default_rng(1)
    x = rng.normal(size=(60, FEATURE_DIM))
    y = ["amapiano"] * 30 + ["samba"] * 30
    model = RhythmClassifier.fit(x, y, max_iter=60)

    label, confidence = model.predict(x[0], min_confidence=1.01)
    assert label is None, (
        f"predict returned label {label!r} despite min_confidence=1.01 being unreachable by any "
        "probability; the caller relies on None here to trigger its zero-shot fallback path"
    )
    assert confidence <= 1.0, (
        f"reported confidence {confidence} exceeds 1.0, which is not a valid probability and "
        "would misrepresent how (un)confident the model actually was"
    )
