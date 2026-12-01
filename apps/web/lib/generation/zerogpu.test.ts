import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { afterEach, describe, expect, it, vi } from 'vitest';

import { DEFAULT_SPACE, buildPayload, createZeroGpuBackend, parseCompletion } from './zerogpu.ts';
import type { GenerationRequest } from './types.ts';

/**
 * A real response, captured from the live Space on 2026-09-01. Testing the
 * parser against invented text would only prove the parser agrees with my
 * guess about the protocol.
 */
const CAPTURED = readFileSync(
  fileURLToPath(new URL('./__fixtures__/acestep-complete.sse.txt', import.meta.url)),
  'utf8',
);

const REQUEST: GenerationRequest = {
  caption: 'amapiano, 112 bpm, log drum',
  lyrics: '[verse]\nSlow light over the water',
  language: 'en',
  durationSec: 60,
  rhythmSlug: 'amapiano',
};

describe('buildPayload', () => {
  it('sends exactly the 22 arguments the Space declares', () => {
    expect(buildPayload(REQUEST)).toHaveLength(22);
  });

  it('puts duration, prompt and lyrics in the positions the Space reads them from', () => {
    const payload = buildPayload(REQUEST);

    expect(payload[0]).toBe(60);
    expect(payload[1]).toBe('amapiano, 112 bpm, log drum');
    expect(payload[2]).toBe('[verse]\nSlow light over the water');
  });

  it('sends a longer duration unchanged instead of clamping it to sixty', () => {
    expect(buildPayload({ ...REQUEST, durationSec: 240 })[0]).toBe(240);
  });

  it('keeps the step count in position 3, where a shifted argument would corrupt it', () => {
    expect(buildPayload(REQUEST, 41)[3]).toBe(41);
  });

  it('leaves the seed unset so the Space picks one and reports it back', () => {
    expect(buildPayload(REQUEST)[8]).toBeNull();
  });
});

describe('parseCompletion', () => {
  it('finds the audio in a real captured response', () => {
    expect(parseCompletion(CAPTURED).audioUrl).toMatch(/^https:\/\/.+\.mp3$/);
  });

  it('recovers the seed the Space actually used, so a track can be reproduced', () => {
    expect(parseCompletion(CAPTURED).seed).toEqual(expect.any(Number));
  });

  it('builds an absolute URL when the Space returns only a path', () => {
    const stream = 'event: complete\ndata: [{"path": "/tmp/gradio/x/out.mp3"}, {}]\n\n';

    expect(parseCompletion(stream).audioUrl).toBe(`${DEFAULT_SPACE}/gradio_api/file=/tmp/gradio/x/out.mp3`);
  });

  it('surfaces an error event instead of reporting a missing track', () => {
    const stream = 'event: error\ndata: "GPU quota exceeded"\n\n';

    expect(() => parseCompletion(stream)).toThrow(/space reported an error/);
  });

  it('skips progress events and reads the completion that follows', () => {
    const stream = `event: generating\ndata: [null, null]\n\n${CAPTURED}`;

    expect(parseCompletion(stream).audioUrl).toContain('.mp3');
  });

  it('throws rather than returning a track when the stream is cut short', () => {
    expect(() => parseCompletion('event: generating\ndata: [null]\n\n')).toThrow(
      /ended before the track was ready/,
    );
  });

  it('throws when a completion arrives carrying no audio', () => {
    expect(() => parseCompletion('event: complete\ndata: [null, {}]\n\n')).toThrow(/no audio/);
  });

  it('suggests a token for a silent refusal only when none was sent', () => {
    const silent = 'event: error\ndata: null\n\n';

    expect(() => parseCompletion(silent)).toThrow(/a HuggingFace token raises it/);
    expect(() => parseCompletion(silent, DEFAULT_SPACE, true)).toThrow(
      /this Hugging Face account's GPU quota is spent/,
    );
    expect(() => parseCompletion(silent, DEFAULT_SPACE, true)).not.toThrow(/token raises/);
  });
});

const COMPLETE =
  'event: complete\ndata: [{"url":"https://example.test/track.mp3"},{"actual_seeds":[7]}]\n\n';

