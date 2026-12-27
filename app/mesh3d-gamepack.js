/*
 * Syok AI — 🧊 3D Studio: "🎮 Game-ready pack…" (Export menu) — one ZIP for a game engine: four detail levels + one collision shape + a small pack.json.
 * Written for this studio, MIT licence. Clean-room: written from general geometry knowledge; no other product's code was looked at or copied, and no
 * third-party library is used (the triangle reduction is this studio's own engine in mesh3d-reduce.js, the zip writer is in mesh3d-pro-core.js).
 *
 *   quickHull(points, opt)           the smallest convex shape around a cloud of points (quickhull, written from scratch, in 64-bit numbers). Takes duplicate,
 *                                    collinear and coplanar points in its stride; says so in plain words when the points are one point, one line or one flat sheet.
 *   hullCheck(points, hull, tol)     independent proof: the biggest distance any input point sticks out of any face, the biggest dent (non-convexity), is the
 *                                    surface closed (Euler number 2), volume
 *   simplifyHull(hull, maxFaces)     at most `maxFaces` flat sides. Method: the new shape is the overlap of a SUBSET of the hull's own face planes (each plane
 *                                    keeps every point on its inner side, so every input point is still inside); planes are dropped one at a time, always the
 *                                    one that adds the least volume; the overlap is computed through the dual hull (plane → point), so it needs no extra library
 *   collisionHull(points, {maxFaces}) both of the above, with the numbers the dialog shows
 *   buildLods(parts, hooks)          LOD0 (the original) and LOD1..3 (≈50 %, 25 %, 10 % of the triangles) with the reduce engine, plus each level's largest shape deviation in mm
 *   encodeGlb(model) / readGlbInfo   a plain GLB writer (only used when the studio's own exporter is not there) and a reader that counts what a GLB holds
 *   makePack(model, parts, opts)     everything above + the ZIP bytes + pack.json, every file read back and checked
 *   op gamepack_preview              (data-carrying) adds the hull as a see-through part — only when the user asks for it in the dialog
 *
 * Units are millimetres, y up. The .glb files store metres (the glTF standard); pack.json says so. Same input → same bytes (nothing random, no clock).
 * Honest limits (also shown in the dialog): the hull is ONE convex piece, so a hollow or L-shaped object gets a loose fit; detail levels come from triangle
 * reduction and do not keep paint strokes (or texture pictures: colour and material values are kept); a part that is not watertight still gets its detail levels
 * but no fit number.
 */
