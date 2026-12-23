// 🧊 3D Studio "Pro" core: the extra maths (cuts, joins, shape library, print check, exports). Run: node test/mesh3d-pro-core.test.cjs
// Pure Node, no browser. The rule behind most checks: a shape the studio makes, and the result of any cut or join of closed
// solids, must be ONE clean closed surface — every edge shared by exactly two triangles that run along it in opposite directions,
// no triangle with two corners at the same place — and must have exactly the volume the geometry says.
const assert = require("assert"), path = require("path");
// M3_ROOT=<folder holding app/> runs the same checks on another copy of the files — e.g. the ones downloaded from the live site.
const APP = path.join(process.env.M3_ROOT ? path.resolve(process.env.M3_ROOT) : path.join(__dirname, ".."), "app");
const C = require(path.join(APP, "mesh3d-core.js"));
const P = require(path.join(APP, "mesh3d-pro-core.js"));
// M3_ALL=1 runs every check even after one fails (to see all failures at once); normally the first failure stops the run.
const ALL = []; // every check, so the ones about cutting can be run a second time with the Manifold engine switched on (bottom of this file)
let n = 0, failed = 0; const t = (name, fn) => { if (!ALL.some((c) => c[1] === fn)) ALL.push([name, fn]); try { fn(); n++; console.log(" ✓", name); } catch (e) { if (!process.env.M3_ALL) throw e; failed++; console.log(" ✗", name, "—", String(e.message).split("\n")[0].slice(0, 220)); } };
const near = (a, b, tol, msg) => assert.ok(Math.abs(a - b) <= tol, `${msg || ""} expected ${b} got ${a}`);
const bad = (g) => { if (!g.idx.length) return 0; const e = P.edgeStats(g); return e.open + e.nonManifold + e.degenerate + e.flipped; };
const clean = (g, label) => { const e = P.edgeStats(g); assert.deepStrictEqual({ open: e.open, nonManifold: e.nonManifold, degenerate: e.degenerate, flipped: e.flipped }, { open: 0, nonManifold: 0, degenerate: 0, flipped: 0 }, label + " must be one clean closed surface"); };
const shift = (g, x, y, z) => { const pos = new Float32Array(g.pos); for (let i = 0; i < pos.length; i += 3) { pos[i] += x; pos[i + 1] += y; pos[i + 2] += z; } return { pos, idx: g.idx }; };
const plate = () => { const g = C.boxGeom(120, 4, 120), p = C.newPart("base plate", g.pos, g.idx); for (let i = 1; i < p.pos.length; i += 3) p.pos[i] += 2; return p; }; // what "New project" starts with: 120 × 4 × 120 mm, sitting on the floor
// run(): what the screen does — steps made now are marked with the shape version first. run(ops, start, "as saved"): a saved list, replayed exactly as it is.
const run = (ops0, start, asSaved) => { const ops = asSaved ? ops0 : C.stampNew(ops0.map((o) => ({ ...o }))); let m = start || { parts: [plate()] }; for (const op of ops) { assert.deepStrictEqual(C.validateOps([op], m), [], "valid: " + JSON.stringify(op)); m = C.applyOp(m, op); } return m; };
const part = (m, name) => m.parts.find((p) => p.name === name);
const vol = (p) => P.volumeOf(p);
const PLATE = 120 * 4 * 120;

// ------------------------------------------------------------------ the shape library
t("every library shape is one clean closed solid, faces outwards, and passes the studio's own print check", () => {
  for (const kind of Object.keys(P.KINDS)) {
    const m = run([{ op: "add_model", kind }]), p = m.parts[1];
    clean(p, "library shape “" + kind + "”");
    assert.ok(vol(p) > 0, kind + " faces outwards (positive volume)");
    const r = P.printCheck({ parts: [p] });
    assert.deepStrictEqual(r.issues.filter((i) => i.level !== "info"), [], kind + " has no print-check problems");
  }
  for (const shape of ["box", "cylinder", "sphere", "cone"]) {
    const p = run([{ op: "add_shape", shape, y: 30 }]).parts[1];
    clean(p, "basic shape “" + shape + "”"); assert.ok(vol(p) > 0, shape + " faces outwards");
    assert.deepStrictEqual(P.printCheck({ parts: [p] }).issues.filter((i) => i.level !== "info"), [], shape + " has no print-check problems (the ball and cone used to carry zero-area triangles)");
  }
});
t("stairs: one solid with exactly the volume of its steps", () => {
  for (const [steps, w, d, h] of [[5, 30, 10, 6], [2, 12, 5, 3], [40, 20, 4, 2]]) {
    const p = run([{ op: "add_model", kind: "stairs", steps, width: w, depth: d, height: h }]).parts[1], b = C.partBox(p);
    clean(p, steps + " stairs"); near(vol(p), (w * d * h * steps * (steps + 1)) / 2, 1e-2 * steps * steps, "stairs volume");
    near(b.size[0], w, 1e-3); near(b.size[1], steps * h, 1e-3); near(b.size[2], steps * d, 1e-3); near(b.min[1], 0, 1e-4, "stairs stand on the floor");
  }
});
t("3D text: every character of the font is a clean solid; letters that only met at a corner are now bridged", () => {
  const chars = "ABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789-.!?:+/&";
  for (const ch of chars) { const g = P.textGeom(ch, 14, 3); clean(g, "letter “" + ch + "”"); assert.ok(vol(g) > 0, ch + " faces outwards"); }
  const word = P.textGeom("SYOK 3D", 12, 3), b = P.boxOfPos(word.pos); clean(word, "the words SYOK 3D");
  near(b.size[1], 12, 1e-3, "letter height"); near(b.size[2], 3, 1e-4, "thickness"); near(b.size[0], (7 * 6 - 1) * (12 / 7), 1e-3, "7 characters wide");
  // X is five pixels that touch only at corners: it must come out as ONE piece (it used to be loose boxes)
  assert.strictEqual(P.components(P.textGeom("X", 14, 3)).length, 1, "the letter X is one connected piece");
  assert.strictEqual(P.components(P.textGeom("K", 14, 3)).length, 1, "the letter K is one connected piece");
  assert.strictEqual(P.components(P.textGeom("!", 14, 3)).length, 2, "an exclamation mark is two pieces (stroke and dot)");
  assert.strictEqual(P.components(P.textGeom("O", 14, 3)).length, 1, "the letter O is one ring");
  assert.throws(() => P.textGeom("   ", 12, 3), /Type some text/);
  assert.ok(P.textGeom("A".repeat(60), 12, 3).idx.length / 3 < 28000, "text is cut off at 40 characters and stays within the cutting limit");
});
t("star and bolt: the walls used to face inwards while the caps faced outwards; now every face agrees", () => {
  const star = P.KINDS.star.make({}), bolt = P.KINDS.bolt.make({}), hex = P.KINDS.nut.make({ bore: 0 });
  for (const [g, name] of [[star, "star"], [bolt, "bolt"], [hex, "solid hexagon"]]) { assert.strictEqual(P.edgeStats(g).flipped, 0, name + ": no face is turned the wrong way"); assert.ok(vol(g) > 0, name + " faces outwards"); }
  near(vol(hex), (Math.sqrt(3) / 2) * 13 * 13 * 6, 2, "hexagon prism volume (across flats 13, thick 6)");
});
t("gridSolid: filled cells become one surface with no walls between neighbours", () => {
  const L = P.gridSolid([0, 10, 20], [0, 10, 20], (i, j) => !(i === 1 && j === 1), 0, 5); // an L of three cells
  clean(L, "L shape"); near(Math.abs(vol(L)), 3 * 10 * 10 * 5, 1e-3, "L volume"); assert.strictEqual(L.idx.length / 3, 3 * 4 + 8 * 2, "front + back per cell, 8 outside walls, no inside walls");
});
t("thread: a threaded rod is one clean closed right-hand solid of exactly the asked size, pitch and depth, with the volume its profile says", () => {
  // sturdy sizes (also checked by the print check below) and fine ones (pitch 1, 0.8 and the smallest allowed, 0.2: the geometry
  // must be just as exact; their ridges are honestly too thin to print, so the print check is not asked about them)
  const FINE = [{ radius: 4, pitch: 1, length: 10 }, { radius: 3, pitch: 0.8, length: 8 }, { radius: 2, pitch: 0.2, length: 5 }];
  for (const o of [{}, { pitch: 2.5 }, { radius: 10, pitch: 3, length: 40 }, { radius: 6, pitch: 2, length: 12, depth: 0.6 }, { radius: 3, pitch: 2, length: 7.3 }, ...FINE]) {
    const R = o.radius || 4, Pt = o.pitch || 2, L = o.length || 20, d = o.depth || 0.4 * Pt, label = "thread " + JSON.stringify(o);
    const p = run([{ op: "add_model", kind: "thread", x: 0, y: 0, z: 0, ...o }], { parts: [] }).parts[0], b = C.partBox(p);
    clean(p, label); assert.ok(vol(p) > 0, label + " faces outwards"); assert.strictEqual(P.components(p).length, 1, label + " is one piece");
    near(b.size[0], 2 * R, 1e-4, label + " width = 2 × radius"); near(b.size[2], 2 * R, 1e-4, label + " depth = 2 × radius"); near(b.size[1], L, 1e-4, label + " length"); near(b.min[1], 0, 1e-6, label + " stands on the floor");
    // every point is on the axis (the two end centres), at the full radius, at the groove bottom, or in between
    const rs = []; for (let i = 0; i < p.pos.length; i += 3) rs.push(Math.hypot(p.pos[i], p.pos[i + 2]));
    const ring = rs.filter((r) => r > 1e-6); assert.strictEqual(rs.length - ring.length, 2, label + ": only the two end centres lie on the axis");
    near(Math.max(...ring), R, 1e-4, label + " crest radius"); near(Math.min(...ring), R - d, 1e-4, label + " root radius = radius − depth");
    // the ridges are exactly one pitch apart: on the +x side, each crest starts one pitch above the one before
    const crest = []; for (let i = 0; i < p.pos.length; i += 3) if (Math.abs(p.pos[i + 2]) < 1e-5 && p.pos[i] > 0 && Math.abs(p.pos[i] - R) < 1e-4) crest.push(p.pos[i + 1]);
    crest.sort((u, v) => u - v); const starts = crest.filter((y, i) => i === 0 || y - crest[i - 1] > Pt / 2);
    assert.ok(starts.length >= Math.floor(L / Pt) - 1, label + ": a crest on the +x side for (nearly) every turn: " + starts.length);
    for (let i = 2; i < starts.length; i++) near(starts[i] - starts[i - 1], Pt, 1e-4, label + " ridge spacing");
    // right-hand: turning a quarter turn the way a right-hand rule round +y turns (+x towards −z), the ridge has climbed a quarter pitch
    const back = []; for (let i = 0; i < p.pos.length; i += 3) if (Math.abs(p.pos[i]) < 1e-5 && p.pos[i + 2] < 0 && Math.abs(-p.pos[i + 2] - R) < 1e-4) back.push(p.pos[i + 1]);
    back.sort((u, v) => u - v); const bStarts = back.filter((y, i) => i === 0 || y - back[i - 1] > Pt / 2), mid = starts[Math.floor(starts.length / 2)], nextB = bStarts.find((y) => y > mid);
    near(nextB - mid, Pt / 4, 1e-4, label + " is right-handed (a left-hand thread would climb three quarters of a pitch here)");
    // the ends: the ridge has faded right down, so every point of each flat end's rim is at the groove bottom (no knife-edge ridge)
    const rim = []; for (let i = 0; i < p.pos.length; i += 3) { const y = p.pos[i + 1], r = Math.hypot(p.pos[i], p.pos[i + 2]); if (r > 1e-6 && (y < 1e-6 || y > L - 1e-6)) rim.push(r); }
    assert.ok(rim.length >= 48, label + " has two end rims"); near(Math.min(...rim), R - d, 1e-4, label + " end rim (smallest)"); near(Math.max(...rim), R - d, 1e-4, label + " end rim (largest): the ridge must not reach the flat end");
    // volume, exactly: a quarter of each turn at the full radius, a quarter at the root, half on straight slopes, drawn with N flat
    // sides (k), so the mean r² is r2. Over the last F = min(pitch / 2, length / 4) at each end the ridge fades to the root: at
    // fade level f (1 at the end, 0 at F) the groove depth used is max(profile, f), giving a mean r² of
    //   I(f) = (¼ + ½f)(R − d f)² + ¼(R − d)² + ½[a(1) − a(f)], with a(p) = R²p − R d p² + d² p³ / 3,
    // and its average over f is s (below). Expected volume = k · (r2 · (L − 2F) + s · 2F).
    const N = 4 * Math.round(Math.min(96, Math.max(24, (2 * Math.PI * R) / 0.6)) / 4), k = (N / 2) * Math.sin((2 * Math.PI) / N), r2 = 0.25 * R * R + 0.25 * (R - d) ** 2 + 0.5 * (R * R + R * (R - d) + (R - d) ** 2) / 3, F = Math.min(Pt / 2, L / 4);
    const a = (q) => R * R * q - R * d * q * q + (d * d * q ** 3) / 3, sAvg = 0.25 * (R * R - R * d + (d * d) / 3) + 0.5 * ((R * R) / 2 - (2 * R * d) / 3 + (d * d) / 4) + 0.25 * (R - d) ** 2 + 0.5 * (a(1) - ((R * R) / 2 - (R * d) / 3 + (d * d) / 12));
    near(vol(p), k * (r2 * (L - 2 * F) + sAvg * 2 * F), 5e-3 * Math.PI * R * R * L, label + " volume");
    if (!FINE.includes(o)) assert.deepStrictEqual(P.printCheck({ parts: [p] }).issues.filter((i) => i.level !== "info"), [], label + " has no print-check problems");
  }
  const t15 = P.KINDS.thread.make({}), t2 = P.KINDS.thread.make({ pitch: 3 });
  assert.notStrictEqual(t15.idx.length, t2.idx.length, "a different pitch gives a different triangle layout"); assert.ok(t2.idx.length < t15.idx.length, "a coarser thread needs fewer triangles");
  { const b = P.boxOfPos(t15.pos); near(b.size[1], 20, 1e-4); let rmin = Infinity; for (let i = 0; i < t15.pos.length; i += 3) { const r = Math.hypot(t15.pos[i], t15.pos[i + 2]); if (r > 1e-6 && (t15.pos[i + 1] < 1e-6 || t15.pos[i + 1] > 20 - 1e-6) && r < rmin) rmin = r; } near(rmin, 4 - 0.8, 1e-4, "the default (pitch 2, depth 0.4 × pitch = 0.8) ends at the groove bottom, no sharp ridge cut off by the flat end"); }
  assert.ok(t15.idx.length / 3 <= 5000, "the default thread stays light (" + t15.idx.length / 3 + " triangles), so the print check also looks for thin walls");
  assert.throws(() => run([{ op: "add_model", kind: "thread", radius: 3, depth: 3 }]), /smaller than the radius/);
  assert.throws(() => run([{ op: "add_model", kind: "thread", pitch: 0.1 }]), /at least 0\.2 mm/);
  assert.throws(() => run([{ op: "add_model", kind: "thread", length: -5 }]), /length must be more than 0/);
  assert.throws(() => run([{ op: "add_model", kind: "thread", radius: 40, pitch: 0.2, length: 300 }]), /too fine/);
  assert.ok(C.validateOps([{ op: "add_model", kind: "thread", pitch: "fine" }], { parts: [plate()] })[0].includes("add_model.pitch must be a number"));
});

// ------------------------------------------------------------------ cuts and joins: everyday cases
t("join: a box standing exactly on the base plate (touching faces) → one clean solid, exact volume", () => {
  const m = run([{ op: "add_shape", shape: "box", name: "cube", width: 40, height: 40, depth: 40, y: 24 }, { op: "boolean", target: { part: "base plate" }, mode: "union", with: "cube" }]);
  assert.strictEqual(m.parts.length, 1); clean(m.parts[0], "plate + cube"); near(vol(m.parts[0]), PLATE + 64000, 0.5, "volume");
  assert.strictEqual(P.printCheck(m).ok, true, "print check passes");
});
t("join: every library shape placed on the base plate → clean solid that passes the print check", () => {
  for (const kind of Object.keys(P.KINDS)) {
    const name = kind.replace("_", " "), m = run([{ op: "add_model", kind, x: 0, y: 4, z: 0 }, { op: "boolean", target: { part: "base plate" }, mode: "union", with: name }]);
    assert.strictEqual(m.parts.length, 1, kind + ": joined into one part"); clean(m.parts[0], "plate + " + kind);
    const r = P.printCheck(m); assert.strictEqual(r.errors, 0, kind + " on the plate: print check errors " + JSON.stringify(r.issues));
  }
});
t("join: shapes that do not touch come back exactly as they went in", () => {
  const m0 = run([{ op: "add_model", kind: "gear" }]), tris = m0.parts[0].idx.length / 3 + m0.parts[1].idx.length / 3;
  const m = run([{ op: "boolean", target: { part: "base plate" }, mode: "union", with: "gear" }], m0);
  assert.strictEqual(m.parts[0].idx.length / 3, tris, "no triangle was cut (this used to turn 1,036 triangles into 27,924 broken ones)"); clean(m.parts[0], "plate and separate gear");
  near(vol(m.parts[0]), vol(m0.parts[0]) + vol(m0.parts[1]), 0.01, "volume");
});
t("hollow + drain hole + join (three cuts in a row on the same part) stays a clean solid", () => {
  const m = run([{ op: "add_shape", shape: "box", name: "cube", width: 40, height: 40, depth: 40, y: 24 }, { op: "hollow", target: { part: "cube" }, wall: 2, drain: 3 }]);
  clean(part(m, "cube"), "hollow cube with drain");
  const inner = 36 * 36 * 36, cylN = (24 / 2) * Math.sin((2 * Math.PI) / 24) * 9; // a 24-sided hole of radius 3
  near(vol(part(m, "cube")), 64000 - inner - cylN * 2, 1, "shell volume = cube − cavity − the drain through the 2 mm wall");
  const j = run([{ op: "boolean", target: { part: "base plate" }, mode: "union", with: "cube" }], m);
  clean(j.parts[0], "plate + hollow cube"); near(vol(j.parts[0]), PLATE + vol(part(m, "cube")), 1, "volume after the join");
});
t("hole: round, square and ball cuts, through and blind, along each axis", () => {
  const cyl24 = (r) => 20 * r * r * Math.sin((2 * Math.PI) / 40); // area of the 40-sided hole the tool makes
  let m = run([{ op: "hole", target: { part: "base plate" }, shape: "cylinder", radius: 5 }]);
  clean(m.parts[0], "plate with a round hole"); near(vol(m.parts[0]), PLATE - cyl24(5) * 4, 0.5, "round hole volume");
  m = run([{ op: "hole", target: { part: "base plate" }, shape: "box", width: 20, height: 4, depth: 20, y: 2 }]);
  clean(m.parts[0], "plate with a square window (cut faces level with the plate's own faces)"); near(vol(m.parts[0]), PLATE - 1600, 0.5, "square window volume");
  m = run([{ op: "hole", target: { part: "base plate" }, shape: "box", width: 20, height: 2, depth: 20, y: 3 }]);
  clean(m.parts[0], "plate with a pocket"); near(vol(m.parts[0]), PLATE - 800, 0.5, "pocket volume");
  m = run([{ op: "hole", target: { part: "base plate" }, shape: "sphere", radius: 6, y: 4 }]);
  clean(m.parts[0], "plate with a ball dent"); assert.ok(vol(m.parts[0]) < PLATE && vol(m.parts[0]) > PLATE - 500);
  m = run([{ op: "hole", target: { part: "base plate" }, shape: "cylinder", radius: 1, axis: "x" }, { op: "hole", target: { part: "base plate" }, shape: "cylinder", radius: 1, axis: "z" }, { op: "hole", target: { part: "base plate" }, shape: "cylinder", radius: 4, axis: "y", x: 30, z: 30 }]);
  clean(m.parts[0], "plate drilled along x, z and y (the x and z holes cross)");
  assert.throws(() => run([{ op: "hole", target: { part: "base plate" }, shape: "box", width: 500, height: 500, depth: 500 }]), /remove all/);
  assert.ok(C.validateOps([{ op: "hole", target: { part: "base plate" }, shape: "pyramid" }], { parts: [plate()] })[0].includes("cylinder, box or sphere"));
});
t("combine: subtract, intersect, keep_tool, and the wrong-name / same-part errors", () => {
  const two = [{ op: "add_shape", shape: "box", name: "a", width: 20, height: 20, depth: 20, x: 0, y: 30, z: 0 }, { op: "add_shape", shape: "box", name: "b", width: 20, height: 20, depth: 20, x: 10, y: 35, z: 5 }];
  let m = run([...two, { op: "boolean", target: { part: "a" }, mode: "intersect", with: "b" }]);
  clean(part(m, "a"), "overlap"); near(vol(part(m, "a")), 10 * 15 * 15, 0.1, "overlap volume"); assert.ok(!part(m, "b"), "the second part is used up");
  m = run([...two, { op: "boolean", target: { part: "a" }, mode: "subtract", with: "b", keep_tool: true }]);
  clean(part(m, "a"), "a minus b"); near(vol(part(m, "a")), 8000 - 2250, 0.1); assert.ok(part(m, "b"), "keep_tool keeps the second part");
  m = run([...two, { op: "boolean", target: { part: "a" }, mode: "union", with: "b" }]); near(vol(part(m, "a")), 16000 - 2250, 0.1, "union volume");
  assert.throws(() => run([...two, { op: "boolean", target: { part: "a" }, mode: "union", with: "nothing" }]), /No part called/);
  assert.throws(() => run([...two, { op: "boolean", target: { part: "a" }, mode: "union", with: "a" }]), /two different parts/);
  assert.throws(() => run([{ op: "add_shape", shape: "box", name: "far", x: 500 }, { op: "boolean", target: { part: "base plate" }, mode: "intersect", with: "far" }]), /empty/);
});
t("a part name saved with a space still finds the part after a GLB round trip turned the space into an underscore", () => {
  const m = { parts: [{ ...plate(), name: "base_plate" }, { ...C.newPart("rounded_box", C.boxGeom(10, 10, 10).pos, C.boxGeom(10, 10, 10).idx) }] };
  for (let i = 1; i < m.parts[1].pos.length; i += 3) m.parts[1].pos[i] += 9;
  assert.deepStrictEqual(C.validateOps([{ op: "color", target: { part: "base plate" }, hex: "#ff0000" }, { op: "move", target: { part: "rounded box" }, x: 1 }], m), [], "“base plate” finds “base_plate”");
  const j = C.applyOp(m, { op: "boolean", target: { part: "base plate" }, mode: "union", with: "rounded box" }); assert.strictEqual(j.parts.length, 1, "the `with` name is matched the same way");
  assert.deepStrictEqual(C.findParts({ parts: [{ name: "base plate" }] }, "base_plate").map((p) => p.name), ["base plate"], "and the other way round");
  assert.strictEqual(C.validateOps([{ op: "move", target: { part: "lid" }, x: 1 }], m)[0].includes('No part called "lid"'), true, "a wrong name is still an error");
});
t("the cutter gives up politely on shapes that are too detailed", () => {
  const big = P.KINDS.torus.make({}); const many = P.merge(Array.from({ length: 20 }, (_, i) => shift(big, i * 60, 0, 0)));
  assert.throws(() => P.csg(many, big, "union"), /too detailed/);
});

// ------------------------------------------------------------------ cuts and joins: stress (seeded, so the same every run)
const rng = (seed) => { let s = seed >>> 0; return () => { s = (s * 1664525 + 1013904223) >>> 0; return s / 4294967296; }; };
const SHAPES = (R, Ri) => [
  () => C.boxGeom(Math.round(R(5, 40)), Math.round(R(5, 40)), Math.round(R(5, 40))), () => C.cylinderGeom(Math.round(R(3, 15)), Math.round(R(3, 15)), Math.round(R(5, 40)), 24), () => C.sphereGeom(Math.round(R(4, 15)), 12), () => C.cylinderGeom(0, Math.round(R(4, 15)), Math.round(R(5, 30)), 24),
  () => P.KINDS.gear.make({ teeth: Ri(8, 14), radius: Math.round(R(8, 20)), thickness: Math.round(R(3, 10)), bore: 2 }), () => P.KINDS.rounded_box.make({ width: 30, height: 14, depth: 20, radius: 3 }), () => P.KINDS.tube.make({ radius: 12, bore: 8, height: 20 }),
  () => P.KINDS.star.make({}), () => P.KINDS.stairs.make({ steps: 4 }), () => P.KINDS.text.make({ text: "K7" }), () => P.KINDS.torus.make({}), () => P.KINDS.nut.make({}),
];
t("stress: 90 random pairs of shapes × join, overlap and cut → 270 results, all clean, all with exactly the right volume", () => {
  const rnd = rng(20261210), R = (a, b) => a + (b - a) * rnd(), Ri = (a, b) => Math.floor(R(a, b + 1)), shapes = SHAPES(R, Ri);
  let firstTry = 0;
  for (let k = 0; k < 90; k++) {
    const ia = Ri(0, shapes.length - 1), ib = Ri(0, shapes.length - 1), a = P.oriented(shapes[ia]()), whole = rnd() < 0.5, off = () => (whole ? Math.round(R(-12, 12)) : R(-12, 12)), b = P.oriented(shift(shapes[ib](), off(), off(), off()));
    const label = `pair ${k} (shapes ${ia} and ${ib}, ${whole ? "whole-millimetre" : "odd"} offset)`;
    if (!["union", "intersect", "subtract"].some((m) => bad(P.csgOnce(a, b, m)))) firstTry++;
    const U = P.csg(a, b, "union"), I = P.csg(a, b, "intersect"), S = P.csg(a, b, "subtract");
    assert.strictEqual(bad(U), 0, label + ": join is clean"); assert.strictEqual(bad(I), 0, label + ": overlap is clean"); assert.strictEqual(bad(S), 0, label + ": cut is clean");
    const vA = vol(a), vB = vol(b), vI = I.idx.length ? vol(I) : 0, tol = 2e-3 * (vA + vB) + 0.5;
    near(vol(U), vA + vB - vI, tol, label + ": join volume = A + B − overlap,"); near(S.idx.length ? vol(S) : 0, vA - vI, tol, label + ": cut volume = A − overlap,");
    assert.ok(vI >= -1e-6 && vI <= Math.min(vA, vB) + tol, label + ": the overlap is no bigger than either shape");
  }
  assert.ok(firstTry >= 80, `at least 80 of the 90 pairs must be clean on the very first try, without the tiny nudge (${firstTry} were)`);
});
t("stress: 24 chains of five cuts in a row, each on the result of the one before → every step clean, exact volume", () => {
  const rnd = rng(77), R = (a, b) => a + (b - a) * rnd(), Ri = (a, b) => Math.floor(R(a, b + 1));
  const shapes = [() => C.boxGeom(Math.round(R(5, 30)), Math.round(R(5, 30)), Math.round(R(5, 30))), () => C.cylinderGeom(Math.round(R(3, 10)), Math.round(R(3, 10)), Math.round(R(5, 40)), 24), () => C.sphereGeom(Math.round(R(4, 12)), 12), () => P.KINDS.gear.make({ teeth: Ri(8, 12), radius: Math.round(R(8, 16)), thickness: Math.round(R(3, 10)), bore: 2 }), () => P.KINDS.rounded_box.make({ width: 20, height: 10, depth: 14, radius: 2 }), () => P.KINDS.text.make({ text: "A" }), () => P.KINDS.nut.make({}), () => P.KINDS.star.make({ radius: 12, inner: 5 }), () => P.KINDS.stairs.make({ steps: 3 })];
  let steps = 0;
  for (let k = 0; k < 24; k++) {
    let cur = P.oriented(C.boxGeom(60, 20, 60));
    for (let s = 0; s < 5; s++) {
      const tool = P.oriented(shift(shapes[Ri(0, shapes.length - 1)](), Math.round(R(-25, 25)) + (rnd() < 0.4 ? R(0, 1) : 0), Math.round(R(-8, 12)), Math.round(R(-25, 25)))), mode = rnd() < 0.5 ? "union" : "subtract";
      const out = P.csg(cur, tool, mode), inter = P.csg(cur, tool, "intersect"); if (!out.idx.length) break; steps++;
      const vI = inter.idx.length ? vol(inter) : 0, want = mode === "union" ? vol(cur) + vol(tool) - vI : vol(cur) - vI;
      assert.strictEqual(bad(out), 0, `chain ${k} step ${s} (${mode}) is clean`); near(vol(out), want, 2e-3 * Math.abs(want) + 0.5, `chain ${k} step ${s} (${mode}) volume`);
      if (out.idx.length / 3 > 12000) break; cur = out;
    }
  }
  assert.ok(steps >= 100, "at least 100 steps were really cut (" + steps + ")");
});

