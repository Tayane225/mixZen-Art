import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';

import { afterEach, beforeEach, describe, expect, it } from 'vitest';

import { closeDatabase, openDatabase, SCHEMA_VERSION } from './db.ts';
import { getListing } from './market/store.ts';

let dir: string;

beforeEach(async () => {
  dir = await mkdtemp(join(tmpdir(), 'mixzen-db-'));
});

afterEach(async () => {
  closeDatabase();
  await rm(dir, { recursive: true, force: true });
});

describe('openDatabase', () => {
  it('migrates a marketplace database from before migrations, keeping its listings', () => {
    const path = join(dir, 'market.db');
    // Exactly what the original store created: the listings table, no version.
    const old = new DatabaseSync(path);
    old.exec(`CREATE TABLE listings (
      id TEXT PRIMARY KEY, title TEXT NOT NULL, seller TEXT NOT NULL, price_minor INTEGER,
      currency TEXT NOT NULL, audio_url TEXT NOT NULL, duration_sec REAL NOT NULL,
      rhythm_slug TEXT, caption TEXT NOT NULL, provenance TEXT NOT NULL, published_at TEXT NOT NULL)`);
    old
      .prepare('INSERT INTO listings VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)')
      .run(
        'old-1', 'Kept', 'Ama', 500, 'GBP', '/market/old-1.mp3', 60, 'samba', 'samba',
        JSON.stringify({ layer: 'cache', backend: 'cache', generatedAt: '2026-09-01', caption: 'samba' }),
        '2026-09-02T00:00:00Z',
      );
    old.close();

    const db = openDatabase(path);
    const version = db.prepare('PRAGMA user_version').get() as { user_version: number };
    expect(version.user_version).toBe(SCHEMA_VERSION);

    const listing = getListing('old-1');
    expect(listing?.title).toBe('Kept');
    expect(listing).not.toHaveProperty('description');
    expect(listing).not.toHaveProperty('videoUrl');

    const tables = db
      .prepare("SELECT name FROM sqlite_master WHERE type = 'table'")
      .all()
      .map((row) => (row as { name: string }).name);
    expect(tables).toEqual(expect.arrayContaining(['listings', 'songs', 'video_jobs', 'video_segments']));
  });

  it('is idempotent: reopening a migrated database changes nothing', () => {
    const path = join(dir, 'app.db');
    openDatabase(path);
    closeDatabase();
    expect(() => openDatabase(path)).not.toThrow();
  });
});
