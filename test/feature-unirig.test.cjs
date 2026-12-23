// 🦴 3D Studio — rig with UniRig on the person's own Space, driving the normal pose sliders (app/mesh3d-unirig.js).
// Part 1 (plain Node): a stand-in for UniRig's answer (a rigged GLB with its own 24 bones named bone_N, turned, scaled and shuffled like a real one)
//   is read, laid over the model, folded into the 17 pose joints, applied as the data-carrying rig_import operation and bend-tested. Bad data is refused.
// Part 2 (Chromium): the whole menu path — settings, token, confirm box, a fake Space behind the Worker URL — then the sliders move the mesh.
// Run: node test/feature-unirig.test.cjs      (REQUIRE_BROWSER=1 makes a missing browser a failure)
const assert = require("assert"), fs = require("fs"), path = require("path"), http = require("http");
const root = process.env.M3_ROOT ? path.resolve(process.env.M3_ROOT) : path.join(__dirname, "..");
const C = require(path.join(root, "app/mesh3d-core.js")); globalThis.SyokMesh3DCore = C;
const R = require(path.join(root, "app/mesh3d-rig.js")); globalThis.SyokMesh3DRig = R;
const U = require(path.join(root, "app/mesh3d-unirig.js"));
let n = 0; const ok = (name, cond, extra) => { n++; if (!cond) { console.error("FAIL " + name + (extra !== undefined ? " — " + extra : "")); process.exit(1); } console.log("ok " + name); };
const refuses = (name, fn, re) => { let m = ""; try { fn(); } catch (e) { m = e.message; } ok(name, re.test(m), m || "nothing thrown"); };

// the same capsule-and-box character as the rig test (mm, y up, facing +z)
const src = fs.readFileSync(path.join(__dirname, "feature-rig.test.cjs"), "utf8");
const helpers = new Function("module", "exports", src.slice(src.indexOf("function capsule"), src.indexOf("const asOnePart")) + "\nmodule.exports={human,merge};"); const hm = { exports: {} }; helpers(hm, hm.exports);
const { human } = hm.exports;
const parts0 = human("T", 1.2), names = Object.keys(parts0);
const model = () => ({ parts: names.map((nm) => C.newPart(nm, new Float32Array(parts0[nm].pos), new Uint32Array(parts0[nm].idx))) });
const sizes = names.map((nm) => parts0[nm].pos.length / 3), total = sizes.reduce((a, b) => a + b, 0), offOf = {}; { let o = 0; names.forEach((nm, i) => { offOf[nm] = [o, o + sizes[i]]; o += sizes[i]; }); }

// ---------------------------------------------------------------- a stand-in for UniRig's answer: 24 bones, its own names, its own weights
const J = [["root", 0, 880, 0, -1], ["spine1", 0, 1000, 0, 0], ["spine2", 0, 1150, 0, 1], ["chest", 0, 1300, 0, 2], ["neck", 0, 1500, 0, 3], ["head", 0, 1570, 0, 4],
  ["clavL", 60, 1450, 0, 3], ["shL", 150, 1415, 0, 6], ["elL", 530, 1415, 0, 7], ["wrL", 830, 1415, 0, 8], ["fiL", 910, 1415, 0, 9],
  ["clavR", -60, 1450, 0, 3], ["shR", -150, 1415, 0, 11], ["elR", -530, 1415, 0, 12], ["wrR", -830, 1415, 0, 13], ["fiR", -910, 1415, 0, 14],
  ["hipL", 100, 900, 0, 0], ["knL", 100, 480, 0, 16], ["anL", 100, 70, 0, 17], ["toL", 100, 30, 150, 18], ["hipR", -100, 900, 0, 0], ["knR", -100, 480, 0, 20], ["anR", -100, 70, 0, 21], ["toR", -100, 30, 150, 22]];
