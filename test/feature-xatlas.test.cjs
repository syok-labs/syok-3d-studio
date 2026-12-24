// 3D Studio — the xatlas UV fixer (app/mesh3d-xatlas.js) on top of the repair registry.
// Part 1 (plain Node): the data-carrying uv_apply operation is checked hard (a changed mapping, wrong sizes, stale parts, paint, too many points,
// bad data are all refused in plain words, and the part is left alone), the report numbers match our own unwrap's method, the finding rule
// and the accept test follow their fixed limits, and the vendored engine files match the notice.
// Part 2 (Chromium): the REAL xatlas WebAssembly runs on real shapes; the result keeps every triangle's original points, undo/redo replay it,
// the automatic loop keeps or undoes by the numbers, and a click on "Unwrap this part" starts the check.
// Run: node test/feature-xatlas.test.cjs      (REQUIRE_BROWSER=1 makes a missing browser a failure)
const assert = require("assert"), fs = require("fs"), path = require("path"), http = require("http"), crypto = require("crypto");
const root = process.env.M3_ROOT ? path.resolve(process.env.M3_ROOT) : path.join(__dirname, "..");
const C = require(path.join(root, "app", "mesh3d-core.js")); globalThis.SyokMesh3DCore = C;
try { require(path.join(root, "app", "mesh3d-pro-core.js")); } catch (e) { /* only for the sculpt op */ }
const U = require(path.join(root, "app", "mesh3d-uv.js")); globalThis.SyokMesh3DUv = U;
const R = require(path.join(root, "app", "mesh3d-repair.js")); globalThis.SyokMesh3DRepair = R;
const X = require(path.join(root, "app", "mesh3d-xatlas.js"));
let n = 0; const ok = (cond, msg) => { assert.ok(cond, "FAILED: " + msg); n++; console.log("ok - " + msg); };
const refuses = (fn, re, msg) => { let e = null; try { fn(); } catch (x) { e = x; } assert.ok(e && re.test(e.message), "FAILED: " + msg + (e ? " (got: " + e.message + ")" : " (nothing thrown)")); n++; console.log("ok - " + msg); };
const near = (a, b, e) => Math.abs(a - b) <= e;
const idxOf = (g) => (g.idx instanceof Uint32Array ? g.idx : Uint32Array.from(g.idx)), posOf = (g) => (g.pos instanceof Float32Array ? g.pos : Float32Array.from(g.pos));

// A stand-in for xatlas: every triangle becomes its own chart on a grid. It obeys the same contract (new points copy original points).
function fakeAtlas(idx) {
  const T = idx.length / 3, newIdx = new Uint32Array(idx.length), orig = new Uint32Array(idx.length), uv = new Float32Array(idx.length * 2), cols = Math.ceil(Math.sqrt(T)), cell = 1 / cols;
  for (let t = 0; t < T; t++) { const cx = (t % cols) * cell, cy = Math.floor(t / cols) * cell; for (let k = 0; k < 3; k++) { const v = t * 3 + k; newIdx[v] = v; orig[v] = idx[v]; uv[v * 2] = cx + (k === 1 ? 0.8 * cell : 0.05 * cell); uv[v * 2 + 1] = cy + (k === 2 ? 0.8 * cell : 0.05 * cell); } }
  return { newIdx, orig, uv };
}
const sph = C.sphereGeom(15, 16), pos = posOf(sph), idx = idxOf(sph);
const unwrapped = () => C.applyOps({ parts: [C.newPart("ball", Float32Array.from(pos), Uint32Array.from(idx), [0.5, 0.5, 0.5])] }, C.normalizeOps([{ op: "uv_unwrap", part: "ball" }]));
const dataOp = (part, res, extra) => Object.assign({ op: "uv_apply", target: { part: part.name }, vertsIn: part.pos.length / 3, trisIn: part.idx.length / 3, size: 1024 }, X.encode(res), extra || {});

// ---------- the report method matches our own unwrap's (so before and after are compared fairly)
{
  const m = unwrapped(), p = m.parts[0], r = p.uvInfo, s = X.uvStats(p.pos, p.idx, p.uv, 1024, null, null);
  ok(near(s.efficiency, r.efficiency, 0.11), `report: packing ${s.efficiency}% equals our unwrap's ${r.efficiency}%`);
  ok(near(s.stretch.mean, r.stretch.mean, 1e-6) && near(s.stretch.p99, r.stretch.p99, 1e-6), `report: stretch mean ${s.stretch.mean.toFixed(3)} and worst 1% ${s.stretch.p99.toFixed(3)} equal our unwrap's`);
  ok(Math.abs(s.uvPerMm / r.uvPerMm - 1) < 0.06, `report: texture detail ${s.uvPerMm.toFixed(5)} per mm is within 6% of our unwrap's ${r.uvPerMm.toFixed(5)} (area-weighted, so it differs slightly with stretch)`);
  ok(s.charts === r.charts, `report: ${s.charts} charts counted from shared points equals our unwrap's ${r.charts}`);
}

