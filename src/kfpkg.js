// Reading zip files in the browser, and reading a kboot.kfpkg in particular.
//
// A kboot.kfpkg is a zip that holds flash-list.json and the files it names.
// flash-list.json says which file goes to which flash address and whether
// the file gets the header and SHA-256 the K210 checks at boot.
//
// Nothing here trusts the file: sizes are capped, every entry's checksum is
// verified, names are plain file names looked up inside the zip only, and
// addresses must be inside the flash chip.
(function (root) {
  "use strict";

  var FLASH_SIZE = 16 * 1024 * 1024;
  // Where Krux keeps stored seed words and settings in the flash chip:
  // SPIFFS_ADDR in src/krux/firmware.py (selfcustody/krux develop 659df8d3).
  // Nothing this page installs may write there. No Krux package does.
  var STORED_DATA_START = 0xD00000;
  var MAX_LIST = 64 * 1024;
  var MAX_FILES = 16;
  var SMALL_CHUNK = 4096, BIG_CHUNK = 65536, BIG_FROM = 128 * 1024;
  var PLAIN_NAME = /^[A-Za-z0-9][A-Za-z0-9._-]{0,63}$/;

  function FileError(message) {
    var err = new Error(message);
    err.name = "FileError";
    err.code = "bad-file";
    return err;
  }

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

  // Inflate raw deflate data, refusing to produce more than `expected` bytes.
  async function inflate(bytes, expected) {
    var stream = new Blob([bytes]).stream().pipeThrough(new DecompressionStream("deflate-raw"));
    var reader = stream.getReader();
    var out = new Uint8Array(expected), at = 0;
    try {
      for (;;) {
        var got = await reader.read();
        if (got.done) break;
        if (at + got.value.length > expected) throw FileError("A file in the zip is larger than it says.");
        out.set(got.value, at);
        at += got.value.length;
      }
    } catch (err) {
      try { await reader.cancel(); } catch (e) { /* nothing to cancel */ }
      if (err && err.name === "FileError") throw err;
      throw FileError("A file in the zip could not be unpacked.");
    }
    if (at !== expected) throw FileError("A file in the zip is shorter than it says.");
    return out;
  }

  // Open a zip held in memory.
  //   -> { names: [..], has(name), size(name), read(name, maxSize) }
  function openZip(bytes) {
    if (!(bytes instanceof Uint8Array)) bytes = new Uint8Array(bytes);
    var view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);

    // The end record sits in the last 22 to 65557 bytes.
    var end = -1;
    for (var i = bytes.length - 22, stop = Math.max(0, bytes.length - 65557); i >= stop; i--) {
      if (view.getUint32(i, true) === 0x06054b50) { end = i; break; }
    }
    if (end < 0) throw FileError("This is not a zip file.");
    var count = view.getUint16(end + 10, true);
    var dirSize = view.getUint32(end + 12, true);
    var dirAt = view.getUint32(end + 16, true);
    // One disk only, holding every entry.
    if (view.getUint16(end + 4, true) !== 0 || view.getUint16(end + 6, true) !== 0 ||
        view.getUint16(end + 8, true) !== count) {
      throw FileError("This zip file is in a form that cannot be read here.");
    }
    if (count === 0xffff || dirAt === 0xffffffff ||
        (end >= 20 && view.getUint32(end - 20, true) === 0x07064b50)) {
      throw FileError("This zip file is in a form that cannot be read here.");
    }
    // One place for everything: the end record's comment runs to the end
    // of the file, and the list of files ends exactly at the end record.
    // Other zip readers shift every offset when bytes stand in front of
    // the zip or in a gap, and would then read other bytes than this one.
    if (end + 22 + view.getUint16(end + 20, true) !== bytes.length || dirAt + dirSize !== end) {
      throw FileError("This zip file is damaged.");
    }

    var entries = Object.create(null), names = [];
    var at = dirAt, dirEnd = dirAt + dirSize;
    // ignoreBOM keeps a byte order mark as part of a name, so two names
    // that differ only by one stay two names, as other zip readers see them.
    var decoder = new TextDecoder("utf-8", { fatal: true, ignoreBOM: true });
    for (var n = 0; n < count; n++) {
      if (at + 46 > dirEnd || view.getUint32(at, true) !== 0x02014b50) throw FileError("This zip file is damaged.");
      var nameLen = view.getUint16(at + 28, true);
      var extraLen = view.getUint16(at + 30, true);
      var commentLen = view.getUint16(at + 32, true);
      if (at + 46 + nameLen + extraLen + commentLen > dirEnd) throw FileError("This zip file is damaged.");
      var name;
      try { name = decoder.decode(bytes.subarray(at + 46, at + 46 + nameLen)); }
      catch (e) { throw FileError("This zip file is damaged."); }
      // Only the flags an ordinary zip uses: password (refused below),
      // deflate options, sizes after the data (refused below) and UTF-8
      // names. Patch data, strong encryption and the rest are not read.
      if ((view.getUint16(at + 8, true) & ~0x080f) || view.getUint16(at + 34, true) !== 0) {
        throw FileError("This zip file is packed in a way that cannot be read here.");
      }
      var entry = {
        flags: view.getUint16(at + 8, true),
        method: view.getUint16(at + 10, true),
        crc: view.getUint32(at + 16, true),
        packed: view.getUint32(at + 20, true),
        size: view.getUint32(at + 24, true),
        local: view.getUint32(at + 42, true),
        rawName: bytes.subarray(at + 46, at + 46 + nameLen),
      };
      // Two entries under one name: which one is "the" file depends on who
      // reads the zip. Refuse instead of picking.
      if (name in entries) throw FileError("This zip file lists " + name + " twice.");
      names.push(name);
      entries[name] = entry;
      at += 46 + nameLen + extraLen + commentLen;
    }
    // The list must end exactly where the zip says it does. A record left
    // over after the stated number of files is one that another zip reader
    // would see and this one would not.
    if (at !== dirEnd) throw FileError("This zip file is damaged.");

    // Every file's own record must say what the list says about it, and no
    // two files may share bytes, so that there is one way to read this zip.
    var spans = names.map(function (name) {
      var e = entries[name];
      if (e.local + 30 > dirAt || view.getUint32(e.local, true) !== 0x04034b50) throw FileError("This zip file is damaged.");
      // The data must sit under the same name the list gave it.
      var localNameLen = view.getUint16(e.local + 26, true);
      if (localNameLen !== e.rawName.length || e.local + 30 + localNameLen > dirAt) throw FileError("This zip file is damaged.");
      for (var k = 0; k < localNameLen; k++) {
        if (bytes[e.local + 30 + k] !== e.rawName[k]) throw FileError("This zip file is damaged.");
      }
      var localFlags = view.getUint16(e.local + 6, true);
      if (localFlags & ~0x080f) throw FileError("This zip file is packed in a way that cannot be read here.");
      if (((localFlags ^ e.flags) & 1) || view.getUint16(e.local + 8, true) !== e.method) throw FileError("This zip file is damaged.");
      // Bit 3 means the sizes follow the data instead of standing in the
      // record. No Krux package is written that way, and such a file
      // cannot be compared with the list, so it is not read.
      if ((localFlags | e.flags) & 8) throw FileError("This zip file is packed in a way that cannot be read here.");
      if (view.getUint32(e.local + 14, true) !== e.crc ||
          view.getUint32(e.local + 18, true) !== e.packed || view.getUint32(e.local + 22, true) !== e.size) {
        throw FileError("This zip file is damaged.");
      }
      e.start = e.local + 30 + localNameLen + view.getUint16(e.local + 28, true);
      if (e.start + e.packed > dirAt) throw FileError("This zip file is damaged.");
      return [e.local, e.start + e.packed];
    });
    spans.sort(function (a, b) { return a[0] - b[0]; });
    for (var m = 1; m < spans.length; m++) {
      if (spans[m][0] < spans[m - 1][1]) throw FileError("This zip file is damaged.");
    }

    async function read(name, maxSize) {
      var e = entries[name];
      if (!e) throw FileError(name + " is missing from the zip.");
      if (e.flags & 1) throw FileError("This zip file is password protected.");
      if (e.size > (maxSize || FLASH_SIZE) || e.size === 0xffffffff) throw FileError(name + " is too large.");
      var packed = bytes.subarray(e.start, e.start + e.packed);
      var data;
      if (e.method === 0) {
        if (e.packed !== e.size) throw FileError("This zip file is damaged.");
        data = packed.slice();
      } else if (e.method === 8) {
        data = await inflate(packed, e.size);
      } else {
        throw FileError("This zip file is packed in a way that cannot be read here.");
      }
      if (crc32(data) !== e.crc) throw FileError(name + " is damaged.");
      return data;
    }

    return {
      names: names,
      has: function (name) { return name in entries; },
      size: function (name) { return entries[name] ? entries[name].size : -1; },
      read: read,
    };
  }

  // flash-list.json may give an address as a number or, as ktool allows, as
  // a bare hex literal. Every bare address is first put in quotes, wherever
  // it stands in its entry, so that it is read here as text and not rounded
  // by the JSON reader. Only whole hex or decimal numbers are then taken.
  function parseFlashList(text) {
    var quoted = text.replace(/"address"\s*:\s*([^,"\s}\]][^,}\]]*)/g, function (_, value) {
      return '"address": "' + value.trim() + '"';
    });
    var list;
    try { list = JSON.parse(quoted); } catch (e) { throw FileError("The file list in this package cannot be read."); }
    if (!list || !Array.isArray(list.files) || !list.files.length || list.files.length > MAX_FILES) {
      throw FileError("The file list in this package is not valid.");
    }
    return list.files.map(function (f) {
      var address = f && f.address;
      if (typeof address !== "string") address = NaN;        // a number got past the quoting
      else if (/^0x[0-9a-fA-F]{1,8}$/.test(address)) address = parseInt(address, 16);
      else if (/^[0-9]{1,10}$/.test(address)) address = parseInt(address, 10);
      else address = NaN;
      if (!f || typeof f.bin !== "string" || !PLAIN_NAME.test(f.bin) ||
          typeof f.sha256Prefix !== "boolean" || !Number.isInteger(address) || address < 0) {
        throw FileError("The file list in this package is not valid.");
      }
      if (f.swap) throw FileError("This package needs a way of writing that is not supported here.");
      return { name: f.bin, address: address, sha256Prefix: f.sha256Prefix };
    });
  }

  // A kboot.kfpkg as the list of parts to write, in order:
  //   [{ name, address, sha256Prefix, data }]
  async function readKfpkg(bytes) {
    var zip = openZip(bytes);
    if (!zip.has("flash-list.json")) throw FileError("This is not a Krux firmware package.");
    var listBytes = await zip.read("flash-list.json", MAX_LIST);
    var listText;
    try { listText = new TextDecoder("utf-8", { fatal: true }).decode(listBytes); }
    catch (e) { throw FileError("The file list in this package cannot be read."); }
    var files = parseFlashList(listText);

    var cache = Object.create(null), parts = [], held = 0;
    for (var i = 0; i < files.length; i++) {
      var f = files[i];
      if (!zip.has(f.name)) throw FileError(f.name + " is missing from the package.");
      if (!cache[f.name]) {
        // Everything a package holds has to fit the chip, so nothing more
        // than one chip's worth is ever unpacked.
        held += zip.size(f.name);
        if (held > FLASH_SIZE) throw FileError("This package holds more than the flash chip can take.");
        cache[f.name] = await zip.read(f.name, FLASH_SIZE);
      }
      var data = cache[f.name];
      var wire = data.length + (f.sha256Prefix ? 37 : 0);
      var chunk = wire < BIG_FROM ? SMALL_CHUNK : BIG_CHUNK;
      if (!data.length) throw FileError(f.name + " is empty.");
      if (f.address % chunk !== 0) throw FileError(f.name + " has an address the flash chip cannot take.");
      if (f.address + Math.ceil(wire / chunk) * chunk > FLASH_SIZE) throw FileError(f.name + " does not fit the flash chip.");
      if (f.address + Math.ceil(wire / chunk) * chunk > STORED_DATA_START) {
        throw FileError("This file would write over the place where Krux keeps stored seed words and settings (" + f.name + "). This page does not install files that do that.");
      }
      parts.push({ name: f.name, address: f.address, sha256Prefix: f.sha256Prefix, data: data });
    }
    ranges(parts);
    return parts;
  }

  // The flash range each part takes, padded to whole pieces the way it is
  // written. Throws when two parts would be written over each other: the
  // board would confirm both and the first would be gone.
  //   -> [{ name, start, end }]
  function ranges(parts) {
    var out = parts.map(function (p) {
      var wire = p.data.length + (p.sha256Prefix ? 37 : 0);
      var chunk = wire < BIG_FROM ? SMALL_CHUNK : BIG_CHUNK;
      return { name: p.name, start: p.address, end: p.address + Math.ceil(wire / chunk) * chunk };
    });
    for (var a = 0; a < out.length; a++) {
      for (var b = a + 1; b < out.length; b++) {
        if (out[a].start < out[b].end && out[b].start < out[a].end) {
          throw FileError("This package writes two files over each other (" + out[a].name + " and " + out[b].name + ").");
        }
      }
    }
    return out;
  }

  var api = { openZip: openZip, readKfpkg: readKfpkg, parseFlashList: parseFlashList, ranges: ranges, FileError: FileError, FLASH_SIZE: FLASH_SIZE, STORED_DATA_START: STORED_DATA_START };
  root.KruxKfpkg = api;
  if (typeof module !== "undefined" && module.exports) module.exports = api;
})(typeof globalThis !== "undefined" ? globalThis : this);
