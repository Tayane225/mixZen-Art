import { describe, expect, it } from 'vitest';

import type { Provenance } from '../../lib/generation/types.ts';
import { clock, formatDate, provenanceBadge, provenanceDetail, rhythmLine } from './describe.ts';

function provenance(overrides: Partial<Provenance> = {}): Provenance {
  return {
    layer: 'live',
    backend: 'zerogpu',
    generatedAt: '2026-08-31T09:00:00.000Z',
    caption: 'makossa, 115 bpm',
    ...overrides,
  };
}

describe('rhythmLine', () => {
  it('names the family a slug belongs to', () => {
    expect(rhythmLine('makossa')).toBe('Makossa');
  });

  it('shows a slug the taxonomy does not know rather than dropping it', () => {
    expect(rhythmLine('gwo-ka')).toBe('gwo-ka');
  });

  it('calls a listing with no family an unnamed groove', () => {
    expect(rhythmLine(null)).toBe('Unnamed groove');
  });
});

describe('provenanceBadge', () => {
  it('separates a track generated on the spot from one served from the library', () => {
    expect(provenanceBadge(provenance())).not.toBe(provenanceBadge(provenance({ layer: 'cache' })));
  });
});

describe('provenanceDetail', () => {
  it('names the model that made a live track', () => {
    expect(provenanceDetail(provenance({ model: 'ACE-Step' }))).toContain('ACE-Step');
  });

  it('falls back to the backend when no model was recorded', () => {
    expect(provenanceDetail(provenance())).toContain('zerogpu');
  });

  it('dates a cached track to when it was generated, not when it was published', () => {
    const line = provenanceDetail(
      provenance({ layer: 'cache', generatedAt: '2026-08-12T00:00:00.000Z' }),
    );

    expect(line).toContain('12 August');
  });

  it('says the date is unknown rather than printing an invalid one', () => {
    expect(provenanceDetail(provenance({ generatedAt: 'not a date' }))).toContain('unknown date');
  });
});

describe('formatDate', () => {
  it('reads as a date a visitor can place', () => {
    expect(formatDate('2026-09-01T12:00:00.000Z')).toBe('1 September');
  });
});

describe('clock', () => {
  it('pads the seconds so 1:05 does not read as 1:5', () => {
    expect(clock(65)).toBe('1:05');
  });

  it('rounds a fractional duration to the nearest second', () => {
    expect(clock(59.6)).toBe('1:00');
  });
});
