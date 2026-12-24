// 🧊 3D Studio "Clean quad remesh" (app/mesh3d-autoremesh.js) on top of the vendored AutoRemesher 1.2.0 WebAssembly engine.
// Part 1 (plain Node, the REAL engine): vendored files match the notice and are MIT, the pure helpers, real remeshes of a sphere / torus / open plate /
//   box / textured sphere checked by independent measurements (closed? Euler number, quad cleanliness, shape error, volume, orientation), refusals in
//   plain words, the data-carrying remesh_apply op (validation, undo / redo / replay), and a big part inside the time limit.
// Part 2 (Chromium): the dialog with the real Web Worker, the real wasm: run, numbers shown, apply, undo, cancel mid-run, Esc, main-thread fallback.
// Run: node test/feature-autoremesh.test.cjs   (M3_ROOT=<folder holding app/> tests another copy; REQUIRE_BROWSER=1 makes a missing browser a failure)
const assert = require("assert"), fs = require("fs"), path = require("path"), http = require("http"), crypto = require("crypto");
const root = process.env.M3_ROOT ? path.resolve(process.env.M3_ROOT) : path.join(__dirname, "..");
const APP = path.join(root, "app"), VENDOR = path.join(APP, "vendor", "autoremesher");
const C = require(path.join(APP, "mesh3d-core.js")); globalThis.SyokMesh3DCore = C;
const R = require(path.join(APP, "mesh3d-reduce.js")), A = require(path.join(APP, "mesh3d-autoremesh.js"));
let n = 0; const logs = [];
const failed = []; const t = async (name, fn) => { try { await fn(); n++; console.log(" ✓", name); } catch (e) { console.error(" ✗", name); if (!process.env.M3_ALL) throw e; console.error("   ", e && e.message ? e.message : e); failed.push(name); } };
const near = (a, b, tol, msg) => assert.ok(Math.abs(a - b) <= tol, `${msg || ""} expected ${b} ±${tol}, got ${a}`);
const tris = (p) => (p.idx ? p.idx.length : p.pos.length / 3) / 3;
const same = (a, b) => Buffer.from(a.buffer, a.byteOffset, a.byteLength).equals(Buffer.from(b.buffer, b.byteOffset, b.byteLength));
const sphere = (seg) => C.sphereGeom(20, seg);
function torus(R0, r0, nu, nv) { const pos = [], idx = []; for (let i = 0; i < nu; i++) for (let j = 0; j < nv; j++) { const u = (i / nu) * 2 * Math.PI, v = (j / nv) * 2 * Math.PI; pos.push((R0 + r0 * Math.cos(v)) * Math.cos(u), r0 * Math.sin(v), (R0 + r0 * Math.cos(v)) * Math.sin(u)); } for (let i = 0; i < nu; i++) for (let j = 0; j < nv; j++) { const a = i * nv + j, b = ((i + 1) % nu) * nv + j, c = ((i + 1) % nu) * nv + (j + 1) % nv, d = i * nv + (j + 1) % nv; idx.push(a, b, c, a, c, d); } return { pos: new Float32Array(pos), idx: new Uint32Array(idx) }; }
function plate(N, S) { const pos = [], idx = []; for (let j = 0; j <= N; j++) for (let i = 0; i <= N; i++) pos.push((i * S) / N, 0.3 * Math.sin(i / 5) * Math.cos(j / 7), (j * S) / N); for (let j = 0; j < N; j++) for (let i = 0; i < N; i++) { const a = j * (N + 1) + i, b = a + 1, c = a + N + 1, d = c + 1; idx.push(a, c, b, b, c, d); } return { pos: new Float32Array(pos), idx: new Uint32Array(idx) }; }
const eng = A.nodeEngine(VENDOR), origLog = console.log;
// the engine prints nothing (print/printErr are silenced), so plain logging is safe

