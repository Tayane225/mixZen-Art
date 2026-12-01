/**
 * Turn a measured rhythm plus the user's intent into a caption for the
 * generator.
 *
 * This is the bridge between the two halves of the product: the analyser
 * measures a groove, and this sentence is how that measurement reaches a model
 * that only reads text. Everything the caption omits is information the
 * generator never gets.
 */

import { languageName } from '#languages.ts';

export const MAX_CAPTION_CHARS = 512;

/**
 * Below this, a naming is a guess the classifier declined to stand behind.
 * Asserting it would steer generation toward a rhythm we do not believe in.
 */
export const MIN_LABEL_CONFIDENCE = 0.35;

export interface CaptionSource {
  tempoBpm: number;
  meter: string;
  label: string | null;
  labelConfidence: number;
}

export interface CaptionIntent {
  prompt?: string | null;
  title?: string | null;
  /**
   * The vocal language, as a code. Pass it only when the song actually has
   * lyrics — naming a language for an instrumental invites the model to invent
   * a vocal line nobody asked for.
   */
  language?: string | null;
}

function present(value: string | null | undefined): value is string {
  return typeof value === 'string' && value.trim().length > 0;
}

export function captionFrom(source: CaptionSource, intent: CaptionIntent = {}): string {
  const parts: string[] = [];

  // The selected style leads when it is known. A text-conditioned model weights
  // the opening tags heavily, and a free-text prompt can otherwise override the
  // rhythm the user just chose -- the failure that made reggae requests come
  // back as whatever genre the prompt happened to mention.
  if (present(source.label) && source.labelConfidence >= MIN_LABEL_CONFIDENCE) {
    parts.push(source.label);
  }

  // The user's words colour the style; they do not replace it.
  if (present(intent.prompt)) {
    parts.push(intent.prompt.trim());
  } else if (present(intent.title)) {
    parts.push(intent.title.trim());
  }

  if (source.tempoBpm > 0) {
    parts.push(`${Math.round(source.tempoBpm)} bpm`);
  }

  // 4/4 is the overwhelming default; saying so spends tokens without adding
  // information. Anything else is worth stating.
  if (source.meter && source.meter !== '4/4') {
    parts.push(source.meter);
  }

  // The model reads tags, not ISO codes: 'Swahili vocals', never 'sw'.
  if (present(intent.language)) {
    parts.push(`${languageName(intent.language)} vocals`);
  }

  return parts.join(', ').slice(0, MAX_CAPTION_CHARS).replace(/[\s,]+$/, '');
}
