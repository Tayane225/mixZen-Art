import { clientKey, jsonObject, preflight, reply } from '../../../../../../lib/http.ts';
import { readCreator } from '../../../../../../lib/identity.ts';
import { rateLimit } from '../../../../../../lib/ratelimit.ts';
import { getOwnedSong } from '../../../../../../lib/songs/store.ts';
import { estimateVideo, readOptions, VideoRequestRejected } from '../../../../../../lib/video/jobs/create.ts';

/**
 * What a music video of this song would cost and how it would be cut - with no
 * side effects. POST rather than GET only so the visual prompt travels in the
 * body and not in a URL that ends up in logs.
 */

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

/**
 * Generous: the form re-estimates as options change (debounced), and each
 * estimate costs one ffprobe. This only stops a runaway client.
 */
const ESTIMATES_PER_MINUTE = 120;

interface Context {
  params: Promise<{ id: string }>;
}

export function OPTIONS(request: Request) {
  return preflight(request, 'POST');
}

export async function POST(request: Request, context: Context) {
  const { id } = await context.params;
  const creator = readCreator(request);
  const song = getOwnedSong(id, creator);
  if (song === null) return reply(request, { error: 'No such song.' }, 404);

  const limited = rateLimit(`estimate:${clientKey(request, creator)}`, ESTIMATES_PER_MINUTE, 60_000);
  if (!limited.allowed) {
    return reply(request, { error: 'Too many estimates at once.' }, 429, {
      'retry-after': String(limited.retryAfterSec),
    });
  }

  const body = (await jsonObject(request)) ?? {};
  try {
    return reply(request, await estimateVideo(song, readOptions(body)), 200, {
      'cache-control': 'no-store',
    });
  } catch (cause) {
    if (cause instanceof VideoRequestRejected) {
      return reply(request, { error: cause.message }, cause.status);
    }
    throw cause;
  }
}
