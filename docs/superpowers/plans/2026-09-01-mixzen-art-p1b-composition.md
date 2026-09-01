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

*File structure, task groups and tasks follow once the API research lands — this plan is written against verified signatures, not remembered ones.*
