"""The single definition of the service's shared constants and wire models.

Every other module imports from here. Two definitions of a dimension will
drift, and a drifted dimension surfaces as a silent schema-validation failure
a long way from its cause.
"""

from __future__ import annotations

from typing import Annotated, Literal

from pydantic import BaseModel, ConfigDict, Field
from pydantic.alias_generators import to_camel

GROOVE_TICKS_PER_BEAT = 48
GROOVE_FINGERPRINT_LENGTH = 192  # one bar, normalised
CLAP_EMBEDDING_DIM = 512
CLAP_SAMPLE_RATE = 48_000
CLAP_WINDOW_SEC = 10
ANALYSIS_SAMPLE_RATE = 44_100


class Wire(BaseModel):
    """Base for anything crossing the TypeScript boundary.

    camelCase on the wire in BOTH languages, so no snake_case translation
    layer exists anywhere in the system.
    """

    model_config = ConfigDict(
        alias_generator=to_camel,
        populate_by_name=True,
        extra="forbid",
    )


Meter = Literal["2/4", "3/4", "4/4", "5/4", "6/8", "7/8", "9/8", "12/8", "16-beat"]
LabelSource = Literal["classifier", "zero_shot", "user"]
LabelState = Literal["named", "uncertain", "unknown"]
ConfidenceKind = Literal["calibrated", "uncalibrated"]
MeterBasis = Literal["pulse-count", "additive", "compound", "default"]

MAX_LABEL_CANDIDATES = 5


class LabelCandidate(Wire):
    """One ranked family the analyser considered, with its score."""

    slug: str
    score: float = Field(ge=0, le=1, allow_inf_nan=False)


class NamingDetail(Wire):
    """How the name was decided - or why there is none.

    Mirror of NamingDetail in packages/core/src/schemas.ts. `state` is the
    honest summary: `named` only when the analyser stands behind the label;
    `uncertain` carries ranked candidates it will not assert; `unknown` means
    it has nothing meaningful to suggest. `confidence_kind` says whether the
    scores are calibrated probabilities; the UI must not present an
    uncalibrated score as a probability.
    """

    state: LabelState
    candidates: list[LabelCandidate] = Field(max_length=MAX_LABEL_CANDIDATES)
    confidence_kind: ConfidenceKind
    model: str
    reason: str
    explanation: str
    meter_basis: MeterBasis


class RhythmProfile(Wire):
    """Mirror of packages/core/src/schemas.ts RhythmProfile.

    Field names are snake_case in Python and camelCase on the wire via the
    alias generator on Wire, so both sides speak one vocabulary.

    `label` is nullable while `label_confidence` is not: a null label with a
    non-zero confidence is the intended shape for a best guess that fell
    below threshold. That rejected guess and its score are exactly what feed
    the user-correction flywheel and the eval harness, so this is not
    normalised to zero.
    """

    # allow_inf_nan=False on every float below closes the one place Pydantic and
    # Zod genuinely disagree: Zod's z.number() is finite-only, but Pydantic's
    # float defaults to allow_inf_nan=True. Left unset, a NaN here validates in
    # Python, serialises as bare `NaN` (invalid JSON), and the TypeScript
    # mirror rejects it on the wire.
    analyzer_version: str = Field(pattern=r"^rhythm@\d+\.\d+\.\d+$")
    tempo_bpm: float = Field(gt=0, allow_inf_nan=False)
    tempo_confidence: float = Field(ge=0, le=1, allow_inf_nan=False)
    meter: Meter
    downbeat_offset_ms: float = Field(allow_inf_nan=False)
    swing_ratio: float = Field(ge=0, le=1, allow_inf_nan=False)
    syncopation_index: float = Field(ge=0, le=1, allow_inf_nan=False)
    groove_fingerprint: list[Annotated[float, Field(allow_inf_nan=False)]] = Field(
        min_length=GROOVE_FINGERPRINT_LENGTH, max_length=GROOVE_FINGERPRINT_LENGTH
    )
    embedding: list[Annotated[float, Field(allow_inf_nan=False)]] = Field(
        min_length=CLAP_EMBEDDING_DIM, max_length=CLAP_EMBEDDING_DIM
    )
    label: str | None
    label_confidence: float = Field(ge=0, le=1, allow_inf_nan=False)
    label_source: LabelSource
    # Optional so a profile written before rhythm@1.2.0 still validates. Every
    # profile this analyser produces now carries it.
    naming: NamingDetail | None = None
