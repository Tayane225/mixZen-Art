import type { Provenance } from '../generation/types.ts';

/**
 * The marketplace: what has been made, and what it would cost.
 *
 * Nothing is actually for sale. There is no checkout, no payment processor and
 * no account to buy under — a price here is a number the maker set, and the UI
 * says so rather than implying a transaction that cannot happen. Building the
 * shopfront without the till is the honest half to build first.
 *
 * A listing OWNS its audio. Generated tracks come back as URLs under the
 * generator's /tmp, on a hosted Space that sleeps and restarts; a listing
 * pointing at one would work all through rehearsal and 404 on stage. Publishing
 * copies the bytes into this app.
 */

export interface Listing {
  id: string;
  title: string;
  /** Free text. There are no accounts, so this is a name, not an identity. */
  seller: string;
  /**
   * Integer minor units — pence, cents. Null means the maker has not priced it.
   * Never a float: 0.1 + 0.2 is not 0.3, and money is the last place to
   * discover that.
   */
  priceMinor: number | null;
  /** ISO 4217, e.g. GBP. Meaningless without priceMinor, kept beside it. */
  currency: string;
  /** A path this app serves, never a remote URL. See the note above. */
  audioUrl: string;
  durationSec: number;
  /** The taxonomy family, when one was named. Null for an unnamed groove. */
  rhythmSlug: string | null;
  /** What the model was told. Kept so a listing's claim can be checked. */
  caption: string;
  /**
   * How the track was made, carried over from generation unchanged. A
   * marketplace that hides whether a track was generated on the spot or served
   * from a pre-made library would be making a claim the studio refuses to make.
   */
  provenance: Provenance;
  publishedAt: string;
}

/** What the studio sends to publish a finished track. */
export interface PublishRequest {
  title: string;
  seller: string;
  priceMinor: number | null;
  currency: string;
  /** Where to fetch the audio from, once, at publish time. */
  sourceUrl: string;
  durationSec: number;
  rhythmSlug: string | null;
  caption: string;
  provenance: Provenance;
}

export const CURRENCIES = ['GBP', 'EUR', 'USD', 'XAF', 'NGN', 'ZAR'] as const;
export const DEFAULT_CURRENCY = 'GBP';

/** Above this a listing is almost certainly a typo, not a price. */
export const MAX_PRICE_MINOR = 1_000_000;

export const MAX_TITLE_CHARS = 120;
export const MAX_SELLER_CHARS = 60;

export class PublishRejected extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'PublishRejected';
  }
}
