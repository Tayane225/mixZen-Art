import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';

import { closeDatabase, openDatabase } from '../../lib/db.ts';
import { CREATOR_HEADER, creatorToken, resetSecretForTests } from '../../lib/identity.ts';
import { resetRateLimits } from '../../lib/ratelimit.ts';
import { insertSong, type Song } from '../../lib/songs/store.ts';
import { POST as publish } from './market/route.ts';
import { POST as session } from './session/route.ts';
import { GET as getSongRoute } from './songs/[id]/route.ts';
import { POST as estimate } from './songs/[id]/videos/estimate/route.ts';
import { POST as createVideo } from './songs/[id]/videos/route.ts';
import { GET as jobStatus } from './video-jobs/[id]/route.ts';
import { POST as cancelJob } from './video-jobs/[id]/cancel/route.ts';
import { POST as retryJob } from './video-jobs/[id]/retry/route.ts';

/**
 * The studio's API routes, called directly: ownership, cost confirmation,
 * idempotency and publishing rules, with no provider and no network. The job
 * runner is not exercised here (it has its own end-to-end test); creating a
 * job only records it.
 */

const OWNER = '0f9c3a1e-5b2d-4c8e-9a7b-1d2e3f4a5b6c';
const STRANGER = '11111111-2222-4333-8444-555555555555';
let root: string;
let originalCwd: string;
let song: Song;

function request(path: string, creator: string | null, body?: unknown, method = 'POST'): Request {
  const headers: Record<string, string> = { 'content-type': 'application/json' };
  if (creator) headers[CREATOR_HEADER] = creatorToken(creator);
  return new Request(`http://localhost${path}`, {
    method,
    headers,
    ...(body === undefined ? {} : { body: JSON.stringify(body) }),
  });
}

const ctx = (id: string) => ({ params: Promise.resolve({ id }) });

beforeAll(async () => {
  root = await mkdtemp(join(tmpdir(), 'mixzen-routes-'));
  process.env['MIXZEN_DATA_DIR'] = join(root, 'data');
  process.env['MIXZEN_SECRET'] = 'routes-test-secret-at-least-32-characters';
  process.env['LTX_API_KEY'] = 'test-key';
  // Jobs are recorded, never run: no request may reach the real provider.
  process.env['MIXZEN_VIDEO_RUNNER'] = 'off';
  resetSecretForTests();
  originalCwd = process.cwd();
  // Publishing copies into <cwd>/public/market; keep that inside the temp dir.
  process.chdir(root);
  await mkdir(join(root, 'data', 'songs'), { recursive: true });
  // A few bytes stand in for the audio; the routes under test never decode it.
  await writeFile(join(root, 'data', 'songs', 'song-1.mp3'), Buffer.alloc(2048, 7));
});

afterAll(async () => {
  closeDatabase();
  process.chdir(originalCwd);
  for (const key of ['MIXZEN_DATA_DIR', 'MIXZEN_SECRET', 'LTX_API_KEY', 'MIXZEN_VIDEO_RUNNER']) {
    delete process.env[key];
  }
  resetSecretForTests();
  await rm(root, { recursive: true, force: true });
});

beforeEach(() => {
  closeDatabase();
  openDatabase(join(root, `routes-${Math.random().toString(36).slice(2)}.db`));
  resetRateLimits();
  song = {
    id: 'song-1',
    creatorId: OWNER,
    title: 'Owned',
    prompt: '',
    lyrics: '',
    language: 'unknown',
    styleSlug: 'samba',
    styleConfident: true,
    tempoBpm: 120,
    pulsesPerBar: 4,
    downbeatOffsetMs: null,
    meterMeasured: false,
    caption: 'samba',
    durationSec: 60,
    provenance: { layer: 'cache', backend: 'cache', generatedAt: '2026-09-01', caption: 'samba' },
    sourceAudioUrl: '/cache/samba-pt.mp3',
    audioFile: 'data:songs/song-1.mp3',
    audioMime: 'audio/mpeg',
    createdAt: '2026-11-18T00:00:00Z',
  };
  insertSong(song);
});

describe('session', () => {
  it('hands a client a creator token and the same identity back', async () => {
    const first = await session(request('/api/session', null));
    const { creatorToken: token } = (await first.json()) as { creatorToken: string };
    expect(first.headers.get('set-cookie')).toMatch(/HttpOnly/);
    const again = await session(
      new Request('http://localhost/api/session', { method: 'POST', headers: { [CREATOR_HEADER]: token } }),
    );
    expect(((await again.json()) as { creatorToken: string }).creatorToken).toBe(token);
  });

  it('stops a client that keeps minting identities', async () => {
    const statuses: number[] = [];
    for (let i = 0; i < 21; i += 1) statuses.push((await session(request('/api/session', null))).status);
    expect(statuses.slice(0, 20).every((status) => status === 200)).toBe(true);
    expect(statuses[20]).toBe(429);
  });
});

