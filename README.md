# mixZen Art

Generate a song from a rhythm, make a music video of it, and publish both.

You give it a style — one of twenty measured rhythm families from around the
world, one of twelve contemporary genre presets, or an audio file of your own —
plus whatever else you want to say: a title, a mood, lyrics. It measures the
rhythm, writes a brief from that measurement, and **Claude (Anthropic API)
composes the song as a score** — drum patterns, bass, chords and melody, bar by
bar — which **this app's own synthesizer plays** into audio. The studio keeps
the song. From it you can make a music video — scenes drawn by Claude and
animated to the beat on this machine, an AI video from LTX, or a free
procedural video cut by ffmpeg — and publish the song, with its video, to a
marketplace.

Songs are **instrumental**: Claude writes notes, not sound, and the synthesizer
cannot sing, so lyrics shape the lead melody's phrasing only. Everything runs
on a laptop with **no GPU**. Claude is **paid per use** (a song's score costs
cents; a Claude-designed video shows its ceiling, under $1, and asks first).
Without an `ANTHROPIC_API_KEY`, songs come from a pre-made library and say why,
and the procedural video still works.

This is a final-year university project, assessed by a live demonstration. That
shapes the whole design — see [Honest limitations](#honest-limitations), which
is not an appendix but the part worth reading.

---

## Contents

- [Status](#status)
- [Quick start](#quick-start)
- [How a song gets made](#how-a-song-gets-made)
- [Music videos](#music-videos)
- [Marketplace, ownership and media links](#marketplace-ownership-and-media-links)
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
| Compose from a prompt, title, lyrics or uploaded rhythm | Claude writes the score, the app's synthesizer plays it (instrumental). **Built and tested with a fake client; not yet run against the real API** (no key on this machine) |
| 12 contemporary genre presets, including hip-hop, R&B and afrobeats | Working |
| Rhythm **measurement** — tempo, meter, groove fingerprint | Working. Meter can also read additive (7/8, 9/8) and compound (6/8, 12/8) bars when the evidence is consistent, and says how it decided — tested on synthetic grids; no corpus recording has triggered it yet |
| Rhythm **naming** — which family a recording belongs to | **Does not work on real music.** It now answers *named*, *uncertain* or *unknown*, with candidates, the reason and the model's measured skill. See [Evaluation](#evaluation) |
| Classifier head | Trained on 23 real recordings whose labels nobody has verified, so it **suggests and never names**; its suggestions measure at chance |
| 50 vocal languages | Only in the pre-made library (made earlier with ACE-Step). Songs Claude composes are instrumental |
| Songs kept by the studio, owned by the device that made them | Working |
| Music video — designed by Claude (paid per use) | Claude draws 3–5 scenes as SVG; checked, rasterized and animated to the beat over the original song. Tested end to end with a fake client, real rasterizer and real ffmpeg; **not yet run against the real API** |
| Music video — procedural (ffmpeg, free) | Working: background job, progress, cancel, original soundtrack |
| Music video — AI (LTX audio-to-video, paid) | **Built up to the API key; never run against the real service** (no key here). Tested end to end with a fake provider and real ffmpeg |
| Marketplace — publish a finished song with its video | Working: rights confirmation, description, price, one listing per song. **No checkout, by design** |
| Media player with provenance | Working |
| Mobile client (Expo) | Generate, play, make a video, publish. Typechecks; **never run on a physical device** |

**987 tests** pass: 382 web, 148 core, 457 Python (7 December 2026). `pnpm test`
runs the first two; `pnpm test:python` the third.

The single most important thing to know: the analyser **measures** rhythm
but **cannot name** it in real recordings. On 39 real recordings it
measured 38; no model tried — zero-shot CLAP, an MLP trained on generated audio,
or seven classifiers trained on the real recordings themselves — did better
than chance on recordings it had not seen. That is a measured result, not a
guess — see [Evaluation](#evaluation).

---

## Quick start

### Prerequisites

| | |
|---|---|
| Node | 22+ (uses `node:sqlite` and `--env-file-if-exists`) |
| pnpm | 9+ |
| Python | 3.12 exactly (`>=3.12,<3.13`) |
| uv | for the Python workspace |
| ffmpeg + ffprobe | 8.x or later, at `C:\ffmpeg\bin` or on `PATH` — needed for every music video, and by the analyser for formats libsndfile cannot decode |

No GPU. No paid account. No API key is strictly required, though generation is
far more reliable with one — see [Configuration](#configuration). The AI music
video needs a paid LTX key; without one it is shown as unavailable.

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
cached, how many marketplace listings exist, whether an API token is set, and
whether the AI music video is configured (never printing the key). It exits
non-zero if anything is broken.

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
                                   CLAUDE writes a score ─── live (a minute or two)
                                   SYNTHESIZER plays it  │  └── pre-made library
                                              ▼
                                  THE TRACK (kept by the studio)
                                         ├─► play it
                                         ├─► make a music video
                                         │     ├─ designed by Claude: paid per use, after you confirm
                                         │     ├─ AI: LTX, paid, after you confirm the price
                                         │     └─ procedural: ffmpeg, free (~2.1x realtime)
                                         └─► publish to the market
                                               (rights confirmed, video attached if you want)
```

1. **Measure.** An uploaded file is analysed on a chosen 30-second excerpt,
   picked by 10th-percentile RMS so intros, fades and silence are skipped. You
   get tempo, meter, a swing ratio, a syncopation index, and a 192-bin groove
   fingerprint folded onto one bar.

2. **Caption.** The measurement plus your words become one line of text, the
   brief. Rhythm family descriptions were written to describe *sound* rather
   than history, so they double as briefs and as zero-shot classifier text:

   > `amapiano, South African house style with a deep resonant log-drum
   > bassline, wide shaker and hi-hat patterns, airy piano chords and a
   > spacious laid-back groove, 114 bpm`

3. **Compose and play.** Claude (`claude-opus-5-5`, one request,
   `lib/generation/claude-music.ts`) gets the brief, the exact tempo and meter,
   the number of steps in a bar and the number of bars to fill, and answers with
   a schema-checked score: sections, a form, drum patterns per step, and bass,
   chord and lead lines as `step:pitch:length` events. The app's synthesizer
   (`lib/generation/synth.ts`: oscillators, plucked strings, mallets, noise
   drums, a little reverb) plays it at exactly that tempo into a stereo WAV, so
   the music video's beat grid matches the audio. If Claude cannot answer — no
   key, a refusal, the network — the app falls back to a pre-made track in the
   same family and **says so on screen**, with the reason and the date that
   track was really made.

4. **Keep.** The studio stores a copy of the finished audio (the generator's
   own file is temporary) and records the song against the browser or phone
   that made it — see [ownership](#marketplace-ownership-and-media-links).

5. **Film or publish.** Under the player are two actions, *Create Music Video*
   and *Publish to Marketplace*. Both work from the stored song, so neither
   depends on the generator's link still being alive.

---

## Music videos

*Create Music Video* offers three kinds, and every finished video says which
one it is:

| | Designed by Claude (default) | AI-generated (LTX) | Procedural |
|---|---|---|---|
| Made by | Claude draws 3–5 scenes as SVG illustrations (`lib/video/claude-scenes.ts`); the app checks and rasterizes them, then `render.py` pans and crossfades them on the beat | LTX audio-to-video API (`ltx-2-5-fast` by default, or `ltx-2-5-pro`) | `services/video/render.py` driving ffmpeg on this machine |
| Cost | Paid per token; the page shows the ceiling (about $0.82) and asks first. Usually far less | Paid per second of audio — shown, then confirmed, before anything is sent | Free |
| Label on the result | *Scenes drawn by Claude (…) as vector art, animated to the beat by ffmpeg* | *AI-generated video (LTX …)* | *Procedural video (ffmpeg, no AI model)* |
| Needs | `ANTHROPIC_API_KEY`, ffmpeg | `LTX_API_KEY`, ffmpeg | ffmpeg |

Claude's SVGs are a model's output rasterized on this machine, so each one is
checked first: scripts, embedded images, style sheets, entity declarations and
any reference outside the document are refused, and a refused scene is dropped
(the video needs at least two).

Either way the video is a **background job** that survives a page reload and a
server restart: `queued → preparing → generating → assembling → completed`, or
`failed` / `cancelled`. The page shows progress, can cancel, and ends with a
player, a download link and *Make another version*.

### How an AI video is made from a whole song

One LTX request accepts **2 to 20 seconds** of audio (20 s for `ltx-2-5-fast`
at 720p or 1080p, 10 s for `ltx-2-5-pro` or for 1440p/4K — the limits are from
the provider's documentation, read 2026-11-18, and live in
`apps/web/lib/video/ltx/config.ts`). A song is therefore cut into segments:

1. **Plan.** Inside each allowed window the planner cuts on the latest 8-bar
   boundary, else 4-bar, else 2-bar, else bar line, using the song's tempo and
   meter (the family's typical tempo when nothing was measured). With no tempo
   it splits evenly and says so (`planBasis`). No segment is left under 2 s.
2. **Prompt.** One visual brief per song — style (*cinematic, performance,
   visualizer, abstract, cultural, custom*), the rhythm family's description,
   your own words — then a per-segment line carrying its position in the song
   and its loudness relative to the rest. When the style was not confidently
   identified, the *cultural* style is replaced with a neutral one, and the
   page says so rather than inventing a culture for the song.
3. **Generate.** Each segment is submitted with its own slice of the song. In
   *chained* continuity (the default) segments run one after another and each
   starts from the last frame of the one before; *independent* runs up to
   `LTX_MAX_CONCURRENT` at once.
4. **Assemble.** Each clip is conformed to an exact frame count (rounded
   cumulatively, so 40 segments do not drift), the clips are concatenated, and
   **the original song is laid underneath as the soundtrack** — the provider's
   audio track is discarded. The result (H.264 + AAC, fast-start MP4) is checked
   with ffprobe for codecs and duration before the job is marked completed.

### Money, retries and cancelling

- **Estimate first.** `POST /api/songs/:id/videos/estimate` has no side effects:
  segments × whole seconds × the documented price per second. The job is
  refused (`409`) unless the request carries a confirmed amount at least equal
  to the server's own estimate, and an idempotency key, so a double click or a
  retried request replays the same job instead of paying twice.
- **Retries never double-bill.** Rate limits (`429`, honouring `Retry-After`),
  server errors and time-outs at *submission* are retried up to four times with
  back-off. A segment the provider has *accepted* is never resubmitted
  automatically, because it may already be billed: the job fails, and *Retry
  failed segments* asks for confirmation of just those segments' cost.
- **Provider refusals are shown as they are**: insufficient credit, content
  filtered, invalid request.
- **Cancel** stops the job at the next safe point. LTX has no cancel endpoint,
  so a segment already submitted may still be billed; the page says so.

### What has and has not been verified

The whole pipeline — planning, prompts, submission, polling, retry rules,
download, frame-exact assembly with the original soundtrack, cancellation,
validation — is tested end to end against **a fake provider and real ffmpeg**
(`lib/video/jobs/runner.test.ts`). **No request has ever been made to the paid
LTX API**: this machine has no key. The only contact was an unauthenticated
request, answered `401`, which confirms the endpoint and its authentication
scheme and nothing more. The request and response shapes come from the
provider's documentation. The first real run should be a single short song.

## Marketplace, ownership and media links

**There are no accounts.** The studio hands each browser a signed creator token
in an `httpOnly` cookie, and the phone app asks `POST /api/session` for one and
sends it as an `x-mixzen-creator` header. Songs, video jobs and listings belong
to the token that made them; anyone else gets `404`, not somebody else's song.
The token is device-scoped — clearing cookies, or restarting the phone app,
starts a new identity — which is enough to keep two visitors at a demonstration
apart and is **not an account system**.

**Publishing** works from a stored song, never from a URL the browser supplies:

- the maker must confirm they hold the rights to publish it;
- a description (up to 1,000 characters) and a price are optional — a price is a
  number the maker sets, and **there is no checkout**;
- a video can be attached only if it is a *completed* job of the same song by
  the same maker, and the listing says whether it is AI-generated or procedural;
- publishing is idempotent: one listing per song, and publishing again returns
  the existing listing.

**Media links** for song audio and finished videos are signed and expire after
six hours; they support HTTP range requests so players can seek.

---

## Architecture

Four pieces, and each is separate for a specific reason.

### `apps/web` — Next.js 16 studio

The whole product. Server routes hold every secret and every decision about
honesty; the browser is only ever shown what is true.

State lives in **one SQLite file** (`node:sqlite`, migrated in place by
`lib/db.ts`): songs, music-video jobs and their segments, and marketplace
listings. Audio and video files live under `apps/web/data/` and are served only
through signed, expiring links. Video jobs are run by a small in-process runner
(`lib/video/jobs/runner.ts`). Job state is in the database, so after a server
restart an unfinished job resumes the next time anything asks after it (the
open page polls every few seconds). That is the right size for one laptop, and
the first thing to replace with a real queue if this ever ran on more than one
server.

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

Naming answers in one of three states — **named**, **uncertain** (here are the
likeliest families, and the reason none was chosen) or **unknown** (unlike
anything the model was trained on) — with ranked candidates, an explanation and
the model that answered. A family is named only when a head that is allowed to
assert names clears its score floor, its margin and an out-of-distribution
check. The head deployed today is not allowed to; see [Evaluation](#evaluation).

### `services/video` — ffmpeg renderer

Standalone script, stdlib plus ffmpeg only, so a subprocess costs milliseconds.
Backdrops are generated procedurally from a palette chosen by the rhythm's
label; cuts and flashes are driven by the beat grid.

### `packages/core` — the shared contract

Zod schemas, the 20-family rhythm taxonomy, 12 contemporary studio presets, the
language list, tempo and meter maths, the caption builder. The Python `RhythmProfile` is a Pydantic mirror of the
TypeScript schema and serialises camelCase on the wire, so both sides speak one
vocabulary. The taxonomy has exactly one source of truth (`packages/core`), and
`pnpm --filter @repo/core schema:emit` generates the JSON the Python side reads.

### `apps/mobile` — Expo client

Generate, listen, make a music video, publish. It calls the same routes as the
web studio rather than reimplementing anything — the estimate, the cost
confirmation, the job and the listing rules are all the server's — and imports
the taxonomy from `@repo/core` so the lists cannot drift. A finished video
opens in the phone's own player from its signed link.

---

## Repository layout

```
apps/
  web/                     Next.js studio, marketplace, API routes
    app/api/songs/         generation (+ cache fallback); stores the song
    app/api/songs/[id]/    a stored song: detail, signed audio, videos, estimate
    app/api/video-jobs/    job status, cancel, retry failed segments, signed video
    app/api/session/       creator token for the mobile app
    app/api/rhythm/        proxy to the analyser + status
    app/api/video/         one-shot procedural render (original route, kept)
    app/api/market/        listings; publish from a stored song
    lib/db.ts              the SQLite file and its migrations
    lib/identity.ts        signed creator tokens
    lib/media.ts           signed, expiring media links with range support
    lib/songs/             song store, stored audio
    lib/generation/        MusicBackend, layered fallback, the two Space clients
    lib/analysis/          analyser client, NDJSON parser, wire contract
    lib/video/             procedural render, ffmpeg assembly
    lib/video/ltx/         LTX client, limits, prices, segment planner, prompts
    lib/video/jobs/        job store, runner, creation, public view
    lib/market/            listing store, publish
    public/cache/          pre-generated fallback tracks (committed)
    data/                  database, stored songs and videos (gitignored)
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
| `pnpm test` | TypeScript suites: `packages/core` and `apps/web` (vitest) |
| `pnpm test:python` | Python suites (pytest; several minutes — it loads real models) |
| `pnpm check-types` | all typechecks, including the mobile app |
| `pnpm lint` | ruff over `services/` (the generated notebook is excluded) |
| `pnpm --filter web build` | production build of the studio |

After pulling changes that add API routes, **restart `pnpm dev`**: a dev server
that was already running can keep answering new routes with its 404 page.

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

From `services/rhythm`, with `uv run` in front of each:

```bash
python -m eval.fetch_corpus            # fetch the licensed corpus (audio is not committed)
python -m eval.audit_labels            # metadata audit: label status, independent groups, licence checks
python -m eval.verify_labels           # listening session: mark rows verified / rejected (local page)
python -m eval.extract                 # measure every recording once (cached by analyser + feature version)
python -m train.train_real --labels unverified   # compare classifiers, nested evaluation, write the head
```

`train_real` defaults to `--labels verified`, and refuses to run until rows
have been verified by ear. `--labels unverified` is what has actually been run;
its report is marked provisional, and a head trained that way may suggest
candidates but never assert a name. Reports go to `eval/reports/`. The
original generated-audio path (`generate-training-set`, `train_head`) still
works and is described in `services/rhythm/train/README.md`.

---

## Configuration

All optional. Put them in `apps/web/.env` (gitignored); `apps/web/.env.example`
documents each one.

| Variable | Effect |
|---|---|
| `ANTHROPIC_API_KEY` | **Needed for new songs** and for Claude-designed videos. A key from <https://platform.claude.com/settings/keys>, put in `apps/web/.env.local`; read by the Anthropic SDK on the server only. Paid per token. Absent: songs come from the pre-made library and say why |
| `MIXZEN_DEMO_MODE=1` | Serve the pre-made library *first* and only ask Claude if nothing is cached. For a venue with no usable network |
| `HF_TOKEN` | Only for `pnpm prewarm`, which still fills the pre-made library with ACE-Step on Hugging Face ZeroGPU. Must have *inference* permission |
| `MIXZEN_SPACE_URL` | Only for `pnpm prewarm`: another ACE-Step Space of the same shape |
| `LTX_API_KEY` | Enables the **paid** AI music video. Read only on the server; never sent to a browser, the phone app, a log or a response. Absent: AI video is shown as unavailable |
| `LTX_VIDEO_MODEL` | `ltx-2-5-fast` (default) or `ltx-2-5-pro` — the form's starting choice |
| `LTX_VIDEO_RESOLUTION` | `1280x720` (default), `1920x1080`, `2560x1440` or `3840x2160` |
| `LTX_VIDEO_FPS` | `24` (default), `25`, `48` or `50` |
| `LTX_MAX_CONCURRENT` | Segments in flight at once in *independent* mode (default 2, the provider's default account limit) |
| `LTX_API_BASE_URL` | Default `https://api.ltx.io`; anything not `https://` is ignored |
| `MIXZEN_SECRET` | Signs creator tokens and media links (32+ characters). Unset: one is generated once into `data/.secret` |
| `MIXZEN_DATA_DIR` | Where stored songs and videos go (default `apps/web/data`) |
| `MIXZEN_DB` | The SQLite file (default `data/market.db`; the older `MIXZEN_MARKET_DB` is still read) |
| `RHYTHM_SERVICE_URL` | Where the web app looks for the analyser (default `http://127.0.0.1:8001`) |
| `RHYTHM_HEAD_PATH` | Trained classifier head (default `train/rhythm-head.joblib`, then the legacy `train/head.joblib`). Absent means zero-shot |
| `RHYTHM_FFMPEG` | The ffmpeg the analyser uses for formats libsndfile cannot read (default: `PATH`, then `C:\ffmpeg\bin`) |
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
| Claude writing a score | not yet measured with a real key; the route allows up to 4 minutes |
| Synthesizer playing a score | 1.4s for 60s of music, 3.9s for 240s (measured on a hand-written score) |
| Video render | ~2.1× realtime (60s song ≈ 30s) |
| Analyser cold start | ~75s, once per launch |

The 9–13s spread on identical work is thermal — two cores under sustained load.

---

## Evaluation

`services/rhythm/eval/` holds **39 openly licensed real recordings across 16 of
the 20 families**. Nobody has yet confirmed any of their labels by ear, and a
metadata audit marks 15 of them *suspect* (titles naming another genre, mixes,
instrument-only evidence, implausible licences — `eval/reports/label-audit.md`).
So every figure below is **agreement with uploaders' metadata, not accuracy**.

**History.** `eval/report.json` (September) records the first trained head — an
MLP fitted on generated audio — naming 20 of 27 real recordings and agreeing
with the metadata on none. Zero-shot CLAP named none.

**Current run** (`eval/reports/rhythm-eval-2026-11-18-provisional.md`): 23
recordings with unsuspected labels, in 21 independent groups (artist or
ensemble), covering 12 families. Seven classifiers × five feature sets, with a
**nested** leave-one-group-out estimate — model and features chosen without
ever seeing the held-out artist:

| On recordings never seen in training | Top-1 | Top-3 |
|---|---|---|
| Trained head (nested) | 0.04 (95% CI 0.00–0.13) | 0.26 |
| Random ranking of the 12 families | 0.08 | 0.25 |
| Most common families, no audio | 0.00 | 0.17 |
| Legacy MLP on generated audio | 0.00 | 0.17 |
| Zero-shot CLAP | 0.00 | 0.13 |

The trained head beats every baseline, so it is the one the analyser loads —
and it is at chance, so it **suggests** families with its skill stated beside
them, and never names one. `docs/engineering/02-rhythm-diagnosis.md` takes each
stage of the pipeline apart on the same recordings and says what would change
the result: a listening session (`python -m eval.verify_labels`), then at least
five independent recordings per family.

Tempo, meter and groove are measurements rather than guesses, and the studio
uses them, not a name, to drive generation. They are not verified either: no
recording has a hand-checked tempo, and on these 38 the octave-resolved tempo
falls inside the labelled family's typical range for 24.

---

## Honest limitations

Everything here is measured or verified, not suspected.

**Songs sound like a synthesizer playing an arrangement, because they are.**
Claude composes; a few hundred lines of oscillators, plucked strings, mallets
and noise drums play it. There are no vocals and no recorded instruments. The
rhythm placement is what Claude knows about each tradition, not a measurement.

**Claude has not been run against the real API on this machine.** There was no
key. Every part is tested with a fake client (request shape, refusals,
truncation, the WAV it writes, the video it renders); the first real song is
the first live test, and costs cents.

**Rhythm naming does not work on real music.** Zero-shot CLAP's scores are flat
at chance on every real recording; the first trained head (an MLP on generated
audio) is confident and agrees with no label; the second (trained on real
recordings) agrees with its labels on unseen recordings no more often than
chance. Tempo, meter and groove
fingerprint are still real measurements. The studio now shows *candidates* with
an honest state and reason rather than a name — see [Evaluation](#evaluation)
and `docs/engineering/02-rhythm-diagnosis.md`.

**No label has been verified by ear.** Every corpus label comes from an
uploader's metadata, and the audit marks 15 of 39 as suspect on the metadata
alone. Until someone listens (`python -m eval.verify_labels`), no figure here is
an accuracy, and no head is allowed to assert a name.

**The AI music video has never run against the real service.** It is built to
the provider's documentation and tested against a fake provider with real
ffmpeg. It needs a paid key, and its first real run should be a short song.

**Ownership is per device, not per person.** There are no accounts; a cleared
cookie or a restarted phone app is a new creator.

**One server, one runner.** Video jobs run inside the Next.js process with their
state in SQLite. It resumes after a restart, but it is not a distributed queue
and would need one before running on more than one machine.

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

**Models.** Live songs and Claude-designed videos use **Claude through the
Anthropic API**, a paid commercial service under Anthropic's terms, with an
API key. The rest are permissively licensed and run without an account:

| | |
|---|---|
| ACE-Step (the pre-made library only) | MIT (code and weights) |
| beat_this | MIT (code and weights) |
| CLAP `laion/larger_clap_music` | Apache-2.0 |
| `@resvg/resvg-js` (rasterizes Claude's scenes) | MPL-2.0 |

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

**Every song says it came from the library.** Read the line under the result:
it names the reason. *Claude is not configured* means `ANTHROPIC_API_KEY` is
missing from `apps/web/.env.local` (restart `pnpm dev` after adding it). An
authentication or credit error comes from Anthropic itself: check the key, and
the credit balance under Billing at platform.claude.com. *Claude declined this
request* is a refusal; rephrase the prompt.

**"No generator answered."** Neither Claude nor the library could answer. The
page (and the `pnpm dev` terminal) says why each layer refused. *Library:
nothing pre-made for …* lists the styles that are cached; those are the ones
that work without Claude, and `MIXZEN_DEMO_MODE=1` serves them first.

**The song has no vocals.** By design: Claude writes a score and the app's
synthesizer plays it, and nothing here can sing. Lyrics shape the melody.

**Pre-flight says MIXZEN_DEMO_MODE "holds what looks like an API key".** A key
was pasted onto the demo-mode line. Demo mode is then off, and the key is not
where the app looks for it. Put `MIXZEN_DEMO_MODE=1` and `LTX_API_KEY=…` on
separate lines in `apps/web/.env.local`, then restart `pnpm dev`.

**Uploads fail for the first minute.** The analyser is warming. `/readyz`
reports `warming` with seconds elapsed and expected; the UI shows it.

**`pnpm preflight` warns about the track cache.** Fewer than three cached tracks
means the fallback can rescue almost nothing if generation fails mid-demo. Run
`pnpm rehearse`.

**The mobile web client is blocked by CORS.** The API routes allow localhost and
private-network origins only. Native React Native is unaffected — its fetch
sends no origin.

**Video renders but the cuts feel loose.** The grid is projected from the tempo.
Check whether the measured tempo is an octave off.

**A new API route answers with an HTML 404.** The dev server was started before
the route existed. Stop `pnpm dev` and start it again.

**"AI video is not configured on this server".** `LTX_API_KEY` is not set where
the web server can read it. Put it in `apps/web/.env` or `.env.local` and
restart `pnpm dev`. The procedural video does not need it.

**An AI video job failed.** The job page shows the provider's own reason.
*Insufficient funds* and *content filtered* need action on your side;
rate-limit and server errors at submission were already retried. *Retry failed
segments* re-runs only the segments that failed, after confirming their cost.

**"ffprobe is not installed" (or ffmpeg).** Video assembly needs both `ffmpeg`
and `ffprobe` on `PATH` or in `C:\ffmpeg\bin`. `pnpm preflight` reports which
ffmpeg it found.

**A song made on the phone cannot be published after restarting the app.** The
phone's creator token lives in memory, so a restart is a new identity and the
old song belongs to the old one. Make the video and the listing in the same
session as the song.

---

## Further reading

- [`docs/engineering/`](docs/engineering/) — the November 2026 audit, rhythm
  diagnosis and engineering report (what was changed, measured and left open)
- [`docs/DEMO.md`](docs/DEMO.md) — what to run on the day, in order
- [`docs/VIVA.md`](docs/VIVA.md) — requirements map, running order, likely questions
- [`services/rhythm/eval/README.md`](services/rhythm/eval/README.md) — corpus methodology
- [`services/rhythm/train/README.md`](services/rhythm/train/README.md) — what a trained head would and would not be
- `/about` in the running app — the same story for a non-technical reader
