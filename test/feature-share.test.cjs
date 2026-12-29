// 🧊 3D Studio — share to the gallery and My shared models (app/mesh3d-share.js) against a stand-in server.
// What must hold: nothing private leaves in the file; nothing is uploaded before both boxes are ticked and Share is pressed; a refusal deletes
// the uploaded copy; a model whose terms forbid sharing is never uploaded; the source is kept through saving and the cloud copy.
// Run: node test/feature-share.test.cjs   (Playwright and three@0.186.1 for the page part)
const assert = require("assert"), fs = require("fs"), path = require("path"), http = require("http"), zlib = require("zlib");
const root = process.env.M3_ROOT ? path.resolve(process.env.M3_ROOT) : path.join(__dirname, ".."), APP = path.join(root, "app"), S = require(path.join(APP, "mesh3d-share.js"));
let pass = 0; const failed = []; const t = async (name, fn) => { try { const x = await fn(); pass++; console.log(" ✓ " + name + (x ? " (" + x + ")" : "")); } catch (e) { failed.push(name); console.log(" ✗ " + name + "\n    " + (e && e.stack || e)); } };
const done = () => { console.log(failed.length ? `feature-share: ${pass} passed, ${failed.length} FAILED` : `feature-share: all ${pass} checks passed`); process.exit(failed.length ? 1 : 0); };

// ---------------------------------------------------------------- small builders
const SECRET = "SECRET-person@example.com";
const crcT = []; for (let n = 0; n < 256; n++) { let c = n; for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1; crcT[n] = c >>> 0; }
const chunk = (type, d) => { const b = Buffer.alloc(12 + d.length); b.writeUInt32BE(d.length, 0); b.write(type, 4, "latin1"); d.copy(b, 8); let c = 0xffffffff; for (let i = 4; i < 8 + d.length; i++) c = crcT[(c ^ b[i]) & 255] ^ (c >>> 8); b.writeUInt32BE((c ^ 0xffffffff) >>> 0, 8 + d.length); return b; };
const exif = (turn) => { const b = Buffer.from([0x49, 0x49, 42, 0, 8, 0, 0, 0, 1, 0, 0x12, 1, 3, 0, 1, 0, 0, 0, turn, 0, 0, 0, 0, 0, 0, 0]); return Buffer.concat([b, Buffer.from(SECRET + " camera GPS")]); };
const PNG_HEAD = Buffer.from([0x89, 0x50, 0x4e, 0x47, 13, 10, 26, 10]);
function png(extra) {
  const h = Buffer.alloc(13); h.writeUInt32BE(2, 0); h.writeUInt32BE(2, 4); h[8] = 8; h[9] = 6; const raw = Buffer.from([0, 255, 0, 0, 255, 0, 255, 0, 255, 0, 0, 0, 255, 255, 9, 9, 9, 255]);
  return Buffer.concat([PNG_HEAD, chunk("IHDR", h), ...(extra || []), chunk("IDAT", zlib.deflateSync(raw)), chunk("IEND", Buffer.alloc(0)), Buffer.from("after the end " + SECRET)]);
}
const seg = (m, d) => { const h = Buffer.from([0xff, m, 0, 0]); h.writeUInt16BE(d.length + 2, 2); return Buffer.concat([h, d]); };
const jpeg = (turn) => Buffer.concat([Buffer.from([0xff, 0xd8]), seg(0xe0, Buffer.concat([Buffer.from("JFIF\0\1\2\0\0\1\0\1\1\1", "latin1"), Buffer.from("abc")])), seg(0xe1, Buffer.concat([Buffer.from("Exif\0\0"), exif(turn)])),
  seg(0xe1, Buffer.from("http://ns.adobe.com/xap/1.0/\0<x>" + SECRET + "</x>")), seg(0xe2, Buffer.from("ICC_PROFILE\0\1\1profile")), seg(0xed, Buffer.from("Photoshop " + SECRET)), seg(0xfe, Buffer.from(SECRET)),
  seg(0xdb, Buffer.alloc(65, 1)), seg(0xda, Buffer.from([1, 1, 0, 0, 63, 0])), Buffer.from([0x12, 0xff, 0x00, 0x34, 0xff, 0xd0, 0x56]), Buffer.from([0xff, 0xd9]), Buffer.from(SECRET)]);
const riff = (type, d) => { const h = Buffer.alloc(8); h.write(type); h.writeUInt32LE(d.length, 4); return Buffer.concat([h, d, Buffer.alloc(d.length & 1)]); };
const webp = (turn) => { const body = Buffer.concat([Buffer.from("WEBP"), riff("VP8X", Buffer.from([0x0c, 0, 0, 0, 1, 0, 0, 1, 0, 0])), riff("VP8 ", Buffer.from("pixels!")), riff("EXIF", exif(turn)), riff("XMP ", Buffer.from(SECRET))]); return riff("RIFF", body); };

function glb(json, bin) {
  const j = Buffer.from(JSON.stringify(json)); const jp = Buffer.concat([j, Buffer.alloc((4 - j.length % 4) % 4, 32)]), bp = Buffer.concat([bin, Buffer.alloc((4 - bin.length % 4) % 4)]);
  const u = (n) => { const b = Buffer.alloc(4); b.writeUInt32LE(n); return b; };
  return Buffer.concat([Buffer.from("glTF"), u(2), u(12 + 8 + jp.length + 8 + bp.length), u(jp.length), Buffer.from("JSON"), jp, u(bp.length), Buffer.from("BIN\0"), bp]);
}
const read = (g) => { g = Buffer.from(g); const n = g.readUInt32LE(12); return { json: JSON.parse(g.subarray(20, 20 + n).toString()), bin: g.subarray(28 + n), all: g }; };
const viewOf = (r, i) => { const v = r.json.bufferViews[i]; return r.bin.subarray(v.byteOffset, v.byteOffset + v.byteLength); };
const POS = Buffer.from(Float32Array.from([0, 0, 0, 1, 0, 0, 0, 1, 0]).buffer), IDX = Buffer.from(Uint16Array.from([0, 1, 2, 0]).buffer).subarray(0, 6), UV = Buffer.from(Float32Array.from([0, 0, 1, 0, 0, 1]).buffer);
function dirty(image, mime) {
  const parts = [POS, IDX, Buffer.alloc(2), UV, image, Buffer.from(SECRET + " unused view")]; let off = 0; const views = parts.map((p) => { const v = { buffer: 0, byteOffset: off, byteLength: p.length, name: SECRET }; off += p.length + (4 - p.length % 4) % 4; return v; });
  const bin = Buffer.concat(parts.map((p) => Buffer.concat([p, Buffer.alloc((4 - p.length % 4) % 4)])));
  return glb({
    asset: { version: "2.0", generator: "Tool of " + SECRET, copyright: SECRET, extras: { syok3d: { engine: "syok", ask: "" } } }, extras: { a: SECRET }, author: SECRET, scene: 0,
    scenes: [{ name: SECRET, nodes: [0, 1], extras: { a: SECRET } }], cameras: [{ type: "perspective", name: SECRET, perspective: { yfov: 1, znear: 0.1 } }],
    nodes: [{ name: SECRET, mesh: 0, translation: [1, 2, 3], extras: { syokName: SECRET }, owner: SECRET }, { name: "cam " + SECRET, camera: 0 }, { name: "orphan " + SECRET, mesh: 1 }],
    meshes: [{ name: SECRET, extras: { targetNames: [SECRET] }, primitives: [{ attributes: { POSITION: 0, TEXCOORD_0: 2, _SECRETNAME: 0 }, indices: 1, material: 0, extras: { a: SECRET } }] }, { name: SECRET, primitives: [{ attributes: { POSITION: 3 } }] }],
    materials: [{ name: SECRET, extras: { a: SECRET }, doubleSided: true, pbrMetallicRoughness: { baseColorFactor: [1, 0.5, 0, 1], baseColorTexture: { index: 0, extensions: { KHR_texture_transform: { offset: [0.5, 0], note: SECRET } } }, metallicFactor: 0.2 }, extensions: { KHR_materials_clearcoat: { clearcoatFactor: 0.7, note: SECRET, name: SECRET }, VENDOR_private: { who: SECRET } } }, { name: "unused " + SECRET }],
    textures: [{ name: SECRET, source: 0, sampler: 0 }], samplers: [{ name: SECRET, magFilter: 9729 }], images: [{ name: SECRET, bufferView: 4, mimeType: mime, extras: { a: SECRET } }],
    accessors: [{ name: SECRET, bufferView: 0, componentType: 5126, count: 3, type: "VEC3", min: [0, 0, 0], max: [1, 1, 0] }, { bufferView: 1, componentType: 5123, count: 3, type: "SCALAR" }, { bufferView: 3, componentType: 5126, count: 3, type: "VEC2" }, { bufferView: 5, componentType: 5126, count: 2, type: "VEC3", name: SECRET }],
    bufferViews: views, buffers: [{ byteLength: bin.length, name: SECRET }], extensionsUsed: ["KHR_materials_clearcoat", "KHR_texture_transform", "VENDOR_private", "KHR_xmp_json_ld"], extensions: { KHR_xmp_json_ld: { packets: [{ a: SECRET }] } },
  }, bin);
}
const has = (b, s) => Buffer.from(b).includes(Buffer.from(s || SECRET));

