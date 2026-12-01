'use client';

import { useState } from 'react';

import type { GeneratedTrack } from '../lib/generation/types';
import type { JobView } from '../lib/video/jobs/view';
import { CreateMusicVideo } from './CreateMusicVideo';
import { PublishToMarketplace } from './PublishToMarketplace';

/**
 * The finished track, where it came from, and the two things to do next:
 * make a music video of it, or publish it to the marketplace.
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
}: {
  track: GeneratedTrack;
  /** Which style drove generation, offered to the listing. */
  rhythmSlug?: string | null;
  /** The title typed in the studio: the listing's default title. */
  title?: string;
}) {
  const { provenance } = track;
  const live = provenance.layer === 'live';
  const [videoJob, setVideoJob] = useState<JobView | null>(null);

  return (
    <article className="result" data-layer={provenance.layer}>
      <header className="result-head">
        <span className="result-badge data">{live ? 'Generated now' : 'From the library'}</span>
        {title.trim() !== '' ? <h2 className="result-title">{title.trim()}</h2> : null}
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
              Generated on {formatDate(provenance.generatedAt)}, not just now: the live generator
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

      <dl className="result-meta">
        <div>
          <dt>Length</dt>
          <dd>{Math.round(track.durationSec)}s</dd>
        </div>
        <div>
          <dt>Kept by this app</dt>
          <dd>{track.audioStored ? 'yes' : 'no — still served by the generator'}</dd>
        </div>
      </dl>

      <details className="result-caption">
        <summary>What the model was told</summary>
        <p className="data">{provenance.caption}</p>
      </details>

      {/* Keyed on the song so a newly generated track starts with fresh
          panels rather than the last one's video or half-filled form. */}
      <div className="result-actions">
        <CreateMusicVideo key={`video:${track.songId ?? track.audioUrl}`} track={track} onJob={setVideoJob} />
        <PublishToMarketplace
          key={`publish:${track.songId ?? track.audioUrl}`}
          track={track}
          title={title}
          rhythmSlug={rhythmSlug}
          videoJob={videoJob}
        />
      </div>
    </article>
  );
}
