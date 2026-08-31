# mixZen Art — Plan 1a: Foundations and the Rhythm Engine

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Build the shared TypeScript core and a working, tested rhythm analysis service that measures any audio (tempo, meter, downbeats, groove) and names it against a 20-family world-rhythm taxonomy, deployed to Modal.

**Architecture:** A Turborepo monorepo whose `packages/core` holds every business rule as pure, dependency-free functions — so the thresholds that later decide whether a song ships live in exactly one place and are testable without a GPU, a database or a network. `services/rhythm` is an independently deployed Python 3.12 service on Modal that never shares an image with the composition service, because their torch pins are mutually exclusive.

**Tech Stack:** TypeScript · Turborepo + pnpm · Zod 4 · Vitest 4 · Python 3.12 · uv · pytest 9 · beat_this · CLAP (`laion/larger_clap_music`) · librosa · Modal

**Spec:** [`docs/superpowers/specs/2026-08-31-mixzen-art-mvp-spine-design.md`](../specs/2026-08-31-mixzen-art-mvp-spine-design.md) — revision 1.1. The plan argues from the spec; read both.

**Plan set.** Phase 1 is split into three plans, each producing working, testable software on its own:

| Plan | Subject | Status |
|---|---|---|
| **1a** | **Foundations + rhythm engine** (this document) | ready |
| 1b | Composition service: ACE-Step 1.5, calibration, verify loop | to be written |
| 1c | App surface: database, API, player, studio UI, CI, acceptance harness | to be written |

Plan 1a is independently valuable: at its end you can hand the service an audio file and get back a complete, versioned `RhythmProfile`, with the classifier's accuracy measured by a committed eval report.

---

## Global Constraints

Every task's requirements implicitly include this section. Values are copied verbatim from the spec.

**Runtimes**
- Node **22** (`engines: node >=22.13`); pnpm **11.x**.
- Python **3.12** exactly — NumPy ≥ 2.5 requires ≥ 3.12, and ACE-Step 1.5 declares `>=3.11,<3.13`. 3.12 is the only version satisfying both.

**Licence constraints — hard blocks, not preferences**
- **madmom must never enter any image.** Its model files are CC BY-NC-SA 4.0 (non-commercial) and this product resells generated output in Phase 4. This is why `beat_this` is always called with `dbn=False`: the DBN post-processor routes through madmom. Task B1 adds a CI guard.
- **MERT, MuQ and AudioMAE are forbidden** — all CC-BY-NC. CLAP (`laion/larger_clap_music`, Apache-2.0) is the only commercially usable embedding model.
- `beat_this` is MIT for code *and* weights. `soxr` is LGPL-2.1 — fine for a hosted service, but the stack must not be described as wholly MIT.

**Service isolation**
- `services/rhythm` and `services/compose` **must never share a Modal image**. beat_this wants torch ~2.6; ACE-Step 1.5 pins `torch==2.10.0+cu128` from a custom index.

**Canonical naming** — binding across all three plans. Every symbol below has exactly one spelling; a second spelling is a bug.

| Concept | Canonical | Never |
|---|---|---|
| Workspace scope | `@repo/core`, `@repo/player`, `@repo/ui` | `@mixzen/*` |
| Internal imports | `#schemas.ts` subpath imports | TS `paths`, relative `../` |
| The 51 upstream codes, verbatim | `ACE_STEP_VOCAL_LANGUAGES` / `ACESTEP_VOCAL_LANGUAGES` | `VALID_LANGUAGES` |
| The 50 a user may pick | `SELECTABLE_LANGUAGES` (both languages) | `VALID_LANGUAGES` |
| Request language field | `language` | `vocalLanguage` |
| Reference-audio strength on a candidate | `blend` | `audioCoverStrength` |
| Cosine helper | `cosineSimilarity` / `cosine_similarity` | `cosine` |
| Webhook result key | `result` | `profile`, `data` |
| Modal result TTL | `MODAL_RESULT_TTL_SEC = 604_800` | `RESULT_EXPIRY_DAYS` |

`VALID_LANGUAGES` is retired deliberately: upstream's own `VALID_LANGUAGES` is the **51**-entry list *including* the `unknown` sentinel, so reusing that name for the 50-entry selectable list would make a contract test diff against upstream silently wrong. `unknown` must never be offered in a UI.

**Verification thresholds** (defined once in `@repo/core`, consumed everywhere)
- `tempoDeltaBpm` ≤ **2** (signed value stored, magnitude compared) · `downbeatPhaseMs` ≤ **30** (unsigned) · `grooveCosine` ≥ **0.80** · meter must match exactly.
- `BLEND_INITIAL` 0.5 · `BLEND_STEP` 0.15 · `BLEND_MAX` 0.85 · `MAX_GENERATION_ATTEMPTS` 3.
- Duration bounds **30–240 s**. `GROOVE_TICKS_PER_BEAT` 48 · `GROOVE_FINGERPRINT_LENGTH` 192 · `CLAP_EMBEDDING_DIM` 512.

**Data integrity**
- `analyzerVersion` (`rhythm@MAJOR.MINOR.PATCH`) is written on **every** analysis result. Without it a regression cannot be attributed to a model version and the eval harness is meaningless. Bump it on any change that could alter output for identical input.
- Wire format is **camelCase in both languages** (Pydantic alias generator). No snake_case translation layer exists anywhere.

**Testing**
- TDD throughout: the failing test precedes the implementation, always.
- **No GPU in CI.** Synthesised ground truth — programmatic click tracks at known BPM, meter and swing — is the analyzer's test oracle, because its labels are correct by construction and carry no rights encumbrance.

**Known upstream hazards defended against in this plan**
- `ClapProcessor` returns *non-deterministic* embeddings above 10 s (Task B8).
- The processor kwarg is `audio=`, not the `audios=` shown in stale model cards; `get_audio_features()` returns an output object, not a bare tensor (Task B8).
- `beat_this` has **no upstream test CI** — no Python-version matrix, no NumPy 2 job. Every transitive dependency is pinned explicitly and gated by a smoke test (Tasks B1, B11).
- Vitest 4 removed `vitest.workspace.ts`; config lives in per-package files (Task A2).

---

## File Structure (this plan's scope)

```
mixzen-art/
├── package.json  pnpm-workspace.yaml  turbo.json  .gitignore  .nvmrc
├── pyproject.toml                     uv workspace root, members = ["services/*"]
├── packages/core/                     JIT internal package — NO build step
│   ├── package.json  tsconfig.json  vitest.config.ts
│   ├── src/
│   │   ├── constants.ts               thresholds, blend, bounds, dimensions
│   │   ├── errors.ts                  QuotaExceededError, ValidationError
│   │   ├── vector.ts                  cosineSimilarity
│   │   ├── tempo.ts                   resolveTempoOctave
│   │   ├── scorecard.ts               evaluateScorecard
│   │   ├── blend.ts                   nextBlend
│   │   ├── idempotency.ts             buildIdempotencyKey
│   │   ├── quota.ts                   assertWithinQuota
│   │   ├── languages.ts               ACE_STEP_VOCAL_LANGUAGES, SELECTABLE_LANGUAGES
│   │   ├── taxonomy.ts                SEED_TAXONOMY — 20 families
│   │   ├── schemas.ts                 all Zod schemas
│   │   ├── index.ts                   barrel
│   │   └── *.test.ts                  colocated vitest specs
│   ├── schema/                        generated JSON Schema — COMMITTED
│   └── scripts/emit-schema.ts
└── services/rhythm/                   Python 3.12 · own torch pin
    ├── pyproject.toml
    ├── rhythm/
    │   ├── version.py                 ANALYZER_VERSION
    │   ├── models.py                  Pydantic mirrors + shared constants
    │   ├── decode.py                  audio → mono float32 at a target rate
    │   ├── beats.py                   beat_this → beats, downbeats
    │   ├── tempo.py                   tempo + octave-error correction
    │   ├── meter.py                   meter from downbeat spacing
    │   ├── groove.py                  fingerprint, swing, syncopation
    │   ├── embed.py                   CLAP, deterministically chunked
    │   ├── classify.py                MLP head over [embedding ⊕ features]
    │   ├── zeroshot.py                CLAP text-audio fallback
    │   └── analyze.py                 composes everything → RhythmProfile
    ├── train/  build_dataset.py  train_head.py  evaluate.py
    ├── tests/  fixtures.py  test_*.py
    └── modal_app.py
```

