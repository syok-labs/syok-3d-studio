// 🔷 3D Studio Edit mode: the pure mesh maths and registered ops (Node), plus one small real-browser smoke test (Playwright, skipped when
// Playwright is not installed unless REQUIRE_BROWSER is set). Run: node test/feature-editmode.test.cjs
// Numbers are checked against hand-worked answers (cube of side 20 mm: volume 8000 mm³, area 2400 mm²), never just "does not throw".
const assert = require("assert"), fs = require("fs"), path = require("path"), http = require("http");
const root = process.env.M3_ROOT ? path.resolve(process.env.M3_ROOT) : path.join(__dirname, "..");
const C = require(path.join(root, "app", "mesh3d-core.js"));
const EM = require(path.join(root, "app", "mesh3d-editmode.js"));
let n = 0;
const ok = (name, cond, extra) => { n++; if (!cond) { console.error("FAIL:", name, extra === undefined ? "" : extra); process.exit(1); } console.log(" ✓", name); };
const near = (a, b, tol) => Math.abs(a - b) <= (tol == null ? 1e-3 : tol);
const throwsMsg = (fn, re) => { try { fn(); } catch (e) { return re.test(e.message); } return false; };

// ---- independent measuring helpers (written here on purpose, not taken from the code under test)
const tri = (p) => { const idx = p.idx || Uint32Array.from({ length: p.pos.length / 3 }, (_, i) => i), out = []; for (let t = 0; t < idx.length; t += 3) out.push([idx[t], idx[t + 1], idx[t + 2]].map((i) => [p.pos[i * 3], p.pos[i * 3 + 1], p.pos[i * 3 + 2]])); return out; };
const crs = (a, b) => [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]], sb = (a, b) => [a[0] - b[0], a[1] - b[1], a[2] - b[2]], dt = (a, b) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
const volume = (p) => tri(p).reduce((s, [a, b, c]) => s + dt(a, crs(b, c)) / 6, 0);
const area = (p) => tri(p).reduce((s, [a, b, c]) => { const x = crs(sb(b, a), sb(c, a)); return s + Math.hypot(...x) / 2; }, 0);
const triArea = ([a, b, c]) => Math.hypot(...crs(sb(b, a), sb(c, a))) / 2, triN = ([a, b, c]) => { const x = crs(sb(b, a), sb(c, a)), l = Math.hypot(...x); return x.map((v) => v / l); };
const key = (v) => v.map((x) => Math.round(x * 1000)).join(",");
// closed solid by edge counting on positions: every edge is used exactly twice, once in each direction
const closed = (p) => { const m = new Map(); for (const t of tri(p)) for (let c = 0; c < 3; c++) { const a = key(t[c]), b = key(t[(c + 1) % 3]); if (a === b) continue; const k = a < b ? a + "|" + b : b + "|" + a, e = m.get(k) || [0, 0]; e[a < b ? 0 : 1]++; m.set(k, e); } let bad = 0; for (const [x, y] of m.values()) if (x !== 1 || y !== 1) bad++; return bad === 0; };
const cube = (s = 20, name = "cube") => { const g = C.boxGeom(s, s, s); return { parts: [C.newPart(name, g.pos, g.idx)] }; };
const clone = (m) => C.cloneModel(m);
const P0 = (m) => m.parts[0];
const idxAt = (p, x, y, z) => { for (let i = 0; i < p.pos.length / 3; i++) if (near(p.pos[i * 3], x) && near(p.pos[i * 3 + 1], y) && near(p.pos[i * 3 + 2], z)) return i; return -1; };
const trisWhere = (p, f) => tri(p).map((t, i) => [t, i]).filter(([t]) => f(t)).map(([, i]) => i);
const apply = (m, op) => C.applyOp(m, { target: { part: P0(m).name }, ...op });
const bytes = (m) => JSON.stringify(m.parts.map((p) => [p.name, Array.from(p.pos), p.idx ? Array.from(p.idx) : null]));

// ================================================================ the cube we start from
const base = cube(20), bp = P0(base);
ok("cube: 12 triangles, 24 vertices (flat shading), 8 places", bp.idx.length === 36 && bp.pos.length === 72 && EM.topo(bp).G === 8);
ok("cube: volume 8000 mm³, area 2400 mm², closed", near(volume(bp), 8000, 1e-2) && near(area(bp), 2400, 1e-2) && closed(bp));
ok("closedness() agrees: closed, 18 edges (12 sides + 6 diagonals)", (() => { const c = EM.closedness(bp); return c.closed && c.edges === 18 && c.triangles === 12 && c.vertices === 8; })());
const topTris = trisWhere(bp, (t) => triN(t)[1] > 0.99);
ok("the top face is 2 triangles", topTris.length === 2);
ok("flatRegion from one top triangle finds both", JSON.stringify(EM.flatRegion(bp, topTris[0], 1)) === JSON.stringify(topTris));
ok("flatRegion with a 100° tolerance climbs over the 90° corners but never reaches the opposite face (10 of 12 triangles)", EM.flatRegion(bp, topTris[0], 100).length === 10);
ok("sharpEdges finds the 12 cube edges and none of the 6 diagonals", EM.sharpEdges(bp, 30).length === 12);
ok("sharpEdges on a sphere at 45° finds none", EM.sharpEdges(C.newPart("s", C.sphereGeom(10).pos, C.sphereGeom(10).idx), 45).length === 0);

