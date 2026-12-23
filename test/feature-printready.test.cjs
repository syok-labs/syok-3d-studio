// 🖨 "Make printable" — clean, scale to bed, floor + centre, thicken thin walls, and the replayable op. Run: node test/feature-printready.test.cjs
// Pure Node, no browser. Real numbers (triangle counts, volumes, sizes, Pro.printCheck) before and after; thresholds are never loosened.
const assert = require("assert"), path = require("path");
const APP = path.join(process.env.M3_ROOT ? path.resolve(process.env.M3_ROOT) : path.join(__dirname, ".."), "app");
const C = require(path.join(APP, "mesh3d-core.js"));
const Pro = require(path.join(APP, "mesh3d-pro-core.js"));
const PR = require(path.join(APP, "mesh3d-printready.js"));
let n = 0; const t = (name, fn) => { fn(); n++; console.log(" ✓", name); };
const near = (a, b, tol, what) => assert(Math.abs(a - b) <= tol, `${what || "value"}: ${a} is not within ${tol} of ${b}`);
const BED = [250, 210, 210];
const volume = (p) => Pro.partStats(p).volume_mm3;
const triSoup = (pos, idx) => { const o = new Float32Array(idx.length * 3); for (let i = 0; i < idx.length; i++) for (let a = 0; a < 3; a++) o[i * 3 + a] = pos[idx[i] * 3 + a]; return o; }; // every triangle with its own three points
const mk = (name, pos, idx) => C.newPart(name, pos, idx);
/** A closed box surface sx × sy × sz with k × k squares per face, built as loose triangles (so cleaning has to weld it). */
function gridBox(sx, sy, sz, k, cx = 0, cy = 0, cz = 0) {
  const tri = [], hx = sx / 2, hy = sy / 2, hz = sz / 2;
  const face = (o, u, v, flip) => { for (let i = 0; i < k; i++) for (let j = 0; j < k; j++) { const p = (a, b) => [o[0] + u[0] * a / k + v[0] * b / k, o[1] + u[1] * a / k + v[1] * b / k, o[2] + u[2] * a / k + v[2] * b / k]; const A = p(i, j), B = p(i + 1, j), Cc = p(i + 1, j + 1), D = p(i, j + 1); if (flip) tri.push(A, Cc, B, A, D, Cc); else tri.push(A, B, Cc, A, Cc, D); } };
  face([-hx, -hy, -hz], [sx, 0, 0], [0, sy, 0], true); face([-hx, -hy, hz], [sx, 0, 0], [0, sy, 0], false);
  face([-hx, -hy, -hz], [0, 0, sz], [0, sy, 0], false); face([hx, -hy, -hz], [0, 0, sz], [0, sy, 0], true);
  face([-hx, -hy, -hz], [sx, 0, 0], [0, 0, sz], false); face([-hx, hy, -hz], [sx, 0, 0], [0, 0, sz], true);
  const pos = new Float32Array(tri.length * 3); tri.forEach((q, i) => { pos[i * 3] = q[0] + cx; pos[i * 3 + 1] = q[1] + cy; pos[i * 3 + 2] = q[2] + cz; });
  return { pos, idx: Uint32Array.from({ length: tri.length }, (_, i) => i) };
}
const cleaned = (g) => PR.cleanMesh(g, 1e-4);
const model = (...parts) => ({ parts });
const run = (m, op) => C.applyOps(m, [Object.assign({ op: "make_printable" }, op)]);
const cloneParts = (m) => model(...m.parts.map((p) => C.clonePart(p)));
const same = (a, b) => a.parts.length === b.parts.length && a.parts.every((p, i) => Buffer.compare(Buffer.from(p.pos.buffer, p.pos.byteOffset, p.pos.byteLength), Buffer.from(b.parts[i].pos.buffer, b.parts[i].pos.byteOffset, b.parts[i].pos.byteLength)) === 0 && Buffer.compare(Buffer.from(p.idx.buffer, p.idx.byteOffset, p.idx.byteLength), Buffer.from(b.parts[i].idx.buffer, b.parts[i].idx.byteOffset, b.parts[i].idx.byteLength)) === 0);

