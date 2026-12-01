import { authorizationHeader, fetchWithRetry, silentRefusal } from './transport.ts';
import type { GeneratedTrack, GenerationRequest, MusicBackend } from './types.ts';

/**
 * ACE-Step running on HuggingFace ZeroGPU, driven through the Space's Gradio
 * HTTP API.
 *
 * Every constant here was read off `GET /gradio_api/info` and confirmed with a
 * live call on 2026-09-01: a 60-second song with vocals came back in 16
 * seconds, anonymously, with no token. Anonymous jobs are charged to whoever
 * owns the Space, though, and that allowance runs out — so a token is now the
 * difference between answering and being refused, and the header it travels in
 * is documented in transport.ts.
 *
 * The protocol is two requests. POST the arguments and get an event id; GET
 * that id and read a server-sent event stream until `complete`.
 */

// The Space moved when its owners renamed the org (ACE-Step -> ACE-Music, by Nov 2026); the old address 404s.
export const DEFAULT_SPACE = 'https://ace-music-ace-step.hf.space';
const ENDPOINT = '/gradio_api/call/__call__';

/**
 * Denoising steps. Upstream defaults to 60; 27 was measured at roughly a
 * quarter of realtime for a full song, which keeps a live generation inside
 * the orchestrator's budget with headroom for a queue.
 */
export const DEFAULT_INFER_STEPS = 27;

export interface ZeroGpuOptions {
  spaceUrl?: string;
  token?: string;
  inferSteps?: number;
}

/**
 * The 22 positional arguments the Space expects, in order.
 *
 * Positional, because that is the interface Gradio publishes — there is no
 * named form. The order is load-bearing and is asserted by tests: a silent
 * shift here would send the lyrics where the step count belongs.
 */
export function buildPayload(
  request: GenerationRequest,
  inferSteps: number = DEFAULT_INFER_STEPS,
): unknown[] {
  return [
    request.durationSec, // audio_duration
    request.caption, // prompt
    request.lyrics, // lyrics — empty means instrumental
    inferSteps, // infer_step
    15.0, // guidance_scale
    'euler', // scheduler_type
    'apg', // cfg_type
    10.0, // omega_scale
    null, // manual_seeds — let the Space choose, and report what it chose
    0.5, // guidance_interval
    0.0, // guidance_interval_decay
    3.0, // min_guidance_scale
    true, // use_erg_tag
    false, // use_erg_lyric
    true, // use_erg_diffusion
    null, // oss_steps
    0.0, // guidance_scale_text
    0.0, // guidance_scale_lyric
    false, // audio2audio_enable
    0.5, // ref_audio_strength
    null, // ref_audio_input
    'none', // lora_name_or_path
  ];
}

export interface Completion {
  audioUrl: string;
  seed?: number;
}

/**
 * Pull the finished track out of the event stream.
 *
 * Written as a pure function over the raw text because this is the part most
 * likely to break when the Space is updated, and a parser that can be tested
 * against a captured stream is one that can be fixed without burning quota.
 */
export function parseCompletion(
  stream: string,
  spaceUrl: string = DEFAULT_SPACE,
  authenticated = false,
): Completion {
  const events = stream.split(/\n\n+/);

  for (const block of events) {
    const name = /^event:\s*(.+)$/m.exec(block)?.[1]?.trim();
    const payload = /^data:\s*(.*)$/m.exec(block)?.[1];
    if (!payload) continue;

    if (name === 'error') {
      // The Space answers HTTP 200 with `data: null` when it will not run the
      // job; the likely reasons and the different advice are in silentRefusal.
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

    const [file, params] = parsed as [Record<string, unknown> | null, Record<string, unknown>?];
    const url = typeof file?.url === 'string' ? file.url : null;
    const path = typeof file?.path === 'string' ? file.path : null;
    if (!url && !path) throw new Error('completion carried no audio');

    const seeds = params?.['actual_seeds'];
    const seed = Array.isArray(seeds) && typeof seeds[0] === 'number' ? seeds[0] : undefined;

    return { audioUrl: url ?? `${spaceUrl}/gradio_api/file=${path}`, seed };
  }

  throw new Error('stream ended before the track was ready');
}

export function createZeroGpuBackend(options: ZeroGpuOptions = {}): MusicBackend {
  const spaceUrl = (options.spaceUrl ?? DEFAULT_SPACE).replace(/\/+$/, '');
  const token = options.token;
  const inferSteps = options.inferSteps ?? DEFAULT_INFER_STEPS;

  const headers: Record<string, string> = {
    'Content-Type': 'application/json',
    ...authorizationHeader(token),
  };

  return {
    name: 'zerogpu',

    async generate(request: GenerationRequest, signal: AbortSignal): Promise<GeneratedTrack> {
      const queued = await fetchWithRetry(
        `${spaceUrl}${ENDPOINT}`,
        {
          method: 'POST',
          headers,
          body: JSON.stringify({ data: buildPayload(request, inferSteps) }),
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

      const { audioUrl, seed } = parseCompletion(await stream.text(), spaceUrl, Boolean(token));

      return {
        audioUrl,
        durationSec: request.durationSec,
        provenance: {
          layer: 'live',
          backend: 'zerogpu',
          generatedAt: new Date().toISOString(),
          caption: request.caption,
          model: 'ACE-Step',
          seed,
        },
      };
    },
  };
}