// ------------------------------------------------------------------ the other Pro operations
t("split: loose pieces become parts; a flat cut makes two parts", () => {
  const two = P.merge([C.boxGeom(10, 10, 10), shift(C.boxGeom(6, 6, 6), 30, 0, 0)]);
  let m = run([{ op: "split_pieces", target: { part: "lump" } }], { parts: [C.newPart("lump", two.pos, two.idx)] });
  assert.deepStrictEqual(m.parts.map((p) => p.name), ["lump piece 1", "lump piece 2"]); near(vol(m.parts[0]) + vol(m.parts[1]), 1000 + 216, 1e-3);
  assert.throws(() => run([{ op: "split_pieces", target: { part: "base plate" } }]), /one single piece/);
  m = run([{ op: "split_plane", target: { part: "base plate" }, axis: "x", at_fraction: 0.5 }]); assert.deepStrictEqual(m.parts.map((p) => p.name), ["base plate A", "base plate B"]);
  assert.throws(() => run([{ op: "split_plane", target: { part: "base plate" }, axis: "x", at: 500 }]), /does not pass through/);
});
const center = (p) => C.partBox(p).center;
const block = (x = 0, z = 0) => ({ op: "add_model", kind: "rounded_box", name: "block", width: 40, height: 20, depth: 30, x, y: 4, z }); // centre (x, 14, z)
t("pattern: copies in a line and round a circle land exactly where they should, keep colour and material, and get free names", () => {
  let m = run([block(), { op: "pattern", target: { part: "block" }, count: 4, spacing: 50, axis: "x" }]);
  assert.deepStrictEqual(m.parts.map((p) => p.name), ["base plate", "block", "block 2", "block 3", "block 4"]);
  m.parts.slice(1).forEach((p, k) => { const c = center(p); near(c[0], 50 * k, 1e-4, p.name + " x"); near(c[1], 14, 1e-4, p.name + " y"); near(c[2], 0, 1e-4, p.name + " z"); clean(p, p.name); near(vol(p), vol(m.parts[1]), 1e-3, p.name + " volume"); });
  m = run([block(), { op: "pattern", target: { part: "block" }, count: 3, axis: "z" }]); // no spacing: the part's own depth (30) + 5 mm
  assert.deepStrictEqual(m.parts.slice(1).map((p) => center(p)[2]), [0, 35, 70]);
  m = run([block(), { op: "pattern", target: { part: "block" }, count: 3, spacing: -25, axis: "y" }]); assert.deepStrictEqual(m.parts.slice(1).map((p) => center(p)[1]), [14, -11, -36], "a negative spacing goes the other way");
  // a full ring of 6 round the y axis through (0, 0): every 60°
  m = run([block(40, 0), { op: "pattern", target: { part: "block" }, mode: "circle", count: 6, x: 0, z: 0 }]); assert.strictEqual(m.parts.length, 7);
  m.parts.slice(1).forEach((p, k) => { const c = center(p), a = (k * 60 * Math.PI) / 180; near(c[0], 40 * Math.cos(a), 1e-3, p.name + " x"); near(c[2], -40 * Math.sin(a), 1e-3, p.name + " z"); near(c[1], 14, 1e-4); clean(p, p.name); near(vol(p), vol(m.parts[1]), 1e-2, p.name + " volume"); });
  // part of a circle: 3 copies over 90° are 45° apart (the first and last at the ends); round the x axis through y 14, z 0
  m = run([block(0, 40), { op: "pattern", target: { part: "block" }, mode: "circle", count: 3, angle: 90, axis: "x", x: 0 }]);
  assert.deepStrictEqual(m.parts.map((p) => p.name), ["base plate", "block", "block 2", "block 3"]);
  const c0 = center(part(m, "block")), mid = C.modelBox(run([block(0, 40)])).center; // the circle passes through x 0 and, by default, the middle of the model in y and z
  m.parts.slice(1).forEach((p, k) => { const a = (k * 45 * Math.PI) / 180, dy = c0[1] - mid[1], dz = c0[2] - mid[2], want = [c0[0], mid[1] + dy * Math.cos(a) - dz * Math.sin(a), mid[2] + dy * Math.sin(a) + dz * Math.cos(a)], c = center(p); for (let q = 0; q < 3; q++) near(c[q], want[q], 1e-3, p.name + " axis " + q); });
  near(Math.hypot(center(m.parts[3])[1] - mid[1], center(m.parts[3])[2] - mid[2]), Math.hypot(c0[1] - mid[1], c0[2] - mid[2]), 1e-3, "the last copy is as far from the axis as the original");
  // colour and material travel with the copies; names already taken are skipped
  m = run([block(), { op: "color", target: { part: "block" }, hex: "#ff0000" }, { op: "preset", target: { part: "block" }, name: "chrome" }, { op: "add_shape", shape: "box", name: "block 2", x: -40, y: 30 }, { op: "pattern", target: { part: "block" }, count: 3, spacing: 50 }]);
  assert.deepStrictEqual(m.parts.map((p) => p.name), ["base plate", "block", "block 3", "block 4", "block 2"]);
  for (const nm of ["block 3", "block 4"]) { const p = part(m, nm); assert.deepStrictEqual([C.rgbToHex(p.color), p.metal, p.rough], [C.rgbToHex(part(m, "block").color), 1, 0.05], nm + " keeps colour and material"); }
  // a step in the edit history like any other: undo takes all the copies away at once
  const h = C.makeHistory({ parts: [plate()] }); h.apply(C.stampNew([block()])); h.apply([{ op: "pattern", target: { part: "block" }, count: 5, spacing: 45 }]); assert.strictEqual(h.model.parts.length, 6); h.undo(); assert.deepStrictEqual(h.model.parts.map((p) => p.name), ["base plate", "block"]);
});
t("pattern: join:true makes ONE clean closed part — the exact sum of the copies when they do not touch, the true joined volume when they overlap — and bad requests are refused in plain words", () => {
  const one = vol(part(run([block()]), "block"));
  let m = run([block(), { op: "pattern", target: { part: "block" }, count: 5, spacing: 45, join: true }]);
  assert.deepStrictEqual(m.parts.map((p) => p.name), ["base plate", "block"]); clean(part(m, "block"), "five joined blocks"); near(vol(part(m, "block")), 5 * one, 1e-3 * one, "volume = 5 blocks");
  near(C.partBox(part(m, "block")).size[0], 4 * 45 + 40, 1e-4, "it reaches from the first block to the last");
  m = run([block(), { op: "pattern", target: { part: "block" }, count: 3, spacing: 30, join: true }]); // neighbours overlap by 10 mm
  const a = P.oriented(part(run([block()]), "block")), I = P.csg(a, P.shift(a, 30, 0, 0), "intersect"); clean(part(m, "block"), "three overlapping blocks"); near(vol(part(m, "block")), 3 * one - 2 * vol(I), 1e-3 * one + 0.5, "volume = 3 blocks − the two overlaps");
  m = run([{ op: "add_model", kind: "gear", x: 40, y: 4, z: 0 }, { op: "pattern", target: { part: "gear" }, mode: "circle", count: 4, x: 0, z: 0, join: true }]);
  const g = part(m, "gear"); clean(g, "a ring of four joined gears"); near(vol(g), 4 * vol(P.oriented(P.KINDS.gear.make({}))), 0.5, "volume = 4 gears"); assert.strictEqual(P.components(g).length, 4, "four separate pieces in one part");
  assert.strictEqual(P.printCheck(m).errors, 0, "and the print check is happy");
  m = run([{ op: "add_model", kind: "thread", x: 0, y: 4, z: 0 }, { op: "pattern", target: { part: "thread" }, count: 3, spacing: 12, join: true }]); clean(part(m, "thread"), "three threaded rods joined"); near(vol(part(m, "thread")), 3 * vol(P.KINDS.thread.make({})), 0.05, "three rods' volume");
  // 30 gears round a ring, each overlapping its neighbours (30,720 triangles): the engine joins them in one go; the built-in
  // cutter refuses at once, in plain words (it used to work for about half a minute and then fail anyway)
  const ring = [{ op: "add_model", kind: "gear", x: 40, y: 4, z: 0 }, { op: "pattern", target: { part: "gear" }, mode: "circle", count: 30, x: 0, z: 0, join: true }], t0 = Date.now();
  if (P.engineName() === "manifold") { const g30 = part(run(ring), "gear"); clean(g30, "30 overlapping gears joined"); assert.strictEqual(P.components(g30).length, 1, "one solid ring"); const bb = C.partBox(g30); near(bb.size[1], 6, 1e-3); assert.ok(bb.size[0] > 110 && bb.size[0] <= 120 + 1e-3, "about 2 × (40 + 20) mm across: " + bb.size[0]); }
  else { assert.throws(() => run(ring), /too much work without the cutting engine \(30,720 triangles; the limit is 8,000\)/); assert.ok(Date.now() - t0 < 3000, "refused straight away (" + (Date.now() - t0) + " ms)"); }
  // 12 gears round a ring, clear of each other although the boxes of neighbours overlap: put together at once on either cutter
  // (the built-in cutter used to refuse this as "overlapping")
  const r12 = part(run([{ op: "add_model", kind: "gear", x: 80, y: 4, z: 0 }, { op: "pattern", target: { part: "gear" }, mode: "circle", count: 12, x: 0, z: 0, join: true }]), "gear");
  clean(r12, "a ring of 12 separate gears"); assert.strictEqual(P.components(r12).length, 12); near(vol(r12), 12 * vol(P.oriented(P.KINDS.gear.make({}))), 0.5, "12 gears' volume");
  // a part that is not a closed solid: with the engine, the real reason is given (it used to say "too much work without the cutting engine")
  { const cube = C.boxGeom(20, 20, 20), lidRun = () => run([{ op: "pattern", target: { part: "lid" }, count: 3, spacing: 10, join: true }], { parts: [C.newPart("lid", cube.pos, cube.idx.slice(0, 30))] });
    if (P.engineName() === "manifold") assert.throws(lidRun, /cannot be joined because the part is not a closed solid.*Print check/); else assert.strictEqual(lidRun().parts.length, 1, "the built-in cutter joins it as before"); }
  const mod = { parts: [plate()] }, err = (o) => C.validateOps([{ op: "pattern", target: { part: "base plate" }, ...o }], mod)[0] || "";
  for (const c of [1, 0, 2.5, 101, -3]) assert.strictEqual(err({ count: c }), "#1: How many must be a whole number from 2 to 100 (the part you picked counts as one).", "count " + c);
  assert.ok(err({}).includes("needs `count`")); assert.ok(err({ count: "3" }).includes("must be a number"));
  assert.ok(err({ count: 3, mode: "grid" }).includes("a row (line) or a circle (circle)")); assert.ok(err({ count: 3, spacing: 0 }).includes("The distance between copies must not be 0")); assert.ok(err({ count: 3, axis: "w" }).includes("x, y or z"));
  for (const an of [0, -90, 400]) assert.ok(err({ count: 3, mode: "circle", angle: an }).includes("The total angle must be more than 0 and at most 360"), "angle " + an);
  assert.ok([1, 2.5, 101].every((c) => !/pattern\./.test(err({ count: c }))) && !/pattern\./.test(err({ count: 3, spacing: 0 })) && !/pattern\./.test(err({ count: 3, mode: "circle", angle: 400 })), "no internal field names in what the user reads");
  assert.ok(err({ count: 3, join: "yes" }).includes("true/false")); assert.ok(C.validateOps([{ op: "pattern", target: { part: "lid" }, count: 3 }], mod)[0].includes('No part called "lid"'));
  assert.throws(() => run([{ op: "pattern", target: { part: "base plate" }, mode: "circle", count: 3 }]), /right on the centre of the circle/);
  assert.throws(() => run([block(), { op: "pattern", target: { part: "all" }, count: 3 }]), /one part at a time/);
  { const ball = C.sphereGeom(5, 126); assert.throws(() => run([{ op: "pattern", target: { part: "ball" }, count: 20 }], { parts: [C.newPart("ball", ball.pos, ball.idx)] }), /too many triangles/, "20 copies of a 31,500-triangle ball"); }
  assert.ok(C.OPS.pattern.doc.includes("count") && C.systemPrompt({ parts: [plate()] }, null).includes("- pattern [target]: Make repeated copies"), "the AI is told about it");
});
t("presets, animation and sculpt are stored as operations and replay through undo/redo", () => {
  const h = C.makeHistory({ parts: [plate()] });
  h.apply([{ op: "add_model", kind: "gear" }, { op: "preset", target: { part: "gear" }, name: "gold" }, { op: "animate", target: { part: "gear" }, prop: "rotate", axis: "y", to: 360, duration: 2, loop: true, trigger: "click" }]);
  const g = part(h.model, "gear"); assert.strictEqual(g.metal, 1); assert.strictEqual(C.rgbToHex(g.color), "#d4af37"); assert.strictEqual(g.anim.length, 1); assert.strictEqual(g.anim[0].trigger, "click");
  assert.deepStrictEqual(P.animSample(g, 1, null).rot, [0, 0, 0], "a click animation rests until the part is tapped"); near(P.animSample(g, 0, 1).rot[1], 180, 1e-6, "half-way through after one second");
  near(P.animSample({ anim: [{ prop: "move", axis: "x", from: 0, to: 10, start: 0, duration: 2, loop: true, pingpong: true, ease: "linear", trigger: "auto" }] }, 3, null).move[0], 5, 1e-9, "back-and-forth: half-way back at 3 s");
  h.apply([{ op: "clear_animation", target: { part: "gear" } }]); assert.ok(!part(h.model, "gear").anim); h.undo(); assert.strictEqual(part(h.model, "gear").anim.length, 1, "undo brings the animation back"); h.redo();
  const before = Float32Array.from(part(h.model, "base plate").pos);
  h.apply([{ op: "sculpt", target: { part: "base plate" }, mode: "push", dabs: [[60, 4, 60, 10, 2]] }]); assert.notDeepStrictEqual(Array.from(part(h.model, "base plate").pos), Array.from(before), "the brush moved points");
  h.undo(); assert.deepStrictEqual(Array.from(part(h.model, "base plate").pos), Array.from(before), "undo puts every point back exactly");
  const m = { parts: [plate()] };
  assert.ok(C.validateOps([{ op: "preset", target: { part: "all" }, name: "diamond" }], m)[0].includes("must be one of"));
  assert.ok(C.validateOps([{ op: "sculpt", target: { part: "all" }, dabs: [] }], m)[0].includes("list of dabs"));
  assert.ok(C.validateOps([{ op: "sculpt", target: { part: "all" }, dabs: Array.from({ length: 601 }, () => [0, 0, 0, 1, 1]) }], m)[0].includes("max 600"));
  assert.ok(C.validateOps([{ op: "hollow", target: { part: "all" }, wall: 0 }], m)[0].includes("greater than 0"));
  assert.ok(C.validateOps([{ op: "add_model", kind: "teapot" }], m)[0].includes("must be one of"));
  assert.throws(() => C.applyOp(m, { op: "hollow", target: { part: "base plate" }, wall: 3 }), /walls are too thick/);
});

// ------------------------------------------------------------------ print check
t("print check: finds open surfaces, inside-out parts, faces turned the wrong way, oversize and floating models", () => {
  const cube = C.boxGeom(20, 20, 20), open = { pos: cube.pos, idx: cube.idx.slice(0, 30) }; // one face missing
  let r = P.printCheck({ parts: [C.newPart("lid", open.pos, open.idx)] }); assert.strictEqual(r.ok, false); assert.ok(r.issues.some((i) => i.level === "error" && /open edge/.test(i.text) && i.part === "lid"));
  const inside = { pos: cube.pos, idx: Uint32Array.from(cube.idx) }; for (let k = 0; k < inside.idx.length; k += 3) { const x = inside.idx[k + 1]; inside.idx[k + 1] = inside.idx[k + 2]; inside.idx[k + 2] = x; }
  r = P.printCheck({ parts: [C.newPart("shell", inside.pos, inside.idx)] }); assert.ok(r.issues.some((i) => /inside-out/.test(i.text)));
  const mixed = { pos: cube.pos, idx: Uint32Array.from(cube.idx) }; { const x = mixed.idx[1]; mixed.idx[1] = mixed.idx[2]; mixed.idx[2] = x; } // one triangle turned round
  assert.ok(P.edgeStats(mixed).flipped > 0); r = P.printCheck({ parts: [C.newPart("box", mixed.pos, mixed.idx)] }); assert.ok(r.issues.some((i) => i.level === "warn" && /wrong way round/.test(i.text)), "a face turned the wrong way is reported");
  r = P.printCheck({ parts: [C.newPart("big", C.boxGeom(400, 10, 10).pos, C.boxGeom(400, 10, 10).idx)] }); assert.ok(r.issues.some((i) => /Too big/.test(i.text)) && r.issues.some((i) => /does not sit on the floor/.test(i.text)));
  r = P.printCheck({ parts: [plate()] }); assert.deepStrictEqual([r.ok, r.errors, r.warnings, r.issues.length], [true, 0, 0, 0], "the New project plate is ready to print");
  const thin = run([{ op: "hollow", target: { part: "base plate" }, wall: 0.4 }]); assert.ok(P.printCheck(thin).issues.some((i) => /thin walls/.test(i.text)), "0.4 mm walls are flagged as thin");
  const st = P.partStats(plate()); assert.deepStrictEqual([st.triangles, st.closed, st.open_edges], [12, true, 0]); near(st.volume_mm3, PLATE, 1e-2); near(st.area_mm2, 2 * (120 * 120 + 2 * 120 * 4), 1e-2);
  assert.strictEqual(P.printCheck({ parts: [] }).ok, false, "an empty model is not printable");
});

// ------------------------------------------------------------------ exports
t("exports: PLY, 3MF (a real zip with millimetres, z up), Blender script, interactive web page", () => {
  const m = run([{ op: "add_model", kind: "rounded_box" }, { op: "animate", target: { part: "rounded box" }, prop: "rotate", axis: "y", to: 360, loop: true }]);
  const ply = P.toPLY(m).split("\n"); assert.strictEqual(ply[0], "ply"); const nv = +ply.find((l) => l.startsWith("element vertex")).split(" ")[2], nf = +ply.find((l) => l.startsWith("element face")).split(" ")[2];
  assert.strictEqual(nv, m.parts.reduce((s, p) => s + p.pos.length / 3, 0)); assert.strictEqual(nf, m.parts.reduce((s, p) => s + p.idx.length / 3, 0)); assert.strictEqual(ply.length, 13 + nv + nf + 1, "header + one line per point and face");
  const z = P.to3MF(m), dv = new DataView(z.buffer, z.byteOffset, z.byteLength), names = []; let o = 0;
  while (dv.getUint32(o, true) === 0x04034b50) { const size = dv.getUint32(o + 18, true), nl = dv.getUint16(o + 26, true), name = Buffer.from(z.slice(o + 30, o + 30 + nl)).toString(), data = z.slice(o + 30 + nl, o + 30 + nl + size); assert.strictEqual(dv.getUint32(o + 14, true), P.crc32(data), "checksum of " + name); names.push([name, Buffer.from(data).toString()]); o += 30 + nl + size; }
  assert.deepStrictEqual(names.map((x) => x[0]), ["[Content_Types].xml", "_rels/.rels", "3D/3dmodel.model"]); assert.strictEqual(dv.getUint32(o, true), 0x02014b50, "central directory follows the files");
  const xml = names[2][1]; assert.ok(xml.includes('unit="millimeter"') && xml.includes('name="base plate"') && xml.includes('name="rounded box"')); assert.strictEqual((xml.match(/<object /g) || []).length, 2);
  assert.ok(/<vertex x="-60" y="60" z="0"\/>|<vertex x="-60" y="-60" z="0"\/>/.test(xml), "3MF is z-up: the plate's bottom corners have z = 0");
  const py = P.blenderScript('my "odd"/name.glb'); assert.ok(py.includes("scale_length = 0.001") && py.includes("my _odd__name.glb") && !py.includes('"odd"'));
  const html = P.embedHtml("QUJD", m.parts, 'A <b>"title"</b>'); assert.ok(html.startsWith("<!doctype html>")); assert.ok(html.includes("<title>A btitle/b</title>"), "the title cannot inject markup");
  const anim = JSON.parse(html.match(/const ANIM=(\[.*?\]);const AX/s)[1]); assert.deepStrictEqual(anim.map((a) => [a.name, a.anim.length]), [["base plate", 0], ["rounded box", 1]]);
  assert.ok(html.includes("o.userData.syokName||o.userData.name"), "the page looks parts up by their exact name, not by the name three.js rewrote");
  assert.ok(!P.embedHtml("QUJD", [{ name: "</script><script>alert(1)</script>", anim: [] }], "x").includes("</script><script>alert"), "a part name cannot break out of the page's script");
});

// ------------------------------------------------------------------ added 10 Dec 2026 (independent review of the first fix)
const incExc = (a, b, label) => { // the three results of one pair: each clean, and their volumes agree with each other
  const U = P.csg(a, b, "union"), I = P.csg(a, b, "intersect"), S = P.csg(a, b, "subtract"), vi = I.idx.length ? vol(I) : 0, tol = 1e-3 * (vol(a) + vol(b)) + 0.05;
  clean(U, label + " joined"); if (I.idx.length) clean(I, label + " overlap"); if (S.idx.length) clean(S, label + " cut");
  near(vol(U), vol(a) + vol(b) - vi, tol, label + " joined volume"); near(S.idx.length ? vol(S) : 0, vol(a) - vi, tol, label + " cut volume"); return { U, I, S };
};
t("pieces of a face are only re-joined into a real outline (two pairs that came out with a doubled edge when an outline folded back on itself)", () => {
  const torus = P.oriented(P.KINDS.torus.make({})), star = P.oriented(P.KINDS.star.make({}));
  const p1 = [torus, P.oriented(shift(C.boxGeom(39, 13, 16), -5, -2, 6))], p2 = [star, P.oriented(shift(P.KINDS.torus.make({}), 1.0514240264892578, -0.8000826835632324, 8.356117248535156))];
  for (const [i, [a, b]] of [p1, p2].entries()) {
    for (const mode of ["union", "intersect", "subtract"]) assert.strictEqual(bad(P.csgOnce(a, b, mode)), 0, `pair ${i + 1} ${mode}: clean on the first try, no retry needed`);
    incExc(a, b, "pair " + (i + 1));
  }
  // the outline test itself: a straight run is fine, a run that doubles back along its own line is refused and passed through untouched
  const pl = () => P.toPolys({ pos: new Float32Array([0, 0, 0, 1, 0, 0, 0, 0, 1]), idx: new Uint32Array([0, 2, 1]) })[0].plane, mk = (pts) => { const q = P.toPolys({ pos: new Float32Array([0, 0, 0, 1, 0, 0, 0, 0, 1]), idx: new Uint32Array([0, 2, 1]) })[0]; q.v = pts.map((v) => [v[0], 0, v[1]]); return q; };
  const A = mk([[0, 0], [0, 4], [4, 4], [4, 0]]), B = mk([[4, 0], [4, 4], [8, 4], [8, 0]]), out = []; P.mergeFlat([A, B], out);
  assert.strictEqual(out.length, 1, "two squares side by side become one piece"); assert.strictEqual(out[0].v.length, 4, "a 4-cornered one: the points left in the middle of its straight sides are dropped");
  assert.ok(pl(), "helper sanity");
});

t("a needle-thin triangle in a model (0.0005 mm high) neither breaks the next cut nor is used to build the cutting tree", () => {
  // a 20 mm box whose top face carries a needle: the corner m sits 0.0005 mm beside the middle of the top face's diagonal
  const g = C.boxGeom(20, 20, 20), pos = [...g.pos], idx = [...g.idx], top = []; for (let k = 0; k < idx.length; k += 3) if ([0, 1, 2].every((q) => Math.abs(pos[idx[k + q] * 3 + 1] - 10) < 1e-6)) top.push(k);
  assert.strictEqual(top.length, 2, "the top face is two triangles"); const [k1, k2] = top, t1 = [idx[k1], idx[k1 + 1], idx[k1 + 2]];
  const P3 = (i) => [pos[i * 3], pos[i * 3 + 1], pos[i * 3 + 2]], eq = (i, j) => P3(i).every((v, q) => Math.abs(v - P3(j)[q]) < 1e-6), inT2 = (i) => [0, 1, 2].some((q) => eq(i, idx[k2 + q]));
  const e = [0, 1, 2].find((q) => inT2(t1[q]) && inT2(t1[(q + 1) % 3])), u = t1[e], v = t1[(e + 1) % 3], x = t1[(e + 2) % 3]; // u→v: the diagonal, x: this triangle's own corner
  const U = P3(u), V = P3(v), X = P3(x), mid = [(U[0] + V[0]) / 2, 10, (U[2] + V[2]) / 2], dir = [X[0] - mid[0], 0, X[2] - mid[2]], L = Math.hypot(dir[0], dir[2]), m = pos.length / 3;
  pos.push(mid[0] + (dir[0] / L) * 5e-4, 10, mid[2] + (dir[2] / L) * 5e-4);
  idx.splice(k1, 3, u, m, x); idx.push(m, v, x, u, v, m); // the triangle split in two around m, plus the needle u-v-m
  const a = { pos: new Float32Array(pos), idx: new Uint32Array(idx) }; clean(a, "the box with a needle"); near(vol(a), 8000, 1e-3, "its volume");
  const polys = P.toPolys(P.oriented(a)), thin = polys.filter((q) => q.thin); assert.strictEqual(thin.length, 1, "exactly the needle is marked thin"); assert.strictEqual(polys.length, 14);
  const up = polys.find((q) => !q.thin && q.v.every((w) => Math.abs(w[1] - 10) < 1e-6)); assert.ok(up && thin[0].plane.n[1] > 0.999, "and it borrowed the facing of the proper triangle beside it (straight up), not one worked out from its own corners");
  for (const tool of [shift(C.cylinderGeom(3, 3, 40, 24), 0.4, 0, 0.3), shift(C.boxGeom(6, 40, 6), 1, 0, -1), shift(C.sphereGeom(5, 16), 0, 10, 0)]) incExc(a, P.oriented(tool), "needle box");
});

t("a shape made of needle-thin triangles only (a 50 mm sliver, 0.001 mm thick) is still cut against — it used to be ignored, giving an inside-out box", () => {
  const sliver = P.oriented({ pos: new Float32Array([-25, 0, 0, 25, 0, 0, 0, 0.001, 0, 0, 0.0005, 0.001]), idx: new Uint32Array([0, 2, 1, 0, 1, 3, 1, 2, 3, 2, 0, 3]) }), box = P.oriented(C.boxGeom(10, 10, 10));
  clean(sliver, "the sliver"); assert.ok(P.toPolys(sliver).every((q) => q.thin), "all four of its faces are needles");
  const a = P.csg(box, sliver, "subtract"), b = P.csg(sliver, box, "subtract"), c = P.csg(box, sliver, "intersect"), d = P.csg(box, sliver, "union");
  clean(a, "box − sliver"); near(vol(a), 1000, 1e-3, "box − sliver keeps the box"); clean(d, "box ∪ sliver"); near(vol(d), 1000, 1e-3, "box ∪ sliver");
  for (const [g, label] of [[b, "sliver − box"], [c, "box ∩ sliver"]]) { if (g.idx.length) { clean(g, label); assert.ok(Math.abs(vol(g)) < 1e-3, label + " is next to nothing, never a whole (or inside-out) box: " + vol(g)); } }
});