// ---------------------------------------------------------------- the stand-in server
const W = { open: false, founder: false, me: null, mine: [], files: [], calls: [], share: null, shareBody: null, putBytes: null, meBody: null, listDown: false };
const reset = () => Object.assign(W, { sharedPuts: 0, calls: [], share: null, shareBody: null, putBytes: null, meBody: null });
const sha = (b) => require("crypto").createHash("sha256").update(b).digest("hex");
const JOB = "0123456789abcdef0123456789abcdef";
function engine(req, res, rest) {
  const js = (x) => { res.setHeader("Content-Type", "application/json"); res.end(JSON.stringify(x)); };
  if (rest === "health") return js({ ok: true, models: { photo: "ready", understand: "ready" }, limits: { usd_per_run_at_most: 0.5, change: 300 } });
  if (rest === "jobs" && req.method === "POST") { req.resume(); return js({ job: JOB, state: "queued" }); }
  if (rest === "jobs/" + JOB) return js(W.hold ? { job: JOB, state: "running", step: "Making", progress: 0.4, tries: [] } : { job: JOB, state: "done", best: 1, tries: [{ try: 1, model: true }], seconds: 1 });
  if (rest.startsWith("jobs/" + JOB + "/model.glb")) { res.setHeader("Content-Type", "model/gltf-binary"); return res.end(W.engineModel); }
  res.statusCode = 404; js({ error: "engine", message: "no" });
}
function server3(req, res, url) {
  if (url.pathname.startsWith("/v1/mesh/own/")) return engine(req, res, url.pathname.slice(13));
  const parts = []; req.on("data", (d) => parts.push(d)); req.on("end", () => {
    const body = Buffer.concat(parts), p = url.pathname, m = req.method; W.calls.push(m + " " + p);
    const js = (x, c = 200) => { res.statusCode = c; res.setHeader("Content-Type", "application/json"); res.end(JSON.stringify(x)); };
    if (p === "/v1/community3d/" || p === "/v1/community3d") return js({ ok: true, open: W.open, founder: W.founder, categories: ["animals", "vehicles", "people", "toys", "home", "game"], terms: { version: W.version || 1, words: W.words || null }, theme: W.theme ? { title: W.theme.title } : null });
    if (p === "/v1/community3d/theme") return W.theme === "down" ? js({ ok: false, message: "x" }, 500) : js({ ok: true, open: true, theme: { title: W.theme.title }, mine: { entry: W.theme.entry || null, can: [], takesEntries: W.theme.closed !== true } });
    if (p === "/v1/community3d/me" && m === "GET") return js({ ok: true, profile: W.me });
    if (p === "/v1/community3d/me" && m === "POST") { if (!W.auto) return js({ ok: false, error: "no_name", message: "No free name." }, 503); W.me = { id: "m1", name: "QuietHarbour482", about: "I make boats" }; return js({ ok: true, profile: W.me }); }
    if (p === "/v1/community3d/me") { const b = JSON.parse(body); if (/syok|admin/i.test(b.name)) return js({ ok: false, error: "reserved", message: "That name is reserved. Choose another." }, 400); W.meBody = b; W.me = { id: "m1", name: b.name, about: b.about || "" }; return js({ ok: true, profile: W.me }); }
    if (p === "/v1/community3d/mine") { if (W.listDown) return js({ ok: false, message: "Try later." }, 500); return js({ ok: true, items: W.mine }); }
    if (p === "/v1/community3d/share") {
      W.shareBody = JSON.parse(body); const s = W.share;
      if (s === "drop") return req.socket.destroy();
      if (s === "made-then-drop") { W.mine.push({ id: "c".repeat(24), name: W.shareBody.name, sha256: sha(W.putBytes), state: "pending" }); res.statusCode = 502; return res.end("<html>bad gateway</html>"); }
      if (s) return js(s[1], s[0]);
      const rep = W.shareBody.replaces && W.mine.some((x) => x.id === W.shareBody.replaces && x.state === "returned"); if (rep) W.mine = W.mine.filter((x) => x.id !== W.shareBody.replaces);
      if (rep) W.mine.push({ id: "a".repeat(24), name: W.shareBody.name, sha256: W.sameFile ? W.sameFile : sha(W.putBytes), state: "pending" });
      return js({ ok: true, id: "a".repeat(24), state: "pending", ...(rep ? { replaced: true } : {}), ...(W.shareBody.theme ? (W.themeNo ? { notEntered: W.themeNo } : { entered: W.theme.title }) : {}) });
    }
    const del = /^\/v1\/community3d\/m\/([a-z0-9]+)$/.exec(p); if (del && m === "DELETE") { if (W.delRefuse) return js({ ok: false, message: "Not yours." }, 403); W.mine = W.mine.filter((x) => x.id !== del[1]); return js({ ok: true }); }
    if (p === "/v1/store/files" && m === "PUT") { const f = { id: "f" + (W.files.length + 1), folder: url.searchParams.get("folder"), name: url.searchParams.get("name"), size: body.length, createdAt: Date.now(), url: "/nowhere" }; if (f.folder === "3D Studio shared") { W.putBytes = body; W.sharedPuts++; } else W.projectBytes = body; W.files.push(Object.assign(f, { bytes: body })); return js({ ok: true, file: { id: f.id } }); }
    if (p === "/v1/store/files" && m === "GET") return js({ ok: true, files: W.files.map((f) => ({ id: f.id, folder: f.folder, name: f.name, size: f.size, createdAt: f.createdAt, url: "/blob/" + f.id })) });
    const sf = /^\/v1\/store\/files\/(\w+)$/.exec(p); if (sf && m === "DELETE") { W.files = W.files.filter((f) => f.id !== sf[1]); return js({ ok: true }); }
    js({ ok: false, message: "No such route." }, 404);
  });
}

