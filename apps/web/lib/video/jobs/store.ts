import { database } from '../../db.ts';

/**
 * Music-video jobs and their segments, persisted so a job survives a restart.
 *
 * A job is the unit the user confirms and pays for. Its segments are what the
 * provider sees: each records its own remote job id, attempts and state, so a
 * restart resumes polling where it stopped and a failed segment can be
 * regenerated without touching the ones that succeeded.
 */

export const JOB_STATUSES = [
  'queued',
  'preparing',
  'uploading',
  'generating',
  'assembling',
  'completed',
  'failed',
  'cancelled',
] as const;
export type JobStatus = (typeof JOB_STATUSES)[number];
export const TERMINAL: ReadonlySet<JobStatus> = new Set(['completed', 'failed', 'cancelled']);

export type SegmentStatus = 'pending' | 'submitted' | 'completed' | 'failed';
export type Provider = 'ltx' | 'procedural' | 'claude';
export type Continuity = 'chained' | 'independent';

export interface VideoJob {
  id: string;
  songId: string;
  creatorId: string;
  provider: Provider;
  model: string | null;
  resolution: string | null;
  fps: number | null;
  style: string;
  appliedStyle: string;
  styleNote: string | null;
  userPrompt: string;
  /** The shared visual brief; every segment prompt is derived from it, idempotently. */
  brief: string;
  continuity: Continuity;
  planBasis: string;
  status: JobStatus;
  progress: number;
  segmentCount: number;
  completedSegments: number;
  pricePerSecondUsd: number | null;
  estimatedCostUsd: number | null;
  billedSeconds: number;
  actualCostUsd: number | null;
  errorCode: string | null;
  errorMessage: string | null;
  videoFile: string | null;
  videoDurationSec: number | null;
  idempotencyKey: string | null;
  cancelRequested: boolean;
  createdAt: string;
  updatedAt: string;
  completedAt: string | null;
}

export interface VideoSegment {
  jobId: string;
  index: number;
  startSec: number;
  endSec: number;
  prompt: string;
  cameraMotion: string | null;
  status: SegmentStatus;
  remoteId: string | null;
  submittedAt: string | null;
  attempts: number;
  nextAttemptAt: string | null;
  videoFile: string | null;
  billedSeconds: number;
  errorCode: string | null;
  errorMessage: string | null;
  updatedAt: string;
}

const JOB_FIELDS: Readonly<Record<keyof VideoJob, string>> = {
  id: 'id',
  songId: 'song_id',
  creatorId: 'creator_id',
  provider: 'provider',
  model: 'model',
  resolution: 'resolution',
  fps: 'fps',
  style: 'style',
  appliedStyle: 'applied_style',
  styleNote: 'style_note',
  userPrompt: 'user_prompt',
  brief: 'brief',
  continuity: 'continuity',
  planBasis: 'plan_basis',
  status: 'status',
  progress: 'progress',
  segmentCount: 'segment_count',
  completedSegments: 'completed_segments',
  pricePerSecondUsd: 'price_per_second_usd',
  estimatedCostUsd: 'estimated_cost_usd',
  billedSeconds: 'billed_seconds',
  actualCostUsd: 'actual_cost_usd',
  errorCode: 'error_code',
  errorMessage: 'error_message',
  videoFile: 'video_file',
  videoDurationSec: 'video_duration_sec',
  idempotencyKey: 'idempotency_key',
  cancelRequested: 'cancel_requested',
  createdAt: 'created_at',
  updatedAt: 'updated_at',
  completedAt: 'completed_at',
};

const SEGMENT_FIELDS: Readonly<Record<keyof VideoSegment, string>> = {
  jobId: 'job_id',
  index: 'idx',
  startSec: 'start_sec',
  endSec: 'end_sec',
  prompt: 'prompt',
  cameraMotion: 'camera_motion',
  status: 'status',
  remoteId: 'remote_id',
  submittedAt: 'submitted_at',
  attempts: 'attempts',
  nextAttemptAt: 'next_attempt_at',
  videoFile: 'video_file',
  billedSeconds: 'billed_seconds',
  errorCode: 'error_code',
  errorMessage: 'error_message',
  updatedAt: 'updated_at',
};

type SqlValue = string | number | null;

function toSql(value: unknown): SqlValue {
  if (typeof value === 'boolean') return value ? 1 : 0;
  if (value === undefined) return null;
  return value as SqlValue;
}

function fromRow<T>(row: Record<string, unknown>, fields: Readonly<Record<string, string>>): T {
  const out: Record<string, unknown> = {};
  for (const [key, column] of Object.entries(fields)) out[key] = row[column] ?? null;
  return out as T;
}

function toJob(row: Record<string, unknown>): VideoJob {
  const job = fromRow<VideoJob>(row, JOB_FIELDS);
  job.cancelRequested = row['cancel_requested'] === 1;
  return job;
}

