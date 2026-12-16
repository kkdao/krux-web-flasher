"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const { execFileSync, spawnSync } = require("node:child_process");

const { BOARDS } = require("../src/boards.js");
const releases = require("../src/releases.js");
const release = require("../src/release.js");
const { makeZip } = require("./make-zip.js");

const ROOT = path.join(__dirname, "..");
const RELEASE = "v26.11.0";
const bad = (err) => err.code === "bad-file";
// The official release files, when they are on this machine. The tests that
// need the 48 MB zip are skipped without it.
const OFFICIAL = process.env.KRUX_RELEASE_DIR ||
  path.join(os.homedir(), "Documents/Reviews/krux-web-flasher/sparrow-test/good");
const haveOfficial = fs.existsSync(path.join(OFFICIAL, `krux-${RELEASE}.zip`));

const kfpkg = (id) => new Uint8Array(fs.readFileSync(path.join(ROOT, "firmware", RELEASE, id, "kboot.kfpkg")));

test("every board Krux releases has a pinned file", () => {
  assert.deepEqual(Object.keys(releases[RELEASE].boards).sort(), BOARDS.map((b) => b.id).sort());
  assert.deepEqual(release.versions(), [RELEASE]);
});

for (const board of BOARDS) {
  test(`the pinned file for ${board.id} passes, and one changed byte is refused`, async () => {
    const bytes = kfpkg(board.id);
    const result = await release.checkPinned(bytes, RELEASE, board.id);
    assert.equal(result.verified, true);
    const changed = bytes.slice();
    changed[changed.length >> 1] ^= 1;
    await assert.rejects(release.checkPinned(changed, RELEASE, board.id), bad);
  });
}

test("a board's file is refused for another board and for an unknown release", async () => {
  await assert.rejects(release.checkPinned(kfpkg("maixpy_dock"), RELEASE, "maixpy_tzt"), bad);
  await assert.rejects(release.checkPinned(kfpkg("maixpy_dock"), "v1.0.0", "maixpy_dock"), bad);
  await assert.rejects(release.checkPinned(kfpkg("maixpy_dock"), RELEASE, "maixpy_nope"), bad);
});

// ---- the offline copy: Krux's signature on the files the user chose -----

const crypto = require("node:crypto");
const N = 0xfffffffffffffffffffffffffffffffebaaedce6af48a03bbfd25e8cd0364141n;
const digest = (b) => crypto.createHash("sha256").update(b).digest();
const file = (name, bytes) => ({ name, bytes: new Uint8Array(bytes) });

// A secp256k1 key that is not Krux's, and signatures made with it the way
// Krux makes its own (openssl pkeyutl over the SHA-256).
const testKey = (() => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "krux-sig-key-"));
  const pem = path.join(dir, "key.pem");
  execFileSync("openssl", ["ecparam", "-name", "secp256k1", "-genkey", "-noout", "-out", pem]);
  const der = execFileSync("openssl", ["ec", "-in", pem, "-pubout", "-conv_form", "compressed", "-outform", "DER"], { stdio: ["ignore", "pipe", "ignore"] });
  return { pem, hex: der.subarray(der.length - 33).toString("hex"), dir };
})();
process.on("exit", () => fs.rmSync(testKey.dir, { recursive: true, force: true }));
const sign = (bytes) => new Uint8Array(execFileSync("openssl", ["pkeyutl", "-sign", "-inkey", testKey.pem], { input: digest(bytes) }));

// A release shaped like Krux's, signed with the test key.
function fakeRelease(version = "v9.9.9", opts = {}) {
  const zip = makeZip(opts.entries || [{ name: `krux-${version}/maixpy_dock/kboot.kfpkg`, data: kfpkg("maixpy_dock") }]);
  const listed = opts.listedAs || `krux-${version}.zip`;
  const sums = Buffer.from(`${"0".repeat(64)}  other.txt\n${digest(zip).toString("hex")}  ${listed}\n`);
  return { zip, sums, sig: sign(sums), zipSig: sign(zip),
    files: (o = {}) => [file(`krux-${version}.zip`, o.zip || zip), file("SHA256SUMS", o.sums || sums), file("SHA256SUMS.sig", o.sig || sign(sums))] };
}
const withTestKey = (files) => release._checkSignedWith(files, testKey.hex);

test("the page's Krux key is keys/selfcustody.pem and the key Krux builds into its firmware", () => {
  const der = execFileSync("openssl", ["pkey", "-pubin", "-in", path.join(ROOT, "keys/selfcustody.pem"), "-outform", "DER"]);
  assert.equal(release.KRUX_KEY, der.subarray(der.length - 33).toString("hex"));
  const tool = fs.readFileSync(path.join(ROOT, "tools/add_release.py"), "utf8");
  assert.equal(release.KRUX_KEY, /SIGNER_PUBKEY = "([0-9a-f]{66})"/.exec(tool)[1]);
});

