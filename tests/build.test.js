"use strict";

// The built pages: what is in them, what they may reach, and that the same
// sources always give the same bytes.

const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const { createHash } = require("node:crypto");
const { execFileSync } = require("node:child_process");

const releases = require("../src/releases.js");

const ROOT = path.join(__dirname, "..");
const RELEASE = "v26.11.0";
const SITE = path.join(ROOT, "dist/site/index.html");
const DEMO = path.join(ROOT, "dist/site/demo.html");
const OFFLINE = path.join(ROOT, `dist/krux-web-flasher-${RELEASE}.html`);

const sha256 = (data) => createHash("sha256").update(data).digest("hex");
const build = () => execFileSync("python3", [path.join(ROOT, "tools/build.py")], { encoding: "utf8" });

const first = build();
const pages = { site: fs.readFileSync(SITE, "utf8"), demo: fs.readFileSync(DEMO, "utf8"), offline: fs.readFileSync(OFFLINE, "utf8") };

// The only addresses a page may name: one link a person clicks, and the
// name of the SVG format (a label, not something that is fetched).
const ALLOWED = [
  "https://selfcustody.github.io/krux/getting-started/features/sd-card-update/",
  "https://github.com/kkdao/krux-web-flasher/releases/latest",  // a link to the offline copy
  "https://github.com/selfcustody/krux/releases/latest",  // Krux's release page
  "http://www.w3.org/2000/svg",
  "https://github.com/loboris",      // in the ktool copyright notice, a comment
  // in noble-secp256k1's comments and license
  "https://paulmillr.com",
  "https://eprint.iacr.org/2015/1060",
  "https://github.com/bitcoin/bips/blob/master/bip-0340.mediawiki",
  "https://secg.org/sec1-v2.pdf",
  "https://tches.iacr.org/index.php/TCHES/article/view/7337/6509.",
];

function policy(page) {
  const m = /<meta http-equiv="Content-Security-Policy" content="([^"]+)">/.exec(page);
  assert.ok(m, "the page has no content security policy");
  const out = {};
  m[1].split("; ").forEach((part) => { const [name, ...rest] = part.split(" "); out[name] = rest; });
  return out;
}

function inlineScripts(page) {
  const out = [];
  page.replace(/<script>([\s\S]*?)<\/script>/g, (_, body) => { out.push(body); return ""; });
  return out;
}

test("building twice gives the same bytes", () => {
  assert.equal(build(), first);
  assert.equal(fs.readFileSync(OFFLINE, "utf8"), pages.offline);
  assert.equal(fs.readFileSync(SITE, "utf8"), pages.site);
});

