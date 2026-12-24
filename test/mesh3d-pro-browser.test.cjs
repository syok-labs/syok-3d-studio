// 🧊 3D Studio — the Pro screen and Ask Astra, in a real browser (Playwright + Chromium, real three.js from jsdelivr, real WebGL).
// Run: node test/mesh3d-pro-browser.test.cjs      (M3_ALL=1 keeps going after a failure, to list every failing check at once)
// Everything outside the browser is faked here and nothing leaves this machine except the three.js download: the user's AI, the
// Team room, the personal Worker's Tripo route and OpenAI. What is real: the five 3D Studio files, three.js, the canvas, the
// downloads (opened and checked as files), and the exported web page (opened in a second tab and watched while it runs).
let chromium; try { ({ chromium } = require("playwright")); } catch { if (process.env.REQUIRE_BROWSER) { console.error("mesh3d-pro-browser: FAILED — Playwright is required here (REQUIRE_BROWSER is set) but is not installed, so the test could not run."); process.exit(1); } console.log("mesh3d-pro-browser: skipped (Playwright is not installed here; run it locally with `npm i playwright` — Chromium + real three.js/WebGL)"); process.exit(0); }
const fs = require("fs"), path = require("path"), assert = require("assert"), http = require("http");
const root = process.env.M3_ROOT ? path.resolve(process.env.M3_ROOT) : path.join(__dirname, ".."); // M3_ROOT=<folder holding app/>: test another copy of the files (e.g. downloaded from the live site)
// A synthetic character sheet, drawn in the page: six views in a row on light grey (front, 3/4, side, back = front again, side mirrored, top).
const MK_SHEET = `window.__mkSheet = async (single) => {
  const c = document.createElement("canvas"); c.width = single ? 220 : 800; c.height = single ? 200 : 200; const x = c.getContext("2d");
  x.fillStyle = "#D6D8DD"; x.fillRect(0, 0, c.width, c.height); x.fillStyle = "#101012";
  const el = (cx, cy, rx, ry) => { x.beginPath(); x.ellipse(cx, cy, rx, ry, 0, 0, Math.PI * 2); x.fill(); };
  const front = (bx, by) => el(bx + 45, by + 60, 45, 60), three = (bx, by) => { el(bx + 42, by + 60, 40, 60); el(bx + 68, by + 72, 20, 22); };
  const side = (bx, by) => { el(bx + 30, by + 60, 30, 60); el(bx + 66, by + 80, 22, 18); }, top = (bx, by) => el(bx + 45, by + 44, 45, 44);
  if (single) front(60, 40); else { front(20, 40); three(150, 40); side(280, 40); front(410, 40); x.save(); x.translate(2 * 540 + 87, 0); x.scale(-1, 1); side(540, 40); x.restore(); top(670, 40); }
  const blob = await new Promise((r) => c.toBlob(r, "image/png")); const b = new Uint8Array(await blob.arrayBuffer()); let s = ""; for (let i = 0; i < b.length; i += 8192) s += String.fromCharCode.apply(null, b.subarray(i, i + 8192)); return btoa(s);
};`;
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

