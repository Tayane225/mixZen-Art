# mixZen Art — Demo-First Restructure

**Date:** 2026-09-01
**Status:** Supersedes the phase ordering in the MVP spine spec. Does not supersede its engineering decisions.
**Supersedes:** the Phase 1–6 sequencing in [`2026-08-31-mixzen-art-mvp-spine-design.md`](2026-08-31-mixzen-art-mvp-spine-design.md)

---

## 1. What changed

The project is a **final-year university project**, assessed by a **live demonstration** to tutors. Generated tracks are **not being sold** in this phase; the marketplace is a demonstrated *feature* — users upload creations and can later set prices — not a live storefront.

That single fact invalidates two things I had been designing around.

### 1.1 The licensing constraint lifts

Every architectural decision in the previous spec traced back to "these tracks will be sold." That requirement ruled out every free music API, forced self-hosted open weights, and made a GPU deployment mandatory.

For a demonstration where nothing is sold, **non-commercial free tiers are acceptable**, and attribution requirements are unremarkable in an academic context. The simplest thing that reliably works is now the right thing.

### 1.2 The phase ordering was wrong for the goal

The previous plan sequenced for production hardening:

```
1a rhythm → 1b generation → 1c app → 2 multilingual → 3 video → 4 marketplace → 5 mobile
```

But the demonstration needs **music generation, world rhythms, a marketplace, a music video, and a player — all working at once**. Video at phase 3 and marketplace at phase 4 puts two of the five assessed features last. That ordering optimises for a product that ships in a year; it fails a demonstration next term.

---

## 2. What "flawless" means here, and what it does not

Stated plainly, because it governs where effort goes.

**Not achievable:** a generative model that never produces a mediocre song. No model does, self-hosted or hosted, fine-tuned or not.

**Genuinely achievable, and the real target:** *the demonstration does not fail.* That is an engineering problem with known solutions — pre-warmed services, cached fallback assets, graceful latency handling, nothing depending on a cold start mid-presentation, and a recorded backup. A demo that works every time you run it is a legitimate and attainable definition of flawless, and it is what this plan builds for.

The distinction matters because the two goals pull in different directions. Chasing model quality means more GPU work, more tuning, more risk. Chasing demonstration reliability means fewer moving parts, more caching, and more rehearsal.

---

## 3. Revised delivery order

Each step is demonstrable on its own, so there is always something to show.

| # | Deliverable | Why here |
|---|---|---|
| **D1** | Web app shell, media player, audio storage | Nothing is demonstrable without a surface. The player is assessed directly. |
| **D2** | Music generation via a hosted API, behind one interface | The central claim. Hosted, so no GPU and no deployment. |
| **D3** | Rhythm integration — wire in the existing analyser | Already built and tested. This is the "rhythms from around the world" claim and the strongest technical story. |
| **D4** | Marketplace — upload, list, detail, price field | Mostly CRUD. Cheap once D1 exists, and it is an assessed feature. |
| **D5** | Music video generation | Assessed feature. Uses D3's beat and downbeat data, which makes it *this app's* video rather than a generic one. |
| **D6** | Demo hardening — caching, fallbacks, warm-up, rehearsal, backup recording | The difference between a distinction and a disaster. Not optional, and not last-minute. |

---

## 4. What carries forward, and what is shelved

### Kept — Plan 1a, complete and merged

`packages/core` and `services/rhythm` are built, tested and green: 81 TypeScript tests, 130 Python tests, beat and downbeat tracking, tempo, meter, groove fingerprint, CLAP embeddings, a 20-family world-rhythm classifier.

This is **the technical differentiator and the best viva material in the project**. Anyone can call a music API; measuring an uploaded rhythm and conditioning generation on it is real engineering. It stays, it gets demonstrated, and it feeds the video generator.

### Shelved — Plan 1b, the self-hosted composition service

Roughly 2,400 lines of plan, nine tasks, written against verified ACE-Step 1.5 source. It is **not wasted and not deleted**: it is the correct design for the paid product later, and it contains findings that took real work to establish — the schedule-truncation trap, the `cover` versus `text2music` distinction, the licence allowlist.

It is shelved because self-hosting is now solving a problem that no longer exists. Hosting a model on a GPU was necessary when resale forced open weights. For a demonstration, it is a week of infrastructure work that a hosted API replaces with an API key.

When the project becomes a paid service, Plan 1b is where to resume.

### The one architectural decision that survives intact

**Generation sits behind a single interface with swappable backends.** That was the right call when the choice was Modal versus Beam, and it is the right call now that it is a hosted API today and self-hosted weights later. Changing providers should mean changing one file.

---

## 5. Assumption to correct if wrong

**Timeline is assumed to be weeks, not days.** If the demonstration is sooner than that, the correct response is to cut scope rather than rush all six deliverables — a working three-feature demo beats a broken five-feature one, and D6 is the one step that must not be cut.

Deliverables D1 through D3 alone constitute a defensible demonstration: an app that generates music from a prompt, recognises world rhythms, and plays the result. D4 and D5 add assessed features; D6 makes the whole thing safe to present.
