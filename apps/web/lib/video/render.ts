import { spawn } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { mkdir, mkdtemp, rm, stat, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join, resolve, sep } from 'node:path';
import type { Readable } from 'node:stream';

import { MAX_DURATION_SEC } from '@repo/core/constants.ts';
import { projectBeatGrid, type ProjectedGrid } from '@repo/core/beatgrid.ts';
import { feltPulsesPerBar, meterFromPulses } from '@repo/core/meter.ts';
import { resolveFamily } from '@repo/core/taxonomy.ts';
import { usableTempo } from '@repo/core/tempo.ts';

import {
  RenderRejected,
  RenderUnavailable,
  type RenderedVideo,
  type VideoRequest,
} from './types.ts';

/**
 * Run services/video/render.py and hand back the mp4 it wrote.
 *
 * A subprocess rather than a resident service, because the renderer imports
 * nothing heavier than ffmpeg: starting it costs milliseconds, unlike the
 * rhythm analyser, which has to stay warm. What it does cost is both of this
 * machine's cores for the length of the render, so exactly one runs at a time
 * and a second caller is refused rather than queued. A queued render would
 * still be competing with the analyser when its turn came, and then two things
 * miss their budget instead of one.
 */

/** apps/web is the cwd Next runs in; the venv and the renderer live at the repo root. */
const REPO_ROOT = resolve(process.cwd(), '..', '..');

export const DEFAULT_SCRIPT_PATH = join(REPO_ROOT, 'services', 'video', 'render.py');
export const DEFAULT_PYTHON_PATH = join(REPO_ROOT, '.venv', 'Scripts', 'python.exe');

/**
 * The renderer runs at about twice realtime, so the longest audio this app
 * generates — MAX_DURATION_SEC, four minutes — takes about two. This is double
 * that: room for a render that is sharing the cores with an analysis, and still
 * a bound, so a wedged ffmpeg does not hold the lock for the rest of the demo.
 */
export const RENDER_TIMEOUT_MS = 240_000;

/** Under public/, so the mp4 is served by the same static handler as the audio. */
const VIDEO_DIR = 'video';

/** ffmpeg's -stats rewrites one progress line per second; only the tail is ever useful. */
const MAX_STDERR_CHARS = 16_384;

const MAX_TITLE_CHARS = 120;

/**
 * Families whose palette in render.py is filed under a different name than our
 * slug. Only where one plainly corresponds: the taxonomy calls son clave
 * "Son clave / Salsa", and salsa is the palette it means. Reggae and gamelan
 * lose the style within the family — one-drop, kotekan — on the title card,
 * which is the price of the colours those palettes were plainly written for.
 *
 * Nothing is added here on a resemblance. Baião is not samba and teental is not
 * carnatic, so both keep the neutral palette rather than borrow a wrong one.
 */
const PALETTE_LABELS: Readonly<Record<string, string>> = {
  'son-clave': 'salsa',
  'reggae-one-drop': 'reggae',
  'gamelan-kotekan': 'gamelan',
};

/** Progress counters, not failures — skipped when looking for what went wrong. */
const PROGRESS_LINE = /^(frame=|size=|video:|\[mixzen\])/;

/**
 * The part of a child process this module drives. Narrow on purpose: a test
 * fake is then a few lines of EventEmitter rather than a mocked ChildProcess.
 */
export interface RenderProcess {
  readonly stderr: Readable | null;
  on(event: 'close', listener: (code: number | null) => void): unknown;
  on(event: 'error', listener: (error: Error) => void): unknown;
  kill(): boolean;
}

export type SpawnRenderer = (command: string, args: readonly string[]) => RenderProcess;

const defaultSpawn: SpawnRenderer = (command, args) =>
  // windowsHide keeps a console from flashing over the presentation every time
  // a video is rendered.
  spawn(command, args, { windowsHide: true });

export interface RenderOptions {
  /** Injected so a test never renders a video or needs ffmpeg. */
  spawn?: SpawnRenderer;
  /** The directory Next serves at `/`. A temporary one in tests. */
  publicDir?: string;
  pythonPath?: string;
  scriptPath?: string;
  timeoutMs?: number;
  /**
   * An absolute audio file to render from, for trusted SERVER callers only
   * (the music-video job runner, which holds a song's stored audio outside
   * public/). The request's audioUrl is then not used, and so not checked.
   * Never set from anything a request body carries.
   */
  audioFile?: string;
  /** Where to write the mp4. The result's videoUrl is empty when this is set. */
  outFile?: string;
  /**
   * Stills to use as the scenes instead of procedural backdrops (render.py
   * --images). Absolute paths written by a trusted SERVER caller, never taken
   * from a request body.
   */
  images?: readonly string[];
}

