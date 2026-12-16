# Work by others in this repository

Everything not listed here is under the MIT licence in `LICENSE`.

## ktool

`src/k210-isp.js` is a JavaScript port of the flashing protocol in
`ktool.py`, and `src/isp-stub.js` holds ktool's second stage loader
(`ISP_PROG`) unchanged, byte for byte. `tests/fake_serial/` and
`tests/record_ktool.py` exist to run the original `ktool.py` and record
what it sends.

- Source: <https://github.com/selfcustody/ktool>, v0.1.1, commit
  `60dfd84197b0d463b05100f19a1f57e2953ab08d`
- `ktool.py` SHA-256:
  `800794f7d621f44e393400d31b291c2f087d0cabf986dd35ae727eb33729dca5`
- Loader, 9984 bytes, SHA-256:
  `65057a7454fde7f333f8aa5fed3105bbd39ba0ba94016a9e8291582dccf5fc79`
- Licence: Apache License, Version 2.0. The full text is in
  `LICENSE-APACHE-2.0`.

ktool's notice:

> Copyright 2020 LoBo (https://github.com/loboris)
>
> Licensed under the Apache License, Version 2.0 (the "License");
> you may not use any file from this project except in compliance with
> the License. You may obtain a copy of the License at
>
> http://www.apache.org/licenses/LICENSE-2.0
>
> Unless required by applicable law or agreed to in writing, software
> distributed under the License is distributed on an "AS IS" BASIS,
> WITHOUT WARRANTIES OR CONDITIONS OF ANY KIND, either express or implied.
> See the License for the specific language governing permissions and
> limitations under the License.

Changes made in the port: rewritten in JavaScript for Web Serial; a
reply that reports an error is retried instead of ignored; a loader piece
that fails is sent again to the same address; when the board does not
answer in time it is asked for a greeting before anything is sent again
or counted as done; the list of parts is checked for overlap and for
addresses the chip cannot take before the port is opened; the change of
speed is checked before anything is written, and the flasher goes back
to 115200 baud if the change fails in any way.

## noble-secp256k1

`src/noble-secp256k1.js` holds `index.js` of noble-secp256k1, unchanged
apart from its two `export` lines, wrapped by `tools/vendor_noble.py` so
the page can load it. Only its `verify` is used.

- Source: the npm package `@noble/secp256k1` 3.2.0, tarball integrity
  `sha512-Z3ZAWOTxJ0EuTuZTi7Y69iK7GgrLHh8sgm45lVDhg/b3Nk1TpAiKhick2KkZisHuupeepSkyIydN/J459SdX1w==`
- `index.js` SHA-256:
  `ba5aadb469e9208f2da1c9878ab6bb93d2c894f84e6c7ebf9dbf9462741b9fb7`
- Licence: MIT, Copyright (c) 2019 Paul Miller. The full text is at the
  top of `src/noble-secp256k1.js`.

## Krux

From <https://github.com/selfcustody/krux> at commit `659df8d3`, which
says of itself that its contents are MIT or Apache 2.0 licensed:

- `src/img/*.webp`: the board pictures from `docs/img/maixpy_*/`, made
  smaller and converted to WebP.
- The Krux mark in the page header and in the placeholder picture,
  redrawn from the logo in `src/krux/display.py`.
- `keys/selfcustody.pem`: the Krux release public key, from
  `selfcustody.pem`. It is the same key as `SIGNER_PUBKEY` in
  `src/krux/metadata.py`, and `tools/add_release.py` refuses to run if
  it is not. `src/release.js` carries the same key, and a test checks it.
- `firmware/`: the `kboot.kfpkg` files from official Krux releases,
  unchanged. `tools/add_release.py` copies them in only after the
  release's signature has verified.
- The board list in `src/boards.js` comes from the `krux` script and the
  install pages of the Krux documentation.

Krux is made by selfcustody. This project is not theirs and is not
endorsed by them.
