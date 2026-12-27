/*
 * Syok AI — 🧊 3D Studio: "🗺 Bake normal map (detailed → reduced)…" under the Tools menu.
 * Written for this studio, MIT licence. Clean-room: plain textbook maths (Möller–Trumbore ray/triangle, a median-split bounding-volume
 * hierarchy, tangent frames from UV derivatives), no code from other products, no libraries.
 *
 * You pick a HIGH part (the detailed one) and a LOW part (a reduced copy of it). The tool paints a normal map for the LOW part that makes it
 * look like the HIGH one under light:
 *
 *   1. The low part needs UV coordinates. If it has none, the studio's own xatlas path (mesh3d-xatlas.js) unwraps it first, as ONE undoable
 *      step (the existing op uv_apply). Nothing else in the scene is ever changed by this tool.
 *   2. For every texel of the chosen texture (256 / 512 / 1024 / 2048 square) the low part's UV triangles are rasterised: a texel belongs to a
 *      triangle when its CENTRE lies inside it (centre of pixel (x, y) = u (x + 0.5) / S, v (y + 0.5) / S; edges count as inside).
 *      The texel then stands for a point P on the low surface with a smooth normal N (the interpolated vertex normal).
 *   3. A ray starts at P + N·cage and runs along −N for cage + search distance. So it looks OUTSIDE the low surface by the cage offset and
 *      INSIDE by the search distance (both directions of the low surface). The first (nearest) triangle of the HIGH mesh it meets is the hit
 *      (own BVH, double-sided Möller–Trumbore). Cage default 2 % of the high part's size (its bounding-box diagonal).
 *   4. The high mesh's smooth normal at the hit point (barycentric blend of its vertex normals) is turned into the low part's TANGENT SPACE and
 *      written as the pixel. A texel with no hit gets flat (128, 128, 255).
 *   5. A few pixels of dilation copy colour from the island edges outwards, so filtering and mip-maps do not show seams.
 *
 * CONVENTIONS (the same as the Texture lab): byte = round((n × 0.5 + 0.5) × 255); flat = (128, 128, 255); red = +x, green = +y, blue = +z.
 *   Picture row 0 is v = 0 (like glTF and like this studio's own paint texture: no flip), so the PNG can be used as it is.
 *   Tangent T = the direction on the surface in which u grows (picture x, to the right). Bitangent B = the direction in which v SHRINKS
 *   (picture "up", towards row 0). N = T × B for an unmirrored map; on a mirrored island B is mirrored along (handedness is kept per point).
 *   Per-point frames are made per vertex from the triangles' UV derivatives (area weighted), Gram-Schmidt against the smooth normal, then
 *   interpolated and re-orthogonalised per texel. Green = n·B for the default "OpenGL" style; the "DirectX" option flips green.
 *
 * Exposed for tests: settingsProblem, withDefaults, checkInputs, smoothNormals, tangentFrames, texelFrame, buildBVH, intersect, rasterize,
 * dilate, encodeNormal, decodeNormal, bake (async).
 * Units: millimetres. Same input and settings → the same bytes (nothing random anywhere).
 * Honest limits (also shown in the dialog): high up to 500,000 triangles, low up to 100,000; texture 256–2048; a time budget with a Cancel
 * button (checked between rows of pixels); xatlas (when the low part has no UV) takes up to 65,535 points; nothing is uploaded.
 * “Use on this part” puts the map on the reduced part as one undoable step (mesh3d-maps.js); Download PNG saves it.
 */