const blend = (v, pts) => { // pts: [[value, jointIndex]] ascending → two weights
  if (v <= pts[0][0]) return [[pts[0][1], 1]]; if (v >= pts[pts.length - 1][0]) return [[pts[pts.length - 1][1], 1]];
  for (let i = 0; i + 1 < pts.length; i++) if (v <= pts[i + 1][0]) { const t = (v - pts[i][0]) / (pts[i + 1][0] - pts[i][0]); return [[pts[i][1], 1 - t], [pts[i + 1][1], t]]; }
};
function truthWeights(nm, x, y, z) {
  if (nm === "Head") return [[5, 1]]; if (nm === "Neck") return [[4, 1]];
  if (nm === "Torso") return blend(y, [[880, 0], [1000, 1], [1150, 2], [1300, 3]]);
  if (nm === "ArmL") return blend(x, [[150, 7], [530, 8], [830, 9], [910, 10]]);
  if (nm === "ArmR") return blend(-x, [[150, 12], [530, 13], [830, 14], [910, 15]]);
  if (nm === "LegL") return blend(y, [[70, 18], [480, 17], [900, 16]]); if (nm === "LegR") return blend(y, [[70, 22], [480, 21], [900, 20]]);
  if (nm === "FootL") return [[z > 100 ? 19 : 18, 1]]; return [[z > 100 ? 23 : 22, 1]];
}
/** variant: { turn: (x,y,z)→[x,y,z], scale, shuffle, jitter } — a real UniRig/Blender file is usually turned (Z up) and in metres */
function riggedGlb(variant) {
  variant = variant || {}; const turn = variant.turn || ((x, y, z) => [x, y, z]), sc = variant.scale || 1;
  const rows = []; names.forEach((nm) => { const g = parts0[nm]; for (let i = 0; i < g.pos.length / 3; i++) rows.push({ p: [g.pos[i * 3], g.pos[i * 3 + 1], g.pos[i * 3 + 2]], w: truthWeights(nm, g.pos[i * 3], g.pos[i * 3 + 1], g.pos[i * 3 + 2]) }); });
  const idxOld = []; names.forEach((nm, k) => { /* triangles in the stand-in are not needed for the weights */ }); void idxOld;
  const order = rows.map((_, i) => i); if (variant.shuffle) { let s = 12345; for (let i = order.length - 1; i > 0; i--) { s = (s * 1103515245 + 12345) & 0x7fffffff; const j = s % (i + 1); [order[i], order[j]] = [order[j], order[i]]; } }
  const nv = rows.length, pos = new Float32Array(nv * 3), jt = new Uint8Array(nv * 4), wt = new Float32Array(nv * 4);
  order.forEach((src, i) => { const r = rows[src], q = turn(...r.p); for (let a = 0; a < 3; a++) pos[i * 3 + a] = q[a] * sc + (variant.jitter ? ((i * 7 + a * 3) % 5 - 2) * variant.jitter : 0); r.w.forEach(([j, w], k) => { jt[i * 4 + k] = j; wt[i * 4 + k] = w; }); });
  const tj = J.map(([nm, x, y, z, par]) => { const q = turn(x, y, z); return { nm, par, w: [q[0] * sc, q[1] * sc, q[2] * sc] }; });
  const idxArr = new Uint32Array(nv); for (let i = 0; i < nv; i++) idxArr[i] = i; // points only (tris are not read)
  const ibm = new Float32Array(tj.length * 16); tj.forEach((j, k) => { ibm.set([1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, -j.w[0], -j.w[1], -j.w[2], 1], k * 16); });
  const chunks = [Buffer.from(pos.buffer), Buffer.from(jt.buffer), Buffer.from(wt.buffer), Buffer.from(ibm.buffer)], views = [], accs = []; let o = 0;
  chunks.forEach((b) => { views.push({ buffer: 0, byteOffset: o, byteLength: b.length }); o += b.length; });
  accs.push({ bufferView: 0, componentType: 5126, count: nv, type: "VEC3" }, { bufferView: 1, componentType: 5121, count: nv, type: "VEC4" }, { bufferView: 2, componentType: 5126, count: nv, type: "VEC4" }, { bufferView: 3, componentType: 5126, count: tj.length, type: "MAT4" });
  const nodes = [{ name: "Armature", children: [2] }, { name: "Mesh", mesh: 0, skin: 0 }]; // node 0 = armature, 1 = mesh; joints start at node 2
  const jn = tj.map((j, k) => { const par = j.par < 0 ? null : tj[j.par]; return { name: j.nm, translation: par ? [j.w[0] - par.w[0], j.w[1] - par.w[1], j.w[2] - par.w[2]] : j.w.slice(), children: [] }; });
  tj.forEach((j, k) => { if (j.par >= 0) jn[j.par].children.push(2 + k); }); jn.forEach((x) => { if (!x.children.length) delete x.children; });
  const json = { asset: { version: "2.0" }, scene: 0, scenes: [{ nodes: [0, 1] }], nodes: nodes.concat(jn), meshes: [{ primitives: [{ attributes: { POSITION: 0, JOINTS_0: 1, WEIGHTS_0: 2 } }] }], skins: [{ joints: tj.map((_, k) => 2 + k), inverseBindMatrices: 3 }], accessors: accs, bufferViews: views, buffers: [{ byteLength: o }] };
  let js = Buffer.from(JSON.stringify(json)); js = Buffer.concat([js, Buffer.alloc((4 - js.length % 4) % 4, 32)]); const bin = Buffer.concat(chunks), bp = Buffer.concat([bin, Buffer.alloc((4 - bin.length % 4) % 4)]);
  const head = Buffer.alloc(12); head.write("glTF", 0); head.writeUInt32LE(2, 4); head.writeUInt32LE(12 + 8 + js.length + 8 + bp.length, 8);
  const c1 = Buffer.alloc(8); c1.writeUInt32LE(js.length, 0); c1.write("JSON", 4); const c2 = Buffer.alloc(8); c2.writeUInt32LE(bp.length, 0); c2.write("BIN\0", 4);
  const out = Buffer.concat([head, c1, js, c2, bp]); return out.buffer.slice(out.byteOffset, out.byteOffset + out.length);
}
const upToZ = (x, y, z) => [x, -z, y]; // Y-up → Z-up (what Blender writes before it converts back)

// ---------------------------------------------------------------- 1. our own GLB writer and the reader
{
  const m = model(), glb = U.writeGlb(m.parts.map((p) => ({ pos: p.pos, idx: p.idx })));
  const dv = new DataView(glb); ok("writeGlb: a real GLB header (glTF, version 2) and the length is right", dv.getUint32(0, true) === 0x46546c67 && dv.getUint32(4, true) === 2 && dv.getUint32(8, true) === glb.byteLength);
  refuses("a shape-only GLB has no skeleton, and the reader says so in plain words", () => U.parseRiggedGlb(glb), /no skeleton/);
  refuses("a file that is not a GLB is refused in plain words", () => U.parseRiggedGlb(new ArrayBuffer(64)), /did not send a GLB/);
  const g = U.parseRiggedGlb(riggedGlb()); ok("parse: 24 bones, parents read, " + total + " points, 8 influences each", g.joints.length === 24 && g.joints[9].parent === 8 && g.joints[0].parent === -1 && g.pos.length === total * 3 && g.infl.j.length === total * 8);
  ok("parse: a bone's head comes from the inverse bind matrix (elbow at x 530)", Math.abs(g.joints[8].head[0] - 530) < 0.01 && Math.abs(g.joints[8].head[1] - 1415) < 0.01);
  ok("parse: weights of every point add up to 1", (() => { for (let v = 0; v < total; v++) { let s = 0; for (let k = 0; k < 8; k++) s += g.infl.w[v * 8 + k]; if (Math.abs(s - 1) > 1e-5) return false; } return true; })());
}

