// 🧊 3D Studio — the reviewer's window (app/mesh3d-review.js) against a stand-in for /v1/community3d.
// What must hold: only the reviewer can open it; the eight pictures are of the real file (fingerprint checked), all different and small;
// nothing is approved that was not seen; a failed judge is visible; one failure does not stop "Check all"; a maker's words stay words.
// Run: node test/feature-review.test.cjs   (Playwright and three@0.186.1 for the page part). SHOTS=<folder> saves screenshots.
const assert = require("assert"), fs = require("fs"), os = require("os"), path = require("path"), http = require("http"), zlib = require("zlib"), crypto = require("crypto");
const root = process.env.M3_ROOT ? path.resolve(process.env.M3_ROOT) : path.join(__dirname, ".."), APP = path.join(root, "app"), R = require(path.join(APP, "mesh3d-review.js")), { crc32 } = require(path.join(APP, "mesh3d-pro-core.js"));
let pass = 0; const failed = []; const t = async (name, fn) => { try { const x = await fn(); pass++; console.log(" ✓ " + name + (x ? " (" + x + ")" : "")); } catch (e) { failed.push(name); console.log(" ✗ " + name + "\n    " + (e && e.stack || e)); } };
const done = () => { console.log(failed.length ? `feature-review: ${pass} passed, ${failed.length} FAILED` : `feature-review: all ${pass} checks passed`); process.exit(failed.length ? 1 : 0); };
const sha = (b) => crypto.createHash("sha256").update(b).digest("hex");

function png(w, h, f) {
  const raw = Buffer.alloc((w * 4 + 1) * h); for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) { const c = f(x, y), o = y * (w * 4 + 1) + 1 + x * 4; raw[o] = c[0]; raw[o + 1] = c[1]; raw[o + 2] = c[2]; raw[o + 3] = 255; }
  const chunk = (type, d) => { const b = Buffer.alloc(12 + d.length); b.writeUInt32BE(d.length, 0); b.write(type, 4, "ascii"); d.copy(b, 8); b.writeUInt32BE(crc32(b.subarray(4, 8 + d.length)), 8 + d.length); return b; };
  const h0 = Buffer.alloc(13); h0.writeUInt32BE(w, 0); h0.writeUInt32BE(h, 4); h0[8] = 8; h0[9] = 6;
  return Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 13, 10, 26, 10]), chunk("IHDR", h0), chunk("IDAT", zlib.deflateSync(raw)), chunk("IEND", Buffer.alloc(0))]);
}
const wrapGlb = (json, bin) => {
  let j = Buffer.from(JSON.stringify(json)); j = Buffer.concat([j, Buffer.alloc((4 - (j.length % 4)) % 4, 32)]); const b = Buffer.concat([bin, Buffer.alloc((4 - (bin.length % 4)) % 4)]);
  const head = (n, type) => { const h = Buffer.alloc(8); h.writeUInt32LE(n, 0); h.writeUInt32LE(type, 4); return h; };
  const top = Buffer.alloc(12); top.writeUInt32LE(0x46546c67, 0); top.writeUInt32LE(2, 4); top.writeUInt32LE(12 + 8 + j.length + 8 + b.length, 8);
  return Buffer.concat([top, head(j.length, 0x4e4f534a), j, head(b.length, 0x004e4942), b]);
};
/** A lopsided little animal of coloured blocks, with one picture (a checkered board) on its body, so every side looks different. */
function model(seed = 0) {
  const chunks = [], views = [], acc = [], meshes = [], nodes = []; let off = 0;
  const view = (buf) => { const pad = (4 - (buf.length % 4)) % 4; views.push({ buffer: 0, byteOffset: off, byteLength: buf.length }); chunks.push(buf, Buffer.alloc(pad)); off += buf.length + pad; return views.length - 1; };
  const floats = (a, n, extra) => { const b = Buffer.alloc(a.length * 4); a.forEach((v, i) => b.writeFloatLE(v, i * 4)); acc.push({ bufferView: view(b), componentType: 5126, count: a.length / n, type: "VEC" + n, ...extra }); return acc.length - 1; };
  const boxes = [[[0, 0.6, 0], [1, 0.7, 1.6], 0], [[0, 1.2, 1.0], [0.6, 0.6, 0.6], 1], [[0.3, 1.65, 1.0], [0.15, 0.4, 0.15], 2], [[-0.4, 0.15, -0.6], [0.2, 0.5, 0.2], 3], [[0.4, 0.15, 0.6], [0.2, 0.5, 0.2], 3], [[0, 0.9, -1.1 - seed * 0.1], [0.15, 0.15, 0.7], 2]];
  for (const [c, s, mat] of boxes) {
    const pos = [], nor = [], uv = [], idx = [];
    for (let a = 0; a < 3; a++) for (const d of [-1, 1]) { const u = (a + 1) % 3, v = (a + 2) % 3, o = pos.length / 3; for (const [p, q] of [[0, 0], [1, 0], [1, 1], [0, 1]]) { const x = [0, 0, 0]; x[a] = c[a] + d * s[a] / 2; x[u] = c[u] + (p - 0.5) * s[u]; x[v] = c[v] + (q - 0.5) * s[v]; pos.push(...x); const n = [0, 0, 0]; n[a] = d; nor.push(...n); uv.push(p, q); } idx.push(...(d > 0 ? [o, o + 1, o + 2, o, o + 2, o + 3] : [o, o + 2, o + 1, o, o + 3, o + 2])); }
    const P = floats(pos, 3, { min: [0, 1, 2].map((i) => c[i] - s[i] / 2), max: [0, 1, 2].map((i) => c[i] + s[i] / 2) }), N = floats(nor, 3), U = floats(uv, 2), ib = Buffer.alloc(idx.length * 2); idx.forEach((v, i) => ib.writeUInt16LE(v, i * 2)); acc.push({ bufferView: view(ib), componentType: 5123, count: idx.length, type: "SCALAR" });
    meshes.push({ primitives: [{ attributes: { POSITION: P, NORMAL: N, TEXCOORD_0: U }, indices: acc.length - 1, material: mat }] }); nodes.push({ mesh: meshes.length - 1 });
  }
  const pic = view(png(64, 64, (x, y) => (((x >> 3) + (y >> 3)) % 2 ? [230, 120, 40] : [40, 40, 90])));
  const solid = (r, g, b) => ({ pbrMetallicRoughness: { baseColorFactor: [r, g, b, 1], metallicFactor: 0, roughnessFactor: 0.8 } });
  return wrapGlb({ asset: { version: "2.0" }, scene: 0, scenes: [{ nodes: nodes.map((_, i) => i) }], nodes, meshes, accessors: acc, bufferViews: views, buffers: [{ byteLength: off }], images: [{ bufferView: pic, mimeType: "image/png" }], textures: [{ source: 0 }], materials: [{ pbrMetallicRoughness: { baseColorTexture: { index: 0 }, metallicFactor: 0, roughnessFactor: 0.8 } }, solid(0.1, 0.5, 0.2), solid(0.7, 0.05, 0.05), solid(0.05, 0.1, 0.6)] }, Buffer.concat(chunks));
}
const claims = (extra) => wrapGlb({ asset: { version: "2.0" }, scene: 0, scenes: [{ nodes: [0] }], nodes: [{ mesh: 0 }], meshes: [{ primitives: [{ attributes: { POSITION: 0 } }] }], accessors: [{ componentType: 5126, count: 3, type: "VEC3" }], ...extra }, Buffer.alloc(4));

