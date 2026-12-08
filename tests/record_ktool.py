#!/usr/bin/env python3
"""Record what the real ktool sends when it flashes each Krux board.

Runs the unmodified ktool.py that Krux releases ship (selfcustody/ktool
v0.1.1, pinned below by hash) against the scripted K210 in
tests/fake_serial, once per board and speed, and writes everything it does
to the serial port to tests/fixtures/. tests/isp.test.js then makes the
page's own flashing code flash the same file against the same scripted
board and requires the two records to be identical.

It also takes ktool's loader program (ISP_PROG) out of ktool.py byte for
byte and writes it to src/isp-stub.js.

Usage:
  tests/record_ktool.py /path/to/a/temp/copy/of/ktool.py

ktool.py is run from where it is given; hand it a copy in a temp folder.
"""

from __future__ import annotations

import base64
import hashlib
import json
import pathlib
import re
import subprocess
import sys
import time
import zlib

ROOT = pathlib.Path(__file__).resolve().parents[1]
FIXTURES = ROOT / "tests" / "fixtures"

KTOOL_REPO = "selfcustody/ktool"
KTOOL_TAG = "v0.1.1"
KTOOL_COMMIT = "60dfd84197b0d463b05100f19a1f57e2953ab08d"
KTOOL_SHA256 = "800794f7d621f44e393400d31b291c2f087d0cabf986dd35ae727eb33729dca5"
RELEASE = "v26.11.0"
SLOW = 115200


def boards() -> list[dict]:
    out = subprocess.run(
        ["node", "-e",
         "console.log(JSON.stringify(require('./src/boards.js').BOARDS))"],
        cwd=ROOT, check=True, capture_output=True, text=True,
    ).stdout
    return json.loads(out)


def extract_stub(source: str) -> bytes:
    match = re.search(r"ISP_PROG = \((.*?)\)\n", source, re.S)
    if not match:
        raise SystemExit("ISP_PROG not found in ktool.py")
    hexstr = "".join(re.findall(r"'([0-9a-f]+)'", match.group(1)))
    return zlib.decompress(bytes.fromhex(hexstr))


def write_stub_js(stub: bytes) -> None:
    b64 = base64.b64encode(stub).decode()
    lines = "\n".join(
        '    "%s"' % b64[i:i + 100] for i in range(0, len(b64), 100)
    ).replace('"\n', '" +\n')
    text = f"""// ktool's second stage loader (ISP_PROG), byte for byte.
//
// Taken out of ktool.py by tests/record_ktool.py: the embedded hex string,
// decompressed with zlib and stored here as base64. This is the program
// the K210's ROM loads into memory so that the flash chip can be written;
// there is no source for it other than the bytes ktool carries.
//
//   from     {KTOOL_REPO} {KTOOL_TAG} ({KTOOL_COMMIT})
//   ktool.py sha256 {KTOOL_SHA256}
//   length   {len(stub)} bytes
//   sha256   {hashlib.sha256(stub).hexdigest()}
//
// ktool is Copyright 2020 LoBo, Apache License 2.0. See THIRD_PARTY.md.
(function (root) {{
  "use strict";
  var B64 =
{lines};
  var api = {{
    base64: B64,
    length: {len(stub)},
    sha256: "{hashlib.sha256(stub).hexdigest()}",
    // The address ktool loads it at (ISP_SRAM_START_ADDRESS).
    address: 0x805e0000,
    bytes: function () {{
      var bin = atob(B64);
      var out = new Uint8Array(bin.length);
      for (var i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
      return out;
    }},
  }};
  root.KruxIspStub = api;
  if (typeof module !== "undefined" && module.exports) module.exports = api;
}})(typeof globalThis !== "undefined" ? globalThis : this);
"""
    (ROOT / "src" / "isp-stub.js").write_text(text)


def record(ktool_module, fake, board: dict, baud: int) -> list:
    fake.EVENTS.clear()
    kfpkg = ROOT / "firmware" / RELEASE / board["id"] / "kboot.kfpkg"
    tool = ktool_module.KTool()
    try:
        tool.process(terminal=False, dev="SCRIPTED-K210", baudrate=baud,
                     board=board["style"], sram=False, file=str(kfpkg),
                     callback=lambda *args, **kwargs: None)
    except SystemExit as err:
        raise SystemExit(f"ktool stopped early for {board['id']}: {err.code}")
    return list(fake.EVENTS)


def main() -> int:
    if len(sys.argv) != 2:
        print(__doc__)
        return 2
    ktool_path = pathlib.Path(sys.argv[1]).resolve()
    source = ktool_path.read_bytes()
    if hashlib.sha256(source).hexdigest() != KTOOL_SHA256:
        print("REFUSED: this is not ktool.py from %s %s" % (KTOOL_REPO, KTOOL_TAG),
              file=sys.stderr)
        return 1

    write_stub_js(extract_stub(source.decode()))

    # ktool imports `serial`: give it the scripted board instead of pyserial.
    sys.path.insert(0, str(ROOT / "tests" / "fake_serial"))
    sys.path.insert(1, str(ktool_path.parent))
    import serial as fake  # noqa: E402  (the scripted one)
    import ktool as ktool_module  # noqa: E402

    # Record the pauses instead of sitting through them.
    def recorded_sleep(seconds):
        fake.EVENTS.append(["sleep", round(float(seconds) * 1000)])
    time.sleep = recorded_sleep

    FIXTURES.mkdir(parents=True, exist_ok=True)
    for old in FIXTURES.glob("ktool-*.json"):
        old.unlink()
    count = 0
    for board in boards():
        for baud in sorted({board["baud"], SLOW}):
            events = record(ktool_module, fake, board, baud)
            out = {
                "board": board["id"],
                "style": board["style"],
                "baud": baud,
                "release": RELEASE,
                "ktool": f"{KTOOL_REPO} {KTOOL_TAG} {KTOOL_COMMIT}",
                "events": events,
            }
            name = f"ktool-{board['id']}-{baud}.json"
            (FIXTURES / name).write_text(json.dumps(out, indent=0) + "\n")
            count += 1
            writes = sum(1 for e in events if e[0] == "write")
            print(f"  {name}: {len(events)} events, {writes} writes")
    print(f"recorded {count} runs")
    return 0


if __name__ == "__main__":
    sys.exit(main())
