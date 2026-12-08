"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const { createHash } = require("node:crypto");
const { execFileSync } = require("node:child_process");

const K210 = require("../src/k210-isp.js");
const { BOARDS, byId } = require("../src/boards.js");
const { readKfpkg } = require("../src/kfpkg.js");
const { FakePort, FLASH_SIZE } = require("./fake-k210.js");

const ROOT = path.join(__dirname, "..");
const RELEASE = "v26.11.0";
const FAST = { rom: 20, loader: 20, write: 20 };
const RESTORE = {
  goE: [["dtr", false], ["rts", true]],
  dan: [["rts", false], ["dtr", true]],
};

function kfpkgPath(boardId) {
  return path.join(ROOT, "firmware", RELEASE, boardId, "kboot.kfpkg");
}

async function partsFor(boardId) {
  return readKfpkg(new Uint8Array(fs.readFileSync(kfpkgPath(boardId))));
}

// What the page did, in the words of the ktool recording: a close followed
// straight away by an open is a change of speed.
function asRecorded(events) {
  const out = [];
  for (let i = 0; i < events.length; i++) {
    if (events[i][0] === "close" && events[i + 1] && events[i + 1][0] === "open") {
      out.push(["baud", events[i + 1][1]]);
      i++;
    } else out.push(events[i]);
  }
  return out;
}

// ktool's record, plus the one thing the page adds on purpose: after the
// port is reopened at the new speed it puts DTR and RTS back.
function expectedFrom(fixture) {
  const out = [];
  for (const e of fixture.events) {
    out.push(e);
    if (e[0] === "baud") out.push(...RESTORE[fixture.style]);
  }
  return out;
}

// The flash contents a kboot.kfpkg should leave, worked out without any of
// the page's own code: unzip, then lay the files out as the K210 expects.
function expectedFlash(boardId) {
  const file = kfpkgPath(boardId);
  const list = JSON.parse(execFileSync("unzip", ["-p", file, "flash-list.json"]));
  const image = new Uint8Array(FLASH_SIZE).fill(0xff);
  for (const f of list.files) {
    let data = execFileSync("unzip", ["-p", file, f.bin], { maxBuffer: FLASH_SIZE });
    if (f.sha256Prefix) {
      const head = Buffer.alloc(5);
      head.writeUInt8(0, 0);
      head.writeUInt32LE(data.length, 1);
      const body = Buffer.concat([head, data]);
      data = Buffer.concat([body, createHash("sha256").update(body).digest()]);
    }
    const chunk = data.length < 128 * 1024 ? 4096 : 65536;
    const padded = Buffer.alloc(Math.ceil(data.length / chunk) * chunk);
    data.copy(padded);
    image.set(padded, f.address);
  }
  return image;
}

function sameBytes(a, b) {
  return Buffer.compare(Buffer.from(a.buffer, a.byteOffset, a.byteLength), Buffer.from(b.buffer, b.byteOffset, b.byteLength)) === 0;
}

function flasherFor(port, timeouts = FAST) {
  return new K210.Flasher(port, { sleep: port.sleeper(), timeouts });
}

const fixtures = fs.readdirSync(path.join(__dirname, "fixtures"))
  .filter((n) => /^ktool-.*\.json$/.test(n)).sort();

test("there is a ktool recording for every board at its own speed and at 115200", () => {
  for (const b of BOARDS) {
    for (const baud of new Set([b.baud, 115200])) {
      assert.ok(fixtures.includes(`ktool-${b.id}-${baud}.json`), `${b.id} at ${baud}`);
    }
  }
  assert.equal(fixtures.length, 18);
});

for (const name of fixtures) {
  const fixture = JSON.parse(fs.readFileSync(path.join(__dirname, "fixtures", name)));
  test(`sends what ktool sends: ${fixture.board} at ${fixture.baud}`, async () => {
    // The recording is of this board as boards.js describes it today.
    assert.equal(name, `ktool-${fixture.board}-${fixture.baud}.json`);
    assert.equal(byId(fixture.board).style, fixture.style, "boards.js gives this board another reset style");
    assert.ok([byId(fixture.board).baud, 115200].includes(fixture.baud));
    const port = new FakePort({ style: fixture.style });
    const result = await flasherFor(port).flash({
      style: fixture.style, baud: fixture.baud, parts: await partsFor(fixture.board),
    });
    assert.deepEqual(asRecorded(port.events), expectedFrom(fixture));
    assert.equal(result.baud, fixture.baud);
    assert.equal(result.fellBack, false);
    assert.ok(port.dev.stubStarted, "the loader ktool carries was loaded whole and started");
    assert.ok(sameBytes(port.dev.flash, expectedFlash(fixture.board)), "flash contents");
    port.dev.settle();
    assert.equal(port.dev.mode, "app", "the board is left running its firmware");
  });
}

