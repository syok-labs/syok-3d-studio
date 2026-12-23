/*
 * Syok AI — 🧊 3D Studio: the repair registry ("mini apps" that fix what the checker finds).
 *
 * How it works, in plain words:
 *   1. The checker (inspect) looks at the model and writes findings, each with a code, for example "uv_packing_low".
 *   2. Every fixer says which codes it can fix, where it runs (browser / Space / GPU), what it costs and what licence it has.
 *   3. The automatic loop picks at most TWO fixers per finding (free and local ones first), lets each prepare an edit, applies the edit as
 *      an ordinary undoable step, measures again, and KEEPS the result only if the numbers got better and no new error appeared.
 *      Otherwise the edit is undone and the reason is reported. Thresholds are never loosened to make a fix pass.
 *   4. A fixer that sends the model off the computer (a Space, a cloud GPU) or can spend credits is never run by the loop on its own:
 *      it needs the person's yes (opts.allowRemote) and the Advanced settings behind it.
 *
 * Fixers do their work first and hand back DATA-CARRYING operations (the numbers themselves, checked when applied), so undo, redo, saved
 * versions and Team models replay them without needing the mini app or a network.
 * Pure logic: it runs in Node for the tests (no browser needed).
 */
(function (root) {
  "use strict";
  const Repair = { fixers: [], rules: [], MAX_PER_FINDING: 2, MAX_TOTAL_STEPS: 6 };

  const COSTS = ["free", "tokens", "gpu"];
  /** A fixer: { id, label, fixes: [codes], where: "browser"|"space"|"gpu", cost: "free"|"tokens"|"gpu", licence, sendsModelOut: bool, ready: bool,
   *             measure(model, finding) → numbers, accept(before, after) → { ok, reason }, prepare(api, finding) → Promise<{ ops, say } | { reason }> } */
  Repair.addFixer = function (def) {
    if (!def || !/^[a-z0-9-]+$/.test(def.id || "")) throw new Error("A fixer needs an id (a-z, 0-9, -).");
    if (Repair.fixers.some((f) => f.id === def.id)) return false;
    if (!Array.isArray(def.fixes) || !def.fixes.length) throw new Error("Fixer " + def.id + " must say which finding codes it fixes.");
    if (!COSTS.includes(def.cost)) throw new Error("Fixer " + def.id + ": cost must be free, tokens or gpu.");
    if (!def.licence) throw new Error("Fixer " + def.id + " must name its licence (checked before it ships).");
    if (def.ready !== false && (typeof def.prepare !== "function" || typeof def.measure !== "function" || typeof def.accept !== "function")) throw new Error("A ready fixer needs prepare, measure and accept.");
    Repair.fixers.push({ ready: true, sendsModelOut: def.where === "space" || def.where === "gpu", ...def });
    return true;
  };
  /** A rule looks at the model and returns findings: [{ code, severity: "error"|"warn"|"info", part, message, ... }]. */
  Repair.addRule = function (fn) { if (typeof fn !== "function") throw new Error("A rule is a function (model) → findings."); Repair.rules.push(fn); };

  Repair.inspect = function (model) {
    const out = [];
    if (!model || !Array.isArray(model.parts)) return out;
    for (const rule of Repair.rules) { let r; try { r = rule(model) || []; } catch (e) { r = []; } for (const f of r) if (f && f.code) out.push({ severity: "warn", part: "", message: "", ...f }); }
    return out;
  };
  const keyOf = (f) => f.code + "|" + f.part;

  /** The fixers that could handle a finding, in the order they would be tried: ready ones only, free before token before GPU. */
  Repair.candidates = function (finding, o) {
    o = o || {};
    return Repair.fixers.filter((f) => f.ready && f.fixes.includes(finding.code) && (o.allowRemote || (!f.sendsModelOut && f.cost === "free")))
      .sort((a, b) => COSTS.indexOf(a.cost) - COSTS.indexOf(b.cost));
  };
  /** All registered fixers for a code, including ones not runnable yet (for the list shown to the person). */
  Repair.catalog = function () { return Repair.fixers.map((f) => ({ id: f.id, label: f.label, fixes: f.fixes.slice(), where: f.where, cost: f.cost, licence: f.licence, sendsModelOut: !!f.sendsModelOut, ready: !!f.ready, note: f.note || "" })); };

  function settingsOf() { const S = root.SyokMesh3DSettings; try { return S && S.get ? S.get() : null; } catch (e) { return null; } }
  Repair.autoOn = function () { const s = settingsOf(); return !s || s.autoRepair !== false; };

  /**
   * The automatic loop. api = SyokMesh3D.api(); ctx = { run(ops, say) → boolean }. opts: { manual, allowRemote, only (codes), onStep(msg), getModel }.
   * Returns { skipped?, results: [{ code, part, fixer, status: "kept"|"undone"|"failed"|"skipped", reason }] }. Never throws.
   */
  Repair.auto = async function (api, ctx, opts) {
    opts = opts || {};
    const results = [];
    if (!opts.manual && !Repair.autoOn()) return { skipped: "Auto-repair is turned off in Advanced settings.", results };
    const h = api && api.S && api.S.hist; if (!h) return { skipped: "No model is open.", results };
    const say = (m) => { try { if (opts.onStep) opts.onStep(m); } catch (e) { /* ignore */ } };
    let steps = 0;
    const findings = Repair.inspect(h.model).filter((f) => !opts.only || opts.only.includes(f.code));
    for (const finding of findings) {
      const cands = Repair.candidates(finding, opts).slice(0, Repair.MAX_PER_FINDING);
      if (!cands.length) { results.push({ code: finding.code, part: finding.part, fixer: "", status: "skipped", reason: "No free local fixer for this yet." }); continue; }
      for (const fx of cands) {
        if (steps >= Repair.MAX_TOTAL_STEPS) { results.push({ code: finding.code, part: finding.part, fixer: fx.id, status: "skipped", reason: "Stopped after " + Repair.MAX_TOTAL_STEPS + " repair steps in one run." }); break; }
        const rec = { code: finding.code, part: finding.part, fixer: fx.id, status: "failed", reason: "" };
        results.push(rec);
        let before, prep;
        try { before = fx.measure(h.model, finding); say("Trying " + fx.label + " on “" + finding.part + "”…"); prep = await fx.prepare(api, finding); }
        catch (e) { rec.reason = "Could not run: " + (e && e.message ? e.message : e); continue; }
        if (!prep || !Array.isArray(prep.ops) || !prep.ops.length) { rec.status = "skipped"; rec.reason = (prep && prep.reason) || "Nothing to change."; continue; }
        if (api.S.hist !== h) { rec.reason = "The model was changed while the fixer was working; nothing was applied."; continue; }
        const errsBefore = new Set(Repair.inspect(h.model).filter((f) => f.severity === "error").map(keyOf));
        steps++;
        let ok = false; try { ok = !!ctx.run(prep.ops, prep.say || fx.label); } catch (e) { rec.reason = e.message; continue; }
        if (!ok) { rec.reason = "The edit was refused (see the message in the note bar)."; continue; }
        let after, verdict, newErr = [];
        try { after = fx.measure(h.model, finding); verdict = fx.accept(before, after); newErr = Repair.inspect(h.model).filter((f) => f.severity === "error" && !errsBefore.has(keyOf(f))); }
        catch (e) { verdict = { ok: false, reason: "Could not measure the result: " + e.message }; }
        if (verdict.ok && !newErr.length) { rec.status = "kept"; rec.reason = verdict.reason || "Numbers improved."; rec.before = before; rec.after = after; break; }
        h.undo(); if (api.afterEdit) api.afterEdit("");
        rec.status = "undone"; rec.reason = newErr.length ? "It made a new problem (" + newErr[0].message + "), so it was undone." : (verdict.reason || "It did not improve the numbers, so it was undone.");
        rec.before = before; rec.after = after;
      }
    }
    return { results };
  };

  /** One plain sentence for the note bar. */
  Repair.summary = function (res) {
    if (res.skipped) return res.skipped;
    const kept = res.results.filter((r) => r.status === "kept"), undone = res.results.filter((r) => r.status === "undone"), failed = res.results.filter((r) => r.status === "failed");
    if (!res.results.length) return "Checked: nothing to repair.";
    const bits = [];
    if (kept.length) bits.push(kept.length + " repair" + (kept.length === 1 ? "" : "s") + " kept (" + kept.map((r) => r.fixer + " on “" + r.part + "”: " + r.reason).join("; ") + ")");
    if (undone.length) bits.push(undone.length + " tried and undone (" + undone.map((r) => r.reason).join("; ") + ")");
    if (failed.length) bits.push(failed.length + " could not run (" + failed.map((r) => r.reason).join("; ") + ")");
    const sk = res.results.filter((r) => r.status === "skipped"); if (sk.length && !bits.length) bits.push(sk[0].reason);
    return bits.join(". ") + ".";
  };

  Repair.reset = function () { Repair.fixers.length = 0; Repair.rules.length = 0; };

  if (typeof module !== "undefined" && module.exports) module.exports = Repair;
  root.SyokMesh3DRepair = root.SyokMesh3DRepair || Repair;

  // ====================================================================== browser: the "Check and repair…" menu item
  if (typeof document !== "undefined" && root.SyokMesh3DExt && root.SyokMesh3DExt.add) {
    root.SyokMesh3DExt.add({
      id: "check-and-repair", menu: "Tools", label: "🧰 Check and repair…",
      async run(api, ctx) {
        if (!ctx.needModel()) return;
        const found = Repair.inspect(api.S.hist.model);
        if (!found.length) { api.setNote("Checked: nothing the repair tools can improve right now.", "ok"); return; }
        api.setNote("Checking and repairing…", "");
        const res = await Repair.auto(api, ctx, { manual: true, onStep: (m) => api.setNote(m, "") });
        api.setNote((res.results.some((r) => r.status === "kept") ? "✓ " : "") + Repair.summary(res), res.results.some((r) => r.status === "kept") ? "ok" : "");
      },
    });
  }
})(typeof window !== "undefined" ? window : globalThis);
