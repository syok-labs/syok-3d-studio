/*
 * Syok AI — 🧊 3D Studio: "🍎 USDZ (Apple AR Quick Look)…" under the Export menu.
 * Written for this studio, MIT licence. Clean-room: own code, no USD / zip library.
 *
 * Writes a .usdz file: an UNCOMPRESSED zip whose first file is a minimal USD ASCII stage (.usda) and whose other files are the part textures
 * (PNG / JPEG bytes copied byte for byte). Nothing in the scene changes (there is no op); the file is only downloaded when the user clicks.
 *
 *   problem(model)                  why the model cannot be exported (plain words) or null
 *   plan(model)                     → { parts[], triangles, points, boundsM, sizeM } without writing anything
 *   buildUsda(model, opts)          → { text, textures:[{path, bytes}], parts, triangles, notes, warnings, boundsM }
 *   buildUsdz(model, opts)          → { bytes, usda, textures, parts, triangles, boundsM, sizeM, notes, warnings }
 *   zipStore(files)                 uncompressed zip, every file's DATA starts on a 64-byte boundary (padding in the zip "extra" field)
 *   verify(bytes, model)            reads the finished file back with a small independent reader → { ok, checks:[{ok, text}] }
 *
 * Axes and units: the studio is Y-up and keeps millimetres in memory (its GLB export divides by 1000 and does not swap axes). USD stage:
 * upAxis = "Y", metersPerUnit = 1, and every point = studio point / 1000 (metres). X, Y, Z stay X, Y, Z; triangle winding is kept
 * (counter-clockwise from outside, which is also USD's default "rightHanded" orientation).
 * Per part: UsdGeomMesh (points, faceVertexCounts = all 3, faceVertexIndices, normals with "vertex" interpolation computed here as
 * area-weighted point normals, optional "st" texture coordinates, v flipped because USD's picture origin is bottom-left) and a UsdPreviewSurface material
 * (diffuseColor, opacity, metallic, roughness; a picture texture multiplies the part colour; bump, roughness + metal, glow and shade layers are
 * connected to normal, roughness / metallic, emissiveColor and occlusion, the data ones with sourceColorSpace "raw"). Float precision: points are written with 9 decimals (nanometres).
 */