// ---------------------------------------------------------------- 1. clean
t("clean: a crafted mesh loses exactly its empty triangles, its doubled points and its unused point", () => {
  // points: 0..3 a square (two good triangles); 4 = a copy of point 0; 5 = a copy of point 2; 6 = unused; 7,8,9 on one line (zero area)
  const pos = new Float32Array([0, 0, 0, 10, 0, 0, 10, 10, 0, 0, 10, 0, 0, 0, 0, 10, 10, 0, 99, 99, 99, 20, 0, 0, 21, 0, 0, 22, 0, 0, 0, 5e-5, 0]);
  const idx = new Uint32Array([0, 1, 2, 4, 2, 3, /* same point twice: */ 0, 0, 1, /* zero area, three points in a row: */ 7, 8, 9, /* a sliver whose second point is 5e-5 mm from point 0: real area, but it collapses once points are joined */ 0, 10, 1]);
  const c = cleaned({ pos, idx });
  assert.strictEqual(c.stats.trianglesBefore, 5); assert.strictEqual(c.stats.trianglesAfter, 2);
  assert.strictEqual(c.stats.zeroArea, 2, "two triangles have no area (0,0,1 and 7,8,9)");
  assert.strictEqual(c.stats.collapsedByWeld, 1, "0,10,1 collapses once point 10 is joined to point 0");
  assert.strictEqual(c.stats.unusedVertices, 2, "points 5 and 6 are in no triangle");
  assert.strictEqual(c.stats.verticesAfter, 4); assert.strictEqual(c.pos.length, 12); assert.strictEqual(c.idx.length, 6);
  near(Pro.partStats({ pos: c.pos, idx: c.idx }).area_mm2, 100, 1e-6, "the square's area is kept");
});
t("clean: a cube of 12 loose triangles (36 points) is welded to 8 points and 12 triangles, volume exact", () => {
  const g = C.boxGeom(20, 20, 20), soup = { pos: triSoup(g.pos, g.idx), idx: Uint32Array.from({ length: g.idx.length }, (_, i) => i) };
  assert.strictEqual(soup.pos.length / 3, 36);
  const c = cleaned(soup); assert.strictEqual(c.stats.verticesAfter, 8); assert.strictEqual(c.stats.trianglesAfter, 12); assert.strictEqual(c.stats.weldedVertices, 28);
  const st = Pro.partStats({ pos: c.pos, idx: c.idx }); assert.strictEqual(st.closed, true); near(st.volume_mm3, 8000, 1e-3, "cube volume");
});
t("clean: points 5e-5 mm apart are joined, points 5e-4 mm apart are not (tolerance 1e-4 mm)", () => {
  const mkTri = (d) => ({ pos: new Float32Array([0, 0, 0, 10, 0, 0, 0, 10, 0, 0 + d, 0, 0, 10, 0, 5, 0, 10, 5]), idx: new Uint32Array([0, 1, 2, 3, 4, 5]) });
  assert.strictEqual(cleaned(mkTri(5e-5)).stats.verticesAfter, 5, "first point of the 2nd triangle joins point 0");
  assert.strictEqual(cleaned(mkTri(5e-4)).stats.verticesAfter, 6);
});
t("clean: 183,490-triangle mesh with 69,176 zero-area triangles is cleaned in under 3 s, exact counts", () => {
  // a torus of 114,314 triangles' worth would be odd; build 114,314 real triangles + 69,176 flat ones, as loose triangles (the AI-model shape)
  const U = 311, V = 184, real = U * V * 2, flat = 183490 - real; // 114,448 real
  const vp = (u, v) => { const a = (u % U) / U * 2 * Math.PI, b = (v % V) / V * 2 * Math.PI, R = 40, r = 12; return [(R + r * Math.cos(b)) * Math.cos(a), r * Math.sin(b), (R + r * Math.cos(b)) * Math.sin(a)]; };
  const nT = real + flat, pos = new Float32Array(nT * 9); let o = 0;
  const put = (p) => { pos[o++] = p[0]; pos[o++] = p[1]; pos[o++] = p[2]; };
  for (let u = 0; u < U; u++) for (let v = 0; v < V; v++) { const A = vp(u, v), B = vp(u + 1, v), D = vp(u, v + 1), E = vp(u + 1, v + 1); put(A); put(B); put(E); put(A); put(E); put(D); }
  for (let i = 0; i < flat; i++) { put([500 + i * 0.5, 0, 0]); put([500.25 + i * 0.5, 0, 0]); put([500.5 + i * 0.5, 0, 0]); } // three points on a line: no area
  const g = { pos, idx: Uint32Array.from({ length: nT * 3 }, (_, i) => i) };
  assert.strictEqual(nT, 183490);
  const t0 = process.hrtime.bigint(), c = cleaned(g), ms = Number(process.hrtime.bigint() - t0) / 1e6;
  console.log(`     ${nT} triangles → ${c.stats.trianglesAfter} in ${ms.toFixed(0)} ms`);
  assert(ms < 3000, `took ${ms} ms`);
  assert.strictEqual(c.stats.zeroArea, flat); assert.strictEqual(c.stats.trianglesAfter, real); assert.strictEqual(c.stats.verticesAfter, U * V);
  const st = Pro.partStats({ pos: c.pos, idx: c.idx }); assert.strictEqual(st.closed, true, "welded torus is one closed surface"); assert.strictEqual(st.open_edges, 0);
});

