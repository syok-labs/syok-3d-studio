// 🧊 3D Studio core: exact maths on plain arrays. Run: node test/mesh3d-core.test.cjs
const assert = require("assert");
const C = require(require("path").join(process.env.M3_ROOT ? require("path").resolve(process.env.M3_ROOT) : require("path").join(__dirname, ".."), "app", "mesh3d-core.js")); // M3_ROOT=<folder holding app/>: check another copy of the file (e.g. downloaded from the live site)
const near = (a, b, tol = 1e-3, msg) => assert.ok(Math.abs(a - b) <= tol, (msg || "") + ` expected ${b} got ${a}`);
const box = (w, h, d, name = "box", at = [0, 0, 0]) => { const g = C.boxGeom(w, h, d); for (let i = 0; i < g.pos.length; i += 3) { g.pos[i] += at[0]; g.pos[i + 1] += at[1]; g.pos[i + 2] += at[2]; } return C.newPart(name, g.pos, g.idx); };
const size = (m, part) => C.modelBox(m, part ? C.resolveTarget(m, { part }).parts : undefined).size;
let n = 0; const t = (name, fn) => { fn(); n++; console.log(" ✓", name); };

t("describe gives sizes in mm and part names", () => {
  const m = { parts: [box(10, 20, 30, "body"), box(4, 50, 4, "handle", [0, 35, 0])] };
  const d = C.describe(m);
  assert.deepStrictEqual(d.size_mm, [10, 70, 30]); assert.strictEqual(d.parts[1].name, "handle"); assert.deepStrictEqual(d.parts[1].size_mm, [4, 50, 4]);
  assert.ok(C.sizeLine(m).includes("10 × 70 × 30 mm"));
});
t("resize is exact: height becomes 150 mm, proportions kept", () => {
  const m = { parts: [box(10, 20, 30)] };
  const r = C.applyOp(m, { op: "resize", axis: "y", mm: 150 });
  assert.deepStrictEqual(size(r).map(Math.round), [75, 150, 225]);
  const r2 = C.applyOp(m, { op: "resize", axis: "y", mm: 150, uniform: false });
  assert.deepStrictEqual(size(r2).map(Math.round), [10, 150, 30]);
  assert.deepStrictEqual(size(m), [10, 20, 30], "the original model is untouched");
});
t("scale with anchor bottom keeps the bottom where it was", () => {
  const m = { parts: [box(10, 20, 10, "b", [0, 10, 0])] };
  const r = C.applyOp(m, { op: "scale", factor: 2, anchor: "bottom" });
  const b = C.modelBox(r); near(b.min[1], 0); near(b.max[1], 40);
});
t("stretch lengthens only the chosen end; the other end stays", () => {
  const m = { parts: [box(4, 50, 4, "handle", [0, 25, 0])] };
  const r = C.applyOp(m, { op: "stretch", target: { part: "handle" }, axis: "y", mm: 20 });
  const b = C.modelBox(r); near(b.min[1], 0); near(b.max[1], 70);
  const s = C.applyOp(m, { op: "stretch", target: { part: "handle" }, axis: "y", mm: -10, end: "min" });
  const b2 = C.modelBox(s); near(b2.min[1], 10); near(b2.max[1], 50);
});
t("stretch carries whatever sits beyond the moving end (a ball on a post), not what is beside it", () => {
  const m = { parts: [box(60, 20, 60, "base", [0, 10, 0]), box(12, 50, 12, "post", [0, 45, 0]), box(28, 28, 28, "ball", [0, 84, 0]), box(10, 10, 10, "side", [40, 30, 0])] };
  const r = C.applyOp(m, { op: "stretch", target: { part: "post" }, axis: "y", mm: 20 });
  near(C.partBox(r.parts[1]).max[1], 90); near(C.partBox(r.parts[2]).min[1], 90, 1e-3, "ball moved up with the post"); near(C.partBox(r.parts[2]).max[1], 118);
  near(C.partBox(r.parts[0]).max[1], 20, 1e-3, "base stays"); near(C.partBox(r.parts[3]).center[1], 30, 1e-3, "a part beside the post stays");
  const k = C.applyOp(m, { op: "stretch", target: { part: "post" }, axis: "y", mm: 20, carry: false }); near(C.partBox(k.parts[2]).min[1], 70, 1e-3, "carry:false leaves the ball");
  const d = C.applyOp(m, { op: "stretch", target: { part: "post" }, axis: "y", mm: 20, end: "min" }); near(C.partBox(d.parts[0]).max[1], 0, 1e-3, "shortening from the bottom pushes the base down"); near(C.partBox(d.parts[2]).min[1], 70);
});
t("region targeting: top 30% of the model moves, the rest stays", () => {
  const m = { parts: [box(10, 100, 10, "m", [0, 50, 0])] };
  const r = C.applyOp(m, { op: "move", target: { part: "all", region: { axis: "y", from: 0.7, to: 1 } }, x: 5 });
  const top = C.bboxOf(r.parts[0].pos, (vi) => r.parts[0].pos[vi * 3 + 1] > 90), bot = C.bboxOf(r.parts[0].pos, (vi) => r.parts[0].pos[vi * 3 + 1] < 10);
  near(top.center[0], 5); near(bot.center[0], 0);
  const h = C.applyOp(m, { op: "move", target: { half: "top" }, y: 10 }); near(C.modelBox(h).max[1], 110);
});
t("part names: exact, partial, number; unknown part is a clear error", () => {
  const m = { parts: [box(1, 1, 1, "Main body"), box(1, 1, 1, "Handle grip")] };
  assert.strictEqual(C.resolveTarget(m, { part: "handle" }).parts[0].name, "Handle grip");
  assert.strictEqual(C.resolveTarget(m, { part: "2" }).parts[0].name, "Handle grip");
  assert.strictEqual(C.resolveTarget(m, { part: "all" }).parts.length, 2);
  assert.throws(() => C.resolveTarget(m, { part: "wheel" }), /No part called "wheel"/);
});
t("colour: hex and names; colouring a region splits the part", () => {
  const m = { parts: [box(10, 100, 10, "m", [0, 50, 0])] };
  const r = C.applyOp(m, { op: "color", hex: "red" }); assert.deepStrictEqual(C.rgbToHex(r.parts[0].color), "#d32f2f");
  const r2 = C.applyOp(m, { op: "color", hex: "#00ff00", target: { half: "top" } });
  assert.strictEqual(r2.parts.length, 2); assert.strictEqual(C.rgbToHex(r2.parts[1].color), "#00ff00"); assert.ok(r2.parts[1].name.includes("coloured"));
  assert.strictEqual(C.validateOp({ op: "color", hex: "sparkly" }, m), 'unknown colour "sparkly" — use hex like #ff0000');
});
t("rotate 90° about y swaps width and depth; mirror keeps size", () => {
  const m = { parts: [box(10, 20, 30)] };
  assert.deepStrictEqual(size(C.applyOp(m, { op: "rotate", axis: "y", degrees: 90 })).map(Math.round), [30, 20, 10]);
  assert.deepStrictEqual(size(C.applyOp(m, { op: "mirror", axis: "x" })), [10, 20, 30]);
});
t("bend 90° makes a straight bar curve: the far end moves sideways", () => {
  // a bar 100 long along y, built from many slices so it can curve
  const pos = [], idx = [];
  for (let i = 0; i <= 20; i++) { const y = i * 5; pos.push(-2, y, -2, 2, y, -2, 2, y, 2, -2, y, 2); if (i) { const b = i * 4, a = b - 4; for (let k = 0; k < 4; k++) { const k2 = (k + 1) % 4; idx.push(a + k, b + k, b + k2, a + k, b + k2, a + k2); } } }
  const m = { parts: [C.newPart("bar", new Float32Array(pos), new Uint32Array(idx))] };
  const r = C.applyOp(m, { op: "bend", along: "y", axis: "z", degrees: 90 });
  const b = C.modelBox(r); assert.ok(b.size[1] < 70 && b.size[0] > 50, JSON.stringify(b.size));
});
t("taper and twist keep the base and change the top", () => {
  const m = { parts: [box(10, 100, 10, "m", [0, 50, 0])] };
  const r = C.applyOp(m, { op: "taper", axis: "y", start: 1, end: 0.5 });
  const top = C.bboxOf(r.parts[0].pos, (vi) => r.parts[0].pos[vi * 3 + 1] > 90); near(top.size[0], 5); near(C.bboxOf(r.parts[0].pos, (vi) => r.parts[0].pos[vi * 3 + 1] < 10).size[0], 10);
  const tw = C.applyOp(m, { op: "twist", axis: "y", degrees: 90 }); const t2 = C.bboxOf(tw.parts[0].pos, (vi) => tw.parts[0].pos[vi * 3 + 1] > 90); near(t2.size[0], 10, 1e-3);
});
t("add_shape, duplicate_part, rename, delete; deleting everything is refused", () => {
  let m = { parts: [box(10, 10, 10, "base", [0, 5, 0])] };
  m = C.applyOp(m, { op: "add_shape", shape: "cylinder", radius: 3, height: 20, y: 20, name: "post", hex: "blue" });
  assert.strictEqual(m.parts.length, 2); assert.deepStrictEqual(size(m, "post").map(Math.round), [6, 20, 6]); near(C.modelBox(m).max[1], 30);
  m = C.applyOp(m, { op: "duplicate_part", target: { part: "post" }, name: "post 2", x: 15 }); assert.strictEqual(m.parts.length, 3); near(C.partBox(m.parts[2]).center[0], 15);
  m = C.applyOp(m, { op: "rename_part", target: { part: "base" }, name: "plate" }); assert.strictEqual(m.parts[0].name, "plate");
  m = C.applyOp(m, { op: "delete_part", target: { part: "post 2" } }); assert.strictEqual(m.parts.length, 2);
  assert.throws(() => C.applyOp(m, { op: "delete_part", target: { part: "all" } }), /whole model/);
  for (const shape of ["box", "sphere", "cone"]) assert.ok(C.applyOp(m, { op: "add_shape", shape }).parts.length === 3);
});
t("set_size_reference calibrates the whole model exactly", () => {
  const m = { parts: [box(1, 2, 3, "a"), box(1, 1, 1, "b", [0, 5, 0])] };
  const r = C.applyOp(m, { op: "set_size_reference", axis: "y", mm: 120 });
  assert.deepStrictEqual(size(r).map((v) => Math.round(v * 100) / 100), [120 / 6.5 * 1, 120, 120 / 6.5 * 3].map((v) => Math.round(v * 100) / 100));
});
t("center with floor puts the bottom at y=0; flip_up_axis turns a z-up model upright", () => {
  const m = { parts: [box(10, 20, 30, "m", [100, 100, 100])] };
  const r = C.applyOp(m, { op: "center", floor: true }); const b = C.modelBox(r); near(b.min[1], 0); near(b.center[0], 0); near(b.center[2], 0);
  const f = C.applyOp(m, { op: "flip_up_axis", up: "z" }); assert.deepStrictEqual(size(f).map(Math.round), [10, 30, 20]);
});
t("validateOps reports every bad operation with its number and never mutates", () => {
  const m = { parts: [box(1, 1, 1, "a")] };
  const errs = C.validateOps([{ op: "resize", axis: "y", mm: -3 }, { op: "fly" }, { op: "move", target: { part: "nope" }, x: 1 }, { op: "scale", factor: 2 }], m);
  assert.strictEqual(errs.length, 3); assert.ok(errs[0].startsWith("#1:") && errs[1].includes("unknown op") && errs[2].includes("No part called"));
  assert.deepStrictEqual(C.validateOps("x"), ["`ops` must be a list"]);
  assert.deepStrictEqual(C.validateOps([{ op: "scale", factor: 2 }], m), []);
});
t("parseReply copes with code fences, chatter and plain JSON", () => {
  assert.deepStrictEqual(C.parseReply('Sure!\n```json\n{"ops":[{"op":"move","x":1}],"say":"Moved it."}\n```'), { ops: [{ op: "move", x: 1 }], say: "Moved it." });
  assert.deepStrictEqual(C.parseReply('{"ops":[],"say":"hi"}').say, "hi");
  assert.deepStrictEqual(C.parseReply('Here you go: {"ops":[],"say":"ok"} done').say, "ok");
  assert.strictEqual(C.parseReply("no json here"), null);
});
t("system prompt lists every op, the axes, the model and the selection", () => {
  const m = { parts: [box(1, 1, 1, "lid")] };
  const p = C.systemPrompt(m, "lid");
  for (const k of Object.keys(C.OPS)) assert.ok(p.includes("- " + k), k);
  assert.ok(p.includes('SELECTED the part "lid"') && p.includes("millimetres") && p.includes('"name":"lid"'));
  assert.ok(C.systemPrompt(m).includes("Nothing is selected"));
});
t("OBJ round trip keeps parts, sizes and triangles; STL round trip keeps triangles; weld joins a soup", () => {
  const m = { parts: [box(10, 20, 30, "body"), box(4, 50, 4, "handle", [0, 35, 0])] };
  const back = C.parseOBJ(C.toOBJ(m));
  assert.deepStrictEqual(back.parts.map((p) => p.name), ["body", "handle"]); assert.deepStrictEqual(size(back), [10, 70, 30]); assert.strictEqual(back.parts[0].idx.length, 36);
  const quads = "v 0 0 0\nv 1 0 0\nv 1 1 0\nv 0 1 0\nf 1 2 3 4\n"; assert.strictEqual(C.parseOBJ(quads).parts[0].idx.length, 6, "quads become two triangles");
  const stl = C.toSTL(m); const s = C.parseSTL(stl); assert.strictEqual(s.parts[0].pos.length / 9, 24); assert.deepStrictEqual(size(s), [10, 70, 30]);
  const w = C.weld(s.parts[0]); assert.strictEqual(w.pos.length / 3, 16, "16 unique corners of two boxes"); assert.strictEqual(w.idx.length, 72);
  const ascii = "solid x\nfacet normal 0 0 1\nouter loop\nvertex 0 0 0\nvertex 1 0 0\nvertex 0 1 0\nendloop\nendfacet\nendsolid x\n";
  assert.strictEqual(C.parseSTL(new TextEncoder().encode(ascii).buffer).parts[0].pos.length, 9);
});
t("history: apply, undo, redo, reset replay the op log exactly", () => {
  const h = C.makeHistory({ parts: [box(10, 10, 10)] });
  h.apply([{ op: "scale", factor: 2 }]); h.apply([{ op: "move", y: 5 }]);
  assert.deepStrictEqual(size(h.model), [20, 20, 20]); near(C.modelBox(h.model).center[1], 5);
  h.undo(); near(C.modelBox(h.model).center[1], 0); assert.strictEqual(h.ops.length, 1);
  h.redo(); near(C.modelBox(h.model).center[1], 5); assert.strictEqual(h.undone.length, 0);
  h.reset(); assert.deepStrictEqual(size(h.model), [10, 10, 10]);
});
t("visual hull: six silhouettes of a box give a box of the right size; a round front gives a rounded shape", () => {
  const W = 64, H = 64; const full = new Uint8Array(W * H).fill(255);
  const views = ["front", "back", "left", "right", "top", "bottom"].map((view) => ({ view, w: W, h: H, alpha: full }));
  const m = C.visualHull(views, { x: 40, y: 80, z: 20 }, 32);
  const b = C.modelBox(m); assert.ok(m.parts[0].idx.length > 100);
  near(b.size[0], 40, 4); near(b.size[1], 80, 6); near(b.size[2], 20, 3);
  // a circle seen from the front, full from the top → a cylinder-like shape; its corners (seen from above at the box corner) are carved away
  const circ = new Uint8Array(W * H); for (let y = 0; y < H; y++) for (let x = 0; x < W; x++) if (Math.hypot(x - 31.5, y - 31.5) < 30) circ[y * W + x] = 255;
  const m2 = C.visualHull([{ view: "front", w: W, h: H, alpha: circ }], { x: 60, y: 60, z: 20 }, 32);
  const p = m2.parts[0].pos; let cornerHits = 0; for (let i = 0; i < p.length; i += 3) if (Math.abs(p[i]) > 26 && Math.abs(p[i + 1] - 30) > 26) cornerHits++;
  assert.strictEqual(cornerHits, 0, "corners were carved away");
  assert.deepStrictEqual(C.maskBox(circ, W, H).w, 60);
});
console.log(`mesh3d-core: all ${n} checks passed`);
// (added) other AIs' JSON shapes are accepted
(() => {
  const m = { parts: [C.newPart("post", C.cylinderGeom(6, 6, 50).pos, C.cylinderGeom(6, 6, 50).idx), C.newPart("ball", C.sphereGeom(14).pos, C.sphereGeom(14).idx)] };
  const p = C.parseReply('{"ops":[{"stretch":{"axis":"Y","mm":20,"target":{"part":"post"}}},{"color":{"hex":"#ffd700","target":"ball"}},{"name":"rotate","args":{"axis":"y","angle":90},"part":"post"}],"say":"ok"}');
  assert.deepStrictEqual(p.ops[0], { op: "stretch", axis: "y", mm: 20, target: { part: "post" } });
  assert.deepStrictEqual(p.ops[1], { op: "color", hex: "#ffd700", target: { part: "ball" } });
  assert.deepStrictEqual(p.ops[2], { op: "rotate", axis: "y", angle: 90, degrees: 90, target: { part: "post" } });
  assert.deepStrictEqual(C.validateOps(p.ops, m), []);
  assert.strictEqual(C.parseReply('{"operations":[{"op":"Colour","colour":"red"}],"summary":"Red."}').ops[0].op, "color");
  console.log(" ✓ other AIs' JSON shapes are normalised");
})();

