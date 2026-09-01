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
