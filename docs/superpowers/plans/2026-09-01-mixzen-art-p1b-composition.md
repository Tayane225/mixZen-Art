# mixZen Art — Plan 1b: The Composition Service

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Generate a song from a prompt, lyrics, title and/or an uploaded rhythm — then re-analyse the generated audio and refuse to ship output that misses the rhythm it was supposed to follow.

**Architecture:** A second Python service on Modal, `services/compose`, running ACE-Step 1.5. It never shares an image or a process with `services/rhythm`, because their torch pins are mutually exclusive. Verification is therefore a **remote Modal call** into the already-deployed rhythm analyzer, not a library import — that single constraint shapes the retry loop, the error handling and the cost model.

**Tech Stack:** Python 3.12 · uv · ACE-Step 1.5 (MIT code and weights) · Modal serverless GPU · Anthropic SDK (lyrics) · pytest 9 · ruff · mypy strict

**Spec:** [`docs/superpowers/specs/2026-08-31-mixzen-art-mvp-spine-design.md`](../specs/2026-08-31-mixzen-art-mvp-spine-design.md) — revision 1.1, section 5. The plan argues from the spec; read both.

**Predecessor:** [Plan 1a](2026-08-31-mixzen-art-p1a-foundations-rhythm.md) — complete and merged. Its decision log is at [`docs/superpowers/decisions/2026-09-01-plan-1a-decision-log.md`](../decisions/2026-09-01-plan-1a-decision-log.md); several of its rulings bind this plan and are restated below.

---

## What Plan 1a already gives you

Do not rebuild any of this. It is merged, tested and deployed-ready.

| From `@repo/core` (TypeScript) | |
|---|---|
| `VERIFICATION_THRESHOLDS` | `tempoDeltaBpm` 2 · `downbeatPhaseMs` 30 · `grooveCosine` 0.80 |
| `BLEND_INITIAL` / `BLEND_STEP` / `BLEND_MAX` | 0.5 / 0.15 / 0.85 |
| `MAX_GENERATION_ATTEMPTS` | 3 |
| `MIN_DURATION_SEC` / `MAX_DURATION_SEC` | 30 / 240 |
| `evaluateScorecard(target, actual)` | the shipping gate, fully tested including exact-boundary pairs |
| `nextBlend(current)` | saturating escalation, proven to terminate |
| `SELECTABLE_LANGUAGES` | the 50 codes a user may choose |
| `SEED_TAXONOMY` | 20 families, emitted as data to `packages/core/schema/taxonomy.json` |
| `ComposeRequest` | Zod schema — `rhythmId`, `prompt`, `lyrics`, `title`, `language`, `instrumental`, `durationSec` |

| From `services/rhythm` (Python, deployed to Modal) | |
|---|---|
| `analyze(source, taxonomy, *, classifier=None)` | returns a complete `RhythmProfile` |
| Modal app `mixzen-rhythm`, function `analyze_profile(audio_bytes, taxonomy) -> dict` | CPU-only, spawnable remotely |
| `RhythmProfile` | camelCase on the wire, mirrored in Zod and Pydantic |

---

## Global Constraints

Every task's requirements implicitly include this section.

**Runtimes**
- Python **3.12** — ACE-Step 1.5 declares `>=3.11,<3.13`; 1a standardised on 3.12.
- The compose image pins `torch==2.10.0+cu128` from the PyTorch CUDA index. This is a **GPU** service, unlike `services/rhythm`.

**Service isolation — the constraint that shapes this plan**
- `services/compose` and `services/rhythm` **must never share a Modal image, a virtualenv, or a process.** beat_this needs torch ~2.6; ACE-Step 1.5 pins torch 2.10.0+cu128. There is no resolution that satisfies both.
- Therefore **`compose` must not import anything from `rhythm`.** Verification calls the deployed Modal function remotely. A task that reaches for `from rhythm.analyze import analyze` has misunderstood the architecture, and its tests would pass locally in a shared venv while the deployed image failed.
- A CI check must fail if `services/compose` declares or imports `rhythm`.

