// 🧊 3D Studio — UV unwrap and texture paint (app/mesh3d-uv.js). Plain Node, no browser.  Run: node test/feature-uv.test.cjs
const assert = require("assert"), path = require("path");
const C = require(path.join(__dirname, "..", "app", "mesh3d-core.js"));
globalThis.SyokMesh3DCore = C; // the feature file registers its ops on the shared core
try { require(path.join(__dirname, "..", "app", "mesh3d-pro-core.js")); } catch (e) { console.log("(pro core not loaded: " + e.message + ")"); } // only to know the sculpt op
const U = require(path.join(__dirname, "..", "app", "mesh3d-uv.js"));
let n = 0; const ok = (cond, msg) => { assert.ok(cond, "FAILED: " + msg); n++; console.log("ok - " + msg); };
const near = (a, b, e) => Math.abs(a - b) <= e;

// ---------- helpers
const cube = C.boxGeom(20, 20, 20), sph = C.sphereGeom(15, 24);
const idxOf = (g) => (g.idx instanceof Uint32Array ? g.idx : Uint32Array.from(g.idx));
const posOf = (g) => (g.pos instanceof Float32Array ? g.pos : Float32Array.from(g.pos));
const wid = (pos) => U.weldIds(pos);
const triArea3 = (pos, idx, t) => { const [a, b, c] = [idx[t * 3], idx[t * 3 + 1], idx[t * 3 + 2]]; const e1 = [0, 1, 2].map((k) => pos[b * 3 + k] - pos[a * 3 + k]), e2 = [0, 1, 2].map((k) => pos[c * 3 + k] - pos[a * 3 + k]); return Math.hypot(e1[1] * e2[2] - e1[2] * e2[1], e1[2] * e2[0] - e1[0] * e2[2], e1[0] * e2[1] - e1[1] * e2[0]) / 2; };
const triUv = (r, t) => [0, 1, 2].flatMap((k) => [r.uv[r.idx[t * 3 + k] * 2], r.uv[r.idx[t * 3 + k] * 2 + 1]]);
const signedUv = (q) => ((q[2] - q[0]) * (q[5] - q[1]) - (q[4] - q[0]) * (q[3] - q[1])) / 2;
function chartsOverlap(r) { // real triangle-vs-triangle test between triangles of DIFFERENT charts
  const co = r.report.chartOf, T = r.idx.length / 3, tris = Array.from({ length: T }, (_, t) => triUv(r, t)); let pairs = 0;
  for (let i = 0; i < T; i++) for (let j = i + 1; j < T; j++) { if (co[i] === co[j]) continue; pairs++; const a = tris[i], b = tris[j]; if (Math.max(a[0], a[2], a[4]) < Math.min(b[0], b[2], b[4]) - 1e-9 || Math.max(b[0], b[2], b[4]) < Math.min(a[0], a[2], a[4]) - 1e-9 || Math.max(a[1], a[3], a[5]) < Math.min(b[1], b[3], b[5]) - 1e-9 || Math.max(b[1], b[3], b[5]) < Math.min(a[1], a[3], a[5]) - 1e-9) continue; if (U.trisOverlap(a, b, 1e-9)) return true; }
  return false;
}
function overlapInsideCharts(r) { const co = r.report.chartOf, by = new Map(); for (let t = 0; t < co.length; t++) { if (!by.has(co[t])) by.set(co[t], []); by.get(co[t]).push(triUv(r, t)); } for (const l of by.values()) if (U.anyOverlap(l)) return true; return false; }
const same = (a, b) => a.length === b.length && a.every((v, i) => v === b[i]);

// ---------- the overlap test itself (so the later "no overlap" checks mean something)
ok(U.trisOverlap([0, 0, 2, 0, 0, 2], [0.5, 0.5, 2.5, 0.5, 0.5, 2.5], 1e-9), "overlap test: two triangles that share area overlap");
ok(!U.trisOverlap([0, 0, 1, 0, 0, 1], [1, 0, 1, 1, 0, 1], 1e-9), "overlap test: triangles that only share an edge do not overlap");
ok(!U.trisOverlap([0, 0, 1, 0, 0, 1], [2, 2, 3, 2, 2, 3], 1e-9), "overlap test: far apart triangles do not overlap");

