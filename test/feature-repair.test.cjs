// 3D Studio — 🧰 the repair registry (app/mesh3d-repair.js): fixers, the checker's findings and the automatic loop. Plain Node, no browser.
// The loop is tested with fake fixers, so every rule is checked on its own: keep only when the numbers improve, undo otherwise, never more than
// two fixers per finding, nothing remote without a yes, nothing planned (not ready) is ever run, the model is never left half changed.
// Run: node test/feature-repair.test.cjs
const assert = require("assert"), path = require("path");
const root = process.env.M3_ROOT ? path.resolve(process.env.M3_ROOT) : path.join(__dirname, "..");
const R = require(path.join(root, "app", "mesh3d-repair.js"));
let n = 0; const ok = (cond, msg) => { assert.ok(cond, "FAILED: " + msg); n++; console.log("ok - " + msg); };
const throwsMsg = (fn, re, msg) => { let e = null; try { fn(); } catch (x) { e = x; } assert.ok(e && re.test(e.message), "FAILED: " + msg + (e ? " (got: " + e.message + ")" : " (nothing thrown)")); n++; console.log("ok - " + msg); };

// a fake model with one number per part, a fake history with a real undo stack, and a fake "run" that applies { set: value } steps
function world(vals) {
  const w = { notes: [], model: { parts: Object.entries(vals).map(([name, v]) => ({ name, v })) }, stack: [] };
  w.hist = { get model() { return w.model; }, undo() { w.model = w.stack.pop(); } };
  w.api = { S: { get hist() { return w.hist; } }, setNote: (m) => w.notes.push(m), afterEdit() { w.refreshed = (w.refreshed || 0) + 1; } };
  w.ctx = { run(ops) { for (const o of ops) { if (o.refuse) return false; w.stack.push(JSON.parse(JSON.stringify(w.model))); const m = JSON.parse(JSON.stringify(w.model)); m.parts.find((p) => p.name === o.part).v = o.set; if (o.addBad) m.parts.push({ name: "bad", v: -1 }); w.model = m; } return true; } };
  return w;
}
const val = (w, name) => w.model.parts.find((p) => p.name === name).v;
const rule = (model) => model.parts.filter((p) => p.v < 50).map((p) => ({ code: "low", severity: "warn", part: p.name, message: p.name + " is low" }));
const errRule = (model) => model.parts.filter((p) => p.v < 0).map((p) => ({ code: "broken", severity: "error", part: p.name, message: "part " + p.name + " is broken" }));
const mk = (id, set, extra) => Object.assign({ id, label: id, fixes: ["low"], where: "browser", cost: "free", licence: "MIT", measure: (m, f) => ({ v: m.parts.find((p) => p.name === f.part).v }), accept: (b, a) => (a.v >= b.v * 1.2 ? { ok: true, reason: b.v + " → " + a.v } : { ok: false, reason: "no gain " + b.v + " → " + a.v }), prepare: async (api, f) => ({ ops: [{ part: f.part, set }], say: id }) }, extra || {});
const fresh = () => { R.reset(); R.addRule(rule); R.addRule(errRule); delete globalThis.SyokMesh3DSettings; };

