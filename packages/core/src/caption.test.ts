import { describe, expect, it } from 'vitest';
import { MAX_CAPTION_CHARS, captionFrom, type CaptionSource } from '#caption.ts';

const PROFILE: CaptionSource = {
  tempoBpm: 117.6,
  meter: '4/4',
  label: 'amapiano',
  labelConfidence: 0.81,
};

describe('captionFrom', () => {
  it('names the rhythm when one was recognised', () => {
    expect(captionFrom(PROFILE)).toContain('amapiano');
  });

  it('rounds the tempo, because 117.6 reads as false precision to a text encoder', () => {
    expect(captionFrom(PROFILE)).toContain('118 bpm');
  });

  it('omits a rhythm the classifier was not confident about', () => {
    const unsure = { ...PROFILE, label: 'gnawa', labelConfidence: 0.06 };

    expect(captionFrom(unsure)).not.toContain('gnawa');
  });

  it('leads with the selected style, so a free-text prompt cannot replace it', () => {
    const caption = captionFrom(PROFILE, { prompt: 'melancholy, sparse, night drive' });

    expect(caption.startsWith('amapiano')).toBe(true);
    expect(caption.indexOf('amapiano')).toBeLessThan(caption.indexOf('melancholy'));
  });

  it('falls back to the title when there is no prompt', () => {
    expect(captionFrom(PROFILE, { title: 'Nightfall' })).toContain('Nightfall');
  });

  it('lets the prompt lead only when no style cleared the confidence floor', () => {
    const unsure = { ...PROFILE, label: 'gnawa', labelConfidence: 0.06 };

    expect(
      captionFrom(unsure, { prompt: 'melancholy, sparse, night drive' }).startsWith(
        'melancholy, sparse, night drive',
      ),
    ).toBe(true);
  });

  it('states a meter only when it is not the overwhelming default', () => {
    expect(captionFrom(PROFILE)).not.toContain('4/4');
    expect(captionFrom({ ...PROFILE, meter: '7/8' })).toContain('7/8');
  });

  it('stays within the model’s caption limit', () => {
    const caption = captionFrom(PROFILE, { prompt: 'x '.repeat(600) });

    expect(caption.length).toBeLessThanOrEqual(MAX_CAPTION_CHARS);
  });

  it('never ends on a dangling separator after truncation', () => {
    const caption = captionFrom(PROFILE, { prompt: 'y '.repeat(600) });

    expect(caption.endsWith(',')).toBe(false);
    expect(caption.trimEnd()).toBe(caption);
  });

  it('still produces something usable when nothing was recognised', () => {
    const bare: CaptionSource = { tempoBpm: 90, meter: '6/8', label: null, labelConfidence: 0 };

    const caption = captionFrom(bare);

    expect(caption).toContain('90 bpm');
    expect(caption.length).toBeGreaterThan(0);
  });
});

describe('captionFrom with a vocal language', () => {
  it('names the language the model should sing in', () => {
    expect(captionFrom(PROFILE, { language: 'sw' })).toContain('Swahili vocals');
  });

  it('says nothing about vocals when no language was given', () => {
    expect(captionFrom(PROFILE)).not.toContain('vocals');
  });

  it('keeps the style first, the mood next and the language last', () => {
    const caption = captionFrom(PROFILE, { prompt: 'warm and slow', language: 'pt' });

    expect(caption.indexOf('amapiano')).toBeLessThan(caption.indexOf('warm and slow'));
    expect(caption.indexOf('warm and slow')).toBeLessThan(caption.indexOf('Portuguese'));
  });
});
