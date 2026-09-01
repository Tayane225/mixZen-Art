import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';

import { DEFAULT_SPACE, buildPayload, parseCompletion } from './zerogpu.ts';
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
});