test("a board that restarts when the port is reopened is flashed at 115200 instead", async () => {
  const board = byId("maixpy_dock");
  const port = new FakePort({ style: board.style, resetOnOpen: true });
  const stages = [];
  const result = await flasherFor(port).flash({
    style: board.style, baud: board.baud, parts: await partsFor(board.id), onStage: (s) => stages.push(s),
  });
  assert.equal(result.fellBack, true);
  assert.equal(result.baud, 115200);
  assert.ok(sameBytes(port.dev.flash, expectedFlash(board.id)));
  assert.deepEqual(stages, ["connect", "loader", "speed", "connect", "loader", "write", "restart"]);
  // Nothing reached the flash chip before the page went back to 115200.
  const firstWrite = port.events.findIndex((e) => e[0] === "write" && e[3].startsWith("c0d4"));
  const lastOpen = port.events.map((e) => e[0]).lastIndexOf("open");
  assert.ok(firstWrite > lastOpen);
});

test("a write the board refuses is sent again and the flash still ends up right", async () => {
  const board = byId("maixpy_m5stickv");
  const port = new FakePort({ style: board.style, failWrites: 3 });
  await flasherFor(port).flash({ style: board.style, parts: await partsFor(board.id) });
  assert.ok(sameBytes(port.dev.flash, expectedFlash(board.id)));
});

test("a write the board keeps refusing stops the flash with an error", async () => {
  const board = byId("maixpy_m5stickv");
  const port = new FakePort({ style: board.style, failWrites: 50 });
  await assert.rejects(
    flasherFor(port).flash({ style: board.style, parts: await partsFor(board.id) }),
    (err) => err.code === "write-failed",
  );
  assert.equal(port.dev.flashWrites.length, 0);
  assert.equal(port.isOpen, false, "the port is closed again");
});

test("a refused piece of the loader is sent again to the same address", async () => {
  const board = byId("maixpy_tzt");
  const port = new FakePort({ style: board.style, failStubWrites: 2 });
  await flasherFor(port).flash({ style: board.style, parts: await partsFor(board.id) });
  assert.ok(port.dev.stubStarted);
  assert.ok(sameBytes(port.dev.flash, expectedFlash(board.id)));
});

test("a cable pulled half way is reported as unplugged", async () => {
  const board = byId("maixpy_cube");
  const port = new FakePort({ style: board.style, unplugAfter: 9 });
  await assert.rejects(
    flasherFor(port).flash({ style: board.style, parts: await partsFor(board.id) }),
    (err) => err.code === "disconnected",
  );
});

test("a board that never answers is reported, and nothing is written", async () => {
  const port = new FakePort({ style: "goE", dead: true });
  await assert.rejects(
    flasherFor(port).flash({ style: "goE", parts: await partsFor("maixpy_m5stickv") }),
    (err) => err.code === "no-answer",
  );
  assert.equal(port.dev.flashWrites.length, 0);
  assert.equal(port.dev.memoryWrites, 0);
});

test("a board of the other kind is refused before anything is written", async () => {
  // The user picked a goE board (say an M5StickV) but a dan board is plugged in.
  const port = new FakePort({ style: "dan" });
  await assert.rejects(
    flasherFor(port).flash({ style: "goE", parts: await partsFor("maixpy_m5stickv") }),
    (err) => err.code === "wrong-board",
  );
  assert.equal(port.dev.flashWrites.length, 0);
  assert.equal(port.dev.memoryWrites, 0);
  port.dev.settle();
  assert.equal(port.dev.mode, "app", "the board is left running, not held in reset");
});

test("a port that cannot be opened is reported as busy", async () => {
  const port = new FakePort({ style: "goE", failOpen: true });
  await assert.rejects(
    flasherFor(port).flash({ style: "goE", parts: await partsFor("maixpy_m5stickv") }),
    (err) => err.code === "port-busy",
  );
});

test("a part that does not fit the flash chip is refused before the port is opened", async () => {
  const port = new FakePort({ style: "goE" });
  const parts = [{ name: "big.bin", address: FLASH_SIZE - 4096, sha256Prefix: false, data: new Uint8Array(8192) }];
  await assert.rejects(flasherFor(port).flash({ style: "goE", parts }), (err) => err.code === "bad-file");
  assert.equal(port.events.length, 0);
});

