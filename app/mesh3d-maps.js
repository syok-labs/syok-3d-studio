/*
 * Syok AI — 🧊 3D Studio: picture layers of a part ("PBR maps"): bump (normal map), roughness + metal, glow (emissive) and shade in corners
 * (ambient occlusion), next to the colour picture the studio always had. Written for this studio, MIT licence, clean-room, no libraries.
 *
 * On a part (all optional, valid only together with uv; copying and dropping them is in mesh3d-core.js: copyPictures, dropPictures, dropLayer):
 *   part.maps = { normal, mr, emissive, ao }   each a PNG/JPEG data URL. normal = tangent space, green up (OpenGL). mr = glTF packing: green = roughness,
 *                                              blue = metalness (part.rough and part.metal multiply it). ao = red channel, white = open.
 *   part.normalScale (1), part.aoStrength (1), part.emissive [r,g,b], part.mrMean [metal, rough] (the average of the mr picture)
 *
 * What is in this file:
 *   fromGltf(gltf)          reads all layers of a GLB/glTF. The picture's ORIGINAL bytes are kept when it is a PNG/JPEG of at most 2048 pixels and
 *                           6,000,000 characters as a data URL; only bigger ones (and WebP…) are made again. A canvas would multiply colours by
 *                           transparency and may apply a colour profile, which damages data pictures, so pixels are read through WebGL instead.
 *   dress(...)              puts the layers on the three.js material (data pictures linear, colour pictures sRGB) and makes the "show only" views
 *   patchGlb(glb, parts)    writes the layers into a GLB made by GLTFExporter, byte for byte (the exporter itself would redraw every picture)
 *   layer_set / layer_remove / layer_strength      the undoable, replayable operations
 *   useOnPart(...)          "Use on this part" of the Texture lab and of Bake normal map, and "Add a layer from a picture" in the Look tab
 * Decoded pictures are cached between redraws; the ones no part on screen uses are freed on the graphics card (a few are kept for Undo).
 * Not kept (said when a file is opened): a layer that uses another UV map or another texture transform than the colour picture.
 */
