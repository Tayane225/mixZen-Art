import numpy as np
import numpy.typing as npt

from rhythm.excerpt import EXCERPT_SEC, choose_excerpt

SR = 8000  # nothing here is rate-dependent, and a low rate keeps the signals small
TARGET_SEC = 30.0
TARGET_SAMPLES = int(round(TARGET_SEC * SR))

# The score is a 10th percentile, so it ignores the quietest tenth of a window
# by construction: a chosen window may reach this far into a quiet neighbour
# and still tie with one that avoids it entirely. Assertions about WHERE the
# excerpt lands have to allow for that, because it is the intended behaviour.
FLOOR_SLACK_SEC = 3.0


def _tone(seconds: float, amplitude: float) -> npt.NDArray[np.float32]:
    """A constant-amplitude block, whose frame RMS is exactly its amplitude —
    so the score of any window built from these is readable off the
    construction rather than inferred from the implementation."""
    return np.full(int(seconds * SR), amplitude, dtype=np.float32)


def test_returns_the_whole_signal_when_it_is_already_short_enough() -> None:
    audio = _tone(10.0, 0.5)
    assert choose_excerpt(audio, SR, TARGET_SEC) == (0, audio.size), (
        "a 10s signal asked for a 30s excerpt must come back whole; trimming it would "
        "discard audio for no latency saving at all"
    )


def test_prefers_a_continuously_loud_region_over_one_containing_silence() -> None:
    """Loud intro, dead air, then a quieter section that plays all the way
    through. The floor ranks the continuous section first even though the
    intro is the loudest thing in the file.
    """
    audio = np.concatenate([_tone(20.0, 0.6), _tone(20.0, 0.0), _tone(50.0, 0.4)])

    start, _ = choose_excerpt(audio, SR, TARGET_SEC)

    assert start >= int((40.0 - FLOOR_SLACK_SEC) * SR), (
        f"excerpt starts at {start / SR:.2f}s, before the continuous section at 40s; any "
        "window starting earlier is padded with dead air, which is exactly what the "
        "loudness floor exists to reject"
    )


def test_rejects_a_loud_transient_surrounded_by_silence() -> None:
    """The crux. A 2s burst at full scale inside 45s of silence gives its
    window a HIGHER mean RMS (0.067) than the quiet continuous section
    (0.03), so a mean-scored implementation picks the silence. The floor
    scores that window 0.0 and takes the continuous section instead.
    """
    burst = np.concatenate([_tone(20.0, 0.0), _tone(2.0, 1.0), _tone(23.0, 0.0)])
    audio = np.concatenate([burst, _tone(45.0, 0.03)])

    start, _ = choose_excerpt(audio, SR, TARGET_SEC)

    assert start >= int((45.0 - FLOOR_SLACK_SEC) * SR), (
        f"excerpt starts at {start / SR:.2f}s, inside the silence around the transient; "
        "one loud moment must not outrank continuous playing, or beat tracking gets 28s "
        "of nothing and CLAP embeds a crash"
    )


def test_is_deterministic_across_repeated_calls() -> None:
    """Re-analysing an upload must reproduce its profile exactly. A drifting
    excerpt would move the tempo, the fingerprint and the embedding with it.
    """
    rng = np.random.default_rng(20260901)
    level = np.repeat(rng.random(90), SR)  # a fresh loudness every second
    audio = (rng.standard_normal(90 * SR) * level * 0.3).astype(np.float32)

    assert choose_excerpt(audio, SR, TARGET_SEC) == choose_excerpt(audio, SR, TARGET_SEC), (
        "two calls on identical audio returned different excerpts; the same upload would "
        "then produce two different rhythm profiles"
    )


def test_the_earliest_window_wins_a_tie() -> None:
    """A dead-flat signal makes every candidate window genuinely identical,
    so only the tie-break decides the answer.
    """
    audio = _tone(90.0, 0.4)
    assert choose_excerpt(audio, SR, TARGET_SEC) == (0, TARGET_SAMPLES), (
        "a uniform signal, where every window scores identically, did not resolve to the "
        "first window; a tie-break that is not the earliest window is not reproducible"
    )


def test_handles_all_silence() -> None:
    audio = np.zeros(90 * SR, dtype=np.float32)
    assert choose_excerpt(audio, SR, TARGET_SEC) == (0, TARGET_SAMPLES), (
        "silent audio scores 0.0 everywhere and must still yield a valid target-length "
        "range; the caller downstream is what decides silence is unanalysable"
    )


def test_handles_empty_input() -> None:
    audio = np.zeros(0, dtype=np.float32)
    assert choose_excerpt(audio, SR, TARGET_SEC) == (0, 0), (
        "empty audio must produce the empty range, not a slice past the end of it"
    )


def test_returns_the_whole_signal_when_the_sample_rate_is_unusable() -> None:
    audio = _tone(90.0, 0.4)
    assert choose_excerpt(audio, 0, TARGET_SEC) == (0, audio.size), (
        "with no sample rate there is no way to convert seconds to samples; excerpting is "
        "an optimisation and must degrade to analysing everything rather than raise"
    )


def test_returns_the_whole_signal_when_the_target_is_not_positive() -> None:
    audio = _tone(90.0, 0.4)
    assert choose_excerpt(audio, SR, 0.0) == (0, audio.size), (
        "a non-positive target names no window at all, so the only sensible excerpt is "
        "the whole signal"
    )


def test_returns_the_whole_signal_when_there_is_not_one_full_frame_to_score() -> None:
    audio = _tone(0.05, 0.4)  # 400 samples, under one 1024-sample frame
    assert choose_excerpt(audio, SR, 0.01) == (0, audio.size), (
        "with fewer samples than one frame there is nothing to rank, so the whole signal "
        "must come back rather than an arbitrary slice of it"
    )


def test_the_excerpt_is_exactly_the_requested_length() -> None:
    """Frames divide the signal by flooring, so the arithmetic that maps a
    window back to sample indices must not shorten the excerpt.
    """
    audio = np.concatenate([_tone(10.0, 0.0), _tone(45.3, 0.5)])

    start, end = choose_excerpt(audio, SR, TARGET_SEC)

    assert end - start == TARGET_SAMPLES, (
        f"excerpt is {end - start} samples, not the {TARGET_SAMPLES} requested; a short "
        "excerpt silently changes how much audio every downstream stage sees"
    )


def test_the_returned_range_never_runs_past_the_end_of_the_signal() -> None:
    audio = np.concatenate([_tone(30.0, 0.0), _tone(60.7, 0.45)])

    _, end = choose_excerpt(audio, SR, TARGET_SEC)

    assert end <= audio.size, (
        f"excerpt ends at sample {end} of a {audio.size}-sample signal; the range is used "
        "as a slice, which would silently come back short"
    )


def test_defaults_to_a_thirty_second_excerpt() -> None:
    audio = _tone(90.0, 0.4)

    start, end = choose_excerpt(audio, SR)

    assert end - start == int(round(EXCERPT_SEC * SR)), (
        f"the default excerpt is {(end - start) / SR:.2f}s, not EXCERPT_SEC; callers that "
        "omit the target must get the width the constant documents"
    )
