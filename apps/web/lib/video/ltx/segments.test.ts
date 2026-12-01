import { describe, expect, it } from 'vitest';

import { MIN_SEGMENT_SEC } from './config.ts';
import { planSegments, SegmentPlanError } from './segments.ts';

function lengths(plan: ReturnType<typeof planSegments>): number[] {
  return plan.segments.map((s) => s.endSec - s.startSec);
}

describe('planSegments', () => {
  it('keeps a song shorter than the limit in one segment', () => {
    const plan = planSegments({ durationSec: 18, maxSegmentSec: 20 });
    expect(plan.segments).toEqual([{ index: 0, startSec: 0, endSec: 18 }]);
  });

  it('refuses audio shorter than the provider minimum', () => {
    expect(() => planSegments({ durationSec: 1.5, maxSegmentSec: 20 })).toThrow(SegmentPlanError);
  });

  it.each([
    [60, 20],
    [240, 20],
    [187.3, 10],
    [21, 20],
    [41, 20],
  ])('covers a %ss song exactly, never past %ss or under the minimum', (duration, max) => {
    const plan = planSegments({ durationSec: duration, maxSegmentSec: max, tempoBpm: 117, pulsesPerBar: 4 });
    const parts = lengths(plan);
    expect(plan.segments[0]?.startSec).toBe(0);
    expect(plan.segments.at(-1)?.endSec).toBeCloseTo(duration, 9);
    for (let i = 1; i < plan.segments.length; i += 1) {
      expect(plan.segments[i]?.startSec).toBe(plan.segments[i - 1]?.endSec);
    }
    for (const part of parts) {
      expect(part).toBeLessThanOrEqual(max + 1e-6);
      expect(part).toBeGreaterThanOrEqual(MIN_SEGMENT_SEC - 1e-6);
    }
  });

  it('cuts on bar lines when the tempo is known', () => {
    // 120 bpm in 4/4: a bar is exactly 2 s, so every cut is an even second.
    const plan = planSegments({ durationSec: 95, maxSegmentSec: 20, tempoBpm: 120, pulsesPerBar: 4 });
    expect(plan.basis).toBe('bars');
    for (const segment of plan.segments.slice(0, -1)) {
      expect(segment.endSec % 2).toBeCloseTo(0, 6);
    }
  });

  it('prefers an 8-bar phrase boundary over a later plain bar line', () => {
    // 2 s bars: inside the first 20 s window the 8-bar line is at 16 s, while
    // bar lines exist up to 20 s. The phrase wins.
    const plan = planSegments({ durationSec: 60, maxSegmentSec: 20, tempoBpm: 120, pulsesPerBar: 4 });
    expect(plan.segments[0]?.endSec).toBeCloseTo(16, 6);
  });

  it('honours a downbeat offset', () => {
    const plan = planSegments({
      durationSec: 60,
      maxSegmentSec: 20,
      tempoBpm: 120,
      pulsesPerBar: 4,
      downbeatOffsetSec: 0.5,
    });
    expect((plan.segments[0]?.endSec ?? 0) % 2).toBeCloseTo(0.5, 6);
  });

  it('splits evenly, and says so, when no tempo is known', () => {
    const plan = planSegments({ durationSec: 50, maxSegmentSec: 20 });
    expect(plan.basis).toBe('even');
    expect(lengths(plan)).toEqual([50 / 3, 50 / 3, 50 / 3].map((v) => expect.closeTo(v, 9)));
  });

  it('never leaves a tail under the minimum', () => {
    const plan = planSegments({ durationSec: 41, maxSegmentSec: 20, tempoBpm: 60, pulsesPerBar: 1 });
    expect(Math.min(...lengths(plan))).toBeGreaterThanOrEqual(MIN_SEGMENT_SEC);
  });
});
