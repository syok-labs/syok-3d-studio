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

// ------------------------------------------------------------------ the Manifold engine (app/vendor/manifold), as the screen uses it
// Everything above ran on the built-in cutter (no engine is loaded in Node until someone hands one over). Now the vendored
// engine is loaded exactly as the browser loads it, the checks about cutting are run again through it, and then the things only
// the engine can do.
(async () => {
  const builtIn = n;
  assert.strictEqual(P.engineName(), "built-in", "nothing is loaded until the screen asks for it");
  const mod = await import(require("url").pathToFileURL(path.join(APP, "vendor", "manifold", "manifold.js")).href), wasm = await mod.default(); wasm.setup();
  P.setEngine({}); assert.strictEqual(P.engineName(), "built-in", "something that is not the engine is refused"); P.setEngine(wasm); assert.strictEqual(P.engineName(), "manifold");
  const again = ["join: ", "hollow + drain", "hole: ", "combine: ", "a part name saved with a space", "stress: ", "split: ", "a needle-thin triangle", "a shape made of needle-thin triangles only", "the bolt is ONE solid", "a fine ball joined to a rod", "a real job, step by step"];
  const rerun = ALL.filter(([name]) => again.some((a) => name.startsWith(a))); assert.strictEqual(rerun.length, 15, "the cutting checks to repeat: " + rerun.length);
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

  P.setEngine(null);
  if (failed) { console.log(`mesh3d-pro-core: ${failed} of ${n + failed} checks FAILED`); process.exit(1); }
  console.log(`mesh3d-pro-core: all ${n} checks passed (${builtIn} on the built-in cutter, ${n - builtIn} with the Manifold engine)`);
})().catch((e) => { console.error(e); process.exit(1); });