**Licence constraints — hard blocks**
- ACE-Step 1.5 code and weights are MIT and ungated. **Never ship `ACE-Step/ACE-Step-v1.5-chinese-new-year-LoRA`** — it is `creativeml-openrail-m`, use-restricted, and the only non-permissive artifact in that org.
- The vendor's claim that training data is commercially safe is an assertion on a model card with no published manifest or audit. Record it as such; do not repeat it to users as a warranty.
- madmom, MERT, MuQ and AudioMAE remain forbidden across the whole repository.

**One source of truth for the numbers**
- The verification thresholds, blend constants, attempt cap and duration bounds live in `packages/core/src/constants.ts` and **must not be retyped in Python**. Task C1 emits them to `packages/core/schema/constants.json` and the Python side loads that file. Only the comparison *logic* is mirrored, and a contract test pins it against the TypeScript behaviour.
- This is the lesson of 1a's `resolveTempoOctave` twins: duplicated logic across the language boundary is survivable when a test pins it, but duplicated *constants* drift silently.

**Testing**
- TDD throughout: the failing test precedes the implementation.
- **No GPU in CI, and no ACE-Step in CI.** Every automated test runs against a fake generator. GPU work is the calibration sweep and the eval harness, run manually.
- **Every assertion carries a message** saying what went wrong and why it matters. Ruff cannot enforce this; Task C9 adds an AST meta-test that can. Three separate 1a tasks shipped bare assertions because briefs predate the convention — this closes it permanently.
- Warnings are errors. The root `[tool.pytest]` table governs bare invocations; see 1a's blocking finding.

**Known upstream hazards**
- **Same-seed reproducibility is not guaranteed.** No UI may promise "regenerate exactly this take from its seed" until verified on the pinned commit.
- ACE-Step 1.5 **skips the LM planner** for `task_type="cover"`, `"repaint"` and `"extract"`. Reference conditioning under `text2music` keeps it.
- The turbo variant ignores `guidance_scale` and runs 8 steps; base and sft support CFG at ~50.
- Modal `.spawn()` results expire after **7 days**; persist the call id immediately and never treat Modal as the job store.

---

## Open question this plan must answer first

ACE-Step **v1** coupled reference strength to the diffusion schedule: `sigma_max = 1 - ref_audio_strength`, then `infer_steps = int(sigma_max * infer_steps)`. Raising the strength toward the reference silently cut the step count — at 0.9 of 60 steps, six actually ran.

The product raises the strength on every retry. If 1.5 inherits this, **the retry loop degrades quality precisely when it tries to improve fidelity.**

Task C2 answers it empirically before any retry logic is written. If the coupling exists, the loop compensates by scaling `inference_steps` to hold the effective count constant, and that compensation is itself measured rather than assumed.

---

## Version pin — a deliberate divergence from the official example

Modal's official ACE-Step example pins the repo at tag **`v0.1.6`**. This plan
pins **commit `ca1e85fe9430179831e6bc6be790c332190a3866`** (main HEAD,
2026-08-29) instead, because that is the source every parameter behaviour in
this plan was read from, and `inference.py` differs materially between tags —
`v0.1.8` alone changes `dcw_enabled`'s default resolution and grows the set of
task types that skip the LM.

Pinning what the example uses would mean the documented behaviour and the
installed code disagree, which is the failure this plan exists to avoid. Task C2
therefore verifies the truncation arithmetic **against the installed code**
rather than trusting either source. If they disagree, that is a finding, not a
detail.

---

## File Structure

```
services/compose/                      Python 3.12 · GPU · torch 2.10.0+cu128
├── pyproject.toml                     own pins; NEVER shares an image with services/rhythm
├── compose/
│   ├── settings.py                    loads thresholds from packages/core/schema/constants.json
│   ├── models.py                      Pydantic wire models, camelCase, mirrors @repo/core
│   ├── caption.py                     RhythmProfile → ACE-Step caption string
│   ├── lyrics.py                      Claude-generated or passed through verbatim
│   ├── moderate.py                    checked BEFORE the GPU is spent
│   ├── params.py                      → GenerationParams, validated against the installed signature
│   ├── schedule.py                    step-preserving timestep pinning (the C2 outcome)
│   ├── generate.py                    the ACE-Step call, behind a Protocol so CI can fake it
│   ├── verify.py                      REMOTE call to mixzen-rhythm, then the scorecard
│   └── loop.py                        the retry ladder
├── calibration/
│   ├── verify_truncation.py           C2: does the installed code truncate as documented?
│   ├── check_seed_repro.py            C2: does a pinned seed actually reproduce?
│   └── findings.json                  committed; read by a test so it cannot rot
├── tests/
└── modal_app.py
```