(function (root) {
  "use strict";
  const C = root.SyokMesh3DCore || (typeof require !== "undefined" ? (function () { try { return require("./mesh3d-core.js"); } catch (e) { return null; } })() : null);
  const KINDS = ["normal", "mr", "emissive", "ao"], LABEL = { color: "Colour", normal: "Bump", mr: "Roughness + metal", emissive: "Glow", ao: "Shade in corners" };
  const LIMITS = { MAX_SIDE: 2048, MAX_URL: 6000000, MAX_FILE_BYTES: 100 * 1048576, MAX_PIXELS: 30e6, SPARE_TEXTURES: 4, NORMAL_MAX: 4 };
  const DATA_URL = /^data:image\/(png|jpeg);base64,([A-Za-z0-9+/]+={0,2})$/;
  const isNum = (v) => typeof v === "number" && Number.isFinite(v);
  const clamp01 = (v) => (v < 0 ? 0 : v > 1 ? 1 : v);

  // ------------------------------------------------------------------ pictures as bytes (Node and browser)
  function toB64(u8) { if (typeof Buffer !== "undefined") return Buffer.from(u8.buffer, u8.byteOffset, u8.byteLength).toString("base64"); let s = ""; for (let i = 0; i < u8.length; i += 0x8000) s += String.fromCharCode.apply(null, u8.subarray(i, i + 0x8000)); return btoa(s); }
  function fromB64(s) { if (typeof Buffer !== "undefined") return new Uint8Array(Buffer.from(s, "base64")); const a = atob(s), u = new Uint8Array(a.length); for (let i = 0; i < a.length; i++) u[i] = a.charCodeAt(i); return u; }
  /** { mime, w, h } of PNG or JPEG bytes, from their header, or null when it is neither. */
  function sniff(b) {
    if (!b || b.length < 24) return null;
    if (b[0] === 0x89 && b[1] === 0x50 && b[2] === 0x4e && b[3] === 0x47 && b[4] === 13 && b[5] === 10 && b[6] === 26 && b[7] === 10) { const n = (o) => ((b[o] << 24) | (b[o + 1] << 16) | (b[o + 2] << 8) | b[o + 3]) >>> 0, w = n(16), h = n(20); return w && h ? { mime: "image/png", w, h } : null; }
    if (b[0] !== 0xff || b[1] !== 0xd8) return null;
    for (let i = 2; i + 9 < b.length;) {
      if (b[i] !== 0xff) { i++; continue; } const m = b[i + 1]; if (m === 0xff) { i++; continue; } if (m === 0xd8 || m === 0x01 || (m >= 0xd0 && m <= 0xd7)) { i += 2; continue; }
      if (m >= 0xc0 && m <= 0xcf && m !== 0xc4 && m !== 0xc8 && m !== 0xcc) { const h = (b[i + 5] << 8) | b[i + 6], w = (b[i + 7] << 8) | b[i + 8]; return w && h ? { mime: "image/jpeg", w, h } : null; }
      if (m === 0xda || m === 0xd9) return null; i += 2 + ((b[i + 2] << 8) | b[i + 3]);
    }
    return null;
  }
  /** A stored picture → { mime, w, h, bytes }, or null when it is not a PNG/JPEG data URL whose bytes really are one. */
  function readUrl(url) { const m = typeof url === "string" ? DATA_URL.exec(url) : null; if (!m) return null; const bytes = fromB64(m[2]), s = sniff(bytes); return s ? { mime: s.mime, w: s.w, h: s.h, bytes } : null; }
  const fits = (s, bytes) => !!s && Math.max(s.w, s.h) <= LIMITS.MAX_SIDE && Math.ceil(bytes.length / 3) * 4 + 23 <= LIMITS.MAX_URL;
  const bytesToUrl = (bytes, mime) => "data:" + mime + ";base64," + toB64(bytes);

  // ------------------------------------------------------------------ pictures as pixels (plain maths)
  /** Smaller copy (area average) so the long side is at most `max`. Normal maps get their length back. Returns { rgba, w, h }. */
  function shrink(rgba, w, h, max, kind) {
    const k = Math.min(1, max / Math.max(w, h)); if (k === 1) return { rgba, w, h };
    return resize(rgba, w, h, Math.max(1, Math.round(w * k)), Math.max(1, Math.round(h * k)), kind);
  }
  function resize(rgba, w, h, W, H, kind) {
    if (W === w && H === h) return { rgba, w, h };
    const out = new Uint8ClampedArray(W * H * 4);
    for (let y = 0; y < H; y++) {
      const y0 = Math.floor(y * h / H), y1 = Math.max(y0 + 1, Math.ceil((y + 1) * h / H));
      for (let x = 0; x < W; x++) {
        const x0 = Math.floor(x * w / W), x1 = Math.max(x0 + 1, Math.ceil((x + 1) * w / W)); let r = 0, g = 0, b = 0, a = 0, n = 0;
        for (let j = y0; j < y1; j++) for (let i = x0; i < x1; i++) { const o = (j * w + i) * 4; r += rgba[o]; g += rgba[o + 1]; b += rgba[o + 2]; a += rgba[o + 3]; n++; }
        r /= n; g /= n; b /= n; a /= n; const o = (y * W + x) * 4;
        if (kind === "normal") { const X = r / 127.5 - 1, Y = g / 127.5 - 1, Z = b / 127.5 - 1, l = Math.hypot(X, Y, Z); if (l > 1e-3) { r = (X / l + 1) * 127.5; g = (Y / l + 1) * 127.5; b = (Z / l + 1) * 127.5; } }
        out[o] = r; out[o + 1] = g; out[o + 2] = b; out[o + 3] = a;
      }
    }
    return { rgba: out, w: W, h: H };
  }
  /** Roughness (red of `rough`) and metal (red of `metal`) into one glTF picture. A missing one comes from `old` (an mr picture of the same size), else white. */
  function packMR(rough, metal, old, w, h) {
    const out = new Uint8ClampedArray(w * h * 4);
    for (let o = 0; o < out.length; o += 4) { out[o] = 255; out[o + 1] = rough ? rough[o] : old ? old[o + 1] : 255; out[o + 2] = metal ? metal[o] : old ? old[o + 2] : 255; out[o + 3] = 255; }
    return out;
  }
  /** [average metal, average roughness] of an mr picture, 0..1. */
  function meanMR(rgba) { let g = 0, b = 0; const n = rgba.length / 4; for (let o = 0; o < rgba.length; o += 4) { g += rgba[o + 1]; b += rgba[o + 2]; } const r4 = (v) => Math.round(v / n / 255 * 1e4) / 1e4; return [r4(b), r4(g)]; }
  /** DirectX normal map ↔ OpenGL normal map: green turned over. */
  function flipGreen(rgba) { const o = new Uint8ClampedArray(rgba); for (let i = 1; i < o.length; i += 4) o[i] = 255 - o[i]; return o; }
  const opaque = (rgba) => { const o = new Uint8ClampedArray(rgba); for (let i = 3; i < o.length; i += 4) o[i] = 255; return o; };

  /**
   * Smooth surface directions that do not break at UV seams: the usual area-weighted vertex normals, but points at the same place whose
   * directions differ by less than 40° share one (a seam repeats its points); a real hard edge stays hard. Used for parts with a bump layer.
   */
  const NORMALS = new WeakMap();
  function seamNormals(pos, idx) {
    const hit = NORMALS.get(pos); if (hit && hit.idx === idx) return hit.n;
    const nv = pos.length / 3, sum = new Float32Array(pos.length), nt = (idx ? idx.length : nv) / 3;
    for (let t = 0; t < nt; t++) {
      const a = (idx ? idx[t * 3] : t * 3) * 3, b = (idx ? idx[t * 3 + 1] : t * 3 + 1) * 3, c = (idx ? idx[t * 3 + 2] : t * 3 + 2) * 3;
      const ux = pos[b] - pos[a], uy = pos[b + 1] - pos[a + 1], uz = pos[b + 2] - pos[a + 2], vx = pos[c] - pos[a], vy = pos[c + 1] - pos[a + 1], vz = pos[c + 2] - pos[a + 2], x = uy * vz - uz * vy, y = uz * vx - ux * vz, z = ux * vy - uy * vx;
      sum[a] += x; sum[a + 1] += y; sum[a + 2] += z; sum[b] += x; sum[b + 1] += y; sum[b + 2] += z; sum[c] += x; sum[c + 1] += y; sum[c + 2] += z;
    }
    const len = new Float32Array(nv); for (let i = 0; i < nv; i++) len[i] = Math.hypot(sum[i * 3], sum[i * 3 + 1], sum[i * 3 + 2]);
    // points at exactly the same place, as linked rings
    let cap = 16; while (cap < nv * 2) cap *= 2; const slot = new Int32Array(cap).fill(-1), next = new Int32Array(nv), P = new Float32Array(pos.length); for (let i = 0; i < P.length; i++) P[i] = pos[i] + 0; // (−0 → 0)
    const bits = new Int32Array(P.buffer);
    for (let i = 0; i < nv; i++) {
      next[i] = i; const o = i * 3; let h = Math.imul(bits[o], 73856093) ^ Math.imul(bits[o + 1], 19349663) ^ Math.imul(bits[o + 2], 83492791); h ^= h >>> 15; h = Math.imul(h, 0x2c1b3c6d); h = (h ^ (h >>> 13)) & (cap - 1);
      for (;;) { const j = slot[h]; if (j < 0) { slot[h] = i; break; } const q = j * 3; if (bits[q] === bits[o] && bits[q + 1] === bits[o + 1] && bits[q + 2] === bits[o + 2]) { next[i] = next[j]; next[j] = i; break; } h = (h + 1) & (cap - 1); }
    }
    const n = new Float32Array(pos.length), COS = Math.cos(40 * Math.PI / 180);
    for (let i = 0; i < nv; i++) {
      const o = i * 3; let x = sum[o], y = sum[o + 1], z = sum[o + 2];
      for (let j = next[i]; j !== i; j = next[j]) { const q = j * 3; if (len[i] > 0 && sum[q] * sum[o] + sum[q + 1] * sum[o + 1] + sum[q + 2] * sum[o + 2] >= COS * len[i] * len[j]) { x += sum[q]; y += sum[q + 1]; z += sum[q + 2]; } }
      const l = Math.hypot(x, y, z) || 1; n[o] = x / l; n[o + 1] = y / l; n[o + 2] = z / l;
    }
    NORMALS.set(pos, { idx, n }); return n;
  }

  // ------------------------------------------------------------------ GLB: the pictures are put in as they are
  const goodUv = (p) => !!(p && p.uv && p.uv.length === (p.pos.length / 3) * 2);
  /** The pictures of a part that can be written to a file: { color, normal, mr, emissive, ao } of { mime, bytes, url }, or null. `cache` (Map) saves reading the same picture twice. */
  function layersOf(p, cache) {
    if (!goodUv(p)) return null; const out = {}; let any = false; cache = cache || new Map();
    const take = (k, url) => { if (!url) return; let r = cache.get(url); if (r === undefined) { r = readUrl(url); if (r) r.url = url; cache.set(url, r); } if (r) { out[k] = r; any = true; } };
    take("color", p.map); if (p.maps) for (const k of KINDS) take(k, p.maps[k]);
    return any ? out : null;
  }
  /** glow of a part: [r,g,b] (may be over 1), or null for none */
  const glowOf = (p) => { const e = Array.isArray(p.emissive) && p.emissive.length >= 3 && p.emissive.every(isNum) ? p.emissive : p.maps && p.maps.emissive && goodUv(p) ? [1, 1, 1] : null; return e && (e[0] > 0 || e[1] > 0 || e[2] > 0) ? e : null; };
  const pad4 = (n) => (n + 3) & ~3;
  /** Fills a glTF material (json) with the layers of part p. addPicture(layer) → texture index. Returns the extension names used. */
  function writeMaterial(mat, p, L, addPicture) {
    const ext = [], pbr = (mat.pbrMetallicRoughness = mat.pbrMetallicRoughness || {}); L = L || {};
    if (L.color) { const op = p.opacity === undefined ? 1 : p.opacity; pbr.baseColorFactor = [1, 1, 1, op]; pbr.baseColorTexture = { index: addPicture(L.color) }; }
    if (L.mr) pbr.metallicRoughnessTexture = { index: addPicture(L.mr) };
    if (L.normal) { mat.normalTexture = { index: addPicture(L.normal) }; if (isNum(p.normalScale) && p.normalScale !== 1) mat.normalTexture.scale = p.normalScale; }
    if (L.ao) { mat.occlusionTexture = { index: addPicture(L.ao) }; if (isNum(p.aoStrength) && p.aoStrength !== 1) mat.occlusionTexture.strength = clamp01(p.aoStrength); }
    const g = p.maps && p.maps.emissive && !L.emissive ? null : glowOf(p);
    if (L.emissive) mat.emissiveTexture = { index: addPicture(L.emissive) };
    if (g) { const mx = Math.max(1, g[0], g[1], g[2]); mat.emissiveFactor = [g[0] / mx, g[1] / mx, g[2] / mx]; if (mx > 1) { mat.extensions = Object.assign({}, mat.extensions, { KHR_materials_emissive_strength: { emissiveStrength: mx } }); ext.push("KHR_materials_emissive_strength"); } }
    return ext;
  }
  const MAT_NAME = "m3-layers-";
  /** glb: ArrayBuffer from GLTFExporter whose materials are named MAT_NAME + part number where that part has layers. → ArrayBuffer with the pictures inside. */
  function patchGlb(glb, parts, cache) {
    const src = new Uint8Array(glb), dv = new DataView(src.buffer, src.byteOffset, src.byteLength), jl = dv.getUint32(12, true), json = JSON.parse(new TextDecoder().decode(src.subarray(20, 20 + jl)));
    const mats = (json.materials || []).filter((m) => typeof m.name === "string" && m.name.startsWith(MAT_NAME)); if (!mats.length) return glb;
    const bo = 20 + jl, bin = src.subarray(bo + 8, bo + 8 + dv.getUint32(bo, true)), chunks = [bin]; let off = pad4(bin.length); if (off > bin.length) chunks.push(new Uint8Array(off - bin.length));
    const byUrl = new Map(), used = new Set(json.extensionsUsed || []); cache = cache || new Map();
    const add = (l) => {
      let i = byUrl.get(l.url); if (i !== undefined) return i;
      json.bufferViews.push({ buffer: 0, byteOffset: off, byteLength: l.bytes.length }); chunks.push(l.bytes); off += l.bytes.length; const pn = pad4(off) - off; if (pn) { chunks.push(new Uint8Array(pn)); off += pn; }
      json.images = json.images || []; json.textures = json.textures || []; json.samplers = json.samplers || [];
      if (!json.samplers.length) json.samplers.push({ magFilter: 9729, minFilter: 9987, wrapS: 10497, wrapT: 10497 });
      json.images.push({ bufferView: json.bufferViews.length - 1, mimeType: l.mime }); json.textures.push({ sampler: 0, source: json.images.length - 1 }); i = json.textures.length - 1; byUrl.set(l.url, i); return i;
    };
    for (const m of mats) { const p = parts[+m.name.slice(MAT_NAME.length)]; delete m.name; if (p) for (const e of writeMaterial(m, p, layersOf(p, cache), add)) used.add(e); }
    if (used.size) json.extensionsUsed = [...used]; json.buffers[0].byteLength = off;
    const js = new TextEncoder().encode(JSON.stringify(json)), jn = pad4(js.length), out = new Uint8Array(28 + jn + off), o = new DataView(out.buffer);
    o.setUint32(0, 0x46546c67, true); o.setUint32(4, 2, true); o.setUint32(8, out.length, true); o.setUint32(12, jn, true); o.setUint32(16, 0x4e4f534a, true); out.set(js, 20); out.fill(32, 20 + js.length, 20 + jn);
    o.setUint32(20 + jn, off, true); o.setUint32(24 + jn, 0x004e4942, true); let q = 28 + jn; for (const c of chunks) { out.set(c, q); q += c.length; }
    return out.buffer;
  }

  // ------------------------------------------------------------------ the operations
  if (C && C.registerOp) {
    const KIND_LIST = "color (the colour picture), normal (bump), mr (roughness + metal), emissive (glow), ao (shade in corners)";
    const badPicture = (url) => { if (typeof url !== "string" || url.length > LIMITS.MAX_URL) return "the picture is too big"; const r = readUrl(url); return !r ? "the picture must be a PNG or JPEG stored as a data URL" : Math.max(r.w, r.h) > LIMITS.MAX_SIDE ? "the picture must be at most " + LIMITS.MAX_SIDE + " pixels wide and high" : null; };
    const problem = (op) => {
      if (!KINDS.includes(op.layer)) return "layer_set.layer must be one of: " + KINDS.join(", ");
      const b = badPicture(op.picture); if (b) return "layer_set: " + b + ".";
      if (op.mean !== undefined && !(Array.isArray(op.mean) && op.mean.length === 2 && op.mean.every((v) => isNum(v) && v >= 0 && v <= 1))) return "layer_set.mean must be [metal, roughness], each 0 to 1";
      return null;
    };
    C.registerOp("layer_set", { doc: "INTERNAL (written by the Look tab, the Texture lab and Bake normal map, not for AI use): puts a picture layer (normal, mr, emissive or ao) on the target part, which must have a UV map.", args: { layer: "string!", picture: "string!", strength: "number", metal: "number", rough: "number" } }, (m, op, t) => {
      const why = problem(op); if (why) throw new Error(why); // (a saved list is replayed without the check below)
      for (const p of t.parts) {
        if (!goodUv(p)) throw new Error("“" + p.name + "” has no UV map, so a picture cannot be placed on it. Unwrap it first (Tools ▸ UV unwrap and paint).");
        C.dropLayer(p, op.layer); p.maps = Object.assign({}, p.maps, { [op.layer]: op.picture });
        if (op.layer === "normal") p.normalScale = clamp(op.strength, 0, LIMITS.NORMAL_MAX, 1);
        else if (op.layer === "ao") p.aoStrength = clamp(op.strength, 0, 1, 1);
        else if (op.layer === "emissive") p.emissive = [1, 1, 1];
        else { p.metal = clamp(op.metal, 0, 1, 1); p.rough = clamp(op.rough, 0, 1, 1); if (op.mean) p.mrMean = op.mean.slice(); }
      }
      return m;
    }, true);
    C.registerOp("layer_remove", { doc: "Take one picture layer off the target part. layer = " + KIND_LIST + ". The other layers stay.", args: { layer: "string!" } }, (m, op, t) => {
      let n = 0;
      for (const p of t.parts) {
        if (op.layer === "color") { if (!p.map) continue; delete p.map; if (p.paint) p.paint = Object.assign({}, p.paint, { base: { kind: "color", hex: C.rgbToHex(p.color) }, chunks: [] }); } else { if (!p.maps || !p.maps[op.layer]) continue; C.dropLayer(p, op.layer); }
        n++;
      }
      if (!n) throw new Error("There is no " + LABEL[op.layer].toLowerCase() + " layer to remove here."); return m;
    }, true);
    C.registerOp("layer_strength", { doc: "How strong a picture layer of the target part shows: layer normal (bump), strength 0 to " + LIMITS.NORMAL_MAX + " (1 = as made), or layer ao (shade in corners), 0 to 1.", args: { layer: "string!", strength: "number!" } }, (m, op, t) => {
      let n = 0; for (const p of t.parts) if (p.maps && p.maps[op.layer]) { if (op.layer === "normal") p.normalScale = clamp(op.strength, 0, LIMITS.NORMAL_MAX, 1); else p.aoStrength = clamp(op.strength, 0, 1, 1); n++; }
      if (!n) throw new Error("There is no " + LABEL[op.layer].toLowerCase() + " layer here."); return m;
    }, true);
    C.EXTRA_CHECK = C.EXTRA_CHECK || {};
    C.EXTRA_CHECK.layer_set = problem;
    C.EXTRA_CHECK.layer_remove = (op) => (op.layer !== "color" && !KINDS.includes(op.layer) ? "layer_remove.layer must be one of: color, " + KINDS.join(", ") : null);
    C.EXTRA_CHECK.layer_strength = (op) => (op.layer !== "normal" && op.layer !== "ao" ? "layer_strength.layer must be normal or ao" : null);
  }
  function clamp(v, lo, hi, d) { return isNum(v) ? Math.min(hi, Math.max(lo, v)) : d; }

  const api = { KINDS, LABEL, LIMITS, sniff, readUrl, bytesToUrl, shrink, resize, packMR, meanMR, flipGreen, seamNormals, goodUv, glowOf, layersOf, writeMaterial, patchGlb, MAT_NAME };
  if (typeof module !== "undefined" && module.exports) module.exports = api;
  root.SyokMesh3DMaps = Object.assign(root.SyokMesh3DMaps || {}, api);
  if (typeof window === "undefined" || typeof document === "undefined") return;

  // ================================================================== browser: exact pixels
  const decode = (src) => createImageBitmap(src, { premultiplyAlpha: "none", colorSpaceConversion: "none" });
  /** The exact pixels of a picture (Blob or ImageBitmap), read through WebGL. Falls back to a canvas when WebGL cannot (colours of see-through pixels may then be lost). → { rgba, w, h } */
  async function pixels(src) {
    const own = src instanceof Blob, bmp = own ? await decode(src) : src, w = bmp.width || bmp.naturalWidth, h = bmp.height || bmp.naturalHeight; let rgba = null;
    const cv = document.createElement("canvas"); cv.width = cv.height = 1; const gl = cv.getContext("webgl2");
    if (gl) {
      try {
        if (Math.max(w, h) <= gl.getParameter(gl.MAX_TEXTURE_SIZE)) {
          const tex = gl.createTexture(); gl.bindTexture(gl.TEXTURE_2D, tex); gl.pixelStorei(gl.UNPACK_PREMULTIPLY_ALPHA_WEBGL, false); gl.pixelStorei(gl.UNPACK_COLORSPACE_CONVERSION_WEBGL, gl.NONE); gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA8, gl.RGBA, gl.UNSIGNED_BYTE, bmp);
          gl.bindFramebuffer(gl.FRAMEBUFFER, gl.createFramebuffer()); gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT0, gl.TEXTURE_2D, tex, 0);
          if (gl.checkFramebufferStatus(gl.FRAMEBUFFER) === gl.FRAMEBUFFER_COMPLETE) { const u = new Uint8Array(w * h * 4); gl.readPixels(0, 0, w, h, gl.RGBA, gl.UNSIGNED_BYTE, u); if (!gl.getError()) rgba = new Uint8ClampedArray(u.buffer); }
        }
      } catch (e) { rgba = null; }
      const lose = gl.getExtension("WEBGL_lose_context"); if (lose) lose.loseContext();
    }
    if (!rgba) { const c = document.createElement("canvas"); c.width = w; c.height = h; const g = c.getContext("2d", { willReadFrequently: true }); g.drawImage(bmp, 0, 0); rgba = g.getImageData(0, 0, w, h).data; }
    if (own && bmp.close) bmp.close(); return { rgba, w, h };
  }
  /** Pixels → data URL within the limits: PNG when it fits; a data picture then goes to JPEG at full quality (no colour thinning) before a smaller quality. */
  function encode(rgba, w, h, kind) {
    const s = shrink(rgba, w, h, LIMITS.MAX_SIDE, kind), data = kind === "color" ? s.rgba : opaque(s.rgba), cv = document.createElement("canvas"); cv.width = s.w; cv.height = s.h;
    cv.getContext("2d").putImageData(new ImageData(new Uint8ClampedArray(data), s.w, s.h), 0, 0);
    let url = cv.toDataURL("image/png"); if (url.length <= LIMITS.MAX_URL) return url;
    for (const q of kind === "color" || kind === "emissive" ? [0.85, 0.7] : [1, 0.95, 0.85]) { url = cv.toDataURL("image/jpeg", q); if (url.length <= LIMITS.MAX_URL) return url; }
    return null;
  }
  /** Picture bytes → a data URL the studio can keep: the very same bytes when they fit, else made again (smaller). → { url, remade } or null */
  async function keep(bytes, kind) {
    const s = sniff(bytes); if (fits(s, bytes)) return { url: bytesToUrl(bytes, s.mime), remade: false };
    if (s && s.w * s.h > 16384 * 16384) return null;
    const px = await pixels(new Blob([bytes], s ? { type: s.mime } : undefined)), url = encode(px.rgba, px.w, px.h, kind); return url ? { url, remade: true } : null;
  }

  // ------------------------------------------------------------------ reading a GLB / glTF
  /** A reader for one loaded file: read(material, geometry) → the fields to put on the part ({ uv, map, maps, … }) or null. notes: plain words about what was left out. */
  function fromGltf(gltf) {
    const parser = gltf.parser, J = (parser && parser.json) || {}, made = new Map(), means = new Map(), notes = [], say = (t) => { if (!notes.includes(t)) notes.push(t); };
    async function bytesOf(imgIndex) {
      const im = (J.images || [])[imgIndex]; if (!im) return null;
      if (im.bufferView !== undefined) return new Uint8Array(await parser.getDependency("bufferView", im.bufferView));
      const m = /^data:[^,]*;base64,(.*)$/s.exec(im.uri || ""); return m ? fromB64(m[1]) : null;
    }
    function picture(texIndex, tex, kind) {
      const T = (J.textures || [])[texIndex] || {}, X = T.extensions || {}, src = X.EXT_texture_webp ? X.EXT_texture_webp.source : X.EXT_texture_avif ? X.EXT_texture_avif.source : T.source, group = kind === "color" ? "c" : kind === "normal" ? "n" : kind === "emissive" ? "e" : "d", key = src + ":" + group;
      if (!made.has(key)) made.set(key, (async () => {
        const raw = made.get(src + ":raw") || (made.set(src + ":raw", bytesOf(src).catch(() => null)), made.get(src + ":raw")), bytes = await raw;
        try {
          if (bytes) { const r = await keep(bytes, kind); if (r) { if (r.remade) say("A big picture was made smaller to fit the studio (at most " + LIMITS.MAX_SIDE + " pixels wide)."); return r.url; } }
          else if (tex.image && (tex.image.width || tex.image.naturalWidth)) { const px = await pixels(tex.image); return encode(px.rgba, px.w, px.h, kind); }
        } catch (e) { /* said below */ }
        return null;
      })());
      return made.get(key);
    }
    function meanOf(tex) { // of a 64 × 64 copy: only the average is needed
      if (!means.has(tex.source)) { const c = document.createElement("canvas"); c.width = c.height = 64; const g = c.getContext("2d", { willReadFrequently: true }); g.fillStyle = "#fff"; g.fillRect(0, 0, 64, 64); g.imageSmoothingQuality = "high"; g.drawImage(tex.image, 0, 0, 64, 64); means.set(tex.source, meanMR(g.getImageData(0, 0, 64, 64).data)); }
      return means.get(tex.source);
    }
    async function read(mat, geom, name) {
      const out = {}, nv = geom.getAttribute("position") ? geom.getAttribute("position").count : 0; if (!mat) return out;
      const a = parser && parser.associations && parser.associations.get(mat), M = a && a.materials !== undefined ? (J.materials || [])[a.materials] || {} : {}, pbr = M.pbrMetallicRoughness || {};
      const E = mat.emissive && mat.isMeshStandardMaterial ? [mat.emissive.r, mat.emissive.g, mat.emissive.b].map((v) => v * (isNum(mat.emissiveIntensity) ? mat.emissiveIntensity : 1)) : null;
      const slots = [["color", mat.map, pbr.baseColorTexture], ["normal", mat.normalMap, M.normalTexture], ["mr", mat.metalnessMap || mat.roughnessMap, pbr.metallicRoughnessTexture], ["emissive", mat.emissiveMap, M.emissiveTexture], ["ao", mat.aoMap, M.occlusionTexture]].filter((s) => s[1] && s[1].image && s[2] && s[2].index !== undefined);
      if (!slots.some((s) => s[0] === "emissive") && E && (E[0] > 0 || E[1] > 0 || E[2] > 0)) out.emissive = E;
      if (!slots.length) return out;
      const nm = "“" + (name || "a part") + "”", uvKey = (tex) => { if (tex.matrixAutoUpdate) tex.updateMatrix(); return (tex.channel || 0) + "|" + tex.matrix.elements.map((v) => v.toFixed(6)).join(","); };
      const lead = slots[0][1], want = uvKey(lead), attr = geom.getAttribute(lead.channel ? "uv" + lead.channel : "uv");
      if (!attr || attr.count !== nv) { say("The pictures of " + nm + " were left out: it has no UV map that says where they go."); return out; }
      // the part has one UV map: the one its colour picture uses, with that picture's shift / turn / scale worked in
      const m = lead.matrix.elements, uv = new Float32Array(nv * 2); for (let i = 0; i < nv; i++) { const u = attr.getX(i), v = attr.getY(i); uv[i * 2] = m[0] * u + m[3] * v + m[6]; uv[i * 2 + 1] = m[1] * u + m[4] * v + m[7]; }
      const maps = {};
      for (const [kind, tex, def] of slots) {
        if (uvKey(tex) !== want) { say("The “" + LABEL[kind].toLowerCase() + "” layer of " + nm + " was left out: it uses a different UV map or placement than the first picture of the part, and a part here has one."); continue; }
        const url = await picture(def.index, tex, kind); if (!url) { say("The “" + LABEL[kind].toLowerCase() + "” picture of " + nm + " could not be read, so it was left out."); continue; }
        if (kind === "color") { out.map = url; continue; }
        maps[kind] = url;
        if (kind === "normal") out.normalScale = isNum(def.scale) ? def.scale : 1; else if (kind === "ao") out.aoStrength = isNum(def.strength) ? def.strength : 1; else if (kind === "emissive") out.emissive = E || [1, 1, 1]; else out.mrMean = meanOf(tex);
      }
      if (Object.keys(maps).length) out.maps = maps; if (out.map || out.maps) out.uv = uv;
      return out;
    }
    /** The loader's own decoded copies are not needed any more. */
    function done() { try { const seen = new Set(); gltf.scene.traverse((o) => { for (const m of [].concat(o.material || [])) for (const k of ["map", "normalMap", "metalnessMap", "roughnessMap", "emissiveMap", "aoMap"]) { const t = m[k]; if (t && !seen.has(t)) { seen.add(t); t.dispose(); if (t.image && t.image.close) t.image.close(); } } }); } catch (e) { /* only memory */ } }
    return { read, notes, done };
  }

  // ------------------------------------------------------------------ textures on the graphics card: decoded once, freed when no part uses them
  const TEX = { color: new Map(), data: new Map() }; let decodes = 0, clock = 0;
  function texture(t, url, isColor) {
    const map = isColor ? TEX.color : TEX.data; let e = map.get(url); if (e) { e.used = ++clock; return e; }
    e = { url, map, tex: null, dead: false, used: ++clock, promise: null }; map.set(url, e); decodes++;
    e.promise = (async () => {
      const r = /^data:(image\/[\w.+-]+);base64,/.exec(url); let img;
      if (r) img = await decode(new Blob([fromB64(url.slice(r[0].length))], { type: r[1] })); // (not fetched: a page's rules may forbid reading data: addresses)
      else img = await new Promise((res, rej) => { const i = new Image(); i.onload = () => res(i); i.onerror = () => rej(new Error("picture")); i.src = url; });
      if (e.dead) { if (img.close) img.close(); return null; }
      const x = new t.Texture(img); x.colorSpace = isColor ? t.SRGBColorSpace : t.NoColorSpace; x.flipY = false; x.wrapS = x.wrapT = t.RepeatWrapping; x.anisotropy = 4; x.needsUpdate = true; e.tex = x; return x;
    })().catch(() => null);
    return e;
  }
  function free(e) { e.dead = true; e.map.delete(e.url); if (e.tex) { const im = e.tex.image; e.tex.dispose(); if (im && im.close) im.close(); e.tex = null; } }
  /** After a redraw: every texture no mesh on screen uses is freed, except the few used last (so Undo does not decode again). */
  function sweep(meshes) {
    const live = new Set(); for (const m of meshes) for (const e of m.userData.tex || []) live.add(e);
    const idle = [...TEX.color.values(), ...TEX.data.values()].filter((e) => !live.has(e)).sort((a, b) => b.used - a.used); for (const e of idle.slice(LIMITS.SPARE_TEXTURES)) free(e);
  }
  const stats = () => ({ cached: TEX.color.size + TEX.data.size, decodes });

  // ------------------------------------------------------------------ the room that shiny parts reflect
  let Room = null, roomP = null;
  const loadRoom = () => roomP || (roomP = import("three/addons/environments/RoomEnvironment.js").then((m) => (Room = m.RoomEnvironment)).catch(() => { roomP = null; return null; }));
  /** The room as a reflection picture for one renderer (or null while its code is not loaded). */
  function roomTexture(t, renderer) { if (!Room) return null; const pm = new t.PMREMGenerator(renderer), room = new Room(), tex = pm.fromScene(room, 0.04).texture; if (room.dispose) room.dispose(); pm.dispose(); return tex; }
  const SHINE = 0.8; // how brightly a part with a roughness + metal picture reflects the room (the rest of the studio keeps its softer 0.3)
  const reflect = (mat, env) => { if (env && mat.metalnessMap && mat.envMap !== env) { mat.envMap = env; mat.envMapIntensity = SHINE; mat.needsUpdate = true; } };
  const reflectAll = (V) => { for (const m of V.meshes) if (m.userData.real) reflect(m.userData.real, V.scene.environment); };

  // ------------------------------------------------------------------ putting the layers on a mesh
  const SHOWN = new Map(); let WHITE = null; // part name → the colour picture it showed last
  const white = (t) => { if (!WHITE) { WHITE = new t.DataTexture(new Uint8Array([255, 255, 255, 255]), 1, 1); WHITE.needsUpdate = true; } return WHITE; };
  const VIEWS = [["full", "Full material"], ["color", "Colour only"], ["bump", "Bump only"], ["rough", "Roughness"], ["metal", "Metal"]];
  const EOTF = (v) => (v <= 0.04045 ? v / 12.92 : Math.pow((v + 0.055) / 1.055, 2.4));
  /** One channel of a data picture shown as plain grey, exactly as bright as the number stored. */
  function channelMaterial(t, ch, factor, side) {
    const m = new t.MeshBasicMaterial({ side, toneMapped: false }); m.color.setScalar(EOTF(clamp01(factor)));
    m.onBeforeCompile = (sh) => { sh.uniforms.m3k = { value: factor }; sh.fragmentShader = "uniform float m3k;\n" + sh.fragmentShader.replace("#include <map_fragment>", `#ifdef USE_MAP\n float m3v = clamp(texture2D(map, vMapUv).${ch} * m3k, 0.0, 1.0); diffuseColor.rgb = vec3(m3v <= 0.04045 ? m3v / 12.92 : pow((m3v + 0.055) / 1.055, 2.4));\n#endif`); };
    m.customProgramCacheKey = () => "m3-channel-" + ch; return m;
  }
  /** mat is the part's normal material (plain colour, metal, roughness; its emissive already holds the selection or warning light). view: one of VIEWS. */
  function dress(t, mat, mesh, p, a, view) {
    const V = a.V, ok = goodUv(p), M = (ok && p.maps) || {}, glow = glowOf(p); mesh.userData.real = mat; mesh.userData.tex = [];
    const put = (m, url, isColor, fn) => {
      const e = texture(t, url, isColor); mesh.userData.tex.push(e); if (e.tex) return fn(e.tex, e);
      e.promise.then((x) => { if (!x || e.dead || !V.meshes.includes(mesh)) return; fn(x, e); m.needsUpdate = true; V.dirty = true; });
    };
    if (ok && p.map) {
      // until a new colour picture is decoded, the part keeps the one it had (so a brush stroke does not blink), or its plain colour the first time
      const was = SHOWN.get(p.name), old = was && was.tex && was.url !== p.map ? was : null; if (old) { mat.map = old.tex; mat.color.set(0xffffff); mesh.userData.tex.push(old); } else mat.map = white(t);
      put(mat, p.map, true, (x, e) => { mat.map = x; mat.color.set(0xffffff); SHOWN.set(p.name, e); });
    } else SHOWN.delete(p.name);
    if (M.normal) put(mat, M.normal, false, (x) => { const s = isNum(p.normalScale) ? p.normalScale : 1; mat.normalMap = x; mat.normalScale.set(s, -s); }); // (no stored tangents: v runs down the picture, so green is turned over, as three's own glTF loader does)
    if (M.mr) put(mat, M.mr, false, (x) => { mat.metalnessMap = mat.roughnessMap = x; reflect(mat, V.scene && V.scene.environment); });
    if (M.ao) put(mat, M.ao, false, (x) => { mat.aoMap = x; mat.aoMapIntensity = isNum(p.aoStrength) ? p.aoStrength : 1; });
    if (glow) {
      // the light that marks a selected part must not be multiplied by the glow picture: it is added on its own
      const hi = mat.emissive.clone().multiplyScalar(mat.emissiveIntensity);
      if (hi.r + hi.g + hi.b > 0) { mat.onBeforeCompile = (sh) => { sh.uniforms.m3hi = { value: hi }; sh.fragmentShader = "uniform vec3 m3hi;\n" + sh.fragmentShader.replace("#include <emissivemap_fragment>", "#include <emissivemap_fragment>\n totalEmissiveRadiance += m3hi;"); }; mat.customProgramCacheKey = () => "m3-hi"; }
      mat.userData.glow = glow; mat.emissiveIntensity = 1; const on = () => mat.emissive.setRGB(glow[0], glow[1], glow[2]);
      if (M.emissive) { mat.emissive.setRGB(0, 0, 0); put(mat, M.emissive, true, (x) => { mat.emissiveMap = x; on(); }); } else on();
    }
    if (!view || view === "full") return;
    let m; const side = mat.side;
    if (view === "color") { m = new t.MeshBasicMaterial({ side, toneMapped: false, transparent: mat.transparent, opacity: mat.opacity }); m.color.setRGB(p.color[0], p.color[1], p.color[2]); if (ok && p.map) put(m, p.map, true, (x) => { m.map = x; m.color.set(0xffffff); }); }
    else if (view === "bump") { m = new t.MeshStandardMaterial({ side, color: 0xb4b4bc, metalness: 0, roughness: 0.5 }); if (M.normal) put(m, M.normal, false, (x) => { const s = isNum(p.normalScale) ? p.normalScale : 1; m.normalMap = x; m.normalScale.set(s, -s); }); }
    else { const metal = view === "metal"; m = channelMaterial(t, metal ? "b" : "g", metal ? p.metal : p.rough, side); if (M.mr) put(m, M.mr, false, (x) => { m.map = x; }); }
    m.wireframe = mat.wireframe; mesh.material = m;
  }

  // ------------------------------------------------------------------ new layers: from the Texture lab, Bake normal map and a picture file
  const SOURCES = { normal: "normal", normaldx: "normal", mr: "mr", rough: "mr", emissive: "emissive", ao: "ao" };
  /** The operation that puts a picture on a part. source: { bytes } (a PNG/JPEG file) or { rgba, w, h }. kind: a key of SOURCES. */
  async function makeOp(p, kind, source) {
    const layer = SOURCES[kind]; if (!layer) throw new Error("Unknown kind of layer.");
    if (!goodUv(p)) throw new Error("“" + p.name + "” has no UV map, so a picture has no place on it. Unwrap it first: Tools ▸ 🎨 UV unwrap and paint.");
    const op = { op: "layer_set", target: { part: p.name }, layer };
    const get = async () => source.rgba ? source : pixels(new Blob([source.bytes])); let px = null;
    if (source.bytes && kind !== "rough" && kind !== "normaldx") { const r = await keep(source.bytes, layer); if (!r) throw new Error("The picture is too big to keep, even made smaller."); op.picture = r.url; if (kind === "mr") px = await get(); }
    else {
      px = await get(); if (kind === "normaldx") px = { rgba: flipGreen(px.rgba), w: px.w, h: px.h };
      px = shrink(px.rgba, px.w, px.h, LIMITS.MAX_SIDE, layer);
      if (kind === "rough") { // the metal that is there now stays: its picture, or the part's plain metal value
        let old = null; const o = p.maps && p.maps.mr ? readUrl(p.maps.mr) : null; if (o) { const q = await pixels(new Blob([o.bytes])); old = resize(q.rgba, q.w, q.h, px.w, px.h).rgba; }
        px = { rgba: packMR(px.rgba, null, old, px.w, px.h), w: px.w, h: px.h }; op.metal = p.metal; op.rough = 1;
      }
      op.picture = encode(px.rgba, px.w, px.h, layer); if (!op.picture) throw new Error("The picture is too big to keep.");
    }
    if (layer === "mr") op.mean = meanMR(px.rgba);
    return op;
  }
  const busy = new Set();
  /** Puts the picture on the named part as one undoable step. Returns null when it worked, else why not (plain words). run: ctx.run of the menus. */
  async function useOnPart(a, run, name, kind, source) {
    const part = () => { const h = a.S.hist; return h ? h.model.parts.find((q) => q.name === name) : null; }, p = part(); if (!p) return "Tap the part this picture is for first (in the 3D view or the Parts list).";
    if (busy.has(name)) return "Still working on the last picture."; busy.add(name);
    try {
      const op = await makeOp(p, kind, source); if (part() !== p) return "The part was changed while the picture was being prepared. Please try again.";
      return run([op], LABEL[op.layer] + " layer put on " + name + ".") ? null : (a.S.note || "The picture could not be used.");
    } catch (e) { return e && e.message ? e.message : "The picture could not be used."; } finally { busy.delete(name); }
  }
  /** A picture file → { bytes } (PNG/JPEG) or { rgba, w, h }. Its size is read from the header before it is opened. */
  async function fromFile(file) {
    if (!/^image\//.test(file.type || "") && !/\.(png|jpe?g|webp)$/i.test(file.name || "")) throw new Error("That does not look like a picture. Use a PNG, JPEG or WebP file.");
    if (file.size > LIMITS.MAX_FILE_BYTES) throw new Error("Picture files over 100 MB are refused; save a smaller copy first.");
    const bytes = new Uint8Array(await file.arrayBuffer()), Lp = root.SyokMesh3DLithophane, d = sniff(bytes) || (Lp && Lp.peekFile ? await Lp.peekFile(file) : null);
    if (!d) throw new Error("This picture could not be read. Save it again as PNG or JPEG."); if (d.w * d.h > LIMITS.MAX_PIXELS) throw new Error("Pictures over 30 megapixels are refused; make it smaller first.");
    try { if (!d.mime) return await pixels(new Blob([bytes], { type: file.type })); const b = await decode(new Blob([bytes])); b.close(); } catch (e) { throw new Error("This picture could not be read. Save it again as PNG or JPEG."); }
    return { bytes };
  }

  // ------------------------------------------------------------------ the Look tab: "Show" switch and "Surface layers"
  const esc = (s) => String(s ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
  const THUMBS = new Map(); // small pictures, so the list never decodes the big ones again
  function thumb(url, cv) {
    const paint = (b) => { cv.width = cv.height = 72; cv.getContext("2d").drawImage(b, 0, 0, 72, 72); }; const hit = THUMBS.get(url); if (hit) { if (hit.bmp) paint(hit.bmp); else hit.wait.push(paint); return; }
    const e = { bmp: null, wait: [paint] }; THUMBS.set(url, e); if (THUMBS.size > 24) THUMBS.delete(THUMBS.keys().next().value);
    const r = readUrl(url); if (r) createImageBitmap(new Blob([r.bytes]), { resizeWidth: 72, resizeHeight: 72, resizeQuality: "medium" }).then((b) => { e.bmp = b; e.wait.forEach((f) => f(b)); e.wait = []; }).catch(() => THUMBS.delete(url));
  }
  const HINT = { color: "the picture you see", normal: "small dents that catch the light", mr: "where it is dull, shiny or metal", emissive: "parts that shine by themselves", ao: "soft dark in folds and corners" };
  const urlOf = (p, k) => (!goodUv(p) ? null : k === "color" ? p.map : p.maps && p.maps[k]);
  function lookHtml(p, sel, view, bx) {
    const btns = VIEWS.map(([k, l]) => `<button type="button" class="m3p-btn alt sm${view === k ? " on" : ""}" data-mview="${k}" aria-pressed="${view === k}">${l}</button>`).join("");
    const show = bx("Show", `<div class="m3p-row" style="margin-top:0">${btns}</div><p class="note">Only changes what you see here. Downloads always hold the full material.</p>`);
    if (!sel) return show + bx("Surface layers", `<p class="note" style="margin-top:0">Tap a part to see its picture layers (colour, bump, roughness + metal, glow, shade).</p>`);
    const rows = ["color", ...KINDS].filter((k) => urlOf(p, k)).map((k) => {
      const s = isNum(p.normalScale) ? p.normalScale : 1;
      return `<div class="m3p-step" data-mlayer="${k}" style="gap:9px"><canvas data-mthumb="${k}" width="72" height="72" style="width:36px;height:36px;flex:none;border-radius:7px;border:1px solid rgba(139,92,246,.35)" aria-hidden="true"></canvas><span style="white-space:normal"><b>${LABEL[k]}</b> <small style="opacity:.7;font-size:11.5px">${HINT[k]}</small>${k === "normal" ? `<label style="display:flex;align-items:center;gap:6px;font-size:12px">Strength <input type="range" id="m3pBump" min="0" max="3" step="0.05" value="${Math.min(3, s)}" aria-label="Bump strength" style="flex:1;min-width:60px"><i id="m3pBumpV" style="font-style:normal;min-width:30px">${+s.toFixed(2)}</i></label>` : ""}</span><button type="button" class="m3p-x" data-mrm="${k}" aria-label="Remove the ${LABEL[k].toLowerCase()} layer" title="Remove this layer">✕</button></div>`;
    }).join("");
    const uv = goodUv(p);
    return show + bx(`Surface layers <span class="m3-chip">${esc(p.name)}</span>`, `<div id="m3pLayers">${rows || '<p class="note" style="margin-top:0">This part has no picture layers.</p>'}</div>`
      + (p.maps && p.maps.mr ? '<p class="note">With a roughness + metal layer, the Metal and Roughness sliders above turn that picture down.</p>' : "")
      + `<div class="m3p-row"><label style="flex:2">Add a layer from a picture<select id="m3pLayKind"><option value="normal">Bump (normal map, green up)</option><option value="normaldx">Bump (normal map, DirectX)</option><option value="mr">Roughness + metal (green + blue)</option><option value="rough">Roughness only (white = dull)</option><option value="emissive">Glow</option><option value="ao">Shade in corners (white = open)</option></select></label><button type="button" class="m3p-btn sm" id="m3pLayAdd"${uv ? "" : " disabled"} style="align-self:flex-end">Choose…</button><input type="file" id="m3pLayFile" accept="image/png,image/jpeg,image/webp" hidden></div>`
      + `<p class="note">${uv ? "Only have a photo of the material? Tools ▸ 🧱 Texture lab makes bump, roughness and shade pictures from it." : "This part has no UV map, so a picture has no place on it yet. Use Tools ▸ 🎨 UV unwrap and paint first."}</p>`);
  }
  function lookBind(side, a, p, h) { // h: { run, setView }
    side.querySelectorAll("[data-mview]").forEach((b) => b.addEventListener("click", () => h.setView(b.dataset.mview)));
    const $ = (id) => side.querySelector("#" + id), target = { part: p.name };
    side.querySelectorAll("[data-mthumb]").forEach((cv) => thumb(urlOf(p, cv.dataset.mthumb), cv));
    side.querySelectorAll("[data-mrm]").forEach((b) => b.addEventListener("click", () => h.run([{ op: "layer_remove", target, layer: b.dataset.mrm }], LABEL[b.dataset.mrm] + " layer removed from " + p.name + ".")));
    const s = $("m3pBump");
    if (s) {
      s.addEventListener("input", () => { const v = +s.value; $("m3pBumpV").textContent = String(v); const m = a.V.meshes.find((q) => q.userData.part === p.name); if (m) for (const x of new Set([m.material, m.userData.real])) if (x && x.normalMap) x.normalScale.set(v, -v); }); // live; the step is made when the slider is let go
      s.addEventListener("change", () => h.run([{ op: "layer_strength", target, layer: "normal", strength: +s.value }], "Bump strength of " + p.name + " set to " + s.value + "."));
    }
    const add = $("m3pLayAdd"), file = $("m3pLayFile"); if (!add) return;
    add.addEventListener("click", () => file.click());
    file.addEventListener("change", async () => {
      const f = file.files && file.files[0], kind = $("m3pLayKind").value; file.value = ""; if (!f) return; add.disabled = true; a.setNote("Reading the picture…", "");
      let why; try { why = await useOnPart(a, h.run, p.name, kind, await fromFile(f)); } catch (e) { why = e.message; } add.disabled = false; if (why) a.setNote(why, "err");
    });
  }
  Object.assign(root.SyokMesh3DMaps, { pixels, encode, keep, fromGltf, texture, sweep, stats, loadRoom, roomTexture, reflectAll, VIEWS, dress, makeOp, useOnPart, fromFile, lookHtml, lookBind });
})(typeof window !== "undefined" ? window : globalThis);
