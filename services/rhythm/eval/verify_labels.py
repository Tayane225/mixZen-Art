"""Verify corpus labels BY EAR: the only step that turns metadata into ground truth.

    python -m eval.verify_labels            # opens http://127.0.0.1:8765
    python -m eval.verify_labels --port 9000

A small page lists every recording with an audio player, its current family,
the metadata audit's notes and its source link - suspect rows first, because
they are the ones most likely to be wrong. For each one the listener records:

- confirm      the recording is that family          -> labelStatus verified
- relabel      it is a different family (pick it)    -> verified, slug changed
- mixed        it combines two families (pick both)  -> verified + secondarySlug
- reject       not usable: no single family, not music, a DJ mix, unclear
                                                     -> labelStatus rejected

and optionally the tempo and meter they tapped along to (trueBpm, trueMeter),
which is what lets the tempo and meter gates in eval/README.md score at all.

Each verdict is written to eval/manifest.csv immediately and atomically, with
the listener's name and the date. Nothing here guesses: a row only becomes
`verified` because a person said so. The server binds to 127.0.0.1 only and
serves audio from the corpus directory and nowhere else.
"""

from __future__ import annotations

import argparse
import html
import json
import sys
import threading
import webbrowser
from dataclasses import replace
from datetime import date
from http import HTTPStatus
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path
from typing import Any
from urllib.parse import unquote, urlsplit

from eval.corpus import CorpusRow, read_manifest, write_manifest

HERE = Path(__file__).resolve().parent
TAXONOMY_PATH = HERE.parents[2] / "packages" / "core" / "schema" / "taxonomy.json"
METERS = ("2/4", "3/4", "4/4", "5/4", "6/8", "7/8", "9/8", "12/8", "16-beat")
AUDIO_TYPES = {
    ".mp3": "audio/mpeg",
    ".ogg": "audio/ogg",
    ".wav": "audio/wav",
    ".flac": "audio/flac",
}
_lock = threading.Lock()


def apply_verdict(
    row: CorpusRow, verdict: dict[str, Any], families: set[str], today: str
) -> CorpusRow:
    """The manifest row after a listener's verdict. Raises ValueError on bad input."""
    kind = verdict.get("verdict")
    who = str(verdict.get("verifier", "")).strip()
    if not who:
        raise ValueError("enter your name: every verdict records who listened")
    notes = str(verdict.get("notes", "")).strip()
    true_bpm = str(verdict.get("trueBpm", "")).strip()
    true_meter = str(verdict.get("trueMeter", "")).strip()
    if true_bpm:
        bpm = float(true_bpm)
        if not 30.0 <= bpm <= 320.0:
            raise ValueError("a tapped tempo must be between 30 and 320 bpm")
        true_bpm = f"{bpm:g}"
    if true_meter and true_meter not in METERS:
        raise ValueError(f"meter must be one of {', '.join(METERS)}")

    updates: dict[str, str] = {
        "verifiedBy": who,
        "verifiedOn": today,
        "trueBpm": true_bpm or row.trueBpm,
        "trueMeter": true_meter or row.trueMeter,
    }
    if kind == "confirm":
        updates.update(labelStatus="verified", labelNotes=notes or "confirmed by ear")
    elif kind in {"relabel", "mixed"}:
        slug = str(verdict.get("slug", "")).strip()
        if slug not in families:
            raise ValueError("choose the family it actually is")
        updates.update(labelStatus="verified", slug=slug)
        if kind == "relabel":
            updates["labelNotes"] = f"relabelled by ear from {row.slug}" + (
                f"; {notes}" if notes else ""
            )
        else:
            secondary = str(verdict.get("secondarySlug", "")).strip()
            if secondary not in families or secondary == slug:
                raise ValueError("choose a second, different family for a mixed recording")
            updates["secondarySlug"] = secondary
            updates["labelNotes"] = "mixes two families, verified by ear" + (
                f"; {notes}" if notes else ""
            )
    elif kind == "reject":
        updates.update(labelStatus="rejected", labelNotes=notes or "rejected by ear")
    else:
        raise ValueError("choose confirm, relabel, mixed or reject")
    return replace(row, **updates)


def _families() -> list[dict[str, str]]:
    loaded = json.loads(TAXONOMY_PATH.read_text(encoding="utf-8"))
    return [{"slug": e["slug"], "name": e["displayName"]} for e in loaded]


