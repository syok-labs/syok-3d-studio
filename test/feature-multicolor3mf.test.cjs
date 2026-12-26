// 🧊 3D Studio "Multi-colour 3MF (one part per filament)" (app/mesh3d-multicolor3mf.js).
// Part 1 (plain Node, synthetic shapes only): colour maths against known values, refusals in plain words, k-means (seeded: same seed same bytes;
//   three colours recovered), area shares, smoothing (fewer colour-boundary edges, measured by this file's OWN code from the written 3MF), merge and
//   recolour, and the finished 3MF read back by an INDEPENDENT reader in this file (own unzip + CRC check, own XML check, object count, triangle indices,
//   every original triangle in exactly one object, total area within 1e-9, closed/open reports checked against own edge counting).
// Part 2 (Chromium, the real Pro screen): Export menu → the dialog → Calculate → swatches, shares, boundary numbers → download only by click → the
//   downloaded file parsed again; the scene is unchanged (no op, nothing added); texture pictures; text sizes; no network; no page errors.
// Run: node test/feature-multicolor3mf.test.cjs   (M3_ROOT=<folder holding app/> tests another copy; M3_ALL=1 lists every failure; REQUIRE_BROWSER=1 makes a missing browser a failure)
const assert = require("assert"), fs = require("fs"), path = require("path"), http = require("http"), zlib = require("zlib");
const root = process.env.M3_ROOT ? path.resolve(process.env.M3_ROOT) : path.join(__dirname, "..");
const APP = path.join(root, "app");
const C = require(path.join(APP, "mesh3d-core.js")); globalThis.SyokMesh3DCore = C;
const M = require(path.join(APP, "mesh3d-multicolor3mf.js"));
let n = 0; const failed = [];
const t = async (name, fn) => { try { await fn(); n++; console.log(" ✓", name); } catch (e) { console.error(" ✗", name); if (!process.env.M3_ALL) throw e; console.error("   ", e && e.message ? e.message : e); failed.push(name); } };
const near = (a, b, tol, msg) => assert.ok(Math.abs(a - b) <= tol, `${msg || ""} expected ${b} ±${tol}, got ${a}`);