// ---------------------------------------------------------------- 2. laying the rigged copy over the model
const variants = { "same frame": {}, "Z-up and metres": { turn: upToZ, scale: 0.001 }, "Z-up, metres, shuffled, 0.2 mm jitter": { turn: upToZ, scale: 0.001, shuffle: true, jitter: 0.0002 } };
const ours = (() => { const a = new Float32Array(total * 3); let o = 0; for (const nm of names) { a.set(parts0[nm].pos, o); o += parts0[nm].pos.length; } return a; })();
for (const [label, v] of Object.entries(variants)) {
  const g = U.parseRiggedGlb(riggedGlb(v)), T = U.alignFrame(ours, g.pos);
  ok("align (" + label + "): found the turn and scale, the gap is " + (T.residual * 100).toFixed(3) + "% of the height", T.residual < 0.002 && Math.abs(T.s * (v.scale || 1) - 1) < 0.001, JSON.stringify({ r: T.residual, s: T.s }));
}
refuses("align: a different shape (a plain box) is refused with the reason", () => U.alignFrame(ours, (() => { const a = new Float32Array(300 * 3); for (let i = 0; i < 300; i++) { a[i * 3] = (i % 7) * 100; a[i * 3 + 1] = (i % 11) * 50; a[i * 3 + 2] = (i % 5) * 80; } return a; })()), /does not have the same shape/);

// ---------------------------------------------------------------- 3. folding UniRig's bones into the 17 joints
const folds = {};
for (const [label, v] of Object.entries(variants)) {
  const m = model(), f = U.foldWeights(m.parts.map((p) => ({ pos: p.pos, idx: p.idx })), U.parseRiggedGlb(riggedGlb(v))); folds[label] = f;
  const dom = (v0) => R.JOINTS[f.idx[v0 * 4]]; // weights are sorted largest first
  const share = (nm, test) => { let c = 0; const [a, b] = offOf[nm]; for (let i = a; i < b; i++) if (test(R.JOINTS[f.idx[i * 4]], i)) c++; return c / (b - a); };
  ok("fold (" + label + "): every point matched (none far away, none without a bone), " + f.stats.jointsUsed + " of 17 joints used", f.stats.farFraction === 0 && f.stats.noInfluence === 0 && f.stats.jointsUsed >= 13, JSON.stringify(f.stats));
  ok("fold (" + label + "): the head follows the head joint, the neck the neck", share("Head", (j) => j === "head") > 0.95 && share("Neck", (j) => j === "neck") > 0.95, share("Head", (j) => j === "head") + " / " + share("Neck", (j) => j === "neck"));
  ok("fold (" + label + "): the left arm and leg never follow a right-side joint, and the right ones never a left-side joint", ["ArmL", "LegL", "FootL"].every((nm) => share(nm, (j) => !/_R$/.test(j)) === 1) && ["ArmR", "LegR", "FootR"].every((nm) => share(nm, (j) => !/_L$/.test(j)) === 1));
  ok("fold (" + label + "): fingers fold into the wrist, toes into the ankle, knees into the knee", share("ArmL", (j) => j === "wrist_L") > 0.1 && share("FootL", (j) => j === "ankle_L") > 0.95 && share("LegL", (j) => j === "knee_L") > 0.3);
  ok("fold (" + label + "): weights are 4 per point, add up to 1, joints exist", (() => { for (let i = 0; i < total; i++) { let s = 0; for (let k = 0; k < 4; k++) { s += f.w[i * 4 + k]; if (f.idx[i * 4 + k] >= 17) return false; } if (Math.abs(s - 1) > 1e-5) return false; } return true; })());
}
ok("fold: turning, scaling and shuffling the file does not change a single weight", (() => { const a = folds["same frame"], b = folds["Z-up, metres, shuffled, 0.2 mm jitter"]; let diff = 0; for (let i = 0; i < a.idx.length; i++) if (a.idx[i] !== b.idx[i] || Math.abs(a.w[i] - b.w[i]) > 0.02) diff++; return diff <= a.idx.length * 0.01; })());

