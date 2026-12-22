// 🧊 3D Studio core: exact maths on plain arrays. Run: node test/mesh3d-core.test.cjs
const assert = require("assert");
const C = require(require("path").join(process.env.M3_ROOT ? require("path").resolve(process.env.M3_ROOT) : require("path").join(__dirname, ".."), "app", "mesh3d-core.js")); // M3_ROOT=<folder holding app/>: check another copy of the file (e.g. downloaded from the live site)
const near = (a, b, tol = 1e-3, msg) => assert.ok(Math.abs(a - b) <= tol, (msg || "") + ` expected ${b} got ${a}`);
const box = (w, h, d, name = "box", at = [0, 0, 0]) => { const g = C.boxGeom(w, h, d); for (let i = 0; i < g.pos.length; i += 3) { g.pos[i] += at[0]; g.pos[i + 1] += at[1]; g.pos[i + 2] += at[2]; } return C.newPart(name, g.pos, g.idx); };
const size = (m, part) => C.modelBox(m, part ? C.resolveTarget(m, { part }).parts : undefined).size;
let n = 0; const t = (name, fn) => { fn(); n++; console.log(" ✓", name); };

t("simplify: a dense surface is lightened to the target, keeps its size and stays a valid surface; a light one is returned as it is; the input is not changed", () => {
  const g = C.sphereGeom(10, 300); const tris = g.idx.length / 3; assert.ok(tris > 170000, "heavy fixture: " + tris);
  const copy = { pos: Float32Array.from(g.pos), idx: Uint32Array.from(g.idx) };
  const r = C.simplify({ pos: g.pos, idx: g.idx }, 50000);
  const rt = r.idx.length / 3; assert.ok(rt <= 50000 && rt >= 30000, "triangles " + rt);
  assert.deepStrictEqual(Array.from(g.pos.slice(0, 300)), Array.from(copy.pos.slice(0, 300))); assert.strictEqual(g.idx.length, copy.idx.length);
  const nv = r.pos.length / 3; assert.ok(r.idx.every((i) => i >= 0 && i < nv), "indices in range");
  for (let t = 0; t < r.idx.length; t += 3) { const a = r.idx[t], b = r.idx[t + 1], c = r.idx[t + 2]; assert.ok(a !== b && b !== c && a !== c, "no collapsed triangle"); }
  const m = { parts: [C.newPart("ball", r.pos, r.idx)] }; for (const v of size(m)) near(v, 20, 0.6, "keeps its size");
  let rad = 0; for (let i = 0; i < nv; i++) rad = Math.max(rad, Math.hypot(r.pos[3 * i], r.pos[3 * i + 1], r.pos[3 * i + 2])); near(rad, 10, 0.5, "still a ball of radius 10");
  const small = C.boxGeom(5, 5, 5); assert.strictEqual(C.simplify(small, 50000), small, "a light surface is returned as it is");
});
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
// ---- character / turnaround sheets: one picture with several views → recognise, split, tell the views apart (synthetic pictures; no files)
{
  const mkImg = (w, h, bg, grad) => { const data = new Uint8ClampedArray(w * h * 4); for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) { const i = (y * w + x) * 4, g = grad ? Math.round(grad * (x / w - 0.5) * 2) : 0; data[i] = bg[0] + g; data[i + 1] = bg[1] + g; data[i + 2] = bg[2] + g; data[i + 3] = 255; } return { w, h, data }; };
  const paint = (img, inside, col, x0, y0, x1, y1) => { for (let y = y0; y < y1; y++) for (let x = x0; x < x1; x++) if (inside(x, y)) { const i = (y * img.w + x) * 4; img.data[i] = col[0]; img.data[i + 1] = col[1]; img.data[i + 2] = col[2]; } };
  const ell = (cx, cy, rx, ry) => (x, y) => ((x + 0.5 - cx) / rx) ** 2 + ((y + 0.5 - cy) / ry) ** 2 <= 1;
  const any = (...fs) => (x, y) => fs.some((f) => f(x, y));
  // shapes drawn inside a box (bx,by,bw,bh): "front" = symmetric egg, "side" = egg with a nose to the right and a flat back, "three" = a mildly lopsided egg, "top" = wide oval
  const shapes = {
    front: (bx, by) => ({ f: ell(bx + 45, by + 60, 45, 60), box: [bx, by, 90, 120] }),
    three: (bx, by) => ({ f: any(ell(bx + 42, by + 60, 40, 60), ell(bx + 68, by + 72, 20, 22)), box: [bx + 2, by, 86, 120] }),
    side: (bx, by) => ({ f: any(ell(bx + 30, by + 60, 30, 60), ell(bx + 66, by + 80, 22, 18)), box: [bx, by, 88, 120] }),
    sideR: (bx, by) => { const s = shapes.side(bx, by); return { f: (x, y) => s.f(2 * bx + 87 - x, y), box: s.box }; },
    top: (bx, by) => ({ f: ell(bx + 50, by + 40, 50, 40), box: [bx, by, 100, 80] }),
  };
  const sheetOf = (w, h, bg, layout, col = [40, 40, 44], grad = 0) => { // layout = [[name, x, y], ...]
    const img = mkImg(w, h, bg, grad), want = [];
    for (const [nm, x, y] of layout) { const s = shapes[nm](x, y); paint(img, s.f, col, x - 3, y - 3, x + 110, y + 130); want.push(s.box); }
    return { img, want };
  };
  const boxOk = (p, b, tol = 2) => Math.abs(p.x - b[0]) <= tol && Math.abs(p.y - b[1]) <= tol && Math.abs(p.w - b[2]) <= tol && Math.abs(p.h - b[3]) <= tol;
  const rowLayout = [["front", 20, 40], ["three", 150, 40], ["side", 280, 40], ["front", 410, 40], ["sideR", 540, 40], ["top", 670, 40]];
  const checkRow = (bg, grad) => {
    const { img, want } = sheetOf(800, 200, bg, rowLayout, [40, 40, 44], grad), r = C.splitSheet(img);
    assert.ok(r, "recognised as a sheet"); assert.strictEqual(r.pieces.length, 6); assert.strictEqual(r.rows, 1); assert.strictEqual(r.cols, 6);
    r.pieces.forEach((p, i) => { assert.ok(boxOk(p, want[i]), `piece ${i} box ${[p.x, p.y, p.w, p.h]} vs ${want[i]}`); assert.strictEqual(p.alpha.length, p.w * p.h); assert.ok(p.area > 0 && p.area <= p.w * p.h); });
    return r;
  };

  t("a 1×6 row sheet on light grey is recognised and split into six boxes in reading order", () => {
    const r = checkRow([214, 216, 221]); assert.ok(r.bg.every((v, k) => Math.abs(v - [214, 216, 221][k]) <= 2), "background found " + r.bg);
    assert.ok(r.pieces[0].alpha[Math.floor(r.pieces[0].h / 2) * r.pieces[0].w + (r.pieces[0].w >> 1)] === 255 && r.pieces[0].alpha[0] === 0, "alpha is 255 on the object, 0 at the box corner");
  });
  t("a studio shot with a vignette and a lit floor (not one flat or tilted colour) is still split: three tall figures, feet and all, none cut off by the floor", () => {
    const w = 672, h = 378, img = mkImg(w, h, [100, 100, 98], 0); let seed = 7; const rnd = () => ((seed = (seed * 1103515245 + 12345) & 0x7fffffff) / 0x7fffffff - 0.5) * 4;
    for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) {
      const i = (y * w + x) * 4, dx = (x / w - 0.5) * 2, vig = 28 * (1 - Math.min(1, Math.hypot(dx, (y / h - 0.35) * 1.4))), floor = 70 * Math.max(0, Math.min(1, (y / h - 0.62) / 0.3));
      const v = 88 + vig + floor; img.data[i] = v + rnd(); img.data[i + 1] = v + rnd(); img.data[i + 2] = v + 3 + rnd(); img.data[i + 3] = 255;
    }
    const figs = [[94, 15], [301, 15], [483, 15]], want = [];
    for (const [bx, by] of figs) { const f = any(ell(bx + 48, by + 40, 40, 36), ell(bx + 48, by + 190, 46, 150)); paint(img, f, [205, 160, 150], bx - 2, by - 2, bx + 100, by + 345); want.push([bx + 2, by + 4, 92, 336]); }
    const r = C.splitSheet(img);
    assert.ok(r, "recognised as a sheet"); assert.strictEqual(r.pieces.length, 3);
    r.pieces.forEach((p, i) => { assert.ok(p.y + p.h >= 15 + 330, `figure ${i} reaches its feet: bottom at ${p.y + p.h}`); assert.ok(p.w >= 80 && p.w <= 110, `figure ${i} width ${p.w}`); });
  });
  t("a busy border (a real photo, not a studio sheet) is still refused by the smooth-background fallback", () => {
    const w = 300, h = 200, img = mkImg(w, h, [120, 120, 120], 0); let seed = 3; for (let i = 0; i < w * h; i++) { seed = (seed * 1103515245 + 12345) & 0x7fffffff; const v = (seed % 200) + 20; img.data[i * 4] = v; img.data[i * 4 + 1] = 255 - v; img.data[i * 4 + 2] = (v * 7) % 255; }
    assert.strictEqual(C.splitSheet(img), null);
  });
  t("guessViews: the symmetric egg is the front, the lopsided straight one the side, the odd wide oval the top; back/left are mirrors", () => {
    const r = C.splitSheet(sheetOf(800, 200, [214, 216, 221], rowLayout).img), g = C.guessViews(r.pieces);
    assert.strictEqual(g.length, 6); g.forEach((x) => assert.ok(["front", "back", "left", "right", "top", "bottom", "angle"].includes(x.view) && x.confidence >= 0 && x.confidence <= 1));
    assert.strictEqual(g[0].view, "front"); assert.strictEqual(g[3].view, "back"); assert.strictEqual(g[3].mirrorOf, 0);
    assert.strictEqual(g[1].view, "angle", "a 3/4 view is not usable as a straight-on silhouette");
    assert.ok(g[2].view === "right" || g[2].view === "left"); assert.ok(g[4].view === "right" || g[4].view === "left"); assert.strictEqual(g[4].mirrorOf, 2);
    assert.strictEqual(g[5].view, "top");
    assert.deepStrictEqual(C.hullViews(r.pieces, g), { front: 0, side: g.hull.side, top: 5 }); assert.ok([2, 4].includes(g.hull.side), "the side is one of the two straight sides");
    assert.deepStrictEqual(g.hull, { front: 0, side: g.hull.side, top: 5 });
  });
  t("a 2×3 grid on white and a coloured background both split in reading order", () => {
    const grid = [["front", 20, 20], ["three", 150, 20], ["side", 280, 20], ["front", 20, 190], ["side", 150, 190], ["top", 280, 190]];
    for (const bg of [[255, 255, 255], [30, 120, 110]]) {
      const { img, want } = sheetOf(420, 340, bg, grid, bg[0] > 200 ? [30, 30, 35] : [240, 220, 120]), r = C.splitSheet(img);
      assert.ok(r, "sheet found on " + bg); assert.strictEqual(r.pieces.length, 6); assert.strictEqual(r.rows, 2); assert.strictEqual(r.cols, 3);
      r.pieces.forEach((p, i) => assert.ok(boxOk(p, want[i]), `grid piece ${i} ${[p.x, p.y, p.w, p.h]} vs ${want[i]}`));
    }
  });
  t("two rows with different counts (3 + 2) still work; and a gradient studio background", () => {
    const { img, want } = sheetOf(420, 340, [225, 225, 228], [["front", 20, 20], ["side", 150, 20], ["top", 280, 20], ["front", 60, 190], ["side", 230, 190]]), r = C.splitSheet(img);
    assert.strictEqual(r.pieces.length, 5); assert.strictEqual(r.rows, 2); assert.strictEqual(r.cols, 3); r.pieces.forEach((p, i) => assert.ok(boxOk(p, want[i])));
    const gr = checkRow([200, 205, 210], 36); assert.strictEqual(gr.pieces.length, 6);
  });
  t("tiny extras (a text-like strip, a logo dot, a shadow smudge) are ignored; they are not counted as views", () => {
    const { img, want } = sheetOf(800, 240, [214, 216, 221], rowLayout);
    for (let k = 0; k < 40; k++) paint(img, () => true, [60, 60, 60], 40 + k * 9, 190 + (k % 3), 40 + k * 9 + 5, 190 + (k % 3) + 6); // "text"
    paint(img, ell(770, 20, 6, 6), [60, 60, 60], 760, 10, 780, 30);
    const r = C.splitSheet(img); assert.ok(r); assert.strictEqual(r.pieces.length, 6); r.pieces.forEach((p, i) => assert.ok(boxOk(p, want[i])));
  });
  t("one object alone is not a sheet; neither is one object with small detached bits and a shadow", () => {
    const one = mkImg(300, 300, [214, 216, 221]); paint(one, ell(150, 150, 90, 110), [40, 40, 44], 40, 30, 260, 270);
    assert.strictEqual(C.splitSheet(one), null);
    paint(one, ell(150, 285, 60, 6), [190, 192, 198], 80, 275, 220, 295); for (let k = 0; k < 5; k++) paint(one, () => true, [50, 50, 50], 8 + k * 12, 8, 14 + k * 12, 16);
    assert.strictEqual(C.splitSheet(one), null);
    assert.strictEqual(C.splitSheet({ w: 5, h: 5, data: new Uint8ClampedArray(100) }), null); assert.strictEqual(C.splitSheet(null), null);
  });
  t("a busy, noisy background (a real photo) is refused", () => {
    let seed = 12345; const rnd = () => { seed = (seed * 1664525 + 1013904223) >>> 0; return seed / 4294967296; };
    const img = mkImg(400, 250, [128, 128, 128]); for (let i = 0; i < img.w * img.h; i++) { const k = i * 4; img.data[k] = rnd() * 255; img.data[k + 1] = rnd() * 255; img.data[k + 2] = rnd() * 255; }
    paint(img, ell(100, 125, 50, 70), [10, 10, 10], 40, 40, 160, 210); paint(img, ell(300, 125, 50, 70), [10, 10, 10], 240, 40, 360, 210);
    assert.strictEqual(C.splitSheet(img), null);
    const soft = mkImg(400, 250, [128, 128, 128]); for (let y = 0; y < 250; y++) for (let x = 0; x < 400; x++) { const k = (y * 400 + x) * 4, v = 128 + 90 * Math.sin(x / 9) * Math.cos(y / 7); soft.data[k] = soft.data[k + 1] = soft.data[k + 2] = v; }
    assert.strictEqual(C.splitSheet(soft), null, "a wavy photo-like border is not a studio background");
  });
  t("two touching-but-separate objects with a 3 px gap are two pieces", () => {
    const img = mkImg(300, 200, [214, 216, 221]); paint(img, () => true, [40, 40, 44], 40, 50, 148, 150); paint(img, () => true, [40, 40, 44], 151, 50, 260, 150);
    const r = C.splitSheet(img); assert.ok(r); assert.strictEqual(r.pieces.length, 2);
    assert.ok(boxOk(r.pieces[0], [40, 50, 108, 100]) && boxOk(r.pieces[1], [151, 50, 109, 100]), JSON.stringify(r.pieces.map((p) => [p.x, p.y, p.w, p.h])));
  });
  t("one object with an internal reflection gap (a clear visor) stays one piece and the gap counts as object", () => {
    const img = mkImg(400, 200, [214, 216, 221]); paint(img, ell(110, 100, 70, 80), [40, 40, 44], 30, 10, 190, 190); paint(img, ell(300, 100, 70, 80), [40, 40, 44], 220, 10, 380, 190);
    paint(img, (x, y) => x > 70 && x < 150 && y > 70 && y < 78, [214, 216, 221], 60, 60, 160, 90); // a thin bg-coloured stripe inside the first object
    paint(img, (x, y) => x > 60 && x < 160 && y > 120 && y < 130 && x % 7 !== 0, [214, 216, 221], 60, 110, 160, 140); // a broken gap with leaks of 1 px
    const r = C.splitSheet(img); assert.ok(r); assert.strictEqual(r.pieces.length, 2);
    const p = r.pieces[0]; assert.strictEqual(p.alpha[(75 - p.y) * p.w + (110 - p.x)], 255, "the stripe is filled in");
    assert.ok(r.pieces[0].area > 0.85 * Math.PI * 70 * 80, "area counts the filled gap");
  });
  t("sheets work on plain Arrays and Uint8Arrays too, and the pieces' alpha is a Uint8Array", () => {
    const { img } = sheetOf(800, 200, [214, 216, 221], rowLayout);
    for (const data of [Array.from(img.data), new Uint8Array(img.data)]) { const r = C.splitSheet({ w: img.w, h: img.h, data }); assert.strictEqual(r.pieces.length, 6); assert.ok(r.pieces[0].alpha instanceof Uint8Array); }
  });
  t("a big 1344×756 sheet is split and its views guessed in under 150 ms (boxes stay in the original pixels)", () => {
    const lay = [["front", 30, 300], ["three", 250, 300], ["side", 470, 300], ["front", 690, 300], ["sideR", 910, 300], ["top", 1130, 300]];
    const img = mkImg(1344, 756, [212, 215, 220]), want = []; const big = (nm, x, y) => { const s = shapes[nm](0, 0); paint(img, (X, Y) => s.f((X - x) / 1.8, (Y - y) / 1.8), [40, 40, 44], x - 5, y - 5, x + 200, y + 230); want.push([x + s.box[0] * 1.8, y + s.box[1] * 1.8, s.box[2] * 1.8, s.box[3] * 1.8]); };
    lay.forEach(([nm, x, y]) => big(nm, x, y - 100));
    const times = []; let r, g; for (let k = 0; k < 4; k++) { const t0 = process.hrtime.bigint(); r = C.splitSheet(img); g = C.guessViews(r.pieces); times.push(Number(process.hrtime.bigint() - t0) / 1e6); }
    assert.strictEqual(r.pieces.length, 6); r.pieces.forEach((p, i) => assert.ok(boxOk(p, want[i], 3), `big piece ${i} ${[p.x, p.y, p.w, p.h]} vs ${want[i]}`));
    assert.strictEqual(g[0].view, "front"); assert.strictEqual(g.hull.front, 0); assert.strictEqual(g.hull.top, 5);
    assert.ok(Math.min(...times) < 150, "took " + times.map((x) => x.toFixed(0)) + " ms");
  });
  t("hullViews prefers fewer views to a wrong one: a side view of the wrong height or only 3/4 views give no side", () => {
    const r = C.splitSheet(sheetOf(800, 200, [214, 216, 221], [["front", 20, 40], ["three", 150, 40], ["three", 280, 40]]).img), g = C.guessViews(r.pieces);
    assert.deepStrictEqual(g.hull, { front: 0, side: null, top: null });
    assert.deepStrictEqual(C.hullViews([], []), { front: null, side: null, top: null });
    const fake = (w, h) => ({ w, h, alpha: new Uint8Array(w * h).fill(255), area: w * h });
    assert.strictEqual(C.hullViews([fake(90, 120), fake(86, 200)], [{ view: "front", confidence: 0.9 }, { view: "right", confidence: 0.9 }]).side, null, "a side that is far taller than the front is dropped");
  });
}


