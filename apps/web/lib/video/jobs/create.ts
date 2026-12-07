import { randomUUID } from 'node:crypto';

import { feltPulsesPerBar, meterFromPulses } from '@repo/core/meter.ts';
import { resolveFamily } from '@repo/core/taxonomy.ts';

import { CLAUDE_MODEL, claudeConfigured, NOT_CONFIGURED, PRICING_CHECKED_ON, PRICING_URL } from '../../claude.ts';
import { resolveAudioLocation } from '../../songs/audio.ts';
import { sceneCount, SCENES_MAX_COST_USD } from '../claude-scenes.ts';
import type { Song } from '../../songs/store.ts';
import { probe } from '../assemble.ts';
import {
  LTX_FPS,
  LTX_MODELS,
  LTX_RESOLUTIONS,
  ltxSettings,
  maxSegmentSec,
  tierOf,
  type LtxModel,
  type ResolutionTier,
} from '../ltx/config.ts';
import { estimateCost } from '../ltx/pricing.ts';
import { buildBrief, cameraMotionFor, segmentPrompt, VIDEO_STYLES, type VideoStyle } from '../ltx/prompt.ts';
import { planSegments, SegmentPlanError, type PlannedSegment } from '../ltx/segments.ts';
import {
  findByIdempotencyKey,
  insertJob,
  type Continuity,
  type Provider,
  type VideoJob,
  type VideoSegment,
} from './store.ts';

/**
 * From "make a video of this song" to a job row: the estimate a user sees, and
 * the job created only once they have confirmed that same estimate.
 */

export class VideoRequestRejected extends Error {
  readonly status: number;
  constructor(message: string, status = 400) {
    super(message);
    this.name = 'VideoRequestRejected';
    this.status = status;
  }
}

export interface VideoOptions {
  provider: Provider;
  style: VideoStyle;
  userPrompt: string;
  model: LtxModel;
  tier: ResolutionTier;
  fps: number;
  continuity: Continuity;
}

/** Parse what a request asked for, filling documented defaults. Throws on nonsense. */
export function readOptions(raw: Record<string, unknown>): VideoOptions {
  const settings = ltxSettings();
  const provider: Provider =
    raw['provider'] === 'procedural' || raw['provider'] === 'claude' ? raw['provider'] : 'ltx';
  const style = (VIDEO_STYLES as readonly string[]).includes(String(raw['style']))
    ? (raw['style'] as VideoStyle)
    : 'cinematic';
  const model = (LTX_MODELS as readonly string[]).includes(String(raw['model']))
    ? (raw['model'] as LtxModel)
    : settings.model;
  const requestedTier = String(raw['resolution'] ?? '');
  const tier =
    requestedTier in LTX_RESOLUTIONS
      ? (requestedTier as ResolutionTier)
      : (tierOf(settings.resolution) ?? '720p');
  const fps = (LTX_FPS as readonly number[]).includes(Number(raw['fps'])) ? Number(raw['fps']) : settings.fps;
  const userPrompt = typeof raw['prompt'] === 'string' ? raw['prompt'].trim().slice(0, 1200) : '';
  const continuity: Continuity = raw['continuity'] === 'independent' ? 'independent' : 'chained';
  return { provider, style, userPrompt, model, tier, fps, continuity };
}

export interface VideoEstimate {
  provider: Provider;
  /** False when the provider cannot run here (no API key); `unavailableReason` says why. */
  available: boolean;
  unavailableReason: string | null;
  /** An LTX model, or the Claude model that draws the scenes. */
  model: string | null;
  resolution: string | null;
  fps: number | null;
  durationSec: number;
  segments: PlannedSegment[];
  planBasis: string;
  billedSeconds: number;
  pricePerSecondUsd: number;
  costUsd: number;
  pricingSource: string | null;
  pricingCheckedOn: string | null;
  appliedStyle: VideoStyle;
  styleNote: string | null;
}

