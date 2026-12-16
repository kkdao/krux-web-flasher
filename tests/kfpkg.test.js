"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const { createHash } = require("node:crypto");
const { execFileSync } = require("node:child_process");

const { BOARDS } = require("../src/boards.js");
const { readKfpkg, openZip, ranges, FLASH_SIZE, STORED_DATA_START } = require("../src/kfpkg.js");
const { makeZip, makeKfpkg } = require("./make-zip.js");

const ROOT = path.join(__dirname, "..");
const RELEASE = "v26.11.0";
const sha = (b) => createHash("sha256").update(b).digest("hex");
const bad = (err) => err.code === "bad-file";

for (const board of BOARDS) {
  test(`reads the official package for ${board.id}`, async () => {
    const file = path.join(ROOT, "firmware", RELEASE, board.id, "kboot.kfpkg");
    const parts = await readKfpkg(new Uint8Array(fs.readFileSync(file)));
    // The five writes every Krux package makes, in this order.
    assert.deepEqual(parts.map((p) => [p.name, p.address, p.sha256Prefix]), [
      ["bootloader_lo.bin", 0, true],
      ["bootloader_hi.bin", 4096, true],
      ["config.bin", 16384, false],
      ["config.bin", 20480, false],
      ["firmware.bin", 524288, true],
    ]);
    // Each file is byte for byte what unzip gets out of the same package.
    for (const p of parts) {
      const want = execFileSync("unzip", ["-p", file, p.name], { maxBuffer: FLASH_SIZE });
      assert.equal(sha(p.data), sha(want), p.name);
    }
  });
}

const ok = { address: 0, bin: "a.bin", sha256Prefix: true, data: Buffer.alloc(100, 7) };

test("a well formed package made by the test helper is accepted", async () => {
  const parts = await readKfpkg(makeKfpkg([ok]));
  assert.equal(parts.length, 1);
  assert.equal(parts[0].data.length, 100);
});

test("an address written as a bare hex number is accepted, as ktool accepts it", async () => {
  const listText = '{"version":"0.1.1","files":[{"address": 0x80000,"bin":"a.bin","sha256Prefix":true}]}';
  const parts = await readKfpkg(makeKfpkg([ok], { listText }));
  assert.equal(parts[0].address, 0x80000);
});

test("refused: not a zip at all", async () => {
  await assert.rejects(readKfpkg(new Uint8Array(500).fill(1)), bad);
});

test("refused: a zip cut short", async () => {
  const whole = makeKfpkg([ok]);
  await assert.rejects(readKfpkg(whole.subarray(0, whole.length - 30)), bad);
});

test("refused: no file list", async () => {
  await assert.rejects(readKfpkg(makeZip([{ name: "a.bin", data: Buffer.alloc(10) }])), bad);
});

test("refused: the file list names a file that is not in the package", async () => {
  await assert.rejects(readKfpkg(makeKfpkg([{ address: 0, bin: "gone.bin", sha256Prefix: true }])), bad);
});

test("refused: a file name that is a path", async () => {
  for (const bin of ["../a.bin", "dir/a.bin", "/etc/passwd", "..", ""]) {
    await assert.rejects(readKfpkg(makeKfpkg([{ ...ok, bin }])), bad, bin);
  }
});

test("refused: an address beyond the flash chip", async () => {
  await assert.rejects(readKfpkg(makeKfpkg([{ ...ok, address: FLASH_SIZE }])), bad);
  await assert.rejects(readKfpkg(makeKfpkg([{ ...ok, address: FLASH_SIZE - 4096, data: Buffer.alloc(5000) }])), bad);
});

test("refused: an address the flash chip cannot take", async () => {
  await assert.rejects(readKfpkg(makeKfpkg([{ ...ok, address: 100 }])), bad);
  // A large file is written in 64 KB pieces and must start on one.
  await assert.rejects(readKfpkg(makeKfpkg([{ ...ok, address: 4096, data: Buffer.alloc(200000) }])), bad);
});

test("refused: an address that is not a plain number", async () => {
  for (const address of ['"0o17"', '"-1"', '"1e3"', "null", '"12 "', "1.5"]) {
    const listText = `{"files":[{"address": ${address},"bin":"a.bin","sha256Prefix":true}]}`;
    await assert.rejects(readKfpkg(makeKfpkg([ok], { listText })), bad, address);
  }
});

test("refused: a file list that does not say whether to add the checksum header", async () => {
  const listText = '{"files":[{"address": 0,"bin":"a.bin"}]}';
  await assert.rejects(readKfpkg(makeKfpkg([ok], { listText })), bad);
});

test("refused: byte swapped writing, which this page does not do", async () => {
  await assert.rejects(readKfpkg(makeKfpkg([{ ...ok, swap: true }])), bad);
});

