/*
 * Syok AI — 🧊 3D Studio: "🎮 FBX (Unity, Unreal, Maya)…" under the Export menu.
 * Written for this studio, MIT licence. Our own writer and our own reader for the check; no Autodesk SDK, no FBX library.
 * The file layout follows what three open readers / writers accept: three.js FBXLoader (MIT), ufbx (MIT) and assimp (BSD). The fixed file id, time and
 * footer bytes are the well-known set that assimp also writes (the real ones are a hash that only Autodesk's own library can make).
 *
 *   buildFbx({ name, parts, scene, pictures, options })       → Uint8Array   binary FBX 7.4, arrays uncompressed. Pure: same input, same bytes.
 *   buildFbxAsync(input, { onProgress, stop })                → { bytes, stats, notes }  same bytes, but hands the page back every few milliseconds
 *   preparePictures(parts, { read, write })                   splits the metallic-roughness picture in two and makes the shadow picture grey (needs a canvas, so it is handed in)
 *   readFbx(bytes) / verify(bytes, input) / verifyAsync(...)  our own reader and the check that runs before the download button appears
 *
 * Units: the studio keeps millimetres. The file is written in CENTIMETRES with UnitScaleFactor 1 (that number means "1 unit = 1 cm"). Centimetres are what
 * Unreal and Maya count in, so they read the numbers as they are, and Unity turns the declared centimetres into its metres. Any other unit relies
 * on every program rescaling the model AND its skeleton AND its movements; many then leave a scale of 100 or 0.01 on the objects.
 * Axes: Y up, X to the side, Z to the front (the same as the studio), triangles counter-clockwise from outside. Pictures: FBX counts v from the bottom, the studio from the top → 1 - v.
 * Colours: the studio keeps linear numbers; FBX tools read material colours as ordinary screen (sRGB) colours, so they are converted.
 * Shine: FBX has no official metal / roughness. Written three ways: classic Phong (ShininessExponent = 100·(1 − roughness)², ReflectionFactor = metalness), the
 * "Maya|…" names of Maya's own game material (assimp and three.js read them), and separate metalness and roughness pictures with the multipliers already in them.
 * Skeleton: bones are LimbNodes whose rest direction is the world's, so a bone's local rotation is exactly the movement's quaternion, written as X-then-Y-then-Z degrees.
 */