// ---- Taubin smoothing and the carve's skin
{
  const vertexNormalDev = (g, centre) => { // mean angle (degrees) between each vertex's face-normal average and the true radial direction of a sphere
    const nrm = new Float64Array(g.pos.length);
    for (let t = 0; t < g.idx.length; t += 3) { const a = g.idx[t] * 3, b = g.idx[t + 1] * 3, c = g.idx[t + 2] * 3, ux = g.pos[b] - g.pos[a], uy = g.pos[b + 1] - g.pos[a + 1], uz = g.pos[b + 2] - g.pos[a + 2], vx = g.pos[c] - g.pos[a], vy = g.pos[c + 1] - g.pos[a + 1], vz = g.pos[c + 2] - g.pos[a + 2], n = [uy * vz - uz * vy, uz * vx - ux * vz, ux * vy - uy * vx]; for (const i of [a, b, c]) { nrm[i] += n[0]; nrm[i + 1] += n[1]; nrm[i + 2] += n[2]; } }
    let sum = 0, cnt = 0; for (let i = 0; i < g.pos.length; i += 3) { const nl = Math.hypot(nrm[i], nrm[i + 1], nrm[i + 2]); const r = [g.pos[i] - centre, g.pos[i + 1] - centre, g.pos[i + 2] - centre], rl = Math.hypot(...r); if (!nl || !rl) continue; sum += Math.acos(Math.min(1, Math.abs(nrm[i] * r[0] + nrm[i + 1] * r[1] + nrm[i + 2] * r[2]) / (nl * rl))); cnt++; } return sum / cnt * 180 / Math.PI; };
  const volume = (g) => { let v = 0; for (let t = 0; t < g.idx.length; t += 3) { const a = g.idx[t] * 3, b = g.idx[t + 1] * 3, c = g.idx[t + 2] * 3; v += (g.pos[a] * (g.pos[b + 1] * g.pos[c + 2] - g.pos[b + 2] * g.pos[c + 1]) - g.pos[a + 1] * (g.pos[b] * g.pos[c + 2] - g.pos[b + 2] * g.pos[c]) + g.pos[a + 2] * (g.pos[b] * g.pos[c + 1] - g.pos[b + 1] * g.pos[c])) / 6; } return Math.abs(v); };
  // the raw staircase: the boundary faces between filled and empty voxels of a sphere (shared corner points), two triangles per face
  const sphere = () => { const N = 40, c = N / 2, R = 15, inside = (x, y, z) => x >= 0 && y >= 0 && z >= 0 && x < N && y < N && z < N && (x + .5 - c) ** 2 + (y + .5 - c) ** 2 + (z + .5 - c) ** 2 <= R * R;
    const ids = new Map(), pos = [], idx = [], vid = (x, y, z) => { const k = x + 100 * (y + 100 * z); if (!ids.has(k)) { ids.set(k, pos.length / 3); pos.push(x, y, z); } return ids.get(k); };
    const face = (a, b, cc, d, flip) => { const A = vid(...a), B = vid(...b), Cc = vid(...cc), D = vid(...d); if (flip) idx.push(A, Cc, B, A, D, Cc); else idx.push(A, B, Cc, A, Cc, D); };
    for (let z = 0; z < N; z++) for (let y = 0; y < N; y++) for (let x = 0; x < N; x++) { if (!inside(x, y, z)) continue;
      if (!inside(x + 1, y, z)) face([x + 1, y, z], [x + 1, y + 1, z], [x + 1, y + 1, z + 1], [x + 1, y, z + 1], false); if (!inside(x - 1, y, z)) face([x, y, z], [x, y + 1, z], [x, y + 1, z + 1], [x, y, z + 1], true);
      if (!inside(x, y + 1, z)) face([x, y + 1, z], [x + 1, y + 1, z], [x + 1, y + 1, z + 1], [x, y + 1, z + 1], true); if (!inside(x, y - 1, z)) face([x, y, z], [x + 1, y, z], [x + 1, y, z + 1], [x, y, z + 1], false);
      if (!inside(x, y, z + 1)) face([x, y, z + 1], [x + 1, y, z + 1], [x + 1, y + 1, z + 1], [x, y + 1, z + 1], false); if (!inside(x, y, z - 1)) face([x, y, z], [x + 1, y, z], [x + 1, y + 1, z], [x, y + 1, z], true); }
    return { g: { pos: new Float32Array(pos), idx: new Uint32Array(idx) }, c }; };
  t("taubin: a voxelised sphere's staircase surface — its normals get at least twice as close to the true sphere's, and its volume stays within 2%", () => {
    const { g, c } = sphere(), v0 = volume(g), d0 = vertexNormalDev(g, c); C.taubin(g); const d1 = vertexNormalDev(g, c), v1 = volume(g);
    assert.ok(d1 <= d0 / 2, `normal deviation ${d0.toFixed(2)}° → ${d1.toFixed(2)}° (must at least halve)`); assert.ok(Math.abs(v1 / v0 - 1) < 0.02, "volume " + v0.toFixed(0) + " → " + v1.toFixed(0));
    const g2 = sphere().g; C.taubin(g2, 0); assert.ok(Math.abs(vertexNormalDev(g2, c) - d0) < 1e-6, "0 rounds changes nothing");
  });
  t("the carve's skin is closed (no open edges) even where the object touches the edge of its box, and sub-voxel accurate: an ellipse silhouette gives an ellipse", () => {
    const W = 120, H = 160, a = new Uint8Array(W * H); for (let y = 0; y < H; y++) for (let x = 0; x < W; x++) a[y * W + x] = ((x + .5 - W / 2) / (W / 2)) ** 2 + ((y + .5 - H / 2) / (H / 2)) ** 2 <= 1 ? 255 : 0;
    const m = C.visualHull([{ view: "front", w: W, h: H, alpha: a }, { view: "left", w: W, h: H, alpha: a }], { x: 60, y: 80, z: 60 }, 64), p = m.parts[0], edges = new Map();
    for (let tt = 0; tt < p.idx.length; tt += 3) for (let k = 0; k < 3; k++) { const e = p.idx[tt + k], f = p.idx[tt + (k + 1) % 3], key = Math.min(e, f) * 1e6 + Math.max(e, f); edges.set(key, (edges.get(key) || 0) + 1); }
    assert.strictEqual([...edges.values()].filter((v) => v !== 2).length, 0, "every edge belongs to exactly two triangles");
    const b = C.modelBox(m); near(b.size[0], 60, 1.2); near(b.size[1], 80, 1.2); near(b.size[2], 60, 1.2);
  });
}

