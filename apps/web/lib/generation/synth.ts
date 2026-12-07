import { feltPulsesPerBar } from '@repo/core/meter.ts';
import type { Meter } from '@repo/core/schemas.ts';

/**
 * Plays a score into audio. Claude writes the score (claude-music.ts); this
 * turns it into samples on this machine, with no model and no network.
 *
 * Deliberately small: oscillators, wavetables, Karplus-Strong plucks, struck
 * partials and noise drums, one reverb and a soft limiter. It sounds like a
 * synthesizer playing the arrangement, because that is what it is. There are
 * no vocals: nothing here can sing.
 */

export const SAMPLE_RATE = 44_100;

export const DRUM_SOUNDS = [
  'kick', 'snare', 'rim', 'clap', 'hat', 'open_hat', 'shaker', 'tom_low', 'tom_high',
  'conga_low', 'conga_high', 'talking_drum', 'tabla_low', 'tabla_high', 'cowbell', 'agogo',
  'clave', 'woodblock',
] as const;
export type DrumSound = (typeof DRUM_SOUNDS)[number];

export const VOICES = [
  'sub_bass', 'synth_bass', 'pluck_bass', 'log_drum', 'keys', 'pad', 'strings', 'organ',
  'guitar', 'marimba', 'bell', 'flute', 'reed', 'synth_lead',
] as const;
export type Voice = (typeof VOICES)[number];

export interface Section {
  name: string;
  bars: number;
  drums: Array<{ sound: DrumSound; pattern: string }>;
  /** One string per bar, looping over the section. See parseLine for the notation. */
  bass: string[];
  chords: string[];
  lead: string[];
}

export interface Score {
  bpm: number;
  meter: Meter;
  /** 0 = straight; up to 0.5 of a step delays every second step. */
  swing: number;
  instruments: { bass: Voice; chords: Voice; lead: Voice };
  sections: Section[];
  /** Section names in play order; repeats allowed. */
  form: string[];
}

/** Steps per FELT pulse: sixteenths of the beat a listener taps. */
const STEPS_PER_PULSE: Readonly<Record<Meter, number>> = {
  '2/4': 4,
  '3/4': 4,
  '4/4': 4,
  '5/4': 4,
  '6/8': 6,
  '9/8': 6,
  '12/8': 6,
  '7/8': 2,
  '16-beat': 2,
};

export function stepsPerBar(meter: Meter): number {
  return feltPulsesPerBar(meter) * STEPS_PER_PULSE[meter];
}

const NOTE_INDEX: Readonly<Record<string, number>> = { c: 0, d: 2, e: 4, f: 5, g: 7, a: 9, b: 11 };

