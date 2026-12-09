// Deciding whether a firmware file is an official Krux release.
//
// The page pins SHA-256 hashes (src/releases.js). tools/add_release.py
// writes them only after it has verified the release's SHA256SUMS.sig with
// the Krux release key, the way krux-installer pins hashes when it is
// built. Here a file either matches a pinned hash or it is not used.
(function (root) {
  "use strict";

  var releases = root.KruxReleases || (typeof require !== "undefined" ? require("./releases.js") : {});
  var kfpkg = root.KruxKfpkg || (typeof require !== "undefined" ? require("./kfpkg.js") : null);

  async function sha256Hex(bytes) {
    var digest = new Uint8Array(await crypto.subtle.digest("SHA-256", bytes));
    var hex = "";
    for (var i = 0; i < digest.length; i++) hex += (digest[i] < 16 ? "0" : "") + digest[i].toString(16);
    return hex;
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

  // Krux's own release zip, as the user downloaded it from Krux's release
  // page. Krux signs SHA256SUMS, which lists this zip's SHA-256, so the
  // zip is used only if its hash is the one pinned for the newest release.
  // The board files are then read out of it and each checked again by
  // checkPinned.
  var MAX_ZIP = 256 * 1024 * 1024;
  function notKruxZip() {
    var version = versions()[0] || "";
    return kfpkg.FileError("This is not the official Krux " + version + " zip (krux-" + version + ".zip). It was not used.");
  }
  async function checkKruxZip(bytes) {
    var version = versions()[0];
    if (!version) throw kfpkg.FileError("This page has no Krux release to compare the zip with.");
    var want = releases[version].zipSha256;
    var notKrux = notKruxZip();
    // Too large to be Krux's zip: refused before anything is copied.
    if (!bytes || !(bytes.byteLength <= MAX_ZIP)) throw notKrux;
    // A private copy: the bytes that were hashed are the bytes read later.
    bytes = bytes instanceof Uint8Array ? new Uint8Array(bytes) : new Uint8Array(bytes).slice();
    var hash = await sha256Hex(bytes);
    if (!want || hash !== want) throw notKrux;
    return { version: version, sha256: hash, zip: kfpkg.openZip(bytes) };
  }

  // A board's kboot.kfpkg, read from a zip checkKruxZip accepted.
  async function fromKruxZip(checked, boardId) {
    var pin = pinned(checked.version, boardId);
    if (!pin) throw kfpkg.FileError("This page has no firmware for that board in " + checked.version + ".");
    var bytes = await checked.zip.read("krux-" + checked.version + "/" + boardId + "/kboot.kfpkg", pin.size);
    await checkPinned(bytes, checked.version, boardId);
    return bytes;
  }

  var api = { sha256Hex: sha256Hex, versions: versions, pinned: pinned, checkPinned: checkPinned,
    checkKruxZip: checkKruxZip, fromKruxZip: fromKruxZip, MAX_ZIP: MAX_ZIP, notKruxZip: notKruxZip };
  root.KruxRelease = api;
  if (typeof module !== "undefined" && module.exports) module.exports = api;
})(typeof globalThis !== "undefined" ? globalThis : this);