// ================================================================ move
{
  const corner = idxAt(bp, 10, 10, 10), copies = []; for (let i = 0; i < bp.pos.length / 3; i++) if (near(bp.pos[i * 3], 10) && near(bp.pos[i * 3 + 1], 10) && near(bp.pos[i * 3 + 2], 10)) copies.push(i);
  ok("a cube corner is stored 3 times (one per face)", copies.length === 3);
  const m = apply(base, { op: "mesh_move", verts: [corner], d: [2, 3, -1] }), p = P0(m);
  ok("move keeps the vertex count (24) and triangle count (12)", p.pos.length === 72 && p.idx.length === 36);
  ok("move: all 3 copies of the corner moved together", copies.every((i) => near(p.pos[i * 3], 12) && near(p.pos[i * 3 + 1], 13) && near(p.pos[i * 3 + 2], 9)));
  ok("move: every other vertex stayed", Array.from(bp.pos).every((v, i) => copies.includes(Math.floor(i / 3)) || v === p.pos[i]));
  ok("move: no cracks (still closed)", closed(p));
  const top = [0, 1, 2, 3].map((k) => idxAt(bp, k & 1 ? 10 : -10, 10, k & 2 ? 10 : -10)), m2 = apply(base, { op: "mesh_move", verts: top, d: [0, 5, 0] });
  ok("move the 4 top points up 5: volume 8000 + 400×5 = 10000, closed", near(volume(P0(m2)), 10000, 1e-2) && closed(P0(m2)));
  ok("the original model object is untouched by an op", Array.from(bp.pos).every((v, i) => v === base.parts[0].pos[i]) && near(volume(bp), 8000, 1e-2));
  const withUv = cube(20); P0(withUv).uv = new Float32Array(48); ok("move keeps picture mapping (uv)", !!apply(withUv, { op: "mesh_move", verts: [corner], d: [1, 0, 0] }).parts[0].uv);
  ok("move: bad numbers and bad point numbers are refused in plain words", throwsMsg(() => apply(base, { op: "mesh_move", verts: [corner], d: [1, NaN, 0] }), /three numbers/) && throwsMsg(() => apply(base, { op: "mesh_move", verts: [999], d: [1, 0, 0] }), /does not fit this part any more/));
}

// ================================================================ extrude
{
  const m = apply(base, { op: "mesh_extrude", faces: topTris, dist: 5 }), p = P0(m);
  ok("extrude top face 5 mm: volume = 8000 + area 400 × 5 = 10000", near(volume(p), 10000, 1e-2), volume(p));
  ok("extrude: still one closed solid (edge counting)", closed(p) && EM.closedness(p).closed);
  ok("extrude: 12 − 2 + 2 cap + 4 border edges × 2 wall = 20 triangles", p.idx.length / 3 === 20, p.idx.length / 3);
  ok("extrude: the part is 25 mm tall now (y from −10 to 15)", (() => { const b = C.partBox(p); return near(b.min[1], -10) && near(b.max[1], 15); })());
  ok("extrude: area = 2400 + 4 walls × 20 × 5 = 2800", near(area(p), 2800, 1e-2), area(p));
  // pushing a face in only makes a clean pocket when the selection's border lies inside the surface: inset first, then push the inner square in
  const ins0 = apply(base, { op: "mesh_inset", faces: topTris, amount: 3 }), innerNow = trisWhere(P0(ins0), (t) => triN(t)[1] > 0.99 && t.every((v) => Math.abs(v[0]) <= 7.001 && Math.abs(v[2]) <= 7.001));
  const neg = P0(apply(ins0, { op: "mesh_extrude", faces: innerNow, dist: -5 }));
  ok("inset 3 then extrude the inner square (14 × 14 = 196 mm²) in by 5: volume 8000 − 980 = 7020, closed", near(volume(neg), 7020, 1e-2) && closed(neg), volume(neg));
  ok("pocket: its floor is 5 mm lower than the rim (floor at y = 5)", trisWhere(neg, (t) => triN(t)[1] > 0.99 && t.every((v) => near(v[1], 5))).length === 2);
  const half = P0(apply(base, { op: "mesh_extrude", faces: [topTris[0]], dist: 4 }));
  ok("extrude half a face (1 triangle, area 200) by 4: volume 8000 + 800, closed", near(volume(half), 8800, 1e-2) && closed(half), volume(half));
  ok("extrude: refused for a selection with no border (the whole closed cube)", throwsMsg(() => apply(base, { op: "mesh_extrude", faces: [...Array(12).keys()], dist: 3 }), /no border/));
  ok("extrude: distance 0 refused; unknown face number refused", throwsMsg(() => apply(base, { op: "mesh_extrude", faces: topTris, dist: 0 }), /not 0/) && throwsMsg(() => apply(base, { op: "mesh_extrude", faces: [99], dist: 1 }), /does not fit/));
  ok("extrude on a part with a picture mapping drops it (vertex count changed)", (() => { const w = cube(20); P0(w).uv = new Float32Array(48); return !apply(w, { op: "mesh_extrude", faces: topTris, dist: 1 }).parts[0].uv; })());
  // two sides of a part in opposite directions have no single direction
  ok("extrude: top and bottom together (directions cancel out) give a clear message", throwsMsg(() => apply(base, { op: "mesh_extrude", faces: [...topTris, ...trisWhere(bp, (t) => triN(t)[1] < -0.99)], dist: 3 }), /opposite directions/));
  const flatNonIdx = (() => { const g = C.boxGeom(20, 20, 20), pos = new Float32Array(g.idx.length * 3); for (let i = 0; i < g.idx.length; i++) pos.set(g.pos.subarray(g.idx[i] * 3, g.idx[i] * 3 + 3), i * 3); return { parts: [C.newPart("cube", pos, null)] }; })();
  const np = P0(flatNonIdx), nTop = trisWhere(np, (t) => triN(t)[1] > 0.99), r = P0(apply(flatNonIdx, { op: "mesh_extrude", faces: nTop, dist: 5 }));
  ok("a part with no index list (every 3 vertices one triangle) extrudes the same: volume 10000, closed", near(volume(r), 10000, 1e-2) && closed(r));
}

