// GNM Head for the browser: a JavaScript port of Google's GNM Head (v4.0).
//
// Derived from https://github.com/google/GNM (Apache License 2.0, Copyright 2026
// Google LLC). The maths follows gnm/shape/gnm_common.py and gnm_xnp.py:
//   bind pose  = template + sum(identity_i * identityBasis_i) + sum(expr_j * exprBasis_j)
//   joints     = jointTemplate + sum(identity_i * jointIdentityBasis_i)
//   correctives= (rotationMatrices - I) @ poseRegressor          (added to bind pose)
//   posed      = linear blend skinning over 4 joints (neck, head, left eye, right eye)
// Only the head model is ported. Rotation frame is world-aligned (Google's default).
// No network access happens here except loading the data files you point it at.
//
// Usage (browser):
//   import { loadGnmHead } from "./gnm/gnm.mjs";
//   const head = await loadGnmHead("./gnm/data/");
//   const verts = head.evaluate({ identity, expression, rotations, translation });
//   const normals = head.computeNormals(verts);

const EPSILON = 1e-8; // same as gnm_common._EPSILON
const FILES = ["core", "identity", "expression", "pose", "sampler"];

// ---------- float16 decoding ----------
let HALF_TABLE = null;
function halfTable() {
  if (HALF_TABLE) return HALF_TABLE;
  const t = new Float32Array(65536);
  for (let h = 0; h < 65536; h++) {
    const sign = h & 0x8000 ? -1 : 1;
    const exp = (h >> 10) & 0x1f;
    const man = h & 0x3ff;
    let v;
    if (exp === 0) v = man * 2 ** -24; // subnormal
    else if (exp === 31) v = man ? NaN : Infinity;
    else v = (1 + man / 1024) * 2 ** (exp - 15);
    t[h] = sign * v;
  }
  HALF_TABLE = t;
  return t;
}

// ---------- random numbers (for the semantic samplers) ----------
export function makeRng(seed = 1) {
  let a = seed >>> 0;
  const uniform = () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
  const normal = () => {
    const u = Math.max(uniform(), 1e-12);
    const v = uniform();
    return Math.sqrt(-2 * Math.log(u)) * Math.cos(2 * Math.PI * v);
  };
  return { uniform, normal };
}

// ---------- loading ----------
// source: a base URL/folder string ("./gnm/data/") or an object with
//   { json(name) -> Promise<object>, bytes(name) -> Promise<ArrayBuffer> }.
export async function loadGnmHead(source = "./data/", options = {}) {
  const io = typeof source === "string" ? urlSource(source, options.fetch) : source;
  const manifest = await io.json("gnm-head.json");
  if (manifest.format !== "syok-gnm-head/1") throw new Error("Unknown GNM data format: " + manifest.format);
  const buffers = {};
  await Promise.all(
    FILES.map(async (k) => {
      const buf = await io.bytes(manifest.files[k].name);
      const expected = Object.values(manifest.files[k].sections).reduce((m, s) => Math.max(m, s.offset + s.bytes), 0);
      if (buf.byteLength < expected) throw new Error(`GNM file ${manifest.files[k].name} is too short (${buf.byteLength} < ${expected})`);
      buffers[k] = buf;
    })
  );
  return new GnmHead(manifest, buffers);
}

function urlSource(base, fetchFn) {
  const f = fetchFn || globalThis.fetch.bind(globalThis);
  const join = (n) => (base.endsWith("/") ? base : base + "/") + n;
  const get = async (n) => {
    const r = await f(join(n));
    if (!r.ok) throw new Error(`GNM: could not load ${n} (${r.status})`);
    return r;
  };
  return {
    json: async (n) => (await get(n)).json(),
    bytes: async (n) => (await get(n)).arrayBuffer(),
  };
}

const DTYPES = { float32: Float32Array, int32: Int32Array, uint16: Uint16Array, uint8: Uint8Array, int8: Int8Array, float16: Uint16Array };

function section(manifest, buffers, file, name) {
  const s = manifest.files[file].sections[name];
  const C = DTYPES[s.dtype];
  return new C(buffers[file], s.offset, s.bytes / C.BYTES_PER_ELEMENT);
}

