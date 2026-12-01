import { randomUUID } from 'node:crypto';

import { NextResponse } from 'next/server';

import { resolveFamily } from '@repo/core/taxonomy.ts';
import { ACE_STEP_VOCAL_LANGUAGES } from '@repo/core/languages.ts';
import { captionFrom, MIN_LABEL_CONFIDENCE } from '@repo/core/caption.ts';
import { feltPulsesPerBar } from '@repo/core/meter.ts';
import { resolveTempoOctave, usableTempo } from '@repo/core/tempo.ts';
import { RhythmProfile } from '@repo/core/schemas.ts';
import { MAX_DURATION_SEC, MIN_DURATION_SEC } from '@repo/core/constants.ts';

import { createCacheBackend } from '../../../lib/generation/cache.ts';
import { generateLayeredWithReasons, generationBudgetMs } from '../../../lib/generation/layered.ts';
import { createMirrorBackend } from '../../../lib/generation/mirror.ts';
import { createZeroGpuBackend } from '../../../lib/generation/zerogpu.ts';
import {
  GenerationUnavailable,
  type GeneratedTrack,
  type GenerationRequest,
} from '../../../lib/generation/types.ts';
import { clientKey, preflight, reply } from '../../../lib/http.ts';
import { creatorCookie, identify } from '../../../lib/identity.ts';
import { signedMediaUrl } from '../../../lib/media.ts';
import { rateLimit } from '../../../lib/ratelimit.ts';
import { storeSongAudio } from '../../../lib/songs/audio.ts';
import { insertSong, setSongAudio, type Song } from '../../../lib/songs/store.ts';

export const runtime = 'nodejs';
/**
 * Three layers, two of them live. The deadline below, not the sum of the
 * per-backend budgets, is what keeps this inside the platform limit.
 */
export const maxDuration = 300;

const DEFAULT_DURATION_SEC = 60;
const MAX_LYRICS_CHARS = 4000;

/**
 * The preflight, for the Expo web target. Which origins may call, and why never
 * `*`, is explained in lib/http.ts, which every studio route shares.
 */
export function OPTIONS(request: Request): NextResponse {
  return preflight(request, 'POST');
}

interface Body {
  title?: unknown;
  prompt?: unknown;
  lyrics?: unknown;
  language?: unknown;
  rhythm?: unknown;
  durationSec?: unknown;
  profile?: unknown;
}

/**
 * The measured fields this route actually reads.
 *
 * Picked off the shared schema rather than re-declared, so the two shapes
 * cannot drift apart. The full profile carries a 512-float embedding the route
 * has no use for; narrowing here keeps ten kilobytes of it out of every
 * request.
 */
const MeasuredProfile = RhythmProfile.pick({
  tempoBpm: true,
  meter: true,
  label: true,
  labelConfidence: true,
});

// Derived from the parser rather than z.infer, so this route needs no direct
// zod dependency of its own.
type MeasuredProfile = ReturnType<typeof MeasuredProfile.parse>;

function parseMeasured(value: unknown): MeasuredProfile | null {
  if (value === null || typeof value !== 'object') return null;

  // A malformed profile is dropped rather than rejected: the request still
  // names a rhythm most of the time, and refusing the whole generation over a
  // field the user never sees would be the wrong trade during a demonstration.
  const parsed = MeasuredProfile.safeParse(value);
  return parsed.success ? parsed.data : null;
}

function text(value: unknown, limit: number): string {
  return typeof value === 'string' ? value.trim().slice(0, limit) : '';
}

/** Generations per creator per minute: a double click is one, a stuck client is not ten. */
const GENERATIONS_PER_MINUTE = 10;