(function (root) {
  "use strict";
  const C = root.SyokMesh3DCore || (typeof require !== "undefined" ? (function () { try { return require("./mesh3d-core.js"); } catch (e) { return null; } })() : null);
  const LIMITS = { MAX_HIGH_TRIS: 500000, MAX_LOW_TRIS: 100000, SIZES: [256, 512, 1024, 2048], CAGE_PCT_MAX: 25, DIST_PCT_MIN: 0.1, DIST_PCT_MAX: 50, DILATE_MAX: 16, TIME_MIN_S: 5, TIME_MAX_S: 600, XATLAS_MAX_POINTS: 65535, LEAF: 4 };
  const DEFAULTS = { size: 1024, cagePct: 2, distPct: 5, dilate: 4, directx: false, timeBudgetS: 120 };
  const isNum = (v) => typeof v === "number" && Number.isFinite(v);
  const fmt = (n) => Math.round(n).toLocaleString("en-US");
  const now = () => (typeof performance !== "undefined" && performance.now ? performance.now() : Date.now());
  const triIdx = (p) => p.idx || Uint32Array.from({ length: p.pos.length / 3 }, (_, i) => i);

  // ---------------------------------------------------------------- settings and input checks (plain words), all BEFORE any heavy work
  function withDefaults(o) { const r = Object.assign({}, DEFAULTS); if (o) for (const k of Object.keys(DEFAULTS)) if (o[k] !== undefined) r[k] = o[k]; return r; }
  function settingsProblem(o) {
    const s = withDefaults(o), L = LIMITS;
    for (const k of ["size", "cagePct", "distPct", "dilate", "timeBudgetS"]) if (!isNum(s[k])) return "The setting “" + k + "” is not a number.";
    if (!L.SIZES.includes(s.size)) return "The texture size must be 256, 512, 1024 or 2048 pixels.";
    if (s.cagePct < 0 || s.cagePct > L.CAGE_PCT_MAX) return "The cage offset must be from 0 to " + L.CAGE_PCT_MAX + " % of the model size.";
    if (s.distPct < L.DIST_PCT_MIN || s.distPct > L.DIST_PCT_MAX) return "The search distance must be from " + L.DIST_PCT_MIN + " to " + L.DIST_PCT_MAX + " % of the model size.";
    if (!Number.isInteger(s.dilate) || s.dilate < 0 || s.dilate > L.DILATE_MAX) return "The edge padding must be a whole number of pixels from 0 to " + L.DILATE_MAX + ".";
    if (s.timeBudgetS < L.TIME_MIN_S || s.timeBudgetS > L.TIME_MAX_S) return "The time budget must be from " + L.TIME_MIN_S + " to " + L.TIME_MAX_S + " seconds.";
    if (typeof s.directx !== "boolean") return "The green channel style must be OpenGL or DirectX.";
    return null;
  }
  const isArr = (a) => a && typeof a.length === "number" && typeof a !== "string" && (ArrayBuffer.isView(a) || Array.isArray(a));
  /** Why one part cannot be used (plain words) or null. kind: "high" | "low" (the low part also needs a good UV map unless allowNoUv). */
  function meshProblem(p, kind, allowNoUv) {
    const who = kind === "high" ? "The detailed (high) part" : "The reduced (low) part";
    if (!p || !isArr(p.pos)) return who + " has no points.";
    const pos = p.pos, nv = pos.length / 3;
    if (pos.length % 3 || nv < 3) return who + " has no usable points.";
    for (let i = 0; i < pos.length; i++) if (!Number.isFinite(pos[i])) return who + " has a point that is not a number (NaN or infinite). Repair it first.";
    let idx; if (p.idx === undefined || p.idx === null) { if (nv % 3) return who + " has a broken triangle list."; idx = null; } else { if (!isArr(p.idx) || p.idx.length % 3) return who + " has a broken triangle list."; idx = p.idx; }
    const nt = idx ? idx.length / 3 : nv / 3, max = kind === "high" ? LIMITS.MAX_HIGH_TRIS : LIMITS.MAX_LOW_TRIS;
    if (nt < 1) return who + " has no triangles.";
    if (nt > max) return who + " has " + fmt(nt) + " triangles; the limit is " + fmt(max) + ". " + (kind === "high" ? "Reduce it first with “📉 Reduce triangles…” on a copy, or bake from a lighter version." : "Reduce it more first.");
    let good = 0, mn = [Infinity, Infinity, Infinity], mx = [-Infinity, -Infinity, -Infinity];
    if (idx) for (let i = 0; i < idx.length; i++) { const v = idx[i]; if (!Number.isInteger(v) || v < 0 || v >= nv) return who + " has a triangle that uses a point that does not exist."; }
    for (let i = 0; i < nv; i++) for (let k = 0; k < 3; k++) { const v = pos[i * 3 + k]; if (v < mn[k]) mn[k] = v; if (v > mx[k]) mx[k] = v; }
    const diag = Math.hypot(mx[0] - mn[0], mx[1] - mn[1], mx[2] - mn[2]);
    if (!(diag > 1e-6)) return who + " has no size (all its points are in the same place).";
    for (let t = 0; t < nt; t++) {
      const a = (idx ? idx[t * 3] : t * 3) * 3, b = (idx ? idx[t * 3 + 1] : t * 3 + 1) * 3, c = (idx ? idx[t * 3 + 2] : t * 3 + 2) * 3;
      const ux = pos[b] - pos[a], uy = pos[b + 1] - pos[a + 1], uz = pos[b + 2] - pos[a + 2], vx = pos[c] - pos[a], vy = pos[c + 1] - pos[a + 1], vz = pos[c + 2] - pos[a + 2];
      if (Math.hypot(uy * vz - uz * vy, uz * vx - ux * vz, ux * vy - uy * vx) > 1e-12 * diag * diag) good++;
    }
    if (!good) return who + " has only flat, zero-area triangles.";
    if (kind === "low" && !(allowNoUv && !p.uv)) {
      const uv = p.uv;
      if (!isArr(uv) || uv.length !== nv * 2) return "The reduced (low) part has no UV map. Without one there is nowhere to put the pixels.";
      for (let i = 0; i < uv.length; i++) { const v = uv[i]; if (!Number.isFinite(v)) return "The UV map of the reduced part has a number that is not valid."; if (v < -1e-6 || v > 1 + 1e-6) return "The UV map of the reduced part leaves the 0–1 picture square (tiled UVs cannot be baked). Unwrap it again."; }
      let ok = 0; for (let t = 0; t < nt; t++) { const a = idx ? idx[t * 3] : t * 3, b = idx ? idx[t * 3 + 1] : t * 3 + 1, c = idx ? idx[t * 3 + 2] : t * 3 + 2; if (Math.abs((uv[b * 2] - uv[a * 2]) * (uv[c * 2 + 1] - uv[a * 2 + 1]) - (uv[c * 2] - uv[a * 2]) * (uv[b * 2 + 1] - uv[a * 2 + 1])) > 1e-14) ok++; }
      if (!ok) return "Every triangle of the UV map of the reduced part has no area. Unwrap it again.";
    }
    return null;
  }
  /** All the cheap checks, in one place, before anything heavy is started. `allowNoUv` lets the dialog check a low part that xatlas will unwrap next. */
  function checkInputs(high, low, opts, allowNoUv) {
    const s = settingsProblem(opts); if (s) return s;
    const a = meshProblem(high, "high", false); if (a) return a;
    return meshProblem(low, "low", !!allowNoUv);
  }

  // ---------------------------------------------------------------- smooth vertex normals (points at the same place share one normal)
  /** Angle-weighted vertex normals, welded by position (cell = 1e-7 of the size), so a UV seam or a split edge does not break the shading. Float32 xyz per vertex. */
  function smoothNormals(pos, idx) {
    const nv = pos.length / 3, nt = idx.length / 3;
    let mn = [Infinity, Infinity, Infinity], mx = [-Infinity, -Infinity, -Infinity];
    for (let i = 0; i < nv; i++) for (let k = 0; k < 3; k++) { const v = pos[i * 3 + k]; if (v < mn[k]) mn[k] = v; if (v > mx[k]) mx[k] = v; }
    const cell = Math.max(1e-12, Math.hypot(mx[0] - mn[0], mx[1] - mn[1], mx[2] - mn[2]) * 1e-7), group = new Int32Array(nv), map = new Map(); let ng = 0;
    for (let i = 0; i < nv; i++) { const key = Math.round(pos[i * 3] / cell) + "," + Math.round(pos[i * 3 + 1] / cell) + "," + Math.round(pos[i * 3 + 2] / cell); let g = map.get(key); if (g === undefined) { g = ng++; map.set(key, g); } group[i] = g; }
    const acc = new Float64Array(ng * 3), out = new Float32Array(nv * 3);
    for (let t = 0; t < nt; t++) {
      const i0 = idx[t * 3], i1 = idx[t * 3 + 1], i2 = idx[t * 3 + 2], ids = [i0, i1, i2], P = ids.map((i) => [pos[i * 3], pos[i * 3 + 1], pos[i * 3 + 2]]);
      const e = [[P[1][0] - P[0][0], P[1][1] - P[0][1], P[1][2] - P[0][2]], [P[2][0] - P[1][0], P[2][1] - P[1][1], P[2][2] - P[1][2]], [P[0][0] - P[2][0], P[0][1] - P[2][1], P[0][2] - P[2][2]]];
      const nx = e[0][1] * -e[2][2] - e[0][2] * -e[2][1], ny = e[0][2] * -e[2][0] - e[0][0] * -e[2][2], nz = e[0][0] * -e[2][1] - e[0][1] * -e[2][0], L = Math.hypot(nx, ny, nz);
      if (!(L > 1e-300)) continue;
      const fx = nx / L, fy = ny / L, fz = nz / L, len = e.map((v) => Math.hypot(v[0], v[1], v[2]));
      for (let k = 0; k < 3; k++) {
        const a = e[k], b = e[(k + 2) % 3], la = len[k], lb = len[(k + 2) % 3]; if (!(la > 0 && lb > 0)) continue;
        // angle at corner k between edge (k → k+1) and edge (k → k−1)
        const cs = Math.max(-1, Math.min(1, -(a[0] * b[0] + a[1] * b[1] + a[2] * b[2]) / (la * lb))), ang = Math.acos(cs), g = group[ids[k]] * 3;
        acc[g] += fx * ang; acc[g + 1] += fy * ang; acc[g + 2] += fz * ang;
      }
    }
    for (let i = 0; i < nv; i++) { const g = group[i] * 3, L = Math.hypot(acc[g], acc[g + 1], acc[g + 2]); if (L > 1e-12) { out[i * 3] = acc[g] / L; out[i * 3 + 1] = acc[g + 1] / L; out[i * 3 + 2] = acc[g + 2] / L; } }
    return out;
  }

  // ---------------------------------------------------------------- tangent frames of the low part
  /**
   * Per-vertex tangent T (direction of growing u) and bitangent B (direction of SHRINKING v = picture "up"), both unit and at right angles to the
   * smooth normal. B keeps the handedness of the UV layout (mirrored islands give a mirrored B). → { T, B } Float32 xyz per vertex.
   */
  function tangentFrames(pos, idx, uv, nrm) {
    const nv = pos.length / 3, nt = idx.length / 3, Ta = new Float64Array(nv * 3), Ba = new Float64Array(nv * 3);
    for (let t = 0; t < nt; t++) {
      const a = idx[t * 3], b = idx[t * 3 + 1], c = idx[t * 3 + 2];
      const e1x = pos[b * 3] - pos[a * 3], e1y = pos[b * 3 + 1] - pos[a * 3 + 1], e1z = pos[b * 3 + 2] - pos[a * 3 + 2], e2x = pos[c * 3] - pos[a * 3], e2y = pos[c * 3 + 1] - pos[a * 3 + 1], e2z = pos[c * 3 + 2] - pos[a * 3 + 2];
      const du1 = uv[b * 2] - uv[a * 2], dv1 = uv[b * 2 + 1] - uv[a * 2 + 1], du2 = uv[c * 2] - uv[a * 2], dv2 = uv[c * 2 + 1] - uv[a * 2 + 1], det = du1 * dv2 - du2 * dv1;
      if (Math.abs(det) < 1e-14) continue;
      const r = 1 / det, tx = (e1x * dv2 - e2x * dv1) * r, ty = (e1y * dv2 - e2y * dv1) * r, tz = (e1z * dv2 - e2z * dv1) * r;   // dP/du
      const bx = -(e2x * du1 - e1x * du2) * r, by = -(e2y * du1 - e1y * du2) * r, bz = -(e2z * du1 - e1z * du2) * r;         // −dP/dv (picture up)
      const tl = Math.hypot(tx, ty, tz), bl = Math.hypot(bx, by, bz); if (!(tl > 1e-300 && bl > 1e-300)) continue;
      const area = Math.hypot(e1y * e2z - e1z * e2y, e1z * e2x - e1x * e2z, e1x * e2y - e1y * e2x) / 2;
      for (const v of [a, b, c]) { Ta[v * 3] += tx / tl * area; Ta[v * 3 + 1] += ty / tl * area; Ta[v * 3 + 2] += tz / tl * area; Ba[v * 3] += bx / bl * area; Ba[v * 3 + 1] += by / bl * area; Ba[v * 3 + 2] += bz / bl * area; }
    }
    const T = new Float32Array(nv * 3), B = new Float32Array(nv * 3);
    for (let i = 0; i < nv; i++) {
      const nx = nrm[i * 3], ny = nrm[i * 3 + 1], nz = nrm[i * 3 + 2]; let tx = Ta[i * 3], ty = Ta[i * 3 + 1], tz = Ta[i * 3 + 2];
      const d = tx * nx + ty * ny + tz * nz; tx -= nx * d; ty -= ny * d; tz -= nz * d; let tl = Math.hypot(tx, ty, tz);
      if (!(tl > 1e-12)) { // no usable tangent (a point used only by flat triangles): any direction at right angles to the normal
        const ax = Math.abs(nx) < 0.9 ? 1 : 0, ay = ax ? 0 : 1; tx = ay * nz; ty = -ax * nz; tz = ax * ny - ay * nx; tl = Math.hypot(tx, ty, tz) || 1;
      }
      tx /= tl; ty /= tl; tz /= tl;
      let cx = ny * tz - nz * ty, cy = nz * tx - nx * tz, cz = nx * ty - ny * tx;                 // N × T
      const w = cx * Ba[i * 3] + cy * Ba[i * 3 + 1] + cz * Ba[i * 3 + 2] < 0 ? -1 : 1;
      T[i * 3] = tx; T[i * 3 + 1] = ty; T[i * 3 + 2] = tz; B[i * 3] = w * cx; B[i * 3 + 1] = w * cy; B[i * 3 + 2] = w * cz;
    }
    return { T, B };
  }
  /** The frame at one point of a low triangle (barycentric b1 for the 2nd corner, b2 for the 3rd). Fills out = [Px,Py,Pz, Nx,Ny,Nz, Tx,Ty,Tz, Bx,By,Bz]. */
  function texelFrame(L, tri, b1, b2, out) {
    const idx = L.idx, a = idx[tri * 3], b = idx[tri * 3 + 1], c = idx[tri * 3 + 2], w0 = 1 - b1 - b2, pos = L.pos, N = L.nrm, T = L.T, B = L.B;
    for (let k = 0; k < 3; k++) out[k] = w0 * pos[a * 3 + k] + b1 * pos[b * 3 + k] + b2 * pos[c * 3 + k];
    let nx = w0 * N[a * 3] + b1 * N[b * 3] + b2 * N[c * 3], ny = w0 * N[a * 3 + 1] + b1 * N[b * 3 + 1] + b2 * N[c * 3 + 1], nz = w0 * N[a * 3 + 2] + b1 * N[b * 3 + 2] + b2 * N[c * 3 + 2], nl = Math.hypot(nx, ny, nz);
    if (!(nl > 1e-9)) { nx = L.fn[tri * 3]; ny = L.fn[tri * 3 + 1]; nz = L.fn[tri * 3 + 2]; nl = 1; }
    nx /= nl; ny /= nl; nz /= nl; out[3] = nx; out[4] = ny; out[5] = nz;
    let tx = w0 * T[a * 3] + b1 * T[b * 3] + b2 * T[c * 3], ty = w0 * T[a * 3 + 1] + b1 * T[b * 3 + 1] + b2 * T[c * 3 + 1], tz = w0 * T[a * 3 + 2] + b1 * T[b * 3 + 2] + b2 * T[c * 3 + 2];
    const bx0 = w0 * B[a * 3] + b1 * B[b * 3] + b2 * B[c * 3], by0 = w0 * B[a * 3 + 1] + b1 * B[b * 3 + 1] + b2 * B[c * 3 + 1], bz0 = w0 * B[a * 3 + 2] + b1 * B[b * 3 + 2] + b2 * B[c * 3 + 2];
    const d = tx * nx + ty * ny + tz * nz; tx -= nx * d; ty -= ny * d; tz -= nz * d; const tl = Math.hypot(tx, ty, tz);
    if (tl > 1e-9) { tx /= tl; ty /= tl; tz /= tl; } else { tx = T[a * 3]; ty = T[a * 3 + 1]; tz = T[a * 3 + 2]; }
    const cx = ny * tz - nz * ty, cy = nz * tx - nx * tz, cz = nx * ty - ny * tx, w = cx * bx0 + cy * by0 + cz * bz0 < 0 ? -1 : 1;
    out[6] = tx; out[7] = ty; out[8] = tz; out[9] = w * cx; out[10] = w * cy; out[11] = w * cz;
  }

  // ---------------------------------------------------------------- normal ↔ byte
  /** Unit vector (tangent space) → [r, g, b] bytes. `directx` flips green. */
  function encodeNormal(x, y, z, directx) { const q = (v) => Math.max(0, Math.min(255, Math.round((v * 0.5 + 0.5) * 255))); return [q(x), q(directx ? -y : y), q(z)]; }
  function decodeNormal(r, g, b, directx) { const d = (v) => (v / 255) * 2 - 1, y = d(g); return [d(r), directx ? -y : y, d(b)]; }

  // ---------------------------------------------------------------- BVH (median split on the longest axis of the triangle centres)
  /** Build a bounding-volume hierarchy over the triangles. → { P (double points), idx, order, nmin, nmax, left, right, start, count, nodes, depth } */
  function buildBVH(pos, idx) {
    const nt = idx.length / 3, P = Float64Array.from(pos), bmin = new Float64Array(nt * 3), bmax = new Float64Array(nt * 3), cen = new Float64Array(nt * 3), order = new Int32Array(nt);
    for (let t = 0; t < nt; t++) {
      order[t] = t;
      for (let k = 0; k < 3; k++) { const a = P[idx[t * 3] * 3 + k], b = P[idx[t * 3 + 1] * 3 + k], c = P[idx[t * 3 + 2] * 3 + k], lo = Math.min(a, b, c), hi = Math.max(a, b, c); bmin[t * 3 + k] = lo; bmax[t * 3 + k] = hi; cen[t * 3 + k] = (lo + hi) / 2; }
    }
    const cap = Math.max(1, 2 * Math.ceil(nt / (LIMITS.LEAF / 2)) + 1), nmin = new Float64Array(cap * 3), nmax = new Float64Array(cap * 3), left = new Int32Array(cap).fill(-1), right = new Int32Array(cap).fill(-1), start = new Int32Array(cap), count = new Int32Array(cap);
    let nodes = 1, depth = 0; const stack = [[0, 0, nt, 1]];
    const select = (lo, hi, k, ax) => { // Hoare quick-select: order[k] gets the element that would be there if order[lo..hi] were sorted by centre[ax]
      while (hi > lo) {
        const pv = cen[order[(lo + hi) >> 1] * 3 + ax]; let i = lo, j = hi;
        while (i <= j) { while (cen[order[i] * 3 + ax] < pv) i++; while (cen[order[j] * 3 + ax] > pv) j--; if (i <= j) { const tmp = order[i]; order[i] = order[j]; order[j] = tmp; i++; j--; } }
        if (k <= j) hi = j; else if (k >= i) lo = i; else return;
      }
    };
    while (stack.length) {
      const [n, s, e, d] = stack.pop(); if (d > depth) depth = d;
      let x0 = Infinity, y0 = Infinity, z0 = Infinity, x1 = -Infinity, y1 = -Infinity, z1 = -Infinity, c0 = [Infinity, Infinity, Infinity], c1 = [-Infinity, -Infinity, -Infinity];
      for (let i = s; i < e; i++) {
        const t = order[i] * 3; if (bmin[t] < x0) x0 = bmin[t]; if (bmin[t + 1] < y0) y0 = bmin[t + 1]; if (bmin[t + 2] < z0) z0 = bmin[t + 2]; if (bmax[t] > x1) x1 = bmax[t]; if (bmax[t + 1] > y1) y1 = bmax[t + 1]; if (bmax[t + 2] > z1) z1 = bmax[t + 2];
        for (let k = 0; k < 3; k++) { const v = cen[t + k]; if (v < c0[k]) c0[k] = v; if (v > c1[k]) c1[k] = v; }
      }
      nmin[n * 3] = x0; nmin[n * 3 + 1] = y0; nmin[n * 3 + 2] = z0; nmax[n * 3] = x1; nmax[n * 3 + 1] = y1; nmax[n * 3 + 2] = z1;
      const ext = [c1[0] - c0[0], c1[1] - c0[1], c1[2] - c0[2]], ax = ext[0] >= ext[1] && ext[0] >= ext[2] ? 0 : ext[1] >= ext[2] ? 1 : 2;
      if (e - s <= LIMITS.LEAF || !(ext[ax] > 0)) { start[n] = s; count[n] = e - s; continue; }
      const mid = (s + e) >> 1; select(s, e - 1, mid, ax);
      const l = nodes++, r = nodes++; left[n] = l; right[n] = r; stack.push([l, s, mid, d + 1], [r, mid, e, d + 1]);
    }
    return { P, idx, order, nmin, nmax, left, right, start, count, nodes, depth, tris: nt };
  }
  /**
   * Distance along the ray at which it enters a box (Infinity if it misses or the box is further than tmax). inv = 1 / direction, or 0 when that
   * direction component is (nearly) zero: the ray is then parallel to those two faces and only has to start between them (edges count as inside).
   */
  function boxEntry(B, n, ox, oy, oz, ix, iy, iz, tmax) {
    let t0 = 0, t1 = tmax, a, b;
    if (ix === 0) { if (ox < B.nmin[n * 3] || ox > B.nmax[n * 3]) return Infinity; } else { a = (B.nmin[n * 3] - ox) * ix; b = (B.nmax[n * 3] - ox) * ix; if (a > b) { const q = a; a = b; b = q; } if (a > t0) t0 = a; if (b < t1) t1 = b; if (t0 > t1) return Infinity; }
    if (iy === 0) { if (oy < B.nmin[n * 3 + 1] || oy > B.nmax[n * 3 + 1]) return Infinity; } else { a = (B.nmin[n * 3 + 1] - oy) * iy; b = (B.nmax[n * 3 + 1] - oy) * iy; if (a > b) { const q = a; a = b; b = q; } if (a > t0) t0 = a; if (b < t1) t1 = b; if (t0 > t1) return Infinity; }
    if (iz === 0) { if (oz < B.nmin[n * 3 + 2] || oz > B.nmax[n * 3 + 2]) return Infinity; } else { a = (B.nmin[n * 3 + 2] - oz) * iz; b = (B.nmax[n * 3 + 2] - oz) * iz; if (a > b) { const q = a; a = b; b = q; } if (a > t0) t0 = a; if (b < t1) t1 = b; if (t0 > t1) return Infinity; }
    return t0;
  }
  /** Double-sided Möller–Trumbore against one triangle. Writes [t, u, v] into out and returns true when 0 ≤ t ≤ tmax. u weighs the 2nd corner, v the 3rd. */
  function rayTriangle(P, idx, tri, ox, oy, oz, dx, dy, dz, tmax, out) {
    const a = idx[tri * 3] * 3, b = idx[tri * 3 + 1] * 3, c = idx[tri * 3 + 2] * 3;
    const e1x = P[b] - P[a], e1y = P[b + 1] - P[a + 1], e1z = P[b + 2] - P[a + 2], e2x = P[c] - P[a], e2y = P[c + 1] - P[a + 1], e2z = P[c + 2] - P[a + 2];
    const hx = dy * e2z - dz * e2y, hy = dz * e2x - dx * e2z, hz = dx * e2y - dy * e2x, det = e1x * hx + e1y * hy + e1z * hz;
    if (Math.abs(det) < 1e-18) return false;
    const f = 1 / det, sx = ox - P[a], sy = oy - P[a + 1], sz = oz - P[a + 2], u = f * (sx * hx + sy * hy + sz * hz); if (u < 0 || u > 1) return false;
    const qx = sy * e1z - sz * e1y, qy = sz * e1x - sx * e1z, qz = sx * e1y - sy * e1x, v = f * (dx * qx + dy * qy + dz * qz); if (v < 0 || u + v > 1) return false;
    const t = f * (e2x * qx + e2y * qy + e2z * qz); if (t < 0 || t > tmax) return false;
    out[0] = t; out[1] = u; out[2] = v; return true;
  }
  const _tmp = new Float64Array(3), _stack = new Int32Array(256);
  /**
   * Nearest triangle hit by the ray (origin o, direction d, 0 ≤ t ≤ tmax; d need not be unit, t is in units of d). Returns the triangle id or −1;
   * out = [t, u, v]. Ties in t go to the lower triangle id (so a brute-force search gives the same answer).
   */
  function intersect(B, ox, oy, oz, dx, dy, dz, tmax, out) {
    const tiny = 1e-30, ix = Math.abs(dx) < tiny ? 0 : 1 / dx, iy = Math.abs(dy) < tiny ? 0 : 1 / dy, iz = Math.abs(dz) < tiny ? 0 : 1 / dz;
    let best = tmax, bestTri = -1, sp = 1; const stack = B.depth < 120 ? _stack : new Int32Array(B.depth * 2 + 8); stack[0] = 0;
    while (sp > 0) {
      const n = stack[--sp];
      if (boxEntry(B, n, ox, oy, oz, ix, iy, iz, best) === Infinity) continue;
      if (B.left[n] < 0) {
        for (let i = B.start[n], e = i + B.count[n]; i < e; i++) {
          const tri = B.order[i];
          if (rayTriangle(B.P, B.idx, tri, ox, oy, oz, dx, dy, dz, best, _tmp)) { const t = _tmp[0]; if (t < best || (t === best && (bestTri < 0 || tri < bestTri))) { best = t; bestTri = tri; out[0] = t; out[1] = _tmp[1]; out[2] = _tmp[2]; } }
        }
      } else {
        const l = B.left[n], r = B.right[n], tl = boxEntry(B, l, ox, oy, oz, ix, iy, iz, best), tr = boxEntry(B, r, ox, oy, oz, ix, iy, iz, best);
        if (tl <= tr) { if (tr !== Infinity) stack[sp++] = r; if (tl !== Infinity) stack[sp++] = l; } else { if (tl !== Infinity) stack[sp++] = l; if (tr !== Infinity) stack[sp++] = r; }
      }
    }
    return bestTri;
  }

  // ---------------------------------------------------------------- UV rasterisation
  /**
   * Which low triangle owns each texel of a size × size picture. A texel belongs to a triangle when its centre is inside (edges count as inside);
   * when two triangles overlap the LATER one wins and the texel is counted in `overlap`. → { tri Int32 (−1 = none), b1, b2 Float32, covered, overlap, degenerate }
   */
  function rasterize(uv, idx, size) {
    const nt = idx.length / 3, tri = new Int32Array(size * size).fill(-1), b1 = new Float32Array(size * size), b2 = new Float32Array(size * size); let covered = 0, overlap = 0, degenerate = 0;
    const EPS = 1e-9;
    for (let t = 0; t < nt; t++) {
      const a = idx[t * 3], b = idx[t * 3 + 1], c = idx[t * 3 + 2], ax = uv[a * 2], ay = uv[a * 2 + 1], bx = uv[b * 2], by = uv[b * 2 + 1], cx = uv[c * 2], cy = uv[c * 2 + 1];
      const det = (bx - ax) * (cy - ay) - (cx - ax) * (by - ay); if (Math.abs(det) < 1e-14) { degenerate++; continue; }
      const x0 = Math.max(0, Math.floor(Math.min(ax, bx, cx) * size - 0.5 - 1)), x1 = Math.min(size - 1, Math.ceil(Math.max(ax, bx, cx) * size - 0.5 + 1)), y0 = Math.max(0, Math.floor(Math.min(ay, by, cy) * size - 0.5 - 1)), y1 = Math.min(size - 1, Math.ceil(Math.max(ay, by, cy) * size - 0.5 + 1));
      for (let y = y0; y <= y1; y++) {
        const py = (y + 0.5) / size;
        for (let x = x0; x <= x1; x++) {
          const px = (x + 0.5) / size, l1 = ((px - ax) * (cy - ay) - (cx - ax) * (py - ay)) / det, l2 = ((bx - ax) * (py - ay) - (px - ax) * (by - ay)) / det, l0 = 1 - l1 - l2;
          if (l0 < -EPS || l1 < -EPS || l2 < -EPS) continue;
          const o = y * size + x; if (tri[o] >= 0) overlap++; else covered++;
          tri[o] = t; b1[o] = l1; b2[o] = l2;
        }
      }
    }
    return { tri, b1, b2, covered, overlap, degenerate };
  }

  // ---------------------------------------------------------------- padding around the islands
  /**
   * Grows the picture outwards from the covered texels by `n` rings (8-neighbourhood): every empty texel next to filled ones takes the AVERAGE of their bytes
   * (each ring uses only the previous ring's values). rgba is changed in place; mask = 1 for texels that were written by the bake. Returns the number of texels filled.
   */
  function dilate(rgba, mask, size, n) {
    let filled = 0, cur = Uint8Array.from(mask);
    for (let r = 0; r < n; r++) {
      const next = Uint8Array.from(cur), add = [];
      for (let y = 0; y < size; y++) for (let x = 0; x < size; x++) {
        if (cur[y * size + x]) continue; let s0 = 0, s1 = 0, s2 = 0, c = 0;
        for (let dy = -1; dy <= 1; dy++) for (let dx = -1; dx <= 1; dx++) { if (!dx && !dy) continue; const xx = x + dx, yy = y + dy; if (xx < 0 || yy < 0 || xx >= size || yy >= size) continue; const o = yy * size + xx; if (cur[o]) { s0 += rgba[o * 4]; s1 += rgba[o * 4 + 1]; s2 += rgba[o * 4 + 2]; c++; } }
        if (c) add.push(y * size + x, Math.round(s0 / c), Math.round(s1 / c), Math.round(s2 / c));
      }
      if (!add.length) break;
      for (let i = 0; i < add.length; i += 4) { const o = add[i]; rgba[o * 4] = add[i + 1]; rgba[o * 4 + 1] = add[i + 2]; rgba[o * 4 + 2] = add[i + 3]; rgba[o * 4 + 3] = 255; next[o] = 1; filled++; }
      cur = next;
    }
    return filled;
  }

  // ---------------------------------------------------------------- the whole bake
  const tick = () => new Promise((r) => setTimeout(r, 0));
  /**
   * high / low: { pos, idx?, uv? } (the low one needs uv). opts: size, cagePct, distPct, dilate, directx, timeBudgetS (see DEFAULTS),
   *   shouldCancel() → true to stop, onProgress(0..1, phase), clock() (tests: a fake clock for the time budget), keepWorld (tests: also return the hit points and the per-texel numbers).
   * → { rgba (size×size×4, row 0 = v 0), size, stats, world? }  or throws Error("plain words") — "Cancelled" when stopped.
   */
  async function bake(high, low, opts) {
    const bad = checkInputs(high, low, opts, false); if (bad) throw new Error(bad);
    const s = withDefaults(opts), S = s.size, clock = (opts && typeof opts.clock === "function") ? opts.clock : now, t0 = clock(), budgetMs = s.timeBudgetS * 1000, cancelled = () => !!(opts && opts.shouldCancel && opts.shouldCancel()), prog = (f, ph) => { if (opts && opts.onProgress) opts.onProgress(f, ph); };
    const guard = (where) => { if (cancelled()) throw new Error("Cancelled"); if (clock() - t0 > budgetMs) throw new Error("The time budget of " + s.timeBudgetS + " s ran out while " + where + ". Nothing was made. Raise the budget, use a smaller texture, or use lighter meshes."); };
    const hidx = triIdx(high), lidx = triIdx(low), T = {};
    prog(0, "Building the search tree for the detailed part"); await tick();
    // size of the model = diagonal of the high part's box
    let mn = [Infinity, Infinity, Infinity], mx = [-Infinity, -Infinity, -Infinity]; for (let i = 0; i < high.pos.length; i += 3) for (let k = 0; k < 3; k++) { const v = high.pos[i + k]; if (v < mn[k]) mn[k] = v; if (v > mx[k]) mx[k] = v; }
    const diag = Math.hypot(mx[0] - mn[0], mx[1] - mn[1], mx[2] - mn[2]), cage = diag * s.cagePct / 100, dist = diag * s.distPct / 100, tmax = cage + dist;
    let t1 = now(); const B = buildBVH(high.pos, hidx); T.bvhMs = now() - t1; guard("building the search tree"); await tick();
    t1 = now(); const hn = smoothNormals(high.pos, hidx), ln = smoothNormals(low.pos, lidx), fr = tangentFrames(low.pos, lidx, low.uv, ln);
    const nt = lidx.length / 3, fn = new Float32Array(nt * 3);
    for (let t = 0; t < nt; t++) { const a = lidx[t * 3] * 3, b = lidx[t * 3 + 1] * 3, c = lidx[t * 3 + 2] * 3, ux = low.pos[b] - low.pos[a], uy = low.pos[b + 1] - low.pos[a + 1], uz = low.pos[b + 2] - low.pos[a + 2], vx = low.pos[c] - low.pos[a], vy = low.pos[c + 1] - low.pos[a + 1], vz = low.pos[c + 2] - low.pos[a + 2], X = uy * vz - uz * vy, Y = uz * vx - ux * vz, Z = ux * vy - uy * vx, L = Math.hypot(X, Y, Z) || 1; fn[t * 3] = X / L; fn[t * 3 + 1] = Y / L; fn[t * 3 + 2] = Z / L; }
    const Lw = { pos: low.pos, idx: lidx, nrm: ln, T: fr.T, B: fr.B, fn }; T.prepMs = now() - t1; guard("preparing the reduced part"); await tick();
    prog(0.02, "Finding the pixels of the UV map"); t1 = now(); const R = rasterize(low.uv, lidx, S); T.rasterMs = now() - t1; guard("laying out the UV map"); await tick();
    if (!R.covered) throw new Error("The UV map of the reduced part covers no pixel of a " + S + " × " + S + " picture (its triangles are too small or lie outside the picture).");
    const rgba = new Uint8ClampedArray(S * S * 4), mask = new Uint8Array(S * S);
    for (let i = 0; i < S * S; i++) { rgba[i * 4] = 128; rgba[i * 4 + 1] = 128; rgba[i * 4 + 2] = 255; rgba[i * 4 + 3] = 255; }
    const world = opts && opts.keepWorld ? { tri: R.tri, b1: R.b1, b2: R.b2, hitTri: new Int32Array(S * S).fill(-1), hitPos: new Float32Array(S * S * 3), hitNormal: new Float32Array(S * S * 3), cage, dist } : null;
    const f = new Float64Array(12), hit = new Float64Array(3); let hits = 0, back = 0, errSum = 0, tiltSum = 0, rays = 0, lastYield = now();
    t1 = now();
    for (let y = 0; y < S; y++) {
      for (let x = 0; x < S; x++) {
        const o = y * S + x, tri = R.tri[o]; if (tri < 0) continue;
        mask[o] = 1; rays++; texelFrame(Lw, tri, R.b1[o], R.b2[o], f);
        const ox = f[0] + f[3] * cage, oy = f[1] + f[4] * cage, oz = f[2] + f[5] * cage, h = intersect(B, ox, oy, oz, -f[3], -f[4], -f[5], tmax, hit);
        if (h < 0) continue;
        const ia = hidx[h * 3], ib = hidx[h * 3 + 1], ic = hidx[h * 3 + 2], u = hit[1], v = hit[2], w0 = 1 - u - v;
        let nx = w0 * hn[ia * 3] + u * hn[ib * 3] + v * hn[ic * 3], ny = w0 * hn[ia * 3 + 1] + u * hn[ib * 3 + 1] + v * hn[ic * 3 + 1], nz = w0 * hn[ia * 3 + 2] + u * hn[ib * 3 + 2] + v * hn[ic * 3 + 2], nl = Math.hypot(nx, ny, nz);
        if (!(nl > 1e-9)) { const P = B.P, a = ia * 3, b = ib * 3, c = ic * 3, ux = P[b] - P[a], uy = P[b + 1] - P[a + 1], uz = P[b + 2] - P[a + 2], vx = P[c] - P[a], vy = P[c + 1] - P[a + 1], vz = P[c + 2] - P[a + 2]; nx = uy * vz - uz * vy; ny = uz * vx - ux * vz; nz = ux * vy - uy * vx; nl = Math.hypot(nx, ny, nz); if (!(nl > 0)) continue; }
        nx /= nl; ny /= nl; nz /= nl;
        if (nx * f[3] + ny * f[4] + nz * f[5] < 0) back++;
        const tx = nx * f[6] + ny * f[7] + nz * f[8], ty = nx * f[9] + ny * f[10] + nz * f[11], tz = nx * f[3] + ny * f[4] + nz * f[5], e = encodeNormal(tx, ty, tz, s.directx);
        rgba[o * 4] = e[0]; rgba[o * 4 + 1] = e[1]; rgba[o * 4 + 2] = e[2]; hits++;
        // the colour written, read back the way a viewer reads it, against the exact normal: the rounding to 256 levels (+ nothing else)
        const d = decodeNormal(e[0], e[1], e[2], s.directx), dl = Math.hypot(d[0], d[1], d[2]) || 1, cs = Math.max(-1, Math.min(1, (d[0] * tx + d[1] * ty + d[2] * tz) / dl / Math.hypot(tx, ty, tz)));
        errSum += Math.acos(cs); tiltSum += Math.acos(Math.max(-1, Math.min(1, tz / Math.hypot(tx, ty, tz))));
        if (world) { world.hitTri[o] = h; world.hitNormal[o * 3] = nx; world.hitNormal[o * 3 + 1] = ny; world.hitNormal[o * 3 + 2] = nz; const P = B.P, a = ia * 3, b = ib * 3, c = ic * 3; for (let k = 0; k < 3; k++) world.hitPos[o * 3 + k] = w0 * P[a + k] + u * P[b + k] + v * P[c + k]; }
      }
      // between rows: stop when asked, stop when the time is up, show progress, let the page breathe
      guard("casting rays (row " + (y + 1) + " of " + S + ")");
      if (now() - lastYield > 25) { prog(0.05 + 0.9 * (y + 1) / S, "Casting rays: row " + (y + 1) + " of " + S); await tick(); lastYield = now(); guard("casting rays"); }
    }
    T.castMs = now() - t1; prog(0.97, "Padding the edges"); await tick();
    t1 = now(); const padded = dilate(rgba, mask, S, s.dilate); T.padMs = now() - t1; guard("padding the edges"); prog(1, "Done");
    const stats = {
      size: S, texels: S * S, coveredTexels: R.covered, hits, misses: rays - hits, hitPct: rays ? 100 * hits / rays : 0, backFacing: back,
      roundingErrorDeg: hits ? errSum / hits * 180 / Math.PI : 0, meanTiltDeg: hits ? tiltSum / hits * 180 / Math.PI : 0, paddedTexels: padded, overlapTexels: R.overlap, degenerateUvTriangles: R.degenerate,
      cageMm: cage, searchMm: dist, modelSizeMm: diag, highTriangles: hidx.length / 3, lowTriangles: nt, bvhNodes: B.nodes, bvhDepth: B.depth, ms: clock() - t0, phaseMs: T, directx: s.directx, dilate: s.dilate,
      notes: [],
    };
    if (hits && back / hits > 0.5) stats.notes.push("More than half of the hits face the opposite way to the reduced part. The two parts may be turned inside out relative to each other.");
    if (rays && stats.hitPct < 90) stats.notes.push("Only " + stats.hitPct.toFixed(1) + " % of the pixels found the detailed part. Try a larger search distance or cage offset, or check that the two parts sit in the same place.");
    if (R.overlap) stats.notes.push(fmt(R.overlap) + " pixels are used by more than one UV triangle (overlapping islands): the later triangle won. Unwrap the reduced part again for a clean result.");
    if (R.degenerate) stats.notes.push(fmt(R.degenerate) + " UV triangles have no area and were skipped.");
    return { rgba, size: S, stats, world };
  }

  // ---------------------------------------------------------------- the dialog (browser only)
  if (typeof window !== "undefined" && window.SyokMesh3DExt) {
    const BASE = "color:#E5E1F5;font-family:system-ui,sans-serif;font-size:13px;line-height:1.4;";
    const el = (tag, style, text) => { const e = document.createElement(tag); e.style.cssText = BASE + (style || ""); if (text !== undefined) e.textContent = text; return e; };
    const btn = (label, primary) => { const b = el("button", "padding:5px 12px;border-radius:7px;border:1px solid #3a3358;cursor:pointer;" + (primary ? "background:linear-gradient(135deg,#7C3AED,#6366F1);border-color:transparent;color:#fff;" : "background:#14101F;"), label); b.type = "button"; return b; };
    const inputCss = "background:#14101F;border:1px solid #3a3358;border-radius:6px;padding:3px 6px;";
    const safeName = (s) => String(s || "part").replace(/[^A-Za-z0-9._-]+/g, "_").slice(0, 40) || "part";

    function openDialog(api, ctx) {
      const a = ctx.needModel(); if (!a) return;
      if (document.getElementById("nbkDlg")) return;
      const model0 = a.S.hist && a.S.hist.model, names = model0 ? model0.parts.map((p) => p.name) : [];
      const back = el("div", "position:fixed;inset:0;z-index:10000;background:rgba(7,5,14,.72);display:flex;align-items:center;justify-content:center;"); back.id = "nbkDlg";
      const box = el("div", "background:#07050E;border:1px solid #2b2446;border-radius:12px;padding:14px 16px;width:min(520px,94vw);max-height:92vh;overflow:auto;box-shadow:0 12px 40px rgba(0,0,0,.6);"); box.setAttribute("role", "dialog"); box.setAttribute("aria-label", "Bake normal map");
      box.appendChild(el("div", "font-size:15px;font-weight:600;margin-bottom:4px;", "🗺 Bake normal map (detailed → reduced)"));
      box.appendChild(el("div", "color:#a79fc7;margin-bottom:8px;", "Paints a normal map for the reduced part that carries the small shapes of the detailed part, so the light shades the reduced part like the detailed one. Pick the detailed part and its reduced copy; they must sit in the same place."));
      const grid = el("div", "display:grid;grid-template-columns:auto 1fr;gap:5px 10px;align-items:center;margin:6px 0;"); box.appendChild(grid);
      const field = (label, id, make) => { const l = el("label", "", label); l.htmlFor = id; const i = make(); i.id = id; grid.append(l, i); return i; };
      const sel = (id, label, opts) => field(label, id, () => { const s2 = el("select", inputCss + "max-width:260px;"); for (const [v, t2] of opts) { const o = document.createElement("option"); o.value = v; o.textContent = t2; s2.appendChild(o); } return s2; });
      const num = (id, label, v, min, max, step) => field(label, id, () => { const i = el("input", inputCss + "width:90px;"); i.type = "number"; i.value = v; i.min = min; i.max = max; i.step = step; return i; });
      const tri = (p) => (p.idx ? p.idx.length : p.pos.length / 3) / 3;
      const partOpts = names.map((n) => { const p = model0.parts.find((x) => x.name === n); return [n, n + " (" + fmt(tri(p)) + " triangles" + (p.uv ? ", has UV" : ", no UV") + ")"]; });
      const hiSel = sel("nbkHigh", "Detailed (high) part:", partOpts), loSel = sel("nbkLow", "Reduced (low) part:", partOpts);
      const order = names.map((n) => [n, tri(model0.parts.find((x) => x.name === n))]).sort((x, y) => y[1] - x[1]);
      if (order.length >= 2) { hiSel.value = order[0][0]; loSel.value = order[order.length - 1][0]; }
      const szSel = sel("nbkSize", "Texture size (pixels):", LIMITS.SIZES.map((v) => [String(v), v + " × " + v])); szSel.value = String(DEFAULTS.size);
      const cageIn = num("nbkCage", "Cage offset (% of model size):", DEFAULTS.cagePct, 0, LIMITS.CAGE_PCT_MAX, 0.5), distIn = num("nbkDist", "Search distance (% of model size):", DEFAULTS.distPct, LIMITS.DIST_PCT_MIN, LIMITS.DIST_PCT_MAX, 0.5);
      const padIn = num("nbkPad", "Edge padding (pixels):", DEFAULTS.dilate, 0, LIMITS.DILATE_MAX, 1), timeIn = num("nbkTime", "Time budget (seconds):", DEFAULTS.timeBudgetS, LIMITS.TIME_MIN_S, LIMITS.TIME_MAX_S, 5);
      const grSel = sel("nbkGreen", "Green channel:", [["gl", "OpenGL (green = up)"], ["dx", "DirectX (green = down)"]]);
      box.appendChild(el("div", "color:#a79fc7;font-size:12px;margin:2px 0 6px;", "Each pixel sends a ray from the reduced surface, starting the cage offset outside it, inwards along its normal for the cage offset plus the search distance, and takes the normal of the detailed surface it meets first."));
      const pv = el("canvas", "display:none;border:1px solid #2b2446;border-radius:6px;margin:6px 0;max-width:192px;max-height:192px;image-rendering:pixelated;"); pv.id = "nbkPreview"; box.appendChild(pv);
      const bar = el("div", "display:none;height:6px;background:#14101F;border-radius:3px;margin:6px 0;overflow:hidden;"), fill = el("div", "height:6px;width:0;background:#7C3AED;"); fill.id = "nbkFill"; bar.appendChild(fill); box.appendChild(bar);
      const msg = el("div", "margin:6px 0;min-height:18px;white-space:pre-wrap;"); msg.id = "nbkMsg"; box.appendChild(msg);
      box.appendChild(el("div", "color:#a79fc7;font-size:12px;margin-top:4px;", "Limits: detailed part up to " + fmt(LIMITS.MAX_HIGH_TRIS) + " triangles, reduced part up to " + fmt(LIMITS.MAX_LOW_TRIS) + "; texture 256 to 2048. Checked before any work starts. Everything stays on this computer, nothing is uploaded."));
      box.appendChild(el("div", "color:#a79fc7;font-size:12px;margin-top:4px;", "“Use on this part” puts the map on the reduced part so you see it here and it goes into your downloads; it is one step you can undo. Baking itself changes the scene only when the reduced part has no UV map: then it is unwrapped with xatlas first, as one step you can undo."));
      const row = el("div", "display:flex;gap:8px;margin-top:10px;justify-content:flex-end;flex-wrap:wrap;"), go = btn("Bake", true), dl = btn("Download PNG"), use = btn("Use on this part", true), close = btn("Close"); use.id = "nbkUse"; use.style.display = "none";
      go.id = "nbkGo"; dl.id = "nbkDownload"; close.id = "nbkClose"; dl.style.display = "none"; row.append(use, dl, go, close); box.appendChild(row); back.appendChild(box); document.body.appendChild(back);
      let busy = false, cancel = false, closed = false, result = null, lowName = "", bakedUv = null;
      const setMsg = (t2, bad) => { msg.textContent = t2; msg.style.color = bad ? "#fca5a5" : "#E5E1F5"; };
      const shut = () => { if (busy) { cancel = true; closed = true; } closed = true; document.removeEventListener("keydown", onKey, true); back.remove(); };
      const onKey = (e) => { if (e.key === "Escape") { e.stopPropagation(); shut(); } };
      document.addEventListener("keydown", onKey, true); close.addEventListener("click", shut); back.addEventListener("mousedown", (e) => { if (e.target === back) shut(); });
      for (const i of [hiSel, loSel, szSel, cageIn, distIn, padIn, timeIn, grSel]) i.addEventListener("input", () => { if (busy) return; result = null; dl.style.display = use.style.display = "none"; });
      const read = () => ({ size: +szSel.value, cagePct: +cageIn.value, distPct: +distIn.value, dilate: +padIn.value, timeBudgetS: +timeIn.value, directx: grSel.value === "dx" });
      const describe = (s) => {
        const L2 = ["Hit " + s.hitPct.toFixed(1) + " % of the " + fmt(s.coveredTexels) + " pixels on the UV map (" + fmt(s.hits) + " found the detailed surface, " + fmt(s.misses) + " got flat (128, 128, 255)).",
          "Average tilt of the normals: " + s.meanTiltDeg.toFixed(1) + "° from flat. Rounding of the pixel colours: " + s.roundingErrorDeg.toFixed(2) + "° on average (this is only the rounding to 256 levels; the shape itself is the detailed part's own normal).",
          "Cage " + s.cageMm.toFixed(2) + " mm out, search " + s.searchMm.toFixed(2) + " mm in; padding " + s.dilate + " px (" + fmt(s.paddedTexels) + " pixels filled). " + (s.directx ? "DirectX" : "OpenGL") + " green.",
          "Triangles: " + fmt(s.highTriangles) + " detailed, " + fmt(s.lowTriangles) + " reduced. Time: " + (s.ms / 1000).toFixed(1) + " s."];
        for (const n of s.notes) L2.push(n);
        return L2.join("\n");
      };
      const drawPreview = (r) => { pv.style.display = "block"; pv.width = pv.height = r.size; pv.getContext("2d").putImageData(new ImageData(new Uint8ClampedArray(r.rgba), r.size, r.size), 0, 0); };
      const partNow = (n) => { const m = a.S.hist && a.S.hist.model; return m ? m.parts.find((p) => p.name === n) : null; };
      go.addEventListener("click", async () => {
        if (busy) { cancel = true; setMsg("Cancelling…"); return; }
        const hn2 = hiSel.value, ln2 = loSel.value; if (!hn2 || !ln2 || !names.length) { setMsg("This model has no parts to bake between.", true); return; }
        if (hn2 === ln2) { setMsg("Choose two different parts: the detailed one and its reduced copy.", true); return; }
        const hp = partNow(hn2), lp = partNow(ln2); if (!hp || !lp) { setMsg("A chosen part is gone. Close this window and open it again.", true); return; }
        const s = read(), why = checkInputs(hp, lp, s, true); if (why) { setMsg(why, true); return; }
        const Xa = window.SyokMesh3DXatlas;
        if (!lp.uv && (!Xa || !Xa.runXatlas)) { setMsg("The reduced part has no UV map and the unwrapper is not available here.", true); return; }
        if (!lp.uv && lp.pos.length / 3 > LIMITS.XATLAS_MAX_POINTS) { setMsg("The reduced part has no UV map and has more than " + fmt(LIMITS.XATLAS_MAX_POINTS) + " points, which is more than the unwrapper takes. Reduce it more first.", true); return; }
        busy = true; cancel = false; result = null; dl.style.display = use.style.display = "none"; go.textContent = "Cancel"; close.disabled = true; bar.style.display = "block"; fill.style.width = "0"; setMsg("Starting…");
        let msgDone = null;
        try {
          let low = lp;
          if (!lp.uv) {
            setMsg("The reduced part has no UV map. Unwrapping “" + ln2 + "” with xatlas on this computer first…"); await new Promise((r) => setTimeout(r, 30));
            const idx0 = triIdx(lp), res = await Xa.runXatlas(lp.pos, idx0); if (closed) return;
            const ok = ctx.run([Object.assign({ op: "uv_apply", target: { part: ln2 }, vertsIn: lp.pos.length / 3, trisIn: idx0.length / 3, size: 1024 }, Xa.encode(res))], "Unwrapped “" + ln2 + "” with xatlas so a normal map can be baked onto it.");
            if (!ok) { setMsg("Nothing was changed. The reason is shown in the message bar above; the reduced part could not be unwrapped.", true); return; }
            low = partNow(ln2); if (!low || !low.uv) { setMsg("The unwrap did not leave a UV map on the reduced part.", true); return; }
          }
          const hi = partNow(hn2); lowName = ln2;
          const r = await bake(hi, low, Object.assign({}, s, { shouldCancel: () => cancel || closed, onProgress: (f, ph) => { fill.style.width = Math.round(f * 100) + "%"; if (!closed) msg.textContent = ph + "…"; } }));
          if (closed) return;
          result = r; bakedUv = low.uv; drawPreview(r); msgDone = describe(r.stats); setMsg(msgDone); dl.style.display = use.style.display = "";
          if (!lp.uv) msg.textContent += "\nThe reduced part was unwrapped first; Undo (Ctrl+Z) removes that unwrap again.";
        } catch (e) { if (!closed) setMsg(e.message === "Cancelled" ? "Cancelled. Nothing was made." : "Could not bake: " + e.message, e.message !== "Cancelled"); }
        busy = false; if (!closed) { go.textContent = "Bake"; close.disabled = false; bar.style.display = "none"; }
      });
      use.addEventListener("click", async () => {
        if (!result || busy) return; const M = root.SyokMesh3DMaps, p = partNow(lowName); if (!M || !M.useOnPart) { setMsg("The layer tools are not loaded. Reload the page.", true); return; }
        if (!p || p.uv !== bakedUv) { setMsg("“" + lowName + "” was changed after this map was baked, so it no longer fits. Bake again.", true); return; }
        const why = await M.useOnPart(a, ctx.run, lowName, result.stats.directx ? "normaldx" : "normal", { rgba: result.rgba, w: result.size, h: result.size }); if (closed) return;
        setMsg(why || "On “" + lowName + "” now. Undo (Ctrl+Z) takes it off; its strength is in the Look tab. Hide or move the detailed part to see it.", !!why);
      });
      dl.addEventListener("click", () => {
        if (!result) return;
        const c = document.createElement("canvas"); c.width = c.height = result.size; c.getContext("2d").putImageData(new ImageData(new Uint8ClampedArray(result.rgba), result.size, result.size), 0, 0);
        { const pic = root.SyokMesh3DMaps.readUrl(c.toDataURL("image/png")), b = pic && new Blob([pic.bytes], { type: "image/png" }); // (not canvas.toBlob: a busy page can keep that waiting for 15 seconds)
          if (!b) { setMsg("The picture could not be made into a PNG.", true); return; } const u = URL.createObjectURL(b), l = document.createElement("a"); l.href = u; l.download = safeName(lowName) + "-normal-" + result.size + (result.stats.directx ? "-dx" : "-gl") + ".png"; document.body.appendChild(l); l.click(); l.remove(); setTimeout(() => URL.revokeObjectURL(u), 4000); }
      });
      if (names.length < 2) setMsg("This model has only " + names.length + " part. Baking needs two: the detailed part and a reduced copy of it (make one with “📉 Reduce triangles…” on a copy).", true);
      else setMsg("Choose the two parts and press Bake.");
    }
    window.SyokMesh3DExt.add({ id: "normal-bake", menu: "Tools", label: "🗺 Bake normal map (detailed → reduced)…", run: openDialog });
  }

  const api = { settingsProblem, withDefaults, meshProblem, checkInputs, smoothNormals, tangentFrames, texelFrame, encodeNormal, decodeNormal, buildBVH, intersect, rayTriangle, rasterize, dilate, bake, LIMITS, DEFAULTS };
  if (typeof module !== "undefined" && module.exports) module.exports = api;
  root.SyokMesh3DNormalBake = Object.assign(root.SyokMesh3DNormalBake || {}, api);
})(typeof window !== "undefined" ? window : globalThis);
