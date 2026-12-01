/**
 * Put the pre-generated library on the shopfront.
 *
 * The database and the copied audio are both gitignored — per-machine state,
 * not source — so a fresh clone opens /market with nothing in it. That is
 * accurate and it is also the worst possible first impression of a marketplace.
 * This publishes the tracks that came with the clone, through the same
 * publish() the studio's own button calls.
 *
 *   pnpm seed-market      from the repo root, or with the cache: pnpm rehearse
 *
 * Seeded listings are NOT dressed up as anything they are not. Each one carries
 * the provenance of the cached track it was made from, which says `cache` and
 * keeps the date it was really generated, so a tutor who opens one is told it
 * came from the library. The titles and makers are invented and the prices are
 * made up, because a marketplace with no accounts has nowhere else to get them;
 * the audio, the caption and the provenance are all real.
 *
 * Idempotent: a track whose title and maker are already listed is left alone,
 * so running this twice does not double the shopfront.
 */

import { readFile } from 'node:fs/promises';
import { join } from 'node:path';

import { toGeneratedTrack, type CachedTrack, type CacheManifest } from '../lib/generation/cache.ts';
import { publish } from '../lib/market/publish.ts';
import { listListings } from '../lib/market/store.ts';
import { PublishRejected } from '../lib/market/types.ts';

const MANIFEST = join(process.cwd(), 'public', 'cache', 'manifest.json');

/**
 * Who is selling what, and for how much.
 *
 * Written out rather than generated, because every one of these is on screen in
 * front of tutors and "Test 1" at £0.00 says the marketplace was never taken
 * seriously. The spread is deliberate: three currencies, one of them XAF with
 * no decimal places at all, and one track left unpriced — those are three
 * different renderings on the market page, and seeding is the only reliable way
 * to see all of them before the day.
 *
 * Keyed on rhythm and language together, which is what the cache is keyed on.
 */
interface Identity {
  readonly title: string;
  readonly seller: string;
  /** Integer minor units, or null for a track the maker has not priced. */
  readonly priceMinor: number | null;
  readonly currency: string;
}

const IDENTITIES = new Map<string, Identity>([
  ['amapiano:en', { title: 'Piano After Midnight', seller: 'Naledi Mokoena', priceMinor: 1200, currency: 'GBP' }],
  ['makossa:fr', { title: 'Douala, Dimanche Soir', seller: 'Épée Manga', priceMinor: 3000, currency: 'XAF' }],
  ['afrobeat:unknown', { title: 'Horn Section, Take Four', seller: 'Tunde Balogun', priceMinor: 250_000, currency: 'NGN' }],
  ['gnawa:ar', { title: 'Guembri at Dusk', seller: 'Hicham El Fassi', priceMinor: 700, currency: 'EUR' }],
  ['samba:pt', { title: 'Ladeira, Six in the Morning', seller: 'Rita Camargo', priceMinor: 600, currency: 'USD' }],
  ['cumbia:es', { title: 'La Ciénaga a las Diez', seller: 'Yolanda Restrepo', priceMinor: null, currency: 'GBP' }],
  ['bhangra:pa', { title: 'Dhol for the Long Drive', seller: 'Simran Kaur Gill', priceMinor: 899, currency: 'GBP' }],
  ['coupe-decale:fr', { title: 'Abidjan, Deux Heures du Matin', seller: 'Konan Bah', priceMinor: 2000, currency: 'XOF' }],
  ['reggae-one-drop:en', { title: 'Kingston, After the Rain', seller: 'Marlon Grant', priceMinor: 1500, currency: 'USD' }],
  ['rachenitsa:unknown', { title: 'Seven Eight, No Hurry', seller: 'Ivo Petrov', priceMinor: 450, currency: 'GBP' }],
  ['hip-hop:en', { title: 'Wet Asphalt', seller: 'Avery Cole', priceMinor: 1800, currency: 'USD' }],
  ['rnb:en', { title: 'Almost Morning', seller: 'Nia Bennett', priceMinor: 1600, currency: 'GBP' }],
  ['afrobeats:en', { title: 'Crowded Street', seller: 'Kofi Mensah', priceMinor: 1200, currency: 'GHS' }],
]);

function identityKey(track: CachedTrack): string {
  return `${track.rhythmSlug}:${track.language}`;
}

/**
 * What makes a listing the same listing on a second run.
 *
 * Not the audio URL: publishing copies the bytes to a fresh id every time, so
 * two runs of this script would produce two files and compare as different. The
 * title and the maker are what this script chose and what a person reads off
 * the page, so they are what it recognises.
 */
function published(title: string, seller: string): string {
  return `${title}\u0000${seller}`;
}

async function main(): Promise<void> {
  let manifest: CacheManifest;
  try {
    manifest = JSON.parse(await readFile(MANIFEST, 'utf8')) as CacheManifest;
  } catch (cause) {
    // A manifest that is absent and one that will not parse send the operator
    // to two different places, and ENOENT's own message only repeats the path.
    const detail = isMissingFile(cause) ? 'it is not there' : reason(cause);
    throw new Error(
      `Nothing to publish: ${MANIFEST} could not be read — ${detail}. ` +
        'Run `pnpm prewarm` first; there is nothing to sell until the library has something in it.',
    );
  }

  const tracks = manifest.tracks ?? [];
  if (tracks.length === 0) {
    console.log('The library is empty, so there is nothing to publish.');
    return;
  }

  const already = new Set(listListings().map((listing) => published(listing.title, listing.seller)));

  let added = 0;
  let skipped = 0;
  let failed = 0;

  for (const track of tracks) {
    const key = identityKey(track);
    process.stdout.write(`${key} … `);

    const identity = IDENTITIES.get(key);
    if (!identity) {
      // Deliberately not invented on the spot. A title derived from a slug
      // reads like a filename on the page, and this file is where a human
      // decides what the thing is called.
      skipped += 1;
      process.stdout.write(`skipped — no title written for it. Add "${key}" to IDENTITIES.\n`);
      continue;
    }

    if (already.has(published(identity.title, identity.seller))) {
      skipped += 1;
      process.stdout.write('already listed\n');
      continue;
    }

    try {
      const listing = await publish({
        title: identity.title,
        seller: identity.seller,
        priceMinor: identity.priceMinor,
        currency: identity.currency,
        // A path this app serves. publish() reads it off disk and keeps a copy,
        // so deleting the cache later cannot empty the shopfront.
        sourceUrl: track.audioUrl,
        durationSec: track.durationSec,
        rhythmSlug: track.rhythmSlug,
        caption: track.caption,
        // The real one, unchanged: layer `cache`, and the date it was actually
        // generated. Restamping it would make the marketplace the one place in
        // this app that lies about where its audio came from.
        provenance: toGeneratedTrack(track).provenance,
      });

      already.add(published(listing.title, listing.seller));
      added += 1;
      process.stdout.write(`published as “${listing.title}”\n`);
    } catch (cause) {
      // One rejected track must not cost the ones that would have worked.
      failed += 1;
      const why = cause instanceof PublishRejected ? cause.message : reason(cause);
      process.stdout.write(`FAILED — ${why}\n`);
    }
  }

  console.log(
    `\n${added} published, ${skipped} left alone, ${failed} failed. ` +
      `The market holds ${listListings().length} listing(s).`,
  );

  if (failed > 0) process.exitCode = 1;
}

function isMissingFile(cause: unknown): boolean {
  return (
    typeof cause === 'object' && cause !== null && (cause as { code?: unknown }).code === 'ENOENT'
  );
}

function reason(cause: unknown): string {
  return cause instanceof Error ? cause.message : String(cause);
}

await main();
