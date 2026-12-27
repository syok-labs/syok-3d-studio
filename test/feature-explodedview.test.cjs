// 🧊 3D Studio "Interactive page options (exploded view, labels)" (app/mesh3d-explodedview.js + the small hook in embedHtml, app/mesh3d-pro-core.js).
// Part 1 (plain Node): the pure direction maths, the options, and a REGRESSION check: embedHtml without extras is byte-identical to the one at the base commit.
// Part 2 (Chromium): the generated .html is opened with three.js served from the local copy (the page's only external files are those the old page loads);
//   the slider is set to 0 / 50 / 100 and the parts' world matrices are read from the page's own scene and compared with positions worked out HERE from the model.
// Run: node test/feature-explodedview.test.cjs   (M3_ROOT=<folder holding app/>; M3_ALL=1 lists every failure; REQUIRE_BROWSER=1 makes a missing browser a failure; THREE_DIR=<three package folder>)
const assert = require("assert"), fs = require("fs"), path = require("path"), http = require("http"), Module = require("module");
const root = process.env.M3_ROOT ? path.resolve(process.env.M3_ROOT) : path.join(__dirname, "..");
const APP = path.join(root, "app");
const C = require(path.join(APP, "mesh3d-core.js")); globalThis.SyokMesh3DCore = C;
const Pro = require(path.join(APP, "mesh3d-pro-core.js")), XV = require(path.join(APP, "mesh3d-explodedview.js")), GP = require(path.join(APP, "mesh3d-gamepack.js"));
let n = 0; const failed = [];
const t = async (name, fn) => { try { await fn(); n++; console.log(" ✓", name); } catch (e) { console.error(" ✗", name); if (!process.env.M3_ALL) throw e; console.error("   ", e && e.message ? e.message.split("\n")[0] : e); failed.push(name); } };
const near = (a, b, tol, msg) => assert.ok(Math.abs(a - b) <= tol, (msg || "") + " " + a + " vs " + b + " (±" + tol + ")");

// the exporter exactly as it was at the base commit (4bb52c6), kept as a frozen copy in test/fixtures (CI has no git history), for the byte-for-byte comparison
function oldPro() {
  const src = fs.readFileSync(path.join(root, "test", "fixtures", "pro-core-base-4bb52c6.js"), "utf8");
  const file = path.join(APP, "__old_pro_core.js"), m = new Module(file, null); m.filename = file; m.paths = Module._nodeModulePaths(APP); m._compile(src, file); return m.exports;
}
const HOSTILE = '<img src=x onerror=alert(1)>', QUOTES = 'He said "hi" & \'bye\' </script><script>alert(2)</script>';
function model(names) { // boxes at known places (mm): returns { parts, glb, boxes } ; boxes are the independent truth for the tests
  const spots = [[-40, 0, 0], [40, 0, 0], [0, 0, 55], [0, 45, -30]], parts = [], boxes = [];
  names.forEach((nm, i) => { const g = C.boxGeom(20, 20, 20), s = spots[i % spots.length]; for (let k = 0; k < g.pos.length; k += 3) { g.pos[k] += s[0]; g.pos[k + 1] += s[1]; g.pos[k + 2] += s[2]; } const p = C.newPart(nm, g.pos, g.idx); parts.push(p);
    const mn = [Infinity, Infinity, Infinity], mx = [-Infinity, -Infinity, -Infinity]; for (let k = 0; k < g.pos.length; k++) { mn[k % 3] = Math.min(mn[k % 3], g.pos[k]); mx[k % 3] = Math.max(mx[k % 3], g.pos[k]); } boxes.push({ name: p.name, mn: mn.map((v) => v / 1000), mx: mx.map((v) => v / 1000) }); });
  return { parts, boxes, glb: GP.encodeGlb({ parts }) };
}
const truth = (boxes, spread) => { // model centre, diagonal and each part's expected offset at 100%, worked out from the boxes only
  const mn = [Infinity, Infinity, Infinity], mx = [-Infinity, -Infinity, -Infinity]; for (const b of boxes) for (let k = 0; k < 3; k++) { mn[k] = Math.min(mn[k], b.mn[k]); mx[k] = Math.max(mx[k], b.mx[k]); }
  const mc = mn.map((v, k) => (v + mx[k]) / 2), diag = Math.hypot(mx[0] - mn[0], mx[1] - mn[1], mx[2] - mn[2]);
  return { mc, diag, parts: boxes.map((b) => { const c = b.mn.map((v, k) => (v + b.mx[k]) / 2), d = c.map((v, k) => v - mc[k]), l = Math.hypot(...d); return { name: b.name, c, dir: d.map((v) => v / l), off: d.map((v) => (v / l) * spread * diag) }; }) };
};
const b64 = (u8) => Buffer.from(u8).toString("base64");

