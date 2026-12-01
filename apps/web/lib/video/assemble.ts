import { spawn } from 'node:child_process';
import { existsSync } from 'node:fs';
import { writeFile } from 'node:fs/promises';
import { join } from 'node:path';

/**
 * ffmpeg and ffprobe, for cutting a song into segments and assembling the
 * generated clips back into one music video.
 *
 * Synchronisation is arithmetic, not hope. Every segment's frame count comes
 * from CUMULATIVE boundaries - round(end * fps) - round(start * fps) - so the
 * rounding of one segment never drifts into the next, and the frames sum to
 * exactly round(duration * fps) however many segments there are. Each clip is
 * trimmed or extended (last frame held) to precisely its count, the clips'
 * own audio is discarded, and the ORIGINAL song is muxed in as the only
 * soundtrack. A generated clip's audio can therefore never replace or distort
 * the song.
 *
 * Nothing is reported as done until ffprobe has confirmed the final file has
 * one H.264 video stream and one AAC audio stream whose length matches the song.
 */

export class AssemblyError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'AssemblyError';
  }
}

const WINDOWS_BIN = 'C:\\ffmpeg\\bin';

function tool(name: 'ffmpeg' | 'ffprobe'): string {
  const fixed = join(WINDOWS_BIN, `${name}.exe`);
  return process.platform === 'win32' && existsSync(fixed) ? fixed : name;
}

interface Ran {
  stdout: Buffer;
  stderr: string;
}

export function runTool(
  name: 'ffmpeg' | 'ffprobe',
  args: readonly string[],
  timeoutMs = 300_000,
): Promise<Ran> {
  return new Promise((resolve, reject) => {
    const child = spawn(tool(name), args, { windowsHide: true });
    const out: Buffer[] = [];
    let err = '';
    const timer = setTimeout(() => child.kill(), timeoutMs);
    child.stdout.on('data', (chunk: Buffer) => out.push(chunk));
    child.stderr.setEncoding('utf8');
    child.stderr.on('data', (chunk: string) => {
      err = (err + chunk).slice(-8000);
    });
    child.on('error', (cause) => {
      clearTimeout(timer);
      reject(
        new AssemblyError(
          (cause as NodeJS.ErrnoException).code === 'ENOENT'
            ? `${name} is not installed. Install ffmpeg, or put it in ${WINDOWS_BIN}.`
            : `${name} would not start: ${cause.message}`,
        ),
      );
    });
    child.on('close', (code) => {
      clearTimeout(timer);
      if (code === 0) resolve({ stdout: Buffer.concat(out), stderr: err });
      else {
        const last = err.trim().split(/\r?\n/).filter(Boolean).at(-1) ?? `exit code ${code}`;
        reject(new AssemblyError(`${name} failed: ${last}`));
      }
    });
  });
}

export interface Probe {
  durationSec: number;
  video: { codec: string; width: number; height: number; durationSec: number } | null;
  audio: { codec: string; durationSec: number; channels: number } | null;
}

export async function probe(file: string): Promise<Probe> {
  const { stdout } = await runTool('ffprobe', [
    '-v', 'error', '-show_entries',
    'format=duration:stream=codec_type,codec_name,width,height,duration,channels',
    '-of', 'json', file,
  ]);
  const parsed = JSON.parse(stdout.toString('utf8')) as {
    format?: { duration?: string };
    streams?: Array<Record<string, unknown>>;
  };
  const streams = parsed.streams ?? [];
  const video = streams.find((s) => s['codec_type'] === 'video');
  const audio = streams.find((s) => s['codec_type'] === 'audio');
  const total = Number(parsed.format?.duration ?? 0);
  return {
    durationSec: total,
    video: video
      ? {
          codec: String(video['codec_name']),
          width: Number(video['width']),
          height: Number(video['height']),
          durationSec: Number(video['duration'] ?? total),
        }
      : null,
    audio: audio
      ? {
          codec: String(audio['codec_name']),
          durationSec: Number(audio['duration'] ?? total),
          channels: Number(audio['channels'] ?? 0),
        }
      : null,
  };
}

/** Frame counts per segment from cumulative boundaries: they always sum exactly. */
export function frameCounts(boundaries: readonly number[], fps: number): number[] {
  const counts: number[] = [];
  for (let i = 0; i + 1 < boundaries.length; i += 1) {
    counts.push(
      Math.round((boundaries[i + 1] ?? 0) * fps) - Math.round((boundaries[i] ?? 0) * fps),
    );
  }
  return counts;
}

/** One segment of the song, sample-accurately, as a 192 kbps MP3. */
export async function sliceAudio(source: string, startSec: number, endSec: number, dest: string): Promise<void> {
  await runTool('ffmpeg', [
    '-hide_banner', '-loglevel', 'error', '-y', '-i', source,
    '-ss', startSec.toFixed(3), '-t', (endSec - startSec).toFixed(3),
    '-vn', '-ac', '2', '-ar', '44100', '-c:a', 'libmp3lame', '-b:a', '192k', dest,
  ]);
}

