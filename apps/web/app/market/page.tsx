import type { Metadata } from 'next';

import { formatPrice } from '../../components/price.ts';
import {
  NOT_FOR_SALE,
  clock,
  provenanceBadge,
  provenanceDetail,
  rhythmLine,
} from './describe.ts';
import { readMarket } from './listings.ts';

/**
 * Everything that has been published.
 *
 * A server component: the listings are in the HTML that arrives, so nobody
 * watches an empty grid fill itself in, and there is no loading state to get
 * wrong in front of a room. It costs a client fetch's interactivity, which this
 * page has no use for — it is a list that changes when someone publishes, not
 * while you look at it.
 */

export const metadata: Metadata = {
  title: 'Market — mixZen Art',
  description: 'Tracks made in the studio, published with the price their maker set.',
};

export default async function Market() {
  const market = await readMarket();
  const count = market.state === 'read' ? market.listings.length : 0;

  return (
    <main className="market">
      <header className="market-head">
        {/* A count of nothing says nothing the empty state does not say better. */}
        {count > 0 ? (
          <span className="eyebrow data">
            {count} {count === 1 ? 'listing' : 'listings'}
          </span>
        ) : null}
        <h1>Market</h1>
        <p className="market-note">{NOT_FOR_SALE}</p>
      </header>

      {market.state === 'unreadable' ? (
        <div className="market-empty" role="status">
          <h2>The market did not load</h2>
          <p>
            {market.reason} Nothing has been lost — the listings are on disk, and this page shows
            them as soon as the route answers again.
          </p>
        </div>
      ) : count === 0 ? (
        <div className="market-empty">
          <h2>Nothing published yet</h2>
          <p>
            This is where tracks made in the studio end up. Generate one, then use “Put it in the
            market” underneath it: a title, a name to publish under, and a price if you want one.
          </p>
          <p>
            Publishing copies the audio into this app rather than linking to the generator that made
            it, so a listing keeps playing after that generator goes to sleep.
          </p>
          <a className="market-link" href="/">
            Open the studio
          </a>
        </div>
      ) : (
        <ul className="market-grid">
          {market.listings.map((listing) => (
            <li key={listing.id}>
              <article className="listing" data-layer={listing.provenance.layer}>
                <h2 className="listing-title">
                  <a href={`/market/${listing.id}`}>{listing.title}</a>
                </h2>

                <p className="listing-seller">by {listing.seller}</p>

                {listing.priceMinor === null ? (
                  <p className="listing-price listing-unpriced">No price set</p>
                ) : (
                  <p className="listing-price">
                    {formatPrice(listing.priceMinor, listing.currency)}
                  </p>
                )}

                <p className="listing-meta data">
                  {rhythmLine(listing.rhythmSlug)} · {clock(listing.durationSec)}
                </p>

                {/* "metadata", not "none": none was cheaper, but it left every
                    card reading 0:00 / 0:00 until someone pressed play, which
                    reads as a shelf of broken tracks. Metadata fetches headers
                    only — kilobytes, not the whole file — so the player agrees
                    with the duration printed above it. */}
                <audio className="listing-player" controls preload="metadata" src={listing.audioUrl}>
                  Your browser cannot play audio.
                </audio>

                <p className="listing-provenance">
                  <span className="listing-badge data">{provenanceBadge(listing.provenance)}</span>
                  {provenanceDetail(listing.provenance)}
                </p>
              </article>
            </li>
          ))}
        </ul>
      )}
    </main>
  );
}
