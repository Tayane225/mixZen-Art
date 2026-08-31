"""The product resells generated output, so non-commercial weights are a
hard block, not a preference. These tests fail the build rather than let a
transitive dependency quietly reintroduce one."""

import importlib.util

import pytest

# madmom: BSD code but CC BY-NC-SA 4.0 model files.
# MERT / MuQ / AudioMAE: CC-BY-NC weights.
FORBIDDEN_MODULES = ["madmom", "mert", "muq", "audiomae"]


@pytest.mark.parametrize("module_name", FORBIDDEN_MODULES)
def test_non_commercial_package_is_absent(module_name: str) -> None:
    assert importlib.util.find_spec(module_name) is None, (
        f"{module_name} is installed. Its model weights are non-commercial and "
        f"cannot ship in a product that resells generated audio."
    )


def test_beat_this_postprocessor_is_the_minimal_one() -> None:
    """beat_this with dbn=True routes through madmom. Only the default
    minimal postprocessor keeps the MIT guarantee."""
    from beat_this.inference import Audio2Beats

    a2b = Audio2Beats(checkpoint_path="final0", device="cpu", dbn=False)
    assert a2b.frames2beats.type == "minimal", (
        f"beat_this postprocessor is {a2b.frames2beats.type!r}, expected 'minimal'. "
        "The DBN postprocessor pulls in madmom, whose model files are CC BY-NC-SA "
        "and cannot ship in a product that resells generated audio."
    )


def test_analyzer_version_is_well_formed() -> None:
    import re

    from rhythm.version import ANALYZER_VERSION

    assert re.fullmatch(r"rhythm@\d+\.\d+\.\d+", ANALYZER_VERSION), (
        f"ANALYZER_VERSION is {ANALYZER_VERSION!r}, expected rhythm@MAJOR.MINOR.PATCH. "
        "It is written to every RhythmProfile; a malformed value makes eval-harness "
        "regressions unattributable to a model version."
    )
