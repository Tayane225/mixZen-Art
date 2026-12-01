import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { afterEach, beforeEach, describe, expect, it } from 'vitest';

import {
  CREATOR_COOKIE,
  CREATOR_HEADER,
  creatorCookie,
  creatorToken,
  identify,
  readCreator,
  resetSecretForTests,
} from './identity.ts';
import { signedMediaUrl, verifyMediaRequest } from './media.ts';

let dir: string;

beforeEach(async () => {
  dir = await mkdtemp(join(tmpdir(), 'mixzen-identity-'));
  process.env['MIXZEN_DATA_DIR'] = dir;
  delete process.env['MIXZEN_SECRET'];
  resetSecretForTests();
});

afterEach(async () => {
  delete process.env['MIXZEN_DATA_DIR'];
  resetSecretForTests();
  await rm(dir, { recursive: true, force: true });
});

const ID = '0f9c3a1e-5b2d-4c8e-9a7b-1d2e3f4a5b6c';

describe('creator identity', () => {
  it('reads a token it signed, from a cookie or a header', () => {
    const token = creatorToken(ID);
    const viaCookie = new Request('http://localhost/', {
      headers: { cookie: `other=1; ${CREATOR_COOKIE}=${encodeURIComponent(token)}` },
    });
    const viaHeader = new Request('http://localhost/', { headers: { [CREATOR_HEADER]: token } });
    expect(readCreator(viaCookie)).toBe(ID);
    expect(readCreator(viaHeader)).toBe(ID);
  });

  it('ignores a token whose signature was tampered with', () => {
    const token = creatorToken(ID);
    const forged = `${ID}.${token.split('.')[1]?.replace(/.$/, (c) => (c === 'A' ? 'B' : 'A'))}`;
    expect(readCreator(new Request('http://localhost/', { headers: { [CREATOR_HEADER]: forged } }))).toBeNull();
  });

  it('ignores a token for a different id', () => {
    const token = creatorToken(ID);
    const other = `11111111-2222-4333-8444-555555555555.${token.split('.')[1]}`;
    expect(readCreator(new Request('http://localhost/', { headers: { [CREATOR_HEADER]: other } }))).toBeNull();
  });

  it('issues a new identity only when the request has none', () => {
    const fresh = identify(new Request('http://localhost/'));
    expect(fresh.issued).toBe(true);
    const again = identify(new Request('http://localhost/', { headers: { [CREATOR_HEADER]: fresh.token } }));
    expect(again).toMatchObject({ issued: false, creatorId: fresh.creatorId });
  });

  it('sets an httpOnly, same-site cookie', () => {
    const cookie = creatorCookie(creatorToken(ID), new Request('http://localhost/'));
    expect(cookie).toMatch(/HttpOnly/);
    expect(cookie).toMatch(/SameSite=Lax/);
    expect(cookie).not.toMatch(/Secure/);
    expect(creatorCookie('t', new Request('https://example.com/'))).toMatch(/Secure/);
  });
});

describe('signed media URLs', () => {
  it('verifies a URL it signed, until it expires', () => {
    const now = Date.UTC(2026, 10, 18);
    const url = signedMediaUrl('/api/songs/abc/audio', 60, now);
    const request = new Request(`http://localhost${url}`);
    expect(verifyMediaRequest(request, now)).toBe(true);
    expect(verifyMediaRequest(request, now + 61_000)).toBe(false);
  });

  it('refuses a signature moved to another path', () => {
    const url = signedMediaUrl('/api/songs/abc/audio');
    const moved = url.replace('/abc/', '/xyz/');
    expect(verifyMediaRequest(new Request(`http://localhost${moved}`))).toBe(false);
  });

  it('keeps working with an extra download parameter', () => {
    const url = `${signedMediaUrl('/api/video-jobs/j/video')}&download=1`;
    expect(verifyMediaRequest(new Request(`http://localhost${url}`))).toBe(true);
  });
});
