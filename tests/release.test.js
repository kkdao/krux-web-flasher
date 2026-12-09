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

// ---- the offline copy: Krux's own release zip, chosen by the user --------

test("a zip that is not Krux's signed one is refused, even with the right files inside", async () => {
  const lookalike = makeZip(Object.keys(releases[RELEASE].boards).map((id) =>
    ({ name: `krux-${RELEASE}/${id}/kboot.kfpkg`, data: kfpkg(id) })));
  await assert.rejects(release.checkKruxZip(lookalike), bad);
  await assert.rejects(release.checkKruxZip(new Uint8Array(0)), bad);
});

test("Krux's own release zip is accepted and every board's file is read from it", { skip: !haveOfficial }, async () => {
  const zip = new Uint8Array(fs.readFileSync(path.join(OFFICIAL, `krux-${RELEASE}.zip`)));
  const checked = await release.checkKruxZip(zip);
  assert.equal(checked.version, RELEASE);
  assert.equal(checked.sha256, releases[RELEASE].zipSha256);
  for (const id of Object.keys(releases[RELEASE].boards)) {
    assert.deepEqual(await release.fromKruxZip(checked, id), kfpkg(id));
  }
  const changed = zip.slice();
  changed[zip.length >> 1] ^= 1;
  await assert.rejects(release.checkKruxZip(changed), bad);
  // Changing the caller's bytes after the check does not change what is read.
  zip.fill(0);
  assert.deepEqual(await release.fromKruxZip(checked, "maixpy_dock"), kfpkg("maixpy_dock"));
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
