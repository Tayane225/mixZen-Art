"""Choosing one representative fixed-length excerpt to analyse.

Every heavy stage downstream - beat tracking, groove, the CLAP embedding -
costs time in proportion to the audio handed to it, so analysing a
representative excerpt rather than a whole upload buys a near-linear latency
saving on a profile that describes the same music. A five-minute upload
otherwise costs five times what a live demo can afford to wait.

Numpy only, deliberately. librosa has framing and RMS helpers, but this module
must stay importable without the analysis stack behind it - `import
rhythm.analyze` costs 32s cold - so that deciding which samples are worth
analysing never itself becomes part of the bill.
"""

from __future__ import annotations

import numpy as np
import numpy.typing as npt
from numpy.lib.stride_tricks import sliding_window_view

FRAME_SAMPLES = 1024  # ~23ms at 44.1kHz: fine enough to see the gap between notes.
HOP_SEC = 1.0
FLOOR_PERCENTILE = 10.0

# 30s is not a round number picked for tidiness. A CLAP window is 10s, so 30s
# is exactly three non-overlapping windows with nothing left over to pad or
# discard, and 30s spans 15 bars of 4/4 at 120bpm - still 7 at a funereal 60 -
# which is more repetitions than the groove fingerprint needs to fold into a
# stable shape at any tempo a user will plausibly upload.
EXCERPT_SEC = 30.0

# The retry width for material the 30s excerpt cannot resolve: doubling once
# costs a second pass rather than a restart on the full upload.
WIDENED_EXCERPT_SEC = 60.0


def _frame_rms(audio: npt.NDArray[np.float32]) -> npt.NDArray[np.float64]:
    """Per-frame RMS over non-overlapping frames.

    Non-overlapping keeps this one reshape - no stride tricks, no copy of the
    signal - and an excerpt boundary is only ever wanted to frame accuracy.
    """
    n_frames = int(audio.size) // FRAME_SAMPLES
    if n_frames < 1:
        return np.zeros(0, dtype=np.float64)

    frames = audio[: n_frames * FRAME_SAMPLES].reshape(n_frames, FRAME_SAMPLES)
    # Accumulate in float64: summing 1024 squared float32 samples loses enough
    # precision to reorder two windows that are meant to be indistinguishable.
    return np.asarray(np.sqrt(np.mean(np.square(frames, dtype=np.float64), axis=1)))


def choose_excerpt(
    audio: npt.NDArray[np.float32], sr: int, target_sec: float = EXCERPT_SEC
) -> tuple[int, int]:
    """Return the (start, end) SAMPLE indices of the most continuously-played
    `target_sec` window, or the whole signal when it is already that short.

    Candidate windows slide in `HOP_SEC` hops and are scored by the 10th
    percentile of the frame RMS inside them - the loudness FLOOR, not the
    mean. The floor is what separates a stretch where the band is playing all
    the way through from one that merely contains loud moments, and it assumes
    nothing whatsoever about song structure: an intro, a fade-in, a breakdown
    and an outro all drag the floor down because part of the window is quiet,
    while a verse or a chorus holds it up. Score by the mean instead and a
    window holding one crash cymbal over silence outranks a quieter but
    continuous groove - exactly backwards for beat tracking, which needs
    sustained pulse, and for a CLAP embedding, which describes what it hears.

    The floor ignores the quietest tenth of a window by construction, so the
    chosen range may reach a little way into a quiet neighbour. That slack is
    the point: it tolerates a bar of breakdown inside an otherwise solid
    section rather than rejecting the section outright.

    Deterministic. Ties resolve to the earliest window, so the same input
    always yields the same excerpt and a re-analysis cannot silently drift.
    """
    total = int(audio.size)

    # An excerpt is an optimisation and must never become a failure mode:
    # anything we cannot reason about degrades to "analyse everything", which
    # is slow but always correct.
    if sr <= 0 or target_sec <= 0:
        return 0, total

    target_samples = int(round(target_sec * sr))
    if target_samples <= 0 or total <= target_samples:
        return 0, total

    rms = _frame_rms(audio)
    window_frames = target_samples // FRAME_SAMPLES
    if window_frames < 1 or rms.size < window_frames:
        # Not one whole window's worth of frames to score - the target is
        # sub-frame, or the signal is. Nothing here can rank anything.
        return 0, total

    hop_frames = max(1, round(HOP_SEC * sr / FRAME_SAMPLES))
    windows = sliding_window_view(rms, window_frames)[::hop_frames]
    scores = np.percentile(windows, FLOOR_PERCENTILE, axis=1)

    # argmax takes the FIRST maximum, which is the strict `>` scan: on a tie -
    # all-silence being the degenerate case, where every score is 0.0 - the
    # earliest window wins and the choice stays reproducible.
    best = int(np.argmax(scores)) * hop_frames * FRAME_SAMPLES

    # Frames divide the signal by flooring, so the last candidate can end a few
    # hundred samples past it. Pull the start back rather than hand back an
    # excerpt shorter than the caller asked for.
    start = min(best, total - target_samples)
    return start, start + target_samples
