/*
 * Syok AI — 🧊 3D Studio, "Human head (GNM)": the pure part (no browser needed, runs the same in Node for tests).
 *
 * What it does: takes the output of Google's GNM Head (our own copy, app/gnm/gnm.mjs, a JavaScript port; Apache-2.0, see
 * NOTICE-gnm.md) and turns it into ordinary 3D Studio parts, in the app's own units and mesh format:
 *   - the model is in METRES, the app works in MILLIMETRES, so every position is multiplied by 1000 (GNM_SCALE);
 *   - axes are the same as the app's (y up, +z = the way the face looks);
 *   - the one GNM mesh is split into six named parts: head skin, left eye, right eye, upper teeth and gums,
 *     lower teeth and gums, tongue. Each part has its own vertices and triangles, so it can be coloured, hidden, cut, exported.
 * The app's mesh format has no stored normals: the viewer and the exporters work them out from the triangles (smooth, area weighted,
 * the same method GNM uses), so the surface looks right as soon as the part is added.
 *
 * The data is added to the edit history as ONE operation, "add_parts", that carries the finished geometry (packed as base64), so
 * Undo / Redo, "Reset", the Timeline and saved edit lists replay it instantly without loading GNM again.
 *
 * Nothing here loads GNM or touches the network: app/mesh3d-gnm.js (the panel) does that, and only when the person opens the tool.
 */