/** RMS level of each segment, in dB, from the song decoded at 8 kHz mono. */
export async function segmentLevels(source: string, boundaries: readonly number[]): Promise<number[]> {
  const rate = 8000;
  const { stdout } = await runTool('ffmpeg', [
    '-hide_banner', '-loglevel', 'error', '-i', source, '-ac', '1', '-ar', String(rate),
    '-f', 'f32le', 'pipe:1',
  ]);
  const samples = new Float32Array(stdout.buffer, stdout.byteOffset, Math.floor(stdout.length / 4));
  const levels: number[] = [];
  for (let i = 0; i + 1 < boundaries.length; i += 1) {
    const from = Math.floor((boundaries[i] ?? 0) * rate);
    const to = Math.min(samples.length, Math.floor((boundaries[i + 1] ?? 0) * rate));
    let sum = 0;
    for (let j = from; j < to; j += 1) sum += (samples[j] ?? 0) ** 2;
    const rms = Math.sqrt(sum / Math.max(1, to - from));
    levels.push(20 * Math.log10(Math.max(rms, 1e-6)));
  }
  return levels;
}

/** The last frame of a clip as a JPEG: the next segment's first frame, for continuity. */
export async function lastFrame(video: string, dest: string): Promise<void> {
  await runTool('ffmpeg', [
    '-hide_banner', '-loglevel', 'error', '-y', '-sseof', '-0.25', '-i', video,
    '-frames:v', '1', '-q:v', '3', dest,
  ]);
}

export interface Format {
  width: number;
  height: number;
  fps: number;
}

/**
 * A clip conformed to the final format and to EXACTLY `frames` frames: scaled
 * and letterboxed to size, resampled to the frame rate, its last frame held if
 * it came back short, cut if it came back long, and its audio removed.
 */
export async function conformClip(input: string, output: string, format: Format, frames: number): Promise<void> {
  const { width, height, fps } = format;
  await runTool('ffmpeg', [
    '-hide_banner', '-loglevel', 'error', '-y', '-i', input, '-an',
    '-vf',
    `scale=${width}:${height}:force_original_aspect_ratio=decrease,` +
      `pad=${width}:${height}:(ow-iw)/2:(oh-ih)/2:color=black,fps=${fps},format=yuv420p,` +
      'tpad=stop_mode=clone:stop_duration=30',
    '-frames:v', String(frames), '-r', String(fps),
    '-c:v', 'libx264', '-preset', 'veryfast', '-crf', '20', output,
  ]);
}

/** Join conformed clips without re-encoding (they share every parameter). */
export async function concatClips(clips: readonly string[], listFile: string, output: string): Promise<void> {
  const list = clips.map((clip) => `file '${clip.replace(/\\/g, '/').replace(/'/g, "'\\''")}'`).join('\n');
  await writeFile(listFile, `${list}\n`, 'utf8');
  await runTool('ffmpeg', [
    '-hide_banner', '-loglevel', 'error', '-y', '-f', 'concat', '-safe', '0', '-i', listFile,
    '-c', 'copy', output,
  ]);
}

/** The ORIGINAL song as the only soundtrack, cut to the song's own length. */
export async function muxSoundtrack(video: string, song: string, output: string, durationSec: number): Promise<void> {
  await runTool('ffmpeg', [
    '-hide_banner', '-loglevel', 'error', '-y', '-i', video, '-i', song,
    '-map', '0:v:0', '-map', '1:a:0', '-c:v', 'copy', '-c:a', 'aac', '-b:a', '192k',
    '-t', durationSec.toFixed(3), '-movflags', '+faststart', output,
  ]);
}

/** Refuse anything that is not a playable MP4 whose soundtrack matches the song. */
export async function validateFinal(file: string, songDurationSec: number, fps: number): Promise<Probe> {
  const info = await probe(file);
  if (!info.video || info.video.codec !== 'h264') {
    throw new AssemblyError('The assembled file has no H.264 video stream.');
  }
  if (!info.audio || info.audio.codec !== 'aac') {
    throw new AssemblyError('The assembled file has no AAC soundtrack.');
  }
  if (Math.abs(info.audio.durationSec - songDurationSec) > 0.15) {
    throw new AssemblyError(
      `The soundtrack is ${info.audio.durationSec.toFixed(2)}s but the song is ${songDurationSec.toFixed(2)}s.`,
    );
  }
  if (Math.abs(info.video.durationSec - songDurationSec) > 1 / fps + 0.1) {
    throw new AssemblyError(
      `The video is ${info.video.durationSec.toFixed(2)}s but the song is ${songDurationSec.toFixed(2)}s.`,
    );
  }
  return info;
}
