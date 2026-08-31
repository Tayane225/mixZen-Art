import { describe, expect, it } from 'vitest';
import { validateComposeRequest } from '#validate.ts';
import { ValidationError } from '#errors.ts';

const SELECTABLE = ['en', 'fr', 'zh'] as const;
const ok = { language: 'en', durationSec: 60 };

describe('validateComposeRequest', () => {
  it('accepts a request with only a prompt', () => {
    expect(validateComposeRequest({ ...ok, prompt: 'amapiano at dusk' }, SELECTABLE).prompt).toBe(
      'amapiano at dusk',
    );
  });

  it('accepts a request with only a title', () => {
    expect(() => validateComposeRequest({ ...ok, title: 'Nightfall' }, SELECTABLE)).not.toThrow();
  });

  it('accepts a request with only lyrics', () => {
    expect(() => validateComposeRequest({ ...ok, lyrics: '[Verse]\nhello' }, SELECTABLE)).not.toThrow();
  });

  it('accepts a request with only a rhythmId', () => {
    const id = '00000000-0000-4000-8000-000000000000';
    expect(() => validateComposeRequest({ ...ok, rhythmId: id }, SELECTABLE)).not.toThrow();
  });

  it('rejects a request with no creative input at all', () => {
    expect(() => validateComposeRequest(ok, SELECTABLE)).toThrow(/at least one/);
  });

  it('treats empty strings as absent input', () => {
    expect(() => validateComposeRequest({ ...ok, prompt: '', title: '   ' }, SELECTABLE)).toThrow(
      /at least one/,
    );
  });

  it('rejects an unsupported language rather than coercing it to English', () => {
    expect(() => validateComposeRequest({ ...ok, language: 'xx', prompt: 'hi' }, SELECTABLE)).toThrow(
      ValidationError,
    );
  });

  it('rejects a duration below the minimum', () => {
    expect(() =>
      validateComposeRequest({ ...ok, durationSec: 29, prompt: 'hi' }, SELECTABLE),
    ).toThrow(ValidationError);
  });

  it('rejects a duration above the maximum', () => {
    expect(() =>
      validateComposeRequest({ ...ok, durationSec: 241, prompt: 'hi' }, SELECTABLE),
    ).toThrow(ValidationError);
  });
});
