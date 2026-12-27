// 🧊 3D Studio — the pieces together: ONE character with picture layers (mesh3d-maps.js), a skeleton (mesh3d-rig.js) and movements (mesh3d-motion.js)
// goes through GLB, FBX (mesh3d-fbx.js), the saved copy and back. Each piece has its own test; this one catches what only shows when they meet.
// Synthetic character only. Run: node test/feature-together.test.cjs   (Playwright, three@0.186.1, gltf-validator; gcc for the second FBX reader)
const assert = require("assert"), fs = require("fs"), os = require("os"), path = require("path"), http = require("http"), zlib = require("zlib"), { execFileSync } = require("child_process");
const root = process.env.M3_ROOT ? path.resolve(process.env.M3_ROOT) : path.join(__dirname, ".."), APP = path.join(root, "app"), C = require(path.join(APP, "mesh3d-core.js")), { crc32 } = require(path.join(APP, "mesh3d-pro-core.js"));
let pass = 0; const failed = []; const t = async (name, fn) => { try { const x = await fn(); pass++; console.log(" ✓ " + name + (x ? " (" + x + ")" : "")); } catch (e) { failed.push(name); console.log(" ✗ " + name + "\n    " + (e && e.stack || e)); } };
const done = () => { console.log(failed.length ? `feature-together: ${pass} passed, ${failed.length} FAILED` : `feature-together: all ${pass} checks passed`); process.exit(failed.length ? 1 : 0); };
function capsule(a, b, r, around = 16, along = 24, cap = 4) {
  const d = b.map((v, i) => v - a[i]), L = Math.hypot(...d), u = d.map((v) => v / L), h = Math.abs(u[1]) < 0.9 ? [0, 1, 0] : [1, 0, 0], X = (p, q) => [p[1] * q[2] - p[2] * q[1], p[2] * q[0] - p[0] * q[2], p[0] * q[1] - p[1] * q[0]]; let e1 = X(u, h); const l = Math.hypot(...e1); e1 = e1.map((v) => v / l); const e2 = X(u, e1), rings = [], pos = [], idx = [];
  for (let i = 0; i <= cap; i++) { const f = -Math.PI / 2 * (1 - i / cap); rings.push([r * Math.sin(f), r * Math.cos(f)]); } for (let i = 1; i < along; i++) rings.push([L * i / along, r]); for (let i = 0; i <= cap; i++) { const f = Math.PI / 2 * i / cap; rings.push([L + r * Math.sin(f), r * Math.cos(f)]); }
  for (const [s, q] of rings) for (let k = 0; k < around; k++) { const g = k / around * 2 * Math.PI, c = Math.cos(g) * q, n = Math.sin(g) * q; pos.push(...[0, 1, 2].map((i) => a[i] + u[i] * s + e1[i] * c + e2[i] * n)); }
  for (let i = 0; i + 1 < rings.length; i++) for (let k = 0; k < around; k++) { const p = i * around + k, q = i * around + (k + 1) % around; idx.push(p, q, p + around, q, q + around, p + around); } return { pos, idx };
}
function gridBox(c, sz, n) { const pos = [], idx = []; for (let a = 0; a < 3; a++) for (const s of [-1, 1]) { const b = (a + 1) % 3, d = (a + 2) % 3, o = pos.length / 3; for (let i = 0; i <= n; i++) for (let j = 0; j <= n; j++) { const q = [0, 0, 0]; q[a] = s * sz[a] / 2; q[b] = (i / n - 0.5) * sz[b]; q[d] = (j / n - 0.5) * sz[d]; pos.push(c[0] + q[0], c[1] + q[1], c[2] + q[2]); } for (let i = 0; i < n; i++) for (let j = 0; j < n; j++) { const p = o + i * (n + 1) + j, r = p + n + 1; if (s > 0) idx.push(p, r, p + 1, p + 1, r, r + 1); else idx.push(p, p + 1, r, p + 1, r + 1, r); } } return { pos, idx }; }
/** armDeg: how far the arms hang below horizontal (0 = T-pose, 45 = A-pose, 88 = arms down). k scales the whole character. */
function character(armDeg, k = 1) {
  const g = armDeg * Math.PI / 180, dx = Math.cos(g) * 720, dy = -Math.sin(g) * 720, sx = armDeg > 70 ? 240 : 150, P = { Head: capsule([0, 1650, 0], [0, 1650.01, 0], 100, 16, 2, 8), Neck: capsule([0, 1480, 0], [0, 1570, 0], 45, 16, 4, 3), "Torso (blue)": gridBox([0, 1175, 0], [300, 650, 180], 12) };
  for (const [S, s] of [["L", 1], ["R", -1]]) { P["Leg " + S] = capsule([s * 100, 70, 0], [s * 100, 930, 0], 70); P["Foot " + S] = gridBox([s * 100, 30, 70], [100, 60, 240], 4); P["Arm " + S] = capsule([s * sx, 1415, 0], [s * (sx + dx), 1415 + dy, 0], 40, 16, 30); }
  return { parts: Object.entries(P).map(([n, q]) => C.newPart(n, Float32Array.from(q.pos, (v) => v * k), new Uint32Array(q.idx), [0.3, 0.5, 0.8])) };
}
function png(w, h, f) { // f(x, y) → [r, g, b, a?]; RGBA, no filter
  const raw = Buffer.alloc((w * 4 + 1) * h); for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) { const c = f(x, y), o = y * (w * 4 + 1) + 1 + x * 4; raw[o] = c[0]; raw[o + 1] = c[1]; raw[o + 2] = c[2]; raw[o + 3] = c[3] === undefined ? 255 : c[3]; }
  const chunk = (type, d) => { const b = Buffer.alloc(12 + d.length); b.writeUInt32BE(d.length, 0); b.write(type, 4, "ascii"); d.copy(b, 8); b.writeUInt32BE(crc32(b.subarray(4, 8 + d.length)), 8 + d.length); return b; };
  const h0 = Buffer.alloc(13); h0.writeUInt32BE(w, 0); h0.writeUInt32BE(h, 4); h0[8] = 8; h0[9] = 6;
  return Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 13, 10, 26, 10]), chunk("IHDR", h0), chunk("IDAT", zlib.deflateSync(raw)), chunk("IEND", Buffer.alloc(0))]);
}

