// 🧊 3D Studio — the Pro screen and Ask Astra, in a real browser (Playwright + Chromium, real three.js from jsdelivr, real WebGL).
// Run: node test/mesh3d-pro-browser.test.cjs      (M3_ALL=1 keeps going after a failure, to list every failing check at once)
// Everything outside the browser is faked here and nothing leaves this machine except the three.js download: the user's AI, the
// Team room, the personal Worker's Tripo route and OpenAI. What is real: the five 3D Studio files, three.js, the canvas, the
// downloads (opened and checked as files), and the exported web page (opened in a second tab and watched while it runs).
let chromium; try { ({ chromium } = require("playwright")); } catch { if (process.env.REQUIRE_BROWSER) { console.error("mesh3d-pro-browser: FAILED — Playwright is required here (REQUIRE_BROWSER is set) but is not installed, so the test could not run."); process.exit(1); } console.log("mesh3d-pro-browser: skipped (Playwright is not installed here; run it locally with `npm i playwright` — Chromium + real three.js/WebGL)"); process.exit(0); }
const fs = require("fs"), path = require("path"), assert = require("assert"), http = require("http");
const root = process.env.M3_ROOT ? path.resolve(process.env.M3_ROOT) : path.join(__dirname, ".."); // M3_ROOT=<folder holding app/>: test another copy of the files (e.g. downloaded from the live site)
const IMPORTMAP = `<script type="importmap">{"imports":{"three":"https://cdn.jsdelivr.net/npm/three@0.186.1/build/three.module.js","three/addons/":"https://cdn.jsdelivr.net/npm/three@0.186.1/examples/jsm/"}}</script>`;
const page_html = `<!doctype html><html><head><meta charset="utf-8">${IMPORTMAP}
<style>body{margin:0;background:#07050E;color:#eee;font:13px system-ui}.sheet{visibility:hidden}.sheet.open{visibility:visible}</style></head><body>
<aside id="sheet-mesh" class="sheet wide open"><div id="m3Root"></div></aside>
<script src="/app/mesh3d-core.js"></script><script src="/app/mesh3d.js"></script>
<script>
window.__ai = () => ({ ops: [], say: "" });
window.__room = { chunks: {}, models: {}, chat: [], starts: [] };
window.SyokTeam = { room() { return { ready: () => true, async call(method, p, body) { const R = window.__room, seg = p.split("/").filter(Boolean);
  if (seg[0] === "models") {
    if (seg.length === 1 && method === "POST") { const id = "m" + (Object.keys(R.models).length + 1); R.models[id] = { id, ...body, versions: [], ready: false, createdBy: "Tester" }; R.starts.push(body); return { status: 200, body: { model: R.models[id] } }; }
    if (seg.length === 1 && method === "GET") return { status: 200, body: { models: Object.values(R.models).filter((m) => m.ready).map((m) => ({ ...m, versions: m.versions.length, canDelete: true })) } };
    const m = R.models[seg[1]]; if (!m) return { status: 404, body: { message: "no" } };
    if (seg[2] === "chunk" && method === "PUT") { R.chunks[seg[1] + ":" + seg[3]] = body.b64; return { status: 200, body: { ok: true } }; }
    if (seg[2] === "chunk" && method === "GET") return { status: 200, body: { b64: R.chunks[seg[1] + ":" + seg[3]] } };
    if (seg[2] === "commit") { m.ready = true; m.versions.push({ v: 1, ops: body.ops || [], note: "", by: "Tester" }); return { status: 200, body: { model: m } }; }
    if (seg[2] === "versions") { if (body.baseVersion !== m.versions.length) return { status: 409, body: {} }; const v = { v: m.versions.length + 1, ops: body.ops, note: body.note, by: "Tester" }; m.versions.push(v); return { status: 200, body: { version: v } }; }
    if (seg.length === 2 && method === "GET") return { status: 200, body: { model: m } };
  }
  if (seg[0] === "chat") { R.chat.push(body.text); return { status: 200, body: { ok: true } }; }
  return { status: 404, body: {} }; } }; } };
window.SyokMesh3D.init({ api: async (p, o) => { const b = JSON.parse(o.body); const r = window.__ai(b.messages); return { text: typeof r === "string" ? r : JSON.stringify(r) }; }, openSheet() {}, showToast() {}, workerUrl: () => location.origin + "/worker" });
window.SyokMesh3D.onOpen();
</script></body></html>`;

