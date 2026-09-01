# mixZen Art — Phase 1: MVP Spine (Rhythm → Song → Player)

**Date:** 2026-08-31
**Revision:** 1.2 — composition path corrected against ACE-Step 1.5 source
**Status:** Approved design, ready for implementation planning
**Scope:** Phase 1 of 6. This document specifies only the MVP spine.

---

## 0. Revision 1.1 — what implementation research changed

Revision 1.0 was approved on reasonable but partly incorrect assumptions.
Verification against primary sources overturned four of them, two on legal
rather than technical grounds. The corrections are folded into the sections
below; they are recorded here so the change is auditable.

| # | Rev 1.0 said | Reality | Consequence |
|---|---|---|---|
| 1 | Beat tracking via **madmom** | madmom's *model files* are **CC BY-NC-SA 4.0 — non-commercial**, and it has been abandoned since 2018 (Cython build fails on modern NumPy, classifiers stop at Python 3.7) | **Legally unusable** in a product with a marketplace, independent of the build problems. Replaced with **beat_this** (CPJKU), MIT for *both* code and weights, pure-Python wheel, and it genuinely produces downbeats |
| 2 | **ACE-Step v1**, Apache-2.0, 3.5 B, ~19 languages | v1 is **frozen** (last push 2026-02-15). **ACE-Step 1.5** is the active line: MIT code *and* weights, 2 B/4 B, **50 languages**, and Modal publishes an official 1.5 example | Target 1.5. Different API, different parameter names, better licence, ~2.6× the language coverage |
| 3 | Generation conditioned via `ref_audio_strength`, raised on failure | In **v1** that parameter silently truncates the diffusion schedule — `infer_steps = int((1 − strength) × infer_step)`. At strength 0.85 only 9 of 60 steps run; at 1.0, zero | Rev 1.0's retry policy would have degraded quality precisely when it tried to improve fidelity. v1.5 uses different parameters; the coupling must be **measured, not assumed** (Task group C) |
| 4 | Every music-audio embedding model was available | **MERT, MuQ and AudioMAE are all CC-BY-NC** — non-commercial. AudioMAE is archived | CLAP is the *only* commercially usable option. Confirms rev 1.0's design of leaning on hand-crafted rhythm features, since CLAP is timbre-biased |

Two further corrections, lower impact but load-bearing for the plan:
**Python 3.12**, not 3.11 (NumPy ≥ 2.5 requires 3.12, and ACE-Step 1.5 declares
`>=3.11,<3.13`), and **Next.js 16**, not 15 — which renames `middleware.ts` to
`proxy.ts` and changes the auth wiring accordingly.

---

## 1. Context

mixZen Art is intended to become a web and mobile application that composes
songs from a prompt, an uploaded musical rhythm, lyrics, or a title; recognises
musical rhythms from around the world; composes in multiple languages;
generates music videos; sells music and video clips through a marketplace; and
previews everything in a built-in player.

That is six independent products. Attempting one specification covering all of
them produces a document nobody can implement. The work is therefore decomposed
into six phases, each receiving its own design → plan → implementation cycle:

| Phase | Subject |
|---|---|
| **1** | **MVP spine: rhythm → song → player** ← *this document* |
| 1.5 | LoRA fine-tuning per rhythm family, plus the data-curation workflow |
| 2 | Multilingual lyric and vocal depth |
| 3 | Beat-synchronised music-video generation |
| 4 | Marketplace: rights, payments, payouts, moderation |
| 5 | Expo mobile application |

### 1.1 Correcting the premise

The original request asked for a model that is "quick and easy to train" and
that "works flawlessly." These are two different requests with two different
answers, and the design depends on separating them.

**Quick and easy to train is achievable — for the rhythm engine.** Naming a
world rhythm is a small classifier head trained on precomputed audio
embeddings. It needs tens of examples per class, trains in minutes on CPU, and
can be retrained whenever new labels arrive. This is the model mixZen Art owns.

**Nothing that generates full songs with vocals is quick to train from
scratch, and no generative model works flawlessly.** Training a text-to-music
model from zero costs millions of dollars and requires licensed data. The
realistic path is adapting a pretrained open model. Output quality is a
distribution, not a guarantee.

The design therefore replaces "flawless" with a **measurement loop**: every
generated song is re-analysed and scored against the rhythm it was supposed to
follow, and output that misses the target is regenerated rather than shipped.
That is an enforceable quality floor. Perfection is not.

