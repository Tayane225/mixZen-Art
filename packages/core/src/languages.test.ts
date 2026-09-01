import { describe, expect, it } from 'vitest';
import { ACE_STEP_VOCAL_LANGUAGES, SELECTABLE_LANGUAGES, languageName } from '#languages.ts';

describe('language lists', () => {
  it('mirrors upstream exactly: 51 entries including the unknown sentinel', () => {
    expect(ACE_STEP_VOCAL_LANGUAGES).toHaveLength(51);
    expect(ACE_STEP_VOCAL_LANGUAGES).toContain('unknown');
  });

  it('offers 50 selectable languages, excluding the sentinel', () => {
    expect(SELECTABLE_LANGUAGES).toHaveLength(50);
    expect(SELECTABLE_LANGUAGES).not.toContain('unknown');
  });

  it('has no duplicates', () => {
    expect(new Set(ACE_STEP_VOCAL_LANGUAGES).size).toBe(51);
  });

  it('is a strict subset relationship', () => {
    for (const code of SELECTABLE_LANGUAGES) {
      expect(ACE_STEP_VOCAL_LANGUAGES).toContain(code);
    }
  });

  it('includes the languages the taxonomy regions imply', () => {
    for (const code of ['ar', 'fr', 'es', 'pt', 'hi', 'zh', 'sw', 'tr']) {
      expect(SELECTABLE_LANGUAGES).toContain(code);
    }
  });
});

describe('languageName', () => {
  it('names a language the user might pick', () => {
    expect(languageName('sw')).toBe('Swahili');
  });

  it('resolves the codes that are easy to get wrong', () => {
    expect(languageName('yue')).toBe('Cantonese');
    expect(languageName('ht')).toBe('Haitian Creole');
  });

  it('gives every selectable language a name that is not just its code', () => {
    const unnamed = SELECTABLE_LANGUAGES.filter((code) => languageName(code) === code);

    expect(unnamed).toEqual([]);
  });

  it('never returns the model-internal sentinel to a UI as-is', () => {
    expect(languageName('unknown')).toBe('Unknown');
  });

  it('falls back to the code rather than throwing on nonsense', () => {
    expect(languageName('not-a-language-tag')).toBe('not-a-language-tag');
  });
});
