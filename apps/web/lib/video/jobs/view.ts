import { signedMediaUrl } from '../../media.ts';
import { segmentsOf, type VideoJob } from './store.ts';

/**
 * What a client is shown about a music-video job.
 *
 * Built field by field, never by spreading the row: the row holds the creator
 * id, file names and the provider's job ids, none of which a client needs, and
 * a spread would publish whatever column is added next.
 */

export interface JobView {
  id: string;
  songId: string;
  /** "ai" for a generative model, "procedural" for ffmpeg. Never conflated. */
  kind: 'ai' | 'procedural';
  provenanceLabel: string;
  provider: string;
  model: string | null;
  resolution: string | null;
  fps: number | null;
  style: string;
  appliedStyle: string;
  styleNote: string | null;
  continuity: string;
  planBasis: string;
  status: string;
  progress: number;
  segmentCount: number;
  completedSegments: number;
  estimatedCostUsd: number | null;
  actualCostUsd: number | null;
  billedSeconds: number;
  pricePerSecondUsd: number | null;
  cancelRequested: boolean;
  error: { code: string; message: string } | null;
  segments: Array<{
    index: number;
    startSec: number;
    endSec: number;
    status: string;
    error: string | null;
  }>;
  videoUrl: string | null;
  downloadUrl: string | null;
  videoDurationSec: number | null;
  createdAt: string;
  updatedAt: string;
  completedAt: string | null;
}

export function provenanceLabel(job: Pick<VideoJob, 'provider' | 'model'>): string {
  if (job.provider === 'ltx') return `AI-generated video (LTX ${job.model ?? 'audio-to-video'})`;
  if (job.provider === 'claude') {
    return `Scenes drawn by Claude (${job.model ?? 'Anthropic API'}) as vector art, animated to the beat by ffmpeg`;
  }
  return 'Procedural video (ffmpeg, no AI model)';
}

export function jobView(job: VideoJob): JobView {
  const completed = job.status === 'completed' && job.videoFile !== null;
  const video = completed ? signedMediaUrl(`/api/video-jobs/${job.id}/video`) : null;
  return {
    id: job.id,
    songId: job.songId,
    kind: job.provider === 'procedural' ? 'procedural' : 'ai',
    provenanceLabel: provenanceLabel(job),
    provider: job.provider,
    model: job.model,
    resolution: job.resolution,
    fps: job.fps,
    style: job.style,
    appliedStyle: job.appliedStyle,
    styleNote: job.styleNote,
    continuity: job.continuity,
    planBasis: job.planBasis,
    status: job.status,
    progress: Math.round(job.progress * 1000) / 1000,
    segmentCount: job.segmentCount,
    completedSegments: job.completedSegments,
    estimatedCostUsd: job.estimatedCostUsd,
    actualCostUsd: job.actualCostUsd,
    billedSeconds: job.billedSeconds,
    pricePerSecondUsd: job.pricePerSecondUsd,
    cancelRequested: job.cancelRequested,
    error: job.errorCode ? { code: job.errorCode, message: job.errorMessage ?? '' } : null,
    segments: segmentsOf(job.id).map((segment) => ({
      index: segment.index,
      startSec: segment.startSec,
      endSec: segment.endSec,
      status: segment.status,
      error: segment.errorMessage,
    })),
    videoUrl: video,
    downloadUrl: video === null ? null : `${video}&download=1`,
    videoDurationSec: job.videoDurationSec,
    createdAt: job.createdAt,
    updatedAt: job.updatedAt,
    completedAt: job.completedAt,
  };
}