### 1.2 Hardware constraint

The development machine (Intel i5-7200U, Intel HD 620 plus AMD FirePro W4190M,
16 GB RAM) has **no CUDA device** and cannot run or train ACE-Step. The laptop
is the application-development machine; all GPU work runs on rented serverless
compute behind an HTTP boundary. This is a deliberate architecture, not a
workaround — it keeps the ML services decoupled from the start.

---

## 2. Decisions

| Decision | Choice | Rationale |
|---|---|---|
| Generation backend | **ACE-Step 1.5, self-hosted** | **MIT for both code and weights**, ungated, no acceptable-use addendum — so resale of outputs in the Phase 4 marketplace is permitted. 2 B/4 B DiT with a Qwen3-derived planner, **50 vocal languages**, turbo variant runs 8 diffusion steps. Modal publishes an official 1.5 example, which removes most deployment risk. |
| GPU compute | **Modal (serverless)** | Scale-to-zero: no idle cost pre-revenue. Python-native deploys, persistent volumes for weights, runs both training jobs and the inference endpoint. Modal also ships an **official Node/TypeScript SDK** (`modal` on npm, Node 22+), so the Next.js server spawns GPU jobs directly with no HTTP shim. |
| Clients and server | **Turborepo: Next.js 16 web, Expo mobile, TypeScript API** | One language across client and server; Python confined to ML services. Next.js gives the marketplace real SEO. |
| Python runtime | **Python 3.12** | NumPy ≥ 2.5 requires 3.12; ACE-Step 1.5 declares `>=3.11,<3.13`. 3.12 is the only version satisfying both. |
| Rhythm recognition | **Hybrid: DSP measurement, seed classifier, zero-shot fallback** | Measurement works on any audio without labels; naming is best-effort with a confidence score. Honest coverage of "any rhythm." |
| Rhythm conditioning | **Closed loop: tags plus audio2audio, then verify and retry** | ACE-Step accepts no beat grid. Verification converts a probabilistic model into a system with a quality floor. |
| Build context | **Solo developer, heading toward launch** | Managed services over self-hosted infrastructure; tests on logic that matters; clean seams for later phases. |

### 2.1 Non-goals for Phase 1

Explicitly **out of scope**: marketplace, payments, video generation, the mobile
application, social features, stem export, collaborative editing, LoRA
training. `packages/core` and `packages/player` must remain platform-agnostic so
Phase 5 is cheap, but **no mobile code is written in Phase 1.**

---

## 3. Architecture

Four deployable units in one repository.

```
mixzen-art/                      Turborepo + pnpm
├── apps/
│   └── web/                     Next.js 15 App Router → Vercel
│                                studio UI, player, and the HTTP API
│                                (route handlers serve web and, later, mobile)
│                                apps/mobile is NOT created in Phase 1; it
│                                arrives in Phase 5
├── packages/
│   ├── core/                    types, Zod schemas, rhythm taxonomy,
│   │                            API client, job contracts, scorecard logic
│   ├── player/                  transport, waveform, beat-grid overlay
│   └── ui/                      design tokens and shared components
├── services/
│   ├── rhythm/                  Python · Modal · analysis and classification
│   └── compose/                 Python · Modal · ACE-Step generation
└── docs/superpowers/specs/
```

**The API lives in Next.js route handlers, not a separate server.** One deploy,
one set of environment variables, one log stream — appropriate for a solo
developer. Every non-trivial rule lives in `packages/core`, so extracting a
standalone service later is mechanical rather than archaeological.

**Long jobs do not fight serverless.** Generation takes 30 to 120 seconds, which
would exceed a serverless function timeout, so the route handler never waits:

```
client ──▶ POST /api/songs
             route handler: validate → check quota → write job row
                          → modal.spawn() → return { jobId }   (under 1 s)
Modal  ──▶ runs generation on GPU
       ──▶ POST /api/webhooks/modal   (HMAC-signed)
             route handler: verify signature → write result → mark job done
client ──▶ GET /api/jobs/:id   (polled with backoff)
```

No Redis, no queue worker, no additional infrastructure to operate.

### 3.1 Managed services

| Concern | Service | Reason |
|---|---|---|
| Postgres and auth | Supabase | Row-level security gives per-user isolation now and is the primitive the marketplace will need. |
| Media storage | Cloudflare R2 | **Zero egress fees.** The product streams large amounts of audio and, later, video. |
| Web hosting | Vercel | First-class Next.js deploys. |
| GPU | Modal | See section 2. |

