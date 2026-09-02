# Security posture

mixZen Art has no login, no accounts, and no user data. It is a single-operator
tool that generates music and runs on the operator's own machine. That shapes
what can and cannot go wrong, and this document is honest about both.

It is written against a checklist of five vulnerabilities common in
quickly-built apps: a stealable session token, an "are you admin?" check done in
the browser, a login with no rate limit, accounts with no verified email or 2FA,
and already-leaked passwords accepted at sign-up. Every one of those needs an
authentication system to exist. mixZen Art has none, so the interesting question
is not "are we vulnerable to these" but "what is our actual attack surface, and
have we made the same class of mistake somewhere it does apply".

## The five, mapped

| The vulnerability | Applies here? | Why |
|---|---|---|
| Session token can be stolen | No | No sessions. The app issues no token, sets no cookie, and has no `middleware.ts`. |
| "You're an admin" checked client-side | No | No roles, no admin, no privileged action to gate. |
| Login with no rate limit | Not directly | No login. The generalised risk — expensive endpoints with no limit — is addressed below. |
| Accounts with no verified email / no 2FA | No | No accounts, no sign-up, nothing to verify. |
| Already-leaked passwords accepted | No | No passwords are ever set, stored, or checked. |

Building authentication to "cover" these would be a mistake: it would add the
entire surface the checklist warns about — a token to steal, a login to
brute-force, passwords to leak — in order to protect data that does not exist.
The most secure account system is the one you never built.

## The class of mistake that *does* apply

The real principle behind the checklist is that **the server must never act on
input from the client without checking it**. The audit found one place where it
did.

### SSRF in market publish — found and fixed

Publishing a track sends a `sourceUrl`. For a freshly generated track that is a
remote URL, and the **server** fetches it and copies the bytes into the
marketplace. The fetch had no restriction on which host it would dereference, so
a request such as

```
POST /api/market   {"sourceUrl": "http://169.254.169.254/latest/meta-data/", ...}
POST /api/market   {"sourceUrl": "http://127.0.0.1:8001/...", ...}
```

made the server reach the cloud metadata endpoint, the loopback interface, or
any service on the private network, and serve the response back publicly. No
special tooling — a JSON body.

**Fixed** in `apps/web/lib/market/publish.ts`: a remote `sourceUrl` is now
fetched only from the host the app actually generates from (`DEFAULT_SPACE`,
plus `MIXZEN_SPACE_URL` when configured), and a literal loopback, private,
link-local, or metadata address is refused outright as a second line of
defence. Seven regression tests cover it. Known limit, stated honestly: the
guard does not resolve DNS, so it is not a defence against a name on the
allowlist that resolves to an internal address — the allowlist is a single fixed
public host, so that is not a practical vector here.

## The other endpoints

| Endpoint | What protects it |
|---|---|
| `POST /api/rhythm` (upload) | Streamed 48 MB byte cap and a 10-minute duration cap, both checked as the bytes arrive; the analyser runs one analysis at a time and answers `429` when busy. |
| `POST /api/video` (render) | One render at a time behind a lock; a second request is refused rather than queued, so two `ffmpeg` processes never fight over two cores. The audio path is resolved and confined under `public/` before it reaches a subprocess argument. |
| `POST /api/songs` (generate) | Each generation is time-bounded by a per-backend abort budget; the free GPU quota is itself the natural ceiling. |
| `POST /api/market` (publish) | The SSRF guard above; a local `/`-path is confined under `public/`; prices, currencies, titles and provenance are validated before anything is written. |
| Cross-origin | `POST /api/songs` allows only loopback and private-network origins, never a wildcard — enough for the mobile web client, closed to a hostile page. |

There is deliberately **no per-IP rate limiter**. That protects a multi-tenant
service from strangers, and this is a single-operator tool bound to localhost.
Adding one would imply a threat model the app does not have. If it were ever
deployed to the public internet, that assumption changes and a rate limiter —
and a real look at the ffmpeg and generation surfaces under load — would be the
first thing to add.

## What leaves the machine

Stated in full on the app's own `/privacy` page: an uploaded recording is
analysed locally and never sent anywhere but the on-machine analyser; generating
a song sends the caption and lyrics to the ACE-Step Space on Hugging Face; and
the pages load their typefaces from Google Fonts. Nothing else leaves, and
nothing about a visitor is recorded, because there is no visitor the app knows
about.
