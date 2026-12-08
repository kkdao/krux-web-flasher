// A scripted K210 board behind the Web Serial port interface, for tests and
// for looking at the page without a board.
//
// It models what matters to the flasher: the reset and boot lines, the ROM
// loader, ktool's second stage loader, the flash chip, and the ways a real
// board goes wrong (no answer, a refused write, a pulled cable, a board that
// restarts when the port is reopened).
//
// It runs under node (the tests) and in a browser (the demo build), so it
// uses nothing that only one of them has.
(function (root) {
"use strict";

const inNode = typeof module !== "undefined" && module.exports;
const stub = inNode ? require("../src/isp-stub.js") : root.KruxIspStub;
const nodeHash = inNode ? require("node:crypto").createHash : null;

function hex(bytes) {
  let out = "";
  for (let i = 0; i < bytes.length; i++) out += (bytes[i] < 16 ? "0" : "") + bytes[i].toString(16);
  return out;
}

const OK = 0xe0, BAD_CHECKSUM = 0xe2;
const FLASH_SIZE = 16 * 1024 * 1024;

// Which DTR/RTS combination holds the chip in reset, and which one selects
// the ROM loader when reset is let go.
const WIRING = {
  goE: { reset: [true, false], isp: [false, true] },
  dan: { reset: [false, true], isp: [true, false] },
};

function crc32(bytes) {
  let c = 0xffffffff;
  for (let i = 0; i < bytes.length; i++) {
    c ^= bytes[i];
    for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
  }
  return (c ^ 0xffffffff) >>> 0;
}

function slip(payload) {
  const out = [0xc0];
  for (const b of payload) {
    if (b === 0xdb) out.push(0xdb, 0xdd);
    else if (b === 0xc0) out.push(0xdb, 0xdc);
    else out.push(b);
  }
  out.push(0xc0);
  return Uint8Array.from(out);
}

function unslip(frame) {
  if (frame[0] !== 0xc0 || frame[frame.length - 1] !== 0xc0) throw new Error("the host sent something that is not one frame");
  const out = [];
  for (let i = 1; i < frame.length - 1; i++) {
    const b = frame[i];
    if (b === 0xc0) throw new Error("the host sent more than one frame in one write");
    if (b === 0xdb) { out.push(frame[++i] === 0xdc ? 0xc0 : 0xdb); } else out.push(b);
  }
  return Uint8Array.from(out);
}

class FakeK210 {
  // opts:
  //   style            "goE" | "dan": how the board is wired
  //   dead             never answers anything
  //   resetOnOpen      the board restarts each time the port is opened again
  //   failWrites       this many flash writes are answered "bad checksum"
  //   failStubWrites   this many loader pieces are answered "bad checksum"
  //   unplugAfter      the cable is pulled after this many flash writes
  //   holdReplyAt      the first write to this flash address is done, but its
  //                    answer only comes out just before the next answer
  //   dropWriteAt      the first write to this flash address is lost on the way
  //   dropAlways       ...and so is every later one
  //   dropStubAt       the first loader piece for this memory address is lost
  //   deafToGreeting   the loader stops answering greetings once writing starts
  //   holdGreetingOnce the first greeting after writing starts is answered late,
  //                    just before the next answer
  constructor(opts = {}) {
    this.opts = { style: "goE", ...opts };
    this.wiring = WIRING[this.opts.style];
    this.dtr = false; this.rts = false;
    this.mode = "app";
    this.pendingBoot = false;
    this.baud = 115200;
    this.memory = new Map();
    this.flash = new Uint8Array(FLASH_SIZE).fill(0xff);
    this.flashWrites = [];
    this.memoryWrites = 0;
    this.stubStarted = false;
    this.opens = 0;
    this.unplugged = false;
    this.send = () => {};
    this.lose = () => {};
  }

  _is(combo) { return this.dtr === combo[0] && this.rts === combo[1]; }

  signal(name, value) {
    const wasReset = this._is(this.wiring.reset);
    this[name] = value;
    if (wasReset && !this._is(this.wiring.reset)) this.pendingBoot = true;
  }

  // The chip looks at its boot pin a moment after reset is let go.
  settle() {
    if (!this.pendingBoot || this._is(this.wiring.reset)) return;
    this.pendingBoot = false;
    this.mode = this._is(this.wiring.isp) ? "rom" : "app";
    this.baud = 115200;
    this.memory.clear();
  }

  opened() {
    this.opens++;
    if (this.opens > 1 && this.opts.resetOnOpen) { this.mode = "app"; this.baud = 115200; this.pendingBoot = false; }
  }

  receive(bytes, hostBaud) {
    this.settle();
    if (this.opts.dead || this.unplugged || this._is(this.wiring.reset)) return;
    if (hostBaud !== this.baud || this.mode === "app") return;   // noise to the chip
    const frame = unslip(bytes);
    const op = frame[0];
    const view = new DataView(frame.buffer, frame.byteOffset, frame.byteLength);
    const reply = (code, extra = []) => {
      if (this.held) { const held = this.held; this.held = null; held.forEach((frame) => this.send(frame)); }
      this.send(slip(Uint8Array.from([op, code, ...extra])));
    };
    const body = frame.subarray(8);
    const checksumOk = () => crc32(body) === view.getUint32(4, true);

    if (this.mode === "rom") {
      if (op === 0xc2) return reply(OK);
      if (op === 0xc3) {
        if (!checksumOk()) return reply(BAD_CHECKSUM);
        if (this.opts.failStubWrites > 0) { this.opts.failStubWrites--; return reply(BAD_CHECKSUM); }
        const address = view.getUint32(8, true), length = view.getUint32(12, true);
        if (this.opts.dropStubAt === address) { this.opts.dropStubAt = null; return; }
        this.memory.set(address, frame.slice(16, 16 + length));
        this.memoryWrites++;
        return reply(OK);
      }
      if (op === 0xc5) {
        const entry = view.getUint32(8, true);
        this.stubStarted = entry === stub.address && this.loadedStubIsWhole();
        this.mode = this.stubStarted ? "loader" : "crashed";
        return;
      }
      return;
    }

    if (this.mode === "loader") {
      if (op === 0xd2) {
        if (this.opts.deafToGreeting && this.flashWrites.length) return;
        if (this.opts.holdGreetingOnce && this.flashWrites.length) {
          this.opts.holdGreetingOnce = false;
          (this.held = this.held || []).push(slip(Uint8Array.from([op, OK])));
          return;
        }
        return reply(OK);
      }
      if (op === 0xd6) { this.baud = view.getUint32(16, true); return; }
      if (op === 0xd7) return reply(OK);
      if (op === 0xde) return reply(OK, [...new Uint8Array(14), ...(this.opts.chipId || [0xef, 0x40, 0x18]), ...new Uint8Array(8)]);
      if (op === 0xd4) {
        if (!checksumOk()) return reply(BAD_CHECKSUM);
        if (this.opts.failWrites > 0) { this.opts.failWrites--; return reply(BAD_CHECKSUM); }
        const address = view.getUint32(8, true), length = view.getUint32(12, true);
        if (this.opts.dropWriteAt === address) {
          if (!this.opts.dropAlways) this.opts.dropWriteAt = null;
          return;
        }
        this.flash.set(frame.subarray(16, 16 + length), address);
        this.flashWrites.push({ address, length });
        if (this.opts.unplugAfter && this.flashWrites.length >= this.opts.unplugAfter) {
          this.unplugged = true;
          this.lose();
          return;
        }
        if (this.opts.answerTwiceAt === address) {
          this.opts.answerTwiceAt = null;
          reply(OK);
          return reply(OK);
        }
        if (this.opts.holdReplyAt === address) {
          this.opts.holdReplyAt = null;
          (this.held = this.held || []).push(slip(Uint8Array.from([op, OK])));
          return;
        }
        return reply(OK);
      }
    }
  }

  loadedStubIsWhole() {
    const want = stub.bytes();
    const got = new Uint8Array(want.length);
    for (const [address, data] of this.memory) {
      const at = address - stub.address;
      if (at < 0 || at + data.length > want.length) return false;
      got.set(data, at);
    }
    for (let i = 0; i < want.length; i++) if (got[i] !== want[i]) return false;
    return true;
  }
}

// The Web Serial SerialPort interface over a FakeK210. `events` is the
// record the tests compare with what ktool did.
class FakePort {
  constructor(opts = {}) {
    this.dev = new FakeK210(opts);
    this.usb = opts.usb || { usbVendorId: 0x0403, usbProductId: 0x6001 };
    this.events = [];
    this.isOpen = false;
    this.failOpen = !!opts.failOpen;
    this.refuseBaud = opts.refuseBaud || 0;     // the driver will not open at this speed
    this.refuseSpeedCommand = !!opts.refuseSpeedCommand;
    this.pace = opts.pace || 0;      // 0: no waiting (tests). 1: real cable speed. 4: four times faster.
  }

  getInfo() { return this.usb; }

  async open({ baudRate }) {
    if (this.failOpen || baudRate === this.refuseBaud) throw new Error("Failed to open serial port.");
    if (this.isOpen) throw new Error("The port is already open.");
    this.isOpen = true;
    this.baudRate = baudRate;
    this.events.push(["open", baudRate]);
    this.dev.opened();
    const dev = this.dev;
    let controller;
    this.readable = new ReadableStream({ start(c) { controller = c; } });
    dev.send = (bytes) => { try { controller.enqueue(bytes); } catch (e) { /* closed */ } };
    dev.lose = () => { try { controller.error(new Error("The device has been lost.")); } catch (e) { /* closed */ } };
    const port = this;
    this.writable = new WritableStream({
      write(chunk) {
        if (dev.unplugged) throw new Error("The device has been lost.");
        const bytes = Uint8Array.from(chunk);
        // The driver refuses the command that changes the speed, once.
        if (port.refuseSpeedCommand && bytes[1] === 0xd6) { port.refuseSpeedCommand = false; throw new Error("write failed"); }
        port.events.push(["write", bytes.length, nodeHash ? nodeHash("sha256").update(bytes).digest("hex") : "",
          hex(bytes.subarray(0, 24))]);
        // The demo paces writes the way a real cable would: ten bit times a byte.
        if (port.pace) return new Promise((done) => setTimeout(() => { dev.receive(bytes, port.baudRate); done(); },
          bytes.length * 10000 / port.baudRate / port.pace));
        dev.receive(bytes, port.baudRate);
      },
    });
  }

  async close() {
    this.isOpen = false;
    this.events.push(["close"]);
  }

  async setSignals(signals) {
    if (this.dev.unplugged) throw new Error("The device has been lost.");
    if ("dataTerminalReady" in signals) { this.events.push(["dtr", signals.dataTerminalReady]); this.dev.signal("dtr", signals.dataTerminalReady); }
    if ("requestToSend" in signals) { this.events.push(["rts", signals.requestToSend]); this.dev.signal("rts", signals.requestToSend); }
  }

  // A pause that is recorded instead of waited for.
  sleeper() {
    return async (ms) => { this.events.push(["sleep", ms]); this.dev.settle(); };
  }
}

const api = { FakePort, FakeK210, FLASH_SIZE };
root.KruxFake = api;
if (inNode) module.exports = api;
})(typeof globalThis !== "undefined" ? globalThis : this);
