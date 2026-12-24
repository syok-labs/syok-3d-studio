/*
 * Syok AI — 🧊 3D Studio: "🧱 Restyle: blocks, voxels, Voronoi…" under the Tools menu.
 * Written for this studio, MIT licence. Clean-room: no code from other products.
 *
 * Turns the picked part into a NEW part with a different look, from geometry alone (no AI, nothing is sent anywhere):
 *   Voxels   solid cubes on a grid. The part is sampled at the middle of every cube (a ray through the part counts how often it
 *            crosses the surface); inner faces are left out, so the result is ONE closed surface.
 *   Blocks   the same idea with flat bricks (width and height set separately) and an optional small round stud on top of every
 *            brick that has nothing above it.
 *   Voronoi  a "crystal" look: random points (from a seed you can see and change) inside the part's box; every point owns the
 *            region closer to it than to any other point; the region is shrunk by half the gap on each side so neighbours stay
 *            apart, then cut out of the part by the Manifold engine the studio already loads (app/vendor/manifold).
 *
 *   settingsProblem(o) / withDefaults(o)   settings that cannot be used (plain words) or null
 *   refusePart(part, style)                reasons the part cannot be restyled (plain words) or null
 *   planGrid(box, cx, cy, cz)              grid size from the part's box ONLY (checked before any heavy work)
 *   estimateTriangles(part, o)             how many triangles the voxel styles will make, from the surface area (before any heavy work)
 *   voxelGrid(part, o, fix)                the sampled cubes (fix: also remove pinched corners and edges so the surface stays a manifold)
 *   voxelMesh(grid, o)                     the closed surface of the cubes (and studs)
 *   voronoiMesh(part, o)                   the crystal cells
 *   restyle(part, o)                       the whole job → { pos, idx, stats } or throws Error("plain words"); the part is not changed
 *   analyse(pos, idx)                      independent checks: open edges, edges used wrongly, degenerate triangles, volume
 *   op restyle_apply                       data-carrying op (finished geometry as base64): ONE undo step, replays with no recalculation
 *
 * Units are millimetres, y is up. Honest limits (also shown in the dialog): the part must be watertight; a part with paint strokes
 * is refused; at most 200,000 triangles come out; the voxel grid is limited to 2,000,000 cubes (counted from the part's size
 * before any work starts); Voronoi takes 2 to 200 cells and a part of up to 30,000 triangles. A voxel result follows the part
 * to within about one cube; cubes are exact squares, so the result can be up to one cube bigger than the part on each side.
 */
