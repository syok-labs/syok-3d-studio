/*
 * Syok AI — 🧊 3D Studio: "📉 Reduce triangles…" (simplify a very heavy mesh, e.g. an AI-generated model).
 * Pure maths first (runs in Node for the tests), then the replayable edit op `reduce_mesh`, then the dialog (browser only).
 *
 *   cleanMesh(pos, idx, {tol})      weld points by position (default 1e-4 mm), drop collapsed / zero-area / duplicate triangles and unused points
 *   decimate(pos, idx, {target, keepBorder, sharpAngle, onProgress})
 *                                   quadric-error edge collapse (the idea from Garland & Heckbert, "Surface Simplification Using Quadric
 *                                   Error Metrics", 1997), written from scratch: a binary heap with lazy invalidation, a link test so the
 *                                   surface stays manifold, a normal test so no triangle flips, extra penalty planes along open borders and
 *                                   along creases so outlines and sharp edges stay where they are
 *   decimateAsync(...)              the same, in ~30 ms slices so the page stays alive, with progress and cancel
 *   shapeError(origPos, origIdx, newPos, newIdx)
 *                                   how far the new surface is from the old one (both directions, in mm and in % of the size) and the volume change
 *
 * Units are millimetres, y up (like the rest of the studio). Same input → same output (nothing random anywhere).
 * Written clean-room from the general literature; no third-party mesh code was looked at or copied.
 */