test("progress adds up to every byte sent", async () => {
  const board = byId("maixpy_amigo");
  const port = new FakePort({ style: board.style });
  const seen = [];
  await flasherFor(port).flash({
    style: board.style, parts: await partsFor(board.id), onProgress: (p) => seen.push(p),
  });
  const last = seen[seen.length - 1];
  assert.equal(last.sent, last.total);
  for (let i = 1; i < seen.length; i++) assert.ok(seen[i].sent > seen[i - 1].sent);
});

test("checksum matches the standard CRC-32 check value", () => {
  assert.equal(K210._crc32(new TextEncoder().encode("123456789")), 0xcbf43926);
});

test("frames: both special bytes are escaped going out and restored coming in", () => {
  const payload = Uint8Array.from([0x01, 0xc0, 0x02, 0xdb, 0x03]);
  const frame = K210._slipEncode(payload);
  assert.deepEqual([...frame], [0xc0, 0x01, 0xdb, 0xdc, 0x02, 0xdb, 0xdd, 0x03, 0xc0]);
  const reader = new K210._FrameReader();
  assert.deepEqual(reader.feed(frame).map((f) => [...f]), [[...payload]]);
});

test("frames: noise before a frame is skipped and split frames are joined", () => {
  const reader = new K210._FrameReader();
  assert.deepEqual(reader.feed(Uint8Array.from([0x55, 0x66, 0xc0, 0xd2])), []);
  assert.deepEqual(reader.feed(Uint8Array.from([0xe0, 0xc0, 0xc0, 0xd4, 0xe0, 0xc0])).map((f) => [...f]),
    [[0xd2, 0xe0], [0xd4, 0xe0]]);
});

// ---- answers that come late, and other things only a bad day shows --------

// The last two pieces of the big firmware file of a board.
async function lastTwoPieces(boardId) {
  const parts = await partsFor(boardId);
  const fw = parts[parts.length - 1];
  const pieces = Math.ceil((fw.data.length + 37) / 65536);
  return { parts, last: fw.address + (pieces - 1) * 65536, before: fw.address + (pieces - 2) * 65536 };
}

test("an answer that comes late is not counted for the next piece", async () => {
  // The board does one piece but answers late, and the piece after it is
  // lost on the way. Counting the late answer for the lost piece would end
  // in "installed" with that piece missing.
  const board = byId("maixpy_dock");
  const { parts, last, before } = await lastTwoPieces(board.id);
  const port = new FakePort({ style: board.style, holdReplyAt: before, dropWriteAt: last });
  await flasherFor(port).flash({ style: board.style, parts });
  assert.ok(sameBytes(port.dev.flash, expectedFlash(board.id)), "the lost piece was sent again");
});

test("a piece the board never takes ends in a failure, whatever answers are still on the way", async () => {
  const board = byId("maixpy_dock");
  const { parts, last, before } = await lastTwoPieces(board.id);
  const port = new FakePort({ style: board.style, holdReplyAt: before, dropWriteAt: last, dropAlways: true });
  await assert.rejects(flasherFor(port).flash({ style: board.style, parts }), (e) => e.code === "write-failed");
});

test("when the line cannot be shown to be clean the install fails instead of guessing", async () => {
  const board = byId("maixpy_dock");
  const { parts, before } = await lastTwoPieces(board.id);
  const port = new FakePort({ style: board.style, holdReplyAt: before, deafToGreeting: true });
  await assert.rejects(flasherFor(port).flash({ style: board.style, parts }), (e) => e.code === "write-failed");
});

test("a greeting answered late does not end the wait for a clean line early", async () => {
  // One piece is answered late, the greeting sent to find that out is
  // answered late too, and the last piece is lost on the way. Taking the
  // late greeting for the newest one would leave an answer on the line to
  // be counted for the lost piece.
  const board = byId("maixpy_dock");
  const { parts, last, before } = await lastTwoPieces(board.id);
  const port = new FakePort({ style: board.style, holdReplyAt: before, holdGreetingOnce: true, dropWriteAt: last });
  await flasherFor(port).flash({ style: board.style, parts });
  assert.ok(sameBytes(port.dev.flash, expectedFlash(board.id)), "the lost piece was sent again");
});

test("a piece of the loader that is lost on the way is sent again", async () => {
  const board = byId("maixpy_m5stickv");
  const port = new FakePort({ style: board.style, dropStubAt: 0x805e0000 + 3 * 1024 });
  await flasherFor(port).flash({ style: board.style, parts: await partsFor(board.id) });
  assert.ok(port.dev.stubStarted);
  assert.ok(sameBytes(port.dev.flash, expectedFlash(board.id)));
});