(function (root) {
  "use strict";
  const C = root.SyokMesh3DCore || (typeof require !== "undefined" ? (function () { try { return require("./mesh3d-core.js"); } catch (e) { return null; } })() : null);
  const P = root.SyokMesh3DPro || (typeof require !== "undefined" ? (function () { try { return require("./mesh3d-pro-core.js"); } catch (e) { return null; } })() : null);
  const OP = "restyle_apply";
  const LIMITS = { MAX_OUT_TRIS: 200000, MAX_IN_TRIS_GRID: 300000, MAX_IN_TRIS_VORONOI: 30000, MAX_GRID_CELLS: 2000000, CELL_MIN: 0.2, CELL_MAX: 100, VOR_MIN: 2, VOR_MAX: 200, GAP_MIN: 0.2, GAP_MAX: 10, SEED_MAX: 4294967295, STUD_SEG: 16, STUD_R_FRAC: 0.3, STUD_H_FRAC: 0.25, MIN_CELL_MM3: 0.01, MAX_POINTS_IN_OP: 400000, MAX_TRIS_IN_OP: 400000, PAD: 2, MAX_SWEEPS: 64 };
  const STUD_TRIS_EXTRA = 4 * (1 + 4) + 3 * LIMITS.STUD_SEG - 2; // a top face with a stud has 4 × 5 triangles in the ring, 2 × SEG in the wall and SEG in the cap, instead of 2
  const DEFAULTS = { style: "voxels", cellMm: 2, heightMm: 2.4, studs: true, cells: 30, gapMm: 0.6, seed: 12345, keep: true };
  const STYLES = ["voxels", "blocks", "voronoi"];
  const isNum = (v) => typeof v === "number" && Number.isFinite(v);
  const fmt = (n) => Math.round(n).toLocaleString("en-US");
  const triIdx = (p) => p.idx || Uint32Array.from({ length: p.pos.length / 3 }, (_, i) => i);
  const hasStrokes = (p) => !!(p && p.paint && Array.isArray(p.paint.chunks) && p.paint.chunks.length);
  const now = () => (typeof performance !== "undefined" && performance.now ? performance.now() : Date.now());

  // ---------------------------------------------------------------- base64 for typed arrays (same idea as the other data-carrying ops)
  function toB64(u8) {
    if (typeof Buffer !== "undefined") return Buffer.from(u8.buffer, u8.byteOffset, u8.byteLength).toString("base64");
    let s = ""; for (let i = 0; i < u8.length; i += 0x8000) s += String.fromCharCode.apply(null, u8.subarray(i, i + 0x8000)); return btoa(s);
  }
  function fromB64(str) {
    if (typeof str !== "string" || /[^A-Za-z0-9+/=]/.test(str)) throw new Error("restyle_apply: a data field is not valid base64.");
    if (typeof Buffer !== "undefined") { const b = Buffer.from(str, "base64"); return new Uint8Array(b.buffer.slice(b.byteOffset, b.byteOffset + b.byteLength)); }
    const s = atob(str), u = new Uint8Array(s.length); for (let i = 0; i < s.length; i++) u[i] = s.charCodeAt(i); return u;
  }
  const enc = (a) => toB64(new Uint8Array(a.buffer.slice(a.byteOffset, a.byteOffset + a.byteLength)));
  const decF32 = (s) => { const u = fromB64(s); if (u.length % 4) throw new Error("restyle_apply: bad data length."); return new Float32Array(u.buffer, u.byteOffset, u.length / 4); };
  const decU32 = (s) => { const u = fromB64(s); if (u.length % 4) throw new Error("restyle_apply: bad data length."); return new Uint32Array(u.buffer, u.byteOffset, u.length / 4); };

  // ---------------------------------------------------------------- settings, in plain words
  function withDefaults(o) { const r = Object.assign({}, DEFAULTS); if (o) for (const k of Object.keys(DEFAULTS)) if (o[k] !== undefined) r[k] = o[k]; return r; }
  function settingsProblem(o) {
    const s = withDefaults(o), L = LIMITS;
    if (STYLES.indexOf(s.style) < 0) return "The style must be voxels, blocks or Voronoi.";
    if (typeof s.keep !== "boolean") return "“Keep the original” must be on or off.";
    if (s.style === "voxels" || s.style === "blocks") {
      if (!isNum(s.cellMm)) return "The cube size is not a number.";
      if (s.cellMm < L.CELL_MIN || s.cellMm > L.CELL_MAX) return (s.style === "blocks" ? "Brick width" : "Cube size") + " must be between " + L.CELL_MIN + " and " + L.CELL_MAX + " mm.";
    }
    if (s.style === "blocks") {
      if (!isNum(s.heightMm)) return "The brick height is not a number.";
      if (s.heightMm < L.CELL_MIN || s.heightMm > L.CELL_MAX) return "Brick height must be between " + L.CELL_MIN + " and " + L.CELL_MAX + " mm.";
      if (typeof s.studs !== "boolean") return "“Studs” must be on or off.";
    }
    if (s.style === "voronoi") {
      if (!Number.isInteger(s.cells) || s.cells < L.VOR_MIN || s.cells > L.VOR_MAX) return "The number of cells must be a whole number from " + L.VOR_MIN + " to " + L.VOR_MAX + ".";
      if (!isNum(s.gapMm) || s.gapMm < L.GAP_MIN || s.gapMm > L.GAP_MAX) return "The gap between cells must be between " + L.GAP_MIN + " and " + L.GAP_MAX + " mm.";
      if (!Number.isInteger(s.seed) || s.seed < 0 || s.seed > L.SEED_MAX) return "The seed must be a whole number from 0 to " + fmt(L.SEED_MAX) + ".";
    }
    return null;
  }

  // ---------------------------------------------------------------- independent checks of a finished mesh
  /** Points within 1/10000 mm count as one point. Counts open edges, edges used by more than two triangles, edges used twice the same way, degenerate triangles, volume. */
  function analyse(pos, idx) {
    const nt = idx.length / 3, nv = pos.length / 3, id = new Map(), map = new Int32Array(nv).fill(-1), edges = new Map(); let degenerate = 0, badIndex = 0, vol = 0;
    const at = (i) => { if (map[i] >= 0) return map[i]; const k = Math.round(pos[i * 3] * 1e4) + "," + Math.round(pos[i * 3 + 1] * 1e4) + "," + Math.round(pos[i * 3 + 2] * 1e4); let v = id.get(k); if (v === undefined) { v = id.size; id.set(k, v); } return (map[i] = v); };
    for (let t = 0; t < nt; t++) {
      const a = idx[t * 3], b = idx[t * 3 + 1], c = idx[t * 3 + 2];
      if (!(a < nv && b < nv && c < nv)) { badIndex++; continue; }
      const A = a * 3, B = b * 3, Cc = c * 3;
      vol += (pos[A] * (pos[B + 1] * pos[Cc + 2] - pos[B + 2] * pos[Cc + 1]) - pos[A + 1] * (pos[B] * pos[Cc + 2] - pos[B + 2] * pos[Cc]) + pos[A + 2] * (pos[B] * pos[Cc + 1] - pos[B + 1] * pos[Cc])) / 6;
      const p = at(a), q = at(b), r = at(c);
      if (p === q || q === r || p === r) { degenerate++; continue; }
      const e = [p, q, q, r, r, p];
      for (let k = 0; k < 6; k += 2) { const u = e[k], w = e[k + 1], lo = u < w ? u : w, hi = u < w ? w : u, key = lo * 4294967296 + hi; edges.set(key, (edges.get(key) || 0) + (u < w ? 1 : 65536)); }
    }
    let open = 0, nonManifold = 0, sameWay = 0;
    for (const v of edges.values()) { const f = v & 65535, r = v >>> 16; if (f + r === 1) open++; else if (f + r > 2) nonManifold++; else if (f === 2 || r === 2) sameWay++; }
    return { triangles: nt, points: nv, edges: edges.size, openEdges: open, nonManifoldEdges: nonManifold, sameWayEdges: sameWay, degenerate, badIndex, volumeMm3: vol, watertight: edges.size > 0 && open === 0 && nonManifold === 0 && sameWay === 0 && degenerate === 0 && badIndex === 0 && vol > 0 };
  }
  function boxOf(pos) {
    const mn = [Infinity, Infinity, Infinity], mx = [-Infinity, -Infinity, -Infinity];
    for (let i = 0; i < pos.length; i += 3) for (let k = 0; k < 3; k++) { const v = pos[i + k]; if (v < mn[k]) mn[k] = v; if (v > mx[k]) mx[k] = v; }
    return { min: mn, max: mx, size: [mx[0] - mn[0], mx[1] - mn[1], mx[2] - mn[2]], center: [(mx[0] + mn[0]) / 2, (mx[1] + mn[1]) / 2, (mx[2] + mn[2]) / 2] };
  }
  function volumeOf(pos, idx) {
    let v = 0; for (let k = 0; k < idx.length; k += 3) { const a = idx[k] * 3, b = idx[k + 1] * 3, c = idx[k + 2] * 3; v += (pos[a] * (pos[b + 1] * pos[c + 2] - pos[b + 2] * pos[c + 1]) - pos[a + 1] * (pos[b] * pos[c + 2] - pos[b + 2] * pos[c]) + pos[a + 2] * (pos[b] * pos[c + 1] - pos[b + 1] * pos[c])) / 6; }
    return v;
  }

  // ---------------------------------------------------------------- refusing parts, in plain words
  /** Cheap reasons (counts, numbers, paint, size) this part cannot be restyled, in plain words, or null. Nothing heavy is done here. */
  function refuseBasic(part, style) {
    if (!part || !part.pos || part.pos.length < 9 || part.pos.length % 3) return "This part has no surface to restyle.";
    for (let i = 0; i < part.pos.length; i++) if (!Number.isFinite(part.pos[i])) return "This part has an invalid point (not a number).";
    const idx = triIdx(part), nt = idx.length / 3, nv = part.pos.length / 3;
    if (idx.length % 3 || nt < 4) return "This part has too few triangles to restyle.";
    for (let i = 0; i < idx.length; i++) if (!(idx[i] < nv)) return "This part has a triangle that uses a point that does not exist.";
    const lim = style === "voronoi" ? LIMITS.MAX_IN_TRIS_VORONOI : LIMITS.MAX_IN_TRIS_GRID;
    if (nt > lim) return "This part has " + fmt(nt) + " triangles; for this style the limit is " + fmt(lim) + ". Use “Reduce triangles” first.";
    if (hasStrokes(part)) return "This part has paint strokes, which the new part cannot keep. Bake or remove the paint first.";
    const b = boxOf(part.pos); if (!(b.size[0] > 0 && b.size[1] > 0 && b.size[2] > 0)) return "This part is flat (it has no thickness in one direction), so it is not a solid.";
    if (!(Math.max(b.size[0], b.size[1], b.size[2]) < 1e6)) return "This part is more than a kilometre across, which is far outside what this tool is made for.";
    return null;
  }
  /** The heavier check: the surface must be closed (no gaps, no edge shared by three faces) so there is a clear inside. */
  function refuseOpen(part) {
    const idx = triIdx(part), a = analyse(part.pos, idx);
    if (a.openEdges || a.nonManifoldEdges || a.sameWayEdges || a.degenerate) return "This part is not watertight (" + (a.openEdges ? fmt(a.openEdges) + " open edges" : a.nonManifoldEdges ? fmt(a.nonManifoldEdges) + " edges shared by more than two triangles" : a.sameWayEdges ? fmt(a.sameWayEdges) + " faces turned the wrong way" : fmt(a.degenerate) + " broken triangles") + "), so there is no clear inside to fill. Use Tools ▸ Check and repair first, then try again.";
    if (!(Math.abs(a.volumeMm3) > 1e-9)) return "This part has no volume.";
    return null;
  }
  /** Every reason this part cannot be restyled (plain words), or null. */
  function refusePart(part, style) { return refuseBasic(part, style) || refuseOpen(part); }

  // ---------------------------------------------------------------- the grid (planned from the box alone)
  /** Cubes across x, y, z (without padding) and the padded totals. Throws plain words when the grid would be too big. */
  function planGrid(box, cx, cy, cz) {
    const c = [cx, cy, cz], n = [0, 0, 0], N = [0, 0, 0];
    for (let a = 0; a < 3; a++) { n[a] = Math.max(1, Math.ceil(box.size[a] / c[a] - 1e-9)); N[a] = n[a] + 2 * LIMITS.PAD; }
    const total = N[0] * N[1] * N[2];
    if (!(total <= LIMITS.MAX_GRID_CELLS)) {
      const need = Math.cbrt((box.size[0] * box.size[1] * box.size[2]) / LIMITS.MAX_GRID_CELLS);
      throw new Error("With this size the grid would need " + fmt(total) + " cubes (the limit is " + fmt(LIMITS.MAX_GRID_CELLS) + "). Use a cube size of about " + (Math.ceil(need * 10) / 10 + 0.1).toFixed(1) + " mm or more for this part.");
    }
    return { n, N, total };
  }
  /** Sizes of one cube for the style: voxels are cubes; blocks have their own width (x and z) and height (y). */
  const cellOf = (s) => (s.style === "blocks" ? [s.cellMm, s.heightMm, s.cellMm] : [s.cellMm, s.cellMm, s.cellMm]);
  /**
   * How many triangles the voxel styles will make, from the surface area alone: every ray along an axis crosses a face of the grid
   * each time it crosses the surface, so the faces ≈ Σ (triangle area × |normal component| / area of one cube face) over the three axes.
   */
  function estimateTriangles(part, o) {
    const s = withDefaults(o), [cx, cy, cz] = cellOf(s), pos = part.pos, idx = triIdx(part); let fx = 0, fy = 0, fz = 0;
    for (let k = 0; k < idx.length; k += 3) {
      const a = idx[k] * 3, b = idx[k + 1] * 3, c = idx[k + 2] * 3, ux = pos[b] - pos[a], uy = pos[b + 1] - pos[a + 1], uz = pos[b + 2] - pos[a + 2], vx = pos[c] - pos[a], vy = pos[c + 1] - pos[a + 1], vz = pos[c + 2] - pos[a + 2];
      fx += Math.abs(uy * vz - uz * vy) / 2; fy += Math.abs(uz * vx - ux * vz) / 2; fz += Math.abs(ux * vy - uy * vx) / 2; // projected areas on the three planes
    }
    const faces = fx / (cy * cz) + fy / (cx * cz) + fz / (cx * cy), tops = fy / 2 / (cx * cz);
    return Math.round(2 * faces + (s.style === "blocks" && s.studs ? tops * STUD_TRIS_EXTRA : 0));
  }

  // ---------------------------------------------------------------- voxels: sample the part at the middle of every cube
  const JX = 0.0137, JZ = 0.0291; // the ray is a hair off the middle (a fixed, odd fraction of a cube) so that it never runs along an edge of the part
  /** Table: for every one of the 256 ways the 8 cubes around a grid corner can be filled, which empty cube to fill to remove a pinch (-1 = fine). */
  const FIX = (function () {
    const comps = (m) => { let seen = 0, n = 0; for (let s0 = 0; s0 < 8; s0++) { if (!((m >> s0) & 1) || ((seen >> s0) & 1)) continue; n++; const st = [s0]; seen |= 1 << s0; while (st.length) { const q = st.pop(); for (let ax = 0; ax < 3; ax++) { const t = q ^ (1 << ax); if (((m >> t) & 1) && !((seen >> t) & 1)) { seen |= 1 << t; st.push(t); } } } } return n; };
    const diag = (m) => { let n = 0; for (let ax = 0; ax < 3; ax++) for (let side = 0; side < 2; side++) { const u = (ax + 1) % 3, v = (ax + 2) % 3, cell = (bu, bv) => (m >> ((side << ax) | (bu << u) | (bv << v))) & 1, f00 = cell(0, 0), f11 = cell(1, 1), f01 = cell(0, 1), f10 = cell(1, 0); if ((f00 && f11 && !f01 && !f10) || (f01 && f10 && !f00 && !f11)) n++; } return n; };
    const score = (m) => Math.max(0, comps(m) - 1) + diag(m), out = new Int8Array(256).fill(-1);
    for (let m = 1; m < 255; m++) { if (!score(m)) continue; let best = -1, bs = 1e9; for (let b = 0; b < 8; b++) if (!((m >> b) & 1)) { const sc = score(m | (1 << b)); if (sc < bs) { bs = sc; best = b; } } out[m] = best; }
    return out;
  })();
  /**
   * The sampled cubes. o: { style, cellMm, heightMm }. Returns { N: [Nx,Ny,Nz], n, origin, cell, cells (Uint8Array, index (k·Ny + j)·Nx + i), filled, badColumns, fixed }.
   * fix = false leaves the raw samples (used by tests to prove the repair does something).
   */
  function voxelGrid(part, o, fix) {
    const s = withDefaults(o), cell = cellOf(s), idx = triIdx(part), pos = part.pos, box = boxOf(pos), plan = planGrid(box, cell[0], cell[1], cell[2]);
    const [Nx, Ny, Nz] = plan.N, org = [0, 1, 2].map((a) => box.center[a] - (plan.n[a] * cell[a]) / 2 - LIMITS.PAD * cell[a]);
    const cells = new Uint8Array(Nx * Ny * Nz), cols = new Array(Nx * Nz);
    for (let t = 0; t < idx.length; t += 3) {
      const a = idx[t] * 3, b = idx[t + 1] * 3, c = idx[t + 2] * 3, x0 = pos[a], y0 = pos[a + 1], z0 = pos[a + 2], x1 = pos[b], y1 = pos[b + 1], z1 = pos[b + 2], x2 = pos[c], y2 = pos[c + 1], z2 = pos[c + 2];
      const den = (z1 - z2) * (x0 - x2) + (x2 - x1) * (z0 - z2); if (den === 0) continue;
      const i0 = Math.max(0, Math.ceil((Math.min(x0, x1, x2) - org[0]) / cell[0] - 0.5 - JX)), i1 = Math.min(Nx - 1, Math.floor((Math.max(x0, x1, x2) - org[0]) / cell[0] - 0.5 - JX));
      const k0 = Math.max(0, Math.ceil((Math.min(z0, z1, z2) - org[2]) / cell[2] - 0.5 - JZ)), k1 = Math.min(Nz - 1, Math.floor((Math.max(z0, z1, z2) - org[2]) / cell[2] - 0.5 - JZ));
      for (let i = i0; i <= i1; i++) {
        const px = org[0] + (i + 0.5 + JX) * cell[0];
        for (let k = k0; k <= k1; k++) {
          const pz = org[2] + (k + 0.5 + JZ) * cell[2], l0 = ((z1 - z2) * (px - x2) + (x2 - x1) * (pz - z2)) / den, l1 = ((z2 - z0) * (px - x2) + (x0 - x2) * (pz - z2)) / den, l2 = 1 - l0 - l1;
          if (l0 < 0 || l1 < 0 || l2 < 0) continue;
          const col = k * Nx + i; (cols[col] || (cols[col] = [])).push(l0 * y0 + l1 * y1 + l2 * y2);
        }
      }
    }
    let bad = 0;
    for (let k = 0; k < Nz; k++) for (let i = 0; i < Nx; i++) {
      const arr = cols[k * Nx + i]; if (!arr) continue; arr.sort((p, q) => p - q); if (arr.length & 1) bad++;
      for (let q = 0; q + 1 < arr.length; q += 2) { const j0 = Math.max(0, Math.ceil((arr[q] - org[1]) / cell[1] - 0.5)), j1 = Math.min(Ny - 1, Math.ceil((arr[q + 1] - org[1]) / cell[1] - 0.5) - 1); for (let j = j0; j <= j1; j++) cells[(k * Ny + j) * Nx + i] = 1; }
    }
    const grid = { N: [Nx, Ny, Nz], n: plan.n, origin: org, cell, cells, filled: 0, badColumns: bad, fixed: 0 };
    if (fix !== false) { grid.fixed = fixPinches(grid); if (grid.fixed < 0) throw new Error("The cubes could not be joined into one clean surface. Try another cube size."); }
    for (let q = 0; q < cells.length; q++) grid.filled += cells[q];
    return grid;
  }
  /** Fills the cubes that make the surface touch itself along an edge or at a corner. Returns how many were filled, or -1 when it did not settle. */
  function fixPinches(g) {
    const [Nx, Ny, Nz] = g.N, cells = g.cells; let added = 0;
    const at = (i, j, k) => (k * Ny + j) * Nx + i;
    for (let sweep = 0; sweep < LIMITS.MAX_SWEEPS; sweep++) {
      let changed = 0;
      for (let vk = 1; vk < Nz; vk++) for (let vj = 1; vj < Ny; vj++) for (let vi = 1; vi < Nx; vi++) {
        const base = at(vi - 1, vj - 1, vk - 1);
        const m = cells[base] | (cells[base + 1] << 1) | (cells[base + Nx] << 2) | (cells[base + Nx + 1] << 3) | (cells[base + Nx * Ny] << 4) | (cells[base + Nx * Ny + 1] << 5) | (cells[base + Nx * Ny + Nx] << 6) | (cells[base + Nx * Ny + Nx + 1] << 7);
        if (m === 0 || m === 255) continue; const f = FIX[m]; if (f < 0) continue;
        const ci = vi - 1 + (f & 1), cj = vj - 1 + ((f >> 1) & 1), ck = vk - 1 + ((f >> 2) & 1);
        if (ci < 1 || cj < 1 || ck < 1 || ci > Nx - 2 || cj > Ny - 2 || ck > Nz - 2) return -1;
        cells[at(ci, cj, ck)] = 1; changed++; added++;
      }
      if (!changed) return added;
    }
    return -1;
  }
  /** Exact number of triangles the surface of this grid will have (counted before building anything). */
  function countTriangles(g, studs) {
    const [Nx, Ny, Nz] = g.N, c = g.cells; let faces = 0, tops = 0;
    for (let k = 0; k < Nz; k++) for (let j = 0; j < Ny; j++) for (let i = 0; i < Nx; i++) {
      const q = (k * Ny + j) * Nx + i; if (!c[q]) continue;
      if (!c[q - 1]) faces++; if (!c[q + 1]) faces++; if (!c[q - Nx * Ny]) faces++; if (!c[q + Nx * Ny]) faces++; if (!c[q - Nx]) faces++; if (!c[q + Nx]) { faces++; tops++; }
    }
    return { faces, tops, triangles: 2 * faces + (studs ? tops * STUD_TRIS_EXTRA : 0) };
  }
  /** The closed surface of the grid. o: { studs }. Triangles run counter-clockwise seen from outside. */
  function voxelMesh(g, o) {
    const studs = !!(o && o.studs), [Nx, Ny, Nz] = g.N, c = g.cells, [cx, cy, cz] = g.cell, org = g.origin, VX = Nx + 1, VY = Ny + 1;
    const vid = new Int32Array(VX * VY * (Nz + 1)).fill(-1), P3 = [], tri = [];
    const V = (i, j, k) => { const key = (k * VY + j) * VX + i; let v = vid[key]; if (v < 0) { v = P3.length / 3; vid[key] = v; P3.push(org[0] + i * cx, org[1] + j * cy, org[2] + k * cz); } return v; };
    const extra = (x, y, z) => { P3.push(x, y, z); return P3.length / 3 - 1; };
    const quad = (a, b, d, e) => { tri.push(a, b, d, a, d, e); };
    const ny = (a, b, d) => (P3[b * 3 + 2] - P3[a * 3 + 2]) * (P3[d * 3] - P3[a * 3]) - (P3[b * 3] - P3[a * 3]) * (P3[d * 3 + 2] - P3[a * 3 + 2]); // y part of the facing of a triangle
    const up = (a, b, d) => { if (ny(a, b, d) >= 0) tri.push(a, b, d); else tri.push(a, d, b); }; // a triangle in the top plane, facing +y
    const r = studs ? Math.min(cx, cz) * LIMITS.STUD_R_FRAC : 0, sh = studs ? Math.min(cx, cz) * LIMITS.STUD_H_FRAC : 0, SEG = LIMITS.STUD_SEG; let studCount = 0;
    const cosS = [], sinS = []; for (let m = 0; m < SEG; m++) { const th = Math.PI / 4 + (m * 2 * Math.PI) / SEG; cosS.push(Math.cos(th)); sinS.push(Math.sin(th)); }
    for (let k = 0; k < Nz; k++) for (let j = 0; j < Ny; j++) for (let i = 0; i < Nx; i++) {
      const q = (k * Ny + j) * Nx + i; if (!c[q]) continue;
      if (!c[q + 1]) quad(V(i + 1, j, k), V(i + 1, j + 1, k), V(i + 1, j + 1, k + 1), V(i + 1, j, k + 1));
      if (!c[q - 1]) quad(V(i, j, k), V(i, j, k + 1), V(i, j + 1, k + 1), V(i, j + 1, k));
      if (!c[q - Nx]) quad(V(i, j, k), V(i + 1, j, k), V(i + 1, j, k + 1), V(i, j, k + 1));
      if (!c[q + Nx * Ny]) quad(V(i, j, k + 1), V(i + 1, j, k + 1), V(i + 1, j + 1, k + 1), V(i, j + 1, k + 1));
      if (!c[q - Nx * Ny]) quad(V(i, j, k), V(i, j + 1, k), V(i + 1, j + 1, k), V(i + 1, j, k));
      if (!c[q + Nx]) {
        const a = V(i, j + 1, k), b = V(i, j + 1, k + 1), d = V(i + 1, j + 1, k + 1), e = V(i + 1, j + 1, k);
        if (!studs) { quad(a, b, d, e); continue; }
        // the top face with a round hole in it (the stud stands in the hole): corners at 45°, 135°, 225°, 315° around the middle, ring points every 22.5°
        const xm = org[0] + (i + 0.5) * cx, zm = org[2] + (k + 0.5) * cz, yT = org[1] + (j + 1) * cy, corner = [d, b, a, e], ring0 = [], ring1 = [];
        for (let m = 0; m < SEG; m++) ring0.push(extra(xm + r * cosS[m], yT, zm + r * sinS[m]));
        for (let sd = 0; sd < 4; sd++) {
          const c0 = corner[sd], c1 = corner[(sd + 1) % 4], arc = []; for (let m = 0; m <= SEG / 4; m++) arc.push(ring0[(sd * (SEG / 4) + m) % SEG]);
          const mid = SEG / 8; up(c0, c1, arc[mid]);
          for (let m = 0; m < mid; m++) up(c0, arc[m], arc[m + 1]);
          for (let m = mid; m < SEG / 4; m++) up(c1, arc[m], arc[m + 1]);
        }
        for (let m = 0; m < SEG; m++) ring1.push(extra(xm + r * cosS[m], yT + sh, zm + r * sinS[m]));
        for (let m = 0; m < SEG; m++) { // the wall of the stud, facing away from its middle
          const m2 = (m + 1) % SEG, a0 = ring0[m], b0 = ring0[m2], b1 = ring1[m2], a1 = ring1[m], mx = (P3[a0 * 3] + P3[b0 * 3]) / 2 - xm, mz = (P3[a0 * 3 + 2] + P3[b0 * 3 + 2]) / 2 - zm;
          // normal of (a0, b0, b1) = (b0 - a0) × (b1 - a0); its x and z parts against the outward direction
          const ux = P3[b0 * 3] - P3[a0 * 3], uy = P3[b0 * 3 + 1] - P3[a0 * 3 + 1], uz = P3[b0 * 3 + 2] - P3[a0 * 3 + 2], vx = P3[b1 * 3] - P3[a0 * 3], vy = P3[b1 * 3 + 1] - P3[a0 * 3 + 1], vz = P3[b1 * 3 + 2] - P3[a0 * 3 + 2];
          const nx = uy * vz - uz * vy, nz = ux * vy - uy * vx;
          if (nx * mx + nz * mz >= 0) quad(a0, b0, b1, a1); else quad(a0, a1, b1, b0);
        }
        const cm = extra(xm, yT + sh, zm); for (let m = 0; m < SEG; m++) up(cm, ring1[m], ring1[(m + 1) % SEG]);
        studCount++;
      }
    }
    return { pos: Float32Array.from(P3), idx: Uint32Array.from(tri), studs: studCount };
  }

  // ---------------------------------------------------------------- Voronoi
  /** A small, well-known 32-bit generator (mulberry32): the same seed always gives the same numbers on every device. */
  function rng(seed) { let a = seed >>> 0; return function () { a = (a + 0x6d2b79f5) >>> 0; let t = a; t = Math.imul(t ^ (t >>> 15), t | 1); t ^= t + Math.imul(t ^ (t >>> 7), t | 61); return ((t ^ (t >>> 14)) >>> 0) / 4294967296; }; }
  /** `count` points inside the box, from the seed. Points closer together than 1 µm are dropped (their cell would be empty). */
  function seedPoints(box, count, seed) {
    const r = rng(seed), pts = [];
    for (let i = 0; i < count; i++) { const p = [box.min[0] + r() * box.size[0], box.min[1] + r() * box.size[1], box.min[2] + r() * box.size[2]]; if (!pts.some((q) => Math.hypot(q[0] - p[0], q[1] - p[1], q[2] - p[2]) < 1e-3)) pts.push(p); }
    return pts;
  }
  const boxPoly = (b) => { const [x0, y0, z0] = b.min, [x1, y1, z1] = b.max; return [[[x1, y0, z0], [x1, y1, z0], [x1, y1, z1], [x1, y0, z1]], [[x0, y0, z0], [x0, y0, z1], [x0, y1, z1], [x0, y1, z0]], [[x0, y1, z0], [x0, y1, z1], [x1, y1, z1], [x1, y1, z0]], [[x0, y0, z0], [x1, y0, z0], [x1, y0, z1], [x0, y0, z1]], [[x0, y0, z1], [x1, y0, z1], [x1, y1, z1], [x0, y1, z1]], [[x0, y0, z0], [x0, y1, z0], [x1, y1, z0], [x1, y0, z0]]]; };
  const EPS = 1e-9;
  /** Keeps the side of a convex solid (a list of convex faces, counter-clockwise from outside) where u·x ≤ d. Returns the new list, or null when nothing is left. */
  function clipPoly(faces, u, d) {
    const out = [], capPts = [], dot = (p) => u[0] * p[0] + u[1] * p[1] + u[2] * p[2] - d; let flat = false;
    const cut = (p, q, dp, dq) => { if (Math.abs(dp) <= EPS) return p; if (Math.abs(dq) <= EPS) return q; if (p[0] > q[0] || (p[0] === q[0] && (p[1] > q[1] || (p[1] === q[1] && p[2] > q[2])))) { const t = p; p = q; q = t; const td = dp; dp = dq; dq = td; } const t = dp / (dp - dq); return [p[0] + t * (q[0] - p[0]), p[1] + t * (q[1] - p[1]), p[2] + t * (q[2] - p[2])]; };
    for (const f of faces) {
      const n = f.length, dist = f.map(dot); let anyOut = false, allOn = true;
      for (let i = 0; i < n; i++) { if (dist[i] > EPS) anyOut = true; if (Math.abs(dist[i]) > EPS) allOn = false; }
      if (!anyOut) { out.push(f); for (let i = 0; i < n; i++) if (Math.abs(dist[i]) <= EPS) capPts.push(f[i]); if (allOn) flat = true; continue; }
      const poly = [];
      for (let i = 0; i < n; i++) {
        const j = (i + 1) % n, inI = dist[i] <= EPS, inJ = dist[j] <= EPS;
        if (inI) { poly.push(f[i]); if (Math.abs(dist[i]) <= EPS) capPts.push(f[i]); }
        if (inI !== inJ) { const q = cut(f[i], f[j], dist[i], dist[j]); if (q !== f[i] && q !== f[j]) poly.push(q); capPts.push(q); }
      }
      const clean = poly.filter((p, i) => { const q = poly[(i + 1) % poly.length]; return !(p[0] === q[0] && p[1] === q[1] && p[2] === q[2]); });
      if (clean.length >= 3) out.push(clean);
    }
    if (out.length < 3) return null;
    if (!flat) {
      const uniq = new Map(); for (const p of capPts) { const k = Math.round(p[0] * 1e7) + "," + Math.round(p[1] * 1e7) + "," + Math.round(p[2] * 1e7); if (!uniq.has(k)) uniq.set(k, p); }
      const pts = [...uniq.values()]; if (pts.length >= 3) {
        let cx = 0, cy = 0, cz = 0; for (const p of pts) { cx += p[0]; cy += p[1]; cz += p[2]; } cx /= pts.length; cy /= pts.length; cz /= pts.length;
        const ax = Math.abs(u[0]) < 0.9 ? [1, 0, 0] : [0, 1, 0]; let e1 = [u[1] * ax[2] - u[2] * ax[1], u[2] * ax[0] - u[0] * ax[2], u[0] * ax[1] - u[1] * ax[0]]; const l1 = Math.hypot(e1[0], e1[1], e1[2]); e1 = e1.map((v) => v / l1);
        const e2 = [u[1] * e1[2] - u[2] * e1[1], u[2] * e1[0] - u[0] * e1[2], u[0] * e1[1] - u[1] * e1[0]];
        const ang = (p) => Math.atan2((p[0] - cx) * e2[0] + (p[1] - cy) * e2[1] + (p[2] - cz) * e2[2], (p[0] - cx) * e1[0] + (p[1] - cy) * e1[1] + (p[2] - cz) * e1[2]);
        pts.sort((p, q) => ang(p) - ang(q) || p[0] - q[0] || p[1] - q[1] || p[2] - q[2]); out.push(pts);
      }
    }
    return out.length >= 4 ? out : null;
  }
  /** A list of convex faces → indexed triangles (points that are exactly equal become one point). */
  function polyMesh(faces) {
    const id = new Map(), pos = [], idx = [];
    const at = (p) => { const k = p[0] + "|" + p[1] + "|" + p[2]; let v = id.get(k); if (v === undefined) { v = pos.length / 3; id.set(k, v); pos.push(p[0], p[1], p[2]); } return v; };
    for (const f of faces) { const v = f.map(at); for (let i = 1; i + 1 < v.length; i++) if (v[0] !== v[i] && v[i] !== v[i + 1] && v[0] !== v[i + 1]) idx.push(v[0], v[i], v[i + 1]); }
    return { pos: Float32Array.from(pos), idx: Uint32Array.from(idx) };
  }
  /** The crystal cells. o: { cells, gapMm, seed }. Returns { pos, idx, points, cellsMade, dropped, cellRanges }. */
  function voronoiMesh(part, o) {
    const s = withDefaults(o), idx = triIdx(part), box = boxOf(part.pos), pts = seedPoints(box, s.cells, s.seed), half = s.gapMm / 2;
    if (!P || !P.csg || !P.engineName || P.engineName() !== "manifold") throw new Error("The cutting engine is not ready yet (it loads when 3D Studio opens). Wait a moment and try again.");
    const big = { min: box.min.map((v) => v - 1), max: box.max.map((v) => v + 1) }, partG = { pos: part.pos, idx }, parts = [], ranges = []; let nPos = 0, nTri = 0, dropped = 0;
    for (let i = 0; i < pts.length; i++) {
      const pi = pts[i]; let poly = boxPoly(big);
      const order = pts.map((p, j) => [Math.hypot(p[0] - pi[0], p[1] - pi[1], p[2] - pi[2]), j]).filter((e) => e[1] !== i).sort((a, b) => a[0] - b[0] || a[1] - b[1]);
      for (const [dist, j] of order) {
        const pj = pts[j], u = [(pj[0] - pi[0]) / dist, (pj[1] - pi[1]) / dist, (pj[2] - pi[2]) / dist], d = u[0] * (pi[0] + pj[0]) / 2 + u[1] * (pi[1] + pj[1]) / 2 + u[2] * (pi[2] + pj[2]) / 2 - half;
        let hit = false; for (const f of poly) { for (const p of f) if (u[0] * p[0] + u[1] * p[1] + u[2] * p[2] - d > EPS) { hit = true; break; } if (hit) break; }
        if (!hit) continue; poly = clipPoly(poly, u, d); if (!poly) break;
      }
      if (!poly) { dropped++; continue; }
      let cut; try { cut = P.csg(partG, polyMesh(poly), "intersect"); } catch (e) { throw new Error("The cutting engine failed on cell " + (i + 1) + ": " + e.message); }
      if (!cut || !cut.idx.length || volumeOf(cut.pos, cut.idx) < LIMITS.MIN_CELL_MM3) { dropped++; continue; }
      parts.push(cut); ranges.push({ point: i, triStart: nTri, triCount: cut.idx.length / 3 }); nPos += cut.pos.length; nTri += cut.idx.length / 3;
      if (nTri > LIMITS.MAX_OUT_TRIS * 1.5) throw new Error("This would make more than " + fmt(LIMITS.MAX_OUT_TRIS) + " triangles. Use fewer cells or a simpler part.");
    }
    const pos = new Float32Array(nPos), idxOut = new Uint32Array(nTri * 3); let po = 0, io = 0;
    for (const g of parts) { const base = po / 3; pos.set(g.pos, po); po += g.pos.length; for (let k = 0; k < g.idx.length; k++) idxOut[io++] = g.idx[k] + base; }
    return { pos, idx: idxOut, points: pts, cellsMade: parts.length, dropped, cellRanges: ranges };
  }

  // ---------------------------------------------------------------- the whole job
  /** part → { pos, idx, stats } or throws Error("plain words"). The part is not changed. */
  function restyle(part, opts) {
    const t0 = now(), why0 = settingsProblem(opts); if (why0) throw new Error(why0);
    const s = withDefaults(opts), why = refuseBasic(part, s.style); if (why) throw new Error(why);
    const idx = triIdx(part), origBox = boxOf(part.pos), notes = [];
    // the limits come first, from numbers that are cheap to get (the box, the surface area, the counts): nothing heavy has started yet
    let plan = null, estT = 0, studs = false;
    if (s.style === "voronoi") {
      estT = Math.round(2 * (idx.length / 3) + 60 * s.cells); if (estT > LIMITS.MAX_OUT_TRIS) throw new Error("This part and " + s.cells + " cells would make roughly " + fmt(estT) + " triangles; the limit is " + fmt(LIMITS.MAX_OUT_TRIS) + ". Use fewer cells or “Reduce triangles” first.");
    } else {
      const cell = cellOf(s); plan = planGrid(origBox, cell[0], cell[1], cell[2]); studs = s.style === "blocks" && s.studs; estT = estimateTriangles(part, s);
      if (estT > LIMITS.MAX_OUT_TRIS * 1.1) throw new Error("This would make roughly " + fmt(estT) + " triangles; the limit is " + fmt(LIMITS.MAX_OUT_TRIS) + ". Use a bigger " + (s.style === "blocks" ? "brick" : "cube") + " size" + (studs ? " or switch the studs off" : "") + ".");
    }
    const why2 = refuseOpen(part); if (why2) throw new Error(why2);
    const origVol = Math.abs(volumeOf(part.pos, idx));
    let pos, out, extra = {};
    if (s.style === "voronoi") {
      const v = voronoiMesh(part, s); pos = v.pos; out = v.idx;
      if (!v.cellsMade) throw new Error("No cell was left: every cell was outside the part or too small. Try another seed or more cells.");
      if (v.dropped) notes.push(v.dropped + " of " + s.cells + " cells were left out because they lay outside the part or were smaller than " + LIMITS.MIN_CELL_MM3 + " mm³.");
      extra = { seed: s.seed, gapMm: s.gapMm, cellsWanted: s.cells, cellsMade: v.cellsMade, dropped: v.dropped, points: v.points, cellRanges: v.cellRanges };
    } else {
      const g = voxelGrid(part, s, true), cnt = countTriangles(g, studs);
      if (cnt.triangles > LIMITS.MAX_OUT_TRIS) throw new Error("This would make " + fmt(cnt.triangles) + " triangles; the limit is " + fmt(LIMITS.MAX_OUT_TRIS) + ". Use a bigger " + (s.style === "blocks" ? "brick" : "cube") + " size" + (studs ? " or switch the studs off" : "") + ".");
      if (!g.filled) throw new Error("No cube was filled: the part is smaller than one cube. Use a smaller size.");
      const m = voxelMesh(g, { studs }); pos = m.pos; out = m.idx;
      if (g.badColumns) notes.push(g.badColumns + " sample lines crossed the part an odd number of times (the surface may have a tiny gap); the result may have holes.");
      if (g.fixed) notes.push(g.fixed + " cubes were added where two cubes met only at an edge or corner, so the surface stays one clean solid.");
      extra = { grid: g.N.slice(), cubes: g.filled, cellMm: s.cellMm, heightMm: s.style === "blocks" ? s.heightMm : s.cellMm, studs: m.studs, badColumns: g.badColumns, fixedCubes: g.fixed, estimatedTriangles: estT };
    }
    const check = analyse(pos, out), box = boxOf(pos);
    const stats = Object.assign({
      style: s.style, triangles: check.triangles, points: check.points, boxMm: box.size, min: box.min, max: box.max, volumeMm3: check.volumeMm3, originalVolumeMm3: origVol, volumeDiffPct: origVol ? ((check.volumeMm3 - origVol) / origVol) * 100 : 0,
      originalBoxMm: origBox.size, watertight: check.watertight, check, maxTriangles: LIMITS.MAX_OUT_TRIS, withinLimit: check.triangles <= LIMITS.MAX_OUT_TRIS, notes, ms: now() - t0,
    }, extra);
    stats.ok = stats.watertight && stats.withinLimit && !extra.badColumns;
    return { pos, idx: out, stats };
  }

  // ---------------------------------------------------------------- the replayable op
  function applyData(op) {
    const pos = decF32(op.pos), idx = decU32(op.idx), nv = pos.length / 3;
    if (pos.length < 9 || pos.length % 3) throw new Error("restyle_apply: bad point data.");
    if (idx.length < 3 || idx.length % 3) throw new Error("restyle_apply: bad triangle data.");
    if (nv > LIMITS.MAX_POINTS_IN_OP || idx.length / 3 > LIMITS.MAX_TRIS_IN_OP) throw new Error("restyle_apply: the data is too big.");
    for (let i = 0; i < pos.length; i++) if (!Number.isFinite(pos[i])) throw new Error("restyle_apply: a point is not a number.");
    for (let i = 0; i < idx.length; i++) if (!(idx[i] < nv)) throw new Error("restyle_apply: a triangle uses a point that does not exist.");
    return { pos, idx };
  }
  if (C && C.registerOp) {
    C.registerOp(OP, { doc: "INTERNAL (written by the Restyle tool, not for AI use): makes a new part from precomputed points and triangles from the target part (a voxel, block or Voronoi look). keep (default true) leaves the original and puts the new part beside it, moved by x, y, z millimetres; keep false replaces the original.", args: { pos: "string!", idx: "string!", name: "string", keep: "boolean", x: "number", y: "number", z: "number", vertsIn: "number!", trisIn: "number!" } }, (m, op, t) => {
      if (!t || t.parts.length !== 1) throw new Error("restyle_apply needs exactly one target part.");
      const p = t.parts[0];
      if (op.vertsIn !== p.pos.length / 3 || op.trisIn !== triIdx(p).length / 3) throw new Error("restyle_apply: the part is not the one this restyle was made for (point or triangle count differs).");
      const r = applyData(op), keep = op.keep !== false, pos = Float32Array.from(r.pos);
      if (keep) { const dx = isNum(op.x) ? op.x : 0, dy = isNum(op.y) ? op.y : 0, dz = isNum(op.z) ? op.z : 0; for (let i = 0; i < pos.length; i += 3) { pos[i] += dx; pos[i + 1] += dy; pos[i + 2] += dz; } }
      else if (hasStrokes(p)) throw new Error("restyle_apply: this part has paint strokes, which the new part cannot keep.");
      let name = String(op.name || p.name + " (restyled)").trim().slice(0, 60) || "Restyled";
      const taken = (n) => m.parts.some((q) => q !== p && q.name === n) || (keep && p.name === n);
      if (taken(name)) { let k = 2; while (taken(name + " " + k)) k++; name += " " + k; }
      const np = C.newPart(name, pos, Uint32Array.from(r.idx), [...p.color]); np.metal = p.metal; np.rough = p.rough; np.opacity = p.opacity;
      if (keep) m.parts.push(np); else m.parts.splice(m.parts.indexOf(p), 1, np);
      return m;
    }, true);
  }
  /** The finished result → the restyle_apply operation. at: { x, y, z } placement of the new part when the original is kept. */
  function encodeOp(part, result, name, keep, at) {
    return { op: OP, target: { part: part.name }, name, keep: keep !== false, pos: enc(result.pos), idx: enc(result.idx), x: (at && at.x) || 0, y: (at && at.y) || 0, z: (at && at.z) || 0, vertsIn: part.pos.length / 3, trisIn: triIdx(part).length / 3 };
  }

  // ---------------------------------------------------------------- the dialog (browser only)
  if (typeof window !== "undefined" && window.SyokMesh3DExt) {
    const BASE = "color:#E5E1F5;font-family:system-ui,sans-serif;font-size:13px;line-height:1.4;";
    const el = (tag, style, text) => { const e = document.createElement(tag); e.style.cssText = BASE + (style || ""); if (text !== undefined) e.textContent = text; return e; };
    const btn = (label, primary) => { const b = el("button", "padding:5px 12px;border-radius:7px;border:1px solid #3a3358;cursor:pointer;" + (primary ? "background:linear-gradient(135deg,#7C3AED,#6366F1);border-color:transparent;color:#fff;" : "background:#14101F;"), label); b.type = "button"; return b; };
    const inputCss = "background:#14101F;border:1px solid #3a3358;border-radius:6px;padding:3px 6px;";
    const cm3 = (v) => (v / 1000).toFixed(2) + " cm³";

    function openDialog(api, ctx) {
      const a = ctx.needSel("Tap the part you want to restyle first (in the 3D view or the Parts list)."); if (!a) return;
      const name = a.S.selected, partNow = () => a.S.hist.model.parts.find((p) => p.name === name); let part = partNow(); if (!part) return;
      if (document.getElementById("rsDlg")) return;
      const back = el("div", "position:fixed;inset:0;z-index:10000;background:rgba(7,5,14,.72);display:flex;align-items:center;justify-content:center;"); back.id = "rsDlg";
      const box = el("div", "background:#07050E;border:1px solid #2b2446;border-radius:12px;padding:14px 16px;width:min(520px,94vw);max-height:92vh;overflow:auto;box-shadow:0 12px 40px rgba(0,0,0,.6);"); box.setAttribute("role", "dialog"); box.setAttribute("aria-label", "Restyle");
      box.appendChild(el("div", "font-size:15px;font-weight:600;margin-bottom:4px;", "🧱 Restyle: blocks, voxels, Voronoi"));
      box.appendChild(el("div", "color:#a79fc7;margin-bottom:8px;", "Turns the part into a new part with another look: solid cubes (voxels), flat bricks with round studs (blocks), or separate crystal cells (Voronoi). It uses the shape only, no AI. You see the numbers first, and you can undo it."));
      const cur = el("div", "margin-bottom:6px;"); cur.id = "rsPart"; box.appendChild(cur);
      const grid = el("div", "display:grid;grid-template-columns:auto 1fr;gap:5px 10px;align-items:center;margin:6px 0;"); box.appendChild(grid);
      const rows = {};
      const field = (key, label, id, make, styles) => { const l = el("label", "", label); l.htmlFor = id; const i = make(); i.id = id; grid.append(l, i); rows[key] = { l, i, styles }; return i; };
      const num = (key, id, label, v, min, max, step, styles) => field(key, label, id, () => { const i = el("input", inputCss + "width:100px;"); i.type = "number"; i.value = v; i.min = min; i.max = max; i.step = step; return i; }, styles);
      const styleIn = field("style", "Style:", "rsStyle", () => { const s2 = el("select", inputCss); for (const [v, t2] of [["voxels", "Voxels (solid cubes)"], ["blocks", "Blocks (bricks with studs)"], ["voronoi", "Voronoi (crystal cells)"]]) { const o = document.createElement("option"); o.value = v; o.textContent = t2; s2.appendChild(o); } return s2; }, ["voxels", "blocks", "voronoi"]);
      const cellIn = num("cell", "rsCell", "Cube size (mm):", DEFAULTS.cellMm, LIMITS.CELL_MIN, LIMITS.CELL_MAX, 0.5, ["voxels", "blocks"]);
      const hIn = num("height", "rsHeight", "Brick height (mm):", DEFAULTS.heightMm, LIMITS.CELL_MIN, LIMITS.CELL_MAX, 0.2, ["blocks"]);
      const studIn = field("studs", "Round studs on top:", "rsStuds", () => { const i = el("input", ""); i.type = "checkbox"; i.checked = true; return i; }, ["blocks"]);
      const cellsIn = num("cells", "rsCells", "Number of cells:", DEFAULTS.cells, LIMITS.VOR_MIN, LIMITS.VOR_MAX, 1, ["voronoi"]);
      const gapIn = num("gap", "rsGap", "Gap between cells (mm):", DEFAULTS.gapMm, LIMITS.GAP_MIN, LIMITS.GAP_MAX, 0.1, ["voronoi"]);
      const seedWrap = el("div", "display:flex;gap:6px;align-items:center;"), seedIn = el("input", inputCss + "width:120px;"); seedIn.type = "number"; seedIn.id = "rsSeed"; seedIn.min = 0; seedIn.max = LIMITS.SEED_MAX; seedIn.step = 1; seedIn.value = DEFAULTS.seed; const newSeed = btn("New seed"); newSeed.id = "rsNewSeed"; seedWrap.append(seedIn, newSeed);
      const sl = el("label", "", "Seed (same seed = same shape):"); sl.htmlFor = "rsSeed"; grid.append(sl, seedWrap); rows.seed = { l: sl, i: seedWrap, styles: ["voronoi"] };
      const keepIn = field("keep", "Keep the original:", "rsKeep", () => { const i = el("input", ""); i.type = "checkbox"; i.checked = true; return i; }, ["voxels", "blocks", "voronoi"]);
      const keepHint = el("div", "color:#a79fc7;font-size:12px;margin:0 0 4px;"); keepHint.id = "rsKeepHint"; box.appendChild(keepHint);
      box.appendChild(el("div", "color:#a79fc7;font-size:12px;margin:4px 0;", "Limits: the part must be watertight (use Tools ▸ Check and repair first) and have no paint. At most " + fmt(LIMITS.MAX_OUT_TRIS) + " triangles come out. Voxels and blocks: at most " + fmt(LIMITS.MAX_GRID_CELLS) + " cubes in the grid (counted from the part's size before any work starts, so a size that is too small is refused at once) and a part of up to " + fmt(LIMITS.MAX_IN_TRIS_GRID) + " triangles. Voronoi: " + LIMITS.VOR_MIN + " to " + LIMITS.VOR_MAX + " cells, a part of up to " + fmt(LIMITS.MAX_IN_TRIS_VORONOI) + " triangles. Everything runs on this computer, nothing is uploaded. The result follows the part to within about one cube."));
      const msg = el("div", "margin:6px 0;min-height:18px;white-space:pre-wrap;"); msg.id = "rsMsg"; box.appendChild(msg);
      const btns = el("div", "display:flex;gap:8px;justify-content:flex-end;margin-top:8px;"), go = btn("Calculate", true), apply = btn("Use this result", true), close = btn("Close"); go.id = "rsGo"; apply.id = "rsApply"; close.id = "rsClose"; apply.style.display = "none"; btns.append(close, apply, go); box.appendChild(btns);
      back.appendChild(box); document.body.appendChild(back);
      let busy = false, closed = false, result = null;
      const err = (t2) => { msg.style.color = "#fca5a5"; msg.textContent = t2; }, info = (t2) => { msg.style.color = "#E5E1F5"; msg.textContent = t2; };
      const read = () => ({ style: styleIn.value, cellMm: +cellIn.value, heightMm: +hIn.value, studs: studIn.checked, cells: +cellsIn.value, gapMm: +gapIn.value, seed: +seedIn.value, keep: keepIn.checked });
      const sync = () => {
        for (const r of Object.values(rows)) { const on = r.styles.indexOf(styleIn.value) >= 0; r.l.style.display = on ? "" : "none"; r.i.style.display = on ? "" : "none"; }
        rows.cell.l.textContent = styleIn.value === "blocks" ? "Brick width (mm):" : "Cube size (mm):";
        keepHint.textContent = keepIn.checked ? "The original stays where it is; the new part is placed beside it." : "The original is replaced by the new part (Undo brings it back).";
        part = partNow() || part; cur.textContent = "Part “" + name + "” has " + fmt(triIdx(part).length / 3) + " triangles.";
      };
      const stale = () => { if (result) { result = null; apply.style.display = "none"; info("Settings changed. Press Calculate to see the new numbers."); } sync(); };
      for (const e of [styleIn, cellIn, hIn, studIn, cellsIn, gapIn, seedIn, keepIn]) { e.addEventListener("input", stale); e.addEventListener("change", stale); }
      newSeed.addEventListener("click", () => { seedIn.value = Math.floor(Math.random() * 1e9); stale(); });
      sync();
      const shut = () => { closed = true; document.removeEventListener("keydown", onKey, true); back.remove(); };
      const onKey = (e) => { if (e.key === "Escape") { e.stopPropagation(); shut(); } };
      document.addEventListener("keydown", onKey, true); close.addEventListener("click", shut); back.addEventListener("mousedown", (e) => { if (e.target === back) shut(); });
      const describe = (s) => {
        const L = [];
        if (s.style === "voronoi") L.push("Voronoi: " + s.cellsMade + " cells made from " + s.cellsWanted + " points, seed " + s.seed + ", gap " + s.gapMm + " mm (the same seed and settings always give the same shape).");
        else L.push((s.style === "blocks" ? "Blocks: " + s.cellMm + " × " + s.heightMm + " × " + s.cellMm + " mm bricks, " + fmt(s.studs) + " studs" : "Voxels: " + s.cellMm + " mm cubes") + ", " + fmt(s.cubes) + " cubes filled in a grid of " + s.grid.join(" × ") + ".");
        L.push("Triangles: " + fmt(s.triangles) + " (limit " + fmt(s.maxTriangles) + (s.withinLimit ? "" : ", TOO MANY") + ").");
        L.push("Size: " + s.boxMm.map((v) => v.toFixed(1)).join(" × ") + " mm (the original is " + s.originalBoxMm.map((v) => v.toFixed(1)).join(" × ") + " mm).");
        L.push("Estimated print volume: " + cm3(s.volumeMm3) + " (" + fmt(s.volumeMm3) + " mm³) of solid; the original is " + cm3(s.originalVolumeMm3) + ", so " + (s.volumeDiffPct >= 0 ? "+" : "") + s.volumeDiffPct.toFixed(1) + "%. Real plastic use also depends on your infill.");
        L.push("Watertight: " + (s.watertight ? "yes (every edge is shared by exactly two triangles, no gaps)." : "NO, do not print this. Please report it."));
        for (const n of s.notes) L.push(n);
        if (!s.ok) L.push("Something is wrong with this result, so it cannot be used.");
        return L.join("\n");
      };
      go.addEventListener("click", async () => {
        if (busy) return; part = partNow(); if (!part) { err("That part is gone."); return; }
        result = null; apply.style.display = "none"; const s = read(), why = settingsProblem(s); if (why) { err(why); return; }
        busy = true; go.disabled = true; close.disabled = true; info("Working on this computer…");
        try {
          if (s.style === "voronoi" && window.SyokMesh3DPro && window.SyokMesh3DPro.engine) await window.SyokMesh3DPro.engine(); if (closed) return;
          await new Promise((r) => setTimeout(r, 30));
          const r = restyle(part, s); if (closed) return; result = r; result.settings = s; info(describe(r.stats)); if (!r.stats.ok) { msg.style.color = "#fca5a5"; result = null; } apply.style.display = result ? "" : "none";
        } catch (e) { err(e.message); }
        busy = false; go.disabled = false; close.disabled = false;
      });
      apply.addEventListener("click", () => {
        if (!result || busy) return; part = partNow(); if (!part) { err("That part is gone."); return; }
        try {
          const st = result.stats, keep = result.settings.keep, label = { voxels: "voxels", blocks: "blocks", voronoi: "Voronoi" }[st.style], nm = name.slice(0, 44) + " (" + label + ")";
          const gap = Math.max(5, 0.1 * st.originalBoxMm[0]), ob = boxOf(part.pos), at = keep ? { x: ob.max[0] - st.min[0] + gap, y: 0, z: 0 } : { x: 0, y: 0, z: 0 };
          const ok = ctx.run([encodeOp(part, result, nm, keep, at)], (keep ? "Made " : "Restyled into ") + nm + " (" + fmt(st.triangles) + " triangles" + (keep ? ", the original is kept" : "") + ").");
          if (!ok) { err("Nothing was changed. The reason is shown in the message bar above; fix it and press the button again."); return; }
          result = null; apply.style.display = "none"; info("Done. Use Undo (Ctrl+Z) to " + (keep ? "take the new part away again." : "get the original back."));
        } catch (e) { err("Could not apply: " + e.message); }
      });
    }
    window.SyokMesh3DExt.add({ id: "restyle", menu: "Tools", label: "🧱 Restyle: blocks, voxels, Voronoi…", run: openDialog });
  }

  const api = { settingsProblem, withDefaults, refusePart, refuseBasic, refuseOpen, planGrid, estimateTriangles, voxelGrid, countTriangles, voxelMesh, voronoiMesh, seedPoints, clipPoly, polyMesh, restyle, analyse, applyData, encodeOp, boxOf, volumeOf, LIMITS, DEFAULTS, OP, STUD_TRIS_EXTRA };
  if (typeof module !== "undefined" && module.exports) module.exports = api;
  root.SyokMesh3DRestyle = Object.assign(root.SyokMesh3DRestyle || {}, api);
})(typeof window !== "undefined" ? window : globalThis);
