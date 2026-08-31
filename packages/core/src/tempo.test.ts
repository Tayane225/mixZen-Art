import { describe, expect, it } from 'vitest';
import { resolveTempoOctave } from '#tempo.ts';

describe('resolveTempoOctave', () => {
  it('leaves a candidate that already matches alone', () => {
    expect(resolveTempoOctave(140, 140)).toBe(140);
  });

  it('doubles a half-time detection', () => {
    expect(resolveTempoOctave(70, 140)).toBe(140);
  });

  it('halves a double-time detection', () => {
    expect(resolveTempoOctave(280, 140)).toBe(140);
  });

  it('triples a third-time detection for compound meters', () => {
    expect(resolveTempoOctave(44, 132)).toBe(132);
  });

  it('divides by three when the tracker counted triplets as beats', () => {
    expect(resolveTempoOctave(396, 132)).toBe(132);
  });

  it('uses log-space distance, not linear: 95 against 140 resolves upward to 190', () => {
    // Linear distance would pick 95 (|95-140|=45 beats |190-140|=50).
    // Log space correctly prefers the octave: |log2(190/140)| < |log2(95/140)|.
    expect(resolveTempoOctave(95, 140)).toBeCloseTo(190, 10);
  });

  it('prefers the nearer of two plausible octaves', () => {
    // 100 vs reference 96: leaving it alone (ratio 1.04) beats halving (ratio 0.52)
    expect(resolveTempoOctave(100, 96)).toBe(100);
  });

  it('does not force a match when nothing is close', () => {
    // 137 against 140 is already the best of the five candidates
    expect(resolveTempoOctave(137, 140)).toBe(137);
  });

  it('throws on a non-positive reference', () => {
    expect(() => resolveTempoOctave(120, 0)).toThrow('must be positive');
  });
});
