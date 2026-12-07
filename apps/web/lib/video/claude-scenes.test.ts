import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import type Anthropic from '@anthropic-ai/sdk';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';

import { designScenes, safeSvg, sceneCount } from './claude-scenes.ts';

/** A fake client: nothing here calls the Anthropic API. */
function fakeClient(scenes: Array<{ name: string; svg: string }>): Anthropic {
  return {
    beta: {
      messages: {
        stream: () => ({
          finalMessage: async () => ({
            model: 'claude-opus-5-5',
            stop_reason: 'end_turn',
            stop_details: null,
            parsed_output: { scenes },
            usage: { input_tokens: 1_500, output_tokens: 9_000 },
            content: [],
          }),
        }),
      },
    },
  } as unknown as Anthropic;
}

const SCENE = `<svg xmlns="http://www.w3.org/2000/svg" xmlns:xlink="http://www.w3.org/1999/xlink" viewBox="0 0 1600 900" width="1600" height="900">
  <defs>
    <linearGradient id="sky" x1="0" y1="0" x2="0" y2="1"><stop offset="0" stop-color="#1b1035"/><stop offset="1" stop-color="#f08a4b"/></linearGradient>
    <radialGradient id="sun"><stop offset="0" stop-color="#ffe7a3"/><stop offset="1" stop-color="#ffe7a3" stop-opacity="0"/></radialGradient>
  </defs>
  <rect width="1600" height="900" fill="url(#sky)"/>
  <circle id="disc" cx="800" cy="420" r="220" fill="url(#sun)"/>
  <use href="#disc" x="200" opacity="0.3"/>
  <path d="M0 700 Q400 560 800 700 T1600 680 V900 H0 Z" fill="#120a20"/>
</svg>`;

describe('which SVGs may be drawn on this machine', () => {
  it('accepts gradients, shapes and references inside the document', () => {
    expect(safeSvg(SCENE)).not.toBeNull();
  });

  it.each([
    ['a script', SCENE.replace('<defs>', '<script>alert(1)</script><defs>')],
    ['an embedded image', SCENE.replace('<defs>', '<image href="file:///C:/secret.png"/><defs>')],
    ['an external link', SCENE.replace('href="#disc"', 'href="https://example.com/x.svg#disc"')],
    ['an external url()', SCENE.replace('url(#sky)', 'url(https://example.com/a.svg#g)')],
    ['an entity declaration', `<!DOCTYPE svg [<!ENTITY x SYSTEM "file:///etc/passwd">]>${SCENE}`],
    ['a style sheet', SCENE.replace('<defs>', '<style>@import url(x.css);</style><defs>')],
    ['something that is not an SVG', '<html><body></body></html>'],
  ])('refuses %s', (_case, svg) => {
    expect(safeSvg(svg)).toBeNull();
  });
});

describe('designing the scenes', () => {
  let dir: string;

  beforeEach(async () => {
    dir = await mkdtemp(join(tmpdir(), 'mixzen-scenes-'));
  });

  afterEach(async () => {
    await rm(dir, { recursive: true, force: true });
  });

  it('asks for three to five scenes, by the length of the song', () => {
    expect(sceneCount(30)).toBe(3);
    expect(sceneCount(120)).toBe(3);
    expect(sceneCount(160)).toBe(4);
    expect(sceneCount(240)).toBe(5);
  });

  it('draws each safe scene as a PNG, in order, and drops the unsafe one', async () => {
    const scenes = [
      { name: 'dawn', svg: SCENE },
      { name: 'smuggled', svg: SCENE.replace('<defs>', '<script/><defs>') },
      { name: 'dusk', svg: SCENE.replace('#f08a4b', '#3a6ea5') },
    ];
    const designed = await designScenes(
      { brief: 'warm streets at dusk', title: 'Test', durationSec: 60, dir },
      { client: fakeClient(scenes) },
    );

    expect(designed.images.map((file) => file.slice(dir.length + 1))).toEqual(['scene-0.png', 'scene-2.png']);
    const png = await readFile(designed.images[0]!);
    expect(png.subarray(1, 4).toString('ascii')).toBe('PNG');
    expect(png.readUInt32BE(16)).toBe(1728);
    expect(designed.costUsd).toBeCloseTo(0.186, 6);
  });

  it('fails the video rather than show a single still for the whole song', async () => {
    const scenes = [
      { name: 'one', svg: SCENE },
      { name: 'broken', svg: '<svg>' },
      { name: 'unsafe', svg: SCENE.replace('url(#sky)', 'url(http://x/y)') },
    ];
    await expect(
      designScenes({ brief: 'b', title: 't', durationSec: 60, dir }, { client: fakeClient(scenes) }),
    ).rejects.toThrow(/1 of 3 were usable/);
  });
});
