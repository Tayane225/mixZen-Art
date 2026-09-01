import { NextResponse } from 'next/server';

import { getListing } from '../../../../lib/market/store.ts';

/** One listing, or a plain 404. */

export const runtime = 'nodejs';

/** As on the collection: a prerendered listing is a listing frozen at build time. */
export const dynamic = 'force-dynamic';

/**
 * In Next 16 the route context carries `params` as a promise — a handler that
 * reads `context.params.id` directly compiles and then hands back undefined.
 */
interface Context {
  params: Promise<{ id: string }>;
}

export async function GET(_request: Request, context: Context) {
  const { id } = await context.params;
  const listing = getListing(id);

  if (!listing) {
    return NextResponse.json({ error: `No listing with the id ${id}.` }, { status: 404 });
  }

  return NextResponse.json(listing, { headers: { 'cache-control': 'no-store' } });
}
