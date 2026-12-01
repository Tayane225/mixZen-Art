# Engineering report — accuracy, AI music video and marketplace integration

18 November 2026. Starting point: commit `301e3bd` plus the uncommitted work
already in the tree (genre presets, `StylePicker`, track-length selector), all
of which was preserved. Baseline: [`01-baseline-audit.md`](01-baseline-audit.md).
Rhythm detail: [`02-rhythm-diagnosis.md`](02-rhythm-diagnosis.md).

Nothing in this report has been committed; every change is in the working tree
for review.

---

## 1. Summary — what is finished, and what is not

| Area | State | Evidence |
|---|---|---|
| Baseline audit, root causes | **Done** | `01-baseline-audit.md` |
| Rhythm measurement fixes (decode fallback, meter refinement, offline start-up, cache key) | **Done** | unit tests; 2 corpus files now decode that did not |
| Rhythm-structure features, classifier comparison, nested evaluation, open-set naming | **Done as engineering** | `train/train_real.py`, `eval/reports/` |
| Rhythm-family *accuracy* on real music | **Not achieved, and not measurable yet** | no label verified by ear; see §4 |
| LTX audio-to-video integration | **Implemented to the credential boundary; never run against the real service** | fake-provider end-to-end test with real ffmpeg; one unauthenticated `401` probe |
| Long-song segmentation, async jobs, assembly onto the original song | **Done** | `runner.test.ts` (real ffmpeg) and a live procedural job in the browser |
| Cost estimate, confirmation, idempotency, retries, cancel | **Done** | route and runner tests |
| *Create Music Video* and *Publish to Marketplace* after generation (web) | **Done, verified in the browser** | §6 |
| Same on mobile | **Implemented; typechecks; never run on a device** | `apps/mobile/src/` |
| Ownership, validation, rate limits, signed media | **Done** (device-scoped identity, not accounts) | `routes.test.ts`, `identity.test.ts` |
| Checkout | **Not built, by design** | listing pages say so |

---

## 2. Problems found and their root causes

Full detail in `01-baseline-audit.md`; the ones that drove the work:

1. **Rhythm names were wrong or absent on real music** — zero-shot CLAP named
   nothing; the trained MLP named 20 of 27 recordings and agreed with none.
   Root causes: unverified and partly wrong labels; models that key on timbre
   (CLAP) or on the generator's habits (MLP trained on ACE-Step output); raw
   `predict_proba` against a fixed floor, with no out-of-distribution check;
   no "uncertain" state. Upstream: a decoder with no fallback, a meter that was
   a bare pulse count, a profile cache that ignored which model named it.
2. **Music video could not be made from a freshly generated song.** Live
   tracks' audio is a remote URL; `/api/video` only renders files served from
   `public/`, so it answered `400`. There was no AI video, no job model, no
   progress, and no cost handling.
3. **The marketplace trusted the browser.** No ownership, no rights
   confirmation, no idempotency (publishing twice made two listings), no
   description, no video.
4. **Tooling hid failures.** `pnpm test` skipped the web suite; `pnpm lint` was
   a no-op; Python lint was not wired to anything; the README's test count and
   classifier status were stale.

---

## 3. What changed, by area

### 3.1 Tooling

- `apps/web/package.json`: `test` script added (`vitest run`), so `pnpm test`
  now runs core **and** web; `test:unit` kept.
- Root `package.json`: `lint` now also runs `ruff` over `services/` (the
  generated notebook excluded); `test:python` added.
- `scripts/preflight.mjs`: reports whether AI video is available (never prints
  the key) and reads `MIXZEN_DB` like the app does.

### 3.2 Rhythm analysis (`services/rhythm`)

- **Decoding** (`rhythm/decode.py`, new `rhythm/errors.py`): an ffmpeg fallback
  for anything libsndfile cannot read from memory; typed refusals for
  non-audio, too short (< 4 s), too long (> 600 s) and non-finite samples, each
  with a sentence the service passes to the user.
- **Start-up** (`rhythm/embed.py`): CLAP loads from the local cache first and
  only touches the network if the files are missing — no more minutes of
  retry back-off when offline.
- **Meter** (`rhythm/meter.py`): `refine_meter` recognises additive 7/8 and 9/8
  (one beat 1.3–1.75× the others, in the same position in ≥ 70 % of ≥ 4 bars)
  and compound 6/8, 9/8 and 12/8 (≥ 60 % of in-beat energy on triplet
  positions), and otherwise leaves the pulse count alone. How the meter was
  decided (`meterBasis`) travels on the wire and is shown in the UI.
- **Features** (new `rhythm/rhythm_features.py`, `rf@2.0.0`, 335 values):
  onset patterns per beat and per bar in three bands, a downbeat-invariant bar
  spectrum, periodicity measured in beats, inter-onset intervals, subdivision,
  beat-length asymmetry, density, tempo/meter and a deliberately small timbre
  block.
