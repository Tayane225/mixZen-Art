import type { Metadata } from 'next';
import { notFound } from 'next/navigation';

import { MakeVideo } from '../../../components/MakeVideo';
import { formatPrice } from '../../../components/price.ts';
import {
  NOT_FOR_SALE,
  clock,
  formatDate,
  provenanceBadge,
  provenanceDetail,
  rhythmLine,
} from '../describe.ts';
import { readListing } from '../listings.ts';

/**
 * One listing, at the size you would look at before deciding you liked it.
 *
 * Same facts as the card, and one more: the caption the track was generated
 * from. A listing that shows the audio but hides what was asked for is a claim
 * nobody can check.
 */

/**
 * The browser tab carries the track's name, so a room with several listings
 * open is not looking at four tabs called mixZen Art. It costs a second read of
 * a listing that is already in this process.
 */
export async function generateMetadata({
  params,
}: {
  params: Promise<{ id: string }>;
}): Promise<Metadata> {
  const { id } = await params;
  const read = await readListing(id);

  return {
    title:
      read.state === 'found' ? `${read.listing.title} · mixZen Art` : 'Listing · mixZen Art',
  };
}

export default async function ListingPage({ params }: { params: Promise<{ id: string }> }) {
  // Next 16 hands pages their params as a promise.
  const { id } = await params;
  const read = await readListing(id);

  if (read.state === 'absent') notFound();

  if (read.state === 'unreadable') {
    return (
      <main className="listing-page">
        <a className="market-back" href="/market">
          All listings
        </a>

        <div className="market-empty" role="status">
          <h2>This listing did not load</h2>
          <p>
            {read.reason} That is the store failing to answer rather than the listing being gone;
            the page shows it again as soon as the route works.
          </p>
        </div>
      </main>
    );
  }

  const { listing } = read;

  return (
    <main className="listing-page">
      <a className="market-back" href="/market">
        All listings
      </a>

      <article className="listing-full" data-layer={listing.provenance.layer}>
        <header className="listing-head">
          <span className="listing-badge data">{provenanceBadge(listing.provenance)}</span>
          <h1>{listing.title}</h1>
          <p className="listing-seller">by {listing.seller}</p>
        </header>

        {listing.priceMinor === null ? (
          <p className="listing-price listing-price-large listing-unpriced">No price set</p>
        ) : (
          <p className="listing-price listing-price-large">
            {formatPrice(listing.priceMinor, listing.currency)}
          </p>
        )}

        <p className="market-note">{NOT_FOR_SALE}</p>

        {/* Native controls, and metadata only: one listing on screen is worth
            the seek bar, and the bytes are served from this app either way. */}
        <audio className="listing-player" controls preload="metadata" src={listing.audioUrl}>
          Your browser cannot play audio.
        </audio>

        {listing.description ? <p className="listing-description">{listing.description}</p> : null}

        {listing.videoUrl && listing.videoProvenance ? (
          <figure className="listing-video">
            <video
              className="video-player"
              controls
              preload="metadata"
              playsInline
              src={listing.videoUrl}
            >
              Your browser cannot play video.
            </video>
            <figcaption className="hint">
              {listing.videoProvenance.provider === 'Claude'
                ? `Music video whose scenes were drawn by Claude${
                    listing.videoProvenance.model ? ` (${listing.videoProvenance.model})` : ''
                  } on ${formatDate(listing.videoProvenance.createdAt)}, animated to the beat by ffmpeg.`
                : listing.videoProvenance.kind === 'ai'
                ? `AI-generated music video — made with ${listing.videoProvenance.provider}${
                    listing.videoProvenance.model ? ` ${listing.videoProvenance.model}` : ''
                  } on ${formatDate(listing.videoProvenance.createdAt)}.`
                : 'Procedural music video — cut to the beat by ffmpeg on this machine. No AI model made it.'}
            </figcaption>
          </figure>
        ) : null}

        <div className="panel">
          <dl className="readings">
            <div>
              <dt>Rhythm</dt>
              <dd>{rhythmLine(listing.rhythmSlug)}</dd>
            </div>

            <div>
              <dt>Length</dt>
              <dd>{clock(listing.durationSec)}</dd>
            </div>

            <div>
              <dt>Published</dt>
              <dd>{formatDate(listing.publishedAt)}</dd>
            </div>

            <div>
              <dt>Origin</dt>
              <dd>{provenanceDetail(listing.provenance)}</dd>
            </div>
          </dl>

          <details className="result-caption">
            <summary>What the model was told</summary>
            <p className="data">{listing.caption}</p>
          </details>
        </div>

        {/*
          A published track is audio this app serves, so the renderer can open
          it. No measurement survives publishing — only the family slug — so the
          grid falls back to that family's typical figures, and MakeVideo says
          so on screen.
        */}
        <MakeVideo
          track={{
            audioUrl: listing.audioUrl,
            durationSec: listing.durationSec,
            provenance: listing.provenance,
          }}
          title={listing.title}
          rhythmSlug={listing.rhythmSlug}
          rhythm={null}
        />
      </article>
    </main>
  );
}