def _page(rows: list[CorpusRow], families: list[dict[str, str]]) -> str:
    order = {"suspect": 0, "unverified": 1, "verified": 2, "rejected": 3}
    options = "".join(
        f'<option value="{f["slug"]}">{html.escape(f["name"])}</option>' for f in families
    )
    meters = "".join(f'<option value="{m}">{m}</option>' for m in METERS)
    cards = []
    for row in sorted(rows, key=lambda r: (order.get(r.labelStatus, 9), r.path)):
        safe = html.escape(row.path)
        cards.append(
            f"""
<section class="card" data-status="{row.labelStatus}" data-path="{safe}">
  <h2>{safe} <span class="status">{row.labelStatus}</span></h2>
  <p>Labelled <strong>{html.escape(row.slug)}</strong> · {html.escape(row.title)} ·
     <a href="{html.escape(row.sourceUrl)}" target="_blank" rel="noopener">source</a> · {html.escape(row.licence)}</p>
  <p class="notes">{html.escape(row.labelNotes)}</p>
  <audio controls preload="none" src="/audio/{safe}"></audio>
  <div class="row">
    <label><input type="radio" name="v-{safe}" value="confirm"> it is {html.escape(row.slug)}</label>
    <label><input type="radio" name="v-{safe}" value="relabel"> it is another family</label>
    <label><input type="radio" name="v-{safe}" value="mixed"> it mixes two</label>
    <label><input type="radio" name="v-{safe}" value="reject"> reject</label>
  </div>
  <div class="row">
    <select class="slug"><option value="">family…</option>{options}</select>
    <select class="secondary"><option value="">second family…</option>{options}</select>
    <input class="bpm" placeholder="tapped bpm" inputmode="decimal" size="9">
    <select class="meter"><option value="">meter…</option>{meters}</select>
    <input class="note" placeholder="notes" size="30">
    <button>Save</button> <span class="result" role="status"></span>
  </div>
</section>"""
        )
    return f"""<!doctype html><html lang="en"><meta charset="utf-8"><title>Verify corpus labels</title>
<style>body{{font:15px system-ui;margin:2rem;max-width:62rem}}.card{{border:1px solid #ccc;padding:.8rem 1rem;margin:.8rem 0;border-radius:6px}}
.card[data-status=suspect]{{border-color:#c60}}.status{{font-size:.75rem;text-transform:uppercase;color:#666}}.notes{{color:#555;font-size:.85rem}}
.row{{display:flex;gap:.6rem;flex-wrap:wrap;align-items:center;margin:.4rem 0}}audio{{width:100%}}</style>
<h1>Verify corpus labels by ear</h1>
<p>Listen to each recording, then record what you hear. Only verdicts you save here make a label ground truth.
Your name: <input id="verifier" placeholder="your name" required></p>
{"".join(cards)}
<script>
document.querySelectorAll('.card').forEach(card => {{
  card.querySelector('button').addEventListener('click', async () => {{
    const path = card.dataset.path;
    const picked = card.querySelector('input[type=radio]:checked');
    const out = card.querySelector('.result');
    const body = {{ path, verdict: picked ? picked.value : '', verifier: document.getElementById('verifier').value,
      slug: card.querySelector('.slug').value, secondarySlug: card.querySelector('.secondary').value,
      trueBpm: card.querySelector('.bpm').value, trueMeter: card.querySelector('.meter').value,
      notes: card.querySelector('.note').value }};
    const response = await fetch('/verdict', {{ method: 'POST', headers: {{'content-type': 'application/json'}}, body: JSON.stringify(body) }});
    const answer = await response.json();
    out.textContent = response.ok ? 'saved: ' + answer.labelStatus : answer.error;
    if (response.ok) card.dataset.status = answer.labelStatus;
  }});
}});
</script></html>"""