/** "A4" -> 69, "C#3" -> 49, "Bb2" -> 46. Null for anything else, or off the piano. */
export function midiOf(name: string): number | null {
  const match = /^([A-Ga-g])(#|b)?(-?\d)$/.exec(name.trim());
  if (!match) return null;
  const accidental = match[2] === '#' ? 1 : match[2] === 'b' ? -1 : 0;
  const midi = 12 * (Number(match[3]) + 1) + (NOTE_INDEX[match[1]!.toLowerCase()] ?? 0) + accidental;
  return midi >= 21 && midi <= 108 ? midi : null;
}

export interface NoteEvent {
  step: number;
  midis: number[];
  length: number;
  velocity: number;
}

const clamp = (value: number, low: number, high: number) => Math.min(high, Math.max(low, value));

/**
 * One bar of a part: events separated by spaces, each `step:pitches:length`
 * with an optional `:velocity`, pitches joined by `+` for a chord
 * ("0:A2:4 8:C3+E3+G3:8:0.6"). Anything unreadable is skipped, not guessed at:
 * this is a model's output, and a stray token must cost one note, not the song.
 */
export function parseLine(line: string, steps: number): NoteEvent[] {
  const events: NoteEvent[] = [];
  for (const token of line.trim().split(/\s+/)) {
    const [stepText, pitchText = '', lengthText = '1', velocityText] = token.split(':');
    const step = Number(stepText);
    if (!Number.isFinite(step) || step < 0 || step >= steps) continue;
    const midis = pitchText
      .split('+')
      .map(midiOf)
      .filter((midi): midi is number => midi !== null)
      .slice(0, 6);
    if (midis.length === 0) continue;
    const length = Number(lengthText);
    const velocity = velocityText === undefined ? 0.8 : Number(velocityText);
    events.push({
      step,
      midis,
      length: clamp(Number.isFinite(length) ? length : 1, 0.25, steps * 4),
      velocity: clamp(Number.isFinite(velocity) ? velocity : 0.8, 0.05, 1),
    });
  }
  return events;
}

const HIT: Readonly<Record<string, number>> = { X: 1, x: 0.75, o: 0.4 };

/** A drum line as one velocity per step (0 = rest); bar lines and spaces ignored. */
export function drumHits(pattern: string): number[] {
  return [...pattern.replace(/[\s|]/g, '')].map((char) => HIT[char] ?? 0);
}

// ---------------------------------------------------------------------------
// Sound sources
// ---------------------------------------------------------------------------

const TAU = Math.PI * 2;
const freqOf = (midi: number) => 440 * 2 ** ((midi - 69) / 12);
const samples = (seconds: number) => new Float32Array(Math.max(1, Math.ceil(seconds * SAMPLE_RATE)));

/** Deterministic noise, so the same score renders the same file. */
function prng(seed: number): () => number {
  let state = seed >>> 0;
  return () => {
    state = (state + 0x6d2b79f5) >>> 0;
    let t = state;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

/** Attack, exponential decay towards a sustain level while held, then a linear release. */
function envelope(out: Float32Array, attack: number, decay: number, sustain: number, held: number, release: number): void {
  const level = (t: number) => (t < attack ? t / attack : sustain + (1 - sustain) * Math.exp(-(t - attack) / decay));
  const atRelease = level(held);
  for (let i = 0; i < out.length; i++) {
    const t = i / SAMPLE_RATE;
    out[i]! *= t < held ? level(t) : atRelease * Math.max(0, 1 - (t - held) / release);
  }
}

const TABLE = 2048;
const tables = new Map<string, Float32Array>();

/** One band-limited cycle: harmonics only up to what stays below ~18 kHz. */
function wavetable(name: string, partials: (n: number) => number, freq: number): Float32Array {
  const limit = Math.max(1, Math.min(40, Math.floor(18_000 / freq)));
  const key = `${name}:${limit}`;
  const cached = tables.get(key);
  if (cached) return cached;
  const table = new Float32Array(TABLE + 1);
  for (let n = 1; n <= limit; n++) {
    const amplitude = partials(n);
    if (amplitude === 0) continue;
    for (let i = 0; i <= TABLE; i++) table[i]! += amplitude * Math.sin((TAU * n * i) / TABLE);
  }
  let peak = 0;
  for (const value of table) peak = Math.max(peak, Math.abs(value));
  if (peak > 0) for (let i = 0; i <= TABLE; i++) table[i]! /= peak;
  tables.set(key, table);
  return table;
}

interface Tone {
  partials: (n: number) => number;
  attack: number;
  decay: number;
  sustain: number;
  release: number;
  /** Cents for a second, detuned copy; 0 for one oscillator. */
  detune: number;
  /** Vibrato depth as a frequency ratio, at 5.5 Hz, after 150 ms. */
  vibrato: number;
}

function tone(name: string, spec: Tone, midi: number, held: number): Float32Array {
  const freq = freqOf(midi);
  const table = wavetable(name, spec.partials, freq);
  const out = samples(held + spec.release);
  const detunes = spec.detune > 0 ? [-spec.detune, spec.detune] : [0];
  for (const cents of detunes) {
    const increment = (freq * 2 ** (cents / 1200) * TABLE) / SAMPLE_RATE;
    let phase = cents > 0 ? TABLE / 3 : 0;
    for (let i = 0; i < out.length; i++) {
      const t = i / SAMPLE_RATE;
      const k = phase | 0;
      out[i]! += (table[k]! + (table[k + 1]! - table[k]!) * (phase - k)) / detunes.length;
      phase += increment * (spec.vibrato > 0 && t > 0.15 ? 1 + spec.vibrato * Math.sin(TAU * 5.5 * t) : 1);
      if (phase >= TABLE) phase -= TABLE;
    }
  }
  envelope(out, spec.attack, spec.decay, spec.sustain, held, spec.release);
  return out;
}

const saw = (n: number) => 1 / n;
const TONES: Partial<Record<Voice, Tone>> = {
  sub_bass: { partials: (n) => [1, 0.2, 0.06][n - 1] ?? 0, attack: 0.005, decay: 0.3, sustain: 0.85, release: 0.06, detune: 0, vibrato: 0 },
  synth_bass: { partials: (n) => (n <= 10 ? n ** -1.3 : 0), attack: 0.004, decay: 0.25, sustain: 0.55, release: 0.05, detune: 0, vibrato: 0 },
  pad: { partials: (n) => n ** -1.25, attack: 0.35, decay: 1, sustain: 0.8, release: 0.7, detune: 7, vibrato: 0 },
  strings: { partials: (n) => n ** -1.1, attack: 0.18, decay: 0.8, sustain: 0.85, release: 0.45, detune: 5, vibrato: 0.004 },
  // Drawbar-style: harmonics 1, 2, 3, 4, 6 and 8 (index = harmonic number).
  organ: { partials: (n) => [0, 1, 0.7, 0.45, 0.35, 0, 0.2, 0, 0.25][n] ?? 0, attack: 0.006, decay: 0.2, sustain: 1, release: 0.06, detune: 0, vibrato: 0 },
  reed: { partials: (n) => (n % 2 === 1 ? 1 / n : 0.08 / n), attack: 0.03, decay: 0.3, sustain: 0.9, release: 0.08, detune: 6, vibrato: 0.003 },
  synth_lead: { partials: (n) => (n <= 16 ? saw(n) : 0), attack: 0.01, decay: 0.3, sustain: 0.75, release: 0.1, detune: 4, vibrato: 0.005 },
  flute: { partials: (n) => [1, 0.25, 0.08][n - 1] ?? 0, attack: 0.07, decay: 0.5, sustain: 0.85, release: 0.1, detune: 0, vibrato: 0.006 },
};

/** Karplus-Strong: a noise burst in a delay line that filters itself into a string. */
function pluck(midi: number, held: number, brightness: number, ringSec: number, random: () => number): Float32Array {
  const freq = freqOf(midi);
  const period = Math.max(2, Math.round(SAMPLE_RATE / freq - 0.5));
  const line = new Float32Array(period).map(() => random() * 2 - 1);
  const loss = 0.001 ** (1 / (freq * ringSec));
  const release = 0.08;
  const out = samples(Math.min(held, ringSec) + release);
  let index = 0;
  for (let i = 0; i < out.length; i++) {
    const next = index + 1 === period ? 0 : index + 1;
    const value = line[index]!;
    line[index] = loss * (brightness * value + (1 - brightness) * 0.5 * (value + line[next]!));
    const t = i / SAMPLE_RATE;
    out[i] = value * (t < held ? 1 : Math.max(0, 1 - (t - held) / release));
    index = next;
  }
  return out;
}

/** Struck partials, each with its own decay: mallets, bells, the high tabla. */
function struck(freq: number, partials: ReadonlyArray<readonly [number, number, number]>, seconds: number): Float32Array {
  const out = samples(seconds);
  for (const [ratio, amplitude, decay] of partials) {
    const f = freq * ratio;
    if (f > 18_000) continue;
    for (let i = 0; i < out.length; i++) {
      const t = i / SAMPLE_RATE;
      out[i]! += amplitude * Math.exp(-t / decay) * Math.sin(TAU * f * t) * Math.min(1, t / 0.002);
    }
  }
  return out;
}

/** An electric piano: two-operator FM whose brightness fades as the note does. */
function keys(midi: number, held: number): Float32Array {
  const freq = freqOf(midi);
  const release = 0.12;
  const out = samples(held + release);
  for (let i = 0; i < out.length; i++) {
    const t = i / SAMPLE_RATE;
    const index = 1.6 * Math.exp(-t / 0.25) + 0.3;
    const body = Math.exp(-t / 1.6) * Math.min(1, t / 0.003);
    const gate = t < held ? 1 : Math.max(0, 1 - (t - held) / release);
    out[i] = Math.sin(TAU * freq * t + index * Math.sin(TAU * freq * t)) * body * gate;
  }
  return out;
}

/** Amapiano's log drum: a sine that drops into pitch, saturated. */
function logDrum(midi: number): Float32Array {
  const freq = freqOf(midi);
  const out = samples(0.9);
  let phase = 0;
  for (let i = 0; i < out.length; i++) {
    const t = i / SAMPLE_RATE;
    phase += (TAU * freq * (1 + 0.8 * Math.exp(-t / 0.012))) / SAMPLE_RATE;
    out[i] = (Math.tanh(2 * Math.sin(phase)) / Math.tanh(2)) * Math.exp(-t / 0.35) * Math.min(1, t / 0.003);
  }
  return out;
}

/** Loudness trims, so a dense pad and a single sine sit at comparable levels. */
const VOICE_GAIN: Readonly<Record<Voice, number>> = {
  sub_bass: 1, synth_bass: 0.7, pluck_bass: 1, log_drum: 0.9, keys: 0.8, pad: 0.6, strings: 0.6,
  organ: 0.55, guitar: 1, marimba: 0.9, bell: 0.7, flute: 0.8, reed: 0.55, synth_lead: 0.5,
};

function playNote(voice: Voice, midi: number, held: number, random: () => number): Float32Array {
  switch (voice) {
    case 'keys':
      return keys(midi, held);
    case 'guitar':
      return pluck(midi, held, 0.25, 2.5, random);
    case 'pluck_bass': {
      const out = pluck(midi, held, 0.05, 1.2, random);
      const freq = freqOf(midi);
      for (let i = 0; i < out.length; i++) out[i]! += 0.5 * Math.sin((TAU * freq * i) / SAMPLE_RATE) * Math.exp(-i / SAMPLE_RATE / 0.6);
      return out;
    }
    case 'log_drum':
      return logDrum(midi);
    case 'marimba':
      return struck(freqOf(midi), [[1, 1, 0.45], [3.93, 0.3, 0.12], [9.2, 0.08, 0.04]], Math.max(held, 0.2) + 0.6);
    case 'bell': {
      const freq = freqOf(midi);
      // The detuned twin beats against the fundamental: gamelan's shimmer (ombak).
      return struck(freq, [[1, 1, 1.8], [1 + 4 / freq, 0.6, 1.8], [2.76, 0.35, 0.7], [5.4, 0.2, 0.35], [8.93, 0.08, 0.2]], Math.max(held, 0.3) + 1.5);
    }
    default: {
      const out = tone(voice, TONES[voice]!, midi, held);
      if (voice === 'flute') {
        let smooth = 0;
        for (let i = 0; i < out.length; i++) {
          smooth = 0.8 * smooth + 0.2 * (random() * 2 - 1);
          out[i]! += 0.15 * smooth * Math.min(1, Math.abs(out[i]!) * 4);
        }
      }
      if (voice === 'sub_bass' || voice === 'synth_bass') for (let i = 0; i < out.length; i++) out[i] = Math.tanh(1.5 * out[i]!);
      return out;
    }
  }
}

function membrane(seconds: number, pitch: (t: number) => number, decay: number, click: number, random: () => number, drive = 1): Float32Array {
  const out = samples(seconds);
  let phase = 0;
  for (let i = 0; i < out.length; i++) {
    const t = i / SAMPLE_RATE;
    phase += (TAU * pitch(t)) / SAMPLE_RATE;
    let value = Math.sin(phase) * Math.exp(-t / decay);
    if (t < 0.004) value += (random() * 2 - 1) * click * (1 - t / 0.004);
    out[i] = drive > 1 ? Math.tanh(drive * value) / Math.tanh(drive) : value;
  }
  return out;
}

function noise(seconds: number, level: (t: number) => number, random: () => number, highpass: boolean): Float32Array {
  const out = samples(seconds);
  let previous = 0;
  for (let i = 0; i < out.length; i++) {
    const n = random() * 2 - 1;
    out[i] = (highpass ? (n - previous) * 0.5 : n) * level(i / SAMPLE_RATE);
    previous = n;
  }
  return out;
}

function sum(...parts: Float32Array[]): Float32Array {
  const out = new Float32Array(Math.max(...parts.map((p) => p.length)));
  for (const part of parts) for (let i = 0; i < part.length; i++) out[i]! += part[i]!;
  return out;
}

function drum(sound: DrumSound, random: () => number): Float32Array {
  const decay = (tau: number) => (t: number) => Math.exp(-t / tau);
  switch (sound) {
    case 'kick':
      return membrane(0.45, (t) => 48 + 100 * Math.exp(-t / 0.035), 0.13, 0.15, random, 2.2);
    case 'snare':
      return sum(
        struck(185, [[1, 0.5, 0.05]], 0.25),
        noise(0.25, (t) => 0.75 * Math.exp(-t / 0.07), random, true),
        noise(0.25, (t) => 0.25 * Math.exp(-t / 0.05), random, false),
      );
    case 'rim':
      return sum(struck(1700, [[1, 0.6, 0.01]], 0.06), noise(0.06, (t) => 0.4 * Math.exp(-t / 0.005), random, true));
    case 'clap':
      return noise(0.3, (t) => [0, 0.011, 0.022].reduce((acc, at) => acc + (t >= at ? 0.8 * Math.exp(-(t - at) / 0.005) : 0), 0) + (t >= 0.022 ? 0.6 * Math.exp(-(t - 0.022) / 0.07) : 0), random, true);
    case 'hat':
      return noise(0.06, (t) => 0.45 * Math.exp(-t / 0.018), random, true);
    case 'open_hat':
      return noise(0.35, (t) => 0.4 * Math.exp(-t / 0.15), random, true);
    case 'shaker':
      return noise(0.1, (t) => 0.35 * (t < 0.012 ? t / 0.012 : Math.exp(-(t - 0.012) / 0.035)), random, true);
    case 'tom_low':
      return membrane(0.45, (t) => 92 + 18 * Math.exp(-t / 0.08), 0.17, 0.05, random);
    case 'tom_high':
      return membrane(0.35, (t) => 150 + 25 * Math.exp(-t / 0.06), 0.13, 0.05, random);
    case 'conga_low':
      return membrane(0.35, (t) => 196 + 20 * Math.exp(-t / 0.02), 0.12, 0.12, random);
    case 'conga_high':
      return membrane(0.3, (t) => 290 + 30 * Math.exp(-t / 0.02), 0.09, 0.15, random);
    case 'talking_drum':
      return membrane(0.5, (t) => 140 + 90 * Math.exp(-t / 0.1), 0.2, 0.08, random);
    case 'tabla_low':
      return membrane(0.7, (t) => 82 + 40 * Math.exp(-t / 0.15), 0.28, 0.04, random);
    case 'tabla_high':
      return struck(520, [[1, 1, 0.3], [2, 0.5, 0.18], [3, 0.3, 0.1], [4.1, 0.15, 0.06]], 0.6);
    case 'cowbell':
      return struck(545, [[1, 1, 0.08], [1.494, 0.8, 0.08], [3, 0.25, 0.05]], 0.35);
    case 'agogo':
      return struck(880, [[1, 1, 0.22], [2.72, 0.4, 0.1], [5.1, 0.15, 0.05]], 0.45);
    case 'clave':
      return struck(2500, [[1, 1, 0.025]], 0.12);
    case 'woodblock':
      return sum(struck(1250, [[1, 1, 0.02], [1.9, 0.4, 0.012]], 0.12), noise(0.12, decay(0.004), random, true));
  }
}

const DRUM_PAN: Readonly<Record<DrumSound, number>> = {
  kick: 0, snare: 0, rim: -0.15, clap: 0.05, hat: 0.35, open_hat: 0.35, shaker: -0.4,
  tom_low: -0.25, tom_high: 0.25, conga_low: -0.3, conga_high: 0.3, talking_drum: -0.2,
  tabla_low: -0.12, tabla_high: 0.12, cowbell: 0.4, agogo: 0.45, clave: -0.35, woodblock: -0.4,
};

// ---------------------------------------------------------------------------
// Arrangement and mix
// ---------------------------------------------------------------------------

type Stereo = [Float32Array, Float32Array];

function mixInto(target: Stereo, source: Float32Array, startSec: number, pan: number, gain: number): void {
  const start = Math.round(startSec * SAMPLE_RATE);
  const left = Math.cos(((pan + 1) * Math.PI) / 4) * gain;
  const right = Math.sin(((pan + 1) * Math.PI) / 4) * gain;
  const end = Math.min(source.length, target[0].length - start);
  for (let i = Math.max(0, -start); i < end; i++) {
    target[0][start + i]! += source[i]! * left;
    target[1][start + i]! += source[i]! * right;
  }
}

/** A small Schroeder room: four damped combs and two allpasses per channel. */
function reverb(input: Float32Array, spread: number): Float32Array {
  const out = new Float32Array(input.length);
  for (const size of [1557, 1617, 1491, 1422]) {
    const buffer = new Float32Array(size + spread);
    let index = 0;
    let low = 0;
    for (let i = 0; i < input.length; i++) {
      const value = buffer[index]!;
      low = value * 0.8 + low * 0.2;
      buffer[index] = input[i]! + low * 0.84;
      index = index + 1 === buffer.length ? 0 : index + 1;
      out[i]! += value * 0.25;
    }
  }
  for (const size of [556, 225]) {
    const buffer = new Float32Array(size + spread);
    let index = 0;
    for (let i = 0; i < out.length; i++) {
      const stored = buffer[index]!;
      const value = out[i]!;
      buffer[index] = value + stored * 0.5;
      out[i] = stored - value;
      index = index + 1 === buffer.length ? 0 : index + 1;
    }
  }
  return out;
}

const PART_GAIN = { bass: 0.85, chords: 0.32, lead: 0.5 } as const;
const PART_PAN = { bass: 0, chords: -0.15, lead: 0.15 } as const;
const PART_SEND = { bass: 0, chords: 0.35, lead: 0.3 } as const;
const MAX_CACHED_NOTES = 400;

/**
 * The score as stereo samples, exactly `durationSec` long. The form loops if it
 * is shorter than the song and is cut (with a fade) if longer. Throws if the
 * score plays nothing at all, so silence is never handed back as a song.
 */
export function renderScore(score: Score, durationSec: number, seed = 1): Stereo {
  if (score.sections.length === 0) throw new Error('The score has no sections.');
  const random = prng(seed);
  const steps = stepsPerBar(score.meter);
  const barSec = (feltPulsesPerBar(score.meter) * 60) / clamp(score.bpm, 40, 240);
  const stepSec = barSec / steps;
  const swing = STEPS_PER_PULSE[score.meter] % 2 === 0 ? clamp(score.swing, 0, 0.5) * stepSec : 0;
  const at = (barStart: number, step: number) => barStart + step * stepSec + (Number.isInteger(step) && step % 2 === 1 ? swing : 0);

  const total = Math.round(durationSec * SAMPLE_RATE);
  const dry: Stereo = [new Float32Array(total), new Float32Array(total)];
  const wet: Stereo = [new Float32Array(total), new Float32Array(total)];

  const byName = new Map(score.sections.map((section) => [section.name.trim().toLowerCase(), section]));
  const named = score.form.map((name) => byName.get(name.trim().toLowerCase())).filter((s): s is Section => s !== undefined);
  const order = named.length > 0 ? named : score.sections;

  const drumCache = new Map<DrumSound, Float32Array>();
  const noteCache = new Map<string, Float32Array>();
  const parsed = new Map<string, NoteEvent[]>();
  const hitsCache = new Map<string, number[]>();

  const barsNeeded = Math.ceil(durationSec / barSec);
  let bar = 0;
  while (bar < barsNeeded) {
    for (const section of order) {
      const bars = clamp(Math.round(section.bars), 1, 64);
      for (let inSection = 0; inSection < bars && bar < barsNeeded; inSection++, bar++) {
        const barStart = bar * barSec;

        for (const line of section.drums) {
          const hits = hitsCache.get(line.pattern) ?? drumHits(line.pattern);
          hitsCache.set(line.pattern, hits);
          if (hits.length === 0) continue;
          for (let step = 0; step < steps; step++) {
            const velocity = hits[(inSection * steps + step) % hits.length]!;
            if (velocity === 0) continue;
            let sound = drumCache.get(line.sound);
            if (!sound) drumCache.set(line.sound, (sound = drum(line.sound, random)));
            const when = at(barStart, step) + (random() - 0.5) * 0.008;
            const gain = (line.sound === 'kick' ? 1 : 0.9) * velocity * (0.92 + 0.16 * random());
            mixInto(dry, sound, when, DRUM_PAN[line.sound], gain);
            mixInto(wet, sound, when, DRUM_PAN[line.sound], gain * 0.08);
          }
        }

        for (const part of ['bass', 'chords', 'lead'] as const) {
          const lines = section[part];
          if (lines.length === 0) continue;
          const text = lines[inSection % lines.length]!;
          const events = parsed.get(text) ?? parseLine(text, steps);
          parsed.set(text, events);
          const voice = score.instruments[part];
          for (const event of events) {
            const held = event.length * stepSec;
            for (const midi of event.midis) {
              const key = `${voice}|${midi}|${Math.round(held * 100)}`;
              let note = noteCache.get(key);
              if (!note) {
                note = playNote(voice, midi, held, random);
                if (noteCache.size < MAX_CACHED_NOTES) noteCache.set(key, note);
              }
              const gain = PART_GAIN[part] * VOICE_GAIN[voice] * event.velocity;
              mixInto(dry, note, at(barStart, event.step), PART_PAN[part], gain);
              if (PART_SEND[part] > 0) mixInto(wet, note, at(barStart, event.step), PART_PAN[part], gain * PART_SEND[part]);
            }
          }
        }
      }
    }
  }

  const room: Stereo = [reverb(wet[0], 0), reverb(wet[1], 23)];
  const fade = Math.min(3, durationSec / 8) * SAMPLE_RATE;
  let energy = 0;
  for (const channel of [0, 1] as const) {
    const out = dry[channel];
    for (let i = 0; i < total; i++) {
      out[i] = (out[i]! + room[channel][i]!) * Math.min(1, (total - i) / fade);
      energy += out[i]! * out[i]!;
    }
  }
  const rms = Math.sqrt(energy / (2 * total));
  if (!(rms > 1e-5)) throw new Error('The score played no notes.');

  // Level to a steady loudness, then let tanh round off the peaks instead of clipping them.
  const gain = Math.min(8, 0.2 / rms);
  for (const out of dry) for (let i = 0; i < total; i++) out[i] = Math.tanh(out[i]! * gain);
  return dry;
}

/** 16-bit PCM WAV. */
export function encodeWav(channels: readonly Float32Array[]): Buffer {
  const frames = channels[0]?.length ?? 0;
  const count = channels.length;
  const bytes = frames * count * 2;
  const file = Buffer.alloc(44 + bytes);
  file.write('RIFF', 0);
  file.writeUInt32LE(36 + bytes, 4);
  file.write('WAVEfmt ', 8);
  file.writeUInt32LE(16, 16);
  file.writeUInt16LE(1, 20);
  file.writeUInt16LE(count, 22);
  file.writeUInt32LE(SAMPLE_RATE, 24);
  file.writeUInt32LE(SAMPLE_RATE * count * 2, 28);
  file.writeUInt16LE(count * 2, 32);
  file.writeUInt16LE(16, 34);
  file.write('data', 36);
  file.writeUInt32LE(bytes, 40);
  for (let i = 0; i < frames; i++) {
    for (let c = 0; c < count; c++) {
      file.writeInt16LE(Math.round(clamp(channels[c]![i]!, -1, 1) * 32767), 44 + (i * count + c) * 2);
    }
  }
  return file;
}