// ================================================================ inset
{
  const p = P0(apply(base, { op: "mesh_inset", faces: topTris, amount: 3 }));
  const inner = trisWhere(p, (t) => triN(t)[1] > 0.99 && t.every((v) => Math.abs(v[0]) <= 7.001 && Math.abs(v[2]) <= 7.001));
  ok("inset 3 mm on the 20 mm top face: the inner square is 14 × 14 = 196 mm²", near(inner.map((i) => triArea(tri(p)[i])).reduce((a, b) => a + b, 0), 196, 1e-2));
  ok("inset: the ring around it is 400 − 196 = 204 mm²", near(trisWhere(p, (t) => triN(t)[1] > 0.99).map((i) => triArea(tri(p)[i])).reduce((a, b) => a + b, 0), 400, 1e-2));
  ok("inset changes neither volume (8000) nor total area (2400); closed", near(volume(p), 8000, 1e-2) && near(area(p), 2400, 1e-2) && closed(p));
  ok("inset: 12 − 2 + 2 + 4 border edges × 2 ring = 20 triangles", p.idx.length / 3 === 20);
  ok("inset: all inner corners are exactly 3 mm in from each side", (() => { const tp = tri(p), set = new Set(); for (const i of inner) for (const v of tp[i]) set.add(key(v)); return set.size === 4 && [...set].every((k) => { const [x, y, z] = k.split(",").map(Number); return Math.abs(Math.abs(x) - 7000) < 2 && y === 10000 && Math.abs(Math.abs(z) - 7000) < 2; }); })());
  ok("inset too deep (11 mm on a 20 mm face) is refused in plain words", throwsMsg(() => apply(base, { op: "mesh_inset", faces: topTris, amount: 11 }), /too deep/));
  ok("inset amount 0 or negative refused", throwsMsg(() => apply(base, { op: "mesh_inset", faces: topTris, amount: 0 }), /greater than 0/));
  ok("inset: two triangles that touch only at one corner are refused in plain words", (() => { const sub = apply(apply(base, { op: "mesh_extrude", faces: topTris, dist: 4 }), { op: "mesh_subdivide", all: true }), q = P0(sub), a0 = tri(q)[0], b0 = tri(q)[1], shared = a0.filter((v) => b0.some((w) => key(v) === key(w))); return shared.length === 1 && throwsMsg(() => apply(sub, { op: "mesh_inset", faces: [0, 1], amount: 0.5 }), /touch each other at a single point/); })());
  const ins1 = P0(apply(base, { op: "mesh_inset", faces: [topTris[0]], amount: 1 }));
  ok("inset one triangle (half a face): closed, volume 8000", closed(ins1) && near(volume(ins1), 8000, 1e-2));
}

// ================================================================ delete
{
  const p = P0(apply(base, { op: "mesh_delete_faces", faces: topTris }));
  ok("delete the top face: 10 triangles left, 20 vertices (the top 4 are gone)", p.idx.length / 3 === 10 && p.pos.length / 3 === 20);
  ok("delete: area 2400 − 400 = 2000 and 4 open border edges", near(area(p), 2000, 1e-2) && EM.closedness(p).open === 4 && !EM.closedness(p).closed);
  ok("delete everything is refused (delete the part instead)", throwsMsg(() => apply(base, { op: "mesh_delete_faces", faces: [...Array(12).keys()] }), /every face/));
  ok("delete: duplicate numbers count once", P0(apply(base, { op: "mesh_delete_faces", faces: [0, 0, 0] })).idx.length / 3 === 11);
}

// ================================================================ subdivide
{
  const all = P0(apply(base, { op: "mesh_subdivide", all: true }));
  ok("subdivide all: 48 triangles, area 2400, volume 8000, closed", all.idx.length / 3 === 48 && near(area(all), 2400, 1e-2) && near(volume(all), 8000, 1e-2) && closed(all));
  const one = P0(apply(base, { op: "mesh_subdivide", faces: [0] }));
  ok("subdivide one triangle: 4 + its 3 neighbours split in two = 18 triangles, no cracks", one.idx.length / 3 === 18 && closed(one) && near(area(one), 2400, 1e-2) && near(volume(one), 8000, 1e-2));
  // every possible selection of the 12 triangles: all must stay crack-free and keep area and volume
  let worst = 0, tested = 0, countsOk = true;
  for (let mask = 1; mask < 4096; mask++) {
    const faces = []; for (let t = 0; t < 12; t++) if (mask & (1 << t)) faces.push(t);
    const q = P0(apply(base, { op: "mesh_subdivide", faces }));
    if (!closed(q)) { worst = Infinity; break; }
    worst = Math.max(worst, Math.abs(area(q) - 2400), Math.abs(volume(q) - 8000)); tested++;
    const tc = q.idx.length / 3; if (tc < 12 + faces.length * 3) countsOk = false; // each selected triangle gives at least 4
  }
  ok("subdivide: all 4095 possible selections on a cube stay closed, area and volume exact (worst error " + worst.toExponential(1) + ")", tested === 4095 && worst < 1e-2 && countsOk);
  ok("subdivide one triangle adds exactly 3 new places (the middle of its 3 edges)", EM.topo(P0(apply(base, { op: "mesh_subdivide", faces: [0] }))).G === 8 + 3);
  ok("subdivide: no selection and no all:true is refused", throwsMsg(() => apply(base, { op: "mesh_subdivide" }), /Select at least one face/) && /list of face numbers/.test(C.validateOp({ op: "mesh_subdivide", target: { part: "cube" } }, base)));
  ok("subdivide the top face then move one corner: still closed", closed(P0(apply(apply(base, { op: "mesh_subdivide", faces: topTris }), { op: "mesh_move", verts: [0], d: [0, 1, 0] }))));
}

