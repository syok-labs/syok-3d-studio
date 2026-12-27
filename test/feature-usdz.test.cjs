// 🧊 3D Studio "USDZ (Apple AR Quick Look)" (app/mesh3d-usdz.js).
// Part 1 (plain Node, synthetic shapes only): an INDEPENDENT reader written in this file (own unzip + CRC, own USD ASCII tokenizer and parser — not the
//   module's verify) checks the 64-byte alignment of every file, the first-file rule, the stage structure (metadata, defaultPrim, Mesh / Material / Shader prims,
//   connections), the round trip of points and indices against the studio parts, colour / opacity / metallic / roughness values, texture bytes kept byte for byte,
//   and the axis / unit mapping on an asymmetric L shape with distinct extents (so swapped axes or wrong units are caught); then hostile input.
// Part 2 (Chromium, the real Pro screen): Export menu → dialog → numbers and VERIFY list → download only on click → the downloaded bytes parsed again;
//   the scene is unchanged; text sizes; no network; no page errors.
// Run: node test/feature-usdz.test.cjs   (M3_ROOT=<folder holding app/> tests another copy; M3_ALL=1 lists every failure; REQUIRE_BROWSER=1 makes a missing browser a failure)
const assert = require("assert"), fs = require("fs"), path = require("path"), http = require("http"), zlib = require("zlib");
const root = process.env.M3_ROOT ? path.resolve(process.env.M3_ROOT) : path.join(__dirname, "..");
const APP = path.join(root, "app");
const C = require(path.join(APP, "mesh3d-core.js")); globalThis.SyokMesh3DCore = C;
const U = require(path.join(APP, "mesh3d-usdz.js"));
let n = 0; const failed = [];
const t = async (name, fn) => { try { await fn(); n++; console.log(" ✓", name); } catch (e) { console.error(" ✗", name); if (!process.env.M3_ALL) throw e; console.error("   ", e && e.message ? e.message : e); failed.push(name); } };
const near = (a, b, tol, msg) => assert.ok(Math.abs(a - b) <= tol, `${msg || ""} expected ${b} ±${tol}, got ${a}`);

// ---------------------------------------------------------------- independent reader 1: the zip (own CRC, own offsets; also reads the LOCAL headers to find where data really starts)
const CRCT = (() => { const tb = new Uint32Array(256); for (let i = 0; i < 256; i++) { let c = i; for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1; tb[i] = c >>> 0; } return tb; })();
const crcOf = (b) => { let c = 0xffffffff; for (const x of b) c = CRCT[(c ^ x) & 255] ^ (c >>> 8); return (c ^ 0xffffffff) >>> 0; };
function unzip(bytes) {
  const b = Buffer.from(bytes), files = []; let eocd = -1; for (let i = b.length - 22; i >= 0; i--) if (b.readUInt32LE(i) === 0x06054b50) { eocd = i; break; }
  assert.ok(eocd >= 0, "zip end record"); const cnt = b.readUInt16LE(eocd + 10), cdOff = b.readUInt32LE(eocd + 16); assert.strictEqual(b.readUInt16LE(eocd + 8), cnt); let p = cdOff;
  // local records must follow each other without gaps, in the order of the central directory
  let expect = 0;
  for (let i = 0; i < cnt; i++) {
    assert.strictEqual(b.readUInt32LE(p), 0x02014b50, "central header"); const method = b.readUInt16LE(p + 10), flags = b.readUInt16LE(p + 8), crc = b.readUInt32LE(p + 16), csize = b.readUInt32LE(p + 20), usize = b.readUInt32LE(p + 24), nl = b.readUInt16LE(p + 28), el = b.readUInt16LE(p + 30), cl = b.readUInt16LE(p + 32), lo = b.readUInt32LE(p + 42), name = b.toString("latin1", p + 46, p + 46 + nl);
    assert.strictEqual(lo, expect, "no gap before " + name); assert.strictEqual(b.readUInt32LE(lo), 0x04034b50, "local header"); assert.strictEqual(b.readUInt16LE(lo + 8), 0, "local method is stored"); assert.strictEqual(b.readUInt16LE(lo + 6) & 8, 0, "no data descriptor");
    const lnl = b.readUInt16LE(lo + 26), lel = b.readUInt16LE(lo + 28), ds = lo + 30 + lnl + lel; assert.strictEqual(b.toString("latin1", lo + 30, lo + 30 + lnl), name, "local name equals central name");
    assert.strictEqual(method, 0, name + " stored"); assert.strictEqual(csize, usize); assert.strictEqual(flags & 1, 0, "not encrypted"); const data = b.subarray(ds, ds + csize); assert.strictEqual(crcOf(data), crc, name + " crc");
    files.push({ name, dataStart: ds, data, extra: b.subarray(lo + 30 + lnl, ds) }); expect = ds + csize; p += 46 + nl + el + cl;
  }
  assert.strictEqual(expect, cdOff, "the central directory follows the last file directly"); assert.strictEqual(p + 22, b.length, "nothing after the end record");
  return files;
}

