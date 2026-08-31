import { describe, expect, it } from 'vitest';
import { ACE_STEP_VOCAL_LANGUAGES, SELECTABLE_LANGUAGES } from '#languages.ts';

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
