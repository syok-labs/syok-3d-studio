/*
 * Syok AI — 🧊 3D Studio: "🏃 Movements…" (Tools menu) — a library of ready-made movements for a character with a skeleton (mesh3d-rig.js).
 * Written for this studio, MIT licence; standard skeletal-animation maths, nothing copied from another tool. The movement DATA in app/motions/ was made
 * from Quaternius' "Universal Animation Library" 1 and 2 (free Standard versions, CC0 1.0): see NOTICE-motions.md and tools/motions/convert.cjs.
 *
 *   CATALOG                       every movement: id, group, plain name, loop; the converter reads the same list, so names and data cannot drift apart
 *   loadClip(id)                  the data of one movement (its group's file is fetched from this site the first time it is needed)
 *   retarget(clip, rig, opts)     that movement for ONE character → { frames, rot (local quaternions), root (mm) }
 *   sceneOf(model, opts)          Promise of { skeleton, skins, clips } for exporters (GLB here, FBX elsewhere), or null when nothing is rigged
 *   toGlb(bytes, model)           takes a finished GLB of the model and adds the skeleton, the skin and one animation per movement
 *   keepRig(bytes, model)         the same without the animations (for the autosave copy: small, needs no data file)
 *   readBack(bytes, model)        gives a model opened from such a file its skeleton, pose and movements back
 * Edit operations (replayable: undo, redo, versions, Team): motion_add, motion_remove. A movement is kept on the rigged parts by name + settings
 * (part.moves = [{ id, spot, speed, loop }]), never as baked numbers.
 *
 * How a movement is fitted to a character (the same rule for every movement and every character):
 *   1. The data holds, for each of our 17 joints, how far the source figure has turned AWAY FROM ITS OWN REST POSE, about the world's axes.
 *   2. A limb of the character may rest in another direction (T-pose, A-pose, arms down). `alignment` turns each limb from the character's own rest
 *      direction to the source's rest direction first; then the source's turn is applied. So a limb always ends up pointing where the source's points.
 *      Trunk, neck, head and feet keep the character's own posture (they are only turned, never aligned).
 *   3. Distances travelled are scaled by leg length.
 *   4. Floor: the data also says how high the lowest point of each foot and of the whole body is. The character is lifted or lowered so that ITS lowest
 *      point is at that height (scaled), then each leg is corrected with two-bone IK so that each foot is too. The knee always bends forward.
 */