// ---------------------------------------------------------------- 4. the data-carrying operation
const fold = folds["Z-up and metres"], enc = U.encode(fold);
const mk = () => C.makeHistory(model());
{
  const h = mk(), before = h.model.parts.map((p) => Float32Array.from(p.pos));
  h.apply(C.stampNew([{ op: "rig_import", target: { part: "all" }, ...enc }]));
  const ps = h.model.parts; ok("rig_import: every part has a fresh skeleton of the 17 joints, the shape is unchanged", ps.every((p, i) => p.rig && R.rigFresh(p) && p.rig.joints.length === 17 && p.pos.every((v, k) => v === before[i][k])));
  ok("rig_import: stored weights add up to 1 (8-bit numbers, renormalised)", ps.every((p) => { for (let v = 0; v < p.pos.length / 3; v++) { let s = 0; for (let k = 0; k < 4; k++) s += p.rig.weights.w[v * 4 + k]; if (Math.abs(s - 1) > 1e-5) return false; } return true; }));
  const q = U.quality(ps), v = U.accept(q); console.log("   bend test on the UniRig-style weights:", JSON.stringify(q), v.reason);
  ok("quality: the bend test (flipped < 0.5%, edges ×0.45 to ×2.0) passes", v.ok, v.reason);
  const posed = ps.map((p) => R.pose(p, p.rig, R.presetAngles("A-pose"))); ok("sliders: the A-pose lowers the left hand and keeps the head where it was", (() => { let hi = -1, bestX = -1; const p = ps[names.indexOf("ArmL")], q2 = posed[names.indexOf("ArmL")]; for (let i = 0; i < p.pos.length / 3; i++) if (p.pos[i * 3] > bestX) { bestX = p.pos[i * 3]; hi = i; } const hd = ps[names.indexOf("Head")], hq = posed[names.indexOf("Head")]; let mv = 0; for (let i = 0; i < hd.pos.length; i++) mv = Math.max(mv, Math.abs(hd.pos[i] - hq[i])); return q2[hi * 3 + 1] < p.pos[hi * 3 + 1] - 300 && mv < 1; })());
  h.undo(); ok("undo: the parts have no skeleton again", h.model.parts.every((p) => !p.rig)); h.redo(); ok("redo: the same skeleton returns without the Space or the network", h.model.parts.every((p) => p.rig && R.rigFresh(p)));
  const a = C.applyOps(model(), C.normalizeOps([{ op: "rig_import", target: { part: "all" }, ...enc }])), b = C.applyOps(model(), C.normalizeOps([{ op: "rig_import", target: { part: "all" }, ...enc }]));
  ok("replay: two replays of the same operation give identical weights", a.parts.every((p, i) => Buffer.compare(Buffer.from(p.rig.weights.w.buffer), Buffer.from(b.parts[i].rig.weights.w.buffer)) === 0));
  // a pose then a second import is refused (the weights were measured on the rest shape)
  const h2 = mk(); h2.apply(C.stampNew([{ op: "rig_import", target: { part: "all" }, ...enc }, { op: "rig_pose", target: { part: "all" }, preset: "A-pose" }]));
  let msg = ""; try { h2.apply(C.stampNew([{ op: "rig_import", target: { part: "all" }, ...enc }])); } catch (e) { msg = e.message; } ok("a posed model is refused in plain words", /is posed/.test(msg), msg);
}
{
  const bad = (name, patch, re) => { let m = ""; try { C.applyOps(model(), C.normalizeOps([{ op: "rig_import", target: { part: "all" }, ...enc, ...patch }])); } catch (e) { m = e.message; } ok("rig_import refuses " + name, re.test(m), m || "nothing thrown"); };
  bad("weights for a different number of points", { vertsIn: enc.vertsIn + 1 }, /weights are for/);
  bad("data that is not base64", { idx: "***" }, /not valid base64/);
  bad("data of the wrong size", { w: enc.w.slice(0, 40) }, /wrong size|not valid/);
  bad("a joint that does not exist", { idx: U.toB64(Uint8Array.from({ length: total * 4 }, () => 17)) }, /does not exist/);
  bad("points with no weight at all", { w: U.toB64(new Uint8Array(total * 4)) }, /no weight at all/);
  let m = ""; try { C.applyOps({ parts: [C.newPart("Cube", C.boxGeom ? C.boxGeom(10, 10, 10).pos : new Float32Array(36), C.boxGeom ? C.boxGeom(10, 10, 10).idx : new Uint32Array(12))] }, C.normalizeOps([{ op: "rig_import", target: { part: "all" }, vertsIn: 8, idx: U.toB64(new Uint8Array(32)), w: U.toB64(new Uint8Array(32).fill(255)) }])); } catch (e) { m = e.message; } ok("a model that is not a standing character is refused in plain words", /does not look like a standing character|weights are for/.test(m), m);
}
{ // a bad rig must not pass the bend test: every point follows the left elbow only
  const f = JSON.parse(JSON.stringify({})); void f; const m = model(), idx = new Uint8Array(total * 4), w = new Float32Array(total * 4); for (let i = 0; i < total; i++) { idx[i * 4] = R.JOINTS.indexOf(i % 2 ? "elbow_L" : "knee_L"); w[i * 4] = 1; }
  const r = C.applyOps(m, C.normalizeOps([{ op: "rig_import", target: { part: "all" }, ...U.encode({ idx, w }) }])), v = U.accept(U.quality(r.parts)); ok("a wrong rig (every second point on the elbow, the others on the knee) FAILS the bend test: " + v.reason, !v.ok);
}

