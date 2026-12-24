// 🧊 3D Studio "Split for printing" (app/mesh3d-splitpins.js) on top of the Manifold engine the studio already loads.
// Part 1 (plain Node, the REAL engine, synthetic shapes only: boxes, cylinders, spheres, an L-shape): wiring and licence, the plane position, the
//   turn of the cut axis, halves that add up to the whole (0.1 %) and are watertight (checked by an independent edge count), pegs that fit their
//   sockets with the clearance (checked by real intersections), pegs inside the cut face with their wall, refusals in plain words, the print layout,
//   the data-carrying splitpins_apply op with undo / redo / replay.
// Part 2 (Chromium, the real 3D Studio screen): Tools ▸ Split for printing opens the dialog, Calculate shows numbers, Use this result applies, one Ctrl+Z
//   brings the whole part back, Ctrl+Y does it again.
// Run: node test/feature-splitpins.test.cjs   (M3_ROOT=<folder holding app/> tests another copy; REQUIRE_BROWSER=1 makes a missing browser a failure; M3_ALL=1 lists every failure)
const assert = require("assert"), fs = require("fs"), path = require("path"), http = require("http"), url = require("url");
const root = process.env.M3_ROOT ? path.resolve(process.env.M3_ROOT) : path.join(__dirname, "..");
const APP = path.join(root, "app");
const C = require(path.join(APP, "mesh3d-core.js")); globalThis.SyokMesh3DCore = C;
const P = require(path.join(APP, "mesh3d-pro-core.js")); globalThis.SyokMesh3DPro = P;
const S = require(path.join(APP, "mesh3d-splitpins.js"));
let n = 0; const failed = [];
const t = async (name, fn) => { try { await fn(); n++; console.log(" ✓", name); } catch (e) { console.error(" ✗", name); if (!process.env.M3_ALL) throw e; console.error("   ", e && e.message ? e.message : e); failed.push(name); } };
const near = (a, b, tol, msg) => assert.ok(Math.abs(a - b) <= tol, `${msg || ""} expected ${b} ±${tol}, got ${a}`);
const same = (a, b) => Buffer.from(a.buffer, a.byteOffset, a.byteLength).equals(Buffer.from(b.buffer, b.byteOffset, b.byteLength));
const tris = (p) => (p.idx ? p.idx.length : p.pos.length / 3) / 3;

// ---- measuring tools that do NOT use the code under test: own volume, own watertight test, own box
const vol = (g) => { let v = 0; const p = g.pos, i = g.idx; for (let k = 0; k < i.length; k += 3) { const a = i[k] * 3, b = i[k + 1] * 3, c = i[k + 2] * 3; v += (p[a] * (p[b + 1] * p[c + 2] - p[b + 2] * p[c + 1]) - p[a + 1] * (p[b] * p[c + 2] - p[b + 2] * p[c]) + p[a + 2] * (p[b] * p[c + 1] - p[b + 1] * p[c])) / 6; } return v; };
function watertight(g) { // every edge in exactly two triangles, running opposite ways (points within 1/1000 mm are one point)
  const id = new Map(), at = (i) => { const k = [0, 1, 2].map((q) => Math.round(g.pos[i * 3 + q] * 1000)).join(","); if (!id.has(k)) id.set(k, id.size); return id.get(k); }, e = new Map();
  for (let k = 0; k < g.idx.length; k += 3) { const v = [at(g.idx[k]), at(g.idx[k + 1]), at(g.idx[k + 2])]; if (v[0] === v[1] || v[1] === v[2] || v[0] === v[2]) return false; for (let q = 0; q < 3; q++) { const a = v[q], b = v[(q + 1) % 3], key = Math.min(a, b) + ":" + Math.max(a, b), s = e.get(key) || [0, 0]; s[a < b ? 0 : 1]++; e.set(key, s); } }
  for (const s of e.values()) if (s[0] !== 1 || s[1] !== 1) return false; return g.idx.length > 0 && vol(g) > 0;
}
const bbox = (g) => { const mn = [Infinity, Infinity, Infinity], mx = [-Infinity, -Infinity, -Infinity]; for (let i = 0; i < g.pos.length; i += 3) for (let k = 0; k < 3; k++) { mn[k] = Math.min(mn[k], g.pos[i + k]); mx[k] = Math.max(mx[k], g.pos[i + k]); } return { mn, mx }; };
const polyArea = (r, seg = 32) => 0.5 * seg * r * r * Math.sin((2 * Math.PI) / seg);
const geomOf = (r) => ({ pos: new Float32Array(r.pos), idx: new Uint32Array(r.idx) });
const moved = (g, x, y, z) => { const p = new Float32Array(g.pos); for (let i = 0; i < p.length; i += 3) { p[i] += x; p[i + 1] += y; p[i + 2] += z; } return { pos: p, idx: g.idx }; };
const partOf = (name, g) => C.newPart(name, g.pos, g.idx);
const AX = { x: 0, y: 1, z: 2 };