/**
 * Everything the renderer produced except where the grid came from. That last
 * field is asserted by the caller that chose the grid, so this module cannot
 * quietly claim a projection was a measurement.
 */
export type RenderResult = Omit<RenderedVideo, 'gridSource'>;

/** What render.py reads from --profile. */
interface RenderProfile {
  beats: number[];
  downbeats: number[];
  tempoBpm: number;
  label: string | null;
}

interface Job {
  audioFile: string;
  images: readonly string[];
  outFile: string | null;
  publicDir: string;
  python: string;
  script: string;
  timeoutMs: number;
  spawn: SpawnRenderer;
  title: string;
  durationSec: number;
  tempoBpm: number;
  profile: RenderProfile;
}

/**
 * One render at a time, module-wide. Read and set synchronously before the
 * first await, which is the only thing that makes it a lock in a single
 * threaded runtime.
 */
let rendering = false;

export async function renderVideo(
  request: VideoRequest,
  options: RenderOptions = {},
): Promise<RenderResult> {
  // Judged before the lock is taken, so a request with a bad path or an absurd
  // tempo gets that answer even while another render holds the cores, instead
  // of being told to come back later and then refused anyway.
  const job = prepare(request, options);

  if (rendering) {
    throw new RenderUnavailable(
      'A video is already rendering, and this machine has two cores. Wait for that one to finish and ask again.',
    );
  }

  rendering = true;
  try {
    return await run(job);
  } finally {
    rendering = false;
  }
}

function prepare(request: VideoRequest, options: RenderOptions): Job {
  const publicDir = options.publicDir ?? join(process.cwd(), 'public');
  const audioFile = options.audioFile ?? audioFileIn(publicDir, request.audioUrl);
  const durationSec = readDuration(request.durationSec);
  const felt = feltGrid(request);

  let grid: ProjectedGrid;
  try {
    grid = projectBeatGrid({
      tempoBpm: felt.tempoBpm,
      downbeatOffsetMs: request.downbeatOffsetMs,
      pulsesPerBar: felt.pulsesPerBar,
      durationSec,
    });
  } catch (cause) {
    // Nothing in there throws except its own guards, and each of those names
    // the number that has to change — which came from the request, so it is the
    // caller's to fix. Only the function-name prefix is dropped: it identifies
    // the guard in a log and means nothing to whoever is watching the screen.
    const detail = cause instanceof Error ? cause.message : String(cause);
    throw new RenderRejected(
      `This audio cannot be cut to a beat grid: ${detail.replace(/^projectBeatGrid: /, '')}.`,
    );
  }

  return {
    audioFile,
    images: options.images ?? [],
    outFile: options.outFile ?? null,
    publicDir,
    python: options.pythonPath ?? DEFAULT_PYTHON_PATH,
    script: options.scriptPath ?? DEFAULT_SCRIPT_PATH,
    timeoutMs: options.timeoutMs ?? RENDER_TIMEOUT_MS,
    spawn: options.spawn ?? defaultSpawn,
    title: typeof request.title === 'string' ? request.title.trim().slice(0, MAX_TITLE_CHARS) : '',
    durationSec,
    // The tempo the grid was built from, not the one that was measured. It is
    // reported on the result as well, so beatCount and the tempo beside it
    // describe the same grid; a result carrying the measured figure and a grid
    // built from another would be two answers to one question.
    tempoBpm: felt.tempoBpm,
    profile: {
      beats: grid.beats,
      downbeats: grid.downbeats,
      tempoBpm: felt.tempoBpm,
      // A family the renderer has no palette for falls through to its neutral
      // one, which is why an unrecognised label is passed on rather than dropped.
      label: rendererLabel(request.label),
    },
  };
}

/**
 * The grid the video is cut on: the analyser's pulses regrouped into the pulse
 * the music is felt in, with a beat tracker's octave error resolved.
 *
 * Neither number that comes back is the measurement the studio displays, and
 * both differ from it deliberately — RhythmProfile.tempoBpm is a reading and
 * stays one on screen, where this is a grid.
 *
 * The analyser counts a beat-level pulse and names the meter by how many of
 * them fall in a bar, so a compound bar arrives as six, nine or twelve eighths.
 * render.py flashes on every beat it is given and accents every downbeat, so
 * handed the eighths a 6/8 song flashes six times a bar where the music has
 * two. Regrouping is exact arithmetic rather than a judgement — three of the
 * analyser's pulses make one felt pulse — and dividing the tempo by the same
 * three leaves every bar line where it was measured.
 *
 * The octave fold comes after, applied to the felt tempo, because that is the
 * figure a tempo range describes. It fires only on a reading the range calls
 * impossible, and when it fires it changes what a beat is, so the bar it then
 * marks is no longer the measured one. That is the better half of the trade:
 * the reading it fires on was not a bar anyone could trust either.
 */