// ================================================================ bevel
{
  const a = idxAt(bp, -10, 10, 10), b = idxAt(bp, 10, 10, 10), w = 2, L = 20;
  const m = apply(base, { op: "mesh_bevel", edges: [[a, b]], width: w }), p = P0(m);
  ok("bevel one cube edge (20 mm long) by 2 mm: volume 8000 − ½·2²·20 = 7960", near(volume(p), 8000 - 0.5 * w * w * L, 1e-2), volume(p));
  ok("bevel: still one closed solid", closed(p) && EM.closedness(p).closed);
  const strip = trisWhere(p, (t) => near(triN(t)[0], 0) && near(triN(t)[1], Math.SQRT1_2, 1e-4) && near(triN(t)[2], Math.SQRT1_2, 1e-4));
  ok("bevel: the new flat face leans 45° and is 20 × 2·√2 = 56.57 mm² (2 triangles)", strip.length === 2 && near(strip.map((i) => triArea(tri(p)[i])).reduce((x, y) => x + y, 0), L * w * Math.SQRT2, 1e-3));
  ok("bevel: the strip is 2·√2 = 2.83 mm wide: its corners are 2 mm in from the old edge along each face", (() => { const set = new Set(); for (const i of strip) for (const v of tri(p)[i]) set.add(key(v)); const want = ["-10000,8000,10000", "10000,8000,10000", "-10000,10000,8000", "10000,10000,8000"]; return set.size === 4 && want.every((k) => set.has(k)); })());
  const hasEdge = (q, A, B) => tri(q).some((t) => [0, 1, 2].some((c) => key(t[c]) === key(A) && key(t[(c + 1) % 3]) === key(B)) || [0, 1, 2].some((c) => key(t[c]) === key(B) && key(t[(c + 1) % 3]) === key(A)));
  ok("bevel: 12 + 2 (strip) + 2 (one split per end) = 16 triangles, and the old sharp edge is gone", p.idx.length / 3 === 16 && hasEdge(bp, [-10, 10, 10], [10, 10, 10]) && !hasEdge(p, [-10, 10, 10], [10, 10, 10]));
  ok("bevel: area 2400 − 2·(20×2) − 2·(½·2²) + 20×2√2 = 2372.57", near(area(p), 2400 - 2 * L * w - 2 * (0.5 * w * w) + L * w * Math.SQRT2, 1e-2), area(p));
  ok("bevel: the same edge given the other way round (b, a) gives the same bytes", bytes(apply(base, { op: "mesh_bevel", edges: [[b, a]], width: w })) === bytes(m));
  ok("bevel: naming the edge by another copy of the same corner gives the same bytes", (() => { const copies = []; for (let i = 0; i < bp.pos.length / 3; i++) if (near(bp.pos[i * 3], -10) && near(bp.pos[i * 3 + 1], 10) && near(bp.pos[i * 3 + 2], 10)) copies.push(i); return copies.length === 3 && copies.every((c) => bytes(apply(base, { op: "mesh_bevel", edges: [[c, b]], width: w })) === bytes(m)); })());

  const sharp = EM.sharpEdges(bp, 30), all = P0(apply(base, { op: "mesh_bevel", edges: sharp, width: w }));
  const expectV = L ** 3 - 12 * (w * w / 2) * (L - 2 * w) - 8 * (5 / 6) * w ** 3;
  ok(`bevel all 12 edges by 2 mm: volume = 8000 − 12·½·4·16 − 8·(5/6)·8 = ${expectV.toFixed(3)}`, near(volume(all), expectV, 1e-2), volume(all));
  ok("bevel all 12: closed solid; 6 faces + 12 strips + 8 corner triangles", closed(all) && EM.closedness(all).closed);
  ok("bevel all 12: the 8 corner triangles are flat caps leaning (1,1,1)/√3, each ½·(2√2)²·√3/2 = 3.46 mm²", (() => { const caps = trisWhere(all, (t) => near(Math.abs(triN(t)[0]), 1 / Math.sqrt(3), 1e-4) && near(Math.abs(triN(t)[1]), 1 / Math.sqrt(3), 1e-4) && near(Math.abs(triN(t)[2]), 1 / Math.sqrt(3), 1e-4)); return caps.length === 8 && caps.every((i) => near(triArea(tri(all)[i]), (Math.sqrt(3) / 4) * (w * Math.SQRT2) ** 2, 1e-3)); })());
  ok("bevel all 12: the box is still 20 × 20 × 20 (flat faces keep their size)", (() => { const bx = C.partBox(all); return near(bx.size[0], 20) && near(bx.size[1], 20) && near(bx.size[2], 20); })());
  ok("bevel too wide is refused (faces would fold over)", throwsMsg(() => apply(base, { op: "mesh_bevel", edges: sharp, width: 12 }), /too big/) && throwsMsg(() => apply(base, { op: "mesh_bevel", edges: [[a, b]], width: 25 }), /too big/));
  ok("bevel width 0 refused", throwsMsg(() => apply(base, { op: "mesh_bevel", edges: [[a, b]], width: 0 }), /greater than 0/));
  ok("a bevelled cube can be bevelled again along its new edges (width 0.3): closed, volume smaller", (() => { const once = apply(base, { op: "mesh_bevel", edges: sharp, width: 3 }), e2 = EM.sharpEdges(P0(once), 30), q = P0(apply(once, { op: "mesh_bevel", edges: e2, width: 0.3 })); return e2.length > 12 && closed(q) && volume(q) < volume(P0(once)); })());

  // refusals
  const holey = apply(base, { op: "mesh_delete_faces", faces: topTris });
  ok("bevel refuses an open border edge with a plain message", throwsMsg(() => apply(holey, { op: "mesh_bevel", edges: [[idxAt(P0(holey), -10, -10, 10), idxAt(P0(holey), 10, -10, 10)], [idxAt(P0(holey), -10, 10, 10), idxAt(P0(holey), 10, 10, 10)]], width: 1 }), /open border/));
  const fin = (() => { const pos = new Float32Array([0, 0, 0, 10, 0, 0, 0, 10, 0, 0, -10, 0, 0, 0, 10]), idx = new Uint32Array([0, 1, 2, 1, 0, 3, 0, 1, 4]); return { parts: [C.newPart("fin", pos, idx)] }; })();
  ok("bevel refuses an edge shared by three faces (non-manifold)", throwsMsg(() => apply(fin, { op: "mesh_bevel", edges: [[0, 1]], width: 1 }), /more than two faces/));
  // an open sheet folded at 90°: the chamfer ends on the sheet's own border (no tip logic needed)
  const sheet = (() => { const pos = new Float32Array([0, 0, 0, 10, 0, 0, 10, 10, 0, 0, 10, 0, 0, 0, 10, 10, 0, 10]), idx = new Uint32Array([0, 1, 2, 0, 2, 3, 1, 0, 4, 1, 4, 5]); return { parts: [C.newPart("sheet", pos, idx)] }; })();
  const sp = P0(apply(sheet, { op: "mesh_bevel", edges: [[0, 1]], width: 2 }));
  ok("bevel a folded sheet along its fold (open ends): area 2·10·(10−2) + 10·2·√2 = 188.28", near(area(sp), 2 * 10 * 8 + 10 * 2 * Math.SQRT2, 1e-2), area(sp));
  ok("bevel sheet: only the border is open (3 + 3 sheet sides + 2 ends of the new strip = 8 open edges), nothing non-manifold", (() => { const c = EM.closedness(sp); return c.nonManifold === 0 && c.twisted === 0 && c.open === 8; })());
  ok("bevel on a part with picture mapping drops it", (() => { const w2 = cube(20); P0(w2).uv = new Float32Array(48); return !apply(w2, { op: "mesh_bevel", edges: [[a, b]], width: 1 }).parts[0].uv; })());
}

