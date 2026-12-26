/*
 * Syok AI — 🧊 3D Studio "AI helper tools (agents)" (app/mesh3d-agenttools.js).
 * Written for this studio, MIT. Clean-room: the tool shape (name, description, JSON Schema, call) follows the public Model
 * Context Protocol / WebMCP ideas; no third-party code.
 *
 * What it is: the studio's own editing operations (and a few read-only tools) offered to an AI helper that lives in the same
 * page, as a list of tools with JSON Schemas. window.SyokMesh3DAgent.tools() lists them, call(name, args) runs one.
 *
 * The list is DERIVED, never hand-written, so it cannot drift: every operation in SyokMesh3DCore.OPS (the registry that
 * C.registerOp fills) that is not marked INTERNAL becomes a tool "op_<name>" whose schema comes from the op's `args` spec.
 * Only the read tools (scene_summary, measure_part, check_print, list_tools) and export_model are written by hand.
 *
 * Safety rules (each one has a test):
 *  - the arguments are checked against the schema before anything runs; an unknown tool or an unknown argument is refused;
 *  - a "change" tool goes through the SAME path as the buttons (SyokMesh3DPro._run = ctx.run → hist.apply), so one Ctrl+Z undoes
 *    it, and a refusal ("Before" view, a check that fails) comes back as ok:false with the studio's own reason;
 *  - an "export" tool never downloads: it returns the bytes as base64 with the size and the SHA-256, the caller decides;
 *  - no tool uses the network, credits, the AI / Tripo features, local storage or the studio's settings (a test reads this file);
 *  - an answer is capped at 2 MB, a call has a time limit, and only one call runs at a time.
 * Honest limits: a time limit cannot stop work that is already running inside the page (it stops WAITING; a slow change that
 * already happened is reported as done with a warning, never as failed); the menu items of other tools open dialogs, which an
 * agent cannot drive, so they are listed (list_tools → ui_only) but are not tools.
 */
