import { describe, expect, it } from 'vitest';
import { PLAUSIBLE_TEMPO_BPM, resolveTempoOctave, usableTempo } from '#tempo.ts';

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

describe('usableTempo', () => {
  // Gnawa and afrobeat, as the taxonomy has them.
  const compound: readonly [number, number] = [90, 130];
  const afrobeat: readonly [number, number] = [95, 130];

  it('leaves a measurement the family already admits exactly as measured', () => {
    expect(usableTempo(117.3, afrobeat)).toBe(117.3);
  });

  it('folds a tripled reading toward the family it was named as', () => {
    // The analyser counts a compound bar in eighths, so a 96bpm groove is
    // reported at 288. Nothing in the family's range admits that.
    expect(usableTempo(288, compound)).toBeCloseTo(96, 10);
  });

  it('folds a tripled reading with no family, using the generic range', () => {
    expect(usableTempo(288, null)).toBeCloseTo(96, 10);
  });

  it('keeps a fast tempo that is real rather than doubled', () => {
    // Drum and bass at 174 and hardcore past 200 are tempos, not octave errors.
    expect(usableTempo(174, null)).toBe(174);
    expect(usableTempo(205, null)).toBe(205);
  });

  it('keeps a slow tempo, since slow is not evidence of a half-time reading', () => {
    // Reggae one-drop really is 60, and its own family says so.
    expect(usableTempo(60, [60, 95])).toBe(60);
    expect(usableTempo(60, null)).toBe(60);
  });

  it('falls back to the generic range when the family cannot be reached', () => {
    // 600 against afrobeat resolves to 200, which afrobeat still rejects but
    // the generic range admits, so 200 is used.
    //
    // This was written the other way first — keep 600, let the consumer refuse
    // it. Both are defensible for 600, which is garbage either way. What
    // settles it is 288 against amapiano: 288 is a reading this analyser
    // actually produced, neither 96 nor 144 fits amapiano's narrow 108-120, and
    // keeping 288 captions the song at 288 and cuts the video roughly five
    // times a second. A 600 that renders plausibly is a far smaller cost than a
    // 288 that renders visibly broken, and the two cases are the same fold, so
    // they cannot be told apart by any rule that is not arbitrary.
    //
    // The measurement itself is never touched: RhythmProfile.tempoBpm still
    // reads 600 on screen. Only the figure driving a caption or a grid folds.
    expect(usableTempo(600, afrobeat)).toBe(200);
  });

  it('does not fold within a range that spans two octaves', () => {
    // Teental's typical range is 60-240. A reading of 70 inside it is a reading,
    // not a halving, even though 140 sits nearer the middle.
    expect(usableTempo(70, [60, 240])).toBe(70);
  });

  it('hands back a tempo that is not a tempo, for its caller to refuse', () => {
    expect(usableTempo(0, null)).toBe(0);
    expect(usableTempo(-4, null)).toBe(-4);
    expect(usableTempo(Number.NaN, null)).toBeNaN();
  });

  it('ignores a range that is not one instead of throwing mid-demonstration', () => {
    expect(usableTempo(288, [0, 0])).toBe(288);
    expect(usableTempo(288, [130, 90])).toBe(288);
  });

  it('spans the tempos this app names, so the generic range folds none of them', () => {
    const [low, high] = PLAUSIBLE_TEMPO_BPM;
    expect(low).toBeLessThanOrEqual(60);
    expect(high).toBeGreaterThanOrEqual(240);
  });
});

describe('usableTempo when the family range cannot be reached', () => {
  // Amapiano is 108-120. A tripled 96 reads as 288, and neither 144 nor 96
  // lands inside that narrow range — so the family fold fails.
  const AMAPIANO: readonly [number, number] = [108, 120];

  it('falls back to the generic range rather than keeping an absurd reading', () => {
    expect(usableTempo(288, AMAPIANO)).toBe(96);
  });

  it('still leaves a tempo the family admits exactly as measured', () => {
    expect(usableTempo(114, AMAPIANO)).toBe(114);
  });

  it('does not move a slow tempo that its family genuinely allows', () => {
    // Reggae one-drop really is this slow; folding it would invent a reading.
    expect(usableTempo(60, [60, 95])).toBe(60);
  });

  it('leaves the measurement alone when no octave of it is plausible at all', () => {
    // 7 bpm thirds and doubles to 3.5, 14, 21 — nothing reaches 55.
    expect(usableTempo(7, AMAPIANO)).toBe(7);
  });
});