Vector search uses **pgvector** in the same Postgres instance, so embeddings need
no separate datastore.

---

## 4. Rhythm engine (`services/rhythm`)

The engine separates two problems that are usually conflated. **Measuring** a
rhythm requires no labels and works on any audio. **Naming** it requires
labelled examples of that specific rhythm. Everything before the fork below
always succeeds; only naming is uncertain, and its uncertainty is reported.

```
audio ──▶ decode / resample 44.1 kHz mono
       ──▶ HPSS percussive stem              isolate groove from harmony
       ──▶ beat_this File2Beats (dbn=False)  → beats, downbeats
       ──▶ inter-beat intervals              → tempo, octave-error resolution
       ──▶ downbeat spacing                  → meter
       ──▶ onset envelope folded on grid     → groove fingerprint, 48 ticks/beat
       ──▶ subdivision deviations            → swing ratio, microtiming
       ──▶ CLAP audio encoder                → 512-d embedding
                                                  │
                  ┌───────────────────────────────┴────────────────┐
            classifier head                                  zero-shot CLAP
      (CLAP embedding ⊕ rhythm features)             (text ↔ audio similarity)
       confident → named rhythm                 not confident → best-effort name
                                                          plus low-confidence flag
```

### 4.0 Two hard constraints on this pipeline

**`dbn=False` is mandatory, not a preference.** beat_this offers an optional DBN
post-processor that routes through madmom — which would reintroduce exactly the
non-commercial model weights this design exists to avoid. The MIT guarantee
holds only on the default minimal post-processor. A CI check must assert madmom
is absent from the image.

**CLAP embeddings are non-deterministic above 10 seconds.** `ClapProcessor`
returns a *different* embedding for the same file on repeated calls once the
clip exceeds the model's 10-second window. Left unhandled this silently poisons
both training and cached lookups. The service must therefore chunk
deterministically — fixed 10-second windows at fixed offsets, mean-pooled — and
a unit test must assert byte-identical embeddings across two calls on the same
input.

### 4.1 The classifier

A two-layer MLP over the CLAP embedding **concatenated with the hand-crafted
rhythm features** (tempo, meter, syncopation index, swing ratio, onset
histogram).

That concatenation is load-bearing, and research strengthened the case: CLAP is
explicitly timbre- and semantics-biased, and is the *wrong* tool for
distinguishing rhythmic style on its own. No commercially licensed embedding
model is good at rhythm — the music-native alternatives (MERT, MuQ, AudioMAE)
are all non-commercial. So the hand-crafted features are not a refinement, they
are the part expected to carry the signal, and the eval harness must report
three ablations — features only, CLAP only, concatenated — so the contribution
is measured rather than assumed.

Model and checkpoint: HuggingFace `transformers` `ClapModel` with
**`laion/larger_clap_music`** (Apache-2.0, music-trained). Embeddings are 512-d
and arrive already L2-normalised at `.pooler_output`. Note two API traps: the
processor kwarg is `audio=`, not the `audios=` shown in stale model cards, and
`get_audio_features()` now returns an output object rather than a bare tensor.

Training runs on **precomputed embeddings**, so it completes in minutes on CPU
and can be rerun whenever labels accumulate.

Meters supported by the tracker: 4/4, 3/4, 2/4, 6/8, 12/8, 5/4, 7/8, 9/8
additive, and 16-beat cycles.

### 4.2 Seed taxonomy (20 families)

Twenty well-separated, well-documented families. Near-neighbour pairs are
deliberately excluded from v1 — twenty rhythms named correctly beats forty named
confidently and wrongly. The zero-shot fallback covers everything outside the
list, so no user hits a wall.

| Region | Families |
|---|---|
| West and Central Africa | Makossa, Bikutsi (6/8), Soukous, Coupé-décalé, Afrobeat, Highlife, Mbalax |
| Southern Africa | Amapiano |
| North Africa and Middle East | Gnawa, Maqsum/Baladi, Dabke |
| Caribbean and Latin America | Son clave/Salsa, Reggae one-drop, Samba, Baião, Cumbia |
| South and Southeast Asia | Bhangra, Teental (16 beats), Gamelan kotekan |
| Balkans | Rachenitsa (7/8) |

Each `taxonomy` row carries a prose `description`, which doubles as the
zero-shot text prompt — one source of truth for both paths.