test("the signature library is noble-secp256k1 3.2.0, unchanged apart from its two exports", () => {
  const text = fs.readFileSync(path.join(ROOT, "src/noble-secp256k1.js"), "utf8");
  const begin = "// ---- noble-secp256k1 index.js begins ----\n", end = "// ---- noble-secp256k1 index.js ends ----\n";
  let lib = text.slice(text.indexOf(begin) + begin.length, text.indexOf(end));
  assert.equal(lib.split("\nconst __TEST = ").length, 2);
  lib = lib.replace("\nconst __TEST = ", "\nexport const __TEST = ").replace("var api = Object.freeze({ verify: verify });",
    "export { etc, getPublicKey, getSharedSecret, hash, hashes, keygen, Point, recoverPublicKey, recoverPublicKeyAsync, schnorr, sign, signAsync, Signature, utils, verify, verifyAsync, };");
  assert.equal(digest(lib).toString("hex"), "ba5aadb469e9208f2da1c9878ab6bb93d2c894f84e6c7ebf9dbf9462741b9fb7");
  // The whole file, wrapper included, is what tools/vendor_noble.py wrote.
  assert.equal(digest(text).toString("hex"), "7a3cacbb8e6fbb040075593df7d105b2448f8a21f0b4b60d9c622d2c3e98bf8f");
  // Only verify leaves the wrapper.
  assert.deepEqual(Object.keys(require("../src/noble-secp256k1.js")), ["verify"]);
});

test("Krux's real v26.11.0 files are accepted, and each board's file in the zip is the pinned one", { skip: !haveOfficial }, async () => {
  const read = (n) => file(n, fs.readFileSync(path.join(OFFICIAL, n)));
  const files = [read(`krux-${RELEASE}.zip`), read("SHA256SUMS"), read("SHA256SUMS.sig")];
  const checked = await release.checkSigned(files);
  assert.equal(checked.version, RELEASE);
  assert.equal(checked.scheme, "SHA256SUMS");
  assert.equal(checked.sha256, releases[RELEASE].zipSha256);
  for (const id of Object.keys(releases[RELEASE].boards)) {
    assert.deepEqual(await release.fromSignedZip(checked, id), kfpkg(id));
  }
  // Changing the caller's bytes after the check does not change what is read.
  files[0].bytes.fill(0);
  assert.deepEqual(await release.fromSignedZip(checked, "maixpy_dock"), kfpkg("maixpy_dock"));
  // One changed byte in the zip or in SHA256SUMS, and nothing is accepted.
  for (const which of [0, 1]) {
    const again = [read(`krux-${RELEASE}.zip`), read("SHA256SUMS"), read("SHA256SUMS.sig")];
    again[which].bytes[again[which].bytes.length >> 1] ^= 1;
    await assert.rejects(release.checkSigned(again), bad);
  }
});

test("Krux's older signature on a zip (v26.08.0, krux-vX.zip.sig) verifies with the page's key", () => {
  const sig = new Uint8Array(fs.readFileSync(path.join(__dirname, "fixtures/krux-v26.08.0.zip.sig")));
  // SHA-256 of krux-v26.08.0.zip, from Krux's krux-v26.08.0.zip.sha256.txt
  const hash = Uint8Array.from(Buffer.from("65b99bf6adf67b8105f665e5ae3fb34f183a53235debebc75250f8c815159b06", "hex"));
  assert.equal(release._verifyDigest(sig, hash, release.KRUX_KEY), true);
  hash[0] ^= 1;
  assert.equal(release._verifyDigest(sig, hash, release.KRUX_KEY), false);
});

test("files signed with another key are refused by the page", async () => {
  const r = fakeRelease();
  // The same files pass with the key that signed them, so only the key differs.
  assert.equal((await withTestKey(r.files())).version, "v9.9.9");
  await assert.rejects(release.checkSigned(r.files()), (e) => bad(e) && /not signed by Krux/.test(e.message));
  await assert.rejects(release.checkSigned([file("krux-v9.9.9.zip", r.zip), file("krux-v9.9.9.zip.sig", r.zipSig)]), bad);
});

