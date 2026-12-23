// 🦴 3D Studio — Auto-rig and pose. Plain Node (+ one small browser smoke test when Playwright is available).
// Run: node test/feature-rig.test.cjs      (M3_ROOT=<folder holding app/> tests another copy of the files)
const assert = require("assert"), path = require("path");
const root = process.env.M3_ROOT ? path.resolve(process.env.M3_ROOT) : path.join(__dirname, "..");
const C = require(path.join(root, "app/mesh3d-core.js"));
const R = require(path.join(root, "app/mesh3d-rig.js"));
let n = 0; const ok = (name, cond, extra) => { n++; if (!cond) { console.error("FAIL " + name + (extra !== undefined ? " — " + extra : "")); process.exit(1); } console.log("ok " + n + " " + name + (extra !== undefined ? " (" + extra + ")" : "")); };

// ---------------------------------------------------------------- a synthetic character built from capsules and boxes (mm, y up, facing +z)
function capsule(a, b, r, around = 20, along = 8, cap = 5) {
  const d = [b[0] - a[0], b[1] - a[1], b[2] - a[2]], L = Math.hypot(...d), u = d.map((v) => v / L);
  const t = Math.abs(u[1]) < 0.9 ? [0, 1, 0] : [1, 0, 0];
  let e1 = [u[1] * t[2] - u[2] * t[1], u[2] * t[0] - u[0] * t[2], u[0] * t[1] - u[1] * t[0]]; const l1 = Math.hypot(...e1); e1 = e1.map((v) => v / l1);
  const e2 = [u[1] * e1[2] - u[2] * e1[1], u[2] * e1[0] - u[0] * e1[2], u[0] * e1[1] - u[1] * e1[0]];
  const rings = [];
  for (let i = 0; i <= cap; i++) { const f = -Math.PI / 2 + (Math.PI / 2) * (i / cap); rings.push([r * Math.sin(f), r * Math.cos(f)]); }
  for (let i = 1; i < along; i++) rings.push([L * i / along, r]);
  for (let i = 0; i <= cap; i++) { const f = (Math.PI / 2) * (i / cap); rings.push([L + r * Math.sin(f), r * Math.cos(f)]); }
  const pos = [], idx = [];
  for (const [s, rho] of rings) for (let k = 0; k < around; k++) { const ang = (k / around) * Math.PI * 2, c = Math.cos(ang) * rho, sn = Math.sin(ang) * rho; pos.push(a[0] + u[0] * s + e1[0] * c + e2[0] * sn, a[1] + u[1] * s + e1[1] * c + e2[1] * sn, a[2] + u[2] * s + e1[2] * c + e2[2] * sn); }
  for (let i = 0; i + 1 < rings.length; i++) for (let k = 0; k < around; k++) { const p = i * around + k, q = i * around + (k + 1) % around, p2 = p + around, q2 = q + around; idx.push(p, q, p2, q, q2, p2); }
  return { pos: new Float32Array(pos), idx: new Uint32Array(idx) };
}
function gridBox(c, sz, div) { // a box whose six faces are div×div grids
  const pos = [], idx = [];
  for (let axis = 0; axis < 3; axis++) for (const sgn of [-1, 1]) {
    const a1 = (axis + 1) % 3, a2 = (axis + 2) % 3, base = pos.length / 3;
    for (let i = 0; i <= div; i++) for (let j = 0; j <= div; j++) { const q = [0, 0, 0]; q[axis] = sgn * sz[axis] / 2; q[a1] = (i / div - 0.5) * sz[a1]; q[a2] = (j / div - 0.5) * sz[a2]; pos.push(c[0] + q[0], c[1] + q[1], c[2] + q[2]); }
    for (let i = 0; i < div; i++) for (let j = 0; j < div; j++) { const p = base + i * (div + 1) + j, q = p + 1, p2 = p + div + 1, q2 = p2 + 1; if (sgn > 0) idx.push(p, q, p2, q, q2, p2); else idx.push(p, p2, q, q, p2, q2); }
  }
  return { pos: new Float32Array(pos), idx: new Uint32Array(idx) };
}
function merge(list) { let nv = 0, ni = 0; for (const g of list) { nv += g.pos.length; ni += g.idx.length; } const pos = new Float32Array(nv), idx = new Uint32Array(ni); let vo = 0, io = 0; for (const g of list) { pos.set(g.pos, vo); for (let i = 0; i < g.idx.length; i++) idx[io + i] = g.idx[i] + vo / 3; vo += g.pos.length; io += g.idx.length; } return { pos, idx }; }
const scaleGeom = (g, k) => ({ pos: g.pos.map((v) => v * k), idx: g.idx });
/** Truth (1750 mm tall): head top 1750, neck 1500..1570, crotch 850, shoulders (±150 or ±240) at y 1415, T hands at x ±950, hanging hands at y 715, feet flat on y 0. */
function human(arms, dens = 1) {
  const A = Math.round(20 * dens), S = Math.max(1, dens);
  const parts = {};
  parts.Head = capsule([0, 1650, 0], [0, 1650.01, 0], 100, A, 2, Math.round(10 * S));
  parts.Neck = capsule([0, 1480, 0], [0, 1570, 0], 45, A, Math.round(4 * S), Math.round(4 * S));
  parts.Torso = gridBox([0, 1175, 0], [300, 650, 180], Math.round(14 * S));
  parts.LegL = capsule([100, 70, 0], [100, 930, 0], 70, A, Math.round(40 * S), Math.round(5 * S));
  parts.LegR = capsule([-100, 70, 0], [-100, 930, 0], 70, A, Math.round(40 * S), Math.round(5 * S));
  parts.FootL = gridBox([100, 30, 70], [100, 60, 240], Math.round(4 * S)); parts.FootR = gridBox([-100, 30, 70], [100, 60, 240], Math.round(4 * S));
  if (arms === "T") { parts.ArmL = capsule([150, 1415, 0], [910, 1415, 0], 40, A, Math.round(60 * S), Math.round(4 * S)); parts.ArmR = capsule([-150, 1415, 0], [-910, 1415, 0], 40, A, Math.round(60 * S), Math.round(4 * S)); }
  else { parts.ArmL = capsule([240, 1415, 0], [240, 755, 0], 40, A, Math.round(50 * S), Math.round(4 * S)); parts.ArmR = capsule([-240, 1415, 0], [-240, 755, 0], 40, A, Math.round(50 * S), Math.round(4 * S)); }
  return parts;
}
const asOnePart = (parts) => { const g = merge(Object.values(parts)); return { name: "Body", pos: g.pos, idx: g.idx, color: [0.7, 0.7, 0.8], metal: 0.1, rough: 0.6, opacity: 1 }; };
const asModel = (parts) => ({ parts: Object.entries(parts).map(([name, g]) => C.newPart(name, new Float32Array(g.pos), new Uint32Array(g.idx))) });
const H = 1750, near = (a, b, tol) => Math.abs(a - b) <= tol;
const dist = (a, b) => Math.hypot(a[0] - b[0], a[1] - b[1], a[2] - b[2]);

