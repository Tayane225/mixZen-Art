import { ComposeRequest } from '#schemas.ts';
import { ValidationError } from '#errors.ts';

const present = (v: string | null | undefined): boolean =>
  typeof v === 'string' && v.trim().length > 0;

export function validateComposeRequest(
  raw: unknown,
  selectable: readonly string[],
): ComposeRequest {
  const parsed = ComposeRequest.parse(raw);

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
