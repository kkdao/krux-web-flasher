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

You check the flasher in Sparrow, signed by kkdao. The flasher then checks
Krux's own signature on Krux's release files and installs straight from
them.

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

5. From [Krux's release page](https://github.com/selfcustody/krux/releases/latest)
   download the krux zip, `SHA256SUMS` and `SHA256SUMS.sig`.

**Install**

6. Open the flasher's HTML file in **Chrome or Brave**. It needs no internet.
7. Choose all three Krux files. The flasher installs only if Krux's
   signature on them is good, checked with the same key Krux has built in.
8. Tick the box, plug in the board, switch it on, press **Connect**, pick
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
| Maix Amigo | ✅ |
| Yahboom K210 | ✅ |
| WonderMV | ✅ |
| WonderK | ✅ |
| Embed Fire | ✅ |

## What it installs

- **Only official Krux releases.** The offline copy checks Krux's
  signature on the files you choose, any version; the website carries the
  latest release's files.
- **Never touches stored seed words or settings.**
- **The same bytes as ktool**, Krux's own install tool.

<details>
<summary><b>More detail</b></summary>

- The page sends exactly what `ktool.py` v0.1.1 sends. For each of the nine
  boards, ktool was recorded against a pretend board, and the tests require
  the same bytes in the same order.
- Krux signs `SHA256SUMS`, which lists the SHA-256 of the release zip, with
  `selfcustody.pem`, the key Krux firmware itself trusts (`SHA256SUMS.sig`).
  The offline copy checks that signature, then that `SHA256SUMS` lists the
  zip as `krux-vX.zip` and that the zip holds that version's folder, and
  only then reads the board's `kboot.kfpkg` from it. The version shown comes
  from inside the signed zip, never from a file name.
- Releases before v26.09.0 sign the zip itself, in `krux-vX.zip.sig`.
  Choose the zip and that file instead.
- Browsers cannot check this kind of signature (ECDSA on secp256k1) by
  themselves, so the page carries
  [noble-secp256k1](https://github.com/paulmillr/noble-secp256k1) 3.2.0,
  unchanged apart from its export lines; the tests check it byte for byte.
- The offline copy holds no firmware. The website copy carries each board's
  `kboot.kfpkg` beside the page. `tools/add_release.py` copies them in only
  after `SHA256SUMS.sig` has verified, and pins each one's fingerprint in
  `src/releases.js`.
- Stored seed words and settings live at flash address 0xD00000 and up. No
  Krux package writes there, and the writing code refuses any that would.
- Before writing, the page checks that the board answers the way the chosen
  board should, and a flash chip smaller than the firmware is refused.
- The website copy loads only files from its own folder. The offline copy
  connects to nothing at all: it reads only the files you choose. `tests/build.test.js` checks both on the built
  files.
- Installs tested on all nine boards in Chrome, Brave, Opera, Firefox and
  Tor Browser. Tor Browser needs its security level on Standard or Safer,
  since Safest turns off JavaScript.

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
reads zips and `kboot.kfpkg`, `release.js` the signature and fingerprint
checks, `noble-secp256k1.js` the signature library, `app.js` the screens),
`tools/` builds, adds releases and vendors the library, `tests/` holds the tests, the
pretend board and the ktool recordings, `firmware/` the official
`kboot.kfpkg` files, unchanged.

</details>

## Plan

- Ship this page inside Krux's own signed release: one zip with the page
  and all the firmware, so the Krux developers sign the flasher too.
- Get a Krux release key built into Sparrow, as Specter-DIY's was
  ([sparrowwallet/drongo#53](https://github.com/sparrowwallet/drongo/pull/53)),
  so nobody needs a key file to check it.

Both are up to the Krux developers.

## Licence

MIT, see `LICENSE`. The flashing protocol is ported from ktool (Apache 2.0),
and the board pictures and firmware come from Krux; see `THIRD_PARTY.md`.