**Why these boundaries.** Each `rhythm/` module owns one measurement and can be tested against synthetic audio in isolation; `analyze.py` is the only file that knows the order they run in. `models.py` is the single definition of the shared constants and the Pydantic mirrors — no other module may redefine `GROOVE_FINGERPRINT_LENGTH` or `CLAP_EMBEDDING_DIM`, because two definitions will drift.

---

## Group A — Foundations and the shared core

### Task A1: Monorepo scaffolding and the core package skeleton

**Files:**
- Create: `package.json`, `pnpm-workspace.yaml`, `turbo.json`, `.nvmrc`, `.gitignore`
- Create: `packages/core/package.json`, `packages/core/tsconfig.json`, `tsconfig.base.json`

**Interfaces:**
- Consumes: nothing — this is the root task.
- Produces: a workspace where `pnpm --filter @repo/core <script>` resolves, and `packages/core` is importable as `@repo/core` with **no build step** (Just-in-Time internal package).

- [ ] **Step 1: Create the workspace manifests**

`package.json`:
```json
{
  "name": "mixzen-art",
  "private": true,
  "packageManager": "pnpm@11.24.0",
  "engines": { "node": ">=22.13" },
  "scripts": {
    "check-types": "turbo run check-types",
    "test": "turbo run test",
    "lint": "turbo run lint"
  },
  "devDependencies": {
    "turbo": "2.10.12",
    "typescript": "5.9.2"
  }
}
```

`pnpm-workspace.yaml`:
```yaml
packages:
  - "apps/*"
  - "packages/*"
```

`.nvmrc`:
```
22
```

> TypeScript is pinned to **5.9.2**, not the 7.x `latest`. TypeScript 7 is the Go native port and ships **no programmatic API**, and `typescript-eslint` declares a peer range of `>=4.8.4 <6.1.0` and crashes on load against it. Staying on 5.9 keeps type-aware linting available; revisit when `typescript-eslint` supports 7.

- [ ] **Step 2: Create `turbo.json`**

```json
{
  "$schema": "https://turborepo.dev/schema.json",
  "tasks": {
    "topo": { "dependsOn": ["^topo"] },
    "check-types": { "dependsOn": ["topo"] },
    "lint": { "dependsOn": ["topo"] },
    "test": { "dependsOn": ["topo"], "outputs": ["coverage/**"] },
    "schema:emit": { "outputs": ["schema/**"] }
  }
}
```

> The key is `tasks`, not `pipeline` — `pipeline` was renamed in Turborepo 2 and the schema host is now `turborepo.dev`. The `topo` "transit node" makes `check-types` and `lint` parallelise while still invalidating when an internal dependency changes.

- [ ] **Step 3: Create the core package as a Just-in-Time package**

`packages/core/package.json`:
```json
{
  "name": "@repo/core",
  "version": "0.0.0",
  "private": true,
  "type": "module",
  "exports": { "./*": "./src/*" },
  "imports": { "#*": "./src/*" },
  "scripts": {
    "check-types": "tsc --noEmit",
    "test": "vitest run",
    "schema:emit": "tsx scripts/emit-schema.ts"
  },
  "dependencies": { "zod": "4.5.4" },
  "devDependencies": {
    "typescript": "5.9.2",
    "vitest": "4.1.11",
    "tsx": "4.20.3"
  }
}
```

> No `build` script and no `dist` — this is a JIT package, so consumers transpile the TypeScript directly. Node **subpath imports** (`#*`) replace TS `paths`, which Turborepo now recommends because they work at runtime as well as at type-check time.

`tsconfig.base.json`:
```json
{
  "compilerOptions": {
    "target": "ES2022",
    "module": "nodenext",
    "moduleResolution": "nodenext",
    "strict": true,
    "noUncheckedIndexedAccess": true,
    "verbatimModuleSyntax": true,
    "skipLibCheck": true,
    "noEmit": true
  }
}
```

`packages/core/tsconfig.json`:
```json
{
  "extends": "../../tsconfig.base.json",
  "include": ["src/**/*.ts", "scripts/**/*.ts"]
}
```

- [ ] **Step 4: Create `.gitignore`**

```gitignore
node_modules/
.turbo/
dist/
coverage/
.next/
*.tsbuildinfo
__pycache__/
.venv/
.pytest_cache/
.env
.env.local
```

- [ ] **Step 5: Verify the workspace resolves**

Run:
```bash
pnpm install && pnpm turbo run check-types
```
Expected: install succeeds, `@repo/core` is listed as a workspace project, and `check-types` passes with no source files yet (`tsc --noEmit` on an empty `include` is a no-op success).

- [ ] **Step 6: Commit**

```bash
git add package.json pnpm-workspace.yaml turbo.json .nvmrc .gitignore tsconfig.base.json packages/core
git commit -m "chore: scaffold turborepo workspace and @repo/core package"
```

---

### Task A2: Vitest 4 configuration

**Files:**
- Create: `packages/core/vitest.config.ts`, `packages/core/src/smoke.test.ts`

**Interfaces:**
- Consumes: `@repo/core` package from A1.
- Produces: `pnpm --filter @repo/core test` runs Vitest and is cacheable by Turborepo.

- [ ] **Step 1: Write the failing test**

`packages/core/src/smoke.test.ts`:
```ts
import { describe, expect, it } from 'vitest';

describe('test harness', () => {
  it('runs', () => {
    expect(1 + 1).toBe(2);
  });
});
```

- [ ] **Step 2: Run it to verify it fails**

Run: `pnpm --filter @repo/core test`
Expected: FAIL — `vitest: command not found` or `Cannot find module 'vitest'`, because dependencies are not installed yet.

- [ ] **Step 3: Add the config and install**

`packages/core/vitest.config.ts`:
```ts
import { defineConfig } from 'vitest/config';

export default defineConfig({
  test: {
    include: ['src/**/*.test.ts'],
    environment: 'node',
  },
});
```

> Vitest 4 **removed** the `workspace` option and `vitest.workspace.ts` entirely. Each package carries its own config and its own `test` script, which is also what lets Turborepo cache the runs per package.

Run: `pnpm install`

- [ ] **Step 4: Run the test to verify it passes**

Run: `pnpm --filter @repo/core test`
Expected: PASS — `1 passed (1)`.

- [ ] **Step 5: Commit**

```bash
git add packages/core/vitest.config.ts packages/core/src/smoke.test.ts packages/core/package.json pnpm-lock.yaml
git commit -m "chore: configure vitest 4 for @repo/core"
```

---

### Task A3: Constants and the cosine similarity helper

**Files:**
- Create: `packages/core/src/constants.ts`, `packages/core/src/vector.ts`
- Test: `packages/core/src/vector.test.ts`

**Interfaces:**
- Consumes: the test harness from A2.
- Produces:
  - `GROOVE_TICKS_PER_BEAT = 48`, `GROOVE_FINGERPRINT_LENGTH = 192`, `CLAP_EMBEDDING_DIM = 512`, `VERIFICATION_THRESHOLDS`, `BLEND_INITIAL`, `BLEND_STEP`, `BLEND_MAX`, `MAX_GENERATION_ATTEMPTS`, `MIN_DURATION_SEC`, `MAX_DURATION_SEC`, `MODAL_RESULT_TTL_SEC`
  - `cosineSimilarity(a: readonly number[], b: readonly number[]): number`

- [ ] **Step 1: Write the failing test**

