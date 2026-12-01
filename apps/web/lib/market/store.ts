import type { DatabaseSync } from 'node:sqlite';

import { appDbPath, closeDatabase, database, openDatabase } from '../db.ts';
import type { Provenance } from '../generation/types.ts';
import type { Listing, VideoProvenance } from './types.ts';

/**
 * Where listings live: the app's SQLite database (lib/db.ts), through
 * node:sqlite.
 *
 * Real SQL with nothing to install, which is what this project needs — the
 * machine that runs the demonstration is not one anybody prepared. Importing
 * the module prints an ExperimentalWarning; that is the entire cost.
 *
 * A JSON file would have been simpler still and was rejected: two publishes
 * arriving together rewrite the same file and one of them loses. SQLite takes
 * the write lock so this file does not have to.
 */

const COLUMNS = `id, title, seller, price_minor, currency, audio_url, duration_sec,
                 rhythm_slug, caption, provenance, published_at,
                 description, video_url, video_provenance, song_id`;

/** Kept for callers and tests that name the market's database. */
export function marketDbPath(): string {
  return appDbPath();
}

export function openStore(path: string = appDbPath()): DatabaseSync {
  return openDatabase(path);
}

export function closeStore(): void {
  closeDatabase();
}

/** What a listing records that the public Listing shape does not show. */
export interface ListingOwnership {
  creatorId?: string;
  rightsConfirmedAt?: string;
}

export function insertListing(listing: Listing, ownership: ListingOwnership = {}): void {
  database()
    .prepare(
      `INSERT INTO listings (${COLUMNS}, creator_id, rights_confirmed_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    )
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
      listing.description ?? null,
      listing.videoUrl ?? null,
      listing.videoProvenance ? JSON.stringify(listing.videoProvenance) : null,
      listing.songId ?? null,
      ownership.creatorId ?? null,
      ownership.rightsConfirmedAt ?? null,
    );
}

export function listListings(): Listing[] {
  const rows = database()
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
  const row = database().prepare(`SELECT ${COLUMNS} FROM listings WHERE id = ?`).get(id);

  return row ? toListing(row) : null;
}

/** The listing already published from this song, if any — what makes publishing idempotent. */
export function getListingForSong(songId: string): Listing | null {
  const row = database().prepare(`SELECT ${COLUMNS} FROM listings WHERE song_id = ?`).get(songId);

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
 *
 * The optional fields are absent rather than null when unset, so a listing
 * published before they existed reads back exactly as it was stored.
 */
function toListing(row: Record<string, unknown>): Listing | null {
  const provenance = readProvenance(parseJson(row['provenance']));

  if (!provenance) {
    console.warn(`[market] hid listing ${text(row['id'])}: its provenance could not be read`);
    return null;
  }

  const listing: Listing = {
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

  const description = optionalText(row['description']);
  const videoUrl = optionalText(row['video_url']);
  const videoProvenance = readVideoProvenance(parseJson(row['video_provenance']));
  const songId = optionalText(row['song_id']);
  if (description !== null && description !== '') listing.description = description;
  if (videoUrl !== null && videoProvenance !== null) {
    // A video is only ever shown with the sentence that says how it was made.
    listing.videoUrl = videoUrl;
    listing.videoProvenance = videoProvenance;
  }
  if (songId !== null) listing.songId = songId;
  return listing;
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

export function readVideoProvenance(value: unknown): VideoProvenance | null {
  if (value === null || typeof value !== 'object') return null;
  const raw = value as Record<string, unknown>;
  const kind = raw['kind'];
  const provider = raw['provider'];
  const createdAt = raw['createdAt'];
  if (kind !== 'ai' && kind !== 'procedural') return null;
  if (typeof provider !== 'string' || typeof createdAt !== 'string') return null;
  const provenance: VideoProvenance = { kind, provider, createdAt };
  if (typeof raw['model'] === 'string') provenance.model = raw['model'];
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
