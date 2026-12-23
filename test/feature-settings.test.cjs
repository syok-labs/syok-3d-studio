// 3D Studio — ⚙️ Advanced settings (app/mesh3d-settings.js) and how the rest of the app obeys it.
// Part 1 runs in plain Node: Space names, addresses (ports, https, no keys inside), validation, the store (risk box required,
// token kept apart and never read back), tampered storage, the connection test, and that mesh3d.js really asks the settings.
// Part 2 runs ONE Playwright page and checks the dialog: Apply stays off until the risk box is ticked, wrong input is refused with
// a red message, a good Apply is saved and clears the box again, Esc closes, Reset restores the safe defaults, text is not over 13.5 px.
// Run: node test/feature-settings.test.cjs      (M3_ROOT=<folder holding app/> tests another copy of the files)
const assert = require("assert"), fs = require("fs"), path = require("path"), http = require("http");
const root = process.env.M3_ROOT ? path.resolve(process.env.M3_ROOT) : path.join(__dirname, "..");
const P = require(path.join(root, "app", "mesh3d-settings.js"));
let n = 0;
const ok = (name, fn) => { try { fn(); } catch (e) { console.error(" ✗", name, "—", e.message); process.exit(1); } n++; console.log(" ✓", name); };
const okA = async (name, fn) => { try { await fn(); } catch (e) { console.error(" ✗", name, "—", e.message); process.exit(1); } n++; console.log(" ✓", name); };
const fake = () => { const m = {}; return { m, getItem: (k) => (k in m ? m[k] : null), setItem: (k, v) => { m[k] = String(v); }, removeItem: (k) => { delete m[k]; } }; };
const src = (f) => fs.readFileSync(path.join(root, "app", f), "utf8");

