/**
 * Generate labelled training audio for the rhythm classifier head.
 *
 * The real evaluation corpus holds about two clips per family, and
 * train_head.py refuses any class with fewer than eight. Generating the
 * training set is the only way to reach a trainable one on this budget, and it
 * is honest about what that buys: see services/rhythm/train/README.md, which
 * says plainly that a head trained on these files has learned ACE-Step's
 * rendition of a rhythm rather than the rhythm.
 *
 *   pnpm --filter web generate-training-set                  # eight per family
 *   pnpm --filter web generate-training-set amapiano gnawa   # only these two
 *   pnpm --filter web generate-training-set --per-family 12  # more of each
 *
 * The free GPU allowance will run out partway through. That is the expected
 * ending, not a failure: everything already written stays, and the next run
 * picks up where this one stopped.
 */

import { mkdir, readdir, rename, stat, writeFile } from 'node:fs/promises';
import { join } from 'node:path';

import { SEED_TAXONOMY } from '@repo/core/taxonomy.ts';
import type { TaxonomyEntry } from '@repo/core/schemas.ts';
import { captionFrom } from '@repo/core/caption.ts';

import { createZeroGpuBackend } from '../lib/generation/zerogpu.ts';
import type { GenerationRequest, MusicBackend } from '../lib/generation/types.ts';

/**
 * The layout build_dataset.py expects: root/<taxonomy-slug>/*. The slug IS the
 * label — build_dataset reads `path.parent.name` — so a file in the wrong
 * directory is a mislabelled training example, not a misplaced one.
 *
 * Relative to apps/web because that is where the pnpm script runs, the same
 * assumption prewarm-cache.ts makes about `public/cache`.
 */
const CORPUS_DIR = join(process.cwd(), '..', '..', 'services', 'rhythm', 'train', 'corpus');

/**
 * Matches rhythm/excerpt.py's EXCERPT_SEC. The analyser measures a 30-second
 * excerpt of whatever it is given, so a 30-second training clip is measured
 * whole and under exactly the conditions inference will use. It is also the
 * cheapest clip the quota can buy, which decides how many of these exist at all.
 */
const DURATION_SEC = 30;

/** train_head.py's DEFAULT_MIN_PER_CLASS. Below this it refuses to train. */
const MIN_PER_CLASS = 8;

/**
 * Stop after this many failures in a row. The free allowance fails closed and
 * stays failed, so pushing on only spends minutes collecting the same error.
 * One more than prewarm-cache.ts allows itself, because this run makes a
 * hundred-odd calls rather than eight and a single blip in the middle of it
 * should not end the run.
 */
const GIVE_UP_AFTER = 3;

/** Generous, because this runs unattended and patience here costs nothing. */
const PER_TRACK_TIMEOUT_MS = 300_000;

interface Job {
  readonly slug: string;
  /** 1-based, and part of the filename, so a job is the same job next run. */
  readonly ordinal: number;
  readonly file: string;
  readonly request: GenerationRequest;
}

// ---------------------------------------------------------------------------
// Varying the captions
// ---------------------------------------------------------------------------

/**
 * The family's description, split into the clauses it was written as.
 *
 * Each taxonomy description is one sentence of the form "<origin> groove with
 * <trait>, <trait>, <trait>", written to describe the SOUND — which is why the
 * clauses are separable at all.
 */
function clausesOf(entry: TaxonomyEntry): string[] {
  return entry.description
    .replace(/\.$/, '')
    .split(',')
    .map((clause) => clause.trim())
    .filter((clause) => clause.length > 0);
}

/**
 * The description as this example should say it.
 *
 * Every word comes from the family's own taxonomy entry. Nothing is invented:
 * a caption that named an instrument the tradition does not use would teach the
 * classifier that the instrument belongs to the rhythm, which is a worse
 * outcome than a smaller training set.
 *
 * The first clause always stays — it carries the tradition and the groove, and
 * dropping it would leave a caption that could be several families. Two things
 * then rotate independently: which of the remaining traits leads, and whether
 * the last one is dropped. That gives 2 × (clauses - 1) distinct captions,
 * which is more than the eight examples a class needs.
 *
 * The seed is NOT part of this. zerogpu.ts sends manual_seeds as null, so the
 * Space picks its own and reports it back; two examples with the same caption
 * are still two different recordings. The caption variation is what stops the
 * class being eight renderings of one sentence.
 */
