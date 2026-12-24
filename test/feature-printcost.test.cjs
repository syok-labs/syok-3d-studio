// 💰 3D Studio "Print cost and time" (app/mesh3d-printcost.js). Part 1 (plain Node): the arithmetic on synthetic shapes with KNOWN volumes (cube 20 mm, sphere r 10 mm,
// cylinder, a T made of two boxes), refusals, range, settings. Part 2 (Chromium): the dialog opens from the Tools registry item and its numbers change with the fields.
// Run: node test/feature-printcost.test.cjs   (M3_ROOT=<folder holding app/> tests another copy; REQUIRE_BROWSER=1 makes a missing browser a failure; M3_ALL=1 lists every failure)
const assert = require("assert"), fs = require("fs"), path = require("path"), http = require("http"), cp = require("child_process");
const root = process.env.M3_ROOT ? path.resolve(process.env.M3_ROOT) : path.join(__dirname, "..");
const APP = path.join(root, "app");
const C = require(path.join(APP, "mesh3d-core.js")); globalThis.SyokMesh3DCore = C;
const Pro = require(path.join(APP, "mesh3d-pro-core.js")), PC = require(path.join(APP, "mesh3d-printcost.js"));
let n = 0; const failed = [];
const t = async (name, fn) => { try { await fn(); n++; console.log(" ✓", name); } catch (e) { console.error(" ✗", name); if (!process.env.M3_ALL) throw e; console.error("   ", e && e.message ? e.message : e); failed.push(name); } };
const near = (a, b, tol, msg) => assert.ok(Math.abs(a - b) <= tol, `${msg || ""} expected ${b} ±${tol}, got ${a}`);
const rel = (a, b, r, msg) => assert.ok(Math.abs(a - b) <= Math.abs(b) * r, `${msg || ""} expected ${b} within ${r * 100}%, got ${a}`);
const box = (name, sx, sy, sz, y0) => { const g = C.boxGeom(sx, sy, sz); for (let i = 1; i < g.pos.length; i += 3) g.pos[i] += y0 + sy / 2; return C.newPart(name, g.pos, g.idx); };
const cube = () => box("cube", 20, 20, 20, 0);
const ball = () => { const g = C.sphereGeom(10, 96); for (let i = 1; i < g.pos.length; i += 3) g.pos[i] += 10; return C.newPart("ball", g.pos, g.idx); };
const can = () => { const g = C.cylinderGeom(10, 10, 30, 128); for (let i = 1; i < g.pos.length; i += 3) g.pos[i] += 15; return C.newPart("can", g.pos, g.idx); };
const T = () => [box("stem", 10, 20, 10, 0), box("bar", 40, 10, 10, 20)];
const Tone = () => { const m = Pro.csg(T()[0], T()[1], "union"); return C.newPart("T", m.pos, m.idx); }; // the same T as ONE closed solid
const est = (parts, o) => { const r = PC.estimate(Array.isArray(parts) ? parts : [parts], o); assert.ok(r.ok, r.error); return r; };
const memStore = () => { const m = new Map(); return { getItem: (k) => (m.has(k) ? m.get(k) : null), setItem: (k, v) => m.set(k, String(v)), keys: () => [...m.keys()], m }; };

