#!/usr/bin/env node
/*
 * One-off converter: Quaternius "Universal Animation Library" 1 and 2 (Standard, CC0 1.0) → app/motions/ (see NOTICE-motions.md).
 *   node tools/motions/convert.cjs <UAL1_Standard_RM.glb> <UAL2_Standard_RM.glb> [output folder]
 * The _RM files are used because they also hold the distance travelled; "on the spot" simply leaves that distance out.
 * For every movement in app/mesh3d-motion.js's CATALOG it samples the file at 30 frames a second and keeps, per frame: how far each of our 17 joints has turned from
 * the figure's rest pose (about the world's axes), where the hips are, the distance travelled, and how high the lowest point of the skin and of each foot is.
 * It prints the largest rounding error it made, measured by reading the finished files back.
 */
"use strict";
const fs = require("fs"), path = require("path"), M = require("../../app/mesh3d-motion.js"), Rig = require("../../app/mesh3d-rig.js");
const [, , f1, f2, outArg] = process.argv; if (!f1 || !f2) { console.error("usage: convert.cjs <UAL1_Standard_RM.glb> <UAL2_Standard_RM.glb> [out]"); process.exit(1); }
const OUT = outArg || path.join(__dirname, "../../app/motions");
// our joint → the source bone whose turn it takes; END = the source bone where that limb ends (for its rest direction)
const BONE = { hips: "pelvis", spine: "spine_02", chest: "spine_03", neck: "neck_01", head: "Head" }, END = { hips: "spine_02", spine: "spine_03", chest: "neck_01", neck: "Head", head: null };
for (const [S, s] of [["L", "l"], ["R", "r"]]) { Object.assign(BONE, { ["shoulder_" + S]: "upperarm_" + s, ["elbow_" + S]: "lowerarm_" + s, ["wrist_" + S]: "hand_" + s, ["hip_" + S]: "thigh_" + s, ["knee_" + S]: "calf_" + s, ["ankle_" + S]: "foot_" + s }); Object.assign(END, { ["shoulder_" + S]: "lowerarm_" + s, ["elbow_" + S]: "hand_" + s, ["wrist_" + S]: "middle_01_" + s, ["hip_" + S]: "calf_" + s, ["knee_" + S]: "foot_" + s, ["ankle_" + S]: "ball_" + s }); }

function open(file) {
  const g = M.openGlb(fs.readFileSync(file)), js = g.json, N = { SCALAR: 1, VEC2: 2, VEC3: 3, VEC4: 4, MAT4: 16 }, CT = { 5121: ["getUint8", 1], 5123: ["getUint16", 2], 5125: ["getUint32", 4], 5126: ["getFloat32", 4] }, dv = new DataView(g.bin.buffer, g.bin.byteOffset, g.bin.byteLength), cache = new Map();
  const acc = (i) => { if (cache.has(i)) return cache.get(i); const a = js.accessors[i], v = js.bufferViews[a.bufferView], n = N[a.type], [fn, sz] = CT[a.componentType], st = v.byteStride || n * sz, o = (v.byteOffset || 0) + (a.byteOffset || 0), r = new Float64Array(a.count * n); for (let k = 0; k < a.count; k++) for (let c = 0; c < n; c++) r[k * n + c] = dv[fn](o + k * st + c * sz, true); cache.set(i, r); return r; };
  const parent = js.nodes.map(() => -1); js.nodes.forEach((n, i) => (n.children || []).forEach((c) => { parent[c] = i; })); const id = {}; js.nodes.forEach((n, i) => { id[n.name] = i; });
  const skin = js.skins[0], ibm = acc(skin.inverseBindMatrices);
  return { js, acc, parent, id, skin, ibm };
}
const mat = (t, q, s) => { const c = [[1, 0, 0], [0, 1, 0], [0, 0, 1]].map((v, i) => M.qRot(q, v).map((x) => x * s[i])); return [...c[0], ...c[1], ...c[2], ...t]; }; // columns, then the position
const mul = (a, b) => { const o = []; for (let c = 0; c < 4; c++) for (let r = 0; r < 3; r++) o.push(a[r] * b[c * 3] + a[3 + r] * b[c * 3 + 1] + a[6 + r] * b[c * 3 + 2] + (c === 3 ? a[9 + r] : 0)); return o; };
const from16 = (m, o) => [m[o], m[o + 1], m[o + 2], m[o + 4], m[o + 5], m[o + 6], m[o + 8], m[o + 9], m[o + 10], m[o + 12], m[o + 13], m[o + 14]];
const quat = (m) => { const l = (i) => Math.hypot(m[i], m[i + 1], m[i + 2]), a = l(0), b = l(3), c = l(6); return M.qFromMat([m[0] / a, m[3] / b, m[6] / c, m[1] / a, m[4] / b, m[7] / c, m[2] / a, m[5] / b, m[8] / c]); };
const invQ = (m) => M.qInv(quat(m)), slerp = (a, b, k) => { const s = a[0] * b[0] + a[1] * b[1] + a[2] * b[2] + a[3] * b[3] < 0 ? -1 : 1; return M.qNorm(a.map((v, i) => v + (b[i] * s - v) * k)); }; // neighbouring keys are 1/30 s apart: normalised lerp

