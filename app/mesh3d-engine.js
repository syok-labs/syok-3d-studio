/*
 * Syok AI — 🧊 3D Studio: the panel for the Syok 3D engine (folder engine/ of this repository, based on Microsoft TRELLIS.2).
 * The engine runs in the person's OWN Modal account. This file only talks to /v1/mesh/own/ on their own Syok address, which
 * passes a short list of calls on to it; no key is read, kept or sent here.
 *
 * Money: health, setup and looking at a job never start a graphics card. "Make" and "Finish this try" do, so each of them
 * first shows the most it can cost (the engine's own number) and only the second press starts it. A press is never repeated
 * by itself. The job number is remembered, so a reload finds the model that was paid for.
 */
(function (root) {
  "use strict";
  const KEY = "syok.own3dJob", DAY = 24 * 3600e3, JOB = /^[0-9a-f]{16,64}$/, VIEWS = ["front", "left", "back", "right"], POLL = 4000;
  const NAME = "Syok 3D engine", GUIDE = "https://github.com/syok-labs/syok-3d-studio/blob/main/engine/README.md";
  const usd = (n) => "US$" + (Math.ceil(Number(n) * 100 - 1e-6) / 100).toFixed(2) /* money is rounded up, never down */, num = (v, d) => (Number.isFinite(Number(v)) && v !== null && v !== "" ? Number(v) : d);
  const esc = (s) => String(s == null ? "" : s).replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]);
  /** Remix: the one sentence that says what to change ("" = nothing). */
  const sentence = (v) => String(v == null ? "" : v).replace(/[^\p{L}\p{M}\p{N}\p{P}\p{S}]+/gu, " ") /* what the engine accepts: no control or invisible characters */.replace(/\s+/g, " ").trim().slice(0, 300);
  /** What the engine is told. Everything is a plain choice from its own list; anything else falls back to the default. */
  function options(o) {
    const pick = (v, list, d) => (list.includes(String(v)) ? String(v) : d), int = (v, lo, hi, d) => String(Math.min(hi, Math.max(lo, Math.round(num(v, d)))));
    const detail = pick(o.detail, ["fast", "standard", "high"], "standard");
    return { tries: int(o.tries, 1, 8, 4), detail, triangles: int(o.triangles, 1000, 700000, 200000), texture: pick(o.texture, ["1024", "2048", "4096"], "2048"), height_mm: String(Math.min(5000, Math.max(1, num(o.height_mm, 100)))), watertight: o.watertight && detail !== "fast" ? "yes" : "no", check: o.check === false ? "off" : "full", ...(sentence(o.change) ? { change: sentence(o.change) } : {}) };
  }
  /** What the engine's vision AI saw in the photo, as one sentence ("" = it did not look). */
  function sawText(ins) {
    const f = ins && ins.facts; if (!f || !f.name || !Array.isArray(f.parts)) return "";
    return "In your photo it saw: " + f.name + (f.parts.length ? " with " + f.parts.map((p) => num(p.count, 1) + " × " + p.name).join(", ") : "") + (Array.isArray(f.glows) && f.glows.length ? ". Glowing: " + f.glows.join(", ") : "") + ".";
  }
  /** Its verdict on one try -> {mark, text}, or null when it did not look at that try. */
  function verdict(ins, n) {
    const v = ins && ins.tries && ins.tries[String(n)]; if (!v) return null; const why = (x) => (Array.isArray(x) ? x.join("; ") : "");
    return !v.ok ? { mark: "✗", text: "Rejected: " + (why(v.problems) || "it does not fit the photo") } : why(v.doubts) ? { mark: "?", text: "Unsure: " + why(v.doubts) } : { mark: "✓", text: v.counts && !Object.keys(v.counts).length ? "Nothing to count in this photo" : "Parts checked" };
  }
  const pure = { options, usd, JOB, sawText, verdict };
  if (typeof module !== "undefined" && module.exports) module.exports = pure;
  if (typeof document === "undefined") return;

  const st = { say: "", bad: false, busy: "", health: null, ask: null, job: null, status: null, pics: {}, opt: { tries: 4, detail: "standard", triangles: 200000, texture: "2048", watertight: false, check: true, change: "" }, sheet: false, a: null, side: null, ticket: 0, auto: false };
  const $ = (id) => document.getElementById(id);
  const store = { get() { try { const j = JSON.parse(localStorage.getItem(KEY) || "null"); return j && JOB.test(j.id) && Date.now() - j.at < DAY ? j.id : null; } catch { return null; } }, snap(id) { try { const j = JSON.parse(localStorage.getItem(KEY) || "null"); return j && j.id === id ? j.snap || null : null; } catch { return null; } }, set(id, snap) { try { if (id) localStorage.setItem(KEY, JSON.stringify({ id, at: Date.now(), snap })); else localStorage.removeItem(KEY); } catch { /* the job is then only remembered until a reload */ } } };
  const fail = (text, code) => Object.assign(new Error(text), { code });
  async function call(path, init) {
    const App = st.a.App, base = App.workerUrl && App.workerUrl(); if (!base) throw fail("Sign in to Syok AI first. The engine is reached through your own account.", "signed_out");
    let r; try { r = await fetch(base + "/v1/mesh/own/" + path, Object.assign({}, init, { headers: Object.assign({}, App.authHeader ? await App.authHeader() : {}, (init && init.headers) || {}) })); } catch { throw fail("No answer. Check your connection.", "network"); }
    if (r.ok) return r;
    const j = await r.json().catch(() => ({})), code = typeof j.error === "string" ? j.error : ""; if (r.status === 404 && code !== "engine") throw fail("Your Syok account address is still updating (about 4 minutes after a new version). Try again shortly.", "old");
    if (r.status === 401) throw fail("Your sign-in ran out. Sign in again.", "signed_out"); throw fail(String(j.message || "The engine did not answer (" + r.status + ").").slice(0, 400), code || String(r.status));
  }
  const json = async (path, init) => (await call(path, init)).json();
  const say = (text, bad) => { st.say = text; st.bad = !!bad; paint(); };
  /** Runs one step at a time; an error becomes a sentence in the panel. */
  async function step(name, fn) { if (st.busy) return; st.busy = name; st.bad = false; paint(); try { await fn(); } catch (e) { st.say = e.message; st.bad = true; } finally { st.busy = ""; paint(); } }

  async function check() {
    st.health = null; st.say = "Looking for your engine… The first answer can take a minute."; paint(); const h = await json("health"); st.health = h; const m = (h.models && h.models.photo) || "missing";
    st.say = m === "ready" ? "✓ Your engine is ready." : m === "downloading" ? "The model files are still being copied to your Modal account. Check again in a few minutes." : "Your engine is there, but its model files are not yet.";
  }
  const eyes = () => (st.health && st.health.models && st.health.models.understand) || "missing";
  const setupEyes = () => step("setup", async () => { await json("setup?set=understand", { method: "POST" }); st.say = "Copying the checker’s files (about 41 GB) to your Modal account. No graphics card is used. Check again in about 20 minutes."; if (st.health && st.health.models) st.health.models.understand = "downloading"; });
  const setup = () => step("setup", async () => { await json("setup?set=photo", { method: "POST" }); st.say = "Copying the model files (about 14 GB) to your Modal account. No graphics card is used. Check again in about 10 minutes."; if (st.health && st.health.models) st.health.models.photo = "downloading"; });
  const most = () => num(st.health && st.health.limits && st.health.limits.usd_per_run_at_most, null);
  const pictures = () => { const p = (st.a && st.a.S.photos) || {}, all = VIEWS.filter((v) => p[v]), one = p.front ? "front" : Object.keys(p)[0]; return { p, all, one, canSheet: !!p.front && all.length > 1 }; };

  /** First press: is everything there, and what is the most it can cost? Nothing is started. */
  const askMake = () => step("check", async () => {
    const { one } = pictures(); if (!one) throw new Error("Add a photo above first."); await check(); const change = sentence(st.opt.change), sheet = !change && st.sheet && pictures().canSheet, kind = sheet ? "sheet" : "photo";
    if (!st.health.models || st.health.models[kind] !== "ready") { if (sheet && st.health.models && st.health.models.photo === "ready") st.say = "The model files for several views are not on your Modal account. Untick “Use all views”, or see the guide."; return; }
    if (change && !num(st.health.limits && st.health.limits.change, 0)) throw new Error("Your engine is an older version that cannot change a model in words yet. Deploy the newest version of it, or empty the change box."); // an old engine would ignore the sentence, and the run would still be paid
    if (change && eyes() !== "ready") throw new Error(eyes() === "downloading" ? "The checker’s and drawing files are still being copied. Try again in a few minutes." : "Changing a model in words needs the checker’s and drawing files. Press “Copy the checker’s files” first, or empty the change box.");
    if (most() === null) throw new Error("Your engine did not say what a run can cost, so nothing was started. Deploy the newest version of it."); st.ask = { what: "make" };
  });
  /** Remix of the model that is open: a clean picture of it, from its left front, takes the place of the photo. Nothing leaves the page. */
  async function snap() {
    const a = st.a, V = a.V, t = await a.three(); if (!V || !V.renderer || !V.group || !V.meshes.length) throw new Error("Open a model first."); if (!V.group.visible) throw new Error("Leave the pose or motion screen first, then press again.");
    if (a.S.selected) { a.S.selected = null; a.rebuildScene(a.S.hist.model, false); } // the blue glow of a selected part must not be in the picture
    const N = 1024, box = new t.Box3().setFromObject(V.group), mid = box.getCenter(new t.Vector3()), r = Math.max(1e-6, box.getSize(new t.Vector3()).length() / 2), cam = new t.PerspectiveCamera(30, 1, r / 100, r * 100), far = (r / Math.sin(Math.PI / 12)) * 1.02, az = (35 * Math.PI) / 180, el = (12 * Math.PI) / 180;
    cam.position.set(mid.x + far * Math.sin(az) * Math.cos(el), mid.y + far * Math.sin(el), mid.z + far * Math.cos(az) * Math.cos(el)); cam.lookAt(mid); cam.updateMatrixWorld();
    const R = V.renderer, size = R.getSize(new t.Vector2()), ratio = R.getPixelRatio(), clear = R.getClearColor(new t.Color()), alpha = R.getClearAlpha(), back = V.scene.background, hidden = [];
    const c = document.createElement("canvas"); c.width = c.height = N;
    try {
      for (const o of V.scene.children) if (o.visible && o !== V.group && !o.isLight) { o.visible = false; hidden.push(o); }
      V.scene.background = null; R.setPixelRatio(1); R.setSize(N, N, false); R.setClearColor(0, 0); R.render(V.scene, cam); c.getContext("2d").drawImage(R.domElement, 0, 0);
    } finally { for (const o of hidden) o.visible = true; V.scene.background = back; R.setClearColor(clear, alpha); R.setPixelRatio(ratio); R.setSize(size.x, size.y, false); }
    a.S.photos = { front: { canvas: c, url: c.toDataURL("image/png"), cut: true, snap: (root.SyokMesh3DShare && root.SyokMesh3DShare.info(a.S)) || { origin: a.S.origin || null } } }; a.S.extra = {}; st.say = "✓ The model on screen is now the picture. Say what to change, then press Make."; a.render();
  }
  const askRefine = (n) => step("check", async () => { if (most() === null) await check(); if (most() === null) throw new Error("Your engine did not say what a run can cost, so nothing was started."); st.ask = { what: "refine", n }; });
  /** Second press: the paid run. */
  const go = () => { const q = st.ask; st.ask = null; if (!q) return; return step("start", async () => {
    if (q.what === "refine") { st.say = "Starting…"; paint(); await json("jobs/" + st.job + "/refine", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ try: q.n }) }); st.want = q.n; st.auto = true; watch(st.job); return; }
    const { p, all, one, canSheet } = pictures(); if (!one) throw new Error("Add a photo above first."); const fd = new FormData(), blob = (v) => new Promise((ok, no) => p[v].canvas.toBlob((b) => (b ? ok(b) : no(new Error("The picture could not be read."))), "image/png"));
    if (st.sheet && canSheet && !sentence(st.opt.change)) for (const v of all) fd.append(v, await blob(v), v + ".png"); else fd.append("photo", await blob(one), "photo.png");
    for (const [k, v] of Object.entries(options(Object.assign({}, st.opt, { height_mm: st.a.S.hmm || 100 })))) fd.append(k, v);
    st.say = "Sending your picture…"; paint(); let j; try { j = await json("jobs", { method: "POST", body: fd }); } catch (e) { if (e.code === "network" || e.code === "unreachable") throw new Error("No answer after sending. The run may or may not have started. Look at your Modal page before you press again, so you do not pay twice."); throw e; }
    if (!JOB.test(j.job || "")) throw new Error("The engine did not give a job number."); store.set(j.job, (p[one] && p[one].snap) || null); /* made from a picture of the model on screen: its credit, and any limit on sharing it, goes to the result */ st.want = null; st.auto = true; watch(j.job);
  }); };

  /** Follows a job. The finished model opens by itself only when this page started the run and still shows the photo screen; otherwise it waits behind Open. */
  async function watch(id) {
    const my = ++st.ticket; if (st.job !== id) { drop(); st.job = id; } let misses = 0;
    for (;;) {
      let s = null; try { s = await json("jobs/" + id); misses = 0; } catch (e) { if (my !== st.ticket) return; if (/^(404|engine|not_connected|signed_out)$/.test(e.code) && e.code !== "network") { if (/no such|not found|expired|deleted/i.test(e.message)) { store.set(null); st.job = null; st.status = null; } say(e.message, true); return; } if (++misses > 15) { say("Your engine has not answered for a while. Your job is remembered: press “Look again”.", true); return; } }
      if (my !== st.ticket) return;
      if (s) {
        st.status = s; for (const t of s.tries || []) if (!st.pics[t.try]) { st.pics[t.try] = "…"; call("jobs/" + id + "/preview/" + t.try + ".png").then((r) => r.blob()).then((b) => { if (st.job === id) { st.pics[t.try] = URL.createObjectURL(b); paint(); } }).catch(() => { delete st.pics[t.try]; }); }
        if (s.state === "done") { const n = st.want != null && s.tries.some((t) => t.try === st.want && t.model) ? st.want : s.best; st.want = null; say("✓ Done. It used " + Math.round(num(s.seconds, 0)) + " seconds, about " + usd(num(s.usd_estimate, 0)) + "."); const auto = st.auto; st.auto = false; if (auto && st.a.S.view === "photos") await open(n); return; }
        if (s.state === "error") { say((s.error || "The run stopped.") + (num(s.usd_estimate, 0) > 0 ? " It used about " + usd(s.usd_estimate) + "." : ""), true); return; }
        say((s.step || "Working") + "… " + Math.round(num(s.progress, 0) * 100) + "% · about " + usd(num(s.usd_estimate, 0)) + " so far");
      }
      await new Promise((r) => setTimeout(r, POLL)); if (my !== st.ticket) return;
    }
  }
  const drop = () => { for (const u of Object.values(st.pics)) if (/^blob:/.test(u)) URL.revokeObjectURL(u); st.pics = {}; st.status = null; };
  async function open(n) {
    const a = st.a, id = st.job; try { const buf = await (await call("jobs/" + id + "/model.glb?try=" + n)).arrayBuffer(); if (st.job !== id) return; await a.openFile(new File([buf], "syok-3d.glb", { type: "model/gltf-binary" }), { open: false, snap: store.snap(id) }); a.S.name = "Syok 3D model"; a.S.view = "edit"; const P = root.SyokMesh3DPro; if (P && P._st) P._st.tab = "edit"; a.render(); a.setNote("✓ Your model is ready, made by your own Syok 3D engine. The back of the object is a guess when there was only one photo.", "ok"); } catch (e) { say("The model could not be opened: " + e.message, true); }
  }
  const forget = () => step("delete", async () => { const id = st.job; st.ticket++; st.ask = null; await json("jobs/" + id, { method: "DELETE" }); store.set(null); drop(); st.job = null; st.say = "Deleted from your Modal account."; });

  const css = `.m3en{font-size:12.5px}.m3en .m3-row{margin-top:6px}.m3en label{font-size:12.5px;margin:0;display:inline-flex;gap:5px;align-items:center}.m3en select,.m3en input[type=number]{font-size:12.5px;padding:3px 6px}.m3en a{color:#c4b5fd}.m3en .err{color:#fda4af}.m3en .ask{border:1px solid #7C3AED;border-radius:10px;padding:8px;margin-top:8px}.m3en .tries{display:grid;grid-template-columns:repeat(auto-fill,minmax(104px,1fr));gap:8px;margin-top:8px}.m3en .try{border:1px solid #2a2350;border-radius:10px;padding:6px;text-align:center}.m3en .try.best{border-color:#34d399}.m3en .try img{width:100%;aspect-ratio:1;object-fit:contain;display:block;border-radius:6px;background:#14102a}.m3en progress{width:100%;height:8px;accent-color:#7C3AED}`;
  function paint() {
    const box = $("m3enBox"); if (!box || !st.a) return; const pics = pictures(), h = st.health, photo = h && h.models && h.models.photo, s = st.status, live = !!s && (s.state === "queued" || s.state === "running"), o = st.opt, dis = (x) => (x ? " disabled" : ""), sel = (id, v, list) => `<select id="${id}">${list.map(([k, t]) => `<option value="${k}"${String(v) === String(k) ? " selected" : ""}>${t}</option>`).join("")}</select>`;
    box.innerHTML = `<h3>🧊 ${NAME} (based on Microsoft TRELLIS.2)</h3><p class="note" style="margin:0 0 6px">Our own open engine. It makes several tries from your photo, compares each with the photo and finishes the best one, with colour, shine and bump. A vision AI first notes what your photo shows (for example 4 legs, 1 tail) and rejects tries with too many of something. It runs in <b>your own</b> Modal account, and you pay Modal for the seconds it works. <a href="${GUIDE}" target="_blank" rel="noopener">How to set it up</a></p><p class="note" style="margin:0 0 6px">Built with DINOv3. Not for military or weapon-related uses: the licence of a model it depends on forbids them.</p>`
      + `<div class="m3-row"><label>Tries ${sel("m3enTries", o.tries, [[1, "1"], [2, "2"], [4, "4"], [6, "6"], [8, "8"]])}</label><label>Detail ${sel("m3enDetail", o.detail, [["fast", "Fast"], ["standard", "Standard"], ["high", "High (slower)"]])}</label><label>Triangles ${sel("m3enTri", o.triangles, [[20000, "20,000 (games)"], [100000, "100,000"], [200000, "200,000"], [500000, "500,000"]])}</label></div>`
      + `<div class="m3-row">${pics.canSheet ? `<label><input type="checkbox" id="m3enSheet"${st.sheet ? " checked" : ""}> Use all views (${pics.all.length})</label>` : ""}<label><input type="checkbox" id="m3enSolid"${o.watertight ? " checked" : ""}${dis(o.detail === "fast")}> Closed shape for 3D printing</label><label><input type="checkbox" id="m3enEyes"${o.check ? " checked" : ""}> Check the parts with a vision AI</label><span class="note">Height: ${esc(st.a.S.hmm || 100)} mm (set it above)</span></div>`
      + `<div class="m3-row"><input type="text" id="m3enChange" maxlength="300" style="flex:1 1 240px;min-width:0;font-size:12.5px;padding:4px 8px" placeholder="Remix (optional): say what to change, e.g. make it a blue robot wolf" aria-label="Remix: say what to change" value="${esc(o.change)}">${st.a.S.hist && !live ? `<button class="btn secondary small" type="button" id="m3enSnap"${dis(st.busy)}>Use the model on screen</button>` : ""}</div>`
      + `<div class="m3-row"><button class="btn small" type="button" id="m3enMake"${dis(st.busy || live || !pics.one)}>${st.busy ? "One moment…" : "Make 3D with our engine"}</button><button class="btn secondary small" type="button" id="m3enCheck"${dis(st.busy || live)}>Check my engine</button>${photo === "missing" ? `<button class="btn secondary small" type="button" id="m3enSetup"${dis(st.busy)}>Copy the model files (no graphics card)</button>` : ""}${photo === "ready" && o.check && eyes() === "missing" ? `<button class="btn secondary small" type="button" id="m3enSetupEyes"${dis(st.busy)}>Copy the checker’s files (no graphics card)</button>` : ""}</div>`
      + (st.ask ? `<div class="ask" role="alertdialog" aria-label="Start a paid run?"><b>${st.ask.what === "make" ? "Start this run?" : "Finish try " + (st.ask.n + 1) + "?"}</b><p class="note" style="margin:4px 0">Modal charges your own Modal account. The engine stops itself, so one run costs <b>at most ${usd(most())}</b>. Most should cost much less.${st.ask.what === "make" && o.check && !(st.sheet && pics.canSheet) && eyes() !== "ready" ? " The checker’s files are " + (eyes() === "downloading" ? "still being copied" : "not on your Modal account yet") + ", so this run would go <b>without</b> the parts check." : ""}</p><div class="m3-row"><button class="btn small" type="button" id="m3enGo">Start, at most ${usd(most())}</button><button class="btn secondary small" type="button" id="m3enNo">Cancel</button></div></div>` : "")
      + `<p class="note${st.bad ? " err" : ""}" id="m3enMsg" role="status" style="margin-top:6px">${esc(st.say)}</p>` + (live ? `<progress max="1" value="${num(s.progress, 0)}" aria-label="Progress"></progress>` : "") + (s && s.warnings && s.warnings.length ? `<p class="note">${s.warnings.map(esc).join("<br>")}</p>` : "") + (s && sawText(s.inspector) ? `<p class="note" id="m3enSaw">👁 ${esc(sawText(s.inspector))}</p>` : "")
      + (s && s.tries && s.tries.length ? `<div class="tries">${s.tries.map((t) => { const u = st.pics[t.try], n = Number(t.try) + 1, v = verdict(s.inspector, t.try); return `<div class="try${t.try === s.best ? " best" : ""}">${/^blob:/.test(u || "") ? `<img src="${u}" alt="Try ${n}">` : ""}<div>Try ${n}${t.try === s.best ? " ✓ best" : ""}</div>${v ? `<div class="note${v.mark === "✗" ? " err" : ""}">${v.mark} ${esc(v.text)}</div>` : ""}${live ? "" : t.model ? `<button class="btn secondary small" type="button" data-open="${Number(t.try)}">Open</button>` : `<button class="btn secondary small" type="button" data-refine="${Number(t.try)}"${dis(st.busy)}>Finish this one…</button>`}</div>`; }).join("")}</div>` : "")
      + (st.job ? `<div class="m3-row">${live && !st.bad ? "" : `<button class="btn secondary small" type="button" id="m3enAgain"${dis(st.busy)}>Look again</button>`}<button class="btn secondary small" type="button" id="m3enDel"${dis(st.busy)}>${live ? "Stop and delete" : "Delete from Modal"}</button><span class="note">Modal keeps it for 24 hours.</span></div>` : "");
    const on = (id, f, ev) => { const e = $(id); if (e) e.addEventListener(ev || "click", f); };
    on("m3enChange", (e) => { o.change = e.target.value; if (st.ask) { st.ask = null; const q = box.querySelector(".ask"); if (q) q.remove(); } }, "input"); on("m3enSnap", () => step("snap", snap)); on("m3enTries", (e) => { o.tries = Number(e.target.value); }, "change"); on("m3enDetail", (e) => { o.detail = e.target.value; if (o.detail === "fast") o.watertight = false; paint(); }, "change"); on("m3enTri", (e) => { o.triangles = Number(e.target.value); }, "change"); on("m3enSheet", (e) => { st.sheet = e.target.checked; }, "change"); on("m3enEyes", (e) => { o.check = e.target.checked; paint(); }, "change"); on("m3enSetupEyes", setupEyes); on("m3enSolid", (e) => { o.watertight = e.target.checked; }, "change");
    const ask = box.querySelector(".ask"); if (ask && ask.scrollIntoView) ask.scrollIntoView({ block: "nearest" }); on("m3enMake", askMake); on("m3enCheck", () => step("check", check)); on("m3enSetup", setup); on("m3enGo", go); on("m3enNo", () => { st.ask = null; paint(); }); on("m3enAgain", () => watch(st.job)); on("m3enDel", forget);
    for (const b of box.querySelectorAll("[data-open]")) b.addEventListener("click", () => open(Number(b.dataset.open))); for (const b of box.querySelectorAll("[data-refine]")) b.addEventListener("click", () => askRefine(Number(b.dataset.refine)));
  }
  root.SyokMesh3DEngine = Object.assign({}, pure, {
    /** Called each time the photo screen is drawn. Looks nothing up unless a job from before is waiting. */
    panel(side, a) {
      st.a = a; if (!$("m3en-style")) { const s = document.createElement("style"); s.id = "m3en-style"; s.textContent = css; document.head.appendChild(s); }
      const box = document.createElement("div"); box.className = "box m3en"; box.id = "m3enBox"; const other = $("m3Gen") && $("m3Gen").closest(".box"); if (other && side.contains(other)) other.before(box); else side.appendChild(box); if (!st.job && !st.busy) { const id = store.get(); if (id && a.App.workerUrl && a.App.workerUrl()) { st.job = id; st.say = "Your last model from this engine is still there."; } } paint();
    },
    _st: st,
  });
})(typeof window !== "undefined" ? window : globalThis);