export async function POST(request: Request) {
  const identity = identify(request);
  const limited = rateLimit(
    `songs:${clientKey(request, identity.issued ? null : identity.creatorId)}`,
    GENERATIONS_PER_MINUTE,
    60_000,
  );
  if (!limited.allowed) {
    return reply(
      request,
      { error: `Too many songs at once. Try again in ${limited.retryAfterSec} seconds.` },
      429,
      { 'retry-after': String(limited.retryAfterSec) },
    );
  }

  let body: Body;
  try {
    body = (await request.json()) as Body;
  } catch {
    return reply(request, { error: 'Expected a JSON body.' }, 400);
  }

  const slug = text(body.rhythm, 64);
  const family = resolveFamily(slug);

  // A measured profile is a complete brief on its own: it carries a tempo, a
  // meter and possibly a name. Requiring a family alongside it would refuse the
  // one case the analyser exists to serve — an uploaded groove the taxonomy has
  // no name for, which is the COMMON outcome, not an edge case.
  const measured = parseMeasured(body.profile);
  if (!family && !measured) {
    return reply(request, { error: 'Choose a rhythm or upload one to measure.' }, 400);
  }

  const language = text(body.language, 16) || 'en';
  if (!ACE_STEP_VOCAL_LANGUAGES.includes(language as never)) {
    return reply(request, { error: `Unsupported language: ${language}` }, 400);
  }

  const lyrics = text(body.lyrics, MAX_LYRICS_CHARS);
  const durationSec = Math.min(
    MAX_DURATION_SEC,
    Math.max(
      MIN_DURATION_SEC,
      typeof body.durationSec === 'number' && Number.isFinite(body.durationSec)
        ? Math.round(body.durationSec)
        : DEFAULT_DURATION_SEC,
    ),
  );

  // A measurement outranks the menu. If the user uploaded a groove, its real
  // tempo and meter are what the generator should follow — the family's typical
  // range is a stand-in for exactly the case where we have no measurement.
  //
  // A measured label is only as good as the classifier said: below the
  // caption's confidence floor it is a guess, not a name. The caption already
  // drops such guesses, but the tempo range and the cache key below used to
  // trust them anyway — which is how one groove came back wearing another's
  // clothes (coupé-décalé briefed as reggae and vice versa, and the same for
  // every other pair the synthetic-trained head confuses).
  const confidentLabel =
    measured?.label && measured.labelConfidence >= MIN_LABEL_CONFIDENCE
      ? measured.label
      : null;
  let named = confidentLabel ? resolveFamily(confidentLabel) : null;
  // Tempo consistency: a name and a tempo that disagree even after octave
  // resolution means the naming is wrong. Drop the name rather than brief the
  // generator for the wrong family — coupé-décalé lives at 110-140 bpm and
  // reggae one-drop at 60-95, so a swap cannot survive this check.
  if (named && measured) {
    const [low, high] = named.typicalTempoRange;
    const folded = resolveTempoOctave(measured.tempoBpm, Math.sqrt(low * high));
    const rawInside = measured.tempoBpm >= low && measured.tempoBpm <= high;
    const foldedInside = folded >= low && folded <= high;
    if (!rawInside && !foldedInside) named = null;
  }
  const describing = named ?? family;

  const [low, high] = describing?.typicalTempoRange ?? [0, 0];
  // Not the tempo the studio displays, and that is deliberate.
  // RhythmProfile.tempoBpm is a measurement and stays one on screen; a beat
  // tracker that counted a compound bar in eighths reports 288 where the
  // music is 96, and "288 bpm" in a caption briefs the generator for a song
  // nobody asked for. usableTempo resolves that octave against the family's
  // typical range where a family is named, and against a generic plausible
  // one where none is. The screen and the caption then disagree, which is
  // the point: one reports what was measured, the other what to generate.
  const briefTempo = measured
    ? usableTempo(measured.tempoBpm, describing?.typicalTempoRange ?? null)
    : Math.round((low + high) / 2);
  const briefMeter = measured?.meter ?? describing?.typicalMeter ?? '4/4';
  const caption = captionFrom(
    {
      tempoBpm: briefTempo,
      meter: briefMeter,
      // The taxonomy descriptions were written to describe the SOUND, which is
      // what a text-conditioned generator can act on. A bare slug is a name;
      // this is a brief. With no family we send no name at all rather than
      // inventing one — the tempo and meter still reach the generator.
      label: describing
        ? `${describing.displayName.toLowerCase()}, ${describing.description.replace(/\.$/, '')}`
        : null,
      // A named family the user picked is a statement of intent, so it is
      // asserted. A measured label is only as good as the classifier said.
      labelConfidence: named ? (measured?.labelConfidence ?? 0) : 1,
    },
    {
      prompt: text(body.prompt, 300),
      title: text(body.title, 120),
      language: lyrics ? language : null,
    },
  );

  const generation: GenerationRequest = {
    caption,
    lyrics,
    language: lyrics ? language : 'unknown',
    durationSec,
    // Which cached track answers if live generation fails. Prefer what the user
    // chose, then what was measured; an unnamed measurement has no cache to
    // fall back to, and saying so beats serving an unrelated groove.
    rhythmSlug: family?.slug ?? named?.slug ?? '',
  };

  // Two live addresses for the same model. The mirror answers today; the
  // canonical Space has refused every job since 2026-12-01 even with a valid
  // token, so it is kept but no longer trusted to go first. Demo mode hides
  // both behind the library, as before.
  const mirror = createMirrorBackend({
    token: process.env['HF_TOKEN'],
  });
  const live = createZeroGpuBackend({
    spaceUrl: process.env['MIXZEN_SPACE_URL'],
    token: process.env['HF_TOKEN'],
  });
  const cache = createCacheBackend();
  const liveBackends = [mirror, live] as const;

  // Demo mode puts the cache first: in a room with no usable network, waiting
  // out the live layer's budget before every single track is the failure this
  // switch exists to prevent.
  const demoMode = process.env['MIXZEN_DEMO_MODE'] === '1';
  const backends = demoMode ? [cache, ...liveBackends] : [...liveBackends, cache];

  let track: GeneratedTrack;
  let libraryReason: string | undefined;
  try {
    const answered = await generateLayeredWithReasons(generation, backends, {
      budgetMs: generationBudgetMs(durationSec),
      // Leaves the last 45 seconds of the route's 300 for keeping the audio,
      // writing the record and answering, even if both live layers burn theirs.
      deadlineMs: 255_000,
    });
    track = answered.track;
    if (track.provenance.layer === 'cache') {
      // Say which of two very different things happened: demo mode chose the
      // library without asking the live generator, or the live generator was
      // asked and refused - with its own reasons, one per live address.
      const liveRefusals = answered.skipped.filter((reason) =>
        liveBackends.some((backend) => reason.startsWith(`${backend.name}:`)),
      );
      libraryReason =
        liveRefusals.length > 0
          ? `The live generator did not answer (${liveRefusals
              .map((reason) => reason.replace(/^[^:]+:\s*/, ''))
              .join(' ')}), so this came from the library.`
          : demoMode
            ? 'Demo mode is on (MIXZEN_DEMO_MODE=1 in apps/web/.env.local), so the library answered first and the live generator was not asked. Each style has one pre-made track, so the same style returns the same song. Remove that line and restart pnpm dev for new songs.'
            : 'This came from the library.';

      // The library holds one length per style. When the ask was longer, say so
      // rather than letting a four-minute request quietly play a minute.
      if (track.durationSec < durationSec) {
        libraryReason += ` The library's version is ${Math.round(track.durationSec)}s long, not the ${Math.round(durationSec)}s you chose.`;
      }
    }
  } catch (cause) {
    if (cause instanceof GenerationUnavailable) {
      // The one refusal the clients repeat word for word, because `reasons` is
      // what separates a spent quota from a dead network from a style with no
      // cached track. Logged too, so the terminal says what the page says. No
      // reason ever carries a credential: the backends never put one in a
      // message. Unreadable to a browser without the CORS header, as ever.
      console.warn(`[songs] no generator answered — ${cause.reasons.join(' | ')}`);
      return reply(
        request,
        { error: 'No generator answered.', attempted: cause.attempted, reasons: cause.reasons },
        503,
      );
    }
    throw cause;
  }

  // The song is recorded against its creator, so a paid music video or a
  // listing can later be made from it by that creator and nobody else.
  const song: Song = {
    id: randomUUID(),
    creatorId: identity.creatorId,
    title: text(body.title, 120),
    prompt: text(body.prompt, 300),
    lyrics,
    language: lyrics ? language : 'unknown',
    styleSlug: describing?.slug ?? null,
    // The menu choice is the user's own statement; a measured name counts only
    // when it cleared the caption floor and the tempo check above.
    styleConfident: family !== null || named !== null,
    tempoBpm: briefTempo > 0 ? briefTempo : null,
    pulsesPerBar: feltPulsesPerBar(briefMeter),
    // Where the GENERATED song's first downbeat falls is unknown: a measured
    // offset belongs to the uploaded recording, not to this audio.
    downbeatOffsetMs: null,
    meterMeasured: measured !== null,
    caption,
    durationSec: track.durationSec,
    provenance: track.provenance,
    sourceAudioUrl: track.audioUrl,
    audioFile: null,
    audioMime: null,
    createdAt: new Date().toISOString(),
  };
  insertSong(song);

  // Keep the bytes now, while the Space still has them: its URL expires, and a
  // video or a listing made later must not depend on it. A failure here costs
  // the later steps, not this one - the track still plays from where it was made.
  let stored = false;
  try {
    const audio = await storeSongAudio(song.id, track.audioUrl);
    setSongAudio(song.id, audio.location, audio.mime);
    stored = true;
  } catch (cause) {
    console.warn(`[songs] could not keep the audio for ${song.id}:`, cause);
  }

  const headers: Record<string, string> = {};
  if (identity.issued) headers['set-cookie'] = creatorCookie(identity.token, request);
  return reply(
    request,
    {
      ...track,
      audioUrl: stored ? signedMediaUrl(`/api/songs/${song.id}/audio`) : track.audioUrl,
      songId: song.id,
      sourceAudioUrl: track.audioUrl,
      audioStored: stored,
      ...(libraryReason === undefined ? {} : { libraryReason }),
    },
    200,
    headers,
  );
}
