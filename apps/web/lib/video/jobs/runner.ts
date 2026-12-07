import { randomUUID } from 'node:crypto';
import { mkdir, readdir, readFile, rename, rm, stat } from 'node:fs/promises';
import { join } from 'node:path';

import { resolveFamily } from '@repo/core/taxonomy.ts';

import { dataDir } from '../../db.ts';
import { resolveAudioLocation, storeSongAudio } from '../../songs/audio.ts';
import { getSong, setSongAudio, type Song } from '../../songs/store.ts';
import {
  AssemblyError,
  concatClips,
  conformClip,
  frameCounts,
  lastFrame,
  muxSoundtrack,
  probe,
  segmentLevels,
  sliceAudio,
  validateFinal,
} from '../assemble.ts';
import { createLtxClient, LtxError, type LtxClient } from '../ltx/client.ts';
import { ltxSettings, MAX_DATA_URI_BYTES, POLL_INTERVAL_MS } from '../ltx/config.ts';
import { segmentPrompt, type Energy } from '../ltx/prompt.ts';
import { designScenes } from '../claude-scenes.ts';
import { renderVideo } from '../render.ts';
import {
  nextRunnableJob,
  segmentsOf,
  TERMINAL,
  updateJob,
  updateSegment,
  getJob,
  type VideoJob,
  type VideoSegment,
} from './store.ts';

/**
 * Runs music-video jobs, outside any request.
 *
 * A route handler creates a job and returns at once; this loop does the
 * minutes of work. State lives in SQLite, so the loop can stop at any point -
 * a crash, a restart, a deploy - and the next start resumes each job from its
 * segments: those with a remote id are polled again rather than resubmitted.
 *
 * Money rules, because each LTX submission is billed:
 *
 * - A segment is SUBMITTED at most once per confirmed attempt. Network errors,
 *   429s and 5xx answers to a submit are retried automatically, because the
 *   provider did not accept the job and so cannot have billed it. A job the
 *   provider accepted and then FAILED is not resubmitted automatically; the
 *   segment is marked failed and the user decides, with a fresh cost
 *   confirmation, whether to regenerate it.
 * - Nothing is marked completed until the final MP4 has been assembled,
 *   validated by ffprobe and stored.
 */

const MAX_SUBMIT_ATTEMPTS = 4;
const SEGMENT_TIMEOUT_MS = 25 * 60_000;
const MAX_RESULT_BYTES = 200 * 1024 * 1024;

export interface RunnerDeps {
  client?: LtxClient;
  sleep?: (ms: number) => Promise<void>;
  now?: () => number;
  pollIntervalMs?: number;
  log?: (message: string) => void;
  /** Claude's scene designer; injected in tests so no request is made. */
  designScenes?: typeof designScenes;
}

interface Resolved {
  client: LtxClient | null;
  sleep: (ms: number) => Promise<void>;
  now: () => number;
  pollIntervalMs: number;
  log: (message: string) => void;
  designScenes: typeof designScenes;
}

function resolve(deps: RunnerDeps): Resolved {
  const settings = ltxSettings();
  return {
    client:
      deps.client ??
      (settings.apiKey
        ? createLtxClient({ apiKey: settings.apiKey, baseUrl: settings.baseUrl })
        : null),
    sleep: deps.sleep ?? ((ms) => new Promise((done) => setTimeout(done, ms))),
    now: deps.now ?? Date.now,
    pollIntervalMs: deps.pollIntervalMs ?? POLL_INTERVAL_MS,
    log: deps.log ?? ((message) => console.log(`[video-jobs] ${message}`)),
    designScenes: deps.designScenes ?? designScenes,
  };
}

export function jobDir(jobId: string): string {
  return join(dataDir(), 'videos', jobId);
}

class Cancelled extends Error {}

function checkCancel(jobId: string): void {
  if (getJob(jobId)?.cancelRequested) throw new Cancelled();
}

function fail(job: VideoJob, code: string, message: string): void {
  updateJob(job.id, {
    status: 'failed',
    errorCode: code,
    errorMessage: message,
    completedAt: new Date().toISOString(),
  });
}