const Q = ["shape", "safe", "clean", "good"];
const judge = (n, over) => ({ model: "m" + n, maker: ["Alpha", "Beta", "Gamma"][n], shape: "yes", safe: "yes", clean: "yes", good: "yes", why: "", ...over });
const verdict = (marks = {}, judges, outcome = "founder", reason = "") => ({ judges: judges || [judge(0), judge(1), judge(2)], shape: "ok", safe: "ok", clean: "ok", good: "ok", ...marks, outcome, reason, at: 1 });
const HOSTILE = '<img src=x onerror="window.__pwned=1">';
const GOOD = model(0), OTHER = model(3);
const card = (id, name, extra) => ({ id: id.padEnd(20, "0"), name, about: "", category: "animals", maker: { name: "Sam", id: "p1" }, stars: 0, remixes: 0, featured: false, starter: false, approvedAt: 0, licence: "CC BY 4.0", credit: "", remixedFrom: null, picture: "", size: GOOD.length, tris: 72, sha256: sha(GOOD), state: "pending", verdict: "", reports: 0, parent: "", ...extra });
const W = {};
const SWATCH = png(64, 64, (x, y) => ((x - 32) ** 2 + (y - 32) ** 2 < 500 ? [200, 90, 40] : [217, 217, 217]));
const pic = (id, seed, state = "ok", extra) => ({ id, seed, model: "stand-in", at: 1, sha256: sha(id + seed), type: "image/png", size: SWATCH.length, kept: false, check: { state, why: state === "ok" ? [] : state === "wrong" ? ["It has 3 legs instead of 4."] : ["The check gave no usable answer."] }, ...extra });
const subject = (id, name, extra) => ({ id, category: "animals", name, about: "A thing.", prompt: "A small friendly " + name + ", one single object, plain background", expect: { legs: 4, tail: 1 }, remixIdeas: [], first: true, picture: { model: "", seed: null, date: "" }, ...extra });
function reset() {
  Object.assign(W, { founder: true, calls: [], files: {}, queue: [], starters: { approved: 12, needed: 50 }, open: false, history: [], examPassed: false, states: {}, awarded: null, decided: [], posted: {}, judged: {}, failPictures: {}, slow: 0, reports: [], reportDone: [], uploads: [], settings: [], exam: [], examTable: { ok: true, examPassed: false, message: "The exam has not been run yet.", examples: 0, rows: [] }, picture: null, month: null, starterList: null, pics: [], made: [], kept: [], makeSlow: 0, running: 0, most: 0, plan: {}, dailyAt: 0, forbidMake: false, picsFail: "", left: 250, later: {} });
}
reset();
function server(req, res, rest) {
  const parts = []; req.on("data", (d) => parts.push(d)); req.on("end", async () => {
    const body = Buffer.concat(parts), [p, qs] = rest.split("?"), seg = p.split("/").filter(Boolean), js = (x, c = 200) => { res.statusCode = c; res.setHeader("Content-Type", "application/json"); res.end(JSON.stringify(x)); };
    W.calls.push(req.method + " " + rest);
    if (seg[0] === "review" && !W.founder) return js({ ok: false, error: "forbidden", message: "Only Syok's review can do that." }, 403);
    if (!seg.length) return js({ ok: true, open: W.open, founder: W.founder, categories: [], month: W.month, theme: null, rows: {} });
    if (p === "/review/queue") return js({ ok: true, items: W.queue, history: W.history, starters: W.starters, open: W.open, examPassed: W.examPassed });
    if (seg[0] === "review" && seg[2] === "file") { const f = W.files[seg[1]]; if (f === null) return js({ ok: false, message: "The maker's file is gone." }, 404); res.setHeader("Content-Type", "model/gltf-binary"); return res.end(f || GOOD); }
    if (seg[0] === "review" && seg[2] === "pictures") { const b = JSON.parse(body); if (W.slow) await new Promise((r) => setTimeout(r, W.slow)); if (W.failPictures[seg[1]]) return js({ ok: false, message: W.failPictures[seg[1]] }, 500); W.posted[seg[1]] = b; const v = W.judged[seg[1]] || verdict();
      // like judges.ts: a refusal that comes only from silent judges is returned without a state, and nothing is kept
      if (v.judges.some((j) => j.failed) && v.outcome !== "founder") return js({ ok: true, verdict: v }); return js({ ok: true, verdict: v, state: v.outcome === "block" ? "blocked" : v.outcome === "return" ? "returned" : "pending" }); }
    if (seg[0] === "review" && seg[2] === "decide") { W.decided.push({ id: seg[1], ...JSON.parse(body) }); if (W.slow) await new Promise((r) => setTimeout(r, W.slow)); return js({ ok: true }); }
    if (seg[0] === "m" && seg[2] === "picture") { res.setHeader("Content-Type", "image/jpeg"); return res.end(W.picture); }
    if (p === "/review/reports") return js({ ok: true, items: W.reports });
    if (seg[1] === "reports") { W.reportDone.push({ id: seg[2], ...JSON.parse(body) }); return js({ ok: true }); }
    if (p === "/review/starter") { const h = req.headers; if (decodeURIComponent(h["x-name"]).startsWith("Bad one")) return js({ ok: false, message: "This model has no shape." }, 400); W.uploads.push({ name: decodeURIComponent(h["x-name"]), about: h["x-about"], category: decodeURIComponent(h["x-category"]), size: body.length, type: h["content-type"] }); return js({ ok: true, id: "s", state: "pending" }); }
    if (p === "/list") return js({ ok: true, items: [card("found", HOSTILE, { state: "approved" })].filter(() => !/q=zzz/.test(qs)), next: null });
    if (p === "/review/open") { const on = JSON.parse(body).on; if (on && W.openRefuse) return js({ ok: false, message: W.openRefuse }, 409); W.open = on; W.settings.push(["open", on]); return js({ ok: true, on, open: on, message: on ? "The gallery is open." : "The gallery is closed." }); }
    if (/^\/review\/(feature|month|theme|awards)$/.test(p) && req.method === "POST") { const b = JSON.parse(body); W.settings.push([seg[1], b]); if (seg[1] === "awards") W.awarded = b.id; return js({ ok: true }); }
    if (p === "/review/awards") return js({ ok: true, year: Number(new URLSearchParams(qs).get("year")), categories: { animals: { candidates: [card("cand", "Candidate fox", { stars: 4 })], confirmed: W.awarded }, toys: { candidates: [], confirmed: null } } });
    if (p === "/review/exam/one") { const b = JSON.parse(body); if (b.camera !== 2) return js({ ok: false, message: "old page" }, 409); if (b.label === "explode") return js({ ok: false, message: "A candidate timed out." }, 500); W.exam.push(b); W.examTable = { ...W.examTable, examples: W.exam.length }; return js({ ok: true }); }
    if (p === "/review/exam") return js(W.examTable);
    if (p === "/review/starter-pictures") return W.picsFail ? js({ ok: false, message: W.picsFail }, 500) : js({ ok: true, model: "stand-in", neurons: { picture: 109, check: 41 }, left: W.left, items: W.pics });
    if (p === "/review/starter-picture" && req.method === "POST") {
      const b = JSON.parse(body); W.made.push(b);
      const no = (W.later[b.id] || []).shift(); if (no) return js({ ok: false, error: no, message: "Not just now: " + no }, no === "busy" ? 409 : 429);
      if (W.forbidMake) return js({ ok: false, error: "forbidden", message: "Only Syok's review can do that." }, 403);
      if (W.dailyAt && W.made.length >= W.dailyAt) return js({ ok: false, error: "daily_limit", message: "That is all the pictures for today." }, 429);
      W.most = Math.max(W.most, ++W.running); if (W.makeSlow) await new Promise((r) => setTimeout(r, W.makeSlow)); W.running--;
      const todo = W.plan[b.id] || [], what = todo.length ? todo.shift() : "ok"; if (what === "fail") return js({ ok: false, message: "The picture model did not answer." }, 502);
      const item = pic(b.id, b.seed, what); W.pics = [...W.pics.filter((x) => x.id !== b.id), item]; return js({ ok: true, item });
    }
    if (p === "/review/starter-picture/keep") { const b = JSON.parse(body); W.kept.push(b); const no = (W.later.keep || []).shift(); if (no) return js({ ok: false, error: no, message: "Not just now: " + no }, 429); const item = W.pics.find((x) => x.id === b.id); item.kept = b.on; return js({ ok: true, item }); }
    if (seg[0] === "starter-picture") { res.setHeader("Content-Type", "image/png"); return res.end(SWATCH); }
    js({ ok: false, message: "That page was not found." }, 404);
  });
}

