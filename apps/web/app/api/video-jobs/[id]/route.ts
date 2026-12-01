import { preflight, reply } from '../../../../lib/http.ts';
import { readCreator } from '../../../../lib/identity.ts';
import { kickRunner } from '../../../../lib/video/jobs/runner.ts';
import { getOwnedJob, TERMINAL } from '../../../../lib/video/jobs/store.ts';
import { jobView } from '../../../../lib/video/jobs/view.ts';

/**
 * A music-video job's progress, for its creator. Polled by the studio.
 *
 * Also the restart hook: if the server restarted mid-job, the first poll
 * starts the runner again, which resumes the job from its stored segments.
 */

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

interface Context {
  params: Promise<{ id: string }>;
}

export function OPTIONS(request: Request) {
  return preflight(request, 'GET');
}

export async function GET(request: Request, context: Context) {
  const { id } = await context.params;
  const job = getOwnedJob(id, readCreator(request));
  if (job === null) return reply(request, { error: 'No such video job.' }, 404);
  if (!TERMINAL.has(job.status)) kickRunner();
  return reply(request, jobView(job), 200, { 'cache-control': 'no-store' });
}
