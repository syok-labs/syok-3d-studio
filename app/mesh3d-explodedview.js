/*
 * Syok AI — 🧊 3D Studio: "🌐 Interactive page options (exploded view, labels)…" under Export. It makes the same single .html page as
 * "Interactive web page (.html)", and adds two things to it: an EXPLODED VIEW slider and PART LABELS.
 * Written for this studio, MIT licence. Clean-room: our own code, no library besides the three.js the old page already loads. Nothing is sent anywhere.
 *
 * What the page does (all of it is plain code inside the one .html file; it loads nothing that the old page did not already load):
 *   - Exploded view: every part moves away from the middle of the model along the straight line from the model centre to that part's centre.
 *     At 100% a part has moved SPREAD × the model's bounding-box diagonal (SPREAD is 0.5 unless you change it in the dialog), at 0% it is back in place.
 *     A part whose centre is exactly the model centre moves straight up (+Y). The move is eased (about a third of a second), "Reset" and Esc go back to 0%.
 *   - Labels: one small tag per part, put at the part's centre (after it moved), text = the part's name, set with textContent only.
 *     A tag that would sit on the control panel is hidden. Click (or Enter on) a tag: that part is lit, the others fade. Click again, Reset or Esc clears it.
 *   - A model with one part: the slider is disabled and the page says why.
 * The studio scene is not changed by any of this, so there is no op and nothing to undo.
 *
 *   direction(c, mc)    the pure maths used by the page (also unit-tested in Node): unit vector from model centre to part centre, or +Y when they coincide
 *   buildExtras(opts)   → { extraCss, extraJs } to hand to SyokMesh3DPro.embedHtml(glbB64, parts, title, extras)
 */
