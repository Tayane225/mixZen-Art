/**
 * Record a backup video of the whole demonstration.
 *
 * The one failure nothing else in this repository can cover is a venue network
 * that does not work at all. The cache survives a dead generator and demo mode
 * survives a slow one, but neither survives a laptop that cannot reach the
 * Space, cannot reach the marketplace it is serving, and is being watched. A
 * recording made the day before, on a network that worked, is the answer to
 * that — and it has to exist BEFORE the day, which is what this is for.
 *
 *   node scripts/record-demo.mjs                       (docs/demo-backup.mp4, 180s)
 *   node scripts/record-demo.mjs out.mp4 240
 *   node scripts/record-demo.mjs --help
 *
 * It captures the desktop, not the browser window, and that is deliberate: a
 * backup whose whole job is to be believed should show the terminal running the
 * analyser and the address bar saying localhost, not a clean crop that could
 * have been made anywhere.
 *
 * Node built-ins only, like scripts/preflight.mjs and for the same reason —
 * this has to run on a fresh clone.
 */

import { spawn, spawnSync } from 'node:child_process';
import { existsSync, mkdirSync } from 'node:fs';
import { delimiter, dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const REPO_ROOT = resolve(fileURLToPath(new URL('..', import.meta.url)));

const DEFAULT_OUT = join('docs', 'demo-backup.mp4');
const DEFAULT_SECONDS = 180;
const MIN_SECONDS = 30;
const MAX_SECONDS = 1_800;

/** Long enough to reach the browser and put it in front, short enough to wait through. */
const LEAD_IN_SEC = 5;

/**
 * Twelve frames a second, encoded as fast as x264 can.
 *
 * Not a quality decision. This machine has two cores, and everything being
 * recorded wants them: the analyser is measuring a 30-second excerpt, the video
 * renderer is running ffmpeg of its own, and the encoder is competing with
 * both. At 30fps and a normal preset the capture starves the thing it is
 * capturing, and the recording then shows a demonstration slower than the real
 * one — which is worse than a backup that looks a little steppy. Nothing on
 * screen here is faster than a page transition.
 */
const FRAMERATE = 12;
const X264_PRESET = 'ultrafast';
const X264_CRF = '28';

/**
 * Desktop audio devices, by the names Windows gives loopbacks.
 *
 * A microphone is not on this list. Recording one would pick up the room and
 * the presenter rehearsing, and hand back a backup nobody can play to a marker
 * — so a machine with no loopback records silent and is told so, rather than
 * being given the room by default.
 */
const LOOPBACK_DEVICE =
  /stereo\s*mix|what\s*u\s*hear|wave\s*out\s*mix|loopback|virtual-audio-capturer|cable\s*output|voicemeeter\s*out/i;

/**
 * What to do while it records, and when.
 *
 * The seconds are the measured ones from docs/DEMO.md — an analysis is 18 to 23
 * seconds, a generation about 16, a video about 2.1x realtime — with enough
 * around each to talk over it. docs/VIVA.md has the same running order in
 * prose, with what to say at each step and what to say when one of them fails.
 */
const CUES = [
  {
    seconds: 20,
    say: 'The studio at http://localhost:3000. Scroll the twenty families, pick one, type a title, a line of lyrics, a language.',
  },
  {
    seconds: 25,
    say: 'Drag a recording onto "Upload a groove". Tempo and meter land at about 10s, the wheel at 13s, the whole run in 18-23s.',
  },
  {
    seconds: 20,
    say: 'Compose from that measurement. About 16s when the free quota answers.',
  },
  {
    seconds: 10,
    say: 'Point at the provenance line: "Generated now" or "From the library". Say which one it is.',
  },
  {
    seconds: 35,
    say: 'Make the video. Roughly half the length of the song, so about 30s for a 60s track.',
  },
  { seconds: 15, say: 'Publish it: a title, a name to publish under, a price.' },
  {
    seconds: 25,
    say: 'Open /market, open the listing, press play. Read the "nothing here is for sale" line.',
  },
  {
    seconds: 20,
    say: 'Open /about. The stage timings and the limitations are already written on that page.',
  },
];

const CUED_SECONDS = CUES.reduce((total, cue) => total + cue.seconds, 0);

const HELP = `Record a backup video of the demonstration.

  node scripts/record-demo.mjs [output.mp4] [seconds]

  output.mp4   where to write it       (default ${DEFAULT_OUT})
  seconds      how long to record      (default ${DEFAULT_SECONDS}, the flow needs ${CUED_SECONDS})

  --audio NAME  record from that DirectShow audio device
  --no-audio    record silent even if a loopback device is found
  --force       overwrite the output file if it already exists
  --help        this

Captures the whole desktop. Have the analyser warm and the pre-flight green
before you start it: \`pnpm analyser\`, wait about 75s, \`pnpm dev\`, \`pnpm preflight\`.`;

/**
 * ffmpeg, in the order services/video/render.py looks for it.
 *
 * Copied from scripts/preflight.mjs rather than imported, because that file
 * runs its whole pre-flight at import and this must not start one.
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

/**
 * The DirectShow audio devices this machine has.
 *
 * ffmpeg prints the list to stderr and then exits non-zero, because there is no
 * input called `dummy` — the failure IS the listing, so the exit code is
 * ignored on purpose. Two output shapes are parsed: recent builds tag each line
 * `(audio)`, older ones group the audio devices under a heading, and which one
 * a venue machine has is not worth finding out on the day.
 */
function audioDevices(ffmpeg) {
  const probe = spawnSync(ffmpeg, ['-hide_banner', '-list_devices', 'true', '-f', 'dshow', '-i', 'dummy'], {
    encoding: 'utf8',
    windowsHide: true,
  });

  const names = [];
  let underAudioHeading = false;

  for (const line of (probe.stderr ?? '').split(/\r?\n/)) {
    if (/DirectShow audio devices/i.test(line)) {
      underAudioHeading = true;
      continue;
    }
    if (/DirectShow video devices/i.test(line)) {
      underAudioHeading = false;
      continue;
    }
    // The alternative name is the device path, which works as an argument but
    // is unreadable in the line this script prints back to the operator.
    if (/Alternative name/i.test(line)) continue;

    const quoted = /"([^"]+)"/.exec(line);
    if (quoted === null) continue;

    const tagged = /\(audio\)\s*$/.test(line);
    if (tagged || (underAudioHeading && !/\(video\)\s*$/.test(line))) names.push(quoted[1]);
  }

  return names;
}

