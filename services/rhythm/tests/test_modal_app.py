"""Import-level checks only — no GPU, no Modal account, no network.

Verifies the deployment surface cannot silently drift from the contract.

The three attribute paths below were adapted from the brief's assumed API
(`image.dockerfile_commands()`, `.spec.gpu`, `.spec.timeout`) to what
modal==1.5.5 actually exposes:

- `Function.spec` is deprecated (removed in 1.6.0) in favour of the
  underscore-wrapped `Function._spec_`, whose `_FunctionSpec` dataclass has
  a `gpus` field (not `gpu`) and no `timeout` field at all.
- `Image.dockerfile_commands(...)` is a builder method that *appends* new
  Dockerfile lines and returns a new `Image` -- called with no arguments (as
  the brief's test did) it is a no-op that returns `self`, and even given
  arguments the resulting Dockerfile text is only assembled server-side
  during a real build. There is no local, network-free way to read back the
  commands baked into an already-built `Image`.
- `timeout` is likewise consumed into a protobuf sent to Modal's server when
  the function is created; it is not retained as a readable attribute on the
  local, undeployed `Function` object in this version.
- A decorated `@app.function` becomes a `modal.Function` wrapper, not the
  original callable, so `inspect.getsource()` on it directly raises
  `TypeError`. The raw function is reachable through `Function.get_raw_f()`
  (deprecated, removed in 1.6.0) or its non-deprecated equivalent
  `Function._raw_f_`.

So `modal_app.py` keeps `BAKE_COMMANDS` and `ANALYZE_PROFILE_TIMEOUT_SECONDS`
as module-level constants that are themselves passed into `.run_commands()`
and `@app.function(timeout=...)` -- the single source of truth for what gets
sent to Modal, and exactly what these tests inspect.
"""

import inspect

import modal_app
from rhythm.decode import MAX_UPLOAD_DURATION_SEC


def test_declares_the_expected_app_name() -> None:
    assert modal_app.app.name == "mixzen-rhythm", (
        f"app name is {modal_app.app.name!r}; Node spawns this service by the "
        "literal name 'mixzen-rhythm', so a rename here silently breaks the caller"
    )


def test_image_bakes_the_model_weights() -> None:
    """Cold starts must not download 1.7 GB of CLAP plus the beat_this
    checkpoint from a university file server on the first request."""
    commands = " ".join(modal_app.BAKE_COMMANDS)
    assert "load_checkpoint" in commands, (
        "the beat_this checkpoint is not baked into the image build commands, "
        "so a cold start would fetch it from a university file server"
    )
    assert "ClapModel" in commands, (
        "the CLAP weights are not baked into the image build commands, "
        "so a cold start would download 1.7 GB on the first request"
    )


def test_analysis_function_is_cpu_only() -> None:
    """Rhythm analysis is CPU work. Requesting a GPU here would multiply the
    cost of every upload for no benefit."""
    assert modal_app.analyze_profile._spec_.gpus is None, (
        "analyze_profile requests a GPU it does not need -- beat tracking and "
        "a 512-d embedding are CPU work, and a GPU multiplies the per-upload cost"
    )


def test_timeout_is_generous_enough_for_a_ten_minute_upload() -> None:
    assert modal_app.ANALYZE_PROFILE_TIMEOUT_SECONDS >= MAX_UPLOAD_DURATION_SEC, (
        f"timeout is {modal_app.ANALYZE_PROFILE_TIMEOUT_SECONDS}s, too short to "
        f"process the full {MAX_UPLOAD_DURATION_SEC}s (10 minute) upload the decoder accepts"
    )


def test_smoke_asserts_downbeats_are_a_subset_of_beats() -> None:
    source = inspect.getsource(modal_app.smoke._raw_f_)
    assert "issubset" in source or "subset" in source, (
        "smoke() no longer checks that downbeats are a subset of beats, so a "
        "broken beat_this stack could pass the in-container check unnoticed"
    )
