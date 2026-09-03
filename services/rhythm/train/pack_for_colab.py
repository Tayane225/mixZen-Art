"""Zip exactly what train_on_colab.ipynb needs, and nothing else.

There is no GitHub remote for this project, so the notebook cannot `git clone`
it. Instead: run this once locally and hand the resulting `mixzen-train.zip` to
the notebook's setup cell, which has the rhythm package, the training scripts,
and the taxonomy. How you hand it over depends on where the notebook runs — on
Kaggle you attach the zip as a Dataset input, on Colab you pick it, on local
Jupyter you drop it beside the notebook; the setup cell detects which and reads
it accordingly.

    python -m train.pack_for_colab            # writes ./mixzen-train.zip

What goes in is only what the notebook imports and reads: the `rhythm` package
(feature extraction, CLAP, beat tracking), the `train` package (the dataset
builder and trainer the notebook calls so its features match the service
exactly), and the canonical taxonomy JSON. What stays out is everything that
would bloat the upload or drift a copy out of sync: caches, the corpus, tests,
any already-trained head.
"""

from __future__ import annotations

import zipfile
from pathlib import Path

# This file lives in services/rhythm/train, so the service root is one up.
SERVICE_ROOT = Path(__file__).resolve().parents[1]
REPO_ROOT = SERVICE_ROOT.parents[1]
TAXONOMY = REPO_ROOT / "packages" / "core" / "schema" / "taxonomy.json"
OUT = REPO_ROOT / "mixzen-train.zip"

# Directories under services/rhythm to ship whole, minus the excludes below.
INCLUDE_DIRS = ("rhythm", "train")

EXCLUDE_PARTS = {"__pycache__", "corpus"}
EXCLUDE_SUFFIXES = {".joblib", ".npz", ".pyc"}


def _wanted(path: Path) -> bool:
    if not path.is_file():
        return False
    if any(part in EXCLUDE_PARTS for part in path.parts):
        return False
    return path.suffix not in EXCLUDE_SUFFIXES


def pack(out: Path = OUT) -> int:
    if not TAXONOMY.exists():
        raise SystemExit(
            f"taxonomy not found at {TAXONOMY}. Generate it first with "
            "`pnpm --filter @repo/core schema:emit`."
        )

    written = 0
    with zipfile.ZipFile(out, "w", zipfile.ZIP_DEFLATED) as zf:
        for name in INCLUDE_DIRS:
            for path in sorted((SERVICE_ROOT / name).rglob("*")):
                if _wanted(path):
                    # Paths inside the zip are rooted at the service dir, so an
                    # unzip on Colab yields rhythm/ and train/ side by side,
                    # which is exactly what sys.path expects.
                    zf.write(path, path.relative_to(SERVICE_ROOT))
                    written += 1
        # The taxonomy rides at the zip root, where the notebook reads it.
        zf.write(TAXONOMY, "taxonomy.json")
        written += 1

    return written


if __name__ == "__main__":
    count = pack()
    print(f"wrote {OUT} ({count} files)")
    print("Upload this into the notebook's setup cell.")