for (const [name, page] of Object.entries(pages)) {
  test(`${name}: names no address outside the allowed links`, () => {
    const found = page.match(/\b(?:https?|wss?|ftp):\/\/[^\s"'<>)]+/g) || [];
    for (const url of found) assert.ok(ALLOWED.includes(url), `unexpected address ${url}`);
    assert.ok(!/\/\/[a-z0-9-]+\.[a-z]{2,}\//i.test(page.replace(/https?:\/\/[^\s"'<>)]+/g, "")), "a scheme-less address");
  });

  test(`${name}: has no way to load or send anything else`, () => {
    for (const word of ["XMLHttpRequest", "WebSocket", "EventSource", "sendBeacon", "importScripts", "import(", "<iframe", "<object", "<embed", "<link", "@import", "url("]) {
      assert.ok(!page.includes(word), `the page contains ${word}`);
    }
    assert.ok(!/<script[^>]*\ssrc=/.test(page), "a script loads from a file");
    assert.ok(!/<img[^>]*\ssrc=/.test(page), "an image is written into the page markup");
    const fetches = page.match(/fetch\([^)]*\)/g) || [];
    // The one request the page makes: a path under its own folder, and a
    // redirect to anywhere else is an error, not something to follow.
    for (const call of fetches) {
      assert.match(call, /^fetch\("firmware\/" \+ version \+ "\/" \+ board\.id \+ "\/kboot\.kfpkg", \{[^}]*redirect: "error"[^}]*\}\)$/);
    }
    assert.ok(name === "offline" || fetches.length === 1);
  });

  test(`${name}: the policy allows exactly the scripts and style in the page`, () => {
    const csp = policy(page);
    assert.deepEqual(csp["default-src"], ["'none'"]);
    assert.deepEqual(csp["img-src"], ["data:"]);
    assert.deepEqual(csp["base-uri"], ["'none'"]);
    assert.deepEqual(csp["form-action"], ["'none'"]);
    assert.deepEqual(csp["connect-src"], [name === "offline" ? "'none'" : "'self'"]);
    const hashes = inlineScripts(page).map((body) => "'sha256-" + createHash("sha256").update(body).digest("base64") + "'");
    assert.deepEqual(csp["script-src"].slice().sort(), hashes.slice().sort());
    const style = /<style>([\s\S]*?)<\/style>/.exec(page)[1];
    assert.deepEqual(csp["style-src"], ["'sha256-" + createHash("sha256").update(style).digest("base64") + "'"]);
    assert.ok(!/\sstyle="/.test(page), "an inline style attribute");
    assert.ok(!/\son[a-z]+="/.test(page), "an inline event handler");
  });
}

test("the offline copy carries no firmware, and the website's firmware matches the pins", () => {
  // The offline copy installs only from Krux's own release zip, chosen by the user.
  for (const page of Object.values(pages)) assert.ok(!page.includes("application/octet-stream"));
  assert.ok(fs.statSync(OFFLINE).size < 1024 * 1024);
  const pins = releases[RELEASE].boards;
  for (const id of Object.keys(pins)) {
    const beside = fs.readFileSync(path.join(ROOT, "dist/site/firmware", RELEASE, id, "kboot.kfpkg"));
    assert.equal(sha256(beside), pins[id].kfpkgSha256);
  }
});

test("the pretend board is only in the demo page", () => {
  assert.ok(pages.demo.includes("KruxFake"));
  assert.ok(!pages.site.includes("KruxFake"));
  assert.ok(!pages.offline.includes("KruxFake"));
  assert.ok(!pages.site.includes("demo-bar"));
  assert.ok(!pages.offline.includes("demo-bar"));
});

// ---- the demo page never reaches a real board ---------------------------

// Runs demo/demo.js the way the demo page does, with a stand in for the
// browser whose "real" USB serial counts every time it is asked for a port.
function runDemo(hash) {
  const vm = require("node:vm");
  let asked = 0;
  const real = { requestPort: async () => { asked++; throw new Error("the real port list was opened"); } };
  const element = () => ({ setAttribute() {}, appendChild() {}, addEventListener() {}, className: "", textContent: "" });
  const navigator = { serial: real };
  const window = {
    KruxBoards: require("../src/boards.js"),
    KruxFake: require("./fake-k210.js"),
  };
  const context = {
    window, navigator, DOMException,
    location: { hash, reload() {} },
    document: { createElement: element, body: { insertBefore() {}, firstChild: null } },
  };
  let error = null;
  try { vm.runInNewContext(fs.readFileSync(path.join(ROOT, "demo/demo.js"), "utf8"), context); } catch (e) { error = e; }
  return { navigator, window, error, asked: () => asked, real };
}

test("the demo puts the real USB serial out of reach, whatever its address says", async () => {
  for (const hash of ["", "#board=maixpy_dock&case=ok", "#board=%E0%A4%A", "#%", "#case=%ZZ&board=%", "#board=nope&case=nope"]) {
    const ran = runDemo(hash);
    assert.equal(ran.error, null, hash);
    assert.equal(ran.window.KruxDemo, true, hash);
    assert.notEqual(ran.navigator.serial, ran.real, hash + ": the real USB serial is still in place");
    assert.equal(ran.navigator.serial.pretend, true, hash);
    const port = await ran.navigator.serial.requestPort();
    assert.equal(port.constructor.name, "FakePort", hash);
    assert.equal(ran.asked(), 0, hash);
  }
  assert.equal(runDemo("#case=no-serial").navigator.serial, undefined);
});

test("the page uses only the pretend USB serial when it is the demo", () => {
  const src = fs.readFileSync(path.join(ROOT, "src/app.js"), "utf8");
  assert.match(src, /var isDemo = !!window\.KruxDemo \|\| document\.documentElement\.hasAttribute\("data-demo"\);/);
  assert.match(src, /var hasSerial = !!navigator\.serial && !\(isDemo && navigator\.serial\.pretend !== true\);/);
  // The demo page carries the mark itself; the real page and the offline copy do not.
  const built = (f) => fs.readFileSync(path.join(ROOT, "dist", f), "utf8").slice(0, 400);
  assert.match(built("site/demo.html"), /<html lang="en" data-demo>/);
  assert.doesNotMatch(built("site/index.html"), /data-demo/);
  // The offline copy does not open the port list until Krux's signature on
  // the chosen files is good and the Sparrow box is ticked,
  assert.match(src, /function canConnect\(\) \{ return !fromFile \|\| \(state\.checked && !!state\.krux\); \}/);
  assert.match(src, /function connect\(\) \{\s+if \(!canConnect\(\)\) return;\s+pickPort\(false\);/);
  assert.match(src, /disabled: !canConnect\(\), text: "Connect"/);
  // checks again once the port list closes and before an install starts,
  assert.match(src, /if \(!keepBoard && !canConnect\(\)\) \{ go\("connect"\); return; \}/);
  assert.match(src, /function startInstall\(\) \{\s+if \(!canConnect\(\)\) \{ go\("connect"\); return; \}/);
  // reads only the files sorted as Krux's, each refused before reading if
  // larger than its kind can be,
  assert.match(src, /var kinds = Release\.sortFiles\(list\), picked = \[\], files = \[\];/);
  assert.match(src, /if \(!\(f\.size <= Release\.LIMITS\[kind\]\)\) throw /);
  assert.equal(src.split(".arrayBuffer()").length - 1, 1);
  // with every size checked before the first file is read,
  assert.match(src, /picked\.push\(f\);\s+\}\s+for \(var i = 0; i < picked\.length; i\+\+\) \{\s+files\.push\(\{ name: picked\[i\]\.name, bytes: new Uint8Array\(await picked\[i\]\.arrayBuffer\(\)\) \}\);/);
  // takes Krux's zip only from Release.checkSigned, with the Krux key,
  assert.match(src, /krux = await Release\.checkSigned\(files\);/);
  assert.equal(src.split("Release.checkSigned(").length - 1, 1);
  assert.ok(!src.includes("_checkSignedWith") && !src.includes("_verifyDigest"), "the page calls a test hook");
  assert.equal(src.split("krux: krux").length - 1, 1);
  // and it reads firmware only from that zip.
  assert.match(src, /if \(fromFile\) \{\s+if \(!state\.krux\) return null;\s+var signed = await Release\.fromSignedZip\(state\.krux, board\.id\);/);
  // Nothing in the page reaches for the port list except through hasSerial's screens.
  assert.equal(src.split("navigator.serial.requestPort").length - 1, 1);
});
