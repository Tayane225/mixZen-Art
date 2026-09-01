"""Threshold-scaling behaviour of the zero-shot fallback.

These exercise only `_threshold_for`, a pure function of taxonomy size, so
none of them pay a CLAP inference.
"""

import pytest

from rhythm.zeroshot import _threshold_for


def test_the_threshold_scales_with_taxonomy_size() -> None:
    """The confidences are a softmax over the taxonomy, so chance is 1/N. An
    absolute floor would tighten silently as the flywheel grows the taxonomy.
    """
    assert _threshold_for(20) == pytest.approx(0.15), (
        "at 20 families the threshold must reproduce the previous absolute 0.15"
    )
    assert _threshold_for(60) < _threshold_for(20), (
        "a larger taxonomy must LOWER the per-class bar, not raise it; "
        "otherwise growth silently stops the model naming rhythms it recognises"
    )


def test_a_taxonomy_too_small_to_be_informative_names_nothing() -> None:
    """With two candidates a coin flip scores 0.5, so no naming from a
    two-entry taxonomy carries information."""
    assert _threshold_for(2) > 0.5, (
        "a two-entry taxonomy must demand more than chance before naming"
    )
