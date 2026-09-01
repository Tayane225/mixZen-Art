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
    assert embed_audio(long_audio, SR).shape == (CLAP_EMBEDDING_DIM,)


def test_embedding_is_l2_normalised(long_audio) -> None:
    assert float(np.linalg.norm(embed_audio(long_audio, SR))) == pytest.approx(1.0, abs=1e-5)


def test_embedding_is_deterministic_across_calls_for_long_audio(long_audio) -> None:
    """The regression guard for ClapProcessor's random truncation."""
    first = embed_audio(long_audio, SR)
    second = embed_audio(long_audio, SR)
    assert np.allclose(first, second, atol=1e-6)


def test_embedding_is_deterministic_for_short_audio() -> None:
    audio, _ = make_click_track(bpm=120, pulses_per_bar=4, bars=2, sr=SR)
    assert np.allclose(embed_audio(audio, SR), embed_audio(audio, SR), atol=1e-6)


def test_different_audio_gives_different_embeddings(long_audio) -> None:
    other, _ = make_click_track(bpm=70, pulses_per_bar=3, bars=15, sr=SR)
    assert float(embed_audio(long_audio, SR) @ embed_audio(other, SR)) < 0.999


def test_text_embeddings_match_the_audio_space(long_audio) -> None:
    texts = embed_texts(["a fast drum groove", "a slow ambient drone"])
    assert texts.shape == (2, CLAP_EMBEDDING_DIM)
    assert np.allclose(np.linalg.norm(texts, axis=1), 1.0, atol=1e-5)
    # Same space, so a dot product is meaningful.
    assert embed_audio(long_audio, SR) @ texts[0] != 0.0


def test_resamples_input_to_the_clap_rate() -> None:
    audio, _ = make_click_track(bpm=120, pulses_per_bar=4, bars=6, sr=22050)
    assert embed_audio(audio, 22050).shape == (CLAP_EMBEDDING_DIM,)


def test_rejects_empty_audio() -> None:
    with pytest.raises(ValueError, match="empty"):
        embed_audio(np.zeros(0, dtype=np.float32), CLAP_SAMPLE_RATE)