// (added 10 Dec 2026) names, the edit history's stored steps, and the version mark on new operations
(() => {
  const same = (a, b) => a.parts.length === b.parts.length && a.parts.every((p, i) => p.name === b.parts[i].name && p.pos.length === b.parts[i].pos.length && p.pos.every((v, k) => v === b.parts[i].pos[k]) && C.rgbToHex(p.color) === C.rgbToHex(b.parts[i].color));
  // --- a typed name finds the part it means, never a shorter look-alike
  const names = (list, q) => C.findParts({ parts: list.map((nm) => box(1, 1, 1, nm)) }, q).map((p) => p.name);
  assert.deepStrictEqual(names(["gear", "gear_2"], "gear 2"), ["gear_2"], "“gear 2” means gear_2, not gear");
  assert.deepStrictEqual(names(["box", "rounded_box"], "rounded box"), ["rounded_box"], "“rounded box” means rounded_box, not box");
  assert.deepStrictEqual(names(["plate", "base_plate"], "base plate"), ["base_plate"]);
  assert.deepStrictEqual(names(["gear_2", "gear 2"], "gear 2"), ["gear 2"], "the exact name wins over the look-alike");
  assert.deepStrictEqual(names(["Table Top"], "table_top"), ["Table Top"], "letter case and space/underscore do not matter");
  assert.deepStrictEqual(names(["left handle", "right handle"], "handle"), ["left handle", "right handle"], "a word still finds every part that contains it");
  console.log(" ✓ a typed part name finds the part it means (exact, then space/underscore, then “contains”)");

  // --- history: every step is stored, Undo/Redo give exactly what a fresh replay gives, a failing step changes nothing
  const base = { parts: [box(10, 20, 30, "body"), box(4, 4, 4, "knob", [0, 14, 0])] }, pristine = C.cloneModel(base);
  const ops = [{ op: "move", target: { part: "knob" }, y: 5 }, { op: "color", target: { part: "body" }, hex: "#ff0000" }, { op: "scale", factor: 2 }, { op: "rotate", axis: "y", degrees: 30, target: { part: "knob" } }];
  const replay = (k) => C.applyOps(C.cloneModel(pristine), ops.slice(0, k));
  for (const snapBytes of [undefined, 1]) { // 1 byte: only the newest step can stay stored, so Undo has to replay — the answer must be the same
    const h = C.makeHistory(C.cloneModel(pristine), { snapBytes });
    h.apply(ops.slice(0, 2)); h.apply(ops.slice(2)); assert.ok(same(h.model, replay(4)), "after 4 steps");
    // the stored steps never share their numbers with each other or with the opened file (a later in-place change to one would otherwise leak into the others)
    const arrays = [h.base, ...h.snaps.filter(Boolean)].flatMap((m) => m.parts.map((q) => q.pos)); assert.strictEqual(new Set(arrays).size, arrays.length, "every stored step has its own point arrays"); assert.strictEqual(h.model, h.snaps[h.snaps.length - 1], "the model on screen is the newest stored step");
    if (snapBytes === 1) assert.deepStrictEqual(h.snaps.map(Boolean), [false, false, false, true], "with no memory to spare only the newest step stays stored"); else assert.ok(h.snaps.every(Boolean), "normally every step stays stored");
    h.undo(); assert.ok(same(h.model, replay(3)), "undo → 3 steps"); h.undo(2); assert.ok(same(h.model, replay(1)), "undo 2 more → 1 step"); assert.strictEqual(h.ops.length, 1);
    h.redo(); assert.ok(same(h.model, replay(2)), "redo → 2 steps"); h.redo(5); assert.ok(same(h.model, replay(4)), "redo all"); assert.strictEqual(h.undone.length, 0);
    h.undo(9); assert.ok(same(h.model, pristine), "undo everything → the file as opened"); assert.ok(same(h.base, pristine), "the opened file itself is never changed");
    h.redo(2); const before = h.model, n0 = h.ops.length;
    assert.throws(() => h.apply([{ op: "move", target: { part: "body" }, x: 3 }, { op: "color", target: { part: "no such part" }, hex: "#00ff00" }]), /no such part|No part|not found|match/i);
    assert.strictEqual(h.model, before, "a list with a failing step changes nothing — not even its first, valid step"); assert.strictEqual(h.ops.length, n0); assert.strictEqual(h.snaps.length, n0);
    assert.strictEqual(h.undone.length, 2, "and Redo is still there");
    h.apply([ops[3]]); assert.strictEqual(h.undone.length, 0, "a new step clears Redo"); assert.ok(same(h.model, C.applyOps(replay(2), [ops[3]])));
    h.reset(); assert.ok(same(h.model, pristine)); assert.strictEqual(h.snaps.length, 0);
  }
  console.log(" ✓ edit history: Undo/Redo equal a fresh replay (also when memory forces a replay); a failing step changes nothing");

  // --- history groups: applyGroup = one undo step (an AI reply with several edits is undone and redone in one press)
  for (const snapBytes of [undefined, 1]) {
    const h = C.makeHistory(C.cloneModel(pristine), { snapBytes });
    assert.strictEqual(h.lastGroup(), null, "nothing applied yet: no group"); assert.strictEqual(h.groupCount(), 0);
    h.apply([ops[0]]); assert.deepStrictEqual([h.groupCount(), h.lastGroup().size], [1, 1], "a one-op apply is a group of one");
    const after1 = h.model; h.applyGroup(ops.slice(1, 4)); // a reply with 3 edits
    assert.strictEqual(h.groupCount(), 2); assert.strictEqual(h.ops.length, 4, "h.ops stays the flat list of every op");
    const g = h.lastGroup(); assert.strictEqual(g.size, 3); assert.strictEqual(g.after, h.model); assert.ok(same(g.before, replay(1)), "before = the model just before that reply");
    if (snapBytes === 1) assert.ok(!h.snaps[0], "memory ran out: the step before the group is no longer stored (before is a replay)"); else assert.strictEqual(g.before, after1, "while it is stored, before is that exact model object");
    h.undo(); assert.ok(same(h.model, replay(1)), "ONE undo takes back all 3 ops"); assert.strictEqual(h.ops.length, 1); assert.strictEqual(h.groupCount(), 1); assert.strictEqual(h.undone.length, 3);
    h.redo(); assert.ok(same(h.model, replay(4)), "ONE redo puts all 3 back"); assert.strictEqual(h.ops.length, 4); assert.strictEqual(h.undone.length, 0); assert.strictEqual(h.groupCount(), 2);
    h.redo(); assert.ok(same(h.model, replay(4)), "redo with nothing to redo changes nothing");
    h.undo(2); assert.ok(same(h.model, pristine), "undo(2) spans the group of 3 and the group of 1"); assert.strictEqual(h.groupCount(), 0); assert.strictEqual(h.lastGroup(), null);
    h.redo(2); assert.ok(same(h.model, replay(4)), "redo(2) puts both groups back"); assert.deepStrictEqual(h.ops, ops);
    // mixed sizes: [1] [2] [1] — undo(2) takes the last two groups (3 ops), redo(1) returns the older of the two, whole
    h.reset(); assert.strictEqual(h.groupCount(), 0, "reset clears the groups"); assert.strictEqual(h.lastGroup(), null); assert.ok(same(h.model, pristine));
    h.apply([ops[0]]); h.applyGroup(ops.slice(1, 3)); h.apply([ops[3]]); assert.deepStrictEqual(h.groups, [1, 2, 1]);
    h.undo(2); assert.ok(same(h.model, replay(1)), "undo(2) over a group of 1 and a group of 2"); assert.strictEqual(h.ops.length, 1);
    h.redo(); assert.ok(same(h.model, replay(3)), "redo(1) brings back the whole 2-op group, not one op"); assert.strictEqual(h.lastGroup().size, 2);
    h.undo(); h.applyGroup(ops.slice(2, 4)); assert.strictEqual(h.undone.length, 0, "a new apply after undo clears redo"); assert.strictEqual(h.undoneGroups.length, 0);
    h.redo(); assert.strictEqual(h.ops.length, 3, "nothing left to redo"); assert.deepStrictEqual(h.groups, [1, 2]);
    h.undo(); assert.ok(same(h.model, replay(1)), "undo the new 2-op group"); h.reset(); h.undo(); h.redo(); assert.strictEqual(h.ops.length, 0, "undo/redo after reset do nothing");
    h.apply([ops[0]]); assert.throws(() => h.applyGroup([ops[1], { op: "color", target: { part: "no such part" }, hex: "#00ff00" }])); assert.deepStrictEqual(h.groups, [1], "a failing apply adds no group");
    h.applyGroup([]); assert.strictEqual(h.groupCount(), 1, "an empty applyGroup is not a group");
    h.reset(); h.apply(ops.slice(0, 2)); assert.deepStrictEqual(h.groups, [1, 1], "plain apply keeps the old contract: each op its own step"); h.undo(); assert.strictEqual(h.ops.length, 1, "apply with 2 ops is still undone one op at a time");
  }
  console.log(" ✓ edit history groups: applyGroup = one Undo/Redo step; lastGroup/groupCount; reset clears; works with trimmed memory");

  // --- operations made now carry the shape version; saved ones keep whatever they have
  const fresh = [{ op: "add_model", kind: "text", text: "A" }, { op: "split_pieces", target: { part: "text" } }, { op: "move", y: 2 }, { op: "add_model", kind: "stairs", v: 1 }];
  assert.strictEqual(C.stampNew(fresh), fresh); assert.deepStrictEqual(fresh.map((o) => o.v), [C.SHAPE_VERSION, C.SHAPE_VERSION, undefined, 1]);
  assert.strictEqual(C.SHAPE_VERSION, 2); assert.doesNotThrow(() => C.stampNew(null));
  // rounding edges is marked the same way: a step made now carries the method's version, one saved earlier keeps whatever it had (nothing, or an older mark)
  const rounds = C.stampNew([{ op: "round_edges", target: { part: "a" }, radius: 1 }, { op: "round_edges", target: { part: "a" }, radius: 1, v: 1 }, { op: "color", target: { part: "a" }, hex: "#fff" }]);
  assert.deepStrictEqual(rounds.map((o) => o.v), [C.ROUND_VERSION, 1, undefined]); assert.strictEqual(C.ROUND_VERSION, 4);
  console.log(" ✓ new add_model / split_pieces steps are marked with the shape version; other steps and saved marks are left alone");
})();