async function songAudio(song: Song): Promise<string> {
  if (song.audioFile === null) {
    // Generation could not keep the audio at the time; try once more now. A live
    // Space URL expires, so this can genuinely fail, and then the job says so.
    const stored = await storeSongAudio(song.id, song.sourceAudioUrl);
    setSongAudio(song.id, stored.location, stored.mime);
    return resolveAudioLocation(stored.location);
  }
  return resolveAudioLocation(song.audioFile);
}

function energies(levels: readonly number[]): Energy[] {
  const mean = levels.reduce((sum, level) => sum + level, 0) / Math.max(1, levels.length);
  return levels.map((level) => (level < mean - 3 ? 'low' : level > mean + 2 ? 'high' : 'medium'));
}

function backoffMs(attempt: number, retryAfterSec: number | null): number {
  if (retryAfterSec !== null) return Math.ceil(retryAfterSec * 1000);
  const base = Math.min(60_000, 2_000 * 2 ** attempt);
  return base + Math.floor(Math.random() * 1_000);
}

async function dataUri(file: string, mime: string): Promise<string> {
  const bytes = await readFile(file);
  const encoded = bytes.toString('base64');
  if (encoded.length > MAX_DATA_URI_BYTES) {
    throw new LtxError('too_large', `A segment encodes to ${encoded.length} bytes, over the 15 MB data-URI limit.`, {
      retryable: false,
    });
  }
  return `data:${mime};base64,${encoded}`;
}

function setProgress(job: VideoJob): void {
  const segments = segmentsOf(job.id);
  const done = segments.filter((segment) => segment.status === 'completed').length;
  const billed = segments.reduce((sum, segment) => sum + segment.billedSeconds, 0);
  updateJob(job.id, {
    completedSegments: done,
    billedSeconds: billed,
    progress: 0.05 + 0.85 * (done / Math.max(1, segments.length)),
  });
}

