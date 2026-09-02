import { NextResponse } from 'next/server';

import { RENDER_TIMEOUT_MS, renderVideo } from '../../../lib/video/render.ts';
import {
  RenderRejected,
  RenderUnavailable,
  type RenderedVideo,
  type VideoRequest,
} from '../../../lib/video/types.ts';

/**
 * The browser's route to the music video.
 *
 * Thin on purpose: lib/video/render.ts owns the renderer, the lock and every
 * refusal, and this reads a request body and turns those refusals into status
 * codes. The one judgement it makes is the one the contract puts here — saying
 * how the beat grid was arrived at.
 */

export const runtime = 'nodejs';

/**
 * The render's own limit is RENDER_TIMEOUT_MS, four minutes. This is that plus
 * room to write the profile, make the temp directory and clean both up, so the
 * route never times out first and leaves an ffmpeg running with nobody waiting
 * for it.
 */
export const maxDuration = 300;

/**
 * A render already in flight can still be running for this long, so it is what
 * a caller who was refused as busy should wait.
 */
const RETRY_AFTER_SEC = String(Math.ceil(RENDER_TIMEOUT_MS / 1000));

/** Beats per bar when the meter was never measured. See VideoRequest. */
const DEFAULT_PULSES_PER_BAR = 4;

interface Body {
  audioUrl?: unknown;
  title?: unknown;
  durationSec?: unknown;
  tempoBpm?: unknown;
  downbeatOffsetMs?: unknown;
  pulsesPerBar?: unknown;
  label?: unknown;
}

function text(value: unknown, limit: number): string {
  return typeof value === 'string' ? value.trim().slice(0, limit) : '';
}

function num(value: unknown): number | null {
  return typeof value === 'number' && Number.isFinite(value) ? value : null;
}

export async function POST(request: Request) {
  let body: Body;
  try {
    body = (await request.json()) as Body;
  } catch {
    return NextResponse.json({ error: 'Expected a JSON body.' }, { status: 400 });
  }

  const durationSec = num(body.durationSec);
  const tempoBpm = num(body.tempoBpm);

  // The two numbers with no sensible default. A tempo guessed here would be a
  // grid nobody measured, presented as one that was.
  if (durationSec === null || tempoBpm === null) {
    return NextResponse.json(
      { error: 'A video needs the length of its audio and the tempo that was measured from it.' },
      { status: 400 },
    );
  }

  const video: VideoRequest = {
    audioUrl: text(body.audioUrl, 512),
    title: text(body.title, 120),
    durationSec,
    tempoBpm,
    // No measured offset means the first downbeat is the start of the audio.
    downbeatOffsetMs: num(body.downbeatOffsetMs) ?? 0,
    pulsesPerBar: num(body.pulsesPerBar) ?? DEFAULT_PULSES_PER_BAR,
    // An empty label renders neutral, which is the honest result for a groove
    // the taxonomy has no name for.
    label: text(body.label, 64) || null,
  };

  try {
    const rendered = await renderVideo(video);

    // Written here as a literal, and never read back off the render. Every grid
    // this route can produce comes from projectBeatGrid, so 'projected' is the
    // truth today; on the day a measured grid exists this line is what has to
    // learn the difference, rather than a field that keeps saying 'projected'
    // because nobody noticed it was copied.
    const result: RenderedVideo = { ...rendered, gridSource: 'projected' };

    return NextResponse.json(result);
  } catch (cause) {
    if (cause instanceof RenderRejected) {
      return NextResponse.json({ error: cause.message }, { status: 400 });
    }

    if (cause instanceof RenderUnavailable) {
      return NextResponse.json(
        { error: cause.message },
        { status: 503, headers: { 'retry-after': RETRY_AFTER_SEC } },
      );
    }

    // Anything else is this app's bug, not the request's. It is logged in full
    // and answered in one line: a stack trace on a projector helps nobody.
    console.error('[video] render failed:', cause);
    return NextResponse.json({ error: 'The video could not be rendered.' }, { status: 500 });
  }
}
