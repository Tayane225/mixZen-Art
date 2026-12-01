import type { TaxonomyEntry } from '@repo/core/schemas.ts';

import type { RenderedVideo } from '../lib/video/types.ts';

/**
 * What the video panel is allowed to claim, and the arithmetic under it.
 *
 * Beside MakeVideo for the reason price.ts sits beside the publish form: the
 * claims are the part worth pinning down, and a component cannot be reached by
 * a test in this project. Three things live here.
 *
 *   - Which tempo the grid is projected from, and whose figure that is. The
 *     renderer needs beat times; a RhythmProfile has none, so the grid is built
 *     from a tempo and an offset — see lib/video/types.ts. Every sentence below
 *     says which of the two tempos it used, because they are not equally good.
 *   - How long the wait is, computed from the duration being sent rather than
 *     stated as a constant that goes stale the first time a longer song is cut.
 *   - What a failure means, without throwing away the sentence the route wrote.
 *     A missing ffmpeg arrives as a 400 that names the fix, and no wording
 *     invented here could be worth more than that.
 */

/** Which of the four the status line is in. `busy` is a wait, not a fault. */
export type Tone = 'idle' | 'working' | 'busy' | 'error';

/** What the analyser measured about the recording that drove this track. */
export interface MeasuredRhythm {
  tempoBpm: number;
  /** Milliseconds from the start of the audio to the first downbeat. */
  downbeatOffsetMs: number;
  pulsesPerBar: number;
  /**
   * False when the tracker found no bar lines and the meter is the analyser's
   * 4/4 default. The panel must not print a default as a reading.
   */
  meterMeasured: boolean;
}

/** The grid the cuts will sit on, and whose figure each number is. */
export interface Grid {
  tempoBpm: number;
  downbeatOffsetMs: number;
  pulsesPerBar: number;
  /** `measured` — read off a recording. `family` — the taxonomy's typical row. */
  source: 'measured' | 'family';
  /** True only where `pulsesPerBar` came from bar lines that were found. */
  barsMeasured: boolean;
  /** The family's display name, for the sentences that have to name it. */
  familyName: string | null;
}

/** The contract's fallback, used only where the meter was never read. */
const DEFAULT_PULSES_PER_BAR = 4;

/**
 * render.py reports about 2.1x realtime on this machine — a three-minute video
 * in roughly eighty-five seconds — and that ratio is the only honest input to
 * an estimate. It is a rule of thumb from one measurement, not a budget.
 */
const REALTIME_FACTOR = 2.1;

/** Beats a bar, from a meter written as a fraction. */
function pulsesIn(meter: string): number {
  const numerator = /^(\d+)\//.exec(meter)?.[1];
  const pulses = numerator === undefined ? NaN : Number(numerator);
  // `16-beat` is the one family name in the meter enum that is not a fraction.
  return Number.isFinite(pulses) && pulses > 0 ? pulses : DEFAULT_PULSES_PER_BAR;
}

/**
 * The numbers to project the grid from, or null when there are none.
 *
 * A measurement outranks the menu, exactly as it does in /api/songs. Where
 * nothing was measured the family's typical tempo is not a second-best
 * measurement — it is the figure the caption carried, so the video is cut to
 * the tempo the song was asked for rather than to one nobody chose.
 */
export function gridFor(rhythm: MeasuredRhythm | null, family: TaxonomyEntry | null): Grid | null {
  if (rhythm !== null && rhythm.tempoBpm > 0) {
    return {
      tempoBpm: rhythm.tempoBpm,
      downbeatOffsetMs: rhythm.downbeatOffsetMs,
      pulsesPerBar: rhythm.meterMeasured ? rhythm.pulsesPerBar : DEFAULT_PULSES_PER_BAR,
      source: 'measured',
      barsMeasured: rhythm.meterMeasured,
      familyName: family?.displayName ?? null,
    };
  }

  if (family === null) return null;

  const [low, high] = family.typicalTempoRange;

  return {
    // The midpoint of the range, which is what /api/songs puts in the caption
    // when nothing was measured. Two different figures for one song would be
    // a video cut to a tempo the generator was never told about.
    tempoBpm: Math.round((low + high) / 2),
    // Nothing measured a first downbeat, so bars start where the audio does.
    downbeatOffsetMs: 0,
    pulsesPerBar: pulsesIn(family.typicalMeter),
    source: 'family',
    barsMeasured: false,
    familyName: family.displayName,
  };
}

