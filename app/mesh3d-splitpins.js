/*
 * Syok AI — 🧊 3D Studio: "✂️ Split for printing…" — cut a part in two with a flat plane and add alignment pegs and sockets, so a model
 * that is too big for the printer can be printed in two pieces and glued back together.
 * Written for this studio. Licence: MIT. Clean-room: no code from other products. The cutting itself is done by the Manifold engine that
 * the studio already loads (app/vendor/manifold, through mesh3d-pro-core.js); everything runs on this computer, nothing is sent anywhere.
 *
 *   planeRange(part, axis)       where the cut can be made (low end, high end, middle of the part's box on that axis, in mm)
 *   toWork / fromWork            turn a shape so the cut axis points up (a plain turn, nothing is mirrored) and back again
 *   sectionSegments(...)         the outline of the cut face (line pieces where the plane crosses the surface)
 *   placePegs(...)               where the pegs go: every peg and its wall stay inside the cut face; spread as far apart as possible
 *   splitPart(part, opts)        the whole job on one part → { a, b, pegs, stats } or throws Error("plain words")
 *   op splitpins_apply           data-carrying op (both finished halves as base64), so undo, redo and saved versions replay it without cutting again
 *
 * Units are millimetres, y is up. Half A is the side below the plane, half B the side above it. Pegs (round cylinders) stand on half A;
 * half B gets matching round sockets, each a little wider (the clearance) and a little deeper than the peg is long.
 * Honest limits (also shown to the user): pegs are plain cylinders; a part that is not watertight is refused; a very thin or very small
 * cut face is refused; the pegs and sockets are only placed where the part is deep enough on both sides.
 */
