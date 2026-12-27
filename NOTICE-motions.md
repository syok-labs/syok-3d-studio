# Third-party notices — 3D Studio movements

- `app/motions/*.bin` and `app/motions/index.json` — 78 movements made from the **Universal Animation Library** and **Universal Animation Library 2** (the free *Standard* versions) by **Quaternius** (https://quaternius.com/packs/universalanimationlibrary.html and https://quaternius.com/packs/universalanimationlibrary2.html). Licence: **CC0 1.0 Universal, Public Domain Dedication** (https://creativecommons.org/publicdomain/zero/1.0/). The licence file that comes with both packs is copied unchanged to `app/motions/LICENSE`. CC0 asks for no credit; we give it gladly.
  - source `UAL1_Standard_RM.glb`, sha256 `be684571ed655a1b892c2c07e6e2aeca053b606c442d34004adaf1d944090d01`
  - source `UAL2_Standard_RM.glb`, sha256 `814eee878f82934992d3ea746c539df25e981487109c591f5efbb8dd03286f99`

What was changed: `tools/motions/convert.cjs` reads the two files and writes only how the body moves (the turn of 17 joints, the hips, the distance travelled, and how high the feet and the body are, 30 times a second, as 16-bit numbers; largest rounding error 0.015°). The figure, its textures and its finger bones are not included. Left out: the T-pose reference and the six pistol poses (they make no sense without a weapon and fingers). Movements were given plain English names.

No other animation source is used. Nothing here comes from Mixamo or from any paid pack.

To rebuild: `node tools/motions/convert.cjs UAL1_Standard_RM.glb UAL2_Standard_RM.glb`, then `node test/feature-motion.test.cjs`.
