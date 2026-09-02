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
    await expect(renderVideo(request({ tempoBpm: 600 }), options())).rejects.toThrow(
      'cannot be cut to a beat grid',
    );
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
