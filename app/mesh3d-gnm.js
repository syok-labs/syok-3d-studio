/*
 * Syok AI — 🧊 3D Studio, "Human head (GNM)": the small panel in the Shape library (Add ▸ Human head).
 * The maths is in app/mesh3d-gnm-core.js (pure) and app/gnm/gnm.mjs (Google's GNM Head, our own copy, Apache-2.0; see NOTICE-gnm.md).
 *
 * Nothing about GNM is fetched when 3D Studio opens. The 32 MB of head data (app/gnm/data/) is fetched only after the person presses
 * "Load head model" in this panel, from the same folder as this script (a relative address, never another site), and is kept in memory for the
 * rest of the visit (the browser's own cache may also keep it). If a file cannot be loaded the panel says so and offers "Try again"; nothing fails silently.
 */
(function () {
  "use strict";
  const C = window.SyokMesh3DCore, G = window.SyokMesh3DGnm, Pro = window.SyokMesh3DPro;
  if (!C || !G || !Pro) return;
  const $ = (id) => document.getElementById(id);
  const esc = (s) => String(s ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
  // Where the GNM folder is: next to this script (…/app/gnm/), found from this script's own address. Fallback: /app/gnm/ (as for Manifold).
  const HERE = (() => { try { return document.currentScript && document.currentScript.src ? new URL("gnm/", document.currentScript.src).href : new URL("/app/gnm/", location.href).href; } catch { return "/app/gnm/"; } })();
  const FILES = 6; // the manifest and five data files

  const ETH = [["white", "White"], ["asian", "Asian"], ["middle_eastern", "Middle Eastern"], ["black", "Black"], ["mix", "Mix of all four"]];
  const g = { status: "idle", head: null, makeRng: null, error: "", loaded: 0, seed: 1, gender: 0.5, ethnicity: "white", expression: "neutral", strength: 1, turn: 0, tilt: 0, nod: 0, busy: false };
  let loading = null;

  function load() {
    if (g.head) return Promise.resolve(g.head);
    if (loading) return loading;
    g.status = "loading"; g.error = ""; g.loaded = 0;
    loading = (async () => {
      const mod = await import(HERE + "gnm.mjs");
      const counting = async (url) => { const r = await fetch(url); if (r.ok) { g.loaded++; progress(); } return r; };
      g.head = await mod.loadGnmHead(HERE + "data/", { fetch: counting });
      g.makeRng = mod.makeRng; g.status = "ready";
      if (!g.seedChosen) g.seed = (Math.random() * 4294967296) >>> 0;
      return g.head;
    })().catch((e) => { g.status = "error"; g.error = (e && e.message) || String(e); throw e; }).finally(() => { loading = null; });
    return loading;
  }
  function progress() { const el = $("m3gProg"); if (el) el.textContent = `Loading the head model… ${g.loaded} of ${FILES} files`; }
  const mkSeed = () => (Math.random() * 4294967296) >>> 0;

  const bx = (title, inner) => `<div class="m3p-bx"><h3>${title}</h3>${inner}</div>`;
  const slider = (id, label, min, max, step, val, unit, left, right) => `<label style="font-size:12px">${label} <span id="${id}V">${val}${unit}</span><input type="range" id="${id}" min="${min}" max="${max}" step="${step}" value="${val}"${left ? ` title="${esc(left)} ↔ ${esc(right)}"` : ""}></label>`;

  function html() {
    if (g.status === "idle") return bx("👤 Human head <span class=\"m3-chip\">GNM</span>", `<p class="note" style="margin-top:0">A realistic, editable human head (Google GNM Head, Apache-2.0). You choose the look; it is added as normal parts you can colour, cut, sculpt and export. It needs a download of about 32 MB (your browser may keep a normal cached copy so the next visit is faster). It runs on your device.</p><div class="m3p-row"><button type="button" class="m3p-btn" id="m3gLoad">Load head model (32 MB)</button></div>`);
    if (g.status === "loading") return bx("👤 Human head", `<p class="note" style="margin-top:0" id="m3gProg" role="status">Loading the head model… ${g.loaded} of ${FILES} files</p>`);
    if (g.status === "error") return bx("👤 Human head", `<p class="note err" role="alert" style="margin-top:0">Could not load the head model: ${esc(g.error)}</p><p class="note">Check your connection, then try again. Nothing was added to your model.</p><div class="m3p-row"><button type="button" class="m3p-btn" id="m3gLoad">Try again</button></div>`);
    const labels = g.head.manifest.samplerLabels.expression;
    return bx("👤 Human head <span class=\"m3-chip\">mm</span>", `
<div class="m3p-row">${slider("m3gGen", "Gender", 0, 100, 1, Math.round(g.gender * 100), "% male", "female", "male")}</div>
<div class="m3p-row"><label>Ethnicity<select id="m3gEth">${ETH.map(([k, l]) => `<option value="${k}"${g.ethnicity === k ? " selected" : ""}>${l}</option>`).join("")}</select></label></div>
<div class="m3p-row"><label>Face number (seed)<input id="m3gSeed" type="number" min="0" max="4294967295" step="1" value="${g.seed}"></label><button type="button" class="m3p-btn alt sm" id="m3gDice" title="Pick a new random face">🎲 New random face</button></div>
<p class="note">The same number always gives the same face. Write it down to get it back.</p>
<div class="m3p-row"><label>Expression<select id="m3gExp"><option value="neutral"${g.expression === "neutral" ? " selected" : ""}>neutral</option>${labels.map((l) => `<option value="${l}"${g.expression === l ? " selected" : ""}>${l.replace(/_/g, " ")}</option>`).join("")}</select></label></div>
<div class="m3p-row">${slider("m3gStr", "Expression strength", 0, 1.5, 0.05, g.strength, "")}</div>
<div class="m3p-row">${slider("m3gTurn", "Head turn (left ↔ right)", -60, 60, 1, g.turn, "°")}</div>
<div class="m3p-row">${slider("m3gTilt", "Head tilt (ear to shoulder)", -40, 40, 1, g.tilt, "°")}</div>
<div class="m3p-row">${slider("m3gNod", "Head nod (up ↔ down)", -40, 40, 1, g.nod, "°")}</div>
<div class="m3p-row"><button type="button" class="m3p-btn" id="m3gAdd"${g.busy ? " disabled" : ""}>${g.busy ? "Working…" : "Add to scene"}</button></div>
<p class="note">Adds 6 parts (skin, two eyes, upper and lower teeth and gums, tongue), about 34 cm tall with the neck, standing on the floor beside your model. One Undo (Ctrl+Z) takes the whole head away. Change a setting and add again to get another version.</p>`);
  }

  function options() { return { seed: g.seed, gender: g.gender, ethnicity: g.ethnicity, expression: g.expression, strength: g.strength, turn: g.turn, tilt: g.tilt, nod: g.nod }; }

  /** Build the head the panel describes and put it into the model as one undoable step. */
  async function add(a) {
    const head = await load(), o = options();
    const verts = head.evaluate(G.faceParams(head, g.makeRng, o));
    const skinColor = G.skinHex(G.ethnicityWeights(o.ethnicity));
    const parts = G.partsFromGnm(head, verts, { skinColor });
    const label = `Added a head (face ${o.seed}${o.expression !== "neutral" ? ", " + o.expression.replace(/_/g, " ") : ""}).`;
    if (!Pro._run([G.addPartsOp(parts, { name: "head" })], label)) return false;
    const m = a.S.hist.model, skin = m.parts.slice().reverse().find((p) => /^head skin/.test(p.name));
    if (skin) a.S.selected = skin.name;
    a.rebuildScene(m, false); a.render();
    return true;
  }

  function bind(side, a) {
    const redo = () => a.renderSide();
    $("m3gLoad")?.addEventListener("click", () => { load().then(redo, (e) => { a.setNote("Could not load the head model: " + e.message, "err"); redo(); }); redo(); });
    const num = (id, key, fmt) => $(id)?.addEventListener("input", (e) => { g[key] = parseFloat(e.target.value); const v = $(id + "V"); if (v) v.textContent = fmt(g[key]); });
    $("m3gGen")?.addEventListener("input", (e) => { g.gender = parseFloat(e.target.value) / 100; $("m3gGenV").textContent = Math.round(g.gender * 100) + "% male"; });
    num("m3gStr", "strength", (v) => String(v)); num("m3gTurn", "turn", (v) => v + "°"); num("m3gTilt", "tilt", (v) => v + "°"); num("m3gNod", "nod", (v) => v + "°");
    $("m3gEth")?.addEventListener("change", (e) => { g.ethnicity = e.target.value; });
    $("m3gExp")?.addEventListener("change", (e) => { g.expression = e.target.value; });
    $("m3gSeed")?.addEventListener("change", (e) => { const v = Math.floor(parseFloat(e.target.value)); g.seed = Number.isFinite(v) ? Math.min(4294967295, Math.max(0, v)) : g.seed; g.seedChosen = true; e.target.value = g.seed; });
    $("m3gDice")?.addEventListener("click", () => { g.seed = mkSeed(); g.seedChosen = true; const s = $("m3gSeed"); if (s) s.value = g.seed; a.setNote("New random face: number " + g.seed + ". Press “Add to scene” to see it.", "ok"); });
    $("m3gAdd")?.addEventListener("click", () => {
      if (g.busy) return; g.busy = true; const b = $("m3gAdd"); if (b) { b.disabled = true; b.textContent = "Working…"; }
      a.setNote("Building the head…", "");
      setTimeout(() => add(a).catch((e) => a.setNote("Could not add the head: " + (e && e.message ? e.message : e), "err")).finally(() => { g.busy = false; a.renderSide(); }), 30);
    });
  }

  window.SyokGnmUI = { html, bind, load, _state: g, _add: add, dataUrl: HERE + "data/" };
})();
