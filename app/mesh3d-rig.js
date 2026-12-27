/*
 * Syok AI — 🧊 3D Studio: Auto-rig and pose. Menu: Tools → "🦴 Auto-rig and pose…" (registered with SyokMesh3DExt, see mesh3d-ext.js).
 *
 * For a standing humanoid character (upright, y up, facing +z, arms out in a T/A pose or hanging by the sides; one part or several):
 *   findLandmarks(parts)        head top, neck, shoulders, crotch, hands, feet, found from the silhouette (the outline seen from the front)
 *   buildSkeleton(landmarks)    17 joints with parents and bone lengths
 *   skinWeights(part, skeleton) up to 4 bones per vertex (distance to the bone segments, then smoothed over the mesh)
 *   pose(part, rig, angles)     linear blend skinning from the REST pose kept in the rig (so posing again never adds error)
 * Edit operations (replayable, so undo / redo / saved versions / Team models work): rig_auto, rig_pose, rig_clear.
 * The rig lives on the part as part.rig (the base core copies a part with {...p}, so it travels with the part; operations that build
 * a NEW part from an old one — hollow, boolean, split… — do not carry it, and a move / scale / sculpt after rigging makes the rig
 * out of date: it is then refused with a plain message and the person rigs again).
 * Left/right: the character faces +z, its LEFT side is +x. Joint angles are degrees, x then y then z, about axes that follow the
 * parent joint. For the right side y and z are mirrored, so the same numbers on both sides give a mirror-image pose.
 * Units are millimetres (any scale works). Clean-room: textbook linear blend skinning; nothing copied from other tools.
 */
