'use client';

import { useCallback, useEffect, useRef, useState } from 'react';

import { MIN_LABEL_CONFIDENCE } from '@repo/core/caption.ts';
import { SELECTABLE_LANGUAGES, languageName } from '@repo/core/languages.ts';
import type { RhythmProfile, TaxonomyEntry } from '@repo/core/schemas.ts';
import {
  GENRE_PRESETS,
  SEED_TAXONOMY,
  resolveFamily,
} from '@repo/core/taxonomy.ts';

import { AnalyserStatus, useAnalyserStatus } from '../components/AnalyserStatus';
import { RhythmNaming, namingOutcome } from '../components/RhythmNaming';
import { RhythmWheel } from '../components/RhythmWheel';
import { StylePicker, type StyleGroup } from '../components/StylePicker';
import { TrackResult } from '../components/TrackResult';
import { UploadGroove, type UploadTone } from '../components/UploadGroove';
import { readAnalysisEvents } from '../lib/analysis/ndjson';
import type { BeatsEvent, GrooveEvent, Measurement } from '../lib/analysis/types';
import { refusalMessage, withNothingSaved } from '../lib/generation/refusal';
import type { GeneratedTrack } from '../lib/generation/types';
import sampleProfile from '../lib/sample-profile.json';

type Tone = 'idle' | 'working' | 'error';

/**
 * Where the rhythm driving generation came from. Three, not two: a name the
 * analyser stood behind and a name a person supplied are both usable, and
 * saying which is which is the difference between a measurement and an opinion.
 */
type RhythmSource = 'library' | 'measured' | 'named';

/**
 * What has landed so far for the recording being measured right now.
 *
 * The decoded event is not kept: it says how long the file is and which excerpt
 * is about to be measured, both of which are reported as they arrive and then
 * superseded by the Measurement, which is the one that says what was actually
 * used. Storing it would mean keeping a figure the analyser may still revise.
 */
interface Run {
  id: number;
  fileName: string;
  startedAt: number;
  beats: BeatsEvent | null;
  groove: GrooveEvent | null;
}

/**
 * A finished measurement. The beats event is kept because `meterMeasured` and
 * `pulsesPerBar` live only there — RhythmProfile carries the meter but not
 * whether it was read off bar lines or defaulted to.
 */
interface Measured {
  id: number;
  fileName: string;
  beats: BeatsEvent | null;
  profile: RhythmProfile;
  measurement: Measurement;
}

/** Everything the wheel is told, and one line saying where it came from. */
interface WheelView {
  fingerprint: readonly number[] | undefined;
  pulsesPerBar: number | undefined;
  tempoBpm: number | undefined;
  label: string | null | undefined;
  awaiting: string;
  drawId: string | number;
  source: string;
}

/** Sorted by the name people read, not by the code they never see. */
const LANGUAGE_OPTIONS = SELECTABLE_LANGUAGES.map((code) => ({
  code,
  name: languageName(code),
})).sort((a, b) => a.name.localeCompare(b.name));

const RHYTHM_REGIONS = [...new Set(SEED_TAXONOMY.map((entry) => entry.region))];

const STYLE_GROUPS: readonly StyleGroup[] = [
  ...RHYTHM_REGIONS.map((region) => ({
    label: region,
    entries: SEED_TAXONOMY.filter((entry) => entry.region === region),
  })),
  { label: 'Contemporary genres', entries: GENRE_PRESETS },
];

const DURATION_OPTIONS = [60, 90, 120, 180, 240] as const;

/** About thirty a second. Fast enough to read as motion, slow enough to leave
 *  the two cores to the analyser, which is still working while this runs. */
const SWEEP_FRAME_MS = 33;

function familyFor(name: string | null): TaxonomyEntry | null {
  if (name === null || name.trim() === '') return null;
  // resolveFamily handles slugs, display names, accents and aliases
  // (`ragae` → reggae-one-drop, `coupe decale` → coupe-decale).
  return resolveFamily(name);
}

function clock(seconds: number): string {
  const whole = Math.max(0, Math.round(seconds));
  return `${Math.floor(whole / 60)}:${String(whole % 60).padStart(2, '0')}`;
}

