// 🧊 3D Studio — the community gallery (app/mesh3d-gallery.js) on the real standalone page, with a stand-in server that answers like
// /v1/community3d. What must hold: visitors see nothing while it is closed; server text is only ever text; a file whose fingerprint is
// wrong is never opened; star and Remix need sign-in; Remix asks before replacing work and starts and pays nothing.
// Run: node test/feature-gallery.test.cjs   (Playwright and three@0.186.1; M3_ALL=1 lists every failure; SHOTS=<folder> saves screenshots)
const assert = require("assert"), fs = require("fs"), path = require("path"), http = require("http"), crypto = require("crypto");
const root = process.env.M3_ROOT ? path.resolve(process.env.M3_ROOT) : path.join(__dirname, ".."), APP = path.join(root, "app");
let pass = 0; const failed = [];
const t = async (name, fn) => { try { await fn(); pass++; console.log(" ✓ " + name); } catch (e) { failed.push(name); console.log(" ✗ " + name + "\n    " + String((e && e.stack) || e).split("\n").slice(0, 4).join("\n    ")); if (!process.env.M3_ALL) done(); } };
const done = () => { console.log(failed.length ? `feature-gallery: ${pass} passed, ${failed.length} FAILED` : `feature-gallery: all ${pass} checks passed`); process.exit(failed.length ? 1 : 0); };
const sha = (b) => crypto.createHash("sha256").update(b).digest("hex");
const id = (n) => ("m" + String(n)).padEnd(24, "a");
const BAD = `<img src=x onerror="window.__pwned=1">`;
const SRC = fs.readFileSync(path.join(APP, "mesh3d-gallery.js"), "utf8");

