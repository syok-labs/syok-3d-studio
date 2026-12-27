// 🧊 3D Studio "Texture lab (maps from a picture)" (app/mesh3d-texturelab.js).
// Part 1 (plain Node, synthetic pictures only: gradients, a circle, noise from a seeded random generator):
//   every map is compared byte for byte with an INDEPENDENT brute-force reference written in this file (direct window loops, 3×3 Sobel written
//   out with its kernel tables); flat pictures give exactly (128,128,255); slopes have the right sign; normal vectors have length 1 within the
//   8-bit rounding; limits and hostile input are refused in plain words; the edge-difference numbers are checked against analytic values and
//   "Make seamless" must measurably reduce them.
// Part 2 (Chromium, the real Pro screen): Tools menu → dialog → generated PNG through the file input → numbers and previews, nothing added to the
//   scene, each "Download PNG" is decoded by an independent PNG reader here and compared with the Node result; seamless button; refusals
//   (text file, 1 pixel wide, huge header refused BEFORE decoding, file over 100 MB); no network; text sizes; no console errors.
// Run: node test/feature-texturelab.test.cjs   (M3_ROOT=<folder holding app/> tests another copy; M3_ALL=1 lists every failure; REQUIRE_BROWSER=1 makes a missing browser a failure)
const assert = require("assert"), fs = require("fs"), path = require("path"), http = require("http"), zlib = require("zlib");
const root = process.env.M3_ROOT ? path.resolve(process.env.M3_ROOT) : path.join(__dirname, "..");
const APP = path.join(root, "app");
const C = require(path.join(APP, "mesh3d-core.js")); globalThis.SyokMesh3DCore = C;
const T = require(path.join(APP, "mesh3d-texturelab.js"));
let n = 0; const failed = [];
const t = async (name, fn) => { try { await fn(); n++; console.log(" ✓", name); } catch (e) { console.error(" ✗", name); if (!process.env.M3_ALL) throw e; console.error("   ", e && e.message ? e.message : e); failed.push(name); } };
const near = (a, b, tol, msg) => assert.ok(Math.abs(a - b) <= tol, `${msg || ""} expected ${b} ±${tol}, got ${a}`);

// ---------------------------------------------------------------- synthetic pictures (RGBA Uint8ClampedArray)
function pic(w, h, f) { const px = new Uint8ClampedArray(w * h * 4); for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) { const v = f(x, y), o = (y * w + x) * 4; if (Array.isArray(v)) { px[o] = v[0]; px[o + 1] = v[1]; px[o + 2] = v[2]; px[o + 3] = v[3] === undefined ? 255 : v[3]; } else { px[o] = px[o + 1] = px[o + 2] = v; px[o + 3] = 255; } } return px; }
const solid = (w, h, g) => pic(w, h, () => g);
const rampX = (w, h) => pic(w, h, (x) => Math.round(255 * x / (w - 1)));            // dark left → bright right
const rampY = (w, h) => pic(w, h, (x, y) => Math.round(255 * y / (h - 1)));        // dark top → bright bottom
const circle = (w, h) => pic(w, h, (x, y) => (Math.hypot(x + 0.5 - w / 2, y + 0.5 - h / 2) < Math.min(w, h) * 0.3 ? 40 : 215));
function rng(seed) { let a = seed >>> 0; return () => { a = (a + 0x6D2B79F5) >>> 0; let t2 = a; t2 = Math.imul(t2 ^ (t2 >>> 15), t2 | 1); t2 ^= t2 + Math.imul(t2 ^ (t2 >>> 7), t2 | 61); return ((t2 ^ (t2 >>> 14)) >>> 0) / 4294967296; }; }
const noise = (w, h, seed) => { const r = rng(seed); return pic(w, h, () => [Math.floor(r() * 256), Math.floor(r() * 256), Math.floor(r() * 256)]); };
const smoothNoise = (w, h, seed) => { const r = rng(seed), G = 7, lat = Array.from({ length: (G + 1) * (G + 1) }, () => r() * 255); return pic(w, h, (x, y) => { const fx = x / (w - 1) * G, fy = y / (h - 1) * G, ix = Math.min(G - 1, Math.floor(fx)), iy = Math.min(G - 1, Math.floor(fy)), ax = fx - ix, ay = fy - iy, q = (i, j) => lat[(iy + j) * (G + 1) + ix + i]; const v = q(0, 0) * (1 - ax) * (1 - ay) + q(1, 0) * ax * (1 - ay) + q(0, 1) * (1 - ax) * ay + q(1, 1) * ax * ay; return [Math.round(v), Math.round(255 - v * 0.7), Math.round(v * 0.5 + 60)]; }); };

// ---------------------------------------------------------------- independent reference implementations (brute force, written from the rules in the header)
const clampI = (i, nn) => Math.max(0, Math.min(nn - 1, i)), wrapI = (i, nn) => ((i % nn) + nn) % nn;
function refLum(px, w, h) { const o = []; for (let i = 0; i < w * h; i++) { const a = px[i * 4 + 3] / 255, c = [0, 1, 2].map((k) => px[i * 4 + k] * a + 255 * (1 - a)); o.push((0.2126 * c[0] + 0.7152 * c[1] + 0.0722 * c[2]) / 255); } return o; }
function refBlur(v, w, h, r, wrap) { if (!r) return v.slice(); const ix = wrap ? wrapI : clampI, o = []; for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) { let s = 0, c = 0; for (let dy = -r; dy <= r; dy++) for (let dx = -r; dx <= r; dx++) { s += v[ix(y + dy, h) * w + ix(x + dx, w)]; c++; } o.push(s / c); } return o; }
function refHeight(px, w, h, o) { let v = refBlur(refLum(px, w, h), w, h, o.blur || 0, o.wrap); return v.map((x) => { let q = Math.min(1, Math.max(0, (x - 0.5) * (o.contrast === undefined ? 1 : o.contrast) + 0.5)); return o.invert ? 1 - q : q; }); }
const SOBEL_X = [[-1, 0, 1], [-2, 0, 2], [-1, 0, 1]], SOBEL_Y = [[-1, -2, -1], [0, 0, 0], [1, 2, 1]];   // rows top to bottom, columns left to right
function refNormal(hv, w, h, o) {
  const ix = o.wrap ? wrapI : clampI, out = new Uint8Array(w * h * 4);
  for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) {
    let sx = 0, sy = 0; for (let j = 0; j < 3; j++) for (let i = 0; i < 3; i++) { const s = hv[ix(y + j - 1, h) * w + ix(x + i - 1, w)]; sx += SOBEL_X[j][i] * s; sy += SOBEL_Y[j][i] * s; }
    const snap = (v) => Math.round(v * 1e12) / 1e12 + 0, gx = snap(sx / 8), gy = snap(sy / 8), k =  /* the reference snaps float noise of 1e-16 to 0 so that exact ties (a perfectly flat direction = 127.5) are decided by the maths, not by the order of additions */ o.strength === undefined ? 4 : o.strength;                       // gy > 0: the height grows toward the BOTTOM of the picture
    const v = [-k * gx, (o.directx ? -1 : 1) * k * gy, 1], len = Math.hypot(...v), q = v.map((c) => Math.round((c / len * 0.5 + 0.5) * 255));
    out.set([q[0], q[1], q[2], 255], (y * w + x) * 4);
  }
  return out;
}
function refRough(hv, w, h, o) { const ix = o.wrap ? wrapI : clampI, r = o.roughRadius === undefined ? 4 : o.roughRadius, mn = o.roughMin === undefined ? 0.3 : o.roughMin, mx = o.roughMax === undefined ? 1 : o.roughMax, out = []; for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) { const vals = []; for (let dy = -r; dy <= r; dy++) for (let dx = -r; dx <= r; dx++) vals.push(hv[ix(y + dy, h) * w + ix(x + dx, w)]); const m = vals.reduce((a, b) => a + b, 0) / vals.length, sd = Math.sqrt(vals.reduce((a, b) => a + (b - m) * (b - m), 0) / vals.length); out.push(mn + (mx - mn) * Math.min(1, sd / 0.25)); } return out; }
function refAo(hv, w, h, o) { const ix = o.wrap ? wrapI : clampI, r = o.aoRadius === undefined ? 8 : o.aoRadius, k = o.aoStrength === undefined ? 4 : o.aoStrength, out = []; for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) { let s = 0, c = 0; for (let dy = -r; dy <= r; dy++) for (let dx = -r; dx <= r; dx++) { s += hv[ix(y + dy, h) * w + ix(x + dx, w)]; c++; } out.push(1 - Math.min(1, k * Math.max(0, s / c - hv[y * w + x]))); } return out; }
const bytesOf = (v) => v.map((x) => Math.round(Math.min(1, Math.max(0, x)) * 255));
const greyBytes = (rgba) => { const o = []; for (let i = 0; i < rgba.length; i += 4) { assert.ok(rgba[i] === rgba[i + 1] && rgba[i] === rgba[i + 2] && rgba[i + 3] === 255, "grey map pixel"); o.push(rgba[i]); } return o; };
function refEdge(px, w, h) { let lr = 0, tb = 0, nx = 0, ny = 0, cx = 0, cy = 0; for (let y = 0; y < h; y++) for (let c = 0; c < 3; c++) lr += Math.abs(px[(y * w) * 4 + c] - px[(y * w + w - 1) * 4 + c]); for (let x = 0; x < w; x++) for (let c = 0; c < 3; c++) tb += Math.abs(px[x * 4 + c] - px[((h - 1) * w + x) * 4 + c]); for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) for (let c = 0; c < 3; c++) { if (x < w - 1) { nx += Math.abs(px[(y * w + x) * 4 + c] - px[(y * w + x + 1) * 4 + c]); cx++; } if (y < h - 1) { ny += Math.abs(px[(y * w + x) * 4 + c] - px[((y + 1) * w + x) * 4 + c]); cy++; } } return { lr: lr / (3 * h), tb: tb / (3 * w), nbr: (nx / cx + ny / cy) / 2 }; }
const eq = (a, b) => { if (a.length !== b.length) return false; for (let i = 0; i < a.length; i++) if (a[i] !== b[i]) return false; return true; };
const firstDiff = (a, b) => { for (let i = 0; i < a.length; i++) if (a[i] !== b[i]) return i + ": " + a[i] + " vs " + b[i]; return "none"; };

