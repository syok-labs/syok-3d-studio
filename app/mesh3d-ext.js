/*
 * Syok AI — 🧊 3D Studio extension hook. New features live in their own files (mesh3d-printready.js, mesh3d-editmode.js, ...)
 * and plug into the menus through this one small registry, so several can be built at the same time without touching each
 * other's files. A feature file is loaded after mesh3d-pro-core.js and before mesh3d-pro.js and does:
 *
 *   SyokMesh3DExt.add({ id: "make-printable", menu: "Tools", label: "🖨 Make printable…", run(api, ctx) { ... } });
 *
 *   api  = SyokMesh3D.api()  (S, V, App, toGlb, setNote, render, afterEdit, ...)
 *   ctx  = { run(ops, say), go(tab), needSel(msg), needModel(), tgt(), esc(text) } handed over by mesh3d-pro.js
 *
 * Edits that change the model are registered as ops with SyokMesh3DCore.registerOp (so undo, redo, saved versions and Team
 * models replay them) and are applied with ctx.run([{ op: "name", ... }], "what was done").
 * Pure maths goes in the same file, exported with module.exports so Node tests can run it without a browser.
 */
(function (root) {
  "use strict";
  const Ext = (root.SyokMesh3DExt = root.SyokMesh3DExt || { items: [], acts: {} });
  Ext.add = function (def) {
    if (!def || !/^[a-z0-9-]+$/.test(def.id || "") || typeof def.run !== "function") throw new Error("SyokMesh3DExt.add needs { id (a-z, 0-9, -), run(api, ctx) }");
    if (Ext.acts[def.id]) return false; // already added (a script loaded twice)
    Ext.acts[def.id] = def.run;
    Ext.items.push({ id: def.id, menu: def.menu || "Tools", label: def.label || def.id });
    return true;
  };
  if (typeof module !== "undefined" && module.exports) module.exports = Ext;
})(typeof window !== "undefined" ? window : globalThis);
