// The demo build only: a pretend board in place of the browser's USB serial,
// so every screen can be looked at with nothing plugged in. Nothing here is
// in the real page or in the offline copy.
(function () {
  "use strict";

  var Boards = window.KruxBoards, Fake = window.KruxFake;

  // Tells the page this is the demo: it may hand out its state, and it
  // must use no USB serial but the pretend one below (see app.js).
  window.KruxDemo = true;

  // First of all, before anything that could go wrong: the browser's real
  // USB serial is put out of reach. Until the pretend one below takes its
  // place, the page sees a browser with no USB serial at all.
  Object.defineProperty(navigator, "serial", { value: undefined, configurable: true });

  var CASES = [
    ["ok", "Everything works"],
    ["other-port", "First pick is the wrong one of two ports"],
    ["no-answer", "The board never answers"],
    ["wrong-board", "A different kind of board is plugged in"],
    ["slow", "The board does not hold the fast speed"],
    ["unplug", "The cable is pulled half way"],
    ["refuse", "The board refuses the writes"],
    ["busy", "Another program holds the port"],
    ["empty", "The port list is empty"],
    ["no-serial", "A browser without USB serial"],
  ];

  var params = {};
  location.hash.slice(1).split("&").forEach(function (pair) {
    var kv = pair.split("=");
    // An address that cannot be read is the same as none.
    try { if (kv[0]) params[kv[0]] = decodeURIComponent(kv[1] || ""); } catch (e) { /* not readable */ }
  });
  var board = Boards.byId(params.board) || Boards.BOARDS[0];
  var which = CASES.some(function (c) { return c[0] === params["case"]; }) ? params["case"] : "ok";
  var picks = 0;

  function makePort() {
    picks++;
    var opts = {
      style: board.style,
      usb: { usbVendorId: board.usb.vid, usbProductId: board.usb.pid },
      pace: which === "slow" ? 8 : 1,
    };
    if (which === "other-port" && picks === 1) opts.dead = true;
    if (which === "no-answer") opts.dead = true;
    if (which === "wrong-board") opts.style = board.style === "goE" ? "dan" : "goE";
    if (which === "slow") opts.resetOnOpen = true;
    if (which === "unplug") opts.unplugAfter = 14;
    if (which === "refuse") opts.failWrites = 1000;
    if (which === "busy") opts.failOpen = true;
    return new Fake.FakePort(opts);
  }

  var serial = which === "no-serial" ? undefined : {
    pretend: true,
    requestPort: function () {
      if (which === "empty") return Promise.reject(new DOMException("No port selected by the user.", "NotFoundError"));
      return Promise.resolve(makePort());
    },
    getPorts: function () { return Promise.resolve([]); },
    addEventListener: function () {},
  };
  Object.defineProperty(navigator, "serial", { value: serial, configurable: true });

  function select(name, options, current) {
    var el = document.createElement("select");
    el.setAttribute("aria-label", name);
    options.forEach(function (o) {
      var opt = document.createElement("option");
      opt.value = o[0]; opt.textContent = o[1]; opt.selected = o[0] === current;
      el.appendChild(opt);
    });
    return el;
  }

  var bar = document.createElement("div");
  bar.className = "demo-bar";
  var label = document.createElement("strong");
  label.textContent = "Demo. No real board is used.";
  var boardSel = select("Pretend board", Boards.BOARDS.map(function (b) { return [b.id, b.name]; }), board.id);
  var caseSel = select("What happens", CASES, which);
  function change() {
    location.hash = "board=" + boardSel.value + "&case=" + caseSel.value;
    location.reload();
  }
  boardSel.addEventListener("change", change);
  caseSel.addEventListener("change", change);
  bar.appendChild(label); bar.appendChild(boardSel); bar.appendChild(caseSel);
  document.body.insertBefore(bar, document.body.firstChild);
})();