t("the bolt is ONE solid (head and shaft joined), so a cut through the joint stays closed — it used to be two shapes touching on a hidden disc", () => {
  const bolt = P.oriented(P.KINDS.bolt.make({})), head = 13 * 13 * Math.sqrt(3) / 2 * 5, shaft = 0.5 * 32 * 9 * Math.sin(2 * Math.PI / 32) * 25; // a hexagon 13 across flats × 5, a 32-sided rod of radius 3 × 25
  clean(bolt, "the bolt"); near(vol(bolt), head + shaft, 0.05, "its volume is head + shaft"); assert.strictEqual(P.components(bolt).length, 1);
  // triangles lying on the hidden disc where the shaft (25 long, radius 3) meets the head — wherever the bolt has been put
  const buried = (g) => { const b = P.boxOfPos(g.pos), y0 = b.min[1] + 25, cx = b.center[0], cz = b.center[2]; let k = 0; for (let i = 0; i < g.idx.length; i += 3) { const v = [0, 1, 2].map((q) => g.idx[i + q] * 3); if (v.every((a) => Math.abs(g.pos[a + 1] - y0) < 1e-4 && Math.hypot(g.pos[a] - cx, g.pos[a + 2] - cz) < 3.01)) k++; } return k; };
  assert.strictEqual(buried(bolt), 0, "no triangles are left on the hidden disc between head and shaft"); assert.ok(buried(P.merge([bolt])) === 0);
  for (const tool of [C.boxGeom(10, 4, 10), shift(C.sphereGeom(4, 24), 0, 6, 0), shift(C.cylinderGeom(2, 2, 60, 40), 3, 0, 0)]) incExc(bolt, P.oriented(tool), "bolt");
  const old = run([{ op: "add_model", kind: "bolt" }], null, "as saved").parts[1], now = run([{ op: "add_model", kind: "bolt" }]).parts[1];
  assert.ok(buried(old) > 0, "a list saved without the version mark still gets the bolt it was saved with"); assert.strictEqual(buried(now), 0); assert.deepStrictEqual(P.boxOfPos(old.pos).size.map((v) => Math.round(v * 100)), P.boxOfPos(now.pos).size.map((v) => Math.round(v * 100)), "same size either way");
});

t("a fine ball joined to a rod: clean on the first try and no flood of triangles (this pair came back with 7 open edges and 20,269 triangles)", () => {
  const a = P.oriented(C.sphereGeom(25.028603076934814, 48)), b = P.oriented(shift(C.cylinderGeom(6.870919704437256, 5.017440319061279, 80, 40), 4.80910062789917, 2.541992664337158, -6.6771626472473145));
  const first = P.csgOnce(a, b, "union"); assert.strictEqual(bad(first), 0, "first try"); assert.ok(first.idx.length / 3 < 10000, "triangles: " + first.idx.length / 3 + " (the two shapes have 4,672 together)");
  const r = incExc(a, b, "ball and rod"); assert.ok(r.S.idx.length / 3 < 10000 && r.I.idx.length / 3 < 3000, "cut " + r.S.idx.length / 3 + ", overlap " + r.I.idx.length / 3);
});

t("a real job, step by step: 12 holes drilled into one plate, and 10 holes of mixed shapes into one block — closed after every single hole", () => {
  const job = (height, radius, seed0, holes, pickOp) => {
    let seed = seed0; const rnd = () => (seed = (seed * 1103515245 + 12345) % 2147483648) / 2147483648;
    let m = run([{ op: "add_model", kind: "rounded_box", name: "body", width: 100, depth: 60, height, radius }], { parts: [] }), v0 = vol(part(m, "body"));
    for (let i = 0; i < holes; i++) { const b = C.modelBox(m).center, op = pickOp(rnd, b); m = run([op], m); const p = part(m, "body"); clean(p, `after hole ${i + 1} (${op.shape})`); const v1 = vol(p); assert.ok(v1 < v0 + 1e-6 && v1 > 0, `hole ${i + 1} only takes material away: ${v0} → ${v1}`); v0 = v1; }
    return m;
  };
  job(5, 1, 2, 12, (rnd, c) => { const r = rnd(); return { op: "hole", target: { part: "body" }, shape: r < 0.7 ? "cylinder" : "box", radius: 1 + rnd() * 3, width: 2 + rnd() * 6, height: 20, depth: 2 + rnd() * 6, axis: "y", x: c[0] + (rnd() - 0.5) * 90, z: c[2] + (rnd() - 0.5) * 50 }; });
  job(25, 3, 1, 10, (rnd, c) => { const r = rnd(); return { op: "hole", target: { part: "body" }, shape: r < 0.5 ? "cylinder" : r < 0.8 ? "box" : "sphere", radius: 1 + rnd() * 4, width: 2 + rnd() * 8, height: 2 + rnd() * 8, depth: 2 + rnd() * 8, axis: ["x", "y", "z"][Math.floor(rnd() * 3)], x: c[0] + (rnd() - 0.5) * 90, y: c[1] + (rnd() - 0.5) * 20, z: c[2] + (rnd() - 0.5) * 50 }; });
});

t("edit lists saved before 10 Dec 2026 replay as they were saved: old 3D text and stairs, old piece numbering; new steps get the new shapes", () => {
  const old = [{ op: "add_model", kind: "text", text: "HI!" }, { op: "split_pieces", target: { part: "text" } }, { op: "color", target: { part: "text piece 6" }, hex: "#ff0000" }, { op: "move", target: { part: "base plate" }, y: 5 }];
  const mo = run(old, null, "as saved"); assert.strictEqual(mo.parts.length, 7, "old list: the plate and the six loose boxes the old text fell into"); assert.strictEqual(C.rgbToHex(part(mo, "text piece 6").color), "#ff0000", "“piece 6” is still there to be coloured");
  assert.deepStrictEqual(mo.parts.slice(1).map((p) => p.idx.length / 3), [156, 60, 60, 12, 12, 12], "in the old order: most triangles first");
  const now = C.stampNew(JSON.parse(JSON.stringify(old.slice(0, 2)))), mn = run(now, null, "as saved"); assert.deepStrictEqual(now.map((o) => o.v), [2, 2]);
  assert.strictEqual(mn.parts.length, 5, "made now: H, I, and the two parts of “!” — one solid each"); for (const p of mn.parts.slice(1)) clean(p, p.name);
  const bx = mn.parts.slice(1).map((p) => P.boxOfPos(p.pos)); assert.deepStrictEqual(bx.map((b) => Math.round(b.size[1] * 10) / 10), [12, 12, 8.6, 1.7], "numbered by shape: biggest first — H, I, the bar of “!”, its dot");
  assert.ok(bx[0].center[0] < bx[1].center[0], "and of two equally big pieces (H, I) the left one first");
  const so = run([{ op: "add_model", kind: "stairs" }], null, "as saved").parts[1], sn = run([{ op: "add_model", kind: "stairs" }]).parts[1];
  assert.deepStrictEqual(P.boxOfPos(so.pos).size.map(Math.round), P.boxOfPos(sn.pos).size.map(Math.round), "old and new stairs are the same size"); assert.strictEqual(so.idx.length / 3, 60, "old stairs: the five stacked boxes"); clean(sn, "new stairs");
});

t("“split into pieces” made now numbers the pieces by their shape — the same numbers whatever order the triangles happen to be in", () => {
  const boxes = [[10, [40, 0, 0]], [30, [-40, 0, 0]], [20, [0, 0, 40]], [20, [0, 0, -40]]].map(([s, at]) => shift(C.boxGeom(s, s, s), ...at)), order = (g) => {
    const m = run([{ op: "split_pieces", target: { part: "lump" } }], { parts: [C.newPart("lump", g.pos, g.idx)] }); return m.parts.map((p) => P.boxOfPos(p.pos).center.map(Math.round).join(","));
  };
  const want = ["-40,0,0", "0,0,-40", "0,0,40", "40,0,0"]; // biggest first; the two equal ones: the one further back (smaller z) first
  assert.deepStrictEqual(order(P.merge(boxes)), want); assert.deepStrictEqual(order(P.merge(boxes.slice().reverse())), want, "boxes listed the other way round");
  const g = P.merge(boxes), rev = new Uint32Array(g.idx.length); for (let k = 0; k < g.idx.length; k += 3) rev.set(g.idx.subarray(k, k + 3), g.idx.length - 3 - k); assert.deepStrictEqual(order({ pos: g.pos, idx: rev }), want, "triangles listed backwards");
  const legacy = run([{ op: "split_pieces", target: { part: "lump" } }], { parts: [C.newPart("lump", g.pos, g.idx)] }, "as saved").parts.map((p) => P.boxOfPos(p.pos).center.map(Math.round).join(","));
  assert.deepStrictEqual(legacy, ["40,0,0", "-40,0,0", "0,0,40", "0,0,-40"], "a saved step without the mark keeps the old numbering (order of the triangles)");
});

