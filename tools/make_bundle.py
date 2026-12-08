#!/usr/bin/env python3
"""Lay out the offline copy for signing.

Builds the page, then puts the offline copy into a folder. Signing it is
left to whoever holds the key, and the signature sits beside the file:

  gpg --armor --detach-sign krux-web-flasher-vX.html

A user then drops that .asc file on Sparrow's Tools, Verify Download, which
finds the HTML file next to it, and opens the HTML file.

Usage:
  tools/make_bundle.py --out DIR            # a release
  tools/make_bundle.py --out DIR --test     # named TEST, for trying it out
"""

from __future__ import annotations

import argparse
import hashlib
import pathlib
import shutil
import subprocess
import sys

ROOT = pathlib.Path(__file__).resolve().parents[1]


def main() -> int:
    parser = argparse.ArgumentParser(description=__doc__.split("\n")[0])
    parser.add_argument("--out", type=pathlib.Path, required=True)
    parser.add_argument("--test", action="store_true", help="put TEST in the file name")
    args = parser.parse_args()

    subprocess.run([sys.executable, str(ROOT / "tools" / "build.py")], check=True, stdout=subprocess.DEVNULL)
    built = sorted((ROOT / "dist").glob("krux-web-flasher-v*.html"))
    if len(built) != 1:
        print("expected exactly one offline copy in dist/", file=sys.stderr)
        return 1
    name = built[0].stem + ("-TEST" if args.test else "") + ".html"
    args.out.mkdir(parents=True, exist_ok=True)
    target = args.out / name
    old_sig = args.out / (name + ".asc")
    if old_sig.exists():
        old_sig.unlink()  # it signed the previous build, not this one
    shutil.copyfile(built[0], target)
    digest = hashlib.sha256(target.read_bytes()).hexdigest()
    print(f"{digest}  {name}")
    return 0


if __name__ == "__main__":
    sys.exit(main())
