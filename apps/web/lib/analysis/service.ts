import { readAnalysisEvents } from './ndjson.ts';
import type { AnalyserState, AnalyserStatus, AnalysisEvent, AnalysisResult } from './types.ts';
import { AnalysisRejected, AnalysisUnavailable } from './types.ts';

/**
 * The client for the Python analyser.
 *
 * A sibling of lib/generation/zerogpu.ts: one file that knows the remote
 * protocol, no framework, and every failure turned into something the caller
 * can act on rather than a bare thrown Response.
 *
 * The one distinction this file exists to preserve is between "your file is the
 * problem" and "the analyser is the problem". Generation can answer the second
 * with a cached track; analysis cannot answer either with anything but the
 * truth, so the caller has to be able to tell them apart. See types.ts.
 */

const DEFAULT_BASE_URL = 'http://127.0.0.1:8001';

/**
 * The multipart field the analyser reads the upload from. Named here because
 * this constant and the Python side have to agree, and a mismatch shows up as
 * an unhelpful 422 rather than anything about audio.
 */
export const UPLOAD_FIELD = 'file';

/**
 * A readiness probe is worth nothing if it can itself hang. /readyz does no
 * work — it reports on work already in progress — so anything slower than this
 * means the process is wedged, which is exactly what the probe should report.
 */
const STATUS_TIMEOUT_MS = 2_500;

export function analyserBaseUrl(): string {
  return (process.env['RHYTHM_SERVICE_URL'] ?? DEFAULT_BASE_URL).replace(/\/+$/, '');
}

/** What /readyz sends. `status` there is `state` here — see AnalyserStatus. */
interface ReadyzBody {
  status?: unknown;
  warmupElapsedSec?: unknown;
  warmupExpectedSec?: unknown;
  busy?: unknown;
  lastAnalysisSec?: unknown;
  detail?: unknown;
}

export interface StatusOptions {
  timeoutMs?: number;
}

/**
 * Ask the analyser how it is doing.
 *
 * This never throws. A status check that throws when the thing it reports on is
 * broken has thrown away the one distinction it exists to make — the caller
 * would have to catch an exception to learn a fact the return type can already
 * express, and the obvious catch block would report "down" for a bug in this
 * file too.
 */
export async function analyserStatus(options: StatusOptions = {}): Promise<AnalyserStatus> {
  const base = analyserBaseUrl();

  let response: Response;
  try {
    response = await fetch(`${base}/readyz`, {
      signal: AbortSignal.timeout(options.timeoutMs ?? STATUS_TIMEOUT_MS),
      cache: 'no-store',
    });
  } catch (cause) {
    // Connection refused, DNS failure, timeout. All of them mean the same
    // thing to the page: nothing is listening, so do not offer an upload yet.
    return { reachable: false, state: 'down', detail: `no answer from ${base}: ${reason(cause)}` };
  }

  if (!response.ok) {
    return {
      reachable: true,
      state: 'failed',
      detail: `the analyser answered ${response.status} on its readiness check`,
    };
  }

  let body: ReadyzBody;
  try {
    body = (await response.json()) as ReadyzBody;
  } catch {
    return { reachable: true, state: 'failed', detail: 'the readiness check was not JSON' };
  }

  return toStatus(body);
}

function toStatus(body: ReadyzBody): AnalyserStatus {
  const reported = body.status;

  // Deliberately not `down`. We reached it and it said something; `down` is
  // reserved for having reached nothing at all, and blurring the two would
  // send an operator to check the network for a version mismatch.
  if (reported !== 'warming' && reported !== 'ready' && reported !== 'failed') {
    return {
      reachable: true,
      state: 'failed',
      detail: `the analyser reported a state this app does not know: ${String(reported)}`,
    };
  }

  const state: AnalyserState = reported;

  return {
    reachable: true,
    state,
    warmupElapsedSec: numeric(body.warmupElapsedSec),
    warmupExpectedSec: numeric(body.warmupExpectedSec),
    busy: typeof body.busy === 'boolean' ? body.busy : undefined,
    lastAnalysisSec: numeric(body.lastAnalysisSec),
    // The wire sends `detail: null` when there is nothing to say. Carrying that
    // through as a null would give the UI a second way to spell "nothing".
    detail: typeof body.detail === 'string' && body.detail !== '' ? body.detail : undefined,
  };
}

function numeric(value: unknown): number | undefined {
  return typeof value === 'number' && Number.isFinite(value) ? value : undefined;
}

