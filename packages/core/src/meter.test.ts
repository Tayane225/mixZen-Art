import { describe, expect, it } from 'vitest';
import { FELT_PULSES_PER_BAR, feltPulsesPerBar, meterFromPulses } from '#meter.ts';
import { Meter } from '#schemas.ts';

describe('feltPulsesPerBar', () => {
  it('counts a compound bar in its dotted pulses, not its eighths', () => {
    expect(feltPulsesPerBar('6/8')).toBe(2);
    expect(feltPulsesPerBar('9/8')).toBe(3);
    expect(feltPulsesPerBar('12/8')).toBe(4);
  });

  it('leaves a simple meter alone, where the pulse is already the beat', () => {
    expect(feltPulsesPerBar('2/4')).toBe(2);
    expect(feltPulsesPerBar('3/4')).toBe(3);
    expect(feltPulsesPerBar('4/4')).toBe(4);
  });

  it('keeps the bar whole where its groups are uneven', () => {
    // 7/8 is felt in 2+2+3 and 5/4 in 2+3. Three equal marks across a 7/8 bar
    // would land on none of those three accents, so the bar stays the unit.
    expect(feltPulsesPerBar('7/8')).toBe(7);
    expect(feltPulsesPerBar('5/4')).toBe(5);
  });

  it('keeps teental as a cycle rather than dividing it into vibhags', () => {
    expect(feltPulsesPerBar('16-beat')).toBe(16);
  });

  it('answers for every meter the analyser can report', () => {
    for (const meter of Meter.options) {
      expect(Number.isInteger(FELT_PULSES_PER_BAR[meter]), meter).toBe(true);
      expect(feltPulsesPerBar(meter), meter).toBeGreaterThanOrEqual(1);
    }
  });

  it('never claims more pulses than the bar has', () => {
    // Regrouping divides a tempo by pulses/felt, so a felt count above the
    // bar's own would speed the grid up rather than slow it down.
    for (const meter of Meter.options) {
      const inBar = meter === '16-beat' ? 16 : Number(meter.split('/')[0]);
      expect(feltPulsesPerBar(meter), meter).toBeLessThanOrEqual(inBar);
      expect(inBar % feltPulsesPerBar(meter), `${meter} regroups evenly`).toBe(0);
    }
  });
});

describe('meterFromPulses', () => {
  it('reads a pulse count the way the analyser reads it', () => {
    expect(meterFromPulses(4)).toBe('4/4');
    expect(meterFromPulses(6)).toBe('6/8');
    expect(meterFromPulses(12)).toBe('12/8');
    expect(meterFromPulses(16)).toBe('16-beat');
  });

  it('names no meter for a count the analyser would never report', () => {
    // METER_BY_PULSES has no 8, 10, 11 or 13; inventing one here would mean the
    // video was cut on a meter nothing measured.
    expect(meterFromPulses(8)).toBeNull();
    expect(meterFromPulses(11)).toBeNull();
    expect(meterFromPulses(0)).toBeNull();
    expect(meterFromPulses(-4)).toBeNull();
    expect(meterFromPulses(4.5)).toBeNull();
  });

  it('round-trips every meter it can name', () => {
    for (const pulses of [2, 3, 4, 5, 6, 7, 9, 12, 16]) {
      const meter = meterFromPulses(pulses);
      expect(meter, `${pulses} pulses`).not.toBeNull();
      expect(Meter.options).toContain(meter);
    }
  });
});
