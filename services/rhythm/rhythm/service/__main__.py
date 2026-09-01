"""Start the analyser: `python -m rhythm.service`.

The two lines before the other imports are the entire reason this file exists
as something other than a uvicorn command line. OpenBLAS, OMP, MKL and NumExpr
each read their *_NUM_THREADS variable exactly ONCE, when their shared library
first loads at `import numpy` or `import torch`. Setting them afterwards
updates os.environ and nothing else. This box reports four logical cores over
two physical ones, so unset pools start four compute threads that contend for
two sets of execution units and make the analysis slower.

Nothing in rhythm.service imports numpy or torch at module scope - every heavy
import is inside a function - so this really is ahead of the first one.
"""

from __future__ import annotations

from rhythm.runtime import configure_threads

configure_threads()

import logging  # noqa: E402 - must not run before configure_threads
import os  # noqa: E402

import uvicorn  # noqa: E402

from rhythm.service.app import create_app  # noqa: E402

DEFAULT_HOST = "127.0.0.1"
DEFAULT_PORT = 8001


def main() -> None:
    host = os.environ.get("RHYTHM_HOST", DEFAULT_HOST)
    port = int(os.environ.get("RHYTHM_PORT", DEFAULT_PORT))

    # uvicorn configures only its own loggers, so without this the service's own
    # records - "warm-up finished", and every rejected upload with the reason -
    # reach no handler and vanish. That is the running commentary an operator
    # watches during a demonstration, and it was silently missing.
    #
    # Root, not the rhythm logger: uvicorn's loggers do not propagate, so this
    # picks up our records without duplicating uvicorn's. Its dictConfig leaves
    # the root logger alone, so this survives uvicorn.run().
    logging.basicConfig(
        level=logging.INFO, format="%(asctime)s %(levelname)-8s %(name)s %(message)s"
    )

    # An app INSTANCE, not an import string, and workers is left at its default
    # of one. Both matter: an import string would let uvicorn re-import the
    # module in a child process, and more than one worker would mean a second
    # 776MB CLAP and a second seventy-five-second warm-up on a two-core box.
    uvicorn.run(create_app(), host=host, port=port, log_level="info")


if __name__ == "__main__":
    main()