// ---------------------------------------------------------------- the stand-in server
let GLB = null, EXTERNAL = null; const PICS = [];
const W = {};
function reset(over) {
  Object.assign(W, { calls: [], bodies: [], open: true, founder: false, down: false, theme: { title: "Sea life", words: "Make something that swims.", until: Date.UTC(2027, 0, 4, 12) }, fileBytes: null, fileError: null, starError: null, reportError: null, stars: 7, starred: false, mine: false, name: null, about: null, maker: null }, over || {});
}
const NAMES = ["Green block toy", "Little red fox", "Delivery van", "Robot gardener", "Wooden stool", "Castle tower", "Blue whale", "Paper plane", "Desk lamp", "Friendly dragon", "Race car", "Tea pot"];
function card(n, over) {
  return Object.assign({ id: id(n), name: NAMES[n % NAMES.length] + (n >= NAMES.length ? " " + n : ""), about: "A small model made for testing.", category: ["toys", "animals", "vehicles"][n % 3], maker: { name: "Clay Maker", id: "maker0001" }, stars: 3 + n, remixes: 1, featured: false, starter: false, approvedAt: 1, licence: "CC BY 4.0", credit: NAMES[n % NAMES.length] + " by Clay Maker, CC BY 4.0, made with Syok 3D Studio", remixedFrom: null, picture: "/v1/community3d/m/" + id(n) + "/picture/0", size: GLB ? GLB.length : 0, tris: 12, sha256: GLB ? sha(GLB) : "0".repeat(64) }, over || {});
}
const one = (n) => card(n, Object.assign({ stars: W.stars, starred: W.starred, mine: W.mine }, W.name ? { name: W.name, about: W.about, maker: W.maker, credit: W.name, remixedFrom: { id: id(2), note: W.name } } : {}, W.sha ? { sha256: W.sha } : {}));
async function serve(route) {
  const req = route.request(), u = new URL(req.url()), p = u.pathname, m = req.method();
  const h = { "access-control-allow-origin": "*", "access-control-allow-headers": "*", "access-control-allow-methods": "*", "access-control-expose-headers": "*" };
  const js = (x, status = 200) => route.fulfill({ status, headers: h, contentType: "application/json", body: JSON.stringify(x) });
  if (m === "OPTIONS") return route.fulfill({ status: 204, headers: h });
  if (p === "/v1/me") return js({ user: { email: "q@example.test" }, personalWorkerUrl: null });
  if (!p.startsWith("/v1/community3d")) { W.other = (W.other || []).concat(m + " " + p); return js({}); }
  const rest = p.slice("/v1/community3d".length) || "/", q = u.searchParams;
  W.calls.push(m + " " + rest + u.search); if (req.postData()) W.bodies.push([rest, JSON.parse(req.postData()), !!req.headers().authorization]);
  if (W.down) return route.fulfill({ status: 500, headers: h, body: "<html>broken" });
  const closed = !W.open && !W.founder;
  if (rest === "/") return js(closed ? { ok: true, open: false } : { ok: true, open: W.open, founder: W.founder, categories: ["animals", "vehicles", "people", "toys", "home", "game"], rows: { trending: [0, 1, 2, 3, 4, 5].map((n) => W.name ? card(n, { name: W.name, maker: W.maker }) : card(n)), new: [6, 7, 8].map((n) => card(n)), featured: [9].map((n) => card(n, { maker: { name: "Syok", id: "" }, starter: true })) }, month: card(10), theme: W.theme, terms: { version: 1, words: "" } });
  if (rest === "/list") {
    if (closed) return js({ ok: true, open: false });
    if (q.get("q") === "nothing") return js({ ok: true, open: true, items: [], next: null });
    const page2 = q.get("cursor") === "two"; return js({ ok: true, open: true, items: (page2 ? [6, 7] : [0, 1, 2, 3, 4, 5]).map((n) => card(n)), next: page2 ? null : "two" });
  }
  let x;
  if ((x = /^\/m\/([a-z0-9]+)\/picture\/\d$/.exec(rest))) return route.fulfill({ status: 200, headers: h, contentType: "image/png", body: PICS[Number(x[1].slice(1).replace(/a+$/, "")) % PICS.length] });
  if ((x = /^\/m\/([a-z0-9]+)\/file$/.exec(rest))) { if (W.fileError) return js({ ok: false, error: "changed", message: W.fileError }, 409); return route.fulfill({ status: 200, headers: h, contentType: "model/gltf-binary", body: W.fileBytes || GLB }); }
  if ((x = /^\/m\/([a-z0-9]+)\/star$/.exec(rest))) { if (W.starError) return js({ ok: false, error: "x", message: W.starError[1] }, W.starError[0]); const on = JSON.parse(req.postData()).on; W.starred = on; W.stars += on ? 1 : -1; return js({ ok: true, stars: W.stars, starred: on }); }
  if (/^\/m\/[a-z0-9]+\/remix$/.test(rest)) return js({ ok: true });
  if (/^\/m\/[a-z0-9]+\/report$/.test(rest)) return W.reportError ? js({ ok: false, error: "x", message: W.reportError }, 429) : js({ ok: true });
  if ((x = /^\/m\/([a-z0-9]+)$/.exec(rest))) { if (closed) return js({ ok: false, error: "not_found", message: "That model was not found." }, 404); return js({ ok: true, model: one(Number(x[1].slice(1).replace(/a+$/, ""))) }); }
  if (/^\/maker\//.test(rest)) return js({ ok: true, maker: { id: "maker0001", name: "Clay Maker", about: "I make small things." }, items: [card(0), card(1)] });
  if (rest === "/mine") return js({ ok: true, items: W.myWork || [] });
  if (rest === "/awards") return js({ ok: true, awards: q.get("year") === "2025" ? [{ year: 2025, category: "toys", model: card(3) }] : [] });
  return js({ ok: false, message: "That page was not found." }, 404);
}

(async () => {
  await t("no em dashes, no innerHTML, and no text bigger than 13.5px in the gallery", () => {
    assert.ok(!/\u2014/.test(SRC), "em dash"); assert.ok(!/innerHTML|insertAdjacentHTML|outerHTML/.test(SRC), "innerHTML");
    for (const [, n] of SRC.matchAll(/font(?:-size)?:\s*(?:\d{3} )?([\d.]+)px/g)) assert.ok(Number(n) <= 13.5, "font " + n);
  });
  let chromium; try { ({ chromium } = require("playwright")); } catch { if (process.env.REQUIRE_BROWSER) throw new Error("REQUIRE_BROWSER is set but Playwright is not installed"); console.log("feature-gallery browser tests: skipped (Playwright is not installed here)"); return done(); }
  let br; try { br = await chromium.launch({ args: ["--use-gl=angle", "--use-angle=swiftshader", "--enable-unsafe-swiftshader", "--ignore-gpu-blocklist"] }); } catch (e) { if (process.env.REQUIRE_BROWSER) throw e; console.log("feature-gallery browser tests: skipped (no browser)"); return done(); }
  const THREE_DIR = [process.env.THREE_DIR, path.join(root, "node_modules", "three")].filter(Boolean).find((d) => fs.existsSync(path.join(d, "build/three.module.js")));
  const HEADER = [process.env.SYOK_HEADER_FILE, path.join(root, "..", "syok-ai-web", "syok-header.js")].find((f) => f && fs.existsSync(f));
  const server = http.createServer((req, res) => {
    let u = req.url.split("?")[0]; if (u === "/syok-header.js" && HEADER) { res.setHeader("Content-Type", "text/javascript"); return res.end(fs.readFileSync(HEADER)); }
    if (u === "/syok-3d-studio" || u === "/syok-3d-studio/") u = "/syok-3d-studio/index.html";
    const f = path.join(root, u); if (fs.existsSync(f) && fs.statSync(f).isFile()) { res.setHeader("Content-Type", f.endsWith(".wasm") ? "application/wasm" : f.endsWith(".css") ? "text/css" : f.endsWith(".html") ? "text/html; charset=utf-8" : "text/javascript; charset=utf-8"); return res.end(fs.readFileSync(f)); }
    res.statusCode = 404; res.end();
  });
  await new Promise((r) => server.listen(0, "127.0.0.1", r));
  const URL0 = `http://127.0.0.1:${server.address().port}/syok-3d-studio`;
  const errors = [], dialogs = []; let answer = [], ctx = null;
  async function start({ signedIn = false, query = "", viewport = { width: 1280, height: 860 }, header = false, splash = false, reducedMotion = "no-preference", expectEntry = true } = {}) {
    if (ctx) await ctx.close();
    ctx = await br.newContext({ viewport, reducedMotion, permissions: ["clipboard-read", "clipboard-write"] });
    await ctx.addInitScript(([signedIn, header, splash]) => {
      try { if (!splash) localStorage.setItem("syok3d.splash", "off"); if (signedIn) { localStorage.setItem("syok_access_token", "stand-in"); localStorage.setItem("syok_refresh_token", "r"); localStorage.setItem("syok_token_expiry", String(Date.now() + 3600e3)); } } catch { /* ok */ }
      if (header) window.SYOK_HEADER_URL = "/syok-header.js";
    }, [signedIn, header, splash]);
    if (THREE_DIR) await ctx.route("https://cdn.jsdelivr.net/npm/three@0.186.1/**", (r) => r.fulfill({ status: 200, contentType: "text/javascript", headers: { "access-control-allow-origin": "*" }, body: fs.readFileSync(path.join(THREE_DIR, r.request().url().split("/three@0.186.1/")[1])) }));
    await ctx.route(/\/v1\//, serve);
    const page = await ctx.newPage();
    page.on("pageerror", (e) => errors.push(e.message));
    page.on("console", (m) => { if ((m.type() === "error" || /THREE\./.test(m.text())) && !/net::ERR|Failed to load resource|GPU stall/.test(m.text())) errors.push("console: " + m.text()); });
    page.on("dialog", async (d) => { dialogs.push(d.message()); if (answer.length ? answer.shift() : true) await d.accept(); else await d.dismiss(); });
    await page.goto(URL0 + query);
    await page.waitForFunction(() => document.querySelector("#m3Pro") && window.SyokMesh3DPro && window.SyokMesh3DSave && window.SyokMesh3DEngine && window.SyokMesh3DGallery, null, { timeout: 90000 });
    if (expectEntry) await page.waitForSelector("#glEntry", { timeout: 20000 });
    return page;
  }
  const count = (re) => W.calls.filter((c) => re.test(c)).length;
  const toModel = async (page, n = 0) => { await page.evaluate((i) => window.SyokMesh3DGallery.open(i), id(n)); await page.waitForSelector("#glRemix"); };
  const view = (page) => page.waitForSelector(".gl-stage canvas", { timeout: 30000 });
  const state = (page) => page.evaluate(() => { const S = window.SyokMesh3D.api().S; return { name: S.name, parts: S.hist ? S.hist.model.parts.map((p) => p.name) : null, ops: S.hist ? S.hist.ops.length : 0, origin: S.origin || null, view: S.view }; });
  const noOverflow = (page) => page.evaluate(() => { const bad = []; const b = document.getElementById("glBody"); if (b.scrollWidth > b.clientWidth + 1) bad.push("body " + b.scrollWidth + ">" + b.clientWidth); for (const n of document.querySelectorAll("#m3Gallery button, #m3Gallery input, #m3Gallery h2, #m3Gallery .gl-credit, #m3Gallery p")) { if (n.closest(".gl-row")) continue; const r = n.getBoundingClientRect(); if (r.width && (r.right > innerWidth + 1 || r.left < -1)) bad.push(n.id || n.textContent.slice(0, 30)); } return bad; });

  try {
    // ------------------------------------------------------------ pictures and a real GLB for the stand-in
    reset({ open: false });
    let page = await start({ expectEntry: false });
    GLB = Buffer.from(await page.evaluate(async () => {
      const C = window.SyokMesh3DCore, a = window.SyokMesh3D.api(), box = (name, sx, sy, sz, x, y, z, col) => { const g = C.boxGeom(sx, sy, sz), p = C.newPart(name, g.pos, g.idx, col); for (let i = 0; i < p.pos.length; i += 3) { p.pos[i] += x; p.pos[i + 1] += y; p.pos[i + 2] += z; } return p; };
      const m = { parts: [box("body", 40, 30, 60, 0, 30, 0, [0.2, 0.65, 0.4]), box("head", 28, 28, 28, 0, 62, 26, [0.95, 0.75, 0.25]), box("foot", 14, 14, 14, -14, 8, 18, [0.5, 0.35, 0.85]), box("foot 2", 14, 14, 14, 14, 8, -18, [0.5, 0.35, 0.85])] };
      const b = new Uint8Array(await window.SyokMesh3DPro.glb(a, m)); let s = ""; for (const x of b) s += String.fromCharCode(x); return btoa(s);
    }), "base64");
    for (let n = 0; n < 12; n++) PICS.push(Buffer.from(await page.evaluate((n) => { const c = document.createElement("canvas"); c.width = c.height = 256; const x = c.getContext("2d"), h = (n * 47) % 360; const poly = (pts, l) => { x.fillStyle = `hsl(${h},55%,${l}%)`; x.beginPath(); pts.forEach(([a, b], i) => (i ? x.lineTo(a, b) : x.moveTo(a, b))); x.fill(); }; poly([[128, 50], [200, 88], [128, 126], [56, 88]], 70); poly([[56, 88], [128, 126], [128, 206], [56, 168]], 52); poly([[200, 88], [128, 126], [128, 206], [200, 168]], 38); return c.toDataURL("image/png").split(",")[1]; }, n), "base64"));
    { // a GLB that names a picture on another computer
      const json = Buffer.from(JSON.stringify({ asset: { version: "2.0" }, images: [{ uri: "https://tracker.example.test/a.png" }] }).padEnd(120, " ")), head = Buffer.alloc(20); head.writeUInt32LE(0x46546c67, 0); head.writeUInt32LE(2, 4); head.writeUInt32LE(20 + json.length, 8); head.writeUInt32LE(json.length, 12); head.writeUInt32LE(0x4e4f534a, 16); EXTERNAL = Buffer.concat([head, json]);
    }

    // ------------------------------------------------------------ closed
    await t("closed gallery: a visitor sees no button and no menu entry, the server is asked once, and ?model= opens nothing", async () => {
      reset({ open: false }); page = await start({ expectEntry: false, query: "?model=" + id(0) }); await page.waitForTimeout(2500);
      assert.strictEqual(await page.$(".gl-entry"), null); assert.strictEqual(await page.$(".gl-menu"), null); assert.strictEqual(await page.$("#m3Gallery"), null);
      assert.deepStrictEqual(W.calls, ["GET /"]); assert.ok(!/Gallery/i.test(await page.textContent("#blTop")));
    });
    await t("the check fails: no entry, and the Studio works as before", async () => {
      reset({ down: true }); page = await start({ expectEntry: false }); await page.waitForTimeout(2000);
      assert.strictEqual(await page.$(".gl-entry"), null); assert.strictEqual(await page.$(".gl-menu"), null);
      await page.evaluate(() => window.SyokMesh3DPro._act("new")); assert.strictEqual((await state(page)).name, "New project");
    });
    await t("closed, but the reviewer is signed in: the button and the menu entry are there, marked Not open yet", async () => {
      reset({ open: false, founder: true }); page = await start({ signedIn: true });
      assert.strictEqual(await page.textContent("#glEntry"), "GalleryNot open yet"); assert.ok(/Not open yet/.test(await page.textContent(".gl-menu")));
      await page.click("#glEntry"); await page.waitForSelector('[data-row="trending"]'); assert.ok(await page.isVisible("#glFlag"));
    });

    // ------------------------------------------------------------ home, list, search
    await t("opening window: the model of the month is on it only when the gallery may be seen; pressing it opens that model", async () => {
      reset({ open: false }); let p = await start({ splash: true, expectEntry: false }); await p.waitForTimeout(1500);
      assert.ok(await p.isVisible("#splash")); assert.equal(await p.locator("#glMonthStart").count(), 0, "a visitor sees it while closed");
      reset(); p = await start({ splash: true }); await p.waitForSelector("#splash #glMonthStart .gl-card");
      const want = await p.evaluate(() => window.SyokMesh3DGallery._st.front.month); assert.ok((await p.textContent("#glMonthStart")).includes(want.name));
      await p.waitForFunction(() => { const i = document.querySelector("#glMonthStart img"); return i && i.naturalWidth > 0; });
      if (process.env.SHOTS) await p.screenshot({ path: path.join(process.env.SHOTS, "gallery-month-start.png") });
      await p.click("#glMonthStart .gl-card"); await p.waitForSelector("#glRemix"); assert.ok(!(await p.isVisible("#splash"))); assert.equal(await p.textContent("#glTitle"), want.name);
    });
    await t("open gallery: rows, model of the month, this week's theme, categories; no model file is fetched by a list", async () => {
      reset(); page = await start(); assert.strictEqual(count(/^GET \/$/), 1, "asked once before anyone opens it");
      assert.strictEqual(await page.textContent("#glEntry"), "Gallery");
      await page.click('.m3p-mb[data-menu="File"]'); await page.click(".gl-menu"); await page.waitForSelector('[data-row="featured"]');
      assert.strictEqual(await page.$$eval('[data-row="trending"] .gl-card', (x) => x.length), 6); assert.ok(await page.isHidden("#glFlag"));
      const text = await page.textContent("#glBody"); for (const w of ["Trending", "New", "Featured", "Model of the month", "This week: Sea life", "Until 4 Jan", "All", "Animals", "Game"]) assert.ok(text.includes(w), w);
      await page.waitForFunction(() => document.querySelector('[data-row="trending"] img').naturalWidth === 256);
      assert.strictEqual(count(/\/file$/), 0); assert.ok(/by Clay Maker★ 3$/.test(await page.textContent('[data-row="trending"] .gl-card')));
      assert.strictEqual(await page.getAttribute("#glAwards", "type"), "button");
    });
    await t("search and a category ask the server with both, Load more adds the next page and then goes away", async () => {
      await page.click('[data-cat="toys"]'); await page.waitForSelector("#glList .gl-card"); assert.ok(W.calls.includes("GET /list?sort=new&category=toys"));
      await page.fill("#glSearch", "fox & co"); await page.press("#glSearch", "Enter"); await page.waitForFunction(() => /Results for/.test((document.getElementById("glTitle") || {}).textContent || ""));
      assert.ok(W.calls.includes("GET /list?sort=new&category=toys&q=fox%20%26%20co"), W.calls.slice(-3).join());
      await page.waitForSelector("#glList .gl-card"); assert.strictEqual(await page.$$eval("#glList .gl-card", (x) => x.length), 6);
      await page.click("#glMore"); await page.waitForFunction(() => document.querySelectorAll("#glList .gl-card").length === 8); assert.ok(await page.isHidden("#glMore"));
      assert.ok(W.calls.includes("GET /list?sort=new&category=toys&q=fox%20%26%20co&cursor=two"));
      await page.fill("#glSearch", "nothing"); await page.waitForFunction(() => /Nothing matched/.test(document.getElementById("glBody").textContent)); assert.ok(await page.isHidden("#glMore"));
      await page.fill("#glSearch", ""); await page.click('[data-cat=""]'); await page.waitForSelector('[data-row="trending"]');
      await page.click('[data-all="trending"]'); await page.waitForSelector("#glList .gl-card"); assert.ok(W.calls.includes("GET /list?sort=trending"));
    });
    await t("maker page and yearly awards", async () => {
      await page.click("#glList .gl-card"); await page.waitForSelector("#glMaker"); await page.click("#glMaker"); await page.waitForFunction(() => /I make small things/.test(document.getElementById("glBody").textContent));
      assert.ok(W.calls.includes("GET /maker/maker0001")); assert.strictEqual(await page.$$eval("#glBody .gl-card", (x) => x.length), 2);
      await page.click("#glAwards"); await page.waitForFunction(() => /No awards for/.test(document.getElementById("glBody").textContent));
      const year = new Date().getFullYear(); for (let y = year; y > 2025; y--) await page.click("#glYearBack");
      await page.waitForSelector("#glBody .gl-card"); assert.ok(/Awards 2025/.test(await page.textContent("#glBody")) && /Toys/.test(await page.textContent("#glBody")));
    });
    await t("hostile text from the server stays text: names, maker, about, credit, theme, remix note and error messages", async () => {
      reset({ name: BAD, about: BAD, maker: { name: BAD, id: '"><img>' }, theme: { title: BAD, words: BAD } }); page = await start(); await page.click("#glEntry"); await page.waitForSelector('[data-row="trending"]');
      assert.ok((await page.textContent("#glBody")).includes(BAD)); await page.click('[data-row="trending"] .gl-card'); await page.waitForSelector("#glRemix"); await view(page);
      for (const s of ["#glTitle", "#glAbout", "#glCredit"]) assert.strictEqual(await page.textContent(s), BAD, s);
      assert.strictEqual(await page.$("#glMaker"), null, "a maker address that is not an id is not a link"); assert.ok((await page.textContent("#glFrom")).includes(BAD));
      W.reportError = BAD; await page.click("#glReportBtn"); await page.check('input[value="other"]'); await page.click("#glSend"); await page.waitForFunction((b) => document.querySelector("#glReport .gl-err").textContent === b, BAD);
      assert.strictEqual(await page.evaluate(() => window.__pwned), undefined); assert.strictEqual(await page.$('#m3Gallery img[src="x"]'), null);
    });

    // ------------------------------------------------------------ the model page
    await t("model page: picture first, then the checked file turning; licence, credit, copy buttons; only ?model changes in the address", async () => {
      reset({ stars: 7 }); page = await start({ query: "?keep=a%20b&x=1+2#part" }); await page.click("#glEntry"); await page.waitForSelector('[data-row="trending"]');
      await page.click('[data-row="trending"] .gl-card'); await page.waitForSelector("#glRemix"); await view(page);
      assert.strictEqual(await page.evaluate(() => location.search + location.hash), "?keep=a%20b&x=1+2&model=" + id(0) + "#part");
      assert.strictEqual(count(/\/file$/), 1); assert.strictEqual(await page.evaluate(() => window.SyokMesh3DGallery._st.renderers), 1);
      assert.strictEqual(await page.getAttribute('#glBody a[rel~="license"]', "href"), "https://creativecommons.org/licenses/by/4.0/");
      assert.deepStrictEqual(await page.evaluate(() => [...document.querySelectorAll("#m3Gallery *")].filter((n) => n.childNodes.length && parseFloat(getComputedStyle(n).fontSize) > 13.5).map((n) => n.tagName + n.id)), []);
      await page.click("#glLink"); assert.strictEqual(await page.evaluate(() => navigator.clipboard.readText()), "https://syok-ai.com/3d/" + id(0));
      await page.click("#glCopyCredit"); assert.strictEqual(await page.evaluate(() => navigator.clipboard.readText()), "Green block toy by Clay Maker, CC BY 4.0, made with Syok 3D Studio");
      const a = await page.evaluate(() => window.SyokMesh3DGallery._st.view.frames); await page.waitForTimeout(700); assert.ok((await page.evaluate(() => window.SyokMesh3DGallery._st.view.frames)) > a, "it turns");
      await page.click("#glBack"); await page.waitForSelector('[data-row="trending"]'); assert.strictEqual(await page.evaluate(() => location.search + location.hash), "?keep=a%20b&x=1+2#part");
      assert.strictEqual((await state(page)).parts, null, "looking opens nothing in the Studio");
    });
    await t("?model= in the address opens that model page on load", async () => {
      reset(); page = await start({ query: "?model=" + id(1) }); await page.waitForSelector("#glRemix"); assert.strictEqual(await page.textContent("#glTitle"), "Little red fox");
      await page.click("#glClose"); assert.strictEqual(await page.evaluate(() => location.search), "");
    });
    await t("wrong fingerprint: refused with a clear message, nothing shown in 3D, Remix and Open are off and the Studio is untouched", async () => {
      reset({ sha: "1".repeat(64) }); page = await start({ signedIn: true }); await toModel(page);
      await page.waitForFunction(() => /fingerprint is different/.test(document.getElementById("glFileMsg").textContent));
      assert.ok((await page.isDisabled("#glRemix")) && (await page.isDisabled("#glOpen"))); assert.strictEqual(await page.$(".gl-stage canvas"), null);
      assert.strictEqual((await state(page)).parts, null); assert.strictEqual(count(/\/remix$/), 0);
    });
    await t("a file that points to another computer is refused and nothing is fetched from there; the server's own refusal is shown as it is", async () => {
      reset({ fileBytes: EXTERNAL, sha: sha(EXTERNAL) }); const seen = []; page = await start(); page.on("request", (r) => seen.push(r.url())); await toModel(page);
      await page.waitForFunction(() => /points to other files/.test(document.getElementById("glFileMsg").textContent)); assert.ok(!seen.some((u) => /tracker\.example/.test(u)));
      W.fileBytes = null; W.sha = null; W.fileError = "The maker's file has changed, so it is hidden until it is checked again."; await toModel(page, 2);
      await page.waitForFunction((m) => document.getElementById("glFileMsg").textContent === m, W.fileError);
      W.fileError = null; await page.click("#glOpen"); await page.waitForFunction(() => window.SyokMesh3D.api().S.hist, null, { timeout: 30000 }); // a failed fetch is tried again on the next press
    });

    // ------------------------------------------------------------ star, report
    await t("star signed out: an offer to sign in that comes back to this model; nothing is sent", async () => {
      reset(); page = await start(); await toModel(page, 1); await page.click("#glStar"); await page.waitForSelector("#glSignIn");
      assert.strictEqual(await page.getAttribute("#glSignIn", "href"), "/app/?return=" + encodeURIComponent("/syok-3d-studio?model=" + id(1))); assert.strictEqual(count(/\/star$/), 0);
    });
    await t("star signed in: on and off, the count follows the server; an error is shown; your own model cannot be starred", async () => {
      reset({ stars: 7 }); page = await start({ signedIn: true }); await toModel(page);
      await page.click("#glStar"); await page.waitForFunction(() => /^8 stars/.test(document.getElementById("glCount").textContent)); assert.strictEqual(await page.getAttribute("#glStar", "aria-pressed"), "true");
      assert.deepStrictEqual(W.bodies[0].slice(1), [{ on: true }, true]);
      await page.click("#glStar"); await page.waitForFunction(() => /^7 stars/.test(document.getElementById("glCount").textContent)); assert.deepStrictEqual(W.bodies[1][1], { on: false });
      W.starError = [429, "Too many requests. Wait a minute and try again."]; await page.click("#glStar"); await page.waitForFunction(() => /Wait a minute/.test(document.getElementById("glMsg").textContent)); assert.ok(/^7 stars/.test(await page.textContent("#glCount")));
      W.starError = [401, "Sign in again."]; await page.click("#glStar"); await page.waitForSelector("#glSignIn");
      W.mine = true; await toModel(page, 3); assert.ok(await page.isDisabled("#glStar"));
    });
    await t("report works signed out: a kind must be chosen, five kinds in plain words, the server gets kind and words", async () => {
      reset(); page = await start(); await toModel(page); await page.click("#glReportBtn");
      assert.strictEqual(await page.$$eval('#glReport input[type="radio"]', (x) => x.length), 5); assert.deepStrictEqual(await page.$$eval('#glReport input[type="radio"]', (x) => x.map((i) => i.value)), ["copied", "unsafe", "private", "brand", "other"]);
      await page.click("#glSend"); assert.ok(/Choose what is wrong/.test(await page.textContent("#glReport .gl-err"))); assert.strictEqual(count(/\/report$/), 0);
      await page.check('input[value="brand"]'); await page.fill("#glReport textarea", "  it has a logo  "); await page.click("#glSend"); await page.waitForFunction(() => /report was sent/.test(document.getElementById("glMsg").textContent));
      assert.deepStrictEqual(W.bodies[0], ["/m/" + id(0) + "/report", { kind: "brand", words: "it has a logo" }, false]); assert.strictEqual(await page.$("#glReport"), null);
    });

    // ------------------------------------------------------------ remix
    await t("Remix signed out: the offer to sign in, no question, nothing opened or counted", async () => {
      reset(); page = await start(); await page.evaluate(() => window.SyokMesh3DPro._act("new")); await toModel(page); dialogs.length = 0;
      await page.click("#glRemix"); await page.waitForSelector("#glSignIn"); assert.strictEqual(dialogs.length, 0); assert.strictEqual((await state(page)).name, "New project"); assert.strictEqual(count(/\/remix$/), 0);
    });
    await t("Remix with unsaved work: it asks first; No keeps the work and counts nothing", async () => {
      reset(); page = await start({ signedIn: true });
      await page.evaluate(() => { const P = window.SyokMesh3DPro; P._act("new"); P._run([{ op: "center", floor: true }], "x"); }); await toModel(page); dialogs.length = 0; answer = [false];
      await page.click("#glRemix"); await page.waitForTimeout(1200);
      assert.strictEqual(dialogs.length, 1); assert.ok(/Open “Green block toy”\? What is on screen now is already saved/.test(dialogs[0]), dialogs[0]);
      assert.deepStrictEqual(await state(page).then((s) => [s.name, s.ops, s.origin]), ["New project", 1, null]); assert.strictEqual(count(/\/remix$/), 0); assert.ok(await page.isVisible("#m3Gallery"));
      // the work cannot be saved: a second question, and No still keeps it
      await page.evaluate(() => { window.__flush = window.SyokMesh3DSave.flush; window.SyokMesh3DSave.flush = async () => false; }); dialogs.length = 0; answer = [true, false];
      await page.click("#glRemix"); await page.waitForTimeout(1000); assert.strictEqual(dialogs.length, 2); assert.ok(/lose the unsaved changes/.test(dialogs[1])); assert.strictEqual((await state(page)).name, "New project");
      await page.evaluate(() => { window.SyokMesh3DSave.flush = window.__flush; });
    });
    await t("Remix: the file opens as a new project with its origin, the picture is taken, the cursor is in the sentence box, nothing is started", async () => {
      answer = [true]; W.other = []; await page.click("#glRemix");
      await page.waitForFunction(() => document.activeElement && document.activeElement.id === "m3enChange", null, { timeout: 60000 });
      const s = await state(page); assert.strictEqual(s.name, "Green block toy"); assert.strictEqual(s.view, "photos"); assert.strictEqual(s.parts.length, 4); assert.strictEqual(s.ops, 0);
      assert.deepStrictEqual(s.origin, { id: id(0), name: "Green block toy", maker: "Clay Maker" });
      assert.strictEqual(await page.$("#m3Gallery"), null); assert.strictEqual(await page.evaluate(() => location.search), "");
      assert.ok(await page.evaluate(() => !!window.SyokMesh3D.api().S.photos.front && !document.getElementById("sheet-mesh").inert));
      assert.strictEqual(await page.inputValue("#m3enChange"), ""); assert.strictEqual(await page.$("#m3enGo"), null);
      assert.ok(/The model on screen is now the picture/.test(await page.textContent("#m3enMsg"))); assert.ok(/Nothing is paid until you confirm/.test(await page.textContent("#m3Msg")));
      assert.strictEqual(count(/^POST \/m\/[a-z0-9]+\/remix$/), 1); assert.ok(!(W.other || []).some((c) => /\/v1\/mesh\/(own\/jobs|hf)|\/v1\/tencent/.test(c)), "nothing paid: " + W.other);
    });
    await t("Open in Studio: opens the checked file and keeps who made it, without counting a remix", async () => {
      reset(); await toModel(page, 1); answer = [true]; await page.click("#glOpen"); await page.waitForFunction(() => window.SyokMesh3D.api().S.name === "Little red fox", null, { timeout: 30000 });
      assert.deepStrictEqual((await state(page)).origin, { id: id(1), name: "Little red fox", maker: "Clay Maker" }); assert.strictEqual(count(/\/remix$/), 0); assert.ok(/keep the credit/.test(await page.textContent("#m3Msg")));
    });
    await t("Make one: closes the gallery and shows Start with words with this week's theme", async () => {
      await page.click("#glEntry"); await page.waitForSelector("#glMake"); await page.click("#glMake"); await page.waitForSelector("#m3wTheme");
      assert.strictEqual(await page.$("#m3Gallery"), null); assert.ok(/Sea life.*Make something that swims/.test(await page.textContent("#m3wTheme"))); await page.click("#m3wClose"); assert.strictEqual(await page.$("#m3Words"), null);
    });

    // ------------------------------------------------------------ keyboard, renderer, motion, phone
    await t("keyboard: open, move to a card, turn the model with arrows, Escape goes back and then closes, focus returns, the Studio behind hears nothing", async () => {
      reset(); page = await start(); await page.evaluate(() => { const P = window.SyokMesh3DPro; P._act("new"); P._run([{ op: "center", floor: true }], "x"); });
      await page.focus("#glEntry"); await page.keyboard.press("Enter"); await page.waitForSelector('[data-row="trending"]');
      assert.strictEqual(await page.evaluate(() => document.activeElement.id), "glSearch"); assert.ok(await page.evaluate(() => document.getElementById("sheet-mesh").inert));
      for (let i = 0; i < 40 && !(await page.evaluate(() => !!document.activeElement.closest('[data-row="trending"]'))); i++) await page.keyboard.press("Tab");
      await page.keyboard.press("Control+z"); assert.strictEqual((await state(page)).ops, 1, "Ctrl+Z must not undo behind the gallery");
      await page.keyboard.press("Enter"); await view(page); await page.focus(".gl-stage canvas"); const f = await page.evaluate(() => window.SyokMesh3DGallery._st.view.frames); await page.keyboard.press("ArrowLeft"); assert.ok((await page.evaluate(() => window.SyokMesh3DGallery._st.view.frames)) > f);
      await page.focus("#glReportBtn"); await page.keyboard.press("Enter"); await page.waitForSelector("#glReport"); await page.keyboard.press("Escape"); assert.strictEqual(await page.$("#glReport"), null); assert.ok(await page.$("#glRemix"), "Escape closed only the form");
      await page.keyboard.press("Escape"); await page.waitForSelector('[data-row="trending"]'); await page.keyboard.press("Escape");
      assert.strictEqual(await page.$("#m3Gallery"), null); assert.strictEqual(await page.evaluate(() => document.activeElement.id), "glEntry");
      await page.click("#glEntry"); await page.waitForSelector('[data-row="trending"]'); await page.evaluate(() => document.activeElement.blur()); await page.keyboard.press("Control+z");
      assert.strictEqual((await state(page)).ops, 1, "Ctrl+Z with nothing focused"); await page.keyboard.press("Escape"); assert.ok(!(await page.evaluate(() => document.getElementById("sheet-mesh").inert)));
    });
    await t("the turning view is disposed on every way out and stops while the page is hidden", async () => {
      for (const leave of ["#glBack", "#glClose", "#glAwards", null]) {
        await toModel(page); await view(page); await page.evaluate(() => { window.__old = window.SyokMesh3DGallery._st.view; });
        if (leave) await page.click(leave); else await page.evaluate((i) => window.SyokMesh3DGallery.open(i), id(3));
        if (!leave) { await view(page); await page.click("#glClose"); }
        assert.strictEqual(await page.evaluate(() => window.SyokMesh3DGallery._st.renderers), 0, "left by " + leave);
        const a = await page.evaluate(() => window.__old.frames); await page.waitForTimeout(300); assert.strictEqual(await page.evaluate(() => window.__old.frames), a, "no drawing after " + leave);
      }
      await toModel(page); await view(page);
      await page.evaluate(() => { Object.defineProperty(document, "hidden", { configurable: true, get: () => true }); document.dispatchEvent(new Event("visibilitychange")); });
      const a = await page.evaluate(() => window.SyokMesh3DGallery._st.view.frames); await page.waitForTimeout(500); assert.strictEqual(await page.evaluate(() => window.SyokMesh3DGallery._st.view.frames), a);
      await page.evaluate(() => { delete document.hidden; document.dispatchEvent(new Event("visibilitychange")); }); await page.waitForTimeout(500); assert.ok((await page.evaluate(() => window.SyokMesh3DGallery._st.view.frames)) > a);
      await page.click("#glClose");
    });
    await t("reduced motion: the model does not turn by itself", async () => {
      reset(); page = await start({ reducedMotion: "reduce" }); await toModel(page); await view(page); await page.waitForTimeout(300);
      const a = await page.evaluate(() => window.SyokMesh3DGallery._st.view.frames); await page.waitForTimeout(600); assert.strictEqual(await page.evaluate(() => window.SyokMesh3DGallery._st.view.frames), a); assert.strictEqual(await page.textContent("#glTurn"), "Turn");
    });
    // ------------------------------------------------------------ jobs that start on the Community page
    const JOBKEY = "syok.communityJob";
    /** Opens the Studio the way the Community page does: a note for this tab, then the address of the work. */
    const arrive = async (job, over = {}) => { const p = await start({ signedIn: true, ...over }); await p.evaluate(([k, j]) => sessionStorage.setItem(k, JSON.stringify(j)), [JOBKEY, { at: Date.now(), ...job }]); W.calls.length = 0; W.bodies.length = 0; await p.goto(URL0 + "?model=" + job.id); return p; };
    const NOTPAID = () => assert.ok(!(W.other || []).some((c) => /mesh\/own\/jobs/.test(c)), "a run was started");
    const SAY = "make it a blue robot fox with <b>big</b> ears";
    await t("Remix from the Community page: the work opens by itself, the sentence is filled in as text, nothing is started, and it happens once", async () => {
      reset(); W.other = []; page = await arrive({ do: "remix", id: id(1), say: SAY }, { splash: true });
      await page.waitForFunction(() => /Your sentence is filled in/.test(document.body.textContent), null, { timeout: 60000 });
      assert.ok(!(await page.isVisible("#splash")), "the opening window covers the work"); assert.strictEqual(await page.inputValue("#m3enChange"), SAY); assert.strictEqual(await page.evaluate(() => window.SyokMesh3DEngine._st.opt.change), SAY);
      assert.strictEqual((await state(page)).origin.id, id(1)); assert.strictEqual(count(/POST .*\/remix$/), 1); NOTPAID();
      assert.strictEqual(await page.$("#m3Gallery"), null); assert.ok(!page.url().includes("model=")); assert.strictEqual(await page.evaluate((k) => sessionStorage.getItem(k), JOBKEY), null);
      if (process.env.SHOTS) await page.screenshot({ path: path.join(process.env.SHOTS, "community-remix.png") });
    });
    await t("a note for another work, an old one, or nonsense is ignored: the usual page of the work opens", async () => {
      for (const job of [{ do: "remix", id: id(1), at: Date.now() - 2 * 3600e3 }, { do: "delete", id: id(1) }]) { reset(); page = await arrive(job); await page.waitForSelector("#glRemix"); assert.strictEqual((await state(page)).parts, null); }
      reset(); page = await start({ signedIn: true }); await page.evaluate(([k, i]) => sessionStorage.setItem(k, JSON.stringify({ do: "fix", id: i, at: Date.now() })), [JOBKEY, id(3)]); await page.goto(URL0 + "?model=" + id(1)); await page.waitForSelector("#glRemix"); assert.strictEqual(count(/GET \/mine/), 0);
    });
    await t("Join the theme from the Community page: the opening window is gone, the theme is shown, the share window will have it ticked; once, and not without a theme", async () => {
      const go = async (note, over) => { reset(over); W.other = []; const p = await start({ signedIn: true, splash: true }); await p.evaluate(([k, j]) => sessionStorage.setItem(k, JSON.stringify(j)), [JOBKEY, note]); await p.goto(URL0); return p; };
      page = await go({ do: "theme", at: Date.now() }); await page.waitForSelector("#m3wTheme", { timeout: 60000 }); assert.ok(/Sea life/.test(await page.textContent("#m3wTheme"))); assert.ok(await page.isVisible("#m3wText"));
      assert.strictEqual(await page.evaluate(() => { const s = document.getElementById("splash"); return !!s && !s.hidden && s.getClientRects().length > 0; }), false, "the opening window covers the Studio"); NOTPAID(); assert.strictEqual(await page.evaluate((k) => sessionStorage.getItem(k), JOBKEY), null);
      if (process.env.SHOTS) await page.screenshot({ path: path.join(process.env.SHOTS, "community-theme.png") });
      for (const [note, over] of [[{ do: "theme", at: Date.now() - 2 * 3600e3 }, {}], [{ do: "theme", at: Date.now() }, { theme: null }]]) { page = await go(note, over); await page.waitForSelector("#glEntry"); await page.waitForTimeout(300); assert.strictEqual(await page.$("#m3Words"), null); }
    });
    const FIX = "Repair it and keep everything else the same. What is wrong: The left back foot is missing.";
    const returned = (over) => card(1, Object.assign({ state: "returned", reason: "Parts are missing.", fix: FIX, engine: "syok", mine: true, remixedFrom: { id: id(2), note: "Old van by Lee" } }, over));
    await t("Fix it for me: my returned work opens with what is wrong filled in; the old credit stays and it is not a remix of itself", async () => {
      reset(); W.other = []; W.myWork = [returned()]; page = await arrive({ do: "fix", id: id(1), say: "words from the note are not used" });
      await page.waitForFunction(() => /Ready to repair/.test(document.body.textContent), null, { timeout: 60000 });
      assert.strictEqual(await page.inputValue("#m3enChange"), FIX); assert.strictEqual(count(/POST .*\/remix$/), 0); NOTPAID();
      assert.deepStrictEqual((await state(page)).origin, { id: id(2), name: "Old van by Lee", maker: "" });
      const info = await page.evaluate(() => window.SyokMesh3DShare.info(window.SyokMesh3D.api().S)); assert.strictEqual(info.fixes, id(1)); assert.strictEqual(info.engine, "syok");
      assert.strictEqual(await page.evaluate(() => window.SyokMesh3D.api().S.photos.front.snap.fixes), id(1), "the picture for the engine must carry it");
      if (process.env.SHOTS) await page.screenshot({ path: path.join(process.env.SHOTS, "community-fix.png") });
    });
    await t("Fix it for me: a work built from parts goes to Edit with words instead of an engine", async () => {
      reset(); W.other = []; W.myWork = [returned({ engine: "modeled", remixedFrom: null })]; page = await arrive({ do: "fix", id: id(1) });
      await page.waitForFunction(() => /then press Apply/.test(document.body.textContent), null, { timeout: 60000 });
      assert.strictEqual(await page.inputValue("#m3Prompt"), FIX); assert.strictEqual((await state(page)).origin, null); NOTPAID();
    });
    await t("Fix it for me: a work that is not mine, or has nothing to repair, says so and opens nothing", async () => {
      for (const mine of [[], [returned({ state: "blocked", fix: undefined })]]) { reset(); W.myWork = mine; page = await arrive({ do: "fix", id: id(1) }); await page.waitForFunction(() => /can not be repaired here/.test(document.body.textContent), null, { timeout: 30000 }); assert.strictEqual((await state(page)).parts, null); assert.strictEqual(count(/\/file$/), 0); }
      W.myWork = null;
    });

    await t("390px: the entry is reachable and nothing runs off the screen on home, list, model and report", async () => {
      reset(); page = await start({ viewport: { width: 390, height: 780 } }); assert.ok(await page.isVisible("#glEntry")); await page.click("#glEntry"); await page.waitForSelector('[data-row="trending"]'); assert.deepStrictEqual(await noOverflow(page), []);
      await page.click('[data-cat="toys"]'); await page.waitForSelector("#glList .gl-card"); assert.deepStrictEqual(await noOverflow(page), []);
      await page.click("#glList .gl-card"); await view(page); await page.click("#glReportBtn"); assert.deepStrictEqual(await noOverflow(page), []);
      const stage = await page.evaluate(() => { const r = document.querySelector(".gl-stage").getBoundingClientRect(); return [r.width, r.height]; }); assert.ok(stage[0] > 300 && stage[1] > 250, stage.join("x"));
    });
    await t("390px Remix ends with the cursor in the sentence box", async () => {
      reset(); page = await start({ signedIn: true, viewport: { width: 390, height: 780 } }); await toModel(page); await page.click("#glRemix");
      await page.waitForFunction(() => document.activeElement && document.activeElement.id === "m3enChange", null, { timeout: 60000 });
      assert.ok(await page.evaluate(() => { const r = document.activeElement.getBoundingClientRect(); return r.top >= 0 && r.bottom <= innerHeight; }), "the box is on screen");
    });
    await t("with the shared Syok header, the gallery opens under it", async () => {
      if (!HEADER) return console.log("    (the header file is not here: not checked)");
      reset(); page = await start({ header: true }); await page.waitForFunction(() => document.documentElement.classList.contains("syh-on"));
      await page.click("#glEntry"); await page.waitForSelector("#m3Gallery"); assert.strictEqual(await page.evaluate(() => document.getElementById("m3Gallery").getBoundingClientRect().top), 52);
    });
    await t("no page error over the whole session", () => assert.deepStrictEqual(errors.filter((e) => !/status of (401|404|409|429|500)/.test(e)), []));

    // ------------------------------------------------------------ pictures for a person to look at
    if (process.env.SHOTS) for (const [w, hgt] of [[1280, 860], [390, 780]]) {
      reset(); page = await start({ signedIn: true, viewport: { width: w, height: hgt } });
      await page.screenshot({ path: path.join(process.env.SHOTS, `studio-${w}.png`) });
      await page.click("#glEntry"); await page.waitForSelector('[data-row="trending"]'); await page.waitForTimeout(800); await page.screenshot({ path: path.join(process.env.SHOTS, `list-${w}.png`) });
      await toModel(page); await view(page); await page.waitForTimeout(600); await page.screenshot({ path: path.join(process.env.SHOTS, `model-${w}.png`) });
      await page.click("#glReportBtn"); await page.screenshot({ path: path.join(process.env.SHOTS, `report-${w}.png`) });
    }
  } finally { await br.close(); server.close(); }
  done();
})().catch((e) => { console.error(e); process.exit(1); });
