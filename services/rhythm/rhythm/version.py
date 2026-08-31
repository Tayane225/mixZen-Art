"""Bump on ANY change that could alter output for identical input.

Written to every RhythmProfile. Without it a regression cannot be attributed
to a model version and the eval harness is meaningless.
"""

ANALYZER_VERSION = "rhythm@1.0.0"
