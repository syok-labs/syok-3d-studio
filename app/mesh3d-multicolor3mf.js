/*
 * Syok AI — 🧊 3D Studio: "🎨 Multi-colour 3MF (one part per filament)…" under the Export menu.
 * Written for this studio, MIT licence. Clean-room: no code from other products.
 *
 * Reduces the colours of the model to N filament colours (2..8) and writes a 3MF file in which every filament colour is ONE object, so a
 * slicer can give each object one filament. Nothing in the scene changes (there is no op); the file is only downloaded when the user clicks.
 *
 *   problem(model, n)               why the model / N cannot be used (plain words) or null
 *   collect(model, rasters)         every triangle with its AREA and its colour (flat part colour, or the texture picture at the triangle centre)
 *   srgbToLab / labToSrgb           own CIELAB (D65) conversion
 *   reduceColours(surf, n, seed)    seeded, deterministic k-means in CIELAB, weighted by triangle area → filaments + one label per triangle
 *   boundaryStats(surf, labels)     colour-boundary edges (count and length) and edges shared by more than two triangles
 *   smoothLabels(surf, labels)      majority vote over neighbouring triangles (every change strictly shortens the boundary, so it always ends)
 *   mergeFilaments(res, i, j)       two filaments become one;  recolour(res, i, rgb) changes only the colour written for filament i
 *   build3MF(model, surf, res)      → { bytes, objects:[{name, hex, triangles, areaMm2, closed, openEdges}], notes, warnings }
 *
 * Colours: a part has one flat colour (p.color) and, if it was painted/textured, a picture p.map with p.uv. A picture is read in the browser
 * (rasters = { partName: { w, h, rgba } }); without one the flat colour is used. ONE colour sample per triangle (at its centre) is used.
 * Units are millimetres. The file uses the 3MF core spec only: <basematerials> (name + display colour) and one mesh object per colour, all in the
 * same coordinate frame, so together they overlap exactly into the original model. Slicer-specific colour-group extras are NOT written.
 */