// ---------- cube
const rc = U.unwrap(posOf(cube), idxOf(cube), { margin: 0.02, size: 1024 }), cr = rc.report;
console.log("cube report:", JSON.stringify({ ...cr, chartOf: undefined }));
ok(cr.charts <= 6 && cr.charts >= 1, `cube: ${cr.charts} charts (6 at most: coplanar faces are merged)`);
ok(cr.charts === 6, "cube: exactly 6 charts, one per face (faces meet at 90°, too bent to flatten together)");
ok(rc.idx.length === idxOf(cube).length, `cube: triangle count unchanged (${rc.idx.length / 3})`);
ok(rc.uv.length === (rc.pos.length / 3) * 2, "cube: two uv numbers per vertex");
ok(rc.uv.every((v) => v >= 0 && v <= 1), "cube: every UV is inside 0..1");
ok(!chartsOverlap(rc), "cube: no triangle of one chart overlaps a triangle of another chart (real triangle test)");
ok(!overlapInsideCharts(rc), "cube: no overlap inside a chart either");
ok(cr.efficiency > 50, `cube: packing efficiency ${cr.efficiency}% > 50%`);
// margin: chart bounding boxes are at least `margin` apart
{
  const co = cr.chartOf, bb = new Map(); for (let t = 0; t < co.length; t++) { const q = triUv(rc, t); const b = bb.get(co[t]) || [1, 1, 0, 0]; b[0] = Math.min(b[0], q[0], q[2], q[4]); b[1] = Math.min(b[1], q[1], q[3], q[5]); b[2] = Math.max(b[2], q[0], q[2], q[4]); b[3] = Math.max(b[3], q[1], q[3], q[5]); bb.set(co[t], b); }
  const L = [...bb.values()]; let gap = Infinity; for (let i = 0; i < L.length; i++) for (let j = i + 1; j < L.length; j++) gap = Math.min(gap, Math.max(L[j][0] - L[i][2], L[i][0] - L[j][2], L[j][1] - L[i][3], L[i][1] - L[j][3]));
  ok(gap >= cr.margin - 1e-6 && cr.margin === 0.02, `cube: chart rectangles are ${gap.toFixed(4)} apart (≥ margin 0.02)`);
}
// planar faces: UV area / 3D area is the same number for every triangle (one common scale, no stretch)
{
  const rs = []; for (let t = 0; t < rc.idx.length / 3; t++) rs.push(Math.abs(signedUv(triUv(rc, t))) / triArea3(rc.pos, rc.idx, t));
  const mn = Math.min(...rs), mx = Math.max(...rs);
  ok(near(mx / mn, 1, 1e-4), `cube: UV area / 3D area is constant on planar faces (min ${mn.toExponential(4)}, max ${mx.toExponential(4)})`);
  ok(cr.stretch.max < 1.0001 && cr.stretch.p99 < 1.0001 && near(cr.stretch.mean, 1, 1e-4), `cube: stretch is 1.000 (mean ${cr.stretch.mean.toFixed(4)}, worst 1% ${cr.stretch.p99.toFixed(4)})`);
  ok(near(cr.uvPerMm * cr.uvPerMm * 6 * 400 * 100, cr.efficiency, 0.06), `cube: scale ${cr.uvPerMm.toFixed(5)} UV per mm matches the efficiency (6 faces of 20×20 mm)`);
  let a = 0; for (let t = 0; t < rc.idx.length / 3; t++) a += Math.abs(signedUv(triUv(rc, t)));
  ok(near(a * 100, cr.efficiency, 0.06), `cube: efficiency ${cr.efficiency}% equals the real triangle area in the atlas (${(a * 100).toFixed(2)}%)`);
}
// winding is kept: every triangle that faced out before still faces the same way (UV area sign equals everywhere, 3D normals untouched)
{
  const signs = new Set(); for (let t = 0; t < rc.idx.length / 3; t++) signs.add(Math.sign(signedUv(triUv(rc, t))));
  ok(signs.size === 1, "cube: all triangles have the same UV winding (none flipped)");
  let same3 = true; const P = posOf(cube), I = idxOf(cube); for (let t = 0; t < I.length / 3; t++) for (let k = 0; k < 3; k++) for (let c = 0; c < 3; c++) if (P[I[t * 3 + k] * 3 + c] !== rc.pos[rc.idx[t * 3 + k] * 3 + c]) same3 = false;
  ok(same3, "cube: triangle i still has exactly the same 3D corners as before (order and winding kept)");
}
// vertices: only seam copies
{
  const w0 = wid(posOf(cube)).count, w1 = wid(rc.pos).count, per = new Map(); // how many charts use each welded vertex
  const co = cr.chartOf; for (let t = 0; t < co.length; t++) for (let k = 0; k < 3; k++) { const g = wid(rc.pos).ids[rc.idx[t * 3 + k]]; if (!per.has(g)) per.set(g, new Set()); per.get(g).add(co[t]); }
  const expect = [...per.values()].reduce((s, x) => s + x.size, 0);
  ok(w1 === w0, `cube: the unwrapped mesh has the same ${w0} places in space (no new positions)`);
  ok(rc.pos.length / 3 === expect && cr.vertsOut === expect, `cube: ${rc.pos.length / 3} vertices = one per chart per place (${expect}); growth is only seam copies`);
  ok(cr.seamVertsAdded === cr.vertsOut - w0, `cube: seamVertsAdded ${cr.seamVertsAdded} = vertsOut − places`);
  ok(cr.seams === 12, `cube: 12 seam edges (all 12 cube edges are cuts), got ${cr.seams}`);
}
// seam vertices share position
{
  const groups = new Map(); const W = wid(rc.pos); for (let v = 0; v < rc.pos.length / 3; v++) { const g = W.ids[v]; if (!groups.has(g)) groups.set(g, []); groups.get(g).push(v); }
  let dup = 0, bad = 0; for (const l of groups.values()) if (l.length > 1) { dup++; for (const v of l) for (let c = 0; c < 3; c++) if (Math.abs(rc.pos[v * 3 + c] - rc.pos[l[0] * 3 + c]) > 1e-6) bad++; }
  ok(dup > 0 && bad === 0, `cube: ${dup} places have copies for the seams and all copies sit at the same 3D point`);
}
// deterministic
{ const r2 = U.unwrap(posOf(cube), idxOf(cube), { margin: 0.02, size: 1024 }), s1 = U.unwrap(posOf(sph), idxOf(sph), {}), s2 = U.unwrap(posOf(sph), idxOf(sph), {});
  ok(same(rc.uv, r2.uv) && same(rc.idx, r2.idx) && same(rc.pos, r2.pos), "determinism: cube gives byte-identical uv, idx and pos twice");
  ok(same(s1.uv, s2.uv) && same(s1.idx, s2.idx) && s1.report.charts === s2.report.charts, "determinism: sphere gives byte-identical uv and idx twice"); }

