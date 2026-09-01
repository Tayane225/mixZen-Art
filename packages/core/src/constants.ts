export const GROOVE_TICKS_PER_BEAT = 48;

/**
 * Bins in a groove fingerprint. These divide ONE BAR, not four beats — bar
 * normalisation is what lets 7/8 and 16-beat cycles be represented at all.
 * The 4 x 48 arithmetic holds only in 4/4; reading it as "four beats" would
 * mislead anyone wiring up the scorecard for any other meter.
 */
export const GROOVE_FINGERPRINT_LENGTH = 192;
export const CLAP_EMBEDDING_DIM = 512;

export const VERIFICATION_THRESHOLDS = {
  tempoDeltaBpm: 2,
  downbeatPhaseMs: 30,
  grooveCosine: 0.8,
} as const;

export const BLEND_INITIAL = 0.5;
export const BLEND_STEP = 0.15;
export const BLEND_MAX = 0.85;
export const MAX_GENERATION_ATTEMPTS = 3;

export const MIN_DURATION_SEC = 30;
export const MAX_DURATION_SEC = 240;

/** Modal keeps a spawned call's result for 7 days, then raises OutputExpiredError. */
export const MODAL_RESULT_TTL_SEC = 604_800;
