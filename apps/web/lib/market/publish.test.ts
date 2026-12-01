import { mkdir, mkdtemp, readFile, readdir, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { DEFAULT_SPACE } from '../generation/zerogpu.ts';
import { publish, type PublishOptions } from './publish.ts';
import { closeStore, getListing, listListings, openStore } from './store.ts';
import { PublishRejected, type PublishRequest } from './types.ts';

const AUDIO = new Uint8Array([0x49, 0x44, 0x33, 0x04, 0x00, 0x00, 0x00, 0x00]);

let dir: string;
let publicDir: string;
const fetchMock = vi.fn();

beforeEach(async () => {
  dir = await mkdtemp(join(tmpdir(), 'mixzen-publish-'));
  publicDir = join(dir, 'public');
  await mkdir(publicDir, { recursive: true });
  openStore(join(dir, 'market.db'));
  fetchMock.mockReset();
});

afterEach(async () => {
  closeStore();
  await rm(dir, { recursive: true, force: true });
});

function request(overrides: Partial<PublishRequest> = {}): PublishRequest {
  return {
    title: 'Log Drum at Dusk',
    seller: 'Thabo',
    priceMinor: 450,
    currency: 'GBP',
    sourceUrl: `${DEFAULT_SPACE}/gradio_api/file=/tmp/gradio/out.mp3`,
    durationSec: 60,
    rhythmSlug: 'amapiano',
    caption: 'amapiano, 112 bpm, 4/4',
    provenance: {
      layer: 'live',
      backend: 'zerogpu',
      generatedAt: '2026-09-01T11:59:00.000Z',
      caption: 'amapiano, 112 bpm, 4/4',
      model: 'ACE-Step',
      seed: 42,
    },
    ...overrides,
  };
}

function options(extra: Partial<PublishOptions> = {}): PublishOptions {
  return { publicDir, fetch: fetchMock as unknown as typeof globalThis.fetch, ...extra };
}

function audio(bytes: Uint8Array<ArrayBuffer> = AUDIO, contentType?: string): Response {
  return new Response(bytes, {
    headers: contentType === undefined ? {} : { 'content-type': contentType },
  });
}

/** A body that arrives in pieces, as a real download does. */
function chunked(sizes: readonly number[]): ReadableStream<Uint8Array> {
  return new ReadableStream<Uint8Array>({
    start(controller) {
      for (const size of sizes) controller.enqueue(new Uint8Array(size));
      controller.close();
    },
  });
}

/** What is actually sitting in public/market after a publish. */
async function published(): Promise<string[]> {
  return readdir(join(publicDir, 'market')).catch(() => []);
}

describe('publish', () => {
  it('copies the audio into this app instead of linking to where it came from', async () => {
    fetchMock.mockResolvedValue(audio(AUDIO, 'audio/mpeg'));

    const listing = await publish(request(), options());

    expect(listing.audioUrl).toMatch(/^\/market\/[0-9a-f-]+\.mp3$/);
    expect(new Uint8Array(await readFile(join(publicDir, listing.audioUrl)))).toEqual(AUDIO);
  });

  it('reads the source exactly once', async () => {
    fetchMock.mockResolvedValue(audio());

    await publish(request(), options());

    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(fetchMock.mock.calls[0]?.[0]).toBe(request().sourceUrl);
  });

  it('takes the file extension from what the response says it sent', async () => {
    fetchMock.mockResolvedValue(audio(AUDIO, 'audio/wav'));

    const listing = await publish(request(), options());

    expect(listing.audioUrl.endsWith('.wav')).toBe(true);
  });

  it('ignores the parameters on a content type', async () => {
    fetchMock.mockResolvedValue(audio(AUDIO, 'audio/flac; charset=binary'));

    const listing = await publish(request(), options());

    expect(listing.audioUrl.endsWith('.flac')).toBe(true);
  });

  it('falls back to mp3 when the response does not say what it sent', async () => {
    fetchMock.mockResolvedValue(audio(AUDIO));

    const listing = await publish(request(), options());

    expect(listing.audioUrl.endsWith('.mp3')).toBe(true);
  });

  it('tries once more when the file host drops the connection', async () => {
    fetchMock
      .mockRejectedValueOnce(
        Object.assign(new TypeError('fetch failed'), { cause: { code: 'UND_ERR_CONNECT_TIMEOUT' } }),
      )
      .mockResolvedValueOnce(audio(AUDIO, 'audio/mpeg'));

    const listing = await publish(request(), options());

    expect(listing.audioUrl.endsWith('.mp3')).toBe(true);
    expect(fetchMock).toHaveBeenCalledTimes(2);
  });

  it('reads the format from the bytes when the Space says only octet-stream', async () => {    // What the ACE-Step Space actually sends for a finished WAV: a generic
    // type, no filename, and RIFF/WAVE inside.
    const wav = new Uint8Array(AUDIO.length + 12);
    wav.set(new TextEncoder().encode('RIFF'), 0);
    wav.set(new TextEncoder().encode('WAVE'), 8);
    fetchMock.mockResolvedValue(audio(wav, 'application/octet-stream'));

    const listing = await publish(request(), options());

    expect(listing.audioUrl.endsWith('.wav')).toBe(true);
  });

  it('stores the listing so it can be read back whole', async () => {
    fetchMock.mockResolvedValue(audio());

    const listing = await publish(request(), options());

    expect(getListing(listing.id)).toEqual(listing);
  });

  it('records the provenance the track arrived with, unchanged', async () => {
    fetchMock.mockResolvedValue(audio());

    const listing = await publish(request(), options());

    expect(listing.provenance).toEqual(request().provenance);
  });

  it('stores an unnamed groove as null rather than as an empty slug', async () => {
    fetchMock.mockResolvedValue(audio());

    const listing = await publish(request({ rhythmSlug: '' }), options());

    expect(listing.rhythmSlug).toBeNull();
  });
});

describe('publishing a track this app already serves', () => {
  it('reads it off disk rather than asking this app over HTTP', async () => {
    await mkdir(join(publicDir, 'cache'), { recursive: true });
    await writeFile(join(publicDir, 'cache', 'amapiano-en.mp3'), AUDIO);

    const listing = await publish(request({ sourceUrl: '/cache/amapiano-en.mp3' }), options());

    expect(fetchMock).not.toHaveBeenCalled();
    expect(new Uint8Array(await readFile(join(publicDir, listing.audioUrl)))).toEqual(AUDIO);
  });

  it('takes the extension from the path', async () => {
    await mkdir(join(publicDir, 'cache'), { recursive: true });
    await writeFile(join(publicDir, 'cache', 'gnawa.wav'), AUDIO);

    const listing = await publish(request({ sourceUrl: '/cache/gnawa.wav' }), options());

    expect(listing.audioUrl.endsWith('.wav')).toBe(true);
  });

  it('refuses a path that climbs out of the files this app serves', async () => {
    await writeFile(join(dir, 'market.db.backup'), AUDIO);

    await expect(
      publish(request({ sourceUrl: '/../market.db.backup' }), options()),
    ).rejects.toThrow(PublishRejected);
  });

  it('refuses a path with no file behind it', async () => {
    await expect(publish(request({ sourceUrl: '/cache/missing.mp3' }), options())).rejects.toThrow(
      /could not be saved/,
    );
  });
});

describe('when the audio cannot be saved', () => {
  it('stores no listing after a failed connection', async () => {
    fetchMock.mockRejectedValue(new TypeError('fetch failed'));

    await expect(publish(request(), options())).rejects.toThrow(PublishRejected);
    expect(listListings()).toEqual([]);
  });

  it('stores no listing when the source has expired', async () => {
    fetchMock.mockResolvedValue(new Response('gone', { status: 404 }));

    await expect(publish(request(), options())).rejects.toThrow(/404/);
    expect(listListings()).toEqual([]);
  });

  it('says the URL expires, because that is what a 404 here usually means', async () => {
    fetchMock.mockResolvedValue(new Response('gone', { status: 404 }));

    await expect(publish(request(), options())).rejects.toThrow(/expires when the Space restarts/);
  });

  it('stores no listing when the body is empty', async () => {
    fetchMock.mockResolvedValue(new Response(new Uint8Array(0)));

    await expect(publish(request(), options())).rejects.toThrow(PublishRejected);
    expect(listListings()).toEqual([]);
  });

  it('leaves no audio behind', async () => {
    fetchMock.mockRejectedValue(new TypeError('fetch failed'));

    await expect(publish(request(), options())).rejects.toThrow(PublishRejected);
    expect(await published()).toEqual([]);
  });

  it('stops reading a body that goes past the cap', async () => {
    fetchMock.mockResolvedValue(audio(new Uint8Array(64)));

    await expect(publish(request(), options({ maxBytes: 8 }))).rejects.toThrow(/more than/);
    expect(listListings()).toEqual([]);
  });

  it('counts the cap across chunks rather than per chunk', async () => {
    fetchMock.mockResolvedValue(new Response(chunked([4, 4, 4])));

    await expect(publish(request(), options({ maxBytes: 8 }))).rejects.toThrow(/more than/);
  });

  it('refuses a body that declares itself over the cap before reading it', async () => {
    fetchMock.mockResolvedValue(
      new Response(AUDIO, { headers: { 'content-length': String(64 * 1024 * 1024) } }),
    );

    await expect(publish(request(), options())).rejects.toThrow(/offered more than/);
  });

  it('refuses a source that is neither a served path nor an http address', async () => {
    await expect(
      publish(request({ sourceUrl: 'file:///C:/Windows/win.ini' }), options()),
    ).rejects.toThrow(PublishRejected);
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it('refuses an empty source', async () => {
    await expect(publish(request({ sourceUrl: '  ' }), options())).rejects.toThrow(
      'There is no track to publish.',
    );
  });
});

describe('what publish refuses before it reads anything', () => {
  it('refuses a title that is only whitespace', async () => {
    await expect(publish(request({ title: '   ' }), options())).rejects.toThrow(
      'A title is required.',
    );
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it('refuses a title past the cap rather than cutting it to length', async () => {
    await expect(publish(request({ title: 'x'.repeat(121) }), options())).rejects.toThrow(
      /120 characters or fewer; this one is 121/,
    );
  });

  it('refuses an empty seller name', async () => {
    await expect(publish(request({ seller: '' }), options())).rejects.toThrow(
      'A seller name is required.',
    );
  });

  it('refuses a seller name past the cap', async () => {
    await expect(publish(request({ seller: 'x'.repeat(61) }), options())).rejects.toThrow(
      /60 characters or fewer/,
    );
  });

  it('refuses a currency it does not know', async () => {
    await expect(publish(request({ currency: 'BTC' }), options())).rejects.toThrow(
      /not a currency this app knows/,
    );
  });

  it('accepts a currency written in lower case', async () => {
    fetchMock.mockResolvedValue(audio());

    const listing = await publish(request({ currency: 'zar' }), options());

    expect(listing.currency).toBe('ZAR');
  });

  it('refuses a price with a fractional part rather than rounding it', async () => {
    await expect(publish(request({ priceMinor: 4.5 }), options())).rejects.toThrow(
      /whole pence or cents/,
    );
  });

  it('refuses a negative price', async () => {
    await expect(publish(request({ priceMinor: -1 }), options())).rejects.toThrow(
      'A price cannot be negative.',
    );
  });

  it('refuses a price above the limit', async () => {
    await expect(publish(request({ priceMinor: 1_000_001 }), options())).rejects.toThrow(
      /above the 1000000 limit/,
    );
  });

  it('refuses a price that is not a number at all', async () => {
    await expect(
      publish(request({ priceMinor: '450' as unknown as number }), options()),
    ).rejects.toThrow(PublishRejected);
  });

  it('accepts a listing with no price', async () => {
    fetchMock.mockResolvedValue(audio());

    const listing = await publish(request({ priceMinor: null }), options());

    expect(listing.priceMinor).toBeNull();
  });

  it('accepts a price of zero, which is a price a maker can mean', async () => {
    fetchMock.mockResolvedValue(audio());

    const listing = await publish(request({ priceMinor: 0 }), options());

    expect(listing.priceMinor).toBe(0);
  });

  it('refuses a track with no length', async () => {
    await expect(publish(request({ durationSec: 0 }), options())).rejects.toThrow(
      /length in seconds/,
    );
  });

  it('refuses a track whose provenance cannot be read', async () => {
    await expect(
      publish(request({ provenance: null as never }), options()),
    ).rejects.toThrow(/no readable provenance/);
    expect(fetchMock).not.toHaveBeenCalled();
  });
});

describe('publish refuses a sourceUrl the server should never fetch (SSRF)', () => {
  // The audio is fetched by the SERVER, so an attacker who can POST to
  // /api/market chooses a URL the server dereferences. Without a host guard
  // that reaches the loopback interface, the cloud metadata endpoint, and any
  // service on the private network. "Pas besoin d'être un hackeur": it is a
  // JSON body. The only remote host a real publish ever needs is the Space the
  // app generates from.

  it('refuses the loopback interface, and does not fetch it', async () => {
    await expect(
      publish(request({ sourceUrl: 'http://127.0.0.1:8001/readyz' }), options()),
    ).rejects.toBeInstanceOf(PublishRejected);
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it('refuses localhost by name', async () => {
    await expect(
      publish(request({ sourceUrl: 'http://localhost:3000/api/market' }), options()),
    ).rejects.toBeInstanceOf(PublishRejected);
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it('refuses the cloud metadata address', async () => {
    await expect(
      publish(request({ sourceUrl: 'http://169.254.169.254/latest/meta-data/' }), options()),
    ).rejects.toBeInstanceOf(PublishRejected);
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it('refuses a private-network address', async () => {
    await expect(
      publish(request({ sourceUrl: 'http://192.168.1.10/secret.mp3' }), options()),
    ).rejects.toBeInstanceOf(PublishRejected);
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it('refuses an arbitrary public host that is not the generation Space', async () => {
    await expect(
      publish(request({ sourceUrl: 'https://evil.example.com/track.mp3' }), options()),
    ).rejects.toBeInstanceOf(PublishRejected);
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it('still fetches the legitimate generation Space', async () => {
    fetchMock.mockResolvedValue(audio(AUDIO, 'audio/mpeg'));

    const listing = await publish(request(), options());

    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(listing.audioUrl.startsWith('/market/')).toBe(true);
  });

  it('honours an injected host allowlist for a self-hosted Space', async () => {
    fetchMock.mockResolvedValue(audio(AUDIO, 'audio/mpeg'));

    const listing = await publish(
      request({ sourceUrl: 'https://my-space.hf.space/gradio_api/file=/tmp/out.mp3' }),
      options({ allowedHosts: ['my-space.hf.space'] }),
    );

    expect(listing.audioUrl.startsWith('/market/')).toBe(true);
  });
})
