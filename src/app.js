// The page: one step at a time, from plugging the board in to Krux running.
//
// Every piece of text is put on the page with textContent, never as markup,
// and the page asks for nothing outside its own folder.
(function () {
  "use strict";

  var Boards = window.KruxBoards;
  var Release = window.KruxRelease;
  var Kfpkg = window.KruxKfpkg;
  var K210 = window.K210;
  var Job = window.KruxJob;

  var SD_DOC = "https://selfcustody.github.io/krux/getting-started/features/sd-card-update/";
  var OFFLINE_PAGE = "https://github.com/kkdao/krux-web-flasher/releases/latest";
  var KRUX_RELEASE = "https://github.com/selfcustody/krux/releases/latest";
  var BLOCKS = 32;

  var fromFile = location.protocol === "file:";
  // On the demo page only the pretend USB serial counts. If it is not in
  // place, the demo behaves like a browser without USB serial and can never
  // reach a real board.
  var isDemo = !!window.KruxDemo || document.documentElement.hasAttribute("data-demo");
  var hasSerial = !!navigator.serial && !(isDemo && navigator.serial.pretend !== true);

  var $view = document.getElementById("view");
  var $steps = document.getElementById("steps");
  var $live = document.getElementById("live");

  var state = {
    view: "connect",
    port: null,
    usb: null,
    showAll: false,
    board: null,
    fw: null,           // { boardId, verified, version, sha256, parts }
    fwNote: null,       // why the page's own firmware could not be used
    fwBusy: false,
    sel: 0,             // goes up whenever the choice of board changes
    job: null,          // the install in hand: board and firmware, fixed
    running: false,
    slow: false,
    stage: "",
    progress: null,
    writeStarted: 0,
    result: null,
    error: null,
    connectNote: null,
    checked: false,     // offline copy: the user says this page was checked in Sparrow
    krux: null,         // offline copy: Krux's release zip, once Krux's signature on it was good
    kruxNote: null,     // why the chosen files were not used
    kruxBusy: false,
  };

  // ---- small helpers -----------------------------------------------------

  function h(tag, attrs) {
    var el = document.createElement(tag);
    if (attrs) {
      Object.keys(attrs).forEach(function (key) {
        var value = attrs[key];
        if (value === null || value === undefined || value === false) return;
        if (key === "class") el.className = value;
        else if (key === "text") el.textContent = value;
        else if (key.slice(0, 2) === "on") el.addEventListener(key.slice(2), value);
        else if (value === true) el.setAttribute(key, "");
        else el.setAttribute(key, value);
      });
    }
    for (var i = 2; i < arguments.length; i++) add(el, arguments[i]);
    return el;
  }

  function add(el, child) {
    if (child === null || child === undefined || child === false) return;
    if (Array.isArray(child)) { child.forEach(function (c) { add(el, c); }); return; }
    el.appendChild(typeof child === "string" ? document.createTextNode(child) : child);
  }

  var SVG = "http://www.w3.org/2000/svg";
  function icon(name) {
    var paths = {
      ok: "M5 12.5l4.5 4.5L19 7.5",
      bad: "M6 6l12 12M18 6L6 18",
      warn: "M12 8v5m0 3.5v.5M10.3 3.9L2.5 17.5a2 2 0 0 0 1.7 3h15.6a2 2 0 0 0 1.7-3L13.7 3.9a2 2 0 0 0-3.4 0z",
    };
    var svg = document.createElementNS(SVG, "svg");
    svg.setAttribute("viewBox", "0 0 24 24");
    svg.setAttribute("fill", "none");
    svg.setAttribute("stroke", "currentColor");
    svg.setAttribute("stroke-width", "2.4");
    svg.setAttribute("stroke-linecap", "round");
    svg.setAttribute("stroke-linejoin", "round");
    svg.setAttribute("aria-hidden", "true");
    var path = document.createElementNS(SVG, "path");
    path.setAttribute("d", paths[name]);
    svg.appendChild(path);
    return svg;
  }

  // A plain device shape with the Krux mark, for a board without a picture.
  function placeholder() {
    var svg = document.createElementNS(SVG, "svg");
    svg.setAttribute("viewBox", "0 0 60 84");
    svg.setAttribute("class", "ph");
    svg.setAttribute("aria-hidden", "true");
    function rect(x, y, w, hh, fill, rx) {
      var r = document.createElementNS(SVG, "rect");
      r.setAttribute("x", x); r.setAttribute("y", y); r.setAttribute("width", w); r.setAttribute("height", hh);
      r.setAttribute("fill", fill); if (rx) r.setAttribute("rx", rx);
      svg.appendChild(r);
    }
    rect(0, 0, 60, 84, "#23262d", 6);
    rect(6, 8, 48, 62, "#000", 1);
    [[1, 0, 1, 10], [0, 2, 3, 1], [2.75, 4, 1, 1], [2.35, 5, 1, 1], [2, 6, 1, 1], [2.35, 7, 1, 1], [2.75, 8, 1, 1], [3.15, 9, 1, 1]]
      .forEach(function (b) { rect(22 + b[0] * 3.6, 21 + b[1] * 3.6, b[2] * 3.6, b[3] * 3.6, "#fff"); });
    return svg;
  }

  function picture(board) {
    var images = window.KRUX_IMAGES || {};
    if (board.picture === false) return placeholder();
    var img = h("img", { alt: "", src: images[board.id] || "img/" + board.id + ".webp", loading: "lazy" });
    return img;
  }

  function shortHash(hex) { return hex.slice(0, 16) + "…" + hex.slice(-8); }

  function boardsOfStyle(style) {
    return Boards.BOARDS.filter(function (b) { return b.style === style; }).map(function (b) { return b.name; }).join(", ");
  }

  function usbName(usb) {
    function hex(n) { return ("0000" + (n || 0).toString(16)).slice(-4); }
    return hex(usb.vid) + ":" + hex(usb.pid);
  }

  function duration(seconds) {
    seconds = Math.max(0, Math.round(seconds));
    var m = Math.floor(seconds / 60), s = seconds % 60;
    return m + ":" + (s < 10 ? "0" : "") + s;
  }

  // The download for the board chosen last, so that it can be stopped when
  // the choice changes.
  var loading = null;
  function stopLoading() { if (loading) { loading.abort(); loading = null; } }

  function say(text) { $live.textContent = ""; setTimeout(function () { $live.textContent = text; }, 30); }

  function go(view, patch) {
    if (patch) Object.keys(patch).forEach(function (k) { state[k] = patch[k]; });
    // Leaving the ready screen ends whatever was still being read for it:
    // a file that finishes reading later is for a choice that is gone.
    if (view !== "ready") { state.sel++; state.fwBusy = false; stopLoading(); }
    state.view = view;
    render();
    var heading = $view.querySelector("h1");
    if (heading) { heading.setAttribute("tabindex", "-1"); heading.focus({ preventScroll: true }); say(heading.textContent); }
    window.scrollTo(0, 0);
  }

  // ---- the steps bar -----------------------------------------------------

  var STEP_NAMES = ["Connect", "Board", "Install", "Done"];
  var STEP_OF = { unsupported: 0, connect: 0, board: 1, ready: 2, working: 2, error: 2, done: 3 };

  function renderSteps() {
    var now = STEP_OF[state.view];
    var allDone = state.view === "done";
    $steps.textContent = "";
    STEP_NAMES.forEach(function (name, i) {
      var cls = allDone || i < now ? "done" : i === now ? "now" : "";
      var li = h("li", { class: cls, "aria-current": i === now && !allDone ? "step" : null },
        h("span", { class: "n", text: String(i + 1) }),
        h("span", { class: "label", text: name }));
      $steps.appendChild(li);
    });
  }

  // ---- views -------------------------------------------------------------

  var views = {};

  views.unsupported = function () {
    return [
      h("div", { class: "result-mark warn" }, icon("warn")),
      h("h1", { text: "This browser cannot reach a USB board" }),
      h("p", { class: "lead", text: "Installing from a web page needs a browser with USB serial. Chrome, Brave, Edge, Opera, Firefox and Tor Browser on a computer have it. Safari and phone browsers do not." }),
      fromFile
        ? h("p", { text: "This file is fine. Open it in one of those browsers instead: drag the file onto the browser's window, or right click the file and choose Open With." })
        : h("p", { text: "Open this same address in one of those browsers." }),
      h("p", { class: "small" }, "Already running Krux? ",
        h("a", { href: SD_DOC, rel: "noopener noreferrer", target: "_blank", text: "Upgrade with an SD card instead" }),
        ". That needs no browser at all."),
    ];
  };

  function link(href, text) {
    return h("a", { href: href, rel: "noopener noreferrer", target: "_blank", text: text });
  }

  // The offline copy installs only from Krux's own release files, chosen
  // here, and only once Krux's signature on them is good. Connect stays off
  // until then and until the box is ticked.
  function canConnect() { return !fromFile || (state.checked && !!state.krux); }

  function trustNote(button) {
    if (fromFile) {
      var box = h("input", { type: "checkbox", checked: state.checked, onchange: function () {
        state.checked = box.checked;
        button.disabled = !canConnect();
      } });
      var picker = h("input", { type: "file", multiple: true, class: "hidden", onchange: function () {
        if (picker.files && picker.files.length) chooseKruxFiles(picker.files);
      } });
      var filesLine = state.kruxBusy
        ? h("p", { class: "small", text: "Checking Krux's signature…" })
        : state.krux
          ? h("p", { class: "small" }, h("span", { class: "pill ok", text: "Signed by Krux" }), " " + state.krux.version + ", signature checked.")
          : state.kruxNote ? h("p", { class: "small bad-text", text: state.kruxNote }) : null;
      return h("div", { class: "note" },
        h("strong", { text: "Before you connect" }),
        h("p", { class: "small", text: "Check this flasher in Sparrow. It is signed by kkdao:" }),
        h("ol", { class: "plain small" },
          h("li", { text: "In Sparrow open Tools, then Verify Download." }),
          h("li", { text: "Drop the .asc file that came with this page onto that window. In the Public Key row, choose kkdao.asc." }),
          h("li", { text: "Hold the pointer over Signed By. Its fingerprint must match the one on kkdao's X profile, x.com/DIYbitcoin, which you open yourself (not from this page), and Sparrow must say Ready to install." })),
        h("p", { class: "small", text: "Then choose Krux. This page checks Krux's signature itself:" }),
        h("ol", { class: "plain small", start: "4" },
          h("li", {}, "From ", link(KRUX_RELEASE, "Krux's release page"), " download the krux zip, SHA256SUMS and SHA256SUMS.sig."),
          h("li", { text: "Choose all three here. The page installs only if Krux's signature on them is good." })),
        h("div", { class: "actions" }, h("button", { class: "btn", type: "button", disabled: state.kruxBusy, text: state.krux ? "Choose other files" : "Choose the three files", onclick: function () { picker.click(); } }), picker),
        filesLine,
        h("label", { class: "confirm" }, box,
          h("span", { text: "I checked this flasher in Sparrow and it said Ready to install." })));
    }
    return h("div", { class: "note" },
      h("p", {}, "To verify what you install, use the ", link(OFFLINE_PAGE, "offline copy"),
        ". You check it in Sparrow, and it checks Krux's own signature on Krux's release files before it installs."));
  }

  async function chooseKruxFiles(list) {
    go("connect", { krux: null, kruxNote: null, kruxBusy: true });
    var krux = null, note = null;
    try {
      // Sorted by name first and every size checked, so nothing is read
      // unless all of Krux's files are there, each no larger than its kind
      // can be, and no other chosen file is read at all.
      var kinds = Release.sortFiles(list), picked = [], files = [];
      for (var kind in kinds) {
        var f = kinds[kind];
        if (!f) continue;
        if (!(f.size <= Release.LIMITS[kind])) throw Kfpkg.FileError(f.name + " is too large to be a Krux release file.");
        picked.push(f);
      }
      for (var i = 0; i < picked.length; i++) {
        files.push({ name: picked[i].name, bytes: new Uint8Array(await picked[i].arrayBuffer()) });
      }
      krux = await Release.checkSigned(files);
    } catch (err) {
      note = err && err.code === "bad-file" ? err.message : "The files could not be read.";
    }
    go("connect", { krux: krux, kruxNote: note, kruxBusy: false });
  }

  // What the page can tell by itself: which kind of computer this is. It
  // cannot see what is plugged in until a port has been picked.
  var OS = /Win/i.test(navigator.platform) ? "win" : /Linux/i.test(navigator.platform) ? "linux" : "mac";
  var THIS_COMPUTER = { mac: "this Mac", win: "this Windows computer", linux: "this Linux computer" }[OS];

  // The CH340 boards are the ones the Krux docs name for a missing driver.
  function driverTip(b) {
    if (!b || b.usb.vid !== 0x1a86 || b.usb.pid !== 0x7523) return null;
    if (OS === "mac") return "On a Mac the " + b.name + " may need the CH34x driver from the chip's maker, WCH.";
    if (OS === "win") return "On Windows the " + b.name + " may need the CH340/341 driver from the chip's maker, WCH.";
    return null;
  }

  // Shown only after the port list was closed without a pick, when the
  // board is not known yet: the short list for this computer.
  function notListedHelp() {
    var tips = ["Try another cable. Many cables only charge.", "Try another USB port. If the board has two, try its other one."];
    if (OS === "win" || OS === "mac") tips.push("A Yahboom, WonderMV, WonderK, Maix Dock or Embed Fire may need the CH34x driver from the chip's maker, WCH.");
    if (OS === "linux") tips.push("Your user needs permission to use serial ports. On Ubuntu, removing the brltty package frees the port.");
    return h("div", { class: "note warn" },
      h("strong", { text: "No board was picked" }),
      h("p", { text: "If your board was not in the list, " + THIS_COMPUTER + " does not see it yet:" }),
      h("ul", { class: "plain small" }, tips.map(function (t) { return h("li", { text: t }); })));
  }

  views.connect = function () {
    var button = h("button", { class: "btn primary big", type: "button", disabled: !canConnect(), text: "Connect", onclick: connect });
    var note = state.connectNote;
    return [
      h("h1", { text: "Install Krux on your board" }),
      h("p", { class: "lead", text: "Plug in the board, switch it on and press Connect. It may be listed as \"USB Serial\". If it is listed twice, pick the second one." }),
      trustNote(button),
      note ? (note.notListed ? notListedHelp() : h("div", { class: "note warn" }, h("strong", { text: note.title }), h("p", { text: note.text }))) : null,
      h("div", { class: "actions" }, button),
      h("p", { class: "small hint" }, "Already running Krux? ",
        h("a", { href: SD_DOC, rel: "noopener noreferrer", target: "_blank", text: "Upgrade with an SD card instead" }),
        ". The device checks the new firmware itself and never meets a computer."),
    ];
  };

  views.board = function () {
    var candidates = state.showAll || !state.usb ? [] : Boards.forUsb(state.usb.vid, state.usb.pid);
    var list = candidates.length ? candidates : Boards.BOARDS;
    if (candidates.length === 1) {
      var b = candidates[0];
      return [
        h("h1", { text: "This looks like " + article(b.name) + " " + b.name }),
        h("p", { class: "lead", text: "Only this board uses the USB chip that was just connected." }),
        h("div", { class: "one-board" },
          h("div", { class: "stage" }, picture(b)),
          h("div", {},
            h("p", {}, h("strong", { text: b.name })),
            confirmedLine(b),
            h("div", { class: "actions" },
              h("button", { class: "btn primary", type: "button", text: "Yes, that's it", onclick: function () { chooseBoard(b); } }),
              h("button", { class: "btn", type: "button", text: "It's a different board", onclick: function () { go("board", { showAll: true }); } })))),
      ];
    }
    return [
      h("h1", { text: "Which board is it?" }),
      h("p", { class: "lead", text: candidates.length
        ? "These are the boards that use the USB chip that was just connected."
        : "Pick the board that is plugged in." }),
      h("div", { class: "boards" }, list.map(function (b) {
        return h("button", { class: "board", type: "button", onclick: function () { chooseBoard(b); } },
          h("span", { class: "stage" }, picture(b)),
          h("span", { class: "name", text: b.name }),
          b.confirmed ? null : h("span", { class: "tag", text: "Not yet tested, should work the same" }));
      })),
      h("div", { class: "actions" },
        candidates.length ? h("button", { class: "linkbtn", type: "button", text: "My board is not here: show all boards", onclick: function () { go("board", { showAll: true }); } }) : null,
        h("button", { class: "linkbtn", type: "button", text: "Connect a different port", onclick: function () { go("connect", { showAll: false }); } })),
    ];
  };

  function article(name) { return /^[AEIOU]/i.test(name) && !/^U[^aeiou]/i.test(name) ? "an" : /^M5/.test(name) ? "an" : "a"; }

  function confirmedLine(b) {
    return b.confirmed
      ? h("p", { class: "small muted", text: "Installed with this page on a real " + b.name + "." })
      : h("p", { class: "small muted", text: "Not yet tried on a real " + b.name + ". The page sends it the same bytes as Krux's own install tool." });
  }

  function firmwareRow() {
    var fw = state.fw;
    if (state.fwBusy) return h("dd", {}, "Reading the firmware…");
    if (!fw) {
      return h("dd", {}, h("span", { class: "pill warn", text: "Missing" }),
        h("span", { class: "sub", text: state.fwNote || (fromFile
          ? "Choose Krux's release files on the first screen."
          : "The firmware could not be loaded. Reload the page and try again.") }));
    }
    return h("dd", {},
      "Krux " + fw.version + " for " + state.board.name, " ",
      h("span", { class: "pill ok" }, fromFile ? "Signed by Krux" : "Official release"),
      h("span", { class: "sub", text: fromFile ? "Read from Krux's release zip, after this page checked Krux's signature on it." : "The same file as in the official Krux release." }),
      h("span", { class: "hash", title: fw.sha256, text: "Fingerprint (SHA-256) " + shortHash(fw.sha256) }));
  }

  views.ready = function () {
    var b = state.board, fw = state.fw;
    var canInstall = Job.allowed({ board: b, fw: fw, busy: state.fwBusy });

    return [
      h("h1", { text: fw && fw.version ? "Ready to install Krux " + fw.version : "Ready to install" }),
      h("dl", { class: "rows" },
        h("div", { class: "row" }, h("dt", { text: "Board" }), h("dd", {}, b.name,
          h("span", { class: "sub", text: b.confirmed ? "Tested on a real board" : "Not yet tested on a real board, should work the same" }))),
        h("div", { class: "row" }, h("dt", { text: "Firmware" }), firmwareRow()),
        h("div", { class: "row" }, h("dt", { text: "Connection" }), h("dd", {}, "USB serial " + (state.usb ? usbName(state.usb) : ""),
          h("span", { class: "sub", text: b.ports === "dual" ? "This board shows up as two ports. If it does not answer, the page asks for the other one." : "Keep the cable in until the page says it is done." })))),
      h("div", { class: "actions" },
        h("button", { class: "btn primary big", type: "button", disabled: !canInstall, text: "Install Krux", onclick: startInstall })),
      h("p", { class: "small muted hint", text: "Nothing is written until the board has answered the way " + article(b.name) + " " + b.name + " should." }),
      h("div", { class: "actions" },
        h("button", { class: "linkbtn", type: "button", text: "Choose another board", onclick: function () { go("board", { showAll: true, fw: null, job: null }); } })),
    ];
  };

  var STAGE_TEXT = {
    connect: "Waking the board's built in loader…",
    loader: "Sending the helper program that writes the flash chip…",
    speed: "Switching to full speed…",
    write: "Writing Krux…",
    restart: "Restarting the board…",
  };

  views.working = function () {
    var p = state.progress, job = state.job;
    var ratio = p ? p.sent / p.total : 0;
    var blocks = h("div", { class: "blocks", "aria-hidden": "true" });
    for (var i = 0; i < BLOCKS; i++) blocks.appendChild(h("i", { class: i < Math.round(ratio * BLOCKS) ? "on" : "" }));
    var left = "";
    if (p && state.writeStarted && p.sent > 0 && p.sent < p.total) {
      var elapsed = (Date.now() - state.writeStarted) / 1000;
      if (elapsed > 1.5) left = "About " + duration(elapsed / p.sent * (p.total - p.sent)) + " left";
    }
    return [
      h("h1", { text: "Installing Krux" + (job ? " " + job.fw.version : "") }),
      h("p", { class: "lead", text: (job ? "On the " + job.board.name + ". " : "") + "Keep the cable in and this tab open." }),
      h("div", { class: "meter", role: "progressbar", "aria-valuemin": "0", "aria-valuemax": "100", "aria-valuenow": String(Math.round(ratio * 100)), "aria-label": "Install progress" }, blocks),
      h("div", { class: "figures" },
        p ? h("span", { class: "pct", text: Math.round(ratio * 100) + "%" }) : null,
        h("span", { class: "stage-text" }, h("span", { class: "pulse", "aria-hidden": "true" }), STAGE_TEXT[state.stage] || "Starting…", left ? " " + left + "." : "")),
      state.fellBack ? h("div", { class: "note" }, h("p", { text: "This board did not hold the fast speed, so the page went back to the normal one. Nothing was lost; it takes about three minutes." })) : null,
    ];
  };

  function checkedPanel() {
    var fw = state.job && state.job.fw, board = state.job && state.job.board, r = state.result || {};
    var rows = [];
    function row(k, v) { rows.push(h("div", { class: "row" }, h("dt", { text: k }), h("dd", {}, v))); }
    if (fw) {
      row("Firmware", ["Krux " + fw.version + " for " + board.name,
        h("span", { class: "hash", text: "SHA-256 " + fw.sha256 })]);
      if (fromFile && state.krux) {
        row("Krux zip", ["Krux " + state.krux.version + ", signed by Krux",
          h("span", { class: "hash", text: "SHA-256 " + state.krux.sha256 })]);
      }
      row("Check", fromFile
        ? (state.krux && state.krux.scheme === "zip.sig"
          ? "Krux's signature on this zip is good, checked with the Krux release key, the same key Krux has built in."
          : "Krux's signature on SHA256SUMS is good, checked with the Krux release key, the same key Krux has built in, and SHA256SUMS lists this zip.")
        : "The file matched the fingerprint built into this page for that release and board.");
    }
    row("This page", fromFile
      ? "Opened from a file on this computer. You said you checked it in Sparrow."
      : "Loaded from " + location.host + ". Whoever controls that site controls this page.");
    if (r.baud) row("Speed", r.fellBack ? r.baud + " baud. The board did not hold the faster speed." : r.baud + " baud");
    if (r.flashId) row("Flash chip", r.flashId.id + (r.flashId.sizeBytes ? ", " + Math.round(r.flashId.sizeBytes / 1048576) + " MB" : ""));
    return h("details", {}, h("summary", { text: "What was checked" }), h("dl", { class: "rows" }, rows));
  }

  views.done = function () {
    var b = state.job.board, installed = state.job.fw;
    return [
      h("div", { class: "result-mark ok" }, icon("ok")),
      h("h1", { text: "Krux is installed" }),
      h("div", { class: "one-board" },
        h("div", { class: "stage" }, picture(b)),
        h("div", {},
          h("p", { text: "The board has restarted. Its screen should now show the Krux logo" + (b.picture === false ? "." : ", like the picture.") }),
          h("p", { class: "small muted", text: "If the screen stays dark, switch the device off by holding its power button for six seconds, then switch it on again." }))),
      h("h2", { text: "Next" }),
      h("ul", { class: "plain" },
        h("li", { text: "On the device, open About. After a short notice it shows Version: " + installed.version.replace(/^v/, "") + "." }),
        h("li", {}, "From now on, upgrade with an SD card so the device never needs a computer again. ",
          h("a", { href: SD_DOC, rel: "noopener noreferrer", target: "_blank", text: "How to upgrade by SD card" }), ".")),
      checkedPanel(),
      h("div", { class: "actions" },
        h("button", { class: "btn", type: "button", text: "Install on another board", onclick: reset })),
    ];
  };

  var STOPPED = {
    "write-failed": "The board stopped confirming what was sent to it.",
    "loader-failed": "The board did not start the helper program that writes its flash chip.",
    "chip-too-small": "The board says its flash chip is too small for this firmware, so nothing was written.",
  };

  views.error = function () {
    var err = state.error || {}, code = err.code || "unknown";
    var b = state.job ? state.job.board : state.board;
    var wroteSomething = state.progress && state.progress.sent > 0;
    var title, body = [], actions = [];
    var again = h("button", { class: "btn primary", type: "button", text: "Try again", onclick: function () { run(); } });
    var otherPort = h("button", { class: "btn", type: "button", text: "Pick another port", onclick: function () { pickPort(true); } });
    var notBroken = "Nothing is broken. An install that stopped can always be done again.";

    if (code === "no-answer") {
      title = "The board did not answer";
      body.push(h("p", { class: "lead", text: "Nothing was written." }));
      body.push(h("ul", { class: "plain" },
        b.ports === "dual" ? h("li", {}, h("strong", { text: "Most likely: the other port. " }), b.name + " shows up as two ports and only one of them installs. Press Pick another port and choose the other entry.") : null,
        h("li", { text: "Make sure the board is switched on." }),
        h("li", { text: "Use a cable that carries data, not a charging only cable." }),
        b.id === "maixpy_amigo" ? h("li", { text: "Use the USB-C port at the bottom of the Amigo, not the one on the side." }) : null,
        b.id === "maixpy_wonder_mv" ? h("li", { text: "Some WonderMV units get stuck: unplug the cable, wait ten seconds, plug it back in and try again." }) : null,
        driverTip(b) ? h("li", { text: driverTip(b) }) : null));
      actions = b.ports === "dual" ? [otherPort, again] : [again, otherPort];
      if (b.ports === "dual") { otherPort.className = "btn primary"; again.className = "btn"; }
    } else if (code === "wrong-board") {
      var other = b.style === "goE" ? "dan" : "goE";
      title = "This does not look like " + article(b.name) + " " + b.name;
      body.push(h("p", { class: "lead", text: "Nothing was written." }));
      body.push(h("p", { text: "The board answered the way these boards do: " + boardsOfStyle(other) + ". Choose the board that is really plugged in." }));
      actions = [h("button", { class: "btn primary", type: "button", text: "Choose another board", onclick: function () { go("board", { showAll: true, fw: null, job: null, error: null }); } }), again];
      again.className = "btn";
    } else if (code === "port-busy") {
      title = "The port is in use";
      body.push(h("p", { class: "lead", text: "Nothing was written." }));
      body.push(h("p", { text: "Another program is holding this port. Close krux-installer, any serial monitor, and any other tab with this page open, then try again." }));
      actions = [again, otherPort];
    } else if (code === "disconnected") {
      title = "The board was unplugged";
      body.push(h("p", { class: "lead", text: notBroken }));
      body.push(h("p", { text: wroteSomething
        ? "The install stopped part way, so the board may show a dark screen until it is finished. Plug it back in and install again."
        : "Plug it back in and try again." }));
      actions = [h("button", { class: "btn primary", type: "button", text: "Reconnect", onclick: function () { go("connect", { port: null, error: null, connectNote: null }); } })];
    } else if (code === "other-device") {
      title = "That is a different kind of device";
      body.push(h("p", { class: "lead", text: "Nothing was sent to it." }));
      body.push(h("p", { text: "This install was set up for " + article(b.name) + " " + b.name + ", and the port just picked belongs to another kind of USB device. Pick the port of the " + b.name + ", or start over to install on the other device." }));
      actions = [otherPort];
      otherPort.className = "btn primary";
    } else if (code === "bad-file") {
      title = "This firmware file cannot be used";
      body.push(h("p", { class: "lead", text: "Nothing was written." }));
      body.push(h("p", { text: err.message || "" }));
      actions = [h("button", { class: "btn primary", type: "button", text: "Back", onclick: function () { go("ready", { error: null, job: null }); } })];
    } else {
      title = "The install stopped";
      body.push(h("p", { class: "lead", text: notBroken }));
      body.push(h("p", { text: (code === "unknown" && err.message ? err.message : STOPPED[code] || "The board stopped confirming what was sent.") + (wroteSomething ? " The board may show a dark screen until the install is finished." : "") }));
      if (driverTip(b)) body.push(h("p", { text: driverTip(b) }));
      actions = [again];
      if (!state.slow) actions.push(h("button", { class: "btn", type: "button", text: "Try again at the slower speed", onclick: function () { state.slow = true; run(); } }));
    }
    return [
      h("div", { class: "result-mark bad" }, icon("bad")),
      h("h1", { text: title }),
      body,
      h("div", { class: "actions" }, actions,
        h("button", { class: "linkbtn", type: "button", text: "Start over", onclick: reset })),
    ];
  };

  // ---- actions -----------------------------------------------------------

  function reset() {
    go(hasSerial ? "connect" : "unsupported", {
      port: null, usb: null, showAll: false, board: null, fw: null, fwNote: null, job: null,
      slow: false, result: null, error: null, progress: null, connectNote: null, fellBack: false,
    });
  }

  async function pickPort(keepBoard) {
    var port;
    try {
      port = await navigator.serial.requestPort({ filters: Boards.USB_FILTERS });
    } catch (err) {
      // The list was closed without a pick, or it was empty.
      if (!keepBoard) {
        go("connect", { connectNote: { notListed: true } });
      }
      return;
    }
    // The box or the zip may have changed while the port list was open.
    if (!keepBoard && !canConnect()) { go("connect"); return; }
    var info = port.getInfo ? port.getInfo() : {};
    var usb = { vid: info.usbVendorId || 0, pid: info.usbProductId || 0 };
    // An install that is already set up goes only to the kind of device it
    // was set up for. The port that was in use stays the one in use.
    if (keepBoard && state.job && !Job.portFits(state.job, usb)) {
      go("error", { error: { code: "other-device" } });
      return;
    }
    state.port = port;
    state.usb = usb;
    state.connectNote = null;
    if (keepBoard && state.job) { run(); return; }
    go("board", { showAll: false });
  }

  function connect() {
    if (!canConnect()) return;
    pickPort(false);
  }

  // The firmware for a board: from Krux's release zip the user chose, once
  // Krux's signature on it was good (the offline copy), or from beside the
  // page, matched with its pin (the website).
  async function pageFirmware(board, signal) {
    if (fromFile) {
      if (!state.krux) return null;
      var signed = await Release.fromSignedZip(state.krux, board.id);
      return { boardId: board.id, verified: true, version: state.krux.version, sha256: await Release.sha256Hex(signed), parts: await Kfpkg.readKfpkg(signed) };
    }
    var version = Release.versions()[0];
    if (!version || !Release.pinned(version, board.id)) return null;
    var bytes = null;
    try {
      var res = await fetch("firmware/" + version + "/" + board.id + "/kboot.kfpkg", { cache: "no-store", credentials: "omit", redirect: "error", signal: signal });
      if (res.ok) bytes = await readUpTo(res, Release.pinned(version, board.id).size);
    } catch (e) { bytes = null; }
    if (!bytes) return null;
    var checked = await Release.checkPinned(bytes, version, board.id);
    return { boardId: board.id, verified: true, version: version, sha256: checked.sha256, parts: await Kfpkg.readKfpkg(bytes) };
  }

  // A download, given up as soon as it is longer than the file it should be.
  async function readUpTo(res, size) {
    var reader = res.body.getReader(), out = new Uint8Array(size), at = 0;
    for (;;) {
      var got = await reader.read();
      if (got.done) break;
      if (at + got.value.length > size) { try { await reader.cancel(); } catch (e) { /* gone */ } return null; }
      out.set(got.value, at);
      at += got.value.length;
    }
    return at === size ? out : null;
  }

  async function chooseBoard(board) {
    go("ready", { board: board, fw: null, fwNote: null, job: null, fwBusy: true, error: null, result: null });
    var mine = ++state.sel;
    var fw = null, note = null;
    stopLoading();
    loading = typeof AbortController === "function" ? new AbortController() : null;
    try {
      fw = await pageFirmware(board, loading ? loading.signal : undefined);
    } catch (err) {
      note = (err && err.message) || "The firmware in this page could not be read.";
    }
    if (state.sel !== mine) return;       // another choice was made meanwhile
    state.fw = fw; state.fwNote = note; state.fwBusy = false;
    render();
  }

  // Install was pressed: fix the board and the firmware.
  function startInstall() {
    if (!canConnect()) { go("connect"); return; }
    var job = Job.make({ board: state.board, fw: state.fw, busy: state.fwBusy, usb: state.usb });
    if (!job) { render(); return; }
    state.job = job;
    run();
  }

  async function run() {
    if (state.running) return;
    var job = state.job;
    if (!job) { go("ready"); return; }
    var board = job.board;
    if (!state.port) { go("connect"); return; }
    state.running = true;
    go("working", { stage: "", progress: null, writeStarted: 0, error: null, fellBack: false });
    var flasher = new K210.Flasher(state.port, {});
    try {
      var result = await flasher.flash({
        style: board.style,
        baud: state.slow ? K210.BASE_BAUD : board.baud,
        parts: job.fw.parts,
        onStage: function (stage) {
          if (stage === "connect" && state.stage === "speed") state.fellBack = true;
          state.stage = stage;
          if (stage === "write") state.writeStarted = Date.now();
          if (state.view === "working") render();
        },
        onProgress: function (p) { state.progress = p; if (state.view === "working") render(); },
      });
      state.running = false;
      go("done", { result: result });
    } catch (err) {
      state.running = false;
      go("error", { error: err && err.code ? err : { code: "unknown", message: (err && err.message) || String(err) } });
    }
  }

  // ---- wiring ------------------------------------------------------------

  function render() {
    renderSteps();
    $view.textContent = "";
    add($view, views[state.view]());
  }

  window.addEventListener("beforeunload", function (e) {
    if (state.view === "working") { e.preventDefault(); e.returnValue = ""; }
  });

  if (hasSerial && navigator.serial.addEventListener) {
    navigator.serial.addEventListener("disconnect", function (e) {
      if (e.target !== state.port || state.view === "working" || state.view === "done" || state.view === "error") return;
      go("connect", { port: null, connectNote: { title: "The board was unplugged", text: "Plug it back in and connect again." } });
    });
  }

  state.view = hasSerial ? "connect" : "unsupported";
  render();

  // The demo page alone gets a handle on the page's state, for trying its
  // screens. The real page keeps it to itself.
  if (window.KruxDemo) window.KruxApp = { state: state, go: go, render: render };
})();
