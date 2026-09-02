"""What the process knows about itself: readiness, and who may run.

Both classes here are single-threaded by contract. Every method is called from
the asyncio event loop and never from the analysis worker, which is why none of
them needs a lock - the worker reports back through loop.call_soon_threadsafe.
Reaching into either of these from a worker thread would reintroduce exactly
the races this arrangement exists to avoid.
"""

from __future__ import annotations

import asyncio
import time
from collections.abc import Callable

from rhythm.service.wire import Readiness, ServiceStatus, Taxonomy

# Import (32s) plus first-call model loading plus one real analysis of a short
# clip, measured on the two-core machine this is demonstrated on. It is
# published in /readyz so the operator sees a progress bar instead of a
# spinner, and being wrong about it is a cosmetic error, not a functional one.
WARMUP_EXPECTED_SEC = 75.0

# What to promise a rejected caller before an analysis has ever finished. The
# first real measurement replaces it.
ANALYSIS_ESTIMATE_SEC = 20.0

# One analysis running, one allowed to queue behind it. A third would wait
# about forty seconds on two cores, by which time the user has given up and the
# demonstration has stalled; telling them to come back is the kinder answer.
MAX_IN_FLIGHT = 2


class ServiceState:
    """Readiness, and the few numbers an operator needs mid-demonstration."""

    def __init__(
        self,
        *,
        expected_warmup_sec: float = WARMUP_EXPECTED_SEC,
        clock: Callable[[], float] = time.monotonic,
    ) -> None:
        self._clock = clock
        self._expected_warmup_sec = expected_warmup_sec
        self._started_at = clock()
        self._warmup_took_sec: float | None = None
        self._status: ServiceStatus = "warming"
        self._detail: str | None = None
        self._last_analysis_sec: float | None = None
        self._taxonomy: Taxonomy | None = None

    @property
    def status(self) -> ServiceStatus:
        return self._status

    @property
    def taxonomy(self) -> Taxonomy | None:
        """The descriptions the analyser names rhythms from, once warm-up has
        read them. None until then, and after a failed warm-up."""
        return self._taxonomy

    def warmup_started(self) -> None:
        self._started_at = self._clock()

    def warmup_succeeded(self, taxonomy: Taxonomy, detail: str | None = None) -> None:
        """Ready, and optionally one line about how this process is configured.

        `detail` is not only for failures. A healthy service can still be
        configured two ways that answer differently - today, naming rhythms with
        a trained head or naming them zero-shot - and the operator has no other
        way to tell which one is live from outside the process.
        """
        self._warmup_took_sec = self._clock() - self._started_at
        self._taxonomy = taxonomy
        self._status = "ready"
        self._detail = detail

    def warmup_failed(self, detail: str) -> None:
        """Record the failure and stay alive.

        The process must NOT exit here. A dead process and a broken process look
        identical from outside, and only one of them can be asked what went
        wrong - so /readyz keeps answering, with the reason in `detail`.
        """
        self._warmup_took_sec = self._clock() - self._started_at
        self._status = "failed"
        self._detail = detail

    def record_analysis(self, seconds: float) -> None:
        """Remember how long a SUCCESSFUL analysis took.

        Failures and cache hits are excluded deliberately. This number answers
        "how long will the next upload take on this machine", and a 0.05s cache
        hit folded into it would tell the operator the box is thirty times
        faster than it is, minutes before they demonstrate that it is not.
        """
        self._last_analysis_sec = seconds

    def readiness(self, *, busy: bool) -> Readiness:
        elapsed = (
            self._warmup_took_sec
            if self._warmup_took_sec is not None
            else self._clock() - self._started_at
        )
        last = self._last_analysis_sec
        return Readiness(
            status=self._status,
            warmup_elapsed_sec=round(elapsed, 1),
            warmup_expected_sec=self._expected_warmup_sec,
            busy=busy,
            last_analysis_sec=None if last is None else round(last, 1),
            detail=self._detail,
        )

    def retry_after_sec(self, *, queue_depth: int) -> int:
        """A defensible number of seconds to tell a turned-away caller.

        Based on what an analysis actually took here rather than on a constant,
        and multiplied by how many are already ahead of them.
        """
        each = self._last_analysis_sec or ANALYSIS_ESTIMATE_SEC
        return max(1, int(each * max(queue_depth, 1) + 0.999))


class AdmissionGate:
    """One analysis at a time, one more allowed to wait, the rest turned away.

    The counting is done in plain ints with no await between the test and the
    increment, which is what makes admit() atomic: it only ever runs on the
    event loop, and the loop cannot switch tasks inside a synchronous method.

    The semaphore is what actually serialises the work. It is a separate thing
    from the count because a caller can be admitted and then vanish - a client
    disconnecting while queued - and that has to give back the reservation
    without touching the running slot.
    """

    def __init__(self, *, capacity: int = MAX_IN_FLIGHT) -> None:
        self._capacity = capacity
        self._slot = asyncio.Semaphore(1)
        self._waiting = 0
        self._running = 0

    @property
    def busy(self) -> bool:
        return self._running > 0

    @property
    def queue_depth(self) -> int:
        return self._waiting + self._running

    def admit(self) -> bool:
        """Reserve a place, or report that there is none."""
        if self._waiting + self._running >= self._capacity:
            return False
        self._waiting += 1
        return True

    async def start(self) -> None:
        """Wait for the running slot. Only call this after admit() said yes.

        The reservation is given back on every exit, including cancellation, so
        a caller that never reaches finish() still frees the place it took.
        """
        try:
            await self._slot.acquire()
        finally:
            self._waiting -= 1
        self._running += 1

    def finish(self) -> None:
        """Give the slot back. Exactly once per successful start()."""
        self._running -= 1
        self._slot.release()
