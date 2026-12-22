// Tests for the JS port of GNM Head. Run:  node --test test/gnm.test.mjs
// golden.json holds output of Google's own Python code (see tools/make_golden.py).
import test from "node:test";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { fileURLToPath } from "node:url";
import path from "node:path";
import { loadGnmHead, makeRng } from "../app/gnm/gnm.mjs";

const here = path.dirname(fileURLToPath(import.meta.url));
const dataDir = path.join(here, "..", "app", "gnm", "data");
const golden = JSON.parse(await readFile(path.join(here, "golden.json"), "utf8"));
const head = await loadGnmHead({
  json: async (n) => JSON.parse(await readFile(path.join(dataDir, n), "utf8")),
  bytes: async (n) => {
    const b = await readFile(path.join(dataDir, n));
    return b.buffer.slice(b.byteOffset, b.byteOffset + b.byteLength);
  },
});

// Limits, fixed before looking at results. Metres.
const PORT_TOL = 1e-5; // JS vs Google's code on the SAME rounded weights (checks the port): 0.01 mm
// vs original weights (checks the rounding). The neutral face holds no rounded data, so its only
// difference is the measuring floor: golden.json keeps 7 decimals (1e-7 m) and the JS output is float32.
const ROUNDING_TOL = { neutral: 2e-7, mixed: 3e-4, sampled: 3e-4, extreme: 1e-3 };

function maxAbsDiff(flatJs, step, ref) {
  let m = 0;
  for (let k = 0; k < ref.length; k++) {
    const v = k * step;
    for (let c = 0; c < 3; c++) m = Math.max(m, Math.abs(flatJs[v * 3 + c] - ref[k][c]));
  }
  return m;
}

test("model has the documented sizes", () => {
  assert.equal(head.numVertices, 17821);
  assert.equal(head.numJoints, 4);
  assert.equal(head.identityDim, 253);
  assert.equal(head.expressionDim, 383);
  assert.equal(head.triangles.length, 35324 * 3);
  assert.deepEqual(head.jointNames, ["neck", "head", "left_eye", "right_eye"]);
  assert.equal(head.manifest.units, "metres");
});

for (const c of golden.cases) {
  test(`mesh matches Google's code: ${c.name}`, () => {
    const verts = head.evaluate({
      identity: Float32Array.from(c.identity),
      expression: Float32Array.from(c.expression),
      rotations: Float32Array.from(c.rotations.flat()),
      translation: c.translation,
    });
    const portErr = maxAbsDiff(verts, c.step, c.ref_deq);
    assert.ok(portErr <= PORT_TOL, `port error ${(portErr * 1000).toFixed(5)} mm > ${PORT_TOL * 1000} mm`);
    const roundErr = maxAbsDiff(verts, c.step, c.ref_orig);
    assert.ok(roundErr <= ROUNDING_TOL[c.name], `rounding error ${(roundErr * 1000).toFixed(4)} mm > ${ROUNDING_TOL[c.name] * 1000} mm`);
    // normals
    const normals = head.computeNormals(verts);
    let nErr = 0;
    for (let k = 0; k < c.normals_deq.length; k++) for (let a = 0; a < 3; a++) nErr = Math.max(nErr, Math.abs(normals[k * c.step * 3 + a] - c.normals_deq[k][a]));
    assert.ok(nErr <= 1e-3, `normal error ${nErr}`);
    // whole-mesh bounding box
    const [lo, hi] = c.full_bbox_deq;
    for (let a = 0; a < 3; a++) {
      let mn = Infinity, mx = -Infinity;
      for (let v = 0; v < head.numVertices; v++) { const x = verts[v * 3 + a]; if (x < mn) mn = x; if (x > mx) mx = x; }
      assert.ok(Math.abs(mn - lo[a]) <= 1e-4 && Math.abs(mx - hi[a]) <= 1e-4, `bbox axis ${a}: ${mn},${mx} vs ${lo[a]},${hi[a]}`);
    }
  });
}