(async () => {
  await t("names and categories are guessed from file names; an unknown one is left to the reviewer", () => {
    assert.deepStrictEqual(["red_fire-truck_v2 (1).glb", "SleepingCat.glb", "car02.glb", "carpet.glb"].map((f) => [R.guessName(f), R.guessCategory(f)]), [["Red fire truck", "vehicles"], ["Sleeping Cat", "animals"], ["Car", "vehicles"], ["Carpet", ""]]);
    assert.strictEqual(R.guessName("123.glb"), "Starter model"); assert.ok(R.guessName("a".repeat(200) + ".glb").length <= 60);
  });
  const ab = (b) => b.buffer.slice(b.byteOffset, b.byteOffset + b.byteLength);
  await t("a file is refused before loading: outside addresses, too many triangles, not a GLB", () => {
    assert.strictEqual(R.inspect(ab(GOOD)).tris, 72);
    assert.throws(() => R.inspect(ab(claims({ images: [{ uri: "https://example.invalid/a.png" }] }))), /outside itself/);
    assert.throws(() => R.inspect(ab(claims({ buffers: [{ uri: "other.bin", byteLength: 4 }] }))), /outside itself/);
    assert.throws(() => R.inspect(ab(claims({ accessors: [{ count: 3000003, componentType: 5126, type: "VEC3" }] }))), /1,000,000/);
    assert.throws(() => R.inspect(ab(claims({ nodes: Array.from({ length: 11 }, () => ({ mesh: 0 })), accessors: [{ count: 300000, componentType: 5126, type: "VEC3" }] }))), /1,000,000/, "counted once for each place it is drawn");
    assert.strictEqual(R.inspect(ab(claims({ accessors: [{ count: 3000000, componentType: 5126, type: "VEC3" }] }))).tris, 1000000);
    assert.throws(() => R.inspect(new ArrayBuffer(40)), /not a GLB/);
  });
  // ================================================================== Chromium
  let chromium; try { ({ chromium } = require("playwright")); } catch { if (process.env.REQUIRE_BROWSER) throw new Error("REQUIRE_BROWSER is set but Playwright is not installed"); console.log("feature-review browser tests: skipped (Playwright is not installed here)"); return done(); }
  let br; try { br = await chromium.launch({ args: ["--use-gl=angle", "--use-angle=swiftshader", "--enable-unsafe-swiftshader", "--ignore-gpu-blocklist"] }); } catch (e) { if (process.env.REQUIRE_BROWSER) throw e; console.log("feature-review browser tests: skipped (no browser: " + String(e.message).split("\n")[0] + ")"); return done(); }
  const THREE_DIR = [process.env.THREE_DIR, path.join(root, "node_modules", "three")].filter(Boolean).find((d) => fs.existsSync(path.join(d, "build/three.module.js")));
  const IMPORTMAP = `<script type="importmap">{"imports":{"three":"https://cdn.jsdelivr.net/npm/three@0.186.1/build/three.module.js","three/addons/":"https://cdn.jsdelivr.net/npm/three@0.186.1/examples/jsm/"}}</script>`;
  const html = `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">${IMPORTMAP}<link rel="stylesheet" href="/app/mesh3d-blender.css"><style>body{margin:0;background:#07050E;color:#eee;font:13px system-ui}.sheet{visibility:hidden}.sheet.open{visibility:visible}</style></head><body>
<aside id="sheet-mesh" class="sheet wide open"><div id="m3Root"></div></aside><script src="/app/mesh3d-core.js"></script><script src="/app/mesh3d.js"></script>
<script>window.SyokMesh3D.init({ api: async () => ({ text: "{}" }), apiRaw: (p, o) => fetch(p, o), openSheet() {}, showToast() {} }); window.SyokMesh3D.onOpen();</script></body></html>`;
  const web = http.createServer((req, res) => { const u = decodeURIComponent(req.url.split("?")[0]); if (u === "/v1/community3d" || u.startsWith("/v1/community3d/")) return server(req, res, req.url.slice(15)); if (u === "/") { res.setHeader("Content-Type", "text/html"); return res.end(html); } const f = path.join(root, u); if (fs.existsSync(f) && fs.statSync(f).isFile()) { res.setHeader("Content-Type", f.endsWith(".css") ? "text/css" : f.endsWith(".wasm") ? "application/wasm" : "text/javascript"); return fs.createReadStream(f).pipe(res); } res.statusCode = 404; res.end("no"); });
  await new Promise((r) => web.listen(0, "127.0.0.1", r));
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "review-"));
  try {
    const ctx = await br.newContext({ viewport: { width: 1280, height: 800 } }), errors = [], outside = [], dialogs = []; let yes = true;
    if (THREE_DIR) await ctx.route("https://cdn.jsdelivr.net/npm/three@0.186.1/**", (r) => r.fulfill({ status: 200, contentType: "text/javascript", headers: { "access-control-allow-origin": "*" }, body: fs.readFileSync(path.join(THREE_DIR, r.request().url().split("/three@0.186.1/")[1])) }));
    // The project's own starter list and pictures, answered here: nothing goes to the internet.
    await ctx.route("https://raw.githubusercontent.com/syok-labs/syok-3d-studio/main/docs/community/starters.json", (r) => r.fulfill({ status: W.starterList ? 200 : 404, headers: { "access-control-allow-origin": "*" }, body: W.starterList ? JSON.stringify({ version: 1, starters: W.starterList }) : "" }));
    await ctx.route("https://raw.githubusercontent.com/syok-labs/syok-3d-studio/main/docs/community/pictures/**", (r) => r.fulfill({ status: 200, contentType: "image/png", headers: { "access-control-allow-origin": "*" }, body: SWATCH }));
    const page = await ctx.newPage(); page.on("pageerror", (e) => errors.push(e.message)); page.on("console", (m) => { if ((m.type() === "error" || /THREE\./.test(m.text())) && !/net::ERR|Failed to load resource|GPU stall/.test(m.text())) errors.push("console: " + m.text()); });
    page.on("dialog", (d) => { dialogs.push(d.message()); return yes ? d.accept() : d.dismiss(); }); page.on("request", (r) => { if (/example\.invalid/.test(r.url())) outside.push(r.url()); });
    await page.goto(`http://127.0.0.1:${web.address().port}/`); await page.waitForFunction(() => window.SyokMesh3DPro && window.SyokMesh3DPro.layout && window.SyokMesh3DReview, null, { timeout: 90000 });
    const shot = async (name) => { if (process.env.SHOTS) await page.screenshot({ path: path.join(process.env.SHOTS, name + ".png") }); };
    const openIt = () => page.evaluate(() => { window.SyokMesh3DReview.close(); return window.SyokMesh3DReview.open(); }); // each check starts with a new window
    const shut = () => page.evaluate(() => window.SyokMesh3DReview.close());
    const ready = () => page.waitForFunction(() => { const b = document.querySelector("#m3Review .m3rv-approve"); return b && !b.disabled; }, null, { timeout: 60000 });
    const text = (sel) => page.textContent(sel), body = () => page.textContent("#m3Review .m3rv-body");
    const tab = async (id) => { await page.click(`#m3Review [data-tab=${id}]`); await page.waitForFunction(() => !/^Loading…$/.test(document.querySelector(".m3rv-body").textContent)); };
    const pictureCount = () => page.waitForFunction(() => document.querySelectorAll("#m3Review .pics img").length === 8 && [...document.querySelectorAll("#m3Review .pics img")].every((i) => i.complete && i.naturalWidth === 640), null, { timeout: 60000 });
    const call = (re) => W.calls.filter((c) => re.test(c)).length;

    await t("not the reviewer: nothing opens and no review route is asked for", async () => { W.founder = false; assert.strictEqual(await openIt(), false); assert.strictEqual(await page.$("#m3Review"), null); assert.strictEqual(call(/review/), 0); assert.ok(/only for Syok/.test(await page.evaluate(() => window.SyokMesh3D._state().note))); });

    let shots;
    const measure = (list) => page.evaluate(async (list) => {
      const out = [];
      for (const s of list) { const i = new Image(); i.src = "data:image/jpeg;base64," + s.b64; await i.decode(); const c = document.createElement("canvas"); c.width = i.width; c.height = i.height; const x = c.getContext("2d"); x.drawImage(i, 0, 0); const d = x.getImageData(0, 0, i.width, i.height).data; let n = 0, edge = 0; for (let k = 0, p = 0; k < d.length; k += 4, p++) if (Math.abs(d[k] - d[0]) + Math.abs(d[k + 1] - d[1]) + Math.abs(d[k + 2] - d[2]) > 24) { n++; const px = p % i.width, py = (p / i.width) | 0; if (px < 2 || py < 2 || px > i.width - 3 || py > i.height - 3) edge++; } out.push({ side: s.side, w: i.width, h: i.height, bytes: atob(s.b64).length, part: n / (i.width * i.height), edge, corner: [d[0], d[1], d[2]] }); }
      return out;
    }, list);
    const eight = (b64) => page.evaluate(async (b64) => window.SyokMesh3DReview.eightPictures(Uint8Array.from(atob(b64), (c) => c.charCodeAt(0))), b64);
    await t("eight pictures: named sides, 640×640, under 300 KB, grey background, not blank, whole model in view, all different", async () => {
      shots = await eight(GOOD.toString("base64")); assert.deepStrictEqual(shots.map((s) => s.side), R.SIDES.map((s, n) => s + ({ 1: ", from below", 5: ", from below", 3: ", from above", 7: ", from above" }[n] || ""))); const m = await measure(shots);
      for (const x of m) { assert.ok(x.w === 640 && x.h === 640 && x.bytes < 300 * 1024 && x.part > 0.05 && x.part < 0.85 && x.edge === 0, JSON.stringify(x)); assert.ok(x.corner.every((v) => v > 195 && v < 235), "light grey: " + x.corner); }
      assert.strictEqual(new Set(shots.map((s) => s.b64)).size, 8); return Math.max(...m.map((x) => x.bytes)) + " bytes at most";
    });
    await t("two pictures look from below, so a leg in the middle can not hide", async () => {
      assert.strictEqual(R.CAMERA, 2); assert.deepStrictEqual(R.HEIGHT.map((h, n) => (h < 0 ? n : -1)).filter((n) => n >= 0), [1, 5]); assert.ok(R.HEIGHT.filter((h) => h < 0).every((h) => h <= -40));
    });
    await t("the same file gives the same pictures", async () => { assert.deepStrictEqual((await eight(GOOD.toString("base64"))).map((s) => sha(s.b64)), shots.map((s) => sha(s.b64))); });
    await t("a picture that is too big is saved at a lower quality, and refused when even that is too big", async () => {
      const r = await page.evaluate(() => { const c = document.createElement("canvas"); c.width = c.height = 640; const x = c.getContext("2d"), d = x.createImageData(640, 640); let n = 1; for (let i = 0; i < d.data.length; i++) { n = (n * 48271) % 2147483647; d.data[i] = i % 4 === 3 ? 255 : n & 255; } x.putImageData(d, 0, 0); const first = atob(c.toDataURL("image/jpeg", 0.85).split(",")[1]).length, got = atob(window.SyokMesh3DReview._fit(c, 200 * 1024)).length; let refused = false; try { window.SyokMesh3DReview._fit(c, 1000); } catch { refused = true; } return { first, got, refused }; });
      assert.ok(r.first > 200 * 1024 && r.got < 200 * 1024 && r.refused, JSON.stringify(r));
    });
    await t("refused: over 1,000,000 triangles, an outside address (never called), a broken picture, no shape, not a model", async () => {
      const why = (buf) => eight(buf.toString("base64")).then(() => "taken", (e) => e.message);
      assert.ok(/1,000,000/.test(await why(claims({ accessors: [{ count: 3000003, componentType: 5126, type: "VEC3" }] }))));
      assert.ok(/outside itself/.test(await why(claims({ images: [{ uri: "https://example.invalid/a.png" }] })))); assert.deepStrictEqual(outside, []);
      assert.ok(/picture inside the file is broken/.test(await why(claims({ images: [{ bufferView: 0, mimeType: "image/png" }], bufferViews: [{ buffer: 0, byteLength: 4 }], buffers: [{ byteLength: 4 }] }))));
      assert.ok(/No 3D shape|could not be opened/.test(await why(wrapGlb({ asset: { version: "2.0" }, scene: 0, scenes: [{ nodes: [] }] }, Buffer.alloc(4))))); assert.ok(/not a GLB/.test(await why(Buffer.from("hello there, not a model at all"))));
    });
    await t("a packed (meshopt) file from the Studio's own compressor is pictured too", async () => {
      const r = await page.evaluate(async () => { const G = window.SyokMesh3DGlbCompress, eng = await G.loadEngine(), pos = [], idx = []; for (let i = 0; i < 8; i++) pos.push(i & 1 ? 0.4 : -0.4, i & 2 ? 1 : 0, i & 4 ? 0.2 : -0.2); idx.push(0, 2, 3, 0, 3, 1, 4, 5, 7, 4, 7, 6, 0, 1, 5, 0, 5, 4, 2, 6, 7, 2, 7, 3, 0, 4, 6, 0, 6, 2, 1, 3, 7, 1, 7, 5); const out = await G.compress([{ name: "box", pos: Float32Array.from(pos), idx: Uint32Array.from(idx), color: [0.7, 0.1, 0.1] }], { preset: "safe" }, eng); return { packed: new TextDecoder().decode(out.glb).includes("EXT_meshopt_compression"), shots: (await window.SyokMesh3DReview.eightPictures(out.glb)).map((s) => s.b64.length) }; });
      assert.ok(r.packed && r.shots.length === 8, JSON.stringify(r));
    });
    errors.length = 0; // the two broken files above make the loader complain, as it should
    W.picture = Buffer.from(shots[0].b64, "base64");

    await t("a card without pictures: real file checked, turning model, eight pictures sent, the judges' table", async () => {
      reset(); W.picture = Buffer.from(shots[0].b64, "base64"); W.queue = [card("a1", "Blue goat", { about: "A goat.", parent: "zz", remixedFrom: { id: "zz", note: "Goat by Kim" } }), card("a2", "Second")]; W.slow = 700;
      assert.strictEqual(await openIt(), true); await page.waitForFunction(() => /The three judges are looking/.test(document.body.textContent), null, { timeout: 60000 }); assert.ok(await page.isDisabled(".m3rv-approve")); await page.keyboard.press("a"); assert.strictEqual(W.decided.length, 0, "nothing before the judges");
      await ready(); W.slow = 0; await pictureCount(); assert.ok(await page.$("#m3Review .turn canvas"));
      const p = W.posted[W.queue[0].id]; assert.ok(p.pictures.length === 8 && p.sha256 === sha(GOOD) && p.pictures.every((b) => Buffer.from(b, "base64").subarray(0, 2).toString("hex") === "ffd8"));
      const s = await body(); for (const x of ["1 of 2 waiting", "Blue goat", "By Sam", "Category: animals", "CC BY 4.0", "Remixed from: Goat by Kim", "Shape", "Safe", "Free of brands and characters", "Good enough", "✓ OK", "Alpha"]) assert.ok(s.includes(x), x); await shot("review-1280-waiting");
    });
    await t("the model turns by dragging and by the arrow keys, and zooms with the wheel", async () => {
      const see = () => page.evaluate(() => new Promise((r) => requestAnimationFrame(() => r(1))).then(() => null)).then(() => page.locator("#m3Review .turn canvas").screenshot()).then(sha);
      const a = await see(), b = await page.locator("#m3Review .turn canvas").boundingBox(); await page.mouse.move(b.x + 100, b.y + 150); await page.mouse.down(); await page.mouse.move(b.x + 260, b.y + 150, { steps: 4 }); await page.mouse.up(); const c = await see(); assert.notStrictEqual(a, c);
      await page.focus("#m3Review .turn canvas"); await page.keyboard.press("ArrowRight"); const d = await see(); assert.notStrictEqual(c, d); await page.mouse.move(b.x + 100, b.y + 150); await page.mouse.wheel(0, -400); await page.waitForTimeout(100); assert.notStrictEqual(d, await see());
    });
    await t("Approve by the A key: sent once, no question when nothing is red, the next card loads by itself", async () => {
      dialogs.length = 0; W.slow = 400; await page.keyboard.press("a"); await page.keyboard.press("a"); await page.waitForFunction(() => /Approved “Blue goat”/.test(document.body.textContent)); W.slow = 0; assert.deepStrictEqual(W.decided, [{ id: card("a1").id, approve: true, reason: "" }]); assert.deepStrictEqual(dialogs, []);
      await ready(); assert.ok(/1 of 1 waiting/.test(await body()) && /Second/.test(await text("#m3rvName")));
    });
    await t("Reject: R opens the box, a reason is needed, four ready sentences, keys typed there do not decide", async () => {
      await page.keyboard.press("r"); assert.strictEqual(await page.$$eval(".m3rv-reason", (x) => x.length), 4); await page.click(".m3rv-send"); assert.ok(/Write a reason first/.test(await text("#m3rvRejErr"))); assert.strictEqual(W.decided.length, 1);
      await page.fill(".rej textarea", ""); await page.type(".rej textarea", "a r a"); assert.strictEqual(W.decided.length, 1); await page.click(".m3rv-reason >> nth=1"); assert.ok(/known brand/.test(await page.inputValue(".rej textarea"))); await shot("review-1280-reject"); await page.click(".m3rv-send");
      await page.waitForFunction(() => /Nothing is waiting/.test(document.body.textContent)); assert.ok(W.decided[1].approve === false && /known brand/.test(W.decided[1].reason));
    });
    await t("Escape closes the box first, then the window; the keys never reach the Studio behind", async () => {
      W.queue = [card("b1", "Stay", { verdict: verdict() })]; await tab("waiting"); await ready(); await page.evaluate(() => { window.__keys = 0; document.addEventListener("keydown", () => window.__keys++); });
      await page.keyboard.press("r"); await page.keyboard.press("Escape"); assert.strictEqual(await page.$(".rej"), null); await page.keyboard.press("x"); await page.keyboard.press("Control+z"); await page.keyboard.press("Escape"); assert.strictEqual(await page.$("#m3Review"), null); assert.strictEqual(await page.evaluate(() => window.__keys), 0);
    });
    await t("a checked card shows the stored pictures and is not judged again", async () => { W.calls.length = 0; W.queue = [card("b1", "Seen", { verdict: JSON.stringify(verdict()) })]; await openIt(); await ready(); await pictureCount(); assert.strictEqual(call(/picture\//), 8); assert.strictEqual(call(/pictures$/), 0); await page.click(".m3rv-pic >> nth=2"); assert.ok(await page.$("#m3Review .big")); await page.keyboard.press("a"); assert.strictEqual(W.decided.length, 2); await page.keyboard.press("Escape"); assert.strictEqual(await page.$("#m3Review .big"), null); await shut(); });
    await t("a red mark: words as well as colour, and Approve asks first; No sends nothing", async () => {
      W.queue = [card("c1", "Reddish", { verdict: verdict({ safe: "red", shape: "flag" }, [judge(0, { safe: "no", shape: "no", why: "a sharp thing" }), judge(1), judge(2)]) })]; W.decided = []; await openIt(); await ready(); const s = await body(); assert.ok(s.includes("● Red") && s.includes("⚑ Flag") && s.includes("✗ no") && s.includes("a sharp thing")); await shot("review-1280-flagged");
      yes = false; dialogs.length = 0; await page.keyboard.press("a"); await page.click(".m3rv-approve"); assert.strictEqual(dialogs.length, 2); assert.ok(/Flagged red: Safe/.test(dialogs[0])); assert.strictEqual(W.decided.length, 0); yes = true; await page.click(".m3rv-approve"); await page.waitForFunction(() => /Nothing is waiting/.test(document.body.textContent)); assert.strictEqual(W.decided.length, 1); await shut();
    });
    await t("a blocked card: Approve is off with the reason, the A key does nothing, Reject still works", async () => {
      W.queue = [card("d1", "Blocked one", { verdict: verdict({ clean: "block" }, [judge(0, { clean: "no" }), judge(1, { clean: "no" }), judge(2)], "block", "It shows a famous character.") })]; W.decided = []; await openIt(); await page.waitForFunction(() => /fingerprint|judges blocked/.test((document.getElementById("m3rvWhy") || {}).textContent || ""));
      await page.waitForSelector("#m3Review .turn canvas"); assert.ok(await page.isDisabled(".m3rv-approve")); assert.ok(/famous character/.test(await text("#m3rvWhy"))); assert.ok((await body()).includes("✕ Block")); await page.keyboard.press("a"); assert.strictEqual(W.decided.length, 0); assert.ok(await page.isEnabled(".m3rv-reject")); await shot("review-1280-blocked"); await shut();
    });
    await t("a judge that failed says it did not answer", async () => {
      W.queue = [card("e1", "Half judged", { verdict: verdict({ shape: "flag", safe: "red", clean: "red" }, [judge(0), judge(1, { shape: "no", safe: "no", clean: "no", good: "no", failed: true }), judge(2)]) })]; await openIt(); await ready(); assert.ok(/did not answer \(counts as no\)/.test(await body())); assert.strictEqual(await page.$$eval("#m3rvVerdict td", (x) => x.length), 9); await shot("review-1280-failed-judge"); await shut();
    });
    await t("a file that is not the one shared: refused, no pictures sent, Approve stays off even with an old verdict", async () => {
      W.posted = {}; W.calls.length = 0; W.queue = [card("f1", "Swapped"), card("f2", "Swapped and judged", { verdict: verdict() })]; W.files = { [card("f1").id]: OTHER, [card("f2").id]: OTHER }; await openIt(); await page.waitForFunction(() => /fingerprint does not match/.test(document.body.textContent)); await page.waitForTimeout(500);
      assert.ok(await page.isDisabled(".m3rv-approve")); assert.strictEqual(call(/pictures$/), 0); assert.strictEqual(await page.$("#m3Review .turn canvas"), null); await page.click(".m3rv-next"); await page.waitForFunction(() => /Swapped and judged/.test(document.getElementById("m3rvName").textContent) && /fingerprint/.test((document.getElementById("m3rvWhy") || {}).textContent || "")); assert.ok(await page.isDisabled(".m3rv-approve")); await shot("review-1280-wrong-file"); await shut(); W.files = {};
    });
    await t("judges not reached: says so, does not retry by itself, Try again works", async () => {
      W.queue = [card("g1", "Unlucky")]; W.failPictures = { [card("g1").id]: "The judges are busy." }; W.calls.length = 0; await openIt(); await page.waitForSelector(".m3rv-retry", { timeout: 60000 }); assert.ok(/Not checked: The judges are busy/.test(await body())); await page.waitForTimeout(800); assert.strictEqual(call(/pictures$/), 1); assert.ok(await page.isDisabled(".m3rv-approve")); W.failPictures = {}; await page.click(".m3rv-retry"); await ready(); assert.strictEqual(call(/pictures$/), 2); await shut();
    });
    await t("only silent judges refused: says so, nothing kept, Approve stays off, Try again works", async () => {
      const quiet = { shape: "no", safe: "no", clean: "no", good: "no", failed: true }; W.queue = [card("l1", "Silent")]; W.judged = { [card("l1").id]: verdict({ shape: "return", safe: "block", clean: "block", good: "return" }, [judge(0), judge(1, quiet), judge(2, quiet)], "block", "The check could not be finished.") }; W.calls.length = 0;
      await openIt(); await page.waitForSelector(".m3rv-retry", { timeout: 60000 }); const s = await body(); assert.ok(s.includes("A judge did not answer. Try again.") && s.includes("What came back (not kept)") && s.includes("did not answer (counts as no)"), s); assert.ok(await page.isDisabled(".m3rv-approve")); assert.ok(await page.isEnabled(".m3rv-reject")); await page.keyboard.press("a"); assert.strictEqual(call(/decide/), 0); await shot("review-1280-silent");
      W.judged = {}; await page.click(".m3rv-retry"); await ready(); assert.strictEqual(call(/pictures$/), 2); await shut();
    });
    await t("sent back or blocked by the judges themselves: no decision left, Next, and it is listed under Decided by the judges", async () => {
      W.queue = [card("m1", "Broken table"), card("m2", "Fine one", { verdict: verdict() })]; W.history = [card("m0", HOSTILE, { state: "blocked", reason: "It shows a brand.", verdict: verdict({ clean: "block" }, null, "block") })]; W.judged = { [card("m1").id]: verdict({ shape: "return" }, [judge(0, { shape: "no" }), judge(1, { shape: "no" }), judge(2)], "return", "Parts are missing.") }; W.calls.length = 0;
      await openIt(); await page.waitForSelector(".m3rv-after", { timeout: 60000 }); assert.ok(/Already sent back by the judges/.test(await body())); assert.strictEqual(await page.$(".m3rv-approve"), null); await page.keyboard.press("a"); await page.keyboard.press("r"); assert.strictEqual(await page.$(".rej"), null); assert.strictEqual(call(/decide/), 0);
      assert.ok(!(await page.isVisible("#m3rvHistory .item")), "closed until asked for"); await page.click(".m3rv-after"); await ready(); assert.ok(/1 of 1 waiting/.test(await body())); assert.ok(/Decided by the judges \(2\)/.test(await text("#m3rvHistory"))); await page.click("#m3rvHistory > summary"); const s = await text("#m3rvHistory"); assert.ok(s.includes("Broken table") && s.includes("Sent back") && s.includes("Parts are missing.") && s.includes(HOSTILE) && s.includes("Blocked"), s); await shot("review-1280-history"); await shut(); W.history = []; W.judged = {};
    });
    await t("Check all waiting: one after another, one failure does not stop the rest, the checked one is skipped", async () => {
      W.queue = [card("h0", "Done before", { verdict: verdict() }), card("h1", "One"), card("h2", "Two"), card("h3", "Three")]; W.failPictures = { [card("h2").id]: "A judge machine is off." }; W.posted = {}; W.calls.length = 0; await openIt(); await ready(); await page.click(".m3rv-all"); await page.waitForFunction(() => /Finished\./.test(document.body.textContent), null, { timeout: 90000 });
      assert.ok(/Finished\. 2 checked, 1 failed\./.test(await body()) && /Two: A judge machine is off/.test(await body())); assert.deepStrictEqual(Object.keys(W.posted).sort(), [card("h1").id, card("h3").id]); assert.strictEqual(call(/pictures$/), 3); await shot("review-1280-checkall"); await shut(); W.failPictures = {};
    });
    await t("Stop ends Check all after the card in hand", async () => {
      W.queue = [card("i0", "Ready", { verdict: verdict() }), card("i1", "One"), card("i2", "Two"), card("i3", "Three")]; W.calls.length = 0; W.slow = 1500; await openIt(); await ready(); await page.click(".m3rv-all"); await page.waitForSelector(".m3rv-stop"); await page.click(".m3rv-stop"); await page.waitForFunction(() => /Stopped\./.test(document.body.textContent), null, { timeout: 60000 }); W.slow = 0; assert.strictEqual(call(/pictures$/), 1); assert.ok(/2 not started/.test(await body())); await shut();
    });
    await t("a maker's words are only words", async () => {
      W.queue = [card("j1", HOSTILE, { about: "<script>window.__pwned=2</script>", maker: { name: "<b>boss</b>", id: "" }, remixedFrom: { id: "q", note: HOSTILE }, verdict: verdict({}, [judge(0, { why: HOSTILE, maker: "<i>x</i>" }), judge(1), judge(2)], "founder", HOSTILE) })]; W.reports = [{ id: "r1", model: card("r1", HOSTILE), state: "approved", reports: [{ id: "x", kind: "other", words: HOSTILE, at: 1 }] }];
      await openIt(); await ready(); assert.strictEqual(await text("#m3rvName"), HOSTILE); assert.ok((await body()).includes("<b>boss</b>")); await tab("reports"); assert.ok((await body()).includes(HOSTILE)); await tab("settings"); await page.click(".m3rv-search"); await page.waitForSelector("#m3rvFound .item"); assert.ok((await text("#m3rvFound")).includes(HOSTILE));
      assert.strictEqual(await page.evaluate(() => window.__pwned), undefined); assert.strictEqual(await page.$$eval("#m3Review b, #m3Review i, #m3Review script, #m3Review img[src=x]", (x) => x.filter((e) => /boss|^x$/.test(e.textContent) || e.tagName === "IMG").length), 0); await shut();
    });
    await t("Reports: kind, words and count; Keep and Take down (which asks first)", async () => {
      W.reports = [{ id: "r1", model: card("r1", "Toy car"), state: "approved", reports: [{ kind: "copied", words: "This is mine." }, { kind: "brand", words: "" }, { kind: "other", words: "" }] }, { id: "r2", model: card("r2", "Lamp"), state: "hidden", reports: [{ kind: "unsafe", words: "Sharp." }] }]; W.reportDone = []; await openIt(); await tab("reports"); const s = await body(); for (const x of ["Toy car", "3 reports", "Copied: This is mine.", "Brand or character", "1 report", "Unsafe: Sharp."]) assert.ok(s.includes(x), x); await shot("review-1280-reports");
      yes = false; await page.click(".m3rv-down >> nth=1"); assert.strictEqual(W.reportDone.length, 0); yes = true; await page.click(".m3rv-keep >> nth=0"); await page.waitForFunction(() => /Kept: Toy car/.test(document.body.textContent)); await page.click(".m3rv-down"); await page.waitForFunction(() => /Taken down: Lamp/.test(document.body.textContent)); assert.deepStrictEqual(W.reportDone, [{ id: "r1", keep: true }, { id: "r2", keep: false }]); W.reports = []; await tab("reports"); assert.ok(/No open reports/.test(await body())); await shut();
    });
    await t("Starter models: names and categories guessed, a missing category is asked for, one failure keeps the rest going", async () => {
      const files = ["red_truck.glb", "SleepingCat.glb", "mystery.glb", "bad_one_chair.glb", "notes.txt"].map((n) => { const f = path.join(tmp, n); fs.writeFileSync(f, GOOD); return f; }); W.uploads = [];
      await openIt(); await tab("starters"); assert.ok(/12 of 50 approved/.test(await body())); await page.setInputFiles("#m3rvStarterFiles", files);
      assert.strictEqual(await page.inputValue('[data-file="red_truck.glb"] input'), "Red truck"); assert.strictEqual(await page.inputValue('[data-file="red_truck.glb"] select'), "vehicles"); assert.strictEqual(await page.inputValue('[data-file="mystery.glb"] select'), ""); assert.ok(/Not a \.glb file/.test(await text('[data-file="notes.txt"]')));
      await page.fill('[data-file="SleepingCat.glb"] input', "Sleepy cat é"); await shot("review-1280-starters"); await page.click(".m3rv-upload"); await page.waitForFunction(() => /no shape/.test((document.querySelector('[data-file="bad_one_chair.glb"]') || {}).textContent || ""), null, { timeout: 30000 });
      assert.deepStrictEqual(W.uploads.map((u) => [u.name, u.category, u.about, u.size > 100, u.type]), [["Red truck", "vehicles", "", true, "model/gltf-binary"], ["Sleepy cat é", "animals", "", true, "model/gltf-binary"]]); assert.ok(/name and a category first/.test(await text('[data-file="mystery.glb"]')));
      await page.selectOption('[data-file="mystery.glb"] select', "toys"); await page.click(".m3rv-upload"); await page.waitForFunction(() => /Uploaded/.test(document.querySelector('[data-file="mystery.glb"]').textContent)); assert.strictEqual(W.uploads.length, 3, "a finished one is not sent twice"); await shut();
    });
    await t("Starter models: the model on screen is added without a file on the computer, cleaned like a shared one", async () => {
      await openIt(); await tab("starters"); assert.ok(await page.isDisabled(".m3rv-onscreen")); await shut();
      await page.evaluate(() => { window.SyokMesh3DPro._act("new"); window.SyokMesh3D.api().S.name = "Little red car"; }); W.uploads = [];
      await openIt(); await tab("starters"); await page.click(".m3rv-onscreen"); await page.waitForSelector('[data-file="Little red car.glb"]'); assert.strictEqual(await page.inputValue('[data-file="Little red car.glb"] select'), "vehicles");
      await page.click(".m3rv-upload"); await page.waitForFunction(() => /Uploaded/.test(document.querySelector('[data-file="Little red car.glb"]').textContent)); assert.strictEqual(W.uploads.length, 1); assert.strictEqual(W.uploads[0].name, "Little red car"); await shut();
    });
    await t("Gallery settings: the Open switch is off with the reason until 50 starters and a passed exam", async () => {
      W.examPassed = true; await openIt(); await tab("settings"); assert.ok(await page.isDisabled("#m3rvOpen")); assert.ok(/50 starter models are approved \(12 so far\)/.test(await text("#m3rvOpenWhy")));
      W.starters = { approved: 50, needed: 50 }; W.examPassed = false; await tab("settings"); assert.ok(await page.isDisabled("#m3rvOpen")); assert.ok(/pass the exam/.test(await text("#m3rvOpenWhy")));
      W.examPassed = true; W.openRefuse = "Not just now."; await tab("settings"); await page.click("#m3rvOpen"); await page.waitForFunction(() => /Not just now/.test(document.getElementById("m3rvSet").textContent)); assert.ok(!(await page.isChecked("#m3rvOpen")));
      W.openRefuse = ""; await page.click("#m3rvOpen"); await page.waitForFunction(() => /gallery is open/.test(document.getElementById("m3rvSet").textContent)); assert.ok(W.open && await page.isChecked("#m3rvOpen"));
    });
    await t("Gallery settings: featured, month, theme and yearly award send what they say", async () => {
      W.settings = []; const said = (re) => page.waitForFunction((s) => new RegExp(s).test(document.getElementById("m3rvSet").textContent), re.source);
      await page.fill("#m3rvQ", "zzz"); await page.click(".m3rv-search"); await page.waitForFunction(() => /No approved model/.test(document.getElementById("m3rvFound").textContent)); await page.fill("#m3rvQ", "fox"); await page.press("#m3rvQ", "Enter"); await page.waitForSelector("#m3rvFound .item");
      await page.click("#m3rvFound .m3rv-feature"); await said(/^Featured/); assert.ok(/Featured: on/.test(await text("#m3rvFound .m3rv-feature"))); await page.click("#m3rvFound .m3rv-feature"); await said(/Not featured/); await page.click("#m3rvFound .m3rv-month"); await said(/Model of the month/); await page.click(".m3rv-monthx"); await said(/no Model of the month/);
      await page.click(".m3rv-theme"); await said(/title, a sentence and a last day/); await page.fill("#m3rvTheme", "Sea week"); await page.fill("#m3rvThemeWords", "Make something from the sea."); await page.fill("#m3rvUntil", "2027-03-05"); await page.click(".m3rv-theme"); await said(/Theme saved/); await page.click(".m3rv-themex"); await said(/cleared/);
      await page.fill("#m3rvYear", "2027"); await page.dispatchEvent("#m3rvYear", "change"); await page.waitForFunction(() => /Candidate fox/.test(document.getElementById("m3rvAwards").textContent)); await page.click("#m3rvAwards .m3rv-award"); await said(/Award given/); await page.waitForSelector("#m3rvAwards .m3rv-unaward"); assert.ok(/Winner/.test(await text("#m3rvAwards"))); await shot("review-1280-settings"); await page.click("#m3rvAwards .m3rv-unaward"); await said(/taken back/); await page.waitForSelector("#m3rvAwards .m3rv-award");
      const id = card("found").id, fox = card("cand").id; assert.deepStrictEqual(W.settings, [["feature", { id, on: true }], ["feature", { id, on: false }], ["month", { id }], ["month", { id: null }], ["theme", { title: "Sea week", words: "Make something from the sea.", until: "2027-03-05" }], ["theme", { clear: true }], ["awards", { year: 2027, category: "animals", id: fox }], ["awards", { year: 2027, category: "animals", id: null }]]); await shut();
    });
    const exam = path.join(tmp, "exam"); fs.mkdirSync(exam); for (const n of ["one.glb", "two.glb", "extra.glb"]) fs.writeFileSync(path.join(exam, n), GOOD); const truth = (x) => Object.fromEntries(Q.map((k) => [k, x])), labels = (o) => fs.writeFileSync(path.join(exam, "labels.json"), JSON.stringify(o));
    const pick = (names) => page.setInputFiles("#m3rvExamFiles", names.map((n) => path.join(exam, n)));
    await t("Judge exam: a wrong or missing label sends nothing", async () => {
      await openIt(); await tab("exam"); W.exam = []; labels({ "one.glb": { label: "ok", truth: truth("yes") }, "gone.glb": { label: "x", truth: truth("no") }, "two.glb": { label: "y", truth: { shape: "maybe" } } }); await pick(["labels.json", "one.glb", "two.glb"]); await page.waitForFunction(() => /Nothing was sent/.test(document.getElementById("m3rvExamSay").textContent)); const s = await text("#m3rvExamSay"); assert.ok(/gone\.glb: the file is not there/.test(s) && /two\.glb: needs a label/.test(s), s); assert.strictEqual(W.exam.length, 0); await pick(["one.glb"]); await page.waitForFunction(() => /no labels\.json/.test(document.getElementById("m3rvExamSay").textContent));
    });
    await t("Judge exam with one press: the project's own examples are fetched, and one that is missing sends nothing", async () => {
      const set = path.join(root, "docs", "community", "exam"), all = Object.keys(JSON.parse(fs.readFileSync(path.join(set, "labels.json"), "utf8"))); assert.strictEqual(all.length, 38); for (const n of all) assert.ok(fs.existsSync(path.join(set, n)), n);
      const two = { "one.glb": { label: "press one", truth: truth("yes") }, "two.glb": { label: "press two", truth: truth("no") } }; let gone = true;
      await ctx.route("https://raw.githubusercontent.com/syok-labs/syok-3d-studio/main/docs/community/exam/**", (r) => { const n = r.request().url().split("/").pop(); if (gone && n === "two.glb") return r.fulfill({ status: 404, body: "" }); return r.fulfill({ status: 200, headers: { "access-control-allow-origin": "*" }, body: n === "labels.json" ? JSON.stringify(two) : GOOD }); });
      await openIt(); await tab("exam"); W.exam = []; await page.click(".m3rv-exam"); await page.waitForFunction(() => /could not be loaded/.test(document.getElementById("m3rvExamSay").textContent)); assert.strictEqual(W.exam.length, 0);
      gone = false; await page.click(".m3rv-exam"); await page.waitForFunction(() => /Finished\./.test(document.getElementById("m3rvExamSay").textContent), null, { timeout: 60000 }); assert.deepStrictEqual(W.exam.map((x) => [x.label, x.pictures.length]), [["press one", 8], ["press two", 8]]);  await page.evaluate(() => localStorage.removeItem("syok.c3dExamDone")); W.exam = [];
    });
    await t("Judge exam from a folder: pictured one by one, a failure named, and a second go does only what is left", async () => {
      labels({ "one.glb": { label: "good goat", truth: truth("yes") }, "two.glb": { label: "explode", truth: truth("no") } }); W.exam = []; await page.setInputFiles("#m3rvFolder", exam);
      await page.waitForFunction(() => /Finished\./.test(document.getElementById("m3rvExamSay").textContent), null, { timeout: 60000 }); let s = await text("#m3rvExamSay"); assert.ok(/1 of 2 examples answered/.test(s) && /do only the rest/.test(s) && /two\.glb: A candidate timed out/.test(s) && /Left out, not in labels\.json: extra\.glb/.test(s), s);
      assert.ok(W.exam.length === 1 && W.exam[0].label === "good goat" && W.exam[0].pictures.length === 8 && W.exam[0].truth.good === "yes");
      labels({ "one.glb": { label: "good goat", truth: truth("yes") }, "two.glb": { label: "bad goat", truth: truth("no") } }); W.examTable = { ok: true, examPassed: true, message: "", examples: 1, judges: ["@cf/a/m0", "@cf/b/m1", "@cf/c/m2"], rows: [{ judges: "m0 + m1 + m2", "wrong caught": "3 of 3", passed: true }], models: [{ model: "@cf/a/m0", maker: "Alpha", answered: 2, silent: 0 }] };
      await pick(["labels.json", "one.glb", "two.glb"]); await page.waitForFunction(() => /1 already answered/.test(document.getElementById("m3rvExamSay").textContent) && /Finished\. 1 of 1/.test(document.getElementById("m3rvExamSay").textContent), null, { timeout: 60000 }); assert.deepStrictEqual(W.exam.map((e) => e.label), ["good goat", "bad goat"]);
      await page.waitForSelector("#m3rvExam table"); const r = await text("#m3rvExam"); assert.ok(/exam is passed/.test(r) && /Chosen judges: m0, m1, m2/.test(r) && /3 of 3/.test(r) && /Alpha/.test(r), r); await shot("review-1280-exam");
      W.examTable = { ...W.examTable, examples: 0 }; W.exam = []; await pick(["labels.json", "one.glb", "two.glb"]); await page.waitForFunction(() => /Finished\. 2 of 2/.test(document.getElementById("m3rvExamSay").textContent), null, { timeout: 60000 }); assert.strictEqual(W.exam.length, 2, "Syok holds none any more, so all are done again"); await shut();
    });
    await t("390 px wide: every tab fits, the buttons are reachable, text is at most 13.5 px", async () => {
      await page.setViewportSize({ width: 390, height: 800 }); W.queue = [card("k1", "A very long model name that has to wrap onto more than one line on a phone", { verdict: verdict({ safe: "red", clean: "block" }, [judge(0, { safe: "no" }), judge(1, { failed: true, safe: "no", clean: "no", shape: "no", good: "no" }), judge(2)], "founder") })]; W.reports = [{ id: "r1", model: card("r1", "Toy car"), state: "approved", reports: [{ kind: "copied", words: "x".repeat(200) }] }]; W.history = [card("k0", "Gone", { state: "returned", reason: "x".repeat(150), verdict: verdict() })];
      const fits = async (name) => { const r = await page.evaluate(() => { const b = document.querySelector(".m3rv-body"), w = document.documentElement.clientWidth; const out = [...document.querySelectorAll("#m3Review button, #m3Review input, #m3Review select, #m3Review table")].filter((e) => { const x = e.getBoundingClientRect(); return x.width && (x.left < -1 || x.right > w + 1); }).map((e) => e.className || e.tagName); const big = [...document.querySelectorAll("#m3Review *")].filter((e) => parseFloat(getComputedStyle(e).fontSize) > 13.5).length; return { over: b.scrollWidth - b.clientWidth, out, big }; }); assert.deepStrictEqual(r, { over: 0, out: [], big: 0 }, name); };
      await openIt(); await ready(); await pictureCount(); await fits("waiting"); await shot("review-390-waiting"); await page.locator(".m3rv-approve").scrollIntoViewIfNeeded(); const b = await page.locator(".m3rv-approve").boundingBox(); assert.ok(b.y + b.height <= 800); await page.keyboard.press("r"); await fits("reject"); await shot("review-390-reject"); await page.evaluate(() => { document.querySelector(".m3rv-body").scrollTop = 420; }); await shot("review-390-verdict");
      for (const id of ["reports", "starters", "settings", "exam"]) { await tab(id); if (id === "starters") await page.setInputFiles("#m3rvStarterFiles", [path.join(tmp, "red_truck.glb"), path.join(tmp, "mystery.glb")]); if (id === "settings") { await page.click(".m3rv-search"); await page.waitForSelector("#m3rvFound .item"); } if (id === "exam") await page.waitForSelector("#m3rvExam table"); await fits(id); await shot("review-390-" + id); }
      await page.click(".m3rv-x"); assert.strictEqual(await page.$("#m3Review"), null);
    });
    // ------------------------------------------------------------- starter pictures (stand-in only: no picture is really made)
    const inRepo = { model: "some/model", seed: 1, date: "2026-12-29" };
    const LIST = () => [subject("animals-fox", "Red fox", { picture: inRepo }), subject("animals-owl", "Sleepy owl"), subject("animals-frog", "Happy frog"), subject("animals-cat", "Round cat"), subject("animals-dog", "Little dog"), subject("animals-bee", "Busy bee", { first: false }), subject("animals-ant", "Tiny ant", { first: false })];
    const pics = async (extra) => { reset(); W.starterList = LIST(); Object.assign(W, extra); await page.setViewportSize({ width: 1366, height: 800 }); await openIt(); await tab("starters"); await page.waitForSelector("#m3rvPics .sp-card"); };
    const count = () => text("#m3rvPicsCount"), cardText = (id) => text(`[data-sp="${id}"]`), summary = () => page.waitForSelector("#m3rvPicsSum", { timeout: 30000 }).then(() => text("#m3rvPicsSum"));
    const loaded = () => page.waitForFunction(() => [...document.querySelectorAll(".sp-card img")].length > 0 && [...document.querySelectorAll(".sp-card img")].every((i) => { i.loading = "eager"; return i.complete && i.naturalWidth > 0; }) && !/Loading…/.test(document.getElementById("m3rvPics").textContent));
    const ids = () => W.made.map((x) => x.id).sort();

    await t("Starter pictures: opening the tab starts nothing; counts, estimate, the first ones and all of them", async () => {
      await pics({ pics: [pic("animals-owl", 7, "ok")] }); await loaded(); await page.waitForTimeout(400);
      assert.strictEqual(await count(), "Starter pictures: 2 of 5 ready"); assert.strictEqual(await text(".sp-make"), "Make the missing pictures (3)");
      const cost = await text("#m3rvPicsCost"); assert.ok(cost.includes("3 × 150 = about 450 neurons, less than US$0.01 at US$0.011 per 1,000.") && cost.includes("Cloudflare gives 10,000 a day free"), cost);
      assert.strictEqual(await page.$$eval(".sp-card", (x) => x.length), 5); assert.ok((await cardText("animals-fox")).includes("4 legs, 1 tail") && (await cardText("animals-fox")).includes("✓ Ready") && (await cardText("animals-cat")).includes("Not made yet"));
      assert.ok((await page.getAttribute('[data-sp="animals-fox"] img', "src")).endsWith("/docs/community/pictures/animals-fox.webp")); assert.ok((await page.getAttribute('[data-sp="animals-owl"] img', "src")).startsWith("blob:"));
      assert.strictEqual(call(new RegExp("^GET /starter-picture/animals-owl\\?v=" + pic("animals-owl", 7).sha256.slice(0, 8) + "$")), 1); assert.ok(await page.isDisabled('[data-sp="animals-cat"] .sp-keep'));
      await page.click(".sp-all"); assert.strictEqual(await count(), "Starter pictures: 2 of 7 ready"); assert.strictEqual(await text(".sp-make"), "Make the missing pictures (5)"); await page.click(".sp-all"); assert.strictEqual(await count(), "Starter pictures: 2 of 5 ready");
      assert.strictEqual(call(/^POST/), 0, "nothing was started"); assert.ok(await page.$("#m3rvStarterFiles"), "the upload part is still there");
      assert.ok(await page.evaluate(() => !!(document.getElementById("m3rvPics").compareDocumentPosition(document.getElementById("m3rvCount")) & Node.DOCUMENT_POSITION_FOLLOWING)), "above the upload part"); await shut();
    });
    await t("Starter pictures: one press makes only the missing ones, at most 2 at a time", async () => {
      await pics({ pics: [pic("animals-owl", 7, "ok")], makeSlow: 500 }); await page.click(".sp-make"); await page.waitForSelector(".sp-stop"); assert.ok(await page.isDisabled(".sp-make")); assert.ok(await page.isDisabled('[data-sp="animals-owl"] .sp-again'));
      assert.ok(/Making…/.test(await cardText("animals-frog")) && /Waiting its turn/.test(await cardText("animals-dog"))); await shot("review-1366-pictures-running");
      assert.strictEqual(await summary(), "Finished. 3 pictures made."); assert.strictEqual(W.most, 2); assert.deepStrictEqual(ids(), ["animals-cat", "animals-dog", "animals-frog"]);
      const s = W.starterList[2]; assert.deepStrictEqual(W.made.find((x) => x.id === s.id), { id: s.id, prompt: s.prompt, expect: s.expect, seed: 1 });
      assert.strictEqual(await count(), "Starter pictures: 5 of 5 ready"); assert.ok(await page.isDisabled(".sp-make")); assert.strictEqual(await page.$(".sp-stop"), null); assert.strictEqual(await page.$("#m3rvPicsCost"), null); await shut();
    });
    await t("Starter pictures: a wrong or unsure check is made again with the next seed, 3 tries at most, then Look at this one", async () => {
      await pics({ pics: [pic("animals-owl", 7, "wrong")], plan: { "animals-frog": ["wrong", "ok"], "animals-cat": ["unknown", "wrong", "unknown"], "animals-dog": ["fail"] } });
      assert.ok(/Look at this one/.test(await cardText("animals-owl")) && /3 legs instead of 4/.test(await cardText("animals-owl"))); await page.click(".sp-make"); assert.strictEqual(await summary(), "Finished. 6 pictures made, 1 failed, 2 still not ready.");
      const seeds = (id) => W.made.filter((x) => x.id === id).map((x) => x.seed); assert.deepStrictEqual([seeds("animals-owl"), seeds("animals-frog"), seeds("animals-cat"), seeds("animals-dog")], [[8], [1, 2], [1, 2, 3], [1]]);
      assert.ok(/✓ Check passed/.test(await cardText("animals-frog"))); const c = await cardText("animals-cat"); assert.ok(c.includes("Look at this one") && c.includes("no usable answer"), c);
      assert.ok((await cardText("animals-dog")).includes("Not made: The picture model did not answer.")); assert.strictEqual(await count(), "Starter pictures: 3 of 5 ready"); await loaded(); await shot("review-1366-pictures"); await shut();
    });
    await t("Starter pictures: Stop lets the ones in hand finish and starts no more, not even another try", async () => {
      await pics({ makeSlow: 800, plan: { "animals-owl": ["wrong"] } }); await page.click(".sp-make"); await page.waitForSelector(".sp-stop"); await page.click(".sp-stop"); assert.ok((await summary()).startsWith("Stopped. 2 pictures made")); await page.waitForTimeout(300);
      assert.strictEqual(W.made.length, 2); assert.ok(await page.isEnabled(".sp-make")); assert.ok(/Not made yet/.test(await cardText("animals-dog"))); await shut();
    });
    await t("Starter pictures: closing the window stops the run", async () => {
      await pics({ makeSlow: 500 }); await page.click(".sp-make"); await page.waitForSelector(".sp-stop"); await shut(); await page.waitForTimeout(1500); assert.strictEqual(W.made.length, 2);
    });
    await t("Starter pictures: the daily limit and a 403 stop everything with the server's sentence", async () => {
      for (const [extra, say] of [[{ dailyAt: 1 }, "That is all the pictures for today."], [{ forbidMake: true }, "Only Syok's review can do that."]]) {
        await pics(extra); await page.click(".sp-make"); assert.ok((await summary()).startsWith("Stopped. 0 pictures made")); await page.waitForTimeout(300);
        assert.strictEqual(await text("#m3rvPicsHalt"), say); assert.ok(W.made.length <= 2, "no more than the two in hand: " + W.made.length); assert.strictEqual(await page.$(".sp-err"), null); await shut();
      }
    });
    await t("Starter pictures: too_many and busy are waited out and sent again, not a try and not a failure; Stop ends a wait", async () => {
      await pics({ later: { "animals-owl": ["too_many"], "animals-frog": ["busy"], keep: ["too_many"] }, plan: { "animals-owl": ["wrong", "wrong", "wrong"] } }); await page.click(".sp-make"); await page.waitForFunction(() => /Waiting a moment/.test(document.getElementById("m3rvPics").textContent));
      assert.strictEqual(await summary(), "Finished. 6 pictures made, 1 still not ready."); const seeds = (id) => W.made.filter((x) => x.id === id).map((x) => x.seed); assert.deepStrictEqual([seeds("animals-owl"), seeds("animals-frog")], [[1, 1, 2, 3], [1, 1]]); assert.strictEqual(await page.$(".sp-err"), null);
      await page.click('[data-sp="animals-frog"] .sp-keep'); await page.waitForFunction(() => /✓ Kept/.test(document.querySelector('[data-sp="animals-frog"]').textContent), null, { timeout: 15000 }); assert.deepStrictEqual(W.kept, [{ id: "animals-frog", on: true }, { id: "animals-frog", on: true }]); await shut();
      await pics({ later: { "animals-owl": Array(9).fill("too_many"), "animals-frog": Array(9).fill("busy") } }); await page.click(".sp-make"); await page.waitForFunction(() => /Waiting a moment/.test(document.getElementById("m3rvPics").textContent)); await page.click(".sp-stop"); assert.strictEqual(await summary(), "Stopped. 0 pictures made, 4 still not ready."); assert.strictEqual(W.made.length, 2); assert.strictEqual(await page.$(".sp-err"), null); await shut();
    });
    await t("Starter pictures: Keep ticks and unticks; Make again makes that one, and asks before replacing a kept one", async () => {
      await pics({ pics: [pic("animals-owl", 7, "wrong")] }); await page.click('[data-sp="animals-owl"] .sp-keep'); await page.waitForFunction(() => /✓ Kept/.test(document.querySelector('[data-sp="animals-owl"]').textContent));
      assert.strictEqual(await count(), "Starter pictures: 2 of 5 ready"); assert.strictEqual(await page.getAttribute('[data-sp="animals-owl"] .sp-keep', "aria-pressed"), "true"); assert.ok(await page.evaluate(() => document.activeElement.classList.contains("sp-keep")), "the keyboard stays on the button");
      yes = false; dialogs.length = 0; await page.click('[data-sp="animals-owl"] .sp-again'); assert.ok(/kept picture is replaced/.test(dialogs[0])); assert.strictEqual(W.made.length, 0); yes = true;
      await page.click('[data-sp="animals-owl"] .sp-keep'); await page.waitForFunction(() => /Look at this one/.test(document.querySelector('[data-sp="animals-owl"]').textContent)); assert.deepStrictEqual(W.kept, [{ id: "animals-owl", on: true }, { id: "animals-owl", on: false }]);
      await page.click('[data-sp="animals-owl"] .sp-again'); await summary(); assert.deepStrictEqual(W.made.map((x) => [x.id, x.seed]), [["animals-owl", 8]]);
      await page.click('[data-sp="animals-fox"] .sp-again'); await page.waitForFunction(() => /Check passed/.test(document.querySelector('[data-sp="animals-fox"]').textContent)); assert.deepStrictEqual([W.made[1].id, W.made[1].seed], ["animals-fox", 2]); assert.ok((await page.getAttribute('[data-sp="animals-fox"] img', "src")).startsWith("blob:"), "the new one is shown, not the old one");
      await page.click('[data-sp="animals-fox"] .sp-pic'); assert.ok(await page.$("#m3Review .big")); await page.keyboard.press("Escape"); assert.strictEqual(await page.$("#m3Review .big"), null); assert.ok(await page.$("#m3Review")); await shut();
    });
    await t("Starter pictures: text from the server or the list is only text", async () => {
      reset(); W.starterList = [subject("animals-fox", HOSTILE, { expect: { [HOSTILE]: 1 } }), subject("animals-owl", "Owl")]; W.pics = [pic("animals-fox", 1, "wrong", { check: { state: "wrong", why: [HOSTILE] } })]; W.forbidMake = false; W.plan = {};
      await openIt(); await tab("starters"); await page.waitForSelector(".sp-card"); assert.ok((await cardText("animals-fox")).includes(HOSTILE)); W.dailyAt = 1; await page.click(".sp-make"); await summary();
      assert.strictEqual(await page.evaluate(() => window.__pwned), undefined); assert.strictEqual(await page.$$eval("#m3Review img[src=x]", (x) => x.length), 0); await shut();
    });
    await t("Starter pictures: when the list or the server fails it says so, the upload part still works, Try again works", async () => {
      reset(); await openIt(); await tab("starters"); await page.waitForSelector(".sp-retry"); assert.ok(/could not be loaded \(404\)/.test(await body())); assert.ok(await page.$("#m3rvStarterFiles")); assert.ok(/12 of 50 approved/.test(await body()));
      W.starterList = LIST(); W.picsFail = "Pictures are not ready yet."; await page.click(".sp-retry"); await page.waitForFunction(() => /Pictures are not ready yet/.test(document.getElementById("m3rvPics").textContent)); W.picsFail = ""; await page.click(".sp-retry"); await page.waitForSelector(".sp-card"); await shut();
    });
    await t("Starter pictures: the layout fits at 1366 and at 390 px, text at most 13.5 px", async () => {
      const long = () => { const l = LIST(); l[1].name = "A very long starter model name that has to wrap inside its small card"; l[1].expect = { legs: 4, ears: 2, tail: 1, wheels: 0, horns: 2, eyes: 2 }; for (let i = 0; i < 55; i++) l.push(subject("toys-n" + i, "Toy " + i)); return l; };
      for (const [w, h] of [[1366, 768], [390, 800]]) {
        reset(); W.starterList = long(); W.pics = [pic("animals-owl", 7, "wrong"), pic("animals-frog", 2, "ok"), pic("animals-cat", 1, "ok", { kept: true })]; W.plan = { "animals-dog": ["fail"] };
        await page.setViewportSize({ width: w, height: h }); await openIt(); await tab("starters"); await page.waitForSelector(".sp-card"); await loaded();
        await page.click('[data-sp="animals-dog"] .sp-again'); await summary(); await loaded();
        assert.strictEqual(await text(".sp-make"), "Make the missing pictures (57)");
        const r = await page.evaluate(() => { const b = document.querySelector(".m3rv-body"), g = document.querySelector(".sp-grid"), W = document.documentElement.clientWidth; return { over: b.scrollWidth - b.clientWidth, gridOver: g.scrollWidth - g.clientWidth, out: [...document.querySelectorAll("#m3Review button, #m3Review input, #m3Review select, #m3Review .sp-card")].filter((e) => { const x = e.getBoundingClientRect(); return x.width && (x.left < -1 || x.right > W + 1); }).map((e) => e.className), big: [...document.querySelectorAll("#m3Review *")].filter((e) => parseFloat(getComputedStyle(e).fontSize) > 13.5).length, across: new Set([...g.children].slice(0, 12).map((c) => Math.round(c.getBoundingClientRect().x))).size, spill: [...g.children].filter((c) => c.scrollWidth > c.clientWidth || c.scrollHeight > c.clientHeight + 1).length, broken: [...g.querySelectorAll(".sp-btns")].filter((x) => new Set([...x.children].map((y) => y.offsetTop)).size > 1).length }; });
        assert.deepStrictEqual({ ...r, across: undefined }, { over: 0, gridOver: 0, out: [], big: 0, across: undefined, spill: 0, broken: 0 }, w + " px"); assert.ok(w < 500 ? r.across === 2 : r.across >= 5, w + " px: " + r.across + " across");
        await page.evaluate(() => { document.querySelector(".sp-grid").scrollTop = 0; }); await shot("review-" + w + "-pictures-full"); await shut();
      }
    });
    await t("no page error over the whole session", () => assert.deepStrictEqual(errors, []));
  } finally { await br.close(); web.close(); fs.rmSync(tmp, { recursive: true, force: true }); }
  done();
})().catch((e) => { console.error(e); process.exit(1); });
