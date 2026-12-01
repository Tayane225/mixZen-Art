"""Naming a measured rhythm - the one implementation both pipelines call.

rhythm.analyze.analyze() (eval harness, Modal) and the service's streaming
pipeline used to each carry their own copy of "head first, zero-shot behind
it". Two copies of the step that decides what the user is told is how they come
to disagree, so the step lives here and both call it.

The result has three states, and the distinction is the point of this module:

- named      a family the analyser stands behind;
- uncertain  ranked candidates it will not assert - too close together, below
             the floor, or from a model trained on labels nobody verified;
- unknown    nothing it can say: the recording is unlike anything the model was
             trained on, or the zero-shot scores are indistinguishable from
             chance.

`label` on the profile is non-null only for `named`. Every state carries the
measured explanation, because tempo, meter and groove are real measurements
even when the name is missing.
"""

from __future__ import annotations

from collections.abc import Sequence
from dataclasses import dataclass

import numpy as np
import numpy.typing as npt

from rhythm.head import AnyHead, Candidate, HeadDecision, LabelState, LegacyHead, RhythmHead
from rhythm.meter import MeterReading
from rhythm.models import LabelSource
from rhythm.rhythm_features import FEATURE_VERSION, RhythmStructure

TOP_CANDIDATES = 3

#: Zero-shot scores within this multiple of chance carry no preference at all.
ZERO_SHOT_NO_PREFERENCE_MULTIPLE = 1.5

ZERO_SHOT_MODEL = "zero-shot laion/larger_clap_music"


@dataclass(frozen=True)
class GrooveReading:
    """The measurements every path has, whatever else was computed."""

    tempo_bpm: float
    tempo_confidence: float
    meter: MeterReading
    swing_ratio: float
    syncopation_index: float
    fingerprint: npt.NDArray[np.float64]


@dataclass(frozen=True)
class NamingResult:
    label: str | None
    confidence: float
    source: LabelSource
    state: LabelState
    candidates: tuple[Candidate, ...]
    confidence_kind: str
    model: str
    reason: str
    explanation: str


def feature_vector(
    blocks: Sequence[str],
    *,
    structure: RhythmStructure | None,
    embedding: npt.NDArray[np.float64],
    groove: GrooveReading,
) -> npt.NDArray[np.float64] | None:
    """Assemble the vector a v2 head was fitted on, or None if a block is missing.

    Block names: "rhythm" (rhythm_features, versioned), "clap" (512-d
    embedding) and "groove" (the v1 192-bin fingerprint plus swing and
    syncopation). Order follows `blocks`, which is what the head recorded.
    """
    parts: list[npt.NDArray[np.float64]] = []
    for block in blocks:
        if block == "rhythm":
            if structure is None:
                return None
            parts.append(structure.vector)
        elif block == "clap":
            parts.append(np.asarray(embedding, dtype=np.float64))
        elif block == "groove":
            parts.append(
                np.concatenate(
                    [
                        np.asarray(groove.fingerprint, dtype=np.float64),
                        np.array([groove.swing_ratio, groove.syncopation_index]),
                    ]
                )
            )
        else:
            raise ValueError(f"unknown feature block {block!r}")
    return np.concatenate(parts)


def zero_shot_decision(
    probabilities: npt.NDArray[np.float64], slugs: Sequence[str], threshold: float
) -> HeadDecision:
    order = np.argsort(probabilities)[::-1]
    candidates = tuple(
        Candidate(str(slugs[int(i)]), float(probabilities[int(i)])) for i in order[:TOP_CANDIDATES]
    )
    top = candidates[0]
    chance = 1.0 / len(slugs)
    if top.score >= threshold:
        return HeadDecision(
            "named",
            top.slug,
            top.score,
            candidates,
            f"Zero-shot match {top.score:.2f} clears the {threshold:.2f} floor (3x chance).",
        )
    if top.score < chance * ZERO_SHOT_NO_PREFERENCE_MULTIPLE:
        return HeadDecision(
            "unknown",
            None,
            top.score,
            candidates,
            f"The text-audio match is flat: the best family scores {top.score:.2f}, "
            f"barely above chance ({chance:.2f}), so there is nothing to suggest.",
        )
    return HeadDecision(
        "uncertain",
        None,
        top.score,
        candidates,
        f"Zero-shot best guess {top.score:.2f} is below the {threshold:.2f} floor (3x chance); "
        "these are suggestions, not a naming.",
    )


def _feel(swing: float) -> str:
    if swing < 0.55:
        return f"straight feel (swing {swing:.2f})"
    if swing < 0.62:
        return f"lightly swung feel (swing {swing:.2f})"
    return f"swung, triplet-like feel (swing {swing:.2f})"


def _syncopation(index: float) -> str:
    level = "low" if index < 0.25 else "moderate" if index < 0.45 else "high"
    return f"syncopation {index:.2f} ({level})"


