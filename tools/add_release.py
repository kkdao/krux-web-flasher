#!/usr/bin/env python3
"""Add one official Krux release to the flasher.

Takes the three files a Krux release publishes (krux-vX.zip, SHA256SUMS,
SHA256SUMS.sig), and only after both checks below pass does it copy each
board's kboot.kfpkg into firmware/<version>/ and write the hashes the page
pins into src/releases.js:

  1. the zip's SHA-256 is the one listed in SHA256SUMS;
  2. SHA256SUMS.sig is a valid signature over SHA256SUMS by the key in
     keys/selfcustody.pem (the same check the Krux docs give, run with
     openssl).

This is the model krux-installer uses: the signature is checked when the
tool is built, and the result is pinned as hashes.

Each input (the key, the zip, SHA256SUMS and its signature) is read from
disk exactly once. What is checked and what is then used are the same
bytes, so a file that changes while the tool runs cannot get past it.

Usage:
  tools/add_release.py --from-dir DIR      # DIR holds the three files
  tools/add_release.py --version v26.11.0  # download them from GitHub
"""

from __future__ import annotations

import argparse
import hashlib
import io
import json
import os
import pathlib
import re
import shutil
import subprocess
import sys
import tempfile
import urllib.request
import zipfile

ROOT = pathlib.Path(__file__).resolve().parents[1]
KEY = ROOT / "keys" / "selfcustody.pem"
# The compressed public key Krux builds into its firmware
# (src/krux/metadata.py, SIGNER_PUBKEY). keys/selfcustody.pem must be this key.
SIGNER_PUBKEY = "03339e883157e45891e61ca9df4cd3bb895ef32d475b8e793559ea10a36766689b"
RELEASE_URL = "https://github.com/selfcustody/krux/releases/download/{v}/{name}"
FLASH_SIZE = 16 * 1024 * 1024
MAX_SUMS = 64 * 1024  # the same limits as src/release.js
VERSION = r"v[0-9]{1,4}\.[0-9]{1,4}\.[0-9]{1,4}"
ZIP_NAME = re.compile(rf"^krux-({VERSION})\.zip$")
ZIP_FOLDER = re.compile(rf"^krux-({VERSION})/")
BOARD_DIR = re.compile(r"maixpy_[a-z0-9_]+")


class Refused(Exception):
    """A check failed. Nothing has been written."""


def sha256(data: bytes) -> str:
    return hashlib.sha256(data).hexdigest()


def check_key(key_copy: pathlib.Path) -> None:
    """The key must be the one the firmware itself trusts."""
    out = subprocess.run(
        ["openssl", "pkey", "-pubin", "-in", str(key_copy), "-noout", "-text"],
        check=False, capture_output=True, text=True,
    ).stdout
    hexkey = "".join(re.findall(r"^\s+((?:[0-9a-f]{2}:?)+)\s*$", out, re.M))
    hexkey = hexkey.replace(":", "")
    if hexkey != SIGNER_PUBKEY or "secp256k1" not in out:
        raise Refused("keys/selfcustody.pem is not the Krux release key")


def check_signature(sums: bytes, sig_copy: pathlib.Path, key_copy: pathlib.Path) -> None:
    done = subprocess.run(
        ["openssl", "pkeyutl", "-verify", "-pubin", "-inkey", str(key_copy),
         "-sigfile", str(sig_copy)],
        input=hashlib.sha256(sums).digest(), capture_output=True,
    )
    if done.returncode != 0 or b"Signature Verified Successfully" not in done.stdout:
        raise Refused("SHA256SUMS.sig is not a valid signature by the Krux release key")