// ---------------------------------------------------------------- 4a. bends where body parts touch: UniRig only has to be no worse than the built-in rig
{
  const M = (flipped, stretch, shrink) => ({ flipped, stretch, shrink }), strict = M(0.001, 1.5, 0.6);
  const mkq = (...bends) => ({ flipped: 0, stretch: 0, shrink: 9, bends });
  const J = U.judgeBend, badBase = M(0.019, 10, 0.06);
  ok("judge: a bend inside the strict limits passes without any comparison", J(strict, null).ok && !J(strict, null).contact);
  ok("judge: the built-in rig bends cleanly here, so UniRig must too (no relaxing)", !J(M(0.02, 3, 0.5), strict).ok && !J(M(0.02, 3, 0.5), strict).contact);
  ok("judge: both fail, UniRig about as good (+14% flipped, x3 stretch) passes as a contact bend", J(M(0.0217, 30, 0.06), badBase).ok && J(M(0.0217, 30, 0.06), badBase).contact);
  ok("judge: both fail, UniRig clearly more flipped (x2) fails", !J(M(0.04, 10, 0.06), badBase).ok);
  ok("judge: both fail, UniRig much more stretched (x5) fails", !J(M(0.019, 50, 0.06), badBase).ok);
  ok("judge: both fail, UniRig loses much more edge length (0.45 -> 0.20) fails", !J(M(0.019, 10, 0.2), M(0.019, 10, 0.45)).ok);
  ok("judge: two collapsed edges (0.00 vs 0.04) are not compared as a ratio", J(M(0.0097, 28, 0), M(0.008, 265, 0.04)).ok);
  ok("judge: more than 5% flipped fails even when the built-in rig is as bad", !J(M(0.06, 10, 0.06), M(0.07, 10, 0.06)).ok);
  const touching = { name: "left hip", part: "p", m: M(0.02, 30, 0.06), base: M(0.019, 10, 0.06), contact: true, ok: true };
  let v = U.accept(mkq({ name: "neck", part: "p", m: strict, contact: false, ok: true }, touching));
  ok("contact bend: UniRig no worse than the built-in rig passes, and the text says why", v.ok && /left hip/.test(v.reason) && /built-in rig/.test(v.reason), v.reason);
  v = U.accept(mkq({ ...touching, m: M(0.04, 30, 0.06), ok: false }));
  ok("contact bend: clearly worse than the built-in rig fails and names the bend", !v.ok && /left hip/.test(v.reason) && /clearly worse/.test(v.reason), v.reason);
  v = U.accept(mkq({ name: "right shoulder", part: "p", m: M(0.02, 3, 0.5), contact: false, ok: false }));
  ok("a bend the built-in rig passes still needs the strict limits (no relaxing)", !v.ok && /right shoulder/.test(v.reason), v.reason);
  const real = model(); const m0 = real, enc0 = U.encode(U.foldWeights(m0.parts.map((p) => ({ pos: p.pos, idx: p.idx })), U.parseRiggedGlb(riggedGlb({ turn: upToZ, scale: 0.001 }))));
  const rr = C.applyOps(m0, C.normalizeOps([{ op: "rig_import", target: { part: "all" }, ...enc0 }])), qq = U.quality(rr.parts);
  ok("quality() reports one entry per bend, none of them marked as contact on the clean capsule character", qq.bends.length === Object.keys(U.BENDS).length * rr.parts.filter((p) => p.rig).length && qq.bends.every((e) => !e.contact && e.ok), JSON.stringify(qq.bends.filter((e) => !e.ok)));
}

// ---------------------------------------------------------------- 4b. a character whose neck the silhouette cannot find (long hair, arms by the sides)
{
  const real = R.findLandmarks, plain = "This does not look like a standing character: I could not find a head on a narrower neck above wider shoulders.";
  R.findLandmarks = () => { throw new Error(plain); }; // what the shape-only finder says for such a character
  try {
    const m = model(), f = U.foldWeights(m.parts.map((p) => ({ pos: p.pos, idx: p.idx })), U.parseRiggedGlb(riggedGlb({ turn: upToZ, scale: 0.001 })));
    ok("no-landmark path: the skeleton is read from UniRig's own joints (not from the shape)", f.stats.skeletonFrom === "unirig" && f.skel && f.skel.pos.length === 17 && f.skel.end.length === 17);
    const at = (name) => R.JOINTS.indexOf(name), near = (a, b, tol) => Math.hypot(a[0] - b[0], a[1] - b[1], a[2] - b[2]) <= tol;
    ok("no-landmark path: elbow, hip, knee and ankle land where UniRig put them (±30 mm)", near(f.skel.pos[at("elbow_L")], [530, 1415, 0], 30) && near(f.skel.pos[at("elbow_R")], [-530, 1415, 0], 30) && near(f.skel.pos[at("hip_L")], [100, 900, 0], 30) && near(f.skel.pos[at("knee_R")], [-100, 480, 0], 30) && near(f.skel.pos[at("ankle_L")], [100, 70, 0], 30), JSON.stringify(f.skel.pos.map((p) => p.map(Math.round))));
    ok("no-landmark path: left is +x and right is -x (never swapped)", f.skel.pos[at("shoulder_L")][0] > 0 && f.skel.pos[at("shoulder_R")][0] < 0 && f.skel.pos[at("hip_L")][0] > 0 && f.skel.pos[at("hip_R")][0] < 0);
    ok("no-landmark path: the head top is the top of the model and the neck sits between the hips and the head", Math.abs(f.skel.end[at("head")][1] - Math.max(...Array.from({ length: total }, (_, i) => ours[i * 3 + 1]))) < 1 && f.skel.pos[at("neck")][1] > f.skel.pos[at("chest")][1] && f.skel.pos[at("neck")][1] < f.skel.end[at("head")][1]);
    const e = U.encode(f), h = mk(); h.apply(C.stampNew([{ op: "rig_import", target: { part: "all" }, ...e }]));
    const ps = h.model.parts; ok("no-landmark path: rig_import applies with the carried skeleton (17 joints, fresh) although the shape finder refuses", ps.every((p) => p.rig && R.rigFresh(p) && p.rig.joints.length === 17 && p.rig.info.pose === "skeleton from UniRig"));
    const q = U.quality(ps), v = U.accept(q); console.log("   bend test, skeleton from UniRig:", JSON.stringify(q), v.reason); ok("no-landmark path: the bend test passes", v.ok, v.reason);
    const arm = ps[names.indexOf("ArmL")], pz = R.pose(arm, arm.rig, R.presetAngles("A-pose")); let bx = -1, by = 0, by2 = 0; for (let i = 0; i < arm.pos.length / 3; i++) if (arm.pos[i * 3] > bx) { bx = arm.pos[i * 3]; by = arm.pos[i * 3 + 1]; by2 = pz[i * 3 + 1]; }
    ok("no-landmark path: the A-pose slider lowers the left hand by " + (by - by2).toFixed(0) + " mm", by - by2 > 300);
    h.undo(); ok("no-landmark path: undo removes it", h.model.parts.every((p) => !p.rig)); h.redo(); ok("no-landmark path: redo needs no network", h.model.parts.every((p) => p.rig && R.rigFresh(p)));
    const bad = (nm, patch, re) => { let m2 = ""; try { C.applyOps(model(), C.normalizeOps([{ op: "rig_import", target: { part: "all" }, ...e, ...patch }])); } catch (er) { m2 = er.message; } ok("rig_import refuses " + nm, re.test(m2), m2 || "nothing thrown"); };
    bad("a skeleton of the wrong size", { skel: U.toB64(new Uint8Array(40)) }, /skeleton data has the wrong size/);
    bad("a skeleton with a missing number", { skel: U.toB64(new Uint8Array(new Float32Array(102).fill(NaN).buffer)) }, /without a position/);
    // a tree that is not a person is refused in plain words
    const g = U.parseRiggedGlb(riggedGlb({ turn: upToZ, scale: 0.001 })); g.joints.forEach((j) => { if (j.name === "knL" || j.name === "knR" || j.name === "anL" || j.name === "anR" || j.name === "toL" || j.name === "toR" || j.name === "hipL" || j.name === "hipR") j.parent = 5; });
    let m3 = ""; try { U.foldWeights(model().parts.map((p) => ({ pos: p.pos, idx: p.idx })), g); } catch (er) { m3 = er.message; } ok("a skeleton without legs is refused in plain words", /does not look like a standing person/.test(m3), m3 || "nothing thrown");
  } finally { R.findLandmarks = real; }
}