test("a signed release is read from the folder inside the zip, and a board it lacks is said plainly", async () => {
  const r = fakeRelease();
  const checked = await withTestKey(r.files());
  assert.deepEqual(await release.fromSignedZip(checked, "maixpy_dock"), kfpkg("maixpy_dock"));
  await assert.rejects(release.fromSignedZip(checked, "maixpy_tzt"), (e) => bad(e) && /v9\.9\.9 has no firmware/.test(e.message));
  // The older way: krux-vX.zip.sig over the zip itself.
  const old = await withTestKey([file("krux-v9.9.9.zip", r.zip), file("krux-v9.9.9.zip.sig", r.zipSig)]);
  assert.equal(old.scheme, "zip.sig");
  assert.equal(old.version, "v9.9.9");
  // The zip's own file name says nothing: a renamed zip shows its real version.
  const renamed = await withTestKey([file("krux-v99.0.0.zip", r.zip), file("SHA256SUMS", r.sums), file("SHA256SUMS.sig", r.sig)]);
  assert.equal(renamed.version, "v9.9.9");
});

test("a changed zip, SHA256SUMS or signature is refused", async () => {
  const r = fakeRelease();
  const flip = (b, at) => { const c = Uint8Array.from(b); c[at] ^= 1; return c; };
  await assert.rejects(withTestKey(r.files({ zip: flip(r.zip, r.zip.length >> 1) })), bad);
  await assert.rejects(withTestKey(r.files({ sums: flip(r.sums, 10) })), bad);
  await assert.rejects(withTestKey(r.files({ sig: flip(r.sig, r.sig.length - 1) })), bad);
  // A good signature for another zip.
  const other = fakeRelease("v9.9.8");
  await assert.rejects(withTestKey([file("krux-v9.9.9.zip", r.zip), file("SHA256SUMS", other.sums), file("SHA256SUMS.sig", other.sig)]), bad);
  await assert.rejects(withTestKey([file("krux-v9.9.9.zip", r.zip), file("krux-v9.9.9.zip.sig", other.zipSig)]), bad);
});

test("SHA256SUMS must list the zip once, as krux-vX.zip, matching the folder inside it", async () => {
  for (const listedAs of ["krux-v9.9.8.zip", "evil.zip", "krux-v9.9.9.zip.bak"]) {
    const r = fakeRelease("v9.9.9", { listedAs });
    await assert.rejects(withTestKey(r.files()), bad, listedAs);
  }
  const r = fakeRelease();
  const line = `${digest(r.zip).toString("hex")}  krux-v9.9.9.zip\n`;
  const twice = Buffer.from(line + line);
  await assert.rejects(withTestKey(r.files({ sums: twice, sig: sign(twice) })), bad);
  // The same name listed again under another hash.
  const clash = Buffer.from(line + `${"1".repeat(64)}  krux-v9.9.9.zip\n`);
  await assert.rejects(withTestKey(r.files({ sums: clash, sig: sign(clash) })), bad);
  const clashFirst = Buffer.from(`${"1".repeat(64)}  krux-v9.9.9.zip\n` + line);
  await assert.rejects(withTestKey(r.files({ sums: clashFirst, sig: sign(clashFirst) })), bad);
  // Two krux folders in one zip.
  const mixed = fakeRelease("v9.9.9", { entries: [
    { name: "krux-v9.9.9/maixpy_dock/kboot.kfpkg", data: kfpkg("maixpy_dock") },
    { name: "krux-v1.0.0/maixpy_dock/kboot.kfpkg", data: kfpkg("maixpy_dock") }] });
  await assert.rejects(withTestKey(mixed.files()), bad);
  await assert.rejects(withTestKey([file("krux-v9.9.9.zip", mixed.zip), file("krux-v9.9.9.zip.sig", mixed.zipSig)]), bad);
});

test("a missing file is named, and nothing passes without a signature", async () => {
  const r = fakeRelease();
  const zip = file("krux-v9.9.9.zip", r.zip), sums = file("SHA256SUMS", r.sums), sig = file("SHA256SUMS.sig", r.sig);
  await assert.rejects(withTestKey([]), bad);
  await assert.rejects(withTestKey([zip]), (e) => bad(e) && /missing/.test(e.message));
  await assert.rejects(withTestKey([zip, sums]), (e) => bad(e) && /SHA256SUMS\.sig is missing/.test(e.message));
  await assert.rejects(withTestKey([zip, sig]), (e) => bad(e) && /SHA256SUMS is missing/.test(e.message));
  await assert.rejects(withTestKey([sums, sig]), bad);
  await assert.rejects(withTestKey([zip, zip, sums, sig]), bad);
  // Browsers name a second download "SHA256SUMS (1)", which still counts.
  assert.equal((await withTestKey([zip, file("SHA256SUMS (1)", r.sums), file("SHA256SUMS (1).sig", r.sig)])).version, "v9.9.9");
});