interface Planned {
  estimate: VideoEstimate;
  brief: string;
}

async function songDuration(song: Song): Promise<number> {
  if (song.audioFile) {
    const info = await probe(resolveAudioLocation(song.audioFile)).catch(() => null);
    const seconds = info?.audio?.durationSec || info?.durationSec || 0;
    if (seconds > 0) return seconds;
  }
  return song.durationSec;
}

function gridOf(song: Song): { tempoBpm: number | null; pulsesPerBar: number | null } {
  if (song.tempoBpm && song.pulsesPerBar) {
    const meter = meterFromPulses(song.pulsesPerBar);
    return { tempoBpm: song.tempoBpm, pulsesPerBar: meter ? feltPulsesPerBar(meter) : song.pulsesPerBar };
  }
  const family = song.styleSlug ? resolveFamily(song.styleSlug) : null;
  if (!family) return { tempoBpm: null, pulsesPerBar: null };
  const [low, high] = family.typicalTempoRange;
  return { tempoBpm: (low + high) / 2, pulsesPerBar: feltPulsesPerBar(family.typicalMeter) };
}

export async function planVideo(song: Song, options: VideoOptions): Promise<Planned> {
  const settings = ltxSettings();
  const durationSec = await songDuration(song);
  const grid = gridOf(song);
  const brief = buildBrief(
    {
      title: song.title,
      styleSlug: song.styleSlug,
      styleConfident: song.styleConfident,
      mood: song.prompt,
      lyrics: song.lyrics,
      language: song.language,
      tempoBpm: grid.tempoBpm,
    },
    { style: options.style, userPrompt: options.userPrompt },
  );

  if (options.provider === 'claude') {
    const ready = claudeConfigured();
    const scenes = sceneCount(durationSec);
    return {
      brief: brief.prompt,
      estimate: {
        provider: 'claude',
        available: ready,
        unavailableReason: ready ? null : `${NOT_CONFIGURED} The procedural video works without it.`,
        model: CLAUDE_MODEL,
        resolution: '1280x720',
        fps: 30,
        durationSec,
        segments: [{ index: 0, startSec: 0, endSec: durationSec }],
        planBasis: `${scenes} scenes drawn by Claude, cut on downbeats`,
        billedSeconds: 0,
        pricePerSecondUsd: 0,
        // The most it can cost (every output token used); billed per token, usually far less.
        costUsd: SCENES_MAX_COST_USD,
        pricingSource: PRICING_URL,
        pricingCheckedOn: PRICING_CHECKED_ON,
        appliedStyle: brief.appliedStyle,
        styleNote: brief.fallbackReason,
      },
    };
  }

  if (options.provider === 'procedural') {
    return {
      brief: brief.prompt,
      estimate: {
        provider: 'procedural',
        available: true,
        unavailableReason: null,
        model: null,
        resolution: null,
        fps: null,
        durationSec,
        segments: [{ index: 0, startSec: 0, endSec: durationSec }],
        planBasis: 'procedural',
        billedSeconds: 0,
        pricePerSecondUsd: 0,
        costUsd: 0,
        pricingSource: null,
        pricingCheckedOn: null,
        appliedStyle: brief.appliedStyle,
        styleNote:
          'Procedural video: ffmpeg cuts generated backdrops to the beat on this machine. No AI model is used, and nothing is paid.',
      },
    };
  }

  let plan;
  try {
    plan = planSegments({
      durationSec,
      maxSegmentSec: maxSegmentSec(options.model, options.tier),
      tempoBpm: grid.tempoBpm,
      pulsesPerBar: grid.pulsesPerBar,
      downbeatOffsetSec: (song.downbeatOffsetMs ?? 0) / 1000,
    });
  } catch (cause) {
    if (cause instanceof SegmentPlanError) throw new VideoRequestRejected(cause.message);
    throw cause;
  }
  const cost = estimateCost(
    plan.segments.map((s) => s.endSec - s.startSec),
    options.model,
    options.tier,
  );
  return {
    brief: brief.prompt,
    estimate: {
      provider: 'ltx',
      available: settings.apiKey !== null,
      unavailableReason:
        settings.apiKey === null
          ? 'AI video is not configured on this server: LTX_API_KEY is not set. The procedural video works without it.'
          : null,
      model: options.model,
      resolution: LTX_RESOLUTIONS[options.tier],
      fps: options.fps,
      durationSec,
      segments: plan.segments,
      planBasis: plan.basis === 'bars' ? 'cuts on bar and phrase lines' : 'even splits (no tempo known)',
      billedSeconds: cost.billedSeconds,
      pricePerSecondUsd: cost.pricePerSecondUsd,
      costUsd: cost.costUsd,
      pricingSource: cost.source,
      pricingCheckedOn: cost.checkedOn,
      appliedStyle: brief.appliedStyle,
      styleNote: brief.fallbackReason,
    },
  };
}

