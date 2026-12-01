import { MIN_LABEL_CONFIDENCE } from '@repo/core/caption.ts';
import type { RhythmProfile } from '@repo/core/schemas.ts';
import { resolveFamily } from '@repo/core/taxonomy.ts';

/**
 * What the analyser said about the NAME of a measured rhythm, and how sure it is.
 *
 * Four rules this component exists to keep, all of them about not overstating:
 *
 * 1. A score is a score. Unless the analyser says its scores are calibrated,
 *    none is shown as a percentage or called a probability.
 * 2. Candidates are suggestions. When the analyser will not assert a name, its
 *    ranked guesses are shown under that heading and never as the answer.
 * 3. A name the caption will not carry is not presented as the name. The
 *    caption has its own floor (MIN_LABEL_CONFIDENCE); a naming below it is
 *    reported as dropped, exactly as before this component existed.
 * 4. The measurements stand on their own. The explanation describes what was
 *    measured whatever happened to the name.
 */

export type NamingOutcome = 'named' | 'dropped' | 'uncertain' | 'unknown' | 'unnamed';

function displayName(slug: string): string {
  return resolveFamily(slug)?.displayName ?? slug;
}

export function namingOutcome(profile: RhythmProfile): NamingOutcome {
  const captionable = profile.label !== null && profile.labelConfidence >= MIN_LABEL_CONFIDENCE;
  const state = profile.naming?.state;

  if (state === 'uncertain' || state === 'unknown') return state;
  if (state === 'named') return captionable ? 'named' : 'dropped';

  // A profile from an analyser older than rhythm@1.2.0 carries no naming detail.
  if (profile.label === null) return 'unnamed';
  return captionable ? 'named' : 'dropped';
}

function scoreWords(score: number, calibrated: boolean): string {
  return calibrated
    ? `${Math.round(score * 100)}% calibrated probability`
    : `score ${score.toFixed(2)}`;
}

export function RhythmNaming({ profile }: { profile: RhythmProfile }) {
  const outcome = namingOutcome(profile);
  const naming = profile.naming ?? null;
  const calibrated = naming?.confidenceKind === 'calibrated';
  const family = profile.label === null ? null : resolveFamily(profile.label);
  const candidates = naming?.candidates ?? [];

  return (
    <div className="naming-detail">
      {outcome === 'named' ? (
        <p>
          The analyser named this{' '}
          <strong>{family?.displayName ?? profile.label}</strong> ({scoreWords(
            profile.labelConfidence,
            calibrated,
          )}
          ).{' '}
          {family === null
            ? 'That is not one of the families the generator knows, so pick the closest one below.'
            : 'That name is what the caption will carry.'}
        </p>
      ) : outcome === 'dropped' ? (
        <p>
          The analyser’s best guess is{' '}
          <strong>{family?.displayName ?? profile.label}</strong> (
          {scoreWords(profile.labelConfidence, calibrated)}), under the{' '}
          {MIN_LABEL_CONFIDENCE.toFixed(2)} a caption needs before it will state a name. So it is
          measured, and unnamed.
        </p>
      ) : outcome === 'uncertain' ? (
        <p>
          <strong>Not named.</strong> {naming?.reason}
        </p>
      ) : outcome === 'unknown' ? (
        <p>
          <strong>No suggestion.</strong> {naming?.reason}
        </p>
      ) : (
        <p>
          The analyser did not name this groove. Its best guess scored{' '}
          {profile.labelConfidence.toFixed(2)}, below the floor it will stand behind, so it
          returned no name at all. The tempo, meter and fingerprint are still measurements. Only
          the name is missing.
        </p>
      )}

      {candidates.length > 0 && outcome !== 'named' ? (
        <div className="naming-candidates">
          <p className="naming-candidates-label data">
            {outcome === 'unknown' ? 'Weakest-possible suggestions' : 'Closest families'} —{' '}
            {calibrated ? 'calibrated probabilities' : 'uncalibrated scores, not probabilities'}
          </p>
          <ol>
            {candidates.map((candidate) => (
              <li key={candidate.slug}>
                <span>{displayName(candidate.slug)}</span>{' '}
                <span className="hint data">{candidate.score.toFixed(2)}</span>
              </li>
            ))}
          </ol>
        </div>
      ) : null}

      {naming !== null ? <p className="naming-explanation">{naming.explanation}</p> : null}

      {naming !== null ? <p className="hint">Naming: {naming.model}</p> : null}
    </div>
  );
}
