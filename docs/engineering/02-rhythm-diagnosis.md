# Rhythm-family recognition — diagnosis, changes and results

18 November 2026. Companion to [`01-baseline-audit.md`](01-baseline-audit.md) §4
and [`03-engineering-report.md`](03-engineering-report.md). Every figure here was
measured on this machine against the corpus in `services/rhythm/eval/manifest.csv`
(39 openly licensed real recordings), with the analyser at `rhythm@1.2.0` and
rhythm features at `rf@2.0.0`. The full machine-written report is
`services/rhythm/eval/reports/rhythm-eval-2026-11-18-provisional.md` (and `.json`).

> **No figure in this document is an accuracy.** No recording's family has
> been confirmed by listening. Every "agreement" below is agreement with an
> uploader's metadata, which the audit shows to be wrong for some rows.

---

## 1. Why there is still no accuracy figure

Quoting a recognition accuracy needs three things, and at the start of this
work none of them held:

1. **Known labels.** Labels came from archive.org subject tags. None had been
   checked by ear, and several contradict their own titles.
2. **Enough independent recordings.** A held-out recording needs relatives in
   training — other artists, other sessions — or a model has nothing to
   generalise from. The corpus had at most three recordings per family, often
   from one uploader.
3. **An honest protocol.** Earlier evaluations reported counts ("27 measured,
   20 named, 0 agreeing") without held-out model selection or uncertainty.

The work below fixes the protocol, builds the tooling for the labels, measures
every stage of the pipeline, and reports what a trained model achieves under
that protocol. It cannot conjure verified labels or missing recordings.

## 2. Stage by stage, on 39 real recordings

| Stage | Measured | Result |
|---|---|---|
| Decode | which decoder read each file | 37 by libsndfile; **2 only through the new ffmpeg fallback** (`highlife/BBraveSelfFulfillingProphecy10.mp3`, `mbalax/RicoTan…mp3`), both refused before it |
| Beat tracking | refusals, bar lines | 1 refused (`gamelan-kotekan/ggksl.mp3` — one beat in 30 s); 5 more found fewer than two downbeats, so their meter is the 4/4 default and says so (`meterBasis: default`), including two tracker failures at 13.3 and 35.8 bpm |
| Tempo | inside the labelled family's typical range | **18/38** raw, **24/38** after octave resolution. Octave errors are routine: gnawa 277 bpm, maqsum 227, teental 220 |
| Meter | meter and how it was decided | 31 × 4/4, 5 × 2/4, 2 × 3/4; 33 by pulse count, 5 by default. **No recording produced an additive or compound reading** — the refinements need consistent evidence across bars and none of these excerpts gave it. The one 7/8 family (rachenitsa) never reached the test, because no bar lines were found; the two gnawa recordings (nominally 6/8) read 3/4 and 4/4 |
| Feel | swing, ternary index | median swing ratio 0.54; ternary index above 0.5 on 2 of 38 |
| Zero-shot CLAP | state, top score, rank of the labelled family | *unknown* on **38/38**. The top softmax score is 0.051 on every recording against a uniform 0.050. The labelled family ranks first on 3 and in the top three on 8 (chance ≈ 1.9 and 5.7) — and all three firsts are `teental`, whose only evidence is the tag "tabla": CLAP recognises the **instrument**, not the cycle. Every `highlife` recording ranks its label last |
| Legacy head (MLP on ACE-Step audio) | rank of the labelled family, confidence | labelled family first on **0/38**, top three on 5/38 (chance ≈ 5.7), while its mean top score is 0.71 and **31/38 clear the old 0.45 naming floor** — confident and uninformative: a domain shift with no out-of-distribution check |
| Labels | metadata audit | 24 *unverified*, **15 *suspect***, 0 verified; 16 of 20 families present; no openly licensed material found for makossa, bikutsi, soukous or coupé-décalé. No two rows share audio (SHA-256) |

Examples of suspect rows, from `eval/reports/label-audit.md`: an mbalax row
titled *"Kasih itu sabar dan murah hati"* (Indonesian — the search term `sabar`
matched an Indonesian word, not the Senegalese drum); a gnawa row titled
*"Кючек"* (a Balkan dance); an afrobeat row titled *"Midday Reggae"*; three
teental rows and three maqsum rows whose only evidence is an instrument tag;
licence claims that are implausible on their face.

### Root causes, in order of weight

1. **There is no ground truth.** 15 of 39 labels are doubtful on metadata
   alone, and none has been confirmed.
2. **There are too few independent recordings.** After the audit, 23 usable
   recordings in 21 independent groups cover 12 families; seven of those
   families have exactly one group, which leave-one-group-out cannot predict
   by construction.
3. **The existing models key on timbre, not rhythm.** CLAP matches the
   instrument named in a description (tabla → teental); the first trained head
   learned ACE-Step's renditions of each family.
4. **Nothing modelled uncertainty.** Two states only, named or unnamed; raw
   classifier probabilities against a fixed floor; no out-of-distribution test.
5. **Measurement errors upstream** — octave errors, tracker failures on
   gamelan and free-tempo textures, and a meter that was a bare pulse count.
6. **Engineering defects** — no decode fallback for uploads, a cache that
   ignored the naming model, a start-up that needed the network, and the naming
   step implemented twice.

## 3. What was changed

**Measurement.** An ffmpeg decode fallback with typed refusals (non-audio,
under 4 s, over 600 s, non-finite); CLAP loaded from the local cache first;
additive (7/8, 9/8) and compound (6/8, 9/8, 12/8) meter refinement with false-
positive guards, and the basis of every meter reading carried to the UI.

**Features (`rhythm/rhythm_features.py`, `rf@2.0.0`, 335 values).** Built to
describe *where the onsets fall*, which is what distinguishes rhythm families:

| Block | Width | What it captures |
|---|---|---|
| beat pattern | 72 | onset strength across one beat, 24 steps, low/mid/high bands |
| bar pattern | 144 | the same across the bar, 48 steps — kick on 1 and 3, on 3 only, on every beat |
| bar spectrum | 36 | Fourier magnitudes of the bar pattern: invariant to where "beat one" was placed |
| periodicity | 41 | onset autocorrelation at lags measured in beats — tempo-invariant |
| inter-onset intervals | 10 | in beat units |
| subdivision | 4 | energy at on-beat, duple, triplet and sixteenth positions |
| asymmetry | 3 | unequal beat lengths — the signature of additive meters |
| density | 6 | onsets per beat and energy share, per band |
| tempo / meter | 15 | log and octave-folded tempo, confidence, meter, grid regularity |
| timbre | 4 | deliberately small, so an ablation can show how much instrumentation alone explains |

Unit tests pin the properties that matter: the same groove at two tempos gives
the same pattern; a one-drop and four-on-the-floor differ where they should;
off-beat hats read as off-beat; triplets read as ternary; silence and odd
sample rates do not crash.

**Naming.** One function, used by both the library and the service, answering
*named*, *uncertain* or *unknown* with up to three candidates, a sentence of
explanation and the model's identity. A family is named only by a head that is
allowed to name (trained on verified labels), when its score clears a floor
fitted on held-out data, its margin over the runner-up is large enough, it has
seen the family in at least two independent recordings, and the recording
passes an out-of-distribution check (standardised PCA space, 95th percentile of
leave-one-out nearest-neighbour distances × 1.25). A head trained on unverified
labels says so, and states its own held-out skill against chance beside its
suggestions. The legacy head still loads but can only suggest. The cache key
includes the naming model.

**Dataset and evaluation tooling.** Label status and provenance columns;
a metadata audit (evidence strength, clashes, mixes, licence plausibility,
Unicode-aware creator groups, manual groups, byte-identical duplicates); a
local listening tool; one-time feature extraction cached by analyser and
feature version; metrics with bootstrap intervals and risk–coverage; and
`train/train_real.py` (§4).

## 4. Training on real recordings — results

Run: `python -m train.train_real --labels unverified` (suspect rows excluded).
23 usable recordings, 21 independent groups, 12 families.

**Selection-biased comparison** (plain leave-one-group-out, seven classifiers ×
five feature sets): the best macro-F1 was **0.09** (gradient boosting on the
rhythm features); the best top-3 was 0.35. These numbers are optimistic by
construction — the best of 35 was picked after seeing all of them.

**Nested estimate** — model and features chosen inside each training fold,
never on the held-out group:

| | Top-1 agreement | Macro-F1 | Top-3 agreement |
|---|---|---|---|
| Trained head (nested) | **0.04** (95 % CI 0.00–0.13) | 0.03 (0.00–0.09) | **0.26** |
| Uniform random ranking of the 12 families | 0.08 | — | 0.25 |
| Class frequency, no audio (same split) | 0.00 | 0.00 | 0.17 |
| Legacy head (MLP on generated audio) | 0.00 | 0.00 | 0.17 |
| Zero-shot CLAP | 0.00 | 0.00 | 0.13 |

The only family with any agreement was highlife (precision 0.50, recall 0.25).
The out-of-distribution check refused none of the 23 held-out recordings. No
score floor reached the 80 % selective-agreement target, so the naming floor is
set above 1.0 — the head never names.

**Reading.** The trained head beats every baseline on top-3, which is the
deployment rule, so it is the live head — but its top-3 is **indistinguishable
from a random ranking** and its top-1 is below one. On this data, no model in
this study recognises a rhythm family from audio. That is the finding, and it
is why the studio shows these families as *suggestions* with their skill
stated, and never as a name.

The selection-biased table hints that the rhythm features carry more than CLAP
(the best plain-LOGO macro-F1 came from rhythm features alone, and the nested
procedure chose a rhythm-based configuration for 13 of the 23 held-out
recordings). With 23
recordings and labels nobody has checked, that is a hint, not a result.

## 5. What would move the numbers

1. **A listening session.** `python -m eval.verify_labels` plays each excerpt
   and records verified / rejected / other family with name and date. Then
   `python -m train.train_real` (default `--labels verified`) evaluates against
   ground truth for the first time.
2. **More independent recordings** — at least five artists or ensembles per
   family before a supervised model can be expected to generalise, starting
   with the four empty families. Openly licensed West and Central African dance
   music is scarce on archive.org; licensed field-recording collections and
   direct permission from musicians are the realistic sources.
3. **Beat tracking that survives non-Western textures** (gamelan, free-tempo
   introductions), since every rhythm feature is measured against the beat
   grid.
4. **Calibration** once there is enough held-out data to fit it; until then the
   scores are labelled uncalibrated.

The sensitivity run that adds the 15 suspect rows
(`--labels unverified --include-suspect --no-deploy`) was not run for this
report; it cannot turn unverified labels into evidence either way.
