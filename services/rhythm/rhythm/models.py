"""The single definition of the service's shared constants and wire models.

Every other module imports from here. Two definitions of a dimension will
drift, and a drifted dimension surfaces as a silent schema-validation failure
a long way from its cause.
"""

from __future__ import annotations

from pydantic import BaseModel, ConfigDict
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