// The same page as the live app shows it to a signed-in user: the app's own styles from app/index.html (in their order), the real
// 3D Studio sheet from app/index.html, <html class="sx-on"> (app/shell.js turns it on once the user is signed in) and app/shell.css,
// which app/shell.js adds at the end of <body>. Used by the text-size check below.
const sx_html = (() => {
  const idx = fs.readFileSync(path.join(root, "app", "index.html"), "utf8");
  const styles = (idx.match(/<style[^>]*>[\s\S]*?<\/style>/g) || []).join("\n");
  const sheet = (idx.match(/<aside class="sheet wide" id="sheet-mesh"[\s\S]*?<\/aside>/) || [""])[0].replace('class="sheet wide"', 'class="sheet wide open"');
  if (!styles || !sheet) throw new Error("could not read the app's styles or the 3D Studio sheet from app/index.html");
  return page_html.replace("<html>", '<html lang="en" class="sx-on" data-theme="dark">').replace(/<style>body\{[^<]*<\/style>/, () => styles)
    .replace(/<aside id="sheet-mesh"[\s\S]*?<\/aside>/, () => sheet).replace("</body>", '<link rel="stylesheet" href="/app/shell.css"></body>');
})();

(async () => {
  const tripo = { calls: [], tasks: [], glb: null, embed: "" };
  const server = http.createServer((req, res) => {
    const url = req.url.split("?")[0], json = (o) => { res.setHeader("Content-Type", "application/json"); res.end(JSON.stringify(o)); };
    if (url === "/") { res.setHeader("Content-Type", "text/html"); return res.end(page_html); }
    if (url === "/sx") { res.setHeader("Content-Type", "text/html"); return res.end(sx_html); }
    if (url === "/embed.html") { res.setHeader("Content-Type", "text/html"); return res.end(tripo.embed); }
    if (url === "/fixture.glb" && req.method === "POST") { const bufs = []; req.on("data", (d) => bufs.push(d)); return req.on("end", () => { tripo.glb = Buffer.concat(bufs); json({ ok: true, bytes: tripo.glb.length }); }); }
    if (url.startsWith("/worker/v1/mesh/tripo/")) { // a stand-in for the personal Worker's Tripo pass-through
      const rest = url.slice("/worker/v1/mesh/tripo/".length); tripo.calls.push(req.method + " " + rest + " key=" + (req.headers["x-tripo-key"] || ""));
      if (rest === "balance") return json({ code: 0, data: { balance: 300, frozen: 0 } });
      if (rest === "upload" && req.method === "POST") { const bufs = []; req.on("data", (d) => bufs.push(d)); return req.on("end", () => { tripo.uploads = (tripo.uploads || 0) + 1; json({ code: 0, data: { image_token: "tok" + tripo.uploads } }); }); }
      if (rest === "task" && req.method === "POST") { const bufs = []; req.on("data", (d) => bufs.push(d)); return req.on("end", () => { const body = JSON.parse(Buffer.concat(bufs).toString()); tripo.tasks.push(body); if (tripo.rejectAll || (tripo.rejectMulti && body.type === "multiview_to_model")) { res.statusCode = 400; return json({ code: 2000, message: "Tripo says no" }); } json({ code: 0, data: { task_id: "task_" + tripo.tasks.length + "abcdef" } }); }); }
      if (/^task\//.test(rest)) return json({ code: 0, data: { status: "success", progress: 100, output: { pbr_model: "https://files.tripo3d.ai/model.glb" } } });
      if (rest === "file") { res.setHeader("Content-Type", "model/gltf-binary"); return res.end(tripo.glb); }
      res.statusCode = 404; return json({ message: "unknown" });
    }
    const f = path.join(root, url); if (fs.existsSync(f) && fs.statSync(f).isFile()) { res.setHeader("Content-Type", f.endsWith(".wasm") ? "application/wasm" : f.endsWith(".css") ? "text/css" : "text/javascript"); return res.end(fs.readFileSync(f)); }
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

  await check("the Pro screen loads on top of the basic one: 8 menus, 10 panels, a Start here box, no old buttons", async () => {
    await page.waitForFunction(() => window.SyokMesh3DPro && window.SyokMesh3DPro.layout && window.SyokAstra && document.querySelector("#m3Pro"), null, { timeout: 90000 });
    const v = await page.evaluate(() => ({ menus: [...document.querySelectorAll(".m3p-mb")].map((b) => b.textContent.replace(" ▾", "")), rail: [...document.querySelectorAll(".m3p-rb")].map((b) => b.dataset.tab), start: document.querySelector("#m3Side").textContent.includes("Start here"), old: !!document.querySelector("#m3Undo") }));
    assert.deepStrictEqual(v.menus, ["File", "Edit", "Add", "Tools", "Generate", "Export", "View", "Settings"]); assert.deepStrictEqual(v.rail, ["edit", "look", "tools", "library", "animate", "check", "astra", "generate", "team", "export"]); assert.ok(v.start && !v.old);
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

  await check("Print check shows wall thickness per part in millimetres and how the parts meet, in plain words", async () => {
    await page.evaluate(() => { const C = window.SyokMesh3DCore, S = window.SyokMesh3D._state(), at = (name, g, x, y, z) => { const p = C.newPart(name, new Float32Array(g.pos), g.idx); for (let i = 0; i < p.pos.length; i += 3) { p.pos[i] += x; p.pos[i + 1] += y; p.pos[i + 2] += z; } return p; };
      S.hist = C.makeHistory({ parts: [at("plate", C.boxGeom(40, 4, 20), 0, 2, 0), at("block", C.boxGeom(10, 10, 10), 15, 8, 0), at("cap", C.boxGeom(10, 10, 10), -25.3, 5, 0), at("balloon", C.boxGeom(6, 6, 6), 0, 40, 0)] });
      S.name = "meet test"; S.selected = null; S.source = null; S.shared = null; window.SyokMesh3D.api().render(); });
    await W(250); await tab("check"); await page.evaluate(() => { window.SyokMesh3DPro._st.check = null; }); await page.click("#m3pChk");
    await page.waitForFunction(() => window.SyokMesh3DPro._st.check, null, { timeout: 60000 }); await W(200);
    const walls = await page.textContent("#m3pWalls"), meet = await page.textContent("#m3pMeet");
    assert.ok(walls.includes("plate · Walls: thinnest 4.0 mm, typical 4.0 mm"), walls); assert.ok(walls.includes("block · Walls: thinnest 10.0 mm, typical 10.0 mm"), walls);
    assert.ok(/“plate” and “block” overlap \(they share 100 mm³\)/.test(meet), meet); // the block reaches 1 mm down into the plate over its 10 × 10 mm footprint: 10 × 1 × 10 = 100 mm³
    assert.ok(/“plate” and “cap” have a small gap: 0\.3 mm — may fuse when printed/.test(meet), meet); assert.ok(/“balloon” floats 37\.0 mm above the bottom of the model/.test(meet), meet);
    assert.ok((await page.textContent("#m3Side")).includes("Printable, but check 2 warnings"), "warnings: not called ready to print"); assert.ok(!(await page.textContent("#m3Side")).includes("Ready to print"));
    const r = await page.evaluate(() => window.SyokMesh3DPro._st.check);
    assert.ok(r.issues.some((i) => i.level === "warn" && /only 0\.3 mm apart/.test(i.text)) && r.issues.some((i) => i.level === "warn" && /“balloon” is floating/.test(i.text)), JSON.stringify(r.issues));
    const look = await page.evaluate(() => [...document.querySelectorAll("#m3pWalls .m3p-step, #m3pMeet .m3p-step, #m3pMeet p.note, #m3pWalls p.note")].map((el) => ({ px: parseFloat(getComputedStyle(el).fontSize), hint: el.getAttribute("data-hint") || "", role: el.getAttribute("role") })));
    assert.ok(look.length >= 8 && look.every((x) => x.px <= 13.5), "normal text is at most 13.5px: " + JSON.stringify(look.map((x) => x.px)));
    const clipped = await page.evaluate(() => [...document.querySelectorAll("#m3pWalls .m3p-step span, #m3pMeet .m3p-step span")].filter((el) => el.scrollWidth > el.clientWidth + 1 || getComputedStyle(el).textOverflow === "ellipsis" && getComputedStyle(el).whiteSpace === "nowrap").map((el) => el.textContent + " " + el.scrollWidth + ">" + el.clientWidth));
    assert.deepStrictEqual(clipped, [], "no row is cut off: long rows wrap onto a second line");
    assert.ok(await page.evaluate(() => [...document.querySelectorAll("#m3pMeet .m3p-step span")].some((el) => el.getClientRects().length && el.offsetHeight > parseFloat(getComputedStyle(el).lineHeight) * 1.5)), "the long small-gap row really wraps");
    await page.hover("#m3pMeet .m3p-step"); await W(250);
    const rows = look.filter((x) => x.role === "button"); assert.ok(rows.length >= 7);
    assert.ok(await page.evaluate(() => [...document.querySelectorAll("#m3pWalls .m3p-step, #m3pMeet .m3p-step")].every((el) => /Select this part in the 3D view/.test(el.getAttribute("data-hint") || ""))), "every row has a tooltip");
    await page.click('#m3pMeet .m3p-step[data-flag="balloon"]'); await W(150); assert.strictEqual((await state()).selected, "balloon", "tapping a row selects that part");
  });

  await check("Print check panel: a flat cone and a 24-point star are described in words, never as “0.0 mm”", async () => {
    for (const [op, want] of [[{ op: "add_shape", shape: "cone", name: "cone", radius: 10, height: 2 }, /cone · Walls: thinnest \d\.\d mm, typical 0\.6 mm, narrowing to a sharp edge/], [{ op: "add_model", kind: "star", name: "star", points: 24, radius: 8 }, /star · Walls: thinnest \d\.\d mm, typical/]]) {
      await page.evaluate((o) => { const C = window.SyokMesh3DCore, S = window.SyokMesh3D._state(); let m = { parts: [] }; for (const x of C.stampNew([o])) m = C.applyOp(m, x); S.hist = C.makeHistory(m); S.name = o.name; S.selected = null; S.source = null; S.shared = null; window.SyokMesh3D.api().render(); }, op);
      await W(200); await tab("check"); await page.evaluate(() => { window.SyokMesh3DPro._st.check = null; }); await page.click("#m3pChk");
      await page.waitForFunction(() => window.SyokMesh3DPro._st.check, null, { timeout: 60000 }); await W(200);
      const side = await page.textContent("#m3Side"); assert.ok(want.test(side), side.slice(0, 600)); assert.ok(!/\b0\.0 mm/.test(side), "no 0.0 mm in the panel");
      assert.ok(op.shape === "cone" ? /“cone” has thin walls \(under 0\.8 mm\) over about \d+% of the surface, narrowing to a thin, sharp edge/.test(side) : /sharp, deep notches that close to a point/.test(side) && !/slot/.test(side), side.slice(0, 600));
    }
  });

  await check("Library → Screw thread and Tools → Repeat copies work in the real panel: rods in a row, a joined ring, plain-words hints, small text", async () => {
    await page.evaluate(() => window.SyokMesh3DPro._act("new")); await W(300);
    assert.ok(await page.evaluate(() => !!document.querySelector('#m3Pro .m3p-dd [data-act="lib:thread"]') && !!document.querySelector('#m3Pro .m3p-dd [data-act="tool:pattern"]')), "the Add and Tools menus list the new entries");
    await addShape("thread", { radius: 5, pitch: 2, length: 16 }, [0, 4, 0]);
    let s = await state(); assert.deepStrictEqual(s.parts, ["base plate", "thread"]); assert.deepStrictEqual(s.closed, [0, 0], "the rod is a clean closed solid"); assert.strictEqual(s.selected, "thread"); assert.strictEqual(s.kind, "ok", s.note);
    const rod = await page.evaluate(() => { const S = window.SyokMesh3D._state(), C = window.SyokMesh3DCore, p = S.hist.model.parts[1], b = C.partBox(p), op = S.hist.ops.at(-1); return { size: b.size.map((v) => Math.round(v * 1000) / 1000), bottom: Math.round(b.min[1] * 1000) / 1000, op: { kind: op.kind, radius: op.radius, pitch: op.pitch, length: op.length, depth: op.depth }, vol: window.SyokMesh3DPro.volumeOf(p) }; });
    assert.deepStrictEqual(rod.size, [10, 16, 10]); assert.strictEqual(rod.bottom, 4, "it stands on the plate"); assert.deepStrictEqual(rod.op, { kind: "thread", radius: 5, pitch: 2, length: 16, depth: undefined }, "an empty depth means “auto” (0.6 × pitch)");
    await tab("library"); const libHints = await page.evaluate(() => { window.SyokAstra.scan(); const L = window.SyokAstraDesc.lib.thread; return { got: ["#m3pL_radius", "#m3pL_pitch", "#m3pL_length", "#m3pL_depth"].map((q) => document.querySelector(q).getAttribute("data-hint")), want: [L.radius, L.pitch, L.length, L.depth], tile: document.querySelector('.m3p-tile[data-lib="thread"]').getAttribute("data-hint"), box: document.querySelector("#m3pL_depth").getAttribute("placeholder") }; });
    assert.deepStrictEqual(libHints.got, libHints.want, "each thread size field has its own hint"); assert.ok(/threaded rod/.test(libHints.tile), libHints.tile); assert.strictEqual(libHints.box, "auto");
    // a row of three, 20 mm apart
    await tab("tools"); await page.click('details[data-acc="pattern"] > summary'); await W(100); await page.fill("#m3pPn", "3"); await page.fill("#m3pPs", "20"); await page.click("#m3pPgo"); await W(400);
    s = await state(); assert.deepStrictEqual(s.parts, ["base plate", "thread", "thread 2", "thread 3"]); assert.deepStrictEqual(s.closed, [0, 0, 0, 0]); assert.strictEqual(s.kind, "ok", s.note); assert.ok(/Made 3 of thread in a row/.test(s.note), s.note);
    const xs = await page.evaluate(() => window.SyokMesh3D._state().hist.model.parts.slice(1).map((p) => Math.round(window.SyokMesh3DCore.partBox(p).center[0] * 1000) / 1000)); assert.deepStrictEqual(xs, [0, 20, 40]);
    await page.keyboard.press("Control+z"); await W(250); assert.deepStrictEqual((await state()).parts, ["base plate", "thread"], "one Undo takes every copy away");
    // in a row: the distance field says what it means, has its own hint, and a wrong number is refused in plain words
    const rowUi = await page.evaluate(() => { window.SyokAstra.scan(); const el = document.getElementById("m3pPs"); return { label: el.closest("label").textContent, hint: el.getAttribute("data-hint"), want: window.SyokAstraDesc.id.m3pPs }; });
    assert.ok(/^Distance mm \(centre to centre\)/.test(rowUi.label), rowUi.label); assert.strictEqual(rowUi.hint, rowUi.want); assert.ok(/centre of one copy to the centre of the next/.test(rowUi.hint), rowUi.hint);
    await page.fill("#m3pPn", "1"); await page.click("#m3pPgo"); await W(200); s = await state(); assert.strictEqual(s.kind, "err"); assert.strictEqual(s.note, "Could not do that: How many must be a whole number from 2 to 100 (the part you picked counts as one)."); assert.strictEqual(s.ops, 1);
    // what is typed survives switching the layout (the box is redrawn)
    await page.fill("#m3pPn", "4"); await page.check("#m3pPj");
    // a ring: with no centre given, the middle of the model is where the rod already stands — said in plain words; then a centre 30 mm to the right, joined
    await page.selectOption("#m3pPm", "circle"); await W(150); assert.ok(await page.isVisible("#m3pPx"), "circle mode shows the centre fields"); assert.strictEqual(await page.inputValue("#m3pPa"), "y");
    assert.deepStrictEqual([await page.inputValue("#m3pPn"), await page.isChecked("#m3pPj")], ["4", true], "the count and the join tick were kept");
    await page.uncheck("#m3pPj"); await page.click("#m3pPgo"); await W(250); s = await state(); assert.strictEqual(s.kind, "err"); assert.ok(/right on the centre of the circle/.test(s.note), s.note); assert.strictEqual(s.ops, 1, "nothing was changed");
    await page.fill("#m3pPx", "30"); await page.check("#m3pPj"); await page.click("#m3pPgo"); await W(800);
    s = await state(); assert.deepStrictEqual(s.parts, ["base plate", "thread"], "joined into the one part"); assert.deepStrictEqual(s.closed, [0, 0]); assert.strictEqual(s.kind, "ok", s.note); assert.ok(/Made 4 joined copies of thread round a circle/.test(s.note), s.note);
    const ring = await page.evaluate(() => { const S = window.SyokMesh3D._state(), P = window.SyokMesh3DPro, C = window.SyokMesh3DCore, p = S.hist.model.parts[1]; return { pieces: P.components(p).length, vol: P.volumeOf(p), size: C.partBox(p).size.map((v) => Math.round(v * 1000) / 1000), op: S.hist.ops.at(-1) }; });
    assert.strictEqual(ring.pieces, 4); assert.ok(Math.abs(ring.vol - 4 * rod.vol) < 0.05, "volume = 4 rods: " + ring.vol + " vs " + 4 * rod.vol); assert.deepStrictEqual(ring.size, [70, 16, 70], "four rods 30 mm from the centre, 10 mm thick");
    assert.deepStrictEqual([ring.op.op, ring.op.mode, ring.op.count, ring.op.axis, ring.op.angle, ring.op.x, ring.op.join], ["pattern", "circle", 4, "y", 360, 30, true]);
    // every new control carries its own plain-words hint, and no text in the new box is bigger than 13.5 px
    const ui = await page.evaluate(() => { window.SyokAstra.scan(); const D = window.SyokAstraDesc, ids = ["m3pPm", "m3pPa", "m3pPn", "m3pPg", "m3pPx", "m3pPy", "m3pPz", "m3pPj", "m3pPgo"], box = document.querySelector('details[data-acc="pattern"]');
      return { hints: ids.map((id) => document.getElementById(id).getAttribute("data-hint") === D.id[id] && D.id[id].length > 20), summary: box.querySelector("summary").getAttribute("data-hint"), menu: document.querySelector('[data-act="tool:pattern"]').getAttribute("data-hint"), big: Math.max(...[box, ...box.querySelectorAll("*")].map((e) => parseFloat(getComputedStyle(e).fontSize))) }; });
    assert.deepStrictEqual(ui.hints, new Array(9).fill(true), "hints: " + JSON.stringify(ui.hints)); assert.ok(/copies/.test(ui.summary) && /copies/.test(ui.menu), JSON.stringify(ui)); assert.ok(ui.big <= 13.5, "largest text in the Repeat box: " + ui.big + " px");
    await page.evaluate(() => window.SyokMesh3DPro._act("tool:pattern")); await W(150); assert.ok(await page.evaluate(() => document.querySelector('details[data-acc="pattern"]').open), "Tools → Repeat copies… opens the box");
    assert.strictEqual(await page.inputValue("#m3pPx"), "30", "the circle centre was kept too"); await page.selectOption("#m3pPm", "line"); await W(150); assert.strictEqual(await page.inputValue("#m3pPs"), "20", "and back in a row, the distance typed earlier is still there");
    assert.strictEqual(await page.evaluate(() => window.SyokAstraDesc.tab.tools), "Holes, combine, hollow, round edges, split, repeat copies, sculpt and measure.");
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
      a.afterEdit(""); return { bad, falls, ops: S.hist.ops.length, tris: blk().idx.length / 3, ms: Math.round(performance.now() - t0), issues: P.printCheck({ parts: [blk()] }).issues.filter((i) => i.level !== "info").map((i) => i.level + ": " + i.text), engine: P.engineName() }; });
    assert.strictEqual(r.engine, "manifold"); assert.deepStrictEqual([r.bad, r.falls, r.ops], [0, true, 41], JSON.stringify(r));
    // the print check finds no problem with the surface; its one warning is real: some of the 40 random holes run 0.15–0.6 mm under
    // the outside (found 2% of the surface, about 700 mm², from 0.2 mm), which the wall measurement reports as thin walls
    assert.strictEqual(r.issues.length, 1, JSON.stringify(r.issues)); assert.ok(/^warn: “block” has thin walls \(under 0\.8 mm\)/.test(r.issues[0]), r.issues[0]); assert.ok(r.tris < 30000, "triangles: " + r.tris);
  });

  // ---- Tools → Round edges
  const block = async () => { await page.evaluate(() => { const C = window.SyokMesh3DCore, g = C.boxGeom(40, 20, 10), S = window.SyokMesh3D._state(); S.hist = C.makeHistory({ parts: [C.newPart("block", g.pos, g.idx)] }); S.name = "block"; S.selected = "block"; S.source = null; S.shared = null; window.SyokMesh3D.api().render(); }); await W(300); };
  const blockVol = () => page.evaluate(() => { const S = window.SyokMesh3D._state(), p = S.hist.model.parts[0]; return { vol: window.SyokMesh3DPro.volumeOf(p), tris: p.idx.length / 3 }; });
  const ROUNDED = 36 * 16 * 6 + 2 * 2 * (36 * 16 + 16 * 6 + 6 * 36) + Math.PI * 4 * (36 + 16 + 6) + (4 / 3) * Math.PI * 8; // a 40 × 20 × 10 box with every edge rounded to 2 mm: 7770.36 mm³

  await check("Tools → Round edges: a ball wholly inside a box (both wound outward) is read as a hollow, and the note says so; a plain block gets no such sentence", async () => {
    const NOTE = /Note: one piece sits wholly inside another, so it was treated as a hollow space inside it\. If it should be solid, join the pieces first \(Tools → Combine\)\./;
    await page.evaluate(() => { const C = window.SyokMesh3DCore, P = window.SyokMesh3DPro, g = P.merge([C.boxGeom(40, 40, 40), C.sphereGeom(6, 24)]), S = window.SyokMesh3D._state(); S.hist = C.makeHistory({ parts: [C.newPart("block", g.pos, g.idx)] }); S.name = "block"; S.selected = "block"; S.source = null; S.shared = null; window.SyokMesh3D.api().render(); }); await W(300);
    await page.click('.m3p-mb[data-menu="Tools"]'); await W(100); await page.click('.m3p-it[data-act="tool:round"]'); await W(250); await page.fill("#m3pRr", "1"); await page.click("#m3pRgo");
    await page.waitForFunction(() => window.SyokMesh3D._state().hist.ops.length === 1, null, { timeout: 30000 }); await W(300);
    const n1 = await page.evaluate(() => window.SyokMesh3D._state().note); assert.ok(/^✓ Rounded the sharp edges of block/.test(n1) && NOTE.test(n1), n1);
    await block(); await page.click('.m3p-mb[data-menu="Tools"]'); await W(100); await page.click('.m3p-it[data-act="tool:round"]'); await W(250); await page.fill("#m3pRr", "1"); await page.click("#m3pRgo");
    await page.waitForFunction(() => window.SyokMesh3D._state().hist.ops.length === 1, null, { timeout: 30000 }); await W(300);
    const n2 = await page.evaluate(() => window.SyokMesh3D._state().note); assert.ok(/^✓ Rounded the sharp edges of block/.test(n2) && !/Note: one piece/.test(n2), n2);
  });

  await check("Tools → Round edges: opened from the Tools menu; the radius box and the button round a 40 × 20 × 10 block; Ctrl+Z brings the sharp block back", async () => {
    await block(); await page.click('.m3p-mb[data-menu="Tools"]'); await W(100);
    assert.strictEqual((await page.textContent('.m3p-it[data-act="tool:round"]')).trim(), "🔘 Round edges…", "the Tools menu has the entry"); await page.click('.m3p-it[data-act="tool:round"]'); await W(250);
    const open = await page.evaluate(() => ({ tab: window.SyokMesh3DPro._st.tab, open: document.querySelector('details[data-acc="round"]').open, others: [...document.querySelectorAll("details.m3p-acc[open]")].length, title: document.querySelector('details[data-acc="round"] > summary').textContent }));
    assert.deepStrictEqual(open, { tab: "tools", open: true, others: 1, title: "🔘 Round edges" }, "the menu entry opens that tool, and only that one");
    // watch the message line, and count the frames the browser draws between "Working…" appearing and the rounding being done
    await page.evaluate(() => { const el = document.getElementById("m3Msg"), w = (window.__watch = { notes: [], frames: 0, on: false }); new MutationObserver(() => { const tx = el.textContent; if (w.notes[w.notes.length - 1] !== tx) w.notes.push(tx); if (/^Working…/.test(tx) && !w.on) { w.on = true; const tick = () => { if (window.SyokMesh3D._state().hist.ops.length === 0) { w.frames++; requestAnimationFrame(tick); } }; requestAnimationFrame(tick); } }).observe(el, { childList: true, characterData: true, subtree: true }); });
    await page.fill("#m3pRr", "2"); const t0 = Date.now(); await page.evaluate(() => { const b = document.getElementById("m3pRgo"); b.click(); b.click(); }); await page.waitForFunction(() => window.SyokMesh3D._state().hist.ops.length === 1, null, { timeout: 30000 }); const ms = Date.now() - t0; await W(300);
    const seen = await page.evaluate(() => window.__watch); assert.strictEqual(seen.notes[0], "Working… rounding the edges of block. This can take a few seconds.", "the first thing shown is that it is working: " + JSON.stringify(seen.notes)); assert.ok(/^✓ Rounded the sharp edges of block/.test(seen.notes[seen.notes.length - 1]) && seen.notes.length === 2, JSON.stringify(seen.notes));
    assert.ok(seen.frames >= 1, "the browser drew at least one frame with “Working…” on screen before the rounding began (" + seen.frames + ")"); assert.strictEqual((await state()).ops, 1, "a second click while it was working did not round twice");
    const s = await state(), v = await blockVol(); assert.strictEqual(s.kind, "ok", s.note); assert.ok(/Rounded the sharp edges of block with a 2 mm radius\./.test(s.note), s.note); assert.deepStrictEqual(s.closed, [0], "one clean closed solid"); assert.deepStrictEqual(s.size, [40, 20, 10], "its size did not change");
    assert.ok(v.vol < 8000 && v.vol <= ROUNDED + 0.5 && v.vol > ROUNDED * 0.999, "the volume of a true rounded box, within 0.1 %: " + v.vol + " against " + ROUNDED); assert.ok(v.tris < 2500, v.tris + " triangles");
    const op = await page.evaluate(() => window.SyokMesh3D._state().hist.ops[0]); assert.deepStrictEqual({ op: op.op, target: op.target, radius: op.radius, mode: op.mode }, { op: "round_edges", target: { part: "block" }, radius: 2, mode: "round" }, "saved as one step that replays");
    console.log("     (click to rounded block on screen: " + ms + " ms, " + v.tris + " triangles)");
    await page.keyboard.press("Control+z"); await W(300); assert.strictEqual((await state()).ops, 0); assert.strictEqual(Math.round((await blockVol()).vol), 8000, "the sharp block is back"); await page.keyboard.press("Control+y"); await W(300); assert.ok(Math.abs((await blockVol()).vol - v.vol) < 1e-6, "and Ctrl+Y rounds it again, the same");
  });

  await check("Round edges on a slow computer: when the first frame takes longer than usual, the rounding still waits until “Working…” has been drawn", async () => {
    await block(); await page.evaluate(() => window.SyokMesh3DPro._act("tool:round")); await W(250);
    // make every frame arrive 700 ms late (a busy computer), and note when the first frame is drawn and when the rounding is done
    await page.evaluate(() => { const raf = window.requestAnimationFrame.bind(window), w = (window.__slow = { firstFrame: 0, done: 0, shown: 0 }); window.__rafOrig = raf;
      window.requestAnimationFrame = (fn) => { const asked = performance.now(); return setTimeout(() => raf((t) => { if (!w.firstFrame && w.clickAt && asked >= w.clickAt) w.firstFrame = performance.now(); fn(t); }), 700); };
      const el = document.getElementById("m3Msg"); new MutationObserver(() => { if (/^Working…/.test(el.textContent) && !w.shown) w.shown = performance.now(); }).observe(el, { childList: true, characterData: true, subtree: true });
      const poll = () => { if (window.SyokMesh3D._state().hist.ops.length === 1) { w.done = performance.now(); return; } setTimeout(poll, 5); }; poll(); });
    await page.fill("#m3pRr", "2"); await page.evaluate(() => { window.__slow.clickAt = performance.now(); document.getElementById("m3pRgo").click(); }); await page.waitForFunction(() => window.__slow.done > 0, null, { timeout: 30000 });
    const w = await page.evaluate(() => { window.requestAnimationFrame = window.__rafOrig; return window.__slow; });
    assert.ok(w.shown > 0 && w.firstFrame > 0, "“Working…” was shown and a frame was drawn: " + JSON.stringify(w));
    assert.ok(w.firstFrame - w.clickAt >= 600, "the test really made the first frame late: " + JSON.stringify(w));
    assert.ok(w.done >= w.firstFrame, "the rounding did not start before the late first frame was drawn: " + JSON.stringify(w));
    const s = await state(); assert.strictEqual(s.kind, "ok", s.note); assert.deepStrictEqual(s.closed, [0]); assert.deepStrictEqual(s.size, [40, 20, 10]);
  });
  await check("Round edges: if the model is replaced in the instant between the click and the start, “Working…” does not stay on screen — a plain note says the edges were not rounded", async () => {
    await block(); await tab("tools"); await page.evaluate(() => { const d = document.querySelector('details[data-acc="round"]'); if (!d.open) d.querySelector("summary").click(); }); await W(150); await page.fill("#m3pRr", "2");
    // the click shows “Working…” and waits one drawn frame; in that gap a New project takes the model's place
    const first = await page.evaluate(() => { document.getElementById("m3pRgo").click(); const note = window.SyokMesh3D._state().note; window.SyokMesh3DPro._act("new"); return note; });
    assert.strictEqual(first, "Working… rounding the edges of block. This can take a few seconds."); await W(700);
    const s = await state(); assert.ok(!/^Working…/.test(s.note), "“Working…” was left on screen: " + s.note); assert.strictEqual(s.note, "The edges were not rounded: the model was changed just as that was starting. Please do it again."); assert.strictEqual(s.kind, "err");
    assert.deepStrictEqual(s.parts, ["base plate"], "the new project is untouched"); assert.strictEqual(s.ops, 0); assert.strictEqual(await page.evaluate(() => document.getElementById("m3Msg").textContent), s.note, "and that is what the message line shows");
    // and the tool works again straight away
    await block(); await tab("tools"); await page.evaluate(() => { const d = document.querySelector('details[data-acc="round"]'); if (!d.open) d.querySelector("summary").click(); }); await W(150); await page.fill("#m3pRr", "2"); await page.click("#m3pRgo"); await page.waitForFunction(() => window.SyokMesh3D._state().hist.ops.length === 1, null, { timeout: 30000 }); await W(200);
    assert.ok(/Rounded the sharp edges of block/.test((await state()).note));
  });
  await check("Round edges: every control explains itself in plain words, in text no bigger than 13.5 px", async () => {
    await tab("tools"); const r = await page.evaluate(() => { window.SyokAstra.scan(); const q = (s) => document.querySelector(s), hint = (s) => q(s).getAttribute("data-hint"), box = q('details[data-acc="round"]'); if (!box.open) box.open = true;
      const sizes = [...box.querySelectorAll("summary, label, input, select, button, p")].map((el) => parseFloat(getComputedStyle(el).fontSize)); document.querySelector('.m3p-mb[data-menu="Tools"]').click(); window.SyokAstra.scan();
      return { go: hint("#m3pRgo"), radius: hint("#m3pRr"), style: hint("#m3pRm"), head: hint('details[data-acc="round"] > summary'), menu: hint('.m3p-it[data-act="tool:round"]'), note: box.querySelector("p.note").textContent, options: [...q("#m3pRm").options].map((o) => o.textContent), biggest: Math.max(...sizes), count: sizes.length }; });
    await page.keyboard.press("Escape"); await page.click("#m3View"); await W(100);
    assert.strictEqual(r.go, "Round off every sharp outside edge of the selected part now."); assert.strictEqual(r.radius, "How big the rounding is, in millimetres. Bigger means softer edges."); assert.strictEqual(r.style, "Choose smooth rounded edges, or edges cut off flat at an angle.");
    assert.strictEqual(r.head, "Open the tool that rounds off sharp edges."); assert.strictEqual(r.menu, "Round off the sharp edges and corners of the selected part."); assert.deepStrictEqual(r.options, ["Rounded", "Flat cut (chamfer)"]);
    assert.ok(/Rounds every sharp outside edge and corner of the selected part/.test(r.note) && /smaller than half the thinnest wall/.test(r.note)); assert.ok(r.count >= 6 && r.biggest <= 13.5, "largest text in the tool: " + r.biggest + " px");
  });

  await check("Round edges: Flat cut makes 45° cuts; a radius that cannot fit, or none at all, is refused in plain words and changes nothing", async () => {
    await block(); await page.evaluate(() => window.SyokMesh3DPro._act("tool:round")); await W(200); await page.fill("#m3pRr", "1"); await page.selectOption("#m3pRm", "chamfer"); await page.click("#m3pRgo"); await page.waitForFunction(() => window.SyokMesh3D._state().hist.ops.length === 1, null, { timeout: 30000 }); await W(300);
    let s = await state(), v = await blockVol(); assert.strictEqual(s.kind, "ok", s.note); assert.ok(/Cut the sharp edges of block flat, 1 mm in from each edge\./.test(s.note), s.note); assert.deepStrictEqual(s.closed, [0]); assert.deepStrictEqual(s.size, [40, 20, 10]);
    const flat = 8000 - (2 * 70 - 16 / 3); assert.ok(Math.abs(v.vol - flat) < flat * 5e-4, "volume of the box with every edge cut 1 mm at 45°: " + v.vol + " against " + flat);
    assert.strictEqual(await page.inputValue("#m3pRr"), "1", "the tool remembers what was typed"); assert.strictEqual(await page.inputValue("#m3pRm"), "chamfer");
    await page.fill("#m3pRr", "9"); await page.click("#m3pRgo"); await W(500); s = await state(); assert.strictEqual(s.kind, "err"); assert.ok(/too big for this part: its smallest size is 10 mm, so use 4\.9 mm or less/.test(s.note), s.note); assert.strictEqual(s.ops, 1, "nothing was changed");
    await page.fill("#m3pRr", ""); await page.click("#m3pRgo"); await W(300); s = await state(); assert.strictEqual(s.kind, "err"); assert.ok(/Type a radius greater than 0/.test(s.note), s.note); assert.strictEqual(s.ops, 1);
    await page.evaluate(() => { window.SyokMesh3D._state().selected = null; window.SyokMesh3D.api().render(); }); await W(200); await page.evaluate(() => window.SyokMesh3DPro._act("tool:round")); await W(200); await page.fill("#m3pRr", "1"); await page.click("#m3pRgo"); await W(300);
    s = await state(); assert.ok(/Tap the part whose edges you want to round first/.test(s.note), s.note); assert.strictEqual(s.ops, 1, "with no part selected nothing is rounded");
  });

  await check("Round edges from typed words: the AI's step rounds a plate that has a hole in it — the hole stays open and the same width", async () => {
    await page.evaluate(() => window.SyokMesh3DPro._act("new")); await W(400); await pick("base plate"); await tab("tools"); await page.evaluate(() => window.SyokMesh3DPro._act("tool:hole")); await W(150); await page.fill("#m3pHr", "5"); await page.fill("#m3pHx", "40"); await page.fill("#m3pHz", "40"); await page.click("#m3pHgo"); await W(500);
    const before = await page.evaluate(() => { const p = window.SyokMesh3D._state().hist.model.parts[0], e = window.SyokMesh3DPro.edgeStats(p); return { vol: window.SyokMesh3DPro.volumeOf(p), euler: e.verts - e.edges + p.idx.length / 3 }; }); assert.strictEqual(before.euler, 0, "a plate with one hole through it");
    const asked = await page.evaluate(() => window.SyokMesh3DCore.systemPrompt(window.SyokMesh3D._state().hist.model, "base plate")); assert.ok(/- round_edges \[target\]: Round off the sharp outside edges and corners of the target part with radius `radius` mm/.test(asked) && /comes out a little smaller there/.test(asked), "the AI is told about the step, and that pointed parts come out smaller");
    await page.evaluate(() => { window.__ai = () => ({ ops: [{ op: "round_edges", target: { part: "base plate" }, radius: 1 }], say: "Rounded the edges by 1 mm." }); }); await tab("edit"); await page.fill("#m3Prompt", "soften all the edges a little"); await page.click("#m3Go");
    await page.waitForFunction(() => window.SyokMesh3D._state().hist.ops.length === 2, null, { timeout: 30000 }); await W(300);
    const s = await state(); assert.deepStrictEqual(s.closed, [0]); assert.deepStrictEqual(s.size, [120, 4, 120]); assert.ok(/Applied/.test(s.note), s.note);
    const after = await page.evaluate(() => { const p = window.SyokMesh3D._state().hist.model.parts[0], P = window.SyokMesh3DPro, e = P.edgeStats(p); let wall = 0, off = 0, blocked = 0;
      for (let i = 0; i < p.pos.length; i += 3) { const d = Math.hypot(p.pos[i] - 40, p.pos[i + 2] - 40); if (Math.abs(p.pos[i + 1] - 2) < 1.05 && d < 5.01) { wall++; off = Math.max(off, Math.abs(d - 5) > 5 * (1 - Math.cos(Math.PI / 40)) + 1e-4 ? 1 : 0); } }
      for (let k = 0; k < p.idx.length; k += 3) { const q = [0, 1, 2].map((j) => [p.pos[p.idx[k + j] * 3] - 40, p.pos[p.idx[k + j] * 3 + 2] - 40]), c = [0, 1, 2].map((j) => q[j][0] * q[(j + 1) % 3][1] - q[(j + 1) % 3][0] * q[j][1]); if (c.every((x) => x > 1e-12) || c.every((x) => x < -1e-12)) blocked++; }
      return { vol: P.volumeOf(p), euler: e.verts - e.edges + p.idx.length / 3, wall, off, blocked, tris: p.idx.length / 3 }; });
    assert.strictEqual(after.euler, 0, "still exactly one hole through it"); assert.strictEqual(after.blocked, 0, "nothing covers the hole"); assert.ok(after.wall >= 40 && after.off === 0, "the hole's wall is where it was: " + JSON.stringify(after)); // the plate's own edges lose what a rounded box loses (209.6 mm³); each rim of the hole loses a ring whose section is the corner sliver (1 − π/4) × 1²
    const outer = 57600 - (118 * 2 * 118 + 2 * (118 * 2 + 2 * 118 + 118 * 118) + Math.PI * (118 + 2 + 118) + (4 / 3) * Math.PI), sliver = 1 - Math.PI / 4, gone = before.vol - after.vol;
    assert.ok(gone > outer + 2 * sliver * 2 * Math.PI * 5 * 0.95 && gone < (outer + 2 * sliver * 2 * Math.PI * 6) * 1.03, "only the edges lost material: " + gone + " mm³ (the plate's edges alone: " + outer + ")");
    await page.evaluate(() => { window.__ai = () => ({ ops: [], say: "" }); });
  });

  await check("Round edges from typed words on a slow computer: the rounding waits until “Working…” has been drawn, however late that first frame comes", async () => {
    await block(); await tab("edit");
    await page.evaluate(() => { window.__ai = () => ({ ops: [{ op: "round_edges", target: { part: "block" }, radius: 2 }], say: "Rounded." }); const raf = window.requestAnimationFrame.bind(window), w = (window.__slow = { firstFrame: 0, done: 0, shown: 0 }); window.__rafOrig = raf;
      const el = document.getElementById("m3Msg"); new MutationObserver(() => { if (/^Working… rounding the edges/.test(el.textContent) && !w.shown) { w.shown = performance.now(); } }).observe(el, { childList: true, characterData: true, subtree: true });
      // every frame arrives 700 ms late; the first one asked for after “Working…” appeared is the one that puts it on screen
      window.requestAnimationFrame = (fn) => { const working = /^Working… rounding the edges/.test(el.textContent); if (working && !w.shown) w.shown = performance.now(); return setTimeout(() => raf((t) => { if (!w.firstFrame && working) w.firstFrame = performance.now(); fn(t); }), 700); };
      const poll = () => { if (window.SyokMesh3D._state().hist.ops.length === 1) { w.done = performance.now(); return; } setTimeout(poll, 5); }; poll(); });
    await page.fill("#m3Prompt", "round the edges"); await page.click("#m3Go"); await page.waitForFunction(() => window.__slow.done > 0, null, { timeout: 30000 });
    const w = await page.evaluate(() => { window.requestAnimationFrame = window.__rafOrig; window.__ai = () => ({ ops: [], say: "" }); return window.__slow; });
    assert.ok(w.shown > 0 && w.firstFrame > 0, "“Working…” was shown and a frame was drawn: " + JSON.stringify(w)); assert.ok(w.firstFrame - w.shown >= 600, "the test really made that frame late: " + JSON.stringify(w));
    assert.ok(w.done >= w.firstFrame, "the rounding did not start before the late frame was drawn (a fixed 200 ms timer used to start it): " + JSON.stringify(w));
    const s = await state(); assert.deepStrictEqual(s.closed, [0]); assert.deepStrictEqual(s.size, [40, 20, 10]); assert.strictEqual(s.ops, 1);
  });
  await check("a saved edit list whose rounding was made with an earlier method (no version mark, or an older one) opens rounded by today's method and says — as a plain note, not an error — that the rounded edges were worked out again; one made now says nothing", async () => {
    const open = async (id, v) => { await page.evaluate(async ([id, v]) => { const C = window.SyokMesh3DCore, a = window.SyokMesh3D.api(), g = C.boxGeom(40, 10, 40), buf = await a.toGlb({ parts: [C.newPart("lid", g.pos, g.idx)] }), u = new Uint8Array(buf); let s = ""; for (let i = 0; i < u.length; i += 0x8000) s += String.fromCharCode.apply(null, u.subarray(i, i + 0x8000));
        const round = { op: "round_edges", target: { part: "lid" }, radius: 1 }; if (v) round.v = v; const R = window.__room; R.models[id] = { id, name: id, file: id + ".glb", mime: "model/gltf-binary", size: u.length, chunks: 1, ready: true, createdBy: "Tester", versions: [{ v: 1, by: "Tester", note: "", ops: [round, { op: "color", target: { part: "lid" }, hex: "#00ff00" }] }] }; R.chunks[id + ":0"] = btoa(s); }, [id, v]);
      await page.evaluate((x) => window.SyokMesh3D.openShared(x), id); await page.waitForFunction((x) => new RegExp("Opened “" + x + "”").test(window.SyokMesh3D._state().note), id, { timeout: 30000 }); await W(200); return state(); };
    const old = await open("oldround"); assert.strictEqual(old.ops, 2, "every edit replayed"); assert.deepStrictEqual(old.closed, [0]); assert.deepStrictEqual(old.size, [40, 10, 40]);
    assert.ok(/its rounded edges were made with an earlier version of Round edges and have been worked out again, so they may differ slightly from before/.test(old.note) && !/could not be replayed/.test(old.note), old.note);
    assert.strictEqual(old.kind, "ok", "it is something to know, not something that went wrong: shown as a normal note"); assert.ok(/^Opened “oldround” v1\. Note: /.test(old.note), old.note);
    const mid = await open("midround", 3); assert.ok(/worked out again/.test(mid.note) && mid.kind === "ok", "a rounding marked with the version before this one (3) is said to be worked out again too: " + mid.note); const mid2 = await open("midround2", 2); assert.ok(/worked out again/.test(mid2.note) && mid2.kind === "ok", "and so is one marked 2: " + mid2.note);
    const tris = await page.evaluate(() => window.SyokMesh3D._state().hist.model.parts[0].idx.length / 3); assert.ok(tris > 500, "and it really is rounded: " + tris + " triangles");
    const now = await open("newround", 4); assert.strictEqual(now.ops, 2); assert.strictEqual(await page.evaluate(() => window.SyokMesh3DCore.ROUND_VERSION), 4); assert.ok(!/worked out again/.test(now.note), "a list made now gets no such note: " + now.note);
    // a rounding made with the button now carries the mark, and the mark is not shown in the edit history
    await block(); await tab("tools"); await page.evaluate(() => { const d = document.querySelector('details[data-acc="round"]'); if (!d.open) d.querySelector("summary").click(); }); await W(150); await page.fill("#m3pRr", "2"); await page.click("#m3pRgo"); await page.waitForFunction(() => window.SyokMesh3D._state().hist.ops.length === 1, null, { timeout: 30000 }); await W(200);
    assert.strictEqual(await page.evaluate(() => window.SyokMesh3D._state().hist.ops[0].v), 4); await tab("edit"); const steps = await page.evaluate(() => [...document.querySelectorAll(".m3p-step span")].map((e) => e.textContent)); assert.ok(steps.length === 1 && !/\bv 4\b|\bv: 4\b/.test(steps[0]), JSON.stringify(steps));
  });
  await check("Round edges, too big a job: refused at once with what to do instead — the page does not freeze; a part with a pointed top is rounded at its tip too", async () => {
    await page.evaluate(() => { const C = window.SyokMesh3DCore, P = window.SyokMesh3DPro, g = P.KINDS.text.make({ text: "SYOK AI STUDIO 2026" }), S = window.SyokMesh3D._state(); S.hist = C.makeHistory({ parts: [C.newPart("long text", g.pos, g.idx)] }); S.name = "long text"; S.selected = "long text"; S.source = null; S.shared = null; window.SyokMesh3D.api().render(); });
    await W(300); await page.evaluate(() => window.SyokMesh3DPro._act("tool:round")); await W(200); await page.fill("#m3pRr", "0.15"); await page.selectOption("#m3pRm", "round"); const t0 = Date.now(); await page.click("#m3pRgo");
    await page.waitForFunction(() => window.SyokMesh3D._state().noteKind === "err", null, { timeout: 30000 }); const ms = Date.now() - t0, s = await state();
    assert.ok(/This part is too much to round in one go: \d+ sharp edges and \d+ corners at this radius is about [\d.]+ times what can be done without the page freezing\. A smaller radius or the Flat cut style needs less work; or split the part into pieces/.test(s.note), s.note); assert.strictEqual(s.ops, 0); assert.ok(ms < 2500, "said within " + ms + " ms (the first version froze for 9 seconds on this part)");
    console.log("     (19 letters of 3D text: refused after " + ms + " ms)");
    const tip = await page.evaluate(() => { const C = window.SyokMesh3DCore, P = window.SyokMesh3DPro, m = C.applyOp(C.applyOp({ parts: [] }, C.stampNew([{ op: "add_model", kind: "pyramid", name: "p" }])[0]), { op: "stretch", target: { part: "p" }, axis: "x", mm: 30 }), g = m.parts[0], t = performance.now(), q = P.roundEdges(g, 1.5), e = P.edgeStats(q); return { ms: Math.round(performance.now() - t), drop: P.boxOfPos(g.pos).max[1] - P.boxOfPos(q.pos).max[1], bad: e.open + e.nonManifold + e.degenerate + e.flipped }; });
    assert.strictEqual(tip.bad, 0); assert.ok(Math.abs(tip.drop - 1.5 * (Math.sqrt(5) - 1)) < 0.02, "a pyramid stretched along x: its top ridge comes down by r(√5 − 1) = 1.854 mm (the first version: 0.33): " + tip.drop);
  });

  await check("Round edges is quick enough to use (timed in this browser): a block, a plate with a hole, a cylinder and the library's gear", async () => {
    const r = await page.evaluate(() => { const C = window.SyokMesh3DCore, P = window.SyokMesh3DPro, out = [], go = (name, g, radius) => { const t0 = performance.now(), q = P.roundEdges(g, radius), ms = performance.now() - t0, e = P.edgeStats(q); out.push({ name, radius, ms: Math.round(ms), from: g.idx.length / 3, tris: q.idx.length / 3, edges: q.edges, bad: e.open + e.nonManifold + e.degenerate + e.flipped }); };
      go("block 40 × 20 × 10", C.boxGeom(40, 20, 10), 2); go("plate 40 × 6 × 30 with a 10 mm hole", P.csg(C.boxGeom(40, 6, 30), C.cylinderGeom(5, 5, 20, 48), "subtract"), 1); go("cylinder, 48 sides", C.cylinderGeom(10, 10, 20, 48), 2); go("gear", P.KINDS.gear.make({}), 0.3); go("3D text SYOK", P.KINDS.text.make({}), 0.2); return out; });
    for (const x of r) console.log(`     (${x.name}, radius ${x.radius}: ${x.ms} ms — ${x.edges} sharp edges, ${x.from} → ${x.tris} triangles)`);
    assert.deepStrictEqual(r.map((x) => x.bad), [0, 0, 0, 0, 0]); for (const x of r.slice(0, 3)) assert.ok(x.ms < 2000, x.name + " took " + x.ms + " ms (the aim for an ordinary part is under 2 seconds)"); for (const x of r) assert.ok(x.ms < 15000 && x.tris < 200000, x.name + ": " + x.ms + " ms, " + x.tris + " triangles"); // (the job limit aims at 3 seconds for the biggest job let through; 15 is only so that a busy test machine does not fail this)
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

  // A joined pattern is a join: like a hole, it must wait for the engine, on every path — the button, a saved edit list, the AI.
  // (Five overlapping rods are 18,920 triangles: the built-in cutter refuses that, the engine joins it.)
  const RODS = [{ op: "add_model", kind: "thread", x: 0, y: 4, z: 0, v: 2 }, { op: "pattern", target: { part: "thread" }, count: 5, spacing: 6, join: true }];
  const rods = (pg) => pg.evaluate(() => { const S = window.SyokMesh3D._state(), P = window.SyokMesh3DPro, p = S.hist.model.parts.find((q) => q.name === "thread"), e = p ? P.edgeStats(p) : null; return { ops: S.hist.ops.length, parts: S.hist.model.parts.map((q) => q.name), note: S.note, kind: S.noteKind, engine: P.engineName(), bad: e ? e.open + e.nonManifold + e.degenerate + e.flipped : -1, pieces: p ? P.components(p).length : 0, wide: p ? Math.round(window.SyokMesh3DCore.partBox(p).size[0] * 1000) / 1000 : 0 }; });
  await check("a joined pattern made with the button while the cutting engine is still arriving waits for it, and is then made by the engine", async () => {
    const g = held(), { pg, thrown } = await visit(g.hold); assert.strictEqual(await pg.evaluate(() => window.SyokMesh3DPro.engineState), "loading");
    try { await pg.evaluate(() => window.SyokMesh3DPro._act("new")); await pg.waitForTimeout(300); await pg.evaluate(() => { const S = window.SyokMesh3D._state(), C = window.SyokMesh3DCore; S.hist.apply(C.stampNew([{ op: "add_model", kind: "thread", x: 0, y: 4, z: 0 }])); S.selected = "thread"; window.SyokMesh3D.api().afterEdit(""); });
      await pg.click('.m3p-rb[data-tab="tools"]'); await pg.waitForTimeout(120); await pg.click('details[data-acc="pattern"] > summary'); await pg.waitForTimeout(80); await pg.fill("#m3pPn", "5"); await pg.fill("#m3pPs", "6"); await pg.check("#m3pPj"); await pg.click("#m3pPgo"); } catch (e) { await explain(pg, e); }
    const early = await rods(pg); assert.deepStrictEqual([early.ops, early.note], [1, "Getting the cutting engine ready…"], "held back, not refused: " + JSON.stringify(early));
    g.letIn(); await pg.waitForFunction(() => window.SyokMesh3D._state().hist.ops.length === 2, null, { timeout: 30000 }); await pg.waitForTimeout(300);
    const r = await rods(pg); assert.deepStrictEqual([r.parts, r.engine, r.bad, r.pieces, r.kind, r.wide], [["base plate", "thread"], "manifold", 0, 1, "ok", 32], JSON.stringify(r)); assert.ok(/Made 5 joined copies of thread in a row/.test(r.note), r.note);
    assert.deepStrictEqual(thrown, []); await pg.close();
  });
  await check("a saved edit list with a joined pattern, opened while the cutting engine is still arriving, waits and replays every edit (it used to drop the pattern as “too detailed”)", async () => {
    const g = held(), { pg, thrown } = await visit(g.hold);
    await pg.evaluate(async (ops) => { const C = window.SyokMesh3DCore, a = window.SyokMesh3D.api(), b = C.boxGeom(120, 4, 120), p = C.newPart("base plate", b.pos, b.idx); for (let i = 1; i < p.pos.length; i += 3) p.pos[i] += 2; const buf = await a.toGlb({ parts: [p] }), u = new Uint8Array(buf); let s = ""; for (let i = 0; i < u.length; i += 0x8000) s += String.fromCharCode.apply(null, u.subarray(i, i + 0x8000));
      const R = window.__room; R.models.rods = { id: "rods", name: "Rods", file: "Rods.glb", mime: "model/gltf-binary", size: u.length, chunks: 1, ready: true, createdBy: "Tester", versions: [{ v: 1, by: "Tester", note: "", ops }] }; R.chunks["rods:0"] = btoa(s); window.__open = window.SyokMesh3D.openShared("rods"); }, RODS);
    await pg.waitForTimeout(600); assert.strictEqual(await pg.evaluate(() => { const S = window.SyokMesh3D._state(); return S.hist ? S.hist.ops.length : 0; }), 0, "nothing replayed yet: waiting for the engine");
    g.letIn(); await pg.evaluate(() => window.__open); await pg.waitForFunction(() => /Opened “Rods”/.test(window.SyokMesh3D._state().note) || /could not be replayed/.test(window.SyokMesh3D._state().note), null, { timeout: 30000 }); await pg.waitForTimeout(200);
    const r = await rods(pg); assert.deepStrictEqual([r.ops, r.parts, r.engine, r.bad, r.pieces, r.wide], [2, ["base plate", "thread"], "manifold", 0, 1, 32], JSON.stringify(r)); assert.ok(!/could not be replayed/.test(r.note), r.note);
    assert.deepStrictEqual(thrown, []); await pg.close();
  });
  await check("a joined pattern the AI asks for while the cutting engine is still arriving waits for it (it used to be checked on the fallback cutter and refused)", async () => {
    const g = held(), { pg, thrown } = await visit(g.hold);
    try { await pg.evaluate((ops) => { window.__ai = () => ({ ops, say: "Five rods side by side, joined." }); window.SyokMesh3DPro._act("new"); }, RODS.map((o) => { const c = { ...o }; delete c.v; return c; })); await pg.waitForTimeout(300);
      await pg.click('.m3p-rb[data-tab="edit"]'); await pg.waitForTimeout(120); await pg.fill("#m3Prompt", "five threaded rods side by side, joined"); await pg.click("#m3Go"); } catch (e) { await explain(pg, e); }
    await pg.waitForTimeout(600); const early = await rods(pg); assert.strictEqual(early.ops, 0, "still waiting: " + JSON.stringify(early)); assert.notStrictEqual(early.kind, "err", early.note);
    g.letIn(); await pg.waitForFunction(() => window.SyokMesh3D._state().hist.ops.length === 2, null, { timeout: 30000 }); await pg.waitForTimeout(300);
    const r = await rods(pg); assert.deepStrictEqual([r.parts, r.engine, r.bad, r.pieces, r.wide], [["base plate", "thread"], "manifold", 0, 1, 32], JSON.stringify(r)); assert.ok(/Applied/.test(r.note), r.note);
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

  // Text sizes as a signed-in user sees them (the app's sx-on mode with app/shell.css, whose p/li/label/button rules are 14px):
  // normal text in 3D Studio is never above 13.5px, on every panel with every fold-out open and in every menu, at desktop and phone
  // widths, and no text is cut off. The only bigger things are these, each on purpose:
  const BIG_OK = [
    ["#sheet-mesh .sheet-head h2", "the sheet title (the app's title style, the same on every sheet)"],
    ["#sheet-mesh .sheet-close", "the ✕ close icon (the same on every sheet)"],
    [".m3p-rb", "the left rail's emoji icons (19px)"],
    [".m3p-vb", "the viewer's emoji icon buttons (15px)"],
    [".m3p-tile > i", "the big emoji icons on the tiles (21px)"]];
  await check("text sizes (signed in, sx-on): every 3D Studio panel and menu keeps normal text at 13.5px or less, and nothing is cut off, at 1280, 637 and 390 px wide", async () => {
    const pg = await ctx.newPage(), thrown = []; pg.on("pageerror", (e) => thrown.push(e.message));
    await pg.setViewportSize({ width: 1280, height: 900 }); await pg.goto(origin + "/sx");
    await pg.waitForFunction(() => window.SyokMesh3DPro && window.SyokMesh3DPro.layout && window.SyokAstra && document.querySelector('.m3p-rb[data-tab="edit"]'), null, { timeout: 90000 });
    const live = await pg.evaluate(() => ({ on: document.documentElement.classList.contains("sx-on"), shell: [...document.styleSheets].some((s) => /\/app\/shell\.css$/.test(s.href || "")), body: getComputedStyle(document.body).fontSize, h2: getComputedStyle(document.querySelector("#m3Title")).fontSize }));
    assert.deepStrictEqual(live, { on: true, shell: true, body: "14px", h2: "20px" }, "the test page is the live signed-in look (sx-on, app/shell.css: body 14px, sheet title 20px)");
    await pg.click('#m3Side .m3p-tile[data-act="new"]'); await pg.waitForFunction(() => document.querySelector("#m3View canvas"), null, { timeout: 90000 }); await pg.waitForTimeout(400);
    const scan = (only) => pg.evaluate(({ ok, only }) => {
      const roots = only ? [...document.querySelectorAll(only)] : [document.getElementById("sheet-mesh"), ...document.querySelectorAll(".m3p-modal,#m3Tip")];
      const name = (el) => el.tagName + (el.id ? "#" + el.id : "") + (typeof el.className === "string" && el.className.trim() ? "." + el.className.trim().split(/\s+/).join(".") : "");
      const FORM = /^(INPUT|SELECT|TEXTAREA)$/, NOTEXT = /^(range|color|checkbox|radio|file|hidden)$/;
      const textRect = (el) => { let r = null; for (const n of el.childNodes) if (n.nodeType === 3) for (const w of n.textContent.matchAll(/\S+/g)) { const rg = document.createRange(); rg.setStart(n, w.index); rg.setEnd(n, w.index + w[0].length); for (const q of rg.getClientRects()) { if (!q.width || !q.height) continue; r = r ? { l: Math.min(r.l, q.left), t: Math.min(r.t, q.top), r: Math.max(r.r, q.right), b: Math.max(r.b, q.bottom) } : { l: q.left, t: q.top, r: q.right, b: q.bottom }; } } return r; }; // the words only: a space where a line wraps may hang past the edge
      const big = [], cut = [];
      for (const rt of roots) for (const el of [rt, ...rt.querySelectorAll("*")]) {
        if (el.closest("svg,canvas,script,style,option")) continue;
        if (!el.checkVisibility({ visibilityProperty: true, opacityProperty: true })) continue; // (a tooltip that has faded out is not on screen)
        const box = el.getBoundingClientRect(); if (!box.width || !box.height) continue;
        const form = FORM.test(el.tagName) && !NOTEXT.test(el.type || ""), tr = form ? null : textRect(el); if (!form && !tr) continue;
        const cs = getComputedStyle(el), fs = parseFloat(cs.fontSize), txt = (form ? el.value || el.placeholder || "(" + el.tagName.toLowerCase() + ")" : el.textContent).trim().replace(/\s+/g, " ").slice(0, 40);
        if (fs > 13.5 && !ok.some((s) => el.matches(s))) big.push(name(el) + " " + fs + "px “" + txt + "”");
        if (form) continue;
        let sx = false, sy = false, bad = "";
        for (let a = el; a && a !== document.documentElement && !bad; a = a.parentElement) {
          const s = getComputedStyle(a), ar = a.getBoundingClientRect(), ell = s.textOverflow === "ellipsis";
          if (/hidden|clip/.test(s.overflowX) && !sx && !ell && (tr.l < ar.left - 1 || tr.r > ar.right + 1)) bad = "cut on the side by " + name(a);
          if (/hidden|clip/.test(s.overflowY) && !sy && !ell && (tr.t < ar.top - 1 || tr.b > ar.bottom + 1)) bad = "cut at the top/bottom by " + name(a);
          if (/auto|scroll/.test(s.overflowX)) sx = true; if (/auto|scroll/.test(s.overflowY)) sy = true;
          if (a === el && s.display !== "inline" && !ell && (tr.l < ar.left - 1 || tr.r > ar.right + 1)) bad = "runs out of its own box on the side"; // (not up and down: a glyph's height is taller than a tight line, e.g. an emoji at line-height 1)
        }
        if (!bad && !sx && (tr.l < -1 || tr.r > innerWidth + 1)) bad = "off the screen";
        if (bad) cut.push(name(el) + " “" + txt + "” " + bad);
      }
      const body = document.querySelector("#sheet-mesh .sheet-body"); if (body.scrollWidth > body.clientWidth + 1) cut.push("the sheet scrolls sideways (" + body.scrollWidth + " > " + body.clientWidth + ")");
      return { big, cut };
    }, { ok: BIG_OK.map((x) => x[0]), only });
    const report = {}, problems = [];
    for (const [w, h] of [[1280, 900], [637, 900], [390, 844]]) {
      await pg.setViewportSize({ width: w, height: h }); await pg.waitForTimeout(250); report[w] = {};
      for (const t of ["edit", "look", "tools", "library", "animate", "check", "astra", "generate", "team", "export"]) {
        await pg.click(`.m3p-rb[data-tab="${t}"]`); await pg.waitForTimeout(150);
        await pg.evaluate(() => document.querySelectorAll("#sheet-mesh details").forEach((d) => { d.open = true; })); await pg.waitForTimeout(150);
        const r = await scan(); report[w][t] = r.big.length;
        for (const b of r.big) problems.push(w + "px " + t + ": too big: " + b); for (const c of r.cut) problems.push(w + "px " + t + ": " + c);
      }
      let menus = 0;
      for (const m of await pg.$$eval(".m3p-mb", (bs) => bs.map((b) => b.dataset.menu))) {
        await pg.click(`.m3p-mb[data-menu="${m}"]`); await pg.waitForTimeout(80);
        const r = await scan(`.m3p-menu:has(.m3p-mb[data-menu="${m}"])`); menus += r.big.length;
        const under = await pg.evaluate((m) => [...document.querySelector(`.m3p-mb[data-menu="${m}"]`).parentNode.querySelectorAll(".m3p-it")].filter((it) => { const q = it.getBoundingClientRect(), x = q.left + q.width / 2, y = q.top + q.height / 2; return y < innerHeight && !it.contains(document.elementFromPoint(x, y)); }).map((it) => it.textContent.trim()), m);
        for (const u of under) problems.push(w + "px menu " + m + ": “" + u + "” is hidden under something else"); // (the left rail used to cover the open menu)
        await pg.click(`.m3p-mb[data-menu="${m}"]`);
        for (const b of r.big) problems.push(w + "px menu " + m + ": too big: " + b); for (const c of r.cut) problems.push(w + "px menu " + m + ": " + c);
      }
      report[w].menus = menus;
    }
    console.log("   elements above 13.5px (not counting the listed exceptions):", JSON.stringify(report));
    if (process.env.M3_TEXT_DUMP) fs.writeFileSync(process.env.M3_TEXT_DUMP, problems.join("\n")); // M3_TEXT_DUMP=<file>: the full list, for fixing
    assert.deepStrictEqual(problems, [], problems.length + " problems:\n" + problems.slice(0, 60).join("\n"));
    assert.deepStrictEqual(thrown, []); await pg.close();
  });

  // "≤ 13.5px" alone would also pass if 3D Studio's own sizes were lost and everything fell back to one size. So, signed in (sx-on), each
  // part must show exactly the size its own style sheet gives it (values from the CSS in mesh3d-pro.js, mesh3d-astra.js and mesh3d.js).
  await check("text sizes (signed in, sx-on): each part keeps exactly the size 3D Studio's own style sheet gives it, also in the AR window and the hover bubble; an open menu is not covered by the bubble", async () => {
    const pg = await ctx.newPage(), thrown = []; pg.on("pageerror", (e) => thrown.push(e.message));
    await pg.setViewportSize({ width: 1280, height: 900 }); await pg.goto(origin + "/sx");
    await pg.waitForFunction(() => window.SyokMesh3DPro && window.SyokMesh3DPro.layout && window.SyokAstra && document.querySelector('.m3p-rb[data-tab="edit"]'), null, { timeout: 90000 });
    assert.ok(await pg.evaluate(() => document.documentElement.classList.contains("sx-on")));
    const wrong = (await pg.evaluate(() => [["m3Css", ".m3-"], ["m3pCss", ".m3p-"], ["astCss", ".ast-"]].filter(([id, own]) => !(document.getElementById(id).textContent.includes("html.sx-on:not(#m3sx) " + own))).map(([id]) => id))).map((id) => "style sheet #" + id + " does not carry its sizes for the signed-in look");
    await pg.click('#m3Side .m3p-tile[data-act="new"]'); await pg.waitForFunction(() => document.querySelector("#m3View canvas"), null, { timeout: 90000 }); await pg.waitForTimeout(400);
    const expect = async (where, table) => { const r = await pg.evaluate((table) => table.map(([sel, px]) => { const els = [...document.querySelectorAll(sel)].filter((e) => e.checkVisibility({ visibilityProperty: true }) && e.getBoundingClientRect().width > 0); return [sel, px, els.length, [...new Set(els.map((e) => getComputedStyle(e).fontSize))]]; }), table);
      for (const [sel, px, n, got] of r) if (!n) wrong.push(where + ": nothing on screen matches " + sel); else if (got.length !== 1 || got[0] !== px + "px") wrong.push(where + ": " + sel + " is " + got.join("/") + ", meant to be " + px + "px"); };
    const open = async (t) => { await pg.click(`.m3p-rb[data-tab="${t}"]`); await pg.waitForTimeout(150); await pg.evaluate(() => document.querySelectorAll("#sheet-mesh details").forEach((d) => { d.open = true; })); await pg.waitForTimeout(150); };
    await open("edit"); await expect("edit", [[".m3p-mb", 12.5], [".m3p-rb", 19], [".m3p-vb", 15], [".m3p-part", 12.5], [".m3p-part small", 11], [".m3p-bx h3", 13.5], [".m3p-btn.sm", 12], [".m3p .note", 12], [".m3-hud", 12], ["#m3Root", 13.5]]);
    await open("tools"); await expect("tools", [[".m3p-acc>summary", 13], ['.m3p-row label:not([style*="font-size"])', 11.5], [".m3p input:not([type=range]):not([type=color]):not([type=checkbox])", 12.5], [".m3p select", 12.5], [".m3p-btn:not(.sm)", 12.5],
      ['details[data-acc="round"] > summary', 13], ['details[data-acc="round"] .m3p-row label', 11.5], ["#m3pRr", 12.5], ["#m3pRm", 12.5], ["#m3pRgo", 12], ['details[data-acc="round"] p.note', 12]]); // (Round edges, #542)
    await open("look"); await expect("look", [['label[style*="font-size:12px"]', 12]]);
    await open("library"); await expect("library", [[".m3p-tile", 11.5], [".m3p-tile > i", 21]]);
    await open("astra"); await expect("astra", [[".ast-b h3", 13.5], [".ast-b label", 11.5], [".ast-b p.note", 12], [".ast-b input", 12.5], [".ast-b textarea", 12.5], [".ast-btn.sm", 11.5], [".ast-btn:not(.sm)", 12.5]]);
    await open("generate"); await expect("generate", [["#m3Side .btn", 12.5]]);
    await pg.click('.m3p-mb[data-menu="File"]'); await pg.waitForTimeout(100); await expect("File menu", [[".m3p-it", 12.5]]); await pg.click('.m3p-mb[data-menu="File"]');
    await pg.click('.m3p-mb[data-menu="Edit"]'); await pg.waitForTimeout(100); await expect("Edit menu", [[".m3p-it small", 11]]); await pg.click('.m3p-mb[data-menu="Edit"]');
    // the hover bubble: 12px; and when the menu under the mouse opens, the bubble goes, so it does not cover the menu's first item
    await pg.mouse.move(5, 5); await pg.waitForTimeout(200); await pg.hover('.m3p-mb[data-menu="Tools"]'); await pg.waitForFunction(() => { const t = document.getElementById("m3Tip"); return t && t.classList.contains("on"); }, null, { timeout: 5000 });
    await expect("hover bubble", [["#m3Tip", 12]]);
    await pg.click('.m3p-mb[data-menu="Tools"]'); await pg.waitForTimeout(400);
    const bubble = await pg.evaluate(() => { const t = document.getElementById("m3Tip"), it = document.querySelector('.m3p-mb[data-menu="Tools"]').parentNode.querySelector(".m3p-it"), a = t.getBoundingClientRect(), b = it.getBoundingClientRect(); return { on: t.classList.contains("on"), over: t.classList.contains("on") && a.right > b.left && a.left < b.right && a.bottom > b.top && a.top < b.bottom }; });
    if (bubble.on || bubble.over) wrong.push("the hover bubble is still up (" + (bubble.over ? "over the menu's first item" : "beside the open menu") + ") after the menu opened"); await pg.click('.m3p-mb[data-menu="Tools"]'); await pg.mouse.move(5, 5);
    // the AR window (on <body>, outside the panel): model-viewer is replaced by an empty stand-in so nothing is fetched
    await pg.evaluate(() => { if (!customElements.get("model-viewer")) customElements.define("model-viewer", class extends HTMLElement {}); });
    await open("export"); await pg.click('.m3p-tile[data-act="x:ar"]'); await pg.waitForSelector(".m3p-modal", { timeout: 20000 }); await pg.waitForTimeout(150);
    await expect("AR window", [[".m3p-modal h3", 13.5], [".m3p-modal p.note", 12.5], [".m3p-modal .m3p-btn", 12.5]]);
    await pg.click("#m3pArX"); assert.strictEqual(await pg.$(".m3p-modal"), null, "the AR window closes");
    if (process.env.M3_TEXT_DUMP) fs.writeFileSync(process.env.M3_TEXT_DUMP + ".sizes", wrong.join("\n"));
    assert.deepStrictEqual(wrong, [], wrong.length + " wrong: " + wrong.join(" | ")); assert.deepStrictEqual(thrown, []); await pg.close();
  });

  const roundByHand = async (pg) => { try { await pg.evaluate(() => window.SyokMesh3DPro._act("new")); await pg.waitForTimeout(400); await pg.click('.m3p-rb[data-tab="edit"]'); await pg.waitForTimeout(120); await pg.click('.m3p-part[data-part="base plate"]'); await pg.waitForTimeout(150); await pg.evaluate(() => window.SyokMesh3DPro._act("tool:round")); await pg.waitForTimeout(150); await pg.fill("#m3pRr", "1"); await pg.click("#m3pRgo"); } catch (e) { await explain(pg, e); } };
  const PLATE_ROUNDED = 118 * 2 * 118 + 2 * (118 * 2 + 2 * 118 + 118 * 118) + Math.PI * (118 + 2 + 118) + (4 / 3) * Math.PI; // the 120 × 4 × 120 plate with every edge rounded to 1 mm

  await check("Round edges asked for while the cutting engine is still arriving waits for it, then rounds — it is never refused for arriving early", async () => {
    const g = held(), { pg, thrown } = await visit(g.hold); assert.strictEqual(await pg.evaluate(() => window.SyokMesh3DPro.engineState), "loading"); await roundByHand(pg);
    await pg.waitForFunction(() => /cutting engine/.test(window.SyokMesh3D._state().note), null, { timeout: 10000 }); // (first “Working…”, one drawn frame later the step itself, which finds the engine still on its way)
    const early = await look(pg); assert.deepStrictEqual([early.ops, early.state, early.note], [0, "loading", "Getting the cutting engine ready…"], "not rounded yet: " + JSON.stringify(early));
    g.letIn(); await pg.waitForFunction(() => window.SyokMesh3D._state().hist.ops.length === 1, null, { timeout: 30000 }); await pg.waitForTimeout(300);
    const late = await look(pg); assert.deepStrictEqual([late.state, late.engine, late.bad, late.kind], ["ready", "manifold", 0, "ok"], JSON.stringify(late)); assert.ok(/Rounded the sharp edges of base plate with a 1 mm radius/.test(late.note), late.note);
    assert.ok(late.vol <= PLATE_ROUNDED + 0.5 && late.vol > PLATE_ROUNDED * 0.999, "the plate with rounded edges, by the formula: " + late.vol + " against " + PLATE_ROUNDED); assert.deepStrictEqual(thrown, []); await pg.close();
  });

  await check("Round edges without the cutting engine (it could not be fetched): refused in plain words, the part untouched", async () => {
    const { pg, thrown } = await visit((pg) => pg.route("**/app/vendor/manifold/**", (route) => route.abort()));
    await pg.waitForFunction(() => window.SyokMesh3DPro.engineState === "off", null, { timeout: 30000 }); await roundByHand(pg); await pg.waitForTimeout(500);
    const s = await look(pg); assert.deepStrictEqual([s.ops, s.engine, s.kind, Math.round(s.vol)], [0, "built-in", "err", 57600], JSON.stringify(s)); assert.ok(/Round edges needs the exact cutting engine, and it has not loaded\. Check your connection, reload the page and try again\./.test(s.note), s.note);
    assert.deepStrictEqual(thrown, [], "and nothing was thrown on the page"); await pg.close();
  });

  // ---- four small defects found by a live test (15 Dec 2026). Each check below fails on the app as it was before the fix.
  await check("the 3D view's line (“selected: …”) follows the selection: clicking empty space deselects, and the line says so like the tools panel does", async () => {
    const { pg, thrown } = await visit(async () => {}); await pg.click('#m3Side .m3p-tile[data-act="new"]'); await pg.waitForFunction(() => document.querySelector("#m3View canvas"), null, { timeout: 90000 }); await pg.waitForTimeout(600);
    const box = await pg.locator("#m3View canvas").boundingBox(), hud = () => pg.textContent(".m3-hud"), sel = () => pg.evaluate(() => window.SyokMesh3D._state().selected);
    await pg.mouse.click(box.x + box.width / 2, box.y + box.height / 2); await pg.waitForTimeout(250);
    assert.strictEqual(await sel(), "base plate", "clicking the plate selects it"); assert.ok((await hud()).includes("selected: base plate"), "the line names it: " + await hud());
    await pg.mouse.click(box.x + 6, box.y + 6); await pg.waitForTimeout(250);
    assert.strictEqual(await sel(), null, "clicking empty space deselects"); assert.ok(!(await hud()).includes("selected:") && (await hud()).includes("tap a part to select it"), "the line no longer names a part: " + await hud());
    await pg.mouse.click(box.x + box.width / 2, box.y + box.height / 2); await pg.waitForTimeout(250); assert.ok((await hud()).includes("selected: base plate"), "selected again");
    await pg.focus('.m3p-rb[data-tab="edit"]'); await pg.keyboard.press("Escape"); await pg.waitForTimeout(250); assert.ok(!(await hud()).includes("selected:"), "Escape deselects and the line follows: " + await hud());
    assert.deepStrictEqual(thrown, []); await pg.close();
  });

  await check("Escape with a menu open closes only the menu, not the whole 3D Studio panel (the app closes its panel on any Escape that reaches the page)", async () => {
    const { pg, thrown } = await visit(async () => {});
    await pg.evaluate(() => { document.addEventListener("keydown", (e) => { if (e.key === "Escape") document.getElementById("sheet-mesh").classList.remove("open"); }); }); // what app/index.html does: document.addEventListener("keydown", e => Escape → closeSheet())
    const open = () => pg.evaluate(() => document.getElementById("sheet-mesh").classList.contains("open")), menu = () => pg.evaluate(() => [...document.querySelectorAll(".m3p-dd")].filter((d) => !d.hidden).length);
    await pg.click('.m3p-mb[data-menu="File"]'); assert.strictEqual(await menu(), 1, "the File menu is open"); await pg.keyboard.press("Escape"); await pg.waitForTimeout(150);
    assert.strictEqual(await menu(), 0, "Escape closed the menu"); assert.strictEqual(await open(), true, "the 3D Studio panel is still open");
    await pg.click('.m3p-mb[data-menu="Edit"]'); await pg.evaluate(() => document.activeElement && document.activeElement.blur()); await pg.keyboard.press("Escape"); await pg.waitForTimeout(150);
    assert.strictEqual(await menu(), 0, "closed with the focus elsewhere too"); assert.strictEqual(await open(), true, "still open");
    await pg.keyboard.press("Escape"); await pg.waitForTimeout(150); assert.strictEqual(await open(), false, "with no menu open, Escape still reaches the app as before");
    assert.deepStrictEqual(thrown, []); await pg.close();
  });

  await check("Add menu on an empty studio: a shape starts a new project and shows the Shape library with that shape chosen (also “All shapes…”)", async () => {
    const { pg, thrown } = await visit(async () => {}); const side = () => pg.evaluate(() => ({ text: document.querySelector("#m3Side").textContent, parts: (window.SyokMesh3D._state().parts || (window.SyokMesh3D._state().hist ? window.SyokMesh3D._state().hist.model.parts.map((p) => p.name) : null)), lib: window.SyokMesh3DPro._st.lib, add: !!document.querySelector("#m3pLgo") }));
    assert.ok((await side()).text.includes("Start here"), "starts empty");
    await pg.click('.m3p-mb[data-menu="Add"]'); await pg.click('.m3p-dd .m3p-it[data-act="lib:rounded_box"]'); await pg.waitForTimeout(500);
    let v = await side(); assert.ok(!v.text.includes("Start here"), "the Start here box is gone"); assert.deepStrictEqual(v.parts, ["base plate"], "a new project was started"); assert.strictEqual(v.lib, "rounded_box"); assert.ok(v.add, "the form with the Add to model button is showing");
    await pg.close();
    const g = await visit(async () => {}); await g.pg.click('.m3p-mb[data-menu="Add"]'); await g.pg.click('.m3p-dd .m3p-it[data-act="tab:library"]'); await g.pg.waitForTimeout(500);
    const t = await g.pg.evaluate(() => ({ start: document.querySelector("#m3Side").textContent.includes("Start here"), parts: window.SyokMesh3D._state().hist ? window.SyokMesh3D._state().hist.model.parts.map((p) => p.name) : null, tiles: document.querySelectorAll("#m3Side .m3p-tile[data-lib]").length }));
    assert.deepStrictEqual([t.start, t.parts], [false, ["base plate"]], "All shapes… starts a new project too"); assert.ok(t.tiles >= 10, "and shows the shape tiles: " + t.tiles);
    assert.deepStrictEqual(thrown.concat(g.thrown), []); await g.pg.close();
  });

  await check("the hover bubble of the Add button goes as the menu opens, so it never covers “Rounded box” (and does not come back while the menu is open)", async () => {
    const { pg, thrown } = await visit(async () => {}); await pg.mouse.move(5, 5); await pg.waitForTimeout(200);
    await pg.hover('.m3p-mb[data-menu="Add"]'); await pg.waitForFunction(() => { const t = document.getElementById("m3Tip"); return t && t.classList.contains("on"); }, null, { timeout: 5000 });
    assert.ok(/Add menu/.test(await pg.textContent("#m3Tip")), "the bubble is the Add button's");
    await pg.click('.m3p-mb[data-menu="Add"]'); await pg.waitForTimeout(500);
    const r = await pg.evaluate(() => { const t = document.getElementById("m3Tip"), it = document.querySelector('.m3p-dd .m3p-it[data-act="lib:rounded_box"]'), a = t.getBoundingClientRect(), b = it.getBoundingClientRect(); return { on: t.classList.contains("on"), over: a.right > b.left && a.left < b.right && a.bottom > b.top && a.top < b.bottom, open: !it.closest(".m3p-dd").hidden }; });
    assert.strictEqual(r.open, true, "the menu is open"); assert.strictEqual(r.on, false, "the bubble is gone"); assert.strictEqual(r.on && r.over, false, "and not over the first item");
    await pg.click('.m3p-mb[data-menu="Add"]'); await pg.mouse.move(5, 5); await pg.waitForTimeout(200); // (close it, then the quick way a person does it: point and press at once, and by keyboard)
    await pg.click('.m3p-mb[data-menu="Add"]'); await pg.waitForTimeout(500); assert.strictEqual(await pg.evaluate(() => document.getElementById("m3Tip").classList.contains("on")), false, "pointing and pressing at once: no bubble over the open menu");
    await pg.click('.m3p-mb[data-menu="Add"]'); await pg.mouse.move(5, 5); await pg.focus('.m3p-mb[data-menu="Add"]'); await pg.keyboard.press("Enter"); await pg.waitForTimeout(500);
    assert.strictEqual(await pg.evaluate(() => [document.getElementById("m3Tip").classList.contains("on"), !document.querySelector(".m3p-dd:not([hidden])")]).then((a) => a[1] ? "menu shut" : a[0] ? "bubble up" : "ok"), "ok", "opened by keyboard: no bubble over the open menu");
    await pg.mouse.move(5, 5); await pg.hover('.m3p-mb[data-menu="Add"]'); await pg.waitForTimeout(500); assert.strictEqual(await pg.evaluate(() => document.getElementById("m3Tip").classList.contains("on")), false, "no bubble for the button while its menu is open");
    assert.deepStrictEqual(thrown, []); await pg.close();
  });

  // ---- the "AI change" bar on the Pro screen: one Undo per AI request, Before | After, and the automatic check of what the change did
  const openBoxes = async (boxes, name = "ai-test.obj") => { await page.evaluate(async ({ boxes, name }) => { document.getElementById("sheet-mesh").classList.add("open"); const C = window.SyokMesh3DCore; const parts = boxes.map(([nm, w, h, d, x, y, z]) => { const g = C.boxGeom(w, h, d); for (let i = 0; i < g.pos.length; i += 3) { g.pos[i] += x; g.pos[i + 1] += y; g.pos[i + 2] += z; } return C.newPart(nm, g.pos, g.idx); }); await window.SyokMesh3D.openFile(new File([C.toOBJ({ parts })], name, { type: "text/plain" })); }, { boxes, name }); await W(400); await tab("edit"); };
  const ai = (ops, say = "Done.") => page.evaluate(({ ops, say }) => { window.__ai = () => ({ ops, say }); }, { ops, say });
  const ask = async (text) => { await tab("edit"); await page.fill("#m3Prompt", text); await page.click("#m3Go"); await W(500); };
  const bar = () => page.evaluate(() => { const b = document.getElementById("m3AiBar"); return b ? { text: b.innerText.replace(/\s+/g, " ").trim(), head: document.getElementById("m3AiHead").textContent, chk: (document.getElementById("m3AiChk") || {}).innerText || null, items: [...b.querySelectorAll(".m3-ai-item")].map((e) => e.textContent) } : null; });
  const waitChk = async (re) => { await page.waitForFunction((src) => { const c = document.getElementById("m3AiChk"); return c && new RegExp(src).test(c.innerText); }, re.source, { timeout: 20000 }); };
  const two = [["left_box", 20, 20, 20, -30, 10, 0], ["right_box", 20, 20, 20, 30, 10, 0]];

  await check("AI bar (Pro): an AI reply with 3 edits = ONE Undo; the bar says '3 changes' and the size; Redo brings all 3 back", async () => {
    await openBoxes(two); await ai([{ op: "duplicate_part", target: { part: "left_box" }, y: 40 }, { op: "color", hex: "#00ff00", target: { part: "left_box" } }, { op: "resize", axis: "x", mm: 100 }], "Three edits.");
    const s0 = await state(); await ask("make three edits"); const b = await bar(); assert.ok(b, "the bar is on screen");
    assert.strictEqual(b.head, "AI made 3 changes. Size 80 × 20 × 20 → 100 × 75 × 25 mm · 2 → 3 parts");
    let s = await state(); assert.strictEqual(s.ops, 3); assert.strictEqual(await page.evaluate(() => window.SyokMesh3D._state().hist.groupCount()), 1);
    await page.evaluate(() => window.SyokMesh3DPro._act("undo")); await W(300); s = await state(); assert.strictEqual(s.ops, 0); assert.deepStrictEqual(s.parts, s0.parts); assert.deepStrictEqual(s.size, s0.size); assert.strictEqual(await bar(), null);
    assert.strictEqual(await page.evaluate(() => window.SyokMesh3D._state().log.at(-1).text), "Undid the AI change (3 edits)."); await page.evaluate(() => window.SyokMesh3DPro._act("redo")); await W(300); s = await state(); assert.strictEqual(s.ops, 3); assert.strictEqual(s.parts.length, 3); assert.strictEqual(await bar(), null);
  });

  await check("AI bar (Pro): Before | After — Before draws the old model and says so; a tool button, the menu Undo, Ctrl+Z, a prompt and a part tap change nothing; After returns", async () => {
    await openBoxes(two); await ai([{ op: "resize", axis: "x", mm: 200 }], "Wider."); await ask("wider");
    const sceneW = () => page.evaluate(() => { const V = window.SyokMesh3D.api().V, T = window.SyokMesh3D.api().T(); const bb = new T.Box3().setFromObject(V.group); return Math.round((bb.max.x - bb.min.x) * 10) / 10; });
    assert.strictEqual(await sceneW(), 200); await page.click("#m3AiBefore"); await W(250); assert.strictEqual(await sceneW(), 80, "the scene shows the old width"); assert.ok((await page.textContent(".m3-hud")).startsWith("Showing before the AI change"));
    await page.click('.m3p-part[data-part="left_box"]'); await W(150); let s = await state(); assert.strictEqual(s.selected, null, "a Parts-list tap picks nothing in Before"); assert.ok((await page.textContent(".m3-hud")).startsWith("Showing") === false, "refused → back on After");
    await page.click("#m3AiBefore"); await W(200); await page.evaluate(() => window.SyokMesh3DPro._act("undo")); await W(200); s = await state(); assert.strictEqual(s.ops, 1, "menu Undo refused in Before"); assert.strictEqual(await sceneW(), 200);
    await page.click("#m3AiBefore"); await W(200); await page.keyboard.press("Control+z"); await W(250); s = await state(); assert.strictEqual(s.ops, 1, "Ctrl+Z refused in Before"); 
    await page.click("#m3AiBefore"); await W(200); await page.evaluate(() => { window.__aiCalls = 0; window.__ai = () => { window.__aiCalls++; return { ops: [{ op: "scale", factor: 2 }], say: "x" }; }; }); await page.fill("#m3Prompt", "typed in before"); await page.keyboard.press("Enter"); await W(300);
    assert.strictEqual(await page.evaluate(() => window.__aiCalls), 0); s = await state(); assert.strictEqual(s.ops, 1); assert.strictEqual(await page.inputValue("#m3Prompt"), "typed in before");
    await page.click("#m3AiBefore"); await W(200); await page.evaluate(() => window.SyokMesh3DPro._act("dup")); await W(200); s = await state(); assert.strictEqual(s.ops, 1, "a tool action is refused in Before"); await page.click("#m3AiBefore"); await W(200); await page.click("#m3AiAfter"); await W(200); assert.strictEqual(await sceneW(), 200); assert.ok(!(await page.textContent(".m3-hud")).startsWith("Showing"));
    // keyboard reachable: Tab to the buttons and press Enter / Space
    await page.focus("#m3AiBefore"); await page.keyboard.press("Enter"); await W(200); assert.strictEqual(await page.evaluate(() => document.activeElement.id), "m3AiBefore", "focus stays on the button"); assert.strictEqual(await sceneW(), 80); await page.keyboard.press("Tab"); assert.strictEqual(await page.evaluate(() => document.activeElement.id), "m3AiAfter"); await page.keyboard.press("Space"); await W(200); assert.strictEqual(await sceneW(), 200);
    await page.keyboard.press("Tab"); assert.strictEqual(await page.evaluate(() => document.activeElement.id), "m3AiUndo"); await page.keyboard.press("Tab"); assert.strictEqual(await page.evaluate(() => document.activeElement.id), "m3AiKeep");
    assert.deepStrictEqual(await page.evaluate(() => ["m3AiBefore", "m3AiAfter", "m3AiUndo", "m3AiKeep"].map((id) => !!document.getElementById(id).textContent.trim() && document.getElementById(id).tagName)), ["BUTTON", "BUTTON", "BUTTON", "BUTTON"]);
  });

  await check("AI bar (Pro): Undo AI change takes back the whole request; Keep closes the bar and keeps the change; a later edit or a new request removes it", async () => {
    await openBoxes(two); await ai([{ op: "resize", axis: "y", mm: 60 }, { op: "color", hex: "#ff0000", target: { part: "left_box" } }], "Taller, red."); await ask("taller and red");
    await page.click("#m3AiUndo"); await W(300); let s = await state(); assert.strictEqual(s.ops, 0); assert.strictEqual(await bar(), null); assert.strictEqual(await page.evaluate(() => window.SyokMesh3D._state().log.at(-1).text), "Undid the AI change (2 edits).");
    await ask("again"); await page.click("#m3AiKeep"); await W(150); s = await state(); assert.strictEqual(await bar(), null); assert.strictEqual(s.ops, 2);
    await ask("again"); assert.ok(await bar()); await page.evaluate(() => window.SyokMesh3DPro._act("floor")); await W(300); assert.strictEqual(await bar(), null, "a later edit removes the bar");
    await ask("again"); assert.ok(await bar()); await ai([], "Fine."); await ask("is it fine?"); assert.strictEqual(await bar(), null, "a question closes the old bar");
    await ai([{ op: "resize", axis: "y", mm: 30 }]); await ask("again"); assert.ok(await bar()); await page.evaluate(() => window.SyokMesh3DPro._act("new")); await W(300); assert.strictEqual(await bar(), null, "a new project removes the bar");
  });

  await check("AI bar (Pro) check line: moving one box into another → '⚠ 1 new problem' naming both parts; clicking it selects a named part", async () => {
    await openBoxes(two); await ai([{ op: "move", target: { part: "right_box" }, x: -45 }], "Moved."); await page.evaluate(() => { window.SyokMesh3D._state().selected = null; }); await ask("move the right_box left");
    await waitChk(/new problem/); const b = await bar(); assert.ok(/^⚠ 1 new problem:/.test(b.chk), b.chk); assert.strictEqual(b.items.length, 1); assert.ok(b.items[0].includes("left_box") && b.items[0].includes("right_box"), b.items[0]);
    await page.click(".m3-ai-item"); await W(250); const s = await state(); assert.ok(["left_box", "right_box"].includes(s.selected), "selected " + s.selected); assert.ok(await bar(), "the bar stays");
  });

  await check("AI bar (Pro) check line: a recolour → '✓ No new problems'; a part that already floated before is not reported", async () => {
    await openBoxes(two); await ai([{ op: "color", hex: "#336699", target: { part: "left_box" } }], "Blue."); await ask("make the left_box blue"); await waitChk(/No new problems|new problem/); let b = await bar(); assert.ok(/^✓ No new problems/.test(b.chk), b.chk);
    await openBoxes([...two, ["floater", 10, 10, 10, 0, 80, 60]]); const pre = await page.evaluate(() => window.SyokMesh3DPro.printCheck(window.SyokMesh3D._state().hist.model, { bed: [220, 250, 220] }).issues.some((i) => /floating/.test(i.key))); assert.ok(pre, "the test model really has a floating part before the AI change");
    await ai([{ op: "color", hex: "#aa2200", target: { part: "left_box" } }], "Red."); await ask("make the left_box red"); await waitChk(/No new problems|new problem/); b = await bar(); assert.ok(/^✓ No new problems/.test(b.chk) && !/floater|floating/.test(b.text), b.text);
    // …but a part the AI makes float IS reported
    await openBoxes(two); await ai([{ op: "move", target: { part: "right_box" }, y: 60 }], "Lifted."); await ask("lift the right_box"); await waitChk(/new problem|No new/); b = await bar(); assert.ok(/⚠ 1 new problem/.test(b.chk) && /right_box/.test(b.items[0]) && /floating/.test(b.items[0]), JSON.stringify(b));
  });

  await check("AI bar (Pro) check line: it shows 'Checking…' first and does not block (the page paints between the change and the check)", async () => {
    await openBoxes(two); await ai([{ op: "color", hex: "#336699", target: { part: "left_box" } }], "Blue.");
    const seen = await page.evaluate(() => new Promise((res) => { const got = []; const mo = new MutationObserver(() => { const c = document.getElementById("m3AiChk"); if (c) got.push(c.innerText.trim().slice(0, 12)); }); mo.observe(document.getElementById("m3Side"), { childList: true, subtree: true, characterData: true }); document.getElementById("m3Prompt").value = "blue"; document.getElementById("m3Go").click(); setTimeout(() => { mo.disconnect(); res(got); }, 3500); }));
    assert.ok(seen.some((t) => /^Checking/.test(t)), JSON.stringify(seen)); assert.ok(seen.some((t) => /No new/.test(t)), JSON.stringify(seen)); assert.ok(seen.findIndex((t) => /^Checking/.test(t)) < seen.findIndex((t) => /No new/.test(t)));
  });

  await check("AI bar (Pro): several problems list at most 3 and a '+ N more' link opens the Print check tab", async () => {
    await openBoxes([["a", 20, 20, 20, 0, 10, 0], ["b", 20, 20, 20, 60, 10, 0], ["c", 20, 20, 20, 120, 10, 0], ["d", 20, 20, 20, 180, 10, 0], ["e", 20, 20, 20, -60, 10, 0]]);
    await ai([{ op: "move", target: { part: "b" }, x: -50 }, { op: "move", target: { part: "c" }, x: -105 }, { op: "move", target: { part: "d" }, x: -165 }, { op: "move", target: { part: "e" }, x: 55 }], "Pile them up.");
    await ask("pile them up"); await waitChk(/new problem/); const b = await bar(); const n = +/⚠ (\d+) new problems?/.exec(b.chk)[1]; assert.ok(n >= 4 && b.items.length === 3, JSON.stringify(b)); assert.ok(new RegExp(`\\+ ${n - 3} more`).test(b.chk), b.chk);
    await page.click("#m3AiMore"); await W(300); assert.strictEqual(await page.evaluate(() => document.querySelector('.m3p-rb.on').dataset.tab), "check");
  });

  await check("AI bar: the print-bed setting is used for the check, and no check line appears while the Pro core is missing", async () => {
    await openBoxes([["left_box", 20, 20, 20, -30, 10, 0]]); await tab("check"); await page.evaluate(() => { const sel = document.getElementById("m3pBed"); sel.value = [...sel.options][0].value; sel.dispatchEvent(new Event("change")); });
    const bedOpt = await page.evaluate(() => window.SyokMesh3DPro._st.bed); await tab("edit"); await ai([{ op: "resize", axis: "x", mm: 60 }], "Wider."); await ask("wider"); await waitChk(/No new|new problem/);
    assert.deepStrictEqual(await page.evaluate(() => window.SyokMesh3DPro.checkInfo({}).bed), bedOpt.split(",").map(Number));
    const gone = await page.evaluate(async () => { const P = window.SyokMesh3DPro, keep = P.editCheck; P.editCheck = undefined; document.getElementById("m3Prompt").value = "x"; window.__ai = () => ({ ops: [{ op: "resize", axis: "x", mm: 70 }], say: "ok" }); document.getElementById("m3Go").click(); await new Promise((r) => setTimeout(r, 600)); const r = { bar: !!document.getElementById("m3AiBar"), chk: !!document.getElementById("m3AiChk") }; P.editCheck = keep; return r; });
    assert.deepStrictEqual(gone, { bar: true, chk: false });
  });

  await check("AI bar text sizes (signed in, sx-on): each part of the bar keeps exactly the size 3D Studio's style sheet gives it (12px), and none is above 13.5px", async () => {
    const pg = await ctx.newPage(), thrown = []; pg.on("pageerror", (e) => thrown.push(e.message)); await pg.setViewportSize({ width: 1280, height: 900 }); await pg.goto(origin + "/sx");
    await pg.waitForFunction(() => window.SyokMesh3DPro && window.SyokMesh3DPro.layout && window.SyokAstra && window.SyokMesh3DPro.editCheck && document.querySelector('.m3p-rb[data-tab="edit"]'), null, { timeout: 90000 });
    assert.ok(await pg.evaluate(() => document.documentElement.classList.contains("sx-on") && getComputedStyle(document.body).fontSize === "14px"), "the live signed-in look");
    await pg.click('#m3Side .m3p-tile[data-act="new"]'); await pg.waitForFunction(() => document.querySelector("#m3View canvas"), null, { timeout: 90000 }); await pg.waitForTimeout(400);
    await pg.evaluate(() => { window.__ai = () => ({ ops: [{ op: "scale", factor: 1.5 }, { op: "duplicate_part", target: { part: "base plate" }, y: 30 }], say: "ok" }); }); await pg.click('.m3p-rb[data-tab="edit"]'); await pg.fill("#m3Prompt", "bigger"); await pg.click("#m3Go");
    await pg.waitForFunction(() => { const c = document.getElementById("m3AiChk"); return c && !/^Checking/.test(c.innerText.trim()); }, null, { timeout: 30000 }); await pg.waitForTimeout(200);
    const r = await pg.evaluate(() => { const q = (sel) => [...document.querySelectorAll(sel)].filter((e) => e.checkVisibility({ visibilityProperty: true }) && e.getBoundingClientRect().width > 0).map((e) => getComputedStyle(e).fontSize); const all = [...document.querySelectorAll("#m3AiBar, #m3AiBar *")].map((e) => parseFloat(getComputedStyle(e).fontSize)); return { head: q(".m3-ai-h"), seg: q(".m3-ai-seg button"), btn: q(".m3-ai-b"), chk: q(".m3-ai-chk"), item: q(".m3-ai-item"), max: Math.max(...all), n: all.length }; });
    for (const k of ["head", "seg", "btn", "chk"]) assert.ok(r[k].length && r[k].every((v) => v === "12px"), k + " is 12px: " + JSON.stringify(r)); assert.ok(r.max <= 13.5 && r.n >= 8, JSON.stringify(r)); assert.deepStrictEqual(thrown, []); await pg.close();
  });

  // ---- character sheets on the Pro screen: drop → carved at once; then the connected AI builder (Tripo, else Tencent, else TRELLIS) is used automatically
  const sh = { hf: [], tc: [], glbs: null };
  await ctx.route("**/worker/v1/mesh/hf/**", async (route) => {
    const r = route.request(), u = new URL(r.url()), rest = u.pathname.slice("/worker/v1/mesh/hf/".length), json = (o) => route.fulfill({ status: 200, contentType: "application/json", body: JSON.stringify(o) });
    (sh.hdr = sh.hdr || []).push((r.headers()["x-hf-space"] || "default") + "|" + (r.headers()["x-hf-api"] || "-"));
    if (rest === "upload") { sh.hf.push("upload"); return json(["/tmp/up" + sh.hf.length + ".png"]); }
    let m;
    if ((m = rest.match(/^call\/(\w+)$/))) { sh.hf.push(m[1] + " " + (r.postData() || "").length); (sh.bodies = sh.bodies || []).push([m[1], JSON.parse(r.postData() || "{}")]); sh.withSession = sh.withSession || new Set(); if ("session_hash" in JSON.parse(r.postData() || "{}")) sh.withSession.add("ev_" + m[1]); if (m[1] === "generate_and_extract_glb") sh.hfGen = JSON.parse(r.postData()); if (m[1] === "preprocess_images") sh.hfPre = JSON.parse(r.postData()); if (m[1] === "shape_generation") sh.hyGen = JSON.parse(r.postData()); return json({ event_id: "ev_" + m[1] }); }
    if ((m = rest.match(/^call\/(\w+)\/ev_/))) {
      // like the real TRELLIS Space (Gradio 5.34): a call that carried a session_hash gets its result stream refused (checked live, 24 Dec)
      if (sh.withSession && sh.withSession.has("ev_" + m[1])) return route.fulfill({ status: 200, contentType: "text/event-stream", body: "event: error\ndata: \"404: Session not found.\"\n\n" });
      if (m[1] === "shape_generation" && sh.hyFail) return route.fulfill({ status: 200, contentType: "text/event-stream", body: "event: error\ndata: null\n\n" });
      const out = { start_session: () => [], preprocess_images: () => [sh.hfPre.data[0].map((x) => ({ image: { path: "/p.png" } }))], preprocess_image: () => [{ path: "/p.png" }], generate_and_extract_glb: () => [null, null, { path: "/g.glb" }], shape_generation: () => [{ value: "/tmp/gradio/ab12/white_mesh.glb", __type__: "update" }, "", {}, 1234] }[m[1]](); return route.fulfill({ status: 200, contentType: "text/event-stream", body: "event: complete\ndata: " + JSON.stringify(out) + "\n\n" });
    }
    if (rest.startsWith("file=")) { sh.hf.push("file"); return route.fulfill({ status: 200, contentType: "model/gltf-binary", body: r.headers()["x-hf-api"] === "legacy" && sh.hyGlb ? sh.hyGlb : sh.glb }); }
    return route.fulfill({ status: 404, body: "{}" });
  });
  await ctx.route("**/worker/v1/tencent/**", async (route) => {
    const r = route.request(), u = new URL(r.url()), rest = u.pathname.slice("/worker/v1/tencent/".length), json = (o) => route.fulfill({ status: 200, contentType: "application/json", body: JSON.stringify(o) });
    if (rest === "status") return json({ account: true });
    if (rest === "3d" && r.method() === "POST") { sh.tc.push(JSON.parse(r.postData())); return json({ jobId: "job1" }); }
    if (rest === "3d/job1") return json({ status: "done", files: [{ type: "GLB", url: "https://x.example/m.glb" }] });
    if (rest === "3d/file") return route.fulfill({ status: 200, contentType: "model/gltf-binary", body: sh.glb });
    return route.fulfill({ status: 404, body: "{}" });
  });
  const sheetPage = async () => { await page.goto(origin + "/"); await page.waitForFunction(() => window.SyokMesh3DPro && window.SyokMesh3DPro.layout && window.SyokMesh3DPro.sheetTripo && document.querySelector("#m3Pro"), null, { timeout: 90000 }); await page.evaluate(() => { window.SyokMesh3DPro._st.pollMs = 80; }); };
  const sheetB64 = async () => { await page.evaluate(MK => { (0, eval)(MK); }, MK_SHEET.replace(/^const MK_SHEET = `|`;$/g, "")); return page.evaluate(() => window.__mkSheet(false)); };
  const dropSheet = (b64) => page.evaluate((b64) => { const b = Uint8Array.from(atob(b64), (c) => c.charCodeAt(0)), dt = new DataTransfer(); dt.items.add(new File([b], "sheet.png", { type: "image/png" })); document.getElementById("m3View").dispatchEvent(new DragEvent("drop", { dataTransfer: dt, bubbles: true, cancelable: true })); }, b64);
  const sState = () => page.evaluate(() => { const S = window.SyokMesh3D._state(), C = window.SyokMesh3DCore; return { name: S.name, parts: S.hist ? S.hist.model.parts.length : 0, size: S.hist ? C.modelBox(S.hist.model).size.map((v) => Math.round(v * 10) / 10) : null, slots: Object.keys(S.photos).sort(), extra: Object.keys(S.extra || {}), note: document.getElementById("m3Msg").textContent, alt: (() => { const bar = document.getElementById("m3SheetBar"); return bar && !bar.hidden ? (document.getElementById("m3Alt") || {}).textContent : null; })(), ops: S.hist ? S.hist.ops.length : -1 }; });
  const dropFresh = async (b64) => { await page.evaluate(() => { window.SyokMesh3D._state().name = "previous"; document.getElementById("m3Msg").textContent = ""; }); await dropSheet(b64); };
  const waitName = (n) => page.waitForFunction((n) => window.SyokMesh3D._state().name === n, n, { timeout: 180000 });
  const setKeys = (o) => page.evaluate((o) => { for (const [k, v] of Object.entries(o)) { if (v) localStorage.setItem(k, v); else localStorage.removeItem(k); } }, o);
  const TSK = "tsk_test1234567890", HF = "hf_abcdefgh12345";

  await check("sheet on the Pro screen, nothing connected: dropped → carved model loaded at once, pieces in the slots, the note names the views, no dialog, no AI call", async () => {
    await sheetPage(); const b64 = await sheetB64(); const dlg0 = dialogs.length, calls0 = tripo.calls.length;
    await page.evaluate(async () => { const a = window.SyokMesh3D.api(), C = a.C, g = C.boxGeom(20, 30, 20), buf = await window.SyokMesh3DPro.glb(a, { parts: [C.newPart("blob", g.pos, g.idx)] }); await fetch("/fixture.glb", { method: "POST", body: buf }); window.__fx = Array.from(new Uint8Array(buf)); });
    sh.glb = Buffer.from(await page.evaluate(() => window.__fx));
    await setKeys({ "syok.tripoKey": "", "syok.hfToken": "" }); await dropSheet(b64); await waitName("from sheet"); const s = await sState();
    assert.strictEqual(s.parts, 1); assert.ok(Math.abs(s.size[1] - 100) < 0.6 && Math.abs(s.size[0] - 75) <= 3.75, JSON.stringify(s.size)); assert.deepStrictEqual(s.slots, ["back", "front", "left", "right", "top"]); assert.deepStrictEqual(s.extra, ["angle1"]);
    assert.ok(/^Found a sheet with 6 views \(front, back, left, right, top \+ 1 angled\)\. Built the shape from front, (left|right) and top — \d+ s\./.test(s.note), s.note); assert.strictEqual(s.alt, null); assert.strictEqual(dialogs.length, dlg0); await W(500); assert.strictEqual(tripo.calls.length, calls0, "no AI call without a key");
  });

  await check("Tripo key saved: the straight views go to Tripo as ONE multi-view job (front, left, back, right), its model replaces the carved shape, and one click brings the carved shape back", async () => {
    const b64 = await sheetB64(); await setKeys({ "syok.tripoKey": TSK, "syok.hfToken": "" }); tripo.tasks.length = 0; tripo.uploads = 0; sh.hf.length = 0; sh.tc.length = 0;
    await dropFresh(b64); await waitName("Tripo model"); const s = await sState();
    assert.strictEqual(tripo.tasks.length, 1); assert.strictEqual(tripo.tasks[0].type, "multiview_to_model"); assert.deepStrictEqual(tripo.tasks[0].inputs.map((x) => Object.keys(x)[0]), ["front", "left", "back", "right"]); assert.ok(tripo.tasks[0].inputs.every((x) => /^tok\d+$/.test(Object.values(x)[0].file_token))); assert.strictEqual(tripo.uploads, 4);
    assert.deepStrictEqual(sh.hf, [], "Tripo is chosen first: TRELLIS was not called"); assert.deepStrictEqual(sh.tc, []);
    assert.deepStrictEqual(s.size, [20, 30, 20]); assert.ok(/^✓ Tripo model ready and loaded in place of the carved shape\./.test(s.note), s.note); assert.strictEqual(s.alt, "Use the carved shape");
    await page.click("#m3Alt"); await waitName("from sheet"); let c = await sState(); assert.ok(Math.abs(c.size[1] - 100) < 0.6, "the carved shape is back: " + c.size); assert.strictEqual(c.alt, "Use the AI model again");
    await page.click("#m3Alt"); await waitName("Tripo model"); c = await sState(); assert.deepStrictEqual(c.size, [20, 30, 20]); assert.strictEqual(c.alt, "Use the carved shape");
  });

  await check("Tripo refuses multi-view → the front picture alone is sent; Tripo refuses everything → the carved model stays and the note says so", async () => {
    const b64 = await sheetB64(); tripo.tasks.length = 0; tripo.rejectMulti = true; await dropFresh(b64); await waitName("Tripo model");
    assert.deepStrictEqual(tripo.tasks.map((t) => t.type), ["multiview_to_model", "image_to_model"]); assert.ok(/used the front picture only/.test((await sState()).note), (await sState()).note);
    tripo.rejectMulti = false; tripo.rejectAll = true; tripo.tasks.length = 0; await dropFresh(b64); await page.waitForFunction(() => /could not finish/.test(document.getElementById("m3Msg").textContent), null, { timeout: 180000 }); const s = await sState();
    tripo.rejectAll = false; assert.strictEqual(s.name, "from sheet"); assert.ok(Math.abs(s.size[1] - 100) < 0.6); assert.ok(/Tripo could not finish \(Tripo says no\) — the carved shape stays\.$/.test(s.note), s.note); assert.strictEqual(s.alt, null);
  });

  await check("no Tripo key, no Hugging Face token, Tencent connected → Tencent gets the front picture, and nothing goes to Hugging Face", async () => {
    const b64 = await sheetB64(); await page.evaluate(() => { window.SyokTencent = { hasAccount: async () => true, open() {} }; }); await setKeys({ "syok.tripoKey": "", "syok.hfToken": "" }); sh.tc.length = 0; sh.hf.length = 0;
    await dropFresh(b64); await waitName("Tencent Hunyuan 3D"); assert.strictEqual(sh.tc.length, 1); assert.strictEqual(sh.tc[0].mode, "rapid"); assert.ok(sh.tc[0].imageBase64.length > 500 && !sh.tc[0].prompt); assert.deepStrictEqual(sh.hf, []); assert.deepStrictEqual((await sState()).size, [20, 30, 20]);
  });

  await check("Hugging Face token saved (a Tripo key too): the free Hunyuan3D multi-view goes first and Tripo is not used; it gets the four straight views in the Space's own order, through the Worker in Gradio-4 mode; Tencent and TRELLIS are not used", async () => {
    const b64 = await sheetB64(); await setKeys({ "syok.tripoKey": TSK, "syok.hfToken": HF }); tripo.tasks.length = 0; tripo.uploads = 0; sh.tc.length = 0; sh.hf.length = 0; sh.hdr = []; sh.hyGen = null; sh.hfGen = null; sh.hyFail = false; sh.hyGlb = null;
    await dropFresh(b64); await waitName("Hunyuan3D multi-view"); const s = await sState(); assert.strictEqual(tripo.tasks.length, 0, "free first: a saved Tripo key is not used while the free Hunyuan route is ready"); assert.strictEqual(tripo.uploads, 0);
    assert.strictEqual(sh.hf.filter((x) => x === "upload").length, 4, "front, back, left, right only: " + sh.hf.join(","));
    const d = sh.hyGen.data; assert.strictEqual(d.length, 13); assert.strictEqual(d[0], null); assert.strictEqual(d[1], null);
    assert.deepStrictEqual(d.slice(2, 6).map((x) => x.orig_name), ["front.png", "back.png", "left.png", "right.png"]); assert.ok(d.slice(2, 6).every((x) => /^\/tmp\/up\d+\.png$/.test(x.path) && x.meta._type === "gradio.FileData"));
    assert.deepStrictEqual(d.slice(6), [30, 5, 1234, 256, true, 8000, false]); assert.deepStrictEqual(Object.keys(sh.hyGen).sort(), ["data"], "the call body is only {data}: a session_hash makes the real Space answer \"404: Session not found\"");
    assert.ok(sh.hdr.length >= 6 && sh.hdr.every((h) => h === "tencent-hunyuan3d-2mv.hf.space|legacy"), sh.hdr.join(" ")); assert.ok(!sh.hf.some((x) => /^(start_session|preprocess|generate_and_extract)/.test(x)), "TRELLIS not called"); assert.deepStrictEqual(sh.tc, [], "Tencent not called");
    assert.deepStrictEqual(s.size, [20, 30, 20]); assert.ok(/^✓ Hunyuan3D multi-view model ready and loaded in place of the carved shape \(shape only, no colours; built from front, back, left, right\)\./.test(s.note), s.note); assert.strictEqual(s.alt, "Use the carved shape");
  });

  await check("Hunyuan3D multi-view cannot finish (free GPU quota) → the same token tries TRELLIS with all six pieces; both fail → the carved shape stays and the note says so", async () => {
    const b64 = await sheetB64(); sh.hf.length = 0; sh.hdr = []; sh.hfGen = null; sh.hyFail = true; sh.bodies = []; sh.withSession = new Set();
    await dropFresh(b64); await waitName("AI from photos"); assert.strictEqual(sh.hf.filter((x) => x === "upload").length, 10, "4 for Hunyuan + 6 for TRELLIS: " + sh.hf.join(",")); assert.strictEqual(sh.hfGen.data[0], null, "multi-image path"); assert.strictEqual(sh.hfGen.data[1].length, 6);
    assert.ok(/^✓ TRELLIS model ready and loaded/.test((await sState()).note), (await sState()).note); sh.hyFail = false;
    { const tr = sh.bodies.filter(([f]) => f !== "shape_generation"); assert.deepStrictEqual(tr.map(([f]) => f), ["start_session", "preprocess_images", "generate_and_extract_glb"], "the TRELLIS calls: " + tr.map(([f]) => f)); assert.ok(tr.every(([, b]) => Object.keys(b).join() === "data"), "TRELLIS call bodies hold only {data} (a session_hash makes the Space answer 404: Session not found): " + JSON.stringify(tr.map(([f, b]) => [f, Object.keys(b)]))); }
    await ctx.route("**/worker/v1/mesh/hf/upload", (r) => r.fulfill({ status: 500, contentType: "application/json", body: "{}" })); await dropFresh(b64); await page.waitForFunction(() => /could not finish/.test(document.getElementById("m3Msg").textContent), null, { timeout: 180000 }); const e = await sState(); assert.strictEqual(e.name, "from sheet"); assert.ok(/Hunyuan and TRELLIS could not finish \(Upload to Hugging Face failed \(500\)\. Check the token\.\) — the carved shape stays\./.test(e.note), e.note);
    await ctx.unroute("**/worker/v1/mesh/hf/upload");
  });

  await check("a heavy Hunyuan shape (about 260 000 triangles) is lightened to at most 200 000 on load and keeps its size", async () => {
    const b64 = await sheetB64();
    await page.evaluate(async () => { const a = window.SyokMesh3D.api(), C = a.C, g = C.sphereGeom(10, 360), buf = await window.SyokMesh3DPro.glb(a, { parts: [C.newPart("ball", g.pos, g.idx)] }); let s = ""; const u = new Uint8Array(buf); for (let i = 0; i < u.length; i += 8192) s += String.fromCharCode.apply(null, u.subarray(i, i + 8192)); window.__heavy = btoa(s); window.__heavyTris = g.idx.length / 3; });
    const tris = await page.evaluate(() => window.__heavyTris); assert.ok(tris > 250000, "fixture is heavy: " + tris); sh.hyGlb = Buffer.from(await page.evaluate(() => window.__heavy), "base64"); sh.hf.length = 0;
    await dropFresh(b64); await waitName("Hunyuan3D multi-view"); const r = await page.evaluate(() => { const S = window.SyokMesh3D._state(), C = window.SyokMesh3DCore, p = S.hist.model.parts[0]; return { tris: p.idx.length / 3, size: C.modelBox(S.hist.model).size.map((v) => Math.round(v * 10) / 10) }; });
    assert.ok(r.tris <= 200000 && r.tris >= 120000, "lightened: " + r.tris); assert.ok(r.size.every((v) => Math.abs(v - 20) <= 0.4), "same size: " + r.size); sh.hyGlb = null;
  });

  await check("sheet through the Pro screen's own entry points: “Open a file” accepts pictures, and a pasted sheet builds too", async () => {
    await sheetPage(); const b64 = await sheetB64(); await setKeys({ "syok.tripoKey": "", "syok.hfToken": "" }); assert.ok((await page.getAttribute("#m3File", "accept")).includes("image/*"));
    await page.setInputFiles("#m3File", { name: "sheet.png", mimeType: "image/png", buffer: Buffer.from(b64, "base64") }); await waitName("from sheet");
    await page.evaluate(async () => { const a = window.SyokMesh3D.api(), C = a.C, g = C.boxGeom(5, 5, 5); await a.openFile(new File([C.toOBJ({ parts: [C.newPart("x", g.pos, g.idx)] })], "x.obj", { type: "text/plain" })); }); await waitName("x");
    await page.evaluate((b64) => { const b = Uint8Array.from(atob(b64), (c) => c.charCodeAt(0)), dt = new DataTransfer(); dt.items.add(new File([b], "image.png", { type: "image/png" })); document.body.dispatchEvent(new ClipboardEvent("paste", { clipboardData: dt, bubbles: true, cancelable: true })); }, b64); await waitName("from sheet");
    assert.ok(/Start here|New project/.test("New project")); // the Start-here text mentions pictures:
    const fresh = await page.evaluate(() => { const S = window.SyokMesh3D._state(); const h = S.hist; S.hist = null; window.SyokMesh3D.api().renderSide(); const t = document.getElementById("m3Side").textContent; S.hist = h; window.SyokMesh3D.api().renderSide(); return t; }); assert.ok(/character sheet/.test(fresh), fresh.slice(0, 200));
  });

  await check("sheet text sizes (signed in, sx-on): the note and the “Use the carved shape” button are at most 13.5px, at 12px as the style sheet sets", async () => {
    const pg = await ctx.newPage(); await pg.setViewportSize({ width: 1280, height: 900 }); await pg.goto(origin + "/sx"); await pg.bringToFront(); // a tab left in the background has its timers slowed (Chromium 161+), and Tripo's polling runs on timers
    await pg.waitForFunction(() => window.SyokMesh3DPro && window.SyokMesh3DPro.sheetTripo && document.querySelector("#m3Pro"), null, { timeout: 90000 }); await pg.evaluate(() => { window.SyokMesh3DPro._st.pollMs = 80; localStorage.setItem("syok.tripoKey", "tsk_test1234567890"); });
    await pg.evaluate(MK => { (0, eval)(MK); }, MK_SHEET.replace(/^const MK_SHEET = `|`;$/g, "")); const b64 = await pg.evaluate(() => window.__mkSheet(false));
    await pg.evaluate((b64) => { const b = Uint8Array.from(atob(b64), (c) => c.charCodeAt(0)), dt = new DataTransfer(); dt.items.add(new File([b], "sheet.png", { type: "image/png" })); document.getElementById("m3View").dispatchEvent(new DragEvent("drop", { dataTransfer: dt, bubbles: true, cancelable: true })); }, b64);
    await pg.waitForFunction(() => document.getElementById("m3Alt"), null, { timeout: 180000 });
    const r = await pg.evaluate(() => ({ note: parseFloat(getComputedStyle(document.getElementById("m3Msg")).fontSize), btn: parseFloat(getComputedStyle(document.getElementById("m3Alt")).fontSize), all: [...document.querySelectorAll("#m3Msg, #m3SheetBar, #m3SheetBar *")].map((e) => parseFloat(getComputedStyle(e).fontSize)) }));
    assert.ok(r.note === 12 && r.btn === 12 && r.all.every((v) => v <= 13.5), JSON.stringify(r)); await pg.close();
  });

  // the refusals this block makes on purpose (Tripo says no: 3 requests; the Hugging Face upload answers 500: 2 requests, Hunyuan then TRELLIS) show up as the browser's own "Failed to load resource" lines: take exactly those out, so everything else still has to be silent
  await check("the only browser errors from the sheet checks are the refusals made on purpose", async () => {
    const want = ["Failed to load resource: the server responded with a status of 400 (Bad Request)", "Failed to load resource: the server responded with a status of 400 (Bad Request)", "Failed to load resource: the server responded with a status of 400 (Bad Request)", "Failed to load resource: the server responded with a status of 500 (Internal Server Error)", "Failed to load resource: the server responded with a status of 500 (Internal Server Error)"];
    const mine = errors.filter((e) => /status of (400|500)/.test(e)); assert.deepStrictEqual(mine, want); for (const w of want) errors.splice(errors.indexOf(w), 1);
  });

  await check("view buttons: Zoom in / Zoom out change how near the camera is; Undo / Redo are real buttons that are greyed out until there is something to undo or redo", async () => {
    await openBoxes(two); await W(300);
    const q = (a) => page.evaluate((x) => { const b = document.querySelector(`#m3Pro .m3p-vb[data-act="${x}"]`); return b ? { dis: b.disabled, title: b.title } : null; }, a);
    for (const a of ["v:zin", "v:zout", "undo", "redo"]) assert.ok(await q(a), a + " button is on screen");
    const camDist = () => page.evaluate(() => { const v = window.SyokMesh3D.api().V; return v && v.camera ? v.camera.position.distanceTo(v.controls.target) : null; });
    const d0 = await camDist(); assert.ok(d0 > 0, "camera distance is readable");
    await page.click('#m3Pro .m3p-vb[data-act="v:zin"]'); await W(150); const d1 = await camDist(); assert.ok(d1 < d0 * 0.85, `zoom in moves nearer: ${d0} -> ${d1}`);
    await page.click('#m3Pro .m3p-vb[data-act="v:zout"]'); await page.click('#m3Pro .m3p-vb[data-act="v:zout"]'); await W(150); const d2 = await camDist(); assert.ok(d2 > d1 * 1.4, `zoom out moves farther: ${d1} -> ${d2}`);
    assert.strictEqual((await q("undo")).dis, true, "nothing to undo yet: Undo is greyed out"); assert.strictEqual((await q("redo")).dis, true, "nothing to redo yet: Redo is greyed out");
    await ai([{ op: "color", hex: "#00ff00", target: { part: "left_box" } }], "Green."); await ask("make it green"); await W(300);
    assert.strictEqual((await q("undo")).dis, false, "after an edit Undo is on"); await page.click('#m3Pro .m3p-vb[data-act="undo"]'); await W(300);
    assert.strictEqual((await state()).ops, 0, "the Undo button undid the edit"); assert.strictEqual((await q("undo")).dis, true); assert.strictEqual((await q("redo")).dis, false, "Redo is on after an Undo");
    await page.click('#m3Pro .m3p-vb[data-act="redo"]'); await W(300); assert.strictEqual((await state()).ops, 1, "the Redo button brought the edit back");
  });
  await check("Edit with words: while the AI is working the page says so in plain words next to the button (it can take minutes), and the Apply button reads Working…", async () => {
    await openBoxes(two); await W(200);
    const html = await page.evaluate(() => { const S = window.SyokMesh3D._state(); S.busy = true; window.SyokMesh3D.api().renderSide(); const go = document.querySelector("#m3Go"), w = document.querySelector("#m3Working"); const r = { go: go && go.textContent, dis: go && go.disabled, w: w && w.textContent }; S.busy = false; window.SyokMesh3D.api().renderSide(); return r; });
    assert.strictEqual(html.go, "Working…"); assert.strictEqual(html.dis, true); assert.ok(/AI is working/.test(html.w || ""), "the waiting line is shown");
    assert.ok(await page.evaluate(() => !document.querySelector("#m3Working")), "and it is gone when the AI is done");
  });
  await check("autosave: a project is saved in this browser a moment after a change, and a reloaded page offers to restore it (Restore brings it back; Start fresh leaves it empty)", async () => {
    const own = await browser.newContext({ viewport: { width: 1360, height: 900 } }), pg = await own.newPage(), thrown = []; pg.on("pageerror", (e) => thrown.push(e.message)); // its own browser profile: the other test pages must not save into this one
    await pg.goto(origin + "/"); await pg.waitForFunction(() => window.SyokMesh3DPro && window.SyokMesh3DPro.layout && window.SyokMesh3DSave && document.querySelector("#m3Pro"), null, { timeout: 90000 });
    await pg.evaluate(async () => { const all = await window.SyokMesh3DSave.list(); for (const r of all) await window.SyokMesh3DSave.remove(r.id); });
    await pg.evaluate(() => { const b = document.querySelector('[data-act="new"]'); b.click(); });
    await pg.waitForFunction(() => window.SyokMesh3DSave.status() === "saved", null, { timeout: 90000 });
    const rec = await pg.evaluate(async () => { const l = await window.SyokMesh3DSave.list(); return { n: l.length, name: l[0].name, parts: l[0].parts, bytes: l[0].glb.byteLength }; });
    assert.strictEqual(rec.n, 1, "records after the first save: " + JSON.stringify(rec)); assert.strictEqual(rec.name, "New project", JSON.stringify(rec)); assert.ok(rec.parts >= 1 && rec.bytes > 200, JSON.stringify(rec));
    // a change is saved too: the saved copy is newer and holds the new colour
    const t0 = await pg.evaluate(async () => (await window.SyokMesh3DSave.list())[0].savedAt);
    await pg.evaluate(() => { const a = window.SyokMesh3D.api(); a.S.hist.apply([{ op: "color", hex: "#ff0000" }]); a.afterEdit(); });
    await pg.waitForFunction(async (t) => { const l = await window.SyokMesh3DSave.list(); return l[0] && l[0].savedAt > t; }, t0, { timeout: 60000 });
    const savedParts = await pg.evaluate(async () => (await window.SyokMesh3DSave.list())[0].parts);
    // reload: nothing is open, so the page asks
    await pg.reload(); await pg.waitForFunction(() => window.SyokMesh3DSave && document.querySelector("#m3Restore"), null, { timeout: 60000 });
    const txt = await pg.evaluate(() => document.querySelector("#m3Restore").textContent); assert.ok(/Restore your last project “New project”/.test(txt), txt);
    assert.strictEqual(await pg.evaluate(() => !window.SyokMesh3D.api().S.hist), true, "nothing is opened before the person chooses");
    await pg.click("#m3Restore button:has-text('Restore')");
    await pg.waitForFunction(() => window.SyokMesh3D.api().S.hist, null, { timeout: 30000 });
    const after = await pg.evaluate(() => ({ parts: window.SyokMesh3D.api().S.hist.model.parts.length, name: window.SyokMesh3D.api().S.name, bar: !!document.querySelector("#m3Restore") }));
    assert.strictEqual(after.parts, savedParts, "restored parts " + JSON.stringify(after) + " vs saved " + savedParts); assert.strictEqual(after.name, "New project", JSON.stringify(after)); assert.strictEqual(after.bar, false, "bar still there: " + JSON.stringify(after));
    // Start fresh: the bar goes and nothing is opened
    await pg.evaluate(() => { try { localStorage.clear(); } catch {} });
    await pg.reload(); await pg.waitForFunction(() => document.querySelector("#m3Restore"), null, { timeout: 60000 });
    // the offer belongs to 3D Studio: it is not shown while the sheet is closed (it used to cover other pages), and it comes back when the sheet opens; it sits at the top, never over the message box at the bottom
    assert.ok(await pg.evaluate(() => { const r = document.querySelector("#m3Restore").getBoundingClientRect(); return r.top < 100 && r.bottom < window.innerHeight / 2; }), "the offer is at the top of the screen");
    await pg.evaluate(() => document.getElementById("sheet-mesh").classList.remove("open")); await pg.waitForFunction(() => !document.querySelector("#m3Restore"), null, { timeout: 10000 });
    await pg.evaluate(() => document.getElementById("sheet-mesh").classList.add("open")); await pg.waitForFunction(() => document.querySelector("#m3Restore"), null, { timeout: 20000 });
    await pg.click("#m3Restore button:has-text('Start fresh')");
    assert.deepStrictEqual(await pg.evaluate(() => ({ bar: !!document.querySelector("#m3Restore"), hist: !!window.SyokMesh3D.api().S.hist })), { bar: false, hist: false }, "after Start fresh");
    await pg.evaluate(async () => { for (const r of await window.SyokMesh3DSave.list()) await window.SyokMesh3DSave.remove(r.id); });
    assert.deepStrictEqual(thrown, []); await own.close();
  });
  await check("autosave: on syok-ai.com the browser database name carries the signed-in account (two people on one browser never see each other's last project)", async () => {
    const own = await browser.newContext({ viewport: { width: 1360, height: 900 } }), pg = await own.newPage(), thrown = []; pg.on("pageerror", (e) => thrown.push(e.message));
    await pg.addInitScript(() => { window.SyokScope = { dbName: (n) => Promise.resolve(n + "__u-test") }; });
    await pg.goto(origin + "/"); await pg.waitForFunction(() => window.SyokMesh3DPro && window.SyokMesh3DPro.layout && window.SyokMesh3DSave && document.querySelector("#m3Pro"), null, { timeout: 90000 });
    await pg.evaluate(() => document.querySelector('[data-act="new"]').click());
    await pg.waitForFunction(() => window.SyokMesh3DSave.status() === "saved", null, { timeout: 90000 });
    const names = await pg.evaluate(async () => (await indexedDB.databases()).map((d) => d.name));
    assert.ok(names.includes("syok-3d-studio__u-test"), "scoped database exists: " + JSON.stringify(names));
    assert.ok(!names.includes("syok-3d-studio"), "no unscoped database: " + JSON.stringify(names));
    assert.deepStrictEqual(thrown, []); await own.close();
  });
  await check("cloud copy: when signed in the project is also kept in the person's own cloud (one file per project, newest wins, last 20 kept); My projects lists, opens and deletes it even when this browser's copy is gone", async () => {
    const own = await browser.newContext({ viewport: { width: 1360, height: 900 } }), pg = await own.newPage(), thrown = [], asked = []; pg.on("pageerror", (e) => thrown.push(e.message)); pg.on("dialog", (d) => { asked.push(d.message()); d.accept(); });
    await pg.goto(origin + "/"); await pg.waitForFunction(() => window.SyokMesh3DPro && window.SyokMesh3DPro.layout && window.SyokMesh3DSave && document.querySelector("#m3Pro"), null, { timeout: 90000 });
    await pg.evaluate(async () => {
      for (const r of await window.SyokMesh3DSave.list()) await window.SyokMesh3DSave.remove(r.id);
      const A = window.SyokMesh3D.api().App; window.__cloud = { files: [], n: 0, puts: 0 };
      const J = (o, status = 200) => new Response(JSON.stringify(o), { status, headers: { "Content-Type": "application/json" } });
      A.workerUrl = () => "https://personal.example"; A.apiRaw = async (path, opts = {}) => {
        const u = new URL(path, "https://x.example"), C = window.__cloud;
        if (u.pathname === "/v1/store/files" && (!opts.method || opts.method === "GET")) return J({ files: C.files.map((f) => ({ ...f })) });
        if (u.pathname === "/v1/store/files" && opts.method === "PUT") {
          const folder = u.searchParams.get("folder"); let name = u.searchParams.get("name"); const buf = opts.body; C.puts++;
          while (C.files.some((f) => f.folder === folder && f.name === name)) name = name.replace(/(\.glb)$/, " (2)$1");
          const f = { id: "f" + (++C.n), name, folder, path: folder + "/" + name, kind: "file", size: buf.byteLength, createdAt: Date.now() + C.n, url: URL.createObjectURL(new Blob([buf])), _type: (opts.headers || {})["Content-Type"] }; C.files.push(f); return J({ file: f }, 201);
        }
        const d = /^\/v1\/store\/files\/(\w+)$/.exec(u.pathname); if (d && opts.method === "DELETE") { C.files = C.files.filter((f) => f.id !== d[1]); return J({ ok: true }); }
        return J({ error: "nope" }, 404);
      };
      // 22 older projects already in the cloud: after the next save only the newest 20 projects may remain
      for (let i = 0; i < 22; i++) window.__cloud.files.push({ id: "o" + i, name: "old " + i + "__ptest" + i + ".glb", folder: "3D Studio", path: "x", kind: "file", size: 5, createdAt: 1000 + i, url: "blob:none" });
    });
    await pg.evaluate(() => document.querySelector('[data-act="new"]').click());
    await pg.waitForFunction(() => window.SyokMesh3DSave.cloudStatus() === "saved", null, { timeout: 90000 });
    let st = await pg.evaluate(() => ({ files: window.__cloud.files.map((f) => ({ n: f.name, folder: f.folder, type: f._type })), ids: new Set(window.__cloud.files.map((f) => (/__(p\w+)\.glb/.exec(f.name) || [])[1])).size }));
    assert.strictEqual(st.ids, 20, "the last 20 projects are kept: " + JSON.stringify(st.ids));
    const mine = st.files.filter((f) => /^New project__p/.test(f.n)); assert.strictEqual(mine.length, 1, JSON.stringify(st.files.slice(-3))); assert.strictEqual(mine[0].folder, "3D Studio"); assert.strictEqual(mine[0].type, "model/gltf-binary");
    // a later change replaces the file (still one per project) with a newer one
    const created0 = await pg.evaluate(() => window.__cloud.files.find((f) => /^New project__p/.test(f.name)).createdAt);
    await pg.evaluate(() => { const a = window.SyokMesh3D.api(); a.S.hist.apply([{ op: "color", hex: "#00ff00" }]); a.afterEdit(); });
    await pg.waitForFunction((t) => { const f = window.__cloud.files.filter((x) => /^New project__p/.test(x.name)); return f.length === 1 && f[0].createdAt > t; }, created0, { timeout: 90000 });
    // this browser's copy is gone (cleared site data): My projects still lists it, from the cloud, and opens it
    await pg.evaluate(async () => { for (const r of await window.SyokMesh3DSave.list()) await window.SyokMesh3DSave.remove(r.id); });
    await pg.evaluate(() => document.querySelector('[data-act="projects"]').click());
    await pg.waitForSelector("#m3Projects .m3-proj", { timeout: 30000 });
    const row = await pg.evaluate(() => [...document.querySelectorAll("#m3Projects .m3-proj")].map((r) => r.textContent).find((t) => /New project/.test(t)));
    assert.ok(/your cloud/.test(row) && !/this browser/.test(row), row);
    await pg.evaluate(() => window.SyokMesh3D.api().S.hist && (window.SyokMesh3D.api().S.hist = null)); // as after a fresh start
    const nrow = await pg.evaluate(() => [...document.querySelectorAll("#m3Projects .m3-proj")].findIndex((r) => /New project/.test(r.textContent)));
    await pg.evaluate((i) => [...document.querySelectorAll("#m3Projects .m3-proj")][i].querySelectorAll("button")[0].click(), nrow);
    await pg.waitForFunction(() => window.SyokMesh3D.api().S.hist && window.SyokMesh3D.api().S.name === "New project" && !document.querySelector("#m3Projects"), null, { timeout: 30000 });
    // delete it from My projects: gone from the cloud
    await pg.evaluate(() => document.querySelector('[data-act="projects"]').click()); await pg.waitForSelector("#m3Projects .m3-proj", { timeout: 30000 });
    const drow = await pg.evaluate(() => [...document.querySelectorAll("#m3Projects .m3-proj")].findIndex((r) => /New project/.test(r.textContent)));
    await pg.evaluate((i) => [...document.querySelectorAll("#m3Projects .m3-proj")][i].querySelectorAll("button")[1].click(), drow);
    await pg.waitForFunction(() => !window.__cloud.files.some((f) => /^New project__p/.test(f.name)), null, { timeout: 30000 });
    assert.ok(asked.some((m) => /Delete “New project”/.test(m)), "asks before deleting: " + JSON.stringify(asked));
    assert.deepStrictEqual(thrown, []); await own.close();
  });
  await check("no errors were thrown on the page during the whole run", async () => { assert.deepStrictEqual(errors.filter((e) => !/favicon|net::ERR_FAILED/.test(e)), []); });

  await browser.close(); server.close();
  if (failed) { console.log(`mesh3d-pro-browser: ${failed} of ${n + failed} checks FAILED`); process.exit(1); }
  console.log(`mesh3d-pro-browser: all ${n} checks passed`); process.exit(0);
})().catch((e) => { console.error("BROWSER TEST FAILED:", e.message, "\n", e.stack); process.exit(2); });