### 4.3 Growth

Every user correction to a naming writes a row to `rhythm_labels`. The taxonomy
grows from real usage rather than a data-buying budget. Retraining is triggered
manually once a threshold of new labels accumulates; the eval harness
(section 9) decides whether the new head ships.

---

## 5. Composition engine (`services/compose`)

```
RhythmProfile? + prompt? + lyrics? + title? + language + durationSec
   │
   ├─ 1. prompt synthesis   profile plus intent → ACE-Step tag string
   ├─ 2. lyrics             user-supplied verbatim, OR generated in the target
   │                        language with [verse]/[chorus] section tags and
   │                        syllable counts fitted to the meter
   ├─ 3. generate           ACE-Step 1.5 generate_music() with caption + lyrics;
   │                        when a rhythm was uploaded, task_type="cover"
   │                        with src_audio and cover_noise_strength,
   │                        on a PINNED timestep schedule (see below)
   ├─ 4. VERIFY  ◀── re-run services/rhythm on the GENERATED OUTPUT
   │                 tempo within 2 BPM · downbeat phase within 30 ms
   │                 meter matches · groove cosine at or above 0.80
   │
   ├─ pass → accept, persist scorecard
   └─ fail → raise cover_noise_strength by 0.15 (capped at 0.85),
             re-pin the schedule, reseed, retry (maximum 3 attempts)
             → return the best candidate together with its scores
```

### Revision 1.2 — the coupling is real, and it is on a different parameter

Rev 1.1 deferred this to an empirical spike. Reading ACE-Step 1.5's source
settles it, and the answer overturns two decisions rev 1.1 made.

**The truncation exists.** In `modeling_acestep_v15_base.py`:

```python
if cover_noise_strength > 0.0:
    effective_noise_level = 1.0 - cover_noise_strength
    nearest_t = min(t_values, key=lambda x: abs(x - effective_noise_level))
    t = t[t_values.index(nearest_t):]
    infer_steps = len(t) - 1        # schedule truncated, no compensation
```

Higher strength means closer to the reference, which means *more of the
schedule discarded*. Requesting 60 steps actually executes:

| `cover_noise_strength` | 0.0 | 0.3 | 0.5 | 0.7 | 0.9 | 1.0 |
|---|---|---|---|---|---|---|
| steps run, `shift=1.0` | 60 | 42 | 30 | 18 | **6** | **1** |
| steps run, `shift=3.0` | 60 | 26 | 15 | 8 | **2** | **1** |

**It is `cover_noise_strength`, not `audio_cover_strength`.** The latter never
touches the schedule — its only effect is `if step_idx >= cover_steps`, which
decides when the model stops using cover conditioning. Rev 1.1 named the wrong
knob.

**`text2music` with `reference_audio` is at best fragile, and the two source
readings disagree.** `_neutralize_cover_only_params` resets both strength
parameters to `(1.0, 0.0)` for `text2music`. One reading concludes the retry
ladder would therefore be a complete no-op. A second reading found that with the
default `thinking=True`, a `text2music` request whose LM emits audio codes is
*internally re-dispatched* as `cover` before the neutralisation runs — so the
parameters would be live after all.

That disagreement is itself the argument against the path. Whether the retry
ladder functions would depend on an **undocumented internal task re-dispatch**,
conditioned on whether the LM happened to emit codes. Rev 1.1 chose `text2music`
to keep the LM planner; keeping it costs the feature's reliability. Use `cover`
explicitly, where the behaviour is the same on either reading.

**Two further source facts the retry loop must respect:**

- **`GenerationConfig.use_random_seed` defaults to `True`, and when true the
  seed is ignored entirely** — fresh random integers are drawn per call. A loop
  that varies strength while holding the seed fixed *must* pass
  `GenerationConfig(use_random_seed=False, seeds=[...])`, or every rung varies
  two things at once and the comparison means nothing.
- **`generate_music` filters its own kwargs by introspecting the handler
  signature and silently drops unrecognised ones**, logging a warning rather
  than raising. A misspelled or version-drifted parameter will not fail — it
  will be discarded and generation proceeds on defaults. The compose service
  must validate its parameter dict against the installed signature before the
  call, so a pin bump surfaces as an error rather than as quietly worse output.

**Corrected design.** Use `task_type="cover"` with the rhythm passed as
`src_audio`. Consequences to design around, all verified in source:

