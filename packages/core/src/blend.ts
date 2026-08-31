import { BLEND_MAX, BLEND_STEP } from '#constants.ts';

/**
 * Escalates reference-audio adherence after a failed verification attempt.
 * Rhythmic drift means the model leaned on its text conditioning rather than
 * the reference, so the blend rises — but it saturates at BLEND_MAX so the
 * retry loop always terminates.
 */
export function nextBlend(current: number): number {
  if (!Number.isFinite(current) || current < 0 || current > 1) {
    throw new Error(`nextBlend: blend out of range (${current})`);
  }
  return Math.min(current + BLEND_STEP, BLEND_MAX);
}