// ---------------------------------------------------------------- 1. landmarks
const tBody = asOnePart(human("T")), dBody = asOnePart(human("down"));
const lmT = R.findLandmarks(tBody), tol = 0.035 * H;
ok("T-pose: height measured", near(lmT.height, H, 1), lmT.height.toFixed(1));
ok("T-pose: head top", dist(lmT.headTop, [0, 1750, 0]) < tol, lmT.headTop.map((v) => v.toFixed(0)));
ok("T-pose: neck base and top", near(lmT.neckBase[1], 1500, tol) && near(lmT.headBase[1], 1570, tol), lmT.neckBase[1].toFixed(0) + "/" + lmT.headBase[1].toFixed(0));
ok("T-pose: crotch", near(lmT.crotch[1], 850, tol), lmT.crotch[1].toFixed(0));
ok("T-pose: shoulders", dist(lmT.shoulderL, [150, 1415, 0]) < tol && dist(lmT.shoulderR, [-150, 1415, 0]) < tol, lmT.shoulderL.map((v) => v.toFixed(0)) + " | " + lmT.shoulderR.map((v) => v.toFixed(0)));
ok("T-pose: hands (extremes in ±x)", dist(lmT.handL, [950, 1415, 0]) < tol && dist(lmT.handR, [-950, 1415, 0]) < tol, lmT.handL.map((v) => v.toFixed(0)) + " | " + lmT.handR.map((v) => v.toFixed(0)));
ok("T-pose: feet (ankles)", dist(lmT.ankleL, [100, 79, 0]) < tol && dist(lmT.ankleR, [-100, 79, 0]) < tol, lmT.ankleL.map((v) => v.toFixed(0)));
ok("T-pose: toes point forward", near(lmT.toeL[2], 190, tol) && near(lmT.toeR[2], 190, tol), lmT.toeL[2].toFixed(0));
ok("T-pose is recognised as a T-pose", lmT.pose === "T-pose", lmT.pose);
const lmD = R.findLandmarks(dBody);
ok("arms down: recognised", lmD.pose === "arms down", lmD.pose);
ok("arms down: shoulders", dist(lmD.shoulderL, [240, 1415, 0]) < tol && dist(lmD.shoulderR, [-240, 1415, 0]) < tol, lmD.shoulderL.map((v) => v.toFixed(0)));
ok("arms down: hands (lowest point of the arm)", dist(lmD.handL, [240, 715, 0]) < tol && dist(lmD.handR, [-240, 715, 0]) < tol, lmD.handL.map((v) => v.toFixed(0)));
ok("arms down: head, neck, crotch, feet", dist(lmD.headTop, [0, 1750, 0]) < tol && near(lmD.neckBase[1], 1500, tol) && near(lmD.crotch[1], 850, tol) && dist(lmD.ankleL, [100, 79, 0]) < tol);
// several parts give the same answer as one part
const lmM = R.findLandmarks(asModel(human("T")));
ok("several parts: same landmarks as one part", dist(lmM.handL, lmT.handL) < 1e-3 && dist(lmM.crotch, lmT.crotch) < 1e-3 && dist(lmM.headTop, lmT.headTop) < 1e-3);
// any size
for (const k of [0.001, 10]) { const g = scaleGeom(merge(Object.values(human("T"))), k), lm = R.findLandmarks({ pos: g.pos, idx: g.idx }); ok("scale ×" + k + ": landmarks follow the size", dist(lm.headTop, [0, 1750 * k, 0]) < tol * k && near(lm.crotch[1], 850 * k, tol * k) && near(lm.handL[0], 950 * k, tol * k), lm.height); }
// not a character
const cube = gridBox([0, 250, 0], [500, 500, 500], 6);
let msg = ""; try { R.findLandmarks({ pos: cube.pos, idx: cube.idx }); } catch (e) { msg = e.message; }
ok("a cube is refused with a plain message", /^This does not look like a standing character: /.test(msg) && msg.length > 60, msg);
const squat = gridBox([0, 350, 0], [500, 700, 300], 6), msg2 = R.isHumanoid({ pos: squat.pos, idx: squat.idx });
ok("a plain upright block (no head, neck or legs) is refused too", !msg2.ok && /head|legs/.test(msg2.message), msg2.message);
ok("isHumanoid gives ok:false + the message", R.isHumanoid({ pos: cube.pos, idx: cube.idx }).ok === false && R.isHumanoid(tBody).ok === true);
const lying = (() => { const g = merge(Object.values(human("T"))); const pos = new Float32Array(g.pos.length); for (let i = 0; i < pos.length; i += 3) { pos[i] = g.pos[i + 1]; pos[i + 1] = -g.pos[i]; pos[i + 2] = g.pos[i + 2]; } return { pos, idx: g.idx }; })();
ok("a character lying on its side is refused", !R.isHumanoid(lying).ok, R.isHumanoid(lying).message);
const ball = capsule([0, 100, 0], [0, 101, 0], 100, 24, 2, 12), pole = capsule([0, 0, 0], [0, 1750, 0], 60, 16, 30, 4);
ok("a ball and a plain pole are refused", !R.isHumanoid({ pos: ball.pos, idx: ball.idx }).ok && !R.isHumanoid({ pos: pole.pos, idx: pole.idx }).ok);
ok("empty input is refused", !R.isHumanoid({ pos: new Float32Array(0), idx: null }).ok && !R.isHumanoid(null).ok);

