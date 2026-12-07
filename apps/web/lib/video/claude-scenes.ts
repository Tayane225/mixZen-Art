import { mkdir, writeFile } from 'node:fs/promises';
import { join } from 'node:path';

import type Anthropic from '@anthropic-ai/sdk';
import { Resvg } from '@resvg/resvg-js';
import { z } from 'zod';

import { askClaude, maxCostUsd } from '../claude.ts';

/**
 * The scenes of a Claude-designed music video: Claude draws each one as an
 * SVG illustration, this module checks and rasterizes them, and the existing
 * renderer (render.py --images) pans and crossfades them on the beat over the
 * original song. Claude draws; ffmpeg animates. No video model is involved.
 */

const MAX_TOKENS = 40_000;
/** A generous bound on the prompt, for the most a video can cost. */
const PROMPT_TOKENS = 4_000;
export const SCENES_MAX_COST_USD = maxCostUsd(MAX_TOKENS, PROMPT_TOKENS);

/** Rasterized 35% wider than 720p, the headroom render.py pans inside. */
const WIDTH = 1728;

/** Three scenes for a minute, five at most: each one is a few thousand tokens. */
export function sceneCount(durationSec: number): number {
  return Math.min(5, Math.max(3, Math.round(durationSec / 40)));
}

const ScenesSchema = z.object({
  scenes: z.array(z.object({ name: z.string(), svg: z.string() })),
});

const SYSTEM = `You design the visuals of a music video. Draw each scene as one complete SVG document:
<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 1600 900" width="1600" height="900">…</svg>
a full-bleed 16:9 illustration with no empty margins.

The app shows the scenes in order across the song, panning slowly across each and crossfading on the beat, with a translucent audio visualiser along the bottom edge. Keep the main subject in the middle and upper part of the frame, and let backgrounds reach every edge.

Build depth, light and texture with shapes, paths, linearGradient, radialGradient, pattern, opacity, and blur or turbulence filters. The scenes should feel like frames from one film: one palette and visual language, progressing from the opening scene to the closing one.

Rules: no text, letters or numbers anywhere (the title is added separately). No <image>, <script>, <style> or <foreignObject> elements. No external references: an href or url() may only point to an id inside the same SVG, as href="#id" or url(#id). Keep each SVG under about 8,000 characters.`;

/**
 * The SVG if it is safe to rasterize on this machine, else null. A model wrote
 * it, and the rasterizer runs here: anything that could reach outside the
 * document (a file, a URL, a script, an entity) is refused, not repaired.
 */
export function safeSvg(svg: string): string | null {
  const text = svg.trim();
  if (text.length > 200_000) return null;
  if (!/^<svg[\s>]/i.test(text) || !/<\/svg>$/i.test(text)) return null;
  if (/<\s*(script|image|foreignObject|style|iframe)\b/i.test(text)) return null;
  if (/<!(DOCTYPE|ENTITY)/i.test(text)) return null;
  if (/href\s*=\s*["']\s*(?!#)/i.test(text)) return null;
  if (/url\(\s*["']?\s*(?!#)/i.test(text)) return null;
  if (/javascript:|@import/i.test(text)) return null;
  return text;
}

export interface DesignedScenes {
  /** Absolute PNG paths, in order. */
  images: string[];
  costUsd: number;
  model: string;
}

export interface SceneRequest {
  brief: string;
  title: string;
  durationSec: number;
  /** Where to write the PNGs. */
  dir: string;
}

export async function designScenes(
  request: SceneRequest,
  options: { client?: Anthropic; signal?: AbortSignal } = {},
): Promise<DesignedScenes> {
  const count = sceneCount(request.durationSec);
  const title = request.title.trim();
  const answer = await askClaude(
    ScenesSchema,
    {
      system: SYSTEM,
      prompt: [
        title === '' ? 'An untitled song.' : `The song is called "${title.slice(0, 120)}".`,
        `It lasts ${Math.round(request.durationSec)} seconds.`,
        `Visual brief: ${request.brief}`,
        `Draw exactly ${count} scenes, in order from the opening of the song to its end.`,
      ].join('\n\n'),
      maxTokens: MAX_TOKENS,
      effort: 'medium',
    },
    options,
  );

  await mkdir(request.dir, { recursive: true });
  const images: string[] = [];
  for (const [index, scene] of answer.value.scenes.slice(0, count).entries()) {
    const svg = safeSvg(scene.svg);
    if (svg === null) continue;
    try {
      const png = new Resvg(svg, {
        fitTo: { mode: 'width', value: WIDTH },
        font: { loadSystemFonts: false },
        background: '#000000',
      })
        .render()
        .asPng();
      const file = join(request.dir, `scene-${index}.png`);
      await writeFile(file, png);
      images.push(file);
    } catch {
      // An SVG the rasterizer cannot read costs that scene, not the video.
    }
  }
  if (images.length < 2) {
    throw new Error(`Claude's scenes could not be drawn: ${images.length} of ${count} were usable.`);
  }
  return { images, costUsd: answer.costUsd, model: answer.model };
}
