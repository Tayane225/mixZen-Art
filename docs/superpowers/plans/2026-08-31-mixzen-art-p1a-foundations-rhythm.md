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
- **Every task's GREEN step runs its type gate as well as its test command.** Group A: `pnpm turbo run check-types`. Group B: `ruff check` and `mypy`, both from `services/rhythm`. Vitest transpiles rather than type-checks and pytest does not type-check at all, so a suite can be fully green while the type gate is red — which is exactly what happened between Tasks A3 and A5 before it was caught. The gate is not optional and is not implied by a passing suite.
- **Python is linted and type-checked, not merely tested.** Python has no compiler, so without ruff and mypy the Group B half would have no equivalent of the gate that caught the TypeScript defect. Both are configured in Task B1 and must stay green for every task after it.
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
    "allowImportingTsExtensions": true,
    "skipLibCheck": true,
    "noEmit": true
  }
}
```

> `allowImportingTsExtensions` is **required**, not optional. The subpath imports in this package are written `#constants.ts` — extension included, which is what makes them resolve at runtime through the `imports` map. Without this flag `tsc` rejects every one of them with `TS5097`. It is only legal alongside `noEmit: true`, which is set above. Vitest transpiles and will happily run without it, so omitting it produces a suite that passes while `check-types` is red.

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
Expected: install succeeds and `@repo/core` is listed as a workspace project — that is this step's gate.

`check-types` **will fail here with `TS18003: No inputs were found in config file`**, because `packages/core/src/` has no files yet and tsc treats an empty `include` as a hard error rather than a no-op. This is expected and self-resolves in Task A2, which adds `src/smoke.test.ts` — matched by the `src/**/*.ts` include. Do **not** add a placeholder source file to silence it.

pnpm 11 also blocks `esbuild`'s postinstall script and requires `pnpm approve-builds`, which writes an `allowBuilds` block into `pnpm-workspace.yaml`. Accept it and commit it; it is a policy requirement, not a discretionary edit.

- [ ] **Step 6: Commit**

```bash
git add package.json pnpm-workspace.yaml turbo.json .nvmrc .gitignore tsconfig.base.json packages/core pnpm-lock.yaml
git commit -m "chore: scaffold turborepo workspace and @repo/core package"
```

> `pnpm-lock.yaml` is committed here. An uncommitted lockfile lets the next install silently resolve different versions, which would defeat the exact pins this task exists to establish. Extend the existing `.gitignore` rather than replacing it — it already carries `.superpowers/`.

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

  it('uses log-space distance, not linear: 95 against 140 resolves upward to 190', () => {
    // Linear distance would pick 95 (|95-140|=45 beats |190-140|=50).
    // Log space correctly prefers the octave: |log2(190/140)| < |log2(95/140)|.
    expect(resolveTempoOctave(95, 140)).toBeCloseTo(190, 10);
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

/**
 * The COMPUTED comparison. Deliberately narrower than `ScorecardSchema` in
 * `#schemas.ts`, which additionally carries `analyzerVersion`: this function
 * compares two measurements and has no way to know which analyzer produced
 * them, so the caller stamps the version when persisting. Do not "reconcile"
 * the two shapes by adding a version parameter here — the divergence is the
 * point.
 */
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
  /** Null when no naming cleared its confidence threshold. labelConfidence is
   *  still populated in that case — it records the rejected best guess, which
   *  both the eval harness and the user-correction flywheel consume. Do NOT
   *  add a refinement forcing confidence to zero when label is null: the
   *  classifier and the zero-shot fallback each return (None, confidence)
   *  below threshold, and that score is the information being kept. */
  label: z.string().nullable(),
  labelConfidence: z.number().min(0).max(1),
  labelSource: LabelSource,
});
export type RhythmProfile = z.infer<typeof RhythmProfile>;

export const ScorecardSchema = z.object({
  /** Which analyzer produced the two measurements this compares. Stamped by
   *  the caller when persisting; evaluateScorecard computes only the
   *  comparison fields below. The generated song's own profile is never
   *  persisted, so without this the scorecard's attribution is lost — and
   *  the scorecard is exactly what the eval harness reads to judge whether
   *  a new model version helped. */
  analyzerVersion: z.string().regex(/^rhythm@\d+\.\d+\.\d+$/),
  tempoDeltaBpm: z.number(),
  downbeatPhaseMs: z.number().min(0),
  meterMatch: z.boolean(),
  grooveCosine: z.number().min(-1).max(1),
  passed: z.boolean(),
});
/** The PERSISTED shape. Named distinctly from `Scorecard` in `#scorecard.ts`,
 *  which is the computed comparison without the version stamp — the barrel in
 *  Task A8 re-exports both, so one name for two shapes would be an ambiguous
 *  re-export as well as a lie about which layer you are holding. */
export type PersistedScorecard = z.infer<typeof ScorecardSchema>;

