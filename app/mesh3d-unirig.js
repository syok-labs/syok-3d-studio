/*
 * Syok AI — 🧊 3D Studio: rig a character with UniRig (MIT, VAST-AI-Research) running on the person's OWN Hugging Face Space, and let the
 * result drive the normal pose sliders.
 *
 * How it works, in plain words:
 *   1. The model is saved as a plain GLB (shape only) and sent to the person's own Space (set in Settings → Advanced settings). They are
 *      asked first: it leaves the computer and a paid GPU bills by the hour while it runs.
 *   2. UniRig sends back a rigged GLB: its own skeleton (about 28 bones, with names like bone_7) and a weight for every point.
 *   3. This file finds how that GLB sits against the model (same shape, maybe turned or scaled), matches every point of the model to the
 *      nearest point of the rigged copy, and folds UniRig's many bones into the 17 joints of the in-app skeleton (each UniRig bone goes to
 *      the nearest in-app bone, so fingers go to the wrist, toes to the ankle).
 *   4. The weights enter the model as ONE data-carrying operation (rig_import: the numbers themselves, checked when applied), so undo, redo,
 *      saved versions and Team models replay it with no Space and no network. The sliders then work as after Auto-rig.
 *   5. The result is kept only when it passes the same bend test as Auto-rig (no flipped triangles, edges stay between ×0.45 and ×2.0 at 45°).
 * Pure logic first (runs in Node for the tests); the Space call and the menu item are at the bottom.
 */
