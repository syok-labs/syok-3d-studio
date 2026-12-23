/*
 * Syok AI — 🧊 3D Studio "Edit mode": select points, edges or faces of one part and move, extrude, inset, bevel, subdivide or delete them.
 * Written from general mesh-modelling textbooks (half-edge style neighbour walking, mitre offsets); no third-party code.
 *
 * Pure maths comes first and runs in Node (module.exports). The browser panel at the bottom is only built when there is a window.
 * Every change is a normal 3D Studio operation (SyokMesh3DCore.registerOp), so undo, redo, saved versions and Team models replay it:
 *   mesh_move          { target:{part}, verts:[vertex numbers], d:[dx,dy,dz] }   move points (every copy at the same place moves with them)
 *   mesh_extrude       { target:{part}, faces:[triangle numbers], dist }          pull the faces out along their average direction, side walls added
 *   mesh_inset         { target:{part}, faces:[triangle numbers], amount }        shrink the faces inwards, a ring of faces is left around them
 *   mesh_bevel         { target:{part}, edges:[[a,b],…], width }                  flat 1-segment chamfer of edges that sit between two faces
 *   mesh_delete_faces  { target:{part}, faces:[triangle numbers] }
 *   mesh_subdivide     { target:{part}, faces:[triangle numbers] } or { all:true }
 * Vertex and triangle numbers are those of the part at the moment the step is made, so a replay is exact. "part" is accepted too when
 * the step goes through SyokMesh3DCore.normalizeOp (as steps from an AI reply do).
 *
 * Meshes saved for flat shading or UV seams repeat vertices at the same place; everything here first groups vertices by position
 * (rounded to 0.001 mm, the same trick as sculpting), so edges are found across seams and nothing cracks open.
 * Units: millimetres, y up. Triangles are counter-clockwise seen from outside.
 * Limits (honest): surface only, no per-vertex data except position survives an op that changes the vertex count (picture mapping
 * "uv"/"map" is dropped, like sculpting does); bevel is one flat segment; subdivide splits triangles straight (no smoothing).
 */