(function (root) {
  "use strict";
  const req = (f) => (typeof require !== "undefined" ? (function () { try { return require(f); } catch (e) { return null; } })() : null);
  const C = root.SyokMesh3DCore || req("./mesh3d-core.js");
  const R = root.SyokMesh3DReduce || req("./mesh3d-reduce.js");
  const PRO = () => root.SyokMesh3DPro || req("./mesh3d-pro-core.js");
  const triIdx = (p) => p.idx || Uint32Array.from({ length: p.pos.length / 3 }, (_, i) => i);
  const LIMITS = { MAX_TRIS: 300000, MIN_FACES: 4, MAX_FACES: 256, DEFAULT_FACES: 64, FRACTIONS: [1, 0.5, 0.25, 0.1] };
  const PREVIEW_SUFFIX = " (hull preview)";
  const hasStrokes = (p) => !!(p.paint && Array.isArray(p.paint.chunks) && p.paint.chunks.length);
  const safeName = (s) => { const t = String(s || "model").replace(/\.(glb|gltf|obj|stl|ply)$/i, "").replace(/[^A-Za-z0-9._-]+/g, "_").replace(/^[._]+|[._]+$/g, ""); return t.slice(0, 60) || "model"; };

  // ------------------------------------------------------------------ 1. quickhull
  const EPS64 = 2.220446049250313e-16;
  /**
   * Convex hull of points (flat x,y,z list). → { ok:true, pos (Float64Array of hull points), src (index of each in the input), idx (Uint32Array triangles, facing outwards) }
   * or { ok:false, reason: "few" | "same" | "line" | "flat" | "number" | "numeric", message }.
   */
  function quickHull(src, opt) {
    const n = (src.length / 3) | 0, fail = (reason, message) => ({ ok: false, reason, message });
    if (n < 4) return fail("few", "Need at least 4 points to make a solid shape.");
    const P = new Float64Array(n * 3); for (let i = 0; i < n * 3; i++) { const v = src[i]; if (!Number.isFinite(v)) return fail("number", "A point is not a number."); P[i] = v; }
    const mn = [Infinity, Infinity, Infinity], mx = [-Infinity, -Infinity, -Infinity]; const lo = [0, 0, 0], hi = [0, 0, 0];
    for (let i = 0; i < n; i++) for (let k = 0; k < 3; k++) { const v = P[i * 3 + k]; if (v < mn[k]) { mn[k] = v; lo[k] = i; } if (v > mx[k]) { mx[k] = v; hi[k] = i; } }
    const ext = Math.max(mx[0] - mn[0], mx[1] - mn[1], mx[2] - mn[2]); if (!(ext > 0)) return fail("same", "All points are in the same place.");
    const sumAbs = Math.max(Math.abs(mn[0]), Math.abs(mx[0])) + Math.max(Math.abs(mn[1]), Math.abs(mx[1])) + Math.max(Math.abs(mn[2]), Math.abs(mx[2]));
    const baseEps = opt && opt.eps > 0 ? opt.eps : Math.max(3 * EPS64 * sumAbs, 1e-10 * ext);
    let last = null;
    for (let attempt = 0; attempt < 3; attempt++) { // a numerical hiccup (very unlucky coplanar mess) is retried with a looser "same plane" distance
      const r = hullOnce(P, n, lo, hi, baseEps * Math.pow(30, attempt), ext); if (r.ok || r.reason === "line" || r.reason === "flat" || r.reason === "same") return r; last = r;
    }
    return last;
  }
  function hullOnce(P, n, lo, hi, eps, ext) {
    const fail = (reason, message) => ({ ok: false, reason, message });
    const cand = [lo[0], hi[0], lo[1], hi[1], lo[2], hi[2]]; let i0 = -1, i1 = -1, bd = -1;
    for (let a = 0; a < 6; a++) for (let b = a + 1; b < 6; b++) { const dx = P[cand[a] * 3] - P[cand[b] * 3], dy = P[cand[a] * 3 + 1] - P[cand[b] * 3 + 1], dz = P[cand[a] * 3 + 2] - P[cand[b] * 3 + 2], d = dx * dx + dy * dy + dz * dz; if (d > bd) { bd = d; i0 = cand[a]; i1 = cand[b]; } }
    if (!(Math.sqrt(bd) > eps)) return fail("same", "All points are in the same place.");
    const ux = P[i1 * 3] - P[i0 * 3], uy = P[i1 * 3 + 1] - P[i0 * 3 + 1], uz = P[i1 * 3 + 2] - P[i0 * 3 + 2], ul2 = ux * ux + uy * uy + uz * uz; let i2 = -1; bd = -1;
    for (let i = 0; i < n; i++) { const wx = P[i * 3] - P[i0 * 3], wy = P[i * 3 + 1] - P[i0 * 3 + 1], wz = P[i * 3 + 2] - P[i0 * 3 + 2], cx = uy * wz - uz * wy, cy = uz * wx - ux * wz, cz = ux * wy - uy * wx, d = (cx * cx + cy * cy + cz * cz) / ul2; if (d > bd) { bd = d; i2 = i; } }
    if (!(Math.sqrt(bd) > eps)) return fail("line", "All points lie on one straight line, so there is no solid shape to wrap.");
    const vx = P[i2 * 3] - P[i0 * 3], vy = P[i2 * 3 + 1] - P[i0 * 3 + 1], vz = P[i2 * 3 + 2] - P[i0 * 3 + 2]; let nx = uy * vz - uz * vy, ny = uz * vx - ux * vz, nz = ux * vy - uy * vx; const nl = Math.hypot(nx, ny, nz); nx /= nl; ny /= nl; nz /= nl;
    let i3 = -1; bd = -1; for (let i = 0; i < n; i++) { const d = Math.abs(nx * (P[i * 3] - P[i0 * 3]) + ny * (P[i * 3 + 1] - P[i0 * 3 + 1]) + nz * (P[i * 3 + 2] - P[i0 * 3 + 2])); if (d > bd) { bd = d; i3 = i; } }
    if (!(bd > eps)) return fail("flat", "All points lie on one flat sheet, so there is no solid shape to wrap.");
    // faces
    const faces = []; let stamp = 0;
    const mk = (a, b, c) => {
      const ax = P[a * 3], ay = P[a * 3 + 1], az = P[a * 3 + 2], e1x = P[b * 3] - ax, e1y = P[b * 3 + 1] - ay, e1z = P[b * 3 + 2] - az, e2x = P[c * 3] - ax, e2y = P[c * 3 + 1] - ay, e2z = P[c * 3 + 2] - az;
      let x = e1y * e2z - e1z * e2y, y = e1z * e2x - e1x * e2z, z = e1x * e2y - e1y * e2x; const l = Math.hypot(x, y, z); if (!(l > 0)) throw new Error("flat face");
      x /= l; y /= l; z /= l; const f = { a, b, c, nx: x, ny: y, nz: z, d: x * ax + y * ay + z * az, nb: [null, null, null], out: [], far: -1, farD: 0, alive: true, mark: 0, nmark: 0 }; faces.push(f); return f;
    };
    const cx = (P[i0 * 3] + P[i1 * 3] + P[i2 * 3] + P[i3 * 3]) / 4, cy = (P[i0 * 3 + 1] + P[i1 * 3 + 1] + P[i2 * 3 + 1] + P[i3 * 3 + 1]) / 4, cz = (P[i0 * 3 + 2] + P[i1 * 3 + 2] + P[i2 * 3 + 2] + P[i3 * 3 + 2]) / 4;
    const tet = []; for (const [a, b, c] of [[i0, i1, i2], [i0, i1, i3], [i0, i2, i3], [i1, i2, i3]]) { let f = mk(a, b, c); if (f.nx * cx + f.ny * cy + f.nz * cz - f.d > 0) { faces.pop(); f = mk(a, c, b); } tet.push(f); }
    const edgeOwner = new Map(), nn = n; for (const f of tet) for (let e = 0; e < 3; e++) { const a = [f.a, f.b, f.c][e], b = [f.a, f.b, f.c][(e + 1) % 3]; edgeOwner.set(a * nn + b, [f, e]); }
    for (const f of tet) for (let e = 0; e < 3; e++) { const a = [f.a, f.b, f.c][e], b = [f.a, f.b, f.c][(e + 1) % 3], o = edgeOwner.get(b * nn + a); if (!o) throw new Error("tetra"); f.nb[e] = o[0]; }
    const dist = (f, i) => f.nx * P[i * 3] + f.ny * P[i * 3 + 1] + f.nz * P[i * 3 + 2] - f.d;
    const put = (f, i, d) => { f.out.push(i); if (d > f.farD) { f.farD = d; f.far = i; } };
    const inTet = new Set([i0, i1, i2, i3]);
    for (let i = 0; i < n; i++) { if (inTet.has(i)) continue; let bf = null, bd2 = eps; for (const f of tet) { const d = dist(f, i); if (d > bd2) { bd2 = d; bf = f; } } if (bf) put(bf, i, bd2); }
    const stack = tet.filter((f) => f.out.length);
    while (stack.length) {
      const f0 = stack.pop(); if (!f0.alive || !f0.out.length) continue; const eye = f0.far; stamp++;
      const vis = [f0]; f0.mark = stamp; const st = [f0];
      while (st.length) { const g = st.pop(); for (let e = 0; e < 3; e++) { const h = g.nb[e]; if (h.mark === stamp || h.nmark === stamp) continue; if (dist(h, eye) > eps) { h.mark = stamp; vis.push(h); st.push(h); } else h.nmark = stamp; } }
      const startOf = new Map(), endOf = new Map(), news = [];
      for (const g of vis) for (let e = 0; e < 3; e++) {
        const h = g.nb[e]; if (h.mark === stamp) continue; const a = e === 0 ? g.a : e === 1 ? g.b : g.c, b = e === 0 ? g.b : e === 1 ? g.c : g.a; let j = -1; for (let q = 0; q < 3; q++) if (h.nb[q] === g) { j = q; break; } if (j < 0) throw new Error("adjacency");
        const nf = mk(a, b, eye); nf.nb[0] = h; h.nb[j] = nf; if (startOf.has(a) || endOf.has(b)) throw new Error("horizon"); startOf.set(a, nf); endOf.set(b, nf); news.push(nf);
      }
      for (const nf of news) { const s = startOf.get(nf.b), e2 = endOf.get(nf.a); if (!s || !e2) throw new Error("horizon"); nf.nb[1] = s; nf.nb[2] = e2; }
      const rim = []; for (const nf of news) if (rim.indexOf(nf.nb[0]) < 0) rim.push(nf.nb[0]);
      for (const g of vis) { g.alive = false; for (const i of g.out) { if (i === eye) continue; let placed = false; let bf = null, bd2 = eps; for (const nf of news) { const d = dist(nf, i); if (d > bd2) { bd2 = d; bf = nf; } } if (bf) { put(bf, i, bd2); placed = true; } if (!placed) for (const h of rim) { const d = dist(h, i); if (d > eps) { const was = h.out.length; put(h, i, d); if (!was) stack.push(h); break; } } } g.out = []; }
      for (const nf of news) if (nf.out.length) stack.push(nf);
    }
    const keep = faces.filter((f) => f.alive), id = new Map(), srcIdx = []; const tri = new Uint32Array(keep.length * 3);
    keep.forEach((f, k) => { [f.a, f.b, f.c].forEach((v, q) => { let t = id.get(v); if (t === undefined) { t = srcIdx.length; id.set(v, t); srcIdx.push(v); } tri[k * 3 + q] = t; }); });
    const pos = new Float64Array(srcIdx.length * 3); srcIdx.forEach((v, k) => { pos[k * 3] = P[v * 3]; pos[k * 3 + 1] = P[v * 3 + 1]; pos[k * 3 + 2] = P[v * 3 + 2]; });
    const hull = { ok: true, pos, src: Int32Array.from(srcIdx), idx: tri, eps };
    const chk = hullCheck(null, hull, 0, { sample: 48 }); if (!chk.closed || !(chk.volume > 0) || chk.dent > Math.max(eps * 50, 1e-6 * ext)) return { ok: false, reason: "numeric", message: "The hull could not be built reliably for these points." };
    return hull;
  }

  /** Measure a hull independently of how it was built. points may be null (then only the hull itself is checked). → { closed, euler, volume, area, dent, outside } (dent: the largest a hull point lies above any face plane; outside: the largest an input point lies above any face plane; both in mm, ≤ 0 is perfect) */
  function hullCheck(points, hull, tol, o) {
    const pos = hull.pos, idx = hull.idx, nt = idx.length / 3, nv = pos.length / 3, ed = new Map(); let vol = 0, area = 0; const pl = new Float64Array(nt * 4);
    for (let t = 0; t < nt; t++) {
      const a = idx[t * 3], b = idx[t * 3 + 1], c = idx[t * 3 + 2];
      for (let e = 0; e < 3; e++) { const p = idx[t * 3 + e], q = idx[t * 3 + (e + 1) % 3], k = p * nv + q; ed.set(k, (ed.get(k) || 0) + 1); }
      const ax = pos[a * 3], ay = pos[a * 3 + 1], az = pos[a * 3 + 2], bx = pos[b * 3], by = pos[b * 3 + 1], bz = pos[b * 3 + 2], cx = pos[c * 3], cy = pos[c * 3 + 1], cz = pos[c * 3 + 2];
      vol += (ax * (by * cz - bz * cy) - ay * (bx * cz - bz * cx) + az * (bx * cy - by * cx)) / 6;
      let x = (by - ay) * (cz - az) - (bz - az) * (cy - ay), y = (bz - az) * (cx - ax) - (bx - ax) * (cz - az), z = (bx - ax) * (cy - ay) - (by - ay) * (cx - ax); const l = Math.hypot(x, y, z); area += l / 2; const e2 = Math.max((bx - ax) ** 2 + (by - ay) ** 2 + (bz - az) ** 2, (cx - ax) ** 2 + (cy - ay) ** 2 + (cz - az) ** 2, (cx - bx) ** 2 + (cy - by) ** 2 + (cz - bz) ** 2);
      if (l > 2e-2 * e2) { x /= l; y /= l; z /= l; pl[t * 4] = x; pl[t * 4 + 1] = y; pl[t * 4 + 2] = z; pl[t * 4 + 3] = x * ax + y * ay + z * az; } else { pl[t * 4 + 3] = Infinity; } // a needle-thin triangle has no trustworthy plane: left out of the checks (its neighbours carry the same surface)
    }
    let closed = true; for (const [k, c] of ed) { const p = Math.floor(k / nv), q = k - p * nv; if (c !== 1 || ed.get(q * nv + p) !== 1) { closed = false; break; } }
    const euler = nv - ed.size / 2 + nt;
    const step = o && o.sample && nv > o.sample ? nv / o.sample : 1; let dent = -Infinity; for (let vf = 0; vf < nv; vf += step) { const v = Math.floor(vf); for (let t = 0; t < nt; t++) { const d = pl[t * 4] * pos[v * 3] + pl[t * 4 + 1] * pos[v * 3 + 1] + pl[t * 4 + 2] * pos[v * 3 + 2] - pl[t * 4 + 3]; if (d > dent) dent = d; } }
    let outside = null; if (points) { outside = -Infinity; const m = (points.length / 3) | 0; for (let i = 0; i < m; i++) { const x = points[i * 3], y = points[i * 3 + 1], z = points[i * 3 + 2]; let w = -Infinity; for (let t = 0; t < nt; t++) { const d = pl[t * 4] * x + pl[t * 4 + 1] * y + pl[t * 4 + 2] * z - pl[t * 4 + 3]; if (d > w) w = d; } if (w > outside) outside = w; } }
    return { closed, euler: closed ? euler : null, volume: vol, area, dent, outside, vertices: nv, triangles: nt };
  }

  /**
   * Independent check of a hull that is stored as flat sides (polygons of point numbers) in float32: the plane of every side is refitted from its own
   * stored corners (Newell's method, through the corners' middle), so a needle-thin fan triangle cannot fool the test. → { outside (biggest distance any
   * point sticks out of any side; ≤ 0 is perfect), dent (biggest a corner lies above another side's plane), maxNonFlat (how far a side's corners are from its plane) }
   */
  function sidesCheck(points, pos, sides) {
    const pl = []; let maxNonFlat = 0;
    for (const ids of sides) {
      let nx = 0, ny = 0, nz = 0, cx = 0, cy = 0, cz = 0; const k = ids.length;
      for (let i = 0; i < k; i++) { const a = ids[i] * 3, b = ids[(i + 1) % k] * 3; nx += (pos[a + 1] - pos[b + 1]) * (pos[a + 2] + pos[b + 2]); ny += (pos[a + 2] - pos[b + 2]) * (pos[a] + pos[b]); nz += (pos[a] - pos[b]) * (pos[a + 1] + pos[b + 1]); cx += pos[a] / k; cy += pos[a + 1] / k; cz += pos[a + 2] / k; }
      const l = Math.hypot(nx, ny, nz); if (!(l > 0)) continue; nx /= l; ny /= l; nz /= l; const d = nx * cx + ny * cy + nz * cz;
      for (const v of ids) maxNonFlat = Math.max(maxNonFlat, Math.abs(nx * pos[v * 3] + ny * pos[v * 3 + 1] + nz * pos[v * 3 + 2] - d)); pl.push([nx, ny, nz, d]);
    }
    let outside = -Infinity, dent = -Infinity; const m = (points.length / 3) | 0, nv = (pos.length / 3) | 0;
    for (let i = 0; i < m; i++) { let w = -Infinity; for (const q of pl) { const d = q[0] * points[i * 3] + q[1] * points[i * 3 + 1] + q[2] * points[i * 3 + 2] - q[3]; if (d > w) w = d; } if (w > outside) outside = w; }
    for (let v = 0; v < nv; v++) { let w = -Infinity; for (const q of pl) { const d = q[0] * pos[v * 3] + q[1] * pos[v * 3 + 1] + q[2] * pos[v * 3 + 2] - q[3]; if (d > w) w = d; } if (w > dent) dent = w; }
    return { outside, dent, maxNonFlat, sides: pl.length };
  }

  // ------------------------------------------------------------------ 2. simplify the hull to at most N flat sides
  /** Overlap of half-spaces n·y ≤ d (d > 0, so the origin is inside) through the dual hull. → { verts (Float64Array), polys: [{ plane, ids }], volume } or null when the overlap is empty, flat or (almost) unbounded. */
  function overlapOf(planes, ext) {
    const m = planes.length; if (m < 4) return null; const D = new Float64Array(m * 3); for (let i = 0; i < m; i++) { const q = planes[i]; D[i * 3] = q.nx / q.d; D[i * 3 + 1] = q.ny / q.d; D[i * 3 + 2] = q.nz / q.d; }
    const h = quickHull(D); if (!h.ok) return null; const nt = h.idx.length / 3, V = new Float64Array(nt * 3), minE = 1e-3 / ext;
    for (let t = 0; t < nt; t++) { // plane of the dual face (m·y = e) ↔ corner x = m / e of the overlap
      const a = h.src[h.idx[t * 3]], b = h.src[h.idx[t * 3 + 1]], c = h.src[h.idx[t * 3 + 2]];
      const ux = D[b * 3] - D[a * 3], uy = D[b * 3 + 1] - D[a * 3 + 1], uz = D[b * 3 + 2] - D[a * 3 + 2], vx = D[c * 3] - D[a * 3], vy = D[c * 3 + 1] - D[a * 3 + 1], vz = D[c * 3 + 2] - D[a * 3 + 2];
      let x = uy * vz - uz * vy, y = uz * vx - ux * vz, z = ux * vy - uy * vx; const l = Math.hypot(x, y, z); if (!(l > 0)) return null; x /= l; y /= l; z /= l; const e = x * D[a * 3] + y * D[a * 3 + 1] + z * D[a * 3 + 2]; if (!(e > minE)) return null;
      V[t * 3] = x / e; V[t * 3 + 1] = y / e; V[t * 3 + 2] = z / e;
    }
    // weld corners that are the same place (4+ planes meeting in one point give several dual triangles)
    const cell = 1e-6 * ext, grid = new Map(), wid = new Int32Array(nt), wp = []; const hk = (i, j, k) => ((Math.imul(i, 73856093) ^ Math.imul(j, 19349663) ^ Math.imul(k, 83492791)) >>> 0);
    for (let t = 0; t < nt; t++) {
      const x = V[t * 3], y = V[t * 3 + 1], z = V[t * 3 + 2], ci = Math.floor(x / cell), cj = Math.floor(y / cell), ck = Math.floor(z / cell); let found = -1;
      for (let di = -1; di <= 1 && found < 0; di++) for (let dj = -1; dj <= 1 && found < 0; dj++) for (let dk = -1; dk <= 1 && found < 0; dk++) { const l = grid.get(hk(ci + di, cj + dj, ck + dk)); if (l) for (const w of l) if (Math.abs(wp[w * 3] - x) <= cell && Math.abs(wp[w * 3 + 1] - y) <= cell && Math.abs(wp[w * 3 + 2] - z) <= cell) { found = w; break; } }
      if (found < 0) { found = wp.length / 3; wp.push(x, y, z); const k = hk(ci, cj, ck); (grid.get(k) || grid.set(k, []).get(k)).push(found); }
      wid[t] = found;
    }
    const inc = new Map(); for (let t = 0; t < nt; t++) for (let q = 0; q < 3; q++) { const pi = h.src[h.idx[t * 3 + q]]; let s = inc.get(pi); if (!s) inc.set(pi, (s = new Set())); s.add(wid[t]); }
    const polys = []; let vol = 0; const minArea = 1e-10 * ext * ext;
    for (const [pi, set] of [...inc].sort((a, b) => a[0] - b[0])) {
      if (set.size < 3) continue; const q = planes[pi], ids = [...set]; let cx = 0, cy = 0, cz = 0; for (const w of ids) { cx += wp[w * 3]; cy += wp[w * 3 + 1]; cz += wp[w * 3 + 2]; } cx /= ids.length; cy /= ids.length; cz /= ids.length;
      let ux = 1, uy = 0, uz = 0; if (Math.abs(q.nx) > 0.9) { ux = 0; uy = 1; } let dd = ux * q.nx + uy * q.ny + uz * q.nz; ux -= dd * q.nx; uy -= dd * q.ny; uz -= dd * q.nz; const ul = Math.hypot(ux, uy, uz); ux /= ul; uy /= ul; uz /= ul;
      const wx = q.ny * uz - q.nz * uy, wy = q.nz * ux - q.nx * uz, wz = q.nx * uy - q.ny * ux;
      const ang = ids.map((w) => { const dx = wp[w * 3] - cx, dy = wp[w * 3 + 1] - cy, dz = wp[w * 3 + 2] - cz; return [Math.atan2(dx * wx + dy * wy + dz * wz, dx * ux + dy * uy + dz * uz), w]; }).sort((a, b) => a[0] - b[0] || a[1] - b[1]);
      const order = ang.map((a) => a[1]); let area = 0, pv = 0;
      for (let k = 1; k + 1 < order.length; k++) { const a = order[0] * 3, b = order[k] * 3, c = order[k + 1] * 3; const ex = wp[b] - wp[a], ey = wp[b + 1] - wp[a + 1], ez = wp[b + 2] - wp[a + 2], fx = wp[c] - wp[a], fy = wp[c + 1] - wp[a + 1], fz = wp[c + 2] - wp[a + 2]; const x = ey * fz - ez * fy, y = ez * fx - ex * fz, z = ex * fy - ey * fx; area += (x * q.nx + y * q.ny + z * q.nz) / 2; pv += (wp[a] * (wp[b + 1] * wp[c + 2] - wp[b + 2] * wp[c + 1]) - wp[a + 1] * (wp[b] * wp[c + 2] - wp[b + 2] * wp[c]) + wp[a + 2] * (wp[b] * wp[c + 1] - wp[b + 1] * wp[c])) / 6; }
      if (!(area > minArea)) continue; vol += pv; polys.push({ plane: pi, ids: order, area });
    }
    if (polys.length < 4 || !(vol > 0)) return null; return { verts: Float64Array.from(wp), polys, volume: vol };
  }
  /**
   * Fewer flat sides: hull → at most maxFaces sides (never fewer than 4). Every input point stays inside (the new shape is the overlap of some of the
   * hull's own face planes, pushed out by 4 float32 steps so rounding to float32 cannot nick a point). → { ok, pos (Float32Array), idx (Uint32Array), faces, triangles, volume, fullFaces, fullTriangles, fullVolume, simplified, reachedLimit, volumeIncreasePct }
   */
  function simplifyHull(hull, maxFaces) {
    const N = Math.max(LIMITS.MIN_FACES, Math.min(LIMITS.MAX_FACES, Math.round(maxFaces || LIMITS.DEFAULT_FACES))), pos = hull.pos, nv = pos.length / 3, nt = hull.idx.length / 3;
    let c = [0, 0, 0], mn = [Infinity, Infinity, Infinity], mx = [-Infinity, -Infinity, -Infinity]; for (let i = 0; i < nv; i++) for (let k = 0; k < 3; k++) { const v = pos[i * 3 + k]; c[k] += v / nv; if (v < mn[k]) mn[k] = v; if (v > mx[k]) mx[k] = v; }
    const ext = Math.max(mx[0] - mn[0], mx[1] - mn[1], mx[2] - mn[2]), maxAbs = Math.max(...mn.map(Math.abs), ...mx.map(Math.abs)), margin = 4 * 1.1920929e-7 * Math.max(maxAbs, 1e-3);
    // planes of the hull triangles (centred on c), equal planes joined; plus the 6 box planes, which keep every overlap closed
    const byKey = new Map(), key = (nx, ny, nz, d) => Math.round(nx * 1e6) + "," + Math.round(ny * 1e6) + "," + Math.round(nz * 1e6) + "," + Math.round((d / ext) * 1e7);
    const add = (nx, ny, nz, d, area, box) => { const k = key(nx, ny, nz, d), o = byKey.get(k); if (o) { o.area += area; o.box = o.box || box; } else byKey.set(k, { nx, ny, nz, d, area, box }); };
    for (let t = 0; t < nt; t++) {
      const a = hull.idx[t * 3] * 3, b = hull.idx[t * 3 + 1] * 3, cc = hull.idx[t * 3 + 2] * 3, ex = pos[b] - pos[a], ey = pos[b + 1] - pos[a + 1], ez = pos[b + 2] - pos[a + 2], fx = pos[cc] - pos[a], fy = pos[cc + 1] - pos[a + 1], fz = pos[cc + 2] - pos[a + 2];
      let x = ey * fz - ez * fy, y = ez * fx - ex * fz, z = ex * fy - ey * fx; const l = Math.hypot(x, y, z), e2 = Math.max(ex * ex + ey * ey + ez * ez, fx * fx + fy * fy + fz * fz); if (!(l > 1e-4 * e2)) continue; /* a needle-thin triangle has no trustworthy plane */ x /= l; y /= l; z /= l; add(x, y, z, x * (pos[a] - c[0]) + y * (pos[a + 1] - c[1]) + z * (pos[a + 2] - c[2]), l / 2, false);
    }
    const fullFaces = byKey.size, fullTriangles = nt;
    let fullVol = 0; { const ch = hullCheck(null, hull, 0); fullVol = ch.volume; }
    if (fullFaces <= N) { const f32 = Float32Array.from(pos), sides0 = []; for (let t = 0; t < nt; t++) sides0.push([hull.idx[t * 3], hull.idx[t * 3 + 1], hull.idx[t * 3 + 2]]); const out = { ok: true, pos: f32, idx: Uint32Array.from(hull.idx), sides: sides0, faces: fullFaces, triangles: nt, vertices: nv, volume: fullVol, fullFaces, fullTriangles, fullVolume: fullVol, simplified: false, reachedLimit: true, volumeIncreasePct: 0 }; return out; }
    for (let k = 0; k < 3; k++) { const e = [0, 0, 0]; e[k] = 1; add(e[0], e[1], e[2], mx[k] - c[k], 0, true); add(-e[0], -e[1], -e[2], -(mn[k] - c[k]), 0, true); }
    const bucket = (list, g) => { // keep the biggest plane of every small direction bucket (cube-map cells), plus the box planes
      const best = new Map(); for (const q of list) { const ax = Math.abs(q.nx), ay = Math.abs(q.ny), az = Math.abs(q.nz), m = Math.max(ax, ay, az); let face, u, v; if (m === ax) { face = q.nx > 0 ? 0 : 1; u = q.ny / m; v = q.nz / m; } else if (m === ay) { face = q.ny > 0 ? 2 : 3; u = q.nx / m; v = q.nz / m; } else { face = q.nz > 0 ? 4 : 5; u = q.nx / m; v = q.ny / m; } const k = face + "," + Math.min(g - 1, Math.floor((u * 0.5 + 0.5) * g)) + "," + Math.min(g - 1, Math.floor((v * 0.5 + 0.5) * g)), o = best.get(k); if (!o || q.area > o.area) best.set(k, q); }
      return [...new Set([...best.values(), ...list.filter((q) => q.box)])];
    };
    let planes = [...byKey.values()]; if (planes.length > 12 * N) planes = bucket(planes, Math.max(3, Math.ceil(Math.sqrt((4 * N) / 6))));
    let build = overlapOf(planes, ext); if (!build) return { ok: false, reason: "numeric", message: "The collision shape could not be simplified for this part; the full hull is used instead." };
    const live = () => build.polys.map((p) => { const q = planes[p.plane]; q.area = p.area; return q; });
    planes = live();
    while (planes.length > N) {
      if (planes.length > 2 * N) { // coarse: drop a batch of the smallest sides (never the box planes), then look again
        const r = Math.max(1, Math.ceil((planes.length - 2 * N) * 0.5)), order = planes.map((q, i) => [q, i]).filter((a) => !a[0].box).sort((a, b) => a[0].area - b[0].area || a[1] - b[1]).slice(0, r), drop = new Set(order.map((a) => a[0]));
        if (!drop.size) break; const next = planes.filter((q) => !drop.has(q)), b2 = overlapOf(next, ext); if (!b2) break; planes = next; build = b2; planes = live(); continue;
      }
      // fine: of the 12 smallest sides, drop the one whose removal adds the least volume (when many sides are still to go, the best few at once)
      const cands = planes.map((q, i) => [q, i]).sort((a, b) => a[0].area - b[0].area || a[1] - b[1]).slice(0, 12), scored = [];
      for (const [q] of cands) { const b2 = overlapOf(planes.filter((x) => x !== q), ext); if (b2) scored.push([b2.volume, q, b2]); }
      if (!scored.length) break; scored.sort((a, b) => a[0] - b[0]); const many = Math.min(scored.length, Math.max(1, Math.floor((planes.length - N) / 8)));
      let next = null, nb = null; if (many > 1) { const drop = new Set(scored.slice(0, many).map((a) => a[1])); next = planes.filter((x) => !drop.has(x)); nb = next.length >= LIMITS.MIN_FACES ? overlapOf(next, ext) : null; }
      if (!nb) { next = planes.filter((x) => x !== scored[0][1]); nb = scored[0][2]; } planes = next; build = nb; planes = live();
    }
    // push every side out by the float32 margin, rebuild once
    const support = (q) => { let m = -Infinity; for (let i = 0; i < nv; i++) { const v = q.nx * (pos[i * 3] - c[0]) + q.ny * (pos[i * 3 + 1] - c[1]) + q.nz * (pos[i * 3 + 2] - c[2]); if (v > m) m = v; } return m; }; // every side is pushed out to the farthest hull point, so rounding in the hull's own planes can never leave a point outside
    const fin = planes.map((q) => ({ nx: q.nx, ny: q.ny, nz: q.nz, d: Math.max(q.d, support(q)) + margin, area: q.area, box: q.box })), fb = overlapOf(fin, ext) || build, usePlanes = overlapOf(fin, ext) ? fin : planes;
    const outPos = new Float32Array(fb.verts.length); for (let i = 0; i < outPos.length; i++) outPos[i] = fb.verts[i] + c[i % 3];
    const tris = [], sides = []; for (const p of fb.polys) { sides.push(p.ids.slice()); for (let k = 1; k + 1 < p.ids.length; k++) tris.push(p.ids[0], p.ids[k], p.ids[k + 1]); }
    return { ok: true, pos: outPos, idx: Uint32Array.from(tris), faces: fb.polys.length, triangles: tris.length / 3, vertices: outPos.length / 3, volume: fb.volume, fullFaces, fullTriangles, fullVolume: fullVol, simplified: true, sides, reachedLimit: fb.polys.length <= N, volumeIncreasePct: fullVol > 0 ? ((fb.volume - fullVol) / fullVol) * 100 : 0, planesUsed: usePlanes.length };
  }
  /** The collision shape of a point cloud: hull + at-most-N-faces version, with the numbers the dialog shows. */
  function collisionHull(points, opt) {
    const N = Math.max(LIMITS.MIN_FACES, Math.min(LIMITS.MAX_FACES, Math.round((opt && opt.maxFaces) || LIMITS.DEFAULT_FACES)));
    const h = quickHull(points); if (!h.ok) return h; const s = simplifyHull(h, N); if (!s.ok) return s;
    return Object.assign(s, { ok: true, maxFacesAsked: N, hull: h });
  }

  // ------------------------------------------------------------------ 3. detail levels
  const boxOf = (pos) => { const mn = [Infinity, Infinity, Infinity], mx = [-Infinity, -Infinity, -Infinity]; for (let i = 0; i < pos.length; i += 3) for (let k = 0; k < 3; k++) { const v = pos[i + k]; if (v < mn[k]) mn[k] = v; if (v > mx[k]) mx[k] = v; } return { mn, mx, size: [0, 1, 2].map((k) => (mx[k] > mn[k] ? mx[k] - mn[k] : 0)) }; };
  /** Used points of all parts, as one flat list. */
  function pointsOf(parts) { let n = 0; for (const p of parts) n += triIdx(p).length; const out = new Float64Array(n * 3); let o = 0; for (const p of parts) { const ix = triIdx(p), seen = new Uint8Array(p.pos.length / 3); for (let i = 0; i < ix.length; i++) { const v = ix[i]; if (seen[v]) continue; seen[v] = 1; out[o++] = p.pos[v * 3]; out[o++] = p.pos[v * 3 + 1]; out[o++] = p.pos[v * 3 + 2]; } } return out.subarray(0, o); }
  const finish = (p) => { const f = C && C.finishOf ? C.finishOf(p) : [p.metal, p.rough]; return [f[0] === undefined ? 0.1 : f[0], f[1] === undefined ? 0.6 : f[1]]; };
  const partCopy = (p, pos, idx) => ({ name: p.name, pos, idx, color: p.color ? p.color.slice() : [0.75, 0.75, 0.78], metal: finish(p)[0], rough: finish(p)[1], opacity: p.opacity === undefined ? 1 : p.opacity });
  /** Why a set of parts cannot be packed (plain words), or null. */
  function refusal(parts) {
    if (!parts || !parts.length) return "There is nothing to pack: the model has no parts.";
    let tris = 0; for (const p of parts) { if (!p.pos || p.pos.length < 9) return "Part “" + p.name + "” has no surface (fewer than 3 points)."; tris += triIdx(p).length / 3; for (let i = 0; i < p.pos.length; i++) if (!Number.isFinite(p.pos[i])) return "Part “" + p.name + "” has a point that is not a number."; }
    if (tris < 4) return "There are only " + tris + " triangles — too few for detail levels and a collision shape.";
    if (tris > LIMITS.MAX_TRIS) return "That is " + tris.toLocaleString("en-US") + " triangles — more than this tool handles (" + LIMITS.MAX_TRIS.toLocaleString("en-US") + "). Use Tools → Reduce triangles first, then pack.";
    return null;
  }
  /** LOD0 = the original; LOD1..3 ≈ 50 / 25 / 10 % of the triangles, each reduced from the original with the studio's reduce engine (same defaults as the dialog: keep outlines, keep sharp edges, weld first). hooks: { onProgress(text, 0..1), shouldCancel() } */
  async function buildLods(parts, hooks) {
    hooks = hooks || {}; if (!R) throw new Error("The reduce engine (mesh3d-reduce.js) is not loaded.");
    const total = parts.reduce((s, p) => s + triIdx(p).length / 3, 0), prep = []; // one part at a time, with a breath in between, so the page stays alive and Cancel is heard
    for (const p of parts) { if (hooks.shouldCancel && hooks.shouldCancel()) throw new Error("Cancelled"); await new Promise((r) => setTimeout(r, 0)); const ix = triIdx(p), c = R.cleanMesh(p.pos, ix); prep.push({ p, ix, c, closed: c.idx.length > 0 && R.isClosed(c.pos, c.idx), vol: Math.abs(R.volumeOf(c.pos, c.idx)) }); }
    const lods = [{ level: 0, model: { parts: parts.map((p) => partCopy(p, p.pos, triIdx(p))) }, triangles: total, vertices: parts.reduce((s, p) => s + p.pos.length / 3, 0), fraction: 1, targetTriangles: total, maxDeviationMm: 0, meanDeviationMm: 0, reachedTarget: true }];
    const steps = LIMITS.FRACTIONS.length - 1; let done = 0;
    for (let L = 1; L <= steps; L++) {
      const out = [], statParts = []; let tris = 0, verts = 0, dev = 0, meanNum = 0, meanDen = 0, tgtSum = 0, reached = true;
      for (const q of prep) {
        if (hooks.shouldCancel && hooks.shouldCancel()) throw new Error("Cancelled");
        const n0 = q.ix.length / 3, target = Math.max(1, Math.round(n0 * LIMITS.FRACTIONS[L])); tgtSum += target;
        const d = await R.decimateAsync(q.c.pos, q.c.idx, { target, keepBorder: true, sharpAngle: 40 }, { shouldCancel: hooks.shouldCancel, onProgress: (f) => hooks.onProgress && hooks.onProgress("Detail level " + L + " of " + steps + (parts.length > 1 ? " — “" + q.p.name + "”" : "") + "…", (done + f) / (steps * prep.length)) });
        if (d.stats.trianglesOut > target) reached = false;
        await new Promise((r) => setTimeout(r, 0)); if (hooks.shouldCancel && hooks.shouldCancel()) throw new Error("Cancelled");
        const e = R.shapeError(q.p.pos, q.ix, d.pos, d.idx); dev = Math.max(dev, e.maxMm); meanNum += e.meanMm * Math.max(1, e.samples); meanDen += Math.max(1, e.samples);
        out.push(partCopy(q.p, d.pos, d.idx)); tris += d.idx.length / 3; verts += d.pos.length / 3; done++; await new Promise((r) => setTimeout(r, 0));
        statParts.push(d.stats);
      }
      lods.push({ level: L, model: { parts: out }, triangles: tris, vertices: verts, fraction: LIMITS.FRACTIONS[L], targetTriangles: tgtSum, maxDeviationMm: dev, meanDeviationMm: meanDen ? meanNum / meanDen : 0, reachedTarget: reached });
    }
    return { lods, closed: prep.every((q) => q.closed), volume: prep.reduce((s, q) => s + q.vol, 0), totalTriangles: total };
  }

  // ------------------------------------------------------------------ 4. GLB: a plain writer (fallback) and a reader (checks)
  function encodeGlb(model) {
    const chunks = [], views = [], accs = [], meshes = [], nodes = [], mats = []; let off = 0; const pad4 = (n) => (n + 3) & ~3;
    const addView = (u8, target) => { const start = off; chunks.push(u8); off += u8.length; const padn = pad4(off) - off; if (padn) { chunks.push(new Uint8Array(padn)); off += padn; } views.push({ buffer: 0, byteOffset: start, byteLength: u8.length, target }); return views.length - 1; };
    for (const p of model.parts) {
      const idx = triIdx(p), nv = p.pos.length / 3, pos = new Float32Array(p.pos.length), nrm = new Float32Array(p.pos.length), mn = [Infinity, Infinity, Infinity], mx = [-Infinity, -Infinity, -Infinity];
      for (let i = 0; i < pos.length; i++) { const v = p.pos[i] / 1000; pos[i] = v; const k = i % 3; if (v < mn[k]) mn[k] = v; if (v > mx[k]) mx[k] = v; }
      for (let t = 0; t < idx.length; t += 3) { const a = idx[t] * 3, b = idx[t + 1] * 3, c = idx[t + 2] * 3, ex = pos[b] - pos[a], ey = pos[b + 1] - pos[a + 1], ez = pos[b + 2] - pos[a + 2], fx = pos[c] - pos[a], fy = pos[c + 1] - pos[a + 1], fz = pos[c + 2] - pos[a + 2], x = ey * fz - ez * fy, y = ez * fx - ex * fz, z = ex * fy - ey * fx; for (const v of [a, b, c]) { nrm[v] += x; nrm[v + 1] += y; nrm[v + 2] += z; } }
      for (let i = 0; i < nv; i++) { const l = Math.hypot(nrm[i * 3], nrm[i * 3 + 1], nrm[i * 3 + 2]) || 1; nrm[i * 3] /= l; nrm[i * 3 + 1] /= l; nrm[i * 3 + 2] /= l; }
      const vp = addView(new Uint8Array(pos.buffer), 34962), vn = addView(new Uint8Array(nrm.buffer), 34962), vi = addView(new Uint8Array(Uint32Array.from(idx).buffer), 34963);
      accs.push({ bufferView: vp, componentType: 5126, count: nv, type: "VEC3", min: mn, max: mx }); accs.push({ bufferView: vn, componentType: 5126, count: nv, type: "VEC3" }); accs.push({ bufferView: vi, componentType: 5125, count: idx.length, type: "SCALAR" });
      const col = p.color || [0.75, 0.75, 0.78], op = p.opacity === undefined ? 1 : p.opacity;
      mats.push({ name: p.name, pbrMetallicRoughness: { baseColorFactor: [col[0], col[1], col[2], op], metallicFactor: p.metal === undefined ? 0.1 : p.metal, roughnessFactor: p.rough === undefined ? 0.6 : p.rough }, alphaMode: op < 1 ? "BLEND" : "OPAQUE" });
      const a0 = accs.length - 3; meshes.push({ name: p.name, primitives: [{ attributes: { POSITION: a0, NORMAL: a0 + 1 }, indices: a0 + 2, material: mats.length - 1 }] }); nodes.push({ mesh: meshes.length - 1, name: p.name, extras: { syokName: p.name } });
    }
    const json = { asset: { version: "2.0", generator: "Syok AI 3D Studio game pack" }, scene: 0, scenes: [{ nodes: nodes.map((_, i) => i) }], nodes, meshes, materials: mats, accessors: accs, bufferViews: views, buffers: [{ byteLength: off }] };
    let js = new TextEncoder().encode(JSON.stringify(json)); const jl = pad4(js.length), bl = pad4(off), total = 12 + 8 + jl + 8 + bl, out = new Uint8Array(total), dv = new DataView(out.buffer);
    dv.setUint32(0, 0x46546c67, true); dv.setUint32(4, 2, true); dv.setUint32(8, total, true); dv.setUint32(12, jl, true); dv.setUint32(16, 0x4e4f534a, true); out.set(js, 20); for (let i = js.length; i < jl; i++) out[20 + i] = 32;
    let o = 20 + jl; dv.setUint32(o, bl, true); dv.setUint32(o + 4, 0x004e4942, true); o += 8; for (const c of chunks) { out.set(c, o); o += c.length; } return out;
  }
  /** Read a GLB's header and JSON: how many meshes, triangles and which names. Throws in plain words when it is not a GLB. */
  function readGlbInfo(u8) {
    if (!u8 || u8.length < 20) throw new Error("not a GLB file (too short)"); const dv = new DataView(u8.buffer, u8.byteOffset, u8.byteLength);
    if (dv.getUint32(0, true) !== 0x46546c67) throw new Error("not a GLB file (wrong header)"); if (dv.getUint32(4, true) !== 2) throw new Error("not glTF version 2"); if (dv.getUint32(8, true) !== u8.length) throw new Error("GLB length field does not match the file");
    const jl = dv.getUint32(12, true); if (dv.getUint32(16, true) !== 0x4e4f534a) throw new Error("GLB has no JSON chunk first");
    const json = JSON.parse(new TextDecoder().decode(u8.subarray(20, 20 + jl))); let tris = 0, prims = 0;
    for (const m of json.meshes || []) for (const pr of m.primitives || []) { prims++; const mode = pr.mode === undefined ? 4 : pr.mode; if (mode !== 4) continue; const cnt = pr.indices !== undefined ? json.accessors[pr.indices].count : json.accessors[pr.attributes.POSITION].count; tris += cnt / 3; }
    const names = (json.nodes || []).map((n) => (n.extras && n.extras.syokName) || n.name || ""); return { triangles: tris, meshes: (json.meshes || []).length, primitives: prims, names, json };
  }

  // ------------------------------------------------------------------ 5. the pack
  const r2 = (v, d) => { const k = Math.pow(10, d); return Math.round(v * k) / k; };
  /**
   * Build everything: LODs, collision shape, GLB files, pack.json and the ZIP bytes. Every GLB is read back and its triangle count compared.
   * opts: { name, maxFaces (64), glb: async (model) → ArrayBuffer|Uint8Array (default: this file's encodeGlb), onProgress(text, 0..1), shouldCancel() }
   * → { name, zip (Uint8Array), files: [{ name, bytes, triangles? }], lods, collision, fit, notes, warnings, packJson, closed }
   */
  async function makePack(parts, opts) {
    opts = opts || {}; const why = refusal(parts); if (why) throw new Error(why); const Pro = PRO(); if (!Pro || !Pro.zipStore) throw new Error("The zip writer (mesh3d-pro-core.js) is not loaded.");
    const name = safeName(opts.name || (parts.length === 1 ? parts[0].name : "model")), N = Math.max(LIMITS.MIN_FACES, Math.min(LIMITS.MAX_FACES, Math.round(opts.maxFaces || LIMITS.DEFAULT_FACES)));
    const toGlb = opts.glb || (async (m) => encodeGlb(m)), glb = async (m) => { const b = await toGlb(m); return b instanceof Uint8Array ? b : new Uint8Array(b); }, progress = opts.onProgress || (() => {});
    const L = await buildLods(parts, { onProgress: (t, f) => progress(t, 0.05 + 0.65 * f), shouldCancel: opts.shouldCancel });
    if (opts.shouldCancel && opts.shouldCancel()) throw new Error("Cancelled");
    progress("Collision shape…", 0.72); await new Promise((r) => setTimeout(r, 0));
    const pts = pointsOf(parts), col = collisionHull(pts, { maxFaces: N }); const notes = [], warnings = [];
    const box0 = boxOf(pointsOf(parts)); let collision = null, fit = null, fitNote;
    if (!col.ok) { warnings.push("No collision shape was made: " + col.message); fitNote = "No collision shape, so no fit number."; }
    else {
      collision = { faces: col.faces, triangles: col.triangles, points: col.vertices, volumeMm3: col.volume, fullHullTriangles: col.fullTriangles, fullHullFaces: col.fullFaces, fullHullVolumeMm3: col.fullVolume, simplified: col.simplified, maxFacesAsked: N, reachedLimit: col.reachedLimit, volumeIncreasePct: col.volumeIncreasePct, sizeMm: boxOf(col.pos).size, pos: col.pos, idx: col.idx };
      if (!col.reachedLimit) warnings.push("The collision shape could not be simplified below " + col.faces + " faces without becoming unbounded; it keeps " + col.faces + ".");
    }
    if (!L.closed) { fitNote = "Fit number hidden: this model is not watertight (it has open edges or loose triangles), so its volume is not reliable."; warnings.push(fitNote); }
    else if (parts.length > 1) { fitNote = "Fit number hidden: it is only given for a single part (overlapping parts would be counted twice)."; }
    else if (collision && L.volume > 0) { fit = collision.volumeMm3 / L.volume; fitNote = "Hull volume ÷ part volume. 1.00 is a perfect fit; higher means a looser fit. ONE convex piece cannot follow a hollow or L-shaped object."; if (fit > 1.5) warnings.push("The collision shape is a loose fit (" + fit.toFixed(2) + "×): the object is hollow or not convex."); }
    const strokes = parts.filter(hasStrokes).map((p) => p.name), maps = parts.filter((p) => p.map || p.maps).map((p) => p.name);
    if (strokes.length) warnings.push("Paint strokes on " + strokes.map((s) => "“" + s + "”").join(", ") + " are not kept in the detail levels (they come from triangle reduction).");
    if (maps.length) notes.push("Texture pictures are not packed; colour and material values are.");
    const files = [], enc = new TextEncoder();
    for (const l of L.lods) { progress("Writing LOD" + l.level + ".glb…", 0.75 + 0.05 * l.level); l.file = name + "_LOD" + l.level + ".glb"; l.glb = await glb(l.model); const info = readGlbInfo(l.glb); if (Math.round(info.triangles) !== l.triangles) throw new Error(l.file + " read back with " + info.triangles + " triangles, expected " + l.triangles + "."); files.push({ name: l.file, data: l.glb, triangles: l.triangles }); }
    if (collision) { progress("Writing the collision file…", 0.93); collision.file = name + "_collision.glb"; const cm = { parts: [Object.assign(C ? C.newPart(name + "_collision", collision.pos, collision.idx, [0.2, 0.85, 0.85]) : { name: name + "_collision", pos: collision.pos, idx: collision.idx, color: [0.2, 0.85, 0.85] })] }; collision.glb = await glb(cm); const info = readGlbInfo(collision.glb); if (Math.round(info.triangles) !== collision.triangles) throw new Error(collision.file + " read back with " + info.triangles + " triangles, expected " + collision.triangles + "."); files.push({ name: collision.file, data: collision.glb, triangles: collision.triangles }); }
    const unitNote = "All sizes in this file are in millimetres. The .glb files store metres (the glTF standard): 1 unit in a .glb = 1 metre = 1000 millimetres of the studio. Up is +Y.";
    const packJson = {
      format: "syok-game-pack", version: 1, name, unitNote, sizeMm: box0.size.map((v) => r2(v, 4)), source: { parts: parts.map((p) => p.name), triangles: L.totalTriangles },
      lods: L.lods.map((l) => ({ level: l.level, file: l.file, triangles: l.triangles, points: l.vertices, percentOfOriginal: r2((l.triangles / L.totalTriangles) * 100, 2), maxDeviationMm: r2(l.maxDeviationMm, 5), meanDeviationMm: r2(l.meanDeviationMm, 5), reachedTarget: l.reachedTarget, bytes: l.glb.length })),
      collision: collision ? { file: collision.file, kind: "one convex piece", faces: collision.faces, triangles: collision.triangles, points: collision.points, volumeMm3: r2(collision.volumeMm3, 3), sizeMm: collision.sizeMm.map((v) => r2(v, 4)), maxFacesAsked: N, simplified: collision.simplified, fullHullFaces: collision.fullHullFaces, fullHullTriangles: collision.fullHullTriangles, fullHullVolumeMm3: r2(collision.fullHullVolumeMm3, 3), fitRatio: fit === null ? null : r2(fit, 4), fitNote, bytes: collision.glb.length } : null,
      watertight: L.closed, notes: notes.concat(warnings, ["Detail levels come from triangle reduction (LOD1 about 50 %, LOD2 about 25 %, LOD3 about 10 % of the triangles); deviation is the largest distance from the original surface, both ways."]),
    };
    const pj = enc.encode(JSON.stringify(packJson, null, 2) + "\n"); files.push({ name: "pack.json", data: pj });
    const zip = Pro.zipStore(files.map((f) => ({ name: f.name, data: f.data })));
    return { name, zip, files: files.map((f) => ({ name: f.name, bytes: f.data.length, triangles: f.triangles })), lods: L.lods, collision, fit, fitNote, notes, warnings, packJson, closed: L.closed, sizeMm: box0.size, unitNote, totalTriangles: L.totalTriangles, partNames: parts.map((p) => p.name) };
  }

  // ------------------------------------------------------------------ 6. the preview op (data-carrying; only added on request)
  const b64 = (a) => { const u = new Uint8Array(a.buffer.slice(a.byteOffset, a.byteOffset + a.byteLength)); if (typeof Buffer !== "undefined") return Buffer.from(u.buffer, u.byteOffset, u.byteLength).toString("base64"); let s = ""; for (let i = 0; i < u.length; i += 0x8000) s += String.fromCharCode.apply(null, u.subarray(i, i + 0x8000)); return btoa(s); };
  const unb64 = (s, what) => { if (typeof s !== "string" || /[^A-Za-z0-9+/=]/.test(s)) throw new Error("gamepack_preview: the " + what + " data is not valid base64."); let u; if (typeof Buffer !== "undefined") { const b = Buffer.from(s, "base64"); u = new Uint8Array(b.buffer.slice(b.byteOffset, b.byteOffset + b.byteLength)); } else { const t = atob(s); u = new Uint8Array(t.length); for (let i = 0; i < t.length; i++) u[i] = t.charCodeAt(i); } if (u.length % 4) throw new Error("gamepack_preview: bad " + what + " data length."); return u.buffer; };
  if (C && C.registerOp) {
    C.registerOp("gamepack_preview", { doc: "INTERNAL (written by the Game-ready pack tool, not for AI use): adds a see-through collision-hull part for looking at.", args: { name: "string!", pos: "string!", idx: "string!" } }, (m, op) => {
      const pos = new Float32Array(unb64(op.pos, "points")), idx = new Uint32Array(unb64(op.idx, "triangle")); if (pos.length < 9 || pos.length % 3) throw new Error("gamepack_preview: bad point data."); if (!idx.length || idx.length % 3) throw new Error("gamepack_preview: bad triangle data."); for (let i = 0; i < pos.length; i++) if (!Number.isFinite(pos[i])) throw new Error("gamepack_preview: a point is not a number.");
      for (let i = 0; i < idx.length; i++) if (idx[i] >= pos.length / 3) throw new Error("gamepack_preview: a triangle points at a point that does not exist.");
      if (m.parts.some((p) => p.name === op.name)) throw new Error("A part called “" + op.name + "” is already there."); const p = C.newPart(op.name, pos, idx, [0.2, 0.85, 0.85]); p.opacity = 0.35; p.metal = 0; p.rough = 0.9; m.parts.push(p); return m;
    }, false);
  }

  // ------------------------------------------------------------------ 7. the dialog (browser only)
  if (typeof window !== "undefined" && window.SyokMesh3DExt) {
    const css = "font:13px/1.45 system-ui,sans-serif;color:#E5E1F5;";
    const el = (tag, style, text) => { const e = document.createElement(tag); if (style) e.style.cssText = style; if (text !== undefined) e.textContent = text; return e; };
    const btn = (label, primary) => { const b = el("button", "padding:4px 10px;border-radius:6px;border:1px solid #3a3358;font:inherit;cursor:pointer;color:#fff;" + (primary ? "background:linear-gradient(135deg,#7C3AED,#6366F1);border-color:transparent;" : "background:#14101F;"), label); b.type = "button"; return b; };
    const fmt = (n) => Math.round(n).toLocaleString("en-US"), mm = (v) => (v >= 100 ? v.toFixed(1) : v >= 1 ? v.toFixed(2) : v.toFixed(4));
    const isPreview = (p) => p.name.endsWith(PREVIEW_SUFFIX);
    function openDialog(api, ctx) {
      const a = ctx.needModel(); if (!a) return; if (document.getElementById("m3gDlg")) return;
      for (const nm of a.S.hist.model.parts.filter((p) => isPreview(p)).map((p) => p.name)) ctx.run([{ op: "delete_part", target: { part: nm } }], "Removed a left-over collision hull preview (the window that made it was closed or the page was reloaded)."); // a preview kept by an autosave is never a real part
      const model = () => a.S.hist.model, real = () => model().parts.filter((p) => !isPreview(p));
      const picked = a.S.selected ? model().parts.find((p) => p.name === a.S.selected) : null;
      if (picked && isPreview(picked)) { a.setNote("That is the hull preview, not a part of your model. Pick a real part, or tap an empty place to pick none (then every part is packed).", "err"); return; }
      const partsNow = () => (picked ? [model().parts.find((p) => p.name === picked.name)].filter(Boolean) : real());
      const label = () => (picked ? "part “" + picked.name + "”" : "all " + real().length + " part" + (real().length === 1 ? "" : "s"));
      const back = el("div", "position:fixed;inset:0;z-index:10000;background:rgba(7,5,14,.72);display:flex;align-items:center;justify-content:center;"); back.id = "m3gDlg";
      const box = el("div", css + "background:#07050E;border:1px solid #2b2446;border-radius:12px;padding:14px 16px;width:min(520px,94vw);max-height:92vh;overflow:auto;box-shadow:0 12px 40px rgba(0,0,0,.6);"); box.setAttribute("role", "dialog"); box.setAttribute("aria-label", "Game-ready pack");
      box.appendChild(el("div", "font-size:15px;font-weight:600;margin-bottom:4px;", "🎮 Game-ready pack"));
      box.appendChild(el("div", "color:#a79fc7;margin-bottom:8px;", "Makes one ZIP for a game engine: four detail levels (LOD0 is your model, LOD1–3 get lighter), one simple collision shape, and a small pack.json with all the numbers. You see every number before you download."));
      const cur = el("div", "margin-bottom:6px;"); box.appendChild(cur);
      const row = el("div", "display:flex;align-items:center;gap:8px;margin:4px 0;"), lab = el("label", "min-width:150px;", "Collision shape: at most"), num = el("input", "width:64px;background:#14101F;color:#E5E1F5;border:1px solid #3a3358;border-radius:6px;padding:3px 6px;font:inherit;"); num.type = "number"; num.min = LIMITS.MIN_FACES; num.max = LIMITS.MAX_FACES; num.value = LIMITS.DEFAULT_FACES; num.id = "m3gFaces"; lab.htmlFor = "m3gFaces"; row.append(lab, num, el("span", "color:#a79fc7;", "flat sides (" + LIMITS.MIN_FACES + "–" + LIMITS.MAX_FACES + ")")); box.appendChild(row);
      const limits = el("ul", "margin:6px 0 6px 18px;padding:0;color:#a79fc7;"); limits.id = "m3gLimits"; box.appendChild(limits);
      const bar = el("div", "height:6px;background:#14101F;border-radius:3px;margin:8px 0 4px;overflow:hidden;display:none;"), fill = el("div", "height:100%;width:0;background:linear-gradient(90deg,#7C3AED,#6366F1);"); bar.appendChild(fill); box.appendChild(bar);
      const msg = el("div", "margin:6px 0;min-height:18px;"); msg.id = "m3gMsg"; box.appendChild(msg);
      const out = el("div", "margin:4px 0;"); out.id = "m3gOut"; box.appendChild(out);
      const btns = el("div", "display:flex;flex-wrap:wrap;gap:6px;justify-content:flex-end;margin-top:8px;"), build = btn("Build the pack", true), zipBtn = btn("⬇ Download ZIP"), pv = btn("Show hull in 3D"), unpv = btn("Remove hull preview"), close = btn("Close");
      build.id = "m3gBuild"; zipBtn.id = "m3gZip"; pv.id = "m3gPreview"; unpv.id = "m3gUnpreview"; zipBtn.disabled = true; pv.disabled = true; unpv.style.display = "none"; zipBtn.style.opacity = pv.style.opacity = ".5"; btns.append(close, unpv, pv, zipBtn, build); box.appendChild(btns);
      back.appendChild(box); document.body.appendChild(back);
      let busy = false, cancel = false, closed = false, pack = null, previewName = null; const onHide = () => { try { removePreview(true); } catch (e) { /* page is going away */ } }; window.addEventListener("pagehide", onHide);
      const refreshTop = () => {
        const ps = partsNow(), why = refusal(ps); const tris = ps.reduce((s, p) => s + triIdx(p).length / 3, 0);
        cur.textContent = ps.length ? "Packing " + label() + ": " + fmt(tris) + " triangles." : "Nothing to pack."; limits.textContent = "";
        const li = (t) => limits.appendChild(el("li", "", t));
        li("The collision shape is ONE convex piece, so a hollow or L-shaped object gets a loose fit (the fit number below says how loose).");
        li("Detail levels come from triangle reduction (about 50 %, 25 % and 10 % of the triangles). Colour and material are kept; paint strokes and texture pictures are not.");
        const st = ps.filter(hasStrokes); if (st.length) li("⚠ This model has paint strokes (" + st.map((p) => p.name).join(", ") + "): they will NOT be kept in the detail levels.");
        if (ps.length > 1) li("Several parts: each part gets its own detail levels; the collision shape wraps all of them; no fit number (it is for a single part).");
        if (why) { msg.style.color = "#fca5a5"; msg.textContent = why; build.disabled = true; build.style.opacity = ".5"; }
      };
      const setBusy = (b) => { busy = b; build.textContent = b ? "Cancel" : "Build the pack"; close.disabled = b; bar.style.display = b ? "block" : "none"; };
      const shut = () => { if (busy) { cancel = true; msg.textContent = "Cancelling…"; return; } removePreview(true); closed = true; window.removeEventListener("pagehide", onHide); document.removeEventListener("keydown", onKey, true); back.remove(); };
      const onKey = (e) => { if (e.key === "Escape") { e.stopPropagation(); shut(); } };
      document.addEventListener("keydown", onKey, true); close.addEventListener("click", shut); back.addEventListener("mousedown", (e) => { if (e.target === back) shut(); });
      function show(p) {
        out.textContent = ""; const line = (t, st) => out.appendChild(el("div", "margin:2px 0;" + (st || ""), t)), head = (t) => out.appendChild(el("div", "font-weight:600;margin:8px 0 2px;", t));
        head("Detail levels"); for (const l of p.lods) line("LOD" + l.level + " · " + fmt(l.triangles) + " triangles · " + (l.level === 0 ? "original" : Math.round((l.triangles / p.totalTriangles) * 100) + "% of the original · largest shape deviation " + mm(l.maxDeviationMm) + " mm" + (l.reachedTarget ? "" : " · could not get lower than this")));
        head("Collision shape"); if (p.collision) { const c = p.collision; line(c.faces + " flat sides · " + fmt(c.triangles) + " triangles · " + fmt(c.points) + " points · volume " + fmt(c.volumeMm3) + " mm³" + (c.simplified ? " (the full hull had " + fmt(c.fullHullTriangles) + " triangles; simplified from " + fmt(c.fullHullFaces) + " flat sides)" : "")); line("Size: " + p.sizeMm.map((v) => mm(v)).join(" × ") + " mm (width × height × depth)."); }
        else line("No collision shape: " + (p.warnings.find((w) => /^No collision/.test(w)) || "not possible for this model."));
        if (p.fit !== null) line("Fit: hull volume ÷ part volume = " + p.fit.toFixed(2) + " (1.00 is perfect; higher is looser).", p.fit > 1.5 ? "color:#fcd34d;" : ""); else line("Fit number: hidden — " + p.fitNote.replace(/^Fit number hidden: /, ""), "color:#a79fc7;");
        head("In the ZIP (" + fmt(p.zip.length) + " bytes)"); for (const f of p.files) line(f.name + " · " + fmt(f.bytes) + " bytes" + (f.triangles ? " · " + fmt(f.triangles) + " triangles" : ""));
        line("Every .glb was read back after writing: its triangle count matches.", "color:#86efac;"); line("Units: sizes in pack.json are millimetres; the .glb files store metres (glTF standard).", "color:#a79fc7;");
        for (const w of p.warnings) if (!/^No collision/.test(w) && !/^Fit number hidden/.test(w)) line("⚠ " + w, "color:#fcd34d;"); for (const n of p.notes) line(n, "color:#a79fc7;");
      }
      function removePreview(silent) { if (!previewName) return; const nm = previewName; previewName = null; if (model().parts.some((p) => p.name === nm)) { try { ctx.run([{ op: "delete_part", target: { part: nm } }], "Removed the collision hull preview."); } catch (e) { if (!silent) msg.textContent = "Could not remove the preview: " + e.message; } } unpv.style.display = "none"; pv.style.display = ""; }
      build.addEventListener("click", async () => {
        if (busy) { cancel = true; msg.textContent = "Cancelling…"; return; }
        const ps = partsNow(), why = refusal(ps); if (why) { msg.style.color = "#fca5a5"; msg.textContent = why; return; }
        const N = Math.round(+num.value); if (!(N >= LIMITS.MIN_FACES && N <= LIMITS.MAX_FACES)) { msg.style.color = "#fca5a5"; msg.textContent = "Pick between " + LIMITS.MIN_FACES + " and " + LIMITS.MAX_FACES + " flat sides for the collision shape."; return; }
        setBusy(true); cancel = false; pack = null; out.textContent = ""; zipBtn.disabled = true; pv.disabled = true; zipBtn.style.opacity = pv.style.opacity = ".5"; msg.style.color = "#E5E1F5"; msg.textContent = "Building…"; fill.style.width = "0";
        try {
          const glbFn = async (m) => { if (typeof a.toGlb === "function") return a.toGlb(m); return encodeGlb(m); };
          pack = await makePack(ps, { name: picked ? picked.name : a.S.name || "model", maxFaces: N, glb: glbFn, onProgress: (t, f) => { msg.textContent = t; fill.style.width = Math.round(f * 100) + "%"; }, shouldCancel: () => cancel || closed });
          if (closed) return; msg.style.color = "#86efac"; msg.textContent = "Done. Nothing has been downloaded yet — check the numbers, then press “Download ZIP”."; show(pack);
          zipBtn.disabled = false; zipBtn.style.opacity = "1"; if (pack.collision) { pv.disabled = false; pv.style.opacity = "1"; }
        } catch (err) { msg.style.color = err.message === "Cancelled" ? "#E5E1F5" : "#fca5a5"; msg.textContent = err.message === "Cancelled" ? "Cancelled — nothing was changed." : "Could not build the pack: " + err.message; }
        setBusy(false);
      });
      zipBtn.addEventListener("click", () => {
        if (!pack) return; const blob = new Blob([pack.zip], { type: "application/zip" }), u = URL.createObjectURL(blob), l = document.createElement("a"); l.href = u; l.download = pack.name + "_game_pack.zip"; document.body.appendChild(l); l.click(); l.remove(); setTimeout(() => URL.revokeObjectURL(u), 4000);
        msg.style.color = "#86efac"; msg.textContent = "Downloaded " + pack.name + "_game_pack.zip (" + fmt(pack.zip.length) + " bytes)."; if (a.setNote) a.setNote("Downloaded " + pack.name + "_game_pack.zip: " + pack.files.length + " files.", "ok");
      });
      pv.addEventListener("click", () => {
        if (!pack || !pack.collision || previewName) return; const nm = pack.name + PREVIEW_SUFFIX;
        try { if (!ctx.run([{ op: "gamepack_preview", name: nm, pos: b64(pack.collision.pos), idx: b64(pack.collision.idx) }], "Added the collision hull as a see-through preview. It is removed when you close the Game-ready pack window.")) { msg.style.color = "#fca5a5"; msg.textContent = "The hull was not shown. The reason is in the message bar above."; return; } previewName = nm; pv.style.display = "none"; unpv.style.display = ""; msg.style.color = "#E5E1F5"; msg.textContent = "The collision hull is shown as a see-through part. It goes away when you close this window, or press “Remove hull preview”."; } catch (e) { msg.style.color = "#fca5a5"; msg.textContent = "Could not show the hull: " + e.message; }
      });
      unpv.addEventListener("click", () => { removePreview(false); msg.style.color = "#E5E1F5"; msg.textContent = "Hull preview removed."; });
      refreshTop();
    }
    window.SyokMesh3DExt.add({ id: "game-pack", menu: "Export", label: "🎮 Game-ready pack…", run: openDialog });
  }

  const apiOut = { quickHull, hullCheck, sidesCheck, simplifyHull, collisionHull, overlapOf, buildLods, makePack, encodeGlb, readGlbInfo, pointsOf, refusal, safeName, LIMITS, PREVIEW_SUFFIX };
  if (typeof module !== "undefined" && module.exports) module.exports = apiOut;
  root.SyokMesh3DGamePack = Object.assign(root.SyokMesh3DGamePack || {}, apiOut);
})(typeof window !== "undefined" ? window : globalThis);
