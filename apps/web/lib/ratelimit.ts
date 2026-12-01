/**
 * A small sliding-window rate limiter, in memory.
 *
 * Enough for one demonstration server: it stops a stuck client or a double
 * click from queueing ten paid video jobs or ten generations. A multi-instance
 * deployment would need a shared store, and the README says so.
 */

const windows = new Map<string, number[]>();

export interface RateDecision {
  allowed: boolean;
  /** Seconds until the oldest counted request leaves the window. */
  retryAfterSec: number;
}

export function rateLimit(
  key: string,
  limit: number,
  windowMs: number,
  now: number = Date.now(),
): RateDecision {
  const recent = (windows.get(key) ?? []).filter((at) => now - at < windowMs);
  if (recent.length >= limit) {
    windows.set(key, recent);
    const oldest = recent[0] ?? now;
    return { allowed: false, retryAfterSec: Math.max(1, Math.ceil((oldest + windowMs - now) / 1000)) };
  }
  recent.push(now);
  windows.set(key, recent);
  return { allowed: true, retryAfterSec: 0 };
}

export function resetRateLimits(): void {
  windows.clear();
}