(function (root) {
  "use strict";
  const C = root.SyokMesh3DCore || (typeof require !== "undefined" ? require("./mesh3d-core.js") : null);
  const now = () => (typeof performance !== "undefined" && performance.now ? performance.now() : Date.now());
  const triIdx = (p) => p.idx || Uint32Array.from({ length: p.pos.length / 3 }, (_, i) => i);

  // ------------------------------------------------------------------ 1. cleanMesh
  /**
   * Weld points that are within `tol` mm of each other (hashed grid, cell = 2·tol so only 8 cells are looked at), then drop triangles
   * with a repeated corner, triangles with (nearly) no area, and repeated triangles (same three points), then drop points nobody uses.
   * → { pos, idx, vmap (old point → new point, −1 when dropped), stats }
   */
  function cleanMesh(pos, idx, opt) {
    const tol = opt && opt.tol > 0 ? opt.tol : 1e-4, nv = (pos.length / 3) | 0, nt = (idx.length / 3) | 0, cell = 2 * tol, inv = 1 / cell, t2 = tol * tol;
    let cap = 16; while (cap < nv * 2) cap <<= 1; const mask = cap - 1;
    const table = new Int32Array(cap).fill(-1), rep = new Int32Array(nv), rc = new Int32Array(nv * 3), map = new Int32Array(nv); let nr = 0;
    const hsh = (x, y, z) => { let h = Math.imul(x, 73856093) ^ Math.imul(y, 19349663) ^ Math.imul(z, 83492791); h ^= h >>> 15; h = Math.imul(h, 0x2c1b3c6d); h ^= h >>> 12; return h & mask; };
    for (let i = 0; i < nv; i++) {
      const x = pos[i * 3], y = pos[i * 3 + 1], z = pos[i * 3 + 2], fx = x * inv, fy = y * inv, fz = z * inv, cx = Math.floor(fx), cy = Math.floor(fy), cz = Math.floor(fz);
      const ox = fx - cx < 0.5 ? -1 : 1, oy = fy - cy < 0.5 ? -1 : 1, oz = fz - cz < 0.5 ? -1 : 1; let found = -1;
      for (let k = 0; k < 8 && found < 0; k++) {
        const qx = cx + ((k & 1) ? ox : 0), qy = cy + ((k & 2) ? oy : 0), qz = cz + ((k & 4) ? oz : 0);
        for (let h = hsh(qx, qy, qz), r = table[h]; r !== -1; h = (h + 1) & mask, r = table[h]) {
          if (rc[r * 3] !== qx || rc[r * 3 + 1] !== qy || rc[r * 3 + 2] !== qz) continue;
          const o = rep[r] * 3, dx = pos[o] - x, dy = pos[o + 1] - y, dz = pos[o + 2] - z;
          if (dx * dx + dy * dy + dz * dz <= t2) { found = r; break; }
        }
      }
      if (found < 0) { found = nr++; rep[found] = i; rc[found * 3] = cx; rc[found * 3 + 1] = cy; rc[found * 3 + 2] = cz; let h = hsh(cx, cy, cz); while (table[h] !== -1) h = (h + 1) & mask; table[h] = found; }
      map[i] = found;
    }
    // triangles: drop repeated corners, zero area, repeated triangles
    let tcap = 16; while (tcap < nt * 2) tcap <<= 1; const tmask = tcap - 1, tt = new Int32Array(tcap).fill(-1), keep = new Int32Array(nt * 3); let nk = 0, degenerate = 0, flat = 0, duplicate = 0;
    const P = (r, k) => pos[rep[r] * 3 + k];
    for (let t = 0; t < nt; t++) {
      const a = map[idx[t * 3]], b = map[idx[t * 3 + 1]], c = map[idx[t * 3 + 2]];
      if (a === b || b === c || a === c) { degenerate++; continue; }
      const e1x = P(b, 0) - P(a, 0), e1y = P(b, 1) - P(a, 1), e1z = P(b, 2) - P(a, 2), e2x = P(c, 0) - P(a, 0), e2y = P(c, 1) - P(a, 1), e2z = P(c, 2) - P(a, 2);
      const nx = e1y * e2z - e1z * e2y, ny = e1z * e2x - e1x * e2z, nz = e1x * e2y - e1y * e2x, cr = Math.sqrt(nx * nx + ny * ny + nz * nz);
      const e3x = e2x - e1x, e3y = e2y - e1y, e3z = e2z - e1z, L2 = Math.max(e1x * e1x + e1y * e1y + e1z * e1z, e2x * e2x + e2y * e2y + e2z * e2z, e3x * e3x + e3y * e3y + e3z * e3z);
      if (cr <= 1e-9 * Math.max(L2, t2)) { flat++; continue; }
      let s0 = a, s1 = b, s2 = c, w; if (s0 > s1) { w = s0; s0 = s1; s1 = w; } if (s1 > s2) { w = s1; s1 = s2; s2 = w; } if (s0 > s1) { w = s0; s0 = s1; s1 = w; }
      let h = (Math.imul(s0, 73856093) ^ Math.imul(s1, 19349663) ^ Math.imul(s2, 83492791)) >>> 0; h = (h ^ (h >>> 15)) & tmask; let dup = false;
      for (let q = tt[h]; q !== -1; h = (h + 1) & tmask, q = tt[h]) { const o = q * 3; let a0 = keep[o], a1 = keep[o + 1], a2 = keep[o + 2], v; if (a0 > a1) { v = a0; a0 = a1; a1 = v; } if (a1 > a2) { v = a1; a1 = a2; a2 = v; } if (a0 > a1) { v = a0; a0 = a1; a1 = v; } if (a0 === s0 && a1 === s1 && a2 === s2) { dup = true; break; } }
      if (dup) { duplicate++; continue; }
      keep[nk * 3] = a; keep[nk * 3 + 1] = b; keep[nk * 3 + 2] = c; tt[h] = nk; nk++;
    }
    const used = new Uint8Array(nr); for (let i = 0; i < nk * 3; i++) used[keep[i]] = 1;
    const newId = new Int32Array(nr).fill(-1); let nu = 0; for (let r = 0; r < nr; r++) if (used[r]) newId[r] = nu++;
    const np = new Float32Array(nu * 3); for (let r = 0; r < nr; r++) if (used[r]) { const o = newId[r] * 3, s = rep[r] * 3; np[o] = pos[s]; np[o + 1] = pos[s + 1]; np[o + 2] = pos[s + 2]; }
    const ni = new Uint32Array(nk * 3); for (let i = 0; i < nk * 3; i++) ni[i] = newId[keep[i]];
    const vmap = new Int32Array(nv); for (let i = 0; i < nv; i++) vmap[i] = newId[map[i]];
    return { pos: np, idx: ni, vmap, stats: { verticesIn: nv, verticesOut: nu, trianglesIn: nt, trianglesOut: nk, welded: nv - nr, degenerate, zeroArea: flat, duplicate, unused: nr - nu } };
  }

  // ------------------------------------------------------------------ 2. decimate (quadric error edge collapse)
  const PENALTY = 100; // weight of the "stay on the border / crease" planes, relative to ordinary face planes (which are weighted by their area)
  const FLIP_COS = 0.2; // a triangle may turn by up to ~78° in one collapse; more is refused
  /**
   * A collapse engine you can run in slices: const d = createDecimator(pos, idx, opts); while (!d.step(30)); const out = d.result().
   * Expects welded points (see cleanMesh); an edge shared by one triangle is a border, shared by 3+ is non-manifold (left untouched).
   */
  function createDecimator(pos0, idx0, o) {
    o = o || {};
    const nv = (pos0.length / 3) | 0, nt0 = (idx0.length / 3) | 0, keepBorder = o.keepBorder !== false;
    const sharpDeg = typeof o.sharpAngle === "number" ? o.sharpAngle : 40, cosSharp = sharpDeg > 0 ? Math.cos((sharpDeg * Math.PI) / 180) : -2;
    const P = new Float64Array(nv * 3); for (let i = 0; i < P.length; i++) P[i] = pos0[i];
    const T = new Int32Array(nt0 * 3), alive = new Uint8Array(nt0); let aliveTris = 0;
    for (let t = 0; t < nt0; t++) { const a = idx0[t * 3], b = idx0[t * 3 + 1], c = idx0[t * 3 + 2]; T[t * 3] = a; T[t * 3 + 1] = b; T[t * 3 + 2] = c; if (a !== b && b !== c && a !== c && a < nv && b < nv && c < nv) { alive[t] = 1; aliveTris++; } }
    const startTris = aliveTris, target = Math.max(1, Math.floor(o.target === undefined ? startTris : o.target));
    const Q = new Float64Array(nv * 10), N = new Float64Array(nt0 * 3);
    const addPlane = (v, a, b, c, d, w) => { const q = v * 10; Q[q] += w * a * a; Q[q + 1] += w * a * b; Q[q + 2] += w * a * c; Q[q + 3] += w * a * d; Q[q + 4] += w * b * b; Q[q + 5] += w * b * c; Q[q + 6] += w * b * d; Q[q + 7] += w * c * c; Q[q + 8] += w * c * d; Q[q + 9] += w * d * d; };
    for (let t = 0; t < nt0; t++) {
      if (!alive[t]) continue; const a = T[t * 3] * 3, b = T[t * 3 + 1] * 3, c = T[t * 3 + 2] * 3;
      const e1x = P[b] - P[a], e1y = P[b + 1] - P[a + 1], e1z = P[b + 2] - P[a + 2], e2x = P[c] - P[a], e2y = P[c + 1] - P[a + 1], e2z = P[c + 2] - P[a + 2];
      let nx = e1y * e2z - e1z * e2y, ny = e1z * e2x - e1x * e2z, nz = e1x * e2y - e1y * e2x; const l = Math.sqrt(nx * nx + ny * ny + nz * nz);
      if (l < 1e-30) continue; nx /= l; ny /= l; nz /= l; N[t * 3] = nx; N[t * 3 + 1] = ny; N[t * 3 + 2] = nz;
      const d = -(nx * P[a] + ny * P[a + 1] + nz * P[a + 2]), w = l / 2; for (let k = 0; k < 3; k++) addPlane(T[t * 3 + k], nx, ny, nz, d, w);
    }
    // edge table (open addressing): every edge once, with the (up to two) triangles on it
    let ecap = 16; while (ecap < aliveTris * 6) ecap <<= 1; const emask = ecap - 1, EA = new Int32Array(ecap).fill(-1), EB = new Int32Array(ecap), E1 = new Int32Array(ecap), E2 = new Int32Array(ecap);
    for (let t = 0; t < nt0; t++) {
      if (!alive[t]) continue;
      for (let k = 0; k < 3; k++) {
        let a = T[t * 3 + k], b = T[t * 3 + (k + 1) % 3]; if (a > b) { const x = a; a = b; b = x; }
        let h = (Math.imul(a, 73856093) ^ Math.imul(b, 19349663)) >>> 0; h = (h ^ (h >>> 15)) & emask;
        while (EA[h] !== -1 && !(EA[h] === a && EB[h] === b)) h = (h + 1) & emask;
        if (EA[h] === -1) { EA[h] = a; EB[h] = b; E1[h] = t; E2[h] = -1; } else if (E2[h] === -1) E2[h] = t; else E2[h] = -2;
      }
    }
    const border = new Uint8Array(nv), lock = new Uint8Array(nv); let nBorder = 0, nNonManifold = 0;
    const penalty = (a, b, t) => { // a plane through edge a-b standing square on triangle t: moving off the edge costs a lot
      const ax = P[a * 3], ay = P[a * 3 + 1], az = P[a * 3 + 2], ex = P[b * 3] - ax, ey = P[b * 3 + 1] - ay, ez = P[b * 3 + 2] - az, L = Math.sqrt(ex * ex + ey * ey + ez * ez); if (L < 1e-30) return;
      const nx = N[t * 3], ny = N[t * 3 + 1], nz = N[t * 3 + 2]; let px = (ey * nz - ez * ny) / L, py = (ez * nx - ex * nz) / L, pz = (ex * ny - ey * nx) / L; const pl = Math.sqrt(px * px + py * py + pz * pz); if (pl < 1e-12) return; px /= pl; py /= pl; pz /= pl;
      const d = -(px * ax + py * ay + pz * az), w = L * L * PENALTY; addPlane(a, px, py, pz, d, w); addPlane(b, px, py, pz, d, w);
    };
    for (let h = 0; h < ecap; h++) {
      if (EA[h] === -1) continue; const a = EA[h], b = EB[h];
      if (E2[h] === -1) { border[a] = border[b] = 1; nBorder++; if (keepBorder) penalty(a, b, E1[h]); }
      else if (E2[h] === -2) { lock[a] = lock[b] = 1; nNonManifold++; }
      else { const t1 = E1[h], t2 = E2[h]; if (N[t1 * 3] * N[t2 * 3] + N[t1 * 3 + 1] * N[t2 * 3 + 1] + N[t1 * 3 + 2] * N[t2 * 3 + 2] < cosSharp) { penalty(a, b, t1); penalty(a, b, t2); } }
    }
    const minTris = nBorder === 0 && nNonManifold === 0 ? 4 : 1;
    // corners of triangles listed per point (linked lists; a corner is tri*3+k; dead ones are skipped and unlinked when met)
    const vHead = new Int32Array(nv).fill(-1), cNext = new Int32Array(nt0 * 3).fill(-1);
    for (let t = nt0 - 1; t >= 0; t--) { if (!alive[t]) continue; for (let k = 0; k < 3; k++) { const c = t * 3 + k, v = T[c]; cNext[c] = vHead[v]; vHead[v] = c; } }
    const ver = new Int32Array(nv), vAlive = new Uint8Array(nv).fill(1), mark = new Int32Array(nv), mark2 = new Int32Array(nv); let stamp = 0;
    // heap with lazy invalidation: entries carry the versions of both points; a changed point makes its old entries stale
    let hn = 0, hcap = 1 << 16, hC = new Float64Array(hcap), hA = new Int32Array(hcap), hB = new Int32Array(hcap), hVA = new Int32Array(hcap), hVB = new Int32Array(hcap);
    function hpush(cost, a, b, va, vb) {
      if (hn === hcap) { hcap *= 2; const g = (A, T2) => { const n = new T2(hcap); n.set(A); return n; }; hC = g(hC, Float64Array); hA = g(hA, Int32Array); hB = g(hB, Int32Array); hVA = g(hVA, Int32Array); hVB = g(hVB, Int32Array); }
      let i = hn++;
      while (i > 0) { const p = (i - 1) >> 1; if (hC[p] <= cost) break; hC[i] = hC[p]; hA[i] = hA[p]; hB[i] = hB[p]; hVA[i] = hVA[p]; hVB[i] = hVB[p]; i = p; }
      hC[i] = cost; hA[i] = a; hB[i] = b; hVA[i] = va; hVB[i] = vb;
    }
    let pa = 0, pb = 0, pva = 0, pvb = 0;
    function hpop() {
      pa = hA[0]; pb = hB[0]; pva = hVA[0]; pvb = hVB[0]; hn--;
      if (hn > 0) {
        const c = hC[hn], a = hA[hn], b = hB[hn], va = hVA[hn], vb = hVB[hn]; let i = 0;
        for (;;) { let ch = 2 * i + 1; if (ch >= hn) break; if (ch + 1 < hn && hC[ch + 1] < hC[ch]) ch++; if (hC[ch] >= c) break; hC[i] = hC[ch]; hA[i] = hA[ch]; hB[i] = hB[ch]; hVA[i] = hVA[ch]; hVB[i] = hVB[ch]; i = ch; }
        hC[i] = c; hA[i] = a; hB[i] = b; hVA[i] = va; hVB[i] = vb;
      }
    }
    // cost + best position of collapsing a-b (written to ecost/ex/ey/ez)
    const S = new Float64Array(10); let ecost = 0, ex = 0, ey = 0, ez = 0;
    const errAt = (x, y, z) => S[0] * x * x + S[4] * y * y + S[7] * z * z + 2 * (S[1] * x * y + S[2] * x * z + S[5] * y * z + S[3] * x + S[6] * y + S[8] * z) + S[9];
    function evalEdge(a, b) {
      for (let i = 0; i < 10; i++) S[i] = Q[a * 10 + i] + Q[b * 10 + i];
      const ax = P[a * 3], ay = P[a * 3 + 1], az = P[a * 3 + 2], bx = P[b * 3], by = P[b * 3 + 1], bz = P[b * 3 + 2], mx = (ax + bx) / 2, my = (ay + by) / 2, mz = (az + bz) / 2;
      const L2 = (ax - bx) * (ax - bx) + (ay - by) * (ay - by) + (az - bz) * (az - bz);
      const a00 = S[0], a01 = S[1], a02 = S[2], a11 = S[4], a12 = S[5], a22 = S[7];
      const c00 = a11 * a22 - a12 * a12, c01 = a02 * a12 - a01 * a22, c02 = a01 * a12 - a02 * a11, det = a00 * c00 + a01 * c01 + a02 * c02, tr = a00 + a11 + a22;
      let ok = false, x = 0, y = 0, z = 0;
      if (Math.abs(det) > 1e-9 * tr * tr * tr) { // solve A·p = −b
        const c11 = a00 * a22 - a02 * a02, c12 = a01 * a02 - a00 * a12, c22 = a00 * a11 - a01 * a01, r0 = -S[3], r1 = -S[6], r2 = -S[8];
        x = (c00 * r0 + c01 * r1 + c02 * r2) / det; y = (c01 * r0 + c11 * r1 + c12 * r2) / det; z = (c02 * r0 + c12 * r1 + c22 * r2) / det;
        const dx = x - mx, dy = y - my, dz = z - mz; ok = dx * dx + dy * dy + dz * dz <= 2.25 * L2 + 1e-30; // never fly further than 1.5 edge lengths from the edge
      }
      if (ok) { ex = x; ey = y; ez = z; ecost = errAt(x, y, z); }
      else { // flat or odd neighbourhood: the better of the two ends and the middle
        const ca = errAt(ax, ay, az), cb = errAt(bx, by, bz), cm = errAt(mx, my, mz);
        if (cm <= ca && cm <= cb) { ex = mx; ey = my; ez = mz; ecost = cm; } else if (ca <= cb) { ex = ax; ey = ay; ez = az; ecost = ca; } else { ex = bx; ey = by; ez = bz; ecost = cb; }
      }
      if (ecost < 0) ecost = 0; ecost += 1e-7 * L2 * L2; // tiny length term: breaks ties towards short edges (even results on flat areas)
    }
    function pushEdge(a, b) { if (lock[a] || lock[b]) return; evalEdge(a, b); hpush(ecost, a, b, ver[a], ver[b]); }
    for (let h = 0; h < ecap; h++) if (EA[h] !== -1) pushEdge(EA[h], EB[h]);
    // is collapsing a-b legal? the two points must share exactly the points opposite the edge (keeps the surface manifold), and two border points may only join along a border edge
    function topoOK(a, b) {
      stamp++; for (let c = vHead[a], prev = -1; c !== -1; ) { const nx = cNext[c], t = (c / 3) | 0; if (!alive[t] || T[c] !== a) { if (prev === -1) vHead[a] = nx; else cNext[prev] = nx; } else { prev = c; for (let k = 0; k < 3; k++) { const w = T[t * 3 + k]; if (w !== a) mark[w] = stamp; } } c = nx; }
      let shared = 0, common = 0;
      for (let c = vHead[b], prev = -1; c !== -1; ) {
        const nx = cNext[c], t = (c / 3) | 0;
        if (!alive[t] || T[c] !== b) { if (prev === -1) vHead[b] = nx; else cNext[prev] = nx; }
        else { prev = c; const i0 = T[t * 3], i1 = T[t * 3 + 1], i2 = T[t * 3 + 2]; if (i0 === a || i1 === a || i2 === a) shared++; for (let k = 0; k < 3; k++) { const w = T[t * 3 + k]; if (w !== a && w !== b && mark[w] === stamp && mark2[w] !== stamp) { mark2[w] = stamp; common++; } } }
        c = nx;
      }
      if (shared < 1 || shared > 2 || common !== shared) return false;
      if (aliveTris - shared < minTris) return false; // never shrink a closed solid below a tetrahedron
      return !(border[a] && border[b] && shared === 2);
    }
    // would moving both points to (x,y,z) turn a surviving triangle over, or squash it flat?
    function flipOK(a, b, x, y, z) {
      for (let pass = 0; pass < 2; pass++) {
        const w = pass ? b : a, other = pass ? a : b;
        for (let c = vHead[w]; c !== -1; c = cNext[c]) {
          const t = (c / 3) | 0; if (!alive[t] || T[c] !== w) continue;
          const i0 = T[t * 3], i1 = T[t * 3 + 1], i2 = T[t * 3 + 2]; if (i0 === other || i1 === other || i2 === other) continue;
          const ax = P[i0 * 3], ay = P[i0 * 3 + 1], az = P[i0 * 3 + 2], bx = P[i1 * 3], by = P[i1 * 3 + 1], bz = P[i1 * 3 + 2], cx = P[i2 * 3], cy = P[i2 * 3 + 1], cz = P[i2 * 3 + 2];
          const ox = (by - ay) * (cz - az) - (bz - az) * (cy - ay), oy = (bz - az) * (cx - ax) - (bx - ax) * (cz - az), oz = (bx - ax) * (cy - ay) - (by - ay) * (cx - ax);
          const lo = Math.sqrt(ox * ox + oy * oy + oz * oz); if (lo < 1e-30) continue;
          let nx = ax, ny = ay, nz = az, mx = bx, my = by, mz = bz, kx = cx, ky = cy, kz = cz;
          if (i0 === w) { nx = x; ny = y; nz = z; } else if (i1 === w) { mx = x; my = y; mz = z; } else { kx = x; ky = y; kz = z; }
          const px = (my - ny) * (kz - nz) - (mz - nz) * (ky - ny), py = (mz - nz) * (kx - nx) - (mx - nx) * (kz - nz), pz = (mx - nx) * (ky - ny) - (my - ny) * (kx - nx);
          const ln = Math.sqrt(px * px + py * py + pz * pz); if (ln < 1e-9 * lo) return false;
          if (ox * px + oy * py + oz * pz < FLIP_COS * lo * ln) return false;
        }
      }
      return true;
    }
    let collapses = 0, rejected = 0, startedAt = now();
    /** Run for about `ms` milliseconds. → true when finished (target reached, or nothing more can be collapsed). */
    function step(ms) {
      const t0 = now(); let n = 0;
      while (aliveTris > target && hn > 0) {
        if ((++n & 127) === 0 && now() - t0 > ms) return false;
        hpop(); const a = pa, b = pb;
        if (!vAlive[a] || !vAlive[b] || ver[a] !== pva || ver[b] !== pvb) continue;
        if (!topoOK(a, b)) { rejected++; continue; }
        evalEdge(a, b); const x = ex, y = ey, z = ez;
        if (!flipOK(a, b, x, y, z)) { rejected++; continue; }
        // collapse: b joins a, at (x,y,z)
        let removed = 0;
        for (let c = vHead[b]; c !== -1; ) {
          const nx = cNext[c], t = (c / 3) | 0;
          if (alive[t] && T[c] === b) {
            if (T[t * 3] === a || T[t * 3 + 1] === a || T[t * 3 + 2] === a) { alive[t] = 0; removed++; } else { T[c] = a; cNext[c] = vHead[a]; vHead[a] = c; }
          }
          c = nx;
        }
        aliveTris -= removed; collapses++;
        P[a * 3] = x; P[a * 3 + 1] = y; P[a * 3 + 2] = z; for (let i = 0; i < 10; i++) Q[a * 10 + i] += Q[b * 10 + i];
        if (border[b]) border[a] = 1; vAlive[b] = 0; ver[b] = -1; ver[a]++;
        stamp++;
        for (let c = vHead[a], prev = -1; c !== -1; ) {
          const nx = cNext[c], t = (c / 3) | 0;
          if (!alive[t] || T[c] !== a) { if (prev === -1) vHead[a] = nx; else cNext[prev] = nx; }
          else { prev = c; for (let k = 0; k < 3; k++) { const w = T[t * 3 + k]; if (w !== a && mark2[w] !== stamp) { mark2[w] = stamp; pushEdge(a, w); } } }
          c = nx;
        }
        if (aliveTris <= minTris) return true;
      }
      return true;
    }
    function result() {
      const nid = new Int32Array(nv).fill(-1); let nu = 0, nk = 0;
      for (let t = 0; t < nt0; t++) if (alive[t]) { nk++; for (let k = 0; k < 3; k++) { const v = T[t * 3 + k]; if (nid[v] < 0) nid[v] = nu++; } }
      const pos = new Float32Array(nu * 3), idx = new Uint32Array(nk * 3);
      for (let v = 0; v < nv; v++) if (nid[v] >= 0) { pos[nid[v] * 3] = P[v * 3]; pos[nid[v] * 3 + 1] = P[v * 3 + 1]; pos[nid[v] * 3 + 2] = P[v * 3 + 2]; }
      let q = 0; for (let t = 0; t < nt0; t++) if (alive[t]) { idx[q++] = nid[T[t * 3]]; idx[q++] = nid[T[t * 3 + 1]]; idx[q++] = nid[T[t * 3 + 2]]; }
      return { pos, idx, stats: { trianglesIn: startTris, trianglesOut: nk, verticesOut: nu, target, reached: nk <= target, collapses, rejected, borderEdges: nBorder, nonManifoldEdges: nNonManifold, closedInput: nBorder === 0 && nNonManifold === 0, ms: now() - startedAt } };
    }
    return { step, result, progress: () => (startTris <= target ? 1 : Math.min(1, (startTris - aliveTris) / (startTris - target))), tris: () => aliveTris };
  }
  /** Reduce to `target` triangles (sync). opts: { target, keepBorder (true), sharpAngle (40°; 0 = off), onProgress(0..1) }. Expects welded input. → { pos, idx, stats } */
  function decimate(pos, idx, opts) {
    const d = createDecimator(pos, idx, opts), cb = opts && opts.onProgress; let last = 0;
    while (!d.step(100)) { if (cb && now() - last > 100) { last = now(); cb(d.progress()); } }
    if (cb) cb(1); return d.result();
  }
  /** The same in ~30 ms slices (the page stays alive). hooks: { onProgress(0..1), shouldCancel() }. Rejects with Error("Cancelled") when cancelled. */
  function decimateAsync(pos, idx, opts, hooks) {
    hooks = hooks || {};
    return new Promise((resolve, reject) => {
      let d; try { d = createDecimator(pos, idx, opts); } catch (e) { return reject(e); }
      const tick = () => { try { if (hooks.shouldCancel && hooks.shouldCancel()) return reject(new Error("Cancelled")); const fin = d.step(30); if (hooks.onProgress) hooks.onProgress(d.progress()); if (fin) return resolve(d.result()); setTimeout(tick, 0); } catch (e) { reject(e); } };
      setTimeout(tick, 0);
    });
  }

  // ------------------------------------------------------------------ 3. closest point on a surface (grid) → shapeError, UV carry-over
  let cx_ = 0, cy_ = 0, cz_ = 0, cu_ = 0, cv_ = 0, cw_ = 0;
  function closestOnTri(px, py, pz, ax, ay, az, bx, by, bz, cx, cy, cz) { // textbook closest point on a triangle; result in cx_.. and barycentrics cu_ (a), cv_ (b), cw_ (c)
    const abx = bx - ax, aby = by - ay, abz = bz - az, acx = cx - ax, acy = cy - ay, acz = cz - az, apx = px - ax, apy = py - ay, apz = pz - az;
    const d1 = abx * apx + aby * apy + abz * apz, d2 = acx * apx + acy * apy + acz * apz;
    if (d1 <= 0 && d2 <= 0) { cx_ = ax; cy_ = ay; cz_ = az; cu_ = 1; cv_ = 0; cw_ = 0; return; }
    const bpx = px - bx, bpy = py - by, bpz = pz - bz, d3 = abx * bpx + aby * bpy + abz * bpz, d4 = acx * bpx + acy * bpy + acz * bpz;
    if (d3 >= 0 && d4 <= d3) { cx_ = bx; cy_ = by; cz_ = bz; cu_ = 0; cv_ = 1; cw_ = 0; return; }
    const vc = d1 * d4 - d3 * d2;
    if (vc <= 0 && d1 >= 0 && d3 <= 0) { const v = d1 / (d1 - d3); cx_ = ax + v * abx; cy_ = ay + v * aby; cz_ = az + v * abz; cu_ = 1 - v; cv_ = v; cw_ = 0; return; }
    const cpx = px - cx, cpy = py - cy, cpz = pz - cz, d5 = abx * cpx + aby * cpy + abz * cpz, d6 = acx * cpx + acy * cpy + acz * cpz;
    if (d6 >= 0 && d5 <= d6) { cx_ = cx; cy_ = cy; cz_ = cz; cu_ = 0; cv_ = 0; cw_ = 1; return; }
    const vb = d5 * d2 - d1 * d6;
    if (vb <= 0 && d2 >= 0 && d6 <= 0) { const w = d2 / (d2 - d6); cx_ = ax + w * acx; cy_ = ay + w * acy; cz_ = az + w * acz; cu_ = 1 - w; cv_ = 0; cw_ = w; return; }
    const va = d3 * d6 - d5 * d4;
    if (va <= 0 && d4 - d3 >= 0 && d5 - d6 >= 0) { const w = (d4 - d3) / (d4 - d3 + d5 - d6); cx_ = bx + w * (cx - bx); cy_ = by + w * (cy - by); cz_ = bz + w * (cz - bz); cu_ = 0; cv_ = 1 - w; cw_ = w; return; }
    const s = va + vb + vc; if (!(Math.abs(s) > 1e-300)) { cx_ = ax; cy_ = ay; cz_ = az; cu_ = 1; cv_ = 0; cw_ = 0; return; }
    const den = 1 / s, v = vb * den, w = vc * den; cx_ = ax + abx * v + acx * w; cy_ = ay + aby * v + acy * w; cz_ = az + abz * v + acz * w; cu_ = 1 - v - w; cv_ = v; cw_ = w;
  }
  /** A uniform grid over a triangle list, for "which triangle is nearest to this point". */
  function makeGrid(pos, idx) {
    const nt = (idx.length / 3) | 0, mn = [Infinity, Infinity, Infinity], mx = [-Infinity, -Infinity, -Infinity];
    for (let i = 0; i < idx.length; i++) for (let k = 0; k < 3; k++) { const v = pos[idx[i] * 3 + k]; if (v < mn[k]) mn[k] = v; if (v > mx[k]) mx[k] = v; }
    if (!nt) { mn.fill(0); mx.fill(0); }
    const diag = Math.hypot(mx[0] - mn[0], mx[1] - mn[1], mx[2] - mn[2]) || 1, ext = [0, 1, 2].map((k) => Math.max(mx[k] - mn[k], diag * 0.02));
    let s = Math.max(Math.cbrt((ext[0] * ext[1] * ext[2]) / (nt * 0.5 + 1)), diag / 256); const dim = [1, 1, 1];
    for (;;) { for (let k = 0; k < 3; k++) dim[k] = Math.max(1, Math.ceil(ext[k] / s)); if (dim[0] * dim[1] * dim[2] <= 4e6) break; s *= 1.26; }
    const cellOf = (v, k) => Math.min(dim[k] - 1, Math.max(0, Math.floor((v - mn[k]) / s)));
    const start = new Int32Array(dim[0] * dim[1] * dim[2] + 1), lo = new Int32Array(3), hi = new Int32Array(3);
    const range = (t) => { for (let k = 0; k < 3; k++) { let a = Infinity, b = -Infinity; for (let j = 0; j < 3; j++) { const v = pos[idx[t * 3 + j] * 3 + k]; if (v < a) a = v; if (v > b) b = v; } lo[k] = cellOf(a, k); hi[k] = cellOf(b, k); } };
    for (let pass = 0; pass < 2; pass++) {
      if (pass) { for (let i = 1; i < start.length; i++) start[i] += start[i - 1]; }
      const fill = pass ? start.slice(0, start.length - 1) : null, list = pass ? new Int32Array(start[start.length - 1]) : null;
      for (let t = 0; t < nt; t++) { range(t); for (let z = lo[2]; z <= hi[2]; z++) for (let y = lo[1]; y <= hi[1]; y++) for (let x = lo[0]; x <= hi[0]; x++) { const c = (z * dim[1] + y) * dim[0] + x; if (pass) list[fill[c]++] = t; else start[c + 1]++; } }
      if (pass) return { pos, idx, nt, mn, s, dim, start, list, seen: new Int32Array(nt), q: 0, cellOf, res: { d2: 0, tri: -1, u: 0, v: 0, w: 0 } };
    }
  }
  /** Nearest point of the grid's surface to (x,y,z) → grid.res = { d2 (squared mm), tri, u, v, w (barycentrics of the corners) } */
  function nearest(g, x, y, z) {
    const { pos, idx, dim, start, list, seen, s } = g, res = g.res; res.d2 = Infinity; res.tri = -1; const q = ++g.q;
    const ix = g.cellOf(x, 0), iy = g.cellOf(y, 1), iz = g.cellOf(z, 2), maxR = Math.max(dim[0], dim[1], dim[2]);
    const test = (c) => {
      for (let e = start[c]; e < start[c + 1]; e++) {
        const t = list[e]; if (seen[t] === q) continue; seen[t] = q; const a = idx[t * 3] * 3, b = idx[t * 3 + 1] * 3, d = idx[t * 3 + 2] * 3;
        closestOnTri(x, y, z, pos[a], pos[a + 1], pos[a + 2], pos[b], pos[b + 1], pos[b + 2], pos[d], pos[d + 1], pos[d + 2]);
        const dx = cx_ - x, dy = cy_ - y, dz = cz_ - z, d2 = dx * dx + dy * dy + dz * dz;
        if (d2 < res.d2) { res.d2 = d2; res.tri = t; res.u = cu_; res.v = cv_; res.w = cw_; }
      }
    };
    for (let r = 0; r <= maxR; r++) {
      for (let dz = -r; dz <= r; dz++) { const zz = iz + dz; if (zz < 0 || zz >= dim[2]) continue;
        for (let dy = -r; dy <= r; dy++) { const yy = iy + dy; if (yy < 0 || yy >= dim[1]) continue;
          if (Math.abs(dz) === r || Math.abs(dy) === r) { for (let dx = -r; dx <= r; dx++) { const xx = ix + dx; if (xx >= 0 && xx < dim[0]) test((zz * dim[1] + yy) * dim[0] + xx); } }
          else { if (ix - r >= 0) test((zz * dim[1] + yy) * dim[0] + ix - r); if (r > 0 && ix + r < dim[0]) test((zz * dim[1] + yy) * dim[0] + ix + r); } } }
      if (res.d2 <= r * s * r * s) break;
    }
    return res;
  }
  const volumeOf = (pos, idx) => { let v = 0; for (let k = 0; k < idx.length; k += 3) { const a = idx[k] * 3, b = idx[k + 1] * 3, c = idx[k + 2] * 3; v += pos[a] * (pos[b + 1] * pos[c + 2] - pos[b + 2] * pos[c + 1]) - pos[a + 1] * (pos[b] * pos[c + 2] - pos[b + 2] * pos[c]) + pos[a + 2] * (pos[b] * pos[c + 1] - pos[b + 1] * pos[c]); } return v / 6; };
  function isClosed(pos, idx) { // every edge in exactly two triangles, running opposite ways (points that share a place count as one)
    const key = new Map(), id = (i) => { const k = Math.round(pos[i * 3] * 1e4) + "," + Math.round(pos[i * 3 + 1] * 1e4) + "," + Math.round(pos[i * 3 + 2] * 1e4); let v = key.get(k); if (v === undefined) { v = key.size; key.set(k, v); } return v; };
    const ids = new Map(); const vid = (i) => { let v = ids.get(i); if (v === undefined) { v = id(i); ids.set(i, v); } return v; };
    const edges = new Map(); for (let k = 0; k < idx.length; k += 3) for (let e = 0; e < 3; e++) { const a = vid(idx[k + e]), b = vid(idx[k + (e + 1) % 3]); if (a === b) continue; const lo = a < b ? a : b, hi = a < b ? b : a, kk = lo * 67108864 + hi; const o = edges.get(kk) || [0, 0]; o[a < b ? 0 : 1]++; edges.set(kk, o); }
    for (const o of edges.values()) if (o[0] !== 1 || o[1] !== 1) return false; return edges.size > 0;
  }
  /**
   * How far is the new surface from the old one? Sample points on the new surface (and the old surface's points against the new one),
   * measure distance to the other surface with a triangle grid. → mm and % of the old model's bounding-box diagonal, plus volume change.
   */
  function shapeError(origPos, origIdx, newPos, newIdx, opt) {
    const t0 = now(), budget = (opt && opt.samples) || 120000, nt = (newIdx.length / 3) | 0;
    const bar = [[1 / 3, 1 / 3, 1 / 3]]; if (nt * 4 <= budget) bar.push([0.5, 0.5, 0], [0, 0.5, 0.5], [0.5, 0, 0.5]); if (nt * 7 <= budget) bar.push([2 / 3, 1 / 6, 1 / 6], [1 / 6, 2 / 3, 1 / 6], [1 / 6, 1 / 6, 2 / 3]); if (nt * 10 <= budget) bar.push([1, 0, 0], [0, 1, 0], [0, 0, 1]);
    const gOld = makeGrid(origPos, origIdx), gNew = makeGrid(newPos, newIdx);
    let mn = [Infinity, Infinity, Infinity], mx = [-Infinity, -Infinity, -Infinity]; for (let i = 0; i < origIdx.length; i++) for (let k = 0; k < 3; k++) { const v = origPos[origIdx[i] * 3 + k]; if (v < mn[k]) mn[k] = v; if (v > mx[k]) mx[k] = v; }
    const diag = Math.hypot(mx[0] - mn[0], mx[1] - mn[1], mx[2] - mn[2]) || 1;
    let max1 = 0, sum1 = 0, n1 = 0, max2 = 0, sum2 = 0, n2 = 0;
    for (let t = 0; t < nt; t++) { const a = newIdx[t * 3] * 3, b = newIdx[t * 3 + 1] * 3, c = newIdx[t * 3 + 2] * 3; for (const w of bar) { const x = newPos[a] * w[0] + newPos[b] * w[1] + newPos[c] * w[2], y = newPos[a + 1] * w[0] + newPos[b + 1] * w[1] + newPos[c + 1] * w[2], z = newPos[a + 2] * w[0] + newPos[b + 2] * w[1] + newPos[c + 2] * w[2]; const d = Math.sqrt(nearest(gOld, x, y, z).d2); if (d > max1) max1 = d; sum1 += d; n1++; } }
    const seen = new Uint8Array(origPos.length / 3); for (let i = 0; i < origIdx.length; i++) { const v = origIdx[i]; if (seen[v]) continue; seen[v] = 1; const d = Math.sqrt(nearest(gNew, origPos[v * 3], origPos[v * 3 + 1], origPos[v * 3 + 2]).d2); if (d > max2) max2 = d; sum2 += d; n2++; }
    const closed = isClosed(origPos, origIdx) && isClosed(newPos, newIdx), vb = Math.abs(volumeOf(origPos, origIdx)), va = Math.abs(volumeOf(newPos, newIdx));
    const maxMm = Math.max(max1, max2), meanMm = (sum1 + sum2) / Math.max(1, n1 + n2);
    return { maxMm, meanMm, maxPct: (maxMm / diag) * 100, meanPct: (meanMm / diag) * 100, maxNewToOldMm: max1, maxOldToNewMm: max2, diagMm: diag, samples: n1 + n2, closed, volumeBefore: vb, volumeAfter: va, volumeChangePct: closed && vb > 0 ? ((va - vb) / vb) * 100 : null, ms: now() - t0 };
  }
  /**
   * Give the reduced mesh its UVs back. Each corner of each new triangle looks up the original triangle that lies under that triangle
   * (found from a point nudged towards the new triangle's middle) and reads the UV there by barycentric interpolation. Where one new
   * point needs different UVs in different triangles (a texture seam) it is split in two, so seams stay seams. Approximate: textures
   * can stretch a little where the reduced triangles are much bigger than the originals.
   */
  function carryUV(origPos, origIdx, origUV, pos, idx) {
    const g = makeGrid(origPos, origIdx), nt = (idx.length / 3) | 0, outPos = [], outUV = [], outIdx = new Uint32Array(idx.length), seen = new Map();
    for (let t = 0; t < nt; t++) {
      const a = idx[t * 3] * 3, b = idx[t * 3 + 1] * 3, c = idx[t * 3 + 2] * 3, mx = (pos[a] + pos[b] + pos[c]) / 3, my = (pos[a + 1] + pos[b + 1] + pos[c + 1]) / 3, mz = (pos[a + 2] + pos[b + 2] + pos[c + 2]) / 3;
      for (let k = 0; k < 3; k++) {
        const vi = idx[t * 3 + k], x = pos[vi * 3], y = pos[vi * 3 + 1], z = pos[vi * 3 + 2];
        const r = nearest(g, x + 0.3 * (mx - x), y + 0.3 * (my - y), z + 0.3 * (mz - z)), ot = r.tri; let u = 0, v = 0;
        if (ot >= 0) { const i0 = origIdx[ot * 3], i1 = origIdx[ot * 3 + 1], i2 = origIdx[ot * 3 + 2]; closestOnTri(x, y, z, origPos[i0 * 3], origPos[i0 * 3 + 1], origPos[i0 * 3 + 2], origPos[i1 * 3], origPos[i1 * 3 + 1], origPos[i1 * 3 + 2], origPos[i2 * 3], origPos[i2 * 3 + 1], origPos[i2 * 3 + 2]); u = cu_ * origUV[i0 * 2] + cv_ * origUV[i1 * 2] + cw_ * origUV[i2 * 2]; v = cu_ * origUV[i0 * 2 + 1] + cv_ * origUV[i1 * 2 + 1] + cw_ * origUV[i2 * 2 + 1]; }
        const key = vi + "_" + Math.round(u * 1e5) + "_" + Math.round(v * 1e5); let id = seen.get(key);
        if (id === undefined) { id = outUV.length / 2; seen.set(key, id); outPos.push(x, y, z); outUV.push(u, v); }
        outIdx[t * 3 + k] = id;
      }
    }
    return { pos: new Float32Array(outPos), idx: outIdx, uv: new Float32Array(outUV) };
  }

  // ------------------------------------------------------------------ 4. the whole job on one part (used by the op and by the dialog)
  const KNOWN = new Set(["name", "pos", "idx", "uv", "map", "color", "metal", "rough", "opacity", "anim"]);
  /** Per-point arrays on a part that this tool cannot carry over (anything typed that is one value per point and is not pos / uv). */
  function uncarried(part) { const nv = part.pos.length / 3, out = []; for (const k of Object.keys(part)) if (!KNOWN.has(k) && ArrayBuffer.isView(part[k]) && part[k].length > 0 && part[k].length % nv === 0 && part[k].length / nv <= 4) out.push(k); return out; }
  const optsOf = (op) => ({ target: Math.max(1, Math.floor(op.triangles)), keepBorder: op.keepBorder !== false, sharpAngle: typeof op.sharpAngle === "number" ? op.sharpAngle : 40, clean: op.clean !== false });
  /** Prepare: weld + clean (or not). → { pos, idx, cleanStats } the geometry that is going to be collapsed. */
  function prepare(part, o) { const idx = triIdx(part); if (o.clean) { const c = cleanMesh(part.pos, idx); return { pos: c.pos, idx: c.idx, cleanStats: c.stats }; } return { pos: part.pos, idx, cleanStats: null }; }
  function finish(part, o, prep, d) {
    let out = { pos: d.pos, idx: d.idx, uv: null }, uvNote = null;
    if (part.uv && part.uv.length === (part.pos.length / 3) * 2) { out = carryUV(part.pos, triIdx(part), part.uv, d.pos, d.idx); uvNote = "Texture coordinates were re-projected from the original surface; seams are kept by splitting points, and textures can stretch a little."; }
    const dropped = uncarried(part);
    return { pos: out.pos, idx: out.idx, uv: out.uv, stats: Object.assign({}, d.stats, { clean: prep.cleanStats, uvNote, dropped, trianglesBefore: triIdx(part).length / 3, trianglesAfter: out.idx.length / 3 }) };
  }
  function reducePart(part, op) { const o = optsOf(op), prep = prepare(part, o), d = decimate(prep.pos, prep.idx, o); return finish(part, o, prep, d); }
  /** Same as reducePart but time-sliced, with progress and cancel. The answer is remembered, so the op that follows is instant. */
  async function reducePartAsync(part, op, hooks) {
    hooks = hooks || {}; const o = optsOf(op), key = cacheKey(part, o), hit = cacheGet(key); if (hit) return hit;
    const prep = prepare(part, o); await new Promise((r) => setTimeout(r, 0));
    const d = await decimateAsync(prep.pos, prep.idx, o, hooks); const r = finish(part, o, prep, d); cachePut(key, r); return r;
  }
  const CACHE = []; // the last few answers, handed out as copies, so the op that the dialog runs after its own (slow) calculation does not repeat it
  function fp(a) { if (!a) return "0"; const u = new Uint32Array(a.buffer, a.byteOffset, a.byteLength >> 2); let h = 2166136261; for (let i = 0; i < u.length; i++) h = Math.imul(h ^ u[i], 16777619); return a.length + ":" + (h >>> 0); }
  const cacheKey = (part, o) => [fp(part.pos), fp(part.idx), fp(part.uv), o.target, o.keepBorder, o.sharpAngle, o.clean].join("|");
  function cacheGet(key) { const e = CACHE.find((c) => c.key === key); return e ? { pos: e.r.pos.slice(), idx: e.r.idx.slice(), uv: e.r.uv ? e.r.uv.slice() : null, stats: e.r.stats } : null; }
  function cachePut(key, r) { CACHE.push({ key, r: { pos: r.pos.slice(), idx: r.idx.slice(), uv: r.uv ? r.uv.slice() : null, stats: r.stats } }); if (CACHE.length > 3) CACHE.shift(); }

  // ------------------------------------------------------------------ 5. the replayable op
  if (C && C.registerOp) {
    C.registerOp("reduce_mesh", {
      doc: "Reduce the number of triangles of the target part to about `triangles` (a heavy AI mesh becomes light), keeping its shape. clean (default true): weld points and drop junk triangles first. keepBorder (default true): keep the outline of open surfaces where it is. sharpAngle: edges sharper than this many degrees are kept sharp (default 40; 0 = off). Textures are re-projected; per-point data other than texture coordinates is dropped.",
      args: { triangles: "number!", keepBorder: "boolean", sharpAngle: "number", clean: "boolean" },
    }, (m, op, t) => {
      if (!(op.triangles >= 1)) throw new Error("reduce_mesh.triangles must be 1 or more");
      for (const p of t.parts) {
        const o = optsOf(op), hit = cacheGet(cacheKey(p, o)), r = hit || reducePart(p, op), q = Object.assign({}, p, { pos: r.pos, idx: r.idx });
        if (r.uv) q.uv = r.uv; else if (q.uv) C.dropPictures(q);
        for (const k of uncarried(p)) delete q[k];
        m.parts[m.parts.indexOf(p)] = q;
      }
      return m;
    }, true);
  }

  // ------------------------------------------------------------------ 6. the dialog (browser only)
  if (typeof window !== "undefined" && window.SyokMesh3DExt) {
    const css = "font:13px/1.45 system-ui,sans-serif;color:#E5E1F5;";
    const el = (tag, style, text) => { const e = document.createElement(tag); if (style) e.style.cssText = style; if (text !== undefined) e.textContent = text; return e; };
    const btn = (label, primary) => { const b = el("button", "padding:6px 14px;border-radius:7px;border:1px solid #3a3358;font:inherit;cursor:pointer;color:#fff;" + (primary ? "background:linear-gradient(135deg,#7C3AED,#6366F1);border-color:transparent;" : "background:#14101F;"), label); b.type = "button"; return b; };
    const fmt = (n) => Math.round(n).toLocaleString("en-US");
    function openDialog(api, ctx) {
      const a = ctx.needSel("Tap the part you want to reduce first (in the 3D view or the Parts list)."); if (!a) return;
      const name = a.S.selected, partNow = () => a.S.hist.model.parts.find((p) => p.name === name); let part = partNow(); if (!part) return;
      if (document.getElementById("m3rDlg")) return;
      const tris = () => triIdx(part).length / 3, before = { pos: part.pos, idx: triIdx(part), uv: part.uv };
      const back = el("div", "position:fixed;inset:0;z-index:10000;background:rgba(7,5,14,.72);display:flex;align-items:center;justify-content:center;"); back.id = "m3rDlg";
      const box = el("div", css + "background:#07050E;border:1px solid #2b2446;border-radius:12px;padding:16px 18px;width:min(460px,94vw);max-height:92vh;overflow:auto;box-shadow:0 12px 40px rgba(0,0,0,.6);"); box.setAttribute("role", "dialog"); box.setAttribute("aria-label", "Reduce triangles");
      box.appendChild(el("div", "font-size:15px;font-weight:600;margin-bottom:4px;", "📉 Reduce triangles"));
      box.appendChild(el("div", "color:#a79fc7;margin-bottom:10px;", "Makes a heavy model lighter by merging tiny triangles, while keeping its shape. You can undo it."));
      const cur = el("div", "margin-bottom:10px;"); box.appendChild(cur);
      const mkRow = (label) => { const r = el("div", "display:flex;align-items:center;gap:8px;margin:6px 0;"); r.appendChild(el("label", "min-width:120px;", label)); return r; };
      const r1 = mkRow("Keep this much:"), slider = el("input", "flex:1;accent-color:#7C3AED;"); slider.type = "range"; slider.min = 5; slider.max = 100; slider.step = 1; slider.value = 10; slider.id = "m3rPct"; r1.firstChild.htmlFor = "m3rPct"; const pctTxt = el("span", "min-width:42px;text-align:right;", "10%"); r1.append(slider, pctTxt); box.appendChild(r1);
      const r2 = mkRow("Exact triangles:"), num = el("input", "width:110px;background:#14101F;color:#E5E1F5;border:1px solid #3a3358;border-radius:6px;padding:4px 6px;font:inherit;"); num.type = "number"; num.min = 1; num.id = "m3rNum"; r2.firstChild.htmlFor = "m3rNum"; r2.appendChild(num); box.appendChild(r2);
      const chk = (label, on, id) => { const r = el("label", "display:flex;align-items:center;gap:8px;margin:5px 0;cursor:pointer;"); const c = el("input", "accent-color:#7C3AED;"); c.type = "checkbox"; c.checked = on; c.id = id; r.append(c, el("span", "", label)); box.appendChild(r); return c; };
      const cClean = chk("Weld and remove junk triangles first", true, "m3rClean"), cSharp = chk("Keep sharp edges", true, "m3rSharp"), cBorder = chk("Keep the outline of open surfaces", true, "m3rBorder");
      const bar = el("div", "height:6px;background:#14101F;border-radius:3px;margin:10px 0 4px;overflow:hidden;display:none;"), fill = el("div", "height:100%;width:0;background:linear-gradient(90deg,#7C3AED,#6366F1);"); bar.appendChild(fill); box.appendChild(bar);
      const msg = el("div", "margin:6px 0;min-height:18px;"); box.appendChild(msg);
      const btns = el("div", "display:flex;gap:8px;justify-content:flex-end;margin-top:10px;"), go = btn("Reduce", true), close = btn("Close"); btns.append(close, go); box.appendChild(btns);
      back.appendChild(box); document.body.appendChild(back);
      let busy = false, cancel = false, closed = false;
      const refresh = () => { cur.textContent = "Part “" + name + "” has " + fmt(tris()) + " triangles."; };
      const syncFromPct = () => { pctTxt.textContent = slider.value + "%"; num.value = Math.max(1, Math.round((tris() * slider.value) / 100)); };
      const syncFromNum = () => { const v = Math.max(1, Math.min(tris(), Math.round(+num.value || 1))); slider.value = Math.min(100, Math.max(5, Math.round((v / Math.max(1, tris())) * 100))); pctTxt.textContent = Math.round((v / Math.max(1, tris())) * 100) + "%"; };
      slider.addEventListener("input", syncFromPct); num.addEventListener("input", syncFromNum); refresh(); syncFromPct();
      const shut = () => { if (busy) { cancel = true; msg.textContent = "Cancelling…"; return; } closed = true; document.removeEventListener("keydown", onKey, true); back.remove(); };
      const onKey = (e) => { if (e.key === "Escape") { e.stopPropagation(); shut(); } };
      document.addEventListener("keydown", onKey, true); close.addEventListener("click", shut); back.addEventListener("mousedown", (e) => { if (e.target === back) shut(); });
      go.addEventListener("click", async () => {
        if (busy) { cancel = true; msg.textContent = "Cancelling…"; return; }
        part = partNow(); if (!part) { msg.textContent = "That part is gone."; return; }
        const n0 = tris(), want = Math.max(1, Math.min(n0, Math.round(+num.value || 1)));
        if (want >= n0 && !cClean.checked) { msg.textContent = "The target is not below the current " + fmt(n0) + " triangles — pick a smaller number."; return; }
        busy = true; cancel = false; go.textContent = "Cancel"; close.disabled = true; bar.style.display = "block"; fill.style.width = "0"; msg.style.color = "#E5E1F5"; msg.textContent = "Reducing…";
        const op = { op: "reduce_mesh", target: ctx.tgt(), triangles: want, keepBorder: cBorder.checked, sharpAngle: cSharp.checked ? 40 : 0, clean: cClean.checked }, t0 = now();
        before.pos = part.pos; before.idx = triIdx(part); before.uv = part.uv; const partBefore = part;
        try {
          await reducePartAsync(part, op, { onProgress: (p) => { fill.style.width = Math.round(p * 100) + "%"; }, shouldCancel: () => cancel || closed });
          if (closed) return;
          ctx.run([op], "Reduced " + name + " from " + fmt(n0) + " to about " + fmt(want) + " triangles.");
          part = partNow(); const n1 = part ? tris() : 0, secs = ((now() - t0) / 1000).toFixed(1);
          msg.textContent = "Before: " + fmt(n0) + " triangles → after: " + fmt(n1) + " (" + secs + " s). Measuring the shape change…"; refresh(); syncFromPct();
          await new Promise((r) => setTimeout(r, 20));
          if (closed) return;
          if (part) { const e = shapeError(before.pos, before.idx, part.pos, triIdx(part)); const notes = []; if (part.uv) notes.push("Texture seams were re-projected; the texture may stretch slightly."); const lost = uncarried(partBefore); if (lost.length) notes.push("Could not be carried over: " + lost.join(", ") + "."); msg.textContent = "Before: " + fmt(n0) + " → after: " + fmt(n1) + " triangles in " + secs + " s. Shape change: at most " + e.maxMm.toFixed(2) + " mm (" + e.maxPct.toFixed(2) + "% of the model size), on average " + e.meanMm.toFixed(3) + " mm (" + e.meanPct.toFixed(3) + "%)." + (e.volumeChangePct === null ? "" : " Volume change: " + e.volumeChangePct.toFixed(2) + "%.") + (notes.length ? " " + notes.join(" ") : ""); }
        } catch (err) { msg.style.color = err.message === "Cancelled" ? "#E5E1F5" : "#fca5a5"; msg.textContent = err.message === "Cancelled" ? "Cancelled — nothing was changed." : "Could not reduce: " + err.message; }
        busy = false; go.textContent = "Reduce"; close.disabled = false; bar.style.display = "none";
      });
    }
    window.SyokMesh3DExt.add({ id: "reduce-mesh", menu: "Tools", label: "📉 Reduce triangles…", run: openDialog });
  }

  const api = { cleanMesh, decimate, decimateAsync, createDecimator, shapeError, carryUV, makeGrid, nearest, volumeOf, isClosed, reducePart, reducePartAsync, uncarried };
  if (typeof module !== "undefined" && module.exports) module.exports = api;
  root.SyokMesh3DReduce = Object.assign(root.SyokMesh3DReduce || {}, api);
})(typeof window !== "undefined" ? window : globalThis);
