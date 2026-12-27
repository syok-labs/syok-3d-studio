/*
 * Syok AI — 🧊 3D Studio, "blender" screen layout (clean-room: laid out after the window areas described in Blender's manual,
 * no Blender code or artwork). Loaded only by pages that ask for it (syok-3d-studio/index.html); the app's own 3D Studio sheet
 * does not load it and looks exactly as before.
 *
 * How it plugs in (all hooks are small and live in app/mesh3d-pro.js, see `altLayout`):
 *   window.SyokMesh3DOptions = { layout: "blender" }   set before app/mesh3d.js loads
 *   window.SyokMesh3DLayouts.blender = { html(parts), afterBuild(root, api, Pro) }   this file
 * The areas hold the SAME elements and ids the app's layout has (#m3View, #m3Side, #m3Msg, #m3Name, #m3File, the menus, the rail),
 * so every handler in mesh3d.js / mesh3d-pro.js keeps working and one code base serves both screens:
 *   Topbar      logo · menus (File … View, Help) · workspace tabs (= the panel tabs) · sign-in state
 *   Toolbar     tool icons: each one calls an action that already exists (Select, Measure, Sculpt, Add shape, Hole, Combine …)
 *   3D Viewport #m3View with its header row, HUD and view buttons
 *   Outliner    the parts list of the model (names, colour, select on click)
 *   Properties  #m3Side (the panel content) with the rail of tab icons as the vertical tab column
 *   Timeline    the edit history: one marker per undo step; a click goes to that step with the same undo / redo calls
 *   Status bar  mouse hints · the note line (#m3Msg) · "Syok 3D Studio · MIT · GitHub"
 * Area sizes are dragged at the borders and remembered in localStorage.
 * Page hooks (all optional): window.SyokMesh3DBlender = { signedIn(): bool, signInUrl(): string, account(): {initial} }.
 */