// ---------------------------------------------------------------- independent reader 2: a small USD ASCII tokenizer + parser (the subset the exporter writes; it fails on anything else)
function tokenize(s) {
  const out = []; let i = 0; const L = s.length;
  while (i < L) {
    const c = s[i];
    if (/\s/.test(c)) { i++; continue; } if (c === "#") { while (i < L && s[i] !== "\n") i++; continue; }
    if (c === '"') { let j = i + 1, v = ""; while (j < L && s[j] !== '"') { if (s[j] === "\\") { j++; v += s[j] === "n" ? "\n" : s[j]; } else { assert.ok(s[j] !== "\n", "newline inside a string"); v += s[j]; } j++; } assert.ok(j < L, "unterminated string"); out.push({ t: "str", v }); i = j + 1; continue; }
    if (c === "@") { const j = s.indexOf("@", i + 1); assert.ok(j > 0, "unterminated asset path"); out.push({ t: "asset", v: s.slice(i + 1, j) }); i = j + 1; continue; }
    if (c === "<") { const j = s.indexOf(">", i + 1); assert.ok(j > 0, "unterminated path"); out.push({ t: "path", v: s.slice(i + 1, j) }); i = j + 1; continue; }
    if ("{}()[],=".includes(c)) { out.push({ t: c }); i++; continue; }
    const m = /^-?(?:\d+\.?\d*|\.\d+)(?:[eE][-+]?\d+)?/.exec(s.slice(i, i + 40)); if (m && /[-\d.]/.test(c)) { out.push({ t: "num", v: Number(m[0]) }); i += m[0].length; continue; }
    const w = /^[A-Za-z_][\w:.\[\]]*/.exec(s.slice(i, i + 200)); assert.ok(w, "unexpected character " + JSON.stringify(c) + " near " + JSON.stringify(s.slice(i, i + 30))); out.push({ t: "id", v: w[0] }); i += w[0].length;
  }
  return out;
}
function parseUsda(text) {
  assert.ok(/^#usda 1\.0\n/.test(text), "header"); const tk = tokenize(text); let p = 0;
  const peek = () => tk[p], next = () => tk[p++], expect = (ty, v) => { const x = next(); assert.ok(x && x.t === ty && (v === undefined || x.v === v), "expected " + ty + (v ? " " + v : "") + " got " + JSON.stringify(x)); return x; };
  function value() {
    const x = peek(); assert.ok(x, "value expected");
    if (x.t === "[") { next(); const a = []; while (peek().t !== "]") { a.push(value()); if (peek().t === ",") next(); else assert.strictEqual(peek().t, "]", "comma or ]"); } next(); return a; }
    if (x.t === "(") { next(); const a = []; while (peek().t !== ")") { a.push(value()); if (peek().t === ",") next(); else assert.strictEqual(peek().t, ")", "comma or )"); } next(); return { tuple: a }; }
    next(); assert.ok(["num", "str", "asset", "path", "id"].includes(x.t), "value token " + x.t); return x.t === "path" ? { path: x.v } : x.t === "asset" ? { asset: x.v } : x.v;
  }
  function meta() { const m = {}; if (peek() && peek().t === "(") { next(); while (peek().t !== ")") { const words = []; while (peek().t === "id" && tk[p + 1].t !== "=") words.push(next().v); const key = expect("id").v; expect("="); m[key] = value(); } next(); } return m; }
  function prim() {
    const spec = expect("id").v; assert.strictEqual(spec, "def"); const type = expect("id").v, name = expect("str").v, md = meta(); expect("{"); const node = { type, name, meta: md, attrs: {}, children: [] };
    while (peek().t !== "}") {
      if (peek().t === "id" && peek().v === "def") { node.children.push(prim()); continue; }
      let uniform = false; if (peek().v === "uniform") { next(); uniform = true; } const ty = expect("id").v;
      if (ty === "rel") { const nm = expect("id").v; expect("="); node.attrs[nm] = { rel: value() }; continue; }
      const nm = expect("id").v; let val = null, conn = null; const am = {};
      if (peek().t === "=") { next(); val = value(); } if (nm.endsWith(".connect")) { conn = val; }
      if (peek().t === "(") Object.assign(am, meta());
      node.attrs[nm] = { type: ty, uniform, value: val, meta: am };
    }
    expect("}"); return node;
  }
  const layer = meta(); const roots = []; while (p < tk.length) roots.push(prim()); return { layer, roots };
}
const find = (node, pathSeg) => pathSeg.reduce((n0, s) => { const c = n0.children.find((x) => x.name === s); assert.ok(c, "prim " + s + " exists"); return c; }, node);
const tup = (v) => v.tuple.map(Number);

// ---------------------------------------------------------------- synthetic models
const RED = [0.9, 0.1, 0.1], BLUE = [0.15, 0.25, 0.9];
const boxPart = (name, w, h, d, x, y, z, col) => { const g = C.boxGeom(w, h, d); for (let i = 0; i < g.pos.length; i += 3) { g.pos[i] += x; g.pos[i + 1] += y; g.pos[i + 2] += z; } return C.newPart(name, g.pos, g.idx, col); };
// an L shape with all-different extents: arm A is 60 (x) × 20 (y) × 10 (z), arm B is 20 (x) × 20 (y, up to 110 high) ... made from two boxes so every axis has its own number
const lShape = () => ({ parts: [boxPart("foot", 60, 20, 10, 30, 10, 5, RED), boxPart("post", 20, 90, 30, 10, 65, 15, BLUE)] }); // x 0..60, y 0..110, z 0..30
const mmBounds = (m) => { const lo = [Infinity, Infinity, Infinity], hi = [-Infinity, -Infinity, -Infinity]; for (const p of m.parts) for (let i = 0; i < p.pos.length; i += 3) for (let a = 0; a < 3; a++) { lo[a] = Math.min(lo[a], p.pos[i + a]); hi[a] = Math.max(hi[a], p.pos[i + a]); } return { lo, hi }; };
function crc32(buf) { let c, crc = ~0 >>> 0; for (let i = 0; i < buf.length; i++) { c = (crc ^ buf[i]) & 0xff; for (let k = 0; k < 8; k++) c = c & 1 ? (c >>> 1) ^ 0xedb88320 : c >>> 1; crc = (crc >>> 8) ^ c; } return ~crc >>> 0; }
function png(w, h, px) { const chunk = (type, data) => { const len = Buffer.alloc(4); len.writeUInt32BE(data.length); const td = Buffer.concat([Buffer.from(type), data]), crc = Buffer.alloc(4); crc.writeUInt32BE(crc32(td)); return Buffer.concat([len, td, crc]); }; const ihdr = Buffer.alloc(13); ihdr.writeUInt32BE(w, 0); ihdr.writeUInt32BE(h, 4); ihdr[8] = 8; ihdr[9] = 6; const raw = Buffer.alloc((w * 4 + 1) * h); for (let y = 0; y < h; y++) { raw[y * (w * 4 + 1)] = 0; Buffer.from(px.buffer, px.byteOffset + y * w * 4, w * 4).copy(raw, y * (w * 4 + 1) + 1); } return Buffer.concat([Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]), chunk("IHDR", ihdr), chunk("IDAT", zlib.deflateSync(raw)), chunk("IEND", Buffer.alloc(0))]); }
const testPng = (seed) => { const px = new Uint8ClampedArray(8 * 8 * 4); for (let i = 0; i < px.length; i++) px[i] = (i * 37 + seed * 11) & 255; return png(8, 8, px); };