(function (root) {
  "use strict";
  const IS_NODE = typeof process !== "undefined" && !!(process.versions && process.versions.node) && typeof window === "undefined";
  const SCRIPT_URL = typeof document !== "undefined" && document.currentScript && document.currentScript.src ? document.currentScript.src : "";
  const req = (n) => { try { return typeof require !== "undefined" ? require(n) : null; } catch (e) { return null; } };
  const C = root.SyokMesh3DCore || req("./mesh3d-core.js");
  const Rig = root.SyokMesh3DRig || req("./mesh3d-rig.js");
  const JN = Rig.JOINTS.length, PAR = Rig.PARENT, J = {}; Rig.JOINTS.forEach((n, i) => { J[n] = i; });
  const FPS = 30, MAX_MOVES = 10;

  // ------------------------------------------------------------------ the list of movements: [id, name, source file, source clip, loop]
  const GROUPS = [
    ["everyday", "Everyday", [
      ["stand", "Stand and breathe", 1, "Idle_Loop", 1], ["talk", "Stand and talk", 1, "Idle_Talking_Loop", 1], ["fold-arms", "Stand with folded arms", 2, "Idle_FoldArms_Loop", 1],
      ["phone", "Talk on the phone", 2, "Idle_TalkingPhone_Loop", 1], ["yes", "Thumbs up (yes)", 2, "Yes", 0], ["no", "Shake head no", 2, "Idle_No_Loop", 1],
      ["lean", "Lean on a railing", 2, "Idle_Rail_Loop", 1], ["lean-call", "Lean on a railing and call", 2, "Idle_Rail_Call", 0],
      ["torch", "Hold up a torch", 1, "Idle_Torch_Loop", 1], ["lantern", "Hold up a lantern", 2, "Idle_Lantern_Loop", 1],
      ["use", "Reach out and use something", 1, "Interact", 0], ["pick-up", "Pick up from a table", 1, "PickUp_Table", 0], ["eat", "Eat or drink", 2, "Consume", 0], ["open-chest", "Open a chest", 2, "Chest_Open", 0]]],
    ["walk", "Walk, run and swim", [
      ["walk", "Walk", 1, "Walk_Loop", 1], ["walk-formal", "Walk formally", 1, "Walk_Formal_Loop", 1], ["walk-carry", "Walk carrying something", 2, "Walk_Carry_Loop", 1],
      ["jog", "Jog", 1, "Jog_Fwd_Loop", 1], ["sprint", "Sprint", 1, "Sprint_Loop", 1], ["sneak", "Sneak", 1, "Crouch_Fwd_Loop", 1],
      ["zombie-walk", "Zombie walk", 2, "Zombie_Walk_Fwd_Loop", 1], ["swim", "Swim", 1, "Swim_Fwd_Loop", 1], ["tread-water", "Tread water", 1, "Swim_Idle_Loop", 1]]],
    ["jump", "Jump and climb", [
      ["jump-start", "Jump: take off", 1, "Jump_Start", 0], ["jump-air", "Jump: in the air", 1, "Jump_Loop", 1], ["jump-land", "Jump: land", 1, "Jump_Land", 0],
      ["ninja-start", "Ninja jump: take off", 2, "NinjaJump_Start", 0], ["ninja-air", "Ninja jump: in the air", 2, "NinjaJump_Idle_Loop", 1], ["ninja-land", "Ninja jump: land", 2, "NinjaJump_Land", 0],
      ["roll", "Forward roll", 1, "Roll", 0], ["climb", "Climb onto a ledge (1 m)", 2, "ClimbUp_1m", 0],
      ["slide-start", "Slide: go down", 2, "Slide_Start", 0], ["slide", "Slide", 2, "Slide_Loop", 1], ["slide-end", "Slide: get up", 2, "Slide_Exit", 0]]],
    ["fight", "Fight and magic", [
      ["jab", "Punch: jab", 1, "Punch_Jab", 0], ["cross", "Punch: cross", 1, "Punch_Cross", 0], ["hook", "Punch: hook", 2, "Melee_Hook", 0], ["hook-back", "Punch: hook, step back", 2, "Melee_Hook_Rec", 0],
      ["hit-chest", "Get hit in the chest", 1, "Hit_Chest", 0], ["hit-head", "Get hit on the head", 1, "Hit_Head", 0], ["knockback", "Get knocked back", 2, "Hit_Knockback", 0], ["defeated", "Fall down defeated", 1, "Death01", 0],
      ["sword-ready", "Sword: ready", 1, "Sword_Idle", 1], ["sword-lunge", "Sword: lunge", 1, "Sword_Attack", 0], ["sword-a", "Sword: swing 1", 2, "Sword_Regular_A", 0], ["sword-a-back", "Sword: swing 1, step back", 2, "Sword_Regular_A_Rec", 0],
      ["sword-b", "Sword: swing 2", 2, "Sword_Regular_B", 0], ["sword-b-back", "Sword: swing 2, step back", 2, "Sword_Regular_B_Rec", 0], ["sword-c", "Sword: swing 3", 2, "Sword_Regular_C", 0],
      ["sword-combo", "Sword: three swings", 2, "Sword_Regular_Combo", 0], ["sword-heavy", "Sword: heavy swings", 2, "Sword_Heavy_Combo", 0], ["sword-dash", "Sword: dash", 2, "Sword_Dash", 0], ["sword-block", "Sword: block", 2, "Sword_Block", 0],
      ["shield", "Shield: guard", 2, "Idle_Shield_Loop", 1], ["shield-break", "Shield: guard broken", 2, "Idle_Shield_Break", 0], ["shield-bash", "Shield: bash", 2, "Shield_OneShot", 0], ["shield-dash", "Shield: dash", 2, "Shield_Dash", 0],
      ["throw", "Throw overhand", 2, "OverhandThrow", 0],
      ["spell-start", "Spell: raise the hand", 1, "Spell_Simple_Enter", 0], ["spell-hold", "Spell: hold", 1, "Spell_Simple_Idle_Loop", 1], ["spell-cast", "Spell: cast", 1, "Spell_Simple_Shoot", 0], ["spell-end", "Spell: lower the hand", 1, "Spell_Simple_Exit", 0],
      ["zombie-stand", "Zombie: stand", 2, "Zombie_Idle_Loop", 1], ["zombie-scratch", "Zombie: scratch", 2, "Zombie_Scratch", 0]]],
    ["sit", "Sit, crouch and lie", [
      ["sit-down", "Sit down", 1, "Sitting_Enter", 0], ["sit", "Sit", 1, "Sitting_Idle_Loop", 1], ["sit-talk", "Sit and talk", 1, "Sitting_Talking_Loop", 1], ["stand-up", "Stand up from a chair", 1, "Sitting_Exit", 0],
      ["crouch", "Crouch and wait", 1, "Crouch_Idle_Loop", 1], ["get-up", "Get up from lying down", 2, "LayToIdle", 0]]],
    ["dance", "Dance", [["dance", "Dance", 1, "Dance_Loop", 1]]],
    ["work", "Work", [
      ["fix", "Kneel and fix something", 1, "Fixing_Kneeling", 0], ["drive", "Drive", 1, "Driving_Loop", 1], ["push", "Push something heavy", 1, "Push_Loop", 1], ["chop", "Chop a tree", 2, "TreeChopping_Loop", 1],
      ["plant", "Plant a seed", 2, "Farm_PlantSeed", 0], ["water", "Water the plants", 2, "Farm_Watering", 0], ["harvest", "Harvest", 2, "Farm_Harvest", 0]]],
  ];
  const CATALOG = [], BY_ID = new Map();
  for (const [g, gl, list] of GROUPS) for (const [id, name, lib, src, loop] of list) { const e = { id, name, group: g, groupLabel: gl, lib, src, loop: !!loop }; CATALOG.push(e); BY_ID.set(id, e); }
  const plain = (s) => String(s || "").toLowerCase().replace(/[^a-z0-9]+/g, " ").trim();
  /** An id, or the plain name in any spelling ("Walk", "sword: lunge") → the catalogue entry, or null. */
  function find(what) { const k = plain(what); if (!k) return null; return BY_ID.get(String(what).trim().toLowerCase()) || CATALOG.find((e) => plain(e.name) === k || plain(e.id) === k) || null; }

  // ------------------------------------------------------------------ small maths (quaternions are [x, y, z, w])
  const clamp = (v, a, b) => Math.min(b, Math.max(a, v));
  const sub = (a, b) => [a[0] - b[0], a[1] - b[1], a[2] - b[2]], add = (a, b) => [a[0] + b[0], a[1] + b[1], a[2] + b[2]], mulS = (a, k) => [a[0] * k, a[1] * k, a[2] * k], dot = (a, b) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2], len = (a) => Math.hypot(a[0], a[1], a[2]);
  const cross = (a, b) => [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]];
  const unit = (a) => { const l = len(a); return l > 1e-12 ? mulS(a, 1 / l) : [0, 0, 0]; };
  const qMul = (a, b) => [a[3] * b[0] + a[0] * b[3] + a[1] * b[2] - a[2] * b[1], a[3] * b[1] - a[0] * b[2] + a[1] * b[3] + a[2] * b[0], a[3] * b[2] + a[0] * b[1] - a[1] * b[0] + a[2] * b[3], a[3] * b[3] - a[0] * b[0] - a[1] * b[1] - a[2] * b[2]];
  const qInv = (q) => [-q[0], -q[1], -q[2], q[3]];
  const qNorm = (q) => { const l = Math.hypot(q[0], q[1], q[2], q[3]) || 1; return [q[0] / l, q[1] / l, q[2] / l, q[3] / l]; };
  const qRot = (q, v) => { const x = q[0], y = q[1], z = q[2], w = q[3], tx = 2 * (y * v[2] - z * v[1]), ty = 2 * (z * v[0] - x * v[2]), tz = 2 * (x * v[1] - y * v[0]); return [v[0] + w * tx + y * tz - z * ty, v[1] + w * ty + z * tx - x * tz, v[2] + w * tz + x * ty - y * tx]; };
  /** The smallest turn that takes direction a to direction b. */
  function qBetween(a, b) {
    const u = unit(a), v = unit(b), d = dot(u, v); if (d > 1 - 1e-12) return [0, 0, 0, 1];
    if (d < -1 + 1e-9) { const p = unit(cross(u, Math.abs(u[2]) < 0.9 ? [0, 0, 1] : [1, 0, 0])); return [p[0], p[1], p[2], 0]; } // straight opposite: half a turn, about the front-back axis when possible
    const c = cross(u, v); return qNorm([c[0], c[1], c[2], 1 + d]);
  }
  function qFromMat(m) { // 9 numbers, row by row
    const t = m[0] + m[4] + m[8]; let q;
    if (t > 0) { const s = Math.sqrt(t + 1) * 2; q = [(m[7] - m[5]) / s, (m[2] - m[6]) / s, (m[3] - m[1]) / s, s / 4]; }
    else if (m[0] > m[4] && m[0] > m[8]) { const s = Math.sqrt(1 + m[0] - m[4] - m[8]) * 2; q = [s / 4, (m[1] + m[3]) / s, (m[2] + m[6]) / s, (m[7] - m[5]) / s]; }
    else if (m[4] > m[8]) { const s = Math.sqrt(1 + m[4] - m[0] - m[8]) * 2; q = [(m[1] + m[3]) / s, s / 4, (m[5] + m[7]) / s, (m[2] - m[6]) / s]; }
    else { const s = Math.sqrt(1 + m[8] - m[0] - m[4]) * 2; q = [(m[2] + m[6]) / s, (m[5] + m[7]) / s, s / 4, (m[3] - m[1]) / s]; }
    return qNorm(q);
  }

  // ------------------------------------------------------------------ the data files (made by tools/motions/convert.cjs)
  // One index (app/motions/index.json) and one binary per group. Per frame, 16-bit numbers: 17 rotations × 3 (the three smaller parts of the quaternion, 15 bits
  // each, and which part was left out in the two top bits), then hips − rest (0.1 mm), distance travelled (0.5 mm), lowest point of body / left foot / right foot (0.1 mm).
  const STRIDE = JN * 3 + 9, U_POS = 0.1, U_TRAVEL = 0.5, Q15 = 32767, R2 = Math.SQRT1_2;
  function packQuat(q, out, o) {
    let big = 0; for (let k = 1; k < 4; k++) if (Math.abs(q[k]) > Math.abs(q[big])) big = k; const s = q[big] < 0 ? -1 : 1, v = [];
    for (let k = 0; k < 4; k++) if (k !== big) v.push(Math.round((clamp(q[k] * s, -R2, R2) / R2 + 1) / 2 * Q15));
    out[o] = v[0] | ((big & 1) << 15); out[o + 1] = v[1] | ((big >> 1) << 15); out[o + 2] = v[2];
  }
  function unpackQuat(a, o) {
    const big = (a[o] >> 15) | ((a[o + 1] >> 15) << 1), v = [a[o] & Q15, a[o + 1] & Q15, a[o + 2] & Q15].map((x) => (x / Q15 * 2 - 1) * R2), q = [0, 0, 0, 0]; let i = 0, s = 0;
    for (let k = 0; k < 4; k++) if (k !== big) { q[k] = v[i++]; s += q[k] * q[k]; } q[big] = Math.sqrt(Math.max(0, 1 - s)); return qNorm(q);
  }
  /** clip = { frames, D: [frame][joint] world turn from rest, hips: [frame] mm from rest, travel: [frame] mm, low: [frame] [body, left foot, right foot] mm } → Uint16Array */
  function encodeClip(c) {
    const out = new Uint16Array(c.frames * STRIDE), i16 = (v) => { const r = Math.round(v); if (r < -32768 || r > 32767) throw new Error("a distance does not fit the data format"); return r & 0xffff; };
    for (let f = 0; f < c.frames; f++) {
      const o = f * STRIDE; for (let j = 0; j < JN; j++) packQuat(qNorm(PAR[j] < 0 ? c.D[f][j] : qMul(qInv(c.D[f][PAR[j]]), c.D[f][j])), out, o + j * 3);
      for (let k = 0; k < 3; k++) { out[o + JN * 3 + k] = i16(c.hips[f][k] / U_POS); out[o + JN * 3 + 3 + k] = i16(c.travel[f][k] / U_TRAVEL); out[o + JN * 3 + 6 + k] = i16(c.low[f][k] / U_POS); }
    }
    return out;
  }
  function decodeClip(a, frames) {
    const c = { frames, D: [], hips: [], travel: [], low: [] }, s16 = (v) => (v << 16) >> 16;
    for (let f = 0; f < frames; f++) {
      const o = f * STRIDE, D = []; for (let j = 0; j < JN; j++) { const l = unpackQuat(a, o + j * 3); D.push(PAR[j] < 0 ? l : qNorm(qMul(D[PAR[j]], l))); } c.D.push(D);
      const g = (b, u) => [0, 1, 2].map((k) => s16(a[o + JN * 3 + b + k]) * u); c.hips.push(g(0, U_POS)); c.travel.push(g(3, U_TRAVEL)); c.low.push(g(6, U_POS));
    }
    return c;
  }
  let indexP = null; const groupP = new Map(), clipCache = new Map();
  const dirUrl = () => (SCRIPT_URL ? SCRIPT_URL.replace(/[^/]*$/, "") : "/app/") + "motions/";
  async function readData(name) {
    if (IS_NODE) { const fs = require("fs"), b = fs.readFileSync(require("path").join(__dirname, "motions", name)); return b.buffer.slice(b.byteOffset, b.byteOffset + b.length); }
    let r; try { r = await fetch(dirUrl() + name); } catch (e) { throw new Error("The movements could not be loaded (no connection). Try again."); }
    if (!r.ok) throw new Error("The movements could not be loaded (" + r.status + "). Try again."); return r.arrayBuffer();
  }
  function loadIndex() { if (!indexP) { indexP = readData("index.json").then((b) => JSON.parse(new TextDecoder().decode(b))); indexP.catch(() => { indexP = null; }); } return indexP; }
  /** One movement's data: { id, frames, loop, D, hips, travel, low, source (the source figure's rest measures) }. */
  async function loadClip(id) {
    const e = find(id); if (!e) throw new Error("There is no movement called “" + String(id).slice(0, 40) + "”."); if (clipCache.has(e.id)) return clipCache.get(e.id);
    const ix = await loadIndex(), m = ix.clips[e.id], g = ix.groups[e.group]; if (!m || !g) throw new Error("The movement “" + e.name + "” is missing from the data files.");
    if (!groupP.has(e.group)) { const p = readData(g.file); groupP.set(e.group, p); p.catch(() => groupP.delete(e.group)); }
    const buf = await groupP.get(e.group); if (buf.byteLength !== g.bytes || m.at + m.frames * STRIDE * 2 > buf.byteLength) throw new Error("The movement file “" + g.file + "” is incomplete. Reload the page.");
    const c = decodeClip(new Uint16Array(buf, m.at, m.frames * STRIDE), m.frames); Object.assign(c, { id: e.id, loop: e.loop, source: ix.source }); clipCache.set(e.id, c); return c;
  }

  // ------------------------------------------------------------------ fitting a movement to a character
  const ALIGNED = ["shoulder_L", "elbow_L", "wrist_L", "shoulder_R", "elbow_R", "wrist_R", "hip_L", "knee_L", "hip_R", "knee_R"].map((n) => J[n]);
  const LEGS = [[J.hip_L, J.knee_L, J.ankle_L], [J.hip_R, J.knee_R, J.ankle_R]];
  const legLength = (pos) => { let s = 0; for (const [h, k, a] of LEGS) s += len(sub(pos[k], pos[h])) + len(sub(pos[a], pos[k])); return s / 2; };
  /** Per joint: the turn from the character's own rest direction to the source's rest direction (identity for trunk, head and feet). */
  function alignment(rig, source) { return rig.joints.map((jt, j) => (ALIGNED.includes(j) ? qBetween(sub(jt.end, jt.pos), sub(source.end[j], source.pos[j])) : [0, 0, 0, 1])); }

  const HEEL = { [J.knee_L]: J.ankle_L, [J.knee_R]: J.ankle_R }, ARMS = [[J.shoulder_L, J.elbow_L, J.wrist_L], [J.shoulder_R, J.elbow_R, J.wrist_R]];
  const DIRS = (() => { const o = [], n = 48, g = Math.PI * (3 - Math.sqrt(5)); for (let i = 0; i < n; i++) { const y = 1 - 2 * (i + 0.5) / n, r = Math.sqrt(1 - y * y); o.push([r * Math.cos(g * i), y, r * Math.sin(g * i)]); } for (const x of [-1, 1]) for (const z of [-1, 1]) o.push(unit([x, -1, z]), unit([x, -0.2, z])); return o; })();
  /** The outermost points of the skin around each joint (in every direction), with their real weights, so "how low is the body now" is quick to work out. skins = [{ rest, idx, w }]. */
  function outline(rig, skins) {
    const best = Array.from({ length: JN }, () => DIRS.map(() => ({ d: -Infinity, s: null, v: 0 }))); let floor = Infinity;
    for (const s of skins) for (let v = 0; v < s.rest.length / 3; v++) {
      const x = s.rest[v * 3], y = s.rest[v * 3 + 1], z = s.rest[v * 3 + 2]; if (y < floor) floor = y;
      let j = 0, w = 0; for (let k = 0; k < 4; k++) if (s.w[v * 4 + k] > w) { w = s.w[v * 4 + k]; j = s.idx[v * 4 + k]; } if (!w) continue; if (HEEL[j] !== undefined && y < rig.joints[HEEL[j]].pos[1]) j = HEEL[j]; // everything below the ankle is foot, also the heel points that partly follow the shin
      const L = best[j]; for (let i = 0; i < DIRS.length; i++) { const D = DIRS[i], d = x * D[0] + y * D[1] + z * D[2]; if (d > L[i].d) { L[i].d = d; L[i].s = s; L[i].v = v; } }
    }
    const pts = []; best.forEach((L, j) => { const seen = new Set(); for (const e of L) { if (!e.s) continue; const s = e.s, v = e.v, p = [s.rest[v * 3], s.rest[v * 3 + 1], s.rest[v * 3 + 2]], k = p.join(); if (seen.has(k)) continue; seen.add(k); const by = []; for (let i = 0; i < 4; i++) if (s.w[v * 4 + i] > 0) by.push([s.idx[v * 4 + i], s.w[v * 4 + i], sub(p, rig.joints[s.idx[v * 4 + i]].pos)]); pts.push({ j, by }); } });
    return { floor: Number.isFinite(floor) ? floor : 0, pts };
  }
  /** Without the skin: the bone ends stand in for it. */
  const boneOutline = (rig) => ({ floor: Math.min(rig.joints[J.ankle_L].end[1], rig.joints[J.ankle_R].end[1]), pts: rig.joints.map((j, i) => ({ j: i, by: [[i, 1, sub(j.end, j.pos)]] })) });
  const skinsOf = (parts) => parts.map((p) => ({ rest: p.rig.rest, idx: p.rig.weights.idx, w: p.rig.weights.w }));

  /**
   * A movement for one character. rig = part.rig (joints with pos and end, mm); opts = { spot: walk on the spot, outline: from outline() }.
   * Returns { frames, rot: Float32Array(frames*17*4) local quaternions, root: Float32Array(frames*3) mm, footError: largest height error left of a foot that is near the floor, mm }.
   */
  function retarget(clip, rig, opts) {
    opts = opts || {}; const src = clip.source, P = rig.joints.map((j) => j.pos), A = alignment(rig, src), S = legLength(P) / legLength(src.pos), F = clip.frames, O = opts.outline || boneOutline(rig), feet = LEGS.map(([, , a]) => O.pts.filter((p) => p.j === a)), hands = ARMS.map(([, , a]) => O.pts.filter((p) => p.j === a));
    const off = P.map((p, j) => (PAR[j] < 0 ? p : sub(p, P[PAR[j]]))), rot = new Float32Array(F * JN * 4), rootOut = new Float32Array(F * 3), prev = []; let footError = 0;
    /** Two-bone IK: moves the end of a limb (hip-knee-ankle or shoulder-elbow-wrist) up by d mm; the foot or hand keeps its angle. ahead: a straight limb bends its middle joint forward (1, knee) or backward (-1, elbow). */
    const reach = ([h, kn, a], d, D, W, pos, ahead) => {
      if (Math.abs(d) < 1e-4) return; const l1 = len(off[kn]), l2 = len(off[a]), H = pos[h], to = sub([pos[a][0], pos[a][1] + d, pos[a][2]], H), dist = clamp(len(to), Math.abs(l1 - l2) * 1.001 + 1e-6, (l1 + l2) * 0.9995), dir = unit(to);
      const side = (v) => sub(v, mulS(dir, dot(v, dir))), bend = unit(add(side(sub(pos[kn], H)), mulS(unit(side(qRot(D[ahead > 0 ? kn : J.chest], [0, 0, ahead]))), 0.04 * (l1 + l2)))); // where the knee is now, or straight ahead when the leg is (nearly) straight
      const x = clamp((l1 * l1 - l2 * l2 + dist * dist) / (2 * dist), -l1, l1), y = Math.sqrt(Math.max(0, l1 * l1 - x * x)), K = add(H, add(mulS(dir, x), mulS(bend, y))), E = add(H, mulS(dir, dist));
      W[h] = qNorm(qMul(qBetween(sub(pos[kn], H), sub(K, H)), W[h])); W[kn] = qNorm(qMul(qBetween(sub(pos[a], pos[kn]), sub(E, K)), W[kn])); pos[kn] = K; pos[a] = E;
    };
    const lowest = (pts, W, pos) => { let m = Infinity; for (const p of pts) { let y = 0; for (const [j, w, v] of p.by) { const q = W[j]; y += w * (pos[j][1] + v[1] + 2 * (q[3] * (q[2] * v[0] - q[0] * v[2]) + q[0] * (q[1] * v[0] - q[0] * v[1]) - q[2] * (q[2] * v[1] - q[1] * v[2]))); } if (y < m) m = y; } return m; };
    const near = (mm) => { const x = clamp((260 - mm) / 200, 0, 1); return x * x * (3 - 2 * x); }; // the floor only matters close to it: 1 up to 6 cm above it, 0 from 26 cm. In mid-air the body follows the source freely
    const poseAt = (f) => {
      const D = clip.D[f], W = D.map((d, j) => qNorm(qMul(d, A[j]))), pos = new Array(JN), tr = clip.travel[f], low = clip.low[f]; pos[0] = [P[0][0] + S * (clip.hips[f][0] + (opts.spot ? 0 : tr[0])), P[0][1] + S * (clip.hips[f][1] + tr[1]), P[0][2] + S * (clip.hips[f][2] + (opts.spot ? 0 : tr[2]))];
      for (let j = 1; j < JN; j++) pos[j] = add(pos[PAR[j]], qRot(W[PAR[j]], off[j]));
      // the lowest point of the body, and of each foot, belongs at the source's height × S
      const want = low.map((v) => O.floor + S * v), lowS = Math.min(low[1], low[2]), wt = [1, 2].map((i) => Math.exp(-(low[i] - lowS) / 20)), k = clamp((lowS - low[0]) / 40, 0, 1), onBody = k * k * (3 - 2 * k); // wt: how much each foot carries. onBody: 0 = it stands on its feet, 1 = it lies, rolls or leans on something else
      const need = feet.map((p, i) => want[i + 1] - lowest(p, W, pos)), byFeet = Number.isFinite(need[0] + need[1]) ? (need[0] * wt[0] + need[1] * wt[1]) / (wt[0] + wt[1]) : 0, body = lowest(O.pts, W, pos), lift = byFeet * (1 - onBody) + (Number.isFinite(body) ? want[0] - body : 0) * onBody;
      return { D, W, pos, want, wt, onBody, lift: Math.max(lift * near(low[0]), Number.isFinite(body) && onBody > 0 ? (O.floor - body) * onBody : -Infinity) };
    };
    const poses = Array.from({ length: F }, (_, f) => poseAt(f)), liftAt = (f) => poses[clamp(f, 0, F - 1)].lift;
    for (let f = 0; f < F; f++) {
      const { D, W, pos, want, wt, onBody } = poses[f], move = (dy) => { for (const p of pos) p[1] += dy; };
      move((liftAt(f - 1) + 2 * liftAt(f) + liftAt(f + 1)) / 4); // eased over the neighbouring frames, so changing from lying to standing is not a jolt; the legs below take up the difference
      // --- each leg: move the ankle to the height that puts its foot right (two-bone IK; the foot keeps its own angle), three rounds, because the skin of the ankle also follows the shin
      for (let pass = 0; pass < 3; pass++) {
        const need = feet.map((p, i) => { const d = want[i + 1] - lowest(p, W, pos); return Number.isFinite(d) ? Math.max((d < 0 ? d * (1 - onBody) : d) * near(clip.low[f][i + 1]), O.floor - lowest(p, W, pos)) : 0; }); // lying down: only lift a foot out of the floor, never press it down
        // a foot that carries weight but is out of reach: the hips come down until the leg is long enough
        let drop = 0; LEGS.forEach(([h, kn, a], i) => { const full = (len(off[kn]) + len(off[a])) * 0.999, x = pos[a][0] - pos[h][0], z = pos[a][2] - pos[h][2], y = pos[h][1] - (pos[a][1] + need[i]), r = full * full - x * x - z * z; if (r > 0) drop = Math.max(drop, (y - Math.sqrt(r)) * wt[i] * (1 - onBody)); }); if (drop > 0) { move(-drop); need[0] += drop; need[1] += drop; }
        LEGS.forEach((L, i) => reach(L, need[i], D, W, pos, 1));
      }
      ARMS.forEach((L, i) => { const d = O.floor - lowest(hands[i], W, pos); if (d > 0 && Number.isFinite(d)) reach(L, d, D, W, pos, -1); }); // a hand that would go through the floor is put on it
      if (onBody === 0) feet.forEach((p, i) => { if (clip.low[f][i + 1] > 60) return; const e = Math.abs(lowest(p, W, pos) - want[i + 1]); if (Number.isFinite(e)) footError = Math.max(footError, e); });
      for (let j = 0; j < JN; j++) {
        let q = qNorm(PAR[j] < 0 ? W[j] : qMul(qInv(W[PAR[j]]), W[j])); if (prev[j] && q[0] * prev[j][0] + q[1] * prev[j][1] + q[2] * prev[j][2] + q[3] * prev[j][3] < 0) q = q.map((v) => -v); prev[j] = q; // the short way round between frames
        rot.set(q, (f * JN + j) * 4);
      }
      rootOut.set(pos[0], f * 3);
    }
    return { frames: F, rot, root: rootOut, footError };
  }
  /** World rotation and position of every joint in one frame (the contract's rule: rotations add up along the parents, offsets turn with the parent). */
  function worldAt(joints, rot, rootPos, f) {
    const n = joints.length, R = [], pos = [];
    for (let j = 0; j < n; j++) { const q = Array.from(rot.subarray((f * n + j) * 4, (f * n + j) * 4 + 4)), p = joints[j].parent; if (p < 0) { R.push(q); pos.push([rootPos[f * 3], rootPos[f * 3 + 1], rootPos[f * 3 + 2]]); } else { R.push(qNorm(qMul(R[p], q))); pos.push(add(pos[p], qRot(R[p], sub(joints[j].pos, joints[p].pos)))); } }
    return { R, pos };
  }
  /** The skin in one frame of a movement (linear blend skinning), mm. */
  function skinAt(joints, skin, clip, f) {
    const { R, pos } = worldAt(joints, clip.rot, clip.root, f), M = R.map((q, j) => { const x = qRot(q, [1, 0, 0]), y = qRot(q, [0, 1, 0]), z = qRot(q, [0, 0, 1]), t = sub(pos[j], qRot(q, joints[j].pos)); return [x[0], y[0], z[0], t[0], x[1], y[1], z[1], t[1], x[2], y[2], z[2], t[2]]; });
    const P = skin.restPos, out = new Float32Array(P.length);
    for (let v = 0; v < P.length / 3; v++) { const x = P[v * 3], y = P[v * 3 + 1], z = P[v * 3 + 2]; for (let k = 0; k < 4; k++) { const w = skin.weights[v * 4 + k]; if (!w) continue; const m = M[skin.joints[v * 4 + k]]; for (let r = 0; r < 3; r++) out[v * 3 + r] += w * (m[r * 4] * x + m[r * 4 + 1] * y + m[r * 4 + 2] * z + m[r * 4 + 3]); } }
    return out;
  }

  // ------------------------------------------------------------------ the model's skeleton and movements
  const sameSkeleton = (a, b) => a.joints.length === b.joints.length && a.joints.every((j, i) => j.pos.every((v, k) => v === b.joints[i].pos[k]));
  /** The parts that share one up-to-date skeleton (the biggest such group; a part changed after rigging is left out). */
  function riggedParts(model) {
    const sets = []; for (const p of (model && model.parts) || []) { if (!p.rig || !p.rig.joints || p.rig.joints.length !== JN || !Rig.rigFresh(p)) continue; const s = sets.find((x) => sameSkeleton(x[0].rig, p.rig)); if (s) s.push(p); else sets.push([p]); }
    return sets.sort((a, b) => b.reduce((n, p) => n + p.pos.length, 0) - a.reduce((n, p) => n + p.pos.length, 0))[0] || [];
  }
  const movesOf = (model) => { const p = riggedParts(model).find((q) => q.moves && q.moves.length); return p ? p.moves : []; };
  const settings = (e, o) => ({ id: e.id, spot: typeof o.spot === "boolean" ? o.spot : e.loop, speed: typeof o.speed === "number" ? o.speed : 1, loop: typeof o.loop === "boolean" ? o.loop : e.loop });
  const moveName = (m) => { const e = BY_ID.get(m.id); return e ? e.name : m.id; };
  function skeletonOf(parts) {
    const skins = {}; for (const p of parts) { const W = p.rig.weights, w = new Float32Array(W.w.length), jn = new Uint8Array(W.idx.length); for (let v = 0; v < w.length; v += 4) { let s = 0; for (let k = 0; k < 4; k++) s += W.w[v + k]; for (let k = 0; k < 4; k++) { w[v + k] = s > 0 ? W.w[v + k] / s : k ? 0 : 1; jn[v + k] = w[v + k] > 0 ? W.idx[v + k] : 0; } } skins[p.name] = { joints: jn, weights: w, restPos: new Float32Array(p.rig.rest) }; }
    return { skeleton: { joints: parts[0].rig.joints.map((j, i) => ({ name: j.name, parent: PAR[i], pos: j.pos.slice() })) }, skins };
  }
  /** See the header. opts.moves: movements to use instead of the ones added to the model (the preview uses this). */
  async function sceneOf(model, opts) {
    const parts = riggedParts(model); if (!parts.length) return null; const out = skeletonOf(parts), moves = (opts && opts.moves) || movesOf(model), O = moves.length ? outline(parts[0].rig, skinsOf(parts)) : null; out.clips = [];
    for (const m of moves) { const c = await loadClip(m.id), r = retarget(c, parts[0].rig, { spot: m.spot, outline: O }); out.clips.push({ name: moveName(m), fps: FPS * m.speed, frames: r.frames, loop: m.loop, rot: r.rot, root: r.root }); }
    return out;
  }

  // ------------------------------------------------------------------ the edit operations
  const needRig = (parts) => { const r = riggedParts({ parts }); if (!r.length) throw new Error(parts.some((p) => p.rig) ? "The character was changed after its skeleton was built. Build the skeleton again first (Tools → Movements…)." : "This character has no skeleton yet. Use Auto-rig first."); return r; };
  if (C && C.registerOp && !(C.OPS && C.OPS.motion_add)) {
    C.registerOp("motion_add", { doc: "Give a rigged character (rig_auto first) a ready-made movement; it plays in GLB and FBX files and web pages. name = one of: " + CATALOG.map((e) => e.id).join(", ") + ". spot: true = stay on the spot instead of travelling; speed 0.25..4 (1 = normal); loop. Adding the same movement again changes its settings. At most " + MAX_MOVES + ". Use target all.", args: { name: "string!", spot: "boolean", speed: "number", loop: "boolean" } }, (m, op, t) => {
      const parts = needRig(t.parts), mv = settings(find(op.name), op), old = movesOf({ parts }), i = old.findIndex((x) => x.id === mv.id);
      if (i < 0 && old.length >= MAX_MOVES) throw new Error("A model can carry up to " + MAX_MOVES + " movements. Remove one first.");
      const next = i < 0 ? [...old, mv] : old.map((x, k) => (k === i ? mv : x)); for (const p of parts) p.moves = next.map((x) => ({ ...x })); return m;
    }, true);
    C.registerOp("motion_remove", { doc: "Take a movement off the character again (name as in motion_add; without a name: all of them). Use target all.", args: { name: "string" } }, (m, op, t) => {
      const id = op.name ? find(op.name).id : null, has = t.parts.filter((p) => p.moves && p.moves.length); if (!has.some((p) => !id || p.moves.some((x) => x.id === id))) throw new Error(id ? "The model does not have the movement “" + BY_ID.get(id).name + "”." : "The model has no movements.");
      for (const p of has) { const n = id ? p.moves.filter((x) => x.id !== id) : []; if (n.length) p.moves = n; else delete p.moves; } return m;
    }, true);
    const known = (op) => (op.name === undefined || op.name === null || find(op.name) ? null : op.op + ".name: there is no movement “" + String(op.name).slice(0, 40) + "”. Use one of: " + CATALOG.map((e) => e.id).join(", "));
    if (C.EXTRA_CHECK) { C.EXTRA_CHECK.motion_remove = known; C.EXTRA_CHECK.motion_add = (op) => known(op) || (op.speed !== undefined && op.speed !== null && !(op.speed >= 0.25 && op.speed <= 4) ? "motion_add.speed must be between 0.25 and 4" : null); }
  }

  // ------------------------------------------------------------------ GLB: the skeleton, the skin and the animations are added to a finished file
  const GLB = 0x46546c67, JSON_T = 0x4e4f534a, BIN_T = 0x004e4942, bytesOf = (b) => (b instanceof Uint8Array ? b : new Uint8Array(b));
  function openGlb(buf) {
    const u = bytesOf(buf), dv = new DataView(u.buffer, u.byteOffset, u.byteLength); if (u.length < 20 || dv.getUint32(0, true) !== GLB) return null; let o = 12, json = null, bin = new Uint8Array(0);
    while (o + 8 <= u.length) { const n = dv.getUint32(o, true), t = dv.getUint32(o + 4, true), d = u.subarray(o + 8, o + 8 + n); if (t === JSON_T && !json) json = JSON.parse(new TextDecoder().decode(d)); else if (t === BIN_T && !bin.length) bin = d; o += 8 + n; }
    return json ? { json, bin } : null;
  }
  function closeGlb(json, chunks) {
    let n = 0; for (const c of chunks) n += c.length; json.buffers[0].byteLength = n; let js = new TextEncoder().encode(JSON.stringify(json)); if (js.length % 4) { const t = new Uint8Array(js.length + 4 - js.length % 4).fill(32); t.set(js); js = t; }
    const total = 28 + js.length + n, out = new Uint8Array(total), dv = new DataView(out.buffer); dv.setUint32(0, GLB, true); dv.setUint32(4, 2, true); dv.setUint32(8, total, true); dv.setUint32(12, js.length, true); dv.setUint32(16, JSON_T, true); out.set(js, 20);
    let o = 20 + js.length; dv.setUint32(o, n, true); dv.setUint32(o + 4, BIN_T, true); o += 8; for (const c of chunks) { out.set(c, o); o += c.length; } return out.buffer;
  }
  /** Area-weighted normals; points at the same place that already shared a normal are left as separate points, as in the rest of the file. */
  function normals(pos, idx) {
    const N = new Float32Array(pos.length), n = idx ? idx.length : pos.length / 3, at = (i) => (idx ? idx[i] : i) * 3;
    for (let t = 0; t < n; t += 3) { const a = at(t), b = at(t + 1), c = at(t + 2), ux = pos[b] - pos[a], uy = pos[b + 1] - pos[a + 1], uz = pos[b + 2] - pos[a + 2], vx = pos[c] - pos[a], vy = pos[c + 1] - pos[a + 1], vz = pos[c + 2] - pos[a + 2], x = uy * vz - uz * vy, y = uz * vx - ux * vz, z = ux * vy - uy * vx; for (const v of [a, b, c]) { N[v] += x; N[v + 1] += y; N[v + 2] += z; } }
    for (let v = 0; v < N.length; v += 3) { const l = Math.hypot(N[v], N[v + 1], N[v + 2]); if (l > 0) { N[v] /= l; N[v + 1] /= l; N[v + 2] /= l; } else N[v + 1] = 1; } return N;
  }
  function weights16(w) { // four 16-bit weights that add up to exactly 65535
    const o = new Uint16Array(w.length); for (let v = 0; v < w.length; v += 4) { let s = 0, big = 0; for (let k = 0; k < 4; k++) { o[v + k] = Math.round(w[v + k] * 65535); s += o[v + k]; if (w[v + k] > w[v + big]) big = k; } o[v + big] += 65535 - s; } return o;
  }
  /** Adds the rig (and the clips) of `sc` to the GLB. Parts are found by the exact name the studio writes in the node's extras. */
  function writeRig(buf, model, sc) {
    const g = openGlb(buf); if (!g || !g.json.nodes || !g.json.buffers || g.json.buffers.length !== 1) return buf; const js = g.json, chunks = [g.bin]; let size = g.bin.length;
    const parts = riggedParts(model), acc = (arr, type, comp, extra) => { const pad = (4 - (size % 4)) % 4; if (pad) { chunks.push(new Uint8Array(pad)); size += pad; } const u = new Uint8Array(arr.buffer, arr.byteOffset, arr.byteLength); js.bufferViews.push(Object.assign({ buffer: 0, byteOffset: size, byteLength: u.length }, extra && extra.target ? { target: extra.target } : {})); chunks.push(u); size += u.length; const N = { SCALAR: 1, VEC3: 3, VEC4: 4, MAT4: 16 }[type], a = { bufferView: js.bufferViews.length - 1, componentType: comp, count: arr.length / N, type }; if (extra && extra.normalized) a.normalized = true; if (extra && extra.range) { a.min = Array(N).fill(Infinity); a.max = Array(N).fill(-Infinity); for (let i = 0; i < arr.length; i++) { const k = i % N; if (arr[i] < a.min[k]) a.min[k] = arr[i]; if (arr[i] > a.max[k]) a.max[k] = arr[i]; } } js.accessors.push(a); return js.accessors.length - 1; };
    /** New numbers for points the file already holds: written over the old ones, so nothing unused stays behind. */
    const put = (i, arr, range) => { const a = js.accessors[i], v = js.bufferViews[a.bufferView], o = (v.byteOffset || 0) + (a.byteOffset || 0); if (a.componentType !== 5126 || a.type !== "VEC3" || a.sparse || (v.byteStride && v.byteStride !== 12)) return acc(arr, "VEC3", 5126, { target: 34962, range }); if (chunks[0] === g.bin) chunks[0] = Uint8Array.from(g.bin); chunks[0].set(new Uint8Array(arr.buffer, arr.byteOffset, arr.byteLength), o); if (range) for (let k = 0; k < 3; k++) { a.min[k] = Infinity; a.max[k] = -Infinity; for (let x = k; x < arr.length; x += 3) { if (arr[x] < a.min[k]) a.min[k] = arr[x]; if (arr[x] > a.max[k]) a.max[k] = arr[x]; } } return i; };
    const rig = parts[0].rig, scene = js.scenes[js.scene || 0], base = js.nodes.length, JT = sc.skeleton.joints, posed = Rig.jointMatrices(rig, rig.angles || {}), Q = JT.map((_, j) => qFromMat(posed.R.subarray(j * 9, j * 9 + 9))); // the joints stand in the pose the character has now, so a viewer that plays nothing shows the same shape as before
    JT.forEach((j, i) => { const p = j.parent, o = p < 0 ? j.pos : sub(j.pos, JT[p].pos), at = p < 0 ? [0, 1, 2].map((r) => posed.R[r * 3] * o[0] + posed.R[r * 3 + 1] * o[1] + posed.R[r * 3 + 2] * o[2] + posed.t[r]) : o, n = { name: j.name, translation: at.map((v) => v / 1000), rotation: qNorm(p < 0 ? Q[i] : qMul(qInv(Q[p]), Q[i])) }, kids = JT.map((k, x) => (k.parent === i ? base + x : -1)).filter((x) => x >= 0); if (kids.length) n.children = kids; js.nodes.push(n); });
    scene.nodes.push(base); const ibm = new Float32Array(JT.length * 16); JT.forEach((j, i) => ibm.set([1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, -j.pos[0] / 1000, -j.pos[1] / 1000, -j.pos[2] / 1000, 1], i * 16));
    js.skins = js.skins || []; const skin = js.skins.length; js.skins.push({ name: "Skeleton", joints: JT.map((_, i) => base + i), skeleton: base, inverseBindMatrices: acc(ibm, "MAT4", 5126), extras: { syokRig: { version: 1, ends: rig.joints.map((j) => j.end), rests: rig.joints.map((j) => j.pos), angles: rig.angles || {}, height: rig.height, info: rig.info || null, moves: movesOf(model) } } });
    let done = 0; const isPosed = Object.keys(rig.angles || {}).length > 0;
    for (const nd of js.nodes.slice(0, base)) {
      const p = nd.mesh !== undefined && nd.extras && parts.find((q) => q.name === nd.extras.syokName), pr = p && js.meshes[nd.mesh].primitives; if (!p || pr.length !== 1 || nd.children) continue; const at = pr[0].attributes, sk = sc.skins[p.name]; if (js.accessors[at.POSITION].count !== sk.restPos.length / 3) continue;
      if (isPosed) { const rest = new Float32Array(sk.restPos.length); for (let i = 0; i < rest.length; i++) rest[i] = sk.restPos[i] / 1000; at.POSITION = put(at.POSITION, rest, true); if (at.NORMAL !== undefined) at.NORMAL = put(at.NORMAL, normals(rest, p.idx), false); }
      const w16 = weights16(sk.weights); at.JOINTS_0 = acc(sk.joints.map((j, i) => (w16[i] ? j : 0)), "VEC4", 5121, { target: 34962 }); at.WEIGHTS_0 = acc(w16, "VEC4", 5123, { target: 34962, normalized: true }); nd.skin = skin; delete nd.matrix; done++;
    }
    if (!done) return buf;
    for (const c of sc.clips || []) {
      const t = new Float32Array(c.frames), root_ = new Float32Array(c.root.length); for (let f = 0; f < c.frames; f++) t[f] = f / c.fps; for (let i = 0; i < root_.length; i++) root_[i] = c.root[i] / 1000;
      const ti = acc(t, "SCALAR", 5126, { range: true }), an = { name: c.name, samplers: [{ input: ti, output: acc(root_, "VEC3", 5126), interpolation: "LINEAR" }], channels: [{ sampler: 0, target: { node: base, path: "translation" } }], extras: { loop: c.loop } };
      for (let j = 0; j < JT.length; j++) { const r = new Float32Array(c.frames * 4); for (let f = 0; f < c.frames; f++) r.set(c.rot.subarray((f * JT.length + j) * 4, (f * JT.length + j) * 4 + 4), f * 4); an.samplers.push({ input: ti, output: acc(r, "VEC4", 5126), interpolation: "LINEAR" }); an.channels.push({ sampler: j + 1, target: { node: base + j, path: "rotation" } }); }
      js.animations = js.animations || []; js.animations.push(an);
    }
    const pad = (4 - (size % 4)) % 4; if (pad) chunks.push(new Uint8Array(pad)); return closeGlb(js, chunks);
  }
  async function toGlb(bytes, model) { const sc = await sceneOf(model); return sc ? writeRig(bytes, model, sc) : bytes; }
  function keepRig(bytes, model) { const parts = riggedParts(model); return parts.length ? writeRig(bytes, model, Object.assign(skeletonOf(parts), { clips: [] })) : bytes; }

  /** A model just opened from `bytes`: when the file carries our own rig (see writeRig), its parts get skeleton, pose and movements back. Returns how many parts did. Anything odd in the file → the plain model stays as it is. */
  function readBack(bytes, model) {
    let g; try { g = openGlb(bytes); } catch (e) { return 0; } if (!g || !Array.isArray(g.json.skins)) return 0; const js = g.json; let n = 0;
    const v3 = (a) => Array.isArray(a) && a.length === 3 && a.every(Number.isFinite), read = (i, comp, T, need) => { const a = js.accessors[i], v = a && js.bufferViews[a.bufferView]; if (!v || a.type !== "VEC4" || a.componentType !== comp || a.count !== need || v.byteStride || a.sparse) return null; const o = (v.byteOffset || 0) + (a.byteOffset || 0), len_ = need * 4 * T.BYTES_PER_ELEMENT; return o + len_ > g.bin.length ? null : new T(Uint8Array.from(g.bin.subarray(o, o + len_)).buffer); };
    for (const nd of js.nodes || []) {
      try {
        const sk = nd.skin !== undefined && js.skins[nd.skin], R = sk && sk.extras && sk.extras.syokRig, p = R && nd.extras && model.parts.find((q) => q.name === nd.extras.syokName && !q.rig); if (!p || R.version !== 1) continue;
        if (!Array.isArray(R.ends) || !Array.isArray(R.rests) || R.ends.length !== JN || R.rests.length !== JN || !R.ends.every(v3) || !R.rests.every(v3)) continue;
        const at = js.meshes[nd.mesh].primitives[0].attributes, nv = p.pos.length / 3, idx = read(at.JOINTS_0, 5121, Uint8Array, nv), w16 = read(at.WEIGHTS_0, 5123, Uint16Array, nv); if (!idx || !w16 || idx.some((j) => j >= JN)) continue;
        const angles = {}; for (const k of Object.keys(R.angles || {})) if (Rig.JOINTS.includes(k) && v3(R.angles[k])) angles[k] = R.angles[k].slice();
        const w = Float32Array.from(w16, (v) => v / 65535), rest = new Float32Array(p.pos), joints = Rig.JOINTS.map((name, i) => ({ name, pos: R.rests[i].slice(), end: R.ends[i].slice() })), info = R.info && typeof R.info === "object" ? { pose: String(R.info.pose || "").slice(0, 60), guessed: Array.isArray(R.info.guessed) ? R.info.guessed.slice(0, 8).map((x) => String(x).slice(0, 120)) : [] } : { pose: "opened from a file", guessed: [] };
        const rig = { version: 1, joints, parent: PAR.slice(), lengths: joints.map((j) => len(sub(j.end, j.pos))), weights: { idx, w }, rest, angles, height: Number.isFinite(R.height) ? R.height : 0, info }; const pos = Object.keys(angles).length ? Rig.pose({ pos: rest }, rig, angles) : new Float32Array(rest); rig.sig = Rig.sig(pos); p.pos = pos; p.rig = rig;
        const mv = (Array.isArray(R.moves) ? R.moves : []).filter((x) => x && BY_ID.has(x.id)).slice(0, MAX_MOVES).map((x) => settings(BY_ID.get(x.id), { spot: x.spot, loop: x.loop, speed: x.speed >= 0.25 && x.speed <= 4 ? x.speed : 1 })); if (mv.length) p.moves = mv; n++;
      } catch (e) { /* this part stays without a skeleton */ }
    }
    return n;
  }

  // ------------------------------------------------------------------ the interactive web page plays the first movement (a small menu switches when there are more)
  function pageMoves(THREE, GLTFLoader, scene, bin, names) {
    new GLTFLoader().parse(bin.slice(0), "", (g) => {
      if (!g.animations.length) return; const mixer = new THREE.AnimationMixer(scene), acts = g.animations.map((c) => { const a = mixer.clipAction(c); if (!names[c.name]) { a.setLoop(THREE.LoopOnce); a.clampWhenFinished = true; } return a; }); let cur = null, last = performance.now();
      const play = (i) => { mixer.stopAllAction(); cur = acts[i]; cur.reset().play(); }; const start = () => { if (!scene.getObjectByName("hips")) return setTimeout(start, 50); scene.traverse((o) => { if (o.isSkinnedMesh) o.frustumCulled = false; }); play(0); (function tick() { requestAnimationFrame(tick); const n = performance.now(); mixer.update(Math.min(0.1, (n - last) / 1000)); last = n; })(); };
      if (acts.length > 1 || !names[g.animations[0].name]) { const s = document.createElement("select"); s.id = "moves"; s.setAttribute("aria-label", "Movement"); s.style.cssText = "position:fixed;left:12px;top:12px;background:#14101F;color:#E5E1F5;border:1px solid #3a3358;border-radius:7px;padding:5px 8px;font:13px system-ui,sans-serif"; g.animations.forEach((c, i) => { const o = document.createElement("option"); o.value = i; o.textContent = c.name; s.appendChild(o); }); s.addEventListener("input", () => play(+s.value)); s.addEventListener("click", () => { if (cur && !cur.isRunning()) cur.reset().play(); }); document.body.appendChild(s); }
      start(); window.SyokMoves = { mixer, acts, play };
    }, () => {});
  }
  const withMoves = (plainPage) => function (glb, parts, title, extras) {
    const mv = movesOf({ parts }); if (!mv.length) return plainPage.apply(this, arguments); const names = {}; for (const m of mv) names[moveName(m)] = m.loop;
    const x = Object.assign({}, extras); x.extraJs = (x.extraJs || "") + ";(" + pageMoves.toString() + ")(THREE,GLTFLoader,scene,bin," + JSON.stringify(names).replace(/</g, "\\u003c") + ");"; return plainPage.call(this, glb, parts, title, x);
  };
  for (const Pro of new Set([root.SyokMesh3DPro, IS_NODE ? req("./mesh3d-pro-core.js") : null])) if (Pro && Pro.embedHtml && !Pro.embedHtml.syokMoves) { Pro.embedHtml = withMoves(Pro.embedHtml); Pro.embedHtml.syokMoves = true; }

  const api = { CATALOG, GROUPS: GROUPS.map(([id, label]) => ({ id, label })), FPS, MAX_MOVES, STRIDE, find, loadIndex, loadClip, encodeClip, decodeClip, packQuat, unpackQuat, alignment, legLength, outline, skinsOf, retarget, worldAt, skinAt, riggedParts, movesOf, moveName, sceneOf, toGlb, keepRig, readBack, openGlb, qMul, qInv, qNorm, qRot, qBetween, qFromMat };
  if (typeof module !== "undefined" && module.exports) module.exports = api;
  root.SyokMesh3DMotion = api;
  // ------------------------------------------------------------------ the panel (browser only)
  if (typeof window === "undefined" || !window.document) return;
  const doc = window.document, css = `.m3mv{position:fixed;top:64px;right:12px;width:316px;max-width:calc(100vw - 24px);max-height:calc(100vh - 84px);overflow:auto;z-index:9000;background:#0d0a1a;color:#ECE9F7;border:1px solid #2c2450;border-radius:12px;box-shadow:0 10px 40px #000a;font:13px/1.4 system-ui,sans-serif;padding:10px 12px;box-sizing:border-box}
.m3mv h3{margin:0 0 4px;font-size:13.5px;font-weight:600;display:flex;justify-content:space-between;align-items:center}
.m3mv h4{margin:8px 0 2px;font-size:12.5px;font-weight:600;color:#cfc9ee}
.m3mv p{margin:4px 0;font-size:12.5px;color:#b9b3d4}
.m3mv button{font:inherit;font-size:12.5px;color:#fff;background:#1b1535;border:1px solid #3a2f6b;border-radius:7px;padding:4px 9px;cursor:pointer;margin:2px 3px 2px 0}
.m3mv button.go,.m3mv button.on{background:linear-gradient(90deg,#7C3AED,#6366F1);border-color:#7C3AED}
.m3mv button:disabled{opacity:.45;cursor:default}
.m3mv button:focus-visible,.m3mv input:focus-visible{outline:2px solid #a78bfa;outline-offset:1px}
.m3mv [hidden]{display:none!important}
.m3mv .st{padding:5px 8px;font-size:12.5px;border-radius:7px;background:#07050E;border:1px solid #2c2450;margin:6px 0}
.m3mv .st.err{border-color:#a33;color:#ffb4b4}
.m3mv input[type=search]{width:100%;box-sizing:border-box;font:inherit;font-size:12.5px;background:#14101F;color:#ECE9F7;border:1px solid #3a3358;border-radius:7px;padding:5px 8px;margin:4px 0}
.m3mv input[type=range]{flex:1;min-width:60px;height:14px;accent-color:#7C3AED}
.m3mv label{font-size:12.5px;line-height:1.4;display:inline-flex;gap:5px;align-items:center;margin-right:10px}
.m3mv .ctl{position:sticky;top:-10px;background:#0d0a1a;padding:4px 0;border-bottom:1px solid #1d1740;z-index:1}
.m3mv .row{display:flex;gap:6px;align-items:center;flex-wrap:wrap}
.m3mv .own{justify-content:space-between;border-top:1px solid #1d1740;padding:2px 0;font-size:12.5px;flex-wrap:nowrap}`;
  const el = (tag, attrs, kids) => { const e = doc.createElement(tag); for (const k of Object.keys(attrs || {})) { if (k === "text") e.textContent = attrs[k]; else if (k === "class") e.className = attrs[k]; else e.setAttribute(k, attrs[k]); } for (const c of kids || []) e.appendChild(c); return e; };

  /** Shows the character moving in the 3D view with the graphics card doing the bending (three.js SkinnedMesh). The model itself is not touched; stop() puts the picture back. */
  function makePreview(a) {
    let raf = 0, last = 0, cur = null, built = null, playing = true, speed = 1, ticket = 0, again = false;
    const V = a.V, model = () => (a.S.hist ? a.S.hist.model : null);
    const drop = () => { if (!built) return; built.mixer.stopAllAction(); V.scene.remove(built.group); for (const m of built.skinned) { m.geometry.dispose(); m.material.dispose(); } built.skeleton.dispose(); for (const m of built.hidden) m.visible = true; built = null; V.dirty = true; };
    async function build() {
      const t = await a.three(), m = model(), parts = riggedParts(m); drop(); if (!parts.length || !V.scene) return null; const { skeleton: S, skins } = skeletonOf(parts), group = new t.Group(); group.name = "syok-movement-preview";
      const bones = S.joints.map((j) => { const b = new t.Bone(); b.name = j.name; const o = j.parent < 0 ? j.pos : sub(j.pos, S.joints[j.parent].pos); b.position.set(o[0], o[1], o[2]); return b; }); S.joints.forEach((j, i) => (j.parent < 0 ? group : bones[j.parent]).add(bones[i])); group.updateMatrixWorld(true);
      const skeleton = new t.Skeleton(bones), skinned = [], hidden = [];
      for (const p of parts) {
        const src = V.meshes.find((x) => x.userData.part === p.name); if (!src) continue; const g = new t.BufferGeometry(), sk = skins[p.name], n = sk.restPos.length / 3;
        for (const k of Object.keys(src.geometry.attributes)) if (!["position", "normal", "tangent"].includes(k) && src.geometry.attributes[k].count === n) g.setAttribute(k, src.geometry.attributes[k].clone());
        g.setAttribute("position", new t.BufferAttribute(sk.restPos, 3)); if (p.idx) g.setIndex(new t.BufferAttribute(new Uint32Array(p.idx), 1)); g.computeVertexNormals(); g.setAttribute("skinIndex", new t.BufferAttribute(sk.joints, 4)); g.setAttribute("skinWeight", new t.BufferAttribute(sk.weights, 4));
        const mesh = new t.SkinnedMesh(g, src.material.clone()); mesh.frustumCulled = false; mesh.castShadow = src.castShadow; mesh.receiveShadow = src.receiveShadow; group.add(mesh); mesh.bind(skeleton, new t.Matrix4()); skinned.push(mesh); src.visible = false; hidden.push(src);
      }
      V.scene.add(group); return (built = { t, group, skeleton, skinned, hidden, model: m, first: V.meshes[0], mixer: new t.AnimationMixer(group), action: null, parts });
    }
    const fresh = () => built && built.model === model() && built.first === V.meshes[0];
    async function play(mv, keepTime) {
      const my = ++ticket; cur = mv; speed = mv.speed; if (!fresh()) await build(); if (my !== ticket || !built) return false;
      const sc = await sceneOf(built.model, { moves: [Object.assign({}, mv, { speed: 1 })] }); if (my !== ticket || !built) return false; const c = sc.clips[0], t = built.t, times = Float32Array.from({ length: c.frames }, (_, f) => f / FPS), at = keepTime && built.action ? built.action.time : 0;
      const tracks = [new t.VectorKeyframeTrack("hips.position", times, c.root)]; for (let j = 0; j < JN; j++) { const r = new Float32Array(c.frames * 4); for (let f = 0; f < c.frames; f++) r.set(c.rot.subarray((f * JN + j) * 4, (f * JN + j) * 4 + 4), f * 4); tracks.push(new t.QuaternionKeyframeTrack(Rig.JOINTS[j] + ".quaternion", times, r)); }
      built.mixer.stopAllAction(); if (built.clip) built.mixer.uncacheClip(built.clip); built.clip = new t.AnimationClip(c.name, -1, tracks); built.action = built.mixer.clipAction(built.clip); if (!mv.loop) { built.action.setLoop(t.LoopOnce); built.action.clampWhenFinished = true; } built.action.play(); built.action.time = Math.min(at, built.clip.duration); built.mixer.update(0); playing = true; if (!raf) { last = performance.now(); raf = requestAnimationFrame(tick); } return true;
    }
    function tick(now) { raf = requestAnimationFrame(tick); const dt = Math.min(0.1, Math.max(0, (now - last) / 1000)); last = now; if (a.showingBefore && a.showingBefore()) { stop(); return; } if (built && !fresh() && !again) { if (cur && riggedParts(model()).length) { again = true; play(cur).catch(() => stop()).then(() => { again = false; }); } else stop(); return; } if (built && built.action && playing) { built.mixer.update(dt * speed); V.dirty = true; } }
    function stop() { ticket++; cancelAnimationFrame(raf); raf = 0; cur = null; drop(); for (const m of V.meshes) m.visible = true; V.dirty = true; }
    /** The scene was drawn anew (a movement was added, a colour changed): the standing copy stays hidden and the moving one stays on screen until its replacement is ready. */
    function redrawn() { if (cur && built && riggedParts(model()).length && !(a.showingBefore && a.showingBefore())) for (const m of V.meshes) if (built.parts.some((p) => p.name === m.userData.part)) m.visible = false; }
    return { play, stop, redrawn, get on() { return !!cur; }, get current() { return cur; }, get playing() { return playing && !!built && !!built.action && (built.action.isRunning() || !built.action.paused); }, pause() { playing = false; }, resume() { if (built && built.action) { if (built.action.paused) built.action.reset().play(); playing = true; } }, setSpeed(v) { speed = v; if (cur) cur.speed = v; }, seek(sec) { if (built && built.action) { playing = false; built.action.paused = false; built.action.time = sec; built.mixer.update(0); V.dirty = true; } }, get built() { return built; } };
  }

  let panel = null;
  api.afterScene = () => { if (panel) panel.preview.redrawn(); };
  function openPanel(a, ctx) {
    if (a.refuseInBefore && a.refuseInBefore()) return; if (panel) panel.close(); if (!doc.getElementById("m3mv-style")) doc.head.appendChild(el("style", { id: "m3mv-style", text: css + (C.sxText ? "\n" + C.sxText(css) : "") }));
    const box = el("div", { class: "m3mv", role: "dialog", "aria-label": "Movements" }), status = el("div", { class: "st", role: "status" }), closeBtn = el("button", { "aria-label": "Close", title: "Close (Esc)", text: "✕" }), pv = makePreview(a), model = () => (a.S.hist ? a.S.hist.model : null);
    const bRig = el("button", { class: "go", text: "Build the skeleton first" }), bPlay = el("button", { text: "⏸ Pause" }), bAdd = el("button", { class: "go", text: "＋ Add to the model" }), spd = el("input", { type: "range", min: "0.25", max: "2", step: "0.05", value: "1", "aria-label": "Speed" }), spdN = el("span", { text: "1×" }), spot = el("input", { type: "checkbox" }), loop = el("input", { type: "checkbox" });
    const search = el("input", { type: "search", placeholder: "Search: walk, sit, punch…", "aria-label": "Search movements" }), list = el("div"), own = el("div"), none = el("p", { text: "Nothing matches. Try a simpler word, like walk or sit." }); none.hidden = true;
    const ctl = el("div", { class: "ctl" }, [el("div", { class: "row" }, [bPlay, bAdd]), el("div", { class: "row" }, [el("span", { text: "Speed" }), spd, spdN]), el("div", { class: "row" }, [el("label", {}, [spot, el("span", { text: "On the spot" })]), el("label", {}, [loop, el("span", { text: "Repeat" })])])]);
    box.append(el("h3", {}, [el("span", { text: "🏃 Movements" }), closeBtn]), el("p", { text: "Click a movement to see your character do it. Add the ones you like: they go into GLB and FBX files and web pages." }), status, bRig, ctl, own, search, list, none);
    const btns = new Map(), secs = []; for (const g of GROUPS) { const s = el("div", {}, [el("h4", { text: g[1] })]); for (const e of CATALOG.filter((x) => x.group === g[0])) { const b = el("button", { text: e.name, "data-move": e.id, "aria-pressed": "false" }); b.addEventListener("click", () => show(settings(e, movesOf(model()).find((x) => x.id === e.id) || {}))); btns.set(e.id, b); s.appendChild(b); } secs.push(s); list.appendChild(s); }
    doc.body.appendChild(box);
    const say = (t, bad) => { status.textContent = t; status.className = "st" + (bad ? " err" : ""); }; let sel = null, seen = null, seenMoves = "";
    const pick = () => ({ id: sel.id, spot: spot.checked, loop: loop.checked, speed: Number(spd.value) });
    async function show(mv, keep) {
      if (!riggedParts(model()).length) { refresh(); return; } sel = mv; spot.checked = mv.spot; loop.checked = mv.loop; spd.value = String(mv.speed); spdN.textContent = mv.speed + "×"; paint(); say("Loading “" + moveName(mv) + "”…");
      try { if (await pv.play({ ...mv }, keep)) say("Showing “" + moveName(mv) + "”. Your model itself is not changed."); } catch (e) { say(e.message, true); } paint();
    }
    function paint() {
      const ready = riggedParts(model()).length > 0, has = movesOf(model()); bRig.hidden = ready; ctl.hidden = !ready; search.hidden = list.hidden = !ready; for (const [id, b] of btns) { const on = !!sel && pv.on && sel.id === id; b.classList.toggle("on", on); b.setAttribute("aria-pressed", String(on)); }
      bPlay.disabled = !pv.on; bPlay.textContent = pv.on && !pv.playing ? "▶ Play" : "⏸ Pause"; bAdd.disabled = !sel; const old = sel && has.find((x) => x.id === sel.id); bAdd.textContent = old ? "Update on the model" : "＋ Add to the model"; if (old && JSON.stringify(old) === JSON.stringify(settings(BY_ID.get(old.id), pick()))) { bAdd.disabled = true; bAdd.textContent = "✓ On the model"; }
      own.textContent = ""; if (ready && has.length) { own.appendChild(el("h4", { text: "On this model (" + has.length + " of " + MAX_MOVES + ")" })); for (const m of has) { const see = el("button", { text: "▶ " + moveName(m) }), rm = el("button", { text: "✕", title: "Remove " + moveName(m), "aria-label": "Remove " + moveName(m), "data-remove": m.id }); see.addEventListener("click", () => show({ ...m })); rm.addEventListener("click", () => { ctx.run([{ op: "motion_remove", target: { part: "all" }, name: m.id }], "Removed “" + moveName(m) + "”."); refresh(); }); own.appendChild(el("div", { class: "row own" }, [see, rm])); } }
    }
    function refresh() {
      const m = model(), ready = riggedParts(m).length > 0; seen = m; seenMoves = JSON.stringify(movesOf(m)); if (!ready) { pv.stop(); const stale = m && m.parts.some((p) => p.rig); say(stale ? "The character was changed after its skeleton was built. Build it again to go on." : "Your character needs a skeleton before it can move. It takes one click. It should stand upright and face the front.", stale); bRig.textContent = stale ? "Build the skeleton again" : "Build the skeleton first"; } else if (!pv.on) say("Ready. Pick a movement."); paint();
    }
    bRig.addEventListener("click", () => { if (!ctx.needModel()) return; say("Building the skeleton…"); setTimeout(() => { const ok = ctx.run([{ op: "rig_auto", target: a.S.selected ? { part: a.S.selected } : { part: "all" } }], "Built the skeleton."); refresh(); if (!ok) say("The skeleton was not built. " + (a.S.note || ""), true); }, 30); });
    bPlay.addEventListener("click", () => { if (pv.playing) pv.pause(); else pv.resume(); paint(); });
    bAdd.addEventListener("click", () => { if (!sel) return; const mv = pick(); if (ctx.run([{ op: "motion_add", target: { part: "all" }, name: mv.id, spot: mv.spot, speed: mv.speed, loop: mv.loop }], "Added “" + moveName(mv) + "”.")) say("“" + moveName(mv) + "” is on the model. Export ▸ GLB, FBX or web page to use it."); else say(a.S.note || "The movement was not added.", true); paint(); });
    spd.addEventListener("input", () => { spdN.textContent = spd.value + "×"; pv.setSpeed(Number(spd.value)); if (sel) sel.speed = Number(spd.value); paint(); }); for (const c of [spot, loop]) c.addEventListener("change", () => { if (sel && pv.on) show(pick(), true); });
    search.addEventListener("input", () => { const k = plain(search.value); let any = false; secs.forEach((s, i) => { let n = 0; for (const e of CATALOG) if (e.group === GROUPS[i][0]) { const hit = !k || k.split(" ").every((w) => (plain(e.name) + " " + plain(e.groupLabel)).includes(w)); btns.get(e.id).hidden = !hit; if (hit) n++; } s.hidden = !n; any = any || n > 0; }); none.hidden = any; });
    const timer = setInterval(() => { const m = model(); if (m !== seen && (m === null || seen === null || JSON.stringify(movesOf(m)) !== seenMoves || !riggedParts(m).length !== ctl.hidden)) refresh(); else { seen = m; const l = pv.on && !pv.playing ? "▶ Play" : "⏸ Pause"; if (bPlay.textContent !== l) paint(); } }, 400);
    const onKey = (e) => { if (e.key === "Escape") { e.stopPropagation(); close(); } }; doc.addEventListener("keydown", onKey, true);
    function close() { clearInterval(timer); doc.removeEventListener("keydown", onKey, true); pv.stop(); box.remove(); panel = null; } closeBtn.addEventListener("click", close); panel = { el: box, close, preview: pv }; api.panel = () => panel; refresh();
  }
  const Ext = window.SyokMesh3DExt; if (Ext && Ext.add) Ext.add({ id: "movements", menu: "Tools", label: "🏃 Movements…", run(a, ctx) { if (!ctx.needModel()) return; openPanel(a, ctx); } });
})(typeof window !== "undefined" ? window : globalThis);
