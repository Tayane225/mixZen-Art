import { randomUUID } from 'node:crypto';
import { mkdir, readFile, rm, writeFile } from 'node:fs/promises';
import { extname, join, resolve, sep } from 'node:path';

import { DEFAULT_SPACE } from '../generation/zerogpu.ts';
import { MIRROR_SPACE } from '../generation/mirror.ts';
import { fetchWithRetry } from '../generation/transport.ts';
import { insertListing, readProvenance } from './store.ts';
import {
  CURRENCIES,
  MAX_PRICE_MINOR,
  MAX_SELLER_CHARS,
  MAX_TITLE_CHARS,
  PublishRejected,
  type Listing,
  type PublishRequest,
} from './types.ts';

/**
 * Publishing: read the audio once, keep the bytes, then write the row.
 *
 * The order is the whole file. A live track's URL points into the hosted
 * Space's /tmp, and that Space sleeps and restarts — a listing linking to one
 * plays through every rehearsal and 404s on stage. So a listing owns a copy of
 * its audio, and a listing only exists if that copy does. A listing that plays
 * nothing is worse than no listing at all.
 */

/**
 * The largest thing this app can honestly produce is a four-minute WAV, which
 * is about 40 MB. Past this the response is not a track we asked for.
 */
export const MAX_AUDIO_BYTES = 48 * 1024 * 1024;

/** Under public/, so the copy is served by the same static handler as the cache. */
const AUDIO_DIR = 'market';

/**
 * Longer than a generation, shorter than a demonstration's patience. The bytes
 * are already made by the time we get here; this is a file transfer, and one
 * that stalls for half a minute is not going to finish.
 */
/** A 48 MB cap at a slow 0.5 MB/s still fits: the deadline is the file, not the link. */
const DOWNLOAD_TIMEOUT_MS = 120_000;

/**
 * File extension per content type. mp3 is the fallback because it is what both
 * the Space and the pre-generated library return, and because a browser that
 * cannot play mp3 cannot play anything.
 */
const EXTENSIONS = new Map<string, string>([
  ['audio/mpeg', 'mp3'],
  ['audio/mp3', 'mp3'],
  ['audio/wav', 'wav'],
  ['audio/wave', 'wav'],
  ['audio/x-wav', 'wav'],
  ['audio/vnd.wave', 'wav'],
  ['audio/flac', 'flac'],
  ['audio/x-flac', 'flac'],
  ['audio/ogg', 'ogg'],
  ['application/ogg', 'ogg'],
  ['audio/opus', 'opus'],
  ['audio/mp4', 'm4a'],
  ['audio/x-m4a', 'm4a'],
  ['audio/aac', 'm4a'],
]);

const DEFAULT_EXTENSION = 'mp3';
const KNOWN_EXTENSIONS = new Set(EXTENSIONS.values());

export interface PublishOptions {
  /** Injected so a test never reaches the network. */
  fetch?: typeof globalThis.fetch;
  /** The directory Next serves at `/`. A temporary one in tests. */
  publicDir?: string;
  /**
   * Lowered in tests. Proving the cap works should not mean allocating 48 MB
   * of nothing on a machine with two cores.
   */
  maxBytes?: number;
  /**
   * The hosts a remote track may be fetched from. Defaults to the generation
   * Space (plus MIXZEN_SPACE_URL when set). This is the SSRF boundary: the
   * server dereferences this URL, so anything not on the list is refused
   * before a single byte is requested.
   */
  allowedHosts?: readonly string[];
}

export interface Audio {
  bytes: Uint8Array;
  extension: string;
}

/** A local path this app already serves, or somewhere to fetch from. */
type Source = { kind: 'local'; path: string } | { kind: 'remote'; url: string };