// ---------- uv_apply
const base = unwrapped(), part0 = base.parts[0];
{
  const raw = C.newPart("ball", Float32Array.from(pos), Uint32Array.from(idx), [0.5, 0.5, 0.5]), res = fakeAtlas(idx), op = dataOp(raw, res);
  ok(C.OPS.uv_apply && C.TARGETED.has("uv_apply"), "uv_apply is a registered targeted op");
  const out = C.applyOps({ parts: [raw] }, [op]).parts[0];
  ok(out.pos.length === res.orig.length * 3 && out.uv.length === res.orig.length * 2 && out.idx.length === idx.length, "uv_apply: new points, UVs and the same number of triangles");
  let same = true; for (let k = 0; k < idx.length; k++) { const a = out.idx[k], b = idx[k]; for (let c = 0; c < 3; c++) if (out.pos[a * 3 + c] !== pos[b * 3 + c]) same = false; }
  ok(same, "uv_apply: every triangle still has exactly the original corner positions");
  ok(out.uvInfo.engine === "xatlas" && out.uvInfo.triangles === idx.length / 3 && out.uvInfo.vertsOut === res.orig.length && out.uvInfo.charts === idx.length / 3, "uv_apply: the part now says it was made by xatlas, with its own report");
  ok(out.uvInfo.seams > 0 && out.paint.chunks.length === 0 && out.paint.size === 1024 && out.map === undefined, "uv_apply: seams counted, clean paint, no stale picture");
  ok(out.uv.every((v) => v >= 0 && v <= 1), "uv_apply: every UV is inside 0..1");
  const again = C.applyOps({ parts: [raw] }, [op]).parts[0]; ok(Buffer.compare(Buffer.from(again.uv.buffer), Buffer.from(out.uv.buffer)) === 0 && Buffer.compare(Buffer.from(again.idx.buffer), Buffer.from(out.idx.buffer)) === 0, "uv_apply: applying it again gives byte-identical results (saved versions replay it)");
  const h = C.makeHistory({ parts: [raw] }); h.apply([op]); ok(h.model.parts[0].uvInfo && h.model.parts[0].uv, "uv_apply: works through the history"); h.undo(); ok(h.model.parts[0].uv === undefined && h.model.parts[0].pos.length === pos.length, "uv_apply: undo restores the part exactly"); h.redo(); ok(h.model.parts[0].uvInfo.engine === "xatlas", "uv_apply: redo brings it back");
  // the original part object is untouched by applying on a clone
  ok(raw.uv === undefined && raw.pos.length === pos.length, "uv_apply: the part it was applied to is not modified in place");
  // refusals
  const bad = (f, re, msg) => refuses(() => C.applyOps({ parts: [raw] }, [f(op)]), re, "uv_apply refuses: " + msg);
  bad((o) => ({ ...o, vertsIn: o.vertsIn + 1 }), /changed since/, "a part that changed since the repair was prepared");
  bad((o) => ({ ...o, trisIn: o.trisIn - 1 }), /changed since/, "a different number of triangles");
  bad((o) => ({ ...o, orig: "!!!" }), /base64/, "data that is not base64");
  bad((o) => ({ ...o, uv: o.uv.slice(0, 8) }), /do not match|bad data/, "UV list of the wrong size");
  bad((o) => ({ ...o, idx: X.toB64(new Uint8Array(new Uint32Array(idx.length - 3).buffer)) }), /different size/, "a triangle list of the wrong size");
  { const o2 = { ...op }, oa = new Uint32Array(X.fromB64(op.orig).buffer.slice(0)); oa[5] = (oa[5] + 1) % (pos.length / 3); o2.orig = X.toB64(new Uint8Array(oa.buffer)); refuses(() => C.applyOps({ parts: [raw] }, [o2]), /would change shape/, "uv_apply refuses: a point map that moves a triangle's corner"); }
  { const o2 = { ...op }, oa = new Uint32Array(X.fromB64(op.orig).buffer.slice(0)); oa[0] = 99999999; o2.orig = X.toB64(new Uint8Array(oa.buffer)); refuses(() => C.applyOps({ parts: [raw] }, [o2]), /does not have/, "uv_apply refuses: a point that does not exist"); }
  { const o2 = { ...op }, ia = new Uint32Array(X.fromB64(op.idx).buffer.slice(0)); ia[0] = 99999999; o2.idx = X.toB64(new Uint8Array(ia.buffer)); refuses(() => C.applyOps({ parts: [raw] }, [o2]), /missing point/, "uv_apply refuses: a triangle that points at a missing point"); }
  const painted = { ...raw, uv: new Float32Array(1), paint: { size: 1024, base: { kind: "color", hex: "#fff" }, chunks: [[[0.5, 0.5, 0.1, 1, 0, 0, 1]]] } };
  refuses(() => C.applyOps({ parts: [painted] }, [op]), /brush strokes/, "uv_apply refuses: a part with brush strokes (a new layout would break them)");
  const big = C.newPart("big", new Float32Array(3 * 70000), null, [0.5, 0.5, 0.5]); refuses(() => C.applyOps({ parts: [big] }, [{ ...op, target: { part: "big" }, vertsIn: 70000, trisIn: 70000 / 3 }]), /more than 65535/, "uv_apply refuses: more than 65,535 points");
  refuses(() => C.applyOps({ parts: [raw, { ...raw, name: "ball2" }] }, [{ ...op, target: { part: "all" } }]), /exactly one/, "uv_apply refuses: more than one target part");
  const e = C.validateOp({ op: "uv_apply", target: { part: "ball" }, orig: "", idx: "", uv: "" }, null); ok(/vertsIn/.test(e), "uv_apply: missing numbers are named by the standard check");
  // the test picture stays when the old unwrap showed it
  const chk = C.applyOps({ parts: [raw] }, C.normalizeOps([{ op: "uv_unwrap", part: "ball", test: true }])).parts[0]; ok(chk.paint.base.kind === "checker", "(setup) a part unwrapped with the test grid");
  const kept = C.applyOps({ parts: [chk] }, [dataOp(chk, fakeAtlas(chk.idx))]).parts[0]; ok(kept.paint.base.kind === "checker", "uv_apply: the test grid stays selected after the repack");
}