{
  const dihedral = (p) => { const nt = p.idx.length / 3, N = new Float64Array(nt * 3), edge = new Map(); let sum = 0, cnt = 0;
    for (let t = 0; t < nt; t++) { const a = p.idx[3 * t] * 3, b = p.idx[3 * t + 1] * 3, c = p.idx[3 * t + 2] * 3, ux = p.pos[b] - p.pos[a], uy = p.pos[b + 1] - p.pos[a + 1], uz = p.pos[b + 2] - p.pos[a + 2], vx = p.pos[c] - p.pos[a], vy = p.pos[c + 1] - p.pos[a + 1], vz = p.pos[c + 2] - p.pos[a + 2], nx = uy * vz - uz * vy, ny = uz * vx - ux * vz, nz = ux * vy - uy * vx, l = Math.hypot(nx, ny, nz) || 1; N[3 * t] = nx / l; N[3 * t + 1] = ny / l; N[3 * t + 2] = nz / l; }
    for (let t = 0; t < nt; t++) for (let k = 0; k < 3; k++) { const a = p.idx[3 * t + k], b = p.idx[3 * t + (k + 1) % 3], key = Math.min(a, b) * 1e6 + Math.max(a, b); if (edge.has(key)) { const o = edge.get(key); sum += Math.acos(Math.min(1, Math.max(-1, N[3 * t] * N[3 * o] + N[3 * t + 1] * N[3 * o + 1] + N[3 * t + 2] * N[3 * o + 2]))); cnt++; } else edge.set(key, t); } return sum / cnt * 180 / Math.PI; };
  t("a noisy silhouette edge (±2 px jitter, like JPEG noise) is ironed out before carving: the carve is clearly smoother than from the raw mask, and keeps the outline", () => {
    const W = 200, H = 280, a = new Uint8Array(W * H); let seed = 7; const rnd = () => (seed = (seed * 1664525 + 1013904223) >>> 0) / 4294967296, jit = Array.from({ length: 720 }, () => (rnd() * 2 - 1) * 2);
    for (let y = 0; y < H; y++) for (let x = 0; x < W; x++) { const dx = (x + .5 - W / 2) / (W / 2 - 3), dy = (y + .5 - H / 2) / (H / 2 - 3), r = Math.hypot(dx, dy), ang = Math.floor((Math.atan2(dy, dx) + Math.PI) / (2 * Math.PI) * 720) % 720; a[y * W + x] = r <= 1 + jit[ang] / 100 ? 255 : 0; }
    const mk = (soft) => C.visualHull([{ view: "front", w: W, h: H, alpha: a, soft }, { view: "left", w: W, h: H, alpha: a, soft }], { x: 70, y: 100, z: 70 }, 96).parts[0];
    const rawD = dihedral(mk(false)), softD = dihedral(mk(undefined));
    assert.ok(softD < rawD * 0.75, `mean angle between neighbouring faces ${rawD.toFixed(2)}° (raw mask) → ${softD.toFixed(2)}° (smoothed mask) must drop clearly`);
    const sb = C.modelBox({ parts: [mk(undefined)] }), rb = C.modelBox({ parts: [mk(false)] }); for (let k = 0; k < 3; k++) near(sb.size[k], rb.size[k], 2, "size axis " + k);
  });
}

