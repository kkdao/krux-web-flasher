"""Put noble-secp256k1 into src/noble-secp256k1.js.

The page checks Krux's release signature, which is ECDSA on secp256k1.
Browsers cannot check that curve themselves, so the page carries
noble-secp256k1 (MIT, by Paul Miller), one file with no imports.

This tool takes the npm tarball, checks it is the one the npm registry
lists for that version, and wraps its index.js so the page can load it as
a plain script. Only two lines of the library change: its two export
statements. tests/release.test.js turns the wrapped file back into the
library and checks its SHA-256, so any other edit fails the tests.

Usage:
  npm pack @noble/secp256k1@3.2.0
  tools/vendor_noble.py noble-secp256k1-3.2.0.tgz
"""

from __future__ import annotations

import base64
import hashlib
import pathlib
import sys
import tarfile

ROOT = pathlib.Path(__file__).resolve().parents[1]
OUT = ROOT / "src" / "noble-secp256k1.js"

VERSION = "3.2.0"
# dist.integrity of @noble/secp256k1@3.2.0 on registry.npmjs.org
INTEGRITY = "sha512-Z3ZAWOTxJ0EuTuZTi7Y69iK7GgrLHh8sgm45lVDhg/b3Nk1TpAiKhick2KkZisHuupeepSkyIydN/J459SdX1w=="
INDEX_SHA256 = "ba5aadb469e9208f2da1c9878ab6bb93d2c894f84e6c7ebf9dbf9462741b9fb7"

# The two export statements, and what each becomes. Kept in step with
# UNWRAP in tests/release.test.js.
TEST_EXPORT = ("export const __TEST = ", "const __TEST = ")
LAST_EXPORT = (
    "export { etc, getPublicKey, getSharedSecret, hash, hashes, keygen, Point, recoverPublicKey, "
    "recoverPublicKeyAsync, schnorr, sign, signAsync, Signature, utils, verify, verifyAsync, };",
    "var api = Object.freeze({ verify: verify });",
)
BEGIN = "// ---- noble-secp256k1 index.js begins ----\n"
END = "// ---- noble-secp256k1 index.js ends ----\n"


def main() -> int:
    if len(sys.argv) != 2:
        print(__doc__, file=sys.stderr)
        return 2
    tgz = pathlib.Path(sys.argv[1]).read_bytes()
    got = "sha512-" + base64.b64encode(hashlib.sha512(tgz).digest()).decode()
    if got != INTEGRITY:
        print("tarball is not the one npm lists for noble-secp256k1 " + VERSION, file=sys.stderr)
        return 1
    with tarfile.open(sys.argv[1], "r:gz") as tar:
        index = tar.extractfile("package/index.js").read()
        license_text = tar.extractfile("package/LICENSE").read().decode()
    if hashlib.sha256(index).hexdigest() != INDEX_SHA256:
        print("package/index.js is not the expected file", file=sys.stderr)
        return 1
    text = index.decode()
    for old, _ in (TEST_EXPORT, LAST_EXPORT):
        if text.count(old) != 1:
            print("unexpected shape: " + old[:40], file=sys.stderr)
            return 1
    text = text.replace(TEST_EXPORT[0], TEST_EXPORT[1]).replace(LAST_EXPORT[0], LAST_EXPORT[1])
    for line in text.splitlines():
        if line.startswith(("import ", "export ")):
            print("unexpected import or export left: " + line[:60], file=sys.stderr)
            return 1
    if not text.endswith("\n"):
        text += "\n"
    header = (
        "// noble-secp256k1 " + VERSION + ", from the npm tarball with\n"
        "// " + INTEGRITY + "\n"
        "// Written by tools/vendor_noble.py. Do not edit by hand: the tests\n"
        "// check the library part below byte for byte.\n//\n"
        + "".join("// " + line if line.strip() else "//\n" for line in license_text.splitlines(True))
        + ("\n" if not license_text.endswith("\n") else "")
    )
    wrapped = (
        header
        + "(function (root) {\n\"use strict\";\n"
        + BEGIN + text + END
        + "root.KruxNoble = api;\n"
        + "if (typeof module !== \"undefined\" && module.exports) module.exports = api;\n"
        + "})(typeof globalThis !== \"undefined\" ? globalThis : this);\n"
    )
    OUT.write_text(wrapped)
    print(f"{hashlib.sha256(wrapped.encode()).hexdigest()}  {OUT.relative_to(ROOT)}")
    return 0


if __name__ == "__main__":
    sys.exit(main())