function parseArgs(argv) {
  const positional = [];
  let audio = null;
  let noAudio = false;
  let force = false;

  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    if (arg === '--help' || arg === '-h') return { help: true };
    else if (arg === '--force') force = true;
    else if (arg === '--no-audio') noAudio = true;
    else if (arg === '--audio') {
      audio = argv[i + 1] ?? null;
      if (audio === null) return { error: '--audio needs the name of a device after it.' };
      i += 1;
    } else if (arg.startsWith('-')) return { error: `Unknown option ${arg}. Try --help.` };
    else positional.push(arg);
  }

  const [out = DEFAULT_OUT, rawSeconds] = positional;
  if (positional.length > 2) return { error: 'Expected at most an output path and a duration.' };

  const seconds = rawSeconds === undefined ? DEFAULT_SECONDS : Number(rawSeconds);
  if (!Number.isFinite(seconds) || !Number.isInteger(seconds)) {
    return { error: `Duration must be a whole number of seconds, not ${rawSeconds}.` };
  }
  if (seconds < MIN_SECONDS || seconds > MAX_SECONDS) {
    return { error: `Duration must be between ${MIN_SECONDS} and ${MAX_SECONDS} seconds.` };
  }

  return { out: resolve(REPO_ROOT, out), seconds, audio, noAudio, force };
}

function clock(seconds) {
  const minutes = Math.floor(seconds / 60);
  return `${minutes}:${String(seconds % 60).padStart(2, '0')}`;
}

/** The cue sheet, with each step's offset from the moment recording starts. */
function printCues(seconds) {
  console.log('\nWhat to do while it records:\n');

  let at = 0;
  for (const cue of CUES) {
    // Said plainly rather than dropped: a cue past the end of the recording
    // would otherwise be read as a step that fitted and was not performed.
    const past = at >= seconds ? '  (past the end of this recording)' : '';
    console.log(`  ${clock(at).padStart(5)}  ${cue.say}${past}`);
    at += cue.seconds;
  }

  if (seconds < CUED_SECONDS) {
    console.log(
      `\n  ${seconds}s does not fit the whole flow, which needs about ${CUED_SECONDS}s. ` +
        'Record it again longer, or accept that it stops partway.',
    );
  }
}

