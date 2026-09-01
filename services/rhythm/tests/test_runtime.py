"""Thread-limit configuration.

Nothing here imports torch, and one test asserts that rhythm.runtime does not
either — the module is only useful if it can be imported before the native
libraries are, so a torch import creeping into it would quietly defeat the
whole point.
"""

from __future__ import annotations

import os
import subprocess
import sys
from pathlib import Path

import pytest

from rhythm.runtime import (
    DEFAULT_THREAD_COUNT,
    OMP_ENV,
    THREAD_COUNT_ENV,
    THREAD_ENV_VARS,
    configure_threads,
    effective_thread_count,
)


@pytest.fixture
def clean_thread_env(monkeypatch: pytest.MonkeyPatch) -> None:
    """An environment with no thread settings at all.

    These variables leak in from the developer's shell and from CI, so without
    this a test would be asserting about whatever the machine happened to have
    exported.
    """
    monkeypatch.delenv(THREAD_COUNT_ENV, raising=False)
    for name in THREAD_ENV_VARS:
        monkeypatch.delenv(name, raising=False)


def test_every_native_thread_pool_is_capped(clean_thread_env: None) -> None:
    configure_threads()
    values = {name: os.environ.get(name) for name in THREAD_ENV_VARS}
    assert values == dict.fromkeys(THREAD_ENV_VARS, str(DEFAULT_THREAD_COUNT)), (
        f"thread limits ended up as {values}, expected every one of them at "
        f"{DEFAULT_THREAD_COUNT}; any pool left unset sizes itself from the LOGICAL core "
        "count and oversubscribes the two physical cores"
    )


def test_the_thread_count_comes_from_the_environment(
    clean_thread_env: None, monkeypatch: pytest.MonkeyPatch
) -> None:
    monkeypatch.setenv(THREAD_COUNT_ENV, "3")
    configure_threads()
    assert os.environ[OMP_ENV] == "3", (
        f"{OMP_ENV} is {os.environ[OMP_ENV]!r} after {THREAD_COUNT_ENV}=3; a machine with a "
        "different core count has no way to tune this if the variable is ignored"
    )


def test_an_explicit_setting_is_never_clobbered(
    clean_thread_env: None, monkeypatch: pytest.MonkeyPatch
) -> None:
    """Someone benchmarking with OPENBLAS_NUM_THREADS=1 has made a deliberate
    choice, and overwriting it would silently invalidate their measurement."""
    monkeypatch.setenv("OPENBLAS_NUM_THREADS", "1")
    configure_threads()
    assert os.environ["OPENBLAS_NUM_THREADS"] == "1", (
        f"OPENBLAS_NUM_THREADS was overwritten with {os.environ['OPENBLAS_NUM_THREADS']!r}; "
        "an operator's explicit value must win over this module's default"
    )


def test_the_remaining_pools_are_still_capped_around_an_explicit_setting(
    clean_thread_env: None, monkeypatch: pytest.MonkeyPatch
) -> None:
    monkeypatch.setenv("OPENBLAS_NUM_THREADS", "1")
    configure_threads()
    assert os.environ["MKL_NUM_THREADS"] == str(DEFAULT_THREAD_COUNT), (
        f"MKL_NUM_THREADS is {os.environ['MKL_NUM_THREADS']!r} when only OPENBLAS_NUM_THREADS "
        "was pre-set; one explicit variable must not stop the others being capped"
    )


def test_configuring_twice_changes_nothing(clean_thread_env: None) -> None:
    configure_threads()
    after_first = {name: os.environ[name] for name in THREAD_ENV_VARS}
    configure_threads()
    after_second = {name: os.environ[name] for name in THREAD_ENV_VARS}
    assert after_first == after_second, (
        f"a second call changed the limits from {after_first} to {after_second}; the "
        "entrypoint and the worker both call this, so it has to be idempotent"
    )


def test_the_applied_count_is_reported_back(clean_thread_env: None) -> None:
    reported = configure_threads()
    assert reported == DEFAULT_THREAD_COUNT, (
        f"configure_threads() reported {reported}, expected {DEFAULT_THREAD_COUNT}; "
        "configure_torch() sizes torch from this number"
    )


def test_an_explicit_setting_is_what_gets_reported(
    clean_thread_env: None, monkeypatch: pytest.MonkeyPatch
) -> None:
    """torch must be sized like BLAS, not like RHYTHM_NUM_THREADS, or the two
    halves of one run disagree about how many cores they have."""
    monkeypatch.setenv(THREAD_COUNT_ENV, "2")
    monkeypatch.setenv(OMP_ENV, "8")
    effective = effective_thread_count()
    assert effective == 8, (
        f"effective_thread_count() is {effective} with {OMP_ENV}=8; the value already in "
        "force must win over the one this module would have requested"
    )


@pytest.mark.parametrize(
    "value",
    [
        pytest.param("", id="empty"),
        pytest.param("0", id="zero"),
        pytest.param("-4", id="negative"),
        pytest.param("two", id="not-a-number"),
        pytest.param("2.5", id="fractional"),
    ],
)
def test_an_unusable_thread_count_falls_back_to_the_default(
    clean_thread_env: None, monkeypatch: pytest.MonkeyPatch, value: str
) -> None:
    """A typo in a shell variable must cost nothing. This runs on the path to a
    live demo, where a crash is far more expensive than a wrong pool size."""
    monkeypatch.setenv(THREAD_COUNT_ENV, value)
    applied = configure_threads()
    assert applied == DEFAULT_THREAD_COUNT, (
        f"{THREAD_COUNT_ENV}={value!r} produced {applied}, expected the default "
        f"{DEFAULT_THREAD_COUNT}"
    )


def test_importing_the_module_does_not_import_torch() -> None:
    """The thread limits only take effect if they are set BEFORE the native
    libraries load, so this module has to be importable from an entrypoint's
    first line. A torch import at module scope would make that impossible while
    leaving every other test in this file passing.

    A subprocess is the only honest way to ask: by the time the suite runs, torch
    is already in sys.modules from some other test.
    """
    package_root = Path(__file__).resolve().parents[1]
    probe = "import rhythm.runtime, sys; print('torch' in sys.modules)"
    result = subprocess.run(
        [sys.executable, "-c", probe],
        env={**os.environ, "PYTHONPATH": str(package_root)},
        capture_output=True,
        text=True,
        check=True,
    )
    assert result.stdout.strip() == "False", (
        f"importing rhythm.runtime pulled torch in ({result.stdout.strip()=}); torch reads "
        "OMP_NUM_THREADS as it loads, so an entrypoint importing this module to set the "
        "limits would already have lost the race"
    )
