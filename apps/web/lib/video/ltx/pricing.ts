import { LTX_DOCS, type LtxModel, type ResolutionTier } from './config.ts';

/**
 * Audio-to-video prices, USD per second of input audio, from the provider's
 * pricing page (LTX_DOCS.pricing, read on LTX_DOCS.checkedOn). The estimate the
 * user confirms is computed from this table, and the job records which table
 * it used, so a later price change can never be confused with this one.
 */
export const PRICE_PER_SECOND_USD: Readonly<Record<LtxModel, Record<ResolutionTier, number>>> = {
  'ltx-2-5-fast': { '720p': 0.09, '1080p': 0.13, '1440p': 0.19, '4k': 0.3 },
  'ltx-2-5-pro': { '720p': 0.12, '1080p': 0.17, '1440p': 0.25, '4k': 0.39 },
};

export interface CostEstimate {
  pricePerSecondUsd: number;
  /**
   * Seconds billed. Each segment is rounded UP to a whole second: the docs bill
   * "per second of input audio" without saying how fractions are counted, so
   * the estimate assumes the more expensive reading rather than the cheaper.
   */
  billedSeconds: number;
  costUsd: number;
  source: string;
  checkedOn: string;
}

export function estimateCost(
  segmentSeconds: readonly number[],
  model: LtxModel,
  tier: ResolutionTier,
): CostEstimate {
  const price = PRICE_PER_SECOND_USD[model][tier];
  const billedSeconds = segmentSeconds.reduce((sum, s) => sum + Math.ceil(s - 1e-9), 0);
  return {
    pricePerSecondUsd: price,
    billedSeconds,
    // Rounded up to the cent, for the same reason.
    costUsd: Math.ceil(billedSeconds * price * 100 - 1e-9) / 100,
    source: LTX_DOCS.pricing,
    checkedOn: LTX_DOCS.checkedOn,
  };
}
