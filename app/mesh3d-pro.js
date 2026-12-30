/*
 * Syok AI — 🧊 3D Studio "Pro" interface. Loaded by mesh3d.js (after mesh3d-pro-core.js).
 * New layout: menu bar (File · Edit · Add · Tools · Generate · Export · View) + left icon rail + viewer + right inspector.
 * Everything here is optional: if this file fails to load, the original 3D Studio screen keeps working.
 */
(function () {
  "use strict";
  const C = window.SyokMesh3DCore, Pro = window.SyokMesh3DPro;
  if (!C || !Pro || !Pro.csg) return;
  const $ = (id) => document.getElementById(id);
  const esc = (s) => String(s ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
  const A = () => window.SyokMesh3D.api();
  const TRIPO_KEY = "syok.tripoKey";
  const st = { tab: "edit", lib: "gear", libP: {}, tool: null, mpts: [], sculpt: { mode: "push", radius: 0, strength: 5 }, wire: false, grid: true, spin: false, playing: true, t0: performance.now(), clicks: {}, bed: "220,250,220", check: null, flag: [], open: { hole: true }, pickFor: null, stroke: null, hole: { shape: "cylinder", axis: "y" }, pat: { mode: "line", axis: "x", count: "3", spacing: "", angle: "360", x: "", y: "", z: "", join: false }, round: { radius: 2, mode: "round" }, rounding: false, busy: "", mview: "full" };

  // ------------------------------------------------------------------ look & feel
  const CSS = `
.m3p{display:flex;flex-direction:column;gap:8px;color:var(--text,#F4F1FF)}
.m3p *{box-sizing:border-box}
.m3p-bar{display:flex;flex-wrap:wrap;align-items:center;gap:6px;padding:6px 8px;border-radius:16px;border:1px solid rgba(139,92,246,.25);background:rgba(18,14,33,.75);backdrop-filter:blur(14px);-webkit-backdrop-filter:blur(14px);position:relative;z-index:20}
.m3p-menu{position:relative}
.m3p-mb{height:32px;padding:0 12px;border-radius:999px;border:1px solid transparent;background:transparent;color:inherit;font:inherit;font-size:12.5px;font-weight:600;cursor:pointer;transition:box-shadow .2s,background .2s,border-color .2s}
.m3p-mb:hover,.m3p-mb:focus-visible,.m3p-mb[aria-expanded="true"]{outline:none;background:rgba(124,58,237,.2);border-color:rgba(168,85,247,.6);box-shadow:0 0 16px rgba(124,58,237,.5)}
.m3p-dd{position:absolute;top:calc(100% + 6px);left:0;min-width:230px;max-width:86vw;padding:6px;border-radius:16px;border:1px solid rgba(139,92,246,.35);background:rgba(18,14,33,.96);box-shadow:0 20px 44px -16px rgba(0,0,0,.8),0 0 24px rgba(124,58,237,.25)}
.m3p-dd[hidden]{display:none}
.m3p-bar:has(.m3p-dd:not([hidden])){z-index:40}.m3p-dd{z-index:2}
.m3p-it{display:flex;align-items:center;gap:9px;width:100%;margin:0;padding:8px 10px;border:0;border-radius:10px;background:none;color:inherit;font:inherit;font-size:12.5px;text-align:left;cursor:pointer}
.m3p-it:hover,.m3p-it:focus-visible{outline:none;background:rgba(124,58,237,.22);box-shadow:inset 0 0 0 1px rgba(168,85,247,.5)}
.m3p-it small{margin-left:auto;opacity:.6;font-size:11px}
.m3p-it:disabled{opacity:.4;cursor:default}
.m3p-sep{height:1px;margin:5px 4px;background:rgba(139,92,246,.25)}
.m3p-sp{flex:1}
.m3p-name{font-size:12px;padding:3px 10px;border-radius:999px;background:linear-gradient(90deg,#7C3AED,#6366F1);color:#fff;box-shadow:0 0 15px rgba(124,58,237,.4)}
.m3p-body{display:flex;gap:8px;min-height:0;align-items:stretch}
#sheet-mesh.sheet.wide{width:100%;max-width:100vw}
.m3p-rail{position:relative;z-index:30;flex:none;width:58px;display:flex;flex-direction:column;gap:6px;padding:8px 6px;border-radius:18px;border:1px solid rgba(139,92,246,.25);background:rgba(18,14,33,.75);backdrop-filter:blur(14px);-webkit-backdrop-filter:blur(14px);align-items:center}
.m3p-rb{position:relative;width:42px;height:42px;display:grid;place-items:center;margin:0;padding:0;border-radius:14px;border:1px solid transparent;background:transparent;color:inherit;font-size:19px;cursor:pointer;transition:box-shadow .2s,background .2s,border-color .2s}
.m3p-rb:hover,.m3p-rb:focus-visible,.m3p-rb.on{outline:none;background:rgba(124,58,237,.22);border-color:rgba(168,85,247,.6);box-shadow:0 0 18px rgba(124,58,237,.55),inset 0 0 10px rgba(124,58,237,.2)}
.m3p-rb::after{content:attr(data-tip);position:absolute;left:calc(100% + 10px);top:50%;transform:translateY(-50%);white-space:nowrap;padding:5px 10px;border-radius:10px;background:rgba(18,14,33,.97);border:1px solid rgba(168,85,247,.5);font-size:12px;box-shadow:0 0 16px rgba(124,58,237,.4);opacity:0;pointer-events:none;transition:opacity .15s;z-index:30}
.m3p-rb:hover::after,.m3p-rb:focus-visible::after{opacity:1}
.m3p .m3-view{position:relative;border:1px solid rgba(139,92,246,.25);background:radial-gradient(1000px 520px at 50% -10%,rgba(124,58,237,.34),rgba(99,102,241,.1) 45%,transparent 75%),#07050E;border-radius:18px}
.m3p .m3-hud{background:rgba(18,14,33,.8);border:1px solid rgba(139,92,246,.25);color:#e9e4ff}
.m3p-vt{position:absolute;right:8px;top:8px;display:flex;flex-direction:column;gap:6px;z-index:5}
.m3p-vb{width:34px;height:34px;display:grid;place-items:center;padding:0;margin:0;border-radius:11px;border:1px solid rgba(139,92,246,.3);background:rgba(18,14,33,.8);color:inherit;font-size:15px;cursor:pointer;transition:box-shadow .2s,border-color .2s,background .2s}
.m3p-vb:disabled{opacity:.35;cursor:default}
.m3p-vb:hover,.m3p-vb.on{outline:none;border-color:rgba(168,85,247,.8);background:rgba(124,58,237,.3);box-shadow:0 0 16px rgba(124,58,237,.6)}
.m3p-meas{position:absolute;left:8px;bottom:8px;max-width:calc(100% - 60px);padding:6px 10px;border-radius:12px;border:1px solid rgba(168,85,247,.5);background:rgba(18,14,33,.9);font-size:12.5px;box-shadow:0 0 16px rgba(124,58,237,.35)}
.m3p .m3-side{width:340px;flex:none;gap:10px}
.m3p-bx{padding:12px;border-radius:20px;border:1px solid rgba(139,92,246,.25);background:rgba(18,14,33,.75);backdrop-filter:blur(12px);-webkit-backdrop-filter:blur(12px);transition:border-color .2s,box-shadow .2s}
.m3p-bx:hover{border-color:rgba(168,85,247,.55);box-shadow:0 8px 28px -12px rgba(124,58,237,.5)}
.m3p-bx h3{margin:0 0 8px;font-size:13.5px;font-weight:700;display:flex;align-items:center;gap:8px}
.m3p-bx h3 .m3-chip{margin-left:auto}
.m3p-bx p.note,.m3p .note{font-size:12px;opacity:.85;margin:4px 0 0}
.m3p-bx .note.err,.m3p .note.err{color:#fda4af;opacity:1}.m3p .note.ok{color:#86efac;opacity:1}
.m3p-acc>summary{cursor:pointer;list-style:none;padding:10px 12px;border-radius:16px;border:1px solid rgba(139,92,246,.25);background:rgba(18,14,33,.75);font-weight:700;font-size:13px;display:flex;align-items:center;gap:8px;transition:box-shadow .2s,border-color .2s}
.m3p-acc>summary::-webkit-details-marker{display:none}
.m3p-acc>summary::after{content:"▾";margin-left:auto;opacity:.6}
.m3p-acc>summary:hover{border-color:rgba(168,85,247,.7);box-shadow:0 0 18px rgba(124,58,237,.4)}
.m3p-acc[open]>summary{border-bottom-left-radius:6px;border-bottom-right-radius:6px}
.m3p-acc .in{padding:10px 4px 2px}
.m3p-row{display:flex;flex-wrap:wrap;gap:6px;align-items:center;margin-top:6px}
.m3p-row label{display:flex;flex-direction:column;gap:2px;font-size:11.5px;opacity:.9;flex:1;min-width:70px}
.m3p input,.m3p select,.m3p textarea{width:100%;min-width:0;padding:6px 9px;border-radius:11px;border:1px solid rgba(139,92,246,.3);background:rgba(7,5,14,.7);color:inherit;font:inherit;font-size:12.5px}
.m3p input:focus,.m3p select:focus,.m3p textarea:focus{outline:none;border-color:#A855F7;box-shadow:0 0 0 2px rgba(124,58,237,.35)}
.m3p input[type=color]{padding:2px;height:32px}.m3p input[type=range]{padding:0;accent-color:#7C3AED}.m3p input[type=checkbox]{width:auto}
.m3p-btn{height:32px;padding:0 14px;margin:0;border:0;border-radius:999px;background:linear-gradient(90deg,#7C3AED,#6366F1);color:#fff;font:inherit;font-size:12.5px;font-weight:700;cursor:pointer;box-shadow:0 0 15px rgba(124,58,237,.4);transition:box-shadow .2s,transform .2s,opacity .2s}
.m3p-btn:hover:not(:disabled),.m3p-btn:focus-visible{outline:none;transform:translateY(-1px);box-shadow:0 0 26px rgba(124,58,237,.8)}
.m3p-btn:disabled{opacity:.45;cursor:default}
.m3p-btn.alt{background:rgba(124,58,237,.14);border:1px solid rgba(168,85,247,.5);box-shadow:none;color:inherit}
.m3p-btn.alt:hover:not(:disabled){box-shadow:0 0 18px rgba(124,58,237,.55)}
.m3p-btn.on{background:linear-gradient(90deg,#A855F7,#6366F1);box-shadow:0 0 26px rgba(168,85,247,.8)}
.m3p-btn.sm{height:28px;padding:0 10px;font-size:12px}
.m3p-grid{display:grid;grid-template-columns:repeat(3,minmax(0,1fr));gap:8px;margin-top:6px}
.m3p-tile{display:flex;flex-direction:column;align-items:center;justify-content:center;gap:5px;min-height:66px;padding:8px 4px;border-radius:16px;border:1px solid rgba(139,92,246,.25);background:rgba(255,255,255,.04);color:inherit;font:inherit;font-size:11.5px;text-align:center;cursor:pointer;transition:border-color .2s,box-shadow .2s,background .2s,transform .2s}
.m3p-tile i{font-style:normal;font-size:21px;line-height:1}
.m3p-tile:hover,.m3p-tile:focus-visible,.m3p-tile.on{outline:none;transform:translateY(-1px);background:rgba(124,58,237,.18);border-color:rgba(168,85,247,.8);box-shadow:0 0 18px rgba(124,58,237,.55),inset 0 0 10px rgba(124,58,237,.18)}
.m3p-parts{display:flex;flex-direction:column;gap:4px;max-height:200px;overflow:auto}
.m3p-part{display:flex;align-items:center;gap:8px;padding:6px 9px;border-radius:12px;border:1px solid transparent;cursor:pointer;font-size:12.5px;transition:background .15s,border-color .15s,box-shadow .15s}
.m3p-part:hover{background:rgba(124,58,237,.14);border-color:rgba(168,85,247,.4)}
.m3p-part.on{background:linear-gradient(90deg,rgba(124,58,237,.55),rgba(99,102,241,.45));box-shadow:0 0 14px rgba(124,58,237,.5)}
.m3p-part small{margin-left:auto;opacity:.7;font-size:11px;white-space:nowrap}
.m3p-sw{width:13px;height:13px;border-radius:4px;border:1px solid rgba(255,255,255,.3);flex:none}
.m3p-step{display:flex;align-items:center;gap:6px;padding:4px 6px;border-radius:9px;font-size:12px;border-bottom:1px solid rgba(139,92,246,.15)}
.m3p-step span{flex:1;min-width:0;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
.m3p-step.m3p-wrap span{white-space:normal;overflow:visible;text-overflow:clip;overflow-wrap:anywhere;line-height:1.35}
.m3p-x{width:22px;height:22px;padding:0;margin:0;border-radius:7px;border:1px solid rgba(248,113,113,.4);background:transparent;color:#fca5a5;cursor:pointer}
.m3p-x:hover{box-shadow:0 0 12px rgba(248,113,113,.6)}
.m3p-iss{display:flex;gap:8px;padding:7px 9px;margin-top:6px;border-radius:12px;font-size:12px;border:1px solid rgba(139,92,246,.25);background:rgba(255,255,255,.04)}
.m3p-iss.error{border-color:rgba(248,113,113,.6)}.m3p-iss.warn{border-color:rgba(251,191,36,.6)}
.m3p-modal{position:fixed;inset:0;z-index:99999;display:grid;place-items:center;padding:16px;background:rgba(7,5,14,.78);backdrop-filter:blur(6px)}
.m3p-modal>div{width:min(760px,100%);padding:14px;border-radius:22px;border:1px solid rgba(168,85,247,.5);background:rgba(18,14,33,.97);box-shadow:0 0 40px rgba(124,58,237,.45)}
@media (max-width:900px){.m3p-body{flex-direction:column}.m3p-rail{flex-direction:row;width:auto;overflow-x:auto;padding:6px}.m3p-rb::after{display:none}.m3p .m3-side{width:auto}.m3p .m3-view{height:46vh;min-height:280px}.m3p-grid{grid-template-columns:repeat(3,minmax(0,1fr))}}
:root[data-theme="light"] .m3p-bar,:root[data-theme="light"] .m3p-rail,:root[data-theme="light"] .m3p-bx,:root[data-theme="light"] .m3p-acc>summary{background:rgba(255,255,255,.88);color:#241a3d}
:root[data-theme="light"] .m3p-dd,:root[data-theme="light"] .m3p-modal>div{background:#fff;color:#241a3d}
:root[data-theme="light"] .m3p input,:root[data-theme="light"] .m3p select,:root[data-theme="light"] .m3p textarea{background:#fff}
`;
  function ensureCss() { if ($("m3pCss")) return; const s = document.createElement("style"); s.id = "m3pCss"; s.textContent = CSS + (C.sxText ? "\n" + C.sxText(CSS) : ""); document.head.appendChild(s); }

  // ------------------------------------------------------------------ the menu bar and the rail
  const RAIL = [["edit", "✏️", "Edit — parts, words, sizes, history"], ["look", "🎨", "Look — colours and materials"], ["tools", "🧰", "Tools — holes, combine, round edges, copies, sculpt, measure"], ["library", "➕", "Library — gears, bolts, text and more"], ["animate", "🎬", "Animate — move, spin, click effects"], ["check", "✅", "Print check — find problems before printing"], ["astra", "🤖", "Astra — AI director: idea to parts plan to 3D"], ["generate", "✨", "Generate — photos or AI to 3D"], ["team", "👥", "Team — share and open versions"], ["export", "📤", "Export & share — files, AR, render"]];
  const MENUS = [
    ["File", [["m3Open", "📂 Open 3D file…", ""], ["new", "🆕 New project (flat base)", ""], ["projects", "🗂 My projects…", ""], ["m3SharedBtn", "👥 Team models…", ""], ["share", "💾 Share / save version to team", ""], ["sep"], ["reset", "↺ Back to the original file", ""]]],
    ["Edit", [["undo", "↶ Undo", "Ctrl+Z"], ["redo", "↷ Redo", "Ctrl+Y"], ["history", "🕘 Edit history…", ""], ["sep"], ["dup", "⧉ Duplicate selected part", ""], ["del", "🗑 Delete selected part", ""], ["floor", "⤓ Centre on the floor", ""], ["desel", "▢ Deselect", "Esc"]]],
    ["Add", [["lib:rounded_box", "▢ Rounded box", ""], ["lib:gear", "⚙️ Gear", ""], ["lib:bolt", "🔩 Bolt", ""], ["lib:nut", "⬡ Nut", ""], ["lib:thread", "🌀 Screw thread", ""], ["lib:text", "🔤 3D text", ""], ["lib:tube", "⭕ Pipe / ring", ""], ["lib:star", "★ Star", ""], ["lib:gnm", "👤 Human head (GNM)…", ""], ["sep"], ["tab:library", "➕ All shapes…", ""]]],
    ["Tools", [["tool:hole", "🕳 Hole / cut…", ""], ["tool:combine", "➕ Combine parts…", ""], ["tool:hollow", "🥚 Hollow out…", ""], ["tool:round", "🔘 Round edges…", ""], ["tool:split", "✂️ Split…", ""], ["tool:pattern", "🔁 Repeat copies…", ""], ["tool:sculpt", "🖌 Sculpt…", ""], ["tool:measure", "📏 Measure…", ""], ["sep"], ["tab:check", "✅ Print check…", ""]]],
    ["Generate", [["words", "✏️ Start with words…", ""], ["tab:astra", "🤖 Ask Astra (AI director)…", ""], ["m3PhotosBtn", "📷 Photos → 3D…", ""], ["gen:tripo", "✨ Tripo AI…", ""], ["gen:trellis", "🧠 TRELLIS (free)…", ""], ["gen:tencent", "☁️ Tencent Hunyuan 3D…", ""]]],
    ["Export", [["x:glb", "⬇ GLB (web, AR)", ""], ["x:stl", "⬇ STL (3D print)", ""], ["x:3mf", "⬇ 3MF (modern slicers)", ""], ["x:obj", "⬇ OBJ", ""], ["x:ply", "⬇ PLY", ""], ["sep"], ["x:embed", "🌐 Interactive web page (.html)", ""], ["x:ar", "📱 View in AR…", ""], ["x:blender", "🅱️ Send to Blender (+script)", ""], ["sep"], ["x:shot", "📷 Screenshot (PNG)", ""], ["x:turn", "🎞 Turntable video", ""], ["x:render", "🖼 Studio render (PNG)", ""]]],
    ["View", [["v:wire", "◫ Wireframe", ""], ["v:grid", "▦ Grid", ""], ["v:spin", "⟳ Auto-spin", ""], ["v:cam", "🎯 Reset camera", ""], ["v:full", "⛶ Full screen", ""]]],
    ["Settings", []],
  ];
  // Screen layouts. The default is the one below (menu bar, icon rail, viewer, inspector) that the app's 3D Studio sheet uses.
  // A page can ask for another one: window.SyokMesh3DOptions.layout = "blender" (set BEFORE mesh3d.js loads) picks the entry of
  // the same name in window.SyokMesh3DLayouts, e.g. app/mesh3d-blender.js. An entry is { html(parts) → string, afterBuild(root, api, Pro) }.
  // `parts` hands over the pieces this file already builds (the menus, the rail buttons, the viewer's button column), so the same
  // ids and handlers keep working; the entry's html() must contain #m3Pro.m3p, #m3View, #m3Side, #m3Msg, #m3Name and #m3File.
  const altLayout = () => { const o = window.SyokMesh3DOptions, L = window.SyokMesh3DLayouts; return o && L && typeof o.layout === "string" && L[o.layout] && typeof L[o.layout].html === "function" ? L[o.layout] : null; };
  function layout() {
    ensureCss();
    { const E = window.SyokMesh3DExt; if (E) for (const it of E.items) { const m = MENUS.find((x) => x[0] === it.menu); const key = "ext:" + it.id; if (m && !m[1].some((x) => x[0] === key)) m[1].push([key, it.label, ""]); } } // features added through mesh3d-ext.js
    const menus = MENUS.filter((m) => m[1].length).map(([label, items]) => `<div class="m3p-menu"><button type="button" class="m3p-mb" aria-haspopup="true" aria-expanded="false" data-menu="${label}">${label} ▾</button><div class="m3p-dd" role="menu" hidden>${items.map((it) => it[0] === "sep" ? '<div class="m3p-sep"></div>' : `<button type="button" role="menuitem" class="m3p-it" ${/^m3/.test(it[0]) ? `id="${it[0]}"` : `data-act="${it[0]}"`}>${it[1]}${it[2] ? `<small>${it[2]}</small>` : ""}</button>`).join("")}</div></div>`).join("");
    const rail = RAIL.map(([k, ic, tip]) => `<button type="button" class="m3p-rb" data-tab="${k}" data-tip="${esc(tip)}" aria-label="${esc(tip)}">${ic}</button>`).join("");
    const viewTools = `<button type="button" class="m3p-vb" data-act="v:wire" title="Wireframe" aria-label="Wireframe">◫</button><button type="button" class="m3p-vb" data-act="v:grid" title="Grid" aria-label="Grid">▦</button><button type="button" class="m3p-vb" data-act="v:spin" title="Auto-spin" aria-label="Auto-spin">⟳</button><button type="button" class="m3p-vb" data-act="v:zin" title="Zoom in" aria-label="Zoom in">＋</button><button type="button" class="m3p-vb" data-act="v:zout" title="Zoom out" aria-label="Zoom out">－</button><button type="button" class="m3p-vb" data-act="undo" title="Undo (Ctrl+Z)" aria-label="Undo">↶</button><button type="button" class="m3p-vb" data-act="redo" title="Redo (Ctrl+Y)" aria-label="Redo">↷</button><button type="button" class="m3p-vb" data-act="v:cam" title="Reset camera" aria-label="Reset camera">🎯</button><button type="button" class="m3p-vb" data-act="x:shot" title="Screenshot" aria-label="Screenshot">📷</button><button type="button" class="m3p-vb" data-act="v:full" title="Full screen" aria-label="Full screen">⛶</button>`;
    const alt = altLayout(); if (alt) return alt.html({ menus, rail, viewTools, RAIL, esc });
    return `<div class="m3p" id="m3Pro">
<div class="m3p-bar">${menus}<span class="m3p-sp"></span><span class="m3p-name" id="m3Name" hidden></span><input type="file" id="m3File" accept=".glb,.gltf,.obj,.stl,.ply,image/*" hidden></div>
<p class="note" id="m3Msg"></p>
<div class="m3p-body">
  <nav class="m3p-rail" aria-label="3D Studio panels">${rail}</nav>
  <div class="m3-view" id="m3View"><div class="m3p-vt">${viewTools}</div></div>
  <div class="m3-side" id="m3Side"></div>
</div></div>`;
  }
  function afterBuild() {
    Pro.engine(); // start fetching the cutting engine as soon as 3D Studio is on screen
    const root = $("m3Pro"); if (!root || root.dataset.bound) return; root.dataset.bound = "1";
    { const alt = altLayout(); if (alt && alt.afterBuild) { try { alt.afterBuild(root, A(), Pro); } catch (e) { console.error(e); } } } // (an alternative layout wires its own areas)
    const closeAll = () => root.querySelectorAll(".m3p-dd").forEach((d) => { d.hidden = true; d.parentNode.querySelector(".m3p-mb").setAttribute("aria-expanded", "false"); });
    root.querySelectorAll(".m3p-mb").forEach((b) => b.addEventListener("click", (e) => { e.stopPropagation(); const dd = b.parentNode.querySelector(".m3p-dd"), was = dd.hidden; closeAll(); dd.hidden = !was; b.setAttribute("aria-expanded", String(was)); if (was) { fitMenu(dd); if (window.SyokAstra && window.SyokAstra.hideTip) window.SyokAstra.hideTip(); } }));
    // a menu near the right edge (View, Export, Tools on a phone) used to run past the screen and made the panel scroll sideways: slide it left to fit
    const fitMenu = (dd) => { dd.style.left = ""; const r = dd.getBoundingClientRect(), lim = Math.min(innerWidth - 8, root.getBoundingClientRect().right), shift = Math.max(0, Math.min(r.right - lim, r.left - 8)); if (shift > 0) dd.style.left = -Math.round(shift) + "px"; };
    root.querySelectorAll(".m3p-dd .m3p-it").forEach((b) => b.addEventListener("click", () => closeAll()));
    document.addEventListener("click", (e) => { if (!root.contains(e.target) || !e.target.closest(".m3p-menu")) closeAll(); });
    // a menu is open: Escape only closes the menu. The app's own Escape (close the whole 3D Studio panel, app/index.html) must not also run, so stop it here, before it, wherever the focus is.
    document.addEventListener("keydown", (e) => { if (e.key === "Escape" && root.isConnected && root.querySelector(".m3p-dd:not([hidden])")) { closeAll(); e.stopPropagation(); } }, true);
    root.addEventListener("keydown", (e) => { if (e.key === "Escape") { closeAll(); if (A().showingBefore && A().showingBefore()) return; if (st.tool) setTool(null); else { const a = A(); if (a.S.selected) { a.S.selected = null; a.rebuildScene(a.S.hist.model, false); a.render(); } } } });
    root.addEventListener("click", (e) => { const b = e.target.closest("[data-act]"); if (b) act(b.dataset.act); const t = e.target.closest(".m3p-rb"); if (t) go(t.dataset.tab); });
    window.addEventListener("keydown", (e) => { const sh = $("sheet-mesh"); if (!sh || !sh.classList.contains("open") || /^(INPUT|TEXTAREA|SELECT)$/.test((e.target || {}).tagName || "")) return; const a = A(); if (!a.S.hist) return; if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === "z") { e.preventDefault(); act("undo"); } else if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === "y") { e.preventDefault(); act("redo"); } });
    syncChrome();
  }
  function syncChrome() {
    const a = A(); const cur = a.S.view === "photos" ? "generate" : a.S.view === "shared" ? "team" : st.tab;
    document.querySelectorAll("#m3Pro .m3p-rb").forEach((b) => { b.classList.toggle("on", b.dataset.tab === cur); b.setAttribute("aria-pressed", String(b.dataset.tab === cur)); });
    const q = (s) => document.querySelector(`#m3Pro .m3p-vb[data-act="${s}"]`);
    { const u = q("undo"), r = q("redo"), h = a.S.hist; if (u) u.disabled = !(h && h.ops.length); if (r) r.disabled = !(h && h.undone.length); }
    q("v:wire")?.classList.toggle("on", st.wire); q("v:grid")?.classList.toggle("on", st.grid); q("v:spin")?.classList.toggle("on", st.spin);
    const nm = $("m3Name"); if (nm) { nm.hidden = !a.S.name; nm.textContent = (a.S.name || "") + (a.S.shared ? ` · v${a.S.shared.version}` : ""); }
    const vi = $("m3View"); if (vi) vi.style.cursor = st.tool === "sculpt" ? "crosshair" : st.tool === "measure" || st.pickFor ? "cell" : "";
    const mm = $("m3Meas"); if (mm) mm.hidden = st.tool !== "measure";
  }
  function go(tab) {
    const a = A();
    if (tab === "generate") a.S.view = "photos"; else if (tab === "team") { a.S.view = "shared"; if (a.loadShared) a.loadShared(); } else { a.S.view = "edit"; st.tab = tab; }
    if (tab !== "tools" && st.tool) setTool(null, true);
    a.renderSide(); syncChrome();
  }
  function setTool(t, silent) {
    st.tool = st.tool === t ? null : t; if (!st.tool) st.pickFor = null; if (st.tool !== "measure") { st.mpts = []; drawOverlay(); }
    const a = A(); if (a.V.controls) a.V.controls.enabled = true;
    if (!silent) { A().renderSide(); } syncChrome(); measureReadout();
  }

  // ------------------------------------------------------------------ the cutting engine (Manifold, app/vendor/manifold)
  // Loaded once, when 3D Studio is first shown (two files from this site, about 625 KB, kept by the browser afterwards).
  // Pro.engine() → a promise: true when Manifold is in use, false when it could not be loaded and the built-in cutter stays.
  let enginePromise = null, gaveUp = false; Pro.engineState = "idle"; // idle → loading → ready | off
  Pro.engine = function () {
    if (enginePromise) return enginePromise;
    Pro.engineState = "loading";
    // An engine that turns up after the wait is over is NOT switched on: a model must not change cutter half-way through a visit.
    const load = import("/app/vendor/manifold/manifold.js").then((m) => m.default()).then((wasm) => { if (gaveUp) return false; wasm.setup(); Pro.setEngine(wasm); Pro.engineState = Pro.engineName() === "manifold" ? "ready" : "off"; return Pro.engineState === "ready"; }).catch(() => false);
    const tooSlow = new Promise((res) => setTimeout(() => res(false), ENGINE_WAIT_MS)); // never keep the user waiting on it
    enginePromise = Promise.race([load, tooSlow]).then((ok) => { if (!ok) { gaveUp = true; Pro.setEngine(null); Pro.engineState = "off"; } return ok; });
    return enginePromise;
  };
  const ENGINE_WAIT_MS = (window.SyokMesh3DOptions && +window.SyokMesh3DOptions.engineWaitMs) || 20000; // (the option exists for the tests)
  const CUTS = ["hole", "boolean", "hollow", "round_edges"], isCut = (o) => CUTS.includes(o.op) || (o.op === "pattern" && o.join === true); let waiting = 0; // waiting: edits held back until the engine has arrived
  const ENGINE_ONLY = ["round_edges"]; // steps with no built-in fallback: without the engine they are refused in plain words

  // ------------------------------------------------------------------ actions (menus, rail, buttons)
  const needModel = () => { const a = A(); if (!a.S.hist) { a.setNote("Open a 3D file or start a New project first (File menu).", "err"); return null; } return a; };
  function run(ops, say) {
    const a = needModel(); if (!a) return false;
    if (a.refuseInBefore && a.refuseInBefore()) return false; // "Before" is on screen: it is read-only
    // Rounding edges can only be made by the cutting engine. While that is still arriving, such a step is checked for its
    // settings only (a wrong radius is said at once); it then waits below and is tried out properly once the engine is there.
    if (Pro.engineState === "loading" && ops.some((o) => ENGINE_ONLY.includes(o.op))) { const early = ops.filter((o) => ENGINE_ONLY.includes(o.op)).map((o) => C.validateOp(o, a.S.hist.model)).filter(Boolean); if (early.length) { a.setNote("Could not do that: " + early[0].replace(/^#\d+: /, ""), "err"); return false; } }
    // A cut asked for in the first moment, while the cutting engine is still arriving: it is made as soon as the engine is there
    // (or has failed to load), so the same cut gives the same result whenever it is asked for.
    // Every edit made while one is waiting waits behind it, so the steps are applied in the order they were asked for.
    if (Pro.engineState === "loading" && (waiting || ops.some(isCut))) {
      const h = a.S.hist; waiting++; a.setNote("Getting the cutting engine ready…", "");
      Pro.engine().then(() => { waiting--; if (A().S.hist === h) run(ops, say); else A().setNote("That step was not made: the model was changed while the cutting engine was loading. Please do it again.", "err"); });
      return true;
    }
    // Checked only now: checking a cut means making it, and that must be done by the engine that will make it for real (a joined
    // pattern checked on the built-in cutter while the engine was still loading was refused as "too detailed").
    const errs = C.validateOps(ops, a.S.hist.model); if (errs.length) { a.setNote("Could not do that: " + errs[0].replace(/^#\d+: /, ""), "err"); return false; }
    Pro.takeRoundNotice(); try { a.S.hist.apply(C.stampNew(ops)); } catch (e) { a.setNote(e.message, "err"); return false; }
    const roundNote = ops.some((o) => o.op === "round_edges") ? Pro.takeRoundNotice() : "";
    a.S.log.push({ role: "a", text: say }); a.afterEdit(""); st.check = null;
    // After a cut or a join, look at the result instead of promising: say so plainly when it is not one closed solid.
    const cut = ops.filter(isCut), leaky = [];
    // (only the named part that was cut is looked at, never an untouched one)
    for (const o of cut) for (const p of (o.target && o.target.part && o.target.part !== "all" ? C.findParts(a.S.hist.model, o.target.part) : [])) { if (leaky.includes(p.name)) continue; const e = Pro.edgeStats(p); if (e.open || e.nonManifold) leaky.push(p.name); }
    if (leaky.length) a.setNote("✓ " + say + " But “" + leaky[0] + "” is not one closed solid (it has gaps in its surface), so a 3D printer may reject it. Undo (Ctrl+Z) and make the cut a fraction of a millimetre to one side, or open Print check to see where the gaps are. — " + C.sizeLine(a.S.hist.model), "err");
    else a.setNote("✓ " + say + " — " + C.sizeLine(a.S.hist.model) + (roundNote ? ". " + roundNote : ""), "ok");
    return true;
  }
  const tgt = () => { const a = A(); return a.S.selected ? { part: a.S.selected } : { part: "all" }; };
  function needSel(msg) { const a = needModel(); if (!a) return null; if (!a.S.selected) { a.setNote(msg || "Tap a part in the 3D view (or in the Parts list) first.", "err"); return null; } return a; }
  function act(name) {
    const a = A(); const [k, v] = name.split(":");
    if (k !== "v" && a.refuseInBefore && a.refuseInBefore()) return; // (the view buttons only change how the model is looked at)
    try {
      if (k === "tab") { if (v === "library" && !a.S.hist) newProject(); return go(v); } // no model yet: start a new project first, so the Library has something to add to
      if (k === "lib") { if (!a.S.hist) newProject(); st.lib = v; return go("library"); }
      if (k === "tool") { st.tab = "tools"; st.open = { [v]: true }; if (v === "sculpt" || v === "measure") { go("tools"); return setTool(v); } return go("tools"); }
      if (k === "gen") { go("generate"); setTimeout(() => { const el = $("m3pTripoBox"); if (el && v === "tripo") el.scrollIntoView({ block: "start", behavior: "smooth" }); }, 50); return; }
      if (k === "ext") { const E = window.SyokMesh3DExt, f = E && E.acts[v]; if (f) f(a, { run, go, needSel, needModel, tgt, esc }); return; }
      if (k === "x") return exportAs(v);
      if (k === "v") return viewAct(v);
      switch (name) {
        case "undo": if (a.S.hist && a.S.hist.ops.length) { a.afterEdit(a.undoStep()); st.check = null; } break;
        case "redo": if (a.S.hist && a.S.hist.undone.length) { a.afterEdit(a.redoStep()); st.check = null; } break;
        case "reset": if (a.S.hist) { a.S.hist.reset(); a.S.log.push({ role: "a", text: "Back to the original file." }); a.afterEdit(""); } break;
        case "history": go("edit"); setTimeout(() => $("m3pHist")?.scrollIntoView({ behavior: "smooth", block: "start" }), 50); break;
        case "dup": if (needSel()) run([{ op: "duplicate_part", target: tgt(), x: 10 }], "Duplicated " + a.S.selected + "."); break;
        case "del": if (needSel()) run([{ op: "delete_part", target: tgt() }], "Deleted " + a.S.selected + "."); break;
        case "floor": run([{ op: "center", floor: true }], "Centred on the floor."); break;
        case "desel": a.S.selected = null; if (a.S.hist) { a.rebuildScene(a.S.hist.model, false); a.render(); } break;
        case "new": newProject(); break;
        case "words": if (window.SyokMesh3DWords) window.SyokMesh3DWords.open(); break;
        case "projects": if (window.SyokMesh3DSave && window.SyokMesh3DSave.openList) window.SyokMesh3DSave.openList(); else a.setNote("My projects is not available in this browser.", "err"); break;
        case "share": if (needModel()) a.share().catch((e) => a.setNote(e.message, "err")); break;
      }
    } catch (e) { a.setNote(e.message || String(e), "err"); }
  }
  function newProject() {
    const a = A(); if (a.refuseInBefore && a.refuseInBefore()) return; const g = C.boxGeom(120, 4, 120); const p = C.newPart("base plate", g.pos, g.idx, [0.62, 0.55, 0.9]); for (let i = 1; i < p.pos.length; i += 3) p.pos[i] += 2;
    a.S.hist = C.makeHistory({ parts: [p] }); a.S.name = "New project"; a.S.fileName = "project.glb"; a.S.selected = null; a.S.log = []; a.S.shared = null; a.S.source = null; a.S.view = "edit"; a.V.framed = false; st.tab = "library"; // source = null: a new project has no file; Share must not send the file that was open before
    a.render(); a.setNote("New project: a 120 × 4 × 120 mm base plate. Add shapes from the Library, cut holes, then export for printing.", "ok");
  }
  function viewAct(v) {
    const a = A();
    if (v === "wire") { st.wire = !st.wire; a.V.meshes.forEach((m) => { m.material.wireframe = st.wire; }); }
    else if (v === "grid") { st.grid = !st.grid; if (a.V.grid) a.V.grid.visible = st.grid; }
    else if (v === "spin") { st.spin = !st.spin; if (a.V.controls) a.V.controls.autoRotate = st.spin; }
    else if (v === "zin" || v === "zout") { const V = a.V; if (V && V.camera && V.controls) { const f = v === "zin" ? 0.8 : 1.25, tg = V.controls.target, p = V.camera.position; p.set(tg.x + (p.x - tg.x) * f, tg.y + (p.y - tg.y) * f, tg.z + (p.z - tg.z) * f); V.controls.update(); a.render(); } }
    else if (v === "cam") { if (a.S.hist) { const b = C.modelBox(a.S.hist.model); if (b) a.frameModel(b); } }
    else if (v === "full") { const el = $("m3View"); if (el && el.requestFullscreen) (document.fullscreenElement ? document.exitFullscreen() : el.requestFullscreen()).catch(() => {}); }
    syncChrome();
  }

  // ------------------------------------------------------------------ small UI helpers
  const bx = (title, inner, id) => `<div class="m3p-bx"${id ? ` id="${id}"` : ""}><h3>${title}</h3>${inner}</div>`;
  const fld = (label, id, val, extra = "") => `<label>${label}<input id="${id}" value="${esc(val ?? "")}" ${extra}></label>`;
  const num = (id, d) => { const v = parseFloat(($(id) || {}).value); return Number.isFinite(v) ? v : d; };
  const numOrU = (id) => { const e = $(id); if (!e || e.value.trim() === "") return undefined; const v = parseFloat(e.value); return Number.isFinite(v) ? v : undefined; };
  function acc(key, title, inner) { return `<details class="m3p-acc" data-acc="${key}"${st.open[key] ? " open" : ""}><summary>${title}</summary><div class="in">${inner}</div></details>`; }
  function opText(op) { if (op.op === "add_shared" && op.from) return `added “${op.from.name}” by ${op.from.maker}`; const t = op.target && op.target.part && op.target.part !== "all" ? ` · ${op.target.part}` : ""; const bits = Object.entries(op).filter(([k, v]) => !["op", "target", "dabs", "v"].includes(k) && (typeof v === "number" || (typeof v === "string" && v.length < 200) || typeof v === "boolean")).slice(0, 4).map(([k, v]) => `${k} ${typeof v === "number" ? +v.toFixed(2) : v}`); return op.op.replace(/_/g, " ") + t + (bits.length ? " — " + bits.join(", ") : "") + (op.dabs ? ` (${op.dabs.length} dabs)` : ""); }
  function removeStep(i) {
    const a = needModel(); if (!a) return; if (a.refuseInBefore && a.refuseInBefore()) return; const keep = a.S.hist.ops.filter((_, k) => k !== i); const h = C.makeHistory(a.S.hist.base); let skipped = 0;
    for (const op of keep) { try { h.apply([op]); } catch { skipped++; } }
    a.S.hist = h; a.S.log.push({ role: "a", text: `Removed step ${i + 1}.` + (skipped ? ` (${skipped} later step${skipped === 1 ? "" : "s"} no longer applied and were dropped.)` : "") }); a.afterEdit(""); st.check = null;
  }

  // ------------------------------------------------------------------ inspector tabs
  function renderSide(side, a) {
    syncChrome();
    if (a.S.view === "photos") { a.renderPhotos(side); return true; }
    if (a.S.view === "shared") { a.renderShared(side); return true; }
    if (st.tab === "astra" && a.S.view === "edit" && window.SyokAstra) { window.SyokAstra.render(side, a); return true; }
    const m = a.S.hist ? a.S.hist.model : null; let h = "";
    if (!m) {
      h = bx("Start here", `<p class="note" style="margin:0 0 8px">New to 3D? Pick one:</p><div class="m3p-grid"><button type="button" class="m3p-tile" data-act="words"><i>✏️</i>With words</button><button type="button" class="m3p-tile" data-act="new"><i>🆕</i>New project</button><button type="button" class="m3p-tile" id="m3pOpen"><i>📂</i>Open a file</button><button type="button" class="m3p-tile" data-act="m3PhotosBtn-go"><i>📷</i>From photos</button></div><p class="note">Drop a GLB, OBJ, STL or PLY file onto the 3D view, or make a model with AI from the Generate menu. Drop a picture of a character sheet (several views side by side) and the model is built for you.</p>`);
      side.innerHTML = h; $("m3pOpen")?.addEventListener("click", () => $("m3File")?.click()); side.querySelector('[data-act="m3PhotosBtn-go"]')?.addEventListener("click", () => go("generate")); side.querySelector('[data-act="new"]')?.addEventListener("click", newProject); return true;
    }
    const T = { edit: tabEdit, look: tabLook, tools: tabTools, library: tabLibrary, animate: tabAnimate, check: tabCheck, export: tabExport }[st.tab] || tabEdit;
    h = T(a, m); side.innerHTML = h; bindTab(side, a, m); return true;
  }
  function partsBox(a, m) {
    return bx(`Parts <span class="m3-chip">${m.parts.length}</span>`, `<div class="m3p-parts">${m.parts.map((p) => { const b = C.partBox(p); return `<div class="m3p-part${a.S.selected === p.name ? " on" : ""}" data-part="${esc(p.name)}" tabindex="0"><span class="m3p-sw" style="background:${C.rgbToHex(p.color)}"></span><span>${esc(p.name)}</span>${p.map || p.maps ? "<small>🖼</small>" : ""}${p.anim ? "<small>🎬</small>" : ""}<small>${b ? b.size.map((v) => C.round(v)).join(" × ") : ""}</small></div>`; }).join("")}</div><div class="m3p-row"><button type="button" class="m3p-btn alt sm" data-act="dup">⧉ Duplicate</button><button type="button" class="m3p-btn alt sm" id="m3pRen">✎ Rename</button><button type="button" class="m3p-btn alt sm" data-act="del">🗑 Delete</button><button type="button" class="m3p-btn alt sm" data-act="floor">⤓ On floor</button></div><p class="note">Tap a part here or in the 3D view. Nothing selected = the whole model.</p>`);
  }
  function tabEdit(a, m) {
    const sel = a.S.selected ? m.parts.find((p) => p.name === a.S.selected) : null, b = sel ? C.partBox(sel) : C.modelBox(m);
    return partsBox(a, m) + bx("Edit with words", `<div class="m3-prompt"><textarea id="m3Prompt" placeholder="e.g. make it 150 mm tall · lengthen the handle by 20 mm · drill a 6 mm hole through the middle" ${a.S.busy ? "disabled" : ""}></textarea><button class="m3p-btn" type="button" id="m3Go" ${a.S.busy ? "disabled" : ""}>${a.S.busy ? "Working…" : "Apply"}</button></div>${a.S.busy ? `<p class="note" id="m3Working" role="status" style="color:#fbbf24">⏳ The AI is working on your sentence. A free AI can take a minute or two; the model changes when it finishes.</p>` : ""}<div class="m3-log" id="m3Log">${a.S.log.map((l) => `<div class="${l.role === "u" ? "u" : "a"}">${l.role === "u" ? "🗣 " : ""}${esc(l.text)}</div>`).join("")}</div><p class="note">Your own AI turns the sentence into exact steps. Sizes are in millimetres.</p><div id="m3Shared"></div>`)
      + (a.aiBarHtml ? a.aiBarHtml() : "")
      + bx(`Exact size <span class="m3-chip">${esc(sel ? sel.name : "whole model")}</span>`, `<div class="m3p-row">${fld("Width (x)", "m3pW", b ? C.round(b.size[0], 2) : "", 'type="number" step="0.1" min="0.01"')}${fld("Height (y)", "m3pH", b ? C.round(b.size[1], 2) : "", 'type="number" step="0.1" min="0.01"')}${fld("Depth (z)", "m3pD", b ? C.round(b.size[2], 2) : "", 'type="number" step="0.1" min="0.01"')}</div><div class="m3p-row"><label style="flex-direction:row;align-items:center;gap:6px"><input type="checkbox" id="m3pLock" checked> keep proportions</label><button type="button" class="m3p-btn sm" id="m3pSize">Set size</button></div>`)
      + bx(`Edit history <span class="m3-chip">${a.S.hist.ops.length}</span>`, a.S.hist.ops.length ? a.S.hist.ops.map((op, i) => `<div class="m3p-step"><span title="${esc(opText(op))}">${i + 1}. ${esc(opText(op))}</span><button type="button" class="m3p-x" data-rm="${i}" aria-label="Remove step ${i + 1}" title="Remove this step">✕</button></div>`).join("") + `<div class="m3p-row"><button type="button" class="m3p-btn alt sm" data-act="undo">↶ Undo</button><button type="button" class="m3p-btn alt sm" data-act="redo">↷ Redo</button><button type="button" class="m3p-btn alt sm" data-act="reset">↺ Original</button></div>` : '<p class="note">Every change you make shows up here, and you can remove any single step later.</p>', "m3pHist");
  }
  const PRESET_IC = { metal: ["🔩", "#9aa3b2"], chrome: ["🪞", "#e8eaf0"], gold: ["🥇", "#d4af37"], silver: ["🥈", "#c0c0c8"], copper: ["🥉", "#b87333"], glass: ["🔮", "#bfe6ff"], plastic: ["🧸", "#7C3AED"], rubber: ["⚫", "#222"], wood: ["🪵", "#a0703c"], matte: ["☁️", "#aaa"], ceramic: ["🍵", "#f4f1ea"] };
  function tabLook(a, m) {
    const sel = a.S.selected ? m.parts.find((p) => p.name === a.S.selected) : null, p = sel || m.parts[0], tex = m.parts.filter((q) => q.map || q.maps).length;
    return bx(`Ready-made materials <span class="m3-chip">${esc(sel ? sel.name : "whole model")}</span>`, `<div class="m3p-grid">${Object.keys(Pro.PRESETS).map((k) => `<button type="button" class="m3p-tile" data-preset="${k}"><i>${PRESET_IC[k][0]}</i>${k}</button>`).join("")}</div><p class="note">Tap a part first to change only that part.</p>`)
      + bx("Colour", `<div class="m3p-row"><input type="color" id="m3pCol" value="${C.rgbToHex(p.color)}" style="flex:none;width:54px"><button type="button" class="m3p-btn sm" id="m3pColGo">Apply colour</button></div>`)
      + bx("Fine tune", `<label style="font-size:12px">Metal <span id="m3pMetV">${p.metal}</span><input type="range" id="m3pMet" min="0" max="1" step="0.05" value="${p.metal}"></label><label style="font-size:12px">Roughness <span id="m3pRouV">${p.rough}</span><input type="range" id="m3pRou" min="0" max="1" step="0.05" value="${p.rough}"></label><label style="font-size:12px">See-through <span id="m3pOpaV">${p.opacity}</span><input type="range" id="m3pOpa" min="0.05" max="1" step="0.05" value="${p.opacity}"></label><div class="m3p-row"><button type="button" class="m3p-btn sm" id="m3pMatGo">Apply</button></div>`)
      + bx("Textures", `<p class="note" style="margin-top:0">${tex ? `🖼 ${tex} part${tex === 1 ? "" : "s"} ${tex === 1 ? "keeps its" : "keep their"} pictures, and they are included in GLB, USDZ, web page and AR exports.` : "This model has no picture textures. glTF/GLB files with textures keep them here."}</p>`) + (window.SyokMesh3DMaps ? window.SyokMesh3DMaps.lookHtml(p, sel, st.mview, bx) : "");
  }
  function tabTools(a, m) {
    const sel = a.S.selected ? m.parts.find((p) => p.name === a.S.selected) : null, others = m.parts.filter((p) => p !== sel), mb = C.modelBox(m), maxd = mb ? Math.max(...mb.size) : 100;
    if (!st.sculpt.radius) st.sculpt.radius = Math.max(1, +(maxd * 0.06).toFixed(1));
    const hh = st.hole, pt = st.pat;
    const stats = sel ? Pro.partStats(sel) : null;
    return `<p class="note" style="margin:0 2px">Working on: <b>${esc(sel ? sel.name : "nothing selected — tap a part")}</b></p>`
      + acc("hole", "🕳 Hole / cut", `<div class="m3p-row"><label>Shape<select id="m3pHsh"><option value="cylinder"${hh.shape === "cylinder" ? " selected" : ""}>Round hole</option><option value="box"${hh.shape === "box" ? " selected" : ""}>Square notch</option><option value="sphere"${hh.shape === "sphere" ? " selected" : ""}>Ball dent</option></select></label><label>Direction<select id="m3pHax"><option value="y"${hh.axis === "y" ? " selected" : ""}>Top → bottom</option><option value="x"${hh.axis === "x" ? " selected" : ""}>Left → right</option><option value="z"${hh.axis === "z" ? " selected" : ""}>Front → back</option></select></label></div><div class="m3p-row">${fld("Radius mm", "m3pHr", 3, 'type="number" step="0.1" min="0.1"')}${fld("Width", "m3pHw", 10, 'type="number" step="0.1"')}${fld("Height", "m3pHh", 10, 'type="number" step="0.1"')}${fld("Depth", "m3pHd", 10, 'type="number" step="0.1"')}</div><div class="m3p-row">${fld("X", "m3pHx", "", 'type="number" step="0.1" placeholder="middle"')}${fld("Y", "m3pHy", "", 'type="number" step="0.1" placeholder="middle"')}${fld("Z", "m3pHz", "", 'type="number" step="0.1" placeholder="middle"')}</div><div class="m3p-row"><button type="button" class="m3p-btn alt sm${st.pickFor === "hole" ? " on" : ""}" id="m3pHpick">📍 Pick spot on model</button><button type="button" class="m3p-btn sm" id="m3pHgo">Cut it</button></div><p class="note">Round = radius. Square = width/height/depth. Leave X/Y/Z empty to cut through the middle, or tap “Pick spot” then tap the model. Round holes go right through.</p>`)
      + acc("combine", "➕ Combine parts", `<div class="m3p-row"><label>With part<select id="m3pBw">${others.map((p) => `<option>${esc(p.name)}</option>`).join("") || "<option value=''>(add another part first)</option>"}</select></label><label>How<select id="m3pBm"><option value="union">Join into one</option><option value="subtract">Cut it out of the selected part</option><option value="intersect">Keep only the overlap</option></select></label></div><div class="m3p-row"><label style="flex-direction:row;align-items:center;gap:6px"><input type="checkbox" id="m3pBk"> keep the other part</label><button type="button" class="m3p-btn sm" id="m3pBgo" ${others.length ? "" : "disabled"}>Combine</button></div><p class="note">Pick the part to change (tap it), then the part to combine with. The result is checked after every cut and join, and you are told at once if it is not one closed solid.</p>`)
      + acc("hollow", "🥚 Hollow out", `<div class="m3p-row">${fld("Wall mm", "m3pHow", 2, 'type="number" step="0.1" min="0.2"')}${fld("Drain hole radius", "m3pHod", 0, 'type="number" step="0.1" min="0"')}<button type="button" class="m3p-btn sm" id="m3pHogo">Hollow</button></div><p class="note">Saves material when printing. Works best on simple solid shapes; the thinner the wall, the more fragile.</p>`)
      + acc("round", "🔘 Round edges", `<div class="m3p-row">${fld("Radius mm", "m3pRr", st.round.radius, 'type="number" step="0.1" min="0.1"')}<label>Style<select id="m3pRm"><option value="round"${st.round.mode === "round" ? " selected" : ""}>Rounded</option><option value="chamfer"${st.round.mode === "chamfer" ? " selected" : ""}>Flat cut (chamfer)</option></select></label><button type="button" class="m3p-btn sm" id="m3pRgo">Round edges</button></div><p class="note">Rounds every sharp outside edge and corner of the selected part by the radius you type, so it feels smooth and prints better. Flat faces, holes and inside corners stay as they are. The radius must be smaller than half the thinnest wall.</p>`)
      + acc("split", "✂️ Split", `<div class="m3p-row"><button type="button" class="m3p-btn alt sm" id="m3pSp1">Separate loose pieces</button></div><div class="m3p-row"><label>Cut across<select id="m3pSax"><option value="x">Width (left | right)</option><option value="y" selected>Height (bottom | top)</option><option value="z">Depth (back | front)</option></select></label>${fld("At % of length", "m3pSat", 50, 'type="number" min="1" max="99" step="1"')}<button type="button" class="m3p-btn sm" id="m3pSp2">Cut in two</button></div><p class="note">“Separate loose pieces” turns a one-lump file into selectable parts. “Cut in two” slices the selected part at a flat plane.</p>`)
      + acc("pattern", "🔁 Repeat copies", `<div class="m3p-row"><label>Lay out<select id="m3pPm"><option value="line"${pt.mode === "line" ? " selected" : ""}>In a row</option><option value="circle"${pt.mode === "circle" ? " selected" : ""}>Round a circle</option></select></label><label>${pt.mode === "circle" ? "Turn around" : "Along"}<select id="m3pPa">${[["x", "Left-right (x)"], ["y", "Up-down (y)"], ["z", "Front-back (z)"]].map(([v, l]) => `<option value="${v}"${pt.axis === v ? " selected" : ""}>${l}</option>`).join("")}</select></label></div><div class="m3p-row">${fld("How many in all", "m3pPn", pt.count, 'type="number" step="1" min="2" max="100"')}${pt.mode === "circle" ? fld("Total angle °", "m3pPg", pt.angle, 'type="number" step="1" min="1" max="360"') : fld("Distance mm (centre to centre)", "m3pPs", pt.spacing, 'type="number" step="0.1" placeholder="auto"')}</div>${pt.mode === "circle" ? `<div class="m3p-row">${fld("Centre X", "m3pPx", pt.x, 'type="number" step="0.1" placeholder="middle"')}${fld("Centre Y", "m3pPy", pt.y, 'type="number" step="0.1" placeholder="middle"')}${fld("Centre Z", "m3pPz", pt.z, 'type="number" step="0.1" placeholder="middle"')}</div>` : ""}<div class="m3p-row"><label style="flex-direction:row;align-items:center;gap:6px"><input type="checkbox" id="m3pPj"${pt.join ? " checked" : ""}> join them into one part</label><button type="button" class="m3p-btn sm" id="m3pPgo">Make copies</button></div><p class="note">${pt.mode === "circle" ? "The copies are spread evenly round the centre (empty = the middle of the whole model). 360° = a full ring." : "Empty distance = the part's own length plus 5 mm, so the copies do not touch."} The number counts the part you picked too.</p>`)
      + acc("sculpt", "🖌 Sculpt", `<div class="m3p-row"><label>Brush<select id="m3pSm">${["push|Raise", "pull|Dent", "smooth|Smooth", "flatten|Flatten", "inflate|Inflate"].map((x) => { const [k, l] = x.split("|"); return `<option value="${k}"${st.sculpt.mode === k ? " selected" : ""}>${l}</option>`; }).join("")}</select></label>${fld("Size mm", "m3pSr", st.sculpt.radius, 'type="number" step="0.5" min="0.5"')}<label>Strength <span id="m3pSsV">${st.sculpt.strength}</span><input type="range" id="m3pSs" min="1" max="10" step="1" value="${st.sculpt.strength}"></label></div><div class="m3p-row"><button type="button" class="m3p-btn${st.tool === "sculpt" ? " on" : ""}" id="m3pScGo">${st.tool === "sculpt" ? "● Sculpting — tap to stop" : "Start sculpting"}</button></div><p class="note">Select a part, press Start, then drag over it. Each drag is one step you can undo. Best on parts with lots of triangles (smooth surfaces).</p>`)
      + acc("measure", "📏 Measure", `<div class="m3p-row"><button type="button" class="m3p-btn${st.tool === "measure" ? " on" : ""}" id="m3pMeGo">${st.tool === "measure" ? "● Measuring — tap to stop" : "Start measuring"}</button><button type="button" class="m3p-btn alt sm" id="m3pMeClr">Clear</button></div><p class="note">Tap two spots on the model to see the exact distance in millimetres.</p>${stats ? `<div class="m3p-iss"><span>${esc(sel.name)}: ${stats.size.map((v) => C.round(v, 2)).join(" × ")} mm · volume ${C.round(stats.volume_mm3 / 1000, 2)} cm³ · surface ${C.round(stats.area_mm2 / 100, 1)} cm² · ${stats.triangles} triangles · ${stats.closed ? "solid ✓" : "has open edges"}</span></div>` : ""}`);
  }
  const PARAMS = { rounded_box: [["width", 40], ["height", 20], ["depth", 30], ["radius", 3]], gear: [["teeth", 16], ["radius", 20], ["thickness", 6], ["bore", 3]], nut: [["width", 13], ["thickness", 6], ["bore", 3.5]], bolt: [["width", 13], ["thickness", 5], ["radius", 3], ["length", 25]], tube: [["radius", 15], ["bore", 12], ["height", 30]], torus: [["radius", 20], ["tube", 5]], pyramid: [["width", 30], ["depth", 30], ["height", 30]], star: [["points", 5], ["radius", 20], ["inner", 9], ["thickness", 6]], stairs: [["steps", 5], ["width", 30], ["depth", 10], ["height", 6]], text: [["text", "SYOK"], ["height", 12], ["depth", 3]], thread: [["radius", 4], ["pitch", 2], ["length", 20], ["depth", ""]], box: [["width", 20], ["height", 20], ["depth", 20]], cylinder: [["radius", 10], ["height", 20]], sphere: [["radius", 10]], cone: [["radius", 10], ["height", 20]], gnm: [] };
  const LIB_IC = { rounded_box: "▢", gear: "⚙️", nut: "⬡", bolt: "🔩", tube: "⭕", torus: "🍩", pyramid: "🔺", star: "★", stairs: "🪜", text: "🔤", thread: "🌀", box: "🧊", cylinder: "🥫", sphere: "⚽", cone: "🔻", gnm: "👤" };
  const LIB_LABEL = { rounded_box: "Rounded box", gear: "Gear", nut: "Nut", bolt: "Bolt", tube: "Pipe / ring", torus: "Donut", pyramid: "Pyramid", star: "Star", stairs: "Stairs", text: "3D text", thread: "Screw thread", box: "Box", cylinder: "Cylinder", sphere: "Ball", cone: "Cone", gnm: "Human head" };
  function tabLibrary(a, m) {
    const k = st.lib, pr = PARAMS[k] || [];
    if (k === "gnm") return bx("Shape library", `<div class="m3p-grid">${Object.keys(PARAMS).map((x) => `<button type="button" class="m3p-tile${x === k ? " on" : ""}" data-lib="${x}"><i>${LIB_IC[x]}</i>${LIB_LABEL[x]}</button>`).join("")}</div>`) + (window.SyokGnmUI ? window.SyokGnmUI.html() : bx("Human head", `<p class="note err">The head tool could not be loaded. Reload the page.</p>`)); // (the head panel: app/mesh3d-gnm.js)
    return bx("Shape library", `<div class="m3p-grid">${Object.keys(PARAMS).map((x) => `<button type="button" class="m3p-tile${x === k ? " on" : ""}" data-lib="${x}"><i>${LIB_IC[x]}</i>${LIB_LABEL[x]}</button>`).join("")}</div>`)
      + bx(`${LIB_IC[k]} ${LIB_LABEL[k]} <span class="m3-chip">mm</span>`, `<div class="m3p-row">${pr.map(([n, d]) => fld(n, "m3pL_" + n, (st.libP[k] || {})[n] ?? d, n === "text" ? 'maxlength="30"' : 'type="number" step="0.1"' + (d === "" ? ' placeholder="auto"' : ""))).join("")}</div><div class="m3p-row">${fld("X", "m3pLx", "", 'type="number" step="0.1" placeholder="beside"')}${fld("Y", "m3pLy", "", 'type="number" step="0.1" placeholder="floor"')}${fld("Z", "m3pLz", "", 'type="number" step="0.1" placeholder="middle"')}</div><div class="m3p-row"><label>Colour<input type="color" id="m3pLc" value="#a78bfa" style="padding:2px;height:32px"></label><button type="button" class="m3p-btn" id="m3pLgo">Add to model</button></div>${k === "thread" ? '<p class="note">A thread with a small pitch (under about 1.5 mm) has ridges thinner than most printers can make. Print check will tell you.</p>' : ""}<p class="note">The shape appears with its bottom centre at X / Y / Z (empty = on the floor next to your model). Then cut holes in it or combine it with other parts.</p>`);
  }
  function animList(sel) { return (sel && sel.anim ? sel.anim : []).map((x, i) => `<div class="m3p-step"><span>${i + 1}. ${esc(x.prop)} ${esc(x.axis)} ${+x.from.toFixed(2)}→${+x.to.toFixed(2)} · ${x.duration}s${x.loop ? " · loop" : ""}${x.pingpong ? " · back&forth" : ""}${x.trigger === "click" ? " · on click" : ""}</span></div>`).join(""); }
  function tabAnimate(a, m) {
    const sel = a.S.selected ? m.parts.find((p) => p.name === a.S.selected) : null, any = m.parts.some((p) => p.anim);
    return bx(`Animate <span class="m3-chip">${esc(sel ? sel.name : "tap a part")}</span>`, `<div class="m3p-row"><label>What<select id="m3pAp"><option value="rotate">Spin</option><option value="move">Slide</option><option value="scale">Grow / shrink</option></select></label><label>Around / along<select id="m3pAa"><option value="y">Up-down (y)</option><option value="x">Left-right (x)</option><option value="z">Front-back (z)</option></select></label></div><div class="m3p-row">${fld("From", "m3pAf", 0, 'type="number" step="0.1"')}${fld("To (° / mm / ×)", "m3pAt", 360, 'type="number" step="0.1"')}${fld("Seconds", "m3pAd", 3, 'type="number" step="0.1" min="0.1"')}${fld("Start at s", "m3pAs", 0, 'type="number" step="0.1" min="0"')}</div><div class="m3p-row"><label style="flex-direction:row;align-items:center;gap:6px"><input type="checkbox" id="m3pAl" checked> repeat</label><label style="flex-direction:row;align-items:center;gap:6px"><input type="checkbox" id="m3pAb"> back &amp; forth</label><label style="flex:1">Plays<select id="m3pAtr"><option value="auto">by itself</option><option value="click">when tapped</option></select></label></div><div class="m3p-row"><button type="button" class="m3p-btn" id="m3pAgo">Add animation</button><button type="button" class="m3p-btn alt sm" id="m3pAclr" ${sel && sel.anim ? "" : "disabled"}>Clear this part</button></div>${animList(sel)}<p class="note">Spin: To = degrees (360 = one turn). Slide: To = millimetres. Grow: From 1 → To 1.5. “When tapped” plays when you tap the part (here and on the exported page).</p>`)
      + bx("Preview", `<div class="m3p-row"><button type="button" class="m3p-btn alt sm" id="m3pPlay">${st.playing ? "⏸ Pause" : "▶ Play"}</button><button type="button" class="m3p-btn alt sm" id="m3pRestart">⏮ Restart</button><button type="button" class="m3p-btn sm" id="m3pEmbed" ${any ? "" : "disabled"}>🌐 Make interactive page</button></div><p class="note">${any ? "The exported page spins, plays your animations and reacts to taps. Share it as a file or put it on any website." : "Add an animation to a part first."}</p>`);
  }
  const BEDS = [["220,250,220", "Ender 3 / similar (220×250×220)"], ["256,256,256", "Bambu Lab (256×256×256)"], ["250,210,210", "Prusa MK4 (250×210×210)"], ["180,180,180", "Small printer (180³)"], ["300,300,400", "Large printer (300×300×400)"]];
  const mm1 = (v) => Number(v).toFixed(1);
  /** Millimetres in words, never "0.0 mm": anything that would round to it reads "under 0.1 mm". */
  const mmw = (v) => (Number(v) < 0.05 ? "under 0.1 mm" : `${mm1(v)} mm`);
  /** Plain words for one part's wall thickness from the print check. */
  function wallWords(w) {
    if (!w) return "";
    if (w.skipped) return w.skipped === "too detailed" ? "Walls: skipped, too detailed" : w.skipped === "not a closed solid" ? "Walls: not measured (the surface has holes)" : "Walls: could not be measured";
    // runs_out (from the check): "sharp" — the material narrows to a sharp edge; "pinch" — to almost nothing in places
    if (w.low == null) return w.runs_out ? `Walls: no flat walls, tapers to a thin, sharp edge (typical ${mmw(w.median)})` : `Walls: solid all through, no thin walls (typical ${mmw(w.median)})`;
    const end = w.runs_out === "sharp" ? ", narrowing to a sharp edge" : w.runs_out === "pinch" ? ", narrowing to almost nothing in places" : w.min < w.low - 0.05 ? ` (one spot ${mmw(w.min)})` : "";
    return `Walls: thinnest ${mmw(w.low)}, typical ${mmw(w.median)}${end}`;
  }
  /** Plain words for how two parts meet. */
  function meetWords(c) {
    const a = `“${esc(c.a)}”`, b = `“${esc(c.b)}”`;
    if (c.kind === "floating") return `🎈 ${a} floats ${mmw(c.distance_mm)} above the bottom of the model and touches nothing that holds it up`;
    if (c.kind === "overlapping") return c.inside ? `🔗 “${esc(c.inside)}” is completely inside ${c.inside === c.a ? b : a}` : `🔗 ${a} and ${b} overlap (they share ${c.estimated ? "about " : ""}${C.round(c.overlap_mm3, 1)} mm³)`;
    if (c.kind === "touching") return `🤝 ${a} and ${b} touch`;
    if (c.kind === "small gap") return `⚠️ ${a} and ${b} have a small gap: ${C.round(c.distance_mm, 2)} mm — may fuse when printed`;
    return `${a} and ${b} are apart`;
  }
  const MEET_ROWS = 12; // more rows than this are summed up in one line
  /** The numbers part of the print check: wall thickness per part, then how the parts meet. Rows wrap; nothing is cut off. */
  function checkNumbers(r) {
    const row = (flag, html) => `<div class="m3p-step m3p-wrap" role="button" tabindex="0" data-flag="${esc(flag)}" style="cursor:pointer"><span>${html}</span></div>`;
    const walls = (r.parts || []).filter((p) => p.wall).map((p) => row(p.name, `<b>${esc(p.name)}</b> · ${esc(wallWords(p.wall))}`)).join("");
    let out = walls ? `<div id="m3pWalls"><p class="note" style="margin:6px 0 2px"><b>Wall thickness</b> (how thick the material is, in mm)</p>${walls}</div>` : "";
    if ((r.parts || []).length > 1) {
      const all = r.contacts || [], list = all.filter((c) => c.kind !== "apart"), apart = all.length - list.length, shown = list.slice(0, MEET_ROWS), rest = list.slice(MEET_ROWS);
      const count = (k) => rest.filter((c) => c.kind === k).length, restWords = ["overlapping", "touching", "small gap", "floating"].map((k) => [k, count(k)]).filter(([, n]) => n).map(([k, n]) => `${n} ${k === "small gap" ? "with a small gap" : k}`).join(", ");
      out += `<div id="m3pMeet"><p class="note" style="margin:8px 0 2px"><b>How parts meet</b></p>${shown.map((c) => row(c.a, meetWords(c))).join("")}${rest.length ? `<p class="note" style="margin:2px 0 0">…and ${rest.length} more pair${rest.length === 1 ? "" : "s"} (${restWords}).</p>` : ""}${apart ? `<p class="note" style="margin:2px 0 0">${apart} pair${apart === 1 ? " is" : "s are"} well apart (more than 0.5 mm).</p>` : ""}${r.contacts_note ? `<p class="note" style="margin:2px 0 0">${esc(r.contacts_note)}</p>` : ""}${!list.length && !apart && !r.contacts_note ? '<p class="note" style="margin:2px 0 0">Nothing to compare.</p>' : ""}</div>`;
    }
    return out;
  }
  /** The heading over the result: ready, printable with warnings, or problems. */
  const checkTitle = (r) => (!r.ok ? `⚠️ ${r.errors} problem${r.errors === 1 ? "" : "s"}, ${r.warnings} warning${r.warnings === 1 ? "" : "s"}` : r.warnings ? `🟡 Printable, but check ${r.warnings} warning${r.warnings === 1 ? "" : "s"}` : "✅ Ready to print");
  function tabCheck(a, m) {
    const r = st.check;
    return bx("Print check", `<p class="note" style="margin-top:0">Looks for holes in the surface, inside-out faces, thin walls, parts that overlap, nearly touch or float, and models that are too big. Shows wall thickness in millimetres.</p><div class="m3p-row"><label style="flex:2">My printer<select id="m3pBed">${BEDS.map(([v, l]) => `<option value="${v}"${v === st.bed ? " selected" : ""}>${l}</option>`).join("")}</select></label><button type="button" class="m3p-btn" id="m3pChk">Check now</button></div>`)
      + (r ? bx(checkTitle(r), `<p class="note" style="margin-top:0">Size ${r.size.join(" × ")} mm</p>${checkNumbers(r)}${r.issues.map((i) => `<div class="m3p-iss ${i.level}" ${i.part ? `data-flag="${esc(i.part)}" style="cursor:pointer"` : ""}><span>${i.level === "error" ? "⛔" : i.level === "warn" ? "⚠️" : "ℹ️"}</span><span>${esc(i.text)}</span></div>`).join("") || '<p class="note ok">No problems found.</p>'}<div class="m3p-row"><button type="button" class="m3p-btn alt sm" data-act="floor">⤓ Centre on floor</button></div><p class="note">Tap a problem to find the part. Fix open surfaces by combining/cutting with the Tools, or export as 3MF and let your slicer repair it.</p>`) : "");
  }
  function tabExport(a, m) {
    const row = (items) => `<div class="m3p-grid">${items.map(([act, ic, lab]) => `<button type="button" class="m3p-tile" data-act="x:${act}"><i>${ic}</i>${lab}</button>`).join("")}</div>`;
    return bx("Download a file", row([["glb", "📦", "GLB"], ["stl", "🖨", "STL"], ["3mf", "🧩", "3MF"], ["obj", "📄", "OBJ"], ["ply", "🔷", "PLY"], ["blender", "🅱️", "Blender"]]) + '<p class="note">STL / 3MF / OBJ are in millimetres for 3D printing. GLB is the web/AR format (keeps colours and all picture layers).</p>')
      + bx("Show it off", row([["embed", "🌐", "Web page"], ["ar", "📱", "AR"], ["shot", "📷", "Screenshot"], ["turn", "🎞", "Turntable"], ["render", "🖼", "Studio render"]]) + '<p class="note">“Web page” is one .html file with your animations. “Studio render” makes a clean picture with soft shadows at high resolution.</p>')
      + bx("More in other tools", `<p class="note" style="margin-top:0"><b>Polish or sculpt:</b> <a href="https://www.blender.org/" target="_blank" rel="noopener">Blender</a> (free) — use “Blender” above, it saves the file and a ready script.<br><b>Interactive 3D websites:</b> <a href="https://spline.design/" target="_blank" rel="noopener">Spline</a>.<br><b>Simple CAD for beginners:</b> <a href="https://www.tinkercad.com/" target="_blank" rel="noopener">Tinkercad</a> (import the STL).<br><b>Film-quality renders:</b> a cloud render farm such as <a href="https://www.foxrenderfarm.com/" target="_blank" rel="noopener">Fox Renderfarm</a> after “Blender”.</p>`)
      + bx("Share", `<div class="m3p-row"><button type="button" class="m3p-btn" data-act="share">${a.S.shared ? "💾 Save new version to team" : "👥 Share with team"}</button></div>`);
  }
  function bindTab(side, a, m) {
    const tab = st.tab; if (a.bindAi) a.bindAi(side);
    side.querySelectorAll("[data-part]").forEach((el) => el.addEventListener("click", () => { a.S.selected = a.S.selected === el.dataset.part ? null : el.dataset.part; a.rebuildScene(m, false); a.render(); }));
    $("m3pRen")?.addEventListener("click", () => { const s = needSel(); if (!s) return; const nm = prompt("New name for " + a.S.selected + ":", a.S.selected); if (nm && nm.trim()) run([{ op: "rename_part", target: tgt(), name: nm.trim() }], "Renamed to " + nm.trim() + "."); });
    $("m3Go")?.addEventListener("click", () => a.runPrompt().catch((e) => a.setNote(e.message, "err")));
    $("m3Prompt")?.addEventListener("keydown", (e) => { if (e.key === "Enter" && !e.shiftKey) { e.preventDefault(); a.runPrompt().catch((err) => a.setNote(err.message, "err")); } });
    const log = $("m3Log"); if (log) log.scrollTop = log.scrollHeight; if (window.SyokMesh3DCommunity && window.SyokMesh3DCommunity.paint) window.SyokMesh3DCommunity.paint();
    side.querySelectorAll("[data-rm]").forEach((b) => b.addEventListener("click", () => removeStep(+b.dataset.rm)));
    $("m3pSize")?.addEventListener("click", () => {
      const b = a.S.selected ? C.partBox(m.parts.find((p) => p.name === a.S.selected)) : C.modelBox(m); if (!b) return; const lock = $("m3pLock").checked, ops = [], ids = [["x", "m3pW"], ["y", "m3pH"], ["z", "m3pD"]];
      const changed = ids.filter(([ax, id], i) => Math.abs(num(id, b.size[i]) - b.size[i]) > 0.005);
      if (!changed.length) return a.setNote("Type a new width, height or depth first.", "err");
      if (lock) { const [ax, id] = changed[0], i = "xyz".indexOf(ax); ops.push({ op: "resize", target: tgt(), axis: ax, mm: num(id, b.size[i]), uniform: true }); }
      else for (const [ax, id] of changed) ops.push({ op: "resize", target: tgt(), axis: ax, mm: num(id, 1), uniform: false });
      run(ops, "Set the size exactly.");
    });
    // look
    side.querySelectorAll("[data-preset]").forEach((b) => b.addEventListener("click", () => run([{ op: "preset", target: tgt(), name: b.dataset.preset }], b.dataset.preset + " material applied.")));
    $("m3pColGo")?.addEventListener("click", () => run([{ op: "color", target: tgt(), hex: $("m3pCol").value }], "Colour applied."));
    for (const [id, vid] of [["m3pMet", "m3pMetV"], ["m3pRou", "m3pRouV"], ["m3pOpa", "m3pOpaV"]]) $(id)?.addEventListener("input", (e) => { $(vid).textContent = e.target.value; });
    $("m3pMatGo")?.addEventListener("click", () => run([{ op: "material", target: tgt(), metal: num("m3pMet", 0), rough: num("m3pRou", 0.6), opacity: num("m3pOpa", 1) }], "Material adjusted."));
    if (tab === "look" && Maps) Maps.lookBind(side, a, m.parts.find((q) => q.name === a.S.selected) || m.parts[0], { run, setView(v) { st.mview = v; a.rebuildScene(a.S.hist.model, false); a.paintHud(); a.renderSide(); } });
    // tools
    side.querySelectorAll("details[data-acc]").forEach((d) => d.addEventListener("toggle", () => { st.open[d.dataset.acc] = d.open; }));
    $("m3pHsh")?.addEventListener("change", (e) => { st.hole.shape = e.target.value; }); $("m3pHax")?.addEventListener("change", (e) => { st.hole.axis = e.target.value; });
    $("m3pHpick")?.addEventListener("click", () => { st.pickFor = st.pickFor === "hole" ? null : "hole"; if (st.pickFor) a.setNote("Now tap the model where the hole should go.", ""); syncChrome(); $("m3pHpick").classList.toggle("on", !!st.pickFor); });
    $("m3pHgo")?.addEventListener("click", () => {
      if (!needSel("Tap the part you want to cut a hole in first.")) return; const sh = $("m3pHsh").value, op = { op: "hole", target: tgt(), shape: sh, axis: $("m3pHax").value, radius: num("m3pHr", 3), width: num("m3pHw", 10), height: num("m3pHh", 10), depth: num("m3pHd", 10) };
      for (const [k, id] of [["x", "m3pHx"], ["y", "m3pHy"], ["z", "m3pHz"]]) { const v = numOrU(id); if (v !== undefined) op[k] = v; } st.pickFor = null; run([op], "Cut a " + (sh === "cylinder" ? "round hole" : sh === "box" ? "square notch" : "dent") + ".");
    });
    $("m3pBgo")?.addEventListener("click", () => { if (!needSel("Tap the part to change first, then choose what to combine it with.")) return; const w = $("m3pBw").value, md = $("m3pBm").value; run([{ op: "boolean", target: tgt(), mode: md, with: w, keep_tool: $("m3pBk").checked }], (md === "union" ? "Joined " : md === "subtract" ? "Cut " + w + " out of " : "Kept the overlap of ") + a.S.selected + (md === "union" ? " and " + w : "") + "."); });
    $("m3pHogo")?.addEventListener("click", () => { if (needSel("Tap the part to hollow first.")) run([{ op: "hollow", target: tgt(), wall: num("m3pHow", 2), drain: num("m3pHod", 0) || undefined }], "Hollowed out with " + num("m3pHow", 2) + " mm walls."); });
    $("m3pRr")?.addEventListener("change", (e) => { const v = parseFloat(e.target.value); if (Number.isFinite(v)) st.round.radius = v; }); $("m3pRm")?.addEventListener("change", (e) => { st.round.mode = e.target.value; });
    $("m3pRgo")?.addEventListener("click", () => {
      if (!needSel("Tap the part whose edges you want to round first.")) return; const r = num("m3pRr", NaN), mode = $("m3pRm").value === "chamfer" ? "chamfer" : "round";
      if (!(r > 0)) { a.setNote("Type a radius greater than 0 (in mm) first.", "err"); return; } if (st.rounding) return; st.round = { radius: r, mode };
      // Rounding can take a second or two, and the page cannot draw while it works: so first say "Working…", let the browser
      // put that on screen (one drawn frame), and only then start. A second click meanwhile is ignored.
      // If the model is replaced in that moment the step is dropped — and said so, so “Working…” never stays on screen with nothing working.
      const ops = [{ op: "round_edges", target: tgt(), radius: r, mode }], say = mode === "chamfer" ? "Cut the sharp edges of " + a.S.selected + " flat, " + r + " mm in from each edge." : "Rounded the sharp edges of " + a.S.selected + " with a " + r + " mm radius.", h = a.S.hist;
      st.rounding = true; a.setNote("Working… " + (mode === "chamfer" ? "cutting" : "rounding") + " the edges of " + a.S.selected + ". This can take a few seconds.", "");
      let gone = false; const go = () => { if (gone) return; gone = true; st.rounding = false; if (A().S.hist === h) run(ops, say); else A().setNote("The edges were not " + (mode === "chamfer" ? "cut" : "rounded") + ": the model was changed just as that was starting. Please do it again.", "err"); }; requestAnimationFrame(() => setTimeout(go, 20));
      // A tab in the background draws no frames, so there a timer starts the work instead. A visible tab always waits for its
      // frame: on a slow or busy computer that first frame can take longer than any fixed timer, and starting early would freeze
      // the page before "Working…" was ever drawn.
      const fallback = () => { if (gone) return; if (document.hidden) go(); else setTimeout(fallback, 200); }; setTimeout(fallback, 200);
    });
    $("m3pSp1")?.addEventListener("click", () => { if (needSel("Tap the part to split first.")) run([{ op: "split_pieces", target: tgt() }], "Split into separate pieces."); });
    $("m3pSp2")?.addEventListener("click", () => { if (needSel("Tap the part to cut first.")) run([{ op: "split_plane", target: tgt(), axis: $("m3pSax").value, at_fraction: clampN(num("m3pSat", 50), 1, 99) / 100 }], "Cut in two."); });
    // what is typed in the Repeat copies box is kept, so switching the layout (which redraws the box) loses nothing
    for (const [id, k] of [["m3pPn", "count"], ["m3pPs", "spacing"], ["m3pPg", "angle"], ["m3pPx", "x"], ["m3pPy", "y"], ["m3pPz", "z"]]) $(id)?.addEventListener("input", (e) => { st.pat[k] = e.target.value; });
    $("m3pPj")?.addEventListener("change", (e) => { st.pat.join = e.target.checked; });
    $("m3pPm")?.addEventListener("change", (e) => { st.pat.mode = e.target.value; st.pat.axis = e.target.value === "circle" ? "y" : "x"; a.renderSide(); });
    $("m3pPa")?.addEventListener("change", (e) => { st.pat.axis = e.target.value; });
    $("m3pPgo")?.addEventListener("click", () => {
      if (!needSel("Tap the part you want to copy first.")) return; const circle = st.pat.mode === "circle", n = Math.round(num("m3pPn", 3)), op = { op: "pattern", target: tgt(), mode: st.pat.mode, count: n, axis: $("m3pPa").value, join: $("m3pPj").checked };
      if (circle) { op.angle = num("m3pPg", 360); for (const [k, id] of [["x", "m3pPx"], ["y", "m3pPy"], ["z", "m3pPz"]]) { const v = numOrU(id); if (v !== undefined) op[k] = v; } } else { const v = numOrU("m3pPs"); if (v !== undefined) op.spacing = v; }
      run([op], (op.join ? "Made " + n + " joined copies of " : "Made " + n + " of ") + a.S.selected + (circle ? " round a circle." : " in a row."));
    });
    $("m3pSm")?.addEventListener("change", (e) => { st.sculpt.mode = e.target.value; }); $("m3pSr")?.addEventListener("change", (e) => { st.sculpt.radius = Math.max(0.5, parseFloat(e.target.value) || 5); });
    $("m3pSs")?.addEventListener("input", (e) => { st.sculpt.strength = +e.target.value; $("m3pSsV").textContent = e.target.value; });
    $("m3pScGo")?.addEventListener("click", () => { if (st.tool !== "sculpt" && !needSel("Tap the part you want to sculpt first.")) return; setTool("sculpt"); });
    $("m3pMeGo")?.addEventListener("click", () => setTool("measure")); $("m3pMeClr")?.addEventListener("click", () => { st.mpts = []; drawOverlay(); measureReadout(); });
    // library
    side.querySelectorAll("[data-lib]").forEach((b) => b.addEventListener("click", () => { st.lib = b.dataset.lib; a.renderSide(); }));
    if (tab === "library" && st.lib === "gnm" && window.SyokGnmUI) window.SyokGnmUI.bind(side, a);
    $("m3pLgo")?.addEventListener("click", () => {
      const k = st.lib, o = {}; st.libP[k] = {}; for (const [n, d] of PARAMS[k]) { const e = $("m3pL_" + n); const raw = e ? e.value : String(d); if (n === "text") { o[n] = raw; } else { const v = parseFloat(raw); if (Number.isFinite(v)) o[n] = v; else if (d !== "") o[n] = d; } st.libP[k][n] = e ? e.value : d; }
      for (const [kk, id] of [["x", "m3pLx"], ["y", "m3pLy"], ["z", "m3pLz"]]) { const v = numOrU(id); if (v !== undefined) o[kk] = v; }
      const hex = $("m3pLc").value; let op;
      if (["box", "cylinder", "sphere", "cone"].includes(k)) { op = { op: "add_shape", shape: k, hex, ...o }; const b = C.modelBox(a.S.hist.model); const h = k === "sphere" ? o.radius : o.height || 20; if (op.x === undefined) op.x = b ? b.max[0] + (o.width || o.radius || 10) + 10 : 0; if (op.y === undefined) op.y = (b ? b.min[1] : 0) + (k === "sphere" ? o.radius : h / 2); if (op.z === undefined) op.z = b ? b.center[2] : 0; }
      else op = { op: "add_model", kind: k, color: hex, ...o };
      if (run([op], "Added " + LIB_LABEL[k].toLowerCase() + ".")) { const pm = A().S.hist.model; A().S.selected = pm.parts[pm.parts.length - 1].name; A().rebuildScene(pm, false); A().render(); }
    });
    // animate
    $("m3pAgo")?.addEventListener("click", () => { if (!needSel("Tap the part to animate first.")) return; const pr = $("m3pAp").value; run([{ op: "animate", target: tgt(), prop: pr, axis: $("m3pAa").value, from: num("m3pAf", pr === "scale" ? 1 : 0), to: num("m3pAt", 360), duration: num("m3pAd", 3), start: num("m3pAs", 0), loop: $("m3pAl").checked, pingpong: $("m3pAb").checked, trigger: $("m3pAtr").value }], "Animation added."); });
    $("m3pAclr")?.addEventListener("click", () => run([{ op: "clear_animation", target: tgt() }], "Animation cleared."));
    $("m3pPlay")?.addEventListener("click", () => { st.playing = !st.playing; if (st.playing) st.t0 = performance.now(); $("m3pPlay").textContent = st.playing ? "⏸ Pause" : "▶ Play"; });
    $("m3pRestart")?.addEventListener("click", () => { st.t0 = performance.now(); st.clicks = {}; st.playing = true; $("m3pPlay") && ($("m3pPlay").textContent = "⏸ Pause"); });
    $("m3pEmbed")?.addEventListener("click", () => exportAs("embed"));
    // check
    $("m3pBed")?.addEventListener("change", (e) => { st.bed = e.target.value; });
    $("m3pChk")?.addEventListener("click", () => { const bed = st.bed.split(",").map(Number); a.setNote("Checking…", ""); setTimeout(() => { st.check = Pro.printCheck(m, { bed }); st.checkFor = m; st.checkBed = st.bed; st.flag = st.check.issues.filter((i) => i.part && i.level !== "info").map((i) => i.part); a.rebuildScene(m, false); a.renderSide(); a.setNote(!st.check.ok ? "Print check found problems." : st.check.warnings ? `Print check: printable, but check ${st.check.warnings} warning${st.check.warnings === 1 ? "" : "s"}.` : "✓ Print check passed.", !st.check.ok ? "err" : st.check.warnings ? "" : "ok"); }, 30); });
    side.querySelectorAll("[data-flag]").forEach((el) => { const go = () => { a.S.selected = el.dataset.flag; a.rebuildScene(m, false); a.render(); }; el.addEventListener("click", go); el.addEventListener("keydown", (e) => { if (e.key === "Enter" || e.key === " ") { e.preventDefault(); go(); } }); });
  }
  const clampN = (v, lo, hi) => Math.min(hi, Math.max(lo, v));

  // ------------------------------------------------------------------ viewer: textures, wireframe, animation, tools
  const Maps = window.SyokMesh3DMaps; // reading, showing and writing the picture layers (mesh3d-maps.js, loaded before this file)
  Pro.viewNote = () => (st.mview === "full" || !Maps ? "" : " · showing " + Maps.VIEWS.find((v) => v[0] === st.mview)[1].toLowerCase());
  Pro.decorate = function (t, mat, mesh, p, a) {
    mat.wireframe = st.wire;
    if (st.flag.includes(p.name)) { mat.emissive.set(0xff3355); mat.emissiveIntensity = 0.35; }
    if (Maps) Maps.dress(t, mat, mesh, p, a, st.mview);
    mesh.userData.anim = p.anim || null; const b = C.partBox(p); mesh.userData.ctr = b ? b.center : [0, 0, 0];
  };
  function ensureHandlers(a) {
    const V = a.V, el = V.renderer && V.renderer.domElement; if (!el || el.dataset.m3p) return; el.dataset.m3p = "1";
    el.addEventListener("pointerdown", (e) => { if (a.showingBefore && a.showingBefore()) return; if (st.tool !== "sculpt" || !a.S.selected || e.button !== 0) return; const hit = rayHit(a, e, true); if (!hit) return; const part = a.S.hist.model.parts.find((p) => p.name === a.S.selected); if (!part) return; if (part.pos.length / 3 > 60000) { a.setNote("This part has too many triangles to sculpt live (over 60,000 points). Use a lighter file.", "err"); return; } V.controls.enabled = false; el.setPointerCapture && el.setPointerCapture(e.pointerId); st.stroke = { name: a.S.selected, work: { pos: new Float32Array(part.pos), idx: part.idx }, dabs: [], last: null };
      // The picture on screen shares its points with the model itself. The live preview must not write into those (it used to:
      // the stroke was then applied a second time on top of its own preview, and Undo could not take it back), so for the
      // length of the stroke the picture gets its own copy of the points.
      const shown = V.meshes.find((m) => m.userData.part === a.S.selected); if (shown) shown.geometry.setAttribute("position", new (a.T().BufferAttribute)(new Float32Array(part.pos), 3));
      stroke(a, hit.point, e); e.stopPropagation(); }, true);
    el.addEventListener("pointermove", (e) => { if (!st.stroke) return; const hit = rayHit(a, e, true); if (hit) stroke(a, hit.point, e); }, true);
    const end = (e) => { if (!st.stroke) return; const s = st.stroke; st.stroke = null; V.controls.enabled = true; if (!s.dabs.length) return; const cuts = []; for (let i = 0; i < s.dabs.length; i += 600) cuts.push(s.dabs.slice(i, i + 600)); const mode = st.sculpt.mode === "inflate" ? "inflate" : st.sculpt.mode; if (!run(cuts.map((d) => ({ op: "sculpt", target: { part: s.name }, mode, dabs: d })), "Sculpted " + s.name + ".")) { const a = A(); if (a.S.hist) a.rebuildScene(a.S.hist.model, false); } }; // if the stroke could not be applied, the preview is taken off the screen again
    el.addEventListener("pointerup", end, true);
    // a stroke the browser takes away (a touch that turns into a scroll, a call coming in) is dropped, not half-applied
    el.addEventListener("pointercancel", () => { if (!st.stroke) return; st.stroke = null; V.controls.enabled = true; if (a.S.hist) a.rebuildScene(a.S.hist.model, false); }, true);
  }
  function rayHit(a, e, onlySelected) {
    const t = a.T(), V = a.V, r = V.renderer.domElement.getBoundingClientRect(), mv = new t.Vector2(((e.clientX - r.left) / r.width) * 2 - 1, -((e.clientY - r.top) / r.height) * 2 + 1), rc = new t.Raycaster(); rc.setFromCamera(mv, V.camera);
    return rc.intersectObjects(onlySelected ? V.meshes.filter((m) => m.userData.part === a.S.selected) : V.meshes, false)[0] || null;
  }
  function stroke(a, pt, e) {
    const s = st.stroke, R = Math.max(0.5, st.sculpt.radius), mode = st.sculpt.mode, k = st.sculpt.strength / 10;
    if (s.last && Math.hypot(pt.x - s.last[0], pt.y - s.last[1], pt.z - s.last[2]) < R * 0.3) return;
    const S = mode === "smooth" || mode === "flatten" ? Math.min(1, k * 0.8) : k * R * 0.3 * (mode === "inflate" ? 1 : 1);
    const dab = [+pt.x.toFixed(3), +pt.y.toFixed(3), +pt.z.toFixed(3), R, +S.toFixed(4)]; s.last = [pt.x, pt.y, pt.z]; if (s.dabs.length >= 3000) return; s.dabs.push(dab);
    Pro.sculptPart(s.work, mode === "inflate" ? "push" : mode, [dab]);
    const mesh = a.V.meshes.find((m) => m.userData.part === s.name); if (mesh) { const pa = mesh.geometry.getAttribute("position"); pa.array.set(s.work.pos); pa.needsUpdate = true; mesh.geometry.computeVertexNormals(); mesh.geometry.computeBoundingSphere(); }
  }
  function drawOverlay() {
    const a = A(), V = a.V; if (!V.scene || !a.T()) return; const t = a.T();
    if (!V.overlay) { V.overlay = new t.Group(); V.scene.add(V.overlay); }
    while (V.overlay.children.length) { const o = V.overlay.children.pop(); o.geometry && o.geometry.dispose(); o.material && o.material.dispose(); }
    const b = a.S.hist ? C.modelBox(a.S.hist.model) : null, r = b ? Math.max(...b.size) * 0.01 : 1;
    for (const p of st.mpts) { const s = new t.Mesh(new t.SphereGeometry(r, 12, 8), new t.MeshBasicMaterial({ color: 0xa855f7, depthTest: false })); s.position.set(p[0], p[1], p[2]); s.renderOrder = 10; V.overlay.add(s); }
    if (st.mpts.length === 2) { const g = new t.BufferGeometry().setFromPoints(st.mpts.map((p) => new t.Vector3(...p))); const l = new t.Line(g, new t.LineBasicMaterial({ color: 0xfacc15, depthTest: false })); l.renderOrder = 11; V.overlay.add(l); }
  }
  function measureReadout() {
    const view = $("m3View"); if (!view) return; let el = $("m3Meas");
    if (st.tool !== "measure") { if (el) el.hidden = true; return; }
    if (!el) { el = document.createElement("div"); el.id = "m3Meas"; el.className = "m3p-meas"; view.appendChild(el); }
    el.hidden = false; const p = st.mpts;
    el.innerHTML = p.length === 2 ? `📏 <b>${C.round(Math.hypot(p[0][0] - p[1][0], p[0][1] - p[1][1], p[0][2] - p[1][2]), 2)} mm</b> <span style="opacity:.75">(Δx ${C.round(Math.abs(p[0][0] - p[1][0]), 2)} · Δy ${C.round(Math.abs(p[0][1] - p[1][1]), 2)} · Δz ${C.round(Math.abs(p[0][2] - p[1][2]), 2)})</span>` : p.length === 1 ? "📏 Tap a second point…" : "📏 Tap the first point on the model";
  }
  async function ensureEnv(a) {
    const V = a.V; if (!V.scene || V.scene.environment || V.envBusy || !Maps) return; V.envBusy = true;
    try { const t = a.T(); await Maps.loadRoom(); const tex = Maps.roomTexture(t, V.renderer); if (tex) { V.scene.environment = tex; V.scene.environmentIntensity = 0.3; V.env = true; Maps.reflectAll(V); } } catch { /* shiny metals just look darker */ }
    V.envBusy = false;
  }
  Pro.afterScene = function (a) { if (Maps) Maps.sweep(a.V.meshes); ensureEnv(a); ensureHandlers(a); if (a.V.grid) a.V.grid.visible = st.grid; if (a.V.controls) a.V.controls.autoRotate = st.spin; drawOverlay(); measureReadout(); if (window.SyokMesh3DMotion && window.SyokMesh3DMotion.afterScene) window.SyokMesh3DMotion.afterScene(); };
  Pro.pick = function (e, a) {
    if (st.pickFor === "hole") { const hit = rayHit(a, e, false); if (hit) { for (const [k, id] of [["x", "m3pHx"], ["y", "m3pHy"], ["z", "m3pHz"]]) { const i = $(id); if (i) i.value = +hit.point[k].toFixed(2); } a.setNote("Spot picked — press “Cut it”.", "ok"); st.pickFor = null; $("m3pHpick")?.classList.remove("on"); syncChrome(); } return true; }
    if (st.tool === "measure") { const hit = rayHit(a, e, false); if (hit) { if (st.mpts.length >= 2) st.mpts = []; st.mpts.push([hit.point.x, hit.point.y, hit.point.z]); drawOverlay(); measureReadout(); } return true; }
    if (st.tool === "sculpt") return true;
    const hit = rayHit(a, e, false); if (hit && hit.object.userData.anim) st.clicks[hit.object.userData.part] = performance.now();
    return false;
  };
  Pro.frame = function (a) {
    const t = a.T(); if (!t || !a.V.meshes.length) return; const now = performance.now(), sec = (now - st.t0) / 1000;
    for (const m of a.V.meshes) {
      const an = m.userData.anim; if (!an || !an.length) continue;
      if (!st.playing && !m.userData.animOn) continue; m.userData.animOn = true; if (!st.playing) continue;
      const ck = st.clicks[m.userData.part], s = Pro.animSample({ anim: an }, sec, ck === undefined ? null : (now - ck) / 1000), c = m.userData.ctr;
      m.matrixAutoUpdate = false;
      const T1 = new t.Matrix4().makeTranslation(c[0] + s.move[0], c[1] + s.move[1], c[2] + s.move[2]), R = new t.Matrix4().makeRotationFromEuler(new t.Euler(s.rot[0] * Math.PI / 180, s.rot[1] * Math.PI / 180, s.rot[2] * Math.PI / 180)), S = new t.Matrix4().makeScale(s.scale[0], s.scale[1], s.scale[2]), T2 = new t.Matrix4().makeTranslation(-c[0], -c[1], -c[2]);
      m.matrix.copy(T1).multiply(R).multiply(S).multiply(T2); m.matrixWorldNeedsUpdate = true;
    }
  };

  // ------------------------------------------------------------------ export, render, AR
  const saveBlob = (blob, name) => { const u = URL.createObjectURL(blob), el = document.createElement("a"); el.href = u; el.download = name; document.body.appendChild(el); el.click(); el.remove(); setTimeout(() => URL.revokeObjectURL(u), 4000); };
  const safeName = (a) => (a.S.name || "model").replace(/[^\w.-]+/g, "_");
  /** forSave: a project being saved. The file then names its movements instead of holding them, so a save never waits for (or fails on) the movement files. */
  async function glbBuffer(a, model, forSave) {
    const t = await a.three(), scene = new t.Scene(), pics = new Map(); let pi = -1;
    for (const p of model.parts) { pi++;
      const g = new t.BufferGeometry(), pos = new Float32Array(p.pos.length); for (let i = 0; i < pos.length; i++) pos[i] = p.pos[i] / 1000;
      g.setAttribute("position", new t.BufferAttribute(pos, 3)); if (p.idx) g.setIndex(new t.BufferAttribute(p.idx, 1)); if (p.uv && p.uv.length === pos.length / 3 * 2) g.setAttribute("uv", new t.BufferAttribute(p.uv, 2)); if (p.maps && p.maps.normal && Maps) g.setAttribute("normal", new t.BufferAttribute(Maps.seamNormals(p.pos, p.idx), 3)); else g.computeVertexNormals();
      const mat = new t.MeshStandardMaterial({ color: new t.Color(p.color[0], p.color[1], p.color[2]), metalness: p.metal, roughness: p.rough, transparent: p.opacity < 1, opacity: p.opacity });
      if (Maps && (Maps.layersOf(p, pics) || Maps.glowOf(p))) mat.name = Maps.MAT_NAME + pi; // its pictures go in below, byte for byte (the exporter would redraw them)
      const mesh = new t.Mesh(g, mat); mesh.name = p.name; mesh.userData.syokName = p.name; scene.add(mesh); // exact name in the file's "extras" (three.js changes spaces in `name` to underscores on loading)
    }
    const out = await new Promise((res, rej) => new t.GLTFExporter().parse(scene, res, rej, { binary: true }));
    const glb = out instanceof ArrayBuffer ? (Maps ? Maps.patchGlb(out, model.parts, pics) : out) : new TextEncoder().encode(JSON.stringify(out)).buffer; const Mv = window.SyokMesh3DMotion, Sh = window.SyokMesh3DShare, done = Mv ? (forSave ? await Mv.keepRig(glb, model) : await Mv.toGlb(glb, model)) : glb; return !forSave && Sh && Sh.credited ? await Sh.credited(done, a.S) : done; // shared models inside: their credit goes into a downloaded file; skeleton and movements (mesh3d-motion.js) go in last
  }
  const b64 = (buf) => { const u = new Uint8Array(buf); let s = ""; for (let i = 0; i < u.length; i += 0x8000) s += String.fromCharCode.apply(null, u.subarray(i, i + 0x8000)); return btoa(s); };
  async function exportAs(kind) {
    const a = needModel(); if (!a) return; const m = a.S.hist.model, nm = safeName(a);
    try {
      if (kind === "glb") { saveBlob(new Blob([await glbBuffer(a, m)], { type: "model/gltf-binary" }), nm + ".glb"); a.setNote("Downloaded " + nm + ".glb (metres, as glTF expects; textures included).", "ok"); }
      else if (kind === "stl") { saveBlob(new Blob([C.toSTL(m)], { type: "model/stl" }), nm + ".stl"); a.setNote("Downloaded " + nm + ".stl — millimetres, ready for a slicer.", "ok"); }
      else if (kind === "obj") { saveBlob(new Blob([C.toOBJ(m)], { type: "text/plain" }), nm + ".obj"); a.setNote("Downloaded " + nm + ".obj (millimetres).", "ok"); }
      else if (kind === "ply") { saveBlob(new Blob([Pro.toPLY(m)], { type: "text/plain" }), nm + ".ply"); a.setNote("Downloaded " + nm + ".ply (millimetres, with colours).", "ok"); }
      else if (kind === "3mf") { saveBlob(new Blob([Pro.to3MF(m)], { type: "model/3mf" }), nm + ".3mf"); a.setNote("Downloaded " + nm + ".3mf — millimetres, one object per part, with colours.", "ok"); }
      else if (kind === "blender") { saveBlob(new Blob([await glbBuffer(a, m)], { type: "model/gltf-binary" }), nm + ".glb"); setTimeout(() => saveBlob(new Blob([Pro.blenderScript(nm + ".glb")], { type: "text/x-python" }), "import_" + nm + ".py"), 400); a.setNote("Downloaded " + nm + ".glb and import_" + nm + ".py. In Blender: Scripting tab → Open the .py → Run. Keep both files in one folder.", "ok"); }
      else if (kind === "embed") { const buf = await glbBuffer(a, m); if (buf.byteLength > 12 * 1024 * 1024) throw new Error("This model is over 12 MB — too large for a single web page. Simplify it first."); saveBlob(new Blob([Pro.embedHtml(b64(buf), m.parts, a.S.name)], { type: "text/html" }), nm + ".html"); a.setNote("Downloaded " + nm + ".html — open it in any browser, or upload it to a website. Needs internet for the 3D engine.", "ok"); }
      else if (kind === "shot") { await shot(a); }
      else if (kind === "render") { await studioRender(a); }
      else if (kind === "turn") { await turntable(a); }
      else if (kind === "ar") { await arPreview(a); }
    } catch (e) { a.setNote(e.message || String(e), "err"); }
  }
  async function canvasBlob(cv, type = "image/png") { return new Promise((res, rej) => cv.toBlob((b) => (b ? res(b) : rej(new Error("The browser could not make the picture."))), type)); }
  async function shot(a) { const V = a.V; if (!V.renderer) throw new Error("Open a model first."); V.renderer.render(V.scene, V.camera); saveBlob(await canvasBlob(V.renderer.domElement), safeName(a) + "-view.png"); a.setNote("Saved a picture of the current view.", "ok"); }
  async function studioRender(a) {
    const V = a.V, t = a.T(); if (!V.renderer || !t) throw new Error("Open a model first."); const box = C.modelBox(a.S.hist.model); if (!box) return;
    a.setNote("Rendering a studio picture…", ""); await new Promise((r) => setTimeout(r, 50));
    const R = V.renderer, cam = V.camera, host = V.host, w0 = host.clientWidth || 600, h0 = host.clientHeight || 400, W = 2400, H = Math.round(2400 * h0 / w0);
    const old = { sm: R.shadowMap.enabled, size: R.getSize(new t.Vector2()), pr: R.getPixelRatio(), bg: V.scene.background, grid: V.grid && V.grid.visible, ov: V.overlay && V.overlay.visible, clear: R.getClearColor(new t.Color()), ca: R.getClearAlpha() };
    const lights = []; V.scene.traverse((o) => { if (o.isDirectionalLight) lights.push(o); });
    const r = Math.max(...box.size), ground = new t.Mesh(new t.PlaneGeometry(r * 12, r * 12), new t.ShadowMaterial({ opacity: 0.35 })); ground.rotation.x = -Math.PI / 2; ground.position.set(box.center[0], box.min[1] - 0.01, box.center[2]); V.scene.add(ground);
    const key = lights[0], oldCast = key && key.castShadow; if (key) { key.castShadow = true; key.shadow.mapSize.set(2048, 2048); const c = key.shadow.camera; c.left = c.bottom = -r * 1.5; c.right = c.top = r * 1.5; c.near = 1; c.far = r * 20; c.updateProjectionMatrix(); key.shadow.bias = -0.0004; }
    V.meshes.forEach((m) => { m.castShadow = true; m.receiveShadow = true; m.material.needsUpdate = true; }); R.shadowMap.enabled = true; R.shadowMap.type = t.PCFSoftShadowMap;
    if (V.grid) V.grid.visible = false; if (V.overlay) V.overlay.visible = false;
    R.setPixelRatio(1); R.setSize(W, H, false); cam.aspect = W / H; cam.updateProjectionMatrix(); R.setClearColor(0x120e21, 1); R.render(V.scene, cam);
    const c2 = document.createElement("canvas"); c2.width = W; c2.height = H; const g = c2.getContext("2d"); const bgG = g.createRadialGradient(W / 2, 0, 0, W / 2, 0, W * 0.8); bgG.addColorStop(0, "#4c2a9a"); bgG.addColorStop(0.5, "#1b1237"); bgG.addColorStop(1, "#07050E"); g.fillStyle = bgG; g.fillRect(0, 0, W, H);
    R.setClearColor(0x000000, 0); R.render(V.scene, cam); g.drawImage(R.domElement, 0, 0);
    const blob = await canvasBlob(c2);
    V.scene.remove(ground); ground.geometry.dispose(); ground.material.dispose(); if (key) key.castShadow = !!oldCast; V.meshes.forEach((m) => { m.castShadow = false; m.receiveShadow = false; m.material.needsUpdate = true; });
    R.shadowMap.enabled = old.sm; if (V.grid) V.grid.visible = old.grid !== false; if (V.overlay) V.overlay.visible = old.ov !== false; R.setPixelRatio(old.pr); R.setSize(old.size.x, old.size.y, false); cam.aspect = old.size.x / old.size.y; cam.updateProjectionMatrix(); R.setClearColor(old.clear, old.ca);
    saveBlob(blob, safeName(a) + "-render.png"); a.setNote(`Saved a ${W} × ${H} studio render with soft shadows.`, "ok");
  }
  async function turntable(a) {
    const V = a.V; if (!V.renderer || typeof MediaRecorder === "undefined") throw new Error("This browser cannot record video. Try Chrome or Edge.");
    const cv = V.renderer.domElement, stream = cv.captureStream(30), mime = ["video/webm;codecs=vp9", "video/webm;codecs=vp8", "video/webm"].find((x) => MediaRecorder.isTypeSupported(x)); if (!mime) throw new Error("This browser cannot record WebM video.");
    const rec = new MediaRecorder(stream, { mimeType: mime, videoBitsPerSecond: 6_000_000 }), chunks = []; rec.ondataavailable = (e) => { if (e.data.size) chunks.push(e.data); };
    const done = new Promise((r) => { rec.onstop = r; }); const wasSpin = st.spin; V.controls.autoRotate = false; const tg = V.controls.target, cam = V.camera, off = cam.position.clone().sub(tg), N = 180; rec.start(); a.setNote("Recording a 6 second turntable…", "");
    for (let i = 0; i < N; i++) { const ang = (i / N) * Math.PI * 2, c = Math.cos(ang), s = Math.sin(ang); cam.position.set(tg.x + off.x * c + off.z * s, tg.y + off.y, tg.z - off.x * s + off.z * c); cam.lookAt(tg); V.renderer.render(V.scene, cam); await new Promise((r) => setTimeout(r, 33)); }
    cam.position.copy(tg).add(off); cam.lookAt(tg); rec.stop(); await done; V.controls.autoRotate = wasSpin;
    saveBlob(new Blob(chunks, { type: "video/webm" }), safeName(a) + "-turntable.webm"); a.setNote("Saved a turntable video (WebM). Most phones and editors open it; use a free converter for MP4.", "ok");
  }
  async function arPreview(a) {
    const buf = await glbBuffer(a, a.S.hist.model), url = URL.createObjectURL(new Blob([buf], { type: "model/gltf-binary" }));
    if (!customElements.get("model-viewer")) await import("https://cdn.jsdelivr.net/npm/@google/model-viewer@3.5.0/dist/model-viewer.min.js");
    const ov = document.createElement("div"); ov.className = "m3p-modal"; ov.innerHTML = `<div role="dialog" aria-label="AR preview"><h3 style="margin:0 0 8px;font-size:15px">📱 View in AR</h3><model-viewer src="${url}" ar ar-modes="webxr scene-viewer quick-look" camera-controls auto-rotate shadow-intensity="1" style="width:100%;height:min(56vh,480px);background:transparent;border-radius:16px" alt="3D model"></model-viewer><p class="note">On a phone, press the AR button in the corner and place the model on your table (needs Chrome on Android or Safari on iPhone). On a computer you can still spin and zoom. To open it on your phone: share the model to your Team room, then open Syok AI on the phone.</p><div class="m3p-row"><button type="button" class="m3p-btn" id="m3pArX">Close</button></div></div>`;
    document.body.appendChild(ov); const close = () => { ov.remove(); URL.revokeObjectURL(url); }; ov.querySelector("#m3pArX").addEventListener("click", close); ov.addEventListener("click", (e) => { if (e.target === ov) close(); });
  }

  // ------------------------------------------------------------------ Generate tab: Tripo (your own Tripo key, called through your own Worker)
  Pro.afterPhotos = function (side, a) {
    if (window.SyokMesh3DWords) { const w = document.createElement("div"); w.className = "box"; w.innerHTML = `<h3>✏️ Start with words</h3><p class="note" style="margin:0 0 6px">No photo? Say what you want, pick a picture, and turn it into 3D.</p><div class="m3-row"><button class="btn small" type="button" id="m3WordsBtn">Start with words</button></div>`; side.prepend(w); w.querySelector("button").addEventListener("click", () => window.SyokMesh3DWords.open()); }
    if (window.SyokMesh3DEngine) window.SyokMesh3DEngine.panel(side, a); // our own engine, on the person's own Modal account (mesh3d-engine.js)
    const key = (() => { try { return localStorage.getItem(TRIPO_KEY) || ""; } catch { return ""; } })();
    const box = document.createElement("div"); box.className = "box"; box.id = "m3pTripoBox";
    box.innerHTML = `<h3>✨ Tripo AI (best quality, textured)</h3><p class="note" style="margin:0 0 6px">Makes a textured model from a short description, or from your first photo when the box is empty. Uses the free credits of <b>your own</b> Tripo account (about 300 a month on the free plan). Get a key at <a href="https://platform.tripo3d.ai/" target="_blank" rel="noopener">platform.tripo3d.ai</a> → API Keys (starts with “tsk_”). It stays in this browser only.</p>
<div class="m3-row"><input type="password" id="m3pTkey" placeholder="tsk_…" value="${esc(key)}" style="flex:1;min-width:120px" autocomplete="off"><button class="btn secondary small" type="button" id="m3pTchk">Check key</button></div>
<div class="m3-row" style="margin-top:6px"><input id="m3pTprompt" maxlength="300" placeholder="e.g. a small wooden chair (optional)" value="${esc(st.tripoPrompt || "")}" style="flex:1;min-width:140px" autocomplete="off"><button class="btn small" type="button" id="m3pTgo" ${st.tripoBusy ? "disabled" : ""}>${st.tripoBusy ? "Working…" : "Make 3D with Tripo"}</button></div>
<p class="note" id="m3pTmsg" style="margin-top:6px">${esc(st.tripoMsg || "")}</p>`;
    side.appendChild(box);
    $("m3pTkey").addEventListener("change", (e) => { try { localStorage.setItem(TRIPO_KEY, e.target.value.trim()); } catch { /* ok */ } });
    $("m3pTprompt").addEventListener("input", (e) => { st.tripoPrompt = e.target.value; });
    $("m3pTchk").addEventListener("click", () => tripoCheck(a).catch((e) => tripoSay(e.message)));
    $("m3pTgo").addEventListener("click", () => tripoMake(a).catch((e) => { st.tripoBusy = false; tripoSay(e.message); a.renderPhotos(side); }));
  };
  const tripoSay = (t) => { st.tripoMsg = t; const el = $("m3pTmsg"); if (el) el.textContent = t; };
  function tripoKeyNow() { const k = ($("m3pTkey") && $("m3pTkey").value.trim()) || ""; if (!/^tsk_[\w-]{10,}$/.test(k)) throw new Error("Paste your Tripo API key first (it starts with tsk_)."); try { localStorage.setItem(TRIPO_KEY, k); } catch { /* ok */ } return k; }
  function tripoCall(a, k) {
    const base = a.App.workerUrl && a.App.workerUrl(); if (!base) throw new Error("Your personal Worker is not ready yet — sign out and in once, then try again.");
    return async (path, init = {}) => { const hdr = { ...(a.App.authHeader ? await a.App.authHeader() : {}), "X-Tripo-Key": k, ...(init.json ? { "Content-Type": "application/json" } : {}) }; const r = await fetch(base + "/v1/mesh/tripo/" + path, { method: init.method || "GET", headers: hdr, body: init.json ? JSON.stringify(init.json) : init.body }); return r; };
  }
  async function tripoJson(r) { const j = await r.json().catch(() => ({})); if (!r.ok || (j && typeof j.code === "number" && j.code !== 0)) { const msg = j.message || j.suggestion || (j.error && (j.error.message || j.error)) || "Tripo step failed (" + r.status + ")."; const e = new Error(r.status === 401 || r.status === 403 || j.code === 1002 ? "Tripo did not accept that key. Check it at platform.tripo3d.ai." : r.status === 404 ? "Your personal Worker is still updating (about 4 minutes after a new version). Sign in again and retry." : String(msg)); e.code = j.code; throw e; } return j; }
  async function tripoCheck(a) { const k = tripoKeyNow(), call = tripoCall(a, k); tripoSay("Checking your key…"); const j = await tripoJson(await call("balance")); const d = j.data || {}; tripoSay(`✓ Key works. Credits left: ${d.balance ?? "?"}${d.frozen ? ` (${d.frozen} reserved)` : ""}.`); }
  async function tripoMake(a) {
    const k = tripoKeyNow(), call = tripoCall(a, k), side = $("m3Side"); const prompt = (($("m3pTprompt") || {}).value || "").trim(); st.tripoPrompt = prompt; let body, snap = null;
    if (prompt) body = { type: "text_to_model", prompt: prompt.slice(0, 300) };
    else { const p = a.S.photos.front || Object.values(a.S.photos)[0]; if (!p) throw new Error("Type a short description, or add a photo above first."); st.tripoBusy = true; tripoSay("Uploading your photo…"); snap = p.snap || null; /* a picture of the model on screen: its credit goes to the result */ a.renderPhotos(side); const blob = await new Promise((res) => p.canvas.toBlob(res, "image/png")); const fd = new FormData(); fd.append("file", blob, "photo.png"); const up = await tripoJson(await call("upload", { method: "POST", body: fd })); const tok = (up.data && (up.data.image_token || up.data.file_token)) || ""; if (!tok) throw new Error("Tripo did not accept the photo upload."); body = { type: "image_to_model", file: { type: "png", file_token: tok } }; }
    st.tripoBusy = true; tripoSay("Sending to Tripo…"); a.renderPhotos(side);
    const sub = await tripoJson(await call("task", { method: "POST", json: body })), id = sub.data && sub.data.task_id; if (!id) throw new Error("Tripo did not return a job number.");
    const t0 = Date.now(); let out = null;
    for (;;) {
      await new Promise((r) => setTimeout(r, 4000)); if (Date.now() - t0 > 12 * 60 * 1000) throw new Error("Tripo is taking longer than 12 minutes. Try again later.");
      const q = await tripoJson(await call("task/" + encodeURIComponent(id))), d = q.data || {};
      if (d.status === "success") { out = d.output || {}; break; }
      if (d.status === "failed" || d.status === "cancelled" || d.status === "banned" || d.status === "expired") throw new Error("Tripo could not make this model (" + d.status + "). Try different words or a clearer photo.");
      tripoSay(`Tripo is building your model… ${typeof d.progress === "number" ? d.progress + "%" : ""} (${Math.round((Date.now() - t0) / 1000)} s)`);
    }
    const url = out.pbr_model || out.model || out.base_model; if (!url) throw new Error("Tripo finished but sent no model file.");
    tripoSay("Downloading the model…"); const r = await call("file?u=" + encodeURIComponent(url)); if (!r.ok) throw new Error("Could not download the model (" + r.status + ").");
    const buf = await r.arrayBuffer(); st.tripoBusy = false; tripoSay("");
    await a.openFile(new File([buf], "tripo.glb", { type: "model/gltf-binary" }), { open: false, snap }); a.S.name = "Tripo model"; a.S.view = "edit"; st.tab = "edit"; a.render();
    a.setNote("✓ Tripo model ready, with its texture. AI guesses the shape, not the size — type the real height in Exact size so measurements are exact.", "ok");
  }


  /** From a character sheet (3D Studio calls this after the quick carve): Tripo multiview from the straight views, else the front piece alone.
   *  Returns { file, name } and loads nothing itself. pics = [[view, {canvas}]]; say(text) shows progress. */
  Pro.sheetTripo = async function (a, pics, say) {
    const k = (() => { try { return localStorage.getItem(TRIPO_KEY) || ""; } catch { return ""; } })(); if (!/^tsk_[\w-]{10,}$/.test(k)) throw new Error("no Tripo key");
    const call = tripoCall(a, k), by = {}; for (const [n, p] of pics) if (!by[n]) by[n] = p;
    const up = async (p) => { const blob = await new Promise((res) => p.canvas.toBlob(res, "image/png")); const fd = new FormData(); fd.append("file", blob, "view.png"); const r = await tripoJson(await call("upload", { method: "POST", body: fd })); const tok = (r.data && (r.data.image_token || r.data.file_token)) || ""; if (!tok) throw new Error("Tripo did not accept a picture upload."); return tok; };
    const views = ["front", "left", "back", "right"].filter((v) => by[v]);
    say("Uploading the pictures to Tripo…");
    let tokens = {}; for (const v of (by.front ? views : [])) tokens[v] = await up(by[v]);
    const front = by.front || Object.values(by)[0]; if (!by.front) tokens.front = await up(front);
    let id = "", multi = Object.keys(tokens).length >= 2, mnote = "";
    say(multi ? "Sending the views to Tripo (multi-view)…" : "Sending the front picture to Tripo…");
    if (multi) {
      try { const sub = await tripoJson(await call("task", { method: "POST", json: { type: "multiview_to_model", inputs: Object.keys(tokens).map((v) => ({ [v]: { file_token: tokens[v] } })) } })); id = sub.data && sub.data.task_id; } catch (e) { if (/did not accept that key/.test(e.message)) throw e; multi = false; mnote = " (multi-view was not accepted, used the front picture only)"; }
    }
    if (!id) { const sub = await tripoJson(await call("task", { method: "POST", json: { type: "image_to_model", file: { type: "png", file_token: tokens.front || await up(front) } } })); id = sub.data && sub.data.task_id; }
    if (!id) throw new Error("Tripo did not return a job number.");
    const t0 = Date.now(); let out = null;
    for (;;) {
      await new Promise((r) => setTimeout(r, st.pollMs || 4000)); if (Date.now() - t0 > 12 * 60 * 1000) throw new Error("Tripo is taking longer than 12 minutes");
      const q = await tripoJson(await call("task/" + encodeURIComponent(id))), d = q.data || {};
      if (d.status === "success") { out = d.output || {}; break; }
      if (["failed", "cancelled", "banned", "expired"].includes(d.status)) throw new Error("Tripo could not make this model (" + d.status + ")");
      say(`Tripo is building your model${multi ? " from " + Object.keys(tokens).length + " views" : ""}… ${typeof d.progress === "number" ? d.progress + "%" : ""} (${Math.round((Date.now() - t0) / 1000)} s)`);
    }
    const url = out.pbr_model || out.model || out.base_model; if (!url) throw new Error("Tripo finished but sent no model file");
    say("Downloading the model…"); const r = await call("file?u=" + encodeURIComponent(url)); if (!r.ok) throw new Error("could not download the model (" + r.status + ")");
    return { file: new File([await r.arrayBuffer()], "tripo.glb", { type: "model/gltf-binary" }), name: "Tripo model", multi, mnote };
  };

  /** The print-bed setting and, when the Print check was last run on exactly this model with this bed, that check (so a change check need not redo it). */
  Pro.checkInfo = function (model) { const bed = st.bed.split(",").map(Number); return { bed: bed.length === 3 && bed.every((v) => Number.isFinite(v) && v > 0) ? bed : undefined, check: st.check && st.checkFor === model && st.checkBed === st.bed ? st.check : undefined }; };
  Object.assign(Pro, { layout, afterBuild, renderSide, glb: glbBuffer, _st: st, _act: act, _go: go, _run: run });
  // if the screen was already drawn (old layout) before this file finished loading, redraw with the new layout
  try { const r = document.getElementById("m3Root"); if (r && r.dataset.built && !r.querySelector("#m3Pro") && window.SyokMesh3D && window.SyokMesh3D.onOpen) { delete r.dataset.built; r.innerHTML = ""; window.SyokMesh3D.onOpen(); } } catch { /* ok */ }
  // keep the rail/menus in sync whenever the original code re-renders
  const orig = window.SyokMesh3D && window.SyokMesh3D.onOpen;
  if (window.SyokMesh3D && orig) window.SyokMesh3D.onOpen = function () { const r = orig.apply(this, arguments); try { syncChrome(); } catch { /* ok */ } return r; };
})();
