import { API_TARGET } from './config.ts';
import { creatorHeaders } from './session.ts';

/**
 * The one API this app calls, and the shape it answers with.
 *
 * GeneratedTrack and Provenance are declared here rather than imported, because
 * they live in apps/web/lib/generation/types.ts and apps/web is a sibling
 * application, not a dependency. That means these are a copy of a wire contract
 * and can drift from it. Only the fields this app actually shows are declared,
 * and every one of them is checked at runtime below rather than asserted — a
 * base URL pointing at the wrong host answers 200 with somebody else's page,
 * and a cast would turn that into a crash three components later.
 */

/** Which layer produced the track. Always surfaced to the user. */
export type Layer = 'live' | 'cache';

export interface Provenance {
  layer: Layer;
  backend: string;
  /** ISO 8601. For a cached track this is when it was generated, not now. */
  generatedAt: string;
  caption: string;
  model?: string;
  seed?: number;
}

export interface GeneratedTrack {
  /** Absolute by the time it leaves this module. See `absoluteAudioUrl`. */
  audioUrl: string;
  durationSec: number;
  provenance: Provenance;
  /** The studio's record of this song; what a music video or a listing is made from. */
  songId?: string;
  /** True when the studio kept a copy of the audio, which both need. */
  audioStored?: boolean;
}

export interface SongRequest {
  title: string;
  prompt: string;
  lyrics: string;
  language: string;
  /** A taxonomy slug. The menu is the only thing that drives generation here. */
  rhythm: string;
}

/**
 * The route's own ceiling is 300 seconds and it reports its own failures well.
 * Giving up first would replace "no generator answered, these were tried" with
 * "the request timed out", which says strictly less. This budget exists only so
 * that a server which never answers at all does not hang the screen forever.
 */
const REQUEST_BUDGET_MS = 310_000;

/** Thrown for anything the user can act on. The message is shown verbatim. */
export class RequestFailed extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'RequestFailed';
  }
}

/**
 * A cached track's audioUrl is a path this app does not serve.
 *
 * The live layer returns an absolute URL to the ACE-Step Space; the cache layer
 * returns "/cache/<name>.mp3", which is served by the Next.js app. In a browser
 * on that same origin the path resolves itself. Here there is no origin to
 * resolve against, so the studio's address is it — and getting this wrong means
 * the fallback library, the thing that makes the demo survive a bad network,
 * silently fails to play.
 */
export function absoluteAudioUrl(audioUrl: string, baseUrl: string): string {
  return /^https?:\/\//i.test(audioUrl) ? audioUrl : `${baseUrl}${audioUrl}`;
}

function asRecord(value: unknown): Record<string, unknown> | null {
  return typeof value === 'object' && value !== null ? (value as Record<string, unknown>) : null;
}

function asString(source: Record<string, unknown>, key: string): string | null {
  const value = source[key];
  return typeof value === 'string' ? value : null;
}

function asFiniteNumber(source: Record<string, unknown>, key: string): number | null {
  const value = source[key];
  return typeof value === 'number' && Number.isFinite(value) ? value : null;
}

function parseTrack(body: unknown, baseUrl: string): GeneratedTrack | null {
  const track = asRecord(body);
  if (track === null) return null;

  const audioUrl = asString(track, 'audioUrl');
  const durationSec = asFiniteNumber(track, 'durationSec');
  const provenance = asRecord(track['provenance']);
  if (audioUrl === null || durationSec === null || provenance === null) return null;

  const layer = asString(provenance, 'layer');
  const backend = asString(provenance, 'backend');
  const generatedAt = asString(provenance, 'generatedAt');
  const caption = asString(provenance, 'caption');
  if (layer !== 'live' && layer !== 'cache') return null;
  if (backend === null || generatedAt === null || caption === null) return null;

  const model = asString(provenance, 'model');
  const seed = asFiniteNumber(provenance, 'seed');
  const songId = asString(track, 'songId');

  return {
    audioUrl: absoluteAudioUrl(audioUrl, baseUrl),
    durationSec,
    provenance: {
      layer,
      backend,
      generatedAt,
      caption,
      ...(model === null ? {} : { model }),
      ...(seed === null ? {} : { seed }),
    },
    ...(songId === null ? {} : { songId }),
    audioStored: track['audioStored'] === true,
  };
}

/**
 * What a response that is not a track is saying.
 *
 * The route answers 400 with a sentence for a bad request and 503 with
 * `{ error, attempted, reasons }` when every generation layer refused. Both are
 * worth repeating word for word — "reasons" in particular says why each layer
 * said no, which is the difference between a spent quota, a dead wifi and a
 * style with no pre-made track. Older studios send only "attempted".
 */
async function refusal(response: Response): Promise<string> {
  const body: unknown = await response.json().catch(() => null);
  const record = asRecord(body);
  const error = record === null ? null : asString(record, 'error');

  if (error === null) {
    return `The studio answered ${response.status} instead of a track.`;
  }

  const reasons = record?.['reasons'];
  if (Array.isArray(reasons) && reasons.length > 0) {
    return `${error} ${reasons.filter((r) => typeof r === 'string').join('. ')}.`;
  }
  const attempted = record?.['attempted'];
  if (Array.isArray(attempted) && attempted.length > 0) {
    return `${error} Tried: ${attempted.join(', ')}.`;
  }
  return error;
}

export async function generateSong(request: SongRequest): Promise<GeneratedTrack> {
  const { baseUrl } = API_TARGET;

  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), REQUEST_BUDGET_MS);

  // The timer is cleared only once the body has been read, not once the headers
  // land. A server that sends 200 and then stalls mid-body would otherwise hang
  // the screen with no budget left watching it.
  try {
    let response: Response;
    try {
      response = await fetch(`${baseUrl}/api/songs`, {
        method: 'POST',
        // The creator header makes this song this app's, so a music video or a
        // listing can be made from it afterwards.
        headers: { 'content-type': 'application/json', ...(await creatorHeaders()) },
        // `profile` is always null: there is no upload analyser on this app, so
        // the menu is what drives generation and the caption will carry the
        // family's typical tempo and meter. Sending anything else would claim a
        // measurement nobody made.
        body: JSON.stringify({ ...request, profile: null }),
        signal: controller.signal,
      });
    } catch {
      if (controller.signal.aborted) {
        throw new RequestFailed(
          `The studio at ${baseUrl} did not answer within ${REQUEST_BUDGET_MS / 1000} seconds.`,
        );
      }
      // fetch rejects for DNS, refused connections, unreachable hosts and a
      // browser's CORS refusal alike, and React Native flattens all of them to
      // "Network request failed". The address is worth more here than the
      // reason, which the caller was never told.
      throw new RequestFailed(
        `Could not reach the studio at ${baseUrl}. Check that \`pnpm dev\` is running on that machine and that this device is on the same network.`,
      );
    }

    if (!response.ok) throw new RequestFailed(await refusal(response));

    const body: unknown = await response.json().catch(() => null);
    const track = parseTrack(body, baseUrl);
    if (track === null) {
      throw new RequestFailed(
        `${baseUrl} answered, but not with a track. Check that the address points at the mixZen studio and not at something else on that port.`,
      );
    }

    return track;
  } finally {
    clearTimeout(timer);
  }
}
