import { createHmac, randomBytes, randomUUID, timingSafeEqual } from 'node:crypto';
import { chmodSync, existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

import { dataDir } from './db.ts';

/**
 * Who made a song: a signed creator token, not an account.
 *
 * mixZen has no sign-up and no passwords, by design - it is shown at a
 * demonstration, not operated as a service. Ownership still has to mean
 * something, because a music video costs real money and a listing is public:
 * one visitor must not be able to spend credits on, or publish, another
 * visitor's song by guessing its id.
 *
 * So the first request that creates something issues a random creator id,
 * signed with a server secret, in an httpOnly cookie (browsers) or returned
 * once from POST /api/session for the mobile client to send as a header. A
 * forged or edited token fails the signature and is ignored. The guarantee is
 * device-scoped: whoever holds the token is the creator. That is what the
 * README documents; it is not presented as user authentication.
 */

export const CREATOR_COOKIE = 'mz_creator';
export const CREATOR_HEADER = 'x-mixzen-creator';
const ONE_YEAR_SEC = 60 * 60 * 24 * 365;
const SECRET_FILE = '.secret';

let cachedSecret: Buffer | null = null;

/**
 * The HMAC key. MIXZEN_SECRET when set; otherwise a random key generated once
 * and kept in the (gitignored) data directory, so tokens survive a restart
 * without anyone having to configure anything.
 */
export function serverSecret(): Buffer {
  const configured = process.env['MIXZEN_SECRET'];
  if (configured && configured.length >= 32) return Buffer.from(configured, 'utf8');
  if (cachedSecret) return cachedSecret;

  const directory = dataDir();
  const file = join(directory, SECRET_FILE);
  if (!existsSync(file)) {
    mkdirSync(directory, { recursive: true });
    writeFileSync(file, randomBytes(32).toString('hex'), { encoding: 'utf8', flag: 'wx' });
    try {
      chmodSync(file, 0o600);
    } catch {
      // Windows ignores POSIX modes; the directory is already private to the app.
    }
  }
  cachedSecret = Buffer.from(readFileSync(file, 'utf8').trim(), 'utf8');
  return cachedSecret;
}

/** Testing seam: forget the cached key so a test can point MIXZEN_SECRET elsewhere. */
export function resetSecretForTests(): void {
  cachedSecret = null;
}

export function sign(value: string, purpose: string): string {
  return createHmac('sha256', serverSecret()).update(`${purpose}:${value}`).digest('base64url');
}

export function verify(value: string, purpose: string, signature: string): boolean {
  const expected = Buffer.from(sign(value, purpose));
  const given = Buffer.from(signature);
  return expected.length === given.length && timingSafeEqual(expected, given);
}

export function creatorToken(creatorId: string): string {
  return `${creatorId}.${sign(creatorId, 'creator')}`;
}

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;

function readToken(token: string | null | undefined): string | null {
  if (!token) return null;
  const dot = token.lastIndexOf('.');
  if (dot <= 0) return null;
  const id = token.slice(0, dot);
  if (!UUID.test(id)) return null;
  return verify(id, 'creator', token.slice(dot + 1)) ? id : null;
}

function cookieValue(header: string | null, name: string): string | null {
  if (!header) return null;
  for (const part of header.split(';')) {
    const [key, ...rest] = part.trim().split('=');
    if (key === name) return decodeURIComponent(rest.join('='));
  }
  return null;
}

/** The verified creator behind this request, or null. */
export function readCreator(request: Request): string | null {
  return (
    readToken(request.headers.get(CREATOR_HEADER)) ??
    readToken(cookieValue(request.headers.get('cookie'), CREATOR_COOKIE))
  );
}

export interface Identity {
  creatorId: string;
  token: string;
  /** True when this request had no valid token and one was just issued. */
  issued: boolean;
}

/** The request's creator, issuing a new identity when it has none. */
export function identify(request: Request): Identity {
  const existing = readCreator(request);
  if (existing) return { creatorId: existing, token: creatorToken(existing), issued: false };
  const creatorId = randomUUID();
  return { creatorId, token: creatorToken(creatorId), issued: true };
}

/** The Set-Cookie value that hands a browser its creator token. */
export function creatorCookie(token: string, request: Request): string {
  const secure = new URL(request.url).protocol === 'https:' ? '; Secure' : '';
  return `${CREATOR_COOKIE}=${encodeURIComponent(token)}; Path=/; HttpOnly; SameSite=Lax; Max-Age=${ONE_YEAR_SEC}${secure}`;
}
