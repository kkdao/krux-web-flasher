// A minimal zip writer for the tests: stored (not compressed) entries only.
// `lie` lets a test write a size or checksum that is not true.
"use strict";

function crc32(bytes) {
  let c = 0xffffffff;
  for (let i = 0; i < bytes.length; i++) {
    c ^= bytes[i];
    for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
  }
  return (c ^ 0xffffffff) >>> 0;
}

// entries: [{ name, data, noLocal, lie: { size, crc, flags, localName, localCrc, localSize, localPacked, offset } }]
//   noLocal: the entry is in the zip's list only; lie.offset says where its record is
function makeZip(entries) {
  const chunks = [], central = [];
  let offset = 0;
  for (const e of entries) {
    const name = Buffer.from(e.name, "utf8");
    const data = Buffer.from(e.data);
    const lie = e.lie || {};
    const crc = lie.crc !== undefined ? lie.crc : crc32(data);
    const size = lie.size !== undefined ? lie.size : data.length;
    const flags = lie.flags || 0;

    const local = Buffer.alloc(30);
    local.writeUInt32LE(0x04034b50, 0);
    local.writeUInt16LE(20, 4);
    local.writeUInt16LE(flags, 6);
    local.writeUInt16LE(0, 8);            // stored
    // lie.local*: the record next to the data says something else than the list.
    local.writeUInt32LE(lie.localCrc !== undefined ? lie.localCrc : crc, 14);
    local.writeUInt32LE(lie.localPacked !== undefined ? lie.localPacked : data.length, 18);
    local.writeUInt32LE(lie.localSize !== undefined ? lie.localSize : size, 22);
    // lie.localName: the name written next to the data differs from the
    // one in the zip's list (same length, so the offsets stay true).
    const localName = lie.localName ? Buffer.from(lie.localName, "utf8") : name;
    local.writeUInt16LE(localName.length, 26);
    if (!e.noLocal) chunks.push(local, localName, data);

    const dir = Buffer.alloc(46);
    dir.writeUInt32LE(0x02014b50, 0);
    dir.writeUInt16LE(20, 4);
    dir.writeUInt16LE(20, 6);
    dir.writeUInt16LE(flags, 8);
    dir.writeUInt16LE(0, 10);
    dir.writeUInt32LE(crc, 16);
    dir.writeUInt32LE(data.length, 20);
    dir.writeUInt32LE(size, 24);
    dir.writeUInt16LE(name.length, 28);
    dir.writeUInt32LE(lie.offset !== undefined ? lie.offset : offset, 42);
    central.push(dir, name);
    if (!e.noLocal) offset += 30 + name.length + data.length;
  }
  const dirBytes = Buffer.concat(central);
  const end = Buffer.alloc(22);
  end.writeUInt32LE(0x06054b50, 0);
  end.writeUInt16LE(entries.length, 8);
  end.writeUInt16LE(entries.length, 10);
  end.writeUInt32LE(dirBytes.length, 12);
  end.writeUInt32LE(offset, 16);
  return new Uint8Array(Buffer.concat([...chunks, dirBytes, end]));
}

// A kboot.kfpkg shaped zip from a file list and the files it names.
function makeKfpkg(files, extra = {}) {
  const list = { version: "0.1.1", files: files.map((f) => ({ address: f.address, bin: f.bin, sha256Prefix: f.sha256Prefix, ...(f.swap ? { swap: true } : {}) })) };
  const entries = [{ name: "flash-list.json", data: Buffer.from(extra.listText || JSON.stringify(list)) }];
  const seen = new Set();
  for (const f of files) {
    if (f.data === undefined || seen.has(f.bin)) continue;
    seen.add(f.bin);
    entries.push({ name: f.bin, data: f.data, lie: f.lie });
  }
  return makeZip(entries);
}

module.exports = { makeZip, makeKfpkg };