// the full independent check of a written package against the studio model → returns the parsed stage
function readPackage(bytes, model) {
  const files = unzip(bytes); assert.ok(files.length >= 1); assert.ok(/\.usda$/.test(files[0].name), "first file is the .usda: " + files[0].name);
  for (const f of files) { assert.strictEqual(f.dataStart % 64, 0, f.name + " data starts at " + f.dataStart + " (not a multiple of 64)"); assert.ok(/^[\x20-\x7e]+$/.test(f.name)); }
  for (const f of files.slice(1)) assert.ok(/\.(png|jpg)$/.test(f.name), "textures are pictures: " + f.name);
  const text = files[0].data.toString("utf8"), st = parseUsda(text);
  assert.strictEqual(st.layer.upAxis, "Y"); assert.strictEqual(st.layer.metersPerUnit, 1); assert.strictEqual(st.layer.defaultPrim, "Root"); assert.strictEqual(st.roots.length, 1); assert.strictEqual(st.roots[0].name, "Root"); assert.strictEqual(st.roots[0].type, "Xform");
  const meshes = st.roots[0].children.filter((c) => c.type === "Mesh"), mats = find(st.roots[0], ["Materials"]).children;
  const real = model.parts.filter((p) => (p.idx ? p.idx.length : p.pos.length / 3) > 0); assert.strictEqual(meshes.length, real.length, "one Mesh per part"); assert.strictEqual(mats.length, real.length, "one Material per part");
  const names = new Set(); meshes.forEach((m, i) => {
    assert.ok(/^[A-Za-z_][A-Za-z0-9_]*$/.test(m.name), "legal prim name " + m.name); assert.ok(!names.has(m.name), "unique prim names"); names.add(m.name); const p = real[i];
    assert.strictEqual(m.meta.displayName, p.name.replace(/[\u0000-\u001f\u007f]/g, " "), "the part name is kept as displayName (control characters become spaces)");
    const fvc = m.attrs.faceVertexCounts.value, fvi = m.attrs.faceVertexIndices.value, pts = m.attrs.points.value.map(tup), nrm = m.attrs.normals.value.map(tup);
    const idx = p.idx ? Array.from(p.idx) : Array.from({ length: p.pos.length / 3 }, (_, k) => k); assert.strictEqual(fvc.length, idx.length / 3); assert.ok(fvc.every((c) => c === 3)); assert.deepStrictEqual(fvi, idx, "indices equal the studio's, in order (winding kept)");
    assert.strictEqual(pts.length, p.pos.length / 3); assert.strictEqual(nrm.length, pts.length, "one normal per point"); assert.strictEqual(m.attrs.normals.value.length, pts.length); assert.strictEqual(m.attrs.normals.meta.interpolation, "vertex");
    for (let v = 0; v < pts.length; v++) for (let a = 0; a < 3; a++) near(pts[v][a], p.pos[v * 3 + a] / 1000, 1e-9, "point " + v + " axis " + a);
    for (const nv of nrm) near(Math.hypot(...nv), 1, 1e-5, "unit normal");
    // normals point away from the part centre for convex boxes (checked from the points, not from the module)
    let cx = 0, cy = 0, cz = 0; for (const q of pts) { cx += q[0]; cy += q[1]; cz += q[2]; } cx /= pts.length; cy /= pts.length; cz /= pts.length; let out = 0; pts.forEach((q, v) => { if ((q[0] - cx) * nrm[v][0] + (q[1] - cy) * nrm[v][1] + (q[2] - cz) * nrm[v][2] > 0) out++; }); assert.strictEqual(out, pts.length, "all normals face outward on a box");
    // geometric face normal from the written triangle agrees with the winding (counter-clockwise from outside)
    for (let f = 0; f < fvi.length; f += 3) { const A = pts[fvi[f]], B = pts[fvi[f + 1]], D = pts[fvi[f + 2]], u = [B[0] - A[0], B[1] - A[1], B[2] - A[2]], w = [D[0] - A[0], D[1] - A[1], D[2] - A[2]], cr = [u[1] * w[2] - u[2] * w[1], u[2] * w[0] - u[0] * w[2], u[0] * w[1] - u[1] * w[0]], mid = [(A[0] + B[0] + D[0]) / 3 - cx, (A[1] + B[1] + D[1]) / 3 - cy, (A[2] + B[2] + D[2]) / 3 - cz]; assert.ok(cr[0] * mid[0] + cr[1] * mid[1] + cr[2] * mid[2] > 0, "triangle " + f / 3 + " is counter-clockwise seen from outside"); }
    const ext = m.attrs.extent.value.map(tup), lo = [0, 1, 2].map((a) => Math.min(...pts.map((q) => q[a]))), hi = [0, 1, 2].map((a) => Math.max(...pts.map((q) => q[a]))); for (let a = 0; a < 3; a++) { near(ext[0][a], lo[a], 1e-9); near(ext[1][a], hi[a], 1e-9); }
    const bind = m.attrs["material:binding"].rel.path; assert.ok(/^\/Root\/Materials\/Mat_\d+$/.test(bind)); assert.strictEqual(bind, "/Root/Materials/" + mats[i].name, "each mesh is bound to its own material");
  });
  return { files, st, meshes, mats, text };
}
function surfaceOf(mat) { const sh = find(mat, ["Surface"]); assert.strictEqual(sh.attrs["info:id"].value, "UsdPreviewSurface"); assert.ok(mat.attrs["outputs:surface.connect"].value.path.endsWith("/Surface.outputs:surface")); return sh; }