function variedDescription(entry: TaxonomyEntry, index: number): string {
  const [head, ...rest] = clausesOf(entry);
  if (head === undefined) return entry.description.replace(/\.$/, '');
  if (rest.length === 0) return head;

  const pivot = index % rest.length;
  const rotated = [...rest.slice(pivot), ...rest.slice(0, pivot)];
  const keep = rest.length - (Math.floor(index / rest.length) % 2);
  return [head, ...rotated.slice(0, keep)].join(', ');
}

/**
 * A tempo from inside the family's own range, walking across it.
 *
 * Eight examples at one BPM would teach the head that the family IS that BPM —
 * and tempo is a feature the classifier reads directly, so it would learn it
 * fastest of all.
 */
function tempoFor(entry: TaxonomyEntry, index: number, perFamily: number): number {
  const [low, high] = entry.typicalTempoRange;
  if (perFamily < 2) return Math.round((low + high) / 2);
  return Math.round(low + ((high - low) * (index % perFamily)) / (perFamily - 1));
}

/**
 * Instrumental, always. Lyrics would put a voice in every training example and
 * give the embedding a louder thing to key on than the drums, and there is no
 * honest way to write lyrics for twenty traditions from here.
 */
function toRequest(entry: TaxonomyEntry, index: number, perFamily: number): GenerationRequest {
  return {
    caption: captionFrom({
      tempoBpm: tempoFor(entry, index, perFamily),
      meter: entry.typicalMeter,
      label: `${entry.displayName.toLowerCase()}, ${variedDescription(entry, index)}`,
      labelConfidence: 1,
    }),
    lyrics: '',
    language: 'unknown',
    durationSec: DURATION_SEC,
    rhythmSlug: entry.slug,
  };
}

// ---------------------------------------------------------------------------
// Arguments
// ---------------------------------------------------------------------------

interface Arguments {
  readonly perFamily: number;
  readonly slugs: string[];
}

const USAGE = 'usage: generate-training-set [--per-family N] [slug ...]';

function parseArguments(argv: string[]): Arguments {
  let perFamily = MIN_PER_CLASS;
  const slugs: string[] = [];

  for (let i = 0; i < argv.length; i += 1) {
    const argument = argv[i];
    if (argument === undefined) continue;

    // pnpm forwards a `--` separator through to the script rather than eating
    // it, and typing one is the habit every other package manager teaches.
    if (argument === '--') continue;

    if (argument === '--per-family' || argument.startsWith('--per-family=')) {
      const inline =
        argument === '--per-family' ? argv[++i] : argument.slice('--per-family='.length);
      const value = Number(inline);
      if (!Number.isInteger(value) || value < 1) {
        throw new Error(`--per-family needs a whole number of examples, got ${inline ?? '(none)'}`);
      }
      perFamily = value;
      continue;
    }

    // Caught here rather than treated as a slug, so a mistyped flag reports
    // itself instead of matching no family and looking like an empty taxonomy.
    if (argument.startsWith('-')) throw new Error(`unknown option ${argument}. ${USAGE}`);

    slugs.push(argument);
  }

  return { perFamily, slugs };
}

// ---------------------------------------------------------------------------
// The run
// ---------------------------------------------------------------------------

async function exists(path: string): Promise<boolean> {
  try {
    await stat(path);
    return true;
  } catch {
    return false;
  }
}

/** How many examples this family already has. Absent directory means none. */
async function onDisk(slug: string): Promise<number> {
  try {
    const names = await readdir(join(CORPUS_DIR, slug));
    return names.filter((name) => name.endsWith('.mp3')).length;
  } catch {
    return 0;
  }
}

/**
 * What is left to generate, family by family rather than round-robin.
 *
 * The order is the whole design. train_head.py refuses a class with fewer than
 * eight examples, so a run that dies a third of the way through is worth a
 * great deal as seven complete families and nothing at all as twenty families
 * with three examples each.
 */
async function plan(families: readonly TaxonomyEntry[], perFamily: number): Promise<Job[]> {
  const jobs: Job[] = [];

  for (const family of families) {
    for (let index = 0; index < perFamily; index += 1) {
      const file = join(CORPUS_DIR, family.slug, `${index + 1}.mp3`);
      if (await exists(file)) continue;
      jobs.push({
        slug: family.slug,
        ordinal: index + 1,
        file,
        request: toRequest(family, index, perFamily),
      });
    }
  }

  return jobs;
}

