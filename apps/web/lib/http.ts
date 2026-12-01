import { NextResponse } from 'next/server';

import { CREATOR_HEADER } from './identity.ts';

/**
 * Which browser origins may call the studio's API routes, and the replies that
 * carry that answer.
 *
 * The Expo client's WEB target is a page served from another port — 8081 in
 * development — so every call it makes is cross-origin, and the preflight is
 * where it died: OPTIONS answered 204 with no Access-Control-Allow-Origin and
 * the browser dropped the POST before sending it. Native React Native has no
 * origin on its fetch and never needed any of this. The web target exists so
 * the app can be shown in a browser when no handset is to hand.
 *
 * Never `*`, and the reason is what these routes do rather than what they
 * return: they spend a real ZeroGPU allowance, start paid video jobs, and put
 * tracks on a real marketplace. A wildcard hands all three to any page the
 * presenter happens to have open in another tab. Loopback and the private
 * ranges are the addresses a laptop and a handset on the same venue wifi
 * actually have, and no page served over the public internet can hold one.
 *
 * What this does not do is protect a route. CORS is enforced by the browser, so
 * curl and the native app reach a route whatever is listed here. Ownership is
 * checked separately (lib/identity.ts); this decides which WEB PAGES may call.
 */

/** Loopback, the RFC 1918 ranges, and the link-local block picked when DHCP fails. */
function isPrivateIpv4(host: string): boolean {
  const parts = host.split('.');
  if (parts.length !== 4) return false;
  if (!parts.every((part) => /^\d{1,3}$/.test(part) && Number(part) <= 255)) return false;

  // Defined by the length check above; Number(undefined) is NaN, which matches
  // none of the comparisons below, so a wrong answer is not reachable either way.
  const first = Number(parts[0]);
  const second = Number(parts[1]);

  if (first === 127 || first === 10) return true;
  if (first === 172 && second >= 16 && second <= 31) return true;
  if (first === 192 && second === 168) return true;
  return first === 169 && second === 254;
}

/** URL.hostname keeps IPv6 in its brackets: `[::1]`, `[fd3a::1]`. */
function isPrivateIpv6(host: string): boolean {
  if (!host.startsWith('[') || !host.endsWith(']')) return false;

  // fc00::/7 is IPv6's answer to RFC 1918: routable inside one network and
  // nowhere else. Everything else in global scope can be reached from outside.
  // Four digits exactly, because a group whose first byte is fc or fd has no
  // leading zero to drop — `fc::1` looks like this range and is not in it.
  const address = host.slice(1, -1);
  return address === '::1' || /^f[cd][0-9a-f]{2}:/.test(address);
}

export function isLocalOrigin(origin: string): boolean {
  let url: URL;
  try {
    url = new URL(origin);
  } catch {
    // Covers the literal `null` a sandboxed iframe or a file:// page sends,
    // along with anything else that is not a serialised origin.
    return false;
  }

  if (url.protocol !== 'http:' && url.protocol !== 'https:') return false;

  const host = url.hostname.toLowerCase();
  if (host === 'localhost' || host.endsWith('.localhost')) return true;
  return isPrivateIpv4(host) || isPrivateIpv6(host);
}

export function corsHeaders(request: Request): Record<string, string> {
  // Set even when the origin is refused. The answer depends on the Origin
  // header, so a cache that stored the header-less one would go on serving it
  // to an origin this route does allow.
  const headers: Record<string, string> = { vary: 'Origin' };

  const origin = request.headers.get('origin');
  if (origin !== null && isLocalOrigin(origin)) {
    headers['access-control-allow-origin'] = origin;
    // The web target authenticates with the creator cookie, which a
    // cross-origin fetch only sends when credentials are allowed.
    headers['access-control-allow-credentials'] = 'true';
  }

  return headers;
}

/** A JSON answer with the CORS headers the browser needs to read it. */
export function reply(
  request: Request,
  body: unknown,
  status = 200,
  extra: Record<string, string> = {},
): NextResponse {
  return NextResponse.json(body, { status, headers: { ...corsHeaders(request), ...extra } });
}

/**
 * The preflight.
 *
 * A refused origin gets the same 204 without the allow header rather than a
 * 4xx. The browser is what enforces this and it names a blocked preflight
 * precisely; a 403 from here would read in the console as the studio being
 * broken, which is the wrong thing to debug on the day.
 */
export function preflight(request: Request, methods: string): NextResponse {
  return new NextResponse(null, {
    status: 204,
    headers: {
      ...corsHeaders(request),
      'access-control-allow-methods': `${methods}, OPTIONS`,
      // `content-type: application/json` is not a safelisted value, which is
      // why there is a preflight at all; the other two carry identity and
      // idempotency for the mobile client.
      'access-control-allow-headers': `content-type, ${CREATOR_HEADER}, idempotency-key`,
      // Ten minutes: one demonstration preflights once, and a change to the
      // list above is not stuck in somebody's browser for the rest of the day.
      'access-control-max-age': '600',
    },
  });
}

/** Read a JSON object body, or null when there is none or it is not an object. */
export async function jsonObject(request: Request): Promise<Record<string, unknown> | null> {
  try {
    const body: unknown = await request.json();
    return typeof body === 'object' && body !== null && !Array.isArray(body)
      ? (body as Record<string, unknown>)
      : null;
  } catch {
    return null;
  }
}

/** A stable key for rate limiting: the creator when known, else the client address. */
export function clientKey(request: Request, creatorId: string | null): string {
  if (creatorId) return `creator:${creatorId}`;
  const forwarded = request.headers.get('x-forwarded-for')?.split(',')[0]?.trim();
  return `ip:${forwarded || request.headers.get('x-real-ip') || 'local'}`;
}
