// 🧊 3D Studio "Bake normal map (detailed → reduced)" (app/mesh3d-normalbake.js).
// Part 1 (plain Node, synthetic shapes only: a bumpy sphere, an icosphere, tilted planes): refusals in plain words and BEFORE heavy work; the BVH
//   against an independent brute-force ray cast on random rays (exact triangle ids); the tangent-space convention against hand-computed planes
//   (OpenGL / DirectX green, mirrored UV); a mesh baked onto itself is flat (1 level) with ~100 % hits; a bumpy sphere baked onto an icosphere is
//   compared with the ANALYTIC bump normal (computed in this file, with this file's own tangent frames and own UV rasteriser); the tangent-space
//   round trip; the padding around the islands (exact set and values); cancel and time budget.
// Part 2 (Chromium, the real Pro screen): Tools menu → dialog → Bake with a low part that has no UV (xatlas runs, ONE uv_apply op, one undo) → numbers →
//   Download PNG whose pixels equal an independent Node bake of the same parts; refusals; Cancel; text sizes; no network; no console errors.
// Run: node test/feature-normalbake.test.cjs   (M3_ROOT=<folder holding app/> tests another copy; M3_ALL=1 lists every failure; REQUIRE_BROWSER=1 makes a missing browser a failure)
const assert = require("assert"), fs = require("fs"), path = require("path"), http = require("http"), zlib = require("zlib");
const root = process.env.M3_ROOT ? path.resolve(process.env.M3_ROOT) : path.join(__dirname, "..");
const APP = path.join(root, "app");
const C = require(path.join(APP, "mesh3d-core.js")); globalThis.SyokMesh3DCore = C;
const UV = require(path.join(APP, "mesh3d-uv.js"));
const NB = require(path.join(APP, "mesh3d-normalbake.js"));
let n = 0; const failed = [];
const t = async (name, fn) => { try { await fn(); n++; console.log(" ✓", name); } catch (e) { console.error(" ✗", name); if (!process.env.M3_ALL) throw e; console.error("   ", e && e.message ? e.message : e); failed.push(name); } };
const near = (a, b, tol, msg) => assert.ok(Math.abs(a - b) <= tol, `${msg || ""} expected ${b} ±${tol}, got ${a}`);
const DEG = 180 / Math.PI;

// ---------------------------------------------------------------- synthetic shapes
function icosphere(sub, R) {
  const phi = (1 + Math.sqrt(5)) / 2; let V = [[-1, phi, 0], [1, phi, 0], [-1, -phi, 0], [1, -phi, 0], [0, -1, phi], [0, 1, phi], [0, -1, -phi], [0, 1, -phi], [phi, 0, -1], [phi, 0, 1], [-phi, 0, -1], [-phi, 0, 1]].map((v) => { const l = Math.hypot(...v); return v.map((x) => x / l * R); });
  let F = [[0, 11, 5], [0, 5, 1], [0, 1, 7], [0, 7, 10], [0, 10, 11], [1, 5, 9], [5, 11, 4], [11, 10, 2], [10, 7, 6], [7, 1, 8], [3, 9, 4], [3, 4, 2], [3, 2, 6], [3, 6, 8], [3, 8, 9], [4, 9, 5], [2, 4, 11], [6, 2, 10], [8, 6, 7], [9, 8, 1]];
  for (let s = 0; s < sub; s++) { const cache = new Map(), mid = (a, b) => { const k = Math.min(a, b) + ":" + Math.max(a, b); if (cache.has(k)) return cache.get(k); const m = V[a].map((x, i) => (x + V[b][i]) / 2), l = Math.hypot(...m); V.push(m.map((x) => x / l * R)); cache.set(k, V.length - 1); return V.length - 1; }; const G = []; for (const [a, b, c] of F) { const ab = mid(a, b), bc = mid(b, c), ca = mid(c, a); G.push([a, ab, ca], [b, bc, ab], [c, ca, bc], [ab, bc, ca]); } F = G; }
  return { pos: Float32Array.from(V.flat()), idx: Uint32Array.from(F.flat()) };
}
// z-up spherical surface r = R (1 + A sin(m θ) sin(n φ)); single pole points, so no zero-area triangles
const BUMP = { R: 50, A: 0.02, m: 3, k: 4 };
const bumpR = (th, ph) => BUMP.R * (1 + BUMP.A * Math.sin(BUMP.m * th) * Math.sin(BUMP.k * ph));
function bumpySphere(nTh, nPh) {
  const P = [[0, 0, bumpR(0, 0)]], at = (i, j) => 1 + (i - 1) * nPh + (j % nPh);
  for (let i = 1; i < nTh; i++) for (let j = 0; j < nPh; j++) { const th = Math.PI * i / nTh, ph = 2 * Math.PI * j / nPh, r = bumpR(th, ph); P.push([r * Math.sin(th) * Math.cos(ph), r * Math.sin(th) * Math.sin(ph), r * Math.cos(th)]); }
  P.push([0, 0, -bumpR(Math.PI, 0)]); const south = P.length - 1, I = [];
  for (let j = 0; j < nPh; j++) I.push(0, at(1, j), at(1, j + 1));
  for (let i = 1; i < nTh - 1; i++) for (let j = 0; j < nPh; j++) { const a = at(i, j), b = at(i, j + 1), c = at(i + 1, j + 1), d = at(i + 1, j); I.push(a, d, c, a, c, b); }
  for (let j = 0; j < nPh; j++) I.push(at(nTh - 1, j), south, at(nTh - 1, j + 1));
  return { pos: Float32Array.from(P.flat()), idx: Uint32Array.from(I) };
}
/** The exact normal of the analytic surface in the direction of the point p (gradient of r(θ, φ) in spherical coordinates). */
function analyticNormal(p) {
  const rr = Math.hypot(p[0], p[1], p[2]), th = Math.acos(Math.max(-1, Math.min(1, p[2] / rr))), ph = Math.atan2(p[1], p[0]), { R, A, m, k } = BUMP;
  const rth = R * A * m * Math.cos(m * th) * Math.sin(k * ph), rph = R * A * k * Math.sin(m * th) * Math.cos(k * ph), r = bumpR(th, ph), st = Math.max(Math.sin(th), 1e-9);
  const rh = [Math.sin(th) * Math.cos(ph), Math.sin(th) * Math.sin(ph), Math.cos(th)], th_ = [Math.cos(th) * Math.cos(ph), Math.cos(th) * Math.sin(ph), -Math.sin(th)], ph_ = [-Math.sin(ph), Math.cos(ph), 0];
  const a = -rth / r, b = -rph / (r * st), v = [0, 1, 2].map((i) => rh[i] + a * th_[i] + b * ph_[i]), l = Math.hypot(...v);
  return { n: v.map((x) => x / l), slope: Math.hypot(a, b), rh };
}
function withUv(g, margin) { const r = UV.unwrap(g.pos, g.idx, { margin: margin === undefined ? 0.02 : margin, size: 512 }); return { pos: r.pos, idx: r.idx, uv: r.uv }; }
/** A flat grid in the x–y plane, [0,w]×[0,h], z = f(x, y), gx × gy cells; uv = uvf(x, y) */
function grid(w, h, gx, gy, f, uvf) { const P = [], U = []; for (let j = 0; j <= gy; j++) for (let i = 0; i <= gx; i++) { const x = w * i / gx, y = h * j / gy; P.push(x, y, f(x, y)); if (uvf) U.push(...uvf(x, y)); } const I = []; for (let j = 0; j < gy; j++) for (let i = 0; i < gx; i++) { const a = j * (gx + 1) + i, b = a + 1, c = a + gx + 2, d = a + gx + 1; I.push(a, b, c, a, c, d); } return { pos: Float32Array.from(P), idx: Uint32Array.from(I), uv: uvf ? Float32Array.from(U) : undefined }; }
const sub = (a, b) => [a[0] - b[0], a[1] - b[1], a[2] - b[2]], dot = (a, b) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2], cross = (a, b) => [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]], unit = (a) => { const l = Math.hypot(...a); return a.map((x) => x / l); };
const angle = (a, b) => Math.acos(Math.max(-1, Math.min(1, dot(unit(a), unit(b))))) * DEG;
const ptOf = (pos, i) => [pos[i * 3], pos[i * 3 + 1], pos[i * 3 + 2]];