function feltGrid(request: VideoRequest): { tempoBpm: number; pulsesPerBar: number } {
  // resolveFamily so aliases (`ragae`, `coupe decale`) get the family's real
  // tempo range instead of the generic one — otherwise the grid and the palette
  // both fall through to neutral for a name we actually know.
  const family = resolveFamily(request.label);
  const range = family?.typicalTempoRange ?? null;
  const meter = meterFromPulses(request.pulsesPerBar);

  // A count the analyser would never report is not a meter to reason about.
  // projectBeatGrid refuses the counts that are not whole bars, and the rest go
  // through as they came rather than be regrouped by a rule that fits none.
  if (meter === null) {
    return { tempoBpm: usableTempo(request.tempoBpm, range), pulsesPerBar: request.pulsesPerBar };
  }

  const pulsesPerBar = feltPulsesPerBar(meter);

  return {
    tempoBpm: usableTempo((request.tempoBpm * pulsesPerBar) / request.pulsesPerBar, range),
    pulsesPerBar,
  };
}

/**
 * The label render.py can act on.
 *
 * Its PALETTES are looked up by exact key and written with underscores, and the
 * same string is drawn on the title card as label.replace("_", " ").upper().
 * Our taxonomy slugs are hyphenated, so a slug passed through untouched both
 * misses the palette plainly meant for it and shows on screen as
 * REGGAE-ONE-DROP. render.py is verified and working, so the normalising is
 * done here, where the profile is written.
 *
 * Two rules and no third: the handful of families whose palette is filed under
 * another name are mapped above, and everything else only has its separator
 * changed to the one render.py writes its own keys in. That fixes the card for
 * every family without claiming a palette for any family that has none.
 */
function rendererLabel(label: string | null): string | null {
  const raw = (label ?? '').trim();
  if (raw === '') return null;

  // render.py reads "" and null identically; null is the one that says nothing
  // was named rather than that something empty was.
  //
  // Aliases resolve first, so `Ragae` reaches the reggae palette instead of
  // rendering neutral for a family the taxonomy knows.
  const slug = resolveFamily(raw)?.slug ?? raw.toLowerCase();

  return PALETTE_LABELS[slug] ?? slug.replace(/-/g, '_');
}

async function run(job: Job): Promise<RenderResult> {
  // Checked here rather than left to ffmpeg: a missing track is the request's
  // problem and has a one-line answer, where the renderer's version of it is an
  // exit status arriving two seconds later.
  const audio = await stat(job.audioFile).catch(() => null);
  if (!audio?.isFile()) {
    throw new RenderRejected(
      'There is no audio at that path to render. A track has to be one this app already serves.',
    );
  }

  const id = randomUUID();
  const outFile = job.outFile ?? join(job.publicDir, VIDEO_DIR, `${id}.mp4`);

  // public/video is gitignored, so on a fresh clone it does not exist yet.
  await mkdir(dirname(outFile), { recursive: true });

  const temp = await mkdtemp(join(tmpdir(), 'mixzen-video-'));
  const profileFile = join(temp, 'profile.json');
  const startedAt = Date.now();

  try {
    await writeFile(profileFile, JSON.stringify(job.profile), 'utf8');
    await runRenderer(job, profileFile, outFile);

    return {
      videoUrl: job.outFile === null ? `/${VIDEO_DIR}/${id}.mp4` : '',
      durationSec: job.durationSec,
      renderedAt: new Date().toISOString(),
      tempoBpm: job.tempoBpm,
      beatCount: job.profile.beats.length,
      elapsedMs: Date.now() - startedAt,
    };
  } catch (cause) {
    // A killed ffmpeg leaves a truncated mp4 behind, and public/ is served: left
    // there it would be handed to a browser as though it were a finished video.
    await rm(outFile, { force: true });
    throw cause;
  } finally {
    await rm(temp, { recursive: true, force: true });
  }
}

