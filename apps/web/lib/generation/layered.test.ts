import { describe, expect, it, vi } from 'vitest';

import { generateLayered } from './layered.ts';
import type { GeneratedTrack, GenerationRequest, MusicBackend } from './types.ts';
import { GenerationUnavailable } from './types.ts';

const REQUEST: GenerationRequest = {
  caption: 'amapiano, 118 bpm',
  lyrics: '[Verse]\nhello',
  language: 'en',
  durationSec: 60,
  rhythmSlug: 'amapiano',
};

function track(backend: string, layer: 'live' | 'cache'): GeneratedTrack {
  return {
    audioUrl: `/${backend}.mp3`,
    durationSec: 60,
    provenance: {
      layer,
      backend,
      generatedAt: '2026-08-28T10:00:00.000Z',
      caption: REQUEST.caption,
    },
  };
}

function working(name: string, layer: 'live' | 'cache' = 'live'): MusicBackend {
  return { name, generate: vi.fn(async () => track(name, layer)) };
}

function broken(name: string): MusicBackend {
  return {
    name,
    generate: vi.fn(async () => {
      throw new Error('backend exploded');
    }),
  };
}

function hanging(name: string): MusicBackend {
  return {
    name,
    generate: vi.fn(
      (_request, signal: AbortSignal) =>
        new Promise<GeneratedTrack>((_resolve, reject) => {
          signal.addEventListener('abort', () => reject(new Error('aborted')));
        }),
    ),
  };
}

describe('generateLayered', () => {
  it('uses the first backend that answers', async () => {
    const cache = working('cache', 'cache');
    const result = await generateLayered(REQUEST, [working('zerogpu'), cache]);

    expect(result.provenance.backend).toBe('zerogpu');
    expect(cache.generate).not.toHaveBeenCalled();
  });

  it('falls through to the next backend when one throws', async () => {
    const result = await generateLayered(REQUEST, [broken('zerogpu'), working('cache', 'cache')]);

    expect(result.provenance.backend).toBe('cache');
    expect(result.provenance.layer).toBe('cache');
  });

  it('abandons a hanging backend at its budget rather than waiting', async () => {
    const stuck = hanging('zerogpu');

    const result = await generateLayered(REQUEST, [stuck, working('cache', 'cache')], {
      budgetMs: 20,
    });

    expect(result.provenance.backend).toBe('cache');
    // The point of the budget: a slow free tier must not hold the demo hostage.
    expect(stuck.generate).toHaveBeenCalled();
  });

  it('reports every backend it tried when they all fail', async () => {
    const attempt = generateLayered(REQUEST, [broken('zerogpu'), broken('cache')]);

    await expect(attempt).rejects.toBeInstanceOf(GenerationUnavailable);
    await expect(attempt).rejects.toMatchObject({ attempted: ['zerogpu', 'cache'] });
  });

  it('preserves the cached track’s original timestamp rather than restamping it', async () => {
    const result = await generateLayered(REQUEST, [broken('zerogpu'), working('cache', 'cache')]);

    expect(result.provenance.generatedAt).toBe('2026-08-28T10:00:00.000Z');
  });

  it('refuses an empty backend list rather than failing obscurely later', async () => {
    await expect(generateLayered(REQUEST, [])).rejects.toThrow('no backends');
  });

  it('does not let a rejected backend’s abort leak into the next attempt', async () => {
    const second = working('cache', 'cache');

    await generateLayered(REQUEST, [hanging('zerogpu'), second], { budgetMs: 20 });

    const signal = (second.generate as ReturnType<typeof vi.fn>).mock.calls[0]?.[1] as AbortSignal;
    expect(signal.aborted).toBe(false);
  });
});