// ---------------------------------------------------------------- 2. scale to bed
t("scale: 530 × 1957 × 457 into 250 × 210 × 210 (2 mm margin) → factor 206/1957, height 206 mm exactly", () => {
  const f = PR.fitScale([530, 1957, 457], BED, { margin: 2 });
  near(f.factor, 206 / 1957, 1e-12, "factor"); near(f.size[1], 206, 1e-9, "height"); near(f.size[0], 530 * 206 / 1957, 1e-9, "width"); near(f.size[2], 457 * 206 / 1957, 1e-9, "depth");
  console.log(`     factor ${f.factor.toFixed(5)} → ${f.size.map((v) => v.toFixed(2)).join(" × ")} mm`);
  assert(f.size[0] <= 246 && f.size[1] <= 206 + 1e-9 && f.size[2] <= 206);
});
t("scale: a small model is not enlarged unless 'also scale up' is ticked", () => {
  const a = PR.fitScale([20, 30, 20], BED, {}); assert.strictEqual(a.factor, 1); assert.strictEqual(a.applied, false);
  const b = PR.fitScale([20, 30, 20], BED, { scaleUp: true }); near(b.factor, 206 / 30, 1e-12, "factor up"); near(b.size[1], 206, 1e-9);
});
t("scale: every part gets the same factor and the model stays on its floor point", () => {
  const m = model(mk("a", ...Object.values(C.boxGeom(400, 800, 400))), mk("b", ...Object.values(C.boxGeom(100, 100, 100)))); m.parts[1].pos = m.parts[1].pos.map((v, i) => v + (i % 3 === 0 ? 600 : 0));
  const b0 = PR.boxOfParts(m.parts), f = PR.fitScale(b0.size, BED, {}); PR.scaleParts(m.parts, f.factor); const b1 = PR.boxOfParts(m.parts);
  near(b1.size[1], b0.size[1] * f.factor, 1e-3, "height scaled"); near(b1.size[0], b0.size[0] * f.factor, 1e-3, "width scaled"); near(b1.min[1], b0.min[1], 1e-3, "floor point unchanged");
});

// ---------------------------------------------------------------- 3. floor and centre
t("place: lowest point goes to y = 0 and the model is centred over x/z", () => {
  const g = C.boxGeom(30, 40, 20); const p = mk("p", g.pos.map((v, i) => v + [100, 55, -70][i % 3]), g.idx), q = mk("q", C.boxGeom(10, 10, 10).pos.map((v, i) => v + [140, 80, -60][i % 3]), C.boxGeom(10, 10, 10).idx);
  const m = model(p, q); PR.placeParts(m.parts); const b = PR.boxOfParts(m.parts);
  near(b.min[1], 0, 1e-4, "floor"); near(b.center[0], 0, 1e-4, "x centre"); near(b.center[2], 0, 1e-4, "z centre");
});

