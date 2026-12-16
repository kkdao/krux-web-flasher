// Deciding whether a firmware file is an official Krux release.
//
// The website carries its own copy of each board's file and pins its
// SHA-256 (src/releases.js). tools/add_release.py writes those pins only
// after it has verified the release's SHA256SUMS.sig with the Krux release
// key, the way krux-installer pins hashes when it is built.
//
// The offline copy installs from Krux's release files the user chooses,
// of any version, and checks Krux's signature on them itself with the same
// key Krux builds into its firmware.
(function (root) {
  "use strict";

  var releases = root.KruxReleases || (typeof require !== "undefined" ? require("./releases.js") : {});
  var kfpkg = root.KruxKfpkg || (typeof require !== "undefined" ? require("./kfpkg.js") : null);
  var noble = root.KruxNoble || (typeof require !== "undefined" ? require("./noble-secp256k1.js") : null);

  // The Krux release key: SIGNER_PUBKEY in Krux's src/krux/metadata.py, the
  // key in keys/selfcustody.pem. tests/release.test.js checks both.
  var KRUX_KEY = "03339e883157e45891e61ca9df4cd3bb895ef32d475b8e793559ea10a36766689b";

  var MAX_ZIP = 256 * 1024 * 1024;
  var MAX_SUMS = 64 * 1024;
  var MAX_SIG = 128;
  var MAX_KFPKG = 16 * 1024 * 1024;
  var VERSION = "v[0-9]{1,4}\\.[0-9]{1,4}\\.[0-9]{1,4}";
  var ZIP_NAME = new RegExp("^krux-(" + VERSION + ")\\.zip$");
  var ZIP_FOLDER = new RegExp("^krux-(" + VERSION + ")/");

  async function sha256(bytes) {
    return new Uint8Array(await crypto.subtle.digest("SHA-256", bytes));
  }

  function hex(bytes) {
    var out = "";
    for (var i = 0; i < bytes.length; i++) out += (bytes[i] < 16 ? "0" : "") + bytes[i].toString(16);
    return out;
  }

  function fromHex(text) {
    var out = new Uint8Array(text.length / 2);
    for (var i = 0; i < out.length; i++) out[i] = parseInt(text.substr(i * 2, 2), 16);
    return out;
  }

  async function sha256Hex(bytes) {
    return hex(await sha256(bytes));
  }

  // Newest pinned release first.
  function versions() {
    return Object.keys(releases).sort(function (a, b) {
      var x = a.slice(1).split(".").map(Number), y = b.slice(1).split(".").map(Number);
      for (var i = 0; i < 3; i++) if (x[i] !== y[i]) return y[i] - x[i];
      return 0;
    });
  }

  function pinned(version, boardId) {
    var r = releases[version];
    return r && r.boards[boardId] ? r.boards[boardId] : null;
  }

  // A board's kboot.kfpkg, checked against the pin for that release and
  // board. Throws when it does not match: a pinned file is never "close".
  async function checkPinned(bytes, version, boardId) {
    var pin = pinned(version, boardId);
    if (!pin) throw kfpkg.FileError("This page has no firmware for that board in " + version + ".");
    var hash = await sha256Hex(bytes);
    if (bytes.length !== pin.size || hash !== pin.kfpkgSha256) {
      throw kfpkg.FileError("The firmware file does not match the official release. It was not used.");
    }
    return { verified: true, version: version, sha256: hash };
  }

  // ---- the offline copy: Krux's signature, checked here -------------------

  // An ECDSA signature as openssl writes it (DER), turned into the 64 bytes
  // r then s. Anything that is not exactly that shape is null: no extra
  // bytes, no long lengths, no negative or padded numbers.
  function derToCompact(der) {
    if (!(der instanceof Uint8Array) || der.length < 8 || der.length > 72) return null;
    if (der[0] !== 0x30 || der[1] !== der.length - 2) return null;
    var out = new Uint8Array(64), at = 2;
    for (var k = 0; k < 2; k++) {
      if (at + 2 > der.length || der[at] !== 0x02) return null;
      var len = der[at + 1];
      at += 2;
      if (len < 1 || len > 33 || at + len > der.length) return null;
      var num = der.subarray(at, at + len);
      if (num[0] & 0x80) return null;
      if (len > 1 && num[0] === 0 && !(num[1] & 0x80)) return null;
      if (len === 33) {
        if (num[0] !== 0) return null;
        num = num.subarray(1);
      }
      out.set(num, k * 32 + 32 - num.length);
      at += len;
    }
    return at === der.length ? out : null;
  }

  // Is der a signature by key over this 32 byte SHA-256? Krux signs the
  // hash itself (openssl pkeyutl), so it is not hashed again here.
  function verifyDigest(der, digest, key) {
    var sig = derToCompact(der);
    if (!sig || !(digest instanceof Uint8Array) || digest.length !== 32) return false;
    try {
      return noble.verify(sig, digest, fromHex(key), { prehash: false, lowS: false }) === true;
    } catch (e) {
      return false;
    }
  }

  function bad(message) { return kfpkg.FileError(message); }

  var FILES = "Choose Krux's zip, SHA256SUMS and SHA256SUMS.sig, all three at once. For a release before v26.09.0, choose the zip and its .zip.sig.";
  var NOT_SIGNED = "These files are not signed by Krux. Nothing was installed.";

  // The largest each kind of release file may be.
  var LIMITS = Object.freeze({ zip: MAX_ZIP, sums: MAX_SUMS, sumsSig: MAX_SIG, zipSig: MAX_SIG });

  // Which chosen file is which, by name only, so the page reads only these
  // and leaves any other chosen file unread. The names decide nothing
  // else: the version shown comes from inside the signed zip.
  function sortFiles(files) {
    var kinds = { zip: null, sums: null, sumsSig: null, zipSig: null };
    for (var i = 0; i < files.length; i++) {
      var name = String(files[i].name || "").replace(/ \(\d+\)(?=\.|$)/, "");
      var kind = /\.zip$/i.test(name) ? "zip"
        : /\.zip\.sig$/i.test(name) ? "zipSig"
        : /^SHA256SUMS\.sig$/i.test(name) ? "sumsSig"
        : /^SHA256SUMS(\.txt)?$/i.test(name) ? "sums"
        : null;
      if (!kind) continue;
      if (kinds[kind]) throw bad("Two files look like " + name + ". " + FILES);
      kinds[kind] = files[i];
    }
    if (!kinds.zip) throw bad(FILES);
    if (kinds.sums && !kinds.sumsSig) throw bad("SHA256SUMS.sig is missing. " + FILES);
    if (kinds.sumsSig && !kinds.sums) throw bad("SHA256SUMS is missing. " + FILES);
    if (!kinds.sums && !kinds.zipSig) throw bad("SHA256SUMS and SHA256SUMS.sig are missing. " + FILES);
    return kinds;
  }

  // A private copy, no larger than max: the bytes checked are the bytes
  // read later, whatever happens to the caller's copy.
  function own(file, max) {
    var b = file.bytes;
    if (!b || !(b.byteLength <= max)) throw bad(file.name + " is too large to be a Krux release file.");
    return b instanceof Uint8Array ? new Uint8Array(b) : new Uint8Array(b).slice();
  }

  // The name SHA256SUMS lists this hash under, if exactly one line lists
  // it, no name is listed twice and every line but empty ones is a hash,
  // a space and a name. tools/add_release.py reads it by the same rule.
  function listedName(sums, zipHash) {
    var text;
    try { text = new TextDecoder("utf-8", { fatal: true, ignoreBOM: true }).decode(sums); }
    catch (e) { return null; }
    var lines = text.split("\n"), names = Object.create(null), found = null, hits = 0;
    for (var i = 0; i < lines.length; i++) {
      if (lines[i] === "") continue;
      var m = /^([0-9a-f]{64}) [ *]([!-~]+)\r?$/.exec(lines[i]);
      if (!m) return null;
      if (names[m[2]]) return null;
      names[m[2]] = true;
      if (m[1] === zipHash) { hits++; found = m[2]; }
    }
    return hits === 1 ? found : null;
  }

  // The one krux-vX.Y.Z folder in the zip.
  function zipVersion(zip) {
    var seen = null;
    for (var i = 0; i < zip.names.length; i++) {
      var m = ZIP_FOLDER.exec(zip.names[i]);
      if (!m) continue;
      if (seen && seen !== m[1]) return null;
      seen = m[1];
    }
    return seen;
  }

  // files: [{ name, bytes }] as the user chose them. Resolves to
  //   { version, sha256, scheme, zip } once Krux's signature is good,
  // and throws a FileError otherwise. Two ways Krux has signed releases:
  //   v26.09.0 on: SHA256SUMS lists the zip, SHA256SUMS.sig signs SHA256SUMS
  //   before:      krux-vX.zip.sig signs the zip
  async function checkSignedWith(files, key) {
    if (!files || !files.length) throw bad(FILES);
    var kinds = sortFiles(files);
    var zipBytes = own(kinds.zip, MAX_ZIP);
    var zipDigest = await sha256(zipBytes);
    var zipHash = hex(zipDigest);
    var scheme, signedVersion = null;
    // Every signature chosen must be good, even one not needed.
    if (kinds.zipSig && !verifyDigest(own(kinds.zipSig, MAX_SIG), zipDigest, key)) throw bad(NOT_SIGNED);
    if (kinds.sums) {
      var sums = own(kinds.sums, MAX_SUMS);
      if (!verifyDigest(own(kinds.sumsSig, MAX_SIG), await sha256(sums), key)) throw bad(NOT_SIGNED);
      var name = listedName(sums, zipHash);
      var m = name && ZIP_NAME.exec(name);
      if (!m) throw bad("This zip is not the one listed in that SHA256SUMS. Nothing was installed.");
      signedVersion = m[1];
      scheme = "SHA256SUMS";
    } else {
      scheme = "zip.sig";
    }
    var zip = kfpkg.openZip(zipBytes);
    var version = zipVersion(zip);
    if (!version || (signedVersion && version !== signedVersion)) {
      throw bad("This is not a Krux release zip. Nothing was installed.");
    }
    return { version: version, sha256: zipHash, scheme: scheme, zip: zip };
  }

  function checkSigned(files) { return checkSignedWith(files, KRUX_KEY); }

  // A board's kboot.kfpkg from a zip checkSigned accepted. The zip's own
  // hash was signed, so what is inside it is Krux's.
  async function fromSignedZip(checked, boardId) {
    var name = "krux-" + checked.version + "/" + boardId + "/kboot.kfpkg";
    if (!checked.zip.has(name)) throw bad("Krux " + checked.version + " has no firmware for this board.");
    return checked.zip.read(name, MAX_KFPKG);
  }

  var api = { sha256Hex: sha256Hex, versions: versions, pinned: pinned, checkPinned: checkPinned,
    checkSigned: checkSigned, fromSignedZip: fromSignedZip, sortFiles: sortFiles, LIMITS: LIMITS,
    KRUX_KEY: KRUX_KEY };
  root.KruxRelease = Object.freeze(api);
  // The tests also get the parts, the key taken as an argument included;
  // the page does not.
  if (typeof module !== "undefined" && module.exports) {
    module.exports = Object.assign({ _checkSignedWith: checkSignedWith, _verifyDigest: verifyDigest, _derToCompact: derToCompact }, api);
  }
})(typeof globalThis !== "undefined" ? globalThis : this);
