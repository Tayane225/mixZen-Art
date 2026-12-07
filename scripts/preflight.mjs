/**
 * Can this machine demonstrate right now?
 *
 * The demonstration needs two processes started in the right order and several
 * caches warm, and every one of those is invisible until it fails in front of
 * the tutors. This asks all of them at once, in the ninety seconds before
 * anyone stands up.
 *
 *   node scripts/preflight.mjs        (or: pnpm preflight)
 *
 * Node built-ins only, deliberately. This has to run on a fresh clone before
 * anything is installed, which is exactly when it is most needed.
 *
 * Nothing here starts, fixes or warms anything. A check that repaired what it
 * found would report on a machine that did not exist a second ago, and the
 * operator needs to know what they actually have.
 */

import { existsSync, readFileSync } from 'node:fs';
import { delimiter, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

// node:sqlite is still experimental and says so on import. That warning is a
// line of noise across a summary meant to be read at a glance, and the store
// has been living with it since it was written — see apps/web/lib/market/store.ts.
// This runs before the dynamic import in checkMarket, which is the only place
// the module is loaded. Done here rather than with --no-warnings so that
// anything which is NOT an experimental notice still gets through.
const emitWarning = process.emitWarning;
process.emitWarning = (warning, ...rest) => {
  const type = typeof rest[0] === 'string' ? rest[0] : rest[0]?.type;
  if (type === 'ExperimentalWarning') return;
  emitWarning.call(process, warning, ...rest);
};

const REPO_ROOT = resolve(fileURLToPath(new URL('..', import.meta.url)));
const WEB = join(REPO_ROOT, 'apps', 'web');
const MANIFEST = join(WEB, 'public', 'cache', 'manifest.json');

/**
 * The exact path lib/video/render.ts spawns. Checking any other Python would
 * pass while the renderer still failed, which is worse than not checking.
 */
const VENV_PYTHON = join(REPO_ROOT, '.venv', 'Scripts', 'python.exe');

/** Under three, the fallback cannot cover a demonstration on its own. */
const MIN_CACHED_TRACKS = 3;

const STATUS_TIMEOUT_MS = 2_500;
/** Longer, because a dev server that has just started is still compiling. */
const WEB_TIMEOUT_MS = 10_000;

/** @typedef {{ name: string, level: 'PASS'|'WARN'|'FAIL', detail: string, remedy?: string }} Check */

const pass = (name, detail) => ({ name, level: 'PASS', detail });
const warn = (name, detail, remedy) => ({ name, level: 'WARN', detail, remedy });
const fail = (name, detail, remedy) => ({ name, level: 'FAIL', detail, remedy });

/**
 * What the web app will see for a variable.
 *
 * The shell this runs in is not the shell `next dev` runs in, and the app also
 * reads apps/web/.env.local and apps/web/.env. Looking only at process.env
 * would report a missing HF_TOKEN on a machine that has one, and a pre-flight
 * that cries wolf is one nobody reads.
 */
const ENV_FILES = ['.env.local', '.env'];

function readEnv(name) {
  const shell = process.env[name];
  if (shell !== undefined && shell.trim() !== '') return { value: shell.trim(), source: 'this shell' };

  for (const file of ENV_FILES) {
    let text;
    try {
      text = readFileSync(join(WEB, file), 'utf8');
    } catch {
      continue;
    }

    // Deliberately not a dotenv parser: KEY=value, an optional `export`, and
    // optional surrounding quotes. Anything cleverer would disagree with Next's
    // own reader in ways nobody would notice until the day it mattered.
    for (const line of text.split(/\r?\n/)) {
      const match = /^\s*(?:export\s+)?([A-Za-z_][A-Za-z0-9_]*)\s*=\s*(.*)$/.exec(line);
      if (match === null || match[1] !== name) continue;

      const value = (match[2] ?? '').trim().replace(/^(['"])(.*)\1$/, '$2');
      if (value !== '') return { value, source: `apps/web/${file}` };
    }
  }

  return null;
}

/**
 * ffmpeg, looked for in the order services/video/render.py looks for it, so
 * this reports the one the renderer will actually run.
 */
function findFfmpeg() {
  const extensions =
    process.platform === 'win32'
      ? (process.env['PATHEXT'] ?? '.COM;.EXE;.BAT;.CMD').split(';').filter(Boolean)
      : [''];

  for (const dir of (process.env['PATH'] ?? '').split(delimiter).filter(Boolean)) {
    for (const extension of extensions) {
      const candidate = join(dir, `ffmpeg${extension}`);
      if (existsSync(candidate)) return candidate;
    }
  }

  for (const fixed of ['C:\\ffmpeg\\bin\\ffmpeg.exe', '/usr/bin/ffmpeg', '/opt/homebrew/bin/ffmpeg']) {
    if (existsSync(fixed)) return fixed;
  }

  return null;
}

function checkFfmpeg() {
  const found = findFfmpeg();

  return found === null
    ? fail(
        'ffmpeg',
        'not on PATH and not at C:\\ffmpeg\\bin',
        'Install it there or put it on PATH. Without it the music video cannot render at all.',
      )
    : pass('ffmpeg', found);
}

function checkPython() {
  return existsSync(VENV_PYTHON)
    ? pass('python', VENV_PYTHON.replace(REPO_ROOT, '.'))
    : fail(
        'python',
        `no interpreter at ${VENV_PYTHON}`,
        'Run `uv sync` at the repo root. The analyser and the video renderer both need it.',
      );
}

async function checkAnalyser() {
  const base = (readEnv('RHYTHM_SERVICE_URL')?.value ?? 'http://127.0.0.1:8001').replace(/\/+$/, '');
  const start = 'Start it with `pnpm analyser`, then allow about 75s for warm-up.';

  let response;
  try {
    response = await fetch(`${base}/readyz`, {
      signal: AbortSignal.timeout(STATUS_TIMEOUT_MS),
      cache: 'no-store',
    });
  } catch {
    return fail('analyser', `nothing answering at ${base}`, start);
  }

  if (!response.ok) {
    return fail('analyser', `${base}/readyz answered ${response.status}`, start);
  }

  let body;
  try {
    body = await response.json();
  } catch {
    return fail('analyser', 'the readiness check did not answer JSON', start);
  }

  if (body?.status === 'ready') {
    const last = number(body.lastAnalysisSec);
    const measured = last === null ? '' : `, last analysis took ${last}s`;
    return pass('analyser', `ready${body.busy === true ? ', busy right now' : ''}${measured}`);
  }

  if (body?.status === 'warming') {
    // A WARN, never a FAIL: this one fixes itself, and the only mistake
    // available is uploading a file before it does.
    const elapsed = number(body.warmupElapsedSec) ?? 0;
    const expected = number(body.warmupExpectedSec) ?? 75;
    const left = Math.max(0, Math.round(expected - elapsed));

    return warn(
      'analyser',
      `warming — about ${left}s left of the ${Math.round(expected)}s it expects`,
      'Nothing to do; it becomes ready on its own. Do not upload a file until it has.',
    );
  }

  if (body?.status === 'failed') {
    return fail(
      'analyser',
      `warm-up failed: ${typeof body.detail === 'string' ? body.detail : 'no reason given'}`,
      'That sentence is the fault. Fix it, then restart with `pnpm analyser`.',
    );
  }

  return fail('analyser', `it reported a state this check does not know: ${String(body?.status)}`, start);
}

async function checkWebApp() {
  const port = process.env['PORT'] ?? '3000';
  const base = `http://127.0.0.1:${port}`;
  const start = 'Start it with `pnpm dev`.';

  let response;
  try {
    // A route rather than a page: it is small, it proves the server is serving
    // and not merely listening, and it does not render the whole studio.
    response = await fetch(`${base}/api/market`, {
      signal: AbortSignal.timeout(WEB_TIMEOUT_MS),
      cache: 'no-store',
    });
  } catch (cause) {
    return cause?.name === 'TimeoutError'
      ? fail(
          'web app',
          `${base} did not answer within ${WEB_TIMEOUT_MS / 1000}s`,
          'A dev server that has just started is still compiling. Give it a moment and run this again.',
        )
      : fail('web app', `nothing answering on ${base}`, start);
  }

  return response.ok
    ? pass('web app', `serving on ${base}`)
    : fail('web app', `${base}/api/market answered ${response.status}`, 'Read the dev server log; the route is reachable but unhappy.');
}

function checkCache() {
  const refill = 'Run `pnpm prewarm` on a network that works.';

  let manifest;
  try {
    manifest = JSON.parse(readFileSync(MANIFEST, 'utf8'));
  } catch (cause) {
    if (cause?.code === 'ENOENT') {
      return warn(
        'track cache',
        'no manifest at apps/web/public/cache — there is NO fallback if the generator refuses',
        refill,
      );
    }
    // Not a WARN. The cache backend parses this file on every request, so a
    // malformed one is not a thin fallback, it is a broken one.
    return fail(
      'track cache',
      `apps/web/public/cache/manifest.json could not be read: ${cause?.message ?? cause}`,
      refill,
    );
  }

  const tracks = Array.isArray(manifest?.tracks) ? manifest.tracks : [];
  const missing = tracks.filter((track) => {
    const url = String(track?.audioUrl ?? '').split(/[?#]/)[0] ?? '';
    return url === '' || !existsSync(join(WEB, 'public', url.replace(/^\/+/, '')));
  });

  // A manifest entry whose audio is gone is a track that plays nothing, so it
  // is not one of the tracks that can carry the demonstration.
  const playable = tracks.length - missing.length;
  const gone = missing.length === 0 ? '' : `, ${missing.length} missing their audio file`;

  return playable >= MIN_CACHED_TRACKS
    ? pass('track cache', `${playable} tracks${gone}`)
    : warn(
        'track cache',
        `only ${playable} playable track${playable === 1 ? '' : 's'}${gone} — this is the WHOLE fallback if the free generator refuses`,
        refill,
      );
}

async function checkMarket() {
  // Resolved the way lib/db.ts resolves it — MIXZEN_DB first, then the older
  // MIXZEN_MARKET_DB name — against apps/web rather than against wherever this
  // was run from.
  const configured = readEnv('MIXZEN_DB') ?? readEnv('MIXZEN_MARKET_DB');
  const path = resolve(WEB, configured?.value ?? 'data/market.db');
  // Not `pnpm rehearse`: that regenerates the library first and needs a
  // network, and an empty shopfront on a full cache is fixed without one.
  const seed = 'Run `pnpm seed-market` to publish the cached tracks into it. No network needed.';

  if (!existsSync(path)) {
    return warn('market', 'no database yet — the shopfront opens empty', seed);
  }

  const { DatabaseSync } = await import('node:sqlite');
  let count;
  let db;
  try {
    // Read-only so a check can never be the thing that creates the database.
    db = new DatabaseSync(path, { readOnly: true });
    count = db.prepare('SELECT COUNT(*) AS n FROM listings').get()?.n ?? 0;
  } catch (cause) {
    return warn('market', `${path} could not be read: ${cause?.message ?? cause}`, seed);
  } finally {
    db?.close();
  }

  return count > 0
    ? pass('market', `${count} listing${count === 1 ? '' : 's'}`)
    : warn('market', 'no listings — the shopfront opens empty', seed);
}

/**
 * Claude composes every live song. Without a key nothing breaks — each song
 * comes from the pre-made library and says why — but nothing new is made.
 * The value is never printed: this output gets read over someone's shoulder.
 */
function checkClaude() {
  const key = readEnv('ANTHROPIC_API_KEY') ?? readEnv('ANTHROPIC_AUTH_TOKEN');

  return key === null
    ? warn(
        'Claude',
        'ANTHROPIC_API_KEY not set — no new songs: every song comes from the pre-made library, and the Claude video is unavailable',
        'Put ANTHROPIC_API_KEY=... in apps/web/.env.local (a key from platform.claude.com/settings/keys), then restart pnpm dev.',
      )
    : pass('Claude', `key set, from ${key.source} — composes songs and designs videos; paid per use`);
}

/** Only `pnpm prewarm` still generates with Hugging Face, to fill the library. */
function checkToken() {
  const token = readEnv('HF_TOKEN');
  return pass('HF_TOKEN', token === null ? 'not set — only pnpm prewarm uses it' : `set, from ${token.source} — only pnpm prewarm uses it`);
}

/**
 * Whether the AI music video can run. Never a WARN when it cannot: AI video is
 * a paid, optional extra, the studio says on screen when it is unavailable, and
 * the procedural video works without it. The key's value is never printed.
 */
function checkAiVideo() {
  const key = readEnv('LTX_API_KEY');

  return key === null
    ? pass(
        'AI video',
        'LTX_API_KEY not set — the studio shows AI video as unavailable; the procedural video still works',
      )
    : pass(
        'AI video',
        `LTX_API_KEY set, from ${key.source} — paid per second; each job asks for confirmation first`,
      );
}

function checkDemoMode() {
  const mode = readEnv('MIXZEN_DEMO_MODE');

  if (mode === null) {
    return pass('demo mode', 'off — live generation first, the library only when it fails');
  }

  // The songs route compares against the string '1' exactly, so anything else
  // is off while looking set, which is the worst of both. The value is never
  // printed: the commonest way to get here is pasting a key onto the wrong
  // line, and this output is read over someone's shoulder.
  if (mode.value !== '1') {
    const looksLikeKey = mode.value.length >= 20 || /^(ltxv?_|hf_|sk-)/i.test(mode.value);
    return looksLikeKey
      ? fail(
          'demo mode',
          `MIXZEN_DEMO_MODE in ${mode.source} holds what looks like an API key, so demo mode is off and that key is not where the app looks for it`,
          'Set MIXZEN_DEMO_MODE=1 and put the key on its own line under its own name (an LTX key is LTX_API_KEY).',
        )
      : warn(
          'demo mode',
          `set to something other than 1 (${mode.source}), and the app only recognises 1, so it is off`,
          'Set MIXZEN_DEMO_MODE=1, or unset it, so what it does matches what it looks like.',
        );
  }

  return pass(
    'demo mode',
    `on (${mode.source}) — the library answers first, live generation only if nothing is cached`,
  );
}

function number(value) {
  return typeof value === 'number' && Number.isFinite(value) ? value : null;
}

async function main() {
  // The two network probes are the slow ones and neither waits on the other.
  const [analyser, webApp, market] = await Promise.all([
    checkAnalyser(),
    checkWebApp(),
    checkMarket(),
  ]);

  /** @type {Check[]} */
  const checks = [
    checkFfmpeg(),
    checkPython(),
    analyser,
    webApp,
    checkCache(),
    market,
    checkClaude(),
    checkToken(),
    checkAiVideo(),
    checkDemoMode(),
  ];

  const width = Math.max(...checks.map((check) => check.name.length));
  const at = new Date().toLocaleTimeString('en-GB', { hour: '2-digit', minute: '2-digit' });

  console.log(`\nmixZen pre-flight — ${at}\n`);

  for (const check of checks) {
    console.log(`${check.level}  ${check.name.padEnd(width)}  ${check.detail}`);
    // Indented to the detail column, so the remedies line up under what they fix.
    if (check.remedy) console.log(`${' '.repeat(width + 8)}→ ${check.remedy}`);
  }

  const failed = checks.filter((check) => check.level === 'FAIL').length;
  const warned = checks.filter((check) => check.level === 'WARN').length;

  const verdict = failed > 0 ? 'NOT ready to demonstrate.' : warned > 0 ? 'Ready, with caveats.' : 'Ready.';
  console.log(`\n${failed} failed, ${warned} warning(s), ${checks.length - failed - warned} passed. ${verdict}\n`);

  if (failed > 0) process.exitCode = 1;
}

await main();