(function (root) {
  "use strict";
  const C = root.SyokMesh3DCore || (typeof require !== "undefined" ? (function () { try { return require("./mesh3d-core.js"); } catch (e) { return null; } })() : null);
  const P = root.SyokMesh3DPro || (typeof require !== "undefined" ? (function () { try { return require("./mesh3d-pro-core.js"); } catch (e) { return null; } })() : null);
  const OP = "splitpins_apply";
  const LIMITS = { MIN_WALL: 1.2, EMBED: 1, SEG: 32, MIN_PEG: 2, MAX_PEG: 30, MIN_LEN: 2, MAX_LEN: 30, MAX_CLEARANCE: 1, MAX_COUNT: 6, MAX_TRIS: 150000, THIN_FACE: 4, MIN_FACE_AREA: 4, SUM_TOLERANCE_PCT: 0.1, GRID: 80, MAX_REJECTS: 60 };
  const AXES = { x: 0, y: 1, z: 2 };
  const triIdx = (p) => p.idx || Uint32Array.from({ length: p.pos.length / 3 }, (_, i) => i);
  const hasStrokes = (p) => !!(p.paint && Array.isArray(p.paint.chunks) && p.paint.chunks.length);
  const now = () => (typeof performance !== "undefined" && performance.now ? performance.now() : Date.now());
  const r2 = (v) => Math.round(v * 100) / 100;

  // ---------------------------------------------------------------- base64 for typed arrays
  function toB64(u8) {
    if (typeof Buffer !== "undefined") return Buffer.from(u8.buffer, u8.byteOffset, u8.byteLength).toString("base64");
    let s = ""; for (let i = 0; i < u8.length; i += 0x8000) s += String.fromCharCode.apply(null, u8.subarray(i, i + 0x8000)); return btoa(s);
  }
  function fromB64(str) {
    if (typeof str !== "string" || /[^A-Za-z0-9+/=]/.test(str)) throw new Error("splitpins_apply: a data field is not valid base64.");
    if (typeof Buffer !== "undefined") { const b = Buffer.from(str, "base64"); return new Uint8Array(b.buffer.slice(b.byteOffset, b.byteOffset + b.byteLength)); }
    const s = atob(str), u = new Uint8Array(s.length); for (let i = 0; i < s.length; i++) u[i] = s.charCodeAt(i); return u;
  }
  const enc = (a) => toB64(new Uint8Array(a.buffer.slice(a.byteOffset, a.byteOffset + a.byteLength)));
  const decF32 = (s) => { const u = fromB64(s); if (u.length % 4) throw new Error("splitpins_apply: bad data length."); return new Float32Array(u.buffer, u.byteOffset, u.length / 4); };
  const decU32 = (s) => { const u = fromB64(s); if (u.length % 4) throw new Error("splitpins_apply: bad data length."); return new Uint32Array(u.buffer, u.byteOffset, u.length / 4); };

  // ---------------------------------------------------------------- the cut axis points up while the work is done
  /** The same points turned so that `axis` (0 x, 1 y, 2 z) becomes the up direction (a cyclic turn: nothing is mirrored, the facing of every triangle stays). */
  function toWork(pos, axis) { const o = new Float32Array(pos.length); for (let i = 0; i < pos.length; i += 3) { const x = pos[i], y = pos[i + 1], z = pos[i + 2]; if (axis === 0) { o[i] = z; o[i + 1] = x; o[i + 2] = y; } else if (axis === 2) { o[i] = y; o[i + 1] = z; o[i + 2] = x; } else { o[i] = x; o[i + 1] = y; o[i + 2] = z; } } return o; }
  /** The opposite turn of toWork. */
  function fromWork(pos, axis) { const o = new Float32Array(pos.length); for (let i = 0; i < pos.length; i += 3) { const a = pos[i], b = pos[i + 1], c = pos[i + 2]; if (axis === 0) { o[i] = b; o[i + 1] = c; o[i + 2] = a; } else if (axis === 2) { o[i] = c; o[i + 1] = a; o[i + 2] = b; } else { o[i] = a; o[i + 1] = b; o[i + 2] = c; } } return o; }
  const boxOf = (pos) => { const mn = [Infinity, Infinity, Infinity], mx = [-Infinity, -Infinity, -Infinity]; for (let i = 0; i < pos.length; i += 3) for (let k = 0; k < 3; k++) { const v = pos[i + k]; if (v < mn[k]) mn[k] = v; if (v > mx[k]) mx[k] = v; } return { min: mn, max: mx, size: [mx[0] - mn[0], mx[1] - mn[1], mx[2] - mn[2]] }; };
  const axisIndex = (a) => (typeof a === "string" ? AXES[a.toLowerCase()] : a);

  /** Where a cut can be made along `axis`: the part's low end, high end and middle (mm, in the part's own coordinates). */
  function planeRange(part, axis) {
    const a = axisIndex(axis); if (!(a >= 0 && a <= 2)) throw new Error("The cut direction must be X, Y or Z.");
    const b = boxOf(part.pos); return { axis: a, min: b.min[a], max: b.max[a], mid: (b.min[a] + b.max[a]) / 2, size: b.size[a] };
  }
  /** The plane position in mm for the options: `at` (mm, absolute) or `fraction` (0..1 of the part's length on the axis); with neither it is the middle. */
  function planePosition(part, axis, opts) {
    const r = planeRange(part, axis); let at;
    if (opts && opts.at !== undefined && opts.at !== null && opts.at !== "") at = +opts.at;
    else if (opts && opts.fraction !== undefined && opts.fraction !== null && opts.fraction !== "") at = r.min + r.size * +opts.fraction;
    else at = r.mid;
    if (!Number.isFinite(at)) throw new Error("The cut position is not a number.");
    return at;
  }

  // ---------------------------------------------------------------- the cut face
  /**
   * Where the plane y = c crosses the surface, as line pieces [x0, z0, x1, z1, …] (every outline of the cut face, holes included). The part must face
   * outwards; every piece runs from the place where the surface goes down through the plane to the place where it comes up, so all pieces turn the same way round
   * the solid and the area of the cut face is simply the sum of their cross terms.
   */
  function sectionSegments(pos, idx, c) {
    const out = [];
    for (let k = 0; k < idx.length; k += 3) {
      const v = [idx[k] * 3, idx[k + 1] * 3, idx[k + 2] * 3], s = v.map((i) => (pos[i + 1] >= c ? 1 : 0));
      if (s[0] === s[1] && s[1] === s[2]) continue;
      let down = null, up = null;
      for (let e = 0; e < 3; e++) { const i = v[e], j = v[(e + 1) % 3]; if (s[e] === s[(e + 1) % 3]) continue; const t = (c - pos[i + 1]) / (pos[j + 1] - pos[i + 1]), p = [pos[i] + t * (pos[j] - pos[i]), pos[i + 2] + t * (pos[j + 2] - pos[i + 2])]; if (s[e] === 1) down = p; else up = p; }
      if (down && up) out.push(down[0], down[1], up[0], up[1]);
    }
    return Float64Array.from(out);
  }
  /** Area of the cut face in mm² (outlines minus holes). */
  function sectionArea(segs) { let t = 0; for (let i = 0; i < segs.length; i += 4) t += segs[i] * segs[i + 3] - segs[i + 2] * segs[i + 1]; return Math.abs(t) / 2; }
  const segDist2 = (px, pz, x0, z0, x1, z1) => { const dx = x1 - x0, dz = z1 - z0, l = dx * dx + dz * dz; let t = l > 0 ? ((px - x0) * dx + (pz - z0) * dz) / l : 0; t = t < 0 ? 0 : t > 1 ? 1 : t; const qx = x0 + t * dx - px, qz = z0 + t * dz - pz; return qx * qx + qz * qz; };
  /** Is the point inside the cut face (even-odd rule, so holes count as outside) and how far is it from the nearest outline? → { inside, dist } */
  function faceDistance(segs, x, z) {
    let cross = 0, best = Infinity;
    for (let i = 0; i < segs.length; i += 4) {
      const x0 = segs[i], z0 = segs[i + 1], x1 = segs[i + 2], z1 = segs[i + 3];
      if ((z0 > z) !== (z1 > z)) { const xi = x0 + ((z - z0) * (x1 - x0)) / (z1 - z0); if (xi > x) cross ^= 1; }
      const d = segDist2(x, z, x0, z0, x1, z1); if (d < best) best = d;
    }
    return { inside: !!cross, dist: Math.sqrt(best) };
  }
  /** Room above and below the plane y = c at (x, z) and around it (a ring of radius rr): the smallest distance up to the surface and down to the surface. */
  function columnRoom(pos, idx, x, z, c, rr) {
    const pts = [[x, z], [x + rr, z], [x - rr, z], [x, z + rr], [x, z - rr]]; let up = Infinity, down = Infinity;
    for (let k = 0; k < idx.length; k += 3) {
      const a = idx[k] * 3, b = idx[k + 1] * 3, d = idx[k + 2] * 3, ax = pos[a], az = pos[a + 2], bx = pos[b], bz = pos[b + 2], dx = pos[d], dz = pos[d + 2];
      const den = (bz - dz) * (ax - dx) + (dx - bx) * (az - dz); if (Math.abs(den) < 1e-12) continue;
      const mnx = Math.min(ax, bx, dx), mxx = Math.max(ax, bx, dx), mnz = Math.min(az, bz, dz), mxz = Math.max(az, bz, dz);
      for (const [px, pz] of pts) {
        if (px < mnx || px > mxx || pz < mnz || pz > mxz) continue;
        const l1 = ((bz - dz) * (px - dx) + (dx - bx) * (pz - dz)) / den, l2 = ((dz - az) * (px - dx) + (ax - dx) * (pz - dz)) / den, l3 = 1 - l1 - l2;
        if (l1 < 0 || l2 < 0 || l3 < 0) continue;
        const y = l1 * pos[a + 1] + l2 * pos[b + 1] + l3 * pos[d + 1];
        if (y > c + 1e-6) { if (y - c < up) up = y - c; } else if (y < c - 1e-6) { if (c - y < down) down = c - y; }
      }
    }
    return { up, down };
  }

  // ---------------------------------------------------------------- placing the pegs
  /**
   * pos, idx: the part in the work frame (cut axis up). o: { c (plane height), r (peg radius), clearance, length, count }.
   * Rule: a peg may stand where the nearest outline of the cut face is at least  r + clearance + wall  away (so the socket keeps a wall of
   * at least `wall` mm all round and the peg itself is fully inside the face), where the part is deep enough above for the socket and below for
   * the root of the peg, and at least  2·(r + clearance) + wall  from every other peg. Candidates lie on a fine grid; the first peg is the one
   * deepest inside the face (one peg) or the one farthest from the middle of all candidates (several); the next ones are always the candidate
   * farthest from the pegs already placed. Nothing is random: same part, same settings, same pegs.
   */
  function placePegs(pos, idx, o) {
    const wall = LIMITS.MIN_WALL, need = o.r + o.clearance + wall, spacing = 2 * (o.r + o.clearance) + wall, segs = sectionSegments(pos, idx, o.c);
    const res = { segs, area: segs.length ? sectionArea(segs) : 0, pegs: [], maxInscribed: 0, candidates: 0, rejectedDepth: 0, need, spacing };
    if (!segs.length) return res;
    let x0 = Infinity, x1 = -Infinity, z0 = Infinity, z1 = -Infinity; for (let i = 0; i < segs.length; i += 4) for (let k = 0; k < 4; k += 2) { const x = segs[i + k], z = segs[i + k + 1]; if (x < x0) x0 = x; if (x > x1) x1 = x; if (z < z0) z0 = z; if (z > z1) z1 = z; }
    const step = Math.max(Math.max(x1 - x0, z1 - z0) / LIMITS.GRID, 0.02), cand = []; let best = 0;
    for (let x = x0 + step / 2; x <= x1; x += step) for (let z = z0 + step / 2; z <= z1; z += step) { const f = faceDistance(segs, x, z); if (!f.inside) continue; if (f.dist > best) best = f.dist; if (f.dist >= need) cand.push({ x, z, d: f.dist }); }
    res.maxInscribed = best; res.candidates = cand.length; if (!cand.length) return res;
    const room = { up: o.length + o.clearance + wall, down: LIMITS.EMBED + wall };
    let rejects = 0; const chosen = [], alive = cand.slice();
    const dist2 = (a, b) => (a.x - b.x) * (a.x - b.x) + (a.z - b.z) * (a.z - b.z);
    let mx = 0, mz = 0; for (const c of cand) { mx += c.x; mz += c.z; } mx /= cand.length; mz /= cand.length;
    while (chosen.length < o.count && alive.length && rejects <= LIMITS.MAX_REJECTS) {
      let bi = -1, bs = -Infinity;
      for (let i = 0; i < alive.length; i++) {
        const c = alive[i]; let s;
        if (!chosen.length) s = o.count === 1 ? c.d : (c.x - mx) * (c.x - mx) + (c.z - mz) * (c.z - mz);
        else { let m = Infinity; for (const p of chosen) { const d = dist2(c, p); if (d < m) m = d; } if (Math.sqrt(m) < spacing) continue; s = m; }
        if (s > bs) { bs = s; bi = i; }
      }
      if (bi < 0) break;
      const c = alive.splice(bi, 1)[0], rm = columnRoom(pos, idx, c.x, c.z, o.c, o.r + o.clearance);
      if (rm.up >= room.up && rm.down >= room.down) chosen.push(c); else { rejects++; res.rejectedDepth++; }
    }
    res.pegs = chosen; return res;
  }

  // ---------------------------------------------------------------- the whole job
  const num = (v) => (typeof v === "string" && v.trim() === "" ? NaN : +v);
  /** Settings with their limits. Returns the cleaned settings or throws Error("plain words"). Nothing is silently changed: a value outside its limit is refused. */
  function checkOptions(opts) {
    opts = opts || {};
    const axis = axisIndex(opts.axis === undefined ? "y" : opts.axis); if (!(axis === 0 || axis === 1 || axis === 2)) throw new Error("Choose the cut direction: X, Y or Z.");
    const d = num(opts.pegDiameter === undefined ? 5 : opts.pegDiameter), L = num(opts.pegLength === undefined ? 6 : opts.pegLength), clr = num(opts.clearance === undefined ? 0.2 : opts.clearance), count = num(opts.count === undefined ? 2 : opts.count);
    if (!(d >= LIMITS.MIN_PEG && d <= LIMITS.MAX_PEG)) throw new Error("The peg diameter must be between " + LIMITS.MIN_PEG + " and " + LIMITS.MAX_PEG + " mm.");
    if (!(L >= LIMITS.MIN_LEN && L <= LIMITS.MAX_LEN)) throw new Error("The peg length must be between " + LIMITS.MIN_LEN + " and " + LIMITS.MAX_LEN + " mm.");
    if (!(clr >= 0 && clr <= LIMITS.MAX_CLEARANCE)) throw new Error("The clearance must be between 0 and " + LIMITS.MAX_CLEARANCE + " mm.");
    if (!(Number.isInteger(count) && count >= 1 && count <= LIMITS.MAX_COUNT)) throw new Error("The number of pegs must be a whole number from 1 to " + LIMITS.MAX_COUNT + ".");
    return { axis, pegDiameter: d, pegLength: L, clearance: clr, count, layout: opts.layout === undefined ? true : !!opts.layout, at: opts.at, fraction: opts.fraction };
  }
  /** Reasons this part cannot be split (plain words), or null. `opts` are only used to word the message. */
  function refuse(part) {
    if (!part || !part.pos || part.pos.length < 9) return "This part has no surface to split.";
    for (let i = 0; i < part.pos.length; i++) if (!Number.isFinite(part.pos[i])) return "This part has an invalid point (not a number).";
    const nt = triIdx(part).length / 3; if (nt < 4) return "This part has too few triangles to split.";
    if (nt > LIMITS.MAX_TRIS) return "This part has " + Math.round(nt).toLocaleString("en-US") + " triangles; the limit is " + LIMITS.MAX_TRIS.toLocaleString("en-US") + ". Use “Reduce triangles” first.";
    if (hasStrokes(part)) return "This part has paint strokes, which the two new halves cannot keep. Bake or remove the paint first.";
    if (!P) return "The cutting tools are not loaded.";
    const e = P.edgeStats({ pos: part.pos, idx: triIdx(part) });
    if (e.open || e.nonManifold || e.degenerate || e.flipped) return "This part is not watertight (it has gaps or broken faces), so it cannot be cut into two solid halves. Use Tools ▸ Check and repair first, then try again.";
    return null;
  }
  const solid = (g) => { const e = P.edgeStats(g); return !(e.open || e.nonManifold || e.degenerate || e.flipped) && g.idx.length > 0 && P.volumeOf(g) > 0; };
  const cyl = (r, h, x, y, z) => P.shift(C.cylinderGeom(r, r, h, LIMITS.SEG), x, y, z);
  const slab = (cx, cz, sx, sz, y0, y1) => P.shift(C.boxGeom(sx, y1 - y0, sz), cx, (y0 + y1) / 2, cz);
  const flipHalf = (pos) => { const o = new Float32Array(pos.length); for (let i = 0; i < pos.length; i += 3) { o[i] = pos[i]; o[i + 1] = -pos[i + 1]; o[i + 2] = -pos[i + 2]; } return o; }; // a half turn about the x axis (nothing mirrored)

  /**
   * opts: { axis "x"|"y"|"z", at (mm) | fraction, pegDiameter, pegLength, clearance, count, layout }.
   * → { a: { pos, idx }, b: { pos, idx }, pegs: [{ x, y, z, u, v }], stats } or throws Error("plain words"). The part is not changed.
   * With layout true both halves are turned and put on the floor side by side, cut faces up; with false they stay where they were (assembled, pegs in their sockets).
   */
  function splitPart(part, opts) {
    const t0 = now(), o = checkOptions(opts), why = refuse(part); if (why) throw new Error(why);
    if (!P.engineName || P.engineName() !== "manifold") throw new Error("The cutting engine is not ready yet (it loads when 3D Studio opens). Wait a moment and try again.");
    const range = planeRange(part, o.axis), at = planePosition(part, o.axis, o), margin = Math.max(0.05, range.size * 1e-4);
    if (!(at > range.min + margin && at < range.max - margin)) throw new Error("The cut plane must pass through the part: choose a position between " + r2(range.min) + " and " + r2(range.max) + " mm on the " + "XYZ"[o.axis] + " axis.");
    // the part, turned so the cut axis points up, with its triangles facing outwards
    const w0 = { pos: toWork(part.pos, o.axis), idx: triIdx(part) }, W = P.oriented(w0), c = at, bw = boxOf(W.pos), pad = 10, cx = (bw.min[0] + bw.max[0]) / 2, cz = (bw.min[2] + bw.max[2]) / 2, sx = bw.size[0] + 2 * pad, sz = bw.size[2] + 2 * pad;
    const whole = Math.abs(P.volumeOf(W)), r = o.pegDiameter / 2, L = o.pegLength, clr = o.clearance;
    // 1. the cut face and the pegs: refuse early, before any cutting, when they cannot fit
    const pl = placePegs(W.pos, W.idx, { c, r, clearance: clr, length: L, count: o.count });
    if (!pl.segs.length || pl.area < LIMITS.MIN_FACE_AREA) throw new Error("The cut passes through a place where the part has almost no cross-section (under " + LIMITS.MIN_FACE_AREA + " mm²), so there is nothing to put pegs in. Move the cut to a wider place.");
    if (2 * pl.maxInscribed < LIMITS.THIN_FACE) throw new Error("The cut face is very thin (no wider than " + r2(2 * pl.maxInscribed) + " mm anywhere), too thin for pegs. Move the cut to a wider place.");
    if (!pl.pegs.length) {
      if (pl.candidates) throw new Error("The part is too thin on one side of the cut for a peg " + L + " mm long (it needs " + r2(L + clr + LIMITS.MIN_WALL) + " mm of material above the cut and " + r2(LIMITS.EMBED + LIMITS.MIN_WALL) + " mm below). Use a shorter peg or move the cut.");
      throw new Error("The cut face is too small for a peg " + o.pegDiameter + " mm wide: with a " + clr + " mm clearance and a " + LIMITS.MIN_WALL + " mm wall all round, the widest place on the face fits a peg of at most " + r2(Math.max(0, 2 * (pl.maxInscribed - clr - LIMITS.MIN_WALL))) + " mm. Use a thinner peg or cut where the part is wider.");
    }
    // 2. the two halves, cut by the engine (an intersection with a big block on each side of the plane)
    const lowBlock = slab(cx, cz, sx, sz, bw.min[1] - pad, c), highBlock = slab(cx, cz, sx, sz, c, bw.max[1] + pad);
    let lo, hi;
    try { lo = P.csg(W, lowBlock, "intersect"); hi = P.csg(W, highBlock, "intersect"); } catch (e) { throw new Error("The cut failed: " + e.message); }
    if (!lo.idx.length || !hi.idx.length) throw new Error("The cut plane does not split this part into two pieces.");
    const vLo = P.volumeOf(lo), vHi = P.volumeOf(hi), sumDiff = Math.abs(vLo + vHi - whole) / whole * 100;
    // 3. pegs on half A (the lower half), sockets in half B
    const pegGeoms = pl.pegs.map((p) => cyl(r, L + LIMITS.EMBED, p.x, c + (L - LIMITS.EMBED) / 2, p.z)), sockGeoms = pl.pegs.map((p) => cyl(r + clr, L + clr + 0.5, p.x, c + (L + clr - 0.5) / 2, p.z));
    let a, b;
    try { a = P.csg(lo, P.merge(pegGeoms), "union"); b = P.csg(hi, P.merge(sockGeoms), "subtract"); } catch (e) { throw new Error("Adding the pegs failed: " + e.message); }
    const okA = solid(a), okB = solid(b), vA = P.volumeOf(a), vB = P.volumeOf(b);
    // 4. the layout (work frame: cut axis up)
    let ap = a.pos, bp = b.pos, pegsOut;
    const info = (pos) => boxOf(pos);
    if (o.layout) {
      bp = flipHalf(bp); // half B turned over, so its cut face is on top too
      const ba = info(ap), bb = info(bp), gap = Math.max(5, 0.1 * Math.max(ba.size[0], bb.size[0]));
      const dxA = 0, dyA = -ba.min[1], dxB = ba.max[0] + gap - bb.min[0], dyB = -bb.min[1], dzB = (ba.min[2] + ba.max[2]) / 2 - (bb.min[2] + bb.max[2]) / 2;
      ap = new Float32Array(ap); for (let i = 0; i < ap.length; i += 3) { ap[i] += dxA; ap[i + 1] += dyA; }
      for (let i = 0; i < bp.length; i += 3) { bp[i] += dxB; bp[i + 1] += dyB; bp[i + 2] += dzB; }
      pegsOut = pl.pegs.map((p) => ({ x: p.x + dxA, y: c + dyA, z: p.z }));
    } else {
      ap = fromWork(ap, o.axis); bp = fromWork(bp, o.axis);
      pegsOut = pl.pegs.map((p) => { const q = fromWork(Float32Array.of(p.x, c, p.z), o.axis); return { x: q[0], y: q[1], z: q[2] }; });
    }
    const outA = { pos: ap, idx: a.idx }, outB = { pos: bp, idx: b.idx };
    const pegsAt = pl.pegs.map((p, i) => { const q = fromWork(Float32Array.of(p.x, c, p.z), o.axis); return { x: q[0], y: q[1], z: q[2] }; });
    const area = (rr) => 0.5 * LIMITS.SEG * rr * rr * Math.sin((2 * Math.PI) / LIMITS.SEG);
    const stats = {
      axis: "XYZ"[o.axis], at, fraction: (at - range.min) / range.size, rangeMin: range.min, rangeMax: range.max, layout: o.layout,
      volumeWhole: whole, volumeA: vA, volumeB: vB, volumeCutA: vLo, volumeCutB: vHi, sumDiffPct: sumDiff, pegsAddedMm3: pl.pegs.length * area(r) * L, socketsTakenMm3: pl.pegs.length * area(r + clr) * (L + clr),
      watertightA: okA, watertightB: okB, watertightWhole: true, wantedPegs: o.count, placedPegs: pl.pegs.length, pegs: pegsAt, pegDiameter: o.pegDiameter, pegLength: L, clearance: clr, wall: LIMITS.MIN_WALL,
      faceArea: pl.area, widestMm: 2 * pl.maxInscribed, trianglesA: a.idx.length / 3, trianglesB: b.idx.length / 3, engine: P.engineName(), ms: now() - t0,
      ok: okA && okB && sumDiff <= LIMITS.SUM_TOLERANCE_PCT,
    };
    return { a: outA, b: outB, pegs: pegsOut, stats };
  }
  /** The result of splitPart → the data fields of a splitpins_apply operation. `names`: { a, b } (default: “Name (half A)”, “Name (half B)”). */
  function encodeResult(part, r, names) {
    const nm = names || halfNames(part.name, null);
    return { aPos: enc(r.a.pos), aIdx: enc(r.a.idx), bPos: enc(r.b.pos), bIdx: enc(r.b.idx), nameA: nm.a, nameB: nm.b, vertsIn: part.pos.length / 3, trisIn: triIdx(part).length / 3 };
  }
  /** “Name (half A)” and “Name (half B)”; if a part with such a name already exists a number is added. `model` may be null. */
  function halfNames(name, model) {
    const taken = new Set(model && model.parts ? model.parts.map((p) => p.name) : []); let a = name + " (half A)", b = name + " (half B)";
    for (let k = 2; taken.has(a) || taken.has(b); k++) { a = name + " (half A) " + k; b = name + " (half B) " + k; }
    return { a, b };
  }

  // ---------------------------------------------------------------- the replayable op
  function decodeHalf(pos64, idx64, label) {
    const pos = decF32(pos64), idx = decU32(idx64), nv = pos.length / 3;
    if (pos.length < 9 || pos.length % 3) throw new Error("splitpins_apply: bad point data (" + label + ").");
    if (idx.length < 3 || idx.length % 3) throw new Error("splitpins_apply: bad triangle data (" + label + ").");
    if (nv > 2000000 || idx.length / 3 > 4000000) throw new Error("splitpins_apply: the data is too big.");
    for (let i = 0; i < pos.length; i++) if (!Number.isFinite(pos[i])) throw new Error("splitpins_apply: a point is not a number (" + label + ").");
    for (let i = 0; i < idx.length; i++) if (!(idx[i] < nv)) throw new Error("splitpins_apply: a triangle uses a point that does not exist (" + label + ").");
    return { pos, idx };
  }
  const keep = (dst, src) => { dst.color = [...src.color]; dst.metal = src.metal; dst.rough = src.rough; dst.opacity = src.opacity; if (src.anim) dst.anim = src.anim; return dst; };
  if (C && C.registerOp) {
    C.registerOp(OP, { doc: "INTERNAL (written by the Split for printing tool, not for AI use): replaces the target part by two precomputed halves (half A with pegs, half B with sockets).", args: { aPos: "string!", aIdx: "string!", bPos: "string!", bIdx: "string!", nameA: "string!", nameB: "string!", vertsIn: "number!", trisIn: "number!" } }, (m, op, t) => {
      if (t.parts.length !== 1) throw new Error("splitpins_apply needs exactly one target part.");
      const p = t.parts[0];
      if (hasStrokes(p)) throw new Error("splitpins_apply: this part has paint strokes, which the two halves cannot keep.");
      if (op.vertsIn !== p.pos.length / 3 || op.trisIn !== triIdx(p).length / 3) throw new Error("splitpins_apply: the part is not the one this split was made for (point or triangle count differs).");
      const na = String(op.nameA || "").trim(), nb = String(op.nameB || "").trim();
      if (!na || !nb || na === nb || na.length > 120 || nb.length > 120) throw new Error("splitpins_apply: the two halves need two different names.");
      for (const q of m.parts) if (q !== p && (q.name === na || q.name === nb)) throw new Error("splitpins_apply: a part named “" + q.name + "” already exists.");
      const A = decodeHalf(op.aPos, op.aIdx, "half A"), B = decodeHalf(op.bPos, op.bIdx, "half B");
      const qa = keep(C.newPart(na, A.pos, A.idx, p.color), p), qb = keep(C.newPart(nb, B.pos, B.idx, p.color), p);
      m.parts.splice(m.parts.indexOf(p), 1, qa, qb); return m;
    }, true);
  }

  // ---------------------------------------------------------------- the dialog (browser only)
  if (typeof window !== "undefined" && window.SyokMesh3DExt) {
    const css = "font:13px/1.45 system-ui,sans-serif;color:#E5E1F5;";
    const el = (tag, style, text) => { const e = document.createElement(tag); if (style) e.style.cssText = style; if (text !== undefined) e.textContent = text; return e; };
    const btn = (label, primary) => { const b = el("button", "padding:5px 12px;border-radius:7px;border:1px solid #3a3358;font:inherit;cursor:pointer;color:#fff;" + (primary ? "background:linear-gradient(135deg,#7C3AED,#6366F1);border-color:transparent;" : "background:#14101F;"), label); b.type = "button"; return b; };
    const inputCss = "width:80px;background:#14101F;color:#E5E1F5;border:1px solid #3a3358;border-radius:6px;padding:3px 6px;font:inherit;";
    const fmt = (n) => Math.round(n).toLocaleString("en-US");
    const mm3 = (v) => (v >= 1000 ? (v / 1000).toFixed(2) + " cm³" : v.toFixed(1) + " mm³");
    function openDialog(api, ctx) {
      const a = ctx.needSel("Tap the part you want to split first (in the 3D view or the Parts list)."); if (!a) return;
      const name = a.S.selected, partNow = () => a.S.hist.model.parts.find((p) => p.name === name); let part = partNow(); if (!part) return;
      if (document.getElementById("m3spDlg")) return;
      const back = el("div", "position:fixed;inset:0;z-index:10000;background:rgba(7,5,14,.72);display:flex;align-items:center;justify-content:center;"); back.id = "m3spDlg";
      const box = el("div", css + "background:#07050E;border:1px solid #2b2446;border-radius:12px;padding:14px 16px;width:min(500px,94vw);max-height:92vh;overflow:auto;box-shadow:0 12px 40px rgba(0,0,0,.6);"); box.setAttribute("role", "dialog"); box.setAttribute("aria-label", "Split for printing");
      box.appendChild(el("div", "font-size:15px;font-weight:600;margin-bottom:4px;", "✂️ Split for printing"));
      box.appendChild(el("div", "color:#a79fc7;margin-bottom:8px;", "Cuts the part in two with a flat plane and adds round pegs on one half and matching holes on the other, so the two pieces line up when you glue them. You see the numbers first, and you can undo it."));
      const cur = el("div", "margin-bottom:6px;"); box.appendChild(cur);
      const row = (label, ctl, hint) => { const r = el("div", "display:flex;align-items:center;gap:8px;margin:4px 0;flex-wrap:wrap;"), l = el("label", "min-width:128px;", label); if (ctl.id) l.htmlFor = ctl.id; r.append(l, ctl); if (hint) r.appendChild(el("span", "color:#a79fc7;", hint)); box.appendChild(r); return r; };
      const sel = el("select", inputCss + "width:70px;"); sel.id = "m3spAxis"; for (const k of ["x", "y", "z"]) { const o = el("option", "", k.toUpperCase()); o.value = k; sel.appendChild(o); } sel.value = "y";
      row("Cut across axis:", sel, "(Y is up)");
      const slider = el("input", "width:170px;"); slider.type = "range"; slider.min = "1"; slider.max = "99"; slider.step = "0.5"; slider.value = "50"; slider.id = "m3spPos"; const posOut = el("span", "color:#a79fc7;"); row("Cut position:", slider, "").appendChild(posOut);
      const mk = (id, v, min, max, step) => { const i = el("input", inputCss); i.type = "number"; i.id = id; i.value = v; i.min = min; i.max = max; i.step = step; return i; };
      const dia = mk("m3spDia", 5, LIMITS.MIN_PEG, LIMITS.MAX_PEG, 0.5), len = mk("m3spLen", 6, LIMITS.MIN_LEN, LIMITS.MAX_LEN, 0.5), clr = mk("m3spClr", 0.2, 0, LIMITS.MAX_CLEARANCE, 0.05), cnt = mk("m3spCnt", 2, 1, LIMITS.MAX_COUNT, 1);
      row("Peg width (mm):", dia, "(" + LIMITS.MIN_PEG + " – " + LIMITS.MAX_PEG + ")"); row("Peg length (mm):", len, "(" + LIMITS.MIN_LEN + " – " + LIMITS.MAX_LEN + ")"); row("Clearance (mm):", clr, "extra room in the hole (0 – " + LIMITS.MAX_CLEARANCE + ")"); row("Number of pegs:", cnt, "(1 – " + LIMITS.MAX_COUNT + ")");
      const lay = el("input", ""); lay.type = "checkbox"; lay.checked = true; lay.id = "m3spLay"; const layRow = el("div", "display:flex;align-items:center;gap:8px;margin:6px 0;"), layLab = el("label", "", "Lay the halves out side by side, cut faces up (ready to print)"); layLab.htmlFor = "m3spLay"; layRow.append(lay, layLab); box.appendChild(layRow);
      box.appendChild(el("div", "color:#a79fc7;margin:4px 0;", "Limits: the pegs are plain round cylinders. A part that is not watertight is refused (use Tools ▸ Check and repair first). A very thin or very small cut face is refused, and pegs are only placed where there is at least " + LIMITS.MIN_WALL + " mm of wall around them and enough material above and below the cut."));
      const msg = el("div", "margin:6px 0;min-height:18px;white-space:pre-wrap;"); box.appendChild(msg);
      const btns = el("div", "display:flex;gap:8px;justify-content:flex-end;margin-top:8px;"), go = btn("Calculate", true), apply = btn("Use this result", true), close = btn("Close"); apply.style.display = "none"; btns.append(close, apply, go); box.appendChild(btns);
      back.appendChild(box); document.body.appendChild(back);
      let busy = false, closed = false, result = null;
      const refreshPos = () => { part = partNow() || part; const r = planeRange(part, sel.value), at = r.min + (r.size * slider.value) / 100; cur.textContent = "Part “" + name + "” has " + fmt(triIdx(part).length / 3) + " triangles."; posOut.textContent = r2(at) + " mm (the part runs " + r2(r.min) + " to " + r2(r.max) + " mm)"; };
      const reset = () => { result = null; apply.style.display = "none"; };
      for (const e of [sel, slider, dia, len, clr, cnt, lay]) e.addEventListener("input", () => { reset(); refreshPos(); }); sel.addEventListener("change", () => { reset(); refreshPos(); }); refreshPos();
      const shut = () => { closed = true; document.removeEventListener("keydown", onKey, true); back.remove(); };
      const onKey = (e) => { if (e.key === "Escape") { e.stopPropagation(); shut(); } };
      document.addEventListener("keydown", onKey, true); close.addEventListener("click", shut); back.addEventListener("mousedown", (e) => { if (e.target === back) shut(); });
      const yn = (v) => (v ? "yes" : "NO");
      const describe = (s) => {
        const L = ["Cut across the " + s.axis + " axis at " + r2(s.at) + " mm (" + Math.round(s.fraction * 100) + "% along the part). The cut face is " + fmt(s.faceArea) + " mm² and up to " + r2(s.widestMm) + " mm wide."];
        L.push("Volume of the whole part: " + mm3(s.volumeWhole) + ". Half A (with pegs): " + mm3(s.volumeA) + ". Half B (with holes): " + mm3(s.volumeB) + ".");
        L.push("The two halves before the pegs add up to the whole within " + s.sumDiffPct.toFixed(4) + "% (limit " + LIMITS.SUM_TOLERANCE_PCT + "%).");
        L.push("Watertight: half A " + yn(s.watertightA) + ", half B " + yn(s.watertightB) + ".");
        L.push("Pegs: " + s.placedPegs + " of " + s.wantedPegs + " placed" + (s.placedPegs < s.wantedPegs ? " (there is no room for more with a " + s.wall + " mm wall)" : "") + ", " + s.pegDiameter + " mm wide, " + s.pegLength + " mm long, hole " + r2(s.pegDiameter + 2 * s.clearance) + " mm wide and " + r2(s.pegLength + s.clearance) + " mm deep.");
        s.pegs.forEach((p, i) => L.push("  Peg " + (i + 1) + ": x " + r2(p.x) + ", y " + r2(p.y) + ", z " + r2(p.z) + " mm"));
        L.push(s.layout ? "The halves are turned with the cut faces up and put side by side on the floor." : "The halves stay where they are, pegs in their holes.");
        if (!s.ok) L.push("Something is wrong with this result, so it cannot be used. Try another cut position.");
        return L.join("\n");
      };
      go.addEventListener("click", async () => {
        if (busy) return; part = partNow(); if (!part) { msg.textContent = "That part is gone."; return; }
        msg.style.color = "#E5E1F5"; reset(); const why = refuse(part); if (why) { msg.style.color = "#fca5a5"; msg.textContent = why; return; }
        busy = true; go.disabled = true; close.disabled = true; msg.textContent = "Cutting on this computer…";
        try {
          if (window.SyokMesh3DPro && window.SyokMesh3DPro.engine) await window.SyokMesh3DPro.engine(); if (closed) return;
          await new Promise((r) => setTimeout(r, 30));
          const rng = planeRange(part, sel.value), r = splitPart(part, { axis: sel.value, at: rng.min + (rng.size * slider.value) / 100, pegDiameter: dia.value, pegLength: len.value, clearance: clr.value, count: cnt.value, layout: lay.checked });
          msg.textContent = describe(r.stats); if (r.stats.ok) { result = r; apply.style.display = ""; } else { msg.style.color = "#fca5a5"; }
        } catch (err) { msg.style.color = "#fca5a5"; msg.textContent = err.message; }
        busy = false; go.disabled = false; close.disabled = false;
      });
      apply.addEventListener("click", () => {
        if (!result || busy) return; part = partNow(); if (!part) { msg.textContent = "That part is gone."; return; }
        try {
          const op = Object.assign({ op: OP, target: { part: name } }, encodeResult(part, result, halfNames(name, a.S.hist.model)));
          const ok = ctx.run([op], "Split " + name + " into two halves with " + result.stats.placedPegs + " peg" + (result.stats.placedPegs === 1 ? "" : "s") + " (" + op.nameA + ", " + op.nameB + ").");
          if (!ok) { msg.style.color = "#fca5a5"; msg.textContent = "Nothing was changed. The reason is shown in the message bar above; fix it and press Apply again."; return; }
          result = null; apply.style.display = "none"; msg.style.color = "#E5E1F5"; msg.textContent = "Done. Use Undo (Ctrl+Z) to get the whole part back.";
        } catch (err) { msg.style.color = "#fca5a5"; msg.textContent = "Could not apply: " + err.message; }
      });
    }
    window.SyokMesh3DExt.add({ id: "split-pins", menu: "Tools", label: "✂️ Split for printing…", run: openDialog });
  }

  const api = { toWork, fromWork, planeRange, planePosition, sectionSegments, sectionArea, faceDistance, columnRoom, placePegs, checkOptions, refuse, splitPart, encodeResult, halfNames, LIMITS, OP };
  if (typeof module !== "undefined" && module.exports) module.exports = api;
  root.SyokMesh3DSplitPins = Object.assign(root.SyokMesh3DSplitPins || {}, api);
})(typeof window !== "undefined" ? window : globalThis);
