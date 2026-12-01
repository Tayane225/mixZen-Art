import { preflight, reply } from '../../../../../lib/http.ts';
import { readCreator } from '../../../../../lib/identity.ts';
import { isProcessing } from '../../../../../lib/video/jobs/runner.ts';
import { getJob, getOwnedJob, requestCancel, TERMINAL, updateJob } from '../../../../../lib/video/jobs/store.ts';
import { jobView } from '../../../../../lib/video/jobs/view.ts';

/**
 * Cancel a music-video job.
 *
 * A job the runner has not picked up yet is cancelled at once. A running one
 * stops at its next checkpoint - between polls, before the next submission -
 * and the answer says so. The provider has no cancel endpoint, so segments
 * already submitted may still be billed; the answer says that too.
 */

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

interface Context {
  params: Promise<{ id: string }>;
}

export function OPTIONS(request: Request) {
  return preflight(request, 'POST');
}

export async function POST(request: Request, context: Context) {
  const { id } = await context.params;
  const job = getOwnedJob(id, readCreator(request));
  if (job === null) return reply(request, { error: 'No such video job.' }, 404);
  if (TERMINAL.has(job.status)) {
    return reply(request, { error: `This job has already ${job.status}.`, job: jobView(job) }, 409);
  }

  requestCancel(job.id);
  if (job.status === 'queued' && !isProcessing(job.id)) {
    updateJob(job.id, { status: 'cancelled', completedAt: new Date().toISOString() });
  }
  const after = getJob(job.id) ?? job;
  const submitted = jobView(after).segments.some((s) => s.status === 'submitted');
  return reply(request, {
    job: jobView(after),
    note:
      after.status === 'cancelled'
        ? 'Cancelled before anything was submitted.'
        : `Cancelling: the job stops at its next checkpoint.${
            submitted
              ? ' Segments already submitted to the provider cannot be withdrawn and may still be billed.'
              : ''
          }`,
  });
}