describe('a song belongs to its creator', () => {
  it('is visible to its creator and a 404 to anyone else', async () => {
    expect((await getSongRoute(request('/api/songs/song-1', OWNER, undefined, 'GET'), ctx('song-1'))).status).toBe(200);
    expect((await getSongRoute(request('/api/songs/song-1', STRANGER, undefined, 'GET'), ctx('song-1'))).status).toBe(404);
    expect((await getSongRoute(request('/api/songs/song-1', null, undefined, 'GET'), ctx('song-1'))).status).toBe(404);
  });

  it('cannot be made into a video by someone else', async () => {
    const response = await createVideo(
      request('/api/songs/song-1/videos', STRANGER, { idempotencyKey: 'stranger-key-1', confirmedCostUsd: 99 }),
      ctx('song-1'),
    );
    expect(response.status).toBe(404);
  });
});

describe('creating a music video', () => {
  it('estimates without side effects', async () => {
    const response = await estimate(
      request('/api/songs/song-1/videos/estimate', OWNER, { provider: 'ltx', resolution: '720p' }),
      ctx('song-1'),
    );
    const body = (await response.json()) as { costUsd: number; segments: unknown[]; available: boolean };
    expect(response.status).toBe(200);
    expect(body.available).toBe(true);
    expect(body.segments.length).toBeGreaterThan(1);
    expect(body.costUsd).toBeGreaterThan(0);
  });

  it('refuses to start a paid job without a confirmed cost', async () => {
    const response = await createVideo(
      request('/api/songs/song-1/videos', OWNER, { idempotencyKey: 'no-confirmation' }),
      ctx('song-1'),
    );
    expect(response.status).toBe(409);
  });

  it('says a Claude video is unavailable while no Anthropic key is set', async () => {
    delete process.env['ANTHROPIC_API_KEY'];
    const response = await estimate(
      request('/api/songs/song-1/videos/estimate', OWNER, { provider: 'claude' }),
      ctx('song-1'),
    );
    const body = (await response.json()) as { available: boolean; unavailableReason: string };
    expect(body.available).toBe(false);
    expect(body.unavailableReason).toContain('ANTHROPIC_API_KEY');
  });

  it('prices a Claude video at its ceiling, and starts it only once that is confirmed', async () => {
    process.env['ANTHROPIC_API_KEY'] = 'test-key';
    try {
      const estimated = await estimate(
        request('/api/songs/song-1/videos/estimate', OWNER, { provider: 'claude' }),
        ctx('song-1'),
      );
      const body = (await estimated.json()) as { available: boolean; costUsd: number; model: string };
      expect(body.available).toBe(true);
      expect(body.model).toBe('claude-opus-5-5');
      expect(body.costUsd).toBeGreaterThan(0);

      const unconfirmed = await createVideo(
        request('/api/songs/song-1/videos', OWNER, { provider: 'claude', idempotencyKey: 'claude-key-1' }),
        ctx('song-1'),
      );
      expect(unconfirmed.status).toBe(409);

      const started = await createVideo(
        request('/api/songs/song-1/videos', OWNER, {
          provider: 'claude',
          idempotencyKey: 'claude-key-2',
          confirmedCostUsd: body.costUsd,
        }),
        ctx('song-1'),
      );
      const { job } = (await started.json()) as { job: { kind: string; provider: string; provenanceLabel: string } };
      expect(started.status).toBe(202);
      expect(job.kind).toBe('ai');
      expect(job.provider).toBe('claude');
      expect(job.provenanceLabel).toContain('drawn by Claude');
    } finally {
      delete process.env['ANTHROPIC_API_KEY'];
    }
  });

  it('refuses a confirmation below the estimate', async () => {
    const response = await createVideo(
      request('/api/songs/song-1/videos', OWNER, { idempotencyKey: 'too-little-1', confirmedCostUsd: 0.01 }),
      ctx('song-1'),
    );
    expect(response.status).toBe(409);
  });

  it('starts once per idempotency key, and refuses a second concurrent job', async () => {
    const body = { provider: 'ltx', idempotencyKey: 'confirmed-key-1', confirmedCostUsd: 100 };
    const first = await createVideo(request('/api/songs/song-1/videos', OWNER, body), ctx('song-1'));
    expect(first.status).toBe(202);
    const { job } = (await first.json()) as { job: { id: string; kind: string; estimatedCostUsd: number } };
    expect(job.kind).toBe('ai');

    const replay = await createVideo(request('/api/songs/song-1/videos', OWNER, body), ctx('song-1'));
    expect(replay.status).toBe(200);
    expect(((await replay.json()) as { job: { id: string } }).job.id).toBe(job.id);

    const another = await createVideo(
      request('/api/songs/song-1/videos', OWNER, { ...body, idempotencyKey: 'confirmed-key-2' }),
      ctx('song-1'),
    );
    expect(another.status).toBe(409);

    // Status for the owner only.
    expect((await jobStatus(request(`/api/video-jobs/${job.id}`, OWNER, undefined, 'GET'), ctx(job.id))).status).toBe(200);
    expect((await jobStatus(request(`/api/video-jobs/${job.id}`, STRANGER, undefined, 'GET'), ctx(job.id))).status).toBe(404);

    // The job's status response never carries the creator id.
    const view = await (await jobStatus(request(`/api/video-jobs/${job.id}`, OWNER, undefined, 'GET'), ctx(job.id))).text();
    expect(view).not.toContain(OWNER);
  });

  it('cancels a queued job at once', async () => {
    const created = await createVideo(
      request('/api/songs/song-1/videos', OWNER, { provider: 'ltx', idempotencyKey: 'cancel-key-1', confirmedCostUsd: 100 }),
      ctx('song-1'),
    );
    const { job } = (await created.json()) as { job: { id: string } };
    // The runner was kicked; give it no chance to have started this one by
    // cancelling immediately.
    const response = await cancelJob(request(`/api/video-jobs/${job.id}/cancel`, OWNER), ctx(job.id));
    const body = (await response.json()) as { job: { status: string; cancelRequested: boolean } };
    expect(response.status).toBe(200);
    expect(body.job.cancelRequested).toBe(true);
  });

  it('retries only a job that failed', async () => {
    const created = await createVideo(
      request('/api/songs/song-1/videos', OWNER, { provider: 'ltx', idempotencyKey: 'retry-key-1', confirmedCostUsd: 100 }),
      ctx('song-1'),
    );
    const { job } = (await created.json()) as { job: { id: string } };
    const response = await retryJob(request(`/api/video-jobs/${job.id}/retry`, OWNER, {}), ctx(job.id));
    expect(response.status).toBe(409);
    expect((await retryJob(request(`/api/video-jobs/${job.id}/retry`, STRANGER, {}), ctx(job.id))).status).toBe(404);
  });

  it('counts a retry against the same limit as starting a paid job', async () => {
    let jobId = '';
    for (let i = 0; i < 4; i += 1) {
      const response = await createVideo(
        request('/api/songs/song-1/videos', OWNER, { provider: 'ltx', idempotencyKey: `limit-key-${i}`, confirmedCostUsd: 100 }),
        ctx('song-1'),
      );
      if (i === 0) jobId = ((await response.json()) as { job: { id: string } }).job.id;
    }
    const response = await retryJob(request(`/api/video-jobs/${jobId}/retry`, OWNER, {}), ctx(jobId));
    expect(response.status).toBe(429);
    expect(response.headers.get('retry-after')).not.toBeNull();
  });
});

