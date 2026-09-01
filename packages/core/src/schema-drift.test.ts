import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { z } from 'zod';
import { ComposeRequest, RhythmProfile, ScorecardSchema, TaxonomyEntry } from '#schemas.ts';

const SCHEMAS = {
  RhythmProfile,
  Scorecard: ScorecardSchema,
  TaxonomyEntry,
  ComposeRequest,
} as const;

describe('committed JSON Schema', () => {
  it.each(Object.keys(SCHEMAS))('%s matches its Zod source', (name) => {
    const generated = z.toJSONSchema(SCHEMAS[name as keyof typeof SCHEMAS], {
      target: 'draft-2020-12',
      io: 'output',
    });
    const committed = JSON.parse(
      readFileSync(join(import.meta.dirname, '..', 'schema', `${name}.json`), 'utf8'),
    );

    expect(committed).toEqual(generated);
  });
});