- **Naming** (new `rhythm/naming.py`, `rhythm/head.py`, `rhythm/estimators.py`):
  one naming function shared by `analyze()` and the service. Three states —
  *named*, *uncertain*, *unknown* — with up to three ranked candidates, an
  explanation and the model's name. A head names a family only if it is
  allowed to (verified training labels), its score clears a floor fitted on
  held-out data, its margin over the runner-up is large enough, it has seen
  the family in at least two independent recordings, and the recording
  passes an out-of-distribution check. The legacy MLP head still loads but can
  only suggest candidates. Zero-shot CLAP reports *unknown* when its scores are
  indistinguishable from chance.
- **Cache** (`rhythm/profile_cache.py`): the key includes the naming model, so
  swapping heads never serves stale names. Analyser version `rhythm@1.2.0`.
- **Contract**: `NamingDetail` added to the Pydantic model, the Zod schema and
  the committed JSON Schema (`packages/core`); the web `RhythmNaming` component
  shows state, candidates and explanation, and labels scores as uncalibrated.

### 3.3 Dataset, evaluation and training

- Manifest gains label status (`unverified` / `suspect` / `verified` /
  `rejected`), notes, verifier and date, secondary family, independent group,
  collection, creator and origin (`real` only — generated audio never enters
  it). New `eval/corpus.py` reads old manifests and merges re-fetches without
  undoing a listening verdict.
- `eval/audit_labels.py`: a metadata audit — evidence strength, titles naming
  another family or genre, mixes, licence plausibility, Unicode-aware creator
  groups, manually set groups, and byte-identical duplicates (SHA-256). It can
  mark a row *suspect*; it can never mark one *verified*.
- `eval/fetch_corpus.py`: fixed a bug where a partial re-fetch overwrote the
  manifest with only the families just fetched; title search; a licence guard
  that rejects implausible public-domain claims (pre-2000 releases, broadcast
  rips, remasters, website-named uploads).
- `eval/verify_labels.py`: a local listening page (`127.0.0.1:8765`) to mark
  each row verified, rejected or a different family, with name and date.
- `eval/extract.py`: measures every recording once; cached by analyser and
  feature version, so a stale feature can never be reused.
- `eval/metrics.py`: accuracy, balanced accuracy, macro-F1, per-class P/R/F1,
  confusion, top-3, bootstrap confidence intervals, risk–coverage, per source.
- `train/train_real.py`: seven CPU classifiers × five feature sets under
  leave-one-group-out; a **nested** estimate in which model, features and the
  OOD threshold are chosen without seeing the held-out group; chance levels
  stated beside every result; deployment only if the nested estimate beats
  every baseline — zero-shot CLAP, the legacy head, and a class-frequency
  baseline that uses no audio at all. The deployed head's model card carries
  its held-out skill, which the analyser states beside its suggestions.
- `eval/run_holdout.py` now refuses to score a head that was trained on this
  corpus (it would be grading the head on its own training data); the nested
  figures are that head's held-out results.

### 3.4 Music video (`apps/web/lib/video`)

- `ltx/config.ts` — every limit and price from the provider's documentation
  (read 2026-11-18, URLs in the file); `ltx/pricing.ts`; `ltx/segments.ts`
  (cuts on the latest 8/4/2/1-bar boundary, never a tail under 2 s, even split
  with a stated basis when there is no tempo); `ltx/prompt.ts` (styles, one
  brief per song, per-segment position and loudness, no on-screen text, no
  invented culture when the style was not confidently identified);
  `ltx/client.ts` (submit/status/download, typed errors with a `retryable`
  flag, `Retry-After`, no credentials sent to the download host, HTTPS-only and
  size-capped downloads).
- `jobs/store.ts`, `jobs/runner.ts`, `jobs/create.ts`, `jobs/view.ts` —
  persistent jobs and segments in SQLite; a resumable runner; chained (last
  frame → next first frame) or independent segments; submission retried only
  for retryable errors and **never after the provider accepted it**; polling;
  download; cancellation at safe points; retry of failed segments only, with a
  fresh cost confirmation; cleanup of intermediate files.
- `assemble.ts` — exact per-segment frame counts (cumulative rounding), concat,
  the **original song muxed as the soundtrack**, fast-start, then ffprobe
  validation of codecs and duration before *completed*.
- `render.ts` — accepts an input file and output path, so the procedural video
  runs as the same kind of job.

### 3.5 Web backend

- `lib/db.ts` — one SQLite file with numbered migrations (v1 listings; v2 songs,
  video jobs, segments, listing ownership/description/video/rights, unique
  listing per song). Migrates an existing `market.db` in place; tested on a copy
  of the old schema.