(function (root) {
  "use strict";
  const DEFAULTS = { timeoutMs: 20000, maxB64: 2 * 1024 * 1024, maxArgsChars: 200000, maxTris: 300000 };
  const HALVES = ["top", "bottom", "left", "right", "front", "back"];
  const FORMATS = ["stl", "obj", "ply", "3mf", "glb"];
  const MIME = { stl: "model/stl", obj: "text/plain", ply: "text/plain", "3mf": "model/3mf", glb: "model/gltf-binary" };
  const INTERNAL = /^\s*INTERNAL|not for AI use|never write it/i;

  // ---------------------------------------------------------------- small pure helpers
  const K = [0x428a2f98, 0x71374491, 0xb5c0fbcf, 0xe9b5dba5, 0x3956c25b, 0x59f111f1, 0x923f82a4, 0xab1c5ed5, 0xd807aa98, 0x12835b01, 0x243185be, 0x550c7dc3, 0x72be5d74, 0x80deb1fe, 0x9bdc06a7, 0xc19bf174, 0xe49b69c1, 0xefbe4786, 0x0fc19dc6, 0x240ca1cc, 0x2de92c6f, 0x4a7484aa, 0x5cb0a9dc, 0x76f988da, 0x983e5152, 0xa831c66d, 0xb00327c8, 0xbf597fc7, 0xc6e00bf3, 0xd5a79147, 0x06ca6351, 0x14292967, 0x27b70a85, 0x2e1b2138, 0x4d2c6dfc, 0x53380d13, 0x650a7354, 0x766a0abb, 0x81c2c92e, 0x92722c85, 0xa2bfe8a1, 0xa81a664b, 0xc24b8b70, 0xc76c51a3, 0xd192e819, 0xd6990624, 0xf40e3585, 0x106aa070, 0x19a4c116, 0x1e376c08, 0x2748774c, 0x34b0bcb5, 0x391c0cb3, 0x4ed8aa4a, 0x5b9cca4f, 0x682e6ff3, 0x748f82ee, 0x78a5636f, 0x84c87814, 0x8cc70208, 0x90befffa, 0xa4506ceb, 0xbef9a3f7, 0xc67178f2];
  /** SHA-256 of a Uint8Array as lower-case hex (pure code: works without a secure page, and the same in Node). */
  /** The fewest bytes a file of this model can have, from its counts (STL: exact; text formats: the shortest line there is per point and triangle; GLB: its triangle list). */
  function leastBytes(format, model) {
    let t = 0, v = 0; for (const p of model.parts) { t += p.idx ? p.idx.length / 3 : p.pos.length / 9; v += p.pos.length / 3; }
    const per = { stl: [50, 0, 84], obj: [8, 8, 0], ply: [8, 12, 0], "3mf": [33, 26, 0], glb: [6, 0, 0] }[format] || [0, 0, 0];
    return per[0] * t + per[1] * v + per[2];
  }
  function sha256(bytes) {
    const n = bytes.length, total = (((n + 9 + 63) >> 6) << 6), buf = new Uint8Array(total); buf.set(bytes); buf[n] = 0x80;
    const dv = new DataView(buf.buffer); dv.setUint32(total - 8, Math.floor((n * 8) / 4294967296), false); dv.setUint32(total - 4, (n * 8) >>> 0, false);
    const H = [0x6a09e667, 0xbb67ae85, 0x3c6ef372, 0xa54ff53a, 0x510e527f, 0x9b05688c, 0x1f83d9ab, 0x5be0cd19], w = new Uint32Array(64);
    for (let o = 0; o < total; o += 64) {
      for (let i = 0; i < 16; i++) w[i] = dv.getUint32(o + i * 4, false);
      for (let i = 16; i < 64; i++) { const a = w[i - 15], b = w[i - 2], s0 = ((a >>> 7) | (a << 25)) ^ ((a >>> 18) | (a << 14)) ^ (a >>> 3), s1 = ((b >>> 17) | (b << 15)) ^ ((b >>> 19) | (b << 13)) ^ (b >>> 10); w[i] = (w[i - 16] + s0 + w[i - 7] + s1) >>> 0; }
      let [a, b, c, d, e, f, g, h] = H;
      for (let i = 0; i < 64; i++) {
        const S1 = ((e >>> 6) | (e << 26)) ^ ((e >>> 11) | (e << 21)) ^ ((e >>> 25) | (e << 7)), ch = (e & f) ^ (~e & g), t1 = (h + S1 + ch + K[i] + w[i]) >>> 0;
        const S0 = ((a >>> 2) | (a << 30)) ^ ((a >>> 13) | (a << 19)) ^ ((a >>> 22) | (a << 10)), mj = (a & b) ^ (a & c) ^ (b & c), t2 = (S0 + mj) >>> 0;
        h = g; g = f; f = e; e = (d + t1) >>> 0; d = c; c = b; b = a; a = (t1 + t2) >>> 0;
      }
      H[0] = (H[0] + a) >>> 0; H[1] = (H[1] + b) >>> 0; H[2] = (H[2] + c) >>> 0; H[3] = (H[3] + d) >>> 0; H[4] = (H[4] + e) >>> 0; H[5] = (H[5] + f) >>> 0; H[6] = (H[6] + g) >>> 0; H[7] = (H[7] + h) >>> 0;
    }
    return H.map((v) => v.toString(16).padStart(8, "0")).join("");
  }
  function toBase64(bytes) {
    if (typeof Buffer !== "undefined") return Buffer.from(bytes.buffer, bytes.byteOffset, bytes.length).toString("base64");
    let s = ""; for (let i = 0; i < bytes.length; i += 0x8000) s += String.fromCharCode.apply(null, bytes.subarray(i, i + 0x8000)); return btoa(s);
  }
  function toBytes(v) {
    if (typeof v === "string") return new TextEncoder().encode(v);
    if (v instanceof ArrayBuffer) return new Uint8Array(v);
    if (ArrayBuffer.isView(v)) return new Uint8Array(v.buffer, v.byteOffset, v.byteLength);
    throw new Error("The exporter gave back something that is not bytes.");
  }
  const clone = (v) => JSON.parse(JSON.stringify(v));
  const isPlain = (v) => v !== null && typeof v === "object" && !Array.isArray(v) && (Object.getPrototypeOf(v) === Object.prototype || Object.getPrototypeOf(v) === null);
  const r2 = (v) => Math.round(v * 100) / 100;
  const hex = (c) => "#" + c.map((v) => Math.round(Math.min(1, Math.max(0, v)) * 255).toString(16).padStart(2, "0")).join("");

  // ---------------------------------------------------------------- a small JSON-Schema checker (the subset the tools use)
  /** Is `v` plain JSON (no NaN, Infinity, functions, undefined, odd objects, deep nesting)? → error text or null. */
  function plainJson(v, path, depth) {
    const label = path || "the arguments";
    if (depth > 8) return `"${label}" is nested too deeply`;
    if (v === null || typeof v === "string" || typeof v === "boolean") return null;
    if (typeof v === "number") return Number.isFinite(v) ? null : `"${label}" must be a finite number`;
    if (Array.isArray(v)) { if (v.length > 5000) return `"${label}" has too many items`; for (let i = 0; i < v.length; i++) { const e = plainJson(v[i], `${path}[${i}]`, depth + 1); if (e) return e; } return null; }
    if (isPlain(v)) { for (const k of Object.keys(v)) { const e = plainJson(v[k], path ? `${path}.${k}` : k, depth + 1); if (e) return e; } return null; }
    return `"${label}" is not plain data (numbers, text, true/false, lists and objects only)`;
  }
  const typeWord = (v) => (v === null ? "nothing" : Array.isArray(v) ? "a list" : typeof v === "string" ? "text" : typeof v === "number" ? "a number" : typeof v === "boolean" ? "true/false" : "an object");
  /** Check `v` against `schema`; returns a plain-English problem or null. `path` names the argument in messages. */
  function check(schema, v, path) {
    const name = path || "arguments";
    if (schema.enum && !schema.enum.includes(v)) return `"${name}" must be one of ${schema.enum.join(", ")}`;
    switch (schema.type) {
      case "object": {
        if (!isPlain(v)) return `"${name}" must be an object (got ${typeWord(v)})`;
        if (schema.additionalProperties === true) return null; // free-form object: plain data was already checked
        const props = schema.properties || {};
        for (const k of Object.keys(v)) if (!Object.prototype.hasOwnProperty.call(props, k)) return `unknown argument "${path ? path + "." + k : k}" (allowed: ${Object.keys(props).join(", ") || "none"})`;
        for (const k of schema.required || []) if (v[k] === undefined || v[k] === null) return `"${path ? path + "." + k : k}" is required`;
        for (const k of Object.keys(v)) { if (v[k] === undefined) continue; const e = check(props[k], v[k], path ? path + "." + k : k); if (e) return e; }
        return null;
      }
      case "array": {
        if (!Array.isArray(v)) return `"${name}" must be a list (got ${typeWord(v)})`;
        if (schema.minItems !== undefined && v.length < schema.minItems) return `"${name}" needs at least ${schema.minItems} items`;
        if (schema.maxItems !== undefined && v.length > schema.maxItems) return `"${name}" has too many items (at most ${schema.maxItems})`;
        if (schema.items) for (let i = 0; i < v.length; i++) { const e = check(schema.items, v[i], `${name}[${i}]`); if (e) return e; }
        return null;
      }
      case "string": if (typeof v !== "string") return `"${name}" must be text (got ${typeWord(v)})`; if (schema.maxLength !== undefined && v.length > schema.maxLength) return `"${name}" is too long (at most ${schema.maxLength} characters)`; return null;
      case "number": if (typeof v !== "number" || !Number.isFinite(v)) return `"${name}" must be a number (got ${typeWord(v)})`; if (schema.minimum !== undefined && v < schema.minimum) return `"${name}" must be at least ${schema.minimum}`; if (schema.maximum !== undefined && v > schema.maximum) return `"${name}" must be at most ${schema.maximum}`; return null;
      case "boolean": return typeof v === "boolean" ? null : `"${name}" must be true or false (got ${typeWord(v)})`;
      default: return null; // (a schema with no type, e.g. a free-form value)
    }
  }

  // ---------------------------------------------------------------- the tools
  const AXIS = { type: "string", enum: ["x", "y", "z"] };
  const TARGET = {
    type: "object", additionalProperties: false,
    description: "Which part (and which piece of it) to change. Leave out to use every part.",
    properties: {
      part: { type: "string", description: "Part name as shown by scene_summary, or \"all\".", maxLength: 200 },
      half: { type: "string", enum: HALVES, description: "Only this half of the part." },
      region: { type: "object", additionalProperties: false, description: "Only this slice of the part along an axis (fractions 0..1 of its size, or millimetres with unit \"mm\").", properties: { axis: AXIS, from: { type: "number" }, to: { type: "number" }, unit: { type: "string", enum: ["mm"] }, mm: { type: "boolean" } } },
    },
  };
  function kindSchema(kind) {
    switch (kind) {
      case "number": return { type: "number" };
      case "string": return { type: "string", maxLength: 20000 };
      case "boolean": return { type: "boolean" };
      case "axis": return { type: "string", enum: ["x", "y", "z"] };
      case "array": return { type: "array", maxItems: 1000 };
      case "object": return { type: "object", additionalProperties: true }; // free-form data (e.g. joint angles); the operation checks its own contents
      default: return null;
    }
  }
  /** One tool per operation in the studio's registry. → { tools: [{ name, description, inputSchema, risk, kind, op }], skipped: [{ name, reason }] } */
  function opTools(C) {
    const tools = [], skipped = [];
    for (const name of Object.keys(C.OPS)) {
      const spec = C.OPS[name];
      if (!spec || typeof spec.doc !== "string" || !spec.args) { skipped.push({ name, reason: "has no description or argument list" }); continue; }
      if (INTERNAL.test(spec.doc)) { skipped.push({ name, reason: "internal step written by a studio dialog, not for agents" }); continue; }
      const properties = {}, required = []; let bad = null;
      for (const [k, kindRaw] of Object.entries(spec.args)) {
        const base = String(kindRaw).replace("!", ""), s = kindSchema(base);
        if (!s) { bad = `argument "${k}" has the kind "${base}", which this tool list does not know`; break; }
        properties[k] = s; if (String(kindRaw).endsWith("!")) required.push(k);
      }
      if (bad) { skipped.push({ name, reason: bad }); continue; }
      const targeted = C.TARGETED && C.TARGETED.has(name);
      if (targeted) properties.target = clone(TARGET);
      const inputSchema = { type: "object", additionalProperties: false, properties }; if (required.length) inputSchema.required = required;
      tools.push({ name: "op_" + name, description: spec.doc.replace(/\s+/g, " ").trim().slice(0, 1500) + (targeted ? " Use `target` to pick the part (default: every part)." : "") + " Changes the model as one undo step.", inputSchema, risk: "change", kind: "op", op: name });
    }
    return { tools, skipped };
  }

  const NONE = { type: "object", additionalProperties: false, properties: {} };
  function handTools() {
    return [
      { name: "list_tools", description: "List every tool with its risk (read, change or export), the studio menu items that agents cannot drive, and the limits.", inputSchema: clone(NONE), risk: "read", kind: "list" },
      { name: "scene_summary", description: "Summary of the open model: every part with its size in mm, triangle count, colour and whether it is a closed solid, plus the model's overall size and how many undo steps exist.", inputSchema: clone(NONE), risk: "read", kind: "scene" },
      { name: "measure_part", description: "Measure one part: size, bounding box, centre, volume, surface area, triangles and whether it is a closed solid. All lengths in mm.", inputSchema: { type: "object", additionalProperties: false, required: ["part"], properties: { part: { type: "string", maxLength: 200, description: "Part name as shown by scene_summary." } } }, risk: "read", kind: "measure" },
      { name: "check_print", description: "Run the studio's print check (holes, inside-out faces, thin walls, parts that overlap or float, bed size). Reads the model only.", inputSchema: { type: "object", additionalProperties: false, properties: { bed: { type: "array", minItems: 3, maxItems: 3, items: { type: "number", minimum: 1, maximum: 10000 }, description: "Print bed size [x, y, z] in mm (default 220, 250, 220)." }, minWall: { type: "number", minimum: 0.05, maximum: 20, description: "Thinnest wall allowed, in mm (default 0.8)." } } }, risk: "read", kind: "check" },
      { name: "export_model", description: "Export the model and RETURN the file as base64 with its size and SHA-256. Nothing is downloaded or saved by the studio; you decide what to do with the bytes. Refused when the file would be over 2 MB as base64.", inputSchema: { type: "object", additionalProperties: false, required: ["format"], properties: { format: { type: "string", enum: FORMATS, description: "stl (binary, mm), obj, ply, 3mf or glb." } } }, risk: "export", kind: "export" },
    ];
  }

  // ---------------------------------------------------------------- the agent
  /**
   * createAgent({ C, host, extItems, limits, extraTools }): the whole behaviour, with the studio reached only through `host`:
   *   host.hasModel(), host.model(), host.history() → { groups, ops, redo }, host.selected(), host.engineLoading(),
   *   host.runOps(ops, say) → Promise<{ ok, reason?, note? }>, host.printCheck(model, opts), host.partStats(part),
   *   host.exportBytes(format, model) → Promise<Uint8Array|ArrayBuffer|string>.
   * `extraTools` ([{ name, description, inputSchema, risk, run(args) }]) exists for tests only; the page never passes any.
   */
  function createAgent(deps) {
    const C = deps.C, host = deps.host, lim = { ...DEFAULTS };
    const ext = () => (typeof deps.extItems === "function" ? deps.extItems() : deps.extItems || []);
    for (const k of Object.keys(DEFAULTS)) if (deps.limits && typeof deps.limits[k] === "number" && deps.limits[k] > 0) lim[k] = Math.min(DEFAULTS[k], deps.limits[k]);
    let busy = false;
    function registry() {
      const o = opTools(C), all = [...handTools(), ...o.tools];
      for (const x of deps.extraTools || []) all.push({ ...x, kind: "extra" });
      const map = new Map(); for (const t of all) map.set(t.name, t);
      return { all, map, skipped: o.skipped };
    }
    const pub = (t) => ({ name: t.name, description: t.description, inputSchema: clone(t.inputSchema), risk: t.risk });
    const tools = () => registry().all.map(pub);
    const fail = (tool, code, error, extra) => ({ ok: false, tool, error, code, ...(extra || {}) });
    const noModel = (tool) => fail(tool, "no_model", "No model is open. Open a 3D file or start a New project first.");

    const handlers = {
      list: async () => { const r = registry(); return { tools: r.all.map((t) => ({ name: t.name, risk: t.risk, description: t.description.slice(0, 160) })), skipped: r.skipped, ui_only: ext().map((i) => ({ id: i.id, menu: i.menu, label: i.label, note: "opens a dialog; agents cannot drive it" })), limits: { ...lim } }; },
      scene: async () => {
        if (!host.hasModel()) return { hasModel: false, parts: [] };
        const m = host.model(), box = C.modelBox(m), h = host.history();
        let left = lim.maxTris, skipped = 0; // the triangle limit is for the whole answer, not for each part
        const parts = m.parts.map((p) => { const tris = p.idx ? p.idx.length / 3 : p.pos.length / 9, big = tris > left; if (big) skipped++; else left -= tris; const s = big ? null : host.partStats(p), b = C.partBox(p); return { name: p.name, triangles: tris, vertices: p.pos.length / 3, size_mm: b ? b.size.map(r2) : null, color: hex(p.color), closed: s ? s.closed : null, volume_mm3: s ? r2(s.volume_mm3) : null }; });
        return { hasModel: true, parts, totalTriangles: parts.reduce((n, p) => n + p.triangles, 0), size_mm: box ? box.size.map(r2) : null, undoSteps: h.groups, redoSteps: h.redo, selected: host.selected(), note: skipped ? `Volume and closed-solid check were skipped for ${skipped} part${skipped === 1 ? "" : "s"}: one answer measures at most ${lim.maxTris} triangles. Use measure_part for a single part.` : undefined };
      },
      measure: async (a) => {
        if (!host.hasModel()) return noModel("measure_part");
        const m = host.model(), q = a.part.toLowerCase().trim(), exact = m.parts.filter((p) => p.name.toLowerCase() === q), hit = exact.length ? exact : C.findParts(m, a.part);
        if (!hit.length || q === "all" || q === "model" || q === "*") return fail("measure_part", "no_such_part", `No part called "${a.part}". Parts: ${m.parts.map((p) => p.name).join(", ") || "(none)"}.`);
        if (hit.length > 1) return fail("measure_part", "ambiguous", `"${a.part}" matches ${hit.length} parts (${hit.map((p) => p.name).join(", ")}). Use the exact name.`);
        const p = hit[0], b = C.partBox(p), tris = p.idx ? p.idx.length / 3 : p.pos.length / 9, big = tris > lim.maxTris, s = big ? null : host.partStats(p);
        return { name: p.name, triangles: tris, size_mm: b.size.map(r2), min_mm: b.min.map(r2), max_mm: b.max.map(r2), center_mm: b.center.map(r2), volume_mm3: s ? r2(s.volume_mm3) : null, area_mm2: s ? r2(s.area_mm2) : null, closed: s ? s.closed : null, note: big ? `Over ${lim.maxTris} triangles: volume, area and closed-solid check were skipped.` : undefined };
      },
      check: async (a) => {
        if (!host.hasModel()) return noModel("check_print");
        const m = host.model(), tris = m.parts.reduce((n, p) => n + (p.idx ? p.idx.length / 3 : p.pos.length / 9), 0);
        if (tris > lim.maxTris) return fail("check_print", "too_big", `The model has ${tris} triangles; the agent print check is limited to ${lim.maxTris}. Use Print check in the studio, or reduce the triangles first.`);
        const o = {}; if (a.bed) o.bed = a.bed; if (a.minWall) o.minWall = a.minWall;
        const r = host.printCheck(m, o), wall = (w) => (w ? { min: w.min, low: w.low, median: w.median } : null);
        return { printable: r.ok, errors: r.errors, warnings: r.warnings, issues: (r.issues || []).map((i) => ({ level: i.level, text: i.text, part: i.part })), parts: (r.parts || []).map((p) => ({ name: p.name, triangles: p.triangles, volume_mm3: p.volume_mm3, closed: p.closed, wall: wall(p.wall) })), contacts: (r.contacts || []).length, size_mm: r.size };
      },
      export: async (a) => {
        if (!host.hasModel()) return noModel("export_model");
        const b64 = (n) => Math.ceil(n / 3) * 4, tip = "Nothing was sent. Reduce the model first (op_* tools or Tools ▸ Reduce triangles) or export from the studio's File menu.";
        const least = leastBytes(a.format, host.model()); // known from the counts alone, so a file that cannot fit is never built
        if (b64(least) > lim.maxB64) return fail("export_model", "too_big", `The ${a.format} file would be at least ${least} bytes (${b64(least)} as base64), over the ${lim.maxB64} limit for one answer. It was not made. ${tip}`, { bytesAtLeast: least });
        const bytes = toBytes(await host.exportBytes(a.format, host.model())), size = bytes.length;
        if (b64(size) > lim.maxB64) return fail("export_model", "too_big", `The ${a.format} file is ${size} bytes (${b64(size)} as base64), over the ${lim.maxB64} limit for one answer. ${tip}`, { bytes: size });
        const digest = sha256(bytes);
        return { format: a.format, filename: "model." + a.format, mime: MIME[a.format], bytes: size, sha256: digest, base64: toBase64(bytes), note: "Nothing was downloaded or saved by the studio. You decide what to do with these bytes." };
      },
    };

    async function change(t, args) {
      if (!host.hasModel()) return noModel(t.name);
      if (host.engineLoading()) return fail(t.name, "engine_loading", "The cutting engine is still loading in the studio. Try again in a few seconds.");
      const before = host.history(), op = { op: t.op, ...args }, say = `An AI helper used ${t.op}.`;
      const r = await host.runOps([op], say);
      if (!r || !r.ok) return fail(t.name, "refused", (r && r.reason) || "The studio refused the change (no reason was given).");
      const after = host.history();
      if (after.groups !== before.groups + 1 || after.ops !== before.ops + 1) return fail(t.name, "not_applied", "The studio did not record the change as one undo step, so it was not counted as done. Check the model with scene_summary.");
      return { applied: true, op: t.op, undoSteps: after.groups, note: r.note || undefined };
    }

    async function exec(t, args) {
      if (t.kind === "op") return change(t, args);
      if (t.kind === "extra") return t.run(args);
      return handlers[t.kind](args);
    }

    /** call(name, args) → Promise<{ ok: true, tool, result } | { ok: false, tool, error, code }>. Never rejects. */
    function call(name, args) {
      try { return callInner(name, args); } catch (e) { let tool = "?"; try { tool = String(name).slice(0, 80); } catch (e2) { /* unprintable name */ } return Promise.resolve(fail(tool, "bad_args", "The call could not be read: " + String((e && e.message) || e).slice(0, 200))); }
    }
    function callInner(name, args) {
      const tool = typeof name === "string" ? name : String(name);
      if (busy) return Promise.resolve(fail(tool, "busy", "Another agent call is still running. Wait for it to finish, then call again."));
      const reg = registry(), t = typeof name === "string" ? reg.map.get(name) : undefined;
      if (!t) return Promise.resolve(fail(tool, "unknown_tool", `Unknown tool "${String(name).slice(0, 80)}". Call list_tools to see what is available.`));
      let a = args === undefined || args === null ? {} : args;
      if (!isPlain(a)) return Promise.resolve(fail(tool, "bad_args", `The arguments must be an object (got ${typeWord(a)}).`));
      const pj = plainJson(a, "", 0); if (pj) return Promise.resolve(fail(tool, "bad_args", pj));
      let json; try { json = JSON.stringify(a); } catch (e) { return Promise.resolve(fail(tool, "bad_args", "The arguments could not be read as plain data.")); }
      if (json.length > lim.maxArgsChars) return Promise.resolve(fail(tool, "bad_args", `The arguments are too large (over ${lim.maxArgsChars} characters).`));
      a = JSON.parse(json);
      const bad = check(t.inputSchema, a, ""); if (bad) return Promise.resolve(fail(tool, "bad_args", bad));
      busy = true;
      const started = Date.now();
      let settled = false, timer;
      const work = (async () => exec(t, a))().then((v) => v, (e) => ({ __err: e }));
      work.then(() => { settled = true; busy = false; });
      const timeout = new Promise((res) => { timer = setTimeout(() => res({ __timeout: true }), lim.timeoutMs); });
      return Promise.race([work, timeout]).then((v) => {
        clearTimeout(timer);
        const late = Date.now() - started > lim.timeoutMs;
        if (v && v.__timeout) return fail(tool, "timeout", `The call took longer than ${lim.timeoutMs / 1000} s, so its answer was dropped. The studio may still be busy; wait before calling again.`);
        if (v && v.__err) return fail(tool, "error", String((v.__err && v.__err.message) || v.__err).slice(0, 500));
        if (v && v.ok === false && v.code) return v; // a refusal built by a tool
        if (late && t.risk !== "change") return fail(tool, "timeout", `The call took longer than ${lim.timeoutMs / 1000} s, so its answer was dropped.`);
        const out = { ok: true, tool, result: v };
        if (late) out.warning = `This took longer than the ${lim.timeoutMs / 1000} s limit. The change was made; check it with scene_summary.`;
        let size = 0; try { size = JSON.stringify(out).length; } catch (e) { return fail(tool, "error", "The answer could not be written as plain data."); }
        if (size > lim.maxB64 + 4096) return fail(tool, "too_big", `The answer is ${size} characters, over the ${lim.maxB64} limit. Ask for less.`);
        return out;
      });
    }
    return { tools, call, skipped: () => registry().skipped, limits: lim, isBusy: () => busy };
  }

  // ---------------------------------------------------------------- the document (checked against tools() by the test)
  const BEGIN = "<!-- tools:begin (generated by SyokMesh3DAgent.docMarkdown; do not edit by hand) -->", END = "<!-- tools:end -->";
  function docMarkdown(tools) {
    const cell = (s) => String(s).replace(/\s+/g, " ").replace(/\|/g, "\\|").trim();
    const args = (t) => { const p = t.inputSchema.properties || {}, req = t.inputSchema.required || []; const l = Object.keys(p).map((k) => k + (req.includes(k) ? "*" : "")); return l.length ? l.join(", ") : "none"; };
    const rows = tools.map((t) => `| \`${t.name}\` | ${t.risk} | ${cell(t.description).slice(0, 160)} | ${args(t)} |`);
    return [BEGIN, "", "| Tool | Risk | What it does | Arguments (* = required) |", "| --- | --- | --- | --- |", ...rows, "", `${tools.length} tools: ${tools.filter((t) => t.risk === "read").length} read, ${tools.filter((t) => t.risk === "change").length} change, ${tools.filter((t) => t.risk === "export").length} export.`, "", END].join("\n");
  }

  const api = { createAgent, opTools, handTools, check, plainJson, sha256, leastBytes, toBase64, docMarkdown, DEFAULTS, HALVES, FORMATS, TARGET, BEGIN, END };
  if (typeof module !== "undefined" && module.exports) module.exports = api;

  // ---------------------------------------------------------------- the browser part: the real studio, the panel, WebMCP
  if (typeof window !== "undefined" && typeof document !== "undefined" && root.SyokMesh3DExt && root.SyokMesh3DCore) {
    const C = root.SyokMesh3DCore;
    const M = () => root.SyokMesh3D, Pro = () => root.SyokMesh3DPro, S = () => { const m = M(); return m && m.api ? m.api().S : null; };
    const host = {
      hasModel: () => { const s = S(); return !!(s && s.hist); },
      model: () => S().hist.model,
      history: () => { const h = S().hist; return { groups: h.groupCount(), ops: h.ops.length, redo: h.undone.length }; },
      selected: () => S().selected || null,
      engineLoading: () => !!Pro() && Pro().engineState === "loading",
      runOps: async (ops, say) => {
        const a = M().api(), P = Pro();
        if (!P || typeof P._run !== "function") return { ok: false, reason: "The studio screen is not ready yet." };
        a.setNote("", ""); // the studio writes the reason for a refusal into the message bar: read it from there
        const ok = P._run(ops, say);
        const note = String(a.S.note || "");
        return ok ? { ok: true, note: note.replace(/^✓\s*/, "") } : { ok: false, reason: note.trim() || "The studio refused the change." };
      },
      printCheck: (m, o) => Pro().printCheck(m, o),
      partStats: (p) => Pro().partStats(p),
      exportBytes: async (fmt, model) => {
        if (fmt === "stl") return C.toSTL(model);
        if (fmt === "obj") return C.toOBJ(model);
        if (fmt === "ply") return Pro().toPLY(model);
        if (fmt === "3mf") return Pro().to3MF(model);
        if (fmt === "glb") return Pro().glb(M().api(), model);
        throw new Error("Unknown format.");
      },
    };
    const agent = createAgent({ C, host, extItems: () => root.SyokMesh3DExt.items });
    let allowChange = false; // in memory only, off at every page load
    const registered = new Set();

    // WebMCP (navigator.modelContext), feature-detected. Read tools are always shared; change and export tools only while the box is ticked.
    function exposed() { return agent.tools().filter((t) => t.risk === "read" || allowChange); }
    function toWebMcp(t) {
      return {
        name: t.name, description: t.description, inputSchema: t.inputSchema, annotations: { readOnlyHint: t.risk === "read", destructiveHint: t.risk === "change" },
        execute: async (args) => {
          if (t.risk !== "read" && !allowChange) { const r = { ok: false, tool: t.name, code: "not_allowed", error: "The user has not allowed AI helpers to change or export the model (Tools ▸ AI helper tools)." }; return { content: [{ type: "text", text: JSON.stringify(r) }], isError: true }; }
          const r = await agent.call(t.name, args); return { content: [{ type: "text", text: JSON.stringify(r) }], isError: !r.ok };
        },
      };
    }
    function syncModelContext() {
      const mc = typeof navigator !== "undefined" ? navigator.modelContext : null; if (!mc) return { available: false, count: 0 };
      const want = exposed(), names = new Set(want.map((t) => t.name));
      try {
        if (typeof mc.registerTool === "function") {
          for (const n of [...registered]) if (!names.has(n)) { if (typeof mc.unregisterTool === "function") mc.unregisterTool(n); registered.delete(n); }
          for (const t of want) if (!registered.has(t.name)) { mc.registerTool(toWebMcp(t)); registered.add(t.name); }
        } else if (typeof mc.provideContext === "function") { mc.provideContext({ tools: want.map(toWebMcp) }); registered.clear(); for (const n of names) registered.add(n); }
        else return { available: false, count: 0 };
      } catch (e) { return { available: true, count: registered.size, error: String(e && e.message || e) }; }
      return { available: true, count: names.size };
    }

    // ---- the panel and the banner (UI text 13px, heading 15px)
    const css = "font:13px/1.45 system-ui,sans-serif;color:#E5E1F5;";
    const el = (tag, style, text) => { const e = document.createElement(tag); if (style) e.style.cssText = style; if (text !== undefined) e.textContent = text; return e; };
    function banner() {
      let b = document.getElementById("agentBanner");
      if (!allowChange) { if (b) b.remove(); return; }
      if (b) return;
      b = el("div", css + "position:fixed;top:0;left:50%;transform:translateX(-50%);z-index:10001;background:#7a2e0e;border:1px solid #f59e0b;border-top:0;border-radius:0 0 8px 8px;padding:4px 12px;display:flex;gap:10px;align-items:center;"); b.id = "agentBanner"; b.setAttribute("role", "status");
      b.appendChild(el("span", "font:inherit;", "⚠ AI helpers may change or export this model. Ctrl+Z undoes each change."));
      const off = el("button", "font:inherit;padding:1px 8px;border-radius:6px;border:1px solid #f59e0b;background:#14101F;color:#fff;cursor:pointer;", "Turn off"); off.type = "button"; off.id = "agentBannerOff";
      off.addEventListener("click", () => setAllow(false)); b.appendChild(off); document.body.appendChild(b);
    }
    let refreshPanel = null;
    function setAllow(v) { allowChange = !!v; syncModelContext(); banner(); if (refreshPanel) refreshPanel(); }
    function openPanel() {
      if (document.getElementById("agentDlg")) return;
      const back = el("div", "position:fixed;inset:0;z-index:10000;background:rgba(7,5,14,.72);display:flex;align-items:center;justify-content:center;"); back.id = "agentDlg";
      const box = el("div", css + "background:#07050E;border:1px solid #2b2446;border-radius:12px;padding:14px 16px;width:min(560px,96vw);max-height:92vh;overflow:auto;box-shadow:0 12px 40px rgba(0,0,0,.6);"); box.setAttribute("role", "dialog"); box.setAttribute("aria-label", "AI helper tools");
      box.appendChild(el("div", "font-size:15px;font-weight:600;margin-bottom:3px;", "🤖 AI helper tools (agents)"));
      box.appendChild(el("div", "color:#a79fc7;margin-bottom:8px;", "Lets an AI helper that runs in this browser (through WebMCP) look at your model (names, sizes, print check) and, only if you allow it, change it or take a copy of the whole file. Every change is one undo step. Nothing is downloaded, uploaded or paid for, and your keys and settings are never shared."));
      const row = el("label", css + "display:flex;gap:8px;align-items:flex-start;margin:8px 0;font-weight:600;"); const cb = el("input", "font:inherit;margin:2px 0 0;"); cb.type = "checkbox"; cb.id = "agentAllow"; row.appendChild(cb); row.appendChild(el("span", "font:inherit;", "Allow AI helpers to change or export the model")); box.appendChild(row);
      box.appendChild(el("div", "color:#a79fc7;margin:-4px 0 8px 24px;", "Off by default and forgotten when you reload the page. While it is on, a banner stays at the top of the screen."));
      const status = el("div", "margin:6px 0;padding:8px 10px;border:1px solid #2b2446;border-radius:8px;background:#0E0A1C;"); status.id = "agentStatus"; status.setAttribute("aria-live", "polite"); box.appendChild(status);
      const list = el("details", "margin:6px 0;"); list.appendChild(el("summary", "cursor:pointer;font-weight:600;", "The tools")); const listBody = el("div", "color:#c9c2e3;margin-top:4px;font:inherit;"); listBody.id = "agentList"; list.appendChild(listBody); box.appendChild(list);
      const btns = el("div", "display:flex;justify-content:flex-end;margin-top:8px;"); const close = el("button", "padding:4px 12px;border-radius:7px;border:1px solid #3a3358;font:inherit;cursor:pointer;color:#fff;background:#14101F;", "Close"); close.type = "button"; close.id = "agentClose"; btns.appendChild(close); box.appendChild(btns);
      back.appendChild(box); document.body.appendChild(back);
      refreshPanel = () => {
        cb.checked = allowChange; const mc = typeof navigator !== "undefined" && navigator.modelContext, ts = agent.tools(), n = (r) => ts.filter((t) => t.risk === r).length;
        status.textContent = mc ? `WebMCP found in this browser. Sharing ${exposed().length} tools: ${allowChange ? "read, change and export" : "read-only"}.` : "This browser has no WebMCP (navigator.modelContext), so nothing is shared with outside AI helpers. Scripts on this page can still use window.SyokMesh3DAgent.";
        listBody.textContent = `${n("read")} read tools, ${n("change")} change tools, ${n("export")} export tool. ` + ts.map((t) => t.name + " (" + t.risk + ")").join(", ");
      };
      cb.addEventListener("change", () => setAllow(cb.checked));
      const shut = () => { document.removeEventListener("keydown", onKey, true); refreshPanel = null; back.remove(); }, onKey = (e) => { if (e.key === "Escape") { e.stopPropagation(); shut(); } };
      document.addEventListener("keydown", onKey, true); close.addEventListener("click", shut); back.addEventListener("mousedown", (e) => { if (e.target === back) shut(); });
      refreshPanel();
    }
    root.SyokMesh3DExt.add({ id: "agent-tools", menu: "Tools", label: "🤖 AI helper tools (agents)…", run: openPanel });

    // The public handle. Only a getter for the switch: the panel's checkbox is the one way to turn it on.
    root.SyokMesh3DAgent = {
      tools: () => agent.tools(), call: (name, args) => agent.call(name, args), allowChange: () => allowChange,
      skipped: () => agent.skipped(), docMarkdown: () => docMarkdown(agent.tools()),
      webmcp: () => ({ registered: [...registered].sort() }),
      _limits: (o) => { for (const k of Object.keys(DEFAULTS)) if (o && typeof o[k] === "number" && o[k] > 0) agent.limits[k] = Math.min(DEFAULTS[k], o[k]); return { ...agent.limits }; }, // can only tighten
    };
    syncModelContext();
  }
})(typeof window !== "undefined" ? window : globalThis);
