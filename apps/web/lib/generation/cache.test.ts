import { describe, expect, it } from 'vitest';

import { type CachedTrack, selectTrack, toGeneratedTrack, upsertTrack } from './cache.ts';
import type { GenerationRequest } from './types.ts';

function cached(overrides: Partial<CachedTrack> = {}): CachedTrack {
  return {
    audioUrl: '/cache/amapiano-en.mp3',
    durationSec: 60,
    rhythmSlug: 'amapiano',
    language: 'en',
    caption: 'amapiano, 112 bpm',
    generatedAt: '2026-08-28T10:00:00.000Z',
    model: 'ACE-Step',
    seed: 42,
    ...overrides,
  };
}

function request(overrides: Partial<GenerationRequest> = {}): GenerationRequest {
  return {
    caption: 'amapiano, 112 bpm',
    lyrics: '[verse]\nhello',
    language: 'en',
    durationSec: 60,
    rhythmSlug: 'amapiano',
    ...overrides,
  };
}

describe('selectTrack', () => {
  it('prefers the track matching both rhythm and language', () => {
    const wanted = cached({ language: 'sw', audioUrl: '/cache/amapiano-sw.mp3' });

    const chosen = selectTrack([cached(), wanted], request({ language: 'sw' }));

    expect(chosen?.audioUrl).toBe('/cache/amapiano-sw.mp3');
  });

  it('settles for the right rhythm in the wrong language', () => {
    const chosen = selectTrack([cached({ language: 'pt' })], request({ language: 'sw' }));

    expect(chosen?.rhythmSlug).toBe('amapiano');
  });

  it('returns nothing rather than a track from the wrong rhythm family', () => {
    const chosen = selectTrack([cached({ rhythmSlug: 'gnawa' })], request());

    expect(chosen).toBeNull();
  });

  it('matches an instrumental request to an instrumental track', () => {
    const instrumental = cached({ language: 'unknown', audioUrl: '/cache/amapiano-inst.mp3' });

    const chosen = selectTrack([cached(), instrumental], request({ lyrics: '' }));

    expect(chosen?.audioUrl).toBe('/cache/amapiano-inst.mp3');
  });

  it('does not hand a request with lyrics an instrumental when a sung track exists', () => {
    const chosen = selectTrack(
      [cached({ language: 'unknown' }), cached({ language: 'pt' })],
      request({ language: 'sw' }),
    );

    expect(chosen?.language).toBe('pt');
  });

  it('returns nothing when the cache is empty', () => {
    expect(selectTrack([], request())).toBeNull();
  });
});

describe('toGeneratedTrack', () => {
  it('marks the track as cached rather than live', () => {
    expect(toGeneratedTrack(cached()).provenance.layer).toBe('cache');
  });

  it('keeps the date the track was really generated', () => {
    expect(toGeneratedTrack(cached()).provenance.generatedAt).toBe('2026-08-28T10:00:00.000Z');
  });

  it('carries the caption that produced it, so the claim can be checked', () => {
    expect(toGeneratedTrack(cached()).provenance.caption).toBe('amapiano, 112 bpm');
  });
});

describe('upsertTrack', () => {
  it('adds a track the cache did not have', () => {
    const next = upsertTrack([cached()], cached({ rhythmSlug: 'gnawa' }));

    expect(next.map((t) => t.rhythmSlug)).toEqual(['amapiano', 'gnawa']);
  });

  it('refreshes an existing entry rather than duplicating it', () => {
    const next = upsertTrack([cached()], cached({ seed: 99 }));

    expect(next).toHaveLength(1);
    expect(next[0]?.seed).toBe(99);
  });

  it('treats the same rhythm in another language as a separate track', () => {
    const next = upsertTrack([cached()], cached({ language: 'sw' }));

    expect(next).toHaveLength(2);
  });

  it('never drops tracks it was given', () => {
    const before = [cached(), cached({ rhythmSlug: 'samba' }), cached({ rhythmSlug: 'gnawa' })];

    expect(upsertTrack(before, cached({ rhythmSlug: 'cumbia' }))).toHaveLength(4);
  });
});