// ---------------------------------------------------------------- a tiny PNG writer and an independent PNG READER (for the downloaded files)
function crc32(buf) { let c, crc = ~0 >>> 0; for (let i = 0; i < buf.length; i++) { c = (crc ^ buf[i]) & 0xff; for (let k = 0; k < 8; k++) c = c & 1 ? (c >>> 1) ^ 0xedb88320 : c >>> 1; crc = (crc >>> 8) ^ c; } return ~crc >>> 0; }
function png(w, h, px) {
  const chunk = (type, data) => { const len = Buffer.alloc(4); len.writeUInt32BE(data.length); const td = Buffer.concat([Buffer.from(type), data]), crc = Buffer.alloc(4); crc.writeUInt32BE(crc32(td)); return Buffer.concat([len, td, crc]); };
  const ihdr = Buffer.alloc(13); ihdr.writeUInt32BE(w, 0); ihdr.writeUInt32BE(h, 4); ihdr[8] = 8; ihdr[9] = 6; const raw = Buffer.alloc((w * 4 + 1) * h);
  for (let y = 0; y < h; y++) { raw[y * (w * 4 + 1)] = 0; Buffer.from(px.buffer, px.byteOffset + y * w * 4, w * 4).copy(raw, y * (w * 4 + 1) + 1); }
  return Buffer.concat([Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]), chunk("IHDR", ihdr), chunk("IDAT", zlib.deflateSync(raw)), chunk("IEND", Buffer.alloc(0))]);
}
function readPng(buf) {
  assert.ok(buf.slice(0, 8).equals(Buffer.from([137, 80, 78, 71, 13, 10, 26, 10])), "PNG signature");
  let p = 8, w = 0, h = 0, ct = 0; const idat = [];
  while (p < buf.length) { const len = buf.readUInt32BE(p), type = buf.toString("ascii", p + 4, p + 8), data = buf.slice(p + 8, p + 8 + len); if (type === "IHDR") { w = data.readUInt32BE(0); h = data.readUInt32BE(4); assert.strictEqual(data[8], 8, "8-bit PNG"); ct = data[9]; assert.strictEqual(data[12], 0, "not interlaced"); } else if (type === "IDAT") idat.push(data); p += 12 + len; }
  const bpp = ct === 6 ? 4 : ct === 2 ? 3 : ct === 0 ? 1 : -1; assert.ok(bpp > 0, "colour type " + ct);
  const raw = zlib.inflateSync(Buffer.concat(idat)), stride = w * bpp, cur = Buffer.alloc(stride), prev = Buffer.alloc(stride), out = new Uint8Array(w * h * 4);
  for (let y = 0; y < h; y++) {
    const f = raw[y * (stride + 1)], line = raw.slice(y * (stride + 1) + 1, (y + 1) * (stride + 1));
    for (let i = 0; i < stride; i++) { const a = i >= bpp ? cur[i - bpp] : 0, b = prev[i], c = i >= bpp ? prev[i - bpp] : 0; let v = line[i];
      if (f === 1) v += a; else if (f === 2) v += b; else if (f === 3) v += (a + b) >> 1; else if (f === 4) { const pp = a + b - c, pa = Math.abs(pp - a), pb = Math.abs(pp - b), pc = Math.abs(pp - c); v += pa <= pb && pa <= pc ? a : pb <= pc ? b : c; } else assert.strictEqual(f, 0, "filter type");
      cur[i] = v & 255; }
    for (let x = 0; x < w; x++) { const o = (y * w + x) * 4; if (bpp === 1) { out[o] = out[o + 1] = out[o + 2] = cur[x]; out[o + 3] = 255; } else { out[o] = cur[x * bpp]; out[o + 1] = cur[x * bpp + 1]; out[o + 2] = cur[x * bpp + 2]; out[o + 3] = bpp === 4 ? cur[x * bpp + 3] : 255; } }
    cur.copy(prev);
  }
  return { w, h, rgba: out };
}