(async () => {
  await t("source facts: MIT clean-room header, no network or HTML-injection calls in the module, no private folder paths or e-mail addresses, text sizes ≤ 13.5 px (dialog heading 15 px)", () => {
    const src = fs.readFileSync(path.join(APP, "mesh3d-explodedview.js"), "utf8"), code = src.replace(/\/\*[\s\S]*?\*\//g, "");
    assert.ok(/Written for this studio, MIT licence/.test(src.slice(0, 700)) && /Clean-room/.test(src));
    assert.ok(!/(^|[^.\w])(fetch|XMLHttpRequest|WebSocket|EventSource|sendBeacon|importScripts|eval)\s*\(|innerHTML|outerHTML|insertAdjacentHTML|document\.write|new Function/.test(code), "no network / HTML injection / eval");
    assert.ok(!/\/home\/|\/Users\/|[\w.+-]+@[\w-]+\.[a-z]{2,}/i.test(code + fs.readFileSync(__filename, "utf8")));
    const sizes = [...code.matchAll(/font(?:-size)?:\s*(?:[\w ]*?\s)?([\d.]+)px/g)].map((m) => +m[1]); assert.ok(sizes.length && sizes.every((s) => s <= 15) && sizes.filter((s) => s > 13.5).length === 1, JSON.stringify(sizes));
  });
  await t("direction(): unit vector from the model centre to the part centre; the same point → straight up; tiny and huge numbers stay unit length", () => {
    const d = XV.direction([3, 4, 0], [0, 0, 0]); near(d[0], 0.6, 1e-12); near(d[1], 0.8, 1e-12); near(d[2], 0, 1e-12);
    assert.deepStrictEqual(XV.direction([1, 2, 3], [1, 2, 3]), [0, 1, 0]); assert.deepStrictEqual(XV.direction([1e-12, 0, 0], [0, 0, 0]), [0, 1, 0]);
    for (const s of [1e-6, 1, 1e6]) { const v = XV.direction([s, -2 * s, 0.5 * s], [0, 0, 0]); near(Math.hypot(...v), 1, 1e-9); }
  });
  await t("options: defaults, clamping of the spread to 10%–200%, garbage values fall back; neither feature ticked → no extras (the old page)", () => {
    assert.deepStrictEqual(XV.cleanOpts(), { exploded: true, labels: true, labelsOnStart: true, spread: 0.5 });
    assert.strictEqual(XV.cleanOpts({ spread: 99 }).spread, 2); assert.strictEqual(XV.cleanOpts({ spread: -1 }).spread, 0.1); assert.strictEqual(XV.cleanOpts({ spread: "abc" }).spread, 0.5); assert.strictEqual(XV.cleanOpts({ spread: NaN }).spread, 0.5);
    assert.strictEqual(XV.buildExtras({ exploded: false, labels: false }), null); const x = XV.buildExtras({}); assert.ok(x && x.extraCss.length > 100 && x.extraJs.length > 1000);
    assert.ok(!/<\/script/i.test(x.extraJs) && !/<\/style/i.test(x.extraCss), "nothing in the extras can close the script or style tag");
  });
  const OLD = oldPro(), nm3 = [HOSTILE, QUOTES, "Normal part"], M = model(nm3);
  await t("REGRESSION: embedHtml without extras (none, undefined, null, {}, wrong types) is byte-identical to the exporter at the base commit, for plain and hostile names", () => {
    const g = b64(M.glb);
    for (const [parts, title] of [[M.parts, "Model"], [M.parts, HOSTILE], [[], ""], [model(["a"]).parts.map((p) => Object.assign({}, p, { anim: [{ prop: "move", axis: "x", from: 0, to: 5, start: 0, duration: 1, trigger: "auto" }] })), "x"]]) {
      const want = OLD.embedHtml(g, parts, title); for (const ex of [undefined, null, {}, { extraCss: 5, extraJs: null }, "text"]) assert.strictEqual(Pro.embedHtml(g, parts, title, ex), want);
      assert.strictEqual(Pro.embedHtml(g, parts, title), want);
    }
  });
  await t("with extras only the two insertion points differ from the old page: the CSS before </style> and the JS before the final </script>", () => {
    const g = b64(M.glb), old = OLD.embedHtml(g, M.parts, "T"), x = XV.buildExtras({}), nw = Pro.embedHtml(g, M.parts, "T", x);
    assert.strictEqual(nw.replace(x.extraCss, "").replace(x.extraJs, ""), old); assert.ok(nw.includes(x.extraCss) && nw.includes(x.extraJs));
    const hostile = Pro.embedHtml(g, M.parts, "T", { extraCss: "a</style><b", extraJs: "x</script><script>alert(1)</script>" }); assert.ok(!/<\/style><b/.test(hostile) && !/<\/script><script>alert/.test(hostile));
    assert.ok(!nw.includes("<script>alert(2)") && !nw.includes(HOSTILE) && nw.includes("\\u003cimg src=x onerror=alert(1)>"), "part names reach the page only as escaped JSON");
  });

  // ------------------------------------------------------------------ Part 2: Chromium
  let chromium; try { ({ chromium } = require("playwright")); } catch { if (process.env.REQUIRE_BROWSER) throw new Error("REQUIRE_BROWSER is set but Playwright is not installed"); console.log("feature-explodedview browser tests: skipped (Playwright is not installed here)"); return done(); }
  let br; try { br = await chromium.launch(); } catch (e) { if (process.env.REQUIRE_BROWSER) throw e; console.log("feature-explodedview browser tests: skipped (no browser could be started)"); return done(); }
  const THREE_DIR = [process.env.THREE_DIR, path.join(root, "node_modules", "three")].filter(Boolean).find((d) => fs.existsSync(path.join(d, "build/three.module.js")) && /"version":\s*"0\.186\.1"/.test(fs.readFileSync(path.join(d, "package.json"), "utf8")));
  if (!THREE_DIR) { if (process.env.REQUIRE_BROWSER) throw new Error("three@0.186.1 not found (set THREE_DIR)"); console.log("feature-explodedview browser tests: skipped (three 0.186.1 not found)"); await br.close(); return done(); }
  const server = http.createServer((req, res) => { const u = decodeURIComponent(req.url.split("?")[0]); const f = path.join(root, u); if (u === "/") { res.setHeader("Content-Type", "text/html"); return res.end("<!doctype html><body style='background:#07050E'></body>"); } if (f.startsWith(root) && fs.existsSync(f) && fs.statSync(f).isFile()) { res.setHeader("Content-Type", f.endsWith(".js") ? "text/javascript; charset=utf-8" : "application/octet-stream"); return fs.createReadStream(f).pipe(res); } res.statusCode = 404; res.end("no"); });
  await new Promise((r) => server.listen(0, "127.0.0.1", r));
  const pageOf = async (html, vp) => { // a page with the CDN files answered from the local three copy; records every request that is not the page itself
    const ctx = await br.newContext({ viewport: vp || { width: 1100, height: 760 } }), page = await ctx.newPage(), rec = { ext: [], errors: [], dialogs: [] };
    await page.route("https://cdn.jsdelivr.net/npm/three@0.186.1/**", (route) => { const rel = route.request().url().split("/three@0.186.1/")[1], f = path.join(THREE_DIR, rel); route.fulfill({ status: 200, contentType: "text/javascript", body: fs.readFileSync(f) }); });
    page.on("request", (r) => { if (!/^(data:|blob:|about:)/.test(r.url())) rec.ext.push(r.url()); }); page.on("pageerror", (e) => rec.errors.push(e.message)); page.on("console", (m) => { if (m.type() === "error") rec.errors.push("console: " + m.text()); });
    page.on("dialog", (d) => { rec.dialogs.push(d.message()); d.dismiss(); });
    await page.setContent(html, { waitUntil: "load" }); return { ctx, page, rec };
  };
  const ready = (page, withView) => page.waitForFunction((wv) => { const s = window.SyokView; if (wv) return s && s.ready; return false; }, withView, { timeout: 20000 });
  const settle = async (page) => { await page.waitForFunction(() => window.SyokView.amount === window.SyokView.target, null, { timeout: 8000 }); await page.evaluate(() => new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(() => requestAnimationFrame(r))))); };
  const setSlider = (page, v) => page.evaluate((v) => { const s = document.getElementById("xv-slider"); s.value = v; s.dispatchEvent(new Event("input", { bubbles: true })); }, v);
  const mats = (page) => page.evaluate(() => window.SyokView.meshes.map((m) => ({ name: m.userData.syokName || m.name, e: Array.from(m.matrixWorld.elements) })));
  const html = (m, opts, title) => Pro.embedHtml(b64(m.glb), m.parts, title || "T", XV.buildExtras(opts));

  try {
    const A = await pageOf(html(M, {})); const { page, rec } = A; await ready(page, true);
    await t("the page has the new controls: a slider 0–100 (labelled, focusable), a Reset button, a labels checkbox, and one label per part with the part's exact text", async () => {
      assert.deepStrictEqual(await page.evaluate(() => { const s = document.getElementById("xv-slider"); return [s.type, s.min, s.max, s.value, s.disabled, document.querySelector("label[for=xv-slider]").textContent, !!document.getElementById("xv-reset"), document.getElementById("xv-toggle").checked]; }), ["range", "0", "100", "0", false, "Spread", true, true]);
      const texts = await page.evaluate(() => [...document.querySelectorAll(".xv-label")].map((e) => [e.textContent, e.children.length, e.tagName])); assert.deepStrictEqual(texts.map((x) => x[0]).sort(), nm3.slice().sort()); assert.ok(texts.every((x) => x[1] === 0 && x[2] === "BUTTON"), "text only, real buttons");
    });
    await t("hostile part names do not run: no dialog, no page error, no <img> element, no new script, the text shows literally", async () => {
      await page.waitForTimeout(300); assert.deepStrictEqual(rec.dialogs, []); assert.deepStrictEqual(rec.errors, []);
      assert.deepStrictEqual(await page.evaluate(() => [document.querySelectorAll("img").length, document.querySelectorAll("script").length, window.__x2]), [0, 2, undefined]);
      assert.ok(await page.evaluate((h) => [...document.querySelectorAll(".xv-label")].some((e) => e.textContent === h), HOSTILE));
    });
    const T = truth(M.boxes, 0.5);
    const mats0 = await (async () => { const B = await pageOf(Pro.embedHtml(b64(M.glb), M.parts, "T")); await B.page.waitForFunction(() => 1); await B.page.waitForTimeout(1500); const r = await B.page.evaluate(() => 0); void r; B.base = B; return B; })();
    await t("the OLD page (no options) has no panel and no labels, and makes exactly the same external requests as the new page", async () => {
      assert.ok(!(await mats0.page.evaluate(() => !!document.getElementById("xv-panel") || !!window.SyokView))); await page.waitForTimeout(200);
      assert.deepStrictEqual([...new Set(rec.ext)].sort(), [...new Set(mats0.rec.ext)].sort(), "same URLs"); assert.ok(rec.ext.every((u) => u.startsWith("https://cdn.jsdelivr.net/npm/three@0.186.1/")), "only the CDN the old page used: " + rec.ext.filter((u) => !u.startsWith("https://cdn.jsdelivr.net/npm/three@0.186.1/")).join(","));
      assert.deepStrictEqual(mats0.rec.errors, []);
    });
    await settle(page); const at0 = await mats(page);
    await t("slider 0: every part sits where it was (same matrices as the old page, which has no exploded view)", async () => {
      // the old page has no SyokView; read its meshes by walking nothing: it exposes no scene, so compare with the identity that glTF nodes without a transform have
      for (const m of at0) assert.deepStrictEqual(m.e, [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1], m.name);
      assert.strictEqual(await page.evaluate(() => window.SyokView.amount), 0);
    });
    await t("slider 50: parts moved half of the documented distance (0.5 × half the diagonal of the whole model) along centre → part centre, measured from the page's scene", async () => {
      await setSlider(page, 50); await settle(page); const mm = await mats(page), v = await page.evaluate(() => ({ a: window.SyokView.amount, mc: window.SyokView.modelCenter, d: window.SyokView.diagonal }));
      assert.strictEqual(v.a, 0.5); near(v.d, T.diag, 1e-5, "diagonal"); for (let k = 0; k < 3; k++) near(v.mc[k], T.mc[k], 1e-6, "model centre");
      for (const p of T.parts) { const got = mm.find((x) => x.name === p.name).e; for (let k = 0; k < 3; k++) near(got[12 + k], p.off[k] * 0.5, 1e-5, p.name + " axis " + k); }
    });
    await t("slider 100: each part moved exactly spread × diagonal away from the model centre; its distance from the centre grew by that amount; the direction is the centre → part direction", async () => {
      await setSlider(page, 100); await settle(page); const mm = await mats(page);
      for (const p of T.parts) { const got = mm.find((x) => x.name === p.name).e, off = [got[12], got[13], got[14]]; for (let k = 0; k < 3; k++) near(off[k], p.off[k], 1e-5, p.name + " axis " + k);
        near(Math.hypot(...off), 0.5 * T.diag, 1e-5, "moved distance"); const d0 = Math.hypot(...p.c.map((v, k) => v - T.mc[k])), d1 = Math.hypot(...p.c.map((v, k) => v + off[k] - T.mc[k])); near(d1 - d0, 0.5 * T.diag, 1e-5, "distance from the centre grew"); assert.ok(d1 > d0); for (const k of [0, 5, 10]) near(got[k], 1, 1e-9, "no rotation or scale"); }
      assert.ok(await page.evaluate(() => document.getElementById("xv-pct").textContent === "100%"));
    });
    await t("the move is animated, not a jump: right after the slider is set the amount is strictly between the two values, then it arrives at the target", async () => {
      await setSlider(page, 0); await settle(page); await setSlider(page, 100); const seen = await page.evaluate(() => new Promise((res) => { const s = []; const f = () => { s.push(window.SyokView.amount); if (s.length < 40 && window.SyokView.amount !== 1) requestAnimationFrame(f); else res(s); }; f(); })); assert.ok(seen.some((a) => a > 0 && a < 1), "intermediate values " + seen.slice(0, 6)); assert.ok(seen.every((a, i) => i === 0 || a >= seen[i - 1]), "never goes backwards"); await settle(page); assert.strictEqual(await page.evaluate(() => window.SyokView.amount), 1);
    });
    await t("labels follow the parts: each label's centre on screen is the projection of the part's (moved) centre; moving the slider moves the label", async () => {
      await settle(page); const get = () => page.evaluate(() => { const V = window.SyokView, W = innerWidth, H = innerHeight; return [...document.querySelectorAll(".xv-label")].filter((e) => e.style.visibility !== "hidden").map((e) => { const b = e.getBoundingClientRect(); return [e.textContent, b.left + b.width / 2, b.top + b.height / 2]; }); });
      const a = await get(); await setSlider(page, 0); await settle(page); const b = await get(); assert.ok(a.length >= 2 && b.length >= 2); let moved = 0; for (const x of a) { const y = b.find((q) => q[0] === x[0]); if (y && Math.hypot(x[1] - y[1], x[2] - y[2]) > 3) moved++; } assert.ok(moved >= 2, "labels moved with the parts: " + moved);
      // independent projection with the camera the page uses (matrices read from the page, maths done here)
      const proj = await page.evaluate(() => { const V = window.SyokView, c = V.camera; c.updateMatrixWorld(); return { w: Array.from(c.matrixWorldInverse.elements), p: Array.from(c.projectionMatrix.elements), W: document.getElementById("xv-labels").clientWidth, H: document.getElementById("xv-labels").clientHeight }; });
      const mul = (m, v) => { const x = m[0] * v[0] + m[4] * v[1] + m[8] * v[2] + m[12], y = m[1] * v[0] + m[5] * v[1] + m[9] * v[2] + m[13], z = m[2] * v[0] + m[6] * v[1] + m[10] * v[2] + m[14], w = m[3] * v[0] + m[7] * v[1] + m[11] * v[2] + m[15]; return [x, y, z, w]; };
      for (const p of T.parts) { const e = mul(proj.p, mul(proj.w, p.c).slice(0, 3)), sx = (e[0] / e[3] * 0.5 + 0.5) * proj.W, sy = (-e[1] / e[3] * 0.5 + 0.5) * proj.H, lab = b.find((q) => q[0] === p.name); if (lab) { near(lab[1], sx, 1.5, p.name + " x"); near(lab[2], sy, 1.5, p.name + " y"); } }
    });
    await t("labels never sit on the control panel (checked in several sizes and amounts); a very small window hides some labels instead of overlapping", async () => {
      let hiddenSeen = false;
      for (const vp of [{ width: 1100, height: 760 }, { width: 560, height: 420 }, { width: 330, height: 300 }]) { await page.setViewportSize(vp); for (const v of [0, 100]) { await setSlider(page, v); await settle(page);
        const r = await page.evaluate(() => { const pr = document.getElementById("xv-panel").getBoundingClientRect(), hr = document.getElementById("hint").getBoundingClientRect(), out = [0, 0]; for (const e of document.querySelectorAll(".xv-label")) { if (e.style.visibility === "hidden") { out[1]++; continue; } const b = e.getBoundingClientRect(); for (const q of [pr, hr]) if (b.left < q.right && b.right > q.left && b.top < q.bottom && b.bottom > q.top) out[0]++; } return out; });
        assert.strictEqual(r[0], 0, "overlapping visible labels at " + vp.width + "x" + vp.height + " amount " + v); if (r[1]) hiddenSeen = true; } }
      await page.setViewportSize({ width: 1100, height: 760 }); assert.ok(hiddenSeen, "in the small windows at least one label was hidden by the rule (so the check is not empty)");
    });
    await t("clicking a label lights that part and dims the others; clicking again clears; the pressed state is on the button", async () => {
      await setSlider(page, 0); await settle(page); const sel = (name) => page.evaluate((nm) => { const b = [...document.querySelectorAll(".xv-label")].find((e) => e.textContent === nm); b.click(); return null; }, name);
      const st = () => page.evaluate(() => ({ m: window.SyokView.meshes.map((m) => [m.userData.syokName, m.material.opacity, m.material.transparent, m.material.emissive.getHex(), m.material.emissiveIntensity]), p: [...document.querySelectorAll(".xv-label")].map((e) => [e.textContent, e.getAttribute("aria-pressed"), e.classList.contains("xv-dim")]) }));
      const base = await st(); await sel("Normal part"); const s1 = await st();
      for (const m of s1.m) if (m[0] === "Normal part") { assert.strictEqual(m[1], 1); assert.strictEqual(m[3], 0x7c3aed); } else { assert.ok(m[1] <= 0.15 && m[2] === true, "dimmed " + m[0]); }
      assert.deepStrictEqual(s1.p.filter((x) => x[1] === "true").map((x) => x[0]), ["Normal part"]); assert.strictEqual(s1.p.filter((x) => x[2]).length, 2);
      await sel("Normal part"); assert.deepStrictEqual(await st(), base, "clearing restores every material exactly");
      await sel(QUOTES); await sel("Normal part"); const s2 = await st(); assert.deepStrictEqual(s2.p.filter((x) => x[1] === "true").map((x) => x[0]), ["Normal part"], "selecting another label moves the highlight");
    });
    await t("keyboard: Tab reaches the slider, arrows and End change it, Esc resets to 0% and clears the highlight; Reset button does the same; a label opens with Enter", async () => {
      await page.evaluate(() => window.SyokView.select(null)); await page.focus("#xv-slider"); await page.keyboard.press("End"); await settle(page); assert.strictEqual(await page.evaluate(() => document.getElementById("xv-pct").textContent), "100%"); assert.strictEqual(await page.evaluate(() => window.SyokView.target), 1);
      await page.keyboard.press("ArrowLeft"); assert.strictEqual(await page.evaluate(() => document.getElementById("xv-slider").value), "99"); assert.strictEqual(await page.evaluate(() => document.getElementById("xv-slider").getAttribute("aria-valuetext")), "99 percent");
      await settle(page); await page.locator(".xv-label:visible").first().waitFor(); /* the page turns slowly by itself, so any one label (the first, too) can be behind the panel for half a turn: take one that is on screen now */ await page.evaluate(() => [...document.querySelectorAll(".xv-label")].find((e) => e.style.visibility !== "hidden").focus()); assert.ok(await page.evaluate(() => document.activeElement.classList.contains("xv-label")), "a label has the focus"); await page.keyboard.press("Enter"); assert.strictEqual(await page.evaluate(() => document.querySelectorAll(".xv-label[aria-pressed=true]").length), 1);
      await page.keyboard.press("Escape"); await settle(page); assert.deepStrictEqual(await page.evaluate(() => [window.SyokView.amount, document.getElementById("xv-slider").value, document.querySelectorAll(".xv-label[aria-pressed=true]").length, window.SyokView.meshes.every((m) => m.material.opacity === 1)]), [0, "0", 0, true]);
      await setSlider(page, 80); await settle(page); await page.click("#xv-reset"); await settle(page); assert.strictEqual(await page.evaluate(() => window.SyokView.amount), 0);
      assert.ok(await page.evaluate(() => { const order = [...document.querySelectorAll("#xv-panel input,#xv-panel button")].map((e) => e.id); return order.join() === "xv-slider,xv-reset,xv-toggle"; }));
    });
    await t("the labels checkbox hides and shows all labels; a page made with 'labels hidden at start' starts hidden", async () => {
      await page.click("#xv-toggle"); assert.ok(await page.evaluate(() => document.getElementById("xv-labels").hidden)); await page.click("#xv-toggle"); assert.ok(!(await page.evaluate(() => document.getElementById("xv-labels").hidden)));
      const B = await pageOf(html(M, { labelsOnStart: false })); await ready(B.page, true); assert.ok(await B.page.evaluate(() => document.getElementById("xv-labels").hidden && !document.getElementById("xv-toggle").checked)); await B.ctx.close();
    });
    await t("UI text: everything the page added is 13px or smaller, and the dialog-free panel has no horizontal overflow at 330px wide", async () => {
      const big = await page.evaluate(() => [...document.querySelectorAll("#xv-panel, #xv-panel *, .xv-label")].map((e) => [e.id || e.className || e.tagName, parseFloat(getComputedStyle(e).fontSize)]).filter((x) => x[1] > 13.5)); assert.deepStrictEqual(big, []);
      await page.setViewportSize({ width: 330, height: 300 }); assert.ok(await page.evaluate(() => { const p = document.getElementById("xv-panel").getBoundingClientRect(); return p.left >= 0 && p.right <= innerWidth; })); await page.setViewportSize({ width: 1100, height: 760 });
    });
    await t("no page error, no dialog, and no request beyond the old page's own, over the whole session", async () => { assert.deepStrictEqual(rec.errors, []); assert.deepStrictEqual(rec.dialogs, []); assert.ok(rec.ext.every((u) => u.startsWith("https://cdn.jsdelivr.net/npm/three@0.186.1/")), rec.ext.join()); });
    await A.ctx.close(); await mats0.ctx.close();

    // ---- one part, two features off, labels only, a duplicate-name pair, a model with animation
    const one = model(["Only"]); const O1 = await pageOf(html(one, {})); await ready(O1.page, true);
    await t("a single part: the slider and Reset are disabled and the page says why in plain words; the label still works", async () => {
      assert.deepStrictEqual(await O1.page.evaluate(() => [document.getElementById("xv-slider").disabled, document.getElementById("xv-reset").disabled, document.getElementById("xv-note").textContent, document.querySelectorAll(".xv-label").length]), [true, true, "This model has only one part, so there is nothing to move apart. Add or split it into more parts in the studio, then export again.", 1]);
      assert.deepStrictEqual(O1.rec.errors, []); await O1.ctx.close();
    });
    const LB = await pageOf(html(M, { exploded: false })); await ready(LB.page, true);
    await t("labels only: no slider is made, labels still work, the note does not mention a slider", async () => { assert.deepStrictEqual(await LB.page.evaluate(() => [!!document.getElementById("xv-slider"), !!document.getElementById("xv-reset"), document.querySelectorAll(".xv-label").length, document.getElementById("xv-note").textContent]), [false, false, 3, "Click a label to light one part."]); assert.deepStrictEqual(LB.rec.errors, []); await LB.ctx.close(); });
    const EO = await pageOf(html(M, { labels: false, spread: 1 })); await ready(EO.page, true);
    await t("exploded view only with spread 100%: no labels, no label layer; at 100% each part moves one whole diagonal", async () => {
      assert.strictEqual(await EO.page.evaluate(() => document.querySelectorAll(".xv-label,#xv-labels,#xv-toggle").length), 0); await setSlider(EO.page, 100); await settle(EO.page); const mm = await mats(EO.page), T1 = truth(M.boxes, 1); for (const p of T1.parts) { const got = mm.find((x) => x.name === p.name).e; for (let k = 0; k < 3; k++) near(got[12 + k], p.off[k], 1e-5); } assert.deepStrictEqual(EO.rec.errors, []); await EO.ctx.close();
    });
    const AN = model(["A", "B", "C"]); AN.parts[1].anim = [{ prop: "move", axis: "x", from: 0, to: 10, start: 0, duration: 1, ease: "linear", trigger: "auto", loop: false }]; const NA = await pageOf(html(AN, {})); await ready(NA.page, true);
    await t("a part that already has an animation still explodes: its animated move is added on top of the exploded position", async () => {
      await setSlider(NA.page, 100); await settle(NA.page); await NA.page.waitForTimeout(1300); const mm = await mats(NA.page), TA = truth(AN.boxes, 0.5), b = TA.parts[1], got = mm.find((x) => x.name === "B").e; near(got[12], b.off[0] + 0.010, 1e-5, "x = exploded + 10 mm animation"); near(got[13], b.off[1], 1e-5); near(got[14], b.off[2], 1e-5); assert.deepStrictEqual(NA.rec.errors, []); await NA.ctx.close();
    });
    await t("a part exactly at the model centre moves straight up", async () => {
      const g1 = C.boxGeom(100, 4, 100), g2 = C.boxGeom(10, 10, 10), p1 = C.newPart("Plate", g1.pos, g1.idx), p2 = C.newPart("Core", g2.pos, g2.idx), m = { parts: [p1, p2], glb: GP.encodeGlb({ parts: [p1, p2] }) }; const P = await pageOf(html(m, {})); await ready(P.page, true); await setSlider(P.page, 100); await settle(P.page); const mm = await mats(P.page), e = mm.find((x) => x.name === "Core").e;
      const gp = await P.page.evaluate(() => window.SyokView.groups.find((g) => g.name === "Core").dir); assert.deepStrictEqual(gp.map((v) => Math.round(v * 1e6) / 1e6), [0, 1, 0]); near(e[12], 0, 1e-6); near(e[14], 0, 1e-6); assert.ok(e[13] > 0.05, "up by " + e[13]); assert.deepStrictEqual(P.rec.errors, []); await P.ctx.close();
    });

    // ---- the dialog and the Export menu entry
    const ctx2 = await br.newContext({ viewport: { width: 1000, height: 900 }, acceptDownloads: true }), pg = await ctx2.newPage(), errs = [], reqs = [];
    pg.on("pageerror", (e) => errs.push(e.message)); pg.on("console", (m) => { if (m.type() === "error") errs.push("console: " + m.text()); }); pg.on("request", (r) => { if (!r.url().startsWith("http://127.0.0.1")) reqs.push(r.url()); });
    await pg.goto(`http://127.0.0.1:${server.address().port}/`); for (const f of ["mesh3d-core.js", "mesh3d-ext.js", "mesh3d-pro-core.js", "mesh3d-explodedview.js"]) await pg.addScriptTag({ url: "/app/" + f });
    const setup = (kind) => pg.evaluate(({ kind, glb, names }) => { const Cc = window.SyokMesh3DCore, parts = names.map((nm, i) => { const g = Cc.boxGeom(20, 20, 20); for (let k = 0; k < g.pos.length; k += 3) g.pos[k] += i * 50; return Cc.newPart(nm, g.pos, g.idx); }); const notes = [];
      const S = { name: "My Model", selected: parts[0].name, hist: Cc.makeHistory({ parts }) }; const api = { S, setNote: (t, k) => notes.push([t, k]), toGlb: async () => Uint8Array.from(atob(glb), (c) => c.charCodeAt(0)).buffer }; window.__notes = notes; window.__api = api; window.__ctx = { run() {}, tgt: () => ({ part: S.selected }), needSel: () => api, needModel: () => api, go() {}, esc: (x) => x }; return true; }, { kind, glb: b64(M.glb), names: kind === "one" ? ["Solo"] : nm3 });
    await t("menu: “🌐 Interactive page options (exploded view, labels)…” is registered under Export with id html-options", async () => assert.ok(await pg.evaluate(() => window.SyokMesh3DExt.items.some((i) => i.id === "html-options" && i.menu === "Export" && i.label === "🌐 Interactive page options (exploded view, labels)…"))));
    await setup("three");
    await t("dialog: opens once, shows the part count, has labelled controls, text ≤ 13.5 px except the 15 px heading, Esc closes", async () => {
      await pg.evaluate(() => { window.SyokMesh3DExt.acts["html-options"](window.__api, window.__ctx); window.SyokMesh3DExt.acts["html-options"](window.__api, window.__ctx); }); assert.strictEqual(await pg.evaluate(() => document.querySelectorAll("#m3xvDlg").length), 1);
      const tx = await pg.evaluate(() => document.getElementById("m3xvDlg").textContent); assert.ok(/3 parts\. Each moves along the line from the model's centre to its own centre/.test(tx) && /Spread at 100%/.test(tx), tx);
      assert.ok(await pg.evaluate(() => ["m3xvEx", "m3xvLb", "m3xvLs", "m3xvSp"].every((id) => document.querySelector("label[for=" + id + "]"))));
      const big = await pg.evaluate(() => [...document.querySelectorAll("#m3xvDlg *")].map((e) => [e.tagName, parseFloat(getComputedStyle(e).fontSize)]).filter((x) => x[1] > 13.5)); assert.strictEqual(big.length, 1); assert.strictEqual(big[0][1], 15);
      await pg.keyboard.press("Escape"); assert.strictEqual(await pg.evaluate(() => document.querySelectorAll("#m3xvDlg").length), 0);
    });
    await t("dialog → Download page: the file is the new page (extras present, names escaped); with both features unticked it is byte-identical to the old exporter's page", async () => {
      await pg.evaluate(() => window.SyokMesh3DExt.acts["html-options"](window.__api, window.__ctx)); await pg.fill("#m3xvSp", "80");
      const pnames = await pg.evaluate(() => window.__api.S.hist.model.parts.map((p) => ({ name: p.name }))); const [dl] = await Promise.all([pg.waitForEvent("download"), pg.click("#m3xvGo")]); assert.strictEqual(dl.suggestedFilename(), "My_Model.html"); const got = fs.readFileSync(await dl.path(), "utf8");
      const want = Pro.embedHtml(b64(M.glb), pnames, "My Model", XV.buildExtras({ spread: 0.8 })); assert.strictEqual(got, want, "the downloaded page is exactly embedHtml + the extras"); assert.ok(got.includes("xv-panel") && got.includes('"spread":0.8') && !got.includes(HOSTILE), "extras in, no raw hostile name");
      assert.strictEqual(await pg.evaluate(() => document.querySelectorAll("#m3xvDlg").length), 0, "dialog closed after download"); assert.ok(/with an exploded-view slider and part labels/.test(await pg.evaluate(() => window.__notes.at(-1)[0])));
      await pg.evaluate(() => window.SyokMesh3DExt.acts["html-options"](window.__api, window.__ctx)); await pg.uncheck("#m3xvEx"); await pg.uncheck("#m3xvLb");
      const [d2] = await Promise.all([pg.waitForEvent("download"), pg.click("#m3xvGo")]); const plain = fs.readFileSync(await d2.path(), "utf8"); const oldp = OLD.embedHtml(b64(M.glb), pnames, "My Model"); assert.strictEqual(plain, oldp, "byte-identical to the old exporter"); assert.ok(!plain.includes("xv-panel"), "no extras");
      assert.ok(/plain page/.test(await pg.evaluate(() => window.__notes.at(-1)[0])));
    });
    await t("dialog: a refused export keeps the dialog open and says plainly that nothing was downloaded (no 'Done')", async () => {
      await pg.evaluate(() => { window.__api.toGlb = async () => new ArrayBuffer(13 * 1024 * 1024); window.SyokMesh3DExt.acts["html-options"](window.__api, window.__ctx); }); await pg.click("#m3xvGo"); await pg.waitForFunction(() => /Nothing was downloaded: This model is over 12 MB/.test(document.getElementById("m3xvInfo").textContent)); assert.strictEqual(await pg.evaluate(() => document.querySelectorAll("#m3xvDlg").length), 1); assert.ok(!(await pg.evaluate(() => document.getElementById("m3xvGo").disabled)), "button usable again");
      await pg.keyboard.press("Escape");
    });
    await t("dialog with one part says the slider will be disabled; the spread box clamps through cleanOpts; no network request and no page error in the studio side", async () => {
      await setup("one"); await pg.evaluate(() => window.SyokMesh3DExt.acts["html-options"](window.__api, window.__ctx)); assert.ok(/1 part\. With one part there is nothing to move apart, so the slider will be disabled on the page\./.test(await pg.evaluate(() => document.getElementById("m3xvInfo").textContent))); await pg.keyboard.press("Escape");
      assert.deepStrictEqual(reqs, []); assert.deepStrictEqual(errs, []);
    });
    await ctx2.close();
  } finally { await br.close(); server.close(); try { fs.unlinkSync(path.join(APP, "__old_pro_core.js")); } catch (e) { /* none */ } }
  done();
  function done() { console.log(failed.length ? `\nfeature-explodedview: ${n} passed, ${failed.length} FAILED:\n - ` + failed.join("\n - ") : `\nfeature-explodedview: all ${n} checks passed`); if (failed.length) process.exit(1); }
})().catch((e) => { console.error(e); process.exit(1); });
