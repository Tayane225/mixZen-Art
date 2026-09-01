'use client';

import { useState } from 'react';

import { SELECTABLE_LANGUAGES, languageName } from '@repo/core/languages.ts';
import { SEED_TAXONOMY } from '@repo/core/taxonomy.ts';

import { RhythmWheel } from '../components/RhythmWheel';
import { TrackResult } from '../components/TrackResult';
import type { GeneratedTrack } from '../lib/generation/types';
import sampleProfile from '../lib/sample-profile.json';

type Tone = 'idle' | 'working' | 'error';

/** Sorted by the name people read, not by the code they never see. */
const LANGUAGE_OPTIONS = SELECTABLE_LANGUAGES.map((code) => ({
  code,
  name: languageName(code),
})).sort((a, b) => a.name.localeCompare(b.name));

export default function Studio() {
  const [title, setTitle] = useState('');
  const [prompt, setPrompt] = useState('');
  const [lyrics, setLyrics] = useState('');
  const [language, setLanguage] = useState('en');
  const [rhythm, setRhythm] = useState(sampleProfile.label);
  const [tone, setTone] = useState<Tone>('idle');
  const [track, setTrack] = useState<GeneratedTrack | null>(null);
  const [message, setMessage] = useState(
    'The wheel shows a real fingerprint measured by the rhythm service — 192 bins of onset energy folded onto one bar.',
  );

  async function generate(event: React.FormEvent) {
    event.preventDefault();
    setTone('working');
    setTrack(null);
    setMessage('Writing a caption from the rhythm, then generating. This takes about twenty seconds.');

    try {
      const response = await fetch('/api/songs', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ title, prompt, lyrics, language, rhythm }),
      });

      if (!response.ok) {
        const detail = await response.json().catch(() => ({ error: response.statusText }));
        throw new Error(detail.error ?? 'Generation failed');
      }

      const result = (await response.json()) as GeneratedTrack;
      setTrack(result);
      setTone('idle');
      setMessage(
        result.provenance.layer === 'live'
          ? 'Done.'
          : 'The live generator did not answer, so this came from the library.',
      );
    } catch (cause) {
      setTone('error');
      setMessage(
        cause instanceof Error
          ? `${cause.message}. Nothing was charged and nothing was saved.`
          : 'Generation failed.',
      );
    }
  }

  return (
    <main>
      <section className="hero">
        <RhythmWheel
          fingerprint={sampleProfile.grooveFingerprint}
          pulsesPerBar={sampleProfile.pulsesPerBar}
          tempoBpm={sampleProfile.tempoBpm}
          label={sampleProfile.label}
        />

        <div className="hero-copy">
          <span className="eyebrow data">{SEED_TAXONOMY.length} rhythms, six regions</span>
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
                <label htmlFor="rhythm">Rhythm</label>
                <select id="rhythm" value={rhythm} onChange={(e) => setRhythm(e.target.value)}>
                  {SEED_TAXONOMY.map((entry) => (
                    <option key={entry.slug} value={entry.slug}>
                      {entry.displayName}
                    </option>
                  ))}
                </select>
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
            </div>

            <div className="field">
              <label htmlFor="lyrics">Lyrics — leave empty and they’ll be written for you</label>
              <textarea
                id="lyrics"
                value={lyrics}
                onChange={(e) => setLyrics(e.target.value)}
                placeholder={'[Verse]\nyour words here'}
              />
            </div>

            <button className="generate" type="submit" disabled={tone === 'working'}>
              {tone === 'working' ? 'Generating…' : 'Generate the song'}
            </button>
          </form>

          <div className="status" data-tone={tone} role="status" aria-live="polite">
            <p>{message}</p>
          </div>

          {track && <TrackResult track={track} />}
        </div>
      </section>
    </main>
  );
}
