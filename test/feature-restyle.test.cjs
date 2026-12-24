// 🧊 3D Studio "Restyle: blocks, voxels, Voronoi" (app/mesh3d-restyle.js).
// Part 1 (plain Node, the REAL Manifold engine, synthetic shapes only): wiring and licence, voxel volume against ANALYTIC volumes (box, sphere, cylinder) within
//   stated tolerances, an edge-manifold check written in this file, pinched corners/edges proved to exist before the repair and gone after it, blocks and studs
//   counted from the shape, Voronoi cells inside the part (to 1e-6), cells apart by the gap (proved from the seeds, one nearest seed per piece), same seed = same
//   bytes, other seed = other shape, limits (grid, triangles, cells) refused BEFORE heavy work, hostile parts and settings, the data-carrying restyle_apply op
//   with undo / redo / replay (keep and replace).
// Part 2 (Chromium, the real 3D Studio screen): Tools ▸ Restyle opens the dialog, numbers appear before anything changes, "Use this result" shows only when the
//   result is proven, one Ctrl+Z reverts, Ctrl+Y re-applies identical bytes, no network request leaves the machine, text sizes, no console errors.
// Run: node test/feature-restyle.test.cjs   (M3_ROOT=<folder holding app/> tests another copy; REQUIRE_BROWSER=1 makes a missing browser a failure; M3_ALL=1 lists every failure)
const assert = require("assert"), fs = require("fs"), path = require("path"), http = require("http"), url = require("url");
const root = process.env.M3_ROOT ? path.resolve(process.env.M3_ROOT) : path.join(__dirname, "..");
const APP = path.join(root, "app");
const C = require(path.join(APP, "mesh3d-core.js")); globalThis.SyokMesh3DCore = C;
const P = require(path.join(APP, "mesh3d-pro-core.js")); globalThis.SyokMesh3DPro = P;
const R = require(path.join(APP, "mesh3d-restyle.js"));
let n = 0; const failed = [];
const t = async (name, fn) => { try { await fn(); n++; console.log(" ✓", name); } catch (e) { console.error(" ✗", name); if (!process.env.M3_ALL) throw e; console.error("   ", e && e.message ? e.message : e); failed.push(name); } };
const near = (a, b, tol, msg) => assert.ok(Math.abs(a - b) <= tol, `${msg || ""} expected ${b} ±${tol}, got ${a}`);
const relNear = (a, b, pct, msg) => assert.ok(Math.abs(a - b) <= (Math.abs(b) * pct) / 100, `${msg || ""} expected ${b} ±${pct}%, got ${a} (${(((a - b) / b) * 100).toFixed(3)}%)`);
const same = (a, b) => Buffer.from(a.buffer, a.byteOffset, a.byteLength).equals(Buffer.from(b.buffer, b.byteOffset, b.byteLength));

// ---- measuring tools that do NOT use the code under test
const vol = (g) => { let v = 0; const p = g.pos, i = g.idx; for (let k = 0; k < i.length; k += 3) { const a = i[k] * 3, b = i[k + 1] * 3, c = i[k + 2] * 3; v += (p[a] * (p[b + 1] * p[c + 2] - p[b + 2] * p[c + 1]) - p[a + 1] * (p[b] * p[c + 2] - p[b + 2] * p[c]) + p[a + 2] * (p[b] * p[c + 1] - p[b + 1] * p[c])) / 6; } return v; };
/** Edge-manifold check: points within 1/1000 mm are one point; every edge must be used by exactly two triangles, once each way. Returns the counts. */
function edges(g) {
  const id = new Map(), at = (i) => { const k = [0, 1, 2].map((q) => Math.round(g.pos[i * 3 + q] * 1000)).join(","); if (!id.has(k)) id.set(k, id.size); return id.get(k); }, e = new Map(); let degenerate = 0;
  for (let k = 0; k < g.idx.length; k += 3) { const v = [at(g.idx[k]), at(g.idx[k + 1]), at(g.idx[k + 2])]; if (v[0] === v[1] || v[1] === v[2] || v[0] === v[2]) { degenerate++; continue; } for (let q = 0; q < 3; q++) { const a = v[q], b = v[(q + 1) % 3], key = Math.min(a, b) + ":" + Math.max(a, b), s = e.get(key) || [0, 0]; s[a < b ? 0 : 1]++; e.set(key, s); } }
  let open = 0, over = 0, sameWay = 0; for (const s of e.values()) { if (s[0] + s[1] === 1) open++; else if (s[0] + s[1] > 2) over++; else if (s[0] !== 1) sameWay++; }
  return { open, over, sameWay, degenerate, edges: e.size, points: id.size };
}
const solidOk = (g, label) => { const k = edges(g); assert.deepStrictEqual([k.open, k.over, k.sameWay, k.degenerate], [0, 0, 0, 0], (label || "") + " edges " + JSON.stringify(k)); assert.ok(vol(g) > 0, (label || "") + " volume positive (faces outward)"); return k; };
const bbox = (g) => { const mn = [Infinity, Infinity, Infinity], mx = [-Infinity, -Infinity, -Infinity]; for (let i = 0; i < g.pos.length; i += 3) for (let k = 0; k < 3; k++) { mn[k] = Math.min(mn[k], g.pos[i + k]); mx[k] = Math.max(mx[k], g.pos[i + k]); } return { mn, mx, size: [0, 1, 2].map((k) => mx[k] - mn[k]) }; };
const moved = (g, x, y, z) => { const p = new Float32Array(g.pos); for (let i = 0; i < p.length; i += 3) { p[i] += x; p[i + 1] += y; p[i + 2] += z; } return { pos: p, idx: g.idx }; };
const rotY = (g, deg) => { const p = new Float32Array(g.pos), c = Math.cos((deg * Math.PI) / 180), s = Math.sin((deg * Math.PI) / 180); for (let i = 0; i < p.length; i += 3) { const x = p[i], z = p[i + 2]; p[i] = x * c + z * s; p[i + 2] = -x * s + z * c; } return { pos: p, idx: g.idx }; };
const partOf = (name, g) => C.newPart(name, g.pos, g.idx);
const studVol = (r, h, seg = 16) => 0.5 * seg * r * r * Math.sin((2 * Math.PI) / seg) * h;
/** Connected pieces of a mesh (triangles joined through shared points, points within 1/1000 mm = one point): returns the list of vertex arrays per piece. */
function pieces(g) {
  const id = new Map(), at = (i) => { const k = [0, 1, 2].map((q) => Math.round(g.pos[i * 3 + q] * 1000)).join(","); if (!id.has(k)) id.set(k, id.size); return id.get(k); }, par = [];
  const find = (x) => { while (par[x] !== x) { par[x] = par[par[x]]; x = par[x]; } return x; };
  const tv = []; for (let k = 0; k < g.idx.length; k += 3) { const v = [at(g.idx[k]), at(g.idx[k + 1]), at(g.idx[k + 2])]; tv.push(v); for (const x of v) if (par[x] === undefined) par[x] = x; }
  for (const v of tv) { par[find(v[0])] = find(v[1]); par[find(v[1])] = find(v[2]); }
  const out = new Map(); for (let i = 0; i < g.pos.length / 3; i++) { const r = find(at(i)); if (!out.has(r)) out.set(r, []); out.get(r).push([g.pos[i * 3], g.pos[i * 3 + 1], g.pos[i * 3 + 2]]); } return [...out.values()];
}
const textOnly = (re, src) => re.test(src);

