// 3D Studio — ✨ High-quality render (app/mesh3d-render.js).
// Part 1 runs in plain Node (random numbers, samplers, sequences, presets, accumulation maths).
// Part 2 runs ONE Playwright page (Chromium, real three.js from cdn.jsdelivr.net, real WebGL) and checks real pixels of a known model
// rendered small (320 × 240): not blank, shadow side darker, soft-shadow penumbra, less noise with more passes, same seed = same
// pixels, PNG has the asked-for size, transparent background, clay vs real materials, contact shadows, lighting choices, cancel,
// one pass per animation frame, and the dialog (labels, text size, Esc, Save PNG).
// Run: node test/feature-render.test.cjs      (M3_ROOT=<folder holding app/> tests another copy of the files)
const assert = require("assert"), fs = require("fs"), path = require("path"), http = require("http");
const root = process.env.M3_ROOT ? path.resolve(process.env.M3_ROOT) : path.join(__dirname, "..");
const P = require(path.join(root, "app", "mesh3d-render.js"));
let n = 0;
const ok = (name, fn) => { try { fn(); } catch (e) { console.error(" ✗", name, "—", e.message); process.exit(1); } n++; console.log(" ✓", name); };
const mean = (a) => a.reduce((s, v) => s + v, 0) / a.length;