// ---------- the model ----------
export class GnmHead {
  constructor(manifest, buffers) {
    this.manifest = manifest;
    this.numVertices = manifest.numVertices;
    this.numJoints = manifest.numJoints;
    this.identityDim = manifest.identityDim;
    this.expressionDim = manifest.expressionDim;
    this.identityNames = manifest.identityNames;
    this.expressionNames = manifest.expressionNames;
    this.jointNames = manifest.jointNames;
    this.parts = manifest.parts;
    const m = manifest;
    this.template = section(m, buffers, "core", "template");
    this.jointTemplate = section(m, buffers, "core", "jointTemplate");
    this.jointIdentity = section(m, buffers, "core", "jointIdentity");
    this.skinning = section(m, buffers, "core", "skinning");
    this.parents = section(m, buffers, "core", "parents");
    this.triangles = section(m, buffers, "core", "triangles");
    this.vertexPart = section(m, buffers, "core", "part");
    this._identity = section(m, buffers, "identity", "identity");
    this._identityScale = Float32Array.from(m.identityScale);
    this._exprIdx = section(m, buffers, "expression", "indices");
    this._exprVal = section(m, buffers, "expression", "values");
    this._exprStart = new Int32Array(m.expressionDim + 1);
    for (let c = 0; c < m.expressionDim; c++) this._exprStart[c + 1] = this._exprStart[c] + m.expressionNnz[c];
    this._pose = section(m, buffers, "pose", "regressor");
    this._samplerBuf = buffers.sampler;
    this._decoders = {};
    for (const kind of ["identity", "expression"]) {
      const d = m.sampler[kind];
      this._decoders[kind] = {
        latentDim: d.latentDim,
        conditionDim: d.conditionDim,
        layers: d.layers.map((l) => ({
          kernel: section(m, buffers, "sampler", l.kernel),
          bias: section(m, buffers, "sampler", l.bias),
          activation: l.activation,
          inDim: m.files.sampler.sections[l.kernel].shape[0],
          outDim: m.files.sampler.sections[l.kernel].shape[1],
        })),
      };
    }
  }

  zeroParams() {
    return {
      identity: new Float32Array(this.identityDim),
      expression: new Float32Array(this.expressionDim),
      rotations: new Float32Array(this.numJoints * 3),
      translation: new Float32Array(3),
    };
  }

