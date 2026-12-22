// 🧊 3D Studio "Human head (GNM)" in a real browser: the panel in Add ▸ Human head, on the standalone page, with the real GNM data from app/gnm/data.
// Run: node test/mesh3d-gnm-browser.test.cjs      (M3_ALL=1 keeps going after a failure)
// Checks: nothing of GNM is fetched when the page opens or when the panel opens; the 32 MB come only after "Load head model", only from this
// server's own /app/gnm/ folder (never another host); the panel adds six parts as ONE undo step; a missing data file shows a clear error
// and "Try again" works once the file is back. Same harness style as test/syok-3d-studio-standalone.test.cjs (only the account bridge is a stand-in).
let chromium; try { ({ chromium } = require("playwright")); } catch { if (process.env.REQUIRE_BROWSER) { console.error("mesh3d-gnm-browser: FAILED — Playwright is required here (REQUIRE_BROWSER is set) but is not installed"); process.exit(1); } console.log("mesh3d-gnm-browser: skipped (Playwright not installed)"); process.exit(0); }
const fs = require("fs"), path = require("path"), assert = require("assert"), http = require("http");
const root = process.env.M3_ROOT ? path.resolve(process.env.M3_ROOT) : path.join(__dirname, "..");
const BRIDGE = `window.SyokStudioBridge = { signedIn: () => false, signInUrl: () => "/app/?signin=1", account: () => ({ initial: "q" }), api: async () => ({ text: "{}" }), apiRaw: async () => ({}), openSheet() {}, isPaid: () => false, showToast() {}, loadTjs: async () => null, workerUrl: () => "", authHeader: async () => ({}) };`;
const TYPES = { ".css": "text/css", ".html": "text/html", ".wasm": "application/wasm", ".json": "application/json", ".bin": "application/octet-stream" };

