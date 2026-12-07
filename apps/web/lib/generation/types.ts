/**
 * One interface, several backends.
 *
 * The demo must survive a slow API, a throttled free tier, and a venue with bad
 * wifi. It does that by trying layers in order and reporting WHICH layer
 * answered — never by pretending a cached track was generated on the spot.
 */

import type { Meter } from '@repo/core/schemas.ts';

/** Which layer produced the track. Always surfaced to the user. */
export type Layer = 'live' | 'cache';

export interface GenerationRequest {
  /** The caption built from the measured rhythm plus the user's intent. */
  caption: string;
  /** Empty means instrumental. */
  lyrics: string;
  /** One of the selectable language codes. */
  language: string;
  durationSec: number;
  /** Taxonomy slug, used to match a cached track when live generation fails. */
  rhythmSlug: string;
  /** The tempo and meter the song must keep (the composer plays exactly these). */
  tempoBpm?: number;
  meter?: Meter;
}

/**
 * Where a track came from. Recorded so a cached result can be presented
 * truthfully rather than passed off as fresh — the demo stays honest without
 * being fragile.
 */
export interface Provenance {
  layer: Layer;
  backend: string;
  /** ISO 8601. For a cached track this is when it was generated, not now. */
  generatedAt: string;
  caption: string;
  model?: string;
  seed?: number;
}

export interface GeneratedTrack {
  /**
   * Playable URL. From /api/songs this is the app's own signed copy when the
   * audio could be kept; otherwise where the generator served it.
   */
  audioUrl: string;
  durationSec: number;
  provenance: Provenance;
  /** The studio's record of this song. Set by /api/songs, absent from backends. */
  songId?: string;
  /** Where the generator served the audio, kept for provenance. */
  sourceAudioUrl?: string;
  /** True when this app holds a copy of the audio (needed for video and publishing). */
  audioStored?: boolean;
  /**
   * Why a library track answered instead of a live one — demo mode, or the
   * live generator's own refusal. Set by /api/songs; absent for a live track.
   */
  libraryReason?: string;
}

export interface MusicBackend {
  readonly name: string;
  /**
   * Resolve a track, or throw. Implementations must honour `signal` so the
   * orchestrator can enforce a time budget rather than waiting indefinitely.
   */
  generate(request: GenerationRequest, signal: AbortSignal): Promise<GeneratedTrack>;
}

export class GenerationUnavailable extends Error {
  readonly attempted: string[];
  /**
   * Why each layer refused, in the order tried — "zerogpu: the Space refused
   * the job…", "cache: nothing cached for trap". Without these the only thing
   * anyone can see is that nothing answered, which is the one fact that does
   * not say what to do next.
   */
  readonly reasons: string[];

  constructor(message: string, attempted: string[], reasons: string[] = []) {
    super(message);
    this.name = 'GenerationUnavailable';
    this.attempted = attempted;
    this.reasons = reasons;
  }
}
