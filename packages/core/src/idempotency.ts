import { createHash } from 'node:crypto';

export interface IdempotencyInput {
  type: 'analyze' | 'compose';
  ownerId: string;
  contentHash: string;
  params: Record<string, unknown>;
}

/** Recursively sorts object keys so logically equal params hash identically. */
function canonicalise(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(canonicalise);
  if (value && typeof value === 'object') {
    return Object.fromEntries(
      Object.entries(value as Record<string, unknown>)
        .sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0))
        .map(([k, v]) => [k, canonicalise(v)]),
    );
  }
  return value;
}

export function buildIdempotencyKey(input: IdempotencyInput): string {
  const payload = JSON.stringify({
    type: input.type,
    ownerId: input.ownerId,
    contentHash: input.contentHash,
    params: canonicalise(input.params),
  });
  return createHash('sha256').update(payload).digest('hex');
}