- **The LM planner is skipped** for cover. The caption must therefore be
  finished before the call — no chain-of-thought captioning, no automatic
  vocal-language detection. `services/compose` composes the caption itself from
  the `RhythmProfile`, which it was going to do anyway.
- **`audio_duration` is silently locked** to the source clip's length. Trim or
  pad the reference to the requested duration before the call.
- **`reference_audio` is a different parameter** and defaults to 30 s of
  silence. Only `src_audio` feeds the latents. Do not confuse them.
- **The turbo variant cannot run this ladder.** It clamps `inference_steps` to
  8 and forces `guidance_scale` to 1.0, so at `cover_noise_strength` 0.9 the
  schedule leaves **one** step. Use `base` or `sft`.

**The retry must preserve the step count.** Pin the timestep schedule so
truncation becomes a no-op: build a schedule whose first element is exactly
`1 - cover_noise_strength`, and `start_idx` lands at 0 with the full step count
intact. The alternative — inflating `inference_steps` to compensate — also
works and costs nothing, because the discarded head steps never execute, but it
requires replicating the source's `min()`/`index()` tie-breaking exactly rather
than using a closed form. Task group C calibrates the chosen strategy against
measured output; what is no longer in question is *that* compensation is
required.

The groove-cosine floor of 0.80 and the step of 0.15 are likewise calibrated by
the eval harness. Raising the blend on failure is the right *direction* —
rhythmic drift means the model is leaning on text conditioning over the
reference audio — but the magnitude is an empirical question.

**Seed reproducibility is not guaranteed.** ACE-Step 1.5 has an open upstream
fix for same-seed generations diverging. Until it lands on the pinned commit, no
UI may promise "regenerate exactly this take from its seed"; the stored seed is
recorded for provenance, and reproducibility is verified empirically in Task
group C rather than assumed.

Step 4 is the thesis of the product. A diffusion model cannot be made
deterministic, but output that misses its target can be refused. When no attempt
passes, the user is shown the scorecard rather than told the result is good.

The same scorecard is the regression harness for Phase 1.5: when LoRAs arrive,
these numbers prove whether they helped.

At least one of `prompt`, `lyrics`, `title` or `rhythmId` must be supplied;
requests providing none are rejected at validation.

### 5.1 Bounds

**Duration:** 30 to 240 seconds per song in Phase 1. Below 30 seconds the
verification loop has too few downbeats to score reliably; above 240 seconds
GPU cost and coherence both degrade.

**Languages:** ACE-Step 1.5 accepts **50 language codes** via `vocal_language`,
enumerated verbatim in its `acestep/constants.py` as `VALID_LANGUAGES`. That
list is transcribed once into `packages/core` as the single source of truth for
the UI selector, the lyric generator and request validation, and a contract test
asserts it still matches the pinned upstream commit. A request naming an
unsupported language is rejected at validation rather than silently coerced to
English — which is what the model itself does, and is precisely the silent
failure to avoid. Deepening quality within those languages is Phase 2.

---

## 6. Data model

Postgres with pgvector, accessed through Drizzle.

| Table | Purpose | Load-bearing columns |
|---|---|---|
| `profiles` | user record on Supabase auth | `id` |
| `taxonomy` | the 20 rhythm families | `slug`, `region`, `description` |
| `rhythms` | uploaded or library rhythm sources | `sha256`, `audio_key`, `owner_id` |
| `rhythm_profiles` | analysis output | `analyzer_version`, `tempo`, `meter`, `downbeat_offset_ms`, `swing_ratio`, `groove_fingerprint`, `embedding` (vector 512), `label`, `label_confidence`, `label_source` |
| `songs` | finished works | `model_version`, `language`, `audio_key`, `status` |
| `jobs` | analyse and compose work | `idempotency_key`, `modal_call_id`, `status`, `attempts`, `error_code` |
| `song_candidates` | every attempt, not only the winner | `attempt`, `audio_key`, `scorecard` |
| `rhythm_labels` | user corrections | `rhythm_id`, `label`, `user_id` |

Two design points matter beyond the obvious.

**`analyzer_version` and `model_version` appear on every result row.** Without
them there is no way to tell which model produced which result, and retraining
becomes unfalsifiable.

**`rhythm_labels` is the dataset flywheel.** Each correction is a free labelled
example. Storing embeddings in pgvector additionally yields "songs with a
similar groove" and marketplace similarity search at no extra cost.