function runRenderer(job: Job, profileFile: string, outFile: string): Promise<void> {
  return new Promise<void>((settle, fail) => {
    const args = [job.script, job.audioFile, '--profile', profileFile, '-o', outFile];
    // render.py draws no title card without one, which is what an untitled
    // track should get — better than a card reading "Untitled".
    if (job.title !== '') args.push('--title', job.title);
    if (job.images.length > 0) args.push('--images', ...job.images);

    let child: RenderProcess;
    try {
      child = job.spawn(job.python, args);
    } catch (cause) {
      fail(startFailure(job, cause));
      return;
    }

    let stderr = '';
    child.stderr?.setEncoding('utf8');
    child.stderr?.on('data', (chunk: string) => {
      stderr += chunk;
      // Keep the tail: the reason a render failed is the last thing it said,
      // and a stalled ffmpeg can emit progress lines for minutes before that.
      if (stderr.length > MAX_STDERR_CHARS) stderr = stderr.slice(-MAX_STDERR_CHARS);
    });

    let timedOut = false;
    const timer = setTimeout(() => {
      timedOut = true;
      child.kill();
    }, job.timeoutMs);

    child.on('error', (cause) => {
      clearTimeout(timer);
      fail(startFailure(job, cause));
    });

    child.on('close', (code) => {
      clearTimeout(timer);

      if (timedOut) {
        fail(
          new RenderUnavailable(
            `The renderer was still going after ${Math.round(job.timeoutMs / 1000)} seconds and was stopped. Nothing is wrong with the track; the machine was too busy.`,
          ),
        );
        return;
      }

      if (code === 0) {
        settle();
        return;
      }

      fail(exitFailure(code, stderr));
    });
  });
}

/**
 * A missing interpreter or a missing ffmpeg is a machine that was never set up,
 * and no amount of retrying sets it up. Reporting it as unavailable would put a
 * Retry-After on a wait that never ends, so both are rejections that name the
 * fix instead.
 */
function startFailure(job: Job, cause: unknown): Error {
  if (cause instanceof Error && (cause as NodeJS.ErrnoException).code === 'ENOENT') {
    return new RenderRejected(
      `There is no Python at ${job.python}. Create the repository's virtualenv there, then try again.`,
    );
  }

  return new RenderUnavailable(
    `The renderer would not start: ${cause instanceof Error ? cause.message : String(cause)}`,
  );
}

function exitFailure(code: number | null, stderr: string): Error {
  // The one failure with an obvious fix. render.py exits with this line when
  // neither PATH nor C:\ffmpeg\bin has ffmpeg, and it must reach the person
  // watching as a sentence rather than as a Python exit status.
  if (/ffmpeg not found/i.test(stderr)) {
    return new RenderRejected(
      'The video renderer needs ffmpeg and this machine has none. Install it, or put ffmpeg.exe in C:\\ffmpeg\\bin, then try again.',
    );
  }

  const last = lastMeaningfulLine(stderr);

  return new RenderUnavailable(
    `The renderer stopped with exit code ${code ?? 'unknown'}${last === '' ? '.' : `: ${last}`}`,
  );
}

function lastMeaningfulLine(stderr: string): string {
  // Split on carriage returns too: ffmpeg overwrites a single progress line
  // with \r, so the last \n-delimited "line" is usually a wall of counters with
  // the real error buried at its front.
  const lines = stderr
    .split(/[\r\n]+/)
    .map((line) => line.trim())
    .filter((line) => line !== '' && !PROGRESS_LINE.test(line));

  const last = lines.at(-1) ?? '';

  return last.length > 200 ? `${last.slice(0, 200)}...` : last;
}

/**
 * Resolve a served path to a file on disk, refusing anything outside public/.
 *
 * This value arrives in a request body and leaves on a command line, so the
 * check is not about tidiness: without it, `/../../.env` is an argument to a
 * subprocess that reads whatever it is pointed at.
 */
function audioFileIn(publicDir: string, audioUrl: string): string {
  const url = typeof audioUrl === 'string' ? audioUrl.trim() : '';

  if (url === '') throw new RenderRejected('There is no audio to make a video from.');
  if (!url.startsWith('/')) {
    throw new RenderRejected(
      `The renderer reads audio off this machine's disk, so it needs a path this app serves, like /cache/afrobeat-en.mp3, not ${clip(url)}.`,
    );
  }

  const root = resolve(publicDir);
  // A stored audioUrl may carry a cache-buster; the file name is the part before it.
  const clean = url.split(/[?#]/)[0] ?? '';
  const file = resolve(root, `.${clean}`);

  if (!file.startsWith(root + sep)) {
    throw new RenderRejected(`${clip(url)} is outside the files this app serves.`);
  }

  return file;
}

function readDuration(value: number): number {
  // Number.isFinite rather than a comparison: it also refuses the string a
  // request body can smuggle through a field typed as a number.
  if (!Number.isFinite(value) || value <= 0) {
    throw new RenderRejected('A video needs the length of its audio, in seconds.');
  }
  if (value > MAX_DURATION_SEC) {
    // The time limit below is sized for MAX_DURATION_SEC of audio. Longer than
    // that and the render is killed halfway rather than refused up front, which
    // costs the machine four minutes and gives back nothing.
    throw new RenderRejected(
      `This renders audio up to ${MAX_DURATION_SEC} seconds long, and that track is ${Math.round(value)}.`,
    );
  }

  return value;
}

function clip(value: string): string {
  return value.length > 80 ? `${value.slice(0, 80)}...` : value;
}
