import { ComposeRequest } from '#schemas.ts';
import { ValidationError } from '#errors.ts';

const present = (v: string | null | undefined): boolean =>
  typeof v === 'string' && v.trim().length > 0;

export function validateComposeRequest(
  raw: unknown,
  selectable: readonly string[],
): ComposeRequest {
  let parsed: ComposeRequest;
  try {
    parsed = ComposeRequest.parse(raw);
  } catch (cause) {
    throw new ValidationError(
      `malformed compose request: ${cause instanceof Error ? cause.message : String(cause)}`,
    );
  }

  if (!selectable.includes(parsed.language)) {
    throw new ValidationError(
      `unsupported language "${parsed.language}" — the model would silently coerce this to English`,
    );
  }

  const hasInput =
    present(parsed.prompt) ||
    present(parsed.lyrics) ||
    present(parsed.title) ||
    parsed.rhythmId !== null;

  if (!hasInput) {
    throw new ValidationError(
      'at least one of prompt, lyrics, title or rhythmId must be supplied',
    );
  }
  return parsed;
}