test("refused: an empty file, an empty list, a list that is too long", async () => {
  await assert.rejects(readKfpkg(makeKfpkg([{ ...ok, data: Buffer.alloc(0) }])), bad);
  await assert.rejects(readKfpkg(makeKfpkg([])), bad);
  const many = Array.from({ length: 17 }, (_, i) => ({ ...ok, address: i * 4096 }));
  await assert.rejects(readKfpkg(makeKfpkg(many)), bad);
});

test("refused: a file whose checksum in the zip does not match", async () => {
  await assert.rejects(readKfpkg(makeKfpkg([{ ...ok, lie: { crc: 12345 } }])), bad);
});

test("refused: a file that claims to be larger than the flash chip", async () => {
  await assert.rejects(readKfpkg(makeKfpkg([{ ...ok, lie: { size: FLASH_SIZE + 1 } }])), bad);
});

test("refused: a password protected zip", async () => {
  await assert.rejects(readKfpkg(makeKfpkg([{ ...ok, lie: { flags: 1 } }])), bad);
});

test("refused: a packed file that unpacks to more than it says", async () => {
  // Take a real deflated entry and shrink the size the zip claims for it,
  // in the list and in the record beside the data, so that only the limit
  // on unpacking can catch it.
  const file = path.join(ROOT, "firmware", RELEASE, "maixpy_dock", "kboot.kfpkg");
  const bytes = new Uint8Array(fs.readFileSync(file));
  const view = new DataView(bytes.buffer);
  let patched = 0;
  for (let i = 0; i + 46 < bytes.length; i++) {
    if (view.getUint32(i, true) === 0x02014b50 && view.getUint16(i + 10, true) === 8) {
      const smaller = view.getUint32(i + 24, true) - 1, local = view.getUint32(i + 42, true);
      view.setUint32(i + 24, smaller, true);
      view.setUint32(local + 22, smaller, true);
      patched++;
    }
  }
  assert.ok(patched > 0);
  await assert.rejects(readKfpkg(bytes), /larger than it says/);
});

test("the zip reader lists names and sizes", () => {
  const zip = openZip(makeZip([{ name: "x/y.txt", data: Buffer.from("hello") }]));
  assert.deepEqual(zip.names, ["x/y.txt"]);
  assert.equal(zip.size("x/y.txt"), 5);
  assert.equal(zip.has("nope"), false);
});

// ---- found in review ------------------------------------------------------

test("an address is read the same wherever it stands in its entry", async () => {
  for (const listText of [
    '{"files":[{"bin":"a.bin","sha256Prefix":true,"address": 0x80000}]}',
    '{"files":[{"bin":"a.bin","sha256Prefix":true,"address":524288\n}]}',
    '{"files":[{"bin":"a.bin","sha256Prefix":true, "address" : 0x80000 }]}',
  ]) {
    const parts = await readKfpkg(makeKfpkg([ok], { listText }));
    assert.equal(parts[0].address, 0x80000, listText);
  }
});

test("refused: an address the JSON reader would have rounded to a whole number", async () => {
  for (const address of ["4096.0000000000000001", "4.096e3", "4096.0", "0x1000.8", "1e400", "4096 4096"]) {
    for (const listText of [
      `{"files":[{"address": ${address},"bin":"a.bin","sha256Prefix":true}]}`,
      `{"files":[{"bin":"a.bin","sha256Prefix":true,"address": ${address}}]}`,
    ]) await assert.rejects(readKfpkg(makeKfpkg([ok], { listText })), bad, listText);
  }
  // Spelled so that the quoting step does not see it: it must not get through as a number.
  const sneaky = '{"files":[{"addr\\u0065ss": 4096.0000000000000001,"bin":"a.bin","sha256Prefix":true}]}';
  await assert.rejects(readKfpkg(makeKfpkg([ok], { listText: sneaky })), bad);
});

test("refused: two files written over each other", async () => {
  const a = { address: 0, bin: "a.bin", sha256Prefix: false, data: Buffer.alloc(100, 1) };
  const b = { address: 0, bin: "b.bin", sha256Prefix: false, data: Buffer.alloc(100, 2) };
  await assert.rejects(readKfpkg(makeKfpkg([a, b])), bad);
  // The second lands in the zero padding that follows the first.
  const long = { address: 0, bin: "a.bin", sha256Prefix: false, data: Buffer.alloc(5000, 1) };
  await assert.rejects(readKfpkg(makeKfpkg([long, { ...b, address: 4096 }])), bad);
  // A large file takes whole 64 KB pieces.
  const big = { address: 0, bin: "a.bin", sha256Prefix: false, data: Buffer.alloc(140000, 1) };
  await assert.rejects(readKfpkg(makeKfpkg([big, { ...b, address: 3 * 65536 - 4096 }])), bad);
  // Side by side is fine.
  const parts = await readKfpkg(makeKfpkg([big, { ...b, address: 3 * 65536 }]));
  assert.deepEqual(ranges(parts), [{ name: "a.bin", start: 0, end: 196608 }, { name: "b.bin", start: 196608, end: 200704 }]);
});

