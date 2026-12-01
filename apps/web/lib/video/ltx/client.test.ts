import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { afterEach, beforeEach, describe, expect, it } from 'vitest';

import { createLtxClient, isSafeDownloadUrl, LtxError } from './client.ts';

interface Call {
  url: string;
  init: RequestInit;
}

function fakeFetch(answer: (call: Call) => Response): { fetch: typeof fetch; calls: Call[] } {
  const calls: Call[] = [];
  const fn = (async (input: RequestInfo | URL, init: RequestInit = {}) => {
    const call = { url: String(input), init };
    calls.push(call);
    return answer(call);
  }) as typeof fetch;
  return { fetch: fn, calls };
}

function json(body: unknown, status = 200, headers: Record<string, string> = {}): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'content-type': 'application/json', ...headers },
  });
}

const BASE = 'https://api.ltx.io';
let dir: string;

beforeEach(async () => {
  dir = await mkdtemp(join(tmpdir(), 'mixzen-ltx-'));
});

afterEach(async () => {
  await rm(dir, { recursive: true, force: true });
});

describe('submit', () => {
  it('posts the documented body to /v2/audio-to-video with a bearer key', async () => {
    const { fetch, calls } = fakeFetch(() => json({ id: 'job-1', created_at: '2026-11-18T00:00:00Z' }, 202));
    const client = createLtxClient({ apiKey: 'secret-key', baseUrl: BASE, fetch });

    const result = await client.submit({
      audioUri: 'data:audio/mpeg;base64,AAAA',
      prompt: 'a brief',
      model: 'ltx-2-5-fast',
      resolution: '1280x720',
      fps: 24,
      cameraMotion: 'dolly_in',
    });

    expect(result.id).toBe('job-1');
    expect(calls[0]?.url).toBe(`${BASE}/v2/audio-to-video`);
    expect(calls[0]?.init.method).toBe('POST');
    expect((calls[0]?.init.headers as Record<string, string>)['authorization']).toBe('Bearer secret-key');
    expect(JSON.parse(String(calls[0]?.init.body))).toEqual({
      audio_uri: 'data:audio/mpeg;base64,AAAA',
      prompt: 'a brief',
      model: 'ltx-2-5-fast',
      resolution: '1280x720',
      fps: 24,
      camera_motion: 'dolly_in',
    });
  });

  it.each([
    [401, 'auth', false],
    [413, 'too_large', false],
    [400, 'invalid_request', false],
    [500, 'server', true],
  ] as const)('maps HTTP %s to %s (retryable: %s)', async (status, kind, retryable) => {
    const { fetch } = fakeFetch(() =>
      json({ type: 'error', error: { type: 'x', message: 'nope' } }, status),
    );
    const client = createLtxClient({ apiKey: 'k', baseUrl: BASE, fetch });
    const error = await client
      .submit({ audioUri: 'a', prompt: 'p', model: 'm', resolution: 'r', fps: 24 })
      .catch((cause: unknown) => cause);
    expect(error).toBeInstanceOf(LtxError);
    expect((error as LtxError).kind).toBe(kind);
    expect((error as LtxError).retryable).toBe(retryable);
  });

  it('honours Retry-After on a 429', async () => {
    const { fetch } = fakeFetch(() =>
      json({ type: 'error', error: { type: 'rate_limit_error', message: 'queue full' } }, 429, {
        'retry-after': '7',
      }),
    );
    const client = createLtxClient({ apiKey: 'k', baseUrl: BASE, fetch });
    const error = (await client
      .submit({ audioUri: 'a', prompt: 'p', model: 'm', resolution: 'r', fps: 24 })
      .catch((cause: unknown) => cause)) as LtxError;
    expect(error.kind).toBe('rate_limited');
    expect(error.retryable).toBe(true);
    expect(error.retryAfterSec).toBe(7);
  });

  it('never puts the key in an error message', async () => {
    const fetch = (async () => {
      throw new Error('socket hang up');
    }) as unknown as typeof globalThis.fetch;
    const client = createLtxClient({ apiKey: 'super-secret', baseUrl: BASE, fetch });
    const error = (await client
      .submit({ audioUri: 'a', prompt: 'p', model: 'm', resolution: 'r', fps: 24 })
      .catch((cause: unknown) => cause)) as LtxError;
    expect(error.kind).toBe('network');
    expect(error.message).not.toContain('super-secret');
  });
});