def make_handler(manifest: Path, corpus: Path) -> type[BaseHTTPRequestHandler]:
    families = _families()
    slugs = {f["slug"] for f in families}
    root = corpus.resolve()

    class Handler(BaseHTTPRequestHandler):
        def log_message(self, format: str, *args: Any) -> None:  # noqa: A002
            return

        def _json(self, status: HTTPStatus, payload: dict[str, Any]) -> None:
            data = json.dumps(payload).encode("utf-8")
            self.send_response(status)
            self.send_header("content-type", "application/json")
            self.send_header("content-length", str(len(data)))
            self.end_headers()
            self.wfile.write(data)

        def do_GET(self) -> None:  # noqa: N802 - http.server's naming
            path = unquote(urlsplit(self.path).path)
            if path == "/":
                body = _page(read_manifest(manifest), families).encode("utf-8")
                self.send_response(HTTPStatus.OK)
                self.send_header("content-type", "text/html; charset=utf-8")
                self.send_header("content-length", str(len(body)))
                self.end_headers()
                self.wfile.write(body)
                return
            if path.startswith("/audio/"):
                target = (root / path.removeprefix("/audio/")).resolve()
                if not target.is_relative_to(root) or not target.is_file():
                    self.send_error(HTTPStatus.NOT_FOUND)
                    return
                self._send_file(target)
                return
            self.send_error(HTTPStatus.NOT_FOUND)

        def _send_file(self, target: Path) -> None:
            size = target.stat().st_size
            start, end = 0, size - 1
            header = self.headers.get("range")
            if header and header.startswith("bytes="):
                first, _, last = header.removeprefix("bytes=").partition("-")
                start = int(first) if first else max(0, size - int(last))
                end = int(last) if first and last else size - 1
                end = min(end, size - 1)
                self.send_response(HTTPStatus.PARTIAL_CONTENT)
                self.send_header("content-range", f"bytes {start}-{end}/{size}")
            else:
                self.send_response(HTTPStatus.OK)
            self.send_header("accept-ranges", "bytes")
            self.send_header(
                "content-type", AUDIO_TYPES.get(target.suffix.lower(), "application/octet-stream")
            )
            self.send_header("content-length", str(end - start + 1))
            self.end_headers()
            with target.open("rb") as handle:
                handle.seek(start)
                remaining = end - start + 1
                while remaining > 0:
                    chunk = handle.read(min(1 << 16, remaining))
                    if not chunk:
                        break
                    self.wfile.write(chunk)
                    remaining -= len(chunk)

        def do_POST(self) -> None:  # noqa: N802
            if urlsplit(self.path).path != "/verdict":
                self.send_error(HTTPStatus.NOT_FOUND)
                return
            length = int(self.headers.get("content-length") or 0)
            if length > 16_384:
                self._json(HTTPStatus.REQUEST_ENTITY_TOO_LARGE, {"error": "verdict too large"})
                return
            try:
                verdict = json.loads(self.rfile.read(length))
                with _lock:
                    rows = read_manifest(manifest)
                    index = next(i for i, r in enumerate(rows) if r.path == verdict.get("path"))
                    rows[index] = apply_verdict(
                        rows[index], verdict, slugs, date.today().isoformat()
                    )
                    write_manifest(rows, manifest)
            except StopIteration:
                self._json(HTTPStatus.NOT_FOUND, {"error": "no such recording in the manifest"})
                return
            except (ValueError, json.JSONDecodeError) as exc:
                self._json(HTTPStatus.BAD_REQUEST, {"error": str(exc)})
                return
            self._json(
                HTTPStatus.OK, {"labelStatus": rows[index].labelStatus, "slug": rows[index].slug}
            )

    return Handler


def main(argv: list[str] | None = None) -> int:
    parser = argparse.ArgumentParser(
        description=__doc__, formatter_class=argparse.RawTextHelpFormatter
    )
    parser.add_argument("--manifest", type=Path, default=HERE / "manifest.csv")
    parser.add_argument("--corpus", type=Path, default=HERE / "corpus")
    parser.add_argument("--port", type=int, default=8765)
    parser.add_argument("--no-browser", action="store_true")
    args = parser.parse_args(argv)

    server = ThreadingHTTPServer(("127.0.0.1", args.port), make_handler(args.manifest, args.corpus))
    url = f"http://127.0.0.1:{args.port}/"
    print(f"Verifying {args.manifest} at {url} — Ctrl+C to stop.")
    if not args.no_browser:
        webbrowser.open(url)
    try:
        server.serve_forever()
    except KeyboardInterrupt:
        pass
    finally:
        server.server_close()
    return 0


if __name__ == "__main__":
    sys.exit(main())
