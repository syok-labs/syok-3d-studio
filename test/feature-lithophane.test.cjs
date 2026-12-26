// 🧊 3D Studio "Lithophane (photo to 3D print)" (app/mesh3d-lithophane.js).
// Part 1 (plain Node, synthetic pictures only: gradients, checkerboards, a circle, all-white, all-black, a one-pixel-wide image): refusals in plain
//   words, luminance weights, area averaging, thickness extremes, invert and gamma, the frame, the curved shape, and the finished solid checked by
//   INDEPENDENT code in this file (every edge shared by exactly two triangles running opposite ways, no duplicate points, outward winding,
//   volume against the analytic value), plus the data-carrying op lithophane_apply (validation, undo, redo, replay).
// Part 2 (Chromium, the real Pro screen): Add menu → the dialog → a generated PNG through the file input gives the numbers → "Use this result"
//   adds ONE part → one Ctrl+Z removes it; paste; refusals; text sizes (also under the app's own shell.css when it can be found).
// Run: node test/feature-lithophane.test.cjs   (M3_ROOT=<folder holding app/> tests another copy; M3_ALL=1 lists every failure; REQUIRE_BROWSER=1 makes a missing browser a failure)
const assert = require("assert"), fs = require("fs"), path = require("path"), http = require("http"), zlib = require("zlib");
const root = process.env.M3_ROOT ? path.resolve(process.env.M3_ROOT) : path.join(__dirname, "..");
const APP = path.join(root, "app");
const C = require(path.join(APP, "mesh3d-core.js")); globalThis.SyokMesh3DCore = C;
const L = require(path.join(APP, "mesh3d-lithophane.js"));
let n = 0; const failed = [];
const t = async (name, fn) => { try { await fn(); n++; console.log(" ✓", name); } catch (e) { console.error(" ✗", name); if (!process.env.M3_ALL) throw e; console.error("   ", e && e.message ? e.message : e); failed.push(name); } };
const near = (a, b, tol, msg) => assert.ok(Math.abs(a - b) <= tol, `${msg || ""} expected ${b} ±${tol}, got ${a}`);
const relNear = (a, b, pct, msg) => assert.ok(Math.abs(a - b) <= Math.abs(b) * pct / 100, `${msg || ""} expected ${b} within ${pct}%, got ${a} (${((a - b) / b * 100).toFixed(4)}%)`);

// ---------------------------------------------------------------- synthetic pictures (RGBA Uint8ClampedArray)
function pic(w, h, f) { const px = new Uint8ClampedArray(w * h * 4); for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) { const v = f(x, y), o = (y * w + x) * 4; if (Array.isArray(v)) { px[o] = v[0]; px[o + 1] = v[1]; px[o + 2] = v[2]; px[o + 3] = v[3] === undefined ? 255 : v[3]; } else { px[o] = px[o + 1] = px[o + 2] = v; px[o + 3] = 255; } } return px; }
const solid = (w, h, g) => pic(w, h, () => g);
const gradient = (w, h) => pic(w, h, (x) => Math.round(255 * x / (w - 1)));            // black on the left → white on the right
const checker = (w, h, s) => pic(w, h, (x, y) => ((Math.floor(x / s) + Math.floor(y / s)) & 1) ? 255 : 0);
const blocks = (w, h) => pic(w, h, (x) => (x < w / 2 ? 255 : 0));                       // left half white, right half black
const circle = (w, h) => pic(w, h, (x, y) => (Math.hypot(x + 0.5 - w / 2, y + 0.5 - h / 2) < Math.min(w, h) * 0.3 ? 0 : 255));

// ---------------------------------------------------------------- independent checks of a finished mesh (not the module's own analyse)
function check(pos, idx) {
  const nt = idx.length / 3, nv = pos.length / 3, dir = new Map(); let vol = 0;
  for (let k = 0; k < nt; k++) {
    const a = idx[k * 3], b = idx[k * 3 + 1], c = idx[k * 3 + 2];
    for (const [p, q] of [[a, b], [b, c], [c, a]]) { const key = Math.min(p, q) + ":" + Math.max(p, q), e = dir.get(key) || [0, 0]; e[p < q ? 0 : 1]++; dir.set(key, e); }
    const A = a * 3, B = b * 3, D = c * 3;
    vol += (pos[A] * (pos[B + 1] * pos[D + 2] - pos[B + 2] * pos[D + 1]) - pos[A + 1] * (pos[B] * pos[D + 2] - pos[B + 2] * pos[D]) + pos[A + 2] * (pos[B] * pos[D + 1] - pos[B + 1] * pos[D])) / 6;
  }
  let notTwo = 0, sameWay = 0; for (const [, e] of dir) { if (e[0] + e[1] !== 2) notTwo++; else if (e[0] !== 1) sameWay++; }
  const seen = new Set(); let dup = 0; for (let i = 0; i < nv; i++) { const key = pos[i * 3] + "," + pos[i * 3 + 1] + "," + pos[i * 3 + 2]; if (seen.has(key)) dup++; seen.add(key); }
  let unused = 0; const used = new Uint8Array(nv); for (const v of idx) used[v] = 1; for (let i = 0; i < nv; i++) if (!used[i]) unused++;
  return { edges: dir.size, notTwo, sameWay, dup, unused, vol, tris: nt };
}
const triArea = (pos, idx, k) => { const a = idx[k * 3] * 3, b = idx[k * 3 + 1] * 3, c = idx[k * 3 + 2] * 3, ux = pos[b] - pos[a], uy = pos[b + 1] - pos[a + 1], uz = pos[b + 2] - pos[a + 2], vx = pos[c] - pos[a], vy = pos[c + 1] - pos[a + 1], vz = pos[c + 2] - pos[a + 2]; return Math.hypot(uy * vz - uz * vy, uz * vx - ux * vz, ux * vy - uy * vx) / 2; };
const solidOk = (r, label) => { const k = check(r.pos, r.idx); assert.strictEqual(k.notTwo, 0, label + ": every edge is shared by exactly two triangles (" + k.notTwo + " are not)"); assert.strictEqual(k.sameWay, 0, label + ": the two triangles on an edge run opposite ways"); assert.strictEqual(k.dup, 0, label + ": no duplicate points"); assert.strictEqual(k.unused, 0, label + ": no unused points"); assert.strictEqual(k.edges * 2, k.tris * 3, label + ": edges = 1.5 × triangles"); assert.ok(k.vol > 0, label + ": outward winding gives positive volume"); assert.strictEqual(r.stats.watertight, true, label + ": the module says watertight too"); return k; };
const mk = (px, w, h, o) => L.makeLithophane(px, w, h, o);

