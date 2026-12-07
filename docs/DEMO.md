# Running the demonstration

Three terminals, in this order, from the repository root:

```
pnpm analyser     # then wait — about 75 seconds before it is usable
pnpm dev          # http://localhost:3000
pnpm preflight    # says whether the first two worked
```

The rest of this page is what those do, what they cost in time, and what to do
when something goes wrong in front of people.

`docs/VIVA.md` is the other half: which part of the brief each feature answers,
the order to show them in, and what to *say* — including the answer to the
question that is certainly coming, which is whether it really recognises
rhythms. Read this page to set the machine up and that one the night before.

There is deliberately no single command that starts both servers. Each has a
log worth watching, and a wrapper that hid either of them would be one more
thing to debug while the room waits.

## The browser you demo in

Use a clean profile with no extensions. Grammarly and its kind inject
attributes into the page before React loads, which triggers hydration
warnings in dev and can draw popups over the app mid-demonstration. A fresh
profile costs one minute and removes a whole category of on-stage surprise.

## The day before

Do all three of these the day before rather than at the venue. Only the second
works without a network, and the other two are the reason the day itself does
not need one.

```
pnpm rehearse
```

Fills the fallback library and puts its tracks on the marketplace. It generates
eight tracks at roughly 16 seconds each with ACE-Step on Hugging Face (the
library is the one part still made there; live songs are Claude's), then
publishes them.

The free ZeroGPU allowance usually gives out partway through, and the pre-warm
stops after two failures in a row, so a partial run is normal rather than a
fault. Whatever it managed is kept and the market is then seeded from it. The
pre-warm only reports failure when it finishes with nothing cached at all, and
in that case there is nothing to put on the shopfront either. Run it again
later to fill in the rest. If you want only one half:

```
pnpm prewarm        # generate into apps/web/public/cache
pnpm seed-market    # publish what is there into apps/web/data/market.db
```

If you are going to upload a file live, analyse it now:

```
uv run python services/rhythm/scripts/rehearse.py path/to/your.mp3
```

Analysed files come back in about 0.2 seconds on the day instead of 18 to 23,
and the app still reports the answer as a cache hit, so nothing is pretended.
It is also the honest way to find out that a recording cannot be measured at
all — in an empty room rather than in front of tutors.

Then record the whole flow once, while the network still works:

```
node scripts/record-demo.mjs docs/demo-backup.mp4 180
```

It captures the desktop with ffmpeg and prints a cue sheet — what to do at each
point of the three minutes — before it starts. This is the only cover for a
venue network that is dead rather than merely slow: the cache and demo mode both
need the app to be reachable, and a recording does not. Play it back before you
rely on it.

## On the day, in order

### 1. The analyser — allow 75 seconds

```
pnpm analyser
```

Importing costs about 32 seconds and the full warm-up about 75. It is not
listening usefully until it says so, and an upload before then is refused with
a message rather than a result. Start it first, then start the web app while it
warms.

It handles one analysis at a time with one more allowed to queue. A third
upload arriving at once is turned away with a retry time, so do not invite two
people to upload simultaneously.

### 2. The web app

```
pnpm dev
```

Serves the studio at http://localhost:3000 and the marketplace at `/market`.

### 3. Pre-flight

In a third terminal, once both are up:

```
pnpm preflight
```

It exits non-zero if anything failed, and prints a one-line remedy under every
line that is not a PASS. It changes nothing — it starts no process and warms no
cache, so what it reports is the machine you actually have.

## Reading the pre-flight

- **ffmpeg**, **python** — needed by the video renderer. A FAIL here means the
  video is not available at all; the rest of the demonstration still works.
- **analyser** — `warming` is a WARN with the seconds remaining, not a problem.
  Wait for it. `failed` carries the reason the warm-up gave; read that sentence
  before restarting anything.
- **web app** — if it has only just started it may still be compiling. Run the
  pre-flight again before believing it.
- **track cache** — under three playable tracks is warned about loudly, because
  that library is the entire fallback if the generator refuses.
- **market** — empty means the shopfront opens with nothing on it. `pnpm
  seed-market` fixes it in seconds and needs no network.
- **Claude** — a WARN when `ANTHROPIC_API_KEY` is not set: the app still runs,
  but every song comes from the library and the Claude video is unavailable.
  Claude composes every new song; it is paid per use.
- **HF_TOKEN** — always a PASS: only `pnpm prewarm` uses it now.
- **AI video** — always a PASS: it says whether `LTX_API_KEY` is set. Without
  it the studio shows AI video as unavailable and the procedural video works.
- **demo mode** — always reported, and it says which way round the layers will
  run. See below.

What it cannot tell you: whether the venue network will hold up. Assume it will
not, which is what the cache and demo mode are for.

## When the free generator refuses

It will, and it does it silently — the free allowance stops answering after
roughly three calls and comes back later. Nothing crashes. The app falls back
to the pre-generated library and says so on the result, in those words:

> **From the library**
>
> Generated on 1 September, not just now — the live generator did not answer in
> time, so this is a track made earlier from the same caption.

Point at that line. It is the feature, not the failure: the claim being
demonstrated is that the app generates music from a measured rhythm, and the
cached tracks were generated by the same model from the same kind of caption,
just earlier. What the result reports is which of the two actually happened.

The alternative — a cached track passed off as fresh — is the one behaviour the
whole design exists to prevent. Do not talk around it.

## After a song: the video and the listing

Under every result are two actions.

- **Create Music Video.** Choose *Procedural* for the demonstration: free, made
  by ffmpeg on this machine, about half the song's length to render, and
  labelled *Procedural video (ffmpeg, no AI model)* when it finishes. *AI* shows
  its estimate (segments, seconds billed, price) even without a key, then says
  it is not configured — worth showing, because the cost is visible before
  anything could be spent. With a key, nothing is submitted until the
  confirmation step is accepted.
- **Publish to Marketplace.** The button stays disabled until the rights box
  is ticked. Attach the finished video if there is one. Publishing the same
  song again opens the existing listing rather than making a second.

The song, its video and its listing belong to this browser. Another browser —
or the phone app after a restart — cannot see them, by design.

## MIXZEN_DEMO_MODE=1

Off, the app tries live generation first and falls back to the library. On, it
serves the library first and only tries live generation when nothing is cached.

Set it when the venue network is unusable, or when the quota is already spent
and you do not want every track to sit out the live layer's time budget before
falling back.

Put it in `apps/web/.env.local` **before** starting the web app:

```
MIXZEN_DEMO_MODE=1
```

The app reads it at start-up, so changing it means restarting `pnpm dev`. The
value has to be exactly `1`; anything else is off, and the pre-flight warns
when it finds one of those.

Nothing about the result changes: a track served from the library still says
so, in demo mode as much as out of it.

## What things take

| Step | On this machine |
| --- | --- |
| Analyser warm-up | about 75 seconds, once |
| Analysing a 60-second upload | 18 to 23 seconds |
| Analysing a file rehearsed earlier | about 0.2 seconds, end to end |
| Composing a song (Claude writes the score, the synthesizer plays it) | not yet timed with a real key; expect a minute or two, and time it at rehearsal |
| Serving a song from the library | no generation wait; it is a file on disk |
| Rendering a video of a 60-second song | about 30 seconds |

## If it goes wrong mid-demonstration

These are the repairs. The sentence to say out loud while you make one — and
what to say when there is no repair and you fall back to the recording — is in
`docs/VIVA.md`.

- **An upload is refused as not ready** — the analyser is still warming. The
  status on the page shows how far through it is. Talk over it.
- **The result says "From the library"** — read the line under it: it names
  the reason (no key, an Anthropic error, no network). Set `MIXZEN_DEMO_MODE=1`
  and restart the web app if you want the rest of the demonstration to skip
  the wait.
- **The marketplace is empty** — `pnpm seed-market`, then reload. No network
  needed.
- **The video button does nothing useful** — check ffmpeg in the pre-flight.
  Skip the video; nothing else depends on it.
- **A new route answers 404 after pulling changes** — the dev server predates
  the route. Restart `pnpm dev`.
- **The analyser died** — `pnpm analyser` again, and allow the 75 seconds. The
  studio still generates and plays songs without it; only uploads need it.
