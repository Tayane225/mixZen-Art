const OCTAVE_FACTORS = [1, 2, 0.5, 3, 1 / 3] as const;

/**
 * Beat trackers commonly report half, double, third or triple the intended
 * tempo. Returns whichever multiple of `candidate` lies closest to `reference`
 * in log space, so 70-vs-140 and 280-vs-140 are both resolved to 140.
 */
export function resolveTempoOctave(candidate: number, reference: number): number {
  if (candidate <= 0) throw new Error('resolveTempoOctave: candidate must be positive');
  if (reference <= 0) throw new Error('resolveTempoOctave: reference must be positive');

  let best = candidate;
  let bestDistance = Number.POSITIVE_INFINITY;
  for (const factor of OCTAVE_FACTORS) {
    const scaled = candidate * factor;
    const distance = Math.abs(Math.log2(scaled / reference));
    if (distance < bestDistance) {
      bestDistance = distance;
      best = scaled;
    }
  }
  return best;
}
