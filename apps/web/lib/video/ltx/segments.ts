import { MIN_SEGMENT_SEC } from './config.ts';

/**
 * Cutting a song into pieces the provider will accept.
 *
 * One audio-to-video request carries at most 10 or 20 seconds of audio, so a
 * three-minute song is generated as a series of segments and assembled after.
 * Where a segment ends is a musical decision as much as a technical one: a cut
 * that lands mid-bar reads as a glitch, a cut on a bar line reads as an edit,
 * and a cut on a phrase boundary - every 8 or 4 bars - reads as intended.
 *
 * So the planner walks the song and, inside each window it is allowed, cuts on
 * the LATEST 8-bar boundary, else 4-bar, else 2-bar, else bar line, and only
 * when the window holds no bar line at all (very slow, long bars) at the window
 * edge. It never leaves a tail shorter than the provider's 2-second minimum.
 * Without a tempo it splits the song evenly, and says so.
 */

export interface PlannedSegment {
  index: number;
  startSec: number;
  endSec: number;
}

export type PlanBasis = 'bars' | 'even';

export interface SegmentPlan {
  segments: PlannedSegment[];
  basis: PlanBasis;
}

export interface PlanInput {
  durationSec: number;
  maxSegmentSec: number;
  tempoBpm?: number | null;
  pulsesPerBar?: number | null;
  /** Where the first downbeat falls, in seconds from the start of the song. */
  downbeatOffsetSec?: number | null;
}

const PHRASES = [8, 4, 2, 1] as const;
const EPS = 1e-6;

export class SegmentPlanError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'SegmentPlanError';
  }
}

export function planSegments(input: PlanInput): SegmentPlan {
  const { durationSec, maxSegmentSec } = input;
  if (!Number.isFinite(durationSec) || durationSec < MIN_SEGMENT_SEC) {
    throw new SegmentPlanError(
      `A music video needs at least ${MIN_SEGMENT_SEC} seconds of audio; this song is ${durationSec.toFixed(1)}.`,
    );
  }
  if (!(maxSegmentSec >= MIN_SEGMENT_SEC * 2)) {
    throw new SegmentPlanError(`A segment limit of ${maxSegmentSec}s is too short to plan with.`);
  }

  if (durationSec <= maxSegmentSec + EPS) {
    return { segments: [{ index: 0, startSec: 0, endSec: durationSec }], basis: 'even' };
  }

  const tempo = input.tempoBpm ?? 0;
  const pulses = input.pulsesPerBar ?? 0;
  if (!(tempo > 0) || !(pulses >= 1)) return evenly(durationSec, maxSegmentSec);

  const barSec = (pulses * 60) / tempo;
  const offset = ((input.downbeatOffsetSec ?? 0) % barSec + barSec) % barSec;
  // Bar lines inside the song, each with its bar number for phrase alignment.
  const bars: Array<{ at: number; bar: number }> = [];
  for (let at = offset, bar = 0; at < durationSec; at += barSec, bar += 1) {
    if (at > EPS) bars.push({ at, bar });
  }

  const cuts: number[] = [];
  let start = 0;
  while (durationSec - start > maxSegmentSec + EPS) {
    const latest = Math.min(start + maxSegmentSec, durationSec - MIN_SEGMENT_SEC);
    const earliest = start + MIN_SEGMENT_SEC;
    const inWindow = bars.filter((b) => b.at >= earliest - EPS && b.at <= latest + EPS);

    let cut: number | null = null;
    for (const phrase of PHRASES) {
      const aligned = inWindow.filter((b) => b.bar % phrase === 0);
      const last = aligned.at(-1);
      if (last) {
        cut = last.at;
        break;
      }
    }
    cut ??= latest;
    cuts.push(cut);
    start = cut;
  }

  const edges = [0, ...cuts, durationSec];
  return {
    segments: edges.slice(0, -1).map((at, index) => ({
      index,
      startSec: at,
      endSec: edges[index + 1] ?? durationSec,
    })),
    basis: 'bars',
  };
}

function evenly(durationSec: number, maxSegmentSec: number): SegmentPlan {
  const count = Math.ceil(durationSec / maxSegmentSec - EPS);
  const length = durationSec / count;
  return {
    segments: Array.from({ length: count }, (_, index) => ({
      index,
      startSec: index * length,
      endSec: index === count - 1 ? durationSec : (index + 1) * length,
    })),
    basis: 'even',
  };
}
