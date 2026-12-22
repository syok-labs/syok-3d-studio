/* Syok 3D Studio — autosave and restore.
 * Keeps the current project in this browser's own storage (IndexedDB) a moment after every change, and offers to bring it back
 * after a reload, a closed tab or a power cut. It saves the MODEL as it is now (a GLB), not the undo list.
 * Honest limit: browser storage stays on this computer and browser; clearing site data removes it. Export is the real backup.
 * Loaded by mesh3d.js after the Pro files; nothing here is needed for the Studio to work. */
(function () {
  "use strict";
  const DB = "syok-3d-studio", STORE = "projects", KEEP = 10, EVERY = 2000;
  const api = () => (window.SyokMesh3D && window.SyokMesh3D.api ? window.SyokMesh3D.api() : null);
  let dbp = null, status = "starting", lastPrint = "", pendingPrint = "", busy = false, ids = new WeakMap(), dismissed = false;

  function db() {
    if (dbp) return dbp;
    dbp = new Promise((res, rej) => {
      try {
        const q = indexedDB.open(DB, 1);
        q.onupgradeneeded = () => { q.result.createObjectStore(STORE, { keyPath: "id" }); };
        q.onsuccess = () => res(q.result); q.onerror = () => rej(q.error || new Error("IndexedDB failed")); q.onblocked = () => rej(new Error("IndexedDB blocked"));
      } catch (e) { rej(e); }
    });
    dbp.catch(() => { status = "off"; });
    return dbp;
  }
  const tx = (mode, fn) => db().then((d) => new Promise((res, rej) => { const t = d.transaction(STORE, mode); const r = fn(t.objectStore(STORE)); t.oncomplete = () => res(r && r.result); t.onerror = () => rej(t.error); t.onabort = () => rej(t.error); }));
  const put = (rec) => tx("readwrite", (s) => s.put(rec));
  const getAll = () => tx("readonly", (s) => s.getAll()).then((x) => x || []);
  const del = (id) => tx("readwrite", (s) => s.delete(id));

  /** A cheap fingerprint of the model: changes whenever a part, a size, a colour or the edit list changes. */
  function printOf(S) {
    const m = S && S.hist && S.hist.model; if (!m || !m.parts || !m.parts.length) return "";
    let h = 0; const mix = (v) => { h = (h * 31 + ((v * 1000) | 0)) | 0; };
    for (const p of m.parts) {
      mix(p.pos.length); const step = Math.max(1, Math.floor(p.pos.length / 1500)); for (let i = 0; i < p.pos.length; i += step) mix(p.pos[i]);
      if (p.color) { mix(p.color[0]); mix(p.color[1]); mix(p.color[2]); } mix(p.opacity || 1);
    }
    return m.parts.length + ":" + (S.hist.ops ? S.hist.ops.length : 0) + ":" + h + ":" + (S.name || "");
  }
  const idOf = (hist) => { let id = ids.get(hist); if (!id) { id = "p" + Date.now().toString(36) + Math.random().toString(36).slice(2, 6); ids.set(hist, id); } return id; };

  async function saveNow() {
    const a = api(); if (!a || !a.S.hist || busy) return false;
    busy = true;
    try {
      const S = a.S, hist = S.hist, print = printOf(S); if (!print) return false;
      const glb = await a.toGlb(hist.model); if (S.hist !== hist) return false; // another file was opened while exporting
      const rec = { id: idOf(hist), name: S.name || "Untitled", fileName: S.fileName || "project.glb", savedAt: Date.now(), parts: hist.model.parts.length, size: glb.byteLength, glb };
      await put(rec); lastPrint = print; status = "saved";
      const all = (await getAll()).sort((x, y) => y.savedAt - x.savedAt); for (const old of all.slice(KEEP)) await del(old.id);
      return true;
    } catch (e) { status = "error: " + (e && e.message || e); return false; } finally { busy = false; }
  }

  function tick() {
    const a = api(); if (!a || !a.S.hist) return;
    const p = printOf(a.S); if (!p || p === lastPrint) { pendingPrint = ""; return; }
    if (p === pendingPrint) saveNow(); else pendingPrint = p; // saved once the model has stayed the same for one tick (not mid-drag)
  }

  const ago = (t) => { const s = Math.max(1, Math.round((Date.now() - t) / 1000)); return s < 90 ? s + " seconds ago" : s < 5400 ? Math.round(s / 60) + " minutes ago" : s < 129600 ? Math.round(s / 3600) + " hours ago" : Math.round(s / 86400) + " days ago"; };

  async function restore(rec) {
    const a = api(); if (!a) return;
    await a.openFile(new File([rec.glb], rec.fileName || "project.glb", { type: "model/gltf-binary" }), { open: false });
    a.S.name = rec.name; a.S.view = "edit"; idOf(a.S.hist); ids.set(a.S.hist, rec.id); lastPrint = printOf(a.S); a.render();
    a.setNote("Restored “" + rec.name + "” (saved " + ago(rec.savedAt) + "). Undo history starts fresh from this point.", "ok");
  }

  function banner(rec) {
    if (document.getElementById("m3Restore")) return;
    const b = document.createElement("div"); b.id = "m3Restore"; b.setAttribute("role", "status");
    b.style.cssText = "position:fixed;left:50%;bottom:16px;transform:translateX(-50%);z-index:99999;background:#1f1f23;color:#eee;border:1px solid #7c3aed;border-radius:8px;padding:10px 12px;font:13px system-ui,sans-serif;display:flex;gap:10px;align-items:center;max-width:94vw;box-shadow:0 4px 18px rgba(0,0,0,.5)";
    const t = document.createElement("span"); t.textContent = "Restore your last project “" + rec.name + "” (saved " + ago(rec.savedAt) + ")?";
    const mk = (label, primary, fn) => { const x = document.createElement("button"); x.type = "button"; x.textContent = label; x.style.cssText = "font:13px system-ui;padding:4px 10px;border-radius:6px;cursor:pointer;border:1px solid " + (primary ? "#7c3aed;background:#7c3aed;color:#fff" : "#555;background:#2b2b31;color:#ddd"); x.addEventListener("click", fn); return x; };
    const close = () => { dismissed = true; b.remove(); };
    b.append(t, mk("Restore", true, async () => { close(); try { await restore(rec); } catch (e) { const a = api(); a && a.setNote("Could not restore: " + e.message, "err"); } }), mk("Start fresh", false, close));
    document.body.appendChild(b);
  }

  async function offer() {
    if (dismissed) return;
    try {
      const a = api(); if (!a || a.S.hist) return; // something is already open: never replace it
      const all = (await getAll()).sort((x, y) => y.savedAt - x.savedAt); if (all.length) banner(all[0]);
    } catch (e) { /* storage unavailable: autosave stays off */ }
  }

  function start() {
    if (!window.indexedDB) { status = "off"; return; }
    setInterval(tick, EVERY);
    // Offer the last project once the Studio is up and still empty. Also checked when the tab is shown again.
    setTimeout(offer, 2500); document.addEventListener("visibilitychange", () => { if (!document.hidden) { const a = api(); if (a && !a.S.hist) offer(); } });
    window.addEventListener("pagehide", () => { const a = api(); if (a && printOf(a.S) !== lastPrint) saveNow(); }); // best effort
  }

  window.SyokMesh3DSave = { status: () => status, saveNow, list: () => getAll().then((x) => x.sort((p, q) => q.savedAt - p.savedAt)), restore, remove: del, offer, _printOf: printOf };
  if (document.readyState === "loading") document.addEventListener("DOMContentLoaded", start); else start();
})();
