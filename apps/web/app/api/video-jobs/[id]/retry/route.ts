import { clientKey, jsonObject, preflight, reply } from '../../../../../lib/http.ts';
import { readCreator } from '../../../../../lib/identity.ts';
import { rateLimit } from '../../../../../lib/ratelimit.ts';
import { tierOf, type LtxModel } from '../../../../../lib/video/ltx/config.ts';
import { estimateCost } from '../../../../../lib/video/ltx/pricing.ts';
import { kickRunner } from '../../../../../lib/video/jobs/runner.ts';
import { getJob, getOwnedJob, rearmFailedSegments, segmentsOf } from '../../../../../lib/video/jobs/store.ts';
import { jobView } from '../../../../../lib/video/jobs/view.ts';

/**
 * Retry a failed music-video job: ONLY its failed segments are generated
 * again, and segments that succeeded keep their video. If no segment failed
 * (the assembly did), nothing is regenerated and the retry costs nothing.
 *
 * A retry that regenerates segments is a new paid submission, so it needs its
 * own confirmation: `confirmedCostUsd` must cover the failed segments' cost.
 */

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

interface Context {
  params: Promise<{ id: string }>;
}

export function OPTIONS(request: Request) {
  return preflight(request, 'POST');
}

/** Shares the job-creation bucket: a retry is also a paid submission. */
const JOBS_PER_MINUTE = 4;

export async function POST(request: Request, context: Context) {
  const { id } = await context.params;
  const creator = readCreator(request);
  const job = getOwnedJob(id, creator);
  if (job === null) return reply(request, { error: 'No such video job.' }, 404);

  const limited = rateLimit(`videos:${clientKey(request, creator)}`, JOBS_PER_MINUTE, 60_000);
  if (!limited.allowed) {
    return reply(request, { error: 'Too many video requests at once.' }, 429, {
      'retry-after': String(limited.retryAfterSec),
    });
  }

  if (job.status !== 'failed') {
    return reply(request, { error: `Only a failed job can be retried; this one is ${job.status}.` }, 409);
  }

  const failed = segmentsOf(job.id).filter((segment) => segment.status !== 'completed');
  const tier = job.resolution ? tierOf(job.resolution) : null;
  const cost =
    job.provider === 'ltx' && tier && failed.length > 0
      ? estimateCost(
          failed.map((segment) => segment.endSec - segment.startSec),
          (job.model ?? 'ltx-2-5-fast') as LtxModel,
          tier,
        ).costUsd
      : // A Claude video asks Claude to draw its scenes again: a new paid request.
        job.provider === 'claude'
        ? (job.estimatedCostUsd ?? 0)
        : 0;

  const body = (await jsonObject(request)) ?? {};
  const confirmed = typeof body['confirmedCostUsd'] === 'number' ? body['confirmedCostUsd'] : null;
  if (cost > 0 && (confirmed === null || confirmed + 0.005 < cost)) {
    return reply(
      request,
      {
        error: `Regenerating ${failed.length} segment(s) is estimated at $${cost.toFixed(2)}; confirm that amount to retry.`,
        retryCostUsd: cost,
        segments: failed.length,
      },
      409,
    );
  }

  rearmFailedSegments(job.id);
  kickRunner();
  return reply(request, { job: jobView(getJob(job.id) ?? job), retryCostUsd: cost }, 202);
}
