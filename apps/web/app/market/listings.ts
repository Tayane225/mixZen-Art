import { headers } from 'next/headers';

import type { Listing } from '../../lib/market/types.ts';

/**
 * Reading the market from a server component.
 *
 * Over HTTP rather than by importing the store directly. Importing it would be
 * one fewer hop, but the route is the half of this app that was agreed in
 * writing — the store's own shape belongs to whoever owns the store, and a page
 * that reaches past the endpoint has to be rewritten every time that shape
 * moves. The hop is to this same process, so the cost is a function call and a
 * JSON round trip.
 *
 * Every read is uncached. A market is a list that changes the moment someone
 * publishes, and a tutor pressing publish and then Market must see their track.
 */

async function origin(): Promise<string> {
  const head = await headers();
  // The dev server serves plain HTTP on whatever host the browser asked for;
  // behind anything terminating TLS, the forwarded scheme is the honest one.
  const proto = head.get('x-forwarded-proto') ?? 'http';
  return `${proto}://${head.get('host') ?? 'localhost:3000'}`;
}

/**
 * A market that will not load is not an empty market, and the page must not
 * draw it as one — "nobody has published anything" and "the store did not
 * answer" send whoever is running the machine to two different places.
 */
export type MarketRead =
  | { readonly state: 'read'; readonly listings: readonly Listing[] }
  | { readonly state: 'unreadable'; readonly reason: string };

export async function readMarket(): Promise<MarketRead> {
  let response: Response;

  try {
    response = await fetch(`${await origin()}/api/market`, { cache: 'no-store' });
  } catch {
    return { state: 'unreadable', reason: 'The market route did not answer at all.' };
  }

  if (!response.ok) {
    return {
      state: 'unreadable',
      reason: `The market route answered ${response.status} instead of a list of listings.`,
    };
  }

  const body: unknown = await response.json().catch(() => null);
  if (!Array.isArray(body)) {
    return {
      state: 'unreadable',
      reason: 'The market route answered something that is not a list.',
    };
  }

  return { state: 'read', listings: body as Listing[] };
}

/** Absent and unreadable are kept apart here for the same reason. */
export type ListingRead =
  | { readonly state: 'found'; readonly listing: Listing }
  | { readonly state: 'absent' }
  | { readonly state: 'unreadable'; readonly reason: string };

export async function readListing(id: string): Promise<ListingRead> {
  let response: Response;

  try {
    response = await fetch(`${await origin()}/api/market/${encodeURIComponent(id)}`, {
      cache: 'no-store',
    });
  } catch {
    return { state: 'unreadable', reason: 'The market route did not answer at all.' };
  }

  if (response.status === 404) return { state: 'absent' };

  if (!response.ok) {
    return {
      state: 'unreadable',
      reason: `The market route answered ${response.status} instead of the listing.`,
    };
  }

  const body: unknown = await response.json().catch(() => null);
  if (body === null || typeof body !== 'object') {
    return {
      state: 'unreadable',
      reason: 'The market route answered something that is not a listing.',
    };
  }

  return { state: 'found', listing: body as Listing };
}
