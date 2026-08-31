# mixZen Art Phase 1 (MVP Spine) Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Build the vertical slice that proves mixZen Art's core promise — upload or choose a musical rhythm, measure it, generate a song conditioned on it, verify the result against the rhythm it was supposed to follow, and play it back with its scorecard visible.

**Architecture:** A Turborepo monorepo with one Next.js 16 app that serves both the UI and the HTTP API, a shared platform-agnostic `packages/core` holding every business rule as pure functions, and two independently deployed Python services on Modal serverless GPU — `services/rhythm` (measure and name a rhythm) and `services/compose` (generate a song and verify it). Long GPU jobs never block a request: the route handler spawns a Modal call and returns a job id, Modal POSTs a signed webhook on completion, and the client polls with backoff.

**Tech Stack:** TypeScript · Next.js 16 (App Router) · React · Turborepo + pnpm · Zod 4 · Drizzle ORM 0.45.x · Supabase (Postgres + Auth + RLS + pgvector) · Cloudflare R2 · Vitest 4 · Playwright · Python 3.12 · uv · pytest 9 · beat_this · CLAP (`laion/larger_clap_music`) · ACE-Step 1.5 · Modal (Python + official Node SDK)

**Spec:** [`docs/superpowers/specs/2026-08-31-mixzen-art-mvp-spine-design.md`](../specs/2026-08-31-mixzen-art-mvp-spine-design.md) — revision 1.1. The plan argues from the spec; read both.

---

## Global Constraints

Every task's requirements implicitly include this section. Values are copied verbatim from the spec.

**Runtimes**
- Node **22** (`engines: node >=22.13`); pnpm **11.x**.
- Python **3.12** exactly — NumPy ≥ 2.5 requires ≥ 3.12, and ACE-Step 1.5 declares `>=3.11,<3.13`. 3.12 is the only version satisfying both.

**Licence constraints — these are hard blocks, not preferences**
- **madmom must never enter any image.** Its model files are CC BY-NC-SA 4.0 (non-commercial) and this product resells generated output in Phase 4. This is why `beat_this` is called with `dbn=False`: the DBN post-processor routes through madmom.
- **MERT, MuQ and AudioMAE are forbidden** — all CC-BY-NC. CLAP (`laion/larger_clap_music`, Apache-2.0) is the only commercially usable embedding model.
- **Never ship `ACE-Step/ACE-Step-v1.5-chinese-new-year-LoRA`** — it is `creativeml-openrail-m` (use-restricted), the only non-permissive artifact in the ACE-Step org.
- ACE-Step 1.5 code and all its checkpoints are MIT and ungated; `beat_this` is MIT for code *and* weights. Record `soxr` as LGPL-2.1 — fine for a hosted service, but the stack must not be described as wholly MIT.

**Service isolation**
- `services/rhythm` and `services/compose` **must never share a Modal image**. beat_this wants torch ~2.6; ACE-Step 1.5 pins `torch==2.10.0+cu128` from a custom index. Two images, two pins, enforced by a CI check (Task F2).

**Verification thresholds** (from `packages/core`, single source of truth)
- `tempoDeltaBpm` ≤ **2** · `downbeatPhaseMs` ≤ **30** · `grooveCosine` ≥ **0.80** · meter must match exactly.
- `BLEND_INITIAL` 0.5 · `BLEND_STEP` 0.15 · `BLEND_MAX` 0.85 · `MAX_GENERATION_ATTEMPTS` 3.
- Duration bounds **30–240 s**.
- `GROOVE_TICKS_PER_BEAT` 48 · `GROOVE_FINGERPRINT_LENGTH` 192 · `CLAP_EMBEDDING_DIM` 512.

**Data integrity**
- `analyzerVersion` (`rhythm@MAJOR.MINOR.PATCH`) and `modelVersion` (`acestep@<checkpoint>+<loraSlug|none>`) are written on **every** result row. Without them a regression cannot be attributed to a model and the eval harness is meaningless.
- Wire format is **camelCase in both languages** (Pydantic alias generator), so no snake_case translation layer exists anywhere.

