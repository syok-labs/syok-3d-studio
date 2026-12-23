#!/bin/bash
# Rebuilds app/vendor/autoremesher/autoremesher.{js,wasm} from AutoRemesher 1.2.0 (MIT) with Emscripten.
# Needs: git, patch, and an activated Emscripten SDK (emcc/em++ on PATH; built with 7.0.5).
#   usage: tools/autoremesher/build.sh [output-dir]      (default: app/vendor/autoremesher)
set -euo pipefail
HERE="$(cd "$(dirname "$0")" && pwd)"; OUT="${1:-$HERE/../../app/vendor/autoremesher}"
COMMIT=1068b15b6297fe530ff4f86a403e1b1365be322e          # huxingyi/autoremesher, version 1.2.0
W="$(mktemp -d)"; trap 'rm -rf "$W"' EXIT
git clone -q https://github.com/huxingyi/autoremesher "$W/src"; git -C "$W/src" checkout -q "$COMMIT"
patch -d "$W/src" -p1 < "$HERE/wasm32.patch"             # 64-bit key fix for 32-bit WebAssembly + a missing #include
S="$W/src"
SRCS="$(ls $S/src/AutoRemesher/*.cpp) $S/thirdparty/isotropicremesher/isotropichalfedgemesh.cpp $S/thirdparty/isotropicremesher/axisalignedboundingboxtree.cpp $S/thirdparty/isotropicremesher/isotropicremesher.cpp $S/thirdparty/meshoptimizer/src/simplifier.cpp $S/thirdparty/meshoptimizer/src/indexgenerator.cpp"
mkdir -p "$OUT"
# -I tbb-shim: AutoRemesher uses Intel TBB for threads; the shim runs everything on one thread (no SharedArrayBuffer needed in the browser).
em++ -O2 -std=c++17 -DNDEBUG -DEIGEN_MPL2_ONLY -I "$HERE/tbb-shim" -I "$S/include" -I "$S/thirdparty/eigen" -I "$S/thirdparty/isotropicremesher" -I "$S/thirdparty/meshoptimizer/src" \
  "$HERE/wrap.cpp" $SRCS -o "$OUT/autoremesher.js" \
  -sMODULARIZE=1 -sEXPORT_NAME=AutoRemesherModule -sALLOW_MEMORY_GROWTH=1 -sMAXIMUM_MEMORY=2GB -sSTACK_SIZE=8MB -sENVIRONMENT=web,worker,node -sFILESYSTEM=0 \
  -sEXPORTED_RUNTIME_METHODS=HEAPU8,HEAPF32,HEAPU32,UTF8ToString
sha256sum "$OUT/autoremesher.js" "$OUT/autoremesher.wasm"
