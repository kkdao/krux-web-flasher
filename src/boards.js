// The boards Krux releases firmware for, and how each one is flashed.
//
// Source for every value: the `krux` script and
// docs/getting-started/installing/from-pre-built-release.en.md in
// selfcustody/krux (develop 659df8d3).
//
//   style  the DTR/RTS reset sequence ktool uses for the board (-B goE / -B dan)
//   usb    the USB serial chip the board shows up as
//   baud   the speed the Krux install docs give for the board (-b)
//   ports  "dual" boards show two serial ports; only one of them flashes
//   picture false when the Krux docs have no picture of the board
//   confirmed  true once the board has been flashed with this page on real
//              hardware. Until then the page says so on the board's card.
(function (root) {
  "use strict";

  var FTDI_SINGLE = { vid: 0x0403, pid: 0x6001 };
  var FTDI_DUAL = { vid: 0x0403, pid: 0x6010 };
  var CH340 = { vid: 0x1a86, pid: 0x7523 };
  var CH9102 = { vid: 0x1a86, pid: 0x55d3 };

  var BOARDS = [
    { id: "maixpy_m5stickv", name: "M5StickV", style: "goE", usb: FTDI_SINGLE, baud: 1500000, ports: "single", confirmed: true },
    { id: "maixpy_amigo", name: "Maix Amigo", style: "goE", usb: FTDI_DUAL, baud: 1500000, ports: "dual", confirmed: false },
    { id: "maixpy_cube", name: "Maix Cube", style: "goE", usb: FTDI_DUAL, baud: 1500000, ports: "dual", confirmed: true },
    { id: "maixpy_yahboom", name: "Yahboom K210", style: "goE", usb: CH340, baud: 1500000, ports: "single", confirmed: false },
    { id: "maixpy_dock", name: "Maix Dock", style: "dan", usb: CH340, baud: 1500000, ports: "single", confirmed: true },
    { id: "maixpy_wonder_mv", name: "WonderMV", style: "dan", usb: CH340, baud: 1500000, ports: "single", confirmed: false },
    { id: "maixpy_wonder_k", name: "WonderK", style: "dan", usb: CH340, baud: 1500000, ports: "single", confirmed: false, picture: false },
    { id: "maixpy_tzt", name: "TZT CanMV", style: "dan", usb: CH9102, baud: 1500000, ports: "single", confirmed: true },
    { id: "maixpy_embed_fire", name: "Embed Fire", style: "dan", usb: CH340, baud: 400000, ports: "single", confirmed: false },
  ];

  // The four USB chips above, for the browser's port list.
  var USB_FILTERS = [FTDI_SINGLE, FTDI_DUAL, CH340, CH9102].map(function (u) {
    return { usbVendorId: u.vid, usbProductId: u.pid };
  });

  function byId(id) {
    for (var i = 0; i < BOARDS.length; i++) if (BOARDS[i].id === id) return BOARDS[i];
    return null;
  }

  // The boards a plugged in USB chip could be.
  function forUsb(vid, pid) {
    return BOARDS.filter(function (b) { return b.usb.vid === vid && b.usb.pid === pid; });
  }

  var api = { BOARDS: BOARDS, USB_FILTERS: USB_FILTERS, byId: byId, forUsb: forUsb };
  root.KruxBoards = api;
  if (typeof module !== "undefined" && module.exports) module.exports = api;
})(typeof globalThis !== "undefined" ? globalThis : this);
