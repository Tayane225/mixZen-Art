import { describe, expect, it } from 'vitest';
import { SEED_TAXONOMY } from '#taxonomy.ts';
import { TaxonomyEntry } from '#schemas.ts';

describe('SEED_TAXONOMY', () => {
  it('contains exactly twenty families', () => {
    expect(SEED_TAXONOMY).toHaveLength(20);
  });

  it('has unique slugs', () => {
    const slugs = SEED_TAXONOMY.map((t) => t.slug);
    expect(new Set(slugs).size).toBe(slugs.length);
  });

  it('validates every entry against the schema', () => {
    for (const entry of SEED_TAXONOMY) {
      expect(TaxonomyEntry.safeParse(entry).success, `${entry.slug} failed`).toBe(true);
    }
  });

  it('gives every entry an ascending, plausible tempo range', () => {
    for (const { slug, typicalTempoRange: [lo, hi] } of SEED_TAXONOMY) {
      expect(lo, `${slug} low`).toBeGreaterThanOrEqual(40);
      expect(hi, `${slug} high`).toBeLessThanOrEqual(300);
      expect(hi, `${slug} range`).toBeGreaterThan(lo);
    }
  });

  it('covers all six regions from the spec', () => {
    const regions = new Set(SEED_TAXONOMY.map((t) => t.region));
    expect(regions.size).toBe(6);
  });

  it('spans more than one meter, so the classifier is not trained on 4/4 alone', () => {
    const meters = new Set(SEED_TAXONOMY.map((t) => t.typicalMeter));
    expect(meters.size).toBeGreaterThanOrEqual(4);
  });
});