def listed_hash(sums: bytes, name: str) -> str:
    # The same rule as listedName in src/release.js: plain ASCII, every
    # line but empty ones is a hash, a space and a name, no name twice, and
    # the hash found for this name on no other line.
    try:
        sums_text = sums.decode("ascii")
    except UnicodeDecodeError:
        raise Refused("SHA256SUMS is not plain text") from None
    rows = []
    for line in sums_text.split("\n"):
        if line == "":
            continue
        m = re.fullmatch(r"([0-9a-f]{64}) [ *]([!-~]+)\r?", line)
        if not m:
            raise Refused("SHA256SUMS has a line that is not a hash and a name")
        rows.append((m.group(1), m.group(2)))
    names = [n for _, n in rows]
    if len(set(names)) != len(names):
        raise Refused("SHA256SUMS lists a name twice")
    found = [h for h, n in rows if n == name]
    if not found:
        raise Refused(f"SHA256SUMS does not list {name}")
    if [h for h, _ in rows].count(found[0]) != 1:
        raise Refused(f"SHA256SUMS lists the hash of {name} twice")
    return found[0]


def find_inputs(directory: pathlib.Path) -> tuple[pathlib.Path, pathlib.Path, pathlib.Path]:
    zips = [p for p in directory.iterdir() if ZIP_NAME.match(p.name)]
    if len(zips) != 1:
        raise Refused(f"expected exactly one krux-vX.Y.Z.zip in {directory}")
    sums, sig = directory / "SHA256SUMS", directory / "SHA256SUMS.sig"
    for p in (sums, sig):
        if not p.is_file():
            raise Refused(f"missing {p.name} in {directory}")
    return zips[0], sums, sig


def download(version: str, directory: pathlib.Path) -> None:
    for name in (f"krux-{version}.zip", "SHA256SUMS", "SHA256SUMS.sig"):
        url = RELEASE_URL.format(v=version, name=name)
        print(f"  downloading {url}")
        with urllib.request.urlopen(url) as resp:  # noqa: S310 (fixed https host)
            (directory / name).write_bytes(resp.read())


def read_boards(zip_bytes: bytes, version: str) -> dict[str, bytes]:
    """Every <board>/kboot.kfpkg in the release zip, by board folder name."""
    boards: dict[str, bytes] = {}
    prefix = f"krux-{version}/"
    with zipfile.ZipFile(io.BytesIO(zip_bytes)) as zf:
        for info in zf.infolist():
            # The plain ASCII name the page reads, not one Python took from
            # an extra field or cut short.
            if info.filename != info.orig_filename or not info.orig_filename.isascii():
                raise Refused(f"the zip has an entry name the page would read differently: {info.orig_filename!r}")
            # One krux-vX folder only, as src/release.js requires.
            other = ZIP_FOLDER.match(info.filename)
            if other and other.group(1) != version:
                raise Refused("the zip holds more than one krux-vX folder")
            parts = info.filename.split("/")
            if (len(parts) == 3 and info.filename.startswith(prefix)
                    and parts[2] == "kboot.kfpkg" and BOARD_DIR.fullmatch(parts[1])):
                if info.file_size > FLASH_SIZE:
                    raise Refused(f"{info.filename} is larger than the flash chip")
                if parts[1] in boards:
                    raise Refused(f"the zip lists {info.filename} twice")
                boards[parts[1]] = zf.read(info)
    if not boards:
        raise Refused("the zip holds no <board>/kboot.kfpkg")
    return boards


def write_releases_js(releases: dict) -> None:
    body = json.dumps(releases, indent=2, sort_keys=True)
    text = (
        "// Written by tools/add_release.py. Do not edit by hand.\n"
        "// Each hash was pinned only after SHA256SUMS.sig verified against\n"
        "// keys/selfcustody.pem and the zip matched SHA256SUMS.\n"
        "(function (root) {\n"
        "  \"use strict\";\n"
        f"  var RELEASES = {body.replace(chr(10), chr(10) + '  ')};\n"
        "  root.KruxReleases = RELEASES;\n"
        "  if (typeof module !== \"undefined\" && module.exports) module.exports = RELEASES;\n"
        "})(typeof globalThis !== \"undefined\" ? globalThis : this);\n"
    )
    target = ROOT / "src" / "releases.js"
    staged = target.with_name(".releases.js.new")
    staged.write_text(text)
    os.replace(staged, target)