// ---------------------------------------------------------------- 2. skeleton
const skT = R.buildSkeleton(lmT);
ok("skeleton has 17 joints with sane names", skT.names.length === 17 && new Set(skT.names).size === 17 && ["hips", "spine", "chest", "neck", "head", "shoulder_L", "shoulder_R", "elbow_L", "elbow_R", "wrist_L", "wrist_R", "hip_L", "hip_R", "knee_L", "knee_R", "ankle_L", "ankle_R"].every((k) => skT.names.includes(k)));
ok("every joint has a parent that comes before it (one root)", skT.parent.filter((p) => p < 0).length === 1 && skT.parent.every((p, i) => p < i));
ok("bone lengths are positive and human-sized", skT.lengths.every((l) => l > 0.01 * H && l < 0.5 * H), skT.lengths.map((l) => (l / H).toFixed(2)).join(" "));
ok("left is +x, right is -x, and the sides mirror", skT.pos[5][0] > 0 && skT.pos[11][0] < 0 && near(skT.pos[5][0], -skT.pos[11][0], 2) && near(skT.pos[8][0], -skT.pos[14][0], 2) && near(skT.pos[6][1], skT.pos[12][1], 1));
ok("elbow lies between shoulder and wrist; knee between hip and ankle", skT.pos[6][0] > skT.pos[5][0] && skT.pos[6][0] < skT.pos[7][0] && skT.pos[9][1] < skT.pos[8][1] && skT.pos[9][1] > skT.pos[10][1]);

// ---------------------------------------------------------------- 3. skin weights
const t0 = Date.now(), wT = R.skinWeights(tBody, skT), tW = Date.now() - t0;
const nV = tBody.pos.length / 3;
let badSum = 0, nonFinite = 0, neg = 0, maxInf = 0;
for (let i = 0; i < nV; i++) { let s = 0, c = 0; for (let k = 0; k < 4; k++) { const w = wT.w[i * 4 + k]; if (!Number.isFinite(w)) nonFinite++; if (w < 0) neg++; if (w > 0) c++; s += w; } if (Math.abs(s - 1) > 1e-5) badSum++; if (c > maxInf) maxInf = c; if (c === 0) badSum++; }
ok("weights sum to 1 on every vertex (" + nV + " vertices)", badSum === 0, "bad " + badSum);
ok("all weights finite and not negative; at most 4 per vertex", nonFinite === 0 && neg === 0 && maxInf <= 4 && wT.stats.zeroWeight === 0, JSON.stringify(wT.stats));
ok("bone indices are valid joints", Array.from(wT.idx).every((j) => j < 17));
const bestJoint = (v) => { let bj = 0, bw = 0; for (let k = 0; k < 4; k++) if (wT.w[v * 4 + k] > bw) { bw = wT.w[v * 4 + k]; bj = wT.idx[v * 4 + k]; } return { name: skT.names[bj], w: bw }; };
const vNear = (x, y, z) => { let bi = 0, bd = Infinity; for (let i = 0; i < nV; i++) { const d = Math.hypot(tBody.pos[i * 3] - x, tBody.pos[i * 3 + 1] - y, tBody.pos[i * 3 + 2] - z); if (d < bd) { bd = d; bi = i; } } return bi; };
const bt = (x, y, z) => bestJoint(vNear(x, y, z));
ok("hand tip follows the wrist, mid-forearm follows the elbow, upper arm the shoulder", bt(950, 1415, 0).name === "wrist_L" && bt(-950, 1415, 0).name === "wrist_R" && bt(660, 1455, 0).name === "elbow_L" && bt(300, 1455, 0).name === "shoulder_L", [bt(950, 1415, 0), bt(660, 1455, 0), bt(300, 1455, 0)].map((b) => b.name).join(","));
ok("head, torso, thigh, shin, foot follow the right bones", bt(0, 1750, 0).name === "head" && ["spine", "chest"].includes(bt(0, 1100, 90).name) && bt(100, 650, 70).name === "hip_L" && bt(-100, 250, 70).name === "knee_R" && bt(100, 30, 190).name === "ankle_L", [bt(0, 1750, 0), bt(0, 1100, 90), bt(100, 650, 70), bt(-100, 250, 70), bt(100, 30, 190)].map((b) => b.name).join(","));
ok("torso next to the shoulder is not pulled by the arm (no leaking)", !/shoulder|elbow|wrist/.test(bt(140, 1100, 40).name) && !/shoulder|elbow|wrist/.test(bt(140, 1300, 90).name), bt(140, 1100, 40).name + "," + bt(140, 1300, 90).name);
console.log("   skin weights: " + nV + " vertices in " + tW + " ms");