async function generate(job: Job, backend: MusicBackend): Promise<void> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), PER_TRACK_TIMEOUT_MS);

  try {
    const track = await backend.generate(job.request, controller.signal);
    const audio = await fetch(track.audioUrl, { signal: controller.signal });
    if (!audio.ok) throw new Error(`download failed: ${audio.status}`);

    const bytes = Buffer.from(await audio.arrayBuffer());
    if (bytes.byteLength === 0) throw new Error('the Space returned an empty file');

    // Written beside the target and renamed into place, because this script's
    // idempotency rests entirely on "the file is there, so it is done". A
    // process killed mid-write would otherwise leave a truncated file that
    // every later run skips and build_dataset.py then fails to decode.
    const partial = `${job.file}.part`;
    await writeFile(partial, bytes);
    await rename(partial, job.file);
  } finally {
    clearTimeout(timer);
  }
}

async function main(): Promise<void> {
  const { perFamily, slugs } = parseArguments(process.argv.slice(2));

  const unknown = slugs.filter((slug) => !SEED_TAXONOMY.some((entry) => entry.slug === slug));
  if (unknown.length > 0) {
    throw new Error(`no such rhythm: ${unknown.join(', ')}. ${USAGE}`);
  }

  const families =
    slugs.length > 0 ? SEED_TAXONOMY.filter((entry) => slugs.includes(entry.slug)) : SEED_TAXONOMY;

  if (!process.env['HF_TOKEN']) {
    // The anonymous allowance stops answering after a handful of calls, and it
    // stops silently — the Space returns HTTP 200 with a null payload. Saying
    // so here is the difference between a short run and a mystery.
    console.log(
      'No HF_TOKEN in the environment. The anonymous ZeroGPU allowance is spent after a few\n' +
        'calls, so expect this run to stop early. Put a token in apps/web/.env and run again.\n',
    );
  }

  const jobs = await plan(families, perFamily);
  const wanted = families.length * perFamily;
  console.log(
    `${families.length} famil${families.length === 1 ? 'y' : 'ies'} × ${perFamily} examples: ` +
      `${wanted - jobs.length} already on disk, ${jobs.length} to generate.\n`,
  );

  const backend = createZeroGpuBackend({ token: process.env['HF_TOKEN'] });
  let consecutiveFailures = 0;
  let generated = 0;
  let failed = 0;

  for (const job of jobs) {
    if (consecutiveFailures >= GIVE_UP_AFTER) {
      console.log(`\nStopping: ${GIVE_UP_AFTER} failures in a row. Everything generated is kept.`);
      break;
    }

    await mkdir(join(CORPUS_DIR, job.slug), { recursive: true });
    process.stdout.write(`${job.slug} ${job.ordinal}/${perFamily} … `);

    try {
      await generate(job, backend);
      generated += 1;
      consecutiveFailures = 0;
      process.stdout.write('ok\n');
    } catch (cause) {
      // One failed example must not cost the ones already written. The next
      // run will find this ordinal missing and try it again.
      failed += 1;
      consecutiveFailures += 1;
      process.stdout.write(`FAILED (${cause instanceof Error ? cause.message : cause})\n`);
    }
  }

  await report(families, generated, failed);
}

/**
 * What the corpus holds now, and which families are still untrainable.
 *
 * Counted off disk rather than tallied from this run, so it stays true across
 * the several interrupted runs it takes to fill the set.
 */
async function report(
  families: readonly TaxonomyEntry[],
  generated: number,
  failed: number,
): Promise<void> {
  const counts = await Promise.all(
    families.map(async (family) => ({ slug: family.slug, count: await onDisk(family.slug) })),
  );

  const total = counts.reduce((sum, entry) => sum + entry.count, 0);
  const short = counts.filter((entry) => entry.count < MIN_PER_CLASS);

  console.log(`\n${generated} generated this run, ${failed} failed. ${total} example(s) in total.`);
  console.log(counts.map((entry) => `${entry.slug} ${entry.count}`).join(', '));
  console.log(`\n→ ${CORPUS_DIR}`);

  if (short.length > 0) {
    console.log(
      `\n${short.length} famil${short.length === 1 ? 'y is' : 'ies are'} short of the ` +
        `${MIN_PER_CLASS} examples per class train_head.py requires: ` +
        `${short.map((entry) => entry.slug).join(', ')}. Run this again, or train on the ` +
        'families that are complete.',
    );
  }

  // Non-zero only when there is nothing at all. A partial set is the normal
  // outcome on a free quota and is still worth training on, so failing the
  // command over it would be wrong.
  if (total === 0) process.exitCode = 1;
}

await main();
