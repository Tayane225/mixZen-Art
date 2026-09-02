# The night before

What the brief asked for and where each part of it is, the order to show it in,
and the answers to the questions that are actually coming.

This is the argument. `docs/DEMO.md` is the runbook — which commands, in which
order, and what to do when one of them fails. Read that first if the machine is
not set up yet.

One rule underneath everything here: **never claim more than the screen says.**
Every honest limitation below is already written into the app, on the result,
on the listing, or on `/about`. Pointing at one of them is a stronger answer
than talking around it, and it is the answer this project was built to be able
to give.

## What the brief asked for, and where it is

| Asked for | Where it is | How to show it |
| --- | --- | --- |
| Compose from a prompt, an uploaded rhythm, lyrics, a title | `apps/web/app/page.tsx` → `app/api/songs/route.ts` → `packages/core/src/caption.ts` → `lib/generation/` | Type a title, a prompt and two lines of lyrics, upload a groove, press Compose. Then open **What the model was told**. Two things in that sentence are worth naming before anyone spots them: the prompt outranks the title, which is used only when there is no prompt, and the lyrics travel beside the caption rather than inside it. Everything else in it is the measurement. |
| Recognise rhythms from around the world | `services/rhythm/rhythm/` (`beats`, `meter`, `groove`, `embed`, `zeroshot`), `packages/core/src/taxonomy.ts` — 20 families over 6 regions | Upload a recording. Tempo and meter land at about 10s, the wheel at 13s, the name — or no name — at 18–23s. Say up front that it measures well and names badly; the numbers are the claim, the name is not. See the first question below. |
| Compose in multiple languages | `packages/core/src/languages.ts` — 50 vocal languages, transcribed from ACE-Step's own `VALID_LANGUAGES` | Type two lines of lyrics, choose Portuguese, compose. The caption ends `Portuguese vocals`. The list is derived from the model's, so it cannot promise a language the model does not have. |
| Generate music videos | `services/video/render.py`, `apps/web/lib/video/render.ts`, `components/MakeVideo.tsx` | **Make the video** under a finished track. About 2.1x realtime, so a 60-second song is about 30 seconds of waiting. The line underneath says whether the cuts came from your measurement or from the family's typical figures. |
| A marketplace for buying and selling | `apps/web/lib/market/`, `app/market/`, `app/api/market/` | Publish the track, open `/market`, open the listing. Read the line on the page out loud before anyone asks: nothing is for sale, there is no checkout and no payment. |
| A media player | Native `<audio controls>` in `TrackResult.tsx` and `app/market/[id]/page.tsx`; a hand-built one on `expo-audio` in `apps/mobile/src/components/TrackCard.tsx` | Press play. The browser's own controls are a choice: a demonstration is the wrong place to find out that a hand-built scrubber misbehaves on the venue's browser. The phone app needed its own, and has one. |
| A model that is quick and easy to train | `services/rhythm/rhythm/classify.py`, `train/build_dataset.py`, `train/train_head.py`, `train/evaluate.py` | This one cannot be shown running, and saying so first is the answer. Show the code: `build_dataset.py` computes each clip's CLAP embedding and rhythm features **once**, so the head is a small MLP over precomputed vectors and refits in minutes on this laptop with no GPU. `evaluate.py` measures three ablations so the design claim is tested rather than asserted. What is missing is a labelled dataset, not the training path — nothing has ever been fitted. |

## The running order

Everything before the room starts is where the time goes. Do it early.

| Before you present | |
| --- | --- |
| `pnpm analyser` | **about 75 seconds** before it is usable. Start it first. |
| `pnpm dev` | starts while the analyser warms |
| `pnpm preflight` | must be green, or amber for reasons you have read |
| `uv run python services/rhythm/scripts/rehearse.py second-file.mp3` | a spare upload, pre-analysed, in case the first one is refused |

Do the first upload **live**. Twenty seconds of the wheel filling in as each
stage reports is the demonstration; a rehearsed 0.2s cache hit is the safety
net, not the show.

Then, in order — the machine takes about three minutes of this, and the talking
is what fills the rest of the slot:

1. **The studio.** Twenty families, six regions. Scroll them.
2. **Upload the groove.** 18–23s. Narrate it as it lands: tempo and meter at
   ~10s, the groove fingerprint at ~13s, the naming attempt last.