  // Posed mesh, Float32Array(V*3), metres. Missing params default to zeros.
  // rotations: J*3 axis-angle (neck, head, left_eye, right_eye); translation: 3.
  evaluate(params = {}, out = null) {
    const V = this.numVertices, J = this.numJoints, N = V * 3;
    const identity = params.identity || null;
    const expression = params.expression || null;
    const rotations = params.rotations || new Float32Array(J * 3);
    const translation = params.translation || [0, 0, 0];
    if (identity && identity.length !== this.identityDim) throw new Error(`identity must have ${this.identityDim} values`);
    if (expression && expression.length !== this.expressionDim) throw new Error(`expression must have ${this.expressionDim} values`);
    if (rotations.length !== J * 3) throw new Error(`rotations must have ${J * 3} values`);
    if (translation.length !== 3) throw new Error("translation must have 3 values");

    // 1. bind pose vertices
    const acc = new Float64Array(N);
    for (let i = 0; i < N; i++) acc[i] = this.template[i];
    if (identity) {
      const q = this._identity, sc = this._identityScale;
      for (let c = 0; c < this.identityDim; c++) {
        const coef = identity[c];
        if (coef === 0) continue;
        const s = coef * sc[c], base = c * N;
        for (let i = 0; i < N; i++) acc[i] += s * q[base + i];
      }
    }
    if (expression) {
      const H = halfTable(), idx = this._exprIdx, val = this._exprVal, start = this._exprStart;
      for (let c = 0; c < this.expressionDim; c++) {
        const coef = expression[c];
        if (coef === 0) continue;
        for (let p = start[c], e = start[c + 1]; p < e; p++) {
          const o = idx[p] * 3, q3 = p * 3;
          acc[o] += coef * H[val[q3]];
          acc[o + 1] += coef * H[val[q3 + 1]];
          acc[o + 2] += coef * H[val[q3 + 2]];
        }
      }
    }

    // 2. bind pose joints
    const joints = new Float64Array(J * 3);
    for (let i = 0; i < J * 3; i++) joints[i] = this.jointTemplate[i];
    if (identity) {
      for (let c = 0; c < this.identityDim; c++) {
        const coef = identity[c];
        if (coef === 0) continue;
        const base = c * J * 3;
        for (let i = 0; i < J * 3; i++) joints[i] += coef * this.jointIdentity[base + i];
      }
    }

    // 3. rotation matrices from axis-angle
    const R = new Float64Array(J * 9);
    for (let j = 0; j < J; j++) axisAngleToMatrix(rotations[j * 3], rotations[j * 3 + 1], rotations[j * 3 + 2], R, j * 9);

    // 4. pose correctives (features = R - I, flattened per joint)
    {
      const H = halfTable(), reg = this._pose;
      for (let j = 0; j < J; j++) {
        for (let k = 0; k < 9; k++) {
          const f = j * 9 + k;
          const feat = R[f] - (k === 0 || k === 4 || k === 8 ? 1 : 0);
          if (feat === 0) continue;
          const base = f * N;
          for (let i = 0; i < N; i++) acc[i] += feat * H[reg[base + i]];
        }
      }
    }

    // 5. forward kinematics (world transforms of each joint)
    const W = new Float64Array(J * 16);
    const local = new Float64Array(16);
    for (let j = 0; j < J; j++) {
      const p = this.parents[j];
      let tx, ty, tz;
      if (j === 0) {
        tx = joints[0] + translation[0]; ty = joints[1] + translation[1]; tz = joints[2] + translation[2];
      } else {
        tx = joints[j * 3] - joints[p * 3]; ty = joints[j * 3 + 1] - joints[p * 3 + 1]; tz = joints[j * 3 + 2] - joints[p * 3 + 2];
      }
      local.fill(0);
      for (let r = 0; r < 3; r++) for (let c = 0; c < 3; c++) local[r * 4 + c] = R[j * 9 + r * 3 + c];
      local[3] = tx; local[7] = ty; local[11] = tz; local[15] = 1;
      if (j === 0) W.set(local, 0);
      else mul4(W, p * 16, local, 0, W, j * 16);
    }

    // 6. linear blend skinning
    const tb = new Float64Array(J * 3); // translation that maps bind space to world, per joint
    for (let j = 0; j < J; j++) {
      const o = j * 16;
      const px = joints[j * 3], py = joints[j * 3 + 1], pz = joints[j * 3 + 2];
      tb[j * 3] = W[o + 3] - (W[o] * px + W[o + 1] * py + W[o + 2] * pz);
      tb[j * 3 + 1] = W[o + 7] - (W[o + 4] * px + W[o + 5] * py + W[o + 6] * pz);
      tb[j * 3 + 2] = W[o + 11] - (W[o + 8] * px + W[o + 9] * py + W[o + 10] * pz);
    }
    const res = out && out.length === N ? out : new Float32Array(N);
    const sk = this.skinning;
    for (let v = 0; v < V; v++) {
      let r00 = 0, r01 = 0, r02 = 0, r10 = 0, r11 = 0, r12 = 0, r20 = 0, r21 = 0, r22 = 0, tx = 0, ty = 0, tz = 0;
      for (let j = 0; j < J; j++) {
        const w = sk[j * V + v];
        if (w === 0) continue;
        const o = j * 16;
        r00 += w * W[o]; r01 += w * W[o + 1]; r02 += w * W[o + 2];
        r10 += w * W[o + 4]; r11 += w * W[o + 5]; r12 += w * W[o + 6];
        r20 += w * W[o + 8]; r21 += w * W[o + 9]; r22 += w * W[o + 10];
        tx += w * tb[j * 3]; ty += w * tb[j * 3 + 1]; tz += w * tb[j * 3 + 2];
      }
      const x = acc[v * 3], y = acc[v * 3 + 1], z = acc[v * 3 + 2];
      res[v * 3] = r00 * x + r01 * y + r02 * z + tx;
      res[v * 3 + 1] = r10 * x + r11 * y + r12 * z + ty;
      res[v * 3 + 2] = r20 * x + r21 * y + r22 * z + tz;
    }
    return res;
  }

