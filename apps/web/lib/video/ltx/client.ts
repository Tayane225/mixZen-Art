import { createWriteStream } from 'node:fs';
import { rm } from 'node:fs/promises';
import { Readable } from 'node:stream';
import { pipeline } from 'node:stream/promises';

/**
 * The LTX audio-to-video HTTP API, as documented (see config.ts LTX_DOCS).
 *
 *   POST {base}/v2/audio-to-video        -> 202 { id, created_at }
 *   GET  {base}/v2/audio-to-video/{id}   -> 200 { status, result?.video_url, error? }
 *
 * One request per call: the job runner owns retry and backoff policy, because
 * only it knows whether a retry would be a second paid submission.
 *
 * Two security rules live here. The API key is sent ONLY to the configured API
 * host - never to the storage URL a finished video is downloaded from, which
 * is a different host and would otherwise receive the key. And that download
 * URL, which arrives in an API response, is checked before the server fetches
 * it: HTTPS, a public host name.
 */

export type LtxErrorKind =
  | 'auth'
  | 'invalid_request'
  | 'insufficient_funds'
  | 'content_filtered'
  | 'rate_limited'
  | 'too_large'
  | 'not_found'
  | 'server'
  | 'network'
  | 'bad_response';

const RETRYABLE: ReadonlySet<LtxErrorKind> = new Set(['rate_limited', 'server', 'network']);

export class LtxError extends Error {
  readonly kind: LtxErrorKind;
  readonly retryable: boolean;
  readonly retryAfterSec: number | null;
  readonly status: number | null;

  constructor(
    kind: LtxErrorKind,
    message: string,
    options: { status?: number | null; retryAfterSec?: number | null; retryable?: boolean } = {},
  ) {
    super(message);
    this.name = 'LtxError';
    this.kind = kind;
    this.status = options.status ?? null;
    this.retryAfterSec = options.retryAfterSec ?? null;
    this.retryable = options.retryable ?? RETRYABLE.has(kind);
  }
}

/** Failed-job error types the docs mark as retryable. */
const RETRYABLE_JOB_ERRORS = new Set([
  'api_error',
  'service_unavailable_error',
  'overloaded_error',
  'request_timeout_error',
]);

const JOB_ERROR_KIND: Readonly<Record<string, LtxErrorKind>> = {
  invalid_request_error: 'invalid_request',
  insufficient_funds_error: 'insufficient_funds',
  content_filtered_error: 'content_filtered',
};

export interface SubmitRequest {
  audioUri: string;
  prompt: string;
  model: string;
  resolution: string;
  fps: number;
  imageUri?: string | null;
  cameraMotion?: string | null;
}

export type LtxStatus =
  | { status: 'pending' | 'processing'; id: string }
  | { status: 'completed'; id: string; videoUrl: string }
  | { status: 'failed'; id: string; error: LtxError };

export interface LtxClient {
  submit(request: SubmitRequest, signal?: AbortSignal): Promise<{ id: string; createdAt: string }>;
  status(id: string, signal?: AbortSignal): Promise<LtxStatus>;
  download(url: string, destination: string, maxBytes: number, signal?: AbortSignal): Promise<void>;
}

export interface LtxClientOptions {
  apiKey: string;
  baseUrl: string;
  fetch?: typeof globalThis.fetch;
  timeoutMs?: number;
}

const DEFAULT_TIMEOUT_MS = 60_000;

function retryAfter(response: Response): number | null {
  const header = response.headers.get('retry-after');
  if (header === null) return null;
  const seconds = Number(header);
  if (Number.isFinite(seconds) && seconds >= 0) return seconds;
  const date = Date.parse(header);
  return Number.isNaN(date) ? null : Math.max(0, (date - Date.now()) / 1000);
}

async function errorFrom(response: Response): Promise<LtxError> {
  const body: unknown = await response.json().catch(() => null);
  const detail =
    typeof body === 'object' && body !== null
      ? ((body as { error?: { type?: unknown; message?: unknown } }).error ?? null)
      : null;
  const message = typeof detail?.message === 'string' ? detail.message : response.statusText;
  const status = response.status;
  const kind: LtxErrorKind =
    status === 401
      ? 'auth'
      : status === 402
        ? 'insufficient_funds'
        : status === 404
          ? 'not_found'
          : status === 413
            ? 'too_large'
            : status === 429
              ? 'rate_limited'
              : status >= 500
                ? 'server'
                : 'invalid_request';
  return new LtxError(kind, `LTX answered ${status}: ${message}`, {
    status,
    retryAfterSec: retryAfter(response),
  });
}

/** HTTPS and a public host name: the only result URLs the server will fetch. */
export function isSafeDownloadUrl(value: string): boolean {
  let url: URL;
  try {
    url = new URL(value);
  } catch {
    return false;
  }
  if (url.protocol !== 'https:') return false;
  const host = url.hostname.toLowerCase();
  if (host === 'localhost' || host.endsWith('.localhost') || host.endsWith('.local')) return false;
  if (/^[\d.]+$/.test(host) || host.includes(':')) return false; // IP literals
  return host.includes('.');
}

