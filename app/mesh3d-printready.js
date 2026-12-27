/*
 * Syok AI — 🧊 3D Studio "Make printable": one click that gets a model ready for a 3D printer.
 * Four steps, each a pure function that works in Node (tested in test/feature-printready.test.cjs), then ONE replayable edit
 * (the op `make_printable`) that runs them in this order, so undo / redo / saved versions give the same result every time:
 *   1. clean    drop zero-area triangles, weld points that sit on top of each other (1e-4 mm), remove points nobody uses
 *   2. scale    shrink the whole model (all parts, same factor) so it fits the print bed with a 2 mm margin (up only if asked)
 *   3. place    put it on the floor (lowest point y = 0) and centre it over x / z
 *   4. thicken  walls thinner than the minimum are pushed outwards (after scaling: thickness counts in PRINTED millimetres)
 * Units are millimetres, y is up. Clean-room code from general textbooks (spatial hashing, uniform-grid ray casting,
 * Möller–Trumbore ray/triangle test, Laplacian-style smoothing); nothing taken from any other program.
 */
(function (root) {
  "use strict";
  const C = root.SyokMesh3DCore || (typeof require !== "undefined" ? (function () { try { return require("./mesh3d-core.js"); } catch (e) { return null; } })() : null);
  const PR = {};
  const num = (v, d) => (typeof v === "number" && Number.isFinite(v) ? v : d);
  const clamp = (v, a, b) => Math.min(b, Math.max(a, v));
  const r2 = (v) => Math.round(v * 100) / 100;
  const r3 = (v) => Math.round(v * 1000) / 1000;

  // ------------------------------------------------------------------ 1. clean
  /** Groups of points that lie within `tol` of each other (per axis). Returns { map: group number per point, reps: first point of each group }. */
  function weldGroups(pos, tol) {
    const n = pos.length / 3, map = new Int32Array(n), repOf = [];
    let size = 1; while (size < n * 2 + 2) size <<= 1;
    const mask = size - 1, head = new Int32Array(size).fill(-1), next = new Int32Array(n + 1), inv = 1 / tol;
    const hash = (a, b, c) => (Math.imul(a, 73856093) ^ Math.imul(b, 19349663) ^ Math.imul(c, 83492837)) & mask;
    for (let v = 0; v < n; v++) {
      const x = pos[v * 3], y = pos[v * 3 + 1], z = pos[v * 3 + 2], cx = Math.floor(x * inv), cy = Math.floor(y * inv), cz = Math.floor(z * inv);
      let found = -1;
      const probe = (a, b, c) => { for (let g = head[hash(a, b, c)]; g >= 0; g = next[g]) { const q = repOf[g] * 3; if (Math.abs(pos[q] - x) <= tol && Math.abs(pos[q + 1] - y) <= tol && Math.abs(pos[q + 2] - z) <= tol) return g; } return -1; };
      found = probe(cx, cy, cz); // almost every duplicate is in its own cell: look at the 26 neighbours only when it is not
      if (found < 0 && Number.isFinite(x + y + z)) for (let dx = -1; dx <= 1 && found < 0; dx++) for (let dy = -1; dy <= 1 && found < 0; dy++) for (let dz = -1; dz <= 1 && found < 0; dz++) if (dx || dy || dz) found = probe(cx + dx, cy + dy, cz + dz);
      if (found < 0) { found = repOf.length; repOf.push(v); const h = hash(cx, cy, cz); next[found] = head[h]; head[h] = found; }
      map[v] = found;
    }
    return { map, reps: Int32Array.from(repOf) };
  }
  /**
   * Clean one mesh { pos, idx }. Removes zero-area triangles (and ones whose corners fall on the same point once welded),
   * welds points closer than tol, and drops points no triangle uses. Fast: typed arrays and a spatial hash.
   */
  function cleanMesh(g, tol) {
    tol = tol > 0 ? tol : 1e-4;
    const pos = g.pos, nv = pos.length / 3, idxIn = g.idx || Uint32Array.from({ length: nv }, (_, i) => i), nt = Math.floor(idxIn.length / 3);
    const stats = { trianglesBefore: nt, verticesBefore: nv, zeroArea: 0, collapsedByWeld: 0, unusedVertices: 0 };
    const referenced = new Uint8Array(nv);
    for (let k = 0; k < nt * 3; k++) { const v = idxIn[k]; if (v < nv) referenced[v] = 1; }
    for (let v = 0; v < nv; v++) if (!referenced[v]) stats.unusedVertices++;
    const W = weldGroups(pos, tol), map = W.map, keepTri = new Uint8Array(nt);
    for (let t = 0; t < nt; t++) {
      const a = idxIn[t * 3], b = idxIn[t * 3 + 1], c = idxIn[t * 3 + 2];
      if (a >= nv || b >= nv || c >= nv) { stats.zeroArea++; continue; }
      const ax = pos[a * 3], ay = pos[a * 3 + 1], az = pos[a * 3 + 2];
      const ux = pos[b * 3] - ax, uy = pos[b * 3 + 1] - ay, uz = pos[b * 3 + 2] - az, vx = pos[c * 3] - ax, vy = pos[c * 3 + 1] - ay, vz = pos[c * 3 + 2] - az;
      const cx = uy * vz - uz * vy, cy = uz * vx - ux * vz, cz = ux * vy - uy * vx, len = Math.sqrt(cx * cx + cy * cy + cz * cz);
      if (!(len >= 1e-9)) { stats.zeroArea++; continue; } // area under 5e-10 mm² (or not a number)
      const ga = map[a], gb = map[b], gc = map[c];
      if (ga === gb || gb === gc || ga === gc) { stats.collapsedByWeld++; continue; }
      keepTri[t] = 1;
    }
    const remap = new Int32Array(W.reps.length).fill(-1); let nOut = 0;
    const idx = new Uint32Array(nt * 3); let ni = 0;
    for (let t = 0; t < nt; t++) if (keepTri[t]) for (let k = 0; k < 3; k++) { const gI = map[idxIn[t * 3 + k]]; if (remap[gI] < 0) remap[gI] = nOut++; idx[ni++] = remap[gI]; }
    const outPos = new Float32Array(nOut * 3);
    for (let gI = 0; gI < remap.length; gI++) if (remap[gI] >= 0) { const q = W.reps[gI] * 3, o = remap[gI] * 3; outPos[o] = pos[q]; outPos[o + 1] = pos[q + 1]; outPos[o + 2] = pos[q + 2]; }
    stats.trianglesAfter = ni / 3; stats.verticesAfter = nOut; stats.removedTriangles = nt - ni / 3;
    stats.weldedVertices = nv - stats.unusedVertices - nOut; // points that were merged into another one
    return { pos: outPos, idx: idx.slice(0, ni), stats };
  }

  // ------------------------------------------------------------------ 2. scale to bed
  /**
   * Uniform scale so size [x,y,z] fits bed [x,y,z] with `margin` mm left on every side. Only shrinks unless scaleUp.
   * Returns { factor, size (after), needed (the factor that fits exactly), fits, applied }.
   */
  function fitScale(size, bed, opts) {
    opts = opts || {}; const margin = num(opts.margin, 2), room = bed.map((b) => b - 2 * margin);
    if (room.some((v) => !(v > 0))) return { factor: 1, size: size.slice(), needed: 1, fits: false, applied: false, error: "The margin leaves no room on this bed." };
    const needed = Math.min(...size.map((s, i) => (s > 1e-9 ? room[i] / s : Infinity)));
    if (!Number.isFinite(needed)) return { factor: 1, size: size.slice(), needed: 1, fits: true, applied: false };
    const factor = needed < 1 ? needed : opts.scaleUp ? needed : 1;
    return { factor, size: size.map((s) => s * factor), needed, fits: needed >= 1 - 1e-12 || factor === needed, applied: Math.abs(factor - 1) > 1e-12 };
  }
  function boxOfParts(parts) {
    const mn = [Infinity, Infinity, Infinity], mx = [-Infinity, -Infinity, -Infinity];
    for (const p of parts) for (let i = 0; i < p.pos.length; i += 3) for (let a = 0; a < 3; a++) { const v = p.pos[i + a]; if (v < mn[a]) mn[a] = v; if (v > mx[a]) mx[a] = v; }
    if (!Number.isFinite(mn[0])) return null;
    return { min: mn, max: mx, size: [mx[0] - mn[0], mx[1] - mn[1], mx[2] - mn[2]], center: [(mx[0] + mn[0]) / 2, (mx[1] + mn[1]) / 2, (mx[2] + mn[2]) / 2] };
  }
  /** Scale every part by `f` about the bottom centre of the whole model (so the model stays where it stands). */
  function scaleParts(parts, f) {
    const b = boxOfParts(parts); if (!b) return;
    const ox = b.center[0], oy = b.min[1], oz = b.center[2];
    for (const p of parts) for (let i = 0; i < p.pos.length; i += 3) { p.pos[i] = ox + (p.pos[i] - ox) * f; p.pos[i + 1] = oy + (p.pos[i + 1] - oy) * f; p.pos[i + 2] = oz + (p.pos[i + 2] - oz) * f; }
  }

  // ------------------------------------------------------------------ 3. floor and centre
  /** Lowest point to y = 0 and the middle of the whole model to x = 0, z = 0 (the middle of the bed). Returns the move made. */
  function placeParts(parts) {
    const b = boxOfParts(parts); if (!b) return [0, 0, 0];
    const d = [-b.center[0], -b.min[1], -b.center[2]];
    for (const p of parts) for (let i = 0; i < p.pos.length; i += 3) { p.pos[i] += d[0]; p.pos[i + 1] += d[1]; p.pos[i + 2] += d[2]; }
    return d;
  }

  // ------------------------------------------------------------------ 4. thicken thin walls
  /** Uniform grid over triangles (gp: Float64 points, gt: Int32 corners), for short rays. */
  function buildGrid(gp, gt, cellMin) {
    const nt = gt.length / 3, mn = [Infinity, Infinity, Infinity], mx = [-Infinity, -Infinity, -Infinity];
    for (let i = 0; i < gp.length; i += 3) for (let a = 0; a < 3; a++) { const v = gp[i + a]; if (v < mn[a]) mn[a] = v; if (v > mx[a]) mx[a] = v; }
    const s = [0, 1, 2].map((a) => Math.max(mx[a] - mn[a], 1e-6));
    let h = Math.max(cellMin, Math.cbrt((Math.max(s[0], cellMin) * Math.max(s[1], cellMin) * Math.max(s[2], cellMin)) / Math.max(1, nt)));
    let dims; for (;;) { dims = s.map((v) => Math.max(1, Math.ceil(v / h))); if (dims[0] * dims[1] * dims[2] <= 3e6) break; h *= 1.3; }
    const [nx, ny, nz] = dims, cells = nx * ny * nz, count = new Int32Array(cells + 1), big = [], ranges = new Int32Array(nt * 6);
    for (let t = 0; t < nt; t++) {
      const lo = [Infinity, Infinity, Infinity], hi = [-Infinity, -Infinity, -Infinity];
      for (let k = 0; k < 3; k++) for (let a = 0; a < 3; a++) { const v = gp[gt[t * 3 + k] * 3 + a]; if (v < lo[a]) lo[a] = v; if (v > hi[a]) hi[a] = v; }
      const r = [0, 1, 2].map((a) => [Math.max(0, Math.floor((lo[a] - mn[a]) / h)), Math.min(dims[a] - 1, Math.floor((hi[a] - mn[a]) / h))]);
      const n = (r[0][1] - r[0][0] + 1) * (r[1][1] - r[1][0] + 1) * (r[2][1] - r[2][0] + 1);
      if (n > 4096) { big.push(t); ranges[t * 6] = -1; continue; }
      for (let a = 0; a < 3; a++) { ranges[t * 6 + a * 2] = r[a][0]; ranges[t * 6 + a * 2 + 1] = r[a][1]; }
      for (let z = r[2][0]; z <= r[2][1]; z++) for (let y = r[1][0]; y <= r[1][1]; y++) for (let x = r[0][0]; x <= r[0][1]; x++) count[(z * ny + y) * nx + x + 1]++;
    }
    for (let i = 0; i < cells; i++) count[i + 1] += count[i];
    const start = count, fill = new Int32Array(cells), items = new Int32Array(start[cells]);
    for (let t = 0; t < nt; t++) {
      if (ranges[t * 6] < 0) continue;
      for (let z = ranges[t * 6 + 4]; z <= ranges[t * 6 + 5]; z++) for (let y = ranges[t * 6 + 2]; y <= ranges[t * 6 + 3]; y++) for (let x = ranges[t * 6]; x <= ranges[t * 6 + 1]; x++) { const c = (z * ny + y) * nx + x; items[start[c] + fill[c]++] = t; }
    }
    return { mn, h, nx, ny, nz, start, items, big, gp, gt };
  }
  /** Nearest hit of the ray o + t·d (d unit length, 0 < t <= tmax) with a triangle that does not use point `skipV`. Returns { t, tri } (t = Infinity: none). */
  function rayHit(G, o, d, tmax, skipV) {
    const { gp, gt, mn, h, nx, ny, nz, start, items } = G; let bt = Infinity, bi = -1;
    const test = (t) => {
      const a = gt[t * 3], b = gt[t * 3 + 1], c = gt[t * 3 + 2]; if (a === skipV || b === skipV || c === skipV) return;
      const ax = gp[a * 3], ay = gp[a * 3 + 1], az = gp[a * 3 + 2], e1x = gp[b * 3] - ax, e1y = gp[b * 3 + 1] - ay, e1z = gp[b * 3 + 2] - az, e2x = gp[c * 3] - ax, e2y = gp[c * 3 + 1] - ay, e2z = gp[c * 3 + 2] - az;
      const px = d[1] * e2z - d[2] * e2y, py = d[2] * e2x - d[0] * e2z, pz = d[0] * e2y - d[1] * e2x, det = e1x * px + e1y * py + e1z * pz;
      if (Math.abs(det) < 1e-14) return;
      const inv = 1 / det, tx = o[0] - ax, ty = o[1] - ay, tz = o[2] - az, u = (tx * px + ty * py + tz * pz) * inv; if (u < -1e-9 || u > 1 + 1e-9) return;
      const qx = ty * e1z - tz * e1y, qy = tz * e1x - tx * e1z, qz = tx * e1y - ty * e1x, v = (d[0] * qx + d[1] * qy + d[2] * qz) * inv; if (v < -1e-9 || u + v > 1 + 1e-9) return;
      const tt = (e2x * qx + e2y * qy + e2z * qz) * inv; if (tt > 1e-5 && tt < bt) { bt = tt; bi = t; }
    };
    for (const t of G.big) test(t);
    const cell = [0, 1, 2].map((a) => clamp(Math.floor((o[a] - mn[a]) / h), 0, [nx, ny, nz][a] - 1)), dims = [nx, ny, nz], step = [0, 0, 0], tNext = [Infinity, Infinity, Infinity], tDelta = [Infinity, Infinity, Infinity];
    for (let a = 0; a < 3; a++) if (Math.abs(d[a]) > 1e-12) { step[a] = d[a] > 0 ? 1 : -1; tDelta[a] = h / Math.abs(d[a]); tNext[a] = (mn[a] + (cell[a] + (d[a] > 0 ? 1 : 0)) * h - o[a]) / d[a]; }
    for (;;) {
      const c = (cell[2] * ny + cell[1]) * nx + cell[0]; for (let k = start[c]; k < start[c + 1]; k++) test(items[k]);
      const a = tNext[0] < tNext[1] ? (tNext[0] < tNext[2] ? 0 : 2) : (tNext[1] < tNext[2] ? 1 : 2), exit = tNext[a];
      if (bt <= exit || exit > tmax || !Number.isFinite(exit)) break;
      cell[a] += step[a]; if (cell[a] < 0 || cell[a] >= dims[a]) break; tNext[a] += tDelta[a];
    }
    return bt <= tmax ? { t: bt, tri: bi } : { t: Infinity, tri: -1 };
  }
  /** How many edges belong to only one triangle (holes) or to three or more (not a clean solid). */
  function edgeProblems(gt, nv) {
    const m = new Map(); let open = 0, many = 0;
    for (let t = 0; t < gt.length; t += 3) for (let k = 0; k < 3; k++) { const a = gt[t + k], b = gt[t + (k + 1) % 3], key = a < b ? a * nv + b : b * nv + a; m.set(key, (m.get(key) || 0) + 1); }
    for (const c of m.values()) { if (c === 1) open++; else if (c > 2) many++; }
    return { open, many, edges: m };
  }
  /**
   * Make the walls of ONE closed part at least minWall thick (printed mm). For every point a ray goes along the inward normal of each
   * face that meets there (the shortest hit counts) against a grid of the part's triangles. Points of walls under minWall move
   * outward along their smoothed normal by (minWall − wall) / 2 (the opposite face moves the same way, so together they add the
   * missing thickness); the push is spread to the neighbours, never more than minWall, and a push that would turn a triangle over
   * is halved until it does not. The part is measured again afterwards (up to 3 rounds).
   * Changes part.pos in place. Returns { moved, thinnestBefore, thinnestAfter, thinBefore, thinAfter, sheetLike, skipped, passes }.
   */
  function thickenPart(part, minWall, opts) {
    opts = opts || {}; const maxPasses = opts.passes != null ? opts.passes : 3, reach = Math.max(minWall * 4, minWall + 1), limit = minWall; minWall = minWall + 0.02; // aim 0.02 mm over, so a wall that lands on the limit is never read as just under it
    const pos = part.pos, idxIn = part.idx || Uint32Array.from({ length: pos.length / 3 }, (_, i) => i), nvIn = pos.length / 3;
    const W = weldGroups(pos, 1e-4), gid = W.map, ng = W.reps.length, gp = new Float64Array(ng * 3), orig = new Float64Array(ng * 3);
    for (let g = 0; g < ng; g++) for (let a = 0; a < 3; a++) gp[g * 3 + a] = orig[g * 3 + a] = pos[W.reps[g] * 3 + a];
    const tris = []; for (let t = 0; t + 2 < idxIn.length; t += 3) { const a = gid[idxIn[t]], b = gid[idxIn[t + 1]], c = gid[idxIn[t + 2]]; if (a !== b && b !== c && a !== c && idxIn[t] < nvIn && idxIn[t + 1] < nvIn && idxIn[t + 2] < nvIn) tris.push(a, b, c); }
    const gt = Int32Array.from(tris), nt = gt.length / 3, res = { moved: 0, thinnestBefore: null, thinnestAfter: null, thinBefore: 0, thinAfter: 0, sheetLike: 0, skipped: null, passes: 0, triangles: nt };
    if (!nt) { res.skipped = "has no triangles"; return res; }
    const ep = edgeProblems(gt, ng);
    if (ep.open > 0) { res.skipped = `is not a closed solid (${ep.open} open edge${ep.open === 1 ? "" : "s"}), so inside and outside cannot be told apart — a single-sided sheet or a surface with holes cannot be thickened this way`; return res; }
    let vol = 0; for (let t = 0; t < nt; t++) { const a = gt[t * 3] * 3, b = gt[t * 3 + 1] * 3, c = gt[t * 3 + 2] * 3; vol += gp[a] * (gp[b + 1] * gp[c + 2] - gp[b + 2] * gp[c + 1]) - gp[a + 1] * (gp[b] * gp[c + 2] - gp[b + 2] * gp[c]) + gp[a + 2] * (gp[b] * gp[c + 1] - gp[b + 1] * gp[c]); }
    const sgn = vol >= 0 ? 1 : -1; // outward = sgn × (face normal by winding)
    // neighbours of each point (for smoothing) and the faces that meet at each point
    const nbCount = new Int32Array(ng + 1), vfCount = new Int32Array(ng + 1);
    for (const key of ep.edges.keys()) { nbCount[Math.floor(key / ng) + 1]++; nbCount[(key % ng) + 1]++; }
    for (let i = 0; i < gt.length; i++) vfCount[gt[i] + 1]++;
    for (let i = 0; i < ng; i++) { nbCount[i + 1] += nbCount[i]; vfCount[i + 1] += vfCount[i]; }
    const nbList = new Int32Array(nbCount[ng]), nbFill = new Int32Array(ng), vfList = new Int32Array(vfCount[ng]), vfFill = new Int32Array(ng);
    for (const key of ep.edges.keys()) { const a = Math.floor(key / ng), b = key % ng; nbList[nbCount[a] + nbFill[a]++] = b; nbList[nbCount[b] + nbFill[b]++] = a; }
    for (let t = 0; t < nt; t++) for (let k = 0; k < 3; k++) { const v = gt[t * 3 + k]; vfList[vfCount[v] + vfFill[v]++] = t; }
    const fn = new Float64Array(nt * 3), fa = new Float64Array(nt), vn = new Float64Array(ng * 3), wall = new Float64Array(ng), dirx = new Float64Array(ng * 3), moved = new Uint8Array(ng), tdir = [0, 0, 0];
    const faceNormals = () => {
      for (let t = 0; t < nt; t++) {
        const a = gt[t * 3] * 3, b = gt[t * 3 + 1] * 3, c = gt[t * 3 + 2] * 3, ux = gp[b] - gp[a], uy = gp[b + 1] - gp[a + 1], uz = gp[b + 2] - gp[a + 2], vx = gp[c] - gp[a], vy = gp[c + 1] - gp[a + 1], vz = gp[c + 2] - gp[a + 2];
        const x = uy * vz - uz * vy, y = uz * vx - ux * vz, z = ux * vy - uy * vx, l = Math.hypot(x, y, z); fa[t] = l / 2;
        if (l > 0) { fn[t * 3] = sgn * x / l; fn[t * 3 + 1] = sgn * y / l; fn[t * 3 + 2] = sgn * z / l; } else { fn[t * 3] = fn[t * 3 + 1] = fn[t * 3 + 2] = 0; }
      }
    };
    /** Wall at every point (Infinity: nothing within reach), and the outward direction of the face that measured it. Returns counts. */
    const measure = () => {
      faceNormals();
      const G = buildGrid(gp, gt, Math.max(minWall, 0.5)); let thin = 0, sheet = 0, thinnest = Infinity;
      vn.fill(0);
      for (let t = 0; t < nt; t++) for (let k = 0; k < 3; k++) { const v = gt[t * 3 + k] * 3; for (let a = 0; a < 3; a++) vn[v + a] += fn[t * 3 + a] * fa[t]; }
      for (let v = 0; v < ng; v++) { const l = Math.hypot(vn[v * 3], vn[v * 3 + 1], vn[v * 3 + 2]); if (l > 0) { vn[v * 3] /= l; vn[v * 3 + 1] /= l; vn[v * 3 + 2] /= l; } }
      for (let v = 0; v < ng; v++) {
        let best = Infinity, sheetHit = false; const o = [gp[v * 3], gp[v * 3 + 1], gp[v * 3 + 2]], seen = [];
        for (let k = vfCount[v]; k < vfCount[v + 1] && seen.length < 8; k++) {
          const t = vfList[k], nx = fn[t * 3], ny = fn[t * 3 + 1], nz = fn[t * 3 + 2]; if (nx === 0 && ny === 0 && nz === 0) continue;
          if (seen.some((s) => s[0] * nx + s[1] * ny + s[2] * nz > 0.99)) continue; seen.push([nx, ny, nz]);
          tdir[0] = -nx; tdir[1] = -ny; tdir[2] = -nz; const h = rayHit(G, o, tdir, reach, v);
          if (!Number.isFinite(h.t)) continue;
          const hd = fn[h.tri * 3] * tdir[0] + fn[h.tri * 3 + 1] * tdir[1] + fn[h.tri * 3 + 2] * tdir[2];
          if (hd > 0.2) { if (h.t < best) { best = h.t; dirx[v * 3] = nx; dirx[v * 3 + 1] = ny; dirx[v * 3 + 2] = nz; } } else if (hd < -0.2 && h.t < minWall) sheetHit = true; // met a face that looks the same way: a thin sheet, not a wall
        }
        wall[v] = best; if (best < thinnest) thinnest = best;
        if (best < limit - 1e-6) thin++; else if (sheetHit && !Number.isFinite(best)) sheet++;
      }
      return { thin, sheet, thinnest: Number.isFinite(thinnest) ? thinnest : null };
    };
    const triFlips = () => { // faces whose normal turned (against where it was before the push)
      const bad = []; for (let t = 0; t < nt; t++) {
        const a = gt[t * 3] * 3, b = gt[t * 3 + 1] * 3, c = gt[t * 3 + 2] * 3, ux = gp[b] - gp[a], uy = gp[b + 1] - gp[a + 1], uz = gp[b + 2] - gp[a + 2], vx = gp[c] - gp[a], vy = gp[c + 1] - gp[a + 1], vz = gp[c + 2] - gp[a + 2];
        const x = sgn * (uy * vz - uz * vy), y = sgn * (uz * vx - ux * vz), z = sgn * (ux * vy - uy * vx), l = Math.hypot(x, y, z);
        if (!(l > 0) || (x * fn[t * 3] + y * fn[t * 3 + 1] + z * fn[t * 3 + 2]) / l < 0.2) bad.push(t);
      } return bad;
    };
    for (let pass = 0; pass <= maxPasses; pass++) {
      const m = measure();
      if (pass === 0) { res.thinnestBefore = m.thinnest; res.thinBefore = m.thin; res.sheetLike = m.sheet; }
      res.thinnestAfter = m.thinnest; res.thinAfter = m.thin; res.passes = pass;
      if (m.thin === 0 || pass === maxPasses) break;
      // how far each thin point must move, then spread it to the neighbours (a point is never pushed less than it needs)
      const raw = new Float64Array(ng); let any = false;
      for (let v = 0; v < ng; v++) if (wall[v] < limit - 1e-6) {
        const c = clamp(vn[v * 3] * dirx[v * 3] + vn[v * 3 + 1] * dirx[v * 3 + 1] + vn[v * 3 + 2] * dirx[v * 3 + 2], 0.35, 1);
        raw[v] = Math.min(minWall, ((minWall - wall[v]) / 2) / c); any = true;
      }
      if (!any) break;
      let amt = Float64Array.from(raw);
      for (let it = 0; it < 3; it++) {
        const nxt = new Float64Array(ng);
        for (let v = 0; v < ng; v++) { // only neighbours on the same smooth surface (normals within ~45°) share the push, so the sides of a thin plate are not dragged along with its top
          let s = 0, n = 0; for (let k = nbCount[v]; k < nbCount[v + 1]; k++) { const w = nbList[k]; if (vn[v * 3] * vn[w * 3] + vn[v * 3 + 1] * vn[w * 3 + 1] + vn[v * 3 + 2] * vn[w * 3 + 2] > 0.7) { s += amt[w]; n++; } }
          nxt[v] = Math.max(raw[v], n ? (s / n) * 0.8 : 0);
        }
        amt = nxt;
      }
      const base = Float64Array.from(gp); let scale = 1, ok = false;
      for (let tries = 0; tries < 8 && !ok; tries++) {
        for (let v = 0; v < ng; v++) for (let a = 0; a < 3; a++) gp[v * 3 + a] = base[v * 3 + a] + vn[v * 3 + a] * amt[v] * scale;
        const bad = triFlips();
        if (!bad.length) { ok = true; break; }
        for (const t of bad) for (let k = 0; k < 3; k++) amt[gt[t * 3 + k]] *= 0.5; // halve what those corners move and try again
      }
      if (!ok) { gp.set(base); break; } // could not move without flipping a face: leave as it was
      for (let v = 0; v < ng; v++) if (amt[v] > 1e-7) moved[v] = 1;
    }
    let mv = 0; for (let v = 0; v < ng; v++) if (moved[v]) mv++;
    res.moved = mv;
    if (mv) for (let i = 0; i < nvIn; i++) { const g = gid[i]; for (let a = 0; a < 3; a++) pos[i * 3 + a] += gp[g * 3 + a] - orig[g * 3 + a]; }
    return res;
  }

  // ------------------------------------------------------------------ everything, in order
  /** The ready-made beds (same list as the Print check tab): [label, x, y, z]. */
  const BEDS = [["Ender 3 / similar (220×250×220)", 220, 250, 220], ["Bambu Lab (256×256×256)", 256, 256, 256], ["Prusa MK4 (250×210×210)", 250, 210, 210], ["Small printer (180³)", 180, 180, 180], ["Large printer (300×300×400)", 300, 300, 400]];
  const fmt = (v) => (Math.abs(v) < 0.05 ? "under 0.1" : (Math.round(v * 10) / 10).toFixed(1));
  const sizeText = (s) => `${fmt(s[0])} × ${fmt(s[1])} × ${fmt(s[2])} mm`;
  /**
   * Run the four steps on model `m` (changed in place; apply it to a clone). opts: bed [x,y,z], minWall, margin, scaleUp,
   * steps { clean, scale, place, thicken } (each default true). Returns the report { bed, minWall, steps: {...}, lines: [plain words] }.
   */
  function makePrintable(m, opts) {
    opts = opts || {}; const bed = (opts.bed || [220, 250, 220]).map((v) => num(v, 220)), minWall = num(opts.minWall, 1.2), margin = num(opts.margin, 2);
    const on = Object.assign({ clean: true, scale: true, place: true, thicken: true }, opts.steps || {});
    if (!m.parts || !m.parts.length) throw new Error("The model is empty.");
    const rep = { bed, minWall, margin, steps: {}, lines: [] }, L = rep.lines;
    if (on.clean) {
      const tot = { trianglesBefore: 0, trianglesAfter: 0, verticesBefore: 0, verticesAfter: 0, zeroArea: 0, collapsedByWeld: 0, unusedVertices: 0, weldedVertices: 0 }, keep = [];
      for (const p of m.parts) {
        const c = cleanMesh({ pos: p.pos, idx: p.idx }, 1e-4); for (const k of Object.keys(tot)) tot[k] += c.stats[k] || 0;
        if (c.idx.length) {
          // (cleaning also renumbers the points: a part with nothing to clean is left exactly as it is, so its pictures stay; otherwise they no longer fit)
          const same = !c.stats.removedTriangles && c.stats.verticesAfter === p.pos.length / 3 && p.uv;
          if (!same) { if (p.uv) { if (p.map || p.maps) L.push(`The pictures of “${p.name}” were taken off: joining its points changed the surface they were made for.`); C.dropPictures(p); } p.pos = c.pos; p.idx = c.idx; }
          keep.push(p);
        } else L.push(`The part “${p.name}” had no real triangles left after cleaning, so it was removed.`);
      }
      if (!keep.length) throw new Error("Nothing was left after removing empty triangles.");
      m.parts = keep; tot.removedTriangles = tot.trianglesBefore - tot.trianglesAfter; rep.steps.clean = tot;
      L.push(`Clean: removed ${tot.removedTriangles.toLocaleString("en-US")} empty triangle${tot.removedTriangles === 1 ? "" : "s"} (${tot.zeroArea.toLocaleString("en-US")} with no area, ${tot.collapsedByWeld.toLocaleString("en-US")} that collapsed when points were joined), joined ${tot.weldedVertices.toLocaleString("en-US")} duplicate point${tot.weldedVertices === 1 ? "" : "s"}, dropped ${tot.unusedVertices.toLocaleString("en-US")} unused point${tot.unusedVertices === 1 ? "" : "s"}. ${tot.trianglesAfter.toLocaleString("en-US")} triangles remain.`);
    }
    if (on.scale) {
      const b = boxOfParts(m.parts), f = fitScale(b.size, bed, { margin, scaleUp: !!opts.scaleUp });
      if (f.error) { rep.steps.scale = { factor: 1, applied: false, error: f.error }; L.push("Scale: " + f.error); }
      else {
        if (f.applied) scaleParts(m.parts, f.factor);
        rep.steps.scale = { factor: f.factor, before: b.size, after: f.size, applied: f.applied };
        L.push(f.applied ? `Scale: ${f.factor < 1 ? "shrunk" : "enlarged"} every part to ${(f.factor * 100).toFixed(f.factor < 0.1 ? 2 : 1)}% of its size (factor ${r3(f.factor)}) to fit the ${bed[0]} × ${bed[1]} × ${bed[2]} mm bed with ${margin} mm to spare: ${sizeText(b.size)} → ${sizeText(f.size)}.`
          : `Scale: left at ${sizeText(b.size)}; it already fits the bed${f.needed > 1 ? " (tick “also scale up” to make it bigger)" : ""}.`);
      }
    }
    if (on.place) { const d = placeParts(m.parts); rep.steps.place = { moved: d }; L.push(`Place: put on the floor and centred over the bed (moved ${r2(d[0])}, ${r2(d[1])}, ${r2(d[2])} mm).`); }
    if (on.thicken) {
      const th = { parts: [], moved: 0, thinnestBefore: null, thinnestAfter: null, thinBefore: 0, thinAfter: 0, skipped: [], sheetLike: 0 };
      for (const p of m.parts) {
        const r = thickenPart(p, minWall); r.name = p.name; th.parts.push(r);
        if (r.skipped) { th.skipped.push(`“${p.name}” ${r.skipped}`); continue; }
        th.moved += r.moved; th.thinBefore += r.thinBefore; th.thinAfter += r.thinAfter; th.sheetLike += r.sheetLike;
        if (r.thinnestBefore != null) th.thinnestBefore = th.thinnestBefore == null ? r.thinnestBefore : Math.min(th.thinnestBefore, r.thinnestBefore);
        if (r.thinnestAfter != null) th.thinnestAfter = th.thinnestAfter == null ? r.thinnestAfter : Math.min(th.thinnestAfter, r.thinnestAfter);
      }
      rep.steps.thicken = th;
      if (th.thinBefore === 0 && !th.skipped.length && !th.sheetLike) L.push(`Thin walls: none found under ${minWall} mm (thinnest ${th.thinnestBefore == null ? "over " + fmt(Math.max(minWall * 4, minWall + 1)) : fmt(th.thinnestBefore)} mm); nothing moved.`);
      else {
        if (th.thinBefore) L.push(`Thin walls: ${th.thinBefore.toLocaleString("en-US")} point${th.thinBefore === 1 ? "" : "s"} sat on walls under ${minWall} mm (thinnest ${fmt(th.thinnestBefore)} mm). Moved ${th.moved.toLocaleString("en-US")} point${th.moved === 1 ? "" : "s"} outwards; thinnest wall now ${th.thinnestAfter == null ? "over " + fmt(Math.max(minWall * 4, minWall + 1)) : fmt(th.thinnestAfter)} mm.`);
        if (th.thinAfter) L.push(`Still thin: ${th.thinAfter.toLocaleString("en-US")} point${th.thinAfter === 1 ? "" : "s"} could not be thickened without turning a face inside out, so those spots are still under ${minWall} mm. Make that part of the model thicker by hand.`);
        if (th.sheetLike) L.push(`Cannot thicken: ${th.sheetLike.toLocaleString("en-US")} point${th.sheetLike === 1 ? "" : "s"} lie on a thin single-sided sheet (a surface with another surface of the same part right next to it, facing the same way). A sheet has no inside to grow into.`);
        for (const s of th.skipped) L.push(`Cannot thicken: ${s}.`);
      }
    }
    return rep;
  }

  PR.weldGroups = weldGroups; PR.cleanMesh = cleanMesh; PR.fitScale = fitScale; PR.scaleParts = scaleParts; PR.placeParts = placeParts; PR.boxOfParts = boxOfParts;
  PR.thickenPart = thickenPart; PR.makePrintable = makePrintable; PR.BEDS = BEDS; PR.lastReport = null; PR.edgeProblems = edgeProblems;

  // ------------------------------------------------------------------ the replayable edit
  if (C && C.registerOp) {
    C.registerOp("make_printable", {
      doc: "Get the whole model ready for a 3D printer in one go: clean (remove empty triangles, join duplicate points), scale down to fit the print bed (bed_x, bed_y, bed_z in mm; default 220×250×220; scale_up:true also enlarges; margin mm to spare, default 2), put it on the floor and centre it, then thicken walls thinner than min_wall mm (default 1.2). Set clean, scale, place or thicken to false to skip a step.",
      args: { bed_x: "number", bed_y: "number", bed_z: "number", min_wall: "number", margin: "number", scale_up: "boolean", clean: "boolean", scale: "boolean", place: "boolean", thicken: "boolean" }
    }, (m, op) => {
      const rep = makePrintable(m, { bed: [num(op.bed_x, 220), num(op.bed_y, 250), num(op.bed_z, 220)], minWall: num(op.min_wall, 1.2), margin: num(op.margin, 2), scaleUp: op.scale_up === true, steps: { clean: op.clean !== false, scale: op.scale !== false, place: op.place !== false, thicken: op.thicken !== false } });
      PR.lastReport = rep; return m;
    }, false);
    if (C.EXTRA_CHECK) C.EXTRA_CHECK.make_printable = (op) => (op.min_wall !== undefined && !(op.min_wall >= 0.1 && op.min_wall <= 10) ? "make_printable.min_wall must be between 0.1 and 10 mm" : [op.bed_x, op.bed_y, op.bed_z].some((v) => v !== undefined && !(v >= 20 && v <= 5000)) ? "make_printable bed sizes must be between 20 and 5000 mm" : op.margin !== undefined && !(op.margin >= 0 && op.margin <= 50) ? "make_printable.margin must be between 0 and 50 mm" : null);
  }

  if (typeof module !== "undefined" && module.exports) module.exports = PR;
  if (typeof window !== "undefined") window.SyokMesh3DPrintReady = PR;

  // ------------------------------------------------------------------ the dialog (browser only)
  if (typeof window !== "undefined" && window.SyokMesh3DExt) {
    const CSS = `.m3pr-back{position:fixed;inset:0;z-index:100000;display:grid;place-items:center;padding:14px;background:rgba(7,5,14,.8);backdrop-filter:blur(6px)}
.m3pr{width:min(640px,100%);max-height:92vh;overflow:auto;padding:16px;border-radius:20px;border:1px solid rgba(168,85,247,.5);background:#0E0A1C;color:#E8E4F5;font:13px/1.45 system-ui,sans-serif;box-shadow:0 0 40px rgba(124,58,237,.45)}
.m3pr h2{margin:0 0 4px;font-size:15px}.m3pr p{margin:0 0 10px;color:#B9B0D6}
.m3pr label{display:block;margin:8px 0 3px;font-weight:600}.m3pr select,.m3pr input[type=number]{width:100%;height:32px;padding:0 8px;border-radius:10px;border:1px solid rgba(168,85,247,.45);background:#07050E;color:inherit;font:inherit}
.m3pr .chk{display:flex;gap:8px;align-items:flex-start;margin:6px 0;font-weight:400}.m3pr .chk input{margin-top:3px}
.m3pr .row{display:flex;gap:8px;margin-top:12px;flex-wrap:wrap}
.m3pr button{height:32px;padding:0 14px;border:0;border-radius:999px;background:linear-gradient(90deg,#7C3AED,#6366F1);color:#fff;font:inherit;font-weight:700;cursor:pointer}
.m3pr button.alt{background:rgba(124,58,237,.14);border:1px solid rgba(168,85,247,.5)}.m3pr button:disabled{opacity:.5;cursor:default}
.m3pr table{width:100%;border-collapse:collapse;margin:8px 0}.m3pr td,.m3pr th{padding:4px 6px;border-bottom:1px solid rgba(168,85,247,.25);text-align:left;vertical-align:top}
.m3pr .ok{color:#7EE787}.m3pr .bad{color:#FFB86B}.m3pr ul{margin:6px 0;padding-left:18px}`;
    const el = (tag, attrs, html) => { const e = document.createElement(tag); for (const k in attrs || {}) e.setAttribute(k, attrs[k]); if (html != null) e.textContent = html; return e; };
    const summary = (chk, bed, minWall) => {
      const tri = chk.parts.reduce((s, p) => s + (p.triangles || 0), 0), walls = chk.parts.map((p) => p.wall && p.wall.min).filter((v) => v != null);
      const probs = chk.issues.filter((i) => i.level !== "info");
      return { size: chk.size, tri, thinnest: walls.length ? Math.min(...walls) : null, errors: probs.filter((i) => i.level === "error").length, warns: probs.filter((i) => i.level === "warn").length, texts: probs.map((i) => i.text), bed, minWall };
    };
    window.SyokMesh3DExt.add({
      id: "make-printable", menu: "Tools", label: "🖨 Make printable…",
      run(api, ctx) {
        if (!ctx.needModel()) return;
        const Pro = window.SyokMesh3DPro, cur = () => (window.SyokMesh3D && window.SyokMesh3D.api().S.hist ? window.SyokMesh3D.api().S.hist.model : api.S.hist.model);
        if (document.getElementById("m3prBack")) return;
        if (!document.getElementById("m3prCss")) { const s = el("style", { id: "m3prCss" }); s.textContent = CSS; document.head.appendChild(s); }
        const back = el("div", { id: "m3prBack", class: "m3pr-back" }), box = el("div", { class: "m3pr", role: "dialog", "aria-modal": "true", "aria-labelledby": "m3prT" }); back.appendChild(box);
        const close = () => { document.removeEventListener("keydown", onKey, true); back.remove(); }, onKey = (e) => { if (e.key === "Escape") { e.preventDefault(); e.stopPropagation(); close(); } };
        document.addEventListener("keydown", onKey, true); back.addEventListener("mousedown", (e) => { if (e.target === back) close(); });
        const h = el("h2", { id: "m3prT" }, "🖨 Make printable"); box.appendChild(h);
        box.appendChild(el("p", {}, "Gets the model ready for a 3D printer in one click: tidies the mesh, shrinks it to fit your printer, puts it flat on the floor and thickens walls that are too thin to print. You can undo it with the Undo button."));
        box.appendChild(el("label", { for: "m3prBed" }, "Your printer"));
        const sel = el("select", { id: "m3prBed" }); BEDS.forEach((b, i) => sel.appendChild(el("option", { value: String(i) }, b[0]))); box.appendChild(sel);
        box.appendChild(el("label", { for: "m3prWall" }, "Thinnest wall allowed (mm)"));
        const wall = el("input", { id: "m3prWall", type: "number", min: "0.2", max: "5", step: "0.1", value: "1.2" }); box.appendChild(wall);
        const steps = [["clean", "Clean up: remove empty triangles and join doubled points", true], ["scale", "Shrink to fit the printer (with 2 mm to spare)", true], ["place", "Put on the floor and centre it", true], ["thicken", "Thicken walls thinner than the limit above", true], ["up", "Also make it bigger if it is much smaller than the printer", false]], cb = {};
        for (const [k, text, on] of steps) { const row = el("div", { class: "chk" }), c = el("input", { type: "checkbox", id: "m3prC" + k }); if (on) c.checked = true; cb[k] = c; row.appendChild(c); row.appendChild(el("label", { for: "m3prC" + k, style: "margin:0;font-weight:400" }, text)); box.appendChild(row); }
        const out = el("div", { id: "m3prOut", "aria-live": "polite" }); const go = el("button", { type: "button", id: "m3prGo" }, "Make printable"), cl = el("button", { type: "button", class: "alt" }, "Close");
        const row = el("div", { class: "row" }); row.appendChild(go); row.appendChild(cl); box.appendChild(row); box.appendChild(out); cl.onclick = close;
        go.onclick = () => {
          const b = BEDS[+sel.value], minWall = clamp(num(parseFloat(wall.value), 1.2), 0.2, 5), bed = [b[1], b[2], b[3]];
          go.disabled = true; out.textContent = "Working… big models can take a few seconds."; PR.lastReport = null;
          setTimeout(() => {
            let before = null, after = null;
            try { before = summary(Pro.printCheck(cur(), { bed, minWall }), bed, minWall); } catch (e) { before = null; }
            const ok = ctx.run([{ op: "make_printable", bed_x: bed[0], bed_y: bed[1], bed_z: bed[2], min_wall: minWall, scale_up: cb.up.checked, clean: cb.clean.checked, scale: cb.scale.checked, place: cb.place.checked, thicken: cb.thicken.checked }], "Made the model printable");
            const rep = PR.lastReport; go.disabled = false;
            if (ok === false || !rep) { out.textContent = "Nothing was changed. The note at the top of the studio says why."; return; }
            try { after = summary(Pro.printCheck(cur(), { bed, minWall }), bed, minWall); } catch (e) { after = null; }
            out.textContent = "";
            const ul = el("ul"); rep.lines.forEach((t) => ul.appendChild(el("li", {}, t))); out.appendChild(el("p", {}, "What was done:")); out.appendChild(ul);
            if (before && after) {
              const tb = el("table"), add = (name, a, c, good) => { const tr = el("tr"); tr.appendChild(el("td", {}, name)); tr.appendChild(el("td", {}, a)); tr.appendChild(el("td", { class: good ? "ok" : "bad" }, c)); tb.appendChild(tr); };
              const head = el("tr"); ["", "Before", "After"].forEach((t) => head.appendChild(el("th", {}, t))); tb.appendChild(head);
              add("Size", sizeText(before.size), sizeText(after.size), true);
              add("Triangles", before.tri.toLocaleString("en-US"), after.tri.toLocaleString("en-US"), true);
              add("Thinnest wall", before.thinnest == null ? "not measured / fine" : fmt(before.thinnest) + " mm", after.thinnest == null ? "not measured / fine" : fmt(after.thinnest) + " mm", after.thinnest == null || after.thinnest >= minWall - 0.05);
              add("Print check problems", `${before.errors} error${before.errors === 1 ? "" : "s"}, ${before.warns} warning${before.warns === 1 ? "" : "s"}`, `${after.errors} error${after.errors === 1 ? "" : "s"}, ${after.warns} warning${after.warns === 1 ? "" : "s"}`, after.errors + after.warns === 0);
              out.appendChild(tb);
              if (after.texts.length) { out.appendChild(el("p", {}, "Still to fix by hand (from the print check):")); const u2 = el("ul"); after.texts.slice(0, 6).forEach((t) => u2.appendChild(el("li", {}, t))); out.appendChild(u2); } else out.appendChild(el("p", { class: "ok" }, "The print check finds no problems now."));
            } else out.appendChild(el("p", {}, "Open the Print check tab to see the full before/after check."));
          }, 30);
        };
        document.body.appendChild(back); sel.focus();
      }
    });
  }
})(typeof window !== "undefined" ? window : globalThis);
