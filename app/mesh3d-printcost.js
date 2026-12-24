/*
 * Syok AI — 🧊 3D Studio: "💰 Print cost and time…" (Tools menu) — a rough guess of how much material a part would use on a typical
 * filament (FDM) or resin printer, what that material would cost and roughly how long the print would take.
 * Written for this studio, MIT licence. Clean-room: the model below is our own simple arithmetic, stated in plain words in the dialog
 * ("How this is worked out"); no code or tables were taken from slicers, calculators or other products. No network, no keys.
 *
 *   estimate(parts, opts)     the whole calculation → { ok:true, ... numbers, range } or { ok:false, error } (plain words)
 *   faceStats(part, minY, s)  surface split by direction: flat-facing area, and the area that overhangs (faces looking down, not on the bed)
 *   fmtTime / fmtMoney        text for the dialog
 *   loadSettings / saveSettings(storage)  the last settings, kept in localStorage inside try/catch (nothing else is ever stored)
 *
 * The model (all lengths in millimetres, y is up; volumes come from mesh3d-pro-core.js volumeOf / areaOf / partStats, which are reused):
 *   scale          volume × s³, area × s², heights × s  (s = scale percent / 100)
 *   shell          flat-facing surface area (faces within 45° of horizontal) × (top/bottom layers × layer height)
 *                  + the rest of the surface area × (wall count × nozzle width); never more than the whole solid
 *   infill         (solid − shell) × infill percent
 *   support        the faces looking down within 45° of straight down (not on the bed, and not resting on the flat top of another part): their area as seen from above, × its average height above the
 *                  bed × 15% (supports are sparse); 0 when you choose "none"
 *   FDM time       material volume ÷ flow + layers × 2 s;  flow = nozzle × layer height × speed, never more than 15 mm³/s
 *   resin time     layers × seconds per layer (you can change it); resin prints are solid, so only the part itself (plus support) counts
 *   mass           volume ÷ 1000 × density (g/cm³);  cost = mass in kg × your price per kg
 *   range          every answer is shown from 30% less to 30% more: it is a guess, a slicer will differ
 * Honest limits: support is a guess from the overhanging area alone (no bridging, no tree supports, no support from one part's own inner floor); no travel moves, acceleration, cooling, brims, rafts, hollowing, drain holes or part overlaps; parts that overlap are counted twice;
 * only closed (watertight) parts are accepted.
 */
