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
| Recognise rhythms from around the world | `services/rhythm/rhythm/` (`beats`, `meter`, `groove`, `rhythm_features`, `embed`, `naming`, `head`, `zeroshot`), `packages/core/src/taxonomy.ts` — 20 families over 6 regions | Upload a recording. Tempo and meter land at about 10s, the wheel at 13s, the naming verdict at 18–23s — almost always *Not named*, with the reason and the closest families as suggestions. Say up front that it measures and does not name; the numbers are the claim, the suggestions are not. See the first question below. |
| Compose in multiple languages | `packages/core/src/languages.ts` — 50 vocal languages, transcribed from ACE-Step's own `VALID_LANGUAGES`; `apps/web/lib/generation/claude-music.ts` | Say this first: **live songs are now instrumental.** Claude (Anthropic API) writes the score and the app's synthesizer plays it, and nothing in that chain can sing, so lyrics shape the melody instead. Sung vocals in those 50 languages exist only in the pre-made library, made earlier with ACE-Step; play one of those to show them. |
| Generate music videos | `services/video/render.py`, `apps/web/lib/video/` (`jobs/`, `ltx/`, `assemble.ts`), `components/CreateMusicVideo.tsx` | **Create Music Video** under a finished track, then *Procedural*. About 2.1x realtime, so a 60-second song is about 30 seconds of waiting, with progress on screen; the result is labelled *Procedural video (ffmpeg, no AI model)*. Show the *AI* option's estimate too — segments cut on bar lines, seconds billed, price — and the line saying it is not configured: the cost is visible before anything could be spent, and nothing is ever sent without a confirmation. It has never run against the paid service; say so. |
| A marketplace for buying and selling | `apps/web/lib/market/`, `app/market/`, `app/api/market/` | *Publish to Marketplace*: the button stays disabled until the rights box is ticked; attach the video. Then `/market`, the listing, press play. Read the line on the page out loud before anyone asks: nothing is for sale, there is no checkout and no payment. |
| A media player | Native `<audio controls>` in `TrackResult.tsx` and `app/market/[id]/page.tsx`; a hand-built one on `expo-audio` in `apps/mobile/src/components/TrackCard.tsx` | Press play. The browser's own controls are a choice: a demonstration is the wrong place to find out that a hand-built scrubber misbehaves on the venue's browser. The phone app needed its own, and has one. |
| A model that is quick and easy to train | `services/rhythm/train/train_real.py`, `rhythm/rhythm_features.py`, `rhythm/head.py`, `eval/extract.py` (the older generated-audio path: `train/build_dataset.py`, `train/train_head.py`) | Show `services/rhythm/eval/reports/rhythm-eval-2026-11-18-provisional.md`. Features are measured once per recording and cached, so fitting a head is seconds on this laptop with no GPU; the full run — seven classifiers, five feature sets, a nested leave-one-group-out estimate — takes about forty minutes. Then say the result plainly: trained on 23 real recordings whose labels nobody has checked, it is at chance on recordings it has not heard, so the head it wrote only suggests. What is missing is verified labels and more recordings, not the training path. |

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
3. **Compose from that measurement.** Claude writes the score and the
   synthesizer plays it: a minute or two (time it at rehearsal). Say that the
   tempo and meter it plays are exactly the measured ones.
4. **Read the provenance line.** *Generated now* or *From the library*. Say
   which one it is, out loud, either way.
5. **Create Music Video → Procedural.** About 30s for a 60-second song. Open
   the *AI* option long enough to show its estimate.
6. **Publish it** — tick the rights box, attach the video — then `/market`,
   then the listing, then press play.
7. **`/about`** if there is time. The stage timings and the limitations are
   already on that page, written down before anyone asked.

Two things not to do. Do not start a video render while an analysis is running —
this machine has two cores and both jobs want them; videos run one at a time,
and a second video of the same song is refused while the first is being made.
And do not invite two people to
upload at once: the analyser takes one at a time with one more queued, and turns
the third away.

There is a backup recording of this whole flow. Make it the day before, on a
network that works: `node scripts/record-demo.mjs docs/demo-backup.mp4 180`.

## The questions

### "Does it actually recognise rhythms?"

This one is coming. Answer it before it is asked, in this order.

**It measures. It does not name.** On 39 openly licensed real recordings it
measured 38 — tempo, meter (and how it decided the meter), swing ratio,
syncopation index and the groove fingerprint, for every one of them. Zero-shot
CLAP names none of them: its scores sit at chance on every recording.

**It was trained, and that is the stronger half of the answer.**
`train/train_real.py` trained heads on the real recordings themselves — seven
classifiers, five feature sets — and measured them with nested
leave-one-group-out: the model and its features are chosen without ever seeing
the artist it is tested on. On recordings it had never heard, the best head put
the uploader's label among its three suggestions 26% of the time. A random guess
among its 12 families manages 25%. That is chance, and the report says so.

**The cause is known and specific.** The labels are uploaders' tags that nobody
has listened to — the audit marks 15 of 39 suspect from metadata alone. Most
families have one or two independent recordings, and four have none. And the
off-the-shelf models key on timbre: CLAP ranks all three teental clips first
because it hears a tabla, not the sixteen-beat cycle, and the September head,
trained on generated audio, confidently named 20 of 27 and agreed with the tag
on none of them.

**The app never fills that gap in.** It says *Not named*, gives the reason —
including that sentence about chance — and lists the closest families as
suggestions with uncalibrated scores. Generation carries on from the tempo and
the meter, which are measurements.

