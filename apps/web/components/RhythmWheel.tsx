import { GROOVE_FINGERPRINT_LENGTH } from '@repo/core/constants.ts';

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
 * This is the measurement, not an illustration of it.
 */

interface RhythmWheelProps {
  /** 192 values, normalised 0..1. Absent while nothing has been analysed. */
  fingerprint?: readonly number[];
  /** Beats per bar, so the pulse spokes land in the right places. */
  pulsesPerBar?: number;
  tempoBpm?: number;
  label?: string | null;
  /** Fraction through the bar, 0..1. Drives the playhead. */
  progress?: number;
}

const SIZE = 440;
const CENTRE = SIZE / 2;
const INNER = 118;
const OUTER = 196;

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

export function RhythmWheel({
  fingerprint,
  pulsesPerBar = 4,
  tempoBpm,
  label,
  progress,
}: RhythmWheelProps) {
  const bins = fingerprint ?? new Array<number>(GROOVE_FINGERPRINT_LENGTH).fill(0);
  const binsPerPulse = bins.length / Math.max(pulsesPerBar, 1);

  return (
    <div className="wheel-frame">
      <svg
        viewBox={`0 0 ${SIZE} ${SIZE}`}
        width="100%"
        height="100%"
        role="img"
        aria-label={
          fingerprint
            ? `Groove fingerprint: ${tempoBpm ? `${Math.round(tempoBpm)} beats per minute, ` : ''}${pulsesPerBar} beats per bar`
            : 'Groove fingerprint — nothing analysed yet'
        }
      >
        <circle cx={CENTRE} cy={CENTRE} r={OUTER + 12} fill="none" stroke="var(--indigo-800)" />
        <circle cx={CENTRE} cy={CENTRE} r={INNER - 14} fill="none" stroke="var(--indigo-800)" />
        <circle cx={CENTRE} cy={CENTRE} r={INNER} fill="none" stroke="var(--indigo-700)" />

        {/* The fingerprint as a closed area. A bar's onset energy is a
            continuous contour, and drawing it as one keeps the shape legible
            whether the source is a sparse click track or dense studio music —
            without inventing energy where the measurement found none. */}
        <path
          d={areaPath(bins)}
          fill="var(--brass)"
          fillOpacity={0.16}
          stroke="var(--brass)"
          strokeOpacity={0.55}
          strokeWidth={1.25}
          strokeLinejoin="round"
        />

        {bins.map((value, index) => {
          const turn = index / bins.length;
          const onPulse = index % binsPerPulse < 1;
          const isDownbeat = index === 0;
          // A floor keeps the wheel legible when the bar is sparse; silence
          // should read as a quiet ring, not a gap in the object.
          const energy = Math.max(0, Math.min(1, value));
          const reach = INNER + (OUTER - INNER) * (onPulse ? Math.max(energy, 0.34) : energy * 0.92);

          const [x1, y1] = polar(turn, INNER);
          const [x2, y2] = polar(turn, reach);

          return (
            <line
              key={index}
              x1={x1}
              y1={y1}
              x2={x2}
              y2={y2}
              stroke={onPulse ? 'var(--teal)' : 'var(--brass)'}
              strokeOpacity={onPulse ? 0.95 : 0.28 + energy * 0.55}
              strokeWidth={isDownbeat ? 3.5 : onPulse ? 2.2 : 1.4}
              strokeLinecap="round"
            />
          );
        })}

        {progress !== undefined ? (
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
            <span className="wheel-label">{label ?? 'unnamed rhythm'}</span>
          </>
        ) : (
          <span className="wheel-label">awaiting a rhythm</span>
        )}
      </div>
    </div>
  );
}