test("refused: a zip that lists one name twice", async () => {
  const zip = makeZip([
    { name: "flash-list.json", data: Buffer.from('{"files":[{"address":0,"bin":"a.bin","sha256Prefix":true}]}') },
    { name: "a.bin", data: Buffer.alloc(100, 1) },
    { name: "a.bin", data: Buffer.alloc(100, 2) },
  ]);
  assert.throws(() => openZip(zip), bad);
  await assert.rejects(readKfpkg(zip), bad);
});

test("refused: data that sits under another name than the zip's list gives it", async () => {
  const zip = makeKfpkg([{ ...ok, lie: { localName: "b.bin" } }]);
  await assert.rejects(readKfpkg(zip), bad);
});

test("refused: a list of files that runs past the place the zip says it ends", async () => {
  const zip = makeKfpkg([ok]);
  const view = new DataView(zip.buffer);
  const end = zip.length - 22;
  view.setUint32(end + 12, view.getUint32(end + 12, true) - 10, true);   // the list is said to be 10 bytes shorter
  await assert.rejects(readKfpkg(zip), bad);
});

test("refused: a package that holds more than the flash chip can take", async () => {
  const nine = Buffer.alloc(9 * 1024 * 1024, 5);
  const files = [
    { address: 0, bin: "a.bin", sha256Prefix: false, data: nine },
    { address: 0, bin: "b.bin", sha256Prefix: false, data: nine },
  ];
  await assert.rejects(readKfpkg(makeKfpkg(files)), (e) => bad(e) && /more than the flash chip/.test(e.message));
});

test("refused: a file that would write over stored seed words and settings", async () => {
  const stored = (e) => bad(e) && /stored seed words/.test(e.message);
  const small = (address, size = 100) => ({ address, bin: "x.bin", sha256Prefix: false, data: Buffer.alloc(size, 1) });
  assert.equal(STORED_DATA_START, 0xD00000);
  assert.equal(STORED_DATA_START, require("../src/k210-isp.js").STORED_DATA_START);
  // The last sector below the stored data is fine; one that ends past its start is not.
  assert.equal((await readKfpkg(makeKfpkg([small(0xD00000 - 4096)])))[0].address, 0xD00000 - 4096);
  await assert.rejects(readKfpkg(makeKfpkg([small(0xD00000)])), stored);
  await assert.rejects(readKfpkg(makeKfpkg([small(0xD00000 - 4096, 4097)])), stored);
  await assert.rejects(readKfpkg(makeKfpkg([small(0xFFF000)])), stored);
  // A large file is padded to 64 KB pieces, and the padding counts.
  await assert.rejects(readKfpkg(makeKfpkg([small(0xD00000 - 0x20000, 0x20000 + 1)])), stored);
  // Alongside real firmware: the whole file is refused, not only the one part.
  const fw = { address: 0x80000, bin: "firmware.bin", sha256Prefix: true, data: Buffer.alloc(5000, 2) };
  await assert.rejects(readKfpkg(makeKfpkg([fw, { ...small(0xD00000), bin: "wipe.bin" }])), stored);
});

test("no official package comes anywhere near the stored data", async () => {
  for (const board of BOARDS) {
    const file = path.join(ROOT, "firmware", RELEASE, board.id, "kboot.kfpkg");
    const top = Math.max(...ranges(await readKfpkg(new Uint8Array(fs.readFileSync(file)))).map((r) => r.end));
    assert.ok(top <= 0x380000, `${board.id} ends at 0x${top.toString(16)}`);
  }
});

// ---- second review round -------------------------------------------------

test("refused: a second copy of a name hidden behind a file count that is too low", async () => {
  const zip = makeZip([
    { name: "flash-list.json", data: Buffer.from('{"files":[{"address":0,"bin":"a.bin","sha256Prefix":true}]}') },
    { name: "a.bin", data: Buffer.alloc(100, 1) },
    { name: "a.bin", data: Buffer.alloc(100, 2) },
  ]);
  const view = new DataView(zip.buffer);
  const end = zip.length - 22;
  view.setUint16(end + 8, 2, true);
  view.setUint16(end + 10, 2, true);       // the zip says two files; its list holds three
  assert.throws(() => openZip(zip), bad);
  await assert.rejects(readKfpkg(zip), bad);
});

