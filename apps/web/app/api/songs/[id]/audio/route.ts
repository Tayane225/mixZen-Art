import { fileResponse, verifyMediaRequest } from '../../../../../lib/media.ts';
import { resolveAudioLocation } from '../../../../../lib/songs/audio.ts';
import { getSong } from '../../../../../lib/songs/store.ts';

/**
 * A song's stored audio, through a signed URL only.
 *
 * The signature is the access check: it was minted by an authorised call
 * (generation, or GET /api/songs/[id] by the creator) and expires. Range
 * requests are honoured so the player can seek. `?download=1` saves the file.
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
  const song = getSong(id);
  if (song === null || song.audioFile === null) return new Response('Not found', { status: 404 });

  let file: string;
  try {
    file = resolveAudioLocation(song.audioFile);
  } catch {
    return new Response('Not found', { status: 404 });
  }
  const download = new URL(request.url).searchParams.get('download') === '1';
  const extension = file.split('.').at(-1) ?? 'mp3';
  const name = `${(song.title || 'mixzen-song').replace(/[^\w\- ]+/g, '').trim() || 'mixzen-song'}.${extension}`;
  return fileResponse(request, file, song.audioMime ?? 'audio/mpeg', download ? name : null);
}
