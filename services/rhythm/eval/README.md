# Held-out real-audio evaluation set

The target is roughly **20 clips per taxonomy family**, 30–60 seconds each,
never used for training, measuring the three acceptance gates that matter:

| Gate | Threshold |
|---|---|
| Tempo within 2 BPM after octave resolution | ≥ 85% |
| Meter exact match | ≥ 80% |
| Classifier macro-F1 | ≥ 0.70 |

`manifest.csv` is not that set. It is a smaller corpus of real recordings
assembled by `fetch_corpus.py` — as committed, **41 clips across 16 of the 20
families, none of them with verified ground truth**. The
[Methodology](#methodology) section says which of those three gates it can be
read against. The answer is none of them, and nothing has been filled in to
make it look otherwise.

## Taxonomy

`run_holdout.py` reads `audio_root / "taxonomy.json"` for the zero-shot text
prompts. That file is generated from the twenty seed families in
`packages/core/src/taxonomy.ts` by `pnpm --filter @repo/core run schema:emit`,
which writes it to `packages/core/schema/taxonomy.json`. Copy or symlink that
file into the audio corpus directory as `taxonomy.json` before running the
holdout evaluation.

## Fetching the corpus

```
python -m eval.fetch_corpus              # every family, up to three clips each
python -m eval.fetch_corpus --dry-run    # search and filter licences, download nothing
python -m eval.fetch_corpus --families samba cumbia --per-family 5
```

`run_holdout.py` then runs with `audio_root=services/rhythm/eval/corpus`, so put
the emitted taxonomy there first:

```
cp packages/core/schema/taxonomy.json services/rhythm/eval/corpus/taxonomy.json
```

Audio lands in `eval/corpus/<slug>/` and is **not committed**; that directory
is in `.gitignore`. `fetch_corpus.py` plus `manifest.csv` is the reproducible
artefact instead. Every row carries the item's archive.org page, its licence
URL and the SHA-256 of the exact file fetched, so a re-fetch on another machine
can be checked byte for byte against this one. Redistributing the audio itself
would need a permission we do not hold for every licence on the accept list,
and re-fetching costs one command.

## Sourcing rules

Every clip must be **openly licensed and recorded in `manifest.csv`** with its
licence and source URL. A row without a licence fails `load_manifest`, by
design: an unlicensed evaluation corpus is a legal liability that grows every
time the report is published.

Preferred sources: Free Music Archive (CC), Jamendo (CC), Internet Archive
(public domain and CC), ethnomusicology collections released under CC, and
recordings you own outright.

`fetch_corpus.classify_licence` accepts exactly these and nothing else:

| Accepted | Recorded as |
|---|---|
| CC0 1.0 | `CC0-1.0` |
| Public Domain Mark 1.0, and the retired `/licenses/publicdomain/` URL | `PDM-1.0`, `public-domain` |
| CC BY, CC BY-SA, CC BY-NC, CC BY-NC-SA, any version, ported or not | `CC-BY-4.0`, `CC-BY-SA-3.0-ES`, … |

**NoDerivatives is rejected outright.** We cut 30–60 second excerpts and an
excerpt is a derivative work, so ND is the one clause that makes an otherwise
open recording unusable here. It is a hard filter with a test
(`test_fetch_corpus.py`), not a preference, and the test covers both the ND URLs
we know about and the accept list itself, so an ND code added later fails the
build rather than reaching the manifest.

Anything the filter does not recognise — a link to an artist's own terms page,
an empty licence field, a URL it cannot parse — is rejected too. Unrecognised
has to mean unusable; the alternative is guessing at what someone permitted.

One thing the filter cannot check: **the licence on a row is what the item's
uploader declared, and archive.org does not verify it.** That matters most for
Public Domain Mark and CC0, which an uploader can apply to anything, including
a commercially released record that is plainly still in copyright. Several rows
in the current manifest are exactly that shape. `sourceUrl` points at the item
page so the claim can be checked, and none of it is redistributed from here —
but do not read `PDM-1.0` in this file as a finding of ours that a recording is
in the public domain. It is a claim we recorded and passed on.

## Ground truth

`trueBpm` and `trueMeter` are established by hand — tap along, verify against
a metronome, and count bar lines. Where a family's canonical pulse is
ambiguous (compound meters especially), record the reading a working musician
in that tradition would give, and note the ambiguity in the family's row.

**An empty cell means unknown, and stays empty until a person fills it.**
`load_manifest` reads a blank as `None`, and `score_holdout` leaves that clip
out of that gate's denominator rather than scoring it against a stand-in. It
reports `tempoScored` and `meterScored` alongside the accuracies so a reader can
see how many clips each figure rests on. Every row `fetch_corpus.py` writes has
both columns empty, because nobody has tapped along to any of them yet.

Do not fill this set with material the classifier was trained on. The whole
point is that it has never been seen.

### Since November 2026: this corpus also trains the second-generation head

`train/train_real.py` fits a head on these recordings, because there is no
other licensed real music to learn from. It keeps the held-out promise the
only way it can with one corpus: **nested leave-one-group-out**. Every figure
it reports for a recording comes from a model — and a model *choice* — that
never saw that recording's artist or ensemble. Those nested figures, in
`eval/reports/`, are the head's held-out results.

The head it deploys is then fitted on every usable row, so it has seen them
all. `run_holdout` therefore **refuses** to score a head whose model card says
it was trained here (`ContaminatedHoldoutError`) instead of grading it on its
own training data. It still scores zero-shot and the legacy head, which were
not.

New columns record what the audit and a listener established: `labelStatus`
(`unverified`, `suspect`, `verified`, `rejected`), `labelNotes`, `verifiedBy`,
`verifiedOn`, `secondarySlug`, `group` (the independent unit for splitting —
an artist or ensemble), `collection`, `creator` and `origin` (always `real`;
generated audio never enters this file). `python -m eval.audit_labels` derives
statuses and groups from metadata and can only ever mark a row suspect;
`python -m eval.verify_labels` is the listening session that can mark it
verified. `--labels verified` is `train_real`'s default and the only setting
whose figures could be called accuracy.

## Methodology

This corpus is real recorded music under licences that permit excerpting, with
labels that are **claims, not measurements**. That distinction decides
everything it can be used for.

Each row's `slug` comes from a subject tag an uploader typed on archive.org.
`slugEvidence` records which tag it was — `ia-subject:forró`, `ia-subject:sabar`
— because for several families the tag we searched is a neighbouring or parent
genre rather than the family itself. A track tagged "sabar" may be Senegalese
mbalax or may be an Indonesian pop song using the word. Nobody has listened to
these files.

### What it can support

- **That the analyser runs at all on real recordings.** Every rhythm test in
  this service to date has run on a synthetic click track. Decoding, beat
  tracking, groove and the CLAP embedding have never been exercised on a room
  full of instruments, a mix with vocals, or a 1970s transfer with tape hiss.
- **That its readings are stable.** The same bytes must give the same numbers
  twice, and the manifest's SHA-256 is what makes "the same bytes" checkable.
- **That its readings are plausible.** A tempo inside the family's
  `typicalTempoRange`, a meter the family actually uses. Plausibility is a smell
  test that finds gross breakage — an octave error, a meter of `4/4` on
  everything — not a score.
- **Hand verification, one row at a time.** The corpus is licensed, fetchable
  and identified, so a person can listen to a clip, tap it out, and fill in
  `trueBpm` and `trueMeter` for that row. `score_holdout` then includes exactly
  the rows that were verified and reports the count. This is the path from here
  to a real accuracy number, and there is no shorter one.

### What it cannot support

- **No tempo accuracy claim, and no meter accuracy claim.** `trueBpm` and
  `trueMeter` are empty on every row, so `score_holdout` reports both
  accuracies as `null` with a scored count of zero. That is the correct output,
  not a bug. Any tempo or meter figure quoted from this corpus today would have
  been measured against values somebody invented.
- **No classifier accuracy claim.** `macroF1` *is* computed, because `slug` is
  present on every row — but it measures agreement between the classifier and
  an uploader's subject tag. Where the tag is wrong, a correct prediction scores
  as a miss and an incorrect one may score as a hit. Read it as a consistency
  check between two weak signals. It is not the ≥ 0.70 acceptance gate and must
  not be reported as one until the labels have been checked by ear.
- **Nothing about disjointness from training data.** The training set is
  whatever a person put in `build_dataset.py`'s input directory, which this
  repository does not record, so no overlap check is possible. The manifest's
  SHA-256 column is what would make that checkable once a training set is
  recorded alongside it.
- **Nothing per-family that one to three clips can carry.** Coverage was chosen
  for breadth, not depth. dabke, mbalax and rachenitsa have one clip each, and
  **makossa, bikutsi, soukous and coupé-décalé have none at all**. No
  per-family figure can be computed from that, and the four empty families
  would be silently absent from a macro-average that did not name them.

  The four are empty for a reason worth recording, because it will not change
  on its own. Of 58 items tagged `makossa`, 43 carry no licence field, 4 are
  ND, and all 11 that pass the accept list are 67–105 minute radio shows. All
  5 items tagged `bikutsi` carry no licence field. Of 150 tagged `soukous`, 3
  pass, and all 3 are radio shows over two hours long. Of 48 tagged
  `coupé-décalé`, 2 pass, and both are 25-minute mixtapes. Central and West
  African dance music is present on archive.org and is almost entirely
  unlicensed there. Closing these gaps means a different source — Free Music
  Archive, a label releasing under CC, or recordings someone owns outright —
  not a longer run of this fetcher.

### Filters applied, and what they let through

`fetch_corpus.py` accepts a file only if it is 45–420 seconds long and under
40 MB. The lower bound leaves the analyser room to choose its 30-second excerpt;
the upper bound drops most radio shows, DJ sets and whole album sides, where one
subject tag describes none of what is inside. It is a duration filter, not a
judgement about content: **spoken word, live recordings and mixes that happen to
be track-length still get through**, and a few certainly have. Listen before
using a row for anything.
