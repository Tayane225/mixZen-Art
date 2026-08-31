import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { z } from 'zod';
import { ComposeRequest, RhythmProfile, ScorecardSchema, TaxonomyEntry } from '../src/schemas.ts';

const OUT = join(import.meta.dirname, '..', 'schema');
mkdirSync(OUT, { recursive: true });

const exports = {
  RhythmProfile,
  Scorecard: ScorecardSchema,
  TaxonomyEntry,
  ComposeRequest,
} as const;

for (const [name, schema] of Object.entries(exports)) {
  const json = z.toJSONSchema(schema, { target: 'draft-2020-12', io: 'output' });
  writeFileSync(join(OUT, `${name}.json`), `${JSON.stringify(json, null, 2)}\n`, 'utf8');
  console.log(`wrote schema/${name}.json`);
}
