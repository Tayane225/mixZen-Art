import { EventEmitter } from 'node:events';
import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { PassThrough } from 'node:stream';

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { renderVideo, type RenderOptions, type SpawnRenderer } from './render.ts';
import { RenderRejected, RenderUnavailable, type VideoRequest } from './types.ts';

/**
 * Every test here injects its own spawn. Nothing in this file starts ffmpeg:
 * the machine running it has two cores and something else is usually using
 * both, and a test suite that renders video stops being run.
 */

let dir: string;
let publicDir: string;

beforeEach(async () => {
  dir = await mkdtemp(join(tmpdir(), 'mixzen-render-'));
  publicDir = join(dir, 'public');
  await mkdir(join(publicDir, 'cache'), { recursive: true });
  await writeFile(join(publicDir, 'cache', 'song.mp3'), 'not really audio');
});

afterEach(async () => {
  await rm(dir, { recursive: true, force: true });
});

function request(overrides: Partial<VideoRequest> = {}): VideoRequest {
  return {
    audioUrl: '/cache/song.mp3',
    title: 'Lagos Midnight',
    durationSec: 20,
    tempoBpm: 117.3,
    downbeatOffsetMs: 137,
    pulsesPerBar: 4,
    label: 'afrobeat',
    ...overrides,
  };
}

/** The half of a child process render.ts drives. */
class FakeRenderer extends EventEmitter {
  readonly stderr = new PassThrough();
  killed = false;

  kill(): boolean {
    this.killed = true;
    // A killed child still reports a close, with no exit status. render.ts has
    // to hear that to know its temp files can go.
    queueMicrotask(() => this.exit(null));
    return true;
  }

  exit(code: number | null): void {
    // A real child emits 'close' only after its stdio has drained — which is
    // exactly why render.ts waits for 'close' and not 'exit', and why this fake
    // has to be equally slow, or the stderr it just wrote would arrive too late
    // to be read.
    this.stderr.end();
    this.stderr.once('end', () => this.emit('close', code));
    this.stderr.resume();
  }

  says(line: string): void {
    this.stderr.write(line);
  }
}

interface Started {
  command: string;
  args: readonly string[];
  child: FakeRenderer;
}

/**
 * A spawn that hands each started child to `act`. Called from a microtask
 * because a real spawn returns before its child does anything, and render.ts
 * attaches its listeners after the call returns.
 */
function fakeSpawn(act: (started: Started) => void = () => undefined): SpawnRenderer {
  return (command, args) => {
    const child = new FakeRenderer();
    queueMicrotask(() => act({ command, args, child }));
    return child;
  };
}

function options(extra: Partial<RenderOptions> = {}): RenderOptions {
  return {
    publicDir,
    pythonPath: join(dir, 'python.exe'),
    scriptPath: join(dir, 'render.py'),
    spawn: fakeSpawn(({ child }) => child.exit(0)),
    ...extra,
  };
}

/** The value of a named flag on the renderer's command line. */
function flag(args: readonly string[], name: string): string {
  const at = args.indexOf(name);
  return at === -1 ? '' : (args[at + 1] ?? '');
}

/** What render.py reads from --profile. */
interface Profile {
  beats: number[];
  downbeats: number[];
  tempoBpm: number;
  label: string | null;
}

/** The profile a request produces, with nothing rendered. */
async function profileOf(over: Partial<VideoRequest> = {}): Promise<Profile> {
  let profile: Profile | undefined;

  await renderVideo(
    request(over),
    options({
      spawn: fakeSpawn(({ args, child }) => {
        profile = JSON.parse(readFileSync(flag(args, '--profile'), 'utf8')) as Profile;
        child.exit(0);
      }),
    }),
  );

  if (profile === undefined) throw new Error('the renderer was started without a profile');
  return profile;
}

/**
 * One bar of the grid, as render.py will see it: how many beats it flashes on
 * between two accents, and how long that is.
 */
