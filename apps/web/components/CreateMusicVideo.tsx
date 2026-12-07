'use client';

import { useCallback, useEffect, useRef, useState } from 'react';

import type { GeneratedTrack } from '../lib/generation/types';
import type { VideoEstimate } from '../lib/video/jobs/create';
import type { JobView } from '../lib/video/jobs/view';
import { VIDEO_STYLE_LABELS, VIDEO_STYLES, type VideoStyle } from '../lib/video/ltx/prompt';

/**
 * Making a music video of the song just generated.
 *
 * Three kinds of video, never confused with each other: scenes Claude draws
 * and this machine animates to the beat (paid per token), an AI video the LTX
 * model generates from the song itself (paid, remote), and the procedural
 * video ffmpeg cuts on this machine (free, local, no AI). The paid paths show
 * the estimate - what it costs at most and where that price comes from - and
 * start nothing until the user confirms that figure. Progress is the job's
 * real progress, polled from the server; the job keeps running if this page
 * is closed.
 */

type Phase = 'closed' | 'configuring' | 'confirming' | 'running' | 'done' | 'failed';

const TIERS = [
  { key: '720p', label: '720p (1280×720)' },
  { key: '1080p', label: '1080p (1920×1080)' },
  { key: '1440p', label: '1440p (2560×1440)' },
  { key: '4k', label: '4K (3840×2160)' },
] as const;

const STATUS_WORDS: Readonly<Record<string, string>> = {
  queued: 'Waiting to start',
  preparing: 'Cutting the song into segments',
  uploading: 'Sending audio to the provider',
  generating: 'Generating',
  assembling: 'Assembling the segments onto the original song',
  completed: 'Finished',
  failed: 'Failed',
  cancelled: 'Cancelled',
};

const POLL_MS = 3_000;

function money(usd: number): string {
  return `$${usd.toFixed(2)}`;
}

function newKey(): string {
  return crypto.randomUUID();
}

async function errorOf(response: Response): Promise<string> {
  const body: unknown = await response.json().catch(() => null);
  const error =
    typeof body === 'object' && body !== null ? (body as Record<string, unknown>)['error'] : null;
  return typeof error === 'string' ? error : `The server answered ${response.status}.`;
}

