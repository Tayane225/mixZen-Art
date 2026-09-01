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
}

const DEFAULT_BUDGET_MS = 45_000;

export async function generateLayered(
  request: GenerationRequest,
  backends: readonly MusicBackend[],
  options: LayeredOptions = {},
): Promise<GeneratedTrack> {
  if (backends.length === 0) {
    throw new GenerationUnavailable('no backends configured', []);
  }

  const budgetMs = options.budgetMs ?? DEFAULT_BUDGET_MS;
  const attempted: string[] = [];

  for (const backend of backends) {
    attempted.push(backend.name);

    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), budgetMs);

    try {
      return await backend.generate(request, controller.signal);
    } catch {
      // Deliberately swallowed: any failure — thrown, aborted, or malformed —
      // means "this layer did not answer", and the next layer is the response.
      // The caller learns what was tried from GenerationUnavailable.
      continue;
    } finally {
      clearTimeout(timer);
    }
  }

  throw new GenerationUnavailable(
    `no backend produced a track (tried ${attempted.join(', ')})`,
    attempted,
  );
}
