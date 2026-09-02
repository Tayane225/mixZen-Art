import { TrackResult } from '../../components/TrackResult';
import type { GeneratedTrack } from '../../lib/generation/types';

/** TEMPORARY — a harness for eyeballing MakeVideo's states. Delete after use. */

const track: GeneratedTrack = {
  audioUrl: '/cache/amapiano-en.mp3',
  durationSec: 60,
  provenance: {
    layer: 'cache',
    backend: 'cache',
    generatedAt: '2026-09-01T15:39:42.089Z',
    caption: 'amapiano, deep log-drum bassline, wide shaker patterns, 114 bpm, English vocals',
    model: 'ACE-Step',
    seed: 3363313784,
  },
};

const remote: GeneratedTrack = {
  ...track,
  audioUrl: 'https://example.hf.space/gradio_api/file=/tmp/out.mp3',
  provenance: { ...track.provenance, layer: 'live' },
};

export default function VideoCheck() {
  return (
    <main className="shell" style={{ display: 'grid', gap: '2rem', paddingBottom: '4rem' }}>
      <div style={{ maxWidth: '46rem' }}>
        <h2>measured</h2>
        <TrackResult
          track={track}
          title="Nightfall in Yaoundé"
          rhythmSlug="afrobeat"
          rhythm={{
            tempoBpm: 117.3,
            downbeatOffsetMs: 240,
            pulsesPerBar: 4,
            meterMeasured: true,
          }}
        />
      </div>

      <div style={{ maxWidth: '46rem' }}>
        <h2>family only</h2>
        <TrackResult track={track} title="" rhythmSlug="bikutsi" />
      </div>

      <div style={{ maxWidth: '46rem' }}>
        <h2>nothing to cut to</h2>
        <TrackResult track={track} />
      </div>

      <div style={{ maxWidth: '46rem' }}>
        <h2>remote audio</h2>
        <TrackResult track={remote} title="Lagos Midnight" rhythmSlug="afrobeat" />
      </div>
    </main>
  );
}