/** One segment through the provider: submit (if needed), poll, download. */
async function runSegment(job: VideoJob, segment: VideoSegment, dir: string, r: Resolved): Promise<void> {
  const client = r.client;
  if (client === null) throw new LtxError('auth', 'LTX_API_KEY is not set on the server.', { retryable: false });

  let current = segment;
  while (current.status !== 'completed' && current.status !== 'failed') {
    checkCancel(job.id);

    if (current.status === 'pending') {
      const waitUntil = current.nextAttemptAt ? Date.parse(current.nextAttemptAt) : 0;
      if (waitUntil > r.now()) await r.sleep(waitUntil - r.now());

      let imageUri: string | null = null;
      if (job.continuity === 'chained' && current.index > 0) {
        const previous = segmentsOf(job.id).find((s) => s.index === current.index - 1);
        if (previous?.videoFile) {
          const frame = join(dir, `frame-${current.index}.jpg`);
          await lastFrame(join(dir, previous.videoFile), frame);
          imageUri = await dataUri(frame, 'image/jpeg');
        }
      }

      try {
        const submitted = await client.submit({
          audioUri: await dataUri(join(dir, `audio-${current.index}.mp3`), 'audio/mpeg'),
          prompt: current.prompt,
          model: job.model ?? 'ltx-2-5-fast',
          resolution: job.resolution ?? '1280x720',
          fps: job.fps ?? 24,
          imageUri,
          cameraMotion: current.cameraMotion,
        });
        updateSegment(job.id, current.index, {
          status: 'submitted',
          remoteId: submitted.id,
          submittedAt: new Date(r.now()).toISOString(),
          attempts: current.attempts + 1,
          errorCode: null,
          errorMessage: null,
        });
        r.log(`job ${job.id} segment ${current.index}: submitted as ${submitted.id}`);
      } catch (cause) {
        const error = cause instanceof LtxError ? cause : new LtxError('network', String(cause));
        const attempts = current.attempts + 1;
        if (error.retryable && attempts < MAX_SUBMIT_ATTEMPTS) {
          updateSegment(job.id, current.index, {
            attempts,
            nextAttemptAt: new Date(r.now() + backoffMs(attempts, error.retryAfterSec)).toISOString(),
            errorCode: error.kind,
            errorMessage: error.message,
          });
        } else {
          updateSegment(job.id, current.index, {
            status: 'failed',
            attempts,
            errorCode: error.kind,
            errorMessage: error.message,
          });
        }
      }
    } else if (current.status === 'submitted' && current.remoteId) {
      await r.sleep(r.pollIntervalMs + Math.floor(Math.random() * 1_000));
      checkCancel(job.id);
      const since = current.submittedAt ? Date.parse(current.submittedAt) : r.now();
      try {
        const state = await client.status(current.remoteId);
        if (state.status === 'completed') {
          const raw = `raw-${current.index}.mp4`;
          await client.download(state.videoUrl, join(dir, raw), MAX_RESULT_BYTES);
          const info = await probe(join(dir, raw));
          if (!info.video) throw new LtxError('bad_response', 'The generated clip has no video stream.', { retryable: false });
          updateSegment(job.id, current.index, {
            status: 'completed',
            videoFile: raw,
            billedSeconds: Math.ceil(current.endSec - current.startSec - 1e-9),
          });
          setProgress(job);
          r.log(`job ${job.id} segment ${current.index}: completed`);
        } else if (state.status === 'failed') {
          updateSegment(job.id, current.index, {
            status: 'failed',
            errorCode: state.error.kind,
            errorMessage: state.error.message,
          });
        } else if (r.now() - since > SEGMENT_TIMEOUT_MS) {
          updateSegment(job.id, current.index, {
            status: 'failed',
            errorCode: 'timeout',
            errorMessage: `LTX had not finished this segment after ${SEGMENT_TIMEOUT_MS / 60_000} minutes.`,
          });
        }
      } catch (cause) {
        if (cause instanceof Cancelled) throw cause;
        const error = cause instanceof LtxError ? cause : new LtxError('network', String(cause));
        if (!error.retryable) {
          updateSegment(job.id, current.index, {
            status: 'failed',
            errorCode: error.kind,
            errorMessage: error.message,
          });
        }
        // A retryable error while POLLING costs nothing: the next loop polls again.
      }
    } else {
      updateSegment(job.id, current.index, {
        status: 'failed',
        errorCode: 'state',
        errorMessage: 'The segment was submitted but its remote id was lost.',
      });
    }
    current = segmentsOf(job.id).find((s) => s.index === segment.index) ?? current;
  }
}

async function generateLtx(job: VideoJob, dir: string, songFile: string, r: Resolved): Promise<boolean> {
  const segments = segmentsOf(job.id);

  updateJob(job.id, { status: 'preparing', progress: 0.02 });
  const boundaries = [segments[0]?.startSec ?? 0, ...segments.map((s) => s.endSec)];
  const levels = await segmentLevels(songFile, boundaries).catch(() => null);
  const feel = levels ? energies(levels) : null;
  for (const segment of segments) {
    if (segment.status === 'completed') continue;
    const slice = join(dir, `audio-${segment.index}.mp3`);
    if (!(await stat(slice).catch(() => null))) {
      await sliceAudio(songFile, segment.startSec, segment.endSec, slice);
    }
    if (segment.status === 'pending') {
      // Always derived from the job's brief, never from the stored segment
      // prompt, so preparing a job twice (a retry, a restart) cannot stack
      // the position and energy cues on top of each other.
      updateSegment(job.id, segment.index, {
        prompt: segmentPrompt(job.brief, segment.index, segments.length, feel?.[segment.index] ?? null),
      });
    }
  }

  updateJob(job.id, { status: 'generating' });
  setProgress(job);
  const pending = segmentsOf(job.id).filter((s) => s.status !== 'completed');
  if (job.continuity === 'chained') {
    for (const segment of pending) {
      await runSegment(job, segment, dir, r);
      if (segmentsOf(job.id).find((s) => s.index === segment.index)?.status === 'failed') break;
    }
  } else {
    const queue = [...pending];
    const workers = Array.from({ length: Math.min(ltxSettings().concurrency, queue.length) }, async () => {
      for (let next = queue.shift(); next; next = queue.shift()) await runSegment(job, next, dir, r);
    });
    await Promise.all(workers);
  }

  setProgress(job);
  const failed = segmentsOf(job.id).filter((s) => s.status !== 'completed');
  if (failed.length > 0) {
    const first = failed[0];
    fail(
      job,
      first?.errorCode ?? 'segment_failed',
      `${failed.length} of ${segments.length} segment(s) did not generate` +
        (first?.errorMessage ? `: ${first.errorMessage}` : '.') +
        ' Completed segments are kept; retry regenerates only the failed ones.',
    );
    return false;
  }
  return true;
}