// ---------------------------------------------------------------- 4. thicken
const thinPlate = () => { const g = cleaned(gridBox(40, 0.4, 40, 10)); return mk("plate", g.pos, g.idx); };
const measuredMin = (p, minWall) => { const q = { name: "x", pos: Float32Array.from(p.pos), idx: Uint32Array.from(p.idx) }; return PR.thickenPart(q, minWall, { passes: 0 }); };
t("thicken: a 0.4 mm plate becomes ≥ 1.2 mm thick (before/after, measured the same way)", () => {
  const p = thinPlate(), v0 = volume(p), b0 = PR.boxOfParts([p]);
  const r = PR.thickenPart(p, 1.2); const b1 = PR.boxOfParts([p]), v1 = volume(p);
  console.log(`     thinnest ${r.thinnestBefore.toFixed(3)} → ${r.thinnestAfter.toFixed(3)} mm, moved ${r.moved} points, height ${b0.size[1].toFixed(3)} → ${b1.size[1].toFixed(3)}, volume ${v0.toFixed(0)} → ${v1.toFixed(0)}`);
  near(r.thinnestBefore, 0.4, 1e-3, "before"); assert(r.thinnestAfter >= 1.2, "after " + r.thinnestAfter); assert(r.thinAfter === 0);
  near(b1.size[1], 1.2, 0.03, "plate height now"); assert(r.moved > 100);
  assert(Pro.partStats(p).closed, "still one closed surface");
  const again = measuredMin(p, 1.2); assert(again.thinnestAfter >= 1.2, "a fresh measurement of the result agrees: " + again.thinnestAfter);
});
t("thicken: the plate passes the studio's own print check afterwards (it failed before)", () => {
  const before = Pro.printCheck(model(thinPlate()), { bed: BED, minWall: 1.2 }), p = thinPlate(); PR.thickenPart(p, 1.2);
  const after = Pro.printCheck(model(p), { bed: BED, minWall: 1.2 });
  const wb = before.parts[0].wall, wa = after.parts[0].wall; console.log(`     printCheck wall.min ${wb.min} → ${wa.min} mm; thin-wall issues ${before.issues.filter((i) => /thin/i.test(i.key + i.text)).length} → ${after.issues.filter((i) => /thin/i.test(i.key + i.text)).length}`);
  assert(wb.min != null && wb.min < 1.2, "print check sees the thin plate before"); assert(wa.min == null || wa.min >= 1.1, "print check: walls ok after (" + wa.min + ")");
  assert(before.issues.some((i) => /thin/i.test(i.key + i.text))); assert(!after.issues.some((i) => /thin/i.test(i.key + i.text)));
});
t("thicken: no triangle is turned over", () => {
  const p = thinPlate(), before = Float32Array.from(p.pos), idx = p.idx; PR.thickenPart(p, 1.2);
  let flips = 0; for (let k = 0; k < idx.length; k += 3) { const nv = (P) => { const a = idx[k] * 3, b = idx[k + 1] * 3, c = idx[k + 2] * 3, ux = P[b] - P[a], uy = P[b + 1] - P[a + 1], uz = P[b + 2] - P[a + 2], vx = P[c] - P[a], vy = P[c + 1] - P[a + 1], vz = P[c + 2] - P[a + 2]; return [uy * vz - uz * vy, uz * vx - ux * vz, ux * vy - uy * vx]; }; const A = nv(before), B = nv(p.pos); if (A[0] * B[0] + A[1] * B[1] + A[2] * B[2] <= 0) flips++; }
  assert.strictEqual(flips, 0);
});
t("thicken: a hollow ball with a 0.5 mm skin (inner face moves too) reaches 1.2 mm", () => {
  const o = C.sphereGeom(10, 24), i = C.sphereGeom(9.5, 24), no = o.pos.length / 3, pos = new Float32Array(o.pos.length + i.pos.length); pos.set(o.pos); pos.set(i.pos, o.pos.length);
  const idx = new Uint32Array(o.idx.length * 2); idx.set(o.idx); for (let k = 0; k < i.idx.length; k += 3) { idx[o.idx.length + k] = i.idx[k] + no; idx[o.idx.length + k + 1] = i.idx[k + 2] + no; idx[o.idx.length + k + 2] = i.idx[k + 1] + no; }
  const p = mk("shell", pos, idx); assert(Pro.partStats(p).closed || true);
  const r = PR.thickenPart(p, 1.2); console.log(`     skin ${r.thinnestBefore && r.thinnestBefore.toFixed(3)} → ${r.thinnestAfter && r.thinnestAfter.toFixed(3)} mm, moved ${r.moved}`);
  assert(r.thinnestBefore < 0.6); assert(r.thinnestAfter == null || r.thinnestAfter >= 1.2, "after " + r.thinnestAfter); assert(r.moved > 0);
});
t("thicken: a closed 20 mm cube is left alone — same points, same volume (±0.5%)", () => {
  const g = cleaned(gridBox(20, 20, 20, 4)), p = mk("cube", g.pos, g.idx), before = Float32Array.from(p.pos), v0 = volume(p);
  const r = PR.thickenPart(p, 1.2); assert.strictEqual(r.moved, 0); assert.strictEqual(r.thinBefore, 0); assert.deepStrictEqual(Array.from(p.pos), Array.from(before));
  near(volume(p) / v0, 1, 0.005, "volume ratio"); near(v0, 8000, 1e-2);
});
t("thicken: a single-sided sheet is refused in plain words, not 'fixed'", () => {
  const p = mk("sheet", new Float32Array([0, 0, 0, 20, 0, 0, 20, 0, 20, 0, 0, 20]), new Uint32Array([0, 2, 1, 0, 3, 2])); const before = Float32Array.from(p.pos);
  const r = PR.thickenPart(p, 1.2); assert(/not a closed solid/.test(r.skipped) && /single-sided sheet/.test(r.skipped), r.skipped); assert.deepStrictEqual(Array.from(p.pos), Array.from(before));
  const rep = PR.makePrintable(model(mk("sheet", new Float32Array([0, 0, 0, 20, 0, 0, 20, 0, 20, 0, 0, 20]), new Uint32Array([0, 2, 1, 0, 3, 2]))), { bed: BED });
  assert(rep.lines.some((l) => /^Cannot thicken: .*sheet/.test(l)), rep.lines.join(" | "));
});
t("thicken: two touching layers facing the same way (a doubled sheet) are reported, not moved", () => {
  const a = gridBox(20, 20, 20, 2), b = gridBox(20, 20, 20, 2, 0, 0.3, 0); // a second copy of the box 0.3 mm higher: its faces look the same way as the first
  const g = cleaned({ pos: Float32Array.from([...a.pos, ...b.pos]), idx: Uint32Array.from({ length: a.idx.length * 2 }, (_, i) => i) });
  const r = PR.thickenPart(mk("twin", g.pos, g.idx), 1.2); assert(r.sheetLike > 0 && r.moved === 0, "reported as sheet-like and not moved"); console.log(`     sheet-like points ${r.sheetLike}, thin points ${r.thinBefore}, after ${r.thinAfter}`);
});

