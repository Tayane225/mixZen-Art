import { describe, expect, it } from 'vitest';
import { nextBlend } from '#blend.ts';
import { BLEND_INITIAL, BLEND_MAX, BLEND_STEP } from '#constants.ts';

describe('nextBlend', () => {
  it('raises the blend by one step', () => {
    expect(nextBlend(BLEND_INITIAL)).toBeCloseTo(BLEND_INITIAL + BLEND_STEP, 10);
  });

  it('saturates at BLEND_MAX rather than exceeding it', () => {
    expect(nextBlend(BLEND_MAX)).toBe(BLEND_MAX);
  });

  it('clamps a step that would overshoot the maximum', () => {
    expect(nextBlend(BLEND_MAX - BLEND_STEP / 2)).toBe(BLEND_MAX);
  });

  it('is monotonic and terminating across repeated application', () => {
    let v = BLEND_INITIAL;
    for (let i = 0; i < 50; i += 1) v = nextBlend(v);
    expect(v).toBe(BLEND_MAX);
  });

  it('rejects a blend outside 0..1', () => {
    expect(() => nextBlend(1.5)).toThrow('out of range');
    expect(() => nextBlend(-0.1)).toThrow('out of range');
  });
});