(function (root) {
  "use strict";
  const LIMITS = { MAX_TRIS: 2000000, MAX_PARTS: 4096, MAX_JOINTS: 1024, MAX_KEYS: 12000000, MAX_TEX_FILE: 48e6, MAX_TEX_TOTAL: 200e6, MAX_BYTES: 1.5e9 };
  const VERSION = 7400, KTIME = 46186158000, STEP = 32768; // KTIME = FBX time units in one second
  const MM = 0.1; // millimetres → centimetres
  const FILE_ID = [0x28, 0xb3, 0x2a, 0xeb, 0xb6, 0x24, 0xcc, 0xc2, 0xbf, 0xc8, 0xb0, 0x2a, 0xa9, 0x2b, 0xfc, 0xf1], CTIME = "1970-01-01 10:00:00:000";
  const FOOT_ID = [0xfa, 0xbc, 0xab, 0x09, 0xd0, 0xc8, 0xd4, 0x66, 0xb1, 0x76, 0xfb, 0x83, 0x1c, 0xf7, 0x26, 0x7e], FOOT_MAGIC = [0xf8, 0x5a, 0x8c, 0x6a, 0xde, 0xf5, 0xd9, 0x7e, 0xec, 0xe9, 0x0c, 0xe3, 0x75, 0x8f, 0x29, 0x0b];
  const CREATOR = "Syok 3D Studio FBX writer 1";
  const isNum = (v) => typeof v === "number" && Number.isFinite(v), clamp01 = (v) => (v < 0 ? 0 : v > 1 ? 1 : v), fmt = (n) => Math.round(n).toLocaleString("en-US");
  const srgb = (c) => { c = clamp01(c); return c <= 0.0031308 ? c * 12.92 : 1.055 * Math.pow(c, 1 / 2.4) - 0.055; };
  const PREVIEW = " (collision hull preview)";
  const realParts = (list) => (list || []).filter((p) => !(p && typeof p.name === "string" && p.name.endsWith(PREVIEW)));
  const triCount = (p) => (p.idx ? p.idx.length : p.pos.length / 3) / 3;
  const quote = (s) => "“" + String(s).slice(0, 40) + "”";

  /** why the model cannot be written, in plain words, or null */
  function problem(parts) {
    parts = realParts(parts);
    if (!parts.length) return "There is nothing to export: the model has no parts.";
    if (parts.length > LIMITS.MAX_PARTS) return "The model has " + fmt(parts.length) + " parts; this tool handles up to " + fmt(LIMITS.MAX_PARTS) + ".";
    let tris = 0;
    for (const p of parts) {
      const nm = quote(p && p.name);
      if (!p || !p.pos || !(p.pos.length >= 9) || p.pos.length % 3) return nm + " has no usable surface (its points are missing or incomplete).";
      const nv = p.pos.length / 3, P = p.pos, I = p.idx;
      tris += triCount(p); if (tris > LIMITS.MAX_TRIS) return "The model has more than " + fmt(LIMITS.MAX_TRIS) + " triangles, the most this tool writes. Reduce it first (Tools → Reduce triangles).";
      for (let i = 0; i < P.length; i++) if (!Number.isFinite(P[i])) return nm + " has a point that is not a number, so it cannot be exported. Repair it first.";
      if (I) { if (I.length % 3) return nm + " has an incomplete triangle list."; for (let i = 0; i < I.length; i++) { const v = I[i]; if (!(v >= 0 && v < nv) || v !== Math.floor(v)) return nm + " has a triangle that uses a point that does not exist."; } }
      else if (nv % 3) return nm + " has an incomplete triangle list.";
    }
    return tris === 0 ? "There is nothing to export: the model has no triangles." : null;
  }

  // ---------------------------------------------------------------- pictures
  const b64bytes = (s) => { if (typeof Buffer !== "undefined") return new Uint8Array(Buffer.from(s, "base64")); const bin = atob(s), u = new Uint8Array(bin.length); for (let i = 0; i < bin.length; i++) u[i] = bin.charCodeAt(i); return u; };
  const isPng = (b) => b.length > 8 && b[0] === 0x89 && b[1] === 0x50 && b[2] === 0x4e && b[3] === 0x47, isJpg = (b) => b.length > 3 && b[0] === 0xff && b[1] === 0xd8 && b[2] === 0xff;
  /** data: picture of this studio → { ext, bytes } or null. Only PNG / JPEG data pictures (never a web address); the first bytes are checked too. */
  function readDataPicture(url) {
    if (typeof url !== "string" || url.length > LIMITS.MAX_TEX_FILE * 1.4) return null;
    const head = /^data:image\/(png|jpeg|jpg);base64,/.exec(url.slice(0, 40)); if (!head) return null;
    let bytes; try { bytes = b64bytes(url.slice(head[0].length)); } catch (e) { return null; }
    if (!bytes.length || bytes.length > LIMITS.MAX_TEX_FILE || !(head[1] === "png" ? isPng(bytes) : isJpg(bytes))) return null;
    return { ext: head[1] === "png" ? "png" : "jpg", bytes };
  }
  const uvOk = (p) => { if (!p.uv || p.uv.length !== (p.pos.length / 3) * 2) return false; for (let i = 0; i < p.uv.length; i++) if (!Number.isFinite(p.uv[i])) return false; return true; };
  const metalOf = (p) => (isNum(p.metal) ? clamp01(p.metal) : 0.1), roughOf = (p) => (isNum(p.rough) ? clamp01(p.rough) : 0.6);
  /**
   * io.read(dataUrl) → { w, h, data: RGBA bytes } and io.write(w, h, RGBA bytes) → PNG bytes (both may be async).
   * Result: one entry per part (same order as `parts`): null or { metal, rough, ao: { ext, bytes }, meanMetal, meanRough }.
   * glTF packing: G = roughness, B = metalness. The part's own metal / rough numbers and the ao strength are multiplied in, because FBX has no place for them.
   */
  async function preparePictures(parts, io) {
    const cache = new Map(), pix = new Map(), out = [];
    const read = async (url) => { if (!pix.has(url)) pix.set(url, readDataPicture(url) ? await io.read(url) : null); return pix.get(url); };
    const once = async (key, make) => { if (!cache.has(key)) cache.set(key, await make()); return cache.get(key); };
    const grey = async (im, f) => { const n = im.w * im.h, d = new Uint8ClampedArray(n * 4); let sum = 0; for (let i = 0; i < n; i++) { const v = f(im.data, i * 4); d[i * 4] = d[i * 4 + 1] = d[i * 4 + 2] = v; d[i * 4 + 3] = 255; sum += d[i * 4]; } return { ext: "png", bytes: await io.write(im.w, im.h, d), mean: sum / n / 255 }; };
    for (const p of parts) {
      const m = p && p.maps; if (!m || !(m.mr || m.ao) || !uvOk(p)) { out.push(null); continue; }
      const e = {};
      try {
        if (m.mr) {
          const im = await read(m.mr);
          if (im) {
            const me = metalOf(p), ro = roughOf(p);
            const M = await once("m" + me + "|" + m.mr, () => grey(im, (d, i) => d[i + 2] * me)), R = await once("r" + ro + "|" + m.mr, () => grey(im, (d, i) => d[i + 1] * ro));
            e.metal = M; e.rough = R; e.meanMetal = M.mean; e.meanRough = R.mean;
          }
        }
        if (m.ao) { const im = await read(m.ao), s = isNum(p.aoStrength) ? clamp01(p.aoStrength) : 1; if (im) e.ao = await once("a" + s + "|" + m.ao, () => grey(im, (d, i) => 255 * (1 - s) + d[i] * s)); }
      } catch (err) { e.failed = true; }
      out.push(e);
    }
    return out;
  }

  // ---------------------------------------------------------------- the file as a tree of records. A record = { n: name, p: properties, k: children or null }
  const enc = new TextEncoder(), dec = new TextDecoder();
  const node = (n, p, k) => ({ n, p: p || [], k: k || null });
  const I = (v) => ({ t: "I", v }), L = (v) => ({ t: "L", v }), D = (v) => ({ t: "D", v }), S = (v) => ({ t: "S", v: enc.encode(v) }), R = (v) => ({ t: "R", v }), C = (v) => ({ t: "C", v });
  const BYTES = { d: 8, l: 8, f: 4, i: 4 }, TYPED = { d: Float64Array, l: BigInt64Array, f: Float32Array, i: Int32Array };
  /** an array property; fill(target, from, count) writes values from … from+count-1, so a big array never exists twice in memory */
  const A = (t, n, fill) => ({ t, n, fill });
  const list = (t, a) => A(t, a.length, (o, from, c) => { for (let i = 0; i < c; i++) o[i] = a[from + i]; });
  const cls = (name, c) => S(name + "\u0000\u0001" + c); // FBX keeps "name" and "class" in one text with these two bytes between
  const KIND = { int: ["Integer", I], enum: ["", I], bool: ["", I], double: ["Number", D], Number: ["", D], Float: ["", D], ColorRGB: ["Color", D], Color: ["", D], Vector3D: ["Vector", D], Vector: ["", D], KTime: ["Time", L], KString: ["", S], "Lcl Translation": ["", D], "Lcl Rotation": ["", D], "Lcl Scaling": ["", D], Visibility: ["", D], "Visibility Inheritance": ["", I], object: ["", S], Compound: ["", S], ULongLong: ["", L] };
  const P = (name, type, flags, ...v) => node("P", [S(name), S(type), S(KIND[type][0]), S(flags), ...v.map(KIND[type][1])]);
  const props = (...ps) => node("Properties70", [], ps);
  const kv = (n, ...p) => node(n, p);

  function propSize(p) { switch (p.t) { case "C": return 2; case "I": return 5; case "L": case "D": return 9; case "S": case "R": return 5 + p.v.length; default: return 13 + p.n * BYTES[p.t]; } }
  /** fills in the byte sizes, children first, so every record's end offset is known before anything is written */
  function measure(nd) {
    let ps = 0; for (const p of nd.p) ps += propSize(p); nd.ps = ps; nd.nm = enc.encode(nd.n); let s = 13 + nd.nm.length + ps;
    if (nd.k || !nd.p.length) { nd.nul = true; if (nd.k) for (const c of nd.k) s += measure(c); s += 13; } // a record with children (or with nothing at all) ends in 13 zero bytes
    return (nd.size = s);
  }
  function* writeTree(top, onBytes) {
    let total = 27 + 13; for (const t of top) total += measure(t); const bodyEnd = total;
    const pad = 16 - ((bodyEnd + 16) % 16); total = bodyEnd + 16 + pad + 4 + 4 + 120 + 16;
    if (total > LIMITS.MAX_BYTES) throw new Error("The file would be " + fmt(total / 1048576) + " MB, more than this tool writes. Reduce the triangles or leave the pictures out.");
    const out = new Uint8Array(total), dv = new DataView(out.buffer); let o = 0;
    out.set(enc.encode("Kaydara FBX Binary  \u0000\u001a\u0000"), 0); dv.setUint32(23, VERSION, true); o = 27;
    function* put(nd) {
      const end = o + nd.size; dv.setUint32(o, end, true); dv.setUint32(o + 4, nd.p.length, true); dv.setUint32(o + 8, nd.ps, true); out[o + 12] = nd.nm.length; out.set(nd.nm, o + 13); o += 13 + nd.nm.length;
      for (const p of nd.p) {
        out[o++] = p.t.charCodeAt(0);
        if (p.t === "C") out[o++] = p.v; else if (p.t === "I") { dv.setInt32(o, p.v, true); o += 4; } else if (p.t === "L") { dv.setBigInt64(o, BigInt(p.v), true); o += 8; } else if (p.t === "D") { dv.setFloat64(o, p.v, true); o += 8; }
        else if (p.t === "S" || p.t === "R") { dv.setUint32(o, p.v.length, true); out.set(p.v, o + 4); o += 4 + p.v.length; }
        else {
          const w = BYTES[p.t]; dv.setUint32(o, p.n, true); dv.setUint32(o + 4, 0, true); dv.setUint32(o + 8, p.n * w, true); o += 12; // encoding 0 = not compressed
          const buf = new TYPED[p.t](Math.min(STEP, p.n)), raw = new Uint8Array(buf.buffer);
          for (let i = 0; i < p.n; i += STEP) { const c = Math.min(STEP, p.n - i); p.fill(buf, i, c); out.set(c === buf.length ? raw : raw.subarray(0, c * w), o); o += c * w; if (c === STEP) { if (onBytes) onBytes(o / total); yield; } }
        }
      }
      if (nd.k) for (const c of nd.k) yield* put(c);
      if (nd.nul) o += 13;
      if (o !== end) throw new Error("The writer lost count inside “" + nd.n + "”.");
    }
    for (const t of top) { yield* put(t); yield; }
    o += 13; out.set(FOOT_ID, o); o += 16 + pad + 4; dv.setUint32(o, VERSION, true); o += 4 + 120; out.set(FOOT_MAGIC, o); o += 16;
    if (o !== total) throw new Error("The writer lost count at the end of the file.");
    return out;
  }

  // ---------------------------------------------------------------- geometry and rotation maths
  /** area-weighted point normals, the same rule the studio's own view uses (three.js computeVertexNormals), so hard edges stay hard */
  function* pointNormals(pos, idx) {
    const nv = pos.length / 3, nt = (idx ? idx.length : nv) / 3, N = new Float32Array(nv * 3);
    for (let t = 0; t < nt; t++) {
      const a = (idx ? idx[t * 3] : t * 3) * 3, b = (idx ? idx[t * 3 + 1] : t * 3 + 1) * 3, c = (idx ? idx[t * 3 + 2] : t * 3 + 2) * 3;
      const ux = pos[b] - pos[a], uy = pos[b + 1] - pos[a + 1], uz = pos[b + 2] - pos[a + 2], vx = pos[c] - pos[a], vy = pos[c + 1] - pos[a + 1], vz = pos[c + 2] - pos[a + 2];
      const x = uy * vz - uz * vy, y = uz * vx - ux * vz, z = ux * vy - uy * vx;
      N[a] += x; N[a + 1] += y; N[a + 2] += z; N[b] += x; N[b + 1] += y; N[b + 2] += z; N[c] += x; N[c + 1] += y; N[c + 2] += z;
      if ((t & 32767) === 32767) yield;
    }
    for (let v = 0; v < nv * 3; v += 3) { const l = Math.hypot(N[v], N[v + 1], N[v + 2]); if (l > 0) { N[v] /= l; N[v + 1] /= l; N[v + 2] /= l; } else N[v + 1] = 1; if (v % 196608 === 0) yield; }
    return N;
  }
  const DEG = 180 / Math.PI;
  /**
   * Local quaternions (x y z w) of one joint → degrees about X, then Y, then Z (FBX rotation order 0, matrix = Rz·Ry·Rx). Every rotation has two such readings, and each angle
   * may be shifted by whole turns; the one closest to the frame before is taken, so a curve never jumps by 360° (or flips by 180°).
   */
  function eulerTrack(rot, frames, J, j) {
    const out = new Float32Array(frames * 3); let px = 0, py = 0, pz = 0;
    const near = (a, ref) => a + 360 * Math.round((ref - a) / 360);
    for (let f = 0; f < frames; f++) {
      const o = (f * J + j) * 4; let x = rot[o], y = rot[o + 1], z = rot[o + 2], w = rot[o + 3]; const l = Math.hypot(x, y, z, w); if (l > 1e-12) { x /= l; y /= l; z /= l; w /= l; } else { x = y = z = 0; w = 1; }
      const m00 = 1 - 2 * (y * y + z * z), m10 = 2 * (x * y + w * z), m20 = 2 * (x * z - w * y), m21 = 2 * (y * z + w * x), m22 = 1 - 2 * (x * x + y * y), cy = Math.hypot(m00, m10);
      let ex, ey = Math.atan2(-m20, cy) * DEG, ez;
      if (cy > 1e-7) { ex = Math.atan2(m21, m22) * DEG; ez = Math.atan2(m10, m00) * DEG; }
      else { const m01 = 2 * (x * y - w * z), m11 = 1 - 2 * (x * x + z * z); ez = pz; ex = m20 < 0 ? pz + Math.atan2(m01, m11) * DEG : Math.atan2(-m01, m11) * DEG - pz; } // straight up / down: only one combined angle exists, keep Z where it was
      const a = [near(ex, px), near(ey, py), near(ez, pz)], b = [near(ex + 180, px), near(180 - ey, py), near(ez + 180, pz)];
      const da = Math.abs(a[0] - px) + Math.abs(a[1] - py) + Math.abs(a[2] - pz), db = Math.abs(b[0] - px) + Math.abs(b[1] - py) + Math.abs(b[2] - pz), e = db < da - 1e-9 ? b : a;
      px = out[f * 3] = e[0]; py = out[f * 3 + 1] = e[1]; pz = out[f * 3 + 2] = e[2];
    }
    return out;
  }
  const ktime = (frame, fps) => Math.round((frame * KTIME) / fps);
  const TIME_MODE = { 120: 1, 100: 2, 60: 3, 50: 4, 48: 5, 30: 6, 25: 10, 24: 11, 1000: 12, 96: 15, 72: 16 };

  /** why the skeleton cannot be used, or null */
  function sceneProblem(s) {
    const J = s && s.skeleton && s.skeleton.joints; if (!Array.isArray(J) || !J.length) return "it has no bones";
    if (J.length > LIMITS.MAX_JOINTS) return "it has more than " + LIMITS.MAX_JOINTS + " bones";
    for (let i = 0; i < J.length; i++) { const j = J[i]; if (!j || !j.pos || ![0, 1, 2].every((a) => isNum(j.pos[a]))) return "a bone has no position"; if (!Number.isInteger(j.parent) || j.parent < -1 || j.parent >= J.length || j.parent === i) return "a bone has a wrong parent"; }
    for (let i = 0; i < J.length; i++) { let k = i, n = 0; while (k !== -1) { k = J[k].parent; if (++n > J.length) return "its bones form a loop"; } }
    return null;
  }
  function clipProblem(c, nj) {
    if (!c || !Number.isInteger(c.frames) || c.frames < 1 || !isNum(c.fps) || c.fps <= 0) return "has no frames";
    if (!c.rot || c.rot.length !== c.frames * nj * 4 || !c.root || c.root.length !== c.frames * 3) return "does not fit the skeleton";
    for (let i = 0; i < c.rot.length; i++) if (!Number.isFinite(c.rot[i])) return "has a broken number";
    for (let i = 0; i < c.root.length; i++) if (!Number.isFinite(c.root[i])) return "has a broken number";
    return null;
  }
  function skinProblem(s, nv, nj) {
    if (!s || !s.joints || !s.weights || !s.restPos || s.joints.length !== nv * 4 || s.weights.length !== nv * 4 || s.restPos.length !== nv * 3) return true;
    for (let i = 0; i < nv * 4; i++) if (!(s.weights[i] >= 0 && s.weights[i] < Infinity) || (s.weights[i] > 0 && !(s.joints[i] < nj))) return true;
    for (let i = 0; i < nv * 3; i++) if (!Number.isFinite(s.restPos[i])) return true;
    return false;
  }

  const cleanName = (s, or) => (Array.from(String(s === undefined || s === null ? "" : s).replace(/[\u0000-\u001f\u007f]+/g, " ")).slice(0, 120).join("").trim() || or);
  function uniqueNames() { const used = new Set(); return (want) => { let n = want, i = 2; while (used.has(n.toLowerCase())) n = want + "_" + i++; used.add(n.toLowerCase()); return n; }; }
  const fileBase = (s) => { const t = String(s).normalize ? String(s).normalize("NFKD") : String(s); return t.replace(/[^A-Za-z0-9]+/g, "_").replace(/^_+|_+$/g, "").slice(0, 32) || "part"; };
  const trans16 = (x, y, z) => [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, x, y, z, 1];

  /**
   * Decides everything that goes in the file, without writing it: names, bones, which parts follow the skeleton, which movements and pictures are used.
   * Used by both the writer and the check, so the check compares the file with the studio's data and not with the writer's leftovers.
   */
  function layout(input) {
    const opt = Object.assign({ movements: true, pictures: true }, input.options), src = input.parts || [], notes = [], uniq = uniqueNames();
    const why = problem(src); if (why) throw new Error(why);
    let sc = input.scene || null, J = [], clips = [];
    if (sc) { const w = sceneProblem(sc); if (w) { notes.push("⚠ The skeleton was left out: " + w + "."); sc = null; } }
    if (sc) {
      J = sc.skeleton.joints.map((j, i) => ({ name: uniq(cleanName(j.name, "bone_" + (i + 1))), parent: j.parent, pos: [j.pos[0] * MM, j.pos[1] * MM, j.pos[2] * MM] }));
      const cu = uniqueNames(); let keys = 0;
      if (opt.movements) for (const c of sc.clips || []) {
        const w = clipProblem(c, J.length); if (w) { notes.push("⚠ The movement " + quote(c && c.name) + " was left out: it " + w + "."); continue; }
        keys += c.frames * (J.length + 1) * 3; if (keys > LIMITS.MAX_KEYS) { notes.push("⚠ The movement " + quote(c.name) + " and the ones after it were left out: all together they are too long for one file."); break; }
        clips.push({ name: cu(cleanName(c.name, "movement")), fps: c.fps, frames: c.frames, rot: c.rot, root: c.root });
      }
    }
    const parts = [];
    src.forEach((p, at) => {
      if (!p || !realParts([p]).length) return; if (triCount(p) === 0) { notes.push("⚠ " + quote(p.name) + " has no triangles and was left out."); return; }
      const nv = p.pos.length / 3; let skin = sc && sc.skins && Object.prototype.hasOwnProperty.call(sc.skins, p.name) ? sc.skins[p.name] : null;
      if (skin && skinProblem(skin, nv, J.length)) { notes.push("⚠ " + quote(p.name) + " does not follow the skeleton: its bone weights do not fit its surface."); skin = null; }
      const uv = uvOk(p); if (!uv && (p.map || p.maps)) notes.push(quote(p.name) + " has pictures but no usable picture coordinates, so its plain colour was used.");
      parts.push({ src: p, at, name: uniq(cleanName(p.name, "part")), nv, nt: triCount(p), pos: skin ? skin.restPos : p.pos, idx: p.idx || null, uv: uv ? p.uv : null, skin });
    });
    if (sc && !parts.some((p) => p.skin)) notes.push("No part follows the skeleton; the bones are in the file on their own.");
    if (parts.some((p) => p.skin)) notes.push("Parts with bones are written in their rest pose" + (clips.length ? "; the movements then move them." : "."));

    // pictures
    const videos = [], textures = [], byKey = new Map(), nameOf = uniqueNames(); let total = 0;
    const video = (key, pic, base) => {
      let v = byKey.get(key); if (v) return v; if (!pic || !pic.bytes || total + pic.bytes.length > LIMITS.MAX_TEX_TOTAL) return null;
      total += pic.bytes.length; v = { file: nameOf(base) + "." + pic.ext, bytes: pic.bytes }; byKey.set(key, v); videos.push(v); return v;
    };
    for (const q of parts) {
      const p = q.src, m = p.maps || {}, pre = (input.pictures && input.pictures[q.at]) || {}, base = fileBase(q.name);
      const col = p.color && p.color.length >= 3 && [0, 1, 2].every((i) => isNum(p.color[i])) ? [p.color[0], p.color[1], p.color[2]] : [0.75, 0.75, 0.78];
      const em = p.emissive && [0, 1, 2].every((i) => isNum(p.emissive[i])) ? [p.emissive[0], p.emissive[1], p.emissive[2]] : m.emissive ? [1, 1, 1] : [0, 0, 0];
      q.mat = { color: col.map(srgb), emissive: em.map(srgb), opacity: isNum(p.opacity) ? clamp01(p.opacity) : 1, metal: metalOf(p), rough: roughOf(p), normalScale: isNum(p.normalScale) ? p.normalScale : 1, tex: [] };
      if (!opt.pictures || !q.uv) continue;
      const use = (role, key, pic, to) => {
        const v = video(key, pic, base + "_" + role); if (!v) return false; const tk = role + "|" + key; let t = textures.find((x) => x.key === tk); if (!t) { t = { key: tk, name: v.file.replace(/\.\w+$/, ""), video: v }; textures.push(t); }
        q.mat.tex.push({ role, t, to }); return true;
      };
      const plain = (role, url, to, what) => { if (!url) return; if (!use(role, "url" + url, byKey.has("url" + url) ? null : readDataPicture(url), to)) notes.push("The " + what + " picture of " + quote(p.name) + " was left out: it is not a PNG or JPEG picture that fits."); };
      plain("color", p.map, ["DiffuseColor"], "colour"); plain("normal", m.normal, ["NormalMap"], "bump"); plain("emissive", m.emissive, ["EmissiveColor"], "glow");
      if (m.mr) {
        if (pre.metal && pre.rough && use("metalness", "m" + q.mat.metal + "|" + m.mr, pre.metal, ["ReflectionFactor", "Maya|TEX_metallic_map"]) && use("roughness", "r" + q.mat.rough + "|" + m.mr, pre.rough, ["ShininessExponent", "Maya|TEX_roughness_map"])) { q.mat.metal = clamp01(pre.meanMetal); q.mat.rough = clamp01(pre.meanRough); }
        else notes.push("The shine picture of " + quote(p.name) + " could not be split into metalness and roughness, so one value for each was used.");
      }
      if (m.ao && !(pre.ao && use("ao", "a" + (isNum(p.aoStrength) ? clamp01(p.aoStrength) : 1) + "|" + m.ao, pre.ao, ["Maya|TEX_ao_map"]))) notes.push("The soft-shadow picture of " + quote(p.name) + " could not be read and was left out.");
      if (p.map && Math.min(...col) < 0.98 && q.mat.tex.some((x) => x.role === "color")) notes.push(quote(p.name) + " has a colour on top of its picture. Many programs use only the picture.");
      if (m.normal && q.mat.normalScale !== 1) notes.push("The bump strength of " + quote(p.name) + " is in the file, but many programs ignore it; set it there again if needed.");
    }
    return { name: cleanName(input.name, "model"), parts, joints: J, clips, videos, textures, notes };
  }

  /** The skin of one part as one list per joint: { at: Int32Array (points), w: Float64Array (weights) }. Weights of a point add up to 1; a joint named twice is added up. */
  function clusters(q, nj) {
    const s = q.skin, n = new Uint32Array(nj), jt = new Int32Array(4), wt = new Float64Array(4);
    const each = (fn) => { for (let v = 0; v < q.nv; v++) { let k = 0, sum = 0; for (let i = v * 4; i < v * 4 + 4; i++) { const w = s.weights[i]; if (!(w > 0)) continue; sum += w; let a = 0; while (a < k && jt[a] !== s.joints[i]) a++; if (a === k) { jt[k] = s.joints[i]; wt[k++] = w; } else wt[a] += w; } if (!k) { jt[0] = 0; wt[0] = 1; k = 1; sum = 1; } for (let a = 0; a < k; a++) fn(jt[a], v, wt[a] / sum); } }; // a point without any weight follows the first bone
    each((j) => n[j]++); const out = Array.from(n, (c) => ({ at: new Int32Array(c), w: new Float64Array(c) })); n.fill(0);
    each((j, v, w) => { out[j].at[n[j]] = v; out[j].w[n[j]++] = w; }); return out;
  }

  // ---------------------------------------------------------------- the file's contents
  function* make(input, onProgress) {
    const X = layout(input), J = X.joints, nj = J.length, hasClips = X.clips.length > 0; let id = 1000000; const uid = () => ++id;
    const objs = { NodeAttribute: [], Geometry: [], Model: [], Pose: [], Material: [], Texture: [], Video: [], Deformer: [], AnimationStack: [], AnimationLayer: [], AnimationCurveNode: [], AnimationCurve: [] }, links = [];
    const oo = (a, b) => links.push(node("C", [S("OO"), L(a), L(b)])), op = (a, b, prop) => links.push(node("C", [S("OP"), L(a), L(b), S(prop)]));
    const poseNodes = [];
    // bones
    const jid = J.map(() => uid());
    J.forEach((j, i) => {
      const up = j.parent < 0 ? [0, 0, 0] : J[j.parent].pos, at = uid();
      objs.NodeAttribute.push(node("NodeAttribute", [L(at), cls(j.name, "NodeAttribute"), S("LimbNode")], [props(P("Size", "double", "", 1)), kv("TypeFlags", S("Skeleton"))]));
      objs.Model.push(node("Model", [L(jid[i]), cls(j.name, "Model"), S("LimbNode")], [kv("Version", I(232)), props(P("InheritType", "enum", "", 1), P("DefaultAttributeIndex", "int", "", 0), P("Lcl Translation", "Lcl Translation", "A", j.pos[0] - up[0], j.pos[1] - up[1], j.pos[2] - up[2]), P("Lcl Rotation", "Lcl Rotation", "A", 0, 0, 0), P("Lcl Scaling", "Lcl Scaling", "A", 1, 1, 1)), kv("Shading", C(84)), kv("Culling", S("CullingOff"))]));
      oo(jid[i], j.parent < 0 ? 0 : jid[j.parent]); oo(at, jid[i]); poseNodes.push([jid[i], trans16(...j.pos)]);
    });
    // pictures
    for (const v of X.videos) {
      v.id = uid(); objs.Video.push(node("Video", [L(v.id), cls(v.file.replace(/\.\w+$/, ""), "Video"), S("Clip")], [kv("Type", S("Clip")), props(P("Path", "KString", "", v.file)), kv("UseMipMap", I(0)), kv("Filename", S(v.file)), kv("RelativeFilename", S(v.file)), kv("Content", R(v.bytes))]));
    }
    for (const t of X.textures) {
      t.id = uid(); objs.Texture.push(node("Texture", [L(t.id), cls(t.name, "Texture"), S("")], [kv("Type", S("TextureVideoClip")), kv("Version", I(202)), kv("TextureName", cls(t.name, "Texture")), props(P("UVSet", "KString", "", "UVMap"), P("UseMaterial", "bool", "", 1)), kv("Media", cls(t.video.file.replace(/\.\w+$/, ""), "Video")), kv("FileName", S(t.video.file)), kv("RelativeFilename", S(t.video.file)), kv("ModelUVTranslation", D(0), D(0)), kv("ModelUVScaling", D(1), D(1)), kv("Texture_Alpha_Source", S("None")), kv("Cropping", I(0), I(0), I(0), I(0))]));
      oo(t.video.id, t.id);
    }
    // parts
    let doneTris = 0, points = 0, allTris = 0; for (const q of X.parts) allTris += q.nt;
    for (const q of X.parts) {
      const { pos, idx, uv, nv, nt } = q, corners = nt * 3, N = yield* pointNormals(pos, idx), gid = uid(), mid = uid(), tid = uid(); doneTris += nt; points += nv; if (onProgress) onProgress(0.3 * doneTris / allTris);
      const index = () => A("i", corners, idx ? (o, from, c) => { for (let i = 0; i < c; i++) o[i] = idx[from + i]; } : (o, from, c) => { for (let i = 0; i < c; i++) o[i] = from + i; });
      const polygons = A("i", corners, (o, from, c) => { for (let i = 0; i < c; i++) { const k = from + i, v = idx ? idx[k] : k; o[i] = k % 3 === 2 ? -v - 1 : v; } }); // the last corner of a face is stored as -(number) - 1
      const kids = [props(), kv("GeometryVersion", I(124)), kv("Vertices", A("d", nv * 3, (o, from, c) => { for (let i = 0; i < c; i++) o[i] = pos[from + i] * MM; })), kv("PolygonVertexIndex", polygons)];
      const layer = (type) => node("LayerElement", [], [kv("Type", S(type)), kv("TypedIndex", I(0))]), head = (ver, name, map, ref) => [kv("Version", I(ver)), kv("Name", S(name)), kv("MappingInformationType", S(map)), kv("ReferenceInformationType", S(ref))];
      kids.push(node("LayerElementNormal", [I(0)], [...head(101, "", "ByPolygonVertex", "IndexToDirect"), kv("Normals", A("d", nv * 3, (o, from, c) => { for (let i = 0; i < c; i++) o[i] = N[from + i]; })), kv("NormalsIndex", index())]));
      if (uv) kids.push(node("LayerElementUV", [I(0)], [...head(101, "UVMap", "ByPolygonVertex", "IndexToDirect"), kv("UV", A("d", nv * 2, (o, from, c) => { for (let i = 0; i < c; i++) o[i] = (from + i) & 1 ? 1 - uv[from + i] : uv[from + i]; })), kv("UVIndex", index())]));
      kids.push(node("LayerElementMaterial", [I(0)], [...head(101, "", "AllSame", "IndexToDirect"), kv("Materials", list("i", [0]))]));
      kids.push(node("Layer", [I(0)], [kv("Version", I(100)), layer("LayerElementNormal"), layer("LayerElementMaterial"), ...(uv ? [layer("LayerElementUV")] : [])]));
      objs.Geometry.push(node("Geometry", [L(gid), cls(q.name, "Geometry"), S("Mesh")], kids));
      objs.Model.push(node("Model", [L(mid), cls(q.name, "Model"), S("Mesh")], [kv("Version", I(232)), props(P("InheritType", "enum", "", 1), P("DefaultAttributeIndex", "int", "", 0), P("Lcl Translation", "Lcl Translation", "A", 0, 0, 0), P("Lcl Rotation", "Lcl Rotation", "A", 0, 0, 0), P("Lcl Scaling", "Lcl Scaling", "A", 1, 1, 1)), kv("Shading", C(84)), kv("Culling", S("CullingOff"))]));
      const m = q.mat, has = (r) => (m.tex.some((x) => x.role === r) ? 1 : 0), clear = 1 - m.opacity, spec = m.color.map((c) => 0.2 + (c - 0.2) * m.metal), gloss = 100 * (1 - m.rough) * (1 - m.rough);
      objs.Material.push(node("Material", [L(tid), cls(q.name, "Material"), S("")], [kv("Version", I(102)), kv("ShadingModel", S("phong")), kv("MultiLayer", I(0)), props(
        P("EmissiveColor", "Color", "A", ...m.emissive), P("EmissiveFactor", "Number", "A", 1), P("AmbientColor", "Color", "A", 0, 0, 0), P("DiffuseColor", "Color", "A", ...m.color), P("DiffuseFactor", "Number", "A", 1),
        P("TransparentColor", "Color", "A", ...(clear > 0 ? [1, 1, 1] : [0, 0, 0])), P("TransparencyFactor", "Number", "A", clear), P("Opacity", "double", "", m.opacity), P("BumpFactor", "double", "", m.normalScale),
        P("SpecularColor", "Color", "A", ...spec), P("SpecularFactor", "Number", "A", 1), P("Shininess", "double", "", gloss), P("ShininessExponent", "Number", "A", gloss), P("ReflectionColor", "Color", "A", ...m.color), P("ReflectionFactor", "Number", "A", m.metal),
        P("Maya|metallic", "Float", "A", m.metal), P("Maya|roughness", "Float", "A", m.rough), P("Maya|use_metallic_map", "Float", "A", has("metalness")), P("Maya|use_roughness_map", "Float", "A", has("roughness")), P("Maya|use_ao_map", "Float", "A", has("ao")))]));
      oo(mid, 0); oo(gid, mid); oo(tid, mid); for (const x of m.tex) for (const to of x.to) op(x.t.id, tid, to);
      poseNodes.push([mid, trans16(0, 0, 0)]);
      if (q.skin) {
        const sid = uid(), cl = clusters(q, nj); yield;
        objs.Deformer.push(node("Deformer", [L(sid), cls(q.name, "Deformer"), S("Skin")], [kv("Version", I(101)), kv("Link_DeformAcuracy", D(50)), kv("SkinningType", S("Linear"))])); oo(sid, gid); // (the misspelling is the format's own)
        J.forEach((j, i) => {
          const cid = uid(), c = cl[i], w = c.at.length ? [kv("Indexes", list("i", c.at)), kv("Weights", list("d", c.w))] : [];
          objs.Deformer.push(node("Deformer", [L(cid), cls(j.name, "SubDeformer"), S("Cluster")], [kv("Version", I(100)), kv("UserData", S(""), S("")), ...w, kv("Transform", list("d", trans16(-j.pos[0], -j.pos[1], -j.pos[2]))), kv("TransformLink", list("d", trans16(...j.pos)))]));
          oo(cid, sid); oo(jid[i], cid);
        });
      }
    }
    if (nj) objs.Pose.push(node("Pose", [L(uid()), cls("BindPose", "Pose"), S("BindPose")], [kv("Type", S("BindPose")), kv("Version", I(100)), kv("NbPoseNodes", I(poseNodes.length)), ...poseNodes.map(([n, mx]) => node("PoseNode", [], [kv("Node", L(n)), kv("Matrix", list("d", mx))]))]));
    // movements
    const rootJ = J.findIndex((j) => j.parent < 0), takes = [];
    for (const c of X.clips) {
      const stack = uid(), layer = uid(), stop = ktime(c.frames - 1, c.fps);
      objs.AnimationStack.push(node("AnimationStack", [L(stack), cls(c.name, "AnimStack"), S("")], [props(P("LocalStart", "KTime", "", 0), P("LocalStop", "KTime", "", stop), P("ReferenceStart", "KTime", "", 0), P("ReferenceStop", "KTime", "", stop))]));
      objs.AnimationLayer.push(node("AnimationLayer", [L(layer), cls("BaseLayer", "AnimLayer"), S("")], [])); oo(layer, stack);
      takes.push(node("Take", [S(c.name)], [kv("FileName", S(fileBase(c.name) + ".tak")), kv("LocalTime", L(0), L(stop)), kv("ReferenceTime", L(0), L(stop))]));
      const track = (j, tag, prop, val) => { // val: three numbers per frame
        const nid = uid(); objs.AnimationCurveNode.push(node("AnimationCurveNode", [L(nid), cls(tag, "AnimCurveNode"), S("")], [props(P("d|X", "Number", "A", val[0]), P("d|Y", "Number", "A", val[1]), P("d|Z", "Number", "A", val[2]))])); oo(nid, layer); op(nid, jid[j], prop);
        for (let a = 0; a < 3; a++) {
          const kid = uid(); objs.AnimationCurve.push(node("AnimationCurve", [L(kid), cls("", "AnimCurve"), S("")], [kv("Default", D(val[a])), kv("KeyVer", I(4008)), kv("KeyTime", A("l", c.frames, (o, from, n) => { for (let i = 0; i < n; i++) o[i] = BigInt(ktime(from + i, c.fps)); })), kv("KeyValueFloat", A("f", c.frames, (o, from, n) => { for (let i = 0; i < n; i++) o[i] = val[(from + i) * 3 + a]; })), kv("KeyAttrFlags", list("i", [4])), kv("KeyAttrDataFloat", list("f", [0, 0, 0, 0])), kv("KeyAttrRefCount", list("i", [c.frames]))])); // flag 4 = straight line between keys
          op(kid, nid, "d|" + "XYZ"[a]);
        }
      };
      track(rootJ, "T", "Lcl Translation", Float64Array.from(c.root, (v) => v * MM));
      for (let j = 0; j < nj; j++) { track(j, "R", "Lcl Rotation", eulerTrack(c.rot, c.frames, nj, j)); if ((j & 7) === 7) yield; }
    }
    // the table of contents
    const fps = hasClips ? X.clips[0].fps : 30, end = hasClips ? ktime(X.clips[0].frames - 1, fps) : KTIME;
    const V3 = (n, ...v) => P(n, "Vector3D", "", ...v), templates = {
      NodeAttribute: ["FbxSkeleton", P("Color", "ColorRGB", "", 0.8, 0.8, 0.8), P("Size", "double", "", 100), P("LimbLength", "double", "H", 1)],
      Geometry: ["FbxMesh", P("Color", "ColorRGB", "", 0.8, 0.8, 0.8), V3("BBoxMin", 0, 0, 0), V3("BBoxMax", 0, 0, 0), P("Primary Visibility", "bool", "", 1), P("Casts Shadows", "bool", "", 1), P("Receive Shadows", "bool", "", 1)],
      Model: ["FbxNode", P("QuaternionInterpolate", "enum", "", 0), V3("RotationOffset", 0, 0, 0), V3("RotationPivot", 0, 0, 0), V3("ScalingOffset", 0, 0, 0), V3("ScalingPivot", 0, 0, 0), P("RotationOrder", "enum", "", 0), V3("PreRotation", 0, 0, 0), V3("PostRotation", 0, 0, 0), P("RotationActive", "bool", "", 0), P("InheritType", "enum", "", 0), P("ScalingActive", "bool", "", 0), V3("GeometricTranslation", 0, 0, 0), V3("GeometricRotation", 0, 0, 0), V3("GeometricScaling", 1, 1, 1), P("LookAtProperty", "object", ""), P("UpVectorProperty", "object", ""), P("Show", "bool", "", 1), P("DefaultAttributeIndex", "int", "", -1), P("Lcl Translation", "Lcl Translation", "A", 0, 0, 0), P("Lcl Rotation", "Lcl Rotation", "A", 0, 0, 0), P("Lcl Scaling", "Lcl Scaling", "A", 1, 1, 1), P("Visibility", "Visibility", "A", 1), P("Visibility Inheritance", "Visibility Inheritance", "", 1)],
      Material: ["FbxSurfacePhong", P("ShadingModel", "KString", "", "Phong"), P("MultiLayer", "bool", "", 0), P("EmissiveColor", "Color", "A", 0, 0, 0), P("EmissiveFactor", "Number", "A", 1), P("AmbientColor", "Color", "A", 0.2, 0.2, 0.2), P("AmbientFactor", "Number", "A", 1), P("DiffuseColor", "Color", "A", 0.8, 0.8, 0.8), P("DiffuseFactor", "Number", "A", 1), V3("Bump", 0, 0, 0), V3("NormalMap", 0, 0, 0), P("BumpFactor", "double", "", 1), P("TransparentColor", "Color", "A", 0, 0, 0), P("TransparencyFactor", "Number", "A", 0), P("SpecularColor", "Color", "A", 0.2, 0.2, 0.2), P("SpecularFactor", "Number", "A", 1), P("ShininessExponent", "Number", "A", 20), P("ReflectionColor", "Color", "A", 0, 0, 0), P("ReflectionFactor", "Number", "A", 1)],
      Texture: ["FbxFileTexture", P("TextureTypeUse", "enum", "", 0), P("Texture alpha", "Number", "A", 1), P("CurrentMappingType", "enum", "", 0), P("WrapModeU", "enum", "", 0), P("WrapModeV", "enum", "", 0), P("UVSwap", "bool", "", 0), P("PremultiplyAlpha", "bool", "", 1), P("Translation", "Vector", "A", 0, 0, 0), P("Rotation", "Vector", "A", 0, 0, 0), P("Scaling", "Vector", "A", 1, 1, 1), P("CurrentTextureBlendMode", "enum", "", 1), P("UVSet", "KString", "", "default"), P("UseMaterial", "bool", "", 0), P("UseMipMap", "bool", "", 0)],
      Video: ["FbxVideo", P("Path", "KString", "", ""), P("ImageSequence", "bool", "", 0)],
      AnimationStack: ["FbxAnimStack", P("Description", "KString", "", ""), P("LocalStart", "KTime", "", 0), P("LocalStop", "KTime", "", 0), P("ReferenceStart", "KTime", "", 0), P("ReferenceStop", "KTime", "", 0)],
      AnimationLayer: ["FbxAnimLayer", P("Weight", "Number", "A", 100), P("Mute", "bool", "", 0), P("Solo", "bool", "", 0), P("Lock", "bool", "", 0), P("BlendMode", "enum", "", 0), P("RotationAccumulationMode", "enum", "", 0), P("ScaleAccumulationMode", "enum", "", 0), P("BlendModeBypass", "ULongLong", "", 0)],
      AnimationCurveNode: ["FbxAnimCurveNode", P("d", "Compound", "")],
    };
    const types = [node("ObjectType", [S("GlobalSettings")], [kv("Count", I(1))])]; let count = 1;
    for (const k of Object.keys(objs)) { const n = objs[k].length; if (!n) continue; count += n; const t = templates[k]; types.push(node("ObjectType", [S(k)], [kv("Count", I(n)), ...(t ? [node("PropertyTemplate", [S(t[0])], [props(...t.slice(1))])] : [])])); }
    const top = [
      node("FBXHeaderExtension", [], [kv("FBXHeaderVersion", I(1003)), kv("FBXVersion", I(VERSION)), kv("EncryptionType", I(0)), node("CreationTimeStamp", [], [["Version", 1000], ["Year", 1970], ["Month", 1], ["Day", 1], ["Hour", 10], ["Minute", 0], ["Second", 0], ["Millisecond", 0]].map(([k, v]) => kv(k, I(v)))), kv("Creator", S(CREATOR)),
        node("SceneInfo", [cls("GlobalInfo", "SceneInfo"), S("UserData")], [kv("Type", S("UserData")), kv("Version", I(100)), node("MetaData", [], [kv("Version", I(100)), kv("Title", S(X.name)), kv("Subject", S("")), kv("Author", S("")), kv("Keywords", S("")), kv("Revision", S("")), kv("Comment", S(""))]), props(P("Original", "Compound", ""), P("Original|ApplicationVendor", "KString", "", "Syok AI"), P("Original|ApplicationName", "KString", "", "Syok 3D Studio"), P("Original|ApplicationVersion", "KString", "", "1"))])]),
      kv("FileId", R(Uint8Array.from(FILE_ID))), kv("CreationTime", S(CTIME)), kv("Creator", S(CREATOR)),
      node("GlobalSettings", [], [kv("Version", I(1000)), props(P("UpAxis", "int", "", 1), P("UpAxisSign", "int", "", 1), P("FrontAxis", "int", "", 2), P("FrontAxisSign", "int", "", 1), P("CoordAxis", "int", "", 0), P("CoordAxisSign", "int", "", 1), P("OriginalUpAxis", "int", "", 1), P("OriginalUpAxisSign", "int", "", 1), P("UnitScaleFactor", "double", "", 1), P("OriginalUnitScaleFactor", "double", "", 1), P("AmbientColor", "ColorRGB", "", 0, 0, 0), P("DefaultCamera", "KString", "", "Producer Perspective"), P("TimeMode", "enum", "", TIME_MODE[fps] || 14), P("TimeSpanStart", "KTime", "", 0), P("TimeSpanStop", "KTime", "", end), P("CustomFrameRate", "double", "", TIME_MODE[fps] ? -1 : fps))]),
      node("Documents", [], [kv("Count", I(1)), node("Document", [L(uid()), S(X.name), S("Scene")], [props(P("SourceObject", "object", ""), P("ActiveAnimStackName", "KString", "", hasClips ? X.clips[0].name : "")), kv("RootNode", L(0))])]),
      node("References", []),
      node("Definitions", [], [kv("Version", I(100)), kv("Count", I(count)), ...types]),
      node("Objects", [], [].concat(...Object.values(objs))), node("Connections", [], links),
      node("Takes", [], [kv("Current", S(hasClips ? X.clips[0].name : "")), ...takes]),
    ];
    const bytes = yield* writeTree(top, onProgress && ((f) => onProgress(0.3 + 0.7 * f)));
    return { bytes, notes: X.notes, stats: { parts: X.parts.length, triangles: allTris, points, bones: nj, movements: X.clips.map((c) => ({ name: c.name, seconds: (c.frames - 1) / c.fps })), pictures: X.videos.map((v) => v.file) } };
  }

  // ---------------------------------------------------------------- running it: at once, or in short slices so that the page stays usable
  const drain = (g) => { let r; do r = g.next(); while (!r.done); return r.value; };
  async function inSlices(g, stop) { const pause = () => new Promise((r) => setTimeout(r, 0)); for (;;) { const t0 = Date.now(); let r; do r = g.next(); while (!r.done && Date.now() - t0 < 12); if (r.done) return r.value; await pause(); if (stop && stop()) return null; } }
  const buildFbx = (input) => drain(make(input)).bytes;
  const buildFbxAsync = (input, o) => inSlices(make(input, o && o.onProgress), o && o.stop);

  // ---------------------------------------------------------------- VERIFY: read the finished bytes back and compare them with the studio's data
  /** Reads every record: { version, top: [record], footer }. A record = { name, props, kids }; an array property is { type, n, at } and get(prop) turns it into numbers. */
  function readFbx(b) {
    const dv = new DataView(b.buffer, b.byteOffset, b.byteLength), bad = (m) => { throw new Error(m); };
    if (b.length < 200 || dec.decode(b.subarray(0, 20)) !== "Kaydara FBX Binary  " || b[20] !== 0 || b[21] !== 0x1a || b[22] !== 0) bad("the header is wrong"); const version = dv.getUint32(23, true); let o = 27;
    const rec = (limit) => {
      const end = dv.getUint32(o, true), np = dv.getUint32(o + 4, true), pl = dv.getUint32(o + 8, true), nl = b[o + 12]; if (end === 0) { if (np || pl || nl) bad("an end mark is damaged"); o += 13; return null; }
      if (end > limit || end < o + 13 + nl + pl) bad("a record ends outside its parent"); const name = dec.decode(b.subarray(o + 13, o + 13 + nl)), pv = []; o += 13 + nl; const pe = o + pl;
      for (let i = 0; i < np; i++) {
        const t = String.fromCharCode(b[o++]);
        if (t === "I") { pv.push(dv.getInt32(o, true)); o += 4; } else if (t === "L") { pv.push(Number(dv.getBigInt64(o, true))); o += 8; } else if (t === "D") { pv.push(dv.getFloat64(o, true)); o += 8; } else if (t === "C") pv.push(b[o++]);
        else if (t === "S" || t === "R") { const n = dv.getUint32(o, true), s = b.subarray(o + 4, o + 4 + n); pv.push(t === "S" ? dec.decode(s) : s); o += 4 + n; }
        else if (BYTES[t]) { const n = dv.getUint32(o, true); if (dv.getUint32(o + 4, true) !== 0 || dv.getUint32(o + 8, true) !== n * BYTES[t]) bad("a number list is damaged"); pv.push({ type: t, n, at: o + 12 }); o += 12 + n * BYTES[t]; }
        else bad("an unknown kind of value");
      }
      if (o !== pe) bad("the values of " + name + " have the wrong length"); const kids = [];
      if (o < end) for (;;) { const k = rec(end); if (!k) break; kids.push(k); }
      if (o !== end) bad(name + " has the wrong length"); return { name, props: pv, kids };
    };
    const top = []; for (;;) { const r = rec(b.length); if (!r) break; top.push(r); }
    const fEnd = o; return { version, top, footer: FOOT_ID.every((v, i) => b[fEnd + i] === v) && (b.length - 144) % 16 === 0 && dv.getUint32(b.length - 140, true) === version && FOOT_MAGIC.every((v, i) => b[b.length - 16 + i] === v), get: (p) => new TYPED[p.type](b.slice(p.at, p.at + p.n * BYTES[p.type]).buffer) };
  }
  function* check(bytes, input) {
    const checks = [], add = (ok, text) => { checks.push({ ok: !!ok, text }); return ok; }, done = () => ({ ok: checks.every((c) => c.ok), checks }); let F;
    try { F = readFbx(bytes); } catch (e) { add(false, "The file cannot be read back: " + e.message + "."); return done(); } yield;
    add(F.version === VERSION && F.footer, "The file can be read back from the first to the last byte (binary FBX 7.4, header, record lengths and ending are right).");
    const X = layout(input), sec = (n) => F.top.find((t) => t.name === n) || { kids: [], props: [] }, kid = (r, n) => r.kids.find((k) => k.name === n), of = (n) => sec("Objects").kids.filter((k) => k.name === n);
    const pval = (r, n) => { const q = kid(r, "Properties70"), e = q && q.kids.find((k) => k.props[0] === n); return e ? e.props.slice(4) : null; }, title = (r) => String(r.props[1]).split("\u0000")[0];
    const gs = sec("GlobalSettings"), g1 = (n) => (pval(gs, n) || [])[0]; add(g1("UpAxis") === 1 && g1("UpAxisSign") === 1 && g1("FrontAxis") === 2 && g1("CoordAxis") === 0 && g1("UnitScaleFactor") === 1, "It says Y is up and 1 unit is 1 centimetre.");
    const ids = new Set([0]); let twice = false; for (const k of sec("Objects").kids) { if (ids.has(k.props[0])) twice = true; ids.add(k.props[0]); }
    const links = sec("Connections").kids; add(!twice && links.every((c) => ids.has(c.props[1]) && ids.has(c.props[2])), "Every object has its own number and all " + fmt(links.length) + " links point at objects that exist.");
    const tally = {}; for (const k of sec("Objects").kids) tally[k.name] = (tally[k.name] || 0) + 1; add(sec("Definitions").kids.filter((k) => k.name === "ObjectType" && k.props[0] !== "GlobalSettings").every((k) => { const ok = kid(k, "Count").props[0] === tally[k.props[0]]; delete tally[k.props[0]]; return ok; }) && !Object.keys(tally).length, "The table of contents matches what is in the file.");
    const geo = of("Geometry"), model = of("Model"), mats = of("Material"), arr = (r, n) => { const k = kid(r, n); return k ? F.get(k.props[0]) : null; };
    const pairs = new Set(links.map((c) => c.props[1] + ">" + c.props[2])), linked = (from, to) => pairs.has(from + ">" + to);
    let tris = 0, want = 0, same = geo.length === X.parts.length && mats.length === X.parts.length, uvs = true, names = same; const meshes = model.filter((m) => m.props[2] === "Mesh"), lo = [Infinity, Infinity, Infinity], hi = [-Infinity, -Infinity, -Infinity];
    for (let g = 0; g < X.parts.length && same; g++) {
      const q = X.parts[g], G = geo[g], V = arr(G, "Vertices"), Q = arr(G, "PolygonVertexIndex"), nl = kid(G, "LayerElementNormal"), N = nl && arr(nl, "Normals"), M = meshes[g];
      if (!M || title(M) !== q.name || !linked(G.props[0], M.props[0]) || !linked(mats[g].props[0], M.props[0])) names = false; want += q.nt; tris += Q.length / 3; if (V.length !== q.nv * 3 || Q.length !== q.nt * 3 || !N || N.length !== V.length) { same = false; break; } yield;
      for (let i = 0; i < V.length; i++) { if (!(Math.abs(V[i] - q.pos[i] / 10) <= 1e-9 * Math.max(1, Math.abs(V[i])))) { same = false; break; } const a = i % 3; if (V[i] < lo[a]) lo[a] = V[i]; if (V[i] > hi[a]) hi[a] = V[i]; if ((i & 131071) === 131071) yield; }
      for (let i = 0; i < Q.length; i++) { const v = i % 3 === 2 ? -Q[i] - 1 : Q[i]; if (v !== (q.idx ? q.idx[i] : i)) { same = false; break; } if ((i & 131071) === 131071) yield; }
      for (let i = 0; i < N.length; i += 3) { if (Math.abs(Math.hypot(N[i], N[i + 1], N[i + 2]) - 1) > 1e-4) { same = false; break; } if ((i & 131071) < 3) yield; }
      const ul = kid(G, "LayerElementUV"); if (!!ul !== !!q.uv) uvs = false; else if (ul) { const U = arr(ul, "UV"); if (U.length !== q.uv.length) uvs = false; else for (let i = 0; i < U.length; i++) if (Math.abs(U[i] - (i & 1 ? 1 - q.uv[i] : q.uv[i])) > 1e-6) { uvs = false; break; } yield; }
    }
    add(same && tris === want, "Every point and triangle equals the studio's (" + fmt(tris) + " of " + fmt(want) + " triangles).");
    add(names, "Every part has its name, its surface and its material."); if (X.parts.some((p) => p.uv)) add(uvs, "The picture coordinates are right.");
    if (X.videos.length) { const v = of("Video"); add(v.length === X.videos.length && v.every((r, i) => { const c = kid(r, "Content").props[0], w = X.videos[i].bytes; if (c.length !== w.length) return false; for (let k = 0; k < w.length; k++) if (c[k] !== w[k]) return false; return true; }), "Pictures inside the file: " + v.length + " of " + X.videos.length + ", unchanged."); yield; }
    if (X.joints.length) {
      const bones = model.filter((m) => m.props[2] === "LimbNode"), at = bones.map((m) => pval(m, "Lcl Translation")); let ok = bones.length === X.joints.length;
      for (let i = 0; i < bones.length && ok; i++) { const w = [0, 0, 0]; let k = i, n = 0; while (k !== -1 && n++ < 2000) { for (let a = 0; a < 3; a++) w[a] += at[k][a]; const up = X.joints[k].parent; if (!linked(bones[k].props[0], up < 0 ? 0 : bones[up].props[0])) ok = false; k = up; } if (title(bones[i]) !== X.joints[i].name || !w.every((v, a) => Math.abs(v - X.joints[i].pos[a]) < 1e-6)) ok = false; }
      add(ok, "Bones: " + bones.length + " of " + X.joints.length + ", each in the right place and joined to the right parent."); yield;
      const df = of("Deformer"), skinned = X.parts.map((p, i) => [p, geo[i]]).filter((x) => x[0].skin); let wOk = true;
      for (const [q, G] of skinned) {
        const sk = df.find((d) => d.props[2] === "Skin" && G && linked(d.props[0], G.props[0])); if (!sk) { wOk = false; break; } const sum = new Float64Array(q.nv), pull = new Float64Array(q.nv), exp = new Float64Array(q.nv), cl = df.filter((d) => d.props[2] === "Cluster" && linked(d.props[0], sk.props[0])); if (cl.length !== bones.length) wOk = false;
        for (const c of cl) { const j = bones.findIndex((m) => linked(m.props[0], c.props[0])), ix = arr(c, "Indexes"), w = arr(c, "Weights"); if (j < 0) wOk = false; if (ix) for (let i = 0; i < ix.length; i++) { sum[ix[i]] += w[i]; pull[ix[i]] += w[i] * (j + 1); } }
        for (let v = 0; v < q.nv; v++) { let s = 0; for (let i = v * 4; i < v * 4 + 4; i++) { s += q.skin.weights[i]; exp[v] += q.skin.weights[i] * (q.skin.joints[i] + 1); } if (Math.abs(sum[v] - 1) > 1e-6 || (s > 0 && Math.abs(pull[v] - exp[v] / s) > 1e-6)) { wOk = false; break; } } yield;
      }
      if (skinned.length) add(wOk, "The bones pull on the surface with the studio's weights, and they add up to 1 at every point.");
    }
    if (X.clips.length) {
      const st = of("AnimationStack"), cv = of("AnimationCurve"), per = X.joints.length * 3 + 3; let ok = st.length === X.clips.length && cv.length === per * X.clips.length, jump = 0, worst = 0;
      for (let c = 0; c < X.clips.length && ok; c++) {
        const q = X.clips[c], stop = pval(st[c], "LocalStop")[0]; if (title(st[c]) !== q.name || Math.abs(stop / KTIME - (q.frames - 1) / q.fps) > 1e-6) ok = false;
        const tr = []; for (let k = 0; k < per; k++) { const r = cv[c * per + k], T = arr(r, "KeyTime"), v = arr(r, "KeyValueFloat"); if (T.length !== q.frames || v.length !== q.frames || Number(T[q.frames - 1]) !== stop) ok = false; tr.push(v); }
        for (let f = 0; f < q.frames && ok; f++) {
          for (let a = 0; a < 3; a++) if (Math.abs(tr[a][f] - q.root[f * 3 + a] / 10) > 1e-4 * Math.max(1, Math.abs(tr[a][f]))) ok = false;
          for (let j = 0; j < X.joints.length; j++) { // degrees back to a quaternion: Z·Y·X
            const e = [0, 1, 2].map((a) => tr[3 + j * 3 + a][f] / DEG / 2), [sx, sy, sz] = e.map(Math.sin), [cx, cy, cz] = e.map(Math.cos), o = (f * X.joints.length + j) * 4, r = q.rot, l = Math.hypot(r[o], r[o + 1], r[o + 2], r[o + 3]) || 1;
            const x = sx * cy * cz - cx * sy * sz, y = cx * sy * cz + sx * cy * sz, z = cx * cy * sz - sx * sy * cz, w = cx * cy * cz + sx * sy * sz, s = x * r[o] + y * r[o + 1] + z * r[o + 2] + w * r[o + 3] < 0 ? -1 : 1;
            const off = Math.hypot(x * s - r[o] / l, y * s - r[o + 1] / l, z * s - r[o + 2] / l, w * s - r[o + 3] / l); if (off > worst) worst = off; if (f) for (let a = 0; a < 3; a++) jump = Math.max(jump, Math.abs(tr[3 + j * 3 + a][f] - tr[3 + j * 3 + a][f - 1]));
          }
          if ((f & 31) === 31) yield;
        }
      }
      add(ok && worst < 1e-5, "Movements: " + st.length + " of " + X.clips.length + "; every bone turns as in the studio on every frame."); add(jump < 359, "No rotation jumps by a full turn between two frames.");
    }
    const r = done(); if (same) r.sizeCm = [0, 1, 2].map((a) => hi[a] - lo[a]); return r;
  }
  const verify = (bytes, input) => drain(check(bytes, input)), verifyAsync = (bytes, input, stop) => inSlices(check(bytes, input), stop);

  // ---------------------------------------------------------------- the dialog (browser only)
  if (typeof window !== "undefined" && window.SyokMesh3DExt) {
    const BASE = "color:#E5E1F5;font-family:system-ui,sans-serif;font-size:13px;line-height:1.4;";
    const el = (tag, style, text) => { const e = document.createElement(tag); e.style.cssText = BASE + (style || ""); if (text !== undefined) e.textContent = text; return e; };
    const btn = (label, primary) => { const b = el("button", "padding:5px 12px;border-radius:7px;border:1px solid #3a3358;cursor:pointer;" + (primary ? "background:linear-gradient(135deg,#7C3AED,#6366F1);border-color:transparent;color:#fff;" : "background:#14101F;"), label); b.type = "button"; return b; };
    const safeName = (s) => { const t = String(s || "model").replace(/\.(glb|gltf|obj|stl|ply|3mf|usdz|fbx)$/i, "").replace(/[^A-Za-z0-9._-]+/g, "_").replace(/^[._]+|[._]+$/g, ""); return t.slice(0, 60) || "model"; };
    const len = (cm) => (cm >= 100 ? (cm / 100).toFixed(2) + " m" : cm >= 1 ? cm.toFixed(1) + " cm" : (cm * 10).toFixed(2) + " mm");
    const canvasIo = {
      async read(url) { const im = new Image(); await new Promise((res, rej) => { im.onload = res; im.onerror = () => rej(new Error("the picture cannot be read")); im.src = url; }); const c = document.createElement("canvas"); c.width = im.naturalWidth; c.height = im.naturalHeight; const x = c.getContext("2d", { willReadFrequently: true }); x.drawImage(im, 0, 0); return { w: c.width, h: c.height, data: x.getImageData(0, 0, c.width, c.height).data }; },
      async write(w, h, data) { const c = document.createElement("canvas"); c.width = w; c.height = h; c.getContext("2d").putImageData(new ImageData(data, w, h), 0, 0); const b = await new Promise((res) => c.toBlob(res, "image/png")); if (!b) throw new Error("the picture cannot be written"); return new Uint8Array(await b.arrayBuffer()); },
    };

    function openDialog(api, ctx) {
      const a = ctx.needModel(); if (!a || document.getElementById("fbxDlg")) return;
      const model = a.S.hist.model, parts = model.parts, real = realParts(parts), name = safeName(a.S.name || (real.length === 1 ? real[0].name : "model"));
      const back = el("div", "position:fixed;inset:0;z-index:10000;background:rgba(7,5,14,.72);display:flex;align-items:center;justify-content:center;"); back.id = "fbxDlg";
      const box = el("div", "background:#07050E;border:1px solid #2b2446;border-radius:12px;padding:14px 16px;width:min(540px,94vw);max-height:92vh;overflow:auto;box-shadow:0 12px 40px rgba(0,0,0,.6);"); box.setAttribute("role", "dialog"); box.setAttribute("aria-label", "FBX export");
      box.append(el("div", "font-size:13.5px;font-weight:600;margin-bottom:4px;", "🎮 FBX (Unity, Unreal, Maya)"), el("div", "color:#a79fc7;margin-bottom:8px;", "Writes one .fbx file with the shapes, colours, pictures, bones and movements, in real size. Nothing in the scene changes."));
      const area = (id) => { const d = el("div", "margin:6px 0;white-space:pre-wrap;overflow-wrap:anywhere;"); d.id = id; return d; }, msg = area("fbxMsg"), stats = area("fbxStats"), ver = area("fbxVerify"); msg.setAttribute("aria-live", "polite");
      const opts = el("div", "display:flex;gap:16px;flex-wrap:wrap;margin:6px 0;"), tick = (id, label) => { const l = el("label", "display:flex;gap:6px;align-items:center;cursor:pointer;"), c = document.createElement("input"); c.type = "checkbox"; c.id = id; c.checked = true; l.append(c, el("span", "", label)); opts.appendChild(l); return c; };
      const oMove = tick("fbxMove", "Include movements"), oPics = tick("fbxPics", "Include pictures");
      const btns = el("div", "display:flex;gap:8px;justify-content:flex-end;margin-top:10px;"), dl = btn("Download .fbx", true), close = btn("Close"); dl.id = "fbxDownload"; close.id = "fbxClose"; dl.style.display = "none"; btns.append(close, dl);
      box.append(opts, msg, stats, ver, el("div", "color:#a79fc7;font-size:12px;margin-top:4px;", "Unity, Unreal and Maya themselves were not available for testing. The files were tested with three independent FBX readers (three.js, ufbx, assimp). FBX has no standard way to store shine, so check metal and roughness after importing."), btns); back.appendChild(box); document.body.appendChild(back);
      let run = 0, file = null, scene = null, sceneNote = "", pictures = null;
      const shut = () => { run++; file = null; document.removeEventListener("keydown", onKey, true); back.remove(); };
      const onKey = (e) => { if (e.key === "Escape") { e.stopPropagation(); shut(); } };
      document.addEventListener("keydown", onKey, true); close.addEventListener("click", shut); back.addEventListener("mousedown", (e) => { if (e.target === back) shut(); });
      const say = (t, bad) => { msg.style.color = bad ? "#fca5a5" : "#E5E1F5"; msg.textContent = t; };
      const why = problem(parts); if (why) { opts.style.display = "none"; say(why, true); return; }
      const has = (input, on) => { input.parentNode.style.display = on ? "" : "none"; }; has(oMove, false); has(oPics, parts.some((p) => p && (p.map || p.maps)));
      let asked = false; // the skeleton and the movements come a moment later (mesh3d-motion.js loads its data when it is needed)
      async function skeleton() { if (asked) return; asked = true; try { const M = window.SyokMesh3DMotion; scene = (M && M.sceneOf && (await M.sceneOf(model))) || null; } catch (e) { sceneNote = "⚠ The skeleton could not be read, so it was left out: " + e.message; } has(oMove, !!(scene && (scene.clips || []).length)); }
      async function go() {
        const me = ++run, stop = () => me !== run; file = null; dl.style.display = "none"; stats.textContent = ver.textContent = ""; say("Working…");
        try {
          await new Promise((r) => setTimeout(r, 20)); await skeleton(); if (stop()) return;
          if (oPics.checked && !pictures) { const p = await preparePictures(parts, canvasIo); if (stop()) return; pictures = p; }
          const input = { name, parts, scene, pictures, options: { movements: oMove.checked, pictures: oPics.checked } };
          const out = await buildFbxAsync(input, { stop, onProgress: (f) => { if (!stop()) say("Writing… " + Math.round(f * 100) + "%"); } }); if (!out || stop()) return;
          say("Checking the file…"); const v = await verifyAsync(out.bytes, input, stop); if (!v || stop()) return; const s = out.stats;
          const T = ["Parts: " + fmt(s.parts) + " · triangles: " + fmt(s.triangles) + " · bones: " + fmt(s.bones) + " · movements: " + s.movements.length + " · pictures: " + s.pictures.length, "File size: " + (out.bytes.length / 1048576).toFixed(2) + " MB"];
          if (v.sizeCm) T.push("Model size (wide × high × deep): " + v.sizeCm.map(len).join(" × ")); if (s.movements.length) T.push("Movements: " + s.movements.slice(0, 12).map((c) => c.name + " (" + c.seconds.toFixed(1) + " s)").join(", ") + (s.movements.length > 12 ? " and " + (s.movements.length - 12) + " more" : ""));
          if (sceneNote) T.push(sceneNote); T.push(...out.notes.slice(0, 12)); if (out.notes.length > 12) T.push("…and " + (out.notes.length - 12) + " more notes."); stats.textContent = T.join("\n");
          ver.textContent = "VERIFY (the finished file was read back):\n" + v.checks.map((c) => (c.ok ? "✓ " : "✗ ") + c.text).join("\n");
          if (v.ok) { file = out; dl.style.display = ""; say("Done. Press “Download .fbx” to save it."); } else say("The checks failed, so the download is not offered. The list below says which one.", true);
        } catch (e) { if (!stop()) say("Could not write the file: " + e.message, true); }
      }
      oMove.addEventListener("change", go); oPics.addEventListener("change", go); go();
      dl.addEventListener("click", () => {
        if (!file) return; const u = URL.createObjectURL(new Blob([file.bytes], { type: "application/octet-stream" })), l = document.createElement("a"); l.href = u; l.download = name + ".fbx"; document.body.appendChild(l); l.click(); l.remove(); setTimeout(() => URL.revokeObjectURL(u), 4000);
        say("Downloaded " + name + ".fbx (" + (file.bytes.length / 1048576).toFixed(2) + " MB)."); if (a.setNote) a.setNote("Downloaded " + name + ".fbx: " + file.stats.parts + " parts, " + fmt(file.stats.triangles) + " triangles.", "ok");
      });
    }
    window.SyokMesh3DExt.add({ id: "fbx-export", menu: "Export", label: "🎮 FBX (Unity, Unreal, Maya)…", run: openDialog });
  }

  const apiOut = { problem, buildFbx, buildFbxAsync, preparePictures, readFbx, verify, verifyAsync, eulerTrack, readDataPicture, LIMITS, KTIME };
  if (typeof module !== "undefined" && module.exports) module.exports = apiOut;
  root.SyokMesh3DFbx = Object.assign(root.SyokMesh3DFbx || {}, apiOut);
})(typeof window !== "undefined" ? window : globalThis);
