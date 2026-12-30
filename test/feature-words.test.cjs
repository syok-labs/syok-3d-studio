// 🧊 3D Studio — "Start with words" (app/mesh3d-words.js) on the real standalone page: words → two free pictures → 3D, with a stand-in for the
// person's own Syok address and for Microsoft's page on Hugging Face. Nothing leaves this computer and nothing is paid.
"use strict";
const assert = require("assert"), fs = require("fs"), path = require("path"), http = require("http");
const root = process.env.M3_ROOT ? path.resolve(process.env.M3_ROOT) : path.join(__dirname, ".."), W = require(path.join(root, "app", "mesh3d-words.js"));
let n = 0, bad = 0; const t = async (name, fn) => { try { await fn(); n++; console.log(" ✓", name); } catch (e) { bad++; console.log(" ✗", name, "—", String(e.message).slice(0, 700)); } };
const done = () => { console.log(bad ? `feature-words: ${bad} of ${n + bad} checks FAILED` : `feature-words: all ${n} checks passed`); process.exit(bad ? 1 : 0); };
(async () => {
  await t("the request: one whole object on white; the person's words inside, without control characters, at most 300", () => {
    const a = W.ask("  a tiny\u0000 dragon.\n", 0); assert.ok(a.startsWith("One single object: a tiny dragon. The whole object")); assert.ok(/plain white background/.test(a)); assert.ok(/Another design/.test(W.ask("x", 1))); assert.ok(W.ask("y".repeat(900), 0).length < 700);
  });
  await t("words in another script are noticed; accents, numbers and emoji are not", () => { for (const w of ["一只小猫", "кот", "قطة", "a 小 cat"]) assert.ok(W.foreign(w), w); for (const w of ["a café, 2 cups!", "kucing comel", "cat 🐱"]) assert.ok(!W.foreign(w), w); });
  await t("a name for the model from the words", () => { assert.deepStrictEqual(["make me a cute cat in a space suit", "The lost robot.", "please draw a boat", "  "].map(W.title), ["Cute cat in a space suit", "Lost robot", "Boat", "My model"]); });
  await t("the queue's messages: place in line, start, result, today's limit, any other fault; noise is ignored", () => {
    assert.deepStrictEqual(W.event({ msg: "estimation", rank: 3 }), { wait: 3 }); assert.deepStrictEqual(W.event({ msg: "process_starts" }), { started: true }); assert.deepStrictEqual(W.event({ msg: "process_completed", success: true, output: { data: [1] } }), { data: [1] });
    const q = W.event({ msg: "process_completed", success: false, title: "ZeroGPU quota exceeded", output: { error: "You have exceeded your ZeroGPU runs limit. Subscribe" } }); assert.strictEqual(q.code, "quota"); assert.ok(/used up for now/.test(q.error)); assert.ok(!/Subscribe/.test(q.error));
    assert.strictEqual(W.event({ msg: "process_completed", success: false, output: { error: null } }).code, "failed"); for (const x of [null, 5, {}, { msg: "heartbeat" }, { msg: "progress" }]) assert.strictEqual(W.event(x), null);
  });
  let chromium; try { ({ chromium } = require("playwright")); } catch { if (process.env.REQUIRE_BROWSER) { console.error("feature-words: Playwright is required"); process.exit(1); } console.log("browser tests skipped"); return done(); }
  const br = await chromium.launch({ args: ["--use-gl=angle", "--use-angle=swiftshader", "--enable-unsafe-swiftshader", "--ignore-gpu-blocklist"] });
  const THREE_DIR = [process.env.THREE_DIR, path.join(root, "node_modules", "three")].filter(Boolean).find((d) => fs.existsSync(path.join(d, "build/three.module.js")));
  const server = http.createServer((q, r) => { let u = q.url.split("?")[0]; if (/^\/syok-3d-studio\/?$/.test(u)) u = "/syok-3d-studio/index.html"; const f = path.join(root, u); if (fs.existsSync(f) && fs.statSync(f).isFile()) { r.setHeader("Content-Type", f.endsWith(".wasm") ? "application/wasm" : f.endsWith(".css") ? "text/css" : f.endsWith(".html") ? "text/html; charset=utf-8" : "text/javascript; charset=utf-8"); return r.end(fs.readFileSync(f)); } r.statusCode = 404; r.end(); });
  await new Promise((r) => server.listen(0, "127.0.0.1", r)); const URL0 = `http://127.0.0.1:${server.address().port}/syok-3d-studio`;
  const S = {}; const reset = (o) => Object.assign(S, { calls: [], media: [], hf: [], joins: [], auth: [], chat: [], freeChat: true, chatDown: false, cut: false, html: false, free: 200, plan: true, pic: 200, quota: false, held: false, hfDown: 0, open: true, glb: null, finds: [], ready: [], findDown: false, findWait: 0 }, o);
  let GLB = null, PNG = null, ctx = null; const errors = [];
  const js = (route, o, status = 200) => route.fulfill({ status, contentType: "application/json", headers: { "access-control-allow-origin": "*" }, body: JSON.stringify(o) });
  const serve = async (route) => {
    const rq = route.request(), u = new URL(rq.url()), p = u.pathname; if (rq.method() === "OPTIONS") return route.fulfill({ status: 204, headers: { "access-control-allow-origin": "*", "access-control-allow-headers": "*", "access-control-allow-methods": "*" } }); S.calls.push(rq.method() + " " + p);
    if (p === "/v1/me") return js(route, { user: { id: "u1", email: "a@example.test" }, personalWorkerUrl: "https://mine.example.test", paid: true });
    if (p === "/v1/keys/free-only") return S.free === 200 ? js(route, { ok: true, chat: S.freeChat, pictures: S.plan }) : js(route, { error: "not_found" }, S.free);
    if (p === "/v1/translate") return js(route, { ok: true, text: "PAID" });
    if (p === "/v1/chat") { S.chat.push([rq.headers(), rq.postDataJSON()]); return S.chatDown ? js(route, { error: "no_free", message: "none" }, 503) : js(route, { text: "a little cat", provider: "x" }); }
    if (p === "/v1/media") { S.media.push(rq.postDataJSON()); const s = typeof S.pic === "function" ? S.pic(S.media.length) : S.pic; if (S.slow) await new Promise((r) => setTimeout(r, S.slow)); return s === 200 ? js(route, { url: "data:image/png;base64," + PNG }) : js(route, { error: "no_free_maker", message: "No free picture maker is available right now. Nothing was charged." }, s); }
    if (p === "/v1/mesh/own/health") return js(route, { ok: true, models: { photo: "ready", understand: "ready" }, limits: { usd_per_run_at_most: 0.7047, change: 300 } });
    if (p === "/v1/community3d/find") { S.finds.push(u.searchParams.get("q")); if (S.findWait) await new Promise((r) => setTimeout(r, S.findWait)); return S.findDown ? js(route, { ok: false, message: "busy" }, 429) : js(route, { ok: true, open: true, items: S.ready }); }
    if (/^\/v1\/community3d\/m\/[a-z0-9]+\/picture/.test(p)) return route.fulfill({ status: 200, contentType: "image/png", headers: { "access-control-allow-origin": "*" }, body: Buffer.from(PNG, "base64") });
    if (/^\/v1\/community3d\/m\/[a-z0-9]+\/file$/.test(p)) return route.fulfill({ status: 200, contentType: "model/gltf-binary", headers: { "access-control-allow-origin": "*" }, body: GLB });
    if (p.startsWith("/v1/community3d")) return js(route, { ok: true, open: S.open, founder: false, count: 0, rows: { trending: [], new: [], featured: [] }, month: null, theme: null, terms: { version: 2, words: null } });
    return js(route, { ok: true });
  };
  const space = async (route) => {
    const rq = route.request(), u = new URL(rq.url()), p = u.pathname, H = { "access-control-allow-origin": "*" }; if (rq.method() === "OPTIONS") return route.fulfill({ status: 204, headers: { ...H, "access-control-allow-headers": "*", "access-control-allow-methods": "*" } });
    S.hf.push(rq.method() + " " + p); S.auth.push(rq.headers().authorization); if (S.hfDown) return route.fulfill({ status: S.hfDown, headers: H, body: "down" });
    if (p === "/config") return js(route, { dependencies: [{ id: 4, api_name: "preprocess_image" }, { id: 9, api_name: "generate_glb" }, { id: 1, api_name: false }] });
    if (p === "/gradio_api/upload") return js(route, ["/tmp/gradio/x/picture.png"]);
    if (p === "/gradio_api/queue/join" && S.html) return route.fulfill({ status: 200, contentType: "text/html", headers: H, body: "<html>busy</html>" });
    if (p === "/gradio_api/queue/join") { S.joins.push(rq.postDataJSON()); return js(route, { event_id: "e" + S.joins.length }); }
    if (p === "/gradio_api/queue/data") {
      const j = S.joins.at(-1), id = "e" + S.joins.length, L = [{ msg: "estimation", event_id: "other", rank: 77 }, { msg: "estimation", event_id: id, rank: 2 }, { msg: "process_starts", event_id: id }];
      if (j.fn_index === 9 && S.held) { await new Promise((r) => setTimeout(r, 4000)); }
      L.push(j.fn_index === 9 && S.quota ? { msg: "process_completed", event_id: id, success: false, title: "ZeroGPU quota exceeded", output: { error: "You have exceeded your ZeroGPU runs limit. <img src=x onerror=window.__bad=1>" } } : { msg: "process_completed", event_id: id, success: true, output: { data: [{ path: j.fn_index === 4 ? "/tmp/cut.png" : "/tmp/m.glb" }] } });
      if (S.cut) L.pop();
      return route.fulfill({ status: 200, contentType: "text/event-stream", headers: H, body: L.map((x) => "data: " + JSON.stringify(x) + "\n\n").join("") }).catch(() => {});
    }
    if (p === "/gradio_api/file=/tmp/m.glb") return route.fulfill({ status: 200, contentType: "model/gltf-binary", headers: H, body: GLB });
    return route.fulfill({ status: 404, headers: H, body: "" });
  };
  async function start({ signedIn = true, tok = "hf_abcdefghijklmnop", viewport = { width: 1280, height: 860 } } = {}) {
    if (ctx) await ctx.close(); ctx = await br.newContext({ viewport });
    await ctx.addInitScript(([s, k]) => { try { if (sessionStorage.getItem("seeded")) return; sessionStorage.setItem("seeded", "1"); localStorage.setItem("syok3d.splash", "off"); if (k) localStorage.setItem("syok.hfToken", k); if (s) { localStorage.setItem("syok_access_token", "stand-in"); localStorage.setItem("syok_refresh_token", "r"); localStorage.setItem("syok_token_expiry", String(Date.now() + 3600e3)); localStorage.setItem("myok_base_url", "https://mine.example.test"); } } catch { /* ok */ } }, [signedIn, tok]);
    if (THREE_DIR) await ctx.route("https://cdn.jsdelivr.net/npm/three@0.186.1/**", (r) => r.fulfill({ status: 200, contentType: "text/javascript", headers: { "access-control-allow-origin": "*" }, body: fs.readFileSync(path.join(THREE_DIR, r.request().url().split("/three@0.186.1/")[1])) }));
    await ctx.route(/\/v1\//, serve); await ctx.route("https://microsoft-trellis-2.hf.space/**", space);
    const p = await ctx.newPage(); p.on("pageerror", (e) => errors.push(e.message)); p.on("dialog", (d) => d.accept()); await p.goto(URL0);
    await p.waitForFunction(() => document.querySelector("#m3Pro") && window.SyokMesh3DPro && window.SyokMesh3DSave && window.SyokMesh3DEngine && window.SyokMesh3DWords && window.SyokMesh3DShare, null, { timeout: 90000 }); await p.waitForTimeout(600); return p;
  }
  const open = (p, o) => p.evaluate((x) => window.SyokMesh3DWords.open(x), o || {}), msg = (p) => p.textContent("#m3wMsg"), shot = async (p, f) => { if (process.env.SHOTS) await p.screenshot({ path: path.join(process.env.SHOTS, f + ".png") }); };
  const draw = async (p, w) => { await p.fill("#m3wText", w); await p.click("#m3wDraw"); await p.waitForSelector("#m3wPic1", { timeout: 20000 }); }, spent = () => S.calls.filter((c) => /mesh\/own\/(jobs|setup)|tripo|tencent/.test(c));
  const THEME = { theme: { title: "Sea <img src=x onerror=window.__bad=1> life", words: "Make something that swims." } };
  try {
    reset(); let p = await start();
    PNG = await p.evaluate(() => { const c = document.createElement("canvas"); c.width = c.height = 256; const x = c.getContext("2d"); x.fillStyle = "#fff"; x.fillRect(0, 0, 256, 256); x.fillStyle = "#4a9"; x.beginPath(); x.arc(128, 128, 80, 0, 7); x.fill(); return c.toDataURL("image/png").split(",")[1]; });
    GLB = Buffer.from(await p.evaluate(async () => { const C = window.SyokMesh3DCore, g = C.boxGeom(40, 30, 60), b = new Uint8Array(await window.SyokMesh3DPro.glb(window.SyokMesh3D.api(), { parts: [C.newPart("body", g.pos, g.idx, [0.2, 0.6, 0.4])] })); let s = ""; for (const x of b) s += String.fromCharCode(x); return btoa(s); }), "base64");

    await t("the whole way: theme in large words, two free pictures, one tap, 3D, the model opens with a name, and Share is offered", async () => {
      await open(p, THEME); assert.ok((await p.textContent("#m3wTheme")).startsWith("Sea <img")); assert.strictEqual(await p.evaluate(() => document.activeElement.id), "m3wText"); await shot(p, "words-1");
      await draw(p, "make me a cute cat in a space suit"); assert.strictEqual(S.media.length, 2);
      for (const m of S.media) assert.ok(m.freeOnly === true && m.kind === "image" && m.maker === "builtin" && !("providers" in m), "only the free maker may be asked");
      assert.ok(S.calls.indexOf("GET /v1/keys/free-only") < S.calls.indexOf("POST /v1/media")); assert.strictEqual(await p.$("#m3wWays"), null, "nothing to choose before a picture is chosen");
      await p.click("#m3wPic1"); await p.waitForSelector("#m3wFree"); await shot(p, "words-2"); assert.strictEqual(S.hf.length, 0, "the picture goes nowhere before the press");
      await p.click("#m3wFree"); await p.waitForSelector("#m3wShare", { timeout: 30000 }); await shot(p, "words-3");
      const s = await p.evaluate(() => { const a = window.SyokMesh3D.api(); return [a.S.name, a.S.fileName, a.S.hist.model.parts.length, window.SyokMesh3DShare.source()]; }); assert.deepStrictEqual(s, ["Cute cat in a space suit", "ai-from-photos.glb", 1, "trellis"]);
      assert.ok(S.auth.every((x) => x === "Bearer hf_abcdefghijklmnop")); assert.strictEqual(S.joins[1].data.length, 17); assert.strictEqual(S.joins[1].data[0].path, "/tmp/cut.png"); assert.ok(!S.hf.some((x) => /hf_abc/.test(x)), "the token is never in an address");
      await p.click("#m3wShare"); await p.waitForSelector("#m3Sh"); assert.strictEqual(await p.$("#m3Words"), null); assert.strictEqual(await p.evaluate(() => window.__bad), undefined); assert.deepStrictEqual(spent(), []);
    });
    await t("today's free runs are used up: it says so, the picture stays, and nothing is opened", async () => {
      reset({ quota: true }); p = await start(); await open(p); await draw(p, "a boat"); await p.click("#m3wPic0"); await p.click("#m3wFree"); await p.waitForFunction(() => /used up for now/.test(document.getElementById("m3wMsg").textContent));
      assert.ok(await p.isVisible("#m3wPic0")); assert.ok(await p.isVisible("#m3wEngine")); assert.strictEqual(await p.evaluate(() => window.SyokMesh3D.api().S.hist), null); assert.strictEqual(await p.evaluate(() => window.__bad), undefined); await shot(p, "words-quota");
    });
    await t("own engine: the picture is handed over and the price is asked; no run is started", async () => {
      await p.click("#m3wEngine"); await p.waitForSelector("#m3enGo", { timeout: 20000 }); assert.ok(/at most US\$0\.71/.test(await p.textContent("#m3enGo"))); assert.ok(await p.isVisible("#m3enGo")); assert.strictEqual(await p.$("#m3Words"), null);
      assert.deepStrictEqual(await p.evaluate(() => Object.keys(window.SyokMesh3D.api().S.photos)), ["front"]); assert.deepStrictEqual(spent(), []); await shot(p, "words-engine");
    });
    await t("no Hugging Face token yet: Show me how leads to its one home; after pasting, the window comes back with the picture", async () => {
      reset(); p = await start({ tok: "" }); await open(p, THEME); await draw(p, "a boat"); await p.click("#m3wPic0"); assert.strictEqual(await p.$("#m3wFree"), null); await p.click("#m3wConnect");
      await p.waitForFunction(() => document.activeElement && document.activeElement.id === "m3Hf"); assert.ok(await p.isVisible("#m3Hf")); await p.fill("#m3Hf", "hf_abcdefghijklmnop"); await p.press("#m3Hf", "Tab");
      await p.waitForSelector("#m3wFree"); assert.ok(await p.isVisible("#m3wTheme")); assert.ok(/Connected/.test(await msg(p))); assert.strictEqual(await p.getAttribute("#m3wPic0", "aria-pressed"), "true");
    });
    await t("a refused token: it says so and offers to connect again", async () => { S.hfDown = 401; await p.click("#m3wFree"); await p.waitForSelector("#m3wConnect"); assert.ok(/did not accept your token/.test(await msg(p))); assert.strictEqual(await p.$("#m3wFree"), null); });
    await t("Microsoft's page is down, then works: a plain sentence, and the same press again succeeds", async () => {
      reset({ hfDown: 503 }); p = await start(); await open(p); await draw(p, "a boat"); await p.click("#m3wPic0"); await p.click("#m3wFree"); await p.waitForFunction(() => /not available right now/.test(document.getElementById("m3wMsg").textContent)); S.hfDown = 0; await p.click("#m3wFree"); await p.waitForSelector("#m3wLook", { timeout: 30000 });
      await p.click("#m3wLook"); assert.strictEqual(await p.$("#m3Words"), null);
    });
    await t("Stop while it works: nothing is opened later; Escape does not close it while busy", async () => {
      reset({ held: true }); p = await start(); await open(p); await draw(p, "a boat"); await p.click("#m3wPic0"); await p.click("#m3wFree"); await p.waitForFunction(() => document.querySelector("#m3wStop")); while (S.joins.length < 2) await p.waitForTimeout(50);
      await p.keyboard.press("Escape"); assert.ok(await p.$("#m3Words")); await p.click("#m3wStop"); await p.waitForFunction(() => /Stopped/.test(document.getElementById("m3wMsg").textContent)); await p.waitForTimeout(4500); assert.strictEqual(await p.evaluate(() => window.SyokMesh3D.api().S.hist), null);
      await p.keyboard.press("Escape"); assert.strictEqual(await p.$("#m3Words"), null);
    });
    await t("pictures: an address that can not promise free gets no request; no plan; none available; one of two is enough", async () => {
      for (const [o, re] of [[{ free: 404 }, /still updating/], [{ plan: false }, /needs a Syok plan/]]) { reset(o); p = await start(); await open(p); await p.fill("#m3wText", "a boat"); await p.press("#m3wText", "Enter"); await p.waitForFunction(() => !document.querySelector("#m3wStop") && document.getElementById("m3wMsg").className === "err"); assert.ok(re.test(await msg(p)), await msg(p)); assert.strictEqual(S.media.length, 0); }
      reset({ pic: 503 }); p = await start(); await open(p); await p.fill("#m3wText", "a boat"); await p.click("#m3wDraw"); await p.waitForFunction(() => /Nothing was charged/.test(document.getElementById("m3wMsg").textContent));
      reset({ pic: (i) => (i === 1 ? 503 : 200) }); await p.click("#m3wDraw"); await p.waitForSelector("#m3wFree"); assert.strictEqual(await p.$("#m3wPic1"), null);
      await p.fill("#m3wText", " "); await p.click("#m3wDraw"); assert.ok(/Type what you want/.test(await msg(p)));
    });
    await t("words in Chinese are put into English for the picture maker; the model keeps the person's own words", async () => { reset(); p = await start(); await open(p); await draw(p, "一只小猫"); assert.ok(/a little cat/.test(S.media[0].prompt));
      const [h, b] = S.chat[0]; assert.strictEqual(S.chat.length, 1); assert.deepStrictEqual([h["x-syok-mode"], h["x-syok-ceiling"], h["x-syok-skills"], b.privateChat], ["free", "free", "off", true], "only a free AI may be asked"); assert.ok(!S.calls.some((c) => /translate/.test(c)), "the translate route can use a paid key"); await p.click("#m3wPic0"); await p.click("#m3wFree"); await p.waitForSelector("#m3wLook", { timeout: 30000 }); assert.strictEqual(await p.evaluate(() => window.SyokMesh3D.api().S.name), "一只小猫"); });
    await t("no free AI to translate, or an address that does not promise it: the words go as they are, and nothing else is asked", async () => {
      reset({ chatDown: true }); p = await start(); await open(p); await draw(p, "一只小猫"); assert.ok(/一只小猫/.test(S.media[0].prompt)); reset({ freeChat: false }); p = await start(); await open(p); await draw(p, "一只小猫"); assert.strictEqual(S.chat.length, 0); assert.ok(!S.calls.some((c) => /translate/.test(c)));
      reset(); p = await start(); await open(p); await draw(p, "a café cat 🐱"); assert.strictEqual(S.chat.length, 0);
    });
    await t("a cut connection and a web page instead of an answer: plain sentences; Stop while the old work is being saved opens nothing; photos are not replaced without asking", async () => {
      for (const [o, re] of [[{ cut: true }, /connection was cut/], [{ html: true }, /could not be read/]]) { reset(o); p = await start(); await open(p); await draw(p, "a boat"); await p.click("#m3wPic0"); await p.click("#m3wFree"); await p.waitForFunction(() => document.getElementById("m3wMsg").className === "err"); assert.ok(re.test(await msg(p)), await msg(p)); }
      reset(); p = await start(); await p.evaluate(() => { window.SyokMesh3DPro._act("new"); const s = window.SyokMesh3DSave, f = s.flush; s.flush = async () => { window.__saving = true; await new Promise((r) => setTimeout(r, 1500)); return f(); }; }); await open(p); await draw(p, "a boat"); await p.click("#m3wPic0"); await p.click("#m3wFree"); await p.waitForFunction(() => window.__saving); await p.click("#m3wStop"); await p.waitForFunction(() => /Stopped/.test(document.getElementById("m3wMsg").textContent)); assert.strictEqual(await p.evaluate(() => window.SyokMesh3D.api().S.name), "New project");
      await p.evaluate(() => { const c = document.createElement("canvas"); c.width = c.height = 8; window.SyokMesh3D.api().S.photos = { left: { canvas: c, url: c.toDataURL() } }; window.confirm = () => { window.__asked = true; return false; }; }); await p.click("#m3wEngine"); assert.deepStrictEqual(await p.evaluate(() => [window.__asked, Object.keys(window.SyokMesh3D.api().S.photos)]), [true, ["left"]]); assert.ok(await p.$("#m3Words"));
    });
    await t("keyboard: after Draw the focus is on Stop, then on the first picture, and at the end on Share; the status line is the same element all the time", async () => {
      reset({ slow: 700 }); p = await start(); await open(p); await p.evaluate(() => { window.__m = document.getElementById("m3wMsg"); }); await p.fill("#m3wText", "a boat"); await p.press("#m3wText", "Enter"); await p.waitForSelector("#m3wStop"); const at = () => p.evaluate(() => document.activeElement.id); assert.strictEqual(await at(), "m3wStop"); await p.waitForSelector("#m3wPic0"); await p.waitForFunction(() => !document.querySelector("#m3wStop")); assert.strictEqual(await at(), "m3wPic0");
      await p.keyboard.press("Enter"); assert.strictEqual(await at(), "m3wPic0"); await p.focus("#m3wFree"); await p.keyboard.press("Enter"); await p.waitForSelector("#m3wShare", { timeout: 30000 }); assert.strictEqual(await at(), "m3wShare"); assert.ok(await p.evaluate(() => window.__m === document.getElementById("m3wMsg")));
    });
    await t("signed out: one button to sign in, which comes back to the theme; nothing is asked", async () => {
      reset(); p = await start({ signedIn: false }); S.calls.length = 0; await open(p, THEME); assert.strictEqual(await p.$("#m3wText"), null); assert.ok(/^\/app\/\?return=%2Fsyok-3d-studio/.test(await p.getAttribute("#m3wSign", "href"))); await p.evaluate(() => { document.getElementById("m3wSign").addEventListener("click", (e) => e.preventDefault()); }); await p.click("#m3wSign");
      assert.strictEqual(await p.evaluate(() => JSON.parse(sessionStorage.getItem("syok.communityJob")).do), "theme"); assert.ok(!S.calls.some((c) => /media|free-only/.test(c)));
    });
    await t("the ways in: the Generate menu, the first cards and the photo screen; typing does not press the Studio's shortcuts", async () => {
      reset(); p = await start(); await p.evaluate(() => window.SyokMesh3DPro._act("words")); await p.waitForSelector("#m3wText"); await p.keyboard.type("g r s x"); assert.strictEqual(await p.inputValue("#m3wText"), "g r s x"); await p.click("#m3wClose"); await p.click('.m3p-tile[data-act="words"]'); await p.waitForSelector("#m3wText"); await p.click("#m3wClose"); await p.evaluate(() => window.SyokMesh3DPro._go("generate")); await p.waitForSelector("#m3WordsBtn"); assert.ok(await p.isVisible("#m3WordsBtn")); await p.click("#m3WordsBtn"); assert.ok(await p.isVisible("#m3wText")); assert.strictEqual(await p.$("#m3wTheme"), null);
    });
    await t("phone, 360 wide: theme, words, both pictures and the first button fit without sideways scrolling; press targets are 34 px or more", async () => {
      reset(); p = await start({ viewport: { width: 360, height: 700 } }); await open(p, THEME); await shot(p, "words-phone-1"); await draw(p, "a mushroom house for a mouse"); await p.click("#m3wPic0"); await p.waitForTimeout(200); await shot(p, "words-phone-2");
      const r = await p.evaluate(() => { const d = document.getElementById("m3Words"), b = d.getBoundingClientRect(); return { over: d.scrollWidth - d.clientWidth, left: b.left, right: innerWidth - b.right, h: b.height, small: [...d.querySelectorAll("button,a")].filter((x) => x.getBoundingClientRect().height < 34).length }; }); assert.ok(r.over <= 0 && r.left >= 0 && r.right >= 0 && r.h <= 700 && r.small === 0, JSON.stringify(r)); assert.ok(await p.isVisible("#m3wFree"));
      S.quota = true; await p.click("#m3wFree"); await p.waitForFunction(() => /used up/.test(document.getElementById("m3wMsg").textContent)); const y = await p.evaluate(() => { const r = document.getElementById("m3wMsg").getBoundingClientRect(); return [r.top, r.bottom]; }); assert.ok(y[0] >= 0 && y[1] <= 700, "the reason is out of sight: " + y);
    });
    await t("ready now: work other people shared that really fits is offered beside the pictures; one press opens it with its credit", async () => {
      const w = (n, o) => ({ id: ("w" + n).padEnd(24, "a"), name: "Space cat", maker: { name: "Clay <b>x</b>", id: "k1" }, credit: "Space cat by Clay", picture: "/v1/community3d/m/" + ("w" + n).padEnd(24, "a") + "/picture/0", sha256: require("crypto").createHash("sha256").update(GLB).digest("hex"), match: "good", ...o });
      reset({ ready: [w(1), w(2, { name: "Moon", match: "close" })] }); p = await start(); await open(p); await draw(p, "a space cat"); await p.waitForSelector("#m3wFound button"); assert.deepStrictEqual(S.finds, ["a space cat"]); assert.strictEqual((await p.$$("#m3wFound button")).length, 1); assert.ok((await p.textContent("#m3wFound")).includes("by Clay <b>x</b>")); assert.strictEqual(S.media.length, 2); await shot(p, "words-ready");
      await p.click("#m3wFound button"); await p.waitForFunction(() => !document.querySelector("#m3Words"), null, { timeout: 20000 }); const o = await p.evaluate(() => { const x = window.SyokMesh3D.api().S; return [x.name, x.origin && x.origin.id]; }); assert.deepStrictEqual(o, ["Space cat", w(1).id]); assert.strictEqual(spent().length, 0);
    });
    await t("ready now: not for a theme, not when the community is closed or busy, and a slow answer never holds up the pictures", async () => {
      reset({ ready: [{ id: "w".repeat(24), name: "Cat", maker: { name: "A" }, match: "good" }] }); p = await start(); await open(p, THEME); await draw(p, "a cat"); await p.waitForTimeout(300); assert.deepStrictEqual(S.finds, []); assert.strictEqual(await p.$("#m3wFound"), null);
      reset({ open: false }); p = await start(); await open(p); await draw(p, "a cat"); assert.deepStrictEqual(S.finds, []);
      reset({ findDown: true }); p = await start(); await open(p); await draw(p, "a cat"); assert.strictEqual(await p.$("#m3wFound"), null); assert.ok(/Tap the one you like/.test(await msg(p)));
      reset({ findWait: 6000 }); p = await start(); await open(p); const at = Date.now(); await draw(p, "a cat"); assert.ok(Date.now() - at < 5000);
    });
    await t("no error was thrown on the page", () => assert.deepStrictEqual(errors, []));
  } finally { await br.close(); server.close(); }
  done();
})().catch((e) => { console.error(e); process.exit(1); });