/** World matrices of every node at time t of an animation (null = the bind pose from the inverse bind matrices is used elsewhere). */
function pose(F, tracks, t) {
  const W = new Array(F.js.nodes.length), at = (i, p, d) => { const s = tracks.get(i + p); if (!s) return d; const T = s.t, n = T.length, w = s.v.length / n; let k = 0; while (k + 2 < n && T[k + 1] <= t) k++; const u = n > 1 ? Math.min(1, Math.max(0, (t - T[k]) / (T[k + 1] - T[k]))) : 0, a = Array.from(s.v.slice(k * w, k * w + w)), b = n > 1 ? Array.from(s.v.slice((k + 1) * w, (k + 1) * w + w)) : a; return w === 4 ? slerp(a, b, u) : a.map((x, c) => x + (b[c] - x) * u); };
  const go = (i) => { if (W[i]) return W[i]; const n = F.js.nodes[i], l = mat(at(i, "translation", n.translation || [0, 0, 0]), at(i, "rotation", n.rotation || [0, 0, 0, 1]), at(i, "scale", n.scale || [1, 1, 1])); return (W[i] = F.parent[i] < 0 ? l : mul(go(F.parent[i]), l)); };
  F.js.nodes.forEach((_, i) => go(i)); return W;
}
const files = { 1: open(f1), 2: open(f2) }; let source = null; const clips = {}, byGroup = new Map(), report = { rot: 0, pos: 0, travel: 0, low: 0 }, lifted = [], dips = new Map();
for (const lib of [1, 2]) {
  const F = files[lib], slot = {}; F.skin.joints.forEach((n, k) => { slot[F.js.nodes[n].name] = k; });
  // the rest pose is the pose the skin was bound in: joint position and direction = inverse of the inverse bind matrix
  const bindQ = {}, bindP = {}; for (const [name, k] of Object.entries(slot)) { const m = from16(F.ibm, k * 16), q = invQ(m); bindQ[name] = q; bindP[name] = M.qRot(q, [-m[9], -m[10], -m[11]]); }
  const mm = (p) => p.map((v) => Math.round(v * 1e5) / 100), src = { pos: Rig.JOINTS.map((j) => mm(bindP[BONE[j]])), end: Rig.JOINTS.map((j) => (END[j] ? mm(bindP[END[j]]) : mm(bindP[BONE[j]].map((v, a) => v + (a === 1 ? 0.2 : 0))))) };
  if (!source) source = src; else for (const k of ["pos", "end"]) src[k].forEach((p, j) => p.forEach((v, a) => { if (Math.abs(v - source[k][j][a]) > 0.5) throw new Error("the two files do not have the same rest pose: " + Rig.JOINTS[j]); }));
  const nd = F.js.nodes.find((n) => n.mesh !== undefined && n.skin !== undefined), prims = F.js.meshes[nd.mesh].primitives.map((p) => ({ P: F.acc(p.attributes.POSITION), I: F.acc(p.attributes.JOINTS_0), W: F.acc(p.attributes.WEIGHTS_0) })), footSlots = ["l", "r"].map((s) => new Set(["foot_" + s, "ball_" + s, "ball_leaf_" + s].map((n) => slot[n])));
  const heights = (W) => { const S = F.skin.joints.map((n, k) => mul(W[n], from16(F.ibm, k * 16))), low = [Infinity, Infinity, Infinity]; for (const g of prims) for (let v = 0; v < g.P.length / 3; v++) { let y = 0, sw = 0; const inFoot = [0, 0]; for (let k = 0; k < 4; k++) { const w = g.W[v * 4 + k]; if (!w) continue; const s = g.I[v * 4 + k], m = S[s]; sw += w; y += w * (m[1] * g.P[v * 3] + m[4] * g.P[v * 3 + 1] + m[7] * g.P[v * 3 + 2] + m[10]); for (let i = 0; i < 2; i++) if (footSlots[i].has(s)) inFoot[i] += w; } y /= sw; low[0] = Math.min(low[0], y); for (let i = 0; i < 2; i++) if (inFoot[i] > 0.6) low[i + 1] = Math.min(low[i + 1], y); } return low.map((v) => v * 1000); };
  for (const e of M.CATALOG.filter((x) => x.lib === lib)) {
    const an = F.js.animations.find((a) => a.name === e.src); if (!an) throw new Error("no clip " + e.src + " in file " + lib);
    const tracks = new Map(); let dur = 0; for (const c of an.channels) { const s = an.samplers[c.sampler]; if ((s.interpolation || "LINEAR") !== "LINEAR") throw new Error(e.src + ": interpolation " + s.interpolation); const t = F.acc(s.input); dur = Math.max(dur, t[t.length - 1]); tracks.set(c.target.node + c.target.path, { t, v: F.acc(s.output) }); }
    const frames = Math.round(dur * M.FPS) + 1, c = { frames, D: [], hips: [], travel: [], low: [] }; let t0 = null;
    for (let f = 0; f < frames; f++) {
      const W = pose(F, tracks, f / M.FPS); c.D.push(Rig.JOINTS.map((j) => M.qNorm(M.qMul(quat(W[F.id[BONE[j]]]), M.qInv(bindQ[BONE[j]])))));
      const r = W[F.id.root].slice(9), p = W[F.id.pelvis].slice(9); if (!t0) t0 = r; const tr = r.map((v, a) => (v - t0[a]) * 1000); c.travel.push(tr); c.hips.push(p.map((v, a) => (v - bindP.pelvis[a]) * 1000 - tr[a])); c.low.push(heights(W));
    }
    // a movement that is below the floor from start to end (floating in water) is lifted as a whole; otherwise each frame that dips into the floor is put on it
    const deep = Math.min(...c.low.map((l) => l[0])), up = Math.max(...c.low.map((l) => l[0])) < -50 ? -deep : 0; if (up) lifted.push(e.id + " +" + up.toFixed(0) + " mm");
    for (let f = 0; f < frames; f++) { const y = up + Math.max(0, -(c.low[f][0] + up)); dips.set(e.id, Math.max(dips.get(e.id) || 0, y - up)); c.hips[f][1] += y; c.low[f] = c.low[f].map((v) => v + y); }
    const a = M.encodeClip(c), back = M.decodeClip(a, frames);
    for (let f = 0; f < frames; f++) { for (let j = 0; j < Rig.JOINTS.length; j++) { const q = M.qMul(M.qInv(c.D[f][j]), back.D[f][j]); report.rot = Math.max(report.rot, 2 * Math.asin(Math.min(1, Math.hypot(q[0], q[1], q[2]))) * 180 / Math.PI); } for (const [k, n] of [["hips", "pos"], ["travel", "travel"], ["low", "low"]]) for (let i = 0; i < 3; i++) report[n] = Math.max(report[n], Math.abs(c[k][f][i] - back[k][f][i])); }
    if (!byGroup.has(e.group)) byGroup.set(e.group, []); byGroup.get(e.group).push({ e, a, frames });
  }
}
fs.mkdirSync(OUT, { recursive: true }); const groups = {}; let total = 0;
for (const { id } of M.GROUPS) { const list = byGroup.get(id).sort((x, y) => M.CATALOG.indexOf(x.e) - M.CATALOG.indexOf(y.e)), bufs = []; let at = 0; for (const { e, a, frames } of list) { clips[e.id] = { at, frames, source: "UAL" + e.lib + " " + e.src }; const b = Buffer.from(a.buffer, a.byteOffset, a.byteLength); bufs.push(b); at += b.length; } groups[id] = { file: id + ".bin", bytes: at }; fs.writeFileSync(path.join(OUT, id + ".bin"), Buffer.concat(bufs)); total += at; }
const index = { version: 1, licence: "CC0 1.0 (Quaternius, Universal Animation Library 1 and 2, Standard); see NOTICE-motions.md", fps: M.FPS, joints: Rig.JOINTS, source, groups, clips }; const text = JSON.stringify(index); fs.writeFileSync(path.join(OUT, "index.json"), text + "\n"); total += text.length + 1;
console.log(Object.keys(clips).length + " movements, " + total + " bytes; largest rounding error: rotation " + report.rot.toFixed(4) + "°, hips " + report.pos.toFixed(3) + " mm, distance " + report.travel.toFixed(3) + " mm, heights " + report.low.toFixed(3) + " mm"); if (lifted.length) console.log("lifted out of the floor: " + lifted.join(", ")); console.log("largest dip into the floor put right: " + [...dips].filter((d) => d[1] > 40).map((d) => d[0] + " " + d[1].toFixed(0) + " mm").join(", "));
