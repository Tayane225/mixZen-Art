import { GROOVE_FINGERPRINT_LENGTH, VERIFICATION_THRESHOLDS } from '#constants.ts';
import { resolveTempoOctave } from '#tempo.ts';
import { cosineSimilarity } from '#vector.ts';
import type { Meter } from '#schemas.ts';

export interface RhythmMeasurement {
  tempoBpm: number;
  meter: Meter;
  downbeatOffsetMs: number;
  grooveFingerprint: readonly number[];
}

export interface Scorecard {
  /** Signed: actual minus target, after octave resolution. Gated on magnitude. */
  tempoDeltaBpm: number;
  /** Unsigned distance in milliseconds. */
  downbeatPhaseMs: number;
  meterMatch: boolean;
  grooveCosine: number;
  passed: boolean;
}

export function evaluateScorecard(
  target: RhythmMeasurement,
  actual: RhythmMeasurement,
): Scorecard {
  for (const [name, m] of [['target', target], ['actual', actual]] as const) {
    if (m.grooveFingerprint.length !== GROOVE_FINGERPRINT_LENGTH) {
      throw new Error(
        `evaluateScorecard: ${name} fingerprint length ${m.grooveFingerprint.length}, expected ${GROOVE_FINGERPRINT_LENGTH}`,
      );
    }
  }

  const resolvedTempo = resolveTempoOctave(actual.tempoBpm, target.tempoBpm);
  const tempoDeltaBpm = resolvedTempo - target.tempoBpm;
  const downbeatPhaseMs = Math.abs(actual.downbeatOffsetMs - target.downbeatOffsetMs);
  const meterMatch = actual.meter === target.meter;
  const grooveCosine = cosineSimilarity(target.grooveFingerprint, actual.grooveFingerprint);

  const passed =
    Math.abs(tempoDeltaBpm) <= VERIFICATION_THRESHOLDS.tempoDeltaBpm &&
    downbeatPhaseMs <= VERIFICATION_THRESHOLDS.downbeatPhaseMs &&
    meterMatch &&
    grooveCosine >= VERIFICATION_THRESHOLDS.grooveCosine;

  return { tempoDeltaBpm, downbeatPhaseMs, meterMatch, grooveCosine, passed };
}