ok("Space names: name.hf.space and a pasted https address work; anything else is refused; empty means none", () => {
  assert.strictEqual(P.normalizeSpace(" My-Space.HF.space "), "my-space.hf.space");
  assert.strictEqual(P.normalizeSpace("https://my-space.hf.space/"), "my-space.hf.space");
  assert.strictEqual(P.normalizeSpace("https://my-space.hf.space/?x=1"), "my-space.hf.space");
  assert.strictEqual(P.normalizeSpace(""), ""); assert.strictEqual(P.normalizeSpace(null), "");
  for (const bad of ["evil.com", "a.hf.space.evil.com", "http://a.hf.space", "user/space", "a b.hf.space", "-.hf.space.x", "a_b.hf.space", "https://evil.com/a.hf.space"]) assert.strictEqual(P.normalizeSpace(bad), null, bad);
  assert.strictEqual(String(P.SPACE_RE), String(/^[a-z0-9-]+\.hf\.space$/), "must stay the same rule as the Worker's X-HF-Space check");
});
ok("addresses: ports are kept, a trailing slash is dropped, https only (http only for localhost), no user name, password or ?query", () => {
  assert.deepStrictEqual(P.parseEndpoint("https://my-server.example.com:8443/", "other"), { ok: true, url: "https://my-server.example.com:8443" });
  assert.strictEqual(P.parseEndpoint("https://x.example.com/api/v1/#frag", "other").url, "https://x.example.com/api/v1");
  assert.strictEqual(P.parseEndpoint("http://localhost:8000", "other").url, "http://localhost:8000");
  assert.strictEqual(P.parseEndpoint("http://127.0.0.1:8787/", "other").url, "http://127.0.0.1:8787");
  assert.strictEqual(P.parseEndpoint("", "other").url, ""); assert.strictEqual(P.parseEndpoint("   ", "modal").ok, true);
  for (const bad of ["http://example.com", "ftp://example.com", "javascript:alert(1)", "not a url", "https://u:p@example.com", "https://example.com/?key=abc", "https://example.com:99999", "http://localhost.evil.com"]) assert.strictEqual(P.parseEndpoint(bad, "other").ok, false, bad);
  assert.ok(/token box/.test(P.parseEndpoint("https://u:p@example.com", "other").error)); assert.ok(/token box/.test(P.parseEndpoint("https://example.com/?key=abc", "other").error));
});
ok("provider hosts: Modal needs .modal.run, RunPod needs api.runpod.ai, Beam and Other take any https address", () => {
  assert.strictEqual(P.parseEndpoint("https://me--app-web.us-east.modal.run", "modal").ok, true);
  assert.strictEqual(P.parseEndpoint("https://modal.run.evil.com", "modal").ok, false);
  assert.strictEqual(P.parseEndpoint("https://evilmodal.run", "modal").ok, false);
  assert.strictEqual(P.parseEndpoint("https://api.runpod.ai/v2/abc123", "runpod").ok, true);
  assert.strictEqual(P.parseEndpoint("https://api.runpod.ai.evil.com/v2/abc", "runpod").ok, false);
  assert.strictEqual(P.parseEndpoint("https://anything.example.com", "beam").ok, true);
  assert.ok(/choose “Another server”/.test(P.parseEndpoint("https://example.com", "modal").error));
});
ok("validate: a bad Space, a bad address, a missing address and a bad token each give their own message; a good form passes", () => {
  const bad = P.validate({ freeSpaces: false, spaces: { hunyuan: "nope.com", trellis: "" }, gpu: { provider: "modal", url: "https://example.com" }, token: "a b" });
  assert.deepStrictEqual(Object.keys(bad.errors).sort(), ["space-hunyuan", "token", "url"]); assert.strictEqual(bad.ok, false);
  assert.ok(P.validate({ gpu: { provider: "modal", url: "" } }).errors.url); assert.strictEqual(P.validate({ gpu: { provider: "none", url: "garbage" } }).ok, true);
  const good = P.validate({ freeSpaces: false, spaces: { hunyuan: "A.hf.space", trellis: "" }, gpu: { provider: "other", url: "https://h.example.com:9000/" }, token: "tok_12345678" });
  assert.strictEqual(good.ok, true); assert.deepStrictEqual(good.value, { freeSpaces: false, autoRepair: true, spaces: { hunyuan: "a.hf.space", trellis: "", unirig: "" }, gpu: { provider: "other", url: "https://h.example.com:9000" }, acceptedAt: "" });
});
ok("defaults are safe: free Spaces on, no custom Space, no GPU address, no token; each tool uses the Space the app used before", () => {
  const S = P.create(fake()); const g = S.get();
  assert.deepStrictEqual(g, { freeSpaces: true, autoRepair: true, spaces: { hunyuan: "", trellis: "", unirig: "" }, gpu: { provider: "none", url: "", hasToken: false }, acceptedAt: "" });
  assert.deepStrictEqual(S.hfTool("hunyuan"), { allowed: true, space: "tencent-hunyuan3d-2mv.hf.space", custom: "" });
  assert.deepStrictEqual(S.hfTool("trellis"), { allowed: true, space: "trellis-community-trellis.hf.space", custom: "" });
  assert.strictEqual(S.hfTool("nonsense").allowed, false); assert.strictEqual(S.secret(), "");
});
ok("Apply needs the risk box: without it nothing is saved; with it the settings are saved and stamped", () => {
  const st = fake(), S = P.create(st), form = { freeSpaces: false, spaces: { hunyuan: "", trellis: "" }, gpu: { provider: "none", url: "" } };
  for (const ack of [undefined, false, "true", 1, null]) { const r = S.apply(form, { ack }); assert.strictEqual(r.ok, false); assert.ok(r.errors.ack); }
  assert.deepStrictEqual(st.m, {}, "nothing may be written without the box");
  const r = S.apply(form, { ack: true }); assert.strictEqual(r.ok, true); assert.strictEqual(S.freeSpacesOn(), false); assert.ok(/^\d{4}-\d\d-\d\dT/.test(r.settings.acceptedAt));
});
ok("Free Spaces off: the free calls are refused, but a Space of your own still works and is the one used", () => {
  const S = P.create(fake()); S.apply({ freeSpaces: false, spaces: { hunyuan: "", trellis: "me-mine.hf.space" }, gpu: { provider: "none", url: "" } }, { ack: true });
  assert.strictEqual(S.hfTool("hunyuan").allowed, false);
  assert.deepStrictEqual(S.hfTool("trellis"), { allowed: true, space: "me-mine.hf.space", custom: "me-mine.hf.space" });
  S.apply({ freeSpaces: true, spaces: { hunyuan: "", trellis: "me-mine.hf.space" }, gpu: { provider: "none", url: "" } }, { ack: true }); assert.strictEqual(S.hfTool("hunyuan").allowed, true);
});
ok("the token is kept apart: never in get(), never in the settings JSON; blank keeps it, none/clear removes it, reset removes everything", () => {
  const st = fake(), S = P.create(st), f = (p, u) => ({ freeSpaces: true, spaces: {}, gpu: { provider: p, url: u } });
  assert.strictEqual(S.apply(f("modal", "https://a--b.modal.run"), { ack: true, token: "secret-token-123" }).ok, true);
  assert.strictEqual(S.get().gpu.hasToken, true); assert.ok(!JSON.stringify(S.get()).includes("secret-token-123")); assert.ok(!st.m[P.KEY].includes("secret-token-123")); assert.strictEqual(S.secret(), "secret-token-123");
  S.apply(f("modal", "https://a--b.modal.run"), { ack: true, token: "" }); assert.strictEqual(S.secret(), "secret-token-123", "a blank box keeps the saved token");
  S.apply(f("modal", "https://a--b.modal.run"), { ack: true, token: "another-token-9" }); assert.strictEqual(S.secret(), "another-token-9");
  S.apply(f("modal", "https://a--b.modal.run"), { ack: true, clearToken: true }); assert.strictEqual(S.get().gpu.hasToken, false);
  S.apply(f("modal", "https://a--b.modal.run"), { ack: true, token: "tok-tok-tok-1" }); S.apply(f("none", ""), { ack: true }); assert.strictEqual(S.secret(), "", "choosing Not used drops the token");
  S.apply(f("other", "https://h.example.com"), { ack: true, token: "tok-tok-tok-2" }); const r = S.reset(); assert.deepStrictEqual(r, P.create(fake()).get()); assert.deepStrictEqual(st.m, {});
  assert.strictEqual(S.apply(f("modal", "https://a--b.modal.run"), { ack: true, token: "x y z" }).ok, false, "a bad token is refused");
});
ok("tampered or broken storage cannot smuggle in a bad Space or address: it is dropped, the rest is kept", () => {
  const st = fake(); st.m[P.KEY] = JSON.stringify({ freeSpaces: false, spaces: { hunyuan: "evil.com", trellis: "ok-one.hf.space" }, gpu: { provider: "modal", url: "javascript:alert(1)" }, acceptedAt: "x".repeat(500) });
  const S = P.create(st), g = S.get(); assert.strictEqual(g.freeSpaces, false); assert.strictEqual(g.spaces.hunyuan, ""); assert.strictEqual(g.spaces.trellis, "ok-one.hf.space"); assert.deepStrictEqual(g.gpu, { provider: "none", url: "", hasToken: false }); assert.ok(g.acceptedAt.length <= 40);
  st.m[P.KEY] = "{not json"; assert.strictEqual(P.create(st).freeSpacesOn(), true, "broken storage falls back to the safe defaults");
  st.m[P.SKEY] = "orphan-token-1"; st.m[P.KEY] = JSON.stringify({}); assert.strictEqual(P.create(st).secret(), "", "a token with no GPU address is never handed out");
  const throwing = { getItem() { throw new Error("blocked"); }, setItem() { throw new Error("blocked"); }, removeItem() { throw new Error("blocked"); } }; const T = P.create(throwing);
  assert.strictEqual(T.freeSpacesOn(), true); assert.strictEqual(T.apply({}, { ack: true }).ok, false);
});
(async () => {
  const mk = (impl) => { const calls = []; return { calls, f: async (url, init) => { calls.push([url, init]); return impl(url, init); } }; };
  await okA("connection test: says what happened in plain words, sends the token only in the Authorization header, never echoes it", async () => {
    const tok = "very-secret-token-77"; let a = mk(() => ({ status: 200 }));
    let r = await P.testEndpoint("https://h.example.com:9000", tok, a.f); assert.strictEqual(r.ok, true); assert.ok(/answered \(200\)/.test(r.message));
    assert.strictEqual(a.calls[0][0], "https://h.example.com:9000"); assert.strictEqual(a.calls[0][1].headers.Authorization, "Bearer " + tok); assert.strictEqual(a.calls[0][1].credentials, "omit"); assert.strictEqual(a.calls[0][1].redirect, "error");
    a = mk(() => ({ status: 200 })); r = await P.testEndpoint("https://h.example.com", "", a.f); assert.deepStrictEqual(a.calls[0][1].headers, {}, "no token, no Authorization header");
    const cases = [[401, false, /refused the token/], [403, false, /refused the token/], [404, true, /reachable/], [503, false, /error \(503\)/], [302, false, /302/]];
    for (const [st, good, re] of cases) { r = await P.testEndpoint("https://h.example.com", tok, mk(() => ({ status: st })).f); assert.strictEqual(r.ok, good, String(st)); assert.ok(re.test(r.message), st + " " + r.message); assert.ok(!r.message.includes(tok)); }
    r = await P.testEndpoint("https://h.example.com", tok, mk(() => { throw new TypeError("Failed to fetch"); }).f); assert.strictEqual(r.ok, false); assert.ok(/CORS/.test(r.message)); assert.ok(!r.message.includes(tok));
    r = await P.testEndpoint("https://h.example.com", tok, mk(() => { const e = new Error("x"); e.name = "AbortError"; throw e; }).f, 3000); assert.ok(/No answer in 3 seconds/.test(r.message));
    r = await P.testEndpoint("", tok, a.f); assert.strictEqual(r.ok, false);
    r = await P.testEndpoint("https://h.example.com", tok, (u, init) => new Promise((_, rej) => init.signal.addEventListener("abort", () => { const e = new Error("a"); e.name = "AbortError"; rej(e); })), 30); assert.ok(/No answer/.test(r.message), "the timeout really aborts a hanging call");
  });
  await okA("the store's Test button uses the saved address and token", async () => {
    const S = P.create(fake()); let seen = null; S.apply({ gpu: { provider: "other", url: "https://h.example.com:9000" } }, { ack: true, token: "tok-tok-tok-3" });
    const r = await S.test(async (u, init) => { seen = [u, init.headers.Authorization]; return { status: 200 }; }); assert.strictEqual(r.ok, true); assert.deepStrictEqual(seen, ["https://h.example.com:9000", "Bearer tok-tok-tok-3"]);
    assert.strictEqual((await P.create(fake()).test(async () => ({ status: 200 }))).ok, false, "no saved address, no call");
  });
  ok("auto-repair: on by default, off only with the ticked box, kept when the token is removed, back on after Reset, junk in storage means on", () => {
    const st = fake(), S = P.create(st); assert.strictEqual(S.get().autoRepair, true);
    assert.strictEqual(S.apply({ autoRepair: false, gpu: { provider: "none", url: "" } }, { ack: false }).ok, false); assert.strictEqual(S.get().autoRepair, true, "no tick, no change");
    assert.strictEqual(S.apply({ autoRepair: false, gpu: { provider: "none", url: "" } }, { ack: true }).ok, true); assert.strictEqual(S.get().autoRepair, false);
    S.apply({ autoRepair: false, freeSpaces: true, gpu: { provider: "other", url: "https://h.example.com" } }, { ack: true, token: "tok-tok-tok-9" }); S.apply({ freeSpaces: true, autoRepair: false, spaces: {}, gpu: { provider: "other", url: "https://h.example.com" } }, { ack: true, clearToken: true }); assert.strictEqual(S.get().autoRepair, false);
    assert.strictEqual(S.reset().autoRepair, true); st.m[P.KEY] = JSON.stringify({ autoRepair: "nope" }); assert.strictEqual(P.create(st).get().autoRepair, true, "only a real false turns it off");
  });
  ok("mesh3d.js really obeys the settings: every free Hugging Face call asks hfTool first, uses the chosen Space and says why when it is off", () => {
    const m = src("mesh3d.js");
    assert.ok(/const hfTool = /.test(m)); assert.ok(m.includes('hyViews(pics) && hfTool("hunyuan").allowed')); assert.ok(m.includes('&& hfTool("trellis").allowed) { label = "TRELLIS"'));
    assert.ok(m.includes('"x-hf-space": hfTool("hunyuan").space'), "the Hunyuan call uses the chosen Space"); assert.ok(!/"x-hf-space": HY_SPACE/.test(m), "no call may still use the fixed Space");
    assert.ok(/async function generateAI[\s\S]{0,200}if \(!hfTool\("trellis"\)\.allowed\) throw new Error\(HF_OFF\)/.test(m)); assert.ok(/async function generateHunyuanMV[\s\S]{0,60}if \(!hfTool\("hunyuan"\)\.allowed\) throw new Error\(HF_OFF\)/.test(m));
    assert.ok(m.includes('hfTool("trellis").custom ? { "x-hf-space": hfTool("trellis").custom }'), "TRELLIS only sends a Space header when you set your own (the Worker's default is the free one)");
    assert.ok(m.includes('S.sheetId === id && hfTool("trellis").allowed'), "the fall back from Hunyuan to TRELLIS also respects the switch");
    assert.strictEqual((m.match(/\/v1\/mesh\/hf\//g) || []).length, 2, "only these two functions call Hugging Face; a third one would need the same guard");
    const list = m.match(/const files = \[([^\]]+)\]/)[1]; assert.ok(list.indexOf("mesh3d-settings.js") > list.indexOf("mesh3d-ext.js") && list.indexOf("mesh3d-settings.js") < list.indexOf("mesh3d-pro.js"), "loaded after the extension hook and before the menus are built");
    assert.strictEqual(P.OFF_MSG.replace(/ \(Settings.*?\)/, ""), m.match(/const HF_OFF = "([^"]+)"/)[1].replace(/ \(Settings.*?\)/, ""), "same sentence in both places");
    const pro = src("mesh3d-pro.js"); assert.ok(pro.includes('["Settings", []]')); assert.ok(pro.includes("MENUS.filter((m) => m[1].length).map("), "an empty menu is never drawn");
    const Ext = require(path.join(root, "app", "mesh3d-ext.js")); assert.ok(Ext);
  });

  // ------------------------------------------------------------------ Part 2: the dialog in Chromium
  let chromium; try { ({ chromium } = require("playwright")); } catch { if (process.env.REQUIRE_BROWSER) { console.error("feature-settings: FAILED — Playwright is required here (REQUIRE_BROWSER is set) but is not installed."); process.exit(1); } console.log(`feature-settings: ${n} checks passed (browser part skipped: Playwright not installed)`); return; }
  const PAGE = `<!doctype html><html><head><meta charset="utf-8"><style>body{margin:0;background:#07050E;color:#eee;font:13px system-ui}</style></head><body><script src="/app/mesh3d-ext.js"></script><script src="/app/mesh3d-settings.js"></script></body></html>`;
  const server = http.createServer((req, res) => {
    const url = req.url.split("?")[0]; if (url === "/") { res.setHeader("Content-Type", "text/html"); return res.end(PAGE); }
    const f = path.join(root, url); if (url.startsWith("/app/") && fs.existsSync(f) && fs.statSync(f).isFile()) { res.setHeader("Content-Type", "text/javascript"); return res.end(fs.readFileSync(f)); }
    res.statusCode = 404; res.end();
  }).listen(0);
  const browser = await chromium.launch(), ctx = await browser.newContext({ viewport: { width: 900, height: 900 } }), page = await ctx.newPage();
  const errors = []; page.on("pageerror", (e) => errors.push(e.message)); page.on("console", (m) => { if (m.type() === "error") errors.push(m.text()); });
  const check = async (name, fn) => { try { await fn(); n++; console.log(" ✓", name); } catch (e) { console.error(" ✗", name, "—", e.message); await browser.close(); server.close(); process.exit(1); } };
  await page.goto(`http://127.0.0.1:${server.address().port}/`);
  const stored = () => page.evaluate((k) => localStorage.getItem(k), P.KEY), tokenKey = () => page.evaluate((k) => localStorage.getItem(k), P.SKEY), txt = (id) => page.locator("#" + id).innerText();

  await check("the Settings → Advanced settings item is registered through the extension hook", async () => {
    const it = await page.evaluate(() => window.SyokMesh3DExt.items.filter((i) => i.id === "advanced-settings")); assert.deepStrictEqual(it, [{ id: "advanced-settings", menu: "Settings", label: "⚙️ Advanced settings…" }]);
  });
  await check("the dialog opens with the safe defaults, Apply is off, the token box hides what is typed, a second open does nothing", async () => {
    await page.evaluate(() => window.SyokMesh3DExt.acts["advanced-settings"]({ setNote() {} })); await page.waitForSelector("#m3as-ov");
    assert.strictEqual(await page.locator("#m3as-free").isChecked(), true); assert.strictEqual(await page.locator("#m3as-apply").isDisabled(), true); assert.strictEqual(await page.locator("#m3as-ack").isChecked(), false);
    assert.strictEqual(await page.locator("#m3as-tok").getAttribute("type"), "password"); assert.strictEqual(await page.locator("#m3as-url").isDisabled(), true, "no address box while “Not used”");
    await page.evaluate(() => window.SyokMesh3DExt.acts["advanced-settings"]({})); assert.strictEqual(await page.locator(".m3as-ov").count(), 1);
    assert.strictEqual(await page.locator("#m3as-ov [role=dialog]").getAttribute("aria-modal"), "true"); assert.ok(/Advanced settings/.test(await page.locator("#m3as-ov [role=dialog]").getAttribute("aria-label")));
    assert.ok((await txt("m3as-ov")).includes("Workspace → Connectors"), "API and MCP point to the main app's connectors");
  });
  await check("no text in the dialog is bigger than 13.5 px (headings 15 px)", async () => {
    const big = await page.evaluate(() => [...document.querySelectorAll("#m3as-ov *")].filter((e) => e.childNodes.length && [...e.childNodes].some((c) => c.nodeType === 3 && c.textContent.trim())).map((e) => [e.tagName, parseFloat(getComputedStyle(e).fontSize)]).filter(([t, s]) => s > (t === "H3" ? 15.01 : 13.5)));
    assert.deepStrictEqual(big, []);
  });
  await check("the risk box gates Apply, and its wording names the cost risk", async () => {
    assert.ok((await txt("m3as-ov")).includes("I understand the risks, including that cloud GPU use can spend my credits or tokens, and I am willing to bear the consequences."));
    await page.check("#m3as-ack"); assert.strictEqual(await page.locator("#m3as-apply").isDisabled(), false); await page.uncheck("#m3as-ack"); assert.strictEqual(await page.locator("#m3as-apply").isDisabled(), true);
  });
  await check("a wrong Space and a wrong address are refused with red messages next to the box, and nothing is saved", async () => {
    await page.fill("#m3as-sp-hunyuan", "evil.com"); await page.selectOption("#m3as-prov", "modal"); await page.fill("#m3as-url", "https://example.com/?key=1"); await page.check("#m3as-ack"); await page.click("#m3as-apply");
    assert.ok(/name\.hf\.space/.test(await txt("m3as-sp-hunyuan-err"))); assert.ok(/after “\?”|token box/.test(await txt("m3as-url-err"))); assert.ok(/Not applied/.test(await txt("m3as-status"))); assert.strictEqual(await stored(), null);
  });
  await check("a good form is applied: Free Spaces off, own Space and Modal address saved, token kept apart, the box clears again", async () => {
    await page.fill("#m3as-sp-hunyuan", "https://my-hy.hf.space/"); await page.uncheck("#m3as-free"); await page.fill("#m3as-url", "https://me--app.us-east.modal.run/"); await page.fill("#m3as-tok", "sup3r-secret-tok");
    await page.check("#m3as-ack"); await page.click("#m3as-apply");
    const s = JSON.parse(await stored()); assert.strictEqual(s.freeSpaces, false); assert.strictEqual(s.spaces.hunyuan, "my-hy.hf.space"); assert.deepStrictEqual(s.gpu, { provider: "modal", url: "https://me--app.us-east.modal.run" });
    assert.ok(!(await stored()).includes("sup3r-secret-tok")); assert.strictEqual(await tokenKey(), "sup3r-secret-tok");
    assert.ok(/Applied\. Free Spaces are OFF/.test(await txt("m3as-status"))); assert.strictEqual(await page.locator("#m3as-ack").isChecked(), false); assert.strictEqual(await page.locator("#m3as-apply").isDisabled(), true);
    assert.strictEqual(await page.locator("#m3as-tok").inputValue(), ""); assert.ok(!(await page.locator("#m3as-ov").innerText()).includes("sup3r-secret-tok"), "the token is never shown again");
    assert.deepStrictEqual(await page.evaluate(() => [window.SyokMesh3DSettings.hfTool("hunyuan"), window.SyokMesh3DSettings.hfTool("trellis").allowed]), [{ allowed: true, space: "my-hy.hf.space", custom: "my-hy.hf.space" }, false]);
  });
  await check("Esc closes the dialog; reopening shows the saved values without the token; Test reports a plain message", async () => {
    await page.keyboard.press("Escape"); assert.strictEqual(await page.locator("#m3as-ov").count(), 0);
    await page.evaluate(() => window.SyokMesh3DExt.acts["advanced-settings"]({ setNote() {} })); await page.waitForSelector("#m3as-ov");
    assert.strictEqual(await page.locator("#m3as-free").isChecked(), false); assert.strictEqual(await page.locator("#m3as-url").inputValue(), "https://me--app.us-east.modal.run"); assert.strictEqual(await page.locator("#m3as-tok").inputValue(), "");
    assert.ok(/Saved/.test(await page.locator("#m3as-tok").getAttribute("placeholder")));
    await page.evaluate(() => { window.__calls = []; window.fetch = async (u, i) => { window.__calls.push([u, i.headers && i.headers.Authorization]); return { status: 200 }; }; });
    await page.click("#m3as-test"); await page.waitForFunction(() => /answered/.test(document.getElementById("m3as-status").textContent));
    assert.deepStrictEqual(await page.evaluate(() => window.__calls), [["https://me--app.us-east.modal.run", "Bearer sup3r-secret-tok"]]);
  });
  await check("Remove saved token and Reset to safe defaults both work without the risk box", async () => {
    await page.click("#m3as-tokclear"); assert.strictEqual(await tokenKey(), null); assert.ok(/token was removed/.test(await txt("m3as-status")));
    await page.click("#m3as-reset"); assert.strictEqual(await stored(), null); assert.strictEqual(await page.locator("#m3as-free").isChecked(), true); assert.strictEqual(await page.locator("#m3as-prov").inputValue(), "none"); assert.strictEqual(await page.locator("#m3as-url").inputValue(), "");
    assert.deepStrictEqual(await page.evaluate(() => window.SyokMesh3DSettings.hfTool("hunyuan")), { allowed: true, space: "tencent-hunyuan3d-2mv.hf.space", custom: "" });
  });
  await check("no page errors", async () => { assert.deepStrictEqual(errors, []); });
  await browser.close(); server.close();
  console.log(`feature-settings: ${n} checks passed`);
})();
