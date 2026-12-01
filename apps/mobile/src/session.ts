import { API_TARGET } from './config.ts';

/**
 * Who this phone is, to the studio: a creator token, fetched once.
 *
 * The studio has no accounts. A song, its music video and its listing belong
 * to the creator token that made them, and the web app keeps that token in an
 * httpOnly cookie. A native client cannot rely on a cookie jar, and the Expo
 * web target is cross-origin, so this app asks POST /api/session for the token
 * and sends it as the x-mixzen-creator header on every call instead.
 *
 * The token is held in memory: closing the app starts a new identity, which
 * means a song made before a restart can be played but no longer extended.
 * That is stated in the README rather than hidden behind persistent storage the
 * app does not otherwise need.
 */

export const CREATOR_HEADER = 'x-mixzen-creator';

let token: string | null = null;
let pending: Promise<string> | null = null;

async function fetchToken(): Promise<string> {
  const response = await fetch(`${API_TARGET.baseUrl}/api/session`, {
    method: 'POST',
    headers: token ? { [CREATOR_HEADER]: token } : {},
  });
  const body: unknown = await response.json().catch(() => null);
  const value =
    typeof body === 'object' && body !== null ? (body as Record<string, unknown>)['creatorToken'] : null;
  if (!response.ok || typeof value !== 'string' || value === '') {
    throw new Error(`The studio at ${API_TARGET.baseUrl} did not hand out a session.`);
  }
  return value;
}

/** Headers that identify this app's creator to the studio. */
export async function creatorHeaders(): Promise<Record<string, string>> {
  if (token === null) {
    pending ??= fetchToken().finally(() => {
      pending = null;
    });
    token = await pending;
  }
  return { [CREATOR_HEADER]: token };
}
