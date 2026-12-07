import { authorizationHeader, fetchWithRetry, silentRefusal } from './transport.ts';
import type { GeneratedTrack, GenerationRequest, MusicBackend } from './types.ts';

/**
 * ACE-Step on a second, independently hosted Space.
 *
 * The canonical Space (zerogpu.ts) has been answering `event: error` / `data:
 * null` to every job since 2026-12-01, including jobs sent with a valid Pro
 * token and the header that routes the charge to us. The Space's own logs are
 * not public, so what is left is to have a second address for the same model
 * rather than a broken feature with a good explanation.
 *
 * This Space runs the same `ACEStepPipeline`, exposes a plainer six-argument
 * call, and rendered a 60-second track in nine seconds. It is a community
 * Space, so it can disappear: it is tried first because it works, and the
 * canonical Space stays behind it because that one is the project's own
 * upstream.
 *
 * Its own limits, read off `GET /config`: 10–240 seconds, 20–120 quality
 * steps. The app's 30–240 range fits inside both.
 */

export const MIRROR_SPACE = 'https://reubencf-kiku-ace-step.hf.space';
const ENDPOINT = '/gradio_api/call/generate';

/**
 * The Space's own default, and the one that measured best.
 *
 * A 40-step render saved a couple of seconds but measured duller above 2 kHz.
 * Sixty steps kept the most energy up there and, with guidance 15, the lowest
 * crest factor of the settings tried — the closest match to a commercial
 * afrobeats reference, for two seconds more work.
 */
export const DEFAULT_QUALITY_STEPS = 60;

/** Both Spaces share this; it is the pipeline's recommended guidance scale. */
export const DEFAULT_GUIDANCE = 15;

export interface MirrorOptions {
  spaceUrl?: string;
  token?: string;
  qualitySteps?: number;
  guidance?: number;
}

/**
 * The six positional arguments this Space declares, in order.
 *
 * Positional for the same reason as the other backend: Gradio publishes no
 * named form, so the order is the contract and tests assert it.
 */
export function buildPayload(
  request: GenerationRequest,
  qualitySteps: number = DEFAULT_QUALITY_STEPS,
  guidance: number = DEFAULT_GUIDANCE,
): unknown[] {
  return [
    request.caption, // prompt — the style brief
    request.lyrics, // lyrics — empty is replaced by the Space with "[inst]"
    request.durationSec, // duration, in seconds
    qualitySteps, // steps
    guidance, // guidance scale
    -1, // seed — let the Space choose; it reports none back
  ];
}

export interface Completion {
  audioUrl: string;
}

/**
 * Pull the finished track out of the event stream.
 *
 * The completion is `[status sentence, file]`, with the file carrying both a
 * `path` and a signed-looking `url`. The file is found rather than indexed:
 * the status sentence is the Space's prose to reword, and a reordering there
 * must not turn a finished song into "the Space returned no audio".
 */
export function parseCompletion(stream: string, authenticated = false): Completion {
  for (const block of stream.split(/\n\n+/)) {
    const name = /^event:\s*(.+)$/m.exec(block)?.[1]?.trim();
    const payload = /^data:\s*(.*)$/m.exec(block)?.[1];
    if (!payload) continue;

    if (name === 'error') {
      const detail = payload.trim();
      throw new Error(
        detail === '' || detail === 'null'
          ? silentRefusal(authenticated)
          : `space reported an error: ${detail.slice(0, 200)}`,
      );
    }
    if (name !== 'complete') continue;

    const parsed: unknown = JSON.parse(payload);
    if (!Array.isArray(parsed)) throw new Error('completion payload was not an array');

    for (const item of parsed) {
      if (typeof item !== 'object' || item === null) continue;
      const file = item as Record<string, unknown>;
      if (typeof file['url'] === 'string' && file['url'] !== '') {
        return { audioUrl: file['url'] };
      }
    }

    throw new Error('completion carried no audio');
  }

  throw new Error('stream ended before the track was ready');
}

export function createMirrorBackend(options: MirrorOptions = {}): MusicBackend {
  const spaceUrl = (options.spaceUrl ?? MIRROR_SPACE).replace(/\/+$/, '');
  const token = options.token;
  const qualitySteps = options.qualitySteps ?? DEFAULT_QUALITY_STEPS;
  const guidance = options.guidance ?? DEFAULT_GUIDANCE;

  const headers: Record<string, string> = {
    'Content-Type': 'application/json',
    ...authorizationHeader(token),
  };

  return {
    name: 'mirror',

    async generate(request: GenerationRequest, signal: AbortSignal): Promise<GeneratedTrack> {
      const queued = await fetchWithRetry(
        `${spaceUrl}${ENDPOINT}`,
        {
          method: 'POST',
          headers,
          body: JSON.stringify({ data: buildPayload(request, qualitySteps, guidance) }),
        },
        signal,
      );
      if (!queued.ok) {
        throw new Error(`space refused the job: ${queued.status} ${queued.statusText}`);
      }

      const { event_id: eventId } = (await queued.json()) as { event_id?: string };
      if (!eventId) throw new Error('space accepted the job but returned no event id');

      const stream = await fetchWithRetry(`${spaceUrl}${ENDPOINT}/${eventId}`, { headers }, signal);
      if (!stream.ok) {
        throw new Error(`could not read the result stream: ${stream.status}`);
      }

      const { audioUrl } = parseCompletion(await stream.text(), Boolean(token));

      return {
        audioUrl,
        durationSec: request.durationSec,
        provenance: {
          layer: 'live',
          backend: 'mirror',
          generatedAt: new Date().toISOString(),
          caption: request.caption,
          model: 'ACE-Step',
        },
      };
    },
  };
}