test("decoder networks match Google's code", () => {
  for (const d of golden.decoders) {
    const out = head.decode(d.kind, Float32Array.from(d.z), Float32Array.from(d.cond));
    assert.equal(out.length, d.out.length);
    let m = 0;
    for (let i = 0; i < out.length; i++) m = Math.max(m, Math.abs(out[i] - d.out[i]));
    assert.ok(m <= 1e-4, `${d.kind} decoder max diff ${m}`);
  }
});

test("samplers return the right sizes and are repeatable", () => {
  const a = head.sampleIdentity("female", "asian", makeRng(7));
  const b = head.sampleIdentity("female", "asian", makeRng(7));
  const c = head.sampleIdentity({ male: 0.5, female: 0.5 }, { white: 1 }, makeRng(7));
  assert.equal(a.length, 253);
  assert.deepEqual(Array.from(a), Array.from(b));
  assert.notDeepEqual(Array.from(a), Array.from(c));
  const e = head.sampleExpression("happy", makeRng(3));
  const f = head.blendExpressions({ happy: 0.5, surprise: 0.5 }, makeRng(3));
  assert.equal(e.length, 383);
  assert.equal(f.length, 383);
  assert.throws(() => head.sampleExpression("nope"), /Unknown expression/);
  assert.throws(() => head.sampleIdentity("x", "asian"), /Unknown gender/);
  assert.throws(() => head.blendExpressions({ happy: -1 }), /negative/);
});

test("a sampled face has a head-sized bounding box and finite numbers", () => {
  const id = head.sampleIdentity("male", "white", makeRng(11));
  const ex = head.sampleExpression("smile_wide", makeRng(5));
  const v = head.evaluate({ identity: id, expression: ex });
  let minX = Infinity, maxX = -Infinity, minY = Infinity, maxY = -Infinity;
  for (let i = 0; i < head.numVertices; i++) { minX = Math.min(minX, v[i * 3]); maxX = Math.max(maxX, v[i * 3]); minY = Math.min(minY, v[i * 3 + 1]); maxY = Math.max(maxY, v[i * 3 + 1]); }
  assert.ok(maxX - minX > 0.12 && maxX - minX < 0.35, `head width ${maxX - minX} m`);
  assert.ok(maxY - minY > 0.2 && maxY - minY < 0.5, `head height ${maxY - minY} m`);
  for (const bad of v) assert.ok(Number.isFinite(bad));
});

test("parts: every triangle belongs to a named part and skin has most of them", () => {
  const all = head.trianglesForParts(head.parts);
  assert.equal(all.length, head.triangles.length);
  const skin = head.trianglesForParts(["skin"]);
  assert.ok(skin.length > head.triangles.length * 0.5);
  assert.throws(() => head.trianglesForParts(["hair"]), /Unknown part/);
});

test("input checks", () => {
  assert.throws(() => head.evaluate({ identity: new Float32Array(3) }), /identity must have 253/);
  assert.throws(() => head.evaluate({ expression: new Float32Array(3) }), /expression must have 383/);
  assert.throws(() => head.evaluate({ rotations: new Float32Array(3) }), /rotations must have 12/);
});

test("speed is usable for live sliders (reported, loose bound)", () => {
  const id = head.sampleIdentity("female", "black", makeRng(2));
  const ex = head.sampleExpression("surprise", makeRng(2));
  const rot = new Float32Array([0.1, 0, 0, 0.2, 0.1, 0, 0, 0, 0, 0, 0, 0]);
  head.evaluate({ identity: id, expression: ex, rotations: rot });
  const t0 = performance.now();
  const N = 5;
  for (let i = 0; i < N; i++) head.evaluate({ identity: id, expression: ex, rotations: rot });
  const ms = (performance.now() - t0) / N;
  console.log(`# evaluate: ${ms.toFixed(1)} ms per mesh (node, full identity + expression + pose)`);
  assert.ok(ms < 500, `too slow: ${ms} ms`);
});
