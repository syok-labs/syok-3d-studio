// 🧊 3D Studio in a real browser (Playwright + Chromium, real three.js from jsdelivr): open GLB/STL/OBJ, prompt → ops via a fake AI,
// exact sizes, downloads, team share/open through a fake room, photos → hull. Run: node test/mesh3d-browser.test.cjs
// This file tests the BASIC screen — what a person gets when the Pro files (mesh3d-pro-core.js, mesh3d-pro.js, mesh3d-astra.js) fail
// to load. So the little server below answers 404 for those three files on purpose. The Pro screen has its own test:
// test/mesh3d-pro-browser.test.cjs. (Until 10 Dec 2026 this test let the Pro files load, then waited for basic-screen buttons that
// the Pro screen does not have; it could only pass where Playwright was missing and the test skipped itself.)
let chromium; try { ({ chromium } = require("playwright")); } catch { if (process.env.REQUIRE_BROWSER) { console.error("mesh3d-browser: FAILED — Playwright is required here (REQUIRE_BROWSER is set) but is not installed, so the test could not run."); process.exit(1); } console.log("mesh3d-browser: skipped (Playwright is not installed here; run it locally with `npm i playwright` — Chromium + real three.js/WebGL)"); process.exit(0); }
const fs = require("fs"); const path = require("path"); const assert = require("assert");
const http = require("http");
const root = process.env.M3_ROOT ? path.resolve(process.env.M3_ROOT) : path.join(__dirname, ".."); // M3_ROOT=<folder holding app/>: test another copy of the files (e.g. downloaded from the live site)
// A synthetic character sheet, drawn in the page: six views in a row on light grey (front, 3/4, side, back = front again, side mirrored, top).
const MK_SHEET = `window.__mkSheet = async (single, topKind) => {
  const c = document.createElement("canvas"); c.width = single ? 220 : 800; c.height = single ? 200 : 200; const x = c.getContext("2d");
  x.fillStyle = "#D6D8DD"; x.fillRect(0, 0, c.width, c.height); x.fillStyle = "#101012";
  const el = (cx, cy, rx, ry) => { x.beginPath(); x.ellipse(cx, cy, rx, ry, 0, 0, Math.PI * 2); x.fill(); };
  const front = (bx, by) => el(bx + 45, by + 60, 45, 60), three = (bx, by) => { el(bx + 42, by + 60, 40, 60); el(bx + 68, by + 72, 20, 22); };
  const side = (bx, by) => { el(bx + 30, by + 60, 30, 60); el(bx + 66, by + 80, 22, 18); }, top = (bx, by) => el(bx + 45, by + 44, 45, 44);
  if (single) front(60, 40); else { front(20, 40); three(150, 40); side(280, 40); front(410, 40); x.save(); x.translate(2 * 540 + 87, 0); x.scale(-1, 1); side(540, 40); x.restore(); topKind === "rect" ? el(670 + 45, 40 + 44, 31, 29) : topKind === "fore" ? el(670 + 45, 40 + 34, 45, 34) : top(670, 40); }
  const blob = await new Promise((r) => c.toBlob(r, "image/png")); const b = new Uint8Array(await blob.arrayBuffer()); let s = ""; for (let i = 0; i < b.length; i += 8192) s += String.fromCharCode.apply(null, b.subarray(i, i + 8192)); return btoa(s);
};`;