Row-level security restricts every user-owned table to its owner.

---

## 7. API surface

All contracts are defined once as Zod schemas in `packages/core`, exported as
JSON Schema, and validated against the Python Pydantic models by a contract test
(section 9).

| Method | Path | Purpose |
|---|---|---|
| `POST` | `/api/rhythms` | Register an uploaded object; spawns an analyse job |
| `GET` | `/api/rhythms/:id` | Rhythm plus its profile |
| `POST` | `/api/rhythms/:id/label` | User correction, writes `rhythm_labels` |
| `POST` | `/api/songs` | Create a compose job |
| `GET` | `/api/songs/:id` | Song, candidates and scorecards |
| `GET` | `/api/jobs/:id` | Job status for polling |
| `GET` | `/api/taxonomy` | The seed families |
| `POST` | `/api/webhooks/modal` | HMAC-signed completion callback |

Uploads go directly to R2 through a presigned PUT; audio bytes never transit the
API.

**Authentication:** `GET /api/taxonomy` is public. Every other endpoint requires
an authenticated Supabase session — not for its own sake, but because the quota
and GPU-minute guards in section 8 cannot be enforced without an identity to
attribute spend to. Email magic-link is the only sign-in method in Phase 1.

---

## 8. Error handling

Quality failures and infrastructure failures are **distinct states and are never
conflated**. A song at the wrong tempo is a product outcome carrying a
scorecard; a Modal out-of-memory event is an ops incident that retries silently.

- **Unusable upload** — unsupported codec, longer than 10 minutes, silent, or
  genuinely beatless (ambient, rubato, unaccompanied voice). Rejected with a
  specific reason and an offer to enter tempo and meter manually.
- **Lost webhook** — a reconciliation sweep polls Modal for jobs still in flight
  past their expected duration. Webhooks *will* be dropped; without this, jobs
  leak forever.
- **Idempotency** — jobs are keyed on content hash plus parameters, so a
  double-tapped Generate button returns the existing job instead of consuming a
  second GPU minute.
- **Cost guard** — a per-user daily quota and an account-wide GPU-minute ceiling
  are enforced *before* spawn. Without this, one script can exhaust the budget
  overnight.
- **Lyrics moderation** — checked before generation, not after; after means the
  GPU has already been paid for.
- **Infrastructure retries** — maximum two, with exponential backoff, recorded
  separately from generation attempts.

---

## 9. Testing

The technique that makes this testable without a GPU is **synthesised ground
truth**: click and percussion patterns generated programmatically at a known
BPM, meter and swing ratio. Labels are correct by construction, quantity is
unlimited, and there are no rights issues.

- **Analyzer golden tests** — synthesised fixtures; assert tempo within
  tolerance, meter exact, downbeat phase within 30 ms. CPU only.
- **Contract tests** — the TypeScript to Python boundary validated against the
  single shared schema. In a polyglot monorepo this is where silent breakage
  lives.
- **Unit tests (TDD)** — prompt synthesis, scorecard evaluation, idempotency
  keys, quota arithmetic. Pure functions in `packages/core`.
- **Integration test** — the full spawn, webhook and status flow against a
  stubbed Modal backend. No GPU.
- **Player tests** — component tests plus one Playwright smoke test covering
  load, play, seek and beat-grid alignment.
- **Eval harness** — a committed report, not a test: per-class F1 for the
  classifier, and pass-rate plus mean scores for the composition loop, tracked
  across model versions. Run manually against Modal.

**No GPU runs in CI.** Every automated test executes on free CI runners.

---

## 10. Acceptance criteria

Phase 1 is complete when all of the following hold.

| Gate | Threshold |
|---|---|
| Tempo, synthesised fixtures | at least 99 % within 2 BPM (smoke test — the easy case) |
| Tempo, held-out **real** audio | at least 85 % within 2 BPM after octave-error correction |
| Meter, held-out real audio | at least 80 % exact match |
| Classifier macro-F1 | at least 0.70 across the 20-family seed taxonomy |
| Composition pass-rate | at least 70 % passing verification within 3 attempts |
| Cold generation, end to end | under 3 minutes |
| Warm generation, end to end | under 90 seconds |

The held-out real-audio set is the gate that means something; the synthesised
gate only proves the analyzer is not broken.

---

## 11. Cost

Approximately **1 to 2 cents of GPU per song**, including verification retries,
on a Modal A10G with scale-to-zero. Analysis runs on cheap CPU. Supabase, R2 and
Vercel free tiers cover early development.

