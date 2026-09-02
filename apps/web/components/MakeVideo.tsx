'use client';

import { useEffect, useState } from 'react';

import type { TaxonomyEntry } from '@repo/core/schemas.ts';
import { SEED_TAXONOMY } from '@repo/core/taxonomy.ts';

import type { GeneratedTrack } from '../lib/generation/types.ts';
import type { RenderedVideo, VideoRequest } from '../lib/video/types.ts';
import {
  estimateRenderSeconds,
  failureFrom,
  gridClaim,
  gridFor,
  gridPlan,
  type MeasuredRhythm,
  type Tone,
} from './video.ts';

/**
 * Cutting the finished song into a music video.
 *
 * Two things this has to be straight about, and they are the whole component.
 *
 * The wait is real. render.py runs at about 2.1x realtime on this machine, so
 * a minute of song is half a minute of watching a button. There is no progress
 * bar because there is no progress to report: the renderer is one ffmpeg pass
 * that says nothing until it exits, and a bar would be an animation of a number
 * nobody measured. What is shown instead is seconds already spent beside the
 * figure a song this length usually takes — the lesson the analyser's UI
 * learned, applied to a job whose stages are even less knowable than its were.
 *
 * The grid is projected. The renderer wants beat times and a RhythmProfile has
 * none, so the cuts are laid out from one tempo and one offset — the reasoning
 * is in the header of lib/video/types.ts. That is said under the video in a
 * sentence a viewer can act on, because someone watching the cuts slide off the
 * beat deserves to know why before they conclude the analysis was wrong.
 */

/** Fixed to the page's language for the reason TrackResult fixes its date. */
const TIME_FORMAT = new Intl.DateTimeFormat('en-GB', { hour: '2-digit', minute: '2-digit' });

function familyFor(slug: string | null): TaxonomyEntry | null {
  if (slug === null || slug.trim() === '') return null;
  return SEED_TAXONOMY.find((entry) => entry.slug === slug.trim()) ?? null;
}

/**
 * What the renderer did, in its own numbers.
 *
 * The clock time is here rather than a "just now": if the route ever answers
 * with a render it made earlier, the line says so without anyone having to
 * remember to add it.
 */
function factsFor(video: RenderedVideo): string {
  const when = new Date(video.renderedAt);
  const took = `${(video.elapsedMs / 1000).toFixed(1)}s`;

  return [
    Number.isNaN(when.getTime())
      ? `Rendered in ${took}`
      : `Rendered at ${TIME_FORMAT.format(when)} in ${took}`,
    `${video.beatCount} beats at ${Math.round(video.tempoBpm)} bpm`,
    `${Math.round(video.durationSec)}s of video`,
  ].join(' · ');
}