// ---------- sphere
const rs = U.unwrap(posOf(sph), idxOf(sph), { margin: 0.02, size: 1024 }), sr = rs.report;
console.log("sphere report:", JSON.stringify({ ...sr, chartOf: undefined }));
ok(rs.idx.length === idxOf(sph).length, `sphere: triangle count unchanged (${rs.idx.length / 3})`);
ok(sr.charts >= 4 && sr.charts < 60, `sphere: ${sr.charts} charts`);
ok(rs.uv.every((v) => v >= 0 && v <= 1), "sphere: every UV is inside 0..1");
ok(!chartsOverlap(rs), "sphere: no triangle of one chart overlaps a triangle of another chart (real triangle test)");
ok(!overlapInsideCharts(rs), "sphere: no overlap inside any chart (no folded surface)");
ok(sr.overlapFallbacks === 0, "sphere: no chart had to be accepted with an overlap");
ok(sr.efficiency > 40, `sphere: packing efficiency ${sr.efficiency}% > 40%`);
ok(sr.stretch.p99 <= 1.6 && sr.stretch.max <= 2.0, `sphere: stretch worst 1% = ${sr.stretch.p99.toFixed(3)}× (≤ 1.6), max ${sr.stretch.max.toFixed(3)}× (≤ 2.0), mean ${sr.stretch.mean.toFixed(3)}×`);
ok(sr.stretch.mean >= 1 && sr.stretch.mean < 1.3, `sphere: mean stretch ${sr.stretch.mean.toFixed(3)}× is small`);
{ const signs = new Set(); for (let t = 0; t < rs.idx.length / 3; t++) { const a = signedUv(triUv(rs, t)); if (Math.abs(a) > 1e-12) signs.add(Math.sign(a)); } ok(signs.size === 1, "sphere: no triangle is flipped in UV space"); }
{ const w0 = wid(posOf(sph)).count; ok(wid(rs.pos).count === w0 && rs.pos.length / 3 === sr.vertsWelded + sr.seamVertsAdded, `sphere: ${rs.pos.length / 3} vertices = ${w0} places + ${sr.seamVertsAdded} seam copies`); }
ok(sr.seams > 0 && sr.seams < rs.idx.length / 3 * 1.5, `sphere: ${sr.seams} seam edges`);

// ---------- another shape: a hand-made L-shaped prism (indexed, non-box) must also work
{
  const A = C.boxGeom(20, 10, 10), B = C.boxGeom(10, 10, 20); const P = [...posOf(A)], I = [...idxOf(A)]; const off = P.length / 3; const pb = posOf(B); for (let i = 0; i < pb.length; i += 3) P.push(pb[i] + 5, pb[i + 1], pb[i + 2] + 10); for (const k of idxOf(B)) I.push(k + off);
  const r = U.unwrap(Float32Array.from(P), Uint32Array.from(I), {});
  ok(r.idx.length === I.length && r.uv.every((v) => v >= 0 && v <= 1) && !chartsOverlap(r) && !overlapInsideCharts(r), `two joined boxes: ${r.report.charts} charts, in range, no overlap`);
}

