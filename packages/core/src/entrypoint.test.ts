import { describe, expect, it } from 'vitest';
import { VERIFICATION_THRESHOLDS } from '@repo/core';

describe('the @repo/core bare specifier', () => {
  it('resolves to the barrel, since it is the entry point Plan 1b imports from', () => {
    expect(VERIFICATION_THRESHOLDS).toBeDefined();
    expect(VERIFICATION_THRESHOLDS.grooveCosine).toBe(0.8);
  });
});