describe('publishing to the marketplace', () => {
  const listing = {
    songId: 'song-1',
    title: 'Owned',
    seller: 'Ama',
    priceMinor: 450,
    currency: 'GBP',
    rightsConfirmed: true,
  };

  it('refuses the old body that named only a source URL', async () => {
    const response = await publish(request('/api/market', OWNER, { sourceUrl: '/cache/x.mp3', title: 't' }));
    expect(response.status).toBe(400);
  });

  it('requires the rights confirmation', async () => {
    const response = await publish(request('/api/market', OWNER, { ...listing, rightsConfirmed: false }));
    expect(response.status).toBe(400);
    expect(((await response.json()) as { error: string }).error).toMatch(/rights/);
  });

  it('refuses a song that is not yours', async () => {
    expect((await publish(request('/api/market', STRANGER, listing))).status).toBe(404);
  });

  it('publishes once; publishing again answers with the same listing', async () => {
    const first = await publish(request('/api/market', OWNER, { ...listing, description: 'A samba.' }));
    expect(first.status).toBe(201);
    const created = (await first.json()) as { listing: { id: string; description: string }; alreadyPublished: boolean };
    expect(created.alreadyPublished).toBe(false);
    expect(created.listing.description).toBe('A samba.');

    const second = await publish(request('/api/market', OWNER, listing));
    expect(second.status).toBe(200);
    const again = (await second.json()) as { listing: { id: string }; alreadyPublished: boolean };
    expect(again.alreadyPublished).toBe(true);
    expect(again.listing.id).toBe(created.listing.id);
  });

  it('refuses to attach a video that is not finished', async () => {
    const created = await createVideo(
      request('/api/songs/song-1/videos', OWNER, { provider: 'ltx', idempotencyKey: 'attach-key-1', confirmedCostUsd: 100 }),
      ctx('song-1'),
    );
    const { job } = (await created.json()) as { job: { id: string } };
    const response = await publish(request('/api/market', OWNER, { ...listing, videoJobId: job.id }));
    expect(response.status).toBe(400);
    expect(((await response.json()) as { error: string }).error).toMatch(/finished/);
  });
});