  // Area-weighted unit vertex normals (same as gnm_numpy.compute_vertex_normals).
  computeNormals(vertices, out = null) {
    const V = this.numVertices, T = this.triangles.length / 3;
    const n = new Float64Array(V * 3);
    const tri = this.triangles;
    for (let t = 0; t < T; t++) {
      const a = tri[t * 3] * 3, b = tri[t * 3 + 1] * 3, c = tri[t * 3 + 2] * 3;
      const e1x = vertices[b] - vertices[a], e1y = vertices[b + 1] - vertices[a + 1], e1z = vertices[b + 2] - vertices[a + 2];
      const e2x = vertices[c] - vertices[a], e2y = vertices[c + 1] - vertices[a + 1], e2z = vertices[c + 2] - vertices[a + 2];
      const nx = e1y * e2z - e1z * e2y, ny = e1z * e2x - e1x * e2z, nz = e1x * e2y - e1y * e2x;
      for (const o of [a, b, c]) { n[o] += nx; n[o + 1] += ny; n[o + 2] += nz; }
    }
    const res = out && out.length === V * 3 ? out : new Float32Array(V * 3);
    for (let v = 0; v < V; v++) {
      const l = Math.max(Math.hypot(n[v * 3], n[v * 3 + 1], n[v * 3 + 2]), 1e-8);
      res[v * 3] = n[v * 3] / l; res[v * 3 + 1] = n[v * 3 + 1] / l; res[v * 3 + 2] = n[v * 3 + 2] / l;
    }
    return res;
  }

  // Triangle indices (Uint16Array) of the mesh parts you name, e.g. ["skin"], ["upper_teeth_and_gums"].
  trianglesForParts(names) {
    const ids = new Set(names.map((n) => {
      const i = this.parts.indexOf(n);
      if (i < 0) throw new Error("Unknown part: " + n);
      return i;
    }));
    const out = [];
    for (let t = 0; t < this.triangles.length / 3; t++) {
      if (ids.has(this.vertexPart[this.triangles[t * 3]])) out.push(this.triangles[t * 3], this.triangles[t * 3 + 1], this.triangles[t * 3 + 2]);
    }
    return Uint16Array.from(out);
  }

  // ---------- semantic samplers (Google's pre-trained decoder networks) ----------
  // Low level: z is the latent (64 numbers); cond is the label vector.
  decode(kind, z, cond) {
    const d = this._decoders[kind];
    if (!d) throw new Error("kind must be 'identity' or 'expression'");
    if (z.length !== d.latentDim) throw new Error(`z must have ${d.latentDim} values`);
    if (cond.length !== d.conditionDim) throw new Error(`cond must have ${d.conditionDim} values`);
    let x = new Float32Array(d.latentDim + d.conditionDim);
    x.set(z, 0);
    x.set(cond, d.latentDim);
    for (const L of d.layers) {
      const y = new Float32Array(L.outDim);
      y.set(L.bias);
      for (let i = 0; i < L.inDim; i++) {
        const xi = x[i];
        if (xi === 0) continue;
        const row = i * L.outDim;
        for (let j = 0; j < L.outDim; j++) y[j] += xi * L.kernel[row + j];
      }
      if (L.activation === "relu") for (let j = 0; j < L.outDim; j++) if (y[j] < 0) y[j] = 0;
      x = y;
    }
    return x;
  }

  // gender: "female"|"male" or weights {female:0.3, male:0.7}; ethnicity likewise with
  // middle_eastern, asian, white, black. Weights are normalised (same as Google's blend_identities).
  sampleIdentity(gender, ethnicity, rng = makeRng(1)) {
    const g = labelVector(gender, this.manifest.samplerLabels.gender, "gender");
    const e = labelVector(ethnicity, this.manifest.samplerLabels.ethnicity, "ethnicity");
    const z = new Float32Array(64);
    for (let i = 0; i < 64; i++) z[i] = rng.normal();
    return this.decode("identity", z, Float32Array.from([...g, ...e]));
  }

