/**
 * Transcribed verbatim from ACE-Step 1.5 `acestep/constants.py` VALID_LANGUAGES
 * at the pinned commit. 51 entries: 50 languages plus the `unknown` sentinel.
 * Named ACE_STEP_VOCAL_LANGUAGES rather than VALID_LANGUAGES so that a contract
 * test diffing against upstream compares like with like.
 */
export const ACE_STEP_VOCAL_LANGUAGES = [
  'ar', 'az', 'bg', 'bn', 'ca', 'cs', 'da', 'de', 'el', 'en',
  'es', 'fa', 'fi', 'fr', 'he', 'hi', 'hr', 'ht', 'hu', 'id',
  'is', 'it', 'ja', 'ko', 'la', 'lt', 'ms', 'ne', 'nl', 'no',
  'pa', 'pl', 'pt', 'ro', 'ru', 'sa', 'sk', 'sr', 'sv', 'sw',
  'ta', 'te', 'th', 'tl', 'tr', 'uk', 'ur', 'vi', 'yue', 'zh',
  'unknown',
] as const;

/**
 * What a user may choose. `unknown` is a model-internal sentinel and must never
 * be offered in a UI: selecting it asks the model to guess the vocal language.
 */
export const SELECTABLE_LANGUAGES = ACE_STEP_VOCAL_LANGUAGES.filter(
  (code): code is Exclude<(typeof ACE_STEP_VOCAL_LANGUAGES)[number], 'unknown'> =>
    code !== 'unknown',
);

/**
 * The English name of a vocal language, for UI menus and for the caption we
 * hand the generator — which reads "Swahili", not "sw".
 *
 * Derived from ICU rather than a hand-kept table of fifty entries: a table
 * would drift from the code list above every time upstream adds a language.
 * A Node build stripped of ICU data returns the code itself, which is a
 * degraded label but never a wrong one.
 */
const displayNames = (() => {
  try {
    return new Intl.DisplayNames(['en'], { type: 'language' });
  } catch {
    return null;
  }
})();

export function languageName(code: string): string {
  if (code === 'unknown') return 'Unknown';
  try {
    return displayNames?.of(code) ?? code;
  } catch {
    return code;
  }
}