t("round edges: wrong radius, wrong style and a missing cutting engine are refused in plain words; the AI's list of steps describes it", () => {
  const g = C.boxGeom(40, 20, 10), m = { parts: [C.newPart("block", g.pos, g.idx)] }, op = (o) => ({ op: "round_edges", target: { part: "block" }, ...o });
  for (const [radius, why] of [[0, "radius must be greater than 0"], [-1, "radius must be greater than 0"], [NaN, "radius must be a number"], [Infinity, "radius must be a number"], ["2", "radius must be a number"], [undefined, "needs `radius`"]]) assert.ok((C.validateOps([op({ radius })], m)[0] || "").includes(why), "radius " + radius + " is refused: " + C.validateOps([op({ radius })], m)[0]);
  assert.ok(C.validateOps([op({ radius: 2, mode: "wavy" })], m)[0].includes("round or chamfer")); assert.ok(C.validateOps([op({ radius: 2, min_angle: 2 })], m)[0].includes("between 5 and 170"));
  for (const o of [op({ radius: 2 }), op({ radius: 2, mode: "chamfer", min_angle: 40 })]) assert.strictEqual(C.validateOp(o, m), null, "well-formed");
  assert.throws(() => P.roundEdges(g, 0), /radius greater than 0/); assert.throws(() => P.roundEdges(g, NaN), /radius greater than 0/);
  assert.strictEqual(P.engineName(), "built-in"); assert.throws(() => C.applyOp(m, op({ radius: 2 })), /needs the exact cutting engine, and it has not loaded/, "no engine: said so, nothing half-done");
  assert.deepStrictEqual(Array.from(m.parts[0].pos), Array.from(g.pos), "and the part is untouched");
  const doc = C.systemPrompt(m); assert.ok(/- round_edges \[target\]: Round off the sharp outside edges and corners/.test(doc) && /comes out a little smaller there/.test(doc) && /every sharp edge must be about twice the radius or longer/.test(doc) && /radius \(required\)/.test(doc.split("- round_edges")[1].split("\n")[0]), "the step is in the list the AI is given, with its radius marked as required");
});
// ------------------------------------------------------------------ print check: wall thickness in mm, and how parts meet
// Wall numbers: 800 points spread over the surface by area; from each, a ray straight into the material to the far side.
// A wall counts only where that far side faces back within 15° (two surfaces facing away from each other); a ray that only
// cuts across a corner (a pyramid's edge, a cone's rim) says nothing about a wall. A second ray goes straight out: a surface
// of the same part close in front is a groove between ridges.
const placed = (name, g, x, y, z) => { const s = shift(g, x, y, z); return C.newPart(name, s.pos, s.idx); };
const cube = (name, size, x, y, z) => placed(name, C.boxGeom(size, size, size), x, y + size / 2, z); // bottom at y
const hollowBox = (wall) => run([{ op: "add_shape", shape: "box", name: "cube", width: 40, height: 40, depth: 40, y: 20 }, { op: "hollow", target: { part: "cube" }, wall }], { parts: [] });
const warnsOf = (r) => r.issues.filter((i) => i.level !== "info").map((i) => i.text);
/** A rod with ring-shaped ridges — a screw thread without the twist: per pitch, a quarter at the full radius, a quarter sloping in, a quarter at the groove bottom (radius − depth), a quarter sloping out. */
function ridgedRod(R, pitch, L, depth, N = 64) {
  const prof = []; for (let k = 0; (k * pitch) / 4 <= L + 1e-9; k++) prof.push([(k * pitch) / 4, k % 4 < 2 ? R : R - depth]);
  const pos = [], idx = [], M = prof.length;
  for (let i = 0; i < N; i++) { const a = (2 * Math.PI * i) / N; for (const [y, r] of prof) pos.push(r * Math.cos(a), y, -r * Math.sin(a)); }
  const bot = pos.length / 3; pos.push(0, 0, 0, 0, prof[M - 1][0], 0);
  for (let i = 0; i < N; i++) { const j = (i + 1) % N; for (let k = 0; k < M - 1; k++) { const a = i * M + k, b = j * M + k; idx.push(a, b, a + 1, b, b + 1, a + 1); } idx.push(bot, j * M, i * M, bot + 1, i * M + M - 1, j * M + M - 1); }
  return { pos: new Float32Array(pos), idx: new Uint32Array(idx) };
}
t("print check · wall thickness: a 40 × 20 × 4 mm plate, a hollow box with 2 mm walls and a pipe with a 3 mm wall give the right millimetres", () => {
  // the plate: 77% of its surface is the two big faces, 4 mm apart, so the typical (median) wall is exactly 4; the thinnest
  // anywhere is also 4 (the sides measure 20 and 40). Flat faces: only rounding to 0.1 mm can differ, so the tolerance is 0.05.
  let r = P.printCheck({ parts: [placed("plate", C.boxGeom(40, 4, 20), 0, 2, 0)] }), w = r.parts[0].wall;
  near(w.median, 4, 0.05, "plate typical"); near(w.low, 4, 0.05, "plate thinnest (1st percentile)"); near(w.min, 4, 0.05, "plate true minimum");
  assert.strictEqual(w.samples, 800); assert.strictEqual(w.thin_pct, 0);
  // the hollow box: hollow makes the inside an exact smaller copy, so every wall — outside faces and inside faces — is 2 mm
  w = P.printCheck(hollowBox(2)).parts[0].wall; near(w.low, 2, 0.05, "hollow box thinnest"); near(w.min, 2, 0.05, "hollow box true minimum"); near(w.median, 2, 0.05, "hollow box typical");
  // the pipe (radius 15, bore 12): 64 flat sides each, facing each other, so the wall between the flats is 3 × cos(π/64) = 2.996 mm
  w = P.printCheck({ parts: [placed("pipe", P.KINDS.tube.make({ radius: 15, bore: 12, height: 30 }), 0, 15, 0)] }).parts[0].wall;
  near(w.median, 3, 0.05, "pipe typical"); near(w.low, 3, 0.05, "pipe thinnest");
  // the same plate inside-out is still measured into its material (and reported inside-out as before)
  const g = C.boxGeom(40, 4, 20), flip = new Uint32Array(g.idx); for (let k = 0; k < flip.length; k += 3) { const s = flip[k + 1]; flip[k + 1] = flip[k + 2]; flip[k + 2] = s; }
  r = P.printCheck({ parts: [placed("flip", { pos: g.pos, idx: flip }, 0, 2, 0)] }); near(r.parts[0].wall.median, 4, 0.05, "inside-out plate"); assert.ok(r.issues.some((i) => /inside-out/.test(i.text)));
  // a part with holes in its surface has no walls to measure; it is said, not guessed
  assert.deepStrictEqual(P.printCheck({ parts: [C.newPart("lid", g.pos, g.idx.slice(0, 30))] }).parts[0].wall, { skipped: "not a closed solid" });
});
t("print check · thin walls are warned about: 0.6 mm hollow box, a 0.4 mm fin on a big block (only 3% of its surface); 1 mm walls are not", () => {
  let r = P.printCheck(hollowBox(0.6)), warn = r.issues.find((i) => /thin walls/.test(i.text)); near(r.parts[0].wall.median, 0.6, 0.05);
  assert.ok(warn && warn.level === "warn" && /under 0\.8 mm/.test(warn.text) && /thinnest about 0\.6 mm/.test(warn.text), "0.6 mm walls are flagged, with the number: " + JSON.stringify(r.issues));
  assert.ok(r.parts[0].wall.thin_pct >= 90, "nearly all of the surface is thin: " + r.parts[0].wall.thin_pct);
  r = P.printCheck(hollowBox(1)); assert.deepStrictEqual(warnsOf(r), [], "1 mm walls are not thin"); near(r.parts[0].wall.low, 1, 0.05);
  r = P.printCheck(hollowBox(1), { minWall: 1.5 }); assert.ok(r.issues.some((i) => /thin walls \(under 1\.5 mm\)/.test(i.text)), "the limit can be raised");
  // a 60 mm block with a 0.4 × 10 × 36 mm fin joined on top: the fin is 3% of the surface (under 8%) but 720 mm² of 0.4 mm wall
  const j = P.csg(shift(C.boxGeom(60, 60, 60), 0, 30, 0), shift(C.boxGeom(0.4, 10, 36), 0, 64.5, 0), "union"); clean(j, "block with fin");
  r = P.printCheck({ parts: [C.newPart("block", j.pos, j.idx)] }); const w = r.parts[0].wall;
  assert.ok(r.issues.some((i) => i.level === "warn" && /thin walls/.test(i.text) && /thinnest about 0\.4 mm/.test(i.text)), "the fin is warned about: " + JSON.stringify(r.issues));
  near(w.low, 0.4, 0.05, "thinnest wall is the fin"); near(w.median, 60, 0.05, "typical is the block");
});
t("print check · no false alarms at sharp edges: pyramids, cones and every library shape show no thin walls and no 0.0 mm", () => {
  const cases = [["pyramid 8 × 8 × 8", run([{ op: "add_model", kind: "pyramid", width: 8, depth: 8, height: 8 }], { parts: [] })], ["pyramid 10 × 10 × 3", run([{ op: "add_model", kind: "pyramid", width: 10, depth: 10, height: 3 }], { parts: [] })],
    ["cone 20 wide × 6", run([{ op: "add_shape", shape: "cone", radius: 10, height: 6 }], { parts: [] })], ["cone 20 wide × 4", run([{ op: "add_shape", shape: "cone", radius: 10, height: 4 }], { parts: [] })]];
  for (const kind of Object.keys(P.KINDS)) cases.push(["library " + kind, run([{ op: "add_model", kind }], { parts: [] })]);
  for (const shape of ["box", "cylinder", "sphere", "cone"]) cases.push(["basic " + shape, run([{ op: "add_shape", shape }], { parts: [] })]);
  for (const [label, m] of cases) {
    const r = P.printCheck(m), w = r.parts[0].wall;
    assert.deepStrictEqual(warnsOf(r), [], label + ": no warnings");
    assert.ok(w.low === null || w.low >= 0.8, label + ": thinnest " + w.low); assert.ok(w.min === null || w.min >= 0.8, label + ": no 0.0 mm figure (" + w.min + ")"); assert.ok(w.median > 0.8, label + " typical " + w.median); assert.ok(w.low === null || w.low <= w.median + 0.05, label + ": thinnest " + w.low + " is never above typical " + w.median);
  }
  const pyr = P.printCheck(cases[0][1]).parts[0].wall; assert.deepStrictEqual([pyr.low, pyr.min], [null, null], "a pyramid has no walls between facing surfaces: it is solid all through");
});
t("print check · fine detail: ridges 0.8 mm apart are warned about, 2 mm apart are not (also the screw thread, when this copy has it)", () => {
  // ring-ridged rods made like a thread profile, groove depth 0.4 × pitch: at 0.8 mm pitch the grooves are 0.2–0.6 mm wide
  for (const [R, pitch, want] of [[4, 2, false], [4, 1.5, false], [2.5, 0.8, true], [4, 0.8, true]]) {
    const g = ridgedRod(R, pitch, 20, 0.4 * pitch); clean(g, "ridged rod"); const r = P.printCheck({ parts: [C.newPart("rod", g.pos, g.idx)] });
    assert.strictEqual(r.issues.some((i) => i.level === "warn" && /very fine detail/.test(i.text)), want, `radius ${R}, pitch ${pitch}: ${JSON.stringify(r.issues)} ${JSON.stringify(r.parts[0].wall)}`);
    assert.ok(!r.issues.some((i) => /thin walls/.test(i.text)), "a ridged rod has no thin walls");
  }
  if (P.KINDS.thread) for (const [o, want] of [[{}, false], [{ pitch: 1 }, false], [{ radius: 2.5, pitch: 0.8 }, true], [{ radius: 2.5, pitch: 0.5, length: 10 }, true]]) {
    const r = P.printCheck(run([{ op: "add_model", kind: "thread", ...o }], { parts: [] }));
    assert.strictEqual(warnsOf(r).some((x) => /very fine detail|thin walls/.test(x)), want, "thread " + JSON.stringify(o) + ": " + JSON.stringify(r.issues));
  } else console.log("    (no thread shape in this copy: its check runs once it is here)");
});
t("print check · narrow gaps: inside corners are no alarm; fine ridges and a narrow slot are named for what they are", () => {
  const union = (a, b) => P.csg(a, b, "union"), one = (g, name) => P.printCheck({ parts: [C.newPart(name, g.pos, g.idx)] }), fine = (r) => warnsOf(r).filter((x) => /fine detail|narrow slot|thin walls/.test(x));
  // a ball joined to a 60 × 4 × 60 mm plate, sunk in by different amounts: the crevice where they meet is a sharp inside corner, not a groove
  const plateG = shift(C.boxGeom(60, 4, 60), 0, 2, 0);
  for (const [r, sunk] of [[10, 2], [10, 5], [20, 1], [20, 0.5], [5, 1]]) { const res = one(union(plateG, shift(C.sphereGeom(r, 32), 0, 4 + r - sunk, 0)), "ball on plate"); assert.deepStrictEqual(fine(res), [], `ball r${r} sunk ${sunk} mm: ${JSON.stringify(res.parts[0].wall)}`); }
  // stars with 5 to 12 points at the default size (and 12 small ones, 1.7 mm points): inside corners only
  for (const o of [{}, { points: 6 }, { points: 8 }, { points: 10 }, { points: 12 }, { points: 12, radius: 8 }]) { const res = one(P.KINDS.star.make(o), "star"); assert.deepStrictEqual(fine(res), [], "star " + JSON.stringify(o) + ": " + JSON.stringify(res.parts[0].wall)); }
  // a 60-tooth gear of radius 10: teeth thinner than 0.8 mm with narrow gaps between → fine ridges
  let res = one(P.KINDS.gear.make({ teeth: 60, radius: 10 }), "gear"); assert.ok(warnsOf(res).some((x) => /very fine detail: ridges thinner than 0\.8 mm/.test(x)), JSON.stringify(res.issues));
  // two 20 mm blocks with a 0.3 mm slot between them (one solid): a narrow slot that may close up — not "ridges"
  res = one(union(union(shift(C.boxGeom(40.3, 4, 20), 0, -1.9, 0), shift(C.boxGeom(20, 20, 20), -10.15, 10, 0)), shift(C.boxGeom(20, 20, 20), 10.15, 10, 0)), "blocks");
  assert.deepStrictEqual(warnsOf(res).length, 1, JSON.stringify(res.issues)); assert.ok(/narrow slot: two faces only about 0\.3 mm apart/.test(warnsOf(res)[0]) && /close up/.test(warnsOf(res)[0]) && !/ridge/.test(warnsOf(res)[0]), warnsOf(res)[0]);
  // a comb of ten 0.4 mm fins: thin walls
  let comb = shift(C.boxGeom(40, 10, 40), 0, 5, 0); for (let i = 0; i < 10; i++) comb = union(comb, shift(C.boxGeom(0.4, 8, 30), -9 + i * 2, 13.9, 0));
  res = one(comb, "comb"); assert.ok(warnsOf(res).some((x) => /thin walls/.test(x) && /thinnest about 0\.4 mm/.test(x)), JSON.stringify(res.issues)); near(res.parts[0].wall.low, 0.4, 0.05);
  // a small 0.4 × 3 × 60 mm fin on a 100 mm block (360 mm², 0.6% of the surface): still warned, and the row says 0.4
  res = one(union(shift(C.boxGeom(100, 100, 100), 0, 50, 0), shift(C.boxGeom(0.4, 3, 60), 0, 101.4, 0)), "block"); assert.ok(warnsOf(res).some((x) => /thin walls/.test(x)), JSON.stringify(res.issues)); near(res.parts[0].wall.low, 0.4, 0.05);
  // a finished distance search says the distance exactly: no "at least"
  const c = P.printCheck({ parts: [cube("a", 20, 0, 0, 0), cube("b", 20, 20.3, 0, 0)] }).contacts[0]; assert.strictEqual(c.at_least, undefined, JSON.stringify(c));
});
t("print check · sharp edges, blades, skins under holes and V-notches: the right words and level, never “0.0 mm”", () => {
  const texts = (r) => r.issues.filter((i) => !/sit on the floor/.test(i.text)).map((i) => i.level + ": " + i.text), noZero = (r, label) => assert.ok(!/\b0\.0 mm/.test(JSON.stringify(r)), label + ": no 0.0 mm");
  const shape = (op) => P.printCheck(run([op], { parts: [] })), solid = (name, g) => P.printCheck({ parts: [C.newPart(name, g.pos, g.idx)] });
  const thinWarn = (w) => w.filter((x) => /^warn: .* has thin walls \(under 0\.8 mm\)/.test(x)), sharp = /, narrowing to a thin, sharp edge — they may break or not print/, edgeNote = /^info: .* has a thin, sharp outer edge that tapers to almost nothing/;
  // convex outline (x, y anticlockwise) pushed out along z, made to face outwards
  const prism = (poly, L) => { const n = poly.length, pos = [], idx = []; for (const z of [0, L]) for (const [x, y] of poly) pos.push(x, y, z); for (let i = 1; i < n - 1; i++) idx.push(0, i + 1, i, n, n + i, n + i + 1); for (let i = 0; i < n; i++) { const j = (i + 1) % n; idx.push(i, j, n + j, i, n + j, n + i); } return P.oriented({ pos: new Float32Array(pos), idx: new Uint32Array(idx) }); };
  // 1. a round hole just under a flat face: the skin over it is a thin wall (0.2, 0.4, 0.6 mm warn; a thin r1.5 hole with 0.3 mm too)
  for (const [r, skin] of [[3, 0.2], [3, 0.4], [3, 0.6], [1.5, 0.3]]) {
    let m = run([{ op: "add_shape", shape: "box", name: "block", width: 100, height: 25, depth: 60 }], { parts: [] }); const b = C.partBox(m.parts[0]);
    m = run([{ op: "hole", target: { part: "block" }, shape: "cylinder", radius: r, axis: "x", x: b.center[0], y: b.max[1] - skin - r, z: b.center[2] }], m);
    const res = P.printCheck(m), w = texts(res); assert.strictEqual(thinWarn(w).length, 1, `hole r${r}, skin ${skin}: ${JSON.stringify(w)}`); assert.ok(new RegExp(`thinnest about ${skin} mm`).test(thinWarn(w)[0]), thinWarn(w)[0]); noZero(res, "hole");
  }
  // 2. blades and ribs that narrow gently are thin walls (warn) — said "narrowing to a thin, sharp edge" when they run out to nothing
  for (const [label, g, toEdge] of [["blade 1.5 mm at the base (8.6°)", prism([[-0.75, 0], [0.75, 0], [0, 10]], 30), true], ["blade 2 mm at the base (11.4°)", prism([[-1, 0], [1, 0], [0, 10]], 30), true],
    ["30 mm block with a rib narrowing from 1.7 to 0.3 mm", P.csg(shift(C.boxGeom(30, 30, 30), 0, 15, 10), shift(prism([[-0.85, 0], [0.85, 0], [0.15, 8], [-0.15, 8]], 20), 0, 29.99, 0), "union"), false],
    ["ramp 30 × 3 (5.7°)", prism([[0, 0], [30, 0], [30, 3]], 20), true], ["roof 30 × 3 (11.3° a side)", prism([[0, 0], [30, 0], [15, 3]], 20), true], ["ramp 30 × 5 (9.5°)", prism([[0, 0], [30, 0], [30, 5]], 20), true]]) {
    const res = solid("blade", g), w = texts(res); assert.strictEqual(thinWarn(w).length, 1, label + ": " + JSON.stringify(w)); assert.strictEqual(sharp.test(thinWarn(w)[0]), toEdge, label + ": " + thinWarn(w)[0]); noZero(res, label);
  }
  // 3. a tube of 12, 16 or 24 flat sides with the inside turned half a side (0.5 mm thick at the narrowest): thin walls with a figure, not a "tapering edge"
  for (const n of [12, 16, 24]) {
    const ao = 10 * Math.cos(Math.PI / n), Ri = (ao - 0.5) / Math.cos(Math.PI / n), pos = [], idx = [], O = (k, i) => k * n + (i % n), I = (k, i) => 2 * n + k * n + (i % n);
    for (const y of [0, 10]) for (let i = 0; i < n; i++) pos.push(10 * Math.cos((2 * Math.PI * i) / n), y, 10 * Math.sin((2 * Math.PI * i) / n));
    for (const y of [0, 10]) for (let i = 0; i < n; i++) pos.push(Ri * Math.cos((2 * Math.PI * (i + 0.5)) / n), y, Ri * Math.sin((2 * Math.PI * (i + 0.5)) / n));
    const want = (a, b, c, dir) => { const P3 = (v) => [pos[v * 3], pos[v * 3 + 1], pos[v * 3 + 2]], A = P3(a), B = P3(b), D = P3(c), u = B.map((x, k) => x - A[k]), v = D.map((x, k) => x - A[k]), nn = [u[1] * v[2] - u[2] * v[1], u[2] * v[0] - u[0] * v[2], u[0] * v[1] - u[1] * v[0]], mid = [(A[0] + B[0] + D[0]) / 3, 0, (A[2] + B[2] + D[2]) / 3], d = dir === "up" ? [0, 1, 0] : dir === "down" ? [0, -1, 0] : dir === "out" ? mid : mid.map((x) => -x); if (nn[0] * d[0] + nn[1] * d[1] + nn[2] * d[2] > 0) idx.push(a, b, c); else idx.push(a, c, b); };
    for (let i = 0; i < n; i++) { want(O(0, i), O(1, i), O(0, i + 1), "out"); want(O(0, i + 1), O(1, i), O(1, i + 1), "out"); want(I(0, i), I(1, i), I(0, i + 1), "in"); want(I(0, i + 1), I(1, i), I(1, i + 1), "in"); for (const k of [0, 1]) { want(O(k, i), O(k, i + 1), I(k, i), k ? "up" : "down"); want(O(k, i + 1), I(k, i + 1), I(k, i), k ? "up" : "down"); } }
    const g = { pos: new Float32Array(pos), idx: new Uint32Array(idx) }; clean(g, n + "-sided tube"); const res = solid("tube", g), w = texts(res);
    assert.strictEqual(thinWarn(w).length, 1, n + ": " + JSON.stringify(w)); assert.ok(/\(thinnest about 0\.\d mm\)/.test(thinWarn(w)[0]) && !sharp.test(thinWarn(w)[0]), thinWarn(w)[0]); assert.ok(!w.some((x) => /taper|sharp edge/.test(x)), n + ": not a tapering edge " + JSON.stringify(w));
  }
  // 4. low cones and pyramids: under 15° a thin-wall warning in words (no 0.0 mm); 15°–20° a note about the feather edge; steeper: nothing
  for (const [label, op, kind] of [["cone 20 × 2 (11.3°)", { op: "add_shape", shape: "cone", radius: 10, height: 2 }, "warn"], ["pyramid 100 × 12 (13.5°)", { op: "add_model", kind: "pyramid", width: 100, depth: 100, height: 12 }, "warn"], ["pyramid 30 × 4 (14.9°)", { op: "add_model", kind: "pyramid", width: 30, depth: 30, height: 4 }, "warn"],
    ["pyramid 100 × 18 (19.8°)", { op: "add_model", kind: "pyramid", width: 100, depth: 100, height: 18 }, "note"], ["pyramid 30 × 6 (21.8°)", { op: "add_model", kind: "pyramid", width: 30, depth: 30, height: 6 }, "none"], ["pyramid 30 × 10 (33.7°)", { op: "add_model", kind: "pyramid", width: 30, depth: 30, height: 10 }, "none"],
    ["cone 20 × 4 (21.8°)", { op: "add_shape", shape: "cone", radius: 10, height: 4 }, "none"], ["cone 20 × 6 (31°)", { op: "add_shape", shape: "cone", radius: 10, height: 6 }, "none"], ["gear 48 teeth r10", { op: "add_model", kind: "gear", teeth: 48, radius: 10 }, "none"], ["nut 8 bore 5", { op: "add_model", kind: "nut", width: 8, bore: 5 }, "none"],
    ["default pyramid", { op: "add_model", kind: "pyramid" }, "none"], ["default cone", { op: "add_shape", shape: "cone" }, "none"]]) {
    const res = shape(op), w = texts(res); noZero(res, label);
    if (kind === "warn") { assert.strictEqual(w.length, 1, label + ": " + JSON.stringify(w)); assert.ok(sharp.test(thinWarn(w)[0] || ""), label + ": " + JSON.stringify(w)); }
    else if (kind === "note") assert.ok(w.length === 1 && edgeNote.test(w[0]), label + ": " + JSON.stringify(w));
    else assert.deepStrictEqual(w, [], label);
  }
  // a roof 30 × 5 (18.4° a side) gets the same note
  let res = solid("roof", prism([[0, 0], [30, 0], [15, 5]], 20)); assert.ok(texts(res).length === 1 && edgeNote.test(texts(res)[0]), JSON.stringify(texts(res)));
  // 5. 24-point stars: the V-shaped notches between the points are not a "0.0 mm slot" — a note about notches that close to a point
  for (const o of [{ points: 24, radius: 8 }, { points: 24 }]) {
    res = shape({ op: "add_model", kind: "star", ...o }); const w = texts(res); noZero(res, "star");
    assert.ok(w.some((x) => /^info: “star” has sharp, deep notches that close to a point/.test(x)), JSON.stringify(w)); assert.ok(!w.some((x) => /slot/.test(x)), JSON.stringify(w));
    assert.deepStrictEqual(w.filter((x) => x.startsWith("warn") && !/thin walls \(under 0\.8 mm\)/.test(x)), [], JSON.stringify(w)); // the small star's points are under 0.8 mm: a real thin-wall warning, with a figure
  }
  // 6. a real 0.3 mm slot between two blocks is still a slot, with its width
  const union = (a, b) => P.csg(a, b, "union"), slot = union(union(shift(C.boxGeom(40.3, 4, 20), 0, -1.9, 0), shift(C.boxGeom(20, 20, 20), -10.15, 10, 0)), shift(C.boxGeom(20, 20, 20), 10.15, 10, 0));
  assert.ok(solid("blocks", slot).issues.some((i) => i.level === "warn" && /narrow slot: two faces only about 0\.3 mm apart/.test(i.text)));
});
t("print check · narrow clearances between faceted faces are slots; parts that are mostly a 15–20° edge warn the same way however thin the tip", () => {
  const texts = (r) => r.issues.filter((i) => !/sit on the floor/.test(i.text)).map((i) => i.level + ": " + i.text), noZero = (r, label) => assert.ok(!/\b0\.0 mm/.test(JSON.stringify(r)), label + ": no 0.0 mm");
  const solid = (name, g) => P.printCheck({ parts: [C.newPart(name, g.pos, g.idx)] });
  const turnY = (g, rad) => { const c = Math.cos(rad), s = Math.sin(rad), pos = new Float32Array(g.pos); for (let i = 0; i < pos.length; i += 3) { const x = pos[i], z = pos[i + 2]; pos[i] = c * x - s * z; pos[i + 2] = s * x + c * z; } return { pos, idx: g.idx }; };
  const prism = (poly, L) => { const n = poly.length, pos = [], idx = []; for (const z of [0, L]) for (const [x, y] of poly) pos.push(x, y, z); for (let i = 1; i < n - 1; i++) idx.push(0, i + 1, i, n, n + i, n + i + 1); for (let i = 0; i < n; i++) { const j = (i + 1) % n; idx.push(i, j, n + j, i, n + j, n + i); } return P.oriented({ pos: new Float32Array(pos), idx: new Uint32Array(idx) }); };
  // a pin in a bore, one part: bore 3.3 mm, pin 3 mm (corner radius), both with n flat sides; the pin turned half a side, so the
  // clearance between them is 0.19–0.3 mm all the way round (it never closes): a narrow slot, as on master — not a "notch"
  for (const [n, turned] of [[12, true], [16, true], [24, true], [32, false]]) {
    const ring = P.csg(C.cylinderGeom(8, 8, 10, n), C.cylinderGeom(3.3, 3.3, 12, n), "subtract"); clean(ring, "ring " + n);
    const pin = turned ? turnY(C.cylinderGeom(3, 3, 10, n), Math.PI / n) : C.cylinderGeom(3, 3, 10, n), res = solid("pin in bore", P.merge([ring, pin])), w = texts(res);
    assert.ok(w.some((x) => /^warn: “pin in bore” has a narrow slot: two faces only about 0\.\d mm apart/.test(x)), n + " sides: " + JSON.stringify(w)); assert.ok(!w.some((x) => /notch/.test(x)), n + ": no notch"); noZero(res, "pin " + n);
  }
  // mostly a 15–20° edge: a 1.2 mm blade 4 mm tall (17°), and a flat face against a 17° face starting 0.05 or 0.15 mm apart —
  // all three warn, the same level whether the tip is 0.05 or 0.15 mm (it used to flip from a note to a warning)
  const sliver = (t0, deg, len) => prism([[0, 0], [len, 0], [len, t0 + len * Math.tan((deg * Math.PI) / 180)], [0, t0]].map(([x, y]) => [y, x]), 20);
  for (const [label, g] of [["blade 1.2 × 4", prism([[-0.6, 0], [0.6, 0], [0, 4]], 20)], ["wedge from 0.05 mm", sliver(0.05, 17, 2)], ["wedge from 0.15 mm", sliver(0.15, 17, 2)], ["16° sliver from 0.3 mm", sliver(0.3, 16, 1.7)], ["19° sliver from 0.3 mm", sliver(0.3, 19, 1.4)]]) {
    const res = solid("wedge", g), w = texts(res); assert.deepStrictEqual(w.filter((x) => x.startsWith("warn")).length, 1, label + ": " + JSON.stringify(w)); assert.ok(/^warn: “wedge” has thin walls \(under 0\.8 mm\) over about \d+% of the surface/.test(w.find((x) => x.startsWith("warn"))), label + ": " + JSON.stringify(w)); noZero(res, label);
    // the row's numbers come from the same readings as the warning: thinnest under the limit and never above typical
    const wl = res.parts[0].wall; assert.ok(wl.low !== null && wl.low < 0.8 && wl.low <= wl.median, label + ": thinnest " + wl.low + " / typical " + wl.median);
  }
  // a 10-sided tube (10 mm and 9.5 mm to the corners) with the inside turned half a side (18°): thin walls, not a "sharp outer edge"
  const tube = P.csg(C.cylinderGeom(10, 10, 20, 10), turnY(C.cylinderGeom(9.5, 9.5, 22, 10), Math.PI / 10), "subtract"); clean(tube, "10-sided tube");
  const res = solid("tube", tube), w = texts(res); assert.ok(w.some((x) => /^warn: “tube” has thin walls \(under 0\.8 mm\)/.test(x)), JSON.stringify(w)); assert.ok(!w.some((x) => /outer edge|tapers/.test(x)), JSON.stringify(w)); noZero(res, "tube"); assert.ok(res.parts[0].wall.low <= res.parts[0].wall.median && res.parts[0].wall.runs_out === "pinch", JSON.stringify(res.parts[0].wall));
});
t("print check · how parts meet: overlapping (with the shared volume), touching, small gap, apart, inside, floating", () => {
  const two = (b) => P.printCheck({ parts: [cube("a", 20, 0, 0, 0), b] }), one = (r) => r.contacts.filter((c) => c.b !== null);
  // a 20 mm cube pushed 5 mm into another: they share 5 × 20 × 20 = 2000 mm³
  let r = two(cube("b", 20, 15, 0, 0)), c = one(r)[0];
  assert.strictEqual(c.kind, "overlapping"); near(c.overlap_mm3, 2000, 2000 * 0.02, "shared volume ±2%");
  assert.ok(r.issues.some((i) => i.level === "info" && /overlap/.test(i.text) && /Combine/.test(i.text)), "plain words with the Combine hint"); assert.strictEqual(r.warnings, 0);
  // a shifted copy along two axes: 4 × 12 × 20 = 960 mm³
  c = one(two(cube("b", 20, 16, 0, 8)))[0]; near(c.overlap_mm3, 960, 960 * 0.02, "corner overlap");
  // face to face, exactly
  r = two(cube("b", 20, 20, 0, 0)); c = one(r)[0]; assert.deepStrictEqual([c.kind, c.distance_mm], ["touching", 0]); assert.deepStrictEqual(r.issues, [], "touching parts on the floor: nothing to warn about");
  // 0.04 mm still counts as touching; 0.3 mm is a small gap (warned); 0.6 mm and 5 mm are apart
  c = one(two(cube("b", 20, 20.04, 0, 0)))[0]; assert.strictEqual(c.kind, "touching"); near(c.distance_mm, 0.04, 1e-3);
  r = two(cube("b", 20, 20.3, 0, 0)); c = one(r)[0]; assert.strictEqual(c.kind, "small gap"); near(c.distance_mm, 0.3, 1e-3);
  assert.ok(r.issues.some((i) => i.level === "warn" && /only 0\.3 mm apart/.test(i.text) && /fuse/.test(i.text)), JSON.stringify(r.issues));
  c = one(two(cube("b", 20, 20.6, 0, 0)))[0]; assert.strictEqual(c.kind, "apart"); near(c.distance_mm, 0.6, 1e-3);
  r = two(cube("b", 20, 25, 0, 0)); c = one(r)[0]; assert.strictEqual(c.kind, "apart"); near(c.distance_mm, 5, 1e-3); assert.deepStrictEqual(r.issues, []);
  // corner to corner across a diagonal: √(0.2² + 0.2² + 0.2²) = 0.346 mm (edges and corners count, not just faces)
  c = one(two(cube("b", 20, 20.2, 20.2, 20.2)))[0]; near(c.distance_mm, Math.sqrt(0.12), 1e-3, "corner to corner"); assert.strictEqual(c.kind, "small gap");
  // a small cube wholly inside a big one: the surfaces never meet, but they overlap by the small cube's whole volume
  c = one(P.printCheck({ parts: [cube("big", 40, 0, 0, 0), cube("small", 10, 0, 10, 0)] }))[0]; assert.deepStrictEqual([c.kind, c.inside, c.overlap_mm3], ["overlapping", "small", 1000]);
  // floating: a cube 30 mm up in the air, measured from the bottom of the model
  r = two(cube("b", 20, 0, 30, 0)); const f = r.contacts.find((x) => x.kind === "floating");
  assert.deepStrictEqual([f.a, f.distance_mm], ["b", 30]); assert.ok(r.issues.some((i) => i.level === "warn" && i.part === "b" && /floating/.test(i.text)));
  // not floating: a cube resting on a cube that stands on the floor, and one held by a part it overlaps
  r = P.printCheck({ parts: [cube("a", 20, 0, 0, 0), cube("b", 10, 0, 20, 0), cube("c", 10, 0, 28, 0)] }); assert.ok(!r.contacts.some((x) => x.kind === "floating"), JSON.stringify(r.contacts));
  // a single part is never "floating" (the model-level floor note covers it), and has no contacts
  r = P.printCheck({ parts: [cube("a", 20, 0, 30, 0)] }); assert.deepStrictEqual(r.contacts, []); assert.ok(!r.issues.some((i) => /floating/.test(i.text)));
});
t("print check · parts with the same name, parts made of several pieces, many overlaps in one line", () => {
  // two parts both called "Cube" (as an OBJ file can have): the one in the air is still found floating
  let r = P.printCheck({ parts: [cube("Cube", 10, 0, 0, 0), cube("Cube", 10, 0, 40, 0)] }); const f = r.contacts.filter((x) => x.kind === "floating");
  assert.deepStrictEqual(f.map((x) => [x.ai, x.distance_mm]), [[1, 40]], JSON.stringify(r.contacts)); assert.strictEqual(r.issues.filter((i) => /floating/.test(i.text)).length, 1);
  // a part of two pieces (a loose 4 mm cube far away, and one inside a 40 mm block): every piece is looked at, not only the first
  const twoPieces = P.merge([shift(C.boxGeom(4, 4, 4), 100, 2, 0), shift(C.boxGeom(4, 4, 4), 0, 20, 0)]);
  let c = P.printCheck({ parts: [cube("block", 40, 0, 0, 0), C.newPart("bits", twoPieces.pos, twoPieces.idx)] }).contacts.find((x) => x.b === "bits");
  assert.deepStrictEqual([c.kind, c.overlap_mm3, c.inside], ["overlapping", 64, undefined], "one of its two pieces is inside: 4³ = 64 mm³ shared, and the part is not wholly inside");
  // a hollow box (outside and the inside of its cavity are two pieces) with a cube in the cavity: they do not overlap
  c = P.printCheck({ parts: [...hollowBox(2).parts, cube("cube in cavity", 10, 0, 15, 0)] }).contacts.find((x) => x.b === "cube in cavity");
  assert.notStrictEqual(c.kind, "overlapping", JSON.stringify(c));
  // six balls each sunk into a plate: one line about the overlaps, not one per pair
  const parts = [placed("plate", C.boxGeom(120, 4, 120), 0, 2, 0)]; for (let i = 0; i < 6; i++) parts.push(placed("ball " + (i + 1), C.sphereGeom(10, 24), -40 + i * 15, 12, 0));
  r = P.printCheck({ parts }); assert.ok(r.contacts.filter((x) => x.kind === "overlapping").length >= 6);
  assert.strictEqual(r.issues.filter((i) => i.level === "info" && /overlap/.test(i.text)).length, 1, JSON.stringify(r.issues)); assert.ok(r.issues.some((i) => /\d+ pairs of parts overlap/.test(i.text)));
});
t("print check · the closest distance is exact for slanted shapes too (corner to face, edge to edge)", () => {
  const turn = (g, deg) => { const c = Math.cos((deg * Math.PI) / 180), s = Math.sin((deg * Math.PI) / 180), pos = new Float32Array(g.pos); for (let i = 0; i < pos.length; i += 3) { const x = pos[i], z = pos[i + 2]; pos[i] = c * x - s * z; pos[i + 2] = s * x + c * z; } return { pos, idx: g.idx }; };
  const half = 10 * Math.SQRT2; // a 20 mm cube turned 45° about the up axis reaches 14.142 mm sideways, with an upright edge foremost
  const box = shift(C.boxGeom(20, 20, 20), 0, 10, 0), edge = shift(turn(C.boxGeom(20, 20, 20), 45), 10 + half + 0.25, 10, 0);
  near(P.partDistance(box, edge), 0.25, 1e-3, "upright edge to flat face");
  const tilt = (g, a, b) => { const c = Math.SQRT1_2, pos = new Float32Array(g.pos); for (let i = 0; i < pos.length; i += 3) { const u = pos[i + a], v = pos[i + b]; pos[i + a] = c * u - c * v; pos[i + b] = c * u + c * v; } return { pos, idx: g.idx }; };
  // one cube tipped onto an edge (that edge runs front to back, so its top edge does too); one above it tipped the other way (bottom edge runs left to right)
  const cross1 = shift(tilt(C.boxGeom(20, 20, 20), 0, 1), 0, half, 0), cross2 = shift(tilt(C.boxGeom(20, 20, 20), 1, 2), 0, 3 * half + 0.4, 0); // two edges crossing at right angles, 0.4 mm apart
  near(P.partDistance(cross1, cross2), 0.4, 1e-3, "edge across edge");
  assert.strictEqual(P.partDistance(box, shift(box, 5, 0, 0)), 0, "crossing surfaces are 0 apart");
});
t("print check · a detailed ball sunk 5 mm into a plate: the shared volume is counted on a grid and agrees with the exact cut within 5%", () => {
  const plateP = placed("plate", C.boxGeom(60, 10, 60), 0, 5, 0), ball = placed("ball", C.sphereGeom(20, 56), 0, 25, 0); // 6160 triangles
  const exact = Math.abs(vol(P.csg(plateP, ball, "intersect"))), c = P.printCheck({ parts: [plateP, ball] }).contacts[0];
  assert.strictEqual(c.kind, "overlapping"); if (P.engineName() === "built-in") assert.strictEqual(c.estimated, true, "counted, not cut");
  near(c.overlap_mm3, exact, exact * 0.05, "16 × 16 × 16 points over the 40 × 5 × 40 mm shared box: the curved edge costs a few %");
});
const ms = (fn) => { const t0 = process.hrtime.bigint(), out = fn(); return [Number(process.hrtime.bigint() - t0) / 1e6, out]; };
// Time limits below are about 4× what this machine measures with other jobs running, so a slow test computer does not fail
// them; the part that could run away (comparing pairs) is limited by counted work, not by the clock, and that IS checked exactly.
t("print check · limits: a 20,000-triangle model is quick; heavy pair comparisons stop on their own and say so", () => {
  const model = { parts: [placed("ball", C.sphereGeom(20, 100), 0, 24, 0), placed("plate", C.boxGeom(60, 4, 60), 0, 2, 0)] }; assert.strictEqual(P.partStats(model.parts[0]).triangles, 19800);
  let best = Infinity, r; for (let k = 0; k < 3; k++) { const [m, out] = ms(() => P.printCheck(model)); best = Math.min(best, m); r = out; }
  console.log(`    (20,000-triangle ball on a plate: ${best.toFixed(0)} ms, best of 3)`);
  assert.ok(best < 1500, "20k triangles: " + best); near(r.parts[0].wall.median, 40, 0.5, "a solid ball is as thick as it is wide"); assert.strictEqual(r.contacts[0].kind, "touching");
  // 40 balls (1104 triangles each) all overlapping one another: 780 pairs is too much to compare — it stops and says so, the same way every time
  const balls = []; for (let i = 0; i < 40; i++) balls.push(placed("s" + i, C.sphereGeom(10, 24), (i % 7) * 0.9, 10 + Math.floor(i / 7) * 0.9, (i % 3) * 0.9));
  const [m40, r40] = ms(() => P.printCheck({ parts: balls })); console.log(`    (40 overlapping balls: ${m40.toFixed(0)} ms, ${r40.contacts.length} of 780 pairs compared)`);
  assert.ok(m40 < 6000, "40 overlapping balls: " + m40); assert.ok(/Not every pair was compared/.test(r40.contacts_note), r40.contacts_note);
  assert.ok(r40.contacts.length > 0 && r40.contacts.length < 780 && r40.contacts.every((c) => c.kind === "overlapping")); assert.strictEqual(r40.issues.filter((i) => /overlap/.test(i.text)).length, 1, "one line for all the overlaps");
  assert.ok(!r40.issues.some((i) => /floating/.test(i.text)), "no floating verdict from an unfinished comparison");
  assert.deepStrictEqual(P.printCheck({ parts: balls }).contacts.length, r40.contacts.length, "the same number of pairs every time (counted work, not the clock)");
  // one overlapping pair of 2,812-triangle balls: counted on the grid, not cut
  const [m2, r2] = ms(() => P.printCheck({ parts: [placed("a", C.sphereGeom(20, 38), 0, 20, 0), placed("b", C.sphereGeom(20, 38), 7, 24, 3)] }));
  console.log(`    (two overlapping 2,812-triangle balls: ${m2.toFixed(0)} ms)`); assert.ok(m2 < 2000, "one overlapping pair: " + m2); assert.strictEqual(r2.contacts[0].kind, "overlapping");
  // a 19,800-triangle ball inside another 0.3 mm bigger: found to be inside
  const [mi, ri] = ms(() => P.printCheck({ parts: [placed("outer", C.sphereGeom(20, 100), 0, 20, 0), placed("inner", C.sphereGeom(19.7, 100), 0, 20, 0)] }));
  console.log(`    (19,800-triangle ball inside a ball 0.3 mm bigger: ${mi.toFixed(0)} ms)`); assert.ok(mi < 6000, "nested balls: " + mi); assert.deepStrictEqual([ri.contacts[0].kind, ri.contacts[0].inside], ["overlapping", "inner"]);
  // a far too detailed part is skipped and says so; over 40 parts are not paired
  const huge = placed("huge", C.sphereGeom(20, 560), 0, 20, 0); assert.ok(P.partStats(huge).triangles > 600000);
  r = P.printCheck({ parts: [huge] }); assert.deepStrictEqual(r.parts[0].wall, { skipped: "too detailed" });
  // a 183,000+ triangle part (an AI-built figure) is measured, not skipped
  const big = placed("big", C.sphereGeom(20, 300), 0, 20, 0); assert.ok(P.partStats(big).triangles > 150000 && P.partStats(big).triangles < 600000);
  r = P.printCheck({ parts: [big] }); assert.ok(r.parts[0].wall && !r.parts[0].wall.skipped && r.parts[0].wall.samples >= 800, "detailed part measured: " + JSON.stringify(r.parts[0].wall));
  const many = Array.from({ length: 41 }, (_, i) => cube("c" + i, 2, i * 3, 0, 0)); r = P.printCheck({ parts: many });
  assert.deepStrictEqual(r.contacts, []); assert.ok(/more than 40 parts/.test(r.contacts_note)); assert.strictEqual(r.parts[40].wall.median, 2);
});

