import { describe, expect, it, vi } from 'vitest';

import { generateLayered, generateLayeredWithReasons, generationBudgetMs } from './layered.ts';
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

describe('generationBudgetMs', () => {
  it('keeps the one-minute budget for a standard track', () => {
    expect(generationBudgetMs(60)).toBe(45_000);
  });

  it('gives a two-minute track twice the room', () => {
    expect(generationBudgetMs(120)).toBe(90_000);
  });

  it('does not abort a four-minute track on a one-minute budget', () => {
    expect(generationBudgetMs(240)).toBe(150_000);
  });
});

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

  it('keeps each layer’s own reason for refusing', async () => {
    const attempt = generateLayered(REQUEST, [broken('zerogpu'), broken('cache')]);

    await expect(attempt).rejects.toMatchObject({
      reasons: ['zerogpu: backend exploded', 'cache: backend exploded'],
    });
  });

  it('says a layer that ran out of time timed out, rather than how the abort surfaced', async () => {
    const stuck: MusicBackend = {
      name: 'zerogpu',
      generate: (_request, signal) =>
        new Promise((_resolve, reject) => {
          signal.addEventListener('abort', () => reject(new Error('This operation was aborted')));
        }),
    };
    const attempt = generateLayered(REQUEST, [stuck, broken('cache')], { budgetMs: 20 });

    await expect(attempt).rejects.toMatchObject({
      reasons: ['zerogpu: no answer within 20 ms', 'cache: backend exploded'],
    });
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

  it('says why the layers before the one that answered refused', async () => {
    const answered = await generateLayeredWithReasons(REQUEST, [broken('zerogpu'), working('cache', 'cache')]);

    expect(answered.track.provenance.backend).toBe('cache');
    expect(answered.skipped).toEqual(['zerogpu: backend exploded']);
  });

  it('reports nothing skipped when the first layer answers', async () => {
    const answered = await generateLayeredWithReasons(REQUEST, [working('cache', 'cache'), broken('zerogpu')]);

    expect(answered.skipped).toEqual([]);
  });

  it('stops spending time once the request’s own deadline is gone', async () => {
    const later = working('cache', 'cache');

    // The first layer eats the whole deadline, so the caller gets a reason
    // instead of a second full-budget attempt it cannot afford.
    const answered = await generateLayeredWithReasons(
      REQUEST,
      [hanging('mirror'), later],
      { budgetMs: 500, deadlineMs: 30 },
    ).catch((cause: unknown) => cause as GenerationUnavailable);

    expect(answered).toBeInstanceOf(GenerationUnavailable);
    expect(later.generate).not.toHaveBeenCalled();
    expect((answered as GenerationUnavailable).reasons[1]).toMatch(/^cache: no time left/);
  });
});
