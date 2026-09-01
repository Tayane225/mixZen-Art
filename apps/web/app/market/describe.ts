import { SEED_TAXONOMY } from '@repo/core/taxonomy.ts';

import type { Provenance } from '../../lib/generation/types.ts';

/**
 * How a listing reads in words.
 *
 * Both market pages say the same things at different sizes, so the sentences
 * live here rather than being written twice and drifting apart. Nothing in this
 * file touches the network or Next, which is what makes it testable.
 */

/**
 * Said once, on both pages, in the words the contract uses. The market is a
 * shopfront with no till on purpose, and the copy that says so is not a
 * disclaimer to be softened later — it is the accurate description.
 */
export const NOT_FOR_SALE =
  'Nothing here is for sale. There is no checkout and no payment processing — a price is a number the maker set.';

/** The same locale as everywhere else, for the reason given in TrackResult. */
const DATE_FORMAT = new Intl.DateTimeFormat('en-GB', { day: 'numeric', month: 'long' });

export function formatDate(iso: string): string {
  const when = new Date(iso);
  return Number.isNaN(when.getTime()) ? 'an unknown date' : DATE_FORMAT.format(when);
}

/**
 * What to call the groove.
 *
 * A slug the taxonomy does not know is still what the maker published, so it is
 * shown as it stands rather than swallowed — the alternative is a listing that
 * claims to be unnamed when it is not.
 */
export function rhythmLine(slug: string | null): string {
  if (slug === null || slug.trim() === '') return 'Unnamed groove';

  const key = slug.trim().toLowerCase();
  return SEED_TAXONOMY.find((entry) => entry.slug === key)?.displayName ?? slug;
}

export function provenanceBadge(provenance: Provenance): string {
  return provenance.layer === 'live' ? 'Generated on the spot' : 'From the library';
}

/**
 * The rest of the provenance, in one sentence.
 *
 * A marketplace has more reason to blur this than the studio does, and less
 * excuse: the studio at least says it in front of the person who pressed the
 * button. Here the listing outlives them, so it carries the same claim.
 */
export function provenanceDetail(provenance: Provenance): string {
  if (provenance.layer === 'live') {
    const by = provenance.model ?? provenance.backend;
    return `Made by ${by} on ${formatDate(provenance.generatedAt)}.`;
  }

  return `Generated on ${formatDate(provenance.generatedAt)} from the same kind of caption, and kept for the days the live generator does not answer.`;
}

/** Minutes and seconds, the way a player shows them. */
export function clock(seconds: number): string {
  const whole = Math.max(0, Math.round(seconds));
  return `${Math.floor(whole / 60)}:${String(whole % 60).padStart(2, '0')}`;
}
