import { join } from 'node:path';

import { fileResponse, verifyMediaRequest } from '../../../../../lib/media.ts';
import { jobDir } from '../../../../../lib/video/jobs/runner.ts';
import { getJob } from '../../../../../lib/video/jobs/store.ts';

/**
 * A finished music video, through a signed URL only, with Range support for
 * seeking. `?download=1` saves it as an MP4.
 */

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

interface Context {
  params: Promise<{ id: string }>;
}

export async function GET(request: Request, context: Context) {
  if (!verifyMediaRequest(request)) {
    return new Response('This link has expired or is not valid.', { status: 403 });
  }
  const { id } = await context.params;
  const job = getJob(id);
  if (job === null || job.status !== 'completed' || job.videoFile === null) {
    return new Response('Not found', { status: 404 });
  }
  // videoFile is a bare name the runner chose (<uuid>.mp4); refuse anything else.
  if (!/^[\w-]+\.mp4$/.test(job.videoFile)) return new Response('Not found', { status: 404 });
  const download = new URL(request.url).searchParams.get('download') === '1';
  return fileResponse(
    request,
    join(jobDir(job.id), job.videoFile),
    'video/mp4',
    download ? `mixzen-video-${job.id.slice(0, 8)}.mp4` : null,
  );
}