export async function publish(
  request: PublishRequest,
  options: PublishOptions = {},
): Promise<Listing> {
  // Everything that can be judged without touching the disk or the network is
  // judged first, so a bad title never costs a download.
  const title = requiredText(request.title, 'A title', MAX_TITLE_CHARS);
  const seller = requiredText(request.seller, 'A seller name', MAX_SELLER_CHARS);
  const currency = readCurrency(request.currency);
  const priceMinor = readPrice(request.priceMinor);
  const durationSec = readDuration(request.durationSec);
  const source = readSource(request.sourceUrl, allowedRemoteHosts(options.allowedHosts));

  const provenance = readProvenance(request.provenance);
  if (!provenance) {
    throw new PublishRejected(
      'This track carries no readable provenance. A listing that cannot say whether its audio was generated on the spot or served from the library is not one this app will show.',
    );
  }

  const publicDir = options.publicDir ?? join(process.cwd(), 'public');
  const cap = options.maxBytes ?? MAX_AUDIO_BYTES;
  const id = randomUUID();

  const audio =
    source.kind === 'local'
      ? await readLocalAudio(source.path, publicDir, cap)
      : await downloadAudio(source.url, options.fetch ?? globalThis.fetch, cap);

  const fileName = `${id}.${audio.extension}`;
  const target = join(publicDir, AUDIO_DIR, fileName);

  // public/market is gitignored, so on a fresh clone it does not exist yet.
  await mkdir(join(publicDir, AUDIO_DIR), { recursive: true });
  await writeFile(target, audio.bytes);

  const listing: Listing = {
    id,
    title,
    seller,
    priceMinor,
    currency,
    audioUrl: `/${AUDIO_DIR}/${fileName}`,
    durationSec,
    rhythmSlug: readSlug(request.rhythmSlug),
    caption: typeof request.caption === 'string' ? request.caption.trim() : '',
    provenance,
    publishedAt: new Date().toISOString(),
  };

  try {
    insertListing(listing);
  } catch (cause) {
    // The row is what makes the copy reachable. Without one the file is
    // invisible to the app and would sit in public/ for the rest of the term.
    await rm(target, { force: true });
    throw cause;
  }

  return listing;
}

/**
 * Read a track this app already serves, off disk.
 *
 * The cache layer hands back paths like /cache/amapiano-en.mp3, and asking for
 * those over HTTP would mean a route handler calling its own server: it would
 * need a base URL it has no reliable way to know, and it would hold one of the
 * two cores waiting on the other request to be scheduled. The file is right
 * there.
 */
