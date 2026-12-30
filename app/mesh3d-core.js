/*
 * Syok AI — 🧊 3D Studio, the pure core (no browser, no three.js): runs the same in Node for tests.
 *
 * A model is plain arrays in MILLIMETRES:
 *   { parts: [ { name, pos: Float32Array (x,y,z,…), idx: Uint32Array|null, color: [r,g,b] 0..1, metal, rough, opacity } ] }
 * Axes (what the AI and the user are told): x = width (left − / right +), y = height (down − / up +), z = depth (back − / front +).
 *
 * Every edit is a small JSON "operation" (see OPS). The AI never touches vertices: it only picks operations and numbers, this
 * file does the exact maths, so the result is deterministic, instant, reversible and the same on every device.
 */
(function (root) {
  "use strict";
  const AXES = ["x", "y", "z"];
  const AX = { x: 0, y: 1, z: 2 };
  const HALVES = { top: ["y", 0.5, 1], bottom: ["y", 0, 0.5], right: ["x", 0.5, 1], left: ["x", 0, 0.5], front: ["z", 0.5, 1], back: ["z", 0, 0.5] };
  const num = (v, d) => (typeof v === "number" && Number.isFinite(v) ? v : d);
  const clampN = (v, lo, hi) => Math.min(hi, Math.max(lo, v));

  // ---------------------------------------------------------------- geometry helpers
  function bboxOf(pos, pick) {
    const min = [Infinity, Infinity, Infinity], max = [-Infinity, -Infinity, -Infinity];
    for (let i = 0; i < pos.length; i += 3) {
      if (pick && !pick(i / 3)) continue;
      for (let a = 0; a < 3; a++) { const v = pos[i + a]; if (v < min[a]) min[a] = v; if (v > max[a]) max[a] = v; }
    }
    if (min[0] === Infinity) return null;
    return { min, max, size: [max[0] - min[0], max[1] - min[1], max[2] - min[2]], center: [(min[0] + max[0]) / 2, (min[1] + max[1]) / 2, (min[2] + max[2]) / 2] };
  }
  function partBox(part) { return bboxOf(part.pos); }
  function modelBox(model, parts) {
    const list = parts || model.parts;
    const min = [Infinity, Infinity, Infinity], max = [-Infinity, -Infinity, -Infinity];
    for (const p of list) { const b = partBox(p); if (!b) continue; for (let a = 0; a < 3; a++) { min[a] = Math.min(min[a], b.min[a]); max[a] = Math.max(max[a], b.max[a]); } }
    if (min[0] === Infinity) return null;
    return { min, max, size: [max[0] - min[0], max[1] - min[1], max[2] - min[2]], center: [(min[0] + max[0]) / 2, (min[1] + max[1]) / 2, (min[2] + max[2]) / 2] };
  }
  const round = (v, d = 1) => { const m = Math.pow(10, d); return Math.round(v * m) / m; };
  function hexToRgb(hex) {
    const m = String(hex || "").trim().match(/^#?([0-9a-f]{3}|[0-9a-f]{6})$/i);
    if (!m) return null;
    let h = m[1]; if (h.length === 3) h = h.split("").map((c) => c + c).join("");
    return [parseInt(h.slice(0, 2), 16) / 255, parseInt(h.slice(2, 4), 16) / 255, parseInt(h.slice(4, 6), 16) / 255];
  }
  const rgbToHex = (c) => "#" + c.map((v) => Math.round(clampN(v, 0, 1) * 255).toString(16).padStart(2, "0")).join("");
  const NAMED = { red: "#d32f2f", green: "#2e7d32", blue: "#1565c0", yellow: "#fbc02d", orange: "#ef6c00", purple: "#6a1b9a", pink: "#ec407a", black: "#111111", white: "#f5f5f5", grey: "#9e9e9e", gray: "#9e9e9e", brown: "#6d4c41", gold: "#d4af37", silver: "#c0c0c0", cyan: "#00acc1", teal: "#00897b", navy: "#1a237e", lime: "#9ccc65", beige: "#d7ccc8", wood: "#a1887f" };
  const colorOf = (v) => hexToRgb(v) || hexToRgb(NAMED[String(v || "").toLowerCase().trim()]) || null;

  function clonePart(p) { return { ...p, pos: new Float32Array(p.pos), idx: p.idx ? new Uint32Array(p.idx) : null, color: [...p.color] }; }
  // ---- picture layers of a part (all optional, only valid together with uv; the browser side is mesh3d-maps.js):
  //   maps { normal, mr, emissive, ao } data URLs (never changed in place: copies of a part share the object), normalScale, aoStrength,
  //   emissive [r,g,b], mrMean [metal, rough] = the average of the mr picture, so a part that loses it keeps a sensible finish.
  /** The plain metal and roughness of a part: with an mr picture, metal and rough are multipliers, so its average is worked in. */
  function finishOf(p) { if (!(p.maps && p.maps.mr)) return [p.metal, p.rough]; const m = p.mrMean || [0, 0.6]; return [clampN(p.metal * m[0], 0, 1), clampN(p.rough * m[1], 0, 1)]; }
  /** Takes one layer off a part (normal, mr, emissive, ao), and the settings that only make sense with it. */
  function dropLayer(p, kind) {
    if (!p.maps || !p.maps[kind]) return;
    if (kind === "mr") { [p.metal, p.rough] = finishOf(p); delete p.mrMean; } else if (kind === "normal") delete p.normalScale; else if (kind === "ao") delete p.aoStrength; else delete p.emissive;
    const left = { ...p.maps }; delete left[kind]; if (Object.keys(left).length) p.maps = left; else delete p.maps;
  }
  const dropMaps = (p) => { for (const k of ["normal", "mr", "emissive", "ao"]) dropLayer(p, k); delete p.maps; };
  /** The surface changed: the colour picture, every layer and the texture coordinates no longer fit. */
  function dropPictures(p) { dropMaps(p); delete p.map; delete p.uv; }
  const hasPictures = (p) => !!(p.uv && (p.map || p.maps));
  /** Gives dst (same points, or a subset with `uv` already picked out) every picture of src. */
  function copyPictures(dst, src, uv) {
    if (!hasPictures(src) || src.uv.length !== (src.pos.length / 3) * 2) return dst;
    dst.uv = uv || src.uv; if (src.map) dst.map = src.map;
    if (src.maps) { dst.maps = src.maps; dst.metal = src.metal; dst.rough = src.rough; for (const k of ["normalScale", "aoStrength", "mrMean", "emissive"]) if (src[k] !== undefined) dst[k] = src[k]; }
    return dst;
  }
  function cloneModel(m) { return { parts: m.parts.map(clonePart) }; }
  function newPart(name, pos, idx, color) { return { name, pos, idx, color: color || [0.75, 0.75, 0.78], metal: 0.1, rough: 0.6, opacity: 1 }; }

  // ---------------------------------------------------------------- targets: which part(s) / which vertices
  const sameName = (s) => String(s).toLowerCase().replace(/[\s_]+/g, " ").trim();
  function findParts(model, name) {
    if (!name || name === "all" || name === "model" || name === "*") return model.parts.slice();
    const q = String(name).toLowerCase().trim();
    let hit = model.parts.filter((p) => p.name.toLowerCase() === q);
    // A GLB file cannot keep spaces in names ("gear 2" comes back as "gear_2"), so a saved edit that names "gear 2" must still find
    // "gear_2" (and the other way round). This comes BEFORE the loose "contains" match below: with parts "gear_2" and "gear",
    // the loose match alone would hand "gear 2" to the part called "gear".
    if (!hit.length) { const nq = sameName(q); hit = model.parts.filter((p) => sameName(p.name) === nq); }
    if (!hit.length) hit = model.parts.filter((p) => p.name.toLowerCase().includes(q) || q.includes(p.name.toLowerCase()));
    const n = Number(q); if (!hit.length && Number.isInteger(n) && model.parts[n - 1]) hit = [model.parts[n - 1]];
    return hit;
  }
  /** Returns { parts, pick(partIndex, vertexIndex) -> boolean, box } for a target description. */
  function resolveTarget(model, t) {
    t = t && typeof t === "object" ? t : {};
    const parts = findParts(model, t.part);
    if (!parts.length) throw new Error(`No part called "${t.part}". Parts: ${model.parts.map((p) => p.name).join(", ") || "(none)"}.`);
    let region = t.region;
    if (!region && t.half && HALVES[t.half]) { const h = HALVES[t.half]; region = { axis: h[0], from: h[1], to: h[2] }; }
    const base = modelBox(model, parts);
    if (!base) throw new Error("The model is empty.");
    if (!region) return { parts, pick: null, box: base };
    const a = AX[region.axis]; if (a === undefined) throw new Error("region.axis must be x, y or z.");
    let from = num(region.from, 0), to = num(region.to, 1);
    const mm = region.unit === "mm" || region.mm === true; // absolute millimetres instead of 0..1 fractions
    let lo, hi;
    if (mm) { lo = from; hi = to; } else { from = clampN(from, 0, 1); to = clampN(to, 0, 1); lo = base.min[a] + base.size[a] * Math.min(from, to); hi = base.min[a] + base.size[a] * Math.max(from, to); }
    const eps = 1e-6;
    const pick = (p, vi) => { const v = p.pos[vi * 3 + a]; return v >= lo - eps && v <= hi + eps; };
    const min = [Infinity, Infinity, Infinity], max = [-Infinity, -Infinity, -Infinity]; let any = false;
    for (const p of parts) { const b = bboxOf(p.pos, (vi) => pick(p, vi)); if (!b) continue; any = true; for (let k = 0; k < 3; k++) { min[k] = Math.min(min[k], b.min[k]); max[k] = Math.max(max[k], b.max[k]); } }
    if (!any) throw new Error("That region contains no points of the model.");
    return { parts, pick, box: { min, max, size: [max[0] - min[0], max[1] - min[1], max[2] - min[2]], center: [(min[0] + max[0]) / 2, (min[1] + max[1]) / 2, (min[2] + max[2]) / 2] } };
  }
  function anchorPoint(box, anchor) {
    const c = [...box.center];
    if (anchor === "bottom") c[1] = box.min[1]; else if (anchor === "top") c[1] = box.max[1];
    else if (anchor === "left") c[0] = box.min[0]; else if (anchor === "right") c[0] = box.max[0];
    else if (anchor === "back") c[2] = box.min[2]; else if (anchor === "front") c[2] = box.max[2];
    else if (anchor === "origin") return [0, 0, 0];
    return c;
  }
  function eachVertex(target, fn) {
    for (const p of target.parts) {
      const pos = p.pos, n = pos.length / 3;
      for (let vi = 0; vi < n; vi++) { if (target.pick && !target.pick(p, vi)) continue; const i = vi * 3; fn(pos, i); }
    }
  }
  function rotateVec(v, axis, rad) {
    const c = Math.cos(rad), s = Math.sin(rad), [x, y, z] = v;
    if (axis === 0) return [x, y * c - z * s, y * s + z * c];
    if (axis === 1) return [x * c + z * s, y, -x * s + z * c];
    return [x * c - y * s, x * s + y * c, z];
  }

  // ---------------------------------------------------------------- primitives (for add_shape)
  function boxGeom(sx, sy, sz) {
    const hx = sx / 2, hy = sy / 2, hz = sz / 2;
    const faces = [ // normal axis, sign
      [[-hx, -hy, hz], [hx, -hy, hz], [hx, hy, hz], [-hx, hy, hz]], // front
      [[hx, -hy, -hz], [-hx, -hy, -hz], [-hx, hy, -hz], [hx, hy, -hz]], // back
      [[-hx, hy, hz], [hx, hy, hz], [hx, hy, -hz], [-hx, hy, -hz]], // top
      [[-hx, -hy, -hz], [hx, -hy, -hz], [hx, -hy, hz], [-hx, -hy, hz]], // bottom
      [[hx, -hy, hz], [hx, -hy, -hz], [hx, hy, -hz], [hx, hy, hz]], // right
      [[-hx, -hy, -hz], [-hx, -hy, hz], [-hx, hy, hz], [-hx, hy, -hz]], // left
    ];
    const pos = [], idx = [];
    faces.forEach((f) => { const b = pos.length / 3; f.forEach((v) => pos.push(...v)); idx.push(b, b + 1, b + 2, b, b + 2, b + 3); });
    return { pos: new Float32Array(pos), idx: new Uint32Array(idx) };
  }
  function cylinderGeom(rTop, rBot, h, seg = 32) {
    const pos = [], idx = [];
    for (let i = 0; i <= seg; i++) { const a = (i / seg) * Math.PI * 2, c = Math.cos(a), s = Math.sin(a); pos.push(rBot * c, -h / 2, rBot * s, rTop * c, h / 2, rTop * s); }
    for (let i = 0; i < seg; i++) { const b = i * 2; if (rBot > 0) idx.push(b, b + 2, b + 1); if (rTop > 0) idx.push(b + 1, b + 2, b + 3); } // a cone's tip has no second triangle (it would have zero area)
    const cb = pos.length / 3; pos.push(0, -h / 2, 0); const ct = cb + 1; pos.push(0, h / 2, 0);
    for (let i = 0; i < seg; i++) { const b = i * 2; if (rBot > 0) idx.push(cb, b + 2, b); if (rTop > 0) idx.push(ct, b + 1, b + 3); }
    { let v = 0; for (let k = 0; k < idx.length; k += 3) { const A = idx[k] * 3, B = idx[k + 1] * 3, D = idx[k + 2] * 3; v += pos[A] * (pos[B + 1] * pos[D + 2] - pos[B + 2] * pos[D + 1]) - pos[A + 1] * (pos[B] * pos[D + 2] - pos[B + 2] * pos[D]) + pos[A + 2] * (pos[B] * pos[D + 1] - pos[B + 1] * pos[D]); } if (v < 0) for (let k = 0; k < idx.length; k += 3) { const x = idx[k + 1]; idx[k + 1] = idx[k + 2]; idx[k + 2] = x; } } // outward-facing triangles (the sides used to face inwards)
    return { pos: new Float32Array(pos), idx: new Uint32Array(idx) };
  }
  function sphereGeom(r, seg = 24) {
    const pos = [], idx = [];
    for (let i = 0; i <= seg; i++) { const v = (i / seg) * Math.PI; for (let j = 0; j <= seg; j++) { const u = (j / seg) * Math.PI * 2; pos.push(r * Math.sin(v) * Math.cos(u), r * Math.cos(v), r * Math.sin(v) * Math.sin(u)); } }
    for (let i = 0; i < seg; i++) for (let j = 0; j < seg; j++) { const a = i * (seg + 1) + j, b = a + seg + 1; if (i > 0) idx.push(a, a + 1, b); if (i < seg - 1) idx.push(a + 1, b + 1, b); } // one triangle per slice at the two poles (the other would have zero area)
    return { pos: new Float32Array(pos), idx: new Uint32Array(idx) };
  }

  // ---------------------------------------------------------------- the operations
  const OPS = {
    scale: { doc: "Scale the target. factor (all axes) or x/y/z factors. anchor: center|bottom|top|left|right|front|back|origin", args: { factor: "number", x: "number", y: "number", z: "number", anchor: "string" } },
    resize: { doc: "Make the target exactly `mm` long along `axis` (x=width, y=height, z=depth). uniform:false scales that axis only.", args: { axis: "axis", mm: "number!", uniform: "boolean", anchor: "string" } },
    stretch: { doc: "Lengthen (mm > 0) or shorten (mm < 0) the target along `axis` by moving its `end` (max|min) half; the other end stays. Parts sitting beyond that end ride along (carry:false to leave them). blend 0..0.5 = smooth transition.", args: { axis: "axis!", mm: "number!", end: "string", blend: "number", carry: "boolean" } },
    move: { doc: "Move the target by x/y/z millimetres.", args: { x: "number", y: "number", z: "number" } },
    rotate: { doc: "Rotate the target around `axis` by `degrees` (around its own centre).", args: { axis: "axis!", degrees: "number!" } },
    mirror: { doc: "Mirror the target across the plane perpendicular to `axis`.", args: { axis: "axis!" } },
    bend: { doc: "Bend the target by `degrees` along `along` (its length axis), curving around `axis`. Like Blender's Simple Deform bend.", args: { along: "axis", axis: "axis", degrees: "number!" } },
    taper: { doc: "Taper along `axis`: cross-section scaled by `start` at the min end to `end` at the max end (e.g. start 1, end 0.5 = narrows towards the top).", args: { axis: "axis", start: "number", end: "number" } },
    twist: { doc: "Twist the target by `degrees` along `axis`.", args: { axis: "axis", degrees: "number!" } },
    color: { doc: "Colour the target: hex like #ff0000 or a simple name (red, blue, gold, wood…).", args: { hex: "string!" } },
    material: { doc: "metal 0..1, rough 0..1, opacity 0..1 (1 = solid).", args: { metal: "number", rough: "number", opacity: "number" } },
    rename_part: { doc: "Rename the target part to `name`.", args: { name: "string!" } },
    delete_part: { doc: "Delete the target part(s).", args: {} },
    duplicate_part: { doc: "Copy the target part as `name`, moved by x/y/z mm.", args: { name: "string", x: "number", y: "number", z: "number" } },
    add_shape: { doc: "Add a new part: shape box|cylinder|sphere|cone with sizes in mm (box: x y z; cylinder: radius height; cone: radius height; sphere: radius), placed at x/y/z (centre) — 'on top' means y = top of model + height/2.", args: { shape: "string!", name: "string", x: "number", y: "number", z: "number", width: "number", height: "number", depth: "number", radius: "number", hex: "string" } },
    set_size_reference: { doc: "Calibrate: the WHOLE model's size along `axis` is really `mm` (rescales everything so measurements become exact).", args: { axis: "axis!", mm: "number!" } },
    center: { doc: "Centre the whole model at the origin; floor:true also puts its bottom at y = 0.", args: { floor: "boolean" } },
    flip_up_axis: { doc: "The model came in with z up instead of y up (or back): rotate so `up` (y or z) becomes the height axis.", args: { up: "axis" } },
  };
  const TARGETED = new Set(["scale", "resize", "stretch", "move", "rotate", "mirror", "bend", "taper", "twist", "color", "material", "rename_part", "delete_part", "duplicate_part"]);

  const EXT = {}, EXTRA_CHECK = {};
  /** Extension point: other files add operations here (see mesh3d-pro-core.js). fn(model clone, op, target) → model. */
  function registerOp(name, spec, fn, targeted) { OPS[name] = spec; EXT[name] = fn; if (targeted) TARGETED.add(name); }
  function validateOp(op, model) {
    if (!op || typeof op !== "object" || typeof op.op !== "string") return "each operation needs an `op` name";
    const spec = OPS[op.op]; if (!spec) return `unknown op "${op.op}" (use: ${Object.keys(OPS).filter((k) => !OPS[k].hidden).join(", ")})`;
    for (const [k, kind] of Object.entries(spec.args)) {
      const req = kind.endsWith("!"), base = kind.replace("!", ""), v = op[k];
      if (v === undefined || v === null) { if (req) return `${op.op} needs \`${k}\``; continue; }
      if (base === "number" && !(typeof v === "number" && Number.isFinite(v))) return `${op.op}.${k} must be a number`;
      if (base === "string" && typeof v !== "string") return `${op.op}.${k} must be text`;
      if (base === "boolean" && typeof v !== "boolean") return `${op.op}.${k} must be true/false`;
      if (base === "axis" && !AXES.includes(v)) return `${op.op}.${k} must be x, y or z`;
    }
    if (TARGETED.has(op.op) && model) { try { resolveTarget(model, op.target); } catch (e) { return e.message; } }
    if (op.op === "color" && !colorOf(op.hex)) return `unknown colour "${op.hex}" — use hex like #ff0000`;
    if (op.op === "add_shape" && !["box", "cylinder", "sphere", "cone"].includes(op.shape)) return "add_shape.shape must be box, cylinder, sphere or cone";
    if ((op.op === "resize" || op.op === "set_size_reference") && !(op.mm > 0)) return `${op.op}.mm must be greater than 0`;
    if (op.op === "scale" && op.factor !== undefined && !(op.factor > 0)) return "scale.factor must be greater than 0";
    if (EXTRA_CHECK[op.op]) { const e = EXTRA_CHECK[op.op](op, model); if (e) return e; }
    return null;
  }
  /** Accept the shapes different AIs produce: {"stretch":{…}}, {"name":"stretch",…}, {"op":"stretch","args":{…}}, AXIS in capitals, "angle" for degrees. */
  function normalizeOp(raw) {
    if (!raw || typeof raw !== "object") return raw;
    let o = { ...raw };
    for (const k of ["name", "operation", "type", "action", "tool"]) if (!o.op && typeof o[k] === "string") { o.op = o[k]; delete o[k]; }
    if (!o.op) { const keys = Object.keys(o); if (keys.length === 1 && OPS[keys[0]] && o[keys[0]] && typeof o[keys[0]] === "object") o = { op: keys[0], ...o[keys[0]] }; }
    for (const k of ["args", "params", "parameters", "arguments"]) if (o[k] && typeof o[k] === "object") { o = { ...o, ...o[k] }; delete o[k]; }
    if (typeof o.op === "string") o.op = o.op.toLowerCase().replace(/[\s-]+/g, "_");
    for (const k of ["axis", "along", "up"]) if (typeof o[k] === "string") o[k] = o[k].toLowerCase();
    if (o.degrees === undefined && typeof o.angle === "number") o.degrees = o.angle;
    if (o.hex === undefined && typeof o.color === "string" && o.op === "color") o.hex = o.color;
    if (o.hex === undefined && typeof o.colour === "string" && o.op === "color") o.hex = o.colour;
    if (o.op === "colour") o.op = "color";
    if (o.mm === undefined && typeof o.amount === "number" && (o.op === "stretch" || o.op === "resize" || o.op === "set_size_reference")) o.mm = o.amount;
    if (typeof o.target === "string") o.target = { part: o.target };
    if (o.target === undefined && typeof o.part === "string") { o.target = { part: o.part }; delete o.part; }
    return o;
  }
  function normalizeOps(ops) { return Array.isArray(ops) ? ops.map(normalizeOp) : ops; }
  function validateOps(ops, model) {
    if (!Array.isArray(ops)) return ["`ops` must be a list"];
    if (ops.length > 40) return ["too many operations at once (max 40)"];
    const errs = []; let m = model;
    ops.forEach((op, i) => { const e = validateOp(op, m); if (e) errs.push(`#${i + 1}: ${e}`); else if (m) { try { m = applyOp(m, op); } catch (err) { errs.push(`#${i + 1}: ${err.message}`); } } });
    return errs;
  }

  function applyOp(model, op) {
    const m = cloneModel(model);
    const t = TARGETED.has(op.op) ? resolveTarget(m, op.target) : null;
    if (EXT[op.op]) return EXT[op.op](m, op, t) || m;
    switch (op.op) {
      case "scale": {
        const f = op.factor !== undefined ? [op.factor, op.factor, op.factor] : [num(op.x, 1), num(op.y, 1), num(op.z, 1)];
        const c = anchorPoint(t.box, op.anchor || "center");
        eachVertex(t, (pos, i) => { for (let a = 0; a < 3; a++) pos[i + a] = c[a] + (pos[i + a] - c[a]) * f[a]; });
        break;
      }
      case "resize": {
        const a = AX[op.axis || "y"]; const cur = t.box.size[a]; if (!(cur > 1e-9)) throw new Error("That target has no length along " + (op.axis || "y") + ".");
        const k = op.mm / cur; const f = op.uniform === false ? [1, 1, 1].map((_, i) => (i === a ? k : 1)) : [k, k, k];
        const c = anchorPoint(t.box, op.anchor || "center");
        eachVertex(t, (pos, i) => { for (let b = 0; b < 3; b++) pos[i + b] = c[b] + (pos[i + b] - c[b]) * f[b]; });
        break;
      }
      case "stretch": {
        const a = AX[op.axis], end = op.end === "min" ? -1 : 1, L = t.box.size[a], mid = t.box.center[a];
        const blend = clampN(num(op.blend, 0), 0, 0.5) * L; // width of the smooth zone around the middle
        eachVertex(t, (pos, i) => {
          const d = (pos[i + a] - mid) * end; // distance towards the moving end
          let w = 0; if (blend > 0) w = clampN((d + blend / 2) / blend, 0, 1); else w = d >= 0 ? 1 : 0;
          pos[i + a] += op.mm * end * w;
        });
        // Like the real world: whatever sits beyond the moving end (a ball on top of a post) rides along, unless carry:false.
        if (op.carry !== false && !t.pick && t.parts.length < m.parts.length) {
          const edge = end > 0 ? t.box.max[a] : t.box.min[a];
          for (const p of m.parts) {
            if (t.parts.includes(p)) continue; const b = partBox(p); if (!b) continue;
            const beyond = end > 0 ? b.min[a] >= edge - 1e-6 : b.max[a] <= edge + 1e-6;
            if (beyond) for (let i = 0; i < p.pos.length; i += 3) p.pos[i + a] += op.mm * end;
          }
        }
        break;
      }
      case "move": { const d = [num(op.x, 0), num(op.y, 0), num(op.z, 0)]; eachVertex(t, (pos, i) => { pos[i] += d[0]; pos[i + 1] += d[1]; pos[i + 2] += d[2]; }); break; }
      case "rotate": {
        const a = AX[op.axis], c = t.box.center, r = (op.degrees * Math.PI) / 180;
        eachVertex(t, (pos, i) => { const v = rotateVec([pos[i] - c[0], pos[i + 1] - c[1], pos[i + 2] - c[2]], a, r); pos[i] = v[0] + c[0]; pos[i + 1] = v[1] + c[1]; pos[i + 2] = v[2] + c[2]; });
        for (const p of t.parts) if (p.idx && !t.pick) { /* rotation keeps winding */ }
        break;
      }
      case "mirror": {
        const a = AX[op.axis], c = t.box.center[a];
        eachVertex(t, (pos, i) => { pos[i + a] = 2 * c - pos[i + a]; });
        for (const p of t.parts) if (p.idx) for (let k = 0; k < p.idx.length; k += 3) { const tmp = p.idx[k + 1]; p.idx[k + 1] = p.idx[k + 2]; p.idx[k + 2] = tmp; } // keep faces facing outwards
        break;
      }
      case "bend": {
        const along = AX[op.along || "y"]; let axis = AX[op.axis]; if (axis === undefined || axis === along) axis = along === 2 ? 0 : 2;
        const other = 3 - along - axis; // the axis that gets displaced
        const ang = (op.degrees * Math.PI) / 180; if (Math.abs(ang) < 1e-9) break;
        const L = t.box.size[along]; if (!(L > 1e-9)) throw new Error("Nothing to bend along that axis.");
        const R = L / ang, y0 = t.box.min[along], x0 = t.box.center[other];
        eachVertex(t, (pos, i) => {
          const s = pos[i + along] - y0, x = pos[i + other] - x0, th = s / R;
          pos[i + along] = y0 + (R - x) * Math.sin(th);
          pos[i + other] = x0 + R - (R - x) * Math.cos(th);
        });
        break;
      }
      case "taper": {
        const a = AX[op.axis || "y"], s0 = num(op.start, 1), s1 = num(op.end, 0.5), L = t.box.size[a] || 1, c = t.box.center, lo = t.box.min[a];
        eachVertex(t, (pos, i) => { const k = s0 + (s1 - s0) * ((pos[i + a] - lo) / L); for (let b = 0; b < 3; b++) if (b !== a) pos[i + b] = c[b] + (pos[i + b] - c[b]) * k; });
        break;
      }
      case "twist": {
        const a = AX[op.axis || "y"], L = t.box.size[a] || 1, lo = t.box.min[a], c = t.box.center, tot = (op.degrees * Math.PI) / 180;
        eachVertex(t, (pos, i) => { const r = tot * ((pos[i + a] - lo) / L); const v = rotateVec([pos[i] - c[0], pos[i + 1] - c[1], pos[i + 2] - c[2]], a, r); pos[i] = v[0] + c[0]; pos[i + 1] = v[1] + c[1]; pos[i + 2] = v[2] + c[2]; });
        break;
      }
      case "color": { const c = colorOf(op.hex); if (t.pick) splitRegion(m, t, (p) => { p.color = c; dropPictures(p); }); else for (const p of t.parts) { p.color = c; dropPictures(p); } break; }
      case "material": { for (const p of t.parts) { if (op.metal !== undefined) p.metal = clampN(op.metal, 0, 1); if (op.rough !== undefined) p.rough = clampN(op.rough, 0, 1); if (op.opacity !== undefined) p.opacity = clampN(op.opacity, 0.05, 1); } break; }
      case "rename_part": { const nm = String(op.name).trim().slice(0, 40) || "part"; t.parts.forEach((p, i) => { p.name = t.parts.length > 1 ? `${nm} ${i + 1}` : nm; }); break; }
      case "delete_part": { if (t.parts.length >= m.parts.length) throw new Error("That would delete the whole model — use Reset instead."); m.parts = m.parts.filter((p) => !t.parts.includes(p)); break; }
      case "duplicate_part": {
        const d = [num(op.x, 0), num(op.y, 0), num(op.z, 0)];
        for (const p of t.parts) { const c = clonePart(p); c.name = String(op.name || p.name + " copy").trim().slice(0, 40); for (let i = 0; i < c.pos.length; i += 3) { c.pos[i] += d[0]; c.pos[i + 1] += d[1]; c.pos[i + 2] += d[2]; } m.parts.push(c); }
        break;
      }
      case "add_shape": {
        let g; const w = num(op.width, 20), h = num(op.height, 20), dpt = num(op.depth, 20), r = num(op.radius, 10);
        if (op.shape === "box") g = boxGeom(w, h, dpt); else if (op.shape === "cylinder") g = cylinderGeom(r, r, h); else if (op.shape === "cone") g = cylinderGeom(0, r, h); else g = sphereGeom(r);
        const at = [num(op.x, 0), num(op.y, 0), num(op.z, 0)];
        for (let i = 0; i < g.pos.length; i += 3) { g.pos[i] += at[0]; g.pos[i + 1] += at[1]; g.pos[i + 2] += at[2]; }
        const part = newPart(String(op.name || op.shape).trim().slice(0, 40) || op.shape, g.pos, g.idx, colorOf(op.hex) || [0.55, 0.65, 0.9]);
        if (m.parts.some((p) => p.name === part.name)) part.name += " " + (m.parts.length + 1);
        m.parts.push(part);
        break;
      }
      case "set_size_reference": {
        const box = modelBox(m); if (!box) throw new Error("The model is empty.");
        const a = AX[op.axis], cur = box.size[a]; if (!(cur > 1e-9)) throw new Error("The model has no size along that axis.");
        const k = op.mm / cur; for (const p of m.parts) for (let i = 0; i < p.pos.length; i++) p.pos[i] *= k;
        break;
      }
      case "center": {
        const box = modelBox(m); if (!box) break; const c = box.center; if (op.floor) c[1] = box.min[1];
        for (const p of m.parts) for (let i = 0; i < p.pos.length; i += 3) { p.pos[i] -= c[0]; p.pos[i + 1] -= c[1]; p.pos[i + 2] -= c[2]; }
        break;
      }
      case "flip_up_axis": {
        const up = op.up || "z"; if (up === "y") break;
        for (const p of m.parts) for (let i = 0; i < p.pos.length; i += 3) {
          const v = [p.pos[i], p.pos[i + 1], p.pos[i + 2]];
          const r = up === "z" ? [v[0], v[2], -v[1]] : [v[1], -v[0], v[2]]; // z-up → y-up (rotate −90° about x); x-up → y-up
          p.pos[i] = r[0]; p.pos[i + 1] = r[1]; p.pos[i + 2] = r[2];
        }
        break;
      }
      default: throw new Error("unknown op " + op.op);
    }
    return m;
  }
  /** Colouring only a region of a part: the part is split into two parts (inside / outside the region) so each can have its own colour. */
  function splitRegion(m, t, apply) {
    for (const p of t.parts) {
      const n = p.pos.length / 3; const inside = new Uint8Array(n); let cnt = 0;
      for (let vi = 0; vi < n; vi++) if (t.pick(p, vi)) { inside[vi] = 1; cnt++; }
      if (cnt === 0) continue;
      if (cnt === n) { apply(p); continue; }
      const idx = p.idx || Uint32Array.from({ length: n }, (_, i) => i);
      const triIn = [], triOut = [];
      for (let k = 0; k < idx.length; k += 3) { const a = idx[k], b = idx[k + 1], c = idx[k + 2]; ((inside[a] + inside[b] + inside[c]) >= 2 ? triIn : triOut).push(a, b, c); }
      if (!triIn.length) continue;
      const sub = (tris, name) => { const map = new Map(); const pos = []; const nidx = new Uint32Array(tris.length); tris.forEach((v, i) => { let j = map.get(v); if (j === undefined) { j = map.size; map.set(v, j); pos.push(p.pos[v * 3], p.pos[v * 3 + 1], p.pos[v * 3 + 2]); } nidx[i] = j; }); const q = { ...p, name, pos: new Float32Array(pos), idx: nidx, color: [...p.color] }; if (p.uv) { if (p.uv.length === n * 2) { q.uv = new Float32Array(map.size * 2); for (const [v, j] of map) { q.uv[j * 2] = p.uv[v * 2]; q.uv[j * 2 + 1] = p.uv[v * 2 + 1]; } } else dropPictures(q); } return q; };
      const inPart = sub(triIn, p.name + " (coloured)"), outPart = sub(triOut, p.name);
      apply(inPart);
      const at = m.parts.indexOf(p); m.parts.splice(at, 1, outPart, inPart);
    }
  }
  function applyOps(model, ops) { let m = model; for (const op of ops) m = applyOp(m, op); return m; }

  // ---------------------------------------------------------------- what the AI gets told
  function describe(model) {
    const box = modelBox(model);
    const parts = model.parts.map((p, i) => { const b = partBox(p); return { n: i + 1, name: p.name, size_mm: b ? b.size.map((v) => round(v)) : [0, 0, 0], center_mm: b ? b.center.map((v) => round(v)) : [0, 0, 0], color: rgbToHex(p.color), triangles: p.idx ? p.idx.length / 3 : p.pos.length / 9 } });
    return { size_mm: box ? box.size.map((v) => round(v)) : [0, 0, 0], bottom_y_mm: box ? round(box.min[1]) : 0, top_y_mm: box ? round(box.max[1]) : 0, parts };
  }
  function sizeLine(model) { const b = modelBox(model); return b ? `${round(b.size[0])} × ${round(b.size[1])} × ${round(b.size[2])} mm (W × H × D)` : "empty"; }
  function schemaText() { return Object.entries(OPS).filter(([, s]) => !s.hidden).map(([k, s]) => `- ${k}${TARGETED.has(k) ? " [target]" : ""}: ${s.doc} Args: ${Object.entries(s.args).map(([a, t]) => a + (t.endsWith("!") ? " (required)" : "")).join(", ") || "none"}`).join("\n"); }
  function systemPrompt(model, selected) {
    return `You turn a request into exact edit operations for a 3D model. Reply with ONLY one JSON object: {"ops":[...],"say":"one short plain-English sentence of what you did"}. No markdown, no code fences.
Units are millimetres. Axes: x = width (left −, right +), y = height (down −, up +), z = depth (back −, front +).
Operations marked [target] take "target": {"part": "<part name or 'all'>", "region": {"axis":"y","from":0.6,"to":1}} — region is optional and selects only the vertices within that fraction (0..1) of the target's size along the axis; "half": "top|bottom|left|right|front|back" is a shortcut. If the user names something the parts list does not have (e.g. "the handle"), pick the part whose size/position fits best, or use a region of the whole model (e.g. the top 30%).
${selected ? `The user has SELECTED the part "${selected}": "this", "it" or an unnamed target means that part.` : "Nothing is selected: an unnamed target means the whole model (part \"all\")."}
Each operation is an object with "op" plus its arguments, e.g. {"ops":[{"op":"stretch","target":{"part":"handle"},"axis":"y","mm":20},{"op":"color","target":{"part":"lid"},"hex":"#d32f2f"}],"say":"Handle 20 mm longer, lid red."}
If the request is not an edit (a question, a greeting), return {"ops":[],"say":"<your short answer>"}. If it is impossible, return {"ops":[],"say":"<why>"}.
Operations:
${schemaText()}
Current model: ${JSON.stringify(describe(model))}`;
  }
  /** Pull the JSON object out of an AI reply (which may wrap it in text or code fences). */
  function parseReply(text) {
    const s = String(text || "");
    const fence = s.match(/```(?:json)?\s*([\s\S]*?)```/i);
    const cands = [fence ? fence[1] : null, s, s.slice(s.indexOf("{"), s.lastIndexOf("}") + 1)].filter(Boolean);
    for (const c of cands) { try { const j = JSON.parse(c); if (j && typeof j === "object") { const ops = Array.isArray(j.ops) ? j.ops : Array.isArray(j.operations) ? j.operations : Array.isArray(j.edits) ? j.edits : Array.isArray(j) ? j : []; return { ops: normalizeOps(ops), say: typeof j.say === "string" ? j.say : typeof j.summary === "string" ? j.summary : typeof j.message === "string" ? j.message : "" }; } } catch { /* next */ } }
    return null;
  }

  // ---------------------------------------------------------------- loaders / savers for text formats (binary ones use three.js in the browser)
  function parseOBJ(text) {
    const verts = []; const parts = []; let cur = null; const vcol = [];
    const start = (name) => { cur = { name: name || "part " + (parts.length + 1), pos: [], idx: [], map: new Map() }; parts.push(cur); };
    for (const raw of String(text).split(/\r?\n/)) {
      const line = raw.trim(); if (!line || line[0] === "#") continue;
      const tk = line.split(/\s+/);
      if (tk[0] === "v") { verts.push(+tk[1], +tk[2], +tk[3]); if (tk.length >= 7) vcol.push(+tk[4], +tk[5], +tk[6]); }
      else if (tk[0] === "o" || tk[0] === "g") { if (!cur || cur.idx.length) start(tk.slice(1).join(" ")); else cur.name = tk.slice(1).join(" ") || cur.name; }
      else if (tk[0] === "f") {
        if (!cur) start("");
        const ids = tk.slice(1).map((s) => { let i = parseInt(s.split("/")[0], 10); if (i < 0) i = verts.length / 3 + i + 1; return i - 1; });
        const local = ids.map((v) => { let j = cur.map.get(v); if (j === undefined) { j = cur.map.size; cur.map.set(v, j); cur.pos.push(verts[v * 3], verts[v * 3 + 1], verts[v * 3 + 2]); } return j; });
        for (let k = 1; k + 1 < local.length; k++) cur.idx.push(local[0], local[k], local[k + 1]);
      }
    }
    return { parts: parts.filter((p) => p.idx.length).map((p) => newPart(p.name, new Float32Array(p.pos), new Uint32Array(p.idx))) };
  }
  function toOBJ(model) {
    let out = "# Syok AI 3D Studio (millimetres)\n"; let base = 1;
    for (const p of model.parts) {
      out += `o ${p.name.replace(/\s+/g, "_")}\n`;
      for (let i = 0; i < p.pos.length; i += 3) out += `v ${round(p.pos[i], 4)} ${round(p.pos[i + 1], 4)} ${round(p.pos[i + 2], 4)}\n`;
      const idx = p.idx || Uint32Array.from({ length: p.pos.length / 3 }, (_, i) => i);
      for (let k = 0; k < idx.length; k += 3) out += `f ${idx[k] + base} ${idx[k + 1] + base} ${idx[k + 2] + base}\n`;
      base += p.pos.length / 3;
    }
    return out;
  }
  /** Binary STL (millimetres), all parts merged — what 3D-printing slicers expect. */
  function toSTL(model) {
    const tris = model.parts.reduce((n, p) => n + (p.idx ? p.idx.length / 3 : p.pos.length / 9), 0);
    const buf = new ArrayBuffer(84 + tris * 50); const dv = new DataView(buf);
    new Uint8Array(buf, 0, 80).set(new TextEncoder().encode("Syok AI 3D Studio binary STL (mm)").slice(0, 80));
    dv.setUint32(80, tris, true); let o = 84;
    for (const p of model.parts) {
      const idx = p.idx || Uint32Array.from({ length: p.pos.length / 3 }, (_, i) => i);
      for (let k = 0; k < idx.length; k += 3) {
        const a = idx[k] * 3, b = idx[k + 1] * 3, c = idx[k + 2] * 3, P = p.pos;
        const ux = P[b] - P[a], uy = P[b + 1] - P[a + 1], uz = P[b + 2] - P[a + 2], vx = P[c] - P[a], vy = P[c + 1] - P[a + 1], vz = P[c + 2] - P[a + 2];
        let nx = uy * vz - uz * vy, ny = uz * vx - ux * vz, nz = ux * vy - uy * vx; const l = Math.hypot(nx, ny, nz) || 1; nx /= l; ny /= l; nz /= l;
        dv.setFloat32(o, nx, true); dv.setFloat32(o + 4, ny, true); dv.setFloat32(o + 8, nz, true); o += 12;
        for (const i of [a, b, c]) { dv.setFloat32(o, P[i], true); dv.setFloat32(o + 4, P[i + 1], true); dv.setFloat32(o + 8, P[i + 2], true); o += 12; }
        dv.setUint16(o, 0, true); o += 2;
      }
    }
    return buf;
  }
  function parseSTL(buf) {
    const u8 = new Uint8Array(buf); const head = new TextDecoder().decode(u8.slice(0, 5));
    const pos = [];
    if (head === "solid" && !/[^\x09\x0a\x0d\x20-\x7e]/.test(new TextDecoder().decode(u8.slice(0, Math.min(u8.length, 400))))) {
      const txt = new TextDecoder().decode(u8); const re = /vertex\s+([-\d.eE+]+)\s+([-\d.eE+]+)\s+([-\d.eE+]+)/g; let m;
      while ((m = re.exec(txt))) pos.push(+m[1], +m[2], +m[3]);
    } else {
      const dv = new DataView(buf); const n = dv.getUint32(80, true); let o = 84;
      for (let i = 0; i < n && o + 50 <= buf.byteLength; i++) { o += 12; for (let v = 0; v < 3; v++) { pos.push(dv.getFloat32(o, true), dv.getFloat32(o + 4, true), dv.getFloat32(o + 8, true)); o += 12; } o += 2; }
    }
    return { parts: [newPart("model", new Float32Array(pos), null)] };
  }
  /** Merge duplicate vertices of a soup (STL) so stretch/bend keep faces connected and files get smaller. */
  function weld(part, tol = 1e-4) {
    if (part.idx) return part;
    const map = new Map(); const pos = []; const idx = new Uint32Array(part.pos.length / 3);
    for (let i = 0; i < part.pos.length; i += 3) {
      const k = `${Math.round(part.pos[i] / tol)},${Math.round(part.pos[i + 1] / tol)},${Math.round(part.pos[i + 2] / tol)}`;
      let j = map.get(k); if (j === undefined) { j = map.size; map.set(k, j); pos.push(part.pos[i], part.pos[i + 1], part.pos[i + 2]); }
      idx[i / 3] = j;
    }
    return { ...part, pos: new Float32Array(pos), idx };
  }

  // ---------------------------------------------------------------- photos → exact shape: visual hull (silhouette carving) + marching cubes
  /**
   * views: [{ view: "front|back|left|right|top|bottom", w, h, alpha: Uint8Array (w*h, >127 = object) }]
   * size: { x, y, z } bounding box in mm (the known measurement sets one axis, the others follow the photo proportions)
   * res: voxels along the longest axis. Returns a model (one part) in mm.
   */
  const VIEW_AXES = { front: ["x", "y", 1, 1], back: ["x", "y", -1, 1], left: ["z", "y", -1, 1], right: ["z", "y", 1, 1], top: ["x", "z", 1, -1], bottom: ["x", "z", 1, 1] };
  /** Coverage grid of one view: for every cell of the (horizontal × vertical) voxel grid, the FRACTION (0..1) of the photo area under that cell that is object.
   *  Exact box sums from an integral image (so a cell half-covered by the outline reads 0.5), which is what lets the carved surface sit between voxels. */
  /** A silhouette mask as 0..1 values with its jagged edge ironed out: the alpha is blurred (two box passes ≈ a Gaussian) with a radius of 1.2% of the picture's height
   *  (at least 1 px), so JPEG noise and threshold steps of ±2 px along the outline vanish instead of being extruded through the depth as ridges. v.soft = false keeps the raw 0/1 mask. */
  function softMask(v) {
    const W = v.w, H = v.h, a = new Float32Array(W * H); for (let i = 0; i < a.length; i++) a[i] = v.alpha[i] > 127 ? 1 : 0;
    if (v.soft === false) return a;
    const r = Math.max(1, Math.round(0.012 * H)), tmp = new Float32Array(W * H), box = (src, dst, horizontal) => {
      const L = horizontal ? W : H, O = horizontal ? H : W, st = horizontal ? 1 : W, os = horizontal ? W : 1, k = 2 * r + 1;
      for (let o = 0; o < O; o++) { const base = o * os; let acc = 0; for (let i = -r; i <= r; i++) acc += src[base + Math.max(0, Math.min(L - 1, i)) * st]; for (let i = 0; i < L; i++) { dst[base + i * st] = acc / k; acc += src[base + Math.min(L - 1, i + r + 1) * st] - src[base + Math.max(0, i - r) * st]; } }
    };
    for (let pass = 0; pass < 2; pass++) { box(a, tmp, true); box(tmp, a, false); }
    return a;
  }
  function coverGrid(v, nH, nV) {
    const W = v.w, H = v.h, S = new Float64Array((W + 1) * (H + 1)), m = softMask(v);
    for (let y = 0; y < H; y++) { let row = 0; for (let x = 0; x < W; x++) { row += m[y * W + x]; S[(y + 1) * (W + 1) + x + 1] = S[y * (W + 1) + x + 1] + row; } }
    const at = (x, y) => { x = Math.max(0, Math.min(W, x)); y = Math.max(0, Math.min(H, y)); const x0 = Math.min(W - 1, Math.floor(x)), y0 = Math.min(H - 1, Math.floor(y)), fx = x - x0, fy = y - y0, i = y0 * (W + 1) + x0;
      return S[i] * (1 - fx) * (1 - fy) + S[i + 1] * fx * (1 - fy) + S[i + W + 1] * (1 - fx) * fy + S[i + W + 2] * fx * fy; };
    const bw = v.x1 - v.x0, bh = v.y1 - v.y0, g = new Float32Array(nH * nV);
    for (let j = 0; j < nV; j++) { const ya = v.y0 + (j / nV) * bh, yb = v.y0 + ((j + 1) / nV) * bh;
      for (let i = 0; i < nH; i++) { const xa = v.x0 + (i / nH) * bw, xb = v.x0 + ((i + 1) / nH) * bw; g[j * nH + i] = (at(xb, yb) - at(xa, yb) - at(xb, ya) + at(xa, ya)) / ((xb - xa) * (yb - ya)); } }
    return g;
  }
  /** The coverage field of a silhouette carve: a Float32Array (nx·ny·nz, x fastest) of 0..1 values, 0.5 = the surface.
   *  opts.section = n (2..10) also fills every height slice with a ROUND cross-section instead of the full rectangle the front and side allow:
   *  a superellipse |dx/a|^n + |dz/b|^n ≤ 1 inscribed in that slice's x-range (from the front/back view) and z-range (from the side view). n = 2 is an ellipse, big n is a box. */
  function hullField(views, size, res, opts = {}) {
    const sx = size.x, sy = size.y, sz = size.z; const mx = Math.max(sx, sy, sz);
    const nx = Math.max(4, Math.round((res * sx) / mx)), ny = Math.max(4, Math.round((res * sy) / mx)), nz = Math.max(4, Math.round((res * sz) / mx));
    const N = { x: nx, y: ny, z: nz }, occ = new Float32Array(nx * ny * nz).fill(1); let gF = null, gS = null;
    for (const v of views) {
      const spec = VIEW_AXES[v.view]; if (!spec) continue;
      if (v.x1 === undefined) { const mb = maskBox(v.alpha, v.w, v.h); if (!mb) continue; v.x0 = mb.x0; v.y0 = mb.y0; v.x1 = mb.x1; v.y1 = mb.y1; }
      const [ha, va, hs, vs] = spec, nH = N[ha], nV = N[va], cov = coverGrid(v, nH, nV), gv = new Float32Array(nH * nV);
      // the same grid in voxel index order (u along the horizontal axis, w up the vertical axis)
      for (let w = 0; w < nV; w++) for (let u = 0; u < nH; u++) gv[w * nH + u] = cov[(vs > 0 ? nV - 1 - w : w) * nH + (hs < 0 ? nH - 1 - u : u)];
      if (ha === "x" && va === "y" && !gF) gF = gv; else if (ha === "z" && va === "y" && !gS) gS = gv;
      // the photo shows the object filling its own bounding box: the box's extent in the photo = the object's silhouette box. A voxel is as much "inside" as the share of its photo footprint that is object; the shape is the minimum over the views.
      for (let z = 0; z < nz; z++) for (let y = 0; y < ny; y++) for (let x = 0; x < nx; x++) {
        const i = x + nx * (y + ny * z); if (occ[i] === 0) continue;
        const u = ha === "x" ? x : ha === "y" ? y : z, w = va === "x" ? x : va === "y" ? y : z, c = gv[w * nH + u]; if (c < occ[i]) occ[i] = c;
      }
    }
    if (opts.section && gF && gS) {
      const n = Math.max(2, Math.min(10, opts.section)), ext = (g, nH, y) => { let i0 = -1, i1 = -1; for (let i = 0; i < nH; i++) if (g[y * nH + i] > 0.5) { if (i0 < 0) i0 = i; i1 = i; } if (i0 < 0) return null; return [i0 - (i0 > 0 ? g[y * nH + i0 - 1] : 0), i1 + 1 + (i1 + 1 < nH ? g[y * nH + i1 + 1] : 0)]; };
      for (let y = 0; y < ny; y++) {
        const ex = ext(gF, nx, y), ez = ext(gS, nz, y);
        for (let z = 0; z < nz; z++) for (let x = 0; x < nx; x++) {
          const i = x + nx * (y + ny * z); if (occ[i] === 0) continue;
          if (!ex || !ez) { occ[i] = 0; continue; }
          const a = Math.max(0.5, (ex[1] - ex[0]) / 2), b = Math.max(0.5, (ez[1] - ez[0]) / 2), dx = Math.abs(x + 0.5 - (ex[0] + ex[1]) / 2) / a, dz = Math.abs(z + 0.5 - (ez[0] + ez[1]) / 2) / b;
          const f = Math.pow(dx, n) + Math.pow(dz, n), g = 1 - Math.pow(f, 1 / n), c = Math.max(0, Math.min(1, 0.5 + g * Math.min(a, b))); if (c < occ[i]) occ[i] = c;
        }
      }
    }
    return { occ, nx, ny, nz };
  }
  function visualHull(views, size, res = 96, opts = {}) {
    const sx = size.x, sy = size.y, sz = size.z, { occ, nx, ny, nz } = hullField(views, size, res, opts);
    // one empty voxel all round, so an object touching the edge of its box still gets a closed skin (without it the surface had slits there)
    const px = nx + 2, py = ny + 2, pz = nz + 2, pad = new Float32Array(px * py * pz);
    for (let z = 0; z < nz; z++) for (let y = 0; y < ny; y++) for (let x = 0; x < nx; x++) pad[x + 1 + px * (y + 1 + py * (z + 1))] = occ[x + nx * (y + ny * z)];
    const { pos, idx } = marchingCubes(pad, px, py, pz);
    for (let i = 0; i < pos.length; i++) pos[i] -= 1;
    for (let i = 0; i < pos.length; i += 3) { pos[i] = (pos[i] / nx) * sx - sx / 2; pos[i + 1] = (pos[i + 1] / ny) * sy; pos[i + 2] = (pos[i + 2] / nz) * sz - sz / 2; }
    return { parts: [newPart("model", pos, idx, [0.8, 0.8, 0.82])] };
  }
  /** Which cross-section roundness n (2 = ellipse … 10 = nearly a box) makes the carve's silhouette, seen from 45° to either side, best match the sheet's
   *  angled pictures (masks {w,h,alpha}). Compares at the same height, the picture mirrored or not (a left/right turn cannot be told from a silhouette).
   *  Returns { n, iou, scores }; with no angled picture n = 2.5 and iou = null. */
  function fitSection(views, size, angles, res = 48) {
    const cands = [2, 2.5, 3, 4, 6, 10], dflt = { n: 2.5, iou: null, scores: {} };
    const ang = (angles || []).map((a) => ({ a, mb: maskBox(a.alpha, a.w, a.h) })).filter((q) => q.mb); if (!ang.length) return dflt;
    const scores = {}; let best = null;
    for (const n of cands) {
      const f = hullField(views, size, res, { section: n }), { occ, nx, ny, nz } = f, cs = Math.max(size.x / nx, size.y / ny, size.z / nz) * 1.5; let tot = 0;
      for (const { a, mb } of ang) {
        const s = mb.h / size.y; let top = 0;
        for (const A of [Math.PI / 4, -Math.PI / 4]) {
          const c = Math.cos(A), sn = Math.sin(A), pts = []; let hmin = 1e9, hmax = -1e9;
          for (let z = 0; z < nz; z++) for (let y = 0; y < ny; y++) for (let x = 0; x < nx; x++) if (occ[x + nx * (y + ny * z)] > 0.5) { const h = ((x + 0.5) / nx * size.x - size.x / 2) * c - ((z + 0.5) / nz * size.z - size.z / 2) * sn; pts.push(h, (y + 0.5) / ny * size.y); if (h < hmin) hmin = h; if (h > hmax) hmax = h; }
          if (!pts.length) continue;
          const cx = (hmin + hmax) / 2, half = Math.max((hmax - hmin) / 2, mb.w / s / 2) + cs, Wc = Math.ceil((2 * half) / cs), Hc = Math.ceil(size.y / cs), g = new Uint8Array(Wc * Hc);
          for (let k = 0; k < pts.length; k += 2) { const col = Math.floor((pts[k] - cx + half) / cs), row = Hc - 1 - Math.min(Hc - 1, Math.floor(pts[k + 1] / cs)); if (col >= 0 && col < Wc) g[row * Wc + col] = 1; }
          for (const flip of [1, -1]) { let I = 0, U = 0; for (let r = 0; r < Hc; r++) for (let q = 0; q < Wc; q++) { const hh = -half + (q + 0.5) * cs, px = Math.floor((mb.x0 + mb.x1) / 2 + flip * hh * s), py = Math.floor(mb.y0 + (r + 0.5) * cs * s), on = px >= mb.x0 && px < mb.x1 && py >= mb.y0 && py < mb.y1 && a.alpha[py * a.w + px] > 127, m = g[r * Wc + q]; if (on && m) I++; if (on || m) U++; } const iou = U ? I / U : 0; if (iou > top) top = iou; }
        }
        tot += top;
      }
      const iou = tot / ang.length; scores[n] = Math.round(iou * 1000) / 1000; if (!best || iou > best.iou + 1e-9) best = { n, iou };
    }
    return { n: best.n, iou: best.iou, scores };
  }
  /** Taubin smoothing of an indexed triangle surface ({pos, idx}, changed in place and returned): each round moves every vertex a fraction `lambda`
   *  towards the average of its neighbours, then back out by `mu` (negative, a little bigger), so the voxel staircase of a carved shape is ironed
   *  out without the model shrinking. Defaults: 20 rounds, lambda 0.5, mu -0.53. Neighbours are the vertices sharing a triangle edge. */
  function taubin(geom, iters = 20, lambda = 0.5, mu = -0.53) {
    const pos = geom.pos, idx = geom.idx, n = pos.length / 3; if (!n || !idx.length) return geom;
    const nb = Array.from({ length: n }, () => new Set());
    for (let t = 0; t < idx.length; t += 3) { const a = idx[t], b = idx[t + 1], c = idx[t + 2]; nb[a].add(b); nb[a].add(c); nb[b].add(a); nb[b].add(c); nb[c].add(a); nb[c].add(b); }
    const adj = nb.map((s) => Int32Array.from(s)), tmp = new Float32Array(pos.length);
    const step = (f) => { for (let i = 0; i < n; i++) { const a = adj[i], m = a.length; if (!m) { tmp[3 * i] = pos[3 * i]; tmp[3 * i + 1] = pos[3 * i + 1]; tmp[3 * i + 2] = pos[3 * i + 2]; continue; } let x = 0, y = 0, z = 0; for (let k = 0; k < m; k++) { const j = 3 * a[k]; x += pos[j]; y += pos[j + 1]; z += pos[j + 2]; } tmp[3 * i] = pos[3 * i] + f * (x / m - pos[3 * i]); tmp[3 * i + 1] = pos[3 * i + 1] + f * (y / m - pos[3 * i + 1]); tmp[3 * i + 2] = pos[3 * i + 2] + f * (z / m - pos[3 * i + 2]); } pos.set(tmp); };
    for (let it = 0; it < iters; it++) { step(lambda); step(mu); }
    return geom;
  }
  /** Lighter copy of a dense indexed triangle surface ({pos, idx} in, new {pos, idx} out; the input is not changed).
   *  Vertices that fall in the same cell of a regular 3D grid are merged into one (at their average), triangles that collapse or repeat are
   *  dropped, and the cell size is searched so the result lands at or just under `maxTris` triangles. A surface that is already small is
   *  returned as it is. Used for AI-made models, which can arrive with millions of triangles. */
  function simplify(geom, maxTris = 200000) {
    const pos = geom.pos, idx = geom.idx; if (!idx || idx.length / 3 <= maxTris) return geom;
    const nv = pos.length / 3, nt = idx.length / 3;
    let x0 = Infinity, y0 = Infinity, z0 = Infinity, x1 = -Infinity, y1 = -Infinity, z1 = -Infinity;
    for (let i = 0; i < nv; i++) { const x = pos[3 * i], y = pos[3 * i + 1], z = pos[3 * i + 2]; if (x < x0) x0 = x; if (x > x1) x1 = x; if (y < y0) y0 = y; if (y > y1) y1 = y; if (z < z0) z0 = z; if (z > z1) z1 = z; }
    const ext = Math.max(x1 - x0, y1 - y0, z1 - z0) || 1;
    const cid = new Int32Array(nv);
    const cluster = (cell) => {
      const map = new Map(); let n = 0;
      for (let i = 0; i < nv; i++) {
        const key = (Math.floor((pos[3 * i] - x0) / cell) * 4096 + Math.floor((pos[3 * i + 1] - y0) / cell)) * 4096 + Math.floor((pos[3 * i + 2] - z0) / cell);
        let c = map.get(key); if (c === undefined) { c = n++; map.set(key, c); } cid[i] = c;
      }
      return n;
    };
    const alive = () => { let k = 0; for (let t = 0; t < idx.length; t += 3) { const a = cid[idx[t]], b = cid[idx[t + 1]], c = cid[idx[t + 2]]; if (a !== b && b !== c && a !== c) k++; } return k; };
    // bigger cell → fewer triangles (repeats are rare, so the count before removing them is a close guide).
    let lo = ext / 4000, hi = ext / 2, best = hi;
    for (let it = 0; it < 14; it++) { const mid = Math.sqrt(lo * hi); cluster(mid); if (alive() <= maxTris) { best = mid; hi = mid; } else lo = mid; }
    const nc = cluster(best);
    const sum = new Float64Array(nc * 3), cnt = new Int32Array(nc);
    for (let i = 0; i < nv; i++) { const c = cid[i]; sum[3 * c] += pos[3 * i]; sum[3 * c + 1] += pos[3 * i + 1]; sum[3 * c + 2] += pos[3 * i + 2]; cnt[c]++; }
    const np = new Float32Array(nc * 3); for (let c = 0; c < nc; c++) { np[3 * c] = sum[3 * c] / cnt[c]; np[3 * c + 1] = sum[3 * c + 1] / cnt[c]; np[3 * c + 2] = sum[3 * c + 2] / cnt[c]; }
    const seen = new Set(), out = [];
    for (let t = 0; t < idx.length; t += 3) {
      const a = cid[idx[t]], b = cid[idx[t + 1]], c = cid[idx[t + 2]]; if (a === b || b === c || a === c) continue;
      // the same three clusters in the same order = a repeated triangle; the rotation that starts at the smallest id makes them equal
      const m = Math.min(a, b, c); const [p, q, r] = m === a ? [a, b, c] : m === b ? [b, c, a] : [c, a, b];
      const key = (p * nc + q) * nc + r; if (nc < 200000) { if (seen.has(key)) continue; seen.add(key); }
      out.push(a, b, c);
    }
    return { pos: np, idx: Uint32Array.from(out) };
  }
  /** Silhouette bounding box of a mask (so the hull box maps onto the object, not the whole photo). */
  function maskBox(alpha, w, h) {
    let x0 = w, y0 = h, x1 = -1, y1 = -1;
    for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) if (alpha[y * w + x] > 127) { if (x < x0) x0 = x; if (x > x1) x1 = x; if (y < y0) y0 = y; if (y > y1) y1 = y; }
    return x1 < 0 ? null : { x0, y0, x1: x1 + 1, y1: y1 + 1, w: x1 + 1 - x0, h: y1 + 1 - y0 };
  }
  // Surface extraction on a binary voxel grid: "surface nets" (one vertex per boundary cell at the mean of the edge crossings,
  // quads between neighbouring cells) over a slightly blurred field, so the result is a smooth, watertight mesh — not stair-steps.
  const MC_EDGES = [[0, 1], [1, 2], [2, 3], [3, 0], [4, 5], [5, 6], [6, 7], [7, 4], [0, 4], [1, 5], [2, 6], [3, 7]];
  const MC_CORNER = [[0, 0, 0], [1, 0, 0], [1, 1, 0], [0, 1, 0], [0, 0, 1], [1, 0, 1], [1, 1, 1], [0, 1, 1]];
  function marchingCubes(occ, nx, ny, nz) {
    const at = (x, y, z) => (x < 0 || y < 0 || z < 0 || x >= nx || y >= ny || z >= nz ? 0 : occ[x + nx * (y + ny * z)]);
    // smooth the binary field a little (so corners are not perfectly sharp voxels)
    const f = new Float32Array((nx + 1) * (ny + 1) * (nz + 1));
    const fi = (x, y, z) => x + (nx + 1) * (y + (ny + 1) * z);
    for (let z = 0; z <= nz; z++) for (let y = 0; y <= ny; y++) for (let x = 0; x <= nx; x++) {
      let s = 0; for (let dz = -1; dz <= 0; dz++) for (let dy = -1; dy <= 0; dy++) for (let dx = -1; dx <= 0; dx++) s += at(x + dx, y + dy, z + dz);
      f[fi(x, y, z)] = s / 8;
    }
    // surface nets over the lattice of f (threshold 0.5)
    const cellV = new Int32Array(nx * ny * nz).fill(-1); const pos = []; const idx = [];
    const ci = (x, y, z) => x + nx * (y + ny * z);
    for (let z = 0; z < nz; z++) for (let y = 0; y < ny; y++) for (let x = 0; x < nx; x++) {
      const c = MC_CORNER.map(([dx, dy, dz]) => f[fi(x + dx, y + dy, z + dz)]);
      let mask = 0; for (let k = 0; k < 8; k++) if (c[k] > 0.5) mask |= 1 << k;
      if (mask === 0 || mask === 255) continue;
      let sx = 0, sy = 0, sz = 0, n = 0;
      for (const [a, b] of MC_EDGES) {
        const ia = (mask >> a) & 1, ib = (mask >> b) & 1; if (ia === ib) continue;
        const t = (0.5 - c[a]) / (c[b] - c[a] || 1e-9); const A = MC_CORNER[a], B = MC_CORNER[b];
        sx += A[0] + (B[0] - A[0]) * t; sy += A[1] + (B[1] - A[1]) * t; sz += A[2] + (B[2] - A[2]) * t; n++;
      }
      cellV[ci(x, y, z)] = pos.length / 3; pos.push(x + sx / n, y + sy / n, z + sz / n);
    }
    // quads across each lattice edge whose endpoints differ (edge between cells sharing it)
    const quad = (a, b, c, d, flip) => { if (a < 0 || b < 0 || c < 0 || d < 0) return; if (flip) idx.push(a, c, b, a, d, c); else idx.push(a, b, c, a, c, d); };
    for (let z = 0; z < nz; z++) for (let y = 0; y < ny; y++) for (let x = 0; x < nx; x++) {
      // x-edge from lattice (x+1,y+1,z+1) to (x+2, ...): shared by cells (x+1,y,z),(x+1,y+1,z),(x+1,y+1,z+1),(x+1,y,z+1)
      const p0 = f[fi(x + 1, y + 1, z + 1)] > 0.5;
      if (x + 1 < nx) { const p1 = f[fi(x + 2, y + 1, z + 1)] > 0.5; if (p0 !== p1 && y + 1 < ny && z + 1 < nz) quad(cellV[ci(x + 1, y, z)], cellV[ci(x + 1, y + 1, z)], cellV[ci(x + 1, y + 1, z + 1)], cellV[ci(x + 1, y, z + 1)], p0); }
      if (y + 1 < ny) { const p1 = f[fi(x + 1, y + 2, z + 1)] > 0.5; if (p0 !== p1 && x + 1 < nx && z + 1 < nz) quad(cellV[ci(x, y + 1, z)], cellV[ci(x, y + 1, z + 1)], cellV[ci(x + 1, y + 1, z + 1)], cellV[ci(x + 1, y + 1, z)], p0); }
      if (z + 1 < nz) { const p1 = f[fi(x + 1, y + 1, z + 2)] > 0.5; if (p0 !== p1 && x + 1 < nx && y + 1 < ny) quad(cellV[ci(x, y, z + 1)], cellV[ci(x + 1, y, z + 1)], cellV[ci(x + 1, y + 1, z + 1)], cellV[ci(x, y + 1, z + 1)], p0); }
    }
    return { pos: new Float32Array(pos), idx: new Uint32Array(idx) };
  }

  // ---------------------------------------------------------------- undo/redo history over an op log
  /**
   * The model after each step is remembered (h.snaps[i] = the model after ops[0..i]), so Undo and Redo show the stored result
   * instead of working every step out again — a slow cut is paid for once, not on every Undo. Memory is bounded: only the newest
   * steps keep their stored model (SNAP_BYTES — 48 MB — in all); an Undo that goes further back replays from the nearest stored one.
   * A stored model is never changed afterwards (every operation works on a copy), so showing it again is exact.
   */
  const SNAP_BYTES = 48 * 1024 * 1024;
  const modelBytes = (m) => m.parts.reduce((n, p) => n + p.pos.byteLength + (p.idx ? p.idx.byteLength : 0) + (p.uv ? p.uv.byteLength : 0), 0);
  /**
   * Groups: h.apply(ops) makes every op its own undo step (as always). h.applyGroup(ops) applies the same way but records ALL its ops as ONE
   * undo step: an AI reply with three edits is undone by one Undo and put back by one Redo. Groups live in memory only —
   * h.ops stays the flat list of every op (that is what is saved, shared and replayed), and the stored models stay one per op.
   *   h.undo(n = 1)   takes back the last n GROUPS (all their ops); h.redo(n = 1) puts back the last n undone groups, whole.
   *   h.groupCount()  how many groups can be undone now.
   *   h.lastGroup()   the newest group as { size, before, after }, or null when there is none: size = its op count, after = h.model,
   *                   before = the model as it was just before that apply. While the stored model of the step before it is still
   *                   kept, `before` is that exact object (no recompute); if memory trimming dropped it, `before` is a faithful replay
   *                   from the nearest stored model — the same shape and numbers, but a new object. Read-only: change nothing on it.
   * h.reset() clears the groups too; a failing op inside apply leaves everything (groups included) untouched.
   */
  function makeHistory(base, opts = {}) { // opts.snapBytes: memory allowed for stored steps (default SNAP_BYTES; the tests set it tiny)
    const h = { base, ops: [], undone: [], model: base, snaps: [], undoneSnaps: [], groups: [], undoneGroups: [] }, room = opts.snapBytes > 0 ? opts.snapBytes : SNAP_BYTES; // groups / undoneGroups: op count of each group (newest last)
    const trim = () => { let sum = 0; for (let i = h.snaps.length - 1; i >= 0; i--) { if (!h.snaps[i]) continue; sum += modelBytes(h.snaps[i]); if (sum > room && i < h.snaps.length - 1) h.snaps[i] = null; } };
    /** The model after the first `count` steps: the stored one, or replayed from the nearest stored one before it. */
    const at = (count) => { if (count <= 0) return h.base; if (h.snaps[count - 1]) return h.snaps[count - 1]; let from = count - 1; while (from > 0 && !h.snaps[from - 1]) from--; let m = from > 0 ? h.snaps[from - 1] : h.base; for (let i = from; i < count; i++) m = applyOp(m, h.ops[i]); return m; };
    const put = (ops, sizes) => { const made = []; let m = h.model; for (const op of ops) { m = applyOp(m, op); made.push(m); } h.model = m; h.ops.push(...ops); h.snaps.push(...made); h.groups.push(...sizes); h.undone = []; h.undoneSnaps = []; h.undoneGroups = []; trim(); return h.model; }; // all or nothing: a step that fails leaves the history untouched
    h.apply = (ops) => put(ops, ops.map(() => 1)); // every op is its own undo step (buttons and tools)
    h.applyGroup = (ops) => put(ops, ops.length ? [ops.length] : []); // the same, but all the ops are ONE undo step (an AI reply); an empty list is no group
    h.undo = (n = 1) => { for (let g = 0; g < n && h.groups.length; g++) { const size = h.groups.pop(); for (let i = 0; i < size; i++) { h.undone.push(h.ops.pop()); h.undoneSnaps.push(h.snaps.pop() || null); } h.undoneGroups.push(size); } h.model = at(h.ops.length); return h.model; };
    h.redo = (n = 1) => { for (let g = 0; g < n && h.undoneGroups.length; g++) { const size = h.undoneGroups.pop(); for (let i = 0; i < size; i++) { const op = h.undone.pop(), snap = h.undoneSnaps.pop() || applyOp(h.model, op); h.ops.push(op); h.snaps.push(snap); h.model = snap; } h.groups.push(size); } trim(); return h.model; };
    h.reset = () => { h.ops = []; h.undone = []; h.snaps = []; h.undoneSnaps = []; h.groups = []; h.undoneGroups = []; h.model = h.base; return h.model; };
    h.groupCount = () => h.groups.length;
    h.lastGroup = () => { if (!h.groups.length) return null; const size = h.groups[h.groups.length - 1]; return { size, before: at(h.ops.length - size), after: h.model }; };
    return h;
  }
  /**
   * Marks operations made NOW (by a button or by the AI) with the current shape version. "add_model" builds 3D text and stairs
   * differently since version 2 (one clean solid instead of loose boxes); an edit list saved before that carries no mark and
   * keeps the old shapes, so its later steps ("split into pieces", "colour piece 6") still find the same pieces.
   */
  const SHAPE_VERSION = 2;
  // "round_edges" is marked too. Its method changed on 15 Dec 2026 (inside corners, rims over curved surfaces, tidier triangles):
  // a step saved before that carries no mark, and one saved between then and the next change carries an older number. It is replayed with the method of today — the result is the same rounding to the
  // eye, but not the same triangles — and whoever opens the list is told that the rounded edges were worked out again.
  // (3 since 16 Dec 2026: a slightly dented face beside an edge no longer stops the ball early — the library's rounded box.)
  // (4 since 16 Dec 2026: the 58° and 72° ridges of the rounded box are blended instead of stepping, gentle creases beside a sharp edge are rounded, and arcs are drawn finer — a saved v 3 rounding is worked out again and may differ by a few hundredths of a millimetre.)
  const ROUND_VERSION = 4;
  function stampNew(ops) { if (Array.isArray(ops)) for (const o of ops) { if (o && (o.op === "add_model" || o.op === "split_pieces") && o.v === undefined) o.v = SHAPE_VERSION; else if (o && o.op === "round_edges" && o.v === undefined) o.v = ROUND_VERSION; } return ops; }

  /**
   * Text sizes when the app shell is on (html.sx-on, app/shell.css): the shell sets p, li, label, button, input … to 14px with
   * selectors that beat 3D Studio's own class rules, so 3D Studio's sizes were lost. sxText(css) reads 3D Studio's own style sheet and
   * gives back the same font sizes and line heights again, scoped as "html.sx-on:not(#m3sx) <selector>" (the :not(#id) adds one id to
   * the weight without needing a parent, so it also reaches pieces placed on <body>). A selector that starts at :root or html gets the
   * scope joined onto that first part (":root[data-theme=light] .x" → "html.sx-on:not(#m3sx)[data-theme=light] .x"). Rules inside
   * @media/@supports/@container come back inside the same block. Headings get !important (the shell's h3/h4 rule has it), and so does
   * any size that was !important in the source. The reader respects strings, url(…), brackets and comments, so a "}" or "," inside
   * them does not cut a rule or a selector. What it cannot carry over is listed by sxCheck(css) (a unit test keeps that list empty for
   * 3D Studio's own sheets): nested rules, sizes inside @layer/@keyframes/@font-face, and a font: shorthand whose size cannot be told.
   */
  const SX_SIZE = /^(?:[-+]?(?:\d*\.)?\d+(?:px|em|rem|%|pt|pc|cm|mm|in|q|ex|ch|lh|rlh|vw|vh|vmin|vmax|svh|dvh|lvh|svw|dvw|lvw|cqw|cqh|cqi|cqb)|xx-small|x-small|small|medium|large|x-large|xx-large|xxx-large|smaller|larger|(?:calc|clamp|min|max)\(.*\))$/i;
  const SX_WIDE = /^(?:inherit|initial|unset|revert|revert-layer)$/i;
  // Index of the first character from `stops` at bracket depth 0 (not inside a string, ( ) or [ ]), from i; s.length if none.
  function sxFind(s, i, stops) {
    let par = 0;
    while (i < s.length) {
      const c = s[i];
      if (c === "\\") { i += 2; continue; }
      if (c === '"' || c === "'") { i++; while (i < s.length && s[i] !== c) { if (s[i] === "\\") i++; i++; } i++; continue; }
      if (c === "(" || c === "[") par++; else if ((c === ")" || c === "]") && par) par--; else if (!par && stops.includes(c)) return i;
      i++;
    }
    return s.length;
  }
  function sxSplit(s, stops) { const out = []; let i = 0; while (i <= s.length) { const j = sxFind(s, i, stops); out.push(s.slice(i, j)); i = j + 1; } return out.map((x) => x.trim()).filter(Boolean); }
  function sxClose(s, ob) { // the "}" that closes the "{" at ob
    let d = 0, i = ob;
    while (i < s.length) { const j = sxFind(s, i, "{}"); if (j >= s.length) return s.length; if (s[j] === "{") d++; else if (!--d) return j; i = j + 1; }
    return s.length;
  }
  function sxNoComments(s) { // comments out, strings kept
    let out = "", i = 0;
    while (i < s.length) {
      const c = s[i];
      if (c === '"' || c === "'") { const st = i++; while (i < s.length && s[i] !== c) { if (s[i] === "\\") i++; i++; } out += s.slice(st, ++i); continue; }
      if (c === "/" && s[i + 1] === "*") { const e = s.indexOf("*/", i + 2); i = e < 0 ? s.length : e + 2; out += " "; continue; }
      out += c; i++;
    }
    return out;
  }
  // { size, lh } from a font: shorthand, or null when the size cannot be told (a system font keyword, or only var()).
  function sxFont(v) {
    if (SX_WIDE.test(v)) return { size: v, lh: v };
    const t = sxSplit(v.replace(/\//g, " / "), " \t\n"); // (a "/" inside a bracket is not split: sxSplit keeps brackets whole)
    const slash = t.indexOf("/");
    if (slash > 0 && t[slash + 1]) return { size: t[slash - 1], lh: t[slash + 1] };
    const k = t.findIndex((x) => SX_SIZE.test(x));
    return k >= 0 ? { size: t[k], lh: "normal" } : null;
  }
  function sxRead(css, scope) {
    const src = sxNoComments(String(css || "")), out = [], problems = [];
    const scoped = (sel) => { const m = sel.match(/^(?::root|html)(?![\w-])/i); return m ? scope + sel.slice(m[0].length) : scope + " " + sel; };
    let i = 0;
    while (i < src.length) {
      const j = sxFind(src, i, "{};"), pre = src.slice(i, j).trim();
      if (j >= src.length) { if (pre) problems.push("unfinished rule: " + pre.slice(0, 60)); break; }
      if (src[j] === ";") { if (pre && !/^@(?:import|charset|namespace|layer)\b/i.test(pre)) problems.push("stray text: " + pre.slice(0, 60)); i = j + 1; continue; }
      if (src[j] === "}") { problems.push("stray }"); i = j + 1; continue; }
      const cb = sxClose(src, j), body = src.slice(j + 1, cb); i = cb + 1;
      if (cb >= src.length) problems.push("unclosed { after " + pre.slice(0, 60));
      if (pre.startsWith("@")) {
        if (/^@(?:media|supports|container)\b/i.test(pre)) { const inner = sxRead(body, scope); problems.push(...inner.problems); if (inner.text) out.push(pre + "{" + inner.text + "}"); }
        else if (/(?:^|[;{\s])font(?:-size)?\s*:/i.test(body)) problems.push("text size inside " + pre.split(/[\s(]/)[0] + " is not carried over");
        continue;
      }
      if (sxFind(body, 0, "{") < body.length) { problems.push("nested rule inside " + pre.slice(0, 60) + " is not carried over"); continue; }
      let size = null, lh = null;
      for (const d of sxSplit(body, ";")) {
        const k = sxFind(d, 0, ":"); if (k >= d.length) continue;
        const prop = d.slice(0, k).trim().toLowerCase(); let v = d.slice(k + 1).trim(); const imp = /!\s*important$/i.test(v); v = v.replace(/\s*!\s*important$/i, "");
        if (prop === "font-size") size = { v, imp };
        else if (prop === "line-height") lh = { v, imp };
        else if (prop === "font") { const f = sxFont(v); if (f) { size = { v: f.size, imp }; lh = { v: f.lh, imp }; } else problems.push("font: " + v + " in " + pre.slice(0, 60) + " — its size cannot be told"); }
      }
      if (!size && !lh) continue;
      const sels = sxSplit(pre, ","); if (!sels.length) continue;
      const head = sels.filter((x) => /(?:^|[\s>+~(,])h[1-6](?![\w-])/i.test(x)), rest = sels.filter((x) => !head.includes(x));
      const decl = (all) => (size ? "font-size:" + size.v + (all || size.imp ? "!important" : "") + ";" : "") + (lh ? "line-height:" + lh.v + (all || lh.imp ? "!important" : "") + ";" : "");
      if (rest.length) out.push(rest.map(scoped).join(",") + "{" + decl(false) + "}");
      if (head.length) out.push(head.map(scoped).join(",") + "{" + decl(true) + "}");
    }
    return { text: out.join("\n"), problems };
  }
  function sxText(css, scope = "html.sx-on:not(#m3sx)") { return sxRead(css, scope).text; }
  function sxCheck(css) { return sxRead(css, "html.sx-on:not(#m3sx)").problems; }

  // ---------------------------------------------------------------- character / turnaround sheets: find the views in ONE picture
  // Proven approach (as used by turnaround-sheet splitters): estimate the background colour from the picture's border, mark every pixel that differs
  // from it, label connected blobs, fill holes, drop specks, then lay the main blobs out in rows/columns. Views are told apart by silhouette facts:
  // front/back are left-right symmetric, a straight side view is not, a 3/4 view is in between, and a top view is the odd one out in size.
  const SHEET_MAXSIDE = 900; // bigger pictures are averaged down by a whole factor first (boxes are scaled back)
  function medianOf(a) { const s = Array.prototype.slice.call(a).sort((x, y) => x - y); return s.length ? s[s.length >> 1] : 0; }
  /** Background of a picture from its border (median per channel). Returns null when the border is not uniform (a real photo). */
  function sheetBackground(px, W, H, S) {
    const ring = Math.max(1, Math.min(3, Math.floor(Math.min(W, H) / 40))), cells = [];
    for (let y = 0; y < H; y++) { const edge = y < ring || y >= H - ring; for (let x = 0; x < W; x++) { if (!edge && x >= ring && x < W - ring) { x = W - ring - 1; continue; } cells.push([(y * W + x) * S, x / W, y / H]); } }
    const hist = (c) => { const h = new Int32Array(256); for (let k = 0; k < cells.length; k++) h[px[cells[k][0] + c]]++; let acc = 0; for (let v = 0; v < 256; v++) { acc += h[v]; if (acc * 2 >= cells.length) return v; } return 0; };
    const bg = [hist(0), hist(1), hist(2)];
    const flatDev = new Float32Array(cells.length); for (let k = 0; k < cells.length; k++) { const i = cells[k][0]; flatDev[k] = Math.max(Math.abs(px[i] - bg[0]), Math.abs(px[i + 1] - bg[1]), Math.abs(px[i + 2] - bg[2])); } flatDev.sort();
    const q = (d, p) => d[Math.floor(d.length * p)];
    if (q(flatDev, 0.9) <= 22) return { bg, plane: null, thr: Math.max(26, Math.min(60, q(flatDev, 0.98) * 1.6 + 8)) };
    // a smooth studio gradient: a tilted plane per channel (least squares on the border); a busy border still fails
    const plane = [0, 1, 2].map((c) => {
      let n = 0, sx = 0, sy = 0, sxx = 0, sxy = 0, syy = 0, sv = 0, sxv = 0, syv = 0;
      for (const [i, x, y] of cells) { const v = px[i + c]; n++; sx += x; sy += y; sxx += x * x; sxy += x * y; syy += y * y; sv += v; sxv += x * v; syv += y * v; }
      const M = [[n, sx, sy], [sx, sxx, sxy], [sy, sxy, syy]], R = [sv, sxv, syv], det = (m) => m[0][0] * (m[1][1] * m[2][2] - m[1][2] * m[2][1]) - m[0][1] * (m[1][0] * m[2][2] - m[1][2] * m[2][0]) + m[0][2] * (m[1][0] * m[2][1] - m[1][1] * m[2][0]);
      const D = det(M); if (Math.abs(D) < 1e-9) return [bg[c], 0, 0];
      return [0, 1, 2].map((k) => det(M.map((row, r) => row.map((v, cc) => (cc === k ? R[r] : v)))) / D);
    });
    const at = (c, x, y) => plane[c][0] + plane[c][1] * x + plane[c][2] * y;
    const dev = cells.map(([i, x, y]) => Math.max(Math.abs(px[i] - at(0, x, y)), Math.abs(px[i + 1] - at(1, x, y)), Math.abs(px[i + 2] - at(2, x, y)))).sort((a, b) => a - b);
    if (q(dev, 0.9) > 22) {
      // a vignette or a lit floor is not one tilted plane. If the border is still smooth from one pixel to the next (JPEG noise only), the background is
      // found by growing in from the border across small steps; a busy border (a real photo) still fails.
      const st = []; for (let k = 1; k < cells.length; k++) { const a = cells[k - 1][0], b = cells[k][0]; st.push(Math.max(Math.abs(px[a] - px[b]), Math.abs(px[a + 1] - px[b + 1]), Math.abs(px[a + 2] - px[b + 2]))); }
      st.sort((x, y) => x - y); if (q(st, 0.9) > 8) return null;
      return { bg, plane: null, flood: true, thr: 26 };
    }
    return { bg, plane, thr: Math.max(26, Math.min(60, q(dev, 0.98) * 1.6 + 8)) };
  }
  function splitSheet(img, opts = {}) {
    if (!img || !img.data || !(img.w > 15) || !(img.h > 15)) return null;
    const minFrac = opts.minFrac || 0.015, ow = img.w | 0, oh = img.h | 0, src = img.data;
    const f = Math.max(1, Math.ceil(Math.max(ow, oh) / (opts.maxSide || SHEET_MAXSIDE)));
    const W = Math.floor(ow / f), H = Math.floor(oh / f), N = W * H; let px, S = 3;
    if (f === 1) { let opaque = true; for (let s = 3; s < src.length; s += 4) if (src[s] !== 255) { opaque = false; break; } if (opaque && ow * oh * 4 === src.length) { px = src; S = 4; } }
    if (!px) px = new Uint8Array(N * 3);
    if (S === 4) { /* the picture's own bytes are used as they are */ } else if (f === 1) { for (let i = 0, o = 0, s = 0; i < N; i++, o += 3, s += 4) { const al = src[s + 3]; if (al === undefined || al === 255) { px[o] = src[s]; px[o + 1] = src[s + 1]; px[o + 2] = src[s + 2]; } else { const k = 255 - al; px[o] = (src[s] * al + 255 * k) / 255; px[o + 1] = (src[s + 1] * al + 255 * k) / 255; px[o + 2] = (src[s + 2] * al + 255 * k) / 255; } } }
    else for (let y = 0; y < H; y++) for (let x = 0; x < W; x++) {
      let r = 0, g = 0, b = 0;
      for (let dy = 0; dy < f; dy++) for (let dx = 0; dx < f; dx++) { const i = ((y * f + dy) * ow + x * f + dx) * 4, al = src[i + 3] === undefined ? 255 : src[i + 3]; r += (src[i] * al + 255 * (255 - al)) / 255; g += (src[i + 1] * al + 255 * (255 - al)) / 255; b += (src[i + 2] * al + 255 * (255 - al)) / 255; }
      const o = (y * W + x) * 3, d = f * f; px[o] = r / d; px[o + 1] = g / d; px[o + 2] = b / d;
    }
    const B = sheetBackground(px, W, H, S); if (!B) return null;
    const mask = new Uint8Array(N); let fg = 0;
    const P = B.plane;
    if (B.flood) {
      // grow the background in from the border across small pixel-to-pixel steps (a vignette, a lit floor); everything it cannot reach is the figure
      const STEP = 4, seen = new Uint8Array(N), qq = new Int32Array(N); let h = 0, t = 0;
      const put = (i) => { if (!seen[i]) { seen[i] = 1; qq[t++] = i; } };
      for (let x = 0; x < W; x++) { put(x); put((H - 1) * W + x); } for (let y = 0; y < H; y++) { put(y * W); put(y * W + W - 1); }
      while (h < t) {
        const i = qq[h++], x = i % W, y = (i / W) | 0, o = i * S;
        const tryN = (j) => { if (seen[j]) return; const p = j * S; if (Math.max(Math.abs(px[o] - px[p]), Math.abs(px[o + 1] - px[p + 1]), Math.abs(px[o + 2] - px[p + 2])) <= STEP) put(j); };
        if (x > 0) tryN(i - 1); if (x < W - 1) tryN(i + 1); if (y > 0) tryN(i - W); if (y < H - 1) tryN(i + W);
      }
      for (let i = 0; i < N; i++) if (!seen[i]) { mask[i] = 1; fg++; }
    } else
    for (let y = 0, i = 0, o = 0; y < H; y++) for (let x = 0; x < W; x++, i++, o += S) {
      const r0 = P ? P[0][0] + P[0][1] * (x / W) + P[0][2] * (y / H) : B.bg[0], g0 = P ? P[1][0] + P[1][1] * (x / W) + P[1][2] * (y / H) : B.bg[1], b0 = P ? P[2][0] + P[2][1] * (x / W) + P[2][2] * (y / H) : B.bg[2];
      if (Math.max(Math.abs(px[o] - r0), Math.abs(px[o + 1] - g0), Math.abs(px[o + 2] - b0)) > B.thr) { mask[i] = 1; fg++; }
    }
    if (fg < N * 0.02 || fg > N * 0.8) return null;
    // holes: background-coloured pixels the outside cannot reach are part of the object (a clear visor, a ring's middle). The outside is found on a
    // slightly grown copy of the mask, so a hairline leak (a visor edge as thin as a pixel or two) does not turn a hole into "outside".
    const R = opts.close === undefined ? 1 : opts.close, tmp = new Uint8Array(N);
    const grow = (src, k) => { const d = new Uint8Array(src); for (let r = 0; r < k; r++) { for (let y = 0; y < H; y++) { const o = y * W; for (let x = 0; x < W; x++) tmp[o + x] = d[o + x] | (x > 0 ? d[o + x - 1] : 0) | (x < W - 1 ? d[o + x + 1] : 0); } for (let y = 0; y < H; y++) { const o = y * W; for (let x = 0; x < W; x++) d[o + x] = tmp[o + x] | (y > 0 ? tmp[o - W + x] : 0) | (y < H - 1 ? tmp[o + W + x] : 0); } } return d; };
    const dil = grow(mask, R);
    const out = new Uint8Array(N), q = new Int32Array(N); let qh = 0, qt = 0;
    const seed = (i) => { if (!dil[i] && !out[i]) { out[i] = 1; q[qt++] = i; } };
    for (let x = 0; x < W; x++) { seed(x); seed((H - 1) * W + x); } for (let y = 0; y < H; y++) { seed(y * W); seed(y * W + W - 1); }
    while (qh < qt) { const i = q[qh++], x = i % W, y = (i / W) | 0; if (x > 0) seed(i - 1); if (x < W - 1) seed(i + 1); if (y > 0) seed(i - W); if (y < H - 1) seed(i + W); }
    const near = grow(out, R); // the rim of the outside (within R of it) is outside too, so the object is not fattened
    for (let i = 0; i < N; i++) if (!near[i]) mask[i] = 1;
    // 8-connected blobs
    const lab = new Int32Array(N), comps = []; qh = 0;
    for (let s = 0; s < N; s++) {
      if (!mask[s] || lab[s]) continue;
      const id = comps.length + 1; let x0 = W, y0 = H, x1 = -1, y1 = -1, area = 0; qh = 0; qt = 0; q[qt++] = s; lab[s] = id;
      while (qh < qt) {
        const i = q[qh++], x = i % W, y = (i / W) | 0; area++; if (x < x0) x0 = x; if (x > x1) x1 = x; if (y < y0) y0 = y; if (y > y1) y1 = y;
        const l = x > 0, r = x < W - 1;
        if (y > 0) { const u = i - W; if (l && mask[u - 1] && !lab[u - 1]) { lab[u - 1] = id; q[qt++] = u - 1; } if (mask[u] && !lab[u]) { lab[u] = id; q[qt++] = u; } if (r && mask[u + 1] && !lab[u + 1]) { lab[u + 1] = id; q[qt++] = u + 1; } }
        if (l && mask[i - 1] && !lab[i - 1]) { lab[i - 1] = id; q[qt++] = i - 1; } if (r && mask[i + 1] && !lab[i + 1]) { lab[i + 1] = id; q[qt++] = i + 1; }
        if (y < H - 1) { const d = i + W; if (l && mask[d - 1] && !lab[d - 1]) { lab[d - 1] = id; q[qt++] = d - 1; } if (mask[d] && !lab[d]) { lab[d] = id; q[qt++] = d; } if (r && mask[d + 1] && !lab[d + 1]) { lab[d + 1] = id; q[qt++] = d + 1; } }
      }
      comps.push({ id, x0, y0, x1: x1 + 1, y1: y1 + 1, area, into: -1 });
    }
    const minArea = Math.max(4, N * 0.0015), mainArea = N * minFrac;
    const live = comps.filter((c) => c.area >= minArea);
    // a small blob sitting inside a bigger one's box (a reflection island, a visor highlight) belongs to it; the ones outside (text, logo, arrows) are ignored
    const big = live.filter((c) => c.area >= mainArea), root = new Map(live.map((c) => [c.id, c.id])), rootOf = (id) => { let r = root.get(id); while (r !== undefined && root.get(r) !== r) r = root.get(r); return r; };
    for (const c of live) { if (c.area >= mainArea) continue; const host = big.find((b) => c.x0 >= b.x0 - 2 && c.x1 <= b.x1 + 2 && c.y0 >= b.y0 - 2 && c.y1 <= b.y1 + 2); if (host) root.set(c.id, host.id); }
    const groups = big.map((c) => ({ id: c.id, x0: c.x0, y0: c.y0, x1: c.x1, y1: c.y1, area: c.area }));
    // two big blobs whose boxes sit inside one another (a ring and its centre) are one object
    const gone = new Set();
    for (const a of groups) for (const b of groups) if (a !== b && !gone.has(a.id) && !gone.has(b.id) && b.x0 >= a.x0 - 2 && b.x1 <= a.x1 + 2 && b.y0 >= a.y0 - 2 && b.y1 <= a.y1 + 2) { root.set(b.id, a.id); a.area += b.area; gone.add(b.id); }
    const main = groups.filter((g) => !gone.has(g.id)); if (main.length < 2 || main.length > 12) return null;
    for (const g of main) for (const k of root.keys()) if (k !== g.id && rootOf(k) === g.id) { const c = comps[k - 1]; g.x0 = Math.min(g.x0, c.x0); g.y0 = Math.min(g.y0, c.y0); g.x1 = Math.max(g.x1, c.x1); g.y1 = Math.max(g.y1, c.y1); }
    const med = medianOf(main.map((g) => g.area)); if (main.some((g) => g.area < med * 0.35 || g.area > med * 2.8)) return null;
    // boxes must not sit on top of one another: views are side by side with background between them
    for (let i = 0; i < main.length; i++) for (let j = i + 1; j < main.length; j++) {
      const a = main[i], b = main[j], ix = Math.min(a.x1, b.x1) - Math.max(a.x0, b.x0), iy = Math.min(a.y1, b.y1) - Math.max(a.y0, b.y0);
      if (ix > 0 && iy > 0 && (ix * iy) / Math.min((a.x1 - a.x0) * (a.y1 - a.y0), (b.x1 - b.x0) * (b.y1 - b.y0)) > 0.3) return null;
    }
    // rows (blobs whose heights overlap), then left to right
    const sorted = main.slice().sort((a, b) => a.y0 + a.y1 - (b.y0 + b.y1)), rows = [];
    for (const g of sorted) {
      const row = rows.find((r) => Math.min(r.y1, g.y1) - Math.max(r.y0, g.y0) > 0.5 * Math.min(r.y1 - r.y0, g.y1 - g.y0));
      if (row) { row.items.push(g); row.y0 = Math.min(row.y0, g.y0); row.y1 = Math.max(row.y1, g.y1); } else rows.push({ y0: g.y0, y1: g.y1, items: [g] });
    }
    rows.sort((a, b) => a.y0 + a.y1 - (b.y0 + b.y1)); rows.forEach((r) => r.items.sort((a, b) => a.x0 - b.x0));
    const rootArr = new Int32Array(comps.length + 1); for (const k of root.keys()) rootArr[k] = rootOf(k);
    const pieces = [];
    for (const r of rows) for (const g of r.items) {
      const X0 = Math.max(0, g.x0 * f), Y0 = Math.max(0, g.y0 * f), X1 = Math.min(ow, g.x1 * f), Y1 = Math.min(oh, g.y1 * f), w = X1 - X0, h = Y1 - Y0, alpha = new Uint8Array(w * h); let area = 0;
      for (let y = 0; y < h; y++) { const sy = Math.min(H - 1, Math.floor((Y0 + y) / f)); for (let x = 0; x < w; x++) { const sx = Math.min(W - 1, Math.floor((X0 + x) / f)), l = lab[sy * W + sx]; if (l && rootArr[l] === g.id) { alpha[y * w + x] = 255; area++; } } }
      pieces.push({ x: X0, y: Y0, w, h, alpha, area });
    }
    return { bg: B.bg.map((v) => Math.round(v)), pieces, rows: rows.length, cols: Math.max(...rows.map((r) => r.items.length)) };
  }
  // ---- which view is which
  function pieceThumb(p, n = 40) { // coverage on an n×n grid over the piece's own box (so pieces of different sizes compare)
    const t = new Uint8Array(n * n);
    for (let y = 0; y < n; y++) for (let x = 0; x < n; x++) {
      const x0 = Math.floor((x * p.w) / n), x1 = Math.max(x0 + 1, Math.floor(((x + 1) * p.w) / n)), y0 = Math.floor((y * p.h) / n), y1 = Math.max(y0 + 1, Math.floor(((y + 1) * p.h) / n)); let s = 0, c = 0;
      for (let yy = y0; yy < y1 && yy < p.h; yy++) for (let xx = x0; xx < x1 && xx < p.w; xx++) { c++; if (p.alpha[yy * p.w + xx] > 127) s++; }
      t[y * n + x] = c && s * 2 >= c ? 1 : 0;
    }
    return t;
  }
  function thumbIoU(a, b, n, flip) { let i = 0, u = 0; for (let y = 0; y < n; y++) for (let x = 0; x < n; x++) { const A = a[y * n + x], Bv = flip ? b[y * n + n - 1 - x] : b[y * n + x]; if (A && Bv) i++; if (A || Bv) u++; } return u ? i / u : 0; }
  /** How left-right symmetric a silhouette is, 0..1 (1 = identical to its mirror). */
  function symmetryOf(p) { let i = 0, u = 0; for (let y = 0; y < p.h; y++) for (let x = 0; x < p.w; x++) { const A = p.alpha[y * p.w + x] > 127, Bv = p.alpha[y * p.w + p.w - 1 - x] > 127; if (A && Bv) i++; if (A || Bv) u++; } return u ? i / u : 0; }
  const SYM_HI = 0.88, SIDE_MAX = 0.82, SIDE_BAND = 0.025;
  function guessViews(pieces) {
    const n = pieces ? pieces.length : 0, out = []; if (!n) return out;
    const TN = 40, th = pieces.map((p) => pieceThumb(p, TN)), sym = pieces.map(symmetryOf), hs = pieces.map((p) => p.h).sort((a, b) => a - b), Hm = hs[hs.length >> 1];
    const match = (i, j) => Math.max(thumbIoU(th[i], th[j], TN, false), thumbIoU(th[i], th[j], TN, true));
    const hdiff = (i, j) => Math.abs(pieces[i].h / pieces[j].h - 1);
    const res = pieces.map(() => ({ view: "angle", confidence: 0.3 }));
    const planBig = pieces.map((p) => n >= 3 && Math.abs(p.h / Hm - 1) > 0.2); // a view of a very different height is a plan view (top/bottom)
    let symEl = [], plan = [];
    pieces.forEach((p, i) => { if (sym[i] >= SYM_HI) (planBig[i] ? plan : symEl).push(i); });
    // front/back = two symmetric silhouettes that are mirror images of each other at the same height; a symmetric piece that does not fit the pair is a top/bottom view
    let pair = null;
    if (symEl.length >= 2) {
      let bestScore = 0;
      for (let a = 0; a < symEl.length; a++) for (let b = a + 1; b < symEl.length; b++) { const i = symEl[a], j = symEl[b], m = match(i, j), hd = hdiff(i, j); if (m >= 0.85 && hd <= 0.06 && m - hd > bestScore) { bestScore = m - hd; pair = [i, j]; } }
    }
    if (pair) { const m = match(pair[0], pair[1]); res[pair[0]] = { view: "front", confidence: Math.min(0.95, sym[pair[0]]) }; res[pair[1]] = { view: "back", mirrorOf: pair[0], confidence: Math.min(0.9, m) }; symEl = symEl.filter((i) => !pair.includes(i)); }
    else if (symEl.length) { const f = symEl.shift(); res[f] = { view: "front", confidence: Math.min(0.95, sym[f]) }; }
    const ref = pair ? pair[0] : pieces.findIndex((p, i) => res[i].view === "front");
    // what is left over and symmetric: plan views when their height does not match the front's, else we are not sure
    for (const i of symEl) { if (ref >= 0 && hdiff(i, ref) > 0.05) plan.push(i); else res[i] = { view: "angle", confidence: 0.3 }; }
    plan.sort((a, b) => a - b).forEach((i, k) => { res[i] = { view: k === 0 ? "top" : "bottom", confidence: Math.min(0.9, 0.5 + 4 * Math.abs(ref >= 0 ? pieces[i].h / pieces[ref].h - 1 : 0.1)) * (k ? 0.85 : 1) }; });
    // straight side views: the least symmetric silhouettes (3/4 views sit between a side and a front)
    const asym = pieces.map((p, i) => i).filter((i) => sym[i] < SYM_HI && !planBig[i]), lo = asym.length ? Math.min(...asym.map((i) => sym[i])) : 1;
    const sides = asym.filter((i) => sym[i] <= lo + SIDE_BAND && sym[i] <= SIDE_MAX);
    if (sides.length) {
      const s = sides[0], others = asym.filter((i) => !sides.includes(i)), gap = others.length ? Math.min(...others.map((i) => sym[i])) - sym[s] : 0.1;
      const conf = Math.min(0.9, 0.5 + 2 * (SIDE_MAX - sym[s]) + Math.min(gap, 0.1));
      res[s] = { view: "right", confidence: conf };
      if (sides.length > 1) { const o = sides[1], m = thumbIoU(th[s], th[o], TN, true); res[o] = m >= 0.8 ? { view: "left", mirrorOf: s, confidence: Math.min(0.9, m) } : { view: "left", confidence: 0.4 }; }
      for (const o of sides.slice(2)) res[o] = { view: "angle", confidence: 0.3 };
    }
    pieces.forEach((p, i) => { res[i].symmetry = Math.round(sym[i] * 1000) / 1000; });
    res.hull = hullViews(pieces, res);
    return res;
  }
  /** The best set of straight-on pieces for silhouette carving: { front, side, top } (piece indexes or null). Fewer views beat a wrong one. */
  function hullViews(pieces, guesses) {
    const g = guesses || guessViews(pieces), best = (names) => { let k = null; g.forEach((v, i) => { if (names.includes(v.view) && v.confidence >= 0.5 && (k === null || v.confidence > g[k].confidence)) k = i; }); return k; };
    let front = best(["front"]); if (front === null) front = best(["back"]);
    let side = best(["right", "left"]), top = best(["top", "bottom"]);
    const P = pieces;
    // a side view must be as tall as the front (same object, same scale), the top as wide as the front; else drop it rather than carve wrongly
    if (front !== null && side !== null && Math.abs(P[side].h / P[front].h - 1) > 0.15) side = null;
    if (front !== null && top !== null && Math.abs(P[top].w / P[front].w - 1) > 0.25) top = null;
    if (side !== null && top !== null && Math.abs(P[top].h / P[side].w - 1) > 0.3) top = null;
    if (front === null) { side = null; top = null; }
    return { front, side, top };
  }

  const api = { finishOf, dropLayer, dropMaps, dropPictures, hasPictures, copyPictures, OPS, AXES, findParts, sameName, stampNew, sxText, sxCheck, SHAPE_VERSION, ROUND_VERSION, validateOp, validateOps, normalizeOp, normalizeOps, applyOp, applyOps, describe, sizeLine, systemPrompt, parseReply, resolveTarget, modelBox, partBox, bboxOf, parseOBJ, toOBJ, toSTL, parseSTL, weld, visualHull, hullField, fitSection, taubin, simplify, splitSheet, guessViews, hullViews, maskBox, marchingCubes, makeHistory, newPart, cloneModel, hexToRgb, rgbToHex, colorOf, boxGeom, cylinderGeom, sphereGeom, round, registerOp, EXTRA_CHECK, TARGETED, eachVertex, anchorPoint, clonePart };
  if (typeof module !== "undefined" && module.exports) module.exports = api;
  root.SyokMesh3DCore = api;
})(typeof window !== "undefined" ? window : globalThis);