test("a signature that is not strict DER is refused, and a high s is accepted as openssl does", async () => {
  const r = fakeRelease();
  // A signature whose r and s both fit 32 bytes with the top bit clear, so
  // each broken form below differs from a good one by exactly one thing.
  let der, compact;
  for (let i = 0; i < 200; i++) {
    der = sign(r.sums);
    compact = release._derToCompact(der);
    if (der.length === 70 && compact[0] && compact[0] < 0x80 && compact[32] && compact[32] < 0x80) break;
  }
  assert.equal(der.length, 70);
  const withSig = (sig) => withTestKey(r.files({ sig }));
  // DER for given r and s, as numbers.
  const enc = (n) => { let h = n.toString(16); if (h.length % 2) h = "0" + h; let b = Buffer.from(h, "hex"); if (b[0] & 0x80) b = Buffer.concat([Buffer.from([0]), b]); return Buffer.concat([Buffer.from([2, b.length]), b]); };
  const seq = (...parts) => { const body = Buffer.concat(parts); return new Uint8Array(Buffer.concat([Buffer.from([0x30, body.length]), body])); };
  const rn = BigInt("0x" + Buffer.from(compact.subarray(0, 32)).toString("hex"));
  const sn = BigInt("0x" + Buffer.from(compact.subarray(32)).toString("hex"));
  assert.equal((await withSig(seq(enc(rn), enc(sn)))).version, "v9.9.9");
  assert.equal((await withSig(seq(enc(rn), enc(N - sn)))).version, "v9.9.9");     // high s
  const pad = (n) => { const e = enc(n); return Buffer.concat([Buffer.from([2, e[1] + 1, 0]), e.subarray(2)]); };
  for (const broken of [
    new Uint8Array([...der, 0]),                                   // a byte after it
    seq(enc(rn), enc(sn), Buffer.from([0])),                       // a byte inside, after s
    seq(pad(rn), enc(sn)),                                         // a padded number
    seq(enc(rn), enc(sn), Buffer.from([2, 1, 1])),                 // a third number
    seq(enc(0n), enc(sn)),                                         // r is zero
    seq(enc(rn), enc(N)),                                          // s is the curve order
    seq(enc(rn + N), enc(sn)),                                     // r too large
    seq(Buffer.from([2, 33, 1, ...compact.subarray(0, 32)]), enc(sn)),  // 33 bytes, not a zero first
    new Uint8Array([0x31, ...der.subarray(1)]),                    // not a sequence
    new Uint8Array(0),
  ]) {
    await assert.rejects(withSig(broken), bad);
  }
  // A negative number: the top bit set with no zero in front.
  const neg = seq(Buffer.from([2, 32, 0x80, ...compact.subarray(1, 32)]), enc(sn));
  assert.equal(release._derToCompact(neg), null);
});

test("files too large to be Krux's are refused before they are hashed", async () => {
  const r = fakeRelease();
  const tooLarge = (e) => bad(e) && /too large/.test(e.message);
  await assert.rejects(withTestKey(r.files({ sums: Buffer.concat([r.sums, Buffer.alloc(64 * 1024)]) })), tooLarge);
  await assert.rejects(withTestKey(r.files({ sig: new Uint8Array(129) })), tooLarge);
});

test("the page and add_release read SHA256SUMS by the same rule", async () => {
  const r = fakeRelease();
  const h = digest(r.zip).toString("hex"), o = "1".repeat(64), z = "krux-v9.9.9.zip";
  const cases = [
    [`${h}  ${z}\n`, true],
    [`${h}  ${z}`, true],
    [`${h} *${z}\r\n`, true],
    [`${o}  other.txt\n\n${h}  ${z}\n`, true],
    [`${h}  ${z}\n${o}\t${z}\n`, false],
    [`${h}  ${z}\nnot a line\n`, false],
    [`${h}\t${z}\n`, false],
    [`${o}  other.txt\n${o}  other.txt\n${h}  ${z}\n`, false],
    [`${o}  ${z}\n${h}  ${z}\n`, false],
    [`${h}  ${z}\n${h}  copy.zip\n`, false],
    [`${h}  ${z}\x0b\n`, false],
    [`${o}  other\x1ctxt\n${h}  ${z}\n`, false],
    [`\ufeff${h}  ${z}\n`, false],
    [`${o}  caf\u00e9.txt\n${h}  ${z}\n`, false],
  ];
  // Raw bytes on both sides, so the decoders are compared too.
  const py = `import sys, json; sys.path.insert(0, sys.argv[1]); import add_release as a
out = []
for raw in json.loads(sys.stdin.read()):
    try: out.append(a.listed_hash(bytes.fromhex(raw), "${z}") == "${h}")
    except a.Refused: out.append(False)
print(json.dumps(out))`;
  const done = spawnSync("python3", ["-I", "-c", py, path.join(ROOT, "tools")], { input: JSON.stringify(cases.map((c) => Buffer.from(c[0]).toString("hex"))), encoding: "utf8" });
  assert.equal(done.status, 0, done.stderr);
  const tool = JSON.parse(done.stdout);
  for (let i = 0; i < cases.length; i++) {
    const sums = Buffer.from(cases[i][0]);
    const page = await withTestKey(r.files({ sums, sig: sign(sums) })).then(() => true, () => false);
    assert.equal(page, cases[i][1], `page, case ${i}`);
    assert.equal(tool[i], cases[i][1], `add_release, case ${i}`);
  }
});

