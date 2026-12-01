import { clientKey, jsonObject, preflight, reply } from '../../../../../lib/http.ts';
import { readCreator } from '../../../../../lib/identity.ts';
import { rateLimit } from '../../../../../lib/ratelimit.ts';
import { getOwnedSong } from '../../../../../lib/songs/store.ts';
import { createVideoJob, readOptions, VideoRequestRejected } from '../../../../../lib/video/jobs/create.ts';
import { kickRunner } from '../../../../../lib/video/jobs/runner.ts';
import { activeJobForSong, jobsForSong } from '../../../../../lib/video/jobs/store.ts';
import { jobView } from '../../../../../lib/video/jobs/view.ts';

/**
 * Start a music video of this song (POST), or list its videos (GET).
 *
 * POST requires, besides ownership:
 * - `idempotencyKey` (body) or an Idempotency-Key header: the same key returns
 *   the job it already created, so a double click or a retried request can
 *   never start, and bill, a second job;
 * - `confirmedCostUsd`: the estimate the user agreed to. A plan that now costs
 *   more answers 409 with the new figure instead of starting.
 * The job runs outside this request; the answer is 202 with the job to poll.
 */

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

const JOBS_PER_MINUTE = 4;

interface Context {
  params: Promise<{ id: string }>;
}

export function OPTIONS(request: Request) {
  return preflight(request, 'GET, POST');
}

export async function GET(request: Request, context: Context) {
  const { id } = await context.params;
  const creator = readCreator(request);
  const song = getOwnedSong(id, creator);
  if (song === null || creator === null) return reply(request, { error: 'No such song.' }, 404);
  return reply(request, jobsForSong(song.id, creator).map(jobView), 200, {
    'cache-control': 'no-store',
  });
}

export async function POST(request: Request, context: Context) {
  const { id } = await context.params;
  const creator = readCreator(request);
  const song = getOwnedSong(id, creator);
  if (song === null || creator === null) return reply(request, { error: 'No such song.' }, 404);

  const limited = rateLimit(`videos:${clientKey(request, creator)}`, JOBS_PER_MINUTE, 60_000);
  if (!limited.allowed) {
    return reply(request, { error: 'Too many video requests at once.' }, 429, {
      'retry-after': String(limited.retryAfterSec),
    });
  }

  const body = await jsonObject(request);
  if (body === null) return reply(request, { error: 'Expected a JSON body.' }, 400);
  const key = String(body['idempotencyKey'] ?? request.headers.get('idempotency-key') ?? '').trim();
  if (!/^[\w-]{8,100}$/.test(key)) {
    return reply(request, { error: 'An idempotencyKey (8-100 letters, digits or dashes) is required.' }, 400);
  }

  const active = activeJobForSong(song.id, creator);
  if (active !== null && active.idempotencyKey !== key) {
    return reply(
      request,
      { error: 'A video of this song is already being made. Wait for it, or cancel it first.', job: jobView(active) },
      409,
    );
  }

  const confirmed = typeof body['confirmedCostUsd'] === 'number' ? body['confirmedCostUsd'] : null;
  try {
    const { job, created } = await createVideoJob(song, creator, readOptions(body), key, confirmed);
    kickRunner();
    return reply(request, { job: jobView(job), created }, created ? 202 : 200);
  } catch (cause) {
    if (cause instanceof VideoRequestRejected) {
      return reply(request, { error: cause.message }, cause.status);
    }
    throw cause;
  }
}