// Shape check helpers (run in the page): rasterise the loaded model's triangles flat onto a plane and compare that outline with a mask.
const SHAPE_SRC = `window.__shape = {
  raster(h, v, W, H) { const m = window.SyokMesh3D._state().hist.model, bx = window.SyokMesh3DCore.modelBox(m), g = new Uint8Array(W * H), lo = [bx.min[h], bx.min[v]], sz = [bx.size[h], bx.size[v]];
    for (const p of m.parts) for (let t = 0; t < p.idx.length; t += 3) { const P = [0, 1, 2].map((k) => { const i = p.idx[t + k] * 3; return [(p.pos[i + h] - lo[0]) / sz[0] * W, (1 - (p.pos[i + v] - lo[1]) / sz[1]) * H]; });
      const x0 = Math.max(0, Math.floor(Math.min(...P.map((a) => a[0])))), x1 = Math.min(W - 1, Math.ceil(Math.max(...P.map((a) => a[0])))), y0 = Math.max(0, Math.floor(Math.min(...P.map((a) => a[1])))), y1 = Math.min(H - 1, Math.ceil(Math.max(...P.map((a) => a[1]))));
      for (let y = y0; y <= y1; y++) for (let x = x0; x <= x1; x++) { const [a, b, c] = P, d = (b[1] - c[1]) * (a[0] - c[0]) + (c[0] - b[0]) * (a[1] - c[1]); if (Math.abs(d) < 1e-9) continue; const l1 = ((b[1] - c[1]) * (x + .5 - c[0]) + (c[0] - b[0]) * (y + .5 - c[1])) / d, l2 = ((c[1] - a[1]) * (x + .5 - c[0]) + (a[0] - c[0]) * (y + .5 - c[1])) / d, l3 = 1 - l1 - l2; if (l1 >= -.001 && l2 >= -.001 && l3 >= -.001) g[y * W + x] = 1; } }
    return g; },
  maskOf(canvas, W, H) { const c = document.createElement("canvas"); c.width = W; c.height = H; const x = c.getContext("2d"); x.drawImage(canvas, 0, 0, W, H); const d = x.getImageData(0, 0, W, H).data, g = new Uint8Array(W * H); for (let i = 0; i < W * H; i++) g[i] = d[i * 4 + 3] > 127 ? 1 : 0; return g; },
  ellipse(W, H) { const g = new Uint8Array(W * H); for (let y = 0; y < H; y++) for (let x = 0; x < W; x++) g[y * W + x] = ((x + .5 - W / 2) / (W / 2)) ** 2 + ((y + .5 - H / 2) / (H / 2)) ** 2 <= 1 ? 1 : 0; return g; },
  iou(a, b) { let i = 0, u = 0; for (let k = 0; k < a.length; k++) { if (a[k] && b[k]) i++; if (a[k] || b[k]) u++; } return u ? i / u : 0; },
  flip(g, W, H) { const o = new Uint8Array(g.length); for (let y = 0; y < H; y++) for (let x = 0; x < W; x++) o[y * W + x] = g[y * W + W - 1 - x]; return o; },
  // mean angle (degrees) between the normals of neighbouring faces: the lower, the smoother the skin
  dihedral(m) { const p = m.parts[0], pos = p.pos, idx = p.idx, nt = idx.length / 3, N = new Float32Array(nt * 3), edge = new Map(); let sum = 0, cnt = 0;
    for (let t = 0; t < nt; t++) { const a = idx[3 * t] * 3, b = idx[3 * t + 1] * 3, c = idx[3 * t + 2] * 3, ux = pos[b] - pos[a], uy = pos[b + 1] - pos[a + 1], uz = pos[b + 2] - pos[a + 2], vx = pos[c] - pos[a], vy = pos[c + 1] - pos[a + 1], vz = pos[c + 2] - pos[a + 2], nx = uy * vz - uz * vy, ny = uz * vx - ux * vz, nz = ux * vy - uy * vx, l = Math.hypot(nx, ny, nz) || 1; N[3 * t] = nx / l; N[3 * t + 1] = ny / l; N[3 * t + 2] = nz / l; }
    for (let t = 0; t < nt; t++) for (let k = 0; k < 3; k++) { const a = idx[3 * t + k], b = idx[3 * t + (k + 1) % 3], key = a < b ? a * 1e6 + b : b * 1e6 + a; if (edge.has(key)) { const o = edge.get(key), d = Math.min(1, Math.max(-1, N[3 * t] * N[3 * o] + N[3 * t + 1] * N[3 * o + 1] + N[3 * t + 2] * N[3 * o + 2])); sum += Math.acos(d); cnt++; } else edge.set(key, t); }
    return sum / cnt * 180 / Math.PI; },
  // the same carve without the smoothing pass, from the photos now in the slots
  rawAndSmooth() { const S = window.SyokMesh3D._state(), C = window.SyokMesh3DCore, Q = window.__shape, bx = C.modelBox(S.hist.model), views = ["front", "left", "right"].filter((v) => S.photos[v] && S.photos[v].mask).map((v) => ({ view: v, w: S.photos[v].mask.w, h: S.photos[v].mask.h, alpha: S.photos[v].mask.alpha, soft: false })).slice(0, 2);
    const raw = C.visualHull(views.map((v) => ({ ...v })), { x: bx.size[0], y: bx.size[1], z: bx.size[2] }, 128); return { raw: Q.dihedral(raw), now: Q.dihedral(S.hist.model) }; },
  // front outline vs the front photo's own silhouette, and (mirror-equivalent) side outline vs the side photo's silhouette
  report() { const S = window.SyokMesh3D._state(), Q = window.__shape, W = 100, H = 130, r = {}; const front = S.photos.front || S.photos.back; r.front = Q.iou(Q.raster(0, 1, W, H), Q.maskOf(front.canvas, W, H));
    const side = S.photos.left || S.photos.right; if (side) { const sm = Q.maskOf(side.canvas, W, H), pr = Q.raster(2, 1, W, H); r.side = Math.max(Q.iou(pr, sm), Q.iou(pr, Q.flip(sm, W, H))); } return r; }
};`;
const page_html = `<!doctype html><html><head><meta charset="utf-8">
<script type="importmap">{"imports":{"three":"https://cdn.jsdelivr.net/npm/three@0.186.1/build/three.module.js","three/addons/":"https://cdn.jsdelivr.net/npm/three@0.186.1/examples/jsm/"}}</script>
<style>body{margin:0}.btn{}.note{}.box{}</style></head><body>
<aside id="sheet-mesh"><div id="m3Root"></div></aside>
<script src="/app/mesh3d-core.js"></script><script src="/app/mesh3d.js"></script>
<script>
window.__calls=[]; window.__ai = () => ({ ops: [], say: "" });
window.__room = { chunks:{}, models:{}, chat:[] };
window.SyokTeam = { room(){ return { ready:()=>true, async call(method, p, body){ window.__calls.push(method+" "+p); const R=window.__room; const seg=p.split("/").filter(Boolean);
  if (seg[0]==="models"){
    if (seg.length===1 && method==="POST"){ const id="m"+(Object.keys(R.models).length+1); R.models[id]={id,...body,versions:[],ready:false,createdBy:"Owner"}; return {status:200,body:{model:R.models[id]}}; }
    if (seg.length===1 && method==="GET") return {status:200,body:{models:Object.values(R.models).filter(m=>m.ready).map(m=>({...m,versions:m.versions.length,canDelete:true}))}};
    const m=R.models[seg[1]]; if(!m) return {status:404,body:{message:"no"}};
    if (seg[2]==="chunk" && method==="PUT"){ R.chunks[seg[1]+":"+seg[3]]=body.b64; return {status:200,body:{ok:true}}; }
    if (seg[2]==="chunk" && method==="GET") return {status:200,body:{b64:R.chunks[seg[1]+":"+seg[3]]}};
    if (seg[2]==="commit"){ m.ready=true; m.versions.push({v:1,ops:body.ops||[],note:"",by:"Owner"}); return {status:200,body:{model:m}}; }
    if (seg[2]==="versions"){ if(body.baseVersion!==m.versions.length) return {status:409,body:{}}; const v={v:m.versions.length+1,ops:body.ops,note:body.note,by:"Owner"}; m.versions.push(v); return {status:200,body:{version:v}}; }
    if (seg.length===2 && method==="GET") return {status:200,body:{model:m}};
  }
  if (seg[0]==="chat") { R.chat.push(body.text); return {status:200,body:{ok:true}}; }
  return {status:404,body:{}}; } }; } };
window.SyokMesh3D.init({ api: async (p, o) => { const b=JSON.parse(o.body); window.__lastSys=b.messages[0].content; const r=window.__ai(b.messages); return { text: typeof r==="string"? r : JSON.stringify(r) }; }, openSheet(){ window.__opened=true; }, showToast(){}, workerUrl: () => "" });
window.SyokMesh3D.onOpen();
</script></body></html>`;
(async () => {
  const server = http.createServer((req, res) => {
    if (req.url === "/") { res.setHeader("Content-Type", "text/html"); return res.end(page_html); }
    if (/\/mesh3d-(pro|astra)/.test(req.url)) { res.statusCode = 404; return res.end(); } // the Pro files "fail to load": the basic screen must carry on alone
    const f = path.join(root, req.url.split("?")[0]); if (fs.existsSync(f)) { res.setHeader("Content-Type", "text/javascript"); return res.end(fs.readFileSync(f)); }
    res.statusCode = 404; res.end();
  }).listen(0);
  const port = server.address().port;
  const browser = await chromium.launch({ args: ["--use-gl=angle", "--use-angle=swiftshader", "--enable-unsafe-swiftshader", "--ignore-gpu-blocklist"] });
  const page = await browser.newPage({ viewport: { width: 1200, height: 800 } });
  const errors = []; page.on("pageerror", (e) => errors.push(e.message)); page.on("console", (m) => { if (m.type() === "error") errors.push(m.text()); });
  const notFound = []; page.on("response", (r) => { if (r.status() === 404) notFound.push(new URL(r.url()).pathname); }); // which addresses answered 404
  await page.goto(`http://127.0.0.1:${port}/`);
  const W = (ms) => page.waitForTimeout(ms);
  let n = 0; const ok = (name) => { n++; console.log(" ✓", name); };
  const state = () => page.evaluate(() => { const S = window.SyokMesh3D._state(); return { name: S.name, parts: S.hist ? S.hist.model.parts.map((p) => p.name) : null, size: S.hist ? window.SyokMesh3DCore.modelBox(S.hist.model).size.map((v) => Math.round(v * 10) / 10) : null, ops: S.hist ? S.hist.ops.length : 0, note: S.note, log: S.log, shared: S.shared, selected: S.selected }; });

  // 1. open an OBJ with two parts (made in the page) → viewer shows it, HUD has mm
  await page.evaluate(async () => { const C = window.SyokMesh3DCore; const g1 = C.boxGeom(10, 20, 30), g2 = C.boxGeom(4, 50, 4); for (let i = 1; i < g2.pos.length; i += 3) g2.pos[i] += 35; const obj = C.toOBJ({ parts: [C.newPart("body", g1.pos, g1.idx), C.newPart("handle", g2.pos, g2.idx)] }); await window.SyokMesh3D.openFile(new File([obj], "mug.obj", { type: "text/plain" })); });
  await page.waitForFunction(() => document.querySelector("#m3View canvas"), null, { timeout: 60000 });
  let s = await state(); assert.deepStrictEqual(s.parts, ["body", "handle"]); assert.deepStrictEqual(s.size, [10, 70, 30]); assert.ok(await page.evaluate(() => window.__opened));
  assert.ok((await page.textContent(".m3-hud")).includes("10 × 70 × 30 mm")); ok("OBJ opened: parts listed, size in mm on the viewer, sheet opened");
  const shot1 = await page.screenshot(); assert.ok(shot1.length > 5000);
  // the model is actually drawn (not a blank canvas)
  const drawn = await page.evaluate(() => { const c = document.querySelector("#m3View canvas"); const gl = c.getContext("webgl2") || c.getContext("webgl"); const px = new Uint8Array(4 * 64 * 64); gl.readPixels(Math.floor(c.width / 2) - 32, Math.floor(c.height / 2) - 32, 64, 64, gl.RGBA, gl.UNSIGNED_BYTE, px); const colors = new Set(); for (let i = 0; i < px.length; i += 4) colors.add(px[i] + "," + px[i + 1] + "," + px[i + 2]); return colors.size; });
  assert.ok(drawn > 3, "centre of the viewer has shading, got " + drawn + " colours"); ok("WebGL really renders the model");

  // 2. prompt → fake AI returns exact ops → applied, logged, undo/redo work, HUD updates
  await page.evaluate(() => { window.__ai = () => ({ ops: [{ op: "resize", axis: "y", mm: 140 }], say: "Made it 140 mm tall." }); });
  await page.fill("#m3Prompt", "make it 140 mm tall"); await page.click("#m3Go"); await W(400);
  s = await state(); assert.deepStrictEqual(s.size, [20, 140, 60]); assert.strictEqual(s.ops, 1); assert.ok(s.log[1].text.startsWith("Made it 140 mm tall.")); assert.ok((await page.textContent(".m3-hud")).includes("20 × 140 × 60"));
  assert.ok((await page.evaluate(() => window.__lastSys)).includes('"name":"handle"'), "the AI is told the parts"); ok("prompt → exact resize to 140 mm, logged, HUD updated");
  await page.click("#m3Undo"); await W(200); s = await state(); assert.deepStrictEqual(s.size, [10, 70, 30]); await page.click("#m3Redo"); await W(200); s = await state(); assert.deepStrictEqual(s.size, [20, 140, 60]); ok("undo / redo");
  // 2b. invalid first reply → retry with the problems → fixed reply is used
  await page.evaluate(() => { let k = 0; window.__ai = (msgs) => { k++; if (k === 1) return { ops: [{ op: "move", target: { part: "spout" }, x: 5 }] }; if (!/not valid.*No part called "spout"/.test(msgs[msgs.length - 1].content)) return "bad"; return { ops: [{ op: "stretch", target: { part: "handle" }, axis: "y", mm: 20 }], say: "Handle 20 mm longer." }; }; });
  await page.fill("#m3Prompt", "lengthen the spout"); await page.click("#m3Go"); await W(500);
  s = await state(); assert.deepStrictEqual(s.size, [20, 160, 60]); assert.ok(s.log.at(-1).text.startsWith("Handle 20 mm longer.")); ok("invalid AI reply → one retry with the exact problem → applied");
  // 2c. a question, not an edit
  await page.evaluate(() => { window.__ai = () => ({ ops: [], say: "It is 160 mm tall." }); });
  await page.fill("#m3Prompt", "how tall is it?"); await page.click("#m3Go"); await W(300); s = await state(); assert.strictEqual(s.ops, 2); assert.strictEqual(s.log.at(-1).text, "It is 160 mm tall."); ok("a question gets an answer, no edit");
  // 3. select a part by clicking its row → the AI is told
  await page.click('[data-part="handle"]'); await W(200); s = await state(); assert.strictEqual(s.selected, "handle");
  await page.evaluate(() => { window.__ai = () => ({ ops: [{ op: "color", hex: "red", target: { part: "handle" } }], say: "Red." }); });
  await page.fill("#m3Prompt", "make this red"); await page.click("#m3Go"); await W(300);
  assert.ok((await page.evaluate(() => window.__lastSys)).includes('SELECTED the part "handle"'));
  assert.strictEqual(await page.evaluate(() => window.SyokMesh3DCore.rgbToHex(window.SyokMesh3D._state().hist.model.parts[1].color)), "#d32f2f"); ok("selected part is passed to the AI; colour applied");

  // 4. downloads: GLB (metres), STL (mm, binary), OBJ
  const dl = async (btn) => { const [d] = await Promise.all([page.waitForEvent("download"), page.click(btn)]); const p = await d.path(); return { name: d.suggestedFilename(), buf: fs.readFileSync(p) }; };
  const glb = await dl("#m3Glb"); assert.ok(glb.name.endsWith(".glb") && glb.buf.slice(0, 4).toString() === "glTF" && glb.buf.length > 500);
  const stl = await dl("#m3Stl"); assert.strictEqual(stl.buf.readUInt32LE(80), 24, "24 triangles (two boxes)"); assert.strictEqual(stl.buf.length, 84 + 24 * 50);
  const obj = await dl("#m3Obj"); assert.ok(obj.buf.toString().includes("o handle")); ok("GLB / STL / OBJ downloads are real files");
  // 4b. the GLB re-opens with the same size (metres ↔ mm round trip, parts kept)
  await page.evaluate(async (b64) => { const bin = Uint8Array.from(atob(b64), (c) => c.charCodeAt(0)); await window.SyokMesh3D.openFile(new File([bin], "re.glb", { type: "model/gltf-binary" })); }, glb.buf.toString("base64"));
  await W(300); s = await state(); assert.deepStrictEqual(s.size, [20, 160, 60]); assert.deepStrictEqual(s.parts, ["body", "handle"]); ok("GLB re-opens at the same mm size with part names");
  // 4c. STL opens too (welded)
  await page.evaluate(async (b64) => { const bin = Uint8Array.from(atob(b64), (c) => c.charCodeAt(0)); await window.SyokMesh3D.openFile(new File([bin], "re.stl", { type: "model/stl" })); }, stl.buf.toString("base64"));
  await W(300); s = await state(); assert.deepStrictEqual(s.size, [20, 160, 60]); assert.strictEqual(await page.evaluate(() => window.SyokMesh3D._state().hist.model.parts[0].idx.length), 72); ok("STL opens and is welded (editable, not a triangle soup)");

  // 5. share with the team: chunked upload + chat note; open it back; save a version; stale version → 409 message
  await page.evaluate(() => { window.__ai = () => ({ ops: [{ op: "scale", factor: 0.5 }], say: "Half." }); });
  await page.fill("#m3Prompt", "half size"); await page.click("#m3Go"); await W(300);
  await page.click("#m3Share"); await page.waitForFunction(() => /Shared with the team/.test(window.SyokMesh3D._state().note), null, { timeout: 10000 });
  let R = await page.evaluate(() => window.__room); const mid = Object.keys(R.models)[0]; assert.ok(R.models[mid].ready && R.models[mid].chunks >= 1 && R.chat[0].includes("#3d:" + mid)); assert.strictEqual(R.models[mid].file, "re.stl"); assert.deepStrictEqual(R.models[mid].versions[0].ops, [{ op: "scale", factor: 0.5 }]); ok("share: uploaded in chunks, first version carries the edits, chat note posted");
  await page.evaluate(() => { const S = window.SyokMesh3D._state(); S.hist = null; S.shared = null; S.name = ""; }); await page.evaluate((id) => window.SyokMesh3D.openShared(id), mid); await page.waitForFunction(() => /Opened “/.test(window.SyokMesh3D._state().note), null, { timeout: 10000 });
  s = await state(); assert.deepStrictEqual(s.size, [10, 80, 30], "the saved edit (half size) was replayed"); assert.deepStrictEqual(s.shared, { id: mid, version: 1 }); ok("open a shared model: file downloaded, edits replayed, version known");
  await page.evaluate(() => { window.__ai = () => ({ ops: [{ op: "color", hex: "#0000ff" }], say: "Blue." }); }); await page.fill("#m3Prompt", "blue"); await page.click("#m3Go"); await W(300);
  await page.evaluate(() => { window.prompt = () => "made it blue"; }); await page.click("#m3Share"); await W(300);
  R = await page.evaluate(() => window.__room); assert.strictEqual(R.models[mid].versions.length, 2); assert.strictEqual(R.models[mid].versions[1].note, "made it blue"); assert.strictEqual(R.models[mid].versions[1].ops.length, 2); s = await state(); assert.deepStrictEqual(s.shared, { id: mid, version: 2 }); ok("save a new version: op list + note, version bumps");
  await page.evaluate(() => { window.SyokMesh3D._state().shared.version = 1; }); await page.click("#m3Share"); await W(300); s = await state(); assert.ok(/newer version first/.test(s.note)); ok("stale version → clear message, nothing lost");
  // 5b. team models list
  await page.click("#m3SharedBtn"); await W(300); assert.ok((await page.textContent("#m3Side")).includes("re.stl")); ok("Team models list shows the shared file");

  // 6. photos → exact hull: synthetic front (circle) + right (rectangle) → a rounded shape of the typed height
  await page.click("#m3Back"); await page.click("#m3PhotosBtn"); await W(200);
  await page.evaluate(() => { const S = window.SyokMesh3D._state(); const mk = (draw) => { const c = document.createElement("canvas"); c.width = 120; c.height = 160; const x = c.getContext("2d"); x.fillStyle = "#fff"; x.fillRect(0, 0, 120, 160); x.fillStyle = "#333"; draw(x); return { canvas: c, url: c.toDataURL(), cut: false }; };
    S.photos.front = mk((x) => { x.beginPath(); x.ellipse(60, 80, 50, 70, 0, 0, Math.PI * 2); x.fill(); }); S.photos.right = mk((x) => x.fillRect(45, 10, 30, 140)); });
  await page.evaluate(() => { const side = document.getElementById("m3Side"); window.SyokMesh3D._state().view = "photos"; }); await page.click("#m3PhotosBtn"); await page.click("#m3PhotosBtn"); await W(200);
  { const g = await page.evaluate(() => { const a = document.getElementById("m3HfGet"), box = document.getElementById("m3Hf"); return { href: a && a.href, target: a && a.target, rel: a && a.rel, text: a && a.textContent, vis: !!(a && a.offsetParent), before: !!(a && box && (a.compareDocumentPosition(box) & Node.DOCUMENT_POSITION_FOLLOWING)) }; });
    assert.strictEqual(g.href, "https://huggingface.co/settings/tokens"); assert.strictEqual(g.target, "_blank"); assert.ok(/noopener/.test(g.rel)); assert.strictEqual(g.text, "Get my free token"); assert.ok(g.vis && g.before, "button visible, above the token box");
    ok("the Photos → 3D tab has a visible 'Get my free token' button above the token box, opening the Hugging Face tokens page in a new tab"); }
  await page.fill("#m3Hmm", "70"); await page.click("#m3Hull"); await page.waitForFunction(() => /Shape built/.test(window.SyokMesh3D._state().note), null, { timeout: 20000 });
  s = await state(); assert.ok(Math.abs(s.size[1] - 70) < 3, "height " + s.size[1]); assert.ok(Math.abs(s.size[0] - 50) < 4, "width from the front photo " + s.size[0]); assert.ok(Math.abs(s.size[2] - 15) < 3, "depth from the side photo " + s.size[2]); ok("photos → exact shape: typed height, proportions from the silhouettes");

  // 7. the "AI change" bar (basic screen): one AI request = one Undo; Before | After; Undo AI change; Keep; Print-check line only with Pro
  await page.evaluate(async () => { const C = window.SyokMesh3DCore; const g1 = C.boxGeom(40, 20, 30), g2 = C.boxGeom(10, 10, 10); for (let i = 1; i < g2.pos.length; i += 3) g2.pos[i] += 40; const obj = C.toOBJ({ parts: [C.newPart("block", g1.pos, g1.idx), C.newPart("knob", g2.pos, g2.idx)] }); await window.SyokMesh3D.openFile(new File([obj], "ai.obj", { type: "text/plain" })); });
  await W(300); const aiState = () => page.evaluate(() => { const S = window.SyokMesh3D._state(), C = window.SyokMesh3DCore; return { parts: S.hist.model.parts.length, size: C.modelBox(S.hist.model).size.map((v) => Math.round(v * 10) / 10), ops: S.hist.ops.length, groups: S.hist.groupCount(), bar: !!document.querySelector("#m3AiBar"), barText: (document.querySelector("#m3AiBar") || {}).textContent || "", hud: (document.querySelector(".m3-hud") || {}).textContent || "", sceneParts: window.__sceneParts ? window.__sceneParts() : null, log: S.log.map((l) => l.text), sel: S.selected, note: S.note }; });
  await page.evaluate(() => { window.__sceneParts = () => window.SyokMesh3D.api().V.meshes.length; });
  const before0 = await aiState(); assert.strictEqual(before0.bar, false, "no bar before any AI request"); assert.deepStrictEqual(before0.size, [40, 55, 30]);
  await page.evaluate(() => { window.__ai = () => ({ ops: [{ op: "duplicate_part", target: { part: "knob" }, x: -10 }, { op: "color", hex: "#0000ff", target: { part: "knob" } }, { op: "scale", factor: 1.2 }], say: "Bigger, blue knob, one more knob." }); });
  await page.fill("#m3Prompt", "do three things"); await page.click("#m3Go"); await W(500);
  let a1 = await aiState(); assert.strictEqual(a1.ops, 3); assert.strictEqual(a1.groups, 1, "one AI request is one undo step"); assert.strictEqual(a1.parts, 3); assert.strictEqual(a1.bar, true);
  assert.ok(/AI made 3 changes\./.test(a1.barText), a1.barText); assert.ok(/Size 40 × 55 × 30 → 48 × 66 × 36 mm/.test(a1.barText), a1.barText); assert.ok(/2 → 3 parts/.test(a1.barText), a1.barText);
  assert.ok(!document_has_check(a1.barText), "no print-check line on the basic screen: " + a1.barText);
  function document_has_check(t) { return /Checking|No new problems|new problem/.test(t); }
  await page.click("#m3Undo"); await W(250); let a2 = await aiState(); assert.strictEqual(a2.ops, 0); assert.strictEqual(a2.parts, 2); assert.deepStrictEqual(a2.size, [40, 55, 30]); assert.strictEqual(a2.bar, false);
  assert.strictEqual(a2.log.at(-1), "Undid the AI change (3 edits)."); await page.click("#m3Redo"); await W(250); a2 = await aiState(); assert.strictEqual(a2.ops, 3); assert.strictEqual(a2.parts, 3); assert.deepStrictEqual(a2.size, [48, 66, 36]); assert.strictEqual(a2.bar, false, "Redo closes the bar");
  assert.strictEqual(a2.log.at(-1), "Redid the AI change (3 edits)."); ok("AI reply with 3 edits: bar says 3 changes + size + parts; ONE Undo restores the exact old model and removes the bar; Redo brings all 3 back");
  // a plain (non-AI) edit keeps the old log text
  await page.click("#m3Undo"); await W(200); a2 = await aiState(); assert.strictEqual(a2.log.at(-1), "Undid the AI change (3 edits)."); await page.click("#m3Redo"); await W(200);
  // Before | After
  await page.evaluate(() => { window.__ai = () => ({ ops: [{ op: "scale", factor: 2 }], say: "Doubled." }); }); await page.fill("#m3Prompt", "double"); await page.click("#m3Go"); await W(400);
  let b = await aiState(); assert.ok(/AI made 1 change\. Size 48 × 66 × 36 → 96 × 132 × 72 mm/.test(b.barText), b.barText); assert.ok(!/ parts/.test(b.barText.split("\n")[0]), "no parts count when the number of parts did not change: " + b.barText);
  await page.click("#m3AiBefore"); await W(250); b = await aiState(); assert.ok(b.hud.startsWith("Showing before the AI change"), b.hud); assert.ok(b.hud.includes("48 × 66 × 36"), b.hud);
  const sceneBox = () => page.evaluate(() => { const V = window.SyokMesh3D.api().V; const bb = new (window.SyokMesh3D.api().T())["Box3"]().setFromObject(V.group); return [bb.max.x - bb.min.x, bb.max.y - bb.min.y, bb.max.z - bb.min.z].map((v) => Math.round(v * 10) / 10); });
  assert.deepStrictEqual(await sceneBox(), [48, 66, 36], "the 3D scene shows the model from before"); assert.strictEqual(b.ops, 4, "history untouched while Before is shown");
  assert.strictEqual(await page.getAttribute("#m3AiBefore", "aria-pressed"), "true"); assert.strictEqual(await page.getAttribute("#m3AiAfter", "aria-pressed"), "false");
  // edits are refused: a tool/side button and a prompt; selection cannot change; history is not edited
  await page.fill("#m3Prompt", "a prompt typed while Before is shown"); await page.evaluate(() => { window.__aiCalls = 0; window.__ai = () => { window.__aiCalls++; return { ops: [{ op: "scale", factor: 3 }], say: "x" }; }; });
  await page.click("#m3Go"); await W(300); b = await aiState(); assert.strictEqual(b.ops, 4); assert.strictEqual(await page.evaluate(() => window.__aiCalls), 0, "the AI was not even asked"); assert.ok(/not done|back on After/i.test(b.note), b.note); assert.strictEqual(await page.inputValue("#m3Prompt"), "a prompt typed while Before is shown", "the typed text is kept");
  assert.ok(b.hud.startsWith("Showing") === false, "the click returned to After: " + b.hud); assert.deepStrictEqual(await sceneBox(), [96, 132, 72]);
  await page.click("#m3AiBefore"); await W(200); await page.click('[data-part="knob"]'); await W(200); b = await aiState(); assert.strictEqual(b.sel, null, "a part row click did not select while Before"); assert.strictEqual(b.ops, 4);
  await page.click("#m3AiBefore").catch(() => {}); await W(150); await page.click("#m3Undo").catch(() => {}); await W(200); b = await aiState(); assert.strictEqual(b.ops, 4, "Undo refused while Before");
  await page.click("#m3AiBefore"); await W(150); await page.click("#m3Reset"); await W(200); b = await aiState(); assert.strictEqual(b.ops, 4, "Reset refused while Before");
  await page.click("#m3AiBefore"); await W(150); { const r = await page.evaluate(() => { const c = window.SyokMesh3D.api().V.renderer.domElement.getBoundingClientRect(); return [c.left + c.width / 2, c.top + c.height / 2]; }); await page.mouse.click(r[0], r[1]); } await W(200); b = await aiState(); assert.strictEqual(b.sel, null, "tapping the 3D view in Before picks nothing"); assert.ok(b.hud.startsWith("Showing before"), "still Before: " + b.hud);
  await page.click("#m3AiAfter"); await W(250); b = await aiState(); assert.ok(!b.hud.startsWith("Showing"), b.hud); assert.deepStrictEqual(await sceneBox(), [96, 132, 72]); assert.strictEqual(b.ops, 4); ok("Before shows the old size in the scene and the HUD; prompt, Undo, Reset and part picks are refused (history untouched); After returns");
  // Undo AI change (only the newest group) and Keep
  await page.click("#m3AiBefore"); await W(150); await page.click("#m3AiUndo"); await W(300); b = await aiState(); assert.strictEqual(b.ops, 3); assert.deepStrictEqual(b.size, [48, 66, 36]); assert.strictEqual(b.bar, false); assert.ok(!b.hud.startsWith("Showing"), b.hud); assert.strictEqual(b.log.at(-1), "Undid the AI change (1 edit)."); assert.deepStrictEqual(await sceneBox(), [48, 66, 36]);
  await page.evaluate(() => { window.__ai = () => ({ ops: [{ op: "scale", factor: 0.5 }], say: "Half." }); }); await page.fill("#m3Prompt", "half"); await page.click("#m3Go"); await W(300);
  await page.click("#m3AiBefore"); await W(150); await page.click("#m3AiKeep"); await W(150); b = await aiState(); assert.strictEqual(b.bar, false); assert.strictEqual(b.ops, 4); assert.deepStrictEqual(b.size, [24, 33, 18], "Keep leaves the change in place");
  assert.ok(!b.hud.startsWith("Showing"), "Keep pressed while Before was shown: the line on the view is back on the real model: " + b.hud); assert.deepStrictEqual(await sceneBox(), [24, 33, 18], "Keep pressed while Before was shown: the scene shows the real model again");
  await page.click("#m3Undo"); await W(200); b = await aiState(); assert.strictEqual(b.ops, 3); assert.strictEqual(b.log.at(-1), "Undid the AI change (1 edit).", "Keep does not forget it came from the AI"); await page.click("#m3Redo"); await W(200);
  await page.fill("#m3Prompt", "half again"); await page.click("#m3Go"); await W(300); assert.strictEqual((await aiState()).bar, true); await page.click("#m3Undo"); await W(150); await page.click("#m3Redo"); await W(150); assert.strictEqual((await aiState()).bar, false);
  // a later manual edit (a second AI request that changes nothing keeps no bar; the Reset button removes it)
  await page.evaluate(() => { window.__ai = () => ({ ops: [{ op: "scale", factor: 2 }], say: "Back." }); }); await page.fill("#m3Prompt", "x2"); await page.click("#m3Go"); await W(300); assert.strictEqual((await aiState()).bar, true);
  await page.evaluate(() => { window.__ai = () => ({ ops: [], say: "It is fine." }); }); await page.fill("#m3Prompt", "is it fine?"); await page.click("#m3Go"); await W(300); assert.strictEqual((await aiState()).bar, false, "a new AI request replaces/closes the old bar");
  await page.evaluate(() => { window.__ai = () => ({ ops: [{ op: "scale", factor: 2 }], say: "x2." }); }); await page.fill("#m3Prompt", "x2 again"); await page.click("#m3Go"); await W(300); assert.strictEqual((await aiState()).bar, true); await page.click("#m3Reset"); await W(200); assert.strictEqual((await aiState()).bar, false, "Reset removes the bar");
  // the bar is also gone when another file is opened
  await page.evaluate(() => { window.__ai = () => ({ ops: [{ op: "scale", factor: 2 }], say: "x2." }); }); await page.fill("#m3Prompt", "x2 once more"); await page.click("#m3Go"); await W(300); assert.strictEqual((await aiState()).bar, true);
  await page.evaluate(async () => { const C = window.SyokMesh3DCore; const g = C.boxGeom(5, 5, 5); await window.SyokMesh3D.openFile(new File([C.toOBJ({ parts: [C.newPart("one", g.pos, g.idx)] })], "n.obj", { type: "text/plain" })); }); await W(300); assert.strictEqual((await aiState()).bar, false, "a new file closes the bar");
  ok("Undo AI change (also from Before), Keep, a new request, Redo, Reset and opening a file all behave; the bar goes away each time");
  { const sx = await page.evaluate(async () => { const C = window.SyokMesh3DCore, g = C.boxGeom(10, 10, 10); await window.SyokMesh3D.openFile(new File([C.toOBJ({ parts: [C.newPart("one", g.pos, g.idx)] })], "q.obj", { type: "text/plain" })); window.__ai = () => ({ ops: [{ op: "scale", factor: 2 }], say: "x2." }); return 1; }); await W(200); await page.fill("#m3Prompt", "bigger"); await page.click("#m3Go"); await W(300);
    const px = await page.evaluate(() => [...document.querySelectorAll("#m3AiBar, #m3AiBar *")].filter((e) => e.children.length === 0 || e.tagName === "BUTTON").map((e) => parseFloat(getComputedStyle(e).fontSize))); assert.ok(px.length >= 5 && px.every((v) => v <= 13.5), "AI bar text is at most 13.5px: " + JSON.stringify(px)); ok("every text in the AI bar is at most 13.5px"); }


  // ---- a character sheet dropped / picked / pasted is recognised, split, carved and loaded at once — no question, no dialog
  {
    const dialogs = []; page.on("dialog", (d) => { dialogs.push(d.message()); d.dismiss(); });
    await page.evaluate(MK_SHEET_SRC => { (0, eval)(MK_SHEET_SRC); }, MK_SHEET.replace(/^const MK_SHEET = `|`;$/g, "")); await page.evaluate((src) => { (0, eval)(src); }, SHAPE_SRC.replace(/^const SHAPE_SRC = `|`;$/g, ""));
    const sheet = await page.evaluate(() => window.__mkSheet(false)), single = await page.evaluate(() => window.__mkSheet(true));
    const fresh = async () => { await page.evaluate(async () => { const C = window.SyokMesh3DCore, g = C.boxGeom(10, 10, 10); window.SyokMesh3D._state().photos = {}; window.SyokMesh3D._state().extra = {}; window.SyokMesh3D._state().hmm = 100; await window.SyokMesh3D.openFile(new File([C.toOBJ({ parts: [C.newPart("one", g.pos, g.idx)] })], "box.obj", { type: "text/plain" })); }); };
    const sheetState = () => page.evaluate(() => { const S = window.SyokMesh3D._state(), C = window.SyokMesh3DCore; return { name: S.name, parts: S.hist ? S.hist.model.parts.length : 0, size: S.hist ? C.modelBox(S.hist.model).size : null, slots: Object.keys(S.photos).sort(), extra: Object.keys(S.extra || {}), cut: Object.values(S.photos).every((p) => p.cut), note: document.getElementById("m3Msg").textContent, ops: S.hist ? S.hist.ops.length : -1, view: S.view }; });
    const dropOn = (b64, name) => page.evaluate(({ b64, name }) => { const b = Uint8Array.from(atob(b64), (c) => c.charCodeAt(0)), dt = new DataTransfer(); dt.items.add(new File([b], name, { type: "image/png" })); document.getElementById("m3View").dispatchEvent(new DragEvent("drop", { dataTransfer: dt, bubbles: true, cancelable: true })); }, { b64, name });
    const loaded = () => page.waitForFunction(() => window.SyokMesh3D._state().name === "from sheet", null, { timeout: 15000 });
    const checkSheet = (s, how) => {
      assert.strictEqual(s.name, "from sheet", how); assert.strictEqual(s.parts, 1); assert.ok(Math.abs(s.size[1] - 100) < 0.6, "height is the height box value (100 mm): " + s.size); assert.ok(Math.abs(s.size[0] - 75) <= 75 * 0.05, "width follows the front piece's proportions (75 mm ±5%): " + s.size[0]);
      assert.deepStrictEqual(s.slots, ["back", "front", "left", "right", "top"], how + ": the split pieces are in the photo slots"); assert.deepStrictEqual(s.extra, ["angle1"], "the 3/4 view is kept as an extra picture"); assert.ok(s.cut, "each piece is a cut-out");
      assert.ok(/^Found a sheet with 6 views \(front, back, left, right, top \+ 1 angled\)\. Built the shape from front, (left|right) and top — \d+ s\. The size is a guess \(100 mm tall\): type the real height, e\.g\. “the height is 120 mm”\.$/.test(s.note), s.note); assert.strictEqual(s.ops, 0);
    };
    const shapeOk = async (how) => { const r = await page.evaluate(() => window.__shape.report()); assert.ok(r.front >= 0.9 && r.side >= 0.9, how + ": the carved model's outline matches the photos' silhouettes (front/side overlap " + r.front.toFixed(3) + " / " + r.side.toFixed(3) + ")"); return r; };
    await fresh(); const t0 = Date.now(); await dropOn(sheet, "sheet.png"); await loaded(); const dt = Date.now() - t0; checkSheet(await sheetState(), "drop"); await shapeOk("drop"); { const n = await page.evaluate(() => window.SyokMesh3D._state().sectionN); assert.ok(n >= 2 && n <= 10, "the cross-section roundness was fitted from the sheet's angled picture: n = " + n); } { const r = await page.evaluate(() => window.__shape.rawAndSmooth()); assert.ok(r.now < r.raw * 0.9, "the loaded surface is clearly smoother than the raw carve (mean angle between neighbouring faces " + r.raw.toFixed(2) + "° → " + r.now.toFixed(2) + "°)"); } { const r = await page.evaluate(() => { const Q = window.__shape; return Q.iou(Q.raster(0, 1, 90, 120), Q.ellipse(90, 120)); }); assert.ok(r >= 0.9, "the front of the carved model is round like the egg in the sheet, not a box (overlap with the ellipse " + r.toFixed(3) + ")"); } assert.ok(dt < 8000, "loaded within a few seconds: " + dt + " ms"); assert.deepStrictEqual(dialogs, []); ok("a sheet dropped on the 3D view is split and carved at once: 1 part, 100 mm tall, width from the front piece, pieces in the slots, the note names the views, no dialog");
    // the same through a photo slot (#m3Photo)
    await fresh(); await page.evaluate(() => { const S = window.SyokMesh3D._state(); S.view = "photos"; window.SyokMesh3D.api().renderSide(); });
    { const [fc] = await Promise.all([page.waitForEvent("filechooser"), page.click('[data-slot="left"]')]); await fc.setFiles({ name: "sheet.png", mimeType: "image/png", buffer: Buffer.from(sheet, "base64") }); } await loaded(); checkSheet(await sheetState(), "photo slot"); assert.deepStrictEqual(dialogs, []); ok("a sheet picked in a photo slot (#m3Photo) builds the same way");
    // the same through "Open a file"
    await fresh(); await page.setInputFiles("#m3File", { name: "sheet.png", mimeType: "image/png", buffer: Buffer.from(sheet, "base64") }); await loaded(); checkSheet(await sheetState(), "open"); ok("a sheet picked with “Open a file” builds the same way (the file box accepts pictures)");
    assert.ok((await page.getAttribute("#m3File", "accept")).includes("image/*"));
    // the same through paste (Ctrl+V) while 3D Studio is open
    await fresh(); await page.evaluate((b64) => { const b = Uint8Array.from(atob(b64), (c) => c.charCodeAt(0)), dt = new DataTransfer(); dt.items.add(new File([b], "image.png", { type: "image/png" })); document.body.dispatchEvent(new ClipboardEvent("paste", { clipboardData: dt, bubbles: true, cancelable: true })); }, sheet); await loaded(); checkSheet(await sheetState(), "paste"); assert.deepStrictEqual(dialogs, []); ok("a sheet pasted with Ctrl+V builds the same way");
    // the top view: a foreshortened one (90 × 68 instead of 90 × 88) is fitted and used; one that is no plan view of this object (a tiny dot) is left out
    for (const [kind, wantTop] of [["fore", true], ["dot", false]]) {
      const b64 = await page.evaluate((k) => window.__mkSheet(false, k === "dot" ? "rect" : k), kind); await fresh(); await dropOn(b64, "sheet.png"); await loaded(); const s4 = await sheetState(), ov = await page.evaluate(() => window.SyokMesh3D._state().planOverlap);
      assert.strictEqual(/ and top — /.test(s4.note), wantTop, kind + ": " + s4.note); assert.ok(wantTop ? ov >= 0.8 : true, kind + ": the share of the top outline inside the front-and-side plan is " + ov); assert.deepStrictEqual(s4.slots, ["back", "front", "left", "right", "top"], "the top piece stays in its slot either way");
    }
    ok("a foreshortened top view is fitted and used; a top view that is no plan view of the object is left out (and stays in its slot)");
    // dark objects with a TRANSPARENT background (a cut-out PNG in the slots, no stored mask): the silhouette is the picture's own transparency, not colour against the (transparent = black) corner
    await fresh(); await page.evaluate(() => { const S = window.SyokMesh3D._state(), mk = (w, h) => { const c = document.createElement("canvas"); c.width = w; c.height = h; const x = c.getContext("2d"); x.fillStyle = "rgb(14,14,16)"; x.beginPath(); x.ellipse(w / 2, h / 2, w / 2 - 2, h / 2 - 2, 0, 0, Math.PI * 2); x.fill(); return { canvas: c, url: c.toDataURL(), cut: false }; };
      S.photos = { front: mk(180, 240), left: mk(200, 240) }; S.view = "photos"; window.SyokMesh3D.api().renderSide(); document.getElementById("m3Hmm").value = "100"; document.getElementById("m3Hull").click(); });
    await page.waitForFunction(() => window.SyokMesh3D._state().name === "from photos", null, { timeout: 15000 }); await W(300);
    { const r = await page.evaluate(() => { const Q = window.__shape; return { front: Q.iou(Q.raster(0, 1, 90, 120), Q.ellipse(90, 120)), size: window.SyokMesh3DCore.modelBox(window.SyokMesh3D._state().hist.model).size }; }); assert.strictEqual(await page.evaluate(() => window.SyokMesh3D._state().sectionN), 2.5, "no angled picture: the default roundness 2.5"); assert.ok(r.front >= 0.9, "near-black objects on a transparent background: the front outline is the ellipse, not stripes (overlap " + r.front.toFixed(3) + ")"); assert.ok(Math.abs(r.size[1] - 100) < 0.6); } ok("near-black cut-out pictures (transparent background) carve the right outline: the picture's own transparency is the silhouette");
    // a single ordinary photo: front slot, no model built, no error
    await fresh(); await dropOn(single, "photo.png"); await W(1200); { const s2 = await sheetState(); assert.strictEqual(s2.name, "box"); assert.strictEqual(s2.parts, 1); assert.deepStrictEqual(s2.slots, ["front"]); assert.strictEqual(s2.view, "photos"); assert.ok(/front photo slot/.test(s2.note) && !/error|could not/i.test(s2.note), s2.note); assert.ok(Math.abs(s2.size[0] - 10) < 0.1, "the open model was not touched"); } ok("one ordinary photo dropped on the view goes to the front slot and opens the Photos panel; nothing is built");
    await fresh(); await page.evaluate(() => { const S = window.SyokMesh3D._state(); S.view = "photos"; window.SyokMesh3D.api().renderSide(); }); { const [fc] = await Promise.all([page.waitForEvent("filechooser"), page.click('[data-slot="back"]')]); await fc.setFiles({ name: "p.png", mimeType: "image/png", buffer: Buffer.from(single, "base64") }); } await W(800); { const s3 = await sheetState(); assert.deepStrictEqual(s3.slots, ["back"]); assert.strictEqual(s3.name, "box"); } ok("one ordinary photo in a photo slot still lands in that slot only");
    // an image is never opened as a 3D file
    assert.ok(!(await page.evaluate(() => { const S = window.SyokMesh3D._state(); return /Could not|not a 3D/i.test(S.note); })));
    assert.deepStrictEqual(dialogs, []);
  }
  assert.ok(await page.evaluate(() => !window.SyokMesh3DPro && !!document.querySelector("#m3Open") && !document.querySelector("#m3Pro")), "the basic screen was the one under test"); ok("the basic screen works on its own when the Pro files cannot load");
  // The only files allowed to be missing are the three Pro files this server withholds on purpose (and the browser's own favicon request).
  assert.deepStrictEqual([...new Set(notFound)].filter((u) => u !== "/favicon.ico").sort(), ["/app/mesh3d-astra.js", "/app/mesh3d-pro-core.js", "/app/mesh3d-pro.js"], "nothing else is missing");
  assert.deepStrictEqual(errors.filter((e) => !/favicon|net::ERR_FAILED|status of 404/.test(e)), [], "no page errors"); ok("the only missing files are the three Pro files withheld on purpose");
  console.log(`mesh3d-browser: all ${n} checks passed`);
  await browser.close(); server.close(); process.exit(0);
})().catch((e) => { console.error("BROWSER TEST FAILED:", e && e.stack || e); process.exit(1); });
