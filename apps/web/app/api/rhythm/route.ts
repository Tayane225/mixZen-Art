import { analyserBaseUrl } from '../../../lib/analysis/service.ts';

/**
 * The browser's route to the analyser.
 *
 * A pipe, not a proxy with opinions. The upload goes through as a stream and
 * the NDJSON comes back unchanged, because every event in it is timed: buffering
 * the response here would collect tempo, groove and the name into one silent
 * twenty-second wait, which is precisely the wait the staged protocol exists to
 * break up.
 *
 * The analyser is not exposed to the browser directly so that it can stay bound
 * to 127.0.0.1, and so the page has one origin to talk to.
 */

export const runtime = 'nodejs';

/**
 * Analysis is 18-23 seconds once warm. This leaves room for a request that
 * arrives during the model warmup, which /readyz expects to take 75 seconds,
 * rather than cutting off the one run that had the worst luck.
 */
export const maxDuration = 120;

const NDJSON = 'application/x-ndjson';

/**
 * Node's fetch throws a TypeError when the body is a stream and this is absent.
 * It is not in the DOM lib's RequestInit, so the cast is the only way to say it.
 */
type StreamingInit = RequestInit & { duplex: 'half' };

export async function POST(request: Request) {
  const contentType = request.headers.get('content-type');

  if (!request.body || !contentType) {
    return errorLine(
      400,
      'infra_failure',
      'The upload arrived without a multipart body, so there was nothing to analyse.',
    );
  }

  const base = analyserBaseUrl();

  let upstream: Response;
  try {
    const init: StreamingInit = {
      method: 'POST',
      // Only the content type: it carries the multipart boundary, without which
      // the analyser cannot find the file. Length is deliberately left off —
      // the body is forwarded as it arrives, so it goes chunked.
      headers: { 'content-type': contentType },
      body: request.body,
      duplex: 'half',
      // Abandoning the analyser when the browser gives up frees the one worker
      // this machine has for the next attempt.
      signal: request.signal,
    };

    upstream = await fetch(`${base}/analyze`, init);
  } catch (cause) {
    // Reported in the same shape as any other failure, so the page has one way
    // to read a failed analysis rather than two.
    return errorLine(
      502,
      'infra_failure',
      `The rhythm analyser did not answer at ${base}. Start it, or check RHYTHM_SERVICE_URL.`,
      cause,
    );
  }

  return new Response(upstream.body, {
    status: upstream.status,
    headers: {
      'content-type': upstream.headers.get('content-type') ?? NDJSON,
      // Nothing here is worth storing, and a cached stream would replay one
      // file's measurements for the next upload.
      'cache-control': 'no-store',
    },
  });
}

/**
 * One NDJSON error event, formatted exactly as the analyser's own terminal
 * error line, so a client that is already parsing this stream does not need a
 * second path for failures that happen before the analyser is reached.
 */
function errorLine(status: number, code: string, message: string, cause?: unknown): Response {
  if (cause !== undefined) {
    console.error('[rhythm] could not reach the analyser:', cause);
  }

  return new Response(`${JSON.stringify({ stage: 'error', code, message })}\n`, {
    status,
    headers: { 'content-type': NDJSON, 'cache-control': 'no-store' },
  });
}
