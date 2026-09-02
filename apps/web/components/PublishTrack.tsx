'use client';

import { useRef, useState } from 'react';

import type { GeneratedTrack } from '../lib/generation/types';
import {
  CURRENCIES,
  DEFAULT_CURRENCY,
  MAX_SELLER_CHARS,
  MAX_TITLE_CHARS,
  type Listing,
  type PublishRequest,
} from '../lib/market/types.ts';
import { formatPrice, fractionDigitsFor, readPrice } from './price.ts';

/**
 * Putting a finished track in the market.
 *
 * The track this offers to publish is playing from wherever it was generated —
 * for a live one, a temporary URL on a hosted Space that sleeps and restarts.
 * Publishing is the point at which this app takes a copy of the bytes, which is
 * why the form says so: it is the difference between a listing that survives
 * the walk from rehearsal to the demonstration and one that does not.
 *
 * There is no account to publish under and no checkout to publish into. The
 * seller is a name typed into a box, and the price is a number the maker set.
 */

type Tone = 'idle' | 'working' | 'error';

/**
 * What a refused publish says. The route answers `{ error }` with its reason,
 * and that sentence is worth more than any wording this component could invent
 * — it knows which rule the request broke.
 */
function refusalFrom(body: unknown, status: number): string {
  const error =
    typeof body === 'object' && body !== null ? (body as Record<string, unknown>)['error'] : null;

  return typeof error === 'string' && error !== ''
    ? error
    : `The market answered ${status} without saying why.`;
}

export function PublishTrack({
  track,
  rhythmSlug = null,
}: {
  track: GeneratedTrack;
  /**
   * The family that drove generation. GeneratedTrack does not carry it, so the
   * studio passes it through; without it the listing is honestly unnamed rather
   * than labelled with a family read back out of the caption, which would be a
   * guess printed as a fact.
   */
  rhythmSlug?: string | null;
}) {
  const [title, setTitle] = useState('');
  const [seller, setSeller] = useState('');
  const [priceText, setPriceText] = useState('');
  const [currency, setCurrency] = useState<string>(DEFAULT_CURRENCY);
  const [tone, setTone] = useState<Tone>('idle');
  const [note, setNote] = useState<string | null>(null);
  const [published, setPublished] = useState<Listing | null>(null);

  /**
   * The disabled button already stops a second click, but only after React has
   * re-rendered. Two clicks inside one tick both get through and publish the
   * same track twice — I did exactly that while testing. A ref is set
   * synchronously, so it holds regardless of render timing.
   */
  const publishing = useRef(false);

  const price = readPrice(priceText, currency);
  const digits = fractionDigitsFor(currency);

  async function publish(event: React.FormEvent): Promise<void> {
    event.preventDefault();
    if (publishing.current) return;

    if (!price.ok) {
      setTone('error');
      setNote(price.reason);
      return;
    }

    publishing.current = true;
    setTone('working');
    setNote('Copying the audio into this app, then writing the listing.');

    const request: PublishRequest = {
      title: title.trim(),
      seller: seller.trim(),
      priceMinor: price.minor,
      currency,
      sourceUrl: track.audioUrl,
      durationSec: track.durationSec,
      rhythmSlug,
      caption: track.provenance.caption,
      // Carried over unchanged. A listing that reported its own provenance
      // would be free to improve on it.
      provenance: track.provenance,
    };

    try {
      const response = await fetch('/api/market', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify(request),
      });

      if (!response.ok) {
        const body: unknown = await response.json().catch(() => null);

        setTone('error');
        setNote(refusalFrom(body, response.status));
        return;
      }

      const listing = (await response.json()) as Listing;
      setPublished(listing);
      setTone('idle');
      setNote(null);
    } catch {
      setTone('error');
      setNote('The request never reached the market. Nothing was published.');
    } finally {
      // Cleared on every path, including the refusal returns above, so a
      // corrected title and a second attempt still work.
      publishing.current = false;
    }
  }

  if (published !== null) {
    return (
      <section className="publish" aria-label="Published">
        <h3>In the market</h3>
        <p className="publish-done">
          “{published.title}” is published under {published.seller}. Its audio is served by this app
          now, not by the generator that made it.
        </p>
        <a className="publish-link" href={`/market/${published.id}`}>
          Open the listing
        </a>
      </section>
    );
  }

  return (
    <section className="publish">
      <h3>Put it in the market</h3>
      <p className="publish-lead">
        Publishing copies this audio into the app, so the listing keeps playing after the generator
        that made it goes to sleep. Nothing is for sale — a price is a number you set.
      </p>

      <form className="publish-form" onSubmit={publish}>
        <div className="field">
          <label htmlFor="publish-title">Title</label>
          <input
            id="publish-title"
            value={title}
            maxLength={MAX_TITLE_CHARS}
            required
            onChange={(e) => setTitle(e.target.value)}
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

        <div className="row">
          <div className="field">
            <label htmlFor="publish-price">Price — optional</label>
            {/* Text, not number: the value is read digit by digit into minor
                units, and a number input would hand over a float and a spinner
                nobody wants on a price. */}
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
            <select
              id="publish-currency"
              value={currency}
              onChange={(e) => setCurrency(e.target.value)}
            >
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
            : 'Whole units — 19.99 means nineteen ninety-nine, not nineteen hundred.'}{' '}
          Leave it empty to publish the track unpriced.
          {price.ok && price.minor !== null ? (
            <>
              {' '}
              Reads as <strong>{formatPrice(price.minor, currency)}</strong>, stored as{' '}
              {price.minor} minor units.
            </>
          ) : null}
        </p>

        <button className="publish-submit" type="submit" disabled={tone === 'working'}>
          {tone === 'working' ? 'Publishing…' : 'Publish to the market'}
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