// ------------------------------------------------------------------ print check keys, and "what did this change do?" (editCheck)
// Every problem printCheck names carries a stable machine key (no numbers from the geometry in it), so two checks of a changed model can be compared.
const KEYED = (() => {
  const prism = (poly, L) => { const n = poly.length, pos = [], idx = []; for (const z of [0, L]) for (const [x, y] of poly) pos.push(x, y, z); for (let i = 1; i < n - 1; i++) idx.push(0, i + 1, i, n, n + i, n + i + 1); for (let i = 0; i < n; i++) { const j = (i + 1) % n; idx.push(i, j, n + j, i, n + j, n + i); } return P.oriented({ pos: new Float32Array(pos), idx: new Uint32Array(idx) }); };
  const one = (name, g) => ({ parts: [C.newPart(name, g.pos, g.idx)] }), union = (a, b) => P.csg(a, b, "union"), box = C.boxGeom(20, 20, 20);
  const flip = (g, k) => { const r = { pos: g.pos, idx: Uint32Array.from(g.idx) }; for (let q = 0; q < (k || r.idx.length); q += 3) { const x = r.idx[q + 1]; r.idx[q + 1] = r.idx[q + 2]; r.idx[q + 2] = x; } return r; };
  const tip = (s) => { const pos = [0, 0, 0, 5, 10 * s, 5, -5, 10 * s, 5, -5, 10 * s, -5, 5, 10 * s, -5], idx = s > 0 ? [0, 2, 1, 0, 3, 2, 0, 4, 3, 0, 1, 4, 1, 2, 3, 1, 3, 4] : [0, 1, 2, 0, 2, 3, 0, 3, 4, 0, 4, 1, 1, 3, 2, 1, 4, 3]; return { pos: new Float32Array(pos), idx: new Uint32Array(idx) }; };
  const hourglass = P.tidy(P.merge([tip(1), tip(-1)])), threeFaces = { pos: new Float32Array([...box.pos, 0, 30, 0]), idx: Uint32Array.from([...box.idx, box.idx[0], box.idx[1], box.pos.length / 3]) };
  const flatTri = { pos: box.pos, idx: Uint32Array.from([...box.idx, 0, 0, 1]) };
  const models = {
    empty: { parts: [] }, bed: { parts: [cube("big", 300, 0, 0, 0)] }, floor: { parts: [cube("high", 20, 0, 5, 0)] },
    open: one("lid", { pos: box.pos, idx: box.idx.slice(0, 30) }), nonmanifold: one("fins", threeFaces), degenerate: one("flat", flatTri), insideout: one("shell", flip(box)),
    flipped: one("boxy", flip(box, 3)), pinch: one("hourglass", hourglass),
    wall: hollowBox(0.4), edge: one("roof", prism([[0, 0], [30, 0], [15, 5]], 20)), notch: run([{ op: "add_model", kind: "star", points: 24, radius: 8 }], { parts: [] }),
    detail: one("gear", P.KINDS.gear.make({ teeth: 60, radius: 10 })),
    slot: one("blocks", union(union(shift(C.boxGeom(40.3, 4, 20), 0, -1.9, 0), shift(C.boxGeom(20, 20, 20), -10.15, 10, 0)), shift(C.boxGeom(20, 20, 20), 10.15, 10, 0))),
    overlap: { parts: [cube("a", 20, 0, 0, 0), cube("b", 20, 15, 0, 0)] }, overlaps: { parts: [cube("a", 20, 0, 0, 0), cube("b", 20, 15, 0, 0), cube("c", 20, 30, 0, 0)] },
    inside: { parts: [cube("big", 40, 0, 0, 0), cube("small", 10, 0, 10, 0)] }, gap: { parts: [cube("a", 20, 0, 0, 0), cube("b", 20, 20.3, 0, 0)] },
    floating: { parts: [cube("a", 20, 0, 0, 0), cube("up", 10, 0, 40, 0)] },
  };
  return models;
})();
t("print check · every problem it can name carries a stable key with no measurement in it", () => {
  const seen = new Set(), kindOf = (k) => k.split(":")[0];
  for (const [label, model] of Object.entries(KEYED)) {
    const r = P.printCheck(model);
    for (const i of r.issues) {
      assert.ok(typeof i.key === "string" && i.key.length > 0, `${label}: an issue has no key: ${JSON.stringify(i)}`);
      assert.ok(!/\d/.test(i.key), `${label}: key “${i.key}” has a digit (all part names here are digit-free, so it must come from a measurement)`);
      assert.ok(typeof i.level === "string" && typeof i.text === "string" && "part" in i, "level, text and part are still there");
      seen.add(kindOf(i.key));
    }
    assert.strictEqual(new Set(r.issues.map((i) => i.key)).size, r.issues.length, `${label}: two issues share a key: ${r.issues.map((i) => i.key)}`);
  }
  for (const k of ["empty", "bed", "floor", "open", "nonmanifold", "degenerate", "insideout", "flipped", "pinch", "wall", "edge", "notch", "detail", "slot", "overlap", "inside", "gap", "floating"]) assert.ok(seen.has(k), `no model made the check name a “${k}” problem (seen: ${[...seen]})`);
  // the same problem keeps its key when the numbers change (a thinner wall, a bigger overlap)
  assert.deepStrictEqual(P.printCheck(hollowBox(0.3)).issues.map((i) => i.key), P.printCheck(hollowBox(0.5)).issues.map((i) => i.key));
  assert.deepStrictEqual(P.printCheck({ parts: [cube("a", 20, 0, 0, 0), cube("b", 20, 15, 0, 0)] }).issues.map((i) => i.key), P.printCheck({ parts: [cube("a", 20, 0, 0, 0), cube("b", 20, 10, 0, 0)] }).issues.map((i) => i.key));
  assert.deepStrictEqual(P.printCheck(KEYED.gap).issues.map((i) => i.key), ["gap:a|b"], "names are sorted inside a pair key");
  assert.deepStrictEqual(P.printCheck({ parts: [cube("b", 20, 0, 0, 0), cube("a", 20, 20.3, 0, 0)] }).issues.map((i) => i.key), ["gap:a|b"]);
});
t("edit check · a part moved into another is reported as that one new overlap, naming both parts and the shared volume", () => {
  const before = { parts: [cube("base", 20, 0, 0, 0), cube("gear", 20, 40, 0, 0)] }, after = { parts: [cube("base", 20, 0, 0, 0), cube("gear", 20, 15, 0, 0)] };
  const r = P.editCheck(before, after);
  assert.deepStrictEqual(r.added.map((i) => i.key), ["overlap:base|gear"], JSON.stringify(r)); assert.deepStrictEqual(r.fixed, []); assert.strictEqual(r.ok, false); assert.strictEqual(r.partial, false);
  const a = r.added[0]; assert.deepStrictEqual(a.parts, ["base", "gear"]); assert.strictEqual(a.level, "info");
  assert.ok(/“base” now overlaps “gear” by about 2000 mm³/.test(a.text), a.text); assert.ok(!/0\.0 mm/.test(a.text));
  // already overlapping before: a bigger overlap is not news; moving apart is a fix
  const was = { parts: [cube("base", 20, 0, 0, 0), cube("gear", 20, 15, 0, 0)] }, deeper = { parts: [cube("base", 20, 0, 0, 0), cube("gear", 20, 8, 0, 0)] };
  assert.deepStrictEqual(P.editCheck(was, deeper), { added: [], fixed: [], ok: true, partial: false });
  const fixed = P.editCheck(was, before); assert.deepStrictEqual([fixed.added, fixed.fixed.map((i) => i.key), fixed.ok], [[], ["overlap:base|gear"], true]); assert.ok(/no longer overlap/.test(fixed.fixed[0].text));
  // one part completely inside another
  const nested = P.editCheck({ parts: [cube("big", 40, 0, 0, 0), cube("small", 10, 0, 60, 0)] }, KEYED.inside);
  assert.deepStrictEqual(nested.added.map((i) => i.key), ["inside:big|small"], JSON.stringify(nested)); assert.ok(/“small” is now completely inside “big”/.test(nested.added[0].text));
  // a pair that goes from partly overlapping to completely inside is the same old problem, not a new one
  const partly = { parts: [cube("big", 40, 0, 0, 0), cube("small", 10, 0, 35, 0)] };
  assert.deepStrictEqual(P.editCheck(partly, KEYED.inside), { added: [], fixed: [], ok: true, partial: false }); assert.deepStrictEqual(P.editCheck(KEYED.inside, partly), { added: [], fixed: [], ok: true, partial: false });
  // a small gap shows the real distance, and is a warning
  const g2 = P.editCheck({ parts: [cube("a", 20, 0, 0, 0), cube("b", 20, 40, 0, 0)] }, KEYED.gap); assert.deepStrictEqual(g2.added.map((i) => [i.key, i.level]), [["gap:a|b", "warn"]]); assert.ok(/“a” and “b” are now only 0\.3 mm apart/.test(g2.added[0].text), g2.added[0].text);
});
t("edit check · lifting a part off the floor is a new floating part; putting it back is a fix", () => {
  const onTop = { parts: [cube("base", 20, 0, 0, 0), cube("top", 10, 0, 20, 0)] }, lifted = { parts: [cube("base", 20, 0, 0, 0), cube("top", 10, 0, 25, 0)] };
  let r = P.editCheck(onTop, lifted); assert.deepStrictEqual(r.added.map((i) => [i.key, i.level, i.parts]), [["floating:top", "warn", ["top"]]], JSON.stringify(r)); assert.ok(/“top” is floating/.test(r.added[0].text)); assert.deepStrictEqual(r.fixed, []);
  r = P.editCheck(lifted, onTop); assert.deepStrictEqual([r.added, r.fixed.map((i) => i.key), r.ok, r.partial], [[], ["floating:top"], true, false]); assert.ok(/“top” is no longer floating/.test(r.fixed[0].text));
  // a problem the model already had is never reported again
  const hover = { parts: [cube("base", 20, 0, 0, 0), cube("float", 10, 0, 50, 0), cube("mover", 20, 60, 0, 0)] };
  r = P.editCheck(hover, { parts: [cube("base", 20, 0, 0, 0), cube("float", 10, 0, 50, 0), cube("mover", 20, 15, 0, 0)] });
  assert.deepStrictEqual(r.added.map((i) => i.key), ["overlap:base|mover"], JSON.stringify(r)); assert.ok(!r.added.some((i) => /float/.test(i.key)) && !r.fixed.length);
  // nothing changed: nothing reported, and the many old problems stay out
  const old = { parts: [KEYED.open.parts[0], cube("base", 20, 0, 0, 0), cube("float", 10, 0, 50, 0)] }; assert.deepStrictEqual(P.editCheck(old, old), { added: [], fixed: [], ok: true, partial: true });
});
t("edit check · scaling past the print bed, a thin wall, and a hole in the surface are each reported once, by name", () => {
  let r = P.editCheck({ parts: [cube("box", 20, 0, 0, 0)] }, { parts: [cube("box", 300, 0, 0, 0)] }); assert.deepStrictEqual(r.added.map((i) => i.key), ["bed"]); assert.ok(/Too big for a 220 × 250 × 220 mm print bed/.test(r.added[0].text));
  r = P.editCheck({ parts: [cube("box", 300, 0, 0, 0)] }, { parts: [cube("box", 20, 0, 0, 0)] }); assert.deepStrictEqual([r.added, r.fixed.map((i) => i.key)], [[], ["bed"]]);
  assert.deepStrictEqual(P.editCheck({ parts: [cube("box", 300, 0, 0, 0)] }, { parts: [cube("box", 250, 0, 0, 0)] }, { bed: [400, 400, 400] }).added, [], "the bed size is passed through");
  r = P.editCheck(hollowBox(2), hollowBox(0.4)); assert.deepStrictEqual(r.added.map((i) => i.key), ["wall:cube"], JSON.stringify(r)); assert.ok(/thin walls/.test(r.added[0].text));
  assert.deepStrictEqual(P.editCheck(hollowBox(2), hollowBox(1.2), { minWall: 1.5 }).added.map((i) => i.key), ["wall:cube"], "minWall is passed through"); assert.deepStrictEqual(P.editCheck(hollowBox(2), hollowBox(1.2)).added, []);
  r = P.editCheck(hollowBox(0.4), hollowBox(2)); assert.deepStrictEqual([r.added, r.fixed.map((i) => i.key), r.fixed[0].text], [[], ["wall:cube"], "“cube” no longer has thin walls."]);
  const lid = (g) => ({ parts: [C.newPart("lid", g.pos, g.idx)] }), b20 = C.boxGeom(20, 20, 20);
  r = P.editCheck(lid(b20), lid({ pos: b20.pos, idx: b20.idx.slice(0, 30) })); assert.ok(r.added.some((i) => i.key === "open:lid" && i.level === "error" && /open edge/.test(i.text)), JSON.stringify(r)); assert.ok(r.added.every((i) => i.key === "open:lid"), "an open part is not also reported as thin or inside-out: " + JSON.stringify(r.added.map((i) => i.key)));
});
t("edit check · renaming or removing a part invents nothing", () => {
  const set = (lid, extra) => ({ parts: [cube("base", 20, 0, 0, 0), cube(lid, 20, 15, 0, 0), cube("up", 10, 0, 50, 0), ...(extra || [])] });
  assert.deepStrictEqual(P.editCheck(set("lid"), set("cover")), { added: [], fixed: [], ok: true, partial: false }, "an overlapping, a floating part: a renamed overlapping part is the same pair");
  const reName = (m, from, to) => ({ parts: m.parts.map((p) => (p.name === from ? { ...p, name: to } : p)) });
  assert.deepStrictEqual(P.editCheck(set("lid"), reName(set("lid"), "up", "roof")), { added: [], fixed: [], ok: true, partial: false }, "a renamed floating part is not new");
  // removing a part: its problems are gone with it — no fix is claimed, nothing new appears
  let r = P.editCheck(set("lid"), { parts: set("lid").parts.filter((p) => p.name !== "up") }); assert.deepStrictEqual([r.added, r.fixed], [[], []]);
  r = P.editCheck(set("lid"), { parts: set("lid").parts.filter((p) => p.name !== "lid") }); assert.deepStrictEqual([r.added, r.fixed], [[], []], JSON.stringify(r));
  // taking away the part everything stood on: the rest is now the whole model, so it is not "floating" (only the model's height above the floor is news)
  r = P.editCheck({ parts: [cube("base", 20, 0, 0, 0), cube("on", 10, 0, 20, 0)] }, { parts: [cube("on", 10, 0, 20, 0)] }); assert.deepStrictEqual(r.added.map((i) => i.key), ["floor"], "the model now hangs above the floor (true), but the last part is not 'floating'");
  // a part added by the change that is itself a problem is reported
  r = P.editCheck(set("lid"), set("lid", [cube("new bit", 5, 60, 70, 0)])); assert.deepStrictEqual(r.added.map((i) => i.key), ["floating:new bit"]);
  // an empty model
  assert.deepStrictEqual(P.editCheck(set("lid"), { parts: [] }).added.map((i) => i.key), ["empty"]);
  assert.deepStrictEqual(P.editCheck({ parts: [] }, { parts: [] }).added, []);
});
t("extension hook: a feature file adds a menu item once, and a bad definition is refused", () => {
  const E = require(path.join(APP, "mesh3d-ext.js")); const before = E.items.length;
  assert.strictEqual(E.add({ id: "demo-x", menu: "Tools", label: "Demo", run() {} }), true);
  assert.strictEqual(E.add({ id: "demo-x", run() {} }), false, "the same id is added only once");
  assert.strictEqual(E.items.length, before + 1); assert.deepStrictEqual(E.items[before], { id: "demo-x", menu: "Tools", label: "Demo" });
  assert.throws(() => E.add({ id: "Bad Id", run() {} })); assert.throws(() => E.add({ id: "ok" }));
  E.items.pop(); delete E.acts["demo-x"];
});
t("edit check · a check that did not finish says so, reports nothing as fixed, and nothing it did not measure as added", () => {
  const many = (lift) => ({ parts: Array.from({ length: 41 }, (_, i) => cube("c" + i, 2, i * 3, i === 7 ? lift : 0, 0)) });
  let r = P.editCheck(many(0), many(5)); assert.strictEqual(r.partial, true); assert.deepStrictEqual([r.added, r.fixed], [[], []], "more than 40 parts: how they meet was not compared, so nothing is said about floating");
  const lid = (g, name) => C.newPart(name || "lid", g.pos, g.idx), b = C.boxGeom(20, 20, 20), shut = (a) => ({ parts: [...(a || []), lid(b)] }), openLid = (a) => ({ parts: [...(a || []), lid({ pos: b.pos, idx: b.idx.slice(0, 30) })] });
  const crowd = (n, lift) => Array.from({ length: n }, (_, i) => cube("d" + i, 2, i * 3, i === 7 ? lift : 0, 40));
  r = P.editCheck({ parts: [...crowd(41, 0), ...openLid().parts] }, { parts: [...crowd(41, 0), ...shut().parts] }); assert.strictEqual(r.partial, true); assert.deepStrictEqual(r.fixed, [], "the hole is gone, but this check did not finish: no fix is claimed"); assert.ok(r.added.every((i) => i.key !== "open:lid"));
  // a part that is not a closed solid makes the model's how-parts-meet note, yet pairs of the closed parts are still compared and a new overlap is still found
  const has = (x) => ({ parts: [cube("base", 20, 0, 0, 0), cube("mover", 20, x, 0, 0), ...openLid().parts.map((p) => ({ ...p, name: "hole" }))] });
  r = P.editCheck(has(60), has(15)); assert.strictEqual(r.partial, true); assert.deepStrictEqual(r.added.map((i) => i.key), ["overlap:base|mover"], JSON.stringify(r)); assert.deepStrictEqual(r.fixed, []);
  // …and the open part's own old error is never reported again, and a floating test is not guessed at
  const fl = (y) => ({ parts: [cube("base", 20, 0, 0, 0), cube("top", 10, 0, y, 0), ...openLid().parts.map((p) => ({ ...p, name: "hole" }))] });
  r = P.editCheck(fl(20), fl(25)); assert.deepStrictEqual(r.added, [], "floating is only judged when every part could be compared: " + JSON.stringify(r)); assert.strictEqual(r.partial, true);
  // a ready-made check of the first model gives the same answer, and is not recomputed
  const before = { parts: [cube("base", 20, 0, 0, 0), cube("gear", 20, 40, 0, 0)] }, after = { parts: [cube("base", 20, 0, 0, 0), cube("gear", 20, 15, 0, 0)] }, bc = P.printCheck(before);
  assert.deepStrictEqual(P.editCheck(before, after, { beforeCheck: bc }), P.editCheck(before, after));
  assert.deepStrictEqual(P.editCheck(before, after, { beforeCheck: P.printCheck(after) }).added, [], "the ready-made check is the one used (here: a check of the later model, so nothing is new)");
});