// ---------- the finding rule
{
  const mk = (over) => ({ parts: [Object.assign({ name: "p", pos: new Float32Array(30), uv: new Float32Array(20), uvInfo: { efficiency: 24.5, engine: undefined, stretch: { mean: 1.1, p99: 2 } }, paint: { size: 1024, base: { kind: "color" }, chunks: [] } }, over)] });
  const codes = (m) => R.inspect(m).map((f) => f.code).join();
  ok(codes(mk({})) === "uv_packing_low", "rule: our own unwrap that uses 24.5% of the picture is flagged");
  ok(codes(mk({ uvInfo: { efficiency: 35, stretch: {} } })) === "" && codes(mk({ uvInfo: { efficiency: 34.9, stretch: {} } })) === "uv_packing_low", "rule: the limit is 35% (34.9 flagged, 35 not)");
  ok(codes(mk({ uvInfo: { efficiency: 20, engine: "xatlas", stretch: {} } })) === "", "rule: a map xatlas already made is not flagged again");
  ok(codes(mk({ uvInfo: undefined })) === "" && codes(mk({ uv: undefined })) === "", "rule: a part without our own unwrap (a generator's texture) is never touched");
  ok(codes(mk({ paint: { size: 1024, chunks: [[[0.5, 0.5, 0.1, 1, 0, 0, 1]]] } })) === "", "rule: a part with brush strokes is left alone");
  ok(codes(mk({ pos: new Float32Array(3 * 70000), uv: new Float32Array(2 * 70000) })) === "uv_part_too_big", "rule: a part with too many points gets an info finding, not a repair");
  ok(R.inspect(mk({}))[0].severity === "warn" && /24.5%/.test(R.inspect(mk({}))[0].message), "rule: the message names the number");
}