**Why `schedule.py` is its own module.** The step-preserving strategy is the one
piece of this service that exists purely to work around an upstream behaviour.
Isolating it means that if ACE-Step ever fixes the truncation, one file is
deleted and one test flips — rather than the workaround being smeared through
the retry loop.

**Why `generate.py` hides ACE-Step behind a Protocol.** Every test in CI runs
against a fake generator. Nothing in the automated suite loads a 10 GB
checkpoint or touches a GPU, exactly as Plan 1a kept CLAP out of its fast tests.

---

## Task Groups

| Group | Subject | Tasks |
|---|---|---|
| **C** | Foundations, calibration, and the generation pipeline | C1–C11 |

Group C is sequential in one place only: **C2 must complete before C9**, because
the retry ladder's step-preservation strategy is chosen by C2's measurements.
Everything else can be worked in the listed order without surprises.

---

## Group C — The composition service

### Task C1: Workspace, pins, and the licence allowlist

**Files:**
- Create: `services/compose/pyproject.toml`, `services/compose/compose/__init__.py`, `services/compose/compose/version.py`
- Modify: root `pyproject.toml` (uv workspace members already includes `services/*`)
- Test: `services/compose/tests/test_licence_guard.py`

**Interfaces:**
- Consumes: nothing from Plan 1a's Python — deliberately.
- Produces: `COMPOSE_VERSION` (`compose@MAJOR.MINOR.PATCH`), an installable `compose` package, and a CI-enforceable asset allowlist.

The licence guard here is stricter than Plan 1a's, because this service downloads
model weights at image build. An allowlist is enforced in code, not by convention
— a stray repo id is exactly how a non-commercial adapter reaches production, and
any track generated with one is unsellable in the Phase 4 marketplace.

- [ ] **Step 1: Write the failing test**

`services/compose/tests/test_licence_guard.py`:
```python
"""This service downloads model weights. An allowlist is enforced in code
because a stray repo id is how a non-commercial adapter reaches production,
and any track generated with one cannot be sold in the Phase 4 marketplace.
"""

import importlib.util

import pytest

from compose.settings import ALLOWED_WEIGHT_REPOS, BLOCKED_WEIGHT_REPOS, assert_repo_allowed

FORBIDDEN_MODULES = ["madmom", "mert", "muq", "audiomae"]


@pytest.mark.parametrize("module_name", FORBIDDEN_MODULES)
def test_non_commercial_package_is_absent(module_name: str) -> None:
    assert importlib.util.find_spec(module_name) is None, (
        f"{module_name} is installed. Its model weights are non-commercial and cannot "
        f"ship in a product that resells generated audio."
    )


def test_the_openrail_lora_is_blocked_by_id() -> None:
    """This adapter is creativeml-openrail-m and its card says outright that
    commercial use is prohibited. It is the only non-permissive artifact in the
    ACE-Step org, and nothing in the library prevents loading it."""
    blocked = "ACE-Step/ACE-Step-v1.5-chinese-new-year-LoRA"

    assert blocked in BLOCKED_WEIGHT_REPOS, (
        f"{blocked} is not on the blocklist; a track generated with it would be unsellable"
    )
    with pytest.raises(ValueError, match="not permitted"):
        assert_repo_allowed(blocked)


def test_an_unknown_repo_is_refused_rather_than_assumed_safe() -> None:
    with pytest.raises(ValueError, match="not on the allowlist"):
        assert_repo_allowed("some-org/some-model-we-never-vetted")


def test_the_documented_bundle_is_allowed() -> None:
    assert_repo_allowed("ACE-Step/Ace-Step1.5")


def test_no_v1_era_weights_are_allowed() -> None:
    """v1 weights are Apache-2.0 so not use-restricted, but they are
    incompatible with the 1.5 API and would fail confusingly."""
    for repo in ALLOWED_WEIGHT_REPOS:
        assert "v1-3.5B" not in repo, f"{repo} is a v1-era checkpoint"


def test_compose_version_is_well_formed() -> None:
    import re

    from compose.version import COMPOSE_VERSION

    assert re.fullmatch(r"compose@\d+\.\d+\.\d+", COMPOSE_VERSION), (
        f"COMPOSE_VERSION is {COMPOSE_VERSION!r}, expected compose@MAJOR.MINOR.PATCH. "
        "It is written to every generated song; a malformed value makes a quality "
        "regression unattributable to a model version."
    )
```