// ------------------------------------------------------------------ Part 1: pure helpers
ok("seeded random numbers: same seed, same list; other seed, other list; all in [0,1)", () => {
  const a = P.mulberry32(42), b = P.mulberry32(42), c = P.mulberry32(43); const la = [], lb = [], lc = [];
  for (let i = 0; i < 50; i++) { la.push(a()); lb.push(b()); lc.push(c()); }
  assert.deepStrictEqual(la, lb); assert.notDeepStrictEqual(la, lc); assert.ok(la.every((v) => v >= 0 && v < 1));
});
ok("seeded random numbers are evenly spread: mean 0.5 ± 0.01 and 10 equal bins within 10% of each other (50 000 draws)", () => {
  const r = P.mulberry32(7), bins = new Array(10).fill(0); let s = 0; for (let i = 0; i < 50000; i++) { const v = r(); s += v; bins[Math.floor(v * 10)]++; }
  assert.ok(Math.abs(s / 50000 - 0.5) < 0.01, "mean " + s / 50000); assert.ok(Math.max(...bins) / Math.min(...bins) < 1.1, bins.join(","));
});
ok("cosine-weighted hemisphere: unit length, never below the horizon", () => {
  const r = P.mulberry32(3); for (let i = 0; i < 5000; i++) { const d = P.cosineHemisphere(r(), r()); assert.ok(Math.abs(Math.hypot(...d) - 1) < 1e-12 && d[1] >= 0); }
});
ok("cosine-weighted hemisphere statistics (100 000 samples): mean cosine 2/3, mean cosine² 1/2, P(cos>0.5)=3/4, sideways mean 0", () => {
  const r = P.mulberry32(11); let sy = 0, sy2 = 0, hi = 0, sx = 0, sz = 0; const N = 100000;
  for (let i = 0; i < N; i++) { const d = P.cosineHemisphere(r(), r()); sy += d[1]; sy2 += d[1] * d[1]; if (d[1] > 0.5) hi++; sx += d[0]; sz += d[2]; }
  assert.ok(Math.abs(sy / N - 2 / 3) < 0.005, "mean y " + sy / N); assert.ok(Math.abs(sy2 / N - 0.5) < 0.005, "mean y² " + sy2 / N); assert.ok(Math.abs(hi / N - 0.75) < 0.006, "P " + hi / N);
  assert.ok(Math.abs(sx / N) < 0.006 && Math.abs(sz / N) < 0.006, "sideways " + sx / N + "," + sz / N);
});
ok("area-light jitter: every point lies inside the unit disk, and the points are uniform (P(r<0.5) = 1/4, mean 0)", () => {
  const r = P.mulberry32(5); let inner = 0, sx = 0, sy = 0; const N = 100000;
  for (let i = 0; i < N; i++) { const [x, y] = P.diskSample(r(), r()); const q = Math.hypot(x, y); assert.ok(q <= 1 + 1e-12); if (q < 0.5) inner++; sx += x; sy += y; }
  assert.ok(Math.abs(inner / N - 0.25) < 0.006, "inner " + inner / N); assert.ok(Math.abs(sx / N) < 0.01 && Math.abs(sy / N) < 0.01);
});
ok("jittered light direction stays a unit vector and tilts by about the disk radius (tanR 0.1 → ≤ 5.8°)", () => {
  const d0 = P.lightDirection(40, 50), r = P.mulberry32(9); let maxAng = 0;
  for (let i = 0; i < 2000; i++) { const [dx, dy] = P.diskSample(r(), r()), d = P.jitterDirection(d0, dx, dy, 0.1); assert.ok(Math.abs(Math.hypot(...d) - 1) < 1e-12); maxAng = Math.max(maxAng, Math.acos(Math.min(1, d[0] * d0[0] + d[1] * d0[1] + d[2] * d0[2]))); }
  assert.ok(maxAng < Math.atan(0.1) + 1e-9 && maxAng > Math.atan(0.1) * 0.95, "max tilt " + maxAng);
  const up = P.jitterDirection([0, 1, 0], 0.5, 0.5, 0.1); assert.ok(Math.abs(Math.hypot(...up) - 1) < 1e-12, "straight-up light does not break");
});
ok("Halton sequence: base 2 and 3 start with the textbook values", () => {
  assert.deepStrictEqual([1, 2, 3, 4].map((i) => P.halton(i, 2)), [0.5, 0.25, 0.75, 0.125]);
  const b3 = [1, 2, 3, 4].map((i) => P.halton(i, 3)), e3 = [1 / 3, 2 / 3, 1 / 9, 4 / 9]; b3.forEach((v, i) => assert.ok(Math.abs(v - e3[i]) < 1e-15));
});
ok("Halton is low-discrepancy: 64 base-2 values hit each 1/64 slot exactly once; 256 (2,3) points fill a 4 × 4 grid evenly (12–20 per cell)", () => {
  const slots = new Set(); for (let i = 1; i <= 64; i++) slots.add(Math.floor(P.halton(i, 2) * 64)); assert.strictEqual(slots.size, 64);
  const cells = new Array(16).fill(0); for (let i = 1; i <= 256; i++) cells[Math.floor(P.halton(i, 2) * 4) * 4 + Math.floor(P.halton(i, 3) * 4)]++;
  assert.ok(Math.min(...cells) >= 12 && Math.max(...cells) <= 20, cells.join(","));
  const r = P.mulberry32(1), rc = new Array(16).fill(0); for (let i = 0; i < 256; i++) rc[Math.floor(r() * 4) * 4 + Math.floor(r() * 4)]++; assert.ok(Math.max(...cells) - Math.min(...cells) < Math.max(...rc) - Math.min(...rc), "more even than plain random");
});
ok("pass plan: same seed same plan; other seed other plan; sub-pixel offsets stay within ±½ pixel and cover the pixel; light points inside the disk; sky directions above the horizon", () => {
  const a = P.passPlan(5, 10), b = P.passPlan(5, 10), c = P.passPlan(6, 10); assert.deepStrictEqual(a, b); assert.notDeepStrictEqual(a, c);
  const xs = [], ys = []; let skyY = 0;
  for (let i = 0; i < 256; i++) { const p = P.passPlan(5, i); assert.ok(Math.abs(p.px) <= 0.5 && Math.abs(p.py) <= 0.5); assert.ok(Math.hypot(...p.disk) <= 1 + 1e-12); assert.ok(p.sky[1] >= 0 && Math.abs(Math.hypot(...p.sky) - 1) < 1e-9); xs.push(p.px); ys.push(p.py); skyY += p.sky[1]; }
  assert.ok(Math.abs(mean(xs)) < 0.02 && Math.abs(mean(ys)) < 0.02, "offsets centred"); assert.ok(Math.min(...xs) < -0.47 && Math.max(...xs) > 0.47, "covers the whole pixel");
  assert.ok(Math.abs(skyY / 256 - 2 / 3) < 0.02, "the 256 sky directions have mean cosine " + skyY / 256);
});
ok("resolution presets: 1080p, 4K and square 2048; unknown names fall back to 1080p; sizes are clamped to what the graphics card allows, keeping the shape", () => {
  assert.deepStrictEqual([P.PRESETS.hd.w, P.PRESETS.hd.h, P.PRESETS.uhd.w, P.PRESETS.uhd.h, P.PRESETS.square.w, P.PRESETS.square.h], [1920, 1080, 3840, 2160, 2048, 2048]);
  assert.deepStrictEqual(P.normalizeSettings({ size: "nope" }).size, { w: 1920, h: 1080 }); assert.deepStrictEqual(P.normalizeSettings({ size: "uhd" }).size, { w: 3840, h: 2160 });
  assert.deepStrictEqual(P.normalizeSettings({ size: { w: 320, h: 240 } }).size, { w: 320, h: 240 });
  const c = P.clampSize(3840, 2160, 2048); assert.ok(c.w === 2048 && c.h === 1152 && c.scaled); assert.strictEqual(P.clampSize(1920, 1080, 4096).scaled, false);
});
ok("quality means 16 / 64 / 256 passes; bad settings are cleaned up (unknown values fall back, exposure clamped, angle wrapped)", () => {
  assert.deepStrictEqual(["draft", "good", "best"].map((q) => P.normalizeSettings({ quality: q }).passes), [16, 64, 256]); assert.strictEqual(P.normalizeSettings({ quality: "x" }).passes, 64);
  assert.strictEqual(P.normalizeSettings({ passes: 5 }).passes, 5); const s = P.normalizeSettings({ env: "x", exposure: 99, lightAngle: -30, tone: "x", material: "x", softness: "x", shadowSize: 7 });
  assert.deepStrictEqual([s.env, s.exposure, s.lightAngle, s.tone, s.material, s.softness, s.shadowSize], ["studio", 3, 330, "aces", "real", "soft", 2048]);
  assert.deepStrictEqual(Object.keys(P.ENVS), ["studio", "outdoor", "sunset", "dark"]);
});
ok("field of view: a narrower picture keeps the side-to-side view (so nothing is cut off); a wider one keeps the up-down view", () => {
  assert.strictEqual(P.fitFov(45, 1.5, 2), 45); const f = P.fitFov(45, 2, 1); const tanH = Math.tan(45 * Math.PI / 360) * 2; assert.ok(Math.abs(Math.tan(f * Math.PI / 360) * 1 - tanH) < 1e-12 && f > 45);
});
ok("accumulation: the running average equals the plain average within 1e-9 (10 000 values), and the CPU accumulator agrees", () => {
  const r = P.mulberry32(21); const vals = []; for (let i = 0; i < 10000; i++) vals.push(r() * 7 - 3);
  let avg = 0; vals.forEach((v, i) => { avg = P.runningAverage(avg, i, v); }); assert.ok(Math.abs(avg - mean(vals)) < 1e-9, "diff " + Math.abs(avg - mean(vals)));
  const acc = new P.Accumulator(3); for (let i = 0; i < 3000; i++) acc.add([vals[i], vals[i + 1], vals[i + 2]]);
  for (let k = 0; k < 3; k++) assert.ok(Math.abs(acc.average()[k] - mean(vals.slice(k, 3000 + k))) < 1e-9);
});
ok("tone curve: ACES maps 0→0, rises, never above 1; sRGB encode of 0.5 is 0.735; exposure of +1 EV doubles", () => {
  assert.strictEqual(P.acesTone(0), 0); let prev = -1; for (let x = 0; x <= 20; x += 0.1) { const y = P.acesTone(x); assert.ok(y >= prev && y <= 1); prev = y; } assert.ok(P.acesTone(1) > 0.78 && P.acesTone(1) < 0.82);
  assert.ok(Math.abs(P.toSrgb(0.5) - 0.7354) < 1e-3); assert.strictEqual(P.exposureScale(1), 2); assert.strictEqual(P.exposureScale(-2), 0.25);
});

