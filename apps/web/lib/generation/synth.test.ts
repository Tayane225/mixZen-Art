import { describe, expect, it } from 'vitest';

import {
  drumHits,
  encodeWav,
  midiOf,
  parseLine,
  renderScore,
  SAMPLE_RATE,
  stepsPerBar,
  type Score,
  type Section,
} from './synth.ts';

function section(overrides: Partial<Section> = {}): Section {
  return { name: 'groove', bars: 1, drums: [], bass: [], chords: [], lead: [], ...overrides };
}

function score(overrides: Partial<Score> = {}): Score {
  return {
    bpm: 120,
    meter: '4/4',
    swing: 0,
    instruments: { bass: 'sub_bass', chords: 'keys', lead: 'flute' },
    sections: [section({ drums: [{ sound: 'kick', pattern: 'x...............' }] })],
    form: ['groove'],
    ...overrides,
  };
}

/** RMS of both channels between two times, in seconds. */
function rms(audio: [Float32Array, Float32Array], from: number, to: number): number {
  let total = 0;
  let count = 0;
  for (const channel of audio) {
    for (let i = Math.round(from * SAMPLE_RATE); i < Math.round(to * SAMPLE_RATE); i++) {
      total += channel[i]! ** 2;
      count++;
    }
  }
  return Math.sqrt(total / count);
}

/** First time, in seconds, the left channel's level crosses `threshold`. */
function onset(audio: [Float32Array, Float32Array], threshold = 0.05): number {
  const index = audio[0].findIndex((value) => Math.abs(value) > threshold);
  return index / SAMPLE_RATE;
}

describe('reading the score notation', () => {
  it('names notes the way musicians write them', () => {
    expect(midiOf('A4')).toBe(69);
    expect(midiOf('C4')).toBe(60);
    expect(midiOf('C#3')).toBe(49);
    expect(midiOf('Bb2')).toBe(46);
  });

  it('refuses what is not a note on the piano', () => {
    expect(midiOf('H2')).toBeNull();
    expect(midiOf('C')).toBeNull();
    expect(midiOf('C9')).toBeNull();
  });

  it('reads steps, chords, lengths and velocity, and skips what it cannot read', () => {
    expect(parseLine('0:A2:4 8:C3+E3+G3:8:0.5 7:nonsense:2 99:A2:1 .', 16)).toEqual([
      { step: 0, midis: [45], length: 4, velocity: 0.8 },
      { step: 8, midis: [48, 52, 55], length: 8, velocity: 0.5 },
    ]);
  });

  it('reads drum hits as velocities, ignoring bar lines', () => {
    expect(drumHits('X.x. o...|x...')).toEqual([1, 0, 0.75, 0, 0.4, 0, 0, 0, 0.75, 0, 0, 0]);
  });

  it('counts sixteenths of the felt beat in every meter', () => {
    expect(stepsPerBar('4/4')).toBe(16);
    expect(stepsPerBar('3/4')).toBe(12);
    expect(stepsPerBar('6/8')).toBe(12);
    expect(stepsPerBar('7/8')).toBe(14);
    expect(stepsPerBar('12/8')).toBe(24);
    expect(stepsPerBar('16-beat')).toBe(32);
  });
});

describe('playing a score', () => {
  it('fills exactly the requested length, in stereo, without clipping', () => {
    const audio = renderScore(score(), 3);
    expect(audio[0].length).toBe(3 * SAMPLE_RATE);
    expect(audio[1].length).toBe(3 * SAMPLE_RATE);
    const outOfRange = audio.flatMap((channel) => [...channel]).filter((v) => !(Math.abs(v) <= 1));
    expect(outOfRange).toEqual([]);
  });

  it('puts a hit on the downbeat of each bar, and silence between', () => {
    // 120 bpm in 4/4: a bar every 2 seconds.
    const audio = renderScore(score(), 6);
    expect(rms(audio, 2.0, 2.05)).toBeGreaterThan(10 * rms(audio, 1.7, 1.75));
  });

  it('loops the form when the song is longer than it', () => {
    const audio = renderScore(score(), 8);
    expect(rms(audio, 4.0, 4.05)).toBeGreaterThan(10 * rms(audio, 3.7, 3.75));
  });

  it('plays every part with the instrument chosen for it', () => {
    const melodic = score({
      sections: [section({ bass: ['0:A1:8'], chords: ['0:A3+C4+E4:16'], lead: ['4:E5:4'] })],
    });
    expect(rms(renderScore(melodic, 2), 0, 1.5)).toBeGreaterThan(0.01);
  });

  it('delays the off-steps by the swing', () => {
    const hat = (swing: number) =>
      renderScore(score({ swing, sections: [section({ drums: [{ sound: 'hat', pattern: '.x..............' }] })] }), 1);
    // One step is 125 ms at 120 bpm; half of it is 62.5 ms.
    expect((onset(hat(0.5)) - onset(hat(0))) * 1000).toBeCloseTo(62.5, -1);
  });

  it('refuses to hand back silence as a song', () => {
    expect(() => renderScore(score({ sections: [section()] }), 2)).toThrow(/no notes/);
  });
});

describe('writing the WAV', () => {
  it('writes a 16-bit stereo PCM header and every frame', () => {
    const wav = encodeWav([new Float32Array(10), new Float32Array(10).fill(1)]);
    expect(wav.toString('ascii', 0, 4)).toBe('RIFF');
    expect(wav.toString('ascii', 8, 12)).toBe('WAVE');
    expect(wav.readUInt16LE(22)).toBe(2);
    expect(wav.readUInt32LE(24)).toBe(SAMPLE_RATE);
    expect(wav.readUInt32LE(40)).toBe(10 * 2 * 2);
    expect(wav.readInt16LE(46)).toBe(32767);
  });
});