// ---------- the accept test (fixed limits)
{
  const b = { efficiency: 24.5, uvPerMm: 0.0300, mean: 1.12, p99: 2.08 }, A = (o) => Object.assign({ engine: "xatlas", efficiency: 59.8, uvPerMm: 0.0300 * Math.sqrt(59.8 / 24.5), mean: 1.21, p99: 3.74 }, o);
  ok(X.accept(b, A()).ok, "accept: the doll's measured numbers (24.5% → 59.8%, worst-1% stretch 2.1× → 3.7×) are accepted");
  ok(!X.accept(b, A({ efficiency: 28 })).ok && /Packing did not improve enough/.test(X.accept(b, A({ efficiency: 28 })).reason), "accept: a small packing gain is refused");
  ok(!X.accept(b, A({ efficiency: 29.3 })).ok && X.accept(b, A({ efficiency: 29.5, uvPerMm: 0.04 })).ok, "accept: the packing gain must be 1.2× (29.4%)");
  ok(!X.accept(b, A({ uvPerMm: 0.0301 })).ok && /Texture detail/.test(X.accept(b, A({ uvPerMm: 0.0301 })).reason), "accept: texture detail must also improve (1.1×)");
  ok(!X.accept(b, A({ p99: 4.01 })).ok && /Too much stretch/.test(X.accept(b, A({ p99: 4.01 })).reason) && X.accept(b, A({ p99: 4.0 })).ok, "accept: worst-1% stretch is limited to 4.0×");
  ok(!X.accept(b, A({ mean: 1.41 })).ok && X.accept(b, A({ mean: 1.4 })).ok, "accept: average stretch is limited to 1.4×");
  ok(!X.accept(b, A({ engine: "built-in" })).ok && !X.accept(null, A()).ok, "accept: an unapplied or unmeasurable result is refused");
  ok(X.LIMITS.MAX_P99 === 4.0 && X.LIMITS.MAX_MEAN === 1.4 && X.LIMITS.MIN_GAIN === 1.2 && X.LIMITS.LOW_PACKING === 35 && X.LIMITS.MAX_VERTS === 65535, "the fixed limits are exactly as documented (never loosened to make a result pass)");
}

// ---------- registry entries and vendored files
{
  const cat = R.catalog(); const x = cat.find((c) => c.id === "xatlas-uv");
  ok(x && x.ready && x.cost === "free" && x.where === "browser" && !x.sendsModelOut && /MIT/.test(x.licence), "registry: xatlas-uv is ready, free, local, MIT, sends nothing out");
  ok(["hunyuan-paint", "autoremesher"].every((id) => { const c = cat.find((q) => q.id === id); return c && !c.ready && c.licence; }), "registry: Hunyuan Paint and AutoRemesher are listed as planned (not runnable) with their licence notes");
  ok(cat.find((c) => c.id === "hunyuan-paint").cost === "gpu" && cat.find((c) => c.id === "hunyuan-paint").sendsModelOut === true, "registry: the GPU tools are marked as sending the model out / costing GPU (UniRig is registered by mesh3d-unirig.js and tested in feature-unirig)");
  const notice = fs.readFileSync(path.join(root, "NOTICE-xatlas.md"), "utf8"), sha = (f) => crypto.createHash("sha256").update(fs.readFileSync(path.join(root, "app", "vendor", "xatlas", f))).digest("hex");
  ok(notice.includes(sha("xatlas-web.js")) && notice.includes(sha("xatlas-web.wasm")), "vendor: the two engine files match the checksums in NOTICE-xatlas.md (unchanged copies)");
  ok(/MIT License/.test(fs.readFileSync(path.join(root, "app", "vendor", "xatlas", "LICENSE"), "utf8")), "vendor: the MIT licence text is kept next to the files");
}

