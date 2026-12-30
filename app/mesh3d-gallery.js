/* Syok 3D Studio: the community gallery, a full-area window over the Studio. Visitors look, search and open a model page with a
 * turning 3D view; signed-in people can star and Remix (open a copy and say in one sentence what to change).
 * The server (/v1/community3d) keeps a small card for each model; the file is checked HERE as well: its SHA-256 is worked out in
 * this browser and compared with the card before anything opens it. Everything the server says is put on screen with textContent.
 * Nothing is paid or started by itself. While the gallery is closed, visitors see no button at all.
 * Two jobs can start on the Syok Community page or in My shared models: Remix with the sentence already written, and "Fix it for me" on
 * the person's own work that was sent back. Both open the work, take its picture and fill in the sentence. Nobody presses Make but the person.
 * window.SyokMesh3DGallery = { open(id?), close(), refresh(), fix(id) }
 */
(function () {
  "use strict";
  const BASE = "/v1/community3d", SITE = "https://syok-ai.com/3d/", CC = "https://creativecommons.org/licenses/by/4.0/";
  const ID = /^[a-z0-9]{20,40}$/, SHA = /^[0-9a-f]{64}$/, MAX_FILE = 30 * 1024 * 1024;
  const CATS = ["animals", "vehicles", "people", "toys", "home", "game"];
  const CAT_WORD = { animals: "Animals", vehicles: "Vehicles", people: "People", toys: "Toys", home: "Home", game: "Game" };
  const KINDS = [["copied", "It copies someone else's work"], ["unsafe", "It is unsafe or not suitable"], ["private", "It shows a private person or private details"], ["brand", "It uses a brand or logo without permission"], ["other", "Something else"]];
  const ROWS = [["trending", "Trending"], ["new", "New"], ["featured", "Featured"]];

  const api = () => (window.SyokMesh3D && window.SyokMesh3D.api ? window.SyokMesh3D.api() : null);
  const $ = (id) => document.getElementById(id);
  const st = { front: null, box: null, body: null, stack: [], seq: 0, cat: "", q: "", view: null, renderers: 0, pics: new Map(), back: null, inert: [], timer: 0, watch: null, opening: false };

  // ---------------------------------------------------------------- small helpers
  /** el("button", {class, text, onclick, ...attributes}, ...children). Text only ever goes in as text. */
  function el(tag, props, ...kids) {
    const n = document.createElement(tag);
    for (const [k, v] of Object.entries(props || {})) {
      if (v === undefined || v === null || v === false) continue;
      if (k === "text") n.textContent = v; else if (k === "class") n.className = v; else if (/^on/.test(k)) n.addEventListener(k.slice(2), v); else n.setAttribute(k, v === true ? "" : v);
    }
    for (const c of kids) if (c) n.append(c);
    return n;
  }
  const button = (text, onclick, cls, more) => el("button", Object.assign({ type: "button", class: "gl-btn" + (cls ? " " + cls : ""), text, onclick }, more));
  const str = (v) => (typeof v === "string" ? v : "");
  const num = (v) => (Number.isFinite(Number(v)) ? Math.max(0, Math.floor(Number(v))) : 0);
  const reduced = () => !!(window.matchMedia && window.matchMedia("(prefers-reduced-motion: reduce)").matches);
  const plural = (n, w) => n + " " + w + (n === 1 ? "" : "s");

  /** One call to the server. The server's own plain sentence is the error. */
  async function call(path, init) {
    const a = api(); if (!a || !a.App || !a.App.apiRaw) throw new Error("The Studio is not ready yet. Try again in a moment.");
    let r; try { r = await a.App.apiRaw(BASE + path, init); } catch { throw new Error("No answer. Check your connection and try again."); }
    return r;
  }
  async function json(path, init) {
    const r = await call(path, init), j = await r.json().catch(() => null);
    if (!r.ok || !j || j.ok === false) { const e = new Error(str(j && j.message) || "The gallery did not answer (" + r.status + "). Try again."); e.status = r.status; throw e; }
    return j;
  }
  const post = (path, body) => json(path, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body || {}) });

  function signedIn() {
    try {
      const b = window.SyokStudioBridge; if (b && b.signedIn) return !!b.signedIn();
      const a = api(); if (a && a.App && a.App.signedIn) return !!a.App.signedIn();
    } catch { /* ok */ }
    return true; // inside the Syok app a person is signed in; if not, the server says 401 and the offer is shown then
  }
  /** The address as it is, with only ?model changed. Other parts are kept letter for letter. */
  function addressWith(id) {
    const parts = window.location.search.slice(1).split("&").filter((p) => p && p !== "model" && p.indexOf("model=") !== 0);
    if (id) parts.push("model=" + id);
    return window.location.pathname + (parts.length ? "?" + parts.join("&") : "") + window.location.hash;
  }
  function setAddress(id) { try { const next = addressWith(id); if (next !== window.location.pathname + window.location.search + window.location.hash) window.history.replaceState(window.history.state, "", next); } catch { /* ok */ } }
  const askedModel = (() => { try { const v = new URLSearchParams(window.location.search).get("model"); return v && ID.test(v) ? v : ""; } catch { return ""; } })();
  function signInHref(id) {
    try { const b = window.SyokStudioBridge; if (b && b.signInUrl) return b.signInUrl(addressWith(id)); } catch { /* ok */ }
    return "/app/";
  }
  async function fingerprint(buf) {
    if (!window.crypto || !window.crypto.subtle) throw new Error("This browser cannot check the file's fingerprint, so it was not opened.");
    return Array.from(new Uint8Array(await window.crypto.subtle.digest("SHA-256", buf)), (x) => x.toString(16).padStart(2, "0")).join("");
  }
  /** A shared model must hold everything itself: a GLB that names files elsewhere would make this browser fetch them. */
  function selfContained(buf) {
    const d = new DataView(buf);
    if (buf.byteLength < 20 || d.getUint32(0, true) !== 0x46546c67 || d.getUint32(16, true) !== 0x4e4f534a) return false;
    const len = d.getUint32(12, true); if (len > buf.byteLength - 20) return false;
    let j; try { j = JSON.parse(new TextDecoder().decode(new Uint8Array(buf, 20, len))); } catch { return false; }
    return [...(j.buffers || []), ...(j.images || [])].every((x) => !x || x.uri === undefined || String(x.uri).indexOf("data:") === 0);
  }
  /** The model's file, only if it is exactly the one on the card. */
  async function fetchFile(card) {
    if (!SHA.test(str(card.sha256))) throw new Error("This model has no fingerprint, so it was not opened.");
    const r = await call("/m/" + card.id + "/file");
    if (!r.ok) { const j = await r.json().catch(() => null); throw new Error(str(j && j.message) || "The file could not be fetched (" + r.status + "). Try again later."); }
    if (Number(r.headers.get("content-length") || 0) > MAX_FILE) throw new Error("This file is too large, so it was not opened.");
    const buf = await r.arrayBuffer();
    if (buf.byteLength > MAX_FILE) throw new Error("This file is too large, so it was not opened.");
    if ((await fingerprint(buf)) !== card.sha256) { const e = new Error("This file is not the one that was checked (its fingerprint is different), so it was not opened. Please use Report to tell us."); e.wrong = true; throw e; }
    if (!selfContained(buf)) throw new Error("This file is not a complete 3D model (it points to other files), so it was not opened.");
    return buf;
  }

  // ---------------------------------------------------------------- pictures
  /** A card's picture: a web address is used as it is; a path on the gallery server is fetched (that adds the sign-in). */
  function picture(path, img, holder) {
    const none = () => { img.remove(); holder.classList.add("gl-nopic"); };
    if (/^https:\/\//.test(path) || /^blob:|^data:image\//.test(path)) { img.onerror = none; img.src = path; return; }
    if (path.indexOf(BASE + "/") !== 0) return none();
    const load = () => {
      let p = st.pics.get(path);
      if (!p) { p = call(path.slice(BASE.length)).then((r) => { if (!r.ok) throw new Error("no picture"); return r.blob(); }).then((b) => URL.createObjectURL(b)); st.pics.set(path, p); p.catch(() => st.pics.delete(path)); }
      p.then((u) => { img.onerror = none; img.src = u; }, none);
    };
    if (!window.IntersectionObserver) return load();
    if (!st.watch) st.watch = new IntersectionObserver((list) => { for (const e of list) if (e.isIntersecting) { st.watch.unobserve(e.target); const f = e.target.syokLoad; if (f) f(); } });
    holder.syokLoad = load; st.watch.observe(holder);
  }
  function dropPictures() { if (st.watch) { st.watch.disconnect(); st.watch = null; } for (const p of st.pics.values()) p.then((u) => URL.revokeObjectURL(u), () => {}); st.pics = new Map(); }

  // ---------------------------------------------------------------- the window
  const CSS = `#m3Gallery{position:fixed;left:0;right:0;bottom:0;top:var(--s3-top,0px);z-index:880;display:flex;flex-direction:column;background:var(--bl-bg,#1d1d1d);color:var(--bl-text,#d9d9d9);font:13px/1.45 system-ui,-apple-system,"Segoe UI",Roboto,Arial,sans-serif;text-align:left}
#m3Gallery *{box-sizing:border-box}#m3Gallery [hidden]{display:none!important}
#m3Gallery :focus-visible{outline:2px solid var(--bl-acc-2,#a78bfa);outline-offset:2px}
.gl-top{display:flex;flex-wrap:wrap;gap:6px 10px;align-items:center;padding:6px 12px;background:var(--bl-head,#3d3d3d);border-bottom:1px solid var(--bl-line,#1a1a1a);flex:none}
.gl-top h1{margin:0;font-size:13.5px;font-weight:600;color:var(--bl-white,#fff)}
.gl-top form{flex:1 1 180px;display:flex;gap:6px;max-width:460px;margin:0;min-width:0}
#m3Gallery input,#m3Gallery textarea{font:inherit;font-size:13px;background:var(--bl-field,#1d1d1d);color:var(--bl-text,#d9d9d9);border:1px solid var(--bl-line-2,#4a4a4a);border-radius:3px;padding:3px 8px;min-width:0}
.gl-top input{flex:1;height:26px}
.gl-sp{flex:1}
.gl-btn{display:inline-flex;align-items:center;justify-content:center;gap:5px;min-height:26px;margin:0;padding:2px 10px;border:0;border-radius:3px;background:var(--bl-line-2,#4a4a4a);color:var(--bl-text,#d9d9d9);font:inherit;font-size:12.5px;cursor:pointer;text-decoration:none}
.gl-btn:hover:not(:disabled){background:var(--bl-hover,#5a5a5a)}.gl-btn:disabled{opacity:.45;cursor:default}
.gl-btn.go{background:var(--bl-acc,#7c3aed);color:#fff}.gl-btn.go:hover:not(:disabled){background:var(--bl-sel,#4b2e99)}
.gl-btn.big{min-height:36px;padding:4px 26px;font-size:13.5px;font-weight:600}
.gl-link{border:0;background:none;padding:0;margin:0;color:var(--bl-acc-2,#a78bfa);font:inherit;cursor:pointer;text-decoration:underline;text-align:left;overflow-wrap:anywhere}
#m3Gallery a{color:var(--bl-acc-2,#a78bfa)}#m3Gallery a.gl-btn{color:#fff}
.gl-chips{display:flex;gap:4px;flex-wrap:wrap;margin:0 0 10px}
.gl-chips .gl-btn{border-radius:13px}.gl-chips .gl-btn[aria-pressed="true"]{background:var(--bl-acc,#7c3aed);color:#fff}
.gl-body{flex:1;min-height:0;overflow:auto;padding:12px}
.gl-wrap{max-width:1120px;margin:0 auto}
.gl-body h2{margin:14px 0 6px;font-size:13.5px;font-weight:600;color:var(--bl-white,#fff);overflow-wrap:anywhere}
.gl-head{display:flex;gap:8px;align-items:center;margin:14px 0 6px}.gl-head h2{margin:0}
.gl-grid{display:grid;grid-template-columns:repeat(auto-fill,minmax(150px,1fr));gap:8px;margin:0;padding:0}
.gl-row{display:grid;grid-auto-flow:column;grid-auto-columns:minmax(150px,180px);gap:8px;overflow-x:auto;padding:3px}
.gl-card{display:flex;flex-direction:column;gap:2px;min-width:0;margin:0;padding:0 0 6px;border:1px solid var(--bl-line-2,#4a4a4a);border-radius:6px;background:var(--bl-panel,#303030);color:inherit;font:inherit;font-size:12.5px;text-align:left;cursor:pointer;overflow:hidden}
.gl-card:hover{border-color:var(--bl-acc-2,#a78bfa)}
.gl-pic{display:block;width:100%;aspect-ratio:1;background:var(--bl-view,#3a3a3a);position:relative}
.gl-pic img{width:100%;height:100%;object-fit:contain;display:block}
.gl-pic.gl-nopic::after{content:"No picture";position:absolute;inset:0;display:grid;place-items:center;color:var(--bl-dim,#9a9a9a);font-size:12px}
.gl-card b,.gl-card small{display:block;padding:0 8px;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
.gl-card b{margin-top:4px;font-weight:600}.gl-card small{color:var(--bl-dim,#9a9a9a);font-size:12px}
.gl-strip{display:flex;flex-wrap:wrap;gap:6px 12px;align-items:center;padding:8px 10px;border:1px solid var(--bl-line-2,#4a4a4a);border-left:3px solid var(--bl-acc,#7c3aed);border-radius:3px;background:var(--bl-panel,#303030)}
.gl-strip span{flex:1 1 200px;min-width:0;overflow-wrap:anywhere}
.gl-month{max-width:220px}
.gl-month.gl-start{max-width:150px}
.gl-model{display:grid;grid-template-columns:minmax(0,1.25fr) minmax(0,1fr);gap:14px;margin-top:8px}
.gl-stage{position:relative;aspect-ratio:1;max-height:70vh;width:100%;background:var(--bl-view,#3a3a3a);border-radius:6px;overflow:hidden}
.gl-stage>img{width:100%;height:100%;object-fit:contain;display:block}
.gl-stage canvas{position:absolute;inset:0;width:100%;height:100%;display:block;touch-action:none;cursor:grab}
.gl-turn{position:absolute;right:8px;bottom:8px;z-index:1}
.gl-info{min-width:0;display:flex;flex-direction:column;gap:8px;align-items:flex-start}
.gl-info h2{margin:0}.gl-info p{margin:0;overflow-wrap:anywhere;max-width:100%}
.gl-acts{display:flex;flex-wrap:wrap;gap:6px;align-items:center}
.gl-dim{color:var(--bl-dim,#9a9a9a)}.gl-err{color:var(--bl-err,#f08a8a)}.gl-ok{color:var(--bl-ok,#8fd69c)}
.gl-credit{width:100%;padding:6px 8px;border:1px solid var(--bl-line-2,#4a4a4a);border-radius:3px;background:var(--bl-panel,#303030);overflow-wrap:anywhere}
.gl-box{width:100%;padding:8px 10px;border:1px solid var(--bl-acc,#7c3aed);border-radius:6px;background:var(--bl-panel,#303030);display:flex;flex-direction:column;gap:6px;align-items:flex-start}
.gl-box fieldset{border:0;margin:0;padding:0;display:flex;flex-direction:column;gap:4px}.gl-box legend{padding:0 0 4px;font-weight:600}
.gl-box label{display:flex;gap:6px;align-items:center;min-height:22px}.gl-box textarea{width:100%;min-height:56px;resize:vertical}
.gl-more{display:flex;justify-content:center;margin:12px 0}
.gl-flag{display:inline-block;margin-left:4px;padding:0 6px;border-radius:8px;background:var(--bl-line,#1a1a1a);color:#f4c56a;font-size:11px;white-space:nowrap}
#m3Pro .gl-entry{flex:none;align-self:center;margin:0 4px}
#m3Pro button.gl-entry{height:22px;padding:0 9px;border:0;border-radius:4px;background:var(--bl-acc,#7c3aed);color:#fff;font:inherit;font-size:12px;cursor:pointer;white-space:nowrap}
@media (max-width:760px){.gl-model{grid-template-columns:minmax(0,1fr)}.gl-stage{max-height:56vh}.gl-body{padding:8px}.gl-grid{grid-template-columns:repeat(auto-fill,minmax(136px,1fr))}.gl-top form{order:5;flex:1 0 100%;max-width:none}.gl-btn{min-height:30px}.gl-btn.big{min-height:40px;flex:1}.gl-info .gl-acts{width:100%}}`;
  function ensureCss() { if ($("m3gl-style")) return; const s = el("style", { id: "m3gl-style", text: CSS }); document.head.appendChild(s); }

  function build() {
    ensureCss();
    const search = el("input", { type: "search", id: "glSearch", placeholder: "Search models", "aria-label": "Search models", maxlength: "60", autocomplete: "off" });
    const form = el("form", { role: "search", onsubmit: (e) => { e.preventDefault(); runSearch(); } }, search, el("button", { type: "submit", class: "gl-btn", text: "Search" }));
    search.addEventListener("input", () => { clearTimeout(st.timer); st.timer = setTimeout(runSearch, 400); });
    const flag = el("span", { class: "gl-flag", id: "glFlag", text: "Not open yet", hidden: true });
    st.body = el("div", { class: "gl-body", id: "glBody" });
    st.box = el("div", { id: "m3Gallery", role: "dialog", "aria-modal": "true", "aria-label": "Community gallery" },
      el("div", { class: "gl-top" }, el("h1", { text: "Community gallery" }), flag, form, el("span", { class: "gl-sp" }),
        button("Review", () => { const r = window.SyokMesh3DReview; if (r) { close(); r.open(); } }, "", { id: "glReview", hidden: true }),
        button("Yearly awards", () => go({ page: "awards", year: new Date().getFullYear() }), "", { id: "glAwards" }),
        button("Close", close, "", { id: "glClose" })),
      st.body);
    // keys pressed in the gallery stay here: Ctrl+Z, Delete and paste must not change the model behind it
    for (const k of ["keydown", "keyup", "paste", "drop", "dragover"]) st.box.addEventListener(k, (e) => { if (k === "drop" || k === "dragover") e.preventDefault(); e.stopPropagation(); });
    document.body.appendChild(st.box);
  }
  function runSearch() {
    clearTimeout(st.timer); if (!st.box) return; const q = $("glSearch").value.trim();
    const now = st.stack[st.stack.length - 1] || {};
    if (q === st.q && now.page === (q || st.cat ? "list" : "home")) return;
    st.q = q; browse();
  }
  /** Home, or the list when a search or a category is chosen. */
  function browse() { st.stack = [{ page: "home" }]; if (st.q || st.cat) st.stack.push({ page: "list", sort: "new" }); show(); }
  function escape(e) {
    if (!st.box) return;
    if (e.target === document.body) e.stopPropagation(); // nothing has the focus: the Studio behind must still not hear Ctrl+Z and the like
    if (e.key !== "Escape") return;
    e.preventDefault(); e.stopPropagation();
    const form = st.box.querySelector("#glReport"); if (form) { form.remove(); const b = $("glReportBtn"); if (b) b.focus(); return; }
    if (st.stack.length > 1) back(); else close();
  }

  /** Open the gallery, or one model's page. */
  async function open(id) {
    const want = typeof id === "string" && ID.test(id) ? id : "";
    if (!st.box) {
      st.back = document.activeElement;
      // a start screen in front of the Studio would keep the keyboard to itself: close it first
      if (leaveSplash()) st.back = null;
      build();
      st.inert = ["sheet-mesh", "s3Pane"].map($).filter((n) => n && !n.contains(st.box)).map((n) => { const was = n.inert; n.inert = true; return [n, was]; });
      window.addEventListener("keydown", escape, true);
      st.cat = ""; st.q = ""; st.stack = [{ page: "home" }];
    }
    if (want) st.stack = [{ page: "home" }, { page: "model", id: want }];
    // on a touch screen a focused search box would bring up the keyboard over the gallery
    (window.matchMedia("(pointer: coarse)").matches ? $("glClose") : $("glSearch")).focus();
    await show();
  }
  function close() {
    if (!st.box) return;
    st.seq++; clearTimeout(st.timer); stopView(); dropPictures();
    window.removeEventListener("keydown", escape, true);
    for (const [n, was] of st.inert) n.inert = was;
    st.inert = []; st.box.remove(); st.box = null; st.body = null; st.stack = []; setAddress("");
    const b = st.back; st.back = null; if (b && b.isConnected && b.focus) b.focus();
  }
  function go(state) { st.stack.push(state); return show(); }
  function back() { if (st.stack.length > 1) st.stack.pop(); return show(); }
  async function refresh() { st.front = null; await check(); if (st.box) await show(); }

  /** Draws the page on top of the stack. A page that was left while it was loading draws nothing. */
  async function show() {
    if (!st.box) return;
    const my = ++st.seq, s = st.stack[st.stack.length - 1], live = () => my === st.seq && !!st.box;
    stopView(); if (st.watch) { st.watch.disconnect(); st.watch = null; }
    setAddress(s.page === "model" ? s.id : "");
    const wrap = el("div", { class: "gl-wrap" });
    const had = st.box.contains(document.activeElement) && document.activeElement !== $("glSearch") && document.activeElement !== $("glClose") && document.activeElement !== $("glAwards");
    st.body.textContent = ""; st.body.appendChild(wrap); st.body.scrollTop = 0;
    if (s.page === "home" || s.page === "list") wrap.appendChild(chips());
    else wrap.appendChild(button("← Back", back, "", { id: "glBack" }));
    if (had) { const f = wrap.querySelector("#glBack") || wrap.querySelector('.gl-chips [aria-pressed="true"]'); if (f) f.focus(); }
    const wait = el("p", { class: "gl-dim", role: "status", text: "Loading…" }); wrap.appendChild(wait);
    try {
      if (!st.front) await check();
      if (!live()) return;
      if (!st.front) throw new Error("The gallery could not be reached. Check your connection and try again.");
      $("glReview").hidden = !(st.front.founder && window.SyokMesh3DReview); // (Syok's reviewer only; the server refuses everybody else)
      $("glFlag").hidden = st.front.open !== false || !st.front.founder;
      if (st.front.open === false && !st.front.founder) { wait.textContent = "The gallery is not open yet."; return; }
      await PAGES[s.page](wrap, s, live, wait);
    } catch (e) {
      if (!live()) return;
      wait.className = "gl-err"; wait.textContent = e.message; if (!wait.isConnected) wrap.appendChild(wait);
      wrap.appendChild(button("Try again", () => { st.front = null; show(); }, "", { id: "glRetry" }));
    }
  }
  function chips() {
    const cats = st.front && Array.isArray(st.front.categories) && st.front.categories.length ? st.front.categories.filter((c) => typeof c === "string") : CATS;
    const box = el("div", { class: "gl-chips", role: "group", "aria-label": "Categories" });
    for (const c of ["", ...cats]) box.appendChild(button(c ? CAT_WORD[c] || c : "All", () => { st.cat = c; browse(); }, "", { "aria-pressed": String(st.cat === c), "data-cat": c }));
    return box;
  }
  const cards = (list) => (Array.isArray(list) ? list.filter((c) => c && ID.test(str(c.id))) : []);
  function card(c, cls, press) {
    const holder = el("span", { class: "gl-pic" }), img = el("img", { alt: "", loading: "lazy" }); holder.appendChild(img);
    const maker = str(c.maker && c.maker.name) || "Unknown maker";
    const b = el("button", { type: "button", class: "gl-card" + (cls ? " " + cls : ""), "data-id": c.id, "aria-label": str(c.name) + " by " + maker + ", " + plural(num(c.stars), "star"), onclick: press || (() => go({ page: "model", id: c.id })) },
      holder, el("b", { text: str(c.name) }), el("small", { text: "by " + maker }), el("small", { text: "★ " + num(c.stars) }));
    picture(str(c.picture), img, holder);
    return b;
  }
  const grid = (list) => { const g = el("div", { class: "gl-grid" }); for (const c of list) g.appendChild(card(c)); return g; };
  /** Cards with "Load more". `path(cursor)` gives the address of a page. */
  async function paged(wrap, path, live, empty, first) {
    const g = el("div", { class: "gl-grid", id: "glList" }), note = el("p", { class: "gl-dim", role: "status" }), foot = el("div", { class: "gl-more" });
    let next = null, seen = 0;
    const add = (j) => { for (const c of cards(j.items)) { g.appendChild(card(c)); seen++; } next = str(j.next) || null; note.textContent = seen ? "" : empty; more.hidden = !next; };
    const more = button("Load more", async () => {
      more.disabled = true; note.className = "gl-dim"; note.textContent = "Loading…";
      try { const j = await json(path(next)); if (live()) add(j); } catch (e) { if (live()) { note.className = "gl-err"; note.textContent = e.message; } }
      more.disabled = false;
    }, "", { id: "glMore" });
    foot.appendChild(more);
    const j = first || (await json(path(null))); if (!live()) return;
    wrap.append(g, note, foot); add(j);
  }

  const PAGES = {
    async home(wrap, s, live, wait) {
      const f = await json("/"); if (!live()) return; st.front = f; wait.remove();
      const old = wrap.querySelector(".gl-chips"), had = old.contains(document.activeElement), fresh = chips();
      old.replaceWith(fresh); if (had) { const b = fresh.querySelector('[aria-pressed="true"]'); if (b) b.focus(); }
      const t = f.theme;
      if (t && str(t.title)) {
        const until = t.until ? new Date(t.until) : null, date = until && !isNaN(until) ? " Until " + until.toLocaleDateString("en-GB", { day: "numeric", month: "short" }) + "." : "";
        wrap.appendChild(el("div", { class: "gl-strip", id: "glTheme" }, el("span", {}, el("b", { text: "This week: " + str(t.title) + ". " }), document.createTextNode(str(t.words) + date)), button("Make one", () => makeOne(t), "go", { id: "glMake" })));
      }
      if (f.month && ID.test(str(f.month.id))) { wrap.appendChild(el("h2", { text: "Model of the month" })); wrap.appendChild(card(f.month, "gl-month")); }
      let any = false;
      for (const [key, words] of ROWS) {
        const list = cards(f.rows && f.rows[key]); if (!list.length) continue; any = true;
        const all = button("See all", () => go({ page: "list", sort: key }), "", { "data-all": key, "aria-label": "See all " + words.toLowerCase() + " models" });
        wrap.appendChild(el("div", { class: "gl-head" }, el("h2", { text: words }), all));
        const row = el("div", { class: "gl-row", "data-row": key }); for (const c of list) row.appendChild(card(c)); wrap.appendChild(row);
      }
      wrap.appendChild(any ? el("div", { class: "gl-more" }, button("Browse all models", () => go({ page: "list", sort: "new" }), "", { id: "glAll" })) : el("p", { class: "gl-dim", text: "No models here yet." }));
    },
    async list(wrap, s, live, wait) {
      const q = st.q, cat = st.cat, path = (cursor) => "/list?sort=" + s.sort + (cat ? "&category=" + encodeURIComponent(cat) : "") + (q ? "&q=" + encodeURIComponent(q) : "") + (cursor ? "&cursor=" + encodeURIComponent(cursor) : "");
      const first = await json(path(null)); if (!live()) return; wait.remove();
      const what = (ROWS.find((r) => r[0] === s.sort) || ROWS[1])[1];
      wrap.appendChild(el("h2", { id: "glTitle", text: q ? "Results for “" + q + "”" : cat ? CAT_WORD[cat] || cat : what + " models" }));
      await paged(wrap, path, live, q ? "Nothing matched. Try another word." : "No models here yet.", first);
    },
    async maker(wrap, s, live, wait) {
      const j = await json("/maker/" + encodeURIComponent(s.pub)); if (!live()) return; wait.remove();
      const m = j.maker || {};
      wrap.appendChild(el("h2", { id: "glTitle", text: str(m.name) || "Maker" }));
      if (str(m.about)) wrap.appendChild(el("p", { text: m.about }));
      const list = cards(j.items);
      wrap.appendChild(list.length ? grid(list) : el("p", { class: "gl-dim", text: "No models here yet." }));
    },
    async awards(wrap, s, live, wait) {
      const j = await json("/awards?year=" + s.year); if (!live()) return; wait.remove();
      wrap.appendChild(el("div", { class: "gl-head" }, el("h2", { id: "glTitle", text: "Awards " + s.year }),
        button("← " + (s.year - 1), () => { s.year--; show(); }, "", { id: "glYearBack" }), s.year < new Date().getFullYear() ? button(s.year + 1 + " →", () => { s.year++; show(); }, "", { id: "glYearOn" }) : null));
      const g = el("div", { class: "gl-grid" });
      for (const a of Array.isArray(j.awards) ? j.awards : Array.isArray(j.items) ? j.items : []) {
        const c = a && (a.model || a.card || a); if (!c || !ID.test(str(c.id))) continue;
        const cat = str(a.category || a.award);
        g.appendChild(el("div", {}, el("p", { class: "gl-dim", text: CAT_WORD[cat] || cat }), card(c)));
      }
      wrap.appendChild(g.children.length ? g : el("p", { class: "gl-dim", text: "No awards for " + s.year + " yet." }));
    },
    model: modelPage,
  };

  // ---------------------------------------------------------------- the model page
  async function modelPage(wrap, s, live, wait) {
    const j = await json("/m/" + s.id); if (!live()) return; wait.remove();
    const c = j.model; if (!c || c.id !== s.id) throw new Error("That model was not found.");
    const name = str(c.name), makerName = str(c.maker && c.maker.name) || "Unknown maker", makerId = str(c.maker && c.maker.id);
    const stage = el("div", { class: "gl-stage gl-pic" }), img = el("img", { alt: "Picture of " + name }); stage.appendChild(img);
    picture(str(c.picture), img, stage);
    const fileMsg = el("p", { class: "gl-dim", id: "glFileMsg", role: "status", text: "Loading the 3D file…" });
    const msg = el("p", { id: "glMsg", role: "status" }), say = (text, kind) => { msg.textContent = text; msg.className = kind === "err" ? "gl-err" : kind === "ok" ? "gl-ok" : "gl-dim"; };
    const offer = el("div", {});
    const needSignIn = (why) => {
      offer.textContent = "";
      const link = el("a", { class: "gl-btn go", id: "glSignIn", href: signInHref(c.id), text: "Sign in to Syok AI" });
      offer.appendChild(el("div", { class: "gl-box" }, el("span", { text: "Sign in to " + why + " this model. Looking around needs no account." }), link)); link.focus();
    };
    // the file: fetched and checked once for this page; a failed try is tried again on the next press
    let file = null, refused = false;
    const getFile = () => {
      if (!file) { file = fetchFile(c); file.catch((e) => { if (e.wrong) { refused = true; remix.disabled = studio.disabled = true; } else file = null; }); }
      return file;
    };

    let starred = c.starred === true, stars = num(c.stars);
    const count = el("span", { id: "glCount" });
    const paintStar = () => { count.textContent = plural(stars, "star") + " · " + num(c.remixes) + (num(c.remixes) === 1 ? " remix" : " remixes"); star.textContent = starred ? "★ Starred" : "☆ Star"; star.setAttribute("aria-pressed", String(starred)); };
    const star = button("☆ Star", async () => {
      if (!signedIn()) return needSignIn("star");
      star.disabled = true; say("");
      try { const r = await post("/m/" + c.id + "/star", { on: !starred }); starred = r.starred === true; stars = num(r.stars); if (live()) paintStar(); }
      catch (e) { if (e.status === 401) needSignIn("star"); else say(e.message, "err"); }
      star.disabled = !!c.mine;
    }, "", { id: "glStar", disabled: !!c.mine, title: c.mine ? "You made this one" : null });

    const openIt = async (isRemix) => {
      if (refused || st.opening) return;
      if (isRemix && !signedIn()) return needSignIn("remix");
      st.opening = true; remix.disabled = studio.disabled = true; say("Checking the file…");
      try {
        const buf = await getFile(); if (!live()) return;
        if (!(await openInStudio(c, buf))) { say(""); return; }
        if (isRemix) { post("/m/" + c.id + "/remix").catch(() => {}); close(); await toEngine(c, makerName); }
        else { close(); const a = api(); a.setNote("Opened “" + name + "” by " + makerName + ". If you share it, keep the credit: " + str(c.credit), "ok"); }
      } catch (e) { if (live()) say(e.message, "err"); else { const a = api(); if (a) a.setNote(e.message, "err"); } }
      finally { st.opening = false; remix.disabled = studio.disabled = refused; }
    };
    const remix = button("Remix", () => openIt(true), "go big", { id: "glRemix" });
    const studio = button("Open in Studio", () => openIt(false), "", { id: "glOpen" });
    // Only while a model is open: this one goes beside it, as one step that Undo takes back.
    const Com = window.SyokMesh3DCommunity, adds = Com && Com.place && api().S.hist ? button("Add to my model", async () => { close(); await Com.place(c); }, "", { id: "glAdd", title: "Puts it beside the model you have open" }) : null;

    const copy = async (text, done) => {
      try { await navigator.clipboard.writeText(text); say(done, "ok"); }
      catch { say("Your browser did not allow copying. Copy this: " + text); }
    };
    const report = button("Report", () => {
      const old = wrap.querySelector("#glReport"); if (old) { old.remove(); return; }
      const set = el("fieldset", {}, el("legend", { text: "What is wrong with this model?" }));
      for (const [k, words] of KINDS) set.appendChild(el("label", {}, el("input", { type: "radio", name: "glKind", value: k }), el("span", { text: words })));
      const words = el("textarea", { maxlength: "500", "aria-label": "Tell us more (optional)", placeholder: "Tell us more (optional)" });
      const note = el("span", { class: "gl-err", role: "alert" });
      const send = el("button", { type: "submit", class: "gl-btn go", id: "glSend", text: "Send report" });
      const form = el("form", { class: "gl-box", id: "glReport", onsubmit: async (e) => {
        e.preventDefault(); const kind = (set.querySelector("input:checked") || {}).value;
        if (!kind) { note.textContent = "Choose what is wrong first."; return; }
        send.disabled = true; note.textContent = "";
        try { await post("/m/" + c.id + "/report", { kind, words: words.value.trim() }); form.remove(); say("Thank you. Your report was sent.", "ok"); report.focus(); }
        catch (err) { note.textContent = err.message; send.disabled = false; }
      } }, set, words, el("div", { class: "gl-acts" }, send, button("Cancel", () => { form.remove(); report.focus(); })), note);
      msg.before(form); set.querySelector("input").focus();
    }, "", { id: "glReportBtn" });

    const info = el("div", { class: "gl-info" }, el("h2", { id: "glTitle", text: name }),
      el("p", {}, document.createTextNode("by "), /^[A-Za-z0-9_-]{4,64}$/.test(makerId) ? el("button", { type: "button", class: "gl-link", id: "glMaker", text: makerName, onclick: () => go({ page: "maker", pub: makerId }) }) : el("span", { text: makerName })),
      el("p", { class: "gl-dim" }, count),
      str(c.about) ? el("p", { id: "glAbout", text: c.about }) : null,
      c.remixedFrom && str(c.remixedFrom.note) ? el("p", { id: "glFrom" }, document.createTextNode("Remixed from "), ID.test(str(c.remixedFrom.id)) ? el("button", { type: "button", class: "gl-link", text: c.remixedFrom.note, onclick: () => go({ page: "model", id: c.remixedFrom.id }) }) : el("span", { text: c.remixedFrom.note })) : null,
      el("div", { class: "gl-acts" }, remix),
      el("div", { class: "gl-acts" }, studio, adds, star, button("Copy link", () => copy(SITE + c.id, "Link copied."), "", { id: "glLink" }), report),
      offer, msg,
      el("p", {}, document.createTextNode("Licence: "), el("a", { href: CC, target: "_blank", rel: "license noopener", text: "CC BY 4.0" }), document.createTextNode(". You may use and change it if you credit the maker.")),
      el("div", { class: "gl-credit", id: "glCredit", text: str(c.credit) }),
      button("Copy credit", () => copy(str(c.credit), "Credit copied."), "", { id: "glCopyCredit" }),
      fileMsg);
    wrap.appendChild(el("div", { class: "gl-model" }, stage, info));
    paintStar();
    // the picture is on screen first; then the file is fetched, checked and shown turning
    let buf; try { buf = await getFile(); } catch (e) { if (live()) { fileMsg.className = "gl-err"; fileMsg.textContent = e.message; } return; }
    if (!live()) return;
    try { await startView(stage, buf, name, live); if (live()) fileMsg.textContent = "Drag to turn, scroll or pinch to zoom. Arrow keys turn it too."; }
    catch { if (live()) fileMsg.textContent = "The 3D view could not start here, so the picture is shown. You can still open the model."; }
  }

  // ---------------------------------------------------------------- the turning view (its own small renderer)
  async function startView(stage, buf, name, live) {
    const a = api(), t = await a.three(); if (!live()) return;
    // the loader may only read what is inside the file
    const manager = new t.LoadingManager(); manager.setURLModifier((u) => (/^(blob:|data:)/.test(u) ? u : "data:,"));
    const gltf = await new Promise((res, rej) => new t.GLTFLoader(manager).parse(buf.slice(0), "", res, rej));
    const model = gltf.scene;
    const free = () => model.traverse((o) => { if (o.geometry) o.geometry.dispose(); for (const m of [].concat(o.material || [])) { for (const v of Object.values(m)) if (v && v.isTexture) { v.dispose(); if (v.image && v.image.close) v.image.close(); } m.dispose(); } });
    if (!live()) return free();
    let renderer; try { renderer = new t.WebGLRenderer({ antialias: true, alpha: true }); } catch (e) { free(); throw e; }
    st.renderers++;
    renderer.setPixelRatio(Math.min(window.devicePixelRatio || 1, 2));
    const canvas = renderer.domElement; canvas.tabIndex = 0; canvas.setAttribute("role", "img"); canvas.setAttribute("aria-label", "3D view of " + name + ". Arrow keys turn it.");
    const scene = new t.Scene(), camera = new t.PerspectiveCamera(35, 1, 0.01, 100), pivot = new t.Group();
    const box = new t.Box3().setFromObject(model), mid = box.getCenter(new t.Vector3()), r = box.getSize(new t.Vector3()).length() / 2 || 1;
    model.position.sub(mid); pivot.add(model); pivot.scale.setScalar(1 / r); scene.add(pivot);
    const far = 1 / Math.sin((35 * Math.PI) / 360) * 1.05;
    camera.position.set(far * 0.5, far * 0.28, far * 0.82); camera.lookAt(0, 0, 0);
    scene.add(new t.HemisphereLight(0xffffff, 0x334455, 1.4));
    const lamp = new t.DirectionalLight(0xffffff, 1.6); lamp.position.set(1, 2, 1); camera.add(lamp); scene.add(camera);
    const controls = new t.OrbitControls(camera, canvas); controls.enablePan = false; controls.minDistance = far * 0.4; controls.maxDistance = far * 2.5;
    const view = { raf: 0, turning: !reduced(), seen: true, frames: 0 };
    const draw = () => { view.frames++; renderer.render(scene, camera); };
    let last = 0;
    const loop = (now) => { view.raf = 0; if (!view.turning || document.hidden || !view.seen) return; pivot.rotation.y += Math.min(100, last ? now - last : 16) * 0.0005; last = now; draw(); view.raf = requestAnimationFrame(loop); };
    const run = () => { if (view.turning && !view.raf && !document.hidden && view.seen) { last = 0; view.raf = requestAnimationFrame(loop); } };
    const halt = () => { if (view.raf) cancelAnimationFrame(view.raf); view.raf = 0; };
    const size = () => { const w = stage.clientWidth || 300, h = stage.clientHeight || 300; renderer.setSize(w, h, false); camera.aspect = w / h; camera.updateProjectionMatrix(); draw(); };
    const turn = button("", () => { view.turning = !view.turning; label(); if (view.turning) run(); else halt(); }, "gl-turn", { id: "glTurn" });
    const label = () => { turn.textContent = view.turning ? "Stop turning" : "Turn"; };
    const hidden = () => { if (document.hidden) halt(); else run(); };
    controls.addEventListener("change", () => { if (!view.raf) draw(); });
    canvas.addEventListener("keydown", (e) => {
      const d = { ArrowLeft: [0, -0.2], ArrowRight: [0, 0.2], ArrowUp: [-0.15, 0], ArrowDown: [0.15, 0] }[e.key]; if (!d) return;
      e.preventDefault(); pivot.rotation.x = Math.max(-1.2, Math.min(1.2, pivot.rotation.x + d[0])); pivot.rotation.y += d[1]; draw();
    });
    document.addEventListener("visibilitychange", hidden);
    const ro = new ResizeObserver(size);
    const io = window.IntersectionObserver ? new IntersectionObserver((l) => { view.seen = l[l.length - 1].isIntersecting; if (view.seen) run(); else halt(); }) : null;
    view.stop = () => {
      halt(); document.removeEventListener("visibilitychange", hidden); ro.disconnect(); if (io) io.disconnect(); controls.dispose(); free(); renderer.dispose(); renderer.forceContextLoss(); canvas.remove(); turn.remove(); st.renderers--;
    };
    st.view = view;
    const img = stage.querySelector("img"); if (img) img.hidden = true;
    stage.classList.remove("gl-nopic"); stage.syokLoad = null;
    stage.append(canvas, turn); label(); size(); ro.observe(stage); if (io) io.observe(stage); run();
  }
  function stopView() { const v = st.view; st.view = null; if (v) v.stop(); }

  // ---------------------------------------------------------------- into the Studio
  /** Replace what is on screen with this model, asking first the same way My projects does. false = the person said no. */
  async function openInStudio(c, buf) {
    const a = api(), Save = window.SyokMesh3DSave, name = str(c.name) || "Model";
    if (a.S.hist) {
      if (!window.confirm("Open “" + name + "”? What is on screen now is already saved and stays in My projects.")) return false;
      if (!(Save && (await Save.flush())) && !window.confirm("What is on screen could not be saved just now. Open “" + name + "” anyway and lose the unsaved changes?")) return false;
    }
    const file = name.replace(/[^\p{L}\p{N} _.()-]/gu, "_").slice(0, 60) + ".glb";
    await a.openFile(new File([buf], file, { type: "model/gltf-binary" }), { open: false });
    a.S.name = name; a.S.view = "edit";
    a.S.origin = { id: c.id, name, maker: str(c.maker && c.maker.name) };
    const offer = $("m3Restore"); if (offer) offer.remove();
    a.render();
    return true;
  }
  const until = async (test, ms) => { for (const end = Date.now() + ms; ; ) { if (test()) return true; if (Date.now() > end) return false; await new Promise((r) => setTimeout(r, 80)); } };
  function unfold(node) { const box = node && node.closest(".bl-fold"); if (box) { const h = box.querySelector("h3"); if (h) h.click(); } }
  function showEngine() {
    const a = api(), P = window.SyokMesh3DPro;
    if (P && P._go) P._go("generate"); else { a.S.view = "photos"; a.renderSide(); }
  }
  /** Remix: the engine panel, with a picture of the model on screen taken and the cursor in the sentence box. Starts and pays nothing. */
  async function toEngine(c, maker, words, repair) {
    const a = api(), E = window.SyokMesh3DEngine, what = "“" + str(c.name) + "”" + (repair ? "" : " by " + maker);
    a.S.photos = {}; a.S.extra = {}; // pictures of an earlier model must not be what gets made
    if (E && E._st) { E._st.ask = null; E._st.opt.change = str(words); }
    showEngine();
    const ready = !!E && (await until(() => a.V.group && a.V.meshes.length && $("m3enSnap") && !$("m3enSnap").disabled, 30000));
    if (ready) { unfold($("m3enSnap")); $("m3enSnap").click(); await until(() => !E._st.busy, 30000); }
    const input = $("m3enChange");
    if (input) { unfold(input); input.scrollIntoView({ block: "center" }); input.focus(); }
    const paid = "Nothing is paid until you confirm the price.";
    if (ready && a.S.photos.front && repair) a.setNote("Ready to repair " + what + ". Read the sentence, change it if you like, then press Make. " + paid + " When the new one is good, press Share to gallery: it takes the place of the old one.", "ok");
    else if (ready && a.S.photos.front && words) a.setNote("Remix of " + what + ". Your sentence is filled in. Press Make. " + paid, "ok");
    else if (ready && a.S.photos.front) a.setNote("Remix of " + what + ". Say what to change, then press Make. Nothing is paid until you confirm the price.", "ok");
    else a.setNote("Opened " + what + ". The picture for Remix could not be taken yet: press “Use the model on screen” in the engine panel.", "err");
  }
  /** A model that was built from parts is changed in words by the person's own AI, not made again by an engine. */
  async function toWords(c, words) {
    const a = api(), P = window.SyokMesh3DPro;
    if (P && P._go) P._go("edit"); else { a.S.view = "edit"; a.renderSide(); }
    await until(() => a.V.group && $("m3Prompt") && !$("m3Prompt").disabled, 15000);
    const box = $("m3Prompt"); if (box) { unfold(box); box.value = words; box.scrollIntoView({ block: "center" }); box.focus(); }
    a.setNote("Ready to repair “" + str(c.name) + "”. Read the sentence, change it if you like, then press Apply. When it is good, press Share to gallery: it takes the place of the old one.", "ok");
  }
  /** The work opens on screen with everything filled in. Any trouble becomes a sentence. */
  async function begin(job) {
    const a = api(); if (st.opening) return; st.opening = true;
    try {
      let c, words = str(job.say).slice(0, 300);
      if (job.do === "fix") {
        c = ((await json("/mine")).items || []).find((m) => m && m.id === job.id);
        if (!c || !str(c.fix)) throw new Error("This work can not be repaired here. It may already be replaced or removed.");
        words = c.fix;
      } else { c = (await json("/m/" + job.id)).model; if (!c || c.id !== job.id) throw new Error("That model was not found."); }
      a.setNote("Opening “" + str(c.name) + "”…", "");
      if (!(await openInStudio(c, await fetchFile(c)))) return;
      if (job.do === "fix") {
        // It is the same work again, not a remix of itself: the credit it already owed stays, and the share window knows what it replaces.
        const from = c.remixedFrom; a.S.origin = from && ID.test(str(from.id)) ? { id: from.id, name: str(from.note), maker: "" } : null;
        const Sh = window.SyokMesh3DShare; if (Sh && Sh.repairing) Sh.repairing(a.S, { id: c.id, engine: str(c.engine) });
        if (Sh && Sh.holds) Sh.holds(a.S, (Array.isArray(c.uses) ? c.uses : []).map((x) => { const n = str(x && x.note), i = n.lastIndexOf(" by "); return { id: str(x && x.id), name: i > 0 ? n.slice(0, i) : n, maker: i > 0 ? n.slice(i + 4) : "" }; })); // and the shared works already inside it
        if (c.engine === "modeled") await toWords(c, words); else await toEngine(c, "", words, true);
      } else { post("/m/" + c.id + "/remix").catch(() => {}); await toEngine(c, str(c.maker && c.maker.name) || "Unknown maker", words); }
    } catch (e) { a.setNote(e.message, "err"); }
    finally { st.opening = false; }
  }
  /** The opening window goes away when somebody came here to do something. */
  function leaveSplash() {
    const s = $("splash"), g = $("splGo"), on = !!s && !s.hidden && getComputedStyle(s).display !== "none";
    if (on && g) g.click();
    return on;
  }
  /** The note the Community page left for this tab, used once: for the model named in the address, or, without one, to join the theme. */
  function leftJob() {
    try {
      const j = JSON.parse(sessionStorage.getItem("syok.communityJob") || "null"); sessionStorage.removeItem("syok.communityJob");
      if (!j || !(Math.abs(Date.now() - Number(j.at)) < 3600e3)) return null;
      return (j.do === "theme" && !askedModel) || (j.id === askedModel && ID.test(j.id) && (j.do === "fix" || j.do === "remix")) ? j : null;
    } catch { return null; }
  }
  function makeOne(t) {
    close(); const Sh = window.SyokMesh3DShare, W = window.SyokMesh3DWords; if (Sh && Sh.joining) Sh.joining(); // the share window has "Enter this week's theme" ticked
    if (W) return W.open({ theme: t });
    showEngine(); const a = api(); a.setNote("This week's theme is “" + str(t.title) + "”. " + str(t.words) + " Make your model here, then share it.", "ok");
    const box = $("m3enBox"); if (box) { unfold(box.querySelector("h3")); box.scrollIntoView({ block: "nearest" }); }
  }

  // ---------------------------------------------------------------- the way in: shown only when the server says so
  async function check() {
    try { const f = await json("/"); st.front = f; } catch { st.front = null; }
    mount();
    return st.front;
  }
  /** The first answer, asked for once and shared with the Share button (mesh3d-share.js). */
  let asked = null;
  const first = () => asked || (asked = check());
  const allowed = () => !!st.front && (st.front.open === true || st.front.founder === true);
  function entry(cls, id) {
    const b = el("button", { type: "button", class: cls, id, onclick: () => open() }, document.createTextNode("Gallery"));
    if (st.front.open !== true) b.appendChild(el("span", { class: "gl-flag", text: "Not open yet" }));
    return b;
  }
  /** The model of the month on the Studio's opening window. */
  function month() {
    const old = $("glMonthStart"); if (old) old.remove();
    const cols = document.querySelector("#splash .spl-cols"), c = allowed() ? cards([st.front.month])[0] : null; if (!cols || !c) return;
    ensureCss();
    cols.appendChild(el("div", { class: "spl-col", id: "glMonthStart" }, el("h2", { text: "Model of the month" }), card(c, "gl-month gl-start", () => open(c.id))));
  }
  function mount() {
    for (const n of document.querySelectorAll(".gl-entry,.gl-menu")) n.remove();
    const plain = $("m3GalleryBtn"); // the screen without the Pro files
    if (plain) { plain.hidden = !allowed(); plain.onclick = () => open(); plain.textContent = st.front && st.front.open !== true ? "Gallery (Not open yet)" : "Gallery"; }
    month();
    const root = $("m3Pro"); if (!root || !allowed()) return;
    ensureCss();
    const menus = root.querySelector(".bl-menus"), bar = root.querySelector(".m3p-bar");
    if (menus) menus.after(entry("gl-entry", "glEntry"));
    else if (bar) bar.insertBefore(entry("gl-entry", "glEntry"), bar.querySelector(".m3p-sp"));
    const file = root.querySelector('.m3p-mb[data-menu="File"]');
    if (file) {
      const dd = file.parentNode.querySelector(".m3p-dd");
      const item = el("button", { type: "button", role: "menuitem", class: "m3p-it gl-menu", onclick: () => { dd.hidden = true; file.setAttribute("aria-expanded", "false"); file.focus(); open(); } }, document.createTextNode("🖼 Community gallery…"));
      if (st.front.open !== true) item.appendChild(el("small", { text: "Not open yet" }));
      dd.appendChild(item);
    }
  }

  /** For mesh3d-words.js: a work opens as the project on screen, asked first when something is open. */
  async function openCard(c) { const buf = await fetchFile(c); if (!(await openInStudio(c, buf))) return false; api().setNote("Opened “" + str(c.name) + "” by " + (str(c.maker && c.maker.name) || "Unknown maker") + ". If you share it, keep the credit: " + str(c.credit), "ok"); return true; }
  window.SyokMesh3DGallery = { open, close, refresh, first, allowed, json, post, fetchFile, signedIn, picture, openCard, fix: (id) => { if (!ID.test(str(id))) return; close(); return begin({ do: "fix", id }); }, _st: st };

  // ask the server once, after the Studio is on screen
  (function wait() {
    const a = api();
    if (a && a.App && a.App.apiRaw && ($("m3Pro") || $("m3GalleryBtn"))) {
      first().then(() => {
        if (!allowed() || st.box) return;
        if (!askedModel) { const t = st.front.theme; if ((leftJob() || {}).do === "theme" && t && str(t.title)) { leaveSplash(); makeOne(t); } return; }
        const job = signedIn() ? leftJob() : null;
        if (job) { setAddress(""); leaveSplash(); return begin(job); }
        return open(askedModel);
      }).catch(() => {});
      return;
    }
    setTimeout(wait, 400);
  })();
})();