test("a speed the browser will not open is a reason to go back to 115200, not to stop", async () => {
  const board = byId("maixpy_tzt");
  const port = new FakePort({ style: board.style, refuseBaud: board.baud });
  const result = await flasherFor(port).flash({ style: board.style, baud: board.baud, parts: await partsFor(board.id) });
  assert.equal(result.fellBack, true);
  assert.equal(result.baud, 115200);
  assert.ok(sameBytes(port.dev.flash, expectedFlash(board.id)));
});

test("a list of parts that is not exactly right is refused before the port is opened", async () => {
  const good = await partsFor("maixpy_dock");
  const piece = (address, size = 100, extra = {}) => ({ name: "x.bin", address, sha256Prefix: false, data: new Uint8Array(size).fill(1), ...extra });
  const bad = {
    "nothing to write": [],
    "not a list": null,
    "seventeen parts": Array.from({ length: 17 }, (_, i) => piece(i * 4096)),
    "an address that is text": [piece("4096")],
    "an address with a fraction": [piece(4096.5)],
    "an address off the piece grid": [piece(100)],
    "a negative address": [piece(-4096)],
    "past the end of the chip": [piece(16 * 1024 * 1024 - 4096, 5000)],
    "an empty part": [piece(0, 0)],
    "data that is not bytes": [piece(0, 100, { data: [1, 2, 3] })],
    "two parts on the same sector": [piece(0, 100), piece(0, 100)],
    "a part at the start of the stored data": [piece(0xD00000)],
    "a part whose padding reaches the stored data": [piece(0xD00000 - 4096, 4097)],
    "a part deep in the stored data": [piece(0xFF0000)],
    "a part inside another's padding": [piece(0, 5000), piece(4096, 100)],
    "the real parts plus one on top of the firmware": good.concat([piece(good[good.length - 1].address + 65536)]),
  };
  for (const [what, parts] of Object.entries(bad)) {
    const port = new FakePort({ style: "dan" });
    await assert.rejects(flasherFor(port).flash({ style: "dan", parts }), (e) => e.code === "bad-file", what);
    assert.deepEqual(port.events, [], what + ": the port was touched");
  }
  await assert.rejects(flasherFor(new FakePort({})).flash({ style: "nope", parts: good }), (e) => e.code === "bad-file");
  assert.equal(K210.layout(good).length, good.length);
  // The last sector below the stored data may be written.
  assert.deepEqual(K210.layout([piece(0xD00000 - 4096)]), [{ name: "x.bin", start: 0xD00000 - 4096, end: 0xD00000 }]);
});

test("a reply longer than any real one is dropped", () => {
  const reader = new K210._FrameReader();
  const long = new Uint8Array(70000).fill(0x41);
  long[0] = 0xc0;
  assert.deepEqual(reader.feed(long), []);
  assert.ok(reader.data.length <= 4096);
  const ok = reader.feed(Uint8Array.from([0xc0, 0xd2, 0xe0, 0xc0]));
  assert.equal(ok.length, 1);
});

// ---- second review round -------------------------------------------------

test("an answer the board sends twice is not counted for the next piece", async () => {
  // The piece before the last is answered twice and the last piece is lost
  // on the way. Counting the second answer for the lost piece would end in
  // "installed" with that piece missing.
  const board = byId("maixpy_dock");
  const { parts, last, before } = await lastTwoPieces(board.id);
  const port = new FakePort({ style: board.style, answerTwiceAt: before, dropWriteAt: last });
  await flasherFor(port).flash({ style: board.style, parts });
  assert.ok(sameBytes(port.dev.flash, expectedFlash(board.id)), "the lost piece was sent again");
});

test("a greeting answered while a piece is being sent again still counts", async () => {
  // The last piece is lost on the way, and the greeting that follows is
  // answered only together with the piece sent again. Throwing that
  // greeting away would stop a good install.
  const board = byId("maixpy_dock");
  const { parts, last } = await lastTwoPieces(board.id);
  const port = new FakePort({ style: board.style, dropWriteAt: last, holdGreetingOnce: true });
  await flasherFor(port).flash({ style: board.style, parts });
  assert.ok(sameBytes(port.dev.flash, expectedFlash(board.id)));
});

