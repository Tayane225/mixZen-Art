import { clientKey, preflight, reply } from '../../../lib/http.ts';
import { creatorCookie, identify, readCreator } from '../../../lib/identity.ts';
import { rateLimit } from '../../../lib/ratelimit.ts';

/**
 * A creator token for a client that cannot keep cookies reliably - the mobile
 * app. It sends the token back as the x-mixzen-creator header on every call.
 * A browser gets the same token as an httpOnly cookie and never reads it.
 *
 * Calling this again with a valid token returns the same identity: a client
 * that restarts keeps ownership of what it made.
 */

export const runtime = 'nodejs';

/** A phone asks once per launch; this only stops a loop minting identities. */
const SESSIONS_PER_MINUTE = 20;

export function OPTIONS(request: Request) {
  return preflight(request, 'POST');
}

export function POST(request: Request) {
  const limited = rateLimit(
    `session:${clientKey(request, readCreator(request))}`,
    SESSIONS_PER_MINUTE,
    60_000,
  );
  if (!limited.allowed) {
    return reply(request, { error: 'Too many session requests. Try again shortly.' }, 429, {
      'retry-after': String(limited.retryAfterSec),
    });
  }

  const identity = identify(request);
  return reply(request, { creatorToken: identity.token }, 200, {
    'set-cookie': creatorCookie(identity.token, request),
    'cache-control': 'no-store',
  });
}
