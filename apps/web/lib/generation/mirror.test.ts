import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { afterEach, describe, expect, it, vi } from 'vitest';

import {
  buildPayload,
  createMirrorBackend,
  DEFAULT_GUIDANCE,
  DEFAULT_QUALITY_STEPS,
  MIRROR_SPACE,
  parseCompletion,
} from './mirror.ts';
import type { GenerationRequest } from './types.ts';

/**
 * A real completion, captured from the live Space on 2026-12-01. A parser
 * tested against invented text only proves it agrees with my guess about the
 * protocol.
 */
const CAPTURED = readFileSync(
  fileURLToPath(new URL('./__fixtures__/mirror-complete.sse.txt', import.meta.url)),
  'utf8',
);

const REQUEST: GenerationRequest = {
  caption: 'afrobeats, log drums, bright guitars, 104 bpm',
  lyrics: '[verse]\nLagos light on the water',
  language: 'en',
  durationSec: 60,
  rhythmSlug: 'afrobeats',
};

afterEach(() => {
  vi.unstubAllGlobals();
});

describe('the mirror payload', () => {
  it('sends exactly the six arguments the Space declares', () => {
    expect(buildPayload(REQUEST)).toHaveLength(6);
  });

  it('puts prompt, lyrics, duration, steps, guidance and seed where the Space reads them', () => {
    expect(buildPayload(REQUEST, 40, 15)).toEqual([
      'afrobeats, log drums, bright guitars, 104 bpm',
      '[verse]\nLagos light on the water',
      60,
      40,
      15,
      -1,
    ]);
  });

  it('defaults to the settings that measured closest to the reference mix', () => {
    const payload = buildPayload(REQUEST);

    // 60 steps and guidance 15 are the Space's own defaults. Measured against a
    // commercial afrobeats reference, that pair held the most energy above
    // 2 kHz and the lowest crest factor; 40 steps sounded duller.
    expect(payload[3]).toBe(60);
    expect(payload[4]).toBe(15);
    expect(payload[3]).toBe(DEFAULT_QUALITY_STEPS);
    expect(payload[4]).toBe(DEFAULT_GUIDANCE);
  });
});

describe('reading the mirror’s event stream', () => {
  it('finds the audio file in a real completion', () => {
    expect(parseCompletion(CAPTURED)).toEqual({
      audioUrl: `${MIRROR_SPACE}/gradio_api/file=/tmp/gradio/5f72c222bd5dbbf1fb86990c3b72008ffc8fc0ec5c37a85344450335f78bdd64/output_20261201170606_0.wav`,
    });
  });

  it('names the likely cause when the Space refuses without a reason', () => {
    const silent = 'event: error\ndata: null\n\n';

    expect(() => parseCompletion(silent)).toThrow(/a HuggingFace token raises it/);
    expect(() => parseCompletion(silent, true)).toThrow(/account's GPU quota is spent/);
  });

  it('keeps a reason the Space did give', () => {
    expect(() =>
      parseCompletion('event: error\ndata: {"error": "Value 1 is less than minimum value 4."}\n\n'),
    ).toThrow(/Value 1 is less than minimum value 4/);
  });

  it('refuses a completion that carries only a status sentence', () => {
    expect(() => parseCompletion('event: complete\ndata: ["Finished in 0m 5s"]\n\n')).toThrow(
      /carried no audio/,
    );
  });

  it('refuses a stream that ends before the track', () => {
    expect(() => parseCompletion('event: generating\ndata: null\n\n')).toThrow(/before the track/);
  });
});

describe('the mirror backend', () => {
  function queueResponse() {
    return { ok: true, status: 200, json: async () => ({ event_id: 'evt-1' }) };
  }

  function streamResponse(body = CAPTURED) {
    return { ok: true, status: 200, text: async () => body };
  }

  it('charges the job to this account rather than to the Space’s owner', async () => {
    const fetchMock = vi
      .fn()
      .mockResolvedValueOnce(queueResponse())
      .mockResolvedValueOnce(streamResponse());
    vi.stubGlobal('fetch', fetchMock);

    await createMirrorBackend({ token: 'hf_test' }).generate(
      REQUEST,
      new AbortController().signal,
    );

    const headers = fetchMock.mock.calls[0]?.[1]?.headers as Record<string, string>;
    expect(headers['x-hf-authorization']).toBe('Bearer hf_test');
    // The name Gradio renames away from, because the proxy ignores it and the
    // job would silently land on the Space owner's allowance.
    expect(headers['Authorization']).toBeUndefined();
  });

  it('reports the track as live, from the mirror, at the length that was asked for', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn().mockResolvedValueOnce(queueResponse()).mockResolvedValueOnce(streamResponse()),
    );

    const track = await createMirrorBackend().generate(
      { ...REQUEST, durationSec: 120 },
      new AbortController().signal,
    );

    expect(track.durationSec).toBe(120);
    expect(track.provenance).toMatchObject({
      layer: 'live',
      backend: 'mirror',
      model: 'ACE-Step',
      caption: REQUEST.caption,
    });
    expect(track.provenance.generatedAt).toMatch(/^\d{4}-\d{2}-\d{2}T/);
  });
});
