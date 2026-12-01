# Training the rhythm classifier head

The head is the model that puts a NAME on a measured groove. Everything else in
this service — tempo, meter, swing, the groove fingerprint — is measurement and
needs no training. Naming is the one part that does.

`rhythm/classify.py` owns what the head is: a small MLP over
`[CLAP embedding ⊕ hand-crafted rhythm features]`, 716 features wide — 512 of
CLAP, then tempo, meter, swing, syncopation and the 192-bin groove fingerprint.
`rhythm/analyze.py` uses one when it is given one and falls back to zero-shot
CLAP when it is not. `rhythm/service/warmup.py` loads one off disk at startup,
so the running service picks it up on a restart and nothing else has to change.

**Read [What the head actually is](#what-the-head-actually-is) before quoting a
number from any of this.** A head trained the way this file describes has
learned what ACE-Step's rendition of a rhythm sounds like, which is not the same
thing as what the rhythm sounds like.

## Current path (November 2026): train on real recordings — `train_real.py`

Everything from [the Colab notebook](#the-easiest-path-the-colab-notebook)
onwards describes the first-generation head: an MLP fitted on ACE-Step output
and saved as `train/head.joblib`. It is kept, and still loads, but it is no
longer the recommended path. Its measured behaviour on real music — high scores,
no agreement — is in `docs/engineering/02-rhythm-diagnosis.md`.

The second-generation head is fitted on **real, openly licensed recordings**
from `eval/manifest.csv`, on rhythm-structure features (`rhythm/rhythm_features.py`,
version `rf@2.0.0`: onset patterns per beat and per bar in three frequency
bands, a downbeat-invariant bar spectrum, periodicity measured in beats,
inter-onset intervals, subdivision and beat-length asymmetry) as well as CLAP.

```
cd services/rhythm
uv run python -m eval.audit_labels          # metadata audit → label status, groups
uv run python -m eval.verify_labels         # listen and mark rows verified/rejected (local web page)
uv run python -m eval.extract               # measure every recording once; cached by analyser+feature version
uv run python -m train.train_real           # default --labels verified
uv run python -m train.train_real --labels unverified          # what was run on 2026-11-18
uv run python -m train.train_real --labels unverified --include-suspect --no-deploy
```

What `train_real.py` does, and why:

- **Groups, not files, are the unit of evaluation.** Recordings by one artist or
  ensemble share a group; leave-one-group-out means a held-out recording never
  has a sibling in training.
- **Seven CPU classifiers × five feature sets are compared** (logistic
  regression, linear and RBF SVM, random forest, gradient boosting, nearest
  centroid, 3-NN; rhythm, CLAP, both, the original groove features, rhythm plus
  groove). That table is selection-biased, and says so.
- **The honest figure is nested.** In each outer fold the model *and* its
  features are chosen by an inner group split that never sees the held-out
  recording, and the out-of-distribution threshold is refitted per fold.
- **The head is only deployed if it beats the existing baselines** (zero-shot
  CLAP and the legacy head) on nested top-3 agreement; otherwise it is written
  as `train/rhythm-head.provisional.joblib` and the service never loads it.
- **A head trained on unverified labels may not assert a name.** It is saved
  with `assertNames: false`, and the analyser then offers its families as
  *candidates* and reports the state `uncertain` or `unknown`, never `named`.
- Every run writes `eval/reports/rhythm-eval-<date>[-provisional].{md,json}`.

## The easiest path: the Colab notebook

`train_on_colab.ipynb` does everything below on a free Colab or Kaggle GPU, and
that is the recommended way to train the head. It exists because the GPU quota
that generates training audio is spent on the demo laptop but free on Colab.

Two commands and an upload:

1. `python -m train.pack_for_colab` (from `services/rhythm`) writes
   `mixzen-train.zip` — the code the notebook needs, ~140 KB.
2. Open `train_on_colab.ipynb` in Colab, set the runtime to GPU, and upload that
   zip when its first cell asks.
3. Run the cells. It generates the training set (or takes your own audio),
   extracts features with this repo's own code, trains the head, checks it will
   load in the service, and downloads `head.joblib`.

Drop the downloaded `head.joblib` at `services/rhythm/train/head.joblib` and
restart the analyser. The rest of this file is the same pipeline run by hand on
the command line, for when you want to do it locally or understand each step.

## Why the training set is generated

`eval/report.json` is the first evaluation on real music. Zero-shot CLAP named
**nothing**: 27 of 29 clips measured, `clipsNamed: 0`, not one of them clearing
the confidence floor — three times chance, which is 0.15 at today's twenty
families. Naming is the part of this analyser that does not work on real music,
and a trained head is the intended fix.

`train_head.py` sets `DEFAULT_MIN_PER_CLASS = 8` and refuses to train a class
with fewer. `eval/manifest.csv` holds 29 clips across 14 of the 20 families, at
most three of any one, and none at all for six of them — see `eval/README.md`
for why West and Central African dance music is almost entirely unlicensed on
archive.org. Nothing about that corpus reaches eight per class, so the training
audio is generated instead.

Generated and held-out audio therefore cannot overlap, which closes one gap
`eval/README.md` names: the corpus is real recordings and the training set is
synthesis, so no clip can be in both.

## 1. Build a training set

### Generated audio

```
pnpm --filter web generate-training-set                  # eight per family
pnpm --filter web generate-training-set amapiano gnawa   # only these two
pnpm --filter web generate-training-set --per-family 12  # more of each
```

Writes `train/corpus/<slug>/<n>.mp3` — the layout `build_dataset.py` reads,
where the directory name IS the label. Thirty seconds per clip, matching
`rhythm/excerpt.py`'s `EXCERPT_SEC`, so each training example is measured whole
and under the conditions inference will use.

Three things worth knowing before starting it:

- **It wants `HF_TOKEN` in `apps/web/.env`.** Without one the anonymous ZeroGPU
  allowance stops answering after a handful of calls, and it stops silently —
  HTTP 200 with a null payload. The script warns at startup when the variable is
  unset, and the pnpm script loads `.env` with `--env-file-if-exists`. Forget
  that flag and the token silently does not apply.
- **It will not finish in one run, and that is the design.** Every clip is
  written as it arrives, an existing file is never regenerated, and the script
  stops itself after three failures in a row. Run it again and it continues.
- **It fills one family at a time, on purpose.** `train_head.py` refuses a class
  with fewer than eight examples, so an interrupted run is worth a great deal as
  seven complete families and nothing at all as twenty families with three each.

Captions vary within a family. The tempo walks across the family's own
`typicalTempoRange`, and the clauses of its description rotate, with one
alternately dropped, so a different trait leads each time. Every word comes from
that family's taxonomy entry: nothing is invented, because a caption naming an
instrument a tradition does not use would teach the head that the instrument
belongs to the rhythm, which is worse than a smaller set. The seed is left to
the Space, so two examples that do share a caption are still two different
recordings.

### Real audio you hold

Anything decodable in the same layout — `train/corpus/<slug>/*.wav` and the
other suffixes in `build_dataset.AUDIO_SUFFIXES` — is picked up the same way.
Real recordings are what this classifier has to name, so mixing real audio into
the training set is the single highest-value improvement available here. What
stops it is licensing rather than the pipeline; `eval/README.md` sets out the
sourcing rules, and anything used here must stay out of the evaluation corpus.

## 2. Precompute the features

From `services/rhythm`:

```
uv run python -c "from pathlib import Path; from train.build_dataset import build_dataset; print(build_dataset(Path('train/corpus'), Path('train/dataset.npz')))"
```

This is the expensive step: it decodes every clip, tracks its beats and embeds
it with CLAP. It is also the reason training itself is cheap — the embeddings
are computed once and reused for every later fit and every ablation.

`build_dataset` has no per-clip error handling, so one clip the beat tracker
cannot read ends the whole build. If that happens, delete the clip it names and
run it again; the generator will replace it on the next run.

## 3. Fit the head

```
uv run python -c "import json; from pathlib import Path; from train.train_head import train_head; print(json.dumps(train_head(Path('train/dataset.npz'), Path('train/head.joblib')), indent=2))"
```

It prints cross-validated macro-F1, per-class F1 and the class counts, and
writes the model to `train/head.joblib`. It raises rather than training if any
class has fewer than eight examples, and names the classes that are short.

`train/evaluate.py` fits the same data three ways — concatenated, CLAP only,
rhythm features only — and writes a markdown and JSON report. That is what
measures the claim that the hand-crafted features carry signal CLAP does not,
rather than assuming it.

## 4. Give it to the service

The analyser loads `train/rhythm-head.joblib` (a second-generation head, written
by `train_real.py`) at warm-up, and falls back to the legacy
`train/head.joblib` when that file is absent. `RHYTHM_HEAD_PATH` overrides the
path; the default is absolute and resolved from the source file, not the
working directory. Restart the service and it picks the head up.

A legacy head is wrapped so that it can only *suggest candidates*: its raw MLP
probabilities are uncalibrated and measurably overconfident on real music, so
it never asserts a name. A second-generation head carries its own thresholds,
its out-of-distribution reference and the feature version it was fitted on; a
head fitted on a different feature version is refused.

`GET /readyz` reports which naming path is live in `detail`, for example:

```
"Naming rhythms with the trained head at …\train\rhythm-head.joblib (…); it suggests candidates only, because it was trained on labels nobody has verified."
"Naming rhythms with the legacy trained head at …\train\head.joblib: generated-audio MLP, uncalibrated, so it suggests candidates and never asserts a name."
"Naming rhythms zero-shot; no usable trained head at …\train\rhythm-head.joblib."
```

The analysis cache key includes the naming path, so swapping the head never
serves labels cached under the previous model.

That line exists because the fallback is silent by design. A head that will not
load leaves a service that starts, answers and names rhythms — just not with the
model somebody trained. Four things are refused, each logged with the reason and
each leaving the service running zero-shot: no file, a file joblib cannot
unpickle, a file holding something that cannot predict (dumping the dict
`train_from_arrays` returns instead of the model inside it is one keystroke
away), and a head fitted on a different number of features than the analyser
builds — which is what an ablation head from `evaluate.py` is.

When a head does answer, the profile carries `labelSource: "classifier"` instead
of `"zero_shot"`. That field is on the wire and in the schema; no component in
the web app reads it yet, so today it is how you check by hand which path named
a given recording. Below `DEFAULT_MIN_CONFIDENCE` the head declines and naming
falls back to zero-shot for that recording alone.

## What the head actually is

**A head trained on ACE-Step output has learned ACE-Step's rendition of a
rhythm. That is not the same thing as the rhythm.**

Every example in a class comes from one generator, prompted with variations on
one sentence from our own taxonomy. What the head can learn from that is the
generator's habits — its drum samples, its mixing, its idea of what the word
"gnawa" means. It can score well on held-out generated audio while having
learned nothing whatsoever about the tradition, because on generated audio the
generator's habits and the label are the same signal.

So:

- **The macro-F1 `train_head.py` prints is measured on generated audio.** It is
  a check that the training loop works. It is not an accuracy figure for real
  music and must not be quoted as one, and it is not the ≥ 0.70 acceptance gate
  in `eval/README.md`.
- **Nobody has listened to the training set.** A clip captioned `gnawa` that
  came back as generic percussion is still filed under `gnawa`, and there is no
  filter for that. Listen to a few from each family before trusting anything
  fitted on them.
- **The training set is instrumental.** Generating with empty lyrics keeps a
  voice out of every example, but real recordings have singers on them, and that
  is a difference between training and inference that nothing here measures.
- **Generation settings are the demo's, not the best available.**
  `zerogpu.ts` runs ACE-Step at 27 denoising steps rather than upstream's 60,
  which is what keeps a live generation inside the orchestrator's budget.

The honest thing this pipeline demonstrates is that it trains and runs end to
end: audio in, features precomputed, a head fitted, cross-validated, loaded by a
running service and answering requests with `labelSource: "classifier"`. That is
a real result. A credible accuracy on real music is not one it can produce.

## Measuring whether it helped

The evaluation corpus is the only honest check, and `eval/report.json` is the
before figure — 27 clips measured, 0 named, both accuracies `null`.

Producing the after figure needs one change that is not made yet:
`eval/run_holdout.py` calls `analyze(bytes, taxonomy)` and passes no classifier,
so as it stands it re-measures zero-shot no matter what is in `train/`. The
argument exists on `analyze()` already; it has to be threaded through
`run_holdout` before the two reports are comparable.

When that after figure exists, read it against `eval/README.md`. `clipsNamed`
rising from zero is the finding this phase is chasing and is worth reporting on
its own. `labelAgreementWithSourceTags` is not accuracy: it measures agreement
with subject tags an uploader typed and nobody has verified. The path to a real
accuracy number runs through hand-verifying `trueBpm` and `trueMeter` one row at
a time, and there is no shorter one.

## What is not committed

`train/corpus/`, `train/*.npz` and `train/*.joblib` are gitignored. The audio is
tens of megabytes that the generator rebuilds from the taxonomy in one command,
the dataset is derived from the audio, and the head is derived from the dataset.
The reproducible artefacts are the script and this file.