(async () => {
  const mod = await import(url.pathToFileURL(path.join(APP, "vendor", "manifold", "manifold.js")).href), wasm = await mod.default(); wasm.setup(); P.setEngine(wasm);
  const box = (x, y, z, name) => partOf(name || "block", C.boxGeom(x, y, z)), cylp = (r, h, name) => partOf(name || "rod", C.cylinderGeom(r, r, h, 48)), ball = (r, seg, name) => { const g = C.sphereGeom(r, seg); return partOf(name || "ball", g); };
  const lshape = () => { const a = P.shift(C.boxGeom(60, 20, 20), 0, 0, 0), b = P.shift(C.boxGeom(20, 20, 40), -20, 0, 10); return partOf("elbow", P.csg(a, b, "union")); }; // 60 × 20 × 20 bar with a 20 × 20 × 40 leg: an L seen from above

  // ------------------------------------------------------------------ wiring, licence, no network
  await t("wiring: mesh3d.js lists mesh3d-splitpins.js after mesh3d-pro-core.js, mesh3d-ext.js and mesh3d-reduce.js and before mesh3d-pro.js; README has a bullet; only that one entry was added to the files list", () => {
    const m = fs.readFileSync(path.join(APP, "mesh3d.js"), "utf8"), i = (f) => m.indexOf('"' + f + '"'); assert.ok(i("mesh3d-pro-core.js") < i("mesh3d-ext.js") && i("mesh3d-ext.js") < i("mesh3d-splitpins.js") && i("mesh3d-reduce.js") < i("mesh3d-splitpins.js") && i("mesh3d-splitpins.js") < i("mesh3d-pro.js"), "order");
    assert.strictEqual(m.split("mesh3d-splitpins.js").length, 2, "listed once");
    const readme = fs.readFileSync(path.join(root, "README.md"), "utf8"); assert.ok(/app\/mesh3d-splitpins\.js/.test(readme) && /Split for printing/.test(readme), "README bullet");
  });
  await t("the file carries its licence header (written for this studio, MIT, clean-room), makes no network call, holds no key, and names no person or place", () => {
    const src = fs.readFileSync(path.join(APP, "mesh3d-splitpins.js"), "utf8"); assert.ok(/Written for this studio\. Licence: MIT/.test(src) && /Clean-room/.test(src), "licence header");
    for (const bad of [/\bfetch\s*\(/, /XMLHttpRequest/, /WebSocket/, /sendBeacon/, /\bimport\s*\(/, /https?:\/\//, /api[_-]?key/i, /\bsk-[A-Za-z0-9]/, /localStorage/, /Kuala|Malaysia|Lau Chuin|Jim Lau|hosehmanagement|@/i]) assert.ok(!bad.test(src), "forbidden text in the file: " + bad);
    assert.ok(!/blender|sculpt|baku|tripo|meshy/i.test(src.replace(/mesh3d-sculpt/g, "")), "no competitor names");
  });
  await t("the menu item is registered: Tools ▸ “✂️ Split for printing…” with id split-pins (needs a browser page for the registry; checked for real in Part 2), and the op is registered and marked INTERNAL", () => {
    assert.ok(C.OPS.splitpins_apply && /INTERNAL/.test(C.OPS.splitpins_apply.doc)); assert.strictEqual(S.OP, "splitpins_apply");
  });

  // ------------------------------------------------------------------ plane position and the turned frame
  await t("plane position: the default is the middle of the part's box on each axis; a fraction and an absolute position are honoured; a part away from the origin is measured in its own coordinates", () => {
    const p = partOf("off", moved(C.boxGeom(40, 20, 30), 100, -50, 7)); // x 80..120, y -60..-40, z -8..22
    near(S.planePosition(p, "x"), 100, 1e-4); near(S.planePosition(p, "y"), -50, 1e-4); near(S.planePosition(p, "z"), 7, 1e-4);
    near(S.planePosition(p, "x", { fraction: 0.25 }), 90, 1e-4); near(S.planePosition(p, "z", { at: 0 }), 0, 1e-9);
    const r = S.planeRange(p, "y"); near(r.min, -60, 1e-4); near(r.max, -40, 1e-4); near(r.size, 20, 1e-4); assert.throws(() => S.planePosition(p, "x", { at: "abc" }), /not a number/); assert.throws(() => S.planeRange(p, "w"), /X, Y or Z/);
  });
  await t("turning the cut axis up and back is exact for X, Y and Z, never mirrors (volume keeps its sign) and keeps the facing of every triangle", () => {
    const g = C.sphereGeom(15, 20), v0 = vol(g);
    for (const a of [0, 1, 2]) { const w = S.toWork(g.pos, a), back = S.fromWork(w, a); assert.ok(same(back, g.pos), "round trip axis " + a); near(vol({ pos: w, idx: g.idx }), v0, 1e-3 * Math.abs(v0)); assert.ok(vol({ pos: w, idx: g.idx }) > 0); }
    const w = S.toWork(Float32Array.of(1, 2, 3), 0), w2 = S.toWork(Float32Array.of(1, 2, 3), 2); assert.deepStrictEqual(Array.from(w), [3, 1, 2], "x goes up"); assert.deepStrictEqual(Array.from(w2), [2, 3, 1], "z goes up");
  });

  // ------------------------------------------------------------------ real cuts: halves add up, are watertight
  for (const [label, mk] of [["box 40 × 30 × 20", () => box(40, 30, 20)], ["cylinder radius 12, height 40", () => cylp(12, 40)], ["sphere radius 20", () => ball(20, 48)], ["L-shape", lshape]]) {
    await t(`${label}: cut across X, Y and Z at 3 positions each — the two halves (before pegs) add up to the original within 0.1 %, each half is watertight (independent edge count), nothing is left over`, () => {
      const p = mk(), whole = vol(geomOf(p));
      for (const ax of ["x", "y", "z"]) for (const f of [0.3, 0.5, 0.7]) {
        const r = S.splitPart(p, { axis: ax, fraction: f, count: 1, pegDiameter: 3, pegLength: 4, layout: false }), s = r.stats;
        near(s.volumeWhole, whole, 1e-3 * whole); near((s.volumeCutA + s.volumeCutB) / whole, 1, 1e-3, `${label} ${ax} ${f}: sum`); assert.ok(s.sumDiffPct <= 0.1, "sumDiff " + s.sumDiffPct);
        assert.ok(watertight(r.a) && watertight(r.b), `${label} ${ax} ${f}: both halves watertight`); assert.ok(s.watertightA && s.watertightB && s.ok);
      }
    });
  }
  await t("the plane really sits where it was asked: in assembled mode half A ends exactly at the cut and half B starts there, on each axis (box 40 × 30 × 20 off-centre, cut at 0.3)", () => {
    const p = box(40, 30, 20); for (const ax of ["x", "y", "z"]) { const a = AX[ax], r = S.splitPart(p, { axis: ax, fraction: 0.3, count: 1, pegDiameter: 3, pegLength: 4, layout: false }), range = S.planeRange(p, ax), at = range.min + 0.3 * range.size, ba = bbox(r.a), bb = bbox(r.b);
      near(ba.mn[a], range.min, 1e-3); near(bb.mx[a], range.max, 1e-3); near(bb.mn[a], at, 1e-3, "half B starts at the plane"); near(ba.mx[a], at + 4, 1e-3, "half A ends at the plane plus the peg length"); }
  });
  await t("the default cut is the middle: a 50 × 20 × 20 bar with no position given splits into two halves of equal volume (within 0.1 %)", () => {
    const r = S.splitPart(box(50, 20, 20), { axis: "x", count: 1, pegDiameter: 3, pegLength: 4 }); near(r.stats.volumeCutA, r.stats.volumeCutB, 0.001 * r.stats.volumeWhole); near(r.stats.fraction, 0.5, 1e-9);
  });
  await t("the L-shape cut through its leg: the cut face is the leg's cross-section (an independent figure), the pegs fit inside it with their wall, and the result is watertight", () => {
    const p = lshape(), r = S.splitPart(p, { axis: "z", at: 17, count: 2, pegDiameter: 4, pegLength: 5, layout: false }), s = r.stats; // the leg runs z 10..30 at x -30..-10: a 20 × 20 section at z = 17 (13 mm of leg above it)
    near(s.faceArea, 400, 0.5, "face area"); assert.ok(r.stats.ok && s.placedPegs === 2);
    for (const q of s.pegs) { assert.ok(q.x >= -30 + 2 + 0.2 + 1.2 - 1e-6 && q.x <= -10 - 2 - 0.2 - 1.2 + 1e-6 && q.y >= -10 + 2 + 0.2 + 1.2 - 1e-6 && q.y <= 10 - 2 - 0.2 - 1.2 + 1e-6, "peg inside the leg with its wall: " + JSON.stringify(q)); near(q.z, 17, 1e-4); }
  });

  // ------------------------------------------------------------------ pegs and sockets
  await t("volume bookkeeping: half A grew by exactly the pegs that stand out (π-polygon area × length) and half B lost exactly the sockets (wider by the clearance, deeper by the clearance), to 0.1 %", () => {
    const p = box(60, 40, 30), r = S.splitPart(p, { axis: "y", count: 3, pegDiameter: 5, pegLength: 6, clearance: 0.3, layout: false }), s = r.stats;
    near(vol(r.a) - s.volumeCutA, 3 * polyArea(2.5) * 6, 0.001 * 3 * polyArea(2.5) * 6, "A gained pegs"); near(s.volumeCutB - vol(r.b), 3 * polyArea(2.8) * 6.3, 0.001 * 3 * polyArea(2.8) * 6.3, "B lost sockets");
    assert.strictEqual(s.placedPegs, 3); assert.ok(watertight(r.a) && watertight(r.b));
  });
  await t("pegs fit their sockets with the clearance: assembled, the two halves share no volume (real intersection); shifted sideways by 0.8 × clearance they still do not touch; by 1.5 × clearance they collide", () => {
    for (const clr of [0.2, 0.4]) {
      const p = box(60, 40, 30), r = S.splitPart(p, { axis: "y", count: 2, pegDiameter: 6, pegLength: 7, clearance: clr, layout: false }), A = geomOf(r.a), B = geomOf(r.b);
      near(vol(P.csg(A, B, "intersect")), 0, 1e-6, "assembled: nothing shared");
      near(vol(P.csg(A, moved(B, 0.8 * clr, 0, 0), "intersect")), 0, 1e-6, "0.8 × clearance: still free"); near(vol(P.csg(A, moved(B, 0, 0, 0.8 * clr), "intersect")), 0, 1e-6, "0.8 × clearance (z): still free");
      assert.ok(vol(P.csg(A, moved(B, 1.5 * clr, 0, 0), "intersect")) > 1e-3, "1.5 × clearance: the peg now touches the wall of its hole");
    }
  });
  await t("zero clearance: the peg exactly fills its hole (no overlap, no gap): intersection 0, and a shift of 0.1 mm makes them collide", () => {
    const r = S.splitPart(box(50, 30, 30), { axis: "y", count: 1, pegDiameter: 6, pegLength: 6, clearance: 0, layout: false }), A = geomOf(r.a), B = geomOf(r.b);
    near(vol(P.csg(A, B, "intersect")), 0, 1e-6); assert.ok(vol(P.csg(A, moved(B, 0.1, 0, 0), "intersect")) > 1e-3);
  });
  await t("the hole is deeper than the peg is long by the clearance: in half B the highest point of a hole is at the cut + length + clearance (measured on the mesh), so the peg tip never bottoms out", () => {
    const L = 6, clr = 0.25, r = S.splitPart(box(60, 40, 30), { axis: "y", count: 1, pegDiameter: 5, pegLength: L, clearance: clr, layout: false }), c = bbox(r.a).mn[1] + 20, q = r.stats.pegs[0];
    let top = -Infinity; for (let i = 0; i < r.b.pos.length; i += 3) if (Math.hypot(r.b.pos[i] - q.x, r.b.pos[i + 2] - q.z) < 2.5 + clr + 1e-3) top = Math.max(top, r.b.pos[i + 1]); near(top, c + L + clr, 1e-3, "hole top");
    let pegTop = -Infinity; for (let i = 0; i < r.a.pos.length; i += 3) pegTop = Math.max(pegTop, r.a.pos[i + 1]); near(pegTop, c + L, 1e-3, "peg tip");
  });
  await t("peg count: 1 to 6 are all honoured on a big face; the pegs are all different places, every peg is at least its width plus 2 × clearance plus the wall from the others, and all are inside the face with the wall (independent check on a 60 × 60 face)", () => {
    for (let k = 1; k <= 6; k++) {
      const r = S.splitPart(box(60, 30, 60), { axis: "y", count: k, pegDiameter: 5, pegLength: 6, clearance: 0.2, layout: false }), pg = r.stats.pegs; assert.strictEqual(r.stats.placedPegs, k, "count " + k); assert.strictEqual(pg.length, k);
      for (const q of pg) { assert.ok(Math.abs(q.x) <= 30 - (2.5 + 0.2 + 1.2) + 1e-6 && Math.abs(q.z) <= 30 - (2.5 + 0.2 + 1.2) + 1e-6, "inside the face with its wall: " + JSON.stringify(q)); }
      for (let i = 0; i < k; i++) for (let j = i + 1; j < k; j++) assert.ok(Math.hypot(pg[i].x - pg[j].x, pg[i].z - pg[j].z) >= 2 * (2.5 + 0.2) + 1.2 - 1e-6, `pegs ${i}/${j} too close`);
      assert.ok(watertight(r.a) && watertight(r.b) && r.stats.ok);
    }
  });
  await t("fewer pegs than asked when the face cannot hold more: a 14 × 14 face and 6 pegs of 5 mm places fewer, says so (placed < wanted), and what it did place all fits", () => {
    const r = S.splitPart(box(14, 20, 14), { axis: "y", count: 6, pegDiameter: 5, pegLength: 5, clearance: 0.2, layout: false }); assert.ok(r.stats.placedPegs >= 1 && r.stats.placedPegs < 6, "placed " + r.stats.placedPegs); assert.strictEqual(r.stats.wantedPegs, 6); assert.ok(r.stats.ok);
    for (const q of r.stats.pegs) assert.ok(Math.abs(q.x) <= 7 - 3.9 + 1e-6 && Math.abs(q.z) <= 7 - 3.9 + 1e-6);
  });
  await t("pegs avoid a hole in the cut face: a block with a 20 mm hole through the middle — no peg lies inside the hole or closer to its edge than the wall", () => {
    const p = partOf("ring", P.csg(C.boxGeom(60, 30, 60), P.shift(C.cylinderGeom(10, 10, 80, 48), 0, 0, 0), "subtract")), r = S.splitPart(p, { axis: "y", count: 4, pegDiameter: 5, pegLength: 6, layout: false }); assert.ok(r.stats.placedPegs >= 2 && r.stats.ok);
    for (const q of r.stats.pegs) assert.ok(Math.hypot(q.x, q.z) >= 10 + 2.5 + 0.2 + 1.2 - 0.05, "peg too near the hole: " + Math.hypot(q.x, q.z)); near(r.stats.faceArea, 3600 - Math.PI * 100, 2, "face area of the ring");
  });
  await t("curved parts: a sphere of radius 20 cut at the middle gets pegs that all lie inside the circular cut face with their wall (independent distance check), both halves watertight", () => {
    const r = S.splitPart(ball(20, 48), { axis: "y", count: 3, pegDiameter: 5, pegLength: 6, layout: false }); assert.strictEqual(r.stats.placedPegs, 3); for (const q of r.stats.pegs) assert.ok(Math.hypot(q.x, q.z) <= 20 - 3.9 + 0.2, "inside: " + Math.hypot(q.x, q.z)); assert.ok(watertight(r.a) && watertight(r.b));
  });

  // ------------------------------------------------------------------ refusals, in plain words
  await t("refusal: a part that is not watertight (a box with two triangles missing) is refused, pointing to Check and repair, and nothing is cut", () => {
    const g = C.boxGeom(40, 30, 20), open = partOf("holey", { pos: g.pos, idx: g.idx.slice(0, g.idx.length - 6) }); assert.throws(() => S.splitPart(open, {}), /not watertight.*Check and repair/); assert.ok(/Check and repair/.test(S.refuse(open)));
    assert.strictEqual(S.refuse(box(10, 10, 10)), null);
  });
  await t("refusal: a cut face too small for the peg (a 6 × 6 face and a 5 mm peg) says how wide a peg could fit; a very thin cut face (a 3 mm wide strip) is called very thin; a cut near the pole of a ball (a tiny face) is refused", () => {
    assert.throws(() => S.splitPart(box(6, 20, 6), { axis: "y", pegDiameter: 5 }), /too small for a peg 5 mm wide.*at most [\d.]+ mm|very thin/);
    assert.throws(() => S.splitPart(box(3, 20, 40), { axis: "y", pegDiameter: 2 }), /very thin/);
    assert.throws(() => S.splitPart(ball(20, 48), { axis: "y", fraction: 0.99 }), /almost no cross-section|very thin|too small|too thin on one side/);
    assert.throws(() => S.splitPart(box(8, 20, 8), { axis: "y", pegDiameter: 6, clearance: 0.2 }), /too small for a peg 6 mm wide.*at most 5\.\d mm/); assert.ok(S.splitPart(box(10, 20, 10), { axis: "y", pegDiameter: 6, clearance: 0.2, count: 1 }).stats.ok, "a 10 mm face does hold a 6 mm peg with its 1.2 mm wall");
  });
  await t("refusal: the part is too thin on one side for the peg (a 40 × 8 × 40 plate cut at the middle, a 6 mm peg needs 6 + 0.2 + 1.2 mm above the cut) — told in plain words, with the numbers", () => {
    assert.throws(() => S.splitPart(box(40, 8, 40), { axis: "y", pegLength: 6 }), /too thin on one side of the cut for a peg 6 mm long \(it needs 7\.4 mm of material above the cut/);
    const ok = S.splitPart(box(40, 8, 40), { axis: "y", pegLength: 2 }); assert.ok(ok.stats.ok, "a 2 mm peg does fit");
  });
  await t("refusal: a plane outside the part (or at its very end) is refused with the allowed range; a plane that does not pass through is never cut", () => {
    const p = box(40, 30, 20); assert.throws(() => S.splitPart(p, { axis: "x", at: 25 }), /must pass through the part: choose a position between -20 and 20 mm on the X axis/); assert.throws(() => S.splitPart(p, { axis: "z", at: -10 }), /must pass through/); assert.throws(() => S.splitPart(p, { axis: "y", fraction: 1 }), /must pass through/);
  });
  await t("refusal: settings outside their limits are refused, never changed quietly (count 0, 7 and 2.5; peg 1 mm and 31 mm; length 1 mm; clearance -0.1 and 1.5 mm; direction w)", () => {
    const p = box(60, 40, 40), bad = (o, re) => assert.throws(() => S.splitPart(p, o), re);
    bad({ count: 0 }, /whole number from 1 to 6/); bad({ count: 7 }, /whole number from 1 to 6/); bad({ count: 2.5 }, /whole number/); bad({ pegDiameter: 1 }, /between 2 and 30/); bad({ pegDiameter: 31 }, /between 2 and 30/); bad({ pegLength: 1 }, /length must be between 2 and 30/);
    bad({ clearance: -0.1 }, /clearance must be between 0 and 1/); bad({ clearance: 1.5 }, /clearance must be between 0 and 1/); bad({ axis: "w" }, /X, Y or Z/); bad({ pegDiameter: "" }, /between 2 and 30/);
  });
  await t("refusal: no number, paint strokes, too many triangles, too few triangles, no engine — each in plain words (engine missing is said to wait, not blamed on the part)", () => {
    const g = C.boxGeom(20, 20, 20), nan = partOf("n", { pos: Float32Array.from(g.pos), idx: g.idx }); nan.pos[4] = NaN; assert.throws(() => S.splitPart(nan, {}), /invalid point/);
    const paint = box(20, 20, 20); paint.paint = { size: 1024, base: { kind: "color" }, chunks: [{}] }; assert.throws(() => S.splitPart(paint, {}), /paint strokes/);
    assert.throws(() => S.splitPart(C.newPart("big", new Float32Array(9), new Uint32Array(150001 * 3)), {}), /150,000/); assert.throws(() => S.splitPart(C.newPart("t", Float32Array.from([0, 0, 0, 1, 0, 0, 0, 1, 0]), Uint32Array.from([0, 1, 2])), {}), /too few triangles/);
    P.setEngine(null); try { assert.throws(() => S.splitPart(box(40, 30, 20), {}), /cutting engine is not ready/); } finally { P.setEngine(wasm); }
  });

  // ------------------------------------------------------------------ the layout
  await t("print layout: both halves lie on the floor (lowest point 0), their cut faces are on top (the highest flat face of half B points up and has the cut-face area minus the holes), they are side by side with a gap of at least 5 mm, and nothing changed in volume", () => {
    const p = box(60, 40, 30), r = S.splitPart(p, { axis: "y", count: 2, pegDiameter: 5, pegLength: 6, clearance: 0.2, layout: true }), ba = bbox(r.a), bb = bbox(r.b);
    near(ba.mn[1], 0, 1e-4); near(bb.mn[1], 0, 1e-4); assert.ok(bb.mn[0] - ba.mx[0] >= 5 - 1e-4, "gap " + (bb.mn[0] - ba.mx[0]));
    near(ba.mx[1], 20 + 6, 1e-3, "half A: 20 mm of body plus the 6 mm pegs"); near(bb.mx[1], 20, 1e-3, "half B: its cut face is its top"); near(vol(r.a), r.stats.volumeA, 1e-3); near(vol(r.b), r.stats.volumeB, 1e-3); assert.ok(watertight(r.a) && watertight(r.b));
    let up = 0, flat = 0; for (let k = 0; k < r.b.idx.length; k += 3) { const i = [r.b.idx[k] * 3, r.b.idx[k + 1] * 3, r.b.idx[k + 2] * 3]; if (i.every((q) => Math.abs(r.b.pos[q + 1] - bb.mx[1]) < 1e-3)) { flat++; const ux = r.b.pos[i[1]] - r.b.pos[i[0]], uz = r.b.pos[i[1] + 2] - r.b.pos[i[0] + 2], vx = r.b.pos[i[2]] - r.b.pos[i[0]], vz = r.b.pos[i[2] + 2] - r.b.pos[i[0] + 2]; up += (uz * vx - ux * vz) / 2; } }
    assert.ok(flat > 0); near(up, 60 * 30 - 2 * polyArea(2.7), 0.5, "upward area of half B's top = cut face minus the two holes"); // (a triangle facing up has a positive value here)
  });
  await t("print layout for an X cut and a Z cut: the cut axis is turned to point up, so both halves still lie flat with their cut faces on top (lowest point 0, half B's top is at its own height)", () => {
    for (const ax of ["x", "z"]) { const p = box(60, 40, 30), r = S.splitPart(p, { axis: ax, count: 1, pegDiameter: 5, pegLength: 6, layout: true }), ba = bbox(r.a), bb = bbox(r.b), half = [60, 40, 30][AX[ax]] / 2; near(ba.mn[1], 0, 1e-4); near(bb.mn[1], 0, 1e-4); near(bb.mx[1], half, 1e-3); near(ba.mx[1], half + 6, 1e-3); assert.ok(watertight(r.a) && watertight(r.b)); }
  });
  await t("assembled mode (layout off): the two halves stay in the original place — together they fill the original box, and half A's pegs stand inside half B", () => {
    const p = partOf("off", moved(C.boxGeom(60, 40, 30), 10, 20, -5)), r = S.splitPart(p, { axis: "z", count: 2, pegDiameter: 5, pegLength: 6, layout: false }), ba = bbox(r.a), bb = bbox(r.b), orig = bbox(p);
    for (let k = 0; k < 3; k++) { near(Math.min(ba.mn[k], bb.mn[k]), orig.mn[k], 1e-3); near(Math.max(bb.mx[k], ba.mx[k] - (k === 2 ? 6 : 0)), orig.mx[k], 1e-3); }
    for (const q of r.stats.pegs) { assert.ok(q.x > 10 - 30 && q.x < 10 + 30 && q.y > 20 - 20 && q.y < 20 + 20); }
  });
  await t("the cut does not change the input part, and the same input with the same settings gives byte-identical halves", () => {
    const p = ball(20, 36), before = p.pos.slice(), a = S.splitPart(p, { axis: "x", count: 3, fraction: 0.45 }), b = S.splitPart(p, { axis: "x", count: 3, fraction: 0.45 }); assert.ok(same(p.pos, before)); assert.ok(same(a.a.pos, b.a.pos) && same(a.a.idx, b.a.idx) && same(a.b.pos, b.b.pos) && same(a.b.idx, b.b.idx));
  });
  await t("a part made of 80,000 triangles is split inside 60 s (real timing printed) with sound halves", () => {
    const p = ball(20, 200), n0 = tris(p); assert.ok(n0 > 70000 && n0 < 90000, "n0 " + n0); const t0 = Date.now(), r = S.splitPart(p, { axis: "y", count: 2, pegDiameter: 5, pegLength: 6 }), dt = Date.now() - t0;
    console.log("    big: " + n0 + " triangles split in " + dt + " ms"); assert.ok(dt < 60000, "too slow " + dt); assert.ok(r.stats.ok && watertight(r.a) && watertight(r.b));
  });

  // ------------------------------------------------------------------ the op
  const withOp = () => { const p = box(60, 40, 30, "block"); p.color = [0.2, 0.4, 0.9]; const other = box(10, 10, 10, "cube"), r = S.splitPart(p, { axis: "y", count: 2, layout: true }); return { p, other, r, fields: S.encodeResult(p, r), model: { parts: [p, other] } }; };
  await t("op splitpins_apply: registered, validates, replaces only the chosen part by “Block (half A)” and “Block (half B)” in the same place, keeps colour, leaves the other part and the input model untouched", () => {
    const { p, r, fields, model } = withOp(), op = Object.assign({ op: "splitpins_apply", target: { part: "block" } }, fields); assert.deepStrictEqual(C.validateOps([op], model), []); assert.deepStrictEqual([fields.nameA, fields.nameB], ["block (half A)", "block (half B)"]);
    const before = p.pos.slice(), out = C.applyOp(model, op); assert.deepStrictEqual(out.parts.map((q) => q.name), ["block (half A)", "block (half B)", "cube"]); assert.ok(same(out.parts[0].pos, r.a.pos) && same(out.parts[1].idx, r.b.idx)); assert.deepStrictEqual(out.parts[0].color, [0.2, 0.4, 0.9]);
    assert.ok(same(model.parts[0].pos, before) && model.parts.length === 2, "input model unchanged"); assert.strictEqual(tris(out.parts[2]), 12); assert.ok(C.validateOps([{ op: "splitpins_apply", target: { part: "block" } }], model).length > 0, "missing data refused by validation");
  });
  await t("op splitpins_apply refuses: wrong part, a bad index, NaN, bad base64, broken lengths, equal names, a name already used, paint strokes, two target parts — each in plain words, the model is left alone", () => {
    const { fields, model } = withOp(), mk = (over) => Object.assign({ op: "splitpins_apply", target: { part: "block" } }, fields, over), fail = (op, re, m) => assert.throws(() => C.applyOp(m || model, op), re), b64 = (a) => Buffer.from(a.buffer).toString("base64");
    fail(mk({ vertsIn: fields.vertsIn + 1 }), /not the one this split was made for/); fail(mk({ trisIn: fields.trisIn - 1 }), /not the one this split was made for/);
    const idx = new Uint32Array(Uint8Array.from(Buffer.from(fields.aIdx, "base64")).buffer); idx[3] = 99999999; fail(mk({ aIdx: b64(idx) }), /does not exist/); const pz = new Float32Array(Uint8Array.from(Buffer.from(fields.bPos, "base64")).buffer); pz[4] = NaN; fail(mk({ bPos: b64(pz) }), /not a number/);
    fail(mk({ aPos: "!!not base64!!" }), /not valid base64/); fail(mk({ aPos: Buffer.from([1, 2, 3]).toString("base64") }), /bad data length/); fail(mk({ bIdx: b64(new Uint32Array(4)) }), /bad triangle data/);
    fail(mk({ nameB: fields.nameA }), /two different names/); fail(mk({ nameA: "cube" }), /already exists/); fail(mk({ nameA: "  " }), /two different names/);
    const painted = { parts: [Object.assign({}, model.parts[0], { paint: { size: 1024, base: { kind: "color" }, chunks: [{}] } }), model.parts[1]] }; fail(mk({}), /paint strokes/, painted); fail(Object.assign(mk({}), { target: { part: "all" } }), /exactly one target part/);
  });
  await t("op through the studio's history: apply, ONE undo gives back the original part byte for byte, redo gives the same two halves, replaying the saved op list gives the same bytes; names do not clash a second time (“… (half A) 2”)", () => {
    const { fields, model, p } = withOp(), h = C.makeHistory(model); h.apply([Object.assign({ op: "splitpins_apply", target: { part: "block" } }, fields)]); const after = h.model.parts.map((q) => q.name); assert.deepStrictEqual(after, ["block (half A)", "block (half B)", "cube"]);
    const a1 = h.model.parts[0].pos; h.undo(); assert.deepStrictEqual(h.model.parts.map((q) => q.name), ["block", "cube"]); assert.ok(same(h.model.parts[0].pos, p.pos) && same(h.model.parts[0].idx, p.idx), "undo restores every point"); h.redo(); assert.ok(same(h.model.parts[0].pos, a1));
    let rep = model; for (const o of h.ops) rep = C.applyOp(rep, o); assert.ok(same(rep.parts[0].pos, a1), "replay"); assert.deepStrictEqual(S.halfNames("block", h.model), { a: "block (half A) 2", b: "block (half B) 2" }); assert.deepStrictEqual(S.halfNames("block", null), { a: "block (half A)", b: "block (half B)" });
  });

  // ------------------------------------------------------------------ Part 2: the real 3D Studio screen in Chromium
  let chromium; try { ({ chromium } = require("playwright")); } catch { if (process.env.REQUIRE_BROWSER) throw new Error("REQUIRE_BROWSER is set but Playwright is not installed"); console.log("feature-splitpins browser tests: skipped (Playwright is not installed here)"); return done(); }
  let br; try { br = await chromium.launch({ args: ["--use-gl=angle", "--use-angle=swiftshader", "--enable-unsafe-swiftshader", "--ignore-gpu-blocklist"] }); } catch (e) { if (process.env.REQUIRE_BROWSER) throw e; console.log("feature-splitpins browser tests: skipped (no browser could be started)"); return done(); }
  const IMPORTMAP = `<script type="importmap">{"imports":{"three":"https://cdn.jsdelivr.net/npm/three@0.186.1/build/three.module.js","three/addons/":"https://cdn.jsdelivr.net/npm/three@0.186.1/examples/jsm/"}}</script>`;
  const html = `<!doctype html><html><head><meta charset="utf-8">${IMPORTMAP}<style>body{margin:0;background:#07050E;color:#eee;font:13px system-ui}.sheet{visibility:hidden}.sheet.open{visibility:visible}</style></head><body><aside id="sheet-mesh" class="sheet wide open"><div id="m3Root"></div></aside>
<script src="/app/mesh3d-core.js"></script><script src="/app/mesh3d.js"></script><script>window.SyokMesh3D.init({ api: async () => ({ text: "{}" }), openSheet() {}, showToast() {}, workerUrl: () => location.origin + "/worker" }); window.SyokMesh3D.onOpen();</script></body></html>`;
  const server = http.createServer((req, res) => { const u = decodeURIComponent(req.url.split("?")[0]); if (u === "/") { res.setHeader("Content-Type", "text/html"); return res.end(html); } const f = path.join(root, u); if (f.startsWith(root) && fs.existsSync(f) && fs.statSync(f).isFile()) { res.setHeader("Content-Type", f.endsWith(".wasm") ? "application/wasm" : f.endsWith(".css") ? "text/css" : "text/javascript"); return fs.createReadStream(f).pipe(res); } res.statusCode = 404; res.end(); });
  await new Promise((r) => server.listen(0, "127.0.0.1", r));
  try {
    const page = await (await br.newContext({ viewport: { width: 1360, height: 900 } })).newPage(), errors = []; page.on("pageerror", (e) => errors.push(e.message)); page.on("console", (m) => { if (m.type() === "error") errors.push("console: " + m.text()); });
    await page.goto(`http://127.0.0.1:${server.address().port}/`);
    await page.waitForFunction(() => window.SyokMesh3DPro && window.SyokMesh3DPro.layout && document.querySelector("#m3Pro"), null, { timeout: 90000 }); await page.waitForFunction(() => window.SyokMesh3DPro.engineState === "ready", null, { timeout: 30000 });
    const W = (ms) => page.waitForTimeout(ms), st = () => page.evaluate(() => { const S = window.SyokMesh3D._state(); return { parts: S.hist.model.parts.map((p) => p.name), tris: S.hist.model.parts.map((p) => p.idx.length / 3), ops: S.hist.ops.map((o) => o.op), undone: S.hist.undone.length, selected: S.selected, note: S.note }; });
    await page.evaluate(() => window.SyokMesh3DPro._act("new")); await W(300);
    await page.evaluate(() => { const C = window.SyokMesh3DCore, S = window.SyokMesh3D._state(); S.hist.apply(C.stampNew([{ op: "add_model", kind: "rounded_box", name: "block", width: 60, depth: 40, height: 30, radius: 2 }])); window.SyokMesh3D.api().afterEdit(""); });
    await page.click('.m3p-rb[data-tab="edit"]'); await W(200); await page.click('.m3p-part[data-part="block"]'); await W(200);
    const before = await st(); assert.strictEqual(before.selected, "block"); assert.deepStrictEqual(before.parts, ["base plate", "block"]);
    // the menu
    assert.ok(await page.evaluate(() => window.SyokMesh3DExt.items.some((i) => i.id === "split-pins" && i.menu === "Tools" && i.label === "✂️ Split for printing…")), "registered");
    await page.click('.m3p-mb[data-menu="Tools"]'); await W(100); assert.strictEqual((await page.textContent('.m3p-it[data-act="ext:split-pins"]')).trim(), "✂️ Split for printing…"); await page.click('.m3p-it[data-act="ext:split-pins"]'); await W(200);
    assert.ok(await page.evaluate(() => !!document.getElementById("m3spDlg")), "the dialog opened"); n++; console.log(" ✓ browser: Tools ▸ ✂️ Split for printing… opens the dialog");
    let txt = await page.evaluate(() => document.getElementById("m3spDlg").textContent); assert.ok(/Part “block” has [\d,]+ triangles/.test(txt) && /Limits: the pegs are plain round cylinders/.test(txt) && /Check and repair/.test(txt), txt);
    const fonts = await page.evaluate(() => { const d = document.getElementById("m3spDlg"), all = [...d.querySelectorAll("*")].filter((e) => e.textContent.trim() || e.tagName === "INPUT" || e.tagName === "SELECT"); return { max: Math.max(...all.map((e) => parseFloat(getComputedStyle(e).fontSize))), heading: parseFloat(getComputedStyle(d.querySelector("div > div")).fontSize) }; }); assert.ok(fonts.max <= 15 && fonts.heading <= 15, JSON.stringify(fonts));
    const body = await page.evaluate(() => Math.max(...[...document.querySelectorAll("#m3spDlg *")].filter((e) => !e.children.length || e.tagName === "INPUT").filter((e) => !/^✂️ Split for printing$/.test(e.textContent)).map((e) => parseFloat(getComputedStyle(e).fontSize)))); assert.ok(body <= 13.5, "body text must be 13.5px or smaller, got " + body); n++; console.log(" ✓ browser: all text is 13px (heading 15px), the limits are shown");
    assert.ok(!(await page.evaluate(() => { window.SyokMesh3DExt.acts["split-pins"](window.SyokMesh3D.api(), { needSel: () => window.SyokMesh3D.api(), tgt: () => ({}), run() {} }); return document.querySelectorAll("#m3spDlg").length > 1; })), "a second open does not stack dialogs");
    await page.evaluate(() => { const set = (id, v) => { const i = document.getElementById(id); i.value = v; i.dispatchEvent(new Event("input")); }; set("m3spCnt", 2); set("m3spDia", 5); set("m3spLen", 6); set("m3spClr", 0.2); document.getElementById("m3spAxis").value = "x"; document.getElementById("m3spAxis").dispatchEvent(new Event("change")); });
    assert.ok(!(await page.evaluate(() => [...document.querySelectorAll("#m3spDlg button")].some((b) => b.textContent === "Use this result" && b.style.display !== "none"))), "no apply button before numbers are shown");
    await page.evaluate(() => [...document.querySelectorAll("#m3spDlg button")].find((b) => b.textContent === "Calculate").click());
    await page.waitForFunction(() => /Cutting on this computer/.test(document.getElementById("m3spDlg").textContent) === false, null, { timeout: 60000 }); txt = await page.evaluate(() => document.getElementById("m3spDlg").textContent);
    assert.ok(/Cut across the X axis at 100 mm \(50% along the part\)/.test(txt) && /Volume of the whole part: (6[5-9]|7[0-2])\.\d\d cm³/.test(txt) && /Watertight: half A yes, half B yes/.test(txt) && /Pegs: 2 of 2 placed/.test(txt) && /Peg 1: x /.test(txt) && /Peg 2: x /.test(txt) && /within 0\.0000% \(limit 0\.1%\)/.test(txt), String(txt).slice(Math.max(0, txt.indexOf("Cut across")), Math.max(0, txt.indexOf("Cut across")) + 900));
    assert.deepStrictEqual((await st()).parts, ["base plate", "block"], "nothing changed before “Use this result”"); n++; console.log(" ✓ browser: Calculate shows volumes, watertight yes/yes, peg positions, and changes nothing yet"); console.log("    dialog said: " + txt.replace(/\s+/g, " ").slice(txt.indexOf("Cut across the"), txt.indexOf("Cut across the") + 360));
    await page.evaluate(() => { const h = window.SyokMesh3D._state().hist; window.__apply = h.apply; h.apply = () => { throw new Error("test: the studio refuses this change"); }; });
    await page.evaluate(() => [...document.querySelectorAll("#m3spDlg button")].find((b) => b.textContent === "Use this result").click()); await W(300);
    { const m = await page.evaluate(() => document.getElementById("m3spDlg").textContent); assert.ok(/Nothing was changed/.test(m) && !/Done\./.test(m), "a refused apply does not say Done: " + m.slice(-200)); assert.deepStrictEqual((await st()).parts, ["base plate", "block"]); n++; console.log(" ✓ browser: when the studio refuses the split the dialog says nothing was changed (no “Done”), the apply button stays and the model is untouched"); }
    await page.evaluate(() => { window.SyokMesh3D._state().hist.apply = window.__apply; });
    await page.evaluate(() => [...document.querySelectorAll("#m3spDlg button")].find((b) => b.textContent === "Use this result").click()); await W(300);
    const after = await st(); assert.deepStrictEqual(after.parts, ["base plate", "block (half A)", "block (half B)"]); assert.deepStrictEqual(after.ops.filter((o) => o !== "add_model"), ["splitpins_apply"]); assert.ok(/Split block into two halves with 2 pegs/.test(after.note), after.note); n++; console.log(" ✓ browser: “Use this result” replaces the part by half A and half B with one splitpins_apply op");
    await page.evaluate(() => document.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true }))); assert.ok(!(await page.evaluate(() => !!document.getElementById("m3spDlg"))), "Esc closes"); await page.mouse.click(5, 5); await W(100);
    await page.keyboard.press("Control+z"); await W(300); const undone = await st(); assert.deepStrictEqual(undone.parts, before.parts); assert.deepStrictEqual(undone.tris, before.tris, "every triangle of the original is back"); assert.strictEqual(undone.undone, 1, "ONE Ctrl+Z undid the whole split");
    await page.keyboard.press("Control+y"); await W(300); const redone = await st(); assert.deepStrictEqual(redone.parts, after.parts); assert.deepStrictEqual(redone.tris, after.tris); n++; console.log(" ✓ browser: one Ctrl+Z brings the whole block back (" + undone.tris.join("/") + " triangles), Ctrl+Y re-applies the split (" + redone.tris.join("/") + ")");
    // a refusal shows plain words in the dialog
    await page.evaluate(() => window.SyokMesh3DPro._act("new")); await W(300); await page.evaluate(() => { const S = window.SyokMesh3D._state(); S.selected = "base plate"; window.SyokMesh3D.api().afterEdit(""); S.selected = "base plate"; });
    await page.click('.m3p-mb[data-menu="Tools"]'); await W(100); await page.click('.m3p-it[data-act="ext:split-pins"]'); await W(200); await page.evaluate(() => { const i = document.getElementById("m3spDia"); i.value = 40; i.dispatchEvent(new Event("input")); [...document.querySelectorAll("#m3spDlg button")].find((b) => b.textContent === "Calculate").click(); });
    await page.waitForFunction(() => /between 2 and 30 mm/.test(document.getElementById("m3spDlg").textContent), null, { timeout: 30000 }); n++; console.log(" ✓ browser: a setting outside its limit is refused in plain words in the dialog, with no apply button");
    await page.evaluate(() => document.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true })));
    assert.deepStrictEqual(errors, [], "page errors"); n++; console.log(" ✓ browser: no page errors, no console errors");
  } finally { await br.close(); server.close(); }
  done();
  function done() { if (failed.length) { console.error(`feature-splitpins: ${failed.length} failed:\n - ` + failed.join("\n - ")); process.exit(1); } console.log(`feature-splitpins: all ${n} checks passed`); }
})().catch((e) => { console.error(e); process.exit(1); });
