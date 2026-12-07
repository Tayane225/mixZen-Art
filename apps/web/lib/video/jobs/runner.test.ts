import { execFileSync } from 'node:child_process';
import { existsSync } from 'node:fs';
import { mkdir, mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';

import { closeDatabase, openDatabase } from '../../db.ts';
import { resetSecretForTests } from '../../identity.ts';
import { insertSong, type Song } from '../../songs/store.ts';
import { probe, runTool } from '../assemble.ts';
import { LtxError, type LtxClient, type SubmitRequest } from '../ltx/client.ts';
import { createVideoJob, readOptions } from './create.ts';
import { jobDir, runPending } from './runner.ts';
import { getJob, rearmFailedSegments, requestCancel, segmentsOf, updateJob } from './store.ts';

function hasFfmpeg(): boolean {
  try {
    execFileSync('ffmpeg', ['-version'], { stdio: 'ignore' });
    return true;
  } catch {
    return existsSync('C:\\ffmpeg\\bin\\ffmpeg.exe');
  }
}

const SONG_HZ = 330;
const CLIP_HZ = 1000;
const SONG_SEC = 25;

let root: string;
let clipLong: string;
let clipShort: string;

/** Energy of one frequency in a mono float buffer (Goertzel). */
function power(samples: Float32Array, rate: number, hz: number): number {
  const coefficient = 2 * Math.cos((2 * Math.PI * hz) / rate);
  let s1 = 0;
  let s2 = 0;
  for (const sample of samples) {
    const s0 = sample + coefficient * s1 - s2;
    s2 = s1;
    s1 = s0;
  }
  return s1 * s1 + s2 * s2 - coefficient * s1 * s2;
}

async function audioOf(file: string): Promise<Float32Array> {
  const { stdout } = await runTool('ffmpeg', [
    '-hide_banner', '-loglevel', 'error', '-i', file, '-vn', '-ac', '1', '-ar', '8000', '-f', 'f32le', 'pipe:1',
  ]);
  return new Float32Array(stdout.buffer, stdout.byteOffset, Math.floor(stdout.length / 4));
}

interface Fake extends LtxClient {
  submitted: SubmitRequest[];
}

function fakeClient(options: { failIds?: Set<string>; rateLimitFirst?: boolean; clip?: string } = {}): Fake {
  let count = 0;
  let limited = options.rateLimitFirst ?? false;
  const polls = new Map<string, number>();
  const fake: Fake = {
    submitted: [],
    async submit(request) {
      if (limited) {
        limited = false;
        throw new LtxError('rate_limited', 'queue full', { retryAfterSec: 0 });
      }
      fake.submitted.push(request);
      count += 1;
      return { id: `remote-${count}`, createdAt: '' };
    },
    async status(id) {
      const seen = (polls.get(id) ?? 0) + 1;
      polls.set(id, seen);
      if (seen === 1) return { status: 'processing', id };
      if (options.failIds?.has(id)) {
        return {
          status: 'failed',
          id,
          error: new LtxError('content_filtered', 'filtered', { retryable: false }),
        };
      }
      return { status: 'completed', id, videoUrl: `https://storage.example.com/${id}.mp4` };
    },
    async download(_url, destination) {
      await runTool('ffmpeg', ['-hide_banner', '-loglevel', 'error', '-y', '-i', options.clip ?? clipShort, '-c', 'copy', destination]);
    },
  };
  return fake;
}

const run = (client: LtxClient) => runPending({ client, sleep: async () => {}, pollIntervalMs: 0, log: () => {} });

describe.skipIf(!hasFfmpeg())('music-video job runner (real ffmpeg, fake provider)', () => {
  beforeAll(async () => {
    root = await mkdtemp(join(tmpdir(), 'mixzen-runner-'));
    process.env['MIXZEN_DATA_DIR'] = join(root, 'data');
    process.env['MIXZEN_SECRET'] = 'test-secret-that-is-at-least-32-characters-long';
    process.env['LTX_API_KEY'] = 'test-key';
    resetSecretForTests();
    await mkdir(join(root, 'data', 'songs'), { recursive: true });
    await mkdir(join(root, 'clips'), { recursive: true });
    // Generated clips carry a 1 kHz tone so the test can prove it never
    // reaches the final soundtrack.
    for (const [name, seconds] of [['long', 30], ['short', 5]] as const) {
      await runTool('ffmpeg', [
        '-hide_banner', '-loglevel', 'error', '-y',
        '-f', 'lavfi', '-i', `testsrc=size=320x180:rate=24:duration=${seconds}`,
        '-f', 'lavfi', '-i', `sine=frequency=${CLIP_HZ}:duration=${seconds}`,
        '-c:v', 'libx264', '-preset', 'ultrafast', '-c:a', 'aac', '-shortest',
        join(root, 'clips', `${name}.mp4`),
      ]);
    }
    clipLong = join(root, 'clips', 'long.mp4');
    clipShort = join(root, 'clips', 'short.mp4');
  }, 120_000);

  afterAll(async () => {
    closeDatabase();
    for (const key of ['MIXZEN_DATA_DIR', 'MIXZEN_SECRET', 'LTX_API_KEY']) delete process.env[key];
    resetSecretForTests();
    await rm(root, { recursive: true, force: true });
  });

  let song: Song;
  beforeEach(async () => {
    closeDatabase();
    openDatabase(join(root, `db-${Math.random().toString(36).slice(2)}.db`));
    const id = `song-${Math.random().toString(36).slice(2)}`;
    await runTool('ffmpeg', [
      '-hide_banner', '-loglevel', 'error', '-y', '-f', 'lavfi',
      '-i', `sine=frequency=${SONG_HZ}:duration=${SONG_SEC}`, '-ac', '2', '-ar', '44100',
      '-c:a', 'libmp3lame', '-b:a', '128k', join(root, 'data', 'songs', `${id}.mp3`),
    ]);
    song = {
      id,
      creatorId: 'creator-a',
      title: 'Test Song',
      prompt: 'bright',
      lyrics: '',
      language: 'unknown',
      styleSlug: 'samba',
      styleConfident: true,
      tempoBpm: 120,
      pulsesPerBar: 4,
      downbeatOffsetMs: null,
      meterMeasured: false,
      caption: 'samba',
      durationSec: SONG_SEC,
      provenance: { layer: 'live', backend: 'zerogpu', generatedAt: '2026-11-18T00:00:00Z', caption: 'samba' },
      sourceAudioUrl: 'https://ace-step-ace-step.hf.space/x.mp3',
      audioFile: `data:songs/${id}.mp3`,
      audioMime: 'audio/mpeg',
      createdAt: '2026-11-18T00:00:00Z',
    };
    insertSong(song);
  });

  async function newJob(): Promise<string> {
    const options = readOptions({ provider: 'ltx', style: 'cinematic', resolution: '720p' });
    const { job } = await createVideoJob(song, 'creator-a', options, `key-${Math.random()}`, 1000);
    // Small frames keep the test fast; the arithmetic is the same at 720p.
    updateJob(job.id, { resolution: '320x180' });
    return job.id;
  }

  it('assembles every segment onto the ORIGINAL song, at its exact length', async () => {
    const id = await newJob();
    const client = fakeClient({ clip: clipLong });
    await run(client);

    const job = getJob(id);
    expect(job?.status).toBe('completed');
    expect(job?.segmentCount).toBe(2); // 120 bpm, 20 s limit: cut on the 8-bar line at 16 s
    // Billed per segment, each rounded UP to a whole second, at $0.09/s. The
    // MP3 probes a few milliseconds past 25 s (encoder padding), so the 9-odd
    // second tail bills as 10: the conservative reading, by design.
    const billed = segmentsOf(id).reduce((sum, s) => sum + Math.ceil(s.endSec - s.startSec - 1e-9), 0);
    expect(segmentsOf(id)[0]?.endSec).toBeCloseTo(16, 6);
    expect(job?.actualCostUsd).toBeCloseTo(billed * 0.09, 6);

    const final = join(jobDir(id), job?.videoFile ?? '');
    const info = await probe(final);
    expect(info.video?.codec).toBe('h264');
    expect(info.audio?.codec).toBe('aac');
    expect(info.audio?.durationSec).toBeCloseTo(SONG_SEC, 1);
    expect(Math.abs((info.video?.durationSec ?? 0) - SONG_SEC)).toBeLessThan(0.15);

    // The soundtrack is the song (330 Hz), not the generated clips (1 kHz).
    const audio = await audioOf(final);
    const window = audio.subarray(8000 * 2, 8000 * 4);
    expect(power(window, 8000, SONG_HZ)).toBeGreaterThan(50 * power(window, 8000, CLIP_HZ));

    // Each request carried its own slice of audio; the second continued from the first.
    expect(client.submitted).toHaveLength(2);
    expect(client.submitted[0]?.audioUri).toMatch(/^data:audio\/mpeg;base64,/);
    expect(client.submitted[0]?.imageUri ?? null).toBeNull();
    expect(client.submitted[1]?.imageUri).toMatch(/^data:image\/jpeg;base64,/);
  }, 180_000);

  it('holds the last frame when a generated clip comes back short', async () => {
    const id = await newJob();
    await run(fakeClient({ clip: clipShort }));
    const job = getJob(id);
    expect(job?.status).toBe('completed');
    const info = await probe(join(jobDir(id), job?.videoFile ?? ''));
    expect(Math.abs((info.video?.durationSec ?? 0) - SONG_SEC)).toBeLessThan(0.15);
  }, 180_000);

  it('fails a job whose segment the provider rejected, and a retry regenerates only that segment', async () => {
    const id = await newJob();
    const first = fakeClient({ failIds: new Set(['remote-2']) });
    await run(first);

    let job = getJob(id);
    expect(job?.status).toBe('failed');
    expect(job?.errorCode).toBe('content_filtered');
    expect(segmentsOf(id).map((s) => s.status)).toEqual(['completed', 'failed']);

    expect(rearmFailedSegments(id)).toBe(1);
    const second = fakeClient();
    await run(second);

    job = getJob(id);
    expect(job?.status).toBe('completed');
    expect(second.submitted).toHaveLength(1); // the completed segment was not paid for twice
  }, 180_000);

  it('retries a submission the provider refused with 429', async () => {
    const id = await newJob();
    const client = fakeClient({ rateLimitFirst: true });
    await run(client);
    expect(getJob(id)?.status).toBe('completed');
    expect(segmentsOf(id)[0]?.attempts).toBe(2);
  }, 180_000);

  it('animates the scenes Claude drew over the ORIGINAL song, and records what they cost', async () => {
    process.env['ANTHROPIC_API_KEY'] = 'test-key';
    try {
      const { job } = await createVideoJob(
        song,
        'creator-a',
        readOptions({ provider: 'claude', style: 'abstract', prompt: 'red rooms' }),
        `key-${Math.random()}`,
        1,
      );
      const asked: string[] = [];
      // Stands in for Claude: three plain red stills, so the frames can be told
      // apart from the procedural backdrops (samba's palette has no red).
      const designScenes = async (request: { brief: string; dir: string }) => {
        asked.push(request.brief);
        await mkdir(request.dir, { recursive: true });
        const images: string[] = [];
        for (const index of [0, 1, 2]) {
          const file = join(request.dir, `scene-${index}.png`);
          await runTool('ffmpeg', ['-hide_banner', '-loglevel', 'error', '-y', '-f', 'lavfi', '-i', 'color=c=0xc81e1e:s=864x486', '-frames:v', '1', file]);
          images.push(file);
        }
        return { images, costUsd: 0.1234, model: 'claude-opus-5-5' };
      };
      await runPending({ sleep: async () => {}, pollIntervalMs: 0, log: () => {}, designScenes });

      const done = getJob(job.id);
      expect(done?.status).toBe('completed');
      expect(done?.actualCostUsd).toBe(0.13);
      expect(asked[0]).toContain('red rooms');

      const final = join(jobDir(job.id), done?.videoFile ?? '');
      const info = await probe(final);
      expect(Math.abs((info.video?.durationSec ?? 0) - SONG_SEC)).toBeLessThan(0.5);
      const audio = await audioOf(final);
      expect(power(audio.subarray(8000 * 2, 8000 * 4), 8000, SONG_HZ)).toBeGreaterThan(0);

      // The average colour of a frame mid-song is the scenes' red.
      const { stdout } = await runTool('ffmpeg', [
        '-hide_banner', '-loglevel', 'error', '-ss', '10', '-i', final, '-frames:v', '1',
        '-vf', 'scale=1:1', '-f', 'rawvideo', '-pix_fmt', 'rgb24', 'pipe:1',
      ]);
      const [red = 0, green = 0, blue = 0] = stdout;
      expect(red).toBeGreaterThan(green + 40);
      expect(red).toBeGreaterThan(blue + 40);
    } finally {
      delete process.env['ANTHROPIC_API_KEY'];
    }
  }, 300_000);

  it('cancels a job before anything is submitted', async () => {
    const id = await newJob();
    requestCancel(id);
    const client = fakeClient();
    await run(client);
    expect(getJob(id)?.status).toBe('cancelled');
    expect(client.submitted).toHaveLength(0);
  }, 60_000);
});