(function (root) {
  "use strict";
  const DEFAULTS = { exploded: true, labels: true, labelsOnStart: true, spread: 0.5 }, SPREAD_MIN = 0.1, SPREAD_MAX = 2;
  function cleanOpts(o) {
    o = o || {}; let s = Number(o.spread); if (!isFinite(s)) s = DEFAULTS.spread; s = Math.min(SPREAD_MAX, Math.max(SPREAD_MIN, s));
    return { exploded: o.exploded === undefined ? DEFAULTS.exploded : !!o.exploded, labels: o.labels === undefined ? DEFAULTS.labels : !!o.labels, labelsOnStart: o.labelsOnStart === undefined ? DEFAULTS.labelsOnStart : !!o.labelsOnStart, spread: s };
  }
  /** Unit vector from the model centre mc to the part centre c (arrays of 3 numbers); straight up (0,1,0) when they are the same point (within 1e-9). */
  function direction(c, mc) {
    const x = c[0] - mc[0], y = c[1] - mc[1], z = c[2] - mc[2], l = Math.sqrt(x * x + y * y + z * z);
    return l < 1e-9 ? [0, 1, 0] : [x / l, y / l, z / l];
  }

  const CSS = "#xv-panel{position:fixed;top:10px;right:10px;z-index:10;box-sizing:border-box;width:230px;max-width:calc(100vw - 20px);padding:8px 10px;background:rgba(14,10,28,.88);border:1px solid #2b2446;border-radius:10px;color:#E5E1F5;font:13px/1.4 system-ui,sans-serif}" +
    "#xv-panel h2{margin:0 0 4px;font-size:13px;font-weight:600}#xv-panel label{display:block}#xv-panel .xv-row{display:flex;align-items:center;gap:6px;margin:4px 0}#xv-panel input[type=range]{flex:1;min-width:0;accent-color:#7C3AED}" +
    "#xv-panel button{font:inherit;color:#fff;background:#2a2146;border:1px solid #3a3358;border-radius:6px;padding:2px 10px;cursor:pointer}#xv-panel button:focus-visible,#xv-panel input:focus-visible,.xv-label:focus-visible{outline:2px solid #a78bfa;outline-offset:2px}" +
    "#xv-note{margin:4px 0 0;color:#b9b2d8;font-size:12px}#xv-labels{position:fixed;inset:0;z-index:5;pointer-events:none;overflow:hidden}" +
    ".xv-label{position:absolute;left:0;top:0;pointer-events:auto;max-width:160px;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;padding:1px 7px;font:12px/1.5 system-ui,sans-serif;color:#E5E1F5;background:rgba(14,10,28,.85);border:1px solid #6d5bd0;border-radius:999px;cursor:pointer;will-change:transform}" +
    ".xv-label[aria-pressed=true]{background:#7C3AED;color:#fff;border-color:#c4b5fd}.xv-label.xv-dim{opacity:.45}";

  /** The page code. It is written as a normal function and sent into the page as text (Function.prototype.toString), so Node tests run the same source. */
  function xvPage(THREE, scene, meshes, cam, r, host, ctl, ANIM, O, direction) {
    const D = document, same = (s) => String(s).toLowerCase().replace(/[\s_]+/g, " ").trim();
    const el = (tag, id, cls, text) => { const e = D.createElement(tag); if (id) e.id = id; if (cls) e.className = cls; if (text !== undefined) e.textContent = text; return e; };
    const panel = el("div", "xv-panel"); panel.setAttribute("role", "group"); panel.setAttribute("aria-label", "Exploded view and labels"); panel.appendChild(el("h2", "", "", "Exploded view"));
    let slider = null, pct = null, reset = null, labelBox = null; const note = el("p", "xv-note", "", "");
    if (O.exploded) {
      const row = el("div", "", "xv-row"), lab = el("label", "", "", "Spread"); slider = el("input", "xv-slider"); slider.type = "range"; slider.min = 0; slider.max = 100; slider.step = 1; slider.value = 0; lab.htmlFor = "xv-slider";
      pct = el("span", "xv-pct", "", "0%"); pct.setAttribute("aria-hidden", "true"); slider.setAttribute("aria-valuetext", "0 percent"); row.append(lab, slider, pct); panel.appendChild(row);
      reset = el("button", "xv-reset", "", "Reset"); reset.type = "button"; reset.title = "Put all parts back (Esc)"; const rr = el("div", "", "xv-row"); rr.appendChild(reset); panel.appendChild(rr);
    }
    if (O.labels) { const row = el("div", "", "xv-row"), cb = el("input", "xv-toggle"); cb.type = "checkbox"; cb.checked = !!O.labelsOnStart; const lab = el("label", "", "", "Show part labels"); lab.htmlFor = "xv-toggle"; row.append(cb, lab); panel.appendChild(row); labelBox = el("div", "xv-labels"); labelBox.hidden = !cb.checked; D.body.appendChild(labelBox); cb.addEventListener("change", () => { labelBox.hidden = !cb.checked; dirty = true; }); }
    note.setAttribute("aria-live", "polite"); panel.appendChild(note); D.body.appendChild(panel);
    let groups = null, amount = 0, target = 0, dirty = true, selected = null, mc = null, diag = 1, panelRect = null, last = performance.now(); const reduce = !!(window.matchMedia && matchMedia("(prefers-reduced-motion: reduce)").matches);
    let baseNote = ""; const setNote = (t, base) => { note.textContent = t; if (base) baseNote = t; };
    function init() {
      if (!meshes.length) return false;
      const byName = new Map(), total = new THREE.Box3();
      for (const o of meshes) {
        const nm = (o.userData && (o.userData.syokName || o.userData.name)) || o.name, a = ANIM.find((p) => p.name === nm) || ANIM.find((p) => same(p.name) === same(nm)), key = a ? a.name : String(nm);
        if (!byName.has(key)) byName.set(key, { name: key, meshes: [], box: new THREE.Box3(), label: null });
        const g = byName.get(key); g.meshes.push(o); o.updateWorldMatrix(true, false);
        o.geometry.computeBoundingBox(); o.userData.xvBase = o.userData.base.clone();
        const bx = o.geometry.boundingBox.clone().applyMatrix4(o.userData.xvBase); if (o.parent) { o.parent.updateWorldMatrix(true, false); bx.applyMatrix4(o.parent.matrixWorld); } g.box.union(bx);
        o.material = Array.isArray(o.material) ? o.material.map((m) => m.clone()) : o.material.clone();
        for (const m of [].concat(o.material)) m.userData.xv = { t: m.transparent, o: m.opacity, w: m.depthWrite, e: m.emissive ? m.emissive.clone() : null, ei: m.emissiveIntensity, em: m.emissiveMap || null };
      }
      groups = [...byName.values()]; for (const g of groups) total.union(g.box);
      const c = total.getCenter(new THREE.Vector3()); mc = [c.x, c.y, c.z]; diag = total.getSize(new THREE.Vector3()).length() || 1;
      for (const g of groups) { const gc = g.box.getCenter(new THREE.Vector3()); g.c = [gc.x, gc.y, gc.z]; g.dir = direction(g.c, mc); }
      if (labelBox) for (const g of groups) { const b = el("button", "", "xv-label", g.name); b.type = "button"; b.setAttribute("aria-pressed", "false"); b.addEventListener("click", () => select(selected === g ? null : g)); labelBox.appendChild(b); g.label = b; g.w = 0; g.h = 0; }
      if (groups.length < 2) { if (slider) { slider.disabled = true; if (reset) reset.disabled = true; } setNote("This model has only one part, so there is nothing to move apart. Add or split it into more parts in the studio, then export again.", true); }
      else setNote(O.exploded ? "At 100% each part is " + Math.round(O.spread * 100) + "% of the model's size away from the centre. Esc puts everything back." : "Click a label to light one part.", true);
      measure(); return true;
    }
    function measure() { const p = panel.getBoundingClientRect(), h = D.getElementById("hint"), hr = h ? h.getBoundingClientRect() : null; panelRect = [p, hr].filter(Boolean); if (groups && labelBox) for (const g of groups) { const q = g.label.getBoundingClientRect(); g.w = q.width; g.h = q.height; } dirty = true; }
    addEventListener("resize", measure);
    function select(g) {
      selected = g; if (!groups) return;
      for (const q of groups) { const on = g === q, dim = !!g && !on; if (q.label) { q.label.setAttribute("aria-pressed", on ? "true" : "false"); q.label.classList.toggle("xv-dim", dim); }
        for (const o of q.meshes) for (const m of [].concat(o.material)) { const s = m.userData.xv; m.transparent = dim ? true : s.t; m.opacity = dim ? Math.min(s.o, 0.15) : s.o; m.depthWrite = dim ? false : s.w; if (m.emissive && s.e) { if (on) { m.emissive.set(0x7c3aed); m.emissiveIntensity = 0.5; m.emissiveMap = null; } else { m.emissiveMap = s.em; m.emissive.copy(s.e); m.emissiveIntensity = s.ei; } } m.needsUpdate = true; } }
      setNote(g ? "Showing “" + g.name + "”. Click it again, or press Esc, to show all." : baseNote);
    }
    function setAmount(v, now) { v = Math.min(1, Math.max(0, Number(v) || 0)); target = v; if (now || reduce) amount = v; if (slider) { slider.value = Math.round(v * 100); sync(); } dirty = true; }
    const sync = () => { if (!slider) return; pct.textContent = slider.value + "%"; slider.setAttribute("aria-valuetext", slider.value + " percent"); };
    function resetAll() { setAmount(0, false); if (selected) select(null); }
    if (slider) slider.addEventListener("input", () => { setAmount(slider.value / 100, false); });
    if (reset) reset.addEventListener("click", resetAll);
    D.addEventListener("keydown", (e) => { if (e.key === "Escape") resetAll(); });
    const v3 = new THREE.Vector3(), inv = new THREE.Matrix4(), mt = new THREE.Matrix4();
    function apply() {
      for (const g of groups) { const dist = amount * O.spread * diag; v3.set(g.dir[0] * dist, g.dir[1] * dist, g.dir[2] * dist);
        for (const o of g.meshes) { const lv = v3.clone(); if (o.parent) { o.parent.updateWorldMatrix(true, false); inv.copy(o.parent.matrixWorld).invert(); const z = new THREE.Vector3().applyMatrix4(inv); lv.applyMatrix4(inv).sub(z); } o.userData.base = mt.clone().makeTranslation(lv.x, lv.y, lv.z).multiply(o.userData.xvBase); } }
    }
    const p3 = new THREE.Vector3();
    function place() {
      if (!labelBox || labelBox.hidden) return; const W = host.clientWidth, H = host.clientHeight; cam.updateMatrixWorld();
      for (const g of groups) { const dist = amount * O.spread * diag; p3.set(g.c[0] + g.dir[0] * dist, g.c[1] + g.dir[1] * dist, g.c[2] + g.dir[2] * dist).project(cam);
        const x = (p3.x * 0.5 + 0.5) * W - g.w / 2, y = (-p3.y * 0.5 + 0.5) * H - g.h / 2; let show = p3.z < 1 && p3.z > -1 && x > -g.w && y > -g.h && x < W && y < H;
        if (show) for (const p of panelRect) if (x < p.right && x + g.w > p.left && y < p.bottom && y + g.h > p.top) { show = false; break; }
        g.label.style.visibility = show ? "visible" : "hidden"; if (show) g.label.style.transform = "translate(" + x.toFixed(1) + "px," + y.toFixed(1) + "px)"; }
    }
    window.SyokView = { scene, camera: cam, meshes, setAmount: (v) => setAmount(v, true), select: (name) => select(groups.find((g) => g.name === name) || null), get amount() { return amount; }, get target() { return target; }, get ready() { return !!groups; }, get groups() { return groups ? groups.map((g) => ({ name: g.name, center: g.c, dir: g.dir })) : []; }, get modelCenter() { return mc; }, get diagonal() { return diag; } };
    (function tick() {
      requestAnimationFrame(tick); const now = performance.now(), dt = Math.min(0.1, (now - last) / 1000); last = now;
      if (!groups && !init()) return;
      if (amount !== target) { const d = target - amount; amount = Math.abs(d) < 0.0005 ? target : amount + d * (1 - Math.exp(-dt * 10)); dirty = true; }
      if (dirty) { apply(); dirty = false; place(); } else if (labelBox && !labelBox.hidden) place();
    })();
  }

  /** The extra CSS and JS for the page. opts: { exploded, labels, labelsOnStart, spread }. Returns null when neither feature is asked for (then the old page is made as it was). */
  function buildExtras(opts) {
    const o = cleanOpts(opts); if (!o.exploded && !o.labels) return null;
    const cfg = JSON.stringify(o).replace(/</g, "\\u003c");
    const js = "(" + xvPage.toString() + ")(THREE,scene,meshes,cam,r,host,ctl,ANIM," + cfg + "," + direction.toString() + ");";
    return { extraCss: CSS, extraJs: js };
  }

  const api = { DEFAULTS, SPREAD_MIN, SPREAD_MAX, cleanOpts, direction, buildExtras, CSS };
  if (typeof module !== "undefined" && module.exports) module.exports = api;
  root.SyokMesh3DExplodedView = api;

  // ---------------------------------------------------------------- the dialog (browser only)
  if (typeof window !== "undefined" && window.SyokMesh3DExt) {
    const css = "font:13px/1.45 system-ui,sans-serif;color:#E5E1F5;";
    const el = (tag, style, text) => { const e = document.createElement(tag); if (style) e.style.cssText = style; if (text !== undefined) e.textContent = text; return e; };
    const btn = (label, primary) => { const b = el("button", "padding:4px 12px;border-radius:7px;border:1px solid #3a3358;font:inherit;cursor:pointer;color:#fff;" + (primary ? "background:linear-gradient(135deg,#7C3AED,#6366F1);border-color:transparent;" : "background:#2a2146;"), label); b.type = "button"; return b; };
    const b64 = (buf) => { const u = new Uint8Array(buf); let s = ""; for (let i = 0; i < u.length; i += 0x8000) s += String.fromCharCode.apply(null, u.subarray(i, i + 0x8000)); return btoa(s); };
    const saveBlob = (blob, name) => { const u = URL.createObjectURL(blob), a = document.createElement("a"); a.href = u; a.download = name; document.body.appendChild(a); a.click(); a.remove(); setTimeout(() => URL.revokeObjectURL(u), 4000); };
    function openDialog(api0, ctx) {
      const a = ctx.needModel(); if (!a) return; if (document.getElementById("m3xvDlg")) return;
      const back = el("div", "position:fixed;inset:0;z-index:10000;background:rgba(7,5,14,.72);display:flex;align-items:center;justify-content:center;"); back.id = "m3xvDlg";
      const box = el("div", css + "background:#07050E;border:1px solid #2b2446;border-radius:12px;padding:14px 16px;width:min(480px,96vw);max-height:92vh;overflow:auto;box-shadow:0 12px 40px rgba(0,0,0,.6);"); box.setAttribute("role", "dialog"); box.setAttribute("aria-modal", "true"); box.setAttribute("aria-label", "Interactive page options");
      box.appendChild(el("div", "font-size:15px;font-weight:600;margin-bottom:3px;", "🌐 Interactive page options"));
      box.appendChild(el("div", "color:#a79fc7;margin-bottom:8px;", "Makes the same single .html page as “Interactive web page”, plus the extras you tick. Nothing in your model changes and nothing is sent anywhere."));
      const check = (id, label, on) => { const r = el("div", "display:flex;align-items:center;gap:8px;margin:4px 0;"), c = el("input", ""); c.type = "checkbox"; c.id = id; c.checked = on; const l = el("label", "", label); l.htmlFor = id; r.append(c, l); box.appendChild(r); return c; };
      const ex = check("m3xvEx", "Exploded view slider (parts move apart from the centre)", true), lb = check("m3xvLb", "Part labels (a small tag with each part's name)", true), ls = check("m3xvLs", "Labels are shown when the page opens", true);
      const sr = el("div", "display:flex;align-items:center;gap:8px;margin:4px 0;"), sl = el("label", "", "Spread at 100%:"), sn = el("input", "width:64px;background:#14101F;color:#E5E1F5;border:1px solid #3a3358;border-radius:6px;padding:3px 6px;font:inherit;"); sn.type = "number"; sn.id = "m3xvSp"; sn.min = Math.round(SPREAD_MIN * 100); sn.max = Math.round(SPREAD_MAX * 100); sn.value = Math.round(DEFAULTS.spread * 100); sl.htmlFor = "m3xvSp"; sr.append(sl, sn, el("span", "color:#a79fc7;", "% of the model's size (" + sn.min + "–" + sn.max + ")")); box.appendChild(sr);
      const info = el("div", "margin:8px 0 2px;color:#c9c2e3;"); info.id = "m3xvInfo"; info.setAttribute("aria-live", "polite"); box.appendChild(info);
      const parts = a.S.hist.model.parts.length; info.textContent = parts + (parts === 1 ? " part. With one part there is nothing to move apart, so the slider will be disabled on the page." : " parts. Each moves along the line from the model's centre to its own centre.") + " The page still loads the 3D engine from the internet, exactly like the old one.";
      const btns = el("div", "display:flex;gap:8px;justify-content:flex-end;margin-top:10px;"), close = btn("Cancel"), go = btn("Download page", true); go.id = "m3xvGo"; btns.append(close, go); box.appendChild(btns); back.appendChild(box); document.body.appendChild(back);
      const shut = () => { back.remove(); document.removeEventListener("keydown", onKey, true); }, onKey = (e) => { if (e.key === "Escape") { e.stopPropagation(); shut(); } };
      document.addEventListener("keydown", onKey, true); close.addEventListener("click", shut); back.addEventListener("mousedown", (e) => { if (e.target === back) shut(); }); ex.focus();
      go.addEventListener("click", async () => {
        const P = window.SyokMesh3DPro; go.disabled = true;
        try {
          if (!P || typeof P.embedHtml !== "function") throw new Error("The web page maker is not loaded. Reload the page.");
          const m = a.S.hist.model, buf = P.glb ? await P.glb(a, m) : await a.toGlb(m); if (buf.byteLength > 12 * 1024 * 1024) throw new Error("This model is over 12 MB — too large for a single web page. Simplify it first.");
          const extras = buildExtras({ exploded: ex.checked, labels: lb.checked, labelsOnStart: ls.checked, spread: Number(sn.value) / 100 }), nm = (a.S.name || "model").replace(/[^\w.-]+/g, "_");
          saveBlob(new Blob([P.embedHtml(b64(buf), m.parts, a.S.name, extras || undefined)], { type: "text/html" }), nm + ".html"); shut();
          a.setNote("Downloaded " + nm + ".html" + (extras ? " with " + [ex.checked && "an exploded-view slider", lb.checked && "part labels"].filter(Boolean).join(" and ") : " (no extras ticked, so it is the plain page)") + ". Open it in any browser. Needs internet for the 3D engine.", "ok");
        } catch (e) { go.disabled = false; info.textContent = "Nothing was downloaded: " + (e && e.message ? e.message : e); }
      });
    }
    window.SyokMesh3DExt.add({ id: "html-options", menu: "Export", label: "🌐 Interactive page options (exploded view, labels)…", run: openDialog });
  }
})(typeof window !== "undefined" ? window : globalThis);