// ------------------------------------------------------------------ Part 2: real rendering in Chromium
let chromium; try { ({ chromium } = require("playwright")); } catch { if (process.env.REQUIRE_BROWSER) { console.error("feature-render: FAILED — Playwright is required here (REQUIRE_BROWSER is set) but is not installed."); process.exit(1); } console.log(`feature-render: ${n} Node checks passed; the browser checks were skipped (Playwright is not installed here; run locally with \`npm i playwright\`)`); process.exit(0); }
const IMPORTMAP = `<script type="importmap">{"imports":{"three":"https://cdn.jsdelivr.net/npm/three@0.186.1/build/three.module.js","three/addons/":"https://cdn.jsdelivr.net/npm/three@0.186.1/examples/jsm/"}}</script>`;
const PAGE = `<!doctype html><html><head><meta charset="utf-8">${IMPORTMAP}<style>body{margin:0;background:#07050E;color:#eee;font:13px system-ui}</style></head><body>
<script src="/app/mesh3d-ext.js"></script><script src="/app/mesh3d-render.js"></script>
<script type="module">
import * as T from "three";
window.T = T;
// a known model: a red 40 mm cube standing on y = 0 (mm, y up); the live view looks at it from the left-front, 4:3
const cube = new T.Mesh(new T.BoxGeometry(40, 40, 40), new T.MeshStandardMaterial({ color: 0xcc2020, roughness: 0.7 })); cube.position.set(0, 20, 0); cube.updateMatrixWorld(true);
window.cube = cube; window.meshes = [cube];
const cam = new T.PerspectiveCamera(55, 4 / 3, 1, 1000); cam.position.set(-70, 70, 115); cam.lookAt(-15, 12, 0); cam.updateMatrixWorld(true); window.cam = cam;
window.img = {}; window.frames = 0; const tick = () => { window.frames++; requestAnimationFrame(tick); }; requestAnimationFrame(tick);
const fast = () => Promise.resolve();
window.render = async (name, s, o) => { const S = window.SyokMesh3DRender.createSession(T, window.meshes, cam, s); try { await S.run(Object.assign({ yieldFrame: fast }, o || {})); const px = S.pixels(); window.img[name] = { w: px.width, h: px.height, d: px.data, passes: S.passes, cancelled: S.cancelled }; return { w: px.width, h: px.height, passes: S.passes, cancelled: S.cancelled, blob: await S.blob().then((b) => b.size) }; } finally { S.dispose(); } };
// luminance (0..255) of a patch around a world point, and of a pixel
window.scr = (x, y, z) => { const v = new T.Vector3(x, y, z).project(cam); return [(v.x + 1) / 2 * 320, (1 - v.y) / 2 * 240]; };
window.patch = (name, x, y, z, r = 2) => { const I = window.img[name], [cx, cy] = window.scr(x, y, z); let s = 0, c = 0; for (let j = Math.round(cy) - r; j <= Math.round(cy) + r; j++) for (let i = Math.round(cx) - r; i <= Math.round(cx) + r; i++) { if (i < 0 || j < 0 || i >= I.w || j >= I.h) throw new Error("patch off screen " + [x, y, z]); const k = (j * I.w + i) * 4; s += 0.2126 * I.d[k] + 0.7152 * I.d[k + 1] + 0.0722 * I.d[k + 2]; c++; } return s / c; };
window.rgb = (name, x, y, z, r = 2) => { const I = window.img[name], [cx, cy] = window.scr(x, y, z); const o = [0, 0, 0, 0]; let c = 0; for (let j = Math.round(cy) - r; j <= Math.round(cy) + r; j++) for (let i = Math.round(cx) - r; i <= Math.round(cx) + r; i++) { const k = (j * I.w + i) * 4; for (let q = 0; q < 4; q++) o[q] += I.d[k + q]; c++; } return o.map((v) => v / c); };
window.px = (name, i, j) => { const I = window.img[name], k = (j * I.w + i) * 4; return [I.d[k], I.d[k + 1], I.d[k + 2], I.d[k + 3]]; };
window.mse = (a, b) => { const A = window.img[a].d, B = window.img[b].d; let s = 0, c = 0; for (let k = 0; k < A.length; k += 4) { const la = 0.2126 * A[k] + 0.7152 * A[k + 1] + 0.0722 * A[k + 2], lb = 0.2126 * B[k] + 0.7152 * B[k + 1] + 0.0722 * B[k + 2]; s += (la - lb) * (la - lb); c++; } return s / c; };
window.maxDiff = (a, b) => { const A = window.img[a].d, B = window.img[b].d; let m = 0; for (let k = 0; k < A.length; k++) m = Math.max(m, Math.abs(A[k] - B[k])); return m; };
window.profile = (name, x0, x1, N) => { const o = []; for (let i = 0; i < N; i++) { const x = x0 + (x1 - x0) * i / (N - 1); o.push(window.patch(name, x, 0, 0, 1)); } return o; };
window.ready = true;
</script></body></html>`;

