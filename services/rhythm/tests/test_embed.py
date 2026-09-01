import numpy as np
import pytest

from rhythm.embed import embed_audio, embed_texts
from rhythm.models import CLAP_EMBEDDING_DIM, CLAP_SAMPLE_RATE
from tests.fixtures import make_click_track

SR = 44100


@pytest.fixture(scope="module")
def long_audio() -> np.ndarray:
    # 30 seconds — comfortably beyond CLAP's 10 s window, where the
    # non-determinism appears.
    audio, _ = make_click_track(bpm=120, pulses_per_bar=4, bars=15, sr=SR)
    return audio


def test_embedding_has_the_contracted_dimensionality(long_audio) -> None:
    shape = embed_audio(long_audio, SR).shape
    assert shape == (CLAP_EMBEDDING_DIM,), (
        f"embedding shape is {shape}, expected ({CLAP_EMBEDDING_DIM},); every downstream "
        "consumer (classifier, cached lookup) hard-codes this width"
    )


def test_embedding_is_l2_normalised(long_audio) -> None:
    norm = float(np.linalg.norm(embed_audio(long_audio, SR)))
    assert norm == pytest.approx(1.0, abs=1e-5), (
        f"embedding norm is {norm:.6f}, expected 1.0; a non-unit vector makes a dot "
        "product an invalid stand-in for cosine similarity everywhere this is consumed"
    )


def test_embedding_is_deterministic_across_calls_for_long_audio(long_audio) -> None:
    """The regression guard for ClapProcessor's random truncation (rand_trunc)."""
    first = embed_audio(long_audio, SR)
    second = embed_audio(long_audio, SR)
    assert np.allclose(first, second, atol=1e-6), (
        "the same file embedded differently across two calls; ClapProcessor's default "
        "truncation='rand_trunc' randomly crops audio over the 10s window, and this is "
        "the regression guard for exactly that — it would silently poison both the "
        "classifier's training set and any cached lookup"
    )


def test_embedding_is_deterministic_for_short_audio() -> None:
    audio, _ = make_click_track(bpm=120, pulses_per_bar=4, bars=2, sr=SR)
    first = embed_audio(audio, SR)
    second = embed_audio(audio, SR)
    assert np.allclose(first, second, atol=1e-6), (
        "audio under the 10s window embedded differently across two calls; even without "
        "cropping, any other source of nondeterminism here would be just as damaging"
    )


def test_different_audio_gives_different_embeddings(long_audio) -> None:
    other, _ = make_click_track(bpm=70, pulses_per_bar=3, bars=15, sr=SR)
    similarity = float(embed_audio(long_audio, SR) @ embed_audio(other, SR))
    assert similarity < 0.999, (
        f"two audibly different tracks scored {similarity:.6f} cosine similarity, "
        "near-identical; a degenerate embedding that ignores content would pass every "
        "other test in this file while being useless for the classifier"
    )


def test_text_embeddings_match_the_audio_space(long_audio) -> None:
    texts = embed_texts(["a fast drum groove", "a slow ambient drone"])
    assert texts.shape == (2, CLAP_EMBEDDING_DIM), (
        f"text embedding matrix shape is {texts.shape}, expected (2, {CLAP_EMBEDDING_DIM}); "
        "one row per input text, at the contracted width"
    )
    norms = np.linalg.norm(texts, axis=1)
    assert np.allclose(norms, 1.0, atol=1e-5), (
        f"text embedding norms are {norms}, expected all 1.0; a non-unit text vector "
        "breaks cosine-similarity matching against audio embeddings"
    )
    # Same space, so a dot product is meaningful.
    dot = embed_audio(long_audio, SR) @ texts[0]
    assert dot != 0.0, (
        "audio and text embeddings produced an exactly-zero dot product; that would mean "
        "they are not landing in the same space, which zero-shot matching depends on"
    )


def test_resamples_input_to_the_clap_rate() -> None:
    audio, _ = make_click_track(bpm=120, pulses_per_bar=4, bars=6, sr=22050)
    shape = embed_audio(audio, 22050).shape
    assert shape == (CLAP_EMBEDDING_DIM,), (
        f"embedding shape is {shape} for 22050 Hz input, expected ({CLAP_EMBEDDING_DIM},); "
        "input not resampled to CLAP_SAMPLE_RATE would either error or silently mis-embed"
    )


def test_rejects_empty_audio() -> None:
    with pytest.raises(ValueError, match="empty"):
        embed_audio(np.zeros(0, dtype=np.float32), CLAP_SAMPLE_RATE)


@pytest.mark.parametrize(
    "extra_samples",
    [
        pytest.param(1, id="one-sample-over"),
        pytest.param(119_999, id="just-under-old-discard-threshold"),
        pytest.param(120_000, id="just-over-old-discard-threshold"),
        pytest.param(480_000, id="exactly-two-windows"),
    ],
)
def test_windows_cover_every_sample_of_the_audio(extra_samples: int) -> None:
    """The old form dropped short tails and zero-padded slightly longer ones,
    so the embedding jumped across a sample-count boundary. Coverage must be
    total and must not depend on which side of a threshold the length falls.
    """
    from rhythm.embed import _WINDOW_SAMPLES, _fixed_windows

    audio = np.arange(_WINDOW_SAMPLES + extra_samples, dtype=np.float32)
    windows, _ = _fixed_windows(audio)

    covered = np.zeros(audio.size, dtype=bool)
    starts = [int(w[0]) for w in windows]  # values are their own indices here
    for start in starts:
        covered[start : start + _WINDOW_SAMPLES] = True

    assert covered.all(), (
        f"{(~covered).sum()} samples of {audio.size} fall outside every window; "
        "audio content is being silently discarded before embedding"
    )


def test_windows_are_never_zero_padded_above_one_window() -> None:
    from rhythm.embed import _WINDOW_SAMPLES, _fixed_windows

    audio = np.ones(_WINDOW_SAMPLES + 12_345, dtype=np.float32)
    windows, _ = _fixed_windows(audio)

    assert all(w.all() for w in windows), (
        "a window contains zero padding; padded windows dilute the pooled "
        "embedding at equal weight with fully-real ones"
    )


def test_windowing_is_deterministic() -> None:
    from rhythm.embed import _WINDOW_SAMPLES, _fixed_windows

    audio = np.random.default_rng(0).standard_normal(_WINDOW_SAMPLES * 3 + 777).astype(np.float32)

    first, _ = _fixed_windows(audio)
    second, _ = _fixed_windows(audio)

    assert all(np.array_equal(a, b) for a, b in zip(first, second, strict=True)), (
        "window selection is not reproducible"
    )


def test_a_near_duplicate_tail_window_carries_negligible_weight() -> None:
    """A small remainder produces an end-aligned window almost identical to its
    predecessor. Pooling at equal weight let 0.1s of novel audio count for a
    quarter of the embedding; weighting by novel content makes it proportional.
    """
    from rhythm.embed import _WINDOW_SAMPLES, _fixed_windows

    audio = np.ones(_WINDOW_SAMPLES * 3 + 4_801, dtype=np.float32)

    windows, weights = _fixed_windows(audio)

    assert len(windows) == 4, f"expected 4 windows, got {len(windows)}"
    assert weights[-1] / weights.sum() < 0.01, (
        f"the near-duplicate tail window carries {weights[-1] / weights.sum():.1%} "
        "of the pooled embedding; it contributes only 4,801 novel samples"
    )
