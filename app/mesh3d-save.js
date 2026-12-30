/* Syok 3D Studio — autosave and restore.
 * Keeps the current project in this browser's own storage (IndexedDB) a moment after every change, and offers to bring it back
 * after a reload, a closed tab or a power cut. It saves the MODEL as it is now (a GLB), not the undo list.
 * When the person is signed in it also keeps a copy in their OWN Cloudflare R2 bucket (folder "3D Studio", through the personal Worker's
 * /v1/store route), so a project survives clearing the browser or changing computer. Cloud files are open by their random link only.
 * Every project is kept, here and in the cloud: nothing is removed because there are many. A project whose cloud copy is missing or older
 * (saved while signed out, or the tab closed too soon) is copied there later, one at a time. Only when the browser itself has no space left
 * does a browser copy go, and only one that is safely in the person's cloud.
 * Honest limit: browser storage stays on this computer and browser; clearing site data removes it. Export is the real backup.
 * Loaded by mesh3d.js after the Pro files; nothing here is needed for the Studio to work. */
(function () {
  "use strict";
  const DB = "syok-3d-studio", STORE = "projects", EVERY = 2000, FOLDER = "3D Studio", CLOUD_EVERY = 10000;
  const api = () => (window.SyokMesh3D && window.SyokMesh3D.api ? window.SyokMesh3D.api() : null);
  let cloudStatus = "off", cloudRec = null, cloudBusy = false, cloudAt = 0, dbp = null, status = "starting", lastPrint = "", pendingPrint = "", busy = false, ids = new WeakMap(), dismissed = false, backAt = 0, backDone = false, backTurn = 0, backSkip = new Set(), gone = new Set();

  function db() {
    if (dbp) return dbp;
    dbp = new Promise((res, rej) => {
      try {
        // On syok-ai.com the database name carries the signed-in account (SyokScope), so two people on one browser never see each other's last project. The standalone page has no SyokScope: its account bridge gives the same name.
        const by = [window.SyokScope, window.SyokStudioBridge].find((x) => x && x.dbName);
        Promise.resolve(by ? by.dbName(DB) : DB).then((name) => {
          const q = indexedDB.open(name, 1);
          q.onupgradeneeded = () => { q.result.createObjectStore(STORE, { keyPath: "id" }); };
          q.onsuccess = () => res(q.result); q.onerror = () => rej(q.error || new Error("IndexedDB failed")); q.onblocked = () => rej(new Error("IndexedDB blocked"));
        }).catch(rej);
      } catch (e) { rej(e); }
    });
    dbp.catch(() => { status = "off"; });
    return dbp;
  }
  const tx = (mode, fn) => db().then((d) => new Promise((res, rej) => { const t = d.transaction(STORE, mode); const r = fn(t.objectStore(STORE)); t.oncomplete = () => res(r && r.result); t.onerror = (e) => rej((e.target && e.target.error) || t.error); t.onabort = () => rej(t.error || new Error("the save was stopped")); }));
  const put = (rec) => tx("readwrite", (s) => s.put(rec));
  /** Every saved project without its model (the list can be long, and a model many megabytes): read one at a time. The model: read(id). */
  const getAll = () => { const out = []; return tx("readonly", (s) => { s.openCursor().onsuccess = (e) => { const c = e.target.result; if (!c) return; const r = Object.assign({}, c.value); delete r.glb; out.push(r); c.continue(); }; }).then(() => out); };
  const read = (id) => tx("readonly", (s) => s.get(id));
  const del = (id) => tx("readwrite", (s) => s.delete(id));
  /** Notes on a saved project that this very version of it is in the cloud. */
  const markCloud = (id, savedAt) => tx("readwrite", (s) => { s.get(id).onsuccess = (e) => { const r = e.target.result; if (r && r.savedAt === savedAt) { r.cloudFor = savedAt; s.put(r); } }; });
  const unmark = (id) => tx("readwrite", (s) => { s.get(id).onsuccess = (e) => { const r = e.target.result; if (r) { delete r.cloudFor; s.put(r); } }; });
  /** Save in this browser. When the browser says it is full, browser copies that are safely in the cloud make room, oldest first; nothing else ever does. */
  async function putRoom(rec) {
    try { return await put(rec); } catch (e) {
      if (!e || e.name !== "QuotaExceededError") throw e;
      let inCloud = []; try { if (cloudOn()) inCloud = await cloudList(); } catch { /* not reachable: nothing can be given up */ }
      for (const old of (await getAll()).sort((x, y) => x.savedAt - y.savedAt)) {
        if (old.id === rec.id || old.cloudFor !== old.savedAt || !inCloud.some((c) => c.id === old.id)) continue;
        await del(old.id); const a = api(); if (a) a.setNote("This browser is full. “" + old.name + "” is now kept only in your cloud; it stays in My projects.", "ok");
        try { return await put(rec); } catch (e2) { if (!e2 || e2.name !== "QuotaExceededError") throw e2; }
      }
      throw new Error("this browser has no space left. Delete a project you no longer need in My projects, or export this one");
    }
  }

  /** A cheap fingerprint of the model: changes whenever a part, a size, a colour or the edit list changes. */
  function mixText(mix, s) { mix(s.length); const step = Math.max(1, Math.floor(s.length / 64)); for (let i = 0; i < s.length; i += step) mix(s.charCodeAt(i)); for (let i = Math.max(0, s.length - 64); i < s.length; i++) mix(s.charCodeAt(i)); } // (a picture: spread samples and its end, where a PNG keeps its checksum)
  function printOf(S) {
    const m = S && S.hist && S.hist.model; if (!m || !m.parts || !m.parts.length) return "";
    let h = 0; const mix = (v) => { h = (h * 31 + ((v * 1000) | 0)) | 0; };
    for (const p of m.parts) {
      mix(p.pos.length); const step = Math.max(1, Math.floor(p.pos.length / 1500)); for (let i = 0; i < p.pos.length; i += step) mix(p.pos[i]);
      if (p.color) { mix(p.color[0]); mix(p.color[1]); mix(p.color[2]); } mix(p.opacity || 1); mix(p.metal || 0); mix(p.rough || 0);
      if (p.map) mixText(mix, p.map); if (p.maps) for (const k of ["normal", "mr", "emissive", "ao"]) { mix(p.maps[k] ? 1 : 2); if (p.maps[k]) mixText(mix, p.maps[k]); }
      for (const v of [p.normalScale, p.aoStrength, ...(p.emissive || [])]) mix(v === undefined ? -1 : v);
    }
    return m.parts.length + ":" + (S.hist.ops ? S.hist.ops.length : 0) + ":" + h + ":" + (S.name || "");
  }
  const idOf = (hist) => { let id = ids.get(hist); if (!id) { id = "p" + Date.now().toString(36) + Math.random().toString(36).slice(2, 6); ids.set(hist, id); } return id; };


  // ---------------------------------------------------------------- cloud copy (the person's own R2 bucket)
  const appObj = () => { const a = api(); return a && a.App; };
  function cloudOn() { try { const A = appObj(); return !!(A && A.apiRaw && A.workerUrl && A.workerUrl()); } catch { return false; } }
  const NAME_RE = /^(.*)__(p[a-z0-9]+)(?: \(\d+\))?\.glb$/;
  async function cloudList() {
    const r = await appObj().apiRaw("/v1/store/files"); if (!r.ok) throw new Error("cloud list failed (" + r.status + ")");
    const j = await r.json(); const out = [];
    for (const f of j.files || []) { if (f.kind === "folder" || f.folder !== FOLDER) continue; const m = NAME_RE.exec(f.name); if (m) out.push({ id: m[2], name: m[1].replace(/_/g, " ").trim() || "Untitled", fid: f.id, url: f.url, size: f.size, savedAt: f.createdAt }); }
    return out.sort((x, y) => y.savedAt - x.savedAt);
  }
  const cloudDel = async (fid) => { const r = await appObj().apiRaw("/v1/store/files/" + fid, { method: "DELETE" }); if (!r.ok && r.status !== 404) throw new Error("cloud delete failed (" + r.status + ")"); };
  /** Tells the page that the saved projects (or how saving went) changed, so a list on screen can be read again. */
  const changed = (what) => { try { window.dispatchEvent(new CustomEvent("syok3d:saved", { detail: what })); } catch { /* no window events: nothing to tell */ } };
  /** Puts one project in the cloud and removes its older files there (one file for each project: the newest). Two tabs can do this at the same time, so only an OLDER file is ever removed. */
  async function upload(rec) {
    const safe = String(rec.name || "Untitled").replace(/[^\w .-]+/g, "_").trim().slice(0, 40) || "Untitled";
    const r = await appObj().apiRaw("/v1/store/files?folder=" + encodeURIComponent(FOLDER) + "&name=" + encodeURIComponent(safe + "__" + rec.id + ".glb"), { method: "PUT", headers: { "Content-Type": "model/gltf-binary" }, body: rec.glb });
    if (!r.ok) { const j = await r.json().catch(() => ({})); throw Object.assign(new Error(j.message || j.error || "HTTP " + r.status), { status: r.status }); }
    const up = (await r.json()).file; if (!up || !up.id) throw new Error("the cloud did not confirm the file");
    if (gone.has(rec.id)) { await cloudDel(up.id); return; } // the person deleted it while it was on its way
    await markCloud(rec.id, rec.savedAt);
    const all = await cloudList(), me = all.find((f) => f.fid === up.id);
    if (me) for (const f of all) if (f.id === rec.id && f.fid !== up.id && f.savedAt < me.savedAt) await cloudDel(f.fid);
  }
  async function cloudSaveNow() {
    const rec = cloudRec; if (!rec || cloudBusy || !cloudOn()) return false;
    cloudBusy = true;
    try {
      await upload(rec); if (cloudRec === rec) cloudRec = null; cloudAt = Date.now();
      cloudStatus = "saved"; changed("cloud"); return true;
    } catch (e) { if (e && e.status === 413) { backSkip.add(rec.id); if (cloudRec === rec) cloudRec = null; } /* too big for the cloud: trying again cannot help, and the others must still go */ cloudStatus = "error: " + (e && e.message || e); return false; } finally { cloudBusy = false; }
  }
  function backAgain() { backTurn++; backDone = false; }
  /** Is this very version in the cloud already? The cloud's clock and this computer's can differ, so a file from around the same time counts only when it is also exactly as big. */
  const sameInCloud = (c, m) => c.id === m.id && (c.savedAt >= m.savedAt + 600000 || (c.savedAt >= m.savedAt - 600000 && c.size === m.size));
  /** Saved projects whose cloud copy is missing or older: the newest one of them is copied now. Stops for this visit when all are there, or when the cloud refuses. */
  async function cloudCatchUp() {
    if (cloudRec || cloudBusy || backDone || !cloudOn()) return false;
    cloudBusy = true; backAt = Date.now(); const turn = backTurn; // (work that comes in while this runs makes it a new turn: then this run may not say that all is done)
    const run = async () => {
      const wait = (await getAll()).filter((r) => r.cloudFor !== r.savedAt && !backSkip.has(r.id)).sort((x, y) => y.savedAt - x.savedAt);
      if (!wait.length) { if (turn === backTurn) backDone = true; return false; }
      const inCloud = await cloudList();
      for (const m of wait) {
        if (inCloud.some((c) => sameInCloud(c, m))) { await markCloud(m.id, m.savedAt); continue; }
        const rec = await read(m.id); if (!rec || !rec.glb) continue;
        try { await upload(rec); } catch (e) { if (e && e.status === 413) { backSkip.add(m.id); continue; } /* this one is too big for the cloud: the others still go */ throw e; }
        changed("cloud"); return true;
      }
      return false;
    };
    try { return navigator.locks ? await navigator.locks.request("syok-3d-cloud", { ifAvailable: true }, (l) => (l ? run() : false)) : await run(); }
    catch (e) { backDone = true; cloudStatus = "error: " + (e && e.message || e); return false; } finally { cloudBusy = false; }
  }
  function cloudTick() {
    if (cloudBusy || !cloudOn()) return;
    if (cloudRec) { if (Date.now() - cloudAt >= CLOUD_EVERY) cloudSaveNow(); } else if (Date.now() - backAt >= 5000) cloudCatchUp();
  }

  async function saveNow() {
    const a = api(); if (!a || !a.S.hist || busy) return false;
    busy = true;
    try {
      const S = a.S, hist = S.hist, print = printOf(S); if (!print) return false;
      const SH = window.SyokMesh3DShare; if (SH) await SH.settle(S); // where the model comes from is kept with the project
      let glb = await a.toGlb(hist.model, true); if (S.hist !== hist) return false; // another file was opened while exporting
      const from = SH ? SH.info(S) : null; if (from) glb = SH.stamp(glb, from); // inside the file too: the cloud copy is only the file
      const rec = { id: idOf(hist), name: S.name || "Untitled", fileName: S.fileName || "project.glb", savedAt: Date.now(), parts: hist.model.parts.length, size: glb.byteLength, glb }; if (from) Object.assign(rec, { source: from.engine, ask: from.ask, origin: from.origin }, from.uses ? { uses: from.uses } : {});
      await putRoom(rec); lastPrint = print; status = "saved"; cloudRec = rec;
      changed("local");
      return true;
    } catch (e) { status = "error: " + (e && e.message || e); changed("error"); return false; } finally { busy = false; }
  }

  function tick() {
    const a = api(); if (!a || !a.S.hist) return;
    const p = printOf(a.S); if (!p || p === lastPrint) { pendingPrint = ""; return; }
    if (p === pendingPrint) saveNow(); else pendingPrint = p; // saved once the model has stayed the same for one tick (not mid-drag)
  }

  const ago = (t) => { const s = Math.max(1, Math.round((Date.now() - t) / 1000)); return s < 90 ? s + " seconds ago" : s < 5400 ? Math.round(s / 60) + " minutes ago" : s < 129600 ? Math.round(s / 3600) + " hours ago" : Math.round(s / 86400) + " days ago"; };

  async function restore(rec) {
    const a = api(); if (!a) return;
    if (!rec.glb && !rec.url) { const full = await read(rec.id); if (!full || !full.glb) throw new Error("it is no longer saved in this browser"); rec = full; }
    if (!rec.glb && rec.url) { const r = await fetch(rec.url); if (!r.ok) throw new Error("could not download it from your cloud (" + r.status + ")"); rec = Object.assign({}, rec, { glb: await r.arrayBuffer(), fileName: (rec.name || "project") + ".glb" }); }
    await a.openFile(new File([rec.glb], rec.fileName || "project.glb", { type: "model/gltf-binary" }), { open: false });
    a.S.name = rec.name; a.S.view = "edit"; if (window.SyokMesh3DShare) window.SyokMesh3DShare.restored(a.S, rec); idOf(a.S.hist); ids.set(a.S.hist, rec.id); lastPrint = printOf(a.S); a.render();
    a.setNote("Restored “" + rec.name + "” (saved " + ago(rec.savedAt) + "). Undo history starts fresh from this point.", "ok");
  }

  // The offer belongs to 3D Studio: in the main app this file loads with the whole app, so the offer must wait until the 3D Studio sheet is
  // really open (it used to pop up on every page and cover the message box). On the standalone page there is no sheet: always in view.
  const studioInView = () => { const sh = document.getElementById("sheet-mesh"); return !sh || sh.classList.contains("open"); };
  function banner(rec) {
    if (document.getElementById("m3Restore") || !studioInView()) return;
    const b = document.createElement("div"); b.id = "m3Restore"; b.setAttribute("role", "status");
    b.style.cssText = "position:fixed;left:50%;top:56px;transform:translateX(-50%);z-index:99999;background:#1f1f23;color:#eee;border:1px solid #7c3aed;border-radius:8px;padding:10px 12px;font:13px system-ui,sans-serif;display:flex;gap:10px;align-items:center;max-width:94vw;box-shadow:0 4px 18px rgba(0,0,0,.5)";
    const t = document.createElement("span"); t.textContent = "Restore your last project “" + rec.name + "” (saved " + ago(rec.savedAt) + ")?";
    const mk = (label, primary, fn) => { const x = document.createElement("button"); x.type = "button"; x.textContent = label; x.style.cssText = "font:13px system-ui;padding:4px 10px;border-radius:6px;cursor:pointer;border:1px solid " + (primary ? "#7c3aed;background:#7c3aed;color:#fff" : "#555;background:#2b2b31;color:#ddd"); x.addEventListener("click", fn); return x; };
    const close = () => { dismissed = true; b.remove(); };
    b.append(t, mk("Restore", true, async () => { close(); try { await restore(rec); } catch (e) { const a = api(); a && a.setNote("Could not restore: " + e.message, "err"); } }), mk("Start fresh", false, close));
    document.body.appendChild(b);
  }

  async function offer() {
    if (dismissed || !studioInView()) return;
    try {
      const a = api(); if (!a || a.S.hist) return; // something is already open: never replace it
      const all = (await getAll().catch(() => [])).sort((x, y) => y.savedAt - x.savedAt);
      let cloud = []; if (cloudOn()) cloud = await Promise.race([cloudList(), new Promise((_, no) => setTimeout(() => no(new Error("slow")), 4000))]).catch(() => []);
      const best = [all[0], cloud[0]].filter(Boolean).sort((x, y) => y.savedAt - x.savedAt)[0]; if (best && !(api() && api().S.hist)) banner(best);
    } catch (e) { /* storage unavailable: autosave stays off */ }
  }


  // ---------------------------------------------------------------- My projects
  /** Every saved project, newest first: this browser's copies and, when `cloud` is given, the cloud's, one row for each project. */
  function merge(local, cloud) {
    const byId = new Map(); for (const r of local) byId.set(r.id, { id: r.id, name: r.name, savedAt: r.savedAt, local: r }); for (const c of cloud) { const x = byId.get(c.id) || { id: c.id, name: c.name, savedAt: c.savedAt }; x.cloud = c; if (!x.local || c.savedAt > x.savedAt) { x.savedAt = Math.max(x.savedAt || 0, c.savedAt); } byId.set(c.id, x); }
    return [...byId.values()].sort((x, y) => y.savedAt - x.savedAt);
  }
  /** Is there something on screen that is not saved yet (so leaving or replacing it would lose work)? An untouched New project is not work. */
  function dirty() {
    const a = api(); if (!a || !a.S.hist) return false; const S = a.S, h = S.hist;
    if (S.name === "New project" && !h.ops.length && !h.undone.length && h.model.parts.length === 1) return false;
    return printOf(S) !== lastPrint;
  }
  /** Save what is on screen now if it is not saved yet. false = it could not be saved. */
  async function flush() {
    for (let i = 0; i < 50 && busy; i++) await new Promise((res) => setTimeout(res, 100)); // a save already running finishes first
    return dirty() ? saveNow() : true;
  }
  const currentId = () => { const a = api(); return a && a.S.hist ? ids.get(a.S.hist) || "" : ""; };
  /** Open one row of the list. The one way a saved project is opened (the My projects window and the page's left pane): it asks first
   *  when something is on screen, and saves what has not been saved yet. false = the person said no. */
  async function openItem(it) {
    const a = api(); if (a && a.S.hist) {
      if (!window.confirm("Open “" + it.name + "”? What is on screen now is already saved and stays in My projects.")) return false;
      if (!(await flush()) && !window.confirm("What is on screen could not be saved just now. Open “" + it.name + "” anyway and lose the unsaved changes?")) return false;
    }
    const here = it.local && (!it.cloud || it.local.savedAt >= it.cloud.savedAt) && (!it.cloud || (await read(it.id)));
    const src = here ? it.local : Object.assign({ name: it.name, id: it.id }, it.cloud);
    await restore(src); const offerBox = document.getElementById("m3Restore"); if (offerBox) { dismissed = true; offerBox.remove(); }
    changed("open"); return true;
  }
  /** Deletes a project everywhere. The cloud is asked again first: a copy may have arrived after the list was drawn. */
  async function erase(it) {
    let inCloud = it.cloud ? [it.cloud] : [];
    if (cloudOn()) { try { inCloud = (await cloudList()).filter((c) => c.id === it.id); } catch (e) { if (it.cloud || (it.local && it.local.cloudFor)) throw e; } }
    gone.add(it.id); // from here a copy that is still on its way removes itself
    try { for (const c of inCloud) await cloudDel(c.fid); if (it.local) await del(it.id); }
    catch (e) { gone.delete(it.id); if (it.local) await unmark(it.id).catch(() => undefined); backAgain(); throw e; } // it was not deleted after all: it gets its cloud copy (again)
    if (cloudRec && cloudRec.id === it.id) cloudRec = null;
    const a = api(); if (a && a.S.hist && ids.get(a.S.hist) === it.id) { lastPrint = printOf(a.S); ids.delete(a.S.hist); } // still on screen: when it is changed again it is a new project
  }
  async function openList() {
    document.getElementById("m3Projects") && document.getElementById("m3Projects").remove();
    const o = document.createElement("div"); o.id = "m3Projects"; o.setAttribute("role", "dialog"); o.setAttribute("aria-label", "My projects");
    o.style.cssText = "position:fixed;inset:0;z-index:99998;background:rgba(0,0,0,.55);display:flex;align-items:center;justify-content:center;font:13px system-ui,sans-serif";
    const box = document.createElement("div"); box.style.cssText = "background:#1f1f23;color:#eee;border:1px solid #444;border-radius:10px;padding:14px;width:min(560px,94vw);max-height:80vh;overflow:auto";
    o.appendChild(box); document.body.appendChild(o); o.addEventListener("click", (e) => { if (e.target === o) o.remove(); });
    const btn = (label, fn, hot) => { const x = document.createElement("button"); x.type = "button"; x.textContent = label; x.style.cssText = "font:13px system-ui;padding:3px 9px;border-radius:6px;cursor:pointer;border:1px solid " + (hot ? "#7c3aed;background:#7c3aed;color:#fff" : "#555;background:#2b2b31;color:#ddd"); x.addEventListener("click", fn); return x; };
    async function paint() {
      box.textContent = ""; const h = document.createElement("div"); h.style.cssText = "display:flex;justify-content:space-between;align-items:center;margin-bottom:8px"; const t = document.createElement("b"); t.textContent = "My projects"; h.append(t, btn("Close", () => o.remove())); box.appendChild(h);
      const note = document.createElement("div"); note.style.cssText = "color:#aaa;margin-bottom:8px"; note.textContent = "Loading…"; box.appendChild(note);
      const local = await getAll().catch(() => []); let cloud = [], cloudMsg = "";
      if (cloudOn()) { try { cloud = await cloudList(); } catch (e) { cloudMsg = "Your cloud could not be reached just now (" + e.message + "). Showing this browser's copies only."; } } else cloudMsg = "Not signed in, so only this browser's copies are shown. Sign in to also keep a copy in your own cloud.";
      const rows = merge(local, cloud);
      note.textContent = rows.length ? "Saved automatically after each change. Opening one starts a fresh undo history." : "Nothing saved yet. Your project is saved automatically after each change.";
      for (const it of rows) {
        const row = document.createElement("div"); row.className = "m3-proj"; row.style.cssText = "display:flex;gap:8px;align-items:center;padding:6px 0;border-top:1px solid #333";
        const name = document.createElement("div"); name.style.cssText = "flex:1;min-width:0"; const nm = document.createElement("div"); nm.textContent = it.name; nm.style.cssText = "overflow:hidden;text-overflow:ellipsis;white-space:nowrap"; const sub = document.createElement("div"); sub.style.cssText = "color:#999;font-size:12px"; sub.textContent = ago(it.savedAt) + " · " + [it.local ? "this browser" : "", it.cloud ? "your cloud" : ""].filter(Boolean).join(" + "); name.append(nm, sub);
        row.append(name, btn("Open", async () => { try { if (await openItem(it)) o.remove(); } catch (e) { note.textContent = "Could not open it: " + e.message; } }, true),
          btn("Delete", async () => { if (!window.confirm("Delete “" + it.name + "” from " + [it.local ? "this browser" : "", it.cloud ? "your cloud" : ""].filter(Boolean).join(" and ") + "? This cannot be undone.")) return; try { await erase(it); changed("delete"); await paint(); } catch (e) { note.textContent = "Could not delete: " + e.message; } }));
        box.appendChild(row);
      }
      const foot = document.createElement("div"); foot.style.cssText = "color:#999;font-size:12px;margin-top:10px"; foot.textContent = (cloudMsg ? cloudMsg + " " : /^error/.test(cloudStatus) ? "The last copy to your cloud did not work (" + cloudStatus.slice(7) + "); it is tried again on your next visit or change. " : "") + (rows.length ? rows.length + (rows.length === 1 ? " project. " : " projects. ") : "") + "All of them are kept until you delete them, in this browser and, when you are signed in, in your own cloud (Cloudflare R2, folder “" + FOLDER + "”). Export is still the safest backup."; box.appendChild(foot);
    }
    await paint();
  }

  function start() {
    if (!window.indexedDB) { status = "off"; return; }
    setInterval(tick, EVERY); setInterval(cloudTick, 3000);
    // Offer the last project once the Studio is up and still empty. Also checked when the tab is shown again.
    const sheet = document.getElementById("sheet-mesh");
    if (sheet && typeof MutationObserver === "function") new MutationObserver(() => { const b = document.getElementById("m3Restore"); if (!studioInView()) { if (b) b.remove(); } else offer(); }).observe(sheet, { attributes: true, attributeFilter: ["class"] });
    setTimeout(offer, 2500); document.addEventListener("visibilitychange", () => { if (!document.hidden) { const a = api(); if (a && !a.S.hist) offer(); } });
    window.addEventListener("pagehide", () => { const a = api(); if (a && printOf(a.S) !== lastPrint) saveNow(); }); // best effort
  }

  window.SyokMesh3DSave = { status: () => status, cloudStatus: () => cloudStatus, cloudOn, cloudList, cloudSaveNow, openList, openItem, erase, merge, dirty, flush, currentId, saveNow, list: () => getAll().then((x) => x.sort((p, q) => q.savedAt - p.savedAt)), restore, remove: del, read, cloudCatchUp, offer, _printOf: printOf, _again: backAgain };
  if (document.readyState === "loading") document.addEventListener("DOMContentLoaded", start); else start();
})();
