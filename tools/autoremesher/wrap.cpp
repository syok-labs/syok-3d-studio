// Thin C interface around AutoRemesher 1.2.0 (MIT) for WebAssembly. Single call, no threads.
#include <AutoRemesher/AutoRemesher>
#include <emscripten.h>
#include <cstdint>
#include <cstdlib>
#include <vector>
namespace AR = ::AutoRemesher;
static std::vector<float> g_pos; static std::vector<uint32_t> g_quads; static int g_prog = 0; static const char* g_stat = "";
static void onProg(void*, float p, const char* s) { g_prog = (int)(p * 1000); if (s) g_stat = s; }
extern "C" {
EMSCRIPTEN_KEEPALIVE void* ar_alloc(size_t n) { return malloc(n); }
EMSCRIPTEN_KEEPALIVE void ar_free(void* p) { free(p); }
// pos: nv*3 floats, idx: nt*3 uint32. targetTris = size of the isotropic starting mesh (about 0.41 quads come out per target triangle).
// Only the target size is exposed: AutoRemesher's own defaults are used for everything else (a sharp-edge angle of 10 degrees made it
// run for over 10 minutes on a torus in testing, and the other knobs changed nothing on the shapes tried, so they are not offered).
// Returns 1 on success; read the result with ar_nverts/ar_pos/ar_nquads/ar_quads.
EMSCRIPTEN_KEEPALIVE int ar_remesh(const float* pos, int nv, const uint32_t* idx, int nt, int targetTris) {
  std::vector<AR::Vector3> v(nv); for (int i = 0; i < nv; i++) v[i] = AR::Vector3(pos[i*3], pos[i*3+1], pos[i*3+2]);
  std::vector<std::vector<size_t>> t(nt); for (int i = 0; i < nt; i++) t[i] = { idx[i*3], idx[i*3+1], idx[i*3+2] };
  AR::AutoRemesher r(v, t);
  r.setTargetTriangleCount((size_t)targetTris);
  r.setProgressHandler(onProg);
  g_pos.clear(); g_quads.clear();
  bool ok = r.remesh(); if (!ok) return 0;
  const auto& rv = r.remeshedVertices(); const auto& rq = r.remeshedQuads();
  for (auto& p : rv) { g_pos.push_back((float)p.x()); g_pos.push_back((float)p.y()); g_pos.push_back((float)p.z()); }
  for (auto& q : rq) { if (q.size() != 4 && q.size() != 3) continue; for (size_t k : q) g_quads.push_back((uint32_t)k); if (q.size() == 3) g_quads.push_back((uint32_t)q[2]); }
  return g_quads.size() ? 1 : 0;
}
EMSCRIPTEN_KEEPALIVE int ar_nverts() { return (int)(g_pos.size() / 3); }
EMSCRIPTEN_KEEPALIVE int ar_nquads() { return (int)(g_quads.size() / 4); }
EMSCRIPTEN_KEEPALIVE const float* ar_pos() { return g_pos.data(); }
EMSCRIPTEN_KEEPALIVE const uint32_t* ar_quads() { return g_quads.data(); }
EMSCRIPTEN_KEEPALIVE int ar_progress() { return g_prog; }
EMSCRIPTEN_KEEPALIVE const char* ar_status() { return g_stat; }
}
