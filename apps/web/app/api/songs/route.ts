import { NextResponse } from 'next/server';

import { SEED_TAXONOMY } from '@repo/core/taxonomy.ts';
import { ACE_STEP_VOCAL_LANGUAGES } from '@repo/core/languages.ts';
import { captionFrom } from '@repo/core/caption.ts';
import { usableTempo } from '@repo/core/tempo.ts';
import { RhythmProfile } from '@repo/core/schemas.ts';
import { MAX_DURATION_SEC, MIN_DURATION_SEC } from '@repo/core/constants.ts';

import { createCacheBackend } from '../../../lib/generation/cache.ts';
import { generateLayered } from '../../../lib/generation/layered.ts';
import { createZeroGpuBackend } from '../../../lib/generation/zerogpu.ts';
import { GenerationUnavailable, type GenerationRequest } from '../../../lib/generation/types.ts';

export const runtime = 'nodejs';
/** Generation runs to 45s per layer; the route needs room for both. */
export const maxDuration = 120;

const DEFAULT_DURATION_SEC = 60;
const MAX_LYRICS_CHARS = 4000;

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

export async function POST(request: Request) {
  let body: Body;
  try {
    body = (await request.json()) as Body;
  } catch {
    return NextResponse.json({ error: 'Expected a JSON body.' }, { status: 400 });
  }

  const slug = text(body.rhythm, 64);
  const family = SEED_TAXONOMY.find((entry) => entry.slug === slug) ?? null;

  // A measured profile is a complete brief on its own: it carries a tempo, a
  // meter and possibly a name. Requiring a family alongside it would refuse the
  // one case the analyser exists to serve — an uploaded groove the taxonomy has
  // no name for, which is the COMMON outcome, not an edge case.
  const measured = parseMeasured(body.profile);
  if (!family && !measured) {
    return NextResponse.json(
      { error: 'Choose a rhythm or upload one to measure.' },
      { status: 400 },
    );
  }

  const language = text(body.language, 16) || 'en';
  if (!ACE_STEP_VOCAL_LANGUAGES.includes(language as never)) {
    return NextResponse.json({ error: `Unsupported language: ${language}` }, { status: 400 });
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
  const named = measured?.label
    ? (SEED_TAXONOMY.find((entry) => entry.slug === measured.label) ?? null)
    : null;
  const describing = named ?? family;

  const [low, high] = describing?.typicalTempoRange ?? [0, 0];
  const caption = captionFrom(
    {
      // Not the tempo the studio displays, and that is deliberate.
      // RhythmProfile.tempoBpm is a measurement and stays one on screen; a beat
      // tracker that counted a compound bar in eighths reports 288 where the
      // music is 96, and "288 bpm" in a caption briefs the generator for a song
      // nobody asked for. usableTempo resolves that octave against the family's
      // typical range where a family is named, and against a generic plausible
      // one where none is. The screen and the caption then disagree, which is
      // the point: one reports what was measured, the other what to generate.
      tempoBpm: measured
        ? usableTempo(measured.tempoBpm, describing?.typicalTempoRange ?? null)
        : Math.round((low + high) / 2),
      meter: measured?.meter ?? describing?.typicalMeter ?? '4/4',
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

  const live = createZeroGpuBackend({
    spaceUrl: process.env['MIXZEN_SPACE_URL'],
    token: process.env['HF_TOKEN'],
  });
  const cache = createCacheBackend();

  // Demo mode puts the cache first: in a room with no usable network, waiting
  // out the live layer's budget before every single track is the failure this
  // switch exists to prevent.
  const backends = process.env['MIXZEN_DEMO_MODE'] === '1' ? [cache, live] : [live, cache];

  try {
    const track = await generateLayered(generation, backends);
    return NextResponse.json(track);
  } catch (cause) {
    if (cause instanceof GenerationUnavailable) {
      return NextResponse.json(
        {
          error: 'No generator answered.',
          attempted: cause.attempted,
        },
        { status: 503 },
      );
    }
    throw cause;
  }
}