test("a speed command the driver refuses is a reason to go back to 115200, not to stop", async () => {
  const board = byId("maixpy_tzt");
  const port = new FakePort({ style: board.style, refuseSpeedCommand: true });
  const result = await flasherFor(port).flash({ style: board.style, baud: board.baud, parts: await partsFor(board.id) });
  assert.equal(result.fellBack, true);
  assert.equal(result.baud, 115200);
  assert.ok(sameBytes(port.dev.flash, expectedFlash(board.id)));
});

test("a list of parts changed after it was checked changes nothing that is written", async () => {
  const board = byId("maixpy_dock");
  for (const change of [
    (parts) => { parts[parts.length - 1].address = 0xD00000; },
    (parts) => { parts.length = 0; },
    (parts) => { parts[parts.length - 1].data.fill(0x55); },
    // A Buffer's slice() would share its memory with the copy.
    (parts) => { parts.forEach((p) => p.data.fill(0x55)); },
    (parts) => { parts[0] = { name: "x.bin", address: 0xE00000, sha256Prefix: false, data: new Uint8Array(100) }; },
  ]) {
    const parts = (await partsFor(board.id)).map((p) => ({ ...p, data: Buffer.from(p.data) }));
    const port = new FakePort({ style: board.style });
    let done = false;
    await flasherFor(port).flash({
      style: board.style, parts,
      onStage: (stage) => { if (stage === "connect" && !done) { done = true; change(parts); } },
    });
    assert.ok(sameBytes(port.dev.flash, expectedFlash(board.id)), String(change));
    assert.ok(port.dev.flashWrites.every((w) => w.address + w.length <= 0xD00000), "nothing was written to the stored data");
  }
});

test("a chip that says it is too small for the firmware is not written", async () => {
  const board = byId("maixpy_dock");
  const parts = await partsFor(board.id);
  assert.ok(K210.plan(parts).top > 1024 * 1024);
  // 0x14: a 1 MB chip.
  const small = new FakePort({ style: board.style, chipId: [0xef, 0x40, 0x14] });
  await assert.rejects(flasherFor(small).flash({ style: board.style, parts }), (e) => e.code === "chip-too-small");
  assert.equal(small.dev.flashWrites.length, 0);
  // An answer that makes no sense as a size is not believed, as before.
  const odd = new FakePort({ style: board.style, chipId: [0xef, 0x40, 0x05] });
  await flasherFor(odd).flash({ style: board.style, parts });
  assert.ok(sameBytes(odd.dev.flash, expectedFlash(board.id)));
});

test("frames: a frame cut off in the middle of an escape is dropped", () => {
  const reader = new K210._FrameReader();
  assert.deepEqual(reader.feed(Uint8Array.from([0xc0, 0xd4, 0xe0, 0xdb, 0xc0])), []);
  assert.deepEqual(reader.feed(Uint8Array.from([0xd2, 0xe0, 0xc0])).map((f) => [...f]), [[0xd2, 0xe0]]);
  assert.deepEqual(reader.feed(Uint8Array.from([0xc0, 0xd4, 0xe0, 0xdb, 0xc0, 0xc0, 0xd2, 0xe0, 0xc0])).map((f) => [...f]), [[0xd2, 0xe0]]);
});

test("letting go of the reset lines tries both, even when the first fails", async () => {
  const calls = [];
  const port = { setSignals: async (s) => { calls.push(s); if ("dataTerminalReady" in s) throw new Error("no"); } };
  await assert.rejects(new K210.Flasher(port, {})._release(), (e) => e.code === "disconnected");
  assert.deepEqual(calls, [{ dataTerminalReady: false }, { requestToSend: false }]);
});

test("a port whose streams cannot be taken is closed again", async () => {
  let closed = 0, released = 0;
  const port = {
    open: async () => {},
    close: async () => { closed++; },
    writable: { getWriter: () => ({ releaseLock: () => { released++; } }) },
    readable: { getReader: () => { throw new Error("locked"); } },
  };
  await assert.rejects(new K210.Flasher(port, {}).flash({ style: "dan", parts: await partsFor("maixpy_dock") }), (e) => e.code === "port-busy");
  assert.equal(closed, 1);
  assert.equal(released, 1);
});

test("an install that fails lets go of the reset lines before closing", async () => {
  const board = byId("maixpy_dock");
  const { parts, last } = await lastTwoPieces(board.id);
  const port = new FakePort({ style: board.style, dropWriteAt: last, dropAlways: true });
  await assert.rejects(flasherFor(port).flash({ style: board.style, parts }), (e) => e.code === "write-failed");
  assert.deepEqual(port.events.slice(-3), [["dtr", false], ["rts", false], ["close"]]);
});