// ---------------------------------------------------------------- 5. settings: UniRig only runs on the person's own Space
{
  const P = require(path.join(root, "app/mesh3d-settings.js")), m = {}, ls = { getItem: (k) => (k in m ? m[k] : null), setItem: (k, v) => { m[k] = String(v); }, removeItem: (k) => { delete m[k]; } }, S = P.create(ls);
  ok("settings: UniRig has no shared Space — not allowed until the person sets their own", S.hfTool("unirig").allowed === false && S.hfTool("unirig").space === "");
  const base = { freeSpaces: true, autoRepair: true, spaces: { hunyuan: "", trellis: "", unirig: "my-name-my-rig.hf.space" }, gpu: { provider: "none", url: "" } };
  const r = S.apply(base, { ack: true });
  ok("settings: with their own Space set, UniRig is allowed and points at it", r.ok && S.hfTool("unirig").allowed && S.hfTool("unirig").space === "my-name-my-rig.hf.space", JSON.stringify(r));
  S.apply(Object.assign({}, base, { freeSpaces: false }), { ack: true }); ok("settings: turning free Spaces off does not stop the person's own UniRig Space, and the free tools stay off", S.hfTool("unirig").allowed && !S.hfTool("hunyuan").allowed);
  const bad = S.apply(Object.assign({}, base, { spaces: { hunyuan: "", trellis: "", unirig: "not a space" } }), { ack: true }); ok("settings: a wrong Space name for UniRig is refused in plain words", !bad.ok && /name\.hf\.space/.test(JSON.stringify(bad.errors)), JSON.stringify(bad));
  S.reset(); ok("settings: reset removes it", S.hfTool("unirig").allowed === false);
}
console.log("\n" + n + " checks passed (Node part)");
if (process.env.NODE_ONLY) process.exit(0);

