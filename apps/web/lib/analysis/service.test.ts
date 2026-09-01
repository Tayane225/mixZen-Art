import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { CLAP_EMBEDDING_DIM, GROOVE_FINGERPRINT_LENGTH } from '@repo/core/constants.ts';
import type { RhythmProfile } from '@repo/core/schemas.ts';

import { UPLOAD_FIELD, analyse, analyserBaseUrl, analyserStatus } from './service.ts';
import type { AnalysisEvent, Measurement } from './types.ts';
import { AnalysisRejected, AnalysisUnavailable } from './types.ts';

const PROFILE: RhythmProfile = {
  analyzerVersion: 'rhythm@1.1.0',
  tempoBpm: 124.4,
  tempoConfidence: 0.82,
  meter: '4/4',
  downbeatOffsetMs: 41.2,
  swingRatio: 0.5,
  syncopationIndex: 0.31,
  grooveFingerprint: Array.from({ length: GROOVE_FINGERPRINT_LENGTH }, () => 0.25),
  embedding: Array.from({ length: CLAP_EMBEDDING_DIM }, () => 0.01),
  label: 'amapiano',
  labelConfidence: 0.71,
  labelSource: 'zero_shot',
};

const MEASUREMENT: Measurement = {
  sourceDurationSec: 59.9,
  analyzedDurationSec: 30,
  excerpt: { startSec: 0, endSec: 30 },
  elapsedMs: 19_230,
  analyzerVersion: 'rhythm@1.1.0',
  cacheHit: false,
};

const DECODED = '{"stage":"decoded","sourceDurationSec":59.9,"excerpt":{"startSec":0,"endSec":30}}';
const BEATS =
  '{"stage":"beats","tempoBpm":124.4,"tempoConfidence":0.82,"meter":"4/4","pulsesPerBar":4,"meterMeasured":true}';
const DONE = JSON.stringify({ stage: 'done', profile: PROFILE, measurement: MEASUREMENT });

const fetchMock = vi.fn();

function upload(): File {
  return new File([new Uint8Array([0, 1, 2, 3])], 'demo.wav', { type: 'audio/wav' });
}

function ndjson(lines: readonly string[], status = 200): Response {
  return new Response(`${lines.join('\n')}\n`, {
    status,
    headers: { 'content-type': 'application/x-ndjson' },
  });
}

/** A refusal body: the analyser answering about itself, not streaming a result. */
function json(body: unknown, status: number): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'content-type': 'application/json' },
  });
}

/** A connection that was never made. undici's real shape for this. */
function refused(): Error {
  return Object.assign(new TypeError('fetch failed'), {
    cause: Object.assign(new Error('connect ECONNREFUSED 127.0.0.1:8001'), {
      code: 'ECONNREFUSED',
    }),
  });
}

beforeEach(() => {
  vi.stubGlobal('fetch', fetchMock);
});

afterEach(() => {
  fetchMock.mockReset();
  vi.unstubAllGlobals();
  vi.unstubAllEnvs();
});

describe('analyserBaseUrl', () => {
  it('defaults to the loopback address the analyser binds to', () => {
    expect(analyserBaseUrl()).toBe('http://127.0.0.1:8001');
  });

  it('honours RHYTHM_SERVICE_URL', () => {
    vi.stubEnv('RHYTHM_SERVICE_URL', 'http://10.0.0.4:9100');

    expect(analyserBaseUrl()).toBe('http://10.0.0.4:9100');
  });

  it('drops a trailing slash rather than requesting //readyz', () => {
    vi.stubEnv('RHYTHM_SERVICE_URL', 'http://10.0.0.4:9100/');

    expect(analyserBaseUrl()).toBe('http://10.0.0.4:9100');
  });
});

