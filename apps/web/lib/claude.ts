import Anthropic from '@anthropic-ai/sdk';
import { betaZodOutputFormat } from '@anthropic-ai/sdk/helpers/beta/zod';
import type { z } from 'zod';

/**
 * The one way this app talks to Claude: a single structured request, answered
 * with JSON that matches a schema, and its cost.
 *
 * Used by the composer (lib/generation/claude-music.ts) and the video scene
 * designer (lib/video/claude-scenes.ts). SERVER ONLY: the key is read from the
 * environment by the SDK and never leaves this process.
 */

export const CLAUDE_MODEL = 'claude-opus-5-5';

/**
 * Anthropic's published prices for CLAUDE_MODEL, USD per million tokens
 * (https://platform.claude.com/docs/en/about-claude/pricing, checked 2026-12-07).
 * shortcut: a request answered by the server-side fallback model is costed at
 * these rates too; update if the fallback's rates ever matter.
 */
export const PRICE_PER_MTOK = { input: 4, output: 20 } as const;
export const PRICING_URL = 'https://platform.claude.com/docs/en/about-claude/pricing';
export const PRICING_CHECKED_ON = '2026-12-07';

export const NOT_CONFIGURED =
  'Claude is not configured on this server: ANTHROPIC_API_KEY is not set in apps/web/.env.local.';

/**
 * Whether a credential is set. shortcut: reads the two environment variables
 * only; an `ant auth login` profile also works with the SDK but is not
 * detected here, so this app asks for ANTHROPIC_API_KEY.
 */
export function claudeConfigured(env: Readonly<Record<string, string | undefined>> = process.env): boolean {
  return Boolean(env['ANTHROPIC_API_KEY']?.trim() || env['ANTHROPIC_AUTH_TOKEN']?.trim());
}

/** The most a request can cost: every output token used, plus its input. */
export function maxCostUsd(maxTokens: number, inputTokens: number): number {
  return Math.ceil((maxTokens * PRICE_PER_MTOK.output + inputTokens * PRICE_PER_MTOK.input) / 1e4) / 100;
}

export interface Usage {
  input_tokens: number;
  output_tokens: number;
  cache_creation_input_tokens?: number | null;
  cache_read_input_tokens?: number | null;
}

export function costUsd(usage: Usage): number {
  const input =
    usage.input_tokens + (usage.cache_creation_input_tokens ?? 0) + (usage.cache_read_input_tokens ?? 0);
  return (input * PRICE_PER_MTOK.input + usage.output_tokens * PRICE_PER_MTOK.output) / 1e6;
}

export interface ClaudeRequest {
  system: string;
  prompt: string;
  maxTokens: number;
  effort: 'low' | 'medium' | 'high';
}

export interface ClaudeAnswer<T> {
  value: T;
  costUsd: number;
  /** The model that actually answered: CLAUDE_MODEL, or the fallback after a refusal. */
  model: string;
}

/**
 * Ask once, for JSON matching `schema`. Streams, so a long answer never meets
 * an HTTP timeout. Refusals, truncation and a malformed answer all throw with
 * a sentence a person can read; the SDK retries what is worth retrying.
 */
export async function askClaude<T>(
  schema: z.ZodType<T>,
  request: ClaudeRequest,
  options: { client?: Anthropic; signal?: AbortSignal } = {},
): Promise<ClaudeAnswer<T>> {
  if (!options.client && !claudeConfigured()) throw new Error(NOT_CONFIGURED);
  const client = options.client ?? new Anthropic();

  const stream = client.beta.messages.stream(
    {
      model: CLAUDE_MODEL,
      max_tokens: request.maxTokens,
      // On a policy decline, the API re-runs the request on a fallback model
      // inside the same call instead of returning nothing.
      betas: ['server-side-fallback-2026-07-01'],
      fallbacks: 'default',
      output_config: { effort: request.effort, format: betaZodOutputFormat(schema) },
      system: request.system,
      messages: [{ role: 'user', content: request.prompt }],
    },
    { signal: options.signal },
  );
  const message = await stream.finalMessage();

  if (message.stop_reason === 'refusal') {
    const why = message.stop_details?.explanation;
    throw new Error(`Claude declined this request${why ? `: ${why}` : '.'}`);
  }
  if (message.stop_reason === 'max_tokens') {
    throw new Error('Claude ran out of room before finishing its answer.');
  }
  if (message.parsed_output === null || message.parsed_output === undefined) {
    throw new Error('Claude answered, but not in the expected shape.');
  }
  return { value: message.parsed_output, costUsd: costUsd(message.usage), model: message.model };
}