// ---------- packing
{
  const rects = [{ w: 4, h: 1 }, { w: 1, h: 4 }, { w: 2, h: 2 }, { w: 3, h: 1 }, { w: 2, h: 1 }, { w: 1, h: 1 }], pk = U.packRects(rects, 0.02);
  const boxes = pk.places.map((p) => [p.x - 0.01, p.y - 0.01, p.x + p.w + 0.01, p.y + p.h + 0.01]);
  let inside = true, clash = false; for (const b of boxes) if (b[0] < -1e-9 || b[1] < -1e-9 || b[2] > 1 + 1e-9 || b[3] > 1 + 1e-9) inside = false;
  for (let i = 0; i < boxes.length; i++) for (let j = i + 1; j < boxes.length; j++) if (boxes[i][0] < boxes[j][2] - 1e-9 && boxes[j][0] < boxes[i][2] - 1e-9 && boxes[i][1] < boxes[j][3] - 1e-9 && boxes[j][1] < boxes[i][3] - 1e-9) clash = true;
  ok(inside && !clash, "packRects: 6 rectangles all inside 0..1 with margins and none touching");
  const used = pk.places.reduce((s, p) => s + p.w * p.h, 0); ok(used > 0.5, `packRects: rectangles fill ${(used * 100).toFixed(1)}% of the atlas (> 50%)`);
  ok(pk.places.every((p, i) => near(p.w * p.h, rects[i].w * rects[i].h * pk.scale * pk.scale, 1e-9) && ((near(p.w, rects[i].w * pk.scale, 1e-9) && !p.rot) || (near(p.w, rects[i].h * pk.scale, 1e-9) && p.rot))), "packRects: sizes keep their shape, only turned by 90° when marked");
  const one = U.packRects([{ w: 5, h: 2 }], 0.1); ok(near(one.scale * 5 + 0.1, 1, 1e-6) || near(one.scale * 5 + 0.1, 1, 1e-4), `packRects: a single rectangle is scaled to touch the edge (scale ${one.scale.toFixed(5)})`);
}

// ---------- hit → uv
{
  const tri = [[0.1, 0.2], [0.5, 0.2], [0.1, 0.8]];
  const c = U.uvOfHit(tri, [1 / 3, 1 / 3, 1 / 3]); ok(near(c[0], 0.7 / 3, 1e-12) && near(c[1], 1.2 / 3, 1e-12), "uvOfHit: the centre gives the average of the corners");
  const e = U.uvOfHit(tri, [0.5, 0.5, 0]); ok(near(e[0], 0.3, 1e-12) && near(e[1], 0.2, 1e-12), "uvOfHit: the middle of an edge");
  ok(U.uvOfHit(tri, [0, 1, 0]).every((v, i) => v === tri[1][i]) && U.uvOfHit([0.1, 0.2, 0.5, 0.2, 0.1, 0.8], [0, 0, 1]).every((v, i) => v === tri[2][i]), "uvOfHit: corners are exact, flat array form works");
  const a = [0, 0, 0], b = [10, 0, 0], d = [0, 10, 0], p = [2, 3, 0], bar = U.baryOf(p, a, b, d);
  ok(near(bar[0], 0.5, 1e-12) && near(bar[1], 0.2, 1e-12) && near(bar[2], 0.3, 1e-12), "baryOf: known point (2,3) in the 10 mm right triangle = [0.5, 0.2, 0.3]");
  const uv = U.uvOfHit([[0, 0], [1, 0], [0, 1]], bar); ok(near(uv[0], 0.2, 1e-12) && near(uv[1], 0.3, 1e-12), "baryOf + uvOfHit: the point (2,3) maps to uv (0.2, 0.3)");
  // a real hit on the unwrapped cube: a point inside triangle 0 gives a uv inside that triangle's uv corners
  const t0 = [0, 1, 2].map((k) => rc.idx[k]), P = t0.map((v) => [rc.pos[v * 3], rc.pos[v * 3 + 1], rc.pos[v * 3 + 2]]), cen = [0, 1, 2].map((k) => (P[0][k] + P[1][k] + P[2][k]) / 3);
  const h = U.uvOfHit(t0.map((v) => [rc.uv[v * 2], rc.uv[v * 2 + 1]]), U.baryOf(cen, P[0], P[1], P[2])), q = triUv(rc, 0); ok(near(h[0], (q[0] + q[2] + q[4]) / 3, 1e-6) && near(h[1], (q[1] + q[3] + q[5]) / 3, 1e-6), "hit on the real cube: the centre of triangle 0 lands on the centre of its UV triangle");
}

// ---------- dabs
{
  const good = [[0.5, 0.5, 0.05, 1, 0, 0, 1], [0.1, 0.9, 0.02, 0, 1, 0, 0.5, 0.2, 1]];
  ok(U.dabsInside(good), "dabsInside: valid dabs accepted");
  ok(!U.dabsInside([[1.2, 0.5, 0.05, 1, 0, 0, 1]]) && !U.dabsInside([[0.5, -0.1, 0.05, 1, 0, 0, 1]]), "dabsInside: a dab outside 0..1 is refused");
  ok(!U.dabsInside([[0.5, 0.5, 0, 1, 0, 0, 1]]) && !U.dabsInside([[0.5, 0.5, 0.1, 2, 0, 0, 1]]) && !U.dabsInside([[0.5, 0.5, 0.1, 1, 0, 0]]) && !U.dabsInside([[0.5, 0.5, 0.1, 1, 0, 0, NaN]]), "dabsInside: zero radius, colour above 1, too few numbers and NaN are refused");
  ok(U.checkDabs(Array.from({ length: 2001 }, () => good[0])) !== null && U.checkDabs(Array.from({ length: 2000 }, () => good[0])) === null, "dabs: 2000 per op allowed, 2001 refused");
  const json = JSON.parse(JSON.stringify(good)); ok(same(json.flat(), good.flat()), "dabs: survive a JSON save and load unchanged");
}

