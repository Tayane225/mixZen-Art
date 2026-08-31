import { describe, expect, it } from 'vitest';
import { CLAP_EMBEDDING_DIM, GROOVE_FINGERPRINT_LENGTH } from '#constants.ts';
import { JobErrorCode, Meter, RhythmProfile, ScorecardSchema } from '#schemas.ts';

const validProfile = {
  analyzerVersion: 'rhythm@1.0.0',
  tempoBpm: 128,
  tempoConfidence: 0.91,
  meter: '4/4',
  downbeatOffsetMs: 12.5,
  swingRatio: 0.5,
  syncopationIndex: 0.34,
  grooveFingerprint: Array.from({ length: GROOVE_FINGERPRINT_LENGTH }, () => 0.5),
  embedding: Array.from({ length: CLAP_EMBEDDING_DIM }, () => 0.01),
  label: 'amapiano',
  labelConfidence: 0.72,
  labelSource: 'classifier',
};

describe('RhythmProfile', () => {
  it('accepts a well-formed profile', () => {
    expect(RhythmProfile.parse(validProfile).label).toBe('amapiano');
  });

  it('rejects a groove fingerprint of the wrong length', () => {
    const bad = { ...validProfile, grooveFingerprint: [1, 2, 3] };
    expect(RhythmProfile.safeParse(bad).success).toBe(false);
  });

  it('rejects an embedding of the wrong dimensionality', () => {
    const bad = { ...validProfile, embedding: Array.from({ length: 256 }, () => 0) };
    expect(RhythmProfile.safeParse(bad).success).toBe(false);
  });

  it('allows a null label for an unrecognised rhythm', () => {
    const unnamed = { ...validProfile, label: null, labelConfidence: 0, labelSource: 'zero_shot' };
    expect(RhythmProfile.safeParse(unnamed).success).toBe(true);
  });

  it('rejects an unknown labelSource', () => {
    const bad = { ...validProfile, labelSource: 'guessed' };
    expect(RhythmProfile.safeParse(bad).success).toBe(false);
  });

  it('rejects a confidence outside 0..1', () => {
    expect(RhythmProfile.safeParse({ ...validProfile, labelConfidence: 1.4 }).success).toBe(false);
  });

  it('enumerates every meter the tracker supports', () => {
    expect(Meter.options).toEqual(['2/4', '3/4', '4/4', '5/4', '6/8', '7/8', '9/8', '12/8', '16-beat']);
  });

  it('enumerates the job error codes the API can return', () => {
    expect(JobErrorCode.options).toContain('no_beat_detected');
    expect(JobErrorCode.options).toContain('moderation_rejected');
    expect(JobErrorCode.options).toContain('verification_failed');
  });
});

describe('ScorecardSchema', () => {
  const validScorecard = {
    analyzerVersion: 'rhythm@1.0.0',
    tempoDeltaBpm: 2.5,
    downbeatPhaseMs: 15,
    meterMatch: true,
    grooveCosine: 0.87,
    passed: true,
  };

  it('rejects a scorecard without analyzerVersion', () => {
    const bad: any = { ...validScorecard };
    delete bad.analyzerVersion;
    expect(ScorecardSchema.safeParse(bad).success).toBe(false);
  });

  it('rejects a malformed analyzer version string', () => {
    const bad = { ...validScorecard, analyzerVersion: 'rhythm@1.0' };
    expect(ScorecardSchema.safeParse(bad).success).toBe(false);
  });
});
