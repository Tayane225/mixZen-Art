# Baseline audit — mixZen Art, 18 November 2026

State of the repository **before** the engineering work described in
`03-engineering-report.md`. Commit `301e3bd`, plus a set of uncommitted changes
that were already in the working tree when this audit started (twelve
contemporary genre presets, a `StylePicker` component, a track-length selector,
style-led captions and a generation budget scaled to duration). Those changes
were preserved untouched and are part of the baseline measured here.

Machine: Windows 11, Intel i5-7200U (2 physical cores), 16 GB RAM, **no GPU**.
Node 22.14, Python 3.12 (uv), ffmpeg/ffprobe 9.0.2, Expo SDK 57.

---

## 1. What exists and works

| Area | State at baseline |
|---|---|
| Song generation (ACE-Step on HuggingFace ZeroGPU) with cached fallback | Working. Provenance shown on every track. |
| 20 rhythm families + 12 contemporary genre presets (uncommitted) | Working as generation briefs. |
| Rhythm **measurement** (tempo, meter, swing, syncopation, 192-bin fingerprint) | Working on real audio; streamed as NDJSON stages. |
| Rhythm **naming** | Zero-shot CLAP, optionally preceded by a trained MLP head if `train/head.joblib` exists. See §4. |
| Procedural music video (ffmpeg, `services/video/render.py`) | Working for audio this app serves from disk; synchronous request (up to 4 min). |
| Marketplace (SQLite via `node:sqlite`, publish copies audio into `public/market/`) | Working. No checkout by design. |
| Mobile (Expo) | Generate-and-play only. Typechecks; never run on a device. |

## 2. Test, type, lint and build baseline

| Check | Command | Result |
|---|---|---|
| Core unit tests | `pnpm test` (turbo) | **148 passed** — the only package turbo runs |
| Web unit tests | `pnpm --filter web test:unit` | **220 passed** — *not* run by `pnpm test` |
| Python tests | `uv run pytest` | **297 passed** (7 min 29 s) |
| Type checks | `pnpm check-types` | 3/3 packages clean |
| mypy (strict) | `uv run mypy` (services/rhythm) | clean, 31 files |
| Lint (JS/TS) | `pnpm lint` | **no-op**: no workspace defines a `lint` script ("No tasks were executed") |
| Lint (Python) | `uv run ruff check .` | 33 findings, **all in `train/train_on_colab.ipynb`** (generated notebook); source files clean. `services/video/render.py`: 1 finding (comment spacing). |
| Build | `pnpm --filter web build` | succeeds; Turbopack warns that `lib/market/store.ts` resolves a path from `process.cwd()` and traces the whole project |
| Preflight | `pnpm preflight` | ffmpeg, venv, cache (7 tracks), market (13 listings), token PASS; analyser and web FAIL only because neither was running |

**Total: 665 tests passing.** The README claims 638 (206 web); both figures are stale.

### Failures in the tooling, with causes

1. **`pnpm test` silently skips the web suite.** `apps/web/package.json` names its
   script `test:unit`; turbo's `test` task only runs scripts named `test`.
2. **`pnpm lint` does nothing.** `turbo.json` declares a `lint` task but no
   package defines one, and turbo treats that as success.
3. **Python lint/type checks are not wired into any root command**, so they
   only run when someone remembers them.

## 3. Architecture and dependencies

- `apps/web` — Next.js 16 (Turbopack), React 19. Server routes: `/api/songs`
  (generation, layered live→cache), `/api/rhythm` (proxy to the analyser),
  `/api/video` (synchronous procedural render), `/api/market` (+`[id]`).
- `services/rhythm` — FastAPI analyser: beat_this (MIT) → tempo/meter → HPSS
  groove fingerprint → CLAP `laion/larger_clap_music` (Apache-2.0) → naming.
  One analysis at a time; NDJSON stage events; content-hash profile cache.
- `services/video/render.py` — stdlib + ffmpeg; palettes keyed by family.
- `packages/core` — Zod schemas, taxonomy, captions, tempo/meter maths. The
  Python `RhythmProfile` mirrors the Zod schema (`extra="forbid"`), and a drift
  test pins the committed JSON Schema.