3. **Compose from that measurement.** About 16s when the free quota answers.
4. **Read the provenance line.** *Generated now* or *From the library*. Say
   which one it is, out loud, either way.
5. **Make the video.** About 30s for a 60-second song.
6. **Publish it**, then `/market`, then the listing, then press play.
7. **`/about`** if there is time. The stage timings and the limitations are
   already on that page, written down before anyone asked.

Two things not to do. Do not start a video render while an analysis is running —
this machine has two cores and both jobs want them; the renderer refuses a
second render outright rather than queueing one. And do not invite two people to
upload at once: the analyser takes one at a time with one more queued, and turns
the third away.

There is a backup recording of this whole flow. Make it the day before, on a
network that works: `node scripts/record-demo.mjs docs/demo-backup.mp4 180`.

## The questions

### "Does it actually recognise rhythms?"

This one is coming. Answer it before it is asked, in this order.

**It measures. It does not name.** On 29 openly licensed real recordings it
measured 27 — tempo, meter, swing ratio, syncopation index and a 192-bin groove
fingerprint folded onto one bar, for every one of them. It named **none** of
them. That is `services/rhythm/eval/report.json`: `clipsNamed: 0`,
`clipsUnnamed: 27`.

**The cause is known and specific.** Naming is zero-shot. The recording's CLAP
embedding is compared against an embedding of each family's written description,
and CLAP is trained on timbre and semantics — what the instruments are — not on
where the accents fall, which is the thing that separates one rhythm from
another. A naming has to clear three times chance to be shown, which is 0.15
across twenty families (`services/rhythm/rhythm/zeroshot.py`). Nothing cleared
it.

**The app never fills that gap in.** It shows no name, and generation carries on
from the tempo and the meter, which are measurements. Refusing to name is the
designed behaviour, not a crash.

**What would fix it** is the row of the brief about training: a labelled dataset
and the head in `classify.py`, which concatenates the embedding with the
hand-crafted rhythm features precisely because CLAP alone confuses rhythms that
share instrumentation. That is the next piece of work, and it is scoped.

Say the harder half too: **tempo and meter accuracy are `null`.** Nobody has
tapped these 29 clips out against a metronome, so `trueBpm` and `trueMeter` are
empty, and `score_holdout` leaves an unverified clip out of that gate's
denominator instead of scoring it against a stand-in. A measured limitation with
a known cause is a far stronger position than an accuracy figure nobody can
check.

### "How do you know any of these numbers?"

`services/rhythm/eval/manifest.csv`: 29 clips covering 14 of the 20 families,
each row carrying its licence, its source URL and the SHA-256 of the exact file,
so a re-fetch on another machine can be checked byte for byte. 27 measured. The
two refusals are named in the report with their reasons — one gamelan clip
yielded a single beat where four are needed, one mbalax file would not decode.

Six families have no clip at all, and the reason is recorded rather than glossed:
Central and West African dance music is well represented on archive.org and
almost entirely unlicensed there, so closing that gap means a different source,
not a longer run of the fetcher.

### "Why only a 30-second excerpt?"

Three reasons. Speed is only the third of them.

CLAP's window is 10 seconds, so 30 is exactly three windows with nothing to pad
or discard. 30 seconds is 15 bars of 4/4 at 120bpm and still 7 at a funereal 60 —
more repetitions than the fingerprint needs to settle. And it makes wall-clock a
constant instead of a property of the file, which is what makes it safe to run
on a recording nobody chose in advance.

The excerpt is chosen by loudness *floor* — the 10th percentile of frame RMS
across every candidate window — not by position and not by average. The floor is
what separates a stretch where the band is playing all the way through from one
that merely contains loud moments.

The cost, and it is real: a recording that changes groove halfway through is
described by whichever half held its floor higher, and nothing notices the other
half exists. That is on `/about` already.

### "Why does the tempo you show differ from the tempo you used?"

Because one is a measurement and the other is an instruction.

`RhythmProfile.tempoBpm` is what the beat tracker measured, and the screen shows
it unaltered. Beat trackers commonly report double, half or triple: a compound
bar counted in eighths reads 288 where the music is 96. `usableTempo` in
`packages/core/src/tempo.ts` resolves that octave against the family's typical
range before the number reaches the caption or the video's grid. A reading the
range already admits is returned untouched — reggae one-drop really is 60bpm —
and a fold that lands outside the range is discarded rather than forced, because
a number moved without an explanation is worse than the original.

