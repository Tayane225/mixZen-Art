from collections.abc import Iterator
from pathlib import Path
from typing import NoReturn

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


# --- the taxonomy text cache ------------------------------------------------
#
# None of these load CLAP. The cache tests prime the cache directory themselves
# and then make load_clap() fail, which is also the assertion that matters: if
# the key ever stops matching, the test fails instead of quietly paying the
# 3-second encode it exists to avoid.

CACHED_TEXTS = ("a fast drum groove", "a slow ambient drone")


def _refuse_to_load() -> NoReturn:
    raise AssertionError(
        "load_clap() was called even though the cache was primed; the cached vectors "
        "were not found, so every analysis is still paying the text encode"
    )


@pytest.fixture
def text_cache(tmp_path: Path, monkeypatch: pytest.MonkeyPatch) -> Iterator[Path]:
    """A cache directory of this test's own, and an empty in-process memo.

    The memo outlives a test — it is a module-level lru_cache — so without the
    clear a later test would be reading whatever an earlier one encoded.
    """
    from rhythm.embed import TEXT_CACHE_DIR_ENV, _embed_texts_cached

    monkeypatch.setenv(TEXT_CACHE_DIR_ENV, str(tmp_path))
    _embed_texts_cached.cache_clear()
    yield tmp_path
    _embed_texts_cached.cache_clear()


@pytest.fixture
def primed_cache(text_cache: Path, monkeypatch: pytest.MonkeyPatch) -> np.ndarray:
    """A cache holding known vectors for CACHED_TEXTS, with CLAP made unusable."""
    from rhythm.embed import _store_text_matrix, _text_cache_key

    matrix = np.linspace(0.0, 1.0, len(CACHED_TEXTS) * CLAP_EMBEDDING_DIM, dtype=np.float64)
    matrix = matrix.reshape(len(CACHED_TEXTS), CLAP_EMBEDDING_DIM)
    _store_text_matrix(_text_cache_key(CACHED_TEXTS), matrix)
    monkeypatch.setattr("rhythm.embed.load_clap", _refuse_to_load)
    return matrix


def test_cached_text_vectors_are_returned_without_loading_the_model(
    primed_cache: np.ndarray,
) -> None:
    result = embed_texts(list(CACHED_TEXTS))
    assert np.array_equal(result, primed_cache), (
        "embed_texts returned something other than the cached matrix; the cache is only "
        "safe if it reproduces the encode bit for bit, since these vectors decide the "
        "rhythm name"
    )


def test_cached_text_vectors_cannot_be_mutated_by_a_caller(primed_cache: np.ndarray) -> None:
    """Every caller after the first shares one array, so an in-place edit by one
    of them would silently corrupt the vectors for the whole process."""
    result = embed_texts(list(CACHED_TEXTS))
    assert result.flags.writeable is False, (
        "the returned text embeddings are writable; the same object is handed to every "
        "later caller, so a caller normalising it in place would poison them all"
    )


def test_a_repeated_call_reuses_the_in_process_result(primed_cache: np.ndarray) -> None:
    first = embed_texts(list(CACHED_TEXTS))
    second = embed_texts(list(CACHED_TEXTS))
    assert first is second, (
        "two calls in one process produced two objects, so the second went back to disk; "
        "the in-process memo is what makes repeat analyses free"
    )


def test_the_cache_key_changes_when_a_description_is_edited() -> None:
    from rhythm.embed import _text_cache_key

    assert _text_cache_key(("a shuffled kick pattern",)) != _text_cache_key(
        ("a straight kick pattern",)
    ), (
        "two different descriptions hash to the same key; the taxonomy is still being "
        "edited, and a stale vector does not fail loudly — it names the rhythm wrong"
    )


def test_the_cache_key_changes_when_descriptions_are_reordered() -> None:
    """Row order is meaningful: zero_shot_label maps argmax back onto the
    taxonomy by position, so reordering with the same key would mislabel."""
    from rhythm.embed import _text_cache_key

    assert _text_cache_key(("samba", "gnawa")) != _text_cache_key(("gnawa", "samba")), (
        "reordering the taxonomy produced the same cache key; the cached rows would then "
        "be matched to the wrong entries"
    )


