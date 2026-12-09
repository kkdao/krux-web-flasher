# Krux web flasher

Install [Krux](https://github.com/selfcustody/krux) on a K210 board from
a web page: plug the board in, press Connect, press Install. No terminal
and no installer.

This is an unofficial community tool by kkdao. Krux is made by
selfcustody; this project is not theirs.

## Status

Not released. Installed for real on four boards so far, from the offline
file in Brave on macOS, v26.11.0: Maix Dock (2026-12-08, 1500000 baud,
on a Mac that has WCH's CH34x driver installed) and Maix Cube
(2026-12-09, through the second of its two ports), M5StickV and TZT CanMV
(both 2026-12-09, 1500000 baud). Between them these cover all four USB
chips and both reset styles the nine boards use.
The page marks a board "not yet tested, should work the same" until someone
has installed Krux on that board with it.

What gives confidence before that: for each of the nine boards the real
`ktool.py` (the tool Krux releases ship) was run against a scripted
serial port and everything it sent was recorded. The tests require this
page's code to send the same bytes as those recordings, in the same
order, with the same reset steps.

Browsers: it needs USB serial (Web Serial), which Chrome, Brave, Edge
and Opera on a computer have. Safari, Firefox and phone browsers do not.

## Two ways to use it

**The website.** Open the page, connect, install. The firmware sits
beside the page and must match a SHA-256 built into the page. This is
as trustworthy as the website it is loaded from, like every web flasher.

**The offline copy.** One HTML file with the page and the firmware for
all boards inside it, signed with kkdao's GPG key. Check it before you
open it:

1. Download the HTML file and the `.asc` file beside it.
2. In Sparrow open Tools, then Verify Download, and drop the `.asc` file
   on that window.
3. In the Public Key row choose kkdao's key.
4. Open kkdao's X profile yourself and hold the pointer over Sparrow's
   Signed By line. The fingerprint there must match the one on the
   profile, all 40 characters.
5. Open the HTML file only if they match and Sparrow says Ready to
   install.

Compare with the X profile, not with a fingerprint written in this
README or the page: a changed download could change those, but not
kkdao's X profile. Once checked, the page talks to no website. Its Connect button
stays locked until a box saying the check was done is ticked.

A device that already runs Krux is better upgraded by SD card, which the
page says on its first screen: the device checks the signature itself
and never meets a computer.

## Boards

M5StickV, Maix Amigo, Maix Cube, Yahboom K210, Maix Dock, WonderMV,
WonderK, TZT CanMV, Embed Fire: the nine boards a Krux release has
firmware for.

## What the page checks, and what it does not

- The firmware it installs by itself is byte for byte a file from an
  official Krux release. Its SHA-256 is built into the page by
  `tools/add_release.py`, which first verifies the release's
  `SHA256SUMS.sig` with the Krux release key (`keys/selfcustody.pem`,
  the key Krux firmware itself trusts).
- The page does not check a signature in the browser. A check made by a
  page is only as good as the page, so the real check is the one made
  outside it, in Sparrow, on the offline copy.
- It installs nothing else. There is no way to give it a file of your
  own: a beta or a self built firmware is installed with ktool, as the
  Krux docs describe.
- Nothing is written to the place where Krux keeps stored seed words
  and settings (flash address 0xD00000 and up). No Krux package writes
  there, and the writing code refuses any that would.
- Pressing Install fixes the board and the firmware as one job, which
  holds its own copy of the bytes. A retry, another port and the "what
  was checked" panel all use that job.
- "Pick another port" moves an install only to the same kind of USB
  device it was set up on, or the kind the chosen board has.
- A piece of firmware counts as written only when the board said yes and
  no other answer can still be on its way. When the board is slow to
  answer, the page asks it for a greeting first, so a late answer is
  never counted for a later piece. Before each piece is sent, answers
  already received are thrown away. One limit is shared with ktool: an
  answer does not say which piece it is for, so a board that answered
  one piece twice, the second time after the next piece went out, could
  not be told apart from a board that answered both.
- A board whose flash chip says it is smaller than the firmware is not
  written.
- Before writing, the page makes sure the board answers the way the
  chosen board should. Boards that share a reset style answer alike, so
  this catches a wrong port or the other kind of board, not every mix
  up.
- The website copy makes one request, for a file under its own folder,
  and treats a redirect as an error. Its content security policy keeps
  it to its own site and lets it run only the scripts built into it. The
  offline copy may connect to nothing at all. `tests/build.test.js`
  checks all of this on the built files.

## Run it

Build the pages:

```bash
python3 tools/build.py
```

Serve the website copy on this computer:

```bash
python3 -m http.server 8818 --bind 127.0.0.1 --directory dist/site
```

Then open <http://localhost:8818/> for the real page, or
<http://localhost:8818/demo.html> for the same page with a pretend board
that can be made to fail in each way a real one does.

The offline copy is `dist/krux-web-flasher-<version>.html`.

## Tests

```bash
node --test "tests/*.test.js"
```

Needs Node (run here with Node 26), Python 3 and `openssl`. The tests
of `tools/add_release.py` use the official release zip and are skipped
unless `KRUX_RELEASE_DIR` points at a folder that holds it with its
`SHA256SUMS` and `SHA256SUMS.sig`.

To record ktool again, download `ktool.py` v0.1.1 and run
`python3 tests/record_ktool.py path/to/ktool.py`.

## Add a Krux release

```bash
python3 tools/add_release.py --version v26.11.0
```

It downloads the release zip, `SHA256SUMS` and `SHA256SUMS.sig`, refuses
unless the signature and the hash both verify, and only then copies each
board's `kboot.kfpkg` into `firmware/` and writes the hashes into
`src/releases.js`.

## Make the offline copy for signing

```bash
python3 tools/make_bundle.py --out some-folder
```

## Layout

- `src/`: the page. `k210-isp.js` is the flashing protocol, `kfpkg.js`
  reads `kboot.kfpkg`, `release.js` checks a file against the
  fingerprints built into the page, `job.js` decides whether an install
  may start, `app.js` is the screens.
- `tools/`: build, add a release, lay out the offline copy.
- `tests/`: the tests, the pretend board, and the ktool recordings.
- `demo/`: the controls of the demo page.
- `firmware/`: `kboot.kfpkg` files from official releases, unchanged.

## Licence

MIT, see `LICENSE`. The flashing protocol is ported from ktool, which is
Apache 2.0, and the board pictures and firmware come from Krux; see
`THIRD_PARTY.md`.
