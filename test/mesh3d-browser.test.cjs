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
    if (seg.length===1 && method==="POST"){ const id="m"+(Object.keys(R.models).length+1); R.models[id]={id,...body,versions:[],ready:false,createdBy:"Lau"}; return {status:200,body:{model:R.models[id]}}; }
    if (seg.length===1 && method==="GET") return {status:200,body:{models:Object.values(R.models).filter(m=>m.ready).map(m=>({...m,versions:m.versions.length,canDelete:true}))}};
    const m=R.models[seg[1]]; if(!m) return {status:404,body:{message:"no"}};
    if (seg[2]==="chunk" && method==="PUT"){ R.chunks[seg[1]+":"+seg[3]]=body.b64; return {status:200,body:{ok:true}}; }
    if (seg[2]==="chunk" && method==="GET") return {status:200,body:{b64:R.chunks[seg[1]+":"+seg[3]]}};
    if (seg[2]==="commit"){ m.ready=true; m.versions.push({v:1,ops:body.ops||[],note:"",by:"Lau"}); return {status:200,body:{model:m}}; }
    if (seg[2]==="versions"){ if(body.baseVersion!==m.versions.length) return {status:409,body:{}}; const v={v:m.versions.length+1,ops:body.ops,note:body.note,by:"Lau"}; m.versions.push(v); return {status:200,body:{version:v}}; }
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
  await page.fill("#m3Hmm", "70"); await page.click("#m3Hull"); await page.waitForFunction(() => /Shape built/.test(window.SyokMesh3D._state().note), null, { timeout: 20000 });
  s = await state(); assert.ok(Math.abs(s.size[1] - 70) < 3, "height " + s.size[1]); assert.ok(Math.abs(s.size[0] - 50) < 4, "width from the front photo " + s.size[0]); assert.ok(Math.abs(s.size[2] - 15) < 3, "depth from the side photo " + s.size[2]); ok("photos → exact shape: typed height, proportions from the silhouettes");

  assert.ok(await page.evaluate(() => !window.SyokMesh3DPro && !!document.querySelector("#m3Open") && !document.querySelector("#m3Pro")), "the basic screen was the one under test"); ok("the basic screen works on its own when the Pro files cannot load");
  // The only files allowed to be missing are the three Pro files this server withholds on purpose (and the browser's own favicon request).
  assert.deepStrictEqual([...new Set(notFound)].filter((u) => u !== "/favicon.ico").sort(), ["/app/mesh3d-astra.js", "/app/mesh3d-pro-core.js", "/app/mesh3d-pro.js"], "nothing else is missing");
  assert.deepStrictEqual(errors.filter((e) => !/favicon|net::ERR_FAILED|status of 404/.test(e)), [], "no page errors"); ok("the only missing files are the three Pro files withheld on purpose");
  console.log(`mesh3d-browser: all ${n} checks passed`);
  await browser.close(); server.close(); process.exit(0);
})().catch((e) => { console.error("BROWSER TEST FAILED:", e && e.stack || e); process.exit(1); });
