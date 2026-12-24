/*
 * Syok AI — 🧊 3D Studio: "🔲 Clean quad remesh…" — rebuild a heavy or messy surface as a tidy grid of four-sided faces (quads).
 *
 * The engine is AutoRemesher 1.2.0 (github.com/huxingyi/autoremesher, commit 1068b15b…, MIT licence), compiled to WebAssembly and
 * kept in app/vendor/autoremesher/ (see NOTICE-autoremesher.md and tools/autoremesher/ for the exact build). It runs in a Web Worker
 * in the browser, on this computer; nothing is sent anywhere. In Node (the tests) the same files are run directly.
 *
 *   quadsToTris(pos, quads)      split each quad into two triangles along its SHORTER diagonal (the studio stores triangles)
 *   quadStats(quads, nPoints)    how clean is the result: quads, points, open edges, edges shared by 3+, Euler number, share of valence-4 points, angles
 *   remeshPart(part, opts, eng)  the whole job on one part: weld → AutoRemesher → check orientation → triangles → shape error → texture carry-over
 *   op remesh_apply              data-carrying op (the finished geometry as base64), so undo, redo and saved versions replay it with no WebAssembly
 *
 * Honest limits (also shown to the user): the result is a NEW surface close to the old one, not the old one. Textures are re-projected and can
 * stretch. Boxy shapes with sharp corners can come back with small open seams (reported as "open edges"). Brush strokes / paint are not carried.
 * Units are millimetres, y up. Written for this studio; AutoRemesher's own code is only used through the compiled engine.
 */
