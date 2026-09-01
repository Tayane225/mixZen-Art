import { describe, expect, it, vi } from 'vitest';

import { asAnalysisEvent, readAnalysisEvents, readNdjson } from './ndjson.ts';

/**
 * The lines are copied from the wire contract rather than invented, so a test
 * that passes says something about the analyser's real output and not about
 * whatever this file happens to emit.
 */
const DECODED = '{"stage":"decoded","sourceDurationSec":59.9,"excerpt":{"startSec":0.0,"endSec":30.0}}';
const BEATS =
  '{"stage":"beats","tempoBpm":124.4,"tempoConfidence":0.82,"meter":"4/4","pulsesPerBar":4,"meterMeasured":true}';

function streamOf(chunks: readonly (string | Uint8Array)[]): ReadableStream<Uint8Array> {
  const encoder = new TextEncoder();

  return new ReadableStream<Uint8Array>({
    start(controller) {
      for (const chunk of chunks) {
        controller.enqueue(typeof chunk === 'string' ? encoder.encode(chunk) : chunk);
      }
      controller.close();
    },
  });
}

/** Split on BYTES, not characters — that is the boundary that breaks things. */
function byteChunks(text: string, size: number): Uint8Array[] {
  const bytes = new TextEncoder().encode(text);
  const chunks: Uint8Array[] = [];

  for (let at = 0; at < bytes.length; at += size) chunks.push(bytes.slice(at, at + size));

  return chunks;
}

async function collect<T>(source: AsyncGenerator<T>): Promise<T[]> {
  const items: T[] = [];
  for await (const item of source) items.push(item);
  return items;
}

describe('readNdjson', () => {
  it('yields one value per line', async () => {
    const values = await collect(readNdjson(streamOf([`${DECODED}\n${BEATS}\n`])));

    expect(values).toHaveLength(2);
    expect(values[0]).toMatchObject({ stage: 'decoded', sourceDurationSec: 59.9 });
    expect(values[1]).toMatchObject({ stage: 'beats', tempoBpm: 124.4 });
  });

  it('reassembles an object split across two chunks', async () => {
    const values = await collect(
      readNdjson(streamOf([DECODED.slice(0, 37), `${DECODED.slice(37)}\n`])),
    );

    expect(values[0]).toMatchObject({ excerpt: { startSec: 0, endSec: 30 } });
  });

  it('reads a final line that arrived with no trailing newline', async () => {
    const values = await collect(readNdjson(streamOf([`${DECODED}\n`, BEATS])));

    expect(values).toHaveLength(2);
    expect(values[1]).toMatchObject({ stage: 'beats' });
  });

  it('skips blank lines instead of failing on them', async () => {
    const values = await collect(readNdjson(streamOf([`\n${DECODED}\n\n   \n${BEATS}\n\n`])));

    expect(values).toHaveLength(2);
  });

  it('reads lines terminated with \\r\\n', async () => {
    const values = await collect(readNdjson(streamOf([`${DECODED}\r\n${BEATS}\r\n`])));

    expect(values).toHaveLength(2);
    expect(values[1]).toMatchObject({ meter: '4/4' });
  });

  it('keeps a character whose bytes straddle a chunk boundary intact', async () => {
    const line = `{"stage":"error","code":"unsupported_codec","message":"could not read Batá 🥁"}\n`;
    const bytes = new TextEncoder().encode(line);
    // Two bytes into a four-byte character: decoding either chunk on its own
    // would produce replacement characters and lose the drum entirely.
    const at = new TextEncoder().encode(line.slice(0, line.indexOf('🥁'))).length + 2;

    const values = await collect(readNdjson(streamOf([bytes.slice(0, at), bytes.slice(at)])));

    expect(values[0]).toMatchObject({ message: 'could not read Batá 🥁' });
  });

  it('survives the stream being delivered one byte at a time', async () => {
    const values = await collect(
      readNdjson(streamOf(byteChunks(`${DECODED}\n${BEATS}\n`, 1))),
    );

    expect(values).toHaveLength(2);
    expect(values[1]).toMatchObject({ tempoConfidence: 0.82 });
  });

  it('copes with a chunk boundary that lands exactly on the newline', async () => {
    const values = await collect(readNdjson(streamOf([`${DECODED}\n`, `${BEATS}\n`])));

    expect(values).toHaveLength(2);
  });

  it('names the line it could not parse', async () => {
    const broken = readNdjson(streamOf(['{"stage":"beats", tempo}\n']));

    await expect(collect(broken)).rejects.toThrow(/not JSON: \{"stage":"beats", tempo\}/);
  });

  it('fails on a truncated last line rather than dropping it', async () => {
    const cut = readNdjson(streamOf([`${DECODED}\n{"stage":"do`]));

    await expect(collect(cut)).rejects.toThrow(/not JSON/);
  });

  it('delivers the lines it read before the one that broke', async () => {
    const values = readNdjson(streamOf([`${DECODED}\n`, 'half a line\n']));

    await expect(values.next()).resolves.toMatchObject({ value: { stage: 'decoded' } });
    await expect(values.next()).rejects.toThrow(/not JSON/);
  });

  it('tears down the body when the consumer stops reading early', async () => {
    const cancel = vi.fn();
    // Deliberately left open: the only way out is the consumer giving up, which
    // has to cancel the request rather than leaving it running.
    const stream = new ReadableStream<Uint8Array>({
      start(controller) {
        controller.enqueue(new TextEncoder().encode(`${DECODED}\n${BEATS}\n`));
      },
      cancel,
    });

    const values = readNdjson(stream);
    await values.next();
    await values.return(undefined);

    expect(cancel).toHaveBeenCalled();
  });
});

describe('readAnalysisEvents', () => {
  it('reads a full run in order', async () => {
    const done = JSON.stringify({
      stage: 'done',
      profile: { tempoBpm: 124.4 },
      measurement: { elapsedMs: 19230 },
    });

    const events = await collect(readAnalysisEvents(streamOf([`${DECODED}\n${BEATS}\n${done}\n`])));

    expect(events.map((event) => event.stage)).toEqual(['decoded', 'beats', 'done']);
  });

  it('passes a terminal error through as an event rather than throwing', async () => {
    const line = '{"stage":"error","code":"too_long","message":"That file is over ten minutes."}';

    const events = await collect(readAnalysisEvents(streamOf([line])));

    expect(events[0]).toMatchObject({ stage: 'error', code: 'too_long' });
  });
});

describe('asAnalysisEvent', () => {
  it('refuses a stage it does not know', () => {
    expect(() => asAnalysisEvent({ stage: 'nearly-there' })).toThrow(
      /unknown stage: nearly-there/,
    );
  });

  it('refuses a line that is not an object at all', () => {
    expect(() => asAnalysisEvent([1, 2, 3])).toThrow(/where an event was expected/);
    expect(() => asAnalysisEvent(42)).toThrow(/where an event was expected/);
    expect(() => asAnalysisEvent(null)).toThrow(/where an event was expected/);
  });

  it('refuses a done event carrying no profile, rather than an empty result', () => {
    expect(() => asAnalysisEvent({ stage: 'done', measurement: {} })).toThrow(
      /without sending a profile/,
    );
  });

  it('refuses an error event that does not say what failed', () => {
    expect(() => asAnalysisEvent({ stage: 'error', code: 'too_long' })).toThrow(
      /without saying what it was/,
    );
  });

  it('accepts the events the contract describes', () => {
    expect(asAnalysisEvent(JSON.parse(BEATS)).stage).toBe('beats');
    expect(asAnalysisEvent({ stage: 'groove', grooveFingerprint: [] }).stage).toBe('groove');
  });
});
