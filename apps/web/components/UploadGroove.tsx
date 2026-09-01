'use client';

import { useId, useState, type ChangeEvent, type DragEvent } from 'react';

import type { AnalyserStatus } from '../lib/analysis/types';

/**
 * The control that hands a recording to the analyser.
 *
 * Two things it deliberately does before uploading anything. It reads the
 * duration out of an <audio> element first, so a forty-minute set is refused in
 * about two hundred milliseconds instead of after a full upload and a decode.
 * And it never refuses silently: when the analyser is warming or absent, the
 * control says so and stays usable, because a disabled box with no explanation
 * is indistinguishable from a broken one.
 *
 * The file input is a real input. A div with a click handler looks the same and
 * is unreachable by keyboard, and this has to work on a machine someone else is
 * driving. It is hidden visually rather than replaced: the browser renders its
 * button and its "no file chosen" text in the OS language, which put French in
 * the middle of an English page. A styled label drives the same input, so the
 * copy is ours and the keyboard path is unchanged.
 */

/** The analyser's own limit, from services/rhythm/rhythm/decode.py. */
export const MAX_UPLOAD_SEC = 600;

/**
 * A file that fires neither `loadedmetadata` nor `error` would otherwise leave
 * the control waiting forever. Two hundred milliseconds is the normal case; a
 * second and a half is already a browser that cannot read this format.
 */
const PROBE_TIMEOUT_MS = 1_500;

export type UploadTone = 'idle' | 'working' | 'error';

interface UploadGrooveProps {
  /** The file passed the duration gate and is worth uploading. */
  onAccept: (file: File) => void;
  /** Refused here, before any bytes left the machine. */
  onRefuse: (message: string) => void;
  /** True while an analysis is running: one file at a time, one worker. */
  busy: boolean;
  /** Null until the first readiness answer has come back. */
  analyser: AnalyserStatus | null;
  /** One line under the control: what just happened to the file. */
  note?: string | null;
  noteTone?: UploadTone;
}

/**
 * How long the recording is, according to the browser, or null when it will not
 * say.
 *
 * A file the browser cannot read metadata for is NOT refused. The analyser
 * decodes formats a browser may decline to play, and guessing here would turn
 * a measurable recording into an error message about a limit it never hit.
 */
async function audioDuration(file: File): Promise<number | null> {
  const url = URL.createObjectURL(file);
  const probe = new Audio();
  probe.preload = 'metadata';

  try {
    return await new Promise<number | null>((resolve) => {
      const timer = window.setTimeout(() => resolve(null), PROBE_TIMEOUT_MS);

      const finish = (value: number | null): void => {
        window.clearTimeout(timer);
        resolve(value);
      };

      probe.addEventListener(
        'loadedmetadata',
        () => finish(Number.isFinite(probe.duration) ? probe.duration : null),
        { once: true },
      );
      probe.addEventListener('error', () => finish(null), { once: true });

      probe.src = url;
    });
  } finally {
    // Both, or a refused two-hundred-megabyte file stays in memory for the
    // rest of the session and the element keeps fetching it.
    probe.removeAttribute('src');
    probe.load();
    URL.revokeObjectURL(url);
  }
}

function minutesAndSeconds(seconds: number): string {
  const whole = Math.round(seconds);
  return `${Math.floor(whole / 60)}:${String(whole % 60).padStart(2, '0')}`;
}

function hintFor(busy: boolean, checking: boolean, analyser: AnalyserStatus | null): string {
  if (checking) return 'Reading how long that file is.';
  if (busy) return 'Measuring. One recording at a time — this machine has one analysis worker.';

  if (analyser?.state === 'warming') {
    const elapsed = analyser.warmupElapsedSec;
    const expected = analyser.warmupExpectedSec;
    const figures =
      elapsed !== undefined && expected !== undefined
        ? ` — ${Math.round(elapsed)}s of about ${Math.round(expected)}s`
        : '';
    return `The analyser is still loading its models${figures}. A file sent now comes straight back refused; the wait is once per start, not once per file.`;
  }

  if (analyser?.state === 'down' || analyser?.state === 'failed') {
    return 'The analyser is not answering, so an upload has nowhere to go. You can still pick a rhythm from the library and generate a song.';
  }

  return 'Drop an audio file here, or choose one. Up to ten minutes; it is measured on this machine.';
}

export function UploadGroove({
  onAccept,
  onRefuse,
  busy,
  analyser,
  note,
  noteTone = 'idle',
}: UploadGrooveProps) {
  const inputId = useId();
  const hintId = useId();
  const [dragging, setDragging] = useState(false);
  const [checking, setChecking] = useState(false);
  const [chosen, setChosen] = useState<string | null>(null);

  async function offer(file: File | null): Promise<void> {
    if (file === null || busy || checking) return;

    setChosen(file.name);
    setChecking(true);
    const length = await audioDuration(file);
    setChecking(false);

    if (length !== null && length > MAX_UPLOAD_SEC) {
      onRefuse(
        `${file.name} runs ${minutesAndSeconds(length)}. The analyser takes ten minutes at most, so nothing was uploaded.`,
      );
      return;
    }

    onAccept(file);
  }

  function onChange(event: ChangeEvent<HTMLInputElement>): void {
    const file = event.target.files?.item(0) ?? null;
    // Cleared so that choosing the same file twice fires `change` twice, which
    // is what someone re-running a measurement after a refusal expects.
    event.target.value = '';
    void offer(file);
  }

  function onDrop(event: DragEvent<HTMLDivElement>): void {
    event.preventDefault();
    setDragging(false);
    void offer(event.dataTransfer.files.item(0));
  }

  function onDragOver(event: DragEvent<HTMLDivElement>): void {
    event.preventDefault();
    if (!busy && !checking) setDragging(true);
  }

  function onDragLeave(event: DragEvent<HTMLDivElement>): void {
    // `dragleave` also fires when the pointer crosses onto a child, which would
    // otherwise make the target flicker on the way in.
    const leaving = event.relatedTarget as Node | null;
    if (leaving !== null && event.currentTarget.contains(leaving)) return;
    setDragging(false);
  }

  return (
    <div className="field">
      <label htmlFor={inputId}>Measure your own recording</label>

      <div
        className="dropzone"
        data-dragging={dragging ? '' : undefined}
        onDragOver={onDragOver}
        onDragLeave={onDragLeave}
        onDrop={onDrop}
      >
        <input
          id={inputId}
          className="dropzone-input"
          type="file"
          accept="audio/*"
          disabled={busy || checking}
          aria-describedby={hintId}
          onChange={onChange}
        />
        <div className="dropzone-control">
          <label className="dropzone-button" htmlFor={inputId}>
            Choose a file
          </label>
          <span className="dropzone-filename">{chosen ?? 'No file chosen'}</span>
        </div>
        <p className="dropzone-hint" id={hintId}>
          {hintFor(busy, checking, analyser)}
        </p>
      </div>

      {note ? (
        <p className="dropzone-note" data-tone={noteTone} role="status" aria-live="polite">
          {note}
        </p>
      ) : null}
    </div>
  );
}