test("refused: a file whose own record says something else than the zip's list", async () => {
  await assert.rejects(readKfpkg(makeKfpkg([{ ...ok, lie: { localCrc: 12345 } }])), bad);
  await assert.rejects(readKfpkg(makeKfpkg([{ ...ok, lie: { localSize: 7 } }])), bad);
  await assert.rejects(readKfpkg(makeKfpkg([{ ...ok, lie: { localPacked: 7 } }])), bad);
  await readKfpkg(makeKfpkg([ok]));
});

test("refused: two files that share bytes in the zip", async () => {
  const list = Buffer.from('{"files":[{"address":0,"bin":"a.bin","sha256Prefix":false},{"address":4096,"bin":"b.bin","sha256Prefix":false}]}');
  const inner = Buffer.alloc(100, 7);
  // b.bin's whole record sits inside a.bin's data.
  const record = Buffer.from(makeZip([{ name: "b.bin", data: inner }]).subarray(0, 30 + 5 + inner.length));
  const aDataAt = (30 + "flash-list.json".length + list.length) + 30 + "a.bin".length;
  const zip = makeZip([
    { name: "flash-list.json", data: list },
    { name: "a.bin", data: record },
    { name: "b.bin", data: inner, noLocal: true, lie: { offset: aDataAt } },
  ]);
  assert.throws(() => openZip(zip), bad);
  await assert.rejects(readKfpkg(zip), bad);
});

test("a name that starts with a byte order mark is not the name without it", async () => {
  const zip = makeZip([
    { name: "flash-list.json", data: Buffer.from('{"files":[{"address":0,"bin":"a.bin","sha256Prefix":true}]}') },
    { name: "﻿a.bin", data: Buffer.alloc(100, 1) },
  ]);
  assert.deepEqual(openZip(zip).names, ["flash-list.json", "﻿a.bin"]);
  await assert.rejects(readKfpkg(zip), (e) => bad(e) && /missing/.test(e.message));
});

test("refused: a file whose sizes follow its data instead of standing in its record", async () => {
  // Data descriptors. No Krux package has them, and with them a file's own
  // record cannot be compared with the zip's list.
  await assert.rejects(readKfpkg(makeKfpkg([{ ...ok, lie: { flags: 8 } }])), bad);
});

test("refused: a zip whose list of files does not end exactly at its end record", async () => {
  const zip = Buffer.from(makeZip([{ name: "a.bin", data: Buffer.alloc(8, 1) }]));
  assert.deepEqual(openZip(new Uint8Array(zip)).names, ["a.bin"]);
  const endAt = zip.length - 22;
  // Bytes in front of the zip, as a self-extracting archive has: other
  // readers shift every offset, this one would not.
  assert.throws(() => openZip(new Uint8Array(Buffer.concat([Buffer.alloc(16), zip]))), bad);
  // A gap between the list and the end record.
  assert.throws(() => openZip(new Uint8Array(Buffer.concat([zip.subarray(0, endAt), Buffer.alloc(4), zip.subarray(endAt)]))), bad);
  // Bytes after the end record that its comment does not cover.
  assert.throws(() => openZip(new Uint8Array(Buffer.concat([zip, Buffer.alloc(3)]))), bad);
  // The 20 bytes before the end record read as a zip64 locator (here the
  // end of the last name), which sends other readers to other offsets.
  const named = (name) => new Uint8Array(makeZip([{ name, data: Buffer.alloc(8, 1) }]));
  assert.deepEqual(openZip(named("PK\x06\x08" + "x".repeat(16))).names.length, 1);
  assert.throws(() => openZip(named("PK\x06\x07" + "x".repeat(16))), bad);
});

test("refused: a zip that says it spans disks, or entries flagged as patch data or strong encryption", () => {
  const zip = Buffer.from(makeZip([{ name: "a.bin", data: Buffer.alloc(8, 1) }]));
  const endAt = zip.length - 22, dirAt = zip.readUInt32LE(endAt + 16);
  const changed = (at, value, size = 16) => { const z = Buffer.from(zip); size === 16 ? z.writeUInt16LE(value, at) : z.writeUInt32LE(value, at); return new Uint8Array(z); };
  for (const at of [endAt + 4, endAt + 6, dirAt + 34]) assert.throws(() => openZip(changed(at, 1)), bad, `field at ${at}`);
  assert.throws(() => openZip(changed(endAt + 8, 2)), bad, "entries on this disk");
  for (const bit of [0x20, 0x40, 0x2000]) {
    assert.throws(() => openZip(changed(dirAt + 8, bit)), bad, `list flag ${bit}`);
    assert.throws(() => openZip(changed(6, bit)), bad, `local flag ${bit}`);
  }
  assert.deepEqual(openZip(changed(dirAt + 8, 0x0800)).names, ["a.bin"]);
});
