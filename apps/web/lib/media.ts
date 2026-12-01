import { createReadStream } from 'node:fs';
import { stat } from 'node:fs/promises';
import { Readable } from 'node:stream';

import { sign, verify } from './identity.ts';

/**
 * Private media - a song's stored audio, a rendered video - served through
 * signed, expiring URLs.
 *
 * A signed URL is the one access check that works everywhere a file is
 * fetched: an <audio> element, a <video> element, the mobile app's player and
 * a download link all send a GET with no custom headers. The signature binds
 * the path and an expiry time to the server secret, so a URL handed to the
 * creator by an authorised API call works until it expires and an edited one
 * never does.
 */

export const MEDIA_TTL_SEC = 6 * 60 * 60;

export function signedMediaUrl(
  path: string,
  ttlSec: number = MEDIA_TTL_SEC,
  now: number = Date.now(),
): string {
  const expires = Math.floor(now / 1000) + ttlSec;
  return `${path}?exp=${expires}&sig=${sign(`${path}:${expires}`, 'media')}`;
}

export function verifyMediaRequest(request: Request, now: number = Date.now()): boolean {
  const url = new URL(request.url);
  const expires = Number(url.searchParams.get('exp'));
  const signature = url.searchParams.get('sig') ?? '';
  if (!Number.isInteger(expires) || expires < Math.floor(now / 1000)) return false;
  return verify(`${url.pathname}:${expires}`, 'media', signature);
}

/**
 * Stream a file with HTTP Range support, which seeking in <audio> and <video>
 * depends on. `download` adds a Content-Disposition so the browser saves it.
 */
export async function fileResponse(
  request: Request,
  file: string,
  contentType: string,
  download: string | null = null,
): Promise<Response> {
  const info = await stat(file).catch(() => null);
  if (!info?.isFile()) return new Response('Not found', { status: 404 });

  const size = info.size;
  const headers = new Headers({
    'content-type': contentType,
    'accept-ranges': 'bytes',
    'cache-control': 'private, max-age=3600',
  });
  if (download !== null) {
    headers.set('content-disposition', `attachment; filename="${download.replace(/"/g, '')}"`);
  }

  const range = request.headers.get('range');
  const match = range ? /^bytes=(\d*)-(\d*)$/.exec(range.trim()) : null;
  if (match) {
    let start = match[1] ? Number(match[1]) : size - Number(match[2] || 0);
    let end = match[1] && match[2] ? Number(match[2]) : size - 1;
    start = Math.max(0, start);
    end = Math.min(end, size - 1);
    if (start > end || start >= size) {
      return new Response(null, { status: 416, headers: { 'content-range': `bytes */${size}` } });
    }
    headers.set('content-range', `bytes ${start}-${end}/${size}`);
    headers.set('content-length', String(end - start + 1));
    const stream = Readable.toWeb(createReadStream(file, { start, end })) as ReadableStream;
    return new Response(stream, { status: 206, headers });
  }

  headers.set('content-length', String(size));
  const stream = Readable.toWeb(createReadStream(file)) as ReadableStream;
  return new Response(stream, { status: 200, headers });
}