// Signed in, the app shell (html.sx-on) sets p/label/button/… to 14px; sxText gives 3D Studio's own text sizes back, scoped and stronger.
(function () {
  const S = "html.sx-on:not(#m3sx)";
  const css = `.m3p-mb{height:32px;font:inherit;font-size:12.5px;font-weight:600}
/* .gone{font-size:30px} */
.m3p-bx h3,.m3p-acc>summary{margin:0;font-size:13.5px}
.m3p-x{width:22px;color:red}
#m3Tip{position:fixed;font:12px/1.35 system-ui,sans-serif}
@media (max-width:900px){.m3p-rail{font-size:30px}.m3p-y{color:red}}
:root[data-theme="light"] .m3p-bar{font-size:9px}`;
  assert.deepStrictEqual(C.sxText(css).split("\n"), [
    S + " .m3p-mb{font-size:12.5px;line-height:inherit;}",
    S + " .m3p-acc>summary{font-size:13.5px;}",
    S + " .m3p-bx h3{font-size:13.5px!important;}",
    S + " #m3Tip{font-size:12px;line-height:1.35;}",
    "@media (max-width:900px){" + S + " .m3p-rail{font-size:30px;}}",
    S + '[data-theme="light"] .m3p-bar{font-size:9px;}'], "sizes and line heights only; headings !important; comments and rules without a size skipped; @media kept around its rules; :root joined to the scope");
  assert.strictEqual(C.sxText(""), ""); assert.strictEqual(C.sxText(null), ""); assert.deepStrictEqual(C.sxCheck(css), []);
  console.log(" ✓ sxText: 3D Studio's own text sizes, re-scoped to win over the signed-in app shell's 14px");

  const t = (src) => C.sxText(src).split("\n");
  assert.deepStrictEqual(t('.a::after{content:"}";font-size:12px}.b{content:"{;,";font-size:11px}'), [S + " .a::after{font-size:12px;}", S + " .b{font-size:11px;}"], "a } { ; or , inside a string does not cut the rule");
  assert.deepStrictEqual(t(".a{background:url(x}y.png);font-size:12px}.b{font-size:11px}"), [S + " .a{font-size:12px;}", S + " .b{font-size:11px;}"], "nor inside url(…)");
  assert.deepStrictEqual(t('@import url("x.css");@charset "utf-8";.a{font-size:12px}'), [S + " .a{font-size:12px;}"], "@import and @charset do not swallow the next rule");
  assert.deepStrictEqual(t(".a :is(b,i),.c:where(.d,.e) h3{font-size:12px}"), [S + " .a :is(b,i){font-size:12px;}", S + " .c:where(.d,.e) h3{font-size:12px!important;}"], "commas inside :is()/:where() stay in their selector");
  assert.deepStrictEqual(t(".a{font-size:12px !important;line-height:1.3}"), [S + " .a{font-size:12px!important;line-height:1.3;}"], "!important in the source is kept");
  assert.deepStrictEqual(t(".a{font:600 clamp(11px, 1vw, 13px)/1.4 Inter}.b{font:bold small sans-serif}.c{font:italic 0.8rem x}.d{font:var(--w) calc(10px + 2px)/var(--lh) x}.e{font:revert}"), [
    S + " .a{font-size:clamp(11px, 1vw, 13px);line-height:1.4;}", S + " .b{font-size:small;line-height:normal;}", S + " .c{font-size:0.8rem;line-height:normal;}",
    S + " .d{font-size:calc(10px + 2px);line-height:var(--lh);}", S + " .e{font-size:revert;line-height:revert;}"], "font: shorthand with clamp(), keywords, rem, var() around a calc() size, revert");
  // what cannot be carried over is reported by sxCheck (and the rules after it still come through)
  const bad = '.n{color:red;.m{font-size:9px}}.ok{font-size:12px}.v{font:var(--f)}.s{font:menu}@layer x{.l{font-size:9px}}@keyframes k{to{font-size:9px}}';
  assert.deepStrictEqual(t(bad), [S + " .ok{font-size:12px;}"]);
  const probs = C.sxCheck(bad); assert.strictEqual(probs.length, 5, JSON.stringify(probs));
  [/^nested rule inside \.n /, /^font: var\(--f\) in \.v .*cannot be told/, /^font: menu in \.s /, /^text size inside @layer /, /^text size inside @keyframes /].forEach((re, k) => assert.ok(re.test(probs[k]), probs[k]));
  assert.ok(C.sxCheck(".a{font-size:12px").length && C.sxCheck(".a}").length, "an unfinished or stray brace is reported");
  console.log(" ✓ sxText reads strings, url(), :is() lists, @import, !important and font: shorthands correctly; sxCheck names what it cannot carry over");

  // 3D Studio's own style sheets must stay readable by sxText: if a future edit adds nesting, an unreadable font: shorthand or a size
  // inside @layer, this fails (otherwise that size would silently fall back to the shell's 14px when signed in).
  const fs = require("fs"), path = require("path"), app = path.join(process.env.M3_ROOT ? path.resolve(process.env.M3_ROOT) : path.join(__dirname, ".."), "app");
  const sheets = { "mesh3d.js": /st\.textContent = `([\s\S]*?)`;/, "mesh3d-pro.js": /const CSS = `([\s\S]*?)`;/, "mesh3d-astra.js": /const CSS = `([\s\S]*?)`;/ };
  for (const [file, re] of Object.entries(sheets)) {
    const m = fs.readFileSync(path.join(app, file), "utf8").match(re); assert.ok(m, file + ": its style sheet was found"); assert.ok(!m[1].includes("${"), file + ": the style sheet is plain text");
    assert.deepStrictEqual(C.sxCheck(m[1]), [], file + ": every rule can be carried over"); assert.ok(C.sxText(m[1]).split("\n").length >= 8, file + ": its text sizes come back");
    assert.ok(/textContent\s*\+?=[^;\n]*C\.sxText\(/.test(fs.readFileSync(path.join(app, file), "utf8")), file + " adds sxText's rules to its style sheet");
  }
  console.log(" ✓ 3D Studio's three style sheets are fully readable by sxText, and each one adds its sizes back");
})();
