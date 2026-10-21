import { NextResponse } from 'next/server';

import { resolveFamily } from '@repo/core/taxonomy.ts';
import { ACE_STEP_VOCAL_LANGUAGES } from '@repo/core/languages.ts';
import { captionFrom, MIN_LABEL_CONFIDENCE } from '@repo/core/caption.ts';
import { resolveTempoOctave, usableTempo } from '@repo/core/tempo.ts';
import { RhythmProfile } from '@repo/core/schemas.ts';
import { MAX_DURATION_SEC, MIN_DURATION_SEC } from '@repo/core/constants.ts';

import { createCacheBackend } from '../../../lib/generation/cache.ts';
import { generateLayered } from '../../../lib/generation/layered.ts';
import { createZeroGpuBackend } from '../../../lib/generation/zerogpu.ts';
import { GenerationUnavailable, type GenerationRequest } from '../../../lib/generation/types.ts';

export const runtime = 'nodejs';
/** Generation runs to 45s per layer; the route needs room for both. */
export const maxDuration = 120;

const DEFAULT_DURATION_SEC = 60;
const MAX_LYRICS_CHARS = 4000;

/**
 * Which browser origins may call this route.
 *
 * The Expo client's WEB target is a page served from another port — 8081 in
 * development — so every call it makes is cross-origin, and the preflight is
 * where it died: OPTIONS answered 204 with no Access-Control-Allow-Origin and
 * the browser dropped the POST before sending it. Native React Native has no
 * origin on its fetch and never needed any of this. The web target exists so
 * the app can be shown in a browser when no handset is to hand.
 *
 * Never `*`, and the reason is what a POST here does rather than what it
 * returns: it spends a real ZeroGPU allowance, and the track it makes can be
 * put on a real marketplace. A wildcard hands both to any page the presenter
 * happens to have open in another tab. Loopback and the private ranges are the
 * addresses a laptop and a handset on the same venue wifi actually have, and no
 * page served over the public internet can hold one.
 *
 * What this does not do is protect the route. CORS is enforced by the browser,
 * so curl and the native app reach the POST whatever is listed here. It decides
 * which WEB PAGES may spend the quota, which is the only question an Origin
 * header can answer.
 */

/** Loopback, the RFC 1918 ranges, and the link-local block picked when DHCP fails. */
function isPrivateIpv4(host: string): boolean {
  const parts = host.split('.');
  if (parts.length !== 4) return false;
  if (!parts.every((part) => /^\d{1,3}$/.test(part) && Number(part) <= 255)) return false;

  // Defined by the length check above; Number(undefined) is NaN, which matches
  // none of the comparisons below, so a wrong answer is not reachable either way.
  const first = Number(parts[0]);
  const second = Number(parts[1]);

  if (first === 127 || first === 10) return true;
  if (first === 172 && second >= 16 && second <= 31) return true;
  if (first === 192 && second === 168) return true;
  return first === 169 && second === 254;
}

/** URL.hostname keeps IPv6 in its brackets: `[::1]`, `[fd3a::1]`. */
function isPrivateIpv6(host: string): boolean {
  if (!host.startsWith('[') || !host.endsWith(']')) return false;

  // fc00::/7 is IPv6's answer to RFC 1918: routable inside one network and
  // nowhere else. Everything else in global scope can be reached from outside.
  // Four digits exactly, because a group whose first byte is fc or fd has no
  // leading zero to drop — `fc::1` looks like this range and is not in it.
  const address = host.slice(1, -1);
  return address === '::1' || /^f[cd][0-9a-f]{2}:/.test(address);
}

function isLocalOrigin(origin: string): boolean {
  let url: URL;
  try {
    url = new URL(origin);
  } catch {
    // Covers the literal `null` a sandboxed iframe or a file:// page sends,
    // along with anything else that is not a serialised origin.
    return false;
  }

  if (url.protocol !== 'http:' && url.protocol !== 'https:') return false;

  const host = url.hostname.toLowerCase();
  if (host === 'localhost' || host.endsWith('.localhost')) return true;
  return isPrivateIpv4(host) || isPrivateIpv6(host);
}