test("every signature chosen must be good, even one not needed", async () => {
  const r = fakeRelease(), other = fakeRelease("v9.9.8");
  const good = await withTestKey([...r.files(), file("krux-v9.9.9.zip.sig", r.zipSig)]);
  assert.equal(good.scheme, "SHA256SUMS");
  await assert.rejects(withTestKey([...r.files(), file("krux-v9.9.9.zip.sig", other.zipSig)]), bad);
  await assert.rejects(withTestKey([...r.files(), file("krux-v9.9.9.zip.sig", new Uint8Array(70))]), bad);
});

test("a missing companion file is named from the names alone, before anything is read", () => {
  const named = (...names) => names.map((name) => ({ name }));
  assert.throws(() => release.sortFiles(named("krux-v9.9.9.zip")), /SHA256SUMS and SHA256SUMS\.sig are missing/);
  assert.throws(() => release.sortFiles(named("krux-v9.9.9.zip", "SHA256SUMS")), /SHA256SUMS\.sig is missing/);
  assert.throws(() => release.sortFiles(named("krux-v9.9.9.zip", "SHA256SUMS.sig")), /SHA256SUMS is missing/);
  release.sortFiles(named("krux-v9.9.9.zip", "krux-v9.9.9.zip.sig"));
  assert.ok(Object.isFrozen(release.LIMITS));
});

test("only Krux's files are picked out of a larger choice, and the page cannot pass its own key", () => {
  const chosen = [{ name: "photo.jpg" }, { name: "krux-v9.9.9.zip" }, { name: "notes.txt" }, { name: "SHA256SUMS" }, { name: "SHA256SUMS (1).sig" }];
  const kinds = release.sortFiles(chosen);
  assert.deepEqual([kinds.zip, kinds.sums, kinds.sumsSig, kinds.zipSig], [chosen[1], chosen[3], chosen[4], null]);
  assert.deepEqual(release.LIMITS, { zip: 256 * 1024 * 1024, sums: 64 * 1024, sumsSig: 128, zipSig: 128 });
  assert.throws(() => release.sortFiles([{ name: "krux-v1.0.0.zip" }, { name: "krux-v2.0.0.zip" }]), bad);
  // In the page the module is the browser global, which has no test parts.
  const g = globalThis.KruxRelease;
  assert.ok(Object.isFrozen(g) && g.checkSigned === release.checkSigned);
  for (const k of ["_checkSignedWith", "_verifyDigest", "_derToCompact"]) assert.equal(g[k], undefined, k);
});

// ---- tools/add_release.py: what gets pinned in the first place ----------

// A copy of the tool and the key in a temp folder, so a run that wrongly
// succeeds can never touch this repo's firmware or pins.
function sandbox() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "krux-add-release-"));
  fs.mkdirSync(path.join(dir, "tools"));
  fs.mkdirSync(path.join(dir, "keys"));
  fs.mkdirSync(path.join(dir, "src"));
  fs.copyFileSync(path.join(ROOT, "tools/add_release.py"), path.join(dir, "tools/add_release.py"));
  fs.copyFileSync(path.join(ROOT, "keys/selfcustody.pem"), path.join(dir, "keys/selfcustody.pem"));
  fs.mkdirSync(path.join(dir, "in"));
  return dir;
}

function run(dir) {
  const done = spawnSync("python3", [path.join(dir, "tools/add_release.py"), "--from-dir", path.join(dir, "in")], { encoding: "utf8" });
  const wrote = fs.existsSync(path.join(dir, "firmware")) || fs.existsSync(path.join(dir, "src/releases.js"));
  return { code: done.status, err: done.stderr, wrote };
}