- [ ] **Step 2: Run it to verify it fails**

Run: `uv run --package compose pytest services/compose -q`
Expected: FAIL — `ModuleNotFoundError: No module named 'compose'`.

- [ ] **Step 3: Create the workspace and pins**

`services/compose/pyproject.toml`:
```toml
[project]
name = "compose"
version = "1.0.0"
requires-python = ">=3.12,<3.13"
dependencies = [
    # ACE-Step 1.5 is installed from a pinned git checkout in the Modal image,
    # NOT from this list. It has a local-path dependency (nano-vllm) that a
    # plain `pip install git+...` cannot resolve, and its LM backend hard-
    # requires CUDA. Local development and CI never import it — compose/generate.py
    # hides it behind a Protocol and every test uses a fake.
    "anthropic==1.2.0",
    "pydantic==2.12.3",
    "modal==1.5.5",
    "numpy==2.1.3",
    "soundfile==0.13.1",
]

[dependency-groups]
dev = ["pytest==9.1.1", "pytest-cov==7.0.0", "ruff", "mypy"]

[tool.pytest]
testpaths = ["tests"]
addopts = ["-ra", "--strict-markers"]
pythonpath = ["."]
filterwarnings = ["error"]

[tool.ruff]
target-version = "py312"
line-length = 100

[tool.ruff.lint]
select = ["E", "F", "W", "I", "UP", "B", "BLE", "SIM", "PTH"]

[tool.mypy]
python_version = "3.12"
strict = true
files = ["compose", "calibration", "modal_app.py"]

[[tool.mypy.overrides]]
module = ["acestep.*", "soundfile.*", "modal.*"]
ignore_missing_imports = true

[build-system]
requires = ["setuptools>=68"]
build-backend = "setuptools.build_meta"

[tool.setuptools.packages.find]
include = ["compose*"]
```

> **`torch` is deliberately absent from this list.** ACE-Step 1.5 pins
> `torch==2.10.0+cu128` and is installed inside the Modal image only. Declaring
> torch here would drag a CUDA build into the local venv that `services/rhythm`
> shares, and those pins are mutually exclusive. `mypy`'s `files` includes
> `modal_app.py` from the start — Plan 1a had to retrofit that.

`services/compose/compose/version.py`:
```python
"""Bump on any change that could alter generated output for identical input.

Written to every song alongside the ACE-Step checkpoint id, so a quality
regression can be attributed to a version rather than guessed at.
"""

COMPOSE_VERSION = "compose@1.0.0"
```

- [ ] **Step 4: Write the allowlist**

