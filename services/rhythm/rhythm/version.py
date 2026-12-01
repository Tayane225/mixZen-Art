"""Bump on ANY change that could alter output for identical input.

Written to every RhythmProfile. Without it a regression cannot be attributed
to a model version and the eval harness is meaningless.
"""

# 1.1.0: measurement moved onto a chosen 30s excerpt rather than the whole
# upload. This changes what identical input measures as - the fingerprint folds
# different bars, and downbeat_offset_ms is now taken from the excerpt's
# position in the recording - so profiles from 1.0.0 are not comparable.
#
# 1.2.0: decoding falls back to ffmpeg for buffers libsndfile cannot read;
# meter is refined for additive (7/8, 9/8) and compound (6/8, 12/8) bars on
# strong evidence; rhythm-structure features (rhythm_features.FEATURE_VERSION)
# are measured; naming reports a state, ranked candidates and an explanation.
ANALYZER_VERSION = "rhythm@1.2.0"