// ---------------------------------------------------------------- 4. pose
function riggedPart(parts, name) { const m = asModel(parts); const t = { parts: m.parts }; const r = R.autoRigParts(m.parts); return { m, r }; }
const rg = (() => { const p = { name: "Body", pos: new Float32Array(tBody.pos), idx: tBody.idx, color: [1, 1, 1] }; R.autoRigParts([p]); return p; })();
ok("autoRigParts stores a compact rig on the part", rg.rig && rg.rig.joints.length === 17 && rg.rig.rest instanceof Float32Array && rg.rig.rest.length === rg.pos.length && rg.rig.weights.idx.length === nV * 4 && rg.rig.weights.w.length === nV * 4 && rg.rig.parent.length === 17);
const rest = new Float32Array(rg.rig.rest), posedA = R.pose(rg, rg.rig, { elbow_L: [0, -90, 0] }), jE = rg.rig.joints[6].pos, rotY = (v, deg) => { const f = deg * Math.PI / 180, c = Math.cos(f), s = Math.sin(f); return [v[0] * c + v[2] * s, v[1], -v[0] * s + v[2] * c]; };
ok("pose keeps vertex count and triangle indices", posedA.length === rest.length && rg.idx === tBody.idx && rg.idx.length === tBody.idx.length);
let worst = 0, cnt = 0, mid = 0; const hipJ = rg.rig.joints[0].pos;
for (let i = 0; i < nV; i++) { const x = rest[i * 3], y = rest[i * 3 + 1], z = rest[i * 3 + 2]; if (x > 880 && y > 1300 && y < 1530) { const v = rotY([x - jE[0], y - jE[1], z - jE[2]], -90), e = Math.hypot(jE[0] + v[0] - posedA[i * 3], jE[1] + v[1] - posedA[i * 3 + 1], jE[2] + v[2] - posedA[i * 3 + 2]); worst = Math.max(worst, e); cnt++; } }
ok("a 90° elbow bend puts the hand vertices where the maths says (" + cnt + " vertices)", cnt > 100 && worst < 2, "max error " + worst.toFixed(3) + " mm");
const wristRest = rg.rig.joints[7].pos, wristExpect = (() => { const v = rotY([wristRest[0] - jE[0], 0, wristRest[2] - jE[2]], -90); return [jE[0] + v[0], wristRest[1], jE[2] + v[2]]; })();
ok("the hand really swings forward (+z) by the forearm length", wristExpect[2] - jE[2] > 0.1 * H && near(wristExpect[0], jE[0], 1e-6) && (() => { let bi = vNear(950, 1415, 0), got = [posedA[bi * 3], posedA[bi * 3 + 1], posedA[bi * 3 + 2]]; return got[2] > 0.2 * H && near(got[0], jE[0], 45); })(), "wrist → z=" + (wristExpect[2]).toFixed(0));
let hipMove = 0, hipN = 0, otherMove = 0; for (let i = 0; i < nV; i++) { const dx = rest[i * 3] - hipJ[0], dy = rest[i * 3 + 1] - hipJ[1], dz = rest[i * 3 + 2] - hipJ[2], mv = Math.hypot(posedA[i * 3] - rest[i * 3], posedA[i * 3 + 1] - rest[i * 3 + 1], posedA[i * 3 + 2] - rest[i * 3 + 2]); if (Math.hypot(dx, dy, dz) < 250) { hipMove = Math.max(hipMove, mv); hipN++; } if (rest[i * 3] < 0 || rest[i * 3 + 1] < 1000) otherMove = Math.max(otherMove, mv); }
ok("vertices near the hip move less than 1 mm (" + hipN + " vertices)", hipN > 200 && hipMove < 1, hipMove.toExponential(2) + " mm");
ok("the other arm, both legs and the head do not move", otherMove < 1e-3 && (() => { let m = 0; for (let i = 0; i < nV; i++) if (rest[i * 3 + 1] > 1560) m = Math.max(m, Math.abs(posedA[i * 3 + 2] - rest[i * 3 + 2])); return m < 1e-3; })(), otherMove.toExponential(1));
const back = R.pose(rg, rg.rig, {}); let rt = 0; for (let i = 0; i < rest.length; i++) rt = Math.max(rt, Math.abs(back[i] - rest[i]));
ok("rest pose round trip is exact", rt < 1e-4, "max error " + rt + " mm");
let acc = rest; for (let i = 0; i < 40; i++) acc = R.pose(rg, rg.rig, i % 2 ? { elbow_L: [0, -70, 0], knee_R: [50, 0, 0] } : { shoulder_R: [0, 0, 60] }); const last = R.pose(rg, rg.rig, {}); let rt2 = 0; for (let i = 0; i < rest.length; i++) rt2 = Math.max(rt2, Math.abs(last[i] - rest[i]));
ok("posing 40 times then back to rest leaves no drift", rt2 < 1e-4, rt2);
const mirror = R.pose(rg, rg.rig, { elbow_L: [0, -60, 20], shoulder_L: [10, -20, -40], knee_L: [40, 0, 0], hip_L: [-20, 10, 5] }), mirror2 = R.pose(rg, rg.rig, { elbow_R: [0, -60, 20], shoulder_R: [10, -20, -40], knee_R: [40, 0, 0], hip_R: [-20, 10, 5] });
let mm = 0, pairs = 0; { const key = (x, y, z) => Math.round(x * 4) + "," + Math.round(y * 4) + "," + Math.round(z * 4), idxByKey = new Map(); for (let i = 0; i < nV; i++) idxByKey.set(key(rest[i * 3], rest[i * 3 + 1], rest[i * 3 + 2]), i); for (let i = 0; i < nV; i += 3) { if (!(Math.abs(rest[i * 3]) > 300 || rest[i * 3 + 1] < 700 || rest[i * 3 + 1] > 1560)) continue; /* arms, lower legs and head only: the torso/pelvis blend follows the triangle layout, which is not mirror-symmetric */ const j = idxByKey.get(key(-rest[i * 3], rest[i * 3 + 1], rest[i * 3 + 2])); if (j === undefined) continue; pairs++; mm = Math.max(mm, Math.abs(mirror[i * 3] + mirror2[j * 3]), Math.abs(mirror[i * 3 + 1] - mirror2[j * 3 + 1]), Math.abs(mirror[i * 3 + 2] - mirror2[j * 3 + 2])); } }
const jwL = R.jointWorld(rg.rig, { elbow_L: [0, -60, 20], shoulder_L: [10, -20, -40], knee_L: [40, 0, 0], hip_L: [-20, 10, 5] }), jwR = R.jointWorld(rg.rig, { elbow_R: [0, -60, 20], shoulder_R: [10, -20, -40], knee_R: [40, 0, 0], hip_R: [-20, 10, 5] }); let jm = 0; for (let j = 0; j < 17; j++) { const o = R.JOINTS.indexOf(R.JOINTS[j].endsWith("_L") ? R.JOINTS[j].replace("_L", "_R") : R.JOINTS[j].replace("_R", "_L")); const a = jwL.pos[j], b = jwR.pos[o]; jm = Math.max(jm, Math.abs(a[0] + b[0]), Math.abs(a[1] - b[1]), Math.abs(a[2] - b[2])); }
ok("the same numbers on the right side give the mirror image (joints exactly; " + pairs + " arm/leg/head vertex pairs)", pairs > 500 && mm < 1 && jm < 1e-6, "max difference " + mm.toFixed(4) + " mm, joints " + jm.toExponential(1));
const preset = (nm) => R.pose(rg, rg.rig, R.presetAngles(nm)), maxMove = (p) => { let m = 0; for (let i = 0; i < rest.length; i++) m = Math.max(m, Math.abs(p[i] - rest[i])); return m; };
const aP = preset("A-pose"), upP = preset("Arms up"), wk = preset("Walk"), tP = preset("T-pose (rest)");
const handIdx = vNear(950, 1415, 0);
ok("presets: T-pose is rest; A-pose lowers the hand; Arms up raises it; Walk moves legs", maxMove(tP) === 0 && aP[handIdx * 3 + 1] < 1415 - 300 && upP[handIdx * 3 + 1] > 1415 + 300 && maxMove(wk) > 100, "A-pose hand y " + aP[handIdx * 3 + 1].toFixed(0) + ", up " + upP[handIdx * 3 + 1].toFixed(0));
ok("presets: A-pose is symmetric", (() => { const r = vNear(-950, 1415, 0); return near(aP[r * 3 + 1], aP[handIdx * 3 + 1], 1) && near(aP[r * 3], -aP[handIdx * 3], 1); })());
let bad = ""; try { R.pose(rg, rg.rig, { tail: [0, 0, 1] }); } catch (e) { bad = e.message; } ok("an unknown joint is refused in plain words", /Unknown joint "tail"/.test(bad), bad);
// quality of a 45° bend: each joint on its own (what a person does with one slider), measured against the rest shape
const bends = { "left elbow": { elbow_L: [0, -45, 0] }, "left knee": { knee_L: [45, 0, 0] }, "right shoulder": { shoulder_R: [0, 0, -45] }, "left hip": { hip_L: [-45, 0, 0] }, "neck": { neck: [0, 45, 0] } }; let qWorst = { f: 0, s: 0, m: 9 };
for (const [nm, a] of Object.entries(bends)) { const q = R.poseQuality(rest, R.pose(rg, rg.rig, a), rg.idx); console.log("   45° " + nm + ": " + q.flipped + " of " + q.measured + " triangles flipped, longest edge ×" + q.maxEdgeStretch.toFixed(2) + ", shortest ×" + q.minEdgeRatio.toFixed(2)); qWorst = { f: Math.max(qWorst.f, q.flippedFraction), s: Math.max(qWorst.s, q.maxEdgeStretch), m: Math.min(qWorst.m, q.minEdgeRatio) }; }
ok("45° bends: no flipped triangles, edges stay between ×0.45 and ×2.0 (usual for skinning with this mesh)", qWorst.f < 0.005 && qWorst.s < 2.0 && qWorst.m > 0.45, JSON.stringify(qWorst));