`packages/core/src/vector.test.ts`:
```ts
import { describe, expect, it } from 'vitest';
import { cosineSimilarity } from '#vector.ts';

describe('cosineSimilarity', () => {
  it('returns 1 for identical vectors', () => {
    expect(cosineSimilarity([1, 2, 3], [1, 2, 3])).toBeCloseTo(1, 10);
  });

  it('returns 0 for orthogonal vectors', () => {
    expect(cosineSimilarity([1, 0], [0, 1])).toBeCloseTo(0, 10);
  });

  it('returns -1 for opposed vectors', () => {
    expect(cosineSimilarity([1, 0], [-1, 0])).toBeCloseTo(-1, 10);
  });

  it('is scale invariant', () => {
    expect(cosineSimilarity([1, 2, 3], [10, 20, 30])).toBeCloseTo(1, 10);
  });

  it('returns 0 when either vector is all zeros, rather than NaN', () => {
    expect(cosineSimilarity([0, 0], [1, 1])).toBe(0);
  });

  it('throws when lengths differ', () => {
    expect(() => cosineSimilarity([1, 2], [1, 2, 3])).toThrow('length mismatch');
  });
});
```

> The zero-vector case matters: a silent `NaN` would propagate into a `Scorecard` and make `passed` false for a reason nobody could diagnose. It is pinned to `0` deliberately.

- [ ] **Step 2: Run it to verify it fails**

Run: `pnpm --filter @repo/core test`
Expected: FAIL — `Failed to resolve import "#vector.ts"`.

- [ ] **Step 3: Implement**

`packages/core/src/constants.ts`:
```ts
export const GROOVE_TICKS_PER_BEAT = 48;
export const GROOVE_FINGERPRINT_LENGTH = 192; // 4 beats × 48 ticks
export const CLAP_EMBEDDING_DIM = 512;

export const VERIFICATION_THRESHOLDS = {
  tempoDeltaBpm: 2,
  downbeatPhaseMs: 30,
  grooveCosine: 0.8,
} as const;

export const BLEND_INITIAL = 0.5;
export const BLEND_STEP = 0.15;
export const BLEND_MAX = 0.85;
export const MAX_GENERATION_ATTEMPTS = 3;

export const MIN_DURATION_SEC = 30;
export const MAX_DURATION_SEC = 240;

/** Modal keeps a spawned call's result for 7 days, then raises OutputExpiredError. */
export const MODAL_RESULT_TTL_SEC = 604_800;
```

`packages/core/src/vector.ts`:
```ts
export function cosineSimilarity(a: readonly number[], b: readonly number[]): number {
  if (a.length !== b.length) {
    throw new Error(`cosineSimilarity: length mismatch (${a.length} vs ${b.length})`);
  }
  let dot = 0;
  let normA = 0;
  let normB = 0;
  for (let i = 0; i < a.length; i += 1) {
    const x = a[i] as number;
    const y = b[i] as number;
    dot += x * y;
    normA += x * x;
    normB += y * y;
  }
  if (normA === 0 || normB === 0) return 0;
  return dot / (Math.sqrt(normA) * Math.sqrt(normB));
}
```

- [ ] **Step 4: Run the tests to verify they pass**

Run: `pnpm --filter @repo/core test`
Expected: PASS — 6 passed in `vector.test.ts`, plus the smoke test.

- [ ] **Step 5: Commit**

```bash
git add packages/core/src/constants.ts packages/core/src/vector.ts packages/core/src/vector.test.ts
git commit -m "feat(core): add shared constants and cosineSimilarity"
```

---

### Task A4: Tempo octave-error resolution

**Files:**
- Create: `packages/core/src/tempo.ts`
- Test: `packages/core/src/tempo.test.ts`

**Interfaces:**
- Consumes: nothing from earlier tasks.
- Produces: `resolveTempoOctave(candidate: number, reference: number): number` — returns whichever of `candidate`, `candidate × 2`, `candidate ÷ 2`, `candidate × 3`, `candidate ÷ 3` sits closest to `reference` in log space.

Beat trackers routinely report half or double the intended tempo, and triple/third for compound meters. A generated song at 70 BPM against a 140 BPM target is *rhythmically correct* but would fail the ≤ 2 BPM gate, so the comparison must resolve the octave before measuring the delta.

- [ ] **Step 1: Write the failing test**

`packages/core/src/tempo.test.ts`:
```ts
import { describe, expect, it } from 'vitest';
import { resolveTempoOctave } from '#tempo.ts';

describe('resolveTempoOctave', () => {
  it('leaves a candidate that already matches alone', () => {
    expect(resolveTempoOctave(140, 140)).toBe(140);
  });

  it('doubles a half-time detection', () => {
    expect(resolveTempoOctave(70, 140)).toBe(140);
  });

  it('halves a double-time detection', () => {
    expect(resolveTempoOctave(280, 140)).toBe(140);
  });

  it('triples a third-time detection for compound meters', () => {
    expect(resolveTempoOctave(44, 132)).toBe(132);
  });

  it('divides by three when the tracker counted triplets as beats', () => {
    expect(resolveTempoOctave(396, 132)).toBe(132);
  });

  it('prefers the nearer of two plausible octaves', () => {
    // 100 vs reference 96: leaving it alone (ratio 1.04) beats halving (ratio 0.52)
    expect(resolveTempoOctave(100, 96)).toBe(100);
  });

  it('does not force a match when nothing is close', () => {
    // 137 against 140 is already the best of the five candidates
    expect(resolveTempoOctave(137, 140)).toBe(137);
  });

  it('throws on a non-positive reference', () => {
    expect(() => resolveTempoOctave(120, 0)).toThrow('must be positive');
  });
});
```

- [ ] **Step 2: Run it to verify it fails**

Run: `pnpm --filter @repo/core test`
Expected: FAIL — `Failed to resolve import "#tempo.ts"`.

- [ ] **Step 3: Implement**

`packages/core/src/tempo.ts`:
```ts
const OCTAVE_FACTORS = [1, 2, 0.5, 3, 1 / 3] as const;

/**
 * Beat trackers commonly report half, double, third or triple the intended
 * tempo. Returns whichever multiple of `candidate` lies closest to `reference`
 * in log space, so 70-vs-140 and 280-vs-140 are both resolved to 140.
 */
export function resolveTempoOctave(candidate: number, reference: number): number {
  if (candidate <= 0) throw new Error('resolveTempoOctave: candidate must be positive');
  if (reference <= 0) throw new Error('resolveTempoOctave: reference must be positive');

  let best = candidate;
  let bestDistance = Number.POSITIVE_INFINITY;
  for (const factor of OCTAVE_FACTORS) {
    const scaled = candidate * factor;
    const distance = Math.abs(Math.log2(scaled / reference));
    if (distance < bestDistance) {
      bestDistance = distance;
      best = scaled;
    }
  }
  return best;
}
```

> Log space, not linear: at a reference of 140, linear distance would rate 70 (off by 70) as far worse than 200 (off by 60), when musically the half-time reading is the near miss.

- [ ] **Step 4: Run the tests to verify they pass**

Run: `pnpm --filter @repo/core test`
Expected: PASS — 8 passed in `tempo.test.ts`.

- [ ] **Step 5: Commit**

```bash
git add packages/core/src/tempo.ts packages/core/src/tempo.test.ts
git commit -m "feat(core): resolve tempo octave errors before comparison"
```

---

### Task A5: `evaluateScorecard` and `nextBlend` — the product thesis

**Files:**
- Create: `packages/core/src/scorecard.ts`, `packages/core/src/blend.ts`
- Test: `packages/core/src/scorecard.test.ts`, `packages/core/src/blend.test.ts`

**Interfaces:**
- Consumes: `cosineSimilarity` (A3), `resolveTempoOctave` (A4), `VERIFICATION_THRESHOLDS`, `BLEND_*` (A3).
- Produces:
  - `evaluateScorecard(target: RhythmMeasurement, actual: RhythmMeasurement): Scorecard`
  - `nextBlend(current: number): number`
  - type `RhythmMeasurement = { tempoBpm: number; meter: Meter; downbeatOffsetMs: number; grooveFingerprint: readonly number[] }`

These two functions are the entire quality floor of the product: `evaluateScorecard` decides whether a generated song may ship, and `nextBlend` decides how the retry escalates. Everything else can be rewritten; these must be right.

- [ ] **Step 1: Write the failing tests**

