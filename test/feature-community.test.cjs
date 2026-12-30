// 🧊 3D Studio — community work inside your own model (app/mesh3d-community.js) on the real standalone page, with a stand-in for Syok's gallery and
// for the person's AI. What must hold: closed gallery = nothing changes at all; only a real match is placed by itself, as one undo step, after its
// fingerprint was checked; the maker's credit stays through saving, sharing and a downloaded file; server text is only ever text.
// Run: node test/feature-community.test.cjs   (Playwright and three@0.186.1; SHOTS=<folder> saves screenshots)
"use strict";
const assert = require("assert"), fs = require("fs"), path = require("path"), http = require("http"), crypto = require("crypto");
const root = process.env.M3_ROOT ? path.resolve(process.env.M3_ROOT) : path.join(__dirname, ".."), APP = path.join(root, "app");
const C = require(path.join(APP, "mesh3d-core.js")), M = require(path.join(APP, "mesh3d-community.js")), SH = require(path.join(APP, "mesh3d-share.js"));
let n = 0, bad = 0; const t = async (name, fn) => { try { await fn(); n++; console.log(" ✓", name); } catch (e) { bad++; console.log(" ✗", name, "\n   ", String((e && e.stack) || e).split("\n").slice(0, 5).join("\n    ")); } };
const done = () => { console.log(bad ? `feature-community: ${bad} of ${n + bad} checks FAILED` : `feature-community: all ${n} checks passed`); process.exit(bad ? 1 : 0); };
const sha = (b) => crypto.createHash("sha256").update(b).digest("hex"), id = (k) => ("m" + k).padEnd(24, "a"), BAD = `<img src=x onerror="window.__bad=1">`;
const PIC = "data:image/png;base64,iVBORw0KGgo=";
const boxPart = (name, w, h, d, at = [0, 0, 0]) => { const g = C.boxGeom(w, h, d), p = C.newPart(name, g.pos, g.idx, [0.2, 0.6, 0.4]); for (let i = 0; i < p.pos.length; i += 3) for (let a = 0; a < 3; a++) p.pos[i + a] += at[a]; return p; };
const card = (k, over) => Object.assign({ id: id(k), name: "Wooden boat", about: "", category: "toys", maker: { name: "CalmOtter42", id: "maker0001" }, stars: 1, remixes: 0, licence: "CC BY 4.0", credit: "c", picture: "/v1/community3d/m/" + id(k) + "/picture/0", size: 1, tris: 12, sha256: "", match: "good" }, over);
(async () => {
  // ------------------------------------------------------------ the step itself
  const scene = { parts: [boxPart("table", 100, 50, 100, [0, 25, 0])] };
  await t("the step: own size when it suits, half the scene when it does not, the asked height, on the floor beside it", () => {
    const place = (w, h, d, want) => { const s = M.stepFor({ parts: [boxPart("x", w, h, d, [500, 9, -40])] }, card(1), want, scene), m = C.applyOp(scene, s.op), b = C.partBox(m.parts[1]); return { size: b.size.map((v) => Math.round(v * 100) / 100), min: b.min.map((v) => Math.round(v * 100) / 100), name: m.parts[1].name }; };
    assert.deepStrictEqual(place(40, 30, 20), { size: [40, 30, 20], min: [55, 0, -10], name: "Wooden boat" }); // 5 mm beside the table (half of it is 50)
    assert.deepStrictEqual(place(2000, 1000, 500).size, [50, 25, 12.5]); assert.deepStrictEqual(place(1, 2, 1).size, [25, 50, 25]);
    const p = place(40, 30, 20, { name: "boat", height_mm: 60, x: 0, y: 50, z: 0 }); assert.deepStrictEqual(p, { size: [80, 60, 40], min: [-40, 50, -20], name: "boat" });
    assert.deepStrictEqual(place(40, 30, 20, { turn: 90 }).size, [20, 30, 40]); assert.deepStrictEqual(place(40, 30, 20, { y: 50 }).min, [-20, 50, -10], "only a height: on top, not floating beside it"); assert.deepStrictEqual(place(40, 30, 20, { y: 0 }).min, [55, 0, -10]);
  });
  await t("pictures, colours and finish come along; the step survives being saved as text; names never collide; the original is untouched", () => {
    const p = boxPart("hull", 40, 30, 20); p.uv = new Float32Array((p.pos.length / 3) * 2).fill(0.5); p.map = PIC; p.maps = { normal: PIC }; p.normalScale = 0.7; p.rough = 0.25; const before = JSON.stringify([...p.pos]);
    const s = M.stepFor({ parts: [p, boxPart("mast", 2, 40, 2)] }, card(1), {}, scene), op = JSON.parse(JSON.stringify(s.op)); assert.strictEqual(C.validateOp(op, scene), null);
    let m = C.applyOp(scene, op); m = C.applyOp(m, op); assert.deepStrictEqual(m.parts.map((x) => x.name), ["table", "Wooden boat 1", "Wooden boat 2", "Wooden boat 1 2", "Wooden boat 2 2"]);
    const q = m.parts[1]; assert.strictEqual(q.map, PIC); assert.strictEqual(q.maps.normal, PIC); assert.strictEqual(q.normalScale, 0.7); assert.strictEqual(q.rough, 0.25); assert.strictEqual(q.uv.length, p.uv.length);
    assert.strictEqual(JSON.stringify([...p.pos]), before); assert.strictEqual(C.modelBox({ parts: [m.parts[1], m.parts[2]] }).size[1], 40);
  });
  await t("a broken or strange step is refused with a sentence", () => {
    const ok = M.stepFor({ parts: [boxPart("x", 9, 9, 9)] }, card(1), {}, scene).op, part = (o) => ({ ...ok, parts: [{ ...ok.parts[0], ...o }] }), nan = Buffer.from(Float32Array.from([NaN, 0, 0]).buffer).toString("base64");
    for (const op of [{ ...ok, from: null }, { ...ok, from: { id: "x" } }, { ...ok, parts: [] }, { ...ok, parts: Array(65).fill(ok.parts[0]) }, part({ pos: "AAAA" }), part({ pos: nan }), part({ idx: Buffer.from(Uint32Array.from([0, 1, 9999]).buffer).toString("base64") }), part({ uv: "AAAA" }), part({ uv: Buffer.alloc((Buffer.from(ok.parts[0].pos, "base64").length / 12) * 8).toString("base64"), map: "https://evil.example.test/x.png" })]) { const e = C.validateOp(op, scene); assert.ok(e && e.length > 10, JSON.stringify(op).slice(0, 60)); }
  });
  await t("the credit is in a downloaded file as words and as a list, and is read back; the shared copy carries neither", () => {
    const u = [{ id: id(1), name: "Wooden \"boat\"", maker: "Ann" }], pad = Buffer.from(JSON.stringify({ asset: { version: "2.0" } }).padEnd(64, " ")), head = Buffer.alloc(20); head.writeUInt32LE(0x46546c67, 0); head.writeUInt32LE(2, 4); head.writeUInt32LE(84, 8); head.writeUInt32LE(64, 12); head.writeUInt32LE(0x4e4f534a, 16);
    const glb = Buffer.concat([head, pad]), out = SH.creditGlb(glb, u), json = JSON.parse(Buffer.from(out).subarray(20).toString().trim()); assert.ok(/Wooden "boat"" by Ann.*CC BY 4\.0/.test(json.asset.copyright)); assert.deepStrictEqual(SH.usesIn(out), u);
    assert.strictEqual(SH.creditGlb(glb, []), glb); assert.deepStrictEqual(SH.readStamp(SH.stamp(glb, { engine: "modeled", uses: u })).uses, u); assert.ok(!("uses" in SH.readStamp(SH.stamp(glb, { engine: "modeled" }))));
  });
  let chromium; try { ({ chromium } = require("playwright")); } catch { if (process.env.REQUIRE_BROWSER) { console.error("feature-community: Playwright is required"); process.exit(1); } console.log("browser tests skipped"); return done(); }
  const br = await chromium.launch({ args: ["--use-gl=angle", "--use-angle=swiftshader", "--enable-unsafe-swiftshader", "--ignore-gpu-blocklist"] });
  const THREE_DIR = [process.env.THREE_DIR, path.join(root, "node_modules", "three")].filter(Boolean).find((d) => fs.existsSync(path.join(d, "build/three.module.js")));
  const server = http.createServer((q, r) => { let u = q.url.split("?")[0]; if (/^\/syok-3d-studio\/?$/.test(u)) u = "/syok-3d-studio/index.html"; const f = path.join(root, u); if (fs.existsSync(f) && fs.statSync(f).isFile()) { r.setHeader("Content-Type", f.endsWith(".wasm") ? "application/wasm" : f.endsWith(".css") ? "text/css" : f.endsWith(".html") ? "text/html; charset=utf-8" : "text/javascript; charset=utf-8"); return r.end(fs.readFileSync(f)); } r.statusCode = 404; r.end(); });
  await new Promise((r) => server.listen(0, "127.0.0.1", r)); const URL0 = `http://127.0.0.1:${server.address().port}/syok-3d-studio`;
  const W = {}, reset = (o) => Object.assign(W, { calls: [], chat: [], shareBody: null, open: true, items: [], myWork: null, ai: [], file: null, findDown: false, held: 0 }, o); let GLB = null, PNG = null, ctx = null; const errors = [];
  const serve = async (route) => {
    const rq = route.request(), u = new URL(rq.url()), p = u.pathname, m = rq.method(), H = { "access-control-allow-origin": "*", "access-control-allow-headers": "*", "access-control-allow-methods": "*", "access-control-expose-headers": "*" };
    const js = (o, status = 200) => route.fulfill({ status, contentType: "application/json", headers: H, body: JSON.stringify(o) });
    if (m === "OPTIONS") return route.fulfill({ status: 204, headers: H }); W.calls.push(m + " " + p + u.search);
    if (p === "/v1/me") return js({ user: { id: "u1", email: "a@example.test" }, personalWorkerUrl: "https://mine.example.test", paid: true });
    if (p === "/v1/chat") { W.chat.push(rq.postDataJSON()); const a = W.ai.shift(); return js({ text: typeof a === "string" ? a : JSON.stringify(a), provider: "x" }); }
    if (p === "/v1/store/files" && m === "PUT") return js({ ok: true, file: { id: "r" + "0123456789abcdef".repeat(2) } });
    const rest = p.replace("/v1/community3d", "") || "/"; let x;
    if (rest === "/") return js(W.open ? { ok: true, open: true, founder: false, categories: ["toys"], rows: { trending: [], new: [], featured: [] }, month: null, theme: null, terms: { version: 2, words: null } } : { ok: true, open: false, founder: false });
    if (rest === "/find") { if (W.held) await new Promise((r) => setTimeout(r, W.held)); return W.findDown ? js({ ok: false, message: "Too many requests. Wait a minute and try again." }, 429) : js({ ok: true, open: true, items: W.items }); }
    if (rest === "/me") return js({ ok: true, profile: { name: "RedFox7", about: "" } });
    if (rest === "/mine") return js({ ok: true, items: W.myWork || [] });
    if (rest === "/share") { W.shareBody = rq.postDataJSON(); return js({ ok: true, id: id(77), state: "pending" }); }
    if (/\/picture\/\d$/.test(rest)) return route.fulfill({ status: 200, headers: H, contentType: "image/png", body: PNG });
    if (/\/file$/.test(rest)) return route.fulfill({ status: 200, headers: H, contentType: "model/gltf-binary", body: W.file || GLB });
    if ((x = /^\/m\/([a-z0-9]+)$/.exec(rest))) return js({ ok: true, model: W.items.find((c) => c.id === x[1]) });
    return js({ ok: true });
  };
  async function start({ signedIn = true, viewport = { width: 1280, height: 860 } } = {}) {
    if (ctx) await ctx.close(); ctx = await br.newContext({ viewport, permissions: ["clipboard-read", "clipboard-write"] });
    await ctx.addInitScript((s) => { try { localStorage.setItem("syok3d.splash", "off"); if (s) { localStorage.setItem("syok_access_token", "stand-in"); localStorage.setItem("syok_refresh_token", "r"); localStorage.setItem("syok_token_expiry", String(Date.now() + 3600e3)); } } catch { /* ok */ } }, signedIn);
    if (THREE_DIR) await ctx.route("https://cdn.jsdelivr.net/npm/three@0.186.1/**", (r) => r.fulfill({ status: 200, contentType: "text/javascript", headers: { "access-control-allow-origin": "*" }, body: fs.readFileSync(path.join(THREE_DIR, r.request().url().split("/three@0.186.1/")[1])) }));
    await ctx.route(/\/v1\//, serve); const p = await ctx.newPage(); p.on("pageerror", (e) => errors.push(e.message)); p.on("dialog", (d) => d.accept()); await p.goto(URL0);
    await p.waitForFunction(() => document.querySelector("#m3Pro") && window.SyokMesh3DPro && window.SyokMesh3DSave && window.SyokMesh3DShare && window.SyokMesh3DCommunity && window.SyokMesh3DGallery && window.SyokMesh3DGallery._st.front, null, { timeout: 90000 }); return p;
  }
  const project = (p) => p.evaluate(() => { const C = window.SyokMesh3DCore, a = window.SyokMesh3D.api(), g = C.boxGeom(100, 50, 100); a.S.hist = C.makeHistory({ parts: [C.newPart("table", g.pos, g.idx, [0.5, 0.3, 0.2])] }); a.S.name = "Room"; a.S.fileName = "project.glb"; a.S.source = null; a.S.log = []; a.S.view = "edit"; window.SyokMesh3DPro._go("edit"); a.render(); });
  const say = async (p, text) => { await p.fill("#m3Prompt", text); await p.click("#m3Go"); await p.waitForFunction(() => !window.SyokMesh3D.api().S.busy, null, { timeout: 30000 }); };
  const state = (p) => p.evaluate(() => { const S = window.SyokMesh3D.api().S; return { parts: S.hist.model.parts.map((x) => x.name), ops: S.hist.ops.map((o) => o.op), groups: S.hist.groups.length, log: S.log.map((l) => l.text), uses: window.SyokMesh3DCommunity.uses(S).map((x) => x.name + "/" + x.maker), note: (document.getElementById("m3pStatus") || document.getElementById("m3Note") || document.body).textContent }; });
  const shot = async (p, f) => { if (process.env.SHOTS) await p.screenshot({ path: path.join(process.env.SHOTS, f + ".png") }); }, count = (re) => W.calls.filter((c) => re.test(c)).length;
  const ASK = { ops: [{ op: "find_shared", want: "wooden boat", also: ["ship"], name: "boat", x: 0, y: 25, z: 0 }], say: "Added a boat on the table." };
  try {
    reset(); let p = await start();
    const made = await p.evaluate(async () => { const C = window.SyokMesh3DCore, mk = (n, w, h, d, c) => { const g = C.boxGeom(w, h, d); return C.newPart(n, g.pos, g.idx, c); }, b = new Uint8Array(await window.SyokMesh3DPro.glb(window.SyokMesh3D.api(), { parts: [mk("hull", 60, 20, 24, [0.5, 0.3, 0.1])] })); let s = ""; for (const x of b) s += String.fromCharCode(x); const c = document.createElement("canvas"); c.width = c.height = 64; c.getContext("2d").fillRect(9, 9, 40, 40); return [btoa(s), c.toDataURL("image/png").split(",")[1]]; });
    GLB = Buffer.from(made[0], "base64"); PNG = Buffer.from(made[1], "base64"); const boat = (k, o) => card(k, { sha256: sha(GLB), ...o });

    await t("closed gallery: the AI is told nothing, nothing is asked, and its other edits work as before", async () => {
      reset({ open: false, ai: [{ ops: [{ op: "color", target: { part: "table" }, hex: "#ff0000" }], say: "Red." }] }); p = await start(); await project(p); await say(p, "make it red");
      assert.ok(!/find_shared|add_shared/.test(JSON.stringify(W.chat[0]))); assert.strictEqual(count(/find/), 0); const s = await state(p); assert.deepStrictEqual(s.ops, ["color"]); assert.strictEqual(await p.textContent("#m3Shared"), "");
    });
    await t("add a wooden boat: found, checked, placed where the AI said, one undo step, credited, and its use counted once", async () => {
      reset({ ai: [ASK], items: [boat(1), boat(2, { name: "Old " + BAD + " boat", maker: { name: BAD, id: "m2" } }), boat(3, { name: "Harbour", match: "close" })] }); p = await start(); await project(p); await say(p, "add a wooden boat on the table");
      assert.ok(W.chat[0].messages[0].content.includes("find_shared")); assert.ok(W.calls.some((c) => c === "GET /v1/community3d/find?q=wooden%20boat&or=ship"), W.calls.join("\n"));
      const s = await state(p); assert.deepStrictEqual(s.parts, ["table", "boat"]); assert.deepStrictEqual(s.ops, ["add_shared"]); assert.strictEqual(s.groups, 1); assert.deepStrictEqual(s.uses, ["Wooden boat/CalmOtter42"]);
      assert.ok(/Added “Wooden boat” by CalmOtter42, CC BY 4\.0\. Its credit stays with your project\./.test(s.log.at(-1)), s.log.at(-1)); assert.strictEqual(await p.evaluate(() => window.SyokMesh3DCore.partBox(window.SyokMesh3D.api().S.hist.model.parts[1]).min[1]), 25);
      await p.waitForFunction(() => document.querySelectorAll("#m3cOffers img").length === 1); assert.ok((await p.textContent("#m3cOffers")).includes("<img src=x")); assert.ok((await p.textContent("#m3cUses")).includes("CalmOtter42")); assert.strictEqual(count(/POST .*\/use$/), 1); await shot(p, "community-added");
    });
    await t("swap: the other match takes its place in the same spot, still one step; undo takes everything back, the credit too", async () => {
      await p.click(`[data-shared="${id(2)}"]`); await p.waitForFunction(() => /Old/.test(window.SyokMesh3DCommunity.uses()[0]?.name || "")); let s = await state(p); assert.deepStrictEqual(s.ops, ["add_shared"]); assert.deepStrictEqual(s.parts, ["table", "boat"]); assert.strictEqual(s.uses.length, 1);
      assert.strictEqual(await p.evaluate(() => window.SyokMesh3DCore.partBox(window.SyokMesh3D.api().S.hist.model.parts[1]).min[1]), 25);
      await p.evaluate(() => { const a = window.SyokMesh3D.api(); a.afterEdit(a.undoStep()); }); s = await state(p); assert.deepStrictEqual([s.parts, s.uses], [["table"], []]); assert.strictEqual(await p.textContent("#m3Shared"), "");
    });
    await t("later steps in the same answer may use the new part, all as one undo step", async () => {
      reset({ ai: [{ ops: [...ASK.ops, { op: "color", target: { part: "boat" }, hex: "#00ff00" }], say: "A green boat." }], items: [boat(1)] }); await project(p); await say(p, "add a green boat"); const s = await state(p); assert.deepStrictEqual(s.ops, ["add_shared", "color"]); assert.strictEqual(s.groups, 1);
    });
    await t("an AI can not make up a work: its own add_shared is left out; and a thing from a refused first answer is not said to be added", async () => {
      const fake = { op: "add_shared", from: { id: id(8), name: "Famous statue", maker: "Somebody" }, name: "s", parts: M.stepFor({ parts: [boxPart("x", 9, 9, 9)] }, card(8), {}, null).op.parts };
      reset({ ai: [{ ops: [fake], say: "Statue." }], items: [boat(1)] }); await project(p); await say(p, "add a statue"); let s = await state(p); assert.deepStrictEqual([s.ops, s.uses], [[], []]);
      reset({ ai: [{ ops: [...ASK.ops, { op: "color", target: { part: "nothing here" }, hex: "#00ff00" }], say: "Boat." }, { ops: [{ op: "color", target: { part: "table" }, hex: "#00ff00" }], say: "Green table." }], items: [boat(1), boat(2)] }); await project(p); await say(p, "a boat, and make it green"); s = await state(p);
      assert.deepStrictEqual(s.ops, ["color"]); assert.ok(!/Wooden boat/.test(s.log.at(-1)), s.log.at(-1)); assert.strictEqual(count(/\/use$/), 0); assert.strictEqual(await p.textContent("#m3Shared"), "");
    });
    await t("nothing really fits: nothing is placed, the closest ones are offered as buttons, a press adds one", async () => {
      reset({ ai: [{ ops: [...ASK.ops, { op: "color", target: { part: "boat" }, hex: "#00ff00" }], say: "Added." }], items: [boat(3, { name: "Harbour", match: "close" })] }); await project(p); await say(p, "add a wooden boat"); let s = await state(p);
      assert.deepStrictEqual(s.ops, []); assert.ok(/Nobody has shared “wooden boat” yet\. The closest are below\./.test(s.log.at(-1)) && !/Added/.test(s.log.at(-1)), s.log.at(-1)); assert.strictEqual(W.chat.length, 1, "the AI is not asked again"); assert.strictEqual(count(/\/use$/), 0); await shot(p, "community-closest");
      await p.click(`[data-shared="${id(3)}"]`); await p.waitForFunction(() => window.SyokMesh3D.api().S.hist.ops.length === 1); s = await state(p); assert.deepStrictEqual(s.uses, ["Harbour/CalmOtter42"]);
    });
    await t("nothing at all: a sentence with another way; a server that is busy: its own words, nothing changed", async () => {
      reset({ ai: [ASK, ASK] }); await project(p); await say(p, "add a boat"); let s = await state(p); assert.ok(/You can make one: Generate, Start with words\./.test(s.log.at(-1))); assert.deepStrictEqual(s.ops, []);
      W.findDown = true; await say(p, "add a boat"); s = await state(p); assert.deepStrictEqual(s.ops, []); assert.ok(await p.evaluate(() => document.body.textContent.includes("Too many requests. Wait a minute")));
    });
    await t("a file that is not the one that was checked is never placed", async () => {
      reset({ ai: [ASK], items: [boat(9)], file: Buffer.concat([GLB, Buffer.from("x")]) }); await project(p); await say(p, "add a boat"); const s = await state(p); assert.deepStrictEqual(s.ops, []); assert.ok(await p.evaluate(() => /fingerprint is different/.test(document.body.textContent))); assert.strictEqual(count(/\/use$/), 0);
    });
    await t("at most three at once; signed out it works too, but no use is counted", async () => {
      reset({ ai: [{ ops: Array(5).fill(ASK.ops[0]), say: "Five boats." }], items: [boat(1)] }); await project(p); await say(p, "five boats"); let s = await state(p); assert.strictEqual(s.ops.length, 3); assert.ok(/Only 3 shared models/.test(s.log.at(-1)));
      reset({ items: [boat(1)] }); const q = await start({ signedIn: false }); await project(q); await q.evaluate(async (c) => window.SyokMesh3DCommunity.place(c), boat(1)); s = await state(q); assert.deepStrictEqual(s.uses.length, 1); assert.strictEqual(count(/\/use$/), 0); p = await start();
    });
    await t("another model opened while it was looking: the new one is left alone", async () => {
      reset({ ai: [ASK], items: [boat(1)], held: 1500 }); await project(p); await p.fill("#m3Prompt", "add a boat"); await p.click("#m3Go"); await p.waitForTimeout(500); await project(p); await p.waitForFunction(() => !window.SyokMesh3D.api().S.busy, null, { timeout: 20000 }); assert.deepStrictEqual((await state(p)).ops, []);
    });
    await t("the credit stays: saved and opened again, in a downloaded GLB and from that file, and it is sent with a share", async () => {
      reset({ items: [boat(1)] }); await project(p); await p.evaluate((c) => window.SyokMesh3DCommunity.place(c), boat(1)); assert.strictEqual(await p.evaluate(() => window.SyokMesh3DSave.flush()), true);
      const recs = await p.evaluate(async () => { const S = window.SyokMesh3DSave, l = await S.list(); return l.length; }); assert.ok(recs >= 1);
      const file = await p.evaluate(async () => { const a = window.SyokMesh3D.api(), b = new Uint8Array(await window.SyokMesh3DPro.glb(a, a.S.hist.model)); let s = ""; for (const x of b) s += String.fromCharCode(x); return btoa(s); });
      assert.ok(/Contains \\"Wooden boat\\" by CalmOtter42/.test(Buffer.from(file, "base64").toString("latin1"))); await project(p); assert.deepStrictEqual((await state(p)).uses, []);
      await p.evaluate(async (f) => { const a = window.SyokMesh3D.api(); await a.openFile(new File([Uint8Array.from(atob(f), (c) => c.charCodeAt(0))], "mine.glb"), { open: false }); const b = new Uint8Array(await window.SyokMesh3DPro.glb(a, a.S.hist.model)); let s = ""; for (const x of b) s += String.fromCharCode(x); if (!s.includes("Contains")) throw new Error("downloaded again at once, the credit was gone"); a.render(); }, file); await p.waitForFunction(() => /CalmOtter42/.test(document.getElementById("m3Shared").textContent)); assert.deepStrictEqual((await state(p)).uses, ["Wooden boat/CalmOtter42"]);
      await p.evaluate(() => window.SyokMesh3DShare.open()); await p.waitForSelector("#m3shGo", { timeout: 30000 }); assert.ok(/“Wooden boat” by CalmOtter42 is inside your model/.test(await p.textContent(`[data-use="${id(1)}"]`))); await shot(p, "community-share");
      await p.fill("#m3shName", "Harbour scene"); await p.selectOption("#m3shCat", "toys"); await p.check("#m3shOwns"); await p.check("#m3shLicence"); await p.click("#m3shGo"); await p.waitForSelector("#m3shDone", { timeout: 30000 }); assert.deepStrictEqual(W.shareBody.uses, [id(1)]); await p.evaluate(() => window.SyokMesh3DShare.close());
    });
    await t("a saved project keeps it after a reload; \"It is not in it any more\" takes it off the share", async () => {
      await project(p); await p.evaluate((c) => window.SyokMesh3DCommunity.place(c), boat(1)); await p.evaluate(() => window.SyokMesh3DSave.flush()); reset({ items: [boat(1)] }); await p.reload(); await p.waitForFunction(() => window.SyokMesh3DCommunity && window.SyokMesh3DShare && document.querySelector("#m3Restore button"), null, { timeout: 60000 });
      await p.click("#m3Restore button"); await p.waitForFunction(() => window.SyokMesh3D.api().S.hist, null, { timeout: 20000 }); await p.waitForFunction(() => window.SyokMesh3DCommunity.uses().length === 1, null, { timeout: 10000 });
      await p.evaluate(() => window.SyokMesh3DShare.open()); await p.waitForSelector(`[data-use="${id(1)}"] button`, { timeout: 30000 }); await p.click(`[data-use="${id(1)}"] button`); assert.deepStrictEqual((await state(p)).uses, []); await p.evaluate(() => window.SyokMesh3DShare.close());
      await p.evaluate((c) => window.SyokMesh3DCommunity.place(c), boat(1)); assert.strictEqual((await state(p)).uses.length, 1, "added again, credited again");
    });
    await t("Fix it for me: the repaired work still knows the shared works inside it, and sends them with what it replaces", async () => {
      const old = boat(50, { name: "My harbour", state: "returned", reason: "x", fix: "Repair this.", engine: "modeled", uses: [{ id: id(1), note: "Row by row by Ann" }, { id: "", note: "Gone by Bob" }] }); reset({ myWork: [old], items: [boat(1)] }); p = await start(); await p.evaluate((i) => window.SyokMesh3DGallery.fix(i), id(50));
      await p.waitForFunction(() => /Ready to repair/.test(document.body.textContent), null, { timeout: 30000 }); assert.deepStrictEqual((await state(p)).uses, ["Row by row/Ann"]);
      await p.evaluate(() => window.SyokMesh3DShare.open()); await p.waitForSelector("#m3shGo", { timeout: 30000 }); await p.check("#m3shOwns"); await p.check("#m3shLicence"); await p.click("#m3shGo"); await p.waitForSelector("#m3shDone", { timeout: 30000 }); assert.deepStrictEqual([W.shareBody.uses, W.shareBody.replaces], [[id(1)], id(50)]); await p.evaluate(() => window.SyokMesh3DShare.close());
    });
    await t("shared with the team: the model goes as it is on screen, with no list of edits; a new version is offered as a new model", async () => {
      reset({ items: [boat(1)] }); await project(p); await p.evaluate((c) => window.SyokMesh3DCommunity.place(c), boat(1)); const r = await p.evaluate(async () => { const sent = []; window.SyokTeam = { room: () => ({ ready: () => true, call: async (m, path, b) => { sent.push([m, path, b && b.ops]); return { status: 200, body: { model: { id: "t1", versions: [1] }, version: { v: 2 } } }; } }) }; const a = window.SyokMesh3D.api(); await a.share(); const S = a.S, first = [S.hist.ops.length, S.hist.model.parts.length, S.shared && S.shared.id, window.SyokMesh3DCommunity.uses().length]; return [sent.filter((x) => /commit/.test(x[1])), first]; });
      assert.deepStrictEqual(r, [[["POST", "/models/t1/commit", []]], [0, 2, "t1", 1]]);
      const again = await p.evaluate(async (c) => { const sent = []; window.SyokTeam = { room: () => ({ ready: () => true, call: async (m, path) => { sent.push(path); return { status: 200, body: { model: { id: "t2", versions: [1] }, version: { v: 2 } } }; } }) }; await window.SyokMesh3DCommunity.place(c); await window.SyokMesh3D.api().share(); return [sent.some((x) => /versions/.test(x)), window.SyokMesh3D.api().S.shared.id]; }, boat(1)); assert.deepStrictEqual(again, [false, "t2"]);
    });
    await t("Add to my model on the gallery's page: only while a model is open", async () => {
      reset({ items: [boat(1)] }); await project(p); await p.evaluate((i) => window.SyokMesh3DGallery.open(i), id(1)); await p.waitForSelector("#glAdd", { timeout: 20000 }); await p.click("#glAdd"); await p.waitForFunction(() => window.SyokMesh3D.api().S.hist.ops.length === 1); assert.strictEqual(await p.$("#m3Gallery"), null);
      p = await start(); await p.evaluate((i) => window.SyokMesh3DGallery.open(i), id(1)); await p.waitForSelector("#glRemix", { timeout: 20000 }); assert.strictEqual(await p.$("#glAdd"), null);
    });
    await t("phone width: nothing sticks out", async () => {
      p = await start({ viewport: { width: 390, height: 780 } }); reset({ ai: [ASK], items: [boat(1), boat(2), boat(4), boat(5)] }); await project(p); await say(p, "add a boat"); assert.ok(await p.evaluate(() => document.documentElement.scrollWidth <= innerWidth + 1)); await shot(p, "community-phone");
    });
    await t("no text became code, and no page error", async () => { assert.strictEqual(await p.evaluate(() => window.__bad), undefined); assert.deepStrictEqual(errors, []); });
  } catch (e) { bad++; console.log(" ✗ stopped:", e.stack); }
  await br.close(); server.close(); done();
})();