(function () {
  "use strict";
  const L = (window.SyokMesh3DLayouts = window.SyokMesh3DLayouts || {});
  const $ = (id) => document.getElementById(id);
  const esc = (s) => String(s ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
  const KEY = "syok3d.areas", FOLD = "syok3d.folded";
  const SOURCE = "https://github.com/syok-labs/syok-3d-studio";
  const svg = (d, extra = "") => `<svg viewBox="0 0 24 24" width="20" height="20" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true" focusable="false">${d}${extra}</svg>`;
  // Toolbar: id, words, action. Every action is one the menus already have; nothing here is new.
  const TOOLS = [
    ["select", "Select — click a part to select it, Esc to deselect", "select", svg('<path d="M5 3l14 8-6.2 1.6L9.6 19z"/>')],
    ["measure", "Measure — click two points on the model", "tool:measure", svg('<path d="M3 16L16 3l5 5L8 21z"/><path d="M7 12l2 2M10 9l2 2M13 6l2 2"/>')],
    ["sculpt", "Sculpt — brush the surface", "tool:sculpt", svg('<path d="M20 4c-5 0-10 4-11 9l2 2c5-1 9-6 9-11z"/><path d="M9 13c-3 0-4 3-4 5-1 1-2 1-2 1s4 2 7 0c1-1 1-3-1-6z"/>')],
    ["add", "Add shape — gear, bolt, text and more from the Library", "tab:library", svg('<path d="M4 8l7-4 7 4v8l-7 4-7-4z"/><path d="M4 8l7 4 7-4M11 12v8"/><path d="M19 2v5M16.5 4.5h5"/>')],
    ["hole", "Hole / cut", "tool:hole", svg('<rect x="3.5" y="3.5" width="17" height="17" rx="2"/><circle cx="12" cy="12" r="4.5"/>')],
    ["combine", "Combine parts — join, cut out or keep the overlap", "tool:combine", svg('<circle cx="9" cy="12" r="6"/><circle cx="15" cy="12" r="6"/>')],
    ["hollow", "Hollow out", "tool:hollow", svg('<path d="M12 3c4 4 6 7 6 10a6 6 0 01-12 0c0-3 2-6 6-10z"/><path d="M12 9c2 2 3 3.5 3 5"/>')],
    ["round", "Round edges", "tool:round", svg('<path d="M4 20V10a6 6 0 016-6h10"/><path d="M4 20h16V4"/>')],
    ["split", "Split into pieces", "tool:split", svg('<path d="M3 12h18" stroke-dasharray="3 3"/><path d="M6 4l-3 8M18 20l3-8M5 20h5M14 4h5"/>')],
    ["pattern", "Repeat copies", "tool:pattern", svg('<rect x="3" y="9" width="6" height="6" rx="1"/><rect x="11" y="9" width="6" height="6" rx="1" opacity=".6"/><path d="M19 12h2.5M20.5 10.5L22 12l-1.5 1.5"/>')],
  ];
  // Workspace tabs = the panel tabs (the same ones the rail has): [panel tab, name].
  const WS = [["edit", "Layout"], ["tools", "Modeling"], ["library", "Library"], ["look", "Colour"], ["animate", "Animation"], ["check", "Print check"], ["generate", "Photos → 3D"], ["astra", "Astra"], ["team", "Team"]];
  const HELP = `<div class="m3p-menu"><button type="button" class="m3p-mb" aria-haspopup="true" aria-expanded="false" data-menu="Help">Help ▾</button><div class="m3p-dd" role="menu" hidden>
<button type="button" role="menuitem" class="m3p-it" data-act="help:about">About 3D Studio</button>
<button type="button" role="menuitem" class="m3p-it" data-act="help:shortcuts">Shortcuts</button>
<a role="menuitem" class="m3p-it" href="${SOURCE}" target="_blank" rel="noopener">Source code on GitHub</a>
<a role="menuitem" class="m3p-it" href="${SOURCE}/issues/new" target="_blank" rel="noopener">Report a problem</a></div></div>`;
  const LOGO = `<svg viewBox="0 0 24 24" width="18" height="18" aria-hidden="true" focusable="false"><path d="M12 2l9 5v10l-9 5-9-5V7z" fill="var(--bl-acc)"/><path d="M12 2l9 5-9 5-9-5z" fill="var(--bl-acc-2)"/><path d="M12 12v10" stroke="var(--bl-head)" stroke-width="1.2" fill="none"/></svg>`;

  // ---------------------------------------------------------------- the areas
  function html(p) {
    const tools = TOOLS.map(([id, tip, act, ic]) => `<button type="button" class="bl-tb" data-bl-tool="${id}" data-bl-act="${act}" title="${esc(tip)}" aria-label="${esc(tip)}">${ic}</button>`).join("");
    const ws = WS.map(([k, name]) => `<button type="button" class="bl-wst" data-bl-ws="${k}">${esc(name)}</button>`).join("");
    return `<div class="m3p bl" id="m3Pro" data-layout="blender">
<header class="bl-top" id="blTop"><a class="bl-logo" href="/syok-3d-studio" aria-label="Syok 3D Studio home">${LOGO}<b>3D Studio</b></a>
  <div class="bl-menus" role="menubar" aria-label="Menus">${p.menus}${HELP}</div>
  <nav class="bl-ws" aria-label="Workspaces">${ws}</nav>
  <div class="bl-acct" id="blAcct"></div>
  <input type="file" id="m3File" accept=".glb,.gltf,.obj,.stl,.ply,image/*" hidden></header>
<div class="bl-main" id="blMain">
  <div class="bl-toolbar" id="blToolbar" role="toolbar" aria-orientation="vertical" aria-label="Tools">${tools}</div>
  <section class="bl-area bl-viewport" aria-label="3D Viewport" id="blViewport"><div class="bl-head"><span class="bl-ico" aria-hidden="true">${svg('<path d="M4 8l8-4 8 4v8l-8 4-8-4z"/><path d="M4 8l8 4 8-4M12 12v8"/>')}</span><span class="bl-title">3D Viewport</span><span class="m3p-name" id="m3Name" hidden></span><span class="bl-sp"></span><span class="bl-hint" id="blViewHint">Perspective</span></div>
    <div class="m3-view" id="m3View"><div class="m3p-vt">${p.viewTools}</div></div></section>
  <div class="bl-split bl-split-v" id="blSplitV" role="separator" aria-orientation="vertical" aria-label="Resize the side areas (arrow keys too)" tabindex="0"></div>
  <div class="bl-rightcol" id="blRight">
    <section class="bl-area bl-outliner" aria-label="Outliner" id="blOutArea"><div class="bl-head"><span class="bl-ico" aria-hidden="true">${svg('<path d="M4 6h16M8 12h12M8 18h12M4 12h.01M4 18h.01"/>')}</span><span class="bl-title">Outliner</span><span class="m3-chip" id="blPartCount">0</span><span class="bl-sp"></span>
      <button type="button" class="bl-hb" data-act="dup" title="Duplicate the selected part" aria-label="Duplicate the selected part">${svg('<rect x="8" y="8" width="12" height="12" rx="2"/><path d="M16 8V6a2 2 0 00-2-2H6a2 2 0 00-2 2v8a2 2 0 002 2h2"/>')}</button>
      <button type="button" class="bl-hb" data-act="del" title="Delete the selected part" aria-label="Delete the selected part">${svg('<path d="M5 7h14M10 7V4h4v3M7 7l1 13h8l1-13"/>')}</button></div>
      <div class="bl-outbody" id="blOutliner" role="tree" aria-label="Parts of the model"></div></section>
    <div class="bl-split bl-split-h" id="blSplitOut" role="separator" aria-orientation="horizontal" aria-label="Resize the Outliner (arrow keys too)" tabindex="0"></div>
    <section class="bl-area bl-props" aria-label="Properties" id="blPropArea"><div class="bl-head"><span class="bl-ico" aria-hidden="true">${svg('<path d="M4 7h10M18 7h2M4 17h2M10 17h10"/><circle cx="16" cy="7" r="2"/><circle cx="8" cy="17" r="2"/>')}</span><span class="bl-title" id="blPropTitle">Properties</span></div>
      <div class="bl-propbody"><nav class="m3p-rail" aria-label="3D Studio panels">${p.rail}</nav><div class="m3-side" id="m3Side"></div></div></section>
  </div>
</div>
<div class="bl-split bl-split-h bl-split-tl" id="blSplitTl" role="separator" aria-orientation="horizontal" aria-label="Resize the Timeline (arrow keys too)" tabindex="0"></div>
<section class="bl-area bl-timeline" aria-label="Timeline" id="blTimeline"><div class="bl-head"><span class="bl-ico" aria-hidden="true">${svg('<circle cx="12" cy="12" r="8"/><path d="M12 7v5l3 2"/>')}</span><span class="bl-title">Timeline</span><span class="bl-sub">Edit history</span>
  <span class="bl-tp" role="group" aria-label="Step through the edits">
    <button type="button" class="bl-hb" id="blTlFirst" title="Back to the original file (first step)" aria-label="First step">${svg('<path d="M6 5v14M18 5l-9 7 9 7z"/>')}</button>
    <button type="button" class="bl-hb" id="blTlPrev" title="Undo one step" aria-label="Previous step">${svg('<path d="M17 5l-9 7 9 7z"/>')}</button>
    <button type="button" class="bl-hb" id="blTlNext" title="Redo one step" aria-label="Next step">${svg('<path d="M7 5l9 7-9 7z"/>')}</button>
    <button type="button" class="bl-hb" id="blTlLast" title="Forward to the latest step" aria-label="Last step">${svg('<path d="M18 5v14M6 5l9 7-9 7z"/>')}</button>
    <button type="button" class="bl-hb" id="blTlPlay" title="Play or pause the part animations" aria-label="Play or pause the part animations" aria-pressed="true">${svg('<path d="M8 5v14M16 5v14"/>')}</button></span>
  <span class="bl-cur" id="blTlCur" aria-live="polite">Step 0 of 0</span></div>
  <div class="bl-ruler" id="blRuler" role="group" aria-label="Edit history, one marker for each undo step"></div></section>
<footer class="bl-status" id="blStatus"><span class="bl-keys" id="blKeys"></span><p class="note" id="m3Msg" role="status" aria-live="polite"></p><span class="bl-ver">Syok 3D Studio · MIT · <a href="${SOURCE}" target="_blank" rel="noopener">GitHub</a></span></footer>
</div>`;
  }

  // ---------------------------------------------------------------- sizes: dragged at the borders, remembered
  const DEF = { right: 340, out: 190, tl: 92 }, LIM = { right: [220, 640], out: [60, 600], tl: [60, 260] };
  let sizes = { ...DEF };
  const clamp = (k, v) => Math.max(LIM[k][0], Math.min(LIM[k][1], Math.round(v)));
  function loadSizes() { try { const o = JSON.parse(localStorage.getItem(KEY) || "null"); if (o && typeof o === "object") for (const k of Object.keys(DEF)) if (Number.isFinite(+o[k])) sizes[k] = clamp(k, +o[k]); } catch { /* storage may be blocked */ } }
  function saveSizes() { try { localStorage.setItem(KEY, JSON.stringify(sizes)); } catch { /* ok */ } }
  function applySizes(root) {
    const wide = innerWidth > 820, r = root || $("m3Pro"); if (!r) return;
    const maxRight = Math.max(LIM.right[0], Math.min(LIM.right[1], (r.clientWidth || innerWidth) - 340)); // never leave the viewport narrower than 300px (the page's left pane takes width too)
    r.style.setProperty("--bl-right", Math.min(sizes.right, maxRight) + "px"); r.style.setProperty("--bl-out", sizes.out + "px"); r.style.setProperty("--bl-tl", sizes.tl + "px");
    r.dataset.wide = wide ? "1" : "";
  }
  function wireSplit(el, key, axis, sign) {
    const move = (d) => { sizes[key] = clamp(key, sizes[key] + sign * d); applySizes(); saveSizes(); };
    el.addEventListener("pointerdown", (e) => {
      if (e.button !== 0) return; e.preventDefault(); el.setPointerCapture(e.pointerId); el.classList.add("on");
      const from = axis === "x" ? e.clientX : e.clientY, start = sizes[key]; // the size is worked out from where the drag began (no rounding adds up)
      const mv = (ev) => { const cur = axis === "x" ? ev.clientX : ev.clientY; sizes[key] = clamp(key, start + sign * (cur - from)); applySizes(); };
      const up = () => { el.classList.remove("on"); el.removeEventListener("pointermove", mv); el.removeEventListener("pointerup", up); el.removeEventListener("pointercancel", up); saveSizes(); window.dispatchEvent(new Event("resize")); };
      el.addEventListener("pointermove", mv); el.addEventListener("pointerup", up); el.addEventListener("pointercancel", up);
    });
    el.addEventListener("keydown", (e) => { const k = e.key, step = e.shiftKey ? 40 : 12; const neg = axis === "x" ? "ArrowLeft" : "ArrowUp", pos = axis === "x" ? "ArrowRight" : "ArrowDown"; if (k !== neg && k !== pos) return; e.preventDefault(); move(k === pos ? step : -step); window.dispatchEvent(new Event("resize")); });
    el.addEventListener("dblclick", () => { sizes[key] = DEF[key]; applySizes(); saveSizes(); window.dispatchEvent(new Event("resize")); });
  }

  // ---------------------------------------------------------------- Outliner
  let outSig = "";
  function updateOutliner(a) {
    const box = $("blOutliner"); if (!box) return; const S = a.S, m = S.hist && S.hist.model, C = a.C;
    const sig = m ? JSON.stringify([S.name, S.selected, m.parts.map((p) => [p.name, p.color, !!(p.map || p.maps), !!p.anim])]) : "";
    $("blPartCount").textContent = m ? m.parts.length : 0;
    if (sig === outSig && box.dataset.ready) return; outSig = sig; box.dataset.ready = "1";
    if (!m) { box.innerHTML = `<p class="bl-empty">No model yet. Use File ▸ Open 3D file, drop a file on the viewport, or start a New project.</p>`; return; }
    const had = box.contains(document.activeElement) ? document.activeElement.dataset.part : null;
    box.innerHTML = `<div class="bl-row bl-root" role="treeitem" aria-expanded="true"><span class="bl-tw" aria-hidden="true">▾</span><span class="bl-nm">${esc(S.name || S.fileName || "Model")}</span></div>` + m.parts.map((p) => {
      const b = C.partBox(p), on = S.selected === p.name;
      return `<div class="bl-row bl-part${on ? " on" : ""}" role="treeitem" aria-selected="${on}" tabindex="0" data-part="${esc(p.name)}"><span class="bl-ind" aria-hidden="true"></span><span class="bl-sw" style="background:${C.rgbToHex(p.color)}"></span><span class="bl-nm">${esc(p.name)}</span>${p.map ? '<small title="Has a picture texture">🖼</small>' : ""}${p.anim ? '<small title="Has an animation">🎬</small>' : ""}<small class="bl-dim">${b ? b.size.map((v) => C.round(v)).join(" × ") : ""}</small></div>`;
    }).join("");
    if (had) { const el = [...box.querySelectorAll("[data-part]")].find((x) => x.dataset.part === had); if (el) el.focus({ preventScroll: true }); }
  }
  function selectPart(a, name) { const S = a.S; if (!S.hist) return; S.selected = S.selected === name ? null : name; a.rebuildScene(S.hist.model, false); a.render(); }

  // ---------------------------------------------------------------- Timeline = the edit history
  const wordsOf = (op) => { const w = String(op.op || "edit").replace(/_/g, " "), t = op.target && op.target.part && op.target.part !== "all" ? " · " + op.target.part : ""; return w + t; };
  function stepsOf(h) {
    const out = []; let k = 0;
    for (const size of h.groups) { out.push({ ops: h.ops.slice(k, k + size), done: true }); k += size; }
    let u = h.undone.length;
    for (let g = h.undoneGroups.length - 1; g >= 0; g--) { const size = h.undoneGroups[g]; out.push({ ops: h.undone.slice(u - size, u).reverse(), done: false }); u -= size; }
    return out;
  }
  let tlSig = "";
  function updateTimeline(a, Pro) {
    const ruler = $("blRuler"); if (!ruler) return; const h = a.S.hist;
    const st = Pro && Pro._st; const pb = $("blTlPlay"); if (pb && st) { pb.setAttribute("aria-pressed", String(!!st.playing)); pb.innerHTML = st.playing ? svg('<path d="M8 5v14M16 5v14"/>') : svg('<path d="M7 4l13 8-13 8z"/>'); }
    if (!h) { const s = "none"; if (tlSig !== s) { tlSig = s; ruler.innerHTML = `<p class="bl-empty">Open a model to see its edits here. Every edit becomes a marker you can click to go back to that step.</p>`; } setTl(0, 0, false); return; }
    const steps = stepsOf(h), cur = h.groups.length;
    const sig = JSON.stringify([steps.map((s) => [s.done, s.ops.map(wordsOf)]), cur]); setTl(cur, steps.length, true);
    if (sig === tlSig) return; tlSig = sig;
    const n = steps.length, pos = (i) => (n ? (i / n) * 100 : 0);
    let mk = `<div class="bl-track"></div><div class="bl-done" style="width:${pos(cur)}%"></div>`;
    for (let i = 0; i <= n; i++) {
      const label = i === 0 ? "Original file" : (steps[i - 1].ops.length > 1 ? `AI change (${steps[i - 1].ops.length} edits)` : wordsOf(steps[i - 1].ops[0] || {}));
      const state = i === cur ? " cur" : i < cur ? " past" : " future";
      mk += `<button type="button" class="bl-mk${state}" style="left:${pos(i)}%" data-step="${i}" aria-label="Step ${i}: ${esc(label)}" aria-current="${i === cur ? "step" : "false"}" title="${esc(i === 0 ? label : i + ". " + label)}"><i></i><span>${i}</span></button>`;
    }
    ruler.innerHTML = mk;
  }
  function setTl(cur, n, has) {
    const c = $("blTlCur"); if (c) c.textContent = has ? `Step ${cur} of ${n}` : "Step 0 of 0";
    const set = (id, off) => { const b = $(id); if (b) b.disabled = off; };
    set("blTlFirst", !has || cur === 0); set("blTlPrev", !has || cur === 0); set("blTlNext", !has || cur >= n); set("blTlLast", !has || cur >= n);
  }
  /** Go to the model after `step` undo steps: the same Undo / Redo the menus use, one step at a time. */
  function gotoStep(a, Pro, step) {
    const h = a.S.hist; if (!h) return; if (a.refuseInBefore && a.refuseInBefore()) return;
    let guard = 200;
    while (guard-- > 0 && h.groups.length > step && h.ops.length) Pro._act("undo");
    while (guard-- > 0 && h.groups.length < step && h.undone.length) Pro._act("redo");
  }

  // ---------------------------------------------------------------- sign-in: AI actions never end in a dead end
  const page = () => window.SyokMesh3DBlender || {};
  const signedIn = () => { try { return !!(page().signedIn && page().signedIn()); } catch { return false; } };
  const AI_TABS = { edit: "Edit with words uses your AI keys.", generate: "Making a model from a text or photo with AI uses your AI keys. Carving from your own photos does not.", astra: "Astra uses your own OpenAI key.", team: "The Team room needs you to be signed in." };
  function signinUrl() { try { return (page().signInUrl && page().signInUrl()) || "/app/"; } catch { return "/app/"; } }
  function updateSignin(a, Pro) {
    const side = $("m3Side"); if (!side) return;
    const tab = a.S.view === "photos" ? "generate" : a.S.view === "shared" ? "team" : Pro._st.tab;
    const want = !signedIn() && AI_TABS[tab] && !(tab === "edit" && !a.S.hist) ? tab : "";
    const have = side.querySelector(".bl-signin");
    if (have && have.dataset.tab === want && have.parentNode && (have.parentNode === side || have.parentNode.contains($("m3Go")) )) return; // already there: nothing to redraw
    if (have) have.remove(); if (!want) return;
    const el = document.createElement("div"); el.className = "bl-signin"; el.dataset.tab = want; el.innerHTML = `<span>${esc(AI_TABS[want])}</span> <a class="bl-signin-b" href="${esc(signinUrl())}">Sign in to use your AI keys</a>`;
    if (want === "edit") { const go = $("m3Go"), box = go && go.closest(".m3p-bx"); if (box) { box.appendChild(el); return; } }
    side.insertBefore(el, side.firstChild);
  }
  function updateAccount() {
    const el = $("blAcct"); if (!el) return; const inn = signedIn();
    if (inn) { let ini = ""; try { ini = (page().account && page().account() && page().account().initial) || ""; } catch { /* ok */ } el.innerHTML = `<span class="bl-av" title="Signed in" aria-label="Signed in">${esc(String(ini).slice(0, 1).toUpperCase() || "✓")}</span>`; }
    else el.innerHTML = `<a class="bl-signin-b" href="${esc(signinUrl())}">Sign in</a>`;
  }

  // ---------------------------------------------------------------- the rest of the sync: toolbar, tabs, status hints, folding panels
  const HINTS = {
    select: ["Click: select a part", "Drag: rotate", "Right-drag: pan", "Wheel: zoom"],
    sculpt: ["Drag on the model: sculpt", "Right-drag: pan", "Wheel: zoom"],
    measure: ["Click two points: measure", "Drag: rotate", "Wheel: zoom"],
  };
  function folded() { try { return new Set(JSON.parse(localStorage.getItem(FOLD) || "[]")); } catch { return new Set(); } }
  function applyFolds() {
    const side = $("m3Side"); if (!side) return; const f = folded();
    side.querySelectorAll(".m3p-bx > h3, .box > h3").forEach((h) => { const box = h.parentNode, key = h.textContent.replace(/\s*\d+\s*$/, "").trim(); h.tabIndex = 0; h.setAttribute("role", "button"); box.classList.toggle("bl-fold", f.has(key)); h.setAttribute("aria-expanded", String(!f.has(key))); });
  }
  function toggleFold(h) { const key = h.textContent.replace(/\s*\d+\s*$/, "").trim(), f = folded(); if (f.has(key)) f.delete(key); else f.add(key); try { localStorage.setItem(FOLD, JSON.stringify([...f])); } catch { /* ok */ } applyFolds(); }
  function sync(a, Pro) {
    const S = a.S, st = Pro._st; if (!st) return;
    const tool = st.tool || "select"; // the tool that is on: Select when no tool
    document.querySelectorAll("#m3Pro .bl-tb").forEach((b) => { const id = b.dataset.blTool; const on = id === "select" ? !st.tool : id === st.tool || (st.tab === "tools" && st.open && st.open[id] && !["measure", "sculpt"].includes(id)) || (id === "add" && st.tab === "library"); b.classList.toggle("on", !!on); b.setAttribute("aria-pressed", String(!!on)); });
    const cur = S.view === "photos" ? "generate" : S.view === "shared" ? "team" : st.tab;
    document.querySelectorAll("#m3Pro .bl-wst").forEach((b) => { const on = b.dataset.blWs === cur; b.classList.toggle("on", on); b.setAttribute("aria-pressed", String(on)); });
    const ttl = $("blPropTitle"); const names = { edit: "Edit", look: "Colour and material", tools: "Tools", library: "Library", animate: "Animation", check: "Print check", astra: "Astra", generate: "Photos → 3D", team: "Team", export: "Export and share" };
    if (ttl) ttl.textContent = "Properties · " + (names[cur] || cur);
    const keys = $("blKeys"); if (keys) { const k = (HINTS[tool] || HINTS.select).join(" · "); if (keys.textContent !== k) keys.textContent = k; }
    document.querySelectorAll("#m3Pro .m3p-rb").forEach((b) => { if (!b.title) b.title = b.getAttribute("aria-label") || ""; });
    const note = $("m3Msg"); if (note) note.title = note.textContent || "";
    const sel = S.selected; const vh = $("blViewHint"); if (vh) vh.textContent = sel ? "Selected: " + sel : (S.hist ? "Perspective" : "No model");
    applyFolds(); updateSignin(a, Pro); updateOutliner(a); updateTimeline(a, Pro); updateAccount();
  }

  // ---------------------------------------------------------------- wiring
  function afterBuild(root, a, Pro) {
    loadSizes(); applySizes(root);
    wireSplit($("blSplitV"), "right", "x", -1); wireSplit($("blSplitOut"), "out", "y", 1); wireSplit($("blSplitTl"), "tl", "y", -1);
    window.addEventListener("resize", () => applySizes());
    // toolbar + workspace tabs call the actions that already exist
    $("blToolbar").addEventListener("click", (e) => {
      const b = e.target.closest(".bl-tb"); if (!b) return; const act = b.dataset.blAct, st = Pro._st;
      if (act === "select") { if (st.tool) Pro._act("tool:" + st.tool); else Pro._act("desel"); return; } // Select = leave the sculpt / measure tool, else clear the selection
      Pro._act(act);
    });
    root.querySelector(".bl-ws").addEventListener("click", (e) => { const b = e.target.closest(".bl-wst"); if (b) Pro._go(b.dataset.blWs); });
    // Outliner
    const out = $("blOutliner");
    out.addEventListener("click", (e) => { const r = e.target.closest("[data-part]"); if (r) selectPart(a, r.dataset.part); });
    out.addEventListener("keydown", (e) => {
      const r = e.target.closest("[data-part]"); if (!r) return;
      if (e.key === "Enter" || e.key === " ") { e.preventDefault(); selectPart(a, r.dataset.part); }
      else if (e.key === "ArrowDown" || e.key === "ArrowUp") { e.preventDefault(); const rows = [...out.querySelectorAll("[data-part]")], i = rows.indexOf(r), n = rows[i + (e.key === "ArrowDown" ? 1 : -1)]; if (n) n.focus(); }
    });
    // Timeline
    $("blRuler").addEventListener("click", (e) => { const b = e.target.closest("[data-step]"); if (b) gotoStep(a, Pro, +b.dataset.step); });
    $("blRuler").addEventListener("keydown", (e) => { if (e.key !== "ArrowLeft" && e.key !== "ArrowRight") return; const ms = [...$("blRuler").querySelectorAll(".bl-mk")], i = ms.indexOf(document.activeElement); if (i < 0) return; e.preventDefault(); const n = ms[i + (e.key === "ArrowRight" ? 1 : -1)]; if (n) n.focus(); });
    const h = () => a.S.hist;
    $("blTlFirst").addEventListener("click", () => gotoStep(a, Pro, 0));
    $("blTlPrev").addEventListener("click", () => h() && gotoStep(a, Pro, h().groups.length - 1));
    $("blTlNext").addEventListener("click", () => h() && gotoStep(a, Pro, h().groups.length + 1));
    $("blTlLast").addEventListener("click", () => h() && gotoStep(a, Pro, h().groups.length + h().undoneGroups.length));
    $("blTlPlay").addEventListener("click", () => { const st = Pro._st; st.playing = !st.playing; if (st.playing) st.t0 = performance.now(); const pp = $("m3pPlay"); if (pp) pp.textContent = st.playing ? "⏸ Pause" : "▶ Play"; updateTimeline(a, Pro); });
    // Properties panels fold like Blender's: click a panel title
    $("m3Side").addEventListener("click", (e) => { const t = e.target.closest(".m3p-bx > h3, .box > h3"); if (t && !e.target.closest("button,a,input,select")) toggleFold(t); });
    $("m3Side").addEventListener("keydown", (e) => { const t = e.target.closest && e.target.closest(".m3p-bx > h3, .box > h3"); if (t && e.target === t && (e.key === "Enter" || e.key === " ")) { e.preventDefault(); toggleFold(t); } });
    // Help menu actions are shown by the page (syok-3d-studio/studio.js); the root's own click handler ignores names it does not know
    root.addEventListener("click", (e) => { const b = e.target.closest('[data-act^="help:"]'); if (b) document.dispatchEvent(new CustomEvent("syok3d:help", { detail: b.dataset.act.slice(5) })); });
    // keep every area in step with the model: the scene is redrawn after every open / edit / undo / selection, the side panel after every re-render
    const wrap = (name, after) => { const orig = Pro[name]; if (typeof orig !== "function" || orig.__bl) return; const f = function () { const r = orig.apply(this, arguments); try { after(); } catch (e) { console.error(e); } return r; }; f.__bl = 1; Pro[name] = f; };
    const run = () => sync(A(), Pro); const A = () => window.SyokMesh3D.api();
    wrap("afterScene", run); wrap("renderSide", run);
    document.addEventListener("visibilitychange", () => { if (!document.hidden) { try { updateAccount(); updateSignin(A(), Pro); } catch { /* ok */ } } });
    window.addEventListener("focus", () => { try { updateAccount(); updateSignin(A(), Pro); } catch { /* ok */ } });
    // anything that redraws the side panel by itself (photo progress, Astra, the Team list) is dressed the same way again
    let pend = false; new MutationObserver(() => { if (pend) return; pend = true; queueMicrotask(() => { pend = false; try { applyFolds(); updateSignin(A(), Pro); } catch { /* ok */ } }); }).observe($("m3Side"), { childList: true });
    run();
  }

  L.blender = { html, afterBuild, _sizes: () => ({ ...sizes }), _defaults: DEF };
})();
