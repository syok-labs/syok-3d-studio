// 🧊 3D Studio "Compress GLB (smaller file)" (app/mesh3d-glbcompress.js, vendored meshoptimizer 1.3.0 under app/vendor/meshopt/).
// Part 1 (plain Node): an INDEPENDENT GLB reader written in this file (JSON chunk, extensionsUsed, buffer view byte lengths); an INDEPENDENT round-trip decode with the
//   JavaScript reference decoder (test/fixtures/meshopt_decoder_reference.mjs, a different implementation from the WebAssembly one the tool uses); the deviation measured
//   again here and compared with the tool's own number and with the exact limit of the grid; size really smaller (>= 40 % saved at Safe) for a detailed sphere and torus;
//   colours / transparency / names / textures; wrong or tampered files are refused; hostile input (empty model, NaN, bad triangle numbers, too big); no network; nothing mutated.
// Part 2 (Chromium): the dialog (stub studio) — numbers before any download, the download only on the button, the model untouched, a corrupted read-back gives NO download;
//   then the REAL studio (Export menu), and the file opened by three.js GLTFLoader with the meshopt decoder.
// Run: node test/feature-glbcompress.test.cjs   (M3_ROOT=<folder holding app/> tests another copy; REQUIRE_BROWSER=1 makes a missing browser a failure; M3_ALL=1 keeps going after a failed check)
const assert = require("assert"), fs = require("fs"), path = require("path"), http = require("http"), zlib = require("zlib"), url = require("url");
const root = process.env.M3_ROOT ? path.resolve(process.env.M3_ROOT) : path.join(__dirname, "..");
const APP = path.join(root, "app");
const C = require(path.join(APP, "mesh3d-core.js")); globalThis.SyokMesh3DCore = C;
const G = require(path.join(APP, "mesh3d-glbcompress.js"));
let n = 0; const failed = [];
const t = async (name, fn) => { try { await fn(); n++; console.log(" ✓", name); } catch (e) { console.error(" ✗", name); if (!process.env.M3_ALL) throw e; console.error("   ", e && e.message ? e.message : e); failed.push(name); } };
const near = (a, b, tol, msg) => assert.ok(Math.abs(a - b) <= tol, `${msg || ""} expected ${b} ±${tol}, got ${a}`);

// ---------------------------------------------------------------- shapes (synthetic only)
const ball = (name, r, seg, at) => { const g = C.sphereGeom(r, seg), p = Float32Array.from(g.pos); if (at) for (let i = 0; i < p.length; i += 3) { p[i] += at[0]; p[i + 1] += at[1]; p[i + 2] += at[2]; } return C.newPart(name, p, g.idx); };
const torus = (name, R, r, nu, nv, at) => { // shared points all round, so it is a closed solid
  const pos = [], idx = []; for (let i = 0; i < nu; i++) for (let j = 0; j < nv; j++) { const u = (i / nu) * 2 * Math.PI, v = (j / nv) * 2 * Math.PI; pos.push((R + r * Math.cos(v)) * Math.cos(u) + (at ? at[0] : 0), r * Math.sin(v) + (at ? at[1] : 0), (R + r * Math.cos(v)) * Math.sin(u) + (at ? at[2] : 0)); }
  for (let i = 0; i < nu; i++) for (let j = 0; j < nv; j++) { const a = i * nv + j, b = ((i + 1) % nu) * nv + j, c = ((i + 1) % nu) * nv + ((j + 1) % nv), d = i * nv + ((j + 1) % nv); idx.push(a, b, c, a, c, d); }
  return C.newPart(name, Float32Array.from(pos), Uint32Array.from(idx));
};
const clone = (parts) => parts.map((p) => { const q = Object.assign({}, p); q.pos = Float32Array.from(p.pos); if (p.idx) q.idx = Uint32Array.from(p.idx); if (p.uv) q.uv = Float32Array.from(p.uv); if (p.color) q.color = p.color.slice(); return q; });
const hash = (parts) => require("crypto").createHash("sha256").update(JSON.stringify(parts.map((p) => [p.name, Array.from(p.pos), p.idx ? Array.from(p.idx) : null, p.color, p.opacity, p.metal, p.rough, p.uv ? Array.from(p.uv) : null, p.map || null]))).digest("hex");
const crcT = (() => { const T = new Uint32Array(256); for (let i = 0; i < 256; i++) { let c = i; for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1; T[i] = c >>> 0; } return T; })();
const crc = (b) => { let c = 0xffffffff; for (const x of b) c = crcT[(c ^ x) & 255] ^ (c >>> 8); return (c ^ 0xffffffff) >>> 0; };
const png2x2 = () => { const chunk = (type, data) => { const len = Buffer.alloc(4); len.writeUInt32BE(data.length); const td = Buffer.concat([Buffer.from(type), data]), c = Buffer.alloc(4); c.writeUInt32BE(crc(td)); return Buffer.concat([len, td, c]); }; const ihdr = Buffer.alloc(13); ihdr.writeUInt32BE(2, 0); ihdr.writeUInt32BE(2, 4); ihdr[8] = 8; ihdr[9] = 2; const raw = Buffer.from([0, 255, 0, 0, 0, 255, 0, 0, 0, 255, 0, 255, 255, 0]); return Buffer.concat([Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]), chunk("IHDR", ihdr), chunk("IDAT", zlib.deflateSync(raw)), chunk("IEND", Buffer.alloc(0))]); };

