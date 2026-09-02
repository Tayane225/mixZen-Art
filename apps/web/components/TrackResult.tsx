import type { GeneratedTrack } from '../lib/generation/types';
import { MakeVideo } from './MakeVideo';
import { PublishTrack } from './PublishTrack';
import type { MeasuredRhythm } from './video.ts';

/**
 * The finished track, and where it came from.
 *
 * The provenance line is not a disclaimer bolted on afterwards — it is the
 * point. A demonstration that quietly serves a pre-generated track has stopped
 * demonstrating anything. This says which layer answered, in plain words, every
 * time.
 */

/**
 * Formatted in the page's own language rather than the visitor's. Leaving the
 * locale to the browser put "1 septembre" in the middle of an English sentence,
 * and would have given the server and the client different text to render.
 */
const DATE_FORMAT = new Intl.DateTimeFormat('en-GB', { day: 'numeric', month: 'long' });

function formatDate(iso: string): string {
  const when = new Date(iso);
  return Number.isNaN(when.getTime()) ? 'an unknown date' : DATE_FORMAT.format(when);
}

export function TrackResult({
  track,
  rhythmSlug = null,
  title = '',
  rhythm = null,
}: {
  track: GeneratedTrack;
  /** Which family drove generation, passed on to the listing. See PublishTrack. */
  rhythmSlug?: string | null;
  /** The title typed in the studio. The video draws it on its first card. */
  title?: string;
  /**
   * The measurement that drove generation, where there was one. The video's
   * beat grid is projected from it; without it the grid falls back to the
   * family's typical figures, and MakeVideo says which of the two it used.
   */
  rhythm?: MeasuredRhythm | null;
}) {
  const { provenance } = track;
  const live = provenance.layer === 'live';

  return (
    <article className="result" data-layer={provenance.layer}>
      <header className="result-head">
        <span className="result-badge data">{live ? 'Generated now' : 'From the library'}</span>
        <p className="result-origin">
          {live ? (
            <>
              Made just now by {provenance.model ?? provenance.backend}
              {provenance.seed !== undefined && (
                <>
                  {' '}
                  · seed <span className="data">{provenance.seed}</span>
                </>
              )}
            </>
          ) : (
            <>
              Generated on {formatDate(provenance.generatedAt)}, not just now — the live generator
              did not answer in time, so this is a track made earlier from the same caption.
            </>
          )}
        </p>
      </header>

      {/* Native controls on purpose: a demonstration is the wrong place to
          discover that a hand-built scrubber misbehaves on the venue's browser. */}
      <audio className="result-player" controls preload="metadata" src={track.audioUrl}>
        Your browser cannot play audio.
      </audio>

      <details className="result-caption">
        <summary>What the model was told</summary>
        <p className="data">{provenance.caption}</p>
      </details>

      {/* Both keyed on the audio so a newly generated track gets an empty form
          rather than the last one's title and price still sitting in it — and,
          for the video, so the last track's render is not left playing under
          this one's provenance. */}
      <MakeVideo
        key={`video:${track.audioUrl}`}
        track={track}
        title={title}
        rhythmSlug={rhythmSlug}
        rhythm={rhythm}
      />

      <PublishTrack key={track.audioUrl} track={track} rhythmSlug={rhythmSlug} />
    </article>
  );
}
