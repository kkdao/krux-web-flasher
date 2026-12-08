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

  var api = { sha256Hex: sha256Hex, versions: versions, pinned: pinned, checkPinned: checkPinned };
  root.KruxRelease = api;
  if (typeof module !== "undefined" && module.exports) module.exports = api;
})(typeof globalThis !== "undefined" ? globalThis : this);
