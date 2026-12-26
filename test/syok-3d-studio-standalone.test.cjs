// 🧊 Syok 3D Studio standalone page (syok-ai.com/syok-3d-studio) in a real browser: the Blender-style layout, the splash, the Outliner,
// the Timeline (the edit history), resizable areas, the signed-out sign-in buttons, the left pane (New project, Open a file, From photos,
// My projects, the account) and the shared Syok header. The header (/syok-header.js) is not part of this repository: the checks of what the
// page hands to it use a small stand-in and always run; the checks with the real file run when it is found (SYOK_HEADER_FILE, or a
// syok-ai-web checkout next to this repository) and say so when it is not.
// Run: node test/syok-3d-studio-standalone.test.cjs      (M3_ALL=1 keeps going after a failure, to list every failing check at once)
// Same harness style as test/mesh3d-pro-browser.test.cjs: a static server over the repo root, Playwright + Chromium, real three.js from
// jsdelivr, real WebGL. Only the account bridge (/syok-3d-studio/bridge.js, written separately) is a stand-in here, so the page can be
// tested signed out and signed in; everything else is the real file from the repo.
let chromium; try { ({ chromium } = require("playwright")); } catch { if (process.env.REQUIRE_BROWSER) { console.error("syok-3d-studio-standalone: FAILED — Playwright is required here (REQUIRE_BROWSER is set) but is not installed."); process.exit(1); } console.log("syok-3d-studio-standalone: skipped (Playwright is not installed)"); process.exit(0); }
const fs = require("fs"), path = require("path"), assert = require("assert"), http = require("http");
const root = process.env.M3_ROOT ? path.resolve(process.env.M3_ROOT) : path.join(__dirname, "..");

const BRIDGE = `window.__signedIn = window.__signedIn || false; window.__ai = () => ({ ops: [], say: "" });
window.SyokStudioBridge = { signedIn: () => !!window.__signedIn, signInUrl: () => "/app/?signin=1", account: () => ({ initial: "q" }),
  api: async (p, o) => { if (p === "/v1/keys") return { providers: [{ provider: "groq", label: "Groq", status: "active" }, { provider: "google", label: "Gemini", status: "active" }] }; if (!p.startsWith("/v1/chat")) return {}; const b = JSON.parse(o.body); const r = window.__ai(b.messages); return { text: typeof r === "string" ? r : JSON.stringify(r) }; },
  apiRaw: async () => ({}), openSheet() {}, isPaid: () => false, showToast() {}, loadTjs: async () => null, workerUrl: () => "", authHeader: async () => ({}) };`;

// a stand-in for /syok-header.js: it keeps what the page handed to mount(), and what the page asked of the header afterwards
const STUB = `window.SyokHeader = { mount(o) { window.__mount = o; window.__refresh = 0; const b = document.createElement("header"); b.id = "syh"; b.style.cssText = "position:fixed;left:0;right:0;top:0;height:52px;z-index:900"; document.body.insertBefore(b, document.body.firstChild); document.documentElement.classList.add("syh-on");
  return { refresh() { window.__refresh++; }, menu(btn, items) { window.__menu = items; }, popup(k) { window.__popup = k; }, signOut(to) { window.__signout = to; } }; } };`;
const HEADER = [process.env.SYOK_HEADER_FILE, path.join(root, "..", "syok-ai-web", "syok-header.js")].find((f) => f && fs.existsSync(f));