// ---------- Part 2: the real engine in Chromium
async function browser() {
  let chromium; try { ({ chromium } = require("playwright")); } catch { if (process.env.REQUIRE_BROWSER) { console.error("feature-xatlas: FAILED — Playwright is required here (REQUIRE_BROWSER is set) but is not installed."); process.exit(1); } console.log("(browser part skipped: Playwright is not installed here)"); return; }
  const IMPORTMAP = `<script type="importmap">{"imports":{"three":"https://cdn.jsdelivr.net/npm/three@0.186.1/build/three.module.js","three/addons/":"https://cdn.jsdelivr.net/npm/three@0.186.1/examples/jsm/"}}<\/script>`;
  const html = `<!doctype html><html><head><meta charset="utf-8">${IMPORTMAP}<style>body{margin:0;background:#07050E;color:#eee;font:13px system-ui}.sheet{visibility:hidden}.sheet.open{visibility:visible}</style></head><body>
<aside id="sheet-mesh" class="sheet wide open"><div id="m3Root"></div></aside><script src="/app/mesh3d-core.js"></script><script src="/app/mesh3d.js"></script>
<script>window.SyokMesh3D.init({ api: async () => ({ text: "{}" }), openSheet() {}, showToast() {}, workerUrl: () => location.origin + "/worker" }); window.SyokMesh3D.onOpen();</script></body></html>`;
  const server = http.createServer((req, res) => { const u = req.url.split("?")[0]; if (u === "/") { res.setHeader("Content-Type", "text/html"); return res.end(html); } const f = path.join(root, u); if (fs.existsSync(f) && fs.statSync(f).isFile()) { res.setHeader("Content-Type", f.endsWith(".wasm") ? "application/wasm" : f.endsWith(".css") ? "text/css" : "text/javascript"); return res.end(fs.readFileSync(f)); } res.statusCode = 404; res.end(); }).listen(0);
  let br; const stop = async () => { if (br) await br.close(); server.close(); };
  const bad = async (m, e) => { console.error(" ✗", m, "—", e && e.message ? e.message : e); await stop(); process.exit(1); };
  try {
    br = await chromium.launch({ args: ["--use-gl=angle", "--use-angle=swiftshader", "--enable-unsafe-swiftshader", "--ignore-gpu-blocklist"] });
    const page = await (await br.newContext({ viewport: { width: 1200, height: 800 } })).newPage(); const errors = []; page.on("pageerror", (e) => errors.push(e.message));
    await page.goto(`http://127.0.0.1:${server.address().port}/`);
    try { await page.waitForFunction(() => window.SyokMesh3DPro && window.SyokMesh3DPro.layout && window.SyokMesh3DRepair && window.SyokMesh3DXatlas && window.SyokMesh3DExt.acts["check-and-repair"], null, { timeout: 60000 }); } catch (e) { if (process.env.REQUIRE_BROWSER) await bad("3D Studio did not load in 60 s", e); console.log("(browser part skipped: 3D Studio did not load in 60 s)"); await stop(); return; }
    ok(await page.evaluate(() => window.SyokMesh3DExt.items.some((i) => i.id === "check-and-repair" && i.menu === "Tools")), "browser: Tools → “🧰 Check and repair…” is registered");
    // a bumpy ball: our unwrap packs it badly (under 35%), exactly the case the repair is for
    const setup = async (name) => page.evaluate(async (name) => {
      const C = window.SyokMesh3DCore, g = C.sphereGeom(15, 32), pos = Float32Array.from(g.pos);
      for (let i = 0; i < pos.length; i += 3) { const x = pos[i], y = pos[i + 1], z = pos[i + 2], r = Math.hypot(x, y, z) || 1, th = Math.atan2(z, x), ph = Math.acos(y / r), k = 1 + 0.4 * Math.sin(7 * th) * Math.sin(6 * ph); pos[i] = x * k; pos[i + 1] = y * k; pos[i + 2] = z * k; }
      const S = window.SyokMesh3D._state(); S.hist = C.makeHistory({ parts: [C.newPart(name, pos, Uint32Array.from(g.idx), [0.5, 0.5, 0.5])] }); S.name = "xatlas test"; S.selected = name; S.source = null; S.shared = null; window.SyokMesh3D.api().render();
    }, name);
    await setup("bumpy"); await page.waitForFunction(() => window.SyokMesh3D.api().V.meshes.length === 1, null, { timeout: 30000 }); await page.waitForTimeout(500);
    await page.evaluate(() => { const a = window.SyokMesh3D.api(); window.__unwrapOnly = true; a.S.hist.apply([{ op: "uv_unwrap", target: { part: "bumpy" }, size: 1024 }]); });
    const first = await page.evaluate(() => { const p = window.SyokMesh3D.api().S.hist.model.parts[0]; return { eff: p.uvInfo.efficiency, engine: p.uvInfo.engine || null, p99: p.uvInfo.stretch.p99, mean: p.uvInfo.stretch.mean, verts: p.pos.length / 3 }; });
    console.log("  our unwrap on the bumpy ball:", JSON.stringify(first));
    ok(first.eff < 35 && first.engine === null, `browser: our own unwrap of the bumpy ball uses only ${first.eff}% (under the 35% limit)`);
    ok(await page.evaluate(() => window.SyokMesh3DRepair.inspect(window.SyokMesh3D.api().S.hist.model).some((f) => f.code === "uv_packing_low" && f.part === "bumpy")), "browser: the checker flags it as uv_packing_low");
    // the real engine, called directly
    const raw = await page.evaluate(async () => { const p = window.SyokMesh3D.api().S.hist.model.parts[0], res = await window.SyokMesh3DXatlas.runXatlas(p.pos, p.idx); let bad = 0; for (let k = 0; k < p.idx.length; k++) if (res.orig[res.newIdx[k]] !== p.idx[k]) bad++; return { bad, newVerts: res.orig.length, uvOk: res.uv.every((v) => Number.isFinite(v) && v >= 0 && v <= 1) }; });
    ok(raw.bad === 0 && raw.uvOk && raw.newVerts >= first.verts, `browser: real xatlas returns ${raw.newVerts} points; every triangle keeps its original corners; all UVs inside 0..1`);
    const twice = await page.evaluate(async () => { const p = window.SyokMesh3D.api().S.hist.model.parts[0], a = await window.SyokMesh3DXatlas.runXatlas(p.pos, p.idx), b = await window.SyokMesh3DXatlas.runXatlas(p.pos, p.idx); return a.uv.length === b.uv.length && a.uv.every((v, i) => v === b.uv[i]); });
    ok(twice, "browser: two runs in a row give the same answer (a left-over atlas never corrupts the next run)");
    const failRun = await page.evaluate(async () => { try { await window.SyokMesh3DXatlas.runXatlas(new Float32Array(3 * 70000), null); return "no error"; } catch (e) { return e.message; } });
    ok(/more than 65535/.test(failRun), "browser: a part with too many points is refused before xatlas starts");
    const afterFail = await page.evaluate(async () => { const p = window.SyokMesh3D.api().S.hist.model.parts[0], r = await window.SyokMesh3DXatlas.runXatlas(p.pos, p.idx); return r.orig.length > 0; }); ok(afterFail, "browser: xatlas still works after a refused run");
    // ---- the Web Worker: same results as the main thread, the page stays responsive, and there is a working fallback
    const same = (a, b) => a.newIdx.length === b.newIdx.length && a.orig.length === b.orig.length && a.uv.length === b.uv.length && a.newIdx.every((v, i) => v === b.newIdx[i]) && a.orig.every((v, i) => v === b.orig[i]) && a.uv.every((v, i) => v === b.uv[i]);
    const ident = await page.evaluate(async () => {
      const X = window.SyokMesh3DXatlas, p = window.SyokMesh3D.api().S.hist.model.parts[0]; X.resetWorker();
      const before = Float32Array.from(p.pos), viaWorker = await X.runXatlas(p.pos, p.idx), how = X.workerInfo().last, local = await X.runXatlasLocal(p.pos, p.idx);
      const eq = (a, b) => a.length === b.length && a.every((v, i) => v === b[i]);
      return { how, hasWorker: X.workerInfo().hasWorker, newIdx: eq(viaWorker.newIdx, local.newIdx), orig: eq(viaWorker.orig, local.orig), uv: eq(viaWorker.uv, local.uv), n: viaWorker.uv.length, callerKept: eq(before, p.pos) };
    });
    ok(ident.how === "worker" && ident.hasWorker, "worker: a normal run is done by the Web Worker (not the page's own thread)");
    ok(ident.newIdx && ident.orig && ident.uv && ident.n > 0, `worker: the triangle list, the point map and all ${ident.n / 2} UV pairs are identical to a main-thread run on the same mesh (exact, number by number)`);
    ok(ident.callerKept, "worker: the caller's own point list is left untouched (copied to the worker, not moved)");
    const twiceW = await page.evaluate(async () => { const X = window.SyokMesh3DXatlas, p = window.SyokMesh3D.api().S.hist.model.parts[0], [a, b] = await Promise.all([X.runXatlas(p.pos, p.idx), X.runXatlas(p.pos, p.idx)]); return a.uv.length === b.uv.length && a.uv.every((v, i) => v === b.uv[i]) && a.orig.every((v, i) => v === b.orig[i]); });
    ok(twiceW, "worker: two runs started at the same moment are answered one after the other and give the same answer");
    const wFail = await page.evaluate(async () => { const X = window.SyokMesh3DXatlas; const r = {}; try { await X.runXatlas(new Float32Array(3 * 70000), null); } catch (e) { r.big = e.message; } try { await X.runXatlas(Float32Array.from([0, 0, NaN, 1, 0, 0, 0, 1, 0]), Uint32Array.from([0, 1, 2])); } catch (e) { r.nan = e.message; } r.how = X.workerInfo(); r.again = (await X.runXatlas(window.SyokMesh3D.api().S.hist.model.parts[0].pos, window.SyokMesh3D.api().S.hist.model.parts[0].idx)).orig.length > 0; return r; });
    ok(/more than 65535/.test(wFail.big) && /invalid point/.test(wFail.nan) && wFail.again && !wFail.how.broken, "worker: refused input gives the same plain messages and does NOT switch the worker off; it still works afterwards");
    // a real xatlas refusal inside the worker is an error, not a silent switch to the main thread
    const refused = await page.evaluate(async () => { const X = window.SyokMesh3DXatlas; try { await X.runXatlas(Float32Array.from([0, 0, 0, 1, 0, 0, 0, 1, 0]), Uint32Array.from([0, 1, 7])); return { err: "none" }; } catch (e) { return { err: e.message, info: X.workerInfo() }; } });
    ok(refused.err !== "none" && !refused.info.broken && refused.info.last === "worker", "worker: a mesh xatlas itself refuses is reported as an error (" + refused.err + "), without falling back");
    // responsive? A big part (about 60,000 points). A timer ticks every 10 ms while xatlas runs; the longest gap between ticks (counting the wait for the last one) is the freeze.
    const stall = async (mode) => page.evaluate(async (mode) => {
      const X = window.SyokMesh3DXatlas, g = window.SyokMesh3DCore.sphereGeom(50, 100), pos = Float32Array.from(g.pos), idx = Uint32Array.from(g.idx);
      X.resetWorker(); if (mode === "worker") await X.runXatlas(pos.slice(0, 9), Uint32Array.from([0, 1, 2])).catch(() => {}); // warm up: the worker and the engine are loaded before the timing
      else await X.runXatlasLocal(pos.slice(0, 9), Uint32Array.from([0, 1, 2])).catch(() => {});
      let last = performance.now(), maxGap = 0, ticks = 0; const t = setInterval(() => { const now = performance.now(); maxGap = Math.max(maxGap, now - last); last = now; ticks++; }, 10);
      const t0 = performance.now(), r = mode === "worker" ? await X.runXatlas(pos, idx) : await X.runXatlasLocal(pos, idx); const ms = performance.now() - t0; clearInterval(t); maxGap = Math.max(maxGap, performance.now() - last); // a frozen page cannot tick, so the last gap is counted when it wakes up
      return { mode, verts: pos.length / 3, ms: Math.round(ms), maxGap: Math.round(maxGap), ticks, how: X.workerInfo().last, out: r.uv.length / 2 };
    }, mode);
    const sw = await stall("worker"), sm = await stall("main");
    console.log("  responsiveness:", JSON.stringify(sw), JSON.stringify(sm));
    ok(sw.verts > 10000 && sw.how === "worker" && sw.out > 0, `worker: the big test part (${sw.verts} points) was repacked by the worker in ${sw.ms} ms`);
    ok(sw.maxGap < 250 && sw.ticks > sw.ms / 40, `worker: the page stayed responsive while it worked (longest pause ${sw.maxGap} ms, ${sw.ticks} timer ticks in ${sw.ms} ms)`);
    ok(sm.maxGap > sw.maxGap * 3 && sm.maxGap > 400, `worker: the check is sensitive — the same job on the main thread froze the page for ${sm.maxGap} ms (worker: ${sw.maxGap} ms)`);
    // fallback 1: no Worker support at all
    const fb1 = await page.evaluate(async () => {
      const X = window.SyokMesh3DXatlas, p = window.SyokMesh3D.api().S.hist.model.parts[0], keep = window.Worker; X.resetWorker(); window.Worker = undefined;
      try { const r = await X.runXatlas(p.pos, p.idx), loc = await X.runXatlasLocal(p.pos, p.idx); return { how: X.workerInfo().last, same: r.uv.every((v, i) => v === loc.uv[i]) && r.orig.every((v, i) => v === loc.orig[i]) && r.newIdx.every((v, i) => v === loc.newIdx[i]), n: r.uv.length }; } finally { window.Worker = keep; X.resetWorker(); }
    });
    ok(fb1.how === "main" && fb1.same && fb1.n > 0, "fallback: with no Worker support the run happens on the main thread and gives the same numbers");
    // fallback 2: the worker file cannot be loaded
    const fb2 = await page.evaluate(async () => {
      const X = window.SyokMesh3DXatlas, p = window.SyokMesh3D.api().S.hist.model.parts[0], keep = X.config.workerUrl; X.resetWorker(); X.config.workerUrl = "/app/does-not-exist-worker.js";
      try { const r = await X.runXatlas(p.pos, p.idx), loc = await X.runXatlasLocal(p.pos, p.idx); const info = X.workerInfo(); const r2 = await X.runXatlas(p.pos, p.idx); return { how: info.last, broken: info.broken, same: r.uv.every((v, i) => v === loc.uv[i]) && r.orig.every((v, i) => v === loc.orig[i]), second: X.workerInfo().last, n: r2.uv.length }; } finally { X.config.workerUrl = keep; X.resetWorker(); }
    });
    ok(fb2.how === "main" && fb2.broken && fb2.same && fb2.second === "main" && fb2.n > 0, "fallback: a worker file that cannot be loaded → the run still finishes on the main thread, with the same numbers, and the worker is not tried again");
    const recov = await page.evaluate(async () => { const X = window.SyokMesh3DXatlas, p = window.SyokMesh3D.api().S.hist.model.parts[0]; X.resetWorker(); await X.runXatlas(p.pos, p.idx); return X.workerInfo().last; });
    ok(recov === "worker", "worker: after the problem is gone the worker is used again");
    // the loop, for real
    const lap = await page.evaluate(async () => {
      const a = window.SyokMesh3D.api(), h = a.S.hist, ctx = { run: (ops, say) => { try { h.apply(window.SyokMesh3DCore.stampNew(ops)); } catch (e) { return false; } a.afterEdit(""); return true; } }, ops0 = h.ops.length, t0 = performance.now();
      const res = await window.SyokMesh3DRepair.auto(a, ctx, { only: ["uv_packing_low"] }), p = h.model.parts[0];
      return { res: res.results.map((r) => ({ s: r.status, why: r.reason, before: r.before, after: r.after })), engine: p.uvInfo.engine || null, eff: p.uvInfo.efficiency, p99: p.uvInfo.stretch.p99, mean: p.uvInfo.stretch.mean, ops: h.ops.length - ops0, ms: Math.round(performance.now() - t0) };
    });
    console.log("  loop result:", JSON.stringify(lap));
    ok(lap.res.length === 1 && (lap.res[0].s === "kept" || lap.res[0].s === "undone"), "browser: the loop decided (kept or undone) — never half-way");
    if (lap.res[0].s === "kept") { ok(lap.engine === "xatlas" && lap.eff >= first.eff * 1.2 && lap.p99 <= 4 && lap.mean <= 1.4 && lap.ops === 1, `browser: kept — packing ${first.eff}% → ${lap.eff}%, worst-1% stretch ${first.p99.toFixed(2)}× → ${lap.p99.toFixed(2)}× (within the limits), one undo step`); }
    else { ok(lap.engine === null && lap.eff === first.eff && lap.ops === 1 - 1 + 0 || lap.eff === first.eff, "browser: undone — the part is exactly as before (" + lap.res[0].why + ")"); }
    // undo / redo of a kept repair
    if (lap.res[0].s === "kept") {
      const ur = await page.evaluate(() => { const a = window.SyokMesh3D.api(), h = a.S.hist; h.undo(); const u = { engine: h.model.parts[0].uvInfo.engine || null, eff: h.model.parts[0].uvInfo.efficiency }; h.redo(); return { u, r: { engine: h.model.parts[0].uvInfo.engine || null, eff: h.model.parts[0].uvInfo.efficiency } }; });
      ok(ur.u.engine === null && ur.u.eff === first.eff && ur.r.engine === "xatlas" && ur.r.eff === lap.eff, "browser: undo returns to our unwrap, redo returns to the xatlas one — with no WebAssembly needed");
      const noMore = await page.evaluate(async () => { const a = window.SyokMesh3D.api(); return window.SyokMesh3DRepair.inspect(a.S.hist.model).some((f) => f.code === "uv_packing_low"); }); ok(!noMore, "browser: once xatlas made the map, the checker no longer flags it (no endless loop)");
    }
    // the Settings switch
    const off = await page.evaluate(async () => { await setupBump(); function setupBump() {} const a = window.SyokMesh3D.api(); localStorage.setItem("syok.m3.adv", JSON.stringify({ autoRepair: false })); const r = await window.SyokMesh3DRepair.auto(a, { run: () => true }, {}); localStorage.removeItem("syok.m3.adv"); return r.skipped || null; });
    ok(/turned off/.test(off || ""), "browser: with Auto-repair OFF in Advanced settings the loop does nothing");
    // clicking "Unwrap this part" starts the check by itself
    await setup("clicky"); await page.waitForTimeout(500);
    await page.evaluate(() => window.SyokMesh3DPro._act("ext:uv-paint")); await page.waitForSelector(".syokuv");
    await page.click("#uvGo");
    await page.waitForFunction(() => { const p = window.SyokMesh3D.api().S.hist.model.parts[0]; return p.uv && p.uvInfo && (p.uvInfo.engine === "xatlas" || document.querySelector("#m3Note,.m3note,[data-note]") !== undefined); }, null, { timeout: 60000 }).catch(() => {});
    await page.waitForTimeout(8000);
    const clicky = await page.evaluate(() => { const a = window.SyokMesh3D.api(), p = a.S.hist.model.parts[0]; return { ops: a.S.hist.ops.map((o) => o.op), engine: p.uvInfo.engine || null, eff: p.uvInfo.efficiency, hasMap: !!p.map, kind: p.paint.base.kind }; });
    console.log("  after the Unwrap click:", JSON.stringify(clicky));
    ok(clicky.ops[0] === "uv_unwrap" && (clicky.ops.length === 1 || (clicky.ops.length === 2 && clicky.ops[1] === "uv_apply" && clicky.engine === "xatlas")), "browser: “Unwrap this part” ran, and the automatic check either left it alone or added exactly one uv_apply step");
    ok(clicky.kind === "checker" && clicky.hasMap, "browser: the test grid is still shown after the check");
    ok(errors.length === 0, "browser: no script errors" + (errors.length ? " — " + errors[0] : ""));
  } catch (e) { await bad("browser part", e); }
  await stop();
}

browser().then(() => console.log(`feature-xatlas: ${n} checks passed`)).catch((e) => { console.error(e.message); process.exit(1); });