// ---------- raster: real pixel numbers
{
  const S = 64, base = { kind: "color", hex: "#ffffff" };
  const px = (a, x, y) => [a[(y * S + x) * 4], a[(y * S + x) * 4 + 1], a[(y * S + x) * 4 + 2], a[(y * S + x) * 4 + 3]];
  const r0 = U.rasterize([], S, base); ok(same(px(r0, 10, 10), [255, 255, 255, 255]), "raster: empty paint shows the base colour");
  const hard = U.rasterize([[0.5, 0.5, 0.25, 1, 0, 0, 1, 0]], S, base);
  ok(same(px(hard, 32, 32), [255, 0, 0, 255]) && same(px(hard, 2, 2), [255, 255, 255, 255]), "raster: a hard red dab paints its centre red and leaves the corner white");
  const half = U.rasterize([[0.5, 0.5, 0.25, 0, 0, 0, 0.5, 0]], S, base); ok(px(half, 32, 32)[0] === 128 && px(half, 32, 32)[1] === 128, "raster: black at 50% opacity over white gives 128 grey (got " + px(half, 32, 32)[0] + ")");
  const soft = U.rasterize([[0.5, 0.5, 0.4, 0, 0, 0, 1, 1]], S, base); ok(px(soft, 32, 32)[0] < 10 && px(soft, 32 + 12, 32)[0] > px(soft, 32 + 6, 32)[0] && px(soft, 32 + 6, 32)[0] > px(soft, 32, 32)[0], "raster: a soft dab fades smoothly from the centre outwards");
  const er = U.rasterize([[0.5, 0.5, 0.25, 1, 0, 0, 1, 0], [0.5, 0.5, 0.1, 0, 0, 0, 1, 0, 1]], S, base); ok(same(px(er, 32, 32), [255, 255, 255, 255]) && px(er, 32 + 10, 32)[1] === 0, "raster: the eraser takes the paint away (back to base) only inside its own radius");
  const a1 = U.rasterize([[0.2, 0.2, 0.1, 0, 0, 1, 1, 0.5], [0.8, 0.8, 0.1, 0, 1, 0, 1, 0.5]], S, base), a2 = U.rasterize([[0.8, 0.8, 0.1, 0, 1, 0, 1, 0.5], [0.2, 0.2, 0.1, 0, 0, 1, 1, 0.5]], S, base); ok(same(a1, a2), "raster: dabs far apart can be replayed in any order with the same picture");
  const o1 = U.rasterize([[0.5, 0.5, 0.2, 1, 0, 0, 1, 0], [0.5, 0.5, 0.2, 0, 0, 1, 1, 0]], S, base); ok(same(px(o1, 32, 32), [0, 0, 255, 255]), "raster: a later dab paints over an earlier one");
  const ck = U.rasterize([], S, { kind: "checker" }); ok(!same(px(ck, 1, 1), px(ck, 5, 1)) && same(px(ck, 5, 1), px(ck, 5, 9)) && px(ck, 5, 1)[0] === 237 && !same(px(ck, 1, 1), px(ck, 9, 1)) && px(ck, 9, 1)[0] > px(ck, 1, 1)[0], "raster: the test grid alternates, and its dark squares change colour across the picture");
  const dab = [[0.31, 0.62, 0.07, 0.2, 0.4, 0.9, 0.7, 0.3]]; ok(same(U.rasterize(dab, S, base), U.rasterize(JSON.parse(JSON.stringify(dab)), S, base)), "raster: the same dabs after a JSON round trip give identical pixels");
  ok(U.bakeTexture([], 8, base) === null, "bakeTexture: returns null without a canvas (Node); the browser path is checked in the browser test");
}

