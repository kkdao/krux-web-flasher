// Written by tools/add_release.py. Do not edit by hand.
// Each hash was pinned only after SHA256SUMS.sig verified against
// keys/selfcustody.pem and the zip matched SHA256SUMS.
(function (root) {
  "use strict";
  var RELEASES = {
    "v26.11.0": {
      "boards": {
        "maixpy_amigo": {
          "kfpkgSha256": "6ebd261663c760296237d0dfd0f3b32473572f1fc93e445f9a10797762ff8374",
          "size": 854946
        },
        "maixpy_cube": {
          "kfpkgSha256": "3a435353e05ed37b906c3ce3cf84c1ac292ab7bf3773a3b5226d19226481e7f3",
          "size": 837403
        },
        "maixpy_dock": {
          "kfpkgSha256": "50ac0a3949d2b8e370973d3ee11c333ed340c847242a663416d9bf2ddcd03b29",
          "size": 838488
        },
        "maixpy_embed_fire": {
          "kfpkgSha256": "1ef0b9f2dbda2f3fe5f6a6df92b87e834cf897fb0c99ba1cf49af7e71c6cee7c",
          "size": 838606
        },
        "maixpy_m5stickv": {
          "kfpkgSha256": "558464a1f8615c3ada083fb7ef0fb928c79888ccac224be1c83c63d0a2eca44f",
          "size": 837437
        },
        "maixpy_tzt": {
          "kfpkgSha256": "8f13aae3edb641152217eba23723d3b773f439c812c1123634f9e779b6d4c49c",
          "size": 838704
        },
        "maixpy_wonder_k": {
          "kfpkgSha256": "dc354db0fa4d74d0d4186b29ec547e730cc6df328beba1099f68e961d780ab7a",
          "size": 838623
        },
        "maixpy_wonder_mv": {
          "kfpkgSha256": "59a0b7de1c3d297fa24ed848b2184ec07e3f02cb883603f3a76b22c6f1e0aa9d",
          "size": 838633
        },
        "maixpy_yahboom": {
          "kfpkgSha256": "56a03c357a3f095b1478c2e1dfc7687ef501251cfff39a3f813d723df39c5e98",
          "size": 838535
        }
      },
      "zipSha256": "e0227a8b692be28d9c906e3caa5ff700054e38ed1307c4c8cb95be4f39b1926a"
    }
  };
  root.KruxReleases = RELEASES;
  if (typeof module !== "undefined" && module.exports) module.exports = RELEASES;
})(typeof globalThis !== "undefined" ? globalThis : this);
