// Flashing a Kendryte K210 board over Web Serial.
//
// This is a port of the flashing protocol in ktool.py, the tool Krux
// releases ship (selfcustody/ktool v0.1.1, commit 60dfd841). ktool is
// Copyright 2020 LoBo (https://github.com/loboris) and licensed under the
// Apache License, Version 2.0; this file is a derived work under the same
// licence. See THIRD_PARTY.md.
//
// On a flash that goes well this code sends the board exactly the bytes
// ktool sends, in the same order, with the same pauses and the same DTR/RTS
// steps. tests/isp.test.js holds it to that against a recording of ktool
// itself, for every board.
//
// Where it differs from ktool, on purpose, is in what happens when
// something goes wrong:
//   - a reply that says "not OK" is treated as a failure and retried
//     (ktool ignores it for flash writes);
//   - a retried piece of the loader goes to the same address
//     (ktool moves on to the next address);
//   - no answer from the board is never taken for a yes: the board is
//     asked to answer a greeting first, so that an answer arriving late
//     cannot be counted for a later piece (ktool's retry loop for this
//     never runs);
//   - the speed change falls back to 115200 when it fails in any way.
(function (root) {
  "use strict";

  var stub = root.KruxIspStub || (typeof require !== "undefined" ? require("./isp-stub.js") : null);

  var BASE_BAUD = 115200;
  var FLASH_SIZE = 16 * 1024 * 1024;
  // Where Krux keeps stored seed words and settings in the flash chip:
  // SPIFFS_ADDR in src/krux/firmware.py (selfcustody/krux develop 659df8d3).
  // Nothing this page installs may write there. No Krux package does.
  var STORED_DATA_START = 0xD00000;

  // ktool's numbers.
  var MAX_RETRY = 4;            // MAX_RETRY_TIMES
  var STUB_CHUNK = 1024;        // DATAFRAME_SIZE in install_flash_bootloader
  var SMALL_CHUNK = 4096;       // ISP_FLASH_SECTOR_SIZE
  var BIG_CHUNK = 65536;        // ISP_FLASH_DATA_FRAME_SIZE
  var BIG_FROM = 128 * 1024;    // files this size and up use BIG_CHUNK
  var GREETING_TRIES = 3;
  var MAX_PARTS = 16;
  // Replies are a few bytes, plus the odd line of debug text.
  var MAX_REPLY = 4096;
  var MAX_QUEUE = 64;
  var MIN_CHIP = 1024 * 1024;   // a reported flash size below this is not believed

  var OP = {
    ROM_NOP: 0xc2, ROM_MEMORY_WRITE: 0xc3, ROM_MEMORY_BOOT: 0xc5,
    DEBUG_INFO: 0xd1, NOP: 0xd2, FLASH_WRITE: 0xd4, BAUDRATE_SET: 0xd6,
    FLASH_INIT: 0xd7, FLASH_ID: 0xde,
  };
  var RET_DEFAULT = 0x00;
  var RET_OK = 0xe0;

  // The DTR/RTS steps, copied line for line from ktool. Each step is
  // [signal, value]; a number is a pause in milliseconds.
  var RESET = {
    goE: {
      // reset_to_isp_kd233
      toIsp: [["dtr", false], ["rts", false], 100, ["dtr", true], ["rts", false], 100, ["rts", true], ["dtr", false], 100],
      // reset_to_boot_maixgo
      toBoot: [["dtr", false], ["rts", false], 100, ["rts", false], ["dtr", true], 100, ["rts", false], ["dtr", false], 100],
      // Order that puts the lines back after the port is reopened without
      // passing through this board's reset combination (DTR on, RTS off).
      restore: ["dtr", "rts"],
    },
    dan: {
      // reset_to_isp_dan
      toIsp: [["dtr", false], ["rts", false], 100, ["dtr", false], ["rts", true], 100, ["rts", false], ["dtr", true], 100],
      // reset_to_boot_dan
      toBoot: [["dtr", false], ["rts", false], 100, ["dtr", false], ["rts", true], 100, ["rts", false], ["dtr", false], 100],
      // This board's reset combination is DTR off, RTS on.
      restore: ["rts", "dtr"],
    },
  };

  function FlashError(code, message) {
    var err = new Error(message);
    err.name = "FlashError";
    err.code = code;
    return err;
  }

  // ---- bytes -------------------------------------------------------------

  var CRC_TABLE = (function () {
    var table = new Uint32Array(256);
    for (var n = 0; n < 256; n++) {
      var c = n;
      for (var k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
      table[n] = c >>> 0;
    }
    return table;
  })();

  function crc32(bytes) {
    var c = 0xffffffff;
    for (var i = 0; i < bytes.length; i++) c = CRC_TABLE[(c ^ bytes[i]) & 0xff] ^ (c >>> 8);
    return (c ^ 0xffffffff) >>> 0;
  }

  function u32le(n) {
    return new Uint8Array([n & 0xff, (n >>> 8) & 0xff, (n >>> 16) & 0xff, (n >>> 24) & 0xff]);
  }

  function concat() {
    var total = 0, i;
    for (i = 0; i < arguments.length; i++) total += arguments[i].length;
    var out = new Uint8Array(total), at = 0;
    for (i = 0; i < arguments.length; i++) { out.set(arguments[i], at); at += arguments[i].length; }
    return out;
  }

  function slipEncode(payload) {
    var extra = 0, i;
    for (i = 0; i < payload.length; i++) if (payload[i] === 0xc0 || payload[i] === 0xdb) extra++;
    var out = new Uint8Array(payload.length + extra + 2), at = 0;
    out[at++] = 0xc0;
    for (i = 0; i < payload.length; i++) {
      var b = payload[i];
      if (b === 0xdb) { out[at++] = 0xdb; out[at++] = 0xdd; }
      else if (b === 0xc0) { out[at++] = 0xdb; out[at++] = 0xdc; }
      else out[at++] = b;
    }
    out[at] = 0xc0;
    return out;
  }

  // A request as the ROM and the loader expect it:
  // op (2 bytes), reserved (2), checksum (4) over everything after it.
  function request(op, body) {
    return slipEncode(concat(new Uint8Array([op, 0, 0, 0]), u32le(crc32(body)), body));
  }

  // The greetings and the flash id request are sent by ktool as fixed bytes.
  function bare(op) {
    var frame = new Uint8Array(15);
    frame[0] = 0xc0; frame[1] = op; frame[14] = 0xc0;
    return frame;
  }

  // Takes bytes as they arrive and gives back whole frames. Anything before
  // a frame start is skipped, as ktool's recv_one_return does.
  function FrameReader() {
    this.inFrame = false;
    this.escape = false;
    this.data = [];
  }
  FrameReader.prototype.feed = function (bytes) {
    var frames = [];
    for (var i = 0; i < bytes.length; i++) {
      var b = bytes[i];
      if (!this.inFrame) {
        if (b === 0xc0) { this.inFrame = true; this.escape = false; this.data = []; }
        continue;
      }
      if (b === 0xc0) {
        // An empty frame is two delimiters in a row: the end of something
        // we joined half way through. Stay in the frame that starts here.
        // A frame that ends in the middle of an escape was cut short: it
        // is dropped, and the frame that may start here is kept.
        if (this.data.length && !this.escape) { frames.push(new Uint8Array(this.data)); this.inFrame = false; }
        this.escape = false; this.data = [];
      } else if (this.escape) {
        this.escape = false;
        if (b === 0xdc) this.data.push(0xc0);
        else if (b === 0xdd) this.data.push(0xdb);
        else { this.inFrame = false; this.data = []; }   // broken escape: drop it
      } else if (b === 0xdb) {
        this.escape = true;
      } else {
        this.data.push(b);
      }
      // Nothing a board sends is this long: drop it and wait for a new start.
      if (this.data.length > MAX_REPLY) { this.inFrame = false; this.escape = false; this.data = []; }
    }
    return frames;
  };
  FrameReader.prototype.reset = function () { this.inFrame = false; this.escape = false; this.data = []; };

  // ---- the serial port ---------------------------------------------------

  // Wraps a Web Serial port (or anything with the same interface).
  function Link(port, opts) {
    this.port = port;
    this.sleep = opts.sleep;
    this.reader = null;
    this.writer = null;
    this.frames = [];
    this.waiter = null;
    this.parser = new FrameReader();
    this.lost = null;
    this.isOpen = false;
    this.baud = 0;
    this.signals = { dtr: null, rts: null };
  }

  Link.prototype.open = async function (baud) {
    try {
      await this.port.open({ baudRate: baud, dataBits: 8, stopBits: 1, parity: "none", flowControl: "none", bufferSize: 65536 });
    } catch (err) {
      throw FlashError("port-busy", "The port could not be opened: " + (err && err.message));
    }
    var writer = null, reader = null;
    try {
      writer = this.port.writable.getWriter();
      reader = this.port.readable.getReader();
    } catch (err) {
      // Do not leave the port open with nobody holding it.
      try { if (writer) writer.releaseLock(); } catch (e) { /* nothing held */ }
      try { await this.port.close(); } catch (e) { /* already gone */ }
      throw FlashError("port-busy", "The port could not be used: " + (err && err.message));
    }
    this.isOpen = true;
    this.baud = baud;
    this.lost = null;
    this.frames = [];
    this.parser.reset();
    this.writer = writer;
    this.reader = reader;
    this.pump = this._pump(this.reader);
  };

  Link.prototype._pump = async function (reader) {
    try {
      for (;;) {
        var got = await reader.read();
        if (got.done) break;
        var frames = this.parser.feed(got.value);
        for (var i = 0; i < frames.length; i++) this.frames.push(frames[i]);
        if (this.frames.length > MAX_QUEUE) this.frames.splice(0, this.frames.length - MAX_QUEUE);
        if (frames.length && this.waiter) this.waiter();
      }
    } catch (err) {
      if (this.reader === reader) this.lost = err || new Error("lost");
    }
    if (this.reader === reader && this.isOpen && !this.closing && !this.lost) this.lost = new Error("closed");
    if (this.waiter) this.waiter();
  };

  Link.prototype.close = async function () {
    if (!this.isOpen) return;
    this.closing = true;
    try { await this.reader.cancel(); } catch (e) { /* already gone */ }
    try { await this.pump; } catch (e) { /* already gone */ }
    try { this.reader.releaseLock(); } catch (e) { /* already gone */ }
    try { this.writer.releaseLock(); } catch (e) { /* already gone */ }
    try { await this.port.close(); } catch (e) { /* already gone */ }
    this.isOpen = false;
    this.closing = false;
    this.reader = null;
    this.writer = null;
  };

  // Close and open again at another speed, then put DTR and RTS back.
  Link.prototype.reopen = async function (baud, restoreOrder) {
    var keep = { dtr: this.signals.dtr, rts: this.signals.rts };
    await this.close();
    await this.open(baud);
    for (var i = 0; i < restoreOrder.length; i++) {
      var name = restoreOrder[i];
      if (keep[name] !== null) await this.set(name, keep[name]);
    }
  };

  Link.prototype.set = async function (name, value) {
    this.signals[name] = value;
    try {
      await this.port.setSignals(name === "dtr" ? { dataTerminalReady: value } : { requestToSend: value });
    } catch (err) {
      throw FlashError("disconnected", "The board stopped answering: " + (err && err.message));
    }
  };

  Link.prototype.run = async function (steps) {
    for (var i = 0; i < steps.length; i++) {
      if (typeof steps[i] === "number") await this.sleep(steps[i]);
      else await this.set(steps[i][0], steps[i][1]);
    }
  };

  Link.prototype.write = async function (bytes) {
    if (this.lost) throw FlashError("disconnected", "The board was unplugged.");
    try {
      await this.writer.write(bytes);
    } catch (err) {
      this.lost = err || new Error("lost");
      throw FlashError("disconnected", "The board was unplugged.");
    }
  };

  Link.prototype.drain = function () { this.frames = []; this.parser.reset(); };

  // The next frame, or null when none arrives in time.
  Link.prototype.read = async function (timeoutMs) {
    var self = this;
    var deadline = Date.now() + timeoutMs;
    for (;;) {
      if (this.frames.length) return this.frames.shift();
      if (this.lost) throw FlashError("disconnected", "The board was unplugged.");
      var left = deadline - Date.now();
      if (left <= 0) return null;
      await new Promise(function (resolve) {
        var timer = setTimeout(done, left);
        function done() { clearTimeout(timer); self.waiter = null; resolve(); }
        self.waiter = done;
      });
    }
  };

  // The reply to one request: the first frame that carries its op. Debug
  // text from the board and anything left over from earlier is skipped.
  Link.prototype.reply = async function (op, timeoutMs) {
    var deadline = Date.now() + timeoutMs;
    for (;;) {
      var frame = await this.read(Math.max(0, deadline - Date.now()));
      if (!frame) return null;
      if (frame.length >= 2 && frame[0] === op) return frame;
    }
  };

  // ---- the flasher -------------------------------------------------------

  // opts:
  //   sleep(ms)        defaults to a real pause
  //   log(text)        progress notes for the details panel
  //   timeouts         { rom, loader, write } in ms, mostly for tests
  function Flasher(port, opts) {
    opts = opts || {};
    this.sleep = opts.sleep || function (ms) { return new Promise(function (r) { setTimeout(r, ms); }); };
    this.log = opts.log || function () {};
    var t = opts.timeouts || {};
    // ktool waits 0.5 s for the ROM and 3 s for its loader.
    this.t = { rom: t.rom || 500, loader: t.loader || 3000, write: t.write };
    this.link = new Link(port, { sleep: this.sleep });
    this.owed = 0;             // greetings sent that have not been answered yet
  }

  Flasher.prototype._ok = function (frame) {
    return !!frame && (frame[1] === RET_OK);
  };

  function romOk(frame) { return !!frame && (frame[1] === RET_OK || frame[1] === RET_DEFAULT); }

  // Send one request and find out for certain whether the board did it.
  //
  // A reply names the kind of request it answers, not which one, and the
  // board answers in the order it was asked. So an answer that comes after
  // the wait ran out could be counted for the next request. To rule that
  // out, when the wait runs out the board is asked for a greeting: once
  // every greeting sent has been answered, every earlier answer has
  // arrived too, and the line is known to be clean. Only then is the
  // request counted as done (its last answer was a yes), sent again, or
  // given up on.
  //   o.frame, o.op, o.timeout, o.accept(frame)   the request
  //   o.syncOp, o.syncAccept(frame)               the greeting for this stage
  Flasher.prototype._confirm = async function (o) {
    var unsettled = false;      // an earlier send may still be answered
    for (var attempt = 0; attempt <= MAX_RETRY; attempt++) {
      // Nothing is owed an answer here, so whatever is still waiting to be
      // read (an answer the board sent twice, a late greeting) belongs to
      // nothing and must not be counted for this request.
      if (!unsettled) {
        // One turn of the event loop first, so that everything the browser
        // has already received is read and can be thrown away.
        await new Promise(function (next) { setTimeout(next, 0); });
        this.link.drain();
      }
      await this.link.write(o.frame);
      var first = (await this._listen(o, false)).last;
      if (first && !unsettled) {
        if (o.accept(first)) return true;
        continue;               // refused outright; nothing is outstanding
      }
      var heard = await this._settle(o);
      if (heard.quiet) { unsettled = true; continue; }
      unsettled = false;
      var last = heard.last || first;
      if (last && o.accept(last)) return true;
    }
    return false;
  };

  // Read answers until the wait runs out. Greeting answers are counted
  // wherever they turn up, so that one arriving while a piece is being
  // waited for is not lost.
  //   untilClean false: stop at the first answer to o.op
  //   untilClean true:  stop once no greeting is owed an answer
  // -> { quiet, last }  quiet: the wait ran out. last: the newest answer to
  //    o.op that was seen, or null. Only the newest is kept.
  Flasher.prototype._listen = async function (o, untilClean) {
    var deadline = Date.now() + o.timeout, last = null;
    for (;;) {
      var frame = await this.link.read(Math.max(0, deadline - Date.now()));
      if (!frame) return { quiet: true, last: last };
      if (frame.length < 2) continue;
      if (frame[0] === o.op) {
        last = frame;
        if (!untilClean) return { quiet: false, last: last };
      } else if (frame[0] === o.syncOp && o.syncAccept(frame) && this.owed > 0) {
        this.owed--;
        if (untilClean && this.owed === 0) return { quiet: false, last: last };
      }
    }
  };

  // Ask for a greeting and read until every greeting asked for has been
  // answered.
  Flasher.prototype._settle = async function (o) {
    await this.link.write(bare(o.syncOp));
    this.owed++;
    return this._listen(o, true);
  };

  // Reset into the ROM loader and wait for it to answer.
  Flasher.prototype._enterIsp = async function (style, tries) {
    for (var i = 0; i < tries; i++) {
      await this.link.run(RESET[style].toIsp);
      this.link.drain();
      await this.link.write(bare(OP.ROM_NOP));
      var frame = await this.link.reply(OP.ROM_NOP, this.t.rom);
      if (frame && (frame[1] === RET_OK || frame[1] === RET_DEFAULT)) return true;
    }
    return false;
  };

  // Let go of the reset and boot lines.
  Flasher.prototype._release = async function () {
    var failed = null;
    try { await this.link.set("dtr", false); } catch (err) { failed = err; }
    try { await this.link.set("rts", false); } catch (err) { failed = failed || err; }
    if (failed) throw failed;
  };

  Flasher.prototype._loadStub = async function () {
    var bytes = stub.bytes();
    var address = stub.address;
    for (var at = 0; at < bytes.length; at += STUB_CHUNK) {
      var chunk = bytes.subarray(at, at + STUB_CHUNK);
      var body = concat(u32le(address + at), u32le(chunk.length), chunk);
      var sent = await this._confirm({
        frame: request(OP.ROM_MEMORY_WRITE, body), op: OP.ROM_MEMORY_WRITE, timeout: this.t.loader,
        accept: romOk, syncOp: OP.ROM_NOP, syncAccept: romOk,
      });
      if (!sent) throw FlashError("loader-failed", "The board did not accept the loader program.");
    }
    // Start it. The ROM sends nothing back for this one.
    await this.link.write(request(OP.ROM_MEMORY_BOOT, concat(u32le(stub.address), u32le(0))));
    await this.sleep(100);
  };

  Flasher.prototype._greetLoader = async function () {
    for (var attempt = 0; attempt <= MAX_RETRY; attempt++) {
      if (attempt) await this.sleep(100);
      await this.link.write(bare(OP.NOP));
      var frame = await this.link.reply(OP.NOP, this.t.loader);
      if (this._ok(frame)) { this.link.drain(); return true; }
    }
    return false;
  };

  Flasher.prototype._initFlash = async function () {
    for (var attempt = 0; attempt <= MAX_RETRY; attempt++) {
      if (attempt) await this.sleep(100);
      await this.link.write(request(OP.FLASH_INIT, concat(u32le(0), u32le(0))));
      var frame = await this.link.reply(OP.FLASH_INIT, this.t.loader);
      if (this._ok(frame)) return;
    }
    throw FlashError("loader-failed", "The board's flash chip did not start.");
  };

  // ktool asks for the flash chip id and prints it. Kept so that the page
  // sends what ktool sends; the answer is only shown, never relied on.
  Flasher.prototype._flashId = async function () {
    await this.link.write(bare(OP.FLASH_ID));
    var frame = await this.link.reply(OP.FLASH_ID, this.t.loader);
    if (!frame || frame.length !== 27 || frame[1] !== RET_OK) return null;
    var hex = "";
    for (var i = 16; i < 19; i++) hex += (frame[i] < 16 ? "0" : "") + frame[i].toString(16);
    return { id: hex.toUpperCase(), sizeBytes: frame[18] < 31 ? Math.pow(2, frame[18]) : 0 };
  };

  // How long to wait for the board to confirm one piece: the time the
  // bytes take to cross the wire at this speed, plus time to program them.
  Flasher.prototype._writeTimeout = function (frameLength) {
    if (this.t.write) return this.t.write;
    return Math.ceil(frameLength * 10 * 1000 / this.link.baud * 1.5) + 5000;
  };

  // One file to one flash address, the way ktool's flash_firmware does it.
  Flasher.prototype._writeFile = async function (part, onPiece) {
    var data = part.data;
    if (part.sha256Prefix) {
      // header byte (no encryption), length, the file, then SHA-256 of all three
      var head = concat(new Uint8Array([0]), u32le(data.length), data);
      var digest = new Uint8Array(await crypto.subtle.digest("SHA-256", head));
      data = concat(head, digest);
    }
    var chunkSize = data.length < BIG_FROM ? SMALL_CHUNK : BIG_CHUNK;
    var count = Math.ceil(data.length / chunkSize);
    for (var n = 0; n < count; n++) {
      var chunk = new Uint8Array(chunkSize);          // zero padded to full size
      chunk.set(data.subarray(n * chunkSize, (n + 1) * chunkSize));
      var address = part.address + n * chunkSize;
      var frame = request(OP.FLASH_WRITE, concat(u32le(address), u32le(chunk.length), chunk));
      var done = await this._confirm({
        frame: frame, op: OP.FLASH_WRITE, timeout: this._writeTimeout(frame.length),
        accept: this._ok, syncOp: OP.NOP, syncAccept: this._ok,
      });
      if (!done) throw FlashError("write-failed", "The board did not confirm a write at 0x" + address.toString(16) + ".");
      onPiece(Math.min(data.length, (n + 1) * chunkSize) - n * chunkSize);
    }
  };

  // Bytes that go over the wire for one part, for the progress bar.
  function wireLength(part) {
    return part.data.length + (part.sha256Prefix ? 37 : 0);
  }

  // What `parts` would write, checked before the port is touched: each
  // part's flash range, padded to whole pieces the way it is sent. Throws
  // when anything about the list is not exactly as it should be.
  //   -> [{ name, start, end }] in the order given
  function layout(parts) {
    if (!Array.isArray(parts) || !parts.length || parts.length > MAX_PARTS) {
      throw FlashError("bad-file", "There is nothing to write, or too much.");
    }
    parts.forEach(function (p) {
      if (!p || typeof p !== "object") throw FlashError("bad-file", "A part of the firmware is not valid.");
    });
    var ranges = parts.map(function (p) {
      if (!p || !(p.data instanceof Uint8Array) || !p.data.length || typeof p.sha256Prefix !== "boolean") {
        throw FlashError("bad-file", "A part of the firmware is not valid.");
      }
      var wire = wireLength(p);
      var chunk = wire < BIG_FROM ? SMALL_CHUNK : BIG_CHUNK;
      var end = p.address + Math.ceil(wire / chunk) * chunk;
      if (!Number.isSafeInteger(p.address) || p.address < 0 || p.address % chunk !== 0 || end > FLASH_SIZE) {
        throw FlashError("bad-file", p.name + " does not fit the flash chip.");
      }
      if (end > STORED_DATA_START) {
        throw FlashError("bad-file", p.name + " would be written over the place where Krux keeps stored seed words and settings.");
      }
      return { name: p.name, start: p.address, end: end };
    });
    for (var a = 0; a < ranges.length; a++) {
      for (var b = a + 1; b < ranges.length; b++) {
        if (ranges[a].start < ranges[b].end && ranges[b].start < ranges[a].end) {
          throw FlashError("bad-file", ranges[a].name + " and " + ranges[b].name + " would be written over each other.");
        }
      }
    }
    return ranges;
  }

  // A copy of `parts` that nobody else holds, checked: what is written is
  // this copy and nothing else, so a list that changes after the check
  // changes nothing.
  //   -> { parts, top }  top: one past the last flash address written
  function plan(parts) {
    if (!Array.isArray(parts) || !parts.length || parts.length > MAX_PARTS) {
      throw FlashError("bad-file", "There is nothing to write, or too much.");
    }
    var own = [], held = 0;
    for (var i = 0; i < parts.length; i++) {
      var p = parts[i];
      if (!p || typeof p !== "object" || !(p.data instanceof Uint8Array)) {
        throw FlashError("bad-file", "A part of the firmware is not valid.");
      }
      // Never copy more than one chip's worth, whatever the list holds.
      held += p.data.length;
      if (held > FLASH_SIZE) throw FlashError("bad-file", "The firmware is larger than the flash chip.");
      // new Uint8Array copies the bytes for every kind of byte array.
      own.push(Object.freeze({ name: String(p.name), address: p.address, sha256Prefix: p.sha256Prefix, data: new Uint8Array(p.data) }));
    }
    Object.freeze(own);
    var top = 0;
    layout(own).forEach(function (r) { if (r.end > top) top = r.end; });
    return { parts: own, top: top };
  }

  // Flash `parts` ([{ name, address, sha256Prefix, data }], in order) to a
  // board of the given reset `style`.
  //   job.baud        the speed to try; 115200 or nothing means no change
  //   job.onProgress  ({ part, sent, total }) after every piece
  //   job.onStage     (name) "connect" | "loader" | "speed" | "write" | "restart"
  // -> { baud, fellBack, flashId }
  Flasher.prototype.flash = async function (job) {
    var self = this;
    var style = job.style;
    var want = job.baud && job.baud !== BASE_BAUD ? job.baud : 0;
    var onStage = job.onStage || function () {};
    var onProgress = job.onProgress || function () {};
    var fellBack = false;
    var total = 0, sent = 0, i;

    if (!RESET[style]) throw FlashError("bad-file", "Unknown kind of board.");
    var planned = plan(job.parts), parts = planned.parts;
    for (i = 0; i < parts.length; i++) total += wireLength(parts[i]);

    async function start() {
      self.owed = 0;
      onStage("connect");
      if (!(await self._enterIsp(style, GREETING_TRIES))) {
        var other = style === "goE" ? "dan" : "goE";
        var isOther = await self._enterIsp(other, 1);
        if (isOther) await self.link.run(RESET[other].toBoot);
        else await self._release();
        throw FlashError(isOther ? "wrong-board" : "no-answer",
          isOther ? "This board answers like a different kind of board." : "The board did not answer.");
      }
      onStage("loader");
      await self._loadStub();
      if (!(await self._greetLoader())) throw FlashError("loader-failed", "The loader program did not start.");
    }

    await this.link.open(BASE_BAUD);
    try {
      await start();

      if (want) {
        onStage("speed");
        var fast = false, why = null;
        try {
          await this.link.write(request(OP.BAUDRATE_SET, concat(u32le(0), u32le(4), u32le(want))));
          await this.sleep(50);
          await this.link.reopen(want, RESET[style].restore);
          fast = await this._greetLoader();
        } catch (err) {
          why = err;            // the browser or the driver refused the speed
        }
        if (!fast) {
          // The speed change did not work. Nothing has been written yet,
          // so go back in at the normal speed and carry on.
          this.log("no answer at " + want + ", going back to " + BASE_BAUD);
          fellBack = true;
          await this.link.close();
          try { await this.link.open(BASE_BAUD); } catch (err) { throw why || err; }
          await start();
        }
      }

      await this._initFlash();
      var flashId = await this._flashId();
      // A chip that says it is smaller than what is to be written is not
      // written at all. Every Krux board has 16 MB; a size under 1 MB is
      // taken as an answer that was not understood, as before.
      if (flashId && flashId.sizeBytes >= MIN_CHIP && planned.top > flashId.sizeBytes) {
        throw FlashError("chip-too-small", "The board's flash chip is too small for this firmware.");
      }

      onStage("write");
      for (i = 0; i < parts.length; i++) {
        var part = parts[i];
        await this._writeFile(part, function (n) {
          sent += n;
          onProgress({ part: part.name, sent: sent, total: total });
        });
      }

      onStage("restart");
      await this.link.run(RESET[style].toBoot);
      return { baud: this.link.baud, fellBack: fellBack, flashId: flashId };
    } catch (err) {
      // Do not leave the board held by the reset lines.
      try { await this._release(); } catch (e) { /* the port is gone */ }
      throw err;
    } finally {
      await this.link.close();
    }
  };

  var api = {
    Flasher: Flasher,
    FlashError: FlashError,
    BASE_BAUD: BASE_BAUD,
    FLASH_SIZE: FLASH_SIZE,
    STORED_DATA_START: STORED_DATA_START,
    layout: layout,
    plan: plan,
    // exported for the tests
    _crc32: crc32, _slipEncode: slipEncode, _FrameReader: FrameReader, _RESET: RESET,
  };
  root.K210 = api;
  if (typeof module !== "undefined" && module.exports) module.exports = api;
})(typeof globalThis !== "undefined" ? globalThis : this);