export function CreateMusicVideo({
  track,
  onJob,
}: {
  track: GeneratedTrack;
  /** Told about the latest job, so a finished video can be attached when publishing. */
  onJob?: (job: JobView | null) => void;
}) {
  const songId = track.songId ?? null;
  const [phase, setPhase] = useState<Phase>('closed');
  const [provider, setProvider] = useState<'claude' | 'ltx' | 'procedural'>('claude');
  const [style, setStyle] = useState<VideoStyle>('cinematic');
  const [prompt, setPrompt] = useState('');
  const [model, setModel] = useState<'ltx-2-5-fast' | 'ltx-2-5-pro'>('ltx-2-5-fast');
  const [tier, setTier] = useState<string>('720p');
  const [continuous, setContinuous] = useState(true);
  const [estimate, setEstimate] = useState<VideoEstimate | null>(null);
  const [note, setNote] = useState<string | null>(null);
  const [job, setJob] = useState<JobView | null>(null);
  const [retryCost, setRetryCost] = useState<number | null>(null);
  const key = useRef<string>(newKey());
  // Held in a ref so a parent passing a fresh callback each render does not
  // restart the polling interval every time.
  const reportJob = useRef(onJob);
  reportJob.current = onJob;

  const options = useCallback(
    () => ({
      provider,
      style,
      prompt,
      model,
      resolution: tier,
      fps: 24,
      continuity: continuous ? 'chained' : 'independent',
    }),
    [provider, style, prompt, model, tier, continuous],
  );

  // The estimate follows every change of option, so the figure on screen is
  // always the one that would be confirmed.
  useEffect(() => {
    if (phase !== 'configuring' || songId === null) return;
    const controller = new AbortController();
    const timer = window.setTimeout(async () => {
      try {
        const response = await fetch(`/api/songs/${songId}/videos/estimate`, {
          method: 'POST',
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify(options()),
          signal: controller.signal,
        });
        if (!response.ok) {
          setEstimate(null);
          setNote(await errorOf(response));
          return;
        }
        const next = (await response.json()) as VideoEstimate;
        setEstimate(next);
        setNote(null);
        if (!next.available && provider !== 'procedural') setNote(next.unavailableReason);
      } catch {
        if (!controller.signal.aborted) setNote('The estimate could not be fetched.');
      }
    }, 250);
    return () => {
      controller.abort();
      window.clearTimeout(timer);
    };
  }, [phase, songId, options, provider]);

  // Poll the job while it runs. The interval stops when the job ends.
  useEffect(() => {
    if (phase !== 'running' || job === null) return;
    const timer = window.setInterval(async () => {
      const response = await fetch(`/api/video-jobs/${job.id}`).catch(() => null);
      if (!response?.ok) return;
      const next = (await response.json()) as JobView;
      setJob(next);
      reportJob.current?.(next);
      if (next.status === 'completed') setPhase('done');
      if (next.status === 'failed' || next.status === 'cancelled') setPhase('failed');
    }, POLL_MS);
    return () => window.clearInterval(timer);
  }, [phase, job]);

  async function start(): Promise<void> {
    if (songId === null || estimate === null) return;
    setNote('Starting…');
    const response = await fetch(`/api/songs/${songId}/videos`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        ...options(),
        idempotencyKey: key.current,
        confirmedCostUsd: estimate.costUsd,
      }),
    }).catch(() => null);
    if (response === null) {
      setNote('The request never reached the server. Nothing was started or charged.');
      return;
    }
    const body: unknown = await response.json().catch(() => null);
    if (response.status === 409) {
      // The plan changed between estimate and confirmation; show the new figure.
      setNote(String((body as { error?: string } | null)?.error ?? 'The estimate changed.'));
      setPhase('configuring');
      return;
    }
    if (!response.ok) {
      setNote(String((body as { error?: string } | null)?.error ?? `The server answered ${response.status}.`));
      return;
    }
    const next = (body as { job: JobView }).job;
    setJob(next);
    reportJob.current?.(next);
    setNote(null);
    setPhase(next.status === 'completed' ? 'done' : 'running');
  }

  async function cancel(): Promise<void> {
    if (job === null) return;
    const response = await fetch(`/api/video-jobs/${job.id}/cancel`, { method: 'POST' }).catch(() => null);
    if (!response) return;
    const body = (await response.json().catch(() => null)) as { job?: JobView; note?: string } | null;
    if (body?.job) setJob(body.job);
    setNote(body?.note ?? null);
  }

  async function retry(confirmed: number | null): Promise<void> {
    if (job === null) return;
    const response = await fetch(`/api/video-jobs/${job.id}/retry`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ confirmedCostUsd: confirmed }),
    }).catch(() => null);
    if (!response) return;
    const body = (await response.json().catch(() => null)) as {
      job?: JobView;
      error?: string;
      retryCostUsd?: number;
    } | null;
    if (response.status === 409 && typeof body?.retryCostUsd === 'number') {
      setRetryCost(body.retryCostUsd);
      setNote(body.error ?? null);
      return;
    }
    if (!response.ok || !body?.job) {
      setNote(body?.error ?? 'The retry could not be started.');
      return;
    }
    setRetryCost(null);
    setJob(body.job);
    setNote(null);
    setPhase('running');
  }

  function regenerate(): void {
    key.current = newKey();
    setJob(null);
    reportJob.current?.(null);
    setRetryCost(null);
    setNote(null);
    setPhase('configuring');
  }

  if (songId === null) {
    return (
      <section className="video">
        <h3>Music video</h3>
        <p className="hint">
          This track was not recorded as a song in this studio, so a video cannot be made of it.
        </p>
      </section>
    );
  }

  if (phase === 'closed') {
    return (
      <section className="video">
        <button className="action-primary" type="button" onClick={() => setPhase('configuring')}>
          Create Music Video
        </button>
      </section>
    );
  }

  const ltx = provider === 'ltx';
  const paid = provider !== 'procedural';
  const blocked = estimate === null || (paid && !estimate.available);

  return (
    <section className="video" aria-label="Create a music video">
      <h3>Create Music Video</h3>

      {phase === 'configuring' || phase === 'confirming' ? (
        <>
          <fieldset className="choice" disabled={phase === 'confirming'}>
            <legend>Kind of video</legend>
            <label>
              <input
                type="radio"
                name="video-kind"
                checked={provider === 'claude'}
                onChange={() => setProvider('claude')}
              />{' '}
              Designed by Claude (Anthropic API) — paid per use; Claude draws the scenes, this
              machine animates them to the beat
            </label>
            <label>
              <input
                type="radio"
                name="video-kind"
                checked={ltx}
                onChange={() => setProvider('ltx')}
              />{' '}
              AI-generated (LTX audio-to-video) — paid, generated from your song
            </label>
            <label>
              <input
                type="radio"
                name="video-kind"
                checked={provider === 'procedural'}
                onChange={() => setProvider('procedural')}
              />{' '}
              Procedural (ffmpeg on this machine) — free, no AI, stills cut to the beat
            </label>
          </fieldset>

          <div className="row">
            <div className="field">
              <label htmlFor="video-style">Visual style</label>
              <select
                id="video-style"
                value={style}
                disabled={phase === 'confirming'}
                onChange={(e) => setStyle(e.target.value as VideoStyle)}
              >
                {VIDEO_STYLES.map((s) => (
                  <option key={s} value={s}>
                    {VIDEO_STYLE_LABELS[s]}
                  </option>
                ))}
              </select>
            </div>

            {ltx ? (
              <>
                <div className="field">
                  <label htmlFor="video-model">Model</label>
                  <select
                    id="video-model"
                    value={model}
                    disabled={phase === 'confirming'}
                    onChange={(e) => setModel(e.target.value as typeof model)}
                  >
                    <option value="ltx-2-5-fast">LTX-2.5 Fast (default)</option>
                    <option value="ltx-2-5-pro">LTX-2.5 Pro (10-second segments)</option>
                  </select>
                </div>
                <div className="field">
                  <label htmlFor="video-resolution">Resolution</label>
                  <select
                    id="video-resolution"
                    value={tier}
                    disabled={phase === 'confirming'}
                    onChange={(e) => setTier(e.target.value)}
                  >
                    {TIERS.map((t) => (
                      <option key={t.key} value={t.key}>
                        {t.label}
                      </option>
                    ))}
                  </select>
                </div>
              </>
            ) : null}
          </div>

          <div className="field">
            <label htmlFor="video-prompt">Visual prompt (optional)</label>
            <textarea
              id="video-prompt"
              value={prompt}
              maxLength={1200}
              disabled={phase === 'confirming'}
              onChange={(e) => setPrompt(e.target.value)}
              placeholder="night market lights, rain on the street, dancers in silhouette"
            />
          </div>

          {ltx ? (
            <label className="check">
              <input
                type="checkbox"
                checked={continuous}
                disabled={phase === 'confirming'}
                onChange={(e) => setContinuous(e.target.checked)}
              />{' '}
              Keep shots continuous: each segment starts from the last frame of the one before
              (slower, one segment at a time)
            </label>
          ) : null}

          {estimate !== null ? (
            <div className="estimate" aria-live="polite">
              {provider === 'claude' ? (
                <p>
                  <strong>Up to {money(estimate.costUsd)}</strong>: {estimate.planBasis}, then
                  animated on this machine. Billed per token Claude uses, usually much less than
                  that.
                </p>
              ) : ltx ? (
                <p>
                  <strong>{money(estimate.costUsd)}</strong> estimated: {estimate.segments.length}{' '}
                  segment{estimate.segments.length === 1 ? '' : 's'} of up to{' '}
                  {Math.round(Math.max(...estimate.segments.map((s) => s.endSec - s.startSec)))}s,{' '}
                  {estimate.billedSeconds}s billed at {money(estimate.pricePerSecondUsd)}/s (
                  {estimate.planBasis}).
                </p>
              ) : (
                <p>
                  <strong>Free.</strong> Rendered on this machine; a minute of song takes about half
                  a minute.
                </p>
              )}
              {paid && estimate.pricingSource ? (
                <p className="hint">
                  Price from the provider’s published pricing (checked {estimate.pricingCheckedOn})
                  {ltx ? '; each segment is rounded up to a whole second' : ''}. The provider bills the
                  account whose key is configured on this server.
                </p>
              ) : null}
              {estimate.styleNote ? <p className="hint">{estimate.styleNote}</p> : null}
            </div>
          ) : null}

          {phase === 'configuring' ? (
            <button
              className="action-primary"
              type="button"
              disabled={blocked}
              onClick={() => (paid ? setPhase('confirming') : void start())}
            >
              {paid ? 'Review the cost' : 'Render the procedural video'}
            </button>
          ) : (
            <div className="confirm" role="group" aria-label="Confirm the cost">
              {ltx ? (
                <p>
                  Generate this AI video for <strong>{money(estimate?.costUsd ?? 0)}</strong>?
                  Segments already sent to the provider cannot be withdrawn, even if you cancel.
                </p>
              ) : (
                <p>
                  Have Claude design this video, for at most{' '}
                  <strong>{money(estimate?.costUsd ?? 0)}</strong>? Once Claude has started drawing,
                  that request is billed even if you cancel.
                </p>
              )}
              <div className="row">
                <button className="action-primary" type="button" onClick={() => void start()}>
                  Confirm and start
                </button>
                <button className="link" type="button" onClick={() => setPhase('configuring')}>
                  Back
                </button>
              </div>
            </div>
          )}
        </>
      ) : null}

      {phase === 'running' && job !== null ? (
        <div className="job" aria-live="polite">
          <p>
            {job.provider === 'claude' && job.status === 'preparing'
              ? 'Claude is drawing the scenes'
              : (STATUS_WORDS[job.status] ?? job.status)}
            {job.provider === 'ltx' ? ` — ${job.completedSegments} of ${job.segmentCount} segments` : ''}
            {job.cancelRequested && job.status !== 'cancelled' ? ' (cancelling)' : ''}
          </p>
          <progress max={1} value={job.progress} aria-label="Video progress" />
          <p className="hint">
            The job runs on the server: you can leave this page and come back. {job.provenanceLabel}.
          </p>
          <button
            className="link"
            type="button"
            disabled={job.cancelRequested}
            onClick={() => void cancel()}
          >
            Cancel
          </button>
        </div>
      ) : null}

      {phase === 'done' && job?.videoUrl ? (
        <div className="job">
          <video className="video-player" controls preload="metadata" playsInline src={job.videoUrl}>
            Your browser cannot play video.
          </video>
          <p className="video-claim">
            {job.provenanceLabel}
            {job.kind === 'ai' && job.actualCostUsd !== null
              ? ` · ${money(job.actualCostUsd)} by the published price`
              : ''}
          </p>
          {job.styleNote ? <p className="hint">{job.styleNote}</p> : null}
          <div className="row">
            <a className="video-link" href={job.downloadUrl ?? job.videoUrl}>
              Download the video
            </a>
            <button className="link" type="button" onClick={regenerate}>
              Make another version
            </button>
          </div>
        </div>
      ) : null}

      {phase === 'failed' && job !== null ? (
        <div className="job">
          <div className="status" data-tone="error" role="status">
            <p>
              {job.status === 'cancelled'
                ? 'The video was cancelled.'
                : `The video failed: ${job.error?.message ?? 'no reason was given.'}`}
            </p>
          </div>
          <div className="row">
            {job.status === 'failed' ? (
              retryCost === null ? (
                <button className="action-primary" type="button" onClick={() => void retry(null)}>
                  Retry the failed part
                </button>
              ) : (
                <button className="action-primary" type="button" onClick={() => void retry(retryCost)}>
                  Confirm {money(retryCost)} and retry
                </button>
              )
            ) : null}
            <button className="link" type="button" onClick={regenerate}>
              Start over
            </button>
          </div>
        </div>
      ) : null}

      {note !== null ? (
        <div className="status" data-tone="idle" role="status" aria-live="polite">
          <p>{note}</p>
        </div>
      ) : null}
    </section>
  );
}
