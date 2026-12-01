import { preflight, reply } from '../../../../lib/http.ts';
import { readCreator } from '../../../../lib/identity.ts';
import { getListingForSong } from '../../../../lib/market/store.ts';
import { signedMediaUrl } from '../../../../lib/media.ts';
import { getOwnedSong } from '../../../../lib/songs/store.ts';
import { jobsForSong } from '../../../../lib/video/jobs/store.ts';
import { jobView } from '../../../../lib/video/jobs/view.ts';

/**
 * One song, for the creator who made it: its brief, a fresh signed audio URL,
 * its music-video jobs and its listing if published. Anyone else gets the same
 * 404 as for a song that does not exist.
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
  const creator = readCreator(request);
  const song = getOwnedSong(id, creator);
  if (song === null || creator === null) {
    return reply(request, { error: 'No such song.' }, 404);
  }

  const listing = getListingForSong(song.id);
  return reply(
    request,
    {
      id: song.id,
      title: song.title,
      prompt: song.prompt,
      lyrics: song.lyrics,
      language: song.language,
      styleSlug: song.styleSlug,
      styleConfident: song.styleConfident,
      tempoBpm: song.tempoBpm,
      durationSec: song.durationSec,
      caption: song.caption,
      provenance: song.provenance,
      audioUrl: song.audioFile ? signedMediaUrl(`/api/songs/${song.id}/audio`) : song.sourceAudioUrl,
      audioStored: song.audioFile !== null,
      createdAt: song.createdAt,
      listing: listing === null ? null : { id: listing.id, title: listing.title },
      videoJobs: jobsForSong(song.id, creator).map(jobView),
    },
    200,
    { 'cache-control': 'no-store' },
  );
}