(async () => {
  await t("the L shape: independent reader finds zip + stage rules, one Mesh and one Material per part, indices and points equal the studio's", () => {
    const m = lShape(), out = U.buildUsdz(m, { title: "L shape" }); const pk = readPackage(out.bytes, m);
    assert.strictEqual(pk.files.length, 1); assert.strictEqual(out.parts, 2); assert.strictEqual(out.triangles, 24); assert.strictEqual(pk.files[0].name, "l_shape.usda");
  });
  await t("axes and units: the L shape's bounds in the file are (x 0..0.060, y 0..0.110, z 0..0.030) metres — not swapped, not millimetres — measured by the independent reader from the written points", () => {
    const m = lShape(), out = U.buildUsdz(m), pk = readPackage(out.bytes, m); const all = [].concat(...pk.meshes.map((mm) => mm.attrs.points.value.map(tup)));
    const lo = [0, 1, 2].map((a) => Math.min(...all.map((q) => q[a]))), hi = [0, 1, 2].map((a) => Math.max(...all.map((q) => q[a]))), B = mmBounds(m);
    assert.deepStrictEqual(B.lo.map(Math.round), [0, 0, 0]); assert.deepStrictEqual(B.hi.map(Math.round), [60, 110, 30], "the test shape really is 60 × 110 × 30 mm");
    [0.06, 0.11, 0.03].forEach((want, a) => { near(hi[a], want, 1e-9, "max axis " + a); near(lo[a], 0, 1e-9, "min axis " + a); });
    // the extents are all different, so any swap of two axes would fail above; also the module's reported size agrees
    near(out.sizeM[0], 0.06, 1e-9); near(out.sizeM[1], 0.11, 1e-9); near(out.sizeM[2], 0.03, 1e-9); assert.strictEqual(pk.st.layer.upAxis, "Y"); assert.strictEqual(pk.st.layer.metersPerUnit, 1);
    // the foot part is the low one: its y range is 0..0.02 and the post goes up to 0.11 (up is +Y)
    const foot = pk.meshes[0].attrs.points.value.map(tup), post = pk.meshes[1].attrs.points.value.map(tup); near(Math.max(...foot.map((q) => q[1])), 0.02, 1e-9); near(Math.max(...post.map((q) => q[1])), 0.11, 1e-9); near(Math.min(...post.map((q) => q[1])), 0.02, 1e-9);
    // same convention as the studio's own GLB exporter: it divides positions by 1000 and keeps the axes (checked in its source)
    const src = fs.readFileSync(path.join(APP, "mesh3d.js"), "utf8"); assert.ok(/p\.pos\[i\] \/ 1000/.test(src), "the studio's GLB export divides by 1000");
    assert.ok(/new t\.BufferAttribute\(pos, 3\)/.test(src), "and writes the points without swapping axes");
  });
  await t("colour, opacity, metallic, roughness are the part's values (own parse of the Shader prims); two parts keep their own colours", () => {
    const m = lShape(); m.parts[0].opacity = 0.35; m.parts[0].metal = 0.8; m.parts[0].rough = 0.25; m.parts[1].opacity = 1; m.parts[1].metal = 0; m.parts[1].rough = 1; const pk = readPackage(U.buildUsdz(m).bytes, m);
    const s0 = surfaceOf(pk.mats[0]), s1 = surfaceOf(pk.mats[1]);
    tup(s0.attrs["inputs:diffuseColor"].value).forEach((v, i) => near(v, RED[i], 1e-6)); tup(s1.attrs["inputs:diffuseColor"].value).forEach((v, i) => near(v, BLUE[i], 1e-6));
    near(s0.attrs["inputs:opacity"].value, 0.35, 1e-6); near(s0.attrs["inputs:metallic"].value, 0.8, 1e-6); near(s0.attrs["inputs:roughness"].value, 0.25, 1e-6); near(s1.attrs["inputs:opacity"].value, 1, 1e-6); near(s1.attrs["inputs:metallic"].value, 0, 1e-6); near(s1.attrs["inputs:roughness"].value, 1, 1e-6);
    assert.strictEqual(s0.attrs["inputs:useSpecularWorkflow"].value, 0);
    // out-of-range or missing values are clamped / defaulted, never written as NaN
    const w = lShape(); w.parts[0].opacity = 7; w.parts[0].metal = -3; w.parts[0].rough = NaN; delete w.parts[1].color; const o = U.buildUsdz(w), pw = readPackage(o.bytes, w), a = surfaceOf(pw.mats[0]), b = surfaceOf(pw.mats[1]);
    assert.strictEqual(a.attrs["inputs:opacity"].value, 1); assert.strictEqual(a.attrs["inputs:metallic"].value, 0); near(a.attrs["inputs:roughness"].value, 0.6, 1e-9); tup(b.attrs["inputs:diffuseColor"].value).forEach((v, i) => near(v, [0.75, 0.75, 0.78][i], 1e-6)); assert.ok(o.notes.some((s) => /“post” has no colour; grey was used/.test(s)));
  });
  await t("the zip: files stored, every file's data on a 64-byte boundary for many name lengths and sizes (including paddings of 1..3 bytes that need the extra 64), deterministic bytes", () => {
    for (let nl = 1; nl <= 70; nl++) { const files = [{ name: "m.usda", data: Buffer.from("#usda 1.0\n" + "x".repeat(nl * 7)) }, { name: "textures/" + "a".repeat(nl) + ".png", data: Buffer.from("PNGDATA".repeat(nl)) }, { name: "b" + nl + ".jpg", data: Buffer.alloc(nl % 5) }]; const z = U.zipStore(files), r = unzip(z); r.forEach((f, i) => { assert.strictEqual(f.dataStart % 64, 0, "name length " + nl + " file " + i); assert.ok(f.data.equals(files[i].data)); assert.strictEqual(f.name, files[i].name); }); assert.ok(Buffer.from(z).equals(Buffer.from(U.zipStore(files))), "deterministic"); }
    assert.throws(() => U.zipStore([{ name: "ü.usda", data: Buffer.from("x") }]), /ASCII/);
  });
  await t("textures: PNG and JPEG data pictures are in the package byte for byte, referenced by asset path from a UsdUVTexture, st coordinates written with v flipped; the same picture on two parts is stored once", () => {
    const A = testPng(1), Bp = testPng(2), jpg = Buffer.concat([Buffer.from([0xff, 0xd8, 0xff, 0xe0, 0, 16]), Buffer.from("JFIF\0\x01\x01\0\0\x01\0\x01\0\0"), Buffer.from("fakejpegbody"), Buffer.from([0xff, 0xd9])]);
    const m = { parts: [boxPart("one", 10, 10, 10, 0, 5, 0, RED), boxPart("two", 10, 10, 10, 20, 5, 0, RED), boxPart("three", 10, 10, 10, 40, 5, 0, BLUE), boxPart("flat", 10, 10, 10, 60, 5, 0, BLUE)] };
    const uvOf = (p) => { const u = new Float32Array((p.pos.length / 3) * 2); for (let i = 0; i < u.length; i += 2) { u[i] = (i / 2 % 7) / 7; u[i + 1] = 0.25; } return u; };
    m.parts[0].map = "data:image/png;base64," + A.toString("base64"); m.parts[1].map = m.parts[0].map; m.parts[2].map = "data:image/jpeg;base64," + jpg.toString("base64"); for (const p of m.parts.slice(0, 3)) p.uv = uvOf(p);
    const out = U.buildUsdz(m), pk = readPackage(out.bytes, m); assert.strictEqual(pk.files.length, 3, "usda + 2 distinct pictures"); const tex = pk.files.slice(1);
    assert.ok(tex[0].data.equals(A) && /\.png$/.test(tex[0].name)); assert.ok(tex[1].data.equals(jpg) && /\.jpg$/.test(tex[1].name));
    for (const i of [0, 1, 2]) { const sh = find(pk.mats[i], ["Picture"]); assert.strictEqual(sh.attrs["info:id"].value, "UsdUVTexture"); const file = sh.attrs["inputs:file"].value.asset; assert.ok(pk.files.some((f) => f.name === file), file + " exists in the package"); assert.ok(surfaceOf(pk.mats[i]).attrs["inputs:diffuseColor.connect"].value.path.endsWith("/Picture.outputs:rgb")); tup(sh.attrs["inputs:scale"].value).slice(0, 3).forEach((v, k) => near(v, (i < 2 ? RED : BLUE)[k], 1e-6)); const rd = find(pk.mats[i], ["StReader"]); assert.strictEqual(rd.attrs["inputs:varname"].value, "st"); assert.ok(sh.attrs["inputs:st.connect"].value.path.endsWith("/StReader.outputs:result")); }
    assert.strictEqual(find(pk.mats[0], ["Picture"]).attrs["inputs:file"].value.asset, find(pk.mats[1], ["Picture"]).attrs["inputs:file"].value.asset, "same picture, one file"); assert.ok(!pk.mats[3].children.some((c) => c.name === "Picture"), "a part without a picture has no texture node");
    const st = pk.meshes[0].attrs["primvars:st"], sv = st.value.map(tup); assert.strictEqual(st.meta.interpolation, "vertex"); assert.strictEqual(sv.length, m.parts[0].pos.length / 3); sv.forEach((q, v) => { near(q[0], m.parts[0].uv[v * 2], 1e-6); near(q[1], 1 - m.parts[0].uv[v * 2 + 1], 1e-6, "v is flipped (USD origin is bottom-left)"); }); assert.ok(!pk.meshes[3].attrs["primvars:st"]);
  });
  await t("hostile pictures and uvs: a web address is never fetched (flat colour + note), wrong signature, bad base64, svg, huge text, missing or wrong-length uv, NaN uv → flat colour and a note, file still valid", () => {
    const bad = [["http://127.0.0.1:1/x.png", /not a PNG/], ["data:image/png;base64,AAAA", /not a PNG/], ["data:image/png;base64,@@@@", /not a PNG/], ["data:image/svg+xml;base64,PHN2Zz48L3N2Zz4=", /not a PNG/], ["data:image/jpeg;base64," + Buffer.from("PNG not jpeg").toString("base64"), /not a PNG/], ["javascript:alert(1)", /not a PNG/], [{ x: 1 }, /not a PNG/], ["data:image/png;base64," + testPng(3).toString("base64").replace(/=+$/, "") + "\n", /not a PNG/]];
    for (const [url, re] of bad) { const m = { parts: [boxPart("p", 10, 10, 10, 0, 5, 0, RED)] }; m.parts[0].map = url; const uv = new Float32Array(m.parts[0].pos.length / 3 * 2); m.parts[0].uv = uv; const out = U.buildUsdz(m), pk = readPackage(out.bytes, m); assert.strictEqual(pk.files.length, 1, "no picture written for " + String(url).slice(0, 30)); assert.ok(out.notes.some((s) => re.test(s)), String(url).slice(0, 30) + ": " + out.notes.join("|")); assert.ok(!pk.meshes[0].attrs["primvars:st"]); tup(surfaceOf(pk.mats[0]).attrs["inputs:diffuseColor"].value).forEach((v, i) => near(v, RED[i], 1e-6)); }
    const png1 = testPng(4); for (const uvBad of [null, new Float32Array(3), (() => { const u = new Float32Array(48); u[5] = NaN; return u; })()]) { const m = { parts: [boxPart("p", 10, 10, 10, 0, 5, 0, RED)] }; m.parts[0].map = "data:image/png;base64," + png1.toString("base64"); m.parts[0].uv = uvBad; const out = U.buildUsdz(m); assert.strictEqual(readPackage(out.bytes, m).files.length, 1); assert.ok(out.notes.some((s) => /no usable texture coordinates/.test(s))); }
  });
  await t("hostile names: quotes, backslashes, newlines, braces, emoji, very long, empty and duplicate names give legal unique prim names; the real name is kept as an escaped string; the stage still parses", () => {
    const names = ['a"b', "back\\slash", "line\nbreak", "} def Mesh \"evil\" {", "😀 emoji", "x".repeat(500), "", "same", "same", "ü ö"]; const m = { parts: names.map((nm, i) => boxPart(nm, 5, 5, 5, i * 10, 2.5, 0, RED)) }; const out = U.buildUsdz(m, { title: 'ti"tle\n{' }), pk = readPackage(out.bytes, m);
    assert.strictEqual(pk.meshes.length, names.length); assert.deepStrictEqual(pk.meshes.map((x) => x.meta.displayName), names.map((s) => s.replace(/\n/g, " ")), "names kept (control characters become spaces)"); assert.ok(!/evil" \{/.test(pk.text.replace(/displayName = "[^\n]*"/g, "")), "the injected text only lives inside a string");
    assert.strictEqual(pk.st.roots[0].children.filter((c) => c.type === "Mesh").length, names.length);
  });
  await t("refusals in plain words: no parts, empty parts, NaN / Infinity point, missing point of a triangle, index out of range or negative or fractional, bad colour, too many triangles, null model", () => {
    const why = (m) => U.problem(m); assert.strictEqual(why(lShape()), null);
    assert.ok(/no parts/.test(why({ parts: [] }))); assert.ok(/no parts/.test(why({}))); assert.ok(/no parts/.test(why(null))); assert.ok(/no usable surface/.test(why({ parts: [C.newPart("e", new Float32Array(0), new Uint32Array(0))] })));
    for (const bad of [NaN, Infinity, -Infinity]) { const m = lShape(); m.parts[1].pos[4] = bad; assert.ok(/“post” has a point that is not a number/.test(why(m)), String(bad)); assert.throws(() => U.buildUsdz(m), /not a number/); assert.throws(() => U.plan(m), /not a number/); }
    const i1 = lShape(); i1.parts[0].idx[3] = 99999; assert.ok(/uses a point that does not exist/.test(why(i1))); const i2 = lShape(); i2.parts[0].idx = Int32Array.from(i2.parts[0].idx); i2.parts[0].idx[0] = -1; assert.ok(/does not exist/.test(why(i2))); const i3 = lShape(); i3.parts[0].idx = Float64Array.from(i3.parts[0].idx); i3.parts[0].idx[0] = 1.5; assert.ok(/does not exist/.test(why(i3)));
    const i4 = lShape(); i4.parts[0].idx = i4.parts[0].idx.slice(0, 4); assert.ok(/incomplete triangle list/.test(why(i4))); const i5 = { parts: [C.newPart("u", new Float32Array(12), null)] }; assert.ok(/incomplete triangle list/.test(why(i5)));
    const c1 = lShape(); c1.parts[0].color = [0.1, NaN, 0]; assert.ok(/colour that is not a number/.test(why(c1))); const c2 = lShape(); c2.parts[0].color = "red"; assert.ok(/colour that cannot be read/.test(why(c2)));
    const big = { parts: [C.newPart("big", new Float32Array(9), new Uint32Array(3 * 1000001))] }; assert.ok(/handles up to 1,000,000/.test(why(big))); assert.throws(() => U.buildUsdz(big), /handles up to 1,000,000/);
    const two = { parts: [C.newPart("a", new Float32Array(9), new Uint32Array(3 * 600000)), C.newPart("b", new Float32Array(9), new Uint32Array(3 * 600000))] }; assert.ok(/handles up to 1,000,000/.test(why(two)), "the limit counts all parts together");
    const many = { parts: Array.from({ length: 4097 }, (_, i) => C.newPart("p" + i, new Float32Array(9), new Uint32Array(3))) }; assert.ok(/4,096/.test(why(many)));
    const zero = { parts: [C.newPart("z", new Float32Array(9), new Uint32Array(0))] }; assert.ok(/no triangles/.test(why(zero)));
  });
  await t("a part with no triangles is left out with a warning (valid parts still written); the collision-hull preview part is never exported; the model is not changed", () => {
    const m = lShape(); m.parts.push(C.newPart("hollow", new Float32Array(9), new Uint32Array(0))); m.parts.push(boxPart("hull" + " (collision hull preview)", 3, 3, 3, 0, 0, 0, RED)); const snap = JSON.stringify(m.parts.map((p) => [Array.from(p.pos), p.idx && Array.from(p.idx), p.color]));
    const out = U.buildUsdz(m), real = { parts: m.parts.slice(0, 2) }; readPackage(out.bytes, real); assert.strictEqual(out.parts, 2); assert.ok(out.warnings.some((w) => /“hollow” has no triangles and was left out/.test(w))); assert.strictEqual(JSON.stringify(m.parts.map((p) => [Array.from(p.pos), p.idx && Array.from(p.idx), p.color])), snap);
  });
  await t("a part without an index list (plain triangle soup) is written with indices 0..n−1", () => {
    const g = C.boxGeom(10, 10, 10), soup = []; for (const i of g.idx) soup.push(g.pos[i * 3], g.pos[i * 3 + 1], g.pos[i * 3 + 2]); const m = { parts: [C.newPart("soup", Float32Array.from(soup), null, RED)] }; const pk = readPackage(U.buildUsdz(m).bytes, m); assert.strictEqual(pk.meshes[0].attrs.faceVertexCounts.value.length, 12);
  });
  await t("VERIFY: passes on every good file; and each check really fails when the file is damaged (misaligned file, wrong checksum, unbalanced brace, missing upAxis, changed point, dropped triangle, compressed entry, wrong first file)", () => {
    const m = lShape(), out = U.buildUsdz(m), ok = U.verify(out.bytes, m); assert.ok(ok.ok, ok.checks.filter((c) => !c.ok).map((c) => c.text).join()); assert.ok(ok.checks.length >= 12); assert.ok(ok.checks.every((c) => /^[A-Z]/.test(c.text)));
    const failing = (bytes, model) => U.verify(bytes, model || m).checks.filter((c) => !c.ok).map((c) => c.text);
    const text = out.usda; const rebuild = (txt) => U.zipStore([{ name: "m.usda", data: Buffer.from(txt) }]); assert.ok(U.verify(rebuild(text), m).ok, "a re-zipped stage still verifies");
    assert.ok(failing(rebuild(text + "{")).some((s) => /balanced/.test(s))); assert.ok(failing(rebuild(text.replace('upAxis = "Y"', ""))).some((s) => /upAxis/.test(s))); assert.ok(failing(rebuild(text.replace('defaultPrim = "Root"', 'defaultPrim = "Nope"'))).some((s) => /defaultPrim/.test(s))); assert.ok(failing(rebuild(text.replace("#usda 1.0", "#usda 2.0"))).some((s) => /header/.test(s)));
    assert.ok(failing(rebuild(text.replace(/(point3f\[\] points = \[\()[^,]+/, "$19.9"))).some((s) => /Bounds/.test(s))); const m2 = JSON.parse(JSON.stringify({ x: 1 })); void m2;
    const cut = text.replace(/(int\[\] faceVertexCounts = \[)3, 3, /, "$1"); assert.ok(failing(rebuild(cut)).some((s) => /Triangle count|triangle/.test(s)), "dropped triangle");
    const swapped = text.replace(/(point3f\[\] points = \[[^\]]*\])/g, (s) => s.replace(/\(([^,]+), ([^,]+), ([^)]+)\)/g, "($3, $2, $1)")); assert.ok(failing(rebuild(swapped)).some((s) => /Bounds/.test(s)), "swapped x/z in the file is caught by the bounds check");
    const raw = Buffer.from(out.bytes); const bad = Buffer.from(raw); const at = Buffer.from(text).length > 100 ? 100 + 30 + 10 : 0; void at; const ds = unzip(raw)[0].dataStart; bad[ds + 50] ^= 0xff; assert.ok(failing(bad).some((s) => /checksum/.test(s))); // a flipped byte in the data
    const z = U.zipStore([{ name: "m.usda", data: Buffer.from(text) }]); const shift = Buffer.concat([Buffer.from([0]), Buffer.from(z)]); assert.ok(failing(new Uint8Array(shift)).length > 0, "garbage before the zip breaks it");
    const defl = zlib.deflateRawSync(Buffer.from(text)); const e = Buffer.from(rebuild(text)); e.writeUInt16LE(8, 8); const cdp = e.readUInt32LE(e.length - 22 + 16); e.writeUInt16LE(8, cdp + 10); void defl; assert.ok(failing(new Uint8Array(e)).some((s) => /uncompressed/.test(s)), "a compressed entry is caught");
    assert.ok(failing(U.zipStore([{ name: "x.png", data: Buffer.from("x") }])).some((s) => /first file/.test(s))); assert.strictEqual(U.verify(new Uint8Array(10), m).ok, false); assert.strictEqual(U.verify(new Uint8Array(0), m).ok, false);
    // a file made for another model fails the triangle / bounds checks
    assert.ok(failing(out.bytes, { parts: [boxPart("other", 10, 10, 10, 0, 5, 0, RED)] }).some((s) => /Triangle count|Bounds/.test(s)));
    // misaligned data is caught: hand-made zip with data at an odd offset
    const nm = Buffer.from("m.usda"), body = Buffer.from(text), cr = crcOf(body), lh = Buffer.alloc(30); lh.writeUInt32LE(0x04034b50, 0); lh.writeUInt16LE(10, 4); lh.writeUInt32LE(cr, 14); lh.writeUInt32LE(body.length, 18); lh.writeUInt32LE(body.length, 22); lh.writeUInt16LE(nm.length, 26);
    const ch = Buffer.alloc(46); ch.writeUInt32LE(0x02014b50, 0); ch.writeUInt16LE(10, 4); ch.writeUInt16LE(10, 6); ch.writeUInt32LE(cr, 16); ch.writeUInt32LE(body.length, 20); ch.writeUInt32LE(body.length, 24); ch.writeUInt16LE(nm.length, 28); const cdOff = 30 + nm.length + body.length, en = Buffer.alloc(22); en.writeUInt32LE(0x06054b50, 0); en.writeUInt16LE(1, 8); en.writeUInt16LE(1, 10); en.writeUInt32LE(46 + nm.length, 12); en.writeUInt32LE(cdOff, 16);
    const mis = new Uint8Array(Buffer.concat([lh, nm, body, ch, nm, en])); assert.ok(failing(mis).some((s) => /64-byte/.test(s)), "misaligned data is caught");
  });
  await t("the stage text: header, metadata, no exponent numbers, no NaN / Infinity / undefined anywhere, no network address, deterministic bytes, doc string escaped", () => {
    const m = lShape(); for (const p of m.parts) for (let i = 0; i < p.pos.length; i += 3) { p.pos[i] *= 1e-3; } const out = U.buildUsdz(m, { title: 'a"b' }), text = out.usda; assert.ok(/^#usda 1\.0\n\(\n/.test(text)); assert.ok(!/NaN|Infinity|undefined|null|e[-+]\d/.test(text.replace(/"[^"\n]*"/g, "")), "no bad number text"); assert.ok(/doc = "Syok 3D Studio export: a\\"b"/.test(text));
    assert.ok(Buffer.from(U.buildUsdz(m, { title: "q" }).bytes).equals(Buffer.from(U.buildUsdz(m, { title: "q" }).bytes)), "deterministic"); parseUsda(text);
    const src = fs.readFileSync(path.join(APP, "mesh3d-usdz.js"), "utf8"); assert.ok(!/\bfetch\s*\(|XMLHttpRequest|WebSocket|sendBeacon|new Image|https?:\/\//.test(src.replace(/\/\/.*$/gm, "").replace(/\/\*[\s\S]*?\*\//g, "")), "no network use in the source");
  });
  await t("precision and size: a part far from the origin (±50 m, 1 mm box) keeps its points to 1e-9 m; 200,000 triangles write, verify and parse in a few seconds", () => {
    const g = C.boxGeom(1, 1, 1); for (let i = 0; i < g.pos.length; i += 3) { g.pos[i] += 5e4; g.pos[i + 2] -= 5e4; } const m = { parts: [C.newPart("far", g.pos, g.idx, RED)] }; const out = U.buildUsdz(m), pk = readPackage(out.bytes, m); assert.ok(U.verify(out.bytes, m).ok);
    const n = 316, pos = [], idx = [], nv = n + 1; for (let y = 0; y <= n; y++) for (let x = 0; x <= n; x++) pos.push(x * 0.5, Math.sin(x / 9) * 2, y * 0.5); for (let y = 0; y < n; y++) for (let x = 0; x < n; x++) { const a = y * nv + x, b = a + 1, c = a + nv, d = c + 1; idx.push(a, c, b, b, c, d); }
    const big = { parts: [C.newPart("grid", Float32Array.from(pos), Uint32Array.from(idx), BLUE)] }, t0 = Date.now(), o2 = U.buildUsdz(big), v = U.verify(o2.bytes, big), ms = Date.now() - t0; assert.strictEqual(o2.triangles, n * n * 2); assert.ok(v.ok, v.checks.filter((c) => !c.ok).map((c) => c.text).join()); assert.ok(ms < 30000, "took " + ms + " ms");
    const f = unzip(o2.bytes); assert.strictEqual(f[0].dataStart % 64, 0); const st = parseUsda(f[0].data.toString("utf8")); assert.strictEqual(find(st.roots[0], ["Part_1_grid"]).attrs.faceVertexCounts.value.length, n * n * 2);
  });

  // ------------------------------------------------------------------ Part 2: Chromium
  let chromium; try { ({ chromium } = require("playwright")); } catch { if (process.env.REQUIRE_BROWSER) throw new Error("REQUIRE_BROWSER is set but Playwright is not installed"); console.log("feature-usdz browser tests: skipped (Playwright is not installed here)"); return done(); }
  let br; try { br = await chromium.launch({ args: ["--use-gl=angle", "--use-angle=swiftshader", "--enable-unsafe-swiftshader", "--ignore-gpu-blocklist"] }); } catch (e) { if (process.env.REQUIRE_BROWSER) throw e; console.log("feature-usdz browser tests: skipped (no browser: " + String(e.message).split("\n")[0] + ")"); return done(); }
  const SHELL_DIR = [process.env.M3_SHELL_DIR, path.join(root, "app")].filter(Boolean).find((d) => fs.existsSync(path.join(d, "shell.css")));
  const IMPORTMAP = `<script type="importmap">{"imports":{"three":"https://cdn.jsdelivr.net/npm/three@0.186.1/build/three.module.js","three/addons/":"https://cdn.jsdelivr.net/npm/three@0.186.1/examples/jsm/"}}</script>`;
  const html = `<!doctype html><html lang="en" ${SHELL_DIR ? 'class="sx-on" data-theme="dark"' : ""}><head><meta charset="utf-8">${IMPORTMAP}<style>body{margin:0;background:#07050E;color:#eee;font:13px system-ui}.sheet{visibility:hidden}.sheet.open{visibility:visible}</style></head><body>
<aside id="sheet-mesh" class="sheet wide open"><div id="m3Root"></div></aside><script src="/app/mesh3d-core.js"></script><script src="/app/mesh3d.js"></script>
<script>window.SyokMesh3D.init({ api: async () => ({ text: "{}" }), openSheet() {}, showToast() {}, workerUrl: () => location.origin + "/worker" }); window.SyokMesh3D.onOpen();</script>${SHELL_DIR ? '<link rel="stylesheet" href="/app/shell.css">' : ""}</body></html>`;
  const server = http.createServer((req, res) => { const u = decodeURIComponent(req.url.split("?")[0]); if (u === "/") { res.setHeader("Content-Type", "text/html"); return res.end(html); } let f = path.join(root, u); if (u === "/app/shell.css" && SHELL_DIR && !fs.existsSync(f)) f = path.join(SHELL_DIR, "shell.css"); if (!f.startsWith(root) && !(SHELL_DIR && f.startsWith(SHELL_DIR)) || !fs.existsSync(f) || fs.statSync(f).isDirectory()) { res.statusCode = 404; return res.end("no"); } res.setHeader("Content-Type", /\.css$/.test(f) ? "text/css" : /\.js$/.test(f) ? "text/javascript" : /\.wasm$/.test(f) ? "application/wasm" : "application/octet-stream"); res.end(fs.readFileSync(f)); });
  await new Promise((r) => server.listen(0, "127.0.0.1", r));
  try {
    const ctx = await br.newContext({ viewport: { width: 1360, height: 900 }, acceptDownloads: true }), page = await ctx.newPage(), errors = [], outside = [];
    page.on("pageerror", (e) => errors.push(e.message)); page.on("console", (m) => { if (m.type() === "error" && !/net::ERR|Failed to load resource/.test(m.text())) errors.push("console: " + m.text()); });
    page.on("request", (r) => { const u = r.url(); if (!/^(http:\/\/127\.0\.0\.1:|data:|blob:)/.test(u) && !/cdn\.jsdelivr\.net/.test(u)) outside.push(u); });
    await page.goto(`http://127.0.0.1:${server.address().port}/`); const W = (ms) => page.waitForTimeout(ms);
    await page.waitForFunction(() => window.SyokMesh3DPro && window.SyokMesh3DPro.layout && document.querySelector("#m3Pro"), null, { timeout: 90000 });
    await page.click('#m3Side .m3p-tile[data-act="new"]'); await page.waitForFunction(() => document.querySelector("#m3View canvas"), null, { timeout: 90000 }); await W(400);
    // the L shape built with the studio's own ops: foot 60 × 20 × 10 mm and post 20 × 90 × 30 mm
    await page.evaluate(() => { const S = window.SyokMesh3D._state(), old = S.hist.model.parts.map((p) => p.name); S.hist.apply([{ op: "add_shape", shape: "box", width: 60, height: 20, depth: 10, x: 30, y: 10, z: 5, hex: "#e61a1a", name: "foot" }, { op: "add_shape", shape: "box", width: 20, height: 90, depth: 30, x: 10, y: 65, z: 15, hex: "#2640e6", name: "post" }]); S.hist.apply(old.map((nm) => ({ op: "delete_part", target: { part: nm } }))); window.SyokMesh3D.api().afterEdit(""); });
    const state = () => page.evaluate(() => { const S = window.SyokMesh3D._state(); return { parts: S.hist.model.parts.map((p) => p.name + ":" + p.pos.length + ":" + p.color.join(",")), ops: S.hist.ops.length }; });
    const txt = (id) => page.evaluate((i) => (document.getElementById(i) || { textContent: "" }).textContent, id), dlgText = () => page.evaluate(() => (document.getElementById("usdzDlg") || { innerText: "" }).innerText);
    const waitFor = async (fn, ms) => { for (let i = 0; i < ms / 100; i++) { if (await fn()) return true; await W(100); } return false; };
    const openFromMenu = async () => { await page.click('.m3p-mb[data-menu="Export"]'); await page.click('.m3p-it[data-act="ext:usdz-export"]'); await page.waitForSelector("#usdzDlg", { timeout: 5000 }); };
    const before = await state();

    await t("browser: the Export menu lists “🍎 USDZ (Apple AR Quick Look)…”; the dialog shows parts, triangles, size, model size in metres and the VERIFY list with every line ticked; no download yet; opening twice gives one dialog", async () => {
      const items = await page.evaluate(() => { document.querySelector('.m3p-mb[data-menu="Export"]').click(); const l = [...document.querySelectorAll('.m3p-it[data-act^="ext:"]')].map((b) => b.textContent); document.querySelector('.m3p-mb[data-menu="Export"]').click(); return l; }); assert.ok(items.some((x) => /🍎 USDZ \(Apple AR Quick Look\)…/.test(x)), items.join("|"));
      await openFromMenu(); assert.ok(await waitFor(async () => /VERIFY/.test(await txt("usdzVerify")), 10000), await dlgText()); const d = await dlgText();
      for (const re of [/Parts: 2 · triangles: 24 · points: 48 · pictures: 0/, /File size: [\d,]+ bytes/, /Model size in metres \(x × y × z, y is up\): 0\.0600 × 0\.110 × 0\.0300/.source ? /0\.0600 × 0\.110 × 0\.0300|0\.060 × 0\.110 × 0\.030/ : null, /Apple's Quick Look and Reality Converter were not available/, /For Unity, Unreal or Maya use Export → FBX/, /Done\. Nothing has been downloaded yet/]) assert.ok(re.test(d), String(re) + " in " + d);
      const v = await txt("usdzVerify"); assert.ok(!/✗/.test(v), v); assert.ok((v.match(/✓/g) || []).length >= 12, v); assert.ok(/64-byte boundary/.test(v) && /Triangle count in the file \(24\) equals the studio's \(24\)/.test(v) && /Bounds in the file equal/.test(v));
      assert.notStrictEqual(await page.evaluate(() => document.getElementById("usdzDownload").style.display), "none");
      await page.evaluate(() => window.SyokMesh3DExt.acts["usdz-export"](window.SyokMesh3D.api(), { needModel: () => window.SyokMesh3D.api() })); assert.strictEqual(await page.evaluate(() => document.querySelectorAll("#usdzDlg").length), 1);
    });
    await t("browser: every text in the dialog is at most 13.5px (heading 15px)" + (SHELL_DIR ? ", also with the app's own shell.css (sx-on)" : ""), async () => {
      const sizes = await page.evaluate(() => [...document.querySelectorAll("#usdzDlg *")].filter((e) => [...e.childNodes].some((c) => c.nodeType === 3 && c.textContent.trim()) || /^(INPUT|SELECT|BUTTON)$/.test(e.tagName)).map((e) => [e.tagName, parseFloat(getComputedStyle(e).fontSize), (e.textContent || e.id).slice(0, 30)]));
      const big = sizes.filter((s) => s[1] > 13.5); assert.strictEqual(big.length, 1, JSON.stringify(big)); assert.strictEqual(big[0][1], 15); assert.ok(sizes.length > 6);
    });
    await t("browser: the file is only downloaded on click; the downloaded bytes are read by the independent reader (alignment, stage, round trip against the studio's own parts, L-shape bounds in metres); the scene is unchanged", async () => {
      let sawDownload = false; page.once("download", () => { sawDownload = true; }); await W(400); assert.strictEqual(sawDownload, false, "nothing is downloaded before the click");
      const [dlw] = await Promise.all([page.waitForEvent("download", { timeout: 10000 }), page.click("#usdzDownload")]); assert.ok(/\.usdz$/.test(dlw.suggestedFilename()), dlw.suggestedFilename()); const bytes = fs.readFileSync(await dlw.path());
      const model = await page.evaluate(() => window.SyokMesh3D._state().hist.model.parts.map((q) => ({ name: q.name, pos: Array.from(q.pos), idx: q.idx ? Array.from(q.idx) : null, color: Array.from(q.color) }))); const mm = { parts: model.map((q) => ({ name: q.name, pos: Float32Array.from(q.pos), idx: Uint32Array.from(q.idx) })) };
      const pk = readPackage(bytes, mm); const all = [].concat(...pk.meshes.map((x) => x.attrs.points.value.map(tup))); [0.06, 0.11, 0.03].forEach((w, a) => { near(Math.max(...all.map((q) => q[a])), w, 1e-6, "max axis " + a); near(Math.min(...all.map((q) => q[a])), 0, 1e-6, "min axis " + a); });
      tup(surfaceOf(pk.mats[0]).attrs["inputs:diffuseColor"].value).forEach((v, i) => near(v, model[0].color[i], 1e-5)); assert.ok(/Downloaded .*\.usdz/.test(await txt("usdzMsg")), await txt("usdzMsg")); assert.deepStrictEqual(await state(), before, "nothing in the scene changed");
      await page.click("#usdzClose"); assert.ok(!(await page.$("#usdzDlg")));
    });
    await t("browser: a model with a bad point shows the plain refusal and offers no download; Esc closes", async () => {
      await page.evaluate(() => { window.__keep = window.SyokMesh3D._state().hist.model.parts[0].pos[4]; window.SyokMesh3D._state().hist.model.parts[0].pos[4] = NaN; }); await openFromMenu(); assert.ok(await waitFor(async () => /not a number/.test(await txt("usdzMsg")), 5000), await dlgText());
      assert.strictEqual(await page.evaluate(() => document.getElementById("usdzDownload").style.display), "none"); assert.strictEqual(await txt("usdzVerify"), ""); await page.keyboard.press("Escape"); await W(100); assert.ok(!(await page.$("#usdzDlg")), "Esc closes");
      await page.evaluate(() => { window.SyokMesh3D._state().hist.model.parts[0].pos[4] = window.__keep; });
    });
    await t("browser: a textured part writes its picture into the package byte for byte (shown as “pictures: 1”)", async () => {
      const pic = testPng(7); await page.evaluate(({ url }) => { const p = window.SyokMesh3D._state().hist.model.parts[0]; p.map = url; p.uv = new Float32Array((p.pos.length / 3) * 2).map((_, i) => (i % 5) / 5); }, { url: "data:image/png;base64," + pic.toString("base64") });
      await openFromMenu(); assert.ok(await waitFor(async () => /pictures: 1/.test(await dlgText()), 10000), await dlgText()); const [dlw] = await Promise.all([page.waitForEvent("download", { timeout: 10000 }), page.click("#usdzDownload")]); const files = unzip(fs.readFileSync(await dlw.path())); assert.strictEqual(files.length, 2); assert.ok(files[1].data.equals(pic), "picture bytes unchanged"); assert.strictEqual(files[1].dataStart % 64, 0); await page.click("#usdzClose");
    });
    await t("browser: no request left this computer (only the local test server and the studio's own 3D library), no page errors, no console errors", async () => { assert.deepStrictEqual(outside, []); assert.deepStrictEqual(errors, []); });
  } finally { await br.close(); server.close(); }
  done();
  function done() { if (failed.length) { console.error(`feature-usdz: ${failed.length} failed:\n - ` + failed.join("\n - ")); process.exit(1); } console.log(`feature-usdz: all ${n} checks passed`); }
})().catch((e) => { console.error(e); process.exit(1); });
