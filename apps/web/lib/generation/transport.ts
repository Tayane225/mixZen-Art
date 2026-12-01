/**
 * The parts of talking to a Gradio Space that do not depend on which Space.
 *
 * Both live backends queue a job, read a server-sent event stream, and face the
 * same two kinds of failure: a machine that briefly cannot reach the Space at
 * all, and a Space that answers "no" in its own words. Those are handled once
 * here rather than twice, so a fix to one cannot drift from the other.
 */

/**
 * A connect timeout or a dropped DNS lookup says nothing about the Space's
 * willingness to work. The machine this runs on has shown both for a few
 * seconds at a time, and one of them used to end a live request before the
 * Space was ever asked. These are worth one more attempt; an HTTP refusal is
 * not, and must reach the user with its real reason.
 */
const TRANSIENT_NETWORK_CODES = new Set([
  'UND_ERR_CONNECT_TIMEOUT',
  'UND_ERR_HEADERS_TIMEOUT',
  'UND_ERR_BODY_TIMEOUT',
  'UND_ERR_SOCKET',
  'ECONNRESET',
  'ECONNREFUSED',
  'ENOTFOUND',
  'EAI_AGAIN',
  'ETIMEDOUT',
]);

const RETRY_DELAY_MS = 750;

function isTransient(error: unknown): boolean {
  if (!(error instanceof Error) || error.name === 'AbortError') return false;
  const code = (error as { cause?: { code?: unknown } }).cause?.code;
  return typeof code === 'string' && TRANSIENT_NETWORK_CODES.has(code);
}

/** A 502/503 from the queue is the proxy, not the Space's own refusal. */
function isGatewayStatus(status: number): boolean {
  return status === 502 || status === 503 || status === 504;
}

function pause(ms: number, signal: AbortSignal): Promise<void> {
  signal.throwIfAborted();

  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => {
      signal.removeEventListener('abort', onAbort);
      resolve();
    }, ms);
    const onAbort = () => {
      clearTimeout(timer);
      reject(signal.reason);
    };
    signal.addEventListener('abort', onAbort, { once: true });
  });
}

/**
 * One retry, not a loop: the caller's budget already has to cover the song
 * itself. A second ten-second connect timeout would leave a healthy generation
 * too little time.
 */
export async function fetchWithRetry(
  url: string,
  init: RequestInit,
  signal: AbortSignal,
  fetcher: typeof globalThis.fetch = globalThis.fetch,
): Promise<Response> {
  try {
    const first = await fetcher(url, { ...init, signal });
    if (!isGatewayStatus(first.status)) return first;
    // The gateway's page is not the Space's answer; release it before retrying.
    await first.body?.cancel();
    await pause(RETRY_DELAY_MS, signal);
  } catch (cause) {
    if (signal.aborted || !isTransient(cause)) throw cause;
    await pause(RETRY_DELAY_MS, signal);
  }

  return fetcher(url, { ...init, signal });
}

/**
 * The sentence for a Space that refused without saying why.
 *
 * ZeroGPU answers HTTP 200 with `event: error` / `data: null` when it will not
 * run the job — no code, no message. Since a spent allowance is by far the most
 * common cause, name it, but as the likely reason rather than a fact we were
 * actually told. The advice differs: with no token, a token raises the
 * allowance; with one, that account's allowance is what ran out.
 */
export function silentRefusal(authenticated: boolean): string {
  return authenticated
    ? "the Space refused the job without giving a reason, which usually means this Hugging Face account's GPU quota is spent; it refills over the following hours"
    : 'the Space refused the job without giving a reason, which usually means the free GPU quota is spent; a HuggingFace token raises it';
}

/**
 * The credentials header a Gradio client sends.
 *
 * Not `Authorization`: the official client renames it to `x-hf-authorization`,
 * which is the header the Space's proxy reads to decide whose ZeroGPU
 * allowance a job is charged to. A plain `Authorization` header is not
 * recognised, so every job is charged to the Space's owner — and a popular
 * Space's owner runs out, which then looks exactly like our own quota being
 * spent. Seen on 2026-12-01: the same request failed anonymously and answered
 * in nine seconds with this header.
 */
export function authorizationHeader(token: string | undefined): Record<string, string> {
  return token ? { 'x-hf-authorization': `Bearer ${token}` } : {};
}
