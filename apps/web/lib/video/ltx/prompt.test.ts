import { describe, expect, it } from 'vitest';

import { buildBrief, cameraMotionFor, segmentPrompt, type SongForVideo } from './prompt.ts';

const SONG: SongForVideo = {
  title: 'Douala After Dark',
  styleSlug: 'makossa',
  styleConfident: true,
  mood: 'warm and celebratory',
  lyrics: '[Verse]\nLa nuit tombe sur Douala\nLes cuivres brillent',
  language: 'fr',
  tempoBpm: 115,
};

describe('buildBrief', () => {
  it('draws on the rhythm tradition only when the family is confident', () => {
    const confident = buildBrief(SONG, { style: 'cultural', userPrompt: '' });
    expect(confident.appliedStyle).toBe('cultural');
    expect(confident.prompt).toContain('Makossa');

    const unsure = buildBrief({ ...SONG, styleConfident: false }, { style: 'cultural', userPrompt: '' });
    expect(unsure.appliedStyle).toBe('abstract');
    expect(unsure.fallbackReason).toMatch(/no cultural theme/i);
    expect(unsure.prompt).not.toContain('Makossa');
  });

  it('carries the title, mood, tempo and the user prompt', () => {
    const brief = buildBrief(SONG, { style: 'cinematic', userPrompt: 'rain on neon streets' });
    expect(brief.prompt).toContain('Douala After Dark');
    expect(brief.prompt).toContain('warm and celebratory');
    expect(brief.prompt).toContain('115 beats per minute');
    expect(brief.prompt).toContain('rain on neon streets');
  });

  it('tells the model not to render text, and quotes lyrics only as imagery', () => {
    const brief = buildBrief(SONG, { style: 'cinematic', userPrompt: '' });
    expect(brief.prompt).toMatch(/No on-screen text/);
    expect(brief.prompt).toContain('La nuit tombe sur Douala');
    expect(brief.prompt).not.toContain('[Verse]');
  });

  it('uses only the user prompt for a custom style, and falls back when it is empty', () => {
    expect(buildBrief(SONG, { style: 'custom', userPrompt: 'a single candle' }).prompt).toMatch(
      /^a single candle/,
    );
    const empty = buildBrief(SONG, { style: 'custom', userPrompt: '   ' });
    expect(empty.appliedStyle).toBe('cinematic');
  });

  it('stays under the provider prompt limit', () => {
    const long = buildBrief(SONG, { style: 'cinematic', userPrompt: 'x'.repeat(10_000) });
    expect(long.prompt.length).toBeLessThanOrEqual(5000);
  });
});

describe('segmentPrompt', () => {
  it('adds position and energy cues without compounding when re-derived', () => {
    const once = segmentPrompt('BRIEF', 0, 3, 'high');
    expect(once).toContain('opening');
    expect(once).toContain('loudest');
    expect(segmentPrompt('BRIEF', 0, 3, 'high')).toBe(once);
  });

  it('gives each slot a stable camera move', () => {
    expect(cameraMotionFor('cinematic', 0)).toBe(cameraMotionFor('cinematic', 4));
    expect(cameraMotionFor('custom', 0)).toBeNull();
  });
});
