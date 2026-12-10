<div align="center">

# Krux web flasher

**Install [Krux](https://github.com/selfcustody/krux) from the browser. No terminal, no installer.**

<img src="docs/readme/flash.gif" alt="Pressing Connect, picking the Maix Dock, pressing Install Krux and seeing Krux is installed" width="640">

**[Download](https://github.com/kkdao/krux-web-flasher/releases/latest)** &nbsp;·&nbsp;
[Website](https://kkdao.github.io/krux-web-flasher/) &nbsp;·&nbsp;
[Krux docs](https://selfcustody.github.io/krux/) &nbsp;·&nbsp;
[X](https://x.com/DIYbitcoin)

</div>

> [!NOTE]
> Beta. A community tool by kkdao, not part of Krux. Krux itself is made by
> selfcustody.

## How to use it

You check two downloads in Sparrow: the flasher, signed by kkdao, and Krux
itself, signed by the Krux developers. The flasher then installs straight
from Krux's own release zip.

**The flasher**

1. From the [latest release](https://github.com/kkdao/krux-web-flasher/releases/latest)
   download `krux-web-flasher-beta.html`, its `.asc` file and `kkdao.asc`.
2. In Sparrow open **Tools**, then **Verify Download**, and drop the page's
   `.asc` file on that window.
3. In the **Public Key** row choose `kkdao.asc`.
4. Open [x.com/DIYbitcoin](https://x.com/DIYbitcoin) yourself and hold the
   pointer over Sparrow's **Signed By** line. The fingerprint there must
   match the one on that profile, and Sparrow must say **Ready to install**.

**Krux**

5. From [Krux's release page](https://github.com/selfcustody/krux/releases/tag/v26.11.0)
   download `krux-v26.11.0.zip`, `SHA256SUMS` and `SHA256SUMS.asc` into one
   folder.
6. Right click <https://github.com/jdlcdl.gpg>, the key of jdlcdl, the Krux
   maintainer, choose **Save Link As** and name it `jdlcdl.asc`.
7. In **Verify Download** drop `SHA256SUMS.asc` and choose `jdlcdl.asc` in
   the **Public Key** row. Sparrow must say **Ready to install**.

**Install**

8. Open the flasher's HTML file in **Chrome or Brave**. It needs no internet.
9. Choose `krux-v26.11.0.zip`. The flasher uses it only if it is the exact
   zip Krux signed.
10. Tick the box, plug in the board, switch it on, press **Connect**, pick
    your board and press **Install Krux**.

The [website](https://kkdao.github.io/krux-web-flasher/) installs the same
firmware files in three clicks, and checks them against the same
fingerprints, but you can't check the website itself in Sparrow.

Already running Krux? Upgrade with an
[SD card](https://selfcustody.github.io/krux/getting-started/features/sd-card-update/)
instead.

## Boards

| Board | Tested on a real board |
|---|---|
| Maix Dock | ✅ |
| Maix Cube | ✅ |
| M5StickV | ✅ |
| TZT CanMV | ✅ |
| Maix Amigo | should work the same |
| Yahboom K210 | should work the same |
| WonderMV | should work the same |
| WonderK | should work the same |
| Embed Fire | should work the same |

## What it installs

- **Only the official Krux release.** The offline copy installs from
  Krux's own zip, the exact one Krux signed; the website uses the same
  files.
- **Never touches stored seed words or settings.**
- **The same bytes as ktool**, Krux's own install tool.

<details>
<summary><b>More detail</b></summary>

- The page sends exactly what `ktool.py` v0.1.1 sends. For each of the nine
  boards, ktool was recorded against a pretend board, and the tests require
  the same bytes in the same order.
- Krux signs `SHA256SUMS`, which lists the SHA-256 of `krux-v26.11.0.zip`.
  `SHA256SUMS.asc` holds six developer signatures, jdlcdl's among them, and
  `SHA256SUMS.sig` is signed with `selfcustody.pem`, the key Krux firmware
  itself trusts. With a terminal you can check that one too, as the
  [Krux docs](https://selfcustody.github.io/krux/getting-started/installing/from-pre-built-release/)
  show.
- `tools/add_release.py` checks `SHA256SUMS.sig` against
  `keys/selfcustody.pem` and the zip against `SHA256SUMS`, and only then
  writes the zip's SHA-256 and each board's fingerprint into
  `src/releases.js`. The offline copy accepts a zip only if its SHA-256 is
  that one, then reads the board's `kboot.kfpkg` from it and checks that
  against its fingerprint too.
- The offline copy holds no firmware. The website copy carries each board's
  `kboot.kfpkg` beside the page, checked against the same fingerprints.
- Stored seed words and settings live at flash address 0xD00000 and up. No
  Krux package writes there, and the writing code refuses any that would.
- Before writing, the page checks that the board answers the way the chosen
  board should, and a flash chip smaller than the firmware is refused.
- The website copy loads only files from its own folder. The offline copy
  connects to nothing at all: it reads only the zip you choose. `tests/build.test.js` checks both on the built
  files.
- Tested in Brave on macOS. Chrome, Windows and Linux use the same browser
  code but have not been tried yet.

</details>

<details>
<summary><b>For developers</b></summary>

Build the pages:

```bash
python3 tools/build.py
```

Serve them on this computer:

```bash
python3 -m http.server 8818 --bind 127.0.0.1 --directory dist/site
```

Then open <http://localhost:8818/>, or <http://localhost:8818/demo.html> for a
pretend board that can be made to fail in each way a real one does.

Run the tests (Node, Python 3 and `openssl`):

```bash
node --test "tests/*.test.js"
```

The tests that need Krux's release are skipped unless `KRUX_RELEASE_DIR`
points at a folder with `krux-v26.11.0.zip`, `SHA256SUMS` and
`SHA256SUMS.sig`.

Add a Krux release, then make the offline copy for signing:

```bash
python3 tools/add_release.py --version v26.11.0
```

```bash
python3 tools/make_bundle.py --out some-folder
```

Layout: `src/` is the page (`k210-isp.js` the flashing protocol, `kfpkg.js`
reads zips and `kboot.kfpkg`, `release.js` the fingerprint checks, `app.js` the
screens), `tools/` builds and adds releases, `tests/` holds the tests, the
pretend board and the ktool recordings, `firmware/` the official
`kboot.kfpkg` files, unchanged.

</details>

## Licence

MIT, see `LICENSE`. The flashing protocol is ported from ktool (Apache 2.0),
and the board pictures and firmware come from Krux; see `THIRD_PARTY.md`.