// ------------------------------------------------------------------ the Manifold engine (app/vendor/manifold), as the screen uses it
// Everything above ran on the built-in cutter (no engine is loaded in Node until someone hands one over). Now the vendored
// engine is loaded exactly as the browser loads it, the checks about cutting are run again through it, and then the things only
// the engine can do.
(async () => {
  const builtIn = n;
  assert.strictEqual(P.engineName(), "built-in", "nothing is loaded until the screen asks for it");
  const mod = await import(require("url").pathToFileURL(path.join(APP, "vendor", "manifold", "manifold.js")).href), wasm = await mod.default(); wasm.setup();
  P.setEngine({}); assert.strictEqual(P.engineName(), "built-in", "something that is not the engine is refused"); P.setEngine(wasm); assert.strictEqual(P.engineName(), "manifold");
  const again = ["join: ", "hollow + drain", "hole: ", "combine: ", "a part name saved with a space", "stress: ", "split: ", "pattern: ", "a needle-thin triangle", "a shape made of needle-thin triangles only", "the bolt is ONE solid", "a fine ball joined to a rod", "a real job, step by step", "print check · how parts meet"];
  const rerun = ALL.filter(([name]) => again.some((a) => name.startsWith(a))); assert.strictEqual(rerun.length, 18, "the cutting checks to repeat: " + rerun.length);
  for (const [name, fn] of rerun) t("with Manifold · " + name, fn);

  t("with Manifold · 60 holes of mixed shapes in one block, one after another: closed after every single hole (the built-in cutter leaves its first gap between hole 19 and 28)", () => {
    let seed = 1; const rnd = () => (seed = (seed * 1103515245 + 12345) % 2147483648) / 2147483648;
    let m = run([{ op: "add_model", kind: "rounded_box", name: "body", width: 100, depth: 60, height: 25, radius: 3 }], { parts: [] }), v0 = vol(part(m, "body"));
    for (let i = 0; i < 60; i++) { const c = C.modelBox(m).center, r = rnd(), op = { op: "hole", target: { part: "body" }, shape: r < 0.5 ? "cylinder" : r < 0.8 ? "box" : "sphere", radius: 1 + rnd() * 4, width: 2 + rnd() * 8, height: 2 + rnd() * 8, depth: 2 + rnd() * 8, axis: ["x", "y", "z"][Math.floor(rnd() * 3)], x: c[0] + (rnd() - 0.5) * 90, y: c[1] + (rnd() - 0.5) * 20, z: c[2] + (rnd() - 0.5) * 50 };
      m = run([op], m); const p = part(m, "body"), v1 = vol(p); clean(p, `after hole ${i + 1} (${op.shape})`); assert.ok(v1 < v0 + 1e-6 && v1 > 0, `hole ${i + 1} only takes material away`); v0 = v1; }
    assert.ok(part(m, "body").idx.length / 3 < 45000, "and the part stays light: " + part(m, "body").idx.length / 3 + " triangles after 60 holes");
  });

  t("with Manifold · 25 cuts and joins at odd angles in a row (six different runs): every step closed, every volume right", () => {
    const rot = (g, ax, deg) => { const r = C.applyOp({ parts: [C.newPart("t", new Float32Array(g.pos), new Uint32Array(g.idx))] }, { op: "rotate", target: { part: "t" }, axis: ax, degrees: deg }); return { pos: r.parts[0].pos, idx: r.parts[0].idx }; };
    for (const s0 of [1, 2, 3, 4, 5, 6]) { let seed = s0; const rnd = () => (seed = (seed * 1103515245 + 12345) % 2147483648) / 2147483648; let a = P.KINDS.rounded_box.make({ width: 40, height: 20, depth: 30 });
      for (let i = 0; i < 25; i++) { let b = [() => C.cylinderGeom(1 + rnd() * 4, 1 + rnd() * 4, 40, 40), () => C.sphereGeom(2 + rnd() * 5, 16), () => C.boxGeom(2 + rnd() * 8, 2 + rnd() * 8, 2 + rnd() * 8)][Math.floor(rnd() * 3)](); b = rot(b, "x", rnd() * 90); b = rot(b, "z", rnd() * 90); b = P.shift(b, (rnd() - 0.5) * 40, (rnd() - 0.5) * 20, (rnd() - 0.5) * 30);
        const mode = rnd() < 0.7 ? "subtract" : "union", I = P.csg(a, b, "intersect"), r = P.csg(a, b, mode), vi = I.idx.length ? vol(I) : 0, label = `run ${s0}, step ${i + 1} (${mode})`;
        clean(r, label); if (I.idx.length) clean(I, label + " overlap"); near(vol(r), mode === "subtract" ? vol(a) - vi : vol(a) + vol(P.oriented(b)) - vi, 1e-3 * vol(a) + 0.01, label + " volume"); a = r; } }
  });

  t("with Manifold · very detailed shapes: two 31,500-triangle balls are joined (the built-in cutter refuses anything over 28,000); the limit is now 300,000", () => {
    const a = P.oriented(C.sphereGeom(20, 126)), b = P.oriented(shift(C.sphereGeom(20, 126), 9, 3, 4)); assert.strictEqual(a.idx.length / 3 + b.idx.length / 3, 63000);
    const r = incExc(a, b, "two fine balls"); assert.ok(r.U.idx.length / 3 < 63000, "the join has fewer triangles than the two balls together: " + r.U.idx.length / 3);
    P.setEngine(null); assert.throws(() => P.csg(a, b, "union"), /too detailed.*28000/, "without the engine the old limit and message still hold"); P.setEngine(wasm);
    const big = P.KINDS.torus.make({}), many = P.merge(Array.from({ length: 190 }, (_, i) => shift(big, i * 60, 0, 0))); assert.throws(() => P.csg(many, big, "union"), /too detailed.*300000/);
  });

  t("with Manifold · a shape that is not a closed solid is not given to the engine: the built-in cutter answers exactly as before", () => {
    const g = C.boxGeom(10, 10, 10), open = { pos: g.pos, idx: g.idx.slice(0, g.idx.length - 6) }, cyl = shift(C.cylinderGeom(2, 2, 30, 24), 1, 0, 1); assert.ok(P.edgeStats(open).open > 0, "a box with one face missing");
    assert.strictEqual(P.exactCsg(P.oriented(open), P.oriented(cyl), "subtract"), null, "the engine declines it"); assert.ok(P.exactCsg(P.oriented(g), P.oriented(cyl), "subtract"), "the closed box it takes");
    const withE = P.csg(open, cyl, "subtract"); P.setEngine(null); const without = P.csg(open, cyl, "subtract"); P.setEngine(wasm);
    assert.deepStrictEqual([...withE.idx], [...without.idx]); assert.deepStrictEqual([...withE.pos], [...without.pos]);
    const fine = P.KINDS.torus.make({}), lots = P.merge(Array.from({ length: 20 }, (_, i) => shift(fine, i * 60, 0, 0))), holed = { pos: lots.pos, idx: lots.idx.slice(0, lots.idx.length - 3) };
    assert.throws(() => P.csg(holed, fine, "union"), /not a closed solid.*too detailed/, "not closed AND too detailed for the fallback: said in so many words");
  });

  t("with Manifold · the same cut twice gives the same numbers; edges too short to see are removed; the engine can be switched off again", () => {
    const a = P.KINDS.gear.make({}), b = shift(C.cylinderGeom(4, 4, 30, 40), 6.3, 0, 2.1), r1 = P.csg(a, b, "subtract"), r2 = P.csg(a, b, "subtract");
    assert.deepStrictEqual([...r1.pos], [...r2.pos]); assert.deepStrictEqual([...r1.idx], [...r2.idx]);
    // tidy: a square of two triangles whose corner is doubled 0.0004 mm away, plus the sliver between the two copies
    const sq = { pos: new Float32Array([0, 0, 0, 10, 0, 0, 10, 0, 10, 0, 0, 10, 10.0004, 0, 10]), idx: new Uint32Array([0, 2, 1, 0, 3, 4, 0, 4, 2]) }, td = P.tidy(sq);
    assert.strictEqual(td.idx.length / 3, 2, "the sliver is gone"); assert.strictEqual(td.pos.length / 3, 4, "and so is the doubled corner"); assert.strictEqual(P.edgeStats(td).degenerate, 0);
    // two points in the same thousandth-of-a-millimetre cell become one even when no edge joins them — exactly what the closed-solid check assumes
    const two = P.tidy({ pos: new Float32Array([0, 0, 0, 5, 0, 0, 0, 0, 5, 0.0002, 0, 0, 0, 5, 0, 5, 0, 0]), idx: new Uint32Array([0, 1, 2, 3, 4, 5]) }); assert.strictEqual(two.pos.length / 3, 4); assert.strictEqual(two.idx.length / 3, 2); assert.strictEqual(two.idx[0], two.idx[3], "both triangles now use the same corner");
    assert.deepStrictEqual(P.weldPoints({ pos: new Float32Array([0, 0, 0, 1, 0, 0, 0, 1, 0, 0, 0, 0, 0, 1, 0, 1, 1, 0]), idx: null }, 0).pos.length / 3, 4, "weldPoints: points at exactly the same place become one");
    P.setEngine(null); assert.strictEqual(P.engineName(), "built-in"); clean(P.csg(a, b, "subtract"), "built-in again"); P.setEngine(wasm);
  });

  // ---- Round edges (needs the engine). The rule: only the material hugging a sharp outside edge goes; everything else stays put.
  const blockOf = (g, name) => ({ parts: [C.newPart(name || "block", new Float32Array(g.pos), new Uint32Array(g.idx))] });
  const rounded = (g, o) => part(run([{ op: "round_edges", target: { part: "block" }, ...o }], blockOf(g)), "block");
  t("with Manifold · round edges + print check: a rounded or flat-cut block, plate and pipe show no thin-wall warning, and their walls measure the same", () => {
    for (const [name, g, o, wall] of [["block", shift(C.boxGeom(40, 20, 10), 0, 10, 0), { radius: 2 }, 10], ["block, flat cut", shift(C.boxGeom(40, 20, 10), 0, 10, 0), { radius: 4, mode: "chamfer" }, 10], ["plate", shift(C.boxGeom(40, 4, 20), 0, 2, 0), { radius: 1.5 }, 4], ["pipe", shift(P.KINDS.tube.make({ radius: 15, bore: 12, height: 30 }), 0, 15, 0), { radius: 0.5 }, 3]]) {
      const q = rounded(g, o), r = P.printCheck({ parts: [q] }), w = r.parts[0].wall; clean(q, name);
      assert.deepStrictEqual(warnsOf(r), [], name + ": no warning after rounding: " + JSON.stringify(r.issues)); assert.strictEqual(w.thin_pct, 0, name); near(w.low, wall, 0.05, name + " thinnest wall");
    }
  });
  const sizeOf = (p) => P.boxOfPos(p.pos).size, eachPoint = (p, fn) => { for (let i = 0; i < p.pos.length; i += 3) fn(p.pos[i], p.pos[i + 1], p.pos[i + 2]); };
  const euler = (p) => { const e = P.edgeStats(p); return e.verts - e.edges + p.idx.length / 3; }; // 2 for a solid without holes, 0 with one hole through it

  t("with Manifold · round edges: a 40 × 20 × 10 mm box with radius 2 becomes the true rounded box — same size, faces still flat, every point on the ideal surface, volume by the formula", () => {
    const a = 40, b = 20, c = 10, r = 2, g = C.boxGeom(a, b, c), p = rounded(g, { radius: r }), h = [a / 2, b / 2, c / 2];
    clean(p, "rounded box"); assert.strictEqual(P.components(p).length, 1, "one solid");
    sizeOf(p).forEach((s, i) => near(s, [a, b, c][i], 1e-6, "outer size along " + "xyz"[i] + " is unchanged:")); // (the task allows 1–2 %; it is exact, because only edge material is removed)
    // The ideal shape is "every point within r of a box that is r smaller all round". Its volume:
    //   V = a'b'c' + 2r(a'b' + b'c' + c'a') + πr²(a' + b' + c') + (4/3)πr³,   with a' = a − 2r, b' = b − 2r, c' = c − 2r
    const A = a - 2 * r, B = b - 2 * r, Cc = c - 2 * r, ideal = A * B * Cc + 2 * r * (A * B + B * Cc + Cc * A) + Math.PI * r * r * (A + B + Cc) + (4 / 3) * Math.PI * r ** 3, v = vol(p);
    near(ideal, 7770.3598, 1e-3, "the formula:"); assert.ok(v < a * b * c, "material was removed");
    assert.ok(v <= ideal + 0.5 && v >= ideal * (1 - 0.001), `volume within 0.1 % of the formula and never more than it (flat facets lie inside the true curve): ${v} against ${ideal}`);
    near((a * b * c - v) / (a * b * c - ideal), 1, 0.03, "the removed material is within 3 % of the formula's:");
    // every corner point of the result lies on the ideal surface (distance from it under a thousandth of a millimetre), so the
    // flat faces are still exactly flat and the edges have exactly this radius; the middle of every facet is within 0.04 mm of it
    const off = (x, y, z) => Math.hypot(Math.max(Math.abs(x) - (h[0] - r), 0), Math.max(Math.abs(y) - (h[1] - r), 0), Math.max(Math.abs(z) - (h[2] - r), 0)) - r; let worst = 0, sag = 0;
    eachPoint(p, (x, y, z) => { worst = Math.max(worst, Math.abs(off(x, y, z))); }); assert.ok(worst < 1e-3, "furthest point from the ideal surface: " + worst + " mm");
    for (let k = 0; k < p.idx.length; k += 3) { const q = [0, 0, 0]; for (let j = 0; j < 3; j++) for (let ax = 0; ax < 3; ax++) q[ax] += p.pos[p.idx[k + j] * 3 + ax] / 3; sag = Math.max(sag, -off(q[0], q[1], q[2])); } assert.ok(sag < 0.04, "deepest facet middle below the ideal surface: " + sag + " mm");
    for (let ax = 0; ax < 3; ax++) { let on = 0; eachPoint(p, (...q) => { if (Math.abs(Math.abs(q[ax]) - h[ax]) < 1e-9) on++; }); assert.ok(on >= 8, "points still lie exactly on both flat faces across " + "xyz"[ax]); }
    // the corner: the sharp corner was √3 × r = 3.46 mm from the middle of the corner's ball; now every point there is r = 2 mm from it
    let count = 0, lo = Infinity, hi = 0, tip = 0; eachPoint(p, (x, y, z) => { const d = [x - (h[0] - r), y - (h[1] - r), z - (h[2] - r)]; if (d[0] > 0 && d[1] > 0 && d[2] > 0) { const l = Math.hypot(...d); count++; lo = Math.min(lo, l); hi = Math.max(hi, l); tip = Math.max(tip, (d[0] + d[1] + d[2]) / Math.sqrt(3)); } });
    assert.ok(count >= 20 && lo > r - 1e-3 && hi < r + 1e-3, `corner points are all ${r} mm from the ball's middle: ${count} points, ${lo} to ${hi}`); assert.ok(tip > r - 0.03 && tip < r + 1e-3, "and towards the old corner the surface reaches " + tip + " mm, not 3.46");
    assert.ok(p.idx.length / 3 < 2500, "and it stays light: " + p.idx.length / 3 + " triangles");
    const again = rounded(g, { radius: r }); assert.deepStrictEqual([...again.pos], [...p.pos]); assert.deepStrictEqual([...again.idx], [...p.idx]);
    assert.throws(() => C.applyOp({ parts: [p] }, { op: "round_edges", target: { part: "block" }, radius: 1 }), /no sharp outward edges/, "rounding it a second time finds nothing sharp left, and says so");
  });

  t("with Manifold · round edges, flat cut (chamfer): every edge of the box cut off at 45°, volume by the formula; a chamfered box can then be rounded", () => {
    const a = 40, b = 20, c = 10, r = 2, g = C.boxGeom(a, b, c), p = rounded(g, { radius: r, mode: "chamfer" });
    clean(p, "chamfered box"); sizeOf(p).forEach((s, i) => near(s, [a, b, c][i], 1e-6, "size:"));
    // Each edge loses a prism with a right-triangle end (r²/2) along its length less the two corners; each corner loses its r-cube
    // less the pyramid that stays (r³/6):   removed = 2r²(a + b + c) − (16/3)r³
    const ideal = a * b * c - (2 * r * r * (a + b + c) - (16 / 3) * r ** 3); near(ideal, 7482.6667, 1e-3, "the formula:"); near(vol(p), ideal, ideal * 5e-4, "volume within 0.05 % of the formula:");
    assert.ok(p.idx.length / 3 < 200, "flat cuts need few triangles: " + p.idx.length / 3);
    const both = part(run([{ op: "round_edges", target: { part: "block" }, radius: 0.5 }], { parts: [p] }), "block"); clean(both, "chamfered, then rounded"); assert.ok(vol(both) < vol(p)); sizeOf(both).forEach((s, i) => near(s, [a, b, c][i], 1e-6, "size:"));
  });

  t("with Manifold · round edges: a plate with a hole through it keeps the hole — same width, still open, its rim rounded too", () => {
    const a = 40, b = 6, c = 30, R = 5, r = 1, m0 = run([{ op: "hole", target: { part: "block" }, shape: "cylinder", radius: R, axis: "y" }], blockOf(C.boxGeom(a, b, c))), before = part(m0, "block");
    const p = part(run([{ op: "round_edges", target: { part: "block" }, radius: r }], m0), "block");
    clean(p, "rounded plate with a hole"); assert.strictEqual(P.components(p).length, 1); assert.strictEqual(euler(before), 0, "one hole through it before"); assert.strictEqual(euler(p), 0, "and one hole through it after (an Euler number of 0)");
    sizeOf(p).forEach((s, i) => near(s, [a, b, c][i], 1e-6, "size:"));
    // nothing crosses the middle line of the hole: no triangle, seen from above, covers the point x = 0, z = 0
    for (let k = 0; k < p.idx.length; k += 3) { const q = [0, 1, 2].map((j) => [p.pos[p.idx[k + j] * 3], p.pos[p.idx[k + j] * 3 + 2]]), s = [0, 1, 2].map((j) => q[j][0] * q[(j + 1) % 3][1] - q[(j + 1) % 3][0] * q[j][1]); assert.ok(!(s.every((x) => x > 1e-12) || s.every((x) => x < -1e-12)), "a triangle blocks the hole"); }
    // the wall of the hole between the two rounded rims is where it was: every point there (the wall runs from 1 mm below the
    // top to 1 mm above the bottom, where the rounding of the rims begins) is on the 40-sided hole of radius 5
    let wall = 0; eachPoint(p, (x, y, z) => { const d = Math.hypot(x, z); if (Math.abs(y) < b / 2 - r + 0.05 && d < R + 0.01) { wall++; assert.ok(d < R + 1e-4 && d > R * Math.cos(Math.PI / 40) - 1e-4, "a point of the hole's wall moved: " + d); } }); assert.ok(wall >= 40, "points on the hole's wall: " + wall);
    // the rim of the hole is rounded: at the top face the opening is now r wider all round
    let mouth = Infinity; eachPoint(p, (x, y, z) => { if (Math.abs(y - b / 2) < 1e-9) mouth = Math.min(mouth, Math.hypot(x, z)); }); assert.ok(mouth > R + r * 0.9 && mouth < R + r + 0.2, "the top face now starts " + mouth + " mm from the middle of the hole (was 5)");
    // volume: the plate's own edges lose what a rounded box loses; each of the two rims loses a ring with the corner sliver (1 − π/4)r² as its section
    const A = a - 2 * r, B = b - 2 * r, Cc = c - 2 * r, outer = a * b * c - (A * B * Cc + 2 * r * (A * B + B * Cc + Cc * A) + Math.PI * r * r * (A + B + Cc) + (4 / 3) * Math.PI * r ** 3), sliver = (1 - Math.PI / 4) * r * r, gone = vol(before) - vol(p);
    assert.ok(gone > outer + 2 * sliver * 2 * Math.PI * R * 0.95 && gone < (outer + 2 * sliver * 2 * Math.PI * (R + r)) * 1.03, `removed ${gone} mm³: between ${outer + 2 * sliver * 2 * Math.PI * R * 0.95} and ${(outer + 2 * sliver * 2 * Math.PI * (R + r)) * 1.03}`);
  });

  t("with Manifold · round edges: a radius that does not fit is refused with the reason and the limit, and the part is left alone", () => {
    const g = C.boxGeom(40, 20, 10), m = blockOf(g), go = (mm, o) => C.applyOp(mm, { op: "round_edges", target: { part: mm.parts[0].name }, ...o });
    assert.throws(() => go(m, { radius: 5 }), /too big for this part: its smallest size is 10 mm, so use 4\.9 mm or less/, "half the smallest size or more");
    assert.throws(() => go(m, { radius: 80 }), /too big for this part/); assert.deepStrictEqual([...m.parts[0].pos], [...g.pos], "untouched");
    clean(part(go(m, { radius: 4.9 }), "block"), "the largest radius allowed still works");
    const tray = run([{ op: "hollow", target: { part: "block" }, wall: 2 }, { op: "hole", target: { part: "block" }, shape: "box", width: 36, height: 30, depth: 26, y: 20 }], blockOf(C.boxGeom(40, 20, 30))); clean(part(tray, "block"), "an open tray with 2 mm walls");
    assert.throws(() => go(tray, { radius: 3 }), /too big for the thin parts of this shape: a ball that size does not fit inside its thinnest wall/, "bigger than the wall is thick");
    const lip = part(go(tray, { radius: 0.5 }), "block"); clean(lip, "the tray with a radius that fits"); assert.ok(vol(lip) < vol(part(tray, "block")));
    assert.throws(() => go(blockOf(P.KINDS.torus.make({})), { radius: 1 }), /no sharp outward edges/, "a donut has no sharp edge");
    const open = { parts: [C.newPart("block", g.pos, g.idx.slice(0, g.idx.length - 6))] }; assert.throws(() => go(open, { radius: 1 }), /needs a closed solid, and this part has gaps/);
    const steps = run([{ op: "add_model", kind: "stairs", name: "block" }], { parts: [] }); assert.throws(() => go(steps, { radius: 3.5 }), /too big for the small details of this part: one of its sharp edges is only [\d.]+ mm long, and an edge needs to be about twice the radius or longer/, "a 6 mm step cannot take a 3.5 mm radius");
    const fine = P.oriented(C.sphereGeom(20, 126)), lots = P.merge(Array.from({ length: 2 }, (_, i) => shift(fine, i * 60, 0, 0))); assert.ok(lots.idx.length / 3 > 60000); assert.throws(() => P.roundEdges(lots, 1), /too detailed to round its edges in one go \(63000 triangles; the most is 40000\)/);
  });

  t("with Manifold · round edges on real shapes: a cylinder, an L-shaped bracket, a post on a plate, the library's gear — clean, same size, inside corners left sharp", () => {
    // cylinder (48 sides, radius 10, height 20): each rim loses a ring whose section is the corner sliver (1 − π/4)r², centred 0.2234 r in from the corner
    const cyl = C.cylinderGeom(10, 10, 20, 48), rc = rounded(cyl, { radius: 2 }); clean(rc, "rounded cylinder"); sizeOf(rc).forEach((s, i) => near(s, sizeOf(cyl)[i], 1e-6, "cylinder size:"));
    near(vol(P.oriented(cyl)) - vol(rc), 2 * (1 - Math.PI / 4) * 4 * 2 * Math.PI * (10 - 0.2234 * 2), 0.03 * 2 * (1 - Math.PI / 4) * 4 * 2 * Math.PI * 10, "the cylinder's two rims lost what the formula says, within 3 %:");
    let topFlat = 0; eachPoint(rc, (x, y, z) => { if (Math.abs(y - 10) < 1e-9) { topFlat++; assert.ok(Math.hypot(x, z) < 8 + 0.05, "the flat top now ends 2 mm in from the side"); } }); assert.ok(topFlat >= 48);
    // an L-shaped bracket: the inside corner (the line x = −10, y = 0) is not an outside edge, so it stays sharp
    const L = P.csg(C.boxGeom(40, 20, 20), shift(C.boxGeom(40, 20, 20), 10, 10, 0), "subtract"), rl = rounded(L, { radius: 2 }); clean(rl, "rounded L"); sizeOf(rl).forEach((s, i) => near(s, [40, 20, 20][i], 1e-6, "L size:"));
    let onInside = 0, zs = []; eachPoint(rl, (x, y, z) => { if (Math.abs(x + 10) < 1e-6 && Math.abs(y) < 1e-6) { onInside++; zs.push(z); } }); assert.ok(onInside >= 2 && Math.min(...zs) < -7.9 && Math.max(...zs) > 7.9, "the inside corner line is still there, from z " + Math.min(...zs) + " to " + Math.max(...zs));
    assert.ok(vol(rl) < 10000 && vol(rl) > 10000 - 400);
    // a post standing on a plate, joined: the post's edges are rounded down to the plate, the join line stays sharp, the plate's top stays flat
    const T = P.csg(C.boxGeom(40, 6, 30), shift(C.boxGeom(10, 20, 10), 0, 10, 0), "union"); for (const r of [0.5, 1.5, 2]) { const rt = rounded(T, { radius: r }); clean(rt, "post on a plate, radius " + r); assert.strictEqual(P.components(rt).length, 1); sizeOf(rt).forEach((s, i) => near(s, [40, 23, 30][i], 1e-6, "size:")); assert.ok(vol(rt) < 8900 && vol(rt) > 8900 * 0.95);
      let low = Infinity; eachPoint(rt, (x, y, z) => { if (Math.abs(x) < 4.99 && Math.abs(z) < 4.99 && y < 3 - 1e-6 && y > -2.9) low = Math.min(low, y); }); assert.strictEqual(low, Infinity, "nothing was dug into the plate under the post"); }
    // library shapes, turned to an odd angle: clean, never bigger, triangle count kept in hand
    const turn = (g) => { let mm = blockOf(g); for (const [axis, degrees] of [["x", 33], ["z", 17], ["y", 41]]) mm = C.applyOp(mm, { op: "rotate", target: { part: "block" }, axis, degrees }); return { pos: mm.parts[0].pos, idx: mm.parts[0].idx }; };
    for (const [kind, r] of [["gear", 0.3], ["nut", 0.4], ["bolt", 0.4], ["tube", 1], ["star", 0.5], ["stairs", 1.5], ["pyramid", 2], ["text", 0.2]]) for (const mode of ["round", "chamfer"]) { const g0 = turn(P.KINDS[kind].make({})), q = rounded(g0, { radius: r, mode }); clean(q, kind + " " + mode); assert.ok(vol(q) > 0.8 * vol(g0) && vol(q) < vol(g0), kind + " lost a little material only"); assert.ok(q.idx.length / 3 < 20000, kind + ": " + q.idx.length / 3 + " triangles"); assert.strictEqual(P.components(q).length, P.components(P.tidy(g0)).length, kind + " is still as many pieces as before"); }
  });

  t("with Manifold · round edges, 40 mixed jobs (boxes, plates with 1–3 holes, brackets, cylinders and cones, turned to odd angles): each one ends clean, or is refused for a stated reason", () => {
    let seed = 7; const rnd = () => (seed = (seed * 1103515245 + 12345) % 2147483648) / 2147483648; let done = 0; const refused = [];
    const turn = (g, ax, deg) => { const mm = C.applyOp(blockOf(g), { op: "rotate", target: { part: "block" }, axis: ax, degrees: deg }); return { pos: mm.parts[0].pos, idx: mm.parts[0].idx }; };
    for (let i = 0; i < 40; i++) {
      const w = 10 + rnd() * 40, h = 4 + rnd() * 20, d = 8 + rnd() * 30, kind = Math.floor(rnd() * 4); let g = C.boxGeom(w, h, d);
      if (kind === 1) { const nh = 1 + Math.floor(rnd() * 3); for (let k = 0; k < nh; k++) { const hr = 1 + rnd() * 3; g = P.csg(g, shift(C.cylinderGeom(hr, hr, 60, [24, 32, 40, 48][Math.floor(rnd() * 4)]), (rnd() - 0.5) * (w - 2 * hr - 3), 0, (rnd() - 0.5) * (d - 2 * hr - 3)), "subtract"); } }
      else if (kind === 2) g = P.csg(g, shift(C.boxGeom(w, h, d), w * (0.2 + rnd() * 0.5), h * (0.2 + rnd() * 0.5), 0), "subtract");
      else if (kind === 3) { const R1 = 4 + rnd() * 10; g = C.cylinderGeom(R1, rnd() < 0.5 ? R1 : R1 * (0.4 + rnd() * 0.5), 5 + rnd() * 20, [24, 40, 64][Math.floor(rnd() * 3)]); }
      if (rnd() < 0.6) { g = turn(g, "x", rnd() * 90); g = turn(g, "z", rnd() * 90); g = turn(g, "y", rnd() * 90); }
      const radius = [0.3, 0.5, 1, 1.5, 2][Math.floor(rnd() * 5)], mode = rnd() < 0.3 ? "chamfer" : "round", v0 = Math.abs(vol(P.oriented(g)));
      let q; try { q = P.roundEdges(g, radius, { mode }); } catch (e) { assert.ok(/too big for (this part|the small details|the thin parts)/.test(e.message), `job ${i + 1} (kind ${kind}, ${mode} ${radius}) was refused without a proper reason: ${e.message}`); refused.push(i + 1); continue; }
      clean(q, `job ${i + 1} (kind ${kind}, ${mode} ${radius})`); assert.ok(vol(q) < v0 && vol(q) > 0.5 * v0, `job ${i + 1}: volume ${v0} → ${vol(q)}`); done++;
    }
    assert.ok(done >= 25, `${done} of 40 jobs rounded (${refused.length} refused because the radius did not fit: jobs ${refused.join(", ")})`);
  });

  // ---- Round edges against the TRUE shape. "Rolling a ball of radius r around the inside of the part" has an exact answer for
  // a part without dents (a convex one): the part shrunk by r on every face (E), then everything within r of E. So for any point
  // p, (distance from p to E) − r is 0 on the true surface, positive where material was left standing ("proud") and negative
  // where too much was taken ("deep"). The distance to E is found by Dykstra's method of projecting onto its faces in turn.
  const facesOf = (g) => { const out = []; for (let k = 0; k < g.idx.length; k += 3) { const a = [0, 1, 2].map((j) => g.pos[g.idx[k] * 3 + j]), b = [0, 1, 2].map((j) => g.pos[g.idx[k + 1] * 3 + j]), c = [0, 1, 2].map((j) => g.pos[g.idx[k + 2] * 3 + j]), u = [b[0] - a[0], b[1] - a[1], b[2] - a[2]], v = [c[0] - a[0], c[1] - a[1], c[2] - a[2]]; let n = [u[1] * v[2] - u[2] * v[1], u[2] * v[0] - u[0] * v[2], u[0] * v[1] - u[1] * v[0]]; const l = Math.hypot(...n); if (l < 1e-7) continue; n = n.map((x) => x / l); const d = n[0] * a[0] + n[1] * a[1] + n[2] * a[2]; if (!out.some((f) => f.n[0] * n[0] + f.n[1] * n[1] + f.n[2] * n[2] > 0.99999 && Math.abs(f.d - d) < 1e-3)) out.push({ n, d }); } return out; };
  const toShrunk = (faces, r, p) => { let x = p.slice(); const inc = faces.map(() => [0, 0, 0]); for (let it = 0; it < 3000; it++) { let moved = 0; for (let i = 0; i < faces.length; i++) { const f = faces[i], y = [x[0] + inc[i][0], x[1] + inc[i][1], x[2] + inc[i][2]], sd = f.n[0] * y[0] + f.n[1] * y[1] + f.n[2] * y[2] - (f.d - r), z = sd > 0 ? [y[0] - sd * f.n[0], y[1] - sd * f.n[1], y[2] - sd * f.n[2]] : y; inc[i] = [y[0] - z[0], y[1] - z[1], y[2] - z[2]]; moved += Math.hypot(z[0] - x[0], z[1] - x[1], z[2] - x[2]); x = z; } if (moved < 1e-10) break; } return Math.hypot(p[0] - x[0], p[1] - x[1], p[2] - x[2]); };
  /** Every point of the result measured against the true shape of the convex part g rounded by r: { proud, deep } in mm (points still on an original face are where they should be and are not counted as deep). */
  const againstTrue = (g, q, r) => { const faces = facesOf(P.tidy({ pos: new Float32Array(g.pos), idx: new Uint32Array(g.idx) })); let proud = 0, deep = 0; eachPoint(q, (x, y, z) => { const ex = toShrunk(faces, r, [x, y, z]) - r, onFace = faces.some((f) => Math.abs(f.n[0] * x + f.n[1] * y + f.n[2] * z - f.d) < 0.004); if (ex > proud) proud = ex; if (!onFace && -ex > deep) deep = -ex; }); return { proud, deep }; };
  const hullOf = (pts) => { const h = wasm.Manifold.hull(pts), m = h.getMesh(), g = { pos: new Float32Array(m.vertProperties), idx: new Uint32Array(m.triVerts) }; h.delete(); return g; };
  /** The sharp OUTWARD edges of a mesh (over `deg` degrees, 0.02 mm or longer): what is left of them after a rounding should be none. */
  const sharpLeft = (g, deg) => { const half = new Map(), tn = [], V = (i) => [g.pos[i * 3], g.pos[i * 3 + 1], g.pos[i * 3 + 2]], nt = g.idx.length / 3, out = []; for (let t = 0; t < nt; t++) { const a = V(g.idx[t * 3]), b = V(g.idx[t * 3 + 1]), c = V(g.idx[t * 3 + 2]), u = [b[0] - a[0], b[1] - a[1], b[2] - a[2]], v = [c[0] - a[0], c[1] - a[1], c[2] - a[2]], n = [u[1] * v[2] - u[2] * v[1], u[2] * v[0] - u[0] * v[2], u[0] * v[1] - u[1] * v[0]], l = Math.hypot(...n) || 1; tn.push(n.map((x) => x / l)); for (let j = 0; j < 3; j++) half.set(g.idx[t * 3 + j] + "," + g.idx[t * 3 + (j + 1) % 3], t); }
    for (const [k, t1] of half) { const [a, b] = k.split(",").map(Number); if (a > b) continue; const t2 = half.get(b + "," + a); if (t2 === undefined) continue; const cs = tn[t1][0] * tn[t2][0] + tn[t1][1] * tn[t2][1] + tn[t1][2] * tn[t2][2]; if (cs > Math.cos((deg * Math.PI) / 180)) continue; const pa = V(a), pb = V(b); let o; for (let j = 0; j < 3; j++) { const w = g.idx[t2 * 3 + j]; if (w !== a && w !== b) o = V(w); } if (tn[t1][0] * (o[0] - pa[0]) + tn[t1][1] * (o[1] - pa[1]) + tn[t1][2] * (o[2] - pa[2]) > 1e-7) continue; const len = Math.hypot(pb[0] - pa[0], pb[1] - pa[1], pb[2] - pa[2]); if (len >= 0.02) out.push(Math.round(len * 100) / 100 + " mm at " + Math.round((Math.acos(Math.max(-1, cs)) * 180) / Math.PI) + "°"); } return out; };
  const opsOn = (ops) => { let m = { parts: [] }; for (const o of C.stampNew(ops.map((x) => ({ ...x })))) m = C.applyOp(m, o); return m.parts[0]; };

  t("with Manifold · round edges, true shape: corners that are not square — pyramids longer than wide, slanted and cut-off ones, hip roofs, cones — match the rolled ball everywhere; no sharp edge is left", () => {
    const hip = (inset) => hullOf([[-20, 0, -10], [20, 0, -10], [20, 0, 10], [-20, 0, 10], [-20 + inset, 8, 0], [20 - inset, 8, 0]]), pyramid = { op: "add_model", kind: "pyramid", name: "p" };
    const shapes = [["box", C.boxGeom(40, 20, 10), 2], ["the library's pyramid", opsOn([pyramid]), 1.5],
      ["pyramid stretched 30 mm along x (its top becomes a short ridge)", opsOn([pyramid, { op: "stretch", target: { part: "p" }, axis: "x", mm: 30 }]), 1.5], ["the same, small radius", opsOn([pyramid, { op: "stretch", target: { part: "p" }, axis: "x", mm: 30 }]), 0.5],
      ["pyramid resized to 60 wide (not uniform)", opsOn([pyramid, { op: "resize", target: { part: "p" }, axis: "x", mm: 60, uniform: false }]), 1.5], ["pyramid made taller", opsOn([pyramid, { op: "resize", target: { part: "p" }, axis: "y", mm: 60, uniform: false }]), 1.5],
      ["pyramid on a 40 × 20 base", hullOf([[-20, 0, -10], [20, 0, -10], [20, 0, 10], [-20, 0, 10], [0, 15, 0]]), 1.5], ["slanted pyramid", hullOf([[-15, 0, -15], [15, 0, -15], [15, 0, 15], [-15, 0, 15], [8, 25, 5]]), 1.5],
      ["skew cut-off pyramid (four-sided corners, none square)", hullOf([[-20, 0, -10], [20, 0, -10], [20, 0, 10], [-20, 0, 10], [-5, 15, -6], [15, 15, -2], [12, 15, 6], [-8, 15, 4]]), 1.5],
      ...[0, 2, 5, 8, 10, 10.01, 11, 12, 14, 18].map((i) => ["hip roof, ridge set in " + i + " mm", hip(i), 1]), ["house (box with a hip roof)", hullOf([[-20, 0, -10], [20, 0, -10], [20, 0, 10], [-20, 0, 10], [-20, 10, -10], [20, 10, -10], [20, 10, 10], [-20, 10, 10], [-10, 18, 0], [10, 18, 0]]), 1],
      ["cut-off pyramid made by tapering a box", opsOn([{ op: "add_shape", shape: "box", name: "p", width: 20, height: 30, depth: 20 }, { op: "taper", target: { part: "p" }, axis: "y", start: 1, end: 0.5 }]), 1.5],
      ["six-sided prism", C.cylinderGeom(10, 10, 10, 6), 1], ["eight-sided cylinder", C.cylinderGeom(10, 10, 20, 8), 2], ["octahedron", hullOf([[10, 0, 0], [-10, 0, 0], [0, 10, 0], [0, -10, 0], [0, 0, 10], [0, 0, -10]]), 1], ["squashed octahedron", hullOf([[14, 0, 0], [-14, 0, 0], [0, 10, 0], [0, -10, 0], [0, 0, 6], [0, 0, -6]]), 0.8],
      ["tetrahedron", hullOf([[10, 10, 10], [-10, -10, 10], [-10, 10, -10], [10, -10, -10]]), 1], ["ramp", hullOf([[-20, 0, -10], [20, 0, -10], [20, 0, 10], [-20, 0, 10], [20, 15, -10], [20, 15, 10]]), 1], ["doorstop wedge", hullOf([[-20, 0, -10], [20, 0, -10], [20, 0, 10], [-20, 0, 10], [-20, 12, -10], [-20, 12, 10]]), 1],
      ...[5, 6, 8, 10].map((n) => ["cone with " + n + " sides", C.cylinderGeom(10, 0, 20, n), 1]), ["cone with 32 sides (its tip has no sharp edge, only a point)", opsOn([{ op: "add_shape", shape: "cone", name: "p" }]), 1],
      ...[6, 8].map((n) => ["cut-off cone, " + n + " sides", C.cylinderGeom(10, 4, 20, n), 1]), ...[6, 8].map((n) => ["flared prism, " + n + " sides", C.cylinderGeom(6, 10, 20, n), 1]), ["box at its largest radius", C.boxGeom(40, 20, 10), 4.9]];
    for (const [name, g, r] of shapes) {
      const q = P.roundEdges(g, r), d = againstTrue(g, q, r); clean(q, name); assert.strictEqual(P.components(q).length, 1, name + ": one piece");
      // deep: never more than the facets' own flatness (2 % of r) + 0.01 mm. proud: nothing — except beside a gentle edge, which is
      // left as it is by design (up to r × (1/cos(33°/2) − 1) = 0.043 r), so 0.045 r + 0.01 mm.
      assert.ok(d.deep <= 0.02 * r + 0.01, `${name}, r ${r}: cut ${d.deep.toFixed(3)} mm deeper than the rolled ball (limit ${(0.02 * r + 0.01).toFixed(3)})`); assert.ok(d.proud <= 0.045 * r + 0.01, `${name}, r ${r}: stands ${d.proud.toFixed(3)} mm proud of the rolled ball (limit ${(0.045 * r + 0.01).toFixed(3)})`);
      assert.deepStrictEqual(sharpLeft(q, 33), [], name + ": sharp outward edges left after rounding");
    }
    // the three cases the first version got wrong, by their own numbers
    const st = opsOn([pyramid, { op: "stretch", target: { part: "p" }, axis: "x", mm: 30 }]), drop = (g, r) => P.boxOfPos(g.pos).max[1] - P.boxOfPos(P.roundEdges(g, r).pos).max[1];
    near(drop(st, 1.5), 1.5 * (Math.sqrt(5) - 1), 0.02, "the stretched pyramid's ridge (two faces at 2 : 1) comes down by r(√5 − 1) = 1.854 mm, as the square one's tip does:"); near(drop(opsOn([pyramid]), 1.5), 1.5 * (Math.sqrt(5) - 1), 0.02, "the square pyramid's tip:");
    near(drop(hip(10), 1), Math.sqrt(1 + 0.64) - 1, 0.01, "hip roof (slopes 8 in 10): the ridge comes down by r(√1.64 − 1) = 0.281 mm:"); near(drop(hip(14), 1), Math.sqrt(1.64) - 1, 0.01, "and the same when the ridge is shorter:");
  });

  // The reference ball is 96 segments, not the part's own (coarse) ball: Manifold's shrink-then-grow with a coarse sphere itself removes
  // too much material (the ball is inscribed), so a coarse reference is not a reference. Measured for the 40 x 20 x 10 box at r 2, volume
  // after the round, against the textbook value 7770.36: ball 40 segments 7766.885, 64 segments 7768.994, 96 segments about 7769.76;
  // the tool gives 7769.574. Against the 40-segment ball the tool looked 1.15 % of the removed material too big; against 64 it is +0.25 %
  // and against 96 it is -0.08 % (the other four shapes: within 0.30 % at 64 and 0.10 % at 96). The bound (1 % of removed) is unchanged.
  t("with Manifold · round edges, true shape, checked a second way: the same answer as Manifold's own (slow) shrink-then-grow with a ball, to within 1 % of the material removed", () => {
    for (const [name, g, r] of [["box", C.boxGeom(40, 20, 10), 2], ["stretched pyramid", opsOn([{ op: "add_model", kind: "pyramid", name: "p" }, { op: "stretch", target: { part: "p" }, axis: "x", mm: 30 }]), 1.5], ["hip roof", hullOf([[-20, 0, -10], [20, 0, -10], [20, 0, 10], [-20, 0, 10], [-6, 8, 0], [6, 8, 0]]), 1], ["slanted pyramid", hullOf([[-15, 0, -15], [15, 0, -15], [15, 0, 15], [-15, 0, 15], [8, 25, 5]]), 1.5], ["skew cut-off pyramid", hullOf([[-20, 0, -10], [20, 0, -10], [20, 0, 10], [-20, 0, 10], [-5, 15, -6], [15, 15, -2], [12, 15, 6], [-8, 15, 4]]), 1.5]]) {
      const q = P.roundEdges(g, r), w = P.weldPoints(P.oriented(g), 0), A = new wasm.Manifold(new wasm.Mesh({ numProp: 3, vertProperties: w.pos, triVerts: w.idx })), B = wasm.Manifold.sphere(r, 96), E = A.minkowskiDifference(B), R = E.minkowskiSum(B), ref = R.volume(), top = R.boundingBox().max[1], v0 = A.volume();
      for (const m of [A, B, E, R]) m.delete();
      assert.ok(Math.abs(vol(q) - ref) <= 0.01 * (v0 - ref), `${name}: volume ${vol(q)} against the reference ${ref} (removed: ${v0 - ref})`); near(P.boxOfPos(q.pos).max[1], top, 0.02, name + ": height of the rounded top:");
    }
  });

  // distance from a line (through p0, direction d) to the nearest point of the surface of q whose foot on the line lies between lo and hi
  const lineToSurface = (q, p0, d, lo, hi) => { let best = Infinity; const V = (i) => [q.pos[i * 3], q.pos[i * 3 + 1], q.pos[i * 3 + 2]]; for (let k = 0; k < q.idx.length; k += 3) { const a = V(q.idx[k]), b = V(q.idx[k + 1]), c = V(q.idx[k + 2]); for (let i = 0; i <= 6; i++) for (let j = 0; j <= 6 - i; j++) { const u = i / 6, v = j / 6, w = 1 - u - v, p = [a[0] * u + b[0] * v + c[0] * w, a[1] * u + b[1] * v + c[1] * w, a[2] * u + b[2] * v + c[2] * w], rr = [p[0] - p0[0], p[1] - p0[1], p[2] - p0[2]], tt = rr[0] * d[0] + rr[1] * d[1] + rr[2] * d[2]; if (tt < lo || tt > hi) continue; best = Math.min(best, Math.hypot(rr[0] - tt * d[0], rr[1] - tt * d[1], rr[2] - tt * d[2])); } } return best; };

  t("with Manifold · round edges, true shape on thin walls: an angle bracket and a U-channel rounded with a radius just under half the wall — every edge fully rounded, none shielded by its neighbour", () => {
    // 40 × 40 × 20 angle bracket with legs T thick. Along a rounded square edge the surface comes to r(√2 − 1) from the old edge
    // line; along a flat-cut one to r/√2. Measured on three edges: the upright outer corner, and the front rim inside and outside.
    for (const [T, r] of [[5, 2.4], [5, 2.3], [5, 2], [4, 1.9], [3, 1.4], [2, 0.95], [10, 4.8]]) for (const mode of ["round", "chamfer"]) {
      const g = P.csg(C.boxGeom(40, 40, 20), shift(C.boxGeom(40, 40, 30), -T, T, 0), "subtract"), q = P.roundEdges(g, r, { mode }), want = mode === "chamfer" ? r / Math.SQRT2 : r * (Math.SQRT2 - 1), label = `bracket with ${T} mm legs, ${mode} ${r}`; clean(q, label);
      // (the arc is drawn in straight steps, so between two steps the surface is up to 0.01 mm + 1 % of r further in: never nearer to the edge than the true shape)
      for (const [edge, got] of [["upright outer corner", lineToSurface(q, [20, -20, 0], [0, 0, 1], -10 + r + 0.5, 10 - r - 0.5)], ["front rim, inside", lineToSurface(q, [20 - T, 0, 10], [0, 1, 0], -20 + T + r + 1, 20 - r - 1)], ["front rim, outside", lineToSurface(q, [20, 0, 10], [0, 1, 0], -20 + r + 1, 20 - r - 1)]]) assert.ok(got >= want - 1e-3 && got <= want + 0.01 + 0.01 * r, `${label}, ${edge}: the surface is ${got.toFixed(3)} mm from the old edge, a true ${mode} leaves ${want.toFixed(3)}`);
      sizeOf(q).forEach((sz, i) => near(sz, [40, 40, 20][i], 1e-6, label + " size:")); if (mode === "round") assert.deepStrictEqual(sharpLeft(q, 33), [], label + ": sharp outward edges left");
    }
    // U-channel 40 × 20 × 20 with walls `wall` thick
    for (const [wall, r] of [[5, 2.4], [5, 2.3], [5, 2.2], [5, 2], [4, 1.9], [3, 1.4], [2, 0.9]]) { const q = P.roundEdges(P.csg(C.boxGeom(40, 20, 20), shift(C.boxGeom(40 - 2 * wall, 20, 30), 0, wall, 0), "subtract"), r); clean(q, "U-channel"); assert.deepStrictEqual(sharpLeft(q, 33), [], `U-channel with ${wall} mm walls, radius ${r}: sharp outward edges (ridges) left`); }
  });

  t("with Manifold · round edges through the edit history: a part that is turned or mirrored and rounded again gets its OWN rounding, never the earlier one handed back", () => {
    const L = P.csg(C.boxGeom(40, 10, 30), shift(C.boxGeom(40, 10, 30), 10, 0, 10), "subtract"), same = (a, b) => a.pos.length === b.pos.length && a.idx.length === b.idx.length && a.pos.every((v, i) => v === b.pos[i]) && a.idx.every((v, i) => v === b.idx[i]);
    const fresh = (p, radius, o) => { P.setEngine(null); P.setEngine(wasm); return P.roundEdges({ pos: new Float32Array(p.pos), idx: new Uint32Array(p.idx) }, radius, o || { mode: "round" }); }; // worked out directly, with nothing kept from before
    const cases = [["L-shaped plate centred on the origin", () => C.makeHistory({ parts: [C.newPart("s", new Float32Array(L.pos), new Uint32Array(L.idx))] }), 1], ...["stairs", "text", "gear", "bolt"].map((kind) => [kind, () => { const h = C.makeHistory({ parts: [] }); h.apply(C.stampNew([{ op: "add_model", kind, name: "s" }])); return h; }, kind === "stairs" ? 1 : 0.2])];
    for (const [name, start, radius] of cases) for (const turn of [[{ op: "rotate", axis: "y", degrees: 180 }], [{ op: "rotate", axis: "x", degrees: 180 }], [{ op: "rotate", axis: "z", degrees: 180 }], [{ op: "mirror", axis: "x" }, { op: "mirror", axis: "z" }], [{ op: "mirror", axis: "x" }]]) {
      const h = start(), round = { op: "round_edges", target: { part: "s" }, radius }, label = name + ", " + turn.map((o) => o.op + " " + o.axis).join(" then ");
      h.apply([round]); const first = h.model.parts[0]; assert.ok(same(first, fresh(h.ops.length && h.snaps.length > 1 ? h.snaps[h.snaps.length - 2].parts[0] : h.base.parts[0], radius)), label + ": the first rounding is the directly computed one");
      h.undo(); h.apply(turn.map((o) => ({ ...o, target: { part: "s" } }))); const turned = h.model.parts[0], want = fresh(turned, radius);
      assert.deepStrictEqual(C.validateOps([round], h.model), [], label); h.apply([round]); const got = h.model.parts[0]; // (checking the step tries it out first: that is the "asked twice" the kept answers are for)
      assert.ok(same(got, want), label + ": the rounding of the turned part is the one computed directly for it"); assert.ok(!same(got, first), label + ": and it is not the earlier part's rounding");
      const b0 = P.boxOfPos(turned.pos), b1 = P.boxOfPos(got.pos); for (let ax = 0; ax < 3; ax++) assert.ok(b1.min[ax] >= b0.min[ax] - 1e-6 && b1.max[ax] <= b0.max[ax] + 1e-6, label + ": the rounded part lies inside the turned part");
    }
    // kept answers are still used when the question really is the same: same part, same settings — and not for another radius or style
    const g = C.boxGeom(40, 20, 10), m = blockOf(g), go = (o) => part(C.applyOp(m, { op: "round_edges", target: { part: "block" }, ...o }), "block"), a = go({ radius: 2 }), b = go({ radius: 2 }), c = go({ radius: 2.5 }), d = go({ radius: 2, mode: "chamfer" });
    assert.ok(same(a, b) && same(a, fresh(g, 2)) && a.pos !== b.pos, "asked twice: the same numbers, each time as a fresh copy"); assert.ok(same(c, fresh(g, 2.5)) && same(d, fresh(g, 2, { mode: "chamfer" })) && !same(a, c) && !same(a, d), "another radius or style is worked out afresh");
    a.pos[0] += 5; assert.ok(same(go({ radius: 2 }), fresh(g, 2)), "and changing a copy that was handed out does not change what is kept");
  });

  t("with Manifold · round edges never freezes the page for long: a job is costed before it starts, and one over the limit is refused at once with what to do instead", () => {
    const cubes = (n, s) => P.merge(Array.from({ length: n }, (_, i) => shift(C.boxGeom(s, s, s), (i % 8) * s * 1.5, 0, Math.floor(i / 8) * s * 1.5)));
    const timed = (g, radius, o) => { const t0 = Date.now(); let out, err = ""; try { out = P.roundEdges(g, radius, o); } catch (e) { err = e.message; } return { ms: Date.now() - t0, out, err }; };
    let plate36 = C.boxGeom(120, 4, 120); for (let i = 0; i < 6; i++) for (let j = 0; j < 6; j++) plate36 = P.csg(plate36, shift(C.cylinderGeom(4, 4, 20, 32), -50 + i * 20, 0, -50 + j * 20), "subtract");
    // the jobs that took 6 to 19 seconds in the first version: all refused now, in well under half a second, saying why
    for (const [name, g, radius] of [["250 loose cubes (3,000 sharp edges)", cubes(250, 4), 0.5], ["a 1,400-sided cylinder", C.cylinderGeom(30, 30, 20, 1400), 1], ["a 700-sided cylinder", C.cylinderGeom(30, 30, 20, 700), 1], ["19 letters of 3D text", P.KINDS.text.make({ text: "SYOK AI STUDIO 2026" }), 0.15], ["a plate with 36 holes", plate36, 0.5], ["a 40-tooth gear", P.KINDS.gear.make({ teeth: 40 }), 0.2]]) {
      const x = timed(g, radius); assert.ok(/^This part is too much to round in one go: \d+ sharp edges and \d+ corners at this radius is about [\d.]+ times what can be done without the page freezing\. A smaller radius or the Flat cut style needs less work; or split the part into pieces/.test(x.err), name + ": " + (x.err || "was not refused")); assert.ok(x.ms < 500, name + ": refused in " + x.ms + " ms");
    }
    // big jobs that ARE let through: each reports its cost, under the limit of 2,600 (about that many milliseconds on the
    // machine the costs were measured on, when it is doing nothing else) — and really is done in a few seconds here (a generous 10 s, so a busy test machine does not fail it)
    for (const [name, g, radius, o] of [["the library's 3D text", P.KINDS.text.make({}), 0.2], ["the library's gear", P.KINDS.gear.make({}), 0.3], ["a 600-sided cylinder, small radius", C.cylinderGeom(30, 30, 20, 600), 0.3], ["a 350-sided cylinder, big radius", C.cylinderGeom(30, 30, 20, 350), 5], ["30 loose cubes", cubes(30, 4), 0.5], ["30 loose cubes, flat cut", cubes(30, 20), 5, { mode: "chamfer" }]]) {
      const x = timed(g, radius, o); assert.strictEqual(x.err, "", name); clean(x.out, name); assert.ok(x.out.work > 700 && x.out.work <= 2600, name + ": cost " + x.out.work); assert.ok(x.ms < 10000, name + ": " + x.ms + " ms"); console.log(`     (${name}: ${x.out.edges} sharp edges, ${x.out.corners} corners — cost ${x.out.work}, ${x.ms} ms here)`);
    }
    assert.throws(() => P.roundEdges(cubes(30, 20), 5), /too much to round in one go: 360 sharp edges and 240 corners at this radius/, "the same cubes with a big radius need finer corners: over the limit"); assert.throws(() => P.roundEdges(cubes(250, 4), 0.5, { mode: "chamfer" }), /too much to round in one go: .* at this cut .*Split the part into pieces/);
  });

  t("with Manifold · round edges says what is really wrong: a twisted part, a part of pieces that run into each other; and small radii on small teeth simply work", () => {
    const twisted = opsOn([{ op: "add_shape", shape: "box", name: "p", width: 20, height: 30, depth: 20 }, { op: "twist", target: { part: "p" }, axis: "y", degrees: 30 }]);
    assert.throws(() => P.roundEdges(twisted, 1.5), /cannot be rounded cleanly: one of its sharp edges runs into an inward crease where the surface is not flat on both sides \(as on a twisted face, a screw thread, or where several inside edges meet\), and a rounding needs flat faces to run on/, "a twisted box: its side faces are folded along their diagonals");
    assert.throws(() => P.roundEdges(P.merge([C.boxGeom(20, 20, 20), shift(C.boxGeom(20, 20, 20), 10, 5, 3)]), 1), /made of 2 separate pieces, and its edges could not be rounded cleanly — pieces that run into each other cannot be\. Join them first \(Tools → Combine\)/);
    const two = P.roundEdges(P.merge([C.boxGeom(20, 20, 20), shift(C.boxGeom(20, 20, 20), 30, 0, 0)]), 1); clean(two, "two boxes side by side in one part"); assert.strictEqual(P.components(two).length, 2, "two pieces that do not touch are both rounded");
    for (const radius of [0.05, 0.1, 0.15, 0.2, 0.3, 0.5]) { const g = P.KINDS.gear.make({}), q = P.roundEdges(g, radius); clean(q, "gear, radius " + radius); assert.ok(vol(q) < vol(g) && vol(q) > 0.99 * vol(g)); assert.deepStrictEqual(sharpLeft(q, 33), [], "gear, radius " + radius + ": sharp outward edges left"); }
    assert.throws(() => P.roundEdges(P.KINDS.gear.make({}), 1.5), /one of its sharp edges is only 0\.98 mm long, and an edge needs to be about twice the radius or longer/, "too big for the teeth: the reason, and the measure");
    // pointed shapes come out smaller — the AI is told so — and flat-topped ones do not
    for (const [kind, shrinks] of [["gear", true], ["nut", true], ["star", true], ["pyramid", true], ["stairs", false], ["tube", false]]) { const g = P.KINDS[kind].make({}), q = P.roundEdges(g, 0.4), s0 = P.boxOfPos(g.pos).size, s1 = P.boxOfPos(q.pos).size, less = s0.some((v, i) => s1[i] < v - 0.01); assert.strictEqual(less, shrinks, kind + ": " + s0.map((v) => v.toFixed(2)) + " → " + s1.map((v) => v.toFixed(2))); }
  });

  // ---- Round edges where a sharp edge runs into an INSIDE corner (follow-up, Dec 2026). Three flat faces meet at such a point.
  // Shapes that used to be refused ("creased inwards") and are plain, flat-faced parts. Two independent references:
  //  (a) The part is a union of convex pieces, and what a fillet tool should give is each piece rounded on its own, joined
  //      (every piece is rounded by the corner code already checked against the rolled ball above). Compared as solids.
  //  (b) Manifold's own shrink-then-grow with a ball: never proud of it; deeper only by the CAD convention at inside corners
  //      (the rounding runs into the face at full size where a rolled ball would fade out — see the note in the app code).
  const toSolid = (g) => { const w = P.weldPoints(P.oriented(g), 0); return new wasm.Manifold(new wasm.Mesh({ numProp: 3, vertProperties: w.pos, triVerts: w.idx })); };
  const ofSolid = (m) => { const mm = m.getMesh(); return { pos: new Float32Array(mm.vertProperties), idx: new Uint32Array(mm.triVerts) }; };
  const spun = (g, axis, degrees) => { const mm = C.applyOp(blockOf(g), { op: "rotate", target: { part: "block" }, axis, degrees }); return { pos: mm.parts[0].pos, idx: mm.parts[0].idx }; };
  const joinAll = (parts) => parts.slice(1).reduce((g, q) => P.csg(g, q, "union"), parts[0]);
  /** how far apart two solids are, as volume: [what only the first has, what only the second has] */
  const apartVol = (Q, U) => { const a = Q.subtract(U), b = U.subtract(Q), out = [a.volume(), b.volume()]; a.delete(); b.delete(); return out; };
  const floorPlate = () => C.boxGeom(40, 4, 40); // top at y = 2
  const standing = {
    "a pyramid standing on a plate": [floorPlate(), shift(P.KINDS.pyramid.make({}), 0, 1, 0)],
    "a cut-off pyramid (tapered post) on a plate": [floorPlate(), hullOf([[-8, 1, -8], [8, 1, -8], [8, 1, 8], [-8, 1, 8], [-4, 16, -4], [4, 16, -4], [4, 16, 4], [-4, 16, 4]])],
    "an upside-down cut-off pyramid on a plate (edges leaning outwards)": [floorPlate(), hullOf([[-4, 0.5, -4], [4, 0.5, -4], [4, 0.5, 4], [-4, 0.5, 4], [-8, 16, -8], [8, 16, -8], [8, 16, 8], [-8, 16, 8]])],
    "a ramp on a plate": [floorPlate(), hullOf([[-10, 0.5, -6], [10, 0.5, -6], [10, 0.5, 6], [-10, 0.5, 6], [10, 12, -6], [10, 12, 6]])],
    "a bar leaning on a plate (20°)": [floorPlate(), shift(spun(C.boxGeom(6, 30, 6), "z", 20), 0, 15.5, 0)],
    "an angle bracket with a triangular rib (gusset)": [C.boxGeom(40, 4, 30), shift(C.boxGeom(4, 30, 30), -18, 13, 0), hullOf([[-17, 1, -2], [-17, 1, 2], [5, 1, -2], [5, 1, 2], [-17, 22, -2], [-17, 22, 2]])],
  };
  const pocketBox = () => C.boxGeom(40, 20, 30); // top at y = 10
  const cutters = {
    "a pocket with two leaning walls (a cube turned 30° cut into the top)": shift(spun(C.boxGeom(10, 10, 10), "z", 30), 0, 10, 0),
    "a pocket turned two ways": shift(spun(spun(C.boxGeom(12, 12, 12), "z", 25), "x", 20), 0, 10, 0),
    "a pocket narrowing downwards on all four sides": shift(hullOf([[-6, -6, -5], [6, -6, -5], [6, -6, 5], [-6, -6, 5], [-3, 6, -2], [3, 6, -2], [3, 6, 2], [-3, 6, 2]].map(([x, y, z]) => [x, -y, z])), 0, 8, 0),
    "a pocket widening downwards (dovetail)": shift(hullOf([[-3, 6, -2], [3, 6, -2], [3, 6, 2], [-3, 6, 2], [-6, -2, -5], [6, -2, -5], [6, -2, 5], [-6, -2, 5]]), 0, 6, 0),
    "a slanted cut right through the block": shift(spun(C.boxGeom(40, 20, 60), "z", 30), 22, 14, 0),
  };
  const planesOf = (g) => facesOf(P.tidy({ pos: new Float32Array(g.pos), idx: new Uint32Array(g.idx) })).filter((f, i, all) => all.findIndex((q) => q.n[0] * f.n[0] + q.n[1] * f.n[1] + q.n[2] * f.n[2] > 0.999999 && Math.abs(q.d - f.d) < 1e-4) === i);
  t("with Manifold · round edges where ONE sharp edge runs into a face (a pyramid, a ramp, a leaning bar, a rib on the plate it stands on): the rounding runs down to the face — the same solid as each piece rounded on its own and joined", () => {
    for (const [name, parts] of Object.entries(standing)) for (const mode of ["round", "chamfer"]) {
      const g = joinAll(parts), q = P.roundEdges(g, 0.5, { mode }); clean(q, name + ", " + mode); assert.strictEqual(P.components(q).length, 1, name);
      const Q = toSolid(q), each = parts.map((x) => toSolid(P.roundEdges(x, 0.5, { mode }))), U = wasm.Manifold.union(each), [extra, lacks] = apartVol(Q, U), removed = vol(g) - vol(q);
      for (const m of [Q, U, ...each]) m.delete();
      assert.ok(removed > 10 && extra <= 0.001 * removed + 0.005 && lacks <= 0.001 * removed + 0.005, `${name}, ${mode}: against the pieces rounded one by one — extra ${extra}, missing ${lacks}, of ${removed} mm³ removed`);
      if (mode === "round") assert.deepStrictEqual(sharpLeft(q, 33), [], name + ": sharp outward edges left");
    }
  });
  t("with Manifold · round edges where TWO rims meet at an inside corner whose inside edge leans (pockets with leaning walls, a slanted cut): each rounding is cut off by the other wall — the same solid as the block's convex pieces rounded one by one and joined", () => {
    for (const [name, cutter] of Object.entries(cutters)) for (const mode of ["round", "chamfer"]) for (const r of name === "a pocket turned two ways" ? [0.5] : [0.5, 1]) {
      const g = P.csg(pocketBox(), cutter, "subtract"), q = P.roundEdges(g, r, { mode }); clean(q, name + ", " + mode + ", " + r); assert.strictEqual(P.components(q).length, 1, name);
      // the block minus a convex cutter = the union, over the cutter's faces, of (the block behind that face); each of those is convex
      const B = toSolid(pocketBox()), each = []; for (const f of planesOf(cutter)) { const piece = B.trimByPlane(f.n, f.d); if (piece.volume() > 1e-6) each.push(toSolid(P.roundEdges(ofSolid(piece), r, { mode }))); piece.delete(); }
      const Q = toSolid(q), U = wasm.Manifold.union(each), [extra, lacks] = apartVol(Q, U), removed = vol(g) - vol(q);
      for (const m of [Q, U, B, ...each]) m.delete();
      assert.ok(each.length >= 3 && removed > 10 && extra <= 0.001 * removed + 0.005 && lacks <= 0.001 * removed + 0.005, `${name}, ${mode}, radius ${r}: against the convex pieces rounded one by one — extra ${extra}, missing ${lacks}, of ${removed} mm³ removed (${each.length} pieces)`);
    }
  });
  // closest distance from a point to a triangle mesh (plain: nearest of the triangle's inside, or its three sides)
  const toSeg = (p, a, b) => { const ab = [b[0] - a[0], b[1] - a[1], b[2] - a[2]], l2 = ab[0] * ab[0] + ab[1] * ab[1] + ab[2] * ab[2], u = l2 > 0 ? Math.max(0, Math.min(1, ((p[0] - a[0]) * ab[0] + (p[1] - a[1]) * ab[1] + (p[2] - a[2]) * ab[2]) / l2)) : 0; return Math.hypot(p[0] - a[0] - ab[0] * u, p[1] - a[1] - ab[1] * u, p[2] - a[2] - ab[2] * u); };
  const toMesh = (g, p) => { let best = Infinity; const V = (i) => [g.pos[i * 3], g.pos[i * 3 + 1], g.pos[i * 3 + 2]], X = (u, v) => [u[1] * v[2] - u[2] * v[1], u[2] * v[0] - u[0] * v[2], u[0] * v[1] - u[1] * v[0]], D = (u, v) => u[0] * v[0] + u[1] * v[1] + u[2] * v[2], S = (u, v) => [u[0] - v[0], u[1] - v[1], u[2] - v[2]];
    for (let k = 0; k < g.idx.length; k += 3) { const a = V(g.idx[k]), b = V(g.idx[k + 1]), c = V(g.idx[k + 2]), n = X(S(b, a), S(c, a)), nl = Math.hypot(n[0], n[1], n[2]); if (!(nl > 1e-12)) continue; const h = D(S(p, a), n) / nl; if (Math.abs(h) >= best) continue;
      const f = [p[0] - (n[0] * h) / nl, p[1] - (n[1] * h) / nl, p[2] - (n[2] * h) / nl], inside = D(X(S(b, a), S(f, a)), n) >= 0 && D(X(S(c, b), S(f, b)), n) >= 0 && D(X(S(a, c), S(f, c)), n) >= 0;
      best = Math.min(best, inside ? Math.abs(h) : Math.min(toSeg(p, a, b), toSeg(p, b, c), toSeg(p, c, a))); }
    return best; };
  // The reference ball is 96 segments (it was 32): Manifold's shrink-then-grow with a coarse ball removes too much material itself, so the
  // volume of the pyramid on a plate (removed 92.08 mm3) read +2.36 % against the 32-segment ball. Converged references: 64 segments +0.19 %,
  // 96 segments -0.17 % (proud 0.001, deeper 0.058 mm); gusset 0.00 % / -0.36 %, leaning bar -0.11 % / -0.41 % (deeper 0.145 / 0.137 mm).
  // Every bound below (0.05 proud, 1 % volume, under 0.16 deeper) is unchanged.
  t("with Manifold · round edges at inside corners against Manifold's shrink-then-grow with a ball (radius 1): never proud of it by more than 0.05 mm, the volume removed within 1 %, and deeper only by the fillet convention at the inside corners (under 0.16 mm)", () => {
    const r = 1, worst = [];
    for (const [name, g] of [["a pyramid standing on a plate", joinAll(standing["a pyramid standing on a plate"])], ["an angle bracket with a triangular rib (gusset)", joinAll(standing["an angle bracket with a triangular rib (gusset)"])], ["a bar leaning on a plate (20°)", joinAll(standing["a bar leaning on a plate (20°)"])], ["a pocket with two leaning walls", P.csg(pocketBox(), cutters["a pocket with two leaning walls (a cube turned 30° cut into the top)"], "subtract")]]) {
      const q = P.roundEdges(g, r); clean(q, name);
      const A = toSolid(g), B = wasm.Manifold.sphere(r, 96), E = A.minkowskiDifference(B), O = E.minkowskiSum(B), R = toSolid(q), pm = R.subtract(O), dm = O.subtract(R), Og = ofSolid(O), pg = ofSolid(pm), dg = ofSolid(dm), v0 = A.volume(), ref = O.volume(), vq = R.volume();
      let proud = 0, deep = 0; for (let i = 0; i < pg.pos.length; i += 3) proud = Math.max(proud, toMesh(Og, [pg.pos[i], pg.pos[i + 1], pg.pos[i + 2]])); for (let i = 0; i < dg.pos.length; i += 3) deep = Math.max(deep, toMesh(q, [dg.pos[i], dg.pos[i + 1], dg.pos[i + 2]]));
      for (const m of [A, B, E, O, R, pm, dm]) m.delete(); worst.push(`${name}: proud ${proud.toFixed(3)}, deeper ${deep.toFixed(3)}, volume ${(100 * (vq - ref) / (v0 - ref)).toFixed(2)} %`);
      assert.ok(proud <= 0.03 * r + 0.02, `${name}: stands ${proud} mm proud of the rolled ball`); assert.ok(deep <= 0.14 * r + 0.02, `${name}: ${deep} mm deeper than the rolled ball`);
      assert.ok(Math.abs(vq - ref) <= 0.01 * (v0 - ref), `${name}: volume ${vq} against the reference ${ref} (removed: ${v0 - ref})`);
    }
    console.log("     (" + worst.join("; ") + ")");
  });
  // for every sharp outward edge of the part before: how far its middle is from the rounded surface, less the exact gap r × (1 / cos(angle / 2) − 1)
  const rimGaps = (g0, q, r) => {
    const g = P.tidy({ pos: new Float32Array(g0.pos), idx: new Uint32Array(g0.idx) }), V = (i) => [g.pos[i * 3], g.pos[i * 3 + 1], g.pos[i * 3 + 2]], nv = g.pos.length / 3, half = new Map(), tn = [], out = [];
    for (let k = 0; k < g.idx.length; k += 3) { const a = V(g.idx[k]), b = V(g.idx[k + 1]), c = V(g.idx[k + 2]), u = [b[0] - a[0], b[1] - a[1], b[2] - a[2]], w = [c[0] - a[0], c[1] - a[1], c[2] - a[2]], n = [u[1] * w[2] - u[2] * w[1], u[2] * w[0] - u[0] * w[2], u[0] * w[1] - u[1] * w[0]], l = Math.hypot(...n) || 1; tn.push(n.map((x) => x / l)); for (let j = 0; j < 3; j++) half.set(g.idx[k + j] * nv + g.idx[k + (j + 1) % 3], k / 3); }
    for (const [key, t1] of half) { const a = Math.floor(key / nv), b = key - a * nv; if (a > b) continue; const t2 = half.get(b * nv + a); if (t2 === undefined) continue; const cs = tn[t1][0] * tn[t2][0] + tn[t1][1] * tn[t2][1] + tn[t1][2] * tn[t2][2]; if (cs > Math.cos((33 * Math.PI) / 180)) continue;
      const pa = V(a), pb = V(b); let o; for (let j = 0; j < 3; j++) { const x = g.idx[t2 * 3 + j]; if (x !== a && x !== b) o = V(x); } if (tn[t1][0] * (o[0] - pa[0]) + tn[t1][1] * (o[1] - pa[1]) + tn[t1][2] * (o[2] - pa[2]) > 1e-7) continue; // an inward edge
      if (Math.hypot(pb[0] - pa[0], pb[1] - pa[1], pb[2] - pa[2]) < 1e-3) continue; out.push(toMesh(q, [(pa[0] + pb[0]) / 2, (pa[1] + pb[1]) / 2, (pa[2] + pb[2]) / 2]) - r * (1 / Math.cos(Math.acos(Math.max(-1, cs)) / 2) - 1)); }
    return out;
  };
  t("with Manifold · round edges on parts that used to be refused as “creased”: a block with a hole and a square notch across it, a corner bitten off at an angle, holes drilled at a slant — clean, one piece, the rims fully rounded", () => {
    const holed = opsOn([{ op: "add_shape", shape: "box", name: "p", width: 40, height: 20, depth: 30 }, { op: "hole", target: { part: "p" }, shape: "cylinder", radius: 4, axis: "y" }, { op: "hole", target: { part: "p" }, shape: "box", width: 50, height: 6, depth: 6 }]);
    const bite = P.csg(pocketBox(), shift(spun(spun(C.boxGeom(14, 14, 14), "y", 30), "x", 25), 20, 10, 15), "subtract");
    for (const [name, g, radii] of [["hole + notch", holed, [0.1, 0.2]], ["corner bite", bite, [0.2, 0.5, 1]]]) for (const mode of name === "hole + notch" ? ["round"] : ["round", "chamfer"]) for (const r of radii) { const q = P.roundEdges(g, r, { mode }); clean(q, name + " " + mode + " " + r); assert.strictEqual(P.components(q).length, 1); assert.ok(vol(q) < vol(g) && vol(q) > 0.97 * vol(g), name); assert.deepStrictEqual(P.boxOfPos(q.pos).size.map((v) => Math.round(v * 1000) / 1000), P.boxOfPos(g.pos).size.map((v) => Math.round(v * 1000) / 1000), name + ": same outer size"); }
    // (the notch cuts the hole's 32 flat facets into pieces as short as 0.26 mm: a radius bigger than about that is refused, and says so)
    for (const r of [0.5, 1]) assert.throws(() => P.roundEdges(holed, r), /too big for the small details of this part: one of its sharp edges is only 0\.26 mm long, and an edge needs to be about twice the radius or longer/, "hole + notch, radius " + r);
    for (const deg of [15, 30]) for (const r of [0.5, 1]) { const g = P.csg(spun(C.boxGeom(40, 6, 30), "z", deg), C.cylinderGeom(3, 3, 60, 32), "subtract"), q = P.roundEdges(g, r); clean(q, "hole at " + deg + "°"); assert.strictEqual(P.components(q).length, 1);
      const gaps = rimGaps(g, q, r); assert.ok(gaps.length >= 76, "every rim edge looked at: " + gaps.length); assert.ok(Math.min(...gaps) >= -(0.05 * r + 0.01) && Math.max(...gaps) <= 0.02, `hole drilled at ${deg}°, radius ${r}: rim gap against exact from ${Math.min(...gaps)} to ${Math.max(...gaps)}`); }
    // drilled at 45° the plain mitre is not good enough (0.08 × radius proud when it was tried), so that is still refused — for its real reason
    assert.throws(() => P.roundEdges(P.csg(spun(C.boxGeom(40, 6, 30), "z", 45), C.cylinderGeom(3, 3, 60, 32), "subtract"), 0.5), /one of its sharp edges runs into an inward crease where the surface is not flat on both sides/);
  });
  t("with Manifold · round edges says the TRUE reason: a screw thread and a twisted box (no flat faces to run on); a bead (a hole through a ball) is not “too thin” — it is rounded, rim exact; a wall really too thin for the ball still is", () => {
    const crease = /cannot be rounded cleanly: one of its sharp edges runs into an inward crease where the surface is not flat on both sides \(as on a twisted face, a screw thread, or where several inside edges meet\)/;
    for (const r of [0.15, 0.3, 0.5]) for (const mode of ["round", "chamfer"]) assert.throws(() => P.roundEdges(P.KINDS.thread.make({}), r, { mode }), crease, "the library's screw thread, " + r);
    // a bead (a 3 mm hole through a 12 mm ball) used to be refused as "does not fit inside its thinnest wall" — its wall is 9 mm thick.
    // Its rim runs over the ball's facets and the hole's facets at once; now joined properly, it is simply rounded: every rim edge to the exact gap.
    const bead = opsOn([{ op: "add_shape", shape: "sphere", name: "p", radius: 12 }, { op: "hole", target: { part: "p" }, shape: "cylinder", radius: 3, axis: "y" }]);
    for (const r of [0.3, 0.5, 1]) { const q = P.roundEdges(bead, r); clean(q, "bead " + r); assert.strictEqual(P.components(q).length, 1); const gaps = rimGaps(bead, q, r); assert.ok(gaps.length === 112 && Math.min(...gaps) >= -0.005 && Math.max(...gaps) <= 0.01, `bead, radius ${r}: rim gap against exact from ${Math.min(...gaps)} to ${Math.max(...gaps)}`); }
    clean(P.roundEdges(bead, 0.5, { mode: "chamfer" }), "bead, flat cut");
    const dome = P.csg(C.sphereGeom(12, 24), C.cylinderGeom(3, 3, 40, 24), "subtract"); for (const r of [0.5, 1]) { const q = P.roundEdges(dome, r), gaps = rimGaps(dome, q, r); clean(q, "ball with a hole, facets lined up"); assert.ok(gaps.length === 48 && Math.min(...gaps) >= -0.005 && Math.max(...gaps) <= 0.01, `ball with a 24-sided hole, radius ${r}: rim gap from ${Math.min(...gaps)} to ${Math.max(...gaps)}`); }
    // a wall that really is too thin: an open tray with 1 mm walls and a 0.6 mm radius (the ball is 1.2 mm across)
    let tray = blockOf(C.boxGeom(40, 20, 30)); tray = C.applyOp(tray, { op: "hollow", target: { part: "block" }, wall: 1 }); tray = C.applyOp(tray, { op: "hole", target: { part: "block" }, shape: "box", width: 38, height: 30, depth: 28, y: 20 });
    for (const r of [0.6, 0.8]) assert.throws(() => P.roundEdges(tray.parts[0], r), /too big for the thin parts of this shape: a ball that size does not fit inside its thinnest wall/, "tray with 1 mm walls, radius " + r);
  });
  t("with Manifold · round edges leaves no needle-thin triangles on rough low-poly parts (balls of 6 to 12 sides, rocks of 12, 30 and 80 random points): at most one under a thousandth of a millimetre thin on any of them (there were up to 87)", () => {
    const needles = (g) => { let k = 0; for (let t = 0; t < g.idx.length; t += 3) { const p = [0, 1, 2].map((j) => [g.pos[g.idx[t + j] * 3], g.pos[g.idx[t + j] * 3 + 1], g.pos[g.idx[t + j] * 3 + 2]]), l = [0, 1, 2].map((j) => Math.hypot(p[(j + 1) % 3][0] - p[j][0], p[(j + 1) % 3][1] - p[j][1], p[(j + 1) % 3][2] - p[j][2])), u = [p[1][0] - p[0][0], p[1][1] - p[0][1], p[1][2] - p[0][2]], w = [p[2][0] - p[0][0], p[2][1] - p[0][1], p[2][2] - p[0][2]], ar = Math.hypot(u[1] * w[2] - u[2] * w[1], u[2] * w[0] - u[0] * w[2], u[0] * w[1] - u[1] * w[0]); if (ar / Math.max(...l) < 1e-3) k++; } return k; };
    const jobs = []; for (const sides of [6, 8, 10, 12]) for (const r of [0.5, 1.5]) jobs.push(["ball of " + sides + " sides", C.sphereGeom(10, sides), r]);
    let seed = 5; const rnd = () => (seed = (seed * 1103515245 + 12345) % 2147483648) / 2147483648;
    for (const cnt of [12, 30, 80]) { const pts = []; for (let i = 0; i < cnt; i++) { const u = rnd() * 2 - 1, a = rnd() * 6.283, s2 = Math.sqrt(1 - u * u), rr = 10 * (0.8 + 0.4 * rnd()); pts.push([Math.cos(a) * s2 * rr, u * rr, Math.sin(a) * s2 * rr]); } const g = hullOf(pts); jobs.push(["rock of " + cnt + " points", g, cnt < 80 ? 0.3 : 0.28]); if (cnt < 80) jobs.push(["rock of " + cnt + " points", g, 1]); }
    let total = 0; for (const [name, g, r] of jobs) { const q = P.roundEdges(g, r); clean(q, name + ", radius " + r); const k = needles(q); total += k; assert.ok(k <= 1, `${name}, radius ${r}: ${k} needle-thin triangles`); assert.ok(vol(q) < vol(g) && vol(q) > 0.9 * vol(g), name); }
    assert.ok(total <= 5, "needle-thin triangles on all " + jobs.length + " parts together: " + total);
    const rock = P.roundEdges(jobs[jobs.length - 1][1], 0.28); assert.strictEqual(P.unsliver(rock), rock, "nothing is left that the sliver pass would still take out"); assert.deepStrictEqual(P.pinchStats(rock), { pinched: 0, euler: 2 });
    // (at 0.3 to 0.35 mm this rock's result has a pinhole — one point where the surface touches itself, and a changed Euler number — which used to be handed back as done; now it is refused, and the radius the message suggests trying does work)
    let at03 = null; try { at03 = P.roundEdges(jobs[jobs.length - 1][1], 0.3); } catch (e) { assert.ok(/could not be rounded cleanly with a 0\.3 mm radius: the result would not be one closed solid\. A slightly different radius \(a little bigger or a little smaller\) often works/.test(e.message), e.message); }
    if (at03) assert.deepStrictEqual(P.pinchStats(at03), { pinched: 0, euler: 2 }, "if it is handed back at all, it is sound"); clean(P.roundEdges(jobs[jobs.length - 1][1], 0.4), "the same rock at 0.4 mm");
  });

  t("with Manifold · round edges never hands back a part that touches itself in a point or has gained or lost a hole: the seven beads that did (found by review) are now sound; the check itself, and Print check, see such a point", () => {
    const beadOf = (R, a) => opsOn([{ op: "add_shape", shape: "sphere", name: "p", radius: R }, { op: "hole", target: { part: "p" }, shape: "cylinder", radius: a, axis: "y" }]);
    // ball radius, hole radius, style, radius — each of these came back with 2 to 16 self-touching points (Euler number −16 to +16) and was shown as "✓ Rounded"
    for (const [R, a, mode, r] of [[6, 1.5, "round", 1], [6, 1.5, "round", 1.05], [6, 1.5, "chamfer", 1], [6, 1.5, "chamfer", 1.05], [6, 1, "chamfer", 1.05], [8, 2, "chamfer", 0.9], [8, 2, "round", 1.6]]) {
      const g = beadOf(R, a), was = P.pinchStats(P.tidy({ pos: new Float32Array(g.pos), idx: new Uint32Array(g.idx) })); assert.deepStrictEqual(was, { pinched: 0, euler: 0 }, "a bead: one hole through it");
      let q = null; try { q = P.roundEdges(g, r, { mode }); } catch (e) { assert.ok(/too big|could not be rounded cleanly/.test(e.message), `bead ${R}/${a}, ${mode} ${r}: refused without a plain reason: ${e.message}`); }
      if (q) { clean(q, `bead ${R}/${a}, ${mode} ${r}`); assert.deepStrictEqual(P.pinchStats(q), { pinched: 0, euler: 0 }, `bead ${R}/${a}, ${mode} ${r}: no point where the surface touches itself, still exactly one hole`); assert.strictEqual(P.components(q).length, 1); assert.strictEqual(P.printCheck({ parts: [C.newPart("bead", q.pos, q.idx)] }).issues.filter((i) => /touches itself/.test(i.text)).length, 0); }
    }
    // the check: two pyramids tip to tip in one part — every edge has its two triangles, yet the tip is two fans
    const tip = (s) => { const pos = [0, 0, 0, 5, 10 * s, 5, -5, 10 * s, 5, -5, 10 * s, -5, 5, 10 * s, -5], idx = s > 0 ? [0, 2, 1, 0, 3, 2, 0, 4, 3, 0, 1, 4, 1, 2, 3, 1, 3, 4] : [0, 1, 2, 0, 2, 3, 0, 3, 4, 0, 4, 1, 1, 3, 2, 1, 4, 3]; return { pos: new Float32Array(pos), idx: new Uint32Array(idx) }; };
    const hourglass = P.tidy(P.merge([tip(1), tip(-1)])), e = P.edgeStats(hourglass); assert.deepStrictEqual([e.open, e.nonManifold], [0, 0], "the edge check alone sees nothing wrong");
    assert.deepStrictEqual(P.pinchStats(hourglass), { pinched: 1, euler: 3 }, "one self-touching point; two ball-like solids sharing a point: 2 + 2 − 1");
    const pc = P.printCheck({ parts: [C.newPart("hourglass", hourglass.pos, hourglass.idx)] }); assert.ok(pc.issues.some((i) => i.level === "warn" && /“hourglass” touches itself at 1 point: two bits of its surface meet in a single point there/.test(i.text)), JSON.stringify(pc.issues));
    assert.deepStrictEqual(P.pinchStats(C.boxGeom(10, 10, 10)), { pinched: 0, euler: 2 }); assert.deepStrictEqual(P.pinchStats(P.KINDS.tube.make({})), { pinched: 0, euler: 0 });
    for (const kind of Object.keys(P.KINDS)) assert.strictEqual(P.pinchStats(P.tidy(P.KINDS[kind].make({}))).pinched, 0, "library shape " + kind + " does not touch itself");
    // a part that ALREADY touches itself cannot be rounded there — and is told that, not "try a slightly different radius"
    const corner = P.merge([C.boxGeom(10, 10, 10), shift(C.boxGeom(10, 10, 10), 10, 10, 10)]), edgewise = P.merge([C.boxGeom(10, 10, 10), shift(C.boxGeom(10, 10, 10), 10, 10, 0)]);
    for (const mode of ["round", "chamfer"]) { for (const g of [corner, hourglass]) assert.throws(() => P.roundEdges(g, 1, { mode }), (e) => /^This part touches itself at a point — two bits of it meet only in a single point there, like two blocks corner to corner — and its edges cannot be rounded cleanly there\. Move the pieces apart or push them properly into each other and join them \(Tools → Combine\) first\.$/.test(e.message) && !/different/.test(e.message));
      assert.throws(() => P.roundEdges(edgewise, 1, { mode }), /This part touches itself along an edge — two bits of it meet only along a line there, like two blocks edge to edge — and its edges cannot be rounded cleanly there\./); }
    const apart = P.roundEdges(P.merge([C.boxGeom(10, 10, 10), shift(C.boxGeom(10, 10, 10), 12, 12, 12)]), 1); clean(apart, "the same two blocks moved apart"); assert.strictEqual(P.components(apart).length, 2);
  });
  t("with Manifold · round edges refuses a radius whose ball does not fit in a thin lip or wall even when little of it sticks out: a plate with a countersunk hole (lip 1 mm) and the library's pipe (wall 3 mm) — and still rounds them with one that fits", () => {
    const thin = /too big for the thin parts of this shape: a ball that size does not fit inside its thinnest wall\. Try a smaller one\./;
    // a 40 × 4 × 40 plate, a 4 mm hole through it, countersunk from the top down to 1 mm above the bottom: the lip round the hole is 1 mm thick
    const sink = P.csg(P.csg(C.boxGeom(40, 4, 40), C.cylinderGeom(2, 2, 10, 32), "subtract"), shift(C.cylinderGeom(2, 5, 3.2, 32), 0, 0.6, 0), "subtract");
    for (const r of [0.6, 1]) assert.throws(() => P.roundEdges(sink, r), thin, "countersunk plate, radius " + r + " (it used to be rounded: 72 mm³ of lip was left that no 2 mm ball can reach)");
    for (const r of [0.3, 0.45]) { const q = P.roundEdges(sink, r); clean(q, "countersunk plate, radius " + r); assert.deepStrictEqual(P.pinchStats(q), { pinched: 0, euler: 0 }); }
    const pipe = P.KINDS.tube.make({}); for (const mode of ["round", "chamfer"]) assert.throws(() => P.roundEdges(pipe, 2, { mode }), mode === "round" ? thin : /too big for the thin parts of this shape/, "pipe with a 3 mm wall, " + mode + " 2");
    for (const r of [0.5, 1, 1.4]) clean(P.roundEdges(pipe, r), "pipe, radius " + r);
  });
  t("with Manifold · round edges on a hollowed part: the hollow inside is not material — a radius whose ball does not fit in the wall is refused as too thin (never as “separate pieces”), with or without a drain hole; one that fits still rounds", () => {
    const thin = /too big for the thin parts of this shape: a ball that size does not fit inside its thinnest wall\. Try a smaller one\./;
    const hollowed = (g, wall, drain) => { const m = C.applyOp(blockOf(g), { op: "hollow", target: { part: "block" }, wall, ...(drain ? { drain } : {}) }); return m.parts[0]; };
    const box2 = hollowed(C.boxGeom(40, 20, 30), 2), box12 = hollowed(C.boxGeom(40, 30, 30), 1.2), drained = hollowed(C.boxGeom(40, 20, 30), 2, 2), can = hollowed(C.cylinderGeom(15, 15, 30, 32), 2);
    assert.strictEqual(P.components(box2).length, 2, "a closed hollow box is two shells: the outside and the hollow");
    for (const r of [1.4, 2, 3, 4, 4.5, 4.8]) assert.throws(() => P.roundEdges(box2, r), thin, "hollow box, 2 mm wall, radius " + r);
    for (const r of [3, 3.4]) assert.throws(() => P.roundEdges(box2, r, { mode: "chamfer" }), /That cut is too big for the thin parts of this shape/, "hollow box, flat cut " + r);
    for (const r of [1, 2, 2.5, 2.8]) assert.throws(() => P.roundEdges(box12, r), thin, "hollow box, 1.2 mm wall, radius " + r);
    for (const r of [1.4, 2]) assert.throws(() => P.roundEdges(drained, r), thin, "hollow box with a drain hole, radius " + r);
    for (const r of [2, 4, 6]) assert.throws(() => P.roundEdges(can, r), thin, "hollow cylinder, 2 mm wall, radius " + r);
    for (const [name, g, r, shells] of [["hollow box, 2 mm wall", box2, 1, 2], ["hollow box, 1.2 mm wall", box12, 0.6, 2], ["hollow box with a drain hole", drained, 1, 1], ["hollow cylinder", can, 1, 2]]) {
      const q = P.roundEdges(g, r); clean(q, name + ", radius " + r); assert.strictEqual(P.components(q).length, shells, name + ": still " + shells + " shell(s)");
      const pc = P.printCheck({ parts: [C.newPart("p", q.pos, q.idx)] }), wall = name === "hollow box, 1.2 mm wall" ? 1.2 : 2; near(pc.parts[0].wall.min, wall, 0.05, name + ": the wall is as thick as before"); assert.deepStrictEqual(warnsOf(pc), [], name);
    }
  });
  t("with Manifold · round edges on a part whose cavity is wound the wrong way (a bad import): solid or hollow is decided by nesting, not winding — the same answers as the correctly wound part; two separate boxes are still separate pieces; a solid island inside a cavity is not hollow", () => {
    const thin = /too big for the thin parts of this shape: a ball that size does not fit inside its thinnest wall\. Try a smaller one\./;
    const flipped = (g) => { const ix = new Uint32Array(P.triOf ? P.triOf(g) : g.idx); for (let i = 0; i < ix.length; i += 3) { const x = ix[i + 1]; ix[i + 1] = ix[i + 2]; ix[i + 2] = x; } return { pos: g.pos, idx: ix }; };
    const bx = (s, dx) => { const g = C.boxGeom(s, s, s); return { pos: g.pos.map((v, i) => (i % 3 === 0 ? v + (dx || 0) : v)), idx: g.idx }; };
    const outer = bx(44), cav = bx(40);
    const good = P.merge([outer, flipped(cav)]), bad = P.merge([outer, cav]), bad2 = P.merge([flipped(outer), flipped(cav)]);
    assert.strictEqual(P.components(bad).length, 2);
    for (const r of [1.4, 3]) for (const [nm, g] of [["correct", good], ["cavity wound outwards", bad], ["everything wound inwards plus cavity outwards", P.merge([flipped(outer), cav])]]) assert.throws(() => P.roundEdges(g, r), thin, nm + ", radius " + r);
    for (const r of [0.5, 1]) { const a = P.roundEdges(good, r); for (const [nm, g] of [["cavity wound outwards", bad], ["all wound inwards", bad2]]) { const q = P.roundEdges(g, r); clean(q, nm + ", radius " + r); assert.strictEqual(P.components(q).length, 2, nm + ": still two shells"); near(P.volumeOf(q), P.volumeOf(a), 1e-3 * Math.abs(P.volumeOf(a)), nm + ": same volume as the correctly wound part"); } }
    // two genuinely separate boxes are two solids, not a hollow: both are rounded (their volume is twice one rounded box's), neither is turned inside out
    const two = P.merge([bx(20, -20), bx(20, 20)]), q2 = P.roundEdges(two, 2), q1 = P.roundEdges(bx(20, 0), 2);
    clean(q2, "two separate boxes"); assert.strictEqual(P.components(q2).length, 2); near(P.volumeOf(q2), 2 * P.volumeOf(q1), 1e-3 * P.volumeOf(q1), "two separate boxes: twice one rounded box");
    // a solid in the cavity of a hollow box (wall 2 mm): the island is not hollow, so the part is as thin-walled as before
    const island = P.merge([outer, flipped(cav), bx(10)]), islandBad = P.merge([outer, cav, bx(10)]);
    for (const r of [1.4, 3]) { assert.throws(() => P.roundEdges(island, r), thin, "island, radius " + r); assert.throws(() => P.roundEdges(islandBad, r), thin, "island, cavity wound wrongly, radius " + r); }
    const qi = P.roundEdges(islandBad, 0.5); clean(qi, "island in a wrongly wound cavity"); assert.strictEqual(P.components(qi).length, 3);
  });
  t("with Manifold · round edges says when one piece was read as a hollow inside another (flag on the result, takeRoundNotice): a ball wholly inside a box (both wound outward) sets it; a correctly wound hollow, separate pieces and a plain box do not", () => {
    const flipped = (g) => { const ix = new Uint32Array(g.idx); for (let i = 0; i < ix.length; i += 3) { const x = ix[i + 1]; ix[i + 1] = ix[i + 2]; ix[i + 2] = x; } return { pos: g.pos, idx: ix }; };
    const bx = (s, dx) => { const g = C.boxGeom(s, s, s); return { pos: g.pos.map((v, i) => (i % 3 === 0 ? v + (dx || 0) : v)), idx: g.idx }; };
    const ballInBox = P.merge([C.boxGeom(40, 40, 40), C.sphereGeom(6, 24)]);
    P.takeRoundNotice(); assert.strictEqual(P.roundEdges(ballInBox, 1).nested, true, "ball inside a box, both outward: flagged");
    const q = P.roundEdges(ballInBox, 1); assert.strictEqual(q.nested, true); assert.strictEqual(P.components(q).length, 2);
    assert.strictEqual(P.roundEdges(P.merge([bx(44), flipped(bx(40))]), 1).nested, false, "a correctly wound hollow: not flagged");
    assert.strictEqual(P.roundEdges(P.merge([bx(20, -20), bx(20, 20)]), 2).nested, false, "separate pieces: not flagged");
    assert.strictEqual(P.roundEdges(bx(20), 2).nested, false, "a plain box: not flagged");
    // the step as the studio runs it: the notice is there after a ball-in-box rounding (also when the same rounding is served again from memory), and not after a correct one
    const mk = (g) => ({ parts: [C.newPart("p", g.pos, g.idx)] }), step = { op: "round_edges", target: { part: "p" }, radius: 1 };
    P.takeRoundNotice(); C.applyOp(mk(ballInBox), step); assert.ok(/^Note: one piece sits wholly inside another, so it was treated as a hollow space inside it\. If it should be solid, join the pieces first \(Tools → Combine\)\.$/.test(P.takeRoundNotice()), "notice after the rounding");
    assert.strictEqual(P.takeRoundNotice(), "", "it clears itself"); C.applyOp(mk(ballInBox), step); assert.ok(P.takeRoundNotice(), "and again when the answer comes from memory");
    C.applyOp(mk(P.merge([bx(44), flipped(bx(40))])), step); assert.strictEqual(P.takeRoundNotice(), "", "no notice for a correctly wound hollow");
  });
  // The reference is Manifold's shrink-then-grow with a ball of 64 segments, not 32: this shape's removed volume at radius 1 is
  //   ball segments 16 → 23.72 mm³, 24 → 22.93, 32 → 22.85, 48 → 21.87, 64 → 21.78, 80 → 21.79, 96 → 21.90, 1000-point hull → 21.90
  // (and at radius 2: 32 → 89.30, 64 → 85.03). A 32-segment ball has flat patches that remove about 1 mm³ (4 %) too much, so the
  // reference only settles from 48 segments up; a sum worked out ridge by ridge (r² (tan(α/2) − α/2) × length over the 58° to 76°
  // ridges, plus the creases) gives 21.75 at radius 1. The bound is the same 1 % of the material removed as before.
  t("with Manifold · round edges on the library's rounded box (a low-poly box whose own faces are slightly dented where its grid lines cross its ridges): a dented face is no wall — the volume removed is within 1 % of Manifold's shrink-then-grow (64-segment ball) at radius 1 and 2, and no deeper than 0.02 r + 0.01 mm (it was 0.09 and 0.18 mm: the 58° and 72° ridges are blended)", () => {
    const g = P.KINDS.rounded_box.make({}), worst = [];
    for (const r of [1, 2]) {
      const q = P.roundEdges(g, r); clean(q, "rounded box, radius " + r); assert.deepStrictEqual(P.pinchStats(q), { pinched: 0, euler: 2 }); assert.deepStrictEqual(P.boxOfPos(q.pos).size.map((v) => Math.round(v * 100) / 100), [40, 20, 30], "same outer size");
      const A = toSolid(g), B = wasm.Manifold.sphere(r, 64), E = A.minkowskiDifference(B), O = E.minkowskiSum(B), R = toSolid(q), pm = R.subtract(O), dm = O.subtract(R), Og = ofSolid(O), pg = ofSolid(pm), dg = ofSolid(dm), v0 = A.volume(), ref = O.volume(), vq = R.volume();
      let proud = 0, deep = 0; for (let i = 0; i < pg.pos.length; i += 3) proud = Math.max(proud, toMesh(Og, [pg.pos[i], pg.pos[i + 1], pg.pos[i + 2]])); for (let i = 0; i < dg.pos.length; i += 3) deep = Math.max(deep, toMesh(q, [dg.pos[i], dg.pos[i + 1], dg.pos[i + 2]]));
      for (const m of [A, B, E, O, R, pm, dm]) m.delete(); worst.push(`radius ${r}: proud ${proud.toFixed(3)}, deeper ${deep.toFixed(3)}, volume ${(100 * (vq - ref) / (v0 - ref)).toFixed(2)} %`);
      assert.ok(Math.abs(vq - ref) <= 0.01 * (v0 - ref), `radius ${r}: volume ${vq} against the reference ${ref} (removed: ${v0 - ref})`);
      assert.ok(proud <= 0.045 * r + 0.01, `radius ${r}: ${proud} mm proud (creases under 5° are left as they are)`);
      // where a 58° ridge runs on into a 72° one the two roundings are 0.143 r and 0.236 r deep, and a rolled ball blends them over about a radius: the blend follows it (it was 0.090 mm at radius 1 and 0.177 at radius 2 — a joint that steps from one depth to the other)
      assert.ok(deep <= 0.02 * r + 0.01, `radius ${r}: ${deep} mm deeper than the rolled ball (limit ${0.02 * r + 0.01})`);
    }
    console.log("     (" + worst.join("; ") + ")");
  });

  P.setEngine(null);
  if (failed) { console.log(`mesh3d-pro-core: ${failed} of ${n + failed} checks FAILED`); process.exit(1); }
  console.log(`mesh3d-pro-core: all ${n} checks passed (${builtIn} on the built-in cutter, ${n - builtIn} with the Manifold engine)`);
})().catch((e) => { console.error(e); process.exit(1); });