function barIn(profile: Profile): { beats: number; seconds: number } {
  const [first, second] = [profile.downbeats.at(0), profile.downbeats.at(1)];
  if (first === undefined || second === undefined) throw new Error('fewer than two downbeats');

  return {
    beats: profile.beats.filter((at) => at >= first && at < second).length,
    seconds: second - first,
  };
}

describe('renderVideo', () => {
  it('writes a profile whose downbeats are beats the renderer will match', async () => {
    let profile: unknown;

    await renderVideo(
      request(),
      options({
        spawn: fakeSpawn(({ args, child }) => {
          profile = JSON.parse(readFileSync(flag(args, '--profile'), 'utf8'));
          child.exit(0);
        }),
      }),
    );

    const grid = profile as { beats: number[]; downbeats: number[]; tempoBpm: number; label: string };
    expect(grid.tempoBpm).toBe(117.3);
    expect(grid.label).toBe('afrobeat');
    for (const at of grid.downbeats) expect(grid.beats).toContain(at);
  });

  it('renders to a path the app serves, and reports the grid it used', async () => {
    let beats = 0;

    const result = await renderVideo(
      request(),
      options({
        spawn: fakeSpawn(({ args, child }) => {
          const grid = JSON.parse(readFileSync(flag(args, '--profile'), 'utf8')) as {
            beats: number[];
          };
          beats = grid.beats.length;
          child.exit(0);
        }),
      }),
    );

    expect(result.videoUrl).toMatch(/^\/video\/[0-9a-f-]+\.mp4$/);
    expect(result.beatCount).toBe(beats);
    expect(result.tempoBpm).toBe(117.3);
    expect(result.durationSec).toBe(20);
  });

  it('passes the title through as its own argument, unshelled', async () => {
    let args: readonly string[] = [];

    await renderVideo(
      request({ title: 'Lagos Midnight; rm -rf' }),
      options({
        spawn: fakeSpawn((started) => {
          args = started.args;
          started.child.exit(0);
        }),
      }),
    );

    expect(flag(args, '--title')).toBe('Lagos Midnight; rm -rf');
  });

  it('draws no title card for an untitled track rather than one reading nothing', async () => {
    let args: readonly string[] = [];

    await renderVideo(
      request({ title: '   ' }),
      options({
        spawn: fakeSpawn((started) => {
          args = started.args;
          started.child.exit(0);
        }),
      }),
    );

    expect(args).not.toContain('--title');
  });

  it('deletes the profile it wrote once the render is over', async () => {
    let profileFile = '';

    await renderVideo(
      request(),
      options({
        spawn: fakeSpawn(({ args, child }) => {
          profileFile = flag(args, '--profile');
          child.exit(0);
        }),
      }),
    );

    expect(profileFile).not.toBe('');
    expect(existsSync(profileFile)).toBe(false);
  });

  it('cuts a compound bar in the two pulses it is felt in, not its six eighths', async () => {
    // Gnawa as the analyser reports it: six pulses to the bar at the eighth
    // rate, which is 300 where the music is felt at 100.
    const profile = await profileOf({
      label: 'gnawa',
      pulsesPerBar: 6,
      tempoBpm: 300,
      downbeatOffsetMs: 0,
      durationSec: 24,
    });

    expect(profile.tempoBpm).toBeCloseTo(100, 6);

    const bar = barIn(profile);
    expect(bar.beats).toBe(2);
    // Regrouping must not move the bar: six eighths at 300 is 1.2 seconds, and
    // so are the two dotted pulses that replace them.
    expect(bar.seconds).toBeCloseTo((6 * 60) / 300, 6);
  });

  it('keeps an uneven bar whole, since equal marks would land on none of it', async () => {
    // Rachenitsa: seven eighths grouped 2+2+3, felt in three groups no even
    // grid can place.
    const profile = await profileOf({
      label: 'rachenitsa',
      pulsesPerBar: 7,
      tempoBpm: 160,
      downbeatOffsetMs: 0,
      durationSec: 24,
    });

    expect(profile.tempoBpm).toBe(160);
    expect(barIn(profile).beats).toBe(7);
  });

  it('cuts to a tempo with the tracker’s octave resolved, not to the reading', async () => {
    // The 3/4 probe: 96bpm measured as 288, with nothing naming the family.
    const profile = await profileOf({
      label: null,
      pulsesPerBar: 3,
      tempoBpm: 288,
      downbeatOffsetMs: 0,
      durationSec: 24,
    });

    expect(profile.tempoBpm).toBeCloseTo(96, 6);
    expect(barIn(profile).beats).toBe(3);
  });

  it('reports the tempo the grid was built from, so beatCount agrees with it', async () => {
    const result = await renderVideo(
      request({ label: null, pulsesPerBar: 3, tempoBpm: 288, durationSec: 24 }),
      options(),
    );

    expect(result.tempoBpm).toBeCloseTo(96, 6);
    expect(result.beatCount).toBeLessThan(50);
  });

  it('sends the palette key render.py files a family under', async () => {
    // Hyphenated slugs miss palettes plainly written for them, and reach the
    // title card as REGGAE-ONE-DROP.
    expect((await profileOf({ label: 'reggae-one-drop' })).label).toBe('reggae');
    expect((await profileOf({ label: 'gamelan-kotekan' })).label).toBe('gamelan');
    expect((await profileOf({ label: 'son-clave' })).label).toBe('salsa');
  });

  it('normalises hyphenated contemporary genres to their palette keys', async () => {
    expect((await profileOf({ label: 'hip-hop' })).label).toBe('hip_hop');
    expect((await profileOf({ label: 'drum-and-bass' })).label).toBe('drum_and_bass');
  });

  it('writes a label the title card can read, for a family with no palette', async () => {
    // render.py draws label.replace("_", " ").upper(), so the separator alone
    // decides between BAIAO and BAIAO-with-a-hyphen. Families with their own
    // palette are mapped above; the rest keep a readable card.
    expect((await profileOf({ label: 'baiao' })).label).toBe('baiao');
    expect((await profileOf({ label: null })).label).toBeNull();
  });

  it('resolves aliases before picking the palette, so ragae renders as reggae', async () => {
    expect((await profileOf({ label: 'Ragae' })).label).toBe('reggae');
    expect((await profileOf({ label: 'coupe decale' })).label).toBe('coupe_decale');
    expect((await profileOf({ label: 'coupé-décalé' })).label).toBe('coupe_decale');
  });

  it('folds the tempo against the resolved family, not the generic range', async () => {
    // 125 bpm against reggae one-drop (60-95) is an octave error, not a tempo:
    // the grid is built from 62.5, the figure the caption carried for this song.
    const profile = await profileOf({ label: 'ragae', tempoBpm: 125, durationSec: 24 });

    expect(profile.label).toBe('reggae');
    expect(profile.tempoBpm).toBeCloseTo(62.5, 6);
  });

  it('refuses a path that climbs out of public/, before starting anything', async () => {
    const spawn = vi.fn(fakeSpawn());

    await expect(
      renderVideo(request({ audioUrl: '/../../services/video/render.py' }), options({ spawn })),
    ).rejects.toBeInstanceOf(RenderRejected);
    expect(spawn).not.toHaveBeenCalled();
  });

  it('refuses a Windows path that climbs out with backslashes', async () => {
    await expect(
      renderVideo(request({ audioUrl: '/..\\..\\.env' }), options()),
    ).rejects.toThrow('outside the files this app serves');
  });

  it('refuses an address that is not a path this app serves', async () => {
    await expect(
      renderVideo(request({ audioUrl: 'https://example.com/track.mp3' }), options()),
    ).rejects.toThrow(RenderRejected);
  });

  it('refuses audio that is not on disk', async () => {
    await expect(
      renderVideo(request({ audioUrl: '/cache/never-generated.mp3' }), options()),
    ).rejects.toThrow('no audio at that path');
  });

  it('refuses a tempo the beat grid will not project', async () => {
    // 7 bpm, not 600. Octave folding now rescues 600 — it thirds cleanly to a
    // usable 200 — so it no longer reaches the grid's guard at all. 7 has no
    // octave that lands anywhere plausible, so it arrives unfolded and is
    // refused, which is what this test is actually about.
    await expect(renderVideo(request({ tempoBpm: 7 }), options())).rejects.toThrow(
      'cannot be cut to a beat grid',
    );
  });

  it('folds an octave error instead of refusing a song it could render', async () => {
    const rendered = await renderVideo(request({ tempoBpm: 600 }), options());

    expect(rendered.tempoBpm).toBe(200);
  });

  it('refuses audio longer than the render budget was sized for', async () => {
    await expect(renderVideo(request({ durationSec: 600 }), options())).rejects.toBeInstanceOf(
      RenderRejected,
    );
  });

  it('turns a missing ffmpeg into the fix for it, not an exit status', async () => {
    await expect(
      renderVideo(
        request(),
        options({
          spawn: fakeSpawn(({ child }) => {
            child.says('ffmpeg not found. Install it or put it on PATH.\n');
            child.exit(1);
          }),
        }),
      ),
    ).rejects.toThrow(/ffmpeg/);
  });

  it('reports a missing ffmpeg as a rejection, since retrying will not install one', async () => {
    await expect(
      renderVideo(
        request(),
        options({
          spawn: fakeSpawn(({ child }) => {
            child.says('ffmpeg not found. Install it or put it on PATH.\n');
            child.exit(1);
          }),
        }),
      ),
    ).rejects.toBeInstanceOf(RenderRejected);
  });

  it('quotes the last real stderr line on a failed render, not the progress counter', async () => {
    await expect(
      renderVideo(
        request(),
        options({
          spawn: fakeSpawn(({ child }) => {
            child.says('[mixzen] 20.0s audio | 39 beats\n');
            child.says('Error initializing filter sendcmd with args f=beats.cmd\n');
            child.says('frame=  120 fps=8.0 q=28.0 size=     256kB\r');
            child.exit(1);
          }),
        }),
      ),
    ).rejects.toThrow('Error initializing filter sendcmd');
  });

  it('names the interpreter when the venv is missing', async () => {
    const missing = Object.assign(new Error('spawn python.exe ENOENT'), { code: 'ENOENT' });

    await expect(
      renderVideo(
        request(),
        options({ spawn: fakeSpawn(({ child }) => child.emit('error', missing)) }),
      ),
    ).rejects.toThrow(/python\.exe/);
  });

  it('deletes the half-written mp4 a failed render leaves in public/', async () => {
    let outFile = '';

    await expect(
      renderVideo(
        request(),
        options({
          spawn: fakeSpawn(({ args, child }) => {
            outFile = flag(args, '-o');
            // What a killed ffmpeg leaves behind: a file, but not a video.
            writeFileSync(outFile, 'truncated');
            child.exit(1);
          }),
        }),
      ),
    ).rejects.toBeInstanceOf(RenderUnavailable);

    expect(outFile).not.toBe('');
    expect(existsSync(outFile)).toBe(false);
  });

  it('kills a render that overruns its budget and says the machine was busy', async () => {
    let child: FakeRenderer | undefined;

    await expect(
      renderVideo(
        request(),
        // A renderer that never finishes on its own, and one millisecond of patience.
        options({ timeoutMs: 1, spawn: fakeSpawn((started) => (child = started.child)) }),
      ),
    ).rejects.toThrow('was stopped');

    expect(child?.killed).toBe(true);
  });

  it('refuses a second render rather than queueing it behind the first', async () => {
    let release: () => void = () => undefined;
    const held = new Promise<void>((settle) => {
      release = settle;
    });

    const running = renderVideo(
      request(),
      options({ spawn: fakeSpawn(({ child }) => void held.then(() => child.exit(0))) }),
    );

    // The lock is taken before the first await inside renderVideo, so the second
    // call sees it without this test having to wait for anything.
    await expect(renderVideo(request(), options())).rejects.toBeInstanceOf(RenderUnavailable);

    release();
    await expect(running).resolves.toBeDefined();
  });

  it('takes the next render once the first has finished', async () => {
    await renderVideo(request(), options());

    await expect(renderVideo(request(), options())).resolves.toBeDefined();
  });
});
