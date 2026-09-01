import { mkdirSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { DatabaseSync } from 'node:sqlite';

import type { Provenance } from '../generation/types.ts';
import type { Listing } from './types.ts';

/**
 * Where listings live: one SQLite file, through node:sqlite.
 *
 * Real SQL with nothing to install, which is what this project needs — the
 * machine that runs the demonstration is not one anybody prepared. Importing
 * the module prints an ExperimentalWarning; that is the entire cost.
 *
 * A JSON file would have been simpler still and was rejected: two publishes
 * arriving together rewrite the same file and one of them loses. SQLite takes
 * the write lock so this file does not have to.
 */

const SCHEMA = `
  CREATE TABLE IF NOT EXISTS listings (
    id            TEXT PRIMARY KEY,
    title         TEXT NOT NULL,
    seller        TEXT NOT NULL,
    price_minor   INTEGER,
    currency      TEXT NOT NULL,
    audio_url     TEXT NOT NULL,
    duration_sec  REAL NOT NULL,
    rhythm_slug   TEXT,
    caption       TEXT NOT NULL,
    provenance    TEXT NOT NULL,
    published_at  TEXT NOT NULL
  )
`;

const COLUMNS = `id, title, seller, price_minor, currency, audio_url, duration_sec,
                 rhythm_slug, caption, provenance, published_at`;

/**
 * Read per call rather than captured at import, so a test can point the store
 * at a temporary file without the module having already made up its mind.
 */
export function marketDbPath(): string {
  const configured = process.env['MIXZEN_MARKET_DB'];

  // Under the app, not under public/: everything in public/ is served, and the
  // database holds nothing anyone should be able to download whole.
  return resolve(process.cwd(), configured ?? 'data/market.db');
}

interface OpenStore {
  readonly db: DatabaseSync;
  readonly path: string;
}

let current: OpenStore | null = null;

/**
 * Open the database, creating the schema if this is the first time.
 *
 * Handing back the existing handle when the path is unchanged is the point:
 * Next runs a route handler per request, and a connection opened per request
 * is a file handle nothing ever closes.
 */
export function openStore(path: string = marketDbPath()): DatabaseSync {
  if (current) {
    if (current.path === path) return current.db;
    // Only a test asks for a second path. The app has exactly one database.
    closeStore();
  }

  // The directory is gitignored, so a fresh clone does not have it.
  mkdirSync(dirname(path), { recursive: true });

  const db = new DatabaseSync(path);
  db.exec(SCHEMA);
  current = { db, path };

  return db;
}

export function closeStore(): void {
  current?.db.close();
  current = null;
}

/** The open handle, opening the configured database the first time it is asked for. */
function handle(): DatabaseSync {
  return current?.db ?? openStore();
}

export function insertListing(listing: Listing): void {
  handle()
    .prepare(`INSERT INTO listings (${COLUMNS}) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`)
    .run(
      listing.id,
      listing.title,
      listing.seller,
      listing.priceMinor,
      listing.currency,
      listing.audioUrl,
      listing.durationSec,
      listing.rhythmSlug,
      listing.caption,
      JSON.stringify(listing.provenance),
      listing.publishedAt,
    );
}

export function listListings(): Listing[] {
  const rows = handle()
    .prepare(
      // rowid breaks the tie. Publishing twice inside one millisecond is
      // ordinary while someone is clicking through a demonstration, and two
      // listings swapping places between page loads reads as a bug.
      `SELECT ${COLUMNS} FROM listings ORDER BY published_at DESC, rowid DESC`,
    )
    .all();

  return rows.map(toListing).filter((listing): listing is Listing => listing !== null);
}

export function getListing(id: string): Listing | null {
  const row = handle().prepare(`SELECT ${COLUMNS} FROM listings WHERE id = ?`).get(id);

  return row ? toListing(row) : null;
}

/**
 * One row as a Listing, or nothing if its provenance cannot be read.
 *
 * The asymmetry with the other columns is deliberate. A missing title comes
 * back as an empty title, which is visibly wrong and wrong in a way nobody is
 * misled by. There is no equivalent for provenance: `layer` is live or cache
 * and nothing else, so any placeholder would state where the audio came from
 * on no evidence. That is the one claim this app will not make, so the row is
 * dropped instead and the rest of the page still renders.
 */
function toListing(row: Record<string, unknown>): Listing | null {
  const provenance = readProvenance(parseJson(row['provenance']));

  if (!provenance) {
    console.warn(`[market] hid listing ${text(row['id'])}: its provenance could not be read`);
    return null;
  }

  return {
    id: text(row['id']),
    title: text(row['title']),
    seller: text(row['seller']),
    priceMinor: optionalInteger(row['price_minor']),
    currency: text(row['currency']),
    audioUrl: text(row['audio_url']),
    durationSec: number(row['duration_sec']),
    rhythmSlug: optionalText(row['rhythm_slug']),
    caption: text(row['caption']),
    provenance,
    publishedAt: text(row['published_at']),
  };
}

/**
 * What counts as provenance we are willing to serve.
 *
 * Exported so publish.ts checks the same thing on the way in that this file
 * checks on the way out. Splitting the two would let a listing be accepted and
 * then never appear, which is the worst of both answers.
 */
export function readProvenance(value: unknown): Provenance | null {
  if (value === null || typeof value !== 'object') return null;

  const raw = value as Record<string, unknown>;
  const layer = raw['layer'];
  const backend = raw['backend'];
  const generatedAt = raw['generatedAt'];
  const caption = raw['caption'];

  if (layer !== 'live' && layer !== 'cache') return null;
  if (typeof backend !== 'string') return null;
  if (typeof generatedAt !== 'string') return null;
  if (typeof caption !== 'string') return null;

  const provenance: Provenance = { layer, backend, generatedAt, caption };

  // Absent stays absent. Writing `model: undefined` would make a listing that
  // never recorded a model differ from one that did, in a way JSON hides.
  const model = raw['model'];
  const seed = raw['seed'];
  if (typeof model === 'string') provenance.model = model;
  if (typeof seed === 'number') provenance.seed = seed;

  return provenance;
}

function parseJson(value: unknown): unknown {
  if (typeof value !== 'string') return null;

  try {
    return JSON.parse(value);
  } catch {
    return null;
  }
}

function text(value: unknown): string {
  return typeof value === 'string' ? value : '';
}

function optionalText(value: unknown): string | null {
  return typeof value === 'string' ? value : null;
}

function number(value: unknown): number {
  return typeof value === 'number' && Number.isFinite(value) ? value : 0;
}

function optionalInteger(value: unknown): number | null {
  return typeof value === 'number' && Number.isSafeInteger(value) ? value : null;
}
