import { NextResponse } from 'next/server';

import { publish } from '../../../lib/market/publish.ts';
import { listListings } from '../../../lib/market/store.ts';
import { PublishRejected, type PublishRequest } from '../../../lib/market/types.ts';

/**
 * The marketplace: everything published, and a way to publish.
 *
 * There is no DELETE and no PATCH, and that is not an omission — nothing here
 * has an owner to authorise one. There are no accounts. A seller name is a
 * name, so an edit endpoint would let anyone rewrite anyone's listing.
 */

// node:sqlite and the filesystem. Neither exists on the edge runtime.
export const runtime = 'nodejs';

/**
 * Without this Next prerenders the GET at build time and serves whatever the
 * database held on the build machine — an empty shopfront, forever.
 */
export const dynamic = 'force-dynamic';

/** Publishing copies the audio into this app, which takes longer than a read. */
export const maxDuration = 60;

export async function GET() {
  return NextResponse.json(listListings(), { headers: { 'cache-control': 'no-store' } });
}

export async function POST(request: Request) {
  let body: PublishRequest;
  try {
    body = (await request.json()) as PublishRequest;
  } catch {
    return NextResponse.json({ error: 'Expected a JSON body.' }, { status: 400 });
  }

  try {
    return NextResponse.json(await publish(body), { status: 201 });
  } catch (cause) {
    if (cause instanceof PublishRejected) {
      // Every one of these messages says what to change, so it goes through to
      // the page unedited rather than being flattened into "bad request".
      return NextResponse.json({ error: cause.message }, { status: 400 });
    }

    // A disk that is full, a database that will not open. Nothing the person
    // publishing can act on, so they get a short answer and the log gets the rest.
    console.error('[market] publish failed:', cause);
    return NextResponse.json({ error: 'The listing could not be saved.' }, { status: 500 });
  }
}
