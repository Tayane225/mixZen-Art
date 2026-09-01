"""CPU thread limits for a machine with more logical cores than real ones.

WHY: OpenBLAS, OMP, MKL and NumExpr all size their thread pools from the
LOGICAL core count. This box reports 4 (hyper-threading over 2 physical
cores), so the numpy/scipy/librosa stages start four compute threads that
contend for two sets of execution units. The extra two threads do not add
throughput; they add cache pressure and synchronisation, and the analysis gets
slower. Two threads matches the hardware.

ORDERING — this is the trap: the *_NUM_THREADS variables are read exactly
ONCE by each native runtime, when its shared library is first loaded, which
happens at `import numpy` and `import torch`. Setting them afterwards updates
os.environ and nothing else: the pools are already sized and every later read
is inert. configure_threads() must therefore run BEFORE the first numpy or
torch import in the process — from the entrypoint, above its own imports, not
from a function called once the pipeline is already assembled.

That requirement is also why this module imports nothing but the standard
library, and why configure_torch() imports torch inside the function body:
importing rhythm.runtime must not itself be the import that locks the pools in
at the wrong size.

configure_torch() covers what the environment cannot: torch reads
OMP_NUM_THREADS at import, but its intra-op and inter-op pools can still be
resized afterwards, so calling it late is worth something.
"""

from __future__ import annotations

import contextlib
import os

THREAD_COUNT_ENV = "RHYTHM_NUM_THREADS"
DEFAULT_THREAD_COUNT = 2

OMP_ENV = "OMP_NUM_THREADS"
THREAD_ENV_VARS = (OMP_ENV, "MKL_NUM_THREADS", "OPENBLAS_NUM_THREADS", "NUMEXPR_NUM_THREADS")


def _positive_int(raw: str | None) -> int | None:
    """`raw` as a thread count, or None when it is not one.

    A malformed value falls back to the default rather than raising: this is
    read on the path to a live demo, and a typo in a shell variable must not be
    able to take the service down.
    """
    if raw is None:
        return None
    try:
        value = int(raw)
    except ValueError:
        return None
    return value if value >= 1 else None


def requested_thread_count() -> int:
    """What RHYTHM_NUM_THREADS asks for, or the default."""
    requested = _positive_int(os.environ.get(THREAD_COUNT_ENV))
    return DEFAULT_THREAD_COUNT if requested is None else requested


def effective_thread_count() -> int:
    """The count the native pools will actually use.

    An operator who exported OMP_NUM_THREADS themselves has already overridden
    us, so torch is sized from that rather than from RHYTHM_NUM_THREADS —
    otherwise the two halves of the same run would disagree about how many
    cores they have.
    """
    explicit = _positive_int(os.environ.get(OMP_ENV))
    return requested_thread_count() if explicit is None else explicit


def configure_threads() -> int:
    """Cap the native thread pools, and report the count now in force.

    MUST be called before numpy or torch is imported — see the module
    docstring; afterwards it is a no-op in everything but appearance.

    setdefault, never assignment: an operator benchmarking with
    OPENBLAS_NUM_THREADS=1 has made a deliberate choice, and silently
    overwriting it would make their measurement a lie. That is also what makes
    this idempotent — the second call finds the values the first one set.
    """
    count = str(requested_thread_count())
    for name in THREAD_ENV_VARS:
        os.environ.setdefault(name, count)
    return effective_thread_count()


def configure_torch(threads: int | None = None) -> int:
    """Size torch's own pools, and report the count applied.

    Separate from configure_threads() because torch's pools are settable after
    import, so this one still works from inside an already-running process.

    Imported here rather than at module scope to keep `import rhythm.runtime`
    cheap: torch costs tens of seconds, and this module has to be importable
    from an entrypoint's very first line.
    """
    count = effective_thread_count() if threads is None else threads

    import torch

    torch.set_num_threads(count)

    # set_num_interop_threads raises once any inter-op work has begun — and a
    # second call in the same process counts as that, so this suppression is
    # what makes configure_torch idempotent instead of fatal on a retry. The
    # pool is already sized by then; there is nothing to recover from.
    with contextlib.suppress(RuntimeError):
        torch.set_num_interop_threads(1)

    return count