function toSegment(row: Record<string, unknown>): VideoSegment {
  return fromRow<VideoSegment>(row, SEGMENT_FIELDS);
}

export function insertJob(job: VideoJob, segments: readonly VideoSegment[]): void {
  const db = database();
  const jobColumns = Object.values(JOB_FIELDS);
  const segmentColumns = Object.values(SEGMENT_FIELDS);
  db.exec('BEGIN');
  try {
    db.prepare(
      `INSERT INTO video_jobs (${jobColumns.join(', ')}) VALUES (${jobColumns.map(() => '?').join(', ')})`,
    ).run(...Object.keys(JOB_FIELDS).map((key) => toSql(job[key as keyof VideoJob])));
    const insert = db.prepare(
      `INSERT INTO video_segments (${segmentColumns.join(', ')}) VALUES (${segmentColumns.map(() => '?').join(', ')})`,
    );
    for (const segment of segments) {
      insert.run(...Object.keys(SEGMENT_FIELDS).map((key) => toSql(segment[key as keyof VideoSegment])));
    }
    db.exec('COMMIT');
  } catch (cause) {
    db.exec('ROLLBACK');
    throw cause;
  }
}

export function getJob(id: string): VideoJob | null {
  const row = database().prepare('SELECT * FROM video_jobs WHERE id = ?').get(id);
  return row ? toJob(row) : null;
}

/** The job for its creator only; anyone else gets null, as for a missing job. */
export function getOwnedJob(id: string, creatorId: string | null): VideoJob | null {
  if (creatorId === null) return null;
  const job = getJob(id);
  return job !== null && job.creatorId === creatorId ? job : null;
}

export function findByIdempotencyKey(creatorId: string, key: string): VideoJob | null {
  const row = database()
    .prepare('SELECT * FROM video_jobs WHERE creator_id = ? AND idempotency_key = ?')
    .get(creatorId, key);
  return row ? toJob(row) : null;
}

export function jobsForSong(songId: string, creatorId: string): VideoJob[] {
  return database()
    .prepare('SELECT * FROM video_jobs WHERE song_id = ? AND creator_id = ? ORDER BY created_at DESC')
    .all(songId, creatorId)
    .map(toJob);
}

export function activeJobForSong(songId: string, creatorId: string): VideoJob | null {
  return jobsForSong(songId, creatorId).find((job) => !TERMINAL.has(job.status)) ?? null;
}

export function segmentsOf(jobId: string): VideoSegment[] {
  return database()
    .prepare('SELECT * FROM video_segments WHERE job_id = ? ORDER BY idx')
    .all(jobId)
    .map(toSegment);
}

export function updateJob(id: string, patch: Partial<VideoJob>): void {
  const entries = Object.entries({ ...patch, updatedAt: new Date().toISOString() });
  const assignments = entries.map(([key]) => `${JOB_FIELDS[key as keyof VideoJob]} = ?`);
  database()
    .prepare(`UPDATE video_jobs SET ${assignments.join(', ')} WHERE id = ?`)
    .run(...entries.map(([, value]) => toSql(value)), id);
}

export function updateSegment(jobId: string, index: number, patch: Partial<VideoSegment>): void {
  const entries = Object.entries({ ...patch, updatedAt: new Date().toISOString() });
  const assignments = entries.map(([key]) => `${SEGMENT_FIELDS[key as keyof VideoSegment]} = ?`);
  database()
    .prepare(`UPDATE video_segments SET ${assignments.join(', ')} WHERE job_id = ? AND idx = ?`)
    .run(...entries.map(([, value]) => toSql(value)), jobId, index);
}

/** The oldest job not yet finished: what the runner works on next. */
export function nextRunnableJob(): VideoJob | null {
  const row = database()
    .prepare(
      `SELECT * FROM video_jobs WHERE status NOT IN ('completed', 'failed', 'cancelled')
       ORDER BY created_at ASC LIMIT 1`,
    )
    .get();
  return row ? toJob(row) : null;
}

export function requestCancel(id: string): void {
  updateJob(id, { cancelRequested: true });
}

/**
 * Put a failed job back in the queue, re-arming ONLY its failed segments.
 * Completed segments keep their video; nothing that succeeded is paid for twice.
 */
export function rearmFailedSegments(jobId: string): number {
  const failed = segmentsOf(jobId).filter((segment) => segment.status === 'failed');
  for (const segment of failed) {
    updateSegment(jobId, segment.index, {
      status: 'pending',
      remoteId: null,
      submittedAt: null,
      attempts: 0,
      nextAttemptAt: null,
      errorCode: null,
      errorMessage: null,
    });
  }
  updateJob(jobId, {
    status: 'queued',
    errorCode: null,
    errorMessage: null,
    cancelRequested: false,
    completedAt: null,
  });
  return failed.length;
}