(function (root) {
  "use strict";
  const C = root.SyokMesh3DCore || (typeof require === "function" ? require("./mesh3d-core.js") : null);
  if (!C) return;

  /** GNM works in metres, 3D Studio in millimetres. */
  const GNM_SCALE = 1000;
  const PART_LABEL = { skin: "head skin", left_eye: "left eye", right_eye: "right eye", upper_teeth_and_gums: "upper teeth and gums", lower_teeth_and_gums: "lower teeth and gums", tongue: "tongue" };
  const PART_LOOK = { skin: { metal: 0, rough: 0.55 }, left_eye: { metal: 0, rough: 0.12 }, right_eye: { metal: 0, rough: 0.12 }, upper_teeth_and_gums: { metal: 0, rough: 0.35 }, lower_teeth_and_gums: { metal: 0, rough: 0.35 }, tongue: { metal: 0, rough: 0.4 } };
  const PART_COLOR = { left_eye: "#ece9e4", right_eye: "#ece9e4", upper_teeth_and_gums: "#e8cdc2", lower_teeth_and_gums: "#e8cdc2", tongue: "#c4666f" };
  const SKIN_TONE = { middle_eastern: [0.79, 0.59, 0.46], asian: [0.88, 0.71, 0.56], white: [0.94, 0.77, 0.66], black: [0.48, 0.31, 0.21] };
  const ETHNICITIES = ["middle_eastern", "asian", "white", "black"];
  const MAX_ROT_DEG = 90;

  const clamp = (v, lo, hi) => Math.min(hi, Math.max(lo, v));
  const finite = (v, d) => (typeof v === "number" && Number.isFinite(v) ? v : d);

  // ------------------------------------------------------------------ panel choices -> GNM labels
  /** Gender slider 0 (female) .. 1 (male) -> GNM weights. The ends use one label only. */
  function genderWeights(mix) {
    const m = clamp(finite(mix, 0.5), 0, 1);
    if (m <= 0) return { female: 1 };
    if (m >= 1) return { male: 1 };
    return { female: 1 - m, male: m };
  }
  /** One of middle_eastern | asian | white | black, or "mix" (all four equal) -> GNM weights. */
  function ethnicityWeights(choice) {
    if (choice === "mix") return { middle_eastern: 1, asian: 1, white: 1, black: 1 };
    if (!ETHNICITIES.includes(choice)) throw new Error("Unknown ethnicity: " + choice);
    return { [choice]: 1 };
  }
  /** A skin colour (hex) that fits the chosen ethnicity weights; GNM has no texture, so this is only a starting colour. */
  function skinHex(weights) {
    let tot = 0; const c = [0, 0, 0];
    for (const [k, w] of Object.entries(weights || {})) { const t = SKIN_TONE[k]; if (!t || !(w > 0)) continue; tot += w; for (let i = 0; i < 3; i++) c[i] += t[i] * w; }
    return tot > 0 ? C.rgbToHex(c.map((v) => v / tot)) : C.rgbToHex(SKIN_TONE.white);
  }
  /** Head turn / tilt / nod in degrees -> the 12 axis-angle numbers GNM wants (neck, head, left eye, right eye); only the head joint moves.
   *  turn: about the up axis (y), tilt: about the front-back axis (z), nod: about the left-right axis (x). Positive turn swings the
   *  nose to +x, positive nod bows the head forward (the nose goes down), positive tilt rolls the top of the head towards -x.  */
  function poseRotations(head, pose) {
    const j = head.jointNames.indexOf("head");
    if (j < 0) throw new Error("This GNM data has no head joint.");
    const r = new Float32Array(head.numJoints * 3), d = Math.PI / 180;
    r[j * 3] = clamp(finite(pose && pose.nod, 0), -MAX_ROT_DEG, MAX_ROT_DEG) * d;
    r[j * 3 + 1] = clamp(finite(pose && pose.turn, 0), -MAX_ROT_DEG, MAX_ROT_DEG) * d;
    r[j * 3 + 2] = clamp(finite(pose && pose.tilt, 0), -MAX_ROT_DEG, MAX_ROT_DEG) * d;
    return r;
  }
  /**
   * Everything the panel chooses -> the parameters GNM evaluates. Deterministic: the same options (same seed) always give the same face.
   * opts: { seed, gender 0..1, ethnicity, expression (a GNM label or "neutral"), strength 0..1.5, turn, tilt, nod }
   * makeRng is GNM's own (gnm.mjs). The face and the expression use two separate random streams, so changing the expression never
   * changes the face and "New random face" never changes which expression is set.
   */
  function faceParams(head, makeRng, opts) {
    const o = opts || {}, seed = (finite(o.seed, 1) >>> 0);
    const identity = head.sampleIdentity(genderWeights(o.gender), ethnicityWeights(o.ethnicity || "white"), makeRng(seed));
    let expression = null;
    const strength = clamp(finite(o.strength, 1), 0, 1.5);
    if (o.expression && o.expression !== "neutral" && strength > 0) {
      const labels = head.manifest.samplerLabels.expression;
      if (!labels.includes(o.expression)) throw new Error("Unknown expression: " + o.expression);
      const e = head.sampleExpression(o.expression, makeRng((seed ^ 0x9e3779b9) >>> 0));
      expression = new Float32Array(e.length);
      for (let i = 0; i < e.length; i++) expression[i] = e[i] * strength;
    }
    return { identity, expression, rotations: poseRotations(head, o), translation: [0, 0, 0] };
  }

  // ------------------------------------------------------------------ GNM mesh -> 3D Studio parts
  /**
   * verts: Float32Array(V*3) in metres (head.evaluate). Returns one part per GNM part that has triangles, in millimetres, centred
   * on x = 0 / z = 0 of the whole head with its lowest point at y = 0 (so the head stands on the floor like any other library shape).
   * Parts: { name, pos: Float32Array, idx: Uint32Array, color: [r,g,b], metal, rough, opacity }.
   */
  function partsFromGnm(head, verts, opts) {
    const o = opts || {}, V = head.numVertices, tri = head.triangles, T = tri.length / 3;
    if (verts.length !== V * 3) throw new Error("The head mesh has the wrong size.");
    const byPart = head.parts.map(() => []);
    for (let t = 0; t < T; t++) byPart[head.vertexPart[tri[t * 3]]].push(t);
    // box of the WHOLE head, so all parts shift together and stay in place relative to each other
    const mn = [Infinity, Infinity, Infinity], mx = [-Infinity, -Infinity, -Infinity];
    for (let i = 0; i < V; i++) for (let a = 0; a < 3; a++) { const v = verts[i * 3 + a] * GNM_SCALE; if (!Number.isFinite(v)) throw new Error("The head mesh has a number that is not valid."); if (v < mn[a]) mn[a] = v; if (v > mx[a]) mx[a] = v; }
    const off = [(mn[0] + mx[0]) / 2, mn[1], (mn[2] + mx[2]) / 2];
    const skin = typeof o.skinColor === "string" ? C.hexToRgb(o.skinColor) : null;
    const parts = [];
    head.parts.forEach((key, pi) => {
      const list = byPart[pi]; if (!list.length) return;
      const map = new Map(), pos = [], idx = new Uint32Array(list.length * 3);
      for (let k = 0; k < list.length; k++) for (let c = 0; c < 3; c++) {
        const v = tri[list[k] * 3 + c]; let n = map.get(v);
        if (n === undefined) { n = map.size; map.set(v, n); for (let a = 0; a < 3; a++) pos.push(verts[v * 3 + a] * GNM_SCALE - off[a]); }
        idx[k * 3 + c] = n;
      }
      const look = PART_LOOK[key] || { metal: 0, rough: 0.6 };
      const color = key === "skin" ? skin || C.hexToRgb(skinHex({ white: 1 })) : C.hexToRgb(PART_COLOR[key] || "#cccccc");
      const p = C.newPart(PART_LABEL[key] || key.replace(/_/g, " "), Float32Array.from(pos), idx, color.slice());
      p.metal = look.metal; p.rough = look.rough; p.opacity = 1;
      parts.push(p);
    });
    return parts;
  }

  // ------------------------------------------------------------------ packing: parts <-> JSON-safe text
  function b64(bytes) {
    if (typeof Buffer !== "undefined") return Buffer.from(bytes.buffer, bytes.byteOffset, bytes.byteLength).toString("base64");
    let s = ""; for (let i = 0; i < bytes.length; i += 0x8000) s += String.fromCharCode.apply(null, bytes.subarray(i, i + 0x8000));
    return btoa(s);
  }
  function unb64(text) {
    let u8;
    if (typeof Buffer !== "undefined") { const b = Buffer.from(String(text), "base64"); u8 = new Uint8Array(b.buffer, b.byteOffset, b.byteLength); }
    else { const s = atob(String(text)); u8 = new Uint8Array(s.length); for (let i = 0; i < s.length; i++) u8[i] = s.charCodeAt(i); }
    return u8;
  }
  const littleEndian = new Uint8Array(new Uint16Array([1]).buffer)[0] === 1;
  /** Float32 / Uint16 / Uint32 arrays are stored little-endian, whatever the device. */
  function leBytes(arr) {
    if (littleEndian) return new Uint8Array(arr.buffer, arr.byteOffset, arr.byteLength);
    const out = new Uint8Array(arr.byteLength), dv = new DataView(out.buffer), n = arr.constructor.BYTES_PER_ELEMENT;
    for (let i = 0; i < arr.length; i++) { if (n === 4 && arr instanceof Float32Array) dv.setFloat32(i * 4, arr[i], true); else if (n === 4) dv.setUint32(i * 4, arr[i], true); else dv.setUint16(i * 2, arr[i], true); }
    return out;
  }
  function fromLe(u8, Ctor) {
    const n = Ctor.BYTES_PER_ELEMENT, count = u8.length / n, out = new Ctor(count), dv = new DataView(u8.buffer, u8.byteOffset, u8.byteLength);
    for (let i = 0; i < count; i++) out[i] = Ctor === Float32Array ? dv.getFloat32(i * 4, true) : Ctor === Uint32Array ? dv.getUint32(i * 4, true) : dv.getUint16(i * 2, true);
    return out;
  }
  /** Parts -> a JSON-safe list for the operation. Positions: Float32 base64. Triangles: Uint16 if the part has under 65 536 vertices, else Uint32. */
  function packParts(parts) {
    return parts.map((p) => {
      const small = p.pos.length / 3 <= 65535, idx = p.idx || Uint32Array.from({ length: p.pos.length / 3 }, (_, i) => i);
      return { name: p.name, color: C.rgbToHex(p.color), metal: p.metal, rough: p.rough, opacity: p.opacity === undefined ? 1 : p.opacity, pos: b64(leBytes(p.pos)), idx: b64(leBytes(small ? Uint16Array.from(idx) : Uint32Array.from(idx))), idxBits: small ? 16 : 32 };
    });
  }
  function unpackPart(q) {
    const pos = fromLe(unb64(q.pos), Float32Array), idx = q.idxBits === 32 ? fromLe(unb64(q.idx), Uint32Array) : Uint32Array.from(fromLe(unb64(q.idx), Uint16Array));
    const p = C.newPart(String(q.name), pos, idx, (C.hexToRgb(q.color) || [0.75, 0.75, 0.78]).slice());
    if (typeof q.metal === "number") p.metal = q.metal; if (typeof q.rough === "number") p.rough = q.rough; if (typeof q.opacity === "number") p.opacity = q.opacity;
    return p;
  }

  // ------------------------------------------------------------------ the operation
  const MAX_PARTS = 16, MAX_VERTS = 200000, MAX_TRIS = 400000;
  /** null when the packed parts are sound, else a sentence saying what is wrong. Checked before anything is added. */
  function checkPacked(list) {
    if (!Array.isArray(list) || !list.length) return "add_parts.parts must be a list with at least one part";
    if (list.length > MAX_PARTS) return "add_parts.parts: too many parts (max " + MAX_PARTS + ")";
    let verts = 0, tris = 0;
    for (const q of list) {
      if (!q || typeof q !== "object" || typeof q.name !== "string" || !q.name.trim() || typeof q.pos !== "string" || typeof q.idx !== "string") return "add_parts: every part needs a name, pos and idx";
      if (q.idxBits !== 16 && q.idxBits !== 32) return "add_parts: idxBits must be 16 or 32";
      let pos, idx; try { pos = unb64(q.pos); idx = unb64(q.idx); } catch { return "add_parts: pos or idx is not valid base64"; }
      const ib = q.idxBits / 8;
      if (!pos.length || pos.length % 12) return `add_parts: “${q.name}” positions are not whole points`;
      if (!idx.length || idx.length % (ib * 3)) return `add_parts: “${q.name}” triangles are not whole triangles`;
      const nv = pos.length / 12, nt = idx.length / (ib * 3); verts += nv; tris += nt;
      if (verts > MAX_VERTS || tris > MAX_TRIS) return "add_parts: too much geometry";
      const ix = q.idxBits === 32 ? fromLe(idx, Uint32Array) : fromLe(idx, Uint16Array);
      for (let i = 0; i < ix.length; i++) if (ix[i] >= nv) return `add_parts: “${q.name}” has a triangle that points outside its points`;
      const px = fromLe(pos, Float32Array); for (let i = 0; i < px.length; i++) if (!Number.isFinite(px[i])) return `add_parts: “${q.name}” has a point that is not a number`;
    }
    return null;
  }

  C.registerOp("add_parts", { doc: "Internal step made by the Human head tool (carries finished geometry). Not for AI use; never write it.", args: { parts: "array!", name: "string", x: "number", y: "number", z: "number" } }, (m, op) => {
    const e = checkPacked(op.parts); if (e) throw new Error(e);
    const made = op.parts.map(unpackPart);
    const box = C.modelBox({ parts: made }), cur = C.modelBox(m);
    // like every library shape: bottom-centre at x / y / z; by default on the floor beside the model
    const x = op.x !== undefined ? op.x : cur ? cur.max[0] + box.size[0] / 2 + 10 : 0, y = op.y !== undefined ? op.y : cur ? cur.min[1] : 0, z = op.z !== undefined ? op.z : cur ? cur.center[2] : 0;
    const dx = x - box.center[0], dy = y - box.min[1], dz = z - box.center[2];
    for (const p of made) {
      for (let i = 0; i < p.pos.length; i += 3) { p.pos[i] += dx; p.pos[i + 1] += dy; p.pos[i + 2] += dz; }
      let nm = p.name, n = 1; while (m.parts.some((q) => q.name === nm)) nm = p.name + " " + ++n; p.name = nm; m.parts.push(p);
    }
    return m;
  }, false);
  C.EXTRA_CHECK.add_parts = (op) => checkPacked(op.parts);

  /** The operation for a finished set of parts. name: label for the history ("head"). x / y / z: where its bottom centre goes (empty = beside the model). */
  function addPartsOp(parts, place) {
    const op = { op: "add_parts", name: (place && place.name) || "head", parts: packParts(parts) };
    for (const k of ["x", "y", "z"]) if (place && typeof place[k] === "number") op[k] = place[k];
    return op;
  }

  const api = { GNM_SCALE, ETHNICITIES, PART_LABEL, genderWeights, ethnicityWeights, skinHex, poseRotations, faceParams, partsFromGnm, packParts, unpackPart, checkPacked, addPartsOp };
  if (typeof module !== "undefined" && module.exports) module.exports = api;
  root.SyokMesh3DGnm = Object.assign(root.SyokMesh3DGnm || {}, api);
})(typeof window !== "undefined" ? window : globalThis);