export const JobType = z.enum(['analyze', 'compose']);
export type JobType = z.infer<typeof JobType>;
export const JobStatus = z.enum(['queued', 'running', 'succeeded', 'failed']);
export type JobStatus = z.infer<typeof JobStatus>;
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

  it('ignores key order inside NESTED objects, not just at the top level', () => {
    const a = { ...base, params: { opts: { b: 2, a: 1 }, list: [{ y: 2, x: 1 }] } };
    const b = { ...base, params: { opts: { a: 1, b: 2 }, list: [{ x: 1, y: 2 }] } };
    expect(buildIdempotencyKey(a)).toBe(buildIdempotencyKey(b));
  });

  it('still distinguishes different nested values', () => {
    const a = { ...base, params: { opts: { a: 1 } } };
    const b = { ...base, params: { opts: { a: 2 } } };
    expect(buildIdempotencyKey(a)).not.toBe(buildIdempotencyKey(b));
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
  // Wrapped so this function has ONE error type. Letting Zod's native error
  // escape means Plan 1c's route handler, which catches ValidationError to
  // return a 400, would turn a bad durationSec into a 500 instead.
  let parsed: ComposeRequest;
  try {
    parsed = ComposeRequest.parse(raw);
  } catch (cause) {
    throw new ValidationError(
      `malformed compose request: ${cause instanceof Error ? cause.message : String(cause)}`,
    );
  }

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

## Group B — The rhythm analysis service

Group B is independent of Group A and may be worked in parallel: nothing in `services/rhythm` imports from `@repo/core`. The two meet only at the JSON Schema boundary, which Plan 1c wires up.

### Task B1: Python workspace, pinned dependencies, and the licence guard

**Files:**
- Create: `pyproject.toml` (uv workspace root), `services/rhythm/pyproject.toml`
- Create: `services/rhythm/rhythm/__init__.py`, `services/rhythm/rhythm/version.py`
- Test: `services/rhythm/tests/test_licence_guard.py`

**Interfaces:**
- Consumes: nothing.
- Produces: `ANALYZER_VERSION: str` (`"rhythm@1.0.0"`); a `uv` workspace where `uv run --package rhythm pytest` works.

- [ ] **Step 1: Write the failing test**

`services/rhythm/tests/test_licence_guard.py`:
```python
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
```

> The postprocessor path is `a2b.frames2beats.type` — `frames2beats` **is** the `Postprocessor` instance, not a wrapper holding one. An earlier draft of this plan had an extra `.postprocessor` hop that does not exist.

- [ ] **Step 2: Run it to verify it fails**

Run: `uv run --package rhythm pytest services/rhythm/tests/test_licence_guard.py -v`
Expected: FAIL — `ModuleNotFoundError: No module named 'beat_this'` (nothing is installed yet).

- [ ] **Step 3: Create the workspace and pin dependencies**

Root `pyproject.toml`:
```toml
[project]
name = "mixzen-art"
version = "0.0.0"
requires-python = ">=3.12,<3.13"
dependencies = []

[tool.uv.workspace]
members = ["services/*"]
```

`services/rhythm/pyproject.toml`:
```toml
[project]
name = "rhythm"
version = "1.0.0"
requires-python = ">=3.12,<3.13"
dependencies = [
    "torch==2.6.0",
    "torchaudio==2.6.0",
    "beat-this==1.1.0",
    "numpy==2.1.3",
    "soxr==1.1.0",
    "rotary-embedding-torch==0.9.1",
    "einops==0.8.1",
    "librosa==0.11.0",
    "soundfile==0.13.1",
    "transformers==4.57.1",
    "scikit-learn==1.7.2",
    "pydantic==2.12.3",
]

[dependency-groups]
dev = ["pytest==9.1.1", "pytest-cov==7.0.0", "ruff", "mypy"]

# CPU wheels, explicitly. A bare torch pin from default PyPI resolves to the
# CUDA-bundled build on Linux x86_64 — which is what Modal and CI build on —
# dragging in nvidia-cudnn (664 MB), cufft (211 MB), nccl (188 MB) and more as
# hard dependencies. This service never touches a GPU. The bloat is invisible
# on a Windows dev machine, where the same pin resolves to CPU anyway.
[[tool.uv.index]]
name = "pytorch-cpu"
url = "https://download.pytorch.org/whl/cpu"
explicit = true

[tool.uv.sources]
torch = { index = "pytorch-cpu" }
torchaudio = { index = "pytorch-cpu" }

[tool.pytest]
testpaths = ["tests"]
addopts = ["-ra", "--strict-markers"]
# Required: tests import tests.fixtures, train.*, eval.* and modal_app, none of
# which are part of the installed `rhythm` package. Without this every Group B
# task after B1 fails at collection.
pythonpath = ["."]

[tool.ruff]
target-version = "py312"
line-length = 100

[tool.ruff.lint]
select = ["E", "F", "W", "I", "UP", "B", "BLE", "SIM", "PTH"]

[tool.mypy]
python_version = "3.12"
strict = true
files = ["rhythm"]

# These libraries ship no type stubs; without the override, strict mode fails
# on their imports rather than on our own code.
[[tool.mypy.overrides]]
module = ["librosa.*", "beat_this.*", "soundfile.*", "sklearn.*", "joblib.*", "soxr.*", "transformers.*", "modal.*"]
ignore_missing_imports = true

[build-system]
requires = ["setuptools>=68"]
build-backend = "setuptools.build_meta"
```

> **Why every version is pinned exactly.** `beat_this` has *no upstream test CI* — no Python-version matrix, no NumPy 2 job — so upstream offers no compatibility guarantee and verification is entirely ours. Three specifics: the PyPI distribution is `beat-this` (hyphen) while the import package is `beat_this` (underscore); `rotary-embedding-torch` 0.9.1 silently requires `torch>=2.4`, lifting beat_this's declared floor; and `torchaudio` must match `torch` exactly because `LogMelSpect` keeps `torchaudio.transforms.MelSpectrogram` on the inference path, so torchaudio is not optional.
>
> NumPy is held at 2.1.3 rather than the newest release because that is the line the compatibility review actually reasoned about against beat_this's source. Python is 3.12 to match `services/compose`, which ACE-Step 1.5 constrains to `>=3.11,<3.13`.
>
> **This service must never share a Modal image with `services/compose`**, which pins `torch==2.10.0+cu128` from a custom index. The pins are mutually exclusive; two images is the design, not an accident.

`services/rhythm/rhythm/version.py`:
```python
"""Bump on ANY change that could alter output for identical input.

Written to every RhythmProfile. Without it a regression cannot be attributed
to a model version and the eval harness is meaningless.
"""

ANALYZER_VERSION = "rhythm@1.0.0"
```

`services/rhythm/rhythm/__init__.py`:
```python
from rhythm.version import ANALYZER_VERSION

__all__ = ["ANALYZER_VERSION"]
```

- [ ] **Step 4: Install and run the tests to verify they pass**

Run:
```bash
uv sync --package rhythm && uv run --package rhythm pytest services/rhythm/tests/test_licence_guard.py -v
```
Expected: PASS — 6 passed (four forbidden-module cases, the postprocessor check, and the version check). The first run downloads the beat_this `final0` checkpoint.

- [ ] **Step 5: Commit**

```bash
git add pyproject.toml uv.lock services/rhythm/pyproject.toml services/rhythm/rhythm services/rhythm/tests
git commit -m "chore(rhythm): pin dependencies and add non-commercial licence guard"
```

---

### Task B2: Synthetic ground truth — the test oracle

**Files:**
- Create: `services/rhythm/tests/fixtures.py`
- Test: `services/rhythm/tests/test_fixtures.py`

**Interfaces:**
- Consumes: nothing.
- Produces: `make_click_track(bpm: float, pulses_per_bar: int, bars: int, swing: float = 0.5, sr: int = 44100, subdivide: int = 2) -> tuple[np.ndarray, ClickTruth]` and `ClickTruth` (a dataclass carrying `bpm`, `pulses_per_bar`, `beat_times`, `downbeat_times`, `swing`).

Every measurement in this service is tested against audio whose correct answer is known **by construction**. That removes the need for a labelled corpus, makes the suite deterministic, and carries no rights encumbrance. Write it first and write it properly — every later task depends on it being right.

- [ ] **Step 1: Write the failing test**

`services/rhythm/tests/test_fixtures.py`:
```python
import numpy as np
import pytest

from tests.fixtures import make_click_track


def test_beat_count_matches_the_requested_grid() -> None:
    _, truth = make_click_track(bpm=120, pulses_per_bar=4, bars=8)
    assert len(truth.beat_times) == 32
    assert len(truth.downbeat_times) == 8


def test_beat_spacing_matches_the_requested_tempo() -> None:
    _, truth = make_click_track(bpm=120, pulses_per_bar=4, bars=4)
    gaps = np.diff(truth.beat_times)
    assert np.allclose(gaps, 0.5, atol=1e-9)  # 120 bpm -> 0.5 s per beat


def test_downbeats_fall_on_every_bar_boundary() -> None:
    _, truth = make_click_track(bpm=140, pulses_per_bar=7, bars=5)
    assert np.allclose(truth.downbeat_times, truth.beat_times[::7], atol=1e-9)


def test_audio_length_covers_the_whole_grid() -> None:
    audio, truth = make_click_track(bpm=100, pulses_per_bar=4, bars=4, sr=44100)
    expected_sec = truth.beat_times[-1] + 0.6
    assert abs(len(audio) / 44100 - expected_sec) < 0.05


def test_audio_is_mono_float32_and_bounded() -> None:
    audio, _ = make_click_track(bpm=120, pulses_per_bar=4, bars=2)
    assert audio.ndim == 1
    assert audio.dtype == np.float32
    assert np.max(np.abs(audio)) <= 1.0


def test_downbeats_are_accented_louder_than_offbeats() -> None:
    audio, truth = make_click_track(bpm=120, pulses_per_bar=4, bars=2, sr=44100)

    def peak_at(t: float) -> float:
        start = int(t * 44100)
        return float(np.max(np.abs(audio[start : start + 800])))

    assert peak_at(truth.downbeat_times[0]) > peak_at(truth.beat_times[1]) * 1.5


def _first_offbeat_sec(audio: np.ndarray, sr: int) -> float:
    loud = np.flatnonzero(np.abs(audio) > 0.15)
    starts = loud[np.concatenate(([True], np.diff(loud) > 200))]
    return float(starts[1]) / sr


def test_swing_places_the_offbeat_later_than_straight() -> None:
    """Asserts the DIRECTION and MAGNITUDE of the displacement, not merely that
    two waveforms differ — an inequality-only check would pass if a regression
    moved the offbeat earlier, or by the wrong amount. Downstream swing,
    groove-fingerprint and syncopation tests all measure exactly this."""
    sr = 44100
    straight, _ = make_click_track(bpm=120, pulses_per_bar=4, bars=2, swing=0.5, subdivide=2, sr=sr)
    swung, _ = make_click_track(bpm=120, pulses_per_bar=4, bars=2, swing=0.667, subdivide=2, sr=sr)

    straight_at = _first_offbeat_sec(straight, sr)
    swung_at = _first_offbeat_sec(swung, sr)

    assert straight_at == pytest.approx(0.25, abs=0.005), (
        f"straight offbeat landed at {straight_at:.4f}s, expected 0.25s "
        "(half of a 0.5s beat at 120bpm)"
    )
    assert swung_at == pytest.approx(0.3335, abs=0.005), (
        f"swung offbeat landed at {swung_at:.4f}s, expected 0.3335s (0.667 x 0.5s)"
    )
    assert swung_at > straight_at, "swing must delay the offbeat, not advance it"


def test_swing_is_rejected_when_it_would_be_ignored() -> None:
    with pytest.raises(ValueError, match="only applied"):
        make_click_track(bpm=120, pulses_per_bar=4, bars=2, swing=0.667, subdivide=3)


def test_rejects_non_positive_bpm() -> None:
    with pytest.raises(ValueError, match="bpm must be positive"):
        make_click_track(bpm=-60, pulses_per_bar=4, bars=2)


def test_is_deterministic() -> None:
    a, _ = make_click_track(bpm=133, pulses_per_bar=5, bars=3)
    b, _ = make_click_track(bpm=133, pulses_per_bar=5, bars=3)
    assert np.array_equal(a, b)
```

- [ ] **Step 2: Run it to verify it fails**

Run: `uv run --package rhythm pytest services/rhythm/tests/test_fixtures.py -v`
Expected: FAIL — `ModuleNotFoundError: No module named 'tests.fixtures'`.

- [ ] **Step 3: Implement**

`services/rhythm/tests/fixtures.py`:
```python
"""Programmatic click tracks with ground truth known by construction.

No third-party audio is used anywhere in the test suite: labels are exact,
quantity is unlimited, and there are no rights questions.
"""

from __future__ import annotations

from dataclasses import dataclass

import numpy as np


@dataclass(frozen=True)
class ClickTruth:
    bpm: float
    pulses_per_bar: int
    beat_times: np.ndarray
    downbeat_times: np.ndarray
    swing: float


def _click(sr: int, freq: float, amplitude: float, duration: float = 0.04) -> np.ndarray:
    """A short decaying sine burst — a percussive transient with a clean onset."""
    n = int(sr * duration)
    t = np.arange(n, dtype=np.float64) / sr
    envelope = np.exp(-t * 60.0)
    return (np.sin(2 * np.pi * freq * t) * envelope * amplitude).astype(np.float32)


def make_click_track(
    bpm: float,
    pulses_per_bar: int,
    bars: int,
    swing: float = 0.5,
    sr: int = 44100,
    subdivide: int = 2,
) -> tuple[np.ndarray, ClickTruth]:
    """Render a click track and return it with its exact grid.

    `swing` places the offbeat subdivision as a fraction of the beat:
    0.5 is straight, 0.667 is triplet swing.
    `subdivide` is how many notes per beat (1 = beats only, 2 = eighths).
    """
    if bpm <= 0:
        # Without this, a negative bpm yields a negative `start` in place(),
        # and Python's negative-index slicing writes the click into a valid but
        # WRONG region of the buffer — no exception, just a corrupted oracle.
        raise ValueError(f"bpm must be positive, got {bpm}")
    if not 0.0 < swing < 1.0:
        raise ValueError(f"swing must be in (0, 1), got {swing}")
    if pulses_per_bar < 1 or bars < 1 or subdivide < 1:
        raise ValueError("pulses_per_bar, bars and subdivide must all be >= 1")
    if subdivide != 2 and swing != 0.5:
        # swing is only applied on the two-subdivision path. Silently ignoring
        # it for subdivide=3 would hand back a straight triplet track to a
        # caller who asked for a swung one.
        raise ValueError(
            f"swing={swing} is ignored when subdivide={subdivide}; swing is only applied "
            "for subdivide=2. Pass subdivide=2, or leave swing at 0.5."
        )

    beat_sec = 60.0 / bpm
    total_beats = pulses_per_bar * bars
    beat_times = np.arange(total_beats, dtype=np.float64) * beat_sec
    downbeat_times = beat_times[::pulses_per_bar]

    tail = 0.6
    audio = np.zeros(int((beat_times[-1] + tail) * sr), dtype=np.float32)

    def place(at_sec: float, click: np.ndarray) -> None:
        start = int(round(at_sec * sr))
        if start < 0:
            raise ValueError(f"click placement at {at_sec}s falls before the track start")
        end = min(start + len(click), len(audio))
        audio[start:end] += click[: end - start]

    downbeat_click = _click(sr, freq=1800.0, amplitude=0.9)
    beat_click = _click(sr, freq=1200.0, amplitude=0.45)
    offbeat_click = _click(sr, freq=900.0, amplitude=0.22)

    downbeat_set = set(np.round(downbeat_times, 9).tolist())
    for beat_time in beat_times:
        is_downbeat = round(float(beat_time), 9) in downbeat_set
        place(beat_time, downbeat_click if is_downbeat else beat_click)
        # Offbeat subdivisions, positioned by the swing ratio.
        for k in range(1, subdivide):
            fraction = swing if subdivide == 2 else k / subdivide
            place(beat_time + fraction * beat_sec, offbeat_click)

    peak = float(np.max(np.abs(audio)))
    if peak > 1.0:
        audio = (audio / peak).astype(np.float32)

    return audio, ClickTruth(
        bpm=bpm,
        pulses_per_bar=pulses_per_bar,
        beat_times=beat_times,
        downbeat_times=downbeat_times,
        swing=swing,
    )
```

- [ ] **Step 4: Run the tests to verify they pass**

Run: `uv run --package rhythm pytest services/rhythm/tests/test_fixtures.py -v`
Expected: PASS — 8 passed.

- [ ] **Step 5: Commit**

```bash
git add services/rhythm/tests/fixtures.py services/rhythm/tests/test_fixtures.py
git commit -m "test(rhythm): add synthetic click-track fixtures with exact ground truth"
```

---

### Task B3: Audio decoding and beat/downbeat tracking

**Files:**
- Create: `services/rhythm/rhythm/decode.py`, `services/rhythm/rhythm/beats.py`
- Test: `services/rhythm/tests/test_beats.py`

**Interfaces:**
- Consumes: `make_click_track` (B2).
- Produces:
  - `decode(source: bytes | str | Path, target_sr: int) -> tuple[np.ndarray, int]` — mono float32
  - `track_beats(audio: np.ndarray, sr: int) -> BeatGrid`, where `BeatGrid` is a frozen dataclass of `beats: np.ndarray` and `downbeats: np.ndarray` (seconds)

- [ ] **Step 1: Write the failing test**

`services/rhythm/tests/test_beats.py`:
```python
import numpy as np
import pytest

from rhythm.beats import track_beats
from tests.fixtures import make_click_track

SR = 44100


@pytest.fixture(scope="module")
def four_four() -> tuple[np.ndarray, object]:
    # subdivide=1 is REQUIRED, not incidental. With offbeat clicks present,
    # beat_this locks onto the eighth-note grid at slower tempi: measured
    # 70 beats against 36 true at 90bpm, worst deviation 0.33s. On pure beat
    # clicks the same case is exact (36/36, 0.033s).
    return make_click_track(bpm=120, pulses_per_bar=4, bars=12, sr=SR, subdivide=1)


@pytest.mark.parametrize(
    ("bpm", "pulses_per_bar"),
    [
        pytest.param(120.0, 4, id="120bpm-4-4"),
        pytest.param(160.0, 7, id="160bpm-7-8"),
        pytest.param(90.0, 3, id="90bpm-3-4"),
    ],
)
def test_finds_every_beat_within_tolerance(bpm: float, pulses_per_bar: int) -> None:
    audio, truth = make_click_track(
        bpm=bpm, pulses_per_bar=pulses_per_bar, bars=12, sr=SR, subdivide=1
    )
    grid = track_beats(audio, SR)

    assert len(grid.beats) == len(truth.beat_times), (
        f"found {len(grid.beats)} beats, expected {len(truth.beat_times)}. "
        "A mismatch means the tracker locked onto a subdivision or dropped beats, "
        "and every downstream tempo and groove measurement inherits the error."
    )
    worst = max(float(np.min(np.abs(truth.beat_times - b))) for b in grid.beats)
    assert worst < 0.05, f"worst beat deviation {worst:.4f}s exceeds the 50ms tolerance"


def test_downbeats_are_a_subset_of_beats(four_four) -> None:
    """Structural invariant only. Downbeat ACCURACY is deliberately not asserted
    against synthetic clicks: beat_this is trained on real music, and on
    harmonic-free click tracks its downbeat precision is poor — 15 detected
    against 12 true at 4/4, and unusable at 7/8 and 3/4. Real meter accuracy is
    gated by the held-out real-audio evaluation in Task B11 instead.
    """
    audio, _ = four_four
    grid = track_beats(audio, SR)
    for downbeat in grid.downbeats:
        assert np.min(np.abs(grid.beats - downbeat)) < 1e-6, (
            f"downbeat at {downbeat:.4f}s does not coincide with any tracked beat"
        )


def test_beats_are_strictly_increasing(four_four) -> None:
    audio, _ = four_four
    grid = track_beats(audio, SR)
    assert np.all(np.diff(grid.beats) > 0)


def test_raises_on_silence() -> None:
    from rhythm.beats import NoBeatDetectedError

    with pytest.raises(NoBeatDetectedError):
        track_beats(np.zeros(SR * 10, dtype=np.float32), SR)


def test_raises_when_audio_is_too_short_to_establish_a_grid() -> None:
    from rhythm.beats import NoBeatDetectedError

    audio, _ = make_click_track(bpm=120, pulses_per_bar=4, bars=1, sr=SR)
    with pytest.raises(NoBeatDetectedError):
        track_beats(audio[: SR // 2], SR)
```

- [ ] **Step 2: Run it to verify it fails**

Run: `uv run --package rhythm pytest services/rhythm/tests/test_beats.py -v`
Expected: FAIL — `ModuleNotFoundError: No module named 'rhythm.beats'`.

- [ ] **Step 3: Implement**

`services/rhythm/rhythm/decode.py`:
```python
"""Audio decoding to mono float32 at a target sample rate."""

from __future__ import annotations

import io
from pathlib import Path

import librosa
import numpy as np

MAX_DURATION_SEC = 600  # 10 minutes; the spec rejects anything longer.


class UnsupportedAudioError(ValueError):
    """Raised for a codec we cannot decode, or audio outside the length bounds."""


def decode(source: bytes | str | Path, target_sr: int) -> tuple[np.ndarray, int]:
    handle = io.BytesIO(source) if isinstance(source, bytes) else source
    try:
        audio, sr = librosa.load(handle, sr=target_sr, mono=True)
    except Exception as exc:  # librosa surfaces backend errors untyped
        raise UnsupportedAudioError(f"could not decode audio: {exc}") from exc

    if audio.size == 0:
        raise UnsupportedAudioError("decoded audio is empty")
    if audio.size / sr > MAX_DURATION_SEC:
        raise UnsupportedAudioError(
            f"audio is {audio.size / sr:.0f}s, longer than the {MAX_DURATION_SEC}s limit"
        )
    return audio.astype(np.float32, copy=False), sr
```

`services/rhythm/rhythm/beats.py`:
```python
"""Beat and downbeat tracking via beat_this.

dbn=False is MANDATORY: the DBN postprocessor routes through madmom, whose
model files are CC BY-NC-SA (non-commercial). The MIT guarantee that makes
beat_this usable in this product holds only on the default minimal
postprocessor. Task B1 has a CI guard.
"""

from __future__ import annotations

from dataclasses import dataclass
from functools import lru_cache

import numpy as np

BEAT_THIS_CHECKPOINT = "final0"
MIN_BEATS_FOR_A_GRID = 4


class NoBeatDetectedError(ValueError):
    """The audio has no recoverable pulse — ambient, rubato or unaccompanied voice."""


@dataclass(frozen=True)
class BeatGrid:
    beats: np.ndarray      # seconds
    downbeats: np.ndarray  # seconds, a subset of `beats`


@lru_cache(maxsize=1)
def _tracker(device: str):
    # Imported lazily so the licence guard can run without loading torch.
    from beat_this.inference import Audio2Beats

    return Audio2Beats(checkpoint_path=BEAT_THIS_CHECKPOINT, device=device, dbn=False)


def track_beats(audio: np.ndarray, sr: int, device: str = "cpu") -> BeatGrid:
    if audio.size == 0 or not np.any(np.abs(audio) > 1e-6):
        raise NoBeatDetectedError("audio is silent")

    beats, downbeats = _tracker(device)(audio.astype(np.float32, copy=False), sr)
    beats = np.asarray(beats, dtype=np.float64)
    downbeats = np.asarray(downbeats, dtype=np.float64)

    if beats.size < MIN_BEATS_FOR_A_GRID:
        raise NoBeatDetectedError(
            f"found only {beats.size} beats; need at least {MIN_BEATS_FOR_A_GRID}"
        )
    return BeatGrid(beats=beats, downbeats=downbeats)
```

> `Audio2Beats` is used rather than `File2Beats` so decoding stays under our control and consistent with the rest of the pipeline. Note this only avoids `torchaudio.load` — `torchaudio.transforms.MelSpectrogram` remains on the inference path, which is why torchaudio is a pinned dependency rather than an optional one.

- [ ] **Step 4: Run the tests to verify they pass**

Run: `uv run --package rhythm pytest services/rhythm/tests/test_beats.py -v`
Expected: PASS — 6 passed.

- [ ] **Step 5: Commit**

```bash
git add services/rhythm/rhythm/decode.py services/rhythm/rhythm/beats.py services/rhythm/tests/test_beats.py
git commit -m "feat(rhythm): decode audio and track beats/downbeats with beat_this"
```

---

### Task B4: Tempo estimation with octave-error correction

**Files:**
- Create: `services/rhythm/rhythm/tempo.py`
- Test: `services/rhythm/tests/test_tempo.py`

**Interfaces:**
- Consumes: `BeatGrid` (B3), `make_click_track` (B2).
- Produces: `estimate_tempo(grid: BeatGrid) -> TempoEstimate` — a frozen dataclass of `bpm: float` and `confidence: float` (0–1), and `resolve_octave(candidate: float, reference: float) -> float`, the Python mirror of `@repo/core`'s `resolveTempoOctave`.

- [ ] **Step 1: Write the failing test**

`services/rhythm/tests/test_tempo.py`:
```python
import numpy as np
import pytest

from rhythm.beats import BeatGrid, track_beats
from rhythm.tempo import estimate_tempo, resolve_octave
from tests.fixtures import make_click_track

SR = 44100


@pytest.mark.parametrize("bpm", [70.0, 90.0, 101.0, 120.0, 128.0, 140.0, 174.0, 200.0])
def test_recovers_the_true_tempo_within_two_bpm(bpm: float) -> None:
    """subdivide=1 is REQUIRED: with offbeat clicks beat_this locks onto the
    eighth-note grid at slower tempi. The spread of tempi is deliberate — 140
    and 128 both FAIL under a median-of-intervals estimator (2.86 and 2.43 bpm
    error from frame quantisation alone), so a narrow parametrisation would
    hide a real regression. Measured worst case here: 0.35 bpm at 200, where
    beat_this tracks half-time and the octave resolution recovers it.
    """
    audio, _ = make_click_track(bpm=bpm, pulses_per_bar=4, bars=12, sr=SR, subdivide=1)
    estimate = estimate_tempo(track_beats(audio, SR))
    resolved = resolve_octave(estimate.bpm, bpm)
    assert abs(resolved - bpm) <= 2.0, (
        f"tempo {resolved:.2f} bpm differs from the true {bpm} by "
        f"{abs(resolved - bpm):.2f}, outside the 2 bpm product gate"
    )


def test_a_140_bpm_track_is_not_reported_as_70() -> None:
    audio, _ = make_click_track(bpm=140, pulses_per_bar=4, bars=12, sr=SR, subdivide=1)
    estimate = estimate_tempo(track_beats(audio, SR))
    assert abs(resolve_octave(estimate.bpm, 140.0) - 140.0) <= 2.0, (
        "a 140 bpm track resolved to a half-time reading"
    )


@pytest.mark.parametrize(
    ("label", "extra"),
    [
        pytest.param("single", [10.25], id="one-spurious-beat"),
        pytest.param("midpoint", [10.25, 14.75, 20.25], id="spurious-at-midpoint"),
        pytest.param("off-centre", [10.3, 14.8, 20.3], id="spurious-off-centre"),
        pytest.param("near-beat", [10.15, 14.85], id="spurious-near-beat"),
    ],
)
def test_spurious_beats_do_not_inflate_the_tempo(label: str, extra: list[float]) -> None:
    """Off-centre spurious beats are the hard case, and the reason a plain
    round-and-floor is not enough: a gap of 0.6 periods rounds to 1 and would be
    counted as a whole period, reading +3.14 bpm. Measured failures under
    weaker forms — flooring: 122.55 for a single midpoint beat; round-only:
    123.14 off-centre, 121.55 near-beat. Constructed grids, so these run fast
    and deterministically without invoking the model.
    """
    clean = np.arange(48) * 0.5  # exactly 120 bpm
    beats = np.sort(np.append(clean, extra))
    grid = BeatGrid(beats=beats, downbeats=beats[::4])

    estimate = estimate_tempo(grid)

    assert abs(estimate.bpm - 120.0) <= 2.0, (
        f"{label} spurious beats moved the tempo to {estimate.bpm:.2f}, "
        "outside the 2 bpm gate"
    )


def test_a_dropped_beat_does_not_deflate_the_tempo() -> None:
    clean = np.arange(48) * 0.5
    with_gap = np.delete(clean, 20)
    grid = BeatGrid(beats=with_gap, downbeats=with_gap[::4])

    assert abs(estimate_tempo(grid).bpm - 120.0) <= 2.0, (
        "a dropped beat moved the tempo outside the 2 bpm gate"
    )


def test_confidence_collapses_when_spurious_beats_are_the_majority() -> None:
    """The seed is a median, so a majority of spurious fragments corrupts it and
    the tempo goes wrong — measured at 240 bpm on a 120 grid. That is
    unavoidable; what matters is that confidence says so (0.200) rather than the
    caller trusting a bad number. Do not try to make this case return 120.
    """
    clean = np.arange(48) * 0.5
    beats = np.sort(np.append(clean, clean[:-1] + 0.3))
    grid = BeatGrid(beats=beats, downbeats=beats[::4])

    assert estimate_tempo(grid).confidence < 0.4, (
        "a majority-spurious grid reported confidence a caller would act on"
    )


def test_the_degraded_fallback_is_reported_as_untrustworthy() -> None:
    """When no gap sits close to an integer period the fallback uses the
    round-only filter measured at 122.55–123.14 bpm on spurious grids. It must
    never present as confident.
    """
    beats = np.cumsum(np.r_[0.0, np.tile([0.35, 0.65], 23)])
    grid = BeatGrid(beats=beats, downbeats=beats[::4])

    assert estimate_tempo(grid).confidence <= 0.3, "degraded fallback reported as trustworthy"


def test_discarded_gaps_cost_confidence() -> None:
    clean = np.arange(48) * 0.5
    spurious = np.sort(np.append(clean, [10.3, 14.8, 20.3]))

    clean_conf = estimate_tempo(BeatGrid(beats=clean, downbeats=clean[::4])).confidence
    spurious_conf = estimate_tempo(BeatGrid(beats=spurious, downbeats=spurious[::4])).confidence

    assert spurious_conf < clean_conf, (
        "discarding spurious gaps must cost confidence, or the caller cannot "
        "distinguish a clean grid from a salvaged one"
    )


def test_confidence_is_high_for_a_perfectly_regular_grid() -> None:
    grid = BeatGrid(beats=np.arange(32) * 0.5, downbeats=np.arange(8) * 2.0)
    assert estimate_tempo(grid).confidence > 0.95


def test_confidence_drops_when_the_grid_is_irregular() -> None:
    jittered = np.cumsum(np.array([0.5, 0.62, 0.41, 0.71, 0.44, 0.66, 0.39, 0.70]))
    grid = BeatGrid(beats=jittered, downbeats=jittered[::4])
    assert estimate_tempo(grid).confidence < 0.8


def test_resolve_octave_matches_the_typescript_contract() -> None:
    assert resolve_octave(70.0, 140.0) == pytest.approx(140.0)
    assert resolve_octave(280.0, 140.0) == pytest.approx(140.0)
    assert resolve_octave(44.0, 132.0) == pytest.approx(132.0)
    assert resolve_octave(396.0, 132.0) == pytest.approx(132.0)
    assert resolve_octave(100.0, 96.0) == pytest.approx(100.0)


def test_resolve_octave_uses_log_space_not_linear() -> None:
    """The discriminating case: linear distance would pick 95
    (|95-140|=45 < |190-140|=50), log space correctly picks 190.

    Every other case above resolves identically under either metric, so
    without this one a regression to linear distance would pass silently —
    and this function gates whether a generated song may ship.
    """
    assert resolve_octave(95.0, 140.0) == pytest.approx(190.0)


def test_resolve_octave_rejects_a_non_positive_reference() -> None:
    with pytest.raises(ValueError, match="must be positive"):
        resolve_octave(120.0, 0.0)
```

> The last two tests deliberately mirror `packages/core/src/tempo.test.ts` case for case. The two implementations must agree, because one runs at generation time and the other at verification time — a divergence would make songs pass in one place and fail in the other.

- [ ] **Step 2: Run it to verify it fails**

Run: `uv run --package rhythm pytest services/rhythm/tests/test_tempo.py -v`
Expected: FAIL — `ModuleNotFoundError: No module named 'rhythm.tempo'`.

- [ ] **Step 3: Implement**

`services/rhythm/rhythm/tempo.py`:
```python
"""Tempo from inter-beat intervals, with octave-error correction.

Mirrors packages/core/src/tempo.ts. Keep the two in step: one runs when a
song is generated, the other when it is verified.
"""

from __future__ import annotations

import math
from dataclasses import dataclass

import numpy as np

from rhythm.beats import BeatGrid

OCTAVE_FACTORS = (1.0, 2.0, 0.5, 3.0, 1.0 / 3.0)


@dataclass(frozen=True)
class TempoEstimate:
    bpm: float
    confidence: float


def estimate_tempo(grid: BeatGrid) -> TempoEstimate:
    beats = grid.beats
    gaps = np.diff(beats)
    if gaps.size == 0:
        raise ValueError("estimate_tempo: need at least two beats")

    seed = float(np.median(gaps))
    if seed <= 0:
        raise ValueError("estimate_tempo: non-positive median beat interval")

    # Count how many beat-periods each gap spans — 1 normally, 2 where the
    # tracker dropped a beat — then divide the FULL span by that total.
    #
    # Taking 60/median(gaps) instead inherits beat_this's ~20 ms frame
    # quantisation on EVERY interval: at 140 bpm the true 0.42857 s period
    # snaps to 0.42 s, i.e. 142.86 bpm — a 2.9 bpm error, outside the
    # product's 2 bpm gate, with no bug anywhere. Spreading the same
    # quantisation across the whole grid reduces the error to hundredths of a
    # bpm. Measured worst case over 70-200 bpm: 0.35 bpm, against 2.86 for
    # the median method.
    # Gaps rounding to zero are spurious detections splitting one true period
    # in two — DISCARD them rather than flooring to 1, which would count one
    # real period as two and bias the tempo upward. Measured: a single spurious
    # beat in a perfect 120 bpm grid reads 122.55 under the flooring form,
    # outside the 2 bpm gate. Dropped beats give gaps rounding to 2 and are
    # counted correctly either way. Excluded gaps leave BOTH sides of the
    # division, or the arithmetic no longer balances.
    # A gap must sit CLOSE to an integer number of periods to be trusted, not
    # merely round to one. A spurious detection at 0.3 of a period leaves gaps
    # of 0.6 and 0.4; rounding alone keeps the 0.6 side and counts it as a
    # whole period, reading +3.14 bpm. Genuine beats — including across a
    # dropped one, which gives a clean 2.0 — sit within a few percent.
    ratio = gaps / seed
    steps = np.round(ratio)
    close = np.abs(ratio - steps) <= 0.25
    usable = (steps >= 1) & close

    degraded = False
    if not bool(usable.any()):
        # Every gap missed the closeness window — pervasive jitter, or a seed
        # corrupted by majority-spurious detections. Fall back so a caller still
        # gets a number, but cap confidence hard: this path uses the round-only
        # filter measured at 122.55–123.14 bpm on spurious grids, and must never
        # be mistaken for a trustworthy reading.
        usable = steps >= 1
        degraded = True
    if not bool(usable.any()):
        raise ValueError("estimate_tempo: no usable beat intervals")

    period = float(gaps[usable].sum() / float(steps[usable].sum()))
    bpm = 60.0 / period

    # Confidence describes the tempo ACTUALLY returned: dispersion of the usable
    # gaps, each reduced to a single period, around that period. Computing it
    # from the raw gaps instead would leave it describing a number the function
    # no longer returns.
    per_period = gaps[usable] / steps[usable]
    mad = float(np.median(np.abs(per_period - period)))
    confidence = float(np.clip(1.0 - (mad / period) * 4.0, 0.0, 1.0))

    # Discarding gaps is itself evidence of an unreliable grid, so it costs
    # confidence rather than being invisible.
    confidence *= float(usable.sum()) / float(gaps.size)
    if degraded:
        confidence = min(confidence, 0.3)

    return TempoEstimate(bpm=bpm, confidence=confidence)


def resolve_octave(candidate: float, reference: float) -> float:
    """Return whichever multiple of `candidate` sits closest to `reference`
    in log space, so 70-vs-140 and 280-vs-140 both resolve to 140."""
    if candidate <= 0:
        raise ValueError("resolve_octave: candidate must be positive")
    if reference <= 0:
        raise ValueError("resolve_octave: reference must be positive")

    best, best_distance = candidate, math.inf
    for factor in OCTAVE_FACTORS:
        scaled = candidate * factor
        distance = abs(math.log2(scaled / reference))
        if distance < best_distance:
            best, best_distance = scaled, distance
    return best
```

- [ ] **Step 4: Run the tests to verify they pass**

Run: `uv run --package rhythm pytest services/rhythm/tests/test_tempo.py -v`
Expected: PASS — 9 passed (four parametrised tempo cases plus five others).

- [ ] **Step 5: Commit**

```bash
git add services/rhythm/rhythm/tempo.py services/rhythm/tests/test_tempo.py
git commit -m "feat(rhythm): estimate tempo with octave-error correction"
```

---

### Task B5: Meter detection from downbeat spacing

**Files:**
- Create: `services/rhythm/rhythm/meter.py`
- Test: `services/rhythm/tests/test_meter.py`

**Interfaces:**
- Consumes: `BeatGrid` (B3), `make_click_track` (B2).
- Produces: `detect_meter(grid: BeatGrid) -> str` returning one of the nine `Meter` values, and `METER_BY_PULSES: dict[int, str]`.

- [ ] **Step 1: Write the failing test**

`services/rhythm/tests/test_meter.py`:
```python
import numpy as np
import pytest

from rhythm.beats import BeatGrid, track_beats
from rhythm.meter import METER_BY_PULSES, detect_meter
from tests.fixtures import make_click_track

SR = 44100


def _grid(pulses_per_bar: int, bars: int = 8, beat_sec: float = 0.5) -> BeatGrid:
    beats = np.arange(pulses_per_bar * bars) * beat_sec
    return BeatGrid(beats=beats, downbeats=beats[::pulses_per_bar])


@pytest.mark.parametrize(
    ("pulses", "expected"),
    [(2, "2/4"), (3, "3/4"), (4, "4/4"), (5, "5/4"), (6, "6/8"), (7, "7/8"), (9, "9/8"), (12, "12/8"), (16, "16-beat")],
)
def test_maps_pulses_per_bar_to_meter(pulses: int, expected: str) -> None:
    assert detect_meter(_grid(pulses)) == expected


def test_every_meter_in_the_schema_is_reachable() -> None:
    expected = {"2/4", "3/4", "4/4", "5/4", "6/8", "7/8", "9/8", "12/8", "16-beat"}
    assert set(METER_BY_PULSES.values()) == expected


def test_tolerates_an_occasional_missed_downbeat() -> None:
    beats = np.arange(32) * 0.5
    downbeats = np.delete(beats[::4], 3)  # drop one bar line
    assert detect_meter(BeatGrid(beats=beats, downbeats=downbeats)) == "4/4"


def test_falls_back_to_four_four_when_downbeats_are_unusable() -> None:
    beats = np.arange(16) * 0.5
    assert detect_meter(BeatGrid(beats=beats, downbeats=beats[:1])) == "4/4"


def test_detects_four_four_from_real_synthesised_audio() -> None:
    """The ONLY end-to-end meter case the synthetic oracle can support.

    Measured on this fixture set: at 4/4 beat_this reports 15 downbeats against
    12 true, whose modal inter-downbeat span is 4 — so detect_meter resolves
    correctly. At 7/8 and 3/4 the modal span collapses to 1 and the meter is
    unrecoverable. That is beat_this being out of its training distribution on
    harmonic-free clicks, not a defect in detect_meter, whose logic is fully
    exercised by the constructed-grid tests above.

    Real meter accuracy is gated by the held-out real-audio evaluation in Task
    B11 at >= 80% exact match, which is where the spec puts the gate that means
    something.
    """
    audio, _ = make_click_track(bpm=120, pulses_per_bar=4, bars=12, sr=SR, subdivide=1)
    assert detect_meter(track_beats(audio, SR)) == "4/4", (
        "meter detection failed on the one synthetic case it can support"
    )
```

> **Do not add a 7/8 or 3/4 end-to-end meter test here.** An earlier draft of this plan had one; it fails, and it fails for a reason that says nothing about `detect_meter`. Beat *pulse* tracking on synthetic clicks is excellent (84/84 at 160 bpm 7/8, worst deviation 15 ms, with `subdivide=1`); downbeat tracking is not. The odd-meter logic is covered by the constructed-grid parametrisation.

- [ ] **Step 2: Run it to verify it fails**

Run: `uv run --package rhythm pytest services/rhythm/tests/test_meter.py -v`
Expected: FAIL — `ModuleNotFoundError: No module named 'rhythm.meter'`.

- [ ] **Step 3: Implement**

`services/rhythm/rhythm/meter.py`:
```python
"""Meter from the number of beats between consecutive downbeats.

A note on compound meters: beat_this reports a beat-level pulse, so a 6/8 bar
arrives as six pulses rather than two dotted-quarter beats. The mapping below
is therefore pulse-count based and is exact for the synthetic fixtures. How
well it holds on real compound-meter recordings is an empirical question the
eval harness (Task B11) measures rather than assumes.
"""

from __future__ import annotations

from collections import Counter

import numpy as np

from rhythm.beats import BeatGrid

METER_BY_PULSES: dict[int, str] = {
    2: "2/4",
    3: "3/4",
    4: "4/4",
    5: "5/4",
    6: "6/8",
    7: "7/8",
    9: "9/8",
    12: "12/8",
    16: "16-beat",
}

DEFAULT_METER = "4/4"


def detect_meter(grid: BeatGrid) -> str:
    if grid.downbeats.size < 2 or grid.beats.size < 2:
        return DEFAULT_METER

    # Count beats between successive downbeats by locating each downbeat on the
    # beat grid, which is robust to small timing differences between the arrays.
    indices = [int(np.argmin(np.abs(grid.beats - d))) for d in grid.downbeats]
    spans = [b - a for a, b in zip(indices, indices[1:]) if b > a]
    if not spans:
        return DEFAULT_METER

    most_common, _ = Counter(spans).most_common(1)[0]
    return METER_BY_PULSES.get(most_common, DEFAULT_METER)
```

> A dropped bar line produces one double-length span, so the **mode** is used rather than the mean — an average would report 4.6 pulses for a 4/4 track with one missed downbeat and fall through to the default.

- [ ] **Step 4: Run the tests to verify they pass**

Run: `uv run --package rhythm pytest services/rhythm/tests/test_meter.py -v`
Expected: PASS — 13 passed (nine parametrised mappings plus four others).

- [ ] **Step 5: Commit**

```bash
git add services/rhythm/rhythm/meter.py services/rhythm/tests/test_meter.py
git commit -m "feat(rhythm): detect meter from downbeat spacing"
```

---

### Task B6: Groove fingerprint, swing ratio and syncopation

**Files:**
- Create: `services/rhythm/rhythm/models.py`, `services/rhythm/rhythm/groove.py`
- Test: `services/rhythm/tests/test_groove.py`

**Interfaces:**
- Consumes: `BeatGrid` (B3), `make_click_track` (B2).
- Produces:
  - `models.py`: `GROOVE_TICKS_PER_BEAT = 48`, `GROOVE_FINGERPRINT_LENGTH = 192`, `CLAP_EMBEDDING_DIM = 512`, `CLAP_SAMPLE_RATE = 48000`, `CLAP_WINDOW_SEC = 10` — **the single definition of these constants for the whole service.** No other module may redefine them.
  - `groove.py`: `analyze_groove(audio: np.ndarray, sr: int, grid: BeatGrid) -> GrooveFeatures`, a frozen dataclass of `fingerprint: np.ndarray` (length 192), `swing_ratio: float`, `syncopation_index: float`.

The fingerprint folds one **bar** onto 192 bins, not a fixed four beats. Bar-normalisation is what makes a 7/8 groove representable at all, and comparisons across different meters are already prevented by `meterMatch` in the scorecard.

- [ ] **Step 1: Write the failing test**

`services/rhythm/tests/test_groove.py`:
```python
import numpy as np
import pytest

from rhythm.beats import track_beats
from rhythm.groove import analyze_groove
from rhythm.models import GROOVE_FINGERPRINT_LENGTH
from tests.fixtures import make_click_track

SR = 44100


@pytest.fixture(scope="module")
def straight_four() -> tuple:
    audio, truth = make_click_track(bpm=120, pulses_per_bar=4, bars=12, sr=SR, subdivide=1)
    return audio, truth, track_beats(audio, SR)


def test_fingerprint_has_the_contracted_length(straight_four) -> None:
    audio, _, grid = straight_four
    assert analyze_groove(audio, SR, grid).fingerprint.shape == (GROOVE_FINGERPRINT_LENGTH,)


def test_fingerprint_is_finite_and_non_negative(straight_four) -> None:
    audio, _, grid = straight_four
    fp = analyze_groove(audio, SR, grid).fingerprint
    assert np.all(np.isfinite(fp))
    assert np.all(fp >= 0.0)


def test_fingerprint_peaks_on_the_four_beat_positions(straight_four) -> None:
    audio, _, grid = straight_four
    fp = analyze_groove(audio, SR, grid).fingerprint
    # 4/4 folded onto 192 bins puts beats at 0, 48, 96, 144.
    on_beat = np.concatenate([fp[(b - 3) % 192 : b + 4] if b else fp[:4] for b in (0, 48, 96, 144)])
    off_beat = fp[20:44]
    assert on_beat.max() > off_beat.max() * 3


def test_identical_input_gives_an_identical_fingerprint(straight_four) -> None:
    audio, _, grid = straight_four
    a = analyze_groove(audio, SR, grid).fingerprint
    b = analyze_groove(audio, SR, grid).fingerprint
    assert np.array_equal(a, b)


@pytest.mark.parametrize(
    "target_swing",
    [
        pytest.param(0.5, id="straight-eighths"),
        pytest.param(0.6, id="light-swing"),
        pytest.param(0.667, id="triplet-swing"),
        pytest.param(0.75, id="hard-swing"),
    ],
)
def test_swing_ratio_recovers_the_generated_swing(target_swing: float) -> None:
    """Uses the GROUND-TRUTH grid, not beat_this's. beat_this tracks swung click
    tracks poorly — 25 of 48 beats at swing 0.667, 13 of 48 at 0.6 — because
    harmonic-free swung clicks sit outside its training distribution. Routing
    through it would measure the tracker, not the swing: the same measurement
    reads 0.6208 on the tracked grid and 0.6983 on the true one. Real-audio
    behaviour is gated by the held-out evaluation instead.

    A consistent +0.03 bias is expected and deliberately NOT corrected: the peak
    of a decaying click lags its true onset. Correcting a bias measured only on
    synthetic clicks would be overfitting to the fixture.
    """
    audio, truth = make_click_track(
        bpm=120, pulses_per_bar=4, bars=12, sr=SR, swing=target_swing, subdivide=2
    )
    grid = BeatGrid(beats=truth.beat_times, downbeats=truth.downbeat_times)

    features = analyze_groove(audio, SR, grid)

    assert features.swing_ratio == pytest.approx(target_swing, abs=0.06), (
        f"swing_ratio {features.swing_ratio:.4f} does not recover the generated "
        f"{target_swing}; this feature is a classifier input and a scorecard component"
    )


def test_swing_ratio_increases_with_swing() -> None:
    """Monotonicity is the property the classifier actually depends on, and
    unlike absolute calibration it survives the +0.03 onset-lag bias."""

    def measured(target: float) -> float:
        audio, truth = make_click_track(
            bpm=120, pulses_per_bar=4, bars=12, sr=SR, swing=target, subdivide=2
        )
        grid = BeatGrid(beats=truth.beat_times, downbeats=truth.downbeat_times)
        return analyze_groove(audio, SR, grid).swing_ratio

    values = [measured(s) for s in (0.5, 0.6, 0.667, 0.75)]

    assert values == sorted(values), (
        f"swing_ratio must rise monotonically with swing, got {values}"
    )


def test_syncopation_is_low_for_an_on_beat_pattern(straight_four) -> None:
    audio, _, grid = straight_four
    assert analyze_groove(audio, SR, grid).syncopation_index < 0.35


def test_syncopation_is_bounded_to_the_unit_interval() -> None:
    audio, _ = make_click_track(bpm=110, pulses_per_bar=4, bars=10, sr=SR, swing=0.62, subdivide=2)
    value = analyze_groove(audio, SR, track_beats(audio, SR)).syncopation_index
    assert 0.0 <= value <= 1.0


def test_a_different_groove_produces_a_different_fingerprint(straight_four) -> None:
    audio_a, _, grid_a = straight_four
    fp_a = analyze_groove(audio_a, SR, grid_a).fingerprint
    audio_b, _ = make_click_track(bpm=120, pulses_per_bar=3, bars=12, sr=SR, subdivide=1)
    fp_b = analyze_groove(audio_b, SR, track_beats(audio_b, SR)).fingerprint
    denom = np.linalg.norm(fp_a) * np.linalg.norm(fp_b)
    assert float(fp_a @ fp_b) / denom < 0.95
```

- [ ] **Step 2: Run it to verify it fails**

Run: `uv run --package rhythm pytest services/rhythm/tests/test_groove.py -v`
Expected: FAIL — `ModuleNotFoundError: No module named 'rhythm.models'`.

- [ ] **Step 3: Implement**

`services/rhythm/rhythm/models.py`:
```python
"""The single definition of the service's shared constants and wire models.

Every other module imports from here. Two definitions of a dimension will
drift, and a drifted dimension surfaces as a silent schema-validation failure
a long way from its cause.
"""

from __future__ import annotations

from pydantic import BaseModel, ConfigDict
from pydantic.alias_generators import to_camel

GROOVE_TICKS_PER_BEAT = 48
GROOVE_FINGERPRINT_LENGTH = 192  # one bar, normalised
CLAP_EMBEDDING_DIM = 512
CLAP_SAMPLE_RATE = 48_000
CLAP_WINDOW_SEC = 10
ANALYSIS_SAMPLE_RATE = 44_100


class Wire(BaseModel):
    """Base for anything crossing the TypeScript boundary.

    camelCase on the wire in BOTH languages, so no snake_case translation
    layer exists anywhere in the system.
    """

    model_config = ConfigDict(
        alias_generator=to_camel,
        populate_by_name=True,
        extra="forbid",
    )
```

`services/rhythm/rhythm/groove.py`:
```python
"""Groove fingerprint, swing ratio and syncopation index.

The fingerprint folds ONE BAR onto GROOVE_FINGERPRINT_LENGTH bins. Bar
normalisation (rather than a fixed four beats) is what lets 7/8 and 16-beat
cycles be represented; cross-meter comparison is prevented upstream by the
scorecard's meterMatch gate.
"""

from __future__ import annotations

from dataclasses import dataclass

import librosa
import numpy as np

from rhythm.beats import BeatGrid
from rhythm.models import GROOVE_FINGERPRINT_LENGTH

HOP_LENGTH = 512


@dataclass(frozen=True)
class GrooveFeatures:
    fingerprint: np.ndarray
    swing_ratio: float
    syncopation_index: float


def _onset_envelope(audio: np.ndarray, sr: int) -> tuple[np.ndarray, np.ndarray]:
    """Percussive-only onset strength, so harmony does not colour the groove."""
    _, percussive = librosa.effects.hpss(audio)
    envelope = librosa.onset.onset_strength(y=percussive, sr=sr, hop_length=HOP_LENGTH)
    times = librosa.times_like(envelope, sr=sr, hop_length=HOP_LENGTH)
    return envelope, times


def _fold_onto_bar(envelope: np.ndarray, times: np.ndarray, grid: BeatGrid) -> np.ndarray:
    length = GROOVE_FINGERPRINT_LENGTH
    if grid.downbeats.size < 2:
        return np.zeros(length, dtype=np.float64)

    # Continuous bar position; restrict to the span the downbeats actually
    # cover so np.interp never extrapolates beyond the observed grid.
    inside = (times >= grid.downbeats[0]) & (times <= grid.downbeats[-1])
    if not np.any(inside):
        return np.zeros(length, dtype=np.float64)

    bar_position = np.interp(
        times[inside], grid.downbeats, np.arange(grid.downbeats.size, dtype=np.float64)
    )
    fraction = np.mod(bar_position, 1.0)
    bins = np.minimum((fraction * length).astype(np.int64), length - 1)

    fingerprint = np.bincount(bins, weights=envelope[inside], minlength=length)
    peak = float(fingerprint.max())
    return fingerprint / peak if peak > 0 else fingerprint


def _swing_ratio(envelope: np.ndarray, times: np.ndarray, grid: BeatGrid) -> float:
    """Median position of offbeat onsets within their beat.

    0.5 is straight; ~0.667 is triplet swing. Returns 0.5 when there are no
    offbeats to measure, which is the correct reading for beat-only material.
    """
    peaks = librosa.util.peak_pick(
        envelope, pre_max=3, post_max=3, pre_avg=3, post_avg=5, delta=0.2, wait=3
    )
    if peaks.size == 0 or grid.beats.size < 2:
        return 0.5

    onset_times = times[peaks]
    inside = (onset_times >= grid.beats[0]) & (onset_times <= grid.beats[-1])
    if not np.any(inside):
        return 0.5

    beat_position = np.interp(
        onset_times[inside], grid.beats, np.arange(grid.beats.size, dtype=np.float64)
    )
    fraction = np.mod(beat_position, 1.0)
    offbeats = fraction[(fraction > 0.3) & (fraction < 0.8)]
    return float(np.median(offbeats)) if offbeats.size else 0.5


def _syncopation_index(fingerprint: np.ndarray, pulses_per_bar: int) -> float:
    """Share of onset energy landing away from the bar's pulse positions."""
    length = fingerprint.size
    total = float(fingerprint.sum())
    if total <= 0 or pulses_per_bar < 1:
        return 0.0

    tolerance = max(1, length // (pulses_per_bar * 8))
    on_pulse = np.zeros(length, dtype=bool)
    for pulse in range(pulses_per_bar):
        centre = round(pulse * length / pulses_per_bar)
        for offset in range(-tolerance, tolerance + 1):
            on_pulse[(centre + offset) % length] = True

    return float(fingerprint[~on_pulse].sum() / total)


def analyze_groove(audio: np.ndarray, sr: int, grid: BeatGrid) -> GrooveFeatures:
    envelope, times = _onset_envelope(audio, sr)
    fingerprint = _fold_onto_bar(envelope, times, grid)

    pulses_per_bar = 4
    if grid.downbeats.size >= 2 and grid.beats.size >= 2:
        indices = [int(np.argmin(np.abs(grid.beats - d))) for d in grid.downbeats]
        spans = [b - a for a, b in zip(indices, indices[1:]) if b > a]
        if spans:
            pulses_per_bar = int(np.median(spans))

    return GrooveFeatures(
        fingerprint=fingerprint,
        swing_ratio=_swing_ratio(envelope, times, grid),
        syncopation_index=_syncopation_index(fingerprint, pulses_per_bar),
    )
```

- [ ] **Step 4: Run the tests to verify they pass**

Run: `uv run --package rhythm pytest services/rhythm/tests/test_groove.py -v`
Expected: PASS — 9 passed.

- [ ] **Step 5: Commit**

```bash
git add services/rhythm/rhythm/models.py services/rhythm/rhythm/groove.py services/rhythm/tests/test_groove.py
git commit -m "feat(rhythm): add groove fingerprint, swing ratio and syncopation index"
```

---

### Task B7: Deterministic CLAP embeddings

**Files:**
- Create: `services/rhythm/rhythm/embed.py`
- Test: `services/rhythm/tests/test_embed.py`

**Interfaces:**
- Consumes: constants from `rhythm/models.py` (B6).
- Produces: `embed_audio(audio: np.ndarray, sr: int) -> np.ndarray` (512-d, L2-normalised) and `embed_texts(texts: Sequence[str]) -> np.ndarray` (N×512), plus `load_clap()`.

**This task exists because `ClapProcessor` is not deterministic.** Its feature extractor defaults to `truncation="rand_trunc"`, which *randomly crops* any clip longer than the model's 10-second window — so the same file yields a different embedding on every call. Unhandled, that silently poisons both the training set and any cached lookup, and the resulting classifier degradation would be almost impossible to trace. The fix is to slice the audio into fixed 10-second windows ourselves, so no individual call ever exceeds the window and no random cropping can occur.

- [ ] **Step 1: Write the failing test**

`services/rhythm/tests/test_embed.py`:
```python
import numpy as np
import pytest

from rhythm.embed import embed_audio, embed_texts
from rhythm.models import CLAP_EMBEDDING_DIM, CLAP_SAMPLE_RATE
from tests.fixtures import make_click_track

SR = 44100


@pytest.fixture(scope="module")
def long_audio() -> np.ndarray:
    # 30 seconds — comfortably beyond CLAP's 10 s window, where the
    # non-determinism appears.
    audio, _ = make_click_track(bpm=120, pulses_per_bar=4, bars=15, sr=SR)
    return audio


def test_embedding_has_the_contracted_dimensionality(long_audio) -> None:
    assert embed_audio(long_audio, SR).shape == (CLAP_EMBEDDING_DIM,)


def test_embedding_is_l2_normalised(long_audio) -> None:
    assert float(np.linalg.norm(embed_audio(long_audio, SR))) == pytest.approx(1.0, abs=1e-5)


def test_embedding_is_deterministic_across_calls_for_long_audio(long_audio) -> None:
    """The regression guard for ClapProcessor's random truncation."""
    first = embed_audio(long_audio, SR)
    second = embed_audio(long_audio, SR)
    assert np.allclose(first, second, atol=1e-6)


def test_embedding_is_deterministic_for_short_audio() -> None:
    audio, _ = make_click_track(bpm=120, pulses_per_bar=4, bars=2, sr=SR)
    assert np.allclose(embed_audio(audio, SR), embed_audio(audio, SR), atol=1e-6)


def test_different_audio_gives_different_embeddings(long_audio) -> None:
    other, _ = make_click_track(bpm=70, pulses_per_bar=3, bars=15, sr=SR)
    assert float(embed_audio(long_audio, SR) @ embed_audio(other, SR)) < 0.999


def test_text_embeddings_match_the_audio_space(long_audio) -> None:
    texts = embed_texts(["a fast drum groove", "a slow ambient drone"])
    assert texts.shape == (2, CLAP_EMBEDDING_DIM)
    assert np.allclose(np.linalg.norm(texts, axis=1), 1.0, atol=1e-5)
    # Same space, so a dot product is meaningful.
    assert embed_audio(long_audio, SR) @ texts[0] != 0.0


def test_resamples_input_to_the_clap_rate() -> None:
    audio, _ = make_click_track(bpm=120, pulses_per_bar=4, bars=6, sr=22050)
    assert embed_audio(audio, 22050).shape == (CLAP_EMBEDDING_DIM,)


def test_rejects_empty_audio() -> None:
    with pytest.raises(ValueError, match="empty"):
        embed_audio(np.zeros(0, dtype=np.float32), CLAP_SAMPLE_RATE)
```

- [ ] **Step 2: Run it to verify it fails**

Run: `uv run --package rhythm pytest services/rhythm/tests/test_embed.py -v`
Expected: FAIL — `ModuleNotFoundError: No module named 'rhythm.embed'`.

- [ ] **Step 3: Implement**

`services/rhythm/rhythm/embed.py`:
```python
"""CLAP embeddings, made deterministic.

Three upstream traps are handled here, all of them silent failures:

1. ClapProcessor defaults to truncation="rand_trunc" and RANDOMLY CROPS any
   clip longer than the 10 s window, so the same file embeds differently on
   every call. We slice into fixed windows ourselves and mean-pool, so no
   single call ever exceeds the window.
2. The processor kwarg is `audio=`, not the `audios=` still shown on the
   model card. The wrong name is accepted and yields no audio features.
3. get_audio_features() returns an output object, not a bare tensor, in
   current transformers. Read .pooler_output when present.

Checkpoint: laion/larger_clap_music (Apache-2.0, music-trained). The
music-native alternatives — MERT, MuQ, AudioMAE — are all CC-BY-NC and
cannot ship in this product.
"""

from __future__ import annotations

from collections.abc import Sequence
from functools import lru_cache

import librosa
import numpy as np
import torch

from rhythm.models import CLAP_EMBEDDING_DIM, CLAP_SAMPLE_RATE, CLAP_WINDOW_SEC

CLAP_CHECKPOINT = "laion/larger_clap_music"
_WINDOW_SAMPLES = CLAP_SAMPLE_RATE * CLAP_WINDOW_SEC


@lru_cache(maxsize=1)
def load_clap() -> tuple[object, object]:
    from transformers import ClapModel, ClapProcessor

    model = ClapModel.from_pretrained(CLAP_CHECKPOINT)
    model.eval()
    return model, ClapProcessor.from_pretrained(CLAP_CHECKPOINT)


def _as_vector(output: object) -> torch.Tensor:
    return getattr(output, "pooler_output", output)


def _l2(vector: np.ndarray) -> np.ndarray:
    norm = float(np.linalg.norm(vector))
    return vector / norm if norm > 0 else vector


def _fixed_windows(audio: np.ndarray) -> tuple[list[np.ndarray], np.ndarray]:
    """Deterministic 10 s windows covering the whole clip.

    For audio at least one window long the FINAL window is aligned to the END
    of the clip rather than zero-padded. An earlier draft padded a short tail
    and discarded anything under a quarter window, which made the embedding
    jump across a sample-count boundary: one sample under the threshold dropped
    the tail entirely, one sample over diluted the pooled mean with a
    75%-silent window at equal weight. Both are the "same content embeds
    differently" failure this module exists to remove. The final window
    overlaps its predecessor, weighting the closing seconds slightly more —
    continuous, and far preferable to a cliff.
    """
    n = audio.size
    window = _WINDOW_SAMPLES
    if n <= window:
        padded = np.zeros(window, dtype=np.float32)
        padded[:n] = audio
        return [padded], np.array([float(n)])

    starts = list(range(0, n - window + 1, window))
    weights = [float(window)] * len(starts)

    covered = starts[-1] + window
    if covered < n:
        starts.append(n - window)
        weights.append(float(n - covered))

    windows = [audio[s : s + window].astype(np.float32, copy=False) for s in starts]
    return windows, np.asarray(weights, dtype=np.float64)


def embed_audio(audio: np.ndarray, sr: int) -> np.ndarray:
    if audio.size == 0:
        raise ValueError("embed_audio: audio is empty")

    if sr != CLAP_SAMPLE_RATE:
        audio = librosa.resample(
            audio.astype(np.float32, copy=False), orig_sr=sr, target_sr=CLAP_SAMPLE_RATE
        )

    model, processor = load_clap()
    windows, weights = _fixed_windows(audio.astype(np.float32, copy=False))

    inputs = processor(
        audio=windows,  # NOT audios= — see the module docstring
        sampling_rate=CLAP_SAMPLE_RATE,
        return_tensors="pt",
    )
    with torch.no_grad():
        features = _as_vector(model.get_audio_features(**inputs))

    # Weighted by novel samples, not a flat mean. A small remainder yields an
    # end-aligned window ~99% identical to its predecessor; at equal weight
    # 0.1s of new audio would count for a quarter of the embedding. Measured:
    # cosine between two different tracks 0.999175 flat vs 0.998296 weighted.
    stacked = features.cpu().numpy().astype(np.float64)
    pooled = (stacked * weights[:, None]).sum(axis=0) / weights.sum()
    assert pooled.shape == (CLAP_EMBEDDING_DIM,), f"unexpected CLAP dim {pooled.shape}"
    return _l2(pooled)


def embed_texts(texts: Sequence[str]) -> np.ndarray:
    if not texts:
        raise ValueError("embed_texts: no texts given")

    model, processor = load_clap()
    inputs = processor(text=list(texts), return_tensors="pt", padding=True)
    with torch.no_grad():
        features = _as_vector(model.get_text_features(**inputs))

    matrix = features.cpu().numpy().astype(np.float64)
    if matrix.shape[1] != CLAP_EMBEDDING_DIM:
        # embed_audio asserts its shape; without the same guard here a
        # wrong-but-consistent dimension would pass through np.vstack silently.
        raise ValueError(
            f"CLAP text features have dimension {matrix.shape[1]}, expected {CLAP_EMBEDDING_DIM}; "
            "audio and text embeddings must share a space for zero-shot matching to mean anything"
        )
    return np.vstack([_l2(row) for row in matrix])
```

> Pooling across windows before normalising means a three-minute track and a thirty-second excerpt of it land close together in the embedding space, which is what the classifier needs. The pooling is weighted by novel content so that a short end-aligned tail cannot dominate.

- [ ] **Step 4: Run the tests to verify they pass**

Run: `uv run --package rhythm pytest services/rhythm/tests/test_embed.py -v`
Expected: PASS — 8 passed. The first run downloads the checkpoint (~1.7 GB).

- [ ] **Step 5: Commit**

```bash
git add services/rhythm/rhythm/embed.py services/rhythm/tests/test_embed.py
git commit -m "feat(rhythm): add deterministic CLAP audio and text embeddings"
```

---

### Task B8: The feature vector and the classifier head

**Files:**
- Create: `services/rhythm/rhythm/classify.py`
- Test: `services/rhythm/tests/test_classify.py`

**Interfaces:**
- Consumes: constants from `rhythm/models.py` (B6).
- Produces:
  - `METER_ORDER: tuple[str, ...]` (the nine meters, fixed order)
  - `RHYTHM_FEATURE_DIM = 204`, `FEATURE_DIM = 716`
  - `build_features(*, embedding, tempo_bpm, meter, swing_ratio, syncopation_index, fingerprint, use_embedding=True, use_rhythm=True) -> np.ndarray`
  - `RhythmClassifier` with `.load(path)`, `.predict(features) -> tuple[str | None, float]`, `.save(path)`

The `use_embedding` / `use_rhythm` switches are not a convenience — they are how Task B9 measures the three ablations the spec requires. The spec is explicit that CLAP is timbre-biased and that the hand-crafted features are expected to carry the rhythmic signal; that claim has to be *measured*, so the ablation must be a first-class parameter rather than a code edit.

- [ ] **Step 1: Write the failing test**

`services/rhythm/tests/test_classify.py`:
```python
import numpy as np
import pytest

from rhythm.classify import (
    FEATURE_DIM,
    METER_ORDER,
    RHYTHM_FEATURE_DIM,
    RhythmClassifier,
    build_features,
)
from rhythm.models import CLAP_EMBEDDING_DIM, GROOVE_FINGERPRINT_LENGTH


def _parts(meter: str = "4/4", tempo: float = 120.0) -> dict:
    return {
        "embedding": np.full(CLAP_EMBEDDING_DIM, 0.01),
        "tempo_bpm": tempo,
        "meter": meter,
        "swing_ratio": 0.5,
        "syncopation_index": 0.3,
        "fingerprint": np.full(GROOVE_FINGERPRINT_LENGTH, 0.5),
    }


def test_full_feature_vector_has_the_contracted_width() -> None:
    assert build_features(**_parts()).shape == (FEATURE_DIM,)
    assert FEATURE_DIM == CLAP_EMBEDDING_DIM + RHYTHM_FEATURE_DIM


def test_embedding_only_ablation_drops_the_rhythm_block() -> None:
    features = build_features(**_parts(), use_rhythm=False)
    assert features.shape == (CLAP_EMBEDDING_DIM,)


def test_rhythm_only_ablation_drops_the_embedding() -> None:
    features = build_features(**_parts(), use_embedding=False)
    assert features.shape == (RHYTHM_FEATURE_DIM,)


def test_at_least_one_feature_block_is_required() -> None:
    with pytest.raises(ValueError, match="at least one"):
        build_features(**_parts(), use_embedding=False, use_rhythm=False)


def test_meter_is_one_hot_encoded_in_a_fixed_order() -> None:
    assert len(METER_ORDER) == 9
    a = build_features(**_parts(meter="4/4"), use_embedding=False)
    b = build_features(**_parts(meter="7/8"), use_embedding=False)
    assert not np.array_equal(a, b)
    # exactly one meter position set in each
    assert a[1:10].sum() == pytest.approx(1.0)
    assert b[1:10].sum() == pytest.approx(1.0)


def test_tempo_is_scaled_into_a_comparable_range() -> None:
    slow = build_features(**_parts(tempo=60.0), use_embedding=False)
    fast = build_features(**_parts(tempo=180.0), use_embedding=False)
    assert 0.0 <= slow[0] <= 1.0 and 0.0 <= fast[0] <= 1.0
    assert fast[0] > slow[0]


def test_rejects_a_wrong_length_fingerprint() -> None:
    parts = _parts()
    parts["fingerprint"] = np.zeros(10)
    with pytest.raises(ValueError, match="fingerprint"):
        build_features(**parts)


def test_rejects_an_unknown_meter() -> None:
    with pytest.raises(ValueError, match="meter"):
        build_features(**_parts(meter="11/16"))


def test_classifier_round_trips_through_disk(tmp_path) -> None:
    rng = np.random.default_rng(0)
    x = rng.normal(size=(60, FEATURE_DIM))
    y = ["amapiano"] * 30 + ["samba"] * 30

    model = RhythmClassifier.fit(x, y, max_iter=60)
    path = tmp_path / "head.joblib"
    model.save(path)

    label, confidence = RhythmClassifier.load(path).predict(x[0])
    assert label in {"amapiano", "samba"}
    assert 0.0 <= confidence <= 1.0


def test_predict_returns_none_below_the_confidence_floor(tmp_path) -> None:
    rng = np.random.default_rng(1)
    x = rng.normal(size=(60, FEATURE_DIM))
    y = ["amapiano"] * 30 + ["samba"] * 30
    model = RhythmClassifier.fit(x, y, max_iter=60)

    label, confidence = model.predict(x[0], min_confidence=1.01)
    assert label is None
    assert confidence <= 1.0
```

- [ ] **Step 2: Run it to verify it fails**

Run: `uv run --package rhythm pytest services/rhythm/tests/test_classify.py -v`
Expected: FAIL — `ModuleNotFoundError: No module named 'rhythm.classify'`.

- [ ] **Step 3: Implement**

`services/rhythm/rhythm/classify.py`:
```python
"""The rhythm-family classifier: a small MLP over
[CLAP embedding ⊕ hand-crafted rhythm features].

The concatenation is load-bearing. CLAP is timbre- and semantics-biased and
confuses rhythms that share instrumentation; the hand-crafted block encodes
what actually distinguishes one rhythm from another. Task B9 measures all
three ablations rather than taking that on faith.

Training runs on PRECOMPUTED embeddings, so it completes in minutes on CPU
and can be rerun whenever user corrections accumulate.
"""

from __future__ import annotations

from dataclasses import dataclass
from pathlib import Path

import numpy as np

from rhythm.models import CLAP_EMBEDDING_DIM, GROOVE_FINGERPRINT_LENGTH

METER_ORDER: tuple[str, ...] = (
    "2/4", "3/4", "4/4", "5/4", "6/8", "7/8", "9/8", "12/8", "16-beat",
)

# 1 tempo + 9 meter one-hot + 1 swing + 1 syncopation + 192 fingerprint
RHYTHM_FEATURE_DIM = 1 + len(METER_ORDER) + 1 + 1 + GROOVE_FINGERPRINT_LENGTH
FEATURE_DIM = CLAP_EMBEDDING_DIM + RHYTHM_FEATURE_DIM

TEMPO_MIN_BPM = 40.0
TEMPO_MAX_BPM = 300.0
DEFAULT_MIN_CONFIDENCE = 0.45


def build_features(
    *,
    embedding: np.ndarray,
    tempo_bpm: float,
    meter: str,
    swing_ratio: float,
    syncopation_index: float,
    fingerprint: np.ndarray,
    use_embedding: bool = True,
    use_rhythm: bool = True,
) -> np.ndarray:
    if not use_embedding and not use_rhythm:
        raise ValueError("build_features: at least one feature block must be enabled")
    if meter not in METER_ORDER:
        raise ValueError(f"build_features: unknown meter {meter!r}")
    if fingerprint.shape != (GROOVE_FINGERPRINT_LENGTH,):
        raise ValueError(
            f"build_features: fingerprint must be {GROOVE_FINGERPRINT_LENGTH} long, "
            f"got {fingerprint.shape}"
        )

    blocks: list[np.ndarray] = []

    if use_embedding:
        if embedding.shape != (CLAP_EMBEDDING_DIM,):
            raise ValueError(
                f"build_features: embedding must be {CLAP_EMBEDDING_DIM} long, got {embedding.shape}"
            )
        blocks.append(np.asarray(embedding, dtype=np.float64))

    if use_rhythm:
        scaled_tempo = (float(tempo_bpm) - TEMPO_MIN_BPM) / (TEMPO_MAX_BPM - TEMPO_MIN_BPM)
        meter_one_hot = np.zeros(len(METER_ORDER), dtype=np.float64)
        meter_one_hot[METER_ORDER.index(meter)] = 1.0
        blocks.append(
            np.concatenate(
                [
                    np.array([float(np.clip(scaled_tempo, 0.0, 1.0))]),
                    meter_one_hot,
                    np.array([float(swing_ratio), float(syncopation_index)]),
                    np.asarray(fingerprint, dtype=np.float64),
                ]
            )
        )

    return np.concatenate(blocks)


@dataclass
class RhythmClassifier:
    pipeline: object  # sklearn Pipeline

    @classmethod
    def fit(cls, features: np.ndarray, labels: list[str], max_iter: int = 400) -> RhythmClassifier:
        from sklearn.neural_network import MLPClassifier
        from sklearn.pipeline import Pipeline
        from sklearn.preprocessing import StandardScaler

        pipeline = Pipeline(
            [
                ("scale", StandardScaler()),
                (
                    "mlp",
                    MLPClassifier(
                        hidden_layer_sizes=(256, 128),
                        max_iter=max_iter,
                        random_state=0,  # reproducible training runs
                        early_stopping=False,
                    ),
                ),
            ]
        )
        pipeline.fit(features, labels)
        return cls(pipeline=pipeline)

    def predict(
        self, features: np.ndarray, min_confidence: float = DEFAULT_MIN_CONFIDENCE
    ) -> tuple[str | None, float]:
        """Returns (label, confidence), or (None, confidence) when the model is
        not confident enough — the caller then falls back to zero-shot."""
        probabilities = self.pipeline.predict_proba(features.reshape(1, -1))[0]
        index = int(np.argmax(probabilities))
        confidence = float(probabilities[index])
        if confidence < min_confidence:
            return None, confidence
        return str(self.pipeline.classes_[index]), confidence

    def save(self, path: str | Path) -> None:
        import joblib

        joblib.dump(self.pipeline, path)

    @classmethod
    def load(cls, path: str | Path) -> RhythmClassifier:
        import joblib

        return cls(pipeline=joblib.load(path))
```

- [ ] **Step 4: Run the tests to verify they pass**

Run: `uv run --package rhythm pytest services/rhythm/tests/test_classify.py -v`
Expected: PASS — 10 passed.

- [ ] **Step 5: Commit**

```bash
git add services/rhythm/rhythm/classify.py services/rhythm/tests/test_classify.py
git commit -m "feat(rhythm): add feature assembly and MLP classifier head with ablation switches"
```

---

### Task B9: Dataset builder, training script, and the ablation eval report

**Files:**
- Create: `services/rhythm/train/__init__.py`, `services/rhythm/train/build_dataset.py`, `services/rhythm/train/train_head.py`, `services/rhythm/train/evaluate.py`
- Test: `services/rhythm/tests/test_train.py`

**Interfaces:**
- Consumes: `embed_audio` (B7), `build_features`, `RhythmClassifier` (B8), analysis modules (B3–B6).
- Produces:
  - `build_dataset(root: Path, out: Path) -> int` — walks `root/<slug>/*.wav`, writes one `.npz` of precomputed embeddings and rhythm features
  - `train_head(dataset: Path, out: Path, *, use_embedding=True, use_rhythm=True) -> dict`
  - `evaluate(dataset: Path, out_report: Path) -> dict` — runs **all three ablations** and writes a dated markdown report

- [ ] **Step 1: Write the failing test**

`services/rhythm/tests/test_train.py`:
```python
import json

import numpy as np
import pytest

from rhythm.classify import FEATURE_DIM
from train.evaluate import evaluate_from_arrays
from train.train_head import train_from_arrays


def _separable(n_per_class: int = 40, seed: int = 0) -> tuple[np.ndarray, list[str]]:
    """Two linearly separable clusters, so a working trainer must score well."""
    rng = np.random.default_rng(seed)
    a = rng.normal(loc=0.0, scale=0.4, size=(n_per_class, FEATURE_DIM))
    b = rng.normal(loc=2.5, scale=0.4, size=(n_per_class, FEATURE_DIM))
    return np.vstack([a, b]), ["amapiano"] * n_per_class + ["samba"] * n_per_class


def test_training_learns_a_separable_problem() -> None:
    x, y = _separable()
    result = train_from_arrays(x, y, max_iter=200)
    assert result["macro_f1"] > 0.9


def test_training_is_reproducible() -> None:
    x, y = _separable()
    first = train_from_arrays(x, y, max_iter=120)["macro_f1"]
    second = train_from_arrays(x, y, max_iter=120)["macro_f1"]
    assert first == pytest.approx(second)


def test_evaluate_reports_all_three_ablations() -> None:
    x, y = _separable()
    report = evaluate_from_arrays(x, y, max_iter=120)
    assert set(report["ablations"]) == {"concatenated", "clap_only", "rhythm_only"}
    for name, scores in report["ablations"].items():
        assert 0.0 <= scores["macro_f1"] <= 1.0, name


def test_evaluate_includes_per_class_scores() -> None:
    x, y = _separable()
    report = evaluate_from_arrays(x, y, max_iter=120)
    per_class = report["ablations"]["concatenated"]["per_class_f1"]
    assert set(per_class) == {"amapiano", "samba"}


def test_evaluate_records_the_analyzer_version() -> None:
    from rhythm.version import ANALYZER_VERSION

    x, y = _separable()
    assert evaluate_from_arrays(x, y, max_iter=60)["analyzerVersion"] == ANALYZER_VERSION


def test_report_is_json_serialisable() -> None:
    x, y = _separable()
    json.dumps(evaluate_from_arrays(x, y, max_iter=60))


def test_training_rejects_a_class_with_too_few_examples() -> None:
    x, y = _separable(n_per_class=40)
    x = np.vstack([x, np.zeros((1, FEATURE_DIM))])
    y = y + ["gnawa"]
    with pytest.raises(ValueError, match="at least"):
        train_from_arrays(x, y, max_iter=60, min_per_class=5)
```

- [ ] **Step 2: Run it to verify it fails**

Run: `uv run --package rhythm pytest services/rhythm/tests/test_train.py -v`
Expected: FAIL — `ModuleNotFoundError: No module named 'train.train_head'`.

- [ ] **Step 3: Implement the trainer**

`services/rhythm/train/__init__.py`:
```python
```

`services/rhythm/train/train_head.py`:
```python
"""Train the classifier head on PRECOMPUTED features.

Because embeddings are computed once by build_dataset and reused, training is
a matter of minutes on CPU and can be rerun every time user corrections
accumulate in rhythm_labels.
"""

from __future__ import annotations

from collections import Counter
from pathlib import Path

import numpy as np
from sklearn.metrics import f1_score
from sklearn.model_selection import StratifiedKFold

from rhythm.classify import RhythmClassifier

DEFAULT_MIN_PER_CLASS = 8


def train_from_arrays(
    features: np.ndarray,
    labels: list[str],
    *,
    max_iter: int = 400,
    folds: int = 4,
    min_per_class: int = DEFAULT_MIN_PER_CLASS,
) -> dict:
    counts = Counter(labels)
    thin = {label: n for label, n in counts.items() if n < min_per_class}
    if thin:
        raise ValueError(
            f"each class needs at least {min_per_class} examples; too few for: {thin}"
        )

    n_splits = min(folds, min(counts.values()))
    if n_splits < 2:
        raise ValueError(
            f"cross-validation needs at least 2 folds, computed {n_splits} from "
            f"folds={folds} and the smallest class having {min(counts.values())} examples"
        )

    y = np.asarray(labels)
    splitter = StratifiedKFold(n_splits=n_splits, shuffle=True, random_state=0)

    predictions = np.empty_like(y)
    for train_index, test_index in splitter.split(features, y):
        model = RhythmClassifier.fit(features[train_index], list(y[train_index]), max_iter=max_iter)
        for i in test_index:
            label, _ = model.predict(features[i], min_confidence=0.0)
            predictions[i] = label

    final = RhythmClassifier.fit(features, labels, max_iter=max_iter)
    classes = sorted(counts)
    return {
        "macro_f1": float(f1_score(y, predictions, average="macro", labels=classes, zero_division=0)),
        "per_class_f1": {
            label: float(score)
            for label, score in zip(
                classes,
                f1_score(y, predictions, average=None, labels=classes, zero_division=0),
            )
        },
        "class_counts": dict(counts),
        "model": final,
    }


def train_head(dataset: Path, out: Path, *, use_embedding: bool = True, use_rhythm: bool = True) -> dict:
    from train.build_dataset import load_dataset

    features, labels = load_dataset(dataset, use_embedding=use_embedding, use_rhythm=use_rhythm)
    result = train_from_arrays(features, labels)
    result.pop("model").save(out)
    return result
```

- [ ] **Step 4: Implement the dataset builder and the ablation evaluator**

`services/rhythm/train/build_dataset.py`:
```python
"""Precompute embeddings and rhythm features once, so training is cheap.

Layout expected on disk:  root/<taxonomy-slug>/<anything>.wav
"""

from __future__ import annotations

from pathlib import Path

import numpy as np

from rhythm.beats import track_beats
from rhythm.classify import build_features
from rhythm.decode import decode
from rhythm.embed import embed_audio
from rhythm.groove import analyze_groove
from rhythm.meter import detect_meter
from rhythm.models import ANALYSIS_SAMPLE_RATE
from rhythm.tempo import estimate_tempo

AUDIO_SUFFIXES = {".wav", ".flac", ".mp3", ".ogg", ".m4a"}


def build_dataset(root: Path, out: Path) -> int:
    embeddings: list[np.ndarray] = []
    tempos: list[float] = []
    meters: list[str] = []
    swings: list[float] = []
    syncopations: list[float] = []
    fingerprints: list[np.ndarray] = []
    labels: list[str] = []

    for path in sorted(root.rglob("*")):
        if path.suffix.lower() not in AUDIO_SUFFIXES or not path.is_file():
            continue
        audio, sr = decode(path, ANALYSIS_SAMPLE_RATE)
        grid = track_beats(audio, sr)
        groove = analyze_groove(audio, sr, grid)

        embeddings.append(embed_audio(audio, sr))
        tempos.append(estimate_tempo(grid).bpm)
        meters.append(detect_meter(grid))
        swings.append(groove.swing_ratio)
        syncopations.append(groove.syncopation_index)
        fingerprints.append(groove.fingerprint)
        labels.append(path.parent.name)

    out.parent.mkdir(parents=True, exist_ok=True)
    np.savez_compressed(
        out,
        embeddings=np.vstack(embeddings),
        tempos=np.array(tempos),
        meters=np.array(meters),
        swings=np.array(swings),
        syncopations=np.array(syncopations),
        fingerprints=np.vstack(fingerprints),
        labels=np.array(labels),
    )
    return len(labels)


def load_dataset(
    path: Path, *, use_embedding: bool = True, use_rhythm: bool = True
) -> tuple[np.ndarray, list[str]]:
    data = np.load(path, allow_pickle=False)
    rows = [
        build_features(
            embedding=data["embeddings"][i],
            tempo_bpm=float(data["tempos"][i]),
            meter=str(data["meters"][i]),
            swing_ratio=float(data["swings"][i]),
            syncopation_index=float(data["syncopations"][i]),
            fingerprint=data["fingerprints"][i],
            use_embedding=use_embedding,
            use_rhythm=use_rhythm,
        )
        for i in range(len(data["labels"]))
    ]
    return np.vstack(rows), [str(label) for label in data["labels"]]
```

`services/rhythm/train/evaluate.py`:
```python
"""The ablation report.

The spec requires three ablations — features only, CLAP only, concatenated —
so the claim that hand-crafted rhythm features carry the signal is MEASURED
rather than assumed. The output is a committed markdown report, not a
pass/fail test, so model versions stay comparable over time.
"""

from __future__ import annotations

import json
from pathlib import Path

import numpy as np

from rhythm.classify import RHYTHM_FEATURE_DIM
# CLAP_EMBEDDING_DIM comes from its defining module, not passed through
# classify: mypy --strict implies --no-implicit-reexport, so a re-import
# through an intermediary fails type-checking once train/ enters scope.
from rhythm.models import CLAP_EMBEDDING_DIM
from rhythm.version import ANALYZER_VERSION
from train.train_head import train_from_arrays

ABLATIONS = {
    "concatenated": slice(None),
    "clap_only": slice(0, CLAP_EMBEDDING_DIM),
    "rhythm_only": slice(CLAP_EMBEDDING_DIM, CLAP_EMBEDDING_DIM + RHYTHM_FEATURE_DIM),
}


def evaluate_from_arrays(features: np.ndarray, labels: list[str], *, max_iter: int = 400) -> dict:
    results: dict[str, dict] = {}
    for name, columns in ABLATIONS.items():
        scored = train_from_arrays(features[:, columns], labels, max_iter=max_iter)
        scored.pop("model")
        results[name] = scored
    return {"analyzerVersion": ANALYZER_VERSION, "ablations": results}


def evaluate(dataset: Path, out_report: Path, *, generated_on: str) -> dict:
    from train.build_dataset import load_dataset

    features, labels = load_dataset(dataset)
    report = evaluate_from_arrays(features, labels)
    report["generatedOn"] = generated_on

    lines = [
        f"# Rhythm classifier evaluation — {generated_on}",
        "",
        f"Analyzer version: `{report['analyzerVersion']}`",
        f"Examples: {len(labels)} across {len(set(labels))} classes",
        "",
        "| Ablation | Macro F1 |",
        "|---|---|",
    ]
    for name, scores in report["ablations"].items():
        lines.append(f"| {name} | {scores['macro_f1']:.3f} |")

    lines += ["", "## Per-class F1 (concatenated)", "", "| Class | F1 | Examples |", "|---|---|---|"]
    concatenated = report["ablations"]["concatenated"]
    for label, score in sorted(concatenated["per_class_f1"].items()):
        lines.append(f"| {label} | {score:.3f} | {concatenated['class_counts'][label]} |")

    out_report.parent.mkdir(parents=True, exist_ok=True)
    out_report.write_text("\n".join(lines) + "\n", encoding="utf-8")
    out_report.with_suffix(".json").write_text(json.dumps(report, indent=2) + "\n", encoding="utf-8")
    return report
```

> `generated_on` is a parameter rather than a `datetime.now()` call so the report is reproducible and the function is testable.

- [ ] **Step 5: Run the tests to verify they pass**

Run: `uv run --package rhythm pytest services/rhythm/tests/test_train.py -v`
Expected: PASS — 7 passed.

- [ ] **Step 6: Commit**

```bash
git add services/rhythm/train services/rhythm/tests/test_train.py
git commit -m "feat(rhythm): add dataset builder, trainer and three-way ablation report"
```

---

### Task B10: Zero-shot fallback and the assembled `analyze` entry point

**Files:**
- Create: `services/rhythm/rhythm/zeroshot.py`, `services/rhythm/rhythm/analyze.py`
- Modify: `services/rhythm/rhythm/models.py` (add the `RhythmProfile` wire model)
- Test: `services/rhythm/tests/test_analyze.py`

**Interfaces:**
- Consumes: everything from B3–B8.
- Produces:
  - `models.RhythmProfile` — the Pydantic mirror of the Zod schema, camelCase on the wire
  - `zero_shot_label(embedding, taxonomy) -> tuple[str | None, float]`
  - `analyze(source, taxonomy, *, classifier=None, device="cpu") -> RhythmProfile`

The taxonomy is **passed in** rather than imported, so `packages/core/src/taxonomy.ts` stays the single source of truth and this service never carries a second copy that can drift.

- [ ] **Step 1: Write the failing test**

`services/rhythm/tests/test_analyze.py`:
```python
import io

import numpy as np
import pytest
import soundfile as sf

from rhythm.analyze import analyze
from rhythm.models import CLAP_EMBEDDING_DIM, GROOVE_FINGERPRINT_LENGTH, RhythmProfile
from rhythm.version import ANALYZER_VERSION
from tests.fixtures import make_click_track

SR = 44100

TAXONOMY = [
    {
        "slug": "amapiano",
        "description": "South African house with a deep resonant log-drum bassline and airy piano chords.",
    },
    {
        "slug": "reggae-one-drop",
        "description": "Jamaican groove with an empty first beat and offbeat skank guitar over deep bass.",
    },
]


@pytest.fixture(scope="module")
def wav_bytes() -> bytes:
    audio, _ = make_click_track(bpm=120, pulses_per_bar=4, bars=16, sr=SR)
    buffer = io.BytesIO()
    sf.write(buffer, audio, SR, format="WAV")
    return buffer.getvalue()


def test_returns_a_schema_valid_profile(wav_bytes) -> None:
    profile = analyze(wav_bytes, TAXONOMY)
    assert isinstance(profile, RhythmProfile)
    RhythmProfile.model_validate(profile.model_dump(by_alias=True))


def test_stamps_the_analyzer_version(wav_bytes) -> None:
    assert analyze(wav_bytes, TAXONOMY).analyzer_version == ANALYZER_VERSION


def test_recovers_tempo_and_meter(wav_bytes) -> None:
    profile = analyze(wav_bytes, TAXONOMY)
    assert abs(profile.tempo_bpm - 120.0) <= 2.0
    assert profile.meter == "4/4"


def test_vector_widths_match_the_contract(wav_bytes) -> None:
    profile = analyze(wav_bytes, TAXONOMY)
    assert len(profile.groove_fingerprint) == GROOVE_FINGERPRINT_LENGTH
    assert len(profile.embedding) == CLAP_EMBEDDING_DIM


def test_falls_back_to_zero_shot_when_no_classifier_is_supplied(wav_bytes) -> None:
    profile = analyze(wav_bytes, TAXONOMY)
    assert profile.label_source == "zero_shot"
    assert profile.label in {entry["slug"] for entry in TAXONOMY} or profile.label is None


def test_serialises_to_camel_case(wav_bytes) -> None:
    payload = analyze(wav_bytes, TAXONOMY).model_dump(by_alias=True)
    for key in ("analyzerVersion", "tempoBpm", "grooveFingerprint", "labelSource", "swingRatio"):
        assert key in payload
    assert "analyzer_version" not in payload


def test_confidence_values_are_bounded(wav_bytes) -> None:
    profile = analyze(wav_bytes, TAXONOMY)
    assert 0.0 <= profile.tempo_confidence <= 1.0
    assert 0.0 <= profile.label_confidence <= 1.0


def test_rejects_silent_audio() -> None:
    from rhythm.beats import NoBeatDetectedError

    buffer = io.BytesIO()
    sf.write(buffer, np.zeros(SR * 10, dtype=np.float32), SR, format="WAV")
    with pytest.raises(NoBeatDetectedError):
        analyze(buffer.getvalue(), TAXONOMY)
```

- [ ] **Step 2: Run it to verify it fails**

Run: `uv run --package rhythm pytest services/rhythm/tests/test_analyze.py -v`
Expected: FAIL — `ModuleNotFoundError: No module named 'rhythm.analyze'`.

- [ ] **Step 3: Add the wire model**

Append to `services/rhythm/rhythm/models.py`:
```python
from typing import Literal

from pydantic import Field

Meter = Literal["2/4", "3/4", "4/4", "5/4", "6/8", "7/8", "9/8", "12/8", "16-beat"]
LabelSource = Literal["classifier", "zero_shot", "user"]


class RhythmProfile(Wire):
    """Mirror of packages/core/src/schemas.ts RhythmProfile.

    Field names are snake_case in Python and camelCase on the wire via the
    alias generator on Wire, so both sides speak one vocabulary.
    """

    analyzer_version: str = Field(pattern=r"^rhythm@\d+\.\d+\.\d+$")
    tempo_bpm: float = Field(gt=0)
    tempo_confidence: float = Field(ge=0, le=1)
    meter: Meter
    downbeat_offset_ms: float
    swing_ratio: float = Field(ge=0, le=1)
    syncopation_index: float = Field(ge=0, le=1)
    groove_fingerprint: list[float] = Field(min_length=GROOVE_FINGERPRINT_LENGTH, max_length=GROOVE_FINGERPRINT_LENGTH)
    embedding: list[float] = Field(min_length=CLAP_EMBEDDING_DIM, max_length=CLAP_EMBEDDING_DIM)
    label: str | None
    label_confidence: float = Field(ge=0, le=1)
    label_source: LabelSource
```

- [ ] **Step 4: Implement zero-shot and analyze**

`services/rhythm/rhythm/zeroshot.py`:
```python
"""Open-vocabulary fallback for rhythms outside the trained taxonomy.

Honest about its limits: CLAP is timbre-biased, so a zero-shot naming is a
best-effort suggestion carrying a confidence score, never an assertion. The
API surfaces the low confidence and every user correction becomes a training
label.
"""

from __future__ import annotations

from collections.abc import Sequence

import numpy as np

from rhythm.embed import embed_texts

# Multiple of chance (1/N) a naming must clear. An ABSOLUTE floor cannot work:
# these are softmax probabilities over the taxonomy, so chance level is 1/N and
# moves as the taxonomy grows. At today's 20 families this reproduces the
# original 0.15 exactly; at 60 families a fixed 0.15 would be nine times chance
# and would silently stop naming rhythms the model does recognise — looking
# like a conservative model rather than a bug. Measured on a click track:
# confidence tracks chance almost exactly (0.5086 at N=2, 0.2031 at N=5,
# 0.0514 at N=20), which is correct — a click track is none of these rhythms.
ZERO_SHOT_CHANCE_MULTIPLE = 3.0
ZERO_SHOT_MAX_THRESHOLD = 0.9


def _threshold_for(n: int) -> float:
    """Extracted so it can be tested without loading CLAP."""
    return min(ZERO_SHOT_CHANCE_MULTIPLE / n, ZERO_SHOT_MAX_THRESHOLD)


def zero_shot_label(
    embedding: np.ndarray,
    taxonomy: Sequence[dict],
    *,
    chance_multiple: float = ZERO_SHOT_CHANCE_MULTIPLE,
) -> tuple[str | None, float]:
    if not taxonomy:
        return None, 0.0

    # The taxonomy `description` doubles as the text prompt — one source of
    # truth for both the UI and the zero-shot encoder.
    text_vectors = embed_texts([entry["description"] for entry in taxonomy])
    similarities = text_vectors @ embedding  # both sides are L2-normalised

    # Softmax over cosine similarities gives a comparable confidence.
    scaled = similarities * 20.0
    weights = np.exp(scaled - scaled.max())
    probabilities = weights / weights.sum()

    index = int(np.argmax(probabilities))
    confidence = float(probabilities[index])
    if confidence < min(chance_multiple / len(taxonomy), ZERO_SHOT_MAX_THRESHOLD):
        return None, confidence
    return str(taxonomy[index]["slug"]), confidence
```

`services/rhythm/rhythm/analyze.py`:
```python
"""Compose every measurement into one RhythmProfile.

This is the only module that knows the order the others run in; each of them
stays independently testable.
"""

from __future__ import annotations

from collections.abc import Sequence
from pathlib import Path

import numpy as np

from rhythm.beats import track_beats
from rhythm.classify import RhythmClassifier, build_features
from rhythm.decode import decode
from rhythm.embed import embed_audio
from rhythm.groove import analyze_groove
from rhythm.meter import detect_meter
from rhythm.models import ANALYSIS_SAMPLE_RATE, RhythmProfile
from rhythm.tempo import estimate_tempo
from rhythm.version import ANALYZER_VERSION
from rhythm.zeroshot import zero_shot_label


def analyze(
    source: bytes | str | Path,
    taxonomy: Sequence[dict],
    *,
    classifier: RhythmClassifier | None = None,
    device: str = "cpu",
) -> RhythmProfile:
    audio, sr = decode(source, ANALYSIS_SAMPLE_RATE)
    grid = track_beats(audio, sr, device=device)

    tempo = estimate_tempo(grid)
    meter = detect_meter(grid)
    groove = analyze_groove(audio, sr, grid)
    embedding = embed_audio(audio, sr)

    # Phase of the first downbeat relative to the start of the recording.
    downbeat_offset_ms = float(grid.downbeats[0] * 1000.0) if grid.downbeats.size else 0.0

    label: str | None = None
    confidence = 0.0
    source_kind = "zero_shot"

    if classifier is not None:
        features = build_features(
            embedding=embedding,
            tempo_bpm=tempo.bpm,
            meter=meter,
            swing_ratio=groove.swing_ratio,
            syncopation_index=groove.syncopation_index,
            fingerprint=groove.fingerprint,
        )
        label, confidence = classifier.predict(features)
        if label is not None:
            source_kind = "classifier"

    if label is None:
        label, confidence = zero_shot_label(embedding, taxonomy)
        source_kind = "zero_shot"

    return RhythmProfile(
        analyzer_version=ANALYZER_VERSION,
        tempo_bpm=float(tempo.bpm),
        tempo_confidence=float(tempo.confidence),
        meter=meter,
        downbeat_offset_ms=downbeat_offset_ms,
        swing_ratio=float(np.clip(groove.swing_ratio, 0.0, 1.0)),
        syncopation_index=float(np.clip(groove.syncopation_index, 0.0, 1.0)),
        groove_fingerprint=groove.fingerprint.tolist(),
        embedding=embedding.tolist(),
        label=label,
        label_confidence=float(confidence),
        label_source=source_kind,
    )
```

- [ ] **Step 5: Run the tests to verify they pass**

Run: `uv run --package rhythm pytest services/rhythm/tests/test_analyze.py -v`
Expected: PASS — 8 passed.

- [ ] **Step 6: Commit**

```bash
git add services/rhythm/rhythm/zeroshot.py services/rhythm/rhythm/analyze.py services/rhythm/rhythm/models.py services/rhythm/tests/test_analyze.py
git commit -m "feat(rhythm): add zero-shot fallback and the analyze entry point"
```

---

### Task B11: The held-out real-audio evaluation set

**Files:**
- Create: `services/rhythm/eval/README.md`, `services/rhythm/eval/manifest.csv`, `services/rhythm/eval/run_holdout.py`
- Test: `services/rhythm/tests/test_holdout.py`

**Interfaces:**
- Consumes: `analyze` (B10).
- Produces: `run_holdout(manifest: Path, audio_root: Path, out_report: Path, *, generated_on: str) -> dict` reporting real-audio tempo accuracy, meter accuracy and classifier macro-F1.

This is the one unavoidable data task in Plan 1a, and the spec is explicit that **this is the gate that means something** — the synthesised fixtures only prove the analyzer is not broken. Three of the seven Phase 1 acceptance criteria are measured here.

- [ ] **Step 1: Write the failing test**

`services/rhythm/tests/test_holdout.py`:
```python
import csv

import pytest

from eval.run_holdout import ManifestRow, load_manifest, score_holdout


def _write(path, rows: list[dict]) -> None:
    with path.open("w", newline="", encoding="utf-8") as handle:
        writer = csv.DictWriter(
            handle, fieldnames=["path", "slug", "trueBpm", "trueMeter", "licence", "sourceUrl"]
        )
        writer.writeheader()
        writer.writerows(rows)


def test_manifest_round_trips(tmp_path) -> None:
    manifest = tmp_path / "m.csv"
    _write(manifest, [{
        "path": "amapiano/01.wav", "slug": "amapiano", "trueBpm": "112",
        "trueMeter": "4/4", "licence": "CC-BY-4.0", "sourceUrl": "https://example.org/1",
    }])
    rows = load_manifest(manifest)
    assert rows == [ManifestRow("amapiano/01.wav", "amapiano", 112.0, "4/4", "CC-BY-4.0", "https://example.org/1")]


def test_manifest_rejects_a_row_without_a_licence(tmp_path) -> None:
    manifest = tmp_path / "m.csv"
    _write(manifest, [{
        "path": "x.wav", "slug": "samba", "trueBpm": "100",
        "trueMeter": "2/4", "licence": "", "sourceUrl": "https://example.org/2",
    }])
    with pytest.raises(ValueError, match="licence"):
        load_manifest(manifest)


def test_scoring_counts_tempo_within_two_bpm_after_octave_resolution() -> None:
    measured = [
        {"slug": "samba", "trueBpm": 100.0, "bpm": 100.8, "trueMeter": "2/4", "meter": "2/4", "label": "samba"},
        {"slug": "samba", "trueBpm": 100.0, "bpm": 50.2, "trueMeter": "2/4", "meter": "2/4", "label": "samba"},
        {"slug": "gnawa", "trueBpm": 110.0, "bpm": 128.0, "trueMeter": "6/8", "meter": "4/4", "label": "samba"},
    ]
    report = score_holdout(measured)
    assert report["tempoAccuracy"] == pytest.approx(2 / 3)
    assert report["meterAccuracy"] == pytest.approx(2 / 3)


def test_scoring_reports_macro_f1_over_the_named_classes() -> None:
    measured = [
        {"slug": "samba", "trueBpm": 100.0, "bpm": 100.0, "trueMeter": "2/4", "meter": "2/4", "label": "samba"},
        {"slug": "gnawa", "trueBpm": 110.0, "bpm": 110.0, "trueMeter": "6/8", "meter": "6/8", "label": "gnawa"},
    ]
    assert score_holdout(measured)["macroF1"] == pytest.approx(1.0)


def test_scoring_handles_an_unnamed_prediction() -> None:
    measured = [
        {"slug": "samba", "trueBpm": 100.0, "bpm": 100.0, "trueMeter": "2/4", "meter": "2/4", "label": None},
    ]
    assert score_holdout(measured)["macroF1"] == pytest.approx(0.0)
```

- [ ] **Step 2: Run it to verify it fails**

Run: `uv run --package rhythm pytest services/rhythm/tests/test_holdout.py -v`
Expected: FAIL — `ModuleNotFoundError: No module named 'eval.run_holdout'`.

- [ ] **Step 3: Write the collection brief**

`services/rhythm/eval/README.md`:
```markdown
# Held-out real-audio evaluation set

Roughly **20 clips per taxonomy family**, 30–60 seconds each, never used for
training. This set measures the three acceptance gates that actually matter:

| Gate | Threshold |
|---|---|
| Tempo within 2 BPM after octave resolution | ≥ 85% |
| Meter exact match | ≥ 80% |
| Classifier macro-F1 | ≥ 0.70 |

## Sourcing rules

Every clip must be **openly licensed and recorded in `manifest.csv`** with its
licence and source URL. A row without a licence fails `load_manifest`, by
design: an unlicensed evaluation corpus is a legal liability that grows every
time the report is published.

Preferred sources: Free Music Archive (CC), Jamendo (CC), Internet Archive
(public domain and CC), ethnomusicology collections released under CC, and
recordings you own outright.

## Ground truth

`trueBpm` and `trueMeter` are established by hand — tap along, verify against
a metronome, and count bar lines. Where a family's canonical pulse is
ambiguous (compound meters especially), record the reading a working musician
in that tradition would give, and note the ambiguity in the family's row.

Do not fill this set with material the classifier was trained on. The whole
point is that it has never been seen.
```

`services/rhythm/eval/manifest.csv`:
```csv
path,slug,trueBpm,trueMeter,licence,sourceUrl
```

- [ ] **Step 4: Implement the runner**

`services/rhythm/eval/run_holdout.py`:
```python
"""Score the analyzer against held-out real audio.

Synthetic fixtures prove the analyzer is not broken; this proves it works.
"""

from __future__ import annotations

import csv
import json
from dataclasses import dataclass
from pathlib import Path

from sklearn.metrics import f1_score

from rhythm.tempo import resolve_octave

TEMPO_TOLERANCE_BPM = 2.0


@dataclass(frozen=True)
class ManifestRow:
    path: str
    slug: str
    true_bpm: float
    true_meter: str
    licence: str
    source_url: str


def load_manifest(manifest: Path) -> list[ManifestRow]:
    rows: list[ManifestRow] = []
    with manifest.open(newline="", encoding="utf-8") as handle:
        for line_number, raw in enumerate(csv.DictReader(handle), start=2):
            if not (raw.get("licence") or "").strip():
                raise ValueError(
                    f"{manifest}:{line_number}: missing licence for {raw.get('path')!r}. "
                    "Every evaluation clip must record its licence and source."
                )
            rows.append(
                ManifestRow(
                    path=raw["path"],
                    slug=raw["slug"],
                    true_bpm=float(raw["trueBpm"]),
                    true_meter=raw["trueMeter"],
                    licence=raw["licence"].strip(),
                    source_url=raw.get("sourceUrl", "").strip(),
                )
            )
    return rows


def score_holdout(measured: list[dict]) -> dict:
    if not measured:
        raise ValueError("score_holdout: no measurements")

    tempo_hits = sum(
        abs(resolve_octave(m["bpm"], m["trueBpm"]) - m["trueBpm"]) <= TEMPO_TOLERANCE_BPM
        for m in measured
    )
    meter_hits = sum(m["meter"] == m["trueMeter"] for m in measured)

    truth = [m["slug"] for m in measured]
    predicted = [m["label"] or "__unnamed__" for m in measured]
    classes = sorted(set(truth))

    return {
        "n": len(measured),
        "tempoAccuracy": tempo_hits / len(measured),
        "meterAccuracy": meter_hits / len(measured),
        "macroF1": float(
            f1_score(truth, predicted, average="macro", labels=classes, zero_division=0)
        ),
    }


def run_holdout(manifest: Path, audio_root: Path, out_report: Path, *, generated_on: str) -> dict:
    import json as _json

    from rhythm.analyze import analyze

    taxonomy = _json.loads((audio_root / "taxonomy.json").read_text(encoding="utf-8"))

    measured = []
    for row in load_manifest(manifest):
        profile = analyze((audio_root / row.path).read_bytes(), taxonomy)
        measured.append(
            {
                "slug": row.slug,
                "trueBpm": row.true_bpm,
                "bpm": profile.tempo_bpm,
                "trueMeter": row.true_meter,
                "meter": profile.meter,
                "label": profile.label,
            }
        )

    report = score_holdout(measured) | {"generatedOn": generated_on}
    out_report.parent.mkdir(parents=True, exist_ok=True)
    out_report.write_text(json.dumps(report, indent=2) + "\n", encoding="utf-8")
    return report
```

- [ ] **Step 5: Run the tests to verify they pass**

Run: `uv run --package rhythm pytest services/rhythm/tests/test_holdout.py -v`
Expected: PASS — 5 passed.

- [ ] **Step 6: Commit**

```bash
git add services/rhythm/eval services/rhythm/tests/test_holdout.py
git commit -m "feat(rhythm): add held-out real-audio evaluation harness and manifest"
```

---

### Task B12: Modal deployment and the in-container smoke test

**Files:**
- Create: `services/rhythm/modal_app.py`, `services/rhythm/scripts/smoke.py`
- Test: `services/rhythm/tests/test_modal_app.py`

**Interfaces:**
- Consumes: `analyze` (B10).
- Produces: a deployed Modal app `mixzen-rhythm` exposing `analyze_profile(audio_bytes: bytes, taxonomy: list[dict]) -> dict` (spawnable from Node in Plan 1c) and `smoke() -> dict`.

- [ ] **Step 1: Write the failing test**

`services/rhythm/tests/test_modal_app.py`:
```python
"""Import-level checks only — no GPU, no Modal account, no network.

Verifies the deployment surface cannot silently drift from the contract.
"""

import modal_app


def test_declares_the_expected_app_name() -> None:
    assert modal_app.app.name == "mixzen-rhythm"


def test_image_bakes_the_model_weights() -> None:
    """Cold starts must not download 1.7 GB of CLAP plus the beat_this
    checkpoint from a university file server on the first request."""
    commands = " ".join(str(step) for step in modal_app.image.dockerfile_commands())
    assert "load_checkpoint" in commands
    assert "ClapModel" in commands


def test_analysis_functions_are_cpu_only() -> None:
    """Rhythm analysis is CPU work. Requesting a GPU here would multiply the
    cost of every upload for no benefit."""
    assert modal_app.analyze_profile.spec.gpu is None


def test_timeout_is_generous_enough_for_a_ten_minute_upload() -> None:
    assert modal_app.analyze_profile.spec.timeout >= 600


def test_smoke_asserts_downbeats_are_a_subset_of_beats() -> None:
    import inspect

    source = inspect.getsource(modal_app.smoke)
    assert "issubset" in source or "subset" in source
```

- [ ] **Step 2: Run it to verify it fails**

Run: `uv run --package rhythm pytest services/rhythm/tests/test_modal_app.py -v`
Expected: FAIL — `ModuleNotFoundError: No module named 'modal_app'`.

- [ ] **Step 3: Implement**

Add `"modal==1.5.5"` to `services/rhythm/pyproject.toml` dependencies, then:

`services/rhythm/modal_app.py`:
```python
"""Modal deployment for the rhythm analysis service.

This image must NEVER be merged with services/compose: beat_this needs
torch 2.6 and ACE-Step 1.5 pins torch 2.10.0+cu128 from a custom index.
The pins are mutually exclusive; two images is the design.
"""

from __future__ import annotations

import modal

APP_NAME = "mixzen-rhythm"
WEIGHTS_VOLUME = "mixzen-rhythm-weights"

image = (
    modal.Image.debian_slim(python_version="3.12")
    .apt_install("ffmpeg")
    .pip_install(
        "torch==2.6.0",
        "torchaudio==2.6.0",
        index_url="https://download.pytorch.org/whl/cpu",
    )
    .pip_install(
        "beat-this==1.1.0",
        "numpy==2.1.3",
        "soxr==1.1.0",
        "rotary-embedding-torch==0.9.1",
        "einops==0.8.1",
        "librosa==0.11.0",
        "soundfile==0.13.1",
        "transformers==4.57.1",
        "scikit-learn==1.7.2",
        "pydantic==2.12.3",
        "joblib==1.5.2",
    )
    # Bake the weights into the image so a cold start does not fetch them.
    .run_commands(
        'python -c "from beat_this.inference import load_checkpoint; load_checkpoint(\'final0\')"',
        'python -c "from transformers import ClapModel, ClapProcessor; '
        "ClapModel.from_pretrained('laion/larger_clap_music'); "
        "ClapProcessor.from_pretrained('laion/larger_clap_music')\"",
    )
    .add_local_python_source("rhythm")
)

app = modal.App(APP_NAME, image=image)
weights = modal.Volume.from_name(WEIGHTS_VOLUME, create_if_missing=True)


@app.function(timeout=900, max_containers=8, scaledown_window=120, volumes={"/weights": weights})
def analyze_profile(audio_bytes: bytes, taxonomy: list[dict]) -> dict:
    """Analyse one upload. CPU only — no GPU is requested, because beat
    tracking and a 512-d embedding do not need one and every upload would
    otherwise pay GPU rates."""
    from pathlib import Path

    from rhythm.analyze import analyze
    from rhythm.classify import RhythmClassifier

    head_path = Path("/weights/head.joblib")
    classifier = RhythmClassifier.load(head_path) if head_path.exists() else None

    profile = analyze(audio_bytes, taxonomy, classifier=classifier)
    return profile.model_dump(by_alias=True)


@app.function(timeout=900)
def smoke() -> dict:
    """Run once in the real container before trusting this service.

    beat_this has NO upstream test CI — no Python-version matrix, no NumPy 2
    job — so the burden of proving the stack works on 3.12 with NumPy 2 is
    entirely ours.
    """
    import io

    import numpy as np
    import soundfile as sf

    from rhythm.beats import track_beats
    from rhythm.decode import decode
    from rhythm.models import ANALYSIS_SAMPLE_RATE

    sr = ANALYSIS_SAMPLE_RATE
    seconds = 30
    t = np.arange(sr * seconds) / sr
    click = np.zeros_like(t, dtype=np.float32)
    for beat in range(seconds * 2):  # 120 bpm
        start = int(beat * 0.5 * sr)
        click[start : start + 400] += np.float32(0.8)

    buffer = io.BytesIO()
    sf.write(buffer, click, sr, format="WAV")
    audio, rate = decode(buffer.getvalue(), ANALYSIS_SAMPLE_RATE)
    grid = track_beats(audio, rate)

    beats = {round(float(b), 6) for b in grid.beats}
    downbeats = {round(float(d), 6) for d in grid.downbeats}

    return {
        "numpy": np.__version__,
        "beats": len(beats),
        "downbeats": len(downbeats),
        "downbeatsSubsetOfBeats": downbeats.issubset(beats),
    }
```

`services/rhythm/scripts/smoke.py`:
```python
"""Run the in-container smoke test and fail loudly on a bad stack."""

import modal

if __name__ == "__main__":
    smoke = modal.Function.from_name("mixzen-rhythm", "smoke")
    result = smoke.remote()
    print(result)
    assert result["downbeatsSubsetOfBeats"], "downbeats are not a subset of beats"
    assert result["beats"] > 40, f"expected ~60 beats in 30s at 120bpm, got {result['beats']}"
    print("OK")
```

- [ ] **Step 4: Run the unit tests to verify they pass**

Run: `uv run --package rhythm pytest services/rhythm/tests/test_modal_app.py -v`
Expected: PASS — 5 passed. No Modal account or network is required; these are import-level assertions.

- [ ] **Step 5: Deploy and run the smoke test in the real container**

Run:
```bash
uv run --package rhythm modal deploy services/rhythm/modal_app.py && uv run --package rhythm python services/rhythm/scripts/smoke.py
```
Expected: deploy succeeds; the smoke script prints a dict with `downbeatsSubsetOfBeats: True` and roughly 60 beats, then `OK`.

- [ ] **Step 6: Commit**

```bash
git add services/rhythm/modal_app.py services/rhythm/scripts/smoke.py services/rhythm/tests/test_modal_app.py services/rhythm/pyproject.toml uv.lock
git commit -m "feat(rhythm): deploy analysis service to Modal with an in-container smoke test"
```

---

## Plan 1a exit criteria

Plan 1a is done when all of the following hold. The first four run in CI with no GPU; the last three need the deployed service and real audio.

| # | Criterion | How it is verified |
|---|---|---|
| 1 | `pnpm turbo run check-types test` passes | 8 Group A tasks, ~60 assertions |
| 2 | `uv run --package rhythm pytest` passes | 12 Group B tasks |
| 3 | The licence guard passes | `test_licence_guard.py` — madmom, MERT, MuQ and AudioMAE all absent; beat_this on the minimal postprocessor |
| 4 | Synthesised tempo accuracy **≥ 99%** within 2 BPM | `test_tempo.py`, parametrised across 90/120/140/174 BPM |
| 5 | In-container smoke test passes | `scripts/smoke.py` — proves the unCI'd beat_this stack works on Python 3.12 with NumPy 2 |
| 6 | Held-out **real** audio: tempo **≥ 85%** within 2 BPM, meter **≥ 80%** exact | `eval/run_holdout.py`, committed report |
| 7 | Classifier macro-F1 **≥ 0.70** across the 20 families, with all three ablations reported | `train/evaluate.py`, committed report |

Criteria 6 and 7 depend on the held-out set from Task B11 being collected; that data work is the critical path for finishing this plan, and it is the only part that cannot be done from the keyboard alone.

**What Plan 1a does not do.** No song is generated, nothing is stored in a database, and there is no UI. Those are Plans 1b and 1c. What exists at the end of 1a is a service you can hand an audio file and receive a complete, versioned, schema-valid `RhythmProfile` from — with its accuracy measured rather than asserted.