function queueResponse(eventId = 'evt-1') {
  return { ok: true, status: 200, json: async () => ({ event_id: eventId }) };
}

function streamResponse(body = COMPLETE) {
  return { ok: true, status: 200, text: async () => body };
}

function networkError(code: string) {
  return Object.assign(new TypeError('fetch failed'), { cause: { code } });
}

afterEach(() => {
  vi.unstubAllGlobals();
});

describe('the live Space client', () => {
  it('charges the job to this account rather than to the Space’s owner', async () => {
    const fetchMock = vi
      .fn()
      .mockResolvedValueOnce(queueResponse())
      .mockResolvedValueOnce(streamResponse());
    vi.stubGlobal('fetch', fetchMock);

    await createZeroGpuBackend({ token: 'hf_test' }).generate(
      REQUEST,
      new AbortController().signal,
    );

    const headers = fetchMock.mock.calls[0]?.[1]?.headers as Record<string, string>;
    expect(headers['x-hf-authorization']).toBe('Bearer hf_test');
    // Gradio renames `Authorization` away precisely because the proxy ignores
    // it; sending only that is what quietly bills the Space owner instead.
    expect(headers['Authorization']).toBeUndefined();
  });

  it('retries one transient connection failure before giving up', async () => {
    const fetchMock = vi
      .fn()
      .mockRejectedValueOnce(networkError('UND_ERR_CONNECT_TIMEOUT'))
      .mockResolvedValueOnce(queueResponse())
      .mockResolvedValueOnce(streamResponse());
    vi.stubGlobal('fetch', fetchMock);

    const track = await createZeroGpuBackend().generate(
      REQUEST,
      new AbortController().signal,
    );

    expect(track.audioUrl).toBe('https://example.test/track.mp3');
    expect(track.provenance.seed).toBe(7);
    expect(fetchMock).toHaveBeenCalledTimes(3);
  });

  it('retries a dropped result stream as well, because the job is already queued', async () => {
    const fetchMock = vi
      .fn()
      .mockResolvedValueOnce(queueResponse())
      .mockRejectedValueOnce(networkError('ECONNRESET'))
      .mockResolvedValueOnce(streamResponse());
    vi.stubGlobal('fetch', fetchMock);

    const track = await createZeroGpuBackend().generate(
      REQUEST,
      new AbortController().signal,
    );

    expect(track.audioUrl).toBe('https://example.test/track.mp3');
    expect(fetchMock).toHaveBeenCalledTimes(3);
  });

  it('does not retry a spent quota, because the answer will not change', async () => {
    const fetchMock = vi
      .fn()
      .mockResolvedValueOnce(queueResponse())
      .mockResolvedValueOnce(streamResponse('event: error\ndata: null\n\n'));
    vi.stubGlobal('fetch', fetchMock);

    await expect(
      createZeroGpuBackend().generate(REQUEST, new AbortController().signal),
    ).rejects.toThrow(/free GPU quota/);
    expect(fetchMock).toHaveBeenCalledTimes(2);
  });

  it('does not retry an HTTP refusal from the Space', async () => {
    const fetchMock = vi.fn().mockResolvedValueOnce({
      ok: false,
      status: 400,
      statusText: 'Bad Request',
    });
    vi.stubGlobal('fetch', fetchMock);

    await expect(
      createZeroGpuBackend().generate(REQUEST, new AbortController().signal),
    ).rejects.toThrow(/refused the job: 400/);
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });

  it('gives a gateway error one retry', async () => {
    const fetchMock = vi
      .fn()
      .mockResolvedValueOnce({ ok: false, status: 502, statusText: 'Bad Gateway' })
      .mockResolvedValueOnce(queueResponse())
      .mockResolvedValueOnce(streamResponse());
    vi.stubGlobal('fetch', fetchMock);

    const track = await createZeroGpuBackend().generate(
      REQUEST,
      new AbortController().signal,
    );

    expect(track.audioUrl).toBe('https://example.test/track.mp3');
    expect(fetchMock).toHaveBeenCalledTimes(3);
  });
});