(async () => {
  await t("clean: notes, names, camera, private extensions and unused data are gone; the shape's bytes are the same", () => {
    const src = dirty(png([chunk("tEXt", Buffer.from("Author\0" + SECRET)), chunk("zTXt", Buffer.from("c\0\0" + SECRET)), chunk("iTXt", Buffer.from(SECRET)), chunk("tIME", Buffer.alloc(7)), chunk("prVt", Buffer.from(SECRET))]), "image/png"), out = S.clean(src), r = read(out), j = r.json;
    assert.ok(has(src) && !has(out), "a secret survived"); assert.ok(!has(out, "SECRET"));
    assert.deepStrictEqual(j.asset, { version: "2.0", generator: "Syok 3D Studio" });
    assert.deepStrictEqual([j.nodes.length, j.meshes.length, j.materials.length, j.images.length, j.accessors.length, j.bufferViews.length, j.cameras, j.extensions, j.extras], [2, 1, 1, 1, 3, 4, undefined, undefined, undefined]);
    assert.deepStrictEqual([j.nodes[0].name, j.meshes[0].name, j.materials[0].name, j.images[0].name], ["node0", "part0", "material0", "image0"]);
    assert.deepStrictEqual(j.nodes[0].translation, [1, 2, 3]); assert.deepStrictEqual(j.extensionsUsed, ["KHR_materials_clearcoat", "KHR_texture_transform"]);
    assert.strictEqual(j.materials[0].extensions.KHR_materials_clearcoat.clearcoatFactor, 0.7); assert.deepStrictEqual(j.materials[0].pbrMetallicRoughness.baseColorTexture.extensions.KHR_texture_transform, { offset: [0.5, 0] });
    const p = j.meshes[0].primitives[0]; assert.deepStrictEqual(Object.keys(p.attributes), ["POSITION", "TEXCOORD_0"]);
    for (const [acc, want] of [[p.attributes.POSITION, POS], [p.indices, IDX], [p.attributes.TEXCOORD_0, UV]]) assert.ok(viewOf(r, j.accessors[acc].bufferView).equals(want), "geometry bytes changed");
    const img = viewOf(r, j.images[0].bufferView); assert.ok(img.equals(png().subarray(0, img.length)) && img.length < png().length, "the picture's pixels changed");
    assert.strictEqual(S.triangles(out), 1); assert.ok(Buffer.from(S.clean(out)).equals(Buffer.from(out)), "cleaning twice gives the same file");
  });
  await t("clean: a JPEG loses EXIF, XMP, comments and what follows the end; the colour profile stays; a turned one is never passed on as it is", () => {
    assert.strictEqual(S.turnOf(jpeg(6)), 6); assert.throws(() => S.clean(dirty(jpeg(6), "image/jpeg")), /stored turned/);
    const out = S.clean(dirty(jpeg(1), "image/jpeg")), r = read(out), img = viewOf(r, r.json.images[0].bufferView);
    assert.ok(!has(out, "SECRET") && !has(out, "Photoshop") && !has(out, "ns.adobe")); assert.ok(has(img, "ICC_PROFILE") && has(img, "JFIF") && !has(img, "abc"));
    assert.ok(img.includes(Buffer.from([0x12, 0xff, 0x00, 0x34, 0xff, 0xd0, 0x56, 0xff, 0xd9])), "picture data changed"); assert.ok(img.subarray(-2).equals(Buffer.from([0xff, 0xd9])));
    assert.ok(!has(img, "Exif"));
  });
  await t("clean: a PNG keeps only its colour profile (without its label); a WebP loses EXIF and XMP; turned ones are noticed", () => {
    const p = S.cleanImage(png([chunk("eXIf", exif(1)), chunk("iCCP", Buffer.from(SECRET + "\0\0zz"))])).bytes; assert.ok(!has(p, "SECRET") && !has(p, "eXIf") && has(p, "iCCPicc\0\0zz"));
    const w = Buffer.from(S.cleanImage(webp(1)).bytes); assert.ok(!has(w, "SECRET") && !has(w, "XMP ") && !has(w, "EXIF") && has(w, "pixels!")); assert.strictEqual(w.readUInt32LE(4), w.length - 8); assert.strictEqual(w[20] & 0x0c, 0);
    assert.deepStrictEqual([S.turnOf(png([chunk("eXIf", exif(8))])), S.turnOf(webp(3))], [8, 3]);
    assert.throws(() => S.cleanImage(riff("RIFF", Buffer.concat([Buffer.from("WEBP"), riff("ANIM", Buffer.alloc(6))]))), /moving picture/);
  });
  await t("clean refuses what it cannot clean: not a GLB, outside files, compression, unknown picture kinds, cut-off pictures", () => {
    assert.throws(() => S.clean(Buffer.from("not a model at all, just words")), /not a GLB/);
    const base = { asset: { version: "2.0" } };
    assert.throws(() => S.clean(glb({ ...base, extensionsRequired: ["KHR_draco_mesh_compression"] }, Buffer.alloc(4))), /cannot be cleaned/);
    assert.throws(() => S.clean(glb({ ...base, buffers: [{ uri: "http://x/y.bin", byteLength: 4 }] }, Buffer.alloc(0))), /outside itself/);
    assert.throws(() => S.clean(dirty(Buffer.from("GIF89a" + SECRET), "image/gif")), /not PNG, JPEG or WebP/);
    assert.throws(() => S.clean(dirty(jpeg(1).subarray(0, 40), "image/jpeg")), /picture/);
  });
  await t("where a model comes from: by the Studio's own names, the file's note, and the strictest of two", () => {
    const d = (fileName, hasFile = true, shared = false) => { const x = S.detect({ fileName, hasFile, shared }); return x.ask ? x.engine + "/" + x.ask : x.engine; };
    assert.deepStrictEqual(["syok-3d.glb", "ai-from-photos.glb", "tencent-hunyuan.obj", "hunyuan3d-multiview.glb", "tripo.glb", "from-photos.stl", "from-sheet.stl", "chair.stl", "Meshy_AI_cat.glb", "my-tripo-dog.glb"].map((n) => d(n)),
      ["syok", "trellis", "hunyuan", "hunyuan", "unknown/tripo", "modeled", "modeled", "own-file", "unknown/meshy", "unknown/tripo"]);
    assert.strictEqual(d("project.glb", false), "modeled"); assert.strictEqual(d("other.glb", false), "unknown"); assert.strictEqual(d("astra-build.glb", false), "unknown/tripo"); assert.strictEqual(d("team.glb", true, true), "unknown");
    const c = (a, b) => S.combine({ engine: a }, { engine: b }).engine;
    assert.deepStrictEqual([c("syok", "hunyuan"), c("tripo-free", "modeled"), c("unknown", "syok"), c("modeled", "syok"), c("trellis", "own-file")], ["hunyuan", "tripo-free", "unknown", "syok", "trellis"]);
    const g = S.clean(dirty(png(), "image/png")), stamped = S.stamp(g, { engine: "hunyuan", ask: "", origin: { id: "b".repeat(24), name: "Cat", maker: { name: "Maker" } } });
    assert.deepStrictEqual(S.readStamp(stamped), { engine: "hunyuan", ask: "", origin: { id: "b".repeat(24), name: "Cat", maker: "Maker" } }); assert.strictEqual(S.readStamp(g), null);
    assert.ok(!has(S.clean(stamped), "syok3d") && !has(S.clean(stamped), "Maker"), "the note must not be shared");
    assert.ok(S.SHAREABLE.every((e) => S.ENGINES.includes(e)) && !["hunyuan", "tripo-free", "meshy-free", "unknown"].some((e) => S.SHAREABLE.includes(e)));
  });

  // ================================================================== Chromium
  let chromium; try { ({ chromium } = require("playwright")); } catch { if (process.env.REQUIRE_BROWSER) throw new Error("REQUIRE_BROWSER is set but Playwright is not installed"); console.log("feature-share browser tests: skipped (Playwright is not installed here)"); return done(); }
  let br; try { br = await chromium.launch({ args: ["--use-gl=angle", "--use-angle=swiftshader", "--enable-unsafe-swiftshader", "--ignore-gpu-blocklist"] }); } catch (e) { if (process.env.REQUIRE_BROWSER) throw e; console.log("feature-share browser tests: skipped (no browser: " + String(e.message).split("\n")[0] + ")"); return done(); }
  const THREE_DIR = [process.env.THREE_DIR, path.join(root, "node_modules", "three")].filter(Boolean).find((d) => fs.existsSync(path.join(d, "build/three.module.js")));
  const IMPORTMAP = `<script type="importmap">{"imports":{"three":"https://cdn.jsdelivr.net/npm/three@0.186.1/build/three.module.js","three/addons/":"https://cdn.jsdelivr.net/npm/three@0.186.1/examples/jsm/"}}</script>`;
  const BRIDGE = `{ api: async () => ({ text: "{}" }), apiRaw: (p, o) => fetch(p, o), workerUrl: () => (window.__out ? "" : location.origin), authHeader: async () => ({}), openSheet() {}, showToast() {} }`;
  const html = `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">${IMPORTMAP}<style>body{margin:0;background:#07050E;color:#eee;font:13px system-ui}.sheet{visibility:hidden}.sheet.open{visibility:visible}</style></head><body>
<aside id="sheet-mesh" class="sheet wide open"><div id="m3Root"></div></aside><script src="/app/mesh3d-core.js"></script><script src="/app/mesh3d.js"></script>
<script>window.SyokMesh3D.init(${BRIDGE}); window.SyokMesh3D.onOpen();</script></body></html>`;
  // The standalone page's layout (app/mesh3d-blender.js), for the screenshots.
  const studio = `<!doctype html><html lang="en" data-theme="dark"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">${IMPORTMAP}<link rel="stylesheet" href="/app/mesh3d-blender.css"><style>html,body{margin:0;height:100%}.sheet{position:fixed;inset:0}#m3Root{height:100%}</style></head><body>
<aside id="sheet-mesh" class="sheet wide open"><div id="m3Root"></div></aside><script>window.SyokMesh3DOptions={layout:"blender"}</script><script src="/app/mesh3d-core.js"></script><script src="/app/mesh3d-blender.js"></script><script src="/app/mesh3d.js"></script>
<script>window.SyokMesh3D.init(${BRIDGE}); window.SyokMesh3D.onOpen();</script></body></html>`;
  const server = http.createServer((req, res) => {
    const url = new URL(req.url, "http://x"), u = decodeURIComponent(url.pathname); if (u.startsWith("/v1/")) return server3(req, res, url);
    if (u.startsWith("/blob/")) { const f = W.files.find((x) => x.id === u.slice(6)); res.statusCode = f ? 200 : 404; return res.end(f ? f.bytes : ""); }
    if (u === "/" || u === "/studio") { res.setHeader("Content-Type", "text/html; charset=utf-8"); return res.end(u === "/" ? html : studio); }
    const f = path.join(root, u); if (f.startsWith(root) && fs.existsSync(f) && fs.statSync(f).isFile()) { res.setHeader("Content-Type", f.endsWith(".wasm") ? "application/wasm" : f.endsWith(".css") ? "text/css" : "text/javascript"); return res.end(fs.readFileSync(f)); }
    res.statusCode = 404; res.end("");
  });
  await new Promise((r) => server.listen(0, "127.0.0.1", r));
  const BASE = `http://127.0.0.1:${server.address().port}`;
  try {
    const errors = [];
    const newPage = async (width, height, at) => {
      const ctx = await br.newContext({ viewport: { width, height } });
      if (THREE_DIR) await ctx.route("https://cdn.jsdelivr.net/npm/three@0.186.1/**", (r) => r.fulfill({ status: 200, contentType: "text/javascript", headers: { "access-control-allow-origin": "*" }, body: fs.readFileSync(path.join(THREE_DIR, r.request().url().split("/three@0.186.1/")[1])) }));
      const page = await ctx.newPage(); page.on("pageerror", (e) => errors.push(e.message)); page.on("console", (m) => { if ((m.type() === "error" || /THREE\./.test(m.text())) && !/net::ERR|Failed to load resource|GPU stall/.test(m.text())) errors.push("console: " + m.text()); });
      await page.goto(BASE + (at || "/")); await page.waitForFunction(() => window.SyokMesh3DPro && window.SyokMesh3DPro.layout && window.SyokMesh3DShare && window.SyokMesh3DSave && document.querySelector("#m3Pro"), null, { timeout: 90000 }); return page;
    };
    let page = await newPage(1280, 860);
    const newProject = () => page.evaluate(() => { window.SyokMesh3DPro._act("new"); });
    const openAs = (name) => page.evaluate(async (name) => { const a = window.SyokMesh3D.api(), C = window.SyokMesh3DCore, g = C.boxGeom(40, 40, 40), glb = await a.toGlb({ parts: [C.newPart("my secret part", g.pos, g.idx, [0.8, 0.2, 0.2])] }); await a.openFile(new File([name.endsWith(".stl") ? C.toSTL({ parts: [C.newPart("p", g.pos, g.idx)] }) : glb], name), { open: false }); }, name);
    const src = () => page.evaluate(() => window.SyokMesh3DShare.source(window.SyokMesh3D.api().S));
    const show = () => page.evaluate(() => { window.SyokMesh3DShare.close(); return window.SyokMesh3DShare.open(); });
    const text = () => page.textContent("#m3Sh .b");
    const fill = async (name) => { await page.fill("#m3shName", name); await page.selectOption("#m3shCat", "toys"); await page.check("#m3shOwns"); await page.check("#m3shLicence"); };
    const msg = (re) => page.waitForFunction((s) => new RegExp(s).test((document.getElementById("m3shMsg") || {}).textContent || ""), re.source, { timeout: 30000 });
    const shared = () => W.files.filter((f) => f.folder === "3D Studio shared");
    const uploads = () => W.sharedPuts;

    await t("the button is hidden while the gallery is closed, shown to the founder and when it opens", async () => {
      await newProject(); await page.waitForTimeout(1500); assert.strictEqual(await page.$("#m3ShareGallery"), null); assert.ok(W.calls.some((c) => /community3d/.test(c)));
      W.founder = true; await page.evaluate(() => window.SyokMesh3DShare.refresh()); await page.waitForSelector("#m3ShareGallery"); W.founder = false; await page.evaluate(() => window.SyokMesh3DShare.refresh()); assert.strictEqual(await page.$("#m3ShareGallery"), null);
      W.open = true; await page.evaluate(() => window.SyokMesh3DShare.refresh()); await page.waitForSelector("#m3ShareGallery");
    });
    await t("closed gallery, opened from code: a sentence, no form, nothing uploaded", async () => { W.open = false; reset(); await show(); await page.waitForSelector("#m3shErr"); assert.ok(/not open for sharing/.test(await text())); assert.strictEqual(await page.$("#m3shGo"), null); assert.strictEqual(uploads(), 0); W.open = true; await page.evaluate(() => window.SyokMesh3DShare.refresh()); });
    await t("signed out: a sentence", async () => { await page.evaluate(() => { window.__out = true; }); await show(); assert.ok(/Sign in to Syok AI/.test(await text())); await page.evaluate(() => { window.__out = false; }); });
    await t("three boxes, none ticked; Share stays off until the first two are; the optional one does not count", async () => {
      reset(); await page.evaluate(() => window.SyokMesh3DShare.close()); await page.click("#m3ShareGallery"); await page.waitForSelector("#m3shGo");
      assert.deepStrictEqual(await page.$$eval("#m3Sh input[type=checkbox]", (l) => l.map((x) => x.checked)), [false, false, false]);
      const off = () => page.isDisabled("#m3shGo"); assert.ok(await off()); await page.check("#m3shSafety"); assert.ok(await off()); await page.check("#m3shOwns"); assert.ok(await off()); await page.check("#m3shLicence"); assert.ok(!(await off())); await page.uncheck("#m3shOwns"); assert.ok(await off());
      assert.strictEqual(await page.inputValue("#m3shName"), ""); assert.ok(await page.isVisible("#m3shWho")); assert.ok(/Three AI judges look first/.test(await text())); assert.ok(/CC BY 4\.0/.test(await text()));
      await page.waitForSelector("#m3Sh img"); assert.strictEqual(uploads(), 0);
    });
    await t("missing name, category or display name: a sentence, nothing uploaded; a reserved display name shows the server's words", async () => {
      await page.check("#m3shOwns"); await page.click("#m3shGo"); await msg(/Give your model a name/); await page.fill("#m3shName", "Little base"); await page.click("#m3shGo"); await msg(/Choose a category/);
      await page.selectOption("#m3shCat", "toys"); await page.click("#m3shGo"); await msg(/display name of 2 to 30/); await page.fill("#m3shWho", "Syok fan"); await page.click("#m3shGo"); await msg(/That name is reserved/); assert.strictEqual(uploads(), 0); assert.strictEqual(W.shareBody, null);
    });
    await t("the server refuses: the uploaded copy is deleted again and its message is shown", async () => {
      await page.fill("#m3shWho", "Maker One"); W.share = [429, { ok: false, error: "too_many", message: "You can share 5 models a day. Try tomorrow. <img src=x>" }]; await page.click("#m3shGo"); await msg(/5 models a day/);
      assert.ok(/<img src=x>/.test(await page.textContent("#m3shMsg"))); assert.strictEqual(await page.$("#m3shMsg img"), null);
      assert.strictEqual(uploads(), 1); assert.strictEqual(shared().length, 0); assert.strictEqual(W.meBody.name, "Maker One"); assert.ok(!(await page.isDisabled("#m3shGo")) && !(await page.isDisabled("#m3shX")));
    });
    await t("need_name: the display name field appears", async () => {
      W.share = [400, { ok: false, error: "need_name", message: "Choose a display name first." }]; await page.click("#m3shGo"); await msg(/Choose a display name first/); assert.ok(await page.isVisible("#m3shWho")); assert.strictEqual(shared().length, 0);
    });
    await t("no answer and no card: the copy is deleted; no answer but the card is there: it counts as sent and the copy stays", async () => {
      await page.fill("#m3shWho", "Maker One"); W.share = "drop"; W.mine = []; await page.click("#m3shGo"); await msg(/No answer/); assert.strictEqual(shared().length, 0);
      W.share = "drop"; W.listDown = true; await page.click("#m3shGo"); await msg(/not known whether your model was sent/); assert.strictEqual(shared().length, 1, "kept: the card may exist"); W.listDown = false; W.files = [];
      W.share = "made-then-drop"; await page.click("#m3shGo"); await page.waitForSelector("#m3shDone"); assert.strictEqual(shared().length, 1); W.files = []; W.mine = [];
    });
    await t("the server's own words are shown; new terms are shown again, unticked, and the upload is deleted", async () => {
      await newProject(); W.words = { owns: "Server words: mine.", licence: "Server words: licence.", safety: "Server words: copy.", remove: "Server words: remove <b>x</b>." }; await page.evaluate(() => window.SyokMesh3DShare.refresh()); await show(); await page.waitForSelector("#m3shGo");
      const all = await text(); for (const w of Object.values(W.words)) assert.ok(all.includes(w), w);
      reset(); await fill("Base plate"); W.version = 2; W.share = [409, { ok: false, error: "consent", message: "The sharing terms changed. Read them and share again." }]; await page.click("#m3shGo"); await msg(/terms changed/);
      assert.strictEqual(shared().length, 0); assert.ok(await page.isDisabled("#m3shGo") && !(await page.isChecked("#m3shOwns"))); assert.strictEqual(await page.inputValue("#m3shName"), "Base plate");
      reset(); await fill("Base plate"); await page.click("#m3shGo"); await page.waitForSelector("#m3shDone"); assert.strictEqual(W.shareBody.consent.version, 2); W.files = []; W.words = null; W.version = 1; await page.evaluate(() => window.SyokMesh3DShare.refresh());
    });
    await t("sent: a cleaned copy in the person's own storage, then the card with engine and consent; a double press sends once", async () => {
      await newProject(); await show(); await page.waitForSelector("#m3shGo"); assert.ok(!(await page.isVisible("#m3shWho")), "asked only the first time");
      reset(); await fill("Base plate"); await page.fill("#m3shAbout", "A flat base"); await page.evaluate(() => { const b = document.getElementById("m3shGo"); b.click(); b.click(); }); await page.waitForSelector("#m3shDone");
      assert.strictEqual(uploads(), 1); assert.strictEqual(W.calls.filter((c) => /share$/.test(c)).length, 1);
      assert.deepStrictEqual(W.shareBody, { fileId: shared()[0].id, name: "Base plate", about: "A flat base", category: "toys", engine: "modeled", consent: { version: 1, owns: true, licence: true, safety: false } });
      assert.ok(/^Base plate__[0-9a-f]{32}\.glb$/.test(shared()[0].name) && shared()[0].name.includes(sha(W.putBytes).slice(0, 32)));
      const r = read(W.putBytes); assert.strictEqual(r.json.asset.generator, "Syok 3D Studio"); assert.ok(!has(W.putBytes, "base plate") && !has(W.putBytes, "syok3d")); assert.ok(r.json.meshes.length === 1);
    });
    await t("the cleaned file looks the same: a textured, turned JPEG and WebP decode to the same pixels, and three.js draws the same picture", async () => {
      const r = await page.evaluate(async () => {
        const t = await window.SyokMesh3D.api().three(), Sh = window.SyokMesh3DShare, out = {};
        const c = document.createElement("canvas"); c.width = 40; c.height = 20; const x = c.getContext("2d"); x.fillStyle = "#e22"; x.fillRect(0, 0, 20, 20); x.fillStyle = "#22e"; x.fillRect(20, 0, 20, 20);
        const exif = (v) => [0x4d, 0x4d, 0, 42, 0, 0, 0, 8, 0, 1, 1, 0x12, 0, 3, 0, 0, 0, 1, 0, v, 0, 0, 0, 0, 0, 0, 83, 69, 67];
        const pixels = async (bytes) => { const b = await createImageBitmap(new Blob([bytes])); const d = document.createElement("canvas"); d.width = b.width; d.height = b.height; d.getContext("2d").drawImage(b, 0, 0); return [b.width, b.height, Array.from(d.getContext("2d").getImageData(0, 0, b.width, b.height).data).join()]; };
        const j = new Uint8Array(await (await new Promise((ok) => c.toBlob(ok, "image/jpeg"))).arrayBuffer()), e = exif(6), seg = [0xff, 0xe1, 0, e.length + 8, 69, 120, 105, 102, 0, 0, ...e];
        const turned = Uint8Array.from([...j.slice(0, 2), ...seg, ...j.slice(2)]);
        { // a model whose picture is stored turned: redrawn upright, then cleaned
          const C0 = window.SyokMesh3DCore, a0 = window.SyokMesh3D.api(), g0 = C0.boxGeom(10, 10, 10), p0 = C0.newPart("p", g0.pos, g0.idx, [1, 1, 1]); p0.uv = new Float32Array(p0.pos.length / 3 * 2);
          let bin = ""; for (const v of turned) bin += String.fromCharCode(v); p0.map = "data:image/jpeg;base64," + btoa(bin);
          const made = new Uint8Array(await a0.toGlb({ parts: [p0] })), image = (g) => { const d = new DataView(g.buffer, g.byteOffset), n = d.getUint32(12, true), J = JSON.parse(new TextDecoder().decode(g.subarray(20, 20 + n))), v = J.bufferViews[J.images[0].bufferView]; return g.slice(28 + n + (v.byteOffset || 0), 28 + n + (v.byteOffset || 0) + v.byteLength); };
          const was = Sh.turnOf(image(made)), fixed = image(Sh.clean(await Sh.upright(made))), A0 = await pixels(image(made)), B0 = await pixels(fixed), pa = A0[2].split(",").map(Number), pb = B0[2].split(",").map(Number);
          out.jpeg = [was, Sh.turnOf(fixed), B0[0], B0[1], pa.length === pb.length && pa.reduce((n, v, i) => n + Math.abs(v - pb[i]), 0) / pa.length < 4];
        }
        for (const type of ["image/png", "image/webp"]) { const p = new Uint8Array(await (await new Promise((ok) => c.toBlob(ok, type))).arrayBuffer()); out[type] = (await pixels(p)).join() === (await pixels(Sh.cleanImage(p).bytes)).join(); }
        // a whole model through the Studio's own exporter, with a picture on it
        const C = window.SyokMesh3DCore, a3 = window.SyokMesh3D.api(), g = C.boxGeom(40, 40, 40), part = C.newPart("secret face", g.pos, g.idx, [1, 1, 1]); part.uv = new Float32Array(part.pos.length / 3 * 2).map((_, i) => (i % 2 ? Math.floor(i / 4) % 2 : Math.floor(i / 2) % 2)); part.map = c.toDataURL("image/jpeg");
        const full = new Uint8Array(await a3.toGlb({ parts: [part] })), small = Sh.clean(full);
        const draw = async (bytes) => { const gltf = await new Promise((ok, no) => new t.GLTFLoader().parse(bytes.slice().buffer, "", ok, no)); const R = new t.WebGLRenderer({ preserveDrawingBuffer: true }); R.setSize(128, 128); const sc = new t.Scene(); sc.add(gltf.scene, new t.AmbientLight(0xffffff, 2)); const cam = new t.PerspectiveCamera(30, 1, 0.001, 10); cam.position.set(0.1, 0.1, 0.16); cam.lookAt(0, 0.02, 0); R.render(sc, cam); const u = R.domElement.toDataURL(); R.dispose(); R.forceContextLoss(); let maps = 0; gltf.scene.traverse((o) => { if (o.isMesh && o.material.map) maps++; }); return [u, maps]; };
        const A = await draw(full), B = await draw(small); out.model = [A[0] === B[0], A[1], B[1]]; return out;
      });
      assert.deepStrictEqual(r.jpeg, [6, 1, 20, 40, true]); assert.ok(r["image/png"] && r["image/webp"]); assert.ok(r.model[0] && r.model[1] === 1 && r.model[2] === 1, JSON.stringify(r.model));
      return "with a picture on it";
    });
    await t("a forbidden engine: explained, with what to do instead; nothing exported or uploaded", async () => {
      for (const name of ["tencent-hunyuan.glb", "hunyuan3d-multiview.glb"]) { reset(); await openAs(name); await show(); await page.waitForSelector("#m3shErr"); assert.ok(/Hunyuan 3D models cannot be shared/.test(await text()) && /What you can do/.test(await text())); assert.strictEqual(await page.$("#m3shGo"), null); assert.strictEqual(await page.$("#m3shChange"), null); assert.strictEqual(uploads(), 0); }
    });
    await t("Tripo: the plan is asked; the free plan is refused, a paid one may be shared", async () => {
      await openAs("tripo.glb"); assert.strictEqual(await src(), "unknown"); await show(); await page.waitForSelector("#m3shFree"); await page.click("#m3shFree"); await page.waitForSelector("#m3shErr"); assert.ok(/free plan/.test(await text())); assert.strictEqual(await src(), "tripo-free");
      await page.click("#m3shChange"); await page.waitForSelector("#m3shAsk"); await page.click('[data-from="tripo"]'); await page.click("#m3shPaid"); await page.waitForSelector("#m3shGo"); assert.strictEqual(await src(), "tripo-paid");
    });
    await t("unknown source: asked once, with plain choices; 'I do not know' blocks; the answer is kept through edits and Undo", async () => {
      reset(); await openAs("team.glb"); await page.evaluate(() => { const a = window.SyokMesh3D.api(), b = a.S.hist.base; a.S.source = null; a.S.fileName = "other.glb"; a.S.hist = window.SyokMesh3DCore.makeHistory({ parts: b.parts.slice() }); });
      await show(); await page.waitForSelector("#m3shAsk"); assert.ok(/Where does this model come from\?/.test(await text())); assert.strictEqual(uploads(), 0);
      await page.click('[data-from="unknown"]'); await page.waitForSelector("#m3shErr"); assert.strictEqual(await page.$("#m3shGo"), null);
      await page.click("#m3shChange"); await page.click('[data-from="own-file"]'); await page.waitForSelector("#m3shGo");
      await page.evaluate(() => { const a = window.SyokMesh3D.api(); a.S.hist.apply([{ op: "scale", factor: 2 }]); }); assert.strictEqual(await src(), "own-file"); await page.evaluate(() => { window.SyokMesh3D.api().S.hist.undo(); }); assert.strictEqual(await src(), "own-file");
      await show(); await page.waitForSelector("#m3shGo"); assert.strictEqual(await page.$("#m3shAsk"), null);
    });
    await t("kept with the saved project, in the browser and in the cloud copy; an older save without it is unknown", async () => {
      await page.evaluate(() => window.SyokMesh3DShare.close()); await openAs("syok-3d.glb"); assert.strictEqual(await src(), "syok");
      const r = await page.evaluate(async () => {
        const Sv = window.SyokMesh3DSave, Sh = window.SyokMesh3DShare, a = window.SyokMesh3D.api(), O = { id: "b".repeat(24), name: "Cat", maker: { name: "Maker", id: "x" } };
        a.S.origin = O; a.S.name = "Remixed cat"; await Sv.saveNow(); const id = Sv.currentId(), rec = await Sv.read(id), seen = (x) => [Sh.source(a.S), a.S.origin && a.S.origin.id, x];
        window.SyokMesh3DPro._act("new"); const fresh = seen();
        await Sv.restore(Object.assign({}, rec)); const local = seen();
        window.SyokMesh3DPro._act("new"); const cloudOnly = { id, name: rec.name, savedAt: rec.savedAt, url: URL.createObjectURL(new Blob([rec.glb])) }; await Sv.restore(cloudOnly); const cloud = seen();
        window.SyokMesh3DPro._act("new"); const old = Object.assign({}, rec, { glb: await a.toGlb(a.S.hist.model) }); delete old.source; delete old.origin; await Sv.restore(old); const older = seen();
        return { rec: [rec.source, rec.origin && rec.origin.maker], fresh, local, cloud, older };
      });
      const O = "b".repeat(24); assert.deepStrictEqual(r.rec, ["syok", "Maker"]); assert.deepStrictEqual(r.fresh.slice(0, 2), ["modeled", null]); assert.deepStrictEqual(r.local.slice(0, 2), ["syok", O]); assert.deepStrictEqual(r.cloud.slice(0, 2), ["syok", O]); assert.deepStrictEqual(r.older.slice(0, 2), ["unknown", null]);
    });
    await t("a note inside an opened file is honoured", async () => {
      await page.evaluate(async () => { const a = window.SyokMesh3D.api(), Sh = window.SyokMesh3DShare, glb = Sh.stamp(await a.toGlb(a.S.hist.model), { engine: "hunyuan" }); await a.openFile(new File([glb], "download.glb"), { open: false }); });
      reset(); await show(); await page.waitForSelector("#m3shErr"); assert.ok(/Hunyuan/.test(await text())); assert.strictEqual(uploads(), 0);
    });
    const O = "d".repeat(24);
    /** What the gallery does: opens the file, then says which model it is. */
    const fromGallery = async () => { await openAs("gallery-model.glb"); await page.evaluate((id) => { window.SyokMesh3D.api().S.origin = { id, name: "Fox", maker: "Bo" }; }, O); };
    const sendNow = async () => { reset(); await show(); await page.waitForSelector("#m3shGo"); await fill("My fox " + Math.random().toString(36).slice(2, 6)); await page.click("#m3shGo"); await page.waitForSelector("#m3shDone"); return W.shareBody; };
    const origin = () => page.evaluate(() => { const o = window.SyokMesh3D.api().S.origin; return o ? o.id : null; });
    await t("gallery model: share names it as the parent", async () => { await page.evaluate(() => window.SyokMesh3DShare.close()); await fromGallery(); await show(); await page.waitForSelector("#m3shFromModel"); assert.ok(/Remixed from “Fox” by Bo/.test(await text())); assert.strictEqual((await sendNow()).parent, O); });
    await t("gallery model, then another file or a New project: share sends no parent", async () => {
      await fromGallery(); await page.waitForTimeout(700); await openAs("chair.glb"); assert.strictEqual(await origin(), null); const a = await sendNow(); assert.ok(!("parent" in a), a.parent);
      await fromGallery(); await page.waitForTimeout(700); await newProject(); const b = await sendNow(); assert.ok(!("parent" in b), b.parent); assert.strictEqual(await origin(), null);
    });
    /** A run of our own engine (a stand-in: the job is made by the panel's own buttons, the finished model opens as usual). */
    const engineRun = async (prepare, meanwhile) => {
      await page.evaluate(() => { window.SyokMesh3DShare.close(); const a = window.SyokMesh3D.api(); a.S.photos = {}; a.S.view = "photos"; window.SyokMesh3DEngine._st.opt.change = ""; window.SyokMesh3DPro._go("generate"); });
      await prepare(); await page.click("#m3enMake"); await page.waitForSelector("#m3enGo"); W.hold = true; await page.click("#m3enGo"); await page.waitForFunction(() => /Making/.test(document.getElementById("m3enMsg").textContent));
      if (meanwhile) await meanwhile(); await page.evaluate(() => { const a = window.SyokMesh3D.api(); a.S.view = "photos"; a.renderSide(); }); W.hold = false;
      await page.waitForFunction(() => window.SyokMesh3D.api().S.name === "Syok 3D model", null, { timeout: 30000 });
    };
    const snap = async () => { await page.click("#m3enSnap"); await page.waitForFunction(() => /now the picture/.test(document.getElementById("m3enMsg").textContent)); };
    await t("gallery model, then an engine Remix: share sends the parent and the engine 'syok', also when something else was on screen when it finished", async () => {
      await fromGallery(); W.engineModel = Buffer.from(await page.evaluate(async () => { const a = window.SyokMesh3D.api(); return Array.from(new Uint8Array(await a.toGlb(a.S.hist.model))); }));
      await engineRun(async () => { await snap(); await page.fill("#m3enChange", "make it a blue fox"); }, () => openAs("chair.glb"));
      assert.strictEqual(await origin(), O); const b = await sendNow(); assert.strictEqual(b.parent, O); assert.strictEqual(b.engine, "syok");
    });
    // ---------------------------------------------------------------- automatic username, and repairing a returned work
    await t("no username yet: Syok gives one, shown as 'Shared as'; Change keeps the line about the person", async () => {
      W.auto = true; W.me = null; await openAs("chair.glb"); await show(); await page.waitForSelector("#m3shAs"); assert.strictEqual(await page.textContent("#m3shAs"), "Shared as QuietHarbour482 Change"); assert.ok(!(await page.isVisible("#m3shWho")));
      reset(); await fill("My chair"); await page.click("#m3shRename"); assert.ok(!(await page.isVisible("#m3shAs"))); assert.strictEqual(await page.inputValue("#m3shWho"), "QuietHarbour482"); await page.fill("#m3shWho", "Boat Bo"); await page.click("#m3shGo"); await page.waitForSelector("#m3shDone");
      assert.deepStrictEqual(W.meBody, { name: "Boat Bo", about: "I make boats" }); assert.ok(!("replaces" in W.shareBody)); W.auto = false;
    });
    const OLD = "e".repeat(24), OLDSHA = "9".repeat(64), oldFile = { id: "fold", folder: "3D Studio shared", name: "Old fox__" + OLDSHA.slice(0, 32) + ".glb", size: 1, createdAt: 1 };
    const repair = async (state) => { await page.evaluate(() => window.SyokMesh3DShare.close()); W.mine = [{ id: OLD, name: "Old fox", about: "A sly one", category: "animals", state, sha256: OLDSHA, fix: "Repair it." }]; W.files = W.files.filter((f) => f.id !== "fold").concat(oldFile); await openAs("gallery-model.glb"); await page.evaluate((id) => window.SyokMesh3DShare.repairing(window.SyokMesh3D.api().S, { id, engine: "trellis" }), OLD); };
    await t("a repaired work: name, line and category are filled in, it replaces the old one, and the old copy leaves the person's storage", async () => {
      await repair("returned"); assert.strictEqual(await src(), "trellis"); await engineRun(async () => { await snap(); await page.fill("#m3enChange", "Repair it."); }, () => openAs("chair.glb"));
      reset(); await show(); await page.waitForSelector("#m3shOld"); assert.ok(/takes the place of “Old fox”/.test(await text()));
      assert.deepStrictEqual(await page.evaluate(() => ["m3shName", "m3shAbout", "m3shCat"].map((i) => document.getElementById(i).value)), ["Old fox", "A sly one", "animals"]);
      if (process.env.SHOTS) await page.screenshot({ path: path.join(process.env.SHOTS, "share-repair.png") });
      await page.check("#m3shOwns"); await page.check("#m3shLicence"); await page.click("#m3shGo"); await page.waitForSelector("#m3shDone");
      assert.strictEqual(W.shareBody.replaces, OLD); assert.strictEqual(W.shareBody.engine, "syok"); assert.ok(!W.files.some((f) => f.id === "fold")); assert.strictEqual(shared().filter((f) => f.name.startsWith("Old fox__" + sha(W.putBytes).slice(0, 32))).length, 1);
      reset(); await show(); await page.waitForSelector("#m3shGo"); assert.strictEqual(await page.$("#m3shOld"), null, "sent once, then an ordinary share again");
    });
    await t("this week's theme: a free choice, ticked only after Join the theme, one entry at a time, and never in the way of sharing", async () => {
      const BAD = "Sea <img src=x onerror=window.__bad=1> life", go = async () => { await page.check("#m3shOwns"); await page.check("#m3shLicence"); await page.click("#m3shGo"); await page.waitForSelector("#m3shDone"); }, again = async () => { reset(); await show(); await page.waitForSelector("#m3shGo"); };
      W.mine = []; W.theme = { title: BAD }; await openAs("chair.glb"); await again(); assert.strictEqual(await page.isChecked("#m3shTheme"), false); assert.ok((await text()).includes("Enter this week's theme “" + BAD + "” (optional)")); assert.strictEqual(await page.evaluate(() => window.__bad), undefined);
      await fill("Fish"); await go(); assert.ok(!("theme" in W.shareBody)); assert.strictEqual(await page.$("#m3shEntered"), null);
      await page.evaluate(() => window.SyokMesh3DShare.joining()); await again(); assert.strictEqual(await page.isChecked("#m3shTheme"), true); if (process.env.SHOTS) await page.screenshot({ path: path.join(process.env.SHOTS, "share-theme.png") });
      await fill("Fish"); await go(); assert.strictEqual(W.shareBody.theme, true); assert.ok(/It is entered in this week's theme/.test(await page.textContent("#m3shEntered")));
      await again(); assert.strictEqual(await page.isChecked("#m3shTheme"), false, "joined counts for one share"); await page.check("#m3shTheme"); W.themeNo = "This theme takes no more entries."; await fill("Fish"); await go(); assert.ok(/It was shared, but it is not in the theme\. This theme takes no more/.test(await page.textContent("#m3shEntered"))); W.themeNo = null;
      W.theme = { title: "Sea life", entry: { id: OLD, name: "Old fox" } }; await page.evaluate(() => window.SyokMesh3DShare.joining()); await again(); assert.strictEqual(await page.isChecked("#m3shTheme"), false, "an entry is never swapped without a tick"); assert.ok(/instead of “Old fox”/.test(await text()));
      for (const T of [{ title: "Sea life", closed: true }, "down", null]) { W.theme = T; await again(); assert.strictEqual(await page.$("#m3shTheme"), null); }
      W.theme = { title: "Sea life", entry: { id: OLD, name: "Old fox" } }; await repair("returned"); reset(); await show(); await page.waitForSelector("#m3shKeeps"); assert.strictEqual(await page.$("#m3shTheme"), null); W.theme = null; W.mine = []; W.files = W.files.filter((f) => f.id !== "fold");
    });
    await t("a repair shared with the very same file keeps the copy in storage; a work that is no longer sent back is not replaced", async () => {
      await repair("returned"); W.sameFile = OLDSHA; reset(); await show(); await page.waitForSelector("#m3shOld"); await page.check("#m3shOwns"); await page.check("#m3shLicence"); await page.click("#m3shGo"); await page.waitForSelector("#m3shDone"); assert.ok(W.files.some((f) => f.id === "fold")); W.sameFile = null;
      await repair("approved"); reset(); await show(); await page.waitForSelector("#m3shGo"); assert.strictEqual(await page.$("#m3shOld"), null); await fill("New fox"); await page.click("#m3shGo"); await page.waitForSelector("#m3shDone"); assert.ok(!("replaces" in W.shareBody)); assert.ok(W.files.some((f) => f.id === "fold"));
      W.mine = []; W.files = W.files.filter((f) => f.id !== "fold");
    });
    await t("another file opened after Fix it for me is an ordinary share", async () => {
      await repair("returned"); await openAs("chair.glb"); reset(); await show(); await page.waitForSelector("#m3shGo"); assert.strictEqual(await page.$("#m3shOld"), null); W.mine = []; W.files = W.files.filter((f) => f.id !== "fold");
    });
    await t("My shared models: only a work that can be repaired has Fix it for me", async () => {
      const keep = W.mine; W.mine = [{ id: OLD, name: "Old fox", state: "returned", sha256: OLDSHA, fix: "Repair it." }, { id: "f".repeat(24), name: "Logo", state: "blocked", sha256: "8".repeat(64) }];
      await page.evaluate(() => { window.SyokMesh3DShare.close(); window.__fixed = []; window.__fix = window.SyokMesh3DGallery.fix; window.SyokMesh3DGallery.fix = (i) => window.__fixed.push(i); window.SyokMesh3DShare.mine(); });
      await page.waitForSelector("#m3Sh .it"); assert.strictEqual(await page.locator('#m3Sh .it button:has-text("Fix it for me")').count(), 1); await page.click('#m3Sh .it button:has-text("Fix it for me")');
      assert.deepStrictEqual(await page.evaluate(() => { window.SyokMesh3DGallery.fix = window.__fix; return window.__fixed; }), [OLD]); assert.strictEqual(await page.$("#m3Sh .it"), null); W.mine = keep;
    });
    await t("a model that may not be shared does not become shareable by a Remix", async () => {
      for (const [file, engine, ask] of [["tencent-hunyuan.glb", "hunyuan", ""], ["tripo.glb", "unknown", "tripo"]]) {
        await openAs(file); await engineRun(async () => { await snap(); await page.fill("#m3enChange", "make it blue"); });
        assert.deepStrictEqual(await page.evaluate(() => { const i = window.SyokMesh3DShare.info(window.SyokMesh3D.api().S); return [i.engine, i.ask]; }), [engine, ask]);
      }
    });
    await t("an engine run from the person's own photo, with no change asked, carries no parent", async () => {
      await fromGallery(); await engineRun(() => page.evaluate(() => { const a = window.SyokMesh3D.api(), c = document.createElement("canvas"); c.width = c.height = 64; c.getContext("2d").fillRect(8, 8, 40, 40); a.S.photos = { front: { canvas: c, url: c.toDataURL(), cut: true } }; a.renderSide(); }));
      assert.strictEqual(await origin(), null); assert.ok(!("parent" in (await sendNow())));
    });
    // A million tiny triangles and one far point: the count is what is measured, and large ones on top of each other take many minutes to draw without a GPU.
    await t("too big: explained with the Reduce triangles tool; nothing uploaded", async () => {
      await page.evaluate(() => { const a = window.SyokMesh3D.api(), C = window.SyokMesh3DCore, n = 1000001, pos = new Float32Array([0, 0, 0, 0.01, 0, 0, 0, 0.01, 0, 40, 40, 40]), idx = new Uint32Array(n * 3); for (let i = 0; i < n; i++) { idx[i * 3 + 1] = 1; idx[i * 3 + 2] = 2; } idx[n * 3 - 1] = 3; window.SyokMesh3DPro._act("new"); a.S.hist = C.makeHistory({ parts: [C.newPart("big", pos, idx)] }); a.S.fileName = "project.glb"; });
      reset(); await show(); await page.waitForSelector("#m3shErr", { timeout: 90000 }); assert.ok(/too big to share/.test(await text()) && /1,000,001 triangles/.test(await text())); assert.strictEqual(await page.$("#m3shGo"), null); assert.strictEqual(uploads(), 0);
      await page.click("#m3shReduce"); assert.strictEqual(await page.$("#m3Sh"), null); await page.waitForSelector("#m3rDlg", { timeout: 60000 }); assert.ok(/Part .big. has 1,000,001 triangles/.test(await page.textContent("#m3rDlg")), "the reduce tool opens on the heavy part"); await page.keyboard.press("Escape"); await page.waitForSelector("#m3rDlg", { state: "detached" });
      await page.evaluate(() => { window.SyokMesh3DPro._act("new"); }); await page.keyboard.press("Escape");
    });
    await t("My shared models: states in plain words, the reason, and nothing from the server is read as code", async () => {
      W.files = [{ id: "f1", folder: "3D Studio shared", name: "Dragon__" + "1".repeat(32) + ".glb" }, { id: "f2", folder: "3D Studio", name: "Dragon__" + "1".repeat(32) + ".glb" }, { id: "f3", folder: "3D Studio shared", name: "Twin__" + "2".repeat(32) + " (1).glb" }];
      W.mine = [["1", "pending", "<img src=x onerror=alert(1)>", "1"], ["2", "approved", "Twin A", "2"], ["3", "returned", "Twin B", "2"], ["4", "hidden", "Hid", "4"], ["5", "missing", "Gone", "5"]].map(([i, state, name, h]) => ({ id: i.repeat(24), name, state, sha256: h.repeat(64), stars: 2, remixes: 1, reason: state === "returned" ? "The back is open." : "" }));
      reset(); await page.evaluate(() => window.SyokMesh3DShare.mine()); await page.waitForSelector(".m3sh .it");
      const all = await text(); for (const w of ["Waiting for review", "In the gallery · 2 stars · 1 remix", "Needs a change", "Reason: The back is open.", "Hidden", "File missing"]) assert.ok(all.includes(w), w); assert.strictEqual(await page.$("#m3Sh .b img"), null);
    });
    const mineFiles = () => W.files.map((f) => f.id).filter((id) => ["f1", "f2", "f3"].includes(id)); // the Studio's own autosave may add its cloud copy meanwhile
    await t("Remove: a press and a confirm; Keep does nothing; then the card and the shared copy go, other files stay", async () => {
      const row = (i) => `.it[data-id="${i.repeat(24)}"] `; await page.click(row("1") + "button"); await page.click(row("1") + "button:has-text('Keep')"); assert.ok(!W.calls.some((c) => /^DELETE/.test(c)));
      await page.click(row("1") + "button:has-text('Remove')"); await page.click(row("1") + "[data-yes]"); await page.waitForSelector("#m3shNote"); assert.ok(/was removed/.test(await page.textContent("#m3shNote")));
      assert.deepStrictEqual(mineFiles(), ["f2", "f3"]); assert.strictEqual(W.mine.length, 4);
      await page.click(row("2") + "button"); await page.click(row("2") + "[data-yes]"); await page.waitForFunction(() => /Twin A/.test((document.getElementById("m3shNote") || {}).textContent || "")); assert.deepStrictEqual(mineFiles(), ["f2", "f3"], "another card still uses the same file");
      await page.click(row("3") + "button"); await page.click(row("3") + "[data-yes]"); await page.waitForFunction(() => /Twin B/.test((document.getElementById("m3shNote") || {}).textContent || "")); assert.deepStrictEqual(mineFiles(), ["f2"]);
    });
    await t("Remove refused: the server's words, the file stays", async () => {
      W.delRefuse = true; W.files.push({ id: "f9", folder: "3D Studio shared", name: "Hid__" + "4".repeat(32) + ".glb" }); const row = `.it[data-id="${"4".repeat(24)}"] `; await page.click(row + "button"); await page.click(row + "[data-yes]"); await page.waitForFunction(() => /Not removed: Not yours/.test((document.getElementById("m3shNote") || {}).textContent || "")); assert.ok(W.files.some((f) => f.id === "f9")); W.delRefuse = false;
    });
    await t("keyboard: Escape closes and focus stays inside while open", async () => {
      await newProject(); await show(); await page.waitForSelector("#m3shGo"); for (let i = 0; i < 25; i++) { await page.keyboard.press("Tab"); assert.ok(await page.evaluate(() => document.getElementById("m3Sh").contains(document.activeElement)), "focus left the window"); }
      await page.keyboard.press("Escape"); assert.strictEqual(await page.$("#m3Sh"), null);
    });

    const shots = process.env.SHOTS;
    for (const [w, h] of [[1280, 800], [390, 780]]) {
      await t(`the standalone layout at ${w}px: button on the view, form and list fit, text at most 13.5px`, async () => {
        W.open = true; W.me = null; W.mine = [["1", "approved", "Little red dragon with a very long name that has to wrap"], ["2", "returned", "Wooden chair"]].map(([i, state, name]) => ({ id: i.repeat(24), name, state, sha256: i.repeat(64), stars: 3, remixes: 1, reason: state === "returned" ? "The legs do not touch the seat. Join them and share it again." : "" }));
        await page.context().close(); page = await newPage(w, h, "/studio"); await newProject(); await page.waitForSelector("#m3ShareGallery");
        const shot = async (n) => { if (shots) await page.screenshot({ path: path.join(shots, `share-${n}-${w}.png`) }); };
        const fits = async () => { const r = await page.evaluate(() => { const b = document.querySelector("#m3Sh .w"); if (!b) { const r = document.getElementById("m3ShareGallery").getBoundingClientRect(); return { over: r.right > innerWidth || r.left < 0 || r.bottom > innerHeight || r.width < 40, big: 0 }; } const r = b.getBoundingClientRect(); return { over: r.right > innerWidth || r.left < 0 || b.scrollWidth > b.clientWidth + 1, big: Math.max(...[...b.querySelectorAll("*")].map((e) => parseFloat(getComputedStyle(e).fontSize))) }; }); assert.ok(!r.over && r.big <= 13.5, JSON.stringify(r)); };
        await page.waitForTimeout(800); await fits(); await shot("button");
        await page.click("#m3ShareGallery"); await page.waitForSelector("#m3Sh img"); await fits(); await shot("form");
        await page.evaluate(() => { const b = document.querySelector("#m3Sh .w"); b.scrollTop = b.scrollHeight; }); await shot("form-end");
        await page.click("#m3shMine"); await page.waitForSelector(".m3sh .it"); await fits(); await shot("mine");
        await openAs("team.glb"); await page.evaluate(() => { const a = window.SyokMesh3D.api(); a.S.shared = { id: "x", version: 1 }; a.S.hist = window.SyokMesh3DCore.makeHistory({ parts: a.S.hist.base.parts.slice() }); }); await show(); await page.waitForSelector("#m3shAsk"); await fits(); await shot("source");
      });
    }
    await t("no page error over the whole session", () => assert.deepStrictEqual(errors, []));
  } finally { await br.close(); server.close(); }
  done();
})().catch((e) => { console.error(e); process.exit(1); });