function officialSums(dir) {
  fs.copyFileSync(path.join(OFFICIAL, "SHA256SUMS"), path.join(dir, "in/SHA256SUMS"));
  fs.copyFileSync(path.join(OFFICIAL, "SHA256SUMS.sig"), path.join(dir, "in/SHA256SUMS.sig"));
}

test("add_release: the real release is accepted", { skip: !haveOfficial }, () => {
  const dir = sandbox();
  officialSums(dir);
  fs.copyFileSync(path.join(OFFICIAL, `krux-${RELEASE}.zip`), path.join(dir, `in/krux-${RELEASE}.zip`));
  const r = run(dir);
  assert.equal(r.code, 0, r.err);
  assert.equal(fs.readFileSync(path.join(dir, "src/releases.js"), "utf8"), fs.readFileSync(path.join(ROOT, "src/releases.js"), "utf8"));
  fs.rmSync(dir, { recursive: true });
});

test("add_release: a zip that is not the signed one is refused and nothing is written", { skip: !haveOfficial }, () => {
  const dir = sandbox();
  officialSums(dir);
  fs.writeFileSync(path.join(dir, `in/krux-${RELEASE}.zip`), makeZip([{ name: `krux-${RELEASE}/maixpy_dock/kboot.kfpkg`, data: Buffer.alloc(32) }]));
  const r = run(dir);
  assert.equal(r.code, 1);
  assert.match(r.err, /does not match SHA256SUMS/);
  assert.equal(r.wrote, false);
  fs.rmSync(dir, { recursive: true });
});

test("add_release: a changed SHA256SUMS is refused and nothing is written", { skip: !haveOfficial }, () => {
  const dir = sandbox();
  officialSums(dir);
  const zip = makeZip([{ name: `krux-${RELEASE}/maixpy_dock/kboot.kfpkg`, data: Buffer.alloc(32) }]);
  fs.writeFileSync(path.join(dir, `in/krux-${RELEASE}.zip`), zip);
  // SHA256SUMS rewritten to list the attacker's zip; the old signature no longer fits.
  const hash = require("node:crypto").createHash("sha256").update(zip).digest("hex");
  fs.writeFileSync(path.join(dir, "in/SHA256SUMS"), `${hash}  krux-${RELEASE}.zip\n`);
  const r = run(dir);
  assert.equal(r.code, 1);
  assert.match(r.err, /not a valid signature/);
  assert.equal(r.wrote, false);
  fs.rmSync(dir, { recursive: true });
});

test("add_release: a signature made with another key is refused and nothing is written", () => {
  const dir = sandbox();
  const zip = makeZip([{ name: `krux-${RELEASE}/maixpy_dock/kboot.kfpkg`, data: Buffer.alloc(32) }]);
  fs.writeFileSync(path.join(dir, `in/krux-${RELEASE}.zip`), zip);
  const hash = require("node:crypto").createHash("sha256").update(zip).digest("hex");
  fs.writeFileSync(path.join(dir, "in/SHA256SUMS"), `${hash}  krux-${RELEASE}.zip\n`);
  // A correct signature over this SHA256SUMS, by a key that is not Krux's.
  const key = path.join(dir, "other.pem");
  execFileSync("openssl", ["ecparam", "-name", "secp256k1", "-genkey", "-noout", "-out", key]);
  execFileSync("openssl", ["dgst", "-sha256", "-sign", key, "-out", path.join(dir, "in/SHA256SUMS.sig"), path.join(dir, "in/SHA256SUMS")]);
  const r = run(dir);
  assert.equal(r.code, 1);
  assert.match(r.err, /not a valid signature/);
  assert.equal(r.wrote, false);
  fs.rmSync(dir, { recursive: true });
});

test("add_release: a swapped key file is refused", () => {
  const dir = sandbox();
  const key = path.join(dir, "other.pem");
  execFileSync("openssl", ["ecparam", "-name", "secp256k1", "-genkey", "-noout", "-out", key]);
  execFileSync("openssl", ["ec", "-in", key, "-pubout", "-conv_form", "compressed", "-out", path.join(dir, "keys/selfcustody.pem")], { stdio: "ignore" });
  fs.writeFileSync(path.join(dir, `in/krux-${RELEASE}.zip`), makeZip([{ name: "x", data: Buffer.alloc(1) }]));
  fs.writeFileSync(path.join(dir, "in/SHA256SUMS"), "x\n");
  fs.writeFileSync(path.join(dir, "in/SHA256SUMS.sig"), "x");
  const r = run(dir);
  assert.equal(r.code, 1);
  assert.match(r.err, /not the Krux release key/);
  assert.equal(r.wrote, false);
  fs.rmSync(dir, { recursive: true });
});