(async () => {
  const mod = await import(url.pathToFileURL(path.join(APP, "vendor", "manifold", "manifold.js")).href), wasm = await mod.default(); wasm.setup(); P.setEngine(wasm);
  const box = (x, y, z, name) => partOf(name || "block", C.boxGeom(x, y, z)), ball = (r, seg, name) => partOf(name || "ball", C.sphereGeom(r, seg || 48)), cylp = (r, h, name) => partOf(name || "rod", C.cylinderGeom(r, r, h, 64));
  const lshape = () => { const a = P.shift(C.boxGeom(60, 20, 20), 0, 0, 0), b = P.shift(C.boxGeom(20, 20, 40), -20, 0, 10); return { part: partOf("elbow", P.csg(a, b, "union")), inL: (x, y, z, e) => { e = e || 0; return (Math.abs(x) <= 30 + e && Math.abs(y) <= 10 + e && Math.abs(z) <= 10 + e) || (Math.abs(x + 20) <= 10 + e && Math.abs(y) <= 10 + e && z >= -10 - e && z <= 30 + e); } }; };
  const V = (part, o) => R.restyle(part, Object.assign({ style: "voxels", cellMm: 2 }, o));
  const brand = new RegExp("le" + "go", "i"), brand2 = new RegExp("du" + "plo|mega ?blo|mine" + "craft", "i");

  // ------------------------------------------------------------------ wiring, licence, wording
  await t("wiring: mesh3d.js lists mesh3d-restyle.js once, after mesh3d-printcost.js and mesh3d-pro-core.js / mesh3d-ext.js and before mesh3d-pro.js; README has a bullet", () => {
    const m = fs.readFileSync(path.join(APP, "mesh3d.js"), "utf8"), i = (f) => m.indexOf('"' + f + '"');
    assert.strictEqual(m.split("mesh3d-restyle.js").length, 2, "listed once"); assert.ok(i("mesh3d-pro-core.js") < i("mesh3d-ext.js") && i("mesh3d-ext.js") < i("mesh3d-restyle.js") && i("mesh3d-printcost.js") < i("mesh3d-restyle.js") && i("mesh3d-restyle.js") < i("mesh3d-pro.js"), "order");
    const readme = fs.readFileSync(path.join(root, "README.md"), "utf8"); assert.ok(/app\/mesh3d-restyle\.js/.test(readme) && /Restyle/.test(readme), "README bullet");
  });
  await t("the file carries its licence header (written for this studio, MIT, clean-room), makes no network call, holds no key, names no person or place, and uses no trademark (the word is “Blocks”)", () => {
    const src = fs.readFileSync(path.join(APP, "mesh3d-restyle.js"), "utf8"); assert.ok(/Written for this studio, MIT licence/.test(src) && /Clean-room/.test(src), "licence header");
    for (const bad of [/\bfetch\s*\(/, /XMLHttpRequest/, /WebSocket/, /sendBeacon/, /\bimport\s*\(/, /https?:\/\//, /api[_-]?key/i, /\bsk-[A-Za-z0-9]/, /localStorage/, /innerHTML/, /Kuala|Malaysia|Lau Chuin|Jim Lau|hosehmanagement|@/i]) assert.ok(!textOnly(bad, src), "forbidden: " + bad);
    const readme = fs.readFileSync(path.join(root, "README.md"), "utf8").split("\n").filter((l) => /mesh3d-restyle/.test(l)).join("\n"), me = fs.readFileSync(__filename, "utf8").split("\n").filter((l) => !/const brand/.test(l)).join("\n");
    for (const [what, text] of [["module", src], ["README bullet", readme], ["this test", me]]) { assert.ok(!brand.test(text), "no trademark in the " + what); assert.ok(!brand2.test(text), "no brand name in the " + what); }
  });
  await t("the op is registered and marked INTERNAL (the menu item is checked for real in Part 2)", () => { assert.ok(C.OPS.restyle_apply && /INTERNAL/.test(C.OPS.restyle_apply.doc)); assert.strictEqual(R.OP, "restyle_apply"); });

  // ------------------------------------------------------------------ voxels: analytic volumes
  await t("voxel box 40 × 30 × 20 mm with 2 mm cubes (the box lies on the grid): volume is EXACTLY the box's 24,000 mm³ (1e-6), size exact, 2,600 triangles (2 × the 1,300 grid faces on its surface), watertight by the edge check written here, every point on the grid", () => {
    const r = V(box(40, 30, 20)); assert.ok(r.stats.ok && r.stats.watertight); relNear(vol(r), 24000, 1e-6); relNear(r.stats.volumeMm3, 24000, 1e-6);
    const b = bbox(r); for (let k = 0; k < 3; k++) near(b.size[k], [40, 30, 20][k], 1e-4); assert.strictEqual(r.idx.length / 3, 2 * 2 * (20 * 15 + 20 * 10 + 15 * 10)); assert.strictEqual(r.stats.triangles, 2600); solidOk(r, "box");
    for (let i = 0; i < r.pos.length; i += 3) for (let k = 0; k < 3; k++) { const q = (r.pos[i + k] - [-20, -15, -10][k]) / 2; near(q, Math.round(q), 1e-4, "on the 2 mm grid"); }
    near(r.stats.volumeDiffPct, 0, 1e-5);
  });
  await t("voxel sphere r = 20 mm against the ANALYTIC 4/3·π·r³ = 33,510 mm³: 2 mm cubes within 3 %, 1 mm cubes within 1.5 %; finer cubes are closer; both watertight", () => {
    const want = (4 / 3) * Math.PI * 20 ** 3, a = V(ball(20, 64), { cellMm: 2 }), b = V(ball(20, 64), { cellMm: 1 });
    relNear(a.stats.volumeMm3, want, 3, "2 mm"); relNear(b.stats.volumeMm3, want, 1.5, "1 mm"); assert.ok(Math.abs(b.stats.volumeMm3 - want) < Math.abs(a.stats.volumeMm3 - want), "finer = closer"); solidOk(a, "sphere 2"); solidOk(b, "sphere 1"); assert.ok(a.stats.watertight && b.stats.watertight);
    for (const r of [a, b]) { const bb = bbox(r); for (let k = 0; k < 3; k++) assert.ok(bb.size[k] >= 40 - 2.001 && bb.size[k] <= 40 + 2.001, "size within one cube of 40: " + bb.size[k]); }
  });
  await t("voxel cylinder r = 10, h = 30 against π·r²·h = 9,425 mm³ (1 mm cubes, within 2 %); a part far from the origin and a part turned by 30° give the same kind of answer (within 3 %) and stay watertight", () => {
    const want = Math.PI * 100 * 30, base = cylp(10, 30); relNear(V(base, { cellMm: 1 }).stats.volumeMm3, want, 2);
    const far = partOf("far", moved(C.cylinderGeom(10, 10, 30, 64), 1234.5, -987.25, 333.5)), rf = V(far, { cellMm: 1 }); relNear(rf.stats.volumeMm3, want, 2, "far from the origin"); solidOk(rf, "far");
    const turned = partOf("turned", rotY(C.boxGeom(40, 20, 20), 30)), rt = V(turned, { cellMm: 1 }); relNear(rt.stats.volumeMm3, 16000, 3, "turned box"); solidOk(rt, "turned");
  });
  await t("voxels follow a hollow shape too: a tube (outer r 12, inner r 8, h 20, made by a real cut) has the analytic volume π(12² − 8²)·20 = 5,027 mm³ within 3 % at 1 mm, with its hole open and the surface closed", () => {
    const tube = partOf("tube", P.csg(C.cylinderGeom(12, 12, 20, 64), C.cylinderGeom(8, 8, 30, 64), "subtract")), r = V(tube, { cellMm: 1 }); relNear(r.stats.volumeMm3, Math.PI * (144 - 64) * 20, 3); solidOk(r, "tube");
    assert.ok(r.stats.boxMm[0] >= 24 - 0.01 && r.stats.boxMm[0] <= 26.01); const k = edges(r); assert.strictEqual(k.open, 0);
  });
  await t("an inside-out closed part (every triangle turned over) gives exactly the same voxels as the right-way-out part", () => {
    const g = C.boxGeom(20, 20, 20), flipped = { pos: g.pos, idx: Uint32Array.from(g.idx, (v, i) => g.idx[i - (i % 3) + ((2 - (i % 3)))]) };
    const a = V(box(20, 20, 20), { cellMm: 2 }), b = V(partOf("flip", flipped), { cellMm: 2 }); assert.ok(same(a.pos, b.pos) && same(a.idx, b.idx), "same result"); relNear(b.stats.volumeMm3, 8000, 1e-6);
  });

  // ------------------------------------------------------------------ voxels: the surface is one clean manifold
  await t("pinched cubes: a part whose cubes touch only along an edge is found (raw grid has such edges, counted here), the repair fills them, and the result has NO edge shared by four faces; the repair is reported in plain words", () => {
    // two boxes touching only along one edge after snapping: search offsets until the RAW grid has a diagonal pair (so this test cannot pass without the repair doing something)
    const pinchEdges = (grid) => { const [Nx, Ny, Nz] = grid.N, c = (i, j, k) => grid.cells[(k * Ny + j) * Nx + i]; let count = 0; for (let k = 0; k < Nz - 1; k++) for (let j = 0; j < Ny - 1; j++) for (let i = 0; i < Nx - 1; i++) { const q = [c(i, j, k), c(i + 1, j, k), c(i, j + 1, k), c(i + 1, j + 1, k)]; if ((q[0] && q[3] && !q[1] && !q[2]) || (q[1] && q[2] && !q[0] && !q[3])) count++; } return count; }; // around the z-edges only: enough to prove it
    let found = null;
    for (let off = 0; off < 8 && !found; off++) {
      const a = P.shift(C.boxGeom(10, 10, 10), 0, 0, 0), b = P.shift(C.boxGeom(10, 10, 10), 10 + off * 0.25, 10 + off * 0.25, 0), g = P.merge([a, b]), part = partOf("pair" + off, g);
      const raw = R.voxelGrid(part, { style: "voxels", cellMm: 2 }, false), pinches = pinchEdges(raw); if (pinches > 0) found = { part, pinches };
    }
    assert.ok(found, "a pinched configuration exists in the search (otherwise this test proves nothing)");
    const fixed = R.voxelGrid(found.part, { style: "voxels", cellMm: 2 }, true); assert.strictEqual(pinchEdges(fixed), 0, "no diagonal pair is left"); assert.ok(fixed.fixed > 0);
    const m = R.voxelMesh(fixed, {}); solidOk(m, "pinch repaired"); const raw = R.voxelMesh(R.voxelGrid(found.part, { style: "voxels", cellMm: 2 }, false), {}); assert.ok(edges(raw).over > 0, "unrepaired, an edge IS shared by four faces (the repair is needed)");
  });
  await t("a part the tool cannot even take (two shells touching along an edge, so the PART itself has an edge shared by four faces) is refused with the reason in plain words", () => {
    const g = P.merge([P.shift(C.boxGeom(10, 10, 10), 0, 0, 0), P.shift(C.boxGeom(10, 10, 10), 10, 10, 0)]); assert.throws(() => V(partOf("touch", g)), /not watertight .*edges shared by more than two triangles/);
  });
  await t("watertight and outward for many shapes and sizes: box, L-shape, ball, rod at four cube sizes each (edge check written here, positive volume, no point left unused or doubled)", () => {
    const shapes = [box(37, 23, 11), lshape().part, ball(15, 32), cylp(8, 25)];
    for (const p of shapes) for (const cell of [1.5, 2, 3, 4.5]) { const r = V(p, { cellMm: cell }); assert.ok(r.stats.watertight, p.name + " " + cell); const k = solidOk(r, p.name + " " + cell); assert.strictEqual(k.points, r.pos.length / 3, "no point doubled or unused (" + p.name + " " + cell + ")"); }
  });
  await t("the size is one cube bigger at most: a 41 mm box with 2 mm cubes becomes 42 mm (21 cubes), never smaller than the part; the estimated triangle count (from the surface area, before any work) is within 12 % of the real count", () => {
    const r = V(box(41, 30, 20), { cellMm: 2 }); near(r.stats.boxMm[0], 42, 1e-3); near(r.stats.boxMm[1], 30, 1e-3); assert.ok(r.stats.boxMm[0] >= 41);
    for (const [p, cell] of [[ball(20, 48), 2], [cylp(10, 30), 1.5], [lshape().part, 2]]) { const rr = V(p, { cellMm: cell }), est = R.estimateTriangles(p, { style: "voxels", cellMm: cell }); relNear(est, rr.stats.triangles, 12, p.name + " estimate"); }
  });

  // ------------------------------------------------------------------ blocks
  await t("blocks on a 40 × 30 × 20 box with 5 × 5 × 5 mm bricks: 8 × 6 × 4 bricks; a stud on every top brick (8 × 4 = 32 on the +y face, found independently), volume = box + 32 studs (analytic polygon cylinder), triangles = 2 × 208 faces + 32 × 66, watertight", () => {
    const r = R.restyle(box(40, 30, 20), { style: "blocks", cellMm: 5, heightMm: 5, studs: true }), sr = 1.5, sh = 1.25;
    assert.strictEqual(r.stats.studs, 32); near(vol(r), 24000 + 32 * studVol(sr, sh), 1e-2); assert.strictEqual(r.stats.triangles, 2 * 208 + 32 * 66); solidOk(r, "blocks"); const b = bbox(r); near(b.size[1], 30 + sh, 1e-4); near(b.size[0], 40, 1e-4); near(b.size[2], 20, 1e-4);
    // independent: points at the top of the studs lie exactly 1.25 above the box top; the ring points sit at radius 1.5 around a brick middle
    const top = b.mx[1]; const ring = []; for (let i = 0; i < r.pos.length; i += 3) if (Math.abs(r.pos[i + 1] - top) < 1e-4) ring.push([r.pos[i], r.pos[i + 2]]);
    let centres = 0; for (const p of ring) { const cx = -20 + (Math.floor((p[0] + 20) / 5) + 0.5) * 5, cz = -10 + (Math.floor((p[1] + 10) / 5) + 0.5) * 5, d = Math.hypot(p[0] - cx, p[1] - cz); if (d < 1e-4) centres++; else near(d, sr, 1e-4, "stud ring radius"); } assert.strictEqual(centres, 32, "one stud centre per top brick");
  });
  await t("blocks without studs are plain bricks: volume exactly the box's 24,000 mm³ and 2 × 208 triangles; bricks of different width and height (6 × 4 × 6) follow the stated sizes", () => {
    const a = R.restyle(box(40, 30, 20), { style: "blocks", cellMm: 5, heightMm: 5, studs: false }); relNear(vol(a), 24000, 1e-6); assert.strictEqual(a.stats.triangles, 416); assert.strictEqual(a.stats.studs, 0); solidOk(a, "plain bricks");
    const b = R.restyle(box(36, 24, 24), { style: "blocks", cellMm: 6, heightMm: 4, studs: false }); relNear(vol(b), 36 * 24 * 24, 1e-6); near(b.stats.boxMm[1], 24, 1e-4); assert.deepStrictEqual(b.stats.grid.map((v, i) => v - 4), [6, 6, 4]);
  });
  await t("blocks with a step (a 40 × 10 × 20 slab with a 20 × 20 × 20 block on one end): studs only on bricks with nothing above them — 16 on the slab's free part + 16 on the block — volume and triangle count match the analytic formula; the slab studs sit lower than the block studs", () => {
    const slab = P.shift(C.boxGeom(40, 10, 20), 0, -10, 0), blk = P.shift(C.boxGeom(20, 20, 20), -10, 5, 0), step = partOf("step", P.csg(slab, blk, "union")); // slab y −15..−5, block y −5..15
    const r = R.restyle(step, { style: "blocks", cellMm: 5, heightMm: 5, studs: true }), baseVol = 40 * 10 * 20 + 20 * 20 * 20; assert.strictEqual(r.stats.studs, 32); near(vol(r), baseVol + 32 * studVol(1.5, 1.25), 1e-2); solidOk(r, "step");
    const ys = new Map(); for (let i = 0; i < r.pos.length; i += 3) { const y = Math.round(r.pos[i + 1] * 1000) / 1000; ys.set(y, (ys.get(y) || 0) + 1); } const capY = [...ys.keys()].filter((y) => Math.abs(y - (15 + 1.25)) < 1e-3 || Math.abs(y - (-5 + 1.25)) < 1e-3); assert.strictEqual(capY.length, 2, "stud caps at two heights: " + [...ys.keys()].join(","));
  });

  // ------------------------------------------------------------------ Voronoi
  const seeds = (r) => r.stats.points;
  /** Every piece belongs to ONE seed (all its points have the same nearest seed) and lies at least gap/2 inside that seed's Voronoi region. Returns the min margin (mm). */
  const regionMargin = (r, gap) => {
    const pts = seeds(r); let worst = Infinity;
    for (const pc of pieces(r)) {
      let owner = -1; for (const v of pc) { let bi = -1, bd = Infinity; for (let i = 0; i < pts.length; i++) { const d = Math.hypot(v[0] - pts[i][0], v[1] - pts[i][1], v[2] - pts[i][2]); if (d < bd) { bd = d; bi = i; } } if (owner < 0) owner = bi; else assert.strictEqual(bi, owner, "all points of one piece have the same nearest seed"); }
      const pi = pts[owner]; for (const v of pc) for (let j = 0; j < pts.length; j++) { if (j === owner) continue; const pj = pts[j], L = Math.hypot(pj[0] - pi[0], pj[1] - pi[1], pj[2] - pi[2]), u = [(pj[0] - pi[0]) / L, (pj[1] - pi[1]) / L, (pj[2] - pi[2]) / L], m = [(pi[0] + pj[0]) / 2, (pi[1] + pj[1]) / 2, (pi[2] + pj[2]) / 2], dist = (m[0] - v[0]) * u[0] + (m[1] - v[1]) * u[1] + (m[2] - v[2]) * u[2]; worst = Math.min(worst, dist); }
    }
    return worst;
  };
  await t("Voronoi in a 20 × 20 × 20 box (24 cells, gap 0.6): every point lies inside the box within 1e-6, every cell piece stays at least gap/2 inside its own seed's region (so no two cells overlap and neighbours are at least the gap apart), total volume is less than the box and more than 40 % of it, watertight, cells made = pieces", () => {
    const r = R.restyle(box(20, 20, 20), { style: "voronoi", cells: 24, gapMm: 0.6, seed: 4242 }); assert.ok(r.stats.ok && r.stats.watertight); solidOk(r, "voronoi box");
    for (let i = 0; i < r.pos.length; i++) assert.ok(Math.abs(r.pos[i]) <= 10 + 1e-6, "inside the box: " + r.pos[i]); const v = vol(r); assert.ok(v < 8000 && v > 3200, "volume " + v);
    const margin = regionMargin(r, 0.6); assert.ok(margin >= 0.3 - 1e-5, "margin to every bisector ≥ gap/2: " + margin); assert.ok(pieces(r).length >= r.stats.cellsMade, "at least one piece per cell"); assert.strictEqual(r.stats.cellsMade + r.stats.dropped, r.stats.points.length);
    const pts = seeds(r); for (const p of pts) for (let k = 0; k < 3; k++) assert.ok(p[k] >= -10 && p[k] <= 10, "seed inside the box");
  });
  await t("Voronoi in a ball (r = 15, 30 cells): every point is inside the ball's circumscribed radius (+1e-6, the largest radius any point of the faceted ball has), cells stay apart by the gap, the cells' volume is below the ball's", () => {
    const part = ball(15, 32); let rmax = 0; for (let i = 0; i < part.pos.length; i += 3) rmax = Math.max(rmax, Math.hypot(part.pos[i], part.pos[i + 1], part.pos[i + 2]));
    const r = R.restyle(part, { style: "voronoi", cells: 30, gapMm: 0.8, seed: 99 }); solidOk(r, "voronoi ball"); for (let i = 0; i < r.pos.length; i += 3) assert.ok(Math.hypot(r.pos[i], r.pos[i + 1], r.pos[i + 2]) <= rmax + 1e-6, "inside");
    assert.ok(vol(r) < Math.abs(vol(part)) && vol(r) > 0.3 * Math.abs(vol(part))); assert.ok(regionMargin(r, 0.8) >= 0.4 - 1e-5);
  });
  await t("Voronoi in an L-shape (not convex): every point lies inside the union of the two boxes within 1e-6; cells stay apart; watertight", () => {
    const L = lshape(), r = R.restyle(L.part, { style: "voronoi", cells: 26, gapMm: 0.5, seed: 7 }); solidOk(r, "voronoi L"); const e = 1e-6;
    for (let i = 0; i < r.pos.length; i += 3) assert.ok(L.inL(r.pos[i], r.pos[i + 1], r.pos[i + 2], e), "inside the L within 1e-6: " + [r.pos[i], r.pos[i + 1], r.pos[i + 2]]);
    assert.ok(regionMargin(r, 0.5) >= 0.25 - 1e-5);
  });
  await t("same seed = byte-identical points, triangles and seeds; another seed gives a different shape and different seeds; the seed is returned so it can be shown; 5 seeds in a row give 5 different shapes", () => {
    const o = { style: "voronoi", cells: 18, gapMm: 0.6, seed: 31337 }, a = R.restyle(box(20, 16, 12), o), b = R.restyle(box(20, 16, 12), o), c = R.restyle(box(20, 16, 12), Object.assign({}, o, { seed: 31338 }));
    assert.ok(same(a.pos, b.pos) && same(a.idx, b.idx), "byte-identical"); assert.deepStrictEqual(a.stats.points, b.stats.points); assert.ok(!same(a.pos, c.pos), "other seed, other shape"); assert.notDeepStrictEqual(a.stats.points, c.stats.points); assert.strictEqual(a.stats.seed, 31337);
    const hashes = new Set(); for (let s = 1; s <= 5; s++) hashes.add(Buffer.from(R.restyle(box(20, 16, 12), Object.assign({}, o, { seed: s })).pos.buffer).toString("base64").slice(0, 600)); assert.strictEqual(hashes.size, 5);
    const A = R.restyle(box(20, 16, 12), Object.assign({}, o, { seed: 0 })); assert.ok(A.stats.watertight, "seed 0 is allowed"); const B = R.restyle(box(20, 16, 12), Object.assign({}, o, { seed: 4294967295 })); assert.ok(B.stats.watertight, "the biggest seed is allowed");
  });
  await t("a bigger gap leaves less material (same seed): the cells' volume goes down as the gap goes up, by about gap × (shared cell wall area); cells never overlap at any gap tried", () => {
    const vols = [0.2, 0.6, 1.5, 3].map((gap) => { const r = R.restyle(box(24, 24, 24), { style: "voronoi", cells: 20, gapMm: gap, seed: 5 }); assert.ok(regionMargin(r, gap) >= gap / 2 - 1e-5, "gap " + gap); solidOk(r, "gap " + gap); return vol(r); });
    for (let i = 1; i < vols.length; i++) assert.ok(vols[i] < vols[i - 1], "volume falls as the gap grows: " + vols.join(", "));
  });
  await t("Voronoi cells do not overlap: the pieces are also disjoint when checked with the cutting engine itself (the intersection of every pair of pieces has no volume)", () => {
    const r = R.restyle(box(18, 18, 18), { style: "voronoi", cells: 12, gapMm: 0.5, seed: 21 }), pcs = pieces(r); assert.ok(pcs.length >= 8);
    const geoms = []; { const g = { pos: r.pos, idx: r.idx }, tv = new Map(); const id = new Map(), at = (i) => { const k = [0, 1, 2].map((q) => Math.round(g.pos[i * 3 + q] * 1000)).join(","); if (!id.has(k)) id.set(k, id.size); return id.get(k); }, par = []; const find = (x) => { while (par[x] !== x) { par[x] = par[par[x]]; x = par[x]; } return x; };
      for (let k = 0; k < g.idx.length; k += 3) { const v = [at(g.idx[k]), at(g.idx[k + 1]), at(g.idx[k + 2])]; for (const x of v) if (par[x] === undefined) par[x] = x; par[find(v[0])] = find(v[1]); par[find(v[1])] = find(v[2]); }
      for (let k = 0; k < g.idx.length; k += 3) { const rt = find(at(g.idx[k])); if (!tv.has(rt)) tv.set(rt, []); tv.get(rt).push(k); }
      for (const ks of tv.values()) { const pos = [], idx = [], mp = new Map(); for (const k of ks) for (let q = 0; q < 3; q++) { const o = g.idx[k + q]; if (!mp.has(o)) { mp.set(o, pos.length / 3); pos.push(g.pos[o * 3], g.pos[o * 3 + 1], g.pos[o * 3 + 2]); } idx.push(mp.get(o)); } geoms.push({ pos: Float32Array.from(pos), idx: Uint32Array.from(idx) }); } }
    let checked = 0; for (let i = 0; i < geoms.length; i++) for (let j = i + 1; j < geoms.length; j++) { const x = P.csg(geoms[i], geoms[j], "intersect"); assert.ok(!x.idx.length || Math.abs(vol(x)) < 1e-6, "pieces " + i + " and " + j + " overlap by " + vol(x)); checked++; } assert.ok(checked >= 28, "pairs checked: " + checked);
  });
  await t("Voronoi time and size: 200 cells (the biggest allowed) on a 4,600-triangle ball finish, stay under the triangle limit, and are watertight", () => {
    const t0 = Date.now(), r = R.restyle(ball(20, 48), { style: "voronoi", cells: 200, gapMm: 0.5, seed: 3 }); const ms = Date.now() - t0; console.log("    200 cells → " + r.stats.triangles + " triangles, " + r.stats.cellsMade + " cells in " + ms + " ms"); assert.ok(r.stats.triangles <= 200000 && r.stats.watertight && ms < 60000); solidOk(r, "200 cells");
  });

  // ------------------------------------------------------------------ limits: refused in plain words BEFORE heavy work
  await t("limits first: a grid of more than 2,000,000 cubes (0.2 mm cubes on a 40 mm box = 8 million) is refused in under 150 ms with a suggested size, without touching the triangles; hostile sizes (1e-9, 1e9, NaN) never crash", () => {
    const p = box(40, 40, 40), t0 = Date.now(); assert.throws(() => V(p, { cellMm: 0.2 }), /would need [\d,]+ cubes \(the limit is 2,000,000\)\. Use a cube size of about [\d.]+ mm or more/); assert.ok(Date.now() - t0 < 150, "took " + (Date.now() - t0));
    const big = R.planGrid({ size: [100, 100, 100] }, 1, 1, 1); assert.ok(big.total <= 2000000); assert.throws(() => R.planGrid({ size: [1e6, 1e6, 1e6] }, 1, 1, 1), /would need/); assert.throws(() => R.planGrid({ size: [200, 200, 200] }, 1, 1, 1), /would need/);
    for (const bad of [1e-9, 1e9, NaN, Infinity, -1, 0]) assert.throws(() => V(p, { cellMm: bad }), /Cube size must be between 0\.2 and 100 mm|not a number/);
  });
  await t("limits first: a comb of 40 thin fins (many triangles on the surface, small grid) is refused by the triangle ESTIMATE with the number in plain words, before the heavy sampling starts; with 3 mm cubes the same comb is accepted", () => {
    const fins = []; for (let i = 0; i < 40; i++) fins.push(P.shift(C.boxGeom(1, 50, 50), -50 + i * 2.5, 0, 0)); const comb = partOf("comb", P.merge(fins));
    const est = R.estimateTriangles(comb, { style: "voxels", cellMm: 1 }); assert.ok(est > 220000, "estimate " + est); const t0 = Date.now();
    assert.throws(() => V(comb, { cellMm: 1 }), (e) => /would make roughly [\d,]+ triangles; the limit is 200,000\. Use a bigger cube size/.test(e.message)); assert.ok(Date.now() - t0 < 2000, "refused fast: " + (Date.now() - t0));
    const ok = V(comb, { cellMm: 3 }); assert.ok(ok.stats.triangles <= 200000); solidOk(ok, "comb at 3 mm");
  });
  await t("limits: blocks with studs on a big part are refused for too many triangles (stud triangles are counted), switching the studs off makes it fit; Voronoi refuses 201 cells, 1 cell, a gap outside 0.2–10 mm, a seed that is not a whole number, a part over 30,000 triangles", () => {
    const b = ball(60, 96); assert.throws(() => R.restyle(b, { style: "blocks", cellMm: 1.8, heightMm: 1.8, studs: true }), /would make (roughly )?[\d,]+ triangles; the limit is 200,000\..*switch the studs off/); const plain = R.restyle(b, { style: "blocks", cellMm: 1.8, heightMm: 1.8, studs: false }); assert.ok(plain.stats.triangles <= 200000);
    for (const [o, re] of [[{ cells: 201 }, /whole number from 2 to 200/], [{ cells: 1 }, /whole number from 2 to 200/], [{ cells: 2.5 }, /whole number/], [{ gapMm: 0.1 }, /gap between cells must be between 0\.2 and 10 mm/], [{ gapMm: 11 }, /between 0\.2 and 10/], [{ seed: 1.5 }, /whole number from 0 to 4,294,967,295/], [{ seed: -1 }, /whole number from 0/], [{ seed: 4294967296 }, /whole number from 0/], [{ seed: "7" }, /whole number from 0/]]) assert.throws(() => R.restyle(box(20, 20, 20), Object.assign({ style: "voronoi", cells: 10, gapMm: 0.6, seed: 1 }, o)), re);
    const many = ball(20, 200); assert.ok(many.idx.length / 3 > 30000); assert.throws(() => R.restyle(many, { style: "voronoi", cells: 10 }), /triangles; for this style the limit is 30,000\. Use “Reduce triangles” first/);
  });
  await t("garbage settings are refused in plain words (never a crash, never a non-Error): wrong style, strings, objects, null, booleans where numbers go, NaN, a keep flag that is not true/false", () => {
    for (const o of [{ style: "bricks" }, { style: 3 }, { style: null }, { style: "voxels", cellMm: "2" }, { style: "voxels", cellMm: {} }, { style: "voxels", cellMm: null }, { style: "blocks", cellMm: 4, heightMm: NaN }, { style: "blocks", cellMm: 4, heightMm: 2, studs: "yes" }, { style: "voxels", keep: "yes" }, { style: "voronoi", cells: "30" }, { style: "voronoi", cells: NaN }, { style: "voronoi", gapMm: [] }]) {
      let e = null; try { R.restyle(box(10, 10, 10), o); } catch (x) { e = x; } assert.ok(e instanceof Error && e.message.length > 10 && !/undefined|\[object/.test(e.message), JSON.stringify(o) + " → " + (e && e.message));
    }
    assert.strictEqual(R.settingsProblem({ style: "voxels", cellMm: 2 }), null); assert.strictEqual(R.settingsProblem({}), null); assert.ok(R.settingsProblem(null) === null);
  });

  // ------------------------------------------------------------------ hostile parts
  await t("hostile parts are refused in plain words and nothing else is touched: no points, a NaN point, an Infinity point, a triangle with a missing point, too few triangles, a part with a hole (open edge), a flat part, paint strokes, a part a thousand kilometres wide", () => {
    const ok = C.boxGeom(10, 10, 10), P0 = (pos, idx, extra) => Object.assign(C.newPart("h", pos, idx), extra || {}), say = (part, re, label) => assert.throws(() => V(part), re, label);
    say(P0(new Float32Array(0), new Uint32Array(0)), /no surface/, "empty"); const nan = Float32Array.from(ok.pos); nan[4] = NaN; say(P0(nan, ok.idx), /invalid point/, "NaN"); const inf = Float32Array.from(ok.pos); inf[4] = Infinity; say(P0(inf, ok.idx), /invalid point/, "Infinity");
    const bi = Uint32Array.from(ok.idx); bi[3] = 9999; say(P0(ok.pos, bi), /does not exist/, "bad index"); say(P0(ok.pos, ok.idx.slice(0, 9)), /too few triangles/, "3 triangles");
    say(P0(ok.pos, ok.idx.slice(3)), /not watertight .*open edges/, "a triangle missing"); const flat = new Float32Array([0, 0, 0, 1, 0, 0, 1, 1, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, 1, 1, 0, 0, 1, 0]); say(P0(flat, Uint32Array.from([0, 1, 2, 0, 2, 3, 4, 6, 5, 4, 7, 6])), /flat|no thickness/, "flat");
    say(P0(ok.pos, ok.idx, { paint: { chunks: [{}] } }), /paint strokes/, "paint"); const huge = P0(Float32Array.from(ok.pos, (v) => v * 1e12), ok.idx); say(huge, /kilometre/, "huge");
    const t0 = Date.now(); say(huge, /kilometre/); assert.ok(Date.now() - t0 < 100); const wrongWay = Uint32Array.from(ok.idx); { const q = wrongWay[0]; wrongWay[0] = wrongWay[1]; wrongWay[1] = q; } say(P0(ok.pos, wrongWay), /not watertight/, "one face turned over");
    const tiny = P0(Float32Array.from(ok.pos, (v) => v * 1e-4), ok.idx); let e = null; try { V(tiny, { cellMm: 2 }); } catch (x) { e = x; } assert.ok(e === null || (e instanceof Error && /cube|part is smaller|filled/.test(e.message)), "a part far smaller than one cube: " + (e && e.message));
    assert.strictEqual(R.refusePart(partOf("fine", ok), "voxels"), null); assert.ok(R.refusePart(null, "voxels"));
  });
  await t("voronoi without the cutting engine says so in plain words; the part and the module state are untouched", () => {
    P.setEngine(null); try { assert.throws(() => R.restyle(box(10, 10, 10), { style: "voronoi", cells: 5 }), /cutting engine is not ready yet/); } finally { P.setEngine(wasm); }
    assert.ok(R.restyle(box(10, 10, 10), { style: "voronoi", cells: 5, seed: 2 }).stats.watertight);
  });
  await t("the part is never changed by restyle (points and triangles identical before and after) for all three styles", () => {
    for (const o of [{ style: "voxels", cellMm: 2 }, { style: "blocks", cellMm: 3, heightMm: 3 }, { style: "voronoi", cells: 8, seed: 3 }]) { const p = ball(10, 24), pos0 = Float32Array.from(p.pos), idx0 = Uint32Array.from(p.idx); R.restyle(p, o); assert.ok(same(p.pos, pos0) && same(p.idx, idx0), o.style); }
  });

  // ------------------------------------------------------------------ the op: one data-carrying undoable step
  const baseModel = () => { const m = { parts: [partOf("base plate", C.boxGeom(80, 4, 80)), partOf("ball", C.sphereGeom(12, 32))] }; m.parts[1].color = [0.2, 0.5, 0.9]; m.parts[1].metal = 0.7; m.parts[1].rough = 0.3; return m; };
  const mkOp = (model, over, o) => { const part = model.parts[1], r = R.restyle(part, o || { style: "voxels", cellMm: 2 }); return Object.assign(R.encodeOp(part, r, "ball (voxels)", true, { x: 40, y: 0, z: 0 }), over || {}); };
  await t("op restyle_apply (keep): adds exactly ONE part with the finished geometry moved by x, y, z; the original and the other part and the input model are untouched; the new part is a closed solid with the original's colour and material; validateOps accepts", () => {
    const model = baseModel(), op = mkOp(model), r = R.restyle(model.parts[1], { style: "voxels", cellMm: 2 }), before = model.parts.map((p) => Float32Array.from(p.pos));
    assert.deepStrictEqual(C.validateOps([op], model), []); const out = C.applyOp(model, op); assert.strictEqual(out.parts.length, 3); assert.strictEqual(out.parts[2].name, "ball (voxels)"); assert.strictEqual(model.parts.length, 2, "input untouched"); assert.ok(same(model.parts[1].pos, before[1]) && same(out.parts[1].pos, before[1]), "the original is kept");
    const p = out.parts[2]; assert.ok(same(p.idx, r.idx)); for (let i = 0; i < r.pos.length; i += 3) { assert.strictEqual(p.pos[i], Math.fround(r.pos[i] + 40)); assert.strictEqual(p.pos[i + 1], Math.fround(r.pos[i + 1])); assert.strictEqual(p.pos[i + 2], Math.fround(r.pos[i + 2])); }
    solidOk(p, "applied"); assert.deepStrictEqual(p.color, [0.2, 0.5, 0.9]); near(p.metal, 0.7, 1e-9); near(p.rough, 0.3, 1e-9); const twice = C.applyOp(out, op); assert.strictEqual(twice.parts.length, 4); assert.notStrictEqual(twice.parts[3].name, twice.parts[2].name, "the second one gets its own name");
  });
  await t("op restyle_apply (replace, keep: false): the original is replaced IN PLACE (same position in the list, nothing moved), the other part is untouched; undo brings the original back with identical bytes", () => {
    const model = baseModel(), op = mkOp(model, { keep: false, x: 40 }), h = C.makeHistory(model), orig = model.parts[1]; h.apply([op]); const m1 = h.model;
    assert.strictEqual(m1.parts.length, 2); assert.strictEqual(m1.parts[1].name, "ball (voxels)"); assert.strictEqual(m1.parts[0].name, "base plate"); const r = R.restyle(orig, { style: "voxels", cellMm: 2 }); assert.ok(same(m1.parts[1].pos, r.pos), "not moved when the original is replaced"); solidOk(m1.parts[1], "replaced");
    h.undo(); assert.strictEqual(h.model.parts[1].name, "ball"); assert.ok(same(h.model.parts[1].pos, orig.pos) && same(h.model.parts[1].idx, orig.idx), "original back, identical bytes"); h.redo(); assert.ok(same(h.model.parts[1].pos, r.pos));
  });
  await t("op through the studio's history: apply, one undo removes the part, redo brings back the SAME bytes, a replay of the saved op list gives the same bytes — for voxels, blocks and Voronoi", () => {
    for (const o of [{ style: "voxels", cellMm: 2 }, { style: "blocks", cellMm: 3, heightMm: 3, studs: true }, { style: "voronoi", cells: 10, gapMm: 0.6, seed: 77 }]) {
      const model = baseModel(), op = mkOp(model, null, o), h = C.makeHistory(model); h.apply([op]); const after = h.model.parts[2]; assert.strictEqual(h.model.parts.length, 3); h.undo(); assert.strictEqual(h.model.parts.length, 2, "one undo removes it (" + o.style + ")");
      h.redo(); assert.ok(same(h.model.parts[2].pos, after.pos) && same(h.model.parts[2].idx, after.idx), "redo: same bytes"); let rep = model; for (const q of h.ops) rep = C.applyOp(rep, q); assert.ok(same(rep.parts[2].pos, after.pos) && same(rep.parts[2].idx, after.idx), "replay: same bytes"); assert.strictEqual(h.ops.length, 1);
      assert.ok(JSON.stringify(h.ops).length < 6e6, "the op list stays a plain JSON list");
    }
  });
  await t("op refuses in plain words and leaves the model alone: bad base64, wrong lengths, a point that is not a number, a triangle using a missing point, too much data, missing data, a missing or wrong target, a part that changed since the calculation, paint strokes on a replaced part", () => {
    const model = baseModel(), good = mkOp(model), fail = (over, re, m) => assert.throws(() => C.applyOp(m || model, Object.assign({}, good, over)), re), r = R.restyle(model.parts[1], { style: "voxels", cellMm: 4 });
    fail({ pos: "!!not base64!!" }, /not valid base64/); fail({ pos: Buffer.from([1, 2, 3]).toString("base64") }, /bad data length/); fail({ idx: enc(new Uint32Array(4)) }, /bad triangle data/); fail({ pos: enc(new Float32Array(6)) }, /bad point data/);
    const pz = Float32Array.from(r.pos); pz[7] = NaN; fail({ pos: enc(pz), idx: enc(r.idx) }, /not a number/); const bi = Uint32Array.from(r.idx); bi[5] = 99999999; fail({ pos: enc(r.pos), idx: enc(bi) }, /does not exist/);
    fail({ pos: enc(new Float32Array(3 * 400001)), idx: enc(new Uint32Array(3)) }, /too big/); assert.ok(C.validateOps([{ op: "restyle_apply" }], model).length > 0, "missing data refused by validation"); assert.ok(C.validateOps([Object.assign({}, good, { target: { part: "nope" } })], model).length > 0, "unknown target refused");
    fail({ vertsIn: 5 }, /not the one this restyle was made for/); fail({ trisIn: 5 }, /not the one this restyle was made for/); const painted = baseModel(); painted.parts[1].paint = { chunks: [{}] }; fail({ keep: false }, /paint strokes/, painted); assert.strictEqual(model.parts.length, 2);
    assert.ok(C.validateOps([Object.assign({}, good, { keep: "yes" })], model).length > 0, "keep must be true/false"); assert.ok(C.validateOps([Object.assign({}, good, { x: "a" })], model).length > 0); assert.ok(C.validateOps([Object.assign({}, good, { vertsIn: "a" })], model).length > 0);
  });
  function enc(a) { return Buffer.from(a.buffer, a.byteOffset, a.byteLength).toString("base64"); }

  // ------------------------------------------------------------------ Part 2: Chromium
  let chromium; try { ({ chromium } = require("playwright")); } catch { if (process.env.REQUIRE_BROWSER) throw new Error("REQUIRE_BROWSER is set but Playwright is not installed"); console.log("feature-restyle browser tests: skipped (Playwright is not installed here)"); return done(); }
  let br; try { br = await chromium.launch({ args: ["--use-gl=angle", "--use-angle=swiftshader", "--enable-unsafe-swiftshader", "--ignore-gpu-blocklist"] }); } catch (e) { if (process.env.REQUIRE_BROWSER) throw e; console.log("feature-restyle browser tests: skipped (no browser: " + String(e.message).split("\n")[0] + ")"); return done(); }
  const SHELL_DIR = [process.env.M3_SHELL_DIR, path.join(root, "app"), "/home/claude/webprep/app"].filter(Boolean).find((d) => fs.existsSync(path.join(d, "shell.css")));
  const IMPORTMAP = `<script type="importmap">{"imports":{"three":"https://cdn.jsdelivr.net/npm/three@0.186.1/build/three.module.js","three/addons/":"https://cdn.jsdelivr.net/npm/three@0.186.1/examples/jsm/"}}</script>`;
  const html = `<!doctype html><html lang="en" ${SHELL_DIR ? 'class="sx-on" data-theme="dark"' : ""}><head><meta charset="utf-8">${IMPORTMAP}<style>body{margin:0;background:#07050E;color:#eee;font:13px system-ui}.sheet{visibility:hidden}.sheet.open{visibility:visible}</style></head><body>
<aside id="sheet-mesh" class="sheet wide open"><div id="m3Root"></div></aside><script src="/app/mesh3d-core.js"></script><script src="/app/mesh3d.js"></script>
<script>window.SyokMesh3D.init({ api: async () => ({ text: "{}" }), openSheet() {}, showToast() {}, workerUrl: () => location.origin + "/worker" }); window.SyokMesh3D.onOpen();</script>${SHELL_DIR ? '<link rel="stylesheet" href="/app/shell.css">' : ""}</body></html>`;
  const server = http.createServer((req, res) => { const u = decodeURIComponent(req.url.split("?")[0]); if (u === "/") { res.setHeader("Content-Type", "text/html"); return res.end(html); } let f = path.join(root, u); if (u === "/app/shell.css" && SHELL_DIR && !fs.existsSync(f)) f = path.join(SHELL_DIR, "shell.css"); if (fs.existsSync(f) && fs.statSync(f).isFile()) { res.setHeader("Content-Type", f.endsWith(".css") ? "text/css" : f.endsWith(".wasm") ? "application/wasm" : f.endsWith(".js") || f.endsWith(".mjs") ? "text/javascript" : "application/octet-stream"); return res.end(fs.readFileSync(f)); } res.statusCode = 404; res.end("nf"); });
  await new Promise((r) => server.listen(0, "127.0.0.1", r));
  try {
    const page = await (await br.newContext({ viewport: { width: 1360, height: 900 } })).newPage(), errors = [], outside = []; page.on("pageerror", (e) => errors.push(e.message)); page.on("console", (m) => { if (m.type() === "error" && !/net::ERR|Failed to load resource/.test(m.text())) errors.push("console: " + m.text()); });
    await page.goto(`http://127.0.0.1:${server.address().port}/`); const W = (ms) => page.waitForTimeout(ms);
    await page.waitForFunction(() => window.SyokMesh3DPro && window.SyokMesh3DPro.layout && document.querySelector("#m3Pro"), null, { timeout: 90000 });
    await page.click('#m3Side .m3p-tile[data-act="new"]'); await page.waitForFunction(() => document.querySelector("#m3View canvas"), null, { timeout: 90000 }); await W(400);
    page.on("request", (r) => { const u = r.url(); if (!/^(http:\/\/127\.0\.0\.1|data:|blob:)/.test(u)) outside.push(u); });
    const st = () => page.evaluate(() => { const S = window.SyokMesh3D._state(); return { parts: S.hist.model.parts.map((p) => p.name), ops: S.hist.ops.map((o) => o.op), selected: S.selected }; });
    const bytes = (nm) => page.evaluate((nm) => { const p = window.SyokMesh3D._state().hist.model.parts.find((q) => q.name === nm); if (!p) return null; const b = (a) => { let s = 0; const u = new Uint8Array(a.buffer, a.byteOffset, a.byteLength); for (let i = 0; i < u.length; i++) s = (s * 31 + u[i]) >>> 0; return s + ":" + u.length; }; return b(p.pos) + "/" + b(p.idx); }, nm);
    const msgText = () => page.evaluate(() => (document.getElementById("rsMsg") || { textContent: "" }).textContent), vis = (id) => page.evaluate((id) => { const e = document.getElementById(id); return !!e && e.style.display !== "none" && e.offsetParent !== null; }, id);
    const waitMsg = async (re, ms) => { for (let i = 0; i < ms / 100; i++) { if (re.test(await msgText())) return true; await W(100); } return false; };
    const openFromMenu = async () => { await page.click('.m3p-mb[data-menu="Tools"]'); await page.click('.m3p-it[data-act="ext:restyle"]'); await page.waitForSelector("#rsDlg", { timeout: 5000 }); };
    const closeDlg = async () => { if (await page.$("#rsDlg")) await page.click("#rsClose"); };
    // a model with a part to restyle: a rounded block and a ball
    await page.evaluate(() => { const C = window.SyokMesh3DCore, S = window.SyokMesh3D._state(); S.hist.apply(C.stampNew([{ op: "add_model", kind: "rounded_box", name: "block", width: 40, depth: 30, height: 20, radius: 3 }])); window.SyokMesh3D.api().afterEdit(""); });
    const sel = (nm) => page.evaluate((nm) => { const a = window.SyokMesh3D.api(); a.S.selected = nm; a.afterEdit && a.afterEdit(""); }, nm);

    await t("browser: Tools lists “🧱 Restyle: blocks, voxels, Voronoi…”; with no part picked it asks for one in plain words and opens no dialog; with a part picked the dialog opens with the style, sizes, seed, keep box and the honest limits", async () => {
      assert.ok(await page.evaluate(() => window.SyokMesh3DExt.items.some((i) => i.id === "restyle" && i.menu === "Tools" && i.label === "🧱 Restyle: blocks, voxels, Voronoi…")), "registered");
      await sel(null); await page.click('.m3p-mb[data-menu="Tools"]'); await page.click('.m3p-it[data-act="ext:restyle"]'); await W(300); assert.ok(!(await page.$("#rsDlg")), "no dialog without a part");
      await sel("block"); await openFromMenu(); const txt = await page.evaluate(() => document.getElementById("rsDlg").innerText);
      for (const re of [/Style:/, /Voxels \(solid cubes\)/, /Cube size \(mm\)/, /Keep the original/, /The original stays where it is/, /At most 200,000 triangles come out/, /2,000,000 cubes/, /2 to 200 cells/, /Everything runs on this computer, nothing is uploaded/, /watertight/, /Part “block” has [\d,]+ triangles/]) assert.ok(re.test(txt), String(re) + " in: " + txt);
      assert.ok(!brand.test(txt) && !brand2.test(txt), "no trademark in the dialog"); assert.strictEqual(await page.evaluate(() => document.querySelectorAll("#rsDlg").length), 1); assert.ok(!(await vis("rsApply")), "Use this result is hidden until a calculation proves the result");
      await page.evaluate(() => window.SyokMesh3DExt.acts["restyle"](window.SyokMesh3D.api(), { needSel: () => window.SyokMesh3D.api() })); assert.strictEqual(await page.evaluate(() => document.querySelectorAll("#rsDlg").length), 1, "opening twice gives one dialog");
    });
    await t("browser: every text in the dialog is at most 13.5px (heading 15px)" + (SHELL_DIR ? ", also with the app's own shell.css (sx-on)" : " (shell.css not found here: checked without it)"), async () => {
      if (SHELL_DIR) assert.ok(await page.evaluate(() => document.documentElement.classList.contains("sx-on") && [...document.styleSheets].some((s) => /shell\.css$/.test(s.href || ""))), "the shell look is on");
      for (const style of ["voxels", "blocks", "voronoi"]) { await page.selectOption("#rsStyle", style); const sizes = await page.evaluate(() => [...document.querySelectorAll("#rsDlg *")].filter((e) => (e.childNodes.length && [...e.childNodes].some((c) => c.nodeType === 3 && c.textContent.trim())) || /^(INPUT|SELECT|BUTTON)$/.test(e.tagName)).map((e) => [e.tagName, parseFloat(getComputedStyle(e).fontSize), (e.textContent || e.id).slice(0, 30)])); const big = sizes.filter((s) => s[1] > 13.5); assert.strictEqual(big.length, 1, style + ": only the heading is bigger: " + JSON.stringify(big)); assert.strictEqual(big[0][1], 15); assert.ok(sizes.length > 15); }
      await page.selectOption("#rsStyle", "voxels"); const fit = await page.evaluate(() => { const b = document.getElementById("rsDlg").firstChild.getBoundingClientRect(); return b.width <= innerWidth && b.height <= innerHeight; }); assert.ok(fit, "the dialog fits the window");
    });
    await t("browser: style switches show only the fields that style uses (cube size / brick width+height+studs / cells+gap+seed+New seed); the seed is shown and can be edited; New seed changes it; changing a setting hides “Use this result” until Calculate", async () => {
      const shown = () => page.evaluate(() => ["rsCell", "rsHeight", "rsStuds", "rsCells", "rsGap", "rsSeed", "rsNewSeed", "rsKeep"].filter((id) => { const e = document.getElementById(id); return e && e.offsetParent !== null; }));
      assert.deepStrictEqual(await shown(), ["rsCell", "rsKeep"]); await page.selectOption("#rsStyle", "blocks"); assert.deepStrictEqual(await shown(), ["rsCell", "rsHeight", "rsStuds", "rsKeep"]); assert.ok(/Brick width/.test(await page.evaluate(() => document.getElementById("rsDlg").innerText)));
      await page.selectOption("#rsStyle", "voronoi"); assert.deepStrictEqual(await shown(), ["rsCells", "rsGap", "rsSeed", "rsNewSeed", "rsKeep"]); assert.strictEqual(await page.inputValue("#rsSeed"), "12345"); await page.fill("#rsSeed", "777"); assert.strictEqual(await page.inputValue("#rsSeed"), "777");
      await page.click("#rsNewSeed"); const s2 = await page.inputValue("#rsSeed"); assert.ok(/^\d+$/.test(s2) && s2 !== "777", "new seed " + s2); await page.fill("#rsSeed", "12345"); await page.selectOption("#rsStyle", "voxels");
    });
    await t("browser: Voxels — Calculate shows triangles, size, estimated print volume, watertight yes and the limit; nothing changes yet; Use this result appears; changing a setting hides it again", async () => {
      const before = await st(); await page.fill("#rsCell", "2"); await page.dispatchEvent("#rsCell", "input"); await page.click("#rsGo"); assert.ok(await waitMsg(/Watertight: yes/, 20000), "numbers: " + (await msgText())); const m = await msgText();
      assert.ok(/Voxels: 2 mm cubes, [\d,]+ cubes filled in a grid of \d+ × \d+ × \d+/.test(m) && /Triangles: [\d,]+ \(limit 200,000\)/.test(m) && /Size: 4[0-2]\.\d × 2[0-2]\.\d × 3[0-2]\.\d mm \(the original is 40\.0 × 20\.0 × 30\.0 mm\)/.test(m) && /Estimated print volume: [\d.]+ cm³ \([\d,]+ mm³\) of solid; the original is [\d.]+ cm³, so [+-][\d.]+%/.test(m) && /every edge is shared by exactly two triangles/.test(m), m);
      assert.deepStrictEqual((await st()).parts, before.parts, "nothing added before Use this result"); assert.ok(await vis("rsApply")); await page.fill("#rsCell", "3"); await page.dispatchEvent("#rsCell", "input"); assert.ok(!(await vis("rsApply")), "hidden again"); assert.ok(/Settings changed/.test(await msgText()));
    });
    await t("browser: refusals show in plain words and keep Use this result hidden: a cube size of 0.2 mm (too many cubes), 0.1 mm, a cell count of 500, a gap of 50, a text seed", async () => {
      await page.fill("#rsCell", "0.2"); await page.click("#rsGo"); assert.ok(await waitMsg(/would need [\d,]+ cubes \(the limit is 2,000,000\)/, 5000), await msgText()); assert.ok(!(await vis("rsApply")));
      await page.fill("#rsCell", "0.1"); await page.click("#rsGo"); assert.ok(await waitMsg(/must be between 0\.2 and 100 mm/, 5000), await msgText());
      await page.selectOption("#rsStyle", "voronoi"); await page.fill("#rsCells", "500"); await page.click("#rsGo"); assert.ok(await waitMsg(/whole number from 2 to 200/, 5000), await msgText()); await page.fill("#rsCells", "12"); await page.fill("#rsGap", "50"); await page.click("#rsGo"); assert.ok(await waitMsg(/between 0\.2 and 10 mm/, 5000), await msgText());
      await page.fill("#rsGap", "0.6"); await page.fill("#rsSeed", "-3"); await page.click("#rsGo"); assert.ok(await waitMsg(/seed must be a whole number/, 5000), await msgText()); assert.ok(!(await vis("rsApply"))); await page.fill("#rsSeed", "12345"); await page.selectOption("#rsStyle", "voxels"); await page.fill("#rsCell", "2");
    });
    await t("browser: Voxels, keep the original — Use this result adds exactly ONE part (one restyle_apply op), the original stays and is not moved, the new part is beside it, ONE Ctrl+Z removes it, Ctrl+Y brings back the same bytes", async () => {
      await page.click("#rsGo"); assert.ok(await waitMsg(/Watertight: yes/, 20000)); const before = await st(), origBytes = await bytes("block"); await page.click("#rsApply"); await W(500); const after = await st();
      assert.deepStrictEqual(after.parts, [...before.parts, "block (voxels)"]); assert.deepStrictEqual(after.ops.slice(-1), ["restyle_apply"]); assert.strictEqual(await bytes("block"), origBytes, "the original is untouched"); assert.ok(/Done\. Use Undo/.test(await msgText()));
      const info = await page.evaluate(() => { const S = window.SyokMesh3D._state(), C = window.SyokMesh3DCore, a = C.partBox(S.hist.model.parts.find((p) => p.name === "block")), b = C.partBox(S.hist.model.parts.find((p) => p.name === "block (voxels)")); return { right: b.min[0] >= a.max[0], same: [1, 2].every((k) => Math.abs(a.min[k] - b.min[k]) < 2.1) }; }); assert.ok(info.right && info.same, JSON.stringify(info));
      const newBytes = await bytes("block (voxels)"); await closeDlg(); await page.mouse.click(5, 5); await page.keyboard.press("Control+z"); await W(400); assert.deepStrictEqual((await st()).parts, before.parts, "one Ctrl+Z removes the new part"); assert.strictEqual((await st()).ops.length, before.ops.length);
      await page.keyboard.press("Control+y"); await W(400); assert.deepStrictEqual((await st()).parts, after.parts); assert.strictEqual(await bytes("block (voxels)"), newBytes, "Ctrl+Y: identical bytes"); await page.keyboard.press("Control+z"); await W(300); assert.deepStrictEqual((await st()).parts, before.parts);
    });
    await t("browser: Blocks — studs and bricks numbers; Voronoi — the same seed gives the same numbers twice, another seed another shape, the seed appears in the numbers", async () => {
      await sel("block"); await openFromMenu(); await page.selectOption("#rsStyle", "blocks"); await page.fill("#rsCell", "5"); await page.fill("#rsHeight", "5"); await page.click("#rsGo"); assert.ok(await waitMsg(/Watertight: yes/, 20000), await msgText()); let m = await msgText();
      assert.ok(/Blocks: 5 × 5 × 5 mm bricks, [\d,]+ studs, [\d,]+ cubes filled/.test(m), m); const studs = +/bricks, ([\d,]+) studs/.exec(m)[1].replace(/,/g, ""); assert.ok(studs > 10, "studs " + studs); const withStuds = +/Triangles: ([\d,]+)/.exec(m)[1].replace(/,/g, ""); await page.uncheck("#rsStuds"); assert.ok(!(await vis("rsApply"))); await page.click("#rsGo"); assert.ok(await waitMsg(/, 0 studs/, 20000), await msgText()); const without = +/Triangles: ([\d,]+)/.exec(await msgText())[1].replace(/,/g, ""); assert.strictEqual(withStuds - without, studs * R.STUD_TRIS_EXTRA, "each stud adds its triangles");
      await page.selectOption("#rsStyle", "voronoi"); await page.fill("#rsCells", "14"); await page.fill("#rsGap", "0.8"); await page.fill("#rsSeed", "2024"); const tri = async () => { await page.click("#rsGo"); assert.ok(await waitMsg(/Watertight: yes/, 60000), await msgText()); return /Triangles: ([\d,]+)/.exec(await msgText())[1]; };
      const a = await tri(); assert.ok(/Voronoi: \d+ cells made from 14 points, seed 2024, gap 0.8 mm/.test(await msgText()), await msgText()); const b = await tri(); assert.strictEqual(a, b, "same seed, same triangles"); await page.fill("#rsSeed", "2025"); const c = await tri(); assert.notStrictEqual(a, c, "another seed, another shape"); await page.fill("#rsSeed", "2024"); assert.strictEqual(await tri(), a);
    });
    await t("browser: Voronoi, replace the original (Keep unchecked) — ONE restyle_apply op replaces the part in place; one Ctrl+Z brings the original back with identical bytes; Ctrl+Y re-applies identical bytes", async () => {
      const before = await st(), origBytes = await bytes("block"); await page.uncheck("#rsKeep"); assert.ok(/The original is replaced by the new part/.test(await page.evaluate(() => document.getElementById("rsKeepHint").textContent))); await page.click("#rsGo"); assert.ok(await waitMsg(/Watertight: yes/, 60000)); await page.click("#rsApply"); await W(600);
      const after = await st(); assert.deepStrictEqual(after.parts, before.parts.map((p) => (p === "block" ? "block (Voronoi)" : p))); assert.deepStrictEqual(after.ops.slice(-1), ["restyle_apply"]); const nb = await bytes("block (Voronoi)"); assert.ok(/Done\. Use Undo \(Ctrl\+Z\) to get the original back/.test(await msgText()), await msgText());
      await closeDlg(); await page.mouse.click(5, 5); await page.keyboard.press("Control+z"); await W(500); assert.deepStrictEqual((await st()).parts, before.parts); assert.strictEqual(await bytes("block"), origBytes, "original back, identical bytes"); await page.keyboard.press("Control+y"); await W(500); assert.strictEqual(await bytes("block (Voronoi)"), nb, "identical bytes after redo"); await page.keyboard.press("Control+z"); await W(300); assert.strictEqual(await bytes("block"), origBytes);
    });
    await t("browser: if the part is deleted while the dialog is open, Calculate and Use this result say so in plain words and change nothing; Esc closes the dialog; a painted part is refused", async () => {
      await sel("block"); await openFromMenu(); await page.click("#rsGo"); assert.ok(await waitMsg(/Watertight: yes/, 20000)); const before = await st();
      await page.evaluate(() => { const C = window.SyokMesh3DCore, S = window.SyokMesh3D._state(); S.hist.apply(C.stampNew([{ op: "delete_part", target: { part: "block" } }])); window.SyokMesh3D.api().afterEdit(""); }); await page.click("#rsApply"); await W(200); assert.ok(/That part is gone/.test(await msgText()), await msgText()); await page.click("#rsGo"); await W(200); assert.ok(/That part is gone/.test(await msgText())); assert.ok(!(await st()).parts.includes("block"));
      await page.keyboard.press("Escape"); await W(100); assert.ok(!(await page.$("#rsDlg")), "Esc closes"); await page.keyboard.press("Control+z"); await W(300); assert.ok((await st()).parts.includes("block"), "the part came back with undo");
      await page.evaluate(() => { const S = window.SyokMesh3D._state(), p = S.hist.model.parts.find((q) => q.name === "block"); p.paint = { chunks: [{}] }; }); await sel("block"); await openFromMenu(); await page.click("#rsGo"); assert.ok(await waitMsg(/paint strokes/, 5000), await msgText()); assert.ok(!(await vis("rsApply"))); await closeDlg(); await page.evaluate(() => { delete window.SyokMesh3D._state().hist.model.parts.find((q) => q.name === "block").paint; });
    });
    await t("browser: when the studio refuses the change (run returns false) the dialog says nothing was changed, never “Done”, and the model is untouched", async () => {
      await closeDlg(); await sel("block"); const before = await st(); await page.evaluate(() => { const api = window.SyokMesh3D.api(); window.SyokMesh3DExt.acts["restyle"](api, { needSel: () => api, run: () => false }); });
      await page.waitForSelector("#rsDlg"); await page.click("#rsGo"); assert.ok(await waitMsg(/Watertight: yes/, 20000)); await page.click("#rsApply"); await W(200); const m = await msgText(); assert.ok(/Nothing was changed\. The reason is shown in the message bar above/.test(m) && !/Done/.test(m), m); assert.deepStrictEqual(await st(), before); assert.ok(await vis("rsApply"), "the result is still there to try again"); await closeDlg();
    });
    await t("browser: nothing left this machine while the tool was used (every request went to the local test server, none to anywhere else after the studio had loaded)", async () => { assert.deepStrictEqual(outside, [], "outside requests: " + outside.join(", ")); });
    await t("browser: no page errors, no console errors", async () => { assert.deepStrictEqual(errors, []); });
  } finally { await br.close(); server.close(); }
  done();
  function done() { if (failed.length) { console.error(`feature-restyle: ${failed.length} failed:\n - ` + failed.join("\n - ")); process.exit(1); } console.log(`feature-restyle: all ${n} checks passed`); }
})().catch((e) => { console.error(e); process.exit(1); });