describe('analyserStatus', () => {
  it('reads a ready analyser', async () => {
    fetchMock.mockResolvedValue(
      new Response(
        JSON.stringify({
          status: 'ready',
          warmupElapsedSec: 74.8,
          warmupExpectedSec: 75,
          busy: false,
          lastAnalysisSec: 19.2,
          detail: null,
        }),
      ),
    );

    await expect(analyserStatus()).resolves.toEqual({
      reachable: true,
      state: 'ready',
      warmupElapsedSec: 74.8,
      warmupExpectedSec: 75,
      busy: false,
      lastAnalysisSec: 19.2,
    });
  });

  it('carries warmup progress through, so the page can show it', async () => {
    fetchMock.mockResolvedValue(
      new Response(JSON.stringify({ status: 'warming', warmupElapsedSec: 12.1, warmupExpectedSec: 75 })),
    );

    await expect(analyserStatus()).resolves.toMatchObject({
      state: 'warming',
      warmupElapsedSec: 12.1,
    });
  });

  it('asks the configured analyser for its readiness', async () => {
    vi.stubEnv('RHYTHM_SERVICE_URL', 'http://10.0.0.4:9100');
    fetchMock.mockResolvedValue(new Response(JSON.stringify({ status: 'ready' })));

    await analyserStatus();

    expect(fetchMock.mock.calls[0]?.[0]).toBe('http://10.0.0.4:9100/readyz');
  });

  it('answers down instead of throwing when nothing is listening', async () => {
    fetchMock.mockRejectedValue(refused());

    await expect(analyserStatus()).resolves.toMatchObject({ reachable: false, state: 'down' });
  });

  it('answers down instead of throwing when the probe times out', async () => {
    fetchMock.mockRejectedValue(new DOMException('The operation was aborted', 'TimeoutError'));

    await expect(analyserStatus()).resolves.toMatchObject({ reachable: false, state: 'down' });
  });

  it('says which address went unanswered, since that is the fix', async () => {
    fetchMock.mockRejectedValue(refused());

    await expect(analyserStatus()).resolves.toMatchObject({
      detail: expect.stringContaining('http://127.0.0.1:8001'),
    });
  });

  it('digs the real cause out from under undici’s "fetch failed"', async () => {
    fetchMock.mockRejectedValue(refused());

    await expect(analyserStatus()).resolves.toMatchObject({
      detail: expect.stringContaining('ECONNREFUSED'),
    });
  });

  it('reports a failed analyser as reachable, because it answered', async () => {
    fetchMock.mockResolvedValue(new Response('{"status":"failed","detail":"CLAP weights missing"}'));

    await expect(analyserStatus()).resolves.toEqual({
      reachable: true,
      state: 'failed',
      detail: 'CLAP weights missing',
    });
  });

  it('treats a non-200 readiness check as failed rather than down', async () => {
    fetchMock.mockResolvedValue(new Response('nope', { status: 500 }));

    await expect(analyserStatus()).resolves.toMatchObject({ reachable: true, state: 'failed' });
  });

  it('treats an unreadable body as failed rather than down', async () => {
    fetchMock.mockResolvedValue(new Response('<html>502 Bad Gateway</html>'));

    await expect(analyserStatus()).resolves.toMatchObject({ reachable: true, state: 'failed' });
  });

  it('never reports down for a state it simply does not recognise', async () => {
    fetchMock.mockResolvedValue(new Response('{"status":"rebooting"}'));

    // `down` means we reached nothing at all. We reached this, and it spoke.
    await expect(analyserStatus()).resolves.toMatchObject({
      reachable: true,
      state: 'failed',
      detail: expect.stringContaining('rebooting'),
    });
  });
});

