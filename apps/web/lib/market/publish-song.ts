import { randomUUID } from 'node:crypto';
import { copyFile, mkdir, rm, stat } from 'node:fs/promises';
import { extname, join } from 'node:path';

import { resolveAudioLocation, storeSongAudio } from '../songs/audio.ts';
import { getOwnedSong, setSongAudio } from '../songs/store.ts';
import { jobDir } from '../video/jobs/runner.ts';
import { getOwnedJob } from '../video/jobs/store.ts';
import { MAX_AUDIO_BYTES, readCurrency, readPrice, requiredText } from './publish.ts';
import { getListingForSong, insertListing } from './store.ts';
import {
  MAX_SELLER_CHARS,
  MAX_TITLE_CHARS,
  PublishRejected,
  type Listing,
  type VideoProvenance,
} from './types.ts';

/**
 * Publishing a song made in this studio, by the creator who made it.
 *
 * On top of what publish() has always done - copy the bytes into the app,
 * then write the row - this checks four things:
 *
 * - ownership: the song must belong to the signed creator identity making the
 *   request, so nobody can list somebody else's song by guessing its id;
 * - rights: the maker must confirm, in so many words, that they own the song or
 *   hold the rights to publish it. Generating a song with a model does not by
 *   itself make anyone the owner of every source it drew on, and the form says
 *   so rather than implying it;
 * - idempotency: one listing per song. Publishing again answers with the first
 *   listing; a unique index makes that hold even for two requests at once;
 * - the video: only a COMPLETED music video of this same song, made by this
 *   same creator, can be attached, and it carries how it was made (AI model or
 *   procedural ffmpeg) onto the listing.
 */

export const MAX_DESCRIPTION_CHARS = 1000;
const MAX_VIDEO_BYTES = 500 * 1024 * 1024;

export class PublishNotFound extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'PublishNotFound';
  }
}

export interface SongPublishRequest {
  songId: unknown;
  title: unknown;
  seller: unknown;
  description?: unknown;
  priceMinor: unknown;
  currency: unknown;
  videoJobId?: unknown;
  rightsConfirmed: unknown;
}

export interface PublishOutcome {
  listing: Listing;
  alreadyPublished: boolean;
}

export async function publishSong(
  request: SongPublishRequest,
  creatorId: string | null,
  options: { publicDir?: string } = {},
): Promise<PublishOutcome> {
  const songId = typeof request.songId === 'string' ? request.songId : '';
  const song = getOwnedSong(songId, creatorId);
  if (song === null || creatorId === null) {
    throw new PublishNotFound('There is no song with that id among the songs you made here.');
  }

  const existing = getListingForSong(song.id);
  if (existing !== null) return { listing: existing, alreadyPublished: true };

  if (request.rightsConfirmed !== true) {
    throw new PublishRejected(
      'Confirm that you own this song or hold the rights to publish it. Generating it with a model does not by itself grant rights in every source it drew on.',
    );
  }
  const title = requiredText(request.title, 'A title', MAX_TITLE_CHARS);
  const seller = requiredText(request.seller, 'A seller name', MAX_SELLER_CHARS);
  const currency = readCurrency(request.currency);
  const priceMinor = readPrice(request.priceMinor);
  const description =
    typeof request.description === 'string' ? request.description.trim() : '';
  if (description.length > MAX_DESCRIPTION_CHARS) {
    throw new PublishRejected(
      `A description has to be ${MAX_DESCRIPTION_CHARS} characters or fewer; this one is ${description.length}.`,
    );
  }

  let videoSource: string | null = null;
  let videoProvenance: VideoProvenance | null = null;
  if (typeof request.videoJobId === 'string' && request.videoJobId !== '') {
    const job = getOwnedJob(request.videoJobId, creatorId);
    if (job === null || job.songId !== song.id) {
      throw new PublishRejected('That music video is not one of yours for this song.');
    }
    if (job.status !== 'completed' || job.videoFile === null) {
      throw new PublishRejected('Only a finished music video can be attached to a listing.');
    }
    videoSource = join(jobDir(job.id), job.videoFile);
    videoProvenance = {
      kind: job.provider === 'procedural' ? 'procedural' : 'ai',
      provider: job.provider === 'ltx' ? 'LTX' : job.provider === 'claude' ? 'Claude' : 'ffmpeg',
      createdAt: job.completedAt ?? new Date().toISOString(),
      ...(job.model ? { model: job.model } : {}),
    };
  }

  // The audio this app kept at generation time; if it could not keep it then,
  // one more attempt now - a live Space URL may still answer.
  let audioLocation = song.audioFile;
  if (audioLocation === null) {
    try {
      const stored = await storeSongAudio(song.id, song.sourceAudioUrl);
      setSongAudio(song.id, stored.location, stored.mime);
      audioLocation = stored.location;
    } catch {
      throw new PublishRejected(
        'This song’s audio is no longer available from the generator, so it cannot be published. Generate it again.',
      );
    }
  }

  const publicDir = options.publicDir ?? join(process.cwd(), 'public');
  const audioFile = resolveAudioLocation(audioLocation, { publicDir });
  const audioInfo = await stat(audioFile).catch(() => null);
  if (!audioInfo?.isFile() || audioInfo.size === 0 || audioInfo.size > MAX_AUDIO_BYTES) {
    throw new PublishRejected('The song’s stored audio is missing or unusable.');
  }

  const id = randomUUID();
  const marketDir = join(publicDir, 'market');
  await mkdir(marketDir, { recursive: true });
  const audioName = `${id}${extname(audioFile).toLowerCase() || '.mp3'}`;
  const copied: string[] = [];
  try {
    await copyFile(audioFile, join(marketDir, audioName));
    copied.push(join(marketDir, audioName));
    let videoUrl: string | undefined;
    if (videoSource !== null) {
      // A stored video under data/ — runtime data, not something to trace into the build.
      const videoInfo = await stat(/* turbopackIgnore: true */ videoSource).catch(() => null);
      if (!videoInfo?.isFile() || videoInfo.size > MAX_VIDEO_BYTES) {
        throw new PublishRejected('The music video file is missing or too large to attach.');
      }
      await copyFile(videoSource, join(marketDir, `${id}.mp4`));
      copied.push(join(marketDir, `${id}.mp4`));
      videoUrl = `/market/${id}.mp4`;
    }

    const listing: Listing = {
      id,
      title,
      seller,
      priceMinor,
      currency,
      audioUrl: `/market/${audioName}`,
      durationSec: song.durationSec,
      // Only a family the studio stood behind is printed on a public listing.
      rhythmSlug: song.styleConfident ? song.styleSlug : null,
      caption: song.caption,
      provenance: song.provenance,
      publishedAt: new Date().toISOString(),
      songId: song.id,
      ...(description !== '' ? { description } : {}),
      ...(videoUrl && videoProvenance ? { videoUrl, videoProvenance } : {}),
    };

    try {
      insertListing(listing, { creatorId, rightsConfirmedAt: listing.publishedAt });
    } catch (cause) {
      // Two publishes of the same song at once: the unique index let one in.
      const winner = getListingForSong(song.id);
      if (winner !== null) {
        await Promise.all(copied.map((file) => rm(file, { force: true })));
        return { listing: winner, alreadyPublished: true };
      }
      throw cause;
    }
    return { listing, alreadyPublished: false };
  } catch (cause) {
    await Promise.all(copied.map((file) => rm(file, { force: true })));
    throw cause;
  }
}