(function (root) {
  "use strict";
  const Maps = root.SyokMesh3DMaps || (typeof require !== "undefined" ? (function () { try { return require("./mesh3d-maps.js"); } catch (e) { return null; } })() : null);
  const LAYER_NAMES = { normal: "bump", mr: "roughness + metal", emissive: "glow", ao: "shade" };
  const LIMITS = { MAX_TRIS: 1000000, MAX_PARTS: 4096, MAX_TEX_FILE: 48e6, MAX_TEX_TOTAL: 160e6 };
  const isNum = (v) => typeof v === "number" && Number.isFinite(v);
  const fmt = (n) => Math.round(n).toLocaleString("en-US");
  const clamp01 = (v) => (v < 0 ? 0 : v > 1 ? 1 : v);
  const PREVIEW = " (collision hull preview)";
  const realParts = (model) => ((model && model.parts) || []).filter((p) => !(p && typeof p.name === "string" && p.name.endsWith(PREVIEW)));
  const triCount = (p) => (p.idx ? p.idx.length : p.pos.length / 3) / 3;

  function problem(model) {
    const parts = realParts(model);
    if (!parts.length) return "There is nothing to export: the model has no parts.";
    if (parts.length > LIMITS.MAX_PARTS) return "The model has " + fmt(parts.length) + " parts; this tool handles up to " + fmt(LIMITS.MAX_PARTS) + ".";
    let tris = 0;
    for (const p of parts) {
      const nm = "“" + String(p && p.name).slice(0, 40) + "”";
      if (!p || !p.pos || !(p.pos.length >= 9) || p.pos.length % 3) return nm + " has no usable surface (its points are missing or incomplete).";
      const nv = p.pos.length / 3;
      for (let i = 0; i < p.pos.length; i++) if (!Number.isFinite(p.pos[i])) return nm + " has a point that is not a number, so it cannot be exported. Repair it first.";
      if (p.idx) { if (p.idx.length % 3) return nm + " has an incomplete triangle list."; for (let i = 0; i < p.idx.length; i++) if (!(p.idx[i] >= 0 && p.idx[i] < nv && Number.isInteger(p.idx[i]))) return nm + " has a triangle that uses a point that does not exist."; }
      else if (nv % 3) return nm + " has an incomplete triangle list.";
      if (p.color !== undefined && p.color !== null) { if (!Array.isArray(p.color) && !ArrayBuffer.isView(p.color)) return nm + " has a colour that cannot be read."; if (p.color.length < 3 || ![0, 1, 2].every((i) => isNum(p.color[i]))) return nm + " has a colour that is not a number."; }
      tris += triCount(p); if (tris > LIMITS.MAX_TRIS) return "The model has more than " + fmt(LIMITS.MAX_TRIS) + " triangles; this tool handles up to " + fmt(LIMITS.MAX_TRIS) + ". Reduce it first (Tools → Reduce triangles).";
    }
    if (tris === 0) return "There is nothing to export: the model has no triangles.";
    return null;
  }

  // ---------------------------------------------------------------- small helpers
  /** metres → text without exponent, 9 decimals, trailing zeros removed */
  function num(v) { if (Math.abs(v) < 5e-10) return "0"; let s = v.toFixed(9); if (s.indexOf(".") >= 0) s = s.replace(/0+$/, "").replace(/\.$/, ""); return s === "-0" ? "0" : s; }
  const n6 = (v) => { if (Math.abs(v) < 5e-7) return "0"; let s = v.toFixed(6).replace(/0+$/, "").replace(/\.$/, ""); return s === "-0" ? "0" : s; };
  const ident = (s) => { const t = String(s).normalize ? String(s).normalize("NFKD") : String(s); return t.replace(/[^A-Za-z0-9]+/g, "_").replace(/^_+|_+$/g, "").slice(0, 32) || "part"; };
  const q = (s) => '"' + String(s).replace(/[\u0000-\u001f\u007f]/g, " ").replace(/\\/g, "\\\\").replace(/"/g, '\\"') + '"';
  const b64bytes = (s) => { if (typeof Buffer !== "undefined") return new Uint8Array(Buffer.from(s, "base64")); const bin = atob(s), u = new Uint8Array(bin.length); for (let i = 0; i < bin.length; i++) u[i] = bin.charCodeAt(i); return u; };
  /** data: picture of this studio → { ext, bytes } or null. Only PNG / JPEG, only data URLs (never a web address), signature checked. */
  function readDataPicture(url) {
    if (typeof url !== "string") return null;
    const m = /^data:image\/(png|jpeg|jpg);base64,([A-Za-z0-9+/]*={0,2})$/.exec(url.length > 90e6 ? "" : url); if (!m) return null;
    let bytes; try { bytes = b64bytes(m[2]); } catch (e) { return null; }
    if (!bytes.length || bytes.length > LIMITS.MAX_TEX_FILE) return null;
    const png = bytes.length > 8 && bytes[0] === 0x89 && bytes[1] === 0x50 && bytes[2] === 0x4e && bytes[3] === 0x47 && bytes[4] === 0x0d && bytes[5] === 0x0a && bytes[6] === 0x1a && bytes[7] === 0x0a;
    const jpg = bytes.length > 3 && bytes[0] === 0xff && bytes[1] === 0xd8 && bytes[2] === 0xff;
    if (m[1] === "png" ? !png : !jpg) return null;
    return { ext: png ? "png" : "jpg", bytes };
  }

  // ---------------------------------------------------------------- the .usda stage
  function partData(p) {
    const nv = p.pos.length / 3, idx = p.idx || Uint32Array.from({ length: nv }, (_, i) => i), nt = idx.length / 3;
    const nrm = new Float64Array(nv * 3), pos = p.pos;
    for (let t = 0; t < nt; t++) {
      const a = idx[t * 3] * 3, b = idx[t * 3 + 1] * 3, c = idx[t * 3 + 2] * 3;
      const ux = pos[b] - pos[a], uy = pos[b + 1] - pos[a + 1], uz = pos[b + 2] - pos[a + 2], vx = pos[c] - pos[a], vy = pos[c + 1] - pos[a + 1], vz = pos[c + 2] - pos[a + 2];
      const nx = uy * vz - uz * vy, ny = uz * vx - ux * vz, nz = ux * vy - uy * vx; // length = 2 × area, so bigger faces count more
      for (const v of [a, b, c]) { nrm[v] += nx; nrm[v + 1] += ny; nrm[v + 2] += nz; }
    }
    for (let v = 0; v < nv; v++) { const l = Math.hypot(nrm[v * 3], nrm[v * 3 + 1], nrm[v * 3 + 2]); if (l > 1e-300) { nrm[v * 3] /= l; nrm[v * 3 + 1] /= l; nrm[v * 3 + 2] /= l; } else { nrm[v * 3] = 0; nrm[v * 3 + 1] = 1; nrm[v * 3 + 2] = 0; } }
    return { nv, idx, nt, nrm };
  }

  function buildUsda(model, opts) {
    opts = opts || {}; const why = problem(model); if (why) throw new Error(why);
    const parts = realParts(model), notes = [], warnings = [], textures = [], texByUrl = new Map(); let texTotal = 0, tris = 0, points = 0;
    const lo = [Infinity, Infinity, Infinity], hi = [-Infinity, -Infinity, -Infinity], meshes = [], mats = [], used = []; let k = 0;
    for (const p of parts) {
      if (triCount(p) === 0) { warnings.push("“" + p.name + "” has no triangles and was left out."); continue; }
      k++; const id = "Part_" + k + "_" + ident(p.name), D = partData(p); used.push(p);
      const col = p.color && p.color.length >= 3 ? [clamp01(p.color[0]), clamp01(p.color[1]), clamp01(p.color[2])] : (notes.push("“" + p.name + "” has no colour; grey was used."), [0.75, 0.75, 0.78]);
      const op = isNum(p.opacity) ? clamp01(p.opacity) : 1, me = isNum(p.metal) ? clamp01(p.metal) : 0.1, ro = isNum(p.rough) ? clamp01(p.rough) : 0.6;
      let tex = null; const lay = {};
      const pack = (url) => { let t = texByUrl.get(url); if (!t) { const pic = readDataPicture(url); if (pic && texTotal + pic.bytes.length <= LIMITS.MAX_TEX_TOTAL) { t = { path: "textures/tex_" + (textures.length + 1) + "." + pic.ext, bytes: pic.bytes }; textures.push(t); texByUrl.set(url, t); texTotal += pic.bytes.length; } } return t || null; };
      if (p.maps) {
        const uvOk = p.uv && p.uv.length === D.nv * 2 && Array.prototype.every.call(p.uv, Number.isFinite);
        for (const k of Object.keys(LAYER_NAMES)) if (p.maps[k]) { const t = uvOk ? pack(p.maps[k]) : null; if (t) lay[k] = t; else notes.push("The " + LAYER_NAMES[k] + " layer of “" + p.name + "” could not be stored (" + (uvOk ? "it is not a PNG / JPEG data picture that fits" : "the part has no usable texture coordinates") + "), so it was left out."); }
      }
      const layered = Object.keys(lay).length > 0;
      if (p.map) {
        const uvOk = p.uv && p.uv.length === D.nv * 2 && Array.prototype.every.call(p.uv, Number.isFinite);
        if (!uvOk) notes.push("“" + p.name + "” has a picture but no usable texture coordinates, so its flat colour was used.");
        else {
          const t = pack(p.map);
          if (t) tex = t; else notes.push("The picture of “" + p.name + "” is not a PNG / JPEG data picture that fits, so its flat colour was used.");
        }
      }
      const pts = new Array(D.nv); let mn = [Infinity, Infinity, Infinity], mx = [-Infinity, -Infinity, -Infinity];
      for (let v = 0; v < D.nv; v++) {
        const x = p.pos[v * 3] / 1000, y = p.pos[v * 3 + 1] / 1000, z = p.pos[v * 3 + 2] / 1000; // millimetres → metres, no axis swap (Y up in both)
        pts[v] = "(" + num(x) + ", " + num(y) + ", " + num(z) + ")";
        if (x < mn[0]) mn[0] = x; if (y < mn[1]) mn[1] = y; if (z < mn[2]) mn[2] = z; if (x > mx[0]) mx[0] = x; if (y > mx[1]) mx[1] = y; if (z > mx[2]) mx[2] = z;
      }
      for (let a = 0; a < 3; a++) { if (mn[a] < lo[a]) lo[a] = mn[a]; if (mx[a] > hi[a]) hi[a] = mx[a]; }
      const nrm = new Array(D.nv); for (let v = 0; v < D.nv; v++) nrm[v] = "(" + n6(D.nrm[v * 3]) + ", " + n6(D.nrm[v * 3 + 1]) + ", " + n6(D.nrm[v * 3 + 2]) + ")";
      let st = null; if (tex || layered) { st = new Array(D.nv); for (let v = 0; v < D.nv; v++) st[v] = "(" + n6(p.uv[v * 2]) + ", " + n6(1 - p.uv[v * 2 + 1]) + ")"; } // studio pictures have their origin at the top; USD's at the bottom
      const counts = new Array(D.nt).fill(3);
      let m = "    def Mesh " + q(id) + " (\n        prepend apiSchemas = [\"MaterialBindingAPI\"]\n        displayName = " + q(p.name) + "\n    )\n    {\n";
      m += "        float3[] extent = [(" + mn.map(num).join(", ") + "), (" + mx.map(num).join(", ") + ")]\n";
      m += "        int[] faceVertexCounts = [" + counts.join(", ") + "]\n        int[] faceVertexIndices = [" + Array.prototype.join.call(D.idx, ", ") + "]\n";
      m += "        point3f[] points = [" + pts.join(", ") + "]\n        normal3f[] normals = [" + nrm.join(", ") + "] (\n            interpolation = \"vertex\"\n        )\n";
      if (st) m += "        texCoord2f[] primvars:st = [" + st.join(", ") + "] (\n            interpolation = \"vertex\"\n        )\n";
      m += "        uniform token orientation = \"rightHanded\"\n        uniform bool doubleSided = false\n        uniform token subdivisionScheme = \"none\"\n        rel material:binding = </Root/Materials/Mat_" + k + ">\n    }\n";
      meshes.push(m);
      const mp = "/Root/Materials/Mat_" + k;
      let s = "        def Material \"Mat_" + k + "\"\n        {\n            token outputs:surface.connect = <" + mp + "/Surface.outputs:surface>\n            def Shader \"Surface\"\n            {\n                uniform token info:id = \"UsdPreviewSurface\"\n";
      s += "                color3f inputs:diffuseColor" + (tex ? ".connect = <" + mp + "/Picture.outputs:rgb>" : " = (" + col.map(n6).join(", ") + ")") + "\n";
      const num1 = (name, v, from) => "                float inputs:" + name + (from ? ".connect = <" + mp + "/" + from + ">" : " = " + n6(v)) + "\n";
      s += num1("opacity", op) + num1("metallic", me, lay.mr && "Finish.outputs:b") + num1("roughness", ro, lay.mr && "Finish.outputs:g");
      if (lay.normal) s += "                normal3f inputs:normal.connect = <" + mp + "/Bump.outputs:rgb>\n";
      if (lay.ao) s += num1("occlusion", 1, "Shade.outputs:r");
      const glow = Maps ? Maps.glowOf(p) : null; if (lay.emissive) s += "                color3f inputs:emissiveColor.connect = <" + mp + "/Glow.outputs:rgb>\n"; else if (glow && !(p.maps && p.maps.emissive)) s += "                color3f inputs:emissiveColor = (" + glow.map(n6).join(", ") + ")\n";
      s += "                int inputs:useSpecularWorkflow = 0\n                token outputs:surface\n            }\n";
      if (tex || layered) s += "            def Shader \"StReader\"\n            {\n                uniform token info:id = \"UsdPrimvarReader_float2\"\n                token inputs:varname = \"st\"\n                float2 outputs:result\n            }\n";
      if (tex) {
        s += "            def Shader \"Picture\"\n            {\n                uniform token info:id = \"UsdUVTexture\"\n                asset inputs:file = @" + tex.path + "@\n                float2 inputs:st.connect = <" + mp + "/StReader.outputs:result>\n                token inputs:sourceColorSpace = \"sRGB\"\n                token inputs:wrapS = \"repeat\"\n                token inputs:wrapT = \"repeat\"\n";
        s += "                float4 inputs:scale = (" + col.map(n6).join(", ") + ", 1)\n                float4 inputs:bias = (0, 0, 0, 0)\n                float3 outputs:rgb\n            }\n";
      }
      // data pictures are read as plain numbers (sourceColorSpace "raw"); the number used is picture × scale + bias
      const node = (name, t, space, scale, bias, outs) => "            def Shader \"" + name + "\"\n            {\n                uniform token info:id = \"UsdUVTexture\"\n                asset inputs:file = @" + t.path + "@\n                float2 inputs:st.connect = <" + mp + "/StReader.outputs:result>\n                token inputs:sourceColorSpace = \"" + space + "\"\n                token inputs:wrapS = \"repeat\"\n                token inputs:wrapT = \"repeat\"\n                float4 inputs:scale = (" + scale.map(n6).join(", ") + ")\n                float4 inputs:bias = (" + bias.map(n6).join(", ") + ")\n" + outs.map((o) => "                " + (o === "rgb" ? "float3" : "float") + " outputs:" + o + "\n").join("") + "            }\n";
      if (lay.mr) s += node("Finish", lay.mr, "raw", [1, ro, me, 1], [0, 0, 0, 0], ["g", "b"]);
      if (lay.normal) { const k = isNum(p.normalScale) ? p.normalScale : 1; s += node("Bump", lay.normal, "raw", [2 * k, 2 * k, 2, 1], [-k, -k, -1, 0], ["rgb"]); }
      if (lay.ao) { const k = isNum(p.aoStrength) ? clamp01(p.aoStrength) : 1; s += node("Shade", lay.ao, "raw", [k, k, k, 1], [1 - k, 1 - k, 1 - k, 0], ["r"]); }
      if (lay.emissive) { const g = glow || [0, 0, 0]; s += node("Glow", lay.emissive, "sRGB", [g[0], g[1], g[2], 1], [0, 0, 0, 0], ["rgb"]); }
      s += "        }\n"; mats.push(s);
      tris += D.nt; points += D.nv;
    }
    if (!meshes.length) throw new Error("There is nothing to export: the model has no triangles.");
    if (tris > LIMITS.MAX_TRIS) throw new Error("The model has too many triangles.");
    const title = String(opts.title || "model").slice(0, 80);
    const text = "#usda 1.0\n(\n    defaultPrim = \"Root\"\n    doc = " + q("Syok 3D Studio export: " + title) + "\n    metersPerUnit = 1\n    upAxis = \"Y\"\n)\n\ndef Xform \"Root\" (\n    kind = \"component\"\n)\n{\n" + meshes.join("") + "    def Scope \"Materials\"\n    {\n" + mats.join("") + "    }\n}\n";
    const sizeM = [hi[0] - lo[0], hi[1] - lo[1], hi[2] - lo[2]];
    return { text, textures, parts: used.length, triangles: tris, points, boundsM: { min: lo, max: hi }, sizeM, notes, warnings };
  }

  // ---------------------------------------------------------------- zip: store only, data of every file starts on a 64-byte boundary
  const CRC = (() => { const t = new Uint32Array(256); for (let n = 0; n < 256; n++) { let c = n; for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1; t[n] = c >>> 0; } return t; })();
  function crc32(u8) { let c = 0xffffffff; for (let i = 0; i < u8.length; i++) c = CRC[(c ^ u8[i]) & 255] ^ (c >>> 8); return (c ^ 0xffffffff) >>> 0; }
  function zipStore(files) {
    const enc = new TextEncoder(), out = []; let off = 0; const central = [];
    const w16 = (v) => [v & 255, (v >> 8) & 255], w32 = (v) => [v & 255, (v >>> 8) & 255, (v >>> 16) & 255, (v >>> 24) & 255];
    for (const f of files) {
      const name = enc.encode(f.name), crc = crc32(f.data), size = f.data.length;
      if (!/^[\x20-\x7e]+$/.test(f.name) || name.length > 255) throw new Error("A file name inside the package is not plain ASCII.");
      let pad = (64 - ((off + 30 + name.length) % 64)) % 64; if (pad > 0 && pad < 4) pad += 64; // an extra field needs at least a 4-byte header
      const extra = pad ? Uint8Array.from([0x86, 0x19, ...w16(pad - 4), ...new Array(pad - 4).fill(0)]) : new Uint8Array(0); // 0x1986 = the padding record USDZ tools use
      const head = Uint8Array.from([0x50, 0x4b, 3, 4, 10, 0, 0, 0, 0, 0, 0, 0, 0x21, 0, ...w32(crc), ...w32(size), ...w32(size), ...w16(name.length), ...w16(extra.length)]); // method 0 = stored, fixed date 1980-01-01 (same input → same bytes)
      out.push(head, name, extra, f.data);
      central.push(Uint8Array.from([0x50, 0x4b, 1, 2, 10, 0, 10, 0, 0, 0, 0, 0, 0, 0, 0x21, 0, ...w32(crc), ...w32(size), ...w32(size), ...w16(name.length), 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, ...w32(off)]), name);
      off += head.length + name.length + extra.length + size;
    }
    let cs = 0; for (const c of central) cs += c.length;
    if (off + cs > 0xfffffff0 || files.length > 65000) throw new Error("The package is too large for a plain zip.");
    const end = Uint8Array.from([0x50, 0x4b, 5, 6, 0, 0, 0, 0, ...w16(files.length), ...w16(files.length), ...w32(cs), ...w32(off), 0, 0]);
    const all = [...out, ...central, end]; let tot = 0; for (const a of all) tot += a.length; const buf = new Uint8Array(tot); let o = 0; for (const a of all) { buf.set(a, o); o += a.length; } return buf;
  }

  function buildUsdz(model, opts) {
    opts = opts || {}; const U = buildUsda(model, opts), en = new TextEncoder(), base = ident(opts.title || "model").toLowerCase();
    const files = [{ name: base + ".usda", data: en.encode(U.text) }]; for (const t of U.textures) files.push({ name: t.path, data: t.bytes });
    const bytes = zipStore(files);
    const notes = U.notes.slice(); notes.push("Not tested on Apple devices: Apple's Quick Look and Reality Converter were not available here. The file was checked only against the published USDZ / USD rules (uncompressed zip, 64-byte aligned files, first file is the .usda). If your iPhone or Mac does not open it, tell us what it says.");
    return { bytes, usdaName: files[0].name, usda: U.text, textures: U.textures, parts: U.parts, triangles: U.triangles, points: U.points, boundsM: U.boundsM, sizeM: U.sizeM, notes, warnings: U.warnings };
  }

  // ---------------------------------------------------------------- VERIFY: read the finished bytes back (own small reader), compare with the studio's model
  function readZip(b) {
    const dv = new DataView(b.buffer, b.byteOffset, b.byteLength), files = []; let e = -1;
    for (let i = b.length - 22; i >= Math.max(0, b.length - 70000); i--) if (dv.getUint32(i, true) === 0x06054b50) { e = i; break; }
    if (e < 0) throw new Error("no zip end record"); const cnt = dv.getUint16(e + 10, true); let p = dv.getUint32(e + 16, true);
    for (let i = 0; i < cnt; i++) {
      if (dv.getUint32(p, true) !== 0x02014b50) throw new Error("bad central header"); const method = dv.getUint16(p + 10, true), crc = dv.getUint32(p + 16, true), cs = dv.getUint32(p + 20, true), us = dv.getUint32(p + 24, true), nl = dv.getUint16(p + 28, true), el = dv.getUint16(p + 30, true), cl = dv.getUint16(p + 32, true), lo = dv.getUint32(p + 42, true);
      const name = new TextDecoder().decode(b.subarray(p + 46, p + 46 + nl)); if (dv.getUint32(lo, true) !== 0x04034b50) throw new Error("bad local header");
      const start = lo + 30 + dv.getUint16(lo + 26, true) + dv.getUint16(lo + 28, true); files.push({ name, method, crc, size: us, csize: cs, start, data: b.subarray(start, start + cs) }); p += 46 + nl + el + cl;
    }
    return files;
  }
  function verify(bytes, model) {
    const checks = [], add = (ok, text) => checks.push({ ok: !!ok, text }); let files = null, text = "";
    try { files = readZip(bytes); add(true, "The zip can be read back (" + files.length + " file" + (files.length === 1 ? "" : "s") + ")."); } catch (e) { add(false, "The zip cannot be read back: " + e.message); return { ok: false, checks }; }
    add(files.every((f) => f.method === 0 && f.csize === f.size), "Every file is stored uncompressed (USDZ rule).");
    add(files.every((f) => f.start % 64 === 0), "Every file's data starts on a 64-byte boundary (USDZ rule): offsets " + files.map((f) => f.start % 64).join(", ") + " (mod 64).");
    add(files.every((f) => crc32(f.data) === f.crc), "Every file's checksum matches.");
    add(files.length > 0 && /\.usda$/.test(files[0].name), "The first file is the main .usda stage" + (files[0] ? " (" + files[0].name + ")." : "."));
    if (!files.length || !/\.usda$/.test(files[0].name)) return { ok: false, checks };
    text = new TextDecoder().decode(files[0].data);
    add(/^#usda 1\.0\r?\n/.test(text), "The stage starts with the #usda 1.0 header.");
    let depth = 0, bad = false, inStr = false, inAsset = false; for (let i = 0; i < text.length; i++) { const c = text[i]; if (inStr) { if (c === "\\") i++; else if (c === '"') inStr = false; continue; } if (inAsset) { if (c === "@") inAsset = false; continue; } if (c === '"') inStr = true; else if (c === "@") inAsset = true; else if (c === "{" || c === "(" || c === "[") depth++; else if (c === "}" || c === ")" || c === "]") { depth--; if (depth < 0) { bad = true; break; } } }
    add(!bad && depth === 0 && !inStr && !inAsset, "Brackets, braces and quotes are balanced.");
    const dp = /defaultPrim = "([^"]+)"/.exec(text); add(dp && new RegExp('def \\w+ "' + dp[1] + '"').test(text), "The stage sets defaultPrim" + (dp ? " (" + dp[1] + ")" : "") + " and that prim exists.");
    add(/upAxis = "Y"/.test(text) && /metersPerUnit = 1\n/.test(text), 'The stage sets upAxis = "Y" and metersPerUnit = 1.');
    const arr = (re) => { const out = []; let m; while ((m = re.exec(text))) out.push(m[1]); return out; };
    const counts = arr(/int\[\] faceVertexCounts = \[([^\]]*)\]/g), inds = arr(/int\[\] faceVertexIndices = \[([^\]]*)\]/g), pts = arr(/point3f\[\] points = \[([^\]]*)\]/g);
    let tri = 0, ok3 = counts.length === inds.length && inds.length === pts.length && counts.length > 0, idxOk = true; const lo = [Infinity, Infinity, Infinity], hi = [-Infinity, -Infinity, -Infinity];
    for (let m = 0; m < counts.length && ok3; m++) {
      const c = counts[m] ? counts[m].split(",") : [], ix = inds[m] ? inds[m].split(",").map(Number) : [], P = [...pts[m].matchAll(/\(([^)]*)\)/g)].map((r) => r[1].split(",").map(Number));
      if (!c.every((x) => x.trim() === "3") || ix.length !== c.length * 3) ok3 = false; tri += c.length; if (!ix.every((v) => Number.isInteger(v) && v >= 0 && v < P.length)) idxOk = false;
      for (const v of P) for (let a = 0; a < 3; a++) { if (v[a] < lo[a]) lo[a] = v[a]; if (v[a] > hi[a]) hi[a] = v[a]; }
    }
    add(ok3 && idxOk, "Every face is a triangle and every index points at an existing point.");
    let want = 0, wl = [Infinity, Infinity, Infinity], wh = [-Infinity, -Infinity, -Infinity];
    for (const p of realParts(model)) { if (triCount(p) === 0) continue; want += triCount(p); for (let i = 0; i < p.pos.length; i += 3) for (let a = 0; a < 3; a++) { const v = p.pos[i + a] / 1000; if (v < wl[a]) wl[a] = v; if (v > wh[a]) wh[a] = v; } }
    add(tri === want, "Triangle count in the file (" + fmt(tri) + ") equals the studio's (" + fmt(want) + ").");
    const tol = 1e-8; add([0, 1, 2].every((a) => Math.abs(lo[a] - wl[a]) <= tol && Math.abs(hi[a] - wh[a]) <= tol), "Bounds in the file equal the studio's (metres, x / y / z in the same order).");
    return { ok: checks.every((c) => c.ok), checks };
  }

  function plan(model) {
    const why = problem(model); if (why) throw new Error(why); let tris = 0, pts = 0; const lo = [Infinity, Infinity, Infinity], hi = [-Infinity, -Infinity, -Infinity], parts = realParts(model).filter((p) => triCount(p) > 0);
    for (const p of parts) { tris += triCount(p); pts += p.pos.length / 3; for (let i = 0; i < p.pos.length; i += 3) for (let a = 0; a < 3; a++) { const v = p.pos[i + a] / 1000; if (v < lo[a]) lo[a] = v; if (v > hi[a]) hi[a] = v; } }
    return { parts: parts.length, triangles: tris, points: pts, boundsM: { min: lo, max: hi }, sizeM: [hi[0] - lo[0], hi[1] - lo[1], hi[2] - lo[2]] };
  }

  // ---------------------------------------------------------------- the dialog (browser only)
  if (typeof window !== "undefined" && window.SyokMesh3DExt) {
    const BASE = "color:#E5E1F5;font-family:system-ui,sans-serif;font-size:13px;line-height:1.4;";
    const el = (tag, style, text) => { const e = document.createElement(tag); e.style.cssText = BASE + (style || ""); if (text !== undefined) e.textContent = text; return e; };
    const btn = (label, primary) => { const b = el("button", "padding:5px 12px;border-radius:7px;border:1px solid #3a3358;cursor:pointer;" + (primary ? "background:linear-gradient(135deg,#7C3AED,#6366F1);border-color:transparent;color:#fff;" : "background:#14101F;"), label); b.type = "button"; return b; };
    const safeName = (s) => { const t = String(s || "model").replace(/\.(glb|gltf|obj|stl|ply|3mf|usdz)$/i, "").replace(/[^A-Za-z0-9._-]+/g, "_").replace(/^[._]+|[._]+$/g, ""); return t.slice(0, 60) || "model"; };
    const m3 = (v) => (v >= 10 ? v.toFixed(2) : v >= 0.1 ? v.toFixed(3) : v.toFixed(4));

    function openDialog(api, ctx) {
      const a = ctx.needModel(); if (!a) return;
      if (document.getElementById("usdzDlg")) return;
      const model = a.S.hist.model, name = safeName(a.S.name || (realParts(model).length === 1 ? realParts(model)[0].name : "model"));
      const back = el("div", "position:fixed;inset:0;z-index:10000;background:rgba(7,5,14,.72);display:flex;align-items:center;justify-content:center;"); back.id = "usdzDlg";
      const box = el("div", "background:#07050E;border:1px solid #2b2446;border-radius:12px;padding:14px 16px;width:min(540px,94vw);max-height:92vh;overflow:auto;box-shadow:0 12px 40px rgba(0,0,0,.6);"); box.setAttribute("role", "dialog"); box.setAttribute("aria-label", "USDZ export");
      box.appendChild(el("div", "font-size:15px;font-weight:600;margin-bottom:4px;", "🍎 USDZ (Apple AR Quick Look)"));
      box.appendChild(el("div", "color:#a79fc7;margin-bottom:8px;", "Writes a .usdz file you can open in Apple's AR Quick Look (iPhone, iPad, Mac). Sizes are written in metres (the studio keeps millimetres, so 1000 mm becomes 1 m). Nothing in the scene changes; the file is only downloaded when you press the button."));
      const msg = el("div", "margin:6px 0;min-height:18px;white-space:pre-wrap;"); msg.id = "usdzMsg"; const stats = el("div", "margin:6px 0;white-space:pre-wrap;"); stats.id = "usdzStats"; const ver = el("div", "margin:6px 0;white-space:pre-wrap;"); ver.id = "usdzVerify";
      box.append(msg, stats, ver);
      box.appendChild(el("div", "color:#a79fc7;font-size:12px;margin-top:4px;", "Honest note: Apple's Quick Look and Reality Converter were not available to test this. The file was checked only against the published USDZ / USD rules, and the VERIFY list above is run on every file before it can be downloaded. Pictures are copied unchanged (PNG / JPEG). FBX is not offered because it is a closed format."));
      const btns = el("div", "display:flex;gap:8px;justify-content:flex-end;margin-top:10px;"), dl = btn("Download .usdz", true), close = btn("Close"); dl.id = "usdzDownload"; close.id = "usdzClose"; dl.style.display = "none"; btns.append(close, dl); box.appendChild(btns);
      back.appendChild(box); document.body.appendChild(back);
      let closed = false, file = null;
      const shut = () => { closed = true; document.removeEventListener("keydown", onKey, true); back.remove(); };
      const onKey = (e) => { if (e.key === "Escape") { e.stopPropagation(); shut(); } };
      document.addEventListener("keydown", onKey, true); close.addEventListener("click", shut); back.addEventListener("mousedown", (e) => { if (e.target === back) shut(); });
      const err = (t) => { msg.style.color = "#fca5a5"; msg.textContent = t; };
      const why = problem(model); if (why) { err(why); return; }
      msg.textContent = "Working…";
      setTimeout(() => {
        if (closed) return;
        try {
          const out = buildUsdz(model, { title: name }), v = verify(out.bytes, model); file = out;
          const L = ["Parts: " + fmt(out.parts) + " · triangles: " + fmt(out.triangles) + " · points: " + fmt(out.points) + " · pictures: " + out.textures.length, "File size: " + fmt(out.bytes.length) + " bytes (" + (out.bytes.length / 1048576).toFixed(2) + " MB)", "Model size in metres (x × y × z, y is up): " + m3(out.sizeM[0]) + " × " + m3(out.sizeM[1]) + " × " + m3(out.sizeM[2])];
          for (const w of out.warnings) L.push("⚠ " + w); for (const n of out.notes) L.push(n);
          stats.textContent = L.join("\n");
          ver.textContent = "VERIFY (the finished file was read back):\n" + v.checks.map((c) => (c.ok ? "✓ " : "✗ ") + c.text).join("\n");
          if (v.ok) { dl.style.display = ""; msg.style.color = "#E5E1F5"; msg.textContent = "Done. Nothing has been downloaded yet. Check the numbers, then press “Download .usdz”."; } else { file = null; err("The checks failed, so the download is not offered. The list above says which one."); }
        } catch (e) { file = null; err("Could not write the file: " + e.message); }
      }, 20);
      dl.addEventListener("click", () => {
        if (!file) return; const blob = new Blob([file.bytes], { type: "model/vnd.usdz+zip" }), u = URL.createObjectURL(blob), l = document.createElement("a"); l.href = u; l.download = name + ".usdz"; document.body.appendChild(l); l.click(); l.remove(); setTimeout(() => URL.revokeObjectURL(u), 4000);
        msg.style.color = "#E5E1F5"; msg.textContent = "Downloaded " + name + ".usdz (" + fmt(file.bytes.length) + " bytes)."; if (a.setNote) a.setNote("Downloaded " + name + ".usdz: " + file.parts + " parts, " + fmt(file.triangles) + " triangles.", "ok");
      });
    }
    window.SyokMesh3DExt.add({ id: "usdz-export", menu: "Export", label: "🍎 USDZ (Apple AR Quick Look)…", run: openDialog });
  }

  const apiOut = { problem, plan, buildUsda, buildUsdz, zipStore, crc32, verify, readDataPicture, LIMITS };
  if (typeof module !== "undefined" && module.exports) module.exports = apiOut;
  root.SyokMesh3DUsdz = Object.assign(root.SyokMesh3DUsdz || {}, apiOut);
})(typeof window !== "undefined" ? window : globalThis);
