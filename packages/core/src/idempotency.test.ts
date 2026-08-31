import { describe, expect, it } from 'vitest';
import { buildIdempotencyKey } from '#idempotency.ts';

const base = {
  type: 'compose' as const,
  ownerId: 'user-1',
  contentHash: 'abc123',
  params: { durationSec: 60, language: 'en' },
};

describe('buildIdempotencyKey', () => {
  it('is stable across calls', () => {
    expect(buildIdempotencyKey(base)).toBe(buildIdempotencyKey(base));
  });

  it('ignores key order within params', () => {
    const reordered = { ...base, params: { language: 'en', durationSec: 60 } };
    expect(buildIdempotencyKey(reordered)).toBe(buildIdempotencyKey(base));
  });

  it('changes when any parameter changes', () => {
    const changed = { ...base, params: { ...base.params, durationSec: 61 } };
    expect(buildIdempotencyKey(changed)).not.toBe(buildIdempotencyKey(base));
  });

  it('separates users with otherwise identical requests', () => {
    expect(buildIdempotencyKey({ ...base, ownerId: 'user-2' })).not.toBe(buildIdempotencyKey(base));
  });

  it('separates job types', () => {
    expect(buildIdempotencyKey({ ...base, type: 'analyze' })).not.toBe(buildIdempotencyKey(base));
  });

  it('ignores key order inside NESTED objects, not just at the top level', () => {
    const a = { ...base, params: { opts: { b: 2, a: 1 }, list: [{ y: 2, x: 1 }] } };
    const b = { ...base, params: { opts: { a: 1, b: 2 }, list: [{ x: 1, y: 2 }] } };
    expect(buildIdempotencyKey(a)).toBe(buildIdempotencyKey(b));
  });

  it('still distinguishes different nested values', () => {
    const a = { ...base, params: { opts: { a: 1 } } };
    const b = { ...base, params: { opts: { a: 2 } } };
    expect(buildIdempotencyKey(a)).not.toBe(buildIdempotencyKey(b));
  });
});