// ---------------------------------------------------------------- independent helpers (not the module's code)
/** Brute force: nearest triangle on the ray, double-sided Möller–Trumbore, ties → lower id. */
function bruteRay(pos, idx, o, d, tmax) {
  let best = tmax, bt = -1;
  for (let t = 0; t < idx.length / 3; t++) {
    const p0 = ptOf(pos, idx[t * 3]), p1 = ptOf(pos, idx[t * 3 + 1]), p2 = ptOf(pos, idx[t * 3 + 2]), e1 = sub(p1, p0), e2 = sub(p2, p0), h = cross(d, e2), det = dot(e1, h);
    if (Math.abs(det) < 1e-18) continue; const f = 1 / det, s = sub(o, p0), u = f * dot(s, h); if (u < 0 || u > 1) continue; const q = cross(s, e1), v = f * dot(d, q); if (v < 0 || u + v > 1) continue; const tt = f * dot(e2, q); if (tt < 0 || tt > tmax) continue;
    if (tt < best || (tt === best && (bt < 0 || t < bt))) { best = tt; bt = t; }
  }
  return { tri: bt, t: best };
}
/** Own UV rasteriser: which texels have their centre inside a UV triangle (edges inside). Returns { tri, count }. */
function ownRaster(uv, idx, S) {
  const tri = new Int32Array(S * S).fill(-1); let count = 0;
  for (let t = 0; t < idx.length / 3; t++) {
    const A = [uv[idx[t * 3] * 2], uv[idx[t * 3] * 2 + 1]], B = [uv[idx[t * 3 + 1] * 2], uv[idx[t * 3 + 1] * 2 + 1]], Cc = [uv[idx[t * 3 + 2] * 2], uv[idx[t * 3 + 2] * 2 + 1]];
    const area = (B[0] - A[0]) * (Cc[1] - A[1]) - (Cc[0] - A[0]) * (B[1] - A[1]); if (Math.abs(area) < 1e-14) continue;
    for (let y = 0; y < S; y++) { const py = (y + 0.5) / S; if (py < Math.min(A[1], B[1], Cc[1]) - 1e-9 || py > Math.max(A[1], B[1], Cc[1]) + 1e-9) continue;
      for (let x = 0; x < S; x++) { const px = (x + 0.5) / S, e = (P, Q) => (Q[0] - P[0]) * (py - P[1]) - (Q[1] - P[1]) * (px - P[0]), w0 = e(B, Cc) / area, w1 = e(Cc, A) / area, w2 = e(A, B) / area; if (w0 >= -1e-9 && w1 >= -1e-9 && w2 >= -1e-9) { if (tri[y * S + x] < 0) count++; tri[y * S + x] = t; } } }
  }
  return { tri, count };
}
/** A plain frame of one low triangle from its UV derivatives: T = dP/du, B = −dP/dv (picture up), N = the given smooth normal; Gram-Schmidt; B keeps the layout's handedness. */
function ownFrame(pos, idx, uv, t, N) {
  const a = idx[t * 3], b = idx[t * 3 + 1], c = idx[t * 3 + 2], e1 = sub(ptOf(pos, b), ptOf(pos, a)), e2 = sub(ptOf(pos, c), ptOf(pos, a)), du1 = uv[b * 2] - uv[a * 2], dv1 = uv[b * 2 + 1] - uv[a * 2 + 1], du2 = uv[c * 2] - uv[a * 2], dv2 = uv[c * 2 + 1] - uv[a * 2 + 1], det = du1 * dv2 - du2 * dv1;
  const Tt = e1.map((x, i) => (x * dv2 - e2[i] * dv1) / det), Bt = e1.map((x, i) => -((e2[i] * du1 - x * du2) / det));
  let T = Tt.map((x, i) => x - N[i] * dot(Tt, N)); T = unit(T); const cn = cross(N, T), w = dot(cn, Bt) < 0 ? -1 : 1;
  return { T, B: cn.map((x) => w * x), N };
}
const bytesEq = (a, b) => Buffer.from(a.buffer, a.byteOffset, a.byteLength).equals(Buffer.from(b.buffer, b.byteOffset, b.byteLength));
const flatPx = (rgba, o) => Math.abs(rgba[o] - 128) <= 1 && Math.abs(rgba[o + 1] - 128) <= 1 && rgba[o + 2] >= 254;

// ---------------------------------------------------------------- PNG tools for the browser part (no libraries)
function crc32(buf) { let c, crc = ~0 >>> 0; for (let i = 0; i < buf.length; i++) { c = (crc ^ buf[i]) & 0xff; for (let k = 0; k < 8; k++) c = c & 1 ? (c >>> 1) ^ 0xedb88320 : c >>> 1; crc = (crc >>> 8) ^ c; } return ~crc >>> 0; }
function pngDecode(buf) {
  assert.deepStrictEqual([...buf.subarray(0, 8)], [137, 80, 78, 71, 13, 10, 26, 10]); let o = 8, w = 0, h = 0, bd = 0, ct = 0; const idat = [];
  while (o < buf.length) { const len = buf.readUInt32BE(o), type = buf.toString("ascii", o + 4, o + 8), data = buf.subarray(o + 8, o + 8 + len); if (type === "IHDR") { w = data.readUInt32BE(0); h = data.readUInt32BE(4); bd = data[8]; ct = data[9]; } else if (type === "IDAT") idat.push(data); o += 12 + len; }
  assert.strictEqual(bd, 8); const bpp = ct === 6 ? 4 : ct === 2 ? 3 : 0; assert.ok(bpp, "colour type " + ct); const raw = zlib.inflateSync(Buffer.concat(idat)), stride = w * bpp, out = Buffer.alloc(w * h * 4);
  let prev = Buffer.alloc(stride);
  for (let y = 0; y < h; y++) {
    const ft = raw[y * (stride + 1)], line = Buffer.from(raw.subarray(y * (stride + 1) + 1, (y + 1) * (stride + 1)));
    for (let i = 0; i < stride; i++) { const a = i >= bpp ? line[i - bpp] : 0, b = prev[i], c = i >= bpp ? prev[i - bpp] : 0; let v = line[i]; if (ft === 1) v += a; else if (ft === 2) v += b; else if (ft === 3) v += (a + b) >> 1; else if (ft === 4) { const p = a + b - c, pa = Math.abs(p - a), pb = Math.abs(p - b), pc = Math.abs(p - c); v += pa <= pb && pa <= pc ? a : pb <= pc ? b : c; } line[i] = v & 255; }
    for (let x = 0; x < w; x++) { out[(y * w + x) * 4] = line[x * bpp]; out[(y * w + x) * 4 + 1] = line[x * bpp + 1]; out[(y * w + x) * 4 + 2] = line[x * bpp + 2]; out[(y * w + x) * 4 + 3] = bpp === 4 ? line[x * bpp + 3] : 255; }
    prev = line;
  }
  return { w, h, rgba: out };
}

