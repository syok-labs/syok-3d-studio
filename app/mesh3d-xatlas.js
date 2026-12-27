/*
 * Syok AI — 🧊 3D Studio: UV repacking with xatlas, the first "fixer" of the repair registry (mesh3d-repair.js).
 *
 * xatlas (github.com/jpcy/xatlas, MIT licence; compiled to WebAssembly as the npm package xatlas-web 0.1.0, MIT, Copyright 2018-2020
 * Jonathan Young) cuts a model into pieces and packs them into the texture square. On the doll test model it used 59.8% of the texture where
 * our own unwrap used 24.5% — but a little more stretch, so the result is kept ONLY when it measurably wins (see accept()).
 *
 * Rules that keep this safe:
 *   - Only parts that carry OUR OWN unwrap (uvInfo), have no brush strokes, and fewer than 65,536 points. A generator's texture is never replaced.
 *   - xatlas runs in the browser, on this computer. Nothing is sent anywhere.
 *   - The result enters the model as a data-carrying operation (uv_apply): the exact point map, triangle list and UV numbers, checked when applied
 *     (every triangle must still use the same original points). Undo, redo and saved versions replay it with no WebAssembly.
 * Pure parts run in Node for the tests; the WebAssembly part needs a browser.
 */
(function (root) {
  "use strict";
  const C = root.SyokMesh3DCore || (typeof require !== "undefined" ? (function () { try { return require("./mesh3d-core.js"); } catch (e) { return null; } })() : null);
  const Repair = root.SyokMesh3DRepair || (typeof require !== "undefined" ? (function () { try { return require("./mesh3d-repair.js"); } catch (e) { return null; } })() : null);
  const UvMod = root.SyokMesh3DUv || (typeof require !== "undefined" ? (function () { try { return require("./mesh3d-uv.js"); } catch (e) { return null; } })() : null);

  const OP = "uv_apply", MAX_VERTS = 65535, LOW_PACKING = 35, MIN_GAIN = 1.2, MIN_DENSITY_GAIN = 1.1, MAX_P99 = 4.0, MAX_MEAN = 1.4;
  const LIMITS = { LOW_PACKING, MIN_GAIN, MIN_DENSITY_GAIN, MAX_P99, MAX_MEAN, MAX_VERTS };

  // ---------------------------------------------------------------- base64 for typed arrays
  function toB64(u8) {
    if (typeof Buffer !== "undefined") return Buffer.from(u8.buffer, u8.byteOffset, u8.byteLength).toString("base64");
    let s = ""; for (let i = 0; i < u8.length; i += 0x8000) s += String.fromCharCode.apply(null, u8.subarray(i, i + 0x8000)); return btoa(s);
  }
  function fromB64(str) {
    if (typeof str !== "string" || /[^A-Za-z0-9+/=]/.test(str)) throw new Error("uv_apply: a data field is not valid base64.");
    if (typeof Buffer !== "undefined") { const b = Buffer.from(str, "base64"); return new Uint8Array(b.buffer.slice(b.byteOffset, b.byteOffset + b.byteLength)); }
    const s = atob(str), u = new Uint8Array(s.length); for (let i = 0; i < s.length; i++) u[i] = s.charCodeAt(i); return u;
  }
  const u32 = (a) => toB64(new Uint8Array(Uint32Array.from(a).buffer));
  const u16 = (a) => toB64(new Uint8Array(Uint16Array.from(a).buffer));
  const readU32 = (s) => { const u = fromB64(s); if (u.length % 4) throw new Error("uv_apply: bad data length."); return new Uint32Array(u.buffer, u.byteOffset, u.length / 4); };
  const readU16 = (s) => { const u = fromB64(s); if (u.length % 2) throw new Error("uv_apply: bad data length."); return new Uint16Array(u.buffer, u.byteOffset, u.length / 2); };

  /** The numbers an xatlas run produced → the data fields of a uv_apply operation. uv is stored in 16 bits per number (1/65535 of the picture). */
  function encode(res) {
    const uq = new Uint16Array(res.uv.length); for (let i = 0; i < uq.length; i++) uq[i] = Math.round(Math.min(1, Math.max(0, res.uv[i])) * 65535);
    return { orig: u32(res.orig), idx: u32(res.newIdx), uv: u16(uq) };
  }

  /** Report for a finished unwrap: same figures and the same method as our own unwrap's report. orig (new point → original point) and origIdx give the seams. */
  function uvStats(pos, idx, uv, size, orig, origIdx) {
    const T = idx.length / 3, NV = pos.length / 3;
    let uvArea = 0, area3 = 0; const ar = new Float64Array(T), ua = new Float64Array(T);
    for (let t = 0; t < T; t++) {
      const a = idx[t * 3], b = idx[t * 3 + 1], c = idx[t * 3 + 2];
      const e1x = pos[b * 3] - pos[a * 3], e1y = pos[b * 3 + 1] - pos[a * 3 + 1], e1z = pos[b * 3 + 2] - pos[a * 3 + 2], e2x = pos[c * 3] - pos[a * 3], e2y = pos[c * 3 + 1] - pos[a * 3 + 1], e2z = pos[c * 3 + 2] - pos[a * 3 + 2];
      ar[t] = Math.hypot(e1y * e2z - e1z * e2y, e1z * e2x - e1x * e2z, e1x * e2y - e1y * e2x) / 2;
      ua[t] = Math.abs((uv[b * 2] - uv[a * 2]) * (uv[c * 2 + 1] - uv[a * 2 + 1]) - (uv[c * 2] - uv[a * 2]) * (uv[b * 2 + 1] - uv[a * 2 + 1])) / 2;
      uvArea += ua[t]; area3 += ar[t];
    }
    const g = uvArea > 0 ? area3 / uvArea : 1, ratio = [];
    for (let t = 0; t < T; t++) { if (!(ar[t] > 1e-9)) continue; if (ua[t] <= 0) { ratio.push(Infinity); continue; } const r = ar[t] / ua[t] / g; ratio.push(Math.max(r, 1 / r)); }
    ratio.sort((x, y) => x - y);
    const pct = (q) => (ratio.length ? ratio[Math.min(ratio.length - 1, Math.floor(q * ratio.length))] : 1), worstN = Math.max(1, Math.ceil(ratio.length * 0.01)), fin = ratio.filter(Number.isFinite);
    // charts = groups of triangles that share a point (xatlas gives every chart its own points)
    const par = new Int32Array(NV); for (let i = 0; i < NV; i++) par[i] = i;
    const find = (x) => { while (par[x] !== x) { par[x] = par[par[x]]; x = par[x]; } return x; };
    const used = new Uint8Array(NV);
    for (let t = 0; t < T; t++) { const a = idx[t * 3], b = idx[t * 3 + 1], c = idx[t * 3 + 2]; used[a] = used[b] = used[c] = 1; const ra = find(a), rb = find(b), rc = find(c); par[rb] = ra; par[find(rc)] = find(ra); }
    const roots = new Set(); for (let i = 0; i < NV; i++) if (used[i]) roots.add(find(i));
    // seams = edges of the original model whose two sides ended up on different new points
    let seams = 0;
    if (orig && origIdx) {
      const seen = new Map();
      for (let t = 0; t < T; t++) for (let k = 0; k < 3; k++) {
        const na = idx[t * 3 + k], nb = idx[t * 3 + ((k + 1) % 3)], oa = orig[na], ob = orig[nb];
        const key = oa < ob ? oa * 65536 + ob : ob * 65536 + oa, pair = na < nb ? na * 2097152 + nb : nb * 2097152 + na, prev = seen.get(key);
        if (prev === undefined) seen.set(key, pair); else if (prev !== -1 && prev !== pair) { seen.set(key, -1); seams++; }
      }
    }
    const S = uvArea > 0 && area3 > 0 ? Math.sqrt(uvArea / area3) : 0;
    return {
      charts: roots.size, triangles: T, vertsIn: origIdx ? new Set(origIdx).size : NV, vertsWelded: origIdx ? new Set(origIdx).size : NV, vertsOut: NV, seamVertsAdded: orig ? NV - new Set(orig).size : 0, seams,
      efficiency: Math.round(uvArea * 1000) / 10, margin: 0, uvPerMm: S, texelsPerMm: Math.round(S * size * 100) / 100,
      stretch: { mean: fin.length ? fin.reduce((s, v) => s + v, 0) / fin.length : 1, p99: pct(0.99), worst1PercentMean: ratio.length ? ratio.slice(ratio.length - worstN).reduce((s, v) => s + v, 0) / worstN : 1, max: ratio.length ? ratio[ratio.length - 1] : 1 },
      overlapFallbacks: 0, engine: "xatlas",
    };
  }

  const hasStrokes = (p) => !!(p.paint && Array.isArray(p.paint.chunks) && p.paint.chunks.length);
  const vcount = (p) => p.pos.length / 3;

  // ---------------------------------------------------------------- the operation
  /** Check the data and build the new part fields. Throws plain-words errors. p is not changed. */
  function applyData(p, op) {
    if (hasStrokes(p)) throw new Error(`“${p.name}” has brush strokes; a new UV map would break them. Clear the paint first.`);
    const nv = vcount(p);
    if (nv > MAX_VERTS) throw new Error(`“${p.name}” has more than ${MAX_VERTS} points; reduce it first.`);
    const inIdx = p.idx || Uint32Array.from({ length: nv }, (_, i) => i);
    if (op.vertsIn !== nv || op.trisIn !== inIdx.length / 3) throw new Error(`“${p.name}” changed since the repair was prepared (${nv} points, ${inIdx.length / 3} triangles; expected ${op.vertsIn} and ${op.trisIn}).`);
    const orig = readU32(op.orig), nidx = readU32(op.idx), uvq = readU16(op.uv), NV = orig.length;
    if (!NV || uvq.length !== NV * 2) throw new Error("uv_apply: the point map and the UV list do not match.");
    if (nidx.length !== inIdx.length) throw new Error("uv_apply: the triangle list has a different size than the part.");
    for (let i = 0; i < NV; i++) if (orig[i] >= nv) throw new Error("uv_apply: a point refers to a point the part does not have.");
    for (let k = 0; k < nidx.length; k++) { const n = nidx[k]; if (n >= NV) throw new Error("uv_apply: a triangle refers to a missing point."); if (orig[n] !== inIdx[k]) throw new Error("uv_apply: a triangle would change shape (its points do not match the original)."); }
    const pos = new Float32Array(NV * 3), uv = new Float32Array(NV * 2);
    for (let i = 0; i < NV; i++) { const o = orig[i] * 3; pos[i * 3] = p.pos[o]; pos[i * 3 + 1] = p.pos[o + 1]; pos[i * 3 + 2] = p.pos[o + 2]; }
    for (let i = 0; i < uv.length; i++) uv[i] = uvq[i] / 65535;
    const size = [256, 512, 1024, 2048].includes(op.size) ? op.size : (p.paint && p.paint.size) || 1024;
    const info = uvStats(pos, nidx, uv, size, orig, inIdx);
    return { pos, idx: Uint32Array.from(nidx), uv, info, size };
  }

  if (C && C.registerOp) {
    C.registerOp(OP, { doc: "INTERNAL (written by the repair tools, not for AI use): replaces the UV map of the target part with a precomputed one (point map, triangle list and UV numbers).", args: { orig: "string!", idx: "string!", uv: "string!", vertsIn: "number!", trisIn: "number!", size: "number" } }, (m, op, t) => {
      if (t.parts.length !== 1) throw new Error("uv_apply needs exactly one target part.");
      const p = t.parts[0], r = applyData(p, op), rgbHex = UvMod && UvMod.rgbHex ? UvMod.rgbHex : () => "#bfbfc7";
      p.pos = r.pos; p.idx = r.idx; C.dropPictures(p); p.uv = r.uv; p.uvInfo = r.info;
      const keep = p.paint && p.paint.base && p.paint.base.kind === "checker";
      p.paint = { size: r.size, base: keep ? { kind: "checker" } : { kind: "color", hex: rgbHex(p.color) }, chunks: [] };
      if (keep && UvMod && UvMod.bakePart) UvMod.bakePart(p, p.paint); // the test picture stays on screen
      return m;
    }, true);
  }

  // ---------------------------------------------------------------- the finding rule and the accept test
  const RULE_CODE = "uv_packing_low";
  function eligible(p) { return !!(p && p.uv && p.uvInfo && p.uvInfo.engine !== "xatlas" && p.uv.length === (p.pos.length / 3) * 2 && !hasStrokes(p)); }
  if (Repair) {
    Repair.addRule((model) => {
      const out = [];
      for (const p of model.parts) {
        if (!eligible(p) || !(p.uvInfo.efficiency < LOW_PACKING)) continue;
        if (vcount(p) > MAX_VERTS) { out.push({ code: "uv_part_too_big", severity: "info", part: p.name, message: `“${p.name}” has too many points (${vcount(p)}) to repack; reduce it first.` }); continue; }
        out.push({ code: RULE_CODE, severity: "warn", part: p.name, message: `“${p.name}” uses only ${p.uvInfo.efficiency}% of its texture picture.` });
      }
      return out;
    });
  }
  // Both "before" and "after" are measured the same way, from the real triangles (not from stored reports), so the comparison is fair.
  const readMeasure = (p) => { if (!p || !p.uvInfo || !p.uv || p.uv.length !== (p.pos.length / 3) * 2) return null; const idx = p.idx || Uint32Array.from({ length: p.pos.length / 3 }, (_, i) => i), s = uvStats(p.pos, idx, p.uv, 1024, null, null); return { engine: p.uvInfo.engine || "built-in", efficiency: s.efficiency, uvPerMm: s.uvPerMm, mean: s.stretch.mean, p99: s.stretch.p99 }; };
  const measure = (model, finding) => { const p = model.parts.find((x) => x.name === finding.part); return readMeasure(p); };
  /** Keep xatlas only when it wins on packing AND texture detail AND the stretch stays inside fixed limits (never changed to make a result pass). */
  function accept(b, a) {
    if (!b || !a) return { ok: false, reason: "Could not measure." };
    const line = `packing ${b.efficiency}% → ${a.efficiency}%, worst-1% stretch ${b.p99.toFixed(1)}× → ${a.p99.toFixed(1)}×`;
    if (a.engine !== "xatlas") return { ok: false, reason: "The new UV map was not applied." };
    if (!(a.efficiency >= b.efficiency * MIN_GAIN)) return { ok: false, reason: `Packing did not improve enough (${line}).` };
    if (!(a.uvPerMm >= b.uvPerMm * MIN_DENSITY_GAIN)) return { ok: false, reason: `Texture detail did not improve enough (${line}).` };
    if (!(a.p99 <= MAX_P99)) return { ok: false, reason: `Too much stretch (${line}; limit ${MAX_P99}×).` };
    if (!(a.mean <= MAX_MEAN)) return { ok: false, reason: `Too much average stretch (${a.mean.toFixed(2)}×; limit ${MAX_MEAN}×).` };
    return { ok: true, reason: line };
  }

  // ---------------------------------------------------------------- xatlas itself (browser)
  let loading = null;
  const BASE = "/app/vendor/xatlas/";
  function loadXatlas() {
    if (loading) return loading;
    loading = (async () => {
      const [js, wasm] = await Promise.all([fetch(BASE + "xatlas-web.js").then((r) => { if (!r.ok) throw new Error("xatlas script " + r.status); return r.text(); }), fetch(BASE + "xatlas-web.wasm").then((r) => { if (!r.ok) throw new Error("xatlas engine " + r.status); return r.arrayBuffer(); })]);
      const factory = new Function(js + "\n;return Module;")();
      return await new Promise((res, rej) => {
        const t = setTimeout(() => rej(new Error("xatlas did not start")), 15000);
        const o = factory({ wasmBinary: wasm, locateFile: (f) => f });
        if (o && typeof o.then === "function") o.then((m) => { clearTimeout(t); res(m); }, rej); else o.onRuntimeInitialized = () => { clearTimeout(t); res(o); };
      });
    })().catch((e) => { loading = null; throw e; });
    return loading;
  }
  /** The same checks, in the same words, whichever way xatlas is run (they happen before anything is started). */
  function checkInput(pos) {
    const nv = pos.length / 3;
    if (nv > MAX_VERTS) throw new Error("This part has more than " + MAX_VERTS + " points.");
    for (let i = 0; i < pos.length; i++) if (!Number.isFinite(pos[i])) throw new Error("The part has an invalid point.");
  }
  /** Run xatlas on one part, on THIS thread. Returns { newIdx, orig, uv }. Always cleans up its atlas (a left-over atlas corrupts the next run).
   *  This exact function also runs inside the Web Worker (mesh3d-xatlas-worker.js loads this file), so both ways give identical numbers. */
  async function runXatlasLocal(pos, idx) {
    const nv = pos.length / 3;
    checkInput(pos);
    const M = await loadXatlas();
    // NEVER call destroyAtlas() when no atlas is open: it crashes the whole browser tab (found by test), so an "open" flag guards every call.
    if (M.__atlasOpen) { try { M.destroyAtlas(); } catch (e) { /* ignore */ } M.__atlasOpen = false; }
    M.createAtlas(); M.__atlasOpen = true;
    try {
      const mi = M.createMesh(nv, idx.length, false, false);
      M.HEAPU16.set(Uint16Array.from(idx), mi.indexOffset / 2); M.HEAPF32.set(pos, mi.positionOffset / 4);
      const st = M.addMesh(); if (st !== 0) throw new Error("xatlas refused the mesh (code " + st + ").");
      M.generateAtlas();
      const md = M.getMeshData(mi.meshId), buf = M.HEAPU8.buffer;
      if (!md.newVertexCount || md.newIndexCount !== idx.length) throw new Error("xatlas returned an unexpected result.");
      return {
        newIdx: new Uint32Array(buf.slice(md.indexOffset, md.indexOffset + md.newIndexCount * 4)),
        orig: new Uint32Array(buf.slice(md.originalIndexOffset, md.originalIndexOffset + md.newVertexCount * 4)),
        uv: new Float32Array(buf.slice(md.uvOffset, md.uvOffset + md.newVertexCount * 8)),
      };
    } finally { if (M.__atlasOpen) { try { M.destroyAtlas(); } catch (e) { /* ignore */ } M.__atlasOpen = false; } }
  }

  // ---------------------------------------------------------------- the Web Worker (keeps the page responsive on big parts)
  // The first call starts ONE worker (app/mesh3d-xatlas-worker.js, which loads this same file); requests are answered one at a time.
  // If a worker cannot be used (no Worker support, the file cannot be loaded, the engine cannot start inside it) the run silently happens on the
  // main thread instead, with the same code and the same result — the page then freezes while it works, exactly as before. A real xatlas error
  // (a refused mesh, bad input) is reported as an error and does NOT trigger the fallback.
  const config = { workerUrl: "/app/mesh3d-xatlas-worker.js" };
  const state = { worker: null, broken: false, seq: 0, pending: new Map(), last: null };
  function dropWorker(why) {
    state.broken = true; state.why = why;
    const w = state.worker; state.worker = null; try { if (w) w.terminate(); } catch (e) { /* ignore */ }
    const p = [...state.pending.values()]; state.pending.clear(); for (const q of p) q.fallback(why);
  }
  /** For tests and recovery: stop the worker and forget that it ever failed, so the next run tries it again. */
  function resetWorker() { const w = state.worker; state.worker = null; state.broken = false; state.why = null; state.last = null; state.pending.clear(); try { if (w) w.terminate(); } catch (e) { /* ignore */ } }
  function getWorker() {
    if (state.worker) return state.worker;
    if (state.broken || typeof Worker === "undefined") return null;
    try {
      const w = new Worker(config.workerUrl);
      w.onmessage = (e) => {
        const m = e.data || {}, q = state.pending.get(m.id); if (!q) return; state.pending.delete(m.id);
        if (m.ok) q.resolve({ newIdx: m.newIdx, orig: m.orig, uv: m.uv });
        else if (m.startFail) { q.fallback(m.error); state.broken = true; }
        else q.reject(new Error(m.error || "xatlas failed."));
      };
      w.onerror = (e) => { if (e && e.preventDefault) e.preventDefault(); dropWorker((e && e.message) || "the worker could not start"); };
      state.worker = w; return w;
    } catch (e) { state.broken = true; state.why = e.message; return null; }
  }
  /** Run xatlas on one part. Uses the Web Worker when it can (the page stays responsive), else this thread. opts.noWorker forces this thread. */
  async function runXatlas(pos, idx, opts) {
    checkInput(pos);
    const w = opts && opts.noWorker ? null : getWorker();
    if (!w) { state.last = "main"; return runXatlasLocal(pos, idx); }
    const id = ++state.seq;
    try {
      const r = await new Promise((resolve, reject) => {
        state.pending.set(id, { resolve, reject, fallback: (why) => reject(Object.assign(new Error(why || "worker unavailable"), { fallback: true })) });
        w.postMessage({ id, pos, idx }); // copied, not moved: the caller keeps its arrays
      });
      state.last = "worker"; return r;
    } catch (e) {
      if (!e.fallback) throw e;
      state.last = "main"; return runXatlasLocal(pos, idx);
    }
  }

  async function prepare(api, finding) {
    const p = api.S.hist.model.parts.find((x) => x.name === finding.part);
    if (!eligible(p)) return { reason: "This part is not one the repair may change (no own unwrap, or it has paint)." };
    if (vcount(p) > MAX_VERTS) return { reason: "Too many points for xatlas; reduce the part first." };
    api.setNote("Repacking “" + p.name + "” with xatlas on this computer… (a big part can take half a minute; you can keep working)", "");
    await new Promise((r) => setTimeout(r, 40)); // let the note appear before the page is busy
    const idx = p.idx || Uint32Array.from({ length: vcount(p) }, (_, i) => i);
    const res = await runXatlas(p.pos, idx), enc = encode(res);
    return { ops: [{ op: OP, target: { part: p.name }, vertsIn: vcount(p), trisIn: idx.length / 3, ...enc, size: (p.paint && p.paint.size) || 1024 }], say: "Repacked the UV map of “" + p.name + "” with xatlas." };
  }

  if (Repair) {
    Repair.addFixer({ id: "xatlas-uv", label: "xatlas UV repack", fixes: [RULE_CODE], where: "browser", cost: "free", licence: "MIT (xatlas, xatlas-web 0.1.0)", sendsModelOut: false, measure, accept, prepare });
    // Planned fixers: listed so the person sees what is coming, never run by the loop until they are built and their licences are checked.
    Repair.addFixer({ id: "hunyuan-paint", label: "Hunyuan3D-2.1 Paint (GPU)", fixes: ["texture_missing"], where: "gpu", cost: "gpu", licence: "Tencent Hunyuan community licence — read it (area limits apply) before use", ready: false, note: "Needs a large GPU (about 21 GB). Not available on free Spaces." });
    Repair.addFixer({ id: "autoremesher", label: "AutoRemesher (clean quad-style mesh)", fixes: ["mesh_messy"], where: "browser", cost: "free", licence: "MIT since 1.0.0 — a WebAssembly build is still needed", ready: false, note: "No browser build exists yet." });
  }

  const exported = { OP, LIMITS, RULE_CODE, encode, uvStats, applyData, accept, measure, eligible, runXatlas, runXatlasLocal, loadXatlas, resetWorker, toB64, fromB64, config, workerInfo: () => ({ last: state.last, broken: state.broken, why: state.why || null, hasWorker: !!state.worker }) };
  if (typeof module !== "undefined" && module.exports) module.exports = exported;
  root.SyokMesh3DXatlas = exported;

  // ---------------------------------------------------------------- browser hook: after "Unwrap this part", check and repair
  if (typeof document !== "undefined") {
    document.addEventListener("click", (e) => {
      const b = e.target && e.target.closest ? e.target.closest("#uvGo") : null; if (!b || !Repair) return;
      setTimeout(async () => {
        const api = root.SyokMesh3D && root.SyokMesh3D.api && root.SyokMesh3D.api(); if (!api || !api.S || !api.S.hist || !Repair.autoOn()) return;
        const run = (ops, say) => { const h = api.S.hist; try { h.apply(C.stampNew(ops)); } catch (err) { api.setNote(err.message, "err"); return false; } api.S.log.push({ role: "a", text: say }); api.afterEdit(""); return true; };
        const res = await Repair.auto(api, { run }, { only: [RULE_CODE], onStep: (m) => api.setNote(m, "") });
        if (res.results.length) api.setNote((res.results.some((r) => r.status === "kept") ? "✓ " : "") + Repair.summary(res), res.results.some((r) => r.status === "kept") ? "ok" : "");
      }, 300);
    }, true);
  }
})(typeof window !== "undefined" ? window : globalThis);
