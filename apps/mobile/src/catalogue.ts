import { SELECTABLE_LANGUAGES, languageName } from '@repo/core/languages.ts';
import type { TaxonomyEntry } from '@repo/core/schemas.ts';
import { SEED_TAXONOMY } from '@repo/core/taxonomy.ts';

/**
 * The rhythm families and vocal languages, taken from @repo/core.
 *
 * Metro resolves the workspace package directly — see metro.config.js — so
 * these are the same twenty families and fifty languages the studio and the
 * /api/songs route validate against, not a copy that can fall behind them. The
 * type import costs nothing at runtime: @repo/core/schemas.ts pulls in zod, and
 * `import type` is erased before the bundler ever sees it.
 */

export type { TaxonomyEntry };

export const RHYTHM_OPTIONS: readonly TaxonomyEntry[] = SEED_TAXONOMY;

/**
 * Amapiano, because the pre-generated library is stocked with it.
 *
 * The cache only ever holds the handful of families someone pre-warmed, and it
 * is the whole reason the demo survives a venue with no usable network or a
 * spent ZeroGPU quota. When live generation fails, a request for a family that
 * was never pre-warmed gets nothing at all, while this one still plays and says
 * it came from the library. A default that degrades into a working
 * demonstration beats one that degrades into an error.
 *
 * Which families are stocked is decided by `pnpm prewarm`, not here, so this is
 * a good first choice rather than a guarantee. Check
 * apps/web/public/cache/manifest.json for what is actually on disk.
 */
export const DEFAULT_RHYTHM_SLUG =
  SEED_TAXONOMY.find((entry) => entry.slug === 'amapiano')?.slug ??
  SEED_TAXONOMY[0]?.slug ??
  '';

export interface LanguageOption {
  code: string;
  name: string;
}

/** Sorted by the name people read, not by the code they never see. */
export const LANGUAGE_OPTIONS: readonly LanguageOption[] = SELECTABLE_LANGUAGES.map((code) => ({
  code,
  name: languageName(code),
})).sort((a, b) => a.name.localeCompare(b.name));

/**
 * Whether the list above holds names or bare codes.
 *
 * languageName() reads Intl.DisplayNames and returns the code itself where the
 * JS engine has no ICU data to answer from — degraded but never wrong. A
 * browser always has it; Hermes on a phone may not, and this app has not been
 * run on one. When it comes back "fr" rather than "French" the picker is still
 * usable and still correct, so the answer is to say so rather than to guess at
 * a table of fifty names that would drift from upstream anyway.
 */
export const LANGUAGE_NAMES_RESOLVED: boolean = languageName('fr') !== 'fr';

export const DEFAULT_LANGUAGE = 'en';

export function rhythmName(slug: string): string {
  return SEED_TAXONOMY.find((entry) => entry.slug === slug)?.displayName ?? slug;
}