function corsHeaders(request: Request): Record<string, string> {
  // Set even when the origin is refused. The answer depends on the Origin
  // header, so a cache that stored the header-less one would go on serving it
  // to an origin this route does allow.
  const headers: Record<string, string> = { vary: 'Origin' };

  const origin = request.headers.get('origin');
  if (origin !== null && isLocalOrigin(origin)) {
    headers['access-control-allow-origin'] = origin;
  }

  return headers;
}

/** Every answer this route gives, with the CORS headers the browser needs to read it. */
function reply(request: Request, body: unknown, status = 200): NextResponse {
  return NextResponse.json(body, { status, headers: corsHeaders(request) });
}

/**
 * The preflight.
 *
 * A refused origin gets the same 204 without the allow header rather than a
 * 4xx. The browser is what enforces this and it names a blocked preflight
 * precisely; a 403 from here would read in the console as the studio being
 * broken, which is the wrong thing to debug on the day.
 */
export function OPTIONS(request: Request): NextResponse {
  return new NextResponse(null, {
    status: 204,
    headers: {
      ...corsHeaders(request),
      'access-control-allow-methods': 'POST, OPTIONS',
      // The client posts `content-type: application/json`, which is not a
      // safelisted value. That header is why there is a preflight at all.
      'access-control-allow-headers': 'content-type',
      // Ten minutes: one demonstration preflights once, and a change to the
      // list above is not stuck in somebody's browser for the rest of the day.
      'access-control-max-age': '600',
    },
  });
}

interface Body {
  title?: unknown;
  prompt?: unknown;
  lyrics?: unknown;
  language?: unknown;
  rhythm?: unknown;
  durationSec?: unknown;
  profile?: unknown;
}

/**
 * The measured fields this route actually reads.
 *
 * Picked off the shared schema rather than re-declared, so the two shapes
 * cannot drift apart. The full profile carries a 512-float embedding the route
 * has no use for; narrowing here keeps ten kilobytes of it out of every
 * request.
 */
const MeasuredProfile = RhythmProfile.pick({
  tempoBpm: true,
  meter: true,
  label: true,
  labelConfidence: true,
});

// Derived from the parser rather than z.infer, so this route needs no direct
// zod dependency of its own.
type MeasuredProfile = ReturnType<typeof MeasuredProfile.parse>;

function parseMeasured(value: unknown): MeasuredProfile | null {
  if (value === null || typeof value !== 'object') return null;

  // A malformed profile is dropped rather than rejected: the request still
  // names a rhythm most of the time, and refusing the whole generation over a
  // field the user never sees would be the wrong trade during a demonstration.
  const parsed = MeasuredProfile.safeParse(value);
  return parsed.success ? parsed.data : null;
}

function text(value: unknown, limit: number): string {
  return typeof value === 'string' ? value.trim().slice(0, limit) : '';
}