def _beats(numbers: Sequence[int]) -> str:
    words = [str(n) for n in numbers]
    if len(words) == 1:
        return f"beat {words[0]}"
    return "beats " + ", ".join(words[:-1]) + " and " + words[-1]


def explain(groove: GrooveReading, structure: RhythmStructure | None) -> str:
    """One paragraph a listener can check against what they hear."""
    meter = groove.meter
    tempo = f"{round(groove.tempo_bpm)} bpm"
    if groove.tempo_confidence < 0.5:
        tempo += " (the beat tracker was unsure of this)"
    if meter.basis == "additive" and structure is not None:
        meter_text = (
            f"{meter.meter}: each bar has one beat about {structure.asymmetry_ratio:.1f}x as long "
            "as the others, the signature of an additive meter"
        )
    elif meter.basis == "compound":
        meter_text = f"{meter.meter}: the beat divides in three"
    elif meter.basis == "default":
        meter_text = "meter not measured (no bar lines found), 4/4 assumed"
    else:
        meter_text = f"{meter.meter}, counted from the bar lines"

    sentences = [f"Measured {tempo} in {meter_text}."]
    texture = [_feel(groove.swing_ratio)]
    if structure is not None:
        shares = structure.descriptors
        if structure.ternary_index >= 0.5:
            texture.append("triplet subdivision")
        elif shares.get("sixteenth_share", 0.0) > shares.get("duple_share", 0.0):
            texture.append("busy sixteenth-note subdivision")
        else:
            texture.append("eighth-note subdivision")
    sentences.append(texture[0][0].upper() + ", ".join(texture)[1:] + ".")

    if structure is not None:
        details: list[str] = []
        accents = structure.low_accents
        if accents and len(accents) == structure.pulses_per_bar and structure.pulses_per_bar > 1:
            details.append("kick and bass land on every beat")
        elif accents:
            details.append(f"low-end accents fall on {_beats(accents)}")
        if structure.high_offbeat:
            details.append("high percussion leans on the off-beats")
        if details:
            sentences.append(details[0][0].upper() + "; ".join(details)[1:] + ".")
    syncopation = _syncopation(groove.syncopation_index)
    sentences.append(syncopation[0].upper() + syncopation[1:] + ".")
    return " ".join(sentences)


def name_rhythm(
    *,
    embedding: npt.NDArray[np.float64],
    groove: GrooveReading,
    structure: RhythmStructure | None,
    taxonomy: Sequence[dict[str, str]],
    head: AnyHead | None,
) -> NamingResult:
    """Decide what to call this rhythm, and say how sure that is."""
    explanation = explain(groove, structure)

    if isinstance(head, RhythmHead):
        vector = feature_vector(
            head.feature_blocks, structure=structure, embedding=embedding, groove=groove
        )
        if vector is not None and (
            "rhythm" not in head.feature_blocks or head.feature_version.startswith(FEATURE_VERSION)
        ):
            decision = head.decide(vector)
            return _result(
                decision, "classifier", head.confidence_kind, head.description, explanation
            )

    if isinstance(head, LegacyHead):
        from rhythm.classify import build_features

        legacy = build_features(
            embedding=embedding,
            tempo_bpm=groove.tempo_bpm,
            # The legacy head was fitted on pulse-count meters; refined meters
            # it never saw are mapped back to the count it would have read.
            meter=groove.meter.meter if groove.meter.basis == "pulse-count" else "4/4",
            swing_ratio=groove.swing_ratio,
            syncopation_index=groove.syncopation_index,
            fingerprint=groove.fingerprint,
        )
        decision = head.decide(legacy)
        return _result(decision, "classifier", "uncalibrated", head.description, explanation)

    from rhythm.zeroshot import zero_shot_scores, zero_shot_threshold

    if not taxonomy:
        return NamingResult(
            None,
            0.0,
            "zero_shot",
            "unknown",
            (),
            "uncalibrated",
            ZERO_SHOT_MODEL,
            "No rhythm families are loaded, so nothing can be named.",
            explanation,
        )
    probabilities = zero_shot_scores(embedding, taxonomy)
    decision = zero_shot_decision(
        probabilities, [entry["slug"] for entry in taxonomy], zero_shot_threshold(len(taxonomy))
    )
    return _result(decision, "zero_shot", "uncalibrated", ZERO_SHOT_MODEL, explanation)


def _result(
    decision: HeadDecision,
    source: LabelSource,
    confidence_kind: str,
    model: str,
    explanation: str,
) -> NamingResult:
    return NamingResult(
        label=decision.label if decision.state == "named" else None,
        confidence=float(np.clip(decision.score, 0.0, 1.0)),
        source=source,
        state=decision.state,
        candidates=decision.candidates,
        confidence_kind=confidence_kind,
        model=model,
        reason=decision.reason,
        explanation=explanation,
    )