`packages/core/src/blend.test.ts`:
```ts
import { describe, expect, it } from 'vitest';
import { nextBlend } from '#blend.ts';
import { BLEND_INITIAL, BLEND_MAX, BLEND_STEP } from '#constants.ts';

describe('nextBlend', () => {
  it('raises the blend by one step', () => {
    expect(nextBlend(BLEND_INITIAL)).toBeCloseTo(BLEND_INITIAL + BLEND_STEP, 10);
  });

  it('saturates at BLEND_MAX rather than exceeding it', () => {
    expect(nextBlend(BLEND_MAX)).toBe(BLEND_MAX);
  });

  it('clamps a step that would overshoot the maximum', () => {
    expect(nextBlend(BLEND_MAX - BLEND_STEP / 2)).toBe(BLEND_MAX);
  });

  it('is monotonic and terminating across repeated application', () => {
    let v = BLEND_INITIAL;
    for (let i = 0; i < 50; i += 1) v = nextBlend(v);
    expect(v).toBe(BLEND_MAX);
  });

  it('rejects a blend outside 0..1', () => {
    expect(() => nextBlend(1.5)).toThrow('out of range');
    expect(() => nextBlend(-0.1)).toThrow('out of range');
  });
});
```

`packages/core/src/scorecard.test.ts`:
```ts
import { describe, expect, it } from 'vitest';
import { evaluateScorecard, type RhythmMeasurement } from '#scorecard.ts';
import { GROOVE_FINGERPRINT_LENGTH } from '#constants.ts';

const groove = (seed: number): number[] =>
  Array.from({ length: GROOVE_FINGERPRINT_LENGTH }, (_, i) => Math.sin(i * seed) + 1);

const target: RhythmMeasurement = {
  tempoBpm: 120,
  meter: '4/4',
  downbeatOffsetMs: 0,
  grooveFingerprint: groove(0.1),
};

const like = (over: Partial<RhythmMeasurement>): RhythmMeasurement => ({ ...target, ...over });

describe('evaluateScorecard', () => {
  it('passes an identical measurement', () => {
    const card = evaluateScorecard(target, like({}));
    expect(card.passed).toBe(true);
    expect(card.tempoDeltaBpm).toBe(0);
    expect(card.meterMatch).toBe(true);
    expect(card.grooveCosine).toBeCloseTo(1, 10);
  });

  it('stores a SIGNED tempo delta but gates on its magnitude', () => {
    const card = evaluateScorecard(target, like({ tempoBpm: 118.5 }));
    expect(card.tempoDeltaBpm).toBeCloseTo(-1.5, 10);
    expect(card.passed).toBe(true);
  });

  it('passes exactly at the tempo threshold', () => {
    expect(evaluateScorecard(target, like({ tempoBpm: 122 })).passed).toBe(true);
  });

  it('fails just beyond the tempo threshold', () => {
    expect(evaluateScorecard(target, like({ tempoBpm: 122.01 })).passed).toBe(false);
  });

  it('resolves a half-time reading before judging tempo', () => {
    const card = evaluateScorecard(target, like({ tempoBpm: 60 }));
    expect(card.tempoDeltaBpm).toBe(0);
    expect(card.passed).toBe(true);
  });

  it('reports downbeat phase unsigned', () => {
    const card = evaluateScorecard(target, like({ downbeatOffsetMs: -20 }));
    expect(card.downbeatPhaseMs).toBe(20);
    expect(card.passed).toBe(true);
  });

  it('passes exactly at the downbeat threshold and fails beyond it', () => {
    expect(evaluateScorecard(target, like({ downbeatOffsetMs: 30 })).passed).toBe(true);
    expect(evaluateScorecard(target, like({ downbeatOffsetMs: 30.01 })).passed).toBe(false);
  });

  it('fails on a meter mismatch even when everything else is perfect', () => {
    const card = evaluateScorecard(target, like({ meter: '6/8' }));
    expect(card.meterMatch).toBe(false);
    expect(card.passed).toBe(false);
  });

  it('fails when the groove diverges', () => {
    const card = evaluateScorecard(target, like({ grooveFingerprint: groove(1.7) }));
    expect(card.grooveCosine).toBeLessThan(0.8);
    expect(card.passed).toBe(false);
  });

  it('throws when a fingerprint is the wrong length', () => {
    expect(() => evaluateScorecard(target, like({ grooveFingerprint: [1, 2, 3] }))).toThrow(
      'fingerprint length',
    );
  });
});
```

> The threshold tests come in pass/fail pairs straddling the exact boundary. A gate tested only well inside its range will not catch an inverted comparison.

- [ ] **Step 2: Run them to verify they fail**

Run: `pnpm --filter @repo/core test`
Expected: FAIL — `Failed to resolve import "#blend.ts"` and `"#scorecard.ts"`.

- [ ] **Step 3: Implement**

`packages/core/src/blend.ts`:
```ts
import { BLEND_MAX, BLEND_STEP } from '#constants.ts';

/**
 * Escalates reference-audio adherence after a failed verification attempt.
 * Rhythmic drift means the model leaned on its text conditioning rather than
 * the reference, so the blend rises — but it saturates at BLEND_MAX so the
 * retry loop always terminates.
 */
export function nextBlend(current: number): number {
  if (!Number.isFinite(current) || current < 0 || current > 1) {
    throw new Error(`nextBlend: blend out of range (${current})`);
  }
  return Math.min(current + BLEND_STEP, BLEND_MAX);
}
```

`packages/core/src/scorecard.ts`:
```ts
import { GROOVE_FINGERPRINT_LENGTH, VERIFICATION_THRESHOLDS } from '#constants.ts';
import { resolveTempoOctave } from '#tempo.ts';
import { cosineSimilarity } from '#vector.ts';
import type { Meter } from '#schemas.ts';

export interface RhythmMeasurement {
  tempoBpm: number;
  meter: Meter;
  downbeatOffsetMs: number;
  grooveFingerprint: readonly number[];
}

export interface Scorecard {
  /** Signed: actual minus target, after octave resolution. Gated on magnitude. */
  tempoDeltaBpm: number;
  /** Unsigned distance in milliseconds. */
  downbeatPhaseMs: number;
  meterMatch: boolean;
  grooveCosine: number;
  passed: boolean;
}

export function evaluateScorecard(
  target: RhythmMeasurement,
  actual: RhythmMeasurement,
): Scorecard {
  for (const [name, m] of [['target', target], ['actual', actual]] as const) {
    if (m.grooveFingerprint.length !== GROOVE_FINGERPRINT_LENGTH) {
      throw new Error(
        `evaluateScorecard: ${name} fingerprint length ${m.grooveFingerprint.length}, expected ${GROOVE_FINGERPRINT_LENGTH}`,
      );
    }
  }

  const resolvedTempo = resolveTempoOctave(actual.tempoBpm, target.tempoBpm);
  const tempoDeltaBpm = resolvedTempo - target.tempoBpm;
  const downbeatPhaseMs = Math.abs(actual.downbeatOffsetMs - target.downbeatOffsetMs);
  const meterMatch = actual.meter === target.meter;
  const grooveCosine = cosineSimilarity(target.grooveFingerprint, actual.grooveFingerprint);

  const passed =
    Math.abs(tempoDeltaBpm) <= VERIFICATION_THRESHOLDS.tempoDeltaBpm &&
    downbeatPhaseMs <= VERIFICATION_THRESHOLDS.downbeatPhaseMs &&
    meterMatch &&
    grooveCosine >= VERIFICATION_THRESHOLDS.grooveCosine;

  return { tempoDeltaBpm, downbeatPhaseMs, meterMatch, grooveCosine, passed };
}
```

> The delta is stored **signed** so a report can show whether generations run consistently fast or slow — a systematic bias is diagnostic information that `Math.abs` would destroy — while the gate compares magnitude.

- [ ] **Step 4: Run the tests to verify they pass**

Run: `pnpm --filter @repo/core test`
Expected: PASS — 5 passed in `blend.test.ts`, 10 passed in `scorecard.test.ts`.

- [ ] **Step 5: Commit**

```bash
git add packages/core/src/scorecard.ts packages/core/src/scorecard.test.ts packages/core/src/blend.ts packages/core/src/blend.test.ts
git commit -m "feat(core): add evaluateScorecard and nextBlend verification logic"
```

---

### Task A6: Zod schemas

**Files:**
- Create: `packages/core/src/schemas.ts`, `packages/core/src/errors.ts`
- Test: `packages/core/src/schemas.test.ts`