export async function POST(request: Request) {
  let body: Body;
  try {
    body = (await request.json()) as Body;
  } catch {
    return reply(request, { error: 'Expected a JSON body.' }, 400);
  }

  const slug = text(body.rhythm, 64);
  const family = resolveFamily(slug);

  // A measured profile is a complete brief on its own: it carries a tempo, a
  // meter and possibly a name. Requiring a family alongside it would refuse the
  // one case the analyser exists to serve — an uploaded groove the taxonomy has
  // no name for, which is the COMMON outcome, not an edge case.
  const measured = parseMeasured(body.profile);
  if (!family && !measured) {
    return reply(request, { error: 'Choose a rhythm or upload one to measure.' }, 400);
  }

  const language = text(body.language, 16) || 'en';
  if (!ACE_STEP_VOCAL_LANGUAGES.includes(language as never)) {
    return reply(request, { error: `Unsupported language: ${language}` }, 400);
  }

  const lyrics = text(body.lyrics, MAX_LYRICS_CHARS);
  const durationSec = Math.min(
    MAX_DURATION_SEC,
    Math.max(
      MIN_DURATION_SEC,
      typeof body.durationSec === 'number' && Number.isFinite(body.durationSec)
        ? Math.round(body.durationSec)
        : DEFAULT_DURATION_SEC,
    ),
  );

  // A measurement outranks the menu. If the user uploaded a groove, its real
  // tempo and meter are what the generator should follow — the family's typical
  // range is a stand-in for exactly the case where we have no measurement.
  //
  // A measured label is only as good as the classifier said: below the
  // caption's confidence floor it is a guess, not a name. The caption already
  // drops such guesses, but the tempo range and the cache key below used to
  // trust them anyway — which is how one groove came back wearing another's
  // clothes (coupé-décalé briefed as reggae and vice versa, and the same for
  // every other pair the synthetic-trained head confuses).
  const confidentLabel =
    measured?.label && measured.labelConfidence >= MIN_LABEL_CONFIDENCE
      ? measured.label
      : null;
  let named = confidentLabel ? resolveFamily(confidentLabel) : null;
  // Tempo consistency: a name and a tempo that disagree even after octave
  // resolution means the naming is wrong. Drop the name rather than brief the
  // generator for the wrong family — coupé-décalé lives at 110-140 bpm and
  // reggae one-drop at 60-95, so a swap cannot survive this check.
  if (named && measured) {
    const [low, high] = named.typicalTempoRange;
    const folded = resolveTempoOctave(measured.tempoBpm, Math.sqrt(low * high));
    const rawInside = measured.tempoBpm >= low && measured.tempoBpm <= high;
    const foldedInside = folded >= low && folded <= high;
    if (!rawInside && !foldedInside) named = null;
  }
  const describing = named ?? family;

  const [low, high] = describing?.typicalTempoRange ?? [0, 0];
  const caption = captionFrom(
    {
      // Not the tempo the studio displays, and that is deliberate.
      // RhythmProfile.tempoBpm is a measurement and stays one on screen; a beat
      // tracker that counted a compound bar in eighths reports 288 where the
      // music is 96, and "288 bpm" in a caption briefs the generator for a song
      // nobody asked for. usableTempo resolves that octave against the family's
      // typical range where a family is named, and against a generic plausible
      // one where none is. The screen and the caption then disagree, which is
      // the point: one reports what was measured, the other what to generate.
      tempoBpm: measured
        ? usableTempo(measured.tempoBpm, describing?.typicalTempoRange ?? null)
        : Math.round((low + high) / 2),
      meter: measured?.meter ?? describing?.typicalMeter ?? '4/4',
      // The taxonomy descriptions were written to describe the SOUND, which is
      // what a text-conditioned generator can act on. A bare slug is a name;
      // this is a brief. With no family we send no name at all rather than
      // inventing one — the tempo and meter still reach the generator.
      label: describing
        ? `${describing.displayName.toLowerCase()}, ${describing.description.replace(/\.$/, '')}`
        : null,
      // A named family the user picked is a statement of intent, so it is
      // asserted. A measured label is only as good as the classifier said.
      labelConfidence: named ? (measured?.labelConfidence ?? 0) : 1,
    },
    {
      prompt: text(body.prompt, 300),
      title: text(body.title, 120),
      language: lyrics ? language : null,
    },
  );

  const generation: GenerationRequest = {
    caption,
    lyrics,
    language: lyrics ? language : 'unknown',
    durationSec,
    // Which cached track answers if live generation fails. Prefer what the user
    // chose, then what was measured; an unnamed measurement has no cache to
    // fall back to, and saying so beats serving an unrelated groove.
    rhythmSlug: family?.slug ?? named?.slug ?? '',
  };

  const live = createZeroGpuBackend({
    spaceUrl: process.env['MIXZEN_SPACE_URL'],
    token: process.env['HF_TOKEN'],
  });
  const cache = createCacheBackend();

  // Demo mode puts the cache first: in a room with no usable network, waiting
  // out the live layer's budget before every single track is the failure this
  // switch exists to prevent.
  const backends = process.env['MIXZEN_DEMO_MODE'] === '1' ? [cache, live] : [live, cache];

  try {
    const track = await generateLayered(generation, backends);
    return reply(request, track);
  } catch (cause) {
    if (cause instanceof GenerationUnavailable) {
      // The one refusal the mobile client repeats word for word, because
      // `attempted` is what separates a spent quota from a dead network. It is
      // unreadable to a browser without the CORS header, same as any other.
      return reply(request, { error: 'No generator answered.', attempted: cause.attempted }, 503);
    }
    throw cause;
  }
}