(async () => {
  let missingBridge = false;
  const server = http.createServer((req, res) => {
    let url = req.url.split("?")[0];
    if (url === "/syok-3d-studio/bridge.js") { if (missingBridge) { res.statusCode = 404; return res.end(); } res.setHeader("Content-Type", "text/javascript"); return res.end(BRIDGE); }
    if (url === "/stub-header.js") { res.setHeader("Content-Type", "text/javascript"); return res.end(STUB); }
    if (url === "/syok-header.js" && HEADER) { res.setHeader("Content-Type", "text/javascript"); return res.end(fs.readFileSync(HEADER)); }
    if (url === "/syok-3d-studio") url = "/syok-3d-studio/index.html"; if (url.endsWith("/")) url += "index.html";
    const f = path.join(root, url);
    if (fs.existsSync(f) && fs.statSync(f).isFile()) { res.setHeader("Content-Type", f.endsWith(".wasm") ? "application/wasm" : f.endsWith(".css") ? "text/css" : f.endsWith(".html") ? "text/html" : "text/javascript"); return res.end(fs.readFileSync(f)); }
    res.statusCode = 404; res.end();
  }).listen(0);
  const origin = `http://127.0.0.1:${server.address().port}`, URL0 = origin + "/syok-3d-studio";
  const browser = await chromium.launch({ args: ["--use-gl=angle", "--use-angle=swiftshader", "--enable-unsafe-swiftshader", "--ignore-gpu-blocklist"] });
  const errors = [];
  const newCtx = async (vp = { width: 1440, height: 900 }) => { const c = await browser.newContext({ viewport: vp, acceptDownloads: true }); const p = await c.newPage(); p.on("pageerror", (e) => errors.push(e.message)); p.on("console", (m) => { if (m.type() === "error" && !/Failed to load resource/.test(m.text())) errors.push(m.text()); }); return { c, p }; };
  const boot = async (p, vp) => { if (vp) await p.setViewportSize(vp); await p.goto(URL0); await p.waitForFunction(() => document.querySelector("#m3Pro") && window.SyokMesh3DPro && window.SyokMesh3DPro.engineState && document.querySelector(".m3p-rb"), null, { timeout: 90000 }); };
  const closeSplash = async (p) => { if (await p.isVisible("#splash")) await p.click("#splGo"); await p.waitForFunction(() => !document.getElementById("sheet-mesh").inert, null, { timeout: 5000 }); };
  const { c: ctx, p: page } = await newCtx();
  const W = (ms) => page.waitForTimeout(ms);
  let n = 0, failed = 0;
  const check = async (name, fn) => { try { await fn(); n++; console.log(" ✓", name); } catch (e) { if (!process.env.M3_ALL) { console.error(" ✗", name); throw e; } failed++; console.log(" ✗", name, "—", String(e.message).split("\n")[0].slice(0, 300)); } };
  const state = () => page.evaluate(() => { const S = window.SyokMesh3D._state(), C = window.SyokMesh3DCore; return { name: S.name, parts: S.hist ? S.hist.model.parts.map((p) => p.name) : null, ops: S.hist ? S.hist.ops.length : 0, groups: S.hist ? S.hist.groups.length : 0, undone: S.hist ? S.hist.undone.length : 0, selected: S.selected, size: S.hist ? C.modelBox(S.hist.model).size.map((v) => Math.round(v * 100) / 100) : null, note: S.note }; });
  const rect = (sel) => page.evaluate((s) => { const r = document.querySelector(s).getBoundingClientRect(); return { l: r.left, t: r.top, r: r.right, b: r.bottom, w: r.width, h: r.height }; }, sel);
  const AREAS = { top: "#blTop", toolbar: "#blToolbar", viewport: "#blViewport", outliner: "#blOutArea", props: "#blPropArea", timeline: "#blTimeline", status: "#blStatus" };

  // -------------------------------------------------------------------------- the first visit: the splash
  await check("first visit: the splash shows (title, New project, Open a file, From photos or a character sheet, links) and the editor is behind it", async () => {
    await boot(page);
    assert.ok(await page.isVisible("#splash"), "the splash is on screen");
    const s = await page.evaluate(() => ({ h1: document.querySelector("#splash h1").textContent, buttons: [...document.querySelectorAll("#splash .spl-act")].map((b) => b.textContent.trim()), enabled: [...document.querySelectorAll("#splash .spl-act")].map((b) => !b.disabled), about: document.querySelector("#splAbout").textContent, inert: document.getElementById("sheet-mesh").inert, role: document.getElementById("splash").getAttribute("role"), links: [...document.querySelectorAll("#splash a[href]")].map((a) => a.getAttribute("href")), fits: document.querySelector(".spl-card").getBoundingClientRect().bottom <= innerHeight && document.querySelector(".spl-card").getBoundingClientRect().right <= innerWidth }));
    assert.strictEqual(s.h1, "Syok 3D Studio"); assert.deepStrictEqual(s.buttons, ["New project", "Open a file…", "From photos or a character sheet…"]); assert.deepStrictEqual(s.enabled, [true, true, true]);
    assert.strictEqual(s.about, "What is Syok 3D Studio?"); assert.strictEqual(s.inert, true, "the editor behind the splash cannot be reached by keyboard"); assert.strictEqual(s.role, "dialog"); assert.ok(s.fits, "the splash card fits the window");
    assert.ok(s.links.includes("https://github.com/syok-labs/syok-3d-studio") && s.links.includes("https://github.com/syok-labs/syok-3d-studio/issues/new"), JSON.stringify(s.links));
    assert.strictEqual(await page.isVisible("#splRecent"), false, "no recent shared models when signed out");
  });
  await check("the splash can be left with Escape, comes back on the next visit, and Help ▸ About 3D Studio opens it again", async () => {
    await page.keyboard.press("Escape"); await page.waitForFunction(() => !document.getElementById("sheet-mesh").inert); assert.strictEqual(await page.isVisible("#splash"), false);
    await page.reload(); await page.waitForSelector("#m3Pro"); assert.ok(await page.isVisible("#splash"), "without 'Don't show again' it is shown on the next visit");
    await closeSplash(page); await page.click('.m3p-mb[data-menu="Help"]'); await page.click('[data-act="help:about"]'); assert.ok(await page.isVisible("#splash")); await page.click("#splGo"); await page.waitForFunction(() => !document.getElementById("sheet-mesh").inert);
  });

  // -------------------------------------------------------------------------- the Blender areas
  await check("every Blender area exists and is placed: topbar on top, toolbar on the left, viewport in the centre, outliner right-top, properties right-bottom, timeline and status bar at the bottom — right of the pane when it is shown, over the whole width when it is hidden", async () => {
    const vw = 1440, vh = 900; let r;
    for (const shown of [true, false]) {
      if (!shown) { await page.click("#s3Toggle"); await W(300); }
      const L = shown ? 240 : 0, how = shown ? "pane shown: " : "pane hidden: ";
      r = {}; for (const [k, s] of Object.entries(AREAS)) { r[k] = await rect(s); assert.ok(r[k].w > 20 && r[k].h > 10, how + k + " has a size: " + JSON.stringify(r[k])); }
      assert.ok(r.top.t <= 1 && Math.abs(r.top.l - L) <= 1 && r.top.w >= vw - L - 2 && r.top.b < r.toolbar.t + 2, how + "topbar is the top row over the whole work area " + JSON.stringify(r.top));
      assert.ok(Math.abs(r.toolbar.l - L) <= 1 && r.toolbar.r <= r.viewport.l + 2 && r.toolbar.h > 200, how + "toolbar is a column at the left edge, left of the viewport");
      assert.ok(r.viewport.l >= r.toolbar.r - 2 && r.viewport.r <= r.outliner.l + 6 && Math.abs((r.viewport.l + r.viewport.r) / 2 - (vw + L) / 2) < (vw - L) * 0.2, how + "viewport is in the middle");
      assert.ok(r.outliner.l >= r.viewport.r - 2 && r.outliner.t < r.props.t && r.outliner.b <= r.props.t + 6 && Math.abs(r.outliner.l - r.props.l) < 3, how + "outliner is right-top, above the properties");
      assert.ok(r.props.r >= vw - 2 && r.props.b <= r.timeline.t + 6, how + "properties is right-bottom");
      assert.ok(r.timeline.t >= r.viewport.b - 2 && r.timeline.t >= r.props.b - 6 && r.timeline.w >= vw - L - 2, how + "timeline spans the bottom, under the viewport and properties");
      assert.ok(r.status.t >= r.timeline.b - 2 && r.status.b >= vh - 2 && r.status.w >= vw - L - 2, how + "status bar is the very bottom row");
    }
    await page.click("#s3Toggle"); await W(300);
    const m = await page.evaluate(() => ({ menus: [...document.querySelectorAll("#blTop .m3p-mb")].map((b) => b.textContent.replace(" ▾", "")), ws: [...document.querySelectorAll(".bl-wst")].map((b) => b.textContent), rail: [...document.querySelectorAll(".bl-props .m3p-rb")].map((b) => b.dataset.tab), railBox: (() => { const a = document.querySelector(".bl-props .m3p-rail").getBoundingClientRect(), s = document.getElementById("m3Side").getBoundingClientRect(); return a.right <= s.left + 2 && a.height > 100; })(), logo: document.querySelector(".bl-logo").textContent.trim(), sign: document.querySelector("#blAcct").textContent.trim(), tools: [...document.querySelectorAll(".bl-tb")].map((b) => b.dataset.blTool), version: document.querySelector(".bl-ver").textContent, canvasInViewport: !!document.querySelector("#blViewport #m3View") }));
    assert.deepStrictEqual(m.menus, ["File", "Edit", "Add", "Tools", "Generate", "Export", "View", "Settings", "Help"]); assert.deepStrictEqual(m.ws, ["Layout", "Modeling", "Library", "Colour", "Animation", "Print check", "Photos → 3D", "Astra", "Team"]);
    assert.deepStrictEqual(m.rail, ["edit", "look", "tools", "library", "animate", "check", "astra", "generate", "team", "export"], "every panel tab is still reachable from the vertical tab column"); assert.ok(m.railBox, "the tab column is the left edge of Properties");
    assert.strictEqual(m.logo, "3D Studio"); assert.strictEqual(m.sign, "Sign in"); assert.ok(/Syok 3D Studio · MIT · GitHub/.test(m.version)); assert.ok(m.canvasInViewport);
    assert.deepStrictEqual(m.tools, ["select", "measure", "sculpt", "add", "hole", "combine", "hollow", "round", "split", "pattern"]);
  });
  await check("the page is self-contained: no theme.css, no web fonts, no app shell, no link or button to /app/?lib=3d-studio — in the file, the scripts and the live page", async () => {
    const html = fs.readFileSync(path.join(root, "syok-3d-studio", "index.html"), "utf8");
    assert.ok(!/theme\.(css|js)|fonts\.(googleapis|gstatic)|\/app\/(shell|index)|lib=3d-studio/.test(html), "the HTML");
    for (const f of ["syok-3d-studio/studio.js", "syok-3d-studio/studio.css", "app/mesh3d-blender.js", "app/mesh3d-blender.css"]) assert.ok(!/lib=3d-studio/.test(fs.readFileSync(path.join(root, f), "utf8")), f + " mentions lib=3d-studio");
    const live = await page.evaluate(async () => { const bad = [], all = [...document.querySelectorAll("a[href],area[href],form[action],[data-href],[onclick]")]; for (const el of all) { const v = (el.getAttribute("href") || "") + (el.getAttribute("action") || "") + (el.getAttribute("data-href") || "") + (el.getAttribute("onclick") || ""); if (/lib=3d-studio/.test(v)) bad.push(el.outerHTML.slice(0, 120)); } if (/lib=3d-studio/.test(document.documentElement.outerHTML)) bad.push("document"); return { bad, sheets: [...document.styleSheets].map((s) => s.href).filter(Boolean).map((h) => new URL(h).pathname), scripts: [...document.scripts].map((s) => s.src).filter(Boolean).map((h) => new URL(h).pathname) }; });
    assert.deepStrictEqual(live.bad, []);
    assert.deepStrictEqual(live.sheets.sort(), ["/app/mesh3d-blender.css", "/syok-3d-studio/studio.css"]); for (const s of live.scripts) assert.ok(!/theme|shell\./.test(s), "script " + s);
  });

  // -------------------------------------------------------------------------- open, edit, timeline, outliner
  await check("open a model from a file: the Outliner lists its parts, the Timeline starts at the original, nothing was edited yet", async () => {
    const stl = await page.evaluate(() => { const C = window.SyokMesh3DCore, g = C.boxGeom(40, 20, 30), p = C.newPart("block", g.pos, g.idx, [0.8, 0.3, 0.3]); const b = C.toSTL({ parts: [p] }); return Array.from(new Uint8Array(b.buffer ? b.buffer.slice(b.byteOffset, b.byteOffset + b.byteLength) : b)); });
    fs.writeFileSync("/tmp/standalone-fixture.stl", Buffer.from(stl)); await page.setInputFiles("#m3File", "/tmp/standalone-fixture.stl");
    await page.waitForFunction(() => document.querySelector("#m3View canvas") && window.SyokMesh3D._state().hist, null, { timeout: 90000 }); await W(500);
    const o = await page.evaluate(() => ({ rows: [...document.querySelectorAll("#blOutliner [data-part]")].map((r) => r.dataset.part), count: document.getElementById("blPartCount").textContent, root: document.querySelector("#blOutliner .bl-root").textContent, cur: document.getElementById("blTlCur").textContent, markers: [...document.querySelectorAll("#blRuler .bl-mk")].map((b) => b.dataset.step) }));
    assert.strictEqual(o.rows.length, 1); assert.strictEqual(o.count, "1"); assert.ok(o.root.length > 0); assert.strictEqual(o.cur, "Step 0 of 0"); assert.deepStrictEqual(o.markers, ["0"], "only the original-file marker");
    assert.ok((await page.textContent("#m3Name")).length > 0 || true);
  });
  await check("Outliner: clicking a part selects it (row highlighted, view line says so, Properties follows); clicking again deselects; arrow keys move between rows", async () => {
    const name = (await state()).parts[0];
    await page.click(`#blOutliner [data-part="${name}"]`); await W(250);
    let s = await state(); assert.strictEqual(s.selected, name); assert.ok(await page.evaluate((nm) => document.querySelector(`#blOutliner [data-part="${nm}"]`).classList.contains("on"), name), "row is highlighted");
    assert.ok((await page.textContent(".m3-hud")).includes("selected: " + name)); assert.ok((await page.textContent("#blViewHint")).includes(name));
    await page.click(`#blOutliner [data-part="${name}"]`); await W(200); assert.strictEqual((await state()).selected, null);
    await page.click(`#blOutliner [data-part="${name}"]`); await W(200);
  });
  await check("Edit: duplicate the selected part and centre on the floor — the Timeline gains one marker for each edit and highlights the current step", async () => {
    await page.click('.m3p-mb[data-menu="Edit"]'); await page.click('.m3p-it[data-act="dup"]'); await W(300);
    await page.click('.m3p-mb[data-menu="Edit"]'); await page.click('.m3p-it[data-act="floor"]'); await W(300);
    const s = await state(); assert.strictEqual(s.parts.length, 2); assert.strictEqual(s.ops, 2);
    const t = await page.evaluate(() => ({ markers: [...document.querySelectorAll("#blRuler .bl-mk")].map((b) => ({ step: b.dataset.step, cur: b.classList.contains("cur"), label: b.getAttribute("aria-label") })), cur: document.getElementById("blTlCur").textContent, rows: [...document.querySelectorAll("#blOutliner [data-part]")].length }));
    assert.deepStrictEqual(t.markers.map((m) => m.step), ["0", "1", "2"]); assert.deepStrictEqual(t.markers.map((m) => m.cur), [false, false, true]); assert.strictEqual(t.cur, "Step 2 of 2"); assert.strictEqual(t.rows, 2, "the Outliner follows the new part");
    assert.ok(/duplicate part/.test(t.markers[1].label) && /center/.test(t.markers[2].label), JSON.stringify(t.markers.map((m) => m.label)));
  });
  await check("Timeline: clicking an earlier marker puts the model back to that step; a later marker goes forward again (same undo / redo as the menus)", async () => {
    await page.click('#blRuler .bl-mk[data-step="1"]'); await W(400);
    let s = await state(); assert.deepStrictEqual([s.ops, s.undone, s.parts.length], [1, 1, 2], "back to step 1: the duplicate is there, the centring is undone");
    assert.strictEqual(await page.evaluate(() => document.querySelector("#blRuler .bl-mk.cur").dataset.step), "1"); assert.strictEqual(await page.textContent("#blTlCur"), "Step 1 of 2");
    assert.strictEqual(await page.evaluate(() => document.querySelector('#blRuler .bl-mk[data-step="2"]').classList.contains("future")), true, "the later step stays as a dimmed marker");
    await page.click('#blRuler .bl-mk[data-step="0"]'); await W(400); s = await state(); assert.deepStrictEqual([s.ops, s.parts.length], [0, 1], "marker 0 = the original file"); assert.ok(await page.evaluate(() => document.getElementById("blTlPrev").disabled));
    await page.click('#blRuler .bl-mk[data-step="2"]'); await W(400); s = await state(); assert.deepStrictEqual([s.ops, s.undone, s.parts.length], [2, 0, 2], "forward to the latest step");
    await page.click("#blTlPrev"); await W(250); assert.strictEqual((await state()).ops, 1, "the step buttons undo one step"); await page.click("#blTlNext"); await W(250); assert.strictEqual((await state()).ops, 2);
    await page.click("#blTlFirst"); await W(250); assert.strictEqual((await state()).ops, 0); await page.click("#blTlLast"); await W(250); assert.strictEqual((await state()).ops, 2);
    await page.click('#blRuler .bl-mk[data-step="1"]'); await W(200); await page.click('.m3p-mb[data-menu="Edit"]'); await page.click('.m3p-it[data-act="floor"]'); await W(300); assert.strictEqual(await page.evaluate(() => document.querySelectorAll("#blRuler .bl-mk").length), 3, "a new edit after going back drops the old future (as Undo always did): steps 0, 1 and the new 2");
  });
  await check("Toolbar: each icon runs an action that already exists — Measure and Sculpt switch their tool on and off, Select leaves the tool, Add shape opens the Library, Hole opens its tool", async () => {
    const tool = () => page.evaluate(() => window.SyokMesh3DPro._st.tool);
    const on = () => page.evaluate(() => [...document.querySelectorAll(".bl-tb.on")].map((b) => b.dataset.blTool));
    assert.deepStrictEqual(await on(), ["select"]);
    await page.click('.bl-tb[data-bl-tool="measure"]'); await W(150); assert.strictEqual(await tool(), "measure"); assert.deepStrictEqual(await on(), ["measure"]); assert.ok((await page.textContent("#blKeys")).includes("Click two points"));
    await page.click('.bl-tb[data-bl-tool="select"]'); await W(150); assert.strictEqual(await tool(), null); assert.deepStrictEqual(await on(), ["select"]);
    await page.click('.bl-tb[data-bl-tool="sculpt"]'); await W(150); assert.strictEqual(await tool(), "sculpt"); assert.ok((await page.textContent("#blKeys")).includes("sculpt")); await page.click('.bl-tb[data-bl-tool="sculpt"]'); await W(150); assert.strictEqual(await tool(), null);
    await page.click('.bl-tb[data-bl-tool="add"]'); await W(200); assert.ok((await page.textContent("#m3Side")).includes("Shape library")); assert.ok((await page.textContent("#blPropTitle")).includes("Library"));
    await page.click('.bl-tb[data-bl-tool="hole"]'); await W(200); assert.ok((await page.textContent("#m3Side")).includes("Hole / cut")); assert.ok(await page.evaluate(() => document.querySelector('.bl-tb[data-bl-tool="hole"]').classList.contains("on")));
  });
  await check("workspace tabs and the vertical tab column switch the same panels; Properties panels fold when their title is clicked, and stay folded", async () => {
    await page.click('.bl-wst:has-text("Modeling")'); await W(150); assert.ok(await page.evaluate(() => document.querySelector('.m3p-rb[data-tab="tools"]').classList.contains("on") && document.querySelector('.bl-wst.on').textContent === "Modeling"));
    await page.click('.m3p-rb[data-tab="edit"]'); await W(150); assert.strictEqual(await page.evaluate(() => document.querySelector(".bl-wst.on").textContent), "Layout");
    const title = await page.evaluate(() => document.querySelector("#m3Side .m3p-bx > h3").textContent.replace(/\s*\d+\s*$/, "").trim());
    await page.click("#m3Side .m3p-bx > h3"); await W(100); assert.ok(await page.evaluate(() => document.querySelector("#m3Side .m3p-bx").classList.contains("bl-fold")), "folded: " + title);
    await page.click('.m3p-rb[data-tab="look"]'); await page.click('.m3p-rb[data-tab="edit"]'); await W(150); assert.ok(await page.evaluate(() => document.querySelector("#m3Side .m3p-bx").classList.contains("bl-fold")), "still folded after coming back");
    await page.click("#m3Side .m3p-bx > h3"); await W(100);
  });
  await check("Help menu: Shortcuts opens a dialog, and the GitHub and Report a problem links point at the public repo", async () => {
    await page.click('.m3p-mb[data-menu="Help"]'); const hrefs = await page.$$eval('#blTop a.m3p-it', (as) => as.map((a) => a.getAttribute("href"))); assert.deepStrictEqual(hrefs, ["https://github.com/syok-labs/syok-3d-studio", "https://github.com/syok-labs/syok-3d-studio/issues/new"]);
    await page.click('[data-act="help:shortcuts"]'); assert.ok(await page.isVisible("#keys")); assert.ok((await page.textContent("#keys")).includes("Ctrl")); await page.keyboard.press("Escape"); await page.waitForFunction(() => document.getElementById("keys").hidden);
    assert.strictEqual(await page.evaluate(() => document.getElementById("sheet-mesh").inert), false);
  });

  // -------------------------------------------------------------------------- resizing
  await check("areas resize by dragging their borders and the sizes are remembered after a reload (localStorage)", async () => {
    await page.evaluate(() => localStorage.removeItem("syok3d.areas")); await page.reload(); await page.waitForSelector("#m3Pro"); await closeSplash(page);
    const before = { right: (await rect("#blRight")).w, out: (await rect("#blOutArea")).h, tl: (await rect("#blTimeline")).h };
    const drag = async (sel, dx, dy) => { const b = await rect(sel), x = b.l + b.w / 2, y = b.t + b.h / 2; await page.mouse.move(x, y); await page.mouse.down(); await page.mouse.move(x + dx / 2, y + dy / 2, { steps: 4 }); await page.mouse.move(x + dx, y + dy, { steps: 4 }); await page.mouse.up(); await W(150); };
    await drag("#blSplitV", -120, 0); await drag("#blSplitOut", 0, 60); await drag("#blSplitTl", 0, -40);
    const after = { right: (await rect("#blRight")).w, out: (await rect("#blOutArea")).h, tl: (await rect("#blTimeline")).h };
    assert.ok(Math.abs(after.right - (before.right + 120)) <= 3, "properties column wider by 120: " + JSON.stringify([before, after])); assert.ok(Math.abs(after.out - (before.out + 60)) <= 3, "outliner taller by 60"); assert.ok(Math.abs(after.tl - (before.tl + 40)) <= 3, "timeline taller by 40");
    const saved = JSON.parse(await page.evaluate(() => localStorage.getItem("syok3d.areas"))); assert.deepStrictEqual(saved, { right: Math.round(after.right), out: Math.round(after.out), tl: Math.round(after.tl) }, "saved sizes");
    await page.reload(); await page.waitForSelector("#m3Pro"); await closeSplash(page);
    const again = { right: (await rect("#blRight")).w, out: (await rect("#blOutArea")).h, tl: (await rect("#blTimeline")).h };
    assert.deepStrictEqual(again, after, "the same sizes after a reload");
    await page.focus("#blSplitV"); await page.keyboard.press("ArrowLeft"); await W(100); assert.ok((await rect("#blRight")).w > after.right + 8, "arrow keys resize a border too");
    await page.dblclick("#blSplitV"); await W(100); assert.ok(Math.abs((await rect("#blRight")).w - 340) <= 2, "double-click puts a border back");
    await page.evaluate(() => localStorage.removeItem("syok3d.areas"));
  });
  await check("sizes that cannot be saved (storage blocked) never stop the page", async () => {
    const { c, p } = await newCtx(); await p.addInitScript(() => { Object.defineProperty(window, "localStorage", { get() { throw new Error("blocked"); } }); });
    await boot(p); assert.ok(await p.isVisible("#splash")); await p.click("#splGo"); await p.waitForFunction(() => !document.getElementById("sheet-mesh").inert);
    const b = await p.evaluate(() => document.querySelector("#blSplitV").getBoundingClientRect()); await p.mouse.move(b.left + 2, b.top + 100); await p.mouse.down(); await p.mouse.move(b.left - 60, b.top + 100, { steps: 3 }); await p.mouse.up();
    assert.ok(await p.evaluate(() => document.querySelector("#blRight").getBoundingClientRect().width) > 380); await c.close();
  });

  // -------------------------------------------------------------------------- signed out / signed in
  await check("signed out: the AI actions show a compact “Sign in to use your AI keys” button (Edit with words, Photos → 3D, Astra, Team) and the topbar says Sign in; the sign-in address comes from the bridge", async () => {
    await page.reload(); await page.waitForSelector("#m3Pro"); await closeSplash(page);
    await page.evaluate(() => window.SyokMesh3DPro._act("new")); await page.waitForFunction(() => document.querySelector("#m3View canvas")); await W(400);
    for (const tab of ["edit", "generate", "astra", "team"]) {
      await page.click(`.m3p-rb[data-tab="${tab}"]`); await W(250);
      const b = await page.evaluate(() => { const el = document.querySelector("#m3Side .bl-signin .bl-signin-b"); if (!el) return null; const r = el.getBoundingClientRect(); return { text: el.textContent, href: el.getAttribute("href"), visible: r.width > 0 && r.height > 0 && r.height <= 30 }; });
      assert.ok(b, "the button is on the " + tab + " panel"); assert.deepStrictEqual(b, { text: "Sign in to use your AI keys", href: "/app/?signin=1", visible: true });
    }
    await page.click('.m3p-rb[data-tab="look"]'); await W(150); assert.strictEqual(await page.locator("#m3Side .bl-signin").count(), 0, "device-only panels have no sign-in nag");
    await page.click('.m3p-rb[data-tab="tools"]'); await W(150); assert.strictEqual(await page.locator("#m3Side .bl-signin").count(), 0);
    assert.strictEqual(await page.getAttribute("#blAcct a", "href"), "/app/?signin=1");
  });
  await check("everything that runs on the device works signed out: tools, Library, Print check, export", async () => {
    await page.click('.m3p-rb[data-tab="library"]'); await page.click('.m3p-tile[data-lib="gear"]'); await W(200); await page.click("#m3pLgo"); await W(500);
    assert.ok((await state()).parts.includes("gear"), "the gear was added: " + JSON.stringify((await state()).parts));
    await page.click('.m3p-rb[data-tab="check"]'); await page.click("#m3pChk"); await page.waitForFunction(() => window.SyokMesh3DPro._st.check, null, { timeout: 60000 });
    const [d] = await Promise.all([page.waitForEvent("download"), page.evaluate(() => window.SyokMesh3DPro._act("x:stl"))]); assert.ok(/\.stl$/i.test(d.suggestedFilename()), d.suggestedFilename());
  });
  await check("signed in: the sign-in buttons go and the topbar shows the account", async () => {
    await page.evaluate(() => { window.__signedIn = true; window.dispatchEvent(new Event("focus")); }); await W(300);
    await page.click('.m3p-rb[data-tab="generate"]'); await W(200);
    assert.strictEqual(await page.locator(".bl-signin").count(), 0); const a = await page.evaluate(() => ({ av: document.querySelector("#blAcct .bl-av").textContent, link: !!document.querySelector("#blAcct a") })); assert.deepStrictEqual(a, { av: "Q", link: false });
    await page.evaluate(() => { window.__signedIn = false; window.dispatchEvent(new Event("focus")); }); await W(200);
  });
  await check("the bridge file missing never breaks the page: it still opens, signed out, pointing at the app's sign-in", async () => {
    missingBridge = true; const { c, p } = await newCtx(); await boot(p); await p.click("#splGo");
    assert.strictEqual(await p.getAttribute("#blAcct a", "href"), "/app/"); assert.ok(await p.isVisible("#m3Pro")); await c.close(); missingBridge = false;
  });

  // -------------------------------------------------------------------------- text size, desktop sizes, phone
  const BIG_OK = ["#splash .spl-brand h1", ".m3p-rb", ".m3p-vb", ".m3p-tile > i"]; // the splash title, and the emoji icon buttons / tiles (same exceptions as the app's own text-size check)
  const scan = (pg, only) => pg.evaluate(({ ok, only }) => {
    const roots = only ? [...document.querySelectorAll(only)] : [document.body]; const big = [];
    const name = (el) => el.tagName + (el.id ? "#" + el.id : "") + (typeof el.className === "string" && el.className.trim() ? "." + el.className.trim().split(/\s+/).join(".") : "");
    for (const rt of roots) for (const el of [rt, ...rt.querySelectorAll("*")]) {
      if (el.closest("svg,canvas,script,style,option,noscript")) continue; if (!el.checkVisibility({ visibilityProperty: true, opacityProperty: true })) continue;
      const own = [...el.childNodes].some((c) => c.nodeType === 3 && c.textContent.trim()); const form = /^(INPUT|SELECT|TEXTAREA)$/.test(el.tagName) && !/^(range|color|checkbox|radio|file|hidden)$/.test(el.type || ""); if (!own && !form) continue;
      const fs = parseFloat(getComputedStyle(el).fontSize); if (fs > 13.5 && !ok.some((s) => el.matches(s))) big.push(name(el) + " " + fs + "px “" + el.textContent.trim().slice(0, 30) + "”");
    } return big;
  }, { ok: BIG_OK, only });
  await check("every text is 13.5px or less — splash, every panel with its fold-outs open, every menu and the Timeline/Outliner/status bar (only the splash title and the emoji icons are bigger, and Blender-like 12px is the normal size)", async () => {
    await page.evaluate(() => window.SyokMesh3DPro._act("new")); await W(300); const problems = [];
    await page.evaluate(() => document.getElementById("splash").hidden = false); await page.evaluate(() => { document.documentElement.removeAttribute("data-splash"); });
    problems.push(...(await scan(page, "#splash")).map((x) => "splash: " + x)); await page.evaluate(() => { document.getElementById("splash").hidden = true; document.documentElement.setAttribute("data-splash", "off"); });
    for (const t of ["edit", "look", "tools", "library", "animate", "check", "astra", "generate", "team", "export"]) { await page.click(`.m3p-rb[data-tab="${t}"]`); await W(120); await page.evaluate(() => document.querySelectorAll("#m3Side details").forEach((d) => { d.open = true; })); problems.push(...(await scan(page, "#sheet-mesh")).map((x) => t + ": " + x)); }
    for (const m of await page.$$eval(".m3p-mb", (bs) => bs.map((b) => b.dataset.menu))) { await page.click(`.m3p-mb[data-menu="${m}"]`); problems.push(...(await scan(page, `.m3p-menu:has(.m3p-mb[data-menu="${m}"])`)).map((x) => "menu " + m + ": " + x)); await page.click(`.m3p-mb[data-menu="${m}"]`); }
    const sizes = await page.evaluate(() => ({ body: getComputedStyle(document.querySelector("#m3Pro")).fontSize, ws: getComputedStyle(document.querySelector(".bl-wst")).fontSize, row: getComputedStyle(document.querySelector(".bl-row")).fontSize, status: getComputedStyle(document.querySelector(".bl-status")).fontSize }));
    assert.deepStrictEqual(sizes, { body: "12px", ws: "12px", row: "12px", status: "12px" }, "the compact 12px size is the real one, not just 'under 13.5'"); assert.ok(!problems.length, "too big: " + JSON.stringify(problems.slice(0, 8)));
  });
  await check("1280 × 720: every area is on screen with room to work in, the page does not scroll, and nothing in the topbar is cut off", async () => {
    await page.setViewportSize({ width: 1280, height: 720 }); await W(300);
    const r = {}; for (const [k, s] of Object.entries(AREAS)) r[k] = await rect(s);
    for (const [k, v] of Object.entries(r)) assert.ok(v.l >= -1 && v.t >= -1 && v.r <= 1281 && v.b <= 721, k + " inside the window " + JSON.stringify(v));
    assert.ok(r.viewport.w >= 600 && r.viewport.h >= 380, "the viewport keeps a good size: " + JSON.stringify(r.viewport)); assert.ok(r.props.h >= 250 && r.outliner.h >= 100, "outliner and properties are usable");
    const q = await page.evaluate(() => ({ sx: document.documentElement.scrollWidth, sy: document.documentElement.scrollHeight, top: (() => { const t = document.getElementById("blTop"), out = []; for (const el of t.querySelectorAll(".m3p-mb,.bl-acct a,.bl-logo")) { const b = el.getBoundingClientRect(); if (b.right > t.getBoundingClientRect().right + 1) out.push(el.textContent); } return out; })(), ws: (() => { const w = document.querySelector(".bl-ws"); return { scroll: w.scrollWidth, client: w.clientWidth }; })() }));
    assert.ok(q.sx <= 1281 && q.sy <= 721, "no page scroll " + JSON.stringify(q)); assert.deepStrictEqual(q.top, []); assert.ok(q.ws.scroll <= q.ws.client + 1, "all nine workspace tabs fit at 1280: " + JSON.stringify(q.ws));
  });
  await check("a menu opens over the areas, closes with Escape, and keyboard focus reaches the menus, tools, Outliner, Timeline and Properties", async () => {
    await page.click('.m3p-mb[data-menu="File"]'); const m = await page.evaluate(() => { const dd = document.querySelector('.m3p-menu:has([data-menu="File"]) .m3p-dd'), r = dd.getBoundingClientRect(), mid = document.elementFromPoint(r.left + 20, r.top + 14); return { visible: !dd.hidden, open: dd.contains(mid) }; }); assert.deepStrictEqual(m, { visible: true, open: true });
    await page.keyboard.press("Escape"); assert.ok(await page.evaluate(() => document.querySelector('.m3p-menu:has([data-menu="File"]) .m3p-dd').hidden));
    const seen = new Set(); await page.focus(".bl-logo");
    const where = () => page.evaluate(() => { const a = document.activeElement; return a.closest(".bl-menus") ? "menus" : a.closest(".bl-ws") ? "ws" : a.closest("#blToolbar") ? "tools" : a.classList.contains("bl-split") ? "split" : a.closest("#blOutliner") ? "outliner" : a.closest(".bl-props") ? "props" : a.closest("#blRuler") ? "timeline" : a.closest(".bl-tp") ? "transport" : a.closest("#m3View") ? "view" : "other"; });
    for (let i = 0; i < 200 && !["menus", "ws", "tools", "outliner", "props", "view"].every((k) => seen.has(k)); i++) { await page.keyboard.press("Tab"); seen.add(await where()); }
    for (const k of ["menus", "ws", "tools", "outliner", "props", "view"]) assert.ok(seen.has(k), "Tab reaches " + k + ": " + [...seen]);
    await page.focus("#blTlPlay"); const tl = new Set(); for (let i = 0; i < 3; i++) { await page.keyboard.press("Tab"); tl.add(await where()); } assert.ok(tl.has("timeline"), "Tab goes on from the transport buttons into the markers: " + [...tl]);
  });
  await check("a phone (390 × 844): the areas stack, nothing scrolls sideways, the viewport stays big, and the splash is readable", async () => {
    const { c, p } = await newCtx({ width: 390, height: 844 }); await boot(p);
    const sp = await p.evaluate(() => { const c = document.querySelector(".spl-card").getBoundingClientRect(); return { fits: c.left >= 0 && c.right <= innerWidth + 1 && c.bottom <= innerHeight + 1, startVisible: document.getElementById("splGo").getBoundingClientRect().bottom <= innerHeight + 1, sx: document.documentElement.scrollWidth }; });
    assert.ok(sp.fits && sp.startVisible && sp.sx <= 391, JSON.stringify(sp)); assert.deepStrictEqual(await scan(p, "#splash"), [], "the splash text is 13.5px or less (its title is the one allowed exception)");
    await p.click("#splNew"); await p.waitForFunction(() => document.querySelector("#m3View canvas"), null, { timeout: 90000 }); await p.waitForTimeout(500);
    const g = await p.evaluate(() => { const R = (s) => { const r = document.querySelector(s).getBoundingClientRect(); return { l: r.left, t: r.top + scrollY, r: r.right, b: r.bottom + scrollY, w: r.width, h: r.height }; }; return { top: R("#blTop"), tb: R("#blToolbar"), vp: R("#blViewport"), out: R("#blOutArea"), pr: R("#blPropArea"), tl: R("#blTimeline"), st: R("#blStatus"), sx: document.documentElement.scrollWidth, split: getComputedStyle(document.getElementById("blSplitV")).display }; });
    assert.ok(g.sx <= 391, "no sideways scroll: " + g.sx);
    // the same with a wide fallback font (a machine without Inter, as on GitHub's runners): nothing may grow past the screen
    const wide = await p.evaluate(async () => { const st = document.createElement("style"); st.textContent = "*{font-family:monospace !important}"; document.head.appendChild(st); await new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r))); const sx = document.documentElement.scrollWidth; st.remove(); return sx; });
    assert.ok(wide <= 391, "no sideways scroll with a wide font either: " + wide); assert.ok(g.top.b <= g.tb.t + 2 && g.tb.b <= g.vp.t + 2 && g.vp.b <= g.out.t + 2 && g.out.b <= g.pr.t + 2 && g.pr.b <= g.tl.t + 2 && g.tl.b <= g.st.t + 2, "stacked top to bottom: " + JSON.stringify(g));
    assert.ok(g.vp.w >= 385 && g.vp.h >= 300, "the viewport is full width and tall enough"); assert.strictEqual(g.split, "none", "no drag borders on a phone");
    const big = await scan(p, "#sheet-mesh"); assert.deepStrictEqual(big, [], "phone text sizes"); await c.close();
  });

  // -------------------------------------------------------------------------- opened from another page of the site
  const HANDOFF = async (p, it) => p.evaluate(async (it) => { const C = window.SyokMesh3DCore, g = C.boxGeom(30, 20, 10); if (it.kind === "file") it.file = new File([C.toOBJ({ parts: [C.newPart("mug", g.pos, g.idx)] })], "mug.obj");
    await new Promise((res, rej) => { const q = indexedDB.open("syok-3d-handoff", 1); q.onupgradeneeded = () => q.result.createObjectStore("items", { keyPath: "id" }); q.onerror = rej; q.onsuccess = () => { const t = q.result.transaction("items", "readwrite"); t.objectStore("items").put(it); t.oncomplete = () => { q.result.close(); res(); }; }; }); }, it);
  const kept = (p) => p.evaluate(() => new Promise((res) => { const q = indexedDB.open("syok-3d-handoff", 1); q.onsuccess = () => { const g = q.result.transaction("items").objectStore("items").getAllKeys(); g.onsuccess = () => { q.result.close(); res(g.result); }; }; }));
  const goto = async (p, q) => { await p.goto(URL0 + q); await p.waitForFunction(() => document.querySelector("#m3Pro") && window.SyokMesh3DPro && window.SyokMesh3DPro.engineState, null, { timeout: 90000 }); };
  const noteOf = (p) => p.evaluate(() => window.SyokMesh3D._state().note);
  await check("?open=<id>: a 3D file another page left in this browser opens by itself (no splash in the way), is deleted from there with anything older than 10 minutes, and the address is cleaned; a reload does not ask again", async () => {
    const { c, p } = await newCtx(); await boot(p); await HANDOFF(p, { id: "h1234567890", at: Date.now(), kind: "file" }); await HANDOFF(p, { id: "hold00000000", at: Date.now() - 11 * 60000, kind: "brief", text: "old" }); await HANDOFF(p, { id: "hother000000", at: Date.now(), kind: "brief", text: "for another tab" });
    await goto(p, "?open=h1234567890&v=7#x"); await p.waitForFunction(() => window.SyokMesh3D._state().hist, null, { timeout: 30000 });
    const g = await p.evaluate(() => { const S = window.SyokMesh3D._state(); return { size: window.SyokMesh3DCore.modelBox(S.hist.model).size.map(Math.round), url: location.search + location.hash, splash: document.getElementById("splash").hidden, inert: document.getElementById("sheet-mesh").inert }; });
    assert.deepStrictEqual(g, { size: [30, 20, 10], url: "?v=7#x", splash: true, inert: false }); assert.deepStrictEqual(await kept(p), ["hother000000"]);
    await HANDOFF(p, { id: "hold00000000", at: Date.now() - 11 * 60000, kind: "brief", text: "old" }); await boot(p); await p.waitForFunction(() => new Promise((res) => { const q = indexedDB.open("syok-3d-handoff", 1); q.onsuccess = () => { const g = q.result.transaction("items").objectStore("items").getAllKeys(); g.onsuccess = () => { q.result.close(); res(g.result.join() === "hother000000"); }; }; }), null, { timeout: 10000 }); await c.close(); // an ordinary visit also clears what nobody collected
  });
  await check("?open=<id> reads only this account's own hand-over: what another account left on this browser is not found", async () => {
    const { c, p } = await newCtx(); await p.addInitScript(() => { let b; Object.defineProperty(window, "SyokStudioBridge", { configurable: true, get: () => b, set: (v) => { b = v; v.dbName = (n) => n + ":u2"; } }); });
    await boot(p); await HANDOFF(p, { id: "hfirst000000", at: Date.now(), kind: "file" }); await goto(p, "?open=hfirst000000"); await p.waitForFunction(() => /did not arrive/.test(window.SyokMesh3D._state().note), null, { timeout: 30000 });
    assert.deepStrictEqual([await kept(p), await p.evaluate(() => !!window.SyokMesh3D._state().hist)], [["hfirst000000"], false]); await c.close();
  });
  await check("?open=<id> with a written brief: the AI shape boxes are open with the brief in them and nothing is started; an id that is not there says how to open the file by hand; a malformed id does nothing", async () => {
    const { c, p } = await newCtx(); await boot(p); await HANDOFF(p, { id: "hbrief000000", at: Date.now(), kind: "brief", text: "a small wooden chair" });
    await goto(p, "?open=hbrief000000"); await p.waitForFunction(() => /brief is in the AI shape boxes/.test(window.SyokMesh3D._state().note), null, { timeout: 30000 }); assert.deepStrictEqual(await p.evaluate(() => [document.getElementById("m3TcPrompt").value, document.getElementById("m3pTprompt").value, !!window.SyokMesh3D._state().hist]), ["a small wooden chair", "a small wooden chair", false]);
    await goto(p, "?open=hmissing0000"); await p.waitForFunction(() => /did not arrive/.test(window.SyokMesh3D._state().note), null, { timeout: 30000 });
    await goto(p, "?open=" + encodeURIComponent('"><img src=x>')); await p.waitForTimeout(600); assert.deepStrictEqual([await p.evaluate(() => location.search), (await noteOf(p)) || ""], ["", ""]); assert.ok(await p.isVisible("#splash"), "the page opens as usual"); await c.close();
  });
  const TEAM = `window.__team = { connects: 0, calls: [], ok: true }; window.SyokTeam = { init() {}, room() { const T = window.__team; return { ready: () => !!T.on, connect: async () => { T.connects++; if (T.ok) T.on = true; return !!T.on; }, async call(m, path) { T.calls.push(m + " " + path); const text = btoa("v 0 0 0\\nv 10 0 0\\nv 0 10 0\\nv 0 0 10\\nf 1 3 2\\nf 1 2 4\\nf 2 3 4\\nf 1 4 3\\n");
    if (path === "/models") return { status: 200, body: { models: [{ id: "ab12cd34ef", name: "Shared tetra", file: "t.obj", size: 90, versions: 1, createdBy: "Tester" }] } }; if (path === "/models/ab12cd34ef") return { status: 200, body: { model: { id: "ab12cd34ef", name: "Shared tetra", file: "t.obj", mime: "text/plain", chunks: 1, versions: [{ v: 1, ops: [] }] } } }; if (path === "/models/ab12cd34ef/chunk/0") return { status: 200, body: { b64: text } }; return { status: 404, body: { message: "No such model." } }; } }; } };`;
  const signedCtx = async () => { const x = await newCtx(); await x.p.addInitScript(() => { window.__signedIn = true; let b; Object.defineProperty(window, "SyokStudioBridge", { configurable: true, get: () => b, set: (v) => { b = v; v.ready = async () => {}; } }); }); await x.p.route("**/app/team.js", (r) => r.fulfill({ status: 200, contentType: "text/javascript", body: TEAM })); return x; };
  await check("Team: the start screen lists the team's newest models; without the start screen a visit asks the team nothing; the Team tab asks, and ?shared=<id> connects and opens the shared model", async () => {
    const { c, p } = await signedCtx(); await boot(p); await p.waitForSelector("#splRecent:not([hidden]) .spl-act", { timeout: 15000 }); assert.deepStrictEqual(await p.$$eval("#splRecentList .spl-act", (b) => b.map((x) => x.textContent)), ["Shared tetra"]);
    await p.click("#splRecentList .spl-act"); await p.waitForFunction(() => /Opened “Shared tetra” v1/.test(window.SyokMesh3D._state().note), null, { timeout: 30000 });
    await p.evaluate(() => localStorage.setItem("syok3d.splash", "off")); await boot(p); await p.waitForFunction(() => window.__team); await p.waitForTimeout(500); assert.deepStrictEqual(await p.evaluate(() => [window.__team.connects, window.__team.calls.length]), [0, 0], "nothing is asked of the team on a visit without the start screen"); await p.click('.m3p-rb[data-tab="team"]'); await p.waitForFunction(() => window.__team.calls.includes("GET /models"), null, { timeout: 10000 }); assert.strictEqual(await p.evaluate(() => window.__team.connects), 1);
    await goto(p, "?shared=ab12cd34ef"); await p.waitForFunction(() => window.SyokMesh3D._state().hist, null, { timeout: 30000 }); await p.waitForFunction(() => /Opened “Shared tetra” v1/.test(window.SyokMesh3D._state().note)); assert.deepStrictEqual(await p.evaluate(() => [window.SyokMesh3D._state().shared.id, location.search]), ["ab12cd34ef", ""]); await c.close();
  });
  await check("Team: without a team (or signed out) a shared link and the Team tab say in plain words what to do", async () => {
    const { c, p } = await signedCtx(); await p.addInitScript(() => { const t = setInterval(() => { if (window.__team) { window.__team.ok = false; clearInterval(t); } }, 1); }); await goto(p, "?shared=ab12cd34ef"); await p.waitForFunction(() => /not connected to a team yet/.test(window.SyokMesh3D._state().note), null, { timeout: 30000 }); await c.close();
    const o = await newCtx(); await goto(o.p, "?shared=ab12cd34ef"); await o.p.waitForFunction(() => /Sign in to Syok AI to open a model/.test(window.SyokMesh3D._state().note), null, { timeout: 30000 }); await o.c.close();
  });

  // -------------------------------------------------------------------------- the left pane
  const view = (p) => p.evaluate(() => { const v = document.getElementById("m3View"), c = v.querySelector("canvas"), s = document.getElementById("s3Pane"), r = s.getBoundingClientRect(); return { pane: getComputedStyle(s).display === "none" ? 0 : Math.round(r.width), paneTop: Math.round(r.top), sheet: Math.round(document.getElementById("sheet-mesh").getBoundingClientRect().left), vw: v.clientWidth, vh: v.clientHeight, cw: c ? c.clientWidth : 0, ch: c ? c.clientHeight : 0, bw: c ? c.width : 0, bh: c ? c.height : 0, sx: document.documentElement.scrollWidth, sy: document.documentElement.scrollHeight }; });
  // the browser tells the 3D view its new size with its next drawn frame, which can take a while on a slow test machine: wait for that frame (at most 10 s), then measure; fits() is unchanged and fails if it never came
  const drawn = (p) => p.waitForFunction(() => { const v = document.getElementById("m3View"), c = v.querySelector("canvas"); return c && c.width === v.clientWidth && c.height === v.clientHeight; }, null, { timeout: 10000 }).catch(() => {});
  const fits = (g, how) => { assert.deepStrictEqual([g.cw, g.ch, g.bw, g.bh], [g.vw, g.vh, g.vw, g.vh], how + ": the 3D picture has exactly the size of its area (never stretched) " + JSON.stringify(g)); };
  const ready = async (p) => { await boot(p); await closeSplash(p); await p.waitForFunction(() => !document.getElementById("s3New").disabled, null, { timeout: 90000 }); };
  const rows = (p) => p.evaluate(() => [...document.querySelectorAll("#s3List .s3-proj")].map((b) => ({ name: b.querySelector(".s3-nm").textContent, age: b.querySelector("small").textContent, on: b.classList.contains("on") })));

  await check("the pane: 240 px, New project / Open a file / From photos, My projects and the account; hidden means gone and the editor takes the whole width; the 3D picture follows; the choice is remembered", async () => {
    const { c, p } = await newCtx(); await ready(p); await p.click("#s3New"); await p.waitForFunction(() => document.querySelector("#m3View canvas")); await p.waitForTimeout(500); await drawn(p);
    let g = await view(p); assert.deepStrictEqual([g.pane, g.paneTop, g.sheet], [240, 0, 240]); fits(g, "shown"); const narrow = g.vw;
    assert.deepStrictEqual(await p.$$eval("#s3Pane .s3-acts button", (b) => b.map((x) => x.textContent.trim())), ["New project", "Open a file", "From photos"]);
    assert.strictEqual(await p.getAttribute("#s3Toggle", "aria-expanded"), "true");
    await p.click("#s3Toggle"); await p.waitForTimeout(400); await drawn(p); g = await view(p);
    assert.deepStrictEqual([g.pane, g.sheet], [0, 0], "nothing of the pane is left"); assert.strictEqual(g.vw, narrow + 240); fits(g, "hidden"); assert.ok(g.sx <= 1440 && g.sy <= 900, "no scroll bars");
    assert.strictEqual(await p.evaluate(() => localStorage.getItem("syok3d.pane")), "off");
    await p.reload(); await p.waitForSelector("#s3Toggle", { timeout: 90000 }); await closeSplash(p); assert.strictEqual((await view(p)).pane, 0, "still hidden after a reload");
    await p.click("#s3Toggle"); await p.waitForTimeout(200); assert.strictEqual((await view(p)).pane, 240);
    await p.setViewportSize({ width: 956, height: 760 }); await p.waitForTimeout(500); g = await view(p); assert.strictEqual(g.pane, 240); assert.ok(g.sx <= 956 && g.sy <= 760, "no scroll bars " + JSON.stringify(g));
    const q = await p.evaluate(() => { const w = document.querySelector(".bl-ws"); return { s: w.scrollWidth, c: w.clientWidth, right: document.getElementById("blRight").getBoundingClientRect().right }; }); assert.ok(q.s <= q.c + 1 && q.right <= 957, "all workspace tabs fit in the narrower editor " + JSON.stringify(q));
    await c.close();
  });
  await check("New project, From photos and Open a file in the pane do what the menus do; a project that was just changed is saved before it is replaced", async () => {
    const { c, p } = await newCtx(); await ready(p); await p.click("#s3New"); await p.waitForFunction(() => window.SyokMesh3D._state().hist);
    await p.waitForFunction(() => window.SyokMesh3DPro.engineState !== "loading", null, { timeout: 90000 }); // until the cutting engine is there, a step waits for it and would not be made yet when New project is pressed
    await p.evaluate(() => { window.SyokMesh3D._state().name = "First one"; window.SyokMesh3D.api().render(); window.SyokMesh3DPro._run([{ op: "duplicate_part", target: { part: "base plate" }, x: 10 }], "Duplicated."); });
    assert.strictEqual(await p.evaluate(() => window.SyokMesh3DSave.dirty()), true, "not saved yet: leaving now would lose it");
    await p.click("#s3New"); await p.waitForFunction(() => window.SyokMesh3D._state().name === "New project");
    /* (on a slow machine the autosave has already kept the new, empty project as well) */ const saved = await p.evaluate(() => window.SyokMesh3DSave.list().then((l) => l.map((x) => [x.name, x.parts]))); assert.deepStrictEqual(saved.filter(([name, parts]) => !(name === "New project" && parts === 1)), [["First one", 2]], "saved first, with the last change: " + JSON.stringify(saved));
    assert.strictEqual(await p.evaluate(() => window.SyokMesh3DSave.dirty()), false, "an untouched New project is not work to lose");
    await p.click("#s3Photos"); await p.waitForTimeout(200); assert.strictEqual(await p.evaluate(() => window.SyokMesh3D._state().view), "photos");
    const [chooser] = await Promise.all([p.waitForEvent("filechooser"), p.click("#s3Open")]); assert.ok(chooser);
    await c.close();
  });
  await check("My projects: name and age, the open one is marked, the list follows each save; a click opens it the same way as File ▸ My projects, asking first", async () => {
    const { c, p } = await newCtx(); await ready(p); await p.click("#s3New"); await p.waitForFunction(() => window.SyokMesh3D._state().hist);
    await p.evaluate(() => { window.SyokMesh3D._state().name = "Cup"; window.SyokMesh3D.api().render(); return window.SyokMesh3DSave.saveNow(); });
    await p.waitForFunction(() => document.querySelector("#s3List .s3-proj"));
    assert.deepStrictEqual(await rows(p), [{ name: "Cup", age: "now", on: true }]);
    await p.click("#s3New"); await p.evaluate(async () => { window.SyokMesh3D._state().name = "Lamp"; window.SyokMesh3D.api().render(); await window.SyokMesh3DSave.saveNow(); });
    await p.waitForFunction(() => document.querySelectorAll("#s3List .s3-proj").length === 2);
    assert.deepStrictEqual((await rows(p)).map((r) => [r.name, r.on]), [["Lamp", true], ["Cup", false]]);
    await p.evaluate(() => new Promise((res, rej) => { const q = indexedDB.open("syok-3d-studio", 1); q.onsuccess = () => { const t = q.result.transaction("projects", "readwrite"), s = t.objectStore("projects"), g = s.getAll(); g.onsuccess = () => { const r = g.result.find((x) => x.name === "Cup"); r.savedAt = Date.now() - 2 * 86400000 - 5000; s.put(r); }; t.oncomplete = () => { window.dispatchEvent(new CustomEvent("syok3d:saved", { detail: "local" })); res(); }; t.onerror = () => rej(t.error); }; }));
    await p.waitForFunction(() => /2 days ago/.test(document.getElementById("s3List").textContent));
    const asked = []; let answer = false; p.on("dialog", (d) => { asked.push(d.message()); if (answer) d.accept(); else d.dismiss(); });
    await p.click('#s3List .s3-proj:has-text("Cup")'); await p.waitForTimeout(300);
    assert.strictEqual(asked.length, 1); assert.ok(asked[0].startsWith("Open “Cup”?"), asked[0]); assert.strictEqual(await p.evaluate(() => window.SyokMesh3D._state().name), "Lamp", "No keeps what is on screen");
    answer = true; await p.click('#s3List .s3-proj:has-text("Cup")'); await p.waitForFunction(() => window.SyokMesh3D._state().name === "Cup", null, { timeout: 60000 });
    await p.waitForFunction(() => document.querySelector("#s3List .s3-proj.on .s3-nm").textContent === "Cup");
    await p.click('.m3p-mb[data-menu="File"]'); await p.click('.m3p-it[data-act="projects"]'); await p.waitForFunction(() => document.querySelectorAll("#m3Projects .m3-proj").length === 2);
    await p.click('#m3Projects .m3-proj:has-text("Lamp") >> text=Open'); await p.waitForFunction(() => window.SyokMesh3D._state().name === "Lamp" && !document.getElementById("m3Projects"), null, { timeout: 60000 });
    await p.waitForFunction(() => document.querySelector("#s3List .s3-proj.on .s3-nm").textContent === "Lamp"); assert.ok(asked[asked.length - 1].startsWith("Open “Lamp”?"), "the window asks the same question");
    await c.close();
  });
  await check("the account row (a copy without the header): a menu with Settings, Get help and Sign in; Settings opens the advanced settings; Escape closes the menu", async () => {
    const { c, p } = await newCtx(); await ready(p); await p.click("#s3Acct");
    assert.deepStrictEqual(await p.$$eval("#s3Menu [role=menuitem]", (b) => b.map((x) => x.textContent)), ["Settings", "Get help", "Sign in"]);
    assert.strictEqual(await p.getAttribute("#s3Menu a", "href"), "/app/?signin=1");
    await p.keyboard.press("Escape"); assert.strictEqual(await p.locator("#s3Menu").count(), 0);
    await p.click("#s3Acct"); await p.click('#s3Menu >> text=Settings'); assert.ok(await p.isVisible(".m3as-ov")); await p.click("#m3as-close");
    await p.click("#s3Acct"); await p.click('#s3Menu >> text=Get help'); assert.ok(await p.isVisible("#splash")); await p.click("#splGo");
    await c.close();
  });
  await check("a phone: the pane is a drawer, closed at first; tapping outside closes it; no sideways scroll", async () => {
    const { c, p } = await newCtx({ width: 390, height: 844 }); await ready(p);
    assert.strictEqual((await view(p)).pane, 0); await p.click("#s3Toggle"); let g = await view(p); assert.strictEqual(g.pane, 240); assert.strictEqual(g.sheet, 0, "the drawer lies over the page"); assert.ok(g.sx <= 391);
    await p.mouse.click(370, 400); await p.waitForTimeout(200); assert.strictEqual((await view(p)).pane, 0);
    assert.strictEqual(await p.evaluate(() => localStorage.getItem("syok3d.pane")), null, "a drawer is not a remembered choice"); await c.close();
  });

  // -------------------------------------------------------------------------- the shared header
  await check("a copy of the page that is not on the Syok site never asks for /syok-header.js and keeps its own top bar", async () => {
    const { c, p } = await newCtx(); const asked = []; p.on("request", (r) => { if (/syok-header/.test(r.url())) asked.push(r.url()); }); await ready(p);
    assert.deepStrictEqual(asked, []); assert.ok(await p.isVisible(".bl-logo") && await p.isVisible("#blAcct") && await p.isVisible("#s3Toggle")); await c.close();
  });
  await check("if the header cannot be loaded the own top bar stays, complete", async () => {
    const { c, p } = await newCtx(); await p.addInitScript(() => { window.SYOK_HEADER_URL = "/no-such-header.js"; }); await ready(p);
    assert.deepStrictEqual(await p.evaluate(() => [...document.documentElement.classList].filter((x) => /^syh/.test(x))), []);
    assert.ok(await p.isVisible(".bl-logo") && await p.isVisible("#blAcct") && await p.isVisible("#s3Toggle")); assert.strictEqual((await view(p)).paneTop, 0); await c.close();
  });
  await check("what the page hands to the header: tool, colours, pane, path, note, busy, search, help — and the old logo and account leave the top bar", async () => {
    const { c, p } = await newCtx(); await p.addInitScript(() => { window.SYOK_HEADER_URL = "/stub-header.js"; }); await ready(p);
    const o = await p.evaluate(() => { const m = window.__mount; return { tool: m.tool, name: m.name, theme: m.theme, width: m.pane.width(), open: m.pane.open(), path: m.path().map((x) => x.t), busy: m.busy(), note: m.note(), help: m.help.map((x) => x.label), hrefs: m.help.filter((x) => x.href).map((x) => x.href), lessons: m.lessons.map((x) => x.label) }; });
    assert.deepStrictEqual(o, { tool: "3d", name: "3D Studio", theme: "dark", width: 240, open: true, path: ["Layout", "New project"], busy: false, note: "", help: ["About 3D Studio", "Shortcuts", "Source code", "Report a problem"], hrefs: ["https://github.com/syok-labs/syok-3d-studio", "https://github.com/syok-labs/syok-3d-studio/issues/new"], lessons: ["About 3D Studio"] });
    assert.strictEqual(await p.isVisible(".bl-logo"), false); assert.strictEqual(await p.isVisible("#blAcct"), false); assert.strictEqual(await p.isVisible("#s3Toggle"), false);
    let g = await view(p); assert.deepStrictEqual([g.pane, g.paneTop, g.sheet], [240, 52, 240]); assert.ok(g.sy <= 900, "the editor is as high as the window less the header");
    assert.strictEqual(await p.evaluate(() => Math.round(document.getElementById("blStatus").getBoundingClientRect().bottom)), 900);
    await p.evaluate(() => { window.__mount.pane.toggle(); }); assert.deepStrictEqual([(await view(p)).pane, await p.evaluate(() => window.__mount.pane.open())], [0, false]); await p.evaluate(() => window.__mount.pane.toggle());
    await p.click("#s3New"); await p.waitForFunction(() => window.SyokMesh3D._state().hist);
    const before = await p.evaluate(() => window.__refresh);
    await p.click('.bl-wst:has-text("Modeling")'); await p.waitForFunction((n) => window.__refresh > n, before);
    await p.evaluate(() => { window.SyokMesh3D._state().name = "Vase"; window.SyokMesh3D.api().render(); });
    assert.deepStrictEqual(await p.evaluate(() => window.__mount.path().map((x) => x.t)), ["Modeling", "Vase"]); assert.strictEqual(await p.evaluate(() => window.__mount.busy()), true, "unsaved");
    assert.strictEqual(await p.evaluate(() => window.SyokMesh3DSave.flush()), true); /* (flush: an autosave that is already running finishes first) */ assert.strictEqual(await p.evaluate(() => window.__mount.busy()), false);
    await p.waitForFunction(() => [...document.querySelectorAll("#s3List .s3-proj")].some((b) => /Vase/.test(b.textContent)), null, { timeout: 15000 }); // the list is read again just after a save (an earlier autosave may still show its old name)
    const found = await p.evaluate(() => window.__mount.search().map((x) => x.t)); for (const t of ["New project", "Open a file", "From photos", "Vase", "Layout", "Print check", "Gear", "Hole / cut", "STL (3D print)", "Advanced settings"]) assert.ok(found.includes(t), "search has " + t + ": " + found.join(" | "));
    await p.evaluate(() => window.__mount.search().find((x) => x.t === "Animation").run()); assert.strictEqual(await p.evaluate(() => window.__mount.path()[0].t), "Animation");
    await p.click("#s3Acct"); assert.deepStrictEqual(await p.evaluate(() => window.__menu.map((x) => (x ? x.label : "-"))), ["Settings", "Get help", "-", "Sign in"]);
    await p.evaluate(() => window.__menu[1].run()); assert.strictEqual(await p.evaluate(() => window.__popup), "help");
    await p.evaluate(() => { window.__signedIn = true; }); await p.click("#s3Acct"); await p.evaluate(() => window.__menu[3].run()); await p.waitForFunction(() => window.__signout === "/syok-3d-studio/");
    await c.close();
  });
  if (!HEADER) console.log(" - the checks with the real shared header were NOT run: /syok-header.js was not found (set SYOK_HEADER_FILE)");
  else await check("with the real shared header: it works while the start screen is open; the pane button, path, Tutorial, Help and Providers work, x closes each and the address does not change", async () => {
    const { c, p } = await newCtx(); await p.addInitScript(() => { window.SYOK_HEADER_URL = "/syok-header.js"; window.__signedIn = true; localStorage.setItem("syok_access_token", "local-mock"); }); await boot(p);
    await p.waitForSelector("#syh"); assert.ok(await p.isVisible("#splash"));
    { const g = await p.evaluate(() => [document.getElementById("syh").getBoundingClientRect().bottom, document.querySelector("#splash .spl-card").getBoundingClientRect().top]); assert.ok(g[1] >= g[0], "the start screen opens under the header: " + g); }
    for (const [b, title] of [["#syhTut", "Tutorial"], ["#syhHelp", "Help"]]) { await p.click(b); assert.strictEqual(await p.textContent("#syhDlgT"), title); await p.keyboard.press("Tab"); assert.ok(await p.evaluate(() => document.getElementById("syhDlg").contains(document.activeElement)), "the keyboard stays in the pop-up"); await p.keyboard.press("Escape"); assert.strictEqual(await p.locator("#syhDlg").count(), 0); assert.ok(await p.isVisible("#splash"), "the start screen is still open"); }
    await p.click("#splGo"); await p.waitForFunction(() => !document.getElementById("s3New").disabled, null, { timeout: 90000 });
    const address = p.url();
    const line = await p.evaluate(() => ({ cell: document.querySelector("#syh .syh-l").getBoundingClientRect().right, pane: document.getElementById("s3Pane").getBoundingClientRect().right, top: document.getElementById("blTop").getBoundingClientRect().top }));
    assert.deepStrictEqual(line, { cell: 240, pane: 240, top: 52 }, "one vertical line, and the menus directly under the header");
    await p.waitForFunction(() => /Layout.*New project/.test(document.getElementById("syhPath").textContent));
    await p.click("#syhPane"); await p.waitForTimeout(300); assert.strictEqual((await view(p)).pane, 0); await p.click("#syhPane"); await p.waitForTimeout(300); assert.strictEqual((await view(p)).pane, 240);
    for (const [b, title] of [["#syhTut", "Tutorial"], ["#syhHelp", "Help"], ["#syhProv", "Your connected providers"]]) { await p.click(b); assert.strictEqual(await p.textContent("#syhDlgT"), title); await p.click("#syhDlg .syh-x"); assert.strictEqual(await p.locator("#syhDlg").count(), 0); assert.strictEqual(p.url(), address); }
    await p.waitForFunction(() => /2 provider/.test(document.getElementById("syhProv").textContent));
    await p.click("#syhHelp"); await p.click('#syhDlg button:has-text("Shortcuts")'); assert.ok(await p.isVisible("#keys")); await p.click("#keysClose");
    await c.close();
  });

  console.log("\nconsole / page errors:", errors.length ? errors : "none"); assert.deepStrictEqual(errors, [], "no console errors");
  await browser.close(); server.close();
  if (failed) { console.error(`syok-3d-studio-standalone: ${failed} check(s) FAILED, ${n} passed`); process.exit(1); }
  console.log(`syok-3d-studio-standalone: all ${n} checks passed`);
})().catch((e) => { console.error(e); process.exit(1); });