async function assembleLtx(job: VideoJob, dir: string, songFile: string, durationSec: number): Promise<string> {
  updateJob(job.id, { status: 'assembling', progress: 0.92 });
  const segments = segmentsOf(job.id);
  const [width, height] = (job.resolution ?? '1280x720').split('x').map(Number) as [number, number];
  const fps = job.fps ?? 24;
  const boundaries = [0, ...segments.map((s) => s.endSec)];
  boundaries[boundaries.length - 1] = durationSec;
  const frames = frameCounts(boundaries, fps);

  const conformed: string[] = [];
  for (const segment of segments) {
    const out = join(dir, `conformed-${segment.index}.mp4`);
    await conformClip(join(dir, segment.videoFile ?? ''), out, { width, height, fps }, frames[segment.index] ?? 1);
    conformed.push(out);
  }
  const joined = join(dir, 'joined.mp4');
  await concatClips(conformed, join(dir, 'clips.txt'), joined);
  const final = join(dir, 'final.mp4');
  await muxSoundtrack(joined, songFile, final, durationSec);
  await validateFinal(final, durationSec, fps);
  return final;
}

async function renderProcedural(
  job: VideoJob,
  song: Song,
  dir: string,
  songFile: string,
  durationSec: number,
  images: readonly string[] = [],
): Promise<string> {
  updateJob(job.id, { status: 'generating', progress: 0.1 });
  const family = song.styleSlug ? resolveFamily(song.styleSlug) : null;
  const [low, high] = family?.typicalTempoRange ?? [0, 0];
  const tempo = song.tempoBpm ?? (low + high > 0 ? (low + high) / 2 : null);
  if (tempo === null) {
    throw new AssemblyError('No tempo is recorded for this song, so there is no beat grid to cut to.');
  }
  const out = join(dir, 'final.mp4');
  await renderVideo(
    {
      audioUrl: '',
      title: song.title,
      durationSec,
      tempoBpm: tempo,
      downbeatOffsetMs: song.downbeatOffsetMs ?? 0,
      pulsesPerBar: song.pulsesPerBar ?? 4,
      label: song.styleSlug,
    },
    { audioFile: songFile, outFile: out, images },
  );
  updateJob(job.id, { status: 'assembling', progress: 0.92 });
  await validateFinal(out, durationSec, 30);
  return out;
}

async function cleanup(dir: string, keep: ReadonlySet<string>): Promise<void> {
  for (const name of await readdir(dir).catch(() => [] as string[])) {
    if (!keep.has(name)) await rm(join(dir, name), { force: true, recursive: true });
  }
}