The two are *meant* to disagree, and each says which it is.

The naming has the same shape, with two floors rather than one. Under three
times chance the analyser returns no name at all; over that but under 0.35 it
returns one the studio will not act on, and the page prints the score it got
beside the threshold it missed and calls the groove *measured, and unnamed*.
Neither floor is hidden. The screen does that arithmetic out loud, which is
worth pointing at — it is the same argument in miniature.

### "Why is there no checkout?"

There are no accounts, so there is nobody to charge and nobody to pay. Taking
card details in a student project would be a liability rather than a feature.

The publishing flow itself is complete, and the parts that matter are the ones
that stop it lying: a listing owns its own copy of the audio, because a live
track's URL points into a hosted Space that sleeps and would 404 on stage; and
there is no DELETE and no PATCH, because no listing has an owner who could
authorise one. The page says all of this itself, in one line, on every view.

### "What happens when the free generator refuses?"

It refuses often, and silently — the free ZeroGPU allowance stops answering
after roughly three calls and comes back later. Nothing crashes. The app falls
back to a library of tracks generated earlier by the same model from the same
kind of caption, and the result says **From the library** with the date it was
really made.

Point at that line. The claim being demonstrated is that the app composes music
from a measured rhythm, and it is as true of those tracks as of a fresh one.
What the app reports is which of the two actually happened, and the one thing
the design refuses to do is restamp the timestamp to now.

### "Is the analyser trained, or off the shelf?"

Off the shelf, and both parts are named. Beat and downbeat tracking is
`beat_this`, checkpoint `final0`, MIT — with the DBN postprocessor deliberately
off, because it routes through madmom, whose model files are non-commercial.
The embedding is `laion/larger_clap_music`, Apache-2.0; the music-native
alternatives are all CC-BY-NC and could not ship here.

What is ours is everything between them: excerpt selection, meter read off beat
spans, swing, syncopation, the bar-folded fingerprint, the octave resolution and
the confidence floors. **Nothing in this repository has been trained on audio.**
The classifier head exists as code, has an evaluation harness, and has never
been fitted — which is the same fact as the last row of the requirements table,
and it is better to say it twice than to be caught once.

### "Why only twenty rhythms?"

They are deliberately well-separated ones. Near neighbours — dancehall against
reggae, zouglou against coupé-décalé — were left out because twenty rhythms
named correctly beats forty named confidently and wrongly. The zero-shot path
covers everything outside the list, and returns no name rather than the nearest
one when it is not sure.

## When it fails in front of them

`docs/DEMO.md` says what to *do*. This is what to *say*. Every one of these is a
designed behaviour that announces itself on screen, so in each case the move is
the same: point at the sentence the app already wrote, and read it.

- **The result says "From the library".** *"That is the fallback. The free quota
  has run out, which it does after about three calls. It tells you the date it
  was really made, and it will not pretend otherwise."* Then carry on. Do not
  apologise for it — it is the feature.
- **The upload is refused as not ready.** The analyser is still warming and the
  page shows how far through. Say so and keep talking; it fixes itself.
- **The upload is refused with a reason.** Too few beats to build a grid, a
  pulse with no bar lines in it, or a file it cannot decode. Read the sentence
  it gave — it is specific — and say *"it refuses rather than guessing."* Two of
  the 29 evaluation clips were refused for the first and the last of those, and
  both are named in the report. Then use the rehearsed second file.
- **No name comes back.** The expected outcome, not a failure — and the page
  prints the score its best guess got and the floor it missed. Read those two
  numbers off the screen, then: *"tempo, meter and groove are all still
  measurements of this recording. Only the name is missing."* There is a menu
  underneath to name it yourself — do that and the line above Compose reads
  *"under the name you gave it"*, so the screen goes on saying whose word it is.
- **The video button does nothing useful.** ffmpeg. `pnpm preflight` says so in
  one line. Skip the video; nothing else depends on it.
- **The market is empty.** `pnpm seed-market`, no network needed, then reload.
- **Nothing works at all.** Play `docs/demo-backup.mp4` and narrate it. Say what
  it is — a recording made the day before on a network that worked. That is
  still an honest demonstration; a live one that quietly plays a cached track
  while claiming it is fresh would not be.

The one thing not to do, under any pressure: do not name a rhythm the app did
not name. The whole project is an argument that a system should report what it
measured and refuse the rest, and it takes one sentence to throw that away.