**What would fix it**: a listening session (`python -m eval.verify_labels`)
to turn tags into verified labels, then at least five independent recordings
per family. The pipeline is ready for both; `docs/engineering/02-rhythm-diagnosis.md`
has every number.

Say the harder half too: **tempo and meter accuracy are `null`.** Nobody has
tapped these clips out against a metronome, so `trueBpm` and `trueMeter` are
empty, and `score_holdout` leaves an unverified clip out of that gate's
denominator instead of scoring it against a stand-in. A measured limitation with
a known cause is a far stronger position than an accuracy figure nobody can
check.

### "How do you know any of these numbers?"

`services/rhythm/eval/manifest.csv`: 39 clips covering 16 of the 20 families,
each row carrying its licence, its source URL, the SHA-256 of the exact file, its
label status and the independent group (artist or ensemble) it belongs to, so a
re-fetch on another machine can be checked byte for byte and no artist is ever
on both sides of a split. 38 measured. The one refusal is named in the report
with its reason — a gamelan clip yielded a single beat where four are needed.
The mbalax file that used to fail to decode now decodes through ffmpeg.

`eval/reports/label-audit.md` says, row by row, why 15 labels are suspect —
an "mbalax" track titled in Indonesian, a "gnawa" track that is a Balkan
kyuchek, an "afrobeat" track called *Midday Reggae*. Point at it: it is the
reason no figure here is called accuracy.

Four families have no clip at all, and the reason is recorded rather than glossed:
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

The naming has the same shape. The trained head may only suggest, so the page
says *Not named* and gives every reason it applied — the labels it learned
from are unverified; its suggestions were right about as often as chance on
recordings it had not heard; its top score is under the floor — then lists the
closest families with uncalibrated scores, labelled as such. When zero-shot
answers instead, the floors work as before: a score the studio will not act on
is printed beside the threshold it missed, and the groove is called *measured,
and unnamed*. Nothing is hidden. The screen does that arithmetic out loud,
which is worth pointing at — it is the same argument in miniature.

### "Why is there no checkout?"

There are no accounts, so there is nobody to charge and nobody to pay. Taking
card details in a student project would be a liability rather than a feature.

The publishing flow itself is complete, and the parts that matter are the ones
that stop it lying: a listing owns its own copy of the audio, because a live
track's URL points into a hosted Space that sleeps and would 404 on stage; it
is published from the song the studio stored, never from a link the browser
supplies; the maker has to confirm they hold the rights; and publishing the
same song twice returns the listing it already has. A listing belongs to the
browser that published it — a signed token, not an account — and there is
still no DELETE and no PATCH. The page says the essentials itself, in one line,
on every view.

### "What happens when the generator cannot answer?"

Claude is a paid remote service: no key, no credit, no network or a refusal
each stop it. Nothing crashes. The app falls back to a library of tracks made
earlier from the same kind of caption, and the result says **From the library**
with the reason and the date it was really made.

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
spans (including additive and compound bars), swing, syncopation, the
bar-folded fingerprint, the rhythm-structure features, the octave resolution and
the confidence floors.

**Two classifier heads have been trained, and neither is allowed to name.** In
September an MLP on audio that ACE-Step generated: confident on real music and
agreeing with no label, so it was demoted to suggestions. In November, heads on
the real recordings themselves: at chance on recordings they had not heard, so
the deployed one only suggests and says how good its suggestions are. That is
the same fact as the last row of the requirements table, and it is better to
say it twice than to be caught once.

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

- **The result says "From the library".** Read the reason line under it, then:
  *"That is the fallback. It tells you why, and the date it was really made,
  and it will not pretend otherwise."* Then carry on. Do not apologise for it —
  it is the feature.
- **The upload is refused as not ready.** The analyser is still warming and the
  page shows how far through. Say so and keep talking; it fixes itself.
- **The upload is refused with a reason.** Too few beats to build a grid, a
  pulse with no bar lines in it, a clip too short or too long, or a file it
  cannot decode. Read the sentence it gave — it is specific — and say *"it
  refuses rather than guessing."* One of the 39 evaluation clips is refused for
  the first of those, and it is named in the report. Then use the rehearsed
  second file.
- **No name comes back.** The expected outcome, not a failure. The page says
  *Not named* and why, and lists the closest families with their scores. Read
  the reason off the screen — the sentence about chance especially — then:
  *"tempo, meter and groove are all still measurements of this recording. Only
  the name is missing."* There is a menu underneath to name it yourself — do
  that and the line above Compose reads *"under the name you gave it"*, so the
  screen goes on saying whose word it is.
- **The video does nothing useful.** ffmpeg. `pnpm preflight` says so in one
  line. Skip the video; nothing else depends on it.
- **The AI video says it is not configured.** Correct: there is no key on this
  machine, and the procedural video is the one to show. The estimate above it
  is the point — the price is on screen before anything could be spent.
- **The market is empty.** `pnpm seed-market`, no network needed, then reload.
- **Nothing works at all.** Play `docs/demo-backup.mp4` and narrate it. Say what
  it is — a recording made the day before on a network that worked. That is
  still an honest demonstration; a live one that quietly plays a cached track
  while claiming it is fresh would not be.

The one thing not to do, under any pressure: do not name a rhythm the app did
not name. The whole project is an argument that a system should report what it
measured and refuse the rest, and it takes one sentence to throw that away.
