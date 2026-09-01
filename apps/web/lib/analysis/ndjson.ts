import type { AnalysisEvent, AnalysisStage } from './types.ts';

/**
 * Reading the analyser's NDJSON stream.
 *
 * Its own file because the byte-level details are where this breaks and the
 * failures are quiet ones: a JSON object arrives split across two network
 * chunks, or a chunk boundary lands in the middle of a multi-byte character and
 * a rhythm called "Batá" comes out as "Bat<?>". Both produce a plausible-looking
 * stream that is wrong, so both are worth a test each.
 *
 * The events are delivered as they arrive rather than collected. Analysis takes
 * around twenty seconds, and the whole reason it reports in stages is that the
 * page can show tempo at ten seconds instead of nothing at all until the end.
 */

const STAGES: ReadonlySet<string> = new Set<AnalysisStage>([
  'decoded',
  'beats',
  'groove',
  'done',
  'error',
]);

/** Enough of a bad line to recognise it, not so much that it floods a log. */
const EXCERPT_CHARS = 120;

/**
 * Yield one parsed value per line.
 *
 * Kept separate from the narrowing below so the buffering can be tested against
 * awkward chunk boundaries without also asserting anything about rhythm.
 */
export async function* readNdjson(stream: ReadableStream<Uint8Array>): AsyncGenerator<unknown> {
  const reader = stream.getReader();
  // {stream: true} is load-bearing: decoding each chunk on its own turns a
  // character split across the boundary into two replacement characters, and
  // nothing downstream can tell that happened.
  const decoder = new TextDecoder('utf-8');
  let buffer = '';

  try {
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;

      buffer += decoder.decode(value, { stream: true });

      for (;;) {
        const newline = buffer.indexOf('\n');
        if (newline === -1) break;

        const line = buffer.slice(0, newline);
        buffer = buffer.slice(newline + 1);

        const parsed = toValue(line);
        if (parsed !== BLANK) yield parsed;
      }
    }

    // Flushes any bytes the decoder was holding back, and takes the last line
    // when the analyser ended the stream without a trailing newline.
    buffer += decoder.decode();

    const last = toValue(buffer);
    if (last !== BLANK) yield last;
  } finally {
    // Abandoning the loop early — a `break`, an abort, a throw downstream —
    // must also tear down the response body, or the request stays open behind
    // us for as long as the analyser feels like writing to it.
    await reader.cancel().catch(() => undefined);
  }
}

/** Yield each line as an event, refusing anything that is not one. */
export async function* readAnalysisEvents(
  stream: ReadableStream<Uint8Array>,
): AsyncGenerator<AnalysisEvent> {
  for await (const value of readNdjson(stream)) {
    yield asAnalysisEvent(value);
  }
}

/**
 * Narrow one parsed line to an event.
 *
 * This checks the discriminant and the fields the caller branches on, and no
 * more. It is not validation: a `beats` event with a tempo of "fast" passes
 * here. Claiming otherwise would mean re-implementing core's schema in a second
 * place, where the two could disagree without anyone noticing.
 */
export function asAnalysisEvent(value: unknown): AnalysisEvent {
  if (!isObject(value)) {
    const sent = excerpt(JSON.stringify(value) ?? String(value));
    throw new Error(`the analyser sent ${sent} where an event was expected`);
  }

  const stage = value['stage'];

  if (typeof stage !== 'string' || !STAGES.has(stage)) {
    throw new Error(`the analyser sent an event with an unknown stage: ${excerpt(String(stage))}`);
  }

  // The two terminal stages end the run, so a field missing from either is the
  // difference between a result and a confusing crash somewhere else.
  if (stage === 'done' && !(isObject(value['profile']) && isObject(value['measurement']))) {
    throw new Error('the analyser finished without sending a profile and a measurement');
  }
  if (stage === 'error' && !(isText(value['code']) && isText(value['message']))) {
    throw new Error('the analyser reported a failure without saying what it was');
  }

  return value as unknown as AnalysisEvent;
}

/** Returned for a line with nothing on it, which is not an error. */
const BLANK = Symbol('blank line');

function toValue(raw: string): unknown {
  // \r\n as well as \n, because the analyser may be behind a proxy that
  // rewrites line endings and this is not worth a support question.
  const line = raw.endsWith('\r') ? raw.slice(0, -1) : raw;
  if (line.trim() === '') return BLANK;

  try {
    return JSON.parse(line) as unknown;
  } catch {
    throw new Error(`the analyser sent a line that is not JSON: ${excerpt(line)}`);
  }
}

function isObject(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function isText(value: unknown): boolean {
  return typeof value === 'string' && value !== '';
}

function excerpt(text: string): string {
  return text.length > EXCERPT_CHARS ? `${text.slice(0, EXCERPT_CHARS)}...` : text;
}
