import { database } from '../db.ts';
import type { Provenance } from '../generation/types.ts';
import { readProvenance } from '../market/store.ts';

/**
 * Songs the studio generated, and who generated them.
 *
 * Before this table a generated track existed only in the browser's state: a
 * URL and a caption. Nothing could own it, so nothing could check that the
 * visitor asking for a paid music video, or publishing to the market, was the
 * visitor who made it. A song row is that record: its creator, the brief it was
 * made from, the rhythm grid its video cuts follow, and where its audio is kept.
 */

export interface Song {
  id: string;
  creatorId: string;
  title: string;
  prompt: string;
  lyrics: string;
  language: string;
  /** The rhythm family or preset that drove generation; null for an unnamed groove. */
  styleSlug: string | null;
  /**
   * True when that style is one the studio stands behind: chosen from the menu,
   * named by the user, or named by the analyser. False for a measured groove the
   * analyser would not name. The video brief only uses a cultural theme when true.
   */
  styleConfident: boolean;
  tempoBpm: number | null;
  pulsesPerBar: number | null;
  downbeatOffsetMs: number | null;
  /** True when tempo and meter came from measuring a recording, not the brief. */
  meterMeasured: boolean;
  caption: string;
  durationSec: number;
  provenance: Provenance;
  /** Where the generator served it: a Space URL, or a /cache path. */
  sourceAudioUrl: string;
  /** Where this app keeps it: "data:songs/<id>.mp3" or "public:cache/x.mp3". */
  audioFile: string | null;
  audioMime: string | null;
  createdAt: string;
}

const COLUMNS = `id, creator_id, title, prompt, lyrics, language, style_slug, style_confident,
  tempo_bpm, pulses_per_bar, downbeat_offset_ms, meter_measured, caption, duration_sec,
  provenance, source_audio_url, audio_file, audio_mime, created_at`;

export function insertSong(song: Song): void {
  database()
    .prepare(`INSERT INTO songs (${COLUMNS}) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`)
    .run(
      song.id,
      song.creatorId,
      song.title,
      song.prompt,
      song.lyrics,
      song.language,
      song.styleSlug,
      song.styleConfident ? 1 : 0,
      song.tempoBpm,
      song.pulsesPerBar,
      song.downbeatOffsetMs,
      song.meterMeasured ? 1 : 0,
      song.caption,
      song.durationSec,
      JSON.stringify(song.provenance),
      song.sourceAudioUrl,
      song.audioFile,
      song.audioMime,
      song.createdAt,
    );
}

export function setSongAudio(id: string, audioFile: string, audioMime: string): void {
  database()
    .prepare('UPDATE songs SET audio_file = ?, audio_mime = ? WHERE id = ?')
    .run(audioFile, audioMime, id);
}

export function getSong(id: string): Song | null {
  const row = database().prepare(`SELECT ${COLUMNS} FROM songs WHERE id = ?`).get(id);
  return row ? toSong(row) : null;
}

/**
 * The song, but only for the creator who made it. Anyone else gets null - the
 * same answer as a song that does not exist, so ids cannot be probed.
 */
export function getOwnedSong(id: string, creatorId: string | null): Song | null {
  if (creatorId === null) return null;
  const song = getSong(id);
  return song !== null && song.creatorId === creatorId ? song : null;
}

function toSong(row: Record<string, unknown>): Song | null {
  const provenance = readProvenance(parseJson(row['provenance']));
  if (!provenance) return null;
  return {
    id: String(row['id']),
    creatorId: String(row['creator_id']),
    title: String(row['title'] ?? ''),
    prompt: String(row['prompt'] ?? ''),
    lyrics: String(row['lyrics'] ?? ''),
    language: String(row['language'] ?? ''),
    styleSlug: typeof row['style_slug'] === 'string' ? row['style_slug'] : null,
    styleConfident: row['style_confident'] === 1,
    tempoBpm: finite(row['tempo_bpm']),
    pulsesPerBar: finite(row['pulses_per_bar']),
    downbeatOffsetMs: finite(row['downbeat_offset_ms']),
    meterMeasured: row['meter_measured'] === 1,
    caption: String(row['caption'] ?? ''),
    durationSec: finite(row['duration_sec']) ?? 0,
    provenance,
    sourceAudioUrl: String(row['source_audio_url'] ?? ''),
    audioFile: typeof row['audio_file'] === 'string' ? row['audio_file'] : null,
    audioMime: typeof row['audio_mime'] === 'string' ? row['audio_mime'] : null,
    createdAt: String(row['created_at'] ?? ''),
  };
}

function finite(value: unknown): number | null {
  return typeof value === 'number' && Number.isFinite(value) ? value : null;
}

function parseJson(value: unknown): unknown {
  if (typeof value !== 'string') return null;
  try {
    return JSON.parse(value);
  } catch {
    return null;
  }
}