**Testing**
- TDD throughout: the failing test precedes the implementation, always.
- **No GPU in CI.** Every automated test runs on free runners. GPU work is the eval harness and the calibration sweep, run manually.
- Synthesised ground truth (programmatic click tracks at known BPM/meter/swing) is the analyzer's test oracle.

**Known upstream hazards to defend against** (each documented at its task)
- ACE-Step v1's reference-strength parameter truncated the diffusion schedule; whether 1.5 shares this is **undocumented** — Task C2 measures it before any retry logic is written.
- ACE-Step 1.5 same-seed reproducibility has an open upstream fix; no UI may promise exact regeneration.
- `ClapProcessor` returns non-deterministic embeddings above 10 s; fixed-window chunking is mandatory.
- ACE-Step 1.5 skips the LM planner for `task_type="cover"` — use `text2music` with `reference_audio`.
- Next.js 16 renamed `middleware.ts` → `proxy.ts`; route-handler `context.params` is a Promise.
- Drizzle's docs install the unreleased `@rc` line, and its own vector-search example cannot use the HNSW index.
- Vitest 4 removed `vitest.workspace.ts`; `beat_this` has no upstream test CI.

---

## File Structure

```
mixzen-art/
├── package.json  pnpm-workspace.yaml  turbo.json  .gitignore  .nvmrc
├── pyproject.toml                  uv workspace root, members = ["services/*"]
├── uv.lock
├── apps/web/                       Next.js 16 App Router — UI *and* API
│   ├── app/(studio)/               studio page, song page
│   ├── app/api/                    rhythms · songs · jobs · taxonomy · webhooks · cron
│   ├── app/auth/confirm/           magic-link token-hash landing
│   ├── proxy.ts                    (Next 16 name for middleware)
│   ├── lib/supabase/ lib/db/ lib/modal.ts lib/r2.ts
│   ├── drizzle/ drizzle.config.ts
│   └── e2e/ playwright.config.ts
├── packages/core/                  JIT internal package — NO build step
│   ├── src/  schemas · taxonomy · languages · scorecard · blend · vector
│   │         tempo · idempotency · quota · errors      (+ colocated *.test.ts)
│   └── schema/                     generated JSON Schema — COMMITTED
├── packages/player/                platform-agnostic transport, waveform, beat grid
├── packages/ui/                    tokens + shared components
├── services/rhythm/                Python 3.12 · beat_this + CLAP · own torch pin
│   ├── rhythm/  decode beats meter groove embed classify zeroshot analyze
│   ├── train/   build_dataset train_head evaluate
│   ├── tests/   fixtures.py (synthetic ground truth) + test_*
│   └── modal_app.py
├── services/compose/               Python 3.12 · ACE-Step 1.5 · own torch pin
│   ├── compose/     params prompt lyrics generate verify loop
│   ├── calibration/ sweep_strength check_seed_repro
│   ├── tests/
│   └── modal_app.py
└── .github/workflows/ci.yml
```

**Why these boundaries.** `packages/core` holds every rule that both the API and the ML services must agree on, as pure functions — so the thresholds that decide whether a song ships exist in exactly one place and are unit-testable without a GPU, a database or a network. The two Python services are separate deployables because their torch pins are mutually exclusive, not merely for tidiness. `packages/player` takes its audio element by injection rather than importing the DOM, which is what makes Phase 5's mobile app cheap.

---

## Task Groups

| Group | Subject | Tasks |
|---|---|---|
| **A** | Foundations and the shared core package | A1–A6 |
| **B** | Rhythm analysis service | B1–B8 |
| **C** | Composition service (opens with the calibration spike) | C1–C6 |
| **D** | Database, storage and HTTP API | D1–D7 |
| **E** | Media player and studio UI | E1–E5 |
| **F** | Contract tests, CI, and the acceptance harness | F1–F5 |

Groups A and B are independent and may run in parallel. C depends on A and B. D depends on A. E depends on A and D. F depends on everything.

---
