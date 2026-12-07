import { mkdtemp, readFile, rm, stat } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import type Anthropic from '@anthropic-ai/sdk';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';

import { askClaude, costUsd, maxCostUsd, NOT_CONFIGURED } from '../claude.ts';
import { createClaudeBackend, ScoreSchema } from './claude-music.ts';
import { SAMPLE_RATE } from './synth.ts';
import type { GenerationRequest } from './types.ts';

/**
 * The Anthropic API is never called here: a fake client answers the one
 * method the app uses, so these tests cost nothing and need no key.
 */

interface Sent {
  params: Record<string, unknown>;
}

function fakeClient(answer: Record<string, unknown>, sent: Sent[] = []): Anthropic {
  return {
    beta: {
      messages: {
        stream: (params: Record<string, unknown>) => {
          sent.push({ params });
          return { finalMessage: async () => answer };
        },
      },
    },
  } as unknown as Anthropic;
}

const SCORE = {
  title: 'Test groove',
  swing: 0,
  instruments: { bass: 'sub_bass', chords: 'keys', lead: 'marimba' },
  sections: [
    {
      name: 'groove',
      bars: 2,
      drums: [{ sound: 'kick', pattern: 'x...x...x...x...' }],
      bass: ['0:A1:4 8:E2:4'],
      chords: ['0:A3+C4+E4:16'],
      lead: ['0:E5:4 4:C5:4'],
    },
  ],
  form: ['groove'],
};

function answer(overrides: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    model: 'claude-opus-5-5',
    stop_reason: 'end_turn',
    stop_details: null,
    parsed_output: SCORE,
    usage: { input_tokens: 2_000, output_tokens: 3_000 },
    content: [],
    ...overrides,
  };
}

const REQUEST: GenerationRequest = {
  caption: 'son clave / salsa, 3-2 clave, piano montuno',
  lyrics: '',
  language: 'unknown',
  durationSec: 4,
  rhythmSlug: 'son-clave',
  tempoBpm: 96,
  meter: '4/4',
};

let publicDir: string;

beforeEach(async () => {
  publicDir = await mkdtemp(join(tmpdir(), 'mixzen-claude-'));
});

afterEach(async () => {
  await rm(publicDir, { recursive: true, force: true });
});

describe('asking Claude for a score', () => {
  it('asks the default model once, with structured output and refusal fallbacks', async () => {
    const sent: Sent[] = [];
    await createClaudeBackend({ client: fakeClient(answer(), sent), publicDir }).generate(
      REQUEST,
      new AbortController().signal,
    );

    expect(sent).toHaveLength(1);
    const params = sent[0]!.params;
    expect(params['model']).toBe('claude-opus-5-5');
    expect(params['fallbacks']).toBe('default');
    expect(params['betas']).toEqual(['server-side-fallback-2026-07-01']);
    const output = params['output_config'] as { effort: string; format: { type: string } };
    expect(output.effort).toBe('low');
    expect(output.format.type).toBe('json_schema');
  });

  it('tells Claude the tempo, the steps in a bar and how many bars to fill', async () => {
    const sent: Sent[] = [];
    await createClaudeBackend({ client: fakeClient(answer(), sent), publicDir }).generate(
      REQUEST,
      new AbortController().signal,
    );

    const prompt = (sent[0]!.params['messages'] as Array<{ content: string }>)[0]!.content;
    expect(prompt).toContain('96 beats per minute');
    expect(prompt).toContain('16 steps');
    // 4 seconds at 96 bpm in 4/4 is 1.6 bars, so 2.
    expect(prompt).toContain('2 bars');
  });
});

describe('the composed track', () => {
  it('is a WAV this app serves, exactly as long as asked, and says it has no vocals', async () => {
    const track = await createClaudeBackend({ client: fakeClient(answer()), publicDir }).generate(
      REQUEST,
      new AbortController().signal,
    );

    expect(track.audioUrl).toMatch(/^\/generated\/[0-9a-f-]+\.wav$/);
    const file = join(publicDir, track.audioUrl);
    const wav = await readFile(file);
    expect(wav.toString('ascii', 0, 4)).toBe('RIFF');
    expect(wav.readUInt32LE(40)).toBe(4 * SAMPLE_RATE * 2 * 2);
    expect(track.provenance.layer).toBe('live');
    expect(track.provenance.backend).toBe('claude');
    expect(track.provenance.model).toContain('no vocals');
  });

  it('turns a refusal into a reason, and writes nothing', async () => {
    const refused = answer({ stop_reason: 'refusal', parsed_output: null, stop_details: { explanation: 'policy' } });
    const attempt = createClaudeBackend({ client: fakeClient(refused), publicDir }).generate(
      REQUEST,
      new AbortController().signal,
    );

    await expect(attempt).rejects.toThrow(/declined/);
    await expect(stat(join(publicDir, 'generated'))).rejects.toThrow();
  });
});

describe('the Claude client', () => {
  const saved = { key: process.env['ANTHROPIC_API_KEY'], token: process.env['ANTHROPIC_AUTH_TOKEN'] };

  afterEach(() => {
    for (const [name, value] of [['ANTHROPIC_API_KEY', saved.key], ['ANTHROPIC_AUTH_TOKEN', saved.token]] as const) {
      if (value === undefined) delete process.env[name];
      else process.env[name] = value;
    }
  });

  it('says plainly that no key is configured, without calling anything', async () => {
    delete process.env['ANTHROPIC_API_KEY'];
    delete process.env['ANTHROPIC_AUTH_TOKEN'];
    await expect(
      askClaude(ScoreSchema, { system: 's', prompt: 'p', maxTokens: 10, effort: 'low' }),
    ).rejects.toThrow(NOT_CONFIGURED);
  });

  it('refuses a truncated answer rather than playing half a score', async () => {
    const cut = fakeClient(answer({ stop_reason: 'max_tokens', parsed_output: null }));
    await expect(
      askClaude(ScoreSchema, { system: 's', prompt: 'p', maxTokens: 10, effort: 'low' }, { client: cut }),
    ).rejects.toThrow(/ran out of room/);
  });

  it('prices tokens at the published rates', () => {
    expect(costUsd({ input_tokens: 2_000, output_tokens: 3_000 })).toBeCloseTo(0.068, 6);
    expect(maxCostUsd(40_000, 4_000)).toBe(0.82);
  });
});