(async () => {
  await t("the studio loads the feature: mesh3d.js lists mesh3d-printcost.js; the only change to that file is that one added name", () => {
    const m = fs.readFileSync(path.join(APP, "mesh3d.js"), "utf8"); assert.ok(m.includes('"mesh3d-printcost.js"') && m.indexOf('"mesh3d-printcost.js"') > m.indexOf('"mesh3d-pro-core.js"') && m.indexOf('"mesh3d-printcost.js"') < m.indexOf('"mesh3d-pro.js"'));
    try { const old = cp.execSync("git show HEAD~0:app/mesh3d.js", { cwd: root, stdio: ["ignore", "pipe", "ignore"] }).toString(); if (!old.includes('"mesh3d-printcost.js"')) assert.strictEqual(m.replace('"mesh3d-printcost.js", ', ""), old); } catch (e) { if (e.name === "AssertionError") throw e; /* not a git checkout */ }
  });
  await t("known shapes: the cube is 8,000 mm³ with 2,400 mm² of surface; the sphere is within 1% of 4/3·π·r³; the cylinder within 1% of π·r²·h (the shared volume code)", () => {
    near(Pro.volumeOf(cube()), 8000, 1e-3); near(Pro.areaOf(cube()), 2400, 1e-3); rel(Math.abs(Pro.volumeOf(ball())), (4 / 3) * Math.PI * 1000, 0.01); rel(Math.abs(Pro.volumeOf(can())), Math.PI * 100 * 30, 0.01);
    near(est(cube(), {}).solidVolume, 8000, 1e-3); rel(est(ball(), {}).solidVolume, (4 / 3) * Math.PI * 1000, 0.01); rel(est(can(), {}).solidVolume, Math.PI * 3000, 0.01);
  });
  await t("mass = volume × density, exactly, for every material preset (100% infill so all the volume is plastic): PLA 1.24, PETG 1.27, ABS 1.04, TPU 1.21, resin 1.10", () => {
    const want = { pla: 1.24, petg: 1.27, abs: 1.04, tpu: 1.21, resin: 1.10 };
    for (const k of Object.keys(want)) { assert.strictEqual(PC.MATERIALS[k].density, want[k]); const r = est(cube(), { type: k === "resin" ? "resin" : "fdm", infill: 100, density: want[k] }); assert.strictEqual(r.mass, (r.solidVolume / 1000) * want[k]); near(r.mass, 8 * want[k], 1e-9, k); }
  });
  await t("a different density typed by the user is used as typed", () => { near(est(cube(), { infill: 100, density: 2.5 }).mass, 20, 1e-9); });
  await t("shell + infill never exceeds the solid volume, over 60 combinations of walls, layers, infill, nozzle and scale on the cube, ball and can", () => {
    let k = 0; for (const p of [cube(), ball(), can()]) for (const walls of [0, 1, 2, 5, 20]) for (const tb of [0, 4, 50]) for (const inf of [0, 15, 100]) for (const sc of [10, 100, 300]) { if (k++ % 3) continue; const r = est(p, { walls, topBottom: tb, infill: inf, scale: sc, nozzle: 0.8, layer: 0.3 }); assert.ok(r.partVolume <= r.solidVolume + 1e-9 && r.shellVolume + r.infillVolume <= r.solidVolume * (1 + 1e-12), JSON.stringify([walls, tb, inf, sc, r.shellVolume, r.infillVolume, r.solidVolume])); assert.ok(r.shellVolume >= 0 && r.infillVolume >= 0); }
    assert.ok(k > 60);
  });
  await t("100% infill equals the solid (cube, ball, can) and 0% infill equals the shell alone", () => {
    for (const p of [cube(), ball(), can()]) { const full = est(p, { infill: 100 }); assert.strictEqual(full.partVolume, full.solidVolume); const none = est(p, { infill: 0 }); near(none.partVolume, none.shellVolume, 1e-9); assert.ok(none.partVolume < full.partVolume); }
  });
  await t("the cube with the default settings matches the stated arithmetic worked out by hand: shell 1,920 mm³ (flat 800 mm² × 0.8 + sides 1,600 mm² × 0.8), infill 912, part 2,832, 100 layers", () => {
    const r = est(cube(), {}); near(r.shellVolume, 1920, 1e-6); near(r.infillVolume, 0.15 * (8000 - 1920), 1e-6); near(r.partVolume, 2832, 1e-6); assert.strictEqual(r.layers, 100); near(r.mass, 2.832 * 1.24, 1e-9);
  });
  await t("a very thin plate: walls cannot take more than the solid (shell capped, infill 0)", () => { const r = est(box("plate", 20, 0.5, 20, 0), { walls: 20, topBottom: 50 }); assert.strictEqual(r.shellVolume, r.solidVolume); assert.strictEqual(r.infillVolume, 0); assert.strictEqual(r.partVolume, r.solidVolume); });
  await t("cost = mass in kg × price per kg (price 25 → 9.92 g of PLA at 100% infill costs 0.248); empty price gives no cost, never 0", () => {
    const r = est(cube(), { infill: 100, price: 25 }); near(r.cost, (r.mass / 1000) * 25, 1e-12); near(r.cost, 0.248, 1e-9); assert.strictEqual(est(cube(), { price: "" }).cost, null); assert.strictEqual(est(cube(), {}).cost, null); assert.strictEqual(est(cube(), { price: 0 }).cost, 0);
    near(est(cube(), { infill: 100, price: "25" }).cost, 0.248, 1e-9);
  });
  await t("scale 200% gives 8 times the volume (and 4 times the surface, twice the height); 50% gives one eighth", () => {
    const a = est(cube(), { infill: 100 }), b = est(cube(), { infill: 100, scale: 200 }), c = est(cube(), { infill: 100, scale: 50 }); near(b.solidVolume, 8 * a.solidVolume, 1e-6); near(b.mass, 8 * a.mass, 1e-9); near(c.solidVolume, a.solidVolume / 8, 1e-9); near(b.height, 40, 1e-9); assert.strictEqual(b.layers, 200);
    const x = est(ball(), { infill: 100 }), y = est(ball(), { infill: 100, scale: 200 }); near(y.solidVolume / x.solidVolume, 8, 1e-9);
    const p = est(cube(), {}), q = est(cube(), { scale: 200 }); near(q.shellVolume / p.shellVolume, 4, 0.2, "shell grows about 4×, not 8×, because the walls stay the same thickness"); assert.ok(q.partVolume > p.partVolume * 3.5);
  });
  await t("support: zero for a cube, a cylinder standing on its end, and the 'none' choice; positive for a T made as ONE solid (the bar underside 40 × 10 minus the 10 × 10 stem = 300 mm² × 20 mm high × 15% = 900 mm³); the sphere's lower curve needs some", () => {
    assert.strictEqual(est(cube(), { support: "estimate" }).supportVolume, 0); assert.strictEqual(est(can(), { support: "estimate" }).supportVolume, 0); assert.strictEqual(est(Tone(), { support: "none" }).supportVolume, 0);
    const r = est(Tone(), { support: "estimate" }); near(r.supportVolume, 900, 1e-3); near(r.overhangArea, 300, 1e-3); const base = est(Tone(), { support: "none" }); near(r.materialVolume - base.materialVolume, 900, 1e-3); assert.ok(r.mass > base.mass && r.seconds > base.seconds);
    const b = est(ball(), { support: "estimate" }); assert.ok(b.supportVolume > 0 && b.overhangArea > 0, "ball support " + b.supportVolume);
  });
  await t("support follows the scale: the one-piece T at 200% needs 8 times the support volume (7,200 mm³)", () => { near(est(Tone(), { support: "estimate", scale: 200 }).supportVolume, 8 * 900, 1e-3); });
  await t("the T as TWO parts (bar resting on the stem): the part of the bar underside that sits on the stem is not counted — support is positive but less than the 1,200 mm³ of a bar hanging free", () => { const r = est(T(), { support: "estimate" }); assert.ok(r.supportVolume > 0 && r.supportVolume < 1200 - 1, "support " + r.supportVolume); assert.ok(r.supportVolume >= 900 - 1e-6, "at least the free part, 900: " + r.supportVolume); });
  await t("a T standing on the bed upside down (a bar on the floor with a stem on top, two parts) needs no support: the stem rests on the bar", () => { const r = est([box("bar", 40, 10, 10, 0), box("stem", 10, 20, 10, 10)], { support: "estimate" }); assert.strictEqual(r.supportVolume, 0); });
  await t("several parts add up: the T's total solid volume is stem 2,000 + bar 4,000 = 6,000 mm³; one part alone gives only its own", () => {
    const r = est(T(), {}); near(r.solidVolume, 6000, 1e-6); assert.strictEqual(r.parts.length, 2); near(est(T()[0], {}).solidVolume, 2000, 1e-6); near(r.height, 30, 1e-9);
  });
  await t("an inside-out cube (all triangles flipped) gives the same volume as the normal one", () => { const c = cube(), idx = Uint32Array.from(c.idx); for (let k = 0; k < idx.length; k += 3) { const x = idx[k + 1]; idx[k + 1] = idx[k + 2]; idx[k + 2] = x; } assert.ok(Pro.volumeOf({ pos: c.pos, idx }) < 0); near(est(Object.assign({}, c, { idx }), {}).solidVolume, 8000, 1e-3); });
  await t("FDM time for the cube is exactly material ÷ flow + layers × 2 s = 2,832 ÷ (0.4 × 0.2 × 50 = 4 mm³/s) + 100 × 2 = 908 s; double the speed → shorter; thinner nozzle → longer", () => {
    const r = est(cube(), {}); near(r.flow, 4, 1e-12); near(r.seconds, 908, 1e-6); assert.strictEqual(PC.LAYER_OVERHEAD_S, 2); const f = est(cube(), { speed: 100 }); near(f.seconds, 2832 / 8 + 200, 1e-6); assert.ok(f.seconds < r.seconds); assert.ok(est(cube(), { nozzle: 0.2 }).seconds > r.seconds);
  });
  await t("the flow limit: at 500 mm/s the flow stays at 15 mm³/s and the dialog data says so; below it, it is not capped", () => { const r = est(cube(), { speed: 500 }); assert.strictEqual(r.flow, 15); assert.ok(r.flowCapped); assert.ok(!est(cube(), {}).flowCapped); near(r.seconds, 2832 / 15 + 200, 1e-6); });
  await t("print time grows with the size (scale 200% takes more than 4× the 100% time less overhead) and with infill", () => { const a = est(cube(), {}), b = est(cube(), { scale: 200 }); assert.ok(b.seconds > 4 * a.seconds); assert.ok(est(cube(), { infill: 60 }).seconds > a.seconds); });
  await t("layer count = ceil(height ÷ layer height): 20 mm at 0.2 → 100, at 0.3 → 67, at 0.05 → 400", () => { assert.strictEqual(est(cube(), { layer: 0.2 }).layers, 100); assert.strictEqual(est(cube(), { layer: 0.3 }).layers, 67); assert.strictEqual(est(cube(), { layer: 0.05 }).layers, 400); });
  await t("resin: solid (infill ignored), time = layers × seconds per layer = 400 × 8 = 3,200 s for the cube at 0.05 mm", () => {
    const r = est(cube(), { type: "resin", density: 1.1, layer: 0.05, resinSec: 8, infill: 5 }); assert.strictEqual(r.partVolume, r.solidVolume); near(r.partVolume, 8000, 1e-6); assert.strictEqual(r.seconds, 3200); near(r.mass, 8.8, 1e-9); assert.strictEqual(est(cube(), { type: "resin", density: 1.1, layer: 0.05, resinSec: 10 }).seconds, 4000);
  });
  await t("the range: every figure is shown from 30% less to 30% more (mass, cost, time), low < middle < high, and never a single exact figure", () => {
    const r = est(cube(), { price: 30 }); assert.strictEqual(PC.RANGE, 0.3); for (const k of ["mass", "cost", "seconds"]) { const g = r.range[k]; near(g.low, 0.7 * g.mid, 1e-12 * g.mid + 1e-15); near(g.high, 1.3 * g.mid, 1e-12 * g.mid + 1e-15); assert.ok(g.low < g.mid && g.mid < g.high, k); }
    assert.strictEqual(est(cube(), {}).range.cost, null);
  });
  await t("refused: an open surface (a cube missing one triangle) in plain words that point to Tools > Check and repair, naming the part; closed parts next to it do not hide it", () => {
    const c = cube(), idx = c.idx.slice(0, c.idx.length - 3), open = Object.assign({}, c, { name: "holey", idx }); const r = PC.estimate([open], {}); assert.strictEqual(r.ok, false); assert.ok(/Not watertight/.test(r.error) && /“holey”/.test(r.error) && /Tools > Check and repair/.test(r.error), r.error);
    const r2 = PC.estimate([cube(), open], {}); assert.strictEqual(r2.ok, false); assert.ok(/“holey”/.test(r2.error) && !/“cube”/.test(r2.error));
  });
  await t("refused: no part, a part with no volume (two triangles back to back), a part with a not-a-number point", () => {
    assert.ok(!PC.estimate([], {}).ok && /no part/i.test(PC.estimate([], {}).error)); const flat = C.newPart("flat", Float32Array.from([0, 0, 0, 1, 0, 0, 0, 0, 1]), Uint32Array.from([0, 1, 2, 0, 2, 1])); const r = PC.estimate([flat], {}); assert.ok(!r.ok && /no volume/.test(r.error), r.error);
    const bad = cube(); bad.pos[4] = NaN; const r2 = PC.estimate([bad], {}); assert.ok(!r2.ok && /not a number/.test(r2.error), r2.error);
  });
  await t("refused, not silently fixed: every out-of-range or unreadable input is rejected with the field's name (layer 0, nozzle 5, infill 101, speed −1, scale 0, scale 5000, density 0, walls 21, seconds 0, price −3, price abc)", () => {
    const bad = [[{ layer: 0 }, /Layer height/], [{ nozzle: 5 }, /Nozzle width/], [{ infill: 101 }, /Infill/], [{ speed: -1 }, /Print speed/], [{ scale: 0 }, /Scale/], [{ scale: 5000 }, /Scale/], [{ density: 0 }, /Density/], [{ walls: 21 }, /Wall count/], [{ type: "resin", resinSec: 0 }, /Seconds per layer/], [{ price: -3 }, /Price/], [{ price: "abc" }, /Price/], [{ layer: "" }, /Layer height/], [{ infill: "x" }, /Infill/]];
    for (const [o, re] of bad) { const r = PC.estimate([cube()], o); assert.strictEqual(r.ok, false, JSON.stringify(o)); assert.ok(re.test(r.error), r.error); }
    assert.ok(PC.estimate([cube()], { infill: 0, walls: 0, topBottom: 0 }).ok, "edges of the allowed range work");
  });
  await t("resin ignores the filament-only fields (a blank nozzle does not matter) and filament ignores seconds per layer", () => { assert.ok(PC.estimate([cube()], { type: "resin", nozzle: "", walls: "", speed: "" }).ok); assert.ok(PC.estimate([cube()], { type: "fdm", resinSec: "" }).ok); });
  await t("text helpers: times, grams, money with the user's own currency symbol", () => {
    assert.strictEqual(PC.fmtTime(30), "1 min"); assert.strictEqual(PC.fmtTime(3600), "1 h"); assert.strictEqual(PC.fmtTime(5400), "1 h 30 min"); assert.strictEqual(PC.fmtTime(NaN), "—"); assert.strictEqual(PC.fmtGrams(9.92), "9.9 g"); assert.strictEqual(PC.fmtGrams(1500), "1.50 kg"); assert.strictEqual(PC.fmtMoney(0.248, "RM"), "RM0.25"); assert.strictEqual(PC.fmtMoney(12.5, "€"), "€12.5"); assert.strictEqual(PC.fmtMoney(1234, ""), "1,234");
    assert.strictEqual(est(cube(), { price: 10, currency: "RM" }).currency, "RM"); assert.strictEqual(est(cube(), { currency: "abcdefghijklmnop" }).currency.length, 8);
  });
  await t("settings are remembered: save then load gives the same values; prices and densities are kept per material; only one storage key is written", () => {
    const st = memStore(), s = PC.loadSettings(st); assert.deepStrictEqual(s.prices, {}); assert.strictEqual(s.price, ""); Object.assign(s, { material: "petg", type: "fdm", density: 1.3, currency: "RM", infill: 40, layer: 0.28, support: "estimate", scale: 150 }); s.prices.petg = "75"; s.densities.petg = 1.3; assert.ok(PC.saveSettings(s, st));
    assert.deepStrictEqual(st.keys(), [PC.KEY]); const b = PC.loadSettings(st); assert.strictEqual(b.material, "petg"); assert.strictEqual(b.currency, "RM"); assert.strictEqual(b.infill, 40); assert.strictEqual(b.layer, 0.28); assert.strictEqual(b.support, "estimate"); assert.strictEqual(b.scale, 150); assert.strictEqual(b.prices.petg, "75"); assert.strictEqual(b.densities.petg, 1.3);
    assert.deepStrictEqual(Object.keys(JSON.parse(st.m.get(PC.KEY))).sort(), Object.keys(PC.DEFAULTS).sort());
  });
  await t("settings never break the tool: damaged JSON, a wrong shape, a storage that throws on read or write, or no storage at all → defaults or false, no exception", () => {
    const d = PC.DEFAULTS; for (const raw of ["{not json", "[1,2]", "null", '"x"', '{"material":"gold","prices":5,"densities":{"pla":{"a":1}}}']) { const st = memStore(); st.m.set(PC.KEY, raw); const s = PC.loadSettings(st); assert.strictEqual(s.material, "pla"); assert.strictEqual(s.nozzle, d.nozzle); assert.deepStrictEqual(s.prices, {}); assert.deepStrictEqual(s.densities, {}); }
    const boom = { getItem() { throw new Error("blocked"); }, setItem() { throw new Error("full"); } }; assert.strictEqual(PC.loadSettings(boom).material, "pla"); assert.strictEqual(PC.saveSettings(PC.loadSettings(boom), boom), false); assert.strictEqual(PC.saveSettings({}, null), false);
  });
  await t("the loaded defaults are the beginner defaults from the brief: nozzle 0.4, layer 0.2, 2 walls, 4 top/bottom layers, 15% infill, 50 mm/s, no support, 100%, empty prices", () => {
    const d = PC.loadSettings(memStore()); assert.deepStrictEqual([d.nozzle, d.layer, d.walls, d.topBottom, d.infill, d.speed, d.support, d.scale, d.price, d.material], [0.4, 0.2, 2, 4, 15, 50, "none", 100, "", "pla"]); assert.deepStrictEqual(d.prices, {});
  });
  await t("source hygiene: no network calls, no keys, localStorage only inside try/catch for the one key, no personal names, text sizes ≤ 13.5 px (headings 15 px)", () => {
    const src = fs.readFileSync(path.join(APP, "mesh3d-printcost.js"), "utf8"), code = src.replace(/\/\*[\s\S]*?\*\//g, "");
    assert.ok(!/\bfetch\s*\(|XMLHttpRequest|WebSocket|sendBeacon|importScripts|new Worker|\bEventSource\b/.test(code), "no network"); assert.ok(!/api[_-]?key|token|secret/i.test(code), "no keys");
    const rest = code.replace(/function loadSettings[^]*?\n  \}\n  function saveSettings[^]*?\n  \}\n/, ""); assert.ok(rest.length < code.length - 200 && !/localStorage/.test(rest), "localStorage appears only inside loadSettings and saveSettings"); assert.ok(/try \{[^]*localStorage[^]*catch/.test(code.slice(code.indexOf("function loadSettings"))));
    const sizes = [...code.matchAll(/font-size:\s*([\d.]+)px/g)].map((m) => +m[1]); assert.ok(sizes.length && sizes.every((s) => s <= 15)); assert.ok(sizes.filter((s) => s > 13.5).length === 1, "only the heading is above 13.5px"); assert.ok(/font:13px/.test(code));
    assert.ok(/written for this studio, MIT/i.test(src) && /Clean-room/.test(src)); assert.ok(!/\b(lau|chuin|jim|malaysia|kuala|hosehmanagement)\b/i.test(src), "no personal names or places");
  });

  // ------------------------------------------------------------------ Part 2: the dialog in a real browser
  let chromium; try { ({ chromium } = require("playwright")); } catch { if (process.env.REQUIRE_BROWSER) throw new Error("REQUIRE_BROWSER is set but Playwright is not installed"); console.log("feature-printcost browser tests: skipped (Playwright is not installed here)"); return done(); }
  let br; try { br = await chromium.launch(); } catch (e) { if (process.env.REQUIRE_BROWSER) throw e; console.log("feature-printcost browser tests: skipped (no browser could be started: " + String(e.message).split("\n")[0] + ")"); return done(); }
  const html = "<!doctype html><html><head><meta charset='utf-8'></head><body style='background:#07050E'></body></html>";
  const server = http.createServer((req, res) => { const u = decodeURIComponent(req.url.split("?")[0]); if (u === "/") { res.setHeader("Content-Type", "text/html"); return res.end(html); } const f = path.join(root, u); if (f.startsWith(root) && fs.existsSync(f) && fs.statSync(f).isFile()) { res.setHeader("Content-Type", f.endsWith(".js") ? "text/javascript" : "application/octet-stream"); return fs.createReadStream(f).pipe(res); } res.statusCode = 404; res.end("no"); });
  await new Promise((r) => server.listen(0, "127.0.0.1", r));
  try {
    const ctxb = await br.newContext({ viewport: { width: 1000, height: 900 } }), page = await ctxb.newPage(), errors = [], requests = [];
    page.on("pageerror", (e) => errors.push(e.message)); page.on("console", (m) => { if (m.type() === "error") errors.push("console: " + m.text()); }); page.on("request", (r) => { if (!r.url().startsWith("http://127.0.0.1")) requests.push(r.url()); });
    await page.goto(`http://127.0.0.1:${server.address().port}/`);
    for (const f of ["mesh3d-core.js", "mesh3d-ext.js", "mesh3d-pro-core.js", "mesh3d-printcost.js"]) await page.addScriptTag({ url: "/app/" + f });
    const setup = (kind) => page.evaluate((kind) => { const C = window.SyokMesh3DCore; const g = C.boxGeom(20, 20, 20); for (let i = 1; i < g.pos.length; i += 3) g.pos[i] += 10; const part = C.newPart("cube", g.pos, g.idx), parts = [part];
      if (kind === "open") { part.idx = part.idx.slice(0, part.idx.length - 3); part.name = "holey"; }
      const S = { selected: parts[0].name, hist: C.makeHistory({ parts }) }; const api = { S, setNote: () => {} }; window.__api = api; window.__ctx = { run() {}, tgt: () => ({ part: S.selected }), needSel: () => api, needModel: () => api, go() {}, esc: (x) => x }; return true; }, kind);
    const open = () => page.evaluate(() => { window.SyokMesh3DExt.acts["print-cost"](window.__api, window.__ctx); return !!document.getElementById("m3pcDlg"); });
    const text = (id) => page.evaluate((id) => (document.getElementById(id || "m3pcDlg") || { textContent: "" }).textContent, id);
    const setField = (k, v) => page.evaluate(({ k, v }) => { const i = document.getElementById("m3pc_" + k); i.value = v; i.dispatchEvent(new Event(i.tagName === "SELECT" ? "change" : "input", { bubbles: true })); }, { k, v });
    const closeDlg = () => page.evaluate(() => document.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true })));

    assert.ok(await page.evaluate(() => window.SyokMesh3DExt.items.some((i) => i.id === "print-cost" && i.menu === "Tools" && i.label === "💰 Print cost and time…")), "menu item registered under Tools"); n++; console.log(" ✓ browser: Tools → “💰 Print cost and time…” is registered under the Tools menu");
    await page.evaluate(() => { try { localStorage.clear(); } catch (e) { /* ignore */ } }); await setup("closed");
    assert.ok(await open(), "the dialog opens"); n++; console.log(" ✓ browser: the menu action opens the dialog");
    assert.ok(!(await page.evaluate(() => window.SyokMesh3DExt.acts["print-cost"](window.__api, window.__ctx) && document.querySelectorAll("#m3pcDlg").length > 1)), "a second open does not stack dialogs"); n++; console.log(" ✓ browser: a second open does not stack a second dialog");
    let tx = await text(); assert.ok(/How this is worked out/.test(tx) && /Estimate, a slicer will differ/.test(tx) && /Material: .* to .*/.test(tx) && /Time: .* to .*/.test(tx), tx); assert.ok(/enter a price per kg/.test(tx), "no price yet → no cost shown"); n++; console.log(" ✓ browser: result shown as ranges labelled “Estimate, a slicer will differ”; with no price the cost asks for one");
    const mass = () => text("m3pcMass"), cost = () => text("m3pcCost"), time = () => text("m3pcTime");
    const m0 = await mass(), t0 = await time(); await setField("infill", 60); const m1 = await mass(), t1 = await time(); assert.notStrictEqual(m1, m0, "material changes with infill"); assert.notStrictEqual(t1, t0, "time changes with infill"); n++; console.log(" ✓ browser: changing infill 15 → 60 changes the material and the time shown (" + m0 + " → " + m1 + ")");
    await setField("infill", 100); const g100 = await mass(); await setField("scale", 200); const g200 = await mass(); const num = (s) => parseFloat(s.replace(/.*about ([\d.,]+) (k?g).*/, (m, v, u) => String((u === "kg" ? 1000 : 1) * parseFloat(v.replace(/,/g, ""))))); near(num(g200) / num(g100), 8, 0.2, "scale 200% shows about 8× the material: " + g100 + " → " + g200); n++; console.log(" ✓ browser: scale 200% shows about 8× the material (" + g100 + " → " + g200 + ")");
    await setField("scale", 100); await setField("price", "25"); await setField("currency", "RM"); const c1 = await cost(); assert.ok(/RM\d/.test(c1) && /to RM/.test(c1), c1); n++; console.log(" ✓ browser: a price and the currency symbol “RM” give “" + c1.trim() + "”");
    await setField("price", "50"); const c2 = await cost(); assert.notStrictEqual(c2, c1); n++; console.log(" ✓ browser: doubling the price changes the cost");
    await setField("support", "estimate"); assert.ok(!/including .* of support/.test(await text()), "a cube needs no support"); await setField("support", "none");
    await setField("layer", "0"); tx = await text("m3pcOut"); assert.ok(/Layer height must be a number from/.test(tx), tx); await setField("layer", "0.2"); n++; console.log(" ✓ browser: a bad value shows a plain message instead of numbers, and the fix brings the numbers back");
    await setField("type", "resin"); tx = await text(); assert.ok(/Resin prints are solid/.test(tx) && (await page.evaluate(() => document.getElementById("m3pc_infill").parentNode.style.display)) === "none" && (await page.evaluate(() => document.getElementById("m3pc_layer").value)) === "0.05" && (await page.evaluate(() => document.getElementById("m3pc_material").value)) === "resin", tx); const rt = await time(); await setField("resinSec", "16"); assert.notStrictEqual(await time(), rt); n++; console.log(" ✓ browser: switching to resin picks the resin material and 0.05 mm layers, hides filament-only fields, and seconds per layer changes the time");
    const sizes = await page.evaluate(() => [...document.querySelectorAll("#m3pcDlg *")].map((e) => [e.tagName, parseFloat(getComputedStyle(e).fontSize)]).filter((x) => x[1])); const big = sizes.filter((x) => x[1] > 13.5); assert.ok(big.length === 1 && big[0][1] === 15, "only the 15px heading is above 13.5px: " + JSON.stringify(big)); n++; console.log(" ✓ browser: all text is 13.5px or smaller except the 15px heading");
    await closeDlg(); assert.ok(!(await page.evaluate(() => !!document.getElementById("m3pcDlg"))), "Esc closes"); n++; console.log(" ✓ browser: Esc closes the dialog");
    const stored = await page.evaluate(() => ({ keys: Object.keys(localStorage), v: JSON.parse(localStorage.getItem("syok3d.printcost.v1")) })); assert.deepStrictEqual(stored.keys, ["syok3d.printcost.v1"]); assert.strictEqual(stored.v.material, "resin"); assert.strictEqual(stored.v.currency, "RM"); assert.strictEqual(stored.v.prices.pla, "50"); n++; console.log(" ✓ browser: only the one settings key is stored in localStorage");
    assert.ok(await open()); assert.strictEqual(await page.evaluate(() => document.getElementById("m3pc_currency").value), "RM"); assert.strictEqual(await page.evaluate(() => document.getElementById("m3pc_material").value), "resin"); assert.strictEqual(await page.evaluate(() => document.getElementById("m3pc_resinSec").value), "16"); await setField("material", "pla"); assert.strictEqual(await page.evaluate(() => document.getElementById("m3pc_price").value), "50", "the price typed for PLA comes back with PLA"); n++; console.log(" ✓ browser: reopening restores the last settings (currency, material, seconds per layer) and the price kept for each material");
    await closeDlg(); await setup("open"); assert.ok(await open()); tx = await text("m3pcOut"); assert.ok(/Not watertight/.test(tx) && /Tools > Check and repair/.test(tx) && !/Material:/.test(tx), tx); n++; console.log(" ✓ browser: an open part is refused with a message pointing to Tools > Check and repair"); await closeDlg();
    assert.deepStrictEqual(requests, [], "no request left this machine: " + requests.join(", ")); assert.deepStrictEqual(errors, [], errors.join("\n")); n++; console.log(" ✓ browser: no network request left the machine, no page errors");
  } finally { await br.close(); server.close(); }
  done();
  function done() { console.log(failed.length ? `\nfeature-printcost: ${n} passed, ${failed.length} FAILED:\n - ` + failed.join("\n - ") : `\nfeature-printcost: all ${n} checks passed`); if (failed.length) process.exit(1); }
})().catch((e) => { console.error(e); process.exit(1); });