(function (root) {
  "use strict";
  const C = root.SyokMesh3DCore || (typeof require !== "undefined" ? (function () { try { return require("./mesh3d-core.js"); } catch (e) { return null; } })() : null);
  const R = root.SyokMesh3DReduce || (typeof require !== "undefined" ? (function () { try { return require("./mesh3d-reduce.js"); } catch (e) { return null; } })() : null);
  const OP = "remesh_apply";
  const MAX_TRIS_IN = 400000, MIN_QUADS = 50, MAX_QUADS = 60000, TRIS_PER_QUAD = 2.45, MAX_RUN_MS = 300000;
  const LIMITS = { MAX_TRIS_IN, MIN_QUADS, MAX_QUADS, MAX_RUN_MS };
  const triIdx = (p) => p.idx || Uint32Array.from({ length: p.pos.length / 3 }, (_, i) => i);
  const hasStrokes = (p) => !!(p.paint && Array.isArray(p.paint.chunks) && p.paint.chunks.length);
  const now = () => (typeof performance !== "undefined" && performance.now ? performance.now() : Date.now());

  // ---------------------------------------------------------------- base64 for typed arrays
  function toB64(u8) {
    if (typeof Buffer !== "undefined") return Buffer.from(u8.buffer, u8.byteOffset, u8.byteLength).toString("base64");
    let s = ""; for (let i = 0; i < u8.length; i += 0x8000) s += String.fromCharCode.apply(null, u8.subarray(i, i + 0x8000)); return btoa(s);
  }
  function fromB64(str) {
    if (typeof str !== "string" || /[^A-Za-z0-9+/=]/.test(str)) throw new Error("remesh_apply: a data field is not valid base64.");
    if (typeof Buffer !== "undefined") { const b = Buffer.from(str, "base64"); return new Uint8Array(b.buffer.slice(b.byteOffset, b.byteOffset + b.byteLength)); }
    const s = atob(str), u = new Uint8Array(s.length); for (let i = 0; i < s.length; i++) u[i] = s.charCodeAt(i); return u;
  }
  const enc = (a) => toB64(new Uint8Array(a.buffer.slice(a.byteOffset, a.byteOffset + a.byteLength)));
  const decF32 = (s) => { const u = fromB64(s); if (u.length % 4) throw new Error("remesh_apply: bad data length."); return new Float32Array(u.buffer, u.byteOffset, u.length / 4); };
  const decU32 = (s) => { const u = fromB64(s); if (u.length % 4) throw new Error("remesh_apply: bad data length."); return new Uint32Array(u.buffer, u.byteOffset, u.length / 4); };

  // ---------------------------------------------------------------- pure helpers
  /** Two triangles per quad, split along the shorter diagonal (keeps the thinner triangles away). Quads with a repeated corner become one triangle. */
  function quadsToTris(pos, quads) {
    const out = [], d = (a, b) => { const x = pos[a * 3] - pos[b * 3], y = pos[a * 3 + 1] - pos[b * 3 + 1], z = pos[a * 3 + 2] - pos[b * 3 + 2]; return x * x + y * y + z * z; };
    for (let f = 0; f < quads.length; f += 4) {
      const a = quads[f], b = quads[f + 1], c = quads[f + 2], e = quads[f + 3];
      if (a === b || b === c || c === e || e === a || a === c || b === e) { const u = [a, b, c, e].filter((v, i, arr) => arr.indexOf(v) === i); if (u.length === 3) out.push(u[0], u[1], u[2]); continue; } // a triangle written as a quad; anything worse is dropped
      if (d(a, c) <= d(b, e)) out.push(a, b, c, a, c, e); else out.push(a, b, e, b, c, e);
    }
    return Uint32Array.from(out);
  }
  /** Facts about a quad mesh (indices into a point list of `nPoints`). */
  function quadStats(pos, quads, nPoints) {
    const nq = (quads.length / 4) | 0, edges = new Map(); let degenerate = 0, outOfRange = 0;
    const used = new Uint8Array(nPoints), valence = new Int32Array(nPoints);
    for (let f = 0; f < nq; f++) {
      const q = [quads[f * 4], quads[f * 4 + 1], quads[f * 4 + 2], quads[f * 4 + 3]];
      if (q.some((v) => !(v >= 0 && v < nPoints))) { outOfRange++; continue; }
      if (new Set(q).size < 4) degenerate++;
      for (let k = 0; k < 4; k++) { const a = q[k], b = q[(k + 1) % 4]; used[a] = 1; if (a === b) continue; const lo = a < b ? a : b, hi = a < b ? b : a, key = lo * 4294967296 + hi, e = edges.get(key) || [0, 0]; e[a < b ? 0 : 1]++; edges.set(key, e); }
    }
    let open = 0, nonManifold = 0, sameWay = 0; for (const [key, e] of edges) { const n = e[0] + e[1]; if (n === 1) open++; else if (n > 2) nonManifold++; else if (e[0] === 2 || e[1] === 2) sameWay++; const hi = key % 4294967296, lo = (key - hi) / 4294967296; valence[lo]++; valence[hi]++; }
    let nUsed = 0, v4 = 0; for (let i = 0; i < nPoints; i++) if (used[i]) { nUsed++; if (valence[i] === 4) v4++; }
    // corner angles of the quads: how square are they?
    let good = 0, counted = 0;
    if (pos) for (let f = 0; f < nq; f++) {
      const q = [quads[f * 4], quads[f * 4 + 1], quads[f * 4 + 2], quads[f * 4 + 3]]; if (q.some((v) => !(v >= 0 && v < nPoints)) || new Set(q).size < 4) continue;
      let ok = true;
      for (let k = 0; k < 4; k++) {
        const p = q[(k + 3) % 4] * 3, c = q[k] * 3, n = q[(k + 1) % 4] * 3, ux = pos[p] - pos[c], uy = pos[p + 1] - pos[c + 1], uz = pos[p + 2] - pos[c + 2], vx = pos[n] - pos[c], vy = pos[n + 1] - pos[c + 1], vz = pos[n + 2] - pos[c + 2];
        const l = Math.hypot(ux, uy, uz) * Math.hypot(vx, vy, vz); if (!(l > 0)) { ok = false; break; } const ang = (Math.acos(Math.max(-1, Math.min(1, (ux * vx + uy * vy + uz * vz) / l))) * 180) / Math.PI; if (ang < 40 || ang > 140) { ok = false; break; }
      }
      counted++; if (ok) good++;
    }
    return { quads: nq, points: nUsed, edges: edges.size, openEdges: open, nonManifoldEdges: nonManifold, sameWayEdges: sameWay, degenerate, outOfRange, closed: edges.size > 0 && open === 0 && nonManifold === 0 && sameWay === 0, euler: nUsed - edges.size + nq, valence4Pct: nUsed ? (100 * v4) / nUsed : 0, squarePct: counted ? (100 * good) / counted : 0 };
  }
  const bboxDiag = (pos) => { const mn = [Infinity, Infinity, Infinity], mx = [-Infinity, -Infinity, -Infinity]; for (let i = 0; i < pos.length; i += 3) for (let k = 0; k < 3; k++) { const v = pos[i + k]; if (v < mn[k]) mn[k] = v; if (v > mx[k]) mx[k] = v; } return Math.hypot(mx[0] - mn[0], mx[1] - mn[1], mx[2] - mn[2]) || 1; };
  /** Do the new triangles face the same way as the old surface? Sample triangles, find the nearest old triangle, compare normals. Returns the share that agree (0..1). */
  function facingAgreement(oldPos, oldIdx, newPos, newIdx, maxSamples) {
    const g = R.makeGrid(oldPos, oldIdx), nt = (newIdx.length / 3) | 0, step = Math.max(1, Math.floor(nt / (maxSamples || 3000)));
    const nrm = (p, i, t) => { const a = i[t * 3] * 3, b = i[t * 3 + 1] * 3, c = i[t * 3 + 2] * 3, e1x = p[b] - p[a], e1y = p[b + 1] - p[a + 1], e1z = p[b + 2] - p[a + 2], e2x = p[c] - p[a], e2y = p[c + 1] - p[a + 1], e2z = p[c + 2] - p[a + 2]; return [e1y * e2z - e1z * e2y, e1z * e2x - e1x * e2z, e1x * e2y - e1y * e2x]; };
    let agree = 0, total = 0;
    for (let t = 0; t < nt; t += step) {
      const a = newIdx[t * 3] * 3, b = newIdx[t * 3 + 1] * 3, c = newIdx[t * 3 + 2] * 3, n = nrm(newPos, newIdx, t); if (!(Math.hypot(n[0], n[1], n[2]) > 0)) continue;
      const r = R.nearest(g, (newPos[a] + newPos[b] + newPos[c]) / 3, (newPos[a + 1] + newPos[b + 1] + newPos[c + 1]) / 3, (newPos[a + 2] + newPos[b + 2] + newPos[c + 2]) / 3); if (r.tri < 0) continue;
      const o = nrm(oldPos, oldIdx, r.tri); total++; if (n[0] * o[0] + n[1] * o[1] + n[2] * o[2] > 0) agree++;
    }
    return total ? agree / total : 1;
  }
  const flipTris = (idx) => { for (let k = 0; k < idx.length; k += 3) { const x = idx[k + 1]; idx[k + 1] = idx[k + 2]; idx[k + 2] = x; } return idx; };
  const flipQuads = (q) => { for (let k = 0; k < q.length; k += 4) { const x = q[k + 1]; q[k + 1] = q[k + 3]; q[k + 3] = x; } return q; };

  // ---------------------------------------------------------------- the engine (one function shared by Node, the worker and the main-thread fallback)
  /** Runs the compiled AutoRemesher on arrays: pos (Float32Array), idx (Uint32Array), targetTris. → { ok, pos, quads } or { ok:false, error }. */
  function runEngine(mod, pos, idx, targetTris) {
    const pp = mod._ar_alloc(pos.byteLength), ip = mod._ar_alloc(idx.byteLength);
    try {
      mod.HEAPF32.set(pos, pp >> 2); mod.HEAPU32.set(idx, ip >> 2);
      const ok = mod._ar_remesh(pp, pos.length / 3, ip, idx.length / 3, targetTris);
      if (!ok) return { ok: false, error: "AutoRemesher could not remesh this part (it may be too thin, flat or broken)." };
      const nv = mod._ar_nverts(), nq = mod._ar_nquads(), po = mod._ar_pos() >> 2, qo = mod._ar_quads() >> 2;
      return { ok: true, pos: mod.HEAPF32.slice(po, po + nv * 3), quads: mod.HEAPU32.slice(qo, qo + nq * 4) };
    } finally { mod._ar_free(pp); mod._ar_free(ip); }
  }
  /** Node engine for the tests: loads the vendored files directly. */
  function nodeEngine(dir) {
    const path = require("path"), factory = require(path.join(dir, "autoremesher.js")); let mod = null;
    return { async remesh(pos, idx, target) { if (!mod) mod = await factory({ print() {}, printErr() {} }); try { return runEngine(mod, pos, idx, target); } catch (e) { mod = null; return { ok: false, error: String(e && e.message || e) }; } }, cancel() {} };
  }
  /** Browser engine: a fresh Web Worker per job (so Cancel can really stop it); falls back to the page's own thread if workers are not allowed. */
  function browserEngine(base) {
    base = base || "/app/vendor/autoremesher/"; let worker = null, cancelled = false, rejectNow = null, assets = null;
    const load = async () => { if (!assets) assets = Promise.all([fetch(base + "autoremesher.js").then((r) => { if (!r.ok) throw new Error("AutoRemesher script " + r.status); return r.text(); }), fetch(base + "autoremesher.wasm").then((r) => { if (!r.ok) throw new Error("AutoRemesher engine " + r.status); return r.arrayBuffer(); })]).catch((e) => { assets = null; throw e; }); return assets; };
    const workerSource = (js) => '"use strict";const AM=(function(){' + js + '\n;return AutoRemesherModule;})();const runEngine=' + runEngine.toString() + ';self.onmessage=async(e)=>{const d=e.data;try{const mod=await AM({instantiateWasm:function(info,ok){WebAssembly.instantiate(d.wasm,info).then(function(r){ok(r.instance,r.module);},function(e){self.postMessage({ok:false,error:"The remesh engine could not start: "+e.message});});return{};},print:function(){},printErr:function(){}});const r=runEngine(mod,d.pos,d.idx,d.target);if(r.ok)self.postMessage(r,[r.pos.buffer,r.quads.buffer]);else self.postMessage(r);}catch(err){self.postMessage({ok:false,error:String(err&&err.message||err)});}};';
    return {
      async remesh(pos, idx, target) {
        cancelled = false; const [js, wasm] = await load(); if (cancelled) throw new Error("Cancelled");
        let url = null; try { url = URL.createObjectURL(new Blob([workerSource(js)], { type: "text/javascript" })); worker = new Worker(url); } catch (e) { worker = null; }
        if (worker) {
          return await new Promise((resolve, reject) => {
            rejectNow = reject; const timer = setTimeout(() => { try { worker.terminate(); } catch (e) { /* ignore */ } reject(new Error("This took longer than " + MAX_RUN_MS / 60000 + " minutes, so it was stopped. Try fewer quads or reduce the part first.")); }, MAX_RUN_MS);
            const done = () => { clearTimeout(timer); rejectNow = null; try { worker.terminate(); } catch (e) { /* ignore */ } worker = null; if (url) URL.revokeObjectURL(url); };
            worker.onmessage = (e) => { done(); resolve(e.data); }; worker.onerror = (e) => { done(); reject(new Error("The remesh engine stopped: " + (e.message || "unknown error"))); };
            worker.postMessage({ pos, idx, target, wasm: wasm.slice(0) });
          });
        }
        const factory = new Function(js + "\n;return AutoRemesherModule;")(); const mod = await factory({ instantiateWasm(info, ok) { WebAssembly.instantiate(wasm, info).then((r) => ok(r.instance, r.module)); return {}; }, print() {}, printErr() {} }); return runEngine(mod, pos, idx, target);
      },
      cancel() { cancelled = true; if (worker) { try { worker.terminate(); } catch (e) { /* ignore */ } worker = null; } if (rejectNow) { const r = rejectNow; rejectNow = null; r(new Error("Cancelled")); } },
    };
  }

  // ---------------------------------------------------------------- the whole job on one part
  /** Reasons this part cannot be remeshed (plain words), or null. */
  function refuse(part) {
    if (!part || !part.pos || part.pos.length < 9) return "This part has no surface to remesh.";
    for (let i = 0; i < part.pos.length; i++) if (!Number.isFinite(part.pos[i])) return "This part has an invalid point (not a number).";
    const nt = triIdx(part).length / 3; if (nt < 4) return "This part has too few triangles to remesh.";
    if (nt > MAX_TRIS_IN) return "This part has " + Math.round(nt).toLocaleString("en-US") + " triangles; the limit is " + MAX_TRIS_IN.toLocaleString("en-US") + ". Use “Reduce triangles” first.";
    if (hasStrokes(part)) return "This part has paint strokes, which a new surface cannot keep. Bake or remove the paint first.";
    return null;
  }
  const clampQuads = (q) => Math.max(MIN_QUADS, Math.min(MAX_QUADS, Math.round(+q || 0)));
  /**
   * opts: { quads (wanted, about), hooks? }  → { pos, idx, uv|null, quadPos, quads, stats } or throws Error("plain words").
   * stats: quad counts, cleanliness, shape error against the welded input, volume change, orientation fix, timing, notes.
   */
  async function remeshPart(part, opts, engine) {
    const why = refuse(part); if (why) throw new Error(why);
    const want = clampQuads(opts && opts.quads), t0 = now();
    const prep = R.cleanMesh(part.pos, triIdx(part)); if (prep.idx.length < 12) throw new Error("After cleaning, this part has too few triangles to remesh.");
    const res = await engine.remesh(prep.pos, prep.idx, Math.round(want * TRIS_PER_QUAD));
    if (!res || !res.ok) throw new Error((res && res.error) || "The remesh engine failed.");
    const st0 = quadStats(res.pos, res.quads, res.pos.length / 3); if (st0.outOfRange) throw new Error("The remesh engine returned a broken result; nothing was changed.");
    let quads = res.quads, tris = quadsToTris(res.pos, quads);
    if (tris.length < 12) throw new Error("The remesh came out almost empty; nothing was changed.");
    const agree = facingAgreement(prep.pos, prep.idx, res.pos, tris); let flipped = false;
    if (agree < 0.5) { flipTris(tris); quads = flipQuads(quads.slice()); flipped = true; }
    const stats0 = quadStats(res.pos, quads, res.pos.length / 3);
    let out = { pos: res.pos, idx: tris, uv: null }, uvNote = null;
    if (part.uv && part.uv.length === (part.pos.length / 3) * 2) { out = R.carryUV(part.pos, triIdx(part), part.uv, out.pos, out.idx); uvNote = "Texture coordinates were re-projected from the old surface; seams are kept by splitting points, and textures can stretch a little."; }
    const err = R.shapeError(prep.pos, prep.idx, res.pos, quadsToTris(res.pos, quads));
    const dropped = R.uncarried(part);
    return {
      pos: out.pos, idx: out.idx, uv: out.uv || null, quadPos: res.pos, quads,
      stats: Object.assign({}, stats0, { wanted: want, trianglesBefore: triIdx(part).length / 3, trianglesAfter: out.idx.length / 3, pointsAfter: out.pos.length / 3, shape: { maxMm: err.maxMm, meanMm: err.meanMm, maxPct: err.maxPct, meanPct: err.meanPct, volumeChangePct: err.volumeChangePct, closedBoth: err.closed }, flipped, facingAgreement: agree, uvNote, dropped, ms: now() - t0 }),
    };
  }
  /** The result of remeshPart → the data fields of a remesh_apply operation. */
  function encodeResult(part, r) {
    const f = { pos: enc(r.pos), idx: enc(r.idx), vertsIn: part.pos.length / 3, trisIn: triIdx(part).length / 3, quads: r.stats.quads };
    if (r.uv) f.uv = enc(r.uv); return f;
  }

  // ---------------------------------------------------------------- the replayable op
  function applyData(p, op) {
    if (hasStrokes(p)) throw new Error("remesh_apply: this part has paint strokes, which a new surface cannot keep.");
    if (op.vertsIn !== p.pos.length / 3 || op.trisIn !== triIdx(p).length / 3) throw new Error("remesh_apply: the part is not the one this remesh was made for (point or triangle count differs).");
    const pos = decF32(op.pos), idx = decU32(op.idx), nv = pos.length / 3;
    if (pos.length < 9 || pos.length % 3) throw new Error("remesh_apply: bad point data.");
    if (idx.length < 3 || idx.length % 3) throw new Error("remesh_apply: bad triangle data.");
    if (nv > 2000000 || idx.length / 3 > 4000000) throw new Error("remesh_apply: the data is too big.");
    for (let i = 0; i < pos.length; i++) if (!Number.isFinite(pos[i])) throw new Error("remesh_apply: a point is not a number.");
    for (let i = 0; i < idx.length; i++) if (!(idx[i] < nv)) throw new Error("remesh_apply: a triangle uses a point that does not exist.");
    let uv = null; if (op.uv !== undefined) { uv = decF32(op.uv); if (uv.length !== nv * 2) throw new Error("remesh_apply: the texture data does not match the points."); for (let i = 0; i < uv.length; i++) if (!Number.isFinite(uv[i])) throw new Error("remesh_apply: a texture number is invalid."); }
    return { pos, idx, uv };
  }
  if (C && C.registerOp) {
    C.registerOp(OP, { doc: "INTERNAL (written by the Clean quad remesh tool, not for AI use): replaces the surface of the target part with a precomputed remeshed one (points, triangles, optional texture coordinates).", args: { pos: "string!", idx: "string!", uv: "string", vertsIn: "number!", trisIn: "number!", quads: "number" } }, (m, op, t) => {
      if (t.parts.length !== 1) throw new Error("remesh_apply needs exactly one target part.");
      const p = t.parts[0], r = applyData(p, op), q = Object.assign({}, p, { pos: r.pos, idx: r.idx });
      for (const k of R.uncarried(p)) delete q[k];
      delete q.uvInfo; delete q.paint; if (r.uv) q.uv = r.uv; else { delete q.uv; delete q.map; }
      m.parts[m.parts.indexOf(p)] = q; return m;
    }, true);
  }

  // ---------------------------------------------------------------- the dialog (browser only)
  if (typeof window !== "undefined" && window.SyokMesh3DExt) {
    const css = "font:13px/1.45 system-ui,sans-serif;color:#E5E1F5;";
    const el = (tag, style, text) => { const e = document.createElement(tag); if (style) e.style.cssText = style; if (text !== undefined) e.textContent = text; return e; };
    const btn = (label, primary) => { const b = el("button", "padding:6px 14px;border-radius:7px;border:1px solid #3a3358;font:inherit;cursor:pointer;color:#fff;" + (primary ? "background:linear-gradient(135deg,#7C3AED,#6366F1);border-color:transparent;" : "background:#14101F;"), label); b.type = "button"; return b; };
    const fmt = (n) => Math.round(n).toLocaleString("en-US");
    function openDialog(api, ctx) {
      const a = ctx.needSel("Tap the part you want to remesh first (in the 3D view or the Parts list)."); if (!a) return;
      const name = a.S.selected, partNow = () => a.S.hist.model.parts.find((p) => p.name === name); let part = partNow(); if (!part) return;
      if (document.getElementById("m3qDlg")) return;
      const tris = () => triIdx(part).length / 3;
      const back = el("div", "position:fixed;inset:0;z-index:10000;background:rgba(7,5,14,.72);display:flex;align-items:center;justify-content:center;"); back.id = "m3qDlg";
      const box = el("div", css + "background:#07050E;border:1px solid #2b2446;border-radius:12px;padding:16px 18px;width:min(480px,94vw);max-height:92vh;overflow:auto;box-shadow:0 12px 40px rgba(0,0,0,.6);"); box.setAttribute("role", "dialog"); box.setAttribute("aria-label", "Clean quad remesh");
      box.appendChild(el("div", "font-size:13.5px;font-weight:600;margin-bottom:4px;", "🔲 Clean quad remesh"));
      box.appendChild(el("div", "color:#a79fc7;margin-bottom:10px;", "Rebuilds the surface as a tidy grid of four-sided faces (quads), which is easier to sculpt, rig and animate. The result is a new surface that follows the old one closely. You see the numbers first and can undo it."));
      const cur = el("div", "margin-bottom:10px;"); box.appendChild(cur);
      const row = el("div", "display:flex;align-items:center;gap:8px;margin:6px 0;"), lab = el("label", "min-width:120px;", "Quads you want:"), num = el("input", "width:110px;background:#14101F;color:#E5E1F5;border:1px solid #3a3358;border-radius:6px;padding:4px 6px;font:inherit;"); num.type = "number"; num.min = MIN_QUADS; num.max = MAX_QUADS; num.id = "m3qNum"; lab.htmlFor = "m3qNum"; row.append(lab, num, el("span", "color:#a79fc7;", "(" + fmt(MIN_QUADS) + " – " + fmt(MAX_QUADS) + ", about)")); box.appendChild(row);
      box.appendChild(el("div", "color:#a79fc7;margin:2px 0 6px;", "Tip: 1,000 to 5,000 quads is good for a character; the count you get can differ by about 10%."));
      const bar = el("div", "height:6px;background:#14101F;border-radius:3px;margin:10px 0 4px;overflow:hidden;display:none;"), fill = el("div", "height:100%;width:40%;background:linear-gradient(90deg,#7C3AED,#6366F1);"); bar.appendChild(fill); box.appendChild(bar);
      const msg = el("div", "margin:6px 0;min-height:18px;white-space:pre-wrap;"); box.appendChild(msg);
      const btns = el("div", "display:flex;gap:8px;justify-content:flex-end;margin-top:10px;"), go = btn("Remesh", true), apply = btn("Use this result", true), close = btn("Close"); apply.style.display = "none"; btns.append(close, apply, go); box.appendChild(btns);
      back.appendChild(box); document.body.appendChild(back);
      let busy = false, closed = false, result = null, engine = null, tick = null;
      const refresh = () => { cur.textContent = "Part “" + name + "” has " + fmt(tris()) + " triangles."; };
      num.value = Math.max(MIN_QUADS, Math.min(MAX_QUADS, Math.round(tris() / 8 / 50) * 50 || 1000)); refresh();
      const stopTimer = () => { if (tick) { clearInterval(tick); tick = null; } };
      const shut = () => { if (busy) { if (engine) engine.cancel(); msg.textContent = "Cancelling…"; return; } closed = true; stopTimer(); document.removeEventListener("keydown", onKey, true); back.remove(); };
      const onKey = (e) => { if (e.key === "Escape") { e.stopPropagation(); shut(); } };
      document.addEventListener("keydown", onKey, true); close.addEventListener("click", shut); back.addEventListener("mousedown", (e) => { if (e.target === back) shut(); });
      const describe = (s) => {
        const L = ["Result: " + fmt(s.quads) + " quads (you asked for about " + fmt(s.wanted) + ") in " + (s.ms / 1000).toFixed(1) + " s."];
        L.push(s.closed ? "The surface is closed (no gaps)." : "Open edges: " + fmt(s.openEdges) + (s.nonManifoldEdges ? ", edges shared by 3+ faces: " + fmt(s.nonManifoldEdges) : "") + ". Small gaps like this can appear on boxy shapes with sharp corners, and on surfaces that were open to begin with (their corners and borders can also be trimmed a little).");
        L.push("Shape change: at most " + s.shape.maxMm.toFixed(2) + " mm (" + s.shape.maxPct.toFixed(2) + "% of the model size), on average " + s.shape.meanMm.toFixed(3) + " mm (" + s.shape.meanPct.toFixed(3) + "%)." + (s.shape.volumeChangePct === null ? "" : " Volume change: " + s.shape.volumeChangePct.toFixed(2) + "%."));
        L.push(Math.round(s.squarePct) + "% of the quads are close to square; " + Math.round(s.valence4Pct) + "% of the points have the ideal four neighbours.");
        if (s.shape.maxPct > 3) L.push("The shape changed quite a lot. Try more quads for a closer match.");
        const notes = []; if (s.uvNote) notes.push(s.uvNote); if (s.dropped && s.dropped.length) notes.push("Could not be carried over: " + s.dropped.join(", ") + "."); if (notes.length) L.push(notes.join(" "));
        L.push("The studio stores triangles, so each quad is saved as two triangles.");
        return L.join("\n");
      };
      go.addEventListener("click", async () => {
        if (busy) { if (engine) engine.cancel(); msg.textContent = "Cancelling…"; return; }
        part = partNow(); if (!part) { msg.textContent = "That part is gone."; return; }
        const why = refuse(part); if (why) { msg.style.color = "#fca5a5"; msg.textContent = why; return; }
        const want = clampQuads(num.value); num.value = want;
        busy = true; result = null; apply.style.display = "none"; go.textContent = "Cancel"; close.disabled = true; bar.style.display = "block"; msg.style.color = "#E5E1F5";
        const t0 = now(); msg.textContent = "Remeshing on this computer… 0 s (a big part can take a minute)"; tick = setInterval(() => { msg.textContent = "Remeshing on this computer… " + Math.round((now() - t0) / 1000) + " s (a big part can take a minute)"; }, 500);
        engine = browserEngine();
        try {
          const r = await remeshPart(part, { quads: want }, engine); if (closed) return;
          result = r; msg.textContent = describe(r.stats); apply.style.display = ""; go.textContent = "Remesh again";
        } catch (err) { msg.style.color = err.message === "Cancelled" ? "#E5E1F5" : "#fca5a5"; msg.textContent = err.message === "Cancelled" ? "Cancelled — nothing was changed." : "Could not remesh: " + err.message; go.textContent = "Remesh"; }
        stopTimer(); engine = null; busy = false; close.disabled = false; bar.style.display = "none";
      });
      apply.addEventListener("click", () => {
        if (!result || busy) return; part = partNow(); if (!part) { msg.textContent = "That part is gone."; return; }
        try {
          const op = Object.assign({ op: OP, target: ctx.tgt() }, encodeResult(part, result)), n0 = tris();
          ctx.run([op], "Remeshed " + name + " into about " + fmt(result.stats.quads) + " quads (" + fmt(n0) + " → " + fmt(result.stats.trianglesAfter) + " triangles).");
          part = partNow(); refresh(); apply.style.display = "none"; result = null; msg.style.color = "#E5E1F5"; msg.textContent = "Done. Use Undo (Ctrl+Z) to go back to the old surface.";
        } catch (err) { msg.style.color = "#fca5a5"; msg.textContent = "Could not apply: " + err.message; }
      });
    }
    window.SyokMesh3DExt.add({ id: "quad-remesh", menu: "Tools", label: "🔲 Clean quad remesh…", run: openDialog });
  }

  const api = { quadsToTris, quadStats, facingAgreement, runEngine, nodeEngine, browserEngine, refuse, remeshPart, encodeResult, applyData, LIMITS, OP, TRIS_PER_QUAD };
  if (typeof module !== "undefined" && module.exports) module.exports = api;
  root.SyokMesh3DAutoRemesh = Object.assign(root.SyokMesh3DAutoRemesh || {}, api);
})(typeof window !== "undefined" ? window : globalThis);