(function (root) {
  "use strict";
  const C = root.SyokMesh3DCore || (typeof require !== "undefined" ? require("./mesh3d-core.js") : null);
  const Q = 1e3;
  const MAX_TRIS = 4000000;

  // ------------------------------------------------------------------ small vector helpers (plain arrays)
  const sub = (a, b) => [a[0] - b[0], a[1] - b[1], a[2] - b[2]];
  const add = (a, b) => [a[0] + b[0], a[1] + b[1], a[2] + b[2]];
  const mul = (a, k) => [a[0] * k, a[1] * k, a[2] * k];
  const dot = (a, b) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
  const cross = (a, b) => [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]];
  const len = (a) => Math.hypot(a[0], a[1], a[2]);
  const unit = (a) => { const l = len(a); return l > 1e-12 ? [a[0] / l, a[1] / l, a[2] / l] : [0, 0, 0]; };

  // ------------------------------------------------------------------ mesh topology
  function triList(p) { if (p.idx) return p.idx; const n = p.pos.length / 3, a = new Uint32Array(n); for (let i = 0; i < n; i++) a[i] = i; return a; }
  /** Triangles + vertices grouped by position: gid[vertex] = group, reps[group] = the first vertex of that group. */
  function topo(part) {
    const idx = triList(part), pos = part.pos, n = pos.length / 3, gid = new Int32Array(n), gmap = new Map(), reps = [];
    for (let i = 0; i < n; i++) {
      const k = Math.round(pos[i * 3] * Q) + "," + Math.round(pos[i * 3 + 1] * Q) + "," + Math.round(pos[i * 3 + 2] * Q);
      let g = gmap.get(k); if (g === undefined) { g = reps.length; gmap.set(k, g); reps.push(i); } gid[i] = g;
    }
    return { pos, idx, n, T: idx.length / 3, gid, reps, G: reps.length };
  }
  const P = (tp, i) => [tp.pos[i * 3], tp.pos[i * 3 + 1], tp.pos[i * 3 + 2]];
  const tg = (tp, t, c) => tp.gid[tp.idx[t * 3 + c]];
  function triNormalRaw(a, b, c) { return cross(sub(b, a), sub(c, a)); } // length = 2 × area
  function ints(list, max, what) {
    if (!Array.isArray(list) || !list.length) throw new Error(`Select at least one ${what} first.`);
    const seen = new Set(), out = [];
    for (const v of list) {
      if (!Number.isInteger(v) || v < 0 || v >= max) throw new Error(`The selection does not fit this part any more (${what} number ${v} is not there). Select again.`);
      if (!seen.has(v)) { seen.add(v); out.push(v); }
    }
    return out;
  }
  /** Gives the new part data back: only vertices still used are kept (in their old order); "extra" holds the new vertices (x,y,z flat list, numbered from tp.n). */
  function commit(part, tp, tris, extra) {
    const total = tp.n + extra.length / 3, used = new Uint8Array(total);
    for (let i = 0; i < tris.length; i++) used[tris[i]] = 1;
    const remap = new Int32Array(total).fill(-1); let m = 0; for (let i = 0; i < total; i++) if (used[i]) remap[i] = m++;
    const pos = new Float32Array(m * 3);
    for (let i = 0; i < total; i++) { if (remap[i] < 0) continue; const o = remap[i] * 3; if (i < tp.n) { pos[o] = tp.pos[i * 3]; pos[o + 1] = tp.pos[i * 3 + 1]; pos[o + 2] = tp.pos[i * 3 + 2]; } else { const e = (i - tp.n) * 3; pos[o] = extra[e]; pos[o + 1] = extra[e + 1]; pos[o + 2] = extra[e + 2]; } }
    const idx = new Uint32Array(tris.length); for (let i = 0; i < tris.length; i++) idx[i] = remap[tris[i]];
    part.pos = pos; part.idx = idx; delete part.uv; delete part.map;
  }
  const newVert = (tp, extra, p) => { extra.push(p[0], p[1], p[2]); return tp.n + extra.length / 3 - 1; };
  const posOf = (tp, extra, id) => (id < tp.n ? P(tp, id) : [extra[(id - tp.n) * 3], extra[(id - tp.n) * 3 + 1], extra[(id - tp.n) * 3 + 2]]);
  /** True when every side of a triangle still points the same way after the move (a side that turned round or shrank to nothing means the offset overshot). */
  function sidesKeep(tp, extra, oldIds, newIds) {
    for (let c = 0; c < 3; c++) { const o = sub(P(tp, oldIds[(c + 1) % 3]), P(tp, oldIds[c])), nw = sub(posOf(tp, extra, newIds[(c + 1) % 3]), posOf(tp, extra, newIds[c])); if (len(o) > 1e-9 && dot(o, nw) <= 1e-12) return false; }
    return true;
  }
  const ek = (tp, a, b) => (a < b ? a * tp.G + b : b * tp.G + a); // undirected group-edge key
  const dk = (tp, a, b) => a * tp.G + b; // directed group-edge key

  // ------------------------------------------------------------------ move
  function moveVerts(part, verts, d) {
    if (!Array.isArray(d) || d.length !== 3 || d.some((v) => typeof v !== "number" || !Number.isFinite(v))) throw new Error("Move needs three numbers (x, y, z) in mm.");
    if (d.some((v) => Math.abs(v) > 1e6)) throw new Error("That move is far too large.");
    const tp = topo(part), vs = ints(verts, tp.n, "point"), gs = new Set(vs.map((v) => tp.gid[v]));
    const pos = new Float32Array(part.pos);
    for (let i = 0; i < tp.n; i++) if (gs.has(tp.gid[i])) { pos[i * 3] += d[0]; pos[i * 3 + 1] += d[1]; pos[i * 3 + 2] += d[2]; }
    part.pos = pos; // same number of vertices, so a picture mapping (uv) stays valid
  }

  // ------------------------------------------------------------------ extrude
  function extrudeFaces(part, faces, dist) {
    if (typeof dist !== "number" || !Number.isFinite(dist) || dist === 0) throw new Error("Extrude needs a distance that is not 0 (mm).");
    if (Math.abs(dist) > 1e6) throw new Error("That distance is far too large.");
    const tp = topo(part), F = ints(faces, tp.T, "face"), inF = new Uint8Array(tp.T); for (const t of F) inF[t] = 1;
    // directed group edges of the selection; a border edge is one whose opposite does not belong to the selection
    const have = new Set(); for (const t of F) for (let c = 0; c < 3; c++) have.add(dk(tp, tg(tp, t, c), tg(tp, t, (c + 1) % 3)));
    const border = []; // [vertex a, vertex b] (real vertex numbers from the selected triangle)
    for (const t of F) for (let c = 0; c < 3; c++) { const a = tg(tp, t, c), b = tg(tp, t, (c + 1) % 3); if (a !== b && !have.has(dk(tp, b, a))) border.push([tp.idx[t * 3 + c], tp.idx[t * 3 + (c + 1) % 3]]); }
    if (!border.length) throw new Error("The selection has no border (it is the whole closed surface), so there is nothing to pull out of. Select only part of the surface.");
    let n = [0, 0, 0];
    for (const t of F) n = add(n, triNormalRaw(P(tp, tp.idx[t * 3]), P(tp, tp.idx[t * 3 + 1]), P(tp, tp.idx[t * 3 + 2]))); // area-weighted
    if (len(n) < 1e-9) throw new Error("The selected faces point in opposite directions (or have no area), so there is no single direction to pull them. Pick a flatter patch.");
    n = unit(n);
    const extra = [], tris = [], mv = mul(n, dist), cap = new Map();
    const capOf = (i) => { let v = cap.get(i); if (v === undefined) { v = newVert(tp, extra, add(P(tp, i), mv)); cap.set(i, v); } return v; };
    for (let t = 0; t < tp.T; t++) { const a = tp.idx[t * 3], b = tp.idx[t * 3 + 1], c = tp.idx[t * 3 + 2]; if (inF[t]) tris.push(capOf(a), capOf(b), capOf(c)); else tris.push(a, b, c); }
    for (const [ia, ib] of border) { // side wall (own vertices, so flat shading stays crisp)
      const aO = newVert(tp, extra, P(tp, ia)), bO = newVert(tp, extra, P(tp, ib)), aN = newVert(tp, extra, add(P(tp, ia), mv)), bN = newVert(tp, extra, add(P(tp, ib), mv));
      tris.push(aO, bO, bN, aO, bN, aN); // the same winding for pulling out and pushing in: the wall turns with the direction of travel
    }
    commit(part, tp, tris, extra);
  }

  // ------------------------------------------------------------------ inset
  function insetFaces(part, faces, amount) {
    if (typeof amount !== "number" || !Number.isFinite(amount) || !(amount > 0)) throw new Error("Inset needs an amount greater than 0 (mm).");
    const tp = topo(part), F = ints(faces, tp.T, "face"), inF = new Uint8Array(tp.T); for (const t of F) inF[t] = 1;
    const have = new Set(); for (const t of F) for (let c = 0; c < 3; c++) have.add(dk(tp, tg(tp, t, c), tg(tp, t, (c + 1) % 3)));
    const border = []; // { t, c, a, b } directed border edge of triangle t from corner c
    for (const t of F) for (let c = 0; c < 3; c++) { const a = tg(tp, t, c), b = tg(tp, t, (c + 1) % 3); if (a !== b && !have.has(dk(tp, b, a))) border.push({ t, ia: tp.idx[t * 3 + c], ib: tp.idx[t * 3 + (c + 1) % 3], ic: tp.idx[t * 3 + (c + 2) % 3], a, b }); }
    if (!border.length) throw new Error("The selection has no border (it is the whole closed surface), so it cannot be shrunk inwards. Select only part of the surface.");
    // mitre offset of each border vertex: stays `amount` away from every border edge that meets there
    const acc = new Map(); // group -> { s:[sum of inward unit vectors], n }
    for (const e of border) {
      const A = P(tp, e.ia), B = P(tp, e.ib), C3 = P(tp, e.ic);
      const nf = unit(triNormalRaw(A, B, C3)), m = unit(cross(nf, unit(sub(B, A)))); // inward = left of the edge, seen from outside
      for (const g of [e.a, e.b]) { const r = acc.get(g) || { s: [0, 0, 0], n: 0 }; r.s = add(r.s, m); r.n++; acc.set(g, r); }
    }
    for (const r of acc.values()) if (r.n > 2) throw new Error("The selected faces touch each other at a single point, so there is no clear inside to shrink. Pick faces that join along an edge.");
    const off = new Map();
    for (const [g, r] of acc) { const l2 = dot(r.s, r.s); let o = l2 > 1e-9 ? mul(r.s, (amount * r.n) / l2) : [0, 0, 0]; const L = len(o); if (L > amount * 4) o = mul(o, (amount * 4) / L); off.set(g, o); }
    const extra = [], tris = [], inner = new Map();
    const innerOf = (i) => { let v = inner.get(i); if (v === undefined) { v = newVert(tp, extra, add(P(tp, i), off.get(tp.gid[i]))); inner.set(i, v); } return v; };
    const mapV = (i) => (off.has(tp.gid[i]) ? innerOf(i) : i);
    const flat = []; // new region triangles, to check they did not fold over
    for (let t = 0; t < tp.T; t++) {
      const a = tp.idx[t * 3], b = tp.idx[t * 3 + 1], c = tp.idx[t * 3 + 2];
      if (inF[t]) { const na = mapV(a), nb = mapV(b), nc = mapV(c); tris.push(na, nb, nc); flat.push([t, na, nb, nc]); } else tris.push(a, b, c);
    }
    const ring = [];
    for (const e of border) { const ia = e.ia, ib = e.ib, ja = innerOf(ia), jb = innerOf(ib); tris.push(ia, ib, jb, ia, jb, ja); ring.push([e, ia, ib, jb, ja]); }
    // nothing may fold over: every new face keeps looking the same way as the face it came from
    for (const [t, na, nb, nc] of flat) {
      const o = triNormalRaw(P(tp, tp.idx[t * 3]), P(tp, tp.idx[t * 3 + 1]), P(tp, tp.idx[t * 3 + 2])), nw = triNormalRaw(posOf(tp, extra, na), posOf(tp, extra, nb), posOf(tp, extra, nc));
      if ((len(o) > 1e-12 && dot(o, nw) <= 0) || !sidesKeep(tp, extra, [tp.idx[t * 3], tp.idx[t * 3 + 1], tp.idx[t * 3 + 2]], [na, nb, nc])) throw new Error("That inset is too deep for this selection (the faces would turn inside out). Use a smaller amount.");
    }
    for (const [e, ia, ib, jb, ja] of ring) {
      const nf = triNormalRaw(P(tp, tp.idx[e.t * 3]), P(tp, tp.idx[e.t * 3 + 1]), P(tp, tp.idx[e.t * 3 + 2])), r1 = triNormalRaw(posOf(tp, extra, ia), posOf(tp, extra, ib), posOf(tp, extra, jb)), r2 = triNormalRaw(posOf(tp, extra, ia), posOf(tp, extra, jb), posOf(tp, extra, ja));
      if (dot(nf, r1) < -1e-9 || dot(nf, r2) < -1e-9) throw new Error("That inset is too deep for this selection (the faces would turn inside out). Use a smaller amount.");
    }
    commit(part, tp, tris, extra);
  }

  // ------------------------------------------------------------------ delete
  function deleteFaces(part, faces) {
    const tp = topo(part), F = ints(faces, tp.T, "face"), gone = new Uint8Array(tp.T); for (const t of F) gone[t] = 1;
    if (F.length >= tp.T) throw new Error("That would delete every face of the part. Delete the whole part instead.");
    const tris = []; for (let t = 0; t < tp.T; t++) if (!gone[t]) tris.push(tp.idx[t * 3], tp.idx[t * 3 + 1], tp.idx[t * 3 + 2]);
    commit(part, tp, tris, []);
  }

  // ------------------------------------------------------------------ subdivide
  // Chosen method (no T-junctions, no cracks): every edge of a selected triangle is cut at its middle; a neighbour that is NOT selected
  // but shares a cut edge is split too, only as much as needed (1 cut → 2 triangles, 2 cuts → 3, 3 cuts → 4). The selection itself
  // becomes four triangles each. The middle point of an edge is shared by triangles that share the real vertex numbers, so hard edges
  // (flat shading) stay hard; positions always meet exactly.
  function subdivideFaces(part, faces, all) {
    const tp = topo(part);
    const F = all ? null : ints(faces, tp.T, "face");
    const cutEdge = new Set();
    if (all) { for (let t = 0; t < tp.T; t++) for (let c = 0; c < 3; c++) cutEdge.add(ek(tp, tg(tp, t, c), tg(tp, t, (c + 1) % 3))); }
    else for (const t of F) for (let c = 0; c < 3; c++) cutEdge.add(ek(tp, tg(tp, t, c), tg(tp, t, (c + 1) % 3)));
    const extra = [], tris = [], mids = new Map();
    const mid = (i, j) => { const k = i < j ? i * tp.n + j : j * tp.n + i; let v = mids.get(k); if (v === undefined) { v = newVert(tp, extra, mul(add(P(tp, i), P(tp, j)), 0.5)); mids.set(k, v); } return v; };
    let expect = 0;
    for (let t = 0; t < tp.T; t++) { let s = 0; for (let c = 0; c < 3; c++) { const a = tg(tp, t, c), b = tg(tp, t, (c + 1) % 3); if (a !== b && cutEdge.has(ek(tp, a, b))) s++; } expect += s === 0 ? 1 : s + 1; }
    if (expect > MAX_TRIS) throw new Error("That would make more than " + MAX_TRIS.toLocaleString("en-US") + " triangles. Select fewer faces.");
    for (let t = 0; t < tp.T; t++) {
      const v = [tp.idx[t * 3], tp.idx[t * 3 + 1], tp.idx[t * 3 + 2]], s = [0, 1, 2].map((c) => { const a = tg(tp, t, c), b = tg(tp, t, (c + 1) % 3); return a !== b && cutEdge.has(ek(tp, a, b)); }), cnt = s[0] + s[1] + s[2];
      if (cnt === 0) tris.push(v[0], v[1], v[2]);
      else if (cnt === 3) { const m01 = mid(v[0], v[1]), m12 = mid(v[1], v[2]), m20 = mid(v[2], v[0]); tris.push(v[0], m01, m20, m01, v[1], m12, m20, m12, v[2], m01, m12, m20); }
      else if (cnt === 1) { const r = s.indexOf(true), a = v[r], b = v[(r + 1) % 3], c = v[(r + 2) % 3], m = mid(a, b); tris.push(a, m, c, m, b, c); }
      else { // two cuts: the uncut edge is between corners u and u+1
        const u = s.indexOf(false), v2 = v[u], v0 = v[(u + 1) % 3], v1 = v[(u + 2) % 3], m01 = mid(v0, v1), m12 = mid(v1, v2);
        tris.push(m01, v1, m12);
        if (len(sub(P(tp, v0), posOf(tp, extra, m12))) <= len(sub(posOf(tp, extra, m01), P(tp, v2)))) tris.push(v0, m01, m12, v0, m12, v2); else tris.push(v0, m01, v2, m01, m12, v2);
      }
    }
    commit(part, tp, tris, extra);
  }

  // ------------------------------------------------------------------ bevel (flat chamfer, one segment)
  // Idea: at every end of a chosen edge the fan of triangles around the vertex is cut at the chosen edges into "sectors"; each sector gets
  // its own copy of the vertex, slid inside its faces so that it is `width` mm from each chosen edge that bounds the sector (mitre point).
  // The gap along a chosen edge is closed by one flat strip. Where 3 or more chosen edges meet, the little polygon in the middle is
  // closed too. Where just one chosen edge ends at a vertex (a "tip"), that vertex is split into two copies and the triangle on the far
  // side of its fan is split to close the gap, so the chamfer ends cleanly on the neighbouring face.
  function bevelEdges(part, edges, width) {
    if (typeof width !== "number" || !Number.isFinite(width) || !(width > 0)) throw new Error("Bevel needs a width greater than 0 (mm).");
    if (!Array.isArray(edges) || !edges.length) throw new Error("Select at least one edge first.");
    const tp = topo(part), G = tp.G;
    const dir = new Map();
    for (let t = 0; t < tp.T; t++) for (let c = 0; c < 3; c++) { const a = tg(tp, t, c), b = tg(tp, t, (c + 1) % 3); if (a === b) continue; const k = dk(tp, a, b); dir.set(k, dir.has(k) ? -2 : t); }
    const sel = new Map(); // undirected key -> { a, b, t1 (has a→b), t2 (has b→a) }
    for (const e of edges) {
      if (!Array.isArray(e) || e.length !== 2 || !Number.isInteger(e[0]) || !Number.isInteger(e[1]) || e[0] < 0 || e[1] < 0 || e[0] >= tp.n || e[1] >= tp.n) throw new Error("The selection does not fit this part any more. Select the edges again.");
      let a = tp.gid[e[0]], b = tp.gid[e[1]]; if (a === b) throw new Error("An edge with no length cannot be bevelled."); if (a > b) { const x = a; a = b; b = x; } // the same edge named either way round gives the same result
      const k = ek(tp, a, b); if (sel.has(k)) continue;
      const t1 = dir.get(dk(tp, a, b)), t2 = dir.get(dk(tp, b, a));
      if (t1 === undefined || t2 === undefined) throw new Error("An edge you picked has a face on one side only (it is an open border), so it cannot be bevelled. Bevel works on edges between two faces.");
      if (t1 === -2 || t2 === -2) throw new Error("An edge you picked is shared by more than two faces (or the faces face different ways), so it cannot be bevelled safely. Bevel works on clean edges between exactly two faces.");
      sel.set(k, { a, b, t1, t2 });
    }
    const selList = [...sel.entries()].sort((x, y) => x[0] - y[0]).map((x) => x[1]), endSet = new Set(); for (const s of selList) { endSet.add(s.a); endSet.add(s.b); }
    const ends = [...endSet].sort((x, y) => x - y); // fixed order, so the numbering of new points never depends on the order the edges were given in
    const vTris = new Map(); for (const v of ends) vTris.set(v, []);
    for (let t = 0; t < tp.T; t++) { const gs = [tg(tp, t, 0), tg(tp, t, 1), tg(tp, t, 2)]; for (let c = 0; c < 3; c++) { const l = vTris.get(gs[c]); if (l) { if (gs[(c + 1) % 3] === gs[c] || gs[(c + 2) % 3] === gs[c]) throw new Error("The mesh has zero-size faces next to the chosen edges. Clean it up first."); l.push(t); } } }
    const extra = [], mapped = Array.from(tp.idx), tipSplit = [], tipEnds = new Map(), caps = [];
    const cornerOf = (t, v) => { for (let c = 0; c < 3; c++) if (tg(tp, t, c) === v) return c; return -1; };
    const w = width;
    for (const v of ends) {
      const list = vTris.get(v), outE = new Map(), info = new Map(); // outE: group p -> triangle with directed edge v→p
      for (const t of list) { const c = cornerOf(t, v), p = tg(tp, t, (c + 1) % 3), q = tg(tp, t, (c + 2) % 3); if (outE.has(p)) throw new Error("The surface is not clean around one of the chosen edges' ends (too many faces meet there). Bevel is refused."); outE.set(p, t); info.set(t, { c, p, q }); }
      const nextOf = new Map(), hasPrev = new Set();
      for (const t of list) { const nx = outE.get(info.get(t).q); if (nx !== undefined) { nextOf.set(t, nx); hasPrev.add(nx); } }
      const starts = list.filter((t) => !hasPrev.has(t));
      let fan = [], closed;
      if (starts.length === 0) { closed = true; let t = list[0]; do { fan.push(t); t = nextOf.get(t); } while (t !== undefined && t !== list[0] && fan.length <= list.length); }
      else if (starts.length === 1) { closed = false; let t = starts[0]; while (t !== undefined && fan.length <= list.length) { fan.push(t); t = nextOf.get(t); } }
      else throw new Error("The surface is not clean around one of the chosen edges' ends (it is pinched). Bevel is refused.");
      if (fan.length !== list.length) throw new Error("The surface is not clean around one of the chosen edges' ends (it is pinched). Bevel is refused.");
      const crossSel = fan.map((t) => { const nx = nextOf.get(t); return nx !== undefined && sel.has(ek(tp, v, info.get(t).q)); });
      let order = fan, cr = crossSel;
      if (closed) { const i0 = crossSel.indexOf(true); if (i0 < 0) continue; const r = (i0 + 1) % fan.length; order = fan.slice(r).concat(fan.slice(0, r)); cr = crossSel.slice(r).concat(crossSel.slice(0, r)); }
      const sectors = []; let cur = []; // { tris, startSel, endSel }
      for (let i = 0; i < order.length; i++) { cur.push(order[i]); if (cr[i]) { sectors.push({ tris: cur, startSel: closed || sectors.length > 0, endSel: true }); cur = []; } }
      if (cur.length) sectors.push({ tris: cur, startSel: closed ? true : sectors.length > 0, endSel: closed ? true : false });
      if (!closed && sectors.length) { sectors[0].startSel = false; sectors[sectors.length - 1].endSel = false; }
      const k = closed ? sectors.length : sectors.length - 1;
      const V = P(tp, tp.reps[v]);
      const inward = (t, which) => { // unit vector inside triangle t, perpendicular to its edge from v to p (which = "p") or to q (which = "q")
        const { c, p, q } = info.get(t), A = V, Bp = P(tp, tp.reps[p]), Cq = P(tp, tp.reps[q]), nf = unit(triNormalRaw(A, Bp, Cq));
        return which === "p" ? unit(cross(nf, unit(sub(Bp, A)))) : mul(unit(cross(nf, unit(sub(Cq, A)))), -1);
      };
      const offsetOf = (sec) => {
        const first = sec.tris[0], last = sec.tris[sec.tris.length - 1];
        if (sec.startSel && sec.endSel) { const m1 = inward(first, "p"), m2 = inward(last, "q"), s = add(m1, m2), dd = 1 + dot(m1, m2); return mul(s, w / Math.max(dd, 0.25)); }
        if (sec.startSel) return mul(inward(first, "p"), w);
        return mul(inward(last, "q"), w);
      };
      const mk = (offset) => { const m = new Map(); return (i) => { let id = m.get(i); if (id === undefined) { id = newVert(tp, extra, add(P(tp, i), offset)); m.set(i, id); } return id; }; };
      const setCorner = (t, id) => { mapped[t * 3 + info.get(t).c] = id; };
      if (closed && k === 1) { // a tip: the chosen edge ends here
        const tris = sectors[0].tris, m = tris.length; if (m < 2) throw new Error("The surface is too small to bevel there.");
        const f1 = mk(mul(inward(tris[0], "p"), w)), f2 = mk(mul(inward(tris[m - 1], "q"), w));
        const ang = tris.map((t) => { const { p, q } = info.get(t), a = unit(sub(P(tp, tp.reps[p]), V)), b = unit(sub(P(tp, tp.reps[q]), V)); return Math.acos(Math.max(-1, Math.min(1, dot(a, b)))); });
        const tot = ang.reduce((x, y) => x + y, 0); let acc = 0, j = m - 1; for (let i = 0; i < m; i++) { if (acc + ang[i] >= tot / 2 - 1e-9) { j = i; break; } acc += ang[i]; }
        for (let i = 0; i < m; i++) { const t = tris[i], io = tp.idx[t * 3 + info.get(t).c]; if (i <= j) setCorner(t, f1(io)); else setCorner(t, f2(io)); }
        const tj = tris[j], ioj = tp.idx[tj * 3 + info.get(tj).c];
        tipSplit.push({ t: tj, c: info.get(tj).c, a1: f1(ioj), a2: f2(ioj) });
        tipEnds.set(v, { first: tris[0], last: tris[m - 1], f1, f2, tp0: tp.idx[tris[0] * 3 + info.get(tris[0]).c], tpL: tp.idx[tris[m - 1] * 3 + info.get(tris[m - 1]).c] });
      } else {
        const ids = [];
        for (const sec of sectors) { const f = mk(offsetOf(sec)); for (const t of sec.tris) setCorner(t, f(tp.idx[t * 3 + info.get(t).c])); ids.push({ first: sec.tris[0], c: info.get(sec.tris[0]).c }); }
        if (closed && k >= 3) caps.push(ids.map((s) => mapped[s.first * 3 + s.c]));
      }
    }
    // strip along every chosen edge
    const endVert = (t, v) => { const tip = tipEnds.get(v); if (tip) { const c = cornerOf(t, v), io = tp.idx[t * 3 + c]; return t === tip.first ? tip.f1(io) : tip.f2(io); } return mapped[t * 3 + cornerOf(t, v)]; };
    const out = [];
    const seenSplit = new Set(); for (const s of tipSplit) { if (seenSplit.has(s.t)) throw new Error("The surface is too small for a bevel of these edges (two ends meet in one face). Try fewer edges."); seenSplit.add(s.t); }
    for (let t = 0; t < tp.T; t++) out.push(mapped[t * 3], mapped[t * 3 + 1], mapped[t * 3 + 2]);
    for (const s of tipSplit) { const q = mapped[s.t * 3 + (s.c + 2) % 3]; out.push(s.a1, q, s.a2); }
    for (const e of selList) {
      const B1 = endVert(e.t1, e.b), A1 = endVert(e.t1, e.a), A2 = endVert(e.t2, e.a), B2 = endVert(e.t2, e.b);
      if (B1 !== A1 && A1 !== A2) out.push(B1, A1, A2); if (B1 !== A2 && A2 !== B2) out.push(B1, A2, B2);
    }
    for (const poly of caps) for (let i = 1; i + 1 < poly.length; i++) out.push(poly[0], poly[i], poly[i + 1]);
    // nothing may have folded over
    for (let t = 0; t < tp.T; t++) {
      const o = triNormalRaw(P(tp, tp.idx[t * 3]), P(tp, tp.idx[t * 3 + 1]), P(tp, tp.idx[t * 3 + 2])); if (len(o) < 1e-12) continue;
      const nw = triNormalRaw(posOf(tp, extra, mapped[t * 3]), posOf(tp, extra, mapped[t * 3 + 1]), posOf(tp, extra, mapped[t * 3 + 2]));
      if (dot(o, nw) <= 0 || !sidesKeep(tp, extra, [tp.idx[t * 3], tp.idx[t * 3 + 1], tp.idx[t * 3 + 2]], [mapped[t * 3], mapped[t * 3 + 1], mapped[t * 3 + 2]])) throw new Error("That bevel width is too big for these edges (faces would fold over). Use a smaller width.");
    }
    void G;
    commit(part, tp, out, extra);
  }

  // ------------------------------------------------------------------ selection helpers (also pure, also tested)
  /** Triangles that are connected to `tri` across shared edges and lie flat with it (normals within `deg` degrees). */
  function flatRegion(part, tri, deg) {
    const tp = topo(part), cosT = Math.cos(((deg == null ? 1 : deg) * Math.PI) / 180);
    if (!Number.isInteger(tri) || tri < 0 || tri >= tp.T) return [];
    const nrm = (t) => unit(triNormalRaw(P(tp, tp.idx[t * 3]), P(tp, tp.idx[t * 3 + 1]), P(tp, tp.idx[t * 3 + 2])));
    const byEdge = new Map(); for (let t = 0; t < tp.T; t++) for (let c = 0; c < 3; c++) { const a = tg(tp, t, c), b = tg(tp, t, (c + 1) % 3); if (a === b) continue; const k = ek(tp, a, b); let l = byEdge.get(k); if (!l) byEdge.set(k, (l = [])); l.push(t); }
    const seen = new Set([tri]), queue = [tri], n0 = nrm(tri);
    while (queue.length) { const t = queue.pop(); for (let c = 0; c < 3; c++) { const a = tg(tp, t, c), b = tg(tp, t, (c + 1) % 3); if (a === b) continue; for (const u of byEdge.get(ek(tp, a, b))) if (!seen.has(u) && dot(n0, nrm(u)) >= cosT) { seen.add(u); queue.push(u); } } }
    return [...seen].sort((x, y) => x - y);
  }
  /** Edges between exactly two faces whose normals differ by more than `deg` degrees → [[vertex, vertex], …]. */
  function sharpEdges(part, deg) {
    const tp = topo(part), cosT = Math.cos(((deg == null ? 30 : deg) * Math.PI) / 180);
    const nrm = (t) => unit(triNormalRaw(P(tp, tp.idx[t * 3]), P(tp, tp.idx[t * 3 + 1]), P(tp, tp.idx[t * 3 + 2])));
    const byEdge = new Map();
    for (let t = 0; t < tp.T; t++) for (let c = 0; c < 3; c++) { const a = tg(tp, t, c), b = tg(tp, t, (c + 1) % 3); if (a === b) continue; const k = ek(tp, a, b); let l = byEdge.get(k); if (!l) byEdge.set(k, (l = { a, b, ts: [] })); l.ts.push(t); }
    const out = []; for (const e of byEdge.values()) if (e.ts.length === 2 && dot(nrm(e.ts[0]), nrm(e.ts[1])) < cosT) out.push([tp.reps[e.a], tp.reps[e.b]]);
    return out;
  }
  /** Counts for tests and for the "is it still one closed solid?" line: undirected edges seen once (open), more than twice, or twice in the same direction. */
  function closedness(part) {
    const tp = topo(part), seen = new Map(); let open = 0, nonManifold = 0, twisted = 0;
    for (let t = 0; t < tp.T; t++) for (let c = 0; c < 3; c++) { const a = tg(tp, t, c), b = tg(tp, t, (c + 1) % 3); if (a === b) continue; const k = ek(tp, a, b), l = seen.get(k) || [0, 0]; l[a < b ? 0 : 1]++; seen.set(k, l); }
    for (const [l0, l1] of seen.values()) { if (l0 + l1 === 1) open++; else if (l0 + l1 > 2) nonManifold++; else if (l0 !== 1) twisted++; }
    return { open, nonManifold, twisted, closed: !open && !nonManifold && !twisted, edges: seen.size, triangles: tp.T, vertices: tp.G };
  }

  const EM = { topo, moveVerts, extrudeFaces, insetFaces, deleteFaces, subdivideFaces, bevelEdges, flatRegion, sharpEdges, closedness, OPS: ["mesh_move", "mesh_extrude", "mesh_inset", "mesh_bevel", "mesh_delete_faces", "mesh_subdivide"] };

  // ------------------------------------------------------------------ operations (replayed by undo / redo / saved versions)
  if (C && C.registerOp) {
    const one = (t) => { if (!t || t.parts.length !== 1) throw new Error("Edit mode works on one part at a time. Pick a single part first."); const p = t.parts[0]; p.pos = new Float32Array(p.pos); if (p.idx) p.idx = new Uint32Array(p.idx); return p; };
    const arrOf = (v, what) => (Array.isArray(v) && v.length ? null : `needs a list of ${what}`);
    const reg = (name, spec, fn, check) => { C.registerOp(name, spec, fn, true); C.EXTRA_CHECK = C.EXTRA_CHECK || {}; C.EXTRA_CHECK[name] = check; };
    const note = " Used by Edit mode (Tools menu): the numbers are the point / triangle numbers of the part at that moment.";
    reg("mesh_move", { doc: "Move chosen points of one part by d = [dx, dy, dz] mm. verts = vertex numbers." + note, args: {} }, (m, op, t) => { moveVerts(one(t), op.verts, op.d); return m; },
      (op) => arrOf(op.verts, "point numbers") || (!Array.isArray(op.d) || op.d.length !== 3 || op.d.some((v) => typeof v !== "number" || !Number.isFinite(v)) ? "mesh_move.d must be [dx, dy, dz] in mm" : null));
    reg("mesh_extrude", { doc: "Pull chosen triangles (faces) out along their average direction by dist mm (negative = push in). New side walls keep the solid closed." + note, args: { dist: "number!" } }, (m, op, t) => { extrudeFaces(one(t), op.faces, op.dist); return m; }, (op) => arrOf(op.faces, "face numbers"));
    reg("mesh_inset", { doc: "Shrink chosen triangles (faces) inwards by amount mm, leaving a ring of faces around them." + note, args: { amount: "number!" } }, (m, op, t) => { insetFaces(one(t), op.faces, op.amount); return m; }, (op) => arrOf(op.faces, "face numbers"));
    reg("mesh_bevel", { doc: "Chamfer chosen edges (each between two faces) flat, width mm from the edge along each face. edges = [[vertex, vertex], …]." + note, args: { width: "number!" } }, (m, op, t) => { bevelEdges(one(t), op.edges, op.width); return m; },
      (op) => arrOf(op.edges, "edges") || (op.edges.some((e) => !Array.isArray(e) || e.length !== 2) ? "mesh_bevel.edges must be pairs of point numbers" : null));
    reg("mesh_delete_faces", { doc: "Delete chosen triangles (faces) of one part." + note, args: {} }, (m, op, t) => { deleteFaces(one(t), op.faces); return m; }, (op) => arrOf(op.faces, "face numbers"));
    reg("mesh_subdivide", { doc: "Split chosen triangles (faces) into smaller ones at the middle of their edges (all:true = the whole part). Neighbours are split just enough to leave no cracks." + note, args: { all: "boolean" } }, (m, op, t) => { subdivideFaces(one(t), op.faces, op.all === true); return m; },
      (op) => (op.all === true ? null : arrOf(op.faces, "face numbers")));
  }
  if (typeof module !== "undefined" && module.exports) module.exports = EM;
  root.SyokMesh3DEdit = EM;

  // ------------------------------------------------------------------ the panel (browser only)
  if (typeof window !== "undefined" && window.SyokMesh3DExt) {
    let st = null; // the open panel's state
    const BTN = "border:1px solid #3b3358;background:#1a1530;color:#e8e4f5;border-radius:6px;padding:3px 8px;font:inherit;font-size:12.5px;cursor:pointer";
    const INP = "width:58px;background:#0e0a1c;color:#e8e4f5;border:1px solid #3b3358;border-radius:6px;padding:3px 5px;font:inherit;font-size:12.5px";
    const GRAD = "linear-gradient(135deg,#7C3AED,#6366F1)";
    function open(api, ctx) {
      const a = ctx.needSel("Tap the part you want to edit in the 3D view (or in the Parts list), then open Edit mode.");
      if (!a) return;
      const t = a.T && a.T();
      if (!t || !a.V || !a.V.host || !a.V.scene) { a.setNote("The 3D viewer is not ready yet. Try again in a moment.", "err"); return; }
      const host = a.V.host; if (getComputedStyle(host).position === "static") host.style.position = "relative";
      st = { api: a, ctx, t, host, scene: a.V.scene, mode: "face", verts: new Set(), edges: new Map(), faces: new Set(), flat: true, step: 1, part: a.S.selected, model: a.S.hist.model, tp: null, keep: false, down: null, group: new t.Group() };
      st.scene.add(st.group);
      buildPanel();
      st.onDown = (e) => { st.down = [e.clientX, e.clientY, e.button]; };
      st.onUp = (e) => {
        const d = st.down; st.down = null; if (!d || d[2] !== 0 || e.target !== a.V.renderer.domElement) return;
        if (Math.hypot(e.clientX - d[0], e.clientY - d[1]) > 6) return; // a drag is orbiting, not picking
        a.V.down = null; // the viewer's own part picking must not also run
        pick(e);
      };
      st.onKey = (e) => { if (e.key === "Escape") close(); };
      host.addEventListener("pointerdown", st.onDown, true); host.addEventListener("pointerup", st.onUp, true); document.addEventListener("keydown", st.onKey);
      st.timer = setInterval(watch, 150);
      refresh(true);
      a.setNote("Edit mode is on for “" + st.part + "”. Click to pick (hold Shift to add more). Dragging still turns the view.", "ok");
    }
    function close() {
      if (!st) return; const s = st; st = null;
      clearInterval(s.timer); s.host.removeEventListener("pointerdown", s.onDown, true); s.host.removeEventListener("pointerup", s.onUp, true); document.removeEventListener("keydown", s.onKey);
      clearGroup(s); s.scene.remove(s.group); if (s.panel && s.panel.parentNode) s.panel.parentNode.removeChild(s.panel);
    }
    function clearGroup(s) { for (const o of s.group.children.slice()) { s.group.remove(o); if (o.geometry) o.geometry.dispose(); if (o.material) o.material.dispose(); } }
    const partNow = () => { const m = st.api.S.hist && st.api.S.hist.model; return m ? m.parts.find((p) => p.name === st.part) : null; };
    function clearSel() { st.verts.clear(); st.edges.clear(); st.faces.clear(); }
    function watch() {
      if (!st) return; const a = st.api;
      if (!a.S.hist || a.V.scene !== st.scene) return close();
      if (a.showingBefore && a.showingBefore()) return;
      if (a.S.selected !== st.part) { if (a.S.selected && a.S.hist.model.parts.some((p) => p.name === a.S.selected)) { st.part = a.S.selected; clearSel(); refresh(true); } else { a.setNote("Edit mode closed: no part is selected any more.", ""); close(); } return; }
      if (a.S.hist.model !== st.model) { st.model = a.S.hist.model; if (!st.keep) clearSel(); st.keep = false; refresh(true); }
    }
    function refresh(rebuildTopo) {
      if (!st) return; const p = partNow(); if (!p) return close();
      if (rebuildTopo || !st.tp) st.tp = topo(p);
      draw(p); summary();
    }
    // ---- picking
    function pick(e) {
      const a = st.api, V = a.V, p = partNow(), tp = st.tp; if (!p || !tp) return;
      const rect = V.renderer.domElement.getBoundingClientRect(), t = st.t;
      const ndc = new t.Vector2(((e.clientX - rect.left) / rect.width) * 2 - 1, -((e.clientY - rect.top) / rect.height) * 2 + 1), rc = new t.Raycaster(); rc.setFromCamera(ndc, V.camera);
      const mesh = V.meshes.find((m) => m.userData.part === st.part), hit = mesh ? rc.intersectObject(mesh, false)[0] : null;
      if (!hit) { if (!e.shiftKey) { clearSel(); refresh(false); } return; }
      const tri = hit.faceIndex, pt = mesh.worldToLocal(hit.point.clone()), at = [pt.x, pt.y, pt.z];
      if (!Number.isInteger(tri) || tri < 0 || tri >= tp.T) return;
      const corner = (c) => tp.gid[tp.idx[tri * 3 + c]], cp = (c) => P(tp, tp.idx[tri * 3 + c]);
      if (!e.shiftKey) clearSel();
      if (st.mode === "point") {
        let best = 0, bd = Infinity; for (let c = 0; c < 3; c++) { const d = len(sub(cp(c), at)); if (d < bd) { bd = d; best = c; } }
        const g = corner(best); if (e.shiftKey && st.verts.has(g)) st.verts.delete(g); else st.verts.add(g);
      } else if (st.mode === "edge") {
        let best = 0, bd = Infinity; for (let c = 0; c < 3; c++) { const A = cp(c), B = cp((c + 1) % 3), ab = sub(B, A), k = Math.max(0, Math.min(1, dot(sub(at, A), ab) / (dot(ab, ab) || 1))), d = len(sub(at, add(A, mul(ab, k)))); if (d < bd) { bd = d; best = c; } }
        const ga = corner(best), gb = corner((best + 1) % 3), key = ga < gb ? ga + "_" + gb : gb + "_" + ga;
        if (ga !== gb) { if (e.shiftKey && st.edges.has(key)) st.edges.delete(key); else st.edges.set(key, [ga, gb]); }
      } else {
        const set = st.flat ? flatRegion(p, tri, 1) : [tri];
        if (e.shiftKey && st.faces.has(tri)) for (const x of set) st.faces.delete(x); else for (const x of set) st.faces.add(x);
      }
      refresh(false);
    }
    // ---- what the selection means for each action
    const vertsOfSel = () => {
      const tp = st.tp, out = new Set();
      if (st.mode === "point") for (const g of st.verts) out.add(tp.reps[g]);
      else if (st.mode === "edge") for (const [a, b] of st.edges.values()) { out.add(tp.reps[a]); out.add(tp.reps[b]); }
      else for (const t of st.faces) for (let c = 0; c < 3; c++) out.add(tp.idx[t * 3 + c]);
      return [...out].sort((x, y) => x - y);
    };
    function summary() {
      if (!st || !st.sumEl) return;
      const n = st.mode === "point" ? st.verts.size : st.mode === "edge" ? st.edges.size : st.faces.size, nm = st.mode === "point" ? "point" : st.mode === "edge" ? "edge" : "triangle";
      st.sumEl.textContent = n ? `${n} ${nm}${n === 1 ? "" : "s"} selected` : `Nothing selected. Click the part to pick ${st.mode === "point" ? "a point" : st.mode === "edge" ? "an edge" : "a face"}.`;
      for (const b of st.modeBtns) { const on = b.dataset.mode === st.mode; b.style.background = on ? GRAD : "#1a1530"; b.style.borderColor = on ? "#7C3AED" : "#3b3358"; }
    }
    // ---- drawing the selection (small markers and lines in the 3D scene)
    function draw(p) {
      const s = st, t = s.t, tp = s.tp; clearGroup(s);
      const mat = (c, o) => ({ color: c, depthTest: false, transparent: true, opacity: o == null ? 1 : o });
      const addPts = (arr, color, size) => { if (!arr.length) return; const g = new t.BufferGeometry(); g.setAttribute("position", new t.BufferAttribute(new Float32Array(arr), 3)); const pts = new t.Points(g, new t.PointsMaterial({ ...mat(color), size, sizeAttenuation: false })); pts.renderOrder = 999; s.group.add(pts); };
      const addLines = (arr, color) => { if (!arr.length) return; const g = new t.BufferGeometry(); g.setAttribute("position", new t.BufferAttribute(new Float32Array(arr), 3)); const l = new t.LineSegments(g, new t.LineBasicMaterial(mat(color))); l.renderOrder = 998; s.group.add(l); };
      if (s.mode === "point" && tp.G <= 40000) { const all = []; for (let g = 0; g < tp.G; g++) { const q = P(tp, tp.reps[g]); all.push(q[0], q[1], q[2]); } addPts(all, 0x8b7fd6, 5); }
      if (s.mode === "point") { const sel = []; for (const g of s.verts) { const q = P(tp, tp.reps[g]); sel.push(q[0], q[1], q[2]); } addPts(sel, 0xffb020, 10); }
      if (s.mode === "edge") { const ln = [], ends = []; for (const [ga, gb] of s.edges.values()) { const A = P(tp, tp.reps[ga]), B = P(tp, tp.reps[gb]); ln.push(...A, ...B); ends.push(...A, ...B); } addLines(ln, 0xffb020); addPts(ends, 0xffb020, 7); }
      if (s.mode === "face" && s.faces.size) {
        const ln = [], fill = []; for (const f of s.faces) { const q = [0, 1, 2].map((c) => P(tp, tp.idx[f * 3 + c])); fill.push(...q[0], ...q[1], ...q[2]); ln.push(...q[0], ...q[1], ...q[1], ...q[2], ...q[2], ...q[0]); }
        const g = new t.BufferGeometry(); g.setAttribute("position", new t.BufferAttribute(new Float32Array(fill), 3)); const m = new t.Mesh(g, new t.MeshBasicMaterial({ ...mat(0xffb020, 0.35), side: t.DoubleSide })); m.renderOrder = 997; s.group.add(m); addLines(ln, 0xffb020);
      }
    }
    // ---- actions
    function act(op, fields, say, keep) {
      if (!st) return false; const a = st.api;
      const p = partNow(); if (!p) return false;
      st.keep = !!keep;
      const ok = st.ctx.run([{ op, target: { part: st.part }, ...fields }], say);
      if (!ok) st.keep = false;
      if (st) watch();
      return ok;
    }
    const num = (el, def) => { const v = parseFloat(el.value); return Number.isFinite(v) ? v : def; };
    function needFaces() { if (st.faces.size) return [...st.faces].sort((x, y) => x - y); st.api.setNote("Switch to “Face” and click a face first (Shift-click for more).", "err"); return null; }
    function needEdges() { if (st.edges.size) return [...st.edges.values()].map(([ga, gb]) => [st.tp.reps[ga], st.tp.reps[gb]]); st.api.setNote("Switch to “Edge” and click an edge first (Shift-click for more, or use “Pick all sharp edges”).", "err"); return null; }
    function moveBy(d, say) { const v = vertsOfSel(); if (!v.length) { st.api.setNote("Pick something to move first.", "err"); return; } act("mesh_move", { verts: v, d }, say, true); }
    function buildPanel() {
      const s = st, el = document.createElement("div");
      el.id = "m3EditPanel"; el.setAttribute("role", "dialog"); el.setAttribute("aria-label", "Edit mode");
      el.style.cssText = "position:absolute;top:8px;left:8px;z-index:30;width:262px;max-height:calc(100% - 16px);overflow:auto;background:rgba(7,5,14,.94);color:#e8e4f5;border:1px solid #3b3358;border-radius:10px;padding:9px 10px;font:12.5px/1.45 system-ui,sans-serif;box-shadow:0 6px 24px rgba(0,0,0,.5)";
      const row = (inner) => `<div style="display:flex;gap:5px;align-items:center;flex-wrap:wrap;margin:5px 0">${inner}</div>`;
      const btn = (id, label, title) => `<button type="button" data-a="${id}" title="${title || ""}" style="${BTN}">${label}</button>`;
      const axis = (ax) => row(`<span style="width:14px;font-weight:600">${ax.toUpperCase()}</span>${btn("n" + ax, "−", "Move " + ax.toUpperCase() + " down by the step")}<input type="number" data-f="d${ax}" value="0" step="any" aria-label="Move ${ax.toUpperCase()} by (mm)" style="${INP}">${btn("p" + ax, "+", "Move " + ax.toUpperCase() + " up by the step")}`);
      el.innerHTML = `<div style="display:flex;align-items:center;justify-content:space-between"><b style="font-size:13.5px;background:${GRAD};-webkit-background-clip:text;background-clip:text;color:transparent">🔷 Edit mode</b><button type="button" data-a="close" aria-label="Close Edit mode" style="${BTN}">✕</button></div>
<div style="opacity:.8">Part: <b data-f="part"></b>. Click = pick. Shift-click = add or remove. Drag = turn the view. Esc = close.</div>
${row(["point|Point", "edge|Edge", "face|Face"].map((x) => { const [m, l] = x.split("|"); return `<button type="button" data-mode="${m}" style="${BTN}">${l}</button>`; }).join(""))}
<label style="display:flex;gap:5px;align-items:center"><input type="checkbox" data-f="flat" checked> Pick the whole flat area</label>
<div data-f="sum" style="margin:6px 0;color:#c9bff5"></div>
<div style="border-top:1px solid #2a2342;margin-top:4px;padding-top:4px"><b>Move</b> <span style="opacity:.8">step</span> <input type="number" data-f="step" value="1" min="0" step="any" aria-label="Step for the − and + buttons (mm)" style="${INP}"> mm</div>
${axis("x")}${axis("y")}${axis("z")}
${row(btn("movenum", "Move by these numbers", "Moves the picked points by the three numbers (mm)"))}
<div style="border-top:1px solid #2a2342;margin-top:4px;padding-top:4px"><b>Faces</b> (Face mode)</div>
${row(`${btn("extrude", "Extrude", "Pull the faces out")}<input type="number" data-f="dist" value="5" step="any" aria-label="Extrude distance (mm)" style="${INP}"> mm`)}
${row(`${btn("inset", "Inset", "Shrink the faces inwards")}<input type="number" data-f="amt" value="2" min="0" step="any" aria-label="Inset amount (mm)" style="${INP}"> mm`)}
${row(btn("sub", "Subdivide", "Split into smaller triangles") + btn("subAll", "Subdivide all", "Split every triangle of the part") + btn("del", "Delete faces", "Remove the picked faces"))}
<div style="border-top:1px solid #2a2342;margin-top:4px;padding-top:4px"><b>Edges</b> (Edge mode)</div>
${row(`${btn("bevel", "Bevel", "Cut the edge flat")}<input type="number" data-f="wid" value="2" min="0" step="any" aria-label="Bevel width (mm)" style="${INP}"> mm`)}
${row(btn("sharp", "Pick all sharp edges", "Picks every edge where two faces meet at a corner (more than 30°)") + btn("clear", "Clear", "Un-pick everything"))}
<div style="opacity:.7;margin-top:4px">Undo (Ctrl+Z) takes back any step.</div>`;
      s.panel = el; s.host.appendChild(el);
      const f = (n) => el.querySelector(`[data-f="${n}"]`); s.sumEl = f("sum"); s.modeBtns = [...el.querySelectorAll("[data-mode]")]; f("part").textContent = s.part;
      s.modeBtns.forEach((b) => b.addEventListener("click", () => { s.mode = b.dataset.mode; clearSel(); refresh(false); }));
      f("flat").addEventListener("change", (e) => { s.flat = e.target.checked; });
      el.addEventListener("keydown", (e) => { if (e.key !== "Escape") e.stopPropagation(); }); // typing in a box must not reach the viewer's shortcuts
      el.addEventListener("click", (e) => {
        const b = e.target.closest && e.target.closest("[data-a]"); if (!b || !st) return; const id = b.dataset.a, step = Math.max(0, num(f("step"), 1)), part = st.part;
        if (id === "close") return close();
        if (id === "clear") { clearSel(); return refresh(false); }
        const ax = { x: 0, y: 1, z: 2 };
        if (/^[np][xyz]$/.test(id)) { const d = [0, 0, 0]; d[ax[id[1]]] = (id[0] === "p" ? 1 : -1) * step; return step > 0 ? moveBy(d, `Moved the picked points ${id[0] === "p" ? "+" : "−"}${step} mm along ${id[1].toUpperCase()} on ${part}.`) : st.api.setNote("Step must be more than 0.", "err"); }
        if (id === "movenum") { const d = [num(f("dx"), 0), num(f("dy"), 0), num(f("dz"), 0)]; return d.some((v) => v) ? moveBy(d, `Moved the picked points by (${d.join(", ")}) mm on ${part}.`) : st.api.setNote("Type a move in X, Y or Z first (or use the − and + buttons).", "err"); }
        if (id === "extrude") { const F = needFaces(); const d = num(f("dist"), 0); if (F) act("mesh_extrude", { faces: F, dist: d }, `Extruded ${F.length} triangle${F.length === 1 ? "" : "s"} by ${d} mm on ${part}.`); return; }
        if (id === "inset") { const F = needFaces(); const d = num(f("amt"), 0); if (F) act("mesh_inset", { faces: F, amount: d }, `Inset ${F.length} triangle${F.length === 1 ? "" : "s"} by ${d} mm on ${part}.`); return; }
        if (id === "sub") { const F = needFaces(); if (F) act("mesh_subdivide", { faces: F }, `Subdivided ${F.length} triangle${F.length === 1 ? "" : "s"} on ${part}.`); return; }
        if (id === "subAll") return void act("mesh_subdivide", { all: true }, `Subdivided every triangle of ${part}.`);
        if (id === "del") { const F = needFaces(); if (F) act("mesh_delete_faces", { faces: F }, `Deleted ${F.length} triangle${F.length === 1 ? "" : "s"} from ${part}.`); return; }
        if (id === "bevel") { const E = needEdges(); const d = num(f("wid"), 0); if (E) act("mesh_bevel", { edges: E, width: d }, `Bevelled ${E.length} edge${E.length === 1 ? "" : "s"} by ${d} mm on ${part}.`); return; }
        if (id === "sharp") { const p = partNow(); if (!p) return; st.mode = "edge"; clearSel(); for (const [a, b] of sharpEdges(p, 30)) { const ga = st.tp.gid[a], gb = st.tp.gid[b]; st.edges.set(ga < gb ? ga + "_" + gb : gb + "_" + ga, [ga, gb]); } refresh(false); if (!st.edges.size) st.api.setNote("This part has no sharp edges (every neighbouring pair of faces is nearly flat).", ""); }
      });
    }
    window.SyokMesh3DExt.add({ id: "edit-mode", menu: "Tools", label: "🔷 Edit mode (points, edges, faces)…", run(api, ctx) { if (st) close(); else open(api, ctx); } });
    EM._ui = { state: () => st, close };
  }
})(typeof window !== "undefined" ? window : globalThis);