**Interfaces:**
- Consumes: constants from A3.
- Produces: `Meter`, `LabelSource`, `TaxonomyEntry`, `RhythmProfile`, `ScorecardSchema`, `JobType`, `JobStatus`, `JobErrorCode`, `ComposeRequest` — Zod schemas plus their inferred types. `QuotaExceededError`, `ValidationError`.

- [ ] **Step 1: Write the failing test**

`packages/core/src/schemas.test.ts`:
```ts
import { describe, expect, it } from 'vitest';
import { CLAP_EMBEDDING_DIM, GROOVE_FINGERPRINT_LENGTH } from '#constants.ts';
import { JobErrorCode, Meter, RhythmProfile } from '#schemas.ts';

const validProfile = {
  analyzerVersion: 'rhythm@1.0.0',
  tempoBpm: 128,
  tempoConfidence: 0.91,
  meter: '4/4',
  downbeatOffsetMs: 12.5,
  swingRatio: 0.5,
  syncopationIndex: 0.34,
  grooveFingerprint: Array.from({ length: GROOVE_FINGERPRINT_LENGTH }, () => 0.5),
  embedding: Array.from({ length: CLAP_EMBEDDING_DIM }, () => 0.01),
  label: 'amapiano',
  labelConfidence: 0.72,
  labelSource: 'classifier',
};

describe('RhythmProfile', () => {
  it('accepts a well-formed profile', () => {
    expect(RhythmProfile.parse(validProfile).label).toBe('amapiano');
  });

  it('rejects a groove fingerprint of the wrong length', () => {
    const bad = { ...validProfile, grooveFingerprint: [1, 2, 3] };
    expect(RhythmProfile.safeParse(bad).success).toBe(false);
  });

  it('rejects an embedding of the wrong dimensionality', () => {
    const bad = { ...validProfile, embedding: Array.from({ length: 256 }, () => 0) };
    expect(RhythmProfile.safeParse(bad).success).toBe(false);
  });

  it('allows a null label for an unrecognised rhythm', () => {
    const unnamed = { ...validProfile, label: null, labelConfidence: 0, labelSource: 'zero_shot' };
    expect(RhythmProfile.safeParse(unnamed).success).toBe(true);
  });

  it('rejects an unknown labelSource', () => {
    const bad = { ...validProfile, labelSource: 'guessed' };
    expect(RhythmProfile.safeParse(bad).success).toBe(false);
  });

  it('rejects a confidence outside 0..1', () => {
    expect(RhythmProfile.safeParse({ ...validProfile, labelConfidence: 1.4 }).success).toBe(false);
  });

  it('enumerates every meter the tracker supports', () => {
    expect(Meter.options).toEqual(['2/4', '3/4', '4/4', '5/4', '6/8', '7/8', '9/8', '12/8', '16-beat']);
  });

  it('enumerates the job error codes the API can return', () => {
    expect(JobErrorCode.options).toContain('no_beat_detected');
    expect(JobErrorCode.options).toContain('moderation_rejected');
    expect(JobErrorCode.options).toContain('verification_failed');
  });
});
```

- [ ] **Step 2: Run it to verify it fails**

Run: `pnpm --filter @repo/core test`
Expected: FAIL — `Failed to resolve import "#schemas.ts"`.

- [ ] **Step 3: Implement**

`packages/core/src/errors.ts`:
```ts
export class QuotaExceededError extends Error {
  readonly code = 'quota_exceeded' as const;
  constructor(message: string) {
    super(message);
    this.name = 'QuotaExceededError';
  }
}

export class ValidationError extends Error {
  readonly code = 'validation_failed' as const;
  constructor(message: string) {
    super(message);
    this.name = 'ValidationError';
  }
}
```

`packages/core/src/schemas.ts`:
```ts
import { z } from 'zod';
import {
  CLAP_EMBEDDING_DIM,
  GROOVE_FINGERPRINT_LENGTH,
  MAX_DURATION_SEC,
  MIN_DURATION_SEC,
} from '#constants.ts';

export const Meter = z.enum(['2/4', '3/4', '4/4', '5/4', '6/8', '7/8', '9/8', '12/8', '16-beat']);
export type Meter = z.infer<typeof Meter>;

export const LabelSource = z.enum(['classifier', 'zero_shot', 'user']);
export type LabelSource = z.infer<typeof LabelSource>;

export const TaxonomyEntry = z.object({
  slug: z.string().regex(/^[a-z0-9-]+$/),
  displayName: z.string().min(1),
  region: z.string().min(1),
  /** Doubles as the zero-shot CLAP text prompt, so it describes the SOUND. */
  description: z.string().min(20),
  typicalMeter: Meter,
  typicalTempoRange: z.tuple([z.number().positive(), z.number().positive()]),
});
export type TaxonomyEntry = z.infer<typeof TaxonomyEntry>;

export const RhythmProfile = z.object({
  analyzerVersion: z.string().regex(/^rhythm@\d+\.\d+\.\d+$/),
  tempoBpm: z.number().positive(),
  tempoConfidence: z.number().min(0).max(1),
  meter: Meter,
  downbeatOffsetMs: z.number(),
  swingRatio: z.number().min(0).max(1),
  syncopationIndex: z.number().min(0).max(1),
  grooveFingerprint: z.array(z.number()).length(GROOVE_FINGERPRINT_LENGTH),
  embedding: z.array(z.number()).length(CLAP_EMBEDDING_DIM),
  label: z.string().nullable(),
  labelConfidence: z.number().min(0).max(1),
  labelSource: LabelSource,
});
export type RhythmProfile = z.infer<typeof RhythmProfile>;

export const ScorecardSchema = z.object({
  tempoDeltaBpm: z.number(),
  downbeatPhaseMs: z.number().min(0),
  meterMatch: z.boolean(),
  grooveCosine: z.number().min(-1).max(1),
  passed: z.boolean(),
});

export const JobType = z.enum(['analyze', 'compose']);
export const JobStatus = z.enum(['queued', 'running', 'succeeded', 'failed']);
export const JobErrorCode = z.enum([
  'unsupported_codec',
  'too_long',
  'silent_audio',
  'no_beat_detected',
  'moderation_rejected',
  'quota_exceeded',
  'infra_failure',
  'verification_failed',
]);
export type JobErrorCode = z.infer<typeof JobErrorCode>;

export const ComposeRequest = z.object({
  rhythmId: z.uuid().nullable().default(null),
  prompt: z.string().max(2000).nullable().default(null),
  lyrics: z.string().max(20_000).nullable().default(null),
  title: z.string().max(200).nullable().default(null),
  /** Canonical field name. NOT `vocalLanguage` — see the naming table. */
  language: z.string(),
  instrumental: z.boolean().default(false),
  durationSec: z.number().min(MIN_DURATION_SEC).max(MAX_DURATION_SEC),
});
export type ComposeRequest = z.infer<typeof ComposeRequest>;
```

- [ ] **Step 4: Run the tests to verify they pass**

Run: `pnpm --filter @repo/core test`
Expected: PASS — 8 passed in `schemas.test.ts`.

- [ ] **Step 5: Commit**

```bash
git add packages/core/src/schemas.ts packages/core/src/schemas.test.ts packages/core/src/errors.ts
git commit -m "feat(core): add zod schemas for profiles, jobs and compose requests"
```

---

### Task A7: Request validation, idempotency and the quota guard

**Files:**
- Create: `packages/core/src/idempotency.ts`, `packages/core/src/quota.ts`, `packages/core/src/validate.ts`
- Test: `packages/core/src/idempotency.test.ts`, `packages/core/src/quota.test.ts`, `packages/core/src/validate.test.ts`

**Interfaces:**
- Consumes: `ComposeRequest` (A6), `QuotaExceededError` (A6), duration bounds (A3).
- Produces:
  - `buildIdempotencyKey(input: { type: 'analyze' | 'compose'; ownerId: string; contentHash: string; params: Record<string, unknown> }): string`
  - `assertWithinQuota(usage: Usage, limits: Limits): void`
  - `validateComposeRequest(raw: unknown, selectable: readonly string[]): ComposeRequest`

- [ ] **Step 1: Write the failing tests**

