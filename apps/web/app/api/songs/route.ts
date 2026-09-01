import { NextResponse } from 'next/server';

import { SEED_TAXONOMY } from '@repo/core/taxonomy.ts';
import { ACE_STEP_VOCAL_LANGUAGES } from '@repo/core/languages.ts';
import { captionFrom } from '@repo/core/caption.ts';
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
  const family = SEED_TAXONOMY.find((entry) => entry.slug === slug);
  if (!family) {
    return NextResponse.json({ error: `Unknown rhythm: ${slug || '(none)'}` }, { status: 400 });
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

  // Until the analyser is wired in, the family's own numbers stand in for a
  // measurement. The caption is assembled the same way either way, so swapping
  // in a real profile later changes this object and nothing else.
  const [low, high] = family.typicalTempoRange;
  const caption = captionFrom(
    {
      tempoBpm: Math.round((low + high) / 2),
      meter: family.typicalMeter,
      // The taxonomy descriptions were written to describe the SOUND, which is
      // what a text-conditioned generator can act on. A bare slug is a name;
      // this is a brief.
      label: `${family.displayName.toLowerCase()}, ${family.description.replace(/\.$/, '')}`,
      labelConfidence: 1,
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
    rhythmSlug: family.slug,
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
