import { randomUUID } from 'node:crypto';
import { mkdir, writeFile } from 'node:fs/promises';
import { join } from 'node:path';

import type Anthropic from '@anthropic-ai/sdk';
import { feltPulsesPerBar } from '@repo/core/meter.ts';
import { z } from 'zod';

import { askClaude } from '../claude.ts';
import { DRUM_SOUNDS, encodeWav, renderScore, stepsPerBar, VOICES } from './synth.ts';
import type { GeneratedTrack, GenerationRequest, MusicBackend } from './types.ts';

/**
 * Live generation through the Anthropic API: Claude composes the song as a
 * score, and this app's synthesizer (synth.ts) plays it into a WAV.
 *
 * Instrumental by necessity. Claude writes notes, not sound, and nothing in
 * the synthesizer can sing; lyrics shape the lead melody's phrasing only, and
 * the track's provenance says so.
 */

export const ScoreSchema = z.object({
  title: z.string(),
  swing: z.number(),
  instruments: z.object({ bass: z.enum(VOICES), chords: z.enum(VOICES), lead: z.enum(VOICES) }),
  sections: z.array(
    z.object({
      name: z.string(),
      bars: z.number().int(),
      drums: z.array(z.object({ sound: z.enum(DRUM_SOUNDS), pattern: z.string() })),
      bass: z.array(z.string()),
      chords: z.array(z.string()),
      lead: z.array(z.string()),
    }),
  ),
  form: z.array(z.string()),
});

/** Room for adaptive thinking plus a long score; streamed, so no timeout risk. */
const MAX_TOKENS = 32_000;

const SYSTEM = `You are the composer inside a music studio app. You write each song as a compact score, and the app's own synthesizer plays it. There is no singer: every song is instrumental. When lyrics are given, write the lead melody the way a singer would phrase them, and let the arrangement carry the style.

Notation
- A bar has a fixed number of steps, given in the request. Step 0 is the downbeat.
- Drum lines: one character per step. X = accented hit, x = normal hit, o = ghost note, . = rest. A pattern may be one bar long or several bars long (a two-bar clave, for example); it loops for the whole section.
- Bass, chords and lead: each string is one bar. Events are separated by spaces, each written step:pitches:length. Pitches are note names with octave (A2, C#4, Bb3), joined with + for a chord (A3+C4+E4). Length is in steps. An optional fourth field sets velocity from 0.1 to 1 (default 0.8), for example 4:E4:2:0.5. An empty string is a silent bar. The list of bars loops for the whole section.
- Sections each have a name, a length in bars, drum lines and the three parts. "form" lists section names in play order; a section can appear more than once.
- swing: 0 for straight time, up to 0.33 to delay every second step for a shuffle. Use 0 in 6/8, 9/8 and 12/8.

Instruments (choose one each for bass, chords and lead): sub_bass (deep sine), synth_bass, pluck_bass (plucked string bass), log_drum (amapiano's pitched log drum, as the bass), keys (electric piano), pad, strings, organ, guitar (plucked), marimba, bell (metallophone, for gamelan), flute, reed (accordion or harmonica), synth_lead.
Drum sounds: kick, snare, rim, clap, hat, open_hat, shaker, tom_low, tom_high, conga_low, conga_high, talking_drum, tabla_low, tabla_high, cowbell, agogo, clave, woodblock.

Write music a player from the tradition would recognise. Put accents where the rhythm family puts them: the son clave's 3-2 pattern, the reggae one-drop's kick and snare together on beat three, the amapiano log drum carrying the bass, teental's sixteen-beat cycle with its sam on beat one. Give the sections different jobs (an opening, a main groove, a lift or chorus, a break, an ending), lock the bass to the kick, voice chords between C3 and C5, and keep the lead between C4 and C6 in phrases that breathe. Keep each part's loop to between one and four bars.`;

function composePrompt(request: GenerationRequest, bpm: number, steps: number, bars: number): string {
  const meter = request.meter ?? '4/4';
  const beats = feltPulsesPerBar(meter);
  const lyrics = request.lyrics.trim();
  return [
    `Style and brief: ${request.caption}`,
    `Tempo: ${Math.round(bpm)} beats per minute. Meter: ${meter}, felt as ${beats} beats per bar; each bar has ${steps} steps (${steps / beats} per beat).`,
    `Length: ${Math.round(request.durationSec)} seconds, which is ${bars} bars. Make the form add up to ${bars} bars.`,
    lyrics === '' ? 'No lyrics: an instrumental from the start.' : `Lyrics, for the lead melody's phrasing only (nothing is sung):\n${lyrics.slice(0, 2000)}`,
  ].join('\n\n');
}

export interface ClaudeBackendOptions {
  /** Injected in tests; otherwise the SDK reads ANTHROPIC_API_KEY. */
  client?: Anthropic;
  /** Where public/ is; generated songs go to public/generated/. */
  publicDir?: string;
}

export function createClaudeBackend(options: ClaudeBackendOptions = {}): MusicBackend {
  return {
    name: 'claude',

    async generate(request: GenerationRequest, signal: AbortSignal): Promise<GeneratedTrack> {
      const meter = request.meter ?? '4/4';
      const bpm = request.tempoBpm !== undefined && request.tempoBpm > 0 ? request.tempoBpm : 100;
      const steps = stepsPerBar(meter);
      const bars = Math.ceil(request.durationSec / ((feltPulsesPerBar(meter) * 60) / bpm));

      const answer = await askClaude(
        ScoreSchema,
        { system: SYSTEM, prompt: composePrompt(request, bpm, steps, bars), maxTokens: MAX_TOKENS, effort: 'low' },
        { client: options.client, signal },
      );
      console.info(`[songs] Claude (${answer.model}) wrote the score for $${answer.costUsd.toFixed(3)}`);

      // The tempo and meter are the request's, not the model's: the video's
      // beat grid is cut from the song's recorded tempo, so the two must agree.
      const audio = renderScore({ ...answer.value, bpm, meter }, request.durationSec);
      const directory = join(options.publicDir ?? join(process.cwd(), 'public'), 'generated');
      await mkdir(directory, { recursive: true });
      const name = `${randomUUID()}.wav`;
      await writeFile(join(directory, name), encodeWav(audio));

      return {
        audioUrl: `/generated/${name}`,
        durationSec: request.durationSec,
        provenance: {
          layer: 'live',
          backend: 'claude',
          generatedAt: new Date().toISOString(),
          caption: request.caption,
          model: `Claude (${answer.model}) writing the score, played by this app's synthesizer — instrumental, no vocals`,
        },
      };
    },
  };
}
