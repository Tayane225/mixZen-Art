import type { GeneratedTrack, GenerationRequest, MusicBackend } from './types.ts';
import { GenerationUnavailable } from './types.ts';

/**
 * Try each backend in order, within a time budget, and return the first that
 * answers.
 *
 * The budget is the important part. A free-tier GPU that is queueing behind
 * other users will eventually respond — but "eventually" during a live
 * presentation is indistinguishable from broken. Better to spend twenty seconds
 * trying and then play a track we already have, labelled as such, than to leave
 * a progress spinner on a projector.
 *
 * Each backend gets its OWN AbortController, so abandoning a slow one never
 * cancels its successor.
 */

export interface LayeredOptions {
  /** Per-backend time budget. Generous enough for a warm GPU, short enough
   *  that a cold or queued one does not own the room. */
  budgetMs?: number;
  /**
   * A ceiling for every backend together, for callers that are themselves
   * killed at a fixed limit — a route with a 300-second maximum cannot let two
   * 150-second attempts run and then be cut off mid-answer. Each backend still
   * gets `budgetMs`, or what is left of this, whichever is smaller.
   */
  deadlineMs?: number;
}

const DEFAULT_BUDGET_MS = 45_000;

/**
 * Long tracks spend proportionally more time in the denoiser. Keeping the
 * one-minute budget for a four-minute request would abort a healthy generation
 * and fall back to a 60-second cached track, which is the exact mismatch this
 * app must not present as a success.
 */
export function generationBudgetMs(durationSec: number): number {
  if (durationSec <= 60) return 45_000;
  if (durationSec <= 120) return 90_000;
  return 150_000;
}

export async function generateLayered(
  request: GenerationRequest,
  backends: readonly MusicBackend[],
  options: LayeredOptions = {},
): Promise<GeneratedTrack> {
  return (await generateLayeredWithReasons(request, backends, options)).track;
}

/**
 * The same, also returning why each layer before the one that answered
 * refused — so a library track can say whether the live generator was asked
 * and what it said, instead of a guess.
 */
export async function generateLayeredWithReasons(
  request: GenerationRequest,
  backends: readonly MusicBackend[],
  options: LayeredOptions = {},
): Promise<{ track: GeneratedTrack; skipped: string[] }> {
  if (backends.length === 0) {
    throw new GenerationUnavailable('no backends configured', []);
  }

  const budgetMs = options.budgetMs ?? DEFAULT_BUDGET_MS;
  const deadlineMs = options.deadlineMs;
  const startedAt = Date.now();
  const attempted: string[] = [];
  const reasons: string[] = [];

  for (const backend of backends) {
    attempted.push(backend.name);

    const left = deadlineMs === undefined ? Infinity : deadlineMs - (Date.now() - startedAt);
    if (left <= 0) {
      reasons.push(`${backend.name}: no time left in the request`);
      continue;
    }
    const budget = Math.min(budgetMs, left);

    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), budget);

    try {
      return { track: await backend.generate(request, controller.signal), skipped: reasons };
    } catch (cause) {
      // Any failure — thrown, aborted, or malformed — means "this layer did
      // not answer", and the next layer is the response. The reason is kept,
      // not shown on success, and reported if every layer refuses: "nothing
      // answered" alone cannot tell a spent quota from an uncached style.
      reasons.push(`${backend.name}: ${refusalReason(cause, controller.signal, budget)}`);
      continue;
    } finally {
      clearTimeout(timer);
    }
  }

  throw new GenerationUnavailable(
    `no backend produced a track (tried ${attempted.join(', ')})`,
    attempted,
    reasons,
  );
}

function refusalReason(cause: unknown, signal: AbortSignal, budgetMs: number): string {
  if (signal.aborted) {
    return `no answer within ${budgetMs >= 1000 ? `${Math.round(budgetMs / 1000)} seconds` : `${budgetMs} ms`}`;
  }
  const message = cause instanceof Error ? cause.message : String(cause);
  return message.trim().slice(0, 300) || 'failed without a message';
}