// ---------- ops through the real core: undo / redo / replay
{
  const part = C.newPart("ball", posOf(sph), idxOf(sph), [0.2, 0.5, 0.8]); const base = { parts: [part] };
  const ops = C.normalizeOps([{ op: "uv_unwrap", part: "ball", margin: 0.02, size: 512 }, { op: "uv_paint", part: "ball", dabs: [[0.3, 0.3, 0.05, 1, 0, 0, 1], [0.32, 0.3, 0.05, 1, 0, 0, 1]] }, { op: "uv_paint", part: "ball", dabs: [[0.6, 0.6, 0.05, 0, 1, 0, 1, 0.5, 0]] }]);
  ok(C.validateOps(ops, base).length === 0, "ops: unwrap then two strokes pass validation in one list");
  const h = C.makeHistory(base); h.apply(ops); const m1 = h.model.parts[0];
  ok(m1.uv && m1.uv.length === (m1.pos.length / 3) * 2 && m1.uvInfo.charts === sr.charts, `ops: uv_unwrap wrote p.uv for ${m1.pos.length / 3} vertices and p.uvInfo (${m1.uvInfo.charts} charts)`);
  ok(m1.paint.size === 512 && m1.paint.chunks.length === 2 && m1.paint.chunks[0].length === 2, "ops: both strokes are kept as separate dab lists (size 512)");
  ok(base.parts[0].uv === undefined && base.parts[0].pos === part.pos, "ops: the original model is untouched");
  h.undo(1); ok(h.model.parts[0].paint.chunks.length === 1, "undo: takes back exactly one stroke");
  h.undo(1); ok(h.model.parts[0].paint.chunks.length === 0 && h.model.parts[0].uv, "undo: back to unwrapped and unpainted");
  h.undo(1); ok(!h.model.parts[0].uv && h.model.parts[0].pos.length === part.pos.length, "undo: back to the original, no uv");
  h.redo(3); const m2 = h.model.parts[0]; ok(same(m2.uv, m1.uv) && same(m2.pos, m1.pos) && same(U.rasterize(m2.paint.chunks.flat(), 64, m2.paint.base), U.rasterize(m1.paint.chunks.flat(), 64, m1.paint.base)), "redo: gives the same uv, positions and paint");
  const replay = C.applyOps(base, JSON.parse(JSON.stringify(ops))).parts[0]; ok(same(replay.uv, m1.uv) && same(replay.paint.chunks.flat(2), m1.paint.chunks.flat(2)), "replay: a saved list of ops (through JSON) rebuilds the same uv and the same dabs");
  ok(same(U.rasterize(replay.paint.chunks.flat(), 128, replay.paint.base), U.rasterize(m1.paint.chunks.flat(), 128, m1.paint.base)), "replay: the picture drawn from the replayed dabs is pixel-identical");
  const bad = (o) => C.validateOps(C.normalizeOps([{ op: "uv_unwrap", part: "ball" }, o]), base);
  ok(bad({ op: "uv_paint", part: "ball", dabs: [[2, 0, 0.1, 1, 0, 0, 1]] }).length === 1, "validation: a dab outside the picture is refused with a message");
  ok(C.validateOps(C.normalizeOps([{ op: "uv_paint", part: "ball", dabs: [[0.5, 0.5, 0.1, 1, 0, 0, 1]] }]), base)[0].includes("UV unwrap"), "validation: painting before unwrapping says to unwrap first");
  ok(bad({ op: "uv_paint", part: "ball" }).length === 1 && bad({ op: "uv_paint", part: "ball", fill: "notacolour" }).length === 1, "validation: an empty paint op and an unknown colour are refused");
  const fl = C.applyOps(base, C.normalizeOps([{ op: "uv_unwrap", part: "ball" }, { op: "uv_paint", part: "ball", dabs: [[0.5, 0.5, 0.1, 1, 0, 0, 1]] }, { op: "uv_paint", part: "ball", fill: "#00ff00" }])).parts[0];
  ok(fl.paint.base.hex === "#00ff00" && fl.paint.chunks.length === 0, "fill: sets the base colour and removes earlier strokes");
  const ck = C.applyOps(base, C.normalizeOps([{ op: "uv_unwrap", part: "ball", test: true }])).parts[0]; ok(ck.paint.base.kind === "checker", "unwrap with test: shows the checker grid");
  const cl = C.applyOps(base, C.normalizeOps([{ op: "uv_unwrap", part: "ball" }, { op: "uv_paint", part: "ball", dabs: [[0.5, 0.5, 0.1, 1, 0, 0, 1]] }, { op: "uv_paint", part: "ball", clear: true }])).parts[0]; ok(cl.paint.chunks.length === 0, "clear: removes all strokes");
  const re = C.applyOps(base, C.normalizeOps([{ op: "uv_unwrap", part: "ball" }, { op: "uv_paint", part: "ball", dabs: [[0.5, 0.5, 0.1, 1, 0, 0, 1]] }, { op: "uv_unwrap", part: "ball" }])).parts[0]; ok(re.paint.chunks.length === 0, "unwrapping again starts a clean texture (the old paint no longer fits the new layout)");
  const sc = C.applyOps(base, C.normalizeOps([{ op: "uv_unwrap", part: "ball" }, { op: "sculpt", part: "ball", mode: "push", dabs: [[0, 15, 0, 5, 1]] }])).parts[0]; ok(sc.uv === undefined, "sculpt after unwrap still drops uv (as sculpt always did), so a stretched texture is never shown");
  ok(C.OPS.uv_unwrap && C.OPS.uv_paint && C.TARGETED.has("uv_unwrap") && C.TARGETED.has("uv_paint"), "the two ops are registered as targeted ops in the core");
}


