import { describe, expect, it } from 'vitest';

import type { TaxonomyEntry } from '@repo/core/schemas.ts';

import type { RenderedVideo } from '../lib/video/types.ts';
import {
  estimateRenderSeconds,
  failureFrom,
  gridClaim,
  gridFor,
  gridPlan,
  type Grid,
  type MeasuredRhythm,
} from './video.ts';

function family(over: Partial<TaxonomyEntry> = {}): TaxonomyEntry {
  return {
    slug: 'bikutsi',
    displayName: 'Bikutsi',
    region: 'West and Central Africa',
    description: 'Fast Cameroonian six-eight groove built on triplet log-drum patterns.',
    typicalMeter: '6/8',
    typicalTempoRange: [120, 180],
    ...over,
  };
}

function measured(over: Partial<MeasuredRhythm> = {}): MeasuredRhythm {
  return { tempoBpm: 117.3, downbeatOffsetMs: 240, pulsesPerBar: 4, meterMeasured: true, ...over };
}

/** The cases below all supply enough to build one, and read better without a null check. */
function grid(rhythm: MeasuredRhythm | null, entry: TaxonomyEntry | null): Grid {
  const built = gridFor(rhythm, entry);
  if (built === null) throw new Error('expected a grid to project from');
  return built;
}

function rendered(over: Partial<RenderedVideo> = {}): RenderedVideo {
  return {
    videoUrl: '/video/abc.mp4',
    durationSec: 60,
    renderedAt: '2026-09-02T08:14:00.000Z',
    gridSource: 'projected',
    tempoBpm: 117.3,
    beatCount: 117,
    elapsedMs: 31_400,
    ...over,
  };
}

describe('gridFor', () => {
  it('projects from the measurement rather than the family when both are present', () => {
    const grid = gridFor(measured(), family());
    expect(grid).toMatchObject({ tempoBpm: 117.3, downbeatOffsetMs: 240, source: 'measured' });
  });

  it('sends four beats a bar when the meter was the analyser’s default', () => {
    // The analyser reports pulsesPerBar even where it found no bar lines, and
    // passing that on would make a default look like a reading.
    const grid = gridFor(measured({ meterMeasured: false, pulsesPerBar: 7 }), null);
    expect(grid).toMatchObject({ pulsesPerBar: 4, barsMeasured: false });
  });

  it('falls back to the midpoint of the family’s range, which is what the caption carried', () => {
    expect(gridFor(null, family())).toMatchObject({ tempoBpm: 150, source: 'family' });
  });

  it('takes the bar length from the family’s typical meter', () => {
    expect(gridFor(null, family())?.pulsesPerBar).toBe(6);
  });

  it('takes four beats a bar from a meter that is not written as a fraction', () => {
    expect(gridFor(null, family({ typicalMeter: '16-beat' }))?.pulsesPerBar).toBe(4);
  });

  it('starts a family grid at the audio, having measured no downbeat', () => {
    expect(gridFor(null, family())?.downbeatOffsetMs).toBe(0);
  });

  it('has nothing to project from when nothing was measured and no family was named', () => {
    expect(gridFor(null, null)).toBeNull();
  });

  it('treats a tempo of zero as no measurement at all', () => {
    expect(gridFor(measured({ tempoBpm: 0 }), family())?.source).toBe('family');
  });
});

describe('estimateRenderSeconds', () => {
  it('gives about half a minute for a one-minute song, at 2.1x realtime', () => {
    expect(estimateRenderSeconds(60)).toBe(30);
  });

  it('rounds to five seconds rather than claiming a figure to the second', () => {
    expect(estimateRenderSeconds(97)).toBe(45);
  });

  it('never promises less than five seconds, however short the song', () => {
    expect(estimateRenderSeconds(1)).toBe(5);
  });
});

describe('failureFrom', () => {
  it('shows the route’s own sentence for a refusal, so a missing ffmpeg names its fix', () => {
    const { text } = failureFrom(400, {
      error: 'ffmpeg not found. Install it or put it on PATH',
    });
    expect(text).toContain('Install it or put it on PATH');
  });

  it('closes the route’s sentence before adding to it', () => {
    const { text } = failureFrom(400, { error: 'audioUrl must be a path this app serves' });
    expect(text).toBe('audioUrl must be a path this app serves. Nothing was rendered.');
  });

  it('says something specific when a refusal arrives with no reason in it', () => {
    expect(failureFrom(400, {}).text).toContain('did not say why');
  });

  it('reads a busy renderer as a wait rather than a fault', () => {
    const { tone, text } = failureFrom(503, { error: 'a render is already running' });
    expect(tone).toBe('busy');
    expect(text).toContain('one video at a time');
  });

  it('points a failed render at the output that explains it', () => {
    expect(failureFrom(500, {}).text).toContain('dev server');
  });

  it('names an answer it was not expecting rather than inventing a cause', () => {
    expect(failureFrom(418, null).text).toContain('418');
  });
});

describe('gridPlan', () => {
  it('says whose tempo the cuts will follow when it is the family’s, not a measurement', () => {
    const plan = gridPlan(grid(null, family()));
    expect(plan).toContain('Nothing was measured');
    expect(plan).toContain('Bikutsi’s typical 150 bpm');
  });

  it('says the bar length is a default when no bar lines were found', () => {
    expect(gridPlan(grid(measured({ meterMeasured: false }), null))).toContain(
      'default rather than a reading',
    );
  });

  it('states the measured tempo plainly when there is one', () => {
    expect(gridPlan(grid(measured(), null))).toBe(
      'The cuts follow the 117 bpm you measured, in bars of 4.',
    );
  });
});

describe('gridClaim', () => {
  it('says the grid is projected and what that costs the viewer', () => {
    const claim = gridClaim(rendered(), grid(measured(), null));
    expect(claim).toContain('not on beats found one by one in this audio');
    expect(claim).toContain('drifts away from the cuts');
  });

  it('names the family’s typical tempo as the source when that is what it was', () => {
    // The bpm printed is the one the renderer reports it used, which is the
    // figure that was sent to it.
    const claim = gridClaim(rendered({ tempoBpm: 150 }), grid(null, family()));
    expect(claim).toContain('Bikutsi’s typical 150 bpm');
  });

  it('stops claiming a projection if the renderer reports it measured the beats', () => {
    const claim = gridClaim(rendered({ gridSource: 'measured' }), grid(measured(), null));
    expect(claim).toContain('found the beats in this audio');
    expect(claim).not.toContain('projected');
  });
});