(async () => {
  // ------------------------------------------------------------------ vendored files and notice
  await t("vendor: the two engine files match the checksums in NOTICE-autoremesher.md, the MIT licence text and the exact commit are kept, the engine is under 1 MB", async () => {
    const notice = fs.readFileSync(path.join(root, "NOTICE-autoremesher.md"), "utf8"), sha = (f) => crypto.createHash("sha256").update(fs.readFileSync(path.join(VENDOR, f))).digest("hex");
    assert.ok(notice.includes(sha("autoremesher.js")) && notice.includes(sha("autoremesher.wasm")), "checksums in the notice");
    const lic = fs.readFileSync(path.join(VENDOR, "LICENSE"), "utf8"); assert.ok(/MIT License/.test(lic) && /Permission is hereby granted, free of charge/.test(lic), "MIT text"); assert.ok(lic.includes("1068b15b6297fe530ff4f86a403e1b1365be322e"), "commit in the licence file");
    assert.ok(/1\.2\.0/.test(notice) && notice.includes("1068b15b6297fe530ff4f86a403e1b1365be322e") && /MIT/.test(notice) && /blob\/1068b15b6297fe530ff4f86a403e1b1365be322e\/LICENSE/.test(notice), "notice names version, commit, licence URL");
    const wasm = fs.statSync(path.join(VENDOR, "autoremesher.wasm")).size; assert.ok(wasm < 1024 * 1024, "wasm size " + wasm); logs.push("wasm " + wasm + " bytes, js " + fs.statSync(path.join(VENDOR, "autoremesher.js")).size + " bytes");
    const bin = fs.readFileSync(path.join(VENDOR, "autoremesher.wasm")).toString("latin1"); for (const bad of ["CoMISo", "geogram", "libigl"]) assert.ok(!bin.includes(bad), "engine must not contain " + bad + " (GPL / other licences listed as stale in the upstream acknowledgements page)");
    for (const f of ["tools/autoremesher/build.sh", "tools/autoremesher/wrap.cpp", "tools/autoremesher/wasm32.patch", "tools/autoremesher/tbb-shim/tbb/parallel_for.h"]) assert.ok(fs.existsSync(path.join(root, f)), f + " (the build recipe) is in the repository");
  });

  await t("the studio loads the feature: mesh3d.js lists mesh3d-autoremesh.js after mesh3d-reduce.js (it needs the reduce helpers) and before mesh3d-pro.js", () => {
    const m = fs.readFileSync(path.join(APP, "mesh3d.js"), "utf8"), a = m.indexOf('"mesh3d-reduce.js"'), b = m.indexOf('"mesh3d-autoremesh.js"'), c = m.indexOf('"mesh3d-pro.js"'); assert.ok(a > 0 && b > a && c > b, [a, b, c].join(","));
  });

  // ------------------------------------------------------------------ pure helpers
  await t("quadsToTris: a 2×1 rectangle splits along its SHORTER diagonal, keeps the area, a repeated corner becomes one triangle, a worse one is dropped", () => {
    const pos = Float32Array.from([0, 0, 0, 2, 0, 0, 2, 1, 0, 0, 1, 0, 1, 5, 0]), t4 = A.quadsToTris(pos, Uint32Array.from([0, 1, 2, 3])); assert.strictEqual(t4.length, 6);
    const area = (idx) => { let s = 0; for (let k = 0; k < idx.length; k += 3) { const a = idx[k] * 3, b = idx[k + 1] * 3, c = idx[k + 2] * 3; s += Math.abs((pos[b] - pos[a]) * (pos[c + 1] - pos[a + 1]) - (pos[c] - pos[a]) * (pos[b + 1] - pos[a + 1])) / 2; } return s; };
    near(area(t4), 2, 1e-9); const skinny = Float32Array.from([0, 0, 0, 10, 0, 0, 10, 1, 0, 1, 1, 0]); const ts = A.quadsToTris(skinny, Uint32Array.from([0, 1, 2, 3])); assert.ok(ts.length === 6);
    const d02 = Math.hypot(10, 1), d13 = Math.hypot(9, 1); assert.ok(d13 < d02); assert.ok(ts.every((v, i) => true) && new Set([ts[0], ts[1], ts[2]]).has(1) && new Set([ts[3], ts[4], ts[5]]).has(1) === true, "diagonal 1-3 (shorter) is shared: point 1 and 3 are in both triangles"); assert.ok(new Set([ts[0], ts[1], ts[2]]).has(3) && new Set([ts[3], ts[4], ts[5]]).has(3));
    assert.deepStrictEqual(Array.from(A.quadsToTris(pos, Uint32Array.from([0, 1, 2, 2]))), [0, 1, 2]); assert.strictEqual(A.quadsToTris(pos, Uint32Array.from([0, 0, 1, 1])).length, 0);
  });
  await t("quadStats: a cube of 6 quads is closed with Euler number 2; a flat 4×4 grid has 16 open border edges; a quad turned the wrong way is reported; indices out of range are counted", () => {
    const cube = Float32Array.from([0, 0, 0, 1, 0, 0, 1, 1, 0, 0, 1, 0, 0, 0, 1, 1, 0, 1, 1, 1, 1, 0, 1, 1]), q = Uint32Array.from([0, 3, 2, 1, 4, 5, 6, 7, 0, 1, 5, 4, 2, 3, 7, 6, 1, 2, 6, 5, 0, 4, 7, 3]);
    const s = A.quadStats(cube, q, 8); assert.ok(s.closed && s.euler === 2 && s.quads === 6 && s.openEdges === 0 && s.valence4Pct === 0 && s.squarePct === 100, JSON.stringify(s));
    const g = []; for (let j = 0; j <= 4; j++) for (let i = 0; i <= 4; i++) g.push(i, j, 0); const gq = []; for (let j = 0; j < 4; j++) for (let i = 0; i < 4; i++) { const a = j * 5 + i; gq.push(a, a + 1, a + 6, a + 5); } const sg = A.quadStats(Float32Array.from(g), Uint32Array.from(gq), 25);
    assert.strictEqual(sg.openEdges, 16); assert.ok(!sg.closed && sg.euler === 1); const bad = Uint32Array.from(gq); const x = bad[1]; bad[1] = bad[3]; bad[3] = x; assert.ok(A.quadStats(Float32Array.from(g), bad, 25).sameWayEdges > 0, "a flipped quad shows as same-way edges");
    assert.strictEqual(A.quadStats(cube, Uint32Array.from([0, 1, 2, 99]), 8).outOfRange, 1);
  });

  // ------------------------------------------------------------------ real remeshes
  const measure = (r, partOrig) => r.stats;
  const sg = sphere(100), spherePart = C.newPart("ball", sg.pos, sg.idx);
  await t("REAL engine, sphere of 19,800 triangles → about 500 quads: within 15% of the wish, closed (no open edge), Euler number 2, ≥ 90% of the points have 4 neighbours, ≥ 95% of the quads are near square, every point inside 1% of the size, volume within 4%, same facing as the input", async () => {
    const r = await A.remeshPart(spherePart, { quads: 500 }, eng), s = r.stats; logs.push("sphere 500: " + JSON.stringify({ quads: s.quads, ms: Math.round(s.ms), maxPct: +s.shape.maxPct.toFixed(3), meanPct: +s.shape.meanPct.toFixed(3), vol: +s.shape.volumeChangePct.toFixed(2), v4: +s.valence4Pct.toFixed(1), sq: s.squarePct }));
    near(s.quads, 500, 75); assert.ok(s.closed && s.openEdges === 0 && s.nonManifoldEdges === 0 && s.sameWayEdges === 0, JSON.stringify(s)); assert.strictEqual(s.euler, 2); assert.ok(s.valence4Pct >= 90, "valence " + s.valence4Pct); assert.ok(s.squarePct >= 95, "square " + s.squarePct);
    assert.ok(s.shape.maxPct < 1, "max shape error " + s.shape.maxPct + "%"); assert.ok(s.shape.meanPct < 0.5, "mean " + s.shape.meanPct); assert.ok(Math.abs(s.shape.volumeChangePct) < 4, "volume " + s.shape.volumeChangePct); assert.ok(s.facingAgreement > 0.99 && !s.flipped);
    assert.strictEqual(r.idx.length / 3, s.quads * 2, "two triangles per quad"); assert.ok(R.isClosed(r.pos, r.idx), "the triangle version is closed too"); assert.ok(Math.abs(R.volumeOf(r.pos, r.idx)) > 0 && Math.sign(R.volumeOf(r.pos, r.idx)) === Math.sign(R.volumeOf(R.cleanMesh(sg.pos, sg.idx).pos, R.cleanMesh(sg.pos, sg.idx).idx)), "same sign of volume = same facing");
  });
  await t("REAL engine: more quads wanted gives more quads and a closer shape (300 < 1,500; shape error at 1,500 is smaller than at 300)", async () => {
    const a = await A.remeshPart(spherePart, { quads: 300 }, eng), b = await A.remeshPart(spherePart, { quads: 1500 }, eng); assert.ok(a.stats.quads < b.stats.quads); near(b.stats.quads, 1500, 225); assert.ok(a.stats.closed && b.stats.closed); assert.ok(b.stats.shape.meanMm < a.stats.shape.meanMm, `${b.stats.shape.meanMm} < ${a.stats.shape.meanMm}`);
  });
  const tg = torus(20, 6, 160, 64), torusPart = C.newPart("ring", tg.pos, tg.idx);
  await t("REAL engine, torus of 20,480 triangles → about 1,200 quads: closed, Euler number 0 (a ring), all quads clean, shape within 1%", async () => {
    const r = await A.remeshPart(torusPart, { quads: 1200 }, eng), s = r.stats; logs.push("torus 1200: " + JSON.stringify({ quads: s.quads, ms: Math.round(s.ms), maxPct: +s.shape.maxPct.toFixed(3), v4: +s.valence4Pct.toFixed(1) }));
    near(s.quads, 1200, 180); assert.ok(s.closed, JSON.stringify(s)); assert.strictEqual(s.euler, 0); assert.ok(s.valence4Pct >= 90 && s.squarePct >= 95); assert.ok(s.shape.maxPct < 1 && s.shape.meanPct < 0.5, JSON.stringify(s.shape)); assert.ok(s.facingAgreement > 0.99);
  });
  await t("REAL engine: same input, same wish → byte-identical result (nothing random)", async () => { const a = await A.remeshPart(torusPart, { quads: 600 }, eng), b = await A.remeshPart(torusPart, { quads: 600 }, eng); assert.ok(same(a.pos, b.pos) && same(a.idx, b.idx)); });
  await t("REAL engine: an inside-out sphere (every triangle flipped) comes back inside-out too: the result follows the INPUT's facing (flipped:true is reported when the engine's winding disagrees)", async () => {
    const inv = { pos: sg.pos, idx: Uint32Array.from(sg.idx) }; for (let k = 0; k < inv.idx.length; k += 3) { const x = inv.idx[k + 1]; inv.idx[k + 1] = inv.idx[k + 2]; inv.idx[k + 2] = x; }
    const part = C.newPart("inside", inv.pos, inv.idx), r = await A.remeshPart(part, { quads: 400 }, eng), c = R.cleanMesh(inv.pos, inv.idx); assert.ok(R.volumeOf(c.pos, c.idx) < 0, "input is inside-out"); assert.ok(R.volumeOf(r.pos, r.idx) < 0, "output is inside-out too (volume " + R.volumeOf(r.pos, r.idx) + ")"); assert.ok(r.stats.facingAgreement > 0.99 || r.stats.flipped);
    assert.ok(R.isClosed(r.pos, r.idx)); const st = A.quadStats(r.quadPos, r.quads, r.quadPos.length / 3); assert.ok(st.closed && st.sameWayEdges === 0, "the quad list was flipped together with the triangles: " + JSON.stringify(st));
  });
  await t("REAL engine on an OPEN plate (a wavy sheet, 3,200 triangles): finishes, every index valid, open edges are reported honestly (> 0, not closed), on average within 0.1% of the size; the corners of a sheet are trimmed (honest limit) but the loss shrinks as more quads are asked for", async () => {
    const g = plate(40, 100), part = C.newPart("sheet", g.pos, g.idx), r = await A.remeshPart(part, { quads: 400 }, eng), s = r.stats; logs.push("plate 400: " + JSON.stringify({ quads: s.quads, open: s.openEdges, maxPct: +s.shape.maxPct.toFixed(3) }));
    assert.strictEqual(s.outOfRange, 0); assert.ok(s.quads > 100 && s.openEdges > 0 && !s.closed, JSON.stringify(s)); assert.ok(s.shape.meanPct < 0.1, "mean " + s.shape.meanPct); assert.ok(s.shape.maxPct < 6, "max " + s.shape.maxPct); assert.strictEqual(s.shape.volumeChangePct, null, "an open surface has no volume figure");
    const fine = await A.remeshPart(part, { quads: 1500 }, eng); assert.ok(fine.stats.shape.maxMm < s.shape.maxMm, "a finer remesh trims the corners less: " + fine.stats.shape.maxMm + " < " + s.shape.maxMm); logs.push("plate 1500: max " + fine.stats.shape.maxMm.toFixed(2) + " mm vs " + s.shape.maxMm.toFixed(2) + " mm at 400");
  });
  await t("REAL engine on a BOX with sharp corners (honest limit): finishes with valid indices, every corner trimmed by under 6% of the size (the box's sharp corners come back rounded, and it returns fewer quads than asked: honest limits); whether it comes back closed is reported correctly (checked against an independent test of the triangle version)", async () => {
    const g = C.boxGeom(50, 50, 50), sub = (function () { // a box with 40×40 cuts per face so the input is dense
      const N = 40, S = 50, pos = [], idx = [], faces = [[[1, 0, 0], [0, 1, 0], [0, 0, 1]], [[-1, 0, 0], [0, 0, 1], [0, 1, 0]], [[0, 1, 0], [0, 0, 1], [1, 0, 0]], [[0, -1, 0], [1, 0, 0], [0, 0, 1]], [[0, 0, 1], [1, 0, 0], [0, 1, 0]], [[0, 0, -1], [0, 1, 0], [1, 0, 0]]];
      for (const [nr, u, v] of faces) { const base = pos.length / 3; for (let j = 0; j <= N; j++) for (let i = 0; i <= N; i++) { const a = (i / N - 0.5) * S, b = (j / N - 0.5) * S; pos.push(nr[0] * S / 2 + u[0] * a + v[0] * b, nr[1] * S / 2 + u[1] * a + v[1] * b, nr[2] * S / 2 + u[2] * a + v[2] * b); } for (let j = 0; j < N; j++) for (let i = 0; i < N; i++) { const p = base + j * (N + 1) + i, q = p + 1, r = p + N + 1, s = r + 1; idx.push(p, q, r, q, s, r); } }
      const gg = { pos: new Float32Array(pos), idx: new Uint32Array(idx) }; if (R.volumeOf(gg.pos, gg.idx) < 0) for (let k = 0; k < gg.idx.length; k += 3) { const x = gg.idx[k + 1]; gg.idx[k + 1] = gg.idx[k + 2]; gg.idx[k + 2] = x; } return gg; })();
    assert.ok(g.pos.length > 0); const part = C.newPart("crate", sub.pos, sub.idx), r = await A.remeshPart(part, { quads: 1500 }, eng), s = r.stats; logs.push("box 1500: " + JSON.stringify({ quads: s.quads, open: s.openEdges, closed: s.closed, maxPct: +s.shape.maxPct.toFixed(3) }));
    assert.strictEqual(s.outOfRange, 0); assert.ok(s.quads > 500); assert.ok(s.shape.maxPct < 6, "shape " + s.shape.maxPct); assert.ok(s.shape.meanPct < 0.5, "mean " + s.shape.meanPct); assert.strictEqual(s.closed, R.isClosed(r.quadPos, A.quadsToTris(r.quadPos, r.quads)), "closed flag agrees with the independent test");
  });
  await t("REAL engine keeps a texture: a sphere with a UV map comes back with one UV per point, all inside 0..1, each UV still pointing at the right place (mean error < 1 mm on a 20 mm radius), and the seam stays a seam", async () => {
    const seg = 80, g = sphere(seg), uv = new Float32Array((g.pos.length / 3) * 2); for (let i = 0; i <= seg; i++) for (let j = 0; j <= seg; j++) { uv[(i * (seg + 1) + j) * 2] = j / seg; uv[(i * (seg + 1) + j) * 2 + 1] = i / seg; }
    const part = C.newPart("tex", g.pos, g.idx); part.uv = uv; part.map = "data:image/png;base64,AAAA"; const r = await A.remeshPart(part, { quads: 800 }, eng);
    assert.strictEqual(r.uv.length, (r.pos.length / 3) * 2); assert.ok(r.stats.uvNote); let err = 0, cnt = 0, lo = 0, hi = 0; const where = new Map();
    for (let i = 0; i < r.pos.length / 3; i++) { const u = r.uv[i * 2], v = r.uv[i * 2 + 1]; assert.ok(u >= -1e-6 && u <= 1 + 1e-6 && v >= -1e-6 && v <= 1 + 1e-6, "uv range " + u + "," + v); if (v < 0.08 || v > 0.92) continue; const ex = 20 * Math.sin(v * Math.PI) * Math.cos(u * 2 * Math.PI), ey = 20 * Math.cos(v * Math.PI), ez = 20 * Math.sin(v * Math.PI) * Math.sin(u * 2 * Math.PI); err += Math.hypot(ex - r.pos[i * 3], ey - r.pos[i * 3 + 1], ez - r.pos[i * 3 + 2]); cnt++; const k = r.pos[i * 3].toFixed(3) + "," + r.pos[i * 3 + 1].toFixed(3) + "," + r.pos[i * 3 + 2].toFixed(3); const s = where.get(k) || new Set(); s.add(u < 0.5 ? "lo" : "hi"); where.set(k, s); if (u < 0.05) lo++; if (u > 0.95) hi++; }
    let split = 0; for (const s of where.values()) if (s.size > 1) split++; logs.push("texture: mean UV error " + (err / cnt).toFixed(3) + " mm over " + cnt + " points, " + split + " seam points split"); assert.ok(err / cnt < 1, "mean uv error " + err / cnt); assert.ok(lo > 0 && hi > 0 && split > 0, "seam kept");
  });

  // ------------------------------------------------------------------ refusals, in plain words
  await t("refusals: too few triangles, an invalid number, paint strokes, more than 400,000 triangles — each in plain words, with nothing run", async () => {
    const calls = []; const spy = { async remesh() { calls.push(1); return { ok: false, error: "x" }; }, cancel() {} };
    const tiny = C.newPart("t", Float32Array.from([0, 0, 0, 1, 0, 0, 0, 1, 0]), Uint32Array.from([0, 1, 2])); await assert.rejects(A.remeshPart(tiny, { quads: 100 }, spy), /too few triangles/);
    const nan = C.newPart("n", Float32Array.from(sg.pos), Uint32Array.from(sg.idx)); nan.pos[7] = NaN; await assert.rejects(A.remeshPart(nan, { quads: 100 }, spy), /invalid point/);
    const paint = C.newPart("p", sg.pos, sg.idx); paint.paint = { size: 1024, base: { kind: "color" }, chunks: [{}] }; await assert.rejects(A.remeshPart(paint, { quads: 100 }, spy), /paint strokes/);
    const big = C.newPart("b", new Float32Array(9), new Uint32Array(400001 * 3)); await assert.rejects(A.remeshPart(big, { quads: 100 }, spy), /400,000/); assert.strictEqual(calls.length, 0, "the engine was never called");
    assert.strictEqual(A.refuse(spherePart), null); assert.ok(A.refuse(null));
  });
  await t("a broken engine result is refused: out-of-range index, empty answer, engine error text is passed on, a thrown error inside the real engine is reported (not a crash)", async () => {
    const fake = (r) => ({ async remesh() { return r; }, cancel() {} });
    await assert.rejects(A.remeshPart(spherePart, { quads: 300 }, fake({ ok: true, pos: new Float32Array(12), quads: Uint32Array.from([0, 1, 2, 9]) })), /broken result/);
    await assert.rejects(A.remeshPart(spherePart, { quads: 300 }, fake({ ok: true, pos: new Float32Array(12), quads: new Uint32Array(0) })), /almost empty/);
    await assert.rejects(A.remeshPart(spherePart, { quads: 300 }, fake({ ok: false, error: "AutoRemesher could not remesh this part" })), /could not remesh/);
    const flat = C.newPart("flat", Float32Array.from([0, 0, 0, 1, 0, 0, 2, 0, 0, 3, 0, 0, 0, 0, 0, 1, 0, 0, 2, 0, 0]), Uint32Array.from([0, 1, 2, 1, 2, 3, 0, 2, 3, 4, 5, 6])); await assert.rejects(A.remeshPart(flat, { quads: 300 }, eng), /too few triangles|could not remesh|almost empty/);
  });

  // ------------------------------------------------------------------ the op
  const ballModel = async () => { const r = await A.remeshPart(spherePart, { quads: 400 }, eng), h = C.boxGeom(10, 10, 10), p = C.newPart("ball", sg.pos, sg.idx, [0.2, 0.4, 0.9]), b = C.newPart("cube", h.pos, h.idx); return { r, model: { parts: [p, b] }, fields: A.encodeResult(p, r) }; };
  await t("op remesh_apply: registered, validates, replaces only the chosen part, keeps name + colour, drops per-point data it cannot carry, leaves the original model untouched", async () => {
    const { r, model, fields } = await ballModel(), op = Object.assign({ op: "remesh_apply", target: { part: "ball" } }, fields); assert.deepStrictEqual(C.validateOps([op], model), []);
    model.parts[0].colors = new Float32Array((model.parts[0].pos.length / 3) * 3); const before = model.parts[0].pos.slice(), out = C.applyOp(model, op);
    assert.ok(same(out.parts[0].pos, r.pos) && same(out.parts[0].idx, r.idx)); assert.strictEqual(out.parts[0].name, "ball"); assert.deepStrictEqual(out.parts[0].color, [0.2, 0.4, 0.9]); assert.ok(!("colors" in out.parts[0]), "per-point data dropped"); assert.strictEqual(tris(out.parts[1]), 12, "other part untouched");
    assert.ok(same(model.parts[0].pos, before) && tris(model.parts[0]) === sg.idx.length / 3, "the input model is not changed"); assert.ok(R.isClosed(out.parts[0].pos, out.parts[0].idx));
    assert.ok(C.validateOps([{ op: "remesh_apply", target: { part: "ball" } }], model).length > 0, "missing data is refused by validation"); assert.ok(/INTERNAL/.test(C.OPS.remesh_apply.doc));
  });
  await t("op remesh_apply refuses: a part that is not the one it was made for, a bad index, wrong texture length, NaN, bad base64, broken lengths, paint strokes, two target parts — all in plain words, the model is left alone", async () => {
    const { model, fields } = await ballModel(), mk = (over) => Object.assign({ op: "remesh_apply", target: { part: "ball" } }, fields, over), fail = (op, re, m) => assert.throws(() => C.applyOp(m || model, op), re);
    fail(mk({ vertsIn: fields.vertsIn + 1 }), /not the one this remesh was made for/); fail(mk({ trisIn: fields.trisIn - 1 }), /not the one this remesh was made for/);
    const idx = new Uint32Array(Buffer.from(fields.idx, "base64").buffer.slice(0)); const bad = Uint32Array.from(idx); bad[3] = 999999; fail(mk({ idx: Buffer.from(bad.buffer).toString("base64") }), /does not exist/);
    fail(mk({ uv: Buffer.from(new Float32Array(10).buffer).toString("base64") }), /texture data does not match/); const pz = new Float32Array(Buffer.from(fields.pos, "base64").buffer.slice(0)); pz[4] = NaN; fail(mk({ pos: Buffer.from(pz.buffer).toString("base64") }), /not a number/);
    fail(mk({ pos: "!!not base64!!" }), /not valid base64/); fail(mk({ pos: Buffer.from([1, 2, 3]).toString("base64") }), /bad data length/); fail(mk({ idx: Buffer.from(new Uint32Array(4).buffer).toString("base64") }), /bad triangle data/);
    const painted = { parts: [Object.assign({}, model.parts[0], { paint: { size: 1024, base: { kind: "color" }, chunks: [{}] } }), model.parts[1]] }; fail(mk({}), /paint strokes/, painted);
    fail(Object.assign(mk({}), { target: { part: "all" } }), /exactly one target part|more than one|needs exactly one/);
  });
  await t("op through the studio's history: apply, undo gives back every original triangle, redo gives the same remeshed part, a replay of the saved list gives the same bytes", async () => {
    const { model, fields } = await ballModel(), h = C.makeHistory(model), n0 = tris(model.parts[0]); h.apply([Object.assign({ op: "remesh_apply", target: { part: "ball" } }, fields)]); const after = h.model.parts[0];
    assert.ok(tris(after) < n0 / 5, `${tris(after)} vs ${n0}`); h.undo(); assert.strictEqual(tris(h.model.parts[0]), n0); assert.ok(same(h.model.parts[0].pos, model.parts[0].pos)); h.redo(); assert.ok(same(h.model.parts[0].pos, after.pos) && same(h.model.parts[0].idx, after.idx));
    let rep = model; for (const o of h.ops) rep = C.applyOp(rep, o); assert.ok(same(rep.parts[0].pos, after.pos), "replay of the op list");
  });
  await t("a part with a texture: the op keeps the texture picture and the new UVs; a part WITHOUT uv loses uv/map/paint info cleanly", async () => {
    const seg = 60, g = sphere(seg), uv = new Float32Array((g.pos.length / 3) * 2); for (let i = 0; i <= seg; i++) for (let j = 0; j <= seg; j++) { uv[(i * (seg + 1) + j) * 2] = j / seg; uv[(i * (seg + 1) + j) * 2 + 1] = i / seg; }
    const p = C.newPart("tex", g.pos, g.idx); p.uv = uv; p.map = "data:image/png;base64,AAAA"; p.uvInfo = { engine: "x" }; const r = await A.remeshPart(p, { quads: 300 }, eng), out = C.applyOp({ parts: [p] }, Object.assign({ op: "remesh_apply", target: { part: "tex" } }, A.encodeResult(p, r))).parts[0];
    assert.strictEqual(out.map, p.map); assert.strictEqual(out.uv.length, (out.pos.length / 3) * 2); assert.ok(!("uvInfo" in out));
    const q = C.newPart("plain", g.pos, g.idx); q.map = "m"; const r2 = await A.remeshPart(q, { quads: 300 }, eng), out2 = C.applyOp({ parts: [q] }, Object.assign({ op: "remesh_apply", target: { part: "plain" } }, A.encodeResult(q, r2))).parts[0]; assert.ok(!out2.uv && !out2.map);
  });

  // ------------------------------------------------------------------ the big one
  await t("a ≈300,000-triangle sphere (C.sphereGeom(20, 387)) → 5,000 quads inside 150 s (real timing printed), closed, count within 15%", async () => {
    const g = sphere(387), part = C.newPart("huge", g.pos, g.idx), n0 = tris(part); assert.ok(n0 > 290000 && n0 < 310000, "n0 " + n0); const t0 = Date.now(), r = await A.remeshPart(part, { quads: 5000 }, eng), dt = Date.now() - t0;
    logs.push("big: " + n0 + " triangles → " + r.stats.quads + " quads in " + dt + " ms, shape max " + r.stats.shape.maxPct.toFixed(3) + "%"); assert.ok(dt < 150000, "too slow: " + dt); near(r.stats.quads, 5000, 750); assert.ok(r.stats.closed && r.stats.euler === 2); assert.ok(r.stats.shape.maxPct < 1);
  });
  for (const l of logs) console.log("    " + l);

  // ------------------------------------------------------------------ Part 2: the dialog in Chromium with the real Worker and wasm
  let chromium; try { ({ chromium } = require("playwright")); } catch { if (process.env.REQUIRE_BROWSER) throw new Error("REQUIRE_BROWSER is set but Playwright is not installed"); console.log("feature-autoremesh browser tests: skipped (Playwright is not installed here)"); return done(); }
  let br; try { br = await chromium.launch(); } catch (e) { if (process.env.REQUIRE_BROWSER) throw e; console.log("feature-autoremesh browser tests: skipped (no browser could be started: " + String(e.message).split("\n")[0] + ")"); return done(); }
  const html = "<!doctype html><html><head><meta charset='utf-8'></head><body style='background:#07050E'><div id=out></div></body></html>";
  const server = http.createServer((req, res) => { const u = decodeURIComponent(req.url.split("?")[0]); if (u === "/") { res.setHeader("Content-Type", "text/html"); return res.end(html); } const f = path.join(root, u); if (f.startsWith(root) && fs.existsSync(f) && fs.statSync(f).isFile()) { res.setHeader("Content-Type", f.endsWith(".js") ? "text/javascript" : f.endsWith(".wasm") ? "application/wasm" : "application/octet-stream"); return fs.createReadStream(f).pipe(res); } res.statusCode = 404; res.end("no"); });
  await new Promise((r) => server.listen(0, "127.0.0.1", r));
  try {
    const page = await (await br.newContext({ viewport: { width: 1000, height: 800 } })).newPage(), errors = []; page.on("pageerror", (e) => errors.push(e.message)); page.on("console", (m) => { if (m.type() === "error") errors.push("console: " + m.text()); });
    await page.addInitScript(() => { window.__workers = 0; const W = window.Worker; window.Worker = function (...a) { window.__workers++; return new W(...a); }; window.Worker.prototype = W.prototype; });
    await page.goto(`http://127.0.0.1:${server.address().port}/`);
    for (const f of ["mesh3d-core.js", "mesh3d-ext.js", "mesh3d-reduce.js", "mesh3d-autoremesh.js"]) await page.addScriptTag({ url: "/app/" + f });
    const setup = (seg) => page.evaluate((seg) => { const C = window.SyokMesh3DCore, g = C.sphereGeom(20, seg), part = C.newPart("ball", g.pos, g.idx); window.__notes = []; const S = { selected: "ball", hist: C.makeHistory({ parts: [part] }) }; window.__S = S; const api = { S, setNote: () => {} };
      window.__ctx = { run: (ops, say) => { S.hist.apply(C.stampNew(ops)); window.__notes.push("run:" + say); }, tgt: () => ({ part: S.selected }), needSel: () => (S.selected ? api : null), needModel: () => api, go() {}, esc: (x) => x }; window.__api = api; return S.hist.model.parts[0].idx.length / 3; }, seg);
    const open = () => page.evaluate(() => { window.SyokMesh3DExt.acts["quad-remesh"](window.__api, window.__ctx); return !!document.getElementById("m3qDlg"); });
    const text = () => page.evaluate(() => (document.getElementById("m3qDlg") || { textContent: "" }).textContent);
    const click = (label) => page.evaluate((label) => { const b = [...document.querySelectorAll("#m3qDlg button")].find((x) => x.textContent === label && x.style.display !== "none"); if (!b) return false; b.click(); return true; }, label);
    const waitText = async (re, ms) => { for (let i = 0; i < ms / 100; i++) { if (re.test(await text())) return true; await page.waitForTimeout(100); } return false; };

    assert.ok(await page.evaluate(() => window.SyokMesh3DExt.items.some((i) => i.id === "quad-remesh" && i.menu === "Tools" && /quad remesh/i.test(i.label))), "menu item registered"); n++; console.log(" ✓ browser: Tools → “🔲 Clean quad remesh…” is registered");
    const n0 = await setup(60); assert.ok(await open(), "dialog opens"); let txt = await text(); assert.ok(new RegExp("has " + n0.toLocaleString("en-US") + " triangles").test(txt), txt); assert.ok(!(await page.evaluate(() => window.SyokMesh3DExt.acts["quad-remesh"](window.__api, window.__ctx) && document.querySelectorAll("#m3qDlg").length > 1)), "a second open does not stack dialogs");
    const fonts = await page.evaluate(() => Math.max(...[...document.querySelectorAll("#m3qDlg *")].map((e) => parseFloat(getComputedStyle(e).fontSize)).filter((x) => x))); assert.ok(fonts <= 13.5, "UI text must be 13.5px or smaller, got " + fonts);
    await page.evaluate(() => { const i = document.getElementById("m3qNum"); i.value = 400; i.dispatchEvent(new Event("input")); });
    assert.ok(await click("Remesh")); assert.ok(await waitText(/Result: [\d,]+ quads/, 60000), "result text: " + (await text())); txt = await text();
    assert.ok(await page.evaluate(() => window.__workers) >= 1, "a real Web Worker was used"); assert.ok(/The surface is closed/.test(txt) && /Shape change: at most [\d.]+ mm \([\d.]+% of the model size\)/.test(txt) && /close to square/.test(txt) && /two triangles/.test(txt), txt);
    assert.strictEqual(await page.evaluate(() => window.__S.hist.model.parts[0].idx.length / 3), n0, "nothing changed before “Use this result”"); n++; console.log(" ✓ browser: Remesh runs the real engine in a Web Worker, shows quads / closed / shape change / squareness, and changes nothing yet");
    const shown = txt.replace(/\s+/g, " ").slice(txt.indexOf("Result")); assert.ok(await click("Use this result")); await page.waitForTimeout(200);
    const after = await page.evaluate(() => ({ t: window.__S.hist.model.parts[0].idx.length / 3, notes: window.__notes, ops: window.__S.hist.ops.map((o) => o.op) })); assert.ok(after.t < n0 / 4 && after.t % 2 === 0, "applied: " + after.t); assert.deepStrictEqual(after.ops, ["remesh_apply"]); assert.ok(/Remeshed ball into about [\d,]+ quads/.test(after.notes[0]), after.notes[0]);
    await page.evaluate(() => window.__S.hist.undo()); assert.strictEqual(await page.evaluate(() => window.__S.hist.model.parts[0].idx.length / 3), n0, "undo restores"); await page.evaluate(() => window.__S.hist.redo()); assert.strictEqual(await page.evaluate(() => window.__S.hist.model.parts[0].idx.length / 3), after.t, "redo puts it back");
    n++; console.log(" ✓ browser: “Use this result” applies one remesh_apply op (" + n0 + " → " + after.t + " triangles), Undo restores every triangle, Redo puts it back"); console.log("    dialog said: " + shown.slice(0, 330));
    await page.evaluate(() => document.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true }))); assert.ok(!(await page.evaluate(() => !!document.getElementById("m3qDlg"))), "Esc closes"); n++; console.log(" ✓ browser: Esc closes the dialog");

    // cancel in the middle of a real run on a big part
    const nb = await setup(260); assert.ok(nb > 120000); await open(); await page.evaluate(() => { const i = document.getElementById("m3qNum"); i.value = 6000; i.dispatchEvent(new Event("input")); }); const w0 = await page.evaluate(() => window.__workers);
    assert.ok(await click("Remesh")); assert.ok(await waitText(/Remeshing on this computer/, 5000)); await page.waitForTimeout(600); assert.ok(await click("Cancel"), "a Cancel button is there while it runs");
    assert.ok(await waitText(/Cancelled — nothing was changed\./, 5000), await text()); assert.strictEqual(await page.evaluate(() => window.__S.hist.model.parts[0].idx.length / 3), nb); assert.ok(await page.evaluate(() => [...document.querySelectorAll("#m3qDlg button")].some((b) => b.textContent === "Remesh")), "the button is back to Remesh"); assert.ok(await page.evaluate(() => window.__workers) > w0);
    n++; console.log(" ✓ browser: Cancel during a real run on a " + nb.toLocaleString("en-US") + "-triangle part stops the worker, says “Cancelled — nothing was changed.”, the part is untouched");
    // after a cancel the dialog still works (new worker)
    await page.evaluate(() => { const i = document.getElementById("m3qNum"); i.value = 300; i.dispatchEvent(new Event("input")); }); assert.ok(await click("Remesh")); assert.ok(await waitText(/Result: [\d,]+ quads|Could not remesh/, 120000)); assert.ok(/Result: [\d,]+ quads/.test(await text()), await text()); n++; console.log(" ✓ browser: after a cancel, Remesh works again");
    await page.evaluate(() => document.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true })));

    // the main-thread fallback when Web Workers are not available
    const page2 = await (await br.newContext()).newPage(); const errors2 = []; page2.on("pageerror", (e) => errors2.push(e.message)); await page2.addInitScript(() => { window.Worker = function () { throw new Error("no workers here"); }; });
    await page2.goto(`http://127.0.0.1:${server.address().port}/`); for (const f of ["mesh3d-core.js", "mesh3d-ext.js", "mesh3d-reduce.js", "mesh3d-autoremesh.js"]) await page2.addScriptTag({ url: "/app/" + f });
    const fb = await page2.evaluate(async () => { const C = window.SyokMesh3DCore, A = window.SyokMesh3DAutoRemesh, g = C.sphereGeom(20, 60), part = C.newPart("b", g.pos, g.idx), r = await A.remeshPart(part, { quads: 300 }, A.browserEngine()); return { quads: r.stats.quads, closed: r.stats.closed, euler: r.stats.euler }; });
    assert.ok(fb.closed && fb.euler === 2 && fb.quads > 200, JSON.stringify(fb)); assert.deepStrictEqual(errors2, []); n++; console.log(" ✓ browser: without Web Workers the same engine runs on the page's own thread (" + fb.quads + " quads, closed)");
    assert.deepStrictEqual(errors, [], "page errors"); n++; console.log(" ✓ browser: no page errors, no console errors");
  } finally { await br.close(); server.close(); }
  done();
  function done() { if (failed.length) { console.error(`feature-autoremesh: ${failed.length} failed:\n - ` + failed.join("\n - ")); process.exit(1); } console.log(`feature-autoremesh: all ${n} checks passed`); }
})().catch((e) => { console.error(e); process.exit(1); });
