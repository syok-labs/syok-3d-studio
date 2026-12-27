/*
 * Syok AI — 🧊 3D Studio: "📦 Compress GLB (smaller file)…" (Export menu) — a much smaller .glb for the web, AR and games, made entirely in this browser.
 * Written for this studio, MIT licence. The only third-party code is meshoptimizer 1.3.0 (MIT, Arseny Kapoulkine), vendored unchanged under app/vendor/meshopt/ with
 * its LICENSE; its WebAssembly is inside the two files, so nothing is fetched from a CDN. Draco was NOT added (see README: the npm package ships no licence file and
 * meshopt already does the job).
 *
 *   PRESETS                      Safe (positions 14 bit) / Smaller (12 bit) / Smallest (10 bit), each with the deviation limit that is shown to the user
 *   refusal(parts)               why the model cannot be used (empty, a point that is not a number, bad triangle numbers, too big) or null
 *   warningsFor(parts)           what cannot be kept (paint strokes, a texture that is not a picture inside the project), said BEFORE building
 *   loadEngine(opts)             the meshopt encoder + decoder (same-origin files; Node: from this folder)
 *   compress(parts, opts, eng)   the GLB: KHR_mesh_quantization (positions 16-bit grid, uv 16-bit, normals octahedral) + EXT_meshopt_compression, with a plain-float
 *                                fallback-less buffer layout exactly as gltfpack writes it; triangle order is kept (the codec may turn a triangle's corners round, never flip it), so every corner can be checked
 *   verify(glb, parts, eng, o)   the tool ALWAYS runs this: decodes the GLB it just made with the meshopt DECODER and compares every triangle corner with the original
 *                                (largest vertex deviation in mm and as % of the model size, triangle count exactly, which points were joined, normals, uv, colours)
 *   baselineGlb(parts)           the plain float32 GLB the studio's normal download writes (used for "original size" when the studio's own exporter is not there)
 *
 * Units: parts are millimetres, y up; the .glb stores metres (glTF standard). Same input → same bytes (nothing random, no clock). Nothing is uploaded.
 * What is kept: shape (every triangle, same order), colour, metal, rough, transparency, picture textures and layers (colour, bump, roughness + metal, glow, shade; png/jpeg inside the project, byte for byte) with their uv, part names.
 * What is not: paint strokes that have not been baked into a texture. Duplicate points are NOT welded, so flat and smooth shading look the same as before.
 */