function main() {
  const args = parseArgs(process.argv.slice(2));

  if (args.help) {
    console.log(HELP);
    return;
  }
  if (args.error) {
    console.error(args.error);
    process.exitCode = 1;
    return;
  }

  // Checked before anything else, and named, because "ffmpeg is missing" is a
  // problem with a fix and every other message here would be noise on top of it.
  const ffmpeg = findFfmpeg();
  if (ffmpeg === null) {
    console.error(
      'No ffmpeg. Looked on PATH and at C:\\ffmpeg\\bin\\ffmpeg.exe, and found neither.\n' +
        'Install it there or put it on PATH, then run this again. `pnpm preflight` checks the\n' +
        'same thing, and the music video needs it too.',
    );
    process.exitCode = 1;
    return;
  }
  console.log(`ffmpeg    ${ffmpeg}`);

  if (process.platform !== 'win32') {
    console.error(
      `\nThis records a Windows desktop through ffmpeg's gdigrab, and this is ${process.platform}.\n` +
        'The equivalent input is x11grab on Linux and avfoundation on macOS; neither is wired\n' +
        'up here, because the machine that gives the demonstration runs Windows.',
    );
    process.exitCode = 1;
    return;
  }

  if (existsSync(args.out) && !args.force) {
    console.error(
      `\n${args.out} already exists.\nA good take is worth more than this one. Pass --force to overwrite it, or give another name.`,
    );
    process.exitCode = 1;
    return;
  }
  mkdirSync(dirname(args.out), { recursive: true });

  let audioDevice = null;
  if (args.audio !== null) {
    audioDevice = args.audio;
  } else if (!args.noAudio) {
    const devices = audioDevices(ffmpeg);
    audioDevice = devices.find((name) => LOOPBACK_DEVICE.test(name)) ?? null;

    if (audioDevice === null) {
      console.log(
        'audio     none — this machine has no loopback device, so the recording is SILENT.\n' +
          '          A silent backup still shows the flow, the provenance line and the market.\n' +
          '          It does not let anyone hear the track, so play one from the cache if you use it.',
      );
      for (const name of devices) console.log(`          available: --audio "${name}"`);
    }
  }
  if (audioDevice !== null) console.log(`audio     ${audioDevice}`);

  const ffmpegArgs = [
    '-hide_banner',
    // Quiet on purpose. gdigrab is recording this terminal too, and ffmpeg's
    // per-second progress line would scroll through the whole backup.
    '-loglevel',
    'error',
    '-nostats',
    ...(args.force ? ['-y'] : ['-n']),

    // A capture cannot be paused while the encoder catches up, so the queue in
    // front of each input is what stands between a busy core and a dropped
    // second of the demonstration.
    '-thread_queue_size',
    '512',
    '-f',
    'gdigrab',
    '-framerate',
    String(FRAMERATE),
    '-i',
    'desktop',

    ...(audioDevice === null
      ? []
      : ['-thread_queue_size', '512', '-f', 'dshow', '-i', `audio=${audioDevice}`]),

    '-t',
    String(args.seconds),
    '-c:v',
    'libx264',
    '-preset',
    X264_PRESET,
    '-crf',
    X264_CRF,
    // A desktop can be an odd number of pixels across on a scaled display, and
    // yuv420p cannot represent that. Rounding down by one pixel here is the
    // difference between a file that plays everywhere and one ffmpeg refuses to
    // write at all — which would be found out the morning after.
    '-vf',
    'scale=trunc(iw/2)*2:trunc(ih/2)*2,format=yuv420p',
    ...(audioDevice === null ? [] : ['-c:a', 'aac', '-b:a', '128k']),
    // The index goes at the front, so the file plays from a memory stick, from
    // a browser and from inside a slide deck without being read end to end
    // first. It costs one rewrite when the recording stops.
    '-movflags',
    '+faststart',
    args.out,
  ];

  printCues(args.seconds);

  const finishesAt = new Date(Date.now() + (LEAD_IN_SEC + args.seconds) * 1000);
  console.log(
    `\nRecording the whole desktop for ${args.seconds}s into ${args.out}.\n` +
      `It stops by itself at about ${finishesAt.toLocaleTimeString('en-GB')}. ` +
      'Ctrl+C stops it early and still leaves a playable file.\n' +
      `Starting in ${LEAD_IN_SEC}s — put the browser in front now.`,
  );

  setTimeout(() => {
    const child = spawn(ffmpeg, ffmpegArgs, {
      stdio: ['pipe', 'inherit', 'inherit'],
      windowsHide: true,
    });

    // Ctrl+C on Windows reaches ffmpeg too, so by the time this runs the pipe
    // may already be closing. An unhandled EPIPE here would take the process
    // down in the middle of the thing it is trying to finish cleanly.
    child.stdin.on('error', () => {});

    // `q` on stdin is how ffmpeg is asked to stop and write the file's index.
    // Killing it instead leaves an mp4 with no index, which no player will
    // open — and a backup that cannot be played is the one outcome this whole
    // script exists to prevent.
    const stop = () => {
      console.log('\nStopping. Waiting for ffmpeg to finish the file.');
      child.stdin.write('q\n');
    };
    process.on('SIGINT', stop);

    child.on('error', (cause) => {
      console.error(`\nffmpeg could not be started: ${cause.message}`);
      process.exitCode = 1;
    });

    child.on('close', (code) => {
      process.off('SIGINT', stop);

      if (code === 0) {
        console.log(`\nWrote ${args.out}. Play it back before you rely on it.`);
        return;
      }
      console.error(
        `\nffmpeg exited ${code}. Its own error is above this line, and it is the one to read.`,
      );
      process.exitCode = 1;
    });
  }, LEAD_IN_SEC * 1000);
}

main();