- `lib/identity.ts` — HMAC-signed creator tokens (httpOnly, SameSite=Lax cookie
  on the web; `x-mixzen-creator` header for the app).
- `lib/media.ts` — signed, expiring (6 h) media links with HTTP range support.
- `lib/ratelimit.ts`, `lib/http.ts` — per-client limits (§7); one CORS policy
  for every route.
- `lib/songs/` — every generated song is stored (audio copied, or referenced
  when it is already a file this app serves) and owned.
- Routes: `POST /api/session`; `GET /api/songs/:id`; `GET /api/songs/:id/audio`;
  `GET|POST /api/songs/:id/videos`; `POST /api/songs/:id/videos/estimate`;
  `GET /api/video-jobs/:id`; `POST …/cancel`; `POST …/retry`;
  `GET …/video`. `POST /api/market` now publishes from a stored, owned song with
  rights confirmation, idempotently. Another creator's song, job or video is a
  `404`.

### 3.6 Interfaces

- Web: under every generated track, *Create Music Video* (kind, style, prompt,
  model, resolution, continuity → live estimate → confirmation step → progress,
  cancel → player, provenance label, download, *Make another version*, or
  retry of failed segments) and *Publish to Marketplace* (title, seller,
  description, price, attach video, rights checkbox required). Listing pages
  show the description and the attached video with its provenance. The
  previous `PublishTrack` form was replaced by `PublishToMarketplace` — it
  posted a body the publish route now refuses (no song, no rights
  confirmation) — and `TrackResult` uses `CreateMusicVideo` where it used
  `MakeVideo`; `MakeVideo` and `/api/video` remain in use on listing pages.
- Mobile: `src/session.ts` (creator token), `src/studio.ts` (the same routes,
  runtime-checked), `src/components/NextSteps.tsx` (estimate, confirmation,
  progress, cancel, play/share/download, publish with rights).

---

## 4. Rhythm recognition — before and after

| | Baseline | Now |
|---|---|---|
| Corpus | 29 recordings, 14 families, labels unexamined | 39 recordings, 16 families; audited: 24 unverified, 15 suspect, 0 verified |
| Measured by the analyser | 27 of 29 | 38 of 39 (two more decode through the ffmpeg fallback) |
| Zero-shot CLAP | named 0 | *unknown* on all 38 — its scores sit at chance |
| Trained head | MLP on generated audio: named 20 of 27, agreed with 0 | trained on 23 real recordings (21 groups, 12 families): nested top-1 agreement 0.04, top-3 0.26, against chance 0.08 / 0.25; candidates only, with that skill stated beside them |
| What the user sees | a name, or nothing | *named* / *uncertain* / *unknown*, up to three candidates, the reason, the model |

The honest bottom line: the pipeline is now measured stage by stage, protected
against confident wrong answers, and ready to learn from verified data — but no
model in this study recognises rhythm families in real recordings, and while
the labels are unverified no accuracy can be stated. The full analysis, the
classifier comparison and what would change the result are in
`02-rhythm-diagnosis.md`.

---

## 5. Tests

| Suite | Before | After |
|---|---|---|
| `packages/core` (vitest) | 148 | 148 |
| `apps/web` (vitest) | 220 (not run by `pnpm test`) | **328**, run by `pnpm test` |
| Python (`pytest`) | 297 | **457** |
| `pnpm check-types` (core, web, mobile) | 3/3 | 3/3 |
| `ruff` over `services/` | 1 finding outside the notebook | clean |
| `mypy --strict` (`services/rhythm`) | 31 files clean | 45 files clean |
| `pnpm --filter web build` | succeeds, 1 whole-project tracing warning | succeeds, 18 API routes, no Turbopack warnings |

No existing test was deleted. Five existing assertions in
`services/rhythm/tests/test_service.py` changed because the contract they pin
changed on purpose: the beats event now carries `meterBasis`; decode failures
are typed exceptions rather than messages matched by their wording (two
tests); the default head path may now be `rhythm-head.joblib`; and the
head-loading helper stubs the new loader. The uncommitted test edits that were
already in the tree are byte-for-byte as they were.

New coverage includes: every one of the 20 families can be named when the
evidence is strong and is only suggested when it is weak; chance-level scores
are *unknown*; out-of-distribution recordings are *unknown*; ties are
*uncertain*; corrupted, truncated, non-audio, silent, too-short, too-long,
non-finite, stereo and unusual-sample-rate input; ffmpeg decode fallback;
additive and compound meters and their false-positive guards; rhythm-feature
invariances (same groove at two tempos, downbeat rotation); segment planning;
pricing; prompt rules; the LTX client's error mapping and `Retry-After`; the
runner end to end with real ffmpeg (exact length, original soundtrack, chained
first frames, retry of failed segments only, rate-limit retry, cancel); a scan
proving no client bundle imports the LTX module or names its key; ownership
`404`s; `409` without or below the confirmed cost; idempotent job creation and
publishing; rights required; unfinished videos refused as attachments; the
database migration of an old `market.db`.

