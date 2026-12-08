"use strict";

// An install may start only for the board the firmware was read for, and
// only with firmware that matched a fingerprint built into the page.

const test = require("node:test");
const assert = require("node:assert/strict");

const Job = require("../src/job.js");

const dock = { id: "maixpy_dock", name: "Maix Dock", style: "dan" };
const tzt = { id: "maixpy_tzt", name: "TZT CanMV", style: "dan" };
const part = { name: "firmware.bin", address: 0x80000, sha256Prefix: true, data: new Uint8Array(10) };
const official = { boardId: "maixpy_dock", verified: true, version: "v26.11.0", sha256: "aa", parts: [part] };

test("official firmware for the chosen board starts", () => {
  const job = Job.make({ board: dock, fw: official, busy: false });
  assert.deepEqual(job.board, dock);
  assert.deepEqual(job.fw.parts, official.parts);
  assert.equal(job.fw.verified, true);
  assert.equal(job.fw.version, "v26.11.0");
  assert.equal(Job.allowed({ board: dock, fw: official, busy: false }), true);
});

test("nothing but official firmware ever starts", () => {
  for (const fw of [
    { ...official, verified: false },
    { ...official, verified: "true" },
    { ...official, verified: 1 },
    { ...official, verified: undefined },
    { ...official, version: null },
  ]) {
    // No tick, word or flag turns another file into one that installs.
    for (const extra of [{}, { ack: true }, { consent: "ticked" }]) {
      assert.equal(Job.make({ board: dock, fw, busy: false, ...extra }), null);
      assert.equal(Job.allowed({ board: dock, fw, busy: false, ...extra }), false);
    }
  }
});

test("firmware read for one board never starts on another", () => {
  assert.equal(Job.make({ board: tzt, fw: official, busy: false }), null);
  assert.equal(Job.make({ board: dock, fw: { ...official, boardId: undefined }, busy: false }), null);
  assert.equal(Job.allowed({ board: tzt, fw: official, busy: false }), false);
});

test("nothing starts while the firmware is still being read, or with nothing to write", () => {
  assert.equal(Job.make({ board: dock, fw: official, busy: true }), null);
  assert.equal(Job.make({ board: dock, fw: null, busy: false }), null);
  assert.equal(Job.make({ board: null, fw: official, busy: false }), null);
  assert.equal(Job.make({ board: dock, fw: { ...official, parts: [] }, busy: false }), null);
  assert.equal(Job.make({ board: dock, fw: { ...official, parts: [{ ...part, data: [1, 2] }] }, busy: false }), null);
  assert.equal(Job.make(null), null);
  assert.equal(Job.allowed(null), false);
  // A list with a hole in it: both say no, neither throws.
  const holes = [part, , part];                       // eslint-disable-line no-sparse-arrays
  assert.equal(Job.allowed({ board: dock, fw: { ...official, parts: holes }, busy: false }), false);
  assert.equal(Job.make({ board: dock, fw: { ...official, parts: holes }, busy: false }), null);
});

test("a job holds its own copies of the board, the parts and the bytes", () => {
  // Both kinds of byte array: a Buffer's slice() would share its memory.
  for (const bytes of [new Uint8Array(10).fill(3), Buffer.alloc(10, 3)]) {
    const mine = { name: "firmware.bin", address: 0x80000, sha256Prefix: true, data: bytes };
    const fw = { ...official, parts: [mine] };
    const board = { ...dock, usb: { vid: 0x1a86, pid: 0x7523 } };
    const job = Job.make({ board, fw, busy: false });
    mine.address = 0xD00000;
    bytes.fill(9);
    fw.parts.push({ ...mine });
    fw.parts[0] = null;
    fw.verified = false;
    board.style = "goE";
    board.usb.pid = 1;
    assert.equal(job.fw.parts.length, 1);
    assert.equal(job.fw.parts[0].address, 0x80000);
    assert.deepEqual([...job.fw.parts[0].data], Array(10).fill(3));
    assert.equal(job.fw.verified, true);
    assert.equal(job.board.style, "dan");
    assert.equal(job.board.usb.pid, 0x7523);
    assert.throws(() => { job.fw.parts.push(mine); }, TypeError);
    assert.throws(() => { job.fw.parts[0].address = 0; }, TypeError);
    assert.throws(() => { job.board.style = "goE"; }, TypeError);
    assert.throws(() => { job.board = tzt; }, TypeError);
    assert.throws(() => { job.fw = official; }, TypeError);
  }
});

test("an install set up on one kind of USB device does not move to another kind", () => {
  const ch340 = { vid: 0x1a86, pid: 0x7523 }, ch9102 = { vid: 0x1a86, pid: 0x55d3 }, ftdi = { vid: 0x0403, pid: 0x6010 };
  const board = { ...dock, usb: ch340 };
  // Set up on the board's own kind of port.
  const job = Job.make({ board, fw: official, busy: false, usb: ch340 });
  assert.equal(Job.portFits(job, { ...ch340 }), true);
  assert.equal(Job.portFits(job, ch9102), false);       // a TZT CanMV, say
  assert.equal(Job.portFits(job, ftdi), false);
  // Set up through "show all boards" on a port of another kind: that kind
  // and the board's own kind both stay allowed, nothing else.
  const odd = Job.make({ board, fw: official, busy: false, usb: ftdi });
  assert.equal(Job.portFits(odd, ftdi), true);
  assert.equal(Job.portFits(odd, ch340), true);
  assert.equal(Job.portFits(odd, ch9102), false);
  assert.equal(Job.portFits(odd, null), false);
  assert.equal(Job.portFits(null, ch340), false);
  // Two ports that name no USB device are not "the same kind".
  const blind = Job.make({ board: dock, fw: official, busy: false, usb: { vid: 0, pid: 0 } });
  assert.equal(Job.portFits(blind, { vid: 0, pid: 0 }), false);
  // Nor are two that give a maker and no product.
  const half = Job.make({ board: dock, fw: official, busy: false, usb: { vid: 0x1a86, pid: 0 } });
  assert.equal(Job.portFits(half, { vid: 0x1a86, pid: 0 }), false);
});
