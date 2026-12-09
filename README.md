<div align="center">

# Krux web flasher

**Install [Krux](https://github.com/selfcustody/krux) on your board from the browser.**

Plug it in, press Connect, press Install. No terminal, no installer.

<table>
<tr>
<td align="center" valign="top"><img src="docs/readme/connect.png" alt="The first screen: Install Krux on your board, with a Connect button" width="400"></td>
<td align="center" valign="top"><img src="docs/readme/boards.png" alt="Picking the board from pictures of all nine" width="400"></td>
</tr>
<tr>
<td align="center">Plug in and press Connect</td>
<td align="center">Pick your board</td>
</tr>
</table>

**[Open the flasher](https://kkdao.github.io/krux-web-flasher/)** &nbsp;·&nbsp;
[Offline copy](https://github.com/kkdao/krux-web-flasher/releases/latest) &nbsp;·&nbsp;
[Krux docs](https://selfcustody.github.io/krux/) &nbsp;·&nbsp;
[X](https://x.com/DIYbitcoin)

</div>

> [!NOTE]
> A community tool by kkdao. Krux itself is made by selfcustody.

## How to use it

1. Open <https://kkdao.github.io/krux-web-flasher/> in **Chrome or Brave** on a
   computer.
2. Plug in the board, switch it on and press **Connect**.
3. Pick your board and press **Install Krux**.

When it is done the board restarts into Krux. Already running Krux? Upgrade
with an [SD card](https://selfcustody.github.io/krux/getting-started/features/sd-card-update/)
instead: the device checks the new firmware itself.

## Check it first: the offline copy

The [release](https://github.com/kkdao/krux-web-flasher/releases/latest) has
the same page as one HTML file, with the firmware for every board inside it.
It needs no internet. Check it in Sparrow before you open it:

1. Download the `.html` file, its `.asc` file and `kkdao.asc`.
2. In Sparrow open **Tools**, then **Verify Download**, and drop the page's
   `.asc` file on that window.
3. In the **Public Key** row choose `kkdao.asc`.
4. Open [x.com/DIYbitcoin](https://x.com/DIYbitcoin) yourself and hold the
   pointer over Sparrow's **Signed By** line. The fingerprint there must
   match the one on that profile.
5. Open the HTML file only if they match and Sparrow says **Ready to install**.

Compare with the X profile, not with a fingerprint you find in the download:
a changed download could change those, but not the profile.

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

The four tested boards cover every USB chip and both reset styles the nine
boards use.

## What it installs

- **Only the official Krux release.** Each board's firmware must match the
  fingerprint built into the page, taken from the release only after its
  signature from the Krux key checked out.
- **Never your stored seed words or settings.** That part of the board is
  never written.
- **The same bytes as Krux's own install tool**, ktool.

<details>
<summary><b>More detail</b></summary>

- The page sends exactly what `ktool.py` v0.1.1 sends. For each of the nine
  boards, ktool was recorded against a pretend board, and the tests require
  the same bytes in the same order.
- `tools/add_release.py` downloads a Krux release, refuses it unless
  `SHA256SUMS.sig` verifies with `keys/selfcustody.pem` (the key Krux
  firmware itself trusts) and the hashes match, and only then writes each
  board's fingerprint into `src/releases.js`.
- The page does not check a signature in the browser. A check made by a page
  is only as good as the page, so the real check is the one in Sparrow, on
  the offline copy.
- Stored seed words and settings live at flash address 0xD00000 and up. No
  Krux package writes there, and the writing code refuses any that would.
- Before writing, the page checks that the board answers the way the chosen
  board should, and a flash chip smaller than the firmware is refused.
- The website copy loads only files from its own folder. The offline copy
  connects to nothing at all. `tests/build.test.js` checks both on the built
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

The tests of `tools/add_release.py` are skipped unless `KRUX_RELEASE_DIR`
points at a folder with the official release zip, `SHA256SUMS` and
`SHA256SUMS.sig`.

Add a Krux release, then make the offline copy for signing:

```bash
python3 tools/add_release.py --version v26.11.0
```

```bash
python3 tools/make_bundle.py --out some-folder
```

Layout: `src/` is the page (`k210-isp.js` the flashing protocol, `kfpkg.js`
reads `kboot.kfpkg`, `release.js` the fingerprint check, `app.js` the
screens), `tools/` builds and adds releases, `tests/` holds the tests, the
pretend board and the ktool recordings, `firmware/` the official
`kboot.kfpkg` files, unchanged.

</details>

## Licence

MIT, see `LICENSE`. The flashing protocol is ported from ktool (Apache 2.0),
and the board pictures and firmware come from Krux; see `THIRD_PARTY.md`.