def load_releases() -> dict:
    path = ROOT / "src" / "releases.js"
    if not path.is_file():
        return {}
    match = re.search(r"var RELEASES = (\{.*?\n  \});", path.read_text(), re.S)
    if not match:
        raise Refused("src/releases.js is not in the shape this tool writes")
    return json.loads(match.group(1))


def add(directory: pathlib.Path) -> str:
    zip_path, sums_path, sig_path = find_inputs(directory)
    version = ZIP_NAME.match(zip_path.name).group(1)

    # The one read of each input. Everything below works on these bytes.
    key = KEY.read_bytes()
    sums = sums_path.read_bytes()
    sig = sig_path.read_bytes()
    if len(sums) > MAX_SUMS:
        raise Refused("SHA256SUMS is too large to be Krux's")
    zip_bytes = zip_path.read_bytes()

    # openssl wants files: give it private copies of the bytes just read.
    with tempfile.TemporaryDirectory() as private:
        key_copy = pathlib.Path(private, "key.pem")
        sig_copy = pathlib.Path(private, "sums.sig")
        key_copy.write_bytes(key)
        sig_copy.write_bytes(sig)
        check_key(key_copy)
        check_signature(sums, sig_copy, key_copy)

    want = listed_hash(sums, zip_path.name)
    got = sha256(zip_bytes)
    if got != want:
        raise Refused(f"{zip_path.name} does not match SHA256SUMS")

    boards = read_boards(zip_bytes, version)
    entry = {"zipSha256": got, "boards": {}}
    for board, data in sorted(boards.items()):
        entry["boards"][board] = {"kfpkgSha256": sha256(data), "size": len(data)}

    # Read the pins already there before touching anything, so that a pin
    # file this tool cannot read stops the run with nothing changed.
    releases = load_releases()
    releases[version] = entry

    # Every check has passed. Only now is anything written: the firmware
    # into a folder of its own that is then moved into place whole, and the
    # pins last, in one step.
    out_dir = ROOT / "firmware" / version
    staged = ROOT / "firmware" / f".{version}.new"
    if staged.exists():
        shutil.rmtree(staged)
    for board, data in sorted(boards.items()):
        target = staged / board / "kboot.kfpkg"
        target.parent.mkdir(parents=True)
        target.write_bytes(data)
    # The folder already there is moved aside, not deleted, until the pins
    # are written: if any step fails, it is put back, so the firmware on
    # disk and the pins never end up describing different files.
    aside = ROOT / "firmware" / f".{version}.old"
    if aside.exists():
        shutil.rmtree(aside)
    had_old = out_dir.exists()
    if had_old:
        os.replace(out_dir, aside)
    try:
        os.replace(staged, out_dir)
        write_releases_js(releases)
    except BaseException:
        if out_dir.exists():
            shutil.rmtree(out_dir)
        if had_old:
            os.replace(aside, out_dir)
        raise
    if had_old:
        shutil.rmtree(aside)
    return version


def main() -> int:
    parser = argparse.ArgumentParser(description=__doc__.split("\n")[0])
    group = parser.add_mutually_exclusive_group(required=True)
    group.add_argument("--from-dir", type=pathlib.Path)
    group.add_argument("--version")
    args = parser.parse_args()
    try:
        if args.from_dir:
            version = add(args.from_dir)
        else:
            if not re.fullmatch(VERSION, args.version):
                raise Refused("version must look like v26.11.0")
            with tempfile.TemporaryDirectory() as tmp:
                download(args.version, pathlib.Path(tmp))
                version = add(pathlib.Path(tmp))
    except Refused as err:
        print(f"REFUSED: {err}", file=sys.stderr)
        return 1
    print(f"added Krux {version}")
    return 0


if __name__ == "__main__":
    sys.exit(main())
