#!/usr/bin/env python3
"""Build the flasher into single files.

  dist/site/index.html             the website: firmware sits beside it
  dist/site/firmware/<version>/    the pinned kboot.kfpkg files
  dist/site/demo.html              the same page with a pretend board
  dist/krux-web-flasher-<v>.html   the offline copy: firmware inside the file

Every script and style is put inside the page and named by hash in the
page's content security policy, so the page can run nothing else and can
ask for nothing outside its own folder. The same sources always give the
same bytes.
"""

from __future__ import annotations

import base64
import hashlib
import json
import pathlib
import re
import shutil
import sys

ROOT = pathlib.Path(__file__).resolve().parents[1]
SRC = ROOT / "src"
DIST = ROOT / "dist"

SCRIPT_TAG = re.compile(r'<script src="([a-z0-9.-]+\.js)"></script>')
STYLE_TAG = '<link rel="stylesheet" href="styles.css">'


class BuildError(Exception):
    pass


def csp_hash(text: str) -> str:
    return "'sha256-" + base64.b64encode(hashlib.sha256(text.encode()).digest()).decode() + "'"


def safe_inline(name: str, text: str) -> str:
    """A script or style may not hold anything that ends its own tag."""
    low = text.lower()
    for bad in ("</script", "</style", "<!--"):
        if bad in low:
            raise BuildError(f"{name} contains {bad!r}, which cannot go inside the page")
    return text


def releases() -> dict:
    text = (SRC / "releases.js").read_text()
    match = re.search(r"var RELEASES = (\{.*?\n  \});", text, re.S)
    if not match:
        raise BuildError("src/releases.js is not in the shape tools/add_release.py writes")
    return json.loads(match.group(1))


def newest(rel: dict) -> str:
    return max(rel, key=lambda v: tuple(int(n) for n in v[1:].split(".")))


def images_script() -> str:
    table = {}
    for path in sorted((SRC / "img").glob("*.webp")):
        table[path.stem] = "data:image/webp;base64," + base64.b64encode(path.read_bytes()).decode()
    return "window.KRUX_IMAGES = " + json.dumps(table, sort_keys=True) + ";"


def firmware_blocks(version: str, rel: dict) -> str:
    """Each board's kboot.kfpkg as a data block the page reads, never runs."""
    out = []
    for board, pin in sorted(rel[version]["boards"].items()):
        data = (ROOT / "firmware" / version / board / "kboot.kfpkg").read_bytes()
        if hashlib.sha256(data).hexdigest() != pin["kfpkgSha256"]:
            raise BuildError(f"firmware/{version}/{board}/kboot.kfpkg does not match its pin")
        b64 = base64.b64encode(data).decode()
        lines = "\n".join(b64[i:i + 120] for i in range(0, len(b64), 120))
        out.append(f'<script type="application/octet-stream" id="fw-{board}">\n{lines}\n</script>')
    return "\n".join(out)


def build(kind: str, version: str, rel: dict) -> str:
    """kind: "site" | "offline" | "demo"."""
    page = (SRC / "index.html").read_text()
    if kind == "demo":
        # Marked in the page itself, so the page refuses real USB serial even
        # if the demo script never runs.
        if '<html lang="en">' not in page:
            raise BuildError("src/index.html has no html tag to mark")
        page = page.replace('<html lang="en">', '<html lang="en" data-demo>', 1)
    scripts: list[str] = []
    style = safe_inline("styles.css", (SRC / "styles.css").read_text())
    if kind == "demo":
        style += safe_inline("demo.css", (ROOT / "demo" / "demo.css").read_text())

    def inline_script(name: str, text: str) -> str:
        text = "\n" + safe_inline(name, text).rstrip("\n") + "\n"
        scripts.append(text)
        return "<script>" + text + "</script>"

    if STYLE_TAG not in page:
        raise BuildError("src/index.html has no stylesheet line")
    page = page.replace(STYLE_TAG, "<style>\n" + style + "</style>")
    page = SCRIPT_TAG.sub(lambda m: inline_script(m.group(1), (SRC / m.group(1)).read_text()), page)
    page = page.replace("<!--IMAGES-->", inline_script("images", images_script()))
    page = page.replace("<!--FIRMWARE-->", firmware_blocks(version, rel) if kind == "offline" else "")
    demo = ""
    if kind == "demo":
        demo = (inline_script("fake-k210.js", (ROOT / "tests" / "fake-k210.js").read_text())
                + "\n" + inline_script("demo.js", (ROOT / "demo" / "demo.js").read_text()))
    page = page.replace("<!--DEMO-->", demo)

    # app.js comes after the DEMO mark in the page but was inlined before it;
    # the policy lists hashes, so the order here does not matter.
    policy = "; ".join([
        "default-src 'none'",
        "script-src " + " ".join(sorted(csp_hash(s) for s in scripts)),
        "style-src " + csp_hash("\n" + style),
        "img-src data:",
        "connect-src " + ("'none'" if kind == "offline" else "'self'"),
        "base-uri 'none'",
        "form-action 'none'",
    ])
    page = page.replace("<!--CSP-->", f'<meta http-equiv="Content-Security-Policy" content="{policy}">')
    if "<!--" in page.split("<body>")[0]:
        raise BuildError("a build mark was left in the page")
    if 'src="' in page.replace('<meta', ''):
        if re.search(r'<script[^>]*\ssrc=', page):
            raise BuildError("a script still loads from a file")
    return page


def main() -> int:
    try:
        rel = releases()
        version = newest(rel)
        if DIST.exists():
            shutil.rmtree(DIST)
        site = DIST / "site"
        site.mkdir(parents=True)
        (site / "index.html").write_text(build("site", version, rel))
        (site / "demo.html").write_text(build("demo", version, rel))
        for board in sorted(rel[version]["boards"]):
            target = site / "firmware" / version / board / "kboot.kfpkg"
            target.parent.mkdir(parents=True)
            shutil.copyfile(ROOT / "firmware" / version / board / "kboot.kfpkg", target)
        offline = DIST / f"krux-web-flasher-{version}.html"
        offline.write_text(build("offline", version, rel))
    except BuildError as err:
        print(f"BUILD FAILED: {err}", file=sys.stderr)
        return 1
    for path in (site / "index.html", site / "demo.html", offline):
        print(f"{hashlib.sha256(path.read_bytes()).hexdigest()}  {path.relative_to(ROOT)}  {path.stat().st_size} bytes")
    return 0


if __name__ == "__main__":
    sys.exit(main())