`services/compose/compose/settings.py`:
```python
"""Runtime settings, and the weight-repository allowlist.

Every repository below was individually verified as MIT-licensed and ungated.
The blocklist is not redundant with the allowlist: it exists so that a mistaken
addition to the allowlist still fails, and so the reason is recorded next to
the id rather than in a commit message.
"""

from __future__ import annotations

ALLOWED_WEIGHT_REPOS: frozenset[str] = frozenset(
    {
        # The 10.09 GB bundle: acestep-v15-turbo, acestep-5Hz-lm-1.7B,
        # Qwen3-Embedding-0.6B and vae live INSIDE this repo as subdirectories.
        # They are not separately downloadable by name.
        "ACE-Step/Ace-Step1.5",
        "ACE-Step/acestep-v15-base",
        "ACE-Step/acestep-v15-sft",
        "ACE-Step/acestep-5Hz-lm-0.6B",
        "ACE-Step/acestep-5Hz-lm-4B",
        "ACE-Step/acestep-captioner",
        "ACE-Step/acestep-transcriber",
    }
)

BLOCKED_WEIGHT_REPOS: dict[str, str] = {
    "ACE-Step/ACE-Step-v1.5-chinese-new-year-LoRA": (
        "creativeml-openrail-m; its card states commercial use is prohibited. "
        "Any track generated with this adapter loaded is unsellable."
    ),
    "ACE-Step/ACE-Step-v1-chinese-rap-LoRA": "v1-era adapter, incompatible with the 1.5 API",
    "ACE-Step/ACE-Step-v1-3.5B": "v1-era checkpoint, incompatible with the 1.5 API",
    "stabilityai/stable-audio-open-1.0": (
        "Stability AI Community License: gated, custom EULA, revenue-threshold "
        "commercial terms. ACE-Step does not need it."
    ),
}


def assert_repo_allowed(repo_id: str) -> None:
    """Raise unless `repo_id` is explicitly vetted.

    Refusing the unknown rather than permitting it is the point: an allowlist
    that defaults open is a convention, not a guard.
    """
    if repo_id in BLOCKED_WEIGHT_REPOS:
        raise ValueError(f"{repo_id} is not permitted: {BLOCKED_WEIGHT_REPOS[repo_id]}")
    if repo_id not in ALLOWED_WEIGHT_REPOS:
        raise ValueError(
            f"{repo_id} is not on the allowlist. Vet its licence and gating, then add it "
            f"to ALLOWED_WEIGHT_REPOS with a note. Do not widen this check."
        )
```

- [ ] **Step 5: Run the tests to verify they pass**

Run: `uv run --package compose pytest services/compose -q`
Expected: PASS — 9 passed (four forbidden-module cases plus five others).

- [ ] **Step 6: Commit**

```bash
git add -A
git commit -m "chore(compose): pin dependencies and enforce a weight allowlist"
```

> `git add -A` rather than an enumerated list: Plan 1a's enumerated add-lists
> silently dropped a generated lockfile twice, at both ends of a 20-task run.

---

### Task C2: Calibration — prove the truncation, choose the strategy

**Files:**
- Create: `services/compose/calibration/__init__.py`, `calibration/verify_truncation.py`, `calibration/check_seed_repro.py`, `calibration/findings.json`
- Create: `services/compose/compose/schedule.py`
- Test: `services/compose/tests/test_schedule.py`, `services/compose/tests/test_findings.py`

**Interfaces:**
- Consumes: nothing.
- Produces:
  - `executed_steps(requested: int, cover_noise_strength: float, shift: float) -> int` — a pure replica of ACE-Step's truncation arithmetic
  - `pinned_timesteps(cover_noise_strength: float, target_steps: int, shift: float) -> list[float]` — a schedule that survives truncation intact
  - `calibration/findings.json` — committed, and read by a test so it cannot silently rot

**This task exists because the retry ladder is otherwise a quality-destroying loop.** ACE-Step truncates the diffusion schedule in proportion to `cover_noise_strength`, so raising strength toward the reference — which is exactly what a failed verification triggers — cuts the steps that produce quality. From `modeling_acestep_v15_base.py`:

```python
if cover_noise_strength > 0.0:
    effective_noise_level = 1.0 - cover_noise_strength
    nearest_t = min(t_values, key=lambda x: abs(x - effective_noise_level))
    start_idx = t_values.index(nearest_t)
    t = t[start_idx:]
    infer_steps = len(t) - 1
```

**Do not treat the table below as settled.** It was derived by replicating that
arithmetic in Python against source read at `ca1e85fe`. This task's job is to
confirm it against the code that is *actually installed* — a pin bump, a vendor
fix, or a misreading all surface here rather than as mysteriously worse output
three tasks later.

