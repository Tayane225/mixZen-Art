/**
 * The sentence a person reads when /api/songs refuses.
 *
 * The route answers 503 with `{ error, attempted, reasons }`, one reason per
 * layer it tried ("zerogpu: …", "cache: …"). "No generator answered" on its
 * own cannot tell a spent quota from a dead network from a style that has no
 * pre-made track, and each of those has a different fix, so the reasons are
 * shown — named for what they are to the person, not for the code.
 */

const LAYER_NAMES: Readonly<Record<string, string>> = {
  claude: 'Claude (Anthropic API)',
  zerogpu: 'Live generator',
  mirror: 'Live generator (backup Space)',
  cache: 'Library',
};

function sentence(text: string): string {
  const trimmed = text.trim();
  if (trimmed === '') return trimmed;
  const capitalised = trimmed.charAt(0).toUpperCase() + trimmed.slice(1);
  return /[.!?]$/.test(capitalised) ? capitalised : `${capitalised}.`;
}

/** "zerogpu: space refused the job: 503" → "Live generator: Space refused the job: 503." */
export function describeReason(reason: string): string {
  const at = reason.indexOf(':');
  const layer = at > 0 ? reason.slice(0, at).trim() : '';
  const detail = at > 0 ? reason.slice(at + 1) : reason;
  const name = LAYER_NAMES[layer] ?? (layer === '' ? 'Generator' : layer);
  return `${name}: ${sentence(detail)}`;
}

/** The whole refusal: the route's own sentence, then why each layer said no. */
export function refusalMessage(body: unknown, fallback: string): string {
  const record =
    typeof body === 'object' && body !== null ? (body as Record<string, unknown>) : {};
  const error =
    typeof record['error'] === 'string' && record['error'].trim() !== ''
      ? record['error']
      : fallback || 'Generation failed';
  const reasons = Array.isArray(record['reasons'])
    ? record['reasons'].filter((r): r is string => typeof r === 'string' && r.trim() !== '')
    : [];
  return [sentence(error), ...reasons.map(describeReason)].join(' ');
}

/** Ends any message with the reassurance, without doubling its full stop. */
export function withNothingSaved(message: string): string {
  return `${sentence(message)} Nothing was charged and nothing was saved.`;
}