(function (root) {
  "use strict";
  const req = (n) => { try { return typeof require !== "undefined" ? require(n) : null; } catch (e) { return null; } };
  const C = root.SyokMesh3DCore || req("./mesh3d-core.js");
  const Rig = root.SyokMesh3DRig || req("./mesh3d-rig.js");
  const Repair = root.SyokMesh3DRepair || null;
  const OP = "rig_import", MAX_VERTS = 120000, QUALITY = { flipped: 0.005, stretch: 2.0, shrink: 0.45 };
  const BENDS = { "left elbow": { elbow_L: [0, -45, 0] }, "left knee": { knee_L: [45, 0, 0] }, "right shoulder": { shoulder_R: [0, 0, -45] }, "left hip": { hip_L: [-45, 0, 0] }, "neck": { neck: [0, 45, 0] } };

  // ------------------------------------------------------------------ base64 (same helpers on both sides)
  const toB64 = (u8) => { if (typeof Buffer !== "undefined") return Buffer.from(u8.buffer, u8.byteOffset, u8.byteLength).toString("base64"); let s = ""; for (let i = 0; i < u8.length; i += 0x8000) s += String.fromCharCode.apply(null, u8.subarray(i, i + 0x8000)); return btoa(s); };
  const fromB64 = (str) => {
    if (typeof str !== "string" || /[^A-Za-z0-9+/=]/.test(str)) throw new Error("rig_import: a data field is not valid base64.");
    if (typeof Buffer !== "undefined") { const b = Buffer.from(str, "base64"); return new Uint8Array(b.buffer, b.byteOffset, b.length); }
    const s = atob(str), u = new Uint8Array(s.length); for (let i = 0; i < s.length; i++) u[i] = s.charCodeAt(i); return u;
  };

  // ------------------------------------------------------------------ 1. write a plain GLB (shape only, metres) to send to the Space
  /** parts: [{ pos: Float32Array (mm), idx?: Uint32Array }] → ArrayBuffer of one GLB with one mesh (all parts joined, points in order). */
  function writeGlb(parts) {
    let nv = 0, ni = 0; for (const p of parts) { nv += p.pos.length / 3; ni += p.idx ? p.idx.length : p.pos.length / 3; }
    const pos = new Float32Array(nv * 3), idx = new Uint32Array(ni); let vo = 0, io = 0;
    const mn = [Infinity, Infinity, Infinity], mx = [-Infinity, -Infinity, -Infinity];
    for (const p of parts) {
      const n = p.pos.length / 3;
      for (let i = 0; i < p.pos.length; i++) { const v = p.pos[i] / 1000; pos[vo * 3 + i] = v; const a = i % 3; if (v < mn[a]) mn[a] = v; if (v > mx[a]) mx[a] = v; }
      const L = p.idx ? p.idx.length : n; for (let k = 0; k < L; k++) idx[io + k] = (p.idx ? p.idx[k] : k) + vo;
      vo += n; io += L;
    }
    const posB = new Uint8Array(pos.buffer), idxB = new Uint8Array(idx.buffer), bin = new Uint8Array(posB.length + idxB.length); bin.set(posB, 0); bin.set(idxB, posB.length);
    const json = { asset: { version: "2.0", generator: "Syok 3D Studio" }, scene: 0, scenes: [{ nodes: [0] }], nodes: [{ mesh: 0, name: "Character" }], meshes: [{ primitives: [{ attributes: { POSITION: 0 }, indices: 1 }] }],
      accessors: [{ bufferView: 0, componentType: 5126, count: nv, type: "VEC3", min: mn, max: mx }, { bufferView: 1, componentType: 5125, count: ni, type: "SCALAR" }],
      bufferViews: [{ buffer: 0, byteOffset: 0, byteLength: posB.length }, { buffer: 0, byteOffset: posB.length, byteLength: idxB.length }], buffers: [{ byteLength: bin.length }] };
    let js = new TextEncoder().encode(JSON.stringify(json)); const jp = (4 - (js.length % 4)) % 4; if (jp) { const t = new Uint8Array(js.length + jp).fill(32); t.set(js); js = t; }
    const bp = (4 - (bin.length % 4)) % 4, total = 12 + 8 + js.length + 8 + bin.length + bp, out = new Uint8Array(total), dv = new DataView(out.buffer);
    dv.setUint32(0, 0x46546c67, true); dv.setUint32(4, 2, true); dv.setUint32(8, total, true);
    dv.setUint32(12, js.length, true); dv.setUint32(16, 0x4e4f534a, true); out.set(js, 20);
    const o = 20 + js.length; dv.setUint32(o, bin.length + bp, true); dv.setUint32(o + 4, 0x004e4942, true); out.set(bin, o + 8);
    return out.buffer;
  }

  // ------------------------------------------------------------------ 2. read the rigged GLB that comes back
  const SIZE = { SCALAR: 1, VEC2: 2, VEC3: 3, VEC4: 4, MAT4: 16 };
  function readAccessor(g, bins, i) {
    const a = g.accessors[i], bv = g.bufferViews[a.bufferView], buf = bins[bv.buffer || 0], k = SIZE[a.type], n = a.count;
    const CT = { 5120: [Int8Array, 1, 127], 5121: [Uint8Array, 1, 255], 5122: [Int16Array, 2, 32767], 5123: [Uint16Array, 2, 65535], 5125: [Uint32Array, 4, 1], 5126: [Float32Array, 4, 1] }[a.componentType];
    if (!CT) throw new Error("The rigged file uses a number type this reader does not know (" + a.componentType + ").");
    const [T, bytes, maxv] = CT, stride = bv.byteStride || bytes * k, base = (bv.byteOffset || 0) + (a.byteOffset || 0), out = a.componentType === 5126 || a.normalized ? new Float32Array(n * k) : new T(n * k);
    const dv = new DataView(buf.buffer, buf.byteOffset, buf.byteLength);
    for (let r = 0; r < n; r++) for (let c = 0; c < k; c++) {
      const o = base + r * stride + c * bytes; let v;
      switch (a.componentType) { case 5120: v = dv.getInt8(o); break; case 5121: v = dv.getUint8(o); break; case 5122: v = dv.getInt16(o, true); break; case 5123: v = dv.getUint16(o, true); break; case 5125: v = dv.getUint32(o, true); break; default: v = dv.getFloat32(o, true); }
      out[r * k + c] = a.normalized && a.componentType !== 5126 ? Math.max(v / maxv, -1) : v;
    }
    return out;
  }
  const mul4 = (a, b) => { const o = new Float64Array(16); for (let c = 0; c < 4; c++) for (let r = 0; r < 4; r++) { let s = 0; for (let k = 0; k < 4; k++) s += a[k * 4 + r] * b[c * 4 + k]; o[c * 4 + r] = s; } return o; };
  function nodeMatrix(n) {
    if (n.matrix) return Float64Array.from(n.matrix);
    const t = n.translation || [0, 0, 0], q = n.rotation || [0, 0, 0, 1], s = n.scale || [1, 1, 1], [x, y, z, w] = q;
    const m = new Float64Array(16);
    m[0] = (1 - 2 * (y * y + z * z)) * s[0]; m[1] = 2 * (x * y + z * w) * s[0]; m[2] = 2 * (x * z - y * w) * s[0];
    m[4] = 2 * (x * y - z * w) * s[1]; m[5] = (1 - 2 * (x * x + z * z)) * s[1]; m[6] = 2 * (y * z + x * w) * s[1];
    m[8] = 2 * (x * z + y * w) * s[2]; m[9] = 2 * (y * z - x * w) * s[2]; m[10] = (1 - 2 * (x * x + y * y)) * s[2];
    m[12] = t[0]; m[13] = t[1]; m[14] = t[2]; m[15] = 1; return m;
  }
  function invAffine(m) { // the inverse of a 4x4 matrix whose last row is 0 0 0 1
    const a = m[0], b = m[4], c = m[8], d = m[1], e = m[5], f = m[9], g = m[2], h = m[6], i = m[10];
    const A = e * i - f * h, B = -(d * i - f * g), Cc = d * h - e * g, det = a * A + b * B + c * Cc; if (Math.abs(det) < 1e-18) throw new Error("A bone in the rigged file has a flat (zero-size) matrix.");
    const r = [A / det, -(b * i - c * h) / det, (b * f - c * e) / det, B / det, (a * i - c * g) / det, -(a * f - c * d) / det, Cc / det, -(a * h - b * g) / det, (a * e - b * d) / det];
    const o = new Float64Array(16); o[0] = r[0]; o[4] = r[1]; o[8] = r[2]; o[1] = r[3]; o[5] = r[4]; o[9] = r[5]; o[2] = r[6]; o[6] = r[7]; o[10] = r[8]; o[15] = 1;
    o[12] = -(r[0] * m[12] + r[1] * m[13] + r[2] * m[14]); o[13] = -(r[3] * m[12] + r[4] * m[13] + r[5] * m[14]); o[14] = -(r[6] * m[12] + r[7] * m[13] + r[8] * m[14]); return o;
  }
  /** A rigged GLB → { pos (Float32Array, the file's own units), joints: [{ name, head: [x,y,z], parent }], infl: { j: Uint16Array(8n), w: Float32Array(8n) } }. */
  function parseRiggedGlb(buf) {
    const ab = buf instanceof ArrayBuffer ? buf : buf.buffer.slice(buf.byteOffset, buf.byteOffset + buf.byteLength), dv = new DataView(ab);
    if (ab.byteLength < 20 || dv.getUint32(0, true) !== 0x46546c67) throw new Error("The Space did not send a GLB file.");
    let off = 12, g = null; const bins = [];
    while (off + 8 <= ab.byteLength) { const len = dv.getUint32(off, true), type = dv.getUint32(off + 4, true), d = new Uint8Array(ab, off + 8, len); if (type === 0x4e4f534a) g = JSON.parse(new TextDecoder().decode(d)); else if (type === 0x004e4942) bins.push(d); off += 8 + len; }
    if (!g || !bins.length) throw new Error("The rigged GLB is incomplete.");
    const skin = (g.skins || [])[0]; if (!skin || !skin.joints || !skin.joints.length) throw new Error("The rigged file has no skeleton.");
    const nodes = g.nodes || [], parentOf = new Array(nodes.length).fill(-1); nodes.forEach((n, i) => (n.children || []).forEach((c) => { parentOf[c] = i; }));
    const world = new Array(nodes.length), wm = (i) => { if (world[i]) return world[i]; const l = nodeMatrix(nodes[i]); return (world[i] = parentOf[i] >= 0 ? mul4(wm(parentOf[i]), l) : l); };
    let heads;
    if (skin.inverseBindMatrices !== undefined) { const ibm = readAccessor(g, bins, skin.inverseBindMatrices); heads = skin.joints.map((_, k) => { const m = invAffine(Float64Array.from(ibm.subarray(k * 16, k * 16 + 16))); return [m[12], m[13], m[14]]; }); }
    else heads = skin.joints.map((nd) => { const m = wm(nd); return [m[12], m[13], m[14]]; });
    const slot = new Map(skin.joints.map((nd, k) => [nd, k]));
    const joints = skin.joints.map((nd, k) => { let p = parentOf[nd]; while (p >= 0 && !slot.has(p)) p = parentOf[p]; return { name: nodes[nd].name || "joint" + k, head: heads[k], parent: p >= 0 ? slot.get(p) : -1 }; });
    const pos = [], J = [], W = []; let nv = 0;
    nodes.forEach((n, ni) => {
      if (n.skin !== 0 || n.mesh === undefined) return;
      for (const pr of g.meshes[n.mesh].primitives || []) {
        const at = pr.attributes || {}; if (at.POSITION === undefined || at.JOINTS_0 === undefined || at.WEIGHTS_0 === undefined) continue;
        const P = readAccessor(g, bins, at.POSITION), n0 = P.length / 3, j0 = readAccessor(g, bins, at.JOINTS_0), w0 = readAccessor(g, bins, at.WEIGHTS_0);
        const j1 = at.JOINTS_1 !== undefined ? readAccessor(g, bins, at.JOINTS_1) : null, w1 = at.WEIGHTS_1 !== undefined ? readAccessor(g, bins, at.WEIGHTS_1) : null;
        for (let i = 0; i < n0; i++) { pos.push(P[i * 3], P[i * 3 + 1], P[i * 3 + 2]); for (let k = 0; k < 4; k++) { J.push(j0[i * 4 + k]); W.push(w0[i * 4 + k]); } for (let k = 0; k < 4; k++) { J.push(j1 ? j1[i * 4 + k] : 0); W.push(w1 ? w1[i * 4 + k] : 0); } }
        nv += n0;
      }
    });
    if (!nv) throw new Error("The rigged file has no skinned mesh.");
    return { pos: Float32Array.from(pos), joints, infl: { j: Uint16Array.from(J), w: Float32Array.from(W) } };
  }

  // ------------------------------------------------------------------ 3. find how the rigged copy sits against the model
  class Grid { // nearest point of a set (spatial hash)
    constructor(P, cell) { this.P = P; this.c = cell; this.m = new Map(); for (let i = 0; i < P.length / 3; i++) { const k = this.key(P[i * 3], P[i * 3 + 1], P[i * 3 + 2]); const a = this.m.get(k); if (a) a.push(i); else this.m.set(k, [i]); } }
    key(x, y, z) { const c = this.c; return Math.floor(x / c) + "," + Math.floor(y / c) + "," + Math.floor(z / c); }
    nearest(x, y, z) {
      const c = this.c, cx = Math.floor(x / c), cy = Math.floor(y / c), cz = Math.floor(z / c); let best = -1, bd = Infinity;
      for (let r = 0; r < 40; r++) {
        for (let a = -r; a <= r; a++) for (let b = -r; b <= r; b++) for (let d = -r; d <= r; d++) {
          if (Math.max(Math.abs(a), Math.abs(b), Math.abs(d)) !== r) continue;
          const l = this.m.get((cx + a) + "," + (cy + b) + "," + (cz + d)); if (!l) continue;
          for (const i of l) { const dx = this.P[i * 3] - x, dy = this.P[i * 3 + 1] - y, dz = this.P[i * 3 + 2] - z, e = dx * dx + dy * dy + dz * dz; if (e < bd) { bd = e; best = i; } }
        }
        if (best >= 0 && Math.sqrt(bd) <= r * c) break;
      }
      return { i: best, d: Math.sqrt(bd) };
    }
  }
  const ROTS = (() => { // the 24 turns that keep a box a box
    const out = [], perms = [[0, 1, 2], [0, 2, 1], [1, 0, 2], [1, 2, 0], [2, 0, 1], [2, 1, 0]];
    for (const p of perms) for (let s = 0; s < 8; s++) { const sg = [s & 1 ? -1 : 1, s & 2 ? -1 : 1, s & 4 ? -1 : 1]; const m = [0, 0, 0, 0, 0, 0, 0, 0, 0]; for (let r = 0; r < 3; r++) m[r * 3 + p[r]] = sg[r];
      const det = m[0] * (m[4] * m[8] - m[5] * m[7]) - m[1] * (m[3] * m[8] - m[5] * m[6]) + m[2] * (m[3] * m[7] - m[4] * m[6]); if (det > 0) out.push(m); }
    return out;
  })();
  const bbox = (P) => { const mn = [Infinity, Infinity, Infinity], mx = [-Infinity, -Infinity, -Infinity]; for (let i = 0; i < P.length; i += 3) for (let a = 0; a < 3; a++) { const v = P[i + a]; if (v < mn[a]) mn[a] = v; if (v > mx[a]) mx[a] = v; } return { mn, mx, c: mn.map((v, a) => (v + mx[a]) / 2), size: mn.map((v, a) => mx[a] - v) }; };
  /** Which turn and scale put the rigged copy on top of the model? Returns { R, s, from, to, residual (fraction of the height) }. Throws when none fits. */
  function alignFrame(ours, theirs) {
    const bo = bbox(ours), bt = bbox(theirs), H = bo.size[1] || Math.max(...bo.size), grid = new Grid(ours, H / 40), step = Math.max(1, Math.floor(theirs.length / 3 / 500));
    const s = Math.max(...bo.size) / Math.max(...bt.size); let best = null;
    for (const R of ROTS) {
      const pts = [];
      for (let i = 0; i < theirs.length / 3; i += step) { const x = theirs[i * 3] - bt.c[0], y = theirs[i * 3 + 1] - bt.c[1], z = theirs[i * 3 + 2] - bt.c[2]; pts.push([R[0] * x + R[1] * y + R[2] * z, R[3] * x + R[4] * y + R[5] * z, R[6] * x + R[7] * y + R[8] * z]); }
      let sum = 0; for (const p of pts) { sum += grid.nearest(p[0] * s + bo.c[0], p[1] * s + bo.c[1], p[2] * s + bo.c[2]).d; }
      const res = sum / pts.length / H; if (!best || res < best.residual) best = { R, s, from: bt.c, to: bo.c, residual: res };
    }
    if (!best || best.residual > 0.01) throw new Error("The rigged file does not have the same shape as the model (average gap " + (best ? (best.residual * 100).toFixed(1) : "?") + "% of the height), so its weights cannot be used.");
    return best;
  }
  const toOurs = (T, x, y, z) => { x -= T.from[0]; y -= T.from[1]; z -= T.from[2]; return [(T.R[0] * x + T.R[1] * y + T.R[2] * z) * T.s + T.to[0], (T.R[3] * x + T.R[4] * y + T.R[5] * z) * T.s + T.to[1], (T.R[6] * x + T.R[7] * y + T.R[8] * z) * T.s + T.to[2]]; };


  /**
   * The 17 in-app joints read off UniRig's own skeleton (used when the shape alone does not show a head on a neck above shoulders).
   * The tree of a humanoid has: a root (hips) with the trunk and two legs below it; the trunk's branch node carries the two arms.
   * Left is +x (as everywhere in the rig). Returns { pos, end, height } in the model's units, or throws a plain message.
   */
  function deriveSkeleton(rigged, T, ours) {
    const J = rigged.joints, N = J.length, H3 = J.map((j) => toOurs(T, j.head[0], j.head[1], j.head[2])), kids = J.map(() => []);
    let roots = []; J.forEach((j, i) => { if (j.parent >= 0) kids[j.parent].push(i); else roots.push(i); });
    const bad = () => new Error("UniRig's skeleton does not look like a standing person (hips, a trunk, two legs and two arms), so it cannot drive the pose sliders.");
    if (roots.length !== 1) throw bad(); const root = roots[0];
    const sub = (i, acc = []) => { acc.push(i); for (const c of kids[i]) sub(c, acc); return acc; };
    const topY = (i) => Math.max(...sub(i).map((k) => H3[k][1])), lowY = (i) => Math.min(...sub(i).map((k) => H3[k][1]));
    let lo = Infinity, hi = -Infinity; for (let i = 1; i < ours.length; i += 3) { if (ours[i] < lo) lo = ours[i]; if (ours[i] > hi) hi = ours[i]; } const height = hi - lo;
    const rc = kids[root].slice().sort((a, b) => topY(b) - topY(a)); if (rc.length < 3) throw bad();
    const legsRoot = rc.slice(1).filter((c) => topY(c) < H3[root][1] + 0.15 * height && lowY(c) < H3[root][1] - 0.15 * height);
    if (legsRoot.length !== 2) throw bad();
    // the chain of a limb: from its first joint always into the child that reaches farthest from where it began
    const chain = (start, away) => { const out = [start]; let cur = start; while (kids[cur].length) { let best = kids[cur][0], bd = -1; for (const c of kids[cur]) { const d = Math.max(...sub(c).map((k) => Math.hypot(H3[k][0] - H3[start][0], H3[k][1] - H3[start][1], H3[k][2] - H3[start][2]))); if (d > bd) { bd = d; best = c; } } out.push(best); cur = best; } return out; };
    // trunk: from the root upward through the child with the highest reach, until the joint that carries the arms (3+ children)
    const trunk = [root]; let cur = rc[0], branch = -1;
    for (;;) { trunk.push(cur); const ks = kids[cur]; if (ks.length >= 3) { branch = cur; break; } if (!ks.length) break; cur = ks.slice().sort((a, b) => topY(b) - topY(a))[0]; }
    if (branch < 0) throw bad();
    const bk = kids[branch].slice().sort((a, b) => topY(b) - topY(a)), up = bk[0], armsRoot = bk.slice(1).filter((c) => sub(c).length >= 3);
    if (armsRoot.length !== 2) throw bad();
    const neckChain = chain(up);
    const along = (ch, f) => { const pts = ch.map((i) => H3[i]), seg = []; let tot = 0; for (let i = 1; i < pts.length; i++) { const d = Math.hypot(pts[i][0] - pts[i - 1][0], pts[i][1] - pts[i - 1][1], pts[i][2] - pts[i - 1][2]); seg.push(d); tot += d; } if (!(tot > 0)) throw bad(); let t = f * tot; for (let i = 0; i < seg.length; i++) { if (t <= seg[i] || i === seg.length - 1) { const u = seg[i] > 0 ? Math.min(1, t / seg[i]) : 0; return [0, 1, 2].map((a) => pts[i][a] + (pts[i + 1][a] - pts[i][a]) * u); } t -= seg[i]; } return pts[pts.length - 1].slice(); };
    const side = (c) => { const e = H3[chain(c).slice(-1)[0]]; return e[0] >= H3[root][0] ? "L" : "R"; };
    const arms = {}, legs = {};
    for (const a of armsRoot) { const sd = side(a); if (arms[sd]) throw bad(); arms[sd] = chain(a); }
    for (const l of legsRoot) { const sd = side(l); if (legs[sd]) throw bad(); legs[sd] = chain(l); }
    if (!arms.L || !arms.R || !legs.L || !legs.R) throw bad();
    const neckBase = H3[branch].slice(), headBase = neckChain.length > 1 ? H3[neckChain[1]].slice() : along(neckChain, 0.5);
    const headTop = [H3[neckChain[neckChain.length - 1]][0], hi, H3[neckChain[neckChain.length - 1]][2]], hips = H3[root].slice();
    const lerp = (a, b, t) => a.map((v, i) => v + (b[i] - v) * t), spine = lerp(hips, neckBase, 0.35), chest = lerp(hips, neckBase, 0.7);
    const limb = (S) => { const A = arms[S], G = legs[S], leg = G.length >= 4 ? G.slice(0, -1) : G, shoulder = A.length > 3 ? H3[A[1]].slice() : H3[A[0]].slice(), sa = A.length > 3 ? A.slice(1) : A; return { sh: shoulder, el: along(sa, 0.5), wr: along(sa, 0.85), hand: H3[A[A.length - 1]].slice(), hip: H3[G[0]].slice(), kn: along(leg, 0.5), an: G.length >= 4 ? H3[G[G.length - 2]].slice() : along(G, 0.95), toe: H3[G[G.length - 1]].slice() }; };
    const l = limb("L"), r = limb("R");
    const pos = [hips, spine, chest, neckBase, headBase, l.sh, l.el, l.wr, l.hip, l.kn, l.an, r.sh, r.el, r.wr, r.hip, r.kn, r.an];
    const end = [spine, chest, neckBase, headBase, headTop, l.el, l.wr, l.hand, l.kn, l.an, l.toe, r.el, r.wr, r.hand, r.kn, r.an, r.toe];
    return { pos, end, height };
  }


  /**
   * UniRig's weights, once laid on our points, still have small jumps between neighbours (it skins its own copy of the shape). On a dense mesh a 45° bend turns
   * every such jump into a torn triangle, so they get the same treatment as Auto-rig's own weights: points at the same place move together (welded), and the weights
   * are averaged over the mesh neighbours for a few passes (blend about 2% of the height wide), then the 4 largest are kept.
   */
  function smoothFold(parts, idx, w, sk) {
    const H = sk.height;
    const J = Rig.JOINTS.length; let off = 0, passesUsed = 0;
    for (const part of parts) {
      const P = part.pos, n = P.length / 3, I = part.idx; let mn = [Infinity, Infinity, Infinity];
      for (let i = 0; i < P.length; i += 3) for (let a = 0; a < 3; a++) if (P[i + a] < mn[a]) mn[a] = P[i + a];
      const cell = H * 2e-5, uid = new Int32Array(n), map = new Map(), first = []; let U = 0;
      for (let i = 0; i < n; i++) { const k = Math.round((P[i * 3] - mn[0]) / cell) + Math.round((P[i * 3 + 1] - mn[1]) / cell) * 131072 + Math.round((P[i * 3 + 2] - mn[2]) / cell) * 17179869184; let u = map.get(k); if (u === undefined) { u = U++; map.set(k, u); first.push(i); } uid[i] = u; }
      { // points joined by a tiny edge (under 0.05% of the height) are the same place for skinning: they must move together
        const tol = 5e-4 * H, par = Int32Array.from({ length: U }, (_, i) => i), find = (x) => { while (par[x] !== x) { par[x] = par[par[x]]; x = par[x]; } return x; };
        const nt0 = I ? I.length / 3 : Math.floor(n / 3), at0 = (t, c) => (I ? I[t * 3 + c] : t * 3 + c);
        for (let t = 0; t < nt0; t++) for (let c = 0; c < 3; c++) { const ia = at0(t, c), ib = at0(t, (c + 1) % 3), a = find(uid[ia]), b = find(uid[ib]); if (a !== b && Math.hypot(P[ia * 3] - P[ib * 3], P[ia * 3 + 1] - P[ib * 3 + 1], P[ia * 3 + 2] - P[ib * 3 + 2]) < tol) par[a] = b; }
        const gid = new Int32Array(U).fill(-1), first2 = []; let G = 0;
        for (let u = 0; u < U; u++) { const r = find(u); if (gid[r] < 0) { gid[r] = G++; first2.push(first[r]); } }
        for (let i = 0; i < n; i++) uid[i] = gid[find(uid[i])];
        U = G; first.length = 0; for (const f0 of first2) first.push(f0);
      }
      let W = new Float32Array(U * J), W2 = new Float32Array(U * J);
      for (let u = 0; u < U; u++) { const v = off + first[u]; for (let k = 0; k < 4; k++) W[u * J + idx[v * 4 + k]] += w[v * 4 + k]; }
      // neighbours only: a point blends between its main joint, that joint's parent and its children (never e.g. an elbow with the hips)
      for (let u = 0; u < U; u++) {
        const o = u * J; let d = 0; for (let j = 1; j < J; j++) if (W[o + j] > W[o + d]) d = j;
        let keep = 0; for (let j = 0; j < J; j++) { const ok = j === d || Rig.PARENT[d] === j || Rig.PARENT[j] === d; if (!ok) W[o + j] = 0; else keep += W[o + j]; }
        if (keep > 0) for (let j = 0; j < J; j++) W[o + j] /= keep;
      }
      // locality: a bone's weight only counts near that bone (UniRig's raw numbers sometimes put a hand bone on skin far from the hand). Same kernel as Auto-rig's own weights.
      const Dd = new Float32Array(U * J), rsum = new Float64Array(J), rcnt = new Float64Array(J);
      for (let u = 0; u < U; u++) {
        const q = first[u] * 3, x = P[q], y = P[q + 1], z = P[q + 2]; let best = Infinity, bj = 0;
        for (let j = 0; j < J; j++) { const d = segDist([x, y, z], sk.pos[j], sk.end[j]); Dd[u * J + j] = d; if (d < best) { best = d; bj = j; } }
        rsum[bj] += best; rcnt[bj]++;
      }
      const floor = 0.01 * H, rad = new Float64Array(J); let tot = 0, tn = 0; for (let j = 0; j < J; j++) { tot += rsum[j]; tn += rcnt[j]; }
      for (let j = 0; j < J; j++) rad[j] = Math.max(floor, rcnt[j] ? rsum[j] / rcnt[j] : tot / Math.max(1, tn));
      for (let u = 0; u < U; u++) {
        let smin = Infinity; for (let j = 0; j < J; j++) { const sc = Dd[u * J + j] / rad[j]; if (sc < smin) smin = sc; }
        let sum = 0; for (let j = 0; j < J; j++) { const v2 = W[u * J + j] * Math.exp(-3 * (Dd[u * J + j] / rad[j] - smin)); W[u * J + j] = v2; sum += v2; }
        if (sum > 0) for (let j = 0; j < J; j++) W[u * J + j] /= sum; else { let bj = 0; for (let j = 1; j < J; j++) if (Dd[u * J + j] < Dd[u * J + bj]) bj = j; W[u * J + bj] = 1; }
      }
      const tris = I ? I.length / 3 : Math.floor(n / 3), T = (t, c) => uid[I ? I[t * 3 + c] : t * 3 + c], deg = new Int32Array(U + 1); let eSum = 0, eN = 0;
      for (let t = 0; t < tris; t++) for (let c = 0; c < 3; c++) { const a = T(t, c), b = T(t, (c + 1) % 3); if (a !== b) { deg[a + 1]++; deg[b + 1]++; } }
      for (let u = 0; u < U; u++) deg[u + 1] += deg[u];
      const adj = new Int32Array(deg[U]), fill = deg.slice(0, U);
      for (let t = 0; t < tris; t++) for (let c = 0; c < 3; c++) { const a = T(t, c), b = T(t, (c + 1) % 3); if (a !== b) { adj[fill[a]++] = b; adj[fill[b]++] = a; if (t % 7 === 0) { const f = first[a] * 3, g = first[b] * 3; eSum += Math.hypot(P[f] - P[g], P[f + 1] - P[g + 1], P[f + 2] - P[g + 2]); eN++; } } }
      const passes = Math.max(2, Math.min(8, Math.round(0.02 * H / Math.max(eN ? eSum / eN : H / 50, 1e-9)))); passesUsed = Math.max(passesUsed, passes);
      for (let pass = 0; pass < passes; pass++) {
        for (let u = 0; u < U; u++) {
          const a = deg[u], b = deg[u + 1], o = u * J; if (a === b) { for (let j = 0; j < J; j++) W2[o + j] = W[o + j]; continue; }
          for (let j = 0; j < J; j++) W2[o + j] = 0;
          for (let k = a; k < b; k++) { const q = adj[k] * J; for (let j = 0; j < J; j++) W2[o + j] += W[q + j]; }
          const inv = 0.5 / (b - a); for (let j = 0; j < J; j++) W2[o + j] = 0.5 * W[o + j] + W2[o + j] * inv;
        }
        const t2 = W; W = W2; W2 = t2;
      }
      for (let i = 0; i < n; i++) {
        const o = uid[i] * J, pick = [];
        for (let k = 0; k < 4; k++) { let bj = -1, bw = 0; for (let j = 0; j < J; j++) if (W[o + j] > bw && !pick.includes(j)) { bw = W[o + j]; bj = j; } if (bj < 0) break; pick.push(bj); }
        let sum = 0; for (const j of pick) sum += W[o + j]; const v = off + i;
        for (let k = 0; k < 4; k++) { idx[v * 4 + k] = 0; w[v * 4 + k] = 0; }
        if (!(sum > 0)) { idx[v * 4] = 0; w[v * 4] = 1; continue; }
        pick.forEach((j, k) => { idx[v * 4 + k] = j; w[v * 4 + k] = W[o + j] / sum; });
      }
      off += n;
    }
    return passesUsed;
  }

  // ------------------------------------------------------------------ 4. fold UniRig's bones into the 17 in-app joints
  const segDist = (p, a, b) => { const abx = b[0] - a[0], aby = b[1] - a[1], abz = b[2] - a[2], l2 = abx * abx + aby * aby + abz * abz, t = l2 > 0 ? Math.max(0, Math.min(1, ((p[0] - a[0]) * abx + (p[1] - a[1]) * aby + (p[2] - a[2]) * abz) / l2)) : 0; return Math.hypot(p[0] - a[0] - abx * t, p[1] - a[1] - aby * t, p[2] - a[2] - abz * t); };
  /**
   * parts: [{ pos: Float32Array (rest points, mm), idx? }] (the model, joined in order); rigged = parseRiggedGlb(...).
   * Returns { idx: Uint8Array(4n), w: Float32Array(4n), stats } for the in-app skeleton that Auto-rig would build for the same shape.
   */
  function foldWeights(parts, rigged) {
    const all = []; for (const p of parts) for (let i = 0; i < p.pos.length; i++) all.push(p.pos[i]);
    const ours = Float32Array.from(all), n = ours.length / 3;
    const T = alignFrame(ours, rigged.pos);
    let sk, derived = null;
    try { sk = Rig.buildSkeleton(Rig.findLandmarks(parts.map((p) => ({ pos: p.pos, idx: p.idx })))); } // the usual way: the in-app skeleton found from the silhouette
    catch (e) { derived = deriveSkeleton(rigged, T, ours); sk = { names: Rig.JOINTS.slice(), pos: derived.pos, end: derived.end, height: derived.height }; } // hair over the neck, arms down...: use UniRig's own joints
    const H = sk.height;
    const tp = new Float32Array(rigged.pos.length); for (let i = 0; i < tp.length / 3; i++) { const q = toOurs(T, rigged.pos[i * 3], rigged.pos[i * 3 + 1], rigged.pos[i * 3 + 2]); tp[i * 3] = q[0]; tp[i * 3 + 1] = q[1]; tp[i * 3 + 2] = q[2]; }
    const toApp = rigged.joints.map((j) => { const h = toOurs(T, j.head[0], j.head[1], j.head[2]); let bj = 0, bd = Infinity; for (let k = 0; k < sk.names.length; k++) { const d = segDist(h, sk.pos[k], sk.end[k]) + 0.25 * Math.hypot(h[0] - sk.pos[k][0], h[1] - sk.pos[k][1], h[2] - sk.pos[k][2]); if (d < bd) { bd = d; bj = k; } } return bj; });
    const grid = new Grid(tp, H / 60), idx = new Uint8Array(n * 4), w = new Float32Array(n * 4), mass = new Float64Array(sk.names.length);
    let far = 0, sumD = 0, maxD = 0, noInfl = 0;
    for (let v = 0; v < n; v++) {
      const q = grid.nearest(ours[v * 3], ours[v * 3 + 1], ours[v * 3 + 2]); sumD += q.d; if (q.d > maxD) maxD = q.d; if (q.d > 0.02 * H) far++;
      const acc = new Map(); for (let k = 0; k < 8; k++) { const wk = rigged.infl.w[q.i * 8 + k]; if (!(wk > 0)) continue; const jj = toApp[rigged.infl.j[q.i * 8 + k]]; if (jj === undefined) continue; acc.set(jj, (acc.get(jj) || 0) + wk); }
      const top = [...acc.entries()].sort((a, b) => b[1] - a[1]).slice(0, 4); let s = 0; for (const [, x] of top) s += x;
      if (!(s > 0)) { noInfl++; idx[v * 4] = 0; w[v * 4] = 1; mass[0] += 1; continue; }
      top.forEach(([jj, x], k) => { idx[v * 4 + k] = jj; w[v * 4 + k] = x / s; mass[jj] += x / s; });
    }
    const smoothPasses = smoothFold(parts, idx, w, sk); for (let k = 0; k < mass.length; k++) mass[k] = 0; for (let v = 0; v < n; v++) for (let k = 0; k < 4; k++) mass[idx[v * 4 + k]] += w[v * 4 + k];
    const used = []; for (let k = 0; k < mass.length; k++) if (mass[k] > 0.001 * n) used.push(sk.names[k]);
    return { idx, w, skel: derived ? { pos: derived.pos, end: derived.end } : null, stats: { skeletonFrom: derived ? "unirig" : "shape", smoothPasses, vertices: n, bonesIn: rigged.joints.length, jointsUsed: used.length, used, meanGap: sumD / n / H, maxGap: maxD / H, farFraction: far / n, noInfluence: noInfl, scale: T.s, residual: T.residual } };
  }

  // ------------------------------------------------------------------ 5. the data-carrying operation
  const quantize = (W) => { const q = new Uint8Array(W.length); for (let v = 0; v < W.length / 4; v++) { let s = 0; for (let k = 0; k < 4; k++) s += W[v * 4 + k]; for (let k = 0; k < 4; k++) q[v * 4 + k] = s > 0 ? Math.round((W[v * 4 + k] / s) * 255) : 0; } return q; };
  /** The numbers of foldWeights → the data fields of a rig_import operation. Weights are kept in 8 bits each. */
  function encode(fold) {
    const o = { vertsIn: fold.idx.length / 4, idx: toB64(fold.idx), w: toB64(quantize(fold.w)) };
    if (fold.skel) { const f = new Float32Array(Rig.JOINTS.length * 6); fold.skel.pos.forEach((p, i) => { f.set(p, i * 6); f.set(fold.skel.end[i], i * 6 + 3); }); o.skel = toB64(new Uint8Array(f.buffer)); }
    return o;
  }
  function decode(op, nv) {
    if (!(op.vertsIn === nv)) throw new Error("rig_import: the weights are for " + op.vertsIn + " points but the target has " + nv + ".");
    const idx = fromB64(op.idx), q = fromB64(op.w); if (idx.length !== nv * 4 || q.length !== nv * 4) throw new Error("rig_import: the weight data has the wrong size.");
    const w = new Float32Array(nv * 4);
    for (let v = 0; v < nv; v++) { let s = 0; for (let k = 0; k < 4; k++) { if (idx[v * 4 + k] >= Rig.JOINTS.length) throw new Error("rig_import: a weight refers to a joint that does not exist."); s += q[v * 4 + k]; } if (!(s > 0)) throw new Error("rig_import: a point has no weight at all."); for (let k = 0; k < 4; k++) w[v * 4 + k] = q[v * 4 + k] / s; }
    let skel = null;
    if (op.skel !== undefined && op.skel !== null && op.skel !== "") {
      const raw = fromB64(op.skel), nJ = Rig.JOINTS.length; if (raw.length !== nJ * 6 * 4) throw new Error("rig_import: the skeleton data has the wrong size.");
      const f = new Float32Array(raw.buffer.slice(raw.byteOffset, raw.byteOffset + raw.length)); for (const v of f) if (!Number.isFinite(v)) throw new Error("rig_import: the skeleton has a joint without a position.");
      skel = { pos: [], end: [] }; for (let i = 0; i < nJ; i++) { skel.pos.push(Array.from(f.subarray(i * 6, i * 6 + 3))); skel.end.push(Array.from(f.subarray(i * 6 + 3, i * 6 + 6))); }
    }
    return { idx: Uint8Array.from(idx), w, skel };
  }
  if (C && C.registerOp && Rig && !(C.OPS && C.OPS[OP])) {
    C.registerOp(OP, { doc: "INTERNAL (written by the rig tool, not for AI use): gives the target parts a skeleton (the 17 joints of Auto-rig) with precomputed weights, so the pose sliders work.", args: { vertsIn: "number!", idx: "string!", w: "string!", skel: "string" } }, (m, op, t) => {
      if (!t.parts.length) throw new Error("rig_import needs a target.");
      let nv = 0; for (const p of t.parts) nv += p.pos.length / 3;
      const dec = decode(op, nv);
      for (const p of t.parts) if (p.rig && Rig.rigFresh(p) && p.rig.angles && Object.keys(p.rig.angles).length) throw new Error("\"" + p.name + "\" is posed. Put it back to the rest pose before rigging again.");
      Rig.rigFromWeights(t.parts, dec, dec.skel); return m;
    }, true);
  }

  // ------------------------------------------------------------------ 6. the quality test (the same bends as Auto-rig's own test)
  function quality(parts) {
    const worst = { flipped: 0, stretch: 0, shrink: 9 };
    for (const p of parts) {
      if (!p.rig) continue;
      for (const a of Object.values(BENDS)) { const q = Rig.poseQuality(p.rig.rest, Rig.pose(p, p.rig, a), p.idx); worst.flipped = Math.max(worst.flipped, q.flippedFraction); worst.stretch = Math.max(worst.stretch, q.maxEdgeStretch); worst.shrink = Math.min(worst.shrink, q.minEdgeRatio); }
    }
    return worst;
  }
  const accept = (q) => (q.flipped < QUALITY.flipped && q.stretch < QUALITY.stretch && q.shrink > QUALITY.shrink ? { ok: true, reason: "Bend test passed (no flipped triangles; edges stay between ×" + q.shrink.toFixed(2) + " and ×" + q.stretch.toFixed(2) + ")." } : { ok: false, reason: "The bend test failed (" + (q.flipped * 100).toFixed(2) + "% of triangles flipped, edges ×" + q.shrink.toFixed(2) + " to ×" + q.stretch.toFixed(2) + ")." });

  const exported = { OP, MAX_VERTS, QUALITY, BENDS, writeGlb, parseRiggedGlb, alignFrame, foldWeights, encode, decode, quality, accept, toB64, fromB64 };
  if (typeof module !== "undefined" && module.exports) module.exports = exported;
  root.SyokMesh3DUniRig = exported;

  // ====================================================================== browser: ask first, call the person's own Space, apply
  if (typeof document === "undefined") return;
  const HF_KEY = "syok.hfToken", sleep = (ms) => new Promise((r) => setTimeout(r, ms));
  const lsGet = (k) => { try { return localStorage.getItem(k) || ""; } catch (e) { return ""; } };
  const settings = () => root.SyokMesh3DSettings;
  const baseOf = (p) => (p.rig && Rig.rigFresh(p) ? p.rig.rest : p.pos);

  function confirmBox(space) {
    return new Promise((resolve) => {
      const el = (t, a, kids) => { const e = document.createElement(t); Object.assign(e, a || {}); (kids || []).forEach((k) => e.append(k)); return e; };
      const back = el("div", { id: "m3ur-back" }); back.style.cssText = "position:fixed;inset:0;z-index:99999;background:rgba(0,0,0,.55);display:flex;align-items:center;justify-content:center;font:13px system-ui,sans-serif";
      const box = el("div", { id: "m3ur-box", role: "dialog" }); box.style.cssText = "background:#1f2229;color:#e8eaf0;border:1px solid #3a3f4b;border-radius:10px;max-width:440px;padding:16px 18px;line-height:1.45";
      const h = el("div", { textContent: "🦴 Rig with UniRig" }); h.style.cssText = "font-size:15px;font-weight:600;margin-bottom:8px";
      const p1 = el("p", { textContent: "This sends your model (its shape only, no textures) to YOUR Hugging Face Space: " + space + ". It leaves this computer." }); p1.style.margin = "0 0 8px";
      const p2 = el("p", { textContent: "A GPU Space is billed by the hour on your Hugging Face account while it runs; the first start after a sleep can take about 5 minutes, then rigging takes 1–2 minutes. Your token is used only to reach your Space." }); p2.style.margin = "0 0 12px";
      const row = el("div"); row.style.cssText = "display:flex;gap:8px;justify-content:flex-end";
      const no = el("button", { textContent: "Cancel" }), yes = el("button", { id: "m3ur-go", textContent: "Send and rig" });
      for (const b of [no, yes]) b.style.cssText = "padding:5px 12px;border-radius:6px;border:1px solid #4a5060;background:#2a2e38;color:#e8eaf0;font:13px system-ui,sans-serif;cursor:pointer"; yes.style.background = "#2f6fed";
      const done = (v) => { back.remove(); resolve(v); }; no.onclick = () => done(false); yes.onclick = () => done(true);
      row.append(no, yes); box.append(h, p1, p2, row); back.append(box); back.addEventListener("keydown", (e) => { if (e.key === "Escape") done(false); }); document.body.append(back); yes.focus();
    });
  }

  /** The whole trip: send, wait, download, fold. Returns { ops, say, stats }. Throws plain-English errors. */
  async function riggedWeights(api, say) {
    const S = settings(), tool = S && S.hfTool ? S.hfTool("unirig") : { allowed: false, space: "" };
    if (!tool.allowed || !tool.space) throw new Error("Add your own UniRig Space first: Settings → Advanced settings → “My own Space for UniRig rigging”.");
    const token = lsGet(HF_KEY).trim(); if (!/^hf_/.test(token)) throw new Error("Paste your Hugging Face token first (it starts with hf_) in the 3D Studio token box.");
    const App = api.App || root.SyokApp || {}, base = App.workerUrl && App.workerUrl();
    if (!base) throw new Error("Your personal Worker is not ready yet — sign out and in once, then try again.");
    const parts = api.S.hist.model.parts; if (!parts.length) throw new Error("There is nothing to rig.");
    const bases = parts.map((p) => ({ pos: baseOf(p), idx: p.idx })); let nv = 0; for (const b of bases) nv += b.pos.length / 3;
    if (nv > MAX_VERTS) throw new Error("This model has " + nv + " points; reduce it below " + MAX_VERTS + " first (Tools → Reduce).");
    if (!(await confirmBox(tool.space))) return null;
    const hf = async (path, init = {}) => fetch(base + "/v1/mesh/hf/" + path, { ...init, headers: { ...(App.authHeader ? await App.authHeader() : {}), ...(init.body && !(init.body instanceof FormData) ? { "Content-Type": "application/json" } : {}), "x-hf-token": token, "x-hf-space": tool.space } });
    const blob = new Blob([writeGlb(bases)], { type: "model/gltf-binary" }); let up = null; const t0 = Date.now();
    for (;;) { // a sleeping Space wakes when it is called; keep trying for up to 12 minutes
      say(Date.now() - t0 < 2000 ? "Sending the model to your Space…" : "Waking your Space (the first start can take about 5 minutes)… " + Math.round((Date.now() - t0) / 1000) + " s");
      try { const fd = new FormData(); fd.append("files", blob, "model.glb"); const r = await hf("upload", { method: "POST", body: fd }); const j = r.ok ? await r.json().catch(() => null) : null; if (Array.isArray(j) && j[0]) { up = j[0]; break; } if (r.status === 401 || r.status === 403) throw new Error("Hugging Face refused the token for this Space (" + r.status + "). Check the token and the Space name."); } catch (e) { if (/refused the token/.test(e.message)) throw e; }
      if (Date.now() - t0 > 12 * 60 * 1000) throw new Error("Your Space did not wake up within 12 minutes. Open it on Hugging Face and check that it is running.");
      await sleep(6000);
    }
    let out = null;
    for (let attempt = 0; attempt < 2 && !out; attempt++) { // the Space may restart mid-job: the event stream then ends with no result, so ask once more
      say(attempt ? "The stream was cut; trying once more…" : "Rigging on your Space (1–2 minutes)…");
      const fd0 = { path: up, orig_name: "model.glb", mime_type: "model/gltf-binary", size: blob.size, meta: { _type: "gradio.FileData" } };
      const r = await hf("call/rig", { method: "POST", body: JSON.stringify({ data: [fd0] }) }); const j = await r.json().catch(() => ({}));
      if (!r.ok || !j.event_id) { if (attempt === 0) { await sleep(6000); continue; } throw new Error("Your Space refused the call (" + r.status + "): " + (j.detail || j.message || "try again in a minute")); }
      let txt = ""; try { txt = await (await hf("call/rig/" + j.event_id)).text(); } catch (e) { txt = ""; } let ev = "";
      for (const ln of txt.split("\n")) { if (ln.startsWith("event:")) ev = ln.slice(6).trim(); else if (ln.startsWith("data:")) { const d = ln.slice(5).trim(); if (ev === "complete") out = JSON.parse(d); else if (ev === "error") throw new Error("Your Space reported an error: " + (d && d !== "null" ? d.slice(0, 240) : "UniRig could not rig this shape.")); } }
    }
    if (!out) throw new Error("No result from your Space.");
    let f = out[0]; if (f && typeof f === "object" && f.value !== undefined) f = f.value; const pth = f && (f.path || f); if (!pth || typeof pth !== "string") throw new Error("Your Space returned no rigged file.");
    say("Downloading the rigged file…");
    const dl = await hf("file=" + pth, { method: "GET" }); if (!dl.ok) throw new Error("Could not download the rigged file (" + dl.status + ").");
    say("Matching UniRig's bones to the pose sliders…");
    const fold = foldWeights(bases, parseRiggedGlb(await dl.arrayBuffer()));
    if (fold.stats.farFraction > 0.01) throw new Error("The rigged file does not follow the shape of the model closely enough (" + (fold.stats.farFraction * 100).toFixed(1) + "% of points are more than 2% of the height away).");
    if (nv * 4 * 2 * 1.4 > 1.4e6) throw new Error("The weights would be too big to save in a Team model; reduce the model first.");
    return { ops: [{ op: OP, target: { part: "all" }, ...encode(fold) }], say: "Rigged with UniRig (" + fold.stats.bonesIn + " bones folded into " + fold.stats.jointsUsed + " pose joints" + (fold.skel ? "; the skeleton was read from UniRig because the shape alone hides the neck or shoulders" : "") + ").", stats: fold.stats };
  }

  async function runRig(api, ctx) {
    try {
      const res = await riggedWeights(api, (m) => api.setNote(m, "")); if (!res) { api.setNote("Cancelled. Nothing was sent.", ""); return; }
      const h = api.S.hist; if (!ctx.run(res.ops, res.say)) return;
      const q = quality(h.model.parts), v = accept(q);
      if (!v.ok) { h.undo(); if (api.afterEdit) api.afterEdit(""); api.setNote("UniRig's rig was tried and undone. " + v.reason + " Use Auto-rig instead.", "err"); return; }
      api.setNote("✓ " + res.say + " " + v.reason + " Open Tools → Rig to use the sliders. Your Space bills by the hour while it runs: set it to sleep when idle on Hugging Face.", "ok");
    } catch (e) { api.setNote(e.message || String(e), "err"); }
  }

  if (Repair) {
    Repair.addFixer({ id: "unirig", label: "UniRig auto-rig (your own GPU Space)", fixes: ["no_skeleton"], where: "space", cost: "gpu", licence: "MIT (UniRig, VAST-AI-Research) — runs on your own Space", sendsModelOut: true, measure: (model) => ({ rigged: model.parts.filter((p) => p.rig).length }), accept: (b, a) => (a.rigged > b.rigged ? { ok: true, reason: "The character now has a skeleton." } : { ok: false, reason: "No skeleton was added." }), prepare: async (api) => { const r = await riggedWeights(api, (m) => api.setNote(m, "")); return r ? { ops: r.ops, say: r.say } : { reason: "Cancelled; nothing was sent." }; } });
  }
  if (root.SyokMesh3DExt && root.SyokMesh3DExt.add) {
    root.SyokMesh3DExt.add({ id: "unirig-rig", menu: "Tools", label: "🦴 Rig with UniRig (my Space)…", async run(api, ctx) { if (!ctx.needModel()) return; await runRig(api, ctx); } });
  }
})(typeof window !== "undefined" ? window : globalThis);