`packages/core/src/idempotency.test.ts`:
```ts
import { describe, expect, it } from 'vitest';
import { buildIdempotencyKey } from '#idempotency.ts';

const base = {
  type: 'compose' as const,
  ownerId: 'user-1',
  contentHash: 'abc123',
  params: { durationSec: 60, language: 'en' },
};

describe('buildIdempotencyKey', () => {
  it('is stable across calls', () => {
    expect(buildIdempotencyKey(base)).toBe(buildIdempotencyKey(base));
  });

  it('ignores key order within params', () => {
    const reordered = { ...base, params: { language: 'en', durationSec: 60 } };
    expect(buildIdempotencyKey(reordered)).toBe(buildIdempotencyKey(base));
  });

  it('changes when any parameter changes', () => {
    const changed = { ...base, params: { ...base.params, durationSec: 61 } };
    expect(buildIdempotencyKey(changed)).not.toBe(buildIdempotencyKey(base));
  });

  it('separates users with otherwise identical requests', () => {
    expect(buildIdempotencyKey({ ...base, ownerId: 'user-2' })).not.toBe(buildIdempotencyKey(base));
  });

  it('separates job types', () => {
    expect(buildIdempotencyKey({ ...base, type: 'analyze' })).not.toBe(buildIdempotencyKey(base));
  });
});
```

`packages/core/src/quota.test.ts`:
```ts
import { describe, expect, it } from 'vitest';
import { assertWithinQuota } from '#quota.ts';
import { QuotaExceededError } from '#errors.ts';

const limits = { dailyJobs: 20, accountGpuMinutes: 500 };

describe('assertWithinQuota', () => {
  it('permits a user below both limits', () => {
    expect(() => assertWithinQuota({ jobsToday: 3, accountGpuMinutesUsed: 10 }, limits)).not.toThrow();
  });

  it('permits a user exactly at the limit minus one', () => {
    expect(() => assertWithinQuota({ jobsToday: 19, accountGpuMinutesUsed: 10 }, limits)).not.toThrow();
  });

  it('rejects a user who has reached the daily job limit', () => {
    expect(() => assertWithinQuota({ jobsToday: 20, accountGpuMinutesUsed: 10 }, limits)).toThrow(
      QuotaExceededError,
    );
  });

  it('rejects when the account GPU ceiling is reached, regardless of the user', () => {
    expect(() => assertWithinQuota({ jobsToday: 0, accountGpuMinutesUsed: 500 }, limits)).toThrow(
      QuotaExceededError,
    );
  });

  it('names which limit was hit', () => {
    expect(() => assertWithinQuota({ jobsToday: 20, accountGpuMinutesUsed: 0 }, limits)).toThrow(
      /daily job limit/,
    );
    expect(() => assertWithinQuota({ jobsToday: 0, accountGpuMinutesUsed: 500 }, limits)).toThrow(
      /GPU minute/,
    );
  });
});
```

`packages/core/src/validate.test.ts`:
```ts
import { describe, expect, it } from 'vitest';
import { validateComposeRequest } from '#validate.ts';
import { ValidationError } from '#errors.ts';

const SELECTABLE = ['en', 'fr', 'zh'] as const;
const ok = { language: 'en', durationSec: 60 };

describe('validateComposeRequest', () => {
  it('accepts a request with only a prompt', () => {
    expect(validateComposeRequest({ ...ok, prompt: 'amapiano at dusk' }, SELECTABLE).prompt).toBe(
      'amapiano at dusk',
    );
  });

  it('accepts a request with only a title', () => {
    expect(() => validateComposeRequest({ ...ok, title: 'Nightfall' }, SELECTABLE)).not.toThrow();
  });

  it('accepts a request with only lyrics', () => {
    expect(() => validateComposeRequest({ ...ok, lyrics: '[Verse]\nhello' }, SELECTABLE)).not.toThrow();
  });

  it('accepts a request with only a rhythmId', () => {
    const id = '00000000-0000-4000-8000-000000000000';
    expect(() => validateComposeRequest({ ...ok, rhythmId: id }, SELECTABLE)).not.toThrow();
  });

  it('rejects a request with no creative input at all', () => {
    expect(() => validateComposeRequest(ok, SELECTABLE)).toThrow(/at least one/);
  });

  it('treats empty strings as absent input', () => {
    expect(() => validateComposeRequest({ ...ok, prompt: '', title: '   ' }, SELECTABLE)).toThrow(
      /at least one/,
    );
  });

  it('rejects an unsupported language rather than coercing it to English', () => {
    expect(() => validateComposeRequest({ ...ok, language: 'xx', prompt: 'hi' }, SELECTABLE)).toThrow(
      ValidationError,
    );
  });

  it('rejects a duration below the minimum', () => {
    expect(() =>
      validateComposeRequest({ ...ok, durationSec: 29, prompt: 'hi' }, SELECTABLE),
    ).toThrow();
  });

  it('rejects a duration above the maximum', () => {
    expect(() =>
      validateComposeRequest({ ...ok, durationSec: 241, prompt: 'hi' }, SELECTABLE),
    ).toThrow();
  });
});
```

> The unsupported-language test exists because ACE-Step itself silently coerces an unknown code to English. Silently producing an English song for a user who asked for Yoruba is precisely the failure the spec forbids.

- [ ] **Step 2: Run them to verify they fail**

Run: `pnpm --filter @repo/core test`
Expected: FAIL — unresolved imports for `#idempotency.ts`, `#quota.ts`, `#validate.ts`.

- [ ] **Step 3: Implement**

`packages/core/src/idempotency.ts`:
```ts
import { createHash } from 'node:crypto';

export interface IdempotencyInput {
  type: 'analyze' | 'compose';
  ownerId: string;
  contentHash: string;
  params: Record<string, unknown>;
}

/** Recursively sorts object keys so logically equal params hash identically. */
function canonicalise(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(canonicalise);
  if (value && typeof value === 'object') {
    return Object.fromEntries(
      Object.entries(value as Record<string, unknown>)
        .sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0))
        .map(([k, v]) => [k, canonicalise(v)]),
    );
  }
  return value;
}

export function buildIdempotencyKey(input: IdempotencyInput): string {
  const payload = JSON.stringify({
    type: input.type,
    ownerId: input.ownerId,
    contentHash: input.contentHash,
    params: canonicalise(input.params),
  });
  return createHash('sha256').update(payload).digest('hex');
}
```

`packages/core/src/quota.ts`:
```ts
import { QuotaExceededError } from '#errors.ts';

export interface Usage {
  jobsToday: number;
  accountGpuMinutesUsed: number;
}

export interface Limits {
  dailyJobs: number;
  accountGpuMinutes: number;
}

/** Enforced BEFORE spawning a Modal call — after spawn the GPU is already paid for. */
export function assertWithinQuota(usage: Usage, limits: Limits): void {
  if (usage.jobsToday >= limits.dailyJobs) {
    throw new QuotaExceededError(
      `daily job limit reached (${usage.jobsToday}/${limits.dailyJobs})`,
    );
  }
  if (usage.accountGpuMinutesUsed >= limits.accountGpuMinutes) {
    throw new QuotaExceededError(
      `account GPU minute ceiling reached (${usage.accountGpuMinutesUsed}/${limits.accountGpuMinutes})`,
    );
  }
}
```

`packages/core/src/validate.ts`:
```ts
import { ComposeRequest } from '#schemas.ts';
import { ValidationError } from '#errors.ts';

const present = (v: string | null | undefined): boolean =>
  typeof v === 'string' && v.trim().length > 0;

export function validateComposeRequest(
  raw: unknown,
  selectable: readonly string[],
): ComposeRequest {
  const parsed = ComposeRequest.parse(raw);

  if (!selectable.includes(parsed.language)) {
    throw new ValidationError(
      `unsupported language "${parsed.language}" — the model would silently coerce this to English`,
    );
  }

  const hasInput =
    present(parsed.prompt) ||
    present(parsed.lyrics) ||
    present(parsed.title) ||
    parsed.rhythmId !== null;

  if (!hasInput) {
    throw new ValidationError(
      'at least one of prompt, lyrics, title or rhythmId must be supplied',
    );
  }
  return parsed;
}
```