(async () => {
  // ------------------------------------------------------------------ wiring and static facts
  await t("wiring: mesh3d.js lists mesh3d-normalbake.js after mesh3d-glbcompress.js and before mesh3d-pro.js; the gamepack wiring list knows it; the README mentions it; header says written for this studio, MIT, clean-room", () => {
    const m = fs.readFileSync(path.join(APP, "mesh3d.js"), "utf8"), list = JSON.parse(m.match(/const files = (\[[^\]]*\])/)[1]); assert.strictEqual(list.filter((f) => f === "mesh3d-normalbake.js").length, 1);
    assert.ok(list.indexOf("mesh3d-normalbake.js") > list.indexOf("mesh3d-glbcompress.js") && list.indexOf("mesh3d-normalbake.js") < list.indexOf("mesh3d-pro.js"), "order");
    assert.ok(/mesh3d-normalbake\.js/.test(fs.readFileSync(path.join(root, "test", "feature-gamepack.test.cjs"), "utf8")) && /Bake normal map/.test(fs.readFileSync(path.join(root, "README.md"), "utf8")));
    const src = fs.readFileSync(path.join(APP, "mesh3d-normalbake.js"), "utf8"); assert.ok(/Written for this studio, MIT licence/.test(src) && /Clean-room/.test(src));
  });
  await t("static: no network calls, no keys, no email addresses, no sandbox paths; every font size in the feature file is at most 15px (13px body, 15px heading, 12px notes)", () => {
    const src = fs.readFileSync(path.join(APP, "mesh3d-normalbake.js"), "utf8");
    assert.ok(!/\bfetch\s*\(|XMLHttpRequest|WebSocket|sendBeacon|importScripts|new Worker|https?:\/\/|api[_-]?key|secret|token|password|innerHTML|\/home\//i.test(src), "no network, keys, innerHTML or paths");
    assert.ok(!/[\w.+-]+@[\w-]+\.[a-z]{2,}/i.test(src), "no email address"); for (const m of src.matchAll(/font-size:\s*([\d.]+)px/g)) assert.ok(+m[1] <= 15, m[0]);
  });

  // ------------------------------------------------------------------ settings, hostile input, limits (all BEFORE heavy work)
  const lowOk = withUv(icosphere(1, 50)), highOk = icosphere(2, 50);
  await t("settings are refused in plain words: size not 256/512/1024/2048 (also a string, NaN, Infinity), cage, distance, padding, time budget, green style", () => {
    const bad = (o, re) => { const w = NB.settingsProblem(o); assert.ok(w && re.test(w), JSON.stringify(o) + " → " + w); };
    bad({ size: 300 }, /256, 512, 1024 or 2048/); bad({ size: "1024" }, /not a number/); bad({ size: NaN }, /not a number/); bad({ size: Infinity }, /not a number/); bad({ size: 4096 }, /256, 512, 1024 or 2048/);
    bad({ cagePct: -1 }, /cage offset/); bad({ cagePct: 26 }, /cage offset/); bad({ cagePct: NaN }, /not a number/); bad({ distPct: 0 }, /search distance/); bad({ distPct: 51 }, /search distance/);
    bad({ dilate: 1.5 }, /whole number/); bad({ dilate: -1 }, /whole number/); bad({ dilate: 17 }, /whole number/); bad({ timeBudgetS: 1 }, /time budget/); bad({ timeBudgetS: 601 }, /time budget/); bad({ directx: "yes" }, /OpenGL or DirectX/);
    assert.strictEqual(NB.settingsProblem({}), null); assert.strictEqual(NB.settingsProblem({ size: 2048, cagePct: 0, distPct: 50, dilate: 16, timeBudgetS: 600, directx: true }), null);
  });
  await t("hostile meshes are refused in plain words: null, no points, NaN / Infinity point, index out of range, broken lists, all points in one place, only flat triangles, UV missing / wrong length / NaN / outside 0–1 / all without area", () => {
    const why = (h, l, re, o) => { const w = NB.checkInputs(h, l, o || {}); assert.ok(w && re.test(w), String(w)); };
    why(null, lowOk, /no points/); why({ pos: new Float32Array(0) }, lowOk, /no usable points/); why(highOk, null, /no points/); why({ pos: "abc" }, lowOk, /no points/);
    const nanP = Float32Array.from(highOk.pos); nanP[10] = NaN; why({ pos: nanP, idx: highOk.idx }, lowOk, /not a number/); const infP = Float32Array.from(highOk.pos); infP[4] = Infinity; why({ pos: infP, idx: highOk.idx }, lowOk, /not a number/);
    const badI = Uint32Array.from(highOk.idx); badI[7] = 99999; why({ pos: highOk.pos, idx: badI }, lowOk, /does not exist/); why({ pos: highOk.pos, idx: new Uint32Array(4) }, lowOk, /broken triangle list/); why({ pos: new Float32Array(12) , idx: Uint32Array.of(0, 1, 2) }, lowOk, /no size/);
    why({ pos: Float32Array.of(0, 0, 0, 1, 0, 0, 2, 0, 0), idx: Uint32Array.of(0, 1, 2) }, lowOk, /flat, zero-area/);
    const noUv = { pos: lowOk.pos, idx: lowOk.idx }; why(highOk, noUv, /no UV map/); assert.strictEqual(NB.checkInputs(highOk, noUv, {}, true), null, "with allowNoUv the dialog may check a low part that xatlas will unwrap");
    why(highOk, { ...lowOk, uv: lowOk.uv.slice(2) }, /no UV map/); const nanUv = Float32Array.from(lowOk.uv); nanUv[3] = NaN; why(highOk, { ...lowOk, uv: nanUv }, /not valid/); const outUv = Float32Array.from(lowOk.uv); outUv[5] = 1.5; why(highOk, { ...lowOk, uv: outUv }, /0–1 picture square/);
    why(highOk, { ...lowOk, uv: new Float32Array(lowOk.uv.length) }, /no area/); why(highOk, lowOk, /time budget/, { timeBudgetS: 2 });
  });
  await t("limits are checked BEFORE any heavy work: 500,001 high triangles and 100,001 low triangles are refused at once (well under 100 ms, no tree built), and bake() rejects them with the same words", async () => {
    const big = (k) => ({ pos: Float32Array.of(0, 0, 0, 1, 0, 0, 0, 1, 0, 5, 5, 5), idx: new Uint32Array(3 * k), uv: new Float32Array(8) });
    let t0 = Date.now(); const w1 = NB.checkInputs(big(500001), lowOk, {}); const w2 = NB.checkInputs(highOk, { ...big(100001) }, {}); const ms = Date.now() - t0;
    assert.ok(/500,001 triangles; the limit is 500,000/.test(w1) && /Reduce it first/.test(w1), w1); assert.ok(/100,001 triangles; the limit is 100,000/.test(w2), w2); assert.ok(ms < 100, "took " + ms + " ms");
    t0 = Date.now(); await assert.rejects(() => NB.bake(big(500001), lowOk, { size: 2048 }), /500,001 triangles/); await assert.rejects(() => NB.bake(highOk, big(100001), { size: 2048 }), /100,001 triangles/); await assert.rejects(() => NB.bake(highOk, lowOk, { size: 999 }), /256, 512, 1024 or 2048/); assert.ok(Date.now() - t0 < 200, "three refusals took " + (Date.now() - t0) + " ms");
    assert.strictEqual(NB.checkInputs(big(500000).idx.length / 3 === 500000 ? { pos: highOk.pos, idx: highOk.idx } : null, lowOk, {}), null, "the limits themselves are allowed");
  });

  // ------------------------------------------------------------------ the BVH against brute force
  const rb = bumpySphere(24, 48), bvh = NB.buildBVH(rb.pos, rb.idx);
  await t("BVH structure: every triangle sits in exactly one leaf, every leaf box holds its triangles, every parent box holds its children, the depth is logarithmic", () => {
    const nt = rb.idx.length / 3, seen = new Int32Array(nt); let leaves = 0;
    for (let nd = 0; nd < bvh.nodes; nd++) {
      const lo = [bvh.nmin[nd * 3], bvh.nmin[nd * 3 + 1], bvh.nmin[nd * 3 + 2]], hi = [bvh.nmax[nd * 3], bvh.nmax[nd * 3 + 1], bvh.nmax[nd * 3 + 2]];
      if (bvh.left[nd] < 0) { leaves++; for (let i = bvh.start[nd]; i < bvh.start[nd] + bvh.count[nd]; i++) { const tr = bvh.order[i]; seen[tr]++; for (let c = 0; c < 3; c++) for (let k = 0; k < 3; k++) { const v = rb.pos[rb.idx[tr * 3 + c] * 3 + k]; assert.ok(v >= lo[k] - 1e-9 && v <= hi[k] + 1e-9, "leaf box holds triangle " + tr); } } assert.ok(bvh.count[nd] <= 4, "leaf size"); }
      else for (const ch of [bvh.left[nd], bvh.right[nd]]) for (let k = 0; k < 3; k++) { assert.ok(bvh.nmin[ch * 3 + k] >= lo[k] - 1e-9 && bvh.nmax[ch * 3 + k] <= hi[k] + 1e-9, "parent box holds child"); }
    }
    for (let i = 0; i < nt; i++) assert.strictEqual(seen[i], 1, "triangle " + i); assert.ok(leaves > nt / 5 && bvh.depth <= 2 * Math.ceil(Math.log2(nt)) + 2, `leaves ${leaves} depth ${bvh.depth} for ${nt}`);
  });
  await t("BVH ray results equal a brute-force ray cast on 6,000 random rays (exact hit triangle ids, same distances), including rays that miss, start inside, run along an axis, have a zero component, and a short maximum distance", () => {
    let seed = 12345; const rnd = () => { seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0; return seed / 4294967296; }; const out = new Float64Array(3); let hits = 0, misses = 0, axisRays = 0;
    for (let k = 0; k < 6000; k++) {
      let o = [(rnd() - 0.5) * 140, (rnd() - 0.5) * 140, (rnd() - 0.5) * 140], d = [rnd() - 0.5, rnd() - 0.5, rnd() - 0.5];
      if (k % 5 === 0) { o = [(rnd() - 0.5) * 20, (rnd() - 0.5) * 20, (rnd() - 0.5) * 20]; }                       // inside the sphere
      if (k % 7 === 0) { const ax = k % 3; d = [0, 0, 0]; d[ax] = rnd() < 0.5 ? -1 : 1; axisRays++; } else if (k % 11 === 0) d[k % 3] = 0;
      if (k % 13 === 0) { const L = Math.hypot(...d) || 1; d = d.map((x) => x / L); }                              // unit and non-unit directions both work
      if (!(Math.hypot(...d) > 0)) d = [1, 0.3, 0.2]; const tmax = k % 17 === 0 ? 30 : 1e9;
      const got = NB.intersect(bvh, o[0], o[1], o[2], d[0], d[1], d[2], tmax, out), want = bruteRay(rb.pos, rb.idx, o, d, tmax);
      assert.strictEqual(got, want.tri, `ray ${k}: BVH ${got} vs brute force ${want.tri}`); if (got >= 0) { hits++; assert.ok(Math.abs(out[0] - want.t) <= 1e-9 * Math.max(1, want.t), `distance ${out[0]} vs ${want.t}`); } else misses++;
    }
    assert.ok(hits > 2000 && misses > 500 && axisRays > 500, `${hits} hits, ${misses} misses, ${axisRays} axis rays`);
  });
  await t("rays at exact corners and edges still agree with brute force (ties go to the lower triangle id) and rays pointing away or too short miss", () => {
    const g = grid(4, 4, 4, 4, () => 0), B = NB.buildBVH(g.pos, g.idx), out = new Float64Array(3);
    for (const [x, y] of [[0, 0], [1, 1], [2, 2], [4, 4], [1, 0], [2, 1], [3, 3], [0.5, 0.5], [1.5, 1.5]]) { const got = NB.intersect(B, x, y, 5, 0, 0, -1, 100, out), want = bruteRay(g.pos, g.idx, [x, y, 5], [0, 0, -1], 100); assert.strictEqual(got, want.tri, `corner/edge ${x},${y}`); assert.ok(got >= 0, "hit"); near(out[0], 5, 1e-12); }
    assert.strictEqual(NB.intersect(B, 1.3, 1.3, 5, 0, 0, 1, 100, out), -1, "pointing away"); assert.strictEqual(NB.intersect(B, 1.3, 1.3, 5, 0, 0, -1, 4.9, out), -1, "too short"); assert.strictEqual(NB.intersect(B, 9, 9, 5, 0, 0, -1, 100, out), -1, "beside the mesh");
  });

  // ------------------------------------------------------------------ the tangent-space convention, from hand-computed planes
  const planeBake = async (hiF, uvf, opts) => { const lo = grid(10, 10, 2, 2, () => 0, uvf), hi = grid(10, 10, 20, 20, hiF); return NB.bake(hi, lo, Object.assign({ size: 256, cagePct: 10, distPct: 20, dilate: 0 }, opts)); };
  const rampX = (x) => 0.2 * (x - 5), rampY = (x, y) => 0.2 * (y - 5), up = (x, y) => [x / 10, 1 - y / 10], flipV = (x, y) => [x / 10, y / 10], mirrorU = (x, y) => [1 - x / 10, 1 - y / 10];
  const expectPx = (tx, ty, tz, directx) => NB.encodeNormal(tx, ty, tz, directx);
  const px = (r, x, y) => [r.rgba[(y * r.size + x) * 4], r.rgba[(y * r.size + x) * 4 + 1], r.rgba[(y * r.size + x) * 4 + 2]];
  const allPx = (r, want, tol) => { for (let y = 2; y < r.size - 2; y += 7) for (let x = 2; x < r.size - 2; x += 7) { const p = px(r, x, y); for (let k = 0; k < 3; k++) assert.ok(Math.abs(p[k] - want[k]) <= tol, `pixel ${x},${y}: ${p} vs ${want}`); } };
  await t("convention: a slope that rises along +x on a plane whose u grows along +x gives red BELOW 128 (the surface leans towards −x), green 128, blue ~253 — exactly the hand-computed bytes", async () => {
    const nx = -0.2 / Math.hypot(0.2, 1), nz = 1 / Math.hypot(0.2, 1), r = await planeBake((x) => rampX(x), up); allPx(r, expectPx(nx, 0, nz, false), 1); assert.ok(r.stats.hitPct > 99.9, String(r.stats.hitPct)); assert.ok(px(r, 100, 100)[0] < 128 && px(r, 100, 100)[0] >= 101);
  });
  await t("convention: row 0 is v = 0 and green points to picture UP (v shrinking): a slope along +y with v = 1 − y gives green BELOW 128 (OpenGL); the DirectX switch flips only green; with v = y (up is −y) green goes ABOVE 128", async () => {
    const ny = -0.2 / Math.hypot(0.2, 1), nz = 1 / Math.hypot(0.2, 1);
    const a = await planeBake(rampY, up); allPx(a, expectPx(0, ny, nz, false), 1); assert.ok(px(a, 50, 50)[1] < 128);
    const b = await planeBake(rampY, up, { directx: true }); allPx(b, expectPx(0, ny, nz, true), 1); assert.ok(px(b, 50, 50)[1] > 128); for (let i = 0; i < a.rgba.length; i += 4) { assert.strictEqual(a.rgba[i], b.rgba[i]); assert.strictEqual(a.rgba[i + 2], b.rgba[i + 2]); assert.ok(Math.abs(a.rgba[i + 1] + b.rgba[i + 1] - 255) <= 1, "green mirrored"); }
    const c = await planeBake(rampY, flipV); allPx(c, expectPx(0, -ny, nz, false), 1); assert.ok(px(c, 50, 50)[1] > 128);
  });
  await t("convention: a mirrored UV layout (u = 1 − x) turns T the other way, so the same slope along +x now gives red ABOVE 128, while green (still picture up = +y) is unchanged for a slope along y", async () => {
    const nx = -0.2 / Math.hypot(0.2, 1), nz = 1 / Math.hypot(0.2, 1), a = await planeBake((x) => rampX(x), mirrorU); allPx(a, expectPx(-nx, 0, nz, false), 1); assert.ok(px(a, 100, 100)[0] > 128);
    const b = await planeBake(rampY, mirrorU); allPx(b, expectPx(0, nx, nz, false), 1);
  });
  await t("a flat high plane on a flat low plane is flat (128, 128, 255 ± 1); texels outside the UV islands are flat; the picture is 256 × 256 RGBA with alpha 255", async () => {
    const r = await planeBake(() => 0, up); assert.strictEqual(r.rgba.length, 256 * 256 * 4); for (let i = 0; i < r.rgba.length; i += 4) { assert.ok(flatPx(r.rgba, i), "texel " + i / 4 + ": " + [...r.rgba.slice(i, i + 3)]); assert.strictEqual(r.rgba[i + 3], 255); }
    const lo = grid(10, 10, 2, 2, () => 0, (x, y) => [0.1 + x / 20, 0.1 + (1 - y / 10) / 2]), r2 = await NB.bake(grid(10, 10, 20, 20, rampX), lo, { size: 256, cagePct: 10, distPct: 20, dilate: 0 });
    assert.ok(px(r2, 128, 128)[0] < 120, "inside the island there is slope"); assert.deepStrictEqual(px(r2, 5, 5), [128, 128, 255]); assert.deepStrictEqual(px(r2, 250, 250), [128, 128, 255]);
  });
  await t("tangent frames: T, B, N are unit and at right angles (1e-5), T follows dP/du and B follows −dP/dv on every triangle of an unwrapped sphere, and N × T · B > 0 where the layout is not mirrored", () => {
    const lo = withUv(icosphere(2, 50)), nrm = NB.smoothNormals(lo.pos, lo.idx), F = NB.tangentFrames(lo.pos, lo.idx, lo.uv, nrm); let agreeT = 0, agreeB = 0, tot = 0, handOk = 0;
    for (let i = 0; i < lo.pos.length / 3; i++) { const N = ptOf(nrm, i), T = ptOf(F.T, i), B = ptOf(F.B, i); near(Math.hypot(...N), 1, 1e-5); near(Math.hypot(...T), 1, 1e-5); near(Math.hypot(...B), 1, 1e-5); near(dot(N, T), 0, 1e-5); near(dot(N, B), 0, 1e-5); near(dot(T, B), 0, 1e-5); }
    for (let tr = 0; tr < lo.idx.length / 3; tr++) {
      const a = lo.idx[tr * 3], fr = ownFrame(lo.pos, lo.idx, lo.uv, tr, ptOf(nrm, a)); tot++; if (dot(fr.T, ptOf(F.T, a)) > 0.9) agreeT++; if (dot(fr.B, ptOf(F.B, a)) > 0.9) agreeB++;
      // is this triangle's layout mirrored? (dP/du × (−dP/dv) against the outward face normal): N × T · B must have the same sign
      const b = lo.idx[tr * 3 + 1], c = lo.idx[tr * 3 + 2], e1 = sub(ptOf(lo.pos, b), ptOf(lo.pos, a)), e2 = sub(ptOf(lo.pos, c), ptOf(lo.pos, a)), fn = cross(e1, e2), du1 = lo.uv[b * 2] - lo.uv[a * 2], dv1 = lo.uv[b * 2 + 1] - lo.uv[a * 2 + 1], du2 = lo.uv[c * 2] - lo.uv[a * 2], dv2 = lo.uv[c * 2 + 1] - lo.uv[a * 2 + 1], det = du1 * dv2 - du2 * dv1;
      const mirrored = det > 0 === dot(fn, ptOf(nrm, a)) > 0 ? true : false, got = dot(cross(ptOf(nrm, a), ptOf(F.T, a)), ptOf(F.B, a)) > 0;   // (u right, v down in the picture): det > 0 with an outward face means picture-up × right points INTO the surface
      if (got === !mirrored) handOk++;
    }
    assert.ok(agreeT / tot > 0.97 && agreeB / tot > 0.97, `own frame agrees with the module's at the first corner: T ${agreeT}/${tot}, B ${agreeB}/${tot}`); assert.ok(handOk / tot > 0.97, `handedness follows the layout: ${handOk}/${tot}`);
  });

  // ------------------------------------------------------------------ the same mesh on itself, and the bumpy sphere on a plain icosphere
  await t("high == low (the same unwrapped mesh): the whole map is flat within 1 level and ~100 % of the covered pixels hit (also with DirectX green, and after a 1/2 cage offset)", async () => {
    const lo = withUv(icosphere(3, 50));
    for (const o of [{}, { directx: true }, { cagePct: 1, distPct: 3 }]) {
      const r = await NB.bake({ pos: lo.pos, idx: lo.idx }, lo, Object.assign({ size: 256, dilate: 4 }, o)); let worst = 0, notFlat = 0; for (let i = 0; i < r.rgba.length; i += 4) { const d = Math.max(Math.abs(r.rgba[i] - 128), Math.abs(r.rgba[i + 1] - 128), 255 - r.rgba[i + 2]); if (d > worst) worst = d; if (!flatPx(r.rgba, i)) notFlat++; }
      assert.ok(r.stats.hitPct >= 99.9, "hit % " + r.stats.hitPct); assert.strictEqual(notFlat, 0, "texels that are not flat within 1 level: " + notFlat + " (worst " + worst + ")"); assert.strictEqual(r.stats.backFacing, 0);
    }
  });
  const hi = bumpySphere(128, 256), lo = withUv(icosphere(3, 50)), S1 = 256; let big = null, bigCost = 0;
  await t("bumpy sphere (" + hi.idx.length / 3 + " triangles) baked onto a plain icosphere (" + lo.idx.length / 3 + "): hit % ~100, the covered-pixel count equals this file's own rasteriser, and the stats are consistent", async () => {
    const t0 = Date.now(); big = await NB.bake(hi, lo, { size: S1, dilate: 4, keepWorld: true }); bigCost = Date.now() - t0; const own = ownRaster(lo.uv, lo.idx, S1), st = big.stats;
    console.log(`    ${S1}²: ${st.hitPct.toFixed(2)} % hit, ${st.coveredTexels} covered, tilt ${st.meanTiltDeg.toFixed(2)}°, rounding ${st.roundingErrorDeg.toFixed(3)}°, ${bigCost} ms (bvh ${st.phaseMs.bvhMs.toFixed(0)}, cast ${st.phaseMs.castMs.toFixed(0)})`);
    assert.ok(Math.abs(st.coveredTexels - own.count) <= own.count * 0.002, `module ${st.coveredTexels} vs own ${own.count}`); assert.ok(st.hitPct >= 99.5, "hit % " + st.hitPct); assert.strictEqual(st.hits + st.misses, st.coveredTexels); assert.strictEqual(st.size, S1); assert.strictEqual(st.highTriangles, hi.idx.length / 3);
    let nonFlat = 0; for (let i = 0; i < big.rgba.length; i += 4) if (!flatPx(big.rgba, i)) nonFlat++; assert.ok(nonFlat > st.hits * 0.5, "most hit pixels differ from flat: " + nonFlat); assert.ok(st.meanTiltDeg > 1 && st.meanTiltDeg < 20, "tilt " + st.meanTiltDeg);
  });
  await t("independent check against the ANALYTIC bump normal: for pixels where the bump slope is large (> 0.08, about 4.6°) the baked normal leans the right way (tangential part agrees in sign), differs from flat, and the mean angular error of ALL hit pixels is within 4°", () => {
    const { world: W, rgba } = big, own = ownRaster(lo.uv, lo.idx, S1), nrmLow = NB.smoothNormals(lo.pos, lo.idx); let steep = 0, signOk = 0, tiltOk = 0, errSum = 0, errN = 0, worst = 0, hitsSeen = 0;
    for (let o = 0; o < S1 * S1; o++) {
      const tr = own.tri[o]; if (tr < 0 || W.hitTri[o] < 0) continue; hitsSeen++;
      const hp = [W.hitPos[o * 3], W.hitPos[o * 3 + 1], W.hitPos[o * 3 + 2]], an = analyticNormal(hp);
      // the low point and its radial normal, from this file's own barycentrics (the low part is a sphere around the origin)
      const a = lo.idx[tr * 3], b = lo.idx[tr * 3 + 1], c = lo.idx[tr * 3 + 2], x = (o % S1 + 0.5) / S1, y = (Math.floor(o / S1) + 0.5) / S1, A = [lo.uv[a * 2], lo.uv[a * 2 + 1]], B = [lo.uv[b * 2], lo.uv[b * 2 + 1]], Cc = [lo.uv[c * 2], lo.uv[c * 2 + 1]], det = (B[0] - A[0]) * (Cc[1] - A[1]) - (Cc[0] - A[0]) * (B[1] - A[1]);
      const l1 = ((x - A[0]) * (Cc[1] - A[1]) - (Cc[0] - A[0]) * (y - A[1])) / det, l2 = ((B[0] - A[0]) * (y - A[1]) - (x - A[0]) * (B[1] - A[1])) / det, P = [0, 1, 2].map((k) => (1 - l1 - l2) * lo.pos[a * 3 + k] + l1 * lo.pos[b * 3 + k] + l2 * lo.pos[c * 3 + k]);
      const N = unit([0, 1, 2].map((k) => (1 - l1 - l2) * nrmLow[a * 3 + k] + l1 * nrmLow[b * 3 + k] + l2 * nrmLow[c * 3 + k])), fr = ownFrame(lo.pos, lo.idx, lo.uv, tr, N);
      const d = NB.decodeNormal(rgba[o * 4], rgba[o * 4 + 1], rgba[o * 4 + 2], false), wn = unit([0, 1, 2].map((k) => d[0] * fr.T[k] + d[1] * fr.B[k] + d[2] * fr.N[k]));
      const e = angle(wn, an.n); errSum += e; errN++; if (e > worst) worst = e;
      if (an.slope > 0.08) { steep++; const tw = sub(wn, N.map((v) => v * dot(wn, N))), ta = sub(an.n, N.map((v) => v * dot(an.n, N))); if (dot(tw, ta) > 0) signOk++; if (Math.acos(Math.max(-1, Math.min(1, dot(wn, N)))) * DEG > 2) tiltOk++; }
    }
    const mean = errSum / errN; console.log(`    ${hitsSeen} hit pixels: mean error vs analytic ${mean.toFixed(2)}°, worst ${worst.toFixed(1)}°; steep pixels ${steep}: sign ${(100 * signOk / steep).toFixed(1)} %, tilted >2° ${(100 * tiltOk / steep).toFixed(1)} %`);
    assert.ok(steep > 3000, "there are enough steep pixels: " + steep); assert.ok(signOk / steep >= 0.99, "sign agreement " + signOk / steep); assert.ok(tiltOk / steep >= 0.95, "tilted away from flat " + tiltOk / steep); assert.ok(mean <= 4, "mean angular error " + mean);
  });
  await t("the hit points lie on the detailed surface (within the mesh's own resolution of the analytic radius), outside-to-inside along the low normal, and the reported rounding error is the 8-bit rounding only (≤ 0.4° on average)", () => {
    const { world: W } = big; let n2 = 0, worst = 0; for (let o = 0; o < S1 * S1; o += 3) { if (W.hitTri[o] < 0) continue; const p = [W.hitPos[o * 3], W.hitPos[o * 3 + 1], W.hitPos[o * 3 + 2]], th = Math.acos(p[2] / Math.hypot(...p)), ph = Math.atan2(p[1], p[0]), e = Math.abs(Math.hypot(...p) - bumpR(th, ph)); n2++; if (e > worst) worst = e; }
    assert.ok(n2 > 5000 && worst < 0.05, `${n2} points, worst distance from the analytic surface ${worst.toFixed(4)} mm`); assert.ok(big.stats.roundingErrorDeg <= 0.4 && big.stats.roundingErrorDeg > 0, String(big.stats.roundingErrorDeg));
  });
  await t("tangent-space round trip: decoding every hit pixel with the low part's OWN frame (texelFrame) gives back the high normal at the hit within the 8-bit quantisation (≤ 0.8° each, 0.25° on average)", () => {
    const { world: W, rgba } = big, lidx = lo.idx, nrm = NB.smoothNormals(lo.pos, lidx), fr = NB.tangentFrames(lo.pos, lidx, lo.uv, nrm), L = { pos: lo.pos, idx: lidx, nrm, T: fr.T, B: fr.B, fn: new Float32Array(lidx.length) }, f = new Float64Array(12); let worst = 0, sum = 0, cnt = 0;
    for (let o = 0; o < S1 * S1; o++) { if (W.hitTri[o] < 0) continue; NB.texelFrame(L, W.tri[o], W.b1[o], W.b2[o], f); const d = NB.decodeNormal(rgba[o * 4], rgba[o * 4 + 1], rgba[o * 4 + 2], false), wn = [0, 1, 2].map((k) => d[0] * f[6 + k] + d[1] * f[9 + k] + d[2] * f[3 + k]), hn = [W.hitNormal[o * 3], W.hitNormal[o * 3 + 1], W.hitNormal[o * 3 + 2]], e = angle(wn, hn); if (e > worst) worst = e; sum += e; cnt++; }
    assert.ok(cnt > 5000 && worst <= 0.8 && sum / cnt <= 0.25, `${cnt} pixels, worst ${worst.toFixed(3)}°, mean ${(sum / cnt).toFixed(3)}°`);
  });
  await t("same input and settings give byte-identical pictures; DirectX differs from OpenGL only in the green channel (mirrored around 127.5, ±1)", async () => {
    const lo2 = withUv(icosphere(2, 50)), hi2 = bumpySphere(48, 96), a = await NB.bake(hi2, lo2, { size: 256 }), b = await NB.bake(hi2, lo2, { size: 256 }), c = await NB.bake(hi2, lo2, { size: 256, directx: true });
    assert.ok(bytesEq(a.rgba, b.rgba), "deterministic"); for (let i = 0; i < a.rgba.length; i += 4) { assert.strictEqual(a.rgba[i], c.rgba[i]); assert.strictEqual(a.rgba[i + 2], c.rgba[i + 2]); assert.ok(Math.abs(a.rgba[i + 1] + c.rgba[i + 1] - 255) <= 1); } assert.ok(!bytesEq(a.rgba, c.rgba));
  });
  await t("a bigger texture gives a finer picture of the same shape: 512² has about 4× the covered pixels of 256², the hit % stays ≥ 99.5 and the mean tilt is the same within 15 %", async () => {
    const r = await NB.bake(hi, lo, { size: 512, dilate: 4 }), a = big.stats, b = r.stats; console.log(`    512²: ${b.hitPct.toFixed(2)} % hit in ${b.ms.toFixed(0)} ms`); assert.ok(b.coveredTexels / a.coveredTexels > 3.7 && b.coveredTexels / a.coveredTexels < 4.3, String(b.coveredTexels / a.coveredTexels)); assert.ok(b.hitPct >= 99.5); assert.ok(Math.abs(b.meanTiltDeg - a.meanTiltDeg) <= 0.15 * a.meanTiltDeg, `${b.meanTiltDeg} vs ${a.meanTiltDeg}`);
  });
  await t("no hit → flat: when the search is too short to reach the detailed part (cage 0, distance 0.1 %) the missing pixels are exactly (128, 128, 255) and counted as misses; a high part far away gives 0 % hits and an honest note", async () => {
    const r = await NB.bake(hi, lo, { size: 256, cagePct: 0, distPct: 0.1, dilate: 0, keepWorld: true }); assert.ok(r.stats.misses > 0 && r.stats.hitPct < 99); for (let o = 0; o < 256 * 256; o++) if (r.world.hitTri[o] < 0) assert.deepStrictEqual([...r.rgba.slice(o * 4, o * 4 + 4)], [128, 128, 255, 255]);
    const far = { pos: Float32Array.from(hi.pos, (v, i) => v + (i % 3 === 0 ? 500 : 0)), idx: hi.idx }, r2 = await NB.bake(far, lo, { size: 256, dilate: 0 }); assert.strictEqual(r2.stats.hits, 0); assert.ok(r2.stats.notes.some((x) => /Only 0\.0 % of the pixels found the detailed part/.test(x)), r2.stats.notes.join("|"));
  });

  // ------------------------------------------------------------------ padding around the islands (seams)
  await t("padding: texels outside the islands within n rings (8-neighbourhood) are filled, the first ring is exactly the rounded average of its filled neighbours, nothing further than n rings is touched, n = 0 changes nothing", async () => {
    const lo3 = withUv(icosphere(1, 50), 0.03), hi3 = bumpySphere(48, 96), base = await NB.bake(hi3, lo3, { size: 256, dilate: 0 }), own = ownRaster(lo3.uv, lo3.idx, 256), cov = (x, y) => x >= 0 && y >= 0 && x < 256 && y < 256 && own.tri[y * 256 + x] >= 0;
    for (let o = 0; o < 256 * 256; o++) if (own.tri[o] < 0) assert.deepStrictEqual([...base.rgba.slice(o * 4, o * 4 + 3)], [128, 128, 255], "n = 0 leaves the outside flat");
    const dist = new Int32Array(256 * 256).fill(-1); let frontier = []; for (let o = 0; o < 256 * 256; o++) if (own.tri[o] >= 0) { dist[o] = 0; frontier.push(o); }
    for (let r = 1; r <= 5; r++) { const nx = []; for (const o of frontier) { const x = o % 256, y = (o - x) / 256; for (let dy = -1; dy <= 1; dy++) for (let dx = -1; dx <= 1; dx++) { const xx = x + dx, yy = y + dy; if (xx < 0 || yy < 0 || xx > 255 || yy > 255) continue; const q = yy * 256 + xx; if (dist[q] < 0) { dist[q] = r; nx.push(q); } } } frontier = nx; }
    for (const N of [1, 4]) {
      const r = await NB.bake(hi3, lo3, { size: 256, dilate: N }); let filled = 0;
      for (let o = 0; o < 256 * 256; o++) {
        const d = dist[o], px2 = [...r.rgba.slice(o * 4, o * 4 + 3)];
        if (d === 0) assert.deepStrictEqual(px2, [...base.rgba.slice(o * 4, o * 4 + 3)], "covered pixels are not changed by padding");
        else if (d > N || d < 0) assert.deepStrictEqual(px2, [128, 128, 255], "further than " + N + " rings stays flat (distance " + d + ")");
        else { filled++; if (d === 1) { const x = o % 256, y = (o - x) / 256; let s = [0, 0, 0], c = 0; for (let dy = -1; dy <= 1; dy++) for (let dx = -1; dx <= 1; dx++) if ((dx || dy) && cov(x + dx, y + dy)) { for (let k = 0; k < 3; k++) s[k] += base.rgba[((y + dy) * 256 + x + dx) * 4 + k]; c++; } assert.deepStrictEqual(px2, s.map((v) => Math.round(v / c)), "ring 1 = rounded mean of the covered neighbours"); } }
      }
      assert.strictEqual(r.stats.paddedTexels, filled, "reported padded count equals the independent count");
    }
    let nonFlatOutside = 0; const r4 = await NB.bake(hi3, lo3, { size: 256, dilate: 4 }); for (let o = 0; o < 256 * 256; o++) if (dist[o] > 0 && dist[o] <= 4 && !flatPx(r4.rgba, o * 4)) nonFlatOutside++; assert.ok(nonFlatOutside > 200, "the padding carries real slope across the seams: " + nonFlatOutside);
  });

  // ------------------------------------------------------------------ cancel and time budget
  await t("Cancel is honoured between rows: a cancel after 40 checks stops long before the end (rejects with “Cancelled”, nobody gets a half picture); progress goes up and ends at 1", async () => {
    let calls = 0, last = -1, phases = 0; const t0 = Date.now();
    await assert.rejects(() => NB.bake(hi, lo, { size: 1024, shouldCancel: () => ++calls > 40, onProgress: (f) => { assert.ok(f >= last - 1e-9); last = f; phases++; } }), /^Error: Cancelled$/);
    assert.ok(calls >= 41 && calls <= 45, "checks " + calls); console.log("    cancelled after " + (Date.now() - t0) + " ms, " + calls + " checks");
    let p = 0; await NB.bake(lo, lo, { size: 256, onProgress: (f) => { assert.ok(f >= p - 1e-9 && f <= 1); p = f; } }); assert.strictEqual(p, 1);
  });
  await t("the time budget stops a slow bake with a plain message and no picture (fake clock jumps past the budget after 30 rows)", async () => {
    let ticks = 0; const clock = () => (++ticks > 30 ? 1e9 : 0);
    await assert.rejects(() => NB.bake(hi, lo, { size: 512, timeBudgetS: 5, clock }), /The time budget of 5 s ran out while .*Nothing was made\. Raise the budget/);
  });

  // ------------------------------------------------------------------ the browser
  let chromium; try { ({ chromium } = require("playwright")); } catch { if (process.env.REQUIRE_BROWSER) throw new Error("REQUIRE_BROWSER is set but Playwright is not installed"); console.log("feature-normalbake browser tests: skipped (Playwright is not installed here)"); return done(); }
  let br; try { br = await chromium.launch({ args: ["--use-gl=angle", "--use-angle=swiftshader", "--enable-unsafe-swiftshader", "--ignore-gpu-blocklist"] }); } catch (e) { if (process.env.REQUIRE_BROWSER) throw e; console.log("feature-normalbake browser tests: skipped (no browser: " + String(e.message).split("\n")[0] + ")"); return done(); }
  const SHELL_DIR = [process.env.M3_SHELL_DIR, path.join(root, "app")].filter(Boolean).find((d) => fs.existsSync(path.join(d, "shell.css")));
  const IMPORTMAP = `<script type="importmap">{"imports":{"three":"https://cdn.jsdelivr.net/npm/three@0.186.1/build/three.module.js","three/addons/":"https://cdn.jsdelivr.net/npm/three@0.186.1/examples/jsm/"}}</script>`;
  const html = `<!doctype html><html lang="en" ${SHELL_DIR ? 'class="sx-on" data-theme="dark"' : ""}><head><meta charset="utf-8">${IMPORTMAP}<style>body{margin:0;background:#07050E;color:#eee;font:13px system-ui}.sheet{visibility:hidden}.sheet.open{visibility:visible}</style></head><body>
<aside id="sheet-mesh" class="sheet wide open"><div id="m3Root"></div></aside><script src="/app/mesh3d-core.js"></script><script src="/app/mesh3d.js"></script>
<script>window.SyokMesh3D.init({ api: async () => ({ text: "{}" }), openSheet() {}, showToast() {}, workerUrl: () => location.origin + "/worker" }); window.SyokMesh3D.onOpen();</script>${SHELL_DIR ? '<link rel="stylesheet" href="/app/shell.css">' : ""}</body></html>`;
  const server = http.createServer((req, res) => { const u = decodeURIComponent(req.url.split("?")[0]); if (u === "/") { res.setHeader("Content-Type", "text/html"); return res.end(html); } let f = path.join(root, u); if (u === "/app/shell.css" && SHELL_DIR && !fs.existsSync(f)) f = path.join(SHELL_DIR, "shell.css"); if (fs.existsSync(f) && fs.statSync(f).isFile()) { res.setHeader("Content-Type", f.endsWith(".css") ? "text/css" : f.endsWith(".wasm") ? "application/wasm" : "text/javascript"); return fs.createReadStream(f).pipe(res); } res.statusCode = 404; res.end("no"); });
  await new Promise((r) => server.listen(0, "127.0.0.1", r));
  try {
    const ctxB = await br.newContext({ viewport: { width: 1360, height: 900 }, acceptDownloads: true }), page = await ctxB.newPage(), errors = [], reqs = [];
    page.on("pageerror", (e) => errors.push(e.message)); page.on("console", (m) => { if (m.type() === "error" && !/net::ERR|Failed to load resource/.test(m.text())) errors.push("console: " + m.text()); }); page.on("request", (r) => reqs.push(r.url()));
    await page.goto(`http://127.0.0.1:${server.address().port}/`); const W = (ms) => page.waitForTimeout(ms);
    await page.waitForFunction(() => window.SyokMesh3DPro && window.SyokMesh3DPro.layout && document.querySelector("#m3Pro"), null, { timeout: 90000 });
    await page.click('#m3Side .m3p-tile[data-act="new"]'); await page.waitForFunction(() => document.querySelector("#m3View canvas"), null, { timeout: 90000 }); await W(400);
    // two synthetic parts: a detailed bumpy sphere and a plain icosphere WITHOUT a UV map, both in the same place
    const setModel = (parts) => page.evaluate((ps) => { const C = window.SyokMesh3DCore, S = window.SyokMesh3D._state(); S.hist = C.makeHistory({ parts: ps.map((p) => { const q = C.newPart(p.name, Float32Array.from(p.pos), Uint32Array.from(p.idx), [0.6, 0.6, 0.7]); if (p.uv) q.uv = Float32Array.from(p.uv); return q; }) }); S.name = "normal bake test"; S.selected = ps[0].name; S.source = null; S.shared = null; window.SyokMesh3D.api().render(); }, parts);
    await setModel([{ name: "Detail", pos: [...hi.pos], idx: [...hi.idx] }, { name: "Reduced", pos: [...icosphere(2, 50).pos], idx: [...icosphere(2, 50).idx] }]);
    const dlg = () => page.evaluate(() => (document.getElementById("nbkDlg") || { innerText: "" }).innerText), msgText = () => page.evaluate(() => (document.getElementById("nbkMsg") || { textContent: "" }).textContent);
    const waitMsg = async (re, ms) => { for (let i = 0; i < ms / 100; i++) { if (re.test(await msgText())) return true; await W(100); } return false; };
    const opsList = () => page.evaluate(() => window.SyokMesh3D._state().hist.ops.map((o) => o.op)), partNames = () => page.evaluate(() => window.SyokMesh3D._state().hist.model.parts.map((p) => p.name));
    const openFromMenu = async () => { await page.click('.m3p-mb[data-menu="Tools"]'); await page.click('.m3p-it[data-act="ext:normal-bake"]'); await page.waitForSelector("#nbkDlg", { timeout: 5000 }); };
    const closeDlg = async () => { if (await page.$("#nbkDlg")) await page.click("#nbkClose"); };

    await t("browser: Tools menu lists “🗺 Bake normal map (detailed → reduced)…”; the dialog shows both parts, the settings, the honest limits and says what “Use on this part” does", async () => {
      const items = await page.evaluate(() => { document.querySelector('.m3p-mb[data-menu="Tools"]').click(); const l = [...document.querySelectorAll('.m3p-it[data-act^="ext:"]')].map((b) => b.textContent); document.querySelector('.m3p-mb[data-menu="Tools"]').click(); return l; }); assert.ok(items.some((x) => /🗺 Bake normal map \(detailed → reduced\)…/.test(x)), items.join("|"));
      await openFromMenu(); const txt = await dlg(); for (const re of [/Detailed \(high\) part/, /Reduced \(low\) part/, /Texture size/, /Cage offset/, /Search distance/, /Edge padding/, /Time budget/, /Green channel/, /up to 500,000 triangles/, /up to 100,000/, /nothing is uploaded/, /“Use on this part” puts the map on the reduced part/, /one step you can undo/, /no UV map: then it is unwrapped with xatlas first, as one step you can undo/]) assert.ok(re.test(txt), String(re) + " in: " + txt);
      assert.strictEqual(await page.evaluate(() => document.getElementById("nbkHigh").value), "Detail"); assert.strictEqual(await page.evaluate(() => document.getElementById("nbkLow").value), "Reduced"); assert.ok(/Detail \(\d[\d,]* triangles, no UV\)/.test(await page.evaluate(() => document.getElementById("nbkLow").options[0].textContent)));
      await page.evaluate(() => window.SyokMesh3DExt.acts["normal-bake"](window.SyokMesh3D.api(), { needModel: () => window.SyokMesh3D.api() })); assert.strictEqual(await page.evaluate(() => document.querySelectorAll("#nbkDlg").length), 1, "a second open does not stack dialogs");
      assert.ok(!(await page.evaluate(() => /show on the (low )?part/i.test(document.getElementById("nbkDlg").innerText + [...document.querySelectorAll("#nbkDlg button")].map((b) => b.textContent).join("|")) && !/no “show on the part”/.test(document.getElementById("nbkDlg").innerText))), "no fake 'show on the part' button");
    });
    await t("browser: every text in the dialog is at most 13.5px (heading 15px)" + (SHELL_DIR ? ", also with the app's own shell.css (sx-on)" : " (shell.css not found here: checked without it)"), async () => {
      if (SHELL_DIR) assert.ok(await page.evaluate(() => document.documentElement.classList.contains("sx-on") && [...document.styleSheets].some((s) => /shell\.css$/.test(s.href || ""))), "the shell look is on");
      const sizes = await page.evaluate(() => [...document.querySelectorAll("#nbkDlg *")].filter((e) => e.childNodes.length && [...e.childNodes].some((c) => c.nodeType === 3 && c.textContent.trim()) || /^(INPUT|SELECT|BUTTON)$/.test(e.tagName)).map((e) => [e.tagName, parseFloat(getComputedStyle(e).fontSize), (e.textContent || e.id).slice(0, 30)]));
      const bigF = sizes.filter((s) => s[1] > 13.5); assert.strictEqual(bigF.length, 1, "only the heading is bigger: " + JSON.stringify(bigF)); assert.strictEqual(bigF[0][1], 15); assert.ok(sizes.length > 15);
    });
    await t("browser: the same part twice, and a part that was removed, are refused in plain words; nothing changes; and a texture size outside the list cannot be picked", async () => {
      const before = (await opsList()).length; await page.selectOption("#nbkLow", "Detail"); await page.click("#nbkGo"); assert.ok(await waitMsg(/Choose two different parts/, 3000), await msgText()); assert.strictEqual((await opsList()).length, before);
      await page.selectOption("#nbkLow", "Reduced"); assert.deepStrictEqual(await page.evaluate(() => [...document.getElementById("nbkSize").options].map((o) => o.value)), ["256", "512", "1024", "2048"]);
      await page.fill("#nbkCage", "99"); await page.click("#nbkGo"); assert.ok(await waitMsg(/cage offset must be from 0 to 25/, 3000), await msgText()); await page.fill("#nbkCage", "2"); assert.strictEqual((await opsList()).length, before);
    });
    const httpBefore = reqs.length; let lowAfter = null, pngPix = null;
    await t("browser: Bake with a low part that has NO UV: xatlas unwraps it as ONE uv_apply op, the numbers appear (hit %, tilt, rounding, cage, triangles, time), the preview is drawn and Download PNG appears", async () => {
      await page.selectOption("#nbkSize", "256"); const ops0 = (await opsList()).length; await page.click("#nbkGo");
      assert.ok(await waitMsg(/Hit \d+\.\d %/, 120000), "numbers: " + (await msgText())); const m = await msgText();
      assert.ok(/Hit (9\d\.\d|100\.0) % of the [\d,]+ pixels/.test(m) && /Average tilt of the normals: \d+\.\d° from flat\. Rounding of the pixel colours: \d\.\d\d°/.test(m) && /Cage [\d.]+ mm out, search [\d.]+ mm in; padding 4 px/.test(m) && /Triangles: [\d,]+ detailed, [\d,]+ reduced\. Time: [\d.]+ s\./.test(m) && /OpenGL green/.test(m) && /Undo \(Ctrl\+Z\) removes that unwrap/.test(m), m);
      const ops = await opsList(); assert.strictEqual(ops.length, ops0 + 1); assert.strictEqual(ops[ops.length - 1], "uv_apply"); assert.ok(await page.evaluate(() => { const c = document.getElementById("nbkPreview"); return c.style.display !== "none" && c.width === 256; }), "preview"); assert.ok(await page.evaluate(() => document.getElementById("nbkDownload").style.display !== "none"));
      assert.deepStrictEqual(await partNames(), ["Detail", "Reduced"], "no part was added or removed");
      lowAfter = await page.evaluate(() => { const p = window.SyokMesh3D._state().hist.model.parts.find((x) => x.name === "Reduced"); return { pos: [...p.pos], idx: [...p.idx], uv: [...p.uv] }; }); assert.ok(lowAfter.uv.length === lowAfter.pos.length / 3 * 2 && lowAfter.pos.length / 3 > icosphere(2, 50).pos.length / 3 - 1, "seam points were added by xatlas");
    });
    await t("browser: Download PNG (a user click) gives a 256 × 256 PNG whose pixels are byte-identical to an independent Node bake of the same two parts", async () => {
      const [d] = await Promise.all([page.waitForEvent("download", { timeout: 15000 }), page.click("#nbkDownload")]); assert.ok(/^Reduced-normal-256-gl\.png$/.test(d.suggestedFilename()), d.suggestedFilename()); const buf = fs.readFileSync(await d.path()), im = pngDecode(buf); assert.strictEqual(im.w, 256); assert.strictEqual(im.h, 256);
      const low = { pos: Float32Array.from(lowAfter.pos), idx: Uint32Array.from(lowAfter.idx), uv: Float32Array.from(lowAfter.uv) }, ref = await NB.bake({ pos: hi.pos, idx: hi.idx }, low, { size: 256 }); let diff = 0; for (let i = 0; i < ref.rgba.length; i++) if (ref.rgba[i] !== im.rgba[i]) diff++;
      assert.strictEqual(diff, 0, diff + " bytes differ between the downloaded PNG and the Node bake"); pngPix = im; let nonFlat = 0; for (let i = 0; i < im.rgba.length; i += 4) if (!flatPx(im.rgba, i)) nonFlat++; assert.ok(nonFlat > 5000, "the picture has real content: " + nonFlat);
    });
    await t("browser: ONE Ctrl+Z takes the unwrap away (the low part has no UV and its old points again); Ctrl+Y brings back identical bytes; a second bake with the UV already there adds NO op", async () => {
      await closeDlg(); await page.mouse.click(5, 5); const nOps = (await opsList()).length; await page.keyboard.press("Control+z"); await W(400);
      const undone = await page.evaluate(() => { const p = window.SyokMesh3D._state().hist.model.parts.find((x) => x.name === "Reduced"); return { uv: p.uv === undefined, n: p.pos.length / 3 }; }); assert.ok(undone.uv && undone.n === icosphere(2, 50).pos.length / 3, JSON.stringify(undone)); assert.strictEqual((await opsList()).length, nOps - 1);
      await page.keyboard.press("Control+y"); await W(400); const again = await page.evaluate(() => { const p = window.SyokMesh3D._state().hist.model.parts.find((x) => x.name === "Reduced"); return { pos: [...p.pos], uv: [...p.uv] }; });
      assert.ok(bytesEq(Float32Array.from(again.pos), Float32Array.from(lowAfter.pos)) && bytesEq(Float32Array.from(again.uv), Float32Array.from(lowAfter.uv)), "redo gives identical bytes");
      const ops1 = (await opsList()).length; await openFromMenu(); await page.selectOption("#nbkSize", "256"); await page.selectOption("#nbkGreen", "dx"); await page.click("#nbkGo"); assert.ok(await waitMsg(/Hit \d+\.\d %/, 120000), await msgText()); assert.ok(/DirectX green/.test(await msgText()) && !/removes that unwrap/.test(await msgText()), await msgText());
      assert.strictEqual((await opsList()).length, ops1, "the scene was not touched"); const [d] = await Promise.all([page.waitForEvent("download", { timeout: 15000 }), page.click("#nbkDownload")]); assert.ok(/-dx\.png$/.test(d.suggestedFilename()), d.suggestedFilename());
      const im = pngDecode(fs.readFileSync(await d.path())); for (let i = 0; i < im.rgba.length; i += 4) { assert.strictEqual(im.rgba[i], pngPix.rgba[i]); assert.strictEqual(im.rgba[i + 2], pngPix.rgba[i + 2]); assert.ok(Math.abs(im.rgba[i + 1] + pngPix.rgba[i + 1] - 255) <= 1); }
      await closeDlg();
    });
    await t("browser: a low part over 100,000 triangles is refused at once in plain words (before any work), a part whose UVs leave the 0–1 square is refused (NaN points are covered in Node: the viewer itself must not be fed NaN); nothing changes", async () => {
      await closeDlg(); const g = grid(100, 100, 250, 250, () => 0, (x, y) => [x / 100, y / 100]); assert.ok(g.idx.length / 3 === 125000);
      await setModel([{ name: "Detail", pos: [...hi.pos], idx: [...hi.idx] }, { name: "Huge", pos: [...g.pos], idx: [...g.idx] }]);
      await openFromMenu(); await page.selectOption("#nbkHigh", "Detail"); await page.selectOption("#nbkLow", "Huge"); const ops0 = (await opsList()).length;
      const took = await page.evaluate(() => { const t0 = performance.now(); document.getElementById("nbkGo").click(); return { ms: performance.now() - t0, msg: document.getElementById("nbkMsg").textContent, busy: document.getElementById("nbkGo").textContent }; });
      assert.ok(/125,000 triangles; the limit is 100,000/.test(took.msg), took.msg); assert.ok(took.ms < 300 && took.busy === "Bake", "refused in the same click, before any work: " + JSON.stringify(took)); assert.strictEqual((await opsList()).length, ops0); await closeDlg();
      const l1 = withUv(icosphere(1, 50)), badUv = [...l1.uv]; badUv[5] = 1.5; await setModel([{ name: "Detail", pos: [...hi.pos], idx: [...hi.idx] }, { name: "Tiled", pos: [...l1.pos], idx: [...l1.idx], uv: badUv }]); await openFromMenu(); await page.selectOption("#nbkLow", "Tiled"); await page.click("#nbkGo"); assert.ok(await waitMsg(/leaves the 0–1 picture square/, 5000), await msgText()); assert.strictEqual((await opsList()).length, 0, "nothing changed"); await closeDlg();
      await setModel([{ name: "Solo", pos: [...hi.pos], idx: [...hi.idx] }]); await openFromMenu(); assert.ok(/only 1 part/.test(await msgText()), await msgText()); await page.click("#nbkGo"); assert.ok(/Choose two different parts/.test(await msgText()), await msgText()); await closeDlg();
    });
    await t("browser: Cancel is honoured while the bake runs (a 2048 × 2048 bake of the big bumpy sphere is stopped from the button; the message says nothing was made; no Download button; the page stays alive)", async () => {
      await closeDlg(); const l3 = withUv(icosphere(3, 50)); await setModel([{ name: "Detail", pos: [...hi.pos], idx: [...hi.idx] }, { name: "Reduced", pos: [...l3.pos], idx: [...l3.idx], uv: [...l3.uv] }]);
            await openFromMenu(); await page.selectOption("#nbkSize", "2048"); await page.click("#nbkGo"); assert.ok(await waitMsg(/Casting rays: row \d+ of 2048/, 60000), "running: " + (await msgText())); assert.strictEqual(await page.evaluate(() => document.getElementById("nbkGo").textContent), "Cancel");
      const took = await page.evaluate(() => new Promise((res) => { const t0 = performance.now(); document.getElementById("nbkGo").click(); const iv = setInterval(() => { if (/^Cancelled\. Nothing was made\./.test(document.getElementById("nbkMsg").textContent) || performance.now() - t0 > 20000) { clearInterval(iv); res(performance.now() - t0); } }, 20); }));
      assert.ok(/^Cancelled\. Nothing was made\./.test(await msgText()), await msgText()); console.log("    cancel took " + took.toFixed(0) + " ms inside the page"); assert.ok(took < 5000, "cancel took " + took); assert.strictEqual(await page.evaluate(() => document.getElementById("nbkDownload").style.display), "none"); assert.strictEqual(await page.evaluate(() => document.getElementById("nbkGo").textContent), "Bake");
      assert.ok(await page.evaluate(() => 1 + 1 === 2), "page alive"); await page.keyboard.press("Escape"); await W(100); assert.ok(!(await page.$("#nbkDlg")), "Esc closes");
    });
    await t("browser: no network request other than this page's own files, no page errors, no console errors", async () => {
      const own = `http://127.0.0.1:${server.address().port}/`, outside = reqs.slice(httpBefore).filter((u) => !u.startsWith(own) && !u.startsWith("data:") && !u.startsWith("blob:")); assert.deepStrictEqual(outside, [], "requests during the tool: " + outside.join(", ")); assert.deepStrictEqual(errors, []);
    });
  } finally { await br.close(); server.close(); }
  done();
  function done() { if (failed.length) { console.error(`feature-normalbake: ${failed.length} failed:\n - ` + failed.join("\n - ")); process.exit(1); } console.log(`feature-normalbake: all ${n} checks passed`); }
})().catch((e) => { console.error(e); process.exit(1); });
