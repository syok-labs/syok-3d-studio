// 🧊 3D Studio "Human head (GNM)": the pure part (app/mesh3d-gnm-core.js) on the REAL GNM data in app/gnm/data. Run: node test/mesh3d-gnm-core.test.cjs
// Pure Node, no browser. The model is in metres and the app in millimetres; the checks below fix that scale, the split into six named
// parts, the determinism of a seed, the head turn / tilt / nod directions, and that the step added to the history is one undoable step.
// (The maths of GNM itself is tested in test/gnm.test.mjs against Google's own Python code.)
const assert = require("assert"), path = require("path"), fs = require("fs");
const ROOT = process.env.M3_ROOT ? path.resolve(process.env.M3_ROOT) : path.join(__dirname, "..");
const APP = path.join(ROOT, "app");
const C = require(path.join(APP, "mesh3d-core.js"));
const G = require(path.join(APP, "mesh3d-gnm-core.js"));
let n = 0, failed = 0;
const t = async (name, fn) => { try { await fn(); n++; console.log(" ✓", name); } catch (e) { if (!process.env.M3_ALL) { console.error(" ✗", name); throw e; } failed++; console.log(" ✗", name, "—", String(e && e.message).split("\n")[0]); } };
const bytes = (a) => Buffer.from(a.buffer, a.byteOffset, a.byteLength).toString("base64");
const dataDir = path.join(APP, "gnm", "data");
const signedVolume = (p) => { let v = 0; for (let i = 0; i < p.idx.length; i += 3) { const a = p.idx[i] * 3, b = p.idx[i + 1] * 3, c = p.idx[i + 2] * 3; const P = p.pos; v += (P[a] * (P[b + 1] * P[c + 2] - P[b + 2] * P[c + 1]) - P[a + 1] * (P[b] * P[c + 2] - P[b + 2] * P[c]) + P[a + 2] * (P[b] * P[c + 1] - P[b + 1] * P[c])) / 6; } return v; };