// ---------------------------------------------------------------- an independent reader for 3MF (own unzip, own CRC, own XML check)
const CRCT = (() => { const tb = new Uint32Array(256); for (let i = 0; i < 256; i++) { let c = i; for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1; tb[i] = c >>> 0; } return tb; })();
const crcOf = (b) => { let c = 0xffffffff; for (const x of b) c = CRCT[(c ^ x) & 255] ^ (c >>> 8); return (c ^ 0xffffffff) >>> 0; };
function unzip(bytes) {
  const b = Buffer.from(bytes), files = {}; let eocd = -1; for (let i = b.length - 22; i >= 0; i--) if (b.readUInt32LE(i) === 0x06054b50) { eocd = i; break; }
  assert.ok(eocd >= 0, "zip end record"); const cnt = b.readUInt16LE(eocd + 10), cdOff = b.readUInt32LE(eocd + 16); let p = cdOff;
  for (let i = 0; i < cnt; i++) {
    assert.strictEqual(b.readUInt32LE(p), 0x02014b50, "central header"); const method = b.readUInt16LE(p + 10), crc = b.readUInt32LE(p + 16), csize = b.readUInt32LE(p + 20), usize = b.readUInt32LE(p + 24), nl = b.readUInt16LE(p + 28), el = b.readUInt16LE(p + 30), cl = b.readUInt16LE(p + 32), lo = b.readUInt32LE(p + 42), name = b.toString("utf8", p + 46, p + 46 + nl);
    assert.strictEqual(b.readUInt32LE(lo), 0x04034b50, "local header"); const lnl = b.readUInt16LE(lo + 26), lel = b.readUInt16LE(lo + 28), ds = lo + 30 + lnl + lel; let data = b.subarray(ds, ds + csize);
    if (method === 8) data = zlib.inflateRawSync(data); else assert.strictEqual(method, 0, "stored or deflated");
    assert.strictEqual(data.length, usize, name + " size"); assert.strictEqual(crcOf(data), crc, name + " crc"); files[name] = data; p += 46 + nl + el + cl;
  }
  return files;
}
function xmlCheck(s) { // well-formed: one root, tags balanced, attributes quoted, no stray < or &
  const st = []; let root0 = 0, pos = 0; const re = /<(\/?)([A-Za-z_][\w:.-]*)((?:\s+[\w:.-]+="[^"<]*")*)\s*(\/?)>|<\?xml[^>]*\?>/g; let m;
  while ((m = re.exec(s))) {
    const between = s.slice(pos, m.index); assert.ok(!/[<>]/.test(between) && !/&(?!(amp|lt|gt|quot|apos);)/.test(between), "stray characters between tags: " + between.slice(0, 40)); pos = re.lastIndex; if (m[0].startsWith("<?")) continue;
    if (m[1]) { assert.strictEqual(st.pop(), m[2], "closing tag matches " + m[2]); } else { if (!st.length) root0++; if (!m[4]) st.push(m[2]); }
    const attrs = m[3] || ""; assert.ok(!/&(?!(amp|lt|gt|quot|apos);)/.test(attrs), "entities in attributes");
  }
  assert.strictEqual(pos, s.length, "all text consumed"); assert.strictEqual(st.length, 0, "all tags closed"); assert.strictEqual(root0, 1, "exactly one root");
}
const attrs = (s) => { const o = {}; for (const m of s.matchAll(/([\w:.-]+)="([^"]*)"/g)) o[m[1]] = m[2]; return o; };
function read3mf(bytes) {
  const f = unzip(bytes); for (const nm of ["[Content_Types].xml", "_rels/.rels", "3D/3dmodel.model"]) assert.ok(f[nm], nm + " is in the file");
  const ct = f["[Content_Types].xml"].toString(), rel = f["_rels/.rels"].toString(), xml = f["3D/3dmodel.model"].toString("utf8"); xmlCheck(ct); xmlCheck(rel); xmlCheck(xml);
  assert.ok(/Extension="model"/.test(ct) && /3dmanufacturing-3dmodel\+xml/.test(ct), "content types name the model"); assert.ok(/Target="\/3D\/3dmodel\.model"/.test(rel), "relationship points to the model");
  const head = attrs(/<model\b[^>]*>/.exec(xml)[0]); assert.strictEqual(head.unit, "millimeter");
  const mats = [...xml.matchAll(/<base\b([^>]*)\/>/g)].map((m) => attrs(m[1])); const objects = [];
  for (const m of xml.matchAll(/<object\b([^>]*)>([\s\S]*?)<\/object>/g)) {
    const a = attrs(m[1]), vs = [...m[2].matchAll(/<vertex\b([^>]*)\/>/g)].map((v) => { const q = attrs(v[1]); return [Number(q.x), Number(q.y), Number(q.z)]; }), tr = [...m[2].matchAll(/<triangle\b([^>]*)\/>/g)].map((v) => { const q = attrs(v[1]); return [+q.v1, +q.v2, +q.v3]; });
    objects.push({ attrs: a, verts: vs, tris: tr });
  }
  const items = [...xml.matchAll(/<item\b([^>]*)\/>/g)].map((m) => attrs(m[1]));
  return { files: f, xml, mats, objects, items };
}
// 3MF is z-up: the studio's (x, y, z) is written as (x, −z, y)
const toMf = (x, y, z) => [x, -z, y];
function origTris(model) { const out = []; for (const p of model.parts) { const idx = p.idx || Uint32Array.from({ length: p.pos.length / 3 }, (_, i) => i); for (let k = 0; k < idx.length; k += 3) out.push([0, 1, 2].map((j) => toMf(p.pos[idx[k + j] * 3], p.pos[idx[k + j] * 3 + 1], p.pos[idx[k + j] * 3 + 2]))); } return out; }
const key = (t3) => t3.map((v) => v.join(",")).sort().join("|");
const areaOf = (t3) => { const [a, b, c] = t3, u = [b[0] - a[0], b[1] - a[1], b[2] - a[2]], v = [c[0] - a[0], c[1] - a[1], c[2] - a[2]]; return Math.hypot(u[1] * v[2] - u[2] * v[1], u[2] * v[0] - u[0] * v[2], u[0] * v[1] - u[1] * v[0]) / 2; };
function checkFile(model, mf, N) {
  assert.strictEqual(mf.objects.length, N, "object count == N"); assert.strictEqual(mf.mats.length, N, "one base material per object"); assert.strictEqual(mf.items.length, N, "one build item per object");
  const ids = new Set(); mf.objects.forEach((o, i) => { assert.ok(!ids.has(o.attrs.id), "unique object ids"); ids.add(o.attrs.id); assert.strictEqual(o.attrs.pid, "1"); assert.strictEqual(+o.attrs.pindex, i); assert.ok(+o.attrs.pindex < mf.mats.length); assert.strictEqual(o.attrs.type, "model"); for (const tr of o.tris) for (const v of tr) assert.ok(Number.isInteger(v) && v >= 0 && v < o.verts.length, "triangle index in range"); for (const v of o.verts) assert.ok(v.every(Number.isFinite)); });
  for (const it of mf.items) assert.ok(ids.has(it.objectid), "build item uses an existing object"); for (const m of mf.mats) assert.ok(/^#[0-9A-F]{6}FF$/.test(m.displaycolor), "display colour " + m.displaycolor);
  const want = new Map(); for (const t3 of origTris(model)) want.set(key(t3), (want.get(key(t3)) || 0) + 1); let areaOut = 0, tris = 0;
  for (const o of mf.objects) for (const tr of o.tris) { const t3 = tr.map((i) => o.verts[i]), k = key(t3); const c = want.get(k); assert.ok(c > 0, "every written triangle is an original triangle (and not written twice)"); want.set(k, c - 1); areaOut += areaOf(t3); tris++; }
  for (const [, c] of want) assert.strictEqual(c, 0, "every original triangle appears in exactly one object");
  const areaIn = origTris(model).reduce((s, t3) => s + areaOf(t3), 0); assert.ok(Math.abs(areaIn - areaOut) <= 1e-9 * Math.max(1, areaIn), "total area equals the original: " + areaIn + " vs " + areaOut);
  return { tris, areaOut, areaIn };
}
// own edge counting on a written object: how many edges are not used exactly twice (once each way)
function openEdgesOfObject(o) {
  const id = new Map(), vid = (v) => { const k = v.join(","); if (!id.has(k)) id.set(k, id.size); return id.get(k); }, m = new Map();
  for (const tr of o.tris) { const p = tr.map((i) => vid(o.verts[i])); for (let j = 0; j < 3; j++) { const a = p[j], b = p[(j + 1) % 3], k = Math.min(a, b) + ":" + Math.max(a, b), e = m.get(k) || [0, 0]; e[a < b ? 0 : 1]++; m.set(k, e); } }
  let open = 0; for (const e of m.values()) if (!(e[0] === 1 && e[1] === 1)) open++; return open;
}
// the same by point NUMBER only (what a slicer that does not join points sees): nothing is joined by position here
function openEdgesByNumber(o) {
  const m = new Map(); for (const p of o.tris) for (let j = 0; j < 3; j++) { const a = p[j], b = p[(j + 1) % 3], k = Math.min(a, b) + ":" + Math.max(a, b), e = m.get(k) || [0, 0]; e[a < b ? 0 : 1]++; m.set(k, e); }
  let open = 0; for (const e of m.values()) if (!(e[0] === 1 && e[1] === 1)) open++; return open;
}
const unshared = (p) => { const pos = new Float32Array(p.idx.length * 3); p.idx.forEach((v, i) => { for (let q = 0; q < 3; q++) pos[i * 3 + q] = p.pos[v * 3 + q]; }); return C.newPart(p.name, pos, null, p.color); };
// colour-boundary edges between objects (edges whose triangles are not all in one object), measured from the written file only
function boundaryOfFile(mf) {
  const m = new Map(), id = new Map(), vid = (v) => { const k = v.join(","); if (!id.has(k)) id.set(k, id.size); return id.get(k); };
  mf.objects.forEach((o, oi) => { for (const tr of o.tris) { const p = tr.map((i) => vid(o.verts[i])); for (let j = 0; j < 3; j++) { const a = p[j], b = p[(j + 1) % 3], k = Math.min(a, b) + ":" + Math.max(a, b); (m.get(k) || m.set(k, new Set()).get(k)).add(oi); } } });
  let edges = 0; for (const s of m.values()) if (s.size > 1) edges++; return edges;
}

// ---------------------------------------------------------------- synthetic models
const RED = [0.9, 0.1, 0.1], GREEN = [0.1, 0.7, 0.2], BLUE = [0.15, 0.25, 0.9];
const hexTo = (c) => "#" + c.map((v) => Math.round(v * 255).toString(16).padStart(2, "0")).join("").toUpperCase();
const boxPart = (name, w, h, d, x, col) => { const g = C.boxGeom(w, h, d); for (let i = 0; i < g.pos.length; i += 3) g.pos[i] += x; return C.newPart(name, g.pos, g.idx, col); };
const cube3 = () => ({ parts: [boxPart("r", 10, 10, 10, 0, RED), boxPart("g", 10, 10, 20, 20, GREEN), boxPart("b", 10, 10, 30, 40, BLUE)] });
// a flat plate (n × n squares, two triangles each) with uv = position; colour comes from a raster
function plate(nn, size) { const pos = [], uv = [], idx = [], nv = nn + 1; for (let y = 0; y <= nn; y++) for (let x = 0; x <= nn; x++) { pos.push((x / nn) * size, 0, (y / nn) * size); uv.push(x / nn, y / nn); } for (let y = 0; y < nn; y++) for (let x = 0; x < nn; x++) { const a = y * nv + x, b = a + 1, c = a + nv, d = c + 1; idx.push(a, c, b, b, c, d); } const p = C.newPart("plate", Float32Array.from(pos), Uint32Array.from(idx), [0.5, 0.5, 0.5]); p.uv = Float32Array.from(uv); return p; }
const rngf = (seed) => { let s = seed >>> 0; return () => { s = (s + 0x6d2b79f5) >>> 0; let q = s; q = Math.imul(q ^ (q >>> 15), q | 1); q ^= q + Math.imul(q ^ (q >>> 7), q | 61); return ((q ^ (q >>> 14)) >>> 0) / 4294967296; }; };
function stripes(w, h, noise, seed) { const r = rngf(seed), cols = [RED, GREEN, BLUE], px = new Uint8ClampedArray(w * h * 4); for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) { let c = cols[Math.min(2, Math.floor((x / w) * 3))]; if (r() < noise) c = cols[Math.floor(r() * 3)]; const o = (y * w + x) * 4; px[o] = Math.round(c[0] * 255); px[o + 1] = Math.round(c[1] * 255); px[o + 2] = Math.round(c[2] * 255); px[o + 3] = 255; } return { w, h, rgba: px }; }
const labDist = (a, b) => Math.hypot(a[0] - b[0], a[1] - b[1], a[2] - b[2]);
const dE = (c1, c2) => labDist(M.srgbToLab(...c1), M.srgbToLab(...c2));

(async () => {
  await t("colour maths: white is L 100, red / green / blue match published CIELAB values (D65) within 0.15, and sRGB → Lab → sRGB comes back", () => {
    const w = M.srgbToLab(1, 1, 1); near(w[0], 100, 0.01); near(w[1], 0, 0.01); near(w[2], 0, 0.01);
    const r = M.srgbToLab(1, 0, 0); near(r[0], 53.24, 0.15); near(r[1], 80.09, 0.2); near(r[2], 67.20, 0.2);
    const g = M.srgbToLab(0, 1, 0); near(g[0], 87.73, 0.15); near(g[1], -86.18, 0.25); near(g[2], 83.18, 0.25);
    const b = M.srgbToLab(0, 0, 1); near(b[0], 32.30, 0.15); near(b[1], 79.19, 0.25); near(b[2], -107.86, 0.3);
    const k = M.srgbToLab(0, 0, 0); near(k[0], 0, 0.01);
    for (const c of [[0.2, 0.5, 0.8], [0.01, 0.99, 0.5], [0.5, 0.5, 0.5], [1, 0.3, 0]]) { const back = M.labToSrgb(...M.srgbToLab(...c)); for (let i = 0; i < 3; i++) near(back[i], c[i], 1e-5); }
  });
  await t("refusals in plain words: N out of range / not whole / NaN / text, no parts, no triangles, a point that is not a number, a missing triangle point, a colour that is NaN, too many triangles", () => {
    const ok = cube3(), why = (m, k) => M.problem(m, k);
    assert.strictEqual(why(ok, 3), null);
    for (const bad of [1, 9, 0, -2, 2.5, NaN, Infinity, "4", null, undefined]) assert.ok(/whole number of filaments from 2 to 8/.test(why(ok, bad)), String(bad));
    assert.ok(/no parts/.test(why({ parts: [] }, 3))); assert.ok(/no parts/.test(why({}, 3))); assert.ok(/no parts/.test(why(null, 3)));
    assert.ok(/no usable surface/.test(why({ parts: [C.newPart("e", new Float32Array(0), new Uint32Array(0))] }, 3)));
    const nan = cube3(); nan.parts[1].pos[4] = NaN; assert.ok(/“g” has a point that is not a number/.test(why(nan, 3)));
    const badIdx = cube3(); badIdx.parts[0].idx[3] = 9999; assert.ok(/uses a point that does not exist/.test(why(badIdx, 3)));
    const badCol = cube3(); badCol.parts[2].color = [0.1, NaN, 0.2]; assert.ok(/“b” has a colour that is not a number/.test(why(badCol, 3)));
    const strCol = cube3(); strCol.parts[2].color = "red"; assert.ok(/colour that cannot be read/.test(why(strCol, 3)));
    const big = { parts: [C.newPart("big", new Float32Array(9), new Uint32Array(3 * 1000001))] }; assert.ok(/handles up to 1,000,000/.test(why(big, 3)));
    for (const fn of [() => M.plan(cube3(), 1), () => M.plan(nan, 3), () => M.plan({ parts: [] }, 3), () => M.plan(cube3(), NaN)]) assert.throws(fn, /(whole number|not a number|no parts)/);
    assert.throws(() => M.reduceColours(M.collect(cube3()), 12), /whole number of filaments/);
  });
  await t("a part with no colour at all uses grey and says so; the colour comes out in the file", () => {
    const m = cube3(); delete m.parts[0].color; assert.strictEqual(M.problem(m, 3), null); const P = M.plan(m, 3); assert.ok(P.surf.notes.some((s) => /“r” has no colour; grey was used/.test(s)));
    const out = M.build3MF(m, P.surf, P.res); const mf = read3mf(out.bytes); checkFile(m, mf, 3); assert.ok(mf.mats.some((x) => x.displaycolor === "#BFBFC7FF" || /^#B[EF]B[EF]C[67]FF$/.test(x.displaycolor)), mf.mats.map((x) => x.displaycolor).join());
  });
  await t("three flat colours: N=3 gives exactly the three colours (within ΔE 1), shares equal the true area shares to 1e-9, triangle counts per colour are right, every colour one object", () => {
    const m = cube3(), P = M.plan(m, 3), R = P.res; assert.strictEqual(R.k, 3); assert.strictEqual(R.colours.length, 3);
    // true surfaces: box 10×10×d has area 2(100 + 10d + 10d)... front/back 10×10 ... use own numbers
    const area = (d) => 2 * (10 * 10 + 10 * d + 10 * d), truth = [{ c: BLUE, a: area(30) }, { c: GREEN, a: area(20) }, { c: RED, a: area(10) }], total = truth.reduce((s, x) => s + x.a, 0);
    truth.forEach((x, i) => { assert.ok(dE(R.colours[i], x.c) < 1, "filament " + (i + 1) + " is " + hexTo(R.colours[i]) + ", wanted " + hexTo(x.c) + ", ΔE " + dE(R.colours[i], x.c).toFixed(3)); near(P.counts.share[i], (100 * x.a) / total, 1e-9, "share " + i); assert.strictEqual(P.counts.tris[i], 12); near(P.counts.areaMm2[i], x.a, 1e-6); });
    near(P.counts.share.reduce((s, v) => s + v, 0), 100, 1e-9); const out = M.build3MF(m, P.surf, R), mf = read3mf(out.bytes); checkFile(m, mf, 3);
    mf.objects.forEach((o, i) => { assert.strictEqual(o.tris.length, 12); assert.strictEqual(mf.mats[i].displaycolor, hexTo(R.colours[i]) + "FF"); assert.strictEqual(o.attrs.name, out.objects[i].name); });
    // closed boxes: every colour object is closed, checked by own counting, and the module agrees
    mf.objects.forEach((o, i) => { assert.strictEqual(openEdgesOfObject(o), 0); assert.strictEqual(openEdgesByNumber(o), 0); assert.strictEqual(out.objects[i].closed, true); assert.strictEqual(out.objects[i].openEdges, 0); }); assert.strictEqual(out.warnings.length, 0, out.warnings.join());
  });
  await t("N=2 on three colours: two objects, shares add to 100 %, no triangle lost or doubled; N=8 on three colours: only 3 are made and it says so (never an empty object)", () => {
    const m = cube3(); const P2 = M.plan(m, 2), o2 = M.build3MF(m, P2.surf, P2.res), f2 = read3mf(o2.bytes); checkFile(m, f2, 2); near(P2.counts.share.reduce((s, v) => s + v, 0), 100, 1e-9);
    const P8 = M.plan(m, 8); assert.strictEqual(P8.res.k, 3); assert.ok(P8.res.notes.some((s) => /only 3 different colours, so 3 filaments are used instead of 8/.test(s)), P8.res.notes.join()); const o8 = M.build3MF(m, P8.surf, P8.res), f8 = read3mf(o8.bytes); checkFile(m, f8, 3);
    const one = { parts: [boxPart("only", 10, 10, 10, 0, RED)] }, P1 = M.plan(one, 4); assert.strictEqual(P1.res.k, 1); assert.ok(P1.res.notes.some((s) => /only 1 different colour, so 1 filament is used instead of 4/.test(s))); checkFile(one, read3mf(M.build3MF(one, P1.surf, P1.res).bytes), 1);
  });
  await t("deterministic: the same model and seed give identical bytes (also from a fresh copy of the model); another seed on clean colours gives the same colours; the input model is not changed", () => {
    const m = cube3(), snap = JSON.stringify(m.parts.map((p) => [Array.from(p.pos), Array.from(p.idx), p.color])); const a = M.build3MF(m, M.plan(m, 3, { seed: 7 }).surf, M.plan(m, 3, { seed: 7 }).res), b = M.build3MF(cube3(), M.plan(cube3(), 3, { seed: 7 }).surf, M.plan(cube3(), 3, { seed: 7 }).res);
    assert.ok(Buffer.from(a.bytes).equals(Buffer.from(b.bytes)), "same seed, same bytes");
    const c = M.plan(m, 3, { seed: 99 }); M.plan(m, 3, { seed: 7 }).res.colours.forEach((col, i) => assert.ok(dE(col, c.res.colours[i]) < 1e-6));
    assert.strictEqual(JSON.stringify(m.parts.map((p) => [Array.from(p.pos), Array.from(p.idx), p.color])), snap, "model untouched");
    // a noisy picture is also repeatable
    const pl = plate(30, 30), mm = { parts: [pl] }, ras = { plate: stripes(60, 60, 0.15, 5) }; const x1 = M.plan(mm, 3, { seed: 3, rasters: ras }), x2 = M.plan(mm, 3, { seed: 3, rasters: ras }); assert.ok(Buffer.from(M.build3MF(mm, x1.surf, x1.res).bytes).equals(Buffer.from(M.build3MF(mm, x2.surf, x2.res).bytes)));
  });
  await t("picture colours: a plate with a noisy three-stripe picture gives the three stripe colours (ΔE < 3), the shares are about a third each (area weighted), every triangle goes to one object", () => {
    const pl = plate(36, 36), mm = { parts: [pl] }, ras = { plate: stripes(72, 72, 0.08, 11) }, P = M.plan(mm, 3, { rasters: ras }); assert.ok(P.surf.notes.some((s) => /Picture textures were read for “plate”/.test(s)));
    for (const c of [RED, GREEN, BLUE]) assert.ok(P.res.colours.some((col) => dE(col, c) < 3), "colour " + hexTo(c) + " recovered; got " + P.res.colours.map(hexTo).join());
    for (const s of P.counts.share) near(s, 33.3, 6, "about a third"); const out = M.build3MF(mm, P.surf, P.res), mf = read3mf(out.bytes); checkFile(mm, mf, 3);
    for (const o of out.objects) assert.strictEqual(o.closed, false, "a flat plate cannot be closed"); mf.objects.forEach((o, i) => { assert.strictEqual(openEdgesOfObject(o), out.objects[i].openEdges, "open-edge count matches own counting"); assert.strictEqual(openEdgesByNumber(o), out.objects[i].openEdges, "and by point number"); }); assert.ok(out.warnings.some((w) => /open/.test(w)));
    // a picture that is too small / absent falls back to the flat colour of the part
    const P0 = M.plan(mm, 3); assert.strictEqual(P0.res.k, 1);
  });
  await t("smoothing: the colour-boundary edges drop a lot; the numbers the module reports equal this file's own count from the written 3MF, before and after; every change shortens the boundary", () => {
    const pl = plate(48, 48), mm = { parts: [pl] }, ras = { plate: stripes(96, 96, 0.2, 21) };
    const raw = M.plan(mm, 3, { rasters: ras, smooth: false, seed: 1 }), sm = M.plan(mm, 3, { rasters: ras, smooth: true, seed: 1 });
    const fRaw = read3mf(M.build3MF(mm, raw.surf, raw.res).bytes), fSm = read3mf(M.build3MF(mm, sm.surf, sm.res).bytes); checkFile(mm, fRaw, 3); checkFile(mm, fSm, 3);
    const bRaw = boundaryOfFile(fRaw), bSm = boundaryOfFile(fSm); assert.strictEqual(raw.boundaryBefore.edges, bRaw, "module's number before = own count"); assert.strictEqual(sm.boundaryBefore.edges, bRaw, "the 'before' number is the unsmoothed one"); assert.strictEqual(sm.boundaryAfter.edges, bSm, "module's number after = own count");
    assert.ok(bRaw > 300, "noisy start (" + bRaw + ")"); assert.ok(bSm < bRaw * 0.35, "boundary edges fall: " + bRaw + " → " + bSm); assert.ok(sm.boundaryAfter.lengthMm < sm.boundaryBefore.lengthMm); assert.ok(sm.smoothing.changed > 0 && sm.smoothing.passes >= 1);
    // idempotent: smoothing the smoothed labels again changes nothing (a stable result)
    const again = M.smoothLabels(sm.surf, sm.res.labels); assert.strictEqual(again.changed, 0); assert.ok(Buffer.from(again.labels).equals(Buffer.from(sm.res.labels)));
    // the three stripes stay three stripes: shares are still about a third
    for (const s of sm.counts.share) near(s, 33.3, 6);
  });
  await t("smoothing leaves a clean model alone (three flat boxes: zero changes) and never makes the boundary longer on any noisy seed", () => {
    const m = cube3(), P = M.plan(m, 3, { smooth: true }); assert.strictEqual(P.smoothing.changed, 0); assert.strictEqual(P.boundaryAfter.edges, P.boundaryBefore.edges);
    for (const seed of [1, 2, 3, 4]) { const pl = plate(30, 30), mm = { parts: [pl] }, P2 = M.plan(mm, 3, { rasters: { plate: stripes(60, 60, 0.3, seed) }, smooth: true }); assert.ok(P2.boundaryAfter.lengthMm <= P2.boundaryBefore.lengthMm + 1e-9, "seed " + seed); assert.ok(P2.boundaryAfter.edges <= P2.boundaryBefore.edges); }
  });
  await t("merge two filaments: one fewer object, no triangle lost, shares add up; recolour changes only the colour written into the file; hostile merge arguments are refused", () => {
    const m = cube3(), P = M.plan(m, 3), R2 = M.mergeFilaments(P.surf, P.res, 0, 2), c2 = M.counts(P.surf, R2); assert.strictEqual(R2.colours.length, 2); near(c2.share.reduce((s, v) => s + v, 0), 100, 1e-9); assert.strictEqual(c2.tris[0], 24); assert.strictEqual(c2.tris[1], 12);
    const mf = read3mf(M.build3MF(m, P.surf, R2).bytes); checkFile(m, mf, 2);
    const R3 = M.recolour(P.res, 1, [1, 0.5, 0]); assert.deepStrictEqual(Array.from(R3.labels), Array.from(P.res.labels)); const f3 = read3mf(M.build3MF(m, P.surf, R3).bytes); checkFile(m, f3, 3); assert.strictEqual(f3.mats[1].displaycolor, "#FF8000FF");
    for (const bad of [[0, 0], [0, 3], [-1, 1], [0.5, 1], [NaN, 1]]) assert.throws(() => M.mergeFilaments(P.surf, P.res, bad[0], bad[1]), /two different filaments/);
    assert.throws(() => M.recolour(P.res, 9, [0, 0, 0]), /no such filament/); assert.throws(() => M.recolour(P.res, 0, [NaN, 0, 0]), /cannot be used/); assert.throws(() => M.recolour(P.res, 0, "red"), /cannot be used/);
  });
  await t("a filament left with no triangles after smoothing is not written (and the warning says which); the file still holds every triangle", () => {
    const pl = plate(20, 20), mm = { parts: [pl] }, ras = { plate: stripes(40, 40, 0, 1) }; const P = M.plan(mm, 3, { rasters: ras }); const labels = Uint8Array.from(P.res.labels).fill(0); const res = Object.assign({}, P.res, { labels });
    const out = M.build3MF(mm, P.surf, res), mf = read3mf(out.bytes); assert.strictEqual(mf.objects.length, 1); assert.ok(out.warnings.some((w) => /Filament 2 ended up with no triangles/.test(w))); checkFile(mm, mf, 1);
  });
  await t("two parts that meet at the same points count as neighbours (welded by position): the shared edge is one colour boundary; non-manifold edges are reported", () => {
    const a = boxPart("a", 10, 10, 10, 0, RED), b = boxPart("b", 10, 10, 10, 10, BLUE), mm = { parts: [a, b] }, P = M.plan(mm, 2);
    // the faces at x = 5 touch: 4 edges around the touching square are shared by 4 triangles (2 per part) → counted as non-manifold, and as boundary
    assert.ok(P.boundaryBefore.edges >= 4, "the touching faces make boundary edges: " + P.boundaryBefore.edges); 
    const own = new Map(); for (const t3 of origTris(mm)) for (let j = 0; j < 3; j++) { const k = [t3[j].join(","), t3[(j + 1) % 3].join(",")].sort().join("|"); own.set(k, (own.get(k) || 0) + 1); }
    const over = [...own.values()].filter((c) => c > 2).length; assert.ok(over >= 4, "own count " + over); assert.strictEqual(P.boundaryBefore.nonManifoldEdges, over, "edges used by more than two triangles");
    const mf = read3mf(M.build3MF(mm, P.surf, P.res).bytes); checkFile(mm, mf, 2); assert.strictEqual(boundaryOfFile(mf), P.boundaryBefore.edges, "the file has the same boundary as reported");
  });
  await t("“closed” is counted on the file as written: a box whose triangles share no points (like an STL) is written with its points joined (8, not 36) and is closed by point number; an open one stays open; two closed boxes of one colour that touch stay two closed shells", () => {
    const run = (parts, n) => { const m = { parts }, P = M.plan(m, n), out = M.build3MF(m, P.surf, P.res), mf = read3mf(out.bytes); mf.objects.forEach((o, i) => { assert.strictEqual(openEdgesByNumber(o), out.objects[i].openEdges, "count of the written file"); assert.strictEqual(out.objects[i].closed, openEdgesByNumber(o) === 0); assert.strictEqual(out.objects[i].points, o.verts.length); assert.strictEqual(out.objects[i].triangles, o.tris.length); }); return { m, out, mf }; };
    let r = run([unshared(boxPart("a", 10, 10, 10, 0, RED)), unshared(boxPart("b", 10, 10, 10, 20, BLUE))], 2); assert.strictEqual(r.m.parts[0].pos.length / 3, 36); for (const o of r.mf.objects) { assert.strictEqual(o.verts.length, 8); assert.strictEqual(openEdgesByNumber(o), 0); } assert.ok(r.out.objects.every((o) => o.closed) && !r.out.warnings.length); checkFile(r.m, r.mf, 2);
    const hole = boxPart("c", 10, 10, 10, 0, RED); hole.idx = hole.idx.slice(0, 33); r = run([unshared(hole), boxPart("d", 10, 10, 10, 20, BLUE)], 2); const broken = r.out.objects.find((o) => o.triangles === 11); assert.deepStrictEqual([broken.closed, broken.openEdges], [false, 3]); checkFile(r.m, r.mf, 2);
    r = run([boxPart("e", 10, 10, 10, 0, RED), boxPart("f", 10, 10, 10, 10, RED), boxPart("g", 10, 10, 10, 40, BLUE)], 2); const two = r.mf.objects.find((o) => o.tris.length === 24); assert.strictEqual(two.verts.length, 16); assert.strictEqual(openEdgesByNumber(two), 0); checkFile(r.m, r.mf, 2);
  });
  await t("the file: zip entries are exactly the three, stored (no tricks), the model text has the core namespace, millimetre unit, no vendor extras, no network address anywhere", () => {
    const m = cube3(), P = M.plan(m, 3), out = M.build3MF(m, P.surf, P.res, { title: 'My <"model"> & co' }), f = unzip(out.bytes);
    assert.deepStrictEqual(Object.keys(f).sort(), ["3D/3dmodel.model", "[Content_Types].xml", "_rels/.rels"]); const xml = f["3D/3dmodel.model"].toString(); xmlCheck(xml);
    assert.ok(/xmlns="http:\/\/schemas\.microsoft\.com\/3dmanufacturing\/core\/2015\/02"/.test(xml)); assert.ok(!/slic3rpe|bambustudio|colorgroup|BambuStudio|Slic3r_PE|production\/2015/.test(xml), "no slicer-specific extras"); assert.ok(/Title">My &lt;&quot;model&quot;&gt; &amp; co</.test(xml), "title escaped");
    assert.ok(out.notes.some((s) => /Slicer-specific colour-group extras are not written/.test(s)) && out.notes.some((s) => /No multicolour preview is promised/.test(s)));
    const src = fs.readFileSync(path.join(APP, "mesh3d-multicolor3mf.js"), "utf8"); assert.ok(!/\bfetch\s*\(|XMLHttpRequest|WebSocket|sendBeacon|https?:\/\/(?!schemas\.microsoft|www\.w3\.org)/.test(src.replace(/\/\/.*$/gm, "").replace(/\/\*[\s\S]*?\*\//g, "")), "no network use in the source");
  });
  await t("the same coordinates as the studio's own 3MF export: every point is (x, −z, y) of the model point, so the colour objects overlap exactly into the original", () => {
    const m = cube3(); const P = M.plan(m, 3), mf = read3mf(M.build3MF(m, P.surf, P.res).bytes), all = new Set(); for (const o of mf.objects) for (const v of o.verts) all.add(v.join(","));
    for (const p of m.parts) for (let i = 0; i < p.pos.length; i += 3) assert.ok(all.has(toMf(p.pos[i], p.pos[i + 1], p.pos[i + 2]).join(",")), "point present"); const Pro = (() => { try { return require(path.join(APP, "mesh3d-pro-core.js")); } catch { return null; } })();
    if (Pro && Pro.to3MF) { const own = read3mf(Pro.to3MF(m)); const a = new Set(); for (const o of own.objects) for (const v of o.verts) a.add(v.map((x) => +x.toFixed(5)).join(",")); for (const k of all) assert.ok(a.has(k.split(",").map((x) => +(+x).toFixed(5)).join(",")), "same frame as the studio's 3MF"); }
  });
  await t("large model: 200,000 triangles reduce, smooth and write in a few seconds with every triangle kept", () => {
    const pl = plate(316, 100), mm = { parts: [pl] }, ras = { plate: stripes(400, 400, 0.05, 2) }, t0 = Date.now(), P = M.plan(mm, 4, { rasters: ras, smooth: true }), out = M.build3MF(mm, P.surf, P.res), ms = Date.now() - t0;
    assert.strictEqual(P.surf.nt, 316 * 316 * 2); const mf = read3mf(out.bytes); assert.strictEqual(mf.objects.reduce((s, o) => s + o.tris.length, 0), P.surf.nt); assert.ok(ms < 30000, "took " + ms + " ms");
  });

  // ------------------------------------------------------------------ Part 2: Chromium
  let chromium; try { ({ chromium } = require("playwright")); } catch { if (process.env.REQUIRE_BROWSER) throw new Error("REQUIRE_BROWSER is set but Playwright is not installed"); console.log("feature-multicolor3mf browser tests: skipped (Playwright is not installed here)"); return done(); }
  let br; try { br = await chromium.launch({ args: ["--use-gl=angle", "--use-angle=swiftshader", "--enable-unsafe-swiftshader", "--ignore-gpu-blocklist"] }); } catch (e) { if (process.env.REQUIRE_BROWSER) throw e; console.log("feature-multicolor3mf browser tests: skipped (no browser: " + String(e.message).split("\n")[0] + ")"); return done(); }
  const SHELL_DIR = [process.env.M3_SHELL_DIR, path.join(root, "app")].filter(Boolean).find((d) => fs.existsSync(path.join(d, "shell.css")));
  const IMPORTMAP = `<script type="importmap">{"imports":{"three":"https://cdn.jsdelivr.net/npm/three@0.186.1/build/three.module.js","three/addons/":"https://cdn.jsdelivr.net/npm/three@0.186.1/examples/jsm/"}}</script>`;
  const html = `<!doctype html><html lang="en" ${SHELL_DIR ? 'class="sx-on" data-theme="dark"' : ""}><head><meta charset="utf-8">${IMPORTMAP}<style>body{margin:0;background:#07050E;color:#eee;font:13px system-ui}.sheet{visibility:hidden}.sheet.open{visibility:visible}</style></head><body>
<aside id="sheet-mesh" class="sheet wide open"><div id="m3Root"></div></aside><script src="/app/mesh3d-core.js"></script><script src="/app/mesh3d.js"></script>
<script>window.SyokMesh3D.init({ api: async () => ({ text: "{}" }), openSheet() {}, showToast() {}, workerUrl: () => location.origin + "/worker" }); window.SyokMesh3D.onOpen();</script>${SHELL_DIR ? '<link rel="stylesheet" href="/app/shell.css">' : ""}</body></html>`;
  const server = http.createServer((req, res) => { const u = decodeURIComponent(req.url.split("?")[0]); if (u === "/") { res.setHeader("Content-Type", "text/html"); return res.end(html); } let f = path.join(root, u); if (u === "/app/shell.css" && SHELL_DIR && !fs.existsSync(f)) f = path.join(SHELL_DIR, "shell.css"); if (!f.startsWith(root) && !(SHELL_DIR && f.startsWith(SHELL_DIR)) || !fs.existsSync(f) || fs.statSync(f).isDirectory()) { res.statusCode = 404; return res.end("no"); } res.setHeader("Content-Type", /\.css$/.test(f) ? "text/css" : /\.js$/.test(f) ? "text/javascript" : /\.wasm$/.test(f) ? "application/wasm" : "application/octet-stream"); res.end(fs.readFileSync(f)); });
  await new Promise((r) => server.listen(0, "127.0.0.1", r));
  const crc32 = (buf) => { let c, crc = ~0 >>> 0; for (let i = 0; i < buf.length; i++) { c = (crc ^ buf[i]) & 0xff; for (let k = 0; k < 8; k++) c = c & 1 ? (c >>> 1) ^ 0xedb88320 : c >>> 1; crc = (crc >>> 8) ^ c; } return ~crc >>> 0; };
  function png(w, h, px) { const chunk = (type, data) => { const len = Buffer.alloc(4); len.writeUInt32BE(data.length); const td = Buffer.concat([Buffer.from(type), data]), crc = Buffer.alloc(4); crc.writeUInt32BE(crc32(td)); return Buffer.concat([len, td, crc]); }; const ihdr = Buffer.alloc(13); ihdr.writeUInt32BE(w, 0); ihdr.writeUInt32BE(h, 4); ihdr[8] = 8; ihdr[9] = 6; const raw = Buffer.alloc((w * 4 + 1) * h); for (let y = 0; y < h; y++) { raw[y * (w * 4 + 1)] = 0; Buffer.from(px.buffer, px.byteOffset + y * w * 4, w * 4).copy(raw, y * (w * 4 + 1) + 1); } return Buffer.concat([Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]), chunk("IHDR", ihdr), chunk("IDAT", zlib.deflateSync(raw)), chunk("IEND", Buffer.alloc(0))]); }
  try {
    const ctx = await br.newContext({ viewport: { width: 1360, height: 900 }, acceptDownloads: true }), page = await ctx.newPage(), errors = [], outside = [];
    page.on("pageerror", (e) => errors.push(e.message)); page.on("console", (m) => { if (m.type() === "error" && !/net::ERR|Failed to load resource/.test(m.text())) errors.push("console: " + m.text()); });
    page.on("request", (r) => { const u = r.url(); if (!/^(http:\/\/127\.0\.0\.1:|data:|blob:)/.test(u) && !/cdn\.jsdelivr\.net/.test(u)) outside.push(u); });
    await page.goto(`http://127.0.0.1:${server.address().port}/`); const W = (ms) => page.waitForTimeout(ms);
    await page.waitForFunction(() => window.SyokMesh3DPro && window.SyokMesh3DPro.layout && document.querySelector("#m3Pro"), null, { timeout: 90000 });
    await page.click('#m3Side .m3p-tile[data-act="new"]'); await page.waitForFunction(() => document.querySelector("#m3View canvas"), null, { timeout: 90000 }); await W(400);
    // build a three-colour model with the studio's own ops
    await page.evaluate(() => { const S = window.SyokMesh3D._state(), old = S.hist.model.parts.map((p) => p.name); S.hist.apply([{ op: "add_shape", shape: "box", width: 10, height: 10, depth: 10, x: 0, y: 5, z: 0, hex: "#e61a1a", name: "Red box" }, { op: "add_shape", shape: "box", width: 10, height: 10, depth: 20, x: 20, y: 5, z: 0, hex: "#1ab333", name: "Green box" }, { op: "add_shape", shape: "box", width: 10, height: 10, depth: 30, x: 40, y: 5, z: 0, hex: "#2640e6", name: "Blue box" }]); S.hist.apply(old.map((nm) => ({ op: "delete_part", target: { part: nm } }))); window.SyokMesh3D.api().afterEdit(""); });
    const state = () => page.evaluate(() => { const S = window.SyokMesh3D._state(); return { parts: S.hist.model.parts.map((p) => p.name + ":" + p.pos.length + ":" + p.color.join(",")), ops: S.hist.ops.length }; });
    const txt = (id) => page.evaluate((i) => (document.getElementById(i) || { textContent: "" }).textContent, id), dlgText = () => page.evaluate(() => (document.getElementById("mc3Dlg") || { innerText: "" }).innerText);
    const waitFor = async (fn, ms) => { for (let i = 0; i < ms / 100; i++) { if (await fn()) return true; await W(100); } return false; };
    const openFromMenu = async () => { await page.click('.m3p-mb[data-menu="Export"]'); await page.click('.m3p-it[data-act="ext:multicolor-3mf"]'); await page.waitForSelector("#mc3Dlg", { timeout: 5000 }); };
    const closeDlg = async () => { if (await page.$("#mc3Dlg")) await page.click("#mc3Close"); };
    const before = await state();

    await t("browser: the Export menu lists “🎨 Multi-colour 3MF (one part per filament)…”; it opens the dialog with N, the smooth box, Calculate and the honest notes; no download button yet", async () => {
      const items = await page.evaluate(() => { document.querySelector('.m3p-mb[data-menu="Export"]').click(); const l = [...document.querySelectorAll('.m3p-it[data-act^="ext:"]')].map((b) => b.textContent); document.querySelector('.m3p-mb[data-menu="Export"]').click(); return l; }); assert.ok(items.some((x) => /🎨 Multi-colour 3MF \(one part per filament\)…/.test(x)), items.join("|"));
      await openFromMenu(); const d = await dlgText(); for (const re of [/Filaments \(2 to 8\)/, /Smooth boundaries/, /Calculate/, /Slicer-specific colour-group extras are not written/, /swatches only/, /nothing is uploaded/, /open by nature/]) assert.ok(re.test(d), String(re) + " in " + d);
      assert.strictEqual(await page.evaluate(() => document.getElementById("mc3Download").style.display), "none"); assert.strictEqual(await page.evaluate(() => document.querySelectorAll("#mc3Dlg").length), 1);
      await page.evaluate(() => window.SyokMesh3DExt.acts["multicolor-3mf"](window.SyokMesh3D.api(), { needModel: () => window.SyokMesh3D.api() })); assert.strictEqual(await page.evaluate(() => document.querySelectorAll("#mc3Dlg").length), 1, "opening twice gives one dialog");
    });
    await t("browser: every text in the dialog is at most 13.5px (heading 15px)" + (SHELL_DIR ? ", also with the app's own shell.css (sx-on)" : ""), async () => {
      const sizes = await page.evaluate(() => [...document.querySelectorAll("#mc3Dlg *")].filter((e) => [...e.childNodes].some((c) => c.nodeType === 3 && c.textContent.trim()) || /^(INPUT|SELECT|BUTTON)$/.test(e.tagName)).map((e) => [e.tagName, parseFloat(getComputedStyle(e).fontSize), (e.textContent || e.id).slice(0, 30)]));
      const big = sizes.filter((s) => s[1] > 13.5); assert.strictEqual(big.length, 1, JSON.stringify(big)); assert.strictEqual(big[0][1], 15); assert.ok(sizes.length > 8);
    });
    await t("browser: N out of range, not whole, or empty is refused in plain words and nothing is calculated", async () => {
      for (const v of ["1", "9", "2.5", "", "-3"]) { await page.fill("#mc3N", v); await page.click("#mc3Go"); assert.ok(await waitFor(async () => /whole number of filaments from 2 to 8/.test(await txt("mc3Msg")), 3000), "N=" + v + ": " + (await txt("mc3Msg"))); assert.strictEqual(await page.evaluate(() => document.getElementById("mc3Download").style.display), "none"); assert.strictEqual(await page.evaluate(() => document.querySelectorAll("#mc3Swatches > div").length), 0); }
    });
    let downloaded = null;
    await t("browser: N=3 Calculate shows three swatches with their shares (area-based), triangle counts, boundary edges, one object per filament closed, and the honest notes; the scene is unchanged", async () => {
      await page.fill("#mc3N", "3"); await page.click("#mc3Go"); assert.ok(await waitFor(async () => (await page.evaluate(() => document.querySelectorAll("#mc3Swatches > div").length)) === 3, 10000), await txt("mc3Msg"));
      const rows = await page.evaluate(() => [...document.querySelectorAll("#mc3Swatches > div")].map((d) => ({ txt: d.querySelector("span").textContent, col: d.querySelector("input[type=color]").value }))), area = (d) => 2 * (100 + 20 * d), tot = area(10) + area(20) + area(30);
      [[30, "#2640e6"], [20, "#1ab333"], [10, "#e61a1a"]].forEach(([d, hex], i) => { const want = ((100 * area(d)) / tot).toFixed(1); assert.ok(rows[i].txt.includes(want + " % of the surface") && rows[i].txt.includes("12 triangles"), rows[i].txt + " wanted " + want); assert.ok(dE(M.labToSrgb(...M.srgbToLab(...[1, 2, 3].map((q) => parseInt(rows[i].col.slice(q * 2 - 1, q * 2 + 1), 16) / 255))), [1, 2, 3].map((q) => parseInt(hex.slice(q * 2 - 1, q * 2 + 1), 16) / 255)) < 1.5, rows[i].col + " vs " + hex); });
      const d = await dlgText(); assert.ok(/Colour-boundary edges: 0 /.test(d), "three separate boxes have no colour boundary: " + d); assert.ok(/3 objects \(one per filament\)/.test(d) && (d.match(/· closed/g) || []).length === 3, d); assert.ok(/Slicer-specific colour-group extras are not written/.test(await txt("mc3File")) && /No multicolour preview is promised/.test(await txt("mc3File")));
      assert.notStrictEqual(await page.evaluate(() => document.getElementById("mc3Download").style.display), "none"); assert.deepStrictEqual(await state(), before, "nothing in the scene changed");
    });
    await t("browser: merging a filament, editing a swatch colour and ticking smooth update the numbers; Download only on click gives a file whose own parse matches the swatches", async () => {
      await page.selectOption("#mc3Merge2", "1"); assert.ok(await waitFor(async () => (await page.evaluate(() => document.querySelectorAll("#mc3Swatches > div").length)) === 2, 3000)); assert.ok(/2 objects/.test(await txt("mc3File")), await txt("mc3File"));
      await page.fill("#mc3N", "3"); await page.dispatchEvent("#mc3N", "input"); assert.strictEqual(await page.evaluate(() => document.querySelectorAll("#mc3Swatches > div").length), 0, "settings changed clears the result"); assert.ok(/Settings changed/.test(await txt("mc3Msg"))); assert.strictEqual(await page.evaluate(() => document.getElementById("mc3Download").style.display), "none");
      await page.click("#mc3Go"); assert.ok(await waitFor(async () => (await page.evaluate(() => document.querySelectorAll("#mc3Swatches > div").length)) === 3, 10000));
      await page.evaluate(() => { const i = document.getElementById("mc3Col1"); i.value = "#ff8000"; i.dispatchEvent(new Event("input", { bubbles: true })); }); await W(200); await page.check("#mc3Smooth"); await W(300); assert.ok(/before smoothing → \d+ after/.test(await dlgText()), await dlgText());
      let sawDownload = false; page.once("download", () => { sawDownload = true; }); await W(300); assert.strictEqual(sawDownload, false, "nothing is downloaded before the click");
      const [dlw] = await Promise.all([page.waitForEvent("download", { timeout: 10000 }), page.click("#mc3Download")]); assert.ok(/_multicolour\.3mf$/.test(dlw.suggestedFilename()), dlw.suggestedFilename()); const p = await dlw.path(); downloaded = fs.readFileSync(p);
      const mf = read3mf(downloaded); const model = await page.evaluate(() => window.SyokMesh3D._state().hist.model.parts.map((q) => ({ name: q.name, pos: Array.from(q.pos), idx: q.idx ? Array.from(q.idx) : null, color: q.color }))); const mm = { parts: model.filter((q) => ["Red box", "Green box", "Blue box"].includes(q.name)).map((q) => ({ name: q.name, pos: Float32Array.from(q.pos), idx: Uint32Array.from(q.idx), color: q.color })) };
      checkFile(mm, mf, 3); assert.strictEqual(mf.mats[1].displaycolor, "#FF8000FF", "the edited swatch colour is what is written"); assert.ok(/Downloaded .*_multicolour\.3mf/.test(await txt("mc3Msg")));
      // the browser's own XML parser agrees the model is well formed
      assert.strictEqual(await page.evaluate((x) => { const d = new DOMParser().parseFromString(x, "application/xml"); return d.getElementsByTagName("parsererror").length + ":" + d.getElementsByTagName("object").length; }, mf.xml), "0:3");
    });
    await t("browser: a textured part (picture with three noisy stripes) is read from its own picture; smoothing shows fewer boundary edges than without; no scene change", async () => {
      await closeDlg(); const pl = plate(40, 40), ras = stripes(80, 80, 0.15, 9), pic = png(80, 80, ras.rgba);
      await page.evaluate(({ pos, idx, uv, url }) => { const S = window.SyokMesh3D._state(), C = window.SyokMesh3DCore, p = C.newPart("Painted plate", Float32Array.from(pos), Uint32Array.from(idx), [0.5, 0.5, 0.5]); p.uv = Float32Array.from(uv); p.map = url; S.hist.model.parts.splice(0, S.hist.model.parts.length, p); }, { pos: Array.from(pl.pos), idx: Array.from(pl.idx), uv: Array.from(pl.uv), url: "data:image/png;base64," + pic.toString("base64") });
      const s0 = await state(); await openFromMenu(); await page.fill("#mc3N", "3"); await page.click("#mc3Go"); assert.ok(await waitFor(async () => (await page.evaluate(() => document.querySelectorAll("#mc3Swatches > div").length)) === 3, 15000), await txt("mc3Msg"));
      assert.ok(/Picture textures were read for “Painted plate”/.test(await dlgText()), await dlgText()); const edges = (s) => +/Colour-boundary edges: ([\d,]+)/.exec(s)[1].replace(/,/g, ""), e0 = edges(await dlgText());
      await page.check("#mc3Smooth"); await W(400); const sm = await dlgText(), m = /Colour-boundary edges: ([\d,]+) before smoothing → ([\d,]+) after/.exec(sm); assert.ok(m, sm); const b = +m[1].replace(/,/g, ""), a2 = +m[2].replace(/,/g, ""); assert.strictEqual(b, e0); assert.ok(a2 < b * 0.4, b + " → " + a2); assert.ok(/open \(/.test(sm), "a flat plate is reported open");
      assert.deepStrictEqual(await state(), s0, "nothing in the scene changed");
      const rows = await page.evaluate(() => [...document.querySelectorAll("#mc3Swatches > div")].map((d) => d.querySelector("input[type=color]").value)); for (const c of [RED, GREEN, BLUE]) assert.ok(rows.some((h) => dE([1, 3, 5].map((q) => parseInt(h.slice(q, q + 2), 16) / 255), c) < 3), "stripe colour " + hexTo(c) + " in " + rows.join());
    });
    await t("browser: a texture picture that is not a data picture (a web address) is not fetched: the flat colour is used and it says so; Esc closes; the file is not downloaded without a click", async () => {
      await closeDlg(); await page.evaluate(() => { const S = window.SyokMesh3D._state(); S.hist.model.parts[0].map = "http://127.0.0.1:1/not-fetched.png"; }); await openFromMenu(); await page.fill("#mc3N", "3"); await page.click("#mc3Go");
      assert.ok(await waitFor(async () => /could not be read, so its flat colour was used/.test(await dlgText()), 8000), await dlgText()); assert.ok(/only 1 different colour/.test(await dlgText())); await page.keyboard.press("Escape"); await W(100); assert.ok(!(await page.$("#mc3Dlg")), "Esc closes");
    });
    await t("browser: no request left this computer (only the local test server and the studio's own 3D library), no page errors, no console errors", async () => { assert.deepStrictEqual(outside, []); assert.deepStrictEqual(errors, []); });
  } finally { await br.close(); server.close(); }
  done();
  function done() { if (failed.length) { console.error(`feature-multicolor3mf: ${failed.length} failed:\n - ` + failed.join("\n - ")); process.exit(1); } console.log(`feature-multicolor3mf: all ${n} checks passed`); }
})().catch((e) => { console.error(e); process.exit(1); });