- [ ] **Step 4: Run the tests to verify they pass**

Run: `pnpm --filter @repo/core test`
Expected: PASS — 5 in `idempotency.test.ts`, 5 in `quota.test.ts`, 9 in `validate.test.ts`.

- [ ] **Step 5: Commit**

```bash
git add packages/core/src/idempotency.ts packages/core/src/quota.ts packages/core/src/validate.ts packages/core/src/*.test.ts
git commit -m "feat(core): add idempotency keys, quota guard and compose-request validation"
```

---

### Task A8: The seed taxonomy, the language lists, and the JSON Schema export

**Files:**
- Create: `packages/core/src/taxonomy.ts`, `packages/core/src/languages.ts`, `packages/core/src/index.ts`, `packages/core/scripts/emit-schema.ts`
- Test: `packages/core/src/taxonomy.test.ts`, `packages/core/src/languages.test.ts`

**Interfaces:**
- Consumes: `TaxonomyEntry` (A6).
- Produces: `SEED_TAXONOMY: readonly TaxonomyEntry[]` (20 entries), `ACE_STEP_VOCAL_LANGUAGES` (51, verbatim upstream), `SELECTABLE_LANGUAGES` (50), the `@repo/core` barrel, and committed JSON Schema in `packages/core/schema/`.

- [ ] **Step 1: Write the failing tests**

`packages/core/src/taxonomy.test.ts`:
```ts
import { describe, expect, it } from 'vitest';
import { SEED_TAXONOMY } from '#taxonomy.ts';
import { TaxonomyEntry } from '#schemas.ts';

describe('SEED_TAXONOMY', () => {
  it('contains exactly twenty families', () => {
    expect(SEED_TAXONOMY).toHaveLength(20);
  });

  it('has unique slugs', () => {
    const slugs = SEED_TAXONOMY.map((t) => t.slug);
    expect(new Set(slugs).size).toBe(slugs.length);
  });

  it('validates every entry against the schema', () => {
    for (const entry of SEED_TAXONOMY) {
      expect(TaxonomyEntry.safeParse(entry).success, `${entry.slug} failed`).toBe(true);
    }
  });

  it('gives every entry an ascending, plausible tempo range', () => {
    for (const { slug, typicalTempoRange: [lo, hi] } of SEED_TAXONOMY) {
      expect(lo, `${slug} low`).toBeGreaterThanOrEqual(40);
      expect(hi, `${slug} high`).toBeLessThanOrEqual(300);
      expect(hi, `${slug} range`).toBeGreaterThan(lo);
    }
  });

  it('covers all six regions from the spec', () => {
    const regions = new Set(SEED_TAXONOMY.map((t) => t.region));
    expect(regions.size).toBe(6);
  });

  it('spans more than one meter, so the classifier is not trained on 4/4 alone', () => {
    const meters = new Set(SEED_TAXONOMY.map((t) => t.typicalMeter));
    expect(meters.size).toBeGreaterThanOrEqual(4);
  });
});
```

`packages/core/src/languages.test.ts`:
```ts
import { describe, expect, it } from 'vitest';
import { ACE_STEP_VOCAL_LANGUAGES, SELECTABLE_LANGUAGES } from '#languages.ts';

describe('language lists', () => {
  it('mirrors upstream exactly: 51 entries including the unknown sentinel', () => {
    expect(ACE_STEP_VOCAL_LANGUAGES).toHaveLength(51);
    expect(ACE_STEP_VOCAL_LANGUAGES).toContain('unknown');
  });

  it('offers 50 selectable languages, excluding the sentinel', () => {
    expect(SELECTABLE_LANGUAGES).toHaveLength(50);
    expect(SELECTABLE_LANGUAGES).not.toContain('unknown');
  });

  it('has no duplicates', () => {
    expect(new Set(ACE_STEP_VOCAL_LANGUAGES).size).toBe(51);
  });

  it('is a strict subset relationship', () => {
    for (const code of SELECTABLE_LANGUAGES) {
      expect(ACE_STEP_VOCAL_LANGUAGES).toContain(code);
    }
  });

  it('includes the languages the taxonomy regions imply', () => {
    for (const code of ['ar', 'fr', 'es', 'pt', 'hi', 'zh', 'sw', 'tr']) {
      expect(SELECTABLE_LANGUAGES).toContain(code);
    }
  });
});
```

- [ ] **Step 2: Run them to verify they fail**

Run: `pnpm --filter @repo/core test`
Expected: FAIL — unresolved imports for `#taxonomy.ts` and `#languages.ts`.

- [ ] **Step 3: Implement the language lists**

`packages/core/src/languages.ts`:
```ts
/**
 * Transcribed verbatim from ACE-Step 1.5 `acestep/constants.py` VALID_LANGUAGES
 * at the pinned commit. 51 entries: 50 languages plus the `unknown` sentinel.
 * Named ACE_STEP_VOCAL_LANGUAGES rather than VALID_LANGUAGES so that a contract
 * test diffing against upstream compares like with like.
 */
export const ACE_STEP_VOCAL_LANGUAGES = [
  'ar', 'az', 'bg', 'bn', 'ca', 'cs', 'da', 'de', 'el', 'en',
  'es', 'fa', 'fi', 'fr', 'he', 'hi', 'hr', 'ht', 'hu', 'id',
  'is', 'it', 'ja', 'ko', 'la', 'lt', 'ms', 'ne', 'nl', 'no',
  'pa', 'pl', 'pt', 'ro', 'ru', 'sa', 'sk', 'sr', 'sv', 'sw',
  'ta', 'te', 'th', 'tl', 'tr', 'uk', 'ur', 'vi', 'yue', 'zh',
  'unknown',
] as const;

/**
 * What a user may choose. `unknown` is a model-internal sentinel and must never
 * be offered in a UI: selecting it asks the model to guess the vocal language.
 */
export const SELECTABLE_LANGUAGES = ACE_STEP_VOCAL_LANGUAGES.filter(
  (code): code is Exclude<(typeof ACE_STEP_VOCAL_LANGUAGES)[number], 'unknown'> =>
    code !== 'unknown',
);
```

- [ ] **Step 4: Implement the seed taxonomy**

