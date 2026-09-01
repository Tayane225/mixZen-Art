import { describe, expect, it } from 'vitest';
import { evaluateScorecard, type RhythmMeasurement } from '#scorecard.ts';
import { GROOVE_FINGERPRINT_LENGTH } from '#constants.ts';

const groove = (seed: number): number[] =>
  Array.from({ length: GROOVE_FINGERPRINT_LENGTH }, (_, i) => Math.sin(i * seed) + 1);

const target: RhythmMeasurement = {
  tempoBpm: 120,
  meter: '4/4',
  downbeatOffsetMs: 0,
  grooveFingerprint: groove(0.1),
};

const like = (over: Partial<RhythmMeasurement>): RhythmMeasurement => ({ ...target, ...over });

describe('evaluateScorecard', () => {
  it('passes an identical measurement', () => {
    const card = evaluateScorecard(target, like({}));
    expect(card.passed).toBe(true);
    expect(card.tempoDeltaBpm).toBe(0);
    expect(card.meterMatch).toBe(true);
    expect(card.grooveCosine).toBeCloseTo(1, 10);
  });

  it('stores a SIGNED tempo delta but gates on its magnitude', () => {
    const card = evaluateScorecard(target, like({ tempoBpm: 118.5 }));
    expect(card.tempoDeltaBpm).toBeCloseTo(-1.5, 10);
    expect(card.passed).toBe(true);
  });

  it('passes exactly at the tempo threshold', () => {
    expect(evaluateScorecard(target, like({ tempoBpm: 122 })).passed).toBe(true);
  });

  it('fails just beyond the tempo threshold', () => {
    expect(evaluateScorecard(target, like({ tempoBpm: 122.01 })).passed).toBe(false);
  });

  it('resolves a half-time reading before judging tempo', () => {
    const card = evaluateScorecard(target, like({ tempoBpm: 60 }));
    expect(card.tempoDeltaBpm).toBe(0);
    expect(card.passed).toBe(true);
  });

  it('reports downbeat phase unsigned', () => {
    const card = evaluateScorecard(target, like({ downbeatOffsetMs: -20 }));
    expect(card.downbeatPhaseMs).toBe(20);
    expect(card.passed).toBe(true);
  });

  it('passes exactly at the downbeat threshold and fails beyond it', () => {
    expect(evaluateScorecard(target, like({ downbeatOffsetMs: 30 })).passed).toBe(true);
    expect(evaluateScorecard(target, like({ downbeatOffsetMs: 30.01 })).passed).toBe(false);
  });

  it('fails on a meter mismatch even when everything else is perfect', () => {
    const card = evaluateScorecard(target, like({ meter: '6/8' }));
    expect(card.meterMatch).toBe(false);
    expect(card.passed).toBe(false);
  });

  it('fails when the groove diverges', () => {
    const card = evaluateScorecard(target, like({ grooveFingerprint: groove(1.7) }));
    expect(card.grooveCosine).toBeLessThan(0.8);
    expect(card.passed).toBe(false);
  });

  it('passes when the groove cosine sits exactly at the 0.80 gate', () => {
    // grooveCosine >= 0.80 is the gate deciding whether a generated song ships.
    // Tempo has a 122 / 122.01 pair and downbeat a 30 / 30.01 pair guarding
    // their thresholds; this is that pair for groove cosine. Built
    // arithmetically, not by search: two unit vectors in the plane spanned by
    // two basis directions at the exact 3-4-5 angle (0.8^2 + 0.6^2 = 1), padded
    // to GROOVE_FINGERPRINT_LENGTH. A `>=` to `>` regression at exactly 0.80
    // would flip this test from passing to failing.
    const basis = (first: number, second: number): number[] => [
      first,
      second,
      ...Array(GROOVE_FINGERPRINT_LENGTH - 2).fill(0),
    ];
    const onAxis = like({ grooveFingerprint: basis(1, 0) });
    const atGate = like({ grooveFingerprint: basis(0.8, 0.6) });

    const card = evaluateScorecard(onAxis, atGate);
    expect(card.grooveCosine).toBe(0.8);
    expect(card.passed).toBe(true);
  });

  it('fails when the groove cosine falls just short of the 0.80 gate', () => {
    const basis = (first: number, second: number): number[] => [
      first,
      second,
      ...Array(GROOVE_FINGERPRINT_LENGTH - 2).fill(0),
    ];
    const onAxis = like({ grooveFingerprint: basis(1, 0) });
    const justShort = like({ grooveFingerprint: basis(0.79, Math.sqrt(1 - 0.79 ** 2)) });

    const card = evaluateScorecard(onAxis, justShort);
    expect(card.grooveCosine).toBeLessThan(0.8);
    expect(card.passed).toBe(false);
  });

  it('throws when a fingerprint is the wrong length', () => {
    expect(() => evaluateScorecard(target, like({ grooveFingerprint: [1, 2, 3] }))).toThrow(
      'fingerprint length',
    );
  });

  it('throws when the TARGET fingerprint is the wrong length', () => {
    const shortTarget = { ...target, grooveFingerprint: [1, 2, 3] };
    expect(() => evaluateScorecard(shortTarget, like({}))).toThrow('target fingerprint length');
  });
});