describe('analyse', () => {
  it('resolves with the profile and the measurement from the done event', async () => {
    fetchMock.mockResolvedValue(ndjson([DECODED, BEATS, DONE]));

    const result = await analyse(upload());

    expect(result.profile).toEqual(PROFILE);
    expect(result.measurement).toEqual(MEASUREMENT);
  });

  it('reports every stage as it lands, in order', async () => {
    fetchMock.mockResolvedValue(ndjson([DECODED, BEATS, DONE]));
    const seen: AnalysisEvent[] = [];

    await analyse(upload(), undefined, (event) => seen.push(event));

    expect(seen.map((event) => event.stage)).toEqual(['decoded', 'beats', 'done']);
  });

  it('posts the file to /analyze under the field the analyser reads', async () => {
    fetchMock.mockResolvedValue(ndjson([DONE]));

    await analyse(upload());

    const [url, init] = fetchMock.mock.calls[0] as [string, RequestInit];
    expect(url).toBe('http://127.0.0.1:8001/analyze');
    expect(init.method).toBe('POST');
    expect((init.body as FormData).get(UPLOAD_FIELD)).toBeInstanceOf(File);
  });

  it('keeps the filename, which is all the analyser has to guess a codec from', async () => {
    fetchMock.mockResolvedValue(ndjson([DONE]));

    await analyse(upload());

    const [, init] = fetchMock.mock.calls[0] as [string, RequestInit];
    expect(((init.body as FormData).get(UPLOAD_FIELD) as File).name).toBe('demo.wav');
  });

  it('rejects the file with the analyser’s own code when it is the problem', async () => {
    fetchMock.mockResolvedValue(
      ndjson([DECODED, '{"stage":"error","code":"too_long","message":"That file is 22 minutes."}']),
    );

    const attempt = analyse(upload());

    await expect(attempt).rejects.toBeInstanceOf(AnalysisRejected);
    await expect(attempt).rejects.toMatchObject({ code: 'too_long', message: 'That file is 22 minutes.' });
  });

  it('shows the error event to the caller before throwing it', async () => {
    fetchMock.mockResolvedValue(
      ndjson(['{"stage":"error","code":"no_beat_detected","message":"No pulse in that."}']),
    );
    const seen: AnalysisEvent[] = [];

    await analyse(upload(), undefined, (event) => seen.push(event)).catch(() => undefined);

    expect(seen).toHaveLength(1);
    expect(seen[0]).toMatchObject({ stage: 'error', code: 'no_beat_detected' });
  });

  it('blames the service, not the file, when nothing is listening', async () => {
    fetchMock.mockRejectedValue(refused());

    const attempt = analyse(upload());

    await expect(attempt).rejects.toBeInstanceOf(AnalysisUnavailable);
    await expect(attempt).rejects.toMatchObject({ state: 'down' });
  });

  it('reports a warming analyser as warming, not as broken', async () => {
    // Uploading during warm-up is the likeliest mishap in a live demo, and
    // "wait forty seconds" is nothing like the remedy for a broken analyser.
    fetchMock.mockResolvedValue(
      json({ status: 'warming', warmupElapsedSec: 20, warmupExpectedSec: 75 }, 503),
    );

    const attempt = analyse(upload());

    await expect(attempt).rejects.toMatchObject({ state: 'warming' });
    await expect(attempt).rejects.toThrow(/55s to go/);
  });

  it('reports a failed start with the reason the analyser gave', async () => {
    fetchMock.mockResolvedValue(json({ status: 'failed', detail: 'taxonomy.json missing' }, 503));

    const attempt = analyse(upload());

    await expect(attempt).rejects.toMatchObject({ state: 'failed' });
    await expect(attempt).rejects.toThrow(/taxonomy\.json missing/);
  });

  it('reports a busy analyser as busy, with how long to wait', async () => {
    fetchMock.mockResolvedValue(json({ status: 'busy', retryAfterSec: 12 }, 429));

    const attempt = analyse(upload());

    await expect(attempt).rejects.toMatchObject({ state: 'busy' });
    await expect(attempt).rejects.toThrow(/about 12s/);
  });

  it('still blames the service on a refusal it cannot parse', async () => {
    fetchMock.mockResolvedValue(ndjson(['not json at all'], 500));

    const attempt = analyse(upload());

    await expect(attempt).rejects.toBeInstanceOf(AnalysisUnavailable);
    await expect(attempt).rejects.toMatchObject({ state: 'failed' });
  });

  it('blames the service when a line in the stream is not JSON', async () => {
    fetchMock.mockResolvedValue(ndjson([DECODED, 'Traceback (most recent call last):']));

    await expect(analyse(upload())).rejects.toBeInstanceOf(AnalysisUnavailable);
  });

  it('refuses to return a partial result when the stream stops early', async () => {
    // Tempo and groove arrived; the name never did. There is no honest way to
    // answer with most of a measurement, so this fails instead.
    fetchMock.mockResolvedValue(ndjson([DECODED, BEATS]));

    const attempt = analyse(upload());

    await expect(attempt).rejects.toBeInstanceOf(AnalysisUnavailable);
    await expect(attempt).rejects.toThrow(/without a result/);
  });

  it('stops reading once the result has arrived', async () => {
    const cancel = vi.fn();
    // Never closed. If analyse waited for the end of a stream the contract says
    // is already finished, this test would hang rather than fail.
    const body = new ReadableStream<Uint8Array>({
      start(controller) {
        controller.enqueue(new TextEncoder().encode(`${DECODED}\n${DONE}\n`));
      },
      cancel,
    });
    fetchMock.mockResolvedValue(new Response(body));

    await analyse(upload());

    expect(cancel).toHaveBeenCalled();
  });

  it('passes the caller’s signal to the request', async () => {
    fetchMock.mockResolvedValue(ndjson([DONE]));
    const controller = new AbortController();

    await analyse(upload(), controller.signal);

    const [, init] = fetchMock.mock.calls[0] as [string, RequestInit];
    expect(init.signal).toBe(controller.signal);
  });

  it('does not call the analyser down when the caller was the one who gave up', async () => {
    const controller = new AbortController();
    controller.abort();
    fetchMock.mockRejectedValue(new DOMException('This operation was aborted', 'AbortError'));

    const error: unknown = await analyse(upload(), controller.signal).catch((cause: unknown) => cause);

    expect(error).not.toBeInstanceOf(AnalysisUnavailable);
    expect(error).toBeInstanceOf(DOMException);
  });
});