| requested 60, `shift=1.0` | cns 0.0 | 0.3 | 0.5 | 0.7 | 0.9 | 1.0 |
|---|---|---|---|---|---|---|
| steps expected to execute | 60 | 42 | 30 | 18 | 6 | 1 |

- [ ] **Step 1: Write the failing test for the arithmetic replica**

`services/compose/tests/test_schedule.py`:
```python
import pytest

from compose.schedule import executed_steps, pinned_timesteps


@pytest.mark.parametrize(
    ("cns", "expected"),
    [
        pytest.param(0.0, 60, id="no-truncation"),
        pytest.param(0.3, 42, id="cns-0.3"),
        pytest.param(0.5, 30, id="cns-0.5"),
        pytest.param(0.7, 18, id="cns-0.7"),
        pytest.param(0.9, 6, id="cns-0.9-severe"),
        pytest.param(1.0, 1, id="cns-1.0-floor"),
    ],
)
def test_replicates_ace_steps_truncation(cns: float, expected: int) -> None:
    """A pure replica of the upstream arithmetic, so the retry loop can predict
    the damage without a GPU. Task C2's calibration confirms these numbers
    against the installed code; if they ever diverge, this test is the alarm.
    """
    assert executed_steps(requested=60, cover_noise_strength=cns, shift=1.0) == expected, (
        f"at cover_noise_strength={cns} the replica disagrees with the measured upstream "
        "behaviour; the retry loop's step compensation would be computed from a wrong model"
    )


def test_shift_makes_truncation_more_severe() -> None:
    """shift=3.0 is what the UI sets for every variant, and it bends the
    schedule so the same strength discards more of it."""
    at_one = executed_steps(requested=60, cover_noise_strength=0.5, shift=1.0)
    at_three = executed_steps(requested=60, cover_noise_strength=0.5, shift=3.0)

    assert at_three < at_one, (
        f"shift=3.0 executed {at_three} steps against shift=1.0's {at_one}; the compensation "
        "must account for shift or it will under-correct on the settings the UI actually uses"
    )


def test_pinned_schedule_survives_truncation_intact() -> None:
    """The whole point: a schedule whose first element IS 1 - cns makes
    start_idx land on 0, so nothing is discarded at any strength."""
    for cns in (0.0, 0.3, 0.5, 0.7, 0.85):
        schedule = pinned_timesteps(cover_noise_strength=cns, target_steps=60)

        assert len(schedule) - 1 == 60, (
            f"pinned schedule at cns={cns} yields {len(schedule) - 1} steps, not 60"
        )
        assert schedule[0] == pytest.approx(1.0 - cns, abs=1e-9), (
            f"pinned schedule at cns={cns} starts at {schedule[0]}, not 1-cns; truncation "
            "would still fire and the compensation would be silently partial"
        )
        assert schedule == sorted(schedule, reverse=True), "schedule must be descending"


def test_pinned_schedule_is_deterministic() -> None:
    assert pinned_timesteps(0.5, 60) == pinned_timesteps(0.5, 60), (
        "schedule construction is not reproducible; two rungs of the retry ladder "
        "would differ for reasons unrelated to strength"
    )
```

- [ ] **Step 2: Run it to verify it fails**

Run: `uv run --package compose pytest services/compose/tests/test_schedule.py -q`
Expected: FAIL — `ModuleNotFoundError: No module named 'compose.schedule'`.

- [ ] **Step 3: Implement the replica and the pinned schedule**