def test_the_cache_key_separates_texts_that_concatenate_identically() -> None:
    """The length prefix in the key: without it a word moving across a
    description boundary would hash the same and reuse the wrong vectors."""
    from rhythm.embed import _text_cache_key

    assert _text_cache_key(("swing", "feel")) != _text_cache_key(("swingfeel",)), (
        "two different taxonomies with the same concatenation share a cache key; the "
        "hash must be over the strings as separated, not as run together"
    )


def test_a_stored_matrix_round_trips_bit_identically(text_cache: Path) -> None:
    from rhythm.embed import _load_text_matrix, _store_text_matrix

    matrix = np.random.default_rng(1).standard_normal((3, CLAP_EMBEDDING_DIM))
    _store_text_matrix("round-trip", matrix)

    assert np.array_equal(_load_text_matrix("round-trip", 3), matrix), (
        "the reloaded matrix differs from the one stored; anything less than bit-identical "
        "makes the cached path a different analyser from the uncached one"
    )


def test_a_successful_write_leaves_no_temporary_behind(text_cache: Path) -> None:
    """The write goes to a temporary and is moved into place, so a reader never
    sees a half-file. The move must actually happen, not leave a copy."""
    from rhythm.embed import _store_text_matrix

    _store_text_matrix("published", np.zeros((2, CLAP_EMBEDDING_DIM)))
    written = sorted(p.name for p in (text_cache / "text-embeddings").iterdir())

    assert written == ["published.npy"], (
        f"the cache directory holds {written}, expected just the published file; a "
        "leftover temporary means the atomic move did not happen"
    )


def test_a_truncated_cache_file_is_ignored(text_cache: Path) -> None:
    from rhythm.embed import _load_text_matrix, _store_text_matrix

    _store_text_matrix("truncated", np.zeros((2, CLAP_EMBEDDING_DIM)))
    path = text_cache / "text-embeddings" / "truncated.npy"
    path.write_bytes(path.read_bytes()[:200])

    assert _load_text_matrix("truncated", 2) is None, (
        "a truncated cache file was accepted; a clipped array must be recomputed, and it "
        "must not raise either — a cache can never be allowed to fail an analysis"
    )


def test_a_cache_file_that_is_not_an_array_is_ignored(text_cache: Path) -> None:
    from rhythm.embed import _load_text_matrix

    directory = text_cache / "text-embeddings"
    directory.mkdir(parents=True)
    (directory / "garbage.npy").write_bytes(b"PK\x03\x04 not an array at all")

    assert _load_text_matrix("garbage", 2) is None, (
        "a file that is not a .npy at all was not rejected cleanly; every unreadable "
        "shape of corruption has to end in a recompute rather than an exception"
    )


def test_a_cache_file_with_the_wrong_row_count_is_ignored(text_cache: Path) -> None:
    """The taxonomy grew but a hand-copied cache file did not. Shape is checked
    before the array is trusted, so this recomputes instead of mislabelling."""
    from rhythm.embed import _load_text_matrix, _store_text_matrix

    _store_text_matrix("short", np.zeros((2, CLAP_EMBEDDING_DIM)))

    assert _load_text_matrix("short", 3) is None, (
        "a matrix with the wrong number of rows was returned; its rows would then be "
        "matched against the wrong taxonomy entries"
    )


def test_a_cache_file_with_the_wrong_dtype_is_ignored(text_cache: Path) -> None:
    from rhythm.embed import _load_text_matrix

    directory = text_cache / "text-embeddings"
    directory.mkdir(parents=True)
    np.save(directory / "narrow.npy", np.zeros((2, CLAP_EMBEDDING_DIM), dtype=np.float32))

    assert _load_text_matrix("narrow", 2) is None, (
        "a float32 cache file was accepted where float64 is contracted; the widened "
        "values would no longer be bit-identical to a fresh encode"
    )


def test_a_missing_cache_file_is_not_an_error(text_cache: Path) -> None:
    from rhythm.embed import _load_text_matrix

    assert _load_text_matrix("never-written", 2) is None, (
        "a cold cache raised instead of reporting a miss; the first run on any machine "
        "goes through this path"
    )