export function MakeVideo({
  track,
  title = '',
  rhythmSlug = null,
  rhythm = null,
}: {
  track: GeneratedTrack;
  /** The title typed in the studio. It is drawn on the video's first card. */
  title?: string;
  /** The family that drove generation; it picks the renderer's palette. */
  rhythmSlug?: string | null;
  /**
   * The measurement that drove generation, when a recording was measured. Null
   * is the ordinary case, not a failure — most tracks are generated from the
   * menu, and the panel says so rather than implying a measurement.
   */
  rhythm?: MeasuredRhythm | null;
}) {
  const [tone, setTone] = useState<Tone>('idle');
  const [note, setNote] = useState<string | null>(null);
  const [video, setVideo] = useState<RenderedVideo | null>(null);
  const [startedAt, setStartedAt] = useState<number | null>(null);
  const [elapsedSec, setElapsedSec] = useState(0);

  useEffect(() => {
    if (startedAt === null) {
      setElapsedSec(0);
      return;
    }

    const timer = window.setInterval(
      () => setElapsedSec(Math.floor((Date.now() - startedAt) / 1000)),
      1_000,
    );
    return () => window.clearInterval(timer);
  }, [startedAt]);

  const grid = gridFor(rhythm, familyFor(rhythmSlug));
  const expectedSec = estimateRenderSeconds(track.durationSec);
  const songSec = Math.round(track.durationSec);
  const cardTitle = title.trim() === '' ? 'Untitled' : title.trim();
  const working = tone === 'working';

  // A live track plays from the generator's own machine over the network; only
  // the library's tracks are files this app serves. The renderer opens the path
  // off disk, so which of the two this is decides whether it can work at all.
  const servedHere = track.audioUrl.startsWith('/');

  async function renderVideo(): Promise<void> {
    if (grid === null) return;

    const request: VideoRequest = {
      audioUrl: track.audioUrl,
      title: cardTitle,
      durationSec: track.durationSec,
      tempoBpm: grid.tempoBpm,
      downbeatOffsetMs: grid.downbeatOffsetMs,
      pulsesPerBar: grid.pulsesPerBar,
      label: rhythmSlug,
    };

    setTone('working');
    setNote(null);
    setStartedAt(Date.now());

    try {
      const response = await fetch('/api/video', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify(request),
      });

      if (!response.ok) {
        const body: unknown = await response.json().catch(() => null);
        const failure = failureFrom(response.status, body);

        setTone(failure.tone);
        setNote(failure.text);
        return;
      }

      setVideo((await response.json()) as RenderedVideo);
      setTone('idle');
      setNote(null);
    } catch {
      setTone('error');
      setNote('The request never reached the renderer. Nothing was rendered.');
    } finally {
      setStartedAt(null);
    }
  }

  // Composed here rather than stored, because the seconds in it change every
  // second and a note in state would have to be rewritten to say so.
  const status = working
    ? `ffmpeg is drawing the backdrops and cutting them to the grid, in one pass that says nothing until it finishes. ${elapsedSec}s so far, of about ${expectedSec}s for a song this length.`
    : note;

  return (
    <section className="video">
      <h3>Cut a video to the beat</h3>

      {video === null ? (
        <>
          <p className="video-lead">
            ffmpeg cuts stills to the beat on this machine: no GPU, and nothing leaves it. A{' '}
            {songSec}-second song takes about {expectedSec} seconds.
          </p>

          {grid === null ? (
            <p className="hint">
              No rhythm reached this track: nothing was measured and no family is recorded for it,
              so there is no tempo to cut to. Measure a recording or pick a rhythm, then generate
              again.
            </p>
          ) : (
            <p className="hint">
              {gridPlan(grid)} The title card reads “{cardTitle}”.
            </p>
          )}

          {servedHere ? null : (
            <p className="hint">
              This track is still streaming from the generator that made it, and the renderer only
              opens audio held on this machine, so expect it to refuse. Tracks this app serves itself
              render fine.
            </p>
          )}

          <button
            className="video-submit"
            type="button"
            data-working={String(working)}
            disabled={working || grid === null}
            onClick={() => {
              void renderVideo();
            }}
          >
            {working ? 'Rendering…' : 'Render the video'}
          </button>
        </>
      ) : (
        <>
          {/* Native controls, for the reason the audio player has them: a
              demonstration is the wrong place to find out that a hand-built
              scrubber misbehaves on the venue's browser. */}
          <video className="video-player" controls preload="metadata" playsInline src={video.videoUrl}>
            Your browser cannot play video.
          </video>

          <p className="video-claim">{gridClaim(video, grid)}</p>

          <p className="hint">{factsFor(video)}</p>

          <a className="video-link" href={video.videoUrl}>
            {video.videoUrl}
          </a>

          <p className="hint">
            The link opens the file; save it from there. It is a plain link on purpose: a download
            this page starts for you is blocked in some viewers, and a link to the path is not.
          </p>
        </>
      )}

      {status !== null ? (
        <div className="status" data-tone={tone} role="status" aria-live="polite">
          <p>{status}</p>
        </div>
      ) : null}
    </section>
  );
}