{
  const vol = (m) => { const g = m.parts[0]; let v = 0; for (let t = 0; t < g.idx.length; t += 3) { const a = g.idx[t] * 3, b = g.idx[t + 1] * 3, c = g.idx[t + 2] * 3; v += (g.pos[a] * (g.pos[b + 1] * g.pos[c + 2] - g.pos[b + 2] * g.pos[c + 1]) - g.pos[a + 1] * (g.pos[b] * g.pos[c + 2] - g.pos[b + 2] * g.pos[c]) + g.pos[a + 2] * (g.pos[b] * g.pos[c + 1] - g.pos[b + 1] * g.pos[c])) / 6; } return Math.abs(v); };
  const mask = (w, h, inside) => { const a = new Uint8Array(w * h); for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) a[y * w + x] = inside((x + .5) / w * 2 - 1, (y + .5) / h * 2 - 1) ? 255 : 0; return { w, h, alpha: a }; };
  const circle = mask(200, 200, (x, y) => x * x + y * y <= 1), square = mask(200, 200, () => true), wide = mask(283, 200, () => true);
  const set = (m) => ["front", "left", "top"].map((view) => ({ view, ...m }));
  // silhouette of the carved model seen from 45°, compared with the 45° picture (same height, mirror-tolerant): the number the section fit also maximises
  const sil45 = (m, ang) => { const g = m.parts[0], W = 100, H = 100; let best = 0; for (const A of [Math.PI / 4, -Math.PI / 4]) { const c = Math.cos(A), sn = Math.sin(A), grid = new Uint8Array(W * H); let hmax = 0, ymax = 0; for (let i = 0; i < g.pos.length; i += 3) { hmax = Math.max(hmax, Math.abs(g.pos[i] * c - g.pos[i + 2] * sn)); ymax = Math.max(ymax, g.pos[i + 1]); }
    const half = Math.max(hmax, ang.w / ang.h * ymax / 2) * 1.05;
    for (let t = 0; t < g.idx.length; t += 3) { const P = [0, 1, 2].map((k) => { const i = g.idx[t + k] * 3; return [((g.pos[i] * c - g.pos[i + 2] * sn) + half) / (2 * half) * W, (1 - g.pos[i + 1] / ymax) * H]; }); const x0 = Math.max(0, Math.floor(Math.min(...P.map((q) => q[0])))), x1 = Math.min(W - 1, Math.ceil(Math.max(...P.map((q) => q[0])))), y0 = Math.max(0, Math.floor(Math.min(...P.map((q) => q[1])))), y1 = Math.min(H - 1, Math.ceil(Math.max(...P.map((q) => q[1]))));
      for (let y = y0; y <= y1; y++) for (let x = x0; x <= x1; x++) { const [a, b, cc] = P, d = (b[1] - cc[1]) * (a[0] - cc[0]) + (cc[0] - b[0]) * (a[1] - cc[1]); if (Math.abs(d) < 1e-9) continue; const l1 = ((b[1] - cc[1]) * (x + .5 - cc[0]) + (cc[0] - b[0]) * (y + .5 - cc[1])) / d, l2 = ((cc[1] - a[1]) * (x + .5 - cc[0]) + (a[0] - cc[0]) * (y + .5 - cc[1])) / d; if (l1 >= -.001 && l2 >= -.001 && 1 - l1 - l2 >= -.001) grid[y * W + x] = 1; } }
    let I = 0, U = 0; for (let y = 0; y < H; y++) for (let x = 0; x < W; x++) { const hh = (x + .5) / W * 2 - 1, px = Math.floor((hh * half) / (ang.w / ang.h * ymax / 2) * 0.5 * ang.w + ang.w / 2), py = Math.floor((y + .5) / H * ang.h), on = px >= 0 && px < ang.w && py >= 0 && py < ang.h && ang.alpha[py * ang.w + px] > 127; if (on && grid[y * W + x]) I++; if (on || grid[y * W + x]) U++; } best = Math.max(best, I / U); } return best; };
  t("round sections: a SPHERE sheet (front, side, top and a 45° view all circles) carves a sphere — volume within 6% and the 45° outline matches; the plain three-view carve does not", () => {
    const r = 20, size = { x: 2 * r, y: 2 * r, z: 2 * r }, V = 4 / 3 * Math.PI * r ** 3;
    const fit = C.fitSection(set(circle), size, [circle]); assert.ok(fit.n <= 2.5, "the 45° circle asks for round sections, n = " + fit.n);
    const plain = C.visualHull(set(circle), size, 96), round = C.visualHull(set(circle), size, 96, { section: fit.n });
    assert.ok(vol(plain) > V * 1.06, "the plain carve is too full: " + (vol(plain) / V).toFixed(2) + "×"); assert.ok(Math.abs(vol(round) / V - 1) < 0.06, "round carve volume " + (vol(round) / V).toFixed(3) + "× the sphere");
    assert.ok(sil45(round, circle) >= 0.95, "45° outline overlap " + sil45(round, circle).toFixed(3)); assert.ok(sil45(plain, circle) < sil45(round, circle));
  });
  t("round sections: a BOX sheet (squares, and a 45° view √2 wider) stays a box — fitted n ≥ 6, volume within 6%", () => {
    const a = 30, size = { x: a, y: a, z: a }, V = a ** 3, fit = C.fitSection(set(square), size, [wide]); assert.ok(fit.n >= 6, "n = " + fit.n + " " + JSON.stringify(fit.scores));
    const m = C.visualHull(set(square), size, 96, { section: fit.n }); assert.ok(Math.abs(vol(m) / V - 1) < 0.06, "box volume " + (vol(m) / V).toFixed(3) + "×");
    assert.strictEqual(C.fitSection(set(square), size, []).n, 2.5, "no angled picture: n = 2.5");
  });
}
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