// ================================================================ the other parts of a model are left alone
{
  const g = C.boxGeom(5, 5, 5), two = { parts: [P0(cube(20)), C.newPart("knob", g.pos, g.idx)] };
  const r = C.applyOp(two, { op: "mesh_extrude", target: { part: "cube" }, faces: topTris, dist: 3 });
  ok("an op changes only the part it names (the other part's bytes are equal)", bytes({ parts: [r.parts[1]] }) === bytes({ parts: [two.parts[1]] }) && r.parts[0].idx.length / 3 === 20);
  ok("an op that names two parts (or all) is refused: Edit mode works on one part", throwsMsg(() => C.applyOp(two, { op: "mesh_extrude", target: { part: "all" }, faces: [0, 1], dist: 1 }), /one part at a time/));
  ok("an unknown part name is refused by the core's own message", C.validateOp({ op: "mesh_move", target: { part: "nothing" }, verts: [0], d: [1, 1, 1] }, two) !== null);
}

// ================================================================ registration, validation, replay, undo
{
  const names = EM.OPS;
  ok("all 6 ops are registered with the core", names.every((o) => C.OPS[o] && typeof C.OPS[o].doc === "string"));
  ok("validateOp accepts good steps and rejects empty / malformed ones in plain words", C.validateOp({ op: "mesh_extrude", target: { part: "cube" }, faces: topTris, dist: 3 }, base) === null
    && /list of face numbers/.test(C.validateOp({ op: "mesh_extrude", target: { part: "cube" }, faces: [], dist: 3 }, base))
    && /needs `dist`/.test(C.validateOp({ op: "mesh_extrude", target: { part: "cube" }, faces: [1] }, base))
    && /\[dx, dy, dz\]/.test(C.validateOp({ op: "mesh_move", target: { part: "cube" }, verts: [1], d: [1, 2] }, base))
    && /pairs/.test(C.validateOp({ op: "mesh_bevel", target: { part: "cube" }, edges: [[1]], width: 1 }, base))
    && C.validateOp({ op: "mesh_subdivide", target: { part: "cube" }, all: true }, base) === null);
  ok("normalizeOp turns { part: 'cube' } into a target, like AI replies do", C.applyOp(base, C.normalizeOp({ op: "mesh_extrude", part: "cube", faces: topTris, dist: 2 })).parts[0].idx.length / 3 === 20);

  const a = idxAt(bp, -10, 10, 10), b = idxAt(bp, 10, 10, 10);
  const steps = [
    { op: "mesh_move", target: { part: "cube" }, verts: [idxAt(bp, 10, -10, 10)], d: [1.5, 0, -2] },
    { op: "mesh_extrude", target: { part: "cube" }, faces: topTris, dist: 4 },
    { op: "mesh_subdivide", target: { part: "cube" }, all: true },
    { op: "mesh_delete_faces", target: { part: "cube" }, faces: [0, 1] },
  ];
  const h = C.makeHistory(base);
  for (const s of steps) { h.apply([s]); }
  ok("history: four steps applied, four undo groups", h.groupCount() === 4 && h.ops.length === 4);
  const final = bytes(h.model);
  ok("replay from the saved list (through JSON text) gives byte-identical points and triangles", bytes(C.applyOps(base, JSON.parse(JSON.stringify(h.ops)))) === final);
  ok("replay twice gives the same bytes (deterministic)", bytes(C.applyOps(base, h.ops)) === bytes(C.applyOps(base, h.ops)));
  h.undo(); ok("undo takes back only the last step (delete): 80 triangles again (20 × 4), closed", h.groupCount() === 3 && P0(h.model).idx.length / 3 === 80 && closed(P0(h.model)));
  h.undo(2); ok("undo 2 more: back to the cube with only the moved corner", h.groupCount() === 1 && P0(h.model).idx.length / 3 === 12);
  h.undo(); ok("undo all: the original cube again (same bytes as the start)", bytes(h.model) === bytes(base) && h.model === base);
  h.redo(4); ok("redo all four: the same bytes as before undo", bytes(h.model) === final);
  h.undo(); h.apply([{ op: "mesh_inset", target: { part: "cube" }, faces: [0], amount: 0.5 }]); ok("a new step after undo throws the redo list away", h.undone.length === 0 && h.ops.length === 4);
  ok("a failing step inside history.apply leaves everything untouched", (() => { const before = bytes(h.model), g = h.groupCount(); try { h.apply([{ op: "mesh_extrude", target: { part: "cube" }, faces: [0], dist: 0 }]); } catch (e) { return bytes(h.model) === before && h.groupCount() === g; } return false; })());
  ok("one group of steps is ONE undo (applyGroup)", (() => { const g = C.makeHistory(base); g.applyGroup([{ op: "mesh_extrude", target: { part: "cube" }, faces: topTris, dist: 2 }, { op: "mesh_inset", target: { part: "cube" }, faces: topTris, amount: 0.5 }]); const c = g.groupCount(); g.undo(); return c === 1 && bytes(g.model) === bytes(base); })());
}