(function (root) {
  "use strict";
  const LIMITS = { N_MIN: 2, N_MAX: 8, MAX_TRIS: 1000000, MAX_UNIQUE: 1500000, SMOOTH_PASSES: 25, MAX_TEX: 8192 };
  const isNum = (v) => typeof v === "number" && Number.isFinite(v);
  const fmt = (n) => Math.round(n).toLocaleString("en-US");
  const clamp01 = (v) => (v < 0 ? 0 : v > 1 ? 1 : v);
  const PREVIEW = " (collision hull preview)";

  // ---------------------------------------------------------------- colour maths: sRGB (0..1) <-> CIELAB (D65)
  const toLin = (c) => (c <= 0.04045 ? c / 12.92 : Math.pow((c + 0.055) / 1.055, 2.4));
  const fromLin = (c) => (c <= 0.0031308 ? c * 12.92 : 1.055 * Math.pow(c, 1 / 2.4) - 0.055);
  const WHITE = [0.95047, 1, 1.08883], EPS = 216 / 24389, KAP = 24389 / 27;
  const fLab = (t) => (t > EPS ? Math.cbrt(t) : (KAP * t + 16) / 116);
  const fInv = (t) => (t * t * t > EPS ? t * t * t : (116 * t - 16) / KAP);
  function srgbToLab(r, g, b) {
    const R = toLin(clamp01(r)), G = toLin(clamp01(g)), B = toLin(clamp01(b));
    const X = 0.4124564 * R + 0.3575761 * G + 0.1804375 * B, Y = 0.2126729 * R + 0.7151522 * G + 0.072175 * B, Z = 0.0193339 * R + 0.119192 * G + 0.9503041 * B;
    const fx = fLab(X / WHITE[0]), fy = fLab(Y / WHITE[1]), fz = fLab(Z / WHITE[2]);
    return [116 * fy - 16, 500 * (fx - fy), 200 * (fy - fz)];
  }
  function labToSrgb(L, a, b) {
    const fy = (L + 16) / 116, fx = fy + a / 500, fz = fy - b / 200;
    const X = WHITE[0] * fInv(fx), Y = WHITE[1] * fInv(fy), Z = WHITE[2] * fInv(fz);
    const R = 3.2404542 * X - 1.5371385 * Y - 0.4985314 * Z, G = -0.969266 * X + 1.8760108 * Y + 0.041556 * Z, B = 0.0556434 * X - 0.2040259 * Y + 1.0572252 * Z;
    return [clamp01(fromLin(R)), clamp01(fromLin(G)), clamp01(fromLin(B))];
  }
  const hexOf = (c) => "#" + c.map((v) => Math.round(clamp01(v) * 255).toString(16).padStart(2, "0")).join("").toUpperCase();
  const rgbOfHex = (h) => { const m = /^#?([0-9a-fA-F]{6})$/.exec(String(h || "")); if (!m) return null; const n = parseInt(m[1], 16); return [(n >> 16) / 255, ((n >> 8) & 255) / 255, (n & 255) / 255]; };
  const q8 = (v) => Math.round(clamp01(v) * 255);

  // ---------------------------------------------------------------- what can be used
  const realParts = (model) => ((model && model.parts) || []).filter((p) => !(p && typeof p.name === "string" && p.name.endsWith(PREVIEW)));
  const triCount = (p) => (p.idx ? p.idx.length : p.pos.length / 3) / 3;
  function problem(model, n) {
    if (!(isNum(n) && Number.isInteger(n) && n >= LIMITS.N_MIN && n <= LIMITS.N_MAX)) return "Pick a whole number of filaments from " + LIMITS.N_MIN + " to " + LIMITS.N_MAX + ".";
    const parts = realParts(model);
    if (!parts.length) return "There is nothing to export: the model has no parts.";
    let tris = 0;
    for (const p of parts) {
      if (!p.pos || !(p.pos.length >= 9) || p.pos.length % 3) return "“" + p.name + "” has no usable surface (its points are missing or incomplete).";
      const nv = p.pos.length / 3;
      for (let i = 0; i < p.pos.length; i++) if (!Number.isFinite(p.pos[i])) return "“" + p.name + "” has a point that is not a number, so it cannot be exported. Repair it first.";
      if (p.idx) { if (p.idx.length % 3) return "“" + p.name + "” has an incomplete triangle list."; for (let i = 0; i < p.idx.length; i++) if (!(p.idx[i] < nv)) return "“" + p.name + "” has a triangle that uses a point that does not exist."; }
      else if (nv % 3) return "“" + p.name + "” has an incomplete triangle list.";
      if (p.color !== undefined && p.color !== null) { if (!Array.isArray(p.color) && !ArrayBuffer.isView(p.color)) return "“" + p.name + "” has a colour that cannot be read."; if (p.color.length < 3 || ![0, 1, 2].every((i) => isNum(p.color[i]))) return "“" + p.name + "” has a colour that is not a number."; }
      tris += triCount(p);
    }
    if (tris === 0) return "There is nothing to export: the model has no triangles.";
    if (tris > LIMITS.MAX_TRIS) return "The model has " + fmt(tris) + " triangles; this tool handles up to " + fmt(LIMITS.MAX_TRIS) + ". Reduce it first (Tools → Reduce triangles).";
    return null;
  }

  // ---------------------------------------------------------------- the surface: area + colour per triangle, plus neighbours (built on demand)
  function collect(model, rasters) {
    const parts = realParts(model), notes = []; let nt = 0; for (const p of parts) nt += triCount(p);
    const part = new Uint16Array(nt), tri = new Uint32Array(nt * 3), area = new Float64Array(nt), rgb = new Float32Array(nt * 3);
    const P = []; // global welded points are made later; here we keep each part's own arrays
    let k = 0, texUsed = 0, texParts = [];
    parts.forEach((p, pi) => {
      const idx = p.idx || Uint32Array.from({ length: p.pos.length / 3 }, (_, i) => i), n = idx.length / 3, pos = p.pos;
      const col = p.color && p.color.length >= 3 ? [p.color[0], p.color[1], p.color[2]] : (notes.push("“" + p.name + "” has no colour; grey was used."), [0.75, 0.75, 0.78]);
      const R = rasters && rasters[p.name], uv = p.uv, useTex = !!(R && R.rgba && R.w > 0 && R.h > 0 && uv && uv.length === (pos.length / 3) * 2 && R.rgba.length >= R.w * R.h * 4);
      if (useTex) texParts.push(p.name);
      else if (p.map) notes.push("“" + p.name + "” has a picture texture that could not be read here, so its flat colour was used.");
      for (let t = 0; t < n; t++, k++) {
        const a = idx[t * 3], b = idx[t * 3 + 1], c = idx[t * 3 + 2]; part[k] = pi; tri[k * 3] = a; tri[k * 3 + 1] = b; tri[k * 3 + 2] = c;
        const A = a * 3, B = b * 3, D = c * 3, ux = pos[B] - pos[A], uy = pos[B + 1] - pos[A + 1], uz = pos[B + 2] - pos[A + 2], vx = pos[D] - pos[A], vy = pos[D + 1] - pos[A + 1], vz = pos[D + 2] - pos[A + 2];
        area[k] = Math.hypot(uy * vz - uz * vy, uz * vx - ux * vz, ux * vy - uy * vx) / 2;
        let r = col[0], g = col[1], bl = col[2];
        if (useTex) {
          let u = (uv[a * 2] + uv[b * 2] + uv[c * 2]) / 3, v = (uv[a * 2 + 1] + uv[b * 2 + 1] + uv[c * 2 + 1]) / 3;
          if (Number.isFinite(u) && Number.isFinite(v)) {
            u -= Math.floor(u); v -= Math.floor(v); const x = Math.min(R.w - 1, Math.floor(u * R.w)), y = Math.min(R.h - 1, Math.floor(v * R.h)), o = (y * R.w + x) * 4, al = R.rgba[o + 3] / 255;
            r = (R.rgba[o] / 255) * al + col[0] * (1 - al); g = (R.rgba[o + 1] / 255) * al + col[1] * (1 - al); bl = (R.rgba[o + 2] / 255) * al + col[2] * (1 - al); texUsed++;
          }
        }
        rgb[k * 3] = r; rgb[k * 3 + 1] = g; rgb[k * 3 + 2] = bl;
      }
    });
    if (texParts.length) notes.push("Picture textures were read for " + texParts.map((s) => "“" + s + "”").join(", ") + " (one colour sample per triangle, at its centre).");
    let total = 0; for (let i = 0; i < nt; i++) total += area[i];
    return { parts, nt, part, tri, area, rgb, totalArea: total, notes, _adj: null, _weld: null };
  }

  // Points that sit at the same place (also across parts and across split vertices) get one id, so neighbours can be found.
  function weldOf(surf) {
    if (surf._weld) return surf._weld;
    const ids = surf.parts.map(() => null), map = new Map(); let next = 0;
    const key = (x, y, z) => Math.round(x * 1e4) + "|" + Math.round(y * 1e4) + "|" + Math.round(z * 1e4);
    surf.parts.forEach((p, pi) => { const nv = p.pos.length / 3, a = new Uint32Array(nv); for (let v = 0; v < nv; v++) { const kk = key(p.pos[v * 3], p.pos[v * 3 + 1], p.pos[v * 3 + 2]); let id = map.get(kk); if (id === undefined) { id = next++; map.set(kk, id); } a[v] = id; } ids[pi] = a; });
    const w = new Uint32Array(surf.nt * 3); for (let k = 0; k < surf.nt; k++) for (let j = 0; j < 3; j++) w[k * 3 + j] = ids[surf.part[k]][surf.tri[k * 3 + j]];
    surf._weld = { w, count: next }; return surf._weld;
  }
  function adjacency(surf) {
    if (surf._adj) return surf._adj;
    const { w, count } = weldOf(surf), nt = surf.nt, edges = new Map(); // key → list of triangle numbers
    const pos = (k, j) => { const p = surf.parts[surf.part[k]], v = surf.tri[k * 3 + j] * 3; return [p.pos[v], p.pos[v + 1], p.pos[v + 2]]; };
    for (let k = 0; k < nt; k++) for (let j = 0; j < 3; j++) {
      const a = w[k * 3 + j], b = w[k * 3 + (j + 1) % 3]; if (a === b) continue; const key = Math.min(a, b) * count + Math.max(a, b);
      let e = edges.get(key); if (!e) { e = { tris: [], len: 0, a, b, dir: [0, 0] }; const P = pos(k, j), Q = pos(k, (j + 1) % 3); e.len = Math.hypot(P[0] - Q[0], P[1] - Q[1], P[2] - Q[2]); edges.set(key, e); }
      e.tris.push(k); e.dir[a < b ? 0 : 1]++;
    }
    const nb = Array.from({ length: nt }, () => []); let nonManifold = 0;
    for (const e of edges.values()) { if (e.tris.length > 2) nonManifold++; for (let i = 0; i < e.tris.length; i++) for (let j = i + 1; j < e.tris.length; j++) { nb[e.tris[i]].push([e.tris[j], e.len]); nb[e.tris[j]].push([e.tris[i], e.len]); } }
    surf._adj = { edges: [...edges.values()], nb, nonManifold }; return surf._adj;
  }

  // ---------------------------------------------------------------- seeded random numbers and k-means
  function rng(seed) { let s = (seed >>> 0) || 1; return () => { s = (s + 0x6d2b79f5) >>> 0; let t = s; t = Math.imul(t ^ (t >>> 15), t | 1); t ^= t + Math.imul(t ^ (t >>> 7), t | 61); return ((t ^ (t >>> 14)) >>> 0) / 4294967296; }; }
  const d2 = (a, b) => (a[0] - b[0]) * (a[0] - b[0]) + (a[1] - b[1]) * (a[1] - b[1]) + (a[2] - b[2]) * (a[2] - b[2]);

  function kmeans(pts, wts, k, seed) {
    const n = pts.length; let best = null;
    for (let run = 0; run < 4; run++) {
      const rand = rng((seed | 0) + run * 7919 + 1), cen = [];
      // k-means++ start: first = the heaviest colour (deterministic), the others drawn by weight × squared distance
      let first = 0; for (let i = 1; i < n; i++) if (wts[i] > wts[first]) first = i; cen.push(pts[first].slice());
      const dist = new Float64Array(n); for (let i = 0; i < n; i++) dist[i] = d2(pts[i], cen[0]);
      while (cen.length < k) {
        let sum = 0; for (let i = 0; i < n; i++) sum += dist[i] * wts[i];
        let pick = -1; if (sum > 0) { let r = rand() * sum; for (let i = 0; i < n; i++) { r -= dist[i] * wts[i]; if (r <= 0 && dist[i] > 0) { pick = i; break; } } if (pick < 0) { let m = -1; for (let i = 0; i < n; i++) if (dist[i] * wts[i] > m) { m = dist[i] * wts[i]; pick = i; } } }
        if (pick < 0) break; cen.push(pts[pick].slice()); for (let i = 0; i < n; i++) { const d = d2(pts[i], cen[cen.length - 1]); if (d < dist[i]) dist[i] = d; }
      }
      const lab = new Int32Array(n).fill(-1);
      for (let it = 0; it < 100; it++) {
        let moved = false;
        for (let i = 0; i < n; i++) { let bi = 0, bd = Infinity; for (let c = 0; c < cen.length; c++) { const d = d2(pts[i], cen[c]); if (d < bd - 1e-12) { bd = d; bi = c; } } if (lab[i] !== bi) { lab[i] = bi; moved = true; } }
        const sum = cen.map(() => [0, 0, 0, 0]); for (let i = 0; i < n; i++) { const s = sum[lab[i]]; s[0] += pts[i][0] * wts[i]; s[1] += pts[i][1] * wts[i]; s[2] += pts[i][2] * wts[i]; s[3] += wts[i]; }
        for (let c = 0; c < cen.length; c++) {
          if (sum[c][3] > 0) cen[c] = [sum[c][0] / sum[c][3], sum[c][1] / sum[c][3], sum[c][2] / sum[c][3]];
          else { let fi = 0, fd = -1; for (let i = 0; i < n; i++) { const d = d2(pts[i], cen[lab[i]]) * wts[i]; if (d > fd) { fd = d; fi = i; } } cen[c] = pts[fi].slice(); moved = true; } // an empty cluster takes the worst-fitting colour
        }
        if (!moved) break;
      }
      let inertia = 0; for (let i = 0; i < n; i++) inertia += d2(pts[i], cen[lab[i]]) * wts[i];
      if (!best || inertia < best.inertia - 1e-9) best = { cen, lab, inertia };
    }
    return best;
  }

  /** Reduce the surface colours to at most n filaments. Returns { n (asked), k (made), colours[[r,g,b]], labels (Uint8Array), seed, notes } with filaments sorted by share. */
  function reduceColours(surf, n, seed) {
    const why = (!(isNum(n) && Number.isInteger(n) && n >= LIMITS.N_MIN && n <= LIMITS.N_MAX)) ? "Pick a whole number of filaments from " + LIMITS.N_MIN + " to " + LIMITS.N_MAX + "." : null; if (why) throw new Error(why);
    if (!surf || !surf.nt) throw new Error("There is nothing to export: the model has no triangles.");
    seed = isNum(seed) ? Math.trunc(seed) : 1; const nt = surf.nt, notes = [];
    // group triangles by exact 8-bit colour; the clustering works on those unique colours weighted by area
    const uniq = new Map(), trUnique = new Int32Array(nt), keys = [], pts = [], wts = [];
    for (let k = 0; k < nt; k++) {
      const r = q8(surf.rgb[k * 3]), g = q8(surf.rgb[k * 3 + 1]), b = q8(surf.rgb[k * 3 + 2]), key = (r << 16) | (g << 8) | b; let u = uniq.get(key);
      if (u === undefined) { u = pts.length; uniq.set(key, u); keys.push(key); pts.push(srgbToLab(r / 255, g / 255, b / 255)); wts.push(0); if (pts.length > LIMITS.MAX_UNIQUE) throw new Error("The model has too many different colours to reduce."); }
      trUnique[k] = u; wts[u] += surf.area[k];
    }
    for (let i = 0; i < wts.length; i++) if (!(wts[i] > 1e-12)) wts[i] = 1e-12; // a colour that only has zero-area triangles still counts a tiny bit, so it is never lost by accident
    let k = Math.min(n, pts.length); if (k < n) notes.push("The model has only " + pts.length + " different colour" + (pts.length === 1 ? "" : "s") + ", so " + k + " filament" + (k === 1 ? "" : "s") + " " + (k === 1 ? "is" : "are") + " used instead of " + n + ".");
    const km = kmeans(pts, wts, k, seed);
    // order: biggest share first; ties by colour so the result never depends on the order of the input
    const share = new Float64Array(km.cen.length); for (let i = 0; i < pts.length; i++) share[km.lab[i]] += wts[i];
    const order = km.cen.map((_, i) => i).sort((a, b) => share[b] - share[a] || km.cen[a][0] - km.cen[b][0] || km.cen[a][1] - km.cen[b][1] || km.cen[a][2] - km.cen[b][2]), rank = new Int32Array(order.length); order.forEach((c, r) => { rank[c] = r; });
    const colours = order.map((c) => labToSrgb(km.cen[c][0], km.cen[c][1], km.cen[c][2]).map((v) => q8(v) / 255)), centresLab = order.map((c) => km.cen[c].slice());
    const labels = new Uint8Array(nt); for (let t = 0; t < nt; t++) labels[t] = rank[km.lab[trUnique[t]]];
    return { n, k: order.length, seed, colours, centresLab, labels, notes };
  }

  // ---------------------------------------------------------------- counts, boundaries, smoothing, merging, recolouring
  function counts(surf, res, labels) {
    labels = labels || res.labels; const tris = new Array(res.colours.length).fill(0), area = new Array(res.colours.length).fill(0);
    for (let k = 0; k < surf.nt; k++) { tris[labels[k]]++; area[labels[k]] += surf.area[k]; }
    return { tris, areaMm2: area, share: area.map((a) => (surf.totalArea > 0 ? (100 * a) / surf.totalArea : 0)) };
  }
  function boundaryStats(surf, labels) {
    const A = adjacency(surf); let n = 0, len = 0;
    for (const e of A.edges) { if (e.tris.length < 2) continue; const l0 = labels[e.tris[0]]; if (e.tris.some((t) => labels[t] !== l0)) { n++; len += e.len; } }
    return { edges: n, lengthMm: len, nonManifoldEdges: A.nonManifold };
  }
  /** Majority vote. A triangle takes the filament that most of its neighbours' shared edge length has, only if that beats its own. Deterministic (fixed order); stops when nothing changes. */
  function smoothLabels(surf, labels) {
    const A = adjacency(surf), out = Uint8Array.from(labels), nt = surf.nt; let passes = 0, changes = 0;
    for (; passes < LIMITS.SMOOTH_PASSES; passes++) {
      let moved = 0;
      for (let k = 0; k < nt; k++) {
        const nb = A.nb[k]; if (nb.length < 2) continue; const sum = {}; for (const [t, l] of nb) sum[out[t]] = (sum[out[t]] || 0) + l;
        const own = sum[out[k]] || 0; let bl = out[k], bv = own; for (const key of Object.keys(sum).map(Number).sort((a, b) => a - b)) if (sum[key] > bv + 1e-12) { bv = sum[key]; bl = key; }
        if (bl !== out[k]) { out[k] = bl; moved++; }
      }
      changes += moved; if (!moved) break;
    }
    return { labels: out, passes: passes + 1 > LIMITS.SMOOTH_PASSES ? LIMITS.SMOOTH_PASSES : passes + 1, changed: changes };
  }
  /** Filament j joins filament i (i < j keeps its place). Returns a new result; the colour of the merged filament is the area-weighted mean in CIELAB. */
  function mergeFilaments(surf, res, i, j) {
    if (!(Number.isInteger(i) && Number.isInteger(j) && i >= 0 && j >= 0 && i < res.colours.length && j < res.colours.length) || i === j) throw new Error("Pick two different filaments to merge.");
    const c = counts(surf, res), wi = c.areaMm2[i], wj = c.areaMm2[j], tot = wi + wj || 1, L = res.centresLab;
    const lab = [0, 1, 2].map((q) => (L[i][q] * (wi || (wj ? 0 : 1)) + L[j][q] * wj) / (wi + wj ? tot : 1));
    const map = res.colours.map((_, q) => q).filter((q) => q !== j), labels = new Uint8Array(res.labels.length);
    for (let t = 0; t < labels.length; t++) { let l = res.labels[t]; if (l === j) l = i; labels[t] = l > j ? l - 1 : l; }
    const keepI = i > j ? i - 1 : i, colours = map.map((q) => res.colours[q].slice()), centresLab = map.map((q) => res.centresLab[q].slice());
    centresLab[keepI] = lab; colours[keepI] = labToSrgb(lab[0], lab[1], lab[2]).map((v) => q8(v) / 255);
    return Object.assign({}, res, { k: colours.length, colours, centresLab, labels, notes: res.notes.slice() });
  }
  function recolour(res, i, rgb) {
    if (!(Number.isInteger(i) && i >= 0 && i < res.colours.length)) throw new Error("There is no such filament.");
    if (!Array.isArray(rgb) || rgb.length < 3 || !rgb.slice(0, 3).every(isNum)) throw new Error("That colour cannot be used.");
    const colours = res.colours.map((c) => c.slice()); colours[i] = [q8(rgb[0]) / 255, q8(rgb[1]) / 255, q8(rgb[2]) / 255]; return Object.assign({}, res, { colours });
  }

  // ---------------------------------------------------------------- zip (store only, no compression) and the 3MF file
  const CRC = (() => { const t = new Uint32Array(256); for (let n = 0; n < 256; n++) { let c = n; for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1; t[n] = c >>> 0; } return t; })();
  function crc32(u8) { let c = 0xffffffff; for (let i = 0; i < u8.length; i++) c = CRC[(c ^ u8[i]) & 255] ^ (c >>> 8); return (c ^ 0xffffffff) >>> 0; }
  function zipStore(files) {
    const w16 = (v) => [v & 255, (v >> 8) & 255], w32 = (v) => [v & 255, (v >>> 8) & 255, (v >>> 16) & 255, (v >>> 24) & 255], enc = new TextEncoder(), chunks = [], central = []; let off = 0;
    for (const f of files) {
      const name = enc.encode(f.name), crc = crc32(f.data), size = f.data.length;
      const head = Uint8Array.from([0x50, 0x4b, 3, 4, 20, 0, 0, 8, 0, 0, 0, 0, 0x21, 0, ...w32(crc), ...w32(size), ...w32(size), ...w16(name.length), 0, 0]); // flag bit 11: UTF-8 names; date 1980-01-01 (fixed, so the same input gives the same bytes)
      chunks.push(head, name, f.data);
      central.push(Uint8Array.from([0x50, 0x4b, 1, 2, 20, 0, 20, 0, 0, 8, 0, 0, 0, 0, 0x21, 0, ...w32(crc), ...w32(size), ...w32(size), ...w16(name.length), 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, ...w32(off)]), name);
      off += head.length + name.length + size;
    }
    let cs = 0; for (const c of central) cs += c.length;
    const end = Uint8Array.from([0x50, 0x4b, 5, 6, 0, 0, 0, 0, ...w16(files.length), ...w16(files.length), ...w32(cs), ...w32(off), 0, 0]);
    const all = [...chunks, ...central, end]; let tot = 0; for (const a of all) tot += a.length; const out = new Uint8Array(tot); let o = 0; for (const a of all) { out.set(a, o); o += a.length; } return out;
  }
  const esc = (s) => String(s).replace(/[<>&"']/g, (c) => ({ "<": "&lt;", ">": "&gt;", "&": "&amp;", '"': "&quot;", "'": "&apos;" }[c]));

  /** Open edges of a triangle list by the point NUMBERS in it (3 per triangle): every edge must be used exactly twice, once in each direction. */
  function openEdgesOf(ids, count) {
    const m = new Map();
    for (let k = 0; k < ids.length; k += 3) for (let j = 0; j < 3; j++) { const a = ids[k + j], b = ids[k + (j + 1) % 3]; if (a === b) continue; const key = Math.min(a, b) * count + Math.max(a, b); let e = m.get(key); if (!e) { e = [0, 0]; m.set(key, e); } e[a < b ? 0 : 1]++; }
    let open = 0; for (const e of m.values()) if (!(e[0] === 1 && e[1] === 1)) open++;
    return open;
  }
  /**
   * The point numbers one part's triangles are written with, inside one colour object. A slicer joins triangles by these numbers, not by position, so a
   * part whose triangles do not share points (an STL, a UV seam) must be joined first or the file is full of open edges. Two ways are counted: the part's
   * own numbers, and points at the same place (0.0001 mm) joined into one; the one with fewer open edges is written (the part's own on a tie).
   * Parts are never joined to each other, so two closed parts that touch stay two closed shells. → { tris, ids, open, dropped }
   */
  function writtenIds(surf, tris) {
    const { w, count } = weldOf(surf), own = new Array(tris.length * 3), joined = []; let max = 0; const kept = [];
    tris.forEach((k, i) => {
      for (let j = 0; j < 3; j++) { const v = surf.tri[k * 3 + j]; own[i * 3 + j] = v; if (v > max) max = v; }
      const a = w[k * 3], b = w[k * 3 + 1], c = w[k * 3 + 2]; if (a !== b && b !== c && c !== a) { joined.push(a, b, c); kept.push(k); }
    });
    const openOwn = openEdgesOf(own, max + 1); if (!openOwn) return { tris, ids: own, open: 0, dropped: 0 };
    const openJoined = openEdgesOf(joined, count);
    return kept.length && openJoined < openOwn ? { tris: kept, ids: joined, open: openJoined, dropped: tris.length - kept.length } : { tris, ids: own, open: openOwn, dropped: 0 };
  }
  function build3MF(model, surf, res, opts) {
    opts = opts || {}; const title = String(opts.title || "model").slice(0, 80), en = new TextEncoder(), warnings = [], notes = [];
    const K = res.colours.length, used = []; for (let c = 0; c < K; c++) used.push([]);
    for (let k = 0; k < surf.nt; k++) used[res.labels[k]].push(k);
    const filaments = []; for (let c = 0; c < K; c++) if (used[c].length) filaments.push(c); else warnings.push("Filament " + (c + 1) + " ended up with no triangles and is not written.");
    if (!filaments.length) throw new Error("There is nothing to export.");
    let base = '<basematerials id="1">', objs = "", build = ""; const objects = [], A = surf.area;
    filaments.forEach((c, oi) => { base += `<base name="${esc("Filament " + (oi + 1))}" displaycolor="${hexOf(res.colours[c])}FF"/>`; });
    base += "</basematerials>";
    filaments.forEach((c, oi) => {
      const id = oi + 2, vx = [], tx = []; let area = 0, open = 0, dropped = 0;
      const byPart = new Map(); for (const k of used[c]) { const pi = surf.part[k]; let l = byPart.get(pi); if (!l) byPart.set(pi, (l = [])); l.push(k); }
      for (const [pi, list] of byPart) {
        const p = surf.parts[pi], W = writtenIds(surf, list), vmap = new Map(); open += W.open; dropped += W.dropped;
        W.tris.forEach((k, i) => {
          const row = [];
          for (let j = 0; j < 3; j++) { const v = surf.tri[k * 3 + j], key = W.ids[i * 3 + j]; let id2 = vmap.get(key); if (id2 === undefined) { id2 = vx.length; vmap.set(key, id2); vx.push(`<vertex x="${p.pos[v * 3]}" y="${-p.pos[v * 3 + 2]}" z="${p.pos[v * 3 + 1]}"/>`); } row.push(id2); } // same frame as the studio's own 3MF: (x, y, z) = (x, −z, y), millimetres
          tx.push(`<triangle v1="${row[0]}" v2="${row[1]}" v3="${row[2]}"/>`); area += A[k];
        });
      }
      if (dropped) warnings.push(dropped + " triangle" + (dropped === 1 ? "" : "s") + " of filament " + (oi + 1) + " thinner than 0.0001 mm " + (dropped === 1 ? "was" : "were") + " left out (far too thin to print).");
      const nm = "Filament " + (oi + 1) + " " + hexOf(res.colours[c]);
      objs += `<object id="${id}" type="model" name="${esc(nm)}" pid="1" pindex="${oi}"><mesh><vertices>${vx.join("")}</vertices><triangles>${tx.join("")}</triangles></mesh></object>`; build += `<item objectid="${id}"/>`;
      objects.push({ name: nm, hex: hexOf(res.colours[c]), triangles: tx.length, points: vx.length, areaMm2: area, closed: open === 0, openEdges: open, filament: c });
    });
    const open = objects.filter((o) => !o.closed);
    if (open.length) warnings.push(open.length === objects.length ? "Every colour object is open (it has edges with no neighbour). That is normal here: where two colours meet, each object ends at the boundary. The objects together fit exactly into the original model, but a slicer may complain about each one on its own." : open.length + " of the " + objects.length + " colour objects are open (edges with no neighbour). Where two colours meet each object ends at the boundary, so this is normal; the objects together fit exactly into the original model.");
    const xml = `<?xml version="1.0" encoding="UTF-8"?><model unit="millimeter" xml:lang="en-US" xmlns="http://schemas.microsoft.com/3dmanufacturing/core/2015/02"><metadata name="Title">${esc(title)}</metadata><metadata name="Application">Syok 3D Studio multi-colour export</metadata><resources>${base}${objs}</resources><build>${build}</build></model>`;
    const bytes = zipStore([
      { name: "[Content_Types].xml", data: en.encode('<?xml version="1.0" encoding="UTF-8"?><Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Default Extension="model" ContentType="application/vnd.ms-package.3dmanufacturing-3dmodel+xml"/></Types>') },
      { name: "_rels/.rels", data: en.encode('<?xml version="1.0" encoding="UTF-8"?><Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Target="/3D/3dmodel.model" Id="rel0" Type="http://schemas.microsoft.com/3dmanufacturing/2013/01/3dmodel"/></Relationships>') },
      { name: "3D/3dmodel.model", data: en.encode(xml) },
    ]);
    notes.push("Written: the 3MF core spec only (one mesh object per colour, with a base material name and display colour). Slicer-specific colour-group extras are not written; the file works as several objects with one colour each in common slicers (Bambu Studio, PrusaSlicer, OrcaSlicer). Assign one filament to each object there.");
    notes.push("No multicolour preview is promised beyond the swatches shown here; how a slicer shows the objects depends on the slicer.");
    return { bytes, objects, notes, warnings, xmlBytes: xml.length };
  }

  // ---------------------------------------------------------------- everything in one call (used by the dialog and the tests)
  function plan(model, n, opts) {
    opts = opts || {}; const why = problem(model, n); if (why) throw new Error(why);
    const surf = collect(model, opts.rasters); let res = reduceColours(surf, n, opts.seed), before = boundaryStats(surf, res.labels), after = null, sm = null;
    if (opts.smooth) { sm = smoothLabels(surf, res.labels); after = boundaryStats(surf, sm.labels); res = Object.assign({}, res, { labels: sm.labels }); }
    return { surf, res, boundaryBefore: before, boundaryAfter: after, smoothing: sm, counts: counts(surf, res) };
  }

  // ---------------------------------------------------------------- the dialog (browser only)
  if (typeof window !== "undefined" && window.SyokMesh3DExt) {
    const BASE = "color:#E5E1F5;font-family:system-ui,sans-serif;font-size:13px;line-height:1.4;";
    const el = (tag, style, text) => { const e = document.createElement(tag); e.style.cssText = BASE + (style || ""); if (text !== undefined) e.textContent = text; return e; };
    const btn = (label, primary) => { const b = el("button", "padding:5px 12px;border-radius:7px;border:1px solid #3a3358;cursor:pointer;" + (primary ? "background:linear-gradient(135deg,#7C3AED,#6366F1);border-color:transparent;color:#fff;" : "background:#14101F;"), label); b.type = "button"; return b; };
    const inputCss = "background:#14101F;border:1px solid #3a3358;border-radius:6px;padding:3px 6px;";
    const safeName = (s) => { const t = String(s || "model").replace(/\.(glb|gltf|obj|stl|ply|3mf)$/i, "").replace(/[^A-Za-z0-9._-]+/g, "_").replace(/^[._]+|[._]+$/g, ""); return t.slice(0, 60) || "model"; };

    /** Pictures of textured parts → raw pixels. Only data: pictures made by this studio are read (never a web address). */
    async function readRasters(model) {
      const out = {}, miss = [];
      for (const p of realParts(model)) {
        if (!p.map || !p.uv) continue;
        if (typeof p.map !== "string" || !/^data:image\/(png|jpeg|webp);base64,/.test(p.map) || p.map.length > 80e6) { miss.push(p.name); continue; }
        try {
          const img = await new Promise((res, rej) => { const i = new Image(); i.onload = () => res(i); i.onerror = () => rej(new Error("x")); i.src = p.map; });
          let w = img.naturalWidth, h = img.naturalHeight; if (!(w > 0 && h > 0) || w > LIMITS.MAX_TEX || h > LIMITS.MAX_TEX) { miss.push(p.name); continue; }
          const c = document.createElement("canvas"); c.width = w; c.height = h; const g = c.getContext("2d", { willReadFrequently: true }); g.drawImage(img, 0, 0); out[p.name] = { w, h, rgba: g.getImageData(0, 0, w, h).data };
        } catch (e) { miss.push(p.name); }
      }
      return { rasters: out, miss };
    }

    function openDialog(api, ctx) {
      const a = ctx.needModel(); if (!a) return;
      if (document.getElementById("mc3Dlg")) return;
      const model = a.S.hist.model, name = safeName(a.S.name || (realParts(model).length === 1 ? realParts(model)[0].name : "model"));
      const back = el("div", "position:fixed;inset:0;z-index:10000;background:rgba(7,5,14,.72);display:flex;align-items:center;justify-content:center;"); back.id = "mc3Dlg";
      const box = el("div", "background:#07050E;border:1px solid #2b2446;border-radius:12px;padding:14px 16px;width:min(520px,94vw);max-height:92vh;overflow:auto;box-shadow:0 12px 40px rgba(0,0,0,.6);"); box.setAttribute("role", "dialog"); box.setAttribute("aria-label", "Multi-colour 3MF");
      box.appendChild(el("div", "font-size:15px;font-weight:600;margin-bottom:4px;", "🎨 Multi-colour 3MF (one part per filament)"));
      box.appendChild(el("div", "color:#a79fc7;margin-bottom:8px;", "Reduces the model's colours to a few filament colours and writes a 3MF in which each colour is its own object, so your slicer can give each one a filament. Nothing in the scene changes. You see every number first; the file is only downloaded when you press the button."));
      const row = el("div", "display:flex;gap:10px;align-items:center;flex-wrap:wrap;margin:4px 0;"), nl = el("label", "", "Filaments (2 to 8):"); nl.htmlFor = "mc3N"; const nIn = el("input", inputCss + "width:60px;"); nIn.type = "number"; nIn.id = "mc3N"; nIn.min = 2; nIn.max = 8; nIn.step = 1; nIn.value = 4;
      const smL = el("label", "display:flex;gap:5px;align-items:center;"), sm = el("input", ""); sm.type = "checkbox"; sm.id = "mc3Smooth"; smL.append(sm, document.createTextNode("Smooth boundaries"));
      const go = btn("Calculate", true); go.id = "mc3Go"; row.append(nl, nIn, smL, go); box.appendChild(row);
      const msg = el("div", "margin:6px 0;min-height:18px;white-space:pre-wrap;"); msg.id = "mc3Msg"; box.appendChild(msg);
      const sw = el("div", "margin:4px 0;"); sw.id = "mc3Swatches"; box.appendChild(sw);
      const stats = el("div", "margin:6px 0;white-space:pre-wrap;"); stats.id = "mc3Stats"; box.appendChild(stats);
      box.appendChild(el("div", "color:#a79fc7;font-size:12px;margin-top:4px;", "Honest notes: the file uses the plain 3MF core format. Slicer-specific colour-group extras are not written; in common slicers it opens as several objects, one colour each, that fit exactly together. This window shows swatches only; how a slicer previews colours is up to the slicer. One colour sample is taken per triangle (its centre); picture textures are read from this computer, nothing is uploaded. Where two colours meet each object is open by nature."));
      const btns = el("div", "display:flex;gap:8px;justify-content:flex-end;margin-top:10px;"), dl = btn("Download .3mf", true), close = btn("Close"); dl.id = "mc3Download"; close.id = "mc3Close"; dl.style.display = "none"; btns.append(close, dl); box.appendChild(btns);
      back.appendChild(box); document.body.appendChild(back);
      let state = null, closed = false, busy = false, file = null;
      const fileInfo = el("div", "margin:6px 0;white-space:pre-wrap;"); fileInfo.id = "mc3File"; stats.after(fileInfo);
      const err = (t) => { msg.style.color = "#fca5a5"; msg.textContent = t; }, info = (t) => { msg.style.color = "#E5E1F5"; msg.textContent = t; };
      const shut = () => { closed = true; document.removeEventListener("keydown", onKey, true); back.remove(); };
      const onKey = (e) => { if (e.key === "Escape") { e.stopPropagation(); shut(); } };
      document.addEventListener("keydown", onKey, true); close.addEventListener("click", shut); back.addEventListener("mousedown", (e) => { if (e.target === back) shut(); });
      const clear = () => { state = null; file = null; dl.style.display = "none"; sw.textContent = ""; stats.textContent = ""; fileInfo.textContent = ""; };
      nIn.addEventListener("input", () => { if (state) { clear(); info("Settings changed. Press Calculate to see the new numbers."); } });
      // state.base = the filaments with the raw (unsmoothed) labels; state.res = what is written (smoothed when the box is ticked)
      function derive() {
        const S = state; S.before = boundaryStats(S.surf, S.base.labels); S.after = null; S.sm = null; S.res = S.base;
        if (sm.checked) { S.sm = smoothLabels(S.surf, S.base.labels); S.after = boundaryStats(S.surf, S.sm.labels); S.res = Object.assign({}, S.base, { labels: S.sm.labels }); }
        render();
      }
      sm.addEventListener("change", () => { if (state) derive(); });
      function render() {
        const S = state, c = counts(S.surf, S.res); sw.textContent = "";
        S.res.colours.forEach((col, i) => {
          const r = el("div", "display:flex;gap:8px;align-items:center;margin:3px 0;"), pick = el("input", "width:34px;height:24px;padding:0;border:1px solid #3a3358;background:none;"); pick.type = "color"; pick.value = hexOf(col).toLowerCase(); pick.id = "mc3Col" + i; pick.setAttribute("aria-label", "Colour of filament " + (i + 1));
          pick.addEventListener("input", () => { const rgb = rgbOfHex(pick.value); if (rgb) { S.base = recolour(S.base, i, rgb); S.res = recolour(S.res, i, rgb); refreshFile(); } });
          const lab = el("span", "min-width:260px;", "Filament " + (i + 1) + ": " + c.share[i].toFixed(1) + " % of the surface · " + fmt(c.tris[i]) + " triangles"); lab.id = "mc3Row" + i;
          r.append(pick, lab);
          if (S.res.colours.length > 2) { const ms = el("select", inputCss); ms.id = "mc3Merge" + i; ms.setAttribute("aria-label", "Merge filament " + (i + 1) + " into another"); const o0 = document.createElement("option"); o0.value = ""; o0.textContent = "Merge into…"; ms.appendChild(o0); S.res.colours.forEach((_, j) => { if (j !== i) { const o = document.createElement("option"); o.value = String(j); o.textContent = "Filament " + (j + 1); ms.appendChild(o); } }); ms.addEventListener("change", () => { if (ms.value === "") return; try { S.base = mergeFilaments(S.surf, S.base, +ms.value, i); derive(); } catch (e) { err(e.message); } }); r.appendChild(ms); }
          sw.appendChild(r);
        });
        refreshStats(); refreshFile();
      }
      function refreshStats() {
        const S = state, L = ["Triangles used: " + fmt(S.surf.nt) + " · surface " + fmt(S.surf.totalArea) + " mm²."], b = S.before, af = S.after;
        L.push(af ? "Colour-boundary edges: " + fmt(b.edges) + " before smoothing → " + fmt(af.edges) + " after (" + b.lengthMm.toFixed(1) + " mm → " + af.lengthMm.toFixed(1) + " mm of boundary line). " + fmt(S.sm.changed) + " triangle change" + (S.sm.changed === 1 ? "" : "s") + " in " + S.sm.passes + " pass" + (S.sm.passes === 1 ? "" : "es") + "." : "Colour-boundary edges: " + fmt(b.edges) + " (" + b.lengthMm.toFixed(1) + " mm of boundary line). Jagged boundaries make a rough print: tick “Smooth boundaries” to see the effect.");
        if (b.nonManifoldEdges) L.push("⚠ " + fmt(b.nonManifoldEdges) + " edges are shared by more than two triangles; boundaries there are approximate.");
        for (const n of S.surf.notes.concat(S.base.notes)) L.push(n);
        stats.style.color = "#E5E1F5"; stats.textContent = L.join("\n");
      }
      function refreshFile() {
        const S = state; if (!S) return; try {
          file = build3MF(model, S.surf, S.res, { title: name }); const L = ["File: " + fmt(file.bytes.length) + " bytes, " + file.objects.length + " object" + (file.objects.length === 1 ? "" : "s") + " (one per filament):"];
          for (const o of file.objects) L.push(o.name + " · " + fmt(o.triangles) + " triangles · " + (o.closed ? "closed" : "open (" + fmt(o.openEdges) + " edges)"));
          for (const w of file.warnings) L.push("⚠ " + w); for (const n of file.notes) L.push(n);
          fileInfo.textContent = L.join("\n"); dl.style.display = ""; info("Done. Nothing has been downloaded yet. Check the numbers, then press “Download .3mf”.");
        } catch (e) { file = null; dl.style.display = "none"; fileInfo.textContent = ""; err(e.message); }
      }
      go.addEventListener("click", async () => {
        if (busy) return; const why = problem(model, +nIn.value); if (why) { err(why); return; }
        const n = +nIn.value; busy = true; go.disabled = true; info("Working…"); clear();
        try {
          await new Promise((r) => setTimeout(r, 20)); const rr = await readRasters(model); if (closed) return;
          const surf = collect(model, rr.rasters); for (const m of rr.miss) surf.notes.push("The texture picture of “" + m + "” could not be read, so its flat colour was used.");
          state = { surf, base: reduceColours(surf, n, 1) }; derive();
        } catch (e) { clear(); err("Could not work out the colours: " + e.message); }
        busy = false; go.disabled = false;
      });
      dl.addEventListener("click", () => {
        if (!file) return; const blob = new Blob([file.bytes], { type: "model/3mf" }), u = URL.createObjectURL(blob), l = document.createElement("a"); l.href = u; l.download = name + "_multicolour.3mf"; document.body.appendChild(l); l.click(); l.remove(); setTimeout(() => URL.revokeObjectURL(u), 4000);
        info("Downloaded " + name + "_multicolour.3mf (" + fmt(file.bytes.length) + " bytes)."); if (a.setNote) a.setNote("Downloaded " + name + "_multicolour.3mf: " + file.objects.length + " colour objects.", "ok");
      });
    }
    window.SyokMesh3DExt.add({ id: "multicolor-3mf", menu: "Export", label: "🎨 Multi-colour 3MF (one part per filament)…", run: openDialog });
  }

  const apiOut = { problem, collect, srgbToLab, labToSrgb, reduceColours, counts, boundaryStats, smoothLabels, mergeFilaments, recolour, build3MF, plan, zipStore, crc32, hexOf, LIMITS };
  if (typeof module !== "undefined" && module.exports) module.exports = apiOut;
  root.SyokMesh3DMulticolor3mf = Object.assign(root.SyokMesh3DMulticolor3mf || {}, apiOut);
})(typeof window !== "undefined" ? window : globalThis);