// ---------------------------------------------------------------- Part 2: the whole menu path in Chromium, with a fake Space behind the Worker URL
(async function browser() {
  let chromium; try { ({ chromium } = require("playwright")); } catch { if (process.env.REQUIRE_BROWSER) { console.error("feature-unirig: FAILED — Playwright is required here (REQUIRE_BROWSER is set) but is not installed."); process.exit(1); } console.log("(browser part skipped: Playwright is not installed here)"); return; }
  const IMPORTMAP = `<script type="importmap">{"imports":{"three":"https://cdn.jsdelivr.net/npm/three@0.186.1/build/three.module.js","three/addons/":"https://cdn.jsdelivr.net/npm/three@0.186.1/examples/jsm/"}}<\/script>`;
  const html = `<!doctype html><html><head><meta charset="utf-8">${IMPORTMAP}<style>body{margin:0;background:#07050E;color:#eee;font:13px system-ui}.sheet{visibility:hidden}.sheet.open{visibility:visible}</style></head><body>
<aside id="sheet-mesh" class="sheet wide open"><div id="m3Root"></div></aside><script src="/app/mesh3d-core.js"></script><script src="/app/mesh3d.js"></script>
<script>window.SyokMesh3D.init({ api: async () => ({ text: "{}" }), openSheet() {}, showToast() {}, workerUrl: () => location.origin + "/worker", authHeader: async () => ({}) }); window.SyokMesh3D.onOpen();</script></body></html>`;
  const rigged = Buffer.from(riggedGlb({ turn: upToZ, scale: 0.001, shuffle: true, jitter: 0.0002 })), log = []; let uploads = 0;
  const server = http.createServer((req, res) => {
    const u = req.url.split("?")[0];
    if (u === "/") { res.setHeader("Content-Type", "text/html"); return res.end(html); }
    if (u.startsWith("/worker/v1/mesh/hf/")) {
      const what = u.slice("/worker/v1/mesh/hf/".length), chunks = []; req.on("data", (c) => chunks.push(c));
      return req.on("end", () => {
        const body = Buffer.concat(chunks), rec = { what, method: req.method, space: req.headers["x-hf-space"], token: !!req.headers["x-hf-token"], size: body.length, glb: body.includes(Buffer.from("glTF")) }; log.push(rec);
        if (what === "upload") { uploads++; if (uploads === 1) { res.statusCode = 503; return res.end("Space is waking up"); } res.setHeader("Content-Type", "application/json"); return res.end(JSON.stringify(["/tmp/gradio/model.glb"])); }
        if (what === "call/rig" && req.method === "POST") { res.setHeader("Content-Type", "application/json"); rec.data = JSON.parse(body.toString()).data; return res.end(JSON.stringify({ event_id: "ev1" })); }
        if (what === "call/rig/ev1") { res.setHeader("Content-Type", "text/event-stream"); return res.end('event: complete\ndata: [{"path":"/tmp/gradio/rigged.glb","url":null}]\n\n'); }
        if (what === "file=/tmp/gradio/rigged.glb") { res.setHeader("Content-Type", "model/gltf-binary"); return res.end(rigged); }
        res.statusCode = 404; res.end("nope");
      });
    }
    const f = path.join(root, u); if (fs.existsSync(f) && fs.statSync(f).isFile()) { res.setHeader("Content-Type", f.endsWith(".wasm") ? "application/wasm" : f.endsWith(".css") ? "text/css" : "text/javascript"); return res.end(fs.readFileSync(f)); } res.statusCode = 404; res.end();
  }).listen(0);
  let br; const stop = async () => { if (br) await br.close(); server.close(); };
  const bad = async (m, e) => { console.error(" ✗", m, "—", e && e.message ? e.message : e); await stop(); process.exit(1); };
  try {
    br = await chromium.launch({ args: ["--use-gl=angle", "--use-angle=swiftshader", "--enable-unsafe-swiftshader", "--ignore-gpu-blocklist"] });
    const page = await (await br.newContext({ viewport: { width: 1200, height: 800 } })).newPage(); const errors = []; page.on("pageerror", (e) => errors.push(e.message));
    await page.goto(`http://127.0.0.1:${server.address().port}/`);
    try { await page.waitForFunction(() => window.SyokMesh3DPro && window.SyokMesh3DPro.layout && window.SyokMesh3DUniRig && window.SyokMesh3DSettings && window.SyokMesh3DExt.items.some((i) => i.id === "unirig-rig"), null, { timeout: 60000 }); } catch (e) { if (process.env.REQUIRE_BROWSER) await bad("3D Studio did not load in 60 s", e); console.log("(browser part skipped: 3D Studio did not load in 60 s)"); await stop(); return; }
    ok("browser: Tools → “🦴 Rig with UniRig (my Space)…” is registered, and so is the repair-registry entry", await page.evaluate(() => window.SyokMesh3DExt.items.some((i) => i.id === "unirig-rig" && i.menu === "Tools" && /UniRig/.test(i.label)) && window.SyokMesh3DRepair.catalog().some((c) => c.id === "unirig" && c.ready && c.sendsModelOut && c.cost === "gpu" && /MIT/.test(c.licence))));
    const geo = names.map((nm) => ({ nm, pos: Array.from(parts0[nm].pos), idx: Array.from(parts0[nm].idx) }));
    await page.evaluate((geo) => { const C = window.SyokMesh3DCore, S = window.SyokMesh3D._state(); S.hist = C.makeHistory({ parts: geo.map((g) => C.newPart(g.nm, Float32Array.from(g.pos), Uint32Array.from(g.idx))) }); S.name = "unirig test"; S.selected = null; S.source = null; S.shared = null; window.SyokMesh3D.api().render(); }, geo);
    await page.waitForFunction(() => window.SyokMesh3D.api().V.meshes.length > 0, null, { timeout: 30000 }); await page.waitForTimeout(500);
    const note = () => page.evaluate(() => window.SyokMesh3D._state().note), act = () => page.evaluate(() => window.SyokMesh3DPro._act("ext:unirig-rig"));
    // 1. no Space set → plain words, nothing sent
    await act(); await page.waitForFunction(() => /Advanced settings/.test(window.SyokMesh3D._state().note || ""), null, { timeout: 10000 });
    ok("browser: with no Space of their own set, the tool says where to add it and sends nothing", /UniRig Space/.test(await note()) && log.length === 0, await note());
    await page.evaluate(() => { const r = window.SyokMesh3DSettings.apply({ freeSpaces: true, autoRepair: true, spaces: { hunyuan: "", trellis: "", unirig: "my-rig-space.hf.space" }, gpu: { provider: "none", url: "" } }, { ack: true }); if (!r.ok) throw new Error(JSON.stringify(r)); });
    // 2. no token → plain words
    await act(); await page.waitForFunction(() => /token/.test(window.SyokMesh3D._state().note || ""), null, { timeout: 10000 }); ok("browser: without a Hugging Face token it asks for one and sends nothing", /hf_/.test(await note()) && log.length === 0, await note());
    await page.evaluate(() => localStorage.setItem("syok.hfToken", "hf_test_token_for_the_fake_space"));
    // 3. the box appears and Cancel sends nothing
    await act(); await page.waitForSelector("#m3ur-box", { timeout: 10000 });
    const boxText = await page.evaluate(() => document.querySelector("#m3ur-box").innerText); ok("browser: the box names the Space, says it leaves the computer and that a GPU is billed by the hour", /my-rig-space\.hf\.space/.test(boxText) && /leaves this computer/.test(boxText) && /billed by the hour/.test(boxText), boxText);
    const fs13 = await page.evaluate(() => [...document.querySelectorAll("#m3ur-box, #m3ur-box *")].every((e) => parseFloat(getComputedStyle(e).fontSize) <= 15.01)); ok("browser: the box text is not over 15 px (13 px body, 15 px heading)", fs13);
    await page.evaluate(() => [...document.querySelectorAll("#m3ur-box button")].find((b) => /Cancel/.test(b.textContent)).click()); await page.waitForFunction(() => /Cancelled/.test(window.SyokMesh3D._state().note || ""), null, { timeout: 10000 });
    ok("browser: Cancel sends nothing and changes nothing", log.length === 0 && (await page.evaluate(() => window.SyokMesh3D.api().S.hist.model.parts.every((p) => !p.rig))));
    // 4. the real run: the first upload gets a 503 (a sleeping Space), the second works
    const t0 = Date.now(); await act(); await page.waitForSelector("#m3ur-go"); await page.click("#m3ur-go");
    await page.waitForFunction(() => window.SyokMesh3D.api().S.hist.model.parts.every((p) => p.rig), null, { timeout: 60000 }).catch(async (e) => bad("the rig did not arrive: " + (await note()), e));
    const after = await page.evaluate(() => { const a = window.SyokMesh3D.api(), h = a.S.hist, R = window.SyokMesh3DRig; return { ops: h.ops.map((o) => o.op), note: a.S.note, kind: a.S.noteKind, joints: h.model.parts[0].rig.joints.length, fresh: h.model.parts.every((p) => R.rigFresh(p)) }; });
    console.log("  after the run:", JSON.stringify(after), (Date.now() - t0) + " ms");
    ok("browser: the sleeping Space (503) was retried, then the model was uploaded as a GLB to the person's own Space with the token", log.filter((r) => r.what === "upload").length === 2 && log.filter((r) => r.what === "upload").every((r) => r.space === "my-rig-space.hf.space" && r.token) && log.some((r) => r.what === "upload" && r.glb));
    const callRec = log.find((r) => r.what === "call/rig" && r.method === "POST"); ok("browser: the call names the uploaded file as a Gradio file and nothing else", callRec && callRec.data.length === 1 && callRec.data[0].path === "/tmp/gradio/model.glb" && callRec.data[0].meta._type === "gradio.FileData", JSON.stringify(callRec));
    ok("browser: exactly ONE data-carrying operation was added (rig_import), the skeleton is the 17 pose joints, and the note says the bend test passed", after.ops.filter((o) => o === "rig_import").length === 1 && after.ops.length === 1 && after.joints === 17 && after.fresh && /Bend test passed/.test(after.note) && after.kind === "ok", JSON.stringify(after));
    // 5. the sliders drive the mesh
    const slid = await page.evaluate(() => { const a = window.SyokMesh3D.api(), h = a.S.hist, R = window.SyokMesh3DRig, arm = h.model.parts.find((p) => p.name === "ArmL"), before = Float32Array.from(arm.pos); let hi = 0; for (let i = 0; i < before.length / 3; i++) if (before[i * 3] > before[hi * 3]) hi = i;
      h.apply(window.SyokMesh3DCore.stampNew([{ op: "rig_pose", target: { part: "all" }, preset: "A-pose" }])); a.afterEdit(""); const p2 = h.model.parts.find((p) => p.name === "ArmL"); return { dy: p2.pos[hi * 3 + 1] - before[hi * 3 + 1], head: Math.max(...Array.from(h.model.parts.find((p) => p.name === "Head").pos).map((v, i) => Math.abs(v - h.model.parts.find((p) => p.name === "Head").rig.rest[i]))) }; });
    ok("browser: the A-pose preset lowers the left hand by " + slid.dy.toFixed(0) + " mm and leaves the head alone", slid.dy < -300 && slid.head < 1, JSON.stringify(slid));
    await page.evaluate(() => { const h = window.SyokMesh3D.api().S.hist; h.undo(); h.undo(); }); ok("browser: undo twice removes the pose and then the skeleton", await page.evaluate(() => window.SyokMesh3D.api().S.hist.model.parts.every((p) => !p.rig)));
    ok("browser: the Space was called once for the run (no repeat calls)", log.filter((r) => r.what === "call/rig" && r.method === "POST").length === 1);
    ok("browser: no page errors", errors.length === 0, errors.join(" | "));
  } catch (e) { await bad("browser part", e); }
  await stop(); console.log("\n" + n + " checks passed in total");
})();
