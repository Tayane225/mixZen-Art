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
  /** The maker's own description. Absent when they wrote none. */
  description?: string;
  /** A music video attached at publish time: a path this app serves. */
  videoUrl?: string;
  /**
   * How that video was made. Always present with videoUrl: a listing never
   * shows a video without saying whether a model generated it or ffmpeg cut it.
   */
  videoProvenance?: VideoProvenance;
  /** The studio song this listing was published from. One listing per song. */
  songId?: string;
}

/**
 * How a music video was made. `ai` is a generative video model (the provider
 * and model are named); `procedural` is the local ffmpeg renderer cutting
 * stills to the beat. The two are never presented as each other.
 */
export interface VideoProvenance {
  kind: 'ai' | 'procedural';
  provider: string;
  model?: string;
  createdAt: string;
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

/**
 * ISO 4217 codes the market accepts. One per region the taxonomy covers and
 * per vocal language with a distinct currency — West/Central Africa (XAF for
 * Cameroon, XOF for Senegal and Côte d'Ivoire, NGN, GHS), Southern Africa
 * (ZAR), the Caribbean and Latin America (JMD, USD, BRL), North Africa (MAD,
 * EUR), South Asia (INR) and East Asia (JPY, KRW, CNY) — plus the GBP/EUR/USD
 * the demo runs on. A bhangra track priced in INR or a samba one in BRL is
 * ordinary here, so refusing those codes would be the market not working in
 * the languages the studio sings in.
 */
export const CURRENCIES = [
  'GBP', 'EUR', 'USD', 'XAF', 'XOF', 'NGN', 'GHS', 'ZAR',
  'MAD', 'BRL', 'JMD', 'INR', 'JPY', 'KRW', 'CNY',
] as const;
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
