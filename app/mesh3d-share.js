/*
 * Syok AI — 🧊 3D Studio: share a model to the community gallery, and "My shared models".
 *
 * What it does:
 *  - remembers which engine made each project (some engines do not allow their models to be shared);
 *  - clean(glb): rewrites a GLB so that nothing private leaves (names, notes, camera and picture metadata, unused data);
 *  - the share window: the cleaned, frozen copy goes to the person's OWN storage, and only a small card goes to Syok;
 *  - My shared models: state of each one, and Remove.
 * Nothing is uploaded until the Share button is pressed. Server text is only ever shown with textContent.
 * The pure part at the top runs in Node too (tests).
 */
(function (root) {
  "use strict";
  // The same values as the server's (it checks all of them again).
  const ENGINES = ["syok", "trellis", "hunyuan", "gnm", "modeled", "own-file", "tripo-paid", "tripo-free", "meshy-paid", "meshy-free", "unknown"];
  const SHAREABLE = ["syok", "trellis", "gnm", "modeled", "own-file", "tripo-paid", "meshy-paid"];
  const CATEGORIES = ["animals", "vehicles", "people", "toys", "home", "game"];
  const MAX_FILE = 30 * 1024 * 1024, MAX_TRIS = 1000000, CONSENT_VERSION = 1, FOLDER = "3D Studio shared", API = "/v1/community3d";

  // ================================================================== where a model comes from
  const PLANS = ["tripo", "meshy"]; // made with one of these, but we cannot know on which plan: the person is asked
  const rank = (i) => (i.engine === "unknown" ? 2 : SHAREABLE.includes(i.engine) ? 1 : 3);
  /** Two sources in one model: the strictest one counts. (A generator says more than "I built it".) */
  function combine(a, b) {
    if (rank(a) !== rank(b)) return rank(a) > rank(b) ? a : b;
    const plain = (i) => i.engine === "modeled" || i.engine === "own-file";
    if (a.engine === "unknown" && !a.ask) return b.ask ? b : a;
    return plain(a) && !plain(b) ? b : a;
  }
  const is = (engine, ask) => ({ engine, ask: ask || "" });
  function fromWords(text) {
    const s = String(text || "");
    if (/meshy/i.test(s)) return is("unknown", "meshy");
    if (/tripo/i.test(s)) return is("unknown", "tripo");
    if (/hunyuan|tencent/i.test(s)) return is("hunyuan");
    return null;
  }
  /** What the Studio's own file names say. `hasFile` false = a project started inside the Studio. */
  function detect(x) {
    const name = String(x.fileName || "");
    if (x.shared) return is("unknown"); // a teammate's model: only they know
    if (/^syok-3d\.glb$/i.test(name)) return is("syok");
    if (/^ai-from-photos\.glb$/i.test(name)) return is("trellis");
    if (/^(tencent-hunyuan\.\w+|hunyuan3d-multiview\.glb)$/i.test(name)) return is("hunyuan");
    if (/^from-(photos|sheet)\.stl$/i.test(name)) return is("modeled");
    if (/^astra-build\.glb$/i.test(name)) return is("unknown", "tripo");
    if (!x.hasFile) return /^project\.glb$/i.test(name) ? is("modeled") : is("unknown");
    return fromWords(name) || is("own-file");
  }

  // ---------------------------------------------------------------- reading and writing a GLB
  const u32 = (b, o) => (b[o] | (b[o + 1] << 8) | (b[o + 2] << 16) | (b[o + 3] << 24)) >>> 0;
  const bytesOf = (x) => (x instanceof Uint8Array ? x : ArrayBuffer.isView(x) ? new Uint8Array(x.buffer, x.byteOffset, x.byteLength) : new Uint8Array(x));
  const bad = (why) => new Error("This model could not be prepared: " + why);
  function parseGlb(input) {
    const b = bytesOf(input);
    if (b.length < 20 || u32(b, 0) !== 0x46546c67 || u32(b, 4) !== 2) throw bad("it is not a GLB file.");
    let json = null, bin = new Uint8Array(0);
    for (let o = 12; o + 8 <= b.length;) {
      const n = u32(b, o), type = u32(b, o + 4); if (o + 8 + n > b.length) throw bad("the file is cut off.");
      if (type === 0x4e4f534a && !json) json = JSON.parse(new TextDecoder().decode(b.subarray(o + 8, o + 8 + n)));
      else if (type === 0x004e4942 && !bin.length) bin = b.subarray(o + 8, o + 8 + n);
      o += 8 + n;
    }
    if (!json) throw bad("it has no description part.");
    return { json, bin };
  }
  function buildGlb(json, bin) {
    let text = new TextEncoder().encode(JSON.stringify(json)); const jl = (text.length + 3) & ~3, bl = (bin.length + 3) & ~3;
    const out = new Uint8Array(12 + 8 + jl + (bin.length ? 8 + bl : 0)), dv = new DataView(out.buffer);
    dv.setUint32(0, 0x46546c67, true); dv.setUint32(4, 2, true); dv.setUint32(8, out.length, true); dv.setUint32(12, jl, true); dv.setUint32(16, 0x4e4f534a, true);
    out.fill(32, 20, 20 + jl); out.set(text, 20);
    if (bin.length) { dv.setUint32(20 + jl, bl, true); dv.setUint32(24 + jl, 0x004e4942, true); out.set(bin, 28 + jl); }
    return out;
  }
  const originOf = (o) => (o && typeof o.id === "string" && /^[a-z0-9]{20,40}$/.test(o.id) ? { id: o.id, name: String(o.name || "").slice(0, 80), maker: String((o.maker && o.maker.name) || o.maker || "").slice(0, 40) } : null);
  /** The shared works inside a project: [{ id, name, maker }], each once (mesh3d-community.js adds them). */
  const usesOf = (v) => { const out = new Map(); for (const x of Array.isArray(v) ? v.slice(0, 200) : []) { const f = originOf(x); if (f && !out.has(f.id)) out.set(f.id, f); } return [...out.values()]; };
  const withUses = (o, v) => { const u = usesOf(v); if (u.length) o.uses = u; return o; };
  const clean1 = (x) => (x && ENGINES.includes(x.engine) ? withUses({ engine: x.engine, ask: PLANS.includes(x.ask) ? x.ask : "", origin: originOf(x.origin) }, x.uses) : null);
  /** A saved project carries its source inside the file too, so the cloud copy (a file and nothing else) keeps it. clean() removes it again. */
  function stamp(glb, info) {
    try {
      const x = clean1(info); if (!x) return glb;
      const { json, bin } = parseGlb(glb); json.asset = Object.assign({ version: "2.0" }, json.asset); json.asset.extras = Object.assign({}, json.asset.extras, { syok3d: x });
      return buildGlb(json, bin).buffer;
    } catch { return glb; } // (saving the model matters more than the note about it)
  }
  /** A file that leaves the Studio names the makers of the shared works inside it (CC BY asks for that); opened here again, it still knows them. */
  function creditGlb(glb, uses) {
    const u = usesOf(uses); if (!u.length) return glb;
    try { const { json, bin } = parseGlb(glb); json.asset = Object.assign({ version: "2.0" }, json.asset); json.asset.copyright = "Contains " + u.map((x) => "\"" + (x.name || "a shared model") + "\" by " + (x.maker || "a maker")).join(", ") + ". CC BY 4.0, https://creativecommons.org/licenses/by/4.0/"; json.asset.extras = Object.assign({}, json.asset.extras, { syok3dUses: u }); return buildGlb(json, bin).buffer; } catch { return glb; }
  }
  const usesIn = (glb) => { try { const e = (parseGlb(glb).json.asset || {}).extras || {}; return usesOf([...((e.syok3d || {}).uses || []), ...(e.syok3dUses || [])]); } catch { return []; } };
  /** The note in a GLB's description part, or what its "generator" line says. Null when the file says nothing. */
  function readStamp(glb) {
    try { const a = parseGlb(glb).json.asset || {}; return clean1(a.extras && a.extras.syok3d) || fromWords(a.generator); } catch { return null; }
  }

  // ================================================================== clean(glb)
  // Everything is COPIED from a list of known fields; anything not on the list does not leave. Only data that the model
  // really uses is copied, packed again number list by number list. The server checks the result again (and refuses
  // anything unused, unknown or written in words), so this produces exactly what it accepts.
  const num = (v) => typeof v === "number" || typeof v === "boolean";
  /** Inside a known material or texture extension: numbers, true/false and lists or groups of them. No text, no names, no notes. */
  function numbersOnly(v) {
    if (num(v)) return v;
    if (Array.isArray(v)) return v.map(numbersOnly).filter((x) => x !== undefined);
    if (v && typeof v === "object") { const o = {}; for (const [k, x] of Object.entries(v)) { if (k === "name" || k === "extras") continue; const y = numbersOnly(x); if (y !== undefined) o[k] = y; } return o; }
    return undefined;
  }
  const MATERIAL_EXT = /^KHR_materials_(anisotropy|clearcoat|dispersion|emissive_strength|ior|iridescence|sheen|specular|transmission|unlit|volume)$/;
  const KNOWN_REQUIRED = new Set(["KHR_texture_transform", "KHR_mesh_quantization", "EXT_texture_webp"]);
  const WORD = (v, list) => (list.includes(v) ? v : undefined);
  const pick = (o, keys) => { const r = {}; for (const k of keys) { const v = o[k]; if (num(v) || (Array.isArray(v) && v.every(num))) r[k] = v; } return r; };
  const set = (o, k, v) => { if (v !== undefined) o[k] = v; return o; };
  const ATTRIBUTE = /^(POSITION|NORMAL|TANGENT|(TEXCOORD|COLOR|JOINTS|WEIGHTS)_\d)$/;
  const SIZE = { 5120: 1, 5121: 1, 5122: 2, 5123: 2, 5125: 4, 5126: 4 }, WIDTH = { SCALAR: 1, VEC2: 2, VEC3: 3, VEC4: 4, MAT2: 4, MAT3: 9, MAT4: 16 };

  function dataUri(uri) {
    const m = /^data:[^,]*?(;base64)?,(.*)$/s.exec(uri || ""); if (!m || !m[1]) throw bad("it points to a file outside itself.");
    const s = atob(m[2]); const u = new Uint8Array(s.length); for (let i = 0; i < s.length; i++) u[i] = s.charCodeAt(i); return u;
  }
  /** Reading a GLB's lists and data blocks, with every place checked. */
  function reader(J, bin) {
    const list = (k) => (Array.isArray(J[k]) ? J[k] : []);
    const buffers = list("buffers").map((b, i) => (b.uri !== undefined ? dataUri(b.uri) : i === 0 ? bin : null));
    const at = (arr, i, what) => { const x = arr[i]; if (!x) throw bad("a " + what + " is missing."); return x; };
    const viewBytes = (i) => {
      const v = at(list("bufferViews"), i, "data block"); if (v.extensions && v.extensions.EXT_meshopt_compression) throw bad("it is compressed. Share the normal model.");
      const src = buffers[v.buffer], from = v.byteOffset || 0; if (!src || from + v.byteLength > src.length) throw bad("its data is cut off.");
      return src.subarray(from, from + v.byteLength);
    };
    const imageBytes = (im) => (im.uri !== undefined ? dataUri(im.uri) : viewBytes(im.bufferView));
    return { list, at, viewBytes, imageBytes };
  }
  const collect = () => { const chunks = []; let length = 0; return { add(bytes) { const pad = (4 - (length % 4)) % 4; if (pad) { chunks.push(new Uint8Array(pad)); length += pad; } const from = length; chunks.push(bytes); length += bytes.length; return from; }, all() { const out = new Uint8Array(length); let o = 0; for (const c of chunks) { out.set(c, o); o += c.length; } return out; } }; };

  function clean(glb) {
    const { json: J, bin } = parseGlb(glb);
    for (const e of J.extensionsRequired || []) if (!KNOWN_REQUIRED.has(e) && !MATERIAL_EXT.test(e)) throw bad("it uses a file feature that cannot be cleaned (" + String(e).replace(/[^\w]/g, "").slice(0, 40) + "). Export it from the Studio again without compression.");
    const { list, at, viewBytes, imageBytes } = reader(J, bin);
    // Each "keeper" copies an item once, the first time something uses it, and answers its new number.
    const data = collect(), views = [];
    const addView = (bytes, extra) => { views.push(Object.assign({ buffer: 0, byteOffset: data.add(bytes), byteLength: bytes.length }, extra)); return views.length - 1; };
    const keeper = (make) => { const map = new Map(), out = []; const fn = (i, use) => { if (i === undefined || i === null) return undefined; if (!map.has(i)) { const n = out.length; map.set(i, n); out.push(null); out[n] = make(i, n, use); } return map.get(i); }; fn.out = out; return fn; };
    /** `count` items of `size` bytes from a data block, side by side; `step` is the space each takes in the new block. */
    const packed = (view, offset, count, size, step, extra) => {
      const v = at(list("bufferViews"), view, "data block"), src = viewBytes(view), from = offset || 0, gap = v.byteStride || size;
      if (!(count > 0) || from + gap * (count - 1) + size > src.length) throw bad("its data is cut off.");
      if (gap === size && step === size) return addView(src.subarray(from, from + size * count), extra);
      const out = new Uint8Array(step * count); for (let i = 0; i < count; i++) out.set(src.subarray(from + gap * i, from + gap * i + size), step * i);
      return addView(out, Object.assign(step === size ? {} : { byteStride: step }, extra));
    };
    // use: 34962 = a point's data (each on a 4-byte step), 34963 = the triangle list, undefined = anything else
    const accessor = keeper((i, n, use) => {
      const a = at(list("accessors"), i, "number list"), o = pick(a, ["componentType", "normalized", "count", "min", "max"]);
      const comp = SIZE[a.componentType], width = WIDTH[a.type]; if (!comp || !width) throw bad("a number list in it is of an unknown kind.");
      const column = a.type === "MAT2" ? 2 : a.type === "MAT3" ? 3 : 0, size = column && comp < 4 ? column * Math.ceil((column * comp) / 4) * 4 : width * comp;
      o.type = a.type;
      if (a.bufferView !== undefined) o.bufferView = packed(a.bufferView, a.byteOffset, a.count, size, use === 34962 ? Math.ceil(size / 4) * 4 : size, use ? { target: use } : {});
      if (a.sparse) { const s = a.sparse, each = SIZE[s.indices.componentType]; o.sparse = { count: s.count, indices: { componentType: s.indices.componentType, bufferView: packed(s.indices.bufferView, s.indices.byteOffset, s.count, each, each, {}) }, values: { bufferView: packed(s.values.bufferView, s.values.byteOffset, s.count, size, size, {}) } }; }
      if (o.bufferView === undefined && !o.sparse) throw bad("a number list in it has no numbers.");
      return o;
    });
    const image = keeper((i, n) => { const c = cleanImage(imageBytes(at(list("images"), i, "picture"))); return { name: "image" + n, mimeType: c.mime, bufferView: addView(c.bytes) }; });
    const sampler = keeper((i) => pick(at(list("samplers"), i, "sampler"), ["magFilter", "minFilter", "wrapS", "wrapT"]));
    const texture = keeper((i) => {
      const t = at(list("textures"), i, "texture"), o = {}; set(o, "source", image(t.source)); set(o, "sampler", sampler(t.sampler));
      const w = t.extensions && t.extensions.EXT_texture_webp; if (w) o.extensions = { EXT_texture_webp: { source: image(w.source) } };
      return o;
    });
    /** A "use this picture" entry: { index, texCoord, scale, strength } and the move/scale extension. */
    const slot = (s) => {
      if (!s || typeof s.index !== "number") return undefined; const o = pick(s, ["texCoord", "scale", "strength"]); o.index = texture(s.index);
      const t = s.extensions && s.extensions.KHR_texture_transform; if (t) o.extensions = { KHR_texture_transform: pick(t, ["offset", "rotation", "scale", "texCoord"]) };
      return o;
    };
    const extension = (v) => { const o = {}; for (const [k, x] of Object.entries(v || {})) { if (k === "name" || k === "extras") continue; const y = /Texture$/.test(k) ? slot(x) : numbersOnly(x); if (y !== undefined) o[k] = y; } return o; };
    const material = keeper((i, n) => {
      const m = at(list("materials"), i, "material"), o = Object.assign({ name: "material" + n }, pick(m, ["emissiveFactor", "alphaCutoff", "doubleSided"])), p = m.pbrMetallicRoughness;
      if (p) { const q = pick(p, ["baseColorFactor", "metallicFactor", "roughnessFactor"]); set(q, "baseColorTexture", slot(p.baseColorTexture)); set(q, "metallicRoughnessTexture", slot(p.metallicRoughnessTexture)); o.pbrMetallicRoughness = q; }
      for (const k of ["normalTexture", "occlusionTexture", "emissiveTexture"]) set(o, k, slot(m[k]));
      set(o, "alphaMode", WORD(m.alphaMode, ["OPAQUE", "MASK", "BLEND"]));
      for (const [k, v] of Object.entries(m.extensions || {})) if (MATERIAL_EXT.test(k)) (o.extensions = o.extensions || {})[k] = extension(v);
      return o;
    });
    const attributes = (a) => { const o = {}; for (const [k, v] of Object.entries(a || {})) if (ATTRIBUTE.test(k)) o[k] = accessor(v, 34962); return o; };
    const mesh = keeper((i, n) => {
      const m = at(list("meshes"), i, "shape"), o = Object.assign({ name: "part" + n }, pick(m, ["weights"]));
      o.primitives = (m.primitives || []).map((p) => { if (p.mode !== undefined && p.mode < 4) throw bad("it has loose lines or points. Remove them and share it again."); const q = Object.assign({ attributes: attributes(p.attributes) }, pick(p, ["mode"])); set(q, "indices", accessor(p.indices, 34963)); set(q, "material", material(p.material)); if (p.targets) q.targets = p.targets.map(attributes); return q; });
      return o;
    });
    // The one scene that is shown, and the nodes in it. Anything outside it is left behind.
    const scene = at(list("scenes"), J.scene || 0, "scene"), nodes = list("nodes"), reach = new Set();
    const want = (i) => { if (reach.has(i)) return; const n = at(nodes, i, "node"); if (n.extensions && n.extensions.EXT_mesh_gpu_instancing) throw bad("it repeats shapes in a way the gallery does not support."); reach.add(i); (n.children || []).forEach(want); };
    (scene.nodes || []).forEach(want);
    const order = [...reach].sort((a, b) => a - b), newNode = new Map(order.map((i, n) => [i, n]));
    const inside = (i) => { if (!newNode.has(i)) throw bad("its skeleton is not part of the model."); return newNode.get(i); };
    const skin = keeper((i, n) => { const s = at(list("skins"), i, "skeleton"), o = { name: "skeleton" + n, joints: s.joints.map(inside) }; set(o, "skeleton", newNode.get(s.skeleton)); set(o, "inverseBindMatrices", accessor(s.inverseBindMatrices)); return o; });
    const outNodes = order.map((i, n) => {
      const a = nodes[i], o = Object.assign({ name: "node" + n }, pick(a, ["translation", "rotation", "scale", "matrix", "weights"]));
      if (a.children) o.children = a.children.map(inside); set(o, "mesh", mesh(a.mesh)); set(o, "skin", skin(a.skin));
      return o;
    });
    const animations = [];
    for (const an of list("animations")) {
      const samplers = [], channels = [], seen = new Map();
      for (const c of an.channels || []) {
        const t = c.target || {}, s = an.samplers[c.sampler]; if (!s || !newNode.has(t.node) || !WORD(t.path, ["translation", "rotation", "scale", "weights"])) continue;
        if (!seen.has(c.sampler)) { seen.set(c.sampler, samplers.length); samplers.push(set({ input: accessor(s.input), output: accessor(s.output) }, "interpolation", WORD(s.interpolation, ["LINEAR", "STEP", "CUBICSPLINE"]))); }
        channels.push({ sampler: seen.get(c.sampler), target: { node: newNode.get(t.node), path: t.path } });
      }
      if (channels.length) animations.push({ name: "movement" + animations.length, samplers, channels });
    }
    const out = { asset: { version: "2.0", generator: "Syok 3D Studio" }, scene: 0, scenes: [{ nodes: (scene.nodes || []).map(inside) }] };
    const put = (k, v) => { if (v.length) out[k] = v; };
    put("nodes", outNodes); put("meshes", mesh.out); put("materials", material.out); put("textures", texture.out); put("images", image.out); put("samplers", sampler.out); put("skins", skin.out); put("animations", animations); put("accessors", accessor.out); put("bufferViews", views);
    const all = data.all(); if (!all.length || !mesh.out.length) throw bad("there is no solid shape in it.");
    out.buffers = [{ byteLength: all.length }];
    const names = new Set(), walk = (v) => { if (v && typeof v === "object") { if (v.extensions) Object.keys(v.extensions).forEach((k) => names.add(k)); Object.values(v).forEach(walk); } }; walk(out);
    if ((J.extensionsRequired || []).includes("KHR_mesh_quantization")) names.add("KHR_mesh_quantization"); // (it has no entry of its own anywhere)
    if (names.size) out.extensionsUsed = [...names].sort();
    const need = (J.extensionsRequired || []).filter((e) => names.has(e)); if (need.length) out.extensionsRequired = need;
    return buildGlb(out, all);
  }
  /** Triangles of a cleaned GLB, counting a shape as often as it is placed. */
  function triangles(glb) {
    const { json: J } = parseGlb(glb); let n = 0;
    for (const node of J.nodes || []) if (node.mesh !== undefined) for (const p of J.meshes[node.mesh].primitives) { if (p.mode !== undefined && p.mode !== 4) continue; const i = p.indices !== undefined ? p.indices : p.attributes.POSITION; n += Math.floor(J.accessors[i].count / 3); }
    return n;
  }

  // ---------------------------------------------------------------- pictures inside the model: no camera data, no notes
  const cat = (parts) => { const out = new Uint8Array(parts.reduce((n, p) => n + p.length, 0)); let o = 0; for (const p of parts) { out.set(p, o); o += p.length; } return out; };
  const ascii = (b, o, n) => String.fromCharCode.apply(null, b.subarray(o, o + n));
  /** The turn an EXIF block asks for (1..8). Without it the picture would show lying down, so such a picture is redrawn upright before cleaning. */
  function orientation(t) {
    if (t.length < 14) return 1; const le = t[0] === 0x49, r16 = (o) => (le ? t[o] | (t[o + 1] << 8) : (t[o] << 8) | t[o + 1]), r32 = (o) => (le ? u32(t, o) : ((t[o] << 24) | (t[o + 1] << 16) | (t[o + 2] << 8) | t[o + 3]) >>> 0);
    const ifd = r32(4); if (ifd + 2 > t.length) return 1;
    for (let i = 0, n = r16(ifd); i < n && ifd + 14 + i * 12 <= t.length; i++) { const e = ifd + 2 + i * 12; if (r16(e) === 0x0112) { const v = r16(e + 8); return v >= 1 && v <= 8 ? v : 1; } }
    return 1;
  }
  function cleanJpeg(b) {
    const out = [b.subarray(0, 2)]; let o = 2, turn = 1;
    while (o + 1 < b.length) {
      if (b[o] !== 0xff) throw bad("a picture in it is damaged.");
      const m = b[o + 1];
      if (m === 0xff) { o++; continue; }
      if (m === 0xd9) { out.push(b.subarray(o, o + 2)); return { bytes: cat(out), mime: "image/jpeg", turn }; } // whatever follows the end is dropped
      if (m === 0x01 || (m >= 0xd0 && m <= 0xd7)) { out.push(b.subarray(o, o + 2)); o += 2; continue; }
      const n = (b[o + 2] << 8) | b[o + 3]; if (n < 2 || o + 2 + n > b.length) throw bad("a picture in it is damaged.");
      const seg = b.subarray(o, o + 2 + n), body = seg.subarray(4);
      if (m === 0xe0) { if (n >= 16 && ascii(body, 0, 5) === "JFIF\0") { const j = seg.slice(0, 18); j[2] = 0; j[3] = 16; j[16] = j[17] = 0; out.push(j); } } // without its small preview picture
      else if (m === 0xe1) { if (ascii(body, 0, 6) === "Exif\0\0") turn = orientation(body.subarray(6)); }
      else if (m === 0xe2) { if (ascii(body, 0, 12) === "ICC_PROFILE\0") out.push(seg); }
      else if (m === 0xee) { if (n >= 14 && ascii(body, 0, 5) === "Adobe") out.push(Uint8Array.from([0xff, 0xee, 0, 14, ...body.subarray(0, 12)])); } // how the colours are stored
      else if ((m >= 0xe3 && m <= 0xef) || m === 0xfe || (m >= 0xf0 && m <= 0xfd)) { /* other application data and comments */ }
      else out.push(seg);
      o += 2 + n;
      if (m === 0xda) { // the picture data itself, up to the next marker
        let e = o; while (e + 1 < b.length && !(b[e] === 0xff && b[e + 1] !== 0 && !(b[e + 1] >= 0xd0 && b[e + 1] <= 0xd7))) e++;
        out.push(b.subarray(o, e)); o = e;
      }
    }
    throw bad("a picture in it is cut off.");
  }
  const CRC = (() => { const t = new Uint32Array(256); for (let n = 0; n < 256; n++) { let c = n; for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1; t[n] = c >>> 0; } return t; })();
  function pngChunk(type, data) {
    const b = new Uint8Array(12 + data.length), dv = new DataView(b.buffer); dv.setUint32(0, data.length); for (let i = 0; i < 4; i++) b[4 + i] = type.charCodeAt(i); b.set(data, 8);
    let c = 0xffffffff; for (let i = 4; i < 8 + data.length; i++) c = CRC[(c ^ b[i]) & 255] ^ (c >>> 8); dv.setUint32(8 + data.length, (c ^ 0xffffffff) >>> 0); return b;
  }
  const PNG_KEEP = new Set(["IHDR", "PLTE", "IDAT", "IEND", "tRNS", "gAMA", "cHRM", "sRGB", "sBIT", "cICP", "bKGD", "hIST", "pHYs", "iCCP"]);
  function cleanPng(b) {
    const out = [b.subarray(0, 8)]; let turn = 1;
    for (let o = 8; o + 12 <= b.length;) {
      const n = ((b[o] << 24) | (b[o + 1] << 16) | (b[o + 2] << 8) | b[o + 3]) >>> 0, type = ascii(b, o + 4, 4); if (o + 12 + n > b.length) break;
      const data = b.subarray(o + 8, o + 8 + n);
      if (type === "eXIf") turn = orientation(data);
      else if (type === "iCCP") { const z = data.indexOf(0); out.push(pngChunk("iCCP", cat([Uint8Array.from([0x69, 0x63, 0x63]), data.subarray(z)]))); } // the colour profile stays, its free-text label becomes "icc"
      else if (PNG_KEEP.has(type)) out.push(b.subarray(o, o + 12 + n));
      o += 12 + n;
      if (type === "IEND") return { bytes: cat(out), mime: "image/png", turn };
    }
    throw bad("a picture in it is cut off.");
  }
  function cleanWebp(b) {
    const out = []; let turn = 1, x = null;
    const end = Math.min(b.length, 8 + u32(b, 4));
    for (let o = 12; o + 8 <= end;) {
      const type = ascii(b, o, 4), n = u32(b, o + 4), total = 8 + n + (n & 1); if (o + 8 + n > b.length) throw bad("a picture in it is cut off.");
      let c = new Uint8Array(total); c.set(b.subarray(o, o + 8 + n));
      if (type === "EXIF") { const d = b.subarray(o + 8, o + 8 + n); turn = orientation(ascii(d, 0, 4) === "Exif" ? d.subarray(6) : d); }
      else if (type === "ANIM" || type === "ANMF") throw bad("it has a moving picture. Use a still one.");
      else if (["VP8 ", "VP8L", "VP8X", "ALPH", "ICCP"].includes(type)) { if (type === "VP8X") x = c; out.push(c); }
      o += total;
    }
    if (x) x[8] &= ~(0x08 | 0x04); // "has EXIF", "has XMP"
    const body = cat(out), head = Uint8Array.from([0x52, 0x49, 0x46, 0x46, 0, 0, 0, 0, 0x57, 0x45, 0x42, 0x50]); new DataView(head.buffer).setUint32(4, body.length + 4, true);
    return { bytes: cat([head, body]), mime: "image/webp", turn };
  }
  function readImage(b) {
    if (b[0] === 0xff && b[1] === 0xd8) return cleanJpeg(b);
    if (ascii(b, 0, 8) === "\x89PNG\r\n\x1a\n") return cleanPng(b);
    if (ascii(b, 0, 4) === "RIFF" && ascii(b, 8, 4) === "WEBP") return cleanWebp(b);
    throw bad("a picture in it is not PNG, JPEG or WebP.");
  }
  const turnOf = (b) => readImage(b).turn;
  function cleanImage(b) {
    const c = readImage(b); if (c.turn > 1) throw bad("a picture in it is stored turned.");
    return { bytes: c.bytes, mime: c.mime };
  }
  /** Browser only (it needs to decode): a picture stored turned, or with a side over 8192 pixels, is drawn again upright. */
  async function upright(glb) {
    const { json: J, bin } = parseGlb(glb); if (!(J.images || []).length) return glb;
    const { imageBytes } = reader(J, bin), data = collect(); data.add(bin); let changed = false;
    for (const im of J.images) {
      let bytes, c; try { bytes = imageBytes(im); c = readImage(bytes); } catch { continue; } // clean() says what is wrong with it
      const pic = await createImageBitmap(new Blob([bytes])), k = Math.min(1, 8192 / Math.max(pic.width, pic.height));
      if (c.turn > 1 || k < 1) {
        const cv = document.createElement("canvas"); cv.width = Math.max(1, Math.round(pic.width * k)); cv.height = Math.max(1, Math.round(pic.height * k)); cv.getContext("2d").drawImage(pic, 0, 0, cv.width, cv.height);
        const blob = await new Promise((res) => cv.toBlob(res, c.mime, 0.95)); if (!blob || blob.type !== c.mime) throw bad("a picture in it could not be redrawn.");
        const fresh = new Uint8Array(await blob.arrayBuffer()), from = data.add(fresh);
        delete im.uri; im.bufferView = (J.bufferViews = J.bufferViews || []).push({ buffer: 0, byteOffset: from, byteLength: fresh.length }) - 1; changed = true;
      }
      pic.close();
    }
    if (!changed) return glb;
    const all = data.all(); J.buffers[0] = { byteLength: all.length };
    return buildGlb(J, all);
  }

  const pure = { ENGINES, SHAREABLE, CATEGORIES, MAX_FILE, MAX_TRIS, combine, detect, stamp, readStamp, creditGlb, usesIn, clean, cleanImage, turnOf, upright, triangles };
  if (typeof module !== "undefined" && module.exports) module.exports = pure;
  if (typeof document === "undefined") return;

  // ================================================================== the source of the project on screen
  const api = () => (root.SyokMesh3D && root.SyokMesh3D.api ? root.SyokMesh3D.api() : null);
  // Kept by the model the project started from: it stays the same through edits, Undo, Reset and "remove this step".
  // S.origin (the gallery model this project was remixed from) is set afresh by openFile, the gallery and restored(); only a project
  // that starts without a file (New project, Astra's assembly) has to be cleared here.
  const infos = new WeakMap(), byFile = new WeakMap(), inside = new WeakMap(); // inside: the shared works that were already in the model a project started from
  const baseUses = (base) => inside.get(base) || [];
  const nowUses = (S) => { const M = root.SyokMesh3DCommunity; return S.hist ? (M && M.uses ? M.uses(S) : baseUses(S.hist.base)) : []; };
  let fromAstra = 0;
  function record(S) {
    if (!S || !S.hist) return null;
    const key = S.hist.base; let x = infos.get(key);
    if (!x) {
      const file = S.source && S.source.arrayBuffer ? S.source : null;
      if (!file) S.origin = null;
      x = (file && byFile.get(file)) || null; // the same file opened again (carved shape ⇄ AI model): not asked twice
      if (!x) {
        x = Object.assign(detect({ fileName: S.fileName, hasFile: !!file, shared: !!S.shared }), { file });
        if (Date.now() - fromAstra < 60000 && /\.glb$/i.test(S.fileName || "")) { Object.assign(x, is("unknown", "tripo")); fromAstra = 0; }
        if (file) byFile.set(file, x);
      }
      infos.set(key, x);
    }
    return x;
  }
  /** Only the shared works a file names, read as soon as it opens. Where the model itself comes from is decided later, by settle(). */
  const learned = new WeakMap();
  function learnUses(S) {
    if (!S || !S.hist) return Promise.resolve(); const base = S.hist.base, file = S.source; if (learned.has(base)) return learned.get(base);
    const p = (async () => {
      if (!file || !file.slice || !/\.glb$/i.test(file.name || "")) return; const head = new Uint8Array(await file.slice(0, 20).arrayBuffer()); if (head.length < 20) return;
      const had = usesIn(await file.slice(0, 20 + u32(head, 12)).arrayBuffer()); if (had.length && !inside.has(base)) inside.set(base, had);
    })().catch(() => {}); learned.set(base, p); return p;
  }
  /** Also reads what the opened file says about itself (once). */
  async function settle(S) {
    const x = record(S); if (!x) return null; await learnUses(S);
    if (x.file && !x.read) {
      x.read = (async () => {
        if (!/\.glb$/i.test(x.file.name || "")) return;
        const head = new Uint8Array(await x.file.slice(0, 20).arrayBuffer()); if (head.length < 20) return;
        const json = await x.file.slice(0, 20 + u32(head, 12)).arrayBuffer(), note = readStamp(json); if (!note) return;
        // the file's own note replaces the plain "your own file"; a source known by its name can only get stricter
        const c = x.engine === "own-file" ? note : combine({ engine: x.engine, ask: x.ask }, note); x.engine = c.engine; x.ask = c.ask;
      })().catch(() => {});
    }
    await x.read; return x;
  }
  const source = (S) => { const x = record(S || (api() && api().S)); return x ? x.engine : "unknown"; };
  const info = (S) => { const x = record(S); return x ? Object.assign(withUses({ engine: x.engine, ask: x.ask, origin: originOf(S.origin) }, nowUses(S)), x.fixes ? { fixes: x.fixes } : {}) : null; };
  /** "Fix it for me": this project is a repair of the person's own shared work (id). A plain file also gets back the engine its card names. */
  function repairing(S, w) {
    const x = record(S); if (!x || !w || !/^[a-z0-9]{20,40}$/.test(w.id || "")) return;
    x.fixes = w.id; if (x.engine === "own-file" && SHAREABLE.includes(w.engine)) x.engine = w.engine;
  }
  /** mesh3d.js calls this when a model was made from a picture of the model on screen (`snap` = info() of that one): a model that may not be
   *  shared does not become shareable by being made again. */
  function made(S, snap) {
    const x = record(S), from = clean1(snap); if (!x || !from) return;
    if (/^[a-z0-9]{20,40}$/.test(snap.fixes || "")) x.fixes = snap.fixes; // made again from the work that is being repaired
    if (rank(from) > 1) { x.engine = from.engine; x.ask = from.ask; }
    if (from.uses) inside.set(S.hist.base, from.uses); // made again from a picture of it: still built on their work
  }
  /** mesh3d-save.js calls this after it has opened a saved project again. */
  function restored(S, rec) {
    if (!S || !S.hist) return;
    const note = clean1({ engine: rec.source, ask: rec.ask, origin: rec.origin, uses: rec.uses }) || (rec.glb && readStamp(rec.glb)) || { engine: "unknown", ask: "", origin: null };
    infos.set(S.hist.base, { engine: note.engine, ask: note.ask, file: null }); S.origin = note.origin || null;
    const u = usesOf([...(note.uses || []), ...(rec.glb ? usesIn(rec.glb) : [])]); if (u.length) inside.set(S.hist.base, u);
  }

  // Astra's "Open in studio" shows one part it had Tripo build, under the part's own name: noted from the press.
  document.addEventListener("click", (e) => { if (e.target && e.target.closest && e.target.closest('[data-ast="open"]')) fromAstra = Date.now(); }, true);

  // ================================================================== talking to the server
  async function http(path, opts) {
    const a = api(), App = a && a.App; if (!App || !App.apiRaw) throw new Error("Sharing is not available here.");
    let r; try { r = await App.apiRaw(path, opts); } catch { throw Object.assign(new Error("No answer. Check your connection and try again."), { code: "network" }); }
    const j = await r.json().catch(() => null);
    if (!r.ok || !j || j.ok === false) {
      const msg = j && j.message ? String(j.message) : r.status === 401 ? "Sign in to Syok AI again." : r.status === 413 ? "That file is too big for your storage." : r.status === 404 ? "This is not available yet. Try again in a few minutes." : "That did not work (" + r.status + ").";
      throw Object.assign(new Error(msg.slice(0, 500)), { code: (j && typeof j.error === "string" && j.error) || String(r.status), status: r.status, told: !!(j && j.ok === false) });
    }
    return j;
  }
  const json = (method, body) => ({ method, headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) });
  const signedIn = () => { try { const A = api().App; return !!(A.workerUrl && A.workerUrl()); } catch { return false; } };

  const gallery = { status: null, at: 0, who: null, busy: false };
  async function look(force) {
    if (gallery.busy) return; const who = signedIn();
    if (!force && gallery.who === who && Date.now() - gallery.at < (gallery.status ? 10 * 60000 : 60000)) return;
    const G = root.SyokMesh3DGallery, shared = !gallery.at && !force && G && G.first; // the gallery asks the same on arrival: one question, not two
    gallery.busy = true; gallery.who = who; gallery.at = Date.now();
    try { gallery.status = shared ? await G.first() : await http(API + "/"); } catch { gallery.status = null; } finally { gallery.busy = false; }
    paintButton();
  }
  /** "Join the theme" was pressed: the tick box in the share window starts ticked, until something was shared. */
  let joined = false;
  const joining = () => { joined = true; };
  const mayShare = () => !!(gallery.status && (gallery.status.open === true || gallery.status.founder === true));

  // ================================================================== looks
  const CSS = `.m3sh-b{position:absolute;right:8px;bottom:8px;z-index:5;font:12px system-ui,sans-serif;padding:4px 10px;border-radius:6px;cursor:pointer;border:1px solid var(--bl-acc,#7c3aed);background:var(--bl-acc,#7c3aed);color:#fff}
.m3sh{position:fixed;inset:0;z-index:99997;background:rgba(0,0,0,.6);display:flex;align-items:center;justify-content:center;font:13px/1.45 system-ui,sans-serif}
.m3sh *{box-sizing:border-box}
.m3sh .w{background:var(--bl-panel,#303030);color:var(--bl-text,#d9d9d9);border:1px solid var(--bl-line-2,#4a4a4a);border-radius:8px;width:min(520px,calc(100vw - 16px));max-height:calc(100vh - 16px);max-height:calc(100dvh - 16px);overflow:auto;padding:0 12px 12px}
.m3sh .h{position:sticky;top:0;background:inherit;background:var(--bl-panel,#303030);display:flex;gap:8px;align-items:center;padding:10px 0 8px;z-index:1}
.m3sh h2{margin:0;font-size:13.5px;flex:1}
.m3sh button{font:12.5px system-ui,sans-serif;padding:4px 10px;border-radius:5px;cursor:pointer;border:1px solid var(--bl-line-2,#4a4a4a);background:var(--bl-line-2,#4a4a4a);color:var(--bl-text,#eee)}
.m3sh button.go{background:var(--bl-acc,#7c3aed);border-color:var(--bl-acc,#7c3aed);color:#fff}
.m3sh button:disabled{opacity:.45;cursor:default}
.m3sh button:focus-visible,.m3sh input:focus-visible,.m3sh select:focus-visible,.m3sh-b:focus-visible{outline:2px solid var(--bl-acc-2,#a78bfa);outline-offset:1px}
.m3sh label{display:block;margin:8px 0 0;font-size:12.5px}
.m3sh input[type=text],.m3sh select{display:block;width:100%;margin-top:3px;font:13px system-ui,sans-serif;padding:5px 8px;border-radius:5px;border:1px solid var(--bl-line-2,#4a4a4a);background:var(--bl-field,#1d1d1d);color:var(--bl-text,#eee)}
.m3sh label.c{display:flex;gap:8px;align-items:flex-start}
.m3sh label.c input{margin:2px 0 0;flex:none;accent-color:var(--bl-acc,#7c3aed)}
.m3sh p{margin:8px 0 0}
.m3sh .dim{color:var(--bl-dim,#9a9a9a);font-size:12px}
.m3sh .err{color:var(--bl-err,#f08a8a)}
.m3sh .ok{color:var(--bl-ok,#8fd69c)}
.m3sh .r{display:flex;flex-wrap:wrap;gap:6px;align-items:center;margin-top:10px}
.m3sh img{display:block;width:100%;height:170px;object-fit:contain;border-radius:6px;background:var(--bl-view,#3a3a3a)}
.m3sh .it{display:flex;gap:8px;align-items:center;flex-wrap:wrap;border-top:1px solid var(--bl-line-2,#4a4a4a);padding:8px 0}
.m3sh .it>div{flex:1 1 200px;min-width:0;overflow-wrap:anywhere}
.m3sh .msg:empty{display:none}
.m3sh [hidden]{display:none}`;
  function ensureCss() { if (document.getElementById("m3shCss")) return; const s = document.createElement("style"); s.id = "m3shCss"; s.textContent = CSS; document.head.appendChild(s); }
  /** el("p", { class: "dim", text: "…" }, child, …) — text only ever goes in as text. */
  function el(tag, props, ...kids) {
    const e = document.createElement(tag);
    for (const [k, v] of Object.entries(props || {})) { if (k === "text") e.textContent = v; else if (k === "click") e.addEventListener("click", v); else if (k === "class") e.className = v; else if (v !== false && v !== null && v !== undefined) e.setAttribute(k, v === true ? "" : v); }
    for (const k of kids) if (k) e.append(k);
    return e;
  }
  const button = (text, click, go, id) => el("button", { type: "button", text, click, class: go ? "go" : "", id });

  function paintButton() {
    const view = document.getElementById("m3View"), old = document.getElementById("m3ShareGallery");
    if (!view || !mayShare()) { if (old) old.remove(); return; }
    if (old && old.parentNode === view) return; if (old) old.remove();
    ensureCss(); view.appendChild(el("button", { type: "button", id: "m3ShareGallery", class: "m3sh-b", text: "Share to gallery", title: "Share this model in the community gallery", click: (e) => { e.stopPropagation(); open(); } }));
  }

  // ================================================================== the window
  let win = null, turn = 0, working = false, back = null;
  function close() { if (working) return; turn++; if (win) win.remove(); win = null; document.removeEventListener("keydown", keys, true); if (back && back.isConnected) back.focus(); }
  function keys(e) {
    if (!win) return;
    if (e.key === "Escape") { e.preventDefault(); e.stopPropagation(); close(); return; }
    if (e.key === "Tab") { const f = [...win.querySelectorAll("button,input,select")].filter((x) => !x.disabled && x.offsetParent !== null); if (!f.length) return; const first = f[0], last = f[f.length - 1]; if (!win.contains(document.activeElement)) { e.preventDefault(); first.focus(); } else if (e.shiftKey && document.activeElement === first) { e.preventDefault(); last.focus(); } else if (!e.shiftKey && document.activeElement === last) { e.preventDefault(); first.focus(); } }
  }
  /** An empty window with a title; answers the place to put things. A later screen makes the earlier one's late answers void. */
  function frame(title, link) {
    ensureCss(); turn++;
    if (!win) { back = document.activeElement; win = el("div", { class: "m3sh", id: "m3Sh" }); win.addEventListener("click", (e) => { if (e.target === win) close(); }); win.addEventListener("keydown", (e) => e.stopPropagation()); document.body.appendChild(win); document.addEventListener("keydown", keys, true); }
    const body = el("div", { class: "b" }), box = el("div", { class: "w", role: "dialog", "aria-modal": "true", "aria-label": title },
      el("div", { class: "h" }, el("h2", { text: title }), link, button("Close", close, false, "m3shX")), body);
    win.textContent = ""; win.appendChild(box); document.getElementById("m3shX").focus();
    return body;
  }
  const line = (text, cls, id) => el("p", { class: cls || "", text, id });
  const mineLink = () => button("My shared models", () => mine(), false, "m3shMine");
  const NAMES = { animals: "Animals", vehicles: "Vehicles", people: "People", toys: "Toys", home: "Home", game: "Game" };
  const ANSWERS = [["modeled", "I built it here in 3D Studio (shapes, or carved from my photos)"], ["own-file", "I made the file myself in another 3D program"], ["syok", "Syok 3D engine"], ["trellis", "TRELLIS"], ["gnm", "Human head (GNM)"], ["hunyuan", "Hunyuan 3D (Tencent)"], ["tripo", "Tripo"], ["meshy", "Meshy"], ["unknown", "I do not know, or somewhere else"]];
  const INSTEAD = "What you can do: make it again from your own photo or drawing with the Syok 3D engine or TRELLIS (Generate menu), or build it from shapes. You can still download and use this model yourself, as far as its terms allow.";
  const WHY = {
    hunyuan: ["Hunyuan 3D models cannot be shared here.", "The licence of Hunyuan 3D leaves out some countries, and the gallery can be seen everywhere."],
    "tripo-free": ["Models from Tripo's free plan cannot be shared here.", "The free plan does not allow a model to be given to others under the gallery's licence."],
    "meshy-free": ["Models from Meshy's free plan cannot be shared here.", "The free plan does not allow a model to be given to others under the gallery's licence."],
    unknown: ["This model cannot be shared while its source is not known.", "Only models we know may be given to others are accepted."],
  };

  /** A clean still picture of the model, from its left front. */
  async function still(a) {
    const V = a.V, t = await a.three(); if (!V || !V.renderer || !V.group || !V.meshes.length || !V.group.visible) return "";
    const box = new t.Box3().setFromObject(V.group), mid = box.getCenter(new t.Vector3()), r = Math.max(1e-6, box.getSize(new t.Vector3()).length() / 2), R = V.renderer, size = R.getSize(new t.Vector2()), cam = new t.PerspectiveCamera(30, size.x / Math.max(1, size.y), r / 100, r * 100), far = (r / Math.sin(Math.PI / 12)) * 1.02 / Math.min(1, cam.aspect);
    cam.position.set(mid.x + far * 0.561, mid.y + far * 0.208, mid.z + far * 0.801); cam.lookAt(mid);
    const hidden = []; for (const o of V.scene.children) if (o.visible && o !== V.group && !o.isLight) { o.visible = false; hidden.push(o); }
    try { R.render(V.scene, cam); return R.domElement.toDataURL("image/png"); } finally { for (const o of hidden) o.visible = true; R.render(V.scene, V.camera); }
  }

  /** The share window. `answers` keeps what was typed while a question or the display name is shown. */
  async function open(typed) {
    const a = api(); if (!a) return;
    if (a.refuseInBefore && a.refuseInBefore()) return;
    let body = frame("Share to the gallery", mineLink()), my = turn;
    if (!a.S.hist) { body.append(line("Open or make a model first, then press Share to gallery.")); return; }
    if (!signedIn()) { body.append(line("Sign in to Syok AI to share. Your model is kept in your own storage, and Syok keeps only a small card about it.")); return; }
    body.append(line("Getting the model ready…", "dim", "m3shWait"));
    const hist = a.S.hist, x = await settle(a.S); if (my !== turn) return;
    if (!SHAREABLE.includes(x.engine)) { body.textContent = ""; return x.engine === "unknown" ? askSource(body, a, x) : refused(body, a, x); }
    let glb, status, me, picture = "", old = null, theme = null;
    try {
      await look(true); status = gallery.status; if (!status) throw new Error("The gallery did not answer. Try again in a moment.");
      if (!mayShare()) throw new Error("The gallery is not open for sharing yet.");
      me = (await http(API + "/me")).profile;
      if (!me) try { me = (await http(API + "/me", json("POST", {}))).profile; } catch { /* the name is asked for in the window instead */ }
      if (x.fixes) old = ((await http(API + "/mine")).items || []).find((m) => m.id === x.fixes && (m.state === "returned" || m.state === "rejected")) || null;
      if (status.theme) try { const t = await http(API + "/theme"); if (t.theme && t.theme.title && t.mine) theme = { title: String(t.theme.title), entry: t.mine.entry || null, open: t.mine.takesEntries === true }; } catch { /* sharing works without the theme */ }
      glb = clean(await upright(await a.toGlb(hist.model)));
      try { picture = await still(a); } catch { /* the window works without a picture */ }
    } catch (e) { if (my !== turn) return; body.textContent = ""; body.append(line(e.message, "err", "m3shErr"), el("div", { class: "r" }, button("Try again", () => open(typed)))); return; }
    if (my !== turn || a.S.hist !== hist) return;
    body.textContent = "";
    const tris = triangles(glb), mb = glb.length < 104858 ? "under 0.1" : (glb.length / 1048576).toFixed(1);
    if (tris > MAX_TRIS || glb.length > MAX_FILE) {
      body.append(line("This model is too big to share.", "err", "m3shErr"), line("It has " + tris.toLocaleString("en-US") + " triangles and is " + mb + " MB. A shared model may have at most " + MAX_TRIS.toLocaleString("en-US") + " triangles and be at most " + Math.round(MAX_FILE / 1048576) + " MB."),
        line("Make it lighter with Reduce triangles, then press Share to gallery again. If it has large surface pictures, use smaller ones.", "dim"), el("div", { class: "r" }, button("Reduce triangles…", () => {
        // The tool works on one chosen part, so the heaviest one is chosen for the person.
        close(); const parts = a.S.hist ? a.S.hist.model.parts : [], size = (p) => (p.idx ? p.idx.length : p.pos.length / 3), big = parts.reduce((b, p) => (!b || size(p) > size(b) ? p : b), null);
        if (big) { a.S.selected = big.name; if (a.render) a.render(); }
        const P = root.SyokMesh3DPro; if (P && P._act) P._act("ext:reduce-mesh");
      }, true, "m3shReduce")));
      return;
    }
    form(body, a, { glb, tris, mb, picture, status, me, x, old, theme, typed: Object.assign(old ? { name: old.name, about: old.about, category: old.category } : {}, typed) });
  }

  function askSource(body, a, x) {
    const plan = (name) => {
      body.textContent = ""; const brand = name === "tripo" ? "Tripo" : "Meshy";
      body.append(line("Which " + brand + " plan was it made on?", "", "m3shAsk"), line("Free plans do not allow sharing here. Answer for the plan you had on the day the model was made.", "dim"),
        el("div", { class: "r" }, button("A paid plan", () => answer(name + "-paid"), true, "m3shPaid"), button("The free plan", () => answer(name + "-free"), false, "m3shFree")));
    };
    const answer = (engine) => {
      x.engine = engine; x.ask = ""; x.asked = true;
      const S = root.SyokMesh3DSave; if (S && S.saveNow) S.saveNow(); // the answer is kept with the project
      open();
    };
    if (x.ask) return plan(x.ask);
    if (x.asked) return refused(body, a, x);
    body.append(line("Where does this model come from?", "", "m3shAsk"), line("Some 3D services do not let their models be shared, so this is asked once.", "dim"));
    const list = el("div", { class: "r" }); list.style.flexDirection = "column"; list.style.alignItems = "stretch";
    for (const [k, text] of ANSWERS) list.append(el("button", { type: "button", text, "data-from": k, click: () => (PLANS.includes(k) ? plan(k) : answer(k)) }));
    body.append(list);
  }
  function refused(body, a, x) {
    const [head, why] = WHY[x.engine] || WHY.unknown;
    body.append(line(head, "err", "m3shErr"), line(why), line(INSTEAD, "dim"));
    if (x.asked) body.append(el("div", { class: "r" }, button("Change my answer", () => { x.asked = false; x.engine = "unknown"; x.ask = ""; open(); }, false, "m3shChange")));
  }

  function form(body, a, c) {
    const t = c.typed, field = (label, id, max, value, hint) => { const i = el("input", { type: "text", id, maxlength: max, value: value || "", placeholder: hint, autocomplete: "off" }); return [el("label", { for: id, text: label }, i), i]; };
    const generic = /^(new project|syok 3d model|tripo model|ai from photos|tencent hunyuan 3d|from photos|from sheet|model|untitled)$/i;
    const [nameL, name] = field("Name", "m3shName", 60, t.name !== undefined ? t.name : generic.test(a.S.name || "") ? "" : (a.S.name || "").slice(0, 60), "e.g. Little red dragon");
    const [aboutL, about] = field("One line about it", "m3shAbout", 300, t.about, "What is it, or what is it good for?");
    const category = el("select", { id: "m3shCat" }), cats = Array.isArray(c.status.categories) && c.status.categories.length ? c.status.categories : CATEGORIES;
    category.append(el("option", { value: "", text: "Choose one…" })); for (const k of cats) category.append(el("option", { value: k, text: NAMES[k] || k })); category.value = t.category || "";
    const [whoL, who] = field("Your display name (shown beside your models)", "m3shWho", 30, t.who, "2 to 30 letters. Not your e-mail.");
    const terms = c.status.terms || {}, words = terms.words || {}, say0 = (k, own) => (typeof words[k] === "string" && words[k] ? words[k] : own);
    const box = (id, text) => { const i = el("input", { type: "checkbox", id }); return [el("label", { class: "c", for: id }, i, el("span", { text })), i]; };
    const [ownL, owns] = box("m3shOwns", say0("owns", "The photo or design is mine, or I have permission to use it"));
    const [licL, lic] = box("m3shLicence", say0("licence", "Anyone may use, change and sell this model if they credit me (CC BY 4.0). Copies already taken stay legal if I remove it later"));
    const [safeL, safety] = box("m3shSafety", say0("safety", "If Syok features my model, Syok may keep a safety copy (optional)"));
    // This week's theme: one entry each. A repaired work keeps the place it had, so there is nothing to choose then.
    const T = c.theme, keeps = !!(T && T.entry && c.old && T.entry.id === c.old.id), mayEnter = !!(T && T.open && !keeps);
    const [themeL, enters] = mayEnter ? box("m3shTheme", "Enter this week's theme “" + T.title + "”" + (T.entry ? " instead of “" + T.entry.name + "”" : "") + " (optional)") : [null, null];
    if (enters) enters.checked = t.theme !== undefined ? t.theme : joined && !T.entry;
    const msg = el("p", { class: "msg", role: "status", id: "m3shMsg" });
    const say = (text, cls) => { msg.textContent = text; msg.className = "msg " + (cls || ""); if (text && msg.scrollIntoView) msg.scrollIntoView({ block: "nearest" }); };
    const share = button("Share", () => send(), true, "m3shGo"); share.disabled = true;
    const tick = () => { share.disabled = working || !(owns.checked && lic.checked); }; owns.addEventListener("change", tick); lic.addEventListener("change", tick);
    let needName = !c.me; whoL.hidden = !needName;
    const as = el("p", { class: "dim", id: "m3shAs", hidden: needName }, "Shared as ", el("b", { text: c.me ? c.me.name : "" }), " ", button("Change", () => { needName = true; as.hidden = true; whoL.hidden = false; if (!who.value) who.value = c.me.name; who.focus(); }, false, "m3shRename"));
    if (c.picture) body.append(el("img", { src: c.picture, alt: "Your model" }));
    body.append(line(c.tris.toLocaleString("en-US") + " triangles, " + c.mb + " MB. A cleaned copy is shared: part names, notes and camera data are left out.", "dim"));
    const from = originOf(a.S.origin); if (from) body.append(line("Remixed from “" + (from.name || "a gallery model") + "”" + (from.maker ? " by " + from.maker : "") + ". The credit goes with your model.", "dim", "m3shFromModel"));
    const M = root.SyokMesh3DCommunity; for (const x of nowUses(a.S)) {
      const p = line("“" + (x.name || "A shared model") + "” by " + (x.maker || "a maker") + " is inside your model. The credit goes with it. ", "dim"); p.dataset.use = x.id;
      if (M && M.drop) p.append(button("It is not in it any more", () => { M.drop(x.id); p.remove(); name.focus(); })); body.append(p);
    }
    if (c.old) body.append(line("This takes the place of “" + c.old.name + "”, which was sent back.", "", "m3shOld"));
    body.append(nameL, aboutL, el("label", { for: "m3shCat", text: "Category" }, category), as, whoL, themeL || (keeps ? line("It keeps its place in this week's theme “" + T.title + "”.", "dim", "m3shKeeps") : ""), ownL, licL, safeL, say0("remove", "") ? line(words.remove, "dim", "m3shRemoveWords") : "",
      line("Three AI judges look first, then Syok's review. You will see the result in My shared models.", "dim"), el("div", { class: "r" }, share, button("Cancel", close, false, "m3shNo")), msg);
    name.focus();

    async function send() {
      if (working) return;
      const card = { name: name.value.trim(), about: about.value.trim(), category: category.value };
      if (card.name.length < 2) { say("Give your model a name of at least 2 letters.", "err"); name.focus(); return; }
      if (!card.category) { say("Choose a category.", "err"); category.focus(); return; }
      if (needName && who.value.trim().length < 2) { say("Choose a display name of 2 to 30 letters.", "err"); who.focus(); return; }
      working = true; tick(); document.getElementById("m3shNo").disabled = true; document.getElementById("m3shX").disabled = true; document.getElementById("m3shMine").disabled = true;
      let fileId = "", keep = false;
      try {
        if (needName) { say("Saving your display name…"); await http(API + "/me", json("PUT", { name: who.value.trim(), about: (c.me && c.me.about) || "" })); needName = false; whoL.hidden = true; }
        say("Putting a copy in your own storage…");
        const sha = await sha256(c.glb), safe = card.name.replace(/[^\w -]+/g, "_").slice(0, 40).trim() || "model";
        const up = await http("/v1/store/files?folder=" + encodeURIComponent(FOLDER) + "&name=" + encodeURIComponent(safe + "__" + sha.slice(0, 32) + ".glb"), { method: "PUT", headers: { "Content-Type": "model/gltf-binary" }, body: c.glb });
        fileId = up.file && up.file.id; if (!fileId) throw new Error("Your storage did not confirm the file.");
        say("Sending the card to Syok…");
        const origin = from; let sent = null;
        try {
          sent = await http(API + "/share", json("POST", Object.assign({ fileId }, card, { engine: c.x.engine }, origin ? { parent: origin.id } : {}, nowUses(a.S).length || c.old ? { uses: nowUses(a.S).map((x) => x.id) } : {}, c.old ? { replaces: c.old.id } : {}, enters && enters.checked ? { theme: true } : {}, { consent: { version: Number.isInteger(terms.version) ? terms.version : CONSENT_VERSION, owns: true, licence: true, safety: safety.checked } })));
          keep = true;
        } catch (e) {
          if (e.told) throw e; // a clear "no" from the server
          // No clear answer: the card may have been made. Deleting the file then would break it, so look first.
          let there; try { there = (await http(API + "/mine")).items.some((m) => m.sha256 === sha && m.state !== "removed"); } catch { keep = true; throw new Error("The answer did not arrive, so it is not known whether your model was sent. Look in My shared models before you press Share again."); }
          if (!there) throw e; keep = true;
        }
        if (sent && sent.replaced) { try { await dropCopy(c.old, (await http(API + "/mine")).items || []); } catch { /* the old copy stays in the person's own storage; nothing depends on it */ } }
        working = false; joined = false; c.x.fixes = "";
        const done = frame("Share to the gallery", mineLink());
        done.append(line("✓ Sent. It is waiting for review.", "ok", "m3shDone"), sent && sent.entered ? line("It is entered in this week's theme “" + sent.entered + "”. It shows there once it is approved.", "", "m3shEntered") : sent && sent.notEntered ? line("It was shared, but it is not in the theme. " + sent.notEntered, "err", "m3shEntered") : "", line("Three AI judges look first, then Syok's review. You will see the result in My shared models."), line("The shared copy is in your own storage, in the folder “" + FOLDER + "”. Keep it there while the model is shared.", "dim"));
      } catch (e) {
        let left = "";
        if (fileId && !keep) { try { await del(fileId); } catch { left = " The copy could not be deleted from your storage (folder “" + FOLDER + "”)."; } }
        working = false; tick(); for (const id of ["m3shNo", "m3shX", "m3shMine"]) { const b = document.getElementById(id); if (b) b.disabled = false; }
        if (e.code === "need_name") { needName = true; whoL.hidden = false; who.focus(); }
        if (e.code === "consent") { await look(true); await open({ name: card.name, about: card.about, category: card.category, who: who.value, theme: enters ? enters.checked : undefined }); const m = document.getElementById("m3shMsg"); if (m) { m.textContent = e.message + left; m.className = "msg err"; } return; } // new words: shown again, unticked
        say(e.message + left, "err");
      }
    }
  }
  const sha256 = async (b) => Array.from(new Uint8Array(await crypto.subtle.digest("SHA-256", b)), (x) => x.toString(16).padStart(2, "0")).join("");
  async function del(fileId) { try { await http("/v1/store/files/" + encodeURIComponent(fileId), { method: "DELETE" }); } catch (e) { if (e.status !== 404) throw e; } }

  /** The copy is found by the fingerprint in its name. Another card with the very same file keeps it. */
  async function dropCopy(m, items) {
    if (!m.sha256 || items.some((o) => o.id !== m.id && o.sha256 === m.sha256 && o.state !== "removed")) return;
    for (const f of (await http("/v1/store/files")).files || []) if (f.kind !== "folder" && f.folder === FOLDER && String(f.name).includes("__" + m.sha256.slice(0, 32))) await del(f.id);
  }

  // ---------------------------------------------------------------- My shared models
  const STATES = { pending: "Waiting for review", approved: "In the gallery", returned: "Needs a change", rejected: "Not accepted", blocked: "Blocked", hidden: "Hidden", missing: "File missing", removed: "Removed", retired: "No longer shown in the gallery" };
  async function mine(note) {
    let body = frame("My shared models", button("Share this model", () => open(), false, "m3shBack")), my = turn;
    if (!signedIn()) { body.append(line("Sign in to Syok AI to see your shared models.")); return; }
    body.append(line("Loading…", "dim"));
    let items; try { items = (await http(API + "/mine")).items || []; } catch (e) { if (my === turn) { body.textContent = ""; body.append(line(e.message, "err", "m3shErr"), el("div", { class: "r" }, button("Try again", () => mine()))); } return; }
    if (my !== turn) return; body.textContent = "";
    if (note) body.append(line(note.text, note.cls, "m3shNote"));
    if (!items.length) { body.append(line("You have not shared a model yet.", "dim", "m3shNone")); return; }
    for (const m of items) {
      const text = el("div", null, el("b", { text: m.name }), el("div", { class: "dim", text: (STATES[m.state] || String(m.state)) + (m.state === "approved" ? " · " + (m.stars | 0) + ((m.stars | 0) === 1 ? " star · " : " stars · ") + (m.remixes | 0) + ((m.remixes | 0) === 1 ? " remix" : " remixes") : "") }), m.reason ? el("div", { class: "dim", text: "Reason: " + m.reason }) : null);
      const acts = el("span", null), row = el("div", { class: "it", "data-id": m.id }, text, acts);
      const ask = () => { acts.textContent = ""; const yes = button("Yes, remove", () => remove(m, items, yes, no), true), no = button("Keep", first); yes.dataset.yes = "1"; acts.append(el("span", { class: "dim", text: "Remove it? " }), yes, " ", no); no.focus(); };
      const first = () => { acts.textContent = ""; const G = root.SyokMesh3DGallery; if (m.fix && G && G.fix) acts.append(button("Fix it for me", () => { close(); G.fix(m.id); }, true), " "); acts.append(button("Remove", ask)); };
      if (m.state !== "removed") first();
      body.append(row);
    }
    const own = gallery.status && gallery.status.terms && gallery.status.terms.words && gallery.status.terms.words.remove;
    body.append(line(own || "Copies that people already took stay theirs to use.", "dim"), line("Remove takes the model out of the gallery and deletes the shared copy from your storage.", "dim"));
  }
  async function remove(m, items, yes, no) {
    if (working) return; working = true; yes.disabled = no.disabled = true; let note;
    try {
      await http(API + "/m/" + encodeURIComponent(m.id), { method: "DELETE" });
      note = { text: "✓ “" + m.name + "” was removed.", cls: "ok" };
      try {
        await dropCopy(m, items);
      } catch { note = { text: "“" + m.name + "” was removed from the gallery, but the copy could not be deleted from your storage (folder “" + FOLDER + "”). You can delete it there.", cls: "err" }; }
    } catch (e) { note = { text: "Not removed: " + e.message, cls: "err" }; }
    working = false; if (win) mine(note);
  }

  // The button follows the Studio's screen; nothing is asked of the server until 3D Studio is really shown.
  setInterval(() => {
    const a = api(); if (!a) return; if (a.S.hist) record(a.S);
    const view = document.getElementById("m3View"); if (!view || !view.clientWidth || document.hidden || getComputedStyle(view).visibility === "hidden") return;
    look(); paintButton();
  }, 500);

  root.SyokMesh3DShare = Object.assign({}, pure, { open: () => open(), mine: () => mine(), close, source, info, baseUses, learnUses, credited: async (glb, S) => { await learnUses(S); return creditGlb(glb, nowUses(S)); }, holds: (S, uses) => { const u = usesOf(uses); if (S.hist && u.length) inside.set(S.hist.base, u); }, settle, restored, made, repairing, joining, refresh: () => { paintButton(); return look(true); } /* asks the server again now, e.g. after the gallery is opened */ });
})(typeof window !== "undefined" ? window : globalThis);
