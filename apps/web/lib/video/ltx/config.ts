/**
 * LTX audio-to-video: every constant here is from the provider's documentation,
 * read on 2026-11-18 (see LTX_DOCS), not from memory. If the provider changes
 * a limit or a price, this file is the one place that has to follow.
 *
 * SERVER ONLY. This module reads LTX_API_KEY. It must never be imported from a
 * client component; lib/video/ltx/server-only.test.ts enforces that.
 */

export const LTX_DOCS = {
  submit:
    'https://docs.ltx.io/api-documentation/api-reference/async-video-generation/submit-audio-to-video',
  status:
    'https://docs.ltx.io/api-documentation/api-reference/async-video-generation/get-job-status',
  pricing: 'https://docs.ltx.io/pricing',
  checkedOn: '2026-11-18',
} as const;

export const LTX_MODELS = ['ltx-2-5-fast', 'ltx-2-5-pro'] as const;
export type LtxModel = (typeof LTX_MODELS)[number];

/** Landscape sizes per tier, as the docs list them (WIDTHxHEIGHT). */
export const LTX_RESOLUTIONS = {
  '720p': '1280x720',
  '1080p': '1920x1080',
  '1440p': '2560x1440',
  '4k': '3840x2160',
} as const;
export type ResolutionTier = keyof typeof LTX_RESOLUTIONS;

export const LTX_FPS = [24, 25, 48, 50] as const;

/** "its duration must be at least 2 seconds" — the submit endpoint. */
export const MIN_SEGMENT_SEC = 2;

/** Default concurrency: "default 2 running jobs" per organisation. */
export const DEFAULT_CONCURRENCY = 2;

/** "We recommend waiting at least 5 seconds between polls." */
export const POLL_INTERVAL_MS = 5_000;

/** Data-URI audio cap: "Data URI audio 15 MB encoded". */
export const MAX_DATA_URI_BYTES = 15 * 1024 * 1024;

export function tierOf(resolution: string): ResolutionTier | null {
  const match = /^(\d{3,4})x(\d{3,4})$/.exec(resolution);
  if (!match) return null;
  const short = Math.min(Number(match[1]), Number(match[2]));
  if (short === 720) return '720p';
  if (short === 1080) return '1080p';
  if (short === 1440) return '1440p';
  if (short === 2160) return '4k';
  return null;
}

/**
 * Longest audio one request may carry. From the submit page: ltx-2-5-fast
 * 20 s at 720p/1080p and 10 s at 1440p/4K; ltx-2-5-pro 10 s at every size.
 */
export function maxSegmentSec(model: LtxModel, tier: ResolutionTier): number {
  if (model === 'ltx-2-5-fast') return tier === '720p' || tier === '1080p' ? 20 : 10;
  return 10;
}

export interface LtxSettings {
  apiKey: string | null;
  baseUrl: string;
  model: LtxModel;
  resolution: string;
  fps: number;
  concurrency: number;
}

function isModel(value: string | undefined): value is LtxModel {
  return (LTX_MODELS as readonly string[]).includes(value ?? '');
}

/**
 * The provider settings, from the environment. Invalid values fall back to the
 * documented defaults rather than reaching the API: a typo in .env should cost
 * a sensible default, not a paid request with a field the provider rejects.
 */
export function ltxSettings(
  env: Readonly<Record<string, string | undefined>> = process.env,
): LtxSettings {
  const key = env['LTX_API_KEY']?.trim();
  const model = env['LTX_VIDEO_MODEL']?.trim();
  const resolution = env['LTX_VIDEO_RESOLUTION']?.trim() ?? '';
  const fps = Number(env['LTX_VIDEO_FPS']);
  const concurrency = Number(env['LTX_MAX_CONCURRENT']);
  const base = (env['LTX_API_BASE_URL']?.trim() || 'https://api.ltx.io').replace(/\/+$/, '');

  return {
    apiKey: key ? key : null,
    baseUrl: base.startsWith('https://') ? base : 'https://api.ltx.io',
    model: isModel(model) ? model : 'ltx-2-5-fast',
    resolution: tierOf(resolution) ? resolution : LTX_RESOLUTIONS['720p'],
    fps: (LTX_FPS as readonly number[]).includes(fps) ? fps : 24,
    concurrency:
      Number.isInteger(concurrency) && concurrency >= 1 && concurrency <= 8
        ? concurrency
        : DEFAULT_CONCURRENCY,
  };
}
