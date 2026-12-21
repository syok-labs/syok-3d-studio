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
    const spec = OPS[op.op]; if (!spec) return `unknown op "${op.op}" (use: ${Object.keys(OPS).join(", ")})`;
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
      case "color": { const c = colorOf(op.hex); if (t.pick) splitRegion(m, t, (p) => { p.color = c; }); else for (const p of t.parts) { p.color = c; delete p.map; delete p.uv; } break; }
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
      const sub = (tris, name) => { const map = new Map(); const pos = []; const nidx = new Uint32Array(tris.length); tris.forEach((v, i) => { let j = map.get(v); if (j === undefined) { j = map.size; map.set(v, j); pos.push(p.pos[v * 3], p.pos[v * 3 + 1], p.pos[v * 3 + 2]); } nidx[i] = j; }); return { ...p, name, pos: new Float32Array(pos), idx: nidx, color: [...p.color] }; };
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
  function schemaText() { return Object.entries(OPS).map(([k, s]) => `- ${k}${TARGETED.has(k) ? " [target]" : ""}: ${s.doc} Args: ${Object.entries(s.args).map(([a, t]) => a + (t.endsWith("!") ? " (required)" : "")).join(", ") || "none"}`).join("\n"); }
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
  function visualHull(views, size, res = 96) {
    const sx = size.x, sy = size.y, sz = size.z; const mx = Math.max(sx, sy, sz);
    const nx = Math.max(4, Math.round((res * sx) / mx)), ny = Math.max(4, Math.round((res * sy) / mx)), nz = Math.max(4, Math.round((res * sz) / mx));
    const occ = new Uint8Array(nx * ny * nz).fill(1);
    for (const v of views) {
      const spec = VIEW_AXES[v.view]; if (!spec) continue;
      if (v.x1 === undefined) { const mb = maskBox(v.alpha, v.w, v.h); if (!mb) continue; v.x0 = mb.x0; v.y0 = mb.y0; v.x1 = mb.x1; v.y1 = mb.y1; }
      const [ha, va, hs, vs] = spec, HA = AX[ha], VA = AX[va];
      for (let z = 0; z < nz; z++) for (let y = 0; y < ny; y++) for (let x = 0; x < nx; x++) {
        const i = x + nx * (y + ny * z); if (!occ[i]) continue;
        const c = [(x + 0.5) / nx, (y + 0.5) / ny, (z + 0.5) / nz]; // 0..1 in the box
        let u = c[HA], w = c[VA]; if (hs < 0) u = 1 - u; if (vs < 0) w = 1 - w;
        // the photo shows the object filling its own bounding box: the box's extent in the photo = the object's silhouette box (precomputed)
        const px = Math.min(v.w - 1, Math.floor(v.x0 + u * (v.x1 - v.x0))), py = Math.min(v.h - 1, Math.floor(v.y0 + (1 - w) * (v.y1 - v.y0)));
        if (v.alpha[py * v.w + px] <= 127) occ[i] = 0;
      }
    }
    const { pos, idx } = marchingCubes(occ, nx, ny, nz);
    for (let i = 0; i < pos.length; i += 3) { pos[i] = (pos[i] / nx) * sx - sx / 2; pos[i + 1] = (pos[i + 1] / ny) * sy; pos[i + 2] = (pos[i + 2] / nz) * sz - sz / 2; }
    return { parts: [newPart("model", pos, idx, [0.8, 0.8, 0.82])] };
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

  const api = { OPS, AXES, findParts, sameName, stampNew, sxText, sxCheck, SHAPE_VERSION, ROUND_VERSION, validateOp, validateOps, normalizeOp, normalizeOps, applyOp, applyOps, describe, sizeLine, systemPrompt, parseReply, resolveTarget, modelBox, partBox, bboxOf, parseOBJ, toOBJ, toSTL, parseSTL, weld, visualHull, maskBox, marchingCubes, makeHistory, newPart, cloneModel, hexToRgb, rgbToHex, colorOf, boxGeom, cylinderGeom, sphereGeom, round, registerOp, EXTRA_CHECK, TARGETED, eachVertex, anchorPoint, clonePart };
  if (typeof module !== "undefined" && module.exports) module.exports = api;
  root.SyokMesh3DCore = api;
})(typeof window !== "undefined" ? window : globalThis);