`packages/core/src/taxonomy.ts`:
```ts
import type { TaxonomyEntry } from '#schemas.ts';

/**
 * The twenty seed families from spec section 4.2. Deliberately well-separated —
 * near-neighbour pairs (dancehall against reggae, zouglou against coupé-décalé)
 * are excluded from v1 because twenty rhythms named correctly beats forty named
 * confidently and wrongly. The zero-shot fallback covers everything else.
 *
 * `description` is consumed by BOTH the UI and the zero-shot CLAP text encoder,
 * so each one describes the SOUND — instrumentation and accent placement —
 * rather than the history.
 */
export const SEED_TAXONOMY: readonly TaxonomyEntry[] = [
  {
    slug: 'makossa',
    displayName: 'Makossa',
    region: 'West and Central Africa',
    description:
      'Cameroonian dance groove with a driving four-on-the-floor pulse, popping slap bass, bright horn stabs and crisp offbeat guitar chanks.',
    typicalMeter: '4/4',
    typicalTempoRange: [100, 130],
  },
  {
    slug: 'bikutsi',
    displayName: 'Bikutsi',
    region: 'West and Central Africa',
    description:
      'Fast Cameroonian six-eight groove built on hard triplet log-drum and balafon patterns, with dense percussive accents and a rolling compound feel.',
    typicalMeter: '6/8',
    typicalTempoRange: [120, 180],
  },
  {
    slug: 'soukous',
    displayName: 'Soukous',
    region: 'West and Central Africa',
    description:
      'Congolese dance music with fast interlocking clean electric guitar lines, snare-driven sebene sections and a bright, busy percussion bed.',
    typicalMeter: '4/4',
    typicalTempoRange: [120, 165],
  },
  {
    slug: 'coupe-decale',
    displayName: 'Coupé-décalé',
    region: 'West and Central Africa',
    description:
      'Ivorian club groove with heavy syncopated percussion loops, punchy kick patterns, atalaku shouts and repetitive rolling drum breaks.',
    typicalMeter: '4/4',
    typicalTempoRange: [110, 140],
  },
  {
    slug: 'afrobeat',
    displayName: 'Afrobeat',
    region: 'West and Central Africa',
    description:
      'Nigerian groove with a deep interlocking drum pattern, shekere and conga layers, tight horn sections and long hypnotic one-chord vamps.',
    typicalMeter: '4/4',
    typicalTempoRange: [95, 130],
  },
  {
    slug: 'highlife',
    displayName: 'Highlife',
    region: 'West and Central Africa',
    description:
      'Ghanaian groove with lilting offbeat guitar arpeggios, relaxed swung snare, warm horn lines and a buoyant mid-tempo dance pulse.',
    typicalMeter: '4/4',
    typicalTempoRange: [100, 140],
  },
  {
    slug: 'mbalax',
    displayName: 'Mbalax',
    region: 'West and Central Africa',
    description:
      'Senegalese groove dominated by sharp cracking sabar drum patterns, rapid talking-drum fills and dense polyrhythmic percussion over a driving pulse.',
    typicalMeter: '4/4',
    typicalTempoRange: [120, 160],
  },
  {
    slug: 'amapiano',
    displayName: 'Amapiano',
    region: 'Southern Africa',
    description:
      'South African house style with a deep resonant log-drum bassline, wide shaker and hi-hat patterns, airy piano chords and a spacious laid-back groove.',
    typicalMeter: '4/4',
    typicalTempoRange: [108, 120],
  },
  {
    slug: 'gnawa',
    displayName: 'Gnawa',
    region: 'North Africa and Middle East',
    description:
      'Moroccan trance groove with a low booming guembri bass line, metallic qraqeb castanet triplets and a rolling compound six-eight swing.',
    typicalMeter: '6/8',
    typicalTempoRange: [90, 130],
  },
  {
    slug: 'maqsum',
    displayName: 'Maqsum / Baladi',
    region: 'North Africa and Middle East',
    description:
      'Egyptian and Levantine four-beat darbuka pattern with a characteristic dum-tak-tak-dum-tak accent shape, riq jingles and warm hand-drum tone.',
    typicalMeter: '4/4',
    typicalTempoRange: [90, 140],
  },
  {
    slug: 'dabke',
    displayName: 'Dabke',
    region: 'North Africa and Middle East',
    description:
      'Levantine line-dance groove with a stomping accented downbeat, insistent tabla and derbake patterns and piercing mijwiz or synth lead lines.',
    typicalMeter: '4/4',
    typicalTempoRange: [110, 145],
  },
  {
    slug: 'son-clave',
    displayName: 'Son clave / Salsa',
    region: 'Caribbean and Latin America',
    description:
      'Cuban groove organised around a two-three or three-two clave, with tumbao conga patterns, montuno piano figures, timbale fills and bright brass.',
    typicalMeter: '4/4',
    typicalTempoRange: [150, 220],
  },
  {
    slug: 'reggae-one-drop',
    displayName: 'Reggae one-drop',
    region: 'Caribbean and Latin America',
    description:
      'Jamaican groove with an empty first beat, kick and rim landing together on beat three, offbeat skank guitar and organ, over a deep melodic bass.',
    typicalMeter: '4/4',
    typicalTempoRange: [60, 95],
  },
  {
    slug: 'samba',
    displayName: 'Samba',
    region: 'Caribbean and Latin America',
    description:
      'Brazilian two-beat groove with surdo bass drum on the second beat, rapid tamborim and pandeiro subdivisions and a dense agogo and cuica texture.',
    typicalMeter: '2/4',
    typicalTempoRange: [95, 135],
  },
  {
    slug: 'baiao',
    displayName: 'Baião',
    region: 'Caribbean and Latin America',
    description:
      'North-eastern Brazilian groove with a syncopated zabumba bass-drum pattern, dry triangle upbeats and accordion lead over a bouncing two-beat feel.',
    typicalMeter: '2/4',
    typicalTempoRange: [100, 140],
  },
  {
    slug: 'cumbia',
    displayName: 'Cumbia',
    region: 'Caribbean and Latin America',
    description:
      'Colombian groove with a steady guacharaca scrape, accented offbeat bass, tumbadora patterns and a swaying mid-tempo lilt under accordion melodies.',
    typicalMeter: '4/4',
    typicalTempoRange: [85, 115],
  },
  {
    slug: 'bhangra',
    displayName: 'Bhangra',
    region: 'South and Southeast Asia',
    description:
      'Punjabi groove driven by the loud dhol chaal pattern, with booming bass strokes, ringing treble stick accents and a strong danceable four-beat pulse.',
    typicalMeter: '4/4',
    typicalTempoRange: [90, 145],
  },
  {
    slug: 'teental',
    displayName: 'Teental',
    region: 'South and Southeast Asia',
    description:
      'Hindustani sixteen-beat tabla cycle in four equal divisions, with resonant bass strokes marking the sam and a clear tali and khali accent structure.',
    typicalMeter: '16-beat',
    typicalTempoRange: [60, 240],
  },
  {
    slug: 'gamelan-kotekan',
    displayName: 'Gamelan kotekan',
    region: 'South and Southeast Asia',
    description:
      'Balinese and Javanese interlocking metallophone figures, where two parts alternate to form one rapid shimmering line over cyclic gong punctuation.',
    typicalMeter: '4/4',
    typicalTempoRange: [80, 180],
  },
  {
    slug: 'rachenitsa',
    displayName: 'Rachenitsa',
    region: 'Balkans',
    description:
      'Bulgarian seven-eight dance grouped two-two-three, where the long final group gives a limping accent, driven by tapan strokes and rapid kaval or gaida melody.',
    typicalMeter: '7/8',
    typicalTempoRange: [130, 185],
  },
];
```

- [ ] **Step 5: Add the barrel and the schema emitter**

`packages/core/src/index.ts`:
```ts
export * from '#constants.ts';
export * from '#errors.ts';
export * from '#vector.ts';
export * from '#tempo.ts';
export * from '#scorecard.ts';
export * from '#blend.ts';
export * from '#idempotency.ts';
export * from '#quota.ts';
export * from '#validate.ts';
export * from '#languages.ts';
export * from '#taxonomy.ts';
export * from '#schemas.ts';
```

`packages/core/scripts/emit-schema.ts`:
```ts
import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { z } from 'zod';
import { ComposeRequest, RhythmProfile, ScorecardSchema, TaxonomyEntry } from '../src/schemas.ts';

const OUT = join(import.meta.dirname, '..', 'schema');
mkdirSync(OUT, { recursive: true });

const exports = {
  RhythmProfile,
  Scorecard: ScorecardSchema,
  TaxonomyEntry,
  ComposeRequest,
} as const;

for (const [name, schema] of Object.entries(exports)) {
  const json = z.toJSONSchema(schema, { target: 'draft-2020-12', io: 'output' });
  writeFileSync(join(OUT, `${name}.json`), `${JSON.stringify(json, null, 2)}\n`, 'utf8');
  console.log(`wrote schema/${name}.json`);
}
```

> `z.toJSONSchema` is built into Zod 4 — no `zod-to-json-schema` dependency. The emitted files are **committed**, and Plan 1c adds a CI step that regenerates them and fails on any diff, so the Python models cannot silently drift from the TypeScript source of truth.

- [ ] **Step 6: Run the tests and emit the schemas**

Run:
```bash
pnpm --filter @repo/core test && pnpm --filter @repo/core run schema:emit
```
Expected: PASS — 6 passed in `taxonomy.test.ts`, 5 passed in `languages.test.ts`; then four `wrote schema/*.json` lines.

- [ ] **Step 7: Commit**

```bash
git add packages/core/src/taxonomy.ts packages/core/src/languages.ts packages/core/src/index.ts packages/core/src/taxonomy.test.ts packages/core/src/languages.test.ts packages/core/scripts/emit-schema.ts packages/core/schema
git commit -m "feat(core): add seed taxonomy, language lists and JSON Schema export"
```

**Group A exit state.** `@repo/core` exports every business rule Phase 1 needs as pure, tested functions, plus the 20-family taxonomy and the 50 selectable languages, with JSON Schema committed for the Python side to generate from. Nothing here touches a network, a database or a GPU, so the whole group runs in CI in seconds.

---