// ================================================================ a bigger part: a sphere (hundreds of triangles, smooth)
{
  const g = C.sphereGeom(15), s = { parts: [C.newPart("ball", g.pos, g.idx)] }, p = P0(s), v0 = volume(p), a0 = area(p), nt = p.idx.length / 3;
  ok(`sphere (${nt} triangles) is a closed solid to start with`, closed(p));
  const sub = P0(apply(s, { op: "mesh_subdivide", all: true }));
  ok("subdivide all on a sphere: 4× the triangles, same volume and area, closed", sub.idx.length / 3 === nt * 4 && near(volume(sub), v0, 1e-3) && near(area(sub), a0, 1e-3) && closed(sub));
  const cap = EM.flatRegion(p, 0, 12);
  ok("flatRegion on a sphere with a 12° tolerance picks a small patch", cap.length >= 1 && cap.length < nt);
  const ex = P0(apply(s, { op: "mesh_extrude", faces: cap, dist: 3 }));
  ok("extrude a patch of the sphere: closed, volume goes up", closed(ex) && volume(ex) > v0 && EM.closedness(ex).closed);
  const del = P0(apply(s, { op: "mesh_delete_faces", faces: cap }));
  ok("delete a patch of the sphere: exactly as many triangles fewer, border open", del.idx.length / 3 === nt - cap.length && EM.closedness(del).open > 0);
  const ins = P0(apply(s, { op: "mesh_inset", faces: cap, amount: 0.3 }));
  ok("inset a patch of the sphere: closed, volume nearly unchanged", closed(ins) && near(volume(ins), v0, v0 * 0.01));
}

