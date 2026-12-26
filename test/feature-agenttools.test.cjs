// 🧊 3D Studio "AI helper tools (agents)" (app/mesh3d-agenttools.js, docs/agent-tools.md).
// Part 1 (plain Node, the real core and Pro core, a small stand-in for the studio screen): the tool list is DERIVED from the registry (a fake op
//   added in the test appears; an INTERNAL one and one with an unknown argument kind do not), every bad call is refused in plain words before
//   anything runs, a change is exactly one undo step that undoes and redoes to the same bytes, refusals come back as ok:false, exports return the
//   right SHA-256 (checked against Node's own crypto), the size cap, the time limit and one-call-at-a-time, and source hygiene.
// Part 2 (Chromium, the real Pro screen): the same through the real studio: Ctrl+Z, the "Before" refusal, the panel and checkbox, a stand-in for
//   navigator.modelContext (WebMCP) that gets read tools only until the box is ticked, no network / storage read / download, text sizes, no errors.
// The doc docs/agent-tools.md holds a generated table of every tool; this test compares it with the real list from the page.
//   Rewrite it after a registry change with:  M3_UPDATE_DOCS=1 node test/feature-agenttools.test.cjs
// Run: node test/feature-agenttools.test.cjs   (M3_ROOT=<folder holding app/> tests another copy; M3_ALL=1 lists every failure; REQUIRE_BROWSER=1 makes a missing browser a failure)
const assert = require("assert"), fs = require("fs"), path = require("path"), http = require("http"), crypto = require("crypto");
const root = process.env.M3_ROOT ? path.resolve(process.env.M3_ROOT) : path.join(__dirname, "..");
const APP = path.join(root, "app"), DOC = path.join(root, "docs", "agent-tools.md");
const C = require(path.join(APP, "mesh3d-core.js")); globalThis.SyokMesh3DCore = C;
const Pro = require(path.join(APP, "mesh3d-pro-core.js"));
const AT = require(path.join(APP, "mesh3d-agenttools.js"));
let n = 0; const failed = [];
const t = async (name, fn) => { try { await fn(); n++; console.log(" ✓", name); } catch (e) { console.error(" ✗", name); if (!process.env.M3_ALL) throw e; console.error("   ", e && e.message ? e.message : e); failed.push(name); } };
const near = (a, b, tol, msg) => assert.ok(Math.abs(a - b) <= tol, `${msg || ""} expected ${b} ±${tol}, got ${a}`);
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const sha = (buf) => crypto.createHash("sha256").update(buf).digest("hex");