test("add_release: SHA256SUMS that names the zip twice is refused", () => {
  const py = `import sys; sys.path.insert(0, sys.argv[1]); import add_release as a
a.listed_hash(b"${"a".repeat(64)}  krux-v1.0.0.zip\\n", "krux-v1.0.0.zip")
for text in [b"${"a".repeat(64)}  krux-v1.0.0.zip\\n${"b".repeat(64)}  krux-v1.0.0.zip\\n", b"${"a".repeat(64)}  krux-v1.0.0.zip\\n${"a".repeat(64)} *krux-v1.0.0.zip\\n"]:
    try: a.listed_hash(text, "krux-v1.0.0.zip")
    except a.Refused: continue
    sys.exit("accepted")`;
  const done = spawnSync("python3", ["-I", "-c", py, path.join(ROOT, "tools")], { encoding: "utf8" });
  assert.equal(done.status, 0, done.stderr);
});

test("add_release: a zip with two krux folders and an oversized SHA256SUMS are refused, as the page refuses them", () => {
  const py = `import sys, io, zipfile; sys.path.insert(0, sys.argv[1]); import add_release as a
buf = io.BytesIO()
with zipfile.ZipFile(buf, "w") as z:
    z.writestr("krux-v1.0.0/maixpy_dock/kboot.kfpkg", b"x")
    z.writestr("krux-v2.0.0/maixpy_dock/kboot.kfpkg", b"y")
try: a.read_boards(buf.getvalue(), "v1.0.0")
except a.Refused as e: print(e)
else: sys.exit("accepted")`;
  const done = spawnSync("python3", ["-I", "-c", py, path.join(ROOT, "tools")], { encoding: "utf8" });
  assert.equal(done.status, 0, done.stderr);
  assert.match(done.stdout, /more than one krux-vX folder/);
  const dir = sandbox();
  fs.writeFileSync(path.join(dir, `in/krux-${RELEASE}.zip`), makeZip([{ name: `krux-${RELEASE}/maixpy_dock/kboot.kfpkg`, data: Buffer.alloc(32) }]));
  fs.writeFileSync(path.join(dir, "in/SHA256SUMS"), Buffer.alloc(64 * 1024 + 1, 0x61));
  fs.writeFileSync(path.join(dir, "in/SHA256SUMS.sig"), "x");
  const r = run(dir);
  assert.equal(r.code, 1);
  assert.match(r.err, /too large/);
  assert.equal(r.wrote, false);
  fs.rmSync(dir, { recursive: true });
});

test("add_release: a zip entry name Python would read differently from the page is refused", () => {
  const py = `import sys, io, zipfile, struct, binascii; sys.path.insert(0, sys.argv[1]); import add_release as a
def zip_with(name, extra=b""):
    buf = io.BytesIO()
    with zipfile.ZipFile(buf, "w") as z:
        info = zipfile.ZipInfo(name); info.extra = extra
        z.writestr(info, b"x")
    return buf.getvalue()
plain = "krux-v1.0.0/maixpy_cube/kboot.kfpkg"
real = "krux-v1.0.0/maixpy_dock/kboot.kfpkg".encode()
up = struct.pack("<BL", 1, binascii.crc32(plain.encode())) + real
cases = [zip_with(plain, struct.pack("<HH", 0x7075, len(up)) + up), zip_with("krux-v1.0.0/maixpy_dock/kboot.kfpkg#.txt").replace(b"kfpkg#.txt", b"kfpkg\\x00.txt"), zip_with("krux-v1.0.0/caf\\u00e9.txt")]
assert a.read_boards(zip_with(plain), "v1.0.0").keys() == {"maixpy_cube"}
# Python before 3.12 ignores the Unicode Path field and so reads the plain
# name, as the page does: refused or the plain Cube entry are both right.
try: got = a.read_boards(cases[0], "v1.0.0")
except a.Refused as e: print(e)
else: assert got.keys() == {"maixpy_cube"}, got.keys(); print("read differently: no, plain name")
for data in cases[1:]:
    try: a.read_boards(data, "v1.0.0")
    except a.Refused as e: print(e)
    else: sys.exit("accepted")
assert a.BOARD_DIR.fullmatch("maixpy_dock\\n") is None
buf = io.BytesIO()
with zipfile.ZipFile(buf, "w") as z: z.writestr("krux-v1.0.0/maixpy_dock\\n/kboot.kfpkg", b"x")
try: a.read_boards(buf.getvalue(), "v1.0.0")
except a.Refused as e: print("newline refused:", e)`;
  const done = spawnSync("python3", ["-I", "-c", py, path.join(ROOT, "tools")], { encoding: "utf8" });
  assert.equal(done.status, 0, done.stderr);
  assert.equal((done.stdout.match(/read differently/g) || []).length, 3);
  assert.match(done.stdout, /newline refused: the zip holds no <board>\/kboot\.kfpkg/);
});