/**
 * Analyse one file, reporting each stage as it lands.
 *
 * `onEvent` is called for every event including the terminal error, so the page
 * can show tempo at around ten seconds rather than a spinner until the end.
 * Resolves only on a `done` event: there is no partial result worth returning,
 * because half a profile would still be presented as a measurement of the
 * user's audio.
 */
export async function analyse(
  file: File,
  signal?: AbortSignal,
  onEvent?: (event: AnalysisEvent) => void,
): Promise<AnalysisResult> {
  const base = analyserBaseUrl();

  const form = new FormData();
  form.append(UPLOAD_FIELD, file, file.name);

  let response: Response;
  try {
    response = await fetch(`${base}/analyze`, { method: 'POST', body: form, signal });
  } catch (cause) {
    // A caller who aborted already knows why, and telling them the analyser is
    // down would be a diagnosis of something that never happened.
    if (signal?.aborted) throw cause;
    throw new AnalysisUnavailable(
      'down',
      `could not reach the analyser at ${base}: ${reason(cause)}`,
    );
  }

  if (!response.ok) {
    throw await refusal(response, base);
  }
  if (!response.body) {
    throw new AnalysisUnavailable('failed', 'the analyser answered with no body to read');
  }

  let result: AnalysisResult | null = null;

  try {
    for await (const event of readAnalysisEvents(response.body)) {
      onEvent?.(event);

      if (event.stage === 'error') {
        throw new AnalysisRejected(event.code, event.message);
      }
      if (event.stage === 'done') {
        result = { profile: event.profile, measurement: event.measurement };
        // `done` is the last line by contract. Waiting for a close we were
        // never promised is a way to hang the page after the work is finished.
        break;
      }
    }
  } catch (cause) {
    if (cause instanceof AnalysisRejected) throw cause;
    if (signal?.aborted) throw cause;
    throw new AnalysisUnavailable('failed', `the analyser's result stream broke: ${reason(cause)}`);
  }

  if (!result) {
    throw new AnalysisUnavailable('failed', 'the analyser closed the stream without a result');
  }

  return result;
}

/**
 * Turn a refused upload into something the operator can act on.
 *
 * `/analyze` does not always answer with a stream. While the models are still
 * loading it answers 503 with its readiness body, and when another analysis is
 * already running it answers 429. Reporting either as "the analyser answered
 * 503 instead of a result stream" is true and useless: uploading during warm-up
 * is the single likeliest mishap in a live demonstration, and the remedy —
 * wait about forty more seconds — is nothing like the remedy for a broken
 * analyser.
 */
async function refusal(response: Response, base: string): Promise<AnalysisUnavailable> {
  let body: Record<string, unknown> = {};
  try {
    body = (await response.json()) as Record<string, unknown>;
  } catch {
    // A non-JSON refusal tells us nothing beyond its status code.
  }

  if (response.status === 429) {
    const wait = Number(body['retryAfterSec'] ?? response.headers.get('retry-after') ?? 0);
    return new AnalysisUnavailable(
      'busy',
      wait > 0
        ? `the analyser is working on another file — try again in about ${Math.ceil(wait)}s`
        : 'the analyser is working on another file — try again shortly',
    );
  }

  if (response.status === 503) {
    if (body['status'] === 'failed') {
      const detail = typeof body['detail'] === 'string' ? body['detail'] : 'no reason given';
      return new AnalysisUnavailable('failed', `the analyser failed to start: ${detail}`);
    }

    const elapsed = Number(body['warmupElapsedSec'] ?? 0);
    const expected = Number(body['warmupExpectedSec'] ?? 0);
    const remaining = Math.max(0, Math.ceil(expected - elapsed));
    return new AnalysisUnavailable(
      'warming',
      remaining > 0
        ? `the analyser is still loading its models — about ${remaining}s to go`
        : 'the analyser is still loading its models',
    );
  }

  return new AnalysisUnavailable(
    'failed',
    `the analyser answered ${response.status} at ${base} instead of a result stream`,
  );
}

function reason(cause: unknown): string {
  if (!(cause instanceof Error)) return String(cause);

  // undici reports every connection failure as "fetch failed" and hides the
  // syscall error underneath. Unwrapping one level is the difference between
  // a shrug and a message that names ECONNREFUSED and the port.
  const inner: unknown = cause.cause;

  return inner instanceof Error ? `${cause.message}: ${inner.message}` : cause.message;
}