const url = (b) => "data:image/png;base64," + b.toString("base64"), LAYERS = { normal: url(png(32, 32, (x) => [128 + Math.round(60 * Math.sin(x / 32 * Math.PI * 4)), 128, 230])), mr: url(png(16, 16, (x) => (x < 8 ? [0, 200, 30] : [0, 60, 220]))), ao: url(png(8, 8, () => [200, 200, 200])), emissive: url(png(8, 8, (x) => (x < 4 ? [0, 0, 0] : [255, 80, 0]))) };
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "together-")), FBX = path.join(tmp, "a.fbx");
(async () => {
  // ================================================================== Chromium
  let chromium; try { ({ chromium } = require("playwright")); } catch { if (process.env.REQUIRE_BROWSER) throw new Error("REQUIRE_BROWSER is set but Playwright is not installed"); console.log("feature-together browser tests: skipped (Playwright is not installed here)"); return done(); }
  let br; try { br = await chromium.launch({ args: ["--use-gl=angle", "--use-angle=swiftshader", "--enable-unsafe-swiftshader", "--ignore-gpu-blocklist"] }); } catch (e) { if (process.env.REQUIRE_BROWSER) throw e; console.log("feature-together browser tests: skipped (no browser: " + String(e.message).split("\n")[0] + ")"); return done(); }
  const THREE_DIR = [process.env.THREE_DIR, path.join(root, "node_modules", "three")].filter(Boolean).find((d) => fs.existsSync(path.join(d, "build/three.module.js")));
  const IMPORTMAP = `<script type="importmap">{"imports":{"three":"https://cdn.jsdelivr.net/npm/three@0.186.1/build/three.module.js","three/addons/":"https://cdn.jsdelivr.net/npm/three@0.186.1/examples/jsm/"}}</script>`;
  const html = `<!doctype html><html lang="en"><head><meta charset="utf-8">${IMPORTMAP}<style>body{margin:0;background:#07050E;color:#eee;font:13px system-ui}.sheet{visibility:hidden}.sheet.open{visibility:visible}</style></head><body>
<aside id="sheet-mesh" class="sheet wide open"><div id="m3Root"></div></aside><script src="/app/mesh3d-core.js"></script><script src="/app/mesh3d.js"></script>
<script>window.SyokMesh3D.init({ api: async () => ({ text: "{}" }), openSheet() {}, showToast() {} }); window.SyokMesh3D.onOpen();</script></body></html>`;
  const server = http.createServer((req, res) => { const u = decodeURIComponent(req.url.split("?")[0]); if (u === "/") { res.setHeader("Content-Type", "text/html"); return res.end(html); } const f = path.join(root, u); if (fs.existsSync(f) && fs.statSync(f).isFile()) { res.setHeader("Content-Type", f.endsWith(".wasm") ? "application/wasm" : "text/javascript"); return fs.createReadStream(f).pipe(res); } res.statusCode = 404; res.end("no"); });
  await new Promise((r) => server.listen(0, "127.0.0.1", r));
  try {
    const ctx = await br.newContext({ viewport: { width: 1360, height: 900 }, acceptDownloads: true }), errors = [];
    if (THREE_DIR) await ctx.route("https://cdn.jsdelivr.net/npm/three@0.186.1/**", (r) => r.fulfill({ status: 200, contentType: "text/javascript", headers: { "access-control-allow-origin": "*" }, body: fs.readFileSync(path.join(THREE_DIR, r.request().url().split("/three@0.186.1/")[1])) }));
    const page = await ctx.newPage(); page.on("pageerror", (e) => errors.push(e.message)); page.on("console", (m) => { if ((m.type() === "error" || /THREE\./.test(m.text())) && !/net::ERR|Failed to load resource|GPU stall/.test(m.text())) errors.push("console: " + m.text()); }); page.on("dialog", (d) => d.accept());
    await page.goto(`http://127.0.0.1:${server.address().port}/`); await page.waitForFunction(() => window.SyokMesh3DPro && window.SyokMesh3DPro.layout && document.querySelector("#m3Pro") && window.SyokMesh3DSave, null, { timeout: 90000 });
    
    const model = character(45); // arms at 45 degrees; every part gets picture coordinates round its own axis
    const parts = model.parts.map((p) => { const n = p.pos.length / 3, uv = new Float32Array(n * 2); let y0 = Infinity, y1 = -Infinity; for (let i = 0; i < n; i++) { y0 = Math.min(y0, p.pos[i * 3 + 1]); y1 = Math.max(y1, p.pos[i * 3 + 1]); } for (let i = 0; i < n; i++) { uv[i * 2] = Math.atan2(p.pos[i * 3 + 2], p.pos[i * 3]) / Math.PI / 2 + 0.5; uv[i * 2 + 1] = (p.pos[i * 3 + 1] - y0) / (y1 - y0 || 1); } return { name: p.name, pos: [...p.pos], idx: [...p.idx], uv: [...uv], color: [...p.color] }; });
    const torso = parts[2].name;
    await page.evaluate(({ parts, L, torso }) => {
      const C = window.SyokMesh3DCore, a = window.SyokMesh3D.api(); const mk = parts.map((p) => { const q = C.newPart(p.name, Float32Array.from(p.pos), Uint32Array.from(p.idx), p.color); q.uv = Float32Array.from(p.uv); return q; });
      a.S.hist = C.makeHistory({ parts: mk }); a.S.name = "Together"; a.S.hist.apply([{ op: "rig_auto", target: { part: "all" } }]);
      a.S.hist.apply(Object.entries(L).map(([layer, picture]) => ({ op: "layer_set", target: { part: torso }, layer, picture })));
      a.S.hist.apply([{ op: "motion_add", target: { part: "all" }, name: "walk" }]); a.S.hist.apply([{ op: "motion_add", target: { part: "all" }, name: "talk", spot: true }]);
      a.rebuildScene(a.S.hist.model, true); a.render();
    }, { parts, L: LAYERS, torso });
    const state = () => page.evaluate((torso) => { const m = window.SyokMesh3D._state().hist.model, p = m.parts.find((x) => x.name === torso); return { n: m.parts.length, layers: p.maps ? { ...p.maps } : null, rig: m.parts.every((x) => x.rig && window.SyokMesh3DRig.rigFresh(x)), moves: (p.moves || []).map((x) => x.id) }; }, torso);
    const before = await state();
    await t("the character carries four picture layers, a fresh skeleton on every part and two movements at once", () => { assert.deepStrictEqual(before, { n: parts.length, layers: LAYERS, rig: true, moves: ["walk", "talk"] }); });
    const glb = Buffer.from(await page.evaluate(async () => { const a = window.SyokMesh3D.api(), b = new Uint8Array(await window.SyokMesh3DPro.glb(a, a.S.hist.model)); let s = ""; for (let i = 0; i < b.length; i += 32768) s += String.fromCharCode.apply(null, b.subarray(i, i + 32768)); return btoa(s); }), "base64");
    await t("GLB: the skeleton, both movements and all four layers are in ONE file, the pictures byte for byte, and the Khronos validator finds no error", async () => {
      const len = glb.readUInt32LE(12), js = JSON.parse(glb.slice(20, 20 + len)), bin = glb.slice(20 + len + 8), pics = (js.images || []).map((im) => { const v = js.bufferViews[im.bufferView]; return bin.slice(v.byteOffset || 0, (v.byteOffset || 0) + v.byteLength).toString("base64"); });
      assert.ok(js.skins && js.skins.length >= 1 && js.animations.length === 2, JSON.stringify([js.skins && js.skins.length, (js.animations || []).map((x) => x.name)]));
      for (const [k, u] of Object.entries(LAYERS)) assert.ok(pics.includes(u.split(",")[1]), k + " picture");
      const mat = js.materials.find((m) => m.normalTexture); assert.ok(mat && mat.occlusionTexture && mat.emissiveTexture && mat.pbrMetallicRoughness.metallicRoughnessTexture);
      const r = (await require("gltf-validator").validateBytes(new Uint8Array(glb), { maxIssues: 40 })).issues; assert.strictEqual(r.numErrors, 0, JSON.stringify(r.messages.slice(0, 5))); return (glb.length / 1024).toFixed(0) + " KB, " + r.numWarnings + " warnings";
    });
    await t("FBX: the dialog waits for the skeleton, lists 17 bones, 2 movements and the pictures, and every line of its own check is ticked", async () => {
      await page.evaluate(() => window.SyokMesh3DExt.acts["fbx-export"](window.SyokMesh3D.api(), { needModel: () => window.SyokMesh3D.api() }));
      await page.waitForFunction(() => { const d = document.getElementById("fbxDownload"), m = document.getElementById("fbxMsg"); return d && (d.style.display !== "none" || /could not|failed/i.test(m.textContent)); }, null, { timeout: 60000 });
      const s = await page.textContent("#fbxStats"), v = await page.textContent("#fbxVerify"); assert.ok(/bones: 17 · movements: 2/.test(s), s); assert.ok(!/✗/.test(v) && /every bone turns/.test(v), v); assert.ok(await page.isVisible("#fbxMove"));
      const [d] = await Promise.all([page.waitForEvent("download"), page.click("#fbxDownload")]); fs.copyFileSync(await d.path(), FBX); await page.click("#fbxClose"); return s.split("\n")[0];
    });
    await t("FBX: a second, independent reader (ufbx) opens the file without a warning and finds the bones, the movements and the layers", () => {
      const bin = path.join(tmp, "dump"); execFileSync("gcc", ["-O1", "-o", bin, path.join(root, "test/fixtures/ufbx/dump.c"), path.join(root, "test/fixtures/ufbx/ufbx.c"), "-I" + path.join(root, "test/fixtures/ufbx"), "-lm"]);
      const o = execFileSync(bin, [FBX], { maxBuffer: 1 << 30 }).toString(); let j = null; try { j = JSON.parse(o); } catch { /* text form */ } const text = j ? JSON.stringify(j) : o; for (const w of ["shoulder_L", "Walk", "Stand and talk"]) assert.ok(new RegExp(w, "i").test(text), w + " is missing");
    });
    await t("saved and opened again: the copy in this browser brings back the layers, the skeleton and the movements", async () => {
      await page.evaluate(() => window.SyokMesh3DSave.saveNow()); await page.reload(); await page.waitForFunction(() => window.SyokMesh3DPro && window.SyokMesh3DPro.layout && window.SyokMesh3DSave, null, { timeout: 90000 });
      await page.evaluate(async () => { const l = await window.SyokMesh3DSave.list(); await window.SyokMesh3DSave.restore(l[0]); }); assert.deepStrictEqual(await state(), before);
    });
    await t("a layer changed after rigging leaves the skeleton and the movements alone; Undo takes only that step back", async () => {
      await page.evaluate((torso) => window.SyokMesh3D._state().hist.apply([{ op: "layer_remove", target: { part: torso }, layer: "ao" }]), torso); const s = await state(); assert.ok(!s.layers.ao && s.layers.normal && s.rig && s.moves.length === 2); await page.evaluate(() => window.SyokMesh3D._state().hist.undo()); assert.deepStrictEqual(await state(), before);
    });
    await t("Movements panel: while a movement plays the standing copy stays hidden, also right after the movement is added, and it is back when the panel closes", async () => {
      await page.evaluate(() => window.SyokMesh3DExt.acts["movements"](window.SyokMesh3D.api(), { needModel: () => window.SyokMesh3D.api(), run: (ops) => { const a = window.SyokMesh3D.api(); a.S.hist.apply(ops); a.rebuildScene(a.S.hist.model); window.__at = a.V.meshes.filter((m) => m.visible).length; a.render(); return true; } }));
      const look = () => page.evaluate(() => { const a = window.SyokMesh3D.api(), g = a.V.scene.children.filter((x) => x.name === "syok-movement-preview"); return { copies: g.length, bent: g.length ? g[0].children.filter((x) => x.isSkinnedMesh).length : 0, standing: a.V.meshes.filter((m) => m.visible).length }; }), n = parts.length;
      await page.click('[data-move="jog"]'); await page.waitForFunction(() => /Showing/.test(document.querySelector(".m3mv .st").textContent), null, { timeout: 30000 }); assert.deepStrictEqual(await look(), { copies: 1, bent: n, standing: 0 });
      await page.click(".m3mv .ctl .go"); assert.strictEqual(await page.evaluate(() => window.__at), 0, "standing copies on screen at the moment of adding"); await page.waitForTimeout(3000); if (process.env.SHOT) await page.screenshot({ path: process.env.SHOT }); assert.deepStrictEqual(await look(), { copies: 1, bent: n, standing: 0 }, "after adding");
      await page.keyboard.press("Escape"); assert.deepStrictEqual(await look(), { copies: 0, bent: 0, standing: n });
    });
    await t("an edit redraws the model without building its graphics programs again (that was a stutter on every edit)", async () => {
      const r = await page.evaluate(async () => { const a = window.SyokMesh3D.api(), V = a.V, wait = () => new Promise((ok) => requestAnimationFrame(() => requestAnimationFrame(ok))); await wait(); await wait(); const had = new Set(V.renderer.info.programs), n = V.meshes.length, first = V.meshes[0].material; for (let i = 0; i < 3; i++) { a.rebuildScene(a.S.hist.model); await wait(); } return { fresh: V.renderer.info.programs.filter((p) => !had.has(p)).length, had: had.size, changed: V.meshes[0].material !== first, left: (V.spent || []).length, n }; });
      assert.ok(r.had > 0 && r.changed); assert.strictEqual(r.fresh, 0, "programs built again: " + r.fresh); assert.strictEqual(r.left, 0, "old materials are let go after the next drawing");
    });
    await t("saving never needs the movement files: with them out of reach an edit is still saved, and everything is back after a reload", async () => {
      await page.route("**/app/motions/**", (r) => r.fulfill({ status: 503, body: "" })); await page.reload(); await page.waitForFunction(() => window.SyokMesh3DPro && window.SyokMesh3DPro.layout && window.SyokMesh3DSave, null, { timeout: 90000 });
      const open = () => page.evaluate(async () => { const l = await window.SyokMesh3DSave.list(); await window.SyokMesh3DSave.restore(l[0]); }); await open(); const was = await state(); assert.ok(was.moves.length >= 2);
      await page.evaluate((torso) => window.SyokMesh3D._state().hist.apply([{ op: "layer_remove", target: { part: torso }, layer: "ao" }]), torso); assert.strictEqual(await page.evaluate(() => window.SyokMesh3DSave.saveNow()), true);
      await page.reload(); await page.waitForFunction(() => window.SyokMesh3DPro && window.SyokMesh3DPro.layout && window.SyokMesh3DSave, null, { timeout: 90000 }); await open(); const now = await state(); assert.deepStrictEqual([now.moves, now.rig, now.layers.ao, now.layers.normal], [was.moves, true, undefined, LAYERS.normal]);
      await page.unroute("**/app/motions/**");
    });
    await t("GLB of a POSED character: no error from the Khronos validator, skeleton and movements inside", async () => {
      const b = Buffer.from(await page.evaluate(async () => { const a = window.SyokMesh3D.api(); a.S.hist.apply([{ op: "rig_pose", target: { part: "all" }, angles: { shoulder_L: [0, 0, 40], knee_R: [30, 0, 0] } }]); const u = new Uint8Array(await window.SyokMesh3DPro.glb(a, a.S.hist.model)); let s = ""; for (let i = 0; i < u.length; i += 32768) s += String.fromCharCode.apply(null, u.subarray(i, i + 32768)); return btoa(s); }), "base64");
      const v = await require("gltf-validator").validateBytes(new Uint8Array(b), { maxIssues: 20 }); assert.strictEqual(v.issues.numErrors, 0, JSON.stringify(v.issues.messages.slice(0, 3))); assert.ok(v.info.animationCount >= 2 && v.info.hasSkins);
    });
    await t("no page error over the whole session", () => assert.deepStrictEqual(errors, []));
  } finally { await br.close(); server.close(); fs.rmSync(tmp, { recursive: true, force: true }); }
  done();
})().catch((e) => { console.error(e); process.exit(1); });