// ---------------------------------------------------------------- a tiny PNG writer for the browser part (no libraries)
function crc32(buf) { let c, crc = ~0 >>> 0; for (let i = 0; i < buf.length; i++) { c = (crc ^ buf[i]) & 0xff; for (let k = 0; k < 8; k++) c = c & 1 ? (c >>> 1) ^ 0xedb88320 : c >>> 1; crc = (crc >>> 8) ^ c; } return ~crc >>> 0; }
function png(w, h, px) {
  const chunk = (type, data) => { const len = Buffer.alloc(4); len.writeUInt32BE(data.length); const td = Buffer.concat([Buffer.from(type), data]), crc = Buffer.alloc(4); crc.writeUInt32BE(crc32(td)); return Buffer.concat([len, td, crc]); };
  const ihdr = Buffer.alloc(13); ihdr.writeUInt32BE(w, 0); ihdr.writeUInt32BE(h, 4); ihdr[8] = 8; ihdr[9] = 6; const raw = Buffer.alloc((w * 4 + 1) * h);
  for (let y = 0; y < h; y++) { raw[y * (w * 4 + 1)] = 0; Buffer.from(px.buffer, px.byteOffset + y * w * 4, w * 4).copy(raw, y * (w * 4 + 1) + 1); }
  return Buffer.concat([Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]), chunk("IHDR", ihdr), chunk("IDAT", zlib.deflateSync(raw)), chunk("IEND", Buffer.alloc(0))]);
}