test("the missing files message names the older two-file choice too", () => {
  assert.throws(() => release.sortFiles([{ name: "krux-v9.9.9.zip" }]), /choose the zip and its \.zip\.sig/);
});

test("add_release: each input is read from disk exactly once", { skip: !haveOfficial }, () => {
  const dir = sandbox();
  officialSums(dir);
  fs.copyFileSync(path.join(OFFICIAL, `krux-${RELEASE}.zip`), path.join(dir, `in/krux-${RELEASE}.zip`));
  // Run the tool with Python's own record of every file it opens.
  const harness = `
import collections, json, runpy, sys
opened = collections.Counter()
def hook(event, args):
    if event == "open" and isinstance(args[0], str):
        opened[args[0]] += 1
sys.addaudithook(hook)
sys.argv = [sys.argv[1], "--from-dir", sys.argv[2]]
try:
    runpy.run_path(sys.argv[0], run_name="__main__")
except SystemExit as done:
    code = done.code
print(json.dumps({"code": code, "opened": opened}))
`;
  const out = execFileSync("python3", ["-c", harness, path.join(dir, "tools/add_release.py"), path.join(dir, "in")], { encoding: "utf8" });
  const result = JSON.parse(out.trim().split("\n").pop());
  assert.equal(result.code, 0);
  const real = (p) => fs.realpathSync(p);
  const counts = {};
  for (const [name, n] of Object.entries(result.opened)) {
    try { counts[real(name)] = (counts[real(name)] || 0) + n; } catch (e) { /* a temp file that is gone */ }
  }
  for (const input of [`in/krux-${RELEASE}.zip`, "in/SHA256SUMS", "in/SHA256SUMS.sig", "keys/selfcustody.pem"]) {
    assert.equal(counts[real(path.join(dir, input))], 1, input);
  }
  fs.rmSync(dir, { recursive: true });
});

test("add_release: a pin file it cannot read stops the run with nothing changed", { skip: !haveOfficial }, () => {
  const dir = sandbox();
  officialSums(dir);
  fs.copyFileSync(path.join(OFFICIAL, `krux-${RELEASE}.zip`), path.join(dir, `in/krux-${RELEASE}.zip`));
  fs.writeFileSync(path.join(dir, "src/releases.js"), "var RELEASES = oops;\n");
  const done = spawnSync("python3", [path.join(dir, "tools/add_release.py"), "--from-dir", path.join(dir, "in")], { encoding: "utf8" });
  assert.equal(done.status, 1);
  assert.match(done.stderr, /not in the shape/);
  assert.equal(fs.existsSync(path.join(dir, "firmware")), false);
  assert.equal(fs.readFileSync(path.join(dir, "src/releases.js"), "utf8"), "var RELEASES = oops;\n");
  fs.rmSync(dir, { recursive: true });
});

test("add_release: a run that fails while writing the pins puts the old firmware back", { skip: !haveOfficial }, () => {
  const dir = sandbox();
  officialSums(dir);
  fs.copyFileSync(path.join(OFFICIAL, `krux-${RELEASE}.zip`), path.join(dir, `in/krux-${RELEASE}.zip`));
  // A folder for this version is already there, and the pins cannot be written.
  const old = path.join(dir, "firmware", RELEASE);
  fs.mkdirSync(old, { recursive: true });
  fs.writeFileSync(path.join(old, "marker.txt"), "old");
  const pinsBefore = fs.existsSync(path.join(dir, "src/releases.js")) ? fs.readFileSync(path.join(dir, "src/releases.js"), "utf8") : null;
  fs.mkdirSync(path.join(dir, "src/.releases.js.new"));
  const done = spawnSync("python3", [path.join(dir, "tools/add_release.py"), "--from-dir", path.join(dir, "in")], { encoding: "utf8" });
  assert.notEqual(done.status, 0);
  assert.deepEqual(fs.readdirSync(path.join(dir, "firmware")), [RELEASE]);
  assert.deepEqual(fs.readdirSync(old), ["marker.txt"]);
  const pinsAfter = fs.existsSync(path.join(dir, "src/releases.js")) ? fs.readFileSync(path.join(dir, "src/releases.js"), "utf8") : null;
  assert.equal(pinsAfter, pinsBefore);
  fs.rmSync(dir, { recursive: true });
});