describe('status', () => {
  it('reads pending, processing and completed', async () => {
    const answers = [
      { status: 'pending', id: 'j' },
      { status: 'processing', id: 'j' },
      { status: 'completed', id: 'j', result: { video_url: 'https://storage.example.com/v.mp4' } },
    ];
    const { fetch, calls } = fakeFetch(() => json(answers.shift()));
    const client = createLtxClient({ apiKey: 'k', baseUrl: BASE, fetch });
    expect((await client.status('j')).status).toBe('pending');
    expect((await client.status('j')).status).toBe('processing');
    expect(await client.status('j')).toEqual({
      status: 'completed',
      id: 'j',
      videoUrl: 'https://storage.example.com/v.mp4',
    });
    expect(calls[0]?.url).toBe(`${BASE}/v2/audio-to-video/j`);
  });

  it.each([
    ['content_filtered_error', 'content_filtered', false],
    ['insufficient_funds_error', 'insufficient_funds', false],
    ['overloaded_error', 'server', true],
    ['request_timeout_error', 'server', true],
  ] as const)('maps a failed job of type %s to %s (retryable: %s)', async (type, kind, retryable) => {
    const { fetch } = fakeFetch(() =>
      json({ status: 'failed', id: 'j', error: { type, message: 'why' } }),
    );
    const client = createLtxClient({ apiKey: 'k', baseUrl: BASE, fetch });
    const state = await client.status('j');
    expect(state.status).toBe('failed');
    if (state.status !== 'failed') return;
    expect(state.error.kind).toBe(kind);
    expect(state.error.retryable).toBe(retryable);
  });

  it('refuses a completed job whose result URL is not a public https address', async () => {
    const { fetch } = fakeFetch(() =>
      json({ status: 'completed', id: 'j', result: { video_url: 'http://127.0.0.1/v.mp4' } }),
    );
    const client = createLtxClient({ apiKey: 'k', baseUrl: BASE, fetch });
    await expect(client.status('j')).rejects.toBeInstanceOf(LtxError);
  });
});

describe('download', () => {
  it('fetches the result WITHOUT the API key and writes it to disk', async () => {
    const { fetch, calls } = fakeFetch(() => new Response(new Uint8Array([1, 2, 3, 4]), { status: 200 }));
    const client = createLtxClient({ apiKey: 'secret-key', baseUrl: BASE, fetch });
    const target = join(dir, 'clip.mp4');
    await client.download('https://storage.example.com/clip.mp4', target, 1000);
    expect([...(await readFile(target))]).toEqual([1, 2, 3, 4]);
    const headers = (calls[0]?.init.headers ?? {}) as Record<string, string>;
    expect(headers['authorization']).toBeUndefined();
  });

  it('reports an expired result URL as not found, not as a retryable error', async () => {
    const { fetch } = fakeFetch(() => new Response('gone', { status: 403 }));
    const client = createLtxClient({ apiKey: 'k', baseUrl: BASE, fetch });
    const error = (await client
      .download('https://storage.example.com/clip.mp4', join(dir, 'x.mp4'), 1000)
      .catch((cause: unknown) => cause)) as LtxError;
    expect(error.kind).toBe('not_found');
    expect(error.retryable).toBe(false);
  });

  it('stops a download that exceeds the size cap', async () => {
    const { fetch } = fakeFetch(() => new Response(new Uint8Array(5000), { status: 200 }));
    const client = createLtxClient({ apiKey: 'k', baseUrl: BASE, fetch });
    await expect(
      client.download('https://storage.example.com/clip.mp4', join(dir, 'big.mp4'), 100),
    ).rejects.toMatchObject({ kind: 'too_large' });
  });
});

describe('isSafeDownloadUrl', () => {
  it.each([
    ['https://storage.example.com/a.mp4', true],
    ['http://storage.example.com/a.mp4', false],
    ['https://127.0.0.1/a.mp4', false],
    ['https://localhost/a.mp4', false],
    ['https://[::1]/a.mp4', false],
    ['not a url', false],
  ])('%s -> %s', (url, safe) => {
    expect(isSafeDownloadUrl(url)).toBe(safe);
  });
});