(async () => {
  const { loadGnmHead, makeRng } = await import(require("url").pathToFileURL(path.join(APP, "gnm", "gnm.mjs")).href);
  const head = await loadGnmHead({ json: async (f) => JSON.parse(fs.readFileSync(path.join(dataDir, f), "utf8")), bytes: async (f) => { const b = fs.readFileSync(path.join(dataDir, f)); return b.buffer.slice(b.byteOffset, b.byteOffset + b.byteLength); } });
  const face = (o) => head.evaluate(G.faceParams(head, makeRng, o));
  
  await t("the panel's choices turn into GNM labels: gender slider, ethnicity, skin colour", () => {
    assert.deepStrictEqual(G.genderWeights(0), { female: 1 }); assert.deepStrictEqual(G.genderWeights(1), { male: 1 });
    assert.deepStrictEqual(G.genderWeights(0.25), { female: 0.75, male: 0.25 }); assert.deepStrictEqual(G.genderWeights(7), { male: 1 }); assert.deepStrictEqual(G.genderWeights(NaN), { female: 0.5, male: 0.5 });
    assert.deepStrictEqual(G.ethnicityWeights("asian"), { asian: 1 }); assert.deepStrictEqual(Object.keys(G.ethnicityWeights("mix")).sort(), ["asian", "black", "middle_eastern", "white"].sort());
    assert.throws(() => G.ethnicityWeights("martian"), /Unknown ethnicity/);
    for (const e of G.ETHNICITIES) assert.ok(head.manifest.samplerLabels.ethnicity.includes(e), e + " is a GNM label");
    assert.strictEqual(G.skinHex({ white: 1 }), G.skinHex({ white: 5 }), "only the proportions count");
    assert.notStrictEqual(G.skinHex({ black: 1 }), G.skinHex({ white: 1 })); assert.ok(/^#[0-9a-f]{6}$/.test(G.skinHex({ asian: 1, black: 1 })));
  });

  await t("the same seed gives byte-identical geometry, another seed another face; the face does not change with the expression", () => {
    const o = { seed: 12345, gender: 0.3, ethnicity: "asian", expression: "happy", strength: 1 };
    const a = face(o), b = face(o), c = face({ ...o, seed: 12346 });
    assert.strictEqual(bytes(a), bytes(b), "same seed, same bytes"); assert.notStrictEqual(bytes(a), bytes(c));
    const p1 = G.faceParams(head, makeRng, o), p2 = G.faceParams(head, makeRng, { ...o, expression: "surprise", strength: 0.5 });
    assert.strictEqual(bytes(p1.identity), bytes(p2.identity), "the expression never changes the face");
    const p3 = G.faceParams(head, makeRng, { ...o, gender: 0.9 }); assert.notStrictEqual(bytes(p1.identity), bytes(p3.identity), "gender changes the face");
    assert.strictEqual(G.faceParams(head, makeRng, { ...o, expression: "neutral" }).expression, null, "neutral = no expression numbers");
    assert.strictEqual(G.faceParams(head, makeRng, { ...o, strength: 0 }).expression, null, "strength 0 = neutral");
    assert.throws(() => G.faceParams(head, makeRng, { ...o, expression: "grumpy" }), /Unknown expression/);
    const full = G.faceParams(head, makeRng, { ...o, strength: 1 }).expression, half = G.faceParams(head, makeRng, { ...o, strength: 0.5 }).expression;
    for (let i = 0; i < full.length; i += 37) assert.ok(Math.abs(half[i] * 2 - full[i]) < 1e-5, "strength scales the expression");
  });

  await t("every one of the 20 expressions changes the face, a stronger one moves it further, and none of them breaks the mesh", () => {
    const base = face({ seed: 7 }); let last = 0;
    for (const l of head.manifest.samplerLabels.expression) {
      const v = face({ seed: 7, expression: l, strength: 1 }); let d = 0; for (let i = 0; i < v.length; i++) { assert.ok(Number.isFinite(v[i])); d = Math.max(d, Math.abs(v[i] - base[i])); }
      assert.ok(d > 5e-5, l + " moves the face by at least 0.05 mm (moved " + (d * 1000).toFixed(3) + " mm)"); assert.ok(d < 0.05, l + " stays under 50 mm");
      last = d;
    }
    const d1 = (() => { const v = face({ seed: 7, expression: "happy", strength: 1.5 }), w = face({ seed: 7, expression: "happy", strength: 0.5 }); let a = 0, b = 0; for (let i = 0; i < v.length; i++) { a = Math.max(a, Math.abs(v[i] - base[i])); b = Math.max(b, Math.abs(w[i] - base[i])); } return [a, b]; })();
    assert.ok(d1[0] > d1[1], "strength 1.5 moves the face further than 0.5"); assert.ok(last > 0);
  });

  await t("head turn, tilt and nod: only the head joint, in the right directions, clamped", () => {
    const r = G.poseRotations(head, { turn: 30, tilt: -10, nod: 5 }), j = head.jointNames.indexOf("head"), d = Math.PI / 180;
    assert.strictEqual(r.length, head.numJoints * 3); assert.ok(Math.abs(r[j * 3] - 5 * d) < 1e-6 && Math.abs(r[j * 3 + 1] - 30 * d) < 1e-6 && Math.abs(r[j * 3 + 2] + 10 * d) < 1e-6);
    for (let i = 0; i < r.length; i++) if (i < j * 3 || i >= j * 3 + 3) assert.strictEqual(r[i], 0, "no other joint moves");
    assert.ok(Math.abs(G.poseRotations(head, { turn: 500 })[j * 3 + 1] - 90 * d) < 1e-6, "clamped at 90°"); assert.strictEqual(G.poseRotations(head, {})[j * 3 + 1], 0);
    const base0 = face({ seed: 3 }); let nk = 0, tk = 0; for (let i = 0; i < head.numVertices; i++) { if (base0[i * 3 + 2] > base0[nk * 3 + 2]) nk = i; if (base0[i * 3 + 1] > base0[tk * 3 + 1]) tk = i; } // the nose tip and the top of the head, followed as the SAME two vertices
    const move = (o, k) => { const v = face({ seed: 3, ...o }); return [0, 1, 2].map((a) => (v[k * 3 + a] - base0[k * 3 + a]) * 1000); };
    const turned = move({ turn: 30 }, nk), nodded = move({ nod: 30 }, nk), nodTop = move({ nod: 30 }, tk), tiltTop = move({ tilt: 30 }, tk);
    assert.ok(turned[0] > 20, "positive turn swings the nose towards +x (moved " + turned[0].toFixed(1) + " mm)"); assert.ok(Math.abs(turned[1]) < 1, "a turn keeps the nose at the same height");
    assert.ok(nodded[1] < -20, "positive nod bows the head: the nose goes down (" + nodded[1].toFixed(1) + " mm)"); assert.ok(nodTop[2] > 20, "…and the top of the head goes forward");
    assert.ok(tiltTop[0] < -20, "positive tilt rolls the top of the head towards -x (" + tiltTop[0].toFixed(1) + " mm)");
    // the neck stays: the lowest vertices do not move when only the head turns
    const base = face({ seed: 3 }), tv = face({ seed: 3, turn: 40 }); let low = 0; for (let i = 1; i < head.numVertices; i++) if (base[i * 3 + 1] < base[low * 3 + 1]) low = i;
    assert.ok(Math.hypot(base[low * 3] - tv[low * 3], base[low * 3 + 2] - tv[low * 3 + 2]) < 0.003, "the neck base stays put (under 3 mm)");
  });

  const verts = face({ seed: 2026, gender: 0.5, ethnicity: "mix", expression: "smile_wide", strength: 1 });
  const parts = G.partsFromGnm(head, verts, { skinColor: G.skinHex(G.ethnicityWeights("mix")) });

  await t("the mesh is split into the six named GNM parts, with every vertex and triangle kept exactly once", () => {
    assert.deepStrictEqual(parts.map((p) => p.name), ["head skin", "left eye", "right eye", "upper teeth and gums", "lower teeth and gums", "tongue"]);
    assert.strictEqual(parts.reduce((s, p) => s + p.idx.length / 3, 0), head.triangles.length / 3, "all 35 324 triangles");
    assert.strictEqual(parts.reduce((s, p) => s + p.pos.length / 3, 0), head.numVertices, "each vertex belongs to exactly one part (17 821 in all)");
    for (const p of parts) { assert.ok(p.pos instanceof Float32Array && p.idx instanceof Uint32Array); for (const i of p.idx) assert.ok(i < p.pos.length / 3); }
    assert.deepStrictEqual(parts.map((p) => p.pos.length / 3), [12466, 771, 771, 1440, 1440, 933], "vertices per part follow GNM's own part ids");
    for (const p of parts) assert.ok(Math.abs(p.opacity - 1) < 1e-9 && p.metal === 0);
  });

  await t("scale: metres become millimetres, the head stands on y = 0 and is centred left-right and front-back", () => {
    assert.strictEqual(G.GNM_SCALE, 1000);
    const box = C.modelBox({ parts });
    let mn = Infinity, mx = -Infinity; for (let i = 1; i < verts.length; i += 3) { mn = Math.min(mn, verts[i]); mx = Math.max(mx, verts[i]); }
    assert.ok(Math.abs(box.size[1] - (mx - mn) * 1000) < 0.01, "height in mm = GNM height in metres × 1000");
    assert.ok(box.size[1] > 300 && box.size[1] < 420, "a head with neck is about 34 cm tall, got " + box.size[1].toFixed(1) + " mm");
    assert.ok(box.size[0] > 100 && box.size[0] < 400 && box.size[2] > 100 && box.size[2] < 400, "width and depth are head-sized: " + box.size.map((v) => v.toFixed(0)).join(" × "));
    assert.ok(Math.abs(box.min[1]) < 1e-3, "lowest point at y = 0"); assert.ok(Math.abs(box.center[0]) < 1e-3 && Math.abs(box.center[2]) < 1e-3, "centred on x and z");
    // distances inside the head are untouched by the shift: the eye-to-eye distance is the GNM one × 1000
    const eye = (p) => C.partBox(p).center, el = eye(parts[1]), er = eye(parts[2]);
    let ml = [0, 0, 0], mr = [0, 0, 0], cl = 0, cr = 0; for (let i = 0; i < head.numVertices; i++) { const k = head.vertexPart[i]; if (k === 1) { cl++; for (let a = 0; a < 3; a++) ml[a] += verts[i * 3 + a]; } if (k === 2) { cr++; for (let a = 0; a < 3; a++) mr[a] += verts[i * 3 + a]; } }
    const gnmDist = Math.hypot(...ml.map((v, a) => v / cl - mr[a] / cr)) * 1000, ourDist = Math.hypot(el[0] - er[0], el[1] - er[1], el[2] - er[2]);
    assert.ok(Math.abs(gnmDist - ourDist) < 0.5, `eye distance ${ourDist.toFixed(2)} mm vs GNM ${gnmDist.toFixed(2)} mm`);
    assert.ok(ourDist > 40 && ourDist < 90, "a believable eye distance (mm): " + ourDist.toFixed(1));
  });

  await t("the triangles face outward: the app's own box and GNM's eyes and face have outward-facing triangles", () => {
    const b = C.boxGeom(10, 10, 10), box = C.newPart("b", b.pos, b.idx); const bv = signedVolume(box);
    assert.ok(bv > 0, "the app's own box has positive signed volume (outward triangles)");
    // an eye is a ball (open at the back, so a "volume" would depend on where the origin is): look at which way each triangle faces instead
    for (const p of [parts[1], parts[2]]) { const c = C.partBox(p).center, P = p.pos; let out = 0, tot = 0; for (let i = 0; i < p.idx.length; i += 3) { const a = p.idx[i] * 3, b2 = p.idx[i + 1] * 3, d = p.idx[i + 2] * 3; const e1 = [P[b2] - P[a], P[b2 + 1] - P[a + 1], P[b2 + 2] - P[a + 2]], e2 = [P[d] - P[a], P[d + 1] - P[a + 1], P[d + 2] - P[a + 2]]; const nx = e1[1] * e2[2] - e1[2] * e2[1], ny = e1[2] * e2[0] - e1[0] * e2[2], nz = e1[0] * e2[1] - e1[1] * e2[0]; const mx = (P[a] + P[b2] + P[d]) / 3 - c[0], my = (P[a + 1] + P[b2 + 1] + P[d + 1]) / 3 - c[1], mz = (P[a + 2] + P[b2 + 2] + P[d + 2]) / 3 - c[2]; tot++; if (nx * mx + ny * my + nz * mz > 0) out++; } assert.ok(out / tot > 0.99, p.name + ": " + (100 * out / tot).toFixed(1) + "% of triangles face outward"); }
    // the skin is one big shell: if its triangles face outward, the sum of (normal · position from the middle of the head) over all triangles is
    // strongly positive (it is 6 × the enclosed volume, up to the small holes at the neck and mouth); inside-out it would be strongly negative
    const sk = parts[0], c0 = C.modelBox({ parts: [sk] }).center, P = sk.pos; let flux = 0, absFlux = 0;
    for (let i = 0; i < sk.idx.length; i += 3) { const a = sk.idx[i] * 3, b2 = sk.idx[i + 1] * 3, d = sk.idx[i + 2] * 3; const e1 = [P[b2] - P[a], P[b2 + 1] - P[a + 1], P[b2 + 2] - P[a + 2]], e2 = [P[d] - P[a], P[d + 1] - P[a + 1], P[d + 2] - P[a + 2]]; const nx = e1[1] * e2[2] - e1[2] * e2[1], ny = e1[2] * e2[0] - e1[0] * e2[2], nz = e1[0] * e2[1] - e1[1] * e2[0]; const f = nx * ((P[a] + P[b2] + P[d]) / 3 - c0[0]) + ny * ((P[a + 1] + P[b2 + 1] + P[d + 1]) / 3 - c0[1]) + nz * ((P[a + 2] + P[b2 + 2] + P[d + 2]) / 3 - c0[2]); flux += f; absFlux += Math.abs(f); }
    assert.ok(flux > 0 && flux / absFlux > 0.8, "the skin faces outward (flux " + (flux / absFlux).toFixed(3) + " of its total)");
  });

  await t("normals: a part's own smooth normals equal GNM's normals wherever the part is not cut off from the rest", () => {
    const nm = head.computeNormals(verts), skin = parts[0];
    // normals of the skin part the way the viewer works them out (area-weighted, per vertex)
    const acc = new Float64Array(skin.pos.length);
    for (let i = 0; i < skin.idx.length; i += 3) { const a = skin.idx[i] * 3, b = skin.idx[i + 1] * 3, c = skin.idx[i + 2] * 3, P = skin.pos; const e1 = [P[b] - P[a], P[b + 1] - P[a + 1], P[b + 2] - P[a + 2]], e2 = [P[c] - P[a], P[c + 1] - P[a + 1], P[c + 2] - P[a + 2]]; const x = e1[1] * e2[2] - e1[2] * e2[1], y = e1[2] * e2[0] - e1[0] * e2[2], z = e1[0] * e2[1] - e1[1] * e2[0]; for (const o of [a, b, c]) { acc[o] += x; acc[o + 1] += y; acc[o + 2] += z; } }
    // which GNM vertex is skin vertex k: skin vertices are numbered in order of first use, so rebuild that map
    const order = [], seen = new Set(); for (let t2 = 0; t2 < head.triangles.length / 3; t2++) { if (head.vertexPart[head.triangles[t2 * 3]] !== 0) continue; for (let c = 0; c < 3; c++) { const v = head.triangles[t2 * 3 + c]; if (!seen.has(v)) { seen.add(v); order.push(v); } } }
    assert.strictEqual(order.length, skin.pos.length / 3);
    // a vertex touching another part would see different triangles: skip those
    const shared = new Set(); for (let t2 = 0; t2 < head.triangles.length / 3; t2++) { const ps = new Set([0, 1, 2].map((c) => head.vertexPart[head.triangles[t2 * 3 + c]])); if (ps.size > 1) for (let c = 0; c < 3; c++) shared.add(head.triangles[t2 * 3 + c]); }
    let compared = 0, worst = 0;
    for (let k = 0; k < order.length; k++) { if (shared.has(order[k])) continue; const l = Math.hypot(acc[k * 3], acc[k * 3 + 1], acc[k * 3 + 2]) || 1e-8; for (let a = 0; a < 3; a++) worst = Math.max(worst, Math.abs(acc[k * 3 + a] / l - nm[order[k] * 3 + a])); compared++; }
    assert.ok(compared > 10000, "compared " + compared + " vertices"); assert.ok(worst < 1e-3, "worst difference " + worst);
  });

  await t("packing: parts survive the trip into the operation and back, bit for bit", () => {
    const packed = G.packParts(parts); assert.strictEqual(packed.length, 6); assert.strictEqual(JSON.parse(JSON.stringify(packed)).length, 6, "JSON-safe");
    assert.ok(packed.every((q) => q.idxBits === 16), "GNM parts have under 65 536 vertices: 16-bit triangles");
    const back = JSON.parse(JSON.stringify(packed)).map(G.unpackPart);
    back.forEach((p, i) => { assert.strictEqual(p.name, parts[i].name); assert.strictEqual(bytes(p.pos), bytes(parts[i].pos)); assert.deepStrictEqual([...p.idx], [...parts[i].idx]); assert.strictEqual(C.rgbToHex(p.color), C.rgbToHex(parts[i].color)); assert.strictEqual(p.rough, parts[i].rough); });
    const big = { name: "big", pos: new Float32Array(70000 * 3), idx: Uint32Array.from([0, 1, 69999]), color: [1, 1, 1], metal: 0, rough: 1 };
    assert.strictEqual(G.packParts([big])[0].idxBits, 32); assert.deepStrictEqual([...G.unpackPart(G.packParts([big])[0]).idx], [0, 1, 69999], "32-bit triangles for a big part");
    const kb = JSON.stringify(packed).length / 1024; console.log("   (one head as an operation: " + kb.toFixed(0) + " KB of JSON)"); assert.ok(kb < 800, "the operation stays under 800 KB");
  });

  await t("the add_parts step: one undo step, beside the model, on the floor, names kept apart, replay is exact", () => {
    const plate = C.boxGeom(120, 4, 120), base = { parts: [C.newPart("base plate", plate.pos, plate.idx)] };
    const op = G.addPartsOp(parts, { name: "head" });
    assert.strictEqual(C.validateOp(op, base), null); assert.deepStrictEqual(C.validateOps([op], base), []);
    const h = C.makeHistory(base); h.apply([op]);
    assert.strictEqual(h.model.parts.length, 7); assert.strictEqual(h.groupCount(), 1, "ONE undo step");
    const m = h.model, before = C.modelBox(base), headBox = C.modelBox({ parts: m.parts.slice(1) });
    assert.ok(Math.abs(headBox.min[1] - before.min[1]) < 1e-3, "on the floor of the model"); assert.ok(headBox.min[0] > before.max[0], "beside the model, not inside it");
    assert.ok(Math.abs(headBox.center[2] - before.center[2]) < 1e-3, "centred front-back on the model");
    assert.ok(Math.abs(headBox.size[1] - C.modelBox({ parts }).size[1]) < 1e-3, "no scaling by the step");
    assert.strictEqual(C.modelBox(base).size[0], 120, "the original is untouched (the step works on a copy)");
    h.undo(); assert.strictEqual(h.model.parts.length, 1, "one Undo removes all six parts"); h.redo(); assert.strictEqual(h.model.parts.length, 7, "one Redo puts them back");
    const h2 = C.makeHistory(base); h2.apply(JSON.parse(JSON.stringify([op]))); assert.strictEqual(bytes(h2.model.parts[1].pos), bytes(m.parts[1].pos), "an edit list saved as JSON and replayed gives the same geometry");
    h.apply([op]); assert.deepStrictEqual(h.model.parts.slice(7).map((p) => p.name), ["head skin 2", "left eye 2", "right eye 2", "upper teeth and gums 2", "lower teeth and gums 2", "tongue 2"], "a second head gets its own names");
    const placed = C.applyOp(base, { ...op, x: 10, y: 20, z: -5 }), pb = C.modelBox({ parts: placed.parts.slice(1) });
    assert.ok(Math.abs(pb.center[0] - 10) < 1e-3 && Math.abs(pb.min[1] - 20) < 1e-3 && Math.abs(pb.center[2] + 5) < 1e-3, "x / y / z put the bottom centre where asked");
  });

  await t("a broken add_parts step is refused with a sentence, and changes nothing", () => {
    const base = { parts: [] }, good = G.addPartsOp(parts.slice(1, 2), {}), clone = () => JSON.parse(JSON.stringify(good));
    const bad = [["no parts", { ...clone(), parts: [] }, /at least one part/], ["not a list", { ...clone(), parts: "x" }, /list/], ["missing pos", (() => { const o = clone(); delete o.parts[0].pos; return o; })(), /name, pos and idx/],
      ["odd idx bits", (() => { const o = clone(); o.parts[0].idxBits = 8; return o; })(), /idxBits/], ["half a point", (() => { const o = clone(); o.parts[0].pos = o.parts[0].pos.slice(0, 20); return o; })(), /whole points|valid/],
      ["outside index", (() => { const o = clone(); const q = G.packParts([{ name: "x", pos: new Float32Array(9), idx: Uint32Array.from([0, 1, 7]), color: [1, 1, 1] }])[0]; o.parts[0].pos = q.pos; o.parts[0].idx = q.idx; return o; })(), /outside/],
      ["NaN point", (() => { const o = clone(); o.parts[0].pos = G.packParts([{ name: "x", pos: Float32Array.from([NaN, 0, 0, 1, 0, 0, 0, 1, 0]), idx: Uint32Array.from([0, 1, 2]), color: [1, 1, 1] }])[0].pos; o.parts[0].idx = G.packParts([{ name: "x", pos: new Float32Array(9), idx: Uint32Array.from([0, 1, 2]), color: [1, 1, 1] }])[0].idx; return o; })(), /not a number/]];
    for (const [name, op, re] of bad) { const e = C.validateOp(op, base); assert.ok(e && re.test(e), name + ": " + e); assert.throws(() => C.applyOp(base, op), re, name); }
    assert.strictEqual(C.validateOp(good, base), null);
  });

  console.log(failed ? `mesh3d-gnm-core: ${failed} FAILED, ${n} passed` : `mesh3d-gnm-core: all ${n} checks passed`);
  process.exit(failed ? 1 : 0);
})().catch((e) => { console.error("FAILED:", e && e.stack || e); process.exit(1); });
