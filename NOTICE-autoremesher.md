# Third-party notices — 3D Studio "Clean quad remesh"

- `app/vendor/autoremesher/autoremesher.js` and `app/vendor/autoremesher/autoremesher.wasm` — [AutoRemesher](https://github.com/huxingyi/autoremesher) **version 1.2.0**, git commit `1068b15b6297fe530ff4f86a403e1b1365be322e`, compiled to WebAssembly with Emscripten 7.0.5.
  - Licence: **MIT** (Copyright (c) 2026 Dust3D Project). Licence text at that exact commit: https://github.com/huxingyi/autoremesher/blob/1068b15b6297fe530ff4f86a403e1b1365be322e/LICENSE (a copy is in `app/vendor/autoremesher/LICENSE`, together with the notices of the parts compiled in).
  - Also compiled in: `isotropicremesher` (MIT, Jeremy HU), `meshoptimizer` (MIT, Arseny Kapoulkine) and [Eigen](https://gitlab.com/libeigen/eigen) (MPL 2.0, header-only, built with `EIGEN_MPL2_ONLY`; the Eigen source is the copy inside the AutoRemesher commit above). Intel TBB (threads) is NOT used: a one-thread stand-in (`tools/autoremesher/tbb-shim/`) replaces it, so no TBB code is shipped.
  - Not compiled in: Qt, the desktop app code, and the packages (CoMISo, Geogram, libigl) that the upstream acknowledgements page lists but its source no longer uses. The test checks the engine file does not contain them.
  - Changes to AutoRemesher's own source (`tools/autoremesher/wasm32.patch`): the 64-bit halfedge key in `isotropichalfedgemesh.h` is built with a real 64-bit shift (`size_t` is only 32 bits in WebAssembly, so the original line was wrong there), and one missing `#include <iterator>`.
  - sha256 `autoremesher.js`: `2a941a7576dccbd43d68672b18947ac50d25634e24c211a3637208be5aae378d`
  - sha256 `autoremesher.wasm`: `8e3c38988c63ab4b44f73a49319e2a408aa6f3a7cf706959210929e89ad43a60`

What it does: the tool "Clean quad remesh" (`app/mesh3d-autoremesh.js`) rebuilds a part as a grid of four-sided faces. It runs in the browser on the user's own device (in a Web Worker); the engine is fetched from this site only when the tool is used, and nothing is sent anywhere.

To rebuild: `source emsdk_env.sh && tools/autoremesher/build.sh` (clones AutoRemesher at the commit above, applies the patch, compiles). To update: change the commit and notes above, rebuild, update the checksums, and run `node test/feature-autoremesh.test.cjs`.