// ---------------------------------------------------------------- a stand-in for the studio screen (Node part only)
const cube = (name, s, y0) => { const g = C.boxGeom(s, s, s); for (let i = 1; i < g.pos.length; i += 3) g.pos[i] += s / 2 + (y0 || 0); return C.newPart(name, g.pos, g.idx); };
function mkHost(parts, o = {}) {
  const S = { hist: C.makeHistory({ parts: parts.map(C.clonePart) }), selected: null }, log = { runs: 0, exports: 0 };
  const host = {
    S, log,
    hasModel: () => !!S.hist, model: () => S.hist.model, selected: () => S.selected, engineLoading: () => !!o.loading,
    history: () => ({ groups: S.hist.groupCount(), ops: S.hist.ops.length, redo: S.hist.undone.length }),
    runOps: async (ops, say) => { // the same order of checks as the studio's ctx.run: refuse, validate, apply as one step
      log.runs++; if (o.refuse) return { ok: false, reason: o.refuse };
      if (o.slowMs) { const e = Date.now() + o.slowMs; while (Date.now() < e); }
      const errs = C.validateOps(ops, S.hist.model); if (errs.length) return { ok: false, reason: "Could not do that: " + errs[0].replace(/^#\d+: /, "") };
      S.hist.apply(C.stampNew(ops)); return { ok: true, note: say };
    },
    printCheck: (m, op) => Pro.printCheck(m, op), partStats: (p) => Pro.partStats(p),
    exportBytes: async (f, m) => { log.exports++; if (f === "stl") return C.toSTL(m); if (f === "obj") return C.toOBJ(m); if (f === "ply") return Pro.toPLY(m); if (f === "3mf") return Pro.to3MF(m); return new Uint8Array([0x67, 0x6c, 0x54, 0x46, 2, 0, 0, 0]); },
  };
  return host;
}
const mk = (parts, o, extra) => { const host = mkHost(parts || [cube("box", 20)], o), agent = AT.createAgent({ C, host, extItems: [{ id: "demo-dialog", menu: "Tools", label: "Demo…" }], ...(extra || {}) }); return { host, agent, S: host.S }; };
const posOf = (m) => m.parts.map((p) => Buffer.from(p.pos.buffer, p.pos.byteOffset, p.pos.byteLength).toString("hex")).join("|");

(async () => {
  // ------------------------------------------------------------------ the list is derived from the registry
  const internalRe = /^\s*INTERNAL|not for AI use|never write it/i;
  await t("tools() has exactly {name, description, inputSchema, risk} per tool, risk is read, change or export, schemas are objects that refuse extra arguments", () => {
    const { agent } = mk(), list = agent.tools(); assert.ok(list.length > 20);
    for (const x of list) { assert.deepStrictEqual(Object.keys(x).sort(), ["description", "inputSchema", "name", "risk"], x.name); assert.ok(/^[a-z0-9_]+$/.test(x.name)); assert.ok(["read", "change", "export"].includes(x.risk)); assert.ok(x.description.length > 10); assert.strictEqual(x.inputSchema.type, "object"); assert.strictEqual(x.inputSchema.additionalProperties, false); }
    assert.strictEqual(new Set(list.map((x) => x.name)).size, list.length, "names are unique");
  });
  await t("every non-INTERNAL op in C.OPS is a tool named op_<name> with the registry's arguments, kinds and required list; INTERNAL ones are not tools; nothing else is a change tool", () => {
    const { agent } = mk(), by = new Map(agent.tools().map((x) => [x.name, x])), want = Object.keys(C.OPS).filter((k) => !internalRe.test(C.OPS[k].doc));
    assert.ok(want.length >= 25, "the registry has the studio's operations: " + want.length);
    assert.deepStrictEqual(agent.tools().filter((x) => x.risk === "change").map((x) => x.name).sort(), want.map((k) => "op_" + k).sort());
    for (const k of want) {
      const x = by.get("op_" + k), spec = C.OPS[k], props = Object.keys(x.inputSchema.properties).filter((p) => p !== "target").sort(); assert.deepStrictEqual(props, Object.keys(spec.args).sort(), k);
      assert.deepStrictEqual((x.inputSchema.required || []).slice().sort(), Object.entries(spec.args).filter(([, v]) => v.endsWith("!")).map(([a]) => a).sort(), k + " required");
      for (const [a, kind] of Object.entries(spec.args)) { const s = x.inputSchema.properties[a], b = kind.replace("!", ""); assert.strictEqual(s.type, b === "axis" ? "string" : b, k + "." + a); if (b === "axis") assert.deepStrictEqual(s.enum, ["x", "y", "z"]); }
      assert.strictEqual(!!x.inputSchema.properties.target, C.TARGETED.has(k), k + " has a target only when the op is targeted"); assert.ok(x.description.startsWith(spec.doc.replace(/\s+/g, " ").trim().slice(0, 60)), k + " description starts with the op's own doc");
    }
    const hidden = Object.keys(C.OPS).filter((k) => internalRe.test(C.OPS[k].doc)); for (const k of hidden) assert.ok(!by.has("op_" + k), k + " is internal");
  });
  await t("a fake op registered in the test appears (with its schema); an INTERNAL one and one with an unknown argument kind do not, and list_tools says why", async () => {
    const { agent } = mk(); const before = agent.tools().length;
    C.registerOp("zz_fake", { doc: "Fake test operation: spin the target by `turns`.", args: { turns: "number!", axis: "axis", label: "string", fast: "boolean" } }, (m) => m, true);
    C.registerOp("zz_inner", { doc: "INTERNAL (written by a dialog, not for AI use): carries data.", args: { blob: "string!" } }, (m) => m, true);
    C.registerOp("zz_odd", { doc: "Odd one.", args: { widget: "mystery!" } }, (m) => m, false);
    try {
      const list = agent.tools(), f = list.find((x) => x.name === "op_zz_fake"); assert.ok(f && list.length === before + 1);
      assert.deepStrictEqual(f.inputSchema.required, ["turns"]); assert.deepStrictEqual(Object.keys(f.inputSchema.properties).sort(), ["axis", "fast", "label", "target", "turns"]); assert.strictEqual(f.risk, "change"); assert.ok(!list.some((x) => /zz_inner|zz_odd/.test(x.name)));
      const lt = (await agent.call("list_tools")).result; assert.ok(lt.tools.some((x) => x.name === "op_zz_fake")); assert.ok(lt.skipped.some((s) => s.name === "zz_inner" && /internal/.test(s.reason)) && lt.skipped.some((s) => s.name === "zz_odd" && /mystery/.test(s.reason)), JSON.stringify(lt.skipped));
      assert.deepStrictEqual(lt.ui_only, [{ id: "demo-dialog", menu: "Tools", label: "Demo…", note: "opens a dialog; agents cannot drive it" }], "menu items are listed, never turned into tools");
    } finally { for (const k of ["zz_fake", "zz_inner", "zz_odd"]) { delete C.OPS[k]; C.TARGETED.delete(k); } }
    assert.strictEqual(agent.tools().length, before, "the fake op is gone again");
  });
  await t("the hand-written tools: list_tools, scene_summary, measure_part, check_print are read; export_model is export; nothing else is hand-written", () => {
    const hand = AT.handTools(); assert.deepStrictEqual(hand.map((x) => x.name + ":" + x.risk).sort(), ["check_print:read", "export_model:export", "list_tools:read", "measure_part:read", "scene_summary:read"]);
    assert.deepStrictEqual(AT.handTools()[0].inputSchema, AT.handTools()[0].inputSchema); const { agent } = mk(); const a = agent.tools(), b = agent.tools(); a[0].inputSchema.properties.zzz = 1; assert.ok(!b[0].inputSchema.properties.zzz && !agent.tools()[0].inputSchema.properties.zzz, "tools() hands out copies: changing one cannot change the list");
  });
  await t("the target schema's six halves are exactly the ones the core knows (each gives a region; a made-up one gives none)", () => {
    const m = { parts: [cube("box", 20)] }; for (const h of AT.HALVES) assert.ok(C.resolveTarget(m, { part: "box", half: h }).pick, h + " is a real half"); assert.ok(!C.resolveTarget(m, { part: "box", half: "middle" }).pick); assert.deepStrictEqual(AT.TARGET.properties.half.enum, AT.HALVES);
  });

  // ------------------------------------------------------------------ arguments are checked first, in plain words, and nothing runs
  await t("bad calls are refused before anything runs, each with a plain message (unknown tool, unknown argument, missing, wrong type, NaN, Infinity, wrong choice, bad target, not an object, functions, nesting, size)", async () => {
    const { agent, host, S } = mk(), base = posOf(S.hist.model);
    const bad = async (name, args, re) => { const r = await agent.call(name, args); assert.strictEqual(r.ok, false, name + " " + String(typeof args === "object" ? Object.keys(args || {}) : args)); assert.ok(re.test(r.error), name + " → " + r.error); assert.ok(r.code && r.tool === (typeof name === "string" ? name : String(name))); return r; };
    await bad("nope", {}, /Unknown tool "nope".*list_tools/); await bad(undefined, {}, /Unknown tool/); await bad("__proto__", {}, /Unknown tool/); await bad("constructor", {}, /Unknown tool/); await bad("toString", {}, /Unknown tool/);
    await bad("op_move", { x: 1, bogus: 2 }, /unknown argument "bogus" \(allowed: x, y, z, target\)/); await bad("op_move", { x: "5" }, /"x" must be a number \(got text\)/); await bad("op_move", { x: NaN }, /"x" must be a finite number/); await bad("op_move", { x: Infinity }, /finite number/);
    await bad("op_resize", { axis: "y" }, /"mm" is required/); await bad("op_resize", { mm: null, axis: "y" }, /"mm" is required/); await bad("op_resize", { mm: 5, axis: "w" }, /"axis" must be one of x, y, z/); await bad("op_color", { hex: 5 }, /"hex" must be text/); await bad("op_color", {}, /"hex" is required/);
    await bad("op_mirror", { axis: "x", uniform: 1, target: { part: "box" } }, /unknown argument "uniform"/); await bad("op_scale", { factor: true }, /"factor" must be a number \(got true\/false\)/); await bad("op_material", { metal: [1] }, /"metal" must be a number \(got a list\)/);
    await bad("op_move", { x: 1, target: "box" }, /"target" must be an object \(got text\)/); await bad("op_move", { x: 1, target: { part: 5 } }, /"target.part" must be text/); await bad("op_move", { x: 1, target: { half: "middle" } }, /"target.half" must be one of top, bottom, left, right, front, back/); await bad("op_move", { x: 1, target: { part: "box", extra: 1 } }, /unknown argument "target.extra"/); await bad("op_move", { x: 1, target: { region: { axis: "q" } } }, /"target.region.axis" must be one of/);
    await bad("op_move", [1, 2], /arguments must be an object \(got a list\)/); await bad("op_move", "x=1", /must be an object \(got text\)/); await bad("op_move", 5, /must be an object/); await bad("op_move", { x: () => 1 }, /not plain data/); await bad("op_move", { x: 1n }, /not plain data/); await bad("op_move", new Date(), /must be an object/); await bad("op_move", Object.create({ x: 1 }), /must be an object/);
    let deep = { v: 1 }; for (let i = 0; i < 12; i++) deep = { v: deep }; await bad("op_move", deep, /nested too deeply/); await bad("op_color", { hex: "a".repeat(30000) }, /too long|too large/); await bad("op_move", { x: 1, y: "z".repeat(300000) }, /too large/);
    await bad("scene_summary", { verbose: true }, /unknown argument "verbose" \(allowed: none\)/); await bad("measure_part", {}, /"part" is required/); await bad("check_print", { bed: [1, 2] }, /at least 3 items/); await bad("check_print", { bed: [1, 2, "x"] }, /"bed\[2\]" must be a number/); await bad("check_print", { minWall: 0 }, /"minWall" must be at least 0.05/); await bad("check_print", { bed: [0, 1, 1] }, /"bed\[0\]" must be at least 1/); await bad("export_model", { format: "step" }, /"format" must be one of stl, obj, ply, 3mf, glb/); await bad("export_model", {}, /"format" is required/);
    const hostile = JSON.parse('{"__proto__":{"polluted":1},"x":1}'); await bad("op_move", hostile, /unknown argument "__proto__"/); assert.ok(!({}).polluted, "no prototype pollution");
    assert.strictEqual(host.log.runs, 0, "the studio was never asked to run anything"); assert.strictEqual(host.log.exports, 0); assert.strictEqual(posOf(S.hist.model), base); assert.strictEqual(S.hist.groupCount(), 0);
    for (const ok of [undefined, null, {}]) { const r = await agent.call("scene_summary", ok); assert.strictEqual(r.ok, true, "no arguments are fine for a tool that takes none"); }
  });

  // ------------------------------------------------------------------ a change is one undo step; a refusal is ok:false with the reason
  await t("a change tool makes exactly one history entry, the model moves by the amount asked (measured independently), and undo/redo give back identical bytes", async () => {
    const { agent, S, host } = mk(), before = posOf(S.hist.model), b0 = C.modelBox(S.hist.model);
    const r = await agent.call("op_move", { y: 7.5, x: -2, target: { part: "box" } }); assert.strictEqual(r.ok, true, JSON.stringify(r)); assert.strictEqual(r.result.applied, true); assert.strictEqual(r.result.op, "move"); assert.strictEqual(r.result.undoSteps, 1);
    assert.strictEqual(S.hist.ops.length, 1); assert.strictEqual(S.hist.groupCount(), 1); assert.deepStrictEqual(S.hist.ops[0], { op: "move", y: 7.5, x: -2, target: { part: "box" } }); assert.strictEqual(host.log.runs, 1);
    const b1 = C.modelBox(S.hist.model); near(b1.min[1] - b0.min[1], 7.5, 1e-4); near(b1.min[0] - b0.min[0], -2, 1e-4); near(b1.size[0], b0.size[0], 1e-4);
    const after = posOf(S.hist.model); S.hist.undo(); assert.strictEqual(posOf(S.hist.model), before, "ONE undo reverts it exactly"); assert.strictEqual(S.hist.groupCount(), 0); S.hist.redo(); assert.strictEqual(posOf(S.hist.model), after, "redo gives the same bytes");
    const direct = C.makeHistory({ parts: [cube("box", 20)] }); direct.apply([{ op: "move", y: 7.5, x: -2, target: { part: "box" } }]); assert.strictEqual(posOf(direct.model), after, "the same result as applying the op straight through the history (the path the buttons use)");
  });
  await t("several change tools in a row: one entry each, in order; add_shape adds the part, rename, colour and delete work; each Ctrl+Z step takes back exactly one", async () => {
    const { agent, S } = mk([]), steps = [["op_add_shape", { shape: "box", x: 10, y: 5, z: 10, name: "a" }], ["op_color", { hex: "#ff0000" }], ["op_rename_part", { name: "red box" }], ["op_scale", { factor: 2 }]];
    const snaps = [posOf(S.hist.model)]; for (const [nm, a] of steps) { const r = await agent.call(nm, a); assert.strictEqual(r.ok, true, nm + " " + JSON.stringify(r)); snaps.push(posOf(S.hist.model)); assert.strictEqual(S.hist.groupCount(), snaps.length - 1); }
    assert.strictEqual(S.hist.model.parts[0].name, "red box"); assert.deepStrictEqual(S.hist.model.parts[0].color.map((v) => Math.round(v * 255)), [255, 0, 0]);
    for (let i = steps.length - 1; i >= 0; i--) { S.hist.undo(); assert.strictEqual(posOf(S.hist.model), snaps[i], "after undo " + (steps.length - i)); }
  });
  await t("a refusal comes back as ok:false with the real reason and changes nothing: bad number, no such part, the studio refusing (e.g. the Before view)", async () => {
    let c = mk(), r = await c.agent.call("op_resize", { axis: "y", mm: -5 }); assert.deepStrictEqual([r.ok, r.code], [false, "refused"]); assert.ok(/resize\.mm must be greater than 0/.test(r.error), r.error); assert.strictEqual(c.S.hist.groupCount(), 0);
    r = await c.agent.call("op_move", { x: 1, target: { part: "ghost" } }); assert.strictEqual(r.ok, false); assert.ok(/No part called "ghost"\. Parts: box/.test(r.error), r.error); assert.strictEqual(c.S.hist.ops.length, 0);
    r = await c.agent.call("op_color", { hex: "not a colour" }); assert.ok(/unknown colour/.test(r.error), r.error);
    const reason = "That was not done — the view was showing the model from before the AI change. It is back on After now; press it again."; c = mk([cube("box", 20)], { refuse: reason }); r = await c.agent.call("op_move", { x: 1 }); assert.deepStrictEqual([r.ok, r.error, r.code], [false, reason, "refused"]); assert.strictEqual(c.S.hist.ops.length, 0, "nothing changed");
    c = mk([cube("box", 20)], { loading: true }); r = await c.agent.call("op_move", { x: 1 }); assert.deepStrictEqual([r.ok, r.code], [false, "engine_loading"]); assert.strictEqual((await c.agent.call("scene_summary")).ok, true, "reading still works");
    c = mk(); c.S.hist = null; r = await c.agent.call("op_move", { x: 1 }); assert.deepStrictEqual([r.ok, r.code], [false, "no_model"]); assert.ok(/Open a 3D file or start a New project/.test(r.error));
  });
  await t("if the studio says yes but did not record exactly one undo step, the call is NOT reported as done", async () => {
    const c = mk(); c.host.runOps = async () => ({ ok: true }); const r = await c.agent.call("op_move", { x: 1 }); assert.deepStrictEqual([r.ok, r.code], [false, "not_applied"]);
  });

  // ------------------------------------------------------------------ the read tools (independent measurements)
  await t("scene_summary and measure_part give the right sizes, triangle counts and volume (20 mm cube: 8,000 mm³, 12 triangles); a bad part name is refused with the list of parts", async () => {
    const c = mk([cube("box", 20), cube("small", 10, 30)]); let r = (await c.agent.call("scene_summary")).result;
    assert.strictEqual(r.hasModel, true); assert.deepStrictEqual(r.parts.map((p) => p.name), ["box", "small"]); assert.deepStrictEqual(r.parts[0].size_mm, [20, 20, 20]); assert.strictEqual(r.parts[0].triangles, 12); assert.strictEqual(r.parts[0].closed, true); near(r.parts[0].volume_mm3, 8000, 0.01); assert.deepStrictEqual(r.size_mm, [20, 40, 20]); assert.strictEqual(r.totalTriangles, 24); assert.strictEqual(r.undoSteps, 0); assert.ok(/^#[0-9a-f]{6}$/.test(r.parts[0].color));
    await c.agent.call("op_move", { x: 3 }); assert.strictEqual((await c.agent.call("scene_summary")).result.undoSteps, 1);
    r = (await c.agent.call("measure_part", { part: "small" })).result; assert.deepStrictEqual(r.size_mm, [10, 10, 10]); assert.deepStrictEqual(r.min_mm, [-2, 30, -5]); near(r.volume_mm3, 1000, 0.01); near(r.area_mm2, 600, 0.01); assert.strictEqual(r.closed, true); assert.deepStrictEqual(r.center_mm, [3, 35, 0]);
    const e = await c.agent.call("measure_part", { part: "ghost" }); assert.ok(!e.ok && /No part called "ghost"\. Parts: box, small\./.test(e.error)); assert.ok(/No part called/.test((await c.agent.call("measure_part", { part: "all" })).error), "\"all\" is not one part");
    const two = mk([cube("gear 1", 10), cube("gear 12", 10)]); assert.ok((await two.agent.call("measure_part", { part: "gear 1" })).ok, "an exact name wins"); const am = mk([cube("left arm", 10), cube("left leg", 10)]); assert.ok(/matches 2 parts/.test((await am.agent.call("measure_part", { part: "left" })).error));
    const none = mk(); none.S.hist = null; assert.deepStrictEqual((await none.agent.call("scene_summary")).result, { hasModel: false, parts: [] });
  });
  await t("check_print returns the studio's own print check (an open part is reported open, a thin plate is flagged), and is refused for a model over the triangle limit", async () => {
    const open = cube("holey", 20); open.idx = open.idx.slice(0, open.idx.length - 3); let c = mk([open]), r = (await c.agent.call("check_print")).result; assert.strictEqual(r.printable, false); assert.ok(r.errors >= 1 && r.issues.some((i) => i.level === "error" && i.part === "holey"), JSON.stringify(r.issues)); assert.strictEqual(r.parts[0].closed, false);
    c = mk(); r = (await c.agent.call("check_print", { bed: [10, 10, 10] })).result; assert.ok(r.issues.some((i) => /Too big for a 10 × 10 × 10 mm print bed/.test(i.text)), JSON.stringify(r.issues)); assert.deepStrictEqual(r.size_mm.map((v) => Math.round(v)), [20, 20, 20]);
    c = mk([cube("box", 20)], {}, { limits: { maxTris: 6 } }); const big = await c.agent.call("check_print"); assert.ok(!big.ok && big.code === "too_big" && /12 triangles/.test(big.error), JSON.stringify(big));
    assert.strictEqual((await c.agent.call("scene_summary")).result.parts[0].closed, null, "a part over the limit skips the slow checks and says null, not a guess");
  });

  // ------------------------------------------------------------------ export: bytes, size, sha256; no download; size cap
  await t("SHA-256: the module's own code equals Node's crypto for lengths around the block edges and 200 kB of random bytes", () => {
    for (const len of [0, 1, 3, 54, 55, 56, 57, 63, 64, 65, 119, 120, 128, 1000, 65536, 200000]) { const b = crypto.randomBytes(len); assert.strictEqual(AT.sha256(new Uint8Array(b)), sha(b), "length " + len); }
    assert.strictEqual(AT.sha256(new TextEncoder().encode("abc")), "ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad");
  });
  await t("export_model returns the bytes as base64 with size and the right sha256 for stl, obj, ply, 3mf, glb; the bytes equal the studio's own exporter; the studio's download code is never involved", async () => {
    const c = mk([cube("box", 20), cube("small", 10, 30)]), m = c.S.hist.model, want = { stl: Buffer.from(C.toSTL(m)), obj: Buffer.from(C.toOBJ(m)), ply: Buffer.from(Pro.toPLY(m)), "3mf": Buffer.from(Pro.to3MF(m)) };
    for (const f of AT.FORMATS) { const r = await c.agent.call("export_model", { format: f }); assert.strictEqual(r.ok, true, f + JSON.stringify(r).slice(0, 200)); const x = r.result, bytes = Buffer.from(x.base64, "base64"); assert.strictEqual(x.bytes, bytes.length); assert.strictEqual(x.sha256, sha(bytes), f + " sha256"); assert.strictEqual(x.format, f); assert.ok(/^model\.[a-z0-9]+$/.test(x.filename) && x.mime && /Nothing was downloaded/.test(x.note)); if (want[f]) assert.ok(bytes.equals(want[f]), f + " equals the studio exporter's bytes"); }
    assert.strictEqual(Buffer.from((await c.agent.call("export_model", { format: "stl" })).result.base64, "base64").readUInt32LE(80), 24, "the STL holds 24 triangles"); assert.strictEqual(c.S.hist.ops.length, 0, "an export changes nothing");
  });
  await t("scene_summary measures at most maxTris triangles in ONE answer, over all parts together; the rest are listed without volume and the note says how many", async () => {
    const c = mk([cube("a", 20), cube("b", 20), cube("c", 20)], {}, { limits: { maxTris: 25 } }), r = (await c.agent.call("scene_summary")).result; assert.deepStrictEqual(r.parts.map((p) => p.volume_mm3 === null), [false, false, true]); assert.strictEqual(r.totalTriangles, 36); assert.ok(/skipped for 1 part:/.test(r.note), r.note); assert.strictEqual((await mk([cube("a", 20)]).agent.call("scene_summary")).result.note, undefined);
  });
  await t("size cap: an export that cannot fit is refused from its counts and never made; one that turns out too big is refused with its size; neither gives bytes or a sha256; an answer over the limit is refused; limits can only be tightened, never raised", async () => {
    let c = mk([cube("box", 20)], {}, { limits: { maxB64: 400 } }), r = await c.agent.call("export_model", { format: "stl" }); const want = Buffer.from(C.toSTL(c.S.hist.model)); assert.deepStrictEqual([r.ok, r.code, r.bytesAtLeast, r.sha256, r.base64, c.host.log.exports], [false, "too_big", want.length, undefined, undefined, 0]); assert.ok(/over the 400 limit/.test(r.error) && /It was not made/.test(r.error));
    const obj = Buffer.from(C.toOBJ(c.S.hist.model)), least = AT.leastBytes("obj", c.S.hist.model); assert.ok(least < obj.length); c = mk([cube("box", 20)], {}, { limits: { maxB64: Math.ceil(least / 3) * 4 } }); r = await c.agent.call("export_model", { format: "obj" }); assert.deepStrictEqual([r.ok, r.code, r.bytes, r.sha256, r.base64, c.host.log.exports], [false, "too_big", obj.length, undefined, undefined, 1]);
    // the minimum is never more than the real size, so nothing that fits is refused by it: tiny whole-number coordinates are the worst case
    const g = C.boxGeom(2, 2, 2), dot = { parts: [C.newPart("a", g.pos, g.idx, [0, 0, 0])] }; for (const [f, b] of [["stl", C.toSTL(dot)], ["obj", C.toOBJ(dot)], ["ply", Pro.toPLY(dot)], ["3mf", Pro.to3MF(dot)]]) { const real = typeof b === "string" ? Buffer.byteLength(b) : b.byteLength; assert.ok(AT.leastBytes(f, dot) <= real, f + " " + AT.leastBytes(f, dot) + " vs " + real); }
    const huge = AT.createAgent({ C, host: mkHost([cube("b", 5)]), limits: { maxB64: 1e12, timeoutMs: 1e9, maxTris: 1e12 } }); assert.deepStrictEqual([huge.limits.maxB64, huge.limits.timeoutMs, huge.limits.maxTris], [2 * 1024 * 1024, 20000, 300000]);
    assert.strictEqual(AT.DEFAULTS.maxB64, 2 * 1024 * 1024); const ok = mk([cube("box", 20)], {}, { limits: { maxB64: 100000 } }); assert.ok((await ok.agent.call("export_model", { format: "stl" })).ok);
    const e = mk([cube("box", 20)], {}, { limits: { maxB64: 500 }, extraTools: [{ name: "big_answer", description: "test", inputSchema: { type: "object", additionalProperties: false, properties: {} }, risk: "read", run: async () => ({ s: "x".repeat(20000) }) }] }); const b = await e.agent.call("big_answer"); assert.deepStrictEqual([b.ok, b.code], [false, "too_big"]);
  });

  // ------------------------------------------------------------------ time limit and one call at a time
  await t("time limit: a call that never finishes is answered ok:false (timeout) after the limit and the next call is refused as busy until it really ends; a slow read is dropped; a slow CHANGE that happened is reported done, with a warning", async () => {
    let release; const never = new Promise((res) => { release = res; });
    const slow = { name: "hang", description: "test", inputSchema: { type: "object", additionalProperties: false, properties: {} }, risk: "read", run: () => never };
    const c = mk([cube("box", 20)], {}, { limits: { timeoutMs: 60 }, extraTools: [slow, { name: "busyloop", description: "test", inputSchema: { type: "object", additionalProperties: false, properties: {} }, risk: "read", run: async () => { const e = Date.now() + 90; while (Date.now() < e); return { done: 1 }; } }] });
    const t0 = Date.now(), r = await c.agent.call("hang"); const dt = Date.now() - t0; assert.deepStrictEqual([r.ok, r.code], [false, "timeout"]); assert.ok(dt >= 50 && dt < 1000, "answered at the limit: " + dt + " ms"); assert.ok(/longer than 0\.06 s/.test(r.error));
    assert.strictEqual(c.agent.isBusy(), true, "still busy: the work did not end"); const b = await c.agent.call("scene_summary"); assert.deepStrictEqual([b.ok, b.code], [false, "busy"]); release(); await sleep(10); assert.strictEqual((await c.agent.call("scene_summary")).ok, true, "free again once the work ended");
    const s = await c.agent.call("busyloop"); assert.deepStrictEqual([s.ok, s.code], [false, "timeout"], "a read that took too long is dropped");
    const sc = mk([cube("box", 20)], { slowMs: 90 }, { limits: { timeoutMs: 60 } }); const w = await sc.agent.call("op_move", { x: 1 }); assert.strictEqual(w.ok, true); assert.ok(/longer than the 0\.06 s limit\. The change was made/.test(w.warning), JSON.stringify(w)); assert.strictEqual(sc.S.hist.groupCount(), 1, "it was made, so it is not reported as failed");
  });
  await t("only one call runs at a time: while one is running, any other call (even a read) is refused as busy; afterwards calls work again; a thrown error comes back as ok:false and frees the agent", async () => {
    let go; const gate = new Promise((res) => { go = res; });
    const c = mk([cube("box", 20)], {}, { extraTools: [{ name: "gate", description: "test", inputSchema: { type: "object", additionalProperties: false, properties: {} }, risk: "read", run: async () => { await gate; return { opened: true }; } }, { name: "boom", description: "test", inputSchema: { type: "object", additionalProperties: false, properties: {} }, risk: "read", run: async () => { throw new Error("it broke"); } }] });
    const first = c.agent.call("gate"), second = await c.agent.call("op_move", { x: 1 }), third = await c.agent.call("list_tools"); assert.deepStrictEqual([second.ok, second.code, third.code], [false, "busy", "busy"]); assert.strictEqual(c.S.hist.ops.length, 0, "the busy call changed nothing");
    go(); assert.deepStrictEqual((await first).result, { opened: true }); assert.strictEqual((await c.agent.call("op_move", { x: 1 })).ok, true);
    const e = await c.agent.call("boom"); assert.deepStrictEqual([e.ok, e.code, e.error], [false, "error", "it broke"]); assert.strictEqual((await c.agent.call("scene_summary")).ok, true);
    const both = await Promise.all([c.agent.call("scene_summary"), c.agent.call("scene_summary")]); assert.deepStrictEqual(both.map((x) => x.ok).sort(), [false, true]);
  });
  await t("call() never throws or rejects, whatever it is given", async () => { const { agent } = mk(); for (const a of [[Symbol("s")], [{ toString() { throw new Error("x"); } }], [undefined, undefined], ["op_move", { get x() { throw new Error("getter"); } }]]) { let r; try { r = await agent.call(...a); } catch (e) { assert.fail("call threw: " + e.message); } assert.strictEqual(r.ok, false); } });

  // ------------------------------------------------------------------ hygiene, wiring, documents
  await t("source hygiene: no network, no storage, no keys, no settings, no AI/Tripo, no download code, no personal names; text sizes ≤ 13.5 px (heading 15 px)", () => {
    const src = fs.readFileSync(path.join(APP, "mesh3d-agenttools.js"), "utf8"), code = src.replace(/\/\*[\s\S]*?\*\//g, "").replace(/^\s*\/\/.*$/gm, "").replace(/[^\S\n]\/\/ [^\n"`']*$/gm, "");
    assert.ok(!/\bfetch\s*\(|XMLHttpRequest|WebSocket|sendBeacon|importScripts|new Worker|\bEventSource\b|\bimport\s*\(|\.src\s*=|new Image\b/.test(code), "no network"); assert.ok(!/localStorage|sessionStorage|indexedDB|document\.cookie|caches\b/.test(code), "no storage");
    assert.ok(!/api[_-]?key|token|secret|password|credit|tripo|hunyuan|SyokMesh3DSettings|workerUrl/i.test(code), "no keys, credits, AI features or settings"); assert.ok(!/createObjectURL|\.download\s*=|saveBlob/.test(code), "no download code");
    const sizes = [...code.matchAll(/font-size:\s*([\d.]+)px/g)].map((m) => +m[1]); assert.ok(sizes.length && sizes.every((s) => s <= 15) && sizes.filter((s) => s > 13.5).length === 1, "only the heading is above 13.5px: " + sizes); assert.ok(/font:13px/.test(code));
    assert.ok(/written for this studio, MIT/i.test(src) && /Clean-room/.test(src)); assert.ok(!/@[a-z0-9-]+\.[a-z]{2,}/i.test(src) && !/\/home\/|\/tmp\//.test(src), "no emails or private folder paths");
  });
  await t("the studio loads the feature: mesh3d.js lists mesh3d-agenttools.js after mesh3d-glbcompress.js and before mesh3d-pro.js (one added name)", () => {
    const m = fs.readFileSync(path.join(APP, "mesh3d.js"), "utf8"), list = JSON.parse(m.match(/const files = (\[[^\]]*\])/)[1]); assert.strictEqual(list.filter((f) => f === "mesh3d-agenttools.js").length, 1); assert.ok(list.indexOf("mesh3d-agenttools.js") > list.indexOf("mesh3d-glbcompress.js") && list.indexOf("mesh3d-agenttools.js") < list.indexOf("mesh3d-pro.js"));
    assert.ok(/mesh3d-agenttools\.js/.test(fs.readFileSync(path.join(root, "test", "feature-gamepack.test.cjs"), "utf8")), "listed in the gamepack wiring check");
  });
  await t("docMarkdown lists every tool exactly once, with risk and arguments, and the counts line adds up (checked on the fake-registry list as well)", () => {
    const { agent } = mk(), list = agent.tools(), md = AT.docMarkdown(list), lines = md.split("\n"), rows = lines.filter((l) => /^\| `/.test(l)); assert.strictEqual(rows.length, list.length); assert.ok(lines[0] === AT.BEGIN && lines[lines.length - 1] === AT.END);
    for (const x of list) assert.ok(rows.some((r) => r.startsWith("| `" + x.name + "` | " + x.risk + " |")), x.name); assert.ok(rows.some((r) => /op_resize.*\| axis, mm\*, uniform, anchor, target \|$/.test(r)), "required arguments carry a *"); assert.ok(md.includes(`${list.length} tools: ${list.filter((x) => x.risk === "read").length} read, ${list.filter((x) => x.risk === "change").length} change, 1 export.`));
  });
  await t("README has a bullet for this feature, and docs/agent-tools.md exists, names the safety rules and the switch, and has the generated block markers", () => {
    const readme = fs.readFileSync(path.join(root, "README.md"), "utf8"); assert.ok(/mesh3d-agenttools\.js/.test(readme) && /docs\/agent-tools\.md/.test(readme));
    assert.ok(fs.existsSync(DOC), "docs/agent-tools.md exists"); const d = fs.readFileSync(DOC, "utf8"); for (const re of [/Allow AI helpers to change or export the model/, /off by default|Off by default/, /undo/i, /sha-?256/i, /2 MB/, /one call/i, /navigator\.modelContext/, /never downloads|never download/i, /no network|never uses the network/i]) assert.ok(re.test(d), String(re)); assert.ok(d.includes(AT.BEGIN) && d.includes(AT.END), "generated block markers");
  });

  // ------------------------------------------------------------------ Part 2: the real studio in Chromium
  let chromium; try { ({ chromium } = require("playwright")); } catch { if (process.env.REQUIRE_BROWSER) throw new Error("REQUIRE_BROWSER is set but Playwright is not installed"); console.log("feature-agenttools browser tests: skipped (Playwright is not installed here)"); return done(); }
  let br; try { br = await chromium.launch({ args: ["--use-gl=angle", "--use-angle=swiftshader", "--enable-unsafe-swiftshader", "--ignore-gpu-blocklist"] }); } catch (e) { if (process.env.REQUIRE_BROWSER) throw e; console.log("feature-agenttools browser tests: skipped (no browser: " + String(e.message).split("\n")[0] + ")"); return done(); }
  const SHELL_DIR = [process.env.M3_SHELL_DIR, path.join(root, "app")].filter(Boolean).find((d) => fs.existsSync(path.join(d, "shell.css")));
  const IMPORTMAP = `<script type="importmap">{"imports":{"three":"https://cdn.jsdelivr.net/npm/three@0.186.1/build/three.module.js","three/addons/":"https://cdn.jsdelivr.net/npm/three@0.186.1/examples/jsm/"}}</script>`;
  const html = `<!doctype html><html lang="en" ${SHELL_DIR ? 'class="sx-on" data-theme="dark"' : ""}><head><meta charset="utf-8">${IMPORTMAP}<style>body{margin:0;background:#07050E;color:#eee;font:13px system-ui}.sheet{visibility:hidden}.sheet.open{visibility:visible}</style></head><body>
<aside id="sheet-mesh" class="sheet wide open"><div id="m3Root"></div></aside><script src="/app/mesh3d-core.js"></script><script src="/app/mesh3d.js"></script>
<script>window.SyokMesh3D.init({ api: async () => ({ text: "{}" }), openSheet() {}, showToast() {}, workerUrl: () => location.origin + "/worker" }); window.SyokMesh3D.onOpen();</script>${SHELL_DIR ? '<link rel="stylesheet" href="/app/shell.css">' : ""}</body></html>`;
  const server = http.createServer((req, res) => { const u = decodeURIComponent(req.url.split("?")[0]); if (u === "/") { res.setHeader("Content-Type", "text/html"); return res.end(html); } let f = path.join(root, u); if (u === "/app/shell.css" && SHELL_DIR && !fs.existsSync(f)) f = path.join(SHELL_DIR, "shell.css"); if (fs.existsSync(f) && fs.statSync(f).isFile()) { res.setHeader("Content-Type", f.endsWith(".css") ? "text/css" : f.endsWith(".wasm") ? "application/wasm" : "text/javascript"); return fs.createReadStream(f).pipe(res); } res.statusCode = 404; res.end("no"); });
  await new Promise((r) => server.listen(0, "127.0.0.1", r));
  // A stand-in for WebMCP, put in before any page script runs. kind "register": registerTool/unregisterTool; kind "provide": provideContext only.
  const STUB = (kind) => `(() => { const log = { tools: new Map(), calls: [], provided: [] }; window.__mc = log;
    const api = ${kind === "register"} ? { registerTool(d) { if (log.tools.has(d.name)) throw new Error("duplicate " + d.name); log.tools.set(d.name, d); log.calls.push("register:" + d.name); }, unregisterTool(n) { log.tools.delete(n); log.calls.push("unregister:" + n); } }
      : { provideContext(c) { log.tools = new Map(c.tools.map((d) => [d.name, d])); log.provided.push(c.tools.map((d) => d.name)); } };
    Object.defineProperty(navigator, "modelContext", { value: api, configurable: true }); })();`;
  const SPY = `(() => { const spy = (window.__spy = { net: [], store: [], dl: [], cur: "" }), on = () => !!window.__spyOn;
    const f = window.fetch; window.fetch = function () { if (on()) spy.net.push(spy.cur + ": fetch " + arguments[0]); return f.apply(this, arguments); }; const xo = XMLHttpRequest.prototype.open; XMLHttpRequest.prototype.open = function () { if (on()) spy.net.push(spy.cur + ": xhr " + arguments[1]); return xo.apply(this, arguments); };
    if (navigator.sendBeacon) { const b = navigator.sendBeacon; navigator.sendBeacon = function () { if (on()) spy.net.push(spy.cur + ": beacon"); return b.apply(this, arguments); }; } const WS = window.WebSocket; window.WebSocket = function () { if (on()) spy.net.push(spy.cur + ": websocket"); return new WS(...arguments); };
    for (const k of ["getItem", "setItem", "removeItem", "key", "clear"]) { const o = Storage.prototype[k]; Storage.prototype[k] = function () { if (on()) spy.store.push(spy.cur + ": " + (this === window.localStorage ? "local" : "session") + "." + k + " " + arguments[0]); return o.apply(this, arguments); }; }
    const cu = URL.createObjectURL; URL.createObjectURL = function () { if (on()) spy.dl.push(spy.cur + ": objectURL"); return cu.apply(this, arguments); }; const ac = HTMLAnchorElement.prototype.click; HTMLAnchorElement.prototype.click = function () { if (on()) spy.dl.push(spy.cur + ": anchor click " + this.download); return ac.apply(this, arguments); };
    const io = window.indexedDB && indexedDB.open; if (io) indexedDB.open = function () { if (on()) spy.store.push(spy.cur + ": indexedDB"); return io.apply(this, arguments); };
    window.__wrapAgent = () => { const A = window.SyokMesh3DAgent, orig = A.call; A.call = async (n, a) => { window.__spyOn = true; spy.cur = String(n); try { return await orig(n, a); } finally { window.__spyOn = false; } }; }; })();`;
  async function openStudio(kind, errors, requests, downloads) {
    const ctx = await br.newContext({ viewport: { width: 1360, height: 900 }, acceptDownloads: true }), page = await ctx.newPage();
    page.on("pageerror", (e) => errors.push(e.message)); page.on("console", (m) => { if (m.type() === "error" && !/net::ERR|Failed to load resource/.test(m.text())) errors.push("console: " + m.text()); }); page.on("request", (r) => { if (!r.url().startsWith("http://127.0.0.1")) requests.push(r.url()); }); page.on("download", (d) => downloads.push(d.suggestedFilename()));
    await page.addInitScript(STUB(kind)); await page.addInitScript(SPY);
    await page.goto(`http://127.0.0.1:${server.address().port}/`); await page.waitForFunction(() => window.SyokMesh3DPro && window.SyokMesh3DPro.layout && document.querySelector("#m3Pro") && window.SyokMesh3DAgent, null, { timeout: 90000 });
    return page;
  }
  try {
    const errors = [], requests = [], downloads = []; const page = await openStudio("register", errors, requests, downloads), W = (ms) => page.waitForTimeout(ms);
    const netDuring = []; // outside requests that started while a tool call was running
    const call = async (name, args) => { const m = requests.length; const r = await page.evaluate(({ name, args }) => window.SyokMesh3DAgent.call(name, args), { name, args }); if (requests.length !== m) netDuring.push(name + ": " + requests.slice(m).join(",")); return r; };
    const storeBad = (s) => s.store.filter((x) => !/^op_[a-z_]+: indexedDB$/.test(x)); // (a change goes through the studio's own edit path, which may save its autosave copy, exactly as a button does)
    const st = () => page.evaluate(() => { const S = window.SyokMesh3D._state(); return { parts: S.hist ? S.hist.model.parts.map((p) => p.name) : null, ops: S.hist ? S.hist.ops.length : null, groups: S.hist ? S.hist.groupCount() : null, redo: S.hist ? S.hist.undone.length : null }; });
    const mcNames = () => page.evaluate(() => [...window.__mc.tools.keys()]);
    const tickPanel = async (on) => { if (!(await page.$("#agentDlg"))) { await page.click('.m3p-mb[data-menu="Tools"]'); await page.click('.m3p-it[data-act="ext:agent-tools"]'); await page.waitForSelector("#agentDlg", { timeout: 5000 }); } if ((await page.isChecked("#agentAllow")) !== on) await page.click("#agentAllow"); };
    const closePanel = async () => { if (await page.$("#agentDlg")) await page.click("#agentClose"); };

    await t("browser: before any model is open, tools work and say so in plain words; the WebMCP stand-in got ONLY the read tools; the box is off", async () => {
      const r = await call("op_move", { x: 1 }); assert.deepStrictEqual([r.ok, r.code], [false, "no_model"]); assert.deepStrictEqual(await call("scene_summary"), { ok: true, tool: "scene_summary", result: { hasModel: false, parts: [] } });
      assert.deepStrictEqual((await mcNames()).sort(), ["check_print", "list_tools", "measure_part", "scene_summary"]); assert.strictEqual(await page.evaluate(() => window.SyokMesh3DAgent.allowChange()), false);
    });
    await page.click('#m3Side .m3p-tile[data-act="new"]'); await page.waitForFunction(() => document.querySelector("#m3View canvas"), null, { timeout: 90000 }); await W(400);
    await page.evaluate(() => window.__wrapAgent());

    await t("browser: tools() in the real studio = every non-INTERNAL op in the live registry + the hand-written ones, with the live registry's argument lists", async () => {
      const r = await page.evaluate(() => { const C = window.SyokMesh3DCore, A = window.SyokMesh3DAgent, tl = A.tools(); const internal = /^\s*INTERNAL|not for AI use|never write it/i; return { names: tl.map((x) => x.name), want: Object.keys(C.OPS).filter((k) => !internal.test(C.OPS[k].doc)).map((k) => "op_" + k), skipped: A.skipped().map((s) => s.name), ops: Object.keys(C.OPS).length, bad: tl.filter((x) => Object.keys(x).sort().join() !== "description,inputSchema,name,risk").length }; });
      for (const w of r.want) assert.ok(r.names.includes(w), w); assert.deepStrictEqual(r.names.filter((x) => x.startsWith("op_")).sort(), r.want.sort()); assert.strictEqual(r.bad, 0); assert.strictEqual(r.names.length, r.want.length + 5); assert.strictEqual(r.want.length + r.skipped.length, r.ops, "every registered op is either a tool or listed as skipped: " + r.skipped.join(","));
      for (const x of ["op_hole", "op_boolean", "op_round_edges", "op_rig_auto", "op_rig_pose", "op_reduce_mesh", "op_make_printable"]) assert.ok(r.names.includes(x), x + " (registered by the other tools) is a tool too"); assert.ok(r.names.includes("op_move") && r.names.includes("op_add_shape"));
    });
    await t("browser: docs/agent-tools.md holds exactly the generated tool table of the live list (M3_UPDATE_DOCS=1 rewrites it after a registry change)", async () => {
      const md = await page.evaluate(() => window.SyokMesh3DAgent.docMarkdown()); let d = fs.readFileSync(DOC, "utf8"); let a = d.indexOf(AT.BEGIN), b = d.indexOf(AT.END) + AT.END.length;
      if (process.env.M3_UPDATE_DOCS) { d = d.slice(0, a) + md + d.slice(b); fs.writeFileSync(DOC, d); console.log("   (docs/agent-tools.md table rewritten)"); a = d.indexOf(AT.BEGIN); b = d.indexOf(AT.END) + AT.END.length; }
      assert.ok(a >= 0 && b > a); assert.strictEqual(d.slice(a, b), md, "docs/agent-tools.md is out of date: run  M3_UPDATE_DOCS=1 node test/feature-agenttools.test.cjs");
    });
    await t("browser: Tools menu lists “🤖 AI helper tools (agents)…”", async () => { const items = await page.evaluate(() => { document.querySelector('.m3p-mb[data-menu="Tools"]').click(); const l = [...document.querySelectorAll('.m3p-it[data-act^="ext:"]')].map((b) => b.textContent); document.querySelector('.m3p-mb[data-menu="Tools"]').click(); return l; }); assert.ok(items.includes("🤖 AI helper tools (agents)…"), items.join("|")); });

    await t("browser: op_add_shape adds a part as ONE history entry; ONE Ctrl+Z removes it; Ctrl+Y brings back the same bytes", async () => {
      const s0 = await st(); const r = await call("op_add_shape", { shape: "box", x: 20, y: 20, z: 20, name: "agentbox" }); assert.strictEqual(r.ok, true, JSON.stringify(r)); assert.strictEqual(r.result.applied, true);
      const s1 = await st(); assert.strictEqual(s1.ops, s0.ops + 1); assert.strictEqual(s1.groups, s0.groups + 1); assert.ok(s1.parts.includes("agentbox"));
      const bytes = () => page.evaluate(() => { const p = window.SyokMesh3D._state().hist.model.parts.find((q) => q.name === "agentbox"); return p ? Array.from(p.pos).join(",") : null; }); const b1 = await bytes();
      await page.mouse.click(5, 5); await page.keyboard.press("Control+z"); await W(150); const s2 = await st(); assert.strictEqual(s2.groups, s0.groups); assert.ok(!s2.parts.includes("agentbox"), "one Ctrl+Z removed it"); await page.keyboard.press("Control+y"); await W(150); assert.strictEqual(await bytes(), b1, "same bytes again after redo");
    });
    await t("browser: a change tool = the same result as the UI path, and a following change is again exactly one more step; measurements agree (independent maths)", async () => {
      const g0 = (await st()).groups; let r = await call("op_move", { y: 10, target: { part: "agentbox" } }); assert.strictEqual(r.ok, true, JSON.stringify(r)); assert.strictEqual((await st()).groups, g0 + 1);
      const m = (await call("measure_part", { part: "agentbox" })).result; assert.deepStrictEqual(m.size_mm, [20, 20, 20]); near(m.volume_mm3, 8000, 0.05); near(m.area_mm2, 2400, 0.05); assert.strictEqual(m.closed, true); near(m.min_mm[1], 20, 0.01, "the box centred at y 20 and moved up 10 starts at y 20"); near(m.center_mm[1], 30, 0.01); near(m.center_mm[0], 20, 0.01);
      const direct = await page.evaluate(() => { const C = window.SyokMesh3DCore, S = window.SyokMesh3D._state(), h = C.makeHistory(S.hist.base); for (const o of S.hist.ops) h.apply([o]); return Array.from(h.model.parts.find((p) => p.name === "agentbox").pos).join(",") === Array.from(S.hist.model.parts.find((p) => p.name === "agentbox").pos).join(","); }); assert.ok(direct, "replaying the recorded ops gives the model on screen");
      const sum = (await call("scene_summary")).result; assert.strictEqual(sum.undoSteps, g0 + 1); assert.ok(sum.parts.some((p) => p.name === "agentbox" && p.closed === true));
    });
    await t("browser: refusals come back as ok:false with the studio's own reason and change nothing (bad number, unknown part, and the read-only Before view)", async () => {
      const s0 = await st(); let r = await call("op_resize", { axis: "y", mm: 0 }); assert.deepStrictEqual([r.ok, r.code], [false, "refused"]); assert.ok(/resize\.mm must be greater than 0/.test(r.error), r.error);
      r = await call("op_move", { x: 1, target: { part: "ghost" } }); assert.ok(!r.ok && /No part called "ghost"/.test(r.error), r.error);
      await page.evaluate(() => { const S = window.SyokMesh3D._state(); S.ai = { hist: S.hist, before: S.hist.base, after: S.hist.model, showing: "before", size: 1, parts: [1, 1], dims: ["", ""] }; });
      r = await call("op_move", { x: 1 }); assert.strictEqual(r.ok, false); assert.ok(/before the AI change/i.test(r.error), "the Before view's own words: " + r.error); assert.deepStrictEqual(await st(), s0, "nothing changed");
      await page.evaluate(() => { window.SyokMesh3D._state().ai = null; }); r = await call("op_move", { x: 1 }); assert.strictEqual(r.ok, true, "and it works again once the view is not Before"); await page.keyboard.press("Control+z"); await W(100);
    });
    await t("browser: check_print returns the studio's print check for the model on screen", async () => {
      const r = await call("check_print"); assert.strictEqual(r.ok, true, JSON.stringify(r).slice(0, 300)); const mine = r.result.parts.find((p) => p.name === "agentbox"); assert.ok(mine && mine.closed === true && mine.triangles === 12, JSON.stringify(r.result.parts)); assert.ok(Array.isArray(r.result.issues) && r.result.size_mm.length === 3);
      const bad = await call("check_print", { bed: [5, 5, 5] }); assert.ok(bad.result.issues.some((i) => /Too big for a 5 × 5 × 5 mm print bed/.test(i.text)), JSON.stringify(bad.result.issues));
    });
    await t("browser: export_model gives the bytes + size + sha256 (checked with the browser's own crypto and the studio's own STL exporter); glb starts with “glTF”; NO download, no object URL, no download event", async () => {
      for (const f of ["stl", "obj", "ply", "3mf", "glb"]) {
        const r = await call("export_model", { format: f }); assert.strictEqual(r.ok, true, f + JSON.stringify(r).slice(0, 200));
        const chk = await page.evaluate(async (x) => { const bin = atob(x.base64), u = new Uint8Array(bin.length); for (let i = 0; i < bin.length; i++) u[i] = bin.charCodeAt(i); const d = await crypto.subtle.digest("SHA-256", u); return { len: u.length, sha: Array.from(new Uint8Array(d)).map((b) => b.toString(16).padStart(2, "0")).join(""), head: String.fromCharCode(...u.slice(0, 4)) }; }, r.result);
        assert.strictEqual(chk.len, r.result.bytes, f + " size"); assert.strictEqual(chk.sha, r.result.sha256, f + " sha256 vs the browser's own digest"); if (f === "glb") assert.strictEqual(chk.head, "glTF");
        if (f === "stl") { const own = await page.evaluate(async () => { const S = window.SyokMesh3D._state(), u = new Uint8Array(window.SyokMesh3DCore.toSTL(S.hist.model)), d = await crypto.subtle.digest("SHA-256", u); return Array.from(new Uint8Array(d)).map((b) => b.toString(16).padStart(2, "0")).join(""); }); assert.strictEqual(own, r.result.sha256, "same bytes as the studio's STL download would hold"); }
      }
      await W(500); assert.deepStrictEqual(downloads, [], "no download event: " + downloads); assert.deepStrictEqual(await page.evaluate(() => window.__spy.dl), [], "no object URL or anchor click");
    });
    await t("browser: the time limit can be made stricter but never looser; one call at a time holds in the page too", async () => {
      const l = await page.evaluate(() => window.SyokMesh3DAgent._limits({ timeoutMs: 1e9, maxB64: 1e12 })); assert.deepStrictEqual([l.timeoutMs, l.maxB64], [20000, 2 * 1024 * 1024]);
      const both = await page.evaluate(() => Promise.all([window.SyokMesh3DAgent.call("export_model", { format: "glb" }), window.SyokMesh3DAgent.call("scene_summary")])); assert.deepStrictEqual(both.map((x) => x.code || "ok"), ["ok", "busy"]);
      const tight = await page.evaluate(async () => { window.SyokMesh3DAgent._limits({ maxB64: 1000 }); const r = await window.SyokMesh3DAgent.call("export_model", { format: "stl" }); return { ok: r.ok, code: r.code, hasB64: "base64" in r, sha: !!r.sha256 }; }); assert.deepStrictEqual(tight, { ok: false, code: "too_big", hasB64: false, sha: false });
      await page.evaluate(() => window.SyokMesh3DAgent._limits({ maxB64: 2 * 1024 * 1024 })); // (a limit can go back up only as far as the built-in default, never past it)
    });
    await t("browser: no network call, no storage read or write, no download, no request left the machine, during every tool call so far", async () => {
      const s = await page.evaluate(() => window.__spy); assert.deepStrictEqual(s.net, [], "no fetch/XHR/beacon/websocket during a call: " + s.net); assert.deepStrictEqual(storeBad(s), [], "no localStorage/sessionStorage use during a call, and no IndexedDB use by a read or export tool: " + s.store); assert.deepStrictEqual(s.dl, []);
      assert.deepStrictEqual(netDuring, [], "no request left this machine while a tool ran: " + netDuring.join(" | "));
    });

    await t("browser: WebMCP — the stand-in got only read tools at load; opening the panel and ticking “Allow AI helpers to change or export the model” adds the change and export tools and shows the banner; unticking removes them and the banner", async () => {
      await tickPanel(false); assert.strictEqual(await page.isChecked("#agentAllow"), false, "off by default"); assert.deepStrictEqual((await mcNames()).sort(), ["check_print", "list_tools", "measure_part", "scene_summary"]); assert.strictEqual(await page.$("#agentBanner"), null);
      assert.ok(/WebMCP found in this browser\. Sharing 4 tools: read-only/.test(await page.textContent("#agentStatus")), await page.textContent("#agentStatus"));
      await page.click("#agentAllow"); const all = await page.evaluate(() => window.SyokMesh3DAgent.tools().map((x) => x.name).sort()); assert.deepStrictEqual((await mcNames()).sort(), all, "ticked: every tool is there"); assert.strictEqual(await page.evaluate(() => window.SyokMesh3DAgent.allowChange()), true);
      assert.ok(await page.isVisible("#agentBanner") && /AI helpers may change or export this model/.test(await page.textContent("#agentBanner")), "banner"); assert.ok(/read, change and export/.test(await page.textContent("#agentStatus")));
      const d = await page.evaluate(() => { const x = window.__mc.tools.get("op_move"); return { desc: !!x.description, schema: x.inputSchema.type, ro: x.annotations.readOnlyHint, ro2: window.__mc.tools.get("scene_summary").annotations.readOnlyHint, exp: window.__mc.tools.get("export_model").annotations.readOnlyHint }; }); assert.deepStrictEqual(d, { desc: true, schema: "object", ro: false, ro2: true, exp: false });
      await page.click("#agentAllow"); assert.deepStrictEqual((await mcNames()).sort(), ["check_print", "list_tools", "measure_part", "scene_summary"], "unticked: read tools only again"); assert.strictEqual(await page.$("#agentBanner"), null); assert.strictEqual(await page.evaluate(() => window.SyokMesh3DAgent.allowChange()), false);
      assert.ok(await page.evaluate(() => window.__mc.calls.some((c) => c === "unregister:op_move")), "the tools were withdrawn with unregisterTool"); await closePanel();
    });
    await t("browser: a change tool called through WebMCP works once allowed (answer is JSON text in content), is one undo step, and a handle kept from before the box was unticked is refused (not_allowed) and changes nothing", async () => {
      await tickPanel(true); const g0 = (await st()).groups; const out = await page.evaluate(async () => { const r = await window.__mc.tools.get("op_move").execute({ x: 1, target: { part: "agentbox" } }); return { isError: r.isError, body: JSON.parse(r.content[0].text) }; }); assert.deepStrictEqual([out.isError, out.body.ok], [false, true], JSON.stringify(out)); assert.strictEqual((await st()).groups, g0 + 1);
      const bad = await page.evaluate(async () => { const r = await window.__mc.tools.get("op_move").execute({ x: "oops" }); return { isError: r.isError, body: JSON.parse(r.content[0].text) }; }); assert.deepStrictEqual([bad.isError, bad.body.ok, bad.body.code], [true, false, "bad_args"]);
      await page.evaluate(() => { window.__old = window.__mc.tools.get("op_move"); }); await page.click("#agentAllow"); const g1 = (await st()).groups;
      const stale = await page.evaluate(async () => { const r = await window.__old.execute({ x: 1 }); return { isError: r.isError, body: JSON.parse(r.content[0].text) }; }); assert.deepStrictEqual([stale.isError, stale.body.code], [true, "not_allowed"]); assert.strictEqual((await st()).groups, g1, "nothing changed"); await closePanel();
      await page.mouse.click(5, 5); await page.keyboard.press("Control+z"); await W(100);
    });
    await t("browser: the box is kept in memory only: ticking it writes nothing to localStorage or sessionStorage; a fresh page starts with it off and read tools only", async () => {
      await tickPanel(true); const keys = await page.evaluate(() => ({ l: Object.keys(localStorage).filter((k) => /agent/i.test(k)), s: Object.keys(sessionStorage).filter((k) => /agent/i.test(k)) })); assert.deepStrictEqual(keys, { l: [], s: [] }); assert.deepStrictEqual(storeBad(await page.evaluate(() => window.__spy)), [], "no localStorage/sessionStorage use while ticking and calling");
      await page.click("#agentAllow"); await closePanel(); const e2 = [], r2 = [], d2 = []; const p2 = await openStudio("register", e2, r2, d2); try { assert.strictEqual(await p2.evaluate(() => window.SyokMesh3DAgent.allowChange()), false); assert.deepStrictEqual((await p2.evaluate(() => [...window.__mc.tools.keys()])).sort(), ["check_print", "list_tools", "measure_part", "scene_summary"]); assert.deepStrictEqual(e2, []); } finally { await p2.context().close(); }
    });
    await t("browser: a browser that only has provideContext() gets the same: read tools first, everything after ticking, read tools again after unticking", async () => {
      const e2 = [], r2 = [], d2 = []; const p2 = await openStudio("provide", e2, r2, d2); try {
        const names = () => p2.evaluate(() => [...window.__mc.tools.keys()].sort()); assert.deepStrictEqual(await names(), ["check_print", "list_tools", "measure_part", "scene_summary"]);
        await p2.click('.m3p-mb[data-menu="Tools"]'); await p2.click('.m3p-it[data-act="ext:agent-tools"]'); await p2.waitForSelector("#agentAllow"); await p2.click("#agentAllow"); const all = await p2.evaluate(() => window.SyokMesh3DAgent.tools().map((x) => x.name).sort()); assert.deepStrictEqual(await names(), all); assert.ok(all.includes("op_move") && all.includes("export_model"));
        await p2.click("#agentAllow"); assert.deepStrictEqual(await names(), ["check_print", "list_tools", "measure_part", "scene_summary"]); assert.deepStrictEqual(e2, []);
      } finally { await p2.context().close(); }
    });
    await t("browser: with no WebMCP at all the panel says so and nothing breaks", async () => {
      const e2 = []; const ctx = await br.newContext({ viewport: { width: 1360, height: 900 } }), p2 = await ctx.newPage(); p2.on("pageerror", (e) => e2.push(e.message)); p2.on("console", (m) => { if (m.type() === "error" && !/net::ERR|Failed to load resource/.test(m.text())) e2.push(m.text()); });
      try { await p2.goto(`http://127.0.0.1:${server.address().port}/`); await p2.waitForFunction(() => window.SyokMesh3DAgent && document.querySelector("#m3Pro"), null, { timeout: 90000 }); assert.strictEqual(await p2.evaluate(() => "modelContext" in navigator), false); await p2.click('.m3p-mb[data-menu="Tools"]'); await p2.click('.m3p-it[data-act="ext:agent-tools"]'); await p2.waitForSelector("#agentStatus"); assert.ok(/no WebMCP/.test(await p2.textContent("#agentStatus")), await p2.textContent("#agentStatus")); await p2.click("#agentAllow"); assert.ok(await p2.isVisible("#agentBanner")); await p2.click("#agentBannerOff"); assert.strictEqual(await p2.$("#agentBanner"), null); assert.strictEqual(await p2.isChecked("#agentAllow"), false, "the banner's Turn off unticks the box"); assert.deepStrictEqual(e2, []); } finally { await ctx.close(); }
    });
    await t("browser: every text in the panel and the banner is at most 13.5px (heading 15px)" + (SHELL_DIR ? ", also with the app's own shell.css (sx-on)" : " (shell.css not found here: checked without it)"), async () => {
      if (SHELL_DIR) assert.ok(await page.evaluate(() => document.documentElement.classList.contains("sx-on") && [...document.styleSheets].some((s) => /shell\.css$/.test(s.href || ""))), "the shell look is on");
      await tickPanel(true); const sizes = await page.evaluate(() => [...document.querySelectorAll("#agentDlg *, #agentBanner, #agentBanner *")].filter((e) => [...e.childNodes].some((c) => c.nodeType === 3 && c.textContent.trim()) || /^(INPUT|BUTTON)$/.test(e.tagName)).map((e) => [e.tagName, parseFloat(getComputedStyle(e).fontSize), (e.textContent || e.id).slice(0, 30)]));
      const big = sizes.filter((s) => s[1] > 13.5); assert.strictEqual(big.length, 1, "only the heading is bigger: " + JSON.stringify(big)); assert.strictEqual(big[0][1], 15); assert.ok(sizes.length >= 8);
      assert.ok(await page.isVisible("#agentBanner"), "banner is visible while on"); assert.ok(/\d+ read tools, \d+ change tools, 1 export tool/.test(await page.textContent("#agentList"))); await page.click("#agentAllow"); await closePanel();
      await tickPanel(false); await page.keyboard.press("Escape"); await W(100); assert.strictEqual(await page.$("#agentDlg"), null, "Esc closes the panel");
    });
    await t("browser: no page errors, no console errors, no tool-time request, no download (whole run)", async () => {
      assert.deepStrictEqual(errors, [], errors.join("\n")); assert.deepStrictEqual(requests.filter((u) => !/^https:\/\/cdn\.jsdelivr\.net\/npm\/three@0\.186\.1\//.test(u)), [], "the only outside requests are the test page's own three.js modules"); assert.deepStrictEqual(netDuring, []); assert.deepStrictEqual(downloads, []); const s = await page.evaluate(() => window.__spy); assert.deepStrictEqual([s.net, storeBad(s), s.dl], [[], [], []]);
    });
  } finally { await br.close(); server.close(); }
  done();
  function done() { console.log(failed.length ? `\nfeature-agenttools: ${n} passed, ${failed.length} FAILED:\n - ` + failed.join("\n - ") : `\nfeature-agenttools: all ${n} checks passed`); if (failed.length) process.exit(1); }
})().catch((e) => { console.error(e); process.exit(1); });