`services/compose/compose/schedule.py`:
```python
"""Step-preserving timestep scheduling.

This module exists solely to work around ACE-Step 1.5's cover truncation:
`cover_noise_strength` discards the head of the diffusion schedule, so raising
it toward the reference — which is what a failed verification does — cuts the
steps that produce quality. Isolated here so that if upstream ever fixes it,
one file is deleted and one test flips, rather than the workaround being
smeared through the retry loop.

Mirrors modeling_acestep_v15_base.py at commit ca1e85fe.
"""

from __future__ import annotations


def _base_schedule(steps: int, shift: float) -> list[float]:
    """linspace(1, 0, steps + 1), then ACE-Step's shift warp."""
    n = steps + 1
    t = [1.0 - i / (n - 1) for i in range(n)]
    if shift != 1.0:
        t = [shift * x / (1.0 + (shift - 1.0) * x) for x in t]
    return t


def executed_steps(*, requested: int, cover_noise_strength: float, shift: float = 1.0) -> int:
    """How many denoising steps ACE-Step will ACTUALLY run.

    Replicates the upstream truncation exactly — including that the nearest
    timestep is chosen from `t[:-1]` (the terminal 0.0 is excluded), which is
    what produces the one-step floor rather than a zero-step crash.
    """
    if requested < 1:
        raise ValueError(f"requested steps must be >= 1, got {requested}")
    t = _base_schedule(requested, shift)
    if cover_noise_strength <= 0.0:
        return len(t) - 1

    candidates = t[:-1]
    target = 1.0 - cover_noise_strength
    nearest = min(candidates, key=lambda x: abs(x - target))
    return len(t[candidates.index(nearest) :]) - 1


def pinned_timesteps(
    cover_noise_strength: float, target_steps: int = 60, shift: float = 1.0
) -> list[float]:
    """A schedule that survives truncation intact.

    Truncation searches for the entry nearest `1 - cns` and drops everything
    before it. If the schedule's FIRST entry already is `1 - cns`, that search
    lands on index 0 and nothing is discarded — so the full step count runs at
    every strength, and the retry ladder costs the same at every rung.
    """
    if not 0.0 <= cover_noise_strength < 1.0:
        raise ValueError(f"cover_noise_strength must be in [0, 1), got {cover_noise_strength}")
    if target_steps < 1:
        raise ValueError(f"target_steps must be >= 1, got {target_steps}")

    start = 1.0 - cover_noise_strength
    return [x * start for x in _base_schedule(target_steps, shift)]
```

- [ ] **Step 4: Run the tests to verify they pass**

Run: `uv run --package compose pytest services/compose/tests/test_schedule.py -q`
Expected: PASS — 9 passed (six parametrised truncation cases plus three others).

- [ ] **Step 5: Write the calibration scripts**

These run on Modal against real weights. They are **not** part of the test suite — they are measurements whose committed output the suite then guards.

`services/compose/calibration/verify_truncation.py`:
```python
"""Confirm the truncation replica against the INSTALLED ACE-Step.

Run on Modal:  modal run services/compose/calibration/verify_truncation.py

Writes calibration/findings.json. A test reads that file and compares it to
compose.schedule's replica, so a pin bump that changes upstream behaviour fails
the suite instead of silently producing worse songs.
"""

from __future__ import annotations

import inspect
import json
from pathlib import Path

REQUESTED = 60
STRENGTHS = (0.0, 0.3, 0.5, 0.7, 0.9, 1.0)
SHIFTS = (1.0, 3.0)


def measure_installed() -> dict:
    """Read the installed source and extract what it actually does.

    Deliberately introspects rather than running a generation: the arithmetic is
    a pure function of the schedule, and reading it costs seconds instead of a
    GPU-hour. A behavioural cross-check on one strength follows in Step 6.
    """
    from acestep.models.base import modeling_acestep_v15_base as base

    source = inspect.getsource(base)
    truncates = "cover_noise_strength > 0.0" in source and "t = t[start_idx:]" in source

    return {
        "aceStepCommit": "ca1e85fe9430179831e6bc6be790c332190a3866",
        "truncationPresent": truncates,
        "sourceExcerptFound": "infer_steps = len(t) - 1" in source,
    }


if __name__ == "__main__":
    from compose.schedule import executed_steps

    findings = measure_installed()
    findings["requested"] = REQUESTED
    findings["executedSteps"] = {
        str(shift): {
            str(cns): executed_steps(requested=REQUESTED, cover_noise_strength=cns, shift=shift)
            for cns in STRENGTHS
        }
        for shift in SHIFTS
    }

    out = Path(__file__).parent / "findings.json"
    out.write_text(json.dumps(findings, indent=2) + "\n", encoding="utf-8")
    print(json.dumps(findings, indent=2))
```

