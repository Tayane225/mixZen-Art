import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { existsSync } from 'node:fs';
import { join } from 'node:path';
import type { DatabaseSync } from 'node:sqlite';

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { closeStore, getListing, insertListing, listListings, openStore } from './store.ts';
import type { Listing } from './types.ts';

let dir: string;
let db: DatabaseSync;

beforeEach(async () => {
  dir = await mkdtemp(join(tmpdir(), 'mixzen-market-'));
  db = openStore(join(dir, 'market.db'));
});

afterEach(async () => {
  closeStore();
  await rm(dir, { recursive: true, force: true });
});

function listing(overrides: Partial<Listing> = {}): Listing {
  return {
    id: 'a1',
    title: 'Log Drum at Dusk',
    seller: 'Thabo',
    priceMinor: 450,
    currency: 'GBP',
    audioUrl: '/market/a1.mp3',
    durationSec: 60,
    rhythmSlug: 'amapiano',
    caption: 'amapiano, 112 bpm, 4/4',
    provenance: {
      layer: 'cache',
      backend: 'cache',
      generatedAt: '2026-08-28T10:00:00.000Z',
      caption: 'amapiano, 112 bpm, 4/4',
      model: 'ACE-Step',
      seed: 42,
    },
    publishedAt: '2026-09-01T12:00:00.000Z',
    ...overrides,
  };
}

/** Corrupt one row's provenance the way a hand-edited or truncated file would. */
function damageProvenance(id: string, value: string): void {
  db.prepare('UPDATE listings SET provenance = ? WHERE id = ?').run(value, id);
}

describe('insertListing and getListing', () => {
  it('returns a listing exactly as it was stored', () => {
    const stored = listing();

    insertListing(stored);

    expect(getListing('a1')).toEqual(stored);
  });

  it('returns the provenance unchanged, model and seed included', () => {
    insertListing(listing());

    expect(getListing('a1')?.provenance).toEqual({
      layer: 'cache',
      backend: 'cache',
      generatedAt: '2026-08-28T10:00:00.000Z',
      caption: 'amapiano, 112 bpm, 4/4',
      model: 'ACE-Step',
      seed: 42,
    });
  });

  it('does not invent a model or a seed for a track that recorded neither', () => {
    insertListing(
      listing({
        provenance: {
          layer: 'live',
          backend: 'zerogpu',
          generatedAt: '2026-09-01T11:59:00.000Z',
          caption: 'gnawa, 90 bpm',
        },
      }),
    );

    const read = getListing('a1');

    expect(read?.provenance.model).toBeUndefined();
    expect(read?.provenance.seed).toBeUndefined();
  });

  it('keeps an unpriced listing unpriced rather than storing zero', () => {
    insertListing(listing({ priceMinor: null }));

    expect(getListing('a1')?.priceMinor).toBeNull();
  });

  it('keeps a null rhythm slug null', () => {
    insertListing(listing({ rhythmSlug: null }));

    expect(getListing('a1')?.rhythmSlug).toBeNull();
  });

  it('returns null for an id that was never published', () => {
    expect(getListing('nobody')).toBeNull();
  });
});

describe('listListings', () => {
  it('returns nothing from an empty database', () => {
    expect(listListings()).toEqual([]);
  });

  it('puts the newest listing first', () => {
    insertListing(listing({ id: 'older', publishedAt: '2026-09-01T09:00:00.000Z' }));
    insertListing(listing({ id: 'newer', publishedAt: '2026-09-01T10:00:00.000Z' }));

    expect(listListings().map((entry) => entry.id)).toEqual(['newer', 'older']);
  });

  it('puts the later of two listings published in the same millisecond first', () => {
    const at = '2026-09-01T10:00:00.000Z';
    insertListing(listing({ id: 'first', publishedAt: at }));
    insertListing(listing({ id: 'second', publishedAt: at }));

    expect(listListings().map((entry) => entry.id)).toEqual(['second', 'first']);
  });
});

describe('a row whose provenance cannot be read', () => {
  it('is left out of the list rather than failing the whole page', () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => undefined);
    insertListing(listing({ id: 'broken' }));
    insertListing(listing({ id: 'intact' }));
    damageProvenance('broken', '{not json');

    expect(listListings().map((entry) => entry.id)).toEqual(['intact']);

    warn.mockRestore();
  });

  it('reads back as null rather than as a listing with an invented origin', () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => undefined);
    insertListing(listing());
    damageProvenance('a1', '{not json');

    expect(getListing('a1')).toBeNull();

    warn.mockRestore();
  });

  it('is left out when the JSON parses but names no layer', () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => undefined);
    insertListing(listing());
    damageProvenance('a1', JSON.stringify({ backend: 'cache', caption: 'x', generatedAt: 'y' }));

    expect(listListings()).toEqual([]);

    warn.mockRestore();
  });

  it('is left out when the layer is not one this app produces', () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => undefined);
    insertListing(listing());
    damageProvenance(
      'a1',
      JSON.stringify({ layer: 'guess', backend: 'cache', caption: 'x', generatedAt: 'y' }),
    );

    expect(listListings()).toEqual([]);

    warn.mockRestore();
  });
});

describe('openStore', () => {
  it('creates the directory the database file lives in', () => {
    closeStore();
    const path = join(dir, 'nested', 'deeper', 'market.db');

    openStore(path);

    expect(existsSync(path)).toBe(true);
  });

  it('hands back the same handle when asked for the same file twice', () => {
    expect(openStore(join(dir, 'market.db'))).toBe(db);
  });

  it('survives being opened over an existing database', () => {
    insertListing(listing());
    closeStore();

    openStore(join(dir, 'market.db'));

    expect(getListing('a1')?.title).toBe('Log Drum at Dusk');
  });
});