(async () => {
  // ------------------------------------------------------------------ wiring and static facts
  await t("peekSize reads width and height from the first bytes of PNG, GIF, BMP, WebP (3 kinds) and JPEG files without decoding, and returns null for anything else", () => {
    const png = Buffer.alloc(33); Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]).copy(png, 0); png.writeUInt32BE(13, 8); png.write("IHDR", 12, "ascii"); png.writeUInt32BE(1234, 16); png.writeUInt32BE(567, 20); assert.deepStrictEqual(L.peekSize(png), { w: 1234, h: 567 });
    const gif = Buffer.alloc(13); gif.write("GIF89a", 0, "ascii"); gif.writeUInt16LE(320, 6); gif.writeUInt16LE(200, 8); assert.deepStrictEqual(L.peekSize(gif), { w: 320, h: 200 });
    const bmp = Buffer.alloc(30); bmp.write("BM", 0, "ascii"); bmp.writeUInt32LE(640, 18); bmp.writeInt32LE(-480, 22); assert.deepStrictEqual(L.peekSize(bmp), { w: 640, h: 480 });
    const web = (kind) => { const b = Buffer.alloc(40); b.write("RIFF", 0, "ascii"); b.write("WEBP", 8, "ascii"); b.write(kind, 12, "ascii"); return b; };
    const x = web("VP8X"); x.writeUIntLE(1999, 24, 3); x.writeUIntLE(999, 27, 3); assert.deepStrictEqual(L.peekSize(x), { w: 2000, h: 1000 });
    const l = web("VP8L"); l.writeUInt32LE((799) | (599 << 14), 21); assert.deepStrictEqual(L.peekSize(l), { w: 800, h: 600 });
    const y = web("VP8 "); y.writeUInt16LE(1024, 26); y.writeUInt16LE(768, 28); assert.deepStrictEqual(L.peekSize(y), { w: 1024, h: 768 });
    const jpg = Buffer.concat([Buffer.from([0xff, 0xd8, 0xff, 0xe1, 0x00, 0x08, 1, 2, 3, 4, 5, 6]), Buffer.from([0xff, 0xc0, 0x00, 0x11, 8, 0x0b, 0xb8, 0x07, 0xd0, 3, 1, 0x22, 0, 2, 0x11, 1, 3, 0x11, 1])]); assert.deepStrictEqual(L.peekSize(jpg), { w: 2000, h: 3000 });
    assert.strictEqual(L.peekSize(Buffer.from("hello world, not a picture at all")), null); assert.strictEqual(L.peekSize(Buffer.alloc(0)), null);
  });
  await t("wiring: mesh3d.js lists mesh3d-lithophane.js after mesh3d-core's extension loader (mesh3d-ext.js) and before mesh3d-pro.js; header says written for this studio, MIT; the op is registered and marked INTERNAL", () => {
    const m = fs.readFileSync(path.join(APP, "mesh3d.js"), "utf8"), a = m.indexOf('"mesh3d-ext.js"'), b = m.indexOf('"mesh3d-lithophane.js"'), c = m.indexOf('"mesh3d-pro.js"'); assert.ok(a > 0 && b > a && c > b, [a, b, c].join(","));
    const src = fs.readFileSync(path.join(APP, "mesh3d-lithophane.js"), "utf8"); assert.ok(/Written for this studio, MIT licence/.test(src) && /Clean-room/.test(src));
    assert.ok(C.OPS.lithophane_apply && /INTERNAL/.test(C.OPS.lithophane_apply.doc) && L.OP === "lithophane_apply");
  });
  await t("static: no network calls, no keys, no addresses, emails or private folder paths in the feature file; every UI font size in it is at most 15px (13px body, 15px heading, 12px notes)", () => {
    const src = fs.readFileSync(path.join(APP, "mesh3d-lithophane.js"), "utf8");
    assert.ok(!/\bfetch\s*\(|XMLHttpRequest|WebSocket|sendBeacon|importScripts|new Worker|https?:\/\/|api[_-]?key|secret|token|password/i.test(src), "no network, keys or secrets");
    assert.ok(!/\bsyok-ai\.com\b|@[a-z0-9-]+\.[a-z]{2,}|\/home\/|\/Users\//i.test(src), "no addresses, emails or private folder paths");
    const sizes = [...src.matchAll(/font-size:\s*([\d.]+)px/g)].map((m) => +m[1]); assert.ok(sizes.length >= 4 && Math.max(...sizes) <= 15 && sizes.filter((s) => s > 13.5).length === 1, "sizes " + sizes.join(","));
  });

  // ------------------------------------------------------------------ refusals in plain words
  await t("refused pictures: a one-pixel-wide image, a one-pixel-high image, no size, over 30 megapixels, too long and thin, wrong data length — each in plain words; 6000 × 5000 (exactly 30 MP) is allowed", () => {
    for (const [w, h] of [[1, 50], [50, 1], [1, 1]]) { const why = L.refuseImage(solid(w, h, 200), w, h); assert.ok(/at least 2 × 2 pixels/.test(why), why); assert.throws(() => mk(solid(w, h, 200), w, h), /at least 2 × 2 pixels/); }
    assert.ok(/no size/.test(L.refuseImage(new Uint8ClampedArray(0), 0, 0))); assert.ok(/no size/.test(L.refuseImage(new Uint8ClampedArray(0), 2.5, 4)));
    const big = L.refuseImage(new Uint8ClampedArray(16), 6000, 5001); assert.ok(/30 megapixels are refused/.test(big) && /30\.0 megapixels/.test(big), big); assert.strictEqual(L.refuseImage(undefined, 6000, 5000), null); assert.ok(/over 30 megapixels/i.test(L.refuseImage(undefined, 8000, 8000)));
    assert.ok(/too long and thin/.test(L.refuseImage(undefined, 1100, 100))); assert.strictEqual(L.refuseImage(undefined, 1000, 100), null);
    assert.ok(/does not match its size/.test(L.refuseImage(new Uint8ClampedArray(10), 4, 4))); assert.ok(/does not match its size/.test(L.refuseImage(null, 4, 4)));
    assert.throws(() => mk(solid(8000, 1, 0), 8000, 1), /thin|at least 2/); // refused before any work is done
  });
  await t("refused settings: width, thinnest, thickest, detail (below, above, not whole), frame, gamma, shape, curve radius (too small, wraps more than 330°), not-a-number — each says what to change; the defaults pass", () => {
    assert.strictEqual(L.settingsProblem({}), null); assert.strictEqual(L.settingsProblem(undefined), null);
    const bad = [[{ widthMm: 5 }, /Width must be/], [{ widthMm: 401 }, /Width must be/], [{ thinMm: 0.1 }, /at least 0\.2 mm/], [{ thickMm: 25 }, /at most 20 mm/], [{ thinMm: 2, thickMm: 2.05 }, /0\.1 mm thicker/], [{ thickMm: 0.5, thinMm: 0.8 }, /thicker than the thinnest/],
      [{ detail: 99 }, /100 to 500/], [{ detail: 501 }, /100 to 500/], [{ detail: 150.5 }, /whole number/], [{ borderMm: -1 }, /frame width/], [{ borderMm: 51 }, /frame width/], [{ gamma: 0.1 }, /gamma/], [{ gamma: 3.5 }, /gamma/],
      [{ shape: "sphere" }, /flat or curved/], [{ shape: "curved", radiusMm: 2 }, /at least 5 mm/], [{ shape: "curved", radiusMm: 10, widthMm: 100 }, /more than 330°/], [{ widthMm: NaN }, /not a number/], [{ detail: "300" }, /not a number/], [{ invert: 1 }, /on or off/]];
    for (const [o, re] of bad) { const why = L.settingsProblem(o); assert.ok(why && re.test(why), JSON.stringify(o) + " → " + why); assert.throws(() => mk(solid(10, 10, 100), 10, 10, o), re); }
    assert.strictEqual(L.settingsProblem({ shape: "curved", radiusMm: 20, widthMm: 100 }), null, "a 286° wrap is allowed");
  });

  // ------------------------------------------------------------------ greyscale and resampling
  await t("grey: standard luminance weights (0.2126 red, 0.7152 green, 0.0722 blue); white = 1, black = 0; transparent pixels count as white", () => {
    const one = (rgb) => L.greyGrid(pic(4, 4, () => rgb), 4, 4, 2, 2);
    near(one([255, 0, 0])[0], 0.2126, 1e-6); near(one([0, 255, 0])[0], 0.7152, 1e-6); near(one([0, 0, 255])[0], 0.0722, 1e-6); near(one([255, 255, 255])[0], 1, 1e-9); near(one([0, 0, 0])[0], 0, 1e-9);
    near(one([10, 20, 30, 0])[0], 1, 1e-9, "fully transparent"); near(one([0, 0, 0, 128])[0], 1 - 128 / 255, 1e-6, "half transparent black");
  });
  await t("area averaging: a one-pixel checkerboard resamples to mid-grey everywhere (skipping pixels would give black or white); the average brightness is kept for a circle picture too", () => {
    const w = 400, g = L.greyGrid(checker(w, w, 1), w, w, 100, 100); let mn = 1, mx = 0; for (const v of g) { if (v < mn) mn = v; if (v > mx) mx = v; } assert.ok(mn > 0.47 && mx < 0.53, `range ${mn}..${mx}`);
    const cw = 333, ch = 211, src = circle(cw, ch); let s = 0; for (let i = 0; i < cw * ch; i++) s += src[i * 4] / 255; const mean = s / (cw * ch); const g2 = L.greyGrid(src, cw, ch, 97, 62); let m2 = 0; for (const v of g2) m2 += v; relNear(m2 / g2.length, mean, 2, "mean brightness of the circle"); 
    // every source pixel counts: one white pixel in a black field raises the grid total by about one pixel's share
    const px = pic(60, 60, (x, y) => (x === 31 && y === 17 ? 255 : 0)), gg = L.greyGrid(px, 60, 60, 20, 20); let tot = 0; for (const v of gg) tot += v; const pitch = 60 / 19; relNear(tot, 1 / (pitch * pitch), 1, "a single bright pixel adds exactly its share of one grid box (1 / pitch²)");
  });
  await t("grid size: the longer side gets the detail points, the other follows the picture shape; a small picture lowers the detail to its own pixels", () => {
    assert.deepStrictEqual(L.gridSize(4000, 3000, 300), { nx: 300, ny: 225 }); assert.deepStrictEqual(L.gridSize(3000, 4000, 300), { nx: 225, ny: 300 }); assert.deepStrictEqual(L.gridSize(500, 500, 100), { nx: 100, ny: 100 }); assert.deepStrictEqual(L.gridSize(50, 40, 300), { nx: 50, ny: 40 }); assert.deepStrictEqual(L.gridSize(2, 2, 300), { nx: 2, ny: 2 });
    const r = mk(gradient(50, 40), 50, 40, {}); assert.ok(r.stats.notes.some((x) => /only 50 × 40 pixels/.test(x)), r.stats.notes.join("|"));
  });

  // ------------------------------------------------------------------ brightness → thickness
  await t("thickness rule: white is the thinnest, black the thickest, mid-grey in between exactly as thick − (thick − thin) × brightness; picture orientation: the TOP of the picture is the top (y up) of the plate", () => {
    const o = { thinMm: 0.8, thickMm: 3.2 }; const t1 = L.thicknessGrid(Float32Array.from([1, 0, 0.5]), o); near(t1[0], 0.8, 1e-6); near(t1[1], 3.2, 1e-6); near(t1[2], 2.0, 1e-6);
    const top = pic(20, 20, (x, y) => (y < 10 ? 255 : 0)); const r = mk(top, 20, 20, { detail: 100 }); const NXs = r.meta.NX; const z = (i, j) => r.pos[(j * NXs + i) * 3 + 2];
    near(z(5, r.meta.NY - 2), 0.8, 1e-5, "white upper half → thin at the top"); near(z(5, 1), 3.2, 1e-5, "black lower half → thick at the bottom");
  });
  await t("thickness extremes are honoured: a white|black picture gives exactly the thinnest and the thickest (several settings); a gradient never goes outside them", () => {
    for (const [thin, thick] of [[0.8, 3.2], [0.4, 5], [1.5, 1.7]]) { const r = mk(blocks(40, 30), 40, 30, { thinMm: thin, thickMm: thick }); near(r.stats.thinnestMm, thin, 1e-5); near(r.stats.thickestMm, thick, 1e-5); let zmin = 9, zmax = -9; for (let i = 0; i < r.meta.NX * r.meta.NY; i++) { const z = r.pos[i * 3 + 2]; if (z < zmin) zmin = z; if (z > zmax) zmax = z; } near(zmin, thin, 1e-5, "lowest top point"); near(zmax, thick, 1e-5, "highest top point"); solidOk(r, "blocks " + thin + "/" + thick); }
    const g = mk(gradient(300, 200), 300, 200, {}); assert.ok(g.stats.thinnestMm >= 0.8 - 1e-6 && g.stats.thickestMm <= 3.2 + 1e-6); near(g.stats.thinnestMm, 0.8, 0.02); near(g.stats.thickestMm, 3.2, 0.02);
  });
  await t("invert swaps bright and dark; gamma above 1 makes mid-tones thicker, below 1 thinner, white and black stay put", () => {
    const a = mk(blocks(40, 30), 40, 30, {}), b = mk(blocks(40, 30), 40, 30, { invert: true }), NXs = a.meta.NX, row = 15, zA = (i) => a.pos[(row * NXs + i) * 3 + 2], zB = (i) => b.pos[(row * NXs + i) * 3 + 2];
    near(zA(2), 0.8, 1e-5); near(zA(NXs - 3), 3.2, 1e-5); near(zB(2), 3.2, 1e-5); near(zB(NXs - 3), 0.8, 1e-5);
    const grey = solid(20, 20, 128), b0 = 128 / 255; const th = (gm) => mk(grey, 20, 20, { gamma: gm }).stats.thinnestMm; near(th(1), 3.2 - 2.4 * b0, 1e-5); near(th(2), 3.2 - 2.4 * b0 * b0, 1e-5); near(th(0.5), 3.2 - 2.4 * Math.sqrt(b0), 1e-5); assert.ok(th(2) > th(1) && th(1) > th(0.5));
    near(mk(solid(10, 10, 255), 10, 10, { gamma: 2.2 }).stats.thinnestMm, 0.8, 1e-6); near(mk(solid(10, 10, 0), 10, 10, { gamma: 0.4 }).stats.thickestMm, 3.2, 1e-6);
  });

  // ------------------------------------------------------------------ the solid
  await t("all-white picture: a solid slab at the thinnest thickness; volume equals width × height × thickness within 0.5% (here exactly); closed, welded, outward", () => {
    const r = mk(solid(80, 60, 255), 80, 60, { widthMm: 100 }), k = solidOk(r, "white"); near(r.stats.thinnestMm, 0.8, 1e-6); near(r.stats.thickestMm, 0.8, 1e-6); relNear(k.vol, 100 * 75 * 0.8, 0.5, "volume"); relNear(r.stats.volumeMm3, k.vol, 0.001, "the module's volume agrees with the independent one");
    near(r.stats.widthMm, 100, 1e-9); near(r.stats.heightMm, 75, 1e-9); near(r.stats.boxMm[2], 0.8, 1e-5);
  });
  await t("all-black picture: a slab at the thickest thickness; volume = width × height × 3.2 (also at 150 × 20 mm, portrait and landscape)", () => {
    for (const [w, h, W] of [[60, 60, 100], [90, 30, 150], [30, 90, 20]]) { const r = mk(solid(w, h, 0), w, h, { widthMm: W }), k = solidOk(r, "black " + w + "x" + h); relNear(k.vol, W * (W * h / w) * 3.2, 0.5, "volume " + w + "x" + h); }
  });
  await t("flat grey picture: the volume equals the analytic value within 0.5% for many greys, sizes and thicknesses", () => {
    let worst = 0; for (const g of [1, 50, 128, 200, 254]) for (const [w, h, W, thin, thick] of [[100, 100, 100, 0.8, 3.2], [120, 80, 60, 0.4, 2.6], [64, 200, 45, 1, 4]]) {
      const r = mk(solid(w, h, g), w, h, { widthMm: W, thinMm: thin, thickMm: thick }), tt = thick - (thick - thin) * (g / 255), want = W * (W * h / w) * tt, got = check(r.pos, r.idx).vol; worst = Math.max(worst, Math.abs(got - want) / want * 100); relNear(got, want, 0.5, `grey ${g} ${w}x${h}`); solidOk(r, "grey " + g);
    } console.log("    worst volume error over 15 flat greys: " + worst.toExponential(2) + " %");
  });
  await t("the solid is watertight for every kind of picture and setting: gradient, 1-px and 8-px checkerboards, circle, portrait, tiny 2 × 2, with frame, curved, curved with frame, inverted, gamma, detail 100 and 500", () => {
    const cases = [["gradient", gradient(120, 90), 120, 90, {}], ["checker 1px", checker(200, 200, 1), 200, 200, { detail: 150 }], ["checker 8px", checker(160, 160, 8), 160, 160, { detail: 100 }], ["circle", circle(150, 100), 150, 100, {}], ["portrait", gradient(60, 200), 60, 200, {}], ["2x2", pic(2, 2, (x, y) => (x + y) * 100), 2, 2, {}],
      ["frame", circle(100, 80), 100, 80, { borderMm: 6 }], ["curved", gradient(100, 70), 100, 70, { shape: "curved", radiusMm: 55 }], ["curved+frame", circle(100, 70), 100, 70, { shape: "curved", radiusMm: 60, borderMm: 4 }], ["inverted", circle(90, 90), 90, 90, { invert: true, gamma: 1.7 }],
      ["detail 100", gradient(500, 300), 500, 300, { detail: 100 }], ["detail 500", gradient(700, 500), 700, 500, { detail: 500 }], ["tiny frame", gradient(50, 50), 50, 50, { borderMm: 0.3 }], ["frame 1.4 pitch", gradient(50, 50), 50, 50, { borderMm: 100 / 49 * 1.4 }], ["thin tall", gradient(30, 300), 30, 300, {}]];
    for (const [name, px, w, h, o] of cases) solidOk(mk(px, w, h, o), name);
  });
  await t("triangle count: the top surface has 2 × (points across − 1) × (points up − 1) triangles; more detail means more triangles (100 → 500 is about 25× the top triangles); the flat back and the walls stay small", () => {
    const a = mk(gradient(600, 400), 600, 400, { detail: 100 }), b = mk(gradient(600, 400), 600, 400, { detail: 500 });
    assert.strictEqual(a.stats.counts.top, 2 * (a.nx - 1) * (a.ny - 1)); assert.strictEqual(b.stats.counts.top, 2 * (b.nx - 1) * (b.ny - 1)); assert.strictEqual(a.nx, 100); assert.strictEqual(b.nx, 500); assert.ok(b.stats.counts.top / a.stats.counts.top > 22 && b.stats.counts.top / a.stats.counts.top < 28, String(b.stats.counts.top / a.stats.counts.top));
    assert.ok(b.stats.counts.bottom < 2000 && b.stats.counts.walls < 2500, JSON.stringify(b.stats.counts)); assert.strictEqual(a.stats.counts.top + a.stats.counts.bottom + a.stats.counts.walls, a.stats.triangles);
  });
  await t("winding is outward everywhere on a flat plate: every top triangle faces +z, every back triangle faces −z, every side-wall triangle faces away from the middle", () => {
    const r = mk(solid(60, 40, 128), 60, 40, { detail: 100 }), { top, bottom } = r.stats.counts, nt = r.idx.length / 3; let cx = 0, cy = 0, cz = 0, nv = r.pos.length / 3; for (let i = 0; i < nv; i++) { cx += r.pos[i * 3]; cy += r.pos[i * 3 + 1]; cz += r.pos[i * 3 + 2]; } cx /= nv; cy /= nv; cz /= nv;
    for (let k = 0; k < nt; k++) { const a = r.idx[k * 3] * 3, b = r.idx[k * 3 + 1] * 3, c = r.idx[k * 3 + 2] * 3, ux = r.pos[b] - r.pos[a], uy = r.pos[b + 1] - r.pos[a + 1], uz = r.pos[b + 2] - r.pos[a + 2], vx = r.pos[c] - r.pos[a], vy = r.pos[c + 1] - r.pos[a + 1], vz = r.pos[c + 2] - r.pos[a + 2];
      const nx = uy * vz - uz * vy, ny = uz * vx - ux * vz, nz = ux * vy - uy * vx, mx = (r.pos[a] + r.pos[b] + r.pos[c]) / 3 - cx, my = (r.pos[a + 1] + r.pos[b + 1] + r.pos[c + 1]) / 3 - cy, mz = (r.pos[a + 2] + r.pos[b + 2] + r.pos[c + 2]) / 3 - cz;
      if (k < top) assert.ok(nz > 0, "top " + k); else if (k < top + bottom) assert.ok(nz < 0, "back " + k); else assert.ok(nx * mx + ny * my + nz * mz > 0, "wall " + k); }
  });
  await t("no duplicate points and nothing loose: points are all different places, all used (also with a frame and with the curve)", () => {
    for (const o of [{}, { borderMm: 5 }, { shape: "curved", radiusMm: 50, borderMm: 2 }]) { const k = check(...(() => { const r = mk(gradient(80, 60), 80, 60, o); return [r.pos, r.idx]; })()); assert.strictEqual(k.dup, 0); assert.strictEqual(k.unused, 0); }
  });
  await t("a circle picture: the thick disc has the right area (within 3%), thin outside, thick centre; the plate keeps the picture's shape", () => {
    const w = 300, h = 300, r = mk(circle(w, h), w, h, { widthMm: 90, detail: 300 }); solidOk(r, "circle"); const cell = (90 / (r.nx - 1)) ** 2; let thickCount = 0; for (const v of r.thick) if (v > 2) thickCount++;
    relNear(thickCount * cell, Math.PI * (0.3 * 90) ** 2, 3, "disc area"); near(r.thick[Math.floor(r.ny / 2) * r.nx + Math.floor(r.nx / 2)], 3.2, 1e-5); near(r.thick[0], 0.8, 1e-5);
  });

  // ------------------------------------------------------------------ the frame
  await t("frame: width 5 mm adds exactly 5 mm on every side; the frame is as thick as the thickest part + 0.4 mm; the picture inside is unchanged; frame 0 = none", () => {
    const px = gradient(100, 60), a = mk(px, 100, 60, { detail: 100 }), b = mk(px, 100, 60, { detail: 100, borderMm: 5 }); solidOk(b, "frame");
    near(a.stats.widthMm, 100, 1e-9); near(b.stats.widthMm, 110, 1e-9); near(b.stats.heightMm, a.stats.heightMm + 10, 1e-9); near(b.stats.frameThicknessMm, 3.6, 1e-6); near(b.stats.boxMm[2], 3.6, 1e-5); assert.strictEqual(a.stats.frameThicknessMm, 0); near(a.stats.boxMm[2], 3.2, 1e-5);
    let xmin = 9e9, xmax = -9e9, ymin = 9e9, ymax = -9e9; for (let i = 0; i < b.pos.length; i += 3) { xmin = Math.min(xmin, b.pos[i]); xmax = Math.max(xmax, b.pos[i]); ymin = Math.min(ymin, b.pos[i + 1]); ymax = Math.max(ymax, b.pos[i + 1]); } near(xmax - xmin, 110, 1e-4); near(ymax - ymin, b.stats.heightMm, 1e-4);
    const NX = b.meta.NX, NY = b.meta.NY, zAt = (i, j) => b.pos[(j * NX + i) * 3 + 2]; for (let i = 0; i < NX; i++) { near(zAt(i, 0), 3.6, 1e-5); near(zAt(i, NY - 1), 3.6, 1e-5); } for (let j = 0; j < NY; j++) { near(zAt(0, j), 3.6, 1e-5); near(zAt(NX - 1, j), 3.6, 1e-5); }
    const offs = (NX - a.meta.NX) / 2; for (let j = 0; j < a.meta.NY; j += 7) for (let i = 0; i < a.meta.NX; i += 5) near(zAt(i + offs, j + offs), a.pos[(j * a.meta.NX + i) * 3 + 2], 1e-6, "picture point " + i + "," + j);
    assert.ok(b.stats.volumeMm3 > a.stats.volumeMm3);
  });

  // ------------------------------------------------------------------ the curved shape
  await t("curved shape: the flat back becomes the inside of a cylinder of the chosen radius, keeps its area (width × height, within 0.1%), the outer face is thickness further out; the solid stays closed", () => {
    for (const [R, W, border] of [[60, 100, 0], [40, 80, 3], [120, 100, 0]]) {
      const w = 160, h = 100, r = mk(gradient(w, h), w, h, { widthMm: W, shape: "curved", radiusMm: R, borderMm: border, detail: 200 }); solidOk(r, "curved R" + R);
      const { top, bottom } = r.stats.counts; let area = 0; for (let k = top; k < top + bottom; k++) area += triArea(r.pos, r.idx, k); relNear(area, r.stats.widthMm * r.stats.heightMm, 0.1, "back area R" + R); relNear(r.stats.backAreaMm2, area, 0.001);
      const nTop = r.meta.NX * r.meta.NY; for (let i = nTop; i < r.pos.length / 3; i++) near(Math.hypot(r.pos[i * 3], r.pos[i * 3 + 2] + R), R, 1e-3, "back point on the cylinder");
      for (let i = 0; i < nTop; i += 37) { const rad = Math.hypot(r.pos[i * 3], r.pos[i * 3 + 2] + R); assert.ok(rad >= R + 0.8 - 1e-3 && rad <= R + 3.6 + 1e-3, "top point radius " + rad); }
      assert.ok(r.stats.boxMm[2] > 3.2, "a curved plate is deeper than it is thick"); assert.ok(r.stats.boxMm[0] < r.stats.widthMm, "and narrower than its unrolled width");
    }
  });
  await t("curved shape volume equals the analytic value for a flat grey picture (height × angle × ((R + t)² − R²) / 2) within 0.5%", () => {
    for (const [R, W, g] of [[50, 100, 100], [80, 90, 30], [30, 100, 220]]) { const w = 120, h = 60, r = mk(solid(w, h, g), w, h, { widthMm: W, shape: "curved", radiusMm: R, detail: 300 }), tt = 3.2 - 2.4 * g / 255, H = W * h / w, want = H * (W / R) * ((R + tt) ** 2 - R * R) / 2; relNear(check(r.pos, r.idx).vol, want, 0.5, `R ${R} grey ${g}`); }
  });

  // ------------------------------------------------------------------ determinism and scale
  await t("same picture and settings give byte-identical geometry; a 24-megapixel picture is downsized by averaging (fast, correct mean) and the numbers still hold", () => {
    const px = circle(120, 90), a = mk(px, 120, 90, { gamma: 1.3 }), b = mk(px, 120, 90, { gamma: 1.3 }); assert.ok(Buffer.from(a.pos.buffer).equals(Buffer.from(b.pos.buffer)) && Buffer.from(a.idx.buffer).equals(Buffer.from(b.idx.buffer)));
    const W = 6000, H = 4000, big = new Uint8ClampedArray(W * H * 4); for (let y = 0; y < H; y++) for (let x = 0; x < W; x++) { const o = (y * W + x) * 4, v = x < W / 2 ? 255 : 0; big[o] = big[o + 1] = big[o + 2] = v; big[o + 3] = 255; }
    const t0 = Date.now(), r = mk(big, W, H, { detail: 300 }), ms = Date.now() - t0; console.log("    24 MP picture → " + r.stats.triangles + " triangles in " + ms + " ms"); assert.ok(ms < 20000, "took " + ms); solidOk(r, "24 MP"); assert.strictEqual(r.nx, 300); near(r.stats.thinnestMm, 0.8, 1e-5); near(r.stats.thickestMm, 3.2, 1e-5);
  });

  // ------------------------------------------------------------------ the op
  const enc = (a) => Buffer.from(a.buffer, a.byteOffset, a.byteLength).toString("base64"), same = (a, b) => Buffer.from(a.buffer, a.byteOffset, a.byteLength).equals(Buffer.from(b.buffer, b.byteOffset, b.byteLength));
  const baseModel = () => ({ parts: [C.newPart("base", ...(() => { const g = C.boxGeom(20, 10, 20); return [g.pos, g.idx]; })())] });
  await t("op lithophane_apply: adds exactly ONE new part with the finished geometry moved by x, y, z; the other part and the input model are untouched; the part is a closed solid; validateOps accepts it", () => {
    const r = mk(gradient(60, 40), 60, 40, {}), op = L.encodeOp(r, "Lithophane", { x: 10, y: 5, z: -3 }), model = baseModel(), before = model.parts[0].pos.slice();
    assert.deepStrictEqual(C.validateOps([op], model), []); const out = C.applyOp(model, op); assert.strictEqual(out.parts.length, 2); assert.strictEqual(out.parts[1].name, "Lithophane"); assert.ok(same(model.parts[0].pos, before) && model.parts.length === 1, "input model untouched"); assert.ok(same(out.parts[0].pos, before));
    const p = out.parts[1]; assert.ok(same(p.idx, r.idx)); for (let i = 0; i < r.pos.length; i += 3) { assert.strictEqual(p.pos[i], Math.fround(r.pos[i] + 10)); assert.strictEqual(p.pos[i + 1], Math.fround(r.pos[i + 1] + 5)); assert.strictEqual(p.pos[i + 2], Math.fround(r.pos[i + 2] - 3)); }
    const k = check(p.pos, p.idx); assert.strictEqual(k.notTwo, 0); assert.strictEqual(k.dup, 0); assert.ok(k.vol > 0);
    const twice = C.applyOp(out, op); assert.strictEqual(twice.parts.length, 3); assert.notStrictEqual(twice.parts[2].name, twice.parts[1].name, "a second lithophane gets its own name");
  });
  await t("op through the studio's history: apply, one undo removes the part, redo brings back the same bytes, a replay of the saved op list gives the same bytes", () => {
    const r = mk(circle(60, 60), 60, 60, {}), op = L.encodeOp(r, "Lithophane", { x: 0, y: 0, z: 0 }), model = baseModel(), h = C.makeHistory(model); h.apply([op]); const after = h.model.parts[1];
    assert.strictEqual(h.model.parts.length, 2); h.undo(); assert.strictEqual(h.model.parts.length, 1, "one undo removes it"); h.redo(); assert.ok(same(h.model.parts[1].pos, after.pos) && same(h.model.parts[1].idx, after.idx)); let rep = model; for (const o of h.ops) rep = C.applyOp(rep, o); assert.ok(same(rep.parts[1].pos, after.pos)); assert.strictEqual(h.ops.length, 1);
  });
  await t("op refuses in plain words: bad base64, wrong lengths, a point that is not a number, a triangle using a missing point, too much data, missing data — the model is left alone", () => {
    const r = mk(gradient(30, 30), 30, 30, {}), good = L.encodeOp(r, "x", {}), model = baseModel(), fail = (over, re) => assert.throws(() => C.applyOp(model, Object.assign({}, good, over)), re);
    fail({ pos: "!!not base64!!" }, /not valid base64/); fail({ pos: Buffer.from([1, 2, 3]).toString("base64") }, /bad data length/); fail({ idx: enc(new Uint32Array(4)) }, /bad triangle data/); fail({ pos: enc(new Float32Array(6)) }, /bad point data/);
    const pz = Float32Array.from(r.pos); pz[7] = NaN; fail({ pos: enc(pz) }, /not a number/); const bi = Uint32Array.from(r.idx); bi[5] = 99999999; fail({ idx: enc(bi) }, /does not exist/);
    fail({ pos: enc(new Float32Array(3 * 700001)), idx: enc(new Uint32Array(3)) }, /too big/); assert.ok(C.validateOps([{ op: "lithophane_apply" }], model).length > 0, "missing data is refused by validation"); assert.strictEqual(model.parts.length, 1);
  });

  // ------------------------------------------------------------------ Part 2: Chromium
  let chromium; try { ({ chromium } = require("playwright")); } catch { if (process.env.REQUIRE_BROWSER) throw new Error("REQUIRE_BROWSER is set but Playwright is not installed"); console.log("feature-lithophane browser tests: skipped (Playwright is not installed here)"); return done(); }
  let br; try { br = await chromium.launch({ args: ["--use-gl=angle", "--use-angle=swiftshader", "--enable-unsafe-swiftshader", "--ignore-gpu-blocklist"] }); } catch (e) { if (process.env.REQUIRE_BROWSER) throw e; console.log("feature-lithophane browser tests: skipped (no browser: " + String(e.message).split("\n")[0] + ")"); return done(); }
  const SHELL_DIR = [process.env.M3_SHELL_DIR, path.join(root, "app")].filter(Boolean).find((d) => fs.existsSync(path.join(d, "shell.css")));
  const IMPORTMAP = `<script type="importmap">{"imports":{"three":"https://cdn.jsdelivr.net/npm/three@0.186.1/build/three.module.js","three/addons/":"https://cdn.jsdelivr.net/npm/three@0.186.1/examples/jsm/"}}</script>`;
  const html = `<!doctype html><html lang="en" ${SHELL_DIR ? 'class="sx-on" data-theme="dark"' : ""}><head><meta charset="utf-8">${IMPORTMAP}<style>body{margin:0;background:#07050E;color:#eee;font:13px system-ui}.sheet{visibility:hidden}.sheet.open{visibility:visible}</style></head><body>
<aside id="sheet-mesh" class="sheet wide open"><div id="m3Root"></div></aside><script src="/app/mesh3d-core.js"></script><script src="/app/mesh3d.js"></script>
<script>window.SyokMesh3D.init({ api: async () => ({ text: "{}" }), openSheet() {}, showToast() {}, workerUrl: () => location.origin + "/worker" }); window.SyokMesh3D.onOpen();</script>${SHELL_DIR ? '<link rel="stylesheet" href="/app/shell.css">' : ""}</body></html>`;
  const server = http.createServer((req, res) => { const u = decodeURIComponent(req.url.split("?")[0]); if (u === "/") { res.setHeader("Content-Type", "text/html"); return res.end(html); } let f = path.join(root, u); if (u === "/app/shell.css" && SHELL_DIR && !fs.existsSync(f)) f = path.join(SHELL_DIR, "shell.css"); if (fs.existsSync(f) && fs.statSync(f).isFile()) { res.setHeader("Content-Type", f.endsWith(".css") ? "text/css" : f.endsWith(".wasm") ? "application/wasm" : "text/javascript"); return fs.createReadStream(f).pipe(res); } res.statusCode = 404; res.end("no"); });
  await new Promise((r) => server.listen(0, "127.0.0.1", r));
  try {
    const page = await (await br.newContext({ viewport: { width: 1360, height: 900 } })).newPage(), errors = []; page.on("pageerror", (e) => errors.push(e.message)); page.on("console", (m) => { if (m.type() === "error" && !/net::ERR|Failed to load resource/.test(m.text())) errors.push("console: " + m.text()); });
    await page.goto(`http://127.0.0.1:${server.address().port}/`); const W = (ms) => page.waitForTimeout(ms);
    await page.waitForFunction(() => window.SyokMesh3DPro && window.SyokMesh3DPro.layout && document.querySelector("#m3Pro"), null, { timeout: 90000 });
    await page.click('#m3Side .m3p-tile[data-act="new"]'); await page.waitForFunction(() => document.querySelector("#m3View canvas"), null, { timeout: 90000 }); await W(400);
    const parts = () => page.evaluate(() => window.SyokMesh3D._state().hist.model.parts.map((p) => p.name)), opsList = () => page.evaluate(() => window.SyokMesh3D._state().hist.ops.map((o) => o.op));
    const dlg = () => page.evaluate(() => (document.getElementById("lithoDlg") || { innerText: "" }).innerText), msgText = () => page.evaluate(() => (document.getElementById("lithoMsg") || { textContent: "" }).textContent);
    const waitMsg = async (re, ms) => { for (let i = 0; i < ms / 100; i++) { if (re.test(await msgText())) return true; await W(100); } return false; };
    const openFromMenu = async () => { await page.click('.m3p-mb[data-menu="Add"]'); await page.click('.m3p-it[data-act="ext:lithophane"]'); await page.waitForSelector("#lithoDlg", { timeout: 5000 }); };
    const closeDlg = async () => { if (await page.$("#lithoDlg")) await page.click("#lithoClose"); };

    await t("browser: Add menu lists “🖼 Lithophane (photo to 3D print)…”; clicking it opens the dialog with a file input, the settings, and the honest limits", async () => {
      const items = await page.evaluate(() => { document.querySelector('.m3p-mb[data-menu="Add"]').click(); const l = [...document.querySelectorAll('.m3p-it[data-act^="ext:"]')].map((b) => b.textContent); document.querySelector('.m3p-mb[data-menu="Add"]').click(); return l; }); assert.ok(items.some((x) => /🖼 Lithophane \(photo to 3D print\)…/.test(x)), items.join("|"));
      await openFromMenu(); const txt = await dlg(); for (const re of [/Width \(mm\)/, /Thinnest/, /Thickest/, /Detail/, /Frame width/, /Contrast curve \(gamma\)/, /Invert/, /Shape/, /Curve radius/, /nothing is uploaded/, /Very large pictures are downsized/, /over 30 megapixels are refused/, /white light behind it and a light-coloured print material/]) assert.ok(re.test(txt), String(re) + " in: " + txt);
      assert.ok(await page.evaluate(() => { const f = document.getElementById("lithoFile"); return f && f.type === "file" && /image/.test(f.accept); }), "file input"); assert.strictEqual(await page.evaluate(() => document.querySelectorAll("#lithoDlg").length), 1);
      await page.evaluate(() => document.querySelector('.m3p-mb[data-menu="Add"]').click()); await page.evaluate(() => { document.querySelector('.m3p-mb[data-menu="Add"]').click(); }); await page.evaluate(() => window.SyokMesh3DExt.acts["lithophane"](window.SyokMesh3D.api(), { needModel: () => window.SyokMesh3D.api() })); assert.strictEqual(await page.evaluate(() => document.querySelectorAll("#lithoDlg").length), 1, "a second open does not stack dialogs");
    });
    await t("browser: every text in the dialog is at most 13.5px (heading 15px)" + (SHELL_DIR ? ", also with the app's own shell.css (sx-on)" : " (shell.css not found here: checked without it)"), async () => {
      if (SHELL_DIR) assert.ok(await page.evaluate(() => document.documentElement.classList.contains("sx-on") && [...document.styleSheets].some((s) => /shell\.css$/.test(s.href || ""))), "the shell look is on");
      const sizes = await page.evaluate(() => [...document.querySelectorAll("#lithoDlg *")].filter((e) => e.childNodes.length && [...e.childNodes].some((c) => c.nodeType === 3 && c.textContent.trim()) || /^(INPUT|SELECT|BUTTON)$/.test(e.tagName)).map((e) => [e.tagName, parseFloat(getComputedStyle(e).fontSize), (e.textContent || e.id).slice(0, 30)]));
      const big = sizes.filter((s) => s[1] > 13.5); assert.strictEqual(big.length, 1, "only the heading is bigger: " + JSON.stringify(big)); assert.strictEqual(big[0][1], 15); assert.ok(sizes.length > 20);
    });
    const SZ = 120, pngBuf = png(SZ, 80, pic(SZ, 80, (x, y) => Math.round(255 * x / (SZ - 1) * (1 - 0.3 * y / 79))));
    await t("browser: a generated PNG through the file input shows the numbers (size, triangles, thinnest, thickest, volume, watertight yes) and changes nothing yet", async () => {
      const before = await parts(); await page.setInputFiles("#lithoFile", { name: "test.png", mimeType: "image/png", buffer: pngBuf });
      assert.ok(await waitMsg(/Watertight: yes/, 20000), "numbers: " + (await msgText())); const m = await msgText();
      assert.ok(/Size: 100\.0 × 66\.7 mm, [\d.]+ mm deep/.test(m) && /Triangles: [\d,]+/.test(m) && /Thinnest: 0\.\d\d mm\. Thickest: 3\.\d\d mm/.test(m) && /Volume: [\d.]+ cm³/.test(m), m);
      assert.deepStrictEqual(await parts(), before, "nothing added before Use this result"); assert.ok(await page.evaluate(() => { const b = document.getElementById("lithoApply"); return b.style.display !== "none"; })); assert.ok(/test\.png — 120 × 80 pixels/.test(await page.evaluate(() => document.getElementById("lithoPicInfo").textContent)));
      assert.ok(await page.evaluate(() => { const c = document.getElementById("lithoPreview"); return c.style.display !== "none" && c.width > 10; }), "preview drawn");
    });
    await t("browser: changing a setting hides “Use this result” until Calculate is pressed again; frame and curve change the numbers", async () => {
      await page.fill("#lithoBorder", "5"); await page.dispatchEvent("#lithoBorder", "input"); assert.ok(/Settings changed/.test(await msgText())); assert.strictEqual(await page.evaluate(() => document.getElementById("lithoApply").style.display), "none");
      await page.click("#lithoGo"); assert.ok(await waitMsg(/Frame: 3\.60 mm/, 10000), await msgText()); assert.ok(/Size: 110\.0 × 76\.7 mm/.test(await msgText()), await msgText());
      await page.selectOption("#lithoShape", "curved"); await page.fill("#lithoRadius", "50"); await page.dispatchEvent("#lithoRadius", "input"); await page.click("#lithoGo"); assert.ok(await waitMsg(/Watertight: yes/, 10000)); assert.ok(!/ 3\.60 mm deep/.test(await msgText()) && /mm deep/.test(await msgText()), await msgText());
      await page.fill("#lithoRadius", "5"); await page.dispatchEvent("#lithoRadius", "input"); await page.click("#lithoGo"); assert.ok(await waitMsg(/more than 330°/, 5000), "refused in plain words: " + (await msgText()));
      await page.selectOption("#lithoShape", "flat"); await page.fill("#lithoBorder", "0"); await page.fill("#lithoMin", "0.1"); await page.click("#lithoGo"); assert.ok(await waitMsg(/at least 0\.2 mm/, 5000), await msgText()); await page.fill("#lithoMin", "0.8"); await page.dispatchEvent("#lithoMin", "input"); await page.click("#lithoGo"); assert.ok(await waitMsg(/Watertight: yes/, 10000));
    });
    await t("browser: “Use this result” adds exactly ONE part (one lithophane_apply op, a closed solid, beside the model), and ONE Ctrl+Z takes it away; Ctrl+Y brings it back", async () => {
      const before = await parts(); await page.click("#lithoApply"); await W(400); const after = await parts(); assert.deepStrictEqual(after, [...before, "Lithophane"]); assert.deepStrictEqual((await opsList()).slice(-1), ["lithophane_apply"]); const nOps = (await opsList()).length;
      const info = await page.evaluate(() => { const S = window.SyokMesh3D._state(), C = window.SyokMesh3DCore, p = S.hist.model.parts.find((x) => x.name === "Lithophane"), b0 = C.partBox(S.hist.model.parts[0]), b = C.partBox(p); return { box: b.size.map((v) => Math.round(v * 10) / 10), left: b.min[0] >= b0.max[0], tris: p.idx.length / 3 }; });
      assert.ok(info.left, "placed beside the model, not inside it"); assert.ok(Math.abs(info.box[0] - 100) < 0.2 && Math.abs(info.box[1] - 66.7) < 0.2, JSON.stringify(info)); assert.ok(/Done\. Use Undo/.test(await msgText()));
      await closeDlg(); await page.mouse.click(5, 5); await page.keyboard.press("Control+z"); await W(400); assert.deepStrictEqual(await parts(), before, "one Ctrl+Z removes the lithophane"); assert.strictEqual((await opsList()).length, nOps - 1);
      await page.keyboard.press("Control+y"); await W(300); assert.deepStrictEqual(await parts(), after, "Ctrl+Y puts it back"); await page.keyboard.press("Control+z"); await W(300); assert.deepStrictEqual(await parts(), before);
    });
    await t("browser: pasting a picture (Ctrl+V) loads it; a text file and a picture that is too long and thin are refused in plain words; Esc closes the dialog", async () => {
      await openFromMenu(); await page.evaluate(async (b64) => { const bin = atob(b64), u = new Uint8Array(bin.length); for (let i = 0; i < bin.length; i++) u[i] = bin.charCodeAt(i); const f = new File([u], "pasted.png", { type: "image/png" }), dt = new DataTransfer(); dt.items.add(f); document.dispatchEvent(new ClipboardEvent("paste", { clipboardData: dt, bubbles: true, cancelable: true })); }, pngBuf.toString("base64"));
      assert.ok(await waitMsg(/Watertight: yes/, 20000), "pasted picture: " + (await msgText())); assert.ok(/pasted\.png — 120 × 80/.test(await page.evaluate(() => document.getElementById("lithoPicInfo").textContent)));
      await page.setInputFiles("#lithoFile", { name: "notes.txt", mimeType: "text/plain", buffer: Buffer.from("hello") }); assert.ok(await waitMsg(/does not look like a picture/, 5000), await msgText()); assert.strictEqual(await page.evaluate(() => document.getElementById("lithoApply").style.display), "none"); assert.ok(/No picture yet/.test(await page.evaluate(() => document.getElementById("lithoPicInfo").textContent)));
      await page.setInputFiles("#lithoFile", { name: "thin.png", mimeType: "image/png", buffer: png(1, 40, pic(1, 40, () => 100)) }); assert.ok(await waitMsg(/at least 2 × 2 pixels/, 5000), "one-pixel-wide picture: " + (await msgText()));
      await page.setInputFiles("#lithoFile", { name: "long.png", mimeType: "image/png", buffer: png(300, 20, pic(300, 20, () => 100)) }); assert.ok(await waitMsg(/too long and thin/, 5000), await msgText());
      { const hdr = Buffer.alloc(33); Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]).copy(hdr, 0); hdr.writeUInt32BE(13, 8); hdr.write("IHDR", 12, "ascii"); hdr.writeUInt32BE(8000, 16); hdr.writeUInt32BE(8000, 20); hdr[24] = 8; hdr[25] = 2;
        await page.setInputFiles("#lithoFile", { name: "huge.png", mimeType: "image/png", buffer: hdr }); assert.ok(await waitMsg(/64\.0 megapixels\. Pictures over 30 megapixels are refused/, 5000), "a picture whose header says 8000 × 8000 is refused from its header, before it is decoded: " + (await msgText())); }
      await page.setInputFiles("#lithoFile", { name: "a.svg", mimeType: "image/svg+xml", buffer: Buffer.from('<svg xmlns="http://www.w3.org/2000/svg" width="9000" height="9000"/>') }); assert.ok(await waitMsg(/does not say how big it is, so it was not opened/, 5000), "a picture type without a readable size is not opened: " + (await msgText()));
      await page.keyboard.press("Escape"); await W(100); assert.ok(!(await page.$("#lithoDlg")), "Esc closes");
    });
    await t("browser: no page errors, no console errors", async () => { assert.deepStrictEqual(errors, []); });
  } finally { await br.close(); server.close(); }
  done();
  function done() { if (failed.length) { console.error(`feature-lithophane: ${failed.length} failed:\n - ` + failed.join("\n - ")); process.exit(1); } console.log(`feature-lithophane: all ${n} checks passed`); }
})().catch((e) => { console.error(e); process.exit(1); });
