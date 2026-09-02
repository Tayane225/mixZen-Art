import { describe, expect, it } from 'vitest';
import { projectBeatGrid } from '#beatgrid.ts';

/** 120 BPM makes the period exactly 0.5s, so counts can be checked by hand. */
const AT_120 = { tempoBpm: 120, downbeatOffsetMs: 0, pulsesPerBar: 4, durationSec: 10 };

describe('projectBeatGrid', () => {
  it('places one beat per period from the start of the audio to its end', () => {
    const grid = projectBeatGrid(AT_120);

    // 0.0 to 10.0 inclusive at half-second steps.
    expect(grid.beats).toHaveLength(21);
    expect(grid.beats[0]).toBe(0);
    expect(grid.beats.at(-1)).toBe(10);
  });

  it('keeps every beat inside the audio', () => {
    const grid = projectBeatGrid({ ...AT_120, downbeatOffsetMs: 1800, durationSec: 7.3 });

    expect(grid.beats.every((at) => at >= 0 && at <= 7.3)).toBe(true);
  });

  it('marks every fourth beat in 4/4', () => {
    const grid = projectBeatGrid(AT_120);

    expect(grid.downbeats).toEqual([0, 2, 4, 6, 8, 10]);
  });

  it('marks every third beat in 3/4, from the same audio', () => {
    const grid = projectBeatGrid({ ...AT_120, pulsesPerBar: 3 });

    expect(grid.downbeats).toEqual([0, 1.5, 3, 4.5, 6, 7.5, 9]);
  });

  it('gives downbeats that are the beat floats themselves, not recomputed ones', () => {
    // A tempo whose period does not divide evenly, so a downbeat computed as
    // bar * pulsesPerBar * period would drift off the beat it belongs to.
    const grid = projectBeatGrid({
      tempoBpm: 117.3,
      downbeatOffsetMs: 137,
      pulsesPerBar: 4,
      durationSec: 20,
    });

    for (const at of grid.downbeats) expect(grid.beats).toContain(at);
    expect(grid.downbeats).toEqual(grid.beats.filter((_, index) => index % 4 === 0));
  });

  it('extends backwards so the bar before the first downbeat still has beats', () => {
    const grid = projectBeatGrid({ ...AT_120, downbeatOffsetMs: 1800 });

    expect(grid.beats.filter((at) => at < 1.8)).toHaveLength(3);
    expect(grid.beats[0]).toBeCloseTo(0.3, 10);
    expect(grid.downbeats[0]).toBe(1.8);
  });

  it('counts bars from the first downbeat, so a backwards bar starts on one too', () => {
    // Offset 2.0s at 120 BPM: four beats fit before it, and the beat four
    // places back is the downbeat of the preceding bar.
    const grid = projectBeatGrid({ ...AT_120, downbeatOffsetMs: 2000 });

    expect(grid.downbeats[0]).toBe(0);
    expect(grid.downbeats).toContain(2);
  });

  it('throws on a zero tempo, which is a caller with a bug rather than a slow song', () => {
    expect(() => projectBeatGrid({ ...AT_120, tempoBpm: 0 })).toThrow('tempoBpm must be a positive number');
  });

  it('throws on a non-finite tempo', () => {
    expect(() => projectBeatGrid({ ...AT_120, tempoBpm: Number.NaN })).toThrow('tempoBpm must be');
  });

  it('accepts 288 BPM, which this analyser has actually measured', () => {
    const grid = projectBeatGrid({ ...AT_120, tempoBpm: 288 });

    expect(grid.beats.length).toBeGreaterThan(40);
  });

  it('refuses an octave error rather than allocating a grid for it', () => {
    expect(() => projectBeatGrid({ ...AT_120, tempoBpm: 600 })).toThrow('octave error');
  });

  it('refuses a tempo so low that a beat runs for fifteen seconds', () => {
    expect(() => projectBeatGrid({ ...AT_120, tempoBpm: 4 })).toThrow('outside the 20-400');
  });

  it('throws on a duration of zero', () => {
    expect(() => projectBeatGrid({ ...AT_120, durationSec: 0 })).toThrow(
      'durationSec must be a positive number',
    );
  });

  it('throws on a duration passed in milliseconds', () => {
    expect(() => projectBeatGrid({ ...AT_120, durationSec: 60_000 })).toThrow('milliseconds');
  });

  it('throws on a bar of no beats', () => {
    expect(() => projectBeatGrid({ ...AT_120, pulsesPerBar: 0 })).toThrow('pulsesPerBar');
  });

  it('throws on a fractional bar, which has no every-nth-beat to mark', () => {
    expect(() => projectBeatGrid({ ...AT_120, pulsesPerBar: 2.5 })).toThrow('pulsesPerBar');
  });

  it('throws on a non-finite downbeat offset', () => {
    expect(() =>
      projectBeatGrid({ ...AT_120, downbeatOffsetMs: Number.POSITIVE_INFINITY }),
    ).toThrow('downbeatOffsetMs');
  });
});
