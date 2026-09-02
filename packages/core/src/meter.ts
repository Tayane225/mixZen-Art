/**
 * How many pulses a bar is FELT in, which is not always how many it contains.
 *
 * The analyser counts a beat-level pulse and names the meter by how many of
 * those fall between downbeats — services/rhythm/rhythm/meter.py says so, and
 * its METER_BY_PULSES is the authority on which meters exist at all. In a
 * compound meter that pulse is the eighth rather than the beat a listener taps:
 * a 6/8 bar holds six eighths and two dotted quarters, 9/8 three, 12/8 four.
 *
 * Anything that marks time for a viewer — a video cut, a flash, a metronome —
 * wants the second number. Marking all six eighths of a 6/8 bar is not a finer
 * reading of the groove; it is the wrong groove.
 */

import type { Meter } from '#schemas.ts';

/**
 * Keyed by Meter rather than by numerator, so a meter added to the schema
 * fails to compile here until someone has decided how it is felt.
 *
 * The uneven meters are deliberately NOT reduced. A 7/8 rachenitsa bar is felt
 * in three groups of 2+2+3 and a 5/4 in two of 2+3, but those groups are
 * different lengths, and everything downstream places its marks at equal
 * intervals. Three equal marks across a 7/8 bar would land on none of its three
 * accents, so the bar stays the unit and the grouping is left unclaimed rather
 * than claimed wrongly.
 */
export const FELT_PULSES_PER_BAR: Readonly<Record<Meter, number>> = {
  '2/4': 2,
  '3/4': 3,
  '4/4': 4,
  '5/4': 5,
  '6/8': 2,
  '7/8': 7,
  '9/8': 3,
  '12/8': 4,
  // Teental's sixteen matras do fall in four equal vibhags, but the cycle is
  // what the analyser measured and the sam is the accent that carries it.
  // Marking the vibhag instead would be a musical opinion, not a correction.
  '16-beat': 16,
};

export function feltPulsesPerBar(meter: Meter): number {
  return FELT_PULSES_PER_BAR[meter];
}

/**
 * Mirrors METER_BY_PULSES in services/rhythm/rhythm/meter.py.
 *
 * A pulse count travels further through this app than the meter string does —
 * VideoRequest carries the count alone — so a caller holding only the count
 * needs to read it the way the analyser read it, or the video would be cut on a
 * different meter than the screen names.
 */
const METER_BY_PULSES: Readonly<Record<number, Meter>> = {
  2: '2/4',
  3: '3/4',
  4: '4/4',
  5: '5/4',
  6: '6/8',
  7: '7/8',
  9: '9/8',
  12: '12/8',
  16: '16-beat',
};

/** Null for a count the analyser would never report: 8, 11, a half, a zero. */
export function meterFromPulses(pulses: number): Meter | null {
  return METER_BY_PULSES[pulses] ?? null;
}
