/**
 * One interface, several backends.
 *
 * The demo must survive a slow API, a throttled free tier, and a venue with bad
 * wifi. It does that by trying layers in order and reporting WHICH layer
 * answered — never by pretending a cached track was generated on the spot.
 */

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
  /** Playable URL — remote for live, a local path for cached. */
  audioUrl: string;
  durationSec: number;
  provenance: Provenance;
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

  constructor(message: string, attempted: string[]) {
    super(message);
    this.name = 'GenerationUnavailable';
    this.attempted = attempted;
  }
}