export async function processJob(job: VideoJob, deps: RunnerDeps = {}): Promise<void> {
  const r = resolve(deps);
  const dir = jobDir(job.id);
  await mkdir(dir, { recursive: true });

  try {
    checkCancel(job.id);
    const song = getSong(job.songId);
    if (song === null) {
      fail(job, 'song_missing', 'The song this video was for no longer exists.');
      return;
    }
    const songFile = await songAudio(song).catch((cause: unknown) => {
      throw new AssemblyError(
        `The song's audio could not be read: ${cause instanceof Error ? cause.message : String(cause)}`,
      );
    });
    const songInfo = await probe(songFile);
    const durationSec = songInfo.audio?.durationSec || songInfo.durationSec;

    let final: string;
    let claudeCostUsd = 0;
    if (job.provider === 'procedural') {
      final = await renderProcedural(job, song, dir, songFile, durationSec);
    } else if (job.provider === 'claude') {
      updateJob(job.id, { status: 'preparing', progress: 0.05 });
      const scenes = await r.designScenes({
        brief: job.brief ?? '',
        title: song.title,
        durationSec,
        dir: join(dir, 'scenes'),
      });
      claudeCostUsd = scenes.costUsd;
      r.log(`job ${job.id}: Claude (${scenes.model}) drew ${scenes.images.length} scenes for $${scenes.costUsd.toFixed(3)}`);
      checkCancel(job.id);
      final = await renderProcedural(job, song, dir, songFile, durationSec, scenes.images);
    } else {
      if (!(await generateLtx(job, dir, songFile, r))) return;
      final = await assembleLtx(job, dir, songFile, durationSec);
    }

    const stored = `${randomUUID()}.mp4`;
    await rename(final, join(dir, stored));
    const finished = getJob(job.id);
    const billed = finished?.billedSeconds ?? 0;
    updateJob(job.id, {
      status: 'completed',
      progress: 1,
      videoFile: stored,
      videoDurationSec: durationSec,
      actualCostUsd:
        job.provider === 'ltx' && job.pricePerSecondUsd !== null
          ? Math.ceil(billed * job.pricePerSecondUsd * 100 - 1e-9) / 100
          : Math.ceil(claudeCostUsd * 100) / 100,
      completedAt: new Date().toISOString(),
      errorCode: null,
      errorMessage: null,
    });
    await cleanup(dir, new Set([stored]));
    r.log(`job ${job.id}: completed`);
  } catch (cause) {
    if (cause instanceof Cancelled) {
      updateJob(job.id, { status: 'cancelled', completedAt: new Date().toISOString() });
      await cleanup(dir, new Set());
      r.log(`job ${job.id}: cancelled`);
      return;
    }
    const message = cause instanceof Error ? cause.message : String(cause);
    const code = cause instanceof AssemblyError ? 'assembly' : cause instanceof LtxError ? cause.kind : 'internal';
    fail(job, code, message);
    r.log(`job ${job.id}: failed (${code}) ${message}`);
  }
}

/** Work through every unfinished job, oldest first, until none is left. */
export async function runPending(deps: RunnerDeps = {}): Promise<void> {
  for (let job = nextRunnableJob(); job !== null; job = nextRunnableJob()) {
    state().current = job.id;
    try {
      await processJob(job, deps);
    } finally {
      state().current = null;
    }
    const after = getJob(job.id);
    if (after && !TERMINAL.has(after.status)) {
      // Defensive: processJob always ends a job; never spin on one that it did not.
      fail(after, 'internal', 'The job runner stopped without finishing this job.');
    }
  }
}

interface RunnerState {
  running: Promise<void> | null;
  /** The job being processed right now, if any. */
  current: string | null;
}

const GLOBAL = globalThis as typeof globalThis & { __mixzenVideoRunner?: RunnerState };

function state(): RunnerState {
  return (GLOBAL.__mixzenVideoRunner ??= { running: null, current: null });
}

/**
 * Start the loop if it is not already running. Called by the routes that
 * create or retry a job and by the status route, so a server restart picks up
 * unfinished jobs the first time anyone looks at one. Held on globalThis so a
 * dev-server hot reload cannot start a second loop.
 */
export function kickRunner(deps: RunnerDeps = {}): void {
  // An explicit off switch: API tests create jobs without letting a runner
  // reach the real provider with a test key.
  if (process.env['MIXZEN_VIDEO_RUNNER'] === 'off') return;
  const current = state();
  if (current.running) return;
  current.running = runPending(deps)
    .catch((cause: unknown) => console.error('[video-jobs] runner stopped:', cause))
    .finally(() => {
      current.running = null;
    });
}

/** True when the runner is working on this job at this moment. */
export function isProcessing(jobId: string): boolean {
  return state().current === jobId;
}

/** Wait for the loop to go idle. For tests and orderly shutdown. */
export async function runnerIdle(): Promise<void> {
  await state().running;
}
