import { absoluteAudioUrl, RequestFailed } from './api.ts';
import { API_TARGET } from './config.ts';
import { creatorHeaders } from './session.ts';

/**
 * Music videos and publishing, through the same routes the web studio uses.
 *
 * Nothing here decides anything: the estimate, the cost confirmation, the job
 * and the listing rules all live on the server, and this module only carries
 * requests there and reads the answers back - checked at runtime, for the
 * reason api.ts gives: a wrong base URL answers 200 with somebody else's page.
 */

export interface Estimate {
  available: boolean;
  unavailableReason: string | null;
  segments: number;
  billedSeconds: number;
  pricePerSecondUsd: number;
  costUsd: number;
  planBasis: string;
  styleNote: string | null;
}

export interface VideoJob {
  id: string;
  kind: 'ai' | 'procedural';
  provenanceLabel: string;
  status: string;
  progress: number;
  segmentCount: number;
  completedSegments: number;
  cancelRequested: boolean;
  error: string | null;
  actualCostUsd: number | null;
  /** Absolute, playable, signed; null until the job completes. */
  videoUrl: string | null;
  downloadUrl: string | null;
}

export interface Listing {
  id: string;
  title: string;
  /** Absolute URL of the listing page on the studio. */
  pageUrl: string;
}

export interface VideoOptions {
  provider: 'claude' | 'procedural';
  style: string;
  prompt: string;
  model: 'ltx-2-5-fast' | 'ltx-2-5-pro';
  resolution: '720p' | '1080p';
}

type Json = Record<string, unknown>;

async function call(path: string, method: 'GET' | 'POST', body?: unknown): Promise<{ status: number; body: Json | null }> {
  let response: Response;
  try {
    response = await fetch(`${API_TARGET.baseUrl}${path}`, {
      method,
      headers: { 'content-type': 'application/json', ...(await creatorHeaders()) },
      ...(body === undefined ? {} : { body: JSON.stringify(body) }),
    });
  } catch {
    throw new RequestFailed(`Could not reach the studio at ${API_TARGET.baseUrl}.`);
  }
  const parsed: unknown = await response.json().catch(() => null);
  return {
    status: response.status,
    body: typeof parsed === 'object' && parsed !== null ? (parsed as Json) : null,
  };
}

function errorText(body: Json | null, status: number): string {
  const error = body?.['error'];
  return typeof error === 'string' && error !== '' ? error : `The studio answered ${status}.`;
}

function num(body: Json, key: string): number {
  const value = body[key];
  return typeof value === 'number' && Number.isFinite(value) ? value : 0;
}

function str(body: Json, key: string): string | null {
  const value = body[key];
  return typeof value === 'string' ? value : null;
}

function readJob(raw: unknown): VideoJob {
  if (typeof raw !== 'object' || raw === null) throw new RequestFailed('The studio did not answer with a video job.');
  const job = raw as Json;
  const id = str(job, 'id');
  if (id === null) throw new RequestFailed('The studio did not answer with a video job.');
  const video = str(job, 'videoUrl');
  const download = str(job, 'downloadUrl');
  const error = job['error'];
  return {
    id,
    kind: job['kind'] === 'procedural' ? 'procedural' : 'ai',
    provenanceLabel: str(job, 'provenanceLabel') ?? '',
    status: str(job, 'status') ?? 'unknown',
    progress: num(job, 'progress'),
    segmentCount: num(job, 'segmentCount'),
    completedSegments: num(job, 'completedSegments'),
    cancelRequested: job['cancelRequested'] === true,
    error:
      typeof error === 'object' && error !== null && typeof (error as Json)['message'] === 'string'
        ? ((error as Json)['message'] as string)
        : null,
    actualCostUsd: typeof job['actualCostUsd'] === 'number' ? (job['actualCostUsd'] as number) : null,
    videoUrl: video === null ? null : absoluteAudioUrl(video, API_TARGET.baseUrl),
    downloadUrl: download === null ? null : absoluteAudioUrl(download, API_TARGET.baseUrl),
  };
}

export async function estimateVideo(songId: string, options: VideoOptions): Promise<Estimate> {
  const { status, body } = await call(`/api/songs/${songId}/videos/estimate`, 'POST', options);
  if (status !== 200 || body === null) throw new RequestFailed(errorText(body, status));
  const segments = body['segments'];
  return {
    available: body['available'] === true,
    unavailableReason: str(body, 'unavailableReason'),
    segments: Array.isArray(segments) ? segments.length : 0,
    billedSeconds: num(body, 'billedSeconds'),
    pricePerSecondUsd: num(body, 'pricePerSecondUsd'),
    costUsd: num(body, 'costUsd'),
    planBasis: str(body, 'planBasis') ?? '',
    styleNote: str(body, 'styleNote'),
  };
}

export async function startVideo(
  songId: string,
  options: VideoOptions,
  idempotencyKey: string,
  confirmedCostUsd: number,
): Promise<VideoJob> {
  const { status, body } = await call(`/api/songs/${songId}/videos`, 'POST', {
    ...options,
    idempotencyKey,
    confirmedCostUsd,
  });
  if ((status !== 200 && status !== 202) || body === null) throw new RequestFailed(errorText(body, status));
  return readJob(body['job']);
}

export async function videoJob(jobId: string): Promise<VideoJob> {
  const { status, body } = await call(`/api/video-jobs/${jobId}`, 'GET');
  if (status !== 200) throw new RequestFailed(errorText(body, status));
  return readJob(body);
}

export async function cancelVideo(jobId: string): Promise<VideoJob> {
  const { status, body } = await call(`/api/video-jobs/${jobId}/cancel`, 'POST');
  if (status !== 200 || body === null) throw new RequestFailed(errorText(body, status));
  return readJob(body['job']);
}

export interface PublishInput {
  songId: string;
  title: string;
  seller: string;
  description: string;
  videoJobId: string | null;
  rightsConfirmed: boolean;
}

export async function publishSong(input: PublishInput): Promise<{ listing: Listing; already: boolean }> {
  const { status, body } = await call('/api/market', 'POST', {
    ...input,
    priceMinor: null,
    currency: 'GBP',
  });
  if ((status !== 200 && status !== 201) || body === null) throw new RequestFailed(errorText(body, status));
  const listing = body['listing'];
  if (typeof listing !== 'object' || listing === null) throw new RequestFailed('The studio did not answer with a listing.');
  const id = str(listing as Json, 'id');
  if (id === null) throw new RequestFailed('The studio did not answer with a listing.');
  return {
    listing: {
      id,
      title: str(listing as Json, 'title') ?? '',
      pageUrl: `${API_TARGET.baseUrl}/market/${id}`,
    },
    already: body['alreadyPublished'] === true,
  };
}