(function (root) {
  "use strict";
  const IS_NODE = typeof process !== "undefined" && !!(process.versions && process.versions.node) && typeof window === "undefined";
  const SCRIPT_URL = typeof document !== "undefined" && document.currentScript && document.currentScript.src ? document.currentScript.src : "";

  // ---------------------------------------------------------------- the three quality presets
  // limitPct is the largest allowed vertex move, as a percent of the model's biggest side. It is fixed per preset (never adjusted to make a file pass).
  // The grid itself can only move a point by (√3/2) × biggest side ÷ (2^bits − 1): 0.0053 % / 0.021 % / 0.085 %, so each limit leaves about 2× room for rounding.
  const PRESETS = {
    safe: { id: "safe", label: "Safe", bits: 14, limitPct: 0.01, normalBits: 12, normalStride: 8, normalLimitDeg: 0.5 },
    smaller: { id: "smaller", label: "Smaller", bits: 12, limitPct: 0.04, normalBits: 8, normalStride: 4, normalLimitDeg: 2.5 },
    smallest: { id: "smallest", label: "Smallest", bits: 10, limitPct: 0.15, normalBits: 8, normalStride: 4, normalLimitDeg: 2.5 },
  };
  const LIMITS = { MAX_TRIS: 1500000, MAX_VERTS: 4500000, MAX_PARTS: 300, MAX_TEXTURE_BYTES: 24 * 1048576, UV_LIMIT: 2e-5, COLOR_LIMIT: 1e-6 };
  const EXT_MESHOPT = "EXT_meshopt_compression", EXT_QUANT = "KHR_mesh_quantization";
  const isNum = (v) => typeof v === "number" && Number.isFinite(v);
  const hasStrokes = (p) => !!(p.paint && Array.isArray(p.paint.chunks) && p.paint.chunks.length);
  const triCount = (p) => (p.idx ? p.idx.length : p.pos.length / 3) / 3;
  const fmt = (n) => Math.round(n).toLocaleString("en-US");
  const safeName = (s) => { const t = String(s || "model").replace(/\.(glb|gltf|obj|stl|ply)$/i, "").replace(/[^A-Za-z0-9._-]+/g, "_").replace(/^[._]+|[._]+$/g, ""); return t.slice(0, 60) || "model"; };
  function fmtBytes(n) { return n >= 1048576 ? (n / 1048576).toFixed(2) + " MB" : n >= 1024 ? (n / 1024).toFixed(1) + " KB" : n + " bytes"; }
  const triIdx = (p) => p.idx || Uint32Array.from({ length: p.pos.length / 3 }, (_, i) => i);

  // ---------------------------------------------------------------- what can and cannot be used
  /** Why this model cannot be compressed (plain words), or null. Looks only at sizes and numbers: cheap, runs before any heavy work. */
  function refusal(parts) {
    if (!Array.isArray(parts) || !parts.length) return "The model is empty — there is nothing to compress. Add or open a model first.";
    if (parts.length > LIMITS.MAX_PARTS) return "Too many parts (" + fmt(parts.length) + "; the limit is " + LIMITS.MAX_PARTS + "). Merge some parts first.";
    let tris = 0, verts = 0;
    for (const p of parts) {
      const nm = "“" + p.name + "”";
      if (!p.pos || !(p.pos.length >= 0) || p.pos.length % 3) return nm + " has a point list that is not a whole number of points.";
      if (p.idx && p.idx.length % 3) return nm + " has a triangle list that is not a whole number of triangles.";
      tris += triCount(p); verts += p.pos.length / 3;
      if (tris > LIMITS.MAX_TRIS) return "The model has more than " + fmt(LIMITS.MAX_TRIS) + " triangles, which is more than this tool will do in the browser. Use Export ▸ Reduce first.";
      if (verts > LIMITS.MAX_VERTS) return "The model has more than " + fmt(LIMITS.MAX_VERTS) + " points, which is more than this tool will do in the browser.";
    }
    if (!tris) return "The model has no triangles — there is nothing to compress.";
    for (const p of parts) {
      const nm = "“" + p.name + "”", nv = p.pos.length / 3;
      for (let i = 0; i < p.pos.length; i++) if (!Number.isFinite(p.pos[i])) return nm + " has a point that is not a number (NaN or infinite). Try Tools > Check and repair.";
      if (p.idx) for (let i = 0; i < p.idx.length; i++) { const v = p.idx[i]; if (!(v >= 0 && v < nv) || v !== Math.floor(v)) return nm + " has a triangle that points to a point that does not exist. Try Tools > Check and repair."; }
      if (p.uv) for (let i = 0; i < p.uv.length; i++) if (!Number.isFinite(p.uv[i])) return nm + " has a texture coordinate that is not a number.";
      if (p.color) for (let i = 0; i < 3; i++) if (!isNum(p.color[i])) return nm + " has a colour that is not a number.";
    }
    const bb = boundsOf(parts);
    if (!bb || !(bb.ext > 0)) return "The model has no size (all its points are in one place or on one line of zero length), so there is nothing to compress.";
    if (bb.ext > 1e7) return "The model is larger than 10 kilometres in some direction; the numbers would not be reliable.";
    return null;
  }
  /** Bounding box of the points the triangles actually use. → { min, max, ext (biggest side, mm) } or null */
  function boundsOf(parts) {
    const mn = [Infinity, Infinity, Infinity], mx = [-Infinity, -Infinity, -Infinity]; let any = false;
    for (const p of parts) { const ix = triIdx(p); for (let t = 0; t < ix.length; t++) { const v = ix[t] * 3; any = true; for (let k = 0; k < 3; k++) { const x = p.pos[v + k]; if (x < mn[k]) mn[k] = x; if (x > mx[k]) mx[k] = x; } } }
    return any ? { min: mn, max: mx, ext: Math.max(mx[0] - mn[0], mx[1] - mn[1], mx[2] - mn[2]) } : null;
  }
  const DATA_URL = /^data:(image\/(?:png|jpeg));base64,([A-Za-z0-9+/]*={0,2})$/;
  /** The picture inside a part's texture, if it can be kept: { mime, bytes } or { why } */
  function textureOf(p) {
    if (!p.map) return null;
    if (!p.uv || p.uv.length !== (p.pos.length / 3) * 2) return { why: "has a texture but no matching texture coordinates" };
    if (typeof p.map !== "string") return { why: "has a texture that is not a stored picture" };
    const m = DATA_URL.exec(p.map); if (!m) return { why: "has a texture that is not a PNG or JPEG stored inside the project" };
    const bytes = b64ToBytes(m[2]); if (bytes.length > LIMITS.MAX_TEXTURE_BYTES) return { why: "has a texture bigger than " + fmtBytes(LIMITS.MAX_TEXTURE_BYTES) };
    return { mime: m[1], bytes };
  }
  const Maps = root.SyokMesh3DMaps || (IS_NODE ? require("./mesh3d-maps.js") : null), LAYERS = ["normal", "mr", "emissive", "ao"];
  /** The picture layers besides the colour picture (bump, roughness + metal, glow, shade) that can be kept: { normal, … } of { mime, bytes, url }; empty when none. */
  function layersOf(p) { const L = p.maps && Maps ? Maps.layersOf(p) || {} : {}, out = {}; for (const k of LAYERS) if (L[k] && L[k].bytes.length <= LIMITS.MAX_TEXTURE_BYTES) out[k] = L[k]; return out; }
  /** What cannot be kept, in plain words, to show BEFORE building. */
  function warningsFor(parts) {
    const w = [];
    for (const p of parts || []) {
      if (hasStrokes(p)) w.push("Paint strokes on “" + p.name + "” are not stored in the compressed file (its colour and material values are). Bake them into a texture first if you need them.");
      const t = p.map ? textureOf(p) : null; if (t && t.why) w.push("“" + p.name + "” " + t.why + ", so the texture is left out (its plain colour is kept).");
      if (p.maps) { const L = layersOf(p); for (const k of LAYERS) if (p.maps[k] && !L[k]) w.push("The " + Maps.LABEL[k].toLowerCase() + " layer of “" + p.name + "” cannot be stored (it is not a PNG or JPEG that fits its surface), so it is left out."); }
    }
    if ((parts || []).some((p) => p.moves && p.moves.length)) w.push("The skeleton and the movements are not stored in the compressed file. Use Export ▸ GLB when you need them.");
    return w;
  }
  function b64ToBytes(s) { if (typeof Buffer !== "undefined") { const b = Buffer.from(s, "base64"); return new Uint8Array(b.buffer.slice(b.byteOffset, b.byteOffset + b.byteLength)); } const a = atob(s), u = new Uint8Array(a.length); for (let i = 0; i < a.length; i++) u[i] = a.charCodeAt(i); return u; }

  // ---------------------------------------------------------------- the meshopt engine
  let enginePromise = null;
  /** → { encoder, decoder } (both awaited ready). opts.base: folder URL of the two files (browser) — default: next to this script. */
  function loadEngine(opts) {
    if (enginePromise && !(opts && opts.fresh)) return enginePromise;
    const p = (async () => {
      let encUrl, decUrl;
      if (IS_NODE) { const path = require("path"), url = require("url"), dir = path.join(__dirname, "vendor", "meshopt"); encUrl = url.pathToFileURL(path.join(dir, "meshopt_encoder.js")).href; decUrl = url.pathToFileURL(path.join(dir, "meshopt_decoder.js")).href; }
      else { const base = (opts && opts.base) || (SCRIPT_URL ? new URL("vendor/meshopt/", SCRIPT_URL).href : "/app/vendor/meshopt/"); encUrl = base + "meshopt_encoder.js"; decUrl = base + "meshopt_decoder.js"; }
      const [E, D] = await Promise.all([import(encUrl), import(decUrl)]);
      const encoder = E.MeshoptEncoder, decoder = D.MeshoptDecoder;
      if (!encoder || !decoder) throw new Error("The compression engine files did not load.");
      await Promise.all([encoder.ready, decoder.ready]);
      if (!encoder.supported || !decoder.supported) throw new Error("This browser cannot run WebAssembly, which the compression engine needs.");
      return { encoder, decoder };
    })();
    enginePromise = p; p.catch(() => { if (enginePromise === p) enginePromise = null; });
    return p;
  }

  // ---------------------------------------------------------------- GLB container
  const pad4 = (n) => (n + 3) & ~3;
  function packGlb(json, bin) {
    const js = new TextEncoder().encode(JSON.stringify(json)), jl = pad4(js.length), bl = pad4(bin.length), total = 12 + 8 + jl + 8 + bl, out = new Uint8Array(total), dv = new DataView(out.buffer);
    dv.setUint32(0, 0x46546c67, true); dv.setUint32(4, 2, true); dv.setUint32(8, total, true); dv.setUint32(12, jl, true); dv.setUint32(16, 0x4e4f534a, true); out.set(js, 20); for (let i = js.length; i < jl; i++) out[20 + i] = 32;
    const o = 20 + jl; dv.setUint32(o, bl, true); dv.setUint32(o + 4, 0x004e4942, true); out.set(bin, o + 8); return out;
  }
  /** Read a GLB: → { json, bin (Uint8Array view) }. Throws in plain words when it is not a valid GLB. */
  function parseGlb(u8) {
    if (!u8 || u8.length < 28) throw new Error("not a GLB file (too short)"); const dv = new DataView(u8.buffer, u8.byteOffset, u8.byteLength);
    if (dv.getUint32(0, true) !== 0x46546c67) throw new Error("not a GLB file (wrong header)"); if (dv.getUint32(4, true) !== 2) throw new Error("not glTF version 2"); if (dv.getUint32(8, true) !== u8.length) throw new Error("the GLB length field does not match the file");
    const jl = dv.getUint32(12, true); if (dv.getUint32(16, true) !== 0x4e4f534a) throw new Error("the GLB has no JSON chunk first"); if (20 + jl + 8 > u8.length) throw new Error("the GLB JSON chunk is cut off");
    const json = JSON.parse(new TextDecoder().decode(u8.subarray(20, 20 + jl))), o = 20 + jl, bl = dv.getUint32(o, true); if (dv.getUint32(o + 4, true) !== 0x004e4942) throw new Error("the GLB has no binary chunk after the JSON"); if (o + 8 + bl > u8.length) throw new Error("the GLB binary chunk is cut off");
    return { json, bin: u8.subarray(o + 8, o + 8 + bl) };
  }

  // ---------------------------------------------------------------- shared small pieces
  /** Smooth vertex normals the way the studio's export does (area-weighted sum of the triangle normals), in 64-bit numbers. */
  function vertexNormals(p, ix) {
    const nv = p.pos.length / 3, nrm = new Float64Array(nv * 3), P = p.pos;
    for (let t = 0; t < ix.length; t += 3) {
      const a = ix[t] * 3, b = ix[t + 1] * 3, c = ix[t + 2] * 3, ex = P[b] - P[a], ey = P[b + 1] - P[a + 1], ez = P[b + 2] - P[a + 2], fx = P[c] - P[a], fy = P[c + 1] - P[a + 1], fz = P[c + 2] - P[a + 2];
      const x = ey * fz - ez * fy, y = ez * fx - ex * fz, z = ex * fy - ey * fx;
      for (const v of [a, b, c]) { nrm[v] += x; nrm[v + 1] += y; nrm[v + 2] += z; }
    }
    for (let i = 0; i < nv; i++) { const l = Math.hypot(nrm[i * 3], nrm[i * 3 + 1], nrm[i * 3 + 2]); if (l > 0) { nrm[i * 3] /= l; nrm[i * 3 + 1] /= l; nrm[i * 3 + 2] /= l; } }
    return nrm;
  }
  const colorOf = (p) => { const c = p.color || [0.75, 0.75, 0.78]; return [c[0], c[1], c[2]]; };
  const opacityOf = (p) => (p.opacity === undefined ? 1 : p.opacity);

  /** The plain GLB the studio's normal download makes (float32 points and normals, 32-bit triangle numbers). Parts must have passed refusal(). */
  function baselineGlb(parts) {
    const chunks = [], views = [], accs = [], meshes = [], nodes = [], mats = []; let off = 0;
    const addView = (u8, target) => { const start = off; chunks.push(u8); off += u8.length; const pn = pad4(off) - off; if (pn) { chunks.push(new Uint8Array(pn)); off += pn; } views.push({ buffer: 0, byteOffset: start, byteLength: u8.length, target }); return views.length - 1; };
    for (const p of parts) {
      const idx = triIdx(p); if (!idx.length) continue; const nv = p.pos.length / 3, pos = new Float32Array(p.pos.length), mn = [Infinity, Infinity, Infinity], mx = [-Infinity, -Infinity, -Infinity];
      for (let i = 0; i < pos.length; i++) { const v = Math.fround(p.pos[i] / 1000); pos[i] = v; const k = i % 3; if (v < mn[k]) mn[k] = v; if (v > mx[k]) mx[k] = v; }
      const nr = vertexNormals(p, idx), nrm = Float32Array.from(nr);
      const vp = addView(new Uint8Array(pos.buffer), 34962), vn = addView(new Uint8Array(nrm.buffer), 34962), vi = addView(new Uint8Array(Uint32Array.from(idx).buffer), 34963);
      accs.push({ bufferView: vp, componentType: 5126, count: nv, type: "VEC3", min: mn, max: mx }, { bufferView: vn, componentType: 5126, count: nv, type: "VEC3" }, { bufferView: vi, componentType: 5125, count: idx.length, type: "SCALAR" });
      const col = colorOf(p), op = opacityOf(p);
      mats.push({ name: p.name, pbrMetallicRoughness: { baseColorFactor: [col[0], col[1], col[2], op], metallicFactor: p.metal === undefined ? 0.1 : p.metal, roughnessFactor: p.rough === undefined ? 0.6 : p.rough }, alphaMode: op < 1 ? "BLEND" : "OPAQUE" });
      const a0 = accs.length - 3; meshes.push({ name: p.name, primitives: [{ attributes: { POSITION: a0, NORMAL: a0 + 1 }, indices: a0 + 2, material: mats.length - 1 }] }); nodes.push({ mesh: meshes.length - 1, name: p.name, extras: { syokName: p.name } });
    }
    const bin = new Uint8Array(off); let o = 0; for (const c of chunks) { bin.set(c, o); o += c.length; }
    return packGlb({ asset: { version: "2.0", generator: "Syok AI 3D Studio" }, scene: 0, scenes: [{ nodes: nodes.map((_, i) => i) }], nodes, meshes, materials: mats, accessors: accs, bufferViews: views, buffers: [{ byteLength: off }] }, bin);
  }

  // ---------------------------------------------------------------- the compressed GLB
  /**
   * parts: studio parts (mm). opts: { preset: "safe"|"smaller"|"smallest", onProgress(text, 0..1), shouldCancel() }. eng: { encoder }.
   * → { glb (Uint8Array), preset, bits, normalBits, parts: [{ name, source (index in `parts`), vertices, triangles, stepMm }], triangles, vertices, verticesBefore, modelExtMm, minStepMm, maxStepMm, warnings }
   * Throws an Error in plain words when the model cannot be used.
   */
  async function compress(parts, opts, eng) {
    opts = opts || {}; const preset = PRESETS[opts.preset || "safe"]; if (!preset) throw new Error("Unknown quality choice.");
    const why = refusal(parts); if (why) throw new Error(why);
    const E = eng && eng.encoder; if (!E) throw new Error("The compression engine is not loaded.");
    const model = boundsOf(parts), maxQ = Math.pow(2, preset.bits) - 1, warnings = warningsFor(parts);
    const bin = [], fbSize = { n: 0 }, picByUrl = new Map(); let binOff = 0;
    const json = { asset: { version: "2.0", generator: "Syok AI 3D Studio (meshopt)" }, extensionsUsed: [EXT_QUANT, EXT_MESHOPT], extensionsRequired: [EXT_QUANT, EXT_MESHOPT], scene: 0, scenes: [{ nodes: [] }], nodes: [], meshes: [], materials: [], accessors: [], bufferViews: [], buffers: [], samplers: undefined, textures: undefined, images: undefined };
    const put = (u8) => { const start = binOff; bin.push(u8); binOff += u8.length; const pn = pad4(binOff) - binOff; if (pn) { bin.push(new Uint8Array(pn)); binOff += pn; } return start; };
    // a compressed view: the bytes live in buffer 0; the "fallback" view (buffer 1, no data) tells a reader what the bytes decode to
    const addCompressed = (raw, count, stride, mode, filter, target, encSource) => {
      const comp = E.encodeGltfBuffer(encSource || raw, count, stride, mode).slice(), start = put(comp), fbOff = pad4(fbSize.n); fbSize.n = fbOff + count * stride;
      const ext = { buffer: 0, byteOffset: start, byteLength: comp.length, byteStride: stride, mode, count }; if (filter && filter !== "NONE") ext.filter = filter;
      const v = { buffer: 1, byteOffset: fbOff, byteLength: count * stride, byteStride: stride, extensions: { [EXT_MESHOPT]: ext } }; if (target) v.target = target;
      json.bufferViews.push(v); return json.bufferViews.length - 1;
    };
    const progress = opts.onProgress || (() => {}), used = []; let tris = 0, vertsBefore = 0, vertsAfter = 0, texCount = 0, minStep = Infinity, maxStep = 0, partNo = 0;
    const active = parts.map((p, i) => [p, i]).filter(([p]) => triIdx(p).length > 0);
    for (const [p, srcIdx] of active) {
      if (opts.shouldCancel && opts.shouldCancel()) throw new Error("Cancelled");
      progress("Compressing “" + p.name + "”…", partNo / active.length); await new Promise((r) => setTimeout(r, 0)); partNo++;
      const ix = triIdx(p), nv0 = p.pos.length / 3, remap = new Int32Array(nv0).fill(-1), order = []; const tri32 = new Uint32Array(ix.length);
      for (let k = 0; k < ix.length; k++) { const v = ix[k]; let r = remap[v]; if (r < 0) { r = order.length; remap[v] = r; order.push(v); } tri32[k] = r; } // points in first-use order; unused points dropped; triangle and corner order untouched
      const nu = order.length, nrmAll = vertexNormals(p, ix);
      // positions: a uniform 2^bits grid over this part's own box, node carries translation + scale
      const mn = [Infinity, Infinity, Infinity], mx = [-Infinity, -Infinity, -Infinity];
      for (const v of order) for (let k = 0; k < 3; k++) { const x = p.pos[v * 3 + k]; if (x < mn[k]) mn[k] = x; if (x > mx[k]) mx[k] = x; }
      const pExt = Math.max(mx[0] - mn[0], mx[1] - mn[1], mx[2] - mn[2]), stepMm = pExt > 0 ? pExt / maxQ : 1e-3, tr = mn.map((v) => Math.fround(v / 1000)), sc = Math.fround(stepMm / 1000);
      const q = new Uint16Array(nu * 4), qmin = [65535, 65535, 65535], qmax = [0, 0, 0];
      for (let i = 0; i < nu; i++) for (let k = 0; k < 3; k++) { let g = Math.round((p.pos[order[i] * 3 + k] / 1000 - tr[k]) / sc); g = g < 0 ? 0 : g > maxQ ? maxQ : g; q[i * 4 + k] = g; if (g < qmin[k]) qmin[k] = g; if (g > qmax[k]) qmax[k] = g; }
      minStep = Math.min(minStep, stepMm); maxStep = Math.max(maxStep, stepMm);
      const vPos = addCompressed(new Uint8Array(q.buffer), nu, 8, "ATTRIBUTES", null, 34962);
      // normals: octahedral, 8 bits in 4 bytes (or 12 bits in 8 bytes for Safe)
      const nsrc = new Float32Array(nu * 4); for (let i = 0; i < nu; i++) { const v = order[i]; let x = nrmAll[v * 3], y = nrmAll[v * 3 + 1], z = nrmAll[v * 3 + 2]; if (!(Math.hypot(x, y, z) > 0.5)) { x = 0; y = 1; z = 0; } nsrc[i * 4] = x; nsrc[i * 4 + 1] = y; nsrc[i * 4 + 2] = z; }
      const nstride = preset.normalStride, nfil = E.encodeFilterOct(nsrc, nu, nstride, preset.normalBits), vNrm = addCompressed(nfil, nu, nstride, "ATTRIBUTES", "OCTAHEDRAL", 34962);
      // uv: 16-bit normalised when every value is in 0..1, else plain floats
      let vUv = -1, uvQuant = false; const tex = textureOf(p), useTex = !!(tex && !tex.why), layers = layersOf(p);
      if (useTex || Object.keys(layers).length) {
        let inside = true; for (let i = 0; i < nu && inside; i++) for (let k = 0; k < 2; k++) { const u = p.uv[order[i] * 2 + k]; if (!(u >= 0 && u <= 1)) { inside = false; break; } }
        if (inside) { uvQuant = true; const u16 = new Uint16Array(nu * 2); for (let i = 0; i < nu; i++) for (let k = 0; k < 2; k++) u16[i * 2 + k] = Math.round(p.uv[order[i] * 2 + k] * 65535); vUv = addCompressed(new Uint8Array(u16.buffer), nu, 4, "ATTRIBUTES", null, 34962); }
        else { const f = new Float32Array(nu * 2); for (let i = 0; i < nu; i++) for (let k = 0; k < 2; k++) f[i * 2 + k] = p.uv[order[i] * 2 + k]; vUv = addCompressed(new Uint8Array(f.buffer), nu, 8, "ATTRIBUTES", null, 34962); }
      }
      // triangles
      const wide = nu > 65535, iarr = wide ? tri32 : Uint16Array.from(tri32), vIdx = addCompressed(new Uint8Array(iarr.buffer, iarr.byteOffset, iarr.byteLength), ix.length, wide ? 4 : 2, "TRIANGLES", null, 34963);
      const A = json.accessors, a0 = A.length;
      A.push({ bufferView: vPos, componentType: 5123, count: nu, type: "VEC3", min: qmin, max: qmax });
      A.push({ bufferView: vNrm, componentType: nstride === 8 ? 5122 : 5120, normalized: true, count: nu, type: "VEC3" });
      let aUv = -1; if (vUv >= 0) { aUv = A.length; A.push({ bufferView: vUv, componentType: uvQuant ? 5123 : 5126, normalized: uvQuant ? true : undefined, count: nu, type: "VEC2" }); }
      const aIdx = A.length; A.push({ bufferView: vIdx, componentType: wide ? 5125 : 5123, count: ix.length, type: "SCALAR" });
      // material
      const col = colorOf(p), op = opacityOf(p), mat = { name: p.name, pbrMetallicRoughness: { baseColorFactor: [Math.fround(useTex ? 1 : col[0]), Math.fround(useTex ? 1 : col[1]), Math.fround(useTex ? 1 : col[2]), Math.fround(op)], metallicFactor: Math.fround(p.metal === undefined ? 0.1 : p.metal), roughnessFactor: Math.fround(p.rough === undefined ? 0.6 : p.rough) }, alphaMode: op < 1 ? "BLEND" : "OPAQUE" };
      const addPicture = (pic) => {
        if (picByUrl.has(pic.url)) return picByUrl.get(pic.url); // the same picture is stored once
        const start = put(pic.bytes); json.bufferViews.push({ buffer: 0, byteOffset: start, byteLength: pic.bytes.length }); json.images = json.images || []; json.textures = json.textures || []; json.samplers = json.samplers || [{ magFilter: 9729, minFilter: 9987, wrapS: 10497, wrapT: 10497 }];
        json.images.push({ bufferView: json.bufferViews.length - 1, mimeType: pic.mime }); json.textures.push({ sampler: 0, source: json.images.length - 1 }); picByUrl.set(pic.url, json.textures.length - 1); return json.textures.length - 1;
      };
      if (useTex) mat.pbrMetallicRoughness.baseColorTexture = { index: addPicture({ url: p.map, mime: tex.mime, bytes: tex.bytes }) };
      if (Maps) for (const e of Maps.writeMaterial(mat, p, layers, addPicture)) if (!json.extensionsUsed.includes(e)) json.extensionsUsed.push(e);
      json.materials.push(mat); if (useTex || Object.keys(layers).length) texCount++;
      const attrs = { POSITION: a0, NORMAL: a0 + 1 }; if (aUv >= 0) attrs.TEXCOORD_0 = aUv;
      json.meshes.push({ name: p.name, primitives: [{ attributes: attrs, indices: aIdx, material: json.materials.length - 1 }] });
      json.nodes.push({ name: p.name, mesh: json.meshes.length - 1, translation: tr, scale: [sc, sc, sc], extras: { syokName: p.name } }); json.scenes[0].nodes.push(json.nodes.length - 1);
      used.push({ name: p.name, source: srcIdx, vertices: nu, triangles: ix.length / 3, stepMm }); tris += ix.length / 3; vertsBefore += nv0; vertsAfter += nu;
    }
    for (const k of ["samplers", "textures", "images"]) if (json[k] === undefined) delete json[k];
    for (const a of json.accessors) if (a.normalized === undefined) delete a.normalized;
    const binAll = new Uint8Array(binOff); { let o = 0; for (const c of bin) { binAll.set(c, o); o += c.length; } }
    json.buffers = [{ byteLength: binOff }, { byteLength: pad4(fbSize.n), extensions: { [EXT_MESHOPT]: { fallback: true } } }];
    progress("Packing…", 1);
    return { glb: packGlb(json, binAll), preset: preset.id, bits: preset.bits, normalBits: preset.normalBits, parts: used, triangles: tris, vertices: vertsAfter, verticesBefore: vertsBefore, textures: texCount, modelExtMm: model.ext, minStepMm: minStep, maxStepMm: maxStep, warnings };
  }

  // ---------------------------------------------------------------- the verify step (always run; decodes with the DECODER, which is separate from the encoder)
  const COMP = { 5120: [Int8Array, 127, 1], 5121: [Uint8Array, 255, 1], 5122: [Int16Array, 32767, 2], 5123: [Uint16Array, 65535, 2], 5125: [Uint32Array, 0, 4], 5126: [Float32Array, 0, 4] };
  const NCOMP = { SCALAR: 1, VEC2: 2, VEC3: 3, VEC4: 4 };
  /** Read the numbers of one accessor as 64-bit floats (normalised ones scaled to −1..1 / 0..1), flat. Works from the decoded buffer views. */
  function readAccessor(json, viewBytes, ai) {
    const a = json.accessors[ai], c = COMP[a.componentType]; if (!c || !NCOMP[a.type]) throw new Error("accessor " + ai + " has a type this checker does not know");
    const v = json.bufferViews[a.bufferView], bytes = viewBytes(a.bufferView), n = NCOMP[a.type], stride = v.byteStride || c[2] * n, base = a.byteOffset || 0, out = new Float64Array(a.count * n);
    const dv = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
    for (let i = 0; i < a.count; i++) for (let k = 0; k < n; k++) {
      const o = base + i * stride + k * c[2]; if (o + c[2] > bytes.length) throw new Error("accessor " + ai + " reads past its buffer view");
      let x; switch (a.componentType) { case 5120: x = dv.getInt8(o); break; case 5121: x = dv.getUint8(o); break; case 5122: x = dv.getInt16(o, true); break; case 5123: x = dv.getUint16(o, true); break; case 5125: x = dv.getUint32(o, true); break; default: x = dv.getFloat32(o, true); }
      if (a.normalized && c[1]) x = Math.max(x / c[1], -1); out[i * n + k] = x;
    }
    return out;
  }
  /**
   * Decode `glb` and compare it with `parts` (the parts compress() was given, same order, empty ones are skipped like compress does).
   * o: { preset, decoder }. → { ok, problems[], maxDeviationMm, maxDeviationPct, limitPct, limitMm, trianglesBefore, trianglesAfter, trianglesMatch, pointsJoinedSame,
   *   maxNormalDeg, normalLimitDeg, maxUvError, colorsOk, modelExtMm, partsChecked }
   */
  function verify(glb, parts, o) {
    const preset = PRESETS[o.preset || "safe"], D = o.decoder, problems = [], r = { ok: false, problems, limitPct: preset.limitPct, normalLimitDeg: preset.normalLimitDeg, maxDeviationMm: null, maxDeviationPct: null, trianglesBefore: 0, trianglesAfter: 0, trianglesMatch: false, pointsJoinedSame: false, maxNormalDeg: null, maxUvError: 0, colorsOk: false, partsChecked: 0 };
    try {
      const { json, bin } = parseGlb(glb); const used = json.extensionsUsed || [];
      if (!used.includes(EXT_MESHOPT) || !used.includes(EXT_QUANT)) problems.push("The file does not declare both " + EXT_MESHOPT + " and " + EXT_QUANT + ".");
      const active = parts.filter((p) => triIdx(p).length > 0), bb = boundsOf(active); r.modelExtMm = bb.ext; r.limitMm = bb.ext * preset.limitPct / 100;
      const cache = new Map(), viewBytes = (vi) => {
        if (cache.has(vi)) return cache.get(vi); const v = json.bufferViews[vi]; if (!v) throw new Error("buffer view " + vi + " is missing"); const e = v.extensions && v.extensions[EXT_MESHOPT]; let out;
        if (e) { if (e.buffer !== 0) throw new Error("compressed data is not in the binary chunk"); const src = bin.subarray(e.byteOffset, e.byteOffset + e.byteLength); if (src.length !== e.byteLength) throw new Error("a compressed block is cut off"); out = new Uint8Array(e.count * e.byteStride); D.decodeGltfBuffer(out, e.count, e.byteStride, src, e.mode, e.filter || "NONE"); }
        else { if (v.buffer !== 0) throw new Error("a plain view points at a missing buffer"); out = bin.subarray(v.byteOffset || 0, (v.byteOffset || 0) + v.byteLength); }
        cache.set(vi, out); return out;
      };
      if (json.nodes.length !== active.length) problems.push("The file holds " + json.nodes.length + " parts but the model has " + active.length + ".");
      let maxDev = 0, maxNormal = 0, trisBefore = 0, trisAfter = 0, colorsOk = true, joinedOk = true, uvMax = 0;
      for (let pi = 0; pi < Math.min(active.length, json.nodes.length); pi++) {
        const p = active[pi], node = json.nodes[pi], mesh = json.meshes[node.mesh], prim = mesh && mesh.primitives && mesh.primitives[0]; if (!prim || mesh.primitives.length !== 1) { problems.push("Part “" + p.name + "” has no single mesh in the file."); continue; }
        const ix = triIdx(p), tr = node.translation || [0, 0, 0], sc = node.scale || [1, 1, 1];
        const dpos = readAccessor(json, viewBytes, prim.attributes.POSITION), didx = readAccessor(json, viewBytes, prim.indices), dnrm = prim.attributes.NORMAL !== undefined ? readAccessor(json, viewBytes, prim.attributes.NORMAL) : null;
        if (!dnrm || dnrm.length !== dpos.length) problems.push("The surface directions (normals) of “" + p.name + "” are missing from the file.");
        const nvd = dpos.length / 3; trisBefore += ix.length / 3; trisAfter += didx.length / 3;
        if (didx.length !== ix.length) { problems.push("Part “" + p.name + "” has " + didx.length / 3 + " triangles in the file but " + ix.length / 3 + " in the model."); continue; }
        const onx = vertexNormals(p, ix), seen = new Map(), back = new Map(), doneN = new Uint8Array(nvd), doneP = new Uint8Array(nvd), Dm = new Float64Array(nvd * 3);
        for (let i = 0; i < nvd; i++) for (let k = 0; k < 3; k++) Dm[i * 3 + k] = (dpos[i * 3 + k] * sc[k] + tr[k]) * 1000; // millimetres again
        let bad = false;
        for (let t = 0; t < ix.length && !bad; t += 3) {
          for (let k = 0; k < 3; k++) if (!(didx[t + k] >= 0 && didx[t + k] < nvd)) { problems.push("Part “" + p.name + "” has a triangle pointing outside its points."); joinedOk = false; bad = true; break; }
          if (bad) break;
          // the meshopt triangle codec may turn a triangle's three corners round (a b c → b c a) but never flips it: pick the turn that fits the original best
          let bestR = 0, bestC = Infinity;
          for (let rr = 0; rr < 3; rr++) { let c = 0; for (let k = 0; k < 3; k++) { const ov = ix[t + k] * 3, dv2 = didx[t + (k + rr) % 3] * 3; c = Math.max(c, Math.hypot(Dm[dv2] - p.pos[ov], Dm[dv2 + 1] - p.pos[ov + 1], Dm[dv2 + 2] - p.pos[ov + 2])); } if (c < bestC) { bestC = c; bestR = rr; } }
          for (let k = 0; k < 3; k++) {
            const ov = ix[t + k], dvx = didx[t + (k + bestR) % 3];
            const s = seen.get(ov); if (s === undefined) seen.set(ov, dvx); else if (s !== dvx) joinedOk = false; const b = back.get(dvx); if (b === undefined) back.set(dvx, ov); else if (b !== ov) joinedOk = false;
            if (doneP[dvx]) continue; doneP[dvx] = 1;
            const dd = Math.hypot(Dm[dvx * 3] - p.pos[ov * 3], Dm[dvx * 3 + 1] - p.pos[ov * 3 + 1], Dm[dvx * 3 + 2] - p.pos[ov * 3 + 2]); if (!(dd <= maxDev)) maxDev = Number.isNaN(dd) ? Infinity : dd;
            if (dnrm && !doneN[dvx]) { doneN[dvx] = 1; const nx = onx[ov * 3], ny = onx[ov * 3 + 1], nz = onx[ov * 3 + 2], l1 = Math.hypot(nx, ny, nz), ex = dnrm[dvx * 3], ey = dnrm[dvx * 3 + 1], ez = dnrm[dvx * 3 + 2], l2 = Math.hypot(ex, ey, ez); if (l1 > 0.5) { const c = l2 > 0 ? (nx * ex + ny * ey + nz * ez) / (l1 * l2) : -1; maxNormal = Math.max(maxNormal, Math.acos(Math.max(-1, Math.min(1, c))) * 180 / Math.PI); } }
          }
        }
        if (seen.size !== back.size) joinedOk = false;
        if (prim.attributes.TEXCOORD_0 !== undefined && p.uv) { const duv = readAccessor(json, viewBytes, prim.attributes.TEXCOORD_0); for (const [ov, dvx] of seen) for (let k = 0; k < 2; k++) uvMax = Math.max(uvMax, Math.abs(duv[dvx * 2 + k] - p.uv[ov * 2 + k])); }
        else if (p.map && p.uv && textureOf(p) && !textureOf(p).why) problems.push("The texture of “" + p.name + "” is missing from the file.");
        const m = json.materials[prim.material], pbr = m && m.pbrMetallicRoughness, col = colorOf(p), op = opacityOf(p), tex = p.map ? textureOf(p) : null, hasTex = !!(tex && !tex.why);
        const layers = layersOf(p), bytesAt = (i) => { const tx = (json.textures || [])[i], im = tx && (json.images || [])[tx.source]; return im && im.bufferView !== undefined ? { mime: im.mimeType, bytes: viewBytes(im.bufferView) } : null; };
        for (const k of Object.keys(layers)) { // every layer: the picture byte for byte, and how strongly it is used
          const ref = !m ? null : k === "mr" ? pbr && pbr.metallicRoughnessTexture : k === "normal" ? m.normalTexture : k === "ao" ? m.occlusionTexture : m.emissiveTexture, got = ref && bytesAt(ref.index), want = layers[k];
          let same = !!got && got.mime === want.mime && got.bytes.length === want.bytes.length; for (let i = 0; same && i < got.bytes.length; i++) if (got.bytes[i] !== want.bytes[i]) same = false;
          if (same && k === "normal" && Math.abs((ref.scale === undefined ? 1 : ref.scale) - (p.normalScale === undefined ? 1 : p.normalScale)) > 1e-6) same = false;
          if (!same) problems.push("The " + Maps.LABEL[k].toLowerCase() + " layer of “" + p.name + "” in the file is not the same as in the model.");
        }
        if (Object.keys(layers).length && prim.attributes.TEXCOORD_0 === undefined) problems.push("The texture coordinates of “" + p.name + "” are missing from the file.");
        if (!pbr) { colorsOk = false; } else {
          const f = pbr.baseColorFactor || [1, 1, 1, 1], want = hasTex ? [1, 1, 1, op] : [col[0], col[1], col[2], op], tol = LIMITS.COLOR_LIMIT + 1e-7;
          for (let k = 0; k < 4; k++) if (!(Math.abs(f[k] - want[k]) <= tol)) colorsOk = false;
          const me = p.metal === undefined ? 0.1 : p.metal, ro = p.rough === undefined ? 0.6 : p.rough; if (!(Math.abs((pbr.metallicFactor === undefined ? 1 : pbr.metallicFactor) - me) <= tol) || !(Math.abs((pbr.roughnessFactor === undefined ? 1 : pbr.roughnessFactor) - ro) <= tol)) colorsOk = false;
          if (hasTex && pbr.baseColorTexture) { // the picture itself, byte for byte
            const tx = (json.textures || [])[pbr.baseColorTexture.index], im = tx && (json.images || [])[tx.source], got = im && im.bufferView !== undefined ? viewBytes(im.bufferView) : null;
            let same = !!got && im.mimeType === tex.mime && got.length === tex.bytes.length; for (let i = 0; same && i < got.length; i++) if (got[i] !== tex.bytes[i]) same = false;
            if (!same) problems.push("The texture picture of “" + p.name + "” in the file is not the same as in the model.");
          }
          if ((m.alphaMode || "OPAQUE") !== (op < 1 ? "BLEND" : "OPAQUE")) colorsOk = false; if (hasTex && !pbr.baseColorTexture) colorsOk = false;
        }
        if ((node.extras && node.extras.syokName) !== p.name) problems.push("The name of “" + p.name + "” was not kept.");
        r.partsChecked++;
      }
      r.maxDeviationMm = maxDev; r.maxDeviationPct = bb.ext > 0 ? (maxDev / bb.ext) * 100 : 0; r.trianglesBefore = trisBefore; r.trianglesAfter = trisAfter; r.trianglesMatch = trisBefore === trisAfter && trisBefore > 0; r.pointsJoinedSame = joinedOk; r.maxNormalDeg = maxNormal; r.maxUvError = uvMax; r.colorsOk = colorsOk;
      if (!r.trianglesMatch) problems.push("The triangle count changed (" + fmt(trisBefore) + " before, " + fmt(trisAfter) + " after).");
      if (!joinedOk) problems.push("The way points are shared between triangles changed.");
      if (!(maxDev <= r.limitMm)) problems.push("The biggest move of a point is " + (maxDev * 1).toPrecision(3) + " mm (" + r.maxDeviationPct.toPrecision(3) + " % of the model), above the " + preset.limitPct + " % limit (" + r.limitMm.toPrecision(3) + " mm) for “" + preset.label + "”.");
      if (!(maxNormal <= preset.normalLimitDeg)) problems.push("Surface directions (normals) are off by up to " + maxNormal.toFixed(2) + "°, above the " + preset.normalLimitDeg + "° limit for “" + preset.label + "”.");
      if (!(uvMax <= LIMITS.UV_LIMIT)) problems.push("Texture coordinates moved by " + uvMax.toExponential(2) + ", above the " + LIMITS.UV_LIMIT + " limit.");
      if (!colorsOk) problems.push("A colour, metal, roughness or transparency value did not survive.");
    } catch (e) { problems.push("The compressed file could not be read back: " + (e && e.message ? e.message : e)); }
    r.ok = problems.length === 0; return r;
  }

  /** The whole job the dialog and the tests use: refuse → compress → verify. → { ok, build, check, problems } (build/check are null when refused). */
  async function run(parts, opts, eng) {
    const why = refusal(parts); if (why) return { ok: false, build: null, check: null, problems: [why] };
    const build = await compress(parts, opts, eng), check = verify(build.glb, parts, { preset: build.preset, decoder: eng.decoder });
    return { ok: check.ok, build, check, problems: check.problems };
  }

  // ---------------------------------------------------------------- the dialog (browser only)
  if (typeof window !== "undefined" && window.SyokMesh3DExt) {
    const css = "font:13px/1.45 system-ui,sans-serif;color:#E5E1F5;";
    const el = (tag, style, text) => { const e = document.createElement(tag); if (style) e.style.cssText = style; if (text !== undefined) e.textContent = text; return e; };
    const FIELD = "width:100%;box-sizing:border-box;background:#14101F;color:#E5E1F5;border:1px solid #3a3358;border-radius:6px;padding:3px 6px;font:inherit;";
    const btn = (label, primary) => { const b = el("button", "padding:4px 12px;border-radius:7px;border:1px solid #3a3358;font:inherit;cursor:pointer;color:#fff;" + (primary ? "background:linear-gradient(135deg,#7C3AED,#6366F1);border-color:transparent;" : "background:#14101F;"), label); b.type = "button"; return b; };
    const PRESET_TEXT = { safe: "Safe — positions on a 14-bit grid. The shape looks identical; best for most uses.", smaller: "Smaller — 12-bit grid. A little smaller; edges can be a touch softer on very big models.", smallest: "Smallest — 10-bit grid. Smallest file; fine for previews and far-away objects." };
    async function originalGlb(a, model) {
      const Pro = window.SyokMesh3DPro;
      try { if (Pro && typeof Pro.glb === "function") return { bytes: new Uint8Array(await Pro.glb(a, model)), source: "the file Download GLB makes" }; if (typeof a.toGlb === "function") return { bytes: new Uint8Array(await a.toGlb(model)), source: "the file Download GLB makes" }; } catch (e) { /* fall through to the plain writer */ }
      return { bytes: baselineGlb(model.parts), source: "a plain uncompressed GLB written here (the studio's own exporter was not available)" };
    }
    function openDialog(api, ctx) {
      const a = ctx.needModel(); if (!a) return; if (document.getElementById("m3gcDlg")) return;
      const model = () => a.S.hist.model, pickedName = a.S.selected || null; let result = null, busy = false, cancel = false, closed = false, stamp = 0;
      const back = el("div", "position:fixed;inset:0;z-index:10000;background:rgba(7,5,14,.72);display:flex;align-items:center;justify-content:center;"); back.id = "m3gcDlg";
      const box = el("div", css + "background:#07050E;border:1px solid #2b2446;border-radius:12px;padding:14px 16px;width:min(580px,96vw);max-height:92vh;overflow:auto;box-shadow:0 12px 40px rgba(0,0,0,.6);"); box.setAttribute("role", "dialog"); box.setAttribute("aria-label", "Compress GLB");
      box.appendChild(el("div", "font-size:15px;font-weight:600;margin-bottom:3px;", "📦 Compress GLB (smaller file)"));
      box.appendChild(el("div", "color:#a79fc7;margin-bottom:8px;", "Makes a much smaller .glb for the web, AR and games. It runs on this computer; nothing is uploaded and your model is not changed. Every result is read back and checked before you can download it."));
      const grid = el("div", "display:grid;grid-template-columns:1fr 1fr;gap:6px 12px;"); box.appendChild(grid);
      const mk = (id, label, hint, opts) => { const w = el("div", ""), l = el("label", "display:block;font-weight:600;", label); l.htmlFor = id; w.appendChild(l); const s = el("select", FIELD); s.id = id; for (const [v, t] of opts) { const o = el("option", "", t); o.value = v; s.appendChild(o); } w.appendChild(s); const h = el("div", "color:#a79fc7;font-size:12px;", hint); w.appendChild(h); grid.appendChild(w); return { s, h }; };
      const scopeOpts = [["all", "All parts"]]; if (pickedName) scopeOpts.unshift(["sel", "Selected part: " + pickedName]);
      const scope = mk("m3gcScope", "What to compress", "The whole model, or just the part that was selected when you opened this window.", scopeOpts);
      const preset = mk("m3gcPreset", "Quality", PRESET_TEXT.safe, [["safe", "Safe (14-bit)"], ["smaller", "Smaller (12-bit)"], ["smallest", "Smallest (10-bit)"]]);
      const warnBox = el("div", "margin:8px 0 2px;"); warnBox.id = "m3gcWarn"; box.appendChild(warnBox);
      const limitLine = el("div", "color:#c9c2e3;margin:4px 0;"); limitLine.id = "m3gcLimit"; box.appendChild(limitLine);
      const note = el("div", "color:#fcd34d;margin:6px 0;", "Needed to open the file: a viewer with a meshopt decoder — three.js (GLTFLoader with MeshoptDecoder), Babylon.js and Google model-viewer have one. Older viewers and some tools will not open it, so keep your normal GLB as well."); box.appendChild(note);
      const bar = el("div", "height:6px;background:#14101F;border-radius:3px;overflow:hidden;margin:6px 0;display:none;"), fill = el("div", "height:100%;width:0;background:linear-gradient(90deg,#7C3AED,#6366F1);"); bar.appendChild(fill); box.appendChild(bar);
      const msg = el("div", "margin:6px 0;"); msg.id = "m3gcMsg"; msg.setAttribute("aria-live", "polite"); box.appendChild(msg);
      const out = el("div", "margin:6px 0;padding:8px 10px;border:1px solid #2b2446;border-radius:8px;background:#0E0A1C;display:none;"); out.id = "m3gcOut"; box.appendChild(out);
      const btns = el("div", "display:flex;gap:8px;justify-content:flex-end;margin-top:8px;flex-wrap:wrap;"), build = btn("Compress and check", true), dl = btn("Download GLB", true), close = btn("Close"); build.id = "m3gcBuild"; dl.id = "m3gcDownload"; dl.style.display = "none"; btns.append(build, dl, close); box.appendChild(btns);
      back.appendChild(box); document.body.appendChild(back);
      const partsNow = () => { const m = model(); if (scope.s.value === "sel") { const p = m.parts.filter((q) => q.name === pickedName); return p; } return m.parts; };
      const clear = () => { stamp++; result = null; dl.style.display = "none"; out.style.display = "none"; out.textContent = ""; };
      const refreshTop = () => {
        const ps = partsNow(), why = refusal(ps); preset.h.textContent = PRESET_TEXT[preset.s.value]; const P = PRESETS[preset.s.value]; warnBox.textContent = "";
        limitLine.textContent = "Limit for “" + P.label + "”: no point may move more than " + P.limitPct + " % of the model's biggest side" + (why ? "." : " (" + (boundsOf(ps).ext * P.limitPct / 100).toPrecision(2) + " mm for this model) and normals stay within " + P.normalLimitDeg + "°. If the check fails, there is no download.");
        if (why) { const d = el("div", "color:#fca5a5;", why); warnBox.appendChild(d); build.disabled = true; build.style.opacity = ".5"; return; }
        build.disabled = false; build.style.opacity = "1"; for (const w of warningsFor(ps)) warnBox.appendChild(el("div", "color:#fcd34d;margin:2px 0;", "⚠ " + w));
      };
      const line = (label, text, style, id) => { const d = el("div", "margin:2px 0;" + (style || "")); d.appendChild(el("b", "", label + ": ")); d.appendChild(document.createTextNode(text)); if (id) d.id = id; out.appendChild(d); return d; };
      function show(res, orig) {
        out.style.display = ""; out.textContent = ""; const b = res.build, c = res.check, saved = (1 - b.glb.length / orig.bytes.length) * 100;
        line("Original size", fmtBytes(orig.bytes.length) + " (" + orig.source + ")", "", "m3gcOrig"); line("Compressed size", fmtBytes(b.glb.length), "", "m3gcComp");
        line("Saved", saved.toFixed(1) + " %" + (saved < 0 ? " — the compressed file is bigger; do not use it" : ""), saved < 0 ? "color:#fca5a5;" : "color:#86efac;", "m3gcSaved");
        line("Triangles", fmt(b.triangles) + " (checked: " + (c.trianglesMatch ? "same as the model, exactly" : "NOT the same") + ")", c.trianglesMatch ? "" : "color:#fca5a5;", "m3gcTris"); line("Points (vertices)", fmt(b.vertices) + " written (" + fmt(b.verticesBefore) + " in the model; unused points are dropped)", "", "m3gcVerts");
        line("Quantisation", "positions " + b.bits + "-bit (grid step " + (b.minStepMm === b.maxStepMm ? b.maxStepMm.toPrecision(2) : b.minStepMm.toPrecision(2) + " to " + b.maxStepMm.toPrecision(2)) + " mm), normals " + b.normalBits + "-bit" + (b.textures ? ", texture coordinates 16-bit" : ""), "", "m3gcBits");
        line("Read-back check", c.ok ? "passed" : "FAILED", c.ok ? "color:#86efac;" : "color:#fca5a5;", "m3gcVerify");
        line("Biggest point move", c.maxDeviationMm === null ? "—" : c.maxDeviationMm.toPrecision(3) + " mm = " + c.maxDeviationPct.toPrecision(3) + " % of the model's biggest side (limit " + c.limitPct + " % = " + c.limitMm.toPrecision(3) + " mm)", "", "m3gcDev");
        if (c.maxNormalDeg !== null) line("Biggest normal change", c.maxNormalDeg.toFixed(2) + "° (limit " + c.normalLimitDeg + "°)"); line("Colours, metal, roughness, transparency", c.colorsOk ? "kept exactly" : "NOT kept", c.colorsOk ? "" : "color:#fca5a5;");
        for (const w of b.warnings) line("⚠", w, "color:#fcd34d;");
        if (!c.ok) for (const p of c.problems) line("Problem", p, "color:#fca5a5;");
        else if (saved >= 0) out.appendChild(el("div", "color:#a79fc7;margin-top:4px;", "Nothing has been downloaded yet. Press “Download GLB” if you are happy with these numbers."));
      }
      grid.addEventListener("change", () => { if (busy) return; clear(); msg.textContent = ""; refreshTop(); });
      build.addEventListener("click", async () => {
        if (busy) { cancel = true; msg.textContent = "Cancelling…"; return; }
        const ps = partsNow(), why = refusal(ps); if (why) { msg.style.color = "#fca5a5"; msg.textContent = why; return; }
        busy = true; cancel = false; clear(); const my = stamp; build.textContent = "Cancel"; scope.s.disabled = preset.s.disabled = true; bar.style.display = ""; fill.style.width = "0"; msg.style.color = "#E5E1F5"; msg.textContent = "Loading the compression engine…";
        try {
          const eng = await loadEngine(); if (closed) return; msg.textContent = "Working out the original size…"; const sub = { parts: ps }, orig = await originalGlb(a, sub); if (closed) return;
          const build1 = await compress(ps, { preset: preset.s.value, onProgress: (t, f) => { msg.textContent = t; fill.style.width = Math.round(f * 100) + "%"; }, shouldCancel: () => cancel || closed }, eng); if (closed) return;
          msg.textContent = "Reading the file back and checking it…"; await new Promise((r) => setTimeout(r, 0));
          const check = verify(build1.glb, ps, { preset: build1.preset, decoder: eng.decoder }), res = { ok: check.ok, build: build1, check }; if (closed || my !== stamp) return;
          const saved = (1 - build1.glb.length / orig.bytes.length) * 100; show(res, orig);
          if (check.ok && saved >= 0) { result = { bytes: build1.glb, name: safeName(a.S.name || "model") + (scope.s.value === "sel" ? "_" + safeName(pickedName) : "") + "_compressed.glb" }; dl.style.display = ""; msg.style.color = "#86efac"; msg.textContent = "Done and checked. The model in the studio was not changed."; }
          else { msg.style.color = "#fca5a5"; msg.textContent = check.ok ? "The compressed file is not smaller, so there is no download." : "The check failed, so there is no download. The reasons are listed below."; }
        } catch (err) { if (!closed) { msg.style.color = err.message === "Cancelled" ? "#E5E1F5" : "#fca5a5"; msg.textContent = err.message === "Cancelled" ? "Cancelled — nothing was changed." : "Could not compress: " + err.message; } }
        busy = false; if (closed) return; build.textContent = "Compress and check"; scope.s.disabled = preset.s.disabled = false; bar.style.display = "none";
      });
      dl.addEventListener("click", () => {
        if (!result) return; const blob = new Blob([result.bytes], { type: "model/gltf-binary" }), u = URL.createObjectURL(blob), l = document.createElement("a"); l.href = u; l.download = result.name; document.body.appendChild(l); l.click(); l.remove(); setTimeout(() => URL.revokeObjectURL(u), 4000);
        msg.style.color = "#86efac"; msg.textContent = "Downloaded " + result.name + " (" + fmtBytes(result.bytes.length) + ")."; if (a.setNote) a.setNote("Downloaded " + result.name + ": " + fmtBytes(result.bytes.length) + ".", "ok");
      });
      const shut = () => { closed = true; cancel = true; document.removeEventListener("keydown", onKey, true); back.remove(); }, onKey = (e) => { if (e.key === "Escape") { e.stopPropagation(); shut(); } };
      document.addEventListener("keydown", onKey, true); close.addEventListener("click", shut); back.addEventListener("mousedown", (e) => { if (e.target === back) shut(); });
      refreshTop();
    }
    window.SyokMesh3DExt.add({ id: "glb-compress", menu: "Export", label: "📦 Compress GLB (smaller file)…", run: openDialog });
  }

  const apiOut = { PRESETS, LIMITS, refusal, warningsFor, boundsOf, textureOf, loadEngine, compress, verify, run, parseGlb, packGlb, readAccessor, baselineGlb, vertexNormals, safeName, fmtBytes };
  if (typeof module !== "undefined" && module.exports) module.exports = apiOut;
  root.SyokMesh3DGlbCompress = Object.assign(root.SyokMesh3DGlbCompress || {}, apiOut);
})(typeof window !== "undefined" ? window : globalThis);
