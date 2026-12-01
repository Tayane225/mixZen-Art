"""Audio input errors and bounds, importable without the analysis stack.

Kept apart from rhythm.decode because decode imports librosa, and the service's
rejection mapping - which runs in the cheap request path and in the fast test
suite - only needs to know WHICH error it was handed.
"""

from __future__ import annotations

MAX_UPLOAD_DURATION_SEC = 600  # 10 minutes; the spec rejects anything longer.

# Below this there is not enough audio to hold the handful of bars a tempo,
# a meter or a groove is read from. Refusing here gives the user the real
# reason ("too short") instead of the beat tracker's "found only 2 beats".
MIN_ANALYSIS_DURATION_SEC = 4.0


class UnsupportedAudioError(ValueError):
    """Raised for a codec we cannot decode, or audio outside the length bounds."""


class AudioTooLongError(UnsupportedAudioError):
    """The audio decoded, and is longer than MAX_UPLOAD_DURATION_SEC."""


class AudioTooShortError(UnsupportedAudioError):
    """The audio decoded, and is too short to measure a rhythm from."""
