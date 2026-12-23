/*
 * Syok AI — 🧊 3D Studio: the Web Worker that runs xatlas (UV repack) off the main thread, so the page does not freeze on a big part.
 * It loads the same file the page uses (mesh3d-xatlas.js) and calls the same function, so the numbers are identical to a main-thread run.
 * Nothing is sent anywhere: the engine files come from this site and the work happens on this computer.
 */
"use strict";
importScripts("/app/mesh3d-xatlas.js");
const X = self.SyokMesh3DXatlas;
let chain = Promise.resolve(); // one run at a time: two runs at once would share the engine's single atlas
self.onmessage = (e) => {
  const { id, pos, idx } = e.data || {};
  chain = chain.then(async () => {
    try { await X.loadXatlas(); } catch (err) { self.postMessage({ id, ok: false, startFail: true, error: "xatlas could not start in the worker: " + (err && err.message) }); return; }
    try {
      const r = await X.runXatlasLocal(pos, idx);
      self.postMessage({ id, ok: true, newIdx: r.newIdx, orig: r.orig, uv: r.uv }, [r.newIdx.buffer, r.orig.buffer, r.uv.buffer]);
    } catch (err) { self.postMessage({ id, ok: false, error: (err && err.message) || String(err) }); }
  });
};
