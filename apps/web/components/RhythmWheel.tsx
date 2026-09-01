'use client';

import { useMemo, type ReactElement } from 'react';

/**
 * The groove fingerprint, drawn in its own geometry.
 *
 * `services/rhythm` folds one BAR of onset energy onto 192 bins. That is a
 * cyclic structure, so a linear waveform misrepresents it — and rhythm
 * traditions across West Africa, Brazil and South Asia have notated cycles as
 * wheels for a very long time. Each spoke is one bin at its measured energy;
 * spokes on a pulse are drawn in teal and longer, so the meter is legible at a
 * glance without a legend.
 *
 * This is the measurement, not an illustration of it — which is also why the
 * wheel arrives in pieces. An analysis reports the beat grid at around ten
 * seconds and the fingerprint at thirteen, and each part of the drawing appears
 * when the analyser has reported it and not before. Nothing here has a
 * plausible default: a wheel drawn from assumptions would be indistinguishable
 * from one drawn from a file.
 */

type SpokeKind = 'bin' | 'pulse' | 'downbeat';

interface RhythmWheelProps {
  /** 192 values, normalised 0..1. Absent until the groove stage lands. */
  fingerprint?: readonly number[];
  /**
   * Beats per bar, as measured. There is deliberately no default: before the
   * beat tracker has run there are no pulses, and 4/4 is the analyser's
   * fallback rather than a reading of this recording. Leave it out — as the
   * caller must when `meterMeasured` is false — and no spoke is drawn as a
   * pulse.
   */
  pulsesPerBar?: number;
  tempoBpm?: number;
  /** The measured name. `null` means measured and unnamed, which is a result. */
  label?: string | null;
  /** Stands in for the name until one has been measured. */
  awaiting?: string;
  /** Fraction through the bar, 0..1. Drives the playhead. */
  progress?: number;
  /**
   * Changes when a new fingerprint is measured. Without it React keeps the
   * existing <path> and swaps `d`, so the contour of one recording would be
   * replaced in place by another's with nothing to mark the cut.
   */
  drawId?: string | number;
}

const SIZE = 440;
const CENTRE = SIZE / 2;
const INNER = 118;
const OUTER = 196;

/** Shortest a pulse spoke is drawn, so the meter stays legible on a quiet bar. */
const PULSE_FLOOR = 0.34;

function polar(angleTurns: number, radius: number): [number, number] {
  // Start at 12 o'clock and run clockwise, the way a bar is counted.
  const radians = (angleTurns - 0.25) * Math.PI * 2;
  // Rounded, because React serialises a number attribute on the server and
  // compares it to the client's own computation: full float precision differs
  // in the last digit and reports a hydration mismatch on every spoke.
  return [
    round(CENTRE + Math.cos(radians) * radius),
    round(CENTRE + Math.sin(radians) * radius),
  ];
}

function round(value: number): number {
  return Math.round(value * 1000) / 1000;
}

/** Closed contour through every bin, at its measured energy. */
function areaPath(bins: readonly number[]): string {
  const points = bins.map((value, index) => {
    const energy = Math.max(0, Math.min(1, value));
    return polar(index / bins.length, INNER + (OUTER - INNER) * energy);
  });

  return `${points.map(([x, y], i) => `${i === 0 ? 'M' : 'L'}${x} ${y}`).join(' ')} Z`;
}

function spoke(
  key: number,
  turn: number,
  reach: number,
  kind: SpokeKind,
  opacity: number,
): ReactElement {
  const [x1, y1] = polar(turn, INNER);
  const [x2, y2] = polar(turn, reach);

  return (
    <line
      key={key}
      x1={x1}
      y1={y1}
      x2={x2}
      y2={y2}
      stroke={kind === 'bin' ? 'var(--brass)' : 'var(--teal)'}
      strokeOpacity={opacity}
      strokeWidth={kind === 'downbeat' ? 3.5 : kind === 'pulse' ? 2.2 : 1.4}
      strokeLinecap="round"
    />
  );
}

/**
 * The spokes for whatever has been measured so far.
 *
 * Keyed so that the two cases are different elements rather than one element
 * with different children: when the fingerprint lands the whole set is replaced
 * at once, which is the cut the CSS then draws in.
 */
