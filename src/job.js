// One install: the board and the exact firmware that go with it, fixed at
// the moment Install is pressed.
//
// Everything that happens after that (the write, a retry, picking another
// port, the "what was checked" panel) uses this one object and nothing
// else, so that what is installed and what is reported can never be two
// different things. Only firmware that matched a fingerprint built into
// the page makes a job: the page installs nothing else.
(function (root) {
  "use strict";

  // sel: { board, fw, busy, usb }
  //   fw:  { boardId, verified, version, sha256, parts }
  //   usb: { vid, pid } of the port the install is set up on, if known
  // -> a frozen job, or null when an install may not start.
  //
  // The job holds its own copies of the board, the list of parts and the
  // bytes, so nothing that changes on the page afterwards reaches it.
  function make(sel) {
    if (!allowed(sel)) return null;
    var board = sel.board, fw = sel.fw;
    var parts = [];
    for (var i = 0; i < fw.parts.length; i++) {
      var p = fw.parts[i];
      // new Uint8Array copies the bytes for every kind of byte array.
      parts.push(Object.freeze({ name: String(p.name), address: p.address, sha256Prefix: p.sha256Prefix, data: new Uint8Array(p.data) }));
    }
    var own = {};
    Object.keys(board).forEach(function (k) {
      var v = board[k];
      own[k] = v && typeof v === "object" ? Object.freeze(Object.assign({}, v)) : v;
    });
    var usb = sel.usb ? Object.freeze({ vid: sel.usb.vid | 0, pid: sel.usb.pid | 0 }) : null;
    return Object.freeze({
      board: Object.freeze(own),
      fw: Object.freeze({
        boardId: fw.boardId, verified: true, version: fw.version, sha256: fw.sha256, parts: Object.freeze(parts),
      }),
      usb: usb,
    });
  }

  // May an install start? The same answer make() gives, without copying
  // anything, for the screen that shows the Install button.
  function allowed(sel) {
    var board = sel && sel.board, fw = sel && sel.fw;
    if (!board || !fw || sel.busy) return false;
    if (fw.boardId !== board.id) return false;              // read for another board
    if (fw.verified !== true || typeof fw.version !== "string") return false;   // official firmware only
    if (!Array.isArray(fw.parts) || !fw.parts.length || fw.parts.length > 16) return false;
    for (var i = 0; i < fw.parts.length; i++) {            // every slot, holes included
      if (!fw.parts[i] || !(fw.parts[i].data instanceof Uint8Array)) return false;
    }
    return true;
  }

  // May this job be run on another port? Only when the port is the same
  // kind of USB device as the one the install was set up on, or the kind
  // the job's board has. Anything else is some other device.
  //   usb: { vid, pid } of the port just picked
  function portFits(job, usb) {
    if (!job || !usb || !usb.vid || !usb.pid) return false;   // a port that does not name its USB device never fits
    if (job.usb && job.usb.vid === usb.vid && job.usb.pid === usb.pid) return true;
    var kind = job.board.usb;
    return !!kind && kind.vid === usb.vid && kind.pid === usb.pid;
  }

  var api = { make: make, allowed: allowed, portFits: portFits };
  root.KruxJob = api;
  if (typeof module !== "undefined" && module.exports) module.exports = api;
})(typeof globalThis !== "undefined" ? globalThis : this);