// ---------- browser smoke test: one real page, real three.js, real WebGL (skipped with a clear line when Playwright or the CDN is not reachable)
async function browserSmoke() {
  let chromium; try { ({ chromium } = require("playwright")); } catch { console.log("(browser smoke skipped: Playwright is not installed here)"); return; }
  const fs = require("fs"), http = require("http"), root = process.env.M3_ROOT ? path.resolve(process.env.M3_ROOT) : path.join(__dirname, "..");
  const IMPORTMAP = `<script type="importmap">{"imports":{"three":"https://cdn.jsdelivr.net/npm/three@0.186.1/build/three.module.js","three/addons/":"https://cdn.jsdelivr.net/npm/three@0.186.1/examples/jsm/"}}<\/script>`;
  const html = `<!doctype html><html><head><meta charset="utf-8">${IMPORTMAP}<style>body{margin:0;background:#07050E;color:#eee;font:13px system-ui}.sheet{visibility:hidden}.sheet.open{visibility:visible}</style></head><body>
<aside id="sheet-mesh" class="sheet wide open"><div id="m3Root"></div></aside><script src="/app/mesh3d-core.js"></script><script src="/app/mesh3d.js"></script>
<script>window.SyokMesh3D.init({ api: async () => ({ text: "{}" }), openSheet() {}, showToast() {}, workerUrl: () => location.origin + "/worker" }); window.SyokMesh3D.onOpen();</script></body></html>`;
  const server = http.createServer((req, res) => { const u = req.url.split("?")[0]; if (u === "/") { res.setHeader("Content-Type", "text/html"); return res.end(html); } const f = path.join(root, u); if (fs.existsSync(f) && fs.statSync(f).isFile()) { res.setHeader("Content-Type", f.endsWith(".css") ? "text/css" : "text/javascript"); return res.end(fs.readFileSync(f)); } res.statusCode = 404; res.end(); }).listen(0);
  let browser; const stop = async () => { if (browser) await browser.close(); server.close(); };
  try {
    browser = await chromium.launch({ args: ["--use-gl=angle", "--use-angle=swiftshader", "--enable-unsafe-swiftshader", "--ignore-gpu-blocklist"] });
    const page = await (await browser.newContext({ viewport: { width: 1200, height: 800 } })).newPage(); const errors = []; page.on("pageerror", (e) => errors.push(e.message));
    await page.goto(`http://127.0.0.1:${server.address().port}/`);
    try { await page.waitForFunction(() => window.SyokMesh3DPro && window.SyokMesh3DPro.layout && window.SyokMesh3DExt && window.SyokMesh3DExt.acts["uv-paint"], null, { timeout: 60000 }); } catch (e) { console.log("(browser smoke skipped: 3D Studio did not load in 60 s — " + e.message.split("\n")[0] + ")"); await stop(); return; }
    ok(await page.evaluate(() => window.SyokMesh3DExt.items.some((i) => i.id === "uv-paint" && i.menu === "Tools" && i.label === "🎨 UV unwrap and paint…") && [...document.querySelectorAll(".m3p-mb")].length > 0), "browser: the menu item “🎨 UV unwrap and paint…” is registered under Tools");
    await page.evaluate(async () => { const C = window.SyokMesh3DCore, g = C.sphereGeom(15, 16), S = window.SyokMesh3D._state(); S.hist = C.makeHistory({ parts: [C.newPart("ball", g.pos, g.idx, [0.5, 0.5, 0.5])] }); S.name = "uv smoke"; S.selected = "ball"; S.source = null; S.shared = null; window.SyokMesh3D.api().render(); });
    await page.waitForFunction(() => window.SyokMesh3D.api().V.meshes.length === 1, null, { timeout: 30000 }); await page.waitForTimeout(600);
    await page.evaluate(() => window.SyokMesh3DPro._act("ext:uv-paint")); await page.waitForSelector(".syokuv");
    const sz = await page.evaluate(() => { const els = [...document.querySelectorAll(".syokuv *")]; return Math.max(...els.map((e) => parseFloat(getComputedStyle(e).fontSize))); });
    ok(sz <= 13.5, `browser: the panel's biggest text is ${sz}px (≤ 13.5px)`);
    await page.click("#uvGo"); await page.waitForFunction(() => { const p = window.SyokMesh3D._state().hist.model.parts[0]; return p.uv && p.map; }, null, { timeout: 30000 });
    const un = await page.evaluate(() => { const a = window.SyokMesh3D.api(), p = a.S.hist.model.parts[0], m = a.V.meshes[0]; return { ops: a.S.hist.ops.map((o) => o.op), map: p.map.slice(0, 22), uvAttr: !!m.geometry.getAttribute("uv"), tex: !!m.material.map, info: document.querySelector("#uvInfo").textContent }; });
    ok(un.ops.join() === "uv_unwrap" && un.map === "data:image/png;base64," && un.uvAttr && un.tex, "browser: Unwrap makes uv + a PNG test grid and the viewer shows it as a texture");
    ok(/\d+ charts · \d+ seam edges · packing \d/.test(un.info), "browser: the panel prints the unwrap report: " + un.info.slice(0, 80));
    await page.click("#uvMode"); const before = await page.evaluate(() => { const a = window.SyokMesh3D.api(); return { cam: a.V.camera.position.toArray(), map: a.S.hist.model.parts[0].map, r: a.V.renderer.domElement.getBoundingClientRect().toJSON() }; });
    const cx = before.r.x + before.r.width / 2, cy = before.r.y + before.r.height / 2;
    await page.mouse.move(cx - 40, cy); await page.mouse.down(); for (let i = 1; i <= 8; i++) await page.mouse.move(cx - 40 + i * 10, cy + i * 2, { steps: 2 }); await page.mouse.up(); await page.waitForTimeout(500);
    const after = await page.evaluate(() => { const a = window.SyokMesh3D.api(), h = a.S.hist, p = h.model.parts[0], ops = h.ops, last = ops[ops.length - 1]; return { ops: ops.map((o) => o.op), dabs: last.dabs || [], cam: a.V.camera.position.toArray(), same: p.map === undefined, mapChanged: p.map, sel: a.S.selected, chunks: p.paint.chunks.length }; });
    ok(after.ops.join() === "uv_unwrap,uv_paint" && after.dabs.length > 3, `browser: dragging on the model recorded one uv_paint op with ${after.dabs.length} dabs`);
    ok(U.dabsInside(after.dabs) && after.dabs.every((d) => d.length === 9 && near(d[3], 124 / 255, 0.001) && near(d[5], 237 / 255, 0.001)), "browser: every recorded dab is valid, inside 0..1 and has the brush colour #7C3AED");
    ok(after.cam.every((v, i) => near(v, before.cam[i], 1e-9)), "browser: the camera did not turn while painting (the drag painted instead of orbiting)");
    ok(after.mapChanged !== before.map && after.mapChanged.startsWith("data:image/png"), "browser: the texture inside the model was redrawn (new PNG)");
    const px = await page.evaluate(async (d) => { const a = window.SyokMesh3D.api(), p = a.S.hist.model.parts[0], im = new Image(); await new Promise((r) => { im.onload = r; im.src = p.map; }); const c = document.createElement("canvas"); c.width = im.width; c.height = im.height; const x = c.getContext("2d"); x.drawImage(im, 0, 0); const q = x.getImageData(Math.floor(d[0] * im.width), Math.floor(d[1] * im.height), 1, 1).data; return [q[0], q[1], q[2], im.width]; }, after.dabs[after.dabs.length - 1]);
    ok(near(px[0], 124, 3) && near(px[1], 58, 3) && near(px[2], 237, 3) && px[3] === 1024, `browser: the pixel under the last dab in the saved PNG is ${px.slice(0, 3)} (brush colour 124,58,237)`);
    const sameRaster = await page.evaluate(async (dabs) => { const a = window.SyokMesh3D.api(), p = a.S.hist.model.parts[0], mine = window.SyokMesh3DUv.rasterize(dabs, 1024, { kind: "checker" }); const im = new Image(); await new Promise((r) => { im.onload = r; im.src = p.map; }); const c = document.createElement("canvas"); c.width = c.height = 1024; const x = c.getContext("2d"); x.drawImage(im, 0, 0); const q = x.getImageData(0, 0, 1024, 1024).data; let diff = 0; for (let i = 0; i < q.length; i++) if (q[i] !== mine[i]) diff++; return diff; }, after.dabs);
    ok(sameRaster === 0, "browser: the PNG in the model equals the picture the pure raster draws from the same dabs (0 differing numbers)");
    await page.evaluate(() => { const a = window.SyokMesh3D.api(); a.S.hist.undo(1); a.afterEdit(""); }); await page.waitForTimeout(200);
    ok(await page.evaluate(() => window.SyokMesh3D._state().hist.model.parts[0].paint.chunks.length === 0 && window.SyokMesh3D._state().hist.ops.length === 1), "browser: undo takes the stroke back");
    await page.evaluate(() => { const a = window.SyokMesh3D.api(); a.S.hist.redo(1); a.afterEdit(""); }); await page.waitForTimeout(200);
    const glb = await page.evaluate(async () => { const a = window.SyokMesh3D.api(), buf = await window.SyokMesh3DPro.glb(a, a.S.hist.model), dv = new DataView(buf), jl = dv.getUint32(12, true), j = JSON.parse(new TextDecoder().decode(new Uint8Array(buf, 20, jl))); return { images: (j.images || []).length, tex: (j.textures || []).length, hasBase: !!(j.materials && j.materials[0].pbrMetallicRoughness.baseColorTexture), uv: !!j.meshes[0].primitives[0].attributes.TEXCOORD_0, mime: j.images && j.images[0].mimeType }; });
    ok(glb.images === 1 && glb.tex === 1 && glb.hasBase && glb.uv && glb.mime === "image/png", "browser: the exported GLB carries the painted PNG, the texture link and TEXCOORD_0 (no shared-file change needed)");
    await page.keyboard.press("Escape"); ok(await page.evaluate(() => !document.querySelector(".syokuv")), "browser: Esc closes the panel");
    ok(errors.length === 0, "browser: no page errors" + (errors.length ? " — " + errors[0] : ""));
  } finally { await stop(); }
}
(async () => { try { await browserSmoke(); } catch (e) { console.error(e); process.exit(1); } console.log(`feature-uv: all ${n} checks passed`); })();