(async () => {
  const served = [];
  const server = http.createServer((req, res) => {
    let url = req.url.split("?")[0]; served.push(url);
    if (url === "/syok-3d-studio/bridge.js") { res.setHeader("Content-Type", "text/javascript"); return res.end(BRIDGE); }
    if (url === "/syok-3d-studio") url = "/syok-3d-studio/index.html";
    const f = path.join(root, url);
    if (f.startsWith(root) && fs.existsSync(f) && fs.statSync(f).isFile()) { res.setHeader("Content-Type", TYPES[path.extname(f)] || "text/javascript"); return res.end(fs.readFileSync(f)); }
    res.statusCode = 404; res.end();
  }).listen(0);
  const origin = `http://127.0.0.1:${server.address().port}`;
  const browser = await chromium.launch({ args: ["--use-gl=angle", "--use-angle=swiftshader", "--enable-unsafe-swiftshader", "--ignore-gpu-blocklist"] });
  const errors = [], foreign = [];
  const ctx = await browser.newContext({ viewport: { width: 1440, height: 900 } }); const page = await ctx.newPage();
  page.on("pageerror", (e) => errors.push(e.message)); page.on("console", (m) => { if (m.type() === "error" && !/Failed to load resource/.test(m.text())) errors.push(m.text()); });
  page.on("request", (r) => { const u = r.url(); if (!u.startsWith(origin) && /gnm/i.test(u)) foreign.push(u); });
  let n = 0, failed = 0;
  const check = async (name, fn) => { try { await fn(); n++; console.log(" ✓", name); } catch (e) { if (!process.env.M3_ALL) { console.error(" ✗", name); throw e; } failed++; console.log(" ✗", name, "—", String(e && e.message).split("\n")[0]); } };
  const gnmServed = () => served.filter((u) => /\/app\/gnm\//.test(u));
  const parts = () => page.evaluate(() => { const S = window.SyokMesh3D._state(); return S.hist ? S.hist.model.parts.map((p) => p.name) : null; });

  await page.goto(origin + "/syok-3d-studio");
  await page.waitForFunction(() => document.querySelector("#m3Pro") && window.SyokMesh3DPro && window.SyokMesh3DPro.engineState && window.SyokGnmUI, null, { timeout: 90000 });
  if (await page.isVisible("#splash")) await page.click("#splGo");
  await page.waitForFunction(() => !document.getElementById("sheet-mesh").inert);

  await check("opening 3D Studio fetches none of the head data (only the small script files)", async () => {
    assert.deepStrictEqual(gnmServed(), [], "nothing under /app/gnm/ was requested: " + JSON.stringify(gnmServed()));
    assert.ok(served.includes("/app/mesh3d-gnm.js") && served.includes("/app/mesh3d-gnm-core.js"), "the two small scripts were loaded");
  });
  await check("Add ▸ Human head (GNM) opens the panel and starts a new project; still nothing is downloaded", async () => {
    await page.click('.m3p-mb[data-menu="Add"]'); await page.click('[data-act="lib:gnm"]');
    await page.waitForSelector("#m3gLoad"); assert.ok(/32 MB/.test(await page.textContent("#m3gLoad")), "the button says how big the download is");
    assert.deepStrictEqual(await parts(), ["base plate"]); assert.deepStrictEqual(gnmServed(), []);
    assert.ok(await page.isVisible('[data-lib="gnm"].on'), "the Human head tile is selected in the Shape library");
  });
  await check("Load head model: downloads the 6 GNM files from this server's own /app/gnm/ and shows the controls", async () => {
    await page.click("#m3gLoad"); await page.waitForSelector("#m3gAdd", { timeout: 120000 });
    const got = gnmServed().sort(); assert.deepStrictEqual(got, ["/app/gnm/data/gnm-head-core.bin", "/app/gnm/data/gnm-head-expression.bin", "/app/gnm/data/gnm-head-identity.bin", "/app/gnm/data/gnm-head-pose.bin", "/app/gnm/data/gnm-head-sampler.bin", "/app/gnm/data/gnm-head.json", "/app/gnm/gnm.mjs"].sort());
    assert.deepStrictEqual(foreign, [], "no GNM file from any other host");
    for (const id of ["#m3gGen", "#m3gEth", "#m3gSeed", "#m3gDice", "#m3gExp", "#m3gStr", "#m3gTurn", "#m3gTilt", "#m3gNod", "#m3gAdd"]) assert.ok(await page.isVisible(id), id + " is on screen");
    const exp = await page.$$eval("#m3gExp option", (o) => o.map((x) => x.value)); assert.strictEqual(exp.length, 21, "neutral + the 20 GNM expressions"); assert.strictEqual(exp[0], "neutral");
    assert.strictEqual(await page.$$eval("#m3gEth option", (o) => o.length), 5, "four ethnicities and a mix");
  });
  await check("New random face changes the shown seed; the same seed typed in twice builds the same head", async () => {
    const s0 = await page.inputValue("#m3gSeed"); await page.click("#m3gDice"); const s1 = await page.inputValue("#m3gSeed"); assert.notStrictEqual(s0, s1);
    assert.ok(/New random face: number/.test(await page.textContent("#m3Msg")), "the note names the number");
    await page.fill("#m3gSeed", "4242"); await page.dispatchEvent("#m3gSeed", "change");
    await page.selectOption("#m3gEth", "asian"); await page.selectOption("#m3gExp", "happy"); await page.fill("#m3gStr", "1"); await page.evaluate(() => { const e = document.getElementById("m3gTurn"); e.value = "20"; e.dispatchEvent(new Event("input", { bubbles: true })); });
    assert.strictEqual(await page.textContent("#m3gTurnV"), "20°");
  });
  let first;
  await check("Add to scene: six named parts, standing on the floor beside the plate, in millimetres, selected skin", async () => {
    await page.click("#m3gAdd"); await page.waitForFunction(() => window.SyokMesh3D._state().hist.model.parts.length === 7, null, { timeout: 60000 });
    assert.deepStrictEqual(await parts(), ["base plate", "head skin", "left eye", "right eye", "upper teeth and gums", "lower teeth and gums", "tongue"]);
    const s = await page.evaluate(() => { const S = window.SyokMesh3D._state(), C = window.SyokMesh3DCore, m = S.hist.model, b = C.modelBox({ parts: m.parts.slice(1) }), plate = C.partBox(m.parts[0]); return { h: b.size[1], min: b.min[1], left: b.min[0], plateRight: plate.max[0], plateMin: plate.min[1], sel: S.selected, ops: S.hist.ops.map((o) => o.op), note: S.note, groups: S.hist.groupCount() }; });
    assert.ok(s.h > 320 && s.h < 380, "about 34 cm tall: " + s.h); assert.ok(Math.abs(s.min - s.plateMin) < 1e-3, "on the floor"); assert.ok(s.left > s.plateRight, "beside the plate");
    assert.strictEqual(s.sel, "head skin"); assert.deepStrictEqual(s.ops, ["add_parts"]); assert.strictEqual(s.groups, 1); assert.ok(/Added a head \(face 4242, happy\)/.test(s.note), s.note);
    first = await page.evaluate(() => Array.from(window.SyokMesh3D._state().hist.model.parts[1].pos.slice(0, 600)).join(","));
  });
  await check("Undo takes the whole head away in one step, Redo brings it back exactly; the head shows in the 3D view", async () => {
    await page.evaluate(() => window.SyokMesh3DPro._act("undo")); assert.deepStrictEqual(await parts(), ["base plate"]);
    await page.evaluate(() => window.SyokMesh3DPro._act("redo")); assert.strictEqual((await parts()).length, 7);
    assert.strictEqual(await page.evaluate(() => Array.from(window.SyokMesh3D._state().hist.model.parts[1].pos.slice(0, 600)).join(",")), first);
    const meshes = await page.evaluate(() => window.SyokMesh3D.api().V.meshes.length); assert.ok(meshes >= 7, "seven meshes in the scene: " + meshes);
  });
  await check("the same settings added again give the same shape (a second head, names kept apart); a different seed gives another", async () => {
    await page.click("#m3gAdd"); await page.waitForFunction(() => window.SyokMesh3D._state().hist.model.parts.length === 13, null, { timeout: 60000 });
    const same = await page.evaluate((a) => { const m = window.SyokMesh3D._state().hist.model, b = Array.from(m.parts[7].pos.slice(0, 600)), f = a.split(",").map(Number); if (b.length !== 600 || m.parts[7].name !== "head skin 2") return false; const dx = b[0] - f[0]; return b.every((v, i) => Math.abs(v - f[i] - (i % 3 === 0 ? dx : 0)) < 1e-3) && dx > 100; }, first);
    assert.ok(same, "head skin 2 is the same face as head skin (only moved sideways)");
    await page.fill("#m3gSeed", "4243"); await page.dispatchEvent("#m3gSeed", "change"); await page.click("#m3gAdd"); await page.waitForFunction(() => window.SyokMesh3D._state().hist.model.parts.length === 19, null, { timeout: 60000 });
    const diff = await page.evaluate((a) => { const m = window.SyokMesh3D._state().hist.model, b = Array.from(m.parts[13].pos.slice(0, 600)); return b.some((v, i) => i % 3 === 1 && Math.abs(v - Number(a.split(",")[i])) > 0.5); }, first);
    assert.ok(diff, "another seed, another face");
  });

  // a data file that cannot be loaded: a clear error, nothing added, and Try again works once the file is there
  const page2 = await (await browser.newContext({ viewport: { width: 1440, height: 900 } })).newPage();
  page2.on("pageerror", (e) => errors.push(e.message));
  await check("a data file that fails to load: the panel says so in words, nothing is added, Try again then works", async () => {
    let broken = true; await page2.route("**/app/gnm/data/gnm-head-pose.bin", (r) => (broken ? r.fulfill({ status: 503, body: "no" }) : r.continue()));
    await page2.goto(origin + "/syok-3d-studio"); await page2.waitForFunction(() => window.SyokGnmUI && window.SyokMesh3DPro && window.SyokMesh3DPro.engineState, null, { timeout: 90000 });
    if (await page2.isVisible("#splash")) await page2.click("#splGo");
    await page2.waitForFunction(() => !document.getElementById("sheet-mesh").inert);
    await page2.click('.m3p-mb[data-menu="Add"]'); await page2.click('[data-act="lib:gnm"]'); await page2.waitForSelector("#m3gLoad"); await page2.click("#m3gLoad");
    await page2.waitForSelector('#m3Pro [role="alert"]', { timeout: 60000 });
    const msg = await page2.textContent('#m3Pro [role="alert"]'); assert.ok(/Could not load the head model/.test(msg) && /gnm-head-pose\.bin/.test(msg) && /503/.test(msg), msg);
    assert.ok(/Could not load the head model/.test(await page2.textContent("#m3Msg")), "the note line says it too");
    assert.strictEqual(await page2.isVisible("#m3gAdd"), false, "no Add button while the data is missing"); assert.strictEqual(await page2.evaluate(() => window.SyokMesh3D._state().hist.model.parts.length), 1, "nothing was added");
    broken = false; await page2.click("#m3gLoad"); await page2.waitForSelector("#m3gAdd", { timeout: 120000 });
  });

  console.log("\nconsole / page errors:", errors.length ? errors : "none"); assert.deepStrictEqual(errors, [], "no console errors");
  await browser.close(); server.close();
  if (failed) { console.error(`mesh3d-gnm-browser: ${failed} check(s) FAILED, ${n} passed`); process.exit(1); }
  console.log(`mesh3d-gnm-browser: all ${n} checks passed`);
})().catch((e) => { console.error(e); process.exit(1); });