export function createLtxClient(options: LtxClientOptions): LtxClient {
  const get = options.fetch ?? globalThis.fetch;
  const base = options.baseUrl.replace(/\/+$/, '');
  const timeout = options.timeoutMs ?? DEFAULT_TIMEOUT_MS;
  const auth = { authorization: `Bearer ${options.apiKey}` };

  async function call(path: string, init: RequestInit, signal?: AbortSignal): Promise<Response> {
    const timer = AbortSignal.timeout(timeout);
    try {
      return await get(`${base}${path}`, {
        ...init,
        signal: signal ? AbortSignal.any([signal, timer]) : timer,
      });
    } catch (cause) {
      // Never echo the request: it carries the key in a header.
      const reason = cause instanceof Error ? cause.message : String(cause);
      throw new LtxError('network', `Could not reach LTX: ${reason}`);
    }
  }

  return {
    async submit(request, signal) {
      const body: Record<string, unknown> = {
        audio_uri: request.audioUri,
        prompt: request.prompt,
        model: request.model,
        resolution: request.resolution,
        fps: request.fps,
      };
      if (request.imageUri) body['image_uri'] = request.imageUri;
      if (request.cameraMotion) body['camera_motion'] = request.cameraMotion;

      const response = await call(
        '/v2/audio-to-video',
        {
          method: 'POST',
          headers: { ...auth, 'content-type': 'application/json' },
          body: JSON.stringify(body),
        },
        signal,
      );
      if (response.status !== 202 && response.status !== 200) throw await errorFrom(response);
      const parsed = (await response.json().catch(() => null)) as {
        id?: unknown;
        created_at?: unknown;
      } | null;
      if (typeof parsed?.id !== 'string' || parsed.id === '') {
        throw new LtxError('bad_response', 'LTX accepted the job but returned no job id.');
      }
      return {
        id: parsed.id,
        createdAt: typeof parsed.created_at === 'string' ? parsed.created_at : '',
      };
    },

    async status(id, signal) {
      const response = await call(
        `/v2/audio-to-video/${encodeURIComponent(id)}`,
        { method: 'GET', headers: auth },
        signal,
      );
      if (!response.ok) throw await errorFrom(response);
      const parsed = (await response.json().catch(() => null)) as {
        status?: unknown;
        result?: { video_url?: unknown } | null;
        error?: { type?: unknown; message?: unknown } | null;
      } | null;
      const status = parsed?.status;
      if (status === 'pending' || status === 'processing') return { status, id };
      if (status === 'completed') {
        const videoUrl = parsed?.result?.video_url;
        if (typeof videoUrl !== 'string' || !isSafeDownloadUrl(videoUrl)) {
          throw new LtxError('bad_response', 'LTX reported the job complete without a usable video URL.');
        }
        return { status, id, videoUrl };
      }
      if (status === 'failed') {
        const type = typeof parsed?.error?.type === 'string' ? parsed.error.type : 'api_error';
        const message =
          typeof parsed?.error?.message === 'string' ? parsed.error.message : 'no reason given';
        return {
          status,
          id,
          error: new LtxError(JOB_ERROR_KIND[type] ?? 'server', `LTX job failed (${type}): ${message}`, {
            retryable: RETRYABLE_JOB_ERRORS.has(type),
          }),
        };
      }
      throw new LtxError('bad_response', `LTX returned an unknown job status: ${String(status)}`);
    },

    async download(url, destination, maxBytes, signal) {
      if (!isSafeDownloadUrl(url)) throw new LtxError('bad_response', 'Refused an unsafe result URL.');
      let response: Response;
      try {
        // No Authorization header here, deliberately: this is a storage host.
        response = await get(url, {
          signal: signal ? AbortSignal.any([signal, AbortSignal.timeout(timeout * 5)]) : AbortSignal.timeout(timeout * 5),
        });
      } catch (cause) {
        throw new LtxError('network', `Could not download the result: ${cause instanceof Error ? cause.message : String(cause)}`);
      }
      if (response.status === 403 || response.status === 404 || response.status === 410) {
        throw new LtxError('not_found', 'The result URL had expired before it could be downloaded.', {
          status: response.status,
          retryable: false,
        });
      }
      if (!response.ok || !response.body) {
        throw new LtxError('server', `The result download answered ${response.status}.`, {
          status: response.status,
        });
      }
      const declared = Number(response.headers.get('content-length'));
      if (Number.isFinite(declared) && declared > maxBytes) {
        throw new LtxError('too_large', 'The result video was larger than this app accepts.');
      }

      let received = 0;
      const counted = Readable.fromWeb(response.body as never).on('data', (chunk: Buffer) => {
        received += chunk.length;
        if (received > maxBytes) counted.destroy(new LtxError('too_large', 'The result video was larger than this app accepts.'));
      });
      try {
        await pipeline(counted, createWriteStream(destination));
      } catch (cause) {
        await rm(destination, { force: true });
        throw cause instanceof LtxError
          ? cause
          : new LtxError('network', `The result download broke off: ${cause instanceof Error ? cause.message : String(cause)}`);
      }
    },
  };
}
