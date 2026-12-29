// 🧊 The bridge of the standalone 3D Studio page (syok-3d-studio/bridge.js) in a real browser (Playwright + Chromium).
// The page is on the same site as the app, so it uses the app's own sign-in from the browser's storage. These checks play the Syok
// servers with fake answers (no real network, no real account) and prove the bridge behaves like the app's api():
//  - signed out: signedIn() is false, nothing is sent as Authorization, ready() resolves at once;
//  - signed in: the token goes as Authorization, /v1/me tells the personal Worker's address, personal routes go there, the rest to the router;
//  - a 401 renews the token exactly once, then the call is repeated (and a second 401 is not repeated again);
//  - a sign-in renewed in another tab is picked up; two tabs renewing at the same moment make ONE renew call (Web Lock);
//  - the way back after signing in: signInUrl() only accepts a path on this same site (starting with one "/") — never "//host", "https://…", "javascript:…".
//    (The app's own half of the way back is tested in test/app-return-to.test.cjs, and that this copy of the app's logic still matches the app
//    in test/app-bridge-same-as-app.test.cjs: both need the app page, which only the private repository has.)
// Run: node test/syok-3d-studio-bridge.test.cjs      (REQUIRE_BROWSER=1 turns "no Playwright" into a failure instead of a skip)
let chromium; try { ({ chromium } = require("playwright")); } catch { if (process.env.REQUIRE_BROWSER) { console.error("syok-3d-studio-bridge: FAILED — Playwright is required here (REQUIRE_BROWSER is set)"); process.exit(1); } console.log("syok-3d-studio-bridge: Playwright not installed — skipped"); process.exit(0); }
const fs = require("fs"), path = require("path"), assert = require("assert"), http = require("http");
const root = path.join(__dirname, "..");
const BRIDGE = fs.readFileSync(path.join(root, "syok-3d-studio", "bridge.js"), "utf8");
const ROUTER = "https://syok-ai-router.hosehmanagement.workers.dev", PERSONAL = "https://personal.test";
let checks = 0;
const ok = (c, m) => { assert.ok(c, m); checks++; };
const eq = (a, b, m) => { assert.deepStrictEqual(a, b, m); checks++; };
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