// ---------------------------------------------------------------- 5. operations: replay, undo-safe copies, clear, refusal
const model0 = asModel(human("T")), allT = { part: "all" };
const m1 = C.applyOps(model0, [{ op: "rig_auto", target: allT }]);
ok("rig_auto on several parts rigs every part and keeps the originals untouched", m1.parts.every((p) => p.rig && p.rig.joints.length === 17) && model0.parts.every((p) => !p.rig));
const m2 = C.applyOps(m1, [{ op: "rig_pose", target: allT, preset: "Arms up" }]);
ok("rig_pose bakes the pose into the mesh (parts move)", m2.parts.find((p) => p.name === "ArmL").pos.some((v, i) => Math.abs(v - m1.parts.find((p) => p.name === "ArmL").pos[i]) > 100) && m2.parts.every((p, i) => p.pos.length === m1.parts[i].pos.length && p.idx.length === m1.parts[i].idx.length));
ok("the earlier model snapshot is not changed by a later pose (undo-safe)", m1.parts.every((p) => Math.abs(p.pos.reduce((a, v, i) => a + Math.abs(v - p.rig.rest[i]), 0)) === 0));
const m3 = C.applyOps(m2, [{ op: "rig_pose", target: allT, angles: { elbow_L: [0, -30, 0] } }]), m3b = C.applyOps(m1, [{ op: "rig_pose", target: allT, angles: { elbow_L: [0, -30, 0] } }]);
ok("a second pose starts from the rest pose, not from the previous pose", m3.parts.every((p, i) => p.pos.every((v, k) => v === m3b.parts[i].pos[k])));
const replay = C.applyOps(model0, [{ op: "rig_auto", target: allT }, { op: "rig_pose", target: allT, preset: "Arms up" }]);
ok("replaying the saved operations gives the same mesh (versions / undo / redo / Team)", replay.parts.every((p, i) => p.pos.every((v, k) => v === m2.parts[i].pos[k])));
const m4 = C.applyOps(m3, [{ op: "rig_clear", target: allT }]);
let clr = 0; m4.parts.forEach((p, i) => { for (let k = 0; k < p.pos.length; k++) clr = Math.max(clr, Math.abs(p.pos[k] - model0.parts[i].pos[k])); });
ok("rig_clear restores the original and removes the rig", clr < 1e-4 && m4.parts.every((p) => !p.rig), "max error " + clr);
ok("the rig survives the core's part copy (cloneModel)", C.cloneModel ? C.cloneModel(m1).parts.every((p) => p.rig && p.rig.rest.length === p.pos.length) : (() => { const c = C.applyOps(m1, [{ op: "rename_part", target: { part: "Head" }, name: "Head2" }]); return c.parts.every((p) => p.rig); })());
ok("renaming or colouring keeps the rig and pose still works", (() => { const c = C.applyOps(m1, [{ op: "color", target: { part: "Torso" }, hex: "#ff0000" }, { op: "rig_pose", target: allT, preset: "A-pose" }]); return c.parts.every((p) => p.rig); })());
let err = ""; try { C.applyOps(model0, [{ op: "rig_pose", target: allT, preset: "A-pose" }]); } catch (e) { err = e.message; }
ok("posing a part with no rig says so", /no skeleton yet/i.test(err), err);
let err2 = ""; try { C.applyOps({ parts: [C.newPart("Box", cube.pos, cube.idx)] }, [{ op: "rig_auto", target: allT }]); } catch (e) { err2 = e.message; }
ok("rig_auto refuses a cube with the plain message", /This does not look like a standing character/.test(err2), err2);
let err3 = ""; try { C.applyOps(m1, [{ op: "move", target: { part: "ArmL" }, x: 50 }, { op: "rig_pose", target: allT, preset: "A-pose" }]); } catch (e) { err3 = e.message; }
ok("posing after the model was edited (moved) is refused, not corrupted", /Run Auto-rig again/.test(err3), err3);
let err4 = ""; try { C.applyOps(m1, [{ op: "mesh_move", target: { part: "ArmL" }, verts: [5], d: [0, 40, 0] }, { op: "rig_pose", target: allT, preset: "A-pose" }]); } catch (e) { err4 = e.message; }
{ const q = JSON.parse(JSON.stringify({ x: 1 })); void q; const pp = C.cloneModel ? C.cloneModel(m1).parts[0] : m1.parts[0]; const pos2 = new Float32Array(pp.pos); pos2[3] += 40; ok("a one-point edit after rigging is noticed (rig is out of date)", !R.rigFresh(Object.assign({}, pp, { pos: pos2 })) && R.rigFresh(pp)); }
ok("validateOps checks pose input", C.validateOp({ op: "rig_pose", angles: { tail: [0, 0, 1] } }, null) !== null && C.validateOp({ op: "rig_pose", preset: "Dance" }, null) !== null && C.validateOp({ op: "rig_pose", angles: { elbow_L: [0, -90, 0] } }, null) === null && C.validateOp({ op: "rig_pose", preset: "walk" }, null) === null && C.validateOp({ op: "rig_pose" }, null) !== null);
ok("rig ops are listed with their documentation", ["rig_auto", "rig_pose", "rig_clear"].every((k) => C.OPS[k] && C.OPS[k].doc.length > 40));
// rigging again after a pose uses the rest shape
const again = C.applyOps(m2, [{ op: "rig_auto", target: allT }]);
ok("running Auto-rig again on a posed character re-rigs from its rest shape", again.parts.every((p, i) => p.rig.rest.every((v, k) => v === m1.parts[i].rig.rest[k])));
// a part with doubled vertices (stored per face, like STL) still moves without cracks
ok("posing does not crack welded seams (same place → same weights)", (() => { const g = merge(Object.values(human("T"))); const pos = new Float32Array(g.idx.length * 3); for (let i = 0; i < g.idx.length; i++) { pos[i * 3] = g.pos[g.idx[i] * 3]; pos[i * 3 + 1] = g.pos[g.idx[i] * 3 + 1]; pos[i * 3 + 2] = g.pos[g.idx[i] * 3 + 2]; } const p = { name: "Soup", pos, idx: null }; R.autoRigParts([p]); const o = R.pose(p, p.rig, { elbow_L: [0, -70, 0], shoulder_R: [0, 30, -40], knee_R: [40, 0, 0] }); const seen = new Map(); let maxGap = 0; for (let i = 0; i < pos.length / 3; i += 1) { const k = pos[i * 3] + "," + pos[i * 3 + 1] + "," + pos[i * 3 + 2]; const prev = seen.get(k); if (prev === undefined) seen.set(k, i); else maxGap = Math.max(maxGap, Math.hypot(o[i * 3] - o[prev * 3], o[i * 3 + 1] - o[prev * 3 + 1], o[i * 3 + 2] - o[prev * 3 + 2])); } return maxGap < 1e-6 && seen.size < pos.length / 3 * 0.5; })());

