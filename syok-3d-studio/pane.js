/* Syok 3D Studio standalone page: the left pane (New project, Open a file, From photos, My projects, the account) and the header.
 * On syok-ai.com the top of the page is the header every Syok tool shares (/syok-header.js, not part of this repository). A copy of
 * this page that runs somewhere else does not have that file: it keeps its own top bar, with a button there that shows and hides
 * the pane. Projects are read and opened by /app/mesh3d-save.js, the same way as File ▸ My projects does it. */
(function () {
  "use strict";
  const doc = document, html = doc.documentElement, $ = (id) => doc.getElementById(id);
  const bridge = window.SyokStudioBridge || null;
  const KEY = "syok3d.pane", WIDTH = 240, SOURCE = "https://github.com/syok-labs/syok-3d-studio", HOME = "/syok-3d-studio/";
  const phone = window.matchMedia("(max-width:820px)");
  const esc = (s) => String(s ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
  const svg = (d) => `<svg viewBox="0 0 24 24" width="18" height="18" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true" focusable="false">${d}</svg>`;
  const ICON = {
    plus: svg('<path d="M12 5v14M5 12h14"/>'), folder: svg('<path d="M3 7a2 2 0 012-2h4l2 2h8a2 2 0 012 2v8a2 2 0 01-2 2H5a2 2 0 01-2-2z"/>'),
    photo: svg('<rect x="3" y="5" width="18" height="14" rx="2"/><circle cx="9" cy="10" r="1.6"/><path d="M5 17l5-4 4 3 2-2 3 3"/>'),
    box: svg('<path d="M12 3l8 4.5v9L12 21l-8-4.5v-9z"/><path d="M4 7.5l8 4.5 8-4.5M12 12v9"/>'), down: svg('<path d="M6 9l6 6 6-6"/>'),
    panel: svg('<rect x="3" y="4" width="18" height="16" rx="2.5"/><path d="M9 4v16"/>'),
  };
  const TABS = { edit: "Layout", tools: "Modeling", library: "Library", look: "Colour", animate: "Animation", check: "Print check", generate: "Photos → 3D", astra: "Astra", team: "Team", export: "Export" };

  const Pro = () => window.SyokMesh3DPro, Save = () => window.SyokMesh3DSave;
  const app = () => (window.SyokMesh3D && window.SyokMesh3D.api ? window.SyokMesh3D.api() : null);
  const signedIn = () => { try { return !!(bridge && bridge.signedIn && bridge.signedIn()); } catch { return false; } };
  const signInUrl = () => { try { return (bridge && bridge.signInUrl && bridge.signInUrl()) || "/app/"; } catch { return "/app/"; } };
  let handle = null, projects = [], cloud = [], ready = false;

  // ---------------------------------------------------------------- the pane
  const pane = doc.createElement("aside");
  pane.id = "s3Pane"; pane.className = "s3-pane"; pane.setAttribute("aria-label", "Projects");
  pane.innerHTML = `<div class="s3-acts">
<button type="button" class="s3-row" id="s3New" disabled>${ICON.plus}<span>New project</span></button>
<button type="button" class="s3-row" id="s3Open" disabled>${ICON.folder}<span>Open a file</span></button>
<button type="button" class="s3-row" id="s3Photos" disabled>${ICON.photo}<span>From photos</span></button></div>
<h2 class="s3-h" id="s3Mine">My projects</h2>
<div class="s3-list" id="s3List" role="list" aria-labelledby="s3Mine"><p class="s3-empty">Loading…</p></div>
<button type="button" class="s3-row s3-acct" id="s3Acct" aria-haspopup="true" aria-expanded="false"><span class="s3-av" id="s3Av" aria-hidden="true"></span><span class="s3-nm">Account</span>${ICON.down}</button>`;
  const shade = doc.createElement("div"); shade.className = "s3-shade"; shade.id = "s3Shade"; shade.hidden = true;
  const main = $("sheet-mesh"); doc.body.insertBefore(pane, main); doc.body.insertBefore(shade, main);

  let wide = true, drawer = false;
  try { wide = localStorage.getItem(KEY) !== "off"; } catch { /* storage may be blocked */ }
  const isOpen = () => (phone.matches ? drawer : wide);
  function apply() {
    const on = isOpen();
    html.classList.toggle("s3-pane-on", on && !phone.matches); html.classList.toggle("s3-drawer", on && phone.matches);
    shade.hidden = !(on && phone.matches);
    const b = $("s3Toggle"); if (b) { b.setAttribute("aria-expanded", String(on)); b.title = on ? "Hide the left pane" : "Show the left pane"; b.setAttribute("aria-label", b.title); }
    if (handle) handle.refresh();
  }
  function setOpen(on) {
    if (phone.matches) drawer = on;
    else { wide = on; try { localStorage.setItem(KEY, on ? "on" : "off"); } catch { /* ok */ } }
    apply(); window.dispatchEvent(new Event("resize")); // the editor's areas and the 3D view take the new width
  }
  const toggle = () => setOpen(!isOpen());
  const closeDrawer = () => { if (phone.matches && drawer) setOpen(false); };
  shade.addEventListener("click", closeDrawer);
  doc.addEventListener("keydown", (e) => { if (e.key === "Escape" && phone.matches && drawer && !$("syhAcctMenu") && !$("s3Menu")) { e.preventDefault(); e.stopPropagation(); closeDrawer(); } }, true);
  phone.addEventListener("change", () => { drawer = false; apply(); window.dispatchEvent(new Event("resize")); });

  // ---------------------------------------------------------------- what the buttons do (the editor's own actions)
  const note = (text) => { const a = app(); if (a) a.setNote(text, "err"); };
  /** Before the model on screen is replaced: save it. If it cannot be saved, the person decides. */
  async function safeToReplace() { if (!Save() || (await Save().flush())) return true; return window.confirm("What is on screen could not be saved just now. Go on and lose the unsaved changes?"); }
  async function newProject() { if (!ready) return; closeDrawer(); if (await safeToReplace()) Pro()._act("new"); }
  function openFile() { if (!ready) return; closeDrawer(); if (Save()) Save().flush(); const f = $("m3File"); if (f) f.click(); } // the file window must open inside the click
  function fromPhotos() { if (!ready) return; closeDrawer(); Pro()._go("generate"); }
  async function openProject(it) { closeDrawer(); try { await Save().openItem(it); } catch (e) { note("Could not open it: " + e.message); } }
  $("s3New").addEventListener("click", newProject);
  $("s3Open").addEventListener("click", openFile);
  $("s3Photos").addEventListener("click", fromPhotos);

  // ---------------------------------------------------------------- My projects
  const ago = (t) => { const s = Math.max(0, Math.round((Date.now() - t) / 1000)), n = (v, w) => v + " " + w + (v === 1 ? "" : "s") + " ago"; return s < 60 ? "now" : s < 3600 ? n(Math.floor(s / 60), "minute") : s < 86400 ? n(Math.floor(s / 3600), "hour") : n(Math.floor(s / 86400), "day"); };
  function draw() {
    const box = $("s3List"), cur = Save() ? Save().currentId() : "";
    if (!projects.length) { box.innerHTML = '<p class="s3-empty">Nothing saved yet. Your project is saved after each change.</p>'; return; }
    const had = box.contains(doc.activeElement) ? doc.activeElement.dataset.id : null;
    box.innerHTML = projects.map((p) => `<div role="listitem"><button type="button" class="s3-row s3-proj${p.id === cur ? " on" : ""}" data-id="${esc(p.id)}"${p.id === cur ? ' aria-current="true"' : ""} title="${esc(p.name)}">${ICON.box}<span class="s3-nm">${esc(p.name)}</span><small>${esc(ago(p.savedAt))}</small></button></div>`).join("");
    if (had) { const el = [...box.querySelectorAll("[data-id]")].find((x) => x.dataset.id === had); if (el) el.focus({ preventScroll: true }); }
  }
  $("s3List").addEventListener("click", (e) => { const b = e.target.closest("[data-id]"); if (!b) return; const it = projects.find((p) => p.id === b.dataset.id); if (it) openProject(it); });
  let reading = 0;
  /** Read the list again. The cloud is asked only when it may have changed (`withCloud`). */
  async function refreshList(withCloud) {
    const S = Save(); if (!S) return; const mine = ++reading;
    const local = await S.list().catch(() => []);
    if (mine !== reading) return;
    projects = S.merge(local, cloud); draw();
    if (withCloud && S.cloudOn()) { try { const c = await S.cloudList(); cloud = c; projects = S.merge(await S.list().catch(() => []), cloud); draw(); } catch { /* the cloud is not reachable: this browser's copies stay */ } }
  }
  window.addEventListener("syok3d:saved", (e) => { const what = e.detail; if (what === "delete") cloud = []; refreshList(what === "delete" || what === "cloud"); update(); });
  setInterval(() => { if (!doc.hidden && projects.length) draw(); }, 60000); // the ages move on

  // ---------------------------------------------------------------- the account row
  function account() {
    let ini = ""; try { const a = bridge && bridge.account && bridge.account(); ini = (a && a.initial) || ""; } catch { /* ok */ }
    $("s3Av").textContent = signedIn() ? ini || "✓" : "?";
  }
  function openSettings() { closeDrawer(); const S = window.SyokMesh3DSettings, a = app(); if (S && S.openDialog && a) S.openDialog(a); }
  const help = (what) => doc.dispatchEvent(new CustomEvent("syok3d:help", { detail: what }));
  async function logOut() {
    closeDrawer(); if (Save()) await Save().flush();
    if (handle) return handle.signOut(HOME);
    // without the shared header: the same sign-out, from the account bridge of the Syok site
    const fail = () => { window.location.href = "/app/"; };
    const go = () => (window.SyokRemakeBridge && window.SyokRemakeBridge.signOut ? window.SyokRemakeBridge.signOut(HOME) : fail());
    if (window.SyokRemakeBridge) return go();
    const s = doc.createElement("script"); s.src = "/syok-remake/bridge.js"; s.onload = go; s.onerror = fail; doc.head.appendChild(s);
  }
  function accountItems() {
    return [{ label: "Settings", run: openSettings },
      { label: "Get help", run: () => { closeDrawer(); if (handle) handle.popup("help"); else help("about"); } },
      0,
      signedIn() ? { label: "Log out", run: logOut } : { label: "Sign in", href: signInUrl() }];
  }
  /** The same menu for a copy of the page without the shared header. */
  function ownMenu(btn, items) {
    const old = $("s3Menu"); if (old) { old.close(); return; }
    const m = doc.createElement("div"); m.id = "s3Menu"; m.className = "s3-menu"; m.setAttribute("role", "menu"); m.setAttribute("aria-label", "Account");
    for (const x of items) {
      if (!x) { m.appendChild(doc.createElement("hr")); continue; }
      const n = doc.createElement(x.href ? "a" : "button"); n.textContent = x.label; n.setAttribute("role", "menuitem");
      if (x.href) n.href = x.href; else { n.type = "button"; n.addEventListener("click", () => { close(); x.run(); }); }
      m.appendChild(n);
    }
    doc.body.appendChild(m); btn.setAttribute("aria-expanded", "true");
    const r = btn.getBoundingClientRect(); m.style.left = Math.max(8, r.left) + "px"; m.style.bottom = Math.max(8, window.innerHeight - r.top + 6) + "px";
    function close() { doc.removeEventListener("mousedown", out, true); doc.removeEventListener("keydown", key, true); btn.setAttribute("aria-expanded", "false"); m.remove(); }
    function out(e) { if (!m.contains(e.target) && !btn.contains(e.target)) close(); }
    function key(e) { if (e.key === "Escape") { e.preventDefault(); e.stopPropagation(); close(); btn.focus(); } }
    m.close = close; doc.addEventListener("mousedown", out, true); doc.addEventListener("keydown", key, true);
    m.querySelector("button,a").focus();
  }
  $("s3Acct").addEventListener("click", () => (handle ? handle.menu($("s3Acct"), accountItems()) : ownMenu($("s3Acct"), accountItems())));

  // ---------------------------------------------------------------- the own top bar's button (a copy without the shared header)
  function ownButton() {
    const top = $("blTop"); if (!top || $("s3Toggle")) return;
    const b = doc.createElement("button"); b.type = "button"; b.id = "s3Toggle"; b.className = "s3-tg"; b.innerHTML = ICON.panel; b.setAttribute("aria-controls", "s3Pane");
    b.addEventListener("click", toggle); top.insertBefore(b, top.firstChild); apply();
  }

  // ---------------------------------------------------------------- where the person is
  const tabKey = () => { const a = app(), P = Pro(); if (!a) return "edit"; return a.S.view === "photos" ? "generate" : a.S.view === "shared" ? "team" : (P && P._st && a.S.hist ? P._st.tab : "edit"); };
  const projectName = () => { const a = app(); return (a && a.S.hist && a.S.name) || "New project"; };
  let sig = "";
  function update() {
    const s = [tabKey(), projectName(), Save() ? Save().currentId() : "", Save() ? Save().status() : ""].join("\n");
    if (s === sig) return; sig = s;
    if (handle) handle.refresh();
    draw();
  }

  // ---------------------------------------------------------------- Search Syok: what 3D Studio itself has
  const plain = (s) => String(s || "").replace(/^[^\p{L}\p{N}]+/u, "").replace(/…\s*$/, "").trim();
  function search() {
    const out = [{ t: "New project", s: "3D Studio", run: newProject }, { t: "Open a file", s: "3D Studio", k: "glb gltf obj stl ply import", run: openFile }, { t: "From photos", s: "3D Studio", k: "photos pictures scan", run: fromPhotos }];
    for (const p of projects) out.push({ t: p.name, s: "Project", k: "my projects", run: () => openProject(p) });
    for (const [k, t] of Object.entries(TABS)) out.push({ t, s: "Workspace", k: "tab panel", run: () => { if (ready) Pro()._go(k); } });
    // the tools, shapes, exports and views are the ones in the editor's own menus
    doc.querySelectorAll("#blTop .m3p-menu").forEach((m) => {
      const menu = m.querySelector(".m3p-mb").dataset.menu; if (menu === "Help") return;
      m.querySelectorAll("button.m3p-it").forEach((b) => {
        const small = b.querySelector("small"), t = plain(b.textContent.slice(0, b.textContent.length - (small ? small.textContent.length : 0)));
        if (t && !out.some((x) => x.t === t)) out.push({ t, s: menu, k: menu, run: () => b.click() });
      });
    });
    return out;
  }

  // ---------------------------------------------------------------- the start screen and dialogs keep everything behind them out of reach
  const covers = [$("splash"), $("keys")].filter(Boolean);
  function behind() {
    const on = covers.some((el) => !el.hidden && getComputedStyle(el).display !== "none");
    pane.inert = on; const bar = $("syh"); if (bar) bar.inert = on;
  }
  const watch = new MutationObserver(behind); for (const el of covers) watch.observe(el, { attributes: true, attributeFilter: ["hidden"] });
  watch.observe(html, { attributes: true, attributeFilter: ["data-splash"] });

  // ---------------------------------------------------------------- the shared header, on the Syok site only
  const site = window.SYOK_HEADER_URL || /(^|\.)(syok-ai\.com|pages\.dev)$/.test(location.hostname);
  function mount() {
    handle = window.SyokHeader.mount({
      tool: "3d", name: "3D Studio", theme: "dark", bridge: bridge || undefined,
      vars: { bg: "var(--bl-panel)", side: "var(--bl-panel-2)", tx: "var(--bl-text)", mu: "var(--bl-dim)", ln: "var(--bl-line)", l2: "var(--bl-line-2)", bt: "var(--bl-acc)", btx: "var(--bl-white)" },
      pane: { open: isOpen, toggle, width: () => (phone.matches ? 0 : WIDTH) },
      path: () => { const k = tabKey(); return [{ t: TABS[k] || "Layout", run: ready ? () => Pro()._go(k) : undefined }, { t: projectName() }]; },
      note: () => { const a = app(), s = Save() ? Save().status() : ""; return a && a.S.hist && /^(error|off)/.test(s) ? "Not saved in this browser" : ""; },
      busy: () => !!(Save() && Save().dirty()),
      search,
      lessons: [{ label: "About 3D Studio", run: () => help("about") }],
      help: [{ label: "About 3D Studio", run: () => help("about") }, { label: "Shortcuts", run: () => help("shortcuts") }, { label: "Source code", href: SOURCE }, { label: "Report a problem", href: SOURCE + "/issues/new" }],
    });
    html.classList.remove("syh-wait");
    behind(); window.dispatchEvent(new Event("resize"));
  }
  if (site) {
    html.classList.add("syh-wait"); // at once, so the page's own bar pieces never flash
    const off = () => { html.classList.remove("syh-wait"); window.dispatchEvent(new Event("resize")); };
    const s = doc.createElement("script"); s.src = window.SYOK_HEADER_URL || "/syok-header.js";
    s.onload = () => { try { if (window.SyokHeader) mount(); else off(); } catch (e) { console.error(e); off(); } };
    s.onerror = off; doc.head.appendChild(s);
  }

  account(); apply(); behind();
  window.addEventListener("focus", account); window.addEventListener("storage", account);
  doc.addEventListener("visibilitychange", () => { if (!doc.hidden) { account(); refreshList(true); } });

  // the buttons work once the editor and the saved projects are loaded
  const t0 = Date.now();
  (function wait() {
    const P = Pro();
    if (P && P._act && $("m3Pro") && Save()) {
      ready = true; for (const id of ["s3New", "s3Open", "s3Photos"]) $(id).disabled = false;
      // every change of panel or project is drawn through these two, so the header's path follows from them
      for (const name of ["renderSide", "afterScene"]) { const orig = P[name]; if (typeof orig === "function") P[name] = function () { const r = orig.apply(this, arguments); queueMicrotask(update); return r; }; }
      ownButton(); update(); refreshList(true);
      if (bridge && bridge.ready && signedIn()) bridge.ready().then(() => { account(); refreshList(true); });
      return;
    }
    if (Date.now() - t0 < 30000) setTimeout(wait, 60); else $("s3List").innerHTML = '<p class="s3-empty">The editor could not finish loading. Reload the page to try again.</p>';
  })();
})();
