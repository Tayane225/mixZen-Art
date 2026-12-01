import { clientKey, jsonObject, preflight, reply } from '../../../lib/http.ts';
import { readCreator } from '../../../lib/identity.ts';
import { PublishNotFound, publishSong } from '../../../lib/market/publish-song.ts';
import { listListings } from '../../../lib/market/store.ts';
import { PublishRejected } from '../../../lib/market/types.ts';
import { rateLimit } from '../../../lib/ratelimit.ts';

/**
 * The marketplace: everything published (GET), and a way to publish (POST).
 *
 * Publishing is from a song made in this studio, by the creator who made it,
 * with an explicit confirmation of rights - see lib/market/publish-song.ts. It
 * is idempotent: the same song answers with its existing listing (200), a new
 * one is 201.
 *
 * There is no DELETE and no PATCH. Listings are public and permanent for the
 * demonstration, and there is no checkout: a price is a number the maker set.
 */

// node:sqlite and the filesystem. Neither exists on the edge runtime.
export const runtime = 'nodejs';

/**
 * Without this Next prerenders the GET at build time and serves whatever the
 * database held on the build machine — an empty shopfront, forever.
 */
export const dynamic = 'force-dynamic';

/** Publishing copies the audio (and any video) into this app, which takes longer than a read. */
export const maxDuration = 60;

const PUBLISHES_PER_MINUTE = 10;

export function OPTIONS(request: Request) {
  return preflight(request, 'GET, POST');
}

export async function GET(request: Request) {
  return reply(request, listListings(), 200, { 'cache-control': 'no-store' });
}

export async function POST(request: Request) {
  const creator = readCreator(request);
  const limited = rateLimit(`market:${clientKey(request, creator)}`, PUBLISHES_PER_MINUTE, 60_000);
  if (!limited.allowed) {
    return reply(request, { error: 'Too many publishes at once.' }, 429, {
      'retry-after': String(limited.retryAfterSec),
    });
  }

  const body = await jsonObject(request);
  if (body === null) return reply(request, { error: 'Expected a JSON body.' }, 400);
  if (typeof body['songId'] !== 'string' || body['songId'] === '') {
    return reply(
      request,
      {
        error:
          'Publishing needs a song made in this studio: generate it, then publish it from its result.',
      },
      400,
    );
  }

  try {
    const outcome = await publishSong(
      {
        songId: body['songId'],
        title: body['title'],
        seller: body['seller'],
        description: body['description'],
        priceMinor: body['priceMinor'],
        currency: body['currency'],
        videoJobId: body['videoJobId'],
        rightsConfirmed: body['rightsConfirmed'],
      },
      creator,
    );
    return reply(request, outcome, outcome.alreadyPublished ? 200 : 201);
  } catch (cause) {
    if (cause instanceof PublishNotFound) return reply(request, { error: cause.message }, 404);
    if (cause instanceof PublishRejected) {
      // Every one of these messages says what to change, so it goes through to
      // the page unedited rather than being flattened into "bad request".
      return reply(request, { error: cause.message }, 400);
    }
    // A disk that is full, a database that will not open. Nothing the person
    // publishing can act on, so they get a short answer and the log gets the rest.
    console.error('[market] publish failed:', cause);
    return reply(request, { error: 'The listing could not be saved.' }, 500);
  }
}