function spokesFor(bins: readonly number[] | undefined, pulses: number | null): ReactElement | null {
  if (bins) {
    const binsPerPulse = pulses === null ? null : bins.length / pulses;

    return (
      <g className="wheel-spokes" key="measured">
        {bins.map((value, index) => {
          const onPulse = binsPerPulse !== null && index % binsPerPulse < 1;
          // A floor keeps the wheel legible when the bar is sparse; silence
          // should read as a quiet ring, not a gap in the object.
          const energy = Math.max(0, Math.min(1, value));
          const reach =
            INNER + (OUTER - INNER) * (onPulse ? Math.max(energy, PULSE_FLOOR) : energy * 0.92);
          const kind: SpokeKind = onPulse ? (index === 0 ? 'downbeat' : 'pulse') : 'bin';

          return spoke(
            index,
            index / bins.length,
            reach,
            kind,
            onPulse ? 0.95 : 0.28 + energy * 0.55,
          );
        })}
      </g>
    );
  }

  if (pulses === null) return null;

  // Between the beats event and the groove event the meter is measured and the
  // energy is not. These spokes say where the pulses fall and nothing about how
  // loud they are, so every one of them is drawn at the same length.
  return (
    <g className="wheel-spokes" key="pulses">
      {Array.from({ length: pulses }, (_, index) =>
        spoke(
          index,
          index / pulses,
          INNER + (OUTER - INNER) * PULSE_FLOOR,
          index === 0 ? 'downbeat' : 'pulse',
          0.95,
        ),
      )}
    </g>
  );
}

export function RhythmWheel({
  fingerprint,
  pulsesPerBar,
  tempoBpm,
  label,
  awaiting = 'awaiting a rhythm',
  progress,
  drawId,
}: RhythmWheelProps) {
  const pulses = pulsesPerBar !== undefined && pulsesPerBar >= 1 ? Math.round(pulsesPerBar) : null;

  // Rebuilt only when a measurement changes, and not when the playhead moves:
  // the sweep sets `progress` thirty times a second, and this is 192 elements
  // on a two-core laptop that is running the analyser at the same time.
  const spokes = useMemo(() => spokesFor(fingerprint, pulses), [fingerprint, pulses]);

  const contour = useMemo(
    () =>
      fingerprint ? (
        <path
          key={drawId ?? 'contour'}
          className="wheel-contour"
          d={areaPath(fingerprint)}
          // Normalises the dash to the whole path, so one CSS rule draws any
          // fingerprint on regardless of how long its outline happens to be.
          pathLength={1}
          fill="var(--brass)"
          stroke="var(--brass)"
          strokeOpacity={0.55}
          strokeWidth={1.25}
          strokeLinejoin="round"
        />
      ) : null,
    [fingerprint, drawId],
  );

  const measured = [
    tempoBpm ? `${Math.round(tempoBpm)} beats per minute` : null,
    pulses !== null ? `${pulses} beats per bar` : null,
    fingerprint ? 'onset energy across one bar' : null,
  ].filter((part): part is string => part !== null);

  // `null` is a measured absence of a name; `undefined` is a name not measured
  // yet. Collapsing the two would report an unfinished analysis as an unnamed
  // rhythm for the eight seconds between the beat grid and the naming.
  const name = label === null ? 'unnamed rhythm' : (label ?? awaiting);

  return (
    <div className="wheel-frame">
      <svg
        viewBox={`0 0 ${SIZE} ${SIZE}`}
        width="100%"
        height="100%"
        role="img"
        aria-label={
          measured.length > 0
            ? `Groove fingerprint: ${measured.join(', ')}`
            : 'Groove fingerprint — nothing measured yet'
        }
      >
        <circle cx={CENTRE} cy={CENTRE} r={OUTER + 12} fill="none" stroke="var(--indigo-800)" />
        <circle cx={CENTRE} cy={CENTRE} r={INNER - 14} fill="none" stroke="var(--indigo-800)" />
        <circle cx={CENTRE} cy={CENTRE} r={INNER} fill="none" stroke="var(--indigo-700)" />

        {/* The fingerprint as a closed area. A bar's onset energy is a
            continuous contour, and drawing it as one keeps the shape legible
            whether the source is a sparse click track or dense studio music —
            without inventing energy where the measurement found none. */}
        {contour}

        {spokes}

        {progress !== undefined && Number.isFinite(progress) ? (
          <line
            x1={polar(progress, INNER - 12)[0]}
            y1={polar(progress, INNER - 12)[1]}
            x2={polar(progress, OUTER + 12)[0]}
            y2={polar(progress, OUTER + 12)[1]}
            stroke="var(--bone)"
            strokeWidth={1.5}
            strokeOpacity={0.7}
          />
        ) : null}
      </svg>

      <div className="wheel-readout">
        {tempoBpm ? (
          <>
            <span className="wheel-bpm">{Math.round(tempoBpm)}</span>
            <span className="wheel-label">{name}</span>
          </>
        ) : (
          <span className="wheel-label">{name}</span>
        )}
      </div>
    </div>
  );
}
