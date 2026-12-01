import { mkdir, stat, writeFile } from 'node:fs/promises';
import { join, resolve, sep } from 'node:path';

import { dataDir } from '../db.ts';
import {
  allowedRemoteHosts,
  downloadAudio,
  MAX_AUDIO_BYTES,
  readSource,
} from '../market/publish.ts';

/**
 * Keeping a song's audio where this app can rely on it.
 *
 * A live track's URL points into the generation Space's /tmp, which empties
 * when the Space sleeps. A music video takes minutes and a listing lives for
 * months, so both need the bytes, not the URL. On generation the audio is
 * downloaded once into data/songs/ (not public: a song is private to its
 * creator until published) through the same SSRF-guarded download publishing
 * uses. A cached library track is already a file this app serves and is
 * referenced where it is rather than copied.
 */

const MIME: Readonly<Record<string, string>> = {
  mp3: 'audio/mpeg',
  wav: 'audio/wav',
  flac: 'audio/flac',
  ogg: 'audio/ogg',
  opus: 'audio/ogg',
  m4a: 'audio/mp4',
};

export function mimeFor(file: string): string {
  const extension = file.split('.').at(-1)?.toLowerCase() ?? '';
  return MIME[extension] ?? 'application/octet-stream';
}

export interface StoredAudio {
  location: string;
  mime: string;
}

export interface StoreOptions {
  fetch?: typeof globalThis.fetch;
  publicDir?: string;
}

export async function storeSongAudio(
  songId: string,
  sourceAudioUrl: string,
  options: StoreOptions = {},
): Promise<StoredAudio> {
  const publicDir = options.publicDir ?? join(process.cwd(), 'public');
  const source = readSource(sourceAudioUrl, allowedRemoteHosts());

  if (source.kind === 'local') {
    const location = `public:${source.path.split(/[?#]/)[0]?.replace(/^\/+/, '') ?? ''}`;
    const file = resolveAudioLocation(location, { publicDir });
    const info = await stat(file).catch(() => null);
    if (!info?.isFile()) throw new Error(`No audio at ${source.path} to keep.`);
    return { location, mime: mimeFor(file) };
  }

  const audio = await downloadAudio(source.url, options.fetch ?? globalThis.fetch, MAX_AUDIO_BYTES);
  const directory = join(dataDir(), 'songs');
  await mkdir(directory, { recursive: true });
  const name = `${songId}.${audio.extension}`;
  await writeFile(join(directory, name), audio.bytes);
  return { location: `data:songs/${name}`, mime: mimeFor(name) };
}

/**
 * The absolute file behind a stored location, refusing anything that would
 * resolve outside its root. Locations are written only by this module, but a
 * database row is still data, and data ends up on ffmpeg's command line.
 */
export function resolveAudioLocation(
  location: string,
  options: { publicDir?: string } = {},
): string {
  const separator = location.indexOf(':');
  const scheme = location.slice(0, separator);
  const rest = location.slice(separator + 1);
  const root =
    scheme === 'data'
      ? resolve(dataDir())
      : scheme === 'public'
        ? // Runtime data, not source: keep the build from tracing the project.
          resolve(/* turbopackIgnore: true */ options.publicDir ?? join(process.cwd(), 'public'))
        : null;
  if (root === null || separator <= 0) throw new Error(`Unknown audio location ${location}`);
  const file = resolve(root, rest);
  if (!file.startsWith(root + sep)) throw new Error(`Audio location escapes its root: ${location}`);
  return file;
}