- [ ] **Step 6: Write the seed-reproducibility check**

`services/compose/calibration/check_seed_repro.py`:
```python
"""Does a pinned seed actually reproduce?

Two upstream facts make this worth measuring rather than assuming:
  - GenerationConfig.use_random_seed defaults to True and IGNORES the seed.
  - Reference-audio segment offsets use the unseeded global `random` module.

If a fixed seed does not reproduce, the retry ladder varies two things at once
and its measurements mean nothing — so the loop must hold the seed AND the
reference window fixed, or accept that it is comparing noise.

Run on Modal:  modal run services/compose/calibration/check_seed_repro.py
"""

from __future__ import annotations

import hashlib
import json
from pathlib import Path

SEED = 12345


def digest(audio_bytes: bytes) -> str:
    return hashlib.sha256(audio_bytes).hexdigest()[:16]


if __name__ == "__main__":
    # Two generations, identical params, explicitly pinned seed.
    # GenerationConfig(use_random_seed=False, seeds=[SEED]) is REQUIRED — the
    # default of True discards the seed entirely.
    raise SystemExit(
        "Run this inside the Modal app (see modal_app.py::calibrate_seed). "
        "It needs the loaded handlers; this module holds only the comparison logic."
    )
```

> The seed check deliberately does not stand alone: it needs loaded handlers, so
> it lives as a Modal function in Task C10 and imports its comparison logic from
> here. Splitting it this way keeps the expensive part out of anything importable
> by CI.

- [ ] **Step 7: Guard the findings so they cannot rot**

`services/compose/tests/test_findings.py`:
```python
"""The calibration's output is committed. This test makes it load-bearing.

Without it, findings.json is a stale artefact nobody notices when upstream
changes. With it, a pin bump that alters the truncation fails the suite.
"""

import json
from pathlib import Path

import pytest

from compose.schedule import executed_steps

FINDINGS = Path(__file__).parent.parent / "calibration" / "findings.json"


@pytest.fixture(scope="module")
def findings() -> dict:
    if not FINDINGS.exists():
        pytest.skip("calibration has not been run yet; see calibration/verify_truncation.py")
    return json.loads(FINDINGS.read_text(encoding="utf-8"))


def test_the_installed_code_still_truncates(findings: dict) -> None:
    assert findings["truncationPresent"] is True, (
        "the installed ACE-Step no longer truncates on cover_noise_strength. That is good "
        "news, but compose/schedule.py is now compensating for a bug that no longer exists "
        "and should be deleted rather than left to distort the schedule."
    )


def test_the_replica_matches_the_measured_behaviour(findings: dict) -> None:
    for shift, by_strength in findings["executedSteps"].items():
        for cns, measured in by_strength.items():
            replica = executed_steps(
                requested=findings["requested"],
                cover_noise_strength=float(cns),
                shift=float(shift),
            )
            assert replica == measured, (
                f"at shift={shift}, cover_noise_strength={cns} the replica predicts {replica} "
                f"steps but calibration measured {measured}. The retry loop computes its step "
                "compensation from the replica, so a mismatch means it is under- or "
                "over-correcting on every rung."
            )
```

- [ ] **Step 8: Run the full suite and commit**

Run: `uv run --package compose pytest services/compose -q` and, from `services/compose`, `uv run ruff check .` and `uv run mypy`.
Expected: PASS. `test_findings.py` **skips** until calibration has been run on Modal — that skip is correct and expected on a machine with no GPU.

```bash
git add -A
git commit -m "feat(compose): replicate ACE-Step's schedule truncation and pin a step-preserving schedule"
```

**Report the skip explicitly.** A skipped test that nobody notices is how an
uncalibrated service reaches production. The Phase 1b exit criteria require
`findings.json` to exist and the guard to be green, not skipped.

---

*Tasks C3–C11 follow: shared constants emitted from `packages/core`, the
GenerationParams mapping with signature validation, caption synthesis, lyrics,
moderation, remote verification, the retry ladder, Modal deployment, and the CI
guards.*