export async function estimateVideo(song: Song, options: VideoOptions): Promise<VideoEstimate> {
  return (await planVideo(song, options)).estimate;
}

/**
 * Create the job, once. `confirmedCostUsd` is the figure the user agreed to;
 * a plan that would now cost more is refused (409) so the user sees the new
 * figure before anything is spent. The same idempotency key answers with the
 * job it already created.
 */
export async function createVideoJob(
  song: Song,
  creatorId: string,
  options: VideoOptions,
  idempotencyKey: string,
  confirmedCostUsd: number | null,
): Promise<{ job: VideoJob; created: boolean }> {
  const existing = findByIdempotencyKey(creatorId, idempotencyKey);
  if (existing) return { job: existing, created: false };

  const { estimate, brief } = await planVideo(song, options);
  if (!estimate.available) throw new VideoRequestRejected(estimate.unavailableReason ?? 'Unavailable.', 503);
  if (estimate.costUsd > 0 && (confirmedCostUsd === null || confirmedCostUsd + 0.005 < estimate.costUsd)) {
    throw new VideoRequestRejected(
      `This video is estimated at $${estimate.costUsd.toFixed(2)}; confirm that amount to start it.`,
      409,
    );
  }

  const now = new Date().toISOString();
  const id = randomUUID();
  const job: VideoJob = {
    id,
    songId: song.id,
    creatorId,
    provider: estimate.provider,
    model: estimate.model,
    resolution: estimate.resolution,
    fps: estimate.fps,
    style: options.style,
    appliedStyle: estimate.appliedStyle,
    styleNote: estimate.styleNote,
    userPrompt: options.userPrompt,
    brief,
    continuity: options.continuity,
    planBasis: estimate.planBasis,
    status: 'queued',
    progress: 0,
    segmentCount: estimate.segments.length,
    completedSegments: 0,
    pricePerSecondUsd: estimate.provider === 'ltx' ? estimate.pricePerSecondUsd : null,
    estimatedCostUsd: estimate.costUsd,
    billedSeconds: 0,
    actualCostUsd: null,
    errorCode: null,
    errorMessage: null,
    videoFile: null,
    videoDurationSec: null,
    idempotencyKey,
    cancelRequested: false,
    createdAt: now,
    updatedAt: now,
    completedAt: null,
  };
  const segments: VideoSegment[] = estimate.segments.map((segment) => ({
    jobId: id,
    index: segment.index,
    startSec: segment.startSec,
    endSec: segment.endSec,
    prompt: segmentPrompt(brief, segment.index, estimate.segments.length, null),
    cameraMotion: cameraMotionFor(estimate.appliedStyle, segment.index),
    status: 'pending',
    remoteId: null,
    submittedAt: null,
    attempts: 0,
    nextAttemptAt: null,
    videoFile: null,
    billedSeconds: 0,
    errorCode: null,
    errorMessage: null,
    updatedAt: now,
  }));
  insertJob(job, segments);
  return { job, created: true };
}