---

## 6. Verified by running the application

On this machine (preview of `pnpm dev`, demo mode):

- A generated song was stored; its signed audio link answered `206` with the
  right `Content-Range`, and a tampered signature answered `403`.
- *Create Music Video* estimated an AI video at **$5.49** — 4 segments of up to
  17 s, 61 s billed at $0.09/s, cut on bar and phrase lines — and showed
  *"AI video is not configured on this server: LTX_API_KEY is not set"* with
  the AI option disabled.
- A procedural job ran through the real runner and renderer to *completed*: a
  59.91 s H.264/AAC video labelled *Procedural video (ffmpeg, no AI model)*,
  playable in the page, with a working download link.
- Publishing with the video and the rights box produced a listing whose page
  shows the description and the video captioned as procedural; publishing
  again returned the same listing (`alreadyPublished`). No response carried
  the creator id.

And on the analyser side, outside the test suite:

- The deployed head loads the way the service loads it; `/readyz` would read
  *"Naming rhythms with the trained head at …\train\rhythm-head.joblib
  (rhythm-head v2 009ac29c6cb4 (rf@2.0.0; rhythm)); it suggests candidates
  only, because it was trained on labels nobody has verified."* A real
  recording analysed with it came back *uncertain*, with three candidates and
  the reason, including *"its three suggestions held the (unverified) label 26%
  of the time, against 25% for a random guess among its 12 families"*. Its
  gradient-boosting scores are extreme (1.00 / 0.00) — uncalibrated, and the
  page labels them so.
- Analysis time over the 38 corpus recordings, models warm and other jobs
  running: median 18.2 s, 90th percentile 38 s — in line with the 18–23 s
  documented before the rhythm-structure stage was added.
- `python -m eval.audit_labels --offline` re-run with the duplicate check: the
  manifest came back byte-identical (no duplicate audio).

The browser run left real records in the local database (`apps/web/data/market.db`,
now at schema version 2 — the 13 earlier listings were preserved): two songs,
one video job and one listing titled **"Verification Run"**
(`c3bae40b-cc22-439a-99ce-ce55c70ee036`). They are test data and can be
deleted.

## 7. Security notes

- `LTX_API_KEY` is read only in `lib/video/ltx/config.ts`. A test scans every
  web client component for value imports of that module (and of the database,
  identity, media and job modules) and for the variable names, and scans every
  mobile source file for the names and the provider's host. The key never
  appears in a response, a log line or a URL; job views omit creator ids and
  file paths.
- Media are served only through HMAC-signed, expiring links; stored-file paths
  are resolved against fixed roots and refused if they escape them.
- Video downloads from the provider are HTTPS-only, size-capped and sent
  without credentials.
- Rate limits per creator (or per address without one), in memory: song
  generation 10/min; starting or retrying a video job 4/min together;
  publishing 10/min; estimates 120/min; new sessions 20/min. Bodies are validated
  (lengths, enums, ids, idempotency-key format, prices). Cancelling and the
  read-only routes are not limited.
- Identity is a signed random id per device. It separates visitors; it does
  not authenticate people, and there is no account recovery.

## 8. Remaining limitations

1. **No rhythm label has been verified by ear**, so no figure in this work is
   an accuracy, and the deployed head may not assert names. The listening tool
   exists; the session has not happened.
2. **The corpus is far too small for supervised learning to generalise** —
   most families have one or two independent sources, and four have none.
3. **The AI video has never run against LTX.** Expect to adjust details on the
   first real job; run a short song first and watch the job page.
4. **Mobile has never run on a device.**
5. **The job runner is in-process** — fine for one machine, not for several.
6. **Identity is per device**, not per person.
7. **No checkout.**

## 9. How to run everything

```bash
pnpm install && uv sync --all-packages
pnpm analyser            # rhythm service, ~75 s warm-up
pnpm dev                 # studio on http://localhost:3000
pnpm preflight           # can I demo right now?

pnpm test                # core + web (vitest)
pnpm test:python         # pytest (~10 min)
pnpm check-types
pnpm lint

cd services/rhythm
uv run python -m eval.audit_labels
uv run python -m eval.verify_labels      # the listening session
uv run python -m eval.extract
uv run python -m train.train_real --labels unverified
```

To enable the AI video: set `LTX_API_KEY` (and optionally the other `LTX_*`
variables in `apps/web/.env.example`) in `apps/web/.env.local`, restart
`pnpm dev`, and confirm with `pnpm preflight`.