(async () => {
  const tripo = { calls: [], tasks: [], glb: null, embed: "" };
  const server = http.createServer((req, res) => {
    const url = req.url.split("?")[0], json = (o) => { res.setHeader("Content-Type", "application/json"); res.end(JSON.stringify(o)); };
    if (url === "/") { res.setHeader("Content-Type", "text/html"); return res.end(page_html); }
    if (url === "/embed.html") { res.setHeader("Content-Type", "text/html"); return res.end(tripo.embed); }
    if (url === "/fixture.glb" && req.method === "POST") { const bufs = []; req.on("data", (d) => bufs.push(d)); return req.on("end", () => { tripo.glb = Buffer.concat(bufs); json({ ok: true, bytes: tripo.glb.length }); }); }
    if (url.startsWith("/worker/v1/mesh/tripo/")) { // a stand-in for the personal Worker's Tripo pass-through
      const rest = url.slice("/worker/v1/mesh/tripo/".length); tripo.calls.push(req.method + " " + rest + " key=" + (req.headers["x-tripo-key"] || ""));
      if (rest === "balance") return json({ code: 0, data: { balance: 300, frozen: 0 } });
      if (rest === "task" && req.method === "POST") { const bufs = []; req.on("data", (d) => bufs.push(d)); return req.on("end", () => { tripo.tasks.push(JSON.parse(Buffer.concat(bufs).toString())); json({ code: 0, data: { task_id: "task_" + tripo.tasks.length + "abcdef" } }); }); }
      if (/^task\//.test(rest)) return json({ code: 0, data: { status: "success", progress: 100, output: { pbr_model: "https://files.tripo3d.ai/model.glb" } } });
      if (rest === "file") { res.setHeader("Content-Type", "model/gltf-binary"); return res.end(tripo.glb); }
      res.statusCode = 404; return json({ message: "unknown" });
    }
    const f = path.join(root, url); if (fs.existsSync(f) && fs.statSync(f).isFile()) { res.setHeader("Content-Type", f.endsWith(".wasm") ? "application/wasm" : "text/javascript"); return res.end(fs.readFileSync(f)); }
    res.statusCode = 404; res.end();
  }).listen(0);
  const origin = `http://127.0.0.1:${server.address().port}`;
  const browser = await chromium.launch({ args: ["--use-gl=angle", "--use-angle=swiftshader", "--enable-unsafe-swiftshader", "--ignore-gpu-blocklist"] });
  const ctx = await browser.newContext({ viewport: { width: 1360, height: 900 }, acceptDownloads: true });
  const page = await ctx.newPage();
  const errors = []; page.on("pageerror", (e) => errors.push(e.message)); page.on("console", (m) => { if (m.type() === "error") errors.push(m.text()); });
  const dialogs = []; let sayNo = false; // sayNo: answer the next "are you sure?" boxes with Cancel
  page.on("dialog", (d) => { dialogs.push(d.type() + ": " + d.message()); if (sayNo && d.type() === "confirm") return d.dismiss(); return d.accept(d.type() === "prompt" ? "renamed plate" : undefined); });
  // OpenAI stand-in for Ask Astra (the app calls api.openai.com straight from the browser)
  const PLAN = { title: "Toy table", summary: "A small table with four legs.", parts: [
    { name: "table top", role: "main", prompt: "a round wooden table top, oak, flat disc", triangles: 4000, count: 1, size_mm: [80, 6, 80], positions: [[0, 40, 0]], rotate_y: 0, notes: "sits on the legs" },
    { name: "table leg", role: "detail", prompt: "a turned wooden table leg, oak", triangles: 1200, count: 4, size_mm: [8, 40, 8], positions: [[-30, 0, -30], [30, 0, -30], [-30, 0, 30], [30, 0, 30]], rotate_y: 0, notes: "" }],
    assembly: ["Stand the four legs up.", "Put the top on the legs."], tips: ["Glue well."] };
  const openai = [];
  await ctx.route("https://api.openai.com/v1/**", async (route) => { const r = route.request(); openai.push(r.method() + " " + new URL(r.url()).pathname + " auth=" + (r.headers()["authorization"] || "")); if (r.url().endsWith("/chat/completions")) return route.fulfill({ status: 200, contentType: "application/json", headers: { "access-control-allow-origin": "*" }, body: JSON.stringify({ choices: [{ message: { content: "```json\n" + JSON.stringify(PLAN) + "\n```" } }], usage: { prompt_tokens: 300, completion_tokens: 500 } }) }); return route.fulfill({ status: 200, contentType: "application/json", headers: { "access-control-allow-origin": "*" }, body: "{}" }); });

  const vendor = []; page.on("response", (r) => { const u = new URL(r.url()); if (u.pathname.startsWith("/app/vendor/manifold/")) vendor.push(u.pathname.split("/").pop() + " " + r.status()); });
  await page.goto(origin + "/");
  const W = (ms) => page.waitForTimeout(ms);
  let n = 0, failed = 0;
  const check = async (name, fn) => { try { await fn(); n++; console.log(" ✓", name); } catch (e) { if (!process.env.M3_ALL) { console.error(" ✗", name); throw e; } failed++; console.log(" ✗", name, "—", String(e.message).split("\n")[0].slice(0, 240)); } };
  const state = () => page.evaluate(() => { const S = window.SyokMesh3D._state(), C = window.SyokMesh3DCore, P = window.SyokMesh3DPro; return { name: S.name, parts: S.hist ? S.hist.model.parts.map((p) => p.name) : null, size: S.hist ? C.modelBox(S.hist.model).size.map((v) => Math.round(v * 100) / 100) : null, ops: S.hist ? S.hist.ops.length : 0, undone: S.hist ? S.hist.undone.length : 0, note: S.note, kind: S.noteKind, selected: S.selected, shared: S.shared, source: S.source ? S.source.name : null, closed: S.hist ? S.hist.model.parts.map((p) => { const e = P.edgeStats(p); return e.open + e.nonManifold + e.degenerate + e.flipped; }) : null }; });
  const tab = async (t) => { await page.click(`.m3p-rb[data-tab="${t}"]`); await W(120); };
  const pick = async (name) => { await tab("edit"); const s = await state(); if (s.selected !== name) await page.click(`.m3p-part[data-part="${name}"]`); await W(150); assert.strictEqual((await state()).selected, name, "selected " + name); };
  const dl = async (trigger) => { const [d] = await Promise.all([page.waitForEvent("download"), trigger()]); return { name: d.suggestedFilename(), buf: fs.readFileSync(await d.path()) }; };
  const addShape = async (kind, vals = {}, at = null) => { await tab("library"); await page.click(`.m3p-tile[data-lib="${kind}"]`); await W(100); for (const [k, v] of Object.entries(vals)) await page.fill("#m3pL_" + k, String(v)); for (const [i, id] of ["m3pLx", "m3pLy", "m3pLz"].entries()) await page.fill("#" + id, at ? String(at[i]) : ""); await page.click("#m3pLgo"); await W(250); };

  await check("the Pro screen loads on top of the basic one: 7 menus, 10 panels, a Start here box, no old buttons", async () => {
    await page.waitForFunction(() => window.SyokMesh3DPro && window.SyokMesh3DPro.layout && window.SyokAstra && document.querySelector("#m3Pro"), null, { timeout: 90000 });
    const v = await page.evaluate(() => ({ menus: [...document.querySelectorAll(".m3p-mb")].map((b) => b.textContent.replace(" ▾", "")), rail: [...document.querySelectorAll(".m3p-rb")].map((b) => b.dataset.tab), start: document.querySelector("#m3Side").textContent.includes("Start here"), old: !!document.querySelector("#m3Undo") }));
    assert.deepStrictEqual(v.menus, ["File", "Edit", "Add", "Tools", "Generate", "Export", "View"]); assert.deepStrictEqual(v.rail, ["edit", "look", "tools", "library", "animate", "check", "astra", "generate", "team", "export"]); assert.ok(v.start && !v.old);
  });

  await check("the cutting engine (Manifold) arrives from this site's own vendor folder as soon as 3D Studio is on screen", async () => {
    await page.waitForFunction(() => window.SyokMesh3DPro.engineState === "ready", null, { timeout: 30000 });
    assert.strictEqual(await page.evaluate(() => window.SyokMesh3DPro.engineName()), "manifold"); assert.deepStrictEqual(vendor.sort(), ["manifold.js 200", "manifold.wasm 200"], "exactly its two files were fetched, once each");
    assert.strictEqual(await page.evaluate(async () => (await window.SyokMesh3DPro.engine()) === true && window.SyokMesh3DPro.engine() === window.SyokMesh3DPro.engine()), true, "asking again does not load it again");
  });

  await check("New project: a 120 × 4 × 120 mm base plate, drawn by WebGL", async () => {
    await page.click('#m3Side .m3p-tile[data-act="new"]'); await page.waitForFunction(() => document.querySelector("#m3View canvas"), null, { timeout: 90000 }); await W(600);
    const s = await state(); assert.deepStrictEqual(s.parts, ["base plate"]); assert.deepStrictEqual(s.size, [120, 4, 120]); assert.ok(/New project/.test(s.note));
    assert.ok((await page.textContent(".m3-hud")).includes("120 × 4 × 120 mm"));
    const px = await page.evaluate(() => { const c = document.querySelector("#m3View canvas"), t = document.createElement("canvas"); t.width = c.width; t.height = c.height; const x = t.getContext("2d"); x.drawImage(c, 0, 0); const d = x.getImageData(0, 0, t.width, t.height).data; let lit = 0; for (let i = 3; i < d.length; i += 4) if (d[i] > 0) lit++; return lit; });
    assert.ok(px > 2000, "the plate is really drawn (" + px + " pixels)");
  });

  await check("Library: every shape can be added with its form; each one arrives as a clean closed solid", async () => {
    const kinds = ["rounded_box", "gear", "nut", "bolt", "tube", "torus", "pyramid", "star", "stairs", "text", "box", "cylinder", "sphere", "cone"];
    for (const k of kinds) await addShape(k, k === "text" ? { text: "SYOK" } : {});
    const s = await state(); assert.strictEqual(s.parts.length, 15); assert.deepStrictEqual(s.closed, new Array(15).fill(0), "every part is a clean closed solid: " + JSON.stringify(s.parts.map((p, i) => p + ":" + s.closed[i])));
    assert.ok(s.parts.includes("rounded box") && s.parts.includes("text") && s.parts.includes("stairs")); assert.strictEqual(s.selected, "cone", "the newest shape is selected");
  });

  await check("Print check passes for the studio's own shapes (stairs and 3D text used to be reported as “not a clean solid”)", async () => {
    await page.evaluate(() => window.SyokMesh3DPro._act("floor")); await tab("check"); await page.selectOption("#m3pBed", "300,300,400"); await page.click("#m3pChk");
    await page.waitForFunction(() => window.SyokMesh3DPro._st.check, null, { timeout: 60000 }); await W(200);
    const r = await page.evaluate(() => window.SyokMesh3DPro._st.check);
    assert.deepStrictEqual(r.issues.filter((i) => i.level === "error"), [], "no errors"); assert.deepStrictEqual(r.issues.filter((i) => /stairs|text/.test(i.part || "")), [], "nothing reported for stairs or text");
    assert.ok((await page.textContent("#m3Side")).includes("Ready to print") || r.warnings > 0, "the panel shows the result");
  });

  await check("start again; Exact size sets a part to typed millimetres (keep proportions on and off)", async () => {
    await page.evaluate(() => window.SyokMesh3DPro._act("new")); await W(300); await addShape("gear", { teeth: 12, radius: 20, thickness: 6, bore: 3 }, [0, 4, 0]);
    const gearSize = () => page.evaluate(() => { const S = window.SyokMesh3D._state(), C = window.SyokMesh3DCore; return C.partBox(S.hist.model.parts.find((p) => p.name === "gear")).size.map((v) => Math.round(v * 100) / 100); });
    await pick("gear"); const b0 = await gearSize(); assert.strictEqual(b0[1], 6); // a 12-tooth gear of radius 20 measures a little under 40 mm across (its teeth do not point straight along x)
    await page.fill("#m3pH", "12"); await page.click("#m3pSize"); await W(250);
    let b = await gearSize(); assert.deepStrictEqual(b, [Math.round(b0[0] * 200) / 100, 12, Math.round(b0[2] * 200) / 100], "height 6 → 12 with proportions kept doubles the gear");
    await page.uncheck("#m3pLock"); await page.fill("#m3pW", "40"); await page.click("#m3pSize"); await W(250);
    b = await gearSize(); assert.deepStrictEqual(b, [40, 12, Math.round(b0[2] * 200) / 100], "width alone, proportions off: exactly 40 mm");
    await page.keyboard.press("Control+z"); await page.keyboard.press("Control+z"); await W(250); assert.strictEqual((await state()).ops, 1, "Ctrl+Z twice undoes both size changes"); await page.keyboard.press("Control+y"); await W(200); assert.strictEqual((await state()).ops, 2, "Ctrl+Y redoes one");
    await page.keyboard.press("Control+z"); await W(200);
  });

  await check("Tools → Hole: a round hole through the base plate leaves one clean closed solid, and says so", async () => {
    await pick("base plate"); await tab("tools"); await page.fill("#m3pHr", "5"); await page.fill("#m3pHx", "40"); await page.fill("#m3pHz", "40"); await page.click("#m3pHgo"); await W(400);
    const s = await state(); assert.strictEqual(s.kind, "ok", s.note); assert.ok(/Cut a round hole/.test(s.note)); assert.deepStrictEqual(s.closed, [0, 0]);
    const vol = await page.evaluate(() => { const S = window.SyokMesh3D._state(); return window.SyokMesh3DPro.volumeOf(S.hist.model.parts[0]); }); assert.ok(Math.abs(vol - (57600 - 20 * 25 * Math.sin(Math.PI / 20) * 4)) < 1, "the hole removed exactly a 40-sided cylinder of radius 5 (" + vol + ")");
  });

  await check("Tools → Combine: the gear sitting on the plate joins into one part that passes the print check", async () => {
    await pick("base plate"); await tab("tools"); await page.click('details[data-acc="combine"] > summary'); await W(100); await page.selectOption("#m3pBw", "gear"); await page.selectOption("#m3pBm", "union"); await page.click("#m3pBgo"); await W(600);
    const s = await state(); assert.deepStrictEqual(s.parts, ["base plate"]); assert.strictEqual(s.kind, "ok", s.note); assert.ok(/Joined base plate and gear/.test(s.note)); assert.deepStrictEqual(s.closed, [0]);
    await tab("check"); await page.click("#m3pChk"); await page.waitForFunction(() => window.SyokMesh3DPro._st.check, null, { timeout: 60000 }); await W(150);
    const r = await page.evaluate(() => window.SyokMesh3DPro._st.check); assert.strictEqual(r.ok, true, JSON.stringify(r.issues)); assert.ok((await page.textContent("#m3Side")).includes("Ready to print"));
  });

  await check("a cut that leaves gaps is reported honestly instead of “ready for printing”", async () => {
    await page.evaluate(async () => { const C = window.SyokMesh3DCore, g = C.boxGeom(30, 30, 30), open = C.newPart("open box", g.pos, g.idx.slice(0, 30)); const S = window.SyokMesh3D._state(); S.hist = C.makeHistory({ parts: [open] }); S.name = "open box"; S.selected = "open box"; S.source = null; S.shared = null; window.SyokMesh3D.api().render(); });
    await W(300); await tab("tools"); await page.fill("#m3pHr", "4"); await page.fill("#m3pHx", ""); await page.fill("#m3pHz", ""); await page.click("#m3pHgo"); await W(400);
    const s = await state(); assert.strictEqual(s.kind, "err", s.note); assert.ok(/not one closed solid/.test(s.note), s.note);
  });

  await check("Look: a ready-made material and a colour; Edit history: remove one step; rename", async () => {
    await page.evaluate(() => window.SyokMesh3DPro._act("new")); await W(300); await addShape("rounded_box", {}, [0, 4, 0]);
    await tab("look"); await page.click('[data-preset="gold"]'); await W(200);
    let p = await page.evaluate(() => { const S = window.SyokMesh3D._state(), q = S.hist.model.parts.find((x) => x.name === "rounded box"); return [q.metal, window.SyokMesh3DCore.rgbToHex(q.color)]; }); assert.deepStrictEqual(p, [1, "#d4af37"]);
    await tab("look"); await page.fill("#m3pCol", "#ff0000"); await page.click("#m3pColGo"); await W(200);
    assert.strictEqual(await page.evaluate(() => window.SyokMesh3DCore.rgbToHex(window.SyokMesh3D._state().hist.model.parts[1].color)), "#ff0000");
    await tab("edit"); assert.strictEqual(await page.locator(".m3p-step").count(), 3); await page.click('[data-rm="1"]'); await W(250); // remove the gold step
    p = await page.evaluate(() => { const S = window.SyokMesh3D._state(), q = S.hist.model.parts[1]; return [S.hist.ops.length, q.metal, window.SyokMesh3DCore.rgbToHex(q.color)]; }); assert.deepStrictEqual(p, [2, 0.1, "#ff0000"], "the gold step is gone, the red one stays");
    await pick("base plate"); await page.click("#m3pRen"); await W(250); assert.ok((await state()).parts.includes("renamed plate")); await page.keyboard.press("Control+z"); await W(200);
  });

  let glb = null;
  await check("Export: GLB, STL, 3MF, OBJ, PLY, Blender and a screenshot are real files", async () => {
    await pick("rounded box"); await tab("animate"); await page.selectOption("#m3pAp", "rotate"); await page.fill("#m3pAt", "360"); await page.fill("#m3pAd", "2"); await page.click("#m3pAgo"); await W(250);
    await tab("export");
    glb = await dl(() => page.click('#m3Side [data-act="x:glb"]')); assert.ok(glb.name.endsWith(".glb") && glb.buf.slice(0, 4).toString() === "glTF" && glb.buf.length > 1000);
    const jsonLen = glb.buf.readUInt32LE(12), gj = JSON.parse(glb.buf.slice(20, 20 + jsonLen).toString()); assert.deepStrictEqual(gj.nodes.map((x) => x.extras && x.extras.syokName), ["base plate", "rounded box"], "each part's exact name travels in the file");
    const stl = await dl(() => page.click('#m3Side [data-act="x:stl"]')); assert.strictEqual(stl.buf.length, 84 + stl.buf.readUInt32LE(80) * 50);
    const mf = await dl(() => page.click('#m3Side [data-act="x:3mf"]')); assert.strictEqual(mf.buf.slice(0, 2).toString(), "PK"); assert.ok(mf.buf.toString("latin1").includes('unit="millimeter"'));
    const obj = await dl(() => page.click('#m3Side [data-act="x:obj"]')); assert.ok(obj.buf.toString().includes("o rounded_box"));
    const ply = await dl(() => page.click('#m3Side [data-act="x:ply"]')); assert.ok(ply.buf.toString().startsWith("ply\nformat ascii 1.0"));
    const shot = await dl(() => page.click('#m3Side [data-act="x:shot"]')); assert.strictEqual(shot.buf.slice(1, 4).toString(), "PNG"); assert.ok(shot.buf.length > 3000);
    const two = []; const onDl = (d) => two.push(d.suggestedFilename()); page.on("download", onDl); await page.click('#m3Side [data-act="x:blender"]'); await W(1500); page.off("download", onDl);
    assert.ok(two.some((x) => x.endsWith(".glb")) && two.some((x) => /^import_.*\.py$/.test(x)), "Blender hand-off saves the model and the script: " + two.join(", "));
  });

  await check("the downloaded GLB opens again with the exact part names (“rounded box”, not “rounded_box”) and the same size", async () => {
    const before = await state();
    await page.evaluate(async (b64) => { const bin = Uint8Array.from(atob(b64), (c) => c.charCodeAt(0)); await window.SyokMesh3D.openFile(new File([bin], "back.glb", { type: "model/gltf-binary" })); }, glb.buf.toString("base64")); await W(400);
    const s = await state(); assert.deepStrictEqual(s.parts, ["base plate", "rounded box"]); assert.deepStrictEqual(s.size, before.size);
  });

  await check("the exported web page really animates a part whose name has a space (it used to look for “rounded box” and find only “rounded_box”)", async () => {
    await page.evaluate(() => { const S = window.SyokMesh3D._state(), C = window.SyokMesh3DCore; window.SyokMesh3DPro._act("new"); S.hist.apply([{ op: "add_model", kind: "rounded_box", x: 0, y: 4, z: 0 }, { op: "add_model", kind: "gear", x: 50, y: 4, z: 0 }, { op: "animate", target: { part: "rounded box" }, prop: "rotate", axis: "y", to: 360, duration: 2, loop: true }, { op: "animate", target: { part: "gear" }, prop: "move", axis: "y", to: 20, duration: 2, loop: true, pingpong: true }]); window.SyokMesh3D.api().afterEdit(""); });
    await W(300); await tab("animate"); const html = await dl(() => page.click("#m3pEmbed")); assert.ok(html.name.endsWith(".html")); tripo.embed = html.buf.toString();
    const p2 = await ctx.newPage(); const errs2 = []; p2.on("pageerror", (e) => errs2.push(e.message));
    // watch the page from outside: every time it looks a part up in its animation list, and every matrix it gives a mesh
    await p2.addInitScript(() => { window.__finds = []; const f = Array.prototype.find; Array.prototype.find = function (...a) { const r = f.apply(this, a); if (this.length && this[0] && typeof this[0] === "object" && "anim" in this[0] && "name" in this[0]) window.__finds.push(r ? r.name : null); return r; }; });
    await p2.goto(origin + "/embed.html"); await p2.waitForFunction(() => window.__finds.length >= 3, null, { timeout: 90000 }); await p2.waitForTimeout(800);
    const finds = await p2.evaluate(() => window.__finds); assert.deepStrictEqual(finds.slice(0, 3).sort(), ["base plate", "gear", "rounded box"], "every part of the file was matched to its entry: " + JSON.stringify(finds));
    const lit = await p2.evaluate(() => { const c = document.querySelector("canvas"), t = document.createElement("canvas"); t.width = c.width; t.height = c.height; return c.width > 0; }); assert.ok(lit); assert.deepStrictEqual(errs2, [], "the exported page runs without errors");
    await p2.close();
  });

  await check("Share after New project sends the NEW project, not the file that was open before; opening it back replays every edit", async () => {
    await page.evaluate(async () => { const C = window.SyokMesh3DCore, g = C.boxGeom(10, 20, 30); await window.SyokMesh3D.openFile(new File([C.toOBJ({ parts: [C.newPart("old mug", g.pos, g.idx)] })], "old-mug.obj", { type: "text/plain" })); });
    await W(300); assert.strictEqual((await state()).source, "old-mug.obj");
    await page.evaluate(() => window.SyokMesh3DPro._act("new")); await W(300); assert.strictEqual((await state()).source, null, "a new project has no source file");
    await addShape("rounded_box", {}, [0, 4, 0]); await tab("look"); await page.click('[data-preset="gold"]'); await W(200);
    await pick("base plate"); await tab("look"); await page.fill("#m3pCol", "#00ff00"); await page.click("#m3pColGo"); await W(200);
    await tab("export"); await page.click('#m3Side [data-act="share"]'); await page.waitForFunction(() => /Shared with the team/.test(window.SyokMesh3D._state().note), null, { timeout: 20000 });
    const R = await page.evaluate(() => ({ start: window.__room.starts.at(-1), id: Object.keys(window.__room.models).at(-1), chat: window.__room.chat.at(-1) }));
    assert.strictEqual(R.start.file, "New project.glb", "the uploaded file is the new project"); assert.strictEqual(R.start.mime, "model/gltf-binary"); assert.strictEqual(R.start.name, "New project"); assert.ok(R.chat.includes("#3d:" + R.id));
    const first4 = await page.evaluate((id) => atob(window.__room.chunks[id + ":0"].slice(0, 8)).slice(0, 4), R.id); assert.strictEqual(first4, "glTF", "and it really is a GLB, not the old OBJ text");
    await page.evaluate(() => { const S = window.SyokMesh3D._state(); S.hist = null; S.shared = null; S.name = ""; }); await page.evaluate((id) => window.SyokMesh3D.openShared(id), R.id);
    await page.waitForFunction(() => /Opened “/.test(window.SyokMesh3D._state().note), null, { timeout: 20000 }); await W(200);
    const s = await state(); assert.deepStrictEqual(s.parts, ["base plate", "rounded box"], "exact names after the round trip"); assert.strictEqual(s.ops, 3, "all three saved edits were replayed"); assert.ok(!/could not be replayed/.test(s.note), s.note);
    const look = await page.evaluate(() => { const S = window.SyokMesh3D._state(), C = window.SyokMesh3DCore; return S.hist.model.parts.map((p) => [C.rgbToHex(p.color), p.metal]); }); assert.deepStrictEqual(look, [["#00ff00", 0.1], ["#d4af37", 1]], "green plate, gold box");
  });

  await check("a model shared BEFORE this fix (its GLB has no exact names: “base_plate”) still opens and replays edits that say “base plate”", async () => {
    const id = await page.evaluate(async () => {
      const t = await window.SyokMesh3D.api().three(), scene = new t.Scene(), mk = (name, y) => { const m = new t.Mesh(new t.BoxGeometry(0.05, 0.01, 0.05), new t.MeshStandardMaterial({ color: 0x888888 })); m.name = name; m.position.y = y; scene.add(m); };
      mk("base plate", 0); mk("rounded box", 0.03); // names with spaces, written the old way: no extras
      const buf = await new Promise((res, rej) => new t.GLTFExporter().parse(scene, res, rej, { binary: true })); const u = new Uint8Array(buf); let s = ""; for (let i = 0; i < u.length; i += 0x8000) s += String.fromCharCode.apply(null, u.subarray(i, i + 0x8000));
      const R = window.__room, id = "old1"; R.models[id] = { id, name: "Old share", file: "Old share.glb", mime: "model/gltf-binary", size: u.length, chunks: 1, ready: true, createdBy: "Tester", versions: [{ v: 1, by: "Tester", note: "", ops: [{ op: "color", target: { part: "base plate" }, hex: "#0000ff" }, { op: "move", target: { part: "rounded box" }, y: 5 }, { op: "boolean", target: { part: "base plate" }, mode: "union", with: "rounded box", keep_tool: true }] }] }; R.chunks[id + ":0"] = btoa(s); return id;
    });
    await page.evaluate((x) => window.SyokMesh3D.openShared(x), id); await page.waitForFunction(() => /Opened “Old share”/.test(window.SyokMesh3D._state().note) || /could not be replayed/.test(window.SyokMesh3D._state().note), null, { timeout: 20000 }); await W(200);
    const s = await state(); assert.deepStrictEqual(s.parts, ["base_plate", "rounded_box"], "an old file keeps the names it has"); assert.strictEqual(s.ops, 3, "but all three saved edits found their parts: " + s.note);
    assert.strictEqual(await page.evaluate(() => window.SyokMesh3DCore.rgbToHex(window.SyokMesh3D._state().hist.model.parts[0].color)), "#0000ff");
  });

  await check("Measure: two taps on the model give a distance in millimetres", async () => {
    await page.evaluate(() => window.SyokMesh3DPro._act("new")); await W(400); await page.evaluate(() => window.SyokMesh3DPro._act("v:cam")); await page.evaluate(() => window.SyokMesh3DPro._act("tool:measure")); await W(300);
    const box = await page.locator("#m3View canvas").boundingBox(), cx = box.x + box.width / 2, cy = box.y + box.height / 2;
    await page.mouse.click(cx - 30, cy); await W(150); assert.ok((await page.textContent("#m3Meas")).includes("second point")); await page.mouse.click(cx + 30, cy); await W(200);
    const mm = parseFloat(((await page.textContent("#m3Meas")).match(/([\d.]+) mm/) || [])[1]); assert.ok(mm > 5 && mm < 170, "a sensible distance across the 120 mm plate: " + mm);
    await page.keyboard.press("Escape"); await W(100);
  });

  await check("the 3D view stops drawing while 3D Studio is closed and starts again when it opens", async () => {
    // Counted in frames the browser offers, not in seconds, so a slow machine cannot make this pass or fail by accident:
    // watch(n) lets the browser offer n animation frames and reports how many of them the studio actually drew.
    const watch = (frames) => page.evaluate(async (want) => { const V = window.SyokMesh3D.api().V; let drawn = 0, offered = 0; const r = V.renderer.render; V.renderer.render = function (...a) { drawn++; return r.apply(this, a); }; await new Promise((res) => { const tick = () => { if (++offered >= want) res(); else requestAnimationFrame(tick); }; requestAnimationFrame(tick); }); V.renderer.render = r; return { drawn, offered }; }, frames);
    const open1 = await watch(12); await page.evaluate(() => document.getElementById("sheet-mesh").classList.remove("open")); const closed = await watch(12);
    await page.evaluate(() => document.getElementById("sheet-mesh").classList.add("open")); const open2 = await watch(12);
    assert.ok(open1.drawn >= 10, "open: drawn on (nearly) every one of 12 frames — " + JSON.stringify(open1)); assert.deepStrictEqual(closed, { drawn: 0, offered: 12 }, "closed: 12 frames offered, none drawn"); assert.ok(open2.drawn >= 10, "open again: drawing resumed — " + JSON.stringify(open2));
  });

  await check("Generate → Tripo: “Check key” reaches the Worker route with the key and shows the credits", async () => {
    await tab("generate"); await page.fill("#m3pTkey", "tsk_test1234567890"); await page.click("#m3pTchk"); await page.waitForFunction(() => /Key works/.test(document.querySelector("#m3pTmsg").textContent), null, { timeout: 15000 });
    assert.ok((await page.textContent("#m3pTmsg")).includes("Credits left: 300")); assert.ok(tripo.calls.includes("GET balance key=tsk_test1234567890"));
  });

  await check("Ask Astra: a plan from the idea (OpenAI stand-in), every part built with Tripo (Worker stand-in), then assembled at the planned sizes", async () => {
    // a small GLB for the Tripo stand-in to hand back, made by the studio itself
    await page.evaluate(async () => { const a = window.SyokMesh3D.api(), C = a.C, g = C.boxGeom(20, 30, 20), buf = await window.SyokMesh3DPro.glb(a, { parts: [C.newPart("blob", g.pos, g.idx)] }); await fetch("/fixture.glb", { method: "POST", body: buf }); });
    await tab("astra"); await page.fill("#astKey", "sk-test_1234567890abcd"); await page.click("#astTest"); await page.waitForFunction(() => /Key works/.test(document.querySelector("#astMsg").textContent), null, { timeout: 15000 });
    await page.fill("#astIdea", "a small wooden table"); await page.click("#astPlan"); await page.waitForFunction(() => window.SyokAstra._st.plan, null, { timeout: 20000 }); await W(200);
    const plan = await page.evaluate(() => window.SyokAstra._st.plan); assert.strictEqual(plan.title, "Toy table"); assert.deepStrictEqual(plan.parts.map((p) => [p.name, p.count, p.size]), [["table top", 1, [80, 6, 80]], ["table leg", 4, [8, 40, 8]]]);
    assert.ok(openai.some((x) => x === "POST /v1/chat/completions auth=Bearer sk-test_1234567890abcd"), "the plan request went to OpenAI with the user's own key");
    assert.ok((await page.textContent("#astPlanBox")).includes("table leg") && (await page.textContent("#astPlanBox")).includes("Stand the four legs up."));
    await page.fill("#astTripo", "tsk_test1234567890"); await page.click('[data-ast="all"]'); await page.waitForFunction(() => window.SyokAstra._st.assembled === true, null, { timeout: 60000 }); await W(300);
    assert.deepStrictEqual(tripo.tasks.slice(-2).map((x) => [x.type, x.prompt]), [["text_to_model", "a round wooden table top, oak, flat disc"], ["text_to_model", "a turned wooden table leg, oak"]], "one Tripo job per part; the four legs reuse one");
    const s = await state(); assert.deepStrictEqual(s.parts, ["table top", "table leg 1", "table leg 2", "table leg 3", "table leg 4"]); assert.strictEqual(s.name, "Toy table"); assert.strictEqual(s.source, null);
    const sz = await page.evaluate(() => { const S = window.SyokMesh3D._state(), C = window.SyokMesh3DCore; return S.hist.model.parts.map((p) => { const b = C.partBox(p); return [Math.round(b.size[1] * 10) / 10, Math.round(b.min[1] * 10) / 10]; }); });
    assert.deepStrictEqual(sz[0], [6, 40], "the top is 6 mm thick and sits at 40 mm"); assert.deepStrictEqual(sz[1], [12, 0], "a leg fits inside its 8 × 40 × 8 mm box (the stand-in shape is 20 × 30 × 20, so 8 × 12 × 8) and stands on the floor");
    await tab("astra"); const hint = await page.evaluate(() => { window.SyokAstra.scan(); const b = document.querySelector("#astPlan"); return b && b.getAttribute("data-hint"); }); assert.ok(/Ask GPT-6 Astra/.test(hint || ""), "buttons carry a plain-words description");
  });

  await check("Sculpt: one brush stroke changes the model exactly once, and Undo takes it back completely (the live preview used to write into the model itself)", async () => {
    await page.evaluate(() => window.SyokMesh3DPro._act("new")); await W(400); await addShape("rounded_box", { width: 60, height: 30, depth: 60 }, [0, 4, 0]); await pick("rounded box");
    await page.evaluate(() => window.SyokMesh3DPro._act("v:cam")); await page.evaluate(() => window.SyokMesh3DPro._act("tool:sculpt")); await W(300);
    const snap = () => page.evaluate(() => { const S = window.SyokMesh3D._state(), p = S.hist.model.parts.find((q) => q.name === "rounded box"); return { ops: S.hist.ops.length, pos: Array.from(p.pos) }; });
    const before = await snap(), box = await page.locator("#m3View canvas").boundingBox(), cx = box.x + box.width / 2, cy = box.y + box.height / 2;
    // while the brush is down: the model must still be exactly what it was (the preview lives in the picture only)
    await page.mouse.move(cx - 25, cy); await page.mouse.down(); await page.mouse.move(cx - 5, cy + 3, { steps: 6 }); await page.mouse.move(cx + 25, cy - 4, { steps: 8 }); await W(100);
    const during = await snap(); assert.strictEqual(during.ops, before.ops, "no step is stored until the brush is lifted"); assert.deepStrictEqual(during.pos, before.pos, "mid-stroke the model itself is untouched");
    const shownMoved = await page.evaluate(() => { const a = window.SyokMesh3D.api(), S = a.S, p = S.hist.model.parts.find((q) => q.name === "rounded box"), m = a.V.meshes.find((q) => q.userData.part === "rounded box"), arr = m.geometry.getAttribute("position").array; let d = 0; for (let i = 0; i < arr.length; i++) d = Math.max(d, Math.abs(arr[i] - p.pos[i])); return { d, shares: arr === p.pos }; });
    assert.ok(shownMoved.d > 0.01 && !shownMoved.shares, "but the picture already shows the stroke: " + JSON.stringify(shownMoved));
    await page.mouse.up(); await W(400);
    const r = await page.evaluate((b) => { const S = window.SyokMesh3D._state(), C = window.SyokMesh3DCore, p = S.hist.model.parts.find((q) => q.name === "rounded box"), ops = S.hist.ops.slice(b.ops);
      // what the stored steps give when applied ONCE to the model as it was before the stroke
      const start = { parts: S.hist.model.parts.map((q) => q.name === "rounded box" ? { ...q, pos: new Float32Array(b.pos), idx: new Uint32Array(q.idx), color: [...q.color] } : C.cloneModel({ parts: [q] }).parts[0]) }, want = C.applyOps(start, ops).parts.find((q) => q.name === "rounded box");
      let d = 0, moved = 0; for (let i = 0; i < p.pos.length; i++) { d = Math.max(d, Math.abs(p.pos[i] - want.pos[i])); moved = Math.max(moved, Math.abs(p.pos[i] - b.pos[i])); } return { kinds: ops.map((o) => o.op), dabs: ops.reduce((n, o) => n + o.dabs.length, 0), d, moved, note: S.note }; }, before);
    assert.ok(r.kinds.length >= 1 && r.kinds.every((k) => k === "sculpt") && r.dabs >= 2, "the stroke is stored as sculpt steps: " + JSON.stringify(r)); assert.ok(r.moved > 0.05, "it moved the surface: " + r.moved);
    assert.ok(r.d < 1e-6, "the model equals the stored steps applied once — not twice (difference " + r.d + " mm)");
    for (let i = 0; i < r.kinds.length; i++) await page.keyboard.press("Control+z"); await W(300);
    const after = await snap(); assert.strictEqual(after.ops, before.ops); assert.deepStrictEqual(after.pos, before.pos, "Undo gives back exactly the model from before the stroke");
    // a stroke the browser takes away half-way (pointercancel) is dropped: no step, and the picture goes back to the model
    await page.mouse.move(cx - 20, cy); await page.mouse.down(); await page.mouse.move(cx + 10, cy + 2, { steps: 6 }); await W(80);
    await page.evaluate(() => document.querySelector("#m3View canvas").dispatchEvent(new PointerEvent("pointercancel", { bubbles: true, pointerId: 1 }))); await W(200); await page.mouse.up(); await W(200);
    const c = await page.evaluate(() => { const a = window.SyokMesh3D.api(), p = a.S.hist.model.parts.find((q) => q.name === "rounded box"), arr = a.V.meshes.find((q) => q.userData.part === "rounded box").geometry.getAttribute("position").array; let d = 0; for (let i = 0; i < arr.length; i++) d = Math.max(d, Math.abs(arr[i] - p.pos[i])); return { ops: a.S.hist.ops.length, d }; });
    assert.deepStrictEqual(c, { ops: before.ops, d: 0 }, "cancelled stroke: nothing stored, nothing left on screen"); assert.deepStrictEqual((await snap()).pos, before.pos);
    await page.keyboard.press("Escape"); await W(100);
  });

  await check("a shared model with one saved edit that no longer applies still opens: the other edits are replayed and the note says how many were left out", async () => {
    const id = await page.evaluate(async () => { const C = window.SyokMesh3DCore, a = window.SyokMesh3D.api(), g = C.boxGeom(40, 10, 40), buf = await a.toGlb({ parts: [C.newPart("lid", g.pos, g.idx)] }), u = new Uint8Array(buf); let s = ""; for (let i = 0; i < u.length; i += 0x8000) s += String.fromCharCode.apply(null, u.subarray(i, i + 0x8000));
      const R = window.__room, id = "part1"; R.models[id] = { id, name: "Lid", file: "Lid.glb", mime: "model/gltf-binary", size: u.length, chunks: 1, ready: true, createdBy: "Tester", versions: [{ v: 1, by: "Tester", note: "", ops: [{ op: "color", target: { part: "lid" }, hex: "#ff0000" }, { op: "move", target: { part: "a part that was renamed away" }, y: 5 }, { op: "resize", target: { part: "lid" }, axis: "y", mm: 20, uniform: false }] }] }; R.chunks[id + ":0"] = btoa(s); return id; });
    await page.evaluate((x) => window.SyokMesh3D.openShared(x), id); await page.waitForFunction(() => /Opened “Lid”/.test(window.SyokMesh3D._state().note), null, { timeout: 20000 }); await W(200);
    const s = await state(), extra = await page.evaluate(() => { const S = window.SyokMesh3D._state(), C = window.SyokMesh3DCore; return { replay: S.replay, kind: S.noteKind, hex: C.rgbToHex(S.hist.model.parts[0].color) }; });
    assert.strictEqual(s.ops, 2, "the two edits that still apply were replayed"); assert.deepStrictEqual([s.size[1], extra.hex], [20, "#ff0000"], "red, and 20 mm high");
    assert.strictEqual(extra.replay.left, 1); assert.strictEqual(extra.replay.of, 3); assert.ok(/1 of its 3 saved edits could not be replayed/.test(s.note) && extra.kind === "err", "the note says so, as a warning: " + s.note);
    // Saving a new version now would leave that edit out for everyone: the studio asks first. "Cancel" saves nothing; "OK" saves the two edits.
    const versions = () => page.evaluate((x) => window.__room.models[x].versions.map((v) => v.ops.length), id);
    dialogs.length = 0; sayNo = true; await tab("export"); await page.click('#m3Side [data-act="share"]'); await W(500); sayNo = false;
    assert.ok(dialogs.length === 1 && /^confirm: 1 saved edit of this model could not be replayed/.test(dialogs[0]) && /Save anyway\?$/.test(dialogs[0]), "asked first: " + JSON.stringify(dialogs)); assert.deepStrictEqual(await versions(), [3], "Cancel: nothing was saved"); assert.strictEqual((await state()).note, "Not saved.");
    dialogs.length = 0; await page.click('#m3Side [data-act="share"]'); await page.waitForFunction(() => /Saved version 2/.test(window.SyokMesh3D._state().note), null, { timeout: 20000 });
    assert.deepStrictEqual(dialogs.map((d) => d.split(":")[0]), ["confirm", "prompt"]); assert.deepStrictEqual(await versions(), [3, 2], "OK: version 2 holds the two edits; version 1 still holds all three");
  });

  await check("an edit list saved before 10 Dec 2026 that cuts a part and then splits it into pieces opens with a warning that the pieces may be numbered differently; one made now does not", async () => {
    const open = async (id, v) => { await page.evaluate(async ([id, v]) => { const C = window.SyokMesh3DCore, a = window.SyokMesh3D.api(), g = C.boxGeom(40, 10, 40), buf = await a.toGlb({ parts: [C.newPart("lid", g.pos, g.idx)] }), u = new Uint8Array(buf); let s = ""; for (let i = 0; i < u.length; i += 0x8000) s += String.fromCharCode.apply(null, u.subarray(i, i + 0x8000));
        const split = { op: "split_pieces", target: { part: "lid" } }; if (v) split.v = v; const R = window.__room; R.models[id] = { id, name: id, file: id + ".glb", mime: "model/gltf-binary", size: u.length, chunks: 1, ready: true, createdBy: "Tester", versions: [{ v: 1, by: "Tester", note: "", ops: [{ op: "hole", target: { part: "lid" }, shape: "box", width: 4, height: 30, depth: 60 }, split, { op: "color", target: { part: "lid piece 1" }, hex: "#00ff00" }] }] }; R.chunks[id + ":0"] = btoa(s); }, [id, v]);
      await page.evaluate((x) => window.SyokMesh3D.openShared(x), id); await page.waitForFunction((x) => new RegExp("Opened “" + x + "”").test(window.SyokMesh3D._state().note), id, { timeout: 20000 }); await W(200); return state(); };
    const old = await open("oldcut"); assert.deepStrictEqual(old.parts, ["lid piece 1", "lid piece 2"]); assert.strictEqual(old.ops, 3, "every edit replayed");
    assert.ok(/may be numbered differently now/.test(old.note) && !/could not be replayed/.test(old.note), old.note); assert.strictEqual(await page.evaluate(() => window.SyokMesh3D._state().noteKind), "err");
    const now = await open("newcut", 2); assert.strictEqual(now.ops, 3); assert.ok(!/numbered differently/.test(now.note), "a list made now gets no such warning: " + now.note);
    await tab("edit"); const steps = await page.evaluate(() => [...document.querySelectorAll(".m3p-step span")].map((e) => e.textContent)); assert.strictEqual(steps.length, 3); assert.ok(steps.every((t) => !/\bv 2\b/.test(t)), "the internal version mark is not shown in the edit history: " + JSON.stringify(steps));
  });

  await check("40 holes of mixed shapes drilled into one block, in the real page: closed after every hole, and the print check passes", async () => {
    await page.evaluate(() => window.SyokMesh3DPro._act("new")); await W(400);
    const r = await page.evaluate(() => { const M = window.SyokMesh3D, P = window.SyokMesh3DPro, C = window.SyokMesh3DCore, S = M._state(), a = M.api(), blk = () => S.hist.model.parts.find((p) => p.name === "block");
      S.hist.apply(C.stampNew([{ op: "add_model", kind: "rounded_box", name: "block", width: 100, height: 25, depth: 60 }])); const c = C.partBox(blk()).center; let seed = 1, bad = 0, v0 = P.volumeOf(blk()), falls = true; const rnd = () => (seed = (seed * 1103515245 + 12345) % 2147483648) / 2147483648, t0 = performance.now();
      for (let i = 0; i < 40; i++) { const q = rnd(); S.hist.apply(C.stampNew([{ op: "hole", target: { part: "block" }, shape: q < 0.5 ? "cylinder" : q < 0.8 ? "box" : "sphere", radius: 1 + rnd() * 4, width: 2 + rnd() * 8, height: 2 + rnd() * 8, depth: 2 + rnd() * 8, axis: ["x", "y", "z"][Math.floor(rnd() * 3)], x: c[0] + (rnd() - 0.5) * 90, y: c[1] + (rnd() - 0.5) * 20, z: c[2] + (rnd() - 0.5) * 50 }]));
        const e = P.edgeStats(blk()); if (e.open + e.nonManifold + e.degenerate + e.flipped) bad++; const v1 = P.volumeOf(blk()); if (!(v1 < v0 + 1e-6)) falls = false; v0 = v1; }
      a.afterEdit(""); return { bad, falls, ops: S.hist.ops.length, tris: blk().idx.length / 3, ms: Math.round(performance.now() - t0), issues: P.printCheck({ parts: [blk()] }).issues.filter((i) => i.level !== "info").length, engine: P.engineName() }; });
    assert.strictEqual(r.engine, "manifold"); assert.deepStrictEqual([r.bad, r.falls, r.ops, r.issues], [0, true, 41, 0], JSON.stringify(r)); assert.ok(r.tris < 30000, "triangles: " + r.tris);
  });

  // Two more visits, each in a fresh tab: the engine arriving late, and the engine not arriving at all.
  const held = () => { let letIn; const gate = new Promise((r) => { letIn = r; }); return { letIn, hold: (pg) => pg.route("**/app/vendor/manifold/manifold.wasm", async (route) => { await gate; await route.continue(); }) }; }; // the engine's big file, held back until letIn()
  await page.evaluate(() => document.getElementById("sheet-mesh").classList.remove("open")); // the first tab stops drawing, so the visits below have the machine to themselves
  const visit = async (setup) => {
    const pg = await ctx.newPage(), thrown = [], seen = []; pg.on("pageerror", (e) => thrown.push(e.message)); pg.on("crash", () => seen.push("CRASHED")); pg.on("console", (m) => { if (m.type() === "error") seen.push("console: " + m.text().slice(0, 200)); }); pg.on("framenavigated", (f) => { if (f === pg.mainFrame()) seen.push("navigated: " + f.url()); });
    pg.__seen = seen; await setup(pg); await pg.goto(origin + "/");
    await pg.waitForFunction(() => window.SyokMesh3DPro && window.SyokMesh3DPro.layout && window.SyokAstra && document.querySelector("#m3Pro") && document.querySelector('.m3p-rb[data-tab="edit"]'), null, { timeout: 90000 }); return { pg, thrown };
  };
  // If a step on a visit fails, say what the page looked like (this is what a bare "timeout" hides).
  const explain = async (pg, e) => { let d = "(page gave no answer)"; try { d = JSON.stringify(await Promise.race([pg.evaluate(() => ({ ready: document.readyState, root: !!document.getElementById("m3Root"), built: (document.getElementById("m3Root") || {}).dataset ? document.getElementById("m3Root").dataset.built : null, pro: !!document.querySelector("#m3Pro"), rail: document.querySelectorAll(".m3p-rb").length, engine: window.SyokMesh3DPro && window.SyokMesh3DPro.engineState, note: window.SyokMesh3D && window.SyokMesh3D._state().note, text: document.body.innerText.slice(0, 200) })), new Promise((r) => setTimeout(() => r("no answer in 5 s: the page is busy or gone"), 5000))])); } catch (x) { d = "evaluate failed: " + x.message.slice(0, 200); } throw new Error(e.message.split("\n")[0] + " | page: " + d + " | closed: " + pg.isClosed() + " | seen: " + JSON.stringify(pg.__seen || [])); };
  const holeByHand = async (pg) => { try { await pg.evaluate(() => window.SyokMesh3DPro._act("new")); await pg.waitForTimeout(400); await pg.click('.m3p-rb[data-tab="edit"]'); await pg.waitForTimeout(120); await pg.click('.m3p-part[data-part="base plate"]'); await pg.waitForTimeout(150); await pg.click('.m3p-rb[data-tab="tools"]'); await pg.waitForTimeout(120); await pg.fill("#m3pHr", "5"); await pg.fill("#m3pHx", "40"); await pg.fill("#m3pHz", "40"); await pg.click("#m3pHgo"); } catch (e) { await explain(pg, e); } };
  const look = (pg) => pg.evaluate(() => { const S = window.SyokMesh3D._state(), P = window.SyokMesh3DPro, e = P.edgeStats(S.hist.model.parts[0]); return { ops: S.hist.ops.length, note: S.note, kind: S.noteKind, bad: e.open + e.nonManifold + e.degenerate + e.flipped, state: P.engineState, engine: P.engineName(), vol: P.volumeOf(S.hist.model.parts[0]) }; });
  const HOLED = 57600 - 20 * 25 * Math.sin(Math.PI / 20) * 4; // the plate minus a 40-sided cylinder of radius 5

  await check("a hole asked for while the cutting engine is still arriving is made as soon as it is there — by the engine, not by the fallback", async () => {
    const g = held(), letIn = g.letIn, { pg, thrown } = await visit(g.hold);
    assert.strictEqual(await pg.evaluate(() => window.SyokMesh3DPro.engineState), "loading"); await holeByHand(pg);
    const early = await look(pg); assert.deepStrictEqual([early.ops, early.state, early.note], [0, "loading", "Getting the cutting engine ready…"], "not cut yet: " + JSON.stringify(early));
    letIn(); await pg.waitForFunction(() => window.SyokMesh3D._state().hist.ops.length === 1, null, { timeout: 30000 }); await pg.waitForTimeout(300);
    const late = await look(pg); assert.deepStrictEqual([late.state, late.engine, late.bad, late.kind], ["ready", "manifold", 0, "ok"], JSON.stringify(late)); assert.ok(/Cut a round hole/.test(late.note) && Math.abs(late.vol - HOLED) < 1, JSON.stringify(late));
    assert.deepStrictEqual(thrown, []); await pg.close();
  });

  await check("edits made while the engine is still arriving keep their order; if the model is replaced meanwhile, the held-back cut is dropped and the screen says so", async () => {
    const g = held(), { pg, thrown } = await visit(g.hold); await holeByHand(pg); await pg.evaluate(() => window.SyokMesh3DPro._act("floor")); await pg.waitForTimeout(200);
    assert.deepStrictEqual(await pg.evaluate(() => window.SyokMesh3D._state().hist.ops.length), 0, "both the cut and the edit after it are waiting"); g.letIn();
    await pg.waitForFunction(() => window.SyokMesh3D._state().hist.ops.length === 2, null, { timeout: 30000 }); assert.deepStrictEqual(await pg.evaluate(() => window.SyokMesh3D._state().hist.ops.map((o) => o.op)), ["hole", "center"], "in the order they were asked for");
    assert.deepStrictEqual(thrown, []); await pg.close();
    const g2 = held(), v2 = await visit(g2.hold); await holeByHand(v2.pg); await v2.pg.evaluate(() => window.SyokMesh3DPro._act("new")); await v2.pg.waitForTimeout(300); g2.letIn();
    await v2.pg.waitForFunction(() => /was not made/.test(window.SyokMesh3D._state().note), null, { timeout: 30000 }); const s2 = await look(v2.pg); assert.deepStrictEqual([s2.ops, s2.kind, Math.round(s2.vol)], [0, "err", 57600], "the new project is untouched: " + JSON.stringify(s2));
    assert.deepStrictEqual(v2.thrown, []); await v2.pg.close();
  });

  await check("a second file opened while the first one waits for the engine does not receive the first file's saved edits", async () => {
    const g = held(), { pg, thrown } = await visit(g.hold);
    await pg.evaluate(async () => { const C = window.SyokMesh3DCore, a = window.SyokMesh3D.api(), box = C.boxGeom(40, 10, 40), buf = await a.toGlb({ parts: [C.newPart("lid", box.pos, box.idx)] }), u = new Uint8Array(buf); let s = ""; for (let i = 0; i < u.length; i += 0x8000) s += String.fromCharCode.apply(null, u.subarray(i, i + 0x8000));
      const R = window.__room; R.models.first = { id: "first", name: "First", file: "First.glb", mime: "model/gltf-binary", size: u.length, chunks: 1, ready: true, createdBy: "Tester", versions: [{ v: 1, by: "Tester", note: "", ops: [{ op: "scale", factor: 3 }, { op: "hole", target: { part: "lid" }, shape: "cylinder", radius: 4 }] }] }; R.chunks["first:0"] = btoa(s);
      window.__first = window.SyokMesh3D.openShared("first"); });
    await pg.waitForFunction(() => { const S = window.SyokMesh3D._state(); return S.hist && S.hist.model.parts[0].name === "lid"; }, null, { timeout: 20000 }); // the first file is open and waiting for the engine
    await pg.evaluate(async () => { const C = window.SyokMesh3DCore, g2 = C.boxGeom(10, 20, 30); await window.SyokMesh3D.openFile(new File([C.toOBJ({ parts: [C.newPart("second", g2.pos, g2.idx)] })], "second.obj", { type: "text/plain" })); });
    g.letIn(); await pg.evaluate(() => window.__first); await pg.waitForTimeout(400);
    const s = await pg.evaluate(() => { const S = window.SyokMesh3D._state(), C = window.SyokMesh3DCore; return { name: S.name, parts: S.hist.model.parts.map((p) => p.name), ops: S.hist.ops.length, size: C.modelBox(S.hist.model).size.map(Math.round), shared: S.shared }; });
    assert.deepStrictEqual(s, { name: "second", parts: ["second"], ops: 0, size: [10, 20, 30], shared: null }, "the second file is exactly as opened"); assert.deepStrictEqual(thrown, []); await pg.close();
  });

  await check("an engine that turns up after the wait is over is not switched on in the middle of a visit", async () => {
    const g = held(), { pg, thrown } = await visit(async (pg) => { await pg.addInitScript(() => { window.SyokMesh3DOptions = { engineWaitMs: 700 }; }); await g.hold(pg); });
    await pg.waitForFunction(() => window.SyokMesh3DPro.engineState === "off", null, { timeout: 20000 }); await holeByHand(pg); await pg.waitForTimeout(400); const before = await look(pg);
    g.letIn(); await pg.waitForTimeout(2500); const after = await look(pg);
    assert.deepStrictEqual([before.engine, before.ops, before.bad], ["built-in", 1, 0]); assert.deepStrictEqual([after.state, after.engine], ["off", "built-in"], "still the built-in cutter after the late file arrived: " + JSON.stringify(after));
    assert.strictEqual(await pg.evaluate(() => window.SyokMesh3DPro.engine()), false); assert.deepStrictEqual(thrown, []); await pg.close();
  });

  await check("when the cutting engine cannot be fetched at all, 3D Studio carries on with its built-in cutter", async () => {
    const { pg, thrown } = await visit((pg) => pg.route("**/app/vendor/manifold/**", (route) => route.abort()));
    await pg.waitForFunction(() => window.SyokMesh3DPro.engineState === "off", null, { timeout: 30000 }); await holeByHand(pg); await pg.waitForTimeout(500);
    const s = await look(pg); assert.deepStrictEqual([s.ops, s.engine, s.bad, s.kind], [1, "built-in", 0, "ok"], JSON.stringify(s)); assert.ok(Math.abs(s.vol - HOLED) < 1, "the same hole, to the cubic millimetre: " + s.vol);
    assert.deepStrictEqual(thrown, [], "and nothing was thrown on the page"); await pg.close();
  });

  await check("no errors were thrown on the page during the whole run", async () => { assert.deepStrictEqual(errors.filter((e) => !/favicon|net::ERR_FAILED/.test(e)), []); });

  await browser.close(); server.close();
  if (failed) { console.log(`mesh3d-pro-browser: ${failed} of ${n + failed} checks FAILED`); process.exit(1); }
  console.log(`mesh3d-pro-browser: all ${n} checks passed`); process.exit(0);
})().catch((e) => { console.error("BROWSER TEST FAILED:", e.message, "\n", e.stack); process.exit(2); });