(async () => {
  const server = http.createServer((req, res) => {
    const url = req.url.split("?")[0]; if (url === "/") { res.setHeader("Content-Type", "text/html"); return res.end(PAGE); }
    const f = path.join(root, url); if (url.startsWith("/app/") && fs.existsSync(f) && fs.statSync(f).isFile()) { res.setHeader("Content-Type", "text/javascript"); return res.end(fs.readFileSync(f)); }
    res.statusCode = 404; res.end();
  }).listen(0);
  const origin = `http://127.0.0.1:${server.address().port}`;
  const browser = await chromium.launch({ args: ["--use-gl=angle", "--use-angle=swiftshader", "--enable-unsafe-swiftshader", "--ignore-gpu-blocklist"] });
  const ctx = await browser.newContext({ viewport: { width: 1000, height: 800 }, acceptDownloads: true }), page = await ctx.newPage();
  const errors = []; page.on("pageerror", (e) => errors.push(e.message)); page.on("console", (m) => { if (m.type() === "error") errors.push(m.text()); });
  const started = Date.now();
  const check = async (name, fn) => { try { await fn(); n++; console.log(" ✓", name); } catch (e) { console.error(" ✗", name, "—", e.message); await browser.close(); server.close(); process.exit(1); } };
  const R = (name, s, o) => page.evaluate(([a, b]) => window.render(a, Object.assign({ size: { w: 320, h: 240 }, shadowSize: 1024 }, b)), [name, s]);
  try {
    await page.goto(origin + "/"); await page.waitForFunction(() => window.ready, null, { timeout: 120000 });
    const SIDE = { lightAngle: 90 }; // the main light comes from the right (+x): the cube's shadow falls to the left, in view

    await check("the feature adds itself to the Export menu as “✨ High-quality render…” (id hq-render) through SyokMesh3DExt, once", async () => {
      const r = await page.evaluate(() => { const E = window.SyokMesh3DExt; const it = E.items.filter((i) => i.id === "hq-render"); return { n: it.length, menu: it[0] && it[0].menu, label: it[0] && it[0].label, act: typeof E.acts["hq-render"] }; });
      assert.deepStrictEqual(r, { n: 1, menu: "Export", label: "✨ High-quality render…", act: "function" });
    });

    await check("a render is not blank: lots of different brightnesses, the red cube is drawn, the page background gradient is there", async () => {
      const r = await R("base", { ...SIDE, passes: 16 }); assert.deepStrictEqual([r.w, r.h, r.passes], [320, 240, 16]);
      const v = await page.evaluate(() => { const I = window.img.base; const L = []; for (let k = 0; k < I.d.length; k += 4) L.push(0.2126 * I.d[k] + 0.7152 * I.d[k + 1] + 0.0722 * I.d[k + 2]); const m = L.reduce((a, b) => a + b, 0) / L.length, sd = Math.sqrt(L.reduce((a, b) => a + (b - m) * (b - m), 0) / L.length); const top = window.px("base", 5, 5), bot = window.px("base", 5, 235); return { sd, red: window.rgb("base", 0, 40, 0, 3), top, bot, alpha: Math.min(...Array.from({ length: 240 * 320 }, (_, i) => I.d[i * 4 + 3])) }; });
      assert.ok(v.sd > 15, "spread of brightness " + v.sd); assert.ok(v.red[0] > 100 && v.red[0] > v.red[1] * 2.5 && v.red[0] > v.red[2] * 2.5, "red top face " + v.red); assert.ok(Math.abs(v.top[0] - v.bot[0]) > 20, "gradient background top " + v.top + " bottom " + v.bot); assert.strictEqual(v.alpha, 255, "an opaque render is fully opaque");
    });

    await check("the shadow side is darker than the lit side: ground in the cube's shadow is at least 25% darker than lit ground, and the cube's side facing away from the light is at least 25% darker than its top", async () => {
      const v = await page.evaluate(() => ({ lit: window.patch("base", 45, 0, 20), shade: window.patch("base", -32, 0, 0), top: window.patch("base", 0, 40, 0, 3), away: window.patch("base", -20, 20, 0, 3) }));
      assert.ok(v.shade < v.lit * 0.75, `ground in shadow ${v.shade.toFixed(1)} vs lit ${v.lit.toFixed(1)}`); assert.ok(v.away < v.top * 0.75, `side away from the light ${v.away.toFixed(1)} vs top ${v.top.toFixed(1)}`);
    });

    await check("soft shadows: the shadow's edge is a wide gradient (penumbra) with soft light, and almost a hard step with sharp light", async () => {
      await R("soft", { ...SIDE, passes: 32, softness: "verysoft" }); await R("sharp", { ...SIDE, passes: 32, softness: "sharp" });
      const w = await page.evaluate(() => { // 74 samples along the ground, 1 mm apart, from x = -95 (lit) to x = -22 (the cube's foot); the "full shadow" level is the sharp render's plateau, used for both
        const ps = window.profile("sharp", -95, -22, 74), pf = window.profile("soft", -95, -22, 74), avg = (a) => a.reduce((x, y) => x + y, 0) / a.length, um = avg(ps.slice(47, 53));
        const width = (p) => { const lit = avg(p.slice(0, 8)), hi = lit - 0.1 * (lit - um), lo = lit - 0.9 * (lit - um); return { mm: p.filter((v) => v < hi && v > lo).length, drop: (lit - um) / lit }; }; return { soft: width(pf), sharp: width(ps) }; });
      assert.ok(w.soft.drop > 0.25 && w.sharp.drop > 0.25, "both have a real shadow " + JSON.stringify(w)); assert.ok(w.soft.mm > 4, "soft penumbra " + w.soft.mm.toFixed(1) + " mm wide"); assert.ok(w.sharp.mm < w.soft.mm / 2, `sharp ${w.sharp.mm.toFixed(1)} mm vs soft ${w.soft.mm.toFixed(1)} mm`);
    });

    await check("more passes = less noise: the difference between two renders with different seeds is at least 3 times smaller at 48 passes than at 8", async () => {
      await R("n8a", { ...SIDE, passes: 8, seed: 1 }); await R("n8b", { ...SIDE, passes: 8, seed: 2 }); await R("n48a", { ...SIDE, passes: 48, seed: 1 }); await R("n48b", { ...SIDE, passes: 48, seed: 2 });
      const m = await page.evaluate(() => ({ m8: window.mse("n8a", "n8b"), m48: window.mse("n48a", "n48b") }));
      assert.ok(m.m8 > 0, "8-pass renders really differ"); assert.ok(m.m48 * 3 <= m.m8, `variance between two renders: 8 passes ${m.m8.toFixed(3)}, 48 passes ${m.m48.toFixed(3)}`);
    });

    await check("the same settings and seed give the same picture, pixel for pixel; another seed does not", async () => {
      await R("d1", { ...SIDE, passes: 12, seed: 5 }); await R("d2", { ...SIDE, passes: 12, seed: 5 }); await R("d3", { ...SIDE, passes: 12, seed: 6 });
      const d = await page.evaluate(() => ({ same: window.maxDiff("d1", "d2"), other: window.maxDiff("d1", "d3") })); assert.strictEqual(d.same, 0, "identical"); assert.ok(d.other > 0, "a different seed changes pixels");
    });

    await check("Save PNG gives a real PNG of exactly the asked size (320 × 240 and a 200 × 300 portrait), with the PNG signature", async () => {
      const r = await page.evaluate(async () => { const out = []; for (const sz of [{ w: 320, h: 240 }, { w: 200, h: 300 }]) { const S = window.SyokMesh3DRender.createSession(window.T, window.meshes, window.cam, { size: sz, passes: 3, shadowSize: 1024 }); await S.run({ yieldFrame: () => Promise.resolve() }); const b = await S.blob(), head = new Uint8Array(await b.arrayBuffer()).slice(0, 8), bm = await createImageBitmap(b); out.push({ type: b.type, head: Array.from(head), w: bm.width, h: bm.height }); S.dispose(); } return out; });
      for (const [i, sz] of [[320, 240], [200, 300]].entries()) { assert.deepStrictEqual(r[i].head, [137, 80, 78, 71, 13, 10, 26, 10]); assert.strictEqual(r[i].type, "image/png"); assert.deepStrictEqual([r[i].w, r[i].h], sz); }
    });

    await check("transparent background: corners are see-through, the cube is solid, the ground shadow is partly see-through black; an opaque render has no see-through pixels", async () => {
      await R("tr", { ...SIDE, passes: 16, transparent: true });
      const v = await page.evaluate(() => ({ corner: window.px("tr", 3, 3), cube: window.rgb("tr", 0, 40, 0, 3), shade: window.rgb("tr", -32, 0, 0, 2), lit: window.rgb("tr", 45, 0, 20, 2) }));
      assert.strictEqual(v.corner[3], 0, "corner alpha " + v.corner[3]); assert.ok(v.cube[3] > 250 && v.cube[0] > 100, "cube " + v.cube); assert.ok(v.shade[3] > 40 && v.shade[3] < 200 && v.shade[0] < 20, "shadow " + v.shade); assert.ok(v.lit[3] < v.shade[3] * 0.4, "lit ground is much more see-through than the shadow " + v.lit);
    });

    await check("Clay turns the red cube plain grey; Real materials keep its red", async () => {
      await R("clay", { ...SIDE, passes: 8, material: "clay" });
      const v = await page.evaluate(() => ({ clay: window.rgb("clay", 0, 40, 0, 3), real: window.rgb("base", 0, 40, 0, 3) }));
      assert.ok(Math.max(...v.clay.slice(0, 3)) - Math.min(...v.clay.slice(0, 3)) < 6, "clay is grey " + v.clay); assert.ok(v.real[0] - v.real[2] > 60, "real is red " + v.real);
    });

    await check("contact shadows (ambient occlusion by accumulation): the ground right beside the cube is darker than with them off, while ground far away is unchanged", async () => {
      await R("aoOn", { ...SIDE, passes: 64, ao: true }); await R("aoOff", { ...SIDE, passes: 64, ao: false });
      const v = await page.evaluate(() => ({ nearOn: window.patch("aoOn", 0, 0, 24, 1), nearOff: window.patch("aoOff", 0, 0, 24, 1), farOn: window.patch("aoOn", 45, 0, 40, 2), farOff: window.patch("aoOff", 45, 0, 40, 2) }));
      assert.ok(v.nearOn < v.nearOff * 0.93, `next to the cube: on ${v.nearOn.toFixed(1)} vs off ${v.nearOff.toFixed(1)}`); assert.ok(Math.abs(v.farOn - v.farOff) < 3, `far ground: on ${v.farOn.toFixed(1)} vs off ${v.farOff.toFixed(1)}`);
    });

    await check("the four lightings give four different pictures; +1 exposure is brighter and −1 darker; tone mapping off differs from ACES", async () => {
      const mean = (name) => page.evaluate((nm) => { const I = window.img[nm]; let s = 0; for (let k = 0; k < I.d.length; k += 4) s += I.d[k] + I.d[k + 1] + I.d[k + 2]; return s / (I.d.length / 4) / 3; }, name);
      const bgs = []; for (const e of ["studio", "outdoor", "sunset", "dark"]) { await R("env_" + e, { ...SIDE, passes: 4, env: e }); bgs.push((await page.evaluate((nm) => window.px(nm, 5, 120), "env_" + e)).join(",")); }
      assert.strictEqual(new Set(bgs).size, 4, "background colours " + bgs.join(" | ")); assert.ok((await mean("env_dark")) < (await mean("env_studio")) * 0.6, "dark is darker");
      await R("exp+", { ...SIDE, passes: 4, exposure: 1 }); await R("exp-", { ...SIDE, passes: 4, exposure: -1 }); await R("exp0", { ...SIDE, passes: 4 }); await R("toneOff", { ...SIDE, passes: 4, tone: "off" });
      const [a, b, c] = [await mean("exp+"), await mean("exp0"), await mean("exp-")]; assert.ok(a > b && b > c, `means ${a.toFixed(1)} > ${b.toFixed(1)} > ${c.toFixed(1)}`); assert.ok(await page.evaluate(() => window.mse("exp0", "toneOff")) > 1, "tone mapping off looks different");
    });

    await check("Cancel stops early and keeps what is drawn; the page gets one animation frame per pass (never two passes in one frame)", async () => {
      const r = await page.evaluate(async () => { const cancel = { cancelled: false }, seen = []; const S = window.SyokMesh3DRender.createSession(window.T, window.meshes, window.cam, { size: { w: 160, h: 120 }, passes: 40, shadowSize: 512 }); const f0 = window.frames;
        await S.run({ cancel, onProgress: (p) => { seen.push(window.frames); if (p.pass === 6) cancel.cancelled = true; } }); const out = { passes: S.passes, cancelled: S.cancelled, framesUsed: window.frames - f0, perPass: seen.slice(1).map((f, i) => f - seen[i]), blob: (await S.blob()).size }; S.dispose(); return out; });
      assert.strictEqual(r.cancelled, true); assert.strictEqual(r.passes, 6, "stopped at pass " + r.passes); assert.ok(r.blob > 100, "the partial picture can still be saved"); assert.ok(r.perPass.every((d) => d >= 1), "frames between passes " + r.perPass); assert.ok(r.framesUsed >= 5);
    });

    await check("the dialog: labelled controls, text at most 13.5 px, Esc closes it; Start render → progress → Save PNG downloads a PNG of the chosen size", async () => {
      await page.evaluate(() => { window.__notes = []; window.__api = { S: { name: "Test model.glb" }, V: { meshes: window.meshes, camera: window.cam }, three: async () => window.T, setNote: (t, k) => window.__notes.push(t) }; window.__run = () => window.SyokMesh3DExt.acts["hq-render"](window.__api, { needModel: () => window.__api }); });
      await page.evaluate(() => window.__run()); await page.waitForSelector("#m3hq-ov"); assert.strictEqual(await page.locator("#m3hq-ov").count(), 1);
      await page.evaluate(() => window.__run()); assert.strictEqual(await page.locator("#m3hq-ov").count(), 1, "opening twice does not stack dialogs");
      const ui = await page.evaluate(() => { const d = document.querySelector(".m3hq"), ctl = [...d.querySelectorAll("select,input")]; const unlabeled = ctl.filter((c) => !(c.id && d.querySelector(`label[for="${c.id}"]`))).map((c) => c.id); const big = [...d.querySelectorAll("*")].filter((e) => e.tagName !== "H3" && e.childNodes.length && [...e.childNodes].some((x) => x.nodeType === 3 && x.textContent.trim()) && parseFloat(getComputedStyle(e).fontSize) > 13.5).map((e) => e.tagName + ":" + getComputedStyle(e).fontSize); return { n: ctl.length, unlabeled, big, bg: getComputedStyle(d).backgroundColor, text: d.textContent.includes("not a physically exact path tracer") }; });
      assert.ok(ui.n >= 11 && ui.unlabeled.length === 0, "unlabelled: " + ui.unlabeled); assert.deepStrictEqual(ui.big, [], "text over 13.5px"); assert.ok(ui.text, "says honestly what it is"); assert.strictEqual(ui.bg, "rgb(18, 14, 33)");
      await page.keyboard.press("Escape"); assert.strictEqual(await page.locator("#m3hq-ov").count(), 0, "Esc closes");
      await page.evaluate(() => { window.D = window.SyokMesh3DRender.open(window.__api, { needModel: () => window.__api }, { size: { w: 320, h: 240 }, passes: 4, shadowSize: 1024 }); });
      assert.strictEqual(await page.locator(".m3hq button:has-text('Save PNG')").isDisabled(), true, "nothing to save before rendering"); await page.click(".m3hq button.go");
      await page.waitForFunction(() => /Done: 4 passes/.test(document.querySelector(".m3hq [role=status]").textContent) && ![...document.querySelectorAll(".m3hq button")].find((b) => b.textContent === "Save PNG").disabled, null, { timeout: 60000 });
      const status = await page.textContent(".m3hq [role=status]"); assert.ok(/Done: 4 passes/.test(status), status); assert.strictEqual(await page.getAttribute(".m3hq-bar", "aria-valuenow"), "100");
      const [dl] = await Promise.all([page.waitForEvent("download"), page.click(".m3hq button:has-text('Save PNG')")]); const buf = fs.readFileSync(await dl.path());
      assert.strictEqual(dl.suggestedFilename(), "Test_model-hq.png"); assert.deepStrictEqual([...buf.subarray(0, 8)], [137, 80, 78, 71, 13, 10, 26, 10]); assert.deepStrictEqual([buf.readUInt32BE(16), buf.readUInt32BE(20)], [320, 240], "PNG header size");
      await page.keyboard.press("Escape"); assert.strictEqual(await page.locator("#m3hq-ov").count(), 0);
    });

    await check("no page errors during all of this", async () => { assert.deepStrictEqual(errors, []); });
  } finally { await browser.close(); server.close(); }
  console.log(`feature-render: all ${n} checks passed (${Math.round((Date.now() - started) / 1000)} s in the browser)`);
})().catch((e) => { console.error("feature-render: FAILED —", e && e.stack || e); process.exit(1); });