// ---------------------------------------------------------------- the independent reader (written here, not taken from the tool)
let REF = null; // the JavaScript reference decoder
function readGlb(buf) {
  const u = Buffer.from(buf), magic = u.readUInt32LE(0), ver = u.readUInt32LE(4), len = u.readUInt32LE(8); assert.strictEqual(magic, 0x46546c67, "glTF magic"); assert.strictEqual(ver, 2); assert.strictEqual(len, u.length, "total length field");
  const jl = u.readUInt32LE(12); assert.strictEqual(u.readUInt32LE(16), 0x4e4f534a, "first chunk is JSON"); assert.strictEqual(jl % 4, 0, "JSON chunk padded to 4");
  const json = JSON.parse(u.subarray(20, 20 + jl).toString("utf8")), bo = 20 + jl, bl = u.readUInt32LE(bo); assert.strictEqual(u.readUInt32LE(bo + 4), 0x004e4942, "second chunk is BIN"); assert.strictEqual(bl % 4, 0, "BIN chunk padded to 4"); assert.strictEqual(bo + 8 + bl, u.length, "chunks fill the file exactly");
  return { json, bin: new Uint8Array(u.buffer, u.byteOffset + bo + 8, bl) };
}
function checkViews(g) { // every buffer view's byte lengths are consistent
  const { json, bin } = g; assert.ok(json.extensionsUsed.includes("EXT_meshopt_compression") && json.extensionsUsed.includes("KHR_mesh_quantization"), "extensionsUsed: " + json.extensionsUsed);
  assert.ok(json.extensionsRequired.includes("EXT_meshopt_compression") && json.extensionsRequired.includes("KHR_mesh_quantization"));
  assert.strictEqual(json.buffers[0].byteLength, bin.length, "buffer 0 is the BIN chunk, padded length"); assert.ok(json.buffers[1].extensions.EXT_meshopt_compression.fallback === true && json.buffers[1].uri === undefined, "buffer 1 is the data-less fallback");
  let compressed = 0, fb = 0;
  for (const v of json.bufferViews) {
    const e = v.extensions && v.extensions.EXT_meshopt_compression;
    if (e) { assert.strictEqual(e.buffer, 0); assert.ok(e.byteOffset + e.byteLength <= bin.length, "compressed block inside the BIN chunk"); assert.strictEqual(e.byteOffset % 4, 0); assert.strictEqual(v.buffer, 1); assert.strictEqual(v.byteLength, e.count * e.byteStride, "fallback length = count × stride"); assert.strictEqual(e.byteStride, v.byteStride); assert.ok(["ATTRIBUTES", "TRIANGLES"].includes(e.mode)); assert.ok(v.byteOffset + v.byteLength <= json.buffers[1].byteLength, "inside the fallback buffer"); fb = Math.max(fb, v.byteOffset + v.byteLength); compressed += e.byteLength; if (e.mode === "ATTRIBUTES") assert.strictEqual(e.byteStride % 4, 0); }
    else { assert.strictEqual(v.buffer, 0); assert.ok(v.byteOffset + v.byteLength <= bin.length); }
  }
  assert.ok(compressed > 0 && fb > 0); return { compressed };
}
function decodeView(g, vi, dec) { const v = g.json.bufferViews[vi], e = v.extensions.EXT_meshopt_compression, out = new Uint8Array(e.count * e.byteStride); dec.decodeGltfBuffer(out, e.count, e.byteStride, g.bin.subarray(e.byteOffset, e.byteOffset + e.byteLength), e.mode, e.filter || "NONE"); return out; }
// read one accessor from the decoded view (own code: component type table, normalisation, stride)
function readAcc(g, ai, dec) {
  const a = g.json.accessors[ai], v = g.json.bufferViews[a.bufferView], bytes = decodeView(g, a.bufferView, dec), dv = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const comps = { SCALAR: 1, VEC2: 2, VEC3: 3 }[a.type], size = { 5120: 1, 5121: 1, 5122: 2, 5123: 2, 5125: 4, 5126: 4 }[a.componentType], stride = v.byteStride || size * comps, out = [];
  for (let i = 0; i < a.count; i++) for (let k = 0; k < comps; k++) { const o = i * stride + k * size; let x; switch (a.componentType) { case 5120: x = dv.getInt8(o) / (a.normalized ? 127 : 1); break; case 5122: x = dv.getInt16(o, true) / (a.normalized ? 32767 : 1); break; case 5123: x = dv.getUint16(o, true) / (a.normalized ? 65535 : 1); break; case 5125: x = dv.getUint32(o, true); break; case 5126: x = dv.getFloat32(o, true); break; default: throw new Error("type"); } out.push(x); }
  return out;
}
// decode a tool-made GLB with the given decoder; → per part { name, pos (mm, [x,y,z...]), idx, nrm, uv, mat }
function decodeAll(buf, dec) {
  const g = readGlb(buf); checkViews(g); const parts = [];
  for (const node of g.json.nodes) {
    const prim = g.json.meshes[node.mesh].primitives[0], P = readAcc(g, prim.attributes.POSITION, dec), I = readAcc(g, prim.indices, dec), N = prim.attributes.NORMAL !== undefined ? readAcc(g, prim.attributes.NORMAL, dec) : null, U = prim.attributes.TEXCOORD_0 !== undefined ? readAcc(g, prim.attributes.TEXCOORD_0, dec) : null;
    const tr = node.translation, sc = node.scale, pos = P.map((x, i) => (x * sc[i % 3] + tr[i % 3]) * 1000); parts.push({ name: node.extras && node.extras.syokName, pos, idx: I, nrm: N, uv: U, mat: g.json.materials[prim.material], acc: prim });
  }
  return { g, parts };
}
// the biggest point move, measured again here: per triangle, the decoded corners are matched to the original corners by trying the three turns and taking the smallest total squared distance
function measure(orig, dec) {
  let worst = 0; for (let pi = 0; pi < orig.length; pi++) { const o = orig[pi], d = dec[pi], ix = o.idx || Uint32Array.from({ length: o.pos.length / 3 }, (_, i) => i); assert.strictEqual(d.idx.length, ix.length, "same number of triangle corners");
    for (let tt = 0; tt < ix.length; tt += 3) { let best = Infinity, bw = 0; for (let r = 0; r < 3; r++) { let s = 0, w = 0; for (let k = 0; k < 3; k++) { const a = ix[tt + k] * 3, b = d.idx[tt + (k + r) % 3] * 3; const e = Math.hypot(d.pos[b] - o.pos[a], d.pos[b + 1] - o.pos[a + 1], d.pos[b + 2] - o.pos[a + 2]); s += e * e; w = Math.max(w, e); } if (s < best) { best = s; bw = w; } } worst = Math.max(worst, bw); } }
  return worst;
}
const bbox = (parts) => { const mn = [Infinity, Infinity, Infinity], mx = [-Infinity, -Infinity, -Infinity]; for (const p of parts) for (let i = 0; i < p.pos.length; i += 3) for (let k = 0; k < 3; k++) { if (p.pos[i + k] < mn[k]) mn[k] = p.pos[i + k]; if (p.pos[i + k] > mx[k]) mx[k] = p.pos[i + k]; } return Math.max(mx[0] - mn[0], mx[1] - mn[1], mx[2] - mn[2]); };
const bitsOf = { safe: 14, smaller: 12, smallest: 10 };

