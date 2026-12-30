/*
 * Syok AI — 🧊 3D Studio: "Ask Astra" (AI director) + hover descriptions for every button.
 * Loaded by mesh3d.js after mesh3d-pro.js. Optional: if this file fails, the rest of 3D Studio keeps working.
 *
 * Ask Astra: the user's OWN OpenAI key (kept in this browser only) talks to GPT-6 Astra, which turns an idea into a
 * parts plan (name, short prompt, triangle budget, assembly steps). Each part can then be built with Tripo (the
 * user's own Tripo key, through their personal Worker — same path as the Generate tab).
 * Astra cannot make 3D files itself; it directs. Nothing here is sent to Syok servers except the Tripo calls.
 */
(function () {
  "use strict";
  const A = () => (window.SyokMesh3D && window.SyokMesh3D.api ? window.SyokMesh3D.api() : null);
  const $ = (id) => document.getElementById(id);
  const esc = (s) => String(s ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
  const K = { key: "syok.astraKey", model: "syok.astraModel", base: "syok.astraBase", tripo: "syok.tripoKey" };
  const DEFAULT_BASE = "https://api.openai.com/v1", DEFAULT_MODEL = "gpt-6-astra";
  const MAX_PARTS = 15;
  const lsGet = (k) => { try { return localStorage.getItem(k) || ""; } catch { return ""; } };
  const lsSet = (k, v) => { try { if (v) localStorage.setItem(k, v); else localStorage.removeItem(k); } catch { /* private mode */ } };
  const st = { idea: "", style: "stylized", size: "normal", busy: false, msg: "", cls: "", plan: null, made: {}, working: null, tmsg: "" };

  // ------------------------------------------------------------------ plan: ask, parse, clean
  const SIZES = { simple: [1, 3], normal: [4, 8], detailed: [9, MAX_PARTS] };
  const STYLES = { stylized: "stylized and clean, like a polished game or toy asset", realistic: "realistic, true-to-life proportions", lowpoly: "low-poly with flat faceted shading", printable: "chunky and printable, thick walls, no thin or floating bits" };

  function buildMessages(idea, style, size) {
    const [lo, hi] = SIZES[size] || SIZES.normal;
    const sys = [
      "You are the director of a 3D build. You do NOT make 3D files. You split an idea into separate standalone parts that a text-to-3D generator (Tripo or Meshy) will build one by one, then the user assembles them.",
      "Reply with ONE JSON object only, no prose, no code fences, in this exact shape:",
      '{"title":string,"summary":string,"parts":[{"name":string,"role":"main"|"detail"|"small","prompt":string,"triangles":number,"count":number,"size_mm":[width,height,depth],"positions":[[x,y,z]],"rotate_y":number,"notes":string}],"assembly":[string],"tips":[string]}',
      `Rules: between ${lo} and ${hi} parts. Each prompt is English, at most 280 characters, describes ONE single object on a plain background (never a whole scene, never several objects), and names its material and shape. Style: ${STYLES[style] || STYLES.stylized}.`,
      "Layout (the app assembles the parts for the user, so be exact): all numbers are millimetres. The origin is the centre of the finished object's floor, x to the right, y up, z toward the viewer. size_mm is the real size of ONE copy [width,height,depth]. positions has one [x,y,z] per copy: where the bottom-centre of that copy goes (y=0 sits on the floor; a part resting on another part uses that part's top height as its y). rotate_y is degrees about the vertical axis (0 if unsure). Parts must touch or rest on each other realistically, nothing floating or overlapping badly.",
      "Triangle budgets: main pieces 3500-8000, details 800-3500, small parts 150-2000. Use count for identical copies so a part is built once and reused. assembly = short ordered steps saying where each part goes and its rough size in millimetres. tips = at most 3 short tips.",
    ].join("\n");
    return [{ role: "system", content: sys }, { role: "user", content: "Idea: " + String(idea).slice(0, 600) }];
  }

  /** Parses a model reply into an object. Accepts raw JSON, ```json fences, or JSON inside other text. */
  function parseJson(text) {
    let t = String(text ?? "").trim();
    const fence = t.match(/```(?:json)?\s*([\s\S]*?)```/i); if (fence) t = fence[1].trim();
    try { return JSON.parse(t); } catch { /* try to find the object */ }
    const i = t.indexOf("{"), j = t.lastIndexOf("}");
    if (i >= 0 && j > i) { try { return JSON.parse(t.slice(i, j + 1)); } catch { /* fall through */ } }
    return null;
  }
  const clampInt = (v, lo, hi, d) => { const n = Math.round(Number(v)); return Number.isFinite(n) ? Math.min(hi, Math.max(lo, n)) : d; };
  const clip = (v, n) => String(v ?? "").replace(/[\u0000-\u001f]+/g, " ").replace(/\s+/g, " ").trim().slice(0, n);
  /** Turns whatever Astra returned into a safe, bounded plan. Returns null if there are no usable parts. */
  function sanitizePlan(raw) {
    if (!raw || typeof raw !== "object" || !Array.isArray(raw.parts)) return null;
    const parts = [];
    for (const p of raw.parts) {
      if (!p || typeof p !== "object") continue;
      const prompt = clip(p.prompt, 280); if (!prompt) continue;
      const role = ["main", "detail", "small"].includes(p.role) ? p.role : "detail";
      const [lo, hi] = role === "main" ? [1000, 20000] : role === "small" ? [100, 4000] : [300, 8000];
      const count = clampInt(p.count, 1, 99, 1);
      const dflt = role === "main" ? 120 : role === "small" ? 25 : 60;
      const sz = Array.isArray(p.size_mm) && p.size_mm.length === 3 && p.size_mm.every((v) => Number.isFinite(Number(v)) && Number(v) > 0) ? p.size_mm.map((v) => Math.min(3000, Math.max(1, Math.round(Number(v) * 10) / 10))) : [dflt, dflt, dflt];
      const pos = (Array.isArray(p.positions) ? p.positions : []).filter((q) => Array.isArray(q) && q.length === 3 && q.every((v) => Number.isFinite(Number(v)))).slice(0, count).map((q) => q.map((v) => Math.min(3000, Math.max(-3000, Math.round(Number(v) * 10) / 10))));
      const ry = Number.isFinite(Number(p.rotate_y)) ? Math.max(-360, Math.min(360, Number(p.rotate_y))) : 0;
      parts.push({ name: clip(p.name, 40) || "Part " + (parts.length + 1), role, prompt, triangles: clampInt(p.triangles, lo, hi, role === "main" ? 5000 : role === "small" ? 800 : 2000), count, size: sz, sizeGiven: Array.isArray(p.size_mm), positions: pos, rotateY: ry, notes: clip(p.notes, 200) });
      if (parts.length >= MAX_PARTS) break;
    }
    if (!parts.length) return null;
    const list = (a, n, m) => (Array.isArray(a) ? a : []).map((x) => clip(x, m)).filter(Boolean).slice(0, n);
    return { title: clip(raw.title, 80) || "Astra plan", summary: clip(raw.summary, 400), parts, assembly: list(raw.assembly, 20, 240), tips: list(raw.tips, 3, 200) };
  }

  const prettyErr = (status, body, model) => {
    const m = (body && body.error && (body.error.message || body.error)) || "";
    if (status === 401) return "That key was not accepted. Check it at platform.openai.com → API keys (it starts with “sk-”).";
    if (status === 404 || (body && body.error && body.error.code === "model_not_found")) return `This key cannot use the model “${model}” yet (new models roll out in stages). Open “Advanced” and try another model name, or try again later.`;
    if (status === 429) return /quota|billing|credit/i.test(String(m)) ? "Your OpenAI account has no credit left. Add a little at platform.openai.com → Billing." : "OpenAI says you are sending too fast. Wait a minute and try again.";
    if (status === 403) return "OpenAI blocked this request (your account or country may not have access to this model).";
    return String(m || "OpenAI did not answer (" + status + ").").slice(0, 300);
  };
  const cfg = () => ({ key: ($("astKey") ? $("astKey").value : lsGet(K.key)).trim(), model: (($("astModel") ? $("astModel").value : lsGet(K.model)).trim() || DEFAULT_MODEL), base: (($("astBase") ? $("astBase").value : lsGet(K.base)).trim() || DEFAULT_BASE).replace(/\/+$/, "") });
  const needKey = (c) => { if (!/^[\w.\-]{12,}$/.test(c.key)) throw new Error("Paste your OpenAI API key first (it starts with “sk-”)."); if (!/^https:\/\//i.test(c.base)) throw new Error("The API address must start with https://"); };

  async function askAstra(c, idea, style, size, fetchImpl) {
    const f = fetchImpl || fetch;
    const attempt = async (withFormat) => {
      const ctl = new AbortController(), timer = setTimeout(() => ctl.abort(), 120000);
      try {
        const r = await f(c.base + "/chat/completions", { method: "POST", signal: ctl.signal, headers: { "Content-Type": "application/json", Authorization: "Bearer " + c.key }, body: JSON.stringify({ model: c.model, messages: buildMessages(idea, style, size), ...(withFormat ? { response_format: { type: "json_object" } } : {}) }) });
        const j = await r.json().catch(() => ({})); return { r, j };
      } catch (e) { throw new Error(e && e.name === "AbortError" ? "Astra took longer than 2 minutes. Try again, or choose fewer parts." : "Could not reach " + new URL(c.base).host + " (" + String((e && e.message) || e).slice(0, 80) + "). Check your internet, or the API address under Advanced."); }
      finally { clearTimeout(timer); }
    };
    let { r, j } = await attempt(true);
    if (r.status === 400 && /response_format|json_object/i.test(JSON.stringify(j))) ({ r, j } = await attempt(false));
    if (!r.ok) throw new Error(prettyErr(r.status, j, c.model));
    const text = j && j.choices && j.choices[0] && j.choices[0].message && j.choices[0].message.content;
    const plan = sanitizePlan(parseJson(text));
    if (!plan) throw new Error("Astra answered, but not in a plan I can use. Try again, or describe the idea a little more clearly.");
    plan.usage = j.usage && typeof j.usage === "object" ? { in: j.usage.prompt_tokens | 0, out: j.usage.completion_tokens | 0 } : null;
    return plan;
  }
  async function testKey(c, fetchImpl) {
    const f = fetchImpl || fetch;
    let r; try { r = await f(c.base + "/models/" + encodeURIComponent(c.model), { headers: { Authorization: "Bearer " + c.key } }); } catch { throw new Error("Could not reach " + new URL(c.base).host + ". Check your internet, or the API address under Advanced."); }
    const j = await r.json().catch(() => ({}));
    if (r.ok) return `✓ Key works and can use “${c.model}”.`;
    if (r.status === 401) throw new Error(prettyErr(401, j, c.model));
    if (r.status === 404) return `Key accepted, but “${c.model}” is not available to it yet. Astra is rolling out in stages — try again later or change the model name under Advanced.`;
    throw new Error(prettyErr(r.status, j, c.model));
  }

  // ------------------------------------------------------------------ put the parts together (inside the app)
  /** One [x,y,z] per copy of every part. Uses Astra's positions; copies it did not place go in a tidy row in front. */
  function layout(plan) {
    const out = plan.parts.map((p) => Array.from({ length: p.count }, (_, k) => (p.positions[k] ? p.positions[k].slice() : null)));
    const placed = out.flat().filter(Boolean).length;
    let zFront = 0; plan.parts.forEach((p, i) => out[i].forEach((q) => { if (q) zFront = Math.max(zFront, q[2] + p.size[2] / 2); }));
    const missing = []; plan.parts.forEach((p, i) => out[i].forEach((q, k) => { if (!q) missing.push([i, k]); }));
    if (missing.length) {
      const widths = missing.map(([i]) => plan.parts[i].size[0]), gap = 10, total = widths.reduce((a, b) => a + b, 0) + gap * (widths.length - 1);
      let x = -total / 2; const rowDepth = Math.max(...missing.map(([i]) => plan.parts[i].size[2])); const z = placed ? zFront + gap + rowDepth / 2 : 0;
      missing.forEach(([i, k], n) => { out[i][k] = [x + widths[n] / 2, 0, z]; x += widths[n] + gap; });
    }
    return out;
  }
  /** Scales one built model uniformly to fit inside size [w,h,d], stands it on y=0 and moves its bottom-centre to pos. Returns new parts. */
  function placeInstance(C, model, size, pos, ryDeg, name) {
    const b = C.modelBox(model); if (!b) return [];
    const s = Math.min(...[0, 1, 2].map((a) => (b.size[a] > 1e-9 ? size[a] / b.size[a] : Infinity)));
    const k = Number.isFinite(s) && s > 0 ? s : 1, cx = b.center[0], cz = b.center[2], y0 = b.min[1], r = ((ryDeg || 0) * Math.PI) / 180, c = Math.cos(r), sn = Math.sin(r);
    return model.parts.map((p, i) => {
      const q = C.clonePart(p), v = q.pos;
      for (let j = 0; j < v.length; j += 3) { const x = (v[j] - cx) * k, y = (v[j + 1] - y0) * k, z = (v[j + 2] - cz) * k; v[j] = x * c + z * sn + pos[0]; v[j + 1] = y + pos[1]; v[j + 2] = -x * sn + z * c + pos[2]; }
      q.name = (model.parts.length > 1 ? name + " – " + (p.name || "part " + (i + 1)) : name).slice(0, 40); return q;
    });
  }
  /** Builds ONE model from every part that has been made (copies included). */
  async function assemble(a, plan, made) {
    const C = a.C, lay = layout(plan), parts = []; let have = 0;
    for (let i = 0; i < plan.parts.length; i++) {
      const m = made[i]; if (!m) continue; have++;
      const model = await a.readFile(new File([m.buf], m.file, { type: "model/gltf-binary" }));
      for (let k = 0; k < plan.parts[i].count; k++) parts.push(...placeInstance(C, model, plan.parts[i].size, lay[i][k], plan.parts[i].rotateY, plan.parts[i].count > 1 ? plan.parts[i].name + " " + (k + 1) : plan.parts[i].name));
    }
    if (!parts.length) throw new Error("Nothing is built yet. Press “Build everything” first.");
    const seen = new Map(); parts.forEach((p) => { const n = seen.get(p.name) || 0; seen.set(p.name, n + 1); if (n) p.name = (p.name.slice(0, 36) + " #" + (n + 1)); });
    a.S.hist = C.makeHistory({ parts }); a.S.name = plan.title; a.S.fileName = "astra-build.glb"; a.S.selected = null; a.S.log = []; a.S.shared = null; a.S.view = "edit"; a.S.source = null; a.V.framed = false;
    const P = window.SyokMesh3DPro; if (P && P._st) P._st.tab = "edit";
    a.render(); a.setNote(`✓ Assembled ${parts.length} part${parts.length === 1 ? "" : "s"} from ${have} built piece${have === 1 ? "" : "s"} into one model — ${C.sizeLine(a.S.hist.model)}. Tap a part to adjust it, or use the Export menu.`, "ok");
    return { parts: parts.length, built: have, missing: plan.parts.length - have };
  }

  // ------------------------------------------------------------------ build one part with Tripo (user's own key, via their personal Worker)
  async function tripoPart(a, part, say) {
    const k = ($("astTripo") ? $("astTripo").value : lsGet(K.tripo)).trim();
    if (!/^tsk_[\w-]{10,}$/.test(k)) throw new Error("Paste your Tripo API key first (it starts with tsk_). Get one at platform.tripo3d.ai → API Keys.");
    lsSet(K.tripo, k);
    const base = a.App.workerUrl && a.App.workerUrl(); if (!base) throw new Error("Your personal Worker is not ready yet — sign out and in once, then try again.");
    const call = async (path, init = {}) => fetch(base + "/v1/mesh/tripo/" + path, { method: init.method || "GET", headers: { ...(a.App.authHeader ? await a.App.authHeader() : {}), "X-Tripo-Key": k, ...(init.json ? { "Content-Type": "application/json" } : {}) }, body: init.json ? JSON.stringify(init.json) : undefined });
    const J = async (r) => { const j = await r.json().catch(() => ({})); if (!r.ok || (j && typeof j.code === "number" && j.code !== 0)) throw new Error(r.status === 401 || r.status === 403 || j.code === 1002 ? "Tripo did not accept that key. Check it at platform.tripo3d.ai." : r.status === 404 ? "Your personal Worker is still updating (about 4 minutes after a new version). Sign in again and retry." : String(j.message || j.suggestion || "Tripo step failed (" + r.status + ")")); return j; };
    say("Sending “" + part.name + "” to Tripo…");
    const sub = await J(await call("task", { method: "POST", json: { type: "text_to_model", prompt: part.prompt.slice(0, 300) } })), id = sub.data && sub.data.task_id; if (!id) throw new Error("Tripo did not return a job number.");
    const t0 = Date.now(); let out = null;
    for (;;) {
      await new Promise((r) => setTimeout(r, 4000)); if (Date.now() - t0 > 12 * 60 * 1000) throw new Error("Tripo is taking longer than 12 minutes. Try again later.");
      const d = (await J(await call("task/" + encodeURIComponent(id)))).data || {};
      if (d.status === "success") { out = d.output || {}; break; }
      if (["failed", "cancelled", "banned", "expired"].includes(d.status)) throw new Error("Tripo could not make “" + part.name + "” (" + d.status + "). Try the part again, or reword its prompt.");
      say(`Tripo is building “${part.name}”… ${typeof d.progress === "number" ? d.progress + "%" : ""} (${Math.round((Date.now() - t0) / 1000)} s)`);
    }
    const url = out.pbr_model || out.model || out.base_model; if (!url) throw new Error("Tripo finished but sent no model file.");
    const r = await call("file?u=" + encodeURIComponent(url)); if (!r.ok) throw new Error("Could not download the model (" + r.status + ").");
    return await r.arrayBuffer();
  }

  // ------------------------------------------------------------------ the panel
  const CSS = `
.ast-b{padding:12px;border-radius:20px;border:1px solid rgba(139,92,246,.25);background:rgba(18,14,33,.75);margin:0 0 10px}
.ast-b h3{margin:0 0 8px;font-size:13.5px;font-weight:700}
.ast-b p.note{font-size:12px;opacity:.88;margin:4px 0 0}.ast-b .note.err{color:#fda4af;opacity:1}.ast-b .note.ok{color:#86efac;opacity:1}
.ast-b label{display:flex;flex-direction:column;gap:3px;font-size:11.5px;margin-top:6px}
.ast-b input,.ast-b select,.ast-b textarea{width:100%;font:inherit;font-size:12.5px;padding:7px 9px;border-radius:10px;border:1px solid rgba(139,92,246,.35);background:rgba(7,5,14,.7);color:inherit}
.ast-b textarea{min-height:74px;resize:vertical}
.ast-row{display:flex;flex-wrap:wrap;gap:6px;margin-top:8px;align-items:center}
.ast-btn{height:34px;padding:0 14px;border-radius:999px;border:1px solid rgba(168,85,247,.5);background:linear-gradient(90deg,#7C3AED,#6366F1);color:#fff;font:inherit;font-size:12.5px;font-weight:600;cursor:pointer;box-shadow:0 0 14px rgba(124,58,237,.4)}
.ast-btn.ghost{background:rgba(124,58,237,.15);box-shadow:none}.ast-btn.sm{height:28px;padding:0 10px;font-size:11.5px}
.ast-btn:disabled{opacity:.5;cursor:default}
.ast-part{padding:9px 10px;border-radius:14px;border:1px solid rgba(139,92,246,.28);background:rgba(7,5,14,.45);margin-top:8px}
.ast-part b{font-size:12.5px}.ast-part .tag{margin-left:6px;font-size:10.5px;padding:1px 7px;border-radius:999px;background:rgba(124,58,237,.3)}
.ast-part p{margin:4px 0 0;font-size:12px;opacity:.9}.ast-part code{display:block;margin-top:4px;padding:6px 8px;border-radius:8px;background:rgba(7,5,14,.7);font-size:11.5px;white-space:pre-wrap;word-break:break-word}
.ast-ol{margin:6px 0 0;padding-left:18px;font-size:12px}
#m3Tip{position:fixed;z-index:2147483000;max-width:260px;padding:6px 10px;border-radius:10px;background:rgba(18,14,33,.97);border:1px solid rgba(168,85,247,.55);color:#F4F1FF;font:12px/1.35 system-ui,sans-serif;box-shadow:0 8px 24px rgba(0,0,0,.6),0 0 14px rgba(124,58,237,.35);pointer-events:none;opacity:0;transition:opacity .12s}
#m3Tip.on{opacity:1}`;
  function css() { if ($("astCss")) return; const s = document.createElement("style"); s.id = "astCss"; const C = window.SyokMesh3DCore; s.textContent = CSS + (C && C.sxText ? "\n" + C.sxText(CSS) : ""); document.head.appendChild(s); }
  const say = (t, cls) => { st.msg = t; st.cls = cls || ""; const el = $("astMsg"); if (el) { el.textContent = t; el.className = "note " + (cls || ""); } };
  const tsay = (t) => { st.tmsg = t; const el = $("astTmsg"); if (el) el.textContent = t; };

  function render(side, a) {
    css();
    const key = lsGet(K.key), model = lsGet(K.model) || DEFAULT_MODEL, base = lsGet(K.base) || DEFAULT_BASE, tkey = lsGet(K.tripo);
    const plan = st.plan;
    const parts = plan ? plan.parts.map((p, i) => {
      const m = st.made[i], working = st.working === i;
      return `<div class="ast-part" data-i="${i}"><b>${esc(p.name)}</b><span class="tag">${p.role}</span>${p.count > 1 ? `<span class="tag">× ${p.count}</span>` : ""}<span class="tag">${p.size.map((v) => Math.round(v)).join(" × ")} mm</span><span class="tag">≈ ${p.triangles.toLocaleString()} triangles</span>
<code>${esc(p.prompt)}</code>${p.notes ? `<p>${esc(p.notes)}</p>` : ""}
<div class="ast-row"><button type="button" class="ast-btn sm" data-ast="make" data-i="${i}" ${st.working !== null ? "disabled" : ""}>${working ? "Working…" : m ? "Make again with Tripo" : "Make with Tripo"}</button>
<button type="button" class="ast-btn sm ghost" data-ast="copy" data-i="${i}">Copy prompt</button>
<button type="button" class="ast-btn sm ghost" data-ast="tripobox" data-i="${i}">Send to Generate tab</button>
${m ? `<button type="button" class="ast-btn sm" data-ast="open" data-i="${i}">Open in studio</button><button type="button" class="ast-btn sm ghost" data-ast="dl" data-i="${i}">Download .glb</button>` : ""}</div></div>`;
    }).join("") : "";
    side.innerHTML = `<div class="ast-b" id="astHead"><h3>🤖 Ask Astra — AI director</h3>
<p class="note" style="margin-top:0">Type an idea. <b>GPT-6 Astra</b> splits it into parts, writes a short prompt and a triangle budget for each, and lists the assembly steps. Then you build each part with Tripo. Astra plans; it does not draw the 3D shapes itself. You use <b>your own</b> OpenAI key (kept in this browser only). A plan costs a few cents.</p>
<label>OpenAI API key<input id="astKey" type="password" autocomplete="off" placeholder="sk-…" value="${esc(key)}"></label>
<details id="astAdv" style="margin-top:6px"${st.adv ? " open" : ""}><summary style="cursor:pointer;font-size:12px">Advanced (model name, API address)</summary>
<label>Model name<input id="astModel" autocomplete="off" value="${esc(model)}"></label>
<label>API address (OpenAI-compatible, https only)<input id="astBase" autocomplete="off" value="${esc(base)}"></label>
<p class="note">Leave these alone unless Astra is not available to your key yet or you use another OpenAI-compatible provider that allows browser requests.</p></details>
<div class="ast-row"><button type="button" class="ast-btn ghost sm" id="astTest">Test my key</button></div></div>
<div class="ast-b"><h3>Your idea</h3>
<label>What do you want to build?<textarea id="astIdea" maxlength="600" placeholder="e.g. a walnut jewellery box with a tiny Greek palace inside, brass hinge">${esc(st.idea)}</textarea></label>
<div class="ast-row"><label style="flex:1;min-width:110px">Style<select id="astStyle">${Object.keys(STYLES).map((k) => `<option value="${k}"${st.style === k ? " selected" : ""}>${{ stylized: "Stylized", realistic: "Realistic", lowpoly: "Low-poly", printable: "3D-print friendly" }[k]}</option>`).join("")}</select></label>
<label style="flex:1;min-width:110px">How detailed<select id="astSize">${Object.keys(SIZES).map((k) => `<option value="${k}"${st.size === k ? " selected" : ""}>${{ simple: "Simple (1–3 parts)", normal: "Normal (4–8 parts)", detailed: "Detailed (9–15 parts)" }[k]}</option>`).join("")}</select></label></div>
<div class="ast-row"><button type="button" class="ast-btn" id="astPlan" ${st.busy ? "disabled" : ""}>${st.busy ? "Astra is thinking…" : "Plan with Astra"}</button>${plan ? '<button type="button" class="ast-btn ghost sm" id="astClear">Clear plan</button>' : ""}</div>
<p class="${"note " + st.cls}" id="astMsg">${esc(st.msg)}</p></div>
${plan ? `<div class="ast-b" id="astPlanBox"><h3>${esc(plan.title)}</h3>${plan.summary ? `<p class="note" style="margin-top:0">${esc(plan.summary)}</p>` : ""}
<label>Tripo API key (to build the parts)<input id="astTripo" type="password" autocomplete="off" placeholder="tsk_…" value="${esc(tkey)}"></label>
<p class="note">Each part uses Tripo credits from <b>your own</b> Tripo account. Same key as the Generate tab.</p>
<div class="ast-row"><button type="button" class="ast-btn" data-ast="all" ${st.working !== null ? "disabled" : ""}>${st.working !== null ? "Building…" : Object.keys(st.made).length ? "Build the rest and assemble" : "Build everything and assemble"}</button>${Object.keys(st.made).length ? `<button type="button" class="ast-btn ghost sm" data-ast="assemble" ${st.working !== null ? "disabled" : ""}>Put the built parts together</button>` : ""}</div>
<p class="note">One tap builds every part with Tripo (${plan.parts.length} Tripo job${plan.parts.length === 1 ? "" : "s"}; copies are reused), then puts them together in this studio at the planned sizes and positions.</p>
<p class="note" id="astTmsg">${esc(st.tmsg)}</p>
${st.assembled ? `<div class="ast-row"><button type="button" class="ast-btn sm" data-ast="x:stl">Download for 3D printing (STL)</button><button type="button" class="ast-btn sm ghost" data-ast="x:glb">Download GLB</button><button type="button" class="ast-btn sm ghost" data-ast="x:tab">More export options</button></div>` : ""}${parts}
${plan.assembly.length ? `<h3 style="margin-top:12px">Assembly steps</h3><ol class="ast-ol">${plan.assembly.map((s) => `<li>${esc(s)}</li>`).join("")}</ol>` : ""}
${plan.tips.length ? `<h3 style="margin-top:12px">Tips</h3><ul class="ast-ol">${plan.tips.map((s) => `<li>${esc(s)}</li>`).join("")}</ul>` : ""}
<div class="ast-row"><button type="button" class="ast-btn ghost sm" id="astCopyAll">Copy whole plan</button></div>
${plan.usage ? `<p class="note">Used about ${plan.usage.in + plan.usage.out} tokens (≈ $${(((plan.usage.in * 10) + (plan.usage.out * 50)) / 1e6).toFixed(3)} at Astra’s listed price).</p>` : ""}</div>` : ""}`;
    bind(side, a);
  }

  const planText = (p) => `${p.title}\n${p.summary}\n\n` + p.parts.map((x, i) => `${i + 1}. ${x.name} (${x.role}${x.count > 1 ? ", ×" + x.count : ""}, ≈${x.triangles} triangles)\n   ${x.prompt}`).join("\n") + (p.assembly.length ? "\n\nAssembly:\n" + p.assembly.map((s, i) => `${i + 1}. ${s}`).join("\n") : "");
  async function copy(text) { try { await navigator.clipboard.writeText(text); return true; } catch { const t = document.createElement("textarea"); t.value = text; t.style.position = "fixed"; t.style.opacity = "0"; document.body.appendChild(t); t.select(); let ok = false; try { ok = document.execCommand("copy"); } catch { /* no */ } t.remove(); return ok; } }
  const saveForm = () => { const c = cfg(); lsSet(K.key, c.key); lsSet(K.model, c.model === DEFAULT_MODEL ? "" : c.model); lsSet(K.base, c.base === DEFAULT_BASE ? "" : c.base); };

  function bind(side, a) {
    const g = (id) => $(id);
    g("astAdv") && g("astAdv").addEventListener("toggle", (e) => { st.adv = e.target.open; });
    ["astKey", "astModel", "astBase"].forEach((id) => g(id) && g(id).addEventListener("change", saveForm));
    g("astIdea") && g("astIdea").addEventListener("input", (e) => { st.idea = e.target.value; });
    g("astStyle") && g("astStyle").addEventListener("change", (e) => { st.style = e.target.value; });
    g("astSize") && g("astSize").addEventListener("change", (e) => { st.size = e.target.value; });
    g("astTripo") && g("astTripo").addEventListener("change", (e) => lsSet(K.tripo, e.target.value.trim()));
    g("astTest") && g("astTest").addEventListener("click", async () => { try { const c = cfg(); needKey(c); saveForm(); say("Checking your key…"); say(await testKey(c), "ok"); } catch (e) { say(e.message, "err"); } });
    g("astPlan") && g("astPlan").addEventListener("click", async () => {
      try {
        const c = cfg(); needKey(c); st.idea = (g("astIdea").value || "").trim(); if (st.idea.length < 4) throw new Error("Type your idea first — a few words is enough.");
        saveForm(); st.busy = true; st.made = {}; st.assembled = false; say("Astra is planning your build… this usually takes 10–40 seconds."); const btn = g("astPlan"); btn.disabled = true; btn.textContent = "Astra is thinking…";
        st.plan = await askAstra(c, st.idea, st.style, st.size); st.busy = false; say("✓ Plan ready — " + st.plan.parts.length + " part" + (st.plan.parts.length === 1 ? "" : "s") + ".", "ok");
        const s = $("m3Side"); if (s && A()) render(s, A());
      } catch (e) { st.busy = false; say(e.message, "err"); const btn = g("astPlan"); if (btn) { btn.disabled = false; btn.textContent = "Plan with Astra"; } }
    });
    g("astClear") && g("astClear").addEventListener("click", () => { st.plan = null; st.made = {}; st.assembled = false; st.tmsg = ""; say(""); render(side, a); });
    g("astCopyAll") && g("astCopyAll").addEventListener("click", async () => { const ok = await copy(planText(st.plan)); say(ok ? "✓ Plan copied." : "Could not copy — select the text and copy it by hand.", ok ? "ok" : "err"); });
    side.querySelectorAll("[data-ast]").forEach((b) => b.addEventListener("click", () => partAction(b.dataset.ast, +b.dataset.i, a)));
  }
  async function buildAll(a, redraw) {
    const redo = redraw || (() => { const s = $("m3Side"); if (s) render(s, A()); });
    if (st.working !== null || !st.plan) return;
    const total = st.plan.parts.length, todo = st.plan.parts.map((_, i) => i).filter((i) => !st.made[i]);
    try {
      for (let n = 0; n < todo.length; n++) {
        const i = todo[n], p = st.plan.parts[i]; st.working = i; redo();
        const buf = await tripoPart(a, p, (t) => tsay(`Part ${n + 1} of ${todo.length}: ${t}`));
        st.made[i] = { buf, file: p.name.replace(/[^\w\-]+/g, "_").slice(0, 40) + ".glb" };
      }
      st.working = null; redo(); tsay("All parts built. Putting them together…");
      const r = await assemble(a, st.plan, st.made); st.assembled = true; redo();
      tsay(`✓ Done — ${r.parts} parts assembled into one model, open in the studio. Download it below, or tap a part to adjust it.`);
    } catch (e) { st.working = null; redo(); tsay(e.message + ` (${Object.keys(st.made).length} of ${total} parts built so far. Press the button again to continue with the rest.)`); }
  }
  async function partAction(kind, i, a) {
    if (kind.startsWith("x:")) { const P = window.SyokMesh3DPro; if (!P || !P._act) return; if (kind === "x:tab") P._go("export"); else P._act(kind); return; }
    if (kind === "all" || kind === "assemble") { const redraw0 = () => { const s = $("m3Side"); if (s) render(s, A()); }; if (kind === "all") return buildAll(a, redraw0); try { tsay("Putting the parts together…"); const r = await assemble(a, st.plan, st.made); st.assembled = true; tsay("✓ Assembled " + r.parts + " parts" + (r.missing ? " (" + r.missing + " part" + (r.missing === 1 ? "" : "s") + " not built yet, left out)" : "") + ". The finished model is open in the studio."); } catch (e) { tsay(e.message); } return; }
    const p = st.plan && st.plan.parts[i]; if (!p) return;
    const redraw = () => { const s = $("m3Side"); if (s) render(s, A()); };
    if (kind === "copy") { tsay((await copy(p.prompt)) ? "✓ Prompt for “" + p.name + "” copied." : "Could not copy — select the text and copy it by hand."); return; }
    if (kind === "tripobox") { const P = window.SyokMesh3DPro; if (P && P._st) P._st.tripoPrompt = p.prompt.slice(0, 300); if (P && P._go) P._go("generate"); return; }
    if (kind === "dl") { const m = st.made[i]; if (!m) return; const u = URL.createObjectURL(new Blob([m.buf], { type: "model/gltf-binary" })), l = document.createElement("a"); l.href = u; l.download = m.file; document.body.appendChild(l); l.click(); l.remove(); setTimeout(() => URL.revokeObjectURL(u), 4000); return; }
    if (kind === "open") { const m = st.made[i]; if (!m) return; try { await a.openFile(new File([m.buf], m.file, { type: "model/gltf-binary" }), { open: false }); a.S.name = p.name; const P = window.SyokMesh3DPro; if (P && P._go) P._go("edit"); a.setNote("✓ “" + p.name + "” opened. Use Download .glb on the other parts if you want them all.", "ok"); } catch (e) { tsay(e.message); } return; }
    if (kind === "make") {
      if (st.working !== null) return;
      try { st.working = i; redraw(); const buf = await tripoPart(a, p, tsay); st.made[i] = { buf, file: p.name.replace(/[^\w\-]+/g, "_").slice(0, 40) + ".glb" }; tsay("✓ “" + p.name + "” is ready. Open it in the studio or download it."); }
      catch (e) { tsay(e.message); }
      st.working = null; redraw();
    }
  }

  // ------------------------------------------------------------------ hover descriptions for every button in 3D Studio
  const D = window.SyokAstraDesc = {
    // menu items / actions (data-act)
    act: {
      m3Open: "Open a 3D file from your device (GLB, GLTF, OBJ, STL or PLY).", new: "Start a fresh project with a flat base plate to build on.", m3SharedBtn: "See 3D models your team has shared and open one.", share: "Save this model as a new version in the shared Team room.", reset: "Throw away your edits and go back to the file as you first opened it.",
      undo: "Undo your last change (Ctrl+Z).", redo: "Bring back the change you just undid (Ctrl+Y).", history: "Show every edit you made, so you can remove one.", dup: "Make a copy of the selected part.", del: "Delete the selected part.", floor: "Move the model down so it sits flat on the floor.", desel: "Stop selecting a part (Esc).",
      "lib:rounded_box": "Add a box with rounded corners.", "lib:gear": "Add a gear with the number of teeth you choose.", "lib:bolt": "Add a bolt (screw).", "lib:nut": "Add a hexagon nut.", "lib:thread": "Add a threaded rod, like the shaft of a screw. You choose its size and how fine the thread is (very fine threads may be too thin to print).", "lib:text": "Add 3D letters from text you type.", "lib:tube": "Add a pipe or ring.", "lib:star": "Add a star shape.", "tab:library": "Browse every shape you can add.",
      "tool:hole": "Cut a round or square hole into the selected part.", "tool:combine": "Join two parts into one, or cut one part out of another.", "tool:hollow": "Make the selected part hollow to save material when printing.", "tool:round": "Round off the sharp edges and corners of the selected part.", "tool:split": "Cut the selected part in two with a flat plane.", "tool:pattern": "Make several copies of the selected part, in a row or round a circle.", "tool:sculpt": "Push, pull, smooth or inflate the surface like clay.", "tool:measure": "Tap two points in the 3D view to measure the distance in millimetres.", "tab:check": "Check the model for problems that can ruin a 3D print.", "tab:astra": "Ask GPT-6 Astra to plan a build: parts, prompts and assembly steps.",
      words: "Say what you want, pick a free picture, and turn it into a 3D model.", m3PhotosBtn: "Turn a few photos of an object into a 3D model.", "gen:tripo": "Make a textured 3D model from words or a photo with Tripo AI (your own key).", "gen:trellis": "Make a 3D model from one photo with the free TRELLIS AI.", "gen:tencent": "Make a 3D model with Tencent Hunyuan 3D.",
      "x:glb": "Download the model as GLB, best for the web, AR and games.", "x:stl": "Download as STL, the usual file for 3D printers.", "x:3mf": "Download as 3MF, a modern slicer format that keeps colours.", "x:obj": "Download as OBJ, understood by most 3D programs.", "x:ply": "Download as PLY, often used for scans.", "x:embed": "Download a web page that shows your model in 3D that anyone can rotate.", "x:ar": "View the model in your room with augmented reality on a phone.", "x:blender": "Download the model plus a script that opens it in Blender.", "x:shot": "Save a picture (PNG) of the current 3D view.", "x:turn": "Record a short video of the model slowly turning around.", "x:render": "Make a polished picture of the model.",
      "v:wire": "Show or hide the wireframe (the mesh lines).", "v:grid": "Show or hide the floor grid.", "v:spin": "Turn automatic spinning on or off.", "v:cam": "Put the camera back to its starting view.", "v:full": "Fill the whole screen with the 3D view.",
    },
    // element ids
    id: {
      m3Go: "Apply the change you typed in words.", m3pOpen: "Open a 3D file from your device.", m3pTgo: "Send your description (or first photo) to Tripo to build a textured 3D model.", m3pTchk: "Check that your Tripo key works and see your credits.", m3PhotosBtn: "Turn a few photos into a 3D model.", m3pColGo: "Paint the colour you picked on the selected part.",
      m3File: "Hidden file picker used by Open 3D file.", m3Photo: "Choose photos of your object to turn into 3D.", m3Open: "Open a 3D file from your device (GLB, GLTF, OBJ, STL or PLY).", m3SharedBtn: "See 3D models your team has shared and open one.",
      m3pRen: "Give the selected part (or the model) a new name.", m3pSize: "Resize to the exact width, height and depth you typed, in millimetres.", m3pHpick: "Pick the hole position: then tap a spot on the model.", m3pHgo: "Cut the hole into the selected part now.", m3pBgo: "Join or subtract the two parts as chosen above.", m3pHogo: "Hollow out the selected part with the wall thickness you chose.", m3pRgo: "Round off every sharp outside edge of the selected part now.", m3pRr: "How big the rounding is, in millimetres. Bigger means softer edges.", m3pRm: "Choose smooth rounded edges, or edges cut off flat at an angle.", m3pSp1: "Separate pieces that are not connected into their own parts.", m3pSp2: "Cut the selected part in two at the position you chose.", m3pPm: "Choose how the copies are laid out: in a straight row, or spread round a circle.", m3pPa: "Choose the direction of the row, or the line the circle turns around.", m3pPn: "How many there will be in the end, counting the part you picked (2 to 100).", m3pPs: "Distance from the centre of one copy to the centre of the next, in millimetres. Leave it empty and the copies are spaced so they do not touch.", m3pPg: "How far round the circle the copies go, in degrees. 360 is a full ring, 180 is half.", m3pPx: "Left-right position of the circle's centre in mm. Empty = the middle of the model.", m3pPy: "Up-down position of the circle's centre in mm. Empty = the middle of the model.", m3pPz: "Front-back position of the circle's centre in mm. Empty = the middle of the model.", m3pPj: "Tick to join the part and all its copies into one single part.", m3pPgo: "Make the copies of the selected part now.", m3pScGo: "Turn on sculpting, then drag over the model to reshape it.", m3pMeGo: "Turn on measuring, then tap two points on the model.", m3pMeClr: "Remove the measuring points.", m3pAclr: "Remove the animation from the selected part.", m3pPlay: "Pause or play the animation preview.", m3pRestart: "Start the animation again from the beginning.", m3pEmbed: "Download a web page with the animated, clickable model inside.", m3pChk: "Scan the model for holes, thin walls and other 3D-print problems, measure wall thickness in mm and show how the parts meet.",
      m3Cut: "Remove the background from each photo so only the object stays.", m3Hull: "Build a 3D shape from the photos you added (free, works best with 3 or more angles).", m3Gen: "Let the free TRELLIS AI make a 3D model from your first photo.", m3TcGen: "Let Tencent Hunyuan 3D make a model from your first photo.", m3Back: "Go back to the editing screen.", m3Refresh: "Reload the list of models your team shared.",
      astTest: "Check that your OpenAI key works and can use the model name below.", astPlan: "Ask GPT-6 Astra to split your idea into parts with prompts and assembly steps.", astClear: "Remove this plan and start over.", astCopyAll: "Copy the whole plan to your clipboard.",
      astKey: "Your OpenAI API key. It stays in this browser only.", astModel: "The OpenAI model to use. Default: gpt-6-astra.", astBase: "The API address. Default is OpenAI. Must start with https://.", astIdea: "Describe what you want to build, in your own words.", astStyle: "Choose the look of the parts.", astSize: "Choose how many parts Astra should plan.", astTripo: "Your Tripo API key, used to build each part. It stays in this browser only.",
    },
    // data-ast
    ast: { all: "Build every part with Tripo, then put them all together in this studio at the planned sizes and positions.", assemble: "Put the parts you have already built together into one model now.", "x:stl": "Download the assembled model as an STL file for 3D printing.", "x:glb": "Download the assembled model as a GLB file (web, AR, games).", "x:tab": "Open all export options: 3MF, OBJ, PLY, web page, AR, Blender.", make: "Build this part as a textured 3D model with Tripo, using your Tripo credits.", copy: "Copy this part's prompt to paste anywhere.", tripobox: "Put this prompt into the Tripo box on the Generate tab.", open: "Open this finished part in the studio to edit it.", dl: "Download this finished part as a GLB file." },
    // data-tab (left rail)
    tab: { edit: "Edit parts, type changes in words, set exact sizes and see your history.", look: "Change colours and materials.", tools: "Holes, combine, hollow, round edges, split, repeat copies, sculpt and measure.", library: "Add ready-made shapes such as gears, bolts and text.", animate: "Make parts move, spin or react to clicks.", check: "Find problems before you 3D print.", astra: "Ask GPT-6 Astra to plan a build.", generate: "Make 3D models from photos or AI.", team: "Share models with your team and open their versions.", export: "Download files, view in AR and make pictures." },
    // by visible text / label when nothing above matches
    // the size fields of one library shape (data-lib kind → field name), where the plain field name is not clear enough
    lib: { thread: { radius: "Outside radius of the rod in mm (half its full width).", pitch: "Distance from one ridge of the thread to the next, in mm. Bigger = a coarser, stronger thread. Under about 1.5 mm the ridges may be too thin to print.", length: "How long the rod is, in mm.", depth: "How deep the groove of the thread is, in mm. Empty = 0.4 × the pitch. Must be smaller than the radius. Deeper grooves make thinner ridges." } },
    text: [
      [/^🕳|hole \/ cut$/i, () => "Open the hole and cut tool."], [/repeat copies$/i, () => "Open the tool that makes copies of a part in a row or round a circle."], [/screw thread$/i, () => "Add a threaded rod, like the shaft of a screw."], [/^➕ combine|combine parts$/i, () => "Open the tool that joins two parts."], [/hollow out$/i, () => "Open the tool that hollows a part."], [/round edges$/i, () => "Open the tool that rounds off sharp edges."], [/^✂️ split$/i, () => "Open the tool that cuts a part in two."], [/^🖌 sculpt$/i, () => "Open the sculpting tool."], [/^📏 measure$/i, () => "Open the measuring tool."], [/^advanced/i, () => "Show extra settings: the model name and API address."],
      [/^[^\p{L}]*(rounded box|box)$/iu, () => "Add a box to your model."], [/^[^\p{L}]*gear$/iu, () => "Add a gear to your model."], [/^[^\p{L}]*nut$/iu, () => "Add a hexagon nut."], [/^[^\p{L}]*bolt$/iu, () => "Add a bolt (screw)."], [/pipe \/ ring$/i, () => "Add a pipe or ring."], [/donut$/i, () => "Add a donut (torus) shape."], [/pyramid$/i, () => "Add a pyramid."], [/star$/i, () => "Add a star."], [/stairs$/i, () => "Add a staircase."], [/3d text$/i, () => "Add 3D letters from text you type."], [/cylinder$/i, () => "Add a cylinder."], [/ball$/i, () => "Add a ball (sphere)."], [/cone$/i, () => "Add a cone."],
      [/^(file|edit|add|tools|generate|export|view)\b/i, (m) => ({ file: "File menu: open, start, share and reset.", edit: "Edit menu: undo, redo, duplicate and delete.", add: "Add menu: put new shapes into the model.", tools: "Tools menu: holes, combine, hollow, round edges, split, repeat copies, sculpt, measure.", generate: "Generate menu: make 3D with AI, Astra or photos.", export: "Export menu: download files and share.", view: "View menu: wireframe, grid, spin, camera." }[m[1].toLowerCase()])],
      [/apply colou?r/i, () => "Paint the colour you picked on the selected part."], [/^close|^×|^✕|^x$/i, () => "Close this."], [/^cancel/i, () => "Cancel and go back without changing anything."],
      [/^(ok|done|apply|use|save)\b/i, () => "Confirm and apply what you just set."], [/^remove step|remove$/i, () => "Remove this step from your edit history."],
    ],
  };
  const labelOf = (el) => (el.getAttribute("aria-label") || el.textContent || el.getAttribute("title") || el.getAttribute("placeholder") || el.value || "").replace(/\s+/g, " ").trim();
  /** The description for an element: curated first, then smart patterns, then a sentence built from its label. */
  function describe(el) {
    const own = el.getAttribute("data-desc"); if (own) return own;
    const ds = el.dataset || {};
    if (ds.ast && D.ast[ds.ast]) return D.ast[ds.ast];
    if (ds.act && D.act[ds.act]) return D.act[ds.act];
    if (el.id && D.id[el.id]) return D.id[el.id];
    if (el.id && el.id.startsWith("m3pL_")) { const P = window.SyokMesh3DPro, k = P && P._st && P._st.lib, f = el.id.slice(5); if (D.lib[k] && D.lib[k][f]) return D.lib[k][f]; }
    if (ds.tab && D.tab[ds.tab] && el.classList.contains("m3p-rb")) return D.tab[ds.tab];
    if (ds.preset) return `Make the ${ds.preset === "all" ? "" : "selected part (or the whole model if none is selected) "}look like ${ds.preset}.`.replace("  ", " ");
    if (ds.rm !== undefined) return "Remove this step from your edit history.";
    if (ds.part !== undefined) return "Select this part so you can edit it.";
    if (ds.flag !== undefined) return "Select this part in the 3D view so you can find it.";
    const label = labelOf(el);
    for (const [re, fn] of D.text) { const m = label.match(re); if (m) { const out = fn(m); if (out) return out; } }
    const tag = el.tagName;
    const clean = label.replace(/^[^\p{L}\p{N}]+/u, "").replace(/[…\.]+$/, "").trim();
    if (!clean) return tag === "SELECT" ? "Choose an option." : "Button.";
    if (tag === "SELECT") return `Choose: ${clean}.`;
    if (tag === "INPUT" || tag === "TEXTAREA") return `${clean}.`;
    if (el.getAttribute("title") && el.getAttribute("title").length > clean.length + 6) return el.getAttribute("title");
    return `Click to: ${clean.charAt(0).toLowerCase()}${clean.slice(1)}.`;
  }
  const TIPPABLE = "button,summary,[role=button],[role=menuitem],select,input[type=range],input[type=color],input[type=checkbox],input[type=file],input[type=number],label.btn,.m3p-part,.m3p-tile";
  function scan(root) {
    const r = root || $("sheet-mesh"); if (!r) return 0; let n = 0;
    r.querySelectorAll(TIPPABLE).forEach((el) => {
      if (el.getAttribute("data-hint") && el.dataset.hintFor === labelOf(el)) return;
      const t = describe(el); if (!t) return;
      if (!el.getAttribute("aria-label") && !el.textContent.trim() && el.getAttribute("title")) el.setAttribute("aria-label", el.getAttribute("title"));
      el.setAttribute("data-hint", t); el.dataset.hintFor = labelOf(el); el.removeAttribute("title"); if (el.classList.contains("m3p-rb")) el.setAttribute("data-tip", t); n++;
    });
    return n;
  }
  let tip = null, tipT = 0, tipFor = null;
  const tipEl = () => tip || (tip = (() => { const d = document.createElement("div"); d.id = "m3Tip"; d.setAttribute("role", "tooltip"); document.body.appendChild(d); return d; })());
  function showTip(el) {
    if (el.classList.contains("m3p-rb")) return; // the rail already draws its own side label
    if (el.matches('.m3p-mb[aria-expanded="true"]')) return; // its menu is open: the bubble would sit on top of the menu's first item
    const t = el.getAttribute("data-hint"); if (!t) return; css(); const d = tipEl(); d.textContent = t; d.classList.add("on"); tipFor = el;
    const r = el.getBoundingClientRect(), w = d.offsetWidth, h = d.offsetHeight;
    let x = Math.min(Math.max(8, r.left + r.width / 2 - w / 2), innerWidth - w - 8), y = r.bottom + 8; if (y + h > innerHeight - 8) y = Math.max(8, r.top - h - 8);
    d.style.left = x + "px"; d.style.top = y + "px";
  }
  const hideTip = () => { clearTimeout(tipT); tipFor = null; if (tip) tip.classList.remove("on"); };
  function wireHover() {
    if (window.__astraHover) return; window.__astraHover = true; css();
    const within = (e) => { const t = e.target && e.target.closest ? e.target.closest("#sheet-mesh " + TIPPABLE.split(",").join(",#sheet-mesh ")) : null; return t; };
    document.addEventListener("mouseover", (e) => { const el = within(e); if (!el) return; if (!el.getAttribute("data-hint")) scan(); clearTimeout(tipT); tipT = setTimeout(() => showTip(el), 120); });
    document.addEventListener("mouseout", (e) => { if (within(e)) hideTip(); });
    document.addEventListener("focusin", (e) => { const el = within(e); if (el) { if (!el.getAttribute("data-hint")) scan(); showTip(el); } });
    document.addEventListener("focusout", hideTip); document.addEventListener("mousedown", hideTip, true); document.addEventListener("scroll", hideTip, true); document.addEventListener("keydown", (e) => { if (e.key === "Escape") hideTip(); }, true);
    let pending = 0; const mo = new MutationObserver((muts) => { if (!muts.some((m) => { const n = m.target; return n && n.closest && n.closest("#sheet-mesh"); })) return; if (pending) return; pending = requestAnimationFrame(() => { pending = 0; scan(); }); });
    mo.observe(document.documentElement, { childList: true, subtree: true });
    scan();
  }

  window.SyokAstra = { hideTip, layout, placeInstance, assemble, buildAll, render, describe, scan, parseJson, sanitizePlan, buildMessages, askAstra, testKey, prettyErr, planText, _st: st, K, DEFAULT_MODEL, DEFAULT_BASE };
  wireHover();
})();
