import { z } from 'zod';
import {
  CLAP_EMBEDDING_DIM,
  GROOVE_FINGERPRINT_LENGTH,
  MAX_DURATION_SEC,
  MIN_DURATION_SEC,
} from '#constants.ts';

export const Meter = z.enum(['2/4', '3/4', '4/4', '5/4', '6/8', '7/8', '9/8', '12/8', '16-beat']);
export type Meter = z.infer<typeof Meter>;

export const LabelSource = z.enum(['classifier', 'zero_shot', 'user']);
export type LabelSource = z.infer<typeof LabelSource>;

/** named: the analyser stands behind the label. uncertain: ranked candidates
 *  it will not assert. unknown: nothing meaningful to suggest. */
export const LabelState = z.enum(['named', 'uncertain', 'unknown']);
export type LabelState = z.infer<typeof LabelState>;

/** Whether scores are calibrated probabilities. The UI must not present an
 *  uncalibrated score as a probability. */
export const ConfidenceKind = z.enum(['calibrated', 'uncalibrated']);
export type ConfidenceKind = z.infer<typeof ConfidenceKind>;

/** How the meter was arrived at: a plain count of beats per bar, or a
 *  refinement from uneven beat lengths (additive) or triplet subdivision. */
export const MeterBasis = z.enum(['pulse-count', 'additive', 'compound', 'default']);
export type MeterBasis = z.infer<typeof MeterBasis>;

export const LabelCandidate = z.object({
  slug: z.string(),
  score: z.number().min(0).max(1),
});
export type LabelCandidate = z.infer<typeof LabelCandidate>;

/** Mirror of NamingDetail in services/rhythm/rhythm/models.py. */
export const NamingDetail = z.object({
  state: LabelState,
  candidates: z.array(LabelCandidate).max(5),
  confidenceKind: ConfidenceKind,
  model: z.string(),
  reason: z.string(),
  explanation: z.string(),
  meterBasis: MeterBasis,
});
export type NamingDetail = z.infer<typeof NamingDetail>;

export const TaxonomyEntry = z.object({
  slug: z.string().regex(/^[a-z0-9-]+$/),
  displayName: z.string().min(1),
  region: z.string().min(1),
  /** Doubles as the zero-shot CLAP text prompt, so it describes the SOUND. */
  description: z.string().min(20),
  typicalMeter: Meter,
  typicalTempoRange: z.tuple([z.number().positive(), z.number().positive()]),
});
export type TaxonomyEntry = z.infer<typeof TaxonomyEntry>;

export const RhythmProfile = z.object({
  analyzerVersion: z.string().regex(/^rhythm@\d+\.\d+\.\d+$/),
  tempoBpm: z.number().positive(),
  tempoConfidence: z.number().min(0).max(1),
  meter: Meter,
  downbeatOffsetMs: z.number(),
  swingRatio: z.number().min(0).max(1),
  syncopationIndex: z.number().min(0).max(1),
  grooveFingerprint: z.array(z.number()).length(GROOVE_FINGERPRINT_LENGTH),
  embedding: z.array(z.number()).length(CLAP_EMBEDDING_DIM),
  /** Null when no naming cleared its confidence threshold. labelConfidence is
   *  still populated in that case — it records the rejected best guess, which
   *  the eval harness and the correction flywheel both consume. Do NOT add a
   *  refinement forcing confidence to zero when label is null. */
  label: z.string().nullable(),
  labelConfidence: z.number().min(0).max(1),
  labelSource: LabelSource,
  /** How the name was decided, or why there is none. Present on every profile
   *  from rhythm@1.2.0; nullish so older stored profiles still parse. */
  naming: NamingDetail.nullish(),
});
export type RhythmProfile = z.infer<typeof RhythmProfile>;

export const ScorecardSchema = z.object({
  /** Which analyzer produced the two measurements this compares. Stamped by
   *  the caller when persisting; evaluateScorecard computes only the
   *  comparison fields below. */
  analyzerVersion: z.string().regex(/^rhythm@\d+\.\d+\.\d+$/),
  tempoDeltaBpm: z.number(),
  downbeatPhaseMs: z.number().min(0),
  meterMatch: z.boolean(),
  grooveCosine: z.number().min(-1).max(1),
  passed: z.boolean(),
});
/** The PERSISTED shape. Named distinctly from `Scorecard` in `#scorecard.ts`,
 *  which is the computed comparison without the version stamp — the barrel in
 *  Task A8 re-exports both, so one name for two shapes would be an ambiguous
 *  re-export as well as a lie about which layer you are holding. */
export type PersistedScorecard = z.infer<typeof ScorecardSchema>;

export const JobType = z.enum(['analyze', 'compose']);
export type JobType = z.infer<typeof JobType>;

export const JobStatus = z.enum(['queued', 'running', 'succeeded', 'failed']);
export type JobStatus = z.infer<typeof JobStatus>;

export const JobErrorCode = z.enum([
  'unsupported_codec',
  'too_long',
  'silent_audio',
  'no_beat_detected',
  'moderation_rejected',
  'quota_exceeded',
  'infra_failure',
  'verification_failed',
]);
export type JobErrorCode = z.infer<typeof JobErrorCode>;

export const ComposeRequest = z.object({
  rhythmId: z.uuid().nullable().default(null),
  prompt: z.string().max(2000).nullable().default(null),
  lyrics: z.string().max(20_000).nullable().default(null),
  title: z.string().max(200).nullable().default(null),
  /** Canonical field name. NOT `vocalLanguage` — see the naming table. */
  language: z.string(),
  instrumental: z.boolean().default(false),
  durationSec: z.number().min(MIN_DURATION_SEC).max(MAX_DURATION_SEC),
});
export type ComposeRequest = z.infer<typeof ComposeRequest>;
