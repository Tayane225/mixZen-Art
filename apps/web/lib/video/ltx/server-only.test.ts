import { readdirSync, readFileSync, statSync } from 'node:fs';
import { join, relative } from 'node:path';

import { describe, expect, it } from 'vitest';

/**
 * No browser bundle may import a module that reads a secret or the database.
 *
 * The LTX key is read in lib/video/ltx/config.ts; the creator secret in
 * lib/identity.ts. Next bundles whatever a client component imports, so a
 * single value import of either from a 'use client' file would ship the code
 * that reads them - and in a misconfigured build, the value. Type-only
 * imports are erased at compile time and are allowed.
 */

const WEB_ROOT = join(import.meta.dirname, '..', '..', '..');
const SERVER_ONLY = [
  'lib/video/ltx/config',
  'lib/video/ltx/client',
  'lib/video/jobs/runner',
  'lib/video/jobs/store',
  'lib/video/jobs/create',
  'lib/video/assemble',
  'lib/identity',
  'lib/db',
  'lib/media',
  'lib/songs/',
  'lib/market/publish',
  'lib/market/store',
];

function sources(dir: string): string[] {
  const out: string[] = [];
  for (const name of readdirSync(dir)) {
    if (name === 'node_modules' || name === '.next' || name === 'data' || name === 'public') continue;
    const path = join(dir, name);
    if (statSync(path).isDirectory()) out.push(...sources(path));
    else if (/\.tsx?$/.test(name) && !name.endsWith('.test.ts')) out.push(path);
  }
  return out;
}

describe('client components', () => {
  const clientFiles = sources(WEB_ROOT).filter((file) =>
    /^\s*['"]use client['"]/.test(readFileSync(file, 'utf8')),
  );

  it('exist (the scan is looking at real files)', () => {
    expect(clientFiles.length).toBeGreaterThan(3);
  });

  it.each(clientFiles.map((file) => [relative(WEB_ROOT, file), file]))(
    '%s imports no server-only module by value',
    (_name, file) => {
      const text = readFileSync(file, 'utf8');
      const valueImports = [...text.matchAll(/^import\s+(?!type\b)[^;]*?from\s+['"]([^'"]+)['"]/gms)].map(
        (match) => match[1] ?? '',
      );
      for (const specifier of valueImports) {
        for (const banned of SERVER_ONLY) {
          expect(specifier.includes(banned), `${file} imports ${specifier}`).toBe(false);
        }
      }
      expect(text).not.toMatch(/LTX_API_KEY|MIXZEN_SECRET/);
    },
  );
});

describe('the mobile app', () => {
  // A sibling application: it cannot import these modules at all, but it could
  // still be handed a key by someone wiring "AI video" straight from the phone.
  // Everything here ships in the app bundle, so no secret may be named in it.
  const MOBILE_ROOT = join(WEB_ROOT, '..', 'mobile');
  const mobileFiles = [join(MOBILE_ROOT, 'App.tsx'), ...sources(join(MOBILE_ROOT, 'src'))];

  it('exists (the scan is looking at real files)', () => {
    expect(mobileFiles.length).toBeGreaterThan(3);
  });

  it.each(mobileFiles.map((file) => [relative(MOBILE_ROOT, file), file]))(
    '%s names no server secret and calls no provider directly',
    (_name, file) => {
      const text = readFileSync(file, 'utf8');
      expect(text).not.toMatch(/LTX_API_KEY|MIXZEN_SECRET|api\.ltx\.io/);
    },
  );
});