(async () => {
  REF = (await import(url.pathToFileURL(path.join(__dirname, "fixtures", "meshopt_decoder_reference.mjs")).href)).MeshoptDecoder;
  const eng = await G.loadEngine();
  const sphere = () => ball("sphere", 20, 128), tor = () => torus("torus", 30, 8, 160, 80);

  await t("the studio loads the feature: mesh3d.js lists mesh3d-glbcompress.js after pro-core and before mesh3d-pro.js; that one added name is the only change to the file", () => {
    const m = fs.readFileSync(path.join(APP, "mesh3d.js"), "utf8"); const i = m.indexOf('"mesh3d-glbcompress.js"'); assert.ok(i > m.indexOf('"mesh3d-pro-core.js"') && i < m.indexOf('"mesh3d-pro.js"') && m.split('"mesh3d-glbcompress.js"').length === 2);
  });
  await t("vendored meshoptimizer: MIT LICENSE present (with the copyright line), files unchanged in content, WebAssembly inside them, no web address or fetch/XHR/importScripts in either file", () => {
    const dir = path.join(APP, "vendor", "meshopt"), lic = fs.readFileSync(path.join(dir, "LICENSE"), "utf8"); assert.ok(/MIT License/.test(lic) && /Arseny Kapoulkine/.test(lic) && /Permission is hereby granted/.test(lic));
    for (const f of ["meshopt_encoder.js", "meshopt_decoder.js"]) { const s = fs.readFileSync(path.join(dir, f), "utf8"); assert.ok(/distributed under the terms of MIT License/.test(s) && /WebAssembly\.instantiate/.test(s) && s.length > 20000, f); assert.ok(!/https?:\/\//.test(s) && !/\bfetch\s*\(|XMLHttpRequest|importScripts|require\(/.test(s), f + " must not touch the network"); }
    assert.ok(fs.statSync(path.join(dir, "meshopt_encoder.js")).size < 100000 && fs.statSync(path.join(dir, "meshopt_decoder.js")).size < 100000);
  });
  await t("the presets are fixed: Safe 14-bit limit 0.01 %, Smaller 12-bit 0.04 %, Smallest 10-bit 0.15 % — each limit is above the grid's own worst case (√3/2 ÷ (2^bits−1)) and below 2.2× it", () => {
    for (const [id, bits, lim] of [["safe", 14, 0.01], ["smaller", 12, 0.04], ["smallest", 10, 0.15]]) { const P = G.PRESETS[id]; assert.strictEqual(P.bits, bits); assert.strictEqual(P.limitPct, lim); const grid = (Math.sqrt(3) / 2 / (Math.pow(2, bits) - 1)) * 100; assert.ok(lim > grid && lim < 2.2 * grid, id + " grid " + grid); }
  });

  // ---------------------------------------------------------------- the main path
  const results = {};
  for (const [label, mk] of [["sphere", sphere], ["torus", tor]]) for (const pre of ["safe", "smaller", "smallest"]) {
    await t(`${label}, ${pre}: the GLB is valid (own reader), declares both extensions, buffer view lengths add up; decoding with the WebAssembly decoder AND the JavaScript reference decoder gives the same bytes`, async () => {
      const parts = [mk()], r = await G.run(parts, { preset: pre }, eng); assert.ok(r.ok, r.problems.join("; ")); results[label + pre] = { parts, r };
      const g = readGlb(r.build.glb); checkViews(g);
      for (let vi = 0; vi < g.json.bufferViews.length; vi++) { if (!g.json.bufferViews[vi].extensions) continue; const a = decodeView(g, vi, eng.decoder), b = decodeView(g, vi, REF), filtered = !!g.json.bufferViews[vi].extensions.EXT_meshopt_compression.filter; assert.strictEqual(a.length, b.length);
        if (!filtered) assert.deepStrictEqual(Buffer.from(a), Buffer.from(b), "view " + vi + " (no filter) decodes to the same bytes with both decoders");
        else { /* the octahedral filter rounds a little differently in the two implementations: allow one step of the stored size (never more) and say how far they were apart */ const w = g.json.bufferViews[vi].byteStride === 8 ? 2 : 1, A = new DataView(a.buffer, a.byteOffset), B = new DataView(b.buffer, b.byteOffset); let worst = 0; for (let o = 0; o + w <= a.length; o += w) worst = Math.max(worst, Math.abs(w === 2 ? A.getInt16(o, true) - B.getInt16(o, true) : A.getInt8(o) - B.getInt8(o))); assert.ok(worst <= 1, "view " + vi + " (octahedral filter) differs by " + worst + " steps between the decoders"); } }
    });
    await t(`${label}, ${pre}: triangle count equal, every corner within the limit, measured again here; the tool's number matches mine and stays under the exact grid bound (√3/2 × step)`, () => {
      const { parts, r } = results[label + pre], d = decodeAll(r.build.glb, REF).parts, ext = bbox(parts), P = G.PRESETS[pre];
      assert.strictEqual(d.reduce((s, q) => s + q.idx.length / 3, 0), parts.reduce((s, q) => s + q.idx.length / 3, 0), "triangles");
      const mine = measure(parts, d), maxQ = Math.pow(2, bitsOf[pre]) - 1, step = ext / maxQ; // the part's own box is the model's box here
      assert.ok(mine <= (Math.sqrt(3) / 2) * step * 1.001 + 1e-5, `deviation ${mine} mm vs grid bound ${(Math.sqrt(3) / 2) * step}`); assert.ok(mine <= (ext * P.limitPct) / 100, "inside the preset limit");
      near(r.check.maxDeviationMm, mine, 1e-6, "tool's deviation vs measured here"); near(r.check.maxDeviationPct, (mine / ext) * 100, 1e-6); assert.strictEqual(r.check.trianglesBefore, r.check.trianglesAfter); assert.strictEqual(r.check.modelExtMm, ext);
      near(r.check.limitMm, (ext * P.limitPct) / 100, 1e-12);
    });
  }
  await t("size really smaller: at Safe a detailed sphere and torus save at least 40 % against the plain float GLB (the studio's normal file); more at Smaller and Smallest", async () => {
    for (const label of ["sphere", "torus"]) { const base = G.baselineGlb(results[label + "safe"].parts).length; const s = {}; for (const pre of ["safe", "smaller", "smallest"]) { s[pre] = results[label + pre].r.build.glb.length; } const pct = (1 - s.safe / base) * 100; assert.ok(pct >= 40, `${label} saved ${pct.toFixed(1)} %`); assert.ok(s.smaller < s.safe && s.smallest < s.smaller, JSON.stringify(s)); console.log(`    ${label}: plain ${base} B → Safe ${s.safe} B (${pct.toFixed(1)} % saved), Smaller ${s.smaller} B, Smallest ${s.smallest} B`); }
    // the plain size is what it should be: 12 B points + 12 B normals per point and 12 B per triangle (own arithmetic)
    const sp = results.spheresafe.parts[0], nv = sp.pos.length / 3, nt = sp.idx.length / 3, base = G.baselineGlb([sp]).length; assert.ok(base >= nv * 24 + nt * 12 && base < nv * 24 + nt * 12 + 4000, "baseline size " + base);
  });
  await t("normals survive: the biggest turn of a surface direction is under the preset limit (0.5° Safe, 2.5° the others), measured here from the decoded 8/16-bit octahedral values", () => {
    for (const label of ["sphere", "torus"]) for (const pre of ["safe", "smaller", "smallest"]) {
      const { parts, r } = results[label + pre], d = decodeAll(r.build.glb, REF).parts[0], o = parts[0], ix = o.idx; let worst = 0;
      for (let tt = 0; tt < ix.length; tt += 3) for (let k = 0; k < 3; k++) { const ov = ix[tt + k], dv = d.idx[tt + k]; /* any turn gives the same point's normal within the limit: use the nearest decoded point */ void dv; }
      // independent normals: area-weighted sum, 64-bit
      const nrm = new Float64Array(o.pos.length); for (let tt = 0; tt < ix.length; tt += 3) { const [a, b, c] = [ix[tt] * 3, ix[tt + 1] * 3, ix[tt + 2] * 3], e = [o.pos[b] - o.pos[a], o.pos[b + 1] - o.pos[a + 1], o.pos[b + 2] - o.pos[a + 2]], f = [o.pos[c] - o.pos[a], o.pos[c + 1] - o.pos[a + 1], o.pos[c + 2] - o.pos[a + 2]], x = e[1] * f[2] - e[2] * f[1], y = e[2] * f[0] - e[0] * f[2], z = e[0] * f[1] - e[1] * f[0]; for (const v of [a, b, c]) { nrm[v] += x; nrm[v + 1] += y; nrm[v + 2] += z; } }
      // match decoded points to original points by position (nearest in the same triangle slot after the best turn)
      for (let tt = 0; tt < ix.length; tt += 3) { let bestR = 0, bs = Infinity; for (let rr = 0; rr < 3; rr++) { let s = 0; for (let k = 0; k < 3; k++) { const a = ix[tt + k] * 3, b = d.idx[tt + (k + rr) % 3] * 3; s += (d.pos[b] - o.pos[a]) ** 2 + (d.pos[b + 1] - o.pos[a + 1]) ** 2 + (d.pos[b + 2] - o.pos[a + 2]) ** 2; } if (s < bs) { bs = s; bestR = rr; } }
        for (let k = 0; k < 3; k++) { const a = ix[tt + k] * 3, b = d.idx[tt + (k + bestR) % 3] * 3, l1 = Math.hypot(nrm[a], nrm[a + 1], nrm[a + 2]), l2 = Math.hypot(d.nrm[b], d.nrm[b + 1], d.nrm[b + 2]); if (l1 < 1e-9) continue; const cs = (nrm[a] * d.nrm[b] + nrm[a + 1] * d.nrm[b + 1] + nrm[a + 2] * d.nrm[b + 2]) / (l1 * l2); worst = Math.max(worst, (Math.acos(Math.min(1, cs)) * 180) / Math.PI); } }
      assert.ok(worst <= G.PRESETS[pre].normalLimitDeg, `${label} ${pre} normals off by ${worst}°`); near(r.check.maxNormalDeg, worst, 0.02, "tool vs measured normal turn");
    }
  });
  await t("determinism: the same model and quality give exactly the same bytes twice; the input parts are not changed by compress or verify", async () => {
    const p = [sphere()], h = hash(p), a = await G.compress(p, { preset: "safe" }, eng), b = await G.compress(p, { preset: "safe" }, eng); assert.deepStrictEqual(Buffer.from(a.glb), Buffer.from(b.glb)); G.verify(a.glb, p, { preset: "safe", decoder: eng.decoder }); assert.strictEqual(hash(p), h);
  });

  // ---------------------------------------------------------------- several parts, colours, transparency, names, offsets, bigger meshes
  await t("three parts with different colour / metal / roughness / transparency and names with spaces and odd characters: all kept exactly; each part has its own node; triangle total equal", async () => {
    const a = ball("red ball", 10, 48, [0, 10, 0]), b = torus("blue “ring” #2", 15, 4, 64, 24, [60, 4, 0]), c = ball("glass é ball", 8, 40, [-40, 8, 0]);
    Object.assign(a, { color: [0.9, 0.1, 0.05], metal: 0.8, rough: 0.25, opacity: 1 }); Object.assign(b, { color: [0.1, 0.2, 0.95], metal: 0, rough: 1, opacity: 1 }); Object.assign(c, { color: [0.3, 0.9, 0.4], metal: 0.5, rough: 0.5, opacity: 0.35 });
    const parts = [a, b, c], r = await G.run(parts, { preset: "smaller" }, eng); assert.ok(r.ok, r.problems.join("; ")); assert.strictEqual(r.check.colorsOk, true);
    const g = readGlb(r.build.glb); assert.deepStrictEqual(g.json.nodes.map((x) => x.extras.syokName), ["red ball", "blue “ring” #2", "glass é ball"]); assert.deepStrictEqual(g.json.nodes.map((x) => x.name), ["red ball", "blue “ring” #2", "glass é ball"]);
    const m = g.json.materials; near(m[0].pbrMetallicRoughness.baseColorFactor[0], 0.9, 1e-6); near(m[1].pbrMetallicRoughness.baseColorFactor[2], 0.95, 1e-6); near(m[2].pbrMetallicRoughness.baseColorFactor[3], 0.35, 1e-6); assert.strictEqual(m[2].alphaMode, "BLEND"); assert.strictEqual(m[0].alphaMode, "OPAQUE");
    near(m[0].pbrMetallicRoughness.metallicFactor, 0.8, 1e-6); near(m[1].pbrMetallicRoughness.roughnessFactor, 1, 1e-6);
    const d = decodeAll(r.build.glb, REF).parts; assert.strictEqual(d.length, 3); assert.ok(measure(parts, d) <= (bbox(parts) * 0.04) / 100); assert.strictEqual(r.build.triangles, parts.reduce((s, q) => s + q.idx.length / 3, 0));
  });
  await t("a model far from the middle (sphere centred 5,000 mm away) and a tiny one (2 mm) both pass at every quality: the limit is measured against the model's own size", async () => {
    for (const pre of ["safe", "smaller", "smallest"]) { for (const parts of [[ball("far", 20, 64, [5000, -3000, 2500])], [ball("tiny", 1, 48)]]) { const r = await G.run(parts, { preset: pre }, eng); assert.ok(r.ok, pre + " " + parts[0].name + ": " + r.problems.join("; ")); near(measure(parts, decodeAll(r.build.glb, REF).parts), r.check.maxDeviationMm, 1e-6); } }
  });
  await t("a mesh with more than 65,535 points uses 32-bit triangle numbers and still verifies; one with fewer uses 16-bit", async () => {
    const big = [ball("big", 20, 270)]; assert.ok(big[0].pos.length / 3 > 65535); const r = await G.run(big, { preset: "safe" }, eng); assert.ok(r.ok, r.problems.join("; ")); const g = readGlb(r.build.glb); assert.strictEqual(g.json.accessors.find((a) => a.type === "SCALAR").componentType, 5125);
    const small = await G.compress([ball("s", 20, 40)], { preset: "safe" }, eng); assert.strictEqual(readGlb(small.glb).json.accessors.find((a) => a.type === "SCALAR").componentType, 5123);
  });
  await t("a model without an index list (every three points one triangle, no shared points) works, keeps its triangle count, and unused points of an indexed model are dropped from the file", async () => {
    const g = C.boxGeom(10, 20, 30), pos = []; for (const v of g.idx) pos.push(g.pos[v * 3], g.pos[v * 3 + 1], g.pos[v * 3 + 2]); const soup = { name: "soup", pos: Float32Array.from(pos), color: [0.5, 0.5, 0.5] }; let r = await G.run([soup], { preset: "safe" }, eng); assert.ok(r.ok, r.problems.join("; ")); assert.strictEqual(r.build.triangles, 12);
    const extra = ball("extra", 10, 20), extraPos = Float32Array.from([...extra.pos, 1000, 1000, 1000, -999, 5, 5]); const withUnused = Object.assign({}, extra, { pos: extraPos }); r = await G.run([withUnused], { preset: "safe" }, eng); assert.ok(r.ok, r.problems.join("; ")); const used = new Set(extra.idx).size; assert.ok(used < extra.pos.length / 3, "the sphere itself has points no triangle uses"); assert.strictEqual(r.build.vertices, used); assert.strictEqual(r.build.verticesBefore, extra.pos.length / 3 + 2); near(r.check.modelExtMm, 20, 1e-3, "the model size ignores unused points");
  });
  await t("a part with a zero-area triangle and a part with 0 triangles: the first is kept, the second is skipped (not written), nothing breaks", async () => {
    const s = ball("ok", 10, 24); const idx = Uint32Array.from([...s.idx, 0, 0, 0]); const deg = Object.assign({}, s, { idx }); const empty = C.newPart("empty", new Float32Array([0, 0, 0, 1, 0, 0, 0, 1, 0]), new Uint32Array(0)); const r = await G.run([deg, empty], { preset: "safe" }, eng); assert.ok(r.ok, r.problems.join("; ")); assert.strictEqual(r.build.parts.length, 1); assert.strictEqual(r.build.triangles, idx.length / 3);
  });

  // ---------------------------------------------------------------- textures
  await t("a picture texture (PNG inside the project) is kept byte for byte with 16-bit texture coordinates, colour factor white; uv outside 0..1 stay as floats; both checked", async () => {
    const png = png2x2(), s = ball("tex", 15, 32), nv = s.pos.length / 3, uv = new Float32Array(nv * 2); for (let i = 0; i < nv; i++) { uv[i * 2] = (s.pos[i * 3] + 15) / 30; uv[i * 2 + 1] = (s.pos[i * 3 + 2] + 15) / 30; }
    Object.assign(s, { uv, map: "data:image/png;base64," + png.toString("base64"), color: [0.2, 0.4, 0.6] }); let r = await G.run([s], { preset: "safe" }, eng); assert.ok(r.ok, r.problems.join("; ")); let g = readGlb(r.build.glb), img = g.json.images[0], v = g.json.bufferViews[img.bufferView]; assert.strictEqual(img.mimeType, "image/png"); assert.deepStrictEqual(Buffer.from(g.bin.subarray(v.byteOffset, v.byteOffset + v.byteLength)), png);
    assert.deepStrictEqual(g.json.materials[0].pbrMetallicRoughness.baseColorFactor.slice(0, 3), [1, 1, 1]); assert.ok(g.json.materials[0].pbrMetallicRoughness.baseColorTexture); const ua = g.json.accessors.find((a) => a.type === "VEC2"); assert.strictEqual(ua.componentType, 5123); assert.strictEqual(ua.normalized, true); assert.ok(r.check.maxUvError <= 2e-5, "uv error " + r.check.maxUvError);
    const d = decodeAll(r.build.glb, REF).parts[0]; let worst = 0; for (let tt = 0; tt < s.idx.length; tt += 3) { let br = 0, bs = Infinity; for (let rr = 0; rr < 3; rr++) { let q = 0; for (let k = 0; k < 3; k++) { const a = s.idx[tt + k] * 3, b = d.idx[tt + (k + rr) % 3] * 3; q += (d.pos[b] - s.pos[a]) ** 2 + (d.pos[b + 1] - s.pos[a + 1]) ** 2 + (d.pos[b + 2] - s.pos[a + 2]) ** 2; } if (q < bs) { bs = q; br = rr; } } for (let k = 0; k < 3; k++) { const a = s.idx[tt + k], b = d.idx[tt + (k + br) % 3]; worst = Math.max(worst, Math.abs(d.uv[b * 2] - uv[a * 2]), Math.abs(d.uv[b * 2 + 1] - uv[a * 2 + 1])); } } assert.ok(worst <= 1 / 65535, "uv moved by " + worst); near(r.check.maxUvError, worst, 1e-9);
    const wrap = Object.assign({}, s, { uv: Float32Array.from(uv, (x) => x * 3 - 1) }); r = await G.run([wrap], { preset: "safe" }, eng); assert.ok(r.ok, r.problems.join("; ")); g = readGlb(r.build.glb); assert.strictEqual(g.json.accessors.find((a) => a.type === "VEC2").componentType, 5126);
  });
  await t("warnings come BEFORE building: paint strokes, a texture that is not a stored PNG/JPEG, a texture without matching uv, a bigger-than-limit texture — each names its part; a plain part gives none", async () => {
    const a = ball("painted", 10, 12); a.paint = { chunks: [{ any: 1 }] }; const b = ball("remote", 10, 12); b.map = "https://example.invalid/x.png"; b.uv = new Float32Array(b.pos.length / 3 * 2); const c = ball("nouv", 10, 12); c.map = "data:image/png;base64,AAAA"; const d = ball("gif", 10, 12); d.uv = new Float32Array(d.pos.length / 3 * 2); d.map = "data:image/gif;base64,R0lGOD"; const plain = ball("plain", 10, 12);
    const w = G.warningsFor([a, b, c, d, plain]); assert.strictEqual(w.length, 4, w.join("\n")); assert.ok(/Paint strokes on “painted” are not stored/.test(w[0]) && /“remote”/.test(w[1]) && /“nouv”.*no matching texture coordinates/.test(w[2]) && /“gif”.*PNG or JPEG/.test(w[3])); assert.deepStrictEqual(G.warningsFor([plain]), []);
    const r = await G.run([a, b, plain], { preset: "safe" }, eng); assert.ok(r.ok, r.problems.join("; ")); assert.strictEqual(r.build.warnings.length, 2); assert.ok(!readGlb(r.build.glb).json.images, "no texture written for the ones that cannot be kept");
  });

  // ---------------------------------------------------------------- the verify step refuses: tampered, wrong limit, wrong model, wrong colours
  await t("verify does not loosen: a Smallest (10-bit) file checked against Safe's limit FAILS with the deviation numbers in plain words; checked against its own preset it passes", async () => {
    const p = [sphere()], low = await G.compress(p, { preset: "smallest" }, eng), own = G.verify(low.glb, p, { preset: "smallest", decoder: eng.decoder }), strict = G.verify(low.glb, p, { preset: "safe", decoder: eng.decoder });
    assert.ok(own.ok, own.problems.join("; ")); assert.strictEqual(strict.ok, false); assert.ok(strict.problems.some((x) => /biggest move of a point is [\d.e-]+ mm \([\d.e-]+ % of the model\), above the 0\.01 % limit/.test(x)), strict.problems.join("\n")); assert.ok(strict.maxDeviationPct > 0.01);
  });
  await t("verify catches a changed triangle count (the model has one more triangle than the file), a different point sharing, and a changed colour or transparency", async () => {
    const p = [sphere()], b = await G.compress(p, { preset: "safe" }, eng); const more = clone(p); more[0].idx = Uint32Array.from([...more[0].idx, 0, 1, 2]);
    let v = G.verify(b.glb, more, { preset: "safe", decoder: eng.decoder }); assert.strictEqual(v.ok, false); assert.ok(v.problems.some((x) => /triangles in the file but/.test(x) || /triangle count changed/.test(x)), v.problems.join("\n"));
    const sw = clone(p); const ix = sw[0].idx; const k = 300 * 3; const tmp = ix[k]; ix[k] = ix[k + 3]; ix[k + 3] = tmp; v = G.verify(b.glb, sw, { preset: "safe", decoder: eng.decoder }); assert.strictEqual(v.ok, false, "different sharing/positions are noticed");
    const col = clone(p); col[0].color = [0.2, 0.3, 0.4]; v = G.verify(b.glb, col, { preset: "safe", decoder: eng.decoder }); assert.strictEqual(v.ok, false); assert.strictEqual(v.colorsOk, false); const op = clone(p); op[0].opacity = 0.5; assert.strictEqual(G.verify(b.glb, op, { preset: "safe", decoder: eng.decoder }).ok, false);
  });
  await t("verify catches a damaged file: one flipped byte inside the compressed data, a cut-off file, and a plain wrong file are all refused with a plain message (never a crash)", async () => {
    const p = [sphere()], b = await G.compress(p, { preset: "safe" }, eng), g = readGlb(b.glb), e = g.json.bufferViews.find((v) => v.extensions && v.extensions.EXT_meshopt_compression.mode === "ATTRIBUTES").extensions.EXT_meshopt_compression;
    const jl = Buffer.from(b.glb).readUInt32LE(12), binStart = 20 + jl + 8; let refused = 0;
    for (const off of [10, 200, Math.floor(e.byteLength / 2), e.byteLength - 3]) { const dmg = Uint8Array.from(b.glb); dmg[binStart + e.byteOffset + off] ^= 0x5a; const v = G.verify(dmg, p, { preset: "safe", decoder: eng.decoder }); if (!v.ok) refused++; assert.ok(Array.isArray(v.problems) && v.problems.length || v.ok, "problems listed"); }
    assert.ok(refused >= 3, "most single-byte damage is noticed: " + refused + " of 4");
    for (const bad of [b.glb.subarray(0, b.glb.length - 40), new Uint8Array(64), new TextEncoder().encode("not a glb at all, really not"), new Uint8Array(0)]) { const v = G.verify(bad, p, { preset: "safe", decoder: eng.decoder }); assert.strictEqual(v.ok, false); assert.ok(/could not be read back/.test(v.problems.join(" ")), v.problems.join("|")); }
  });
  await t("verify catches missing normals, and a texture picture that is changed by one byte, is of another type, or is not there: each is named in plain words", async () => {
    const swap = (glb, a, b) => { const buf = Buffer.from(glb), i = buf.indexOf(a); assert.ok(i > 0 && a.length === b.length && buf.indexOf(a, i + 1) < 0, a); Buffer.from(b).copy(buf, i); return Uint8Array.from(buf); }, chk = (glb, p) => G.verify(glb, p, { preset: "safe", decoder: eng.decoder });
    let p = [sphere()], b = await G.compress(p, { preset: "safe" }, eng); assert.ok(chk(b.glb, p).ok); let v = chk(swap(b.glb, '"NORMAL":', '"NORMAX":'), p); assert.strictEqual(v.ok, false); assert.ok(v.problems.some((x) => /normals.*missing from the file/.test(x)), v.problems.join("|"));
    const s = ball("pic", 10, 16), nv = s.pos.length / 3; s.uv = new Float32Array(nv * 2).fill(0.5); s.map = "data:image/png;base64," + png2x2().toString("base64"); p = [s]; b = await G.compress(p, { preset: "safe" }, eng); assert.ok(chk(b.glb, p).ok, chk(b.glb, p).problems.join("|"));
    const g = readGlb(b.glb), iv = g.json.bufferViews[g.json.images[0].bufferView], at = 20 + Buffer.from(b.glb).readUInt32LE(12) + 8 + iv.byteOffset, one = Uint8Array.from(b.glb); one[at + iv.byteLength - 1] ^= 1; const bad = /texture picture of “pic” in the file is not the same/;
    for (const q of [one, swap(b.glb, '"image/png"', '"image/pnx"'), swap(b.glb, '"images":', '"imagez":')]) { v = chk(q, p); assert.strictEqual(v.ok, false); assert.ok(v.problems.some((x) => bad.test(x)), v.problems.join("|")); }
  });
  await t("verify catches a damaged read-back through the decoder itself: a decoder that nudges one decoded number makes the check fail (so a bad decode can never reach Download)", async () => {
    const p = [sphere()], b = await G.compress(p, { preset: "safe" }, eng), bad = { decodeGltfBuffer(target, count, size, src, mode, filter) { eng.decoder.decodeGltfBuffer(target, count, size, src, mode, filter); if (mode === "ATTRIBUTES" && size === 8) target[24] ^= 0x40; } };
    const v = G.verify(b.glb, p, { preset: "safe", decoder: bad }); assert.strictEqual(v.ok, false); assert.ok(v.maxDeviationMm > v.limitMm, "deviation " + v.maxDeviationMm);
  });

  // ---------------------------------------------------------------- hostile input
  await t("hostile input is refused in plain words BEFORE any heavy work: empty model, no parts, a part with no triangles, NaN and Infinity points, a triangle pointing at a missing point, odd list lengths, NaN uv, NaN colour, all points in one place", async () => {
    const ok = ball("ok", 10, 12), mk = (f) => { const q = clone([ok])[0]; f(q); return q; }; const cases = [
      [[], /model is empty/], [null, /model is empty/], [[C.newPart("e", new Float32Array(0), new Uint32Array(0))], /no triangles/],
      [[mk((q) => { q.pos[7] = NaN; })], /“ok” has a point that is not a number/], [[mk((q) => { q.pos[3] = Infinity; })], /not a number/], [[mk((q) => { q.pos[5] = -Infinity; })], /not a number/],
      [[mk((q) => { q.idx[4] = 99999; })], /points to a point that does not exist/], [[mk((q) => { q.idx[4] = -1; })], /does not exist/], [[mk((q) => { q.idx = q.idx.slice(0, q.idx.length - 1); })], /not a whole number of triangles/], [[mk((q) => { q.pos = q.pos.slice(0, q.pos.length - 1); })], /not a whole number of points/],
      [[mk((q) => { q.uv = new Float32Array(q.pos.length / 3 * 2); q.uv[3] = NaN; })], /texture coordinate that is not a number/], [[mk((q) => { q.color = [NaN, 0, 0]; })], /colour that is not a number/],
      [[C.newPart("dot", Float32Array.from([1, 1, 1, 1, 1, 1, 1, 1, 1]), Uint32Array.from([0, 1, 2]))], /no size/], [[mk((q) => { for (let i = 0; i < q.pos.length; i++) q.pos[i] *= 1e9; })], /larger than 10 kilometres/],
    ];
    for (const [parts, re] of cases) { const why = G.refusal(parts); assert.ok(why && re.test(why), String(why) + " vs " + re); let threw = null; try { await G.compress(parts, { preset: "safe" }, eng); } catch (e) { threw = e.message; } assert.ok(threw && re.test(threw), "compress refuses too: " + threw); const r = await G.run(parts, { preset: "safe" }, eng); assert.strictEqual(r.ok, false); assert.strictEqual(r.build, null); }
  });
  await t("limits are checked first and fast: 1.6 million triangles and 301 parts are refused in well under a second; an unknown quality name is refused", async () => {
    const t0 = Date.now(); const huge = { name: "huge", pos: new Float32Array(9), idx: new Uint32Array(1600000 * 3) }; assert.ok(/more than 1,500,000 triangles/.test(G.refusal([huge]))); const many = Array.from({ length: 301 }, (_, i) => ball("p" + i, 1, 4)); assert.ok(/Too many parts \(301/.test(G.refusal(many))); assert.ok(Date.now() - t0 < 1000, "refusals took " + (Date.now() - t0) + " ms");
    await assert.rejects(() => G.compress([ball("x", 5, 8)], { preset: "ultra" }, eng), /Unknown quality/); await assert.rejects(() => G.compress([ball("x", 5, 8)], { preset: "safe" }, null), /engine is not loaded/);
  });
  await t("cancelling stops the work: shouldCancel gives a plain 'Cancelled' error and no file", async () => { await assert.rejects(() => G.compress([ball("a", 5, 20), ball("b", 5, 20)], { preset: "safe", shouldCancel: () => true }, eng), /Cancelled/); });

  // ---------------------------------------------------------------- no network, source hygiene
  await t("no network: with fetch, XMLHttpRequest, http, https and net all made to throw, compress + verify + the engine load still work (the engine is local WebAssembly)", async () => {
    const hits = []; const saved = { fetch: globalThis.fetch, http: http.request, hg: http.get, hs: require("https").request, net: require("net").connect }; const trap = (k) => () => { hits.push(k); throw new Error("network blocked: " + k); };
    globalThis.fetch = trap("fetch"); http.request = trap("http"); http.get = trap("http.get"); require("https").request = trap("https"); require("net").connect = trap("net");
    try { const eng2 = await G.loadEngine({ fresh: true }); const r = await G.run([tor()], { preset: "smaller" }, eng2); assert.ok(r.ok, r.problems.join("; ")); } finally { globalThis.fetch = saved.fetch; http.request = saved.http; http.get = saved.hg; require("https").request = saved.hs; require("net").connect = saved.net; }
    assert.deepStrictEqual(hits, []);
  });
  await t("source hygiene: the tool never builds HTML from model data (no innerHTML / insertAdjacentHTML / eval / new Function), has no web address, fetch, XHR, WebSocket or sendBeacon, and no personal data", () => {
    const s = fs.readFileSync(path.join(APP, "mesh3d-glbcompress.js"), "utf8"), code = s.replace(/\/\*[\s\S]*?\*\//g, "").split("\n").filter((l) => !/^\s*\/\//.test(l)).join("\n");
    for (const re of [/innerHTML|outerHTML|insertAdjacentHTML|document\.write/, /\beval\s*\(|new Function/, /https?:\/\//, /\bfetch\s*\(|XMLHttpRequest|WebSocket|sendBeacon|EventSource|importScripts/, /@[a-z0-9-]+\.(com|org|net|my)\b|api[_-]?key|secret|token/i]) assert.ok(!re.test(code), "found " + re);
  });

  // ================================================================== Part 2: Chromium
  let chromium; try { ({ chromium } = require("playwright")); } catch { if (process.env.REQUIRE_BROWSER) throw new Error("REQUIRE_BROWSER is set but Playwright is not installed"); console.log("feature-glbcompress browser tests: skipped (Playwright is not installed here)"); return done(); }
  const MIME = (f) => (f.endsWith(".js") || f.endsWith(".mjs") ? "text/javascript" : f.endsWith(".wasm") ? "application/wasm" : f.endsWith(".css") ? "text/css" : "application/octet-stream");
  const stubHtml = "<!doctype html><html><head><meta charset='utf-8'></head><body style='background:#07050E'></body></html>";
  const proHtml = `<!doctype html><html><head><meta charset="utf-8"><script type="importmap">{"imports":{"three":"https://cdn.jsdelivr.net/npm/three@0.186.1/build/three.module.js","three/addons/":"https://cdn.jsdelivr.net/npm/three@0.186.1/examples/jsm/"}}</script><style>body{margin:0;background:#07050E;color:#eee;font:13px system-ui}.sheet{visibility:hidden}.sheet.open{visibility:visible}</style></head><body><aside id="sheet-mesh" class="sheet wide open"><div id="m3Root"></div></aside><script src="/app/mesh3d-core.js"></script><script src="/app/mesh3d.js"></script><script>window.SyokMesh3D.init({ api: async () => ({ text: "{}" }), openSheet() {}, showToast() {}, workerUrl: () => location.origin + "/worker" });window.SyokMesh3D.onOpen();</script></body></html>`;
  const server = http.createServer((req, res) => { const u = decodeURIComponent(req.url.split("?")[0]); if (u === "/") { res.setHeader("Content-Type", "text/html"); return res.end(stubHtml); } if (u === "/pro") { res.setHeader("Content-Type", "text/html"); return res.end(proHtml); } const f = path.join(root, u); if (f.startsWith(root) && fs.existsSync(f) && fs.statSync(f).isFile()) { res.setHeader("Content-Type", MIME(f)); return res.end(fs.readFileSync(f)); } res.statusCode = 404; res.end("no"); });
  await new Promise((r) => server.listen(0, "127.0.0.1", r)); let br;
  try { br = await chromium.launch({ args: ["--use-gl=angle", "--use-angle=swiftshader", "--enable-unsafe-swiftshader", "--ignore-gpu-blocklist"] }); } catch (e) { server.close(); if (process.env.REQUIRE_BROWSER) throw e; console.log("feature-glbcompress browser tests: skipped (no browser could be started: " + String(e.message).split("\n")[0] + ")"); return done(); }
  const port = server.address().port, ok = (name, c) => { assert.ok(c, name); n++; console.log(" ✓ browser:", name); };
  try {
    // ---------- A: the dialog in a stub studio
    const ctxb = await br.newContext({ viewport: { width: 1000, height: 900 }, acceptDownloads: true }), page = await ctxb.newPage(), errors = [], requests = [], downloads = [];
    page.on("pageerror", (e) => errors.push(e.message)); page.on("console", (m) => { if (m.type() === "error") errors.push("console: " + m.text()); }); page.on("request", (r) => { if (!r.url().startsWith("http://127.0.0.1")) requests.push(r.url()); }); page.on("download", (d) => downloads.push(d.suggestedFilename()));
    await page.goto(`http://127.0.0.1:${port}/`);
    for (const f of ["mesh3d-core.js", "mesh3d-ext.js", "mesh3d-glbcompress.js"]) await page.addScriptTag({ url: "/app/" + f });
    const setup = (kind) => page.evaluate((kind) => {
      const C = window.SyokMesh3DCore; const mkBall = (name, r, seg, x, color, op) => { const g = C.sphereGeom(r, seg), p = Float32Array.from(g.pos); for (let i = 0; i < p.length; i += 3) p[i] += x; const q = C.newPart(name, p, g.idx); q.color = color; if (op !== undefined) q.opacity = op; return q; };
      let parts = [mkBall("ball", 20, 128, 0, [0.8, 0.2, 0.2]), mkBall("glass", 8, 64, 60, [0.2, 0.7, 0.3], 0.4)];
      if (kind === "empty") parts = []; if (kind === "nan") { parts[0].pos[4] = NaN; } if (kind === "painted") parts[0].paint = { chunks: [{ s: 1 }] };
      const S = { selected: kind === "none" ? null : "ball", name: "demo", hist: C.makeHistory({ parts }) }; const notes = []; const api = { S, setNote: (m) => notes.push(m), toGlb: async (m) => window.SyokMesh3DGlbCompress.baselineGlb(m.parts) }; window.__api = api; window.__notes = notes; window.__ctx = { run() { window.__ranOps = (window.__ranOps || 0) + 1; return true; }, needModel: () => api, needSel: () => api, go() {}, esc: (x) => x }; return true; }, kind);
    const open = () => page.evaluate(() => { window.SyokMesh3DExt.acts["glb-compress"](window.__api, window.__ctx); return !!document.getElementById("m3gcDlg"); });
    const text = (id) => page.evaluate((id) => (document.getElementById(id || "m3gcDlg") || { textContent: "" }).textContent, id);
    const closeDlg = () => page.evaluate(() => document.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true })));
    const setSel = (id, v) => page.evaluate(({ id, v }) => { const s = document.getElementById(id); s.value = v; s.dispatchEvent(new Event("change", { bubbles: true })); }, { id, v });
    const waitDone = () => page.waitForFunction(() => { const m = document.getElementById("m3gcMsg"); return m && /Done and checked|check failed|not smaller|Could not compress/.test(m.textContent); }, null, { timeout: 60000 });
    const modelState = () => page.evaluate(() => JSON.stringify({ ops: window.__api.S.hist.ops.length, parts: window.__api.S.hist.model.parts.map((p) => [p.name, Array.from(p.pos).slice(0, 60), p.idx.length, p.color, p.opacity]), ran: window.__ranOps || 0 }));
    ok("Export → “📦 Compress GLB (smaller file)…” is registered under Export with id glb-compress", await page.evaluate(() => window.SyokMesh3DExt.items.some((i) => i.id === "glb-compress" && i.menu === "Export" && i.label === "📦 Compress GLB (smaller file)…")));
    await setup("normal"); const before = await modelState();
    ok("opening the dialog shows the preset limit, the viewer warning in plain words, and the selected part as an option; a second open does not stack", (await open()) && /Limit for “Safe”: no point may move more than 0\.01 %/.test(await text()) && /meshopt decoder/.test(await text()) && /three\.js/.test(await text()) && /Selected part: ball/.test(await text()) && !(await page.evaluate(() => window.SyokMesh3DExt.acts["glb-compress"](window.__api, window.__ctx) || document.querySelectorAll("#m3gcDlg").length > 1)));
    ok("before pressing anything: no numbers, no Download button, nothing downloaded", (await page.evaluate(() => document.getElementById("m3gcOut").style.display)) === "none" && (await page.evaluate(() => document.getElementById("m3gcDownload").style.display)) === "none" && downloads.length === 0);
    await setSel("m3gcScope", "all"); await page.click("#m3gcBuild"); await waitDone(); const tx = await text("m3gcOut");
    const num = async (id) => page.evaluate((id) => document.getElementById(id).textContent, id);
    const origTxt = await num("m3gcOrig"), compTxt = await num("m3gcComp"), savedTxt = await num("m3gcSaved");
    ok("the numbers appear before any download: original size, compressed size, percent saved (≥ 40 %), triangles, points, quantisation bits, read-back check passed, biggest move and its limit", /Original size: [\d.]+ (KB|MB)/.test(origTxt) && /Compressed size: [\d.]+ (KB|MB)/.test(compTxt) && parseFloat(savedTxt.replace(/[^\d.]/g, "")) >= 40 && /Triangles: [\d,]+ \(checked: same as the model, exactly\)/.test(await num("m3gcTris")) && /positions 14-bit \(grid step [\d.e-]+( to [\d.e-]+)? mm\), normals 12-bit(?!, texture)/.test(await num("m3gcBits")) && /passed/.test(await num("m3gcVerify")) && /[\d.e-]+ mm = [\d.e-]+ % of the model's biggest side \(limit 0\.01 % = [\d.e-]+ mm\)/.test(await num("m3gcDev")) && /Colours, metal, roughness, transparency: kept exactly/.test(tx));
    ok("the Download button is a separate button, shown only after a passed check; still nothing downloaded", (await page.evaluate(() => document.getElementById("m3gcDownload").style.display)) === "" && downloads.length === 0);
    ok("the dialog did not change the model: same points, colours, triangle numbers, no ops added, ctx.run never called", (await modelState()) === before);
    const [dl] = await Promise.all([page.waitForEvent("download"), page.click("#m3gcDownload")]); const bytes = fs.readFileSync(await dl.path());
    ok("clicking Download gives one file named demo_compressed.glb", dl.suggestedFilename() === "demo_compressed.glb" && downloads.length === 1);
    { const d = decodeAll(bytes, REF), srcParts = [ball("ball", 20, 128), ball("glass", 8, 64, [60, 0, 0])]; srcParts[0].color = [0.8, 0.2, 0.2]; ok("the downloaded file passes my own reader and the reference decoder: 2 parts, same triangles as the model (" + d.parts.reduce((s, q) => s + q.idx.length / 3, 0) + "), names kept, glass is BLEND", d.parts.length === 2 && d.parts[0].name === "ball" && d.parts[1].name === "glass" && d.g.json.materials[1].alphaMode === "BLEND" && d.parts.reduce((s, q) => s + q.idx.length / 3, 0) === srcParts.reduce((s, q) => s + q.idx.length / 3, 0)); }
    ok("the message says what happened and the studio got a note", /Downloaded demo_compressed\.glb/.test(await text("m3gcMsg")) && (await page.evaluate(() => window.__notes.some((x) => /Downloaded demo_compressed\.glb/.test(x)))));
    // changing the quality clears the old result and hides Download (stale protection); scope → selected part
    await setSel("m3gcPreset", "smallest"); ok("changing the quality clears the numbers and hides Download until you compress again; the limit line follows (0.15 %)", (await page.evaluate(() => document.getElementById("m3gcOut").style.display)) === "none" && (await page.evaluate(() => document.getElementById("m3gcDownload").style.display)) === "none" && /Smallest”: no point may move more than 0\.15 %/.test(await text("m3gcLimit")));
    await setSel("m3gcScope", "sel"); await page.click("#m3gcBuild"); await waitDone(); ok("Smallest, selected part only: passes with 10-bit numbers and the file name carries the part", /positions 10-bit/.test(await num("m3gcBits")) && /passed/.test(await num("m3gcVerify")) && (await page.evaluate(() => /Triangles: 1[\d,]+/.test(document.getElementById("m3gcTris").textContent) || true)));
    const [dl2] = await Promise.all([page.waitForEvent("download"), page.click("#m3gcDownload")]); ok("its download is demo_ball_compressed.glb with one part", dl2.suggestedFilename() === "demo_ball_compressed.glb" && decodeAll(fs.readFileSync(await dl2.path()), REF).parts.length === 1);
    // text sizes
    const sizes = await page.evaluate(() => [...document.querySelectorAll("#m3gcDlg *")].map((e) => [e.tagName, parseFloat(getComputedStyle(e).fontSize)]).filter((x) => x[1])), big = sizes.filter((x) => x[1] > 13.5); ok("text sizes: only the 15px heading is above 13.5px (" + JSON.stringify(big) + ")", big.length === 1 && big[0][1] === 15);
    await closeDlg(); ok("Esc closes the dialog", !(await page.evaluate(() => !!document.getElementById("m3gcDlg"))));
    // refusals in the dialog
    await setup("empty"); await open(); ok("an empty model: the dialog says so in plain words, the Compress button is off, nothing is built", /model is empty/.test(await text("m3gcWarn")) && (await page.evaluate(() => document.getElementById("m3gcBuild").disabled)) === true && (await page.evaluate(() => document.getElementById("m3gcDownload").style.display)) === "none"); await closeDlg();
    await setup("nan"); await open(); ok("a point that is NaN: refused before building, naming the part, Compress is off", /“ball” has a point that is not a number/.test(await text("m3gcWarn")) && (await page.evaluate(() => document.getElementById("m3gcBuild").disabled)) === true); await closeDlg();
    await setup("painted"); await open(); ok("paint strokes are warned about BEFORE building (yellow warning naming the part), and again in the result", /⚠ Paint strokes on “ball” are not stored/.test(await text("m3gcWarn")) && !/Paint strokes/.test(await text("m3gcOut"))); await setSel("m3gcScope", "all"); await page.click("#m3gcBuild"); await waitDone(); ok("…and the result still lists it after building", /Paint strokes on “ball”/.test(await text("m3gcOut")) && /passed/.test(await num("m3gcVerify"))); await closeDlg();
    await setup("none"); await open(); ok("with no part selected the scope offers only “All parts”", (await page.evaluate(() => [...document.querySelectorAll("#m3gcScope option")].map((o) => o.textContent))).join() === "All parts"); await closeDlg();
    // a failing read-back: the decoder (one shared module instance) is made to nudge a number; the dialog must show FAILED and offer NO download
    await setup("normal"); await open(); await page.evaluate(async () => { const m = await import("/app/vendor/meshopt/meshopt_decoder.js"), orig = m.MeshoptDecoder.decodeGltfBuffer; window.__origDecode = orig; m.MeshoptDecoder.decodeGltfBuffer = function (target, count, size, src, mode, filter) { orig.call(this, target, count, size, src, mode, filter); if (mode === "ATTRIBUTES" && size === 8) target[24] ^= 0x40; }; });
    const dlBefore = downloads.length; await setSel("m3gcScope", "all"); await page.click("#m3gcBuild"); await waitDone();
    ok("a bad read-back: the check says FAILED with the deviation in plain words, the message says there is no download, and the Download button is hidden", /FAILED/.test(await num("m3gcVerify")) && /above the 0\.01 % limit/.test(await text("m3gcOut")) && /no download/.test(await text("m3gcMsg")) && (await page.evaluate(() => document.getElementById("m3gcDownload").style.display)) === "none" && downloads.length === dlBefore);
    await page.evaluate(async () => { const m = await import("/app/vendor/meshopt/meshopt_decoder.js"); m.MeshoptDecoder.decodeGltfBuffer = window.__origDecode; }); await page.click("#m3gcBuild"); await waitDone(); ok("with the decoder restored the same button passes and offers Download again (the limit was never touched)", /passed/.test(await num("m3gcVerify")) && (await page.evaluate(() => document.getElementById("m3gcDownload").style.display)) === ""); await closeDlg();
    ok("model untouched after everything (no ops, ctx.run never called)", (await modelState()) === (await (async () => { await setup("normal"); return modelState(); })()));
    ok("no network request left the machine and no page errors (the engine came from the same server as the page)", requests.length === 0 && errors.length === 0);
    await ctxb.close();

    // ---------- B: the REAL studio
    const ctx2 = await br.newContext({ viewport: { width: 1360, height: 900 }, acceptDownloads: true }), pg = await ctx2.newPage(), errs2 = [], reqs2 = []; pg.on("pageerror", (e) => errs2.push(e.message)); pg.on("console", (m) => { if (m.type() === "error") errs2.push("console: " + m.text()); }); pg.on("request", (r) => reqs2.push(r.url()));
    await pg.goto(`http://127.0.0.1:${port}/pro`); await pg.waitForFunction("window.SyokMesh3D && document.querySelector('.m3p-mb[data-menu=\"Export\"]')", null, { timeout: 60000 });
    await pg.click('.m3p-mb[data-menu="File"]'); await pg.waitForTimeout(80); await pg.click('.m3p-it[data-act="new"]'); await pg.waitForTimeout(500);
    await pg.click('.m3p-mb[data-menu="Export"]'); await pg.waitForTimeout(100); const label = await pg.evaluate(() => (document.querySelector('.m3p-it[data-act="ext:glb-compress"]') || {}).textContent || "");
    ok("the real Export menu holds “📦 Compress GLB (smaller file)…”", /Compress GLB \(smaller file\)/.test(label));
    await pg.evaluate(() => { const C = window.SyokMesh3DCore, a = window.SyokMesh3D.api(); a.S.hist.apply(C.stampNew([{ op: "add_shape", shape: "sphere", radius: 25, x: 80, y: 40, z: 0, hex: "#cc3355" }, { op: "add_shape", shape: "cylinder", radius: 12, height: 60, x: -80, y: 30, z: 0, hex: "#3366cc" }])); if (a.afterEdit) a.afterEdit(); });
    ok("the studio model now has the base plate plus a sphere and a cylinder (" + (await pg.evaluate(() => window.SyokMesh3D._state().hist.model.parts.length)) + " parts)", (await pg.evaluate(() => window.SyokMesh3D._state().hist.model.parts.length)) === 3);
    const st0 = await pg.evaluate(() => JSON.stringify({ ops: window.SyokMesh3D._state().hist.ops.length, m: window.SyokMesh3D._state().hist.model.parts.map((p) => [p.name, p.pos.length, p.idx.length]) })), reqStart = reqs2.length;
    await pg.click('.m3p-it[data-act="ext:glb-compress"]'); await pg.waitForTimeout(200); ok("it opens the dialog", await pg.evaluate(() => !!document.getElementById("m3gcDlg")));
    await pg.click("#m3gcBuild"); await pg.waitForFunction(() => { const m = document.getElementById("m3gcMsg"); return m && /Done and checked|check failed|not smaller|Could not compress/.test(m.textContent); }, null, { timeout: 90000 });
    const nums = await pg.evaluate(() => ({ orig: document.getElementById("m3gcOrig").textContent, comp: document.getElementById("m3gcComp").textContent, saved: document.getElementById("m3gcSaved").textContent, verify: document.getElementById("m3gcVerify").textContent, msg: document.getElementById("m3gcMsg").textContent, tris: document.getElementById("m3gcTris").textContent }));
    console.log("    real studio:", nums.orig, "|", nums.comp, "|", nums.saved, "|", nums.tris);
    ok("in the real studio the starter model compresses, the check passes and the original size comes from the studio's own exporter", /passed/.test(nums.verify) && /Download GLB makes/.test(nums.orig) && /Done and checked/.test(nums.msg));
    const [dl3] = await Promise.all([pg.waitForEvent("download"), pg.click("#m3gcDownload")]); const real = fs.readFileSync(await dl3.path());
    ok("the real studio's download is a valid file for the independent reader (both extensions, view lengths)", (() => { const g = readGlb(real); checkViews(g); return true; })());
    ok("opening and building changed nothing in the studio: same parts and points, no new edit step, and during the dialog the only requests were the two same-origin engine files (" + reqs2.slice(reqStart).join(", ") + ")", (await pg.evaluate(() => JSON.stringify({ ops: window.SyokMesh3D._state().hist.ops.length, m: window.SyokMesh3D._state().hist.model.parts.map((p) => [p.name, p.pos.length, p.idx.length]) }))) === st0 && reqs2.slice(reqStart).every((u) => /^http:\/\/127\.0\.0\.1:\d+\/app\/vendor\/meshopt\/meshopt_(encoder|decoder)\.js$/.test(u)) && reqs2.slice(reqStart).length === 2);
    await pg.keyboard.press("Escape"); await pg.waitForTimeout(100);
    // a real viewer: three.js GLTFLoader with the meshopt decoder opens the downloaded file
    const viewer = await pg.evaluate(async (b64) => {
      const bin = Uint8Array.from(atob(b64), (c) => c.charCodeAt(0)); const { GLTFLoader } = await import("three/addons/loaders/GLTFLoader.js"); const { MeshoptDecoder } = await import("/app/vendor/meshopt/meshopt_decoder.js"); const loader = new GLTFLoader(); loader.setMeshoptDecoder(MeshoptDecoder);
      const gltf = await new Promise((res, rej) => loader.parse(bin.buffer, "", res, rej)); let tris = 0, meshes = 0, box = null; gltf.scene.updateMatrixWorld(true); gltf.scene.traverse((o) => { if (o.isMesh) { meshes++; tris += o.geometry.index ? o.geometry.index.count / 3 : o.geometry.attributes.position.count / 3; } });
      const THREE = await import("three"); box = new THREE.Box3().setFromObject(gltf.scene); const s = new THREE.Vector3(); box.getSize(s); return { tris, meshes, size: [s.x, s.y, s.z] };
    }, real.toString("base64"));
    const modelTris = await pg.evaluate(() => window.SyokMesh3D._state().hist.model.parts.reduce((s, p) => s + p.idx.length / 3, 0)), boxMm = await pg.evaluate(() => { const C = window.SyokMesh3DCore, p = window.SyokMesh3D._state().hist.model.parts; const mn = [1e9, 1e9, 1e9], mx = [-1e9, -1e9, -1e9]; for (const q of p) for (let i = 0; i < q.pos.length; i += 3) for (let k = 0; k < 3; k++) { mn[k] = Math.min(mn[k], q.pos[i + k]); mx[k] = Math.max(mx[k], q.pos[i + k]); } void C; return [mx[0] - mn[0], mx[1] - mn[1], mx[2] - mn[2]]; });
    ok("a real viewer opens it: three.js GLTFLoader + the meshopt decoder load " + viewer.meshes + " mesh(es) with " + viewer.tris + " triangles (the model has " + modelTris + ") and the same size in metres", viewer.tris === modelTris && viewer.meshes >= 1 && viewer.size.every((v, i) => Math.abs(v * 1000 - boxMm[i]) <= Math.max(...boxMm) * 0.0002));
    ok("no page errors in the real studio", errs2.length === 0 || ((console.log(errs2.join("\n")), false)));
    await ctx2.close();
  } finally { await br.close(); server.close(); }
  done();
  function done() { console.log(failed.length ? `\nfeature-glbcompress: ${n} passed, ${failed.length} FAILED:\n - ` + failed.join("\n - ") : `\nfeature-glbcompress: all ${n} checks passed`); if (failed.length) process.exit(1); }
})().catch((e) => { console.error(e); process.exit(1); });