/**
 * Roughly how long a song this length takes to render here.
 *
 * Rounded to five seconds on purpose. The ratio came off one machine measuring
 * one file, and "about 28 seconds" would claim a precision it does not have.
 */
export function estimateRenderSeconds(durationSec: number): number {
  const seconds = Math.max(0, durationSec) / REALTIME_FACTOR;
  return Math.max(5, Math.round(seconds / 5) * 5);
}

/**
 * The route writes its sentences for an operator, and they end in a path or a
 * port as often as a full stop. Without this the remedy that follows runs
 * straight on from the diagnosis, the way it would in AnalyserStatus.
 */
function sentence(text: string): string {
  return /[.!?:]$/.test(text.trimEnd()) ? text.trimEnd() : `${text.trimEnd()}.`;
}

function saidBy(body: unknown): string | null {
  const error =
    typeof body === 'object' && body !== null ? (body as Record<string, unknown>)['error'] : null;

  return typeof error === 'string' && error.trim() !== '' ? sentence(error.trim()) : null;
}

/**
 * What a failed render says, and how loud to say it.
 *
 * Three answers, three different things to do: the request was wrong, the
 * machine is busy, or the render broke. Folding them into one "something went
 * wrong" would hide which — and the 400 is the one that carries the fix.
 */
export function failureFrom(status: number, body: unknown): { tone: Tone; text: string } {
  const said = saidBy(body);

  switch (status) {
    case 400:
      return {
        tone: 'error',
        text: `${said ?? 'The renderer refused the request and did not say why.'} Nothing was rendered.`,
      };

    // Nothing is wrong here, so it is not coloured as though something were.
    // The remedy is to wait, and there is no queue to wait in.
    case 503:
      return {
        tone: 'busy',
        text: `${said ?? 'Another render is already running.'} This machine renders one video at a time; press it again when that one finishes.`,
      };

    case 500:
      return {
        tone: 'error',
        text: `${said ?? 'The render failed after it started.'} The window running the dev server has ffmpeg's own output, which says more than this line can.`,
      };

    default:
      return {
        tone: 'error',
        text: `The renderer answered ${status} without saying why. Nothing was rendered.`,
      };
  }
}

/** What the cuts will follow, said before anything is rendered. */
export function gridPlan(grid: Grid): string {
  const bars = `bars of ${grid.pulsesPerBar}`;
  const bpm = Math.round(grid.tempoBpm);

  if (grid.source === 'family') {
    return `Nothing was measured, so the cuts follow ${grid.familyName ?? 'the family'}’s typical ${bpm} bpm in ${bars}, the same figures the caption carried.`;
  }

  return grid.barsMeasured
    ? `The cuts follow the ${bpm} bpm you measured, in ${bars}.`
    : `The cuts follow the ${bpm} bpm you measured. No bar lines were found in that recording, so ${bars} is the analyser’s default rather than a reading.`;
}

/**
 * The sentence this whole panel exists for, said where the video is.
 *
 * `gridSource` comes back on the result rather than being assumed here, so if
 * the renderer ever does measure the beats it cut to, this stops claiming a
 * projection. Until then it says plainly what a viewer can check for
 * themselves: the cuts are regular, and the song may not be.
 */
export function gridClaim(video: RenderedVideo, grid: Grid | null): string {
  const bpm = Math.round(video.tempoBpm);

  if (video.gridSource === 'measured') {
    return `The renderer found the beats in this audio and cut to them, at ${bpm} bpm.`;
  }

  const from =
    grid?.source === 'family'
      ? `${grid.familyName ?? 'the family'}’s typical ${bpm} bpm`
      : grid?.source === 'measured'
        ? `the ${bpm} bpm measured from your recording`
        : `${bpm} bpm`;

  return `The cuts sit on a steady grid projected from ${from}, not on beats found one by one in this audio. Where the song drifts off that tempo, it drifts away from the cuts.`;
}