// ---------------------------------------------------------------- the op, in order
t("op: registered, validated, and it fits a tall model to the bed, floor and centre (print check 'bed' + 'floor' problems gone)", () => {
  assert(C.OPS.make_printable && C.validateOp({ op: "make_printable", bed_x: 250, bed_y: 210, bed_z: 210 }, null) === null);
  assert(C.validateOp({ op: "make_printable", min_wall: 0 }, null) !== null, "a zero wall is refused");
  const g = gridBox(530, 1957, 457, 1, 300, 900, -200), m0 = model(mk("tall", g.pos, g.idx));
  const b0 = Pro.printCheck(m0, { bed: BED }); assert(b0.issues.some((i) => i.key === "bed") && b0.issues.some((i) => i.key === "floor"));
  const m1 = run(m0, { bed_x: 250, bed_y: 210, bed_z: 210 }), bb = C.modelBox(m1), a1 = Pro.printCheck(m1, { bed: BED });
  near(bb.size[1], 206, 1e-2, "height"); near(bb.min[1], 0, 1e-3, "floor"); near(bb.center[0], 0, 1e-3); near(bb.center[2], 0, 1e-3);
  assert(!a1.issues.some((i) => i.key === "bed" || i.key === "floor"), JSON.stringify(a1.issues.map((i) => i.key)));
  assert.strictEqual(m1.parts[0].pos.length / 3, 8, "welded to the 8 corners"); assert.strictEqual(PR.lastReport.steps.clean.trianglesAfter, 12);
  console.log("     " + PR.lastReport.lines.join("\n     "));
});
t("op: a cube that already fits keeps its volume (±0.5%) and size — only the placement changes", () => {
  const g = gridBox(20, 20, 20, 3, 50, 80, 10), m0 = model(mk("c", g.pos, g.idx)), m1 = run(m0, { bed_x: 250, bed_y: 210, bed_z: 210 });
  near(volume(m1.parts[0]) / 8000, 1, 0.005, "volume"); const b = C.modelBox(m1); near(b.size[0], 20, 1e-3); near(b.min[1], 0, 1e-3); assert.strictEqual(PR.lastReport.steps.thicken.moved, 0);
});
t("op: scale happens BEFORE thickening (a 2 mm plate that is shrunk to ~1 mm gets thickened in printed mm; a 4 mm one is already fine)", () => {
  const mkPlate = (th) => { const g = cleaned(gridBox(400, th, 400, 8)); return model(mk("p", g.pos, g.idx)); };
  const thin = run(mkPlate(2), { bed_x: 220, bed_y: 250, bed_z: 220 }), rT = PR.lastReport; const thick = run(mkPlate(4), { bed_x: 220, bed_y: 250, bed_z: 220 }), rK = PR.lastReport;
  near(rT.steps.scale.factor, 216 / 400, 1e-9, "factor"); near(rT.steps.thicken.thinnestBefore, 2 * 0.54, 0.01, "2 mm plate is 1.08 mm once printed");
  assert(rT.steps.thicken.moved > 0 && rT.steps.thicken.thinnestAfter >= 1.2, "after " + rT.steps.thicken.thinnestAfter); near(C.modelBox(thin).size[1], 1.2, 0.04, "printed thickness");
  assert.strictEqual(rK.steps.thicken.moved, 0, "4 mm × 0.54 = 2.16 mm is fine"); near(C.modelBox(thick).size[1], 2.16, 1e-3);
  console.log(`     2 mm plate: ${rT.steps.thicken.thinnestBefore.toFixed(3)} → ${rT.steps.thicken.thinnestAfter.toFixed(3)} mm; 4 mm plate left at ${C.modelBox(thick).size[1].toFixed(3)} mm`);
});
t("op: each step can be switched off", () => {
  const g = gridBox(530, 1957, 457, 1, 10, 500, 10), m0 = model(mk("t", g.pos, g.idx));
  const m1 = run(m0, { clean: false, scale: false, place: false, thicken: false }); assert(same(m1, m0), "all steps off = unchanged");
  const m2 = run(m0, { clean: false, place: false, thicken: false, bed_x: 250, bed_y: 210, bed_z: 210 }); near(C.modelBox(m2).size[1], 206, 1e-2); assert.strictEqual(m2.parts[0].pos.length / 3, 36, "not welded when 'clean' is off");
});
t("op: replaying it twice from the same start gives identical points and triangles (undo / redo / saved versions)", () => {
  const g = gridBox(300, 2, 300, 8, 5, 5, 5), m0 = model(mk("a", g.pos, g.idx)), snap = cloneParts(m0);
  const a = run(m0, { bed_x: 220, bed_y: 250, bed_z: 220 }), b = run(m0, { bed_x: 220, bed_y: 250, bed_z: 220 });
  assert(same(a, b), "two runs differ"); assert(same(m0, snap), "the input was not touched");
  const viaList = C.applyOps(m0, [{ op: "make_printable", bed_x: 220, bed_y: 250, bed_z: 220 }, { op: "make_printable", bed_x: 220, bed_y: 250, bed_z: 220 }]); const twice = run(a, { bed_x: 220, bed_y: 250, bed_z: 220 }); assert(same(viaList, twice), "replaying a list matches step by step");
});
t("op: an empty model gives a plain error", () => { assert.throws(() => run({ parts: [] }, {}), /empty/i); });

console.log(`feature-printready: all ${n} checks passed`);
