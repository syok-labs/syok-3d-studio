// 🧊 3D Studio — the panel for our own engine (app/mesh3d-engine.js) against a stand-in engine that answers like engine/api.py behind /v1/mesh/own/.
// What must hold: nothing paid starts without the second press that shows the price; one press = one run; a paid model is found again after a reload.
// Run: node test/feature-engine.test.cjs   (Playwright and three@0.186.1 for the page part)
const assert = require("assert"), fs = require("fs"), path = require("path"), http = require("http");
const root = process.env.M3_ROOT ? path.resolve(process.env.M3_ROOT) : path.join(__dirname, ".."), APP = path.join(root, "app"), E = require(path.join(APP, "mesh3d-engine.js"));
let pass = 0; const failed = []; const t = async (name, fn) => { try { const x = await fn(); pass++; console.log(" ✓ " + name + (x ? " (" + x + ")" : "")); } catch (e) { failed.push(name); console.log(" ✗ " + name + "\n    " + (e && e.stack || e)); } };
const done = () => { console.log(failed.length ? `feature-engine: ${pass} passed, ${failed.length} FAILED` : `feature-engine: all ${pass} checks passed`); process.exit(failed.length ? 1 : 0); };
const ID = "0123456789abcdef0123456789abcdef", PNG = Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNkYPhfDwAChwGA60e6kgAAAABJRU5ErkJggg==", "base64");
const W = { calls: [], models: "ready", cost: 0.57, polls: 0, state: "done", models_done: { 1: 1 }, broken: false, form: "" }, paid = () => W.calls.filter((c) => /^POST jobs/.test(c)).length;
let MODEL = null; // a real GLB made by the page itself, then served as the engine's answer
function engine(req, res, rest) {
  const parts = []; req.on("data", (d) => parts.push(d)); req.on("end", () => {
    W.calls.push(req.method + " " + rest); const body = Buffer.concat(parts), js = (x, c = 200) => { res.statusCode = c; res.setHeader("Content-Type", "application/json"); res.end(JSON.stringify(x)); };
    if (req.headers.authorization !== "Bearer stand-in") return js({ error: "unauthorized" }, 401);
    if (W.refuse) return js(W.refuse[1], W.refuse[0]);
    if (rest === "health") return js({ ok: true, app: "syok-3d-engine", models: { photo: W.models, sheet: "missing", understand: W.eyes || "missing" }, limits: W.cost === null ? {} : { usd_per_run_at_most: W.cost, ...(W.change ? { change: 300 } : {}) } });
    if (rest === "setup?set=photo") { W.models = "downloading"; return js({ set: "photo", models: "downloading" }); }
    if (rest === "setup?set=understand") { W.eyes = "downloading"; return js({ set: "understand", models: "downloading" }); }
    if (req.method === "POST" && rest === "jobs") { if (W.broken) return req.socket.destroy(); W.form = body.toString("latin1"); W.polls = 0; W.models_done = { 1: 1 }; return js({ job: ID, state: "queued" }, 202); }
    if (rest === "jobs/" + ID + "/refine") { W.models_done[JSON.parse(body).try] = 1; W.polls = 0; return js({ job: ID }, 202); }
    if (req.method === "DELETE") { W.gone = true; return js({ deleted: true }); }
    if (rest === "jobs/" + ID) { if (W.gone) return js({ error: "engine", message: "There is no such job." }, 404); const run = W.polls++ < 1; return js({ job: ID, state: run ? "running" : W.state, step: "Making 4 rough models", progress: run ? 0.4 : 1, warnings: ["The photo is a little blurry."], inspector: run ? null : { facts: { name: "<b>pig</b>", parts: [{ name: "tail", count: 1 }], glows: [] }, tries: { 0: { ok: false, problems: ["it has a second tail"] }, 1: { ok: true, problems: [], doubts: [] } } }, best: 1, error: W.state === "error" ? "The graphics card ran out of memory." : null, seconds: 41.2, usd_estimate: 0.028, tries: [0, 1, 2, 3].map((n) => ({ try: n, score: 0.5, model: !run && !!W.models_done[n] })) }); }
    if (/preview\/\d\.png$/.test(rest)) { res.setHeader("Content-Type", "image/png"); return res.end(PNG); }
    if (/model\.glb\?try=\d$/.test(rest)) { res.setHeader("Content-Type", "model/gltf-binary"); return res.end(MODEL); }
    js({ error: "not_found" }, 404);
  });
}
(async () => {
  await t("what is sent is always from the engine's own list of choices", () => {
    assert.deepStrictEqual(E.options({}), { tries: "4", detail: "standard", triangles: "200000", texture: "2048", height_mm: "100", watertight: "no", check: "full" });
    assert.deepStrictEqual(E.options({ tries: 99, detail: "<b>", triangles: 5, texture: 9, height_mm: 1e9, watertight: true }), { tries: "8", detail: "standard", triangles: "1000", texture: "2048", height_mm: "5000", watertight: "yes", check: "full" });
    assert.strictEqual(E.options({ detail: "fast", watertight: true }).watertight, "no"); assert.deepStrictEqual([0.5638, 0.57, 0.001, 0].map(E.usd), ["US$0.57", "US$0.57", "US$0.01", "US$0.00"], "a price is rounded up, never down");
  });
  await t("the checker's words become plain sentences; no answer = nothing shown", () => {
    const ins = { facts: { name: "mech pig", parts: [{ name: "leg", count: 4 }, { name: "tail", count: 1 }], glows: ["eye"] }, tries: { 0: { ok: false, problems: ["it has a second tail"] }, 1: { ok: true, problems: [], doubts: [] }, 2: { ok: true, doubts: ["no eye could be seen"] } } };
    assert.strictEqual(E.sawText(ins), "In your photo it saw: mech pig with 4 × leg, 1 × tail. Glowing: eye."); assert.deepStrictEqual([null, {}, { facts: null }].map(E.sawText), ["", "", ""]);
    assert.deepStrictEqual([0, 1, 2, 3].map((n) => (E.verdict(ins, n) || {}).mark), ["✗", "✓", "?", undefined]); assert.ok(/second tail/.test(E.verdict(ins, 0).text)); assert.strictEqual(E.options({ check: false }).check, "off");
  });
  // ================================================================== Chromium
  let chromium; try { ({ chromium } = require("playwright")); } catch { if (process.env.REQUIRE_BROWSER) throw new Error("REQUIRE_BROWSER is set but Playwright is not installed"); console.log("feature-engine browser tests: skipped (Playwright is not installed here)"); return done(); }
  let br; try { br = await chromium.launch({ args: ["--use-gl=angle", "--use-angle=swiftshader", "--enable-unsafe-swiftshader", "--ignore-gpu-blocklist"] }); } catch (e) { if (process.env.REQUIRE_BROWSER) throw e; console.log("feature-engine browser tests: skipped (no browser: " + String(e.message).split("\n")[0] + ")"); return done(); }
  const THREE_DIR = [process.env.THREE_DIR, path.join(root, "node_modules", "three")].filter(Boolean).find((d) => fs.existsSync(path.join(d, "build/three.module.js")));
  const IMPORTMAP = `<script type="importmap">{"imports":{"three":"https://cdn.jsdelivr.net/npm/three@0.186.1/build/three.module.js","three/addons/":"https://cdn.jsdelivr.net/npm/three@0.186.1/examples/jsm/"}}</script>`;
  const html = `<!doctype html><html lang="en"><head><meta charset="utf-8">${IMPORTMAP}<style>body{margin:0;background:#07050E;color:#eee;font:13px system-ui}.sheet{visibility:hidden}.sheet.open{visibility:visible}</style></head><body>
<aside id="sheet-mesh" class="sheet wide open"><div id="m3Root"></div></aside><script src="/app/mesh3d-core.js"></script><script src="/app/mesh3d.js"></script>
<script>window.SyokMesh3D.init({ api: async () => ({ text: "{}" }), workerUrl: () => (window.__out ? "" : location.origin), authHeader: async () => ({ Authorization: "Bearer stand-in" }), openSheet() {}, showToast() {} }); window.SyokMesh3D.onOpen();</script></body></html>`;
  const server = http.createServer((req, res) => { const u = decodeURIComponent(req.url.split("?")[0]); if (u.startsWith("/v1/mesh/own/")) return engine(req, res, req.url.slice(13)); if (u === "/") { res.setHeader("Content-Type", "text/html"); return res.end(html); } const f = path.join(root, u); if (fs.existsSync(f) && fs.statSync(f).isFile()) { res.setHeader("Content-Type", f.endsWith(".wasm") ? "application/wasm" : "text/javascript"); return fs.createReadStream(f).pipe(res); } res.statusCode = 404; res.end("no"); });
  await new Promise((r) => server.listen(0, "127.0.0.1", r));
  try {
    const ctx = await br.newContext({ viewport: { width: 1360, height: 900 }, acceptDownloads: true }), errors = [];
    if (THREE_DIR) await ctx.route("https://cdn.jsdelivr.net/npm/three@0.186.1/**", (r) => r.fulfill({ status: 200, contentType: "text/javascript", headers: { "access-control-allow-origin": "*" }, body: fs.readFileSync(path.join(THREE_DIR, r.request().url().split("/three@0.186.1/")[1])) }));
    const page = await ctx.newPage(); page.on("pageerror", (e) => errors.push(e.message)); page.on("console", (m) => { if ((m.type() === "error" || /THREE\./.test(m.text())) && !/net::ERR|Failed to load resource|GPU stall/.test(m.text())) errors.push("console: " + m.text()); }); page.on("dialog", (d) => d.accept());
    await page.goto(`http://127.0.0.1:${server.address().port}/`); await page.waitForFunction(() => window.SyokMesh3DPro && window.SyokMesh3DPro.layout && document.querySelector("#m3Pro") && window.SyokMesh3DSave, null, { timeout: 90000 });
    

    const msg = () => page.textContent("#m3enMsg"), waitMsg = (re) => page.waitForFunction((s) => new RegExp(s).test(document.getElementById("m3enMsg").textContent), re.source, { timeout: 30000 });
    const photos = () => page.evaluate(() => { const a = window.SyokMesh3D.api(), c = document.createElement("canvas"); c.width = c.height = 64; const x = c.getContext("2d"); x.fillStyle = "#c33"; x.fillRect(10, 10, 44, 44); a.S.photos = { front: { canvas: c, url: c.toDataURL(), cut: true } }; a.S.view = "photos"; window.SyokMesh3DPro._st.tab = "generate"; a.render(); });
    MODEL = Buffer.from(await page.evaluate(async () => { const C = window.SyokMesh3DCore, a = window.SyokMesh3D.api(), g = { pos: Float32Array.from([0, 1, 2, 3, 4, 5, 6, 7].flatMap((i) => [i & 1 ? 20 : -20, i & 2 ? 40 : 0, i & 4 ? 20 : -20])), idx: Uint32Array.from([0, 2, 3, 0, 3, 1, 4, 5, 7, 4, 7, 6, 0, 1, 5, 0, 5, 4, 2, 6, 7, 2, 7, 3, 0, 4, 6, 0, 6, 2, 1, 3, 7, 1, 7, 5]) }, m = { parts: [C.newPart("made", g.pos, g.idx, [0.2, 0.7, 0.4])] }, b = new Uint8Array(await window.SyokMesh3DPro.glb(a, m)); let s = ""; for (const x of b) s += String.fromCharCode(x); return btoa(s); }), "base64");
    await photos();
    await t("drawing the photo screen asks nobody anything; the panel names the model it is based on", async () => { assert.strictEqual(W.calls.length, 0); assert.ok(/based on Microsoft TRELLIS\.2/.test(await page.textContent("#m3enBox"))); });
    await t("signed out: a sentence, no call", async () => { await page.evaluate(() => { window.__out = true; }); await page.click("#m3enMake"); await waitMsg(/Sign in to Syok AI first/); await page.evaluate(() => { window.__out = false; }); assert.strictEqual(W.calls.length, 0); });
    await t("not set up yet: the router's own sentence is shown, no price question, nothing paid", async () => { W.refuse = [409, { error: "not_connected", message: "Connect your Modal account first." }]; await page.click("#m3enMake"); await waitMsg(/Connect your Modal account first/); W.refuse = null; assert.strictEqual(await page.$("#m3enGo"), null); assert.strictEqual(paid(), 0); });
    await t("model files missing: a button copies them, still nothing paid", async () => { W.models = "missing"; await page.click("#m3enMake"); await waitMsg(/model files are not yet/); await page.click("#m3enSetup"); await waitMsg(/No graphics card is used/); assert.strictEqual(paid(), 0); W.models = "ready"; });
    await t("an engine that does not say what a run can cost is not started", async () => { W.cost = null; await page.click("#m3enMake"); await waitMsg(/did not say what a run can cost/); assert.strictEqual(await page.$("#m3enGo"), null); W.cost = 0.57; });
    await t("first press: only the price (the engine's own number); Cancel starts nothing", async () => { await page.click("#m3enMake"); await page.waitForSelector("#m3enGo"); assert.ok(/at most US\$0\.57/.test(await page.textContent(".m3en .ask"))); if (process.env.SHOT) await page.screenshot({ path: process.env.SHOT + "-ask.png" }); await page.click("#m3enNo"); assert.strictEqual(await page.$("#m3enGo"), null); assert.strictEqual(paid(), 0); });
    await t("the parts check: its missing files are named before paying, and one button copies them without a graphics card", async () => {
      await page.click("#m3enMake"); await page.waitForSelector("#m3enGo"); assert.ok(/would go without the parts check/.test(await page.textContent(".m3en .ask"))); await page.click("#m3enNo");
      await page.click("#m3enSetupEyes"); await waitMsg(/41 GB.*No graphics card is used/); assert.ok(W.calls.includes("POST setup?set=understand")); assert.strictEqual(await page.$("#m3enSetupEyes"), null); W.eyes = "ready";
      await page.click("#m3enMake"); await page.waitForSelector("#m3enGo"); assert.ok(!/without the parts check/.test(await page.textContent(".m3en .ask"))); await page.click("#m3enNo"); assert.strictEqual(paid(), 0);
    });
    await t("connection lost while sending: says that the run may have started, and does not press again by itself", async () => { W.broken = true; await page.click("#m3enMake"); await page.waitForSelector("#m3enGo"); await page.click("#m3enGo"); await waitMsg(/may or may not have started/); W.broken = false; const n = paid(); await page.waitForTimeout(1500); assert.strictEqual(paid(), n); W.calls.length = 0; });
    await t("second press: ONE run, with the picture and the choices; progress, four tries, and the best one opens by itself", async () => {
      await page.click("#m3enMake"); await page.waitForSelector("#m3enGo"); await page.evaluate(() => { const b = document.getElementById("m3enGo"); b.click(); b.click(); }); await waitMsg(/Making 4 rough models/); assert.ok(await page.isDisabled("#m3enMake"));
      await page.waitForFunction(() => { const a = window.SyokMesh3D.api(); return a.S.name === "Syok 3D model" && a.S.view === "edit"; }, null, { timeout: 30000 }); assert.strictEqual(paid(), 1); for (const k of ["photo.png", "tries", "standard", "200000", "height_mm"]) assert.ok(W.form.includes(k), k); assert.ok(W.calls.includes("GET jobs/" + ID + "/model.glb?try=1"));
      const box = await page.evaluate(() => window.SyokMesh3DCore.modelBox(window.SyokMesh3D._state().hist.model).size); assert.ok(Math.abs(box[1] - 40) < 0.5, "size kept: " + box);
    });
    await t("back on the photo screen: every try has a picture, the best is marked, the warning is shown", async () => { await photos(); await page.waitForFunction(() => document.querySelectorAll(".m3en .try img").length === 4, null, { timeout: 20000 }); assert.ok(/Try 2 ✓ best/.test(await page.textContent(".m3en .try.best"))); assert.ok(/a little blurry/.test(await page.textContent("#m3enBox"))); assert.ok(/<b>pig<\/b> with 1 × tail/.test(await page.textContent("#m3enSaw"))); const said = await page.$$eval(".m3en .try", (x) => x.map((e) => e.textContent)); assert.ok(/✗ Rejected: it has a second tail/.test(said[0]) && /✓ Parts checked/.test(said[1]) && !/✗|Parts/.test(said[2]), said.join("|")); if (process.env.SHOT) await page.screenshot({ path: process.env.SHOT + "-tries.png" }); });
    await t("another try: price first here too, then that one is opened", async () => { await page.click('[data-refine="3"]'); await page.waitForSelector("#m3enGo"); assert.strictEqual(paid(), 1); await page.click("#m3enGo"); await page.waitForFunction(() => window.SyokMesh3D.api().S.view === "edit", null, { timeout: 30000 }); assert.strictEqual(paid(), 2); assert.ok(W.calls.includes("GET jobs/" + ID + "/model.glb?try=3")); });
    await t("after a reload the paid model is still found, without a new run", async () => { await page.reload(); await page.waitForFunction(() => window.SyokMesh3DPro && window.SyokMesh3DPro.layout && window.SyokMesh3DEngine, null, { timeout: 90000 }); await photos(); await page.click("#m3enAgain"); await page.waitForSelector('[data-open="3"]', { timeout: 20000 }); await waitMsg(/Done/); assert.strictEqual(paid(), 2); assert.strictEqual(await page.evaluate(() => window.SyokMesh3D.api().S.view), "photos", "it must not replace what is on screen"); await page.click('[data-open="3"]'); await page.waitForFunction(() => window.SyokMesh3D.api().S.name === "Syok 3D model", null, { timeout: 30000 }); });
    await t("Remix: the model on screen becomes a clean picture, seen from its left front; the view and the lamps are put back", async () => {
      await page.evaluate(() => { const a = window.SyokMesh3D.api(); a.S.photos = {}; a.S.view = "photos"; window.SyokMesh3DPro._st.tab = "generate"; a.render(); }); const size = () => page.evaluate(() => { const V = window.SyokMesh3D.api().V, c = V.renderer.domElement; return [c.width, c.height, V.scene.children.filter((o) => o.visible).length]; }), before = await size();
      await page.click("#m3enSnap"); await waitMsg(/The model on screen is now the picture/); assert.deepStrictEqual(await size(), before);
      const p = await page.evaluate(() => { const c = window.SyokMesh3D.api().S.photos.front.canvas, d = c.getContext("2d").getImageData(0, 0, c.width, c.height).data; let n = 0, edge = 0; for (let i = 3, k = 0; i < d.length; i += 4, k++) if (d[i] > 128) { n++; const x = k % c.width, y = (k / c.width) | 0; if (!x || !y || x === c.width - 1 || y === c.height - 1) edge++; } return { w: c.width, h: c.height, part: n / (c.width * c.height), edge, bright: d[(512 * 1024 + 512) * 4 + 1] }; });
      assert.ok(p.w === 1024 && p.h === 1024 && p.part > 0.1 && p.part < 0.7 && p.edge === 0 && p.bright > 60, JSON.stringify(p));
    });
    await t("Remix is refused before anything is paid when the engine is too old or its drawing files are missing", async () => {
      const n = paid(); await page.fill("#m3enChange", "make it a blue robot wolf"); await page.click("#m3enMake"); await waitMsg(/older version that cannot change/); assert.strictEqual(await page.$("#m3enGo"), null);
      W.change = true; W.eyes = "missing"; await page.click("#m3enMake"); await waitMsg(/needs the checker.s and drawing files/); assert.strictEqual(await page.$("#m3enGo"), null); W.eyes = "ready"; assert.strictEqual(paid(), n);
    });
    await t("Remix: price first, then ONE run with the sentence; an empty box sends none", async () => {
      const n = paid(); await page.click("#m3enMake"); await page.waitForSelector("#m3enGo"); assert.strictEqual(paid(), n); await page.click("#m3enGo"); await page.waitForFunction(() => window.SyokMesh3D.api().S.view === "edit", null, { timeout: 30000 }); assert.strictEqual(paid(), n + 1); assert.ok(/name="change"\r\n\r\nmake it a blue robot wolf\r\n/.test(W.form));
      assert.ok(!("change" in E.options({ change: "  " }))); assert.strictEqual(E.options({ change: " a\n b " + "x".repeat(400) }).change.length, 300); await page.evaluate(() => { window.SyokMesh3DEngine._st.opt.change = ""; });
    });
    await t("the back of a model is lit as well as its front: the lamps turn with the view", async () => {
      const lit = (z) => page.evaluate(async (z) => { const V = window.SyokMesh3D.api().V; V.camera.position.set(0, 20, z); V.controls.target.set(0, 20, 0); V.controls.update(); await new Promise((r) => setTimeout(r, 1500)); const c = document.createElement("canvas"), d = V.renderer.domElement; c.width = d.width; c.height = d.height; const x = c.getContext("2d"); x.drawImage(d, 0, 0); return x.getImageData(d.width >> 1, d.height >> 1, 1, 1).data[1]; }, z);
      const front = await lit(150), back = await lit(-150); assert.ok(front > 60 && Math.abs(front - back) < 0.15 * front, front + " " + back);
    });
    await t("a run that fails says why and what it used", async () => { W.state = "error"; W.polls = 0; await photos(); await page.click("#m3enAgain"); await waitMsg(/ran out of memory.*US\$0\.03/); W.state = "done"; });
    await t("Delete removes it from Modal and forgets the number", async () => { await page.click("#m3enDel"); await waitMsg(/Deleted/); assert.ok(W.calls.includes("DELETE jobs/" + ID)); assert.strictEqual(await page.evaluate(() => localStorage.getItem("syok.own3dJob")), null); });
    await t("no page error over the whole session", () => assert.deepStrictEqual(errors, []));
  } finally { await br.close(); server.close(); }
  done();
})().catch((e) => { console.error(e); process.exit(1); });
