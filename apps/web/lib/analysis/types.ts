import type { MeterBasis, RhythmProfile } from '@repo/core/schemas.ts';

/**
 * The contract between the web app and the Python analyser.
 *
 * A sibling of lib/generation, deliberately: the app already has one pattern
 * for "a slow remote thing that might not answer", and a second, different
 * pattern for the same problem would be a thing to learn rather than a thing to
 * recognise.
 *
 * One difference is intentional and is the whole reason these are separate
 * files. Generation may silently fall back to a cached track, because any track
 * in the right rhythm answers the request. Analysis may NOT: the user handed us
 * a specific file, and answering with someone else's groove would be a lie
 * about their audio rather than a graceful degradation.
 */

/** Analysis runs in stages that finish at very different times. */
export type AnalysisStage = 'decoded' | 'beats' | 'groove' | 'done' | 'error';

/** Reported once the file is open, before any heavy work. */
export interface DecodedEvent {
  stage: 'decoded';
  sourceDurationSec: number;
  excerpt: { startSec: number; endSec: number };
}

/**
 * Tempo, meter and the beat grid land together — they are all derived from the
 * tracked beats with no further audio work — so they arrive as one event.
 */
export interface BeatsEvent {
  stage: 'beats';
  tempoBpm: number;
  tempoConfidence: number;
  meter: string;
  pulsesPerBar: number;
  /**
   * False when the tracker found no bar lines and the meter is the 4/4 default
   * rather than a measurement. The UI must not draw an assumed meter as though
   * the machine asserted it.
   */
  meterMeasured: boolean;
  /**
   * How the meter was arrived at (analyser rhythm@1.2.0+). Absent from older
   * analysers, which only ever counted pulses.
   */
  meterBasis?: MeterBasis;
}

export interface GrooveEvent {
  stage: 'groove';
  grooveFingerprint: number[];
  swingRatio: number;
  syncopationIndex: number;
}

/** What the analyser did, as opposed to what it found. */
export interface Measurement {
  sourceDurationSec: number;
  analyzedDurationSec: number;
  excerpt: { startSec: number; endSec: number };
  elapsedMs: number;
  analyzerVersion: string;
  /** True when this file had been analysed before, byte for byte. */
  cacheHit: boolean;
}

export interface DoneEvent {
  stage: 'done';
  profile: RhythmProfile;
  measurement: Measurement;
}

export interface ErrorEvent {
  stage: 'error';
  /** One of core's JobErrorCode values. */
  code: string;
  message: string;
}

export type AnalysisEvent = DecodedEvent | BeatsEvent | GrooveEvent | DoneEvent | ErrorEvent;

export interface AnalysisResult {
  profile: RhythmProfile;
  measurement: Measurement;
}

/**
 * What the analyser reports about itself.
 *
 * `down` and `busy` are the web app's own words. The service can never report
 * `down` — it cannot answer to say it is not answering. `busy` is a real state
 * the service reports on a refused request, and it is deliberately NOT folded
 * into `failed`: nothing is wrong, another analysis is simply running, and the
 * remedy is to wait rather than to go and restart something.
 */
export type AnalyserState = 'warming' | 'ready' | 'busy' | 'failed' | 'down';

export interface AnalyserStatus {
  reachable: boolean;
  state: AnalyserState;
  /** Present while warming, so the UI can show progress rather than a spinner. */
  warmupElapsedSec?: number;
  warmupExpectedSec?: number;
  busy?: boolean;
  lastAnalysisSec?: number;
  /** One sentence, shown to the operator when state is `failed`. */
  detail?: string;
}

/**
 * The user's file is the problem: wrong codec, too long, no beat in it.
 *
 * Never fall back past this. Answering "your file is twenty minutes long" with
 * a stored profile would attribute a groove to audio that does not have it.
 */
export class AnalysisRejected extends Error {
  readonly code: string;

  constructor(code: string, message: string) {
    super(message);
    this.name = 'AnalysisRejected';
    this.code = code;
  }
}

/** The analyser is the problem: not running, still warming, or unreachable.
 *  The user's file was never the issue, so offering an alternative is fair. */
export class AnalysisUnavailable extends Error {
  readonly state: AnalyserState;

  constructor(state: AnalyserState, message: string) {
    super(message);
    this.name = 'AnalysisUnavailable';
    this.state = state;
  }
}