(async () => {
  // ------------------------------------------------------------------ wiring and static facts
  await t("wiring: mesh3d.js loads mesh3d-texturelab.js (after mesh3d-printcost.js, before mesh3d-pro.js); header says written for this studio, MIT, clean-room; it registers no op of its own and changes the scene only through SyokMesh3DMaps.useOnPart (one undoable layer_set step)", () => {
    const m = fs.readFileSync(path.join(APP, "mesh3d.js"), "utf8"), a = m.indexOf('"mesh3d-printcost.js"'), b = m.indexOf('"mesh3d-texturelab.js"'), c = m.indexOf('"mesh3d-pro.js"'); assert.ok(a > 0 && b > a && c > b, [a, b, c].join(","));
    assert.ok(m.indexOf('"mesh3d-lithophane.js"') < b, "the size-peeking helper of the lithophane tool is loaded first");
    const src = fs.readFileSync(path.join(APP, "mesh3d-texturelab.js"), "utf8"); assert.ok(/Written for this studio, MIT licence/.test(src) && /Clean-room/.test(src));
    { const code = src.replace(/\/\*[\s\S]*?\*\//g, ""); assert.ok(!/registerOp|\.run\(/.test(code) && (code.match(/useOnPart\(/g) || []).length === 1, "one way into the scene"); } assert.ok(!Object.keys(C.OPS).some((k) => /textur/i.test(k)), "no texture op registered");
  });
  await t("static: no network calls, no keys, no addresses, emails or private folder paths; every UI font size in the file is at most 15px, only one above 13.5px (the heading)", () => {
    const src = fs.readFileSync(path.join(APP, "mesh3d-texturelab.js"), "utf8");
    assert.ok(!/\bfetch\s*\(|XMLHttpRequest|WebSocket|sendBeacon|importScripts|new Worker|https?:\/\/|api[_-]?key|secret|token|password|innerHTML/i.test(src), "no network, keys, secrets or innerHTML");
    assert.ok(!/\bsyok-ai\.com\b|@[a-z0-9-]+\.[a-z]{2,}|\/home\/|\/Users\//i.test(src), "no addresses, emails or private folder paths");
    const sizes = [...src.matchAll(/font-size:\s*([\d.]+)px/g)].map((m) => +m[1]); assert.ok(sizes.length >= 4 && Math.max(...sizes) <= 15 && sizes.filter((s) => s > 13.5).length === 1, "sizes " + sizes.join(","));
  });

  // ------------------------------------------------------------------ refusals in plain words
  await t("refused pictures: zero size, 1-pixel wide, 1-pixel high, 3 × 3, fractional size, wrong data length, over 30 megapixels (6000 × 5000 exactly 30 MP is allowed); every map function refuses too", () => {
    assert.ok(/no size/.test(T.refuseImage(new Uint8ClampedArray(0), 0, 0))); assert.ok(/no size/.test(T.refuseImage(new Uint8ClampedArray(0), 2.5, 8))); assert.ok(/no size/.test(T.refuseImage(new Uint8ClampedArray(0), -4, 8)));
    for (const [w, h] of [[1, 50], [50, 1], [1, 1], [3, 3], [3, 40]]) { const why = T.refuseImage(solid(w, h, 9), w, h); assert.ok(/at least 4 × 4 pixels/.test(why), why); assert.throws(() => T.makeAll(solid(w, h, 9), w, h, {}), /at least 4 × 4/); assert.throws(() => T.luminance(solid(w, h, 9), w, h), /at least 4 × 4/); assert.throws(() => T.edgeDiff(solid(w, h, 9), w, h), /at least 4 × 4/); assert.throws(() => T.makeSeamless(solid(w, h, 9), w, h, {}), /at least 4 × 4/); }
    const big = T.refuseImage(new Uint8ClampedArray(16), 6000, 5001); assert.ok(/30 megapixels are refused/.test(big) && /30\.0 megapixels/.test(big), big); assert.strictEqual(T.refuseImage(undefined, 6000, 5000), null); assert.ok(/over 30 megapixels/i.test(T.refuseImage(undefined, 8000, 8000)));
    assert.ok(/does not match its size/.test(T.refuseImage(new Uint8ClampedArray(10), 4, 4))); assert.ok(/does not match its size/.test(T.refuseImage(null, 4, 4))); assert.strictEqual(T.refuseImage(solid(4, 4, 1), 4, 4), null); assert.strictEqual(T.refuseImage(undefined, 5000, 12), null, "very long pictures are fine for a texture");
    assert.throws(() => T.normalMap(new Float64Array(5), 4, 4, {}), /does not match/); assert.throws(() => T.normalMap(null, 4, 4, {}), /does not match/);
  });
  await t("refused settings: contrast, blur (not whole, too big), strength, roughness min/max (outside 0..1, min bigger than max), radii, shading strength, blend width, not-a-number, wrong type — each says what to change; defaults pass", () => {
    assert.strictEqual(T.settingsProblem({}), null); assert.strictEqual(T.settingsProblem(undefined), null);
    const bad = [[{ contrast: 0.05 }, /Contrast must be/], [{ contrast: 6 }, /Contrast must be/], [{ blur: 33 }, /Blur must be/], [{ blur: 2.5 }, /Blur must be/], [{ blur: -1 }, /Blur must be/], [{ strength: 0 }, /Normal strength/], [{ strength: 51 }, /Normal strength/],
      [{ roughMin: -0.1 }, /from 0 to 1/], [{ roughMax: 1.2 }, /from 0 to 1/], [{ roughMin: 0.8, roughMax: 0.2 }, /minimum must not be bigger/], [{ roughRadius: 0 }, /window radius/], [{ roughRadius: 33 }, /window radius/], [{ roughRadius: 2.5 }, /window radius/],
      [{ aoRadius: 0 }, /shading radius/], [{ aoRadius: 65 }, /shading radius/], [{ aoStrength: 0 }, /shading strength/], [{ aoStrength: 21 }, /shading strength/], [{ blendPct: 0 }, /blend width/], [{ blendPct: 41 }, /blend width/],
      [{ contrast: NaN }, /not a number/], [{ strength: "4" }, /not a number/], [{ strength: Infinity }, /not a number/], [{ invert: 1 }, /on or off/], [{ directx: "yes" }, /on or off/], [{ ao: null }, /on or off/]];
    for (const [o, re] of bad) { const why = T.settingsProblem(o); assert.ok(why && re.test(why), JSON.stringify(o) + " → " + why); assert.throws(() => T.makeAll(solid(8, 8, 100), 8, 8, o), re); }
    assert.throws(() => T.makeSeamless(solid(8, 8, 100), 8, 8, { blendPct: 99 }), /blend width/);
  });

  // ------------------------------------------------------------------ height map
  await t("height map: luminance weights 0.2126 / 0.7152 / 0.0722, white = 1, black = 0, transparent counts as white; matches the reference on a colour picture", () => {
    const one = (rgb) => T.heightMap(pic(4, 4, () => rgb), 4, 4, {})[0];
    near(one([255, 0, 0]), 0.2126, 1e-12); near(one([0, 255, 0]), 0.7152, 1e-12); near(one([0, 0, 255]), 0.0722, 1e-12); near(one([255, 255, 255]), 1, 1e-12); near(one([0, 0, 0]), 0, 1e-12); near(one([10, 20, 30, 0]), 1, 1e-12, "fully transparent"); near(one([0, 0, 0, 128]), 1 - 128 / 255, 1e-12, "half transparent black");
    const px = noise(16, 12, 5), got = T.heightMap(px, 16, 12, {}), ref = refHeight(px, 16, 12, {}); for (let i = 0; i < ref.length; i++) near(got[i], ref[i], 1e-12);
  });
  await t("height contrast, invert and blur: contrast 2 stretches around 0.5 and clamps; contrast 0.5 compresses; invert is 1 − height; blur 1 turns one white pixel into 1/9 in its 3 × 3 box and keeps the total (wrapped); blur is a mean of the window", () => {
    const g = rampX(33, 4), base = T.heightMap(g, 33, 4, {}), hi = T.heightMap(g, 33, 4, { contrast: 2 }), lo = T.heightMap(g, 33, 4, { contrast: 0.5 }), inv = T.heightMap(g, 33, 4, { invert: true });
    for (let x = 0; x < 33; x++) { near(hi[x], Math.min(1, Math.max(0, (base[x] - 0.5) * 2 + 0.5)), 1e-12); near(lo[x], (base[x] - 0.5) * 0.5 + 0.5, 1e-12); near(inv[x], 1 - base[x], 1e-12); } assert.strictEqual(hi[0], 0); assert.strictEqual(hi[32], 1); near(lo[0], 0.25, 1e-12);
    const dot = pic(9, 9, (x, y) => (x === 4 && y === 4 ? 255 : 0)), b = T.heightMap(dot, 9, 9, { blur: 1 }); for (let y = 0; y < 9; y++) for (let x = 0; x < 9; x++) near(b[y * 9 + x], Math.abs(x - 4) <= 1 && Math.abs(y - 4) <= 1 ? 1 / 9 : 0, 1e-12, x + "," + y);
    const corner = pic(9, 9, (x, y) => (x === 0 && y === 0 ? 255 : 0)), w = T.heightMap(corner, 9, 9, { blur: 1, wrap: true }); let sum = 0; for (const v of w) sum += v; near(sum, 1, 1e-12, "total kept with wrap"); near(w[8 * 9 + 8], 1 / 9, 1e-12, "the box wraps around the corner"); const nw = T.heightMap(corner, 9, 9, { blur: 1, wrap: false }); near(nw[8 * 9 + 8], 0, 1e-12, "no wrap: far corner stays dark");
    for (const [r, wrap] of [[1, false], [3, false], [2, true], [5, true]]) { const px = noise(13, 11, r + 20), got = T.heightMap(px, 13, 11, { blur: r, wrap }), ref = refHeight(px, 13, 11, { blur: r, wrap }); for (let i = 0; i < ref.length; i++) near(got[i], ref[i], 1e-12, "blur " + r + (wrap ? " wrap" : "")); }
  });

  // ------------------------------------------------------------------ normal map
  await t("normal map of a FLAT picture is exactly (128, 128, 255, 255) in every pixel — every grey, every strength, OpenGL and DirectX, with and without wrap, at several sizes", () => {
    for (const g of [0, 1, 77, 128, 200, 255]) for (const o of [{}, { strength: 0.1 }, { strength: 50 }, { directx: true }, { wrap: true }, { directx: true, wrap: true, strength: 13 }]) for (const [w, h] of [[4, 4], [9, 5], [32, 17]]) {
      const nm = T.normalMap(T.heightMap(solid(w, h, g), w, h, o), w, h, o); for (let i = 0; i < w * h; i++) { assert.ok(nm[i * 4] === 128 && nm[i * 4 + 1] === 128 && nm[i * 4 + 2] === 255 && nm[i * 4 + 3] === 255, `grey ${g} ${JSON.stringify(o)} ${w}x${h} pixel ${i}: ${nm[i * 4]},${nm[i * 4 + 1]},${nm[i * 4 + 2]},${nm[i * 4 + 3]}`); }
    }
  });
  await t("slopes have the right sign: height growing to the RIGHT tilts the normal LEFT (red < 128, green 128); height growing toward the BOTTOM: OpenGL green > 128 (normal tilts up), DirectX green < 128; growing toward the TOP is the opposite; stronger strength tilts more", () => {
    const w = 16, h = 16, mid = (nm, x, y) => [nm[(y * w + x) * 4], nm[(y * w + x) * 4 + 1], nm[(y * w + x) * 4 + 2]], N = (px, o) => T.normalMap(T.heightMap(px, w, h, o || {}), w, h, o || {});
    const right = mid(N(rampX(w, h)), 8, 8); assert.ok(right[0] < 128 && right[1] === 128 && right[2] < 255 && right[2] > 128, "ramp up to the right: " + right);
    const left = mid(N(pic(w, h, (x) => 255 - Math.round(255 * x / (w - 1)))), 8, 8); assert.ok(left[0] > 128 && left[1] === 128, "ramp up to the left: " + left); assert.ok(Math.abs(left[0] + right[0] - 255.5) <= 0.5, "left and right ramps are mirror images in red: " + [left[0], right[0]]);
    const down = mid(N(rampY(w, h)), 8, 8), downDx = mid(N(rampY(w, h), { directx: true }), 8, 8); assert.ok(down[0] === 128 && down[1] > 128, "OpenGL, ramp growing downward: " + down); assert.ok(downDx[0] === 128 && downDx[1] < 128, "DirectX: " + downDx); assert.ok(Math.abs(down[1] + downDx[1] - 255.5) <= 0.5, "the two styles are mirror images in green (bytes of 127.5 ± a add up to 255, or 256 at an exact tie): " + (down[1] + downDx[1]));
    const up = mid(N(pic(w, h, (x, y) => 255 - Math.round(255 * y / (h - 1)))), 8, 8); assert.ok(up[1] < 128, "OpenGL, ramp growing upward: " + up);
    const weak = mid(N(rampX(w, h), { strength: 1 }), 8, 8), strong = mid(N(rampX(w, h), { strength: 10 }), 8, 8); assert.ok(strong[0] < weak[0] && weak[0] < 128 && strong[2] < weak[2], `weak ${weak} strong ${strong}`);
    const diag = N(pic(w, h, (x, y) => Math.round(255 * (x + y) / (w + h - 2)))), d = mid(diag, 8, 8); assert.ok(d[0] < 128 && d[1] > 128 && Math.abs((128 - d[0]) - (d[1] - 128)) <= 1, "diagonal ramp (to the bottom right): " + d);
    const dome = N(pic(w, h, (x, y) => Math.round(255 * Math.max(0, 1 - Math.hypot(x - 7.5, y - 7.5) / 8)))), L = mid(dome, 3, 8), R = mid(dome, 12, 8), Tp = mid(dome, 8, 3), B = mid(dome, 8, 12); assert.ok(L[0] < 128 && R[0] > 128 && Tp[1] > 128 && B[1] < 128, "a dome: normals point away from the top: " + [L, R, Tp, B].join(" | "));
  });
  await t("normal vectors have length 1 within the 8-bit rounding (decoded bytes b/255·2−1): gradients, circle, noise, every strength, both green styles; blue is never below 128; alpha is 255", () => {
    let worst = 0; for (const [name, px] of [["ramp", rampX(40, 30)], ["circle", circle(48, 40)], ["noise", noise(40, 30, 99)], ["smooth", smoothNoise(40, 30, 3)]]) for (const o of [{ strength: 0.5 }, { strength: 4 }, { strength: 20 }, { strength: 50, directx: true }]) {
      const w = name === "circle" ? 48 : 40, h = name === "circle" ? 40 : 30, nm = T.normalMap(T.heightMap(px, w, h, o), w, h, o);
      for (let i = 0; i < w * h; i++) { const v = [0, 1, 2].map((k) => nm[i * 4 + k] / 255 * 2 - 1), len = Math.hypot(...v); worst = Math.max(worst, Math.abs(len - 1)); assert.ok(Math.abs(len - 1) <= 0.012, `${name} ${JSON.stringify(o)} pixel ${i}: length ${len}`); assert.ok(nm[i * 4 + 2] >= 128, "blue ≥ 128 (the normal points out of the surface)"); assert.strictEqual(nm[i * 4 + 3], 255); }
    } console.log("    worst |length − 1| after 8-bit rounding: " + worst.toFixed(4));
  });
  await t("normal map equals the independent brute-force reference BYTE FOR BYTE: gradients, circle, noise, colour picture, with and without wrap, blur, contrast, invert, DirectX, several strengths", () => {
    const cases = [["rampX", rampX(20, 14), 20, 14, {}], ["rampY dx", rampY(14, 20), 14, 20, { directx: true }], ["circle", circle(30, 24), 30, 24, { strength: 6 }], ["noise", noise(25, 19, 1), 25, 19, {}], ["noise wrap", noise(25, 19, 2), 25, 19, { wrap: true, strength: 9 }], ["noise blur", noise(22, 22, 3), 22, 22, { blur: 2, contrast: 1.5, strength: 12 }],
      ["smooth invert dx wrap", smoothNoise(31, 17, 4), 31, 17, { invert: true, directx: true, wrap: true, contrast: 0.7 }], ["4x4", noise(4, 4, 7), 4, 4, { strength: 2.5 }], ["strength 0.1", circle(16, 16), 16, 16, { strength: 0.1 }], ["strength 50", circle(16, 16), 16, 16, { strength: 50 }]];
    for (const [name, px, w, h, o] of cases) { const hv = refHeight(px, w, h, o), want = refNormal(hv, w, h, o), got = T.normalMap(T.heightMap(px, w, h, o), w, h, o); assert.ok(eq(got, want), name + ": first difference at " + firstDiff(got, want)); }
  });

  // ------------------------------------------------------------------ roughness and shading
  await t("roughness map: flat picture = roughness minimum exactly; the strongest local contrast (one-pixel checkerboard) reaches the maximum; min/max are honoured (several pairs, min = max gives a flat map); more contrast never gives less roughness", () => {
    const w = 24, h = 24;
    for (const [mn, mx] of [[0.3, 1], [0, 1], [0.2, 0.6], [0.5, 0.5], [0.9, 1]]) {
      const flat = T.roughnessMap(T.heightMap(solid(w, h, 100), w, h, {}), w, h, { roughMin: mn, roughMax: mx }); for (const v of flat) near(v, mn, 1e-12, "flat");
      const chk = pic(w, h, (x, y) => ((x + y) & 1 ? 255 : 0)), r = T.roughnessMap(T.heightMap(chk, w, h, {}), w, h, { roughMin: mn, roughMax: mx, roughRadius: 4 }); for (const v of r) { assert.ok(v >= mn - 1e-12 && v <= mx + 1e-12, "within min..max: " + v); } near(r[12 * w + 12], mn + (mx - mn), 1e-12, "checkerboard reaches the maximum (std 0.5 > 0.25)");
    }
    const mean = (c) => { const r = T.roughnessMap(T.heightMap(pic(32, 32, (x, y) => 128 + (((x >> 1) + (y >> 1)) & 1 ? c : -c)), 32, 32, {}), 32, 32, {}); let s = 0; for (const v of r) s += v; return s / r.length; }; assert.ok(mean(10) < mean(40) && mean(40) < mean(100), [mean(10), mean(40), mean(100)].join(" < "));
    const g = T.roughnessMap(T.heightMap(rampX(32, 8), 32, 8, {}), 32, 8, {}), bytes = greyBytes(T.greyRGBA(g, 32, 8)); assert.ok(bytes.every((b) => b >= Math.round(0.3 * 255)) && bytes.length === 256);
  });
  await t("roughness and shading maps equal the independent reference (direct window loops, two-pass variance) to 1e-9 and byte for byte: noise, circle, ramp, wrap on/off, several radii, min/max and strengths", () => {
    const cases = [[noise(24, 18, 11), 24, 18, { roughRadius: 3, aoRadius: 5 }], [circle(30, 30), 30, 30, { roughRadius: 6, aoRadius: 9, aoStrength: 7, roughMin: 0.1, roughMax: 0.8 }], [rampX(20, 20), 20, 20, { roughRadius: 1, aoRadius: 1 }], [noise(17, 23, 12), 17, 23, { wrap: true, roughRadius: 5, aoRadius: 4, aoStrength: 15 }], [smoothNoise(40, 25, 13), 40, 25, { blur: 2, contrast: 1.8, invert: true, roughRadius: 7, aoRadius: 12 }]];
    for (const [px, w, h, o] of cases) {
      const hv = refHeight(px, w, h, o), rr = refRough(hv, w, h, o), ra = refAo(hv, w, h, o), H = T.heightMap(px, w, h, o), gr = T.roughnessMap(H, w, h, o), ga = T.aoMap(H, w, h, o);
      for (let i = 0; i < hv.length; i++) { near(gr[i], rr[i], 1e-9, "roughness " + i); near(ga[i], ra[i], 1e-9, "shading " + i); }
      const br = greyBytes(T.greyRGBA(gr, w, h)), ba = greyBytes(T.greyRGBA(ga, w, h)); assert.ok(eq(br, bytesOf(rr)), "roughness bytes: " + firstDiff(br, bytesOf(rr))); assert.ok(eq(ba, bytesOf(ra)), "shading bytes: " + firstDiff(ba, bytesOf(ra)));
    }
  });
  await t("shading (AO-like): flat = 1 everywhere (255); a pit lower than its surroundings is darker, its far surroundings and a bump stay 255; stronger strength is darker", () => {
    const w = 31, h = 31, flat = T.aoMap(T.heightMap(solid(w, h, 90), w, h, {}), w, h, {}); for (const v of flat) near(v, 1, 1e-12, "flat = open (float rounding of the window mean only)"); assert.ok(greyBytes(T.greyRGBA(flat, w, h)).every((b) => b === 255), "flat shading bytes are all 255");
    const pit = pic(w, h, (x, y) => (x === 15 && y === 15 ? 130 : 160)), H = T.heightMap(pit, w, h, {}), a = T.aoMap(H, w, h, { aoRadius: 4, aoStrength: 4 }), b = T.aoMap(H, w, h, { aoRadius: 4, aoStrength: 12 });
    { const hi = 160 / 255, lo = 130 / 255, mean = (80 * hi + lo) / 81; near(a[15 * w + 15], 1 - 4 * (mean - lo), 1e-9, "pit value = 1 − 4 × (window mean − pit height), worked out by hand"); assert.ok(a[15 * w + 15] < 1, "pit is dark"); } assert.strictEqual(a[2 * w + 2], 1, "far away is open"); assert.ok(b[15 * w + 15] < a[15 * w + 15], "stronger is darker"); assert.strictEqual(a[15 * w + 16], 1, "a neighbour of the pit is higher than its window mean? no: it is above the mean, so open");
    const bump = pic(w, h, (x, y) => (x === 15 && y === 15 ? 220 : 100)), ab = T.aoMap(T.heightMap(bump, w, h, {}), w, h, { aoRadius: 4 }); assert.strictEqual(ab[15 * w + 15], 1, "a bump is not shaded");
  });

  // ------------------------------------------------------------------ seamless check and repair
  await t("edge difference numbers: analytic values for a ramp (left/right = 255, top/bottom = 0, neighbour = 255/(w−1) horizontally and 0 vertically) and a match with the reference on noise, circle and colour pictures", () => {
    const w = 52, e = T.edgeDiff(rampX(w, 20), w, 20); near(e.leftRight, 255, 1e-9); near(e.topBottom, 0, 1e-9); near(e.neighbourX, 255 / (w - 1), 0.6, "rounded ramp steps"); near(e.neighbourY, 0, 1e-12); near(e.neighbour, e.neighbourX / 2, 1e-12);
    const f = T.edgeDiff(solid(10, 9, 77), 10, 9); assert.deepStrictEqual([f.leftRight, f.topBottom, f.neighbour], [0, 0, 0]);
    const chk = pic(8, 8, (x, y) => ((x + y) & 1 ? 255 : 0)), c = T.edgeDiff(chk, 8, 8); near(c.leftRight, 255, 1e-9, "8 columns: the first and last differ"); near(c.neighbour, 255, 1e-9);
    for (const [px, w2, h2] of [[noise(30, 22, 6), 30, 22], [circle(33, 21), 33, 21], [smoothNoise(25, 40, 8), 25, 40]]) { const got = T.edgeDiff(px, w2, h2), ref = refEdge(px, w2, h2); near(got.leftRight, ref.lr, 1e-9); near(got.topBottom, ref.tb, 1e-9); near(got.neighbour, ref.nbr, 1e-9); }
    const alpha = pic(6, 6, (x) => [x * 40, 0, 0, x === 0 ? 0 : 255]); near(T.edgeDiff(alpha, 6, 6).leftRight, 200 / 3, 1e-9, "only red/green/blue count, transparency is ignored");
  });
  await t("Make seamless measurably reduces the edge differences: ramps, diagonal ramp, smooth noise (several seeds), circle, tall and wide pictures, several blend widths — afterwards both edge differences are within twice the typical neighbour difference (a tiling picture)", () => {
    const cases = [["rampX", rampX(64, 48), 64, 48], ["rampY", rampY(48, 64), 48, 64], ["diagonal", pic(60, 60, (x, y) => Math.round(255 * (x + y) / 118)), 60, 60], ["smooth 1", smoothNoise(80, 60, 1), 80, 60], ["smooth 2", smoothNoise(80, 60, 2), 80, 60], ["smooth 3", smoothNoise(57, 91, 3), 57, 91], ["circle", circle(70, 50), 70, 50], ["wide", smoothNoise(200, 24, 4), 200, 24], ["tall", smoothNoise(24, 200, 5), 24, 200], ["odd 17×13", smoothNoise(17, 13, 6), 17, 13], ["16×16", rampX(16, 16), 16, 16]];
    for (const [name, px, w, h] of cases) for (const pct of [10, 20, 40]) {
      const before = T.edgeDiff(px, w, h), out = T.makeSeamless(px, w, h, { blendPct: pct }), after = T.edgeDiff(out, w, h); assert.strictEqual(out.length, px.length);
      if (before.leftRight > 4 * before.neighbourX + 1) assert.ok(after.leftRight < before.leftRight / 3, `${name} ${pct}%: left/right ${before.leftRight.toFixed(2)} → ${after.leftRight.toFixed(2)}`);
      if (before.topBottom > 4 * before.neighbourY + 1) assert.ok(after.topBottom < before.topBottom / 3, `${name} ${pct}%: top/bottom ${before.topBottom.toFixed(2)} → ${after.topBottom.toFixed(2)}`);
      assert.ok(after.leftRight <= 2 * before.neighbourX + 1.5 && after.topBottom <= 2 * before.neighbourY + 1.5, `${name} ${pct}%: after ${after.leftRight.toFixed(2)} / ${after.topBottom.toFixed(2)} vs neighbour ${before.neighbourX.toFixed(2)} / ${before.neighbourY.toFixed(2)}`);
    }
    const px = smoothNoise(80, 60, 1), b = T.edgeDiff(px, 80, 60), a = T.edgeDiff(T.makeSeamless(px, 80, 60, {}), 80, 60); console.log(`    smooth noise 80×60, default 20%: left/right ${b.leftRight.toFixed(2)} → ${a.leftRight.toFixed(2)}, top/bottom ${b.topBottom.toFixed(2)} → ${a.topBottom.toFixed(2)}, neighbour ${b.neighbour.toFixed(2)}`);
  });
  await t("Make seamless keeps what it promises about the picture: same size, deterministic, the middle (outside the blend zone) is unchanged, an already flat picture stays flat, white-noise pictures cannot be repaired by a blend and are not made worse by more than their own neighbour level, the original array is untouched", () => {
    const w = 64, h = 48, px = smoothNoise(w, h, 9), copy = Uint8ClampedArray.from(px), a = T.makeSeamless(px, w, h, { blendPct: 25 }), b = T.makeSeamless(px, w, h, { blendPct: 25 }); assert.ok(eq(a, b), "deterministic"); assert.ok(eq(px, copy), "input untouched");
    const Bx = Math.round(0.25 * w), By = Math.round(0.25 * h); for (let y = By; y < h - By; y++) for (let x = Bx; x < w - Bx; x++) for (let c = 0; c < 4; c++) assert.strictEqual(a[(y * w + x) * 4 + c], px[(y * w + x) * 4 + c], `middle pixel ${x},${y} unchanged`);
    assert.ok(eq(T.makeSeamless(solid(20, 20, 130), 20, 20, {}), solid(20, 20, 130)), "flat stays flat");
    for (let i = 3; i < a.length; i += 4) assert.strictEqual(a[i], 255, "alpha stays opaque");
    const nz = noise(64, 64, 4), e0 = T.edgeDiff(nz, 64, 64), e1 = T.edgeDiff(T.makeSeamless(nz, 64, 64, {}), 64, 64); assert.ok(e1.leftRight <= e0.leftRight + 1e-9 && e1.topBottom <= e0.topBottom + 1e-9, "never worse, even for white noise: " + [e0.leftRight, e1.leftRight, e0.topBottom, e1.topBottom].join(" "));
    const tiny = T.makeSeamless(rampX(4, 4), 4, 4, { blendPct: 40 }); assert.strictEqual(tiny.length, 64);
  });
  await t("the maps of a seamless picture tile too: with wrap on, normal and roughness of the repaired picture have no jump across the tile edge bigger than the jumps inside the picture", () => {
    const w = 64, h = 64, fixed = T.makeSeamless(smoothNoise(w, h, 7), w, h, {}), o = { wrap: true, blur: 1, strength: 6 }, r = T.makeAll(fixed, w, h, o), jump = (rgba, c, x0, y0, x1, y1) => Math.abs(rgba[(y0 * w + x0) * 4 + c] - rgba[(y1 * w + x1) * 4 + c]);
    let edgeMax = 0, innerMax = 0; for (let y = 0; y < h; y++) { edgeMax = Math.max(edgeMax, jump(r.normalRGBA, 0, w - 1, y, 0, y), jump(r.heightRGBA, 0, w - 1, y, 0, y)); for (let x = 0; x < w - 1; x++) innerMax = Math.max(innerMax, jump(r.normalRGBA, 0, x, y, x + 1, y), jump(r.heightRGBA, 0, x, y, x + 1, y)); }
    assert.ok(edgeMax <= innerMax, `edge jump ${edgeMax} vs largest inner jump ${innerMax}`);
  });
  await t("2 × 2 tiled preview: size 2w × 2h and every pixel equals the source pixel at (x mod w, y mod h)", () => {
    const w = 7, h = 5, px = noise(w, h, 3), tp = T.tilePreview(px, w, h); assert.strictEqual(tp.length, 14 * 10 * 4); for (let y = 0; y < 10; y++) for (let x = 0; x < 14; x++) for (let c = 0; c < 4; c++) assert.strictEqual(tp[(y * 14 + x) * 4 + c], px[((y % h) * w + (x % w)) * 4 + c]);
  });

  // ------------------------------------------------------------------ the whole job
  await t("makeAll: every map has the picture's size, grey maps are grey, alpha 255, shading map absent when switched off, the numbers in stats equal independent counts, same input → same bytes", () => {
    const w = 40, h = 30, px = smoothNoise(w, h, 21), o = { strength: 7, blur: 1 }, r = T.makeAll(px, w, h, o), r2 = T.makeAll(px, w, h, o);
    for (const k of ["heightRGBA", "normalRGBA", "roughRGBA", "aoRGBA"]) { assert.strictEqual(r[k].length, w * h * 4, k); assert.ok(eq(r[k], r2[k]), k + " deterministic"); }
    const hv = refHeight(px, w, h, o); greyBytes(r.heightRGBA); assert.ok(eq(greyBytes(r.heightRGBA), bytesOf(hv)), "height bytes"); assert.ok(eq(r.normalRGBA, refNormal(hv, w, h, o)), "normal bytes"); assert.ok(eq(greyBytes(r.roughRGBA), bytesOf(refRough(hv, w, h, o))), "rough bytes"); assert.ok(eq(greyBytes(r.aoRGBA), bytesOf(refAo(hv, w, h, o))), "ao bytes");
    near(r.stats.height.min, Math.min(...hv), 1e-12); near(r.stats.height.max, Math.max(...hv), 1e-12); near(r.stats.height.mean, hv.reduce((a, b) => a + b, 0) / hv.length, 1e-9); const rn = refNormal(hv, w, h, o); let sb = 0, mb = 255; for (let i = 0; i < w * h; i++) { sb += rn[i * 4 + 2]; mb = Math.min(mb, rn[i * 4 + 2]); } near(r.stats.normal.meanBlue, sb / (w * h), 1e-9); assert.strictEqual(r.stats.normal.minBlue, mb);
    const ref = refEdge(px, w, h); near(r.stats.edges.leftRight, ref.lr, 1e-9); assert.strictEqual(T.makeAll(px, w, h, { ao: false }).aoRGBA, null); assert.strictEqual(T.makeAll(px, w, h, { ao: false }).stats.ao, null);
    assert.strictEqual(r.stats.w, w);
  });
  await t("scale: a 2048 × 1536 picture (the biggest the dialog works on) gets all four maps quickly enough to use; the numbers are finite", () => {
    const w = 2048, h = 1536, px = new Uint8ClampedArray(w * h * 4); const r0 = rng(1); for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) { const o = (y * w + x) * 4, v = Math.round(127 + 100 * Math.sin(x / 37) * Math.cos(y / 53) + 20 * (r0() - 0.5)); px[o] = px[o + 1] = px[o + 2] = v; px[o + 3] = 255; }
    const t0 = Date.now(), r = T.makeAll(px, w, h, { blur: 2, aoRadius: 20, roughRadius: 8 }), ms = Date.now() - t0; console.log("    2048 × 1536 → four maps in " + ms + " ms"); assert.ok(ms < 30000, "took " + ms); for (const v of [r.stats.height.mean, r.stats.rough.mean, r.stats.ao.mean, r.stats.edges.leftRight]) assert.ok(Number.isFinite(v));
    const t1 = Date.now(), s = T.makeSeamless(px, w, h, {}); console.log("    makeSeamless 2048 × 1536 in " + (Date.now() - t1) + " ms"); assert.strictEqual(s.length, px.length);
  });

  // ------------------------------------------------------------------ Part 2: Chromium
  let chromium; try { ({ chromium } = require("playwright")); } catch { if (process.env.REQUIRE_BROWSER) throw new Error("REQUIRE_BROWSER is set but Playwright is not installed"); console.log("feature-texturelab browser tests: skipped (Playwright is not installed here)"); return done(); }
  let br; try { br = await chromium.launch({ args: ["--use-gl=angle", "--use-angle=swiftshader", "--enable-unsafe-swiftshader", "--ignore-gpu-blocklist"] }); } catch (e) { if (process.env.REQUIRE_BROWSER) throw e; console.log("feature-texturelab browser tests: skipped (no browser: " + String(e.message).split("\n")[0] + ")"); return done(); }
  const SHELL_DIR = [process.env.M3_SHELL_DIR, path.join(root, "app")].filter(Boolean).find((d) => fs.existsSync(path.join(d, "shell.css")));
  const IMPORTMAP = `<script type="importmap">{"imports":{"three":"https://cdn.jsdelivr.net/npm/three@0.186.1/build/three.module.js","three/addons/":"https://cdn.jsdelivr.net/npm/three@0.186.1/examples/jsm/"}}</script>`;
  const html = `<!doctype html><html lang="en" ${SHELL_DIR ? 'class="sx-on" data-theme="dark"' : ""}><head><meta charset="utf-8">${IMPORTMAP}<style>body{margin:0;background:#07050E;color:#eee;font:13px system-ui}.sheet{visibility:hidden}.sheet.open{visibility:visible}</style></head><body>
<aside id="sheet-mesh" class="sheet wide open"><div id="m3Root"></div></aside><script src="/app/mesh3d-core.js"></script><script src="/app/mesh3d.js"></script>
<script>window.SyokMesh3D.init({ api: async () => ({ text: "{}" }), openSheet() {}, showToast() {}, workerUrl: () => location.origin + "/worker" }); window.SyokMesh3D.onOpen();</script>${SHELL_DIR ? '<link rel="stylesheet" href="/app/shell.css">' : ""}</body></html>`;
  const server = http.createServer((req, res) => { const u = decodeURIComponent(req.url.split("?")[0]); if (u === "/") { res.setHeader("Content-Type", "text/html"); return res.end(html); } let f = path.join(root, u); if (u === "/app/shell.css" && SHELL_DIR && !fs.existsSync(f)) f = path.join(SHELL_DIR, "shell.css"); if (fs.existsSync(f) && fs.statSync(f).isFile()) { res.setHeader("Content-Type", f.endsWith(".css") ? "text/css" : f.endsWith(".wasm") ? "application/wasm" : "text/javascript"); return fs.createReadStream(f).pipe(res); } res.statusCode = 404; res.end("no"); });
  await new Promise((r) => server.listen(0, "127.0.0.1", r));
  try {
    const page = await (await br.newContext({ viewport: { width: 1360, height: 900 }, acceptDownloads: true })).newPage(), errors = [], requests = []; page.on("pageerror", (e) => errors.push(e.message)); page.on("console", (m) => { if (m.type() === "error" && !/net::ERR|Failed to load resource/.test(m.text())) errors.push("console: " + m.text()); });
    await page.goto(`http://127.0.0.1:${server.address().port}/`); const W = (ms) => page.waitForTimeout(ms);
    await page.waitForFunction(() => window.SyokMesh3DPro && window.SyokMesh3DPro.layout && document.querySelector("#m3Pro"), null, { timeout: 90000 });
    await page.click('#m3Side .m3p-tile[data-act="new"]'); await page.waitForFunction(() => document.querySelector("#m3View canvas"), null, { timeout: 90000 }); await W(400);
    const parts = () => page.evaluate(() => window.SyokMesh3D._state().hist.model.parts.map((p) => p.name)), opsList = () => page.evaluate(() => window.SyokMesh3D._state().hist.ops.map((o) => o.op));
    const dlg = () => page.evaluate(() => (document.getElementById("texDlg") || { innerText: "" }).innerText), msgText = () => page.evaluate(() => (document.getElementById("texMsg") || { textContent: "" }).textContent), txt = (id) => page.evaluate((i) => (document.getElementById(i) || { textContent: "" }).textContent, id);
    const waitMsg = async (re, ms) => { for (let i = 0; i < ms / 100; i++) { if (re.test(await msgText())) return true; await W(100); } return false; };
    const openFromMenu = async () => { await page.click('.m3p-mb[data-menu="Tools"]'); await page.click('.m3p-it[data-act="ext:texture-lab"]'); await page.waitForSelector("#texDlg", { timeout: 5000 }); };
    const closeDlg = async () => { if (await page.$("#texDlg")) await page.click("#texClose"); };
    const download = async (key) => { const [d] = await Promise.all([page.waitForEvent("download", { timeout: 20000 }), page.click("#texDl-" + key)]); const p = await d.path(); assert.strictEqual(d.suggestedFilename(), "texture-" + key + ".png"); return readPng(fs.readFileSync(p)); };
    page.on("request", (r) => { if (requests.recording) requests.push(r.url()); });

    const SZ = 48, SH = 36, src = smoothNoise(SZ, SH, 31), pngBuf = png(SZ, SH, src), srcRgba = Uint8ClampedArray.from(src);
    await t("browser: Tools menu lists “🧱 Texture lab (maps from a picture)…”; clicking it opens the dialog with a file input, the settings, the honest limits; “Use on this part” is offered for the normal, roughness and shading maps, not for the height map", async () => {
      const items = await page.evaluate(() => { document.querySelector('.m3p-mb[data-menu="Tools"]').click(); const l = [...document.querySelectorAll('.m3p-it[data-act^="ext:"]')].map((b) => b.textContent); document.querySelector('.m3p-mb[data-menu="Tools"]').click(); return l; }); assert.ok(items.some((x) => /🧱 Texture lab \(maps from a picture\)…/.test(x)), items.join("|"));
      requests.recording = true; requests.length = 0; await openFromMenu(); const text = await dlg();
      for (const re of [/Height contrast/, /Height blur/, /Invert height/, /Normal strength/, /Normal green channel/, /Roughness minimum/, /Roughness maximum/, /Roughness window radius/, /shading \(AO-like\) map/, /Shading radius/, /wrap the edges/, /Seamless blend width/, /height map is download-only/, /one step you can undo; the part needs a UV map/, /nothing is uploaded/, /2048 pixels on the long side/, /over 30 megapixels are refused \(checked before the picture is opened\)/, /files over 100 MB/]) assert.ok(re.test(text), String(re) + " in: " + text);
      assert.deepStrictEqual(await page.evaluate(() => [...document.querySelectorAll('#texDlg [id^="texUse-"]')].map((b) => b.id)), ["texUse-normal", "texUse-rough", "texUse-ao"]); assert.ok(await page.evaluate(() => { const f = document.getElementById("texFile"); return f && f.type === "file" && /image/.test(f.accept); }), "file input");
      await page.evaluate(() => window.SyokMesh3DExt.acts["texture-lab"](window.SyokMesh3D.api(), { needModel: () => window.SyokMesh3D.api() })); assert.strictEqual(await page.evaluate(() => document.querySelectorAll("#texDlg").length), 1, "a second open does not stack dialogs");
    });
    await t("browser: every text in the dialog is at most 13.5px (heading 15px)" + (SHELL_DIR ? ", also with the app's own shell.css (sx-on)" : " (shell.css not found here: checked without it)"), async () => {
      if (SHELL_DIR) assert.ok(await page.evaluate(() => document.documentElement.classList.contains("sx-on") && [...document.styleSheets].some((s) => /shell\.css$/.test(s.href || ""))), "the shell look is on");
      const sizes = await page.evaluate(() => [...document.querySelectorAll("#texDlg *")].filter((e) => e.childNodes.length && [...e.childNodes].some((c) => c.nodeType === 3 && c.textContent.trim()) || /^(INPUT|SELECT|BUTTON)$/.test(e.tagName)).map((e) => [e.tagName, parseFloat(getComputedStyle(e).fontSize), (e.textContent || e.id).slice(0, 30)]));
      const big = sizes.filter((s) => s[1] > 13.5); assert.strictEqual(big.length, 1, "only the heading is bigger: " + JSON.stringify(big)); assert.strictEqual(big[0][1], 15); assert.ok(sizes.length > 25);
    });
    let node1; // what Node makes from the same picture with the dialog's defaults
    await t("browser: a generated PNG through the file input shows four maps with numbers, the tiling numbers and a 2 × 2 preview, and changes NOTHING in the scene (no part, no operation)", async () => {
      const before = await parts(), opsBefore = await opsList(); await page.setInputFiles("#texFile", { name: "tile.png", mimeType: "image/png", buffer: pngBuf });
      assert.ok(await waitMsg(/Maps are ready/, 20000), "ready: " + (await msgText())); assert.ok(/Picture 48 × 36 pixels/.test(await msgText()), await msgText());
      assert.ok(/tile\.png — 48 × 36 pixels/.test(await txt("texPicInfo")), await txt("texPicInfo"));
      for (const k of ["height", "normal", "rough", "ao"]) { const vis = await page.evaluate((key) => { const c = document.getElementById("texPrev-" + key); return c.parentElement.style.display !== "none" && c.width === 48 && c.height === 36; }, k); assert.ok(vis, k + " card visible with the picture's size"); }
      assert.ok(/Brightness 0\.\d\d to 1\.00|Brightness 0\.\d\d to 0\.\d\d/.test(await txt("texCap-height")) && /Mean blue \d+\.\d of 255/.test(await txt("texCap-normal")) && /Steepest tilt [\d.]+°/.test(await txt("texCap-normal")) && /Roughness 0\.\d\d to/.test(await txt("texCap-rough")) && /Shading 0\.\d\d to 1\.00/.test(await txt("texCap-ao")), [await txt("texCap-height"), await txt("texCap-normal"), await txt("texCap-rough"), await txt("texCap-ao")].join(" | "));
      node1 = T.makeAll(srcRgba, SZ, SH, {}); const e = T.edgeDiff(srcRgba, SZ, SH), nums = await txt("texSeamNums"); assert.ok(nums.includes("Left/right edge difference: " + e.leftRight.toFixed(2) + " of 255") && nums.includes("Top/bottom edge difference: " + e.topBottom.toFixed(2) + " of 255") && nums.includes("neighbouring pixels: " + e.neighbour.toFixed(2)), nums);
      assert.ok(await page.evaluate(() => { const c = document.getElementById("texTile"); return c.width === 96 && c.height === 72 && c.parentElement.style.display !== "none"; }), "2 × 2 preview is twice the picture size");
      assert.deepStrictEqual(await parts(), before); assert.deepStrictEqual(await opsList(), opsBefore);
    });
    await t("browser: “Download PNG” on each map gives a real PNG whose bytes equal the Node result for the same picture and settings (height, normal, roughness, shading) — decoded by an independent PNG reader", async () => {
      for (const [key, want] of [["height", node1.heightRGBA], ["normal", node1.normalRGBA], ["rough", node1.roughRGBA], ["ao", node1.aoRGBA]]) { const d = await download(key); assert.deepStrictEqual([d.w, d.h], [SZ, SH]); assert.ok(eq(d.rgba, want), key + ": first difference at " + firstDiff(d.rgba, want)); }
      assert.ok(/Downloaded texture-ao\.png \(48 × 36 pixels\)/.test(await msgText()), await msgText());
    });
    await t("browser: nothing is downloaded until a button is clicked (no download event while only settings change); changing settings (strength 9, DirectX green, blur 1, invert, contrast 1.5) updates the maps and the next download equals the Node result for those settings", async () => {
      let sawDownload = false; const onD = () => { sawDownload = true; }; page.on("download", onD);
      await page.fill("#texStrength", "9"); await page.selectOption("#texGreen", "dx"); await page.fill("#texBlur", "1"); await page.check("#texInvert"); await page.fill("#texContrast", "1.5"); await page.dispatchEvent("#texContrast", "input");
      assert.ok(await waitMsg(/Maps are ready/, 10000), await msgText()); await W(600); page.off("download", onD); assert.ok(!sawDownload, "no automatic download");
      assert.ok(/DirectX green/.test(await txt("texCap-normal")), await txt("texCap-normal")); const o = { strength: 9, directx: true, blur: 1, invert: true, contrast: 1.5 }, want = T.makeAll(srcRgba, SZ, SH, o);
      assert.ok(eq((await download("normal")).rgba, want.normalRGBA), "normal differs"); assert.ok(eq((await download("height")).rgba, want.heightRGBA), "height differs");
      await page.fill("#texRoughMin", "0.1"); await page.fill("#texRoughMax", "0.6"); await page.fill("#texRoughRadius", "2"); await page.dispatchEvent("#texRoughRadius", "input"); await waitMsg(/Settings changed/, 2000); assert.ok(await waitMsg(/Maps are ready/, 10000));
      assert.ok(eq((await download("rough")).rgba, T.makeAll(srcRgba, SZ, SH, Object.assign({ roughMin: 0.1, roughMax: 0.6, roughRadius: 2 }, o)).roughRGBA), "roughness differs");
      await page.uncheck("#texAo"); assert.ok(await waitMsg(/Maps are ready/, 10000)); assert.strictEqual(await page.evaluate(() => document.getElementById("texPrev-ao").parentElement.style.display), "none", "shading card hidden when switched off");
      await page.fill("#texStrength", "0"); await page.dispatchEvent("#texStrength", "input"); assert.ok(await waitMsg(/Normal strength must be/, 3000), "refused in plain words: " + (await msgText()));
      // back to defaults
      await page.fill("#texStrength", "4"); await page.selectOption("#texGreen", "gl"); await page.fill("#texBlur", "0"); await page.uncheck("#texInvert"); await page.fill("#texContrast", "1"); await page.fill("#texRoughMin", "0.3"); await page.fill("#texRoughMax", "1"); await page.fill("#texRoughRadius", "4"); await page.check("#texAo"); await page.dispatchEvent("#texAo", "change"); assert.ok(await waitMsg(/Maps are ready/, 10000));
    });
    await t("browser: “Make seamless” shows before → after numbers that go DOWN, the 2 × 2 preview and every map follow the repaired picture (downloads equal the Node result), “Use the original picture” brings the first numbers back", async () => {
      const e0 = T.edgeDiff(srcRgba, SZ, SH), fixed = T.makeSeamless(srcRgba, SZ, SH, { blendPct: 20 }), e1 = T.edgeDiff(fixed, SZ, SH);
      await page.click("#texMakeSeamless"); assert.ok(await waitMsg(/Maps are ready/, 10000)); const nums = await txt("texSeamNums");
      assert.ok(nums.includes("Made seamless (blend 20%): left/right " + e0.leftRight.toFixed(2) + " → " + e1.leftRight.toFixed(2) + ", top/bottom " + e0.topBottom.toFixed(2) + " → " + e1.topBottom.toFixed(2)), nums); console.log(`    browser picture ${SZ}×${SH}: left/right ${e0.leftRight.toFixed(2)} → ${e1.leftRight.toFixed(2)}, top/bottom ${e0.topBottom.toFixed(2)} → ${e1.topBottom.toFixed(2)}, neighbour ${e0.neighbour.toFixed(2)}`); for (const [b, a, nb, nm] of [[e0.leftRight, e1.leftRight, e0.neighbourX, "left/right"], [e0.topBottom, e1.topBottom, e0.neighbourY, "top/bottom"]]) { assert.ok(a < b, nm + " goes down: " + b + " → " + a); if (b > 4 * nb + 1) assert.ok(a < b / 3, nm + " drops to a third or less: " + b + " → " + a); assert.ok(a <= 2 * nb + 1.5, nm + " is within twice the neighbour difference: " + a + " vs " + nb); }
      assert.ok(nums.includes("Left/right edge difference: " + e1.leftRight.toFixed(2)), "the shown edge numbers are those of the repaired picture: " + nums); assert.notStrictEqual(await page.evaluate(() => document.getElementById("texUseOriginal").style.display), "none");
      const want = T.makeAll(fixed, SZ, SH, {}); assert.ok(eq((await download("normal")).rgba, want.normalRGBA), "normal of the repaired picture"); assert.ok(eq((await download("height")).rgba, want.heightRGBA), "height of the repaired picture");
      await page.selectOption("#texTileSel", "normal"); await W(150); assert.ok(await page.evaluate(() => document.getElementById("texTile").width === 96), "tiled normal preview");
      await page.fill("#texBlend", "5"); await page.click("#texMakeSeamless"); assert.ok(await waitMsg(/Maps are ready/, 10000)); assert.ok(/Made seamless \(blend 5%\)/.test(await txt("texSeamNums")), await txt("texSeamNums"));
      await page.click("#texUseOriginal"); assert.ok(await waitMsg(/Maps are ready/, 10000)); const back = await txt("texSeamNums"); assert.ok(back.includes("Left/right edge difference: " + e0.leftRight.toFixed(2)) && !/Made seamless/.test(back), back); assert.strictEqual(await page.evaluate(() => document.getElementById("texUseOriginal").style.display), "none");
      await page.fill("#texBlend", "99"); await page.click("#texMakeSeamless"); assert.ok(await waitMsg(/blend width must be/, 3000), await msgText()); await page.fill("#texBlend", "20");
    });
    await t("browser: pasting a picture (Ctrl+V) loads it; a text file, a 1-pixel-wide picture and a too-small picture are refused in plain words and the maps disappear; Esc closes the dialog", async () => {
      await page.evaluate(async (b64) => { const bin = atob(b64), u = new Uint8Array(bin.length); for (let i = 0; i < bin.length; i++) u[i] = bin.charCodeAt(i); const f = new File([u], "pasted.png", { type: "image/png" }), dt = new DataTransfer(); dt.items.add(f); document.dispatchEvent(new ClipboardEvent("paste", { clipboardData: dt, bubbles: true, cancelable: true })); }, pngBuf.toString("base64"));
      assert.ok(await waitMsg(/Maps are ready/, 20000), "pasted picture: " + (await msgText())); assert.ok(/pasted\.png — 48 × 36/.test(await txt("texPicInfo")));
      await page.setInputFiles("#texFile", { name: "notes.txt", mimeType: "text/plain", buffer: Buffer.from("hello") }); assert.ok(await waitMsg(/does not look like a picture/, 5000), await msgText()); assert.ok(/No picture yet/.test(await txt("texPicInfo"))); assert.strictEqual(await page.evaluate(() => document.getElementById("texSeam").style.display), "none"); assert.strictEqual(await page.evaluate(() => document.getElementById("texPrev-height").parentElement.style.display), "none");
      await page.setInputFiles("#texFile", { name: "thin.png", mimeType: "image/png", buffer: png(1, 40, pic(1, 40, () => 100)) }); assert.ok(await waitMsg(/at least 4 × 4 pixels/, 5000), "one-pixel-wide picture: " + (await msgText()));
      await page.setInputFiles("#texFile", { name: "small.png", mimeType: "image/png", buffer: png(3, 3, pic(3, 3, () => 100)) }); assert.ok(await waitMsg(/only 3 × 3 pixels/, 5000), await msgText());
      await page.setInputFiles("#texFile", { name: "garbage.png", mimeType: "image/png", buffer: Buffer.from("this is not a png at all, just some text bytes") }); assert.ok(await waitMsg(/could not be read/, 5000), await msgText());
      await page.setInputFiles("#texFile", { name: "ok.png", mimeType: "image/png", buffer: pngBuf }); assert.ok(await waitMsg(/Maps are ready/, 20000), "recovers after refusals");
      await page.keyboard.press("Escape"); await W(100); assert.ok(!(await page.$("#texDlg")), "Esc closes");
    });
    await t("browser: a picture whose header says 8000 × 8000 (64 MP) is refused from its header BEFORE any decoding (createImageBitmap is never called); so is a file over 100 MB (also before decoding); a 30.0 MP header is let through to the decoder", async () => {
      await openFromMenu(); await page.evaluate(() => { window.__cib = 0; const o = window.createImageBitmap; window.createImageBitmap = function () { window.__cib++; return o.apply(this, arguments); }; });
      const hdr = (w, h) => { const b = Buffer.alloc(33); Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]).copy(b, 0); b.writeUInt32BE(13, 8); b.write("IHDR", 12, "ascii"); b.writeUInt32BE(w, 16); b.writeUInt32BE(h, 20); b[24] = 8; b[25] = 2; return b; };
      await page.setInputFiles("#texFile", { name: "huge.png", mimeType: "image/png", buffer: hdr(8000, 8000) }); assert.ok(await waitMsg(/64\.0 megapixels\. Pictures over 30 megapixels are refused/, 5000), "refused from the header: " + (await msgText())); assert.strictEqual(await page.evaluate(() => window.__cib), 0, "never decoded");
      await page.setInputFiles("#texFile", { name: "zero.png", mimeType: "image/png", buffer: hdr(0, 5) }); await W(300); assert.strictEqual(await page.evaluate(() => window.__cib), 0, "a header with zero size is never decoded"); assert.ok(await waitMsg(/could not be read: it does not say how big it is/, 5000), await msgText());
      for (const [name, mimeType, buffer] of [["a.svg", "image/svg+xml", Buffer.from('<svg xmlns="http://www.w3.org/2000/svg" width="9000" height="9000"/>')], ["b.avif", "image/avif", Buffer.concat([Buffer.from([0, 0, 0, 28]), Buffer.from("ftypavif"), Buffer.alloc(40)])], ["c.tif", "image/tiff", Buffer.concat([Buffer.from("II*\0"), Buffer.alloc(40)])]]) { await page.setInputFiles("#texFile", { name: "x.png", mimeType: "image/png", buffer: hdr(8000, 8000) }); assert.ok(await waitMsg(/64\.0 megapixels/, 5000)); await page.setInputFiles("#texFile", { name, mimeType, buffer }); assert.ok(await waitMsg(/does not say how big it is, so it was not opened/, 5000), name + ": " + (await msgText())); assert.strictEqual(await page.evaluate(() => window.__cib), 0, name + " is never decoded"); }
      const jpg = await page.evaluate(async () => { const c = document.createElement("canvas"); c.width = 64; c.height = 48; c.getContext("2d").fillRect(0, 0, 30, 30); return c.toDataURL("image/jpeg").split(",")[1]; }), j = Buffer.from(jpg, "base64"), seg = Buffer.alloc(65535, 1); seg[0] = 0xff; seg[1] = 0xe1; seg.writeUInt16BE(65533, 2);
      await page.setInputFiles("#texFile", { name: "camera.jpg", mimeType: "image/jpeg", buffer: Buffer.concat([j.subarray(0, 2), ...Array(9).fill(seg), j.subarray(2)]) }); assert.ok(await waitMsg(/Maps are ready/, 20000), "a JPEG with 590 KB of camera data before its size still opens: " + (await msgText())); assert.strictEqual(await page.evaluate(() => window.__cib), 1);
      await page.setInputFiles("#texFile", { name: "huge2.png", mimeType: "image/png", buffer: hdr(30001, 1000) }); assert.ok(await waitMsg(/30\.0 megapixels\. Pictures over 30 megapixels are refused/, 5000), await msgText()); assert.strictEqual(await page.evaluate(() => window.__cib), 1, "still not decoded");
      await page.evaluate(() => { const f = new File([new Uint8Array(101 * 1048576)], "big.png", { type: "image/png" }), dt = new DataTransfer(); dt.items.add(f); const i = document.getElementById("texFile"); i.files = dt.files; i.dispatchEvent(new Event("change", { bubbles: true })); });
      assert.ok(await waitMsg(/This file is 101 MB\. Picture files over 100 MB are refused/, 8000), await msgText()); assert.strictEqual(await page.evaluate(() => window.__cib), 1, "the 101 MB file was not decoded");
    });
    await t("browser: a big picture (2600 × 1800) is downsized to 2048 on the long side with the numbers shown, and still gets its maps", async () => {
      const W0 = 2600, H0 = 1800, big = pic(W0, H0, (x, y) => Math.round(127 + 100 * Math.sin(x / 90) * Math.cos(y / 70)));
      await page.setInputFiles("#texFile", { name: "big.png", mimeType: "image/png", buffer: png(W0, H0, big) }); assert.ok(await waitMsg(/Maps are ready/, 60000), await msgText());
      const info = await txt("texPicInfo"); assert.ok(/big\.png — 2,600 × 1,800 pixels \(downsized to 2048 × 1418\)/.test(info), info); assert.ok(/downsized from 2,600 × 1,800/.test(await msgText()), await msgText());
      assert.ok(await page.evaluate(() => { const c = document.getElementById("texPrev-normal"); return c.width === 2048 && c.height === 1418; }));
    });
    await t("browser: after all of this the scene still has no new part and no new operation, and nothing was sent anywhere (no request left the page while the dialog was in use)", async () => {
      await closeDlg(); requests.recording = false; assert.deepStrictEqual(requests.filter((u) => !/^http:\/\/127\.0\.0\.1:/.test(u) && !/^(blob|data):/.test(u)), [], "outside requests"); assert.ok(!requests.some((u) => /worker|api/i.test(u)), "no worker/api request: " + requests.join(" "));
      assert.ok(!(await opsList()).some((o) => /textur/i.test(o))); assert.strictEqual((await parts()).filter((p) => /textur/i.test(p)).length, 0);
    });
    await t("browser: no page errors, no console errors", async () => { assert.deepStrictEqual(errors, []); });
  } finally { await br.close(); server.close(); }
  done();
  function done() { if (failed.length) { console.error(`feature-texturelab: ${failed.length} failed:\n - ` + failed.join("\n - ")); process.exit(1); } console.log(`feature-texturelab: all ${n} checks passed`); }
})().catch((e) => { console.error(e); process.exit(1); });
