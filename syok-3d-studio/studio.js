/* Syok 3D Studio standalone page: boots the editor full-window with the "blender" layout, and runs the splash screen.
 * The editor itself is /app/mesh3d-core.js + /app/mesh3d.js (which loads the Pro files); the layout is /app/mesh3d-blender.js;
 * the account bridge is /syok-3d-studio/bridge.js (window.SyokStudioBridge). Nothing here edits a model. */
(function () {
  "use strict";
  const $ = (id) => document.getElementById(id);
  const bridge = window.SyokStudioBridge || {};
  const SPLASH = "syok3d.splash";
  const signedIn = () => { try { return !!(bridge.signedIn && bridge.signedIn()); } catch { return false; } };
  // what the layout (app/mesh3d-blender.js) asks the page: signed in? where to sign in? the account's first letter
  window.SyokMesh3DBlender = {
    signedIn,
    signInUrl: () => { try { return (bridge.signInUrl && bridge.signInUrl()) || "/app/"; } catch { return "/app/"; } },
    account: () => { try { const a = bridge.account && bridge.account(); return a && typeof a === "object" ? a : { initial: typeof a === "string" ? a : "" }; } catch { return {}; } },
  };
  const M = window.SyokMesh3D;
  if (!M) { const b = $("boot"); if (b) b.textContent = "3D Studio could not load. Check your connection and reload the page."; return; }
  M.init(bridge);
  // The Team room (shared models) is Syok app code served at /app/team.js, not part of this repository: load it only for a
  // signed-in person, once the account is known; if it is not there (a copy of this page outside syok-ai.com), Team stays off.
  if (bridge.ready && bridge.signedIn && bridge.signedIn()) bridge.ready().then(() => { if (window.SyokTeam) return; const s = document.createElement("script"); s.src = "/app/team.js"; s.onload = () => { try { window.SyokTeam && window.SyokTeam.init({ api: bridge.api, apiRaw: bridge.apiRaw, showToast: bridge.showToast, workerUrl: bridge.workerUrl }); recent(); } catch { /* Team stays off */ } }; s.onerror = () => {}; document.head.appendChild(s); });

  // ------------------------------------------------------------- start the editor when its Pro files have arrived
  let ready = false; const readyFns = [];
  const whenReady = (f) => (ready ? f() : readyFns.push(f));
  const t0 = Date.now();
  (function wait() {
    const P = window.SyokMesh3DPro, ok = P && P.layout && P._act && window.SyokAstra;
    if (ok || Date.now() - t0 > 20000) {
      M.onOpen(); // draws the Blender layout (or, if the Pro files never came, the plain screen)
      ready = !!(P && P._act && document.getElementById("m3Pro"));
      const note = $("splLoad");
      if (ready) { for (const id of ["splNew", "splOpen", "splPhotos"]) $(id).disabled = false; if (note) note.hidden = true; readyFns.splice(0).forEach((f) => f()); recent(); }
      else if (note) note.textContent = "The editor could not finish loading. Reload the page to try again.";
      return;
    }
    setTimeout(wait, 40);
  })();

  // ------------------------------------------------------------- splash
  const splash = $("splash"), keys = $("keys");
  const dismissed = () => { try { return localStorage.getItem(SPLASH) === "off"; } catch { return false; } };
  let lastFocus = null;
  function openDialog(el) { lastFocus = document.activeElement; el.hidden = false; $("sheet-mesh").inert = true; const f = el.querySelector("button:not(:disabled),a[href]"); if (f) f.focus(); }
  function closeDialog(el) { el.hidden = true; if (splash.hidden && keys.hidden) $("sheet-mesh").inert = false; if (lastFocus && lastFocus.isConnected) try { lastFocus.focus(); } catch { /* ok */ } }
  const splashOpen = () => !splash.hidden && getComputedStyle(splash).display !== "none";
  function closeSplash(remember) {
    if (remember === undefined) remember = $("splOff").checked;
    try { if (remember) localStorage.setItem(SPLASH, "off"); } catch { /* ok */ }
    splash.hidden = true; document.documentElement.setAttribute("data-splash", "off");
    if (keys.hidden) $("sheet-mesh").inert = false;
    if (lastFocus && lastFocus.isConnected) try { lastFocus.focus(); } catch { /* ok */ }
  }
  if (dismissed()) { splash.hidden = true; } else { $("sheet-mesh").inert = true; lastFocus = null; }
  function showSplash() { document.documentElement.removeAttribute("data-splash"); splash.hidden = false; $("splOff").checked = false; openDialog(splash); }
  $("splGo").addEventListener("click", () => closeSplash());
  $("splNew").addEventListener("click", () => { closeSplash(); window.SyokMesh3DPro._act("new"); });
  $("splOpen").addEventListener("click", () => { closeSplash(); const f = $("m3File"); if (f) f.click(); });
  $("splPhotos").addEventListener("click", () => { closeSplash(); window.SyokMesh3DPro._go("generate"); });
  $("splKeys").addEventListener("click", () => openDialog(keys));
  $("keysClose").addEventListener("click", () => closeDialog(keys));
  document.addEventListener("keydown", (e) => {
    const t = document.activeElement; if (document.getElementById("syhDlg") || (t && t.closest && t.closest("#syh"))) return; // the shared header and its pop-ups handle their own keys
    if (e.key === "Escape") { if (!keys.hidden) { e.preventDefault(); e.stopPropagation(); closeDialog(keys); } else if (splashOpen()) { e.preventDefault(); e.stopPropagation(); closeSplash(false); } }
    if (e.key === "Tab") { const d = !keys.hidden ? keys : splashOpen() ? splash : null; if (!d) return; const f = [...d.querySelectorAll("button:not(:disabled),a[href],input")].filter((x) => x.offsetParent !== null); if (!f.length) return; const first = f[0], last = f[f.length - 1]; if (e.shiftKey && document.activeElement === first) { e.preventDefault(); last.focus(); } else if (!e.shiftKey && document.activeElement === last) { e.preventDefault(); first.focus(); } else if (!d.contains(document.activeElement)) { e.preventDefault(); first.focus(); } }
  }, true);
  // a file dropped on the splash opens straight away
  splash.addEventListener("dragover", (e) => e.preventDefault());
  splash.addEventListener("drop", (e) => { e.preventDefault(); const f = e.dataTransfer && e.dataTransfer.files && e.dataTransfer.files[0]; if (f) { closeSplash(); whenReady(() => M.openFile(f).catch((err) => { const n = $("m3Msg"); if (n) n.textContent = err.message; })); } });
  document.addEventListener("syok3d:help", (e) => { if (e.detail === "about") showSplash(); else if (e.detail === "shortcuts") openDialog(keys); });

  // recent shared models (the Team room), only when signed in and the room is available
  async function recent() {
    try {
      if (!signedIn() || !window.SyokTeam) return;
      const a = M.api(); await a.loadShared(); const list = (M._state().sharedList || []).slice(0, 5); if (!list.length) return;
      const ul = $("splRecentList"); ul.innerHTML = "";
      for (const m of list) { const li = document.createElement("li"), b = document.createElement("button"); b.type = "button"; b.className = "spl-act"; b.textContent = m.name || m.file; b.addEventListener("click", () => { closeSplash(); M.openShared(m.id).catch(() => {}); }); li.appendChild(b); ul.appendChild(li); }
      $("splRecent").hidden = false;
    } catch { /* no recent list: the column stays hidden */ }
  }
})();