- Persistence: one SQLite file (`apps/web/data/market.db`) for listings only.
  Songs are not persisted; a generated track exists only in the browser state.
- No user accounts or identity of any kind.

## 4. Rhythm classification — current performance and root causes

Two evaluation runs are on record against the 29-clip licensed corpus
(`services/rhythm/eval/manifest.csv`, 14 of 20 families, labels taken from
archive.org uploader subject tags):

| Naming path | Measured | Named | Named **and** agreeing with the source tag |
|---|---|---|---|
| Zero-shot CLAP (2026-09-02) | 27 / 29 | 0 | 0 |
| Trained MLP head on ACE-Step–generated audio (2026-09-04, committed) | 27 / 29 | 20 | **0** |

The README still describes only the first row ("no classifier trained").

Root causes established from the code and data at baseline (quantified in
`02-rhythm-diagnosis.md`):

1. **The evaluation labels are not ground truth.** Several rows contradict
   their own metadata: `mbalax/RicoTan…` is titled *"Kasih itu sabar dan murah
   hati"* (Indonesian — the search term `sabar` matched the Indonesian word, not
   the Senegalese drum); `gnawa/sirius_202401` is a *kyuchek* (Balkan Roma
   dance); `afrobeat/jamendo-435171` is titled *"Midday Reggae"*;
   `samba/jamendo-131181` is *"boogui swing"*. No row has been verified by ear.
   "0 agreed" therefore mixes classifier error with label error.
2. **The trained head is overconfident by construction.** An unregularised
   `MLPClassifier(256,128)` fitted on 194 generated clips, whose raw
   `predict_proba` is compared with a fixed 0.45 floor. It names 20/27 real
   recordings with high scores and agrees with none: a domain-shift failure
   (ACE-Step renditions ≠ real recordings) with no out-of-distribution check.
3. **Zero-shot CLAP is timbre-led.** Descriptions name instruments; CLAP's
   similarity to them is weak and flat across families, so the softmax never
   clears 3× chance.
4. **No uncertainty model.** The only states are "named" or "unnamed"; there
   are no alternative candidates, no calibration, no OOD rejection.
5. **Decoding lost its fallback for uploads.** `decode()` passes a `BytesIO` to
   `librosa.load`; for byte buffers only libsndfile is tried, so files ffmpeg
   could decode are refused (the mbalax clip: "Format not recognised").
6. **Meter is a bare pulse count.** An additive 7/8 tracked as three uneven
   beats reads `3/4`; a 6/8 tracked at dotted-quarter level reads `2/4`.
7. **The profile cache key ignores the naming model.** Swapping
   `head.joblib` keeps serving cached labels from the previous model.
8. **Analyser start-up depends on the network.** CLAP loads with online
   `HEAD` checks; offline, warm-up spends minutes in retry back-off.
9. The naming step is duplicated in `rhythm/analyze.py` and the service's
   `analyze_streaming`, so any fix must reach both.

## 5. Music video at baseline

`/api/video` renders procedurally (beat-cut backdrops, title card) in one
synchronous request. It refuses any audio not served from `public/` — which
includes **every freshly generated live track** (its audio is a remote
HuggingFace URL), observed in the session logs as `POST /api/video 400`. There
is no AI video generation, no job model, no progress, no cost handling.

## 6. Marketplace at baseline

Publishing copies the audio into `public/market/<id>.<ext>` and writes a row.
Gaps: no ownership (seller is free text), no rights confirmation, no
description field, no video attachment, and **no idempotency** — publishing the
same track twice creates two listings. Prices are stored in minor units; there
is no checkout and the UI says so.

## 7. Other observations

- *(Correction, made later the same day.)* An earlier version of this audit
  said `reggaeton` had no palette in `render.py`. That was wrong: the committed
  file already has one. A duplicate entry added on the strength of that claim
  silently overrode it, was caught by `ruff` (F601), and was removed.
- `GENRE_PRESETS` are generation briefs only; the analyser cannot recognise them
  and the code says so.