function field(body: unknown, key: string): unknown {
  return typeof body === 'object' && body !== null ? (body as Record<string, unknown>)[key] : null;
}

function stringField(body: unknown, key: string): string | null {
  const value = field(body, key);
  return typeof value === 'string' && value !== '' ? value : null;
}

function numberField(body: unknown, key: string): number | null {
  const value = field(body, key);
  return typeof value === 'number' && Number.isFinite(value) ? value : null;
}

/**
 * What a response that is not a stream of measurements is saying.
 *
 * The analyser answers 503 with its readiness body while it is warming and 429
 * with a sentence when it is already measuring something, and the route
 * forwards both untouched. Reading either as NDJSON would report a broken wire
 * for a service that answered perfectly clearly.
 */
async function plainAnswer(response: Response): Promise<string> {
  const body: unknown = await response.json().catch(() => null);

  const message = stringField(body, 'message');
  if (message !== null) return message;

  if (stringField(body, 'status') === 'warming') {
    const elapsed = numberField(body, 'warmupElapsedSec');
    const expected = numberField(body, 'warmupExpectedSec');
    return elapsed !== null && expected !== null
      ? `The analyser is still warming (${Math.round(elapsed)}s of about ${Math.round(expected)}s) and refused the file. Nothing was measured.`
      : 'The analyser is still warming and refused the file. Nothing was measured.';
  }

  const detail = stringField(body, 'detail');
  if (detail !== null) return detail;

  return `The analyser answered ${response.status} instead of a stream of measurements.`;
}

