import { languageName } from '@repo/core/languages.ts';
import { resolveFamily } from '@repo/core/taxonomy.ts';

/**
 * Writing the visual brief a video model reads.
 *
 * The model sees only text (and, for continuity, the previous segment's last
 * frame). Everything the song is - its title, its mood, its rhythm, its tempo,
 * how loud each passage is - has to be said here, in the language of images.
 *
 * Two honesty rules shape it:
 *
 * - A cultural theme is only ever drawn from a rhythm family the studio is
 *   CONFIDENT about: one the user chose from the menu, or one the analyser
 *   named. A low-confidence guess must not become a costume. When the user asks
 *   for a cultural theme and there is no confident family, the brief falls back
 *   to abstract imagery and the result says so.
 * - The model is told not to render text. Lyrics inform imagery; they are not
 *   painted on screen, where a generative model would misspell them.
 */

export const VIDEO_STYLES = [
  'cinematic',
  'performance',
  'visualizer',
  'abstract',
  'cultural',
  'custom',
] as const;
export type VideoStyle = (typeof VIDEO_STYLES)[number];

export const VIDEO_STYLE_LABELS: Readonly<Record<VideoStyle, string>> = {
  cinematic: 'Cinematic music video',
  performance: 'Performance video',
  visualizer: 'Animated visualizer',
  abstract: 'Abstract visual art',
  cultural: 'Cultural and regional theme',
  custom: 'Your own visual prompt only',
};

const STYLE_BRIEFS: Readonly<Record<Exclude<VideoStyle, 'cultural' | 'custom'>, string>> = {
  cinematic:
    'A cinematic music video with a filmic colour grade, motivated lighting and shallow depth of field; scenes and camera movement follow the mood of the music.',
  performance:
    'A live performance music video: musicians and dancers performing to the beat in a real location, close-ups of hands on instruments and of movement, warm stage light.',
  visualizer:
    'An animated music visualizer: clean geometric shapes, waveforms and light pulses that move precisely on the beat against a dark background.',
  abstract:
    'Abstract visual art: flowing colour fields, organic textures and generative patterns that evolve with the music; no people.',
};

const CAMERA: Readonly<Record<VideoStyle, readonly string[]>> = {
  cinematic: ['dolly_in', 'dolly_right', 'dolly_out', 'dolly_left'],
  performance: ['static', 'dolly_left', 'dolly_in', 'dolly_right'],
  visualizer: ['static'],
  abstract: ['focus_shift', 'dolly_in'],
  cultural: ['dolly_in', 'jib_up', 'dolly_right', 'dolly_out'],
  custom: [],
};

export interface SongForVideo {
  title: string;
  /** The style slug that drove generation, or null. */
  styleSlug: string | null;
  /** True when that style was chosen from the menu or named confidently. */
  styleConfident: boolean;
  /** The user's own mood words when generating. */
  mood: string;
  lyrics: string;
  language: string;
  tempoBpm: number | null;
}

export interface BriefOptions {
  style: VideoStyle;
  userPrompt: string;
}

export interface VideoBrief {
  prompt: string;
  /** The style actually applied, after any fallback. */
  appliedStyle: VideoStyle;
  /** Set when a requested cultural theme was replaced, with the reason. */
  fallbackReason: string | null;
}

const MAX_PROMPT_CHARS = 5000;
const MAX_USER_PROMPT_CHARS = 1200;

function lyricLines(lyrics: string): string {
  const lines = lyrics
    .split(/\r?\n/)
    .map((line) => line.trim())
    .filter((line) => line !== '' && !/^\[.*\]$/.test(line));
  return lines.slice(0, 3).join(' / ').slice(0, 300);
}

export function buildBrief(song: SongForVideo, options: BriefOptions): VideoBrief {
  const family = song.styleSlug ? resolveFamily(song.styleSlug) : null;
  let style = options.style;
  let fallbackReason: string | null = null;

  if (style === 'cultural' && !(song.styleConfident && family)) {
    style = 'abstract';
    fallbackReason =
      'No rhythm family was confidently identified for this song, so no cultural theme was applied; abstract imagery was used instead.';
  }

  const userPrompt = options.userPrompt.trim().slice(0, MAX_USER_PROMPT_CHARS);
  if (style === 'custom' && userPrompt === '') {
    style = 'cinematic';
    fallbackReason = 'No visual prompt was written, so the cinematic style was used.';
  }

  const parts: string[] = [];
  if (style === 'custom') {
    parts.push(userPrompt);
  } else if (style === 'cultural' && family) {
    parts.push(
      `A music video whose imagery draws respectfully on the musical tradition of ${family.displayName} (${family.region}): contemporary, everyday places and people connected to that music, its instruments and dance, shown without stereotype or caricature.`,
    );
  } else {
    parts.push(STYLE_BRIEFS[style as keyof typeof STYLE_BRIEFS]);
  }

  const title = song.title.trim();
  if (title !== '') parts.push(`It accompanies the song "${title.slice(0, 120)}".`);
  if (song.mood.trim() !== '') parts.push(`The music is ${song.mood.trim().slice(0, 300)}.`);
  if (family && song.styleConfident && style !== 'cultural') {
    // A confident family still informs the motion, without dictating a setting.
    parts.push(`Its groove: ${family.description}`);
  }
  if (song.tempoBpm && song.tempoBpm > 0) {
    parts.push(`Movement and edits pulse at about ${Math.round(song.tempoBpm)} beats per minute.`);
  }
  const lines = lyricLines(song.lyrics);
  if (lines !== '') {
    const sung = song.language && song.language !== 'unknown' ? ` (sung in ${languageName(song.language)})` : '';
    parts.push(`Imagery may reflect the lyrics${sung}: "${lines}".`);
  }
  if (style !== 'custom' && userPrompt !== '') parts.push(userPrompt);
  parts.push('No on-screen text, captions, subtitles, logos or watermarks.');

  let prompt = parts.join(' ');
  if (prompt.length > MAX_PROMPT_CHARS) prompt = prompt.slice(0, MAX_PROMPT_CHARS);
  return { prompt, appliedStyle: style, fallbackReason };
}

export type Energy = 'low' | 'medium' | 'high';

/** One segment's brief: the shared brief plus where this moment sits in the song. */
export function segmentPrompt(
  brief: string,
  index: number,
  count: number,
  energy: Energy | null,
): string {
  const place =
    count === 1
      ? ''
      : index === 0
        ? 'This is the opening of the video.'
        : index === count - 1
          ? 'This is the closing section; let the imagery resolve.'
          : 'This continues seamlessly from the previous shot.';
  const intensity =
    energy === 'low'
      ? 'This passage is quiet and sparse: calm, slower movement.'
      : energy === 'high'
        ? 'This passage is the loudest and most intense: energetic movement and brighter light.'
        : '';
  return [brief, place, intensity].filter((part) => part !== '').join(' ').slice(0, MAX_PROMPT_CHARS);
}

/** A deterministic camera move per segment, so a regenerated segment matches its slot. */
export function cameraMotionFor(style: VideoStyle, index: number): string | null {
  const moves = CAMERA[style];
  return moves.length === 0 ? null : (moves[index % moves.length] ?? null);
}