(function (root) {
  "use strict";
  const Pro = root.SyokMesh3DPro || (typeof require !== "undefined" ? (function () { try { return require("./mesh3d-pro-core.js"); } catch (e) { return null; } })() : null);
  const KEY = "syok3d.printcost.v1";
  const RANGE = 0.3, SUPPORT_FILL = 0.15, LAYER_OVERHEAD_S = 2, MAX_FLOW = 15, OVERHANG_COS = Math.SQRT1_2;
  const MATERIALS = { pla: { name: "PLA", density: 1.24, type: "fdm" }, petg: { name: "PETG", density: 1.27, type: "fdm" }, abs: { name: "ABS", density: 1.04, type: "fdm" }, tpu: { name: "TPU", density: 1.21, type: "fdm" }, resin: { name: "Resin", density: 1.10, type: "resin" } };
  const LIMITS = { nozzle: [0.1, 2, "Nozzle width", "mm"], layer: [0.01, 1.5, "Layer height", "mm"], walls: [0, 20, "Wall count", ""], topBottom: [0, 50, "Top/bottom layers", ""], infill: [0, 100, "Infill", "%"], speed: [1, 1000, "Print speed", "mm/s"], scale: [1, 1000, "Scale", "%"], density: [0.1, 25, "Density", "g/cm³"], resinSec: [0.5, 600, "Seconds per layer", "s"] };
  const DEFAULTS = { type: "fdm", material: "pla", density: 1.24, price: "", currency: "$", nozzle: 0.4, layer: 0.2, walls: 2, topBottom: 4, infill: 15, speed: 50, support: "none", scale: 100, resinSec: 8, prices: {}, densities: {} };

  const triOf = (p) => p.idx || Uint32Array.from({ length: p.pos.length / 3 }, (_, i) => i);
  /** Lowest and highest point (y) over some parts. */
  function yRange(parts) { let lo = Infinity, hi = -Infinity; for (const p of parts) for (let i = 1; i < p.pos.length; i += 3) { const y = p.pos[i]; if (y < lo) lo = y; if (y > hi) hi = y; } return [lo, hi]; }
  /**
   * Walks the triangles once. flat = area of faces within 45° of horizontal (|normal y| ≥ cos 45°); overhang = area (seen from above) of faces that
   * look down, within 45° of straight down (normal y ≤ −cos 45°), and are higher than `bedTol` above `minY`
   * (faces lying on the bed need no support); overhangVol = that projected area × its height above the bed (the column below it).
   * `s` is the scale factor; bedTol is in scaled millimetres. Area/volume come back already scaled.
   */
  function faceStats(part, minY, s, bedTol, rests) {
    const idx = triOf(part), p = part.pos; let flat = 0, over = 0, overVol = 0;
    for (let k = 0; k < idx.length; k += 3) {
      const a = idx[k] * 3, b = idx[k + 1] * 3, c = idx[k + 2] * 3, ux = p[b] - p[a], uy = p[b + 1] - p[a + 1], uz = p[b + 2] - p[a + 2], vx = p[c] - p[a], vy = p[c + 1] - p[a + 1], vz = p[c + 2] - p[a + 2];
      const nx = uy * vz - uz * vy, ny = uz * vx - ux * vz, nz = ux * vy - uy * vx, len = Math.hypot(nx, ny, nz); if (!(len > 0)) continue;
      const area = len / 2, cy = ny / len; // cy = the face's up/down direction (−1 looking straight down … 1 straight up)
      if (Math.abs(cy) >= OVERHANG_COS) flat += area;
      if (cy <= -OVERHANG_COS) {
        const h = ((p[a + 1] + p[b + 1] + p[c + 1]) / 3 - minY) * s; if (!(h > bedTol)) continue;
        let free = 1; if (rests) { let hit = 0; for (const [wa, wb, wc] of SAMPLES) if (rests(p[a] * wa + p[b] * wb + p[c] * wc, (p[a + 1] + p[b + 1] + p[c + 1]) / 3, p[a + 2] * wa + p[b + 2] * wb + p[c + 2] * wc)) hit++; free = 1 - hit / SAMPLES.length; }
        over += area * s * s * free; overVol += area * -cy * s * s * h * free;
      }
    }
    return { flat: flat * s * s, overhangArea: over, overhangColumn: overVol };
  }
  const SAMPLES = [[1 / 3, 1 / 3, 1 / 3], [0.6, 0.2, 0.2], [0.2, 0.6, 0.2], [0.2, 0.2, 0.6]]; // four spots on a face, used to see how much of it rests on another part
  /**
   * For several parts: a function (x, y, z, partNumber) → true when that spot touches the flat top of a DIFFERENT part (same height to 0.02 mm), so a part standing on
   * another part is not counted as hanging in the air. Skipped (returns null) for one part or when the tops are very detailed.
   */
  function restingTest(parts) {
    if (parts.length < 2) return null; const tops = new Map(); let count = 0;
    parts.forEach((part, pi) => { const idx = triOf(part), p = part.pos; for (let k = 0; k < idx.length; k += 3) {
      const a = idx[k] * 3, b = idx[k + 1] * 3, c = idx[k + 2] * 3, ux = p[b] - p[a], uy = p[b + 1] - p[a + 1], uz = p[b + 2] - p[a + 2], vx = p[c] - p[a], vy = p[c + 1] - p[a + 1], vz = p[c + 2] - p[a + 2];
      const nx = uy * vz - uz * vy, ny = uz * vx - ux * vz, nz = ux * vy - uy * vx, len = Math.hypot(nx, ny, nz); if (!(len > 0) || ny / len < 0.999) continue;
      const key = Math.round(p[a + 1] / 0.02), list = tops.get(key) || []; list.push([pi, p[a], p[a + 2], p[b], p[b + 2], p[c], p[c + 2], p[a + 1]]); tops.set(key, list); count++; } });
    if (count > 200000) return null;
    return (x, y, z, pi) => { const k0 = Math.round(y / 0.02); for (let key = k0 - 1; key <= k0 + 1; key++) { const list = tops.get(key); if (!list) continue; for (const t of list) {
      if (t[0] === pi || Math.abs(t[7] - y) > 0.02) continue; const d = (t[4] - t[6]) * (t[1] - t[5]) + (t[5] - t[3]) * (t[2] - t[6]); if (d === 0) continue;
      const l1 = ((t[4] - t[6]) * (x - t[5]) + (t[5] - t[3]) * (z - t[6])) / d, l2 = ((t[6] - t[2]) * (x - t[5]) + (t[1] - t[5]) * (z - t[6])) / d, l3 = 1 - l1 - l2, e = -1e-9;
      if (l1 >= e && l2 >= e && l3 >= e) return true; } } return false; };
  }

  /** Check and fill in the settings; returns { ok:true, o } (numbers) or { ok:false, error }. */
  function normalise(raw) {
    const o = Object.assign({}, DEFAULTS, raw || {}); o.type = o.type === "resin" ? "resin" : "fdm"; o.support = o.support === "estimate" ? "estimate" : "none";
    for (const k of Object.keys(LIMITS)) {
      if (o.type === "resin" && ["nozzle", "walls", "topBottom", "infill", "speed"].includes(k)) { o[k] = +o[k]; continue; } // not used for resin
      if (o.type === "fdm" && k === "resinSec") { o[k] = +o[k]; continue; }
      const v = typeof o[k] === "string" ? (o[k].trim() === "" ? NaN : Number(o[k])) : +o[k], [lo, hi, label, unit] = LIMITS[k];
      if (!Number.isFinite(v) || v < lo || v > hi) return { ok: false, error: label + " must be a number from " + lo + " to " + hi + (unit ? " " + unit : "") + "." };
      o[k] = v;
    }
    if (o.price === null || o.price === undefined || (typeof o.price === "string" && o.price.trim() === "")) o.price = null;
    else { const v = Number(o.price); if (!Number.isFinite(v) || v < 0) return { ok: false, error: "Price per kg must be a number, zero or more (or leave it empty)." }; o.price = v; }
    o.currency = String(o.currency == null ? "" : o.currency).slice(0, 8);
    return { ok: true, o };
  }

  /** parts: array of studio parts (pos, idx). Refuses open surfaces. → { ok:true, ... } | { ok:false, error } */
  function estimate(parts, raw) {
    if (!Pro) return { ok: false, error: "The measuring code is not loaded." };
    if (!parts || !parts.length) return { ok: false, error: "There is no part to measure. Open a model or add a shape first." };
    const nv = normalise(raw); if (!nv.ok) return nv; const o = nv.o, s = o.scale / 100, rows = [];
    for (const p of parts) {
      if (!p || !p.pos || p.pos.length < 9) return { ok: false, error: "“" + (p && p.name || "part") + "” has no surface." };
      for (let i = 0; i < p.pos.length; i++) if (!Number.isFinite(p.pos[i])) return { ok: false, error: "“" + p.name + "” has an invalid point (not a number). Try Tools > Check and repair." };
    }
    const open = parts.filter((p) => !Pro.partStats(p).closed);
    if (open.length) return { ok: false, error: "Not watertight: " + open.map((p) => "“" + p.name + "”").join(", ") + (open.length > 1 ? " have" : " has") + " holes or loose edges, so the volume is not meaningful. Use Tools > Check and repair first." };
    const [minY, maxY] = yRange(parts), height = (maxY - minY) * s, bedTol = Math.max(0.05, o.layer / 2);
    let solid = 0, shell = 0, overArea = 0, overCol = 0;
    const rest = o.support === "estimate" ? restingTest(parts) : null;
    for (let pi = 0; pi < parts.length; pi++) {
      const p = parts[pi], v = Math.abs(Pro.volumeOf(p)) * s * s * s, area = Pro.areaOf(p) * s * s, f = faceStats(p, minY, s, bedTol, rest && ((x, y, z) => rest(x, y, z, pi)));
      let sh = 0; if (o.type === "fdm") sh = Math.min(v, f.flat * (o.topBottom * o.layer) + Math.max(0, area - f.flat) * (o.walls * o.nozzle));
      rows.push({ name: p.name, volume: v, area, shell: sh }); solid += v; shell += sh; overArea += f.overhangArea; overCol += f.overhangColumn;
    }
    if (!(solid > 0)) return { ok: false, error: "The part has no volume (it is flat or empty), so there is nothing to print." };
    const inner = o.type === "fdm" ? solid - shell : 0, infill = o.type === "fdm" ? (inner * o.infill) / 100 : 0;
    const part = o.type === "fdm" ? solid - inner * (1 - o.infill / 100) : solid; // = shell + infill; written so 100% infill gives exactly the solid
    const support = o.support === "estimate" ? overCol * SUPPORT_FILL : 0, material = part + support, layers = Math.max(1, Math.ceil(height / o.layer - 1e-9));
    const mass = (material / 1000) * o.density, massSolid = (solid / 1000) * o.density, cost = o.price === null ? null : (mass / 1000) * o.price;
    let seconds, flow = null; if (o.type === "fdm") { flow = Math.min(MAX_FLOW, o.nozzle * o.layer * o.speed); seconds = material / flow + layers * LAYER_OVERHEAD_S; } else seconds = layers * o.resinSec;
    const rng = (v) => (v === null ? null : { low: v * (1 - RANGE), mid: v, high: v * (1 + RANGE) });
    return { ok: true, type: o.type, scale: s, parts: rows, height, layers, solidVolume: solid, shellVolume: shell, infillVolume: infill, partVolume: part, supportVolume: support, materialVolume: material, overhangArea: overArea, flow, flowCapped: o.type === "fdm" && o.nozzle * o.layer * o.speed > MAX_FLOW,
      mass, massSolid, cost, seconds, range: { mass: rng(mass), cost: rng(cost), seconds: rng(seconds) }, currency: o.currency, inputs: o };
  }

  // ---------------------------------------------------------------- text helpers
  function fmtTime(sec) { if (!(sec >= 0)) return "—"; const m = Math.max(1, Math.round(sec / 60)); if (m < 60) return m + " min"; const h = Math.floor(m / 60), r = m % 60; return h + " h" + (r ? " " + r + " min" : ""); }
  const fmtNum = (n, d) => Number(n).toLocaleString("en-US", { minimumFractionDigits: d, maximumFractionDigits: d });
  function fmtGrams(g) { return g >= 1000 ? fmtNum(g / 1000, 2) + " kg" : fmtNum(g, g < 10 ? 1 : 0) + " g"; }
  function fmtMoney(v, cur) { return (cur || "") + fmtNum(v, v < 10 ? 2 : v < 100 ? 1 : 0); }
  const rangeText = (r, f) => f(r.low) + " to " + f(r.high);

  // ---------------------------------------------------------------- remembering the last settings
  function loadSettings(storage) {
    const out = JSON.parse(JSON.stringify(DEFAULTS));
    try {
      const st = storage || (typeof localStorage !== "undefined" ? localStorage : null); if (!st) return out;
      const j = JSON.parse(st.getItem(KEY) || "null"); if (!j || typeof j !== "object") return out;
      for (const k of Object.keys(DEFAULTS)) if (j[k] !== undefined && k !== "prices" && k !== "densities") out[k] = j[k];
      for (const m of ["prices", "densities"]) if (j[m] && typeof j[m] === "object") for (const id of Object.keys(MATERIALS)) if (typeof j[m][id] === "string" || typeof j[m][id] === "number") out[m][id] = j[m][id];
      if (!MATERIALS[out.material]) out.material = "pla"; out.type = MATERIALS[out.material].type;
    } catch (e) { /* storage blocked or damaged: use the defaults */ }
    return out;
  }
  function saveSettings(s, storage) {
    try { const st = storage || (typeof localStorage !== "undefined" ? localStorage : null); if (!st) return false; const o = {}; for (const k of Object.keys(DEFAULTS)) o[k] = s[k]; st.setItem(KEY, JSON.stringify(o)); return true; } catch (e) { return false; }
  }

  // ---------------------------------------------------------------- the dialog (browser only)
  if (typeof window !== "undefined" && window.SyokMesh3DExt) {
    const css = "font:13px/1.45 system-ui,sans-serif;color:#E5E1F5;";
    const el = (tag, style, text) => { const e = document.createElement(tag); if (style) e.style.cssText = style; if (text !== undefined) e.textContent = text; return e; };
    const FIELD = "width:100%;box-sizing:border-box;background:#14101F;color:#E5E1F5;border:1px solid #3a3358;border-radius:6px;padding:3px 6px;font:inherit;";
    const btn = (label, primary) => { const b = el("button", "padding:4px 12px;border-radius:7px;border:1px solid #3a3358;font:inherit;cursor:pointer;color:#fff;" + (primary ? "background:linear-gradient(135deg,#7C3AED,#6366F1);border-color:transparent;" : "background:#14101F;"), label); b.type = "button"; return b; };
    function openDialog(api, ctx) {
      const a = ctx.needModel(); if (!a) return; if (document.getElementById("m3pcDlg")) return;
      const model = () => a.S.hist.model, st = loadSettings();
      const back = el("div", "position:fixed;inset:0;z-index:10000;background:rgba(7,5,14,.72);display:flex;align-items:center;justify-content:center;"); back.id = "m3pcDlg";
      const box = el("div", css + "background:#07050E;border:1px solid #2b2446;border-radius:12px;padding:14px 16px;width:min(560px,96vw);max-height:92vh;overflow:auto;box-shadow:0 12px 40px rgba(0,0,0,.6);"); box.setAttribute("role", "dialog"); box.setAttribute("aria-label", "Print cost and time");
      box.appendChild(el("div", "font-size:15px;font-weight:600;margin-bottom:3px;", "💰 Print cost and time"));
      box.appendChild(el("div", "color:#a79fc7;margin-bottom:8px;", "A rough guess of the material, cost and time for a typical 3D print. It is an estimate: a slicer will differ. Nothing is sent anywhere."));
      const grid = el("div", "display:grid;grid-template-columns:1fr 1fr;gap:6px 12px;"); box.appendChild(grid);
      const inputs = {};
      const field = (key, label, hint, kind, opts) => {
        const w = el("div", ""), l = el("label", "display:block;font-weight:600;", label); l.htmlFor = "m3pc_" + key; w.appendChild(l);
        let i; if (kind === "select") { i = el("select", FIELD); for (const [v, t] of opts) { const o = el("option", "", t); o.value = v; i.appendChild(o); } } else { i = el("input", FIELD); i.type = kind === "text" ? "text" : "number"; if (kind !== "text") { i.step = "any"; if (LIMITS[key]) { i.min = LIMITS[key][0]; i.max = LIMITS[key][1]; } } }
        i.id = "m3pc_" + key; w.appendChild(i); w.appendChild(el("div", "color:#a79fc7;font-size:12px;", hint)); grid.appendChild(w); inputs[key] = { i, w }; return i;
      };
      field("scope", "What to measure", "The selected part, or every part in the model.", "select", [["sel", "Selected part"], ["all", "All parts"]]);
      field("type", "Printer type", "FDM melts plastic filament; resin cures liquid with light.", "select", [["fdm", "FDM (filament)"], ["resin", "Resin"]]);
      field("material", "Material", "Picks a typical density. You can change it.", "select", Object.keys(MATERIALS).map((k) => [k, MATERIALS[k].name]));
      field("density", "Density (g/cm³)", "How heavy the material is. PLA is about 1.24.", "number");
      field("price", "Price per kg", "Your own price. Leave empty to skip the cost.", "text");
      field("currency", "Currency symbol", "Any text, for example $ or RM or €.", "text");
      field("scale", "Scale (%)", "100 is the size in the model. 200 is twice as big (8× the material).", "number");
      field("layer", "Layer height (mm)", "Thickness of each printed layer. 0.2 is common for filament, 0.05 for resin.", "number");
      field("nozzle", "Nozzle width (mm)", "The hole in the print head. Usually 0.4.", "number");
      field("walls", "Wall count", "How many outlines go round the outside of each layer.", "number");
      field("topBottom", "Top/bottom layers", "Solid layers on the top and bottom.", "number");
      field("infill", "Infill (%)", "How full the inside is. 15 is a light, normal fill.", "number");
      field("speed", "Print speed (mm/s)", "How fast the head moves while printing.", "number");
      field("resinSec", "Seconds per layer", "How long the printer spends on one layer. Check your resin profile.", "number");
      field("support", "Support", "Extra material that holds up parts hanging in the air.", "select", [["none", "None"], ["estimate", "Estimate from overhang area"]]);
      const out = el("div", "margin:10px 0 4px;padding:8px 10px;border:1px solid #2b2446;border-radius:8px;background:#0E0A1C;"); out.id = "m3pcOut"; out.setAttribute("aria-live", "polite"); box.appendChild(out);
      const how = el("details", "margin:6px 0;"); how.appendChild(el("summary", "cursor:pointer;font-weight:600;", "How this is worked out"));
      const howBody = el("div", "color:#c9c2e3;margin-top:4px;white-space:pre-wrap;"); how.appendChild(howBody); box.appendChild(how);
      const btns = el("div", "display:flex;gap:8px;justify-content:flex-end;margin-top:8px;"), close = btn("Close"); btns.appendChild(close); box.appendChild(btns);
      box.insertBefore(grid, out); back.appendChild(box); document.body.appendChild(back);

      const value = (k) => inputs[k].i.value;
      const setVal = (k, v) => { inputs[k].i.value = v === undefined || v === null ? "" : String(v); };
      const priceKey = () => st.material, showFor = () => { const resin = st.type === "resin"; for (const k of ["nozzle", "walls", "topBottom", "infill", "speed"]) inputs[k].w.style.display = resin ? "none" : ""; inputs.resinSec.w.style.display = resin ? "" : "none"; };
      setVal("scope", a.S.selected ? "sel" : "all"); setVal("type", st.type); setVal("material", st.material); setVal("density", st.densities[st.material] !== undefined ? st.densities[st.material] : MATERIALS[st.material].density);
      setVal("price", st.prices[priceKey()]); for (const k of ["currency", "scale", "layer", "nozzle", "walls", "topBottom", "infill", "speed", "resinSec", "support"]) setVal(k, st[k]); showFor();
      const gather = () => ({ type: value("type"), material: value("material"), density: value("density"), price: value("price"), currency: value("currency"), scale: value("scale"), layer: value("layer"), nozzle: value("nozzle"), walls: value("walls"), topBottom: value("topBottom"), infill: value("infill"), speed: value("speed"), resinSec: value("resinSec"), support: value("support") });
      const pickParts = () => { const m = model(); if (value("scope") === "sel" && a.S.selected) return m.parts.filter((p) => p.name === a.S.selected); return m.parts; };
      const line = (label, text) => { const d = el("div", "margin:2px 0;"); d.appendChild(el("b", "", label + ": ")); d.appendChild(document.createTextNode(text)); return d; };
      const how_ = (r) => {
        const o = r.inputs, L = [];
        L.push("Size: " + fmtNum(r.solidVolume / 1000, 2) + " cm³ solid at " + fmtNum(o.scale, 0) + "% scale, " + r.layers + " layers of " + o.layer + " mm.");
        if (r.type === "fdm") {
          L.push("Shell: flat-facing surface × (top/bottom layers × layer height) + the other surface × (wall count × nozzle width) = " + fmtNum(r.shellVolume / 1000, 2) + " cm³.");
          L.push("Infill: (solid − shell) × " + o.infill + "% = " + fmtNum(r.infillVolume / 1000, 2) + " cm³.");
          L.push("Time: material ÷ flow + " + r.layers + " layers × " + LAYER_OVERHEAD_S + " s. Flow = nozzle × layer height × speed = " + fmtNum(r.flow, 2) + " mm³/s" + (r.flowCapped ? " (limited to " + MAX_FLOW + ", about what a normal hot end can melt)" : "") + ".");
        } else L.push("Resin prints are solid here (no hollowing). Time: " + r.layers + " layers × " + o.resinSec + " s.");
        L.push(o.support === "estimate" ? "Support: overhanging area " + fmtNum(r.overhangArea / 100, 2) + " cm² (faces looking down within 45° of straight down, not on the bed) × its height above the bed × 15% = " + fmtNum(r.supportVolume / 1000, 2) + " cm³." : "Support: none counted.");
        L.push("Mass = volume ÷ 1000 × density. Cost = mass in kg × your price per kg. Every figure is shown from 30% less to 30% more.");
        L.push("Not counted: travel moves, acceleration, cooling, brim or raft, failed prints, overlaps between parts (counted twice).");
        return L.join("\n");
      };
      const update = () => {
        const parts = pickParts(), r = estimate(parts, gather());
        st.type = value("type"); showFor(); out.textContent = "";
        if (!r.ok) { out.style.color = "#fca5a5"; out.appendChild(document.createTextNode(r.error)); howBody.textContent = ""; return; }
        out.style.color = "#E5E1F5";
        const ma = line("Material", fmtGrams(r.range.mass.low) + " to " + fmtGrams(r.range.mass.high) + " (about " + fmtGrams(r.mass) + ")"); ma.id = "m3pcMass"; out.appendChild(ma);
        const c = line("Cost", r.cost === null ? "enter a price per kg above to see the cost" : rangeText(r.range.cost, (v) => fmtMoney(v, r.currency)) + " (about " + fmtMoney(r.cost, r.currency) + ")"); c.id = "m3pcCost"; out.appendChild(c);
        const t = line("Time", fmtTime(r.range.seconds.low) + " to " + fmtTime(r.range.seconds.high) + " (about " + fmtTime(r.seconds) + ")"); t.id = "m3pcTime"; out.appendChild(t);
        out.appendChild(line("Volume", fmtNum(r.materialVolume / 1000, 2) + " cm³ of material" + (r.supportVolume > 0 ? ", including " + fmtNum(r.supportVolume / 1000, 2) + " cm³ of support" : "")));
        out.appendChild(el("div", "color:#a79fc7;margin-top:4px;", "Estimate, a slicer will differ (about −30% to +30%)."));
        howBody.textContent = how_(r);
      };
      const persist = () => { const g = gather(); st.type = g.type; st.material = g.material; for (const k of ["currency", "scale", "layer", "nozzle", "walls", "topBottom", "infill", "speed", "resinSec", "support"]) st[k] = g[k]; st.density = g.density; st.densities[st.material] = g.density; st.prices[st.material] = g.price; st.price = g.price; saveSettings(st); };
      const onChange = (e) => { if (e.target === inputs.type.i) { const resin = value("type") === "resin"; setVal("material", resin ? "resin" : "pla"); setVal("layer", resin ? 0.05 : 0.2); onChange({ target: inputs.material.i }); return; }
        if (e.target === inputs.material.i) { const m = value("material"), keep = st.material; st.densities[keep] = value("density"); st.prices[keep] = value("price"); st.material = m; setVal("type", MATERIALS[m].type); setVal("density", st.densities[m] !== undefined ? st.densities[m] : MATERIALS[m].density); setVal("price", st.prices[m]); }
        persist(); update(); };
      grid.addEventListener("input", onChange); grid.addEventListener("change", onChange);
      const shut = () => { document.removeEventListener("keydown", onKey, true); back.remove(); }, onKey = (e) => { if (e.key === "Escape") { e.stopPropagation(); shut(); } };
      document.addEventListener("keydown", onKey, true); close.addEventListener("click", shut); back.addEventListener("mousedown", (e) => { if (e.target === back) shut(); });
      update();
    }
    window.SyokMesh3DExt.add({ id: "print-cost", menu: "Tools", label: "💰 Print cost and time…", run: openDialog });
  }

  const api = { estimate, faceStats, restingTest, normalise, fmtTime, fmtGrams, fmtMoney, loadSettings, saveSettings, MATERIALS, LIMITS, DEFAULTS, KEY, RANGE, SUPPORT_FILL, LAYER_OVERHEAD_S, MAX_FLOW };
  if (typeof module !== "undefined" && module.exports) module.exports = api;
  root.SyokMesh3DPrintCost = Object.assign(root.SyokMesh3DPrintCost || {}, api);
})(typeof window !== "undefined" ? window : globalThis);
