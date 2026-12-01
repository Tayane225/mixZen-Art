'use client';

import { useRef, useState } from 'react';

import { resolveFamily } from '@repo/core/taxonomy.ts';

import type { GeneratedTrack } from '../lib/generation/types';
import {
  CURRENCIES,
  DEFAULT_CURRENCY,
  MAX_SELLER_CHARS,
  MAX_TITLE_CHARS,
  type Listing,
} from '../lib/market/types.ts';
import type { JobView } from '../lib/video/jobs/view';
import { formatPrice, fractionDigitsFor, readPrice } from './price.ts';

/**
 * Publishing the song just generated to the marketplace.
 *
 * Nothing is published without the maker's explicit confirmation that they own
 * the song or hold the rights to publish it - and the wording does not pretend
 * that generating it with a model settles that question. Publishing the same
 * song twice answers with its existing listing, never a duplicate. There is no
 * checkout: a price is a number the maker sets, and the form says so.
 */

type Tone = 'idle' | 'working' | 'error';

const MAX_DESCRIPTION_CHARS = 1000;

function defaultDescription(track: GeneratedTrack, rhythmSlug: string | null): string {
  const family = rhythmSlug ? resolveFamily(rhythmSlug) : null;
  const style = family ? `${family.displayName} ` : '';
  return `A ${Math.round(track.durationSec)}-second ${style}track made in the mixZen Art studio.`;
}

