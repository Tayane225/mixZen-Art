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

/**
 * Where a tempo is plausible when nothing names the family.
 *
 * A range to judge a measurement against, not a clamp to force it into, and
 * wide because real music is. The taxonomy's slowest family (reggae one-drop)
 * starts at 60 and its fastest (teental) reaches 240; outside the taxonomy,
 * 174bpm drum and bass and 200-plus hardcore are ordinary tempos rather than
 * doubled readings. A tidier ceiling would fold real music into half of itself,
 * which is a worse error than the one this exists to fix.
 */
export const PLAUSIBLE_TEMPO_BPM: readonly [number, number] = [55, 240];

/**
 * The tempo to USE, given what was measured and, where the rhythm was named,
 * the family it belongs to.
 *
 * Not the tempo to SHOW. RhythmProfile.tempoBpm is a measurement and the UI
 * displays it as one, unaltered. This is the same figure with a beat tracker's
 * octave error resolved, for the places where a tempo drives something a
 * listener will notice — the caption a generator reads, the grid a video is cut
 * to. Those two numbers are meant to differ from the displayed measurement, and
 * each call site says why.
 *
 * `range` is the family's typicalTempoRange when one is known, and
 * PLAUSIBLE_TEMPO_BPM when none is. Either way the rule is the same:
 *
 *   - A measurement the range already admits is returned untouched. Slow is not
 *     evidence of a half-time reading — reggae one-drop really is 60 — and
 *     teental's own range spans two octaves, so folding within a range would
 *     move tempos that were never wrong.
 *   - Otherwise the octave is resolved toward the middle of the range, and the
 *     result kept only if it lands inside it. A fold that lands outside has
 *     moved the number without explaining it, so the measurement stands and
 *     whatever consumes it refuses it in its own words.
 */
export function usableTempo(measuredBpm: number, range: readonly [number, number] | null): number {
  const [low, high] = range ?? PLAUSIBLE_TEMPO_BPM;

  // Neither a tempo that is not a number nor a range that is not a range is
  // this function's to refuse: projectBeatGrid and the caption each already say
  // something a viewer can act on, and a throw from here would replace that
  // sentence with a stack trace in front of the room.
  if (!Number.isFinite(measuredBpm) || measuredBpm <= 0 || low <= 0 || high < low) {
    return measuredBpm;
  }

  if (measuredBpm >= low && measuredBpm <= high) return measuredBpm;

  // The geometric mean rather than (low + high) / 2, because resolveTempoOctave
  // measures distance in log space and this is the middle of the range in that
  // space. Across a family's narrow range the two agree to within a percent;
  // across the wide generic one the arithmetic midpoint sits high enough to fold
  // a tripled reading to half of itself instead of to a third of it.
  const folded = resolveTempoOctave(measuredBpm, Math.sqrt(low * high));
  if (folded >= low && folded <= high) return folded;

  // The family's range could not be reached from this reading in any octave, so
  // the naming and the tempo disagree. That is not evidence the raw figure is
  // right: a tripled 96 is still 288 whichever family was guessed, and 288 in a
  // caption is worse than every alternative. Fall back to the generic range,
  // which is wide enough to admit anything real and still catches the obvious
  // octave error. Only when THAT fails does the measurement stand, and whatever
  // consumes it refuses it in its own words.
  const [genericLow, genericHigh] = PLAUSIBLE_TEMPO_BPM;
  if (low === genericLow && high === genericHigh) return measuredBpm;

  const generic = resolveTempoOctave(measuredBpm, Math.sqrt(genericLow * genericHigh));
  return generic >= genericLow && generic <= genericHigh ? generic : measuredBpm;
}
