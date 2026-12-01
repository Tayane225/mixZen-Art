import { mkdirSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { DatabaseSync } from 'node:sqlite';

/**
 * The app's one SQLite database: listings, songs, music-video jobs.
 *
 * It began as the marketplace's file (data/market.db) and keeps that name and
 * that environment variable, so an existing install opens the database it
 * already has and migrates it forward in place.
 *
 * Migrations are numbered and recorded in PRAGMA user_version. Each one is
 * written to be safe on a database that is partly there already - CREATE ...
 * IF NOT EXISTS, ADD COLUMN only when the column is missing - because a
 * demonstration machine's database is whatever the last rehearsal left.
 */

export function appDbPath(): string {
  const configured = process.env['MIXZEN_DB'] ?? process.env['MIXZEN_MARKET_DB'];
  if (configured) return resolve(/* turbopackIgnore: true */ process.cwd(), configured);
  // Under the app, not under public/: everything in public/ is served, and the
  // database holds nothing anyone should be able to download whole.
  return join(process.cwd(), 'data', 'market.db');
}

/** Where songs, rendered videos and job scratch files live. Not served statically. */
export function dataDir(): string {
  const configured = process.env['MIXZEN_DATA_DIR'];
  if (configured) return resolve(/* turbopackIgnore: true */ process.cwd(), configured);
  return join(process.cwd(), 'data');
}

interface Open {
  readonly db: DatabaseSync;
  readonly path: string;
}

let current: Open | null = null;

function columns(db: DatabaseSync, table: string): Set<string> {
  const rows = db.prepare(`PRAGMA table_info(${table})`).all() as Array<{ name: string }>;
  return new Set(rows.map((row) => row.name));
}

function addColumn(db: DatabaseSync, table: string, definition: string): void {
  const name = definition.split(/\s+/)[0] ?? '';
  if (!columns(db, table).has(name)) db.exec(`ALTER TABLE ${table} ADD COLUMN ${definition}`);
}

const MIGRATIONS: ReadonlyArray<(db: DatabaseSync) => void> = [
  // 1 — the original marketplace table.
  (db) => {
    db.exec(`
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
    `);
  },
  // 2 — songs, music-video jobs and their segments; listings gain an owner,
  // a description, a video and the rights confirmation they were published on.
  (db) => {
    db.exec(`
      CREATE TABLE IF NOT EXISTS songs (
        id                 TEXT PRIMARY KEY,
        creator_id         TEXT NOT NULL,
        title              TEXT NOT NULL,
        prompt             TEXT NOT NULL,
        lyrics             TEXT NOT NULL,
        language           TEXT NOT NULL,
        style_slug         TEXT,
        style_confident    INTEGER NOT NULL,
        tempo_bpm          REAL,
        pulses_per_bar     INTEGER,
        downbeat_offset_ms REAL,
        meter_measured     INTEGER NOT NULL DEFAULT 0,
        caption            TEXT NOT NULL,
        duration_sec       REAL NOT NULL,
        provenance         TEXT NOT NULL,
        source_audio_url   TEXT NOT NULL,
        audio_file         TEXT,
        audio_mime         TEXT,
        created_at         TEXT NOT NULL
      );
      CREATE INDEX IF NOT EXISTS songs_creator ON songs(creator_id);

      CREATE TABLE IF NOT EXISTS video_jobs (
        id                   TEXT PRIMARY KEY,
        song_id              TEXT NOT NULL,
        creator_id           TEXT NOT NULL,
        provider             TEXT NOT NULL,
        model                TEXT,
        resolution           TEXT,
        fps                  INTEGER,
        style                TEXT NOT NULL,
        applied_style        TEXT NOT NULL,
        style_note           TEXT,
        user_prompt          TEXT NOT NULL,
        brief                TEXT NOT NULL,
        continuity           TEXT NOT NULL,
        plan_basis           TEXT NOT NULL,
        status               TEXT NOT NULL,
        progress             REAL NOT NULL DEFAULT 0,
        segment_count        INTEGER NOT NULL DEFAULT 0,
        completed_segments   INTEGER NOT NULL DEFAULT 0,
        price_per_second_usd REAL,
        estimated_cost_usd   REAL,
        billed_seconds       REAL NOT NULL DEFAULT 0,
        actual_cost_usd      REAL,
        error_code           TEXT,
        error_message        TEXT,
        video_file           TEXT,
        video_duration_sec   REAL,
        idempotency_key      TEXT,
        cancel_requested     INTEGER NOT NULL DEFAULT 0,
        created_at           TEXT NOT NULL,
        updated_at           TEXT NOT NULL,
        completed_at         TEXT
      );
      CREATE INDEX IF NOT EXISTS video_jobs_song ON video_jobs(song_id);
      CREATE UNIQUE INDEX IF NOT EXISTS video_jobs_idempotency
        ON video_jobs(creator_id, idempotency_key) WHERE idempotency_key IS NOT NULL;

      CREATE TABLE IF NOT EXISTS video_segments (
        job_id          TEXT NOT NULL,
        idx             INTEGER NOT NULL,
        start_sec       REAL NOT NULL,
        end_sec         REAL NOT NULL,
        prompt          TEXT NOT NULL,
        camera_motion   TEXT,
        status          TEXT NOT NULL,
        remote_id       TEXT,
        submitted_at    TEXT,
        attempts        INTEGER NOT NULL DEFAULT 0,
        next_attempt_at TEXT,
        video_file      TEXT,
        billed_seconds  REAL NOT NULL DEFAULT 0,
        error_code      TEXT,
        error_message   TEXT,
        updated_at      TEXT NOT NULL,
        PRIMARY KEY (job_id, idx)
      );
    `);
    addColumn(db, 'listings', 'description TEXT');
    addColumn(db, 'listings', 'video_url TEXT');
    addColumn(db, 'listings', 'video_provenance TEXT');
    addColumn(db, 'listings', 'song_id TEXT');
    addColumn(db, 'listings', 'creator_id TEXT');
    addColumn(db, 'listings', 'rights_confirmed_at TEXT');
    // One listing per song: publishing twice answers with the first listing.
    db.exec(
      'CREATE UNIQUE INDEX IF NOT EXISTS listings_song ON listings(song_id) WHERE song_id IS NOT NULL',
    );
  },
];

export const SCHEMA_VERSION = MIGRATIONS.length;

function migrate(db: DatabaseSync): void {
  const row = db.prepare('PRAGMA user_version').get() as { user_version: number };
  for (let version = row.user_version; version < MIGRATIONS.length; version += 1) {
    db.exec('BEGIN');
    try {
      MIGRATIONS[version]?.(db);
      db.exec(`PRAGMA user_version = ${version + 1}`);
      db.exec('COMMIT');
    } catch (cause) {
      db.exec('ROLLBACK');
      throw cause;
    }
  }
}

/**
 * Open the database, migrating it if needed. Handing back the existing handle
 * when the path is unchanged is the point: Next runs a route handler per
 * request, and a connection per request is a file handle nothing closes.
 */
export function openDatabase(path: string = appDbPath()): DatabaseSync {
  if (current) {
    if (current.path === path) return current.db;
    // Only a test asks for a second path. The app has exactly one database.
    closeDatabase();
  }
  mkdirSync(dirname(path), { recursive: true });
  const db = new DatabaseSync(path);
  // Several route handlers and the job runner share this file; wait briefly on
  // a lock instead of failing with SQLITE_BUSY.
  db.exec('PRAGMA busy_timeout = 5000');
  db.exec('PRAGMA journal_mode = WAL');
  migrate(db);
  current = { db, path };
  return db;
}

export function closeDatabase(): void {
  current?.db.close();
  current = null;
}

export function database(): DatabaseSync {
  return current?.db ?? openDatabase();
}
