# mixZen Art

Generate a song from a rhythm, then cut a video to its beats.

You give it a groove — either one of twenty rhythm families from around the
world, or an audio file of your own — plus whatever else you want to say: a
title, a mood, lyrics, a language to sing in. It measures the rhythm, writes a
caption from that measurement, generates a song, and can cut a music video
synchronised to the beat. Finished tracks can be published to a marketplace.

It runs on a laptop with **no GPU** and costs **nothing**: rhythm analysis and
video rendering happen locally on CPU, and generation runs on HuggingFace's free
ZeroGPU tier.

This is a final-year university project, assessed by a live demonstration. That
shapes the whole design — see [Honest limitations](#honest-limitations), which
is not an appendix but the part worth reading.

---

## Contents

- [Status](#status)
- [Quick start](#quick-start)
- [How a song gets made](#how-a-song-gets-made)
- [Architecture](#architecture)
- [Repository layout](#repository-layout)
- [Commands](#commands)
- [Configuration](#configuration)
- [Measured performance](#measured-performance)
- [Evaluation](#evaluation)
- [Honest limitations](#honest-limitations)
- [Licensing](#licensing)
- [Troubleshooting](#troubleshooting)

---

## Status

| Feature | State |
|---|---|
| Compose from a prompt, title, lyrics or uploaded rhythm | Working |
| Rhythm **measurement** — tempo, meter, groove fingerprint | Working |
| Rhythm **naming** — which family a recording belongs to | **Does not work on real music.** See below |
| 50 vocal languages | Working |
| Music video, cut to the beat | Working |
| Marketplace — publish, list, price | Working, no checkout by design |
| Media player with provenance | Working |
| Mobile client (Expo) | Builds and typechecks; **never run on a physical device** |
| Trained classifier head | **Not trained.** Pipeline complete, blocked on generation quota |

**638 tests** pass: 206 web, 138 core, 294 Python.

The single most important thing to know: the analyser **measures** rhythm
reliably but **names** it badly. On 29 real recordings it measured 27 and named
zero. That is a measured result, not a guess — see [Evaluation](#evaluation).

---

## Quick start

### Prerequisites

| | |
|---|---|
| Node | 22+ (uses `node:sqlite` and `--env-file-if-exists`) |
| pnpm | 9+ |
| Python | 3.12 exactly (`>=3.12,<3.13`) |
| uv | for the Python workspace |
| ffmpeg | 8.x, at `C:\ffmpeg\bin` or on `PATH` — needed for video |

No GPU. No paid account. No API key is strictly required, though generation is
far more reliable with one — see [Configuration](#configuration).

### Install

```bash
pnpm install
uv sync --all-packages
```

`--all-packages` matters: a bare `uv sync` installs the workspace members but
not their development groups, so tests and linters would be missing.

### Run

Two processes, in this order. The analyser takes about **75 seconds** to warm
up, so start it first.

```bash
pnpm analyser
```

```bash
pnpm dev
```

Then open <http://localhost:3000>.

### Check everything before you rely on it

```bash
pnpm preflight
```

This answers "can I demo right now?" in one command — it checks ffmpeg, the
Python venv, the analyser's readiness, the web app, how many fallback tracks are
cached, how many marketplace listings exist, and whether an API token is set.
It exits non-zero if anything is broken.

---

## How a song gets made

```
  ┌─ pick a family from the menu ─────────────┐
  │   OR                                      │
  └─ upload audio ─► ANALYSER ─► measurement ─┤
                     (18-23s)                 │
                                              ▼
                    your words ──────────► CAPTION
                    (title, mood, lyrics)     │
                                              ▼
                                        GENERATION  ─── live (~16s)
                                              │      └── cached fallback
                                              ▼
                                         THE TRACK
                                         ├─► play it
                                         ├─► publish to the market
                                         └─► cut a video (~2.1x realtime)
```

1. **Measure.** An uploaded file is analysed on a chosen 30-second excerpt,
   picked by 10th-percentile RMS so intros, fades and silence are skipped. You
   get tempo, meter, a swing ratio, a syncopation index, and a 192-bin groove
   fingerprint folded onto one bar.

2. **Caption.** The measurement plus your words become one line of text — the
   only thing a text-conditioned generator can act on. Rhythm family
   descriptions were written to describe *sound* rather than history, so they
   double as generation prompts and as zero-shot classifier text:

   > `amapiano, South African house style with a deep resonant log-drum
   > bassline, wide shaker and hi-hat patterns, airy piano chords and a
   > spacious laid-back groove, 114 bpm, English vocals`

3. **Generate.** ACE-Step on HuggingFace ZeroGPU. If it refuses — and on a free
   tier it does, silently — the app falls back to a pre-generated track in the
   same family and **says so on screen**, with the date that track was really
   made.

4. **Publish or film.** Publishing *copies* the audio into the app rather than
   linking it, so a listing keeps playing after the generator's temporary file
   disappears. The video renderer drives ffmpeg from a beat grid.

---

## Architecture

Four pieces, and each is separate for a specific reason.

### `apps/web` — Next.js 16 studio

The whole product. Server routes hold every secret and every decision about
honesty; the browser is only ever shown what is true.

### `services/rhythm` — resident Python analyser (FastAPI)

**Why a long-running service and not a script:** `import rhythm.analyze` alone
costs **32 seconds** on the target machine, and first-call model loading adds
about 20 more. A per-request subprocess could never work. The service pays that
once at startup, then answers in seconds.

It streams **NDJSON stage events** rather than one JSON blob, because the stages
finish at very different times — tempo and meter land at around 10 seconds, the
fingerprint at 13, the name at 18. The UI uses that to let the rhythm wheel
assemble itself instead of showing a spinner.

Runs **one analysis at a time** on purpose: the machine has two cores, and a
second concurrent analysis makes both slow.

### `services/video` — ffmpeg renderer

Standalone script, stdlib plus ffmpeg only, so a subprocess costs milliseconds.
Backdrops are generated procedurally from a palette chosen by the rhythm's
label; cuts and flashes are driven by the beat grid.

### `packages/core` — the shared contract

Zod schemas, the 20-family taxonomy, the language list, tempo and meter maths,
the caption builder. The Python `RhythmProfile` is a Pydantic mirror of the
TypeScript schema and serialises camelCase on the wire, so both sides speak one
vocabulary. The taxonomy has exactly one source of truth (`packages/core`), and
`pnpm --filter @repo/core schema:emit` generates the JSON the Python side reads.

### `apps/mobile` — Expo client

The generate-and-listen loop only. It calls the same `/api/songs` rather than
reimplementing anything, and imports the taxonomy from `@repo/core` so the lists
cannot drift.

---

## Repository layout

```
apps/
  web/                     Next.js studio, marketplace, API routes
    app/api/songs/         generation, cache fallback
    app/api/rhythm/        proxy to the analyser + status
    app/api/video/         music video rendering
    app/api/market/        listings
    lib/generation/        MusicBackend, layered fallback, ZeroGPU client
    lib/analysis/          analyser client, NDJSON parser, wire contract
    lib/video/             render subprocess, grid projection
    lib/market/            SQLite store, publish
    public/cache/          pre-generated fallback tracks (committed)
  mobile/                  Expo client
packages/
  core/                    schemas, taxonomy, languages, tempo/meter maths
services/
  rhythm/                  Python analyser
    rhythm/                analyze, beats, tempo, meter, groove, embed, excerpt
    rhythm/service/        FastAPI app, warm-up, readiness
    eval/                  licensed corpus, holdout harness, report
    train/                 dataset builder, head training
  video/                   ffmpeg renderer
docs/
  DEMO.md                  what to run on the day
  VIVA.md                  requirements map, running order, likely questions
scripts/
  preflight.mjs            can I demo right now?
  record-demo.mjs          capture a backup video of the flow
```

---

## Commands

### Everyday

| Command | Does |
|---|---|
| `pnpm dev` | studio on :3000 |
| `pnpm analyser` | rhythm service on :8001 (~75s to warm) |
| `pnpm preflight` | check everything is ready |
| `pnpm test` | all test suites |
| `pnpm check-types` | all typechecks |

### Before a demonstration

| Command | Does |
|---|---|
| `pnpm rehearse` | fill the fallback cache, then seed the market |
| `pnpm prewarm` | generate fallback tracks only |
| `pnpm seed-market` | publish cached tracks as listings |
| `node scripts/record-demo.mjs` | record a backup video of the whole flow |

`prewarm` is **resumable and idempotent**. It stops after repeated failures and
keeps whatever it generated, so running it several times as quota returns is
both safe and the expected way to use it.

### Evaluation and training

```bash
# fetch the licensed corpus (does not commit audio)
cd services/rhythm && python -m eval.fetch_corpus

# measure the analyser against it
python -c "from pathlib import Path; from eval.run_holdout import run_holdout; \
  run_holdout(Path('eval/manifest.csv'), Path('eval/corpus'), Path('eval/report.json'), \
  generated_on='2026-09-02')"

# generate labelled training audio, then train a head
pnpm --filter web generate-training-set --per-family 8
cd services/rhythm && python -m train.build_dataset && python -m train.train_head
```

---

## Configuration

All optional. Put them in `apps/web/.env` (gitignored).

| Variable | Effect |
|---|---|
| `HF_TOKEN` | **Strongly recommended.** Raises the ZeroGPU allowance. Must have *inference* permission — a `repo.content.read`-only token silently behaves as anonymous |
| `MIXZEN_DEMO_MODE=1` | Serve the cached library *first* and only try live generation if nothing is cached. For a venue with no usable network |
| `MIXZEN_SPACE_URL` | Point at a different ACE-Step Space — a private duplicate gets its own quota |
| `RHYTHM_SERVICE_URL` | Where the web app looks for the analyser (default `http://127.0.0.1:8001`) |
| `RHYTHM_HEAD_PATH` | Trained classifier head (default `train/head.joblib`). Absent means zero-shot |
| `RHYTHM_NUM_THREADS` | Thread-pool size (default 2, matching the physical cores) |

> **Token permissions matter more than they look.** A token with only
> `repo.content.read` authenticates successfully, passes every validity check,
> and is then ignored for inference — so generation silently falls back to the
> anonymous quota. If generation refuses with a valid token, check its scopes
> before you blame the quota.

---

## Measured performance

On the target machine — Intel i5-7200U, 2 physical cores, 16 GB RAM, no GPU.

### Rhythm analysis, 60-second file

| Stage | Before optimisation | Now |
|---|---|---|
| decode + excerpt search | 0.53s | 0.5s |
| `track_beats` (beat_this) | 13.0s | 9–13s |
| `analyze_groove` | 16.3s | **2.8s** |
| CLAP audio embedding | 5.5s | 3.8–5.7s |
| taxonomy text embeddings | 3.0s | **0.0s** (disk cache) |
| zero-shot naming | 3.2s | **0.0s** |
| **Total** | **38.5s** | **18–23s** |

Three changes did that: measuring a 30-second excerpt instead of the whole file;
replacing librosa's 2-D median filters with 1-D lanes (bit-identical, 4–9×
faster — verified with `np.array_equal`); and caching the static taxonomy text
embeddings to disk.

A previously analysed file returns in **~0.2s** from a content-hash cache.

### Everything else

| | |
|---|---|
| Song generation (60s, with vocals) | ~16s |
| Video render | ~2.1× realtime (60s song ≈ 30s) |
| Analyser cold start | ~75s, once per launch |

The 9–13s spread on identical work is thermal — two cores under sustained load.

---

## Evaluation

`services/rhythm/eval/` holds a corpus of **29 openly licensed real recordings
across 14 of the 20 families**, and a holdout harness. `eval/report.json` is the
current result.

```json
{ "clipsMeasured": 27, "clipsNamed": 0, "clipsUnnamed": 27,
  "tempoAccuracy": null, "meterAccuracy": null,
  "labelAgreementWithSourceTags": 0.0 }
```

Read that carefully, because each field is deliberate:

- **27 of 29 measured.** Two refused: one gamelan clip where the beat tracker
  found a single beat (gamelan's pulse is unlike its training data), and one
  file that would not decode.
- **0 named.** Not one clip cleared the zero-shot classifier's confidence floor.
  This is the classifier *declining*, not guessing wrongly — the report reports
  both counts precisely so the two cannot be confused.
- **`tempoAccuracy: null`, not `0`.** No clip has hand-verified ground truth, so
  those gates have no denominator. Null is the truthful value.
- **`labelAgreementWithSourceTags`, not `macroF1`.** It measures agreement with
  uploaders' genre tags that nobody has listened to and confirmed. Under the
  name "macro-F1" it would eventually be quoted as an accuracy figure it is not.

The corpus is one listening session away from supporting real accuracy claims:
fill `trueBpm` and `trueMeter` in `manifest.csv` by ear and the gates in
`eval/README.md` start scoring.

---

## Honest limitations

Everything here is measured or verified, not suspected.

**Rhythm naming does not work on real music.** Zero-shot CLAP named none of 27
real recordings. CLAP is timbre-biased and was never trained to separate rhythm
families. Tempo, meter and groove fingerprint are still real measurements — only
the *name* is missing, and the app says so on screen rather than inventing one.

**No classifier has been trained.** The pipeline is complete and tested
(`train/build_dataset.py`, `train/train_head.py`, loader, `/readyz` reporting,
holdout threading) but `train_head.py` requires 8 examples per class and the
licensed corpus has about two. Generating the rest needs API quota. Note that a
head trained on generated audio would learn *ACE-Step's rendition* of a rhythm,
which is not the same as the rhythm.

**Analysis reads a 30-second excerpt, not the whole track.** Stated in the UI
and in the response. It makes wall-clock a constant rather than a property of
the file, which is what makes the analyser safe to point at an unknown upload.

**The video's beat grid is projected, not measured.** `RhythmProfile` carries a
tempo but not individual beat times, so the grid is extrapolated from tempo,
downbeat offset and meter. For metronomic generated audio that is close; a track
that drifts will drift away from the cuts. The UI states this every time.

**The tempo shown can differ from the tempo used.** Beat trackers make octave
errors — a 96 bpm test file measured 288. The displayed value is always the raw
measurement; captions and video grids use an octave-resolved figure. Deliberate,
and commented at both call sites.

**Four families have no corpus coverage** — makossa, bikutsi, soukous,
coupé-décalé. Openly licensed West/Central African dance music is essentially
absent from the sources available, which is a real gap in the region the
taxonomy covers most closely.

**The marketplace has no checkout.** A price is a number the maker sets. There
is no payment processing and the pages say so.

**The mobile app has never run on a phone.** It typechecks and builds for the
Expo web target and the full loop was verified through a proxy, but no physical
device or emulator was available.

---

## Licensing

**Code** in this repository is coursework.

**Models** are all permissively licensed and run without an account:

| | |
|---|---|
| ACE-Step | MIT (code and weights) |
| beat_this | MIT (code and weights) |
| CLAP `laion/larger_clap_music` | Apache-2.0 |

**Evaluation audio** is not redistributed. Every row in
`eval/manifest.csv` records its licence, licence URL, source URL and a SHA-256,
and the audio itself is gitignored — the manifest plus `fetch_corpus.py` is the
reproducible artefact. **NoDerivatives licences are rejected by a tested
filter**, because the corpus takes excerpts and an excerpt is a derivative.

Clips whose public-domain claim was implausible on its face — commercially
released records marked public domain by an uploader with no standing to do so —
were removed rather than used.

---

## Troubleshooting

**Generation refuses with no reason.** The Space answers HTTP 200 with
`event: error, data: null` when the free allowance is spent. Check your token's
*scopes* first — it needs inference permission, and a read-only token fails this
way while looking valid. Otherwise the quota resets on its own. `pnpm prewarm`
banks whatever it can each attempt.

**Uploads fail for the first minute.** The analyser is warming. `/readyz`
reports `warming` with seconds elapsed and expected; the UI shows it.

**`pnpm preflight` warns about the track cache.** Fewer than three cached tracks
means the fallback can rescue almost nothing if generation fails mid-demo. Run
`pnpm rehearse`.

**The mobile web client is blocked by CORS.** `/api/songs` allows localhost and
private-network origins only. Native React Native is unaffected — its fetch
sends no origin.

**Video renders but the cuts feel loose.** The grid is projected from the tempo.
Check whether the measured tempo is an octave off.

---

## Further reading

- [`docs/DEMO.md`](docs/DEMO.md) — what to run on the day, in order
- [`docs/VIVA.md`](docs/VIVA.md) — requirements map, running order, likely questions
- [`services/rhythm/eval/README.md`](services/rhythm/eval/README.md) — corpus methodology
- [`services/rhythm/train/README.md`](services/rhythm/train/README.md) — what a trained head would and would not be
- `/about` in the running app — the same story for a non-technical reader