**Idle cost is effectively zero.** Spend occurs when someone generates.

---

## 12. Risks

| Risk | Mitigation |
|---|---|
| ACE-Step audio2audio may not follow an uploaded groove tightly enough | The verification loop measures exactly this; if pass-rates are poor, Phase 1.5 LoRAs are the escalation, and the harness already exists to prove it |
| Held-out real-audio labels must be sourced for the eval set | Small set, roughly 20 clips per family, sourced from openly licensed corpora; this is the one unavoidable data task in Phase 1 |
| Modal cold starts may exceed the 3-minute gate | Model weights on a persistent volume; measure early, and keep a warm-pool setting available as a paid fallback |
| **The reference-strength parameter truncates the diffusion schedule.** Raising it toward the reference cuts steps — 60 requested becomes 6 executed at strength 0.9 | Settled from source, not deferred: pin the timestep schedule so truncation is a no-op, or inflate `inference_steps` by replicating the source arithmetic. Compensation is free — discarded head steps never execute |
| `GenerationConfig.use_random_seed` defaults to True and **ignores the seed**, drawing fresh randoms per call | The retry loop pins `use_random_seed=False` with an explicit seed list, or each rung varies strength AND seed and the comparison is meaningless |
| `generate_music` silently DROPS unrecognised kwargs with only a log warning | Validate the parameter dict against the installed handler signature before calling, so a pin bump fails loudly instead of degrading output |
| Reference-audio segment offsets use the **unseeded global `random`**, so reference conditioning can differ across calls even at a fixed seed | Calibration must confirm whether `src_audio` under `cover` shares this path; if it does, the reference must be pre-trimmed to an exact window rather than left to the model to excerpt |
| The turbo variant clamps `inference_steps` to 8 and forces `guidance_scale` to 1.0, leaving one step at high strength | Turbo is unusable for the retry ladder. Use `base` or `sft`; the variant is recorded in `modelVersion` |
| `task_type="cover"` skips the LM planner and locks duration to the source clip | The caption is composed by `services/compose` from the RhythmProfile, and the reference is trimmed to the requested duration before the call |
| An in-org LoRA (`ACE-Step-v1.5-chinese-new-year-LoRA`) is `creativeml-openrail-m` and forbids commercial use | Hard blocklist on the repo id, plus an allowlist of permitted weight repos enforced in the download step rather than by convention. Any track generated with it would be unsellable |
| ACE-Step redistributes Qwen3 derivatives (Apache-2.0) with no LICENSE or NOTICE file | Ship the Apache-2.0 text and attribution for Qwen3 and Qwen3-Embedding into the image ourselves. Cheap now, expensive in diligence later |
| The vendor's "commercially safe training data" claim is unaudited | Never repeat it to buyers as a warranty. Put residual risk in the marketplace terms, budget for similarity screening |
| Zero-shot naming may be confidently wrong | Low-confidence flag surfaced in the UI, and every correction feeds `rhythm_labels` |
| **Torch version conflict between the two ML services.** beat_this wants torch ~2.6; ACE-Step 1.5 pins `torch==2.10.0+cu128` from a custom index | The services must **never share a Modal image**. Two images, two pins, enforced by a CI check that fails if either lockfile references the other's torch version. This is why `services/rhythm` and `services/compose` are separate deployables |
| `audio_cover_strength` may truncate the diffusion schedule as its v1 analogue did, so the retry loop degrades what it tries to fix | Calibration sweep is the *first* task in group C, before any retry logic is written. If the coupling exists, `inference_steps` is scaled to hold effective steps constant |
| Same-seed generations may not reproduce (open upstream fix) | No UI promise of exact regeneration; seed stored for provenance only; verified empirically on the pinned commit |
| CLAP embeddings non-deterministic above 10 s, silently corrupting training data and caches | Deterministic fixed-window chunking with mean pooling, plus a unit test asserting identical embeddings across repeated calls |
| beat_this has **no upstream test CI** — no Python-version matrix, no NumPy 2 job | Pin every transitive dependency explicitly, and gate on an in-container smoke test processing one real track and asserting `downbeats ⊆ beats` before building on it |
| Turbo variant ignores `guidance_scale` and runs 8 steps; base/sft support CFG at ~50 steps | Variant choice is a calibrated decision in group C, not a default. The chosen variant is recorded in `modelVersion` |