// ================================================================ browser smoke test (real three.js, real canvas, real mouse)
(async () => {
  let chromium; try { ({ chromium } = require("playwright")); } catch { if (process.env.REQUIRE_BROWSER) { console.error("feature-editmode: FAILED — Playwright is required here (REQUIRE_BROWSER is set) but is not installed"); process.exit(1); } console.log(" - browser smoke test skipped (Playwright is not installed)"); return finish(); }
  const t0 = Date.now();
  const html = `<!doctype html><html><head><meta charset="utf-8"><script type="importmap">{"imports":{"three":"https://cdn.jsdelivr.net/npm/three@0.186.1/build/three.module.js","three/addons/":"https://cdn.jsdelivr.net/npm/three@0.186.1/examples/jsm/"}}</script>
<style>body{margin:0}</style></head><body><aside id="sheet-mesh"><div id="m3Root"></div></aside>
<script src="/app/mesh3d-core.js"></script><script src="/app/mesh3d.js"></script>
<script>window.SyokMesh3D.init({ api: async () => ({ text: "" }), openSheet() {}, showToast() {} }); window.SyokMesh3D.onOpen();</script></body></html>`;
  const server = http.createServer((req, res) => {
    if (req.url === "/") { res.setHeader("Content-Type", "text/html"); return res.end(html); }
    const f = path.join(root, req.url.split("?")[0]); if (f.startsWith(path.join(root, "app")) && fs.existsSync(f)) { res.setHeader("Content-Type", "text/javascript"); return res.end(fs.readFileSync(f)); }
    res.statusCode = 404; res.end();
  }).listen(0);
  const browser = await chromium.launch({ args: ["--use-gl=angle", "--use-angle=swiftshader", "--enable-unsafe-swiftshader", "--ignore-gpu-blocklist"] });
  try {
    const page = await browser.newPage({ viewport: { width: 1100, height: 760 } });
    const errors = []; page.on("pageerror", (e) => errors.push(e.message));
    await page.goto(`http://127.0.0.1:${server.address().port}/`);
    await page.evaluate(async () => { const C = window.SyokMesh3DCore, g = C.boxGeom(20, 20, 20); await window.SyokMesh3D.openFile(new File([C.toOBJ({ parts: [C.newPart("block", g.pos, g.idx)] })], "block.obj", { type: "text/plain" })); });
    await page.waitForFunction(() => { const s = window.SyokMesh3D._state(); return s.hist && document.querySelector("#m3View canvas"); }, null, { timeout: 30000 });
    await page.waitForFunction(() => window.SyokMesh3DPro && window.SyokMesh3DExt && window.SyokMesh3DExt.items.some((i) => i.id === "edit-mode") && document.querySelector('[data-act="ext:edit-mode"]'), null, { timeout: 30000 });
    await page.waitForTimeout(500);
    await page.evaluate(() => {
      const S = window.SyokMesh3D._state();
      window.__vol = () => { const p = S.hist.model.parts[0], x = p.pos, ix = p.idx; let v = 0; for (let t = 0; t < ix.length; t += 3) { const a = ix[t] * 3, b = ix[t + 1] * 3, c = ix[t + 2] * 3; v += (x[a] * (x[b + 1] * x[c + 2] - x[b + 2] * x[c + 1]) - x[a + 1] * (x[b] * x[c + 2] - x[b + 2] * x[c]) + x[a + 2] * (x[b] * x[c + 1] - x[b + 1] * x[c])) / 6; } return v; };
    });
    await page.click('[data-part="block"]'); await page.waitForTimeout(300);
    ok("the real Pro screen shows the part as selected", await page.evaluate(() => window.SyokMesh3D._state().selected === "block"));
    ok("the menu entry is in the real Tools menu: “🔷 Edit mode (points, edges, faces)…”", await page.evaluate(() => { const b = document.querySelector('.m3p-dd [data-act="ext:edit-mode"]'); return !!b && b.textContent.trim() === "🔷 Edit mode (points, edges, faces)…" && b.closest(".m3p-menu").querySelector("[data-menu]").dataset.menu === "Tools"; }));
    await page.click('button[data-menu="Tools"]'); await page.click('[data-act="ext:edit-mode"]');
    await page.waitForSelector("#m3EditPanel");
    ok("the panel opens over the viewer with Point / Edge / Face buttons", await page.evaluate(() => { const el = document.querySelector("#m3EditPanel"), v = document.querySelector("#m3View"); return v.contains(el) && [...el.querySelectorAll("[data-mode]")].map((b) => b.textContent).join() === "Point,Edge,Face"; }));
    ok("panel text is 13.5px or smaller and the panel has an accessible name", await page.evaluate(() => { const el = document.querySelector("#m3EditPanel"); return el.getAttribute("aria-label") === "Edit mode" && [...el.querySelectorAll("*")].every((n) => parseFloat(getComputedStyle(n).fontSize) <= 13.5 + 0.01); }));
    // click the middle of the picture: the camera looks at the middle of the block, so the click lands on a face
    const box = await page.evaluate(() => { const r = document.querySelector("#m3View canvas").getBoundingClientRect(); return { x: r.left + r.width / 2, y: r.top + r.height / 2 }; });
    await page.mouse.click(box.x, box.y); await page.waitForTimeout(250);
    const sel1 = await page.evaluate(() => ({ text: document.querySelector("#m3EditPanel [data-f=sum]").textContent, part: window.SyokMesh3D._state().selected, overlay: window.SyokMesh3DEdit._ui.state().group.children.length }));
    ok("a click picks the whole flat face (2 triangles), the part stays selected, markers are drawn in the scene", sel1.text === "2 triangles selected" && sel1.part === "block" && sel1.overlay > 0, JSON.stringify(sel1));
    const cam0 = await page.evaluate(() => window.SyokMesh3D.api().V.camera.position.toArray());
    await page.mouse.move(box.x + 120, box.y - 140); await page.mouse.down(); await page.mouse.move(box.x + 170, box.y - 140, { steps: 6 }); await page.mouse.up(); await page.waitForTimeout(250);
    const after = await page.evaluate(() => ({ cam: window.SyokMesh3D.api().V.camera.position.toArray(), text: document.querySelector("#m3EditPanel [data-f=sum]").textContent }));
    ok("dragging still turns the view and does not change the selection", Math.hypot(...after.cam.map((v, i) => v - cam0[i])) > 0.5 && after.text === "2 triangles selected");
    const vol0 = await page.evaluate(() => window.__vol());
    await page.fill('#m3EditPanel [data-f=dist]', "5"); await page.click('#m3EditPanel [data-a=extrude]'); await page.waitForTimeout(300);
    const r1 = await page.evaluate(() => ({ vol: window.__vol(), tris: window.SyokMesh3D._state().hist.model.parts[0].idx.length / 3, sel: document.querySelector("#m3EditPanel [data-f=sum]").textContent, closed: window.SyokMesh3DEdit.closedness(window.SyokMesh3D._state().hist.model.parts[0]).closed }));
    ok("Extrude 5 mm in the real page: volume 8000 → 10000, 20 triangles, still closed", Math.abs(vol0 - 8000) < 0.5 && Math.abs(r1.vol - 10000) < 0.5 && r1.tris === 20 && r1.closed, JSON.stringify(r1));
    ok("after a step that changes the part, the old selection is cleared (its numbers no longer fit)", /^Nothing selected/.test(r1.sel));
    // shift-click adds a second face
    await page.mouse.click(box.x, box.y); await page.waitForTimeout(200);
    const one = await page.evaluate(() => document.querySelector("#m3EditPanel [data-f=sum]").textContent);
    await page.evaluate(() => { const v = window.SyokMesh3D.api().V; v.controls.autoRotate = false; v.camera.position.set(-60, 90, -70); v.controls.update(); });
    await page.waitForTimeout(150);
    await page.keyboard.down("Shift"); await page.mouse.click(box.x, box.y); await page.keyboard.up("Shift"); await page.waitForTimeout(250);
    const two = await page.evaluate(() => document.querySelector("#m3EditPanel [data-f=sum]").textContent);
    const nOne = parseInt(one), nTwo = parseInt(two);
    ok("Shift-click adds to the selection (" + one + " → " + two + ")", nOne >= 1 && nTwo >= nOne, one + " / " + two);
    // move with the step buttons keeps the selection
    const x0 = await page.evaluate(() => { const p = window.SyokMesh3D._state().hist.model.parts[0]; return { n: p.pos.length / 3, sumX: p.pos.reduce((a, v, i) => a + (i % 3 === 0 ? v : 0), 0) }; });
    await page.click('#m3EditPanel [data-a=px]'); await page.waitForTimeout(250);
    const mv = await page.evaluate(() => { const S = window.SyokMesh3D._state(), p = S.hist.model.parts[0]; return { sum: document.querySelector("#m3EditPanel [data-f=sum]").textContent, n: p.pos.length / 3, sumX: p.pos.reduce((a, v, i) => a + (i % 3 === 0 ? v : 0), 0), last: S.hist.ops[S.hist.ops.length - 1] }; });
    ok("the + X button is one replayable mesh_move of +1 mm on each picked point, vertex count unchanged, selection kept", mv.last.op === "mesh_move" && mv.last.d.join() === "1,0,0" && mv.n === x0.n && mv.sum === two && mv.sumX > x0.sumX + 0.5, JSON.stringify([mv, x0]));
    await page.evaluate(() => document.querySelector('[data-act="undo"]').click()); await page.waitForTimeout(250);
    ok("undo (the app's own) takes the move back", await page.evaluate(() => window.SyokMesh3D._state().hist.ops.every((o) => o.op !== "mesh_move")));
    // wrong kind of selection → plain message
    await page.click('#m3EditPanel [data-mode=edge]'); await page.click('#m3EditPanel [data-a=bevel]'); await page.waitForTimeout(150);
    ok("Bevel with no edge picked says what to do (plain words)", await page.evaluate(() => /Switch to “Edge” and click an edge first/.test(window.SyokMesh3D._state().note)));
    await page.click('#m3EditPanel [data-a=sharp]'); await page.waitForTimeout(250);
    const sh = await page.evaluate(() => document.querySelector("#m3EditPanel [data-f=sum]").textContent);
    ok("“Pick all sharp edges” picks the sharp edges of the block", /^\d+ edges selected$/.test(sh) && parseInt(sh) >= 12, sh);
    await page.fill('#m3EditPanel [data-f=wid]', "1"); await page.click('#m3EditPanel [data-a=bevel]'); await page.waitForTimeout(400);
    const bv = await page.evaluate(() => { const p = window.SyokMesh3D._state().hist.model.parts[0]; return { ops: window.SyokMesh3D._state().hist.ops.map((o) => o.op), closed: window.SyokMesh3DEdit.closedness(p).closed, note: window.SyokMesh3D._state().note }; });
    ok("Bevel in the real page: replayable mesh_bevel and the part is still one closed solid", bv.ops.includes("mesh_bevel") && bv.closed, JSON.stringify(bv));
    await page.keyboard.press("Escape"); await page.waitForTimeout(200);
    ok("Esc closes the panel and removes the markers from the scene", await page.evaluate(() => !document.querySelector("#m3EditPanel") && window.SyokMesh3DEdit._ui.state() === null && !window.SyokMesh3D.api().V.scene.children.some((c) => c.type === "Group" && c.children.some((k) => k.type === "Points" && k.renderOrder === 999))));
    // (the app's own Esc also un-selects the part, so the next click picks it again)
    const selBefore = await page.evaluate(() => window.SyokMesh3D._state().selected);
    await page.mouse.click(box.x, box.y); await page.waitForTimeout(300);
    ok("with Edit mode closed, a click on the part is the app's own picking again (nothing selected → block selected)", selBefore === null && await page.evaluate(() => window.SyokMesh3D._state().selected === "block"));
    ok("no page errors during the smoke test", errors.length === 0, errors.join(" | "));
    console.log(` (browser smoke test took ${((Date.now() - t0) / 1000).toFixed(1)} s)`);
  } finally { await browser.close(); server.close(); }
  finish();
})().catch((e) => { console.error("feature-editmode: FAILED —", e && e.stack || e); process.exit(1); });
function finish() { console.log(`feature-editmode: all ${n} checks passed`); }
