# mixZen Art — mobile

An Expo (React Native) client for the studio. It does the core loop and nothing
else: pick a rhythm family, optionally give it a title, a description and
lyrics, choose a vocal language, generate, and play the result with its
provenance shown.

It reuses the studio's HTTP API rather than reimplementing anything. Generation
is one `POST /api/songs` to the Next.js app in `apps/web`, which is where the
captioning, the ZeroGPU call and the fallback library all stay. This app renders
what comes back.

## What is here, and what is not

Here:

- The twenty rhythm families and the fifty vocal languages, imported from
  `@repo/core` — the same lists the web studio and the `/api/songs` route
  validate against, not a copy.
- Title, description and lyrics, posted to the same route with the same fields.
- Playback, with the provenance line the web app is scrupulous about: whether
  the track was generated live or served from the pre-generated library, and for
  a library track, the date it was actually generated.
- The caption the model was told, on a disclosure.

Deliberately not here:

- **Uploading a recording to be measured.** The rhythm analyser is a Python
  service on the studio machine and the studio streams NDJSON measurements back
  into a drawn wheel. None of that is in this app, so generation here is always
  menu-driven: the caption carries the family's typical tempo and meter, never a
  measurement. The app says so on screen rather than leaving it to be assumed.
- **The marketplace.** No publishing, no listings, no buying.
- **The music video renderer.** No ffmpeg on a phone.

So this is the generate-and-listen loop, not a second copy of the studio. The
brief asked for a web and mobile app; the web app is the whole product and this
is its core.

## Running it

From the repository root, with the studio already running:

```
pnpm dev                      # the studio, on :3000
pnpm --filter mobile start    # Expo, on :8081
```

Then scan the QR code with Expo Go, or press `w` for the browser, `a` for an
Android emulator, `i` for an iOS simulator.

## Pointing it at your laptop

This is the one piece of configuration, and the one thing that goes wrong.

A phone is not the machine running `pnpm dev`. `localhost` on a phone is the
phone, so the default address works for the browser and the simulators and
cannot work on real hardware. Set the laptop's address on the wifi you are both
joined to:

```
cp apps/mobile/.env.example apps/mobile/.env
# then edit MIXZEN_API_URL
```

```
MIXZEN_API_URL=http://192.168.1.10:3000
```

To find the address: `ipconfig` on Windows (the IPv4 Address under your Wi-Fi
adapter), `ipconfig getifaddr en0` on macOS, `hostname -I` on Linux.

It is read once, when the Expo dev server starts, so **restart `pnpm start`
after changing it**. The app prints the address it ended up with at the top of
the screen, and says explicitly when it is falling back to the built-in default
or when it has been given a loopback address it cannot reach.

If it still cannot connect, open the same URL in the phone's own browser. If
that does not load the studio, nothing else will either, and the cause is
outside this app — usually the laptop's firewall blocking port 3000, or client
isolation on a guest or university network that stops devices talking to each
other.

## The browser target cannot reach the studio

Pressing `w` renders the app at `http://localhost:8081`, and from there every
call to `http://<laptop>:3000/api/songs` is cross-origin. The studio sends no
CORS headers, so the browser refuses the request before it is sent:

```
Access to fetch at 'http://127.0.0.1:3000/api/songs' from origin
'http://localhost:8081' has been blocked by CORS policy
```

The app reports this as not being able to reach the studio, which is what it
looks like from inside `fetch` — the browser does not tell the page why.

This affects the browser target only. CORS is a rule browsers apply to pages;
React Native's `fetch` on a phone is not a browser fetch and has no origin to
check, so Expo Go and a built app are not subject to it. Nothing in this app can
fix the browser case: it needs either CORS headers on the studio's routes, which
live in `apps/web`, or both being served from one origin.

**Use a phone or an emulator to demonstrate this.** The browser target is useful
for checking that it renders, not for the loop.

## What has actually been run

Worth stating plainly, because a mobile app nobody has seen run is worth
reporting as exactly that.

Verified:

- `pnpm install` resolves and installs.
- `pnpm --filter mobile check-types` passes under the repo's strict TypeScript
  settings.
- Metro bundles for web, and resolves `@repo/core` straight out of the
  workspace — all twenty families are in the bundle.
- The web target renders, the pickers open and change the selection, and the
  whole loop was run against the studio on :3000 from a single origin: the
  request went out, a track came back from the fallback library, the provenance
  rendered as "From the library" with the date it was generated, and the audio
  played.

Not verified, because no phone or emulator was available:

- Anything on iOS or Android. It has never been run on a device or in a
  simulator, so nothing about native layout, safe areas, the keyboard, native
  audio playback or Expo Go is confirmed.
- Native module linking. `expo-audio` needs to build into the native runtime,
  and pnpm's isolated `node_modules` layout is the awkward case for React Native
  autolinking. It bundles fine; it has not been linked.
- Whether the language menu shows names or codes on a device. See below.

## Decisions worth knowing

**`expo-audio`, not `expo-av`.** Expo SDK 57 does not ship `expo-av` at all — it
is absent from the SDK's bundled native modules, and `expo-audio` is the
supported player. That is the one the app uses.

**`@repo/core` over Metro, not a copied list.** `metro.config.js` adds the
workspace root to `watchFolders` and the root `node_modules` to
`nodeModulesPaths`, which is all it needed — no generated JSON and no vendored
copy. The taxonomy and language list are therefore the same objects the API
validates against. `@repo/core` ships raw TypeScript and its schemas pull in
zod, but the only thing imported from `schemas.ts` is a type, so zod is erased
before bundling and never reaches the app.

**Language names come from `Intl.DisplayNames`,** through `languageName()` in
`@repo/core`, which returns the bare code when the JavaScript engine has no data
to answer from. Browsers have it. Hermes on a phone may not, and this has not
been run on one — so if the menu shows `fr` rather than `French`, that is the
degraded path, and the app says as much underneath the picker. The codes are
still the ones the generator accepts, so it is a worse label and never a wrong
one. A hand-written table of fifty names would drift from upstream instead.

**The fonts are not carried across.** The studio loads Archivo, Public Sans and
JetBrains Mono from Google Fonts. Bundling three families for a phone is weight
this app does not need, so it keeps the palette and the typographic hierarchy —
heavy tight headings, uppercase tracked-out micro labels, monospace for anything
numeric — on the platform's own faces.

**The default rhythm is Amapiano** because the fallback library is normally
stocked with it, so a demonstration with no network still plays something and
says where it came from. What is actually cached is decided by `pnpm prewarm`;
see `apps/web/public/cache/manifest.json`.

**A cached track's URL is relative.** The live layer returns an absolute URL to
the ACE-Step Space, the cache layer returns `/cache/<name>.mp3`, which means
nothing without an origin. The app resolves it against the studio address; get
that wrong and the fallback library silently fails to play, which is the one
thing it exists to prevent.