(async () => {
  // ---------- registration
  fresh();
  throwsMsg(() => R.addFixer({ id: "Bad Id", fixes: ["low"], cost: "free", licence: "MIT" }), /id/i, "a fixer needs a plain id");
  throwsMsg(() => R.addFixer({ id: "x", fixes: [], cost: "free", licence: "MIT" }), /which finding codes/, "a fixer must say which findings it fixes");
  throwsMsg(() => R.addFixer({ id: "x", fixes: ["low"], cost: "cheap", licence: "MIT" }), /cost/, "cost must be free, tokens or gpu");
  throwsMsg(() => R.addFixer({ id: "x", fixes: ["low"], cost: "free" }), /licence/, "a fixer must name its licence (checked before it ships)");
  throwsMsg(() => R.addFixer({ id: "x", fixes: ["low"], cost: "free", licence: "MIT" }), /prepare, measure and accept/, "a ready fixer needs prepare, measure and accept");
  ok(R.addFixer(mk("good", 100)) === true && R.addFixer(mk("good", 100)) === false, "adding the same fixer twice is ignored (a script loaded twice)");
  ok(R.addFixer({ id: "later", fixes: ["low"], cost: "gpu", licence: "MIT", ready: false }) === true, "a planned fixer (ready: false) may be listed without code");
  ok(R.catalog().length === 2 && R.catalog().find((c) => c.id === "later").ready === false, "the catalog lists ready and planned fixers");
  ok(R.fixers.find((f) => f.id === "good").sendsModelOut === false, "a browser fixer does not send the model out");

  // ---------- inspect
  fresh(); R.addRule(() => { throw new Error("boom"); }); R.addRule(() => [null, { nope: 1 }]);
  const w0 = world({ a: 10, b: 80 });
  const f0 = R.inspect(w0.model); ok(f0.length === 1 && f0[0].part === "a" && f0[0].code === "low", "inspect: findings come from the rules; a rule that throws or returns junk is ignored");
  ok(R.inspect(null).length === 0 && R.inspect({}).length === 0, "inspect: no model → no findings, no crash");

  // ---------- candidates
  fresh(); R.addFixer(mk("slow-gpu", 1, { where: "gpu", cost: "gpu" })); R.addFixer(mk("tok", 1, { where: "space", cost: "tokens" })); R.addFixer(mk("free", 1)); R.addFixer(mk("planned", 1, { ready: false, prepare: undefined }));
  const fnd = { code: "low", part: "a" };
  ok(R.candidates(fnd).map((f) => f.id).join() === "free", "candidates: by default only free, local, ready fixers");
  ok(R.candidates(fnd, { allowRemote: true }).map((f) => f.id).join() === "free,tok,slow-gpu", "candidates: with a yes, remote ones too — free first, then tokens, then GPU");
  ok(!R.candidates(fnd, { allowRemote: true }).some((f) => f.id === "planned"), "candidates: a planned (not ready) fixer is never offered");

  // ---------- the loop
  { // keep
    fresh(); R.addFixer(mk("up", 100)); const w = world({ a: 10, b: 80 }); const res = await R.auto(w.api, w.ctx);
    ok(res.results.length === 1 && res.results[0].status === "kept" && val(w, "a") === 100 && val(w, "b") === 80, "loop: a fix that raises the number is kept (a = 100, b untouched)");
    ok(/10 → 100/.test(res.results[0].reason) && /kept/.test(R.summary(res)), "loop: the reason names the numbers; the summary says kept");
  }
  { // undo on no gain
    fresh(); R.addFixer(mk("flat", 11)); const w = world({ a: 10 }); const res = await R.auto(w.api, w.ctx);
    ok(res.results[0].status === "undone" && val(w, "a") === 10 && w.refreshed === 1, "loop: a fix that does not improve enough is undone and the view is refreshed");
    ok(/no gain/.test(res.results[0].reason) && /undone/.test(R.summary(res)), "loop: the reason says why it was undone");
  }
  { // undo on new error even when numbers improved
    fresh(); R.addFixer(mk("sneaky", 100, { prepare: async (api, f) => ({ ops: [{ part: f.part, set: 100, addBad: true }], say: "x" }) })); const w = world({ a: 10 }); const res = await R.auto(w.api, w.ctx);
    ok(res.results[0].status === "undone" && val(w, "a") === 10 && w.model.parts.length === 1, "loop: a better number that causes a NEW error is undone (the extra broken part is gone)");
    ok(/broken/.test(res.results[0].reason), "loop: the reason names the new problem");
  }
  { // an error that already existed does not block a good fix
    fresh(); R.addFixer(mk("up", 100)); const w = world({ a: 10, bad: -1 }); const res = await R.auto(w.api, w.ctx, { only: ["low"] });
    ok(res.results.find((r) => r.part === "a").status === "kept" && val(w, "a") === 100, "loop: an error that was already there does not stop a fix that makes nothing worse");
  }
  { // prepare throws
    fresh(); R.addFixer(mk("crash", 1, { prepare: async () => { throw new Error("engine missing"); } })); const w = world({ a: 10 }); const res = await R.auto(w.api, w.ctx);
    ok(res.results[0].status === "failed" && /engine missing/.test(res.results[0].reason) && val(w, "a") === 10 && w.stack.length === 0, "loop: a fixer that crashes is reported and nothing was changed");
  }
  { // prepare gives a reason
    fresh(); R.addFixer(mk("polite", 1, { prepare: async () => ({ reason: "Too big for this tool." }) })); const w = world({ a: 10 }); const res = await R.auto(w.api, w.ctx);
    ok(res.results[0].status === "skipped" && res.results[0].reason === "Too big for this tool." && w.stack.length === 0, "loop: a fixer that gives up politely is skipped with its reason");
  }
  { // run refused
    fresh(); R.addFixer(mk("refused", 1, { prepare: async (a, f) => ({ ops: [{ part: f.part, set: 1, refuse: true }] }) })); const w = world({ a: 10 }); const res = await R.auto(w.api, w.ctx);
    ok(res.results[0].status === "failed" && /refused/.test(res.results[0].reason) && w.stack.length === 0, "loop: an edit the app refuses is reported, nothing changed");
  }
  { // model replaced while preparing
    fresh(); const w = world({ a: 10 }); R.addFixer(mk("slowpoke", 100, { prepare: async (api, f) => { w.hist = { get model() { return w.model; }, undo() {} }; return { ops: [{ part: f.part, set: 100 }] }; } }));
    const res = await R.auto(w.api, w.ctx); ok(res.results[0].status === "failed" && /changed while/.test(res.results[0].reason) && val(w, "a") === 10, "loop: if the model was swapped while the fixer worked, nothing is applied");
  }
  { // at most two fixers per finding, second one tried after the first is undone
    fresh(); R.addFixer(mk("f1", 11)); R.addFixer(mk("f2", 11.5)); R.addFixer(mk("f3", 100)); const w = world({ a: 10 }); const res = await R.auto(w.api, w.ctx);
    ok(res.results.length === 2 && res.results.map((r) => r.fixer).join() === "f1,f2" && res.results.every((r) => r.status === "undone") && val(w, "a") === 10, "loop: at most TWO fixers per finding (f3 is never tried) and both failures are undone");
  }
  { // second one wins after the first fails
    fresh(); R.addFixer(mk("f1", 11)); R.addFixer(mk("f2", 100)); const w = world({ a: 10 }); const res = await R.auto(w.api, w.ctx);
    ok(res.results.map((r) => r.status).join() === "undone,kept" && val(w, "a") === 100, "loop: when the first fixer is undone, the second gets its turn and can be kept");
  }
  { // remote needs allowRemote
    fresh(); R.addFixer(mk("cloud", 100, { where: "space", cost: "gpu" })); const w = world({ a: 10 }); let res = await R.auto(w.api, w.ctx);
    ok(res.results[0].status === "skipped" && /No free local fixer/.test(res.results[0].reason) && val(w, "a") === 10, "loop: a fixer that sends the model out is NOT run on its own");
    res = await R.auto(w.api, w.ctx, { allowRemote: true }); ok(res.results[0].status === "kept" && val(w, "a") === 100, "loop: with a yes (allowRemote) it runs");
  }
  { // planned fixer never runs
    fresh(); R.addFixer({ id: "plan", fixes: ["low"], cost: "free", licence: "MIT", ready: false }); const w = world({ a: 10 }); const res = await R.auto(w.api, w.ctx);
    ok(res.results[0].status === "skipped" && w.stack.length === 0, "loop: a planned fixer without code is never run");
  }
  { // step cap
    fresh(); R.addFixer(mk("up", 100)); const w = world({ a: 1, b: 2, c: 3, d: 4, e: 5, f: 6, g: 7, h: 8 }); const res = await R.auto(w.api, w.ctx);
    ok(res.results.filter((r) => r.status === "kept").length === R.MAX_TOTAL_STEPS && res.results.some((r) => r.status === "skipped" && /Stopped after/.test(r.reason)), "loop: one run makes at most " + R.MAX_TOTAL_STEPS + " repair steps, the rest is said out loud");
  }
  { // switch off
    fresh(); R.addFixer(mk("up", 100)); globalThis.SyokMesh3DSettings = { get: () => ({ autoRepair: false }) }; const w = world({ a: 10 });
    let res = await R.auto(w.api, w.ctx); ok(res.skipped && /turned off/.test(res.skipped) && val(w, "a") === 10, "loop: Auto-repair off in Advanced settings → nothing is done");
    res = await R.auto(w.api, w.ctx, { manual: true }); ok(res.results[0].status === "kept", "loop: the person's own “Check and repair” still works with the switch off");
    globalThis.SyokMesh3DSettings = { get: () => { throw new Error("storage"); } }; ok(R.autoOn() === true, "loop: unreadable settings count as the safe default (on, free local tools only)");
    delete globalThis.SyokMesh3DSettings;
  }
  { // no model
    fresh(); const res = await R.auto({ S: {} }, {}); ok(res.skipped === "No model is open." && res.results.length === 0, "loop: no model open → polite answer, no crash");
  }
  { // only
    fresh(); R.addFixer(mk("up", 100)); const w = world({ a: 10 }); const res = await R.auto(w.api, w.ctx, { only: ["other"] }); ok(res.results.length === 0 && val(w, "a") === 10, "loop: `only` limits the codes that are looked at");
  }
  ok(R.summary({ results: [] }) === "Checked: nothing to repair.", "summary: nothing found");
  console.log(`feature-repair: ${n} checks passed`);
})().catch((e) => { console.error(e.message); process.exit(1); });