export async function readLocalAudio(path: string, publicDir: string, cap: number): Promise<Audio> {
  const root = resolve(publicDir);
  // A stored audioUrl may carry a cache-buster; the file name is the part before it.
  const clean = path.split(/[?#]/)[0] ?? '';
  const file = resolve(root, `.${clean}`);

  if (file !== root && !file.startsWith(root + sep)) {
    throw new PublishRejected(`${path} is outside the files this app serves.`);
  }

  let bytes: Uint8Array;
  try {
    // A served audio file, checked above to sit under public/: runtime data,
    // not something to trace into the build.
    bytes = await readFile(/* turbopackIgnore: true */ file);
  } catch (cause) {
    throw new PublishRejected(
      `The track could not be saved: nothing readable at ${clean}. ${reason(cause)}`,
    );
  }

  if (bytes.byteLength === 0) {
    throw new PublishRejected(`The track could not be saved: ${clean} is an empty file.`);
  }
  if (bytes.byteLength > cap) {
    throw new PublishRejected(`The track could not be saved: ${clean} is over ${megabytes(cap)}.`);
  }

  return { bytes, extension: extensionFromPath(clean) };
}

export async function downloadAudio(url: string, get: typeof globalThis.fetch, cap: number): Promise<Audio> {
  let response: Response;
  try {
    // One retry, because the connect timeouts this machine sees are transient:
    // the same URL that times out once answers in a second on the next attempt.
    // Sharing one signal keeps both attempts inside one deadline.
    // Once, now, and never again — the copy is the point of publishing.
    response = await fetchWithRetry(
      url,
      { cache: 'no-store' },
      AbortSignal.timeout(DOWNLOAD_TIMEOUT_MS),
      get,
    );
  } catch (cause) {
    throw new PublishRejected(
      `The track could not be saved: ${url} did not answer. ${reason(cause)}`,
    );
  }

  if (!response.ok) {
    throw new PublishRejected(
      `The track could not be saved: ${url} answered ${response.status}. A generated track's URL expires when the Space restarts, so publish it soon after generating it.`,
    );
  }

  const declared = response.headers.get('content-length');
  if (declared !== null && Number(declared) > cap) {
    throw new PublishRejected(
      `The track could not be saved: ${url} offered more than ${megabytes(cap)} of audio.`,
    );
  }

  if (!response.body) {
    throw new PublishRejected(`The track could not be saved: ${url} answered with no audio.`);
  }

  const bytes = await readCapped(response.body, url, cap);
  if (bytes.byteLength === 0) {
    throw new PublishRejected(`The track could not be saved: ${url} answered with an empty body.`);
  }

  // A Space serving a file through Gradio says `application/octet-stream` and
  // nothing more, so the bytes are the only statement of format available.
  return { bytes, extension: audioExtension(bytes, response.headers.get('content-type')) };
}

/**
 * The extension to store audio under: what the response claims, else what the
 * bytes are, else mp3 — the format the canonical Space has always sent.
 *
 * Trusting a header over the file is normally right — the tests above pin that
 * — but "octet-stream" is not a claim, and naming a WAV `.mp3` reaches a
 * browser as audio/mpeg and a video encoder as the wrong container.
 */
export function audioExtension(bytes: Uint8Array, contentType: string | null): string {
  return extensionFor(contentType) ?? extensionFromBytes(bytes) ?? DEFAULT_EXTENSION;
}

/** The format the first bytes actually are, or null when they are none we know. */
function extensionFromBytes(bytes: Uint8Array): string | null {
  const head = (start: number, end: number): string =>
    String.fromCharCode(...bytes.slice(start, end));

  if (head(0, 4) === 'RIFF' && head(8, 12) === 'WAVE') return 'wav';
  if (head(0, 4) === 'fLaC') return 'flac';
  if (head(0, 4) === 'OggS') return 'ogg';
  if (head(4, 8) === 'ftyp') return 'm4a';
  if (head(0, 3) === 'ID3') return 'mp3';
  // An MPEG frame sync: eleven set bits in the first two bytes.
  if (bytes[0] === 0xff && ((bytes[1] ?? 0) & 0xe0) === 0xe0) return 'mp3';

  return null;
}

/**
 * Counted while reading rather than taken from content-length. That header is
 * optional, and on a chunked response it is missing exactly when a runaway
 * body would matter most.
 */
async function readCapped(
  body: ReadableStream<Uint8Array>,
  url: string,
  cap: number,
): Promise<Uint8Array> {
  const reader = body.getReader();
  const chunks: Uint8Array[] = [];
  let total = 0;

  try {
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;

      total += value.byteLength;
      if (total > cap) {
        throw new PublishRejected(
          `The track could not be saved: ${url} sent more than ${megabytes(cap)} of audio.`,
        );
      }
      chunks.push(value);
    }
  } finally {
    // Releases the socket when the cap was hit partway through. Harmless on a
    // stream that already finished.
    await reader.cancel().catch(() => undefined);
  }

  return Buffer.concat(chunks, total);
}

/** The extension a response's own type claims, or null when it claims nothing. */
function extensionFor(contentType: string | null): string | null {
  const type = (contentType ?? '').split(';')[0]?.trim().toLowerCase() ?? '';

  return EXTENSIONS.get(type) ?? null;
}

function extensionFromPath(path: string): string {
  const extension = extname(path).replace(/^\./, '').toLowerCase();

  return KNOWN_EXTENSIONS.has(extension) ? extension : DEFAULT_EXTENSION;
}

export function readSource(sourceUrl: string, allowedHosts: ReadonlySet<string>): Source {
  const value = typeof sourceUrl === 'string' ? sourceUrl.trim() : '';
  if (value === '') throw new PublishRejected('There is no track to publish.');

  if (value.startsWith('/')) return { kind: 'local', path: value };

  let parsed: URL;
  try {
    parsed = new URL(value);
  } catch {
    throw new PublishRejected(
      `A track comes from a path this app serves or an http address, and ${clip(value)} is neither.`,
    );
  }

  // file: and data: would let a publish read anything on the machine, or paste
  // a listing's audio in from the request body without it ever being a track.
  if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
    throw new PublishRejected(`Audio is only read over http or https, not ${parsed.protocol}//.`);
  }

  // The SSRF boundary. The server, not the browser, fetches this URL, so a URL
  // pointing at the loopback interface, a private network, or the cloud
  // metadata endpoint would turn a publish into a request the attacker cannot
  // otherwise make. A private-address literal gets its own message because it
  // is the telling case; an off-list public host gets the general one.
  if (isPrivateHost(parsed.hostname)) {
    throw new PublishRejected(
      `${clip(value)} is an address on this machine or a private network, and a track is never fetched from one.`,
    );
  }
  if (!allowedHosts.has(parsed.host.toLowerCase())) {
    throw new PublishRejected(
      `A track is only fetched from where this app generates them, not from ${clip(value)}.`,
    );
  }

  return { kind: 'remote', url: parsed.toString() };
}

/**
 * The remote hosts a publish may fetch from. Derived from where the app
 * actually generates — both built-in Spaces plus MIXZEN_SPACE_URL when set — so
 * the allowlist cannot drift from the generator. Tests inject their own.
 */