export default function Studio() {
  const analyser = useAnalyserStatus();

  const [title, setTitle] = useState('');
  const [prompt, setPrompt] = useState('');
  const [lyrics, setLyrics] = useState('');
  const [language, setLanguage] = useState('en');
  const [rhythm, setRhythm] = useState(sampleProfile.label);
  const [durationSec, setDurationSec] = useState<number>(60);
  const [rhythmSource, setRhythmSource] = useState<RhythmSource>('library');
  const [tone, setTone] = useState<Tone>('idle');
  const [track, setTrack] = useState<GeneratedTrack | null>(null);
  const [message, setMessage] = useState(
    'Nothing generated yet. Claude writes the score, then this machine plays it; expect a minute or two.',
  );

  const [run, setRun] = useState<Run | null>(null);
  const [measured, setMeasured] = useState<Measured | null>(null);
  const [note, setNote] = useState<{ text: string; tone: UploadTone } | null>(null);
  const [handName, setHandName] = useState('');
  const [progress, setProgress] = useState<number | undefined>(undefined);
  const [elapsedSec, setElapsedSec] = useState(0);

  const runIdRef = useRef(0);
  const abortRef = useRef<AbortController | null>(null);

  useEffect(() => () => abortRef.current?.abort(), []);

  const startedAt = run?.startedAt ?? null;
  useEffect(() => {
    if (startedAt === null) {
      setElapsedSec(0);
      return;
    }

    // Seconds already spent, not a fraction of a job whose length nobody knows
    // until it ends. It is here because the first stage takes ten seconds and
    // a still screen for ten seconds reads as a hung machine.
    const timer = window.setInterval(
      () => setElapsedSec(Math.floor((Date.now() - startedAt) / 1000)),
      1_000,
    );
    return () => window.clearInterval(timer);
  }, [startedAt]);

  const beats = run?.beats ?? null;
  useEffect(() => {
    // The playhead is a metronome at the measured tempo, not a progress bar. It
    // starts when the beat grid lands, sweeps one bar per revolution, and stops
    // when the analysis does — so what it shows is a reading of the recording
    // rather than a guess about how much work is left.
    if (beats === null || !beats.meterMeasured || beats.pulsesPerBar < 1 || beats.tempoBpm <= 0) {
      return;
    }
    // globals.css neutralises CSS animation under this preference; a loop
    // driven from script has to check it itself.
    if (window.matchMedia('(prefers-reduced-motion: reduce)').matches) return;

    const barMs = (beats.pulsesPerBar * 60_000) / beats.tempoBpm;
    const from = performance.now();
    let last = 0;
    let frame = 0;

    const step = (now: number): void => {
      frame = window.requestAnimationFrame(step);
      if (now - last < SWEEP_FRAME_MS) return;
      last = now;
      setProgress(((now - from) % barMs) / barMs);
    };

    frame = window.requestAnimationFrame(step);

    return () => {
      window.cancelAnimationFrame(frame);
      setProgress(undefined);
    };
  }, [beats]);

  const analyse = useCallback(
    async (file: File): Promise<void> => {
      const id = runIdRef.current + 1;
      runIdRef.current = id;
      abortRef.current?.abort();
      const controller = new AbortController();
      abortRef.current = controller;

      // Accumulated here as well as in state, because the done event has to be
      // paired with the beats event that preceded it and a state setter cannot
      // be read back.
      const partial: Run = {
        id,
        fileName: file.name,
        startedAt: Date.now(),
        beats: null,
        groove: null,
      };

      setRun({ ...partial });
      setNote({
        text: `Measuring ${file.name}. Tempo and meter land first, usually about ten seconds in.`,
        tone: 'working',
      });

      const body = new FormData();
      body.append('file', file, file.name);

      try {
        const response = await fetch('/api/rhythm', {
          method: 'POST',
          body,
          signal: controller.signal,
        });

        if (!(response.headers.get('content-type') ?? '').includes('ndjson')) {
          throw new Error(await plainAnswer(response));
        }
        if (!response.body) throw new Error('The analyser answered with no body to read.');

        for await (const event of readAnalysisEvents(response.body)) {
          // A second upload supersedes this one; its events are not this file's.
          if (runIdRef.current !== id) return;

          if (event.stage === 'error') throw new Error(event.message);

          if (event.stage === 'done') {
            setMeasured({
              id,
              fileName: file.name,
              beats: partial.beats,
              profile: event.profile,
              measurement: event.measurement,
            });
            setRun(null);
            setHandName('');

            const family = familyFor(event.profile.label);
            if (family !== null && event.profile.labelConfidence >= MIN_LABEL_CONFIDENCE) {
              setRhythm(family.slug);
              setRhythmSource('measured');
            } else {
              // Either the analyser declined to name it, or it named it too
              // quietly for the caption to repeat. Either way the measurement
              // cannot pick a family on its own, and pretending otherwise would
              // hand the generator a guess dressed as a reading.
              setRhythmSource('library');
            }

            setNote({
              text: `Measured ${file.name}: ${Math.round(event.profile.tempoBpm)} bpm, ${event.profile.meter}.`,
              tone: 'idle',
            });
            return;
          }

          switch (event.stage) {
            case 'decoded':
              setNote({
                text: `${file.name} runs ${event.sourceDurationSec.toFixed(1)}s. Measuring ${(event.excerpt.endSec - event.excerpt.startSec).toFixed(1)}s of it from ${clock(event.excerpt.startSec)}.`,
                tone: 'working',
              });
              break;

            case 'beats':
              partial.beats = event;
              setNote({
                text: event.meterMeasured
                  ? 'Tempo, meter and the beat grid measured. The fingerprint is next.'
                  : 'Tempo measured. No bar lines found, so the meter is a default rather than a reading. The fingerprint is next.',
                tone: 'working',
              });
              break;

            case 'groove':
              partial.groove = event;
              setNote({ text: 'Fingerprint measured. The name is the last step.', tone: 'working' });
              break;
          }

          setRun({ ...partial });
        }

        throw new Error('The analyser closed the stream without a result.');
      } catch (cause) {
        if (controller.signal.aborted || runIdRef.current !== id) return;

        setRun(null);
        const reason =
          cause instanceof Error
            ? cause.message
            : 'The analysis stopped for a reason this page could not read.';
        // The earlier measurement is deliberately left standing: this file
        // failed, which says nothing about the one measured before it.
        setNote({
          text:
            measured === null
              ? reason
              : `${reason} The wheel still shows the earlier measurement of ${measured.fileName}.`,
          tone: 'error',
        });
      }
    },
    [measured],
  );

  async function generate(event: React.FormEvent) {
    event.preventDefault();
    setTone('working');
    setTrack(null);
    setMessage(
      `Asking Claude to compose ${clock(durationSec)} of music in this style, then playing its score on this machine. This usually takes a minute or two.`,
    );

    try {
      // The measurement goes with the request whenever the upload is what is
      // driving — the route prefers its real tempo and meter over the family's
      // typical figures. When the menu is driving there is nothing measured to
      // send, and sending a profile from an unrelated file would caption the
      // song with a tempo nobody asked for.
      const response = await fetch('/api/songs', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({
          title,
          prompt,
          lyrics,
          language,
          rhythm,
          durationSec,
          profile: rhythmSource === 'library' ? null : (measured?.profile ?? null),
        }),
      });

      if (!response.ok) {
        const detail: unknown = await response.json().catch(() => null);
        throw new Error(refusalMessage(detail, response.statusText));
      }

      const result = (await response.json()) as GeneratedTrack;
      setTrack(result);
      setTone('idle');
      setMessage(
        result.provenance.layer === 'live'
          ? 'Done.'
          : (result.libraryReason ??
              'The live generator did not answer, so this came from the library.'),
      );
    } catch (cause) {
      setTone('error');
      setMessage(cause instanceof Error ? withNothingSaved(cause.message) : 'Generation failed.');
    }
  }

  const machineFamily = measured === null ? null : familyFor(measured.profile.label);
  const machineNamed =
    measured !== null &&
    measured.profile.label !== null &&
    measured.profile.labelConfidence >= MIN_LABEL_CONFIDENCE;
  const handFamily = familyFor(handName);

  /** The family the measurement points at, and whose word it is. */
  const fromFile: { family: TaxonomyEntry; source: RhythmSource } | null =
    handFamily !== null
      ? { family: handFamily, source: 'named' }
      : machineNamed && machineFamily !== null
        ? { family: machineFamily, source: 'measured' }
        : null;

  const nameOnWheel = fromFile === null ? null : fromFile.family.displayName;

  const wheel: WheelView =
    run !== null
      ? {
          fingerprint: run.groove?.grooveFingerprint,
          // Only ever the measured count. Before the beat grid there are no
          // pulses at all, and an unmeasured meter is the analyser's default.
          pulsesPerBar:
            run.beats !== null && run.beats.meterMeasured ? run.beats.pulsesPerBar : undefined,
          tempoBpm: run.beats?.tempoBpm,
          label: undefined,
          awaiting: 'still measuring',
          drawId: run.id,
          source: `Measuring ${run.fileName}, ${elapsedSec}s so far.`,
        }
      : measured !== null
        ? {
            fingerprint: measured.profile.grooveFingerprint,
            pulsesPerBar:
              measured.beats !== null && measured.beats.meterMeasured
                ? measured.beats.pulsesPerBar
                : undefined,
            tempoBpm: measured.profile.tempoBpm,
            label: nameOnWheel,
            awaiting: 'unnamed rhythm',
            drawId: measured.id,
            source: `Measured from ${measured.fileName}.`,
          }
        : {
            fingerprint: sampleProfile.grooveFingerprint,
            pulsesPerBar: sampleProfile.pulsesPerBar,
            tempoBpm: sampleProfile.tempoBpm,
            label: sampleProfile.label,
            awaiting: 'awaiting a rhythm',
            drawId: 'sample',
            source:
              'A recording measured earlier by the rhythm service, kept as an example. Upload one to replace it.',
          };

  const outcome = measured === null ? null : namingOutcome(measured.profile);

  // Offered whenever the machine's naming cannot drive generation on its own —
  // which on this hardware is the usual case, not the exception.
  const needsHandName = measured !== null && !(outcome === 'named' && machineFamily !== null);

  function nameByHand(slug: string): void {
    setHandName(slug);
    if (slug === '') {
      setRhythmSource('library');
      return;
    }
    setRhythm(slug);
    setRhythmSource('named');
  }

  return (
    <main>
      <section className="hero">
        <div className="stage">
          <RhythmWheel
            fingerprint={wheel.fingerprint}
            pulsesPerBar={wheel.pulsesPerBar}
            tempoBpm={wheel.tempoBpm}
            label={wheel.label}
            awaiting={wheel.awaiting}
            drawId={wheel.drawId}
            progress={progress}
          />

          <p className="wheel-source">{wheel.source}</p>

          <AnalyserStatus status={analyser} />

          <UploadGroove
            onAccept={(file) => {
              void analyse(file);
            }}
            onRefuse={(text) => setNote({ text, tone: 'error' })}
            busy={run !== null}
            analyser={analyser}
            note={note?.text ?? null}
            noteTone={note?.tone ?? 'idle'}
          />

          {run === null && measured !== null ? (
            <div className="panel">
              <dl className="readings">
                <div>
                  <dt>Tempo</dt>
                  <dd>
                    {Math.round(measured.profile.tempoBpm)} bpm{' '}
                    <span className="hint">
                      confidence {measured.profile.tempoConfidence.toFixed(2)}
                    </span>
                  </dd>
                </div>

                <div>
                  <dt>Meter</dt>
                  <dd>
                    {measured.profile.meter}
                    {measured.beats === null ? (
                      <span className="hint">
                        {' '}
                        · the analyser sent no beat grid for this recording, so nothing is marked as
                        a pulse.
                      </span>
                    ) : measured.beats.meterMeasured ? (
                      measured.beats.meterBasis === 'additive' ? (
                        <span className="hint">
                          {' '}
                          · inferred from uneven beat lengths: {measured.beats.pulsesPerBar} beats a
                          bar, one of them half again as long — an additive meter
                        </span>
                      ) : measured.beats.meterBasis === 'compound' ? (
                        <span className="hint">
                          {' '}
                          · {measured.beats.pulsesPerBar} beats a bar, each dividing in three — a
                          compound meter
                        </span>
                      ) : (
                        <> · {measured.beats.pulsesPerBar} pulses a bar</>
                      )
                    ) : (
                      <span className="hint">
                        {' '}
                        · the tracker found no bar lines, so this is the analyser’s default rather
                        than a reading of your recording. Nothing is marked as a pulse on the wheel.
                      </span>
                    )}
                  </dd>
                </div>

                <div>
                  <dt>Swing</dt>
                  <dd>
                    {measured.profile.swingRatio.toFixed(2)}{' '}
                    <span className="hint">0.50 is straight</span>
                  </dd>
                </div>

                <div>
                  <dt>Syncopation</dt>
                  <dd>{measured.profile.syncopationIndex.toFixed(2)}</dd>
                </div>
              </dl>

              <div className="naming" data-outcome={outcome}>
                <RhythmNaming profile={measured.profile} />

                {needsHandName ? (
                  <div className="field">
                    <label htmlFor="hand-name">Name it yourself</label>
                    <select
                      id="hand-name"
                      value={handName}
                      onChange={(e) => nameByHand(e.target.value)}
                    >
                      <option value="">Leave it unnamed</option>
                      {SEED_TAXONOMY.map((entry) => (
                        <option key={entry.slug} value={entry.slug}>
                          {entry.displayName}
                        </option>
                      ))}
                    </select>
                    {handFamily !== null ? (
                      <p className="hint">
                        {handFamily.displayName} is your name for this recording, not the analyser’s.
                        Nothing about the measurement above changes.
                      </p>
                    ) : null}
                  </div>
                ) : null}
              </div>

              <p className="hint">
                Measured {measured.measurement.analyzedDurationSec.toFixed(1)}s of a{' '}
                {measured.measurement.sourceDurationSec.toFixed(1)}s recording, from{' '}
                {clock(measured.measurement.excerpt.startSec)}, in{' '}
                {(measured.measurement.elapsedMs / 1000).toFixed(1)}s ·{' '}
                {measured.measurement.analyzerVersion}
                {measured.measurement.cacheHit
                  ? ' · these figures come from a previous run on this identical file, not from a fresh measurement'
                  : ''}
              </p>
            </div>
          ) : null}
        </div>

        <div className="hero-copy">
          <span className="eyebrow data">
            {SEED_TAXONOMY.length} rhythms across {RHYTHM_REGIONS.length} regions, plus{' '}
            {GENRE_PRESETS.length} contemporary genres
          </span>
          <h1>Music that keeps the world’s time.</h1>
          <p>
            Upload a groove or pick one from the library. mixZen Art measures its tempo, meter and
            accent placement, writes a song that follows it, then cuts a video to the same beats.
          </p>

          <form className="composer" onSubmit={generate}>
            <div className="field">
              <label htmlFor="title">Title</label>
              <input
                id="title"
                value={title}
                onChange={(e) => setTitle(e.target.value)}
                placeholder="Nightfall in Yaoundé"
              />
            </div>

            <div className="field">
              <label htmlFor="prompt">Mood and instruments</label>
              <input
                id="prompt"
                value={prompt}
                onChange={(e) => setPrompt(e.target.value)}
                placeholder="warm, unhurried, log drum and rhodes"
              />
            </div>

            <div className="row">
              <div className="field">
                <label id="style-label" htmlFor="rhythm">
                  Style
                </label>
                <StylePicker
                  id="rhythm"
                  labelId="style-label"
                  value={rhythm}
                  groups={STYLE_GROUPS}
                  onChange={(slug) => {
                    setRhythm(slug);
                    setRhythmSource('library');
                  }}
                />
              </div>

              <div className="field">
                <label htmlFor="language">Sung in</label>
                <select
                  id="language"
                  value={language}
                  onChange={(e) => setLanguage(e.target.value)}
                >
                  {LANGUAGE_OPTIONS.map(({ code, name }) => (
                    <option key={code} value={code}>
                      {name}
                    </option>
                  ))}
                </select>
              </div>

              <div className="field">
                <label htmlFor="duration">Length</label>
                <select
                  id="duration"
                  value={durationSec}
                  onChange={(e) => setDurationSec(Number(e.target.value))}
                >
                  {DURATION_OPTIONS.map((seconds) => (
                    <option key={seconds} value={seconds}>
                      {clock(seconds)}
                      {seconds === 60 ? ' (standard)' : ''}
                    </option>
                  ))}
                </select>
              </div>
            </div>

            <p className="drive" data-source={rhythmSource}>
              {rhythmSource === 'measured' && machineFamily !== null ? (
                <>
                  Your measurement is driving this: the analyser named it{' '}
                  <strong>{machineFamily.displayName}</strong>.
                </>
              ) : rhythmSource === 'named' && handFamily !== null ? (
                <>
                  Your measurement is driving this, under the name you gave it:{' '}
                  <strong>{handFamily.displayName}</strong>.
                </>
              ) : measured !== null ? (
                <>The wheel shows your measurement, but the menu is what drives generation.</>
              ) : (
                <>Nothing measured yet, so the menu drives generation.</>
              )}{' '}
              {measured !== null ? (
                <>
                  The caption carries the style’s typical tempo and meter, not the{' '}
                  {Math.round(measured.profile.tempoBpm)} bpm on the wheel.
                </>
              ) : null}{' '}
              {fromFile !== null && rhythmSource === 'library' ? (
                <button
                  type="button"
                  className="link"
                  onClick={() => {
                    setRhythm(fromFile.family.slug);
                    setRhythmSource(fromFile.source);
                  }}
                >
                  Use {fromFile.family.displayName}, from your recording
                </button>
              ) : null}
            </p>

            <div className="field">
              <label htmlFor="lyrics">Lyrics (optional)</label>
              <textarea
                id="lyrics"
                value={lyrics}
                onChange={(e) => setLyrics(e.target.value)}
                placeholder={'[Verse]\nyour words here'}
              />
              <p className="hint">
                Claude composes the song and this app’s synthesizer plays it, so nothing is sung:
                lyrics shape the lead melody’s phrasing. A pre-made library track may still have
                vocals.
              </p>
            </div>

            <button className="generate" type="submit" disabled={tone === 'working'}>
              {tone === 'working' ? 'Generating…' : 'Generate the song'}
            </button>
          </form>

          <div className="status" data-tone={tone} role="status" aria-live="polite">
            <p>{message}</p>
          </div>

          {track && (
            // The song's tempo and meter travel with it on the server now (the
            // songs route records the brief it was generated from), so the
            // video panels need only the song, not a measurement passed here.
            <TrackResult track={track} title={title} rhythmSlug={rhythm} />
          )}
        </div>
      </section>
    </main>
  );
}