// ---------------------------------------------------------------- 6. speed on a big mesh
const big = asOnePart(human("T", 5.5)), bigV = big.pos.length / 3;
const tb0 = Date.now(), bigRig = { name: "Big", pos: new Float32Array(big.pos), idx: big.idx }; R.autoRigParts([bigRig]); const tBig = Date.now() - tb0;
const tp0 = Date.now(); R.pose(bigRig, bigRig.rig, R.presetAngles("Walk")); const tPose = Date.now() - tp0;
console.log("   big mesh: " + bigV + " vertices, " + big.idx.length / 3 + " triangles; auto-rig " + tBig + " ms, one pose " + tPose + " ms");
ok("auto-rig of a " + bigV + "-vertex mesh takes under 8 s", bigV >= 190000 && tBig < 8000, tBig + " ms");
ok("posing the big mesh takes under 1 s and keeps weights valid", tPose < 1000 && bigRig.rig.weights.w.every((v) => Number.isFinite(v)) && bigRig.rig.weights.idx.length === bigV * 4);

// ---------------------------------------------------------------- 7. browser smoke test (optional)
(async () => {
  let chromium; try { ({ chromium } = require("playwright")); } catch { console.log("   (Playwright not available: browser smoke test skipped)"); return finish(); }
  const fs = require("fs"), http = require("http");
  const srv = http.createServer((q, s) => { const f = path.join(root, decodeURIComponent(q.url.split("?")[0])); if (q.url === "/") { s.setHeader("content-type", "text/html"); return s.end(PAGE); } fs.readFile(f, (e, d) => { if (e) { s.statusCode = 404; return s.end(); } s.setHeader("content-type", f.endsWith(".js") ? "text/javascript" : "text/plain"); s.end(d); }); });
  await new Promise((r) => srv.listen(0, "127.0.0.1", r)); const port = srv.address().port;
  const PAGE = `<!doctype html><html><head><meta charset="utf-8"><script type="importmap">{"imports":{"three":"https://cdn.jsdelivr.net/npm/three@0.186.1/build/three.module.js"}}</script></head><body style="background:#07050E">
<div id="host" style="width:600px;height:400px"></div>
<script src="/app/mesh3d-core.js"></script><script src="/app/mesh3d-ext.js"></script><script src="/app/mesh3d-rig.js"></script>
<script type="module">import * as THREE from "three"; window.THREE = THREE;
const C = window.SyokMesh3DCore, scene = new THREE.Scene(); const V = { scene, dirty: false };
const S = { hist: { model: null, apply(ops) { this.model = C.applyOps(this.model, C.stampNew ? C.stampNew(ops) : ops); } }, selected: null };
window.__S = S; window.__V = V; window.__ops = []; window.__notes = [];
window.__api = { S, V, three: async () => THREE, setNote: (t, k) => window.__notes.push(t), render() {} };
window.__ctx = { run(ops) { try { for (const o of ops) { const e = C.validateOp(o, S.hist.model); if (e) { window.__notes.push(e); return false; } } S.hist.apply(ops); window.__ops.push(...ops.map((o) => o.op)); return true; } catch (e) { window.__notes.push(e.message); return false; } }, needModel() { return window.__api; }, needSel() { return window.__api; }, tgt() { return { part: "all" }; }, esc: (s) => s };
window.__ready = true;</script></body></html>`;
  const browser = await chromium.launch(); const page = await browser.newPage(); const errors = [];
  page.on("pageerror", (e) => errors.push(e.message)); page.on("console", (m) => { if (m.type() === "error" && !/Failed to load resource/.test(m.text())) errors.push(m.text()); });
  const t0 = Date.now();
  try {
    await page.goto("http://127.0.0.1:" + port + "/"); await page.waitForFunction("window.__ready === true", null, { timeout: 60000 });
    const model = asModel(human("T")); const payload = model.parts.map((p) => ({ name: p.name, pos: Array.from(p.pos), idx: Array.from(p.idx) }));
    await page.evaluate((pl) => { const C = window.SyokMesh3DCore; window.__S.hist.model = { parts: pl.map((p) => C.newPart(p.name, new Float32Array(p.pos), new Uint32Array(p.idx))) }; }, payload);
    ok("browser: the menu item is registered once (Tools → Auto-rig and pose)", await page.evaluate(() => { const E = window.SyokMesh3DExt; return E.items.filter((i) => i.id === "auto-rig").length === 1 && /Auto-rig and pose/.test(E.items.find((i) => i.id === "auto-rig").label) && E.items.find((i) => i.id === "auto-rig").menu === "Tools" && typeof E.acts["auto-rig"] === "function"; }));
    await page.evaluate(() => window.SyokMesh3DExt.acts["auto-rig"](window.__api, window.__ctx));
    ok("browser: the panel opens, with controls for 17 joints × 3 angles", await page.evaluate(() => { const p = document.querySelector(".m3rig"); return !!p && p.querySelectorAll('input[type=range]').length === 51 && /Auto-rig and pose/.test(p.textContent); }));
    ok("browser: panel text is 13.5px or smaller and sliders are disabled before rigging", await page.evaluate(() => { const p = document.querySelector(".m3rig"); return [...p.querySelectorAll("*")].every((e) => parseFloat(getComputedStyle(e).fontSize) <= 13.5) && [...p.querySelectorAll("input[type=range]")].every((i) => i.disabled); }));
    await page.evaluate(() => [...document.querySelectorAll(".m3rig button")].find((b) => /Build the skeleton/.test(b.textContent)).click());
    await page.waitForFunction("window.__S.hist.model.parts.every((p) => p.rig)", null, { timeout: 30000 });
    await page.waitForFunction("document.querySelector('.m3rig').textContent.includes('Skeleton ready')", null, { timeout: 5000 });
    ok("browser: Build the skeleton rigs the model and unlocks the sliders", await page.evaluate(() => [...document.querySelectorAll('.m3rig input[type=range]')].every((i) => !i.disabled) && window.__ops.includes("rig_auto")));
    await page.waitForFunction("window.__V.scene.children.some((c) => c.name === 'syok-rig-overlay')", null, { timeout: 5000 });
    ok("browser: the skeleton is drawn in the scene (lines + 17 joint spheres)", await page.evaluate(() => { const g = window.__V.scene.children.find((c) => c.name === "syok-rig-overlay"); return g.children.filter((c) => c.isMesh).length === 17 && g.children.some((c) => c.isLineSegments); }));
    const before = await page.evaluate(() => (() => { const p = window.__S.hist.model.parts.find((q) => q.name === "ArmL"); let bi = 0; for (let i = 0; i < p.pos.length; i += 3) if (p.pos[i] > p.pos[bi]) bi = i; return [bi, ...Array.from(p.pos.slice(bi, bi + 3))]; })());
    await page.evaluate(() => [...document.querySelectorAll(".m3rig button")].find((b) => b.textContent === "Arms up").click());
    const after = await page.evaluate((bi) => { const p = window.__S.hist.model.parts.find((q) => q.name === "ArmL"); return [bi, ...Array.from(p.pos.slice(bi, bi + 3))]; }, before[0]);
    ok("browser: the Arms up preset poses the mesh", Math.hypot(...after.slice(1).map((v, i) => v - before[i + 1])) > 300 && await page.evaluate(() => window.__ops.includes("rig_pose")), JSON.stringify(await page.evaluate(() => window.__notes)));
    await page.waitForTimeout(900);
    ok("browser: sliders follow the pose", await page.evaluate(() => { const r = [...document.querySelectorAll(".m3rig .jr")].find((e) => /Left shoulder/.test(e.textContent)); return r.querySelectorAll("input")[2].value === "80"; }));
    await page.evaluate(() => [...document.querySelectorAll(".m3rig button")].find((b) => b.textContent === "Reset pose").click());
    ok("browser: Reset pose brings the mesh back exactly", await page.evaluate((b) => { const p = window.__S.hist.model.parts.find((q) => q.name === "ArmL"); return [1, 2, 3].every((i) => p.pos[b[0] + i - 1] === b[i]); }, before));
    await page.keyboard.press("Escape");
    ok("browser: Esc closes the panel and removes the skeleton from the scene", await page.evaluate(() => !document.querySelector(".m3rig") && !window.__V.scene.children.some((c) => c.name === "syok-rig-overlay")));
    ok("browser: no page errors", errors.length === 0, errors.join(" | "));
    console.log("   browser smoke test: " + (Date.now() - t0) + " ms");
  } catch (e) { console.error("FAIL browser smoke test: " + e.message + (errors.length ? " | " + errors.join(" | ") : "")); await browser.close(); srv.close(); process.exit(1); }
  await browser.close(); srv.close(); finish();
})();
function finish() { console.log("feature-rig: all " + n + " checks passed"); }