export function allowedRemoteHosts(explicit?: readonly string[]): ReadonlySet<string> {
  if (explicit) return new Set(explicit.map((h) => h.toLowerCase()));

  const hosts = new Set<string>();
  for (const raw of [DEFAULT_SPACE, MIRROR_SPACE, process.env['MIXZEN_SPACE_URL']]) {
    if (!raw) continue;
    try {
      hosts.add(new URL(raw).host.toLowerCase());
    } catch {
      // A malformed env var narrows the allowlist rather than widening it.
    }
  }
  return hosts;
}

/**
 * Whether a hostname names this machine or a network only reachable from it.
 * Belt-and-braces beside the allowlist: even if the allowlist were ever
 * widened, a literal internal address stays refused. It does not chase DNS —
 * the allowlist is a fixed public host, so a name resolving inward is not a
 * vector here, and resolving names in a request path is its own risk.
 */
function isPrivateHost(hostname: string): boolean {
  const h = hostname.toLowerCase();
  if (h === 'localhost' || h.endsWith('.localhost')) return true;
  if (h === '::1') return true;
  if (h.startsWith('fe80:') || h.startsWith('fc') || h.startsWith('fd')) return true;

  const m = /^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/.exec(h);
  if (!m) return false;
  const a = Number(m[1]);
  const b = Number(m[2]);
  if (a === 0 || a === 127) return true; // this-host, loopback
  if (a === 10) return true; // private
  if (a === 169 && b === 254) return true; // link-local, incl. cloud metadata
  if (a === 172 && b >= 16 && b <= 31) return true; // private
  if (a === 192 && b === 168) return true; // private
  return false;
}

export function requiredText(value: unknown, what: string, cap: number): string {
  const trimmed = typeof value === 'string' ? value.trim() : '';

  if (trimmed === '') throw new PublishRejected(`${what} is required.`);
  if (trimmed.length > cap) {
    // Cutting it to length would publish something the maker did not write,
    // under their own name. Say what has to change instead.
    throw new PublishRejected(
      `${what} has to be ${cap} characters or fewer; this one is ${trimmed.length}.`,
    );
  }

  return trimmed;
}

export function readCurrency(value: unknown): string {
  // Upper-cased first: ISO 4217 is conventionally upper case, and refusing
  // "gbp" mid-demonstration would be pedantry rather than a check.
  const code = (typeof value === 'string' ? value : '').trim().toUpperCase();

  if (!(CURRENCIES as readonly string[]).includes(code)) {
    throw new PublishRejected(
      `${code === '' ? 'A currency' : code} is not a currency this app knows. Use one of ${CURRENCIES.join(', ')}.`,
    );
  }

  return code;
}

export function readPrice(value: unknown): number | null {
  if (value === null || value === undefined) return null;

  if (typeof value !== 'number' || !Number.isFinite(value)) {
    throw new PublishRejected('A price is a whole number of pence or cents, or nothing at all.');
  }
  if (!Number.isInteger(value)) {
    // Rounding here would quietly change what the maker asked for, and the
    // whole reason prices are stored in minor units is to never do that.
    throw new PublishRejected(
      `Prices are in whole pence or cents, so ${value} is not one: £4.50 is 450.`,
    );
  }
  if (!Number.isSafeInteger(value)) {
    throw new PublishRejected('That price is too large to store exactly.');
  }
  if (value < 0) {
    throw new PublishRejected('A price cannot be negative.');
  }
  if (value > MAX_PRICE_MINOR) {
    throw new PublishRejected(
      `${value} is above the ${MAX_PRICE_MINOR} limit, which usually means a price was typed in pounds rather than pence.`,
    );
  }

  return value;
}

function readDuration(value: unknown): number {
  if (typeof value !== 'number' || !Number.isFinite(value) || value <= 0) {
    throw new PublishRejected('A track needs a length in seconds before it can be listed.');
  }

  return value;
}

function readSlug(value: unknown): string | null {
  const slug = typeof value === 'string' ? value.trim() : '';

  // The songs route sends an empty string for a groove the taxonomy has no
  // name for. The contract calls that null, so that is what gets stored.
  return slug === '' ? null : slug;
}

function megabytes(bytes: number): string {
  return `${Math.round(bytes / (1024 * 1024))} MB`;
}

function clip(value: string): string {
  return value.length > 80 ? `${value.slice(0, 80)}...` : value;
}

function reason(cause: unknown): string {
  if (!(cause instanceof Error)) return String(cause);

  // undici reports every connection failure as "fetch failed" and hides the
  // syscall underneath. Unwrapping one level names the real problem.
  const inner: unknown = cause.cause;

  return inner instanceof Error ? `${cause.message}: ${inner.message}` : cause.message;
}
