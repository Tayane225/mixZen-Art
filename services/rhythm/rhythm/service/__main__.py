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


def port_check(host: str, port: int) -> str | None:
    """One clear sentence when the port is taken, or None to proceed.

    Without this, a second `pnpm analyser` reached uvicorn, which binds AFTER
    the startup hook has already launched the warm-up thread. The bind failed,
    shutdown raced the warm-up, and librosa's lazy imports blew up with
    "can't register atexit after shutdown" - sixty lines of traceback burying
    the only fact that mattered. An operator at a venue read all of that and
    concluded the analyser was broken, when an analyser was already running.

    A healthz probe tells the two cases apart: an analyser already on the port
    is the operator's goal already met, not an error.
    """
    import socket
    import urllib.error
    import urllib.request

    probe = socket.socket(socket.AF_INET, socket.SOCK_STREAM)
    try:
        probe.bind((host, port))
        return None  # free; the tiny race left is uvicorn's to lose
    except OSError:
        pass
    finally:
        probe.close()

    try:
        with urllib.request.urlopen(f"http://{host}:{port}/healthz", timeout=3) as answer:
            healthy = answer.status == 200
    except (urllib.error.URLError, OSError, TimeoutError):
        healthy = False

    if healthy:
        return (
            f"An analyser is already running on {host}:{port} - nothing to start. "
            f"Use it, or stop it first if you meant to restart."
        )
    return (
        f"Port {port} on {host} is taken by something that is not answering like the "
        f"analyser. Stop whatever holds it, or set RHYTHM_PORT to another port."
    )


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

    # Checked BEFORE uvicorn so a taken port is one sentence, not a bind error
    # racing the warm-up thread into a sixty-line shutdown traceback.
    refusal = port_check(host, port)
    if refusal is not None:
        already_running = "already running" in refusal
        logging.getLogger("rhythm.service").info(refusal)
        # An analyser already up is the outcome the command exists to reach.
        raise SystemExit(0 if already_running else 1)

    # An app INSTANCE, not an import string, and workers is left at its default
    # of one. Both matter: an import string would let uvicorn re-import the
    # module in a child process, and more than one worker would mean a second
    # 776MB CLAP and a second seventy-five-second warm-up on a two-core box.
    uvicorn.run(create_app(), host=host, port=port, log_level="info")


if __name__ == "__main__":
    main()
