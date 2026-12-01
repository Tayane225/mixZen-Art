import { describe, expect, it } from 'vitest';

import { describeReason, refusalMessage, withNothingSaved } from './refusal.ts';

describe('the refusal a person reads', () => {
  it('names each layer for what it is and keeps its reason', () => {
    expect(describeReason('zerogpu: space refused the job: 503 Service Unavailable')).toBe(
      'Live generator: Space refused the job: 503 Service Unavailable.',
    );
    expect(describeReason('cache: nothing pre-made for trap (the library has amapiano, samba)')).toBe(
      'Library: Nothing pre-made for trap (the library has amapiano, samba).',
    );
  });

  it('shows every reason after the route’s own sentence', () => {
    const message = refusalMessage(
      {
        error: 'No generator answered.',
        attempted: ['zerogpu', 'cache'],
        reasons: ['zerogpu: no answer within 45 seconds', 'cache: nothing pre-made for trap'],
      },
      'Service Unavailable',
    );
    expect(message).toBe(
      'No generator answered. Live generator: No answer within 45 seconds. Library: Nothing pre-made for trap.',
    );
  });

  it('falls back to the status text when the body is not the route’s', () => {
    expect(refusalMessage('<html>', 'Bad Gateway')).toBe('Bad Gateway.');
    expect(refusalMessage(null, '')).toBe('Generation failed.');
  });

  it('never doubles a full stop', () => {
    expect(withNothingSaved('No generator answered.')).toBe(
      'No generator answered. Nothing was charged and nothing was saved.',
    );
    expect(withNothingSaved('Too many songs at once')).toBe(
      'Too many songs at once. Nothing was charged and nothing was saved.',
    );
  });
});