export function PublishToMarketplace({
  track,
  title = '',
  rhythmSlug = null,
  videoJob = null,
}: {
  track: GeneratedTrack;
  /** The title typed in the studio, prefilled and editable. */
  title?: string;
  rhythmSlug?: string | null;
  /** The latest music video of this song, when there is one. */
  videoJob?: JobView | null;
}) {
  const [open, setOpen] = useState(false);
  const [listingTitle, setListingTitle] = useState(title);
  const [seller, setSeller] = useState('');
  const [description, setDescription] = useState(() => defaultDescription(track, rhythmSlug));
  const [priceText, setPriceText] = useState('');
  const [currency, setCurrency] = useState<string>(DEFAULT_CURRENCY);
  const [attachVideo, setAttachVideo] = useState(true);
  const [rights, setRights] = useState(false);
  const [tone, setTone] = useState<Tone>('idle');
  const [note, setNote] = useState<string | null>(null);
  const [published, setPublished] = useState<{ listing: Listing; already: boolean } | null>(null);
  /** Set synchronously, so two clicks in one tick cannot both submit. */
  const publishing = useRef(false);

  const price = readPrice(priceText, currency);
  const digits = fractionDigitsFor(currency);
  const videoReady = videoJob !== null && videoJob.status === 'completed';

  if (!track.songId) {
    return null;
  }

  async function publish(event: React.FormEvent): Promise<void> {
    event.preventDefault();
    if (publishing.current) return;
    if (!price.ok) {
      setTone('error');
      setNote(price.reason);
      return;
    }
    if (!rights) {
      setTone('error');
      setNote('Confirm that you own the song or hold the rights to publish it.');
      return;
    }

    publishing.current = true;
    setTone('working');
    setNote('Copying the audio into the marketplace, then writing the listing.');
    try {
      const response = await fetch('/api/market', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({
          songId: track.songId,
          title: listingTitle.trim(),
          seller: seller.trim(),
          description: description.trim(),
          priceMinor: price.minor,
          currency,
          videoJobId: attachVideo && videoReady ? videoJob?.id : null,
          rightsConfirmed: rights,
        }),
      });
      const body = (await response.json().catch(() => null)) as {
        listing?: Listing;
        alreadyPublished?: boolean;
        error?: string;
      } | null;
      if (!response.ok || !body?.listing) {
        setTone('error');
        setNote(body?.error ?? `The market answered ${response.status}.`);
        return;
      }
      setPublished({ listing: body.listing, already: body.alreadyPublished === true });
      setTone('idle');
      setNote(null);
    } catch {
      setTone('error');
      setNote('The request never reached the market. Nothing was published.');
    } finally {
      publishing.current = false;
    }
  }

  if (published !== null) {
    const { listing, already } = published;
    return (
      <section className="publish" aria-label="Published">
        <h3>{already ? 'Already in the market' : 'Published'}</h3>
        <p className="publish-done">
          {already
            ? `This song was already published as “${listing.title}”; publishing again does not create a second listing.`
            : `“${listing.title}” is published under ${listing.seller}${listing.videoUrl ? ', with its music video' : ''}. Its audio is served by this app now, not by the generator that made it.`}
        </p>
        <a className="publish-link" href={`/market/${listing.id}`}>
          Open the listing
        </a>
      </section>
    );
  }

  if (!open) {
    return (
      <section className="publish">
        <button className="action-secondary" type="button" onClick={() => setOpen(true)}>
          Publish to Marketplace
        </button>
      </section>
    );
  }

  return (
    <section className="publish">
      <h3>Publish to Marketplace</h3>
      <p className="publish-lead">
        Publishing copies this song into the app, so the listing keeps playing after the generator
        that made it goes to sleep. Nothing is for sale: there is no checkout, and a price is a
        number you set.
      </p>

      <form className="publish-form" onSubmit={publish}>
        <div className="field">
          <label htmlFor="publish-title">Title</label>
          <input
            id="publish-title"
            value={listingTitle}
            maxLength={MAX_TITLE_CHARS}
            required
            onChange={(e) => setListingTitle(e.target.value)}
            placeholder="Nightfall in Yaoundé"
          />
        </div>

        <div className="field">
          <label htmlFor="publish-seller">Published by</label>
          <input
            id="publish-seller"
            value={seller}
            maxLength={MAX_SELLER_CHARS}
            required
            onChange={(e) => setSeller(e.target.value)}
            placeholder="your name"
          />
        </div>

        <div className="field">
          <label htmlFor="publish-description">Description</label>
          <textarea
            id="publish-description"
            value={description}
            maxLength={MAX_DESCRIPTION_CHARS}
            onChange={(e) => setDescription(e.target.value)}
          />
        </div>

        <div className="row">
          <div className="field">
            <label htmlFor="publish-price">Price (optional)</label>
            <input
              id="publish-price"
              value={priceText}
              inputMode="decimal"
              autoComplete="off"
              onChange={(e) => setPriceText(e.target.value)}
              placeholder={digits === 0 ? '1000' : '19.99'}
            />
          </div>
          <div className="field">
            <label htmlFor="publish-currency">Currency</label>
            <select id="publish-currency" value={currency} onChange={(e) => setCurrency(e.target.value)}>
              {CURRENCIES.map((code) => (
                <option key={code} value={code}>
                  {code}
                </option>
              ))}
            </select>
          </div>
        </div>
        <p className="hint">
          {digits === 0
            ? `${currency} has no minor unit, so whole numbers only.`
            : 'Whole units: 19.99 means nineteen ninety-nine.'}{' '}
          Leave it empty to publish unpriced.
          {price.ok && price.minor !== null ? (
            <>
              {' '}
              Reads as <strong>{formatPrice(price.minor, currency)}</strong>.
            </>
          ) : null}
        </p>

        {videoReady ? (
          <label className="check">
            <input
              type="checkbox"
              checked={attachVideo}
              onChange={(e) => setAttachVideo(e.target.checked)}
            />{' '}
            Attach the music video as a preview ({videoJob?.provenanceLabel})
          </label>
        ) : videoJob !== null ? (
          <p className="hint">The music video is not finished yet, so it cannot be attached.</p>
        ) : null}

        <label className="check rights">
          <input type="checkbox" checked={rights} onChange={(e) => setRights(e.target.checked)} />{' '}
          I confirm that I own this song or hold the rights to publish it. I understand that
          generating it with an AI model does not by itself give me rights in every source or
          sample it may have drawn on.
        </label>

        <button className="publish-submit" type="submit" disabled={tone === 'working' || !rights}>
          {tone === 'working' ? 'Publishing…' : 'Publish to Marketplace'}
        </button>
      </form>

      {note !== null ? (
        <div className="status" data-tone={tone} role="status" aria-live="polite">
          <p>{note}</p>
        </div>
      ) : null}
    </section>
  );
}