// ---- static: the bridge is publishable and has what 3D Studio's init() takes ----
{
  ok(!/(sk-[A-Za-z0-9]{10,}|api[_-]?key\s*[:=]\s*["'][A-Za-z0-9]{16,}|-----BEGIN|Bearer [A-Za-z0-9._-]{20,})/.test(BRIDGE), "no secret in the bridge (it is published in a public repository)");
  ok(!/\/app\/index\.html|import\s+.*app\//.test(BRIDGE.replace(/\/\*[\s\S]*?\*\//g, "")), "the bridge copies the app's logic, it does not import the app");
  for (const k of ["api", "apiRaw", "openSheet", "isPaid", "showToast", "loadTjs", "workerUrl", "authHeader", "signedIn", "signInUrl", "ready"]) ok(new RegExp("\\b" + k + ": " + k + "\\b").test(BRIDGE), "SyokStudioBridge." + k);
}

// ---- a little site: a page that loads the bridge, a page standing in for /app/ and one for the way back ----
const PAGE = `<!doctype html><html><head><meta charset="utf-8"><title>page</title></head><body><script src="/syok-3d-studio/bridge.js"></script></body></html>`;
const server = http.createServer((req, res) => {
  const u = req.url.split("?")[0];
  if (u === "/syok-3d-studio/bridge.js") { res.setHeader("Content-Type", "text/javascript"); return res.end(BRIDGE); }
  if (u === "/syok-3d-studio/" || u === "/" || u === "/other") { res.setHeader("Content-Type", "text/html"); return res.end(u === "/" ? PAGE : PAGE.replace("<title>page", "<title>studio")); }
  res.statusCode = 404; res.end();
});

const CORS = { "access-control-allow-origin": "*", "access-control-allow-headers": "*", "access-control-allow-methods": "*" };
/** The fake servers. `state` collects every call; `cfg` says how they answer. */
function fakeServers(ctx, cfg = {}) {
  const state = { calls: [], refreshes: 0 };
  ctx.route((u) => u.origin === ROUTER || u.origin === PERSONAL, async (route) => {
    const req = route.request();
    if (req.method() === "OPTIONS") return route.fulfill({ status: 204, headers: CORS });
    const url = new URL(req.url()), h = req.headers();
    state.calls.push({ host: url.origin, path: url.pathname + url.search, auth: h.authorization || null, method: req.method() });
    const json = (status, body) => route.fulfill({ status, headers: { ...CORS, "content-type": "application/json" }, body: JSON.stringify(body) });
    if (url.pathname === "/v1/auth/refresh") { state.refreshes++; if (cfg.refreshDelay) await sleep(cfg.refreshDelay); return json(200, { accessToken: "AT-new-" + state.refreshes, refreshToken: "RT-new-" + state.refreshes, expiresIn: 3600 }); }
    if (url.pathname === "/v1/me") return json(200, { personalWorkerUrl: cfg.noPersonal ? null : PERSONAL, isAdmin: false, entitlement: { allowed: !!cfg.paid }, user: { id: "u1" } });
    if (cfg.expire401 && url.pathname === "/v1/mesh/x" && h.authorization === "Bearer " + cfg.expire401) return json(401, { error: "unauthorized" });
    if (cfg.always401 && url.pathname === "/v1/mesh/x") return json(401, { error: "unauthorized" });
    if (url.pathname === "/v1/mesh/x") return json(200, { ok: true, host: url.origin });
    return json(200, { ok: true, host: url.origin });
  });
  return state;
}
async function open(browser, { tokens, cfg } = {}) {
  const ctx = await browser.newContext(); const state = fakeServers(ctx, cfg);
  const page = await ctx.newPage(); const errors = [];
  page.on("pageerror", (e) => errors.push(e.message));
  await page.goto(base + "/");
  await setStorage(page, tokens);
  return { ctx, page, state, errors };
}
async function setStorage(page, tokens) {
  await page.evaluate(([t, router]) => {
    localStorage.setItem("myok_base_url", router);
    for (const k of ["syok_access_token", "syok_refresh_token", "syok_token_expiry"]) localStorage.removeItem(k);
    if (t) { if (t.at) localStorage.setItem("syok_access_token", t.at); if (t.rt) localStorage.setItem("syok_refresh_token", t.rt); localStorage.setItem("syok_token_expiry", String(Date.now() + (t.ms ?? 3600e3))); }
  }, [tokens || null, ROUTER]);
}
let base;

(async () => {
  await new Promise((r) => server.listen(0, "127.0.0.1", r));
  base = "http://127.0.0.1:" + server.address().port;
  const browser = await chromium.launch();
  try {
    // 1. signed out
    {
      const { ctx, page, state, errors } = await open(browser);
      eq(await page.evaluate(() => SyokStudioBridge.signedIn()), false, "signed out: signedIn() is false");
      eq(await page.evaluate(() => Promise.race([SyokStudioBridge.ready().then(() => "ready"), new Promise((r) => setTimeout(() => r("hung"), 3000))])), "ready", "signed out: ready() resolves at once");
      eq(await page.evaluate(() => SyokStudioBridge.workerUrl()), null, "signed out: no personal Worker");
      eq(await page.evaluate(() => SyokStudioBridge.authHeader()), {}, "signed out: authHeader() is empty");
      const r = await page.evaluate(() => SyokStudioBridge.api("/v1/mesh/x", { method: "POST", body: "{}" }));
      eq(r.host, ROUTER, "signed out: a personal route goes to the router (no personal Worker known)");
      ok(state.calls.length === 1 && state.calls[0].auth === null, "signed out: api() sends no Authorization");
      ok(!state.calls.some((c) => /^\/v1\/me(\?|$)/.test(c.path)), "signed out: /v1/me is not asked");
      eq(await page.evaluate(() => SyokStudioBridge.isPaid()), true, "signed out / no account loaded: isPaid() is true (the Workers decide, as in the app)");
      eq(errors, [], "signed out: no page errors"); await ctx.close();
    }
    // 2. signed in: /v1/me, personal routes, the rest to the router
    {
      const { ctx, page, state, errors } = await open(browser, { tokens: { at: "AT-1", rt: "RT-1" } });
      eq(await page.evaluate(() => SyokStudioBridge.signedIn()), true, "signed in: signedIn() is true");
      const rr = await page.evaluate(async () => { await SyokStudioBridge.ready(); return SyokStudioBridge.workerUrl(); });
      eq(rr, PERSONAL, "signed in: /v1/me sets workerUrl");
      const me = state.calls.filter((c) => /^\/v1\/me(\?|$)/.test(c.path));
      ok(me.length === 1 && me[0].host === ROUTER && me[0].auth === "Bearer AT-1" && /sid=/.test(me[0].path), "signed in: /v1/me asked once, on the router, with the token");
      await page.evaluate(() => SyokStudioBridge.ready()); await page.evaluate(() => SyokStudioBridge.ready());
      eq(state.calls.filter((c) => /^\/v1\/me(\?|$)/.test(c.path)).length, 1, "ready() asks /v1/me only once");
      const a = await page.evaluate(() => SyokStudioBridge.api("/v1/mesh/hf/status"));
      const b = await page.evaluate(() => SyokStudioBridge.api("/v1/billing/portal"));
      eq(a.host, PERSONAL, "a personal route goes to the personal Worker"); eq(b.host, ROUTER, "a central route stays on the router");
      const last = state.calls.slice(-2);
      ok(last.every((c) => c.auth === "Bearer AT-1"), "both calls carry the token");
      const hd = await page.evaluate(() => SyokStudioBridge.authHeader());
      ok(hd.Authorization === "Bearer AT-1" && typeof hd["X-Device-Id"] === "string" && hd["X-Device-Id"].length > 8, "authHeader(): Bearer + X-Device-Id");
      eq(await page.evaluate(() => SyokStudioBridge.isPaid()), false, "isPaid() follows /v1/me entitlement");
      const raw = await page.evaluate(async () => { const r = await SyokStudioBridge.apiRaw("/v1/mesh/x"); return { status: r.status, j: await r.json() }; });
      ok(raw.status === 200 && raw.j.host === PERSONAL, "apiRaw() returns the raw response, same routing");
      eq(state.refreshes, 0, "a fresh token is not renewed"); eq(errors, [], "no page errors"); await ctx.close();
    }
    // 2b. a failing /v1/me (no personal Worker yet): ready() still resolves, calls go to the router
    {
      const { ctx, page, state } = await open(browser, { tokens: { at: "AT-1", rt: "RT-1" }, cfg: { noPersonal: true } });
      eq(await page.evaluate(async () => { await SyokStudioBridge.ready(); return SyokStudioBridge.workerUrl(); }), null, "no personal Worker: workerUrl() stays null");
      eq((await page.evaluate(() => SyokStudioBridge.api("/v1/mesh/x"))).host, ROUTER, "no personal Worker: the call goes to the router"); await ctx.close();
    }
    // 3. 401 → exactly one renew, then the call repeated
    {
      const { ctx, page, state } = await open(browser, { tokens: { at: "AT-old", rt: "RT-old" }, cfg: { expire401: "AT-old" } });
      await page.evaluate(() => SyokStudioBridge.ready());
      const r = await page.evaluate(() => SyokStudioBridge.api("/v1/mesh/x"));
      eq(r.ok, true, "401: the retried call succeeds");
      eq(state.refreshes, 1, "401: exactly one renew call");
      const xs = state.calls.filter((c) => c.path === "/v1/mesh/x");
      ok(xs.length === 2 && xs[0].auth === "Bearer AT-old" && xs[1].auth === "Bearer AT-new-1", "401: first with the old token, then once more with the new one");
      const ref = state.calls.find((c) => c.path === "/v1/auth/refresh"); ok(ref.host === ROUTER && ref.method === "POST" && ref.auth === null, "the renew goes to the router with the refresh token in its body only");
      eq(await page.evaluate(() => localStorage.getItem("syok_access_token") + "/" + localStorage.getItem("syok_refresh_token")), "AT-new-1/RT-new-1", "the new pair is stored");
      await ctx.close();
    }
    {
      const { ctx, page, state } = await open(browser, { tokens: { at: "AT-old", rt: "RT-old" }, cfg: { always401: true } });
      await page.evaluate(() => SyokStudioBridge.ready());
      const err = await page.evaluate(() => SyokStudioBridge.api("/v1/mesh/x").then(() => null, (e) => ({ status: e.status, code: e.code })));
      eq(err && err.status, 401, "a 401 that renewing does not cure is an error with status 401");
      eq(state.refreshes, 1, "…after exactly one renew");
      eq(state.calls.filter((c) => c.path === "/v1/mesh/x").length, 2, "…and exactly one retry (no loop)");
      ok(await page.evaluate(() => !!document.querySelector(".syok-toast")), "…and a sign-in toast is shown"); await ctx.close();
    }
    // 4. a token about to expire is renewed before the call; renewed in another tab → picked up; two tabs → one renew
    {
      const { ctx, page, state } = await open(browser, { tokens: { at: "AT-soon", rt: "RT-soon", ms: 60e3 } }); // 1 minute left: inside the 5 minutes "renew early" window
      await page.evaluate(() => SyokStudioBridge.api("/v1/mesh/x"));
      eq(state.refreshes, 1, "a token close to its end is renewed before the call");
      ok(state.calls.filter((c) => c.path === "/v1/mesh/x").every((c) => c.auth === "Bearer AT-new-1"), "…and the call carries the new token"); await ctx.close();
    }
    {
      const { ctx, page, state } = await open(browser, { tokens: { at: "AT-1", rt: "RT-1" } });
      await page.evaluate(() => SyokStudioBridge.ready());
      const tab2 = await ctx.newPage(); await tab2.goto(base + "/");
      await tab2.evaluate(() => { localStorage.setItem("syok_access_token", "AT-from-tab2"); localStorage.setItem("syok_refresh_token", "RT-from-tab2"); localStorage.setItem("syok_token_expiry", String(Date.now() + 3600e3)); });
      await page.evaluate(() => SyokStudioBridge.api("/v1/mesh/x"));
      eq(state.calls.filter((c) => c.path === "/v1/mesh/x").pop().auth, "Bearer AT-from-tab2", "a sign-in renewed in another tab is picked up by the next call");
      eq(state.refreshes, 0, "…without renewing again"); await ctx.close();
    }
    {
      const { ctx, page, state } = await open(browser, { tokens: { at: "AT-soon", rt: "RT-soon", ms: 60e3 }, cfg: { refreshDelay: 400, noPersonal: true } });
      const tab2 = await ctx.newPage(); await tab2.goto(base + "/");
      await Promise.all([page.evaluate(() => SyokStudioBridge.api("/v1/mesh/x")), tab2.evaluate(() => SyokStudioBridge.api("/v1/mesh/x"))]);
      eq(state.refreshes, 1, "two tabs renewing at the same moment make one renew call (Web Lock \"syok-token-refresh\")");
      const xs = state.calls.filter((c) => c.path === "/v1/mesh/x"); ok(xs.length === 2 && xs.every((c) => c.auth === "Bearer AT-new-1"), "…and both calls carry the new token"); await ctx.close();
    }
    // 4b. signed in after the page was already open in another tab: ready() learns the account
    {
      const { ctx, page } = await open(browser);
      await page.evaluate(() => SyokStudioBridge.ready());
      await setStorage(page, { at: "AT-late", rt: "RT-late" });
      eq(await page.evaluate(async () => { await SyokStudioBridge.ready(); return SyokStudioBridge.workerUrl(); }), PERSONAL, "signed in later: ready() learns the personal Worker then"); await ctx.close();
    }
    // 4b. the account's own browser database has the name the app gives it (app/scope.js nameFor)
    {
      const { ctx, page } = await open(browser);
      await page.evaluate(() => { localStorage.setItem("syok_access_token", "t"); localStorage.setItem("syok_refresh_token", "r"); localStorage.setItem("syok_token_expiry", String(Date.now() + 3600e3)); });
      const nm = (owner, first) => page.evaluate(([o, f]) => { for (const [k, v] of [["syok_owner", o], ["syok_legacy_owner", f]]) if (v === null) localStorage.removeItem(k); else localStorage.setItem(k, v); return SyokStudioBridge.dbName("syok-3d-studio"); }, [owner, first]);
      eq(await nm(null, null), "syok-3d-studio", "nobody signed in on this browser yet: the plain name");
      eq(await nm("u1", "u1"), "syok-3d-studio", "the account that used this browser first keeps the plain name");
      eq(await nm("u2", "u1"), "syok-3d-studio:u2", "another account has its own");
      eq(await nm("?", "?"), "syok-3d-studio", "an owner that is not known yet: the plain name");
      await page.evaluate(() => { for (const k of ["syok_access_token", "syok_refresh_token", "syok_token_expiry"]) localStorage.removeItem(k); });
      eq(await nm("u2", "u1"), "syok-3d-studio", "signed out: not the last account's own list");
      await ctx.close();
    }

    // 5. the way back after signing in
    {
      const { ctx, page } = await open(browser);
      eq(await page.evaluate(() => SyokStudioBridge.signInUrl()), "/app/?return=%2Fsyok-3d-studio%2F", "signInUrl() asks the app to come back to /syok-3d-studio/");
      eq(await page.evaluate(() => SyokStudioBridge.signInUrl("/syok-3d-studio/?m=abc")), "/app/?return=%2Fsyok-3d-studio%2F%3Fm%3Dabc", "…or to another path on this site");
      for (const bad of ["//evil.com", "//evil.com/x", "https://evil.com/", "http://evil.com", "javascript:alert(1)", "/\\evil.com", "\\\\evil.com", "/\u000d/x", "evil", "", "/app/", "data:text/html,x", "/.//evil.com", "/x/..//evil.com"]) {
        eq(await page.evaluate((b) => SyokStudioBridge.signInUrl(b), bad), "/app/?return=%2Fsyok-3d-studio%2F", `signInUrl(${JSON.stringify(bad)}) falls back to /syok-3d-studio/`);
        eq(await page.evaluate((b) => SyokStudioBridge.safeReturnPath(b), bad), null, `the bridge refuses ${JSON.stringify(bad)}`);
      }
      await ctx.close();
    }
  } finally { await browser.close(); server.close(); }
  console.log(`syok-3d-studio-bridge: ${checks} checks passed`);
})().catch((e) => { console.error(" ✗ " + (e && e.stack || e)); try { server.close(); } catch {} process.exit(1); });