  // label: one of manifest.samplerLabels.expression (e.g. "happy", "surprise").
  sampleExpression(label, rng = makeRng(1)) {
    return this.blendExpressions({ [label]: 1 }, rng);
  }

  // weights: {happy:0.7, wink_left:0.3}. One latent is drawn per class, in the order given.
  blendExpressions(weights, rng = makeRng(1)) {
    const names = this.manifest.samplerLabels.expression;
    const entries = Object.entries(weights);
    if (!entries.length) throw new Error("weights cannot be empty");
    let total = 0;
    for (const [, w] of entries) { if (w < 0) throw new Error("weights cannot be negative"); total += w; }
    if (Math.abs(total) < 1e-8) throw new Error("sum of weights cannot be 0");
    const z = new Float32Array(64), cond = new Float32Array(names.length);
    for (const [label, w] of entries) {
      const k = names.indexOf(label);
      if (k < 0) throw new Error("Unknown expression: " + label);
      const wn = w / total;
      for (let i = 0; i < 64; i++) z[i] += rng.normal() * wn;
      cond[k] += wn;
    }
    return this.decode("expression", z, cond);
  }
}

function labelVector(value, names, what) {
  const v = new Float32Array(names.length);
  const entries = typeof value === "string" ? [[value, 1]] : Object.entries(value);
  let total = 0;
  for (const [, w] of entries) { if (w < 0) throw new Error(what + " weights cannot be negative"); total += w; }
  if (Math.abs(total) < 1e-8) throw new Error(`sum of ${what} weights cannot be 0`);
  for (const [name, w] of entries) {
    const k = names.indexOf(name);
    if (k < 0) throw new Error(`Unknown ${what}: ${name}`);
    v[k] += w / total;
  }
  return v;
}

// Rodrigues, exactly as gnm_common.axis_angle_to_rotation_matrix.
function axisAngleToMatrix(x, y, z, out, o) {
  const n2 = x * x + y * y + z * z;
  const angle = Math.sqrt(Math.max(n2, EPSILON));
  const ax = x / angle, ay = y / angle, az = z / angle;
  const s = Math.sin(angle), c = Math.cos(angle), t = 1 - c;
  // K = [[0,-az,ay],[az,0,-ax],[-ay,ax,0]];  R = I + s K + t K^2
  const k00 = 0, k01 = -az, k02 = ay, k10 = az, k11 = 0, k12 = -ax, k20 = -ay, k21 = ax, k22 = 0;
  const kk00 = k00 * k00 + k01 * k10 + k02 * k20, kk01 = k00 * k01 + k01 * k11 + k02 * k21, kk02 = k00 * k02 + k01 * k12 + k02 * k22;
  const kk10 = k10 * k00 + k11 * k10 + k12 * k20, kk11 = k10 * k01 + k11 * k11 + k12 * k21, kk12 = k10 * k02 + k11 * k12 + k12 * k22;
  const kk20 = k20 * k00 + k21 * k10 + k22 * k20, kk21 = k20 * k01 + k21 * k11 + k22 * k21, kk22 = k20 * k02 + k21 * k12 + k22 * k22;
  out[o] = 1 + s * k00 + t * kk00; out[o + 1] = s * k01 + t * kk01; out[o + 2] = s * k02 + t * kk02;
  out[o + 3] = s * k10 + t * kk10; out[o + 4] = 1 + s * k11 + t * kk11; out[o + 5] = s * k12 + t * kk12;
  out[o + 6] = s * k20 + t * kk20; out[o + 7] = s * k21 + t * kk21; out[o + 8] = 1 + s * k22 + t * kk22;
}

// out = A * B for 4x4 row-major matrices stored in flat arrays (A at ao, B at bo, out at oo).
function mul4(A, ao, B, bo, out, oo) {
  const r = new Float64Array(16);
  for (let i = 0; i < 4; i++) for (let j = 0; j < 4; j++) {
    r[i * 4 + j] = A[ao + i * 4] * B[bo + j] + A[ao + i * 4 + 1] * B[bo + 4 + j] + A[ao + i * 4 + 2] * B[bo + 8 + j] + A[ao + i * 4 + 3] * B[bo + 12 + j];
  }
  for (let i = 0; i < 16; i++) out[oo + i] = r[i];
}
