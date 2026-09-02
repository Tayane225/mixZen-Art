/**
 * The beat grid a video renderer needs, projected from a measured tempo.
 *
 * A RhythmProfile carries tempoBpm, downbeatOffsetMs and a meter. The beat
 * times themselves are measured inside the analyser and never serialised, so
 * this is arithmetic on three numbers rather than a measurement — which is why
 * every name here says "project". apps/web/lib/video/types.ts records why that
 * is the right trade for model-generated audio, and why a grid from here must
 * be labelled 'projected' everywhere it is shown.
 */

/** Below this a "beat" runs over three seconds, which is a unit mistake, not a tempo. */
const MIN_PROJECTABLE_BPM = 20;

/**
 * The analyser has genuinely reported 288 BPM, so the ceiling has to sit well
 * above it. Past 400 the number is an octave error rather than a tempo — see
 * resolveTempoOctave, which is what resolves one — and projecting it would cut
 * the video seven times a second.
 */
const MAX_PROJECTABLE_BPM = 400;

/**
 * An hour. Nothing this app generates comes near it; the bound is here so that
 * a caller passing milliseconds where seconds were meant asks for millions of
 * beats and gets an error rather than the machine's memory.
 */
const MAX_PROJECTABLE_SEC = 3600;

/**
 * Named fields rather than four positional numbers: every argument is a number
 * of the same type, and these are the names VideoRequest already uses, so a
 * transposed pair would be a silent wrong answer instead of a type error.
 */
export interface BeatGridSpec {
  tempoBpm: number;
  /** Milliseconds to the first measured downbeat. May be zero. */
  downbeatOffsetMs: number;
  /** Beats per bar. Every pulsesPerBar-th beat from the first downbeat is one. */
  pulsesPerBar: number;
  /** Length of the audio the grid has to cover. */
  durationSec: number;
}

export interface ProjectedGrid {
  /** Beat times in seconds, ascending, within [0, durationSec]. */
  beats: number[];
  /** The subset of `beats` that start a bar — the same floats, not recomputed ones. */
  downbeats: number[];
}

export function projectBeatGrid({
  tempoBpm,
  downbeatOffsetMs,
  pulsesPerBar,
  durationSec,
}: BeatGridSpec): ProjectedGrid {
  if (!Number.isFinite(tempoBpm) || tempoBpm <= 0) {
    throw new Error(`projectBeatGrid: tempoBpm must be a positive number, not ${tempoBpm}`);
  }
  if (tempoBpm < MIN_PROJECTABLE_BPM || tempoBpm > MAX_PROJECTABLE_BPM) {
    throw new Error(
      `projectBeatGrid: ${tempoBpm} BPM is outside the ${MIN_PROJECTABLE_BPM}-${MAX_PROJECTABLE_BPM} this projects; a measurement that far out is an octave error rather than a tempo, so resolve it first`,
    );
  }
  if (!Number.isFinite(durationSec) || durationSec <= 0) {
    throw new Error(`projectBeatGrid: durationSec must be a positive number, not ${durationSec}`);
  }
  if (durationSec > MAX_PROJECTABLE_SEC) {
    throw new Error(
      `projectBeatGrid: ${durationSec}s is longer than the ${MAX_PROJECTABLE_SEC}s this projects, which usually means milliseconds were passed as seconds`,
    );
  }
  if (!Number.isInteger(pulsesPerBar) || pulsesPerBar < 1) {
    throw new Error(`projectBeatGrid: pulsesPerBar must be a whole bar of 1 or more, not ${pulsesPerBar}`);
  }
  if (!Number.isFinite(downbeatOffsetMs)) {
    throw new Error(`projectBeatGrid: downbeatOffsetMs must be a number, not ${downbeatOffsetMs}`);
  }

  const period = 60 / tempoBpm;
  const firstDownbeat = downbeatOffsetMs / 1000;

  // Indices are counted from the first downbeat and run NEGATIVE as well as
  // positive. A profile whose first downbeat is at 1.8s still has beats before
  // it, and a video that only starts cutting at 1.8s sits dead through its
  // opening bar — the one part of it every viewer watches.
  const firstIndex = Math.ceil(-firstDownbeat / period);
  const lastIndex = Math.floor((durationSec - firstDownbeat) / period);

  const beats: number[] = [];
  const downbeats: number[] = [];

  for (let index = firstIndex; index <= lastIndex; index += 1) {
    const at = firstDownbeat + index * period;

    // The ceil/floor above are exact in arithmetic and an ulp out in floats, so
    // the range is confirmed against the value actually produced.
    if (at < 0 || at > durationSec) continue;

    beats.push(at);

    // Pushing `at` itself, never a time recomputed from the bar number: the
    // renderer treats downbeats as a subset of beats and compares them by
    // value, and a downbeat that differs in the last bit matches no beat at all.
    // Negative indices land here correctly because -8 % 4 is -0, and -0 === 0.
    if (index % pulsesPerBar === 0) downbeats.push(at);
  }

  return { beats, downbeats };
}