(function (root) {
  "use strict";
  const clamp = (v, a, b) => Math.min(b, Math.max(a, v));
  const lerp3 = (a, b, t) => [a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t, a[2] + (b[2] - a[2]) * t];

  // ------------------------------------------------------------------ the skeleton layout
  const JOINTS = ["hips", "spine", "chest", "neck", "head", "shoulder_L", "elbow_L", "wrist_L", "hip_L", "knee_L", "ankle_L", "shoulder_R", "elbow_R", "wrist_R", "hip_R", "knee_R", "ankle_R"];
  const PARENT = [-1, 0, 1, 2, 3, 2, 5, 6, 0, 8, 9, 2, 11, 12, 0, 14, 15];
  const LABEL = { hips: "Hips", spine: "Lower back", chest: "Chest", neck: "Neck", head: "Head", shoulder_L: "Left shoulder", elbow_L: "Left elbow", wrist_L: "Left wrist", hip_L: "Left hip", knee_L: "Left knee", ankle_L: "Left ankle", shoulder_R: "Right shoulder", elbow_R: "Right elbow", wrist_R: "Right wrist", hip_R: "Right hip", knee_R: "Right knee", ankle_R: "Right ankle" };
  const PRESETS = {
    "T-pose (rest)": {},
    "A-pose": { shoulder_L: [0, 0, -40], shoulder_R: [0, 0, -40] },
    "Arms up": { shoulder_L: [0, 0, 80], shoulder_R: [0, 0, 80] },
    "Walk": { shoulder_L: [0, -25, -65], shoulder_R: [0, 25, -65], elbow_L: [0, -25, 0], elbow_R: [0, -8, 0], hip_L: [-25, 0, 0], hip_R: [20, 0, 0], knee_L: [8, 0, 0], knee_R: [32, 0, 0], ankle_L: [-5, 0, 0], ankle_R: [10, 0, 0] },
  };
  const presetKey = (n) => String(n || "").toLowerCase().replace(/[^a-z]/g, "").replace(/rest$/, "");
  function presetAngles(name) { const k = presetKey(name); for (const n of Object.keys(PRESETS)) if (presetKey(n) === k) return JSON.parse(JSON.stringify(PRESETS[n])); return null; }

  // ------------------------------------------------------------------ gathering the geometry
  function gather(input) {
    const list = Array.isArray(input) ? input : input && input.parts ? input.parts : input ? [input] : [];
    return list.filter((p) => p && p.pos && p.pos.length >= 9);
  }
  const refuse = (why) => { const e = new Error("This does not look like a standing character: " + why); e.notHumanoid = true; return e; };

  // ------------------------------------------------------------------ 1. landmarks
  /** Finds the key points of a standing humanoid from its front silhouette. Throws a plain-English Error when the shape is not one. */
  function findLandmarks(input) {
    const parts = gather(input);
    if (!parts.length) throw refuse("there is no 3D shape to look at.");
    let minX = Infinity, maxX = -Infinity, minY = Infinity, maxY = -Infinity, minZ = Infinity, maxZ = -Infinity, nv = 0;
    for (const p of parts) { const P = p.pos; for (let i = 0; i < P.length; i += 3) { const x = P[i], y = P[i + 1], z = P[i + 2]; if (!(Number.isFinite(x) && Number.isFinite(y) && Number.isFinite(z))) throw refuse("the model contains broken numbers."); if (x < minX) minX = x; if (x > maxX) maxX = x; if (y < minY) minY = y; if (y > maxY) maxY = y; if (z < minZ) minZ = z; if (z > maxZ) maxZ = z; } nv += P.length / 3; }
    const H = maxY - minY, W = maxX - minX, D = maxZ - minZ;
    if (!(H > 0) || nv < 12) throw refuse("the shape is flat or empty.");
    if (W > 1.7 * H) throw refuse("it is much wider than it is tall (a character must stand upright, with the head towards +y).");
    if (D > 0.8 * H) throw refuse("it is much deeper than it is tall (a character must stand upright, with the head towards +y).");

    // --- the silhouette seen from the front (x across, y up): 240 rows, square cells
    const NY = 240, s = H / NY, NX = Math.ceil(W / s) + 2, occ = new Uint8Array(NX * NY);
    const mark = (fx, fy) => { let c = Math.floor(fx), r = Math.floor(fy); if (c < 0) c = 0; else if (c >= NX) c = NX - 1; if (r < 0) r = 0; else if (r >= NY) r = NY - 1; occ[r * NX + c] = 1; };
    const edge = (ax, ay, bx, by) => { const dx = bx - ax, dy = by - ay, n = Math.ceil(Math.max(Math.abs(dx), Math.abs(dy)) * 2) + 1; for (let k = 0; k <= n; k++) mark(ax + dx * k / n, ay + dy * k / n); };
    for (const p of parts) {
      const P = p.pos, I = p.idx, nt = I ? I.length / 3 : Math.floor(P.length / 9);
      for (let t = 0; t < nt; t++) {
        const i0 = (I ? I[t * 3] : t * 3) * 3, i1 = (I ? I[t * 3 + 1] : t * 3 + 1) * 3, i2 = (I ? I[t * 3 + 2] : t * 3 + 2) * 3;
        const ax = (P[i0] - minX) / s, ay = (P[i0 + 1] - minY) / s, bx = (P[i1] - minX) / s, by = (P[i1 + 1] - minY) / s, cx = (P[i2] - minX) / s, cy = (P[i2 + 1] - minY) / s;
        edge(ax, ay, bx, by); edge(bx, by, cx, cy); edge(cx, cy, ax, ay);
        const x0 = Math.max(0, Math.floor(Math.min(ax, bx, cx))), x1 = Math.min(NX - 1, Math.floor(Math.max(ax, bx, cx))), y0 = Math.max(0, Math.floor(Math.min(ay, by, cy))), y1 = Math.min(NY - 1, Math.floor(Math.max(ay, by, cy)));
        if ((x1 - x0 + 1) * (y1 - y0 + 1) > 4) {
          const det = (by - cy) * (ax - cx) + (cx - bx) * (ay - cy); if (Math.abs(det) < 1e-9) continue;
          for (let r = y0; r <= y1; r++) for (let c = x0; c <= x1; c++) {
            const px = c + 0.5, py = r + 0.5, l1 = ((by - cy) * (px - cx) + (cx - bx) * (py - cy)) / det, l2 = ((cy - ay) * (px - cx) + (ax - cx) * (py - cy)) / det, l3 = 1 - l1 - l2;
            if (l1 >= -1e-6 && l2 >= -1e-6 && l3 >= -1e-6) occ[r * NX + c] = 1;
          }
        }
      }
    }
    const rowOfY = (y) => clamp(Math.floor((y - minY) / s), 0, NY - 1), yOfRow = (r) => minY + (r + 0.5) * s, xOfCell = (c) => minX + c * s;
    const rows = []; // runs of filled cells per row; a single empty cell between two filled ones is closed
    for (let r = 0; r < NY; r++) {
      const runs = []; let a = -1, last = -1;
      for (let c = 0; c < NX; c++) if (occ[r * NX + c]) { if (a < 0) a = c; else if (c - last > 2) { runs.push([a, last]); a = c; } last = c; }
      if (a >= 0) runs.push([a, last]); rows.push(runs);
    }
    const wid = rows.map((ru) => (ru.length ? (ru[ru.length - 1][1] + 1 - ru[0][0]) * s : 0));
    const ws = wid.map((_, r) => { const a = wid[Math.max(0, r - 1)], b = wid[r], c = wid[Math.min(NY - 1, r + 1)]; return (a + b + c) / 3; });

    // --- the middle line, from the head
    let hx0 = Infinity, hx1 = -Infinity; for (const p of parts) { const P = p.pos; for (let i = 0; i < P.length; i += 3) { const y = P[i + 1]; if (y >= minY + 0.9 * H && y <= minY + 0.97 * H) { if (P[i] < hx0) hx0 = P[i]; if (P[i] > hx1) hx1 = P[i]; } } }
    const cx = hx1 >= hx0 ? (hx0 + hx1) / 2 : (minX + maxX) / 2, cxCell = Math.floor((cx - minX) / s);

    // --- the neck: the narrowest place in the upper part, with a head above it and wider shoulders below it
    const ra = rowOfY(minY + 0.76 * H), rb = rowOfY(minY + 0.92 * H);
    let rn = -1, wmin = Infinity; for (let r = ra; r <= rb; r++) if (ws[r] > 0 && ws[r] < wmin - 1e-9) { wmin = ws[r]; rn = r; }
    if (rn < 0) throw refuse("I could not find a head, neck and shoulders.");
    const thr = wmin * 1.2 + s; let rTop = rn, rBot = rn;
    while (rTop + 1 <= rowOfY(minY + 0.95 * H) && ws[rTop + 1] <= thr) rTop++;
    while (rBot - 1 >= rowOfY(minY + 0.7 * H) && ws[rBot - 1] <= thr) rBot--;
    const neckTopY = minY + (rTop + 1) * s, neckBotY = minY + rBot * s;
    let headW = 0; for (let r = rTop + 1; r < NY; r++) headW = Math.max(headW, wid[r]);
    let shW = 0; for (let r = Math.max(0, rBot - Math.round(0.14 * H / s)); r < rBot; r++) shW = Math.max(shW, wid[r]);
    const headH = maxY - neckTopY;
    if (!(headW >= 1.3 * wmin) || !(shW >= 1.8 * wmin) || !(headH >= 0.05 * H && headH <= 0.3 * H) || wmin > 0.3 * H) throw refuse("I could not find a head on a narrower neck above wider shoulders" + (wmin > 0 && headW < 1.3 * wmin && shW < 1.8 * wmin ? " (the outline is about the same width from top to bottom)." : "."));
    const lowW = wid[rowOfY(minY + 0.25 * H)];
    if (!(lowW >= 0.05 * H && lowW <= 0.6 * H)) throw refuse("I could not find two legs under the body.");
    const guessed = [];

    // --- the crotch: the highest row, between 34% and 62% of the height, where the gap between the legs is still open
    let crotchY = -1;
    for (let r = rowOfY(minY + 0.62 * H); r >= rowOfY(minY + 0.34 * H); r--) { const ru = rows[r]; let gap = false; for (let i = 0; i + 1 < ru.length; i++) if (ru[i][1] < cxCell && ru[i + 1][0] > cxCell) { gap = true; break; } if (gap) { crotchY = minY + (r + 1) * s; break; } }
    if (crotchY < 0) { crotchY = minY + 0.47 * H; guessed.push("crotch (the legs touch, so 47% of the height was used)"); }

    // --- torso half-width (the run that holds the middle line, a third of the way up the torso)
    const rT = rowOfY(crotchY + 0.35 * (neckBotY - crotchY)); let torsoHalf = 0.12 * H;
    for (const ru of rows[rT]) if (ru[0] <= cxCell && ru[1] >= cxCell) torsoHalf = Math.max(cx - xOfCell(ru[0]), xOfCell(ru[1] + 1) - cx);
    torsoHalf = clamp(torsoHalf, 0.04 * H, 0.3 * H);

    // --- front outline extremes in the arm zone
    const rLo = rowOfY(crotchY - 0.1 * H), rHi = rowOfY(neckBotY + 0.02 * H);
    let extL = cx, extR = cx; { const yLo = minY + rLo * s, yHi = minY + (rHi + 1) * s; for (const p of parts) { const P = p.pos; for (let i = 0; i < P.length; i += 3) { const y = P[i + 1]; if (y >= yLo && y <= yHi) { if (P[i] > extR) extR = P[i]; if (P[i] < extL) extL = P[i]; } } } }
    const spreadL = extR - cx, spreadR = cx - extL; // L is +x
    const armsOut = Math.max(spreadL, spreadR) >= 0.24 * H;

    // --- points on the real surface, for the depth (z) of each landmark
    const zNear = (x, y, rad, fall) => { let sz = 0, n = 0; const r2 = rad * rad; for (const p of parts) { const P = p.pos; for (let i = 0; i < P.length; i += 3) { const dx = P[i] - x, dy = P[i + 1] - y; if (dx * dx + dy * dy <= r2) { sz += P[i + 2]; n++; } } } return n ? sz / n : fall; };
    const zBand = (y0, y1, xa, xb, fall) => { let sz = 0, n = 0; for (const p of parts) { const P = p.pos; for (let i = 0; i < P.length; i += 3) { const y = P[i + 1], x = P[i]; if (y >= y0 && y <= y1 && x >= xa && x <= xb) { sz += P[i + 2]; n++; } } } return n ? sz / n : fall; };
    const midZ = (minZ + maxZ) / 2;
    const torsoZ = zBand(crotchY, neckBotY, cx - torsoHalf * 0.9, cx + torsoHalf * 0.9, midZ);
    const neckBase = [cx, neckBotY, zBand(neckBotY, neckTopY, cx - wmin, cx + wmin, torsoZ)];
    const headBase = [cx, neckTopY, neckBase[2]];
    const headTop = [cx, maxY, zBand(maxY - 0.04 * H, maxY, cx - 0.1 * H, cx + 0.1 * H, torsoZ)];
    const shDefault = neckBotY - 0.05 * H;
    const arms = {};
    for (const side of ["L", "R"]) {
      const sg = side === "L" ? 1 : -1, ext = side === "L" ? spreadL : spreadR, extX = cx + sg * ext;
      const edgeOf = (r) => (rows[r].length ? (sg > 0 ? xOfCell(rows[r][rows[r].length - 1][1] + 1) : xOfCell(rows[r][0][0])) : cx);
      let hand, sh;
      if (armsOut) {
        let r0 = rLo; for (let r = rLo; r <= rHi; r++) if (Math.abs(edgeOf(r) - cx) > Math.abs(edgeOf(r0) - cx) + 1e-9) r0 = r;
        const ok = (r) => r >= rLo && r <= rHi && Math.abs(edgeOf(r) - cx) >= ext - 2.5 * s; let a = r0, b = r0; while (ok(a - 1)) a--; while (ok(b + 1)) b++;
        const hy = (yOfRow(a) + yOfRow(b)) / 2, hz = zNear(extX, hy, 0.05 * H, torsoZ);
        hand = [extX, hy, hz];
        const shy = Math.abs(hy - shDefault) <= 0.07 * H ? hy : shDefault;
        sh = [cx + sg * torsoHalf, shy, hz];
      } else {
        // arms hanging: the outermost edge is the arm; the lowest row that still reaches it is the fingertip
        const rS = rowOfY(shDefault - 0.08 * H); let thick = 0.05 * H;
        const ru = rows[rowOfY(shDefault - 0.15 * H)]; if (ru.length >= 2) { const o = sg > 0 ? ru[ru.length - 1] : ru[0], inner = sg > 0 ? xOfCell(o[0]) : xOfCell(o[1] + 1); if (Math.abs(inner - cx) >= torsoHalf * 0.9) thick = (o[1] + 1 - o[0]) * s; }
        thick = clamp(thick, 0.03 * H, 0.09 * H);
        const axisX = extX - sg * thick / 2, out = (r) => Math.abs(edgeOf(r) - cx);
        // Arms seldom hang perfectly upright: start at the row where the arm is farthest out (not at the shoulder) and follow its edge down. The edge may drift inwards a little; at the fingertip it jumps to the leg.
        let b = rS; for (let r = rS; r >= rLo; r--) if (out(r) > out(b) + 1e-9) b = r;
        while (b - 1 >= rLo && out(b - 1) >= ext - 0.05 * H && out(b) - out(b - 1) <= 2.5 * s) b--;
        const tipY = clamp(minY + b * s, shDefault - 0.5 * H, shDefault - 0.2 * H);
        const hz = zNear(axisX, tipY + 0.04 * H, 0.05 * H, torsoZ), sz = zNear(axisX, shDefault - 0.08 * H, 0.05 * H, torsoZ);
        hand = [axisX, tipY, hz]; sh = [cx + sg * clamp(out(rS) - thick / 2, Math.min(torsoHalf, ext - thick / 2), ext - thick / 2), shDefault, sz]; // the shoulder lies where the arm begins, not straight above the hand
        if (b >= rS) guessed.push("hand length (the arm was not visible away from the body)");
      }
      arms[side] = { hand, shoulder: sh };
    }
    const hipY = crotchY + 0.05 * H, legs = {};
    for (const side of ["L", "R"]) {
      const sg = side === "L" ? 1 : -1;
      const legAt = (y) => { const ru = rows[rowOfY(y)]; const cand = ru.filter((q) => sg * ((xOfCell(q[0]) + xOfCell(q[1] + 1)) / 2 - cx) > 0); if (!cand.length) return null; const q = sg > 0 ? cand[0] : cand[cand.length - 1]; const w = (q[1] + 1 - q[0]) * s, inner = sg > 0 ? xOfCell(q[0]) : xOfCell(q[1] + 1); let center = (xOfCell(q[0]) + xOfCell(q[1] + 1)) / 2; if (w > 0.22 * H) center = inner + sg * 0.07 * H; if (q[0] <= cxCell && q[1] >= cxCell) center = cx + sg * w / 4; return center; };
      const hx = legAt(crotchY - 0.06 * H), ax = legAt(minY + 0.06 * H);
      const hipX = hx === null ? cx + sg * 0.06 * H : hx, ankX = ax === null ? hipX : ax;
      const legZ = zBand(minY + 0.2 * H, minY + 0.35 * H, sg > 0 ? cx : -Infinity, sg > 0 ? Infinity : cx, torsoZ);
      let toeZ = -Infinity; for (const p of parts) { const P = p.pos; for (let i = 0; i < P.length; i += 3) if (P[i + 1] < minY + 0.08 * H && sg * (P[i] - cx) > 0 && P[i + 2] > toeZ) toeZ = P[i + 2]; }
      if (!(toeZ > legZ)) toeZ = legZ + 0.05 * H;
      legs[side] = { hip: [hipX, hipY, legZ], ankle: [ankX, minY + 0.045 * H, legZ], toe: [ankX, minY + 0.02 * H, toeZ] };
    }
    // a character is nearly always left/right symmetric: measuring noise of a few millimetres is averaged away when both sides agree
    const sym = (a, b) => { if (Math.hypot(a[0] - cx + (b[0] - cx), a[1] - b[1], a[2] - b[2]) > 0.03 * H) return; const dx = ((a[0] - cx) - (b[0] - cx)) / 2, y = (a[1] + b[1]) / 2, z = (a[2] + b[2]) / 2; a[0] = cx + dx; b[0] = cx - dx; a[1] = b[1] = y; a[2] = b[2] = z; };
    sym(arms.L.shoulder, arms.R.shoulder); sym(arms.L.hand, arms.R.hand); sym(legs.L.hip, legs.R.hip); sym(legs.L.ankle, legs.R.ankle); sym(legs.L.toe, legs.R.toe);
    const dropAngle = (a) => Math.atan2(Math.abs(a.shoulder[1] - a.hand[1]), Math.abs(a.hand[0] - a.shoulder[0])) * 180 / Math.PI;
    const pose = !armsOut ? "arms down" : dropAngle(arms.L) < 15 ? "T-pose" : "A-pose";
    return {
      height: H, width: W, depth: D, minY, maxY, cx, torsoZ, scale: s, pose, guessed, torsoHalf,
      headTop, headBase, neckBase, crotch: [cx, crotchY, torsoZ],
      shoulderL: arms.L.shoulder, shoulderR: arms.R.shoulder, handL: arms.L.hand, handR: arms.R.hand,
      hipL: legs.L.hip, hipR: legs.R.hip, ankleL: legs.L.ankle, ankleR: legs.R.ankle, toeL: legs.L.toe, toeR: legs.R.toe,
    };
  }
  /** { ok, message } instead of an exception. */
  function isHumanoid(input) { try { findLandmarks(input); return { ok: true, message: "" }; } catch (e) { return { ok: false, message: e.message }; } }

  // ------------------------------------------------------------------ 2. skeleton
  function buildSkeleton(lm) {
    const L = lm, hipsP = [L.cx, L.crotch[1] + 0.05 * L.height, L.torsoZ];
    const spine = lerp3(hipsP, L.neckBase, 0.35), chest = lerp3(hipsP, L.neckBase, 0.7);
    const side = (S) => {
      const sh = L["shoulder" + S], hand = L["hand" + S], wrist = lerp3(sh, hand, 0.82), elbow = lerp3(sh, wrist, 0.55);
      const hip = L["hip" + S], ank = L["ankle" + S], knee = lerp3(hip, ank, 0.5);
      return { sh, elbow, wrist, hand, hip, knee, ank, toe: L["toe" + S] };
    };
    const l = side("L"), r = side("R");
    const pos = [hipsP, spine, chest, L.neckBase, L.headBase, l.sh, l.elbow, l.wrist, l.hip, l.knee, l.ank, r.sh, r.elbow, r.wrist, r.hip, r.knee, r.ank];
    const end = [spine, chest, L.neckBase, L.headBase, L.headTop, l.elbow, l.wrist, l.hand, l.knee, l.ank, l.toe, r.elbow, r.wrist, r.hand, r.knee, r.ank, r.toe];
    const lengths = pos.map((p, i) => Math.hypot(end[i][0] - p[0], end[i][1] - p[1], end[i][2] - p[2]));
    return { names: JOINTS.slice(), parent: PARENT.slice(), pos: pos.map((p) => p.slice()), end: end.map((p) => p.slice()), lengths, height: L.height };
  }

  // ------------------------------------------------------------------ 3. skin weights
  /** Up to 4 bones per vertex. Returns { idx: Uint8Array(4n), w: Float32Array(4n), stats }. Bone j is the segment skeleton.pos[j] → skeleton.end[j]. */
  function skinWeights(part, sk) {
    const P = part.pos, n = P.length / 3, J = sk.names.length, I = part.idx;
    let mn = [Infinity, Infinity, Infinity], mx = [-Infinity, -Infinity, -Infinity];
    for (let i = 0; i < P.length; i += 3) for (let a = 0; a < 3; a++) { const v = P[i + a]; if (v < mn[a]) mn[a] = v; if (v > mx[a]) mx[a] = v; }
    const ext = Math.max(mx[0] - mn[0], mx[1] - mn[1], mx[2] - mn[2], 1e-9), cell = Math.max(ext, sk.height) * 2e-5;
    // vertices at the same place (hard edges are often stored twice) must move together: weld them for the maths
    const uid = new Int32Array(n), map = new Map(); let U = 0; const first = [];
    for (let i = 0; i < n; i++) {
      const k = Math.round((P[i * 3] - mn[0]) / cell) + Math.round((P[i * 3 + 1] - mn[1]) / cell) * 131072 + Math.round((P[i * 3 + 2] - mn[2]) / cell) * 17179869184;
      let u = map.get(k); if (u === undefined) { u = U++; map.set(k, u); first.push(i); } uid[i] = u;
    }
    const D = new Float32Array(U * J), nearest = new Uint8Array(U), rsum = new Float64Array(J), rcnt = new Float64Array(J);
    for (let u = 0; u < U; u++) {
      const q = first[u] * 3, x = P[q], y = P[q + 1], z = P[q + 2]; let best = Infinity, bj = 0;
      for (let j = 0; j < J; j++) {
        const a = sk.pos[j], b = sk.end[j], abx = b[0] - a[0], aby = b[1] - a[1], abz = b[2] - a[2], l2 = abx * abx + aby * aby + abz * abz;
        const t = l2 > 0 ? clamp(((x - a[0]) * abx + (y - a[1]) * aby + (z - a[2]) * abz) / l2, 0, 1) : 0;
        const dx = x - (a[0] + abx * t), dy = y - (a[1] + aby * t), dz = z - (a[2] + abz * t), d = Math.sqrt(dx * dx + dy * dy + dz * dz);
        D[u * J + j] = d; if (d < best) { best = d; bj = j; }
      }
      nearest[u] = bj; rsum[bj] += best; rcnt[bj]++;
    }
    // each bone's own thickness: the average distance of the vertices that are nearest to it (so a thin arm is not out-voted by the wide torso)
    const floor = 0.01 * sk.height, rad = new Float64Array(J); let tot = 0, tn = 0; for (let j = 0; j < J; j++) { tot += rsum[j]; tn += rcnt[j]; }
    for (let j = 0; j < J; j++) rad[j] = Math.max(floor, rcnt[j] ? rsum[j] / rcnt[j] : tot / Math.max(1, tn));
    let W = new Float32Array(U * J);
    for (let u = 0; u < U; u++) {
      let smin = Infinity; for (let j = 0; j < J; j++) { const s = D[u * J + j] / rad[j]; if (s < smin) smin = s; }
      let sum = 0; for (let j = 0; j < J; j++) { const s = D[u * J + j] / rad[j], e = Math.exp(-3 * (s - smin)); W[u * J + j] = e; sum += e; }
      for (let j = 0; j < J; j++) W[u * J + j] /= sum;
    }
    // smooth over the mesh neighbours (a few passes; fewer on a coarse mesh so the blend stays about 2% of the height wide)
    const deg = new Int32Array(U + 1); let edgeSum = 0, edgeN = 0;
    const tris = I ? I.length / 3 : Math.floor(n / 3), T = (t, c) => uid[I ? I[t * 3 + c] : t * 3 + c];
    for (let t = 0; t < tris; t++) for (let c = 0; c < 3; c++) { const a = T(t, c), b = T(t, (c + 1) % 3); if (a !== b) { deg[a + 1]++; deg[b + 1]++; } }
    for (let u = 0; u < U; u++) deg[u + 1] += deg[u];
    const adj = new Int32Array(deg[U]), fill = deg.slice(0, U);
    for (let t = 0; t < tris; t++) for (let c = 0; c < 3; c++) { const a = T(t, c), b = T(t, (c + 1) % 3); if (a !== b) { adj[fill[a]++] = b; adj[fill[b]++] = a; if (t % 7 === 0) { const f = first[a] * 3, g = first[b] * 3; edgeSum += Math.hypot(P[f] - P[g], P[f + 1] - P[g + 1], P[f + 2] - P[g + 2]); edgeN++; } } }
    const avgEdge = edgeN ? edgeSum / edgeN : sk.height / 50, passes = clamp(Math.round(0.02 * sk.height / Math.max(avgEdge, 1e-9)), 2, 8);
    let W2 = new Float32Array(U * J);
    for (let pass = 0; pass < passes; pass++) {
      for (let u = 0; u < U; u++) {
        const a = deg[u], b = deg[u + 1], o = u * J;
        if (a === b) { for (let j = 0; j < J; j++) W2[o + j] = W[o + j]; continue; }
        for (let j = 0; j < J; j++) W2[o + j] = 0;
        for (let k = a; k < b; k++) { const q = adj[k] * J; for (let j = 0; j < J; j++) W2[o + j] += W[q + j]; }
        const inv = 0.5 / (b - a); for (let j = 0; j < J; j++) W2[o + j] = 0.5 * W[o + j] + W2[o + j] * inv;
      }
      const tmp = W; W = W2; W2 = tmp;
    }
    // keep the 4 largest, renormalise
    const uI = new Uint8Array(U * 4), uW = new Float32Array(U * 4); let zero = 0;
    for (let u = 0; u < U; u++) {
      const o = u * J, pick = [];
      for (let k = 0; k < 4; k++) { let bj = -1, bw = 0; for (let j = 0; j < J; j++) if (W[o + j] > bw && !pick.includes(j)) { bw = W[o + j]; bj = j; } if (bj < 0) break; pick.push(bj); }
      let sum = 0; for (const j of pick) sum += W[o + j];
      if (!(sum > 0)) { uI[u * 4] = nearest[u]; uW[u * 4] = 1; zero++; continue; }
      pick.forEach((j, k) => { uI[u * 4 + k] = j; uW[u * 4 + k] = W[o + j] / sum; });
    }
    const idx = new Uint8Array(n * 4), w = new Float32Array(n * 4);
    let minSum = Infinity, maxSum = -Infinity, maxInf = 0;
    for (let i = 0; i < n; i++) {
      const u = uid[i]; let sum = 0, cnt = 0; for (let k = 0; k < 4; k++) { idx[i * 4 + k] = uI[u * 4 + k]; w[i * 4 + k] = uW[u * 4 + k]; sum += uW[u * 4 + k]; if (uW[u * 4 + k] > 0) cnt++; }
      if (sum < minSum) minSum = sum; if (sum > maxSum) maxSum = sum; if (cnt > maxInf) maxInf = cnt;
    }
    return { idx, w, stats: { vertices: n, welded: U, zeroWeight: zero, minSum, maxSum, maxInfluences: maxInf, smoothingPasses: passes } };
  }

  // ------------------------------------------------------------------ 4. posing (linear blend skinning)
  function rotMat(ax, ay, az) { // R = Rz * Ry * Rx, degrees
    const r = Math.PI / 180, cx = Math.cos(ax * r), sx = Math.sin(ax * r), cy = Math.cos(ay * r), sy = Math.sin(ay * r), cz = Math.cos(az * r), sz = Math.sin(az * r);
    const a00 = cz * cy, a01 = -sz, a02 = cz * sy, a10 = sz * cy, a11 = cz, a12 = sz * sy, a20 = -sy, a21 = 0, a22 = cy;
    return [a00, a01 * cx + a02 * sx, -a01 * sx + a02 * cx, a10, a11 * cx + a12 * sx, -a11 * sx + a12 * cx, a20, a21 * cx + a22 * sx, -a21 * sx + a22 * cx];
  }
  function checkAngles(names, angles) {
    for (const k of Object.keys(angles || {})) {
      if (!names.includes(k)) throw new Error(`Unknown joint "${k}". Joints: ${names.join(", ")}.`);
      const a = angles[k]; if (!Array.isArray(a) || a.length !== 3 || a.some((v) => typeof v !== "number" || !Number.isFinite(v))) throw new Error(`Angles for ${k} must be three numbers [x, y, z] in degrees.`);
    }
  }
  /** World matrices (R: 9 numbers, t: 3) of every joint for the given angles; rest points map to posed points as R·q + t. */
  function jointMatrices(rig, angles) {
    const J = rig.joints.length, R = new Float64Array(J * 9), t = new Float64Array(J * 3);
    for (let j = 0; j < J; j++) {
      const name = rig.joints[j].name, p = rig.joints[j].pos; let a = (angles && angles[name]) || [0, 0, 0];
      if (name.endsWith("_R")) a = [a[0], -a[1], -a[2]]; // mirror the right side so equal numbers give a mirror image
      const Rl = rotMat(a[0], a[1], a[2]);
      const tl = [p[0] - (Rl[0] * p[0] + Rl[1] * p[1] + Rl[2] * p[2]), p[1] - (Rl[3] * p[0] + Rl[4] * p[1] + Rl[5] * p[2]), p[2] - (Rl[6] * p[0] + Rl[7] * p[1] + Rl[8] * p[2])];
      const par = rig.parent[j];
      if (par < 0) { for (let k = 0; k < 9; k++) R[j * 9 + k] = Rl[k]; for (let k = 0; k < 3; k++) t[j * 3 + k] = tl[k]; continue; }
      const Rp = R.subarray(par * 9, par * 9 + 9), tp = t.subarray(par * 3, par * 3 + 3);
      for (let r = 0; r < 3; r++) { for (let c = 0; c < 3; c++) R[j * 9 + r * 3 + c] = Rp[r * 3] * Rl[c] + Rp[r * 3 + 1] * Rl[3 + c] + Rp[r * 3 + 2] * Rl[6 + c]; t[j * 3 + r] = Rp[r * 3] * tl[0] + Rp[r * 3 + 1] * tl[1] + Rp[r * 3 + 2] * tl[2] + tp[r]; }
    }
    return { R, t };
  }
  /** Posed joint and bone-end positions (for drawing the skeleton). */
  function jointWorld(rig, angles) {
    const { R, t } = jointMatrices(rig, angles), mv = (j, q) => [R[j * 9] * q[0] + R[j * 9 + 1] * q[1] + R[j * 9 + 2] * q[2] + t[j * 3], R[j * 9 + 3] * q[0] + R[j * 9 + 4] * q[1] + R[j * 9 + 5] * q[2] + t[j * 3 + 1], R[j * 9 + 6] * q[0] + R[j * 9 + 7] * q[1] + R[j * 9 + 8] * q[2] + t[j * 3 + 2]];
    return { pos: rig.joints.map((jt, j) => mv(j, jt.pos)), end: rig.joints.map((jt, j) => mv(j, jt.end)) };
  }
  /** New vertex positions for the pose, always computed from rig.rest. angles = { jointName: [x, y, z] degrees }. */
  function pose(part, rig, angles) {
    const rest = rig.rest, n = rest.length / 3;
    if (part && part.pos && part.pos.length !== rest.length) throw new Error("The rig no longer matches this part (its vertices changed). Run Auto-rig again.");
    checkAngles(rig.joints.map((j) => j.name), angles);
    const { R, t } = jointMatrices(rig, angles), I = rig.weights.idx, Wt = rig.weights.w, out = new Float32Array(rest.length);
    for (let v = 0; v < n; v++) {
      const x = rest[v * 3], y = rest[v * 3 + 1], z = rest[v * 3 + 2]; let dx = 0, dy = 0, dz = 0;
      for (let k = 0; k < 4; k++) {
        const w = Wt[v * 4 + k]; if (!w) continue; const j = I[v * 4 + k], m = j * 9;
        dx += w * (R[m] * x + R[m + 1] * y + R[m + 2] * z + t[j * 3] - x); dy += w * (R[m + 3] * x + R[m + 4] * y + R[m + 5] * z + t[j * 3 + 1] - y); dz += w * (R[m + 6] * x + R[m + 7] * y + R[m + 8] * z + t[j * 3 + 2] - z);
      }
      out[v * 3] = x + dx; out[v * 3 + 1] = y + dy; out[v * 3 + 2] = z + dz;
    }
    return out;
  }
  /** How badly a pose bends the mesh: triangles that turned inside out and the largest edge stretch (posed length / rest length). */
  function poseQuality(restPos, posedPos, idx) {
    const nt = idx ? idx.length / 3 : Math.floor(restPos.length / 9); let flipped = 0, used = 0, maxStretch = 0, minRatio = Infinity;
    const at = (P, t, c) => (idx ? idx[t * 3 + c] : t * 3 + c) * 3;
    const nrm = (P, i0, i1, i2) => { const ux = P[i1] - P[i0], uy = P[i1 + 1] - P[i0 + 1], uz = P[i1 + 2] - P[i0 + 2], vx = P[i2] - P[i0], vy = P[i2 + 1] - P[i0 + 1], vz = P[i2 + 2] - P[i0 + 2]; return [uy * vz - uz * vy, uz * vx - ux * vz, ux * vy - uy * vx]; };
    let h2 = 0; for (let i = 0; i < restPos.length; i += 3) h2 = Math.max(h2, restPos[i + 1]);
    for (let t = 0; t < nt; t++) {
      const a = at(restPos, t, 0), b = at(restPos, t, 1), c = at(restPos, t, 2), n0 = nrm(restPos, a, b, c), n1 = nrm(posedPos, a, b, c), l0 = Math.hypot(n0[0], n0[1], n0[2]), l1 = Math.hypot(n1[0], n1[1], n1[2]);
      if (l0 > 1e-9) { used++; if ((n0[0] * n1[0] + n0[1] * n1[1] + n0[2] * n1[2]) < 0) flipped++; }
      for (const [p, q] of [[a, b], [b, c], [c, a]]) { const r = Math.hypot(restPos[p] - restPos[q], restPos[p + 1] - restPos[q + 1], restPos[p + 2] - restPos[q + 2]); if (r > 1e-9) { const k = Math.hypot(posedPos[p] - posedPos[q], posedPos[p + 1] - posedPos[q + 1], posedPos[p + 2] - posedPos[q + 2]) / r; if (k > maxStretch) maxStretch = k; if (k < minRatio) minRatio = k; } }
    }
    return { triangles: nt, measured: used, flipped, flippedFraction: used ? flipped / used : 0, maxEdgeStretch: maxStretch, minEdgeRatio: minRatio };
  }

  // ------------------------------------------------------------------ rig bookkeeping used by the operations
  function sig(pos) { const n = pos.length, u = new Uint32Array(pos.buffer, pos.byteOffset, n); let h = 2166136261; for (let i = 0; i < n; i++) h = Math.imul(h ^ u[i], 16777619); return n + ":" + (h >>> 0); } // every coordinate counts, so even a one-point edit makes the rig out of date
  function makeRig(sk, w, rest, lm) {
    return { version: 1, joints: sk.names.map((name, i) => ({ name, pos: sk.pos[i].slice(), end: sk.end[i].slice() })), parent: sk.parent.slice(), lengths: sk.lengths.slice(), weights: { idx: w.idx, w: w.w }, rest, sig: sig(rest), angles: {}, height: sk.height, info: { pose: lm.pose, guessed: lm.guessed.slice() } };
  }
  const rigFresh = (p) => !!(p.rig && p.rig.rest && p.rig.rest.length === p.pos.length && p.rig.sig === sig(p.pos));
  /** Rigs the given parts (together, as one character). Throws the plain "does not look like a standing character" message when needed. */
  function autoRigParts(parts) {
    const bases = parts.map((p) => (p.rig && p.rig.rest && p.rig.rest.length === p.pos.length && rigFresh(p) ? p.rig.rest : p.pos));
    const lm = findLandmarks(parts.map((p, i) => ({ pos: bases[i], idx: p.idx })));
    const sk = buildSkeleton(lm);
    parts.forEach((p, i) => { const w = skinWeights({ pos: bases[i], idx: p.idx }, sk), rest = new Float32Array(bases[i]); p.pos = new Float32Array(rest); p.rig = makeRig(sk, w, rest, lm); });
    return { landmarks: lm, skeleton: sk };
  }

  /** Like autoRigParts, but the weights come from outside (the UniRig import): W = { idx: Uint8Array(4n), w: Float32Array(4n) } for all parts joined in order,
   *  measured on the same rest points. The skeleton itself is still built from the shape, so the sliders and the pose maths are the usual ones. */
  function rigFromWeights(parts, W, SK) {
    const bases = parts.map((p) => (p.rig && p.rig.rest && p.rig.rest.length === p.pos.length && rigFresh(p) ? p.rig.rest : p.pos));
    let total = 0; for (const b of bases) total += b.length / 3;
    if (!W || !W.idx || !W.w || W.idx.length !== total * 4 || W.w.length !== total * 4) throw new Error("The weights do not match the number of points of the model.");
    let lm, sk;
    if (SK) { // the skeleton comes from outside (UniRig's own joints), so the shape need not show a neck or shoulders
      const n = JOINTS.length; if (!SK.pos || !SK.end || SK.pos.length !== n || SK.end.length !== n) throw new Error("The skeleton does not have the " + n + " joints.");
      let lo = Infinity, hi = -Infinity; for (const b of bases) for (let i = 1; i < b.length; i += 3) { if (b[i] < lo) lo = b[i]; if (b[i] > hi) hi = b[i]; }
      const pos = SK.pos.map((p) => p.slice()), end = SK.end.map((p) => p.slice());
      for (const a of pos.concat(end)) for (const v of a) if (!Number.isFinite(v)) throw new Error("The skeleton has a joint without a position.");
      sk = { names: JOINTS.slice(), parent: PARENT.slice(), pos, end, lengths: pos.map((p, i) => Math.hypot(end[i][0] - p[0], end[i][1] - p[1], end[i][2] - p[2])), height: hi - lo };
      lm = { pose: "skeleton from UniRig", guessed: [] };
    } else { lm = findLandmarks(parts.map((p, i) => ({ pos: bases[i], idx: p.idx }))); sk = buildSkeleton(lm); }
    let off = 0;
    parts.forEach((p, i) => { const n = bases[i].length / 3, w = { idx: W.idx.slice(off * 4, (off + n) * 4), w: W.w.slice(off * 4, (off + n) * 4) }, rest = new Float32Array(bases[i]); off += n; p.pos = new Float32Array(rest); p.rig = makeRig(sk, w, rest, lm); });
    return { landmarks: lm, skeleton: sk };
  }

  const api = { JOINTS, PARENT, LABEL, PRESETS, presetAngles, findLandmarks, isHumanoid, buildSkeleton, skinWeights, pose, jointWorld, jointMatrices, poseQuality, autoRigParts, rigFromWeights, rigFresh, sig, rotMat };

  // ------------------------------------------------------------------ the edit operations (also in Node, so the tests can replay them)
  const C = root.SyokMesh3DCore || (typeof require !== "undefined" ? (() => { try { return require("./mesh3d-core.js"); } catch (e) { return null; } })() : null);
  if (C && C.registerOp && !(C.OPS && C.OPS.rig_auto)) {
    C.registerOp("rig_auto", { doc: "Build a skeleton (17 joints) for a standing humanoid character and work out how each point of the mesh follows each bone, so it can be posed with rig_pose. Works on one part or on all parts together (target all). Refused with the reason when the shape does not look like a standing character. The character must stand upright (y up), face +z, with arms out in a T or A pose or hanging by its sides.", args: {} }, (m, op, t) => {
      autoRigParts(t.parts); return m;
    }, true);
    C.registerOp("rig_pose", { doc: "Pose a rigged character. angles = { jointName: [x, y, z] } in degrees from the rest pose (joints: " + JOINTS.join(", ") + "; left side is +x; right side is mirrored so the same numbers give a mirror image). preset = one of: " + Object.keys(PRESETS).join(", ") + " (angles are added on top). The pose is measured from the rest pose every time, so it never builds up errors. The mesh itself is changed, so GLB files carry the pose; FBX files hold the character in its rest pose.", args: { preset: "string", angles: "object" } }, (m, op, t) => {
      const base = op.preset ? presetAngles(op.preset) : {}, angles = Object.assign({}, base, op.angles || {});
      const rigged = t.parts.filter((p) => p.rig);
      if (!rigged.length) throw new Error("This part has no skeleton yet. Use Auto-rig first.");
      for (const p of rigged) {
        if (!rigFresh(p)) throw new Error('"' + p.name + '" was changed after it was rigged (moved, scaled, sculpted…), so the skeleton no longer fits. Run Auto-rig again.');
        const pos = pose(p, p.rig, angles); p.pos = pos; const norm = {}; for (const k of Object.keys(angles)) if (angles[k].some((v) => v !== 0)) norm[k] = angles[k].slice();
        p.rig = Object.assign({}, p.rig, { angles: norm, sig: sig(pos) });
      }
      return m;
    }, true);
    C.registerOp("rig_clear", { doc: "Remove the skeleton from the target part and put the mesh back to its rest (un-posed) shape.", args: {} }, (m, op, t) => {
      for (const p of t.parts) { if (!p.rig) continue; if (p.rig.rest && p.rig.sig === sig(p.pos) && p.rig.rest.length === p.pos.length) p.pos = new Float32Array(p.rig.rest); delete p.rig; delete p.moves; } return m;
    }, true);
    if (C.EXTRA_CHECK) C.EXTRA_CHECK.rig_pose = (op) => {
      if (op.preset !== undefined && !presetAngles(op.preset)) return "rig_pose.preset must be one of: " + Object.keys(PRESETS).join(", ");
      if (op.angles === undefined) return op.preset === undefined ? "rig_pose needs `angles` or a `preset`" : null;
      if (!op.angles || typeof op.angles !== "object" || Array.isArray(op.angles)) return "rig_pose.angles must be an object like { elbow_L: [0, -90, 0] }";
      try { checkAngles(JOINTS, op.angles); } catch (e) { return e.message; }
      for (const k of Object.keys(op.angles)) if (op.angles[k].some((v) => Math.abs(v) > 360)) return "rig_pose angles must be between -360 and 360 degrees";
      return null;
    };
  }
  if (typeof module !== "undefined" && module.exports) module.exports = api;
  root.SyokMesh3DRig = api;

  // ------------------------------------------------------------------ the panel (browser only)
  if (typeof window === "undefined" || !window.document) return;
  const doc = window.document, STYLE_ID = "m3rig-style";
  const css = `.m3rig{position:fixed;top:64px;right:12px;width:316px;max-height:calc(100vh - 84px);overflow:auto;z-index:9000;background:#0d0a1a;color:#ECE9F7;border:1px solid #2c2450;border-radius:12px;box-shadow:0 10px 40px #000a;font:13px/1.4 system-ui,sans-serif;padding:10px 12px}
.m3rig h3{margin:0 0 4px;font-size:13.5px;font-weight:600;display:flex;justify-content:space-between;align-items:center}
.m3rig p{margin:4px 0;color:#b9b3d4}
.m3rig button{font:inherit;font-size:12.5px;color:#fff;background:#1b1535;border:1px solid #3a2f6b;border-radius:7px;padding:4px 9px;cursor:pointer;margin:2px 3px 2px 0}
.m3rig button.go{background:linear-gradient(90deg,#7C3AED,#6366F1);border-color:#7C3AED}
.m3rig button:disabled{opacity:.45;cursor:default}
.m3rig .st{padding:5px 8px;border-radius:7px;background:#07050E;border:1px solid #2c2450;margin:6px 0}
.m3rig .st.err{border-color:#a33;color:#ffb4b4}
.m3rig .jr{display:grid;grid-template-columns:96px 1fr;gap:2px 6px;align-items:center;padding:3px 0;border-top:1px solid #1d1740}
.m3rig .jr b{font-weight:500;font-size:12.5px}
.m3rig .ax{display:grid;grid-template-columns:14px 1fr 34px;gap:4px;align-items:center}
.m3rig .ax span{color:#8f89b3;font-size:11.5px}.m3rig .ax i{font-style:normal;font-size:11.5px;color:#cfc9ee;text-align:right}
.m3rig input[type=range]{width:100%;height:14px;accent-color:#7C3AED}`;
  const el = (tag, attrs, kids) => { const e = doc.createElement(tag); for (const k of Object.keys(attrs || {})) { if (k === "text") e.textContent = attrs[k]; else if (k === "class") e.className = attrs[k]; else e.setAttribute(k, attrs[k]); } for (const c of kids || []) e.appendChild(c); return e; };
  let panel = null;

  function openPanel(a, ctx) {
    if (panel) { panel.close(); }
    if (!doc.getElementById(STYLE_ID)) doc.head.appendChild(el("style", { id: STYLE_ID, text: css }));
    const root_ = el("div", { class: "m3rig", role: "dialog", "aria-label": "Auto-rig and pose" });
    const status = el("div", { class: "st", text: "" });
    const model = () => (a.S.hist ? a.S.hist.model : null);
    const rigged = () => { const m = model(); return m ? m.parts.filter((p) => p.rig) : []; };
    const closeBtn = el("button", { "aria-label": "Close", title: "Close (Esc)", text: "✕" });
    root_.appendChild(el("h3", {}, [el("span", { text: "🦴 Auto-rig and pose" }), closeBtn]));
    root_.appendChild(el("p", { text: "For a standing character (head up, facing front, arms out or down). Step 1 builds a skeleton. Step 2: pose it. The pose is baked into the mesh, so exports keep it." }));
    const bRig = el("button", { class: "go", text: "1. Build the skeleton" }), bClear = el("button", { text: "Remove skeleton" });
    root_.appendChild(el("div", {}, [bRig, bClear])); root_.appendChild(status);
    root_.appendChild(el("p", { text: "2. Ready-made poses" }));
    const presetBox = el("div"); const presetBtns = [];
    for (const n of Object.keys(PRESETS)) { const b = el("button", { text: n }); b.addEventListener("click", () => doPose(PRESETS[n])); presetBox.appendChild(b); presetBtns.push(b); }
    const bReset = el("button", { text: "Reset pose" }); presetBox.appendChild(bReset); presetBtns.push(bReset);
    root_.appendChild(presetBox);
    root_.appendChild(el("p", { text: "Or turn each joint (degrees). x tilts forward/back, y twists, z leans sideways. Let go of a slider to apply it." }));
    const showBox = el("input", { type: "checkbox", id: "m3rigShow" }); showBox.checked = true;
    root_.appendChild(el("label", { for: "m3rigShow" }, [showBox, el("span", { text: " Show the skeleton in the 3D view" })]));
    const sl = {}, list = el("div");
    for (let j = 0; j < JOINTS.length; j++) {
      const name = JOINTS[j], row = el("div", { class: "jr" }, [el("b", { text: LABEL[name] })]), axes = el("div");
      sl[name] = ["x", "y", "z"].map((ax) => {
        const inp = el("input", { type: "range", min: "-180", max: "180", step: "1", value: "0", "aria-label": LABEL[name] + " " + ax, title: LABEL[name] + " — " + ax }), num = el("i", { text: "0°" });
        inp.addEventListener("input", () => { num.textContent = inp.value + "°"; }); inp.addEventListener("change", () => doPose(readAngles()));
        axes.appendChild(el("div", { class: "ax" }, [el("span", { text: ax }), inp, num])); inp.num = num; return inp;
      });
      row.appendChild(axes); list.appendChild(row);
    }
    root_.appendChild(list);
    doc.body.appendChild(root_);

    const readAngles = () => { const o = {}; for (const n of JOINTS) { const v = sl[n].map((i) => Number(i.value)); if (v.some((x) => x !== 0)) o[n] = v; } return o; };
    const setSliders = (ang) => { for (const n of JOINTS) { const v = (ang && ang[n]) || [0, 0, 0]; sl[n].forEach((inp, i) => { inp.value = String(v[i]); inp.num.textContent = v[i] + "°"; }); } };
    const say = (t, bad) => { status.textContent = t; status.className = "st" + (bad ? " err" : ""); };
    function doPose(angles) { if (!rigged().length) { say("Build the skeleton first (step 1).", true); return; } ctx.run([{ op: "rig_pose", target: { part: "all" }, angles }], "Posed the character."); setTimeout(refresh, 50); }
    bRig.addEventListener("click", () => {
      if (!ctx.needModel()) return; const m = model(); if (!m || !m.parts.length) { say("Open or make a character first.", true); return; }
      say("Working out the skeleton and how the skin follows it…");
      setTimeout(() => { const ok = ctx.run([{ op: "rig_auto", target: a.S.selected ? { part: a.S.selected } : { part: "all" } }], "Built the skeleton."); if (!ok) say("The skeleton was not built. " + (a.S.note || ""), true); refresh(); }, 30);
    });
    bClear.addEventListener("click", () => { if (rigged().length) ctx.run([{ op: "rig_clear", target: { part: "all" } }], "Removed the skeleton."); setTimeout(refresh, 50); });
    bReset.addEventListener("click", () => { setSliders({}); doPose({}); });

    // --- the skeleton drawn over the model
    let group = null, lastModel = null, lastKey = "", three = null;
    const dropOverlay = () => { if (group && a.V && a.V.scene) { a.V.scene.remove(group); group.traverse((o) => { if (o.geometry) o.geometry.dispose(); if (o.material) o.material.dispose(); }); } group = null; };
    async function drawOverlay() {
      dropOverlay(); const r = rigged(); if (!showBox.checked || !r.length || !a.V || !a.V.scene) return;
      three = three || (await a.three()); if (!panel || panel.el !== root_) return;
      const rig = r[0].rig, w = jointWorld(rig, rig.angles), t = three, pts = [], sphereR = rig.height * 0.011;
      group = new t.Group(); group.name = "syok-rig-overlay";
      const seg = (p, q) => pts.push(p[0], p[1], p[2], q[0], q[1], q[2]);
      for (let j = 0; j < rig.joints.length; j++) { if (rig.parent[j] >= 0) seg(w.pos[rig.parent[j]], w.pos[j]); if (!rig.joints.some((_, k) => rig.parent[k] === j)) seg(w.pos[j], w.end[j]); }
      const g = new t.BufferGeometry(); g.setAttribute("position", new t.BufferAttribute(new Float32Array(pts), 3));
      const lines = new t.LineSegments(g, new t.LineBasicMaterial({ color: 0xa78bfa, depthTest: false, transparent: true })); lines.renderOrder = 999; group.add(lines);
      const sg = new t.SphereGeometry(sphereR, 10, 8), sm = new t.MeshBasicMaterial({ color: 0x6366f1, depthTest: false });
      for (const p of w.pos) { const s = new t.Mesh(sg, sm); s.position.set(p[0], p[1], p[2]); s.renderOrder = 1000; group.add(s); }
      a.V.scene.add(group); a.V.dirty = true;
    }
    function refresh() {
      const m = model(), r = rigged(); const key = r.map((p) => JSON.stringify(p.rig.angles) + p.rig.sig).join("|");
      const stale = r.filter((p) => !rigFresh(p));
      if (!r.length) say("No skeleton yet. Press “1. Build the skeleton”. " + (a.S.selected ? "Only the selected part will be rigged; deselect it to rig every part together." : "All parts are rigged together as one character."));
      else if (stale.length) say("The character was changed after the skeleton was built, so posing is switched off. Press “1. Build the skeleton” again.", true);
      else say("Skeleton ready on " + r.length + (r.length === 1 ? " part" : " parts") + " (" + r[0].rig.info.pose + (r[0].rig.info.guessed.length ? "; estimated: " + r[0].rig.info.guessed.join(", ") : "") + ").");
      const on = r.length > 0 && !stale.length; presetBtns.forEach((b) => (b.disabled = !on)); bClear.disabled = !r.length; for (const n of JOINTS) sl[n].forEach((i) => (i.disabled = !on));
      if (on) setSliders(r[0].rig.angles); else setSliders({});
      lastModel = m; lastKey = key; drawOverlay();
    }
    showBox.addEventListener("change", drawOverlay);
    const timer = setInterval(() => { const m = model(), r = rigged(); const key = r.map((p) => JSON.stringify(p.rig.angles) + p.rig.sig).join("|"); if (m !== lastModel || key !== lastKey) refresh(); }, 600);
    const onKey = (e) => { if (e.key === "Escape") { e.stopPropagation(); panel && panel.close(); } };
    doc.addEventListener("keydown", onKey, true);
    function close() { clearInterval(timer); doc.removeEventListener("keydown", onKey, true); dropOverlay(); if (a.V) a.V.dirty = true; if (root_.parentNode) root_.parentNode.removeChild(root_); panel = null; }
    closeBtn.addEventListener("click", close);
    panel = { el: root_, close };
    refresh();
  }

  const Ext = window.SyokMesh3DExt;
  if (Ext && Ext.add) Ext.add({ id: "auto-rig", menu: "Tools", label: "🦴 Auto-rig and pose…", run(a, ctx) { if (!ctx.needModel()) return; openPanel(a, ctx); } });
})(typeof window !== "undefined" ? window : globalThis);
