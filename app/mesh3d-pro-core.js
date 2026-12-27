/*
 * Syok AI — 🧊 3D Studio "Pro" core (pure maths, no browser, no three.js): runs the same in Node for tests.
 * Adds new edit operations to the base core (SyokMesh3DCore.registerOp) so they work from words, from buttons, in undo/redo,
 * in saved versions and in shared Team models:
 *   hole · boolean · hollow · round_edges · add_model (shape library + text) · preset · split_pieces · split_plane · sculpt · animate · clear_animation
 * plus pure helpers: printCheck (wall thickness in mm, how parts meet), partDistance, partStats, toPLY, to3MF, blenderScript, animSample, embedHtml.
 * Units are millimetres, y is up (same as the base core).
 */
(function (root) {
  "use strict";
  const C = root.SyokMesh3DCore || (typeof require !== "undefined" ? require("./mesh3d-core.js") : null);
  if (!C || !C.registerOp) return;
  const AX = { x: 0, y: 1, z: 2 };
  const num = (v, d) => (typeof v === "number" && Number.isFinite(v) ? v : d);
  const clamp = (v, a, b) => Math.min(b, Math.max(a, v));

  // ------------------------------------------------------------------ small mesh helpers
  const triCount = (p) => (p.idx ? p.idx.length : p.pos.length / 3) / 3;
  function merge(list) {
    let nv = 0, ni = 0; for (const g of list) { nv += g.pos.length; ni += g.idx.length; }
    const pos = new Float32Array(nv), idx = new Uint32Array(ni); let vo = 0, io = 0;
    for (const g of list) { pos.set(g.pos, vo); for (let i = 0; i < g.idx.length; i++) idx[io + i] = g.idx[i] + vo / 3; vo += g.pos.length; io += g.idx.length; }
    return { pos, idx };
  }
  function xform(g, fn) { const pos = new Float32Array(g.pos); for (let i = 0; i < pos.length; i += 3) { const r = fn(pos[i], pos[i + 1], pos[i + 2]); pos[i] = r[0]; pos[i + 1] = r[1]; pos[i + 2] = r[2]; } return { pos, idx: g.idx }; }
  const shift = (g, x, y, z) => xform(g, (a, b, c) => [a + x, b + y, c + z]);
  /** The default tools are built along +y; turn them so their length runs along axis x or z. */
  const alongAxis = (g, axis) => (axis === "x" ? xform(g, (x, y, z) => [y, -x, z]) : axis === "z" ? xform(g, (x, y, z) => [x, z, -y]) : g);
  function triOf(p) { return p.idx || Uint32Array.from({ length: p.pos.length / 3 }, (_, i) => i); }
  function boxOfPos(pos) { const mn = [Infinity, Infinity, Infinity], mx = [-Infinity, -Infinity, -Infinity]; for (let i = 0; i < pos.length; i += 3) for (let a = 0; a < 3; a++) { const v = pos[i + a]; if (v < mn[a]) mn[a] = v; if (v > mx[a]) mx[a] = v; } return { min: mn, max: mx, size: [mx[0] - mn[0], mx[1] - mn[1], mx[2] - mn[2]], center: [(mn[0] + mx[0]) / 2, (mn[1] + mx[1]) / 2, (mn[2] + mx[2]) / 2] }; }

  // ------------------------------------------------------------------ CSG: BSP trees (after evanw's csg.js, MIT) — exact booleans on triangle meshes
  const EPS = 1e-5, THIN = 2e-3; // THIN: a triangle thinner than this (two thousandths of a millimetre) has no trustworthy direction
  const sub = (a, b) => [a[0] - b[0], a[1] - b[1], a[2] - b[2]];
  const dot = (a, b) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
  const cross = (a, b) => [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]];
  const lerp = (a, b, t) => [a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t, a[2] + (b[2] - a[2]) * t];
  const unit = (a) => { const l = Math.hypot(a[0], a[1], a[2]) || 1; return [a[0] / l, a[1] / l, a[2] / l]; };
  class Plane {
    constructor(n, w) { this.n = n; this.w = w; }
    static from(a, b, c) { const n = unit(cross(sub(b, a), sub(c, a))); return new Plane(n, dot(n, a)); }
    clone() { return new Plane([this.n[0], this.n[1], this.n[2]], this.w); }
    flip() { this.n = [-this.n[0], -this.n[1], -this.n[2]]; this.w = -this.w; }
  }
  // Every polygon owns its plane (never shared): a piece cut from a polygon used to share the parent's plane, so turning a solid
  // inside-out flipped that one plane once per piece and left it pointing the wrong way — touching faces were then mis-sorted.
  class Poly { constructor(v, plane, thin) { this.v = v; this.plane = plane || Plane.from(v[0], v[1], v[2]); this.thin = !!thin; } flip() { this.v.reverse(); this.plane.flip(); } clone() { return new Poly(this.v.map((x) => [...x]), this.plane.clone(), this.thin); } }
  /**
   * A polygon and the pieces it was cut into (the idea is OpenJSCAD's "polygon tree"). The cutting tree below splits polygons all
   * the time, but most pieces survive. When EVERY piece of a polygon survives, `collect` hands back the original polygon instead
   * of its pieces — so a face the other shape never touches comes back exactly as it went in, not as hundreds of slivers.
   */
  class Piece {
    constructor(poly, parent) { this.poly = poly; this.parent = parent; this.kids = null; }
    /** This piece is cut away: it and every polygon it was cut from can no longer be returned whole. */
    remove() { this.poly = null; for (let p = this.parent; p && p.poly; p = p.parent) p.poly = null; }
    /** Sorts this piece (or the pieces it was already cut into) by `plane`: coplanar ones into cf/cb, the rest into f/b, cutting where it straddles. */
    split(plane, cf, cb, f, b) {
      const stack = [this];
      while (stack.length) {
        const node = stack.pop();
        if (node.kids) { for (const k of node.kids) stack.push(k); continue; }
        const poly = node.poly; if (!poly) continue; // already cut away
        let type = 0; const types = [];
        for (const v of poly.v) { const t = dot(plane.n, v) - plane.w; const ty = t < -EPS ? 2 : t > EPS ? 1 : 0; type |= ty; types.push(ty); }
        if (type === 0) (dot(plane.n, poly.plane.n) > 0 ? cf : cb).push(node);
        else if (type === 1) f.push(node);
        else if (type === 2) b.push(node);
        else {
          const fv = [], bv = [];
          for (let i = 0; i < poly.v.length; i++) {
            const j = (i + 1) % poly.v.length, ti = types[i], tj = types[j], vi = poly.v[i], vj = poly.v[j];
            if (ti !== 2) fv.push(vi); if (ti !== 1) bv.push(vi);
            if ((ti | tj) === 3) { const t = (plane.w - dot(plane.n, vi)) / dot(plane.n, sub(vj, vi)); const v = lerp(vi, vj, t); fv.push(v); bv.push(v); }
          }
          node.kids = [];
          if (fv.length >= 3) { const k = new Piece(new Poly(fv, poly.plane.clone(), poly.thin), node); node.kids.push(k); f.push(k); }
          if (bv.length >= 3) { const k = new Piece(new Poly(bv, poly.plane.clone(), poly.thin), node); node.kids.push(k); b.push(k); }
        }
      }
    }
    flipAll() { const stack = [this]; while (stack.length) { const n = stack.pop(); if (n.poly) n.poly.flip(); if (n.kids) for (const k of n.kids) stack.push(k); } }
    collect(out) { const stack = [this]; while (stack.length) { const n = stack.pop(); if (n.poly) out.push(n.poly); else if (n.kids) for (const k of n.kids) stack.push(k); } return out; }
  }
  /** One solid: its polygons (as a Piece tree under `root`) and the cutting tree made from them. No recursion anywhere, so deep trees cannot overflow. */
  class Solid {
    // Needle-thin polygons (marked `thin` by toPolys) are cut like every other polygon but never help to BUILD the cutting tree:
    // the tree is made of planes, and a needle has no trustworthy plane to give.
    constructor(polys) { this.root = new Piece(null, null); this.root.kids = polys.map((p) => new Piece(p, this.root)); this.tree = { plane: null, front: null, back: null, pieces: [] }; const proper = this.root.kids.filter((k) => !k.poly.thin); this.loose = proper.length ? this.root.kids.filter((k) => k.poly.thin) : []; this.build(proper.length ? proper : this.root.kids.slice()); } // a shape made of needles only: they are all there is to build from
    build(pieces) {
      if (!pieces.length) return;
      const work = [[this.tree, pieces]];
      while (work.length) {
        const [node, list] = work.pop();
        // The polygon that gives a new node its plane stays AT that node without being tested against it. (A polygon that is
        // not perfectly flat would otherwise be judged "in front of" its own plane, handed to a child node with the same plane,
        // and so on for ever.)
        let from = 0; if (!node.plane) { node.plane = list[0].poly.plane.clone(); node.pieces.push(list[0]); from = 1; }
        const f = [], b = [];
        for (let i = from; i < list.length; i++) list[i].split(node.plane, node.pieces, node.pieces, f, b);
        if (f.length) { node.front = node.front || { plane: null, front: null, back: null, pieces: [] }; work.push([node.front, f]); }
        if (b.length) { node.back = node.back || { plane: null, front: null, back: null, pieces: [] }; work.push([node.back, b]); }
      }
    }
    /** Turn the solid inside-out. */
    invert() { this.root.flipAll(); const stack = [this.tree]; while (stack.length) { const n = stack.pop(); if (n.plane) n.plane.flip(); const f = n.front; n.front = n.back; n.back = f; if (n.front) stack.push(n.front); if (n.back) stack.push(n.back); } }
    /** Cut away every piece of `pieces` that lies inside this solid. */
    clip(pieces) {
      if (!this.tree.plane) return;
      const work = [[this.tree, pieces]];
      while (work.length) {
        const [node, list] = work.pop(); const f = [], b = [];
        for (const p of list) p.split(node.plane, f, b, f, b);
        if (f.length && node.front) work.push([node.front, f]);
        if (b.length) { if (node.back) work.push([node.back, b]); else for (const p of b) p.remove(); }
      }
    }
    /** Cut away every part of this solid that lies inside `other`. */
    clipTo(other) { if (this.loose.length) other.clip(this.loose); const stack = [this.tree]; while (stack.length) { const n = stack.pop(); if (n.pieces.length) other.clip(n.pieces); if (n.front) stack.push(n.front); if (n.back) stack.push(n.back); } }
    /** Every surviving polygon. A face that was partly cut away comes back as many small pieces; those are joined up again first. */
    all() { const out = []; for (const k of this.root.kids) { if (k.poly) { out.push(k.poly); continue; } const frags = k.collect([]); if (frags.length > 1) mergeFlat(frags, out); else if (frags.length) out.push(frags[0]); } return out; }
  }
  /**
   * Joins the pieces of ONE flat face back together (OpenJSCAD calls this "retesselate"). Cutting a big face with a detailed shape
   * leaves hundreds of thin slices of what survives; two neighbours that share a whole side and together are still convex become
   * one piece, again and again until nothing more joins. Fewer pieces means far fewer triangles (a ball joined to a rod used to
   * come back with four times its triangles), faster repairs and fewer crumbs for the next cut to trip over.
   */
  function mergeFlat(frags, out) {
    const pts = [], id = welder(SAME, pts), n = frags[0].plane.n;
    const spikes = (r) => { for (let ch = true; ch && r.length >= 3;) { ch = false; for (let i = 0; i < r.length && r.length >= 3; i++) { const m = r.length, j = (i + 1) % m, k = (i + 2) % m; if (r[i] === r[j]) { r.splice(j, 1); ch = true; i = -1; } else if (r[i] === r[k]) { if (j < k) { r.splice(k, 1); r.splice(j, 1); } else { r.splice(j, 1); r.splice(k, 1); } ch = true; i = -1; } } } return r; };
    const ok = (r) => r.length >= 3 && new Set(r).size === r.length;
    /** Convex (seen along the face's own direction), allowing points that lie on a straight side. */
    const convex = (r) => { let turns = 0; for (let i = 0; i < r.length; i++) { const p = pts[r[(i + r.length - 1) % r.length]], q = pts[r[i]], s = pts[r[(i + 1) % r.length]], e1 = sub(q, p), e2 = sub(s, q), t = dot(cross(e1, e2), n), lim = 1e-7 * Math.sqrt(dot(e1, e1) * dot(e2, e2)); if (t < -lim) return false; if (t > lim) turns++; else if (dot(e1, e2) <= 0) return false; /* straight on is fine; doubling back along the same line is not an outline */ } return turns >= 3; };
    let rings = frags.map((p) => spikes(p.v.map(id))), keepAsIs = [];
    rings = rings.filter((r, i) => { if (ok(r) && convex(r)) return true; keepAsIs.push(frags[i]); return false; }); // anything odd is passed through untouched
    for (let changed = true; changed;) {
      changed = false; const edge = new Map(); rings.forEach((r, ri) => { if (r) for (let i = 0; i < r.length; i++) edge.set(r[i] + "_" + r[(i + 1) % r.length], ri); });
      const used = new Set();
      for (let ri = 0; ri < rings.length; ri++) {
        const r = rings[ri]; if (!r || used.has(ri)) continue;
        for (let i = 0; i < r.length; i++) {
          const a = r[i], b = r[(i + 1) % r.length], qi = edge.get(b + "_" + a); if (qi === undefined || qi === ri || used.has(qi) || !rings[qi]) continue;
          const q = rings[qi], j = q.indexOf(b); if (j < 0 || q[(j + 1) % q.length] !== a) continue;
          const m = []; for (let k = 0; k < r.length; k++) m.push(r[(i + 1 + k) % r.length]); // r from b round to a
          for (let k = 2; k < q.length; k++) m.push(q[(j + k) % q.length]); // q after a, up to just before b
          spikes(m); if (!ok(m) || !convex(m)) continue;
          rings[ri] = m; rings[qi] = null; used.add(ri); used.add(qi); changed = true; break;
        }
      }
    }
    for (const f of keepAsIs) out.push(f);
    for (const r of rings) {
      if (!r) continue;
      // points left on a straight side are dropped; where a neighbour still needs one, the T-junction repair puts it back on both sides alike
      const keep = r.filter((v, i) => { const p = pts[r[(i + r.length - 1) % r.length]], q = pts[v], s = pts[r[(i + 1) % r.length]], e1 = sub(q, p), e2 = sub(s, q); return Math.abs(dot(cross(e1, e2), n)) > 1e-7 * Math.sqrt(dot(e1, e1) * dot(e2, e2)); });
      const use = keep.length >= 3 ? keep : r; out.push(new Poly(use.map((v) => [pts[v][0], pts[v][1], pts[v][2]]), frags[0].plane.clone()));
    }
  }
  /**
   * Triangles → polygons for the cutter. The cutter needs to know which way every polygon faces. A needle-thin triangle
   * (thinner than THIN) cannot tell: worked out from its own three corners, its direction is numerical noise, and a cutting
   * tree built along noise shreds the solid. Leaving the needle out would tear a slit in the surface. So a needle
   *   - is marked `thin`: it is cut like any other polygon, but gives no plane to the cutting tree (see Solid), and
   *   - BORROWS the facing of the proper triangle next to it (across its long side when possible; needles in a row pass it
   *     along). The facing is only ever used to tell "same way" from "opposite way" when the needle lies flat on a face of the
   *     other shape, and there the needle must be treated exactly like the proper triangle it is attached to.
   */
  function toPolys(part) {
    const idx = triOf(part), pos = part.pos, P3 = [], same = new Map();
    const vid = (i) => { const k = pos[i * 3] + "," + pos[i * 3 + 1] + "," + pos[i * 3 + 2]; let v = same.get(k); if (v === undefined) { v = P3.length; same.set(k, v); P3.push([pos[i * 3], pos[i * 3 + 1], pos[i * 3 + 2]]); } return v; };
    const tris = [], planes = [], long = [], edge = new Map(), key = (u, v) => u * 4194304 + v, thin = [];
    for (let k = 0; k < idx.length; k += 3) {
      const t = [vid(idx[k]), vid(idx[k + 1]), vid(idx[k + 2])]; if (t[0] === t[1] || t[1] === t[2] || t[0] === t[2]) continue; // two corners at one place: nothing there
      const A = P3[t[0]], B = P3[t[1]], D = P3[t[2]], n = cross(sub(B, A), sub(D, A)), ar = Math.hypot(n[0], n[1], n[2]), L = [dot(sub(B, A), sub(B, A)), dot(sub(D, B), sub(D, B)), dot(sub(A, D), sub(A, D))], lg = L[0] >= L[1] && L[0] >= L[2] ? 0 : L[1] >= L[2] ? 1 : 2;
      const i = tris.length; tris.push(t); long.push(lg); for (let e = 0; e < 3; e++) edge.set(key(t[e], t[(e + 1) % 3]), i);
      if (ar / Math.sqrt(L[lg] || 1) >= THIN) planes.push(Plane.from(A, B, D)); else { planes.push(null); thin.push(i); }
    }
    for (let pass = 0, changed = true; changed && pass < 32; pass++) { // needles in a row pass the direction along, one step per pass
      changed = false; const got = [];
      for (const i of thin) { if (planes[i]) continue; const t = tris[i]; for (let q = 0; q < 3; q++) { const e = (long[i] + q) % 3, ni = edge.get(key(t[(e + 1) % 3], t[e])); if (ni !== undefined && ni !== i && planes[ni]) { got.push([i, planes[ni]]); break; } } }
      for (const [i, pl] of got) { planes[i] = pl.clone(); changed = true; }
    }
    const out = [], isThin = new Uint8Array(tris.length); for (const i of thin) isThin[i] = 1;
    for (let i = 0; i < tris.length; i++) {
      const t = tris[i], A = P3[t[0]], B = P3[t[1]], D = P3[t[2]]; let pl = planes[i];
      if (!pl) { const n = cross(sub(B, A), sub(D, A)); if (!(Math.hypot(n[0], n[1], n[2]) > 1e-12)) continue; pl = Plane.from(A, B, D); } // a needle with no proper neighbour at all (an open surface): its own best guess, or nothing if it has no area
      out.push(new Poly([A, B, D], pl, isThin[i] === 1));
    }
    return out;
  }
  /**
   * Polygons → indexed triangles that form a watertight surface. Cutting leaves damage that is repaired here, in this order:
   *  1. "T-junctions": a corner of one piece lies in the middle of its neighbour's side → that side gets the corner added.
   *     Done on the exact cut positions (they agree to within a ten-thousandth of a millimetre), and — as OpenJSCAD's fixTJunctions does —
   *     only for sides that have NO matching side on the other piece, using only corners of such unmatched sides, so a point
   *     that merely passes close to a healthy side is never pulled into it.
   *  2. Crumbs: points closer than WELD (two thousandths of a millimetre) become one point, which removes slivers too small to
   *     matter. Points are grouped by real distance (a rounding grid misses pairs that straddle a grid line).
   *  3. Flat outlines with points along their sides are cut into triangles that all have real area.
   *  4. Two triangles on the same three points facing opposite ways enclose nothing and are both removed.
   */
  const WELD = 2e-3, SAME = 4e-5, ONLINE = 3e-4; // SAME sits just above EPS (the distance within which the cutter treats a point as lying on a plane); ONLINE is how far off a side a neighbour's corner may sit and still be taken as lying on it
  /** Returns add(v) → id: points closer than `tol` get the same id. `pts` receives one position per id. */
  function welder(tol, pts) {
    const cells = new Map();
    return (v) => {
      const c0 = Math.floor(v[0] / tol), c1 = Math.floor(v[1] / tol), c2 = Math.floor(v[2] / tol);
      for (let dx = -1; dx <= 1; dx++) for (let dy = -1; dy <= 1; dy++) for (let dz = -1; dz <= 1; dz++) {
        const list = cells.get((c0 + dx) + "," + (c1 + dy) + "," + (c2 + dz)); if (!list) continue;
        for (const q of list) { const w = pts[q], ex = w[0] - v[0], ey = w[1] - v[1], ez = w[2] - v[2]; if (ex * ex + ey * ey + ez * ez < tol * tol) return q; }
      }
      const id = pts.length; pts.push([v[0], v[1], v[2]]); const k = c0 + "," + c1 + "," + c2; (cells.get(k) || cells.set(k, []).get(k)).push(id); return id;
    };
  }
  function fromPolys(polys) {
    /** Drop repeats and there-and-back spikes (a b a) that appear when points merge; what is left is a real outline or nothing. r = [[point, isOwnCorner], …]. */
    const tidy = (r) => { for (let changed = true; changed && r.length >= 3;) { changed = false; for (let i = 0; i < r.length && r.length >= 3; i++) { const n = r.length, j = (i + 1) % n, k = (i + 2) % n; if (r[i][0] === r[j][0]) { if (r[j][1]) r[i][1] = true; r.splice(j, 1); changed = true; i = -1; } else if (r[i][0] === r[k][0]) { if (r[k][1]) r[i][1] = true; if (j < k) { r.splice(k, 1); r.splice(j, 1); } else { r.splice(j, 1); r.splice(k, 1); } changed = true; i = -1; } } } return r; };
    /**
     * One outline in, clean outlines out (usually one, sometimes none). After tidying, an outline that still visits a point twice
     * is pinched there like a figure 8: it is split into its loops. (It used to be thrown away whole, which tore a hole in the
     * surface — every side must survive, because the neighbour across it is still there.)
     */
    const clean = (r0, out) => { const stack = [r0]; while (stack.length) { const r = tidy(stack.pop()); if (r.length < 3) continue; const at = new Map(); let cut = null; for (let i = 0; i < r.length && !cut; i++) { const j = at.get(r[i][0]); if (j !== undefined) cut = [j, i]; else at.set(r[i][0], i); } if (!cut) { out.push(r); continue; } stack.push(r.slice(cut[0], cut[1]).map((x) => [x[0], x[1]]), r.slice(cut[1]).concat(r.slice(0, cut[0])).map((x) => [x[0], x[1]])); } return out; };
    const cleanAll = (list) => { const out = []; for (const r of list) clean(r, out); return out; };
    const exact = [], idOf = welder(SAME, exact);
    let rings = cleanAll(polys.map((p) => p.v.map((v) => [idOf(v), true])));
    if (!exact.length) return { pos: new Float32Array(0), idx: new Uint32Array(0) };
    // ---- 1. T-junctions, on the exact positions
    const mn = [Infinity, Infinity, Infinity], mx = [-Infinity, -Infinity, -Infinity]; for (const q of exact) for (let a = 0; a < 3; a++) { if (q[a] < mn[a]) mn[a] = q[a]; if (q[a] > mx[a]) mx[a] = q[a]; }
    const cell = Math.max(1e-3, Math.max(mx[0] - mn[0], mx[1] - mn[1], mx[2] - mn[2]) / 48), cf = (v, a) => Math.floor((v - mn[a]) / cell);
    for (let pass = 0; pass < 8; pass++) {
      const cnt = new Map(); for (const r of rings) for (let i = 0; i < r.length; i++) { const k = r[i][0] + "_" + r[(i + 1) % r.length][0]; cnt.set(k, (cnt.get(k) || 0) + 1); }
      const loose = [], cand = new Set(); // sides with no matching side running the other way, and their end points
      rings.forEach((r, ri) => { for (let i = 0; i < r.length; i++) { const a = r[i][0], b = r[(i + 1) % r.length][0]; if ((cnt.get(a + "_" + b) || 0) > (cnt.get(b + "_" + a) || 0)) { loose.push([ri, i]); cand.add(a); cand.add(b); } } });
      if (!loose.length) break;
      const grid = new Map(); for (const v of cand) { const q = exact[v], k = cf(q[0], 0) + "," + cf(q[1], 1) + "," + cf(q[2], 2); (grid.get(k) || grid.set(k, []).get(k)).push(v); }
      const add = new Map(); let any = false;
      for (const [ri, i] of loose) {
        const r = rings[ri], a = r[i][0], b = r[(i + 1) % r.length][0], A = exact[a], B = exact[b], d = sub(B, A), L2 = dot(d, d); if (L2 < 1e-18) continue;
        const lo = [0, 1, 2].map((q) => cf(Math.min(A[q], B[q]) - ONLINE, q)), hi = [0, 1, 2].map((q) => cf(Math.max(A[q], B[q]) + ONLINE, q)), found = [];
        for (let x = lo[0]; x <= hi[0]; x++) for (let y = lo[1]; y <= hi[1]; y++) for (let z = lo[2]; z <= hi[2]; z++) { const c = grid.get(x + "," + y + "," + z); if (!c) continue; for (const v of c) { if (v === a || v === b) continue; const Q = exact[v], t = dot(sub(Q, A), d) / L2; if (t <= 0 || t >= 1) continue; const e = [A[0] + d[0] * t - Q[0], A[1] + d[1] * t - Q[1], A[2] + d[2] * t - Q[2]]; if (e[0] * e[0] + e[1] * e[1] + e[2] * e[2] < ONLINE * ONLINE) found.push([t, v]); } }
        if (found.length) { found.sort((p, q) => p[0] - q[0]); (add.get(ri) || add.set(ri, []).get(ri)).push([i, found.map((f) => f[1])]); any = true; }
      }
      if (!any) break;
      for (const [ri, list] of add) { const r = rings[ri]; list.sort((p, q) => q[0] - p[0]); for (const [i, mids] of list) r.splice(i + 1, 0, ...mids.map((m) => [m, false])); }
      rings = cleanAll(rings);
    }
    // ---- 2. crumbs: weld, stored the way the model stores numbers (32-bit)
    const fr = Math.fround, pts = [], weld = welder(WELD, pts), big = exact.map((q) => weld([fr(q[0]), fr(q[1]), fr(q[2])]));
    rings = cleanAll(rings.map((r) => r.map((x) => [big[x[0]], x[1]])));
    // ---- 3. triangles
    const tris = [];
    /** Distance of point q from the line through a and b. */
    const offLine = (a, q, b) => { const A = pts[a], d = sub(pts[b], A), w = sub(pts[q], A), L = Math.sqrt(dot(d, d)); if (L < 1e-12) return Math.sqrt(dot(w, w)); const c = cross(d, w); return Math.hypot(c[0], c[1], c[2]) / L; };
    /**
     * Triangles for one flat, convex outline that may carry extra points along its sides (the repairs above).
     * A plain fan gave zero-area triangles on the sides next to the fan's centre; the next cut then treated those as real
     * faces pointing in random directions and broke the solid. Here every triangle has real area: the sides next to the
     * centre corner are fanned from the far corner of the neighbouring triangle instead.
     */
    function triangulate(r) {
      const ring = r.map((x) => x[0]), n0 = ring.length; if (n0 < 3) return;
      // real corners = the outline's own points that are not (within the weld distance) on the line between their neighbouring corners
      let cs = []; for (let k = 0; k < n0; k++) if (r[k][1]) cs.push(k);
      for (let changed = true; changed && cs.length >= 3;) { changed = false; for (let q = 0; q < cs.length && cs.length >= 3; q++) { const m = cs.length; if (offLine(ring[cs[(q + m - 1) % m]], ring[cs[q]], ring[cs[(q + 1) % m]]) <= WELD) { cs.splice(q, 1); q--; changed = true; } } }
      if (cs.length < 3) { for (let i = 1; i + 1 < n0; i++) tris.push([ring[0], ring[i], ring[i + 1]]); return; } // a needle: keep it (leaving it out would tear a hole)
      const corner = new Array(n0).fill(false); for (const k of cs) corner[k] = true;
      const first = cs[0], R = ring.slice(first).concat(ring.slice(0, first)), isC = corner.slice(first).concat(corner.slice(0, first)), n = R.length;
      let a = 1; while (!isC[a]) a++; let z = n - 1; while (!isC[z]) z--;
      const tri = (i, j, k) => { tris.push([i, j, k]); };
      const midsA = a > 1, midsZ = z < n - 1;
      for (let i = a; i < z; i++) { if ((i === a && midsA) || (i === z - 1 && midsZ)) continue; tri(R[0], R[i], R[i + 1]); }
      if (z === a + 1 && midsA && midsZ) { // one triangle touches both sides that carry extra points
        for (let i = 1; i < a; i++) tri(R[i], R[i + 1], R[z]);
        for (let i = z; i < n; i++) tri(R[i], R[(i + 1) % n], R[1]);
        return;
      }
      if (midsA) for (let i = 0; i < a; i++) tri(R[i], R[i + 1], R[a + 1]);
      if (midsZ) for (let i = z; i < n; i++) tri(R[i], R[(i + 1) % n], R[z - 1]);
    }
    for (const r of rings) triangulate(r);
    // ---- 4. back-to-back pairs enclose nothing; exact repeats are one triangle
    const seen = new Map(), keep = new Array(tris.length).fill(true);
    tris.forEach((t, i) => {
      const lo = Math.min(t[0], t[1], t[2]), at = t.indexOf(lo), rot = [t[at], t[(at + 1) % 3], t[(at + 2) % 3]], same = rot.join("_"), opp = rot[0] + "_" + rot[2] + "_" + rot[1];
      if (seen.has(same)) { keep[i] = false; return; }
      if (seen.has(opp)) { keep[i] = false; keep[seen.get(opp)] = false; seen.delete(opp); return; }
      seen.set(same, i);
    });
    const idx = []; tris.forEach((t, i) => { if (keep[i]) idx.push(t[0], t[1], t[2]); });
    const pos = new Float32Array(pts.length * 3); pts.forEach((q, i) => { pos[i * 3] = q[0]; pos[i * 3 + 1] = q[1]; pos[i * 3 + 2] = q[2]; });
    return { pos, idx: new Uint32Array(idx) };
  }
  /** Make triangles face outwards (positive volume). Some sources — and imported files — come inside-out. */
  function oriented(g) {
    const idx = triOf(g); if (volumeOf({ pos: g.pos, idx }) >= 0) return { pos: g.pos, idx };
    const out = new Uint32Array(idx); for (let i = 0; i < out.length; i += 3) { const t = out[i + 1]; out[i + 1] = out[i + 2]; out[i + 2] = t; } return { pos: g.pos, idx: out };
  }
  /**
   * `oriented`, but shell by shell for a part of several closed shells: a shell is a solid or a hollow by how many OTHER shells it lies
   * wholly inside (even = solid, odd = hollow — a cavity inside a part, or a part standing in that cavity), never by which way it
   * happens to be wound. Shells wound the wrong way for their role (a bad import: the inside surface of a hollow facing outwards)
   * are turned round. A shell only counts as inside another when several of its points, spread over it, all are — pieces that merely
   * run into each other are left alone — so a part whose shells are all wound right comes back exactly as `oriented` gives it.
   */
  function orientedByNesting(g) {
    const first = oriented(g), shells = components(first);
    if (shells.length < 2) return first;
    const pos = first.pos, idx = first.idx, info = shells.map((tris) => {
      const ix = new Uint32Array(tris.length * 3); tris.forEach((k, i) => { ix[i * 3] = idx[k * 3]; ix[i * 3 + 1] = idx[k * 3 + 1]; ix[i * 3 + 2] = idx[k * 3 + 2]; });
      const lo = [Infinity, Infinity, Infinity], hi = [-Infinity, -Infinity, -Infinity]; for (const v of ix) for (let a = 0; a < 3; a++) { const c = pos[v * 3 + a]; if (c < lo[a]) lo[a] = c; if (c > hi[a]) hi[a] = c; }
      const samples = [], step = Math.max(1, Math.floor(tris.length / 6)); for (let i = 0; i < tris.length && samples.length < 6; i += step) { const c = [0, 0, 0]; for (let q = 0; q < 3; q++) for (let a = 0; a < 3; a++) c[a] += pos[ix[i * 3 + q] * 3 + a] / 3; samples.push(c); }
      return { tris, ix, lo, hi, samples, vol: volumeOf({ pos, idx: ix }), T: null };
    });
    const depth = info.map((a, i) => { let d = 0; for (let j = 0; j < info.length; j++) { if (j === i) continue; const b = info[j]; if (a.lo.some((v, k) => v < b.lo[k] || a.hi[k] > b.hi[k])) continue; b.T = b.T || triTree(pos, b.ix); if (a.samples.every((p) => inside(b.T, p))) d++; } return d; });
    let flip = false, hollowed = false; info.forEach((a, i) => { if ((depth[i] % 2 === 0) !== (a.vol > 0)) flip = true; if (depth[i] % 2 === 1 && a.vol > 0) hollowed = true; }); // (hollowed: a shell wound as a solid is read as a hollow — said to the person)
    if (!flip) return first;
    const out = new Uint32Array(idx); info.forEach((a, i) => { if ((depth[i] % 2 === 0) === (a.vol > 0)) return; for (const k of a.tris) { const t = out[k * 3 + 1]; out[k * 3 + 1] = out[k * 3 + 2]; out[k * 3 + 2] = t; } });
    return { pos, idx: out, nested: hollowed };
  }
  const MAX_TRIS = 14000;
  const isClean = (g) => { if (!g.idx.length) return true; const e = edgeStats(g); return !(e.open || e.nonManifold || e.degenerate || e.flipped); };
  // When a cut does not come out as a clean closed solid (two surfaces meeting at an unlucky angle or exactly along an edge), it is
  // tried again with the second shape nudged: [grow in mm (how far its outermost point moves), shift x, y, z in mm]. Every value
  // is in millimetres and no point of the shape moves more than 0.0015 mm, whatever its size. Fixed values, so every device gets
  // the same answer. The first try is always the exact, un-nudged cut.
  const NUDGES = [[0, 0, 0, 0], [3e-4, 3.7e-4, 5.3e-4, 7.1e-4], [-3e-4, -5.9e-4, 4.3e-4, -3.1e-4], [5e-4, 6.7e-4, -7.3e-4, 4.1e-4], [7e-4, -4.7e-4, -6.1e-4, -8.3e-4], [-5e-4, 8.9e-4, 2.9e-4, -5.3e-4]];
  /** How many extra tries a cut may have. Decided by the size of the job (never by the clock, which differs between devices), so a big slow cut cannot freeze the screen six times over. */
  const retriesFor = (tris) => (tris <= 3000 ? 5 : tris <= 8000 ? 3 : tris <= 16000 ? 2 : 1);
  // ---------------------------------------------------------------- the cutting engine (Manifold)
  // Cuts and joins are done by Manifold (github.com/elalish/manifold, Apache-2.0 — the engine inside OpenSCAD and other CAD
  // tools), compiled to WebAssembly and kept, unmodified, in app/vendor/manifold. Its promise is exactly what this needs: a
  // closed solid in, a closed solid out — also for faces lying exactly on each other and for the 30th cut in a row, which is
  // where the built-in cutter above starts to leave gaps. The screen loads it and hands it over with setEngine(). Until then,
  // when it cannot be loaded, and for shapes Manifold will not take because they are not closed solids, the built-in cutter
  // does the job as before.
  let ENGINE = null;
  /** wasm: the set-up Manifold module ({ Manifold, Mesh }); null goes back to the built-in cutter. */
  function setEngine(wasm) { ENGINE = wasm && wasm.Manifold && wasm.Mesh ? wasm : null; }
  const engineName = () => (ENGINE ? "manifold" : "built-in");
  const EXACT_MAX = 300000; // triangles (both shapes together) Manifold is given
  /** The same surface with points closer than `tol` made one point (tol 0: only points at exactly the same place). Triangles that collapse are left out. */
  function weldPoints(g, tol) {
    const idx = triOf(g), pos = g.pos, pts = [], n = pos.length / 3, re = new Uint32Array(n);
    if (tol > 0) { const id = welder(tol, pts); for (let i = 0; i < n; i++) re[i] = id([pos[i * 3], pos[i * 3 + 1], pos[i * 3 + 2]]); }
    else { const at = new Map(); for (let i = 0; i < n; i++) { const k = pos[i * 3] + "," + pos[i * 3 + 1] + "," + pos[i * 3 + 2]; let v = at.get(k); if (v === undefined) { v = pts.length; at.set(k, v); pts.push([pos[i * 3], pos[i * 3 + 1], pos[i * 3 + 2]]); } re[i] = v; } }
    const tri = new Uint32Array(idx.length); let m = 0; for (let k = 0; k < idx.length; k += 3) { const a = re[idx[k]], b = re[idx[k + 1]], c = re[idx[k + 2]]; if (a === b || b === c || a === c) continue; tri[m++] = a; tri[m++] = b; tri[m++] = c; }
    const out = new Float32Array(pts.length * 3); pts.forEach((q, i) => { out[i * 3] = q[0]; out[i * 3 + 1] = q[1]; out[i * 3 + 2] = q[2]; });
    return { pos: out, idx: tri.slice(0, m) };
  }
  /**
   * Makes points that fall in the same thousandth-of-a-millimetre cell ONE point — exactly the cells edgeStats works in, so what
   * the closed-solid check sees is what the model really is. Triangles left without area (an edge too short to matter) are left
   * out; unused points go too.
   */
  function tidy(g) {
    const pos = g.pos, idx = g.idx, n = pos.length / 3, first = new Map(), to = new Int32Array(n), out = [], tri = [], used = new Int32Array(n).fill(-1);
    for (let i = 0; i < n; i++) { const k = Math.round(pos[i * 3] * 1e3) + "," + Math.round(pos[i * 3 + 1] * 1e3) + "," + Math.round(pos[i * 3 + 2] * 1e3), f = first.get(k); if (f === undefined) { first.set(k, i); to[i] = i; } else to[i] = f; }
    const put = (v) => { if (used[v] < 0) { used[v] = out.length / 3; out.push(pos[v * 3], pos[v * 3 + 1], pos[v * 3 + 2]); } return used[v]; };
    for (let k = 0; k < idx.length; k += 3) { const a = to[idx[k]], b = to[idx[k + 1]], c = to[idx[k + 2]]; if (a === b || b === c || a === c) continue; tri.push(put(a), put(b), put(c)); }
    return { pos: new Float32Array(out), idx: new Uint32Array(tri) };
  }
  const engineFine = (m) => !m.status || String(m.status()) === "NoError";
  /** One shape as a Manifold solid (kept in `made`, to be freed by the caller), or null when the engine will not take it. */
  // Manifold wants every point once. The studio's own shapes repeat points along seams (a tube's seam differs in the last
  // decimal), so points are joined first: exactly equal ones, and only if that is not enough, ones a hair apart.
  function engineSolid(g, made) { const fine = engineFine; for (const tol of [0, 1e-5, 1e-3]) { try { const w = weldPoints(g, tol); if (!w.idx.length) continue; const m = new ENGINE.Manifold(new ENGINE.Mesh({ numProp: 3, vertProperties: w.pos, triVerts: w.idx })); made.push(m); if (fine(m)) return m; } catch (e) { /* not a closed solid at this setting: try the next */ } } return null;  }
  /** A Manifold result back to { pos, idx } (null when it holds anything that is not a number). */
  function engineMesh(R) { const m = R.getMesh(), np = m.numProp || 3, nv = m.vertProperties.length / np, pos = new Float32Array(nv * 3); for (let i = 0; i < nv; i++) { pos[i * 3] = m.vertProperties[i * np]; pos[i * 3 + 1] = m.vertProperties[i * np + 1]; pos[i * 3 + 2] = m.vertProperties[i * np + 2]; } for (let i = 0; i < pos.length; i++) if (!Number.isFinite(pos[i])) return null; return tidy({ pos, idx: new Uint32Array(m.triVerts) }); }
  /** The cut done by Manifold. Returns { pos, idx }, or null when Manifold will not take these shapes (not closed solids) or fails in any way. */
  function exactCsg(oa, ob, mode) {
    const made = [], fine = engineFine;
    try {
      const A = engineSolid(oa, made); if (!A) return null; const B = engineSolid(ob, made); if (!B) return null;
      const R = mode === "union" ? A.add(B) : mode === "intersect" ? A.intersect(B) : A.subtract(B); made.push(R); if (!fine(R)) return null;
      return engineMesh(R);
    } catch (e) { return null; } finally { for (const m of made) { try { m.delete(); } catch (e) { /* already freed */ } } }
  }
  /** Every shape of `list` joined in ONE go by Manifold (its batch union, much faster than one join after another). null when there is no engine or it will not take them. */
  function exactUnionAll(list) {
    if (!ENGINE) return null; const made = [];
    try {
      const ms = []; for (const g of list) { const m = engineSolid(g, made); if (!m) return null; ms.push(m); }
      const R = ENGINE.Manifold.union(ms); made.push(R); if (!engineFine(R)) return null; return engineMesh(R);
    } catch (e) { return null; } finally { for (const m of made) { try { m.delete(); } catch (e) { /* already freed */ } } }
  }
  /** Shapes whose boxes do not even touch cannot cut each other: the answer with every triangle untouched — or null when they do touch. */
  function apartResult(oa, ob, mode) {
    const ba = boxOfPos(oa.pos), bb = boxOfPos(ob.pos); let apart = false; for (let k = 0; k < 3; k++) if (ba.min[k] > bb.max[k] + EPS || bb.min[k] > ba.max[k] + EPS) apart = true;
    return !apart ? null : mode === "union" ? merge([oa, ob]) : mode === "intersect" ? { pos: new Float32Array(0), idx: new Uint32Array(0) } : { pos: new Float32Array(oa.pos), idx: new Uint32Array(oa.idx) };
  }
  /** mode: "subtract" (a − b) | "union" | "intersect". a and b are { pos, idx } (closed solids). Returns { pos, idx }. */
  function csg(a, b, mode) {
    const total = triCount(a) + triCount(b), oa = oriented(a), ob = oriented(b), far = apartResult(oa, ob, mode); if (far) return far;
    let exact = null; if (ENGINE && total <= EXACT_MAX) { exact = exactCsg(oa, ob, mode); if (exact && isClean(exact)) return exact; }
    // No engine, or it would not take these shapes, or (never seen) its answer did not pass the closed-solid check: the built-in cutter.
    if (total > MAX_TRIS * 2) {
      if (exact) return exact;
      if (ENGINE && total <= EXACT_MAX) throw new Error("One of these shapes is not a closed solid, and together they are too detailed (over " + MAX_TRIS * 2 + " triangles) for the fallback cutter. Use Print check to find the gaps, or a simpler model.");
      throw new Error("These shapes are too detailed for an exact cut (over " + (ENGINE ? EXACT_MAX : MAX_TRIS * 2) + " triangles). Use a simpler model.");
    }
    const own = csgBuiltIn(oa, ob, mode, total);
    return exact && badEdges(exact) <= badEdges(own) ? exact : own;
  }
  /** The built-in cutter with its retries. */
  function csgBuiltIn(oa, ob, mode, total) {
    const first = csgOnce(oa, ob, mode);
    if (isClean(first) || !isClean(oa) || !isClean(ob)) return first; // clean already — or the shapes were not closed solids to begin with, so nudging cannot help
    const bx = boxOfPos(ob.pos), c = bx.center, reach = Math.max(1e-6, Math.hypot(bx.size[0], bx.size[1], bx.size[2]) / 2), tries = retriesFor(total); let best = first, bestBad = badEdges(first);
    for (let k = 1; k <= tries; k++) {
      const [g, tx, ty, tz] = NUDGES[k], f = 1 + g / reach, out = csgOnce(oa, xform(ob, (x, y, z) => [c[0] + (x - c[0]) * f + tx, c[1] + (y - c[1]) * f + ty, c[2] + (z - c[2]) * f + tz]), mode), bad = badEdges(out);
      if (!bad) return out; if (bad < bestBad) { best = out; bestBad = bad; }
    }
    return best;
  }
  const badEdges = (g) => { if (!g.idx.length) return 0; const e = edgeStats(g); return e.open + e.nonManifold + e.degenerate + e.flipped; };
  function csgOnce(oa, ob, mode) {
    const far = apartResult(oa, ob, mode); if (far) return far;
    const A = new Solid(toPolys(oa)), B = new Solid(toPolys(ob));
    if (mode === "union") { A.clipTo(B); B.clipTo(A); B.invert(); B.clipTo(A); B.invert(); }
    else if (mode === "intersect") { A.invert(); B.clipTo(A); B.invert(); A.clipTo(B); B.clipTo(A); A.invert(); B.invert(); }
    else { A.invert(); A.clipTo(B); B.clipTo(A); B.invert(); B.clipTo(A); B.invert(); A.invert(); B.invert(); }
    return fromPolys(A.all().concat(B.all()));
  }
  /** Closed-solid test: every edge shared by exactly two triangles (after merging equal points). */
  function edgeStats(part) {
    // points in the same thousandth-of-a-millimetre cell are one point; found by sorting the cells (no text keys: fast on big parts)
    const idx = triOf(part), pos = part.pos, n = pos.length / 3, q = new Float64Array(n * 3), used = new Uint8Array(n);
    for (let i = 0; i < q.length; i++) q[i] = Math.round(pos[i] * 1e3);
    for (let k = 0; k < idx.length; k++) used[idx[k]] = 1;
    const ord = []; for (let i = 0; i < n; i++) if (used[i]) ord.push(i);
    ord.sort((a, b) => q[a * 3] - q[b * 3] || q[a * 3 + 1] - q[b * 3 + 1] || q[a * 3 + 2] - q[b * 3 + 2]);
    const id = new Int32Array(n).fill(-1); let verts = 0;
    for (let k = 0; k < ord.length; k++) { const i = ord[k], j = k ? ord[k - 1] : -1; id[i] = j >= 0 && q[i * 3] === q[j * 3] && q[i * 3 + 1] === q[j * 3 + 1] && q[i * 3 + 2] === q[j * 3 + 2] ? id[j] : verts++; }
    // every edge once per triangle side, as (smaller point, larger point) × 2 + (1 when the triangle runs along it from smaller to larger)
    const keys = new Float64Array(idx.length); let m = 0, degenerate = 0;
    for (let k = 0; k < idx.length; k += 3) {
      const t = [id[idx[k]], id[idx[k + 1]], id[idx[k + 2]]];
      if (t[0] === t[1] || t[1] === t[2] || t[0] === t[2]) { degenerate++; continue; }
      for (let e = 0; e < 3; e++) { const a = t[e], b = t[(e + 1) % 3]; keys[m++] = (a < b ? a * 4194304 + b : b * 4194304 + a) * 2 + (a < b ? 1 : 0); }
    }
    const ks = keys.subarray(0, m).sort();
    // flipped: an edge whose two triangles run along it the same way round — one of them faces the wrong way (inside-out next to right-way-out)
    let open = 0, nonManifold = 0, flipped = 0, edges = 0;
    for (let i = 0; i < m;) { const e = Math.floor(ks[i] / 2); let c = 0, up = 0; while (i < m && Math.floor(ks[i] / 2) === e) { c++; up += ks[i] % 2; i++; } edges++; if (c === 1) open++; else if (c > 2) nonManifold++; else if (up !== 1) flipped++; }
    return { open, nonManifold, degenerate, flipped, verts, edges };
  }
  function volumeOf(part) {
    const idx = triOf(part), p = part.pos; let v = 0;
    for (let k = 0; k < idx.length; k += 3) { const a = idx[k] * 3, b = idx[k + 1] * 3, c = idx[k + 2] * 3; v += (p[a] * (p[b + 1] * p[c + 2] - p[b + 2] * p[c + 1]) - p[a + 1] * (p[b] * p[c + 2] - p[b + 2] * p[c]) + p[a + 2] * (p[b] * p[c + 1] - p[b + 1] * p[c])) / 6; }
    return v;
  }
  function areaOf(part) {
    const idx = triOf(part), p = part.pos; let s = 0;
    for (let k = 0; k < idx.length; k += 3) { const a = idx[k] * 3, b = idx[k + 1] * 3, c = idx[k + 2] * 3; const n = cross([p[b] - p[a], p[b + 1] - p[a + 1], p[b + 2] - p[a + 2]], [p[c] - p[a], p[c + 1] - p[a + 1], p[c + 2] - p[a + 2]]); s += Math.hypot(n[0], n[1], n[2]) / 2; }
    return s;
  }
  /**
   * Points where the surface touches itself: the triangles round a point should form ONE fan (each joined to the next across
   * an edge); two or more separate fans at one point mean two bits of surface that meet only in that point, like two cones tip
   * to tip. Every edge can still have exactly two triangles there, so the edge check alone does not see it. Points at the same
   * place (to a millionth of a millimetre) count as one. → how many such points, and the surface's Euler number
   * (points − edges + triangles: 2 for a ball-like solid, 0 with one hole through it) with those points counted once.
   */
  function pinchStats(part) {
    const idx = triOf(part), pos = part.pos, nt = idx.length / 3, ids = new Map(), id = new Int32Array(pos.length / 3); let nv = 0;
    for (let i = 0; i < id.length; i++) { const k = Math.round(pos[i * 3] * 1e6) + "," + Math.round(pos[i * 3 + 1] * 1e6) + "," + Math.round(pos[i * 3 + 2] * 1e6); let v = ids.get(k); if (v === undefined) { v = nv++; ids.set(k, v); } id[i] = v; }
    const at = Array.from({ length: nv }, () => []), edges = new Set(); let tris = 0;
    for (let t = 0; t < nt; t++) { const a = id[idx[t * 3]], b = id[idx[t * 3 + 1]], c = id[idx[t * 3 + 2]]; if (a === b || b === c || c === a) continue; tris++; at[a].push(b, c); at[b].push(c, a); at[c].push(a, b); for (const [x, y] of [[a, b], [b, c], [c, a]]) edges.add(x < y ? x * nv + y : y * nv + x); }
    let pinched = 0, used = 0;
    for (let v = 0; v < nv; v++) { const o = at[v]; if (!o.length) continue; used++; // o: for each triangle at v, its two other corners; triangles sharing a corner are in one fan
      const par = new Map(), find = (x) => { let r = x; while (par.get(r) !== r) r = par.get(r); par.set(x, r); return r; }; for (const x of o) if (!par.has(x)) par.set(x, x);
      for (let i = 0; i < o.length; i += 2) par.set(find(o[i]), find(o[i + 1])); let fans = 0; for (const x of par.keys()) if (find(x) === x) fans++; if (fans > 1) pinched++; }
    return { pinched, euler: used - edges.size + tris };
  }
  function partStats(part) { const b = boxOfPos(part.pos), e = edgeStats(part); return { triangles: triCount(part), size: b.size, volume_mm3: Math.abs(volumeOf(part)), area_mm2: areaOf(part), closed: e.open === 0 && e.nonManifold === 0, open_edges: e.open }; }

  // ------------------------------------------------------------------ round edges (fillet / chamfer)
  // Rounds the sharp outward edges of a closed solid the way a ball of the given radius rolling around the inside of the part
  // would leave them ("opening" the solid with a ball). Written for this studio; the cutting itself is done by Manifold.
  //   1. Find the outward edges; the sharp ones (the two faces meet at more than `min_angle`) are rounded.
  //   2. For each sharp edge, make two small convex pieces: a WEDGE (the material hugging the edge, as deep as the two lines
  //      where a ball of that radius touches the two faces) and a KEEP piece (the path of that ball along the edge).
  //      - Where two sharp edges run on round a bend (the rim of a hole, of a cylinder) their pieces meet in a mitre joint.
  //      - At an outward corner the places where the ball comes to rest are worked out exactly from the corner's faces (one
  //        place for the corner of a box; several, joined by short ridges, for the top of a pyramid that is longer than it is
  //        wide), and the corner gets a wedge and a keep piece of its own.
  //   3. The part minus (all wedges minus all keep pieces) is the rounded part.
  // Only material next to a sharp edge or corner is ever taken away, so flat faces stay exactly where they were, holes and
  // inward corners stay sharp, and a part whose outermost points lie on flat faces (a box, a plate, a cylinder) keeps its outer
  // size exactly. A pointed tip (a pyramid, a cone) is rounded off, so there the part gets a little shorter — as it must.
  // Chamfer is the same with a flat cut in place of the arc.
  // What it does not do exactly: a gentle edge (under min_angle) is left as it is, so next to one the result stands up to
  // r × (1/cos(angle/2) − 1) proud of a true rolled ball (0.04 r at 33°); the two faces beside an edge are
  // taken as flat, so where one of them is really folded along a gentle crease the cut is a little off there (0.03 r in the
  // tests' skew example); and corners where outward and inward edges meet are joined approximately.
  // Where two edges of DIFFERENT sharpness run on into each other (the 58° and 72° ridges of the library's low-poly "rounded
  // box") the joint is blended: a point where a ridge runs into a shallow fold (under 10°) is rounded as the exact corner it
  // would be if the fold were an edge, so the rounding depth changes over about a radius as a rolled ball's does. The cut there
  // stays within 0.02 r + 0.01 mm of a rolled ball (it was 0.09 × r: 0.09 / 0.18 mm at radius 1 / 2), and the volume taken off
  // that box is within 1 % of a converged Manifold shrink-then-grow (a 64-segment ball) at radius 1 and 2.
  // Soft creases: a gentle outward crease (5° to 21°) that runs alongside a sharp edge on the same flat face is rounded too, if the
  // rolled ball would leave at least 0.01 mm of it standing; it fades out over half a radius at its ends. (Under 5° it stays as it
  // is, so it stands up to 0.045 r proud.)
  // INSIDE CORNERS FOLLOW THE CAD CONVENTION, not the rolled ball. Where two rounded rims meet at an inside corner (the rim of a
  // pocket, the inside of an L) each rounding runs right into the corner and the two meet in a crease — a mitre. A ball really
  // rolled round the inside of the part cannot get into that corner, and would leave a little more material there: at a
  // square inside corner the mitre is about 0.08 × radius deeper than the rolled ball (0.084 mm at 1 mm, 0.24 mm at 3 mm,
  // measured against Manifold's shrink-then-grow). The same holds where one sharp edge runs into a face (the edge of a
  // pyramid or a rib meeting the plate it stands on): the rounding runs down to the face at full size and is cut off by it,
  // as a CAD fillet is, where the rolled ball would fade out just above the face (up to 0.13 × radius deeper in the tests,
  // more the flatter the edge meets the face). This is what people expect from a fillet tool, and it keeps every rounding the
  // same size from end to end.
  // Numbers: the arc is drawn with enough steps to stay within 0.007 mm of a true circle (16 to 48 steps a full turn), and every
  // rounded edge's arc is then drawn with 3, 2 or 1 times as many steps as that when the part has few, some or many arc steps in
  // all (the points lie ON the circle, so an inscribed polygon would take off a little too much; finer steps take off less).
  /**
   * Takes out "folds": two triangles lying exactly on each other, back to back (after tidy, so "exactly" means the same three
   * thousandth-of-a-millimetre cells). A fold has no thickness and no volume — it is a leftover skin where two cuts ended on
   * the same plane — and the surface is closed with or without it. Unused points go too.
   */
  function unfold(g) {
    const idx = g.idx, nt = idx.length / 3, by = new Map(), dead = new Uint8Array(nt); let any = false;
    for (let t = 0; t < nt; t++) {
      const a = idx[t * 3], b = idx[t * 3 + 1], c = idx[t * 3 + 2], lo = Math.min(a, b, c), hi = Math.max(a, b, c), mid = a + b + c - lo - hi, key = lo + "," + mid + "," + hi;
      const even = (a === lo && b === mid) || (b === lo && c === mid) || (c === lo && a === mid) ? 1 : -1, was = by.get(key); // which way round it runs
      if (!was) by.set(key, [[t, even]]); else { const k = was.findIndex((q) => q[1] === -even); if (k >= 0) { dead[t] = 1; dead[was[k][0]] = 1; was.splice(k, 1); any = true; } else was.push([t, even]); }
    }
    if (!any) return g;
    const tri = []; for (let t = 0; t < nt; t++) if (!dead[t]) tri.push(idx[t * 3], idx[t * 3 + 1], idx[t * 3 + 2]);
    return tidy({ pos: g.pos, idx: new Uint32Array(tri) });
  }
  /**
   * Takes out "needles": a triangle with one corner lying on its own longest side (within a thousandth of a millimetre). It has
   * no area and no direction of its own, so it shades wrongly and looks like a sharp edge to the next step. The triangle on the
   * other side of that long side is cut in two at the corner instead, so the surface stays closed and nothing moves.
   */
  function unneedle(g) {
    let idx = g.idx; const pos = g.pos, P = (i) => [pos[i * 3], pos[i * 3 + 1], pos[i * 3 + 2]], d2 = (a, b) => (a[0] - b[0]) ** 2 + (a[1] - b[1]) ** 2 + (a[2] - b[2]) ** 2;
    let list = null; // (the triangles worth looking at: all of them in the first round, then only the needles left over and the triangles just made)
    for (let pass = 0; pass < 40; pass++) { // (a row of needles along one line takes a few rounds: each round halves what is left)
      const nt = idx.length / 3, half = new Map(), dead = new Uint8Array(nt), extra = []; let any = false, vt = null;
      for (let t = 0; t < nt; t++) for (let j = 0; j < 3; j++) half.set(idx[t * 3 + j] * 4194304 + idx[t * 3 + (j + 1) % 3], t);
      const kept = [];
      for (let li = 0, ln = list ? list.length : nt; li < ln; li++) {
        const t = list ? list[li] : li;
        if (dead[t]) continue; const v = [idx[t * 3], idx[t * 3 + 1], idx[t * 3 + 2]], p = v.map(P), l = [d2(p[0], p[1]), d2(p[1], p[2]), d2(p[2], p[0])], j = l[0] >= l[1] && l[0] >= l[2] ? 0 : l[1] >= l[2] ? 1 : 2;
        const a = v[j], b = v[(j + 1) % 3], c = v[(j + 2) % 3], n = cross(sub(p[(j + 1) % 3], p[j]), sub(p[(j + 2) % 3], p[j])), h = Math.hypot(n[0], n[1], n[2]) / Math.sqrt(l[j]); // h: how far the third corner is from the long side
        if (!(h < 1e-3) || Math.min(l[0], l[1], l[2]) < 9e-6) continue; kept.push(t); // (a triangle that is merely short — a side under 0.003 mm — is not a needle: cutting its neighbour would only make another)
        const o = half.get(b * 4194304 + a); if (o === undefined || o === t || dead[o]) continue; let d = -1; for (let k = 0; k < 3; k++) { const w = idx[o * 3 + k]; if (w !== a && w !== b) d = w; } if (d < 0 || d === c) continue;
        if (pass >= 8) { const pa = p[j], pb = p[(j + 1) % 3], pc = p[(j + 2) % 3], pd = P(d), hgt = (x, y, z) => { const m = cross(sub(y, x), sub(z, x)); return Math.hypot(m[0], m[1], m[2]) / Math.sqrt(Math.max(d2(x, y), d2(y, z), d2(z, x))); }; const hn = Math.min(hgt(pc, pa, pd), hgt(pb, pc, pd)); if (hn < 1e-3 && hn <= 1.0 * Math.min(h, hgt(pa, pb, P(d)))) {
          // instead turn one of the neighbour's other two sides over (a flip), so that its corner d no longer sits in line with this needle
          const tn = (x, y, z) => { const m = cross(sub(y, x), sub(z, x)), L = Math.hypot(m[0], m[1], m[2]); return L > 0 ? [m[0] / L, m[1] / L, m[2] / L] : [0, 0, 0]; }, no = tn(pb, pa, pd);
          let fixed = false;
          for (const side of [0, 1]) { // side 0: turn a–d over; side 1: turn d–b over
            const u = side === 0 ? a : d, w = side === 0 ? d : b, q = half.get(w * 4194304 + u); // q runs w → u
            if (q === undefined || q === t || q === o || dead[q] || dead[o]) continue; let f = -1; for (let k = 0; k < 3; k++) { const z = idx[q * 3 + k]; if (z !== u && z !== w) f = z; } if (f < 0 || f === c || half.has((side === 0 ? b : a) * 4194304 + f) || half.has(f * 4194304 + (side === 0 ? b : a))) continue;
            const t1 = side === 0 ? [b, a, f] : [a, d, f], t2 = side === 0 ? [b, f, d] : [b, a, f];
            const n1 = tn(P(t1[0]), P(t1[1]), P(t1[2])), n2 = tn(P(t2[0]), P(t2[1]), P(t2[2]));
            if (n1[0] * no[0] + n1[1] * no[1] + n1[2] * no[2] < 0.5 || n2[0] * no[0] + n2[1] * no[1] + n2[2] * no[2] < 0.5 || Math.min(hgt(P(t1[0]), P(t1[1]), P(t1[2])), hgt(P(t2[0]), P(t2[1]), P(t2[2]))) <= Math.min(hgt(P(a), P(b), P(d)), hgt(P(idx[q * 3]), P(idx[q * 3 + 1]), P(idx[q * 3 + 2]))) * 1.05) continue; // (only a flip that clearly makes the worst of the two triangles fatter — so it can never go round in circles)
            dead[o] = 1; dead[q] = 1; extra.push(...t1, ...t2); any = true; fixed = true; break;
          }
          if (!fixed) { // last resort: the corner c lies on the long side, so it is joined to the nearer end of that side (a move of at most 0.04 mm along a straight line), which takes this needle and the triangle beside it away
            if (!vt) { vt = new Map(); for (let u = 0; u < nt; u++) for (let k = 0; k < 3; k++) { const z = idx[u * 3 + k]; (vt.get(z) || vt.set(z, []).get(z)).push(u); } }
            for (const keep of d2(pa, pc) <= d2(pb, pc) ? [a, b] : [b, a]) {
              if (d2(pc, P(keep)) > 0.0016) continue; // (never more than 0.04 mm)
              const Tc = vt.get(c), Tk = vt.get(keep); if (Tc.some((u) => dead[u]) || Tk.some((u) => dead[u])) continue;
              const shared = Tc.filter((u) => idx[u * 3] === keep || idx[u * 3 + 1] === keep || idx[u * 3 + 2] === keep); if (shared.length !== 2) continue;
              const nc = new Set(), nk = new Set(); for (const u of Tc) for (let k = 0; k < 3; k++) { const z = idx[u * 3 + k]; if (z !== c) nc.add(z); } for (const u of Tk) for (let k = 0; k < 3; k++) { const z = idx[u * 3 + k]; if (z !== keep) nk.add(z); }
              let links = 0; for (const z of nc) if (nk.has(z)) links++; if (links !== 2) continue; // (the two corners the joined edge's triangles share: no more, or the surface would pinch)
              const made = []; let ok = true;
              for (const u of Tc) { if (shared.includes(u)) continue; const w = [idx[u * 3], idx[u * 3 + 1], idx[u * 3 + 2]], w2 = w.map((z) => (z === c ? keep : z)), n0 = tn(P(w[0]), P(w[1]), P(w[2])), n1 = tn(P(w2[0]), P(w2[1]), P(w2[2])); if (n0[0] * n1[0] + n0[1] * n1[1] + n0[2] * n1[2] < 0.7 || hgt(P(w2[0]), P(w2[1]), P(w2[2])) < Math.min(1e-3, hgt(P(w[0]), P(w[1]), P(w[2])))) { ok = false; break; } made.push(w2); }
              if (!ok) continue;
              for (const u of Tc) dead[u] = 1; for (const u of Tk) dead[u] = 1; for (const u of Tk) if (!shared.includes(u)) extra.push(idx[u * 3], idx[u * 3 + 1], idx[u * 3 + 2]); for (const w2 of made) extra.push(...w2); any = true; break;
            }
          }
          continue;
        } } // (late rounds only, once a plain row of needles has had its turns: if cutting the neighbour would only leave needles again — the far corner d lies on the same line, or the neighbour's other corners do — it is left for now: the needle next door is cut along its own long side first, and this one is looked at again in the next round)
        dead[t] = 1; dead[o] = 1; extra.push(c, a, d, b, c, d); any = true; // the neighbour ran b → a → d: now c → a → d and b → c → d
      }
      if (!any) break; const tri = [], at = new Int32Array(nt); for (let t = 0; t < nt; t++) { at[t] = -1; if (!dead[t]) { at[t] = tri.length / 3; tri.push(idx[t * 3], idx[t * 3 + 1], idx[t * 3 + 2]); } }
      const next = []; for (const t of kept) if (at[t] >= 0) next.push(at[t]); for (let u = tri.length / 3, e = u + extra.length / 3; u < e; u++) next.push(u);
      list = next.sort((x, y) => x - y); idx = new Uint32Array(tri.concat(extra));
    }
    return idx === g.idx ? g : { pos, idx };
  }
  /**
   * Takes out "slivers": a triangle thinner than a thousandth of a millimetre with one side shorter than 0.015 mm — a hair-thin
   * strip left where two cuts ended almost, but not quite, on the same line. The two ends of that short side become one point
   * (so the surface moves by at most 0.015 mm there, far less than a printer can show). The caller checks that the surface is
   * still closed and clean afterwards, and keeps the old one if not.
   */
  function unsliver(g) {
    let cur = g;
    for (let pass = 0; pass < 12; pass++) {
      const pos = cur.pos, idx = cur.idx, nv = pos.length / 3, to = new Int32Array(nv).map((_, i) => i), nb = Array.from({ length: nv }, () => new Set()), busy = new Uint8Array(nv); let any = false;
      for (let t = 0; t < idx.length; t += 3) for (let j = 0; j < 3; j++) { nb[idx[t + j]].add(idx[t + (j + 1) % 3]); nb[idx[t + j]].add(idx[t + (j + 2) % 3]); }
      for (let t = 0; t < idx.length; t += 3) {
        const v = [idx[t], idx[t + 1], idx[t + 2]], p = v.map((i) => [pos[i * 3], pos[i * 3 + 1], pos[i * 3 + 2]]), l = [0, 1, 2].map((j) => Math.hypot(p[(j + 1) % 3][0] - p[j][0], p[(j + 1) % 3][1] - p[j][1], p[(j + 1) % 3][2] - p[j][2]));
        const n = cross(sub(p[1], p[0]), sub(p[2], p[0])), long = Math.max(l[0], l[1], l[2]), short = Math.min(l[0], l[1], l[2]); if (!(long > 0) || Math.hypot(n[0], n[1], n[2]) / long >= 1e-3 || short >= 0.015) continue;
        const j = l.indexOf(short), a = v[j], b = v[(j + 1) % 3]; if (busy[a] || busy[b]) continue; // (one change at a time around any point; the rest wait for the next round)
        // joining two points is only safe when the points next to BOTH of them are just the two far corners of the two triangles on that side — otherwise the surface would pinch
        let both = 0; for (const q of nb[a]) if (nb[b].has(q)) both++; if (both !== 2) continue;
        to[b] = a; any = true; busy[a] = 1; busy[b] = 1; for (const q of nb[a]) busy[q] = 1; for (const q of nb[b]) busy[q] = 1;
      }
      if (!any) break;
      const tri = []; for (let t = 0; t < idx.length; t += 3) { const a = to[idx[t]], b = to[idx[t + 1]], c = to[idx[t + 2]]; if (a !== b && b !== c && c !== a) tri.push(a, b, c); }
      const next = unfold(unneedle(tidy({ pos, idx: new Uint32Array(tri) }))); if (!isClean(next) || pinchStats(next).pinched > pinchStats(cur).pinched) break; cur = next;
    }
    return cur;
  }
  /**
   * Takes out "specks": a closed bit of surface smaller than a thousandth of a cubic millimetre that hangs on to the rest only
   * at single points (a hair-size flake or bubble left where three cuts met almost in one point). Each point where the surface
   * touches itself is taken apart into its separate fans of triangles; whatever then stands alone and is that small goes.
   * Nothing else moves. → the same object when there was nothing to take out.
   * A second kind: at such a point one of the fans is a pit or pimple under a tenth of a millimetre across (every side of every
   * triangle in it that short). Its points are all moved onto the touching point, which closes it (the surface moves by less
   * than 0.1 mm there). The caller checks the result and keeps the old surface if it is not sound.
   */
  function unspeck(g0) {
    let g = g0;
    { const idx = g.idx, pos = g.pos, nt = idx.length / 3, nv = pos.length / 3, at = Array.from({ length: nv }, () => []), to = new Int32Array(nv).map((_, i) => i), kept = new Uint8Array(nv); let any = false; for (let t = 0; t < nt; t++) for (let j = 0; j < 3; j++) at[idx[t * 3 + j]].push(t);
      const side = (a, b) => Math.hypot(pos[a * 3] - pos[b * 3], pos[a * 3 + 1] - pos[b * 3 + 1], pos[a * 3 + 2] - pos[b * 3 + 2]);
      for (let v = 0; v < nv; v++) { const ts = at[v]; if (ts.length < 2 || to[v] !== v) continue; const par = ts.map((_, i) => i), find = (i) => { while (par[i] !== i) { par[i] = par[par[i]]; i = par[i]; } return i; }, by = new Map(); // (a point already moved onto another is left alone, and one that others were moved onto stays put: no chains, no circles)
        ts.forEach((t, i) => { for (let j = 0; j < 3; j++) { const o = idx[t * 3 + j]; if (o === v) continue; if (by.has(o)) par[find(i)] = find(by.get(o)); else by.set(o, i); } });
        const fans = new Map(); ts.forEach((t, i) => { const r = find(i); fans.set(r, (fans.get(r) || []).concat([t])); }); if (fans.size < 2) continue;
        for (const fan of fans.values()) { let small = true; for (const t of fan) { const a = idx[t * 3], b = idx[t * 3 + 1], c = idx[t * 3 + 2]; if (side(a, b) >= 0.1 || side(b, c) >= 0.1 || side(c, a) >= 0.1) { small = false; break; } } if (!small) continue;
          for (const t of fan) for (let j = 0; j < 3; j++) { const o = idx[t * 3 + j]; if (o !== v && to[o] === o && !kept[o]) { to[o] = v; kept[v] = 1; any = true; } } } }
      if (any) { const root = (i) => to[i], tri = []; for (let t = 0; t < nt; t++) { const a = root(idx[t * 3]), b = root(idx[t * 3 + 1]), c = root(idx[t * 3 + 2]); if (a !== b && b !== c && c !== a) tri.push(a, b, c); } g = unfold(tidy({ pos, idx: new Uint32Array(tri) })); } }
    const idx = g.idx, pos = g.pos, nt = idx.length / 3, nv = pos.length / 3, at = Array.from({ length: nv }, () => []); for (let t = 0; t < nt; t++) for (let j = 0; j < 3; j++) at[idx[t * 3 + j]].push(t);
    const corner = new Int32Array(nt * 3); let next = 0, split = false; // corner: for every triangle corner, the number of its fan (a point with one fan keeps one number)
    for (let v = 0; v < nv; v++) { const ts = at[v]; if (!ts.length) continue; const par = ts.map((_, i) => i), find = (i) => { while (par[i] !== i) { par[i] = par[par[i]]; i = par[i]; } return i; }, by = new Map();
      ts.forEach((t, i) => { for (let j = 0; j < 3; j++) { const o = idx[t * 3 + j]; if (o === v) continue; if (by.has(o)) par[find(i)] = find(by.get(o)); else by.set(o, i); } });
      const name = new Map(); ts.forEach((t, i) => { const r = find(i); if (!name.has(r)) name.set(r, next++); for (let j = 0; j < 3; j++) if (idx[t * 3 + j] === v) corner[t * 3 + j] = name.get(r); }); if (name.size > 1) split = true; }
    if (!split) return g;
    const par = new Int32Array(next).map((_, i) => i), find = (i) => { while (par[i] !== i) { par[i] = par[par[i]]; i = par[i]; } return i; }; for (let t = 0; t < nt; t++) { par[find(corner[t * 3])] = find(corner[t * 3 + 1]); par[find(corner[t * 3 + 1])] = find(corner[t * 3 + 2]); }
    const vol = new Map(); for (let t = 0; t < nt; t++) { const a = idx[t * 3] * 3, b = idx[t * 3 + 1] * 3, c = idx[t * 3 + 2] * 3, r = find(corner[t * 3]); vol.set(r, (vol.get(r) || 0) + (pos[a] * (pos[b + 1] * pos[c + 2] - pos[b + 2] * pos[c + 1]) - pos[a + 1] * (pos[b] * pos[c + 2] - pos[b + 2] * pos[c]) + pos[a + 2] * (pos[b] * pos[c + 1] - pos[b + 1] * pos[c])) / 6); }
    let big = 0; for (const x of vol.values()) big = Math.max(big, Math.abs(x)); const tri = []; let cut = false;
    for (let t = 0; t < nt; t++) { if (Math.abs(vol.get(find(corner[t * 3]))) < 1e-3 && big >= 1e-3) { cut = true; continue; } tri.push(idx[t * 3], idx[t * 3 + 1], idx[t * 3 + 2]); }
    return cut ? tidy({ pos, idx: new Uint32Array(tri) }) : g;
  }
  // Limits. Rounding is done in one go on the page, so the biggest job let through has to finish in about 3 seconds on an ordinary
  // laptop. ROUND_MAX_WORK is that budget in "work units" — roughly milliseconds on the machine the costs below were measured on
  // (Dec 2026): each sharp edge 0.9 + 0.2 for every step of its arc; each corner 4 + 0.02 × (steps in a full turn)² (a flat
  // cut: 2.5), the square corner of a box 0.015 × steps² − 1 (1.5); and 0.085 for every triangle of the part.
  const ROUND_MAX_IN = 40000, ROUND_MAX_OUT = 200000, ROUND_MAX_WORK = 2600; // triangles in, triangles out, work units
  let BALL = null, BALL_N = 0;
  /** n directions spread evenly over a ball (a sunflower spiral): the same on every device. */
  function ballDirs(n) {
    if (BALL_N === n) return BALL; const out = [], g = Math.PI * (3 - Math.sqrt(5));
    for (let i = 0; i < n; i++) { const y = 1 - (2 * (i + 0.5)) / n, s = Math.sqrt(1 - y * y), a = i * g; out.push([Math.cos(a) * s, y, Math.sin(a) * s]); }
    BALL = out; BALL_N = n; return out;
  }
  /**
   * g: { pos, idx } closed solid in mm. radius in mm. opts: { mode: "round" | "chamfer", min_angle: degrees (default 33: a 12-sided or finer round shape counts as smooth) }.
   * Returns { pos, idx, edges (how many edges were rounded), segments }. Throws a plain-English Error when it cannot be done.
   */
  function roundEdges(g, radius, opts) {
    // The blend (the folds of the low-poly rounded box worked out as corners, and the gentle creases rounded beside sharp edges) adds corners and
    // edges. If with them the part is more than can be done in one go, or cannot be rounded cleanly, it is done without them — as before — and only refused if that fails too.
    try { return roundEdgesPlan(g, radius, opts, false); } catch (err) { if (!err || !(err.message || err.overWork)) throw err; } // (early refusals that have nothing to do with the blend simply come back the same from the second go)
    return roundEdgesPlan(g, radius, opts, true);
  }
  function roundEdgesPlan(g, radius, opts, plain) {
    const o = opts || {}, chamfer = o.mode === "chamfer", word = chamfer ? "cut" : "radius";
    if (!(typeof radius === "number" && Number.isFinite(radius) && radius > 0)) throw new Error("Round edges needs a radius greater than 0 (in mm).");
    if (!ENGINE) throw new Error("Round edges needs the exact cutting engine, and it has not loaded. Check your connection, reload the page and try again.");
    const minAngle = clamp(num(o.min_angle, 33), 5, 170), r = radius;
    if (triCount(g) > ROUND_MAX_IN) throw new Error("This part is too detailed to round its edges in one go (" + triCount(g) + " triangles; the most is " + ROUND_MAX_IN + "). Use a simpler model.");
    const box0 = boxOfPos(g.pos), small = Math.min(...box0.size), top = Math.floor(small * 0.49 * 100) / 100;
    if (r > small * 0.49) throw new Error("That " + word + " is too big for this part: its smallest size is " + (Math.round(small * 100) / 100) + " mm, so use " + top + " mm or less.");
    const made = [], keep = (m) => { made.push(m); return m; }, fine = (m) => !m.status || String(m.status()) === "NoError";
    try {
      const og = orientedByNesting(g); let A = null;
      for (const tol of [0, 1e-5, 1e-3]) { try { const w = weldPoints(og, tol); if (!w.idx.length) continue; const m = keep(new ENGINE.Manifold(new ENGINE.Mesh({ numProp: 3, vertProperties: w.pos, triVerts: w.idx }))); if (fine(m) && m.numTri() > 0) { A = m; break; } } catch (e) { /* not a closed solid at this setting: try the next */ } }
      if (!A) throw new Error("Round edges needs a closed solid, and this part has gaps. Use Print check to find them.");
      const mesh = A.getMesh(), np = mesh.numProp || 3, vp = mesh.vertProperties, tv = mesh.triVerts, nv = vp.length / np, nt = tv.length / 3;
      const P = (i) => [vp[i * np], vp[i * np + 1], vp[i * np + 2]];
      const add = (a, b, s) => [a[0] + b[0] * s, a[1] + b[1] * s, a[2] + b[2] * s];
      // ---- 1. the faces, and every outward edge: the sharp ones are rounded, the gentle ones (part of a curved surface) are kept
      const tn = new Array(nt), half = new Map(), vt = Array.from({ length: nv }, () => []);
      for (let t = 0; t < nt; t++) { const a = tv[t * 3], b = tv[t * 3 + 1], c = tv[t * 3 + 2], pa = P(a); tn[t] = unit(cross(sub(P(b), pa), sub(P(c), pa))); half.set(a * nv + b, t); half.set(b * nv + c, t); half.set(c * nv + a, t); vt[a].push(t); vt[b].push(t); vt[c].push(t); }
      const third = (t, a, b) => { for (let k = 0; k < 3; k++) { const v = tv[t * 3 + k]; if (v !== a && v !== b) return v; } return a; };
      const cosSharp = Math.cos((minAngle * Math.PI) / 180), SAME = 1 - 1e-7, // SAME: two faces under 0.03° apart count as one flat face
         inward = new Uint8Array(nv), odd = new Uint8Array(nv), sharp = [], atVert = Array.from({ length: nv }, () => []), raysAt = Array.from({ length: nv }, () => []), fringe = [], COS_RIDGE_SIDE = Math.cos((5 * Math.PI) / 180), COS_RIDGE_MAX = Math.cos((21 * Math.PI) / 180), caveAt = Array.from({ length: nv }, () => []);
      for (const [key, t1] of half) {
        const a = Math.floor(key / nv), b = key - a * nv; if (a > b) continue; const t2 = half.get(b * nv + a); if (t2 === undefined) continue;
        const n1 = tn[t1], n2 = tn[t2], cs = dot(n1, n2); if (cs > SAME) continue;
        const pa = P(a), pb = P(b), len = Math.hypot(pb[0] - pa[0], pb[1] - pa[1], pb[2] - pa[2]); if (!(len > 1e-9)) continue;
        const o2 = P(third(t2, a, b)), side = dot(n1, sub(o2, pa));
        if (side > 1e-7 * len || cs < -0.9995) { // an inward (concave) edge, or a knife edge with no room for a ball: left as it is
          inward[a] = 1; inward[b] = 1; if (side > 1e-7 * len) { const c = { n1, n2, len }; caveAt[a].push(c); caveAt[b].push(c); } else { odd[a] = 1; odd[b] = 1; } continue;
        }
        // gentle: under min_angle — or too short to see (the hair-fine facets an earlier cut can leave behind)
        const e = { a, b, t1, t2, n1, n2, pa, pb, len, d: unit(sub(pb, pa)), cs, is: !(cs > cosSharp || len < 0.02), end: [null, null] }; raysAt[a].push(e); raysAt[b].push(e);
        if (e.is) { sharp.push(e); atVert[a].push(e); atVert[b].push(e); } else if (!chamfer && e.len >= 0.02 && cs <= COS_RIDGE_SIDE && cs >= COS_RIDGE_MAX) fringe.push(e);
      }
      // A faceted bend (the rounded corner of a low-poly box) is a row of edges running side by side: a few sharp ones and, on the
      // flat faces beside them, shallow creases (5° up to min_angle) that the sharp edges' own rounding does not touch. A ball
      // rolling there touches those creases as well, and leaving them out leaves a sliver of material along each (2 to 3 % of
      // what the rounding of such a box takes off). A crease that runs PARALLEL to a sharp edge on the same flat face (within 8°)
      // belongs to the bend and is rounded with it (its rounding is at most 1.5 % of the radius deep, and fades out over half a radius at each end; one under 0.01 mm deep is
      // below what the cut can join cleanly, and is left); a crease anywhere else (the sides of a faceted cylinder run across its rims) is a smooth
      // surface and stays as it is.
      if (!plain && fringe.length && sharp.length) {
        const fid = new Int32Array(nt).fill(-1); let nf = 0; // flat faces: triangles joined across edges whose two faces are the same plane
        for (let t0 = 0; t0 < nt; t0++) { if (fid[t0] >= 0) continue; fid[t0] = nf; const st = [t0]; while (st.length) { const t = st.pop(); for (let k = 0; k < 3; k++) { const u = half.get(tv[t * 3 + ((k + 1) % 3)] * nv + tv[t * 3 + k]); if (u !== undefined && fid[u] < 0 && dot(tn[t], tn[u]) > SAME) { fid[u] = nf; st.push(u); } } } nf++; }
        const byFace = new Map(); for (const e of sharp) for (const f of [fid[e.t1], fid[e.t2]]) { if (!byFace.has(f)) byFace.set(f, []); byFace.get(f).push(e); }
        for (const e of fringe) if (r * (1 / Math.cos(Math.acos(clamp(e.cs, -1, 1)) / 2) - 1) >= 0.01 && [fid[e.t1], fid[e.t2]].some((f) => (byFace.get(f) || []).some((s) => Math.abs(dot(s.d, e.d)) > 0.99))) { e.soft = true; sharp.push(e); }
      }
      // ---- 2. where the rolling ball's path along each edge starts and stops
      const segs = clamp(4 * Math.ceil(Math.PI / Math.acos(clamp(1 - 0.007 / r, 0.5, 0.99999)) / 4), 16, 48), step = (Math.PI * 2) / segs;
      // The arc of an edge is drawn finer than the corners' balls were: straight steps between points on a circle lie inside it, so
      // the rounding takes off a little too much, and along the 330 mm of ridges of a low-poly box that is 4 % of what the rounding
      // removes (3 % on a plain box at radius 1). Three times as many steps make that surplus nine times smaller (under 0.5 %).
      // (Only while the part is simple enough that the finer arcs stay light: the steps of all its sharp edges at the corners' step
      // are counted — up to 800 the arcs get three times as many, up to 1300 twice as many, and beyond that the corners' step.)
      let arcFine = 1; const arcSteps = (e) => Math.max(1, Math.round(((e.fine || arcFine) * e.phi) / step));
      const same = (x, y) => dot(x, y) > SAME;
      const prep = (e) => { // reach: how far from the edge the ball touches each face; off: from a point of the edge to the middle of the ball touching both faces there
        if (e.phi === undefined) { const phi = Math.acos(clamp(e.cs, -1, 1)), reach = r * Math.tan(phi / 2), a1 = unit(cross(e.n1, e.d)); e.phi = phi; e.reach = reach; e.off = add(add([0, 0, 0], a1, reach), e.n1, -r); } return e; // a1: along face 1, away from the edge (triangle 1 runs a→b, so its inside is to the left of d seen from outside)
      };
      /** How far along the edge (from its end v, in direction din) the ball's path starts: where it meets the nearest other face of that corner. −Infinity: no such face. */
      // (Only a face whose plane has the whole part behind it around this point can stop the ball. Where some neighbouring point
      // of the surface stands in FRONT of a face's plane — the surface is dented inwards somewhere round the point — the part goes on
      // beyond that plane and it is no wall. Counting such a face made the ball "rest" too early and cut up to 0.15 × radius too
      // deep along the edge beside such points: the library's rounded box, Dec 2026.)
      const wallAt = (v, ng) => { const pv = P(v); for (const t of vt[v]) for (let k = 0; k < 3; k++) { const w = tv[t * 3 + k]; if (w === v) continue; const q = P(w), d = [q[0] - pv[0], q[1] - pv[1], q[2] - pv[2]], l = Math.hypot(d[0], d[1], d[2]); if (dot(ng, d) > 1e-4 * l) return false; } return true; };
      const clipAt = (e, v, din) => { let clip = -Infinity; const seen = []; for (const t of vt[v]) { const ng = tn[t]; if (same(ng, e.n1) || same(ng, e.n2) || seen.some((q) => dot(q, ng) > 0.999999)) continue; seen.push(ng); if (inward[v] && !wallAt(v, ng)) continue; const den = dot(ng, din); if (den < -1e-6) clip = Math.max(clip, (-r - dot(ng, e.off)) / den); } return clip; };
      // ---- 2a. sharp edges that run into an inside corner. Three flat faces meet at such a point, and what a rolling ball leaves
      // there follows from them exactly:
      //   "through" — ONE sharp edge standing on a face G (the edge of a pyramid, a rib or a leaning bar where it meets the plate
      //     it stands on): the ball rolls on along the edge straight through G's surface into the material behind it, so the
      //     rounding runs right down to G and is simply cut off by G's plane.
      //   "meet" — TWO sharp edges with an inside edge between them (the rim of a pocket at one of its inside corners, where the
      //     pocket's walls lean): the part there is two wedges of material side by side, each rounded along its own edge, so
      //     each rounding is cut off by the other wedge's wall, and in the material both wedges share only what lies outside
      //     BOTH roundings is taken away.
      // (Where the inside edge stands square to both rim edges — an upright hole, a square notch — the two roundings are alike
      // and meet in a plain mitre joint; that is made further down.)
      const joint = new Array(nv), dinAt = (e, v) => (e.a === v ? e.d : [-e.d[0], -e.d[1], -e.d[2]]);
      for (let v = 0; v < nv; v++) {
        if (!inward[v] || odd[v] || raysAt[v].length !== atVert[v].length) continue; const sh = atVert[v], cv = caveAt[v];
        const N = []; for (const t of vt[v]) if (!N.some((q) => same(q, tn[t]))) N.push(tn[t]); if (N.length !== 3) continue;
        if (sh.length === 1 && cv.length === 2) {
          const e = sh[0], G = N.find((n) => !same(n, e.n1) && !same(n, e.n2)), g = G ? dot(G, dinAt(e, v)) : 0;
          if (g > 0.05 && g < 1 - 1e-9) joint[v] = { G }; // (an edge standing exactly upright ends flat on the face anyway)
        } else if (sh.length === 2 && cv.length === 1) {
          const [e1, e2] = sh, F = [e1.n1, e1.n2].find((x) => same(x, e2.n1) || same(x, e2.n2)); if (!F) continue;
          const w1 = same(e1.n1, F) ? e1.n2 : e1.n1, w2 = same(e2.n1, F) ? e2.n2 : e2.n1, d1 = dinAt(e1, v), d2 = dinAt(e2, v), u = unit(cross(w1, w2)), cr = cross(d1, d2);
          if (dot(w1, w2) > cosSharp) { if (Math.abs(dot(u, d1)) <= 0.53 && Math.abs(dot(u, d2)) <= 0.53) joint[v] = { rim: true }; continue; } // a gentle inside bend — two facets of a round hole, also one drilled at a slant of up to about 30° — is a rim: the plain mitre joint further down (within 0.05 × radius of exact in the tests; at 45° it is not, and that is refused below)
          if (Math.hypot(cr[0], cr[1], cr[2]) < 0.1 || !(dot(w2, d1) > 0.02) || !(dot(w1, d2) > 0.02)) continue;
          if (Math.abs(dot(u, d1)) > 0.02 || Math.abs(dot(u, d2)) > 0.02) joint[v] = { walls: new Map([[e1, w2], [e2, w1]]) }; // the inside edge leans
        }
      }
      // Everywhere else a rounding runs along the two faces beside its edge, so they have to be flat there. Where a face is
      // creased inwards right beside a sharp edge (a crease of more than 10°, leaving the edge's own end at a slant) and the point
      // is not one of the plain inside corners above — a twisted face, a screw thread, several inside edges meeting — there is
      // nothing flat to run on, and the result would be stepped. Said plainly instead.
      let slantRim = false; // a rim that crosses the facets of a round hole at a slant: tried (it mostly works), and named as the reason if it does not
      const across = (t, v, o) => { const x = half.get(v * nv + o), y = half.get(o * nv + v); return x === t ? y : x; };
      for (const e of sharp) for (const t of [e.t1, e.t2]) { const o = third(t, e.a, e.b), po = P(o);
        for (const [v, pv, pu] of [[e.a, e.pa, e.pb], [e.b, e.pb, e.pa]]) { if (joint[v] && !joint[v].rim) continue; const nb = across(t, v, o); if (nb === undefined || dot(tn[nb], tn[t]) > 0.985) continue; const sd = sub(po, pv), sl = Math.hypot(sd[0], sd[1], sd[2]), w = P(third(nb, v, o));
          if (sl > 0.02 && dot(tn[t], sub(w, pv)) > 1e-7 * sl && dot(sd, sub(pu, pv)) > 0.05 * sl * e.len) { if (joint[v]) { slantRim = true; continue; } throw new Error("The edges of this part cannot be rounded cleanly: one of its sharp edges runs into an inward crease where the surface is not flat on both sides (as on a twisted face, a screw thread, or where several inside edges meet), and a rounding needs flat faces to run on."); } } }
      for (const e of sharp) {
        prep(e);
        for (let k = 0; k < 2; k++) {
          const v = k ? e.b : e.a, pv = k ? e.pb : e.pa, din = k ? [-e.d[0], -e.d[1], -e.d[2]] : e.d, clip = clipAt(e, v, din); let ext = -Infinity;
          for (const f of atVert[v]) { if (f === e) continue; for (const [mine, other] of [[f.n1, f.n2], [f.n2, f.n1]]) { if (!(same(mine, e.n1) || same(mine, e.n2)) || same(other, e.n1) || same(other, e.n2)) continue; const den = dot(other, din); if (den > 1e-6) ext = Math.max(ext, (-r - dot(other, e.off)) / den); } }
          const kind = e.soft ? "flat" : clip > 1e-9 ? "corner" : ext > -Infinity && ext < -1e-9 ? "reach" : "flat", t = e.soft ? Math.min(0.5 * r, 0.3 * e.len) : kind === "corner" ? clip : kind === "reach" ? ext : 0;
          e.end[k] = { e, v, pv, din, kind, t, c: add(add(pv, e.off, 1), din, t) };
          if (joint[v] && !joint[v].rim) Object.assign(e.end[k], { kind: joint[v].G ? "through" : "meet", t: 0, c: add(pv, e.off, 1), joint: joint[v] });
        }
      }
      // ---- 2b. outward corners (every edge at the point is an outward one): worked out exactly. A ball pushed into such a corner
      // comes to rest touching three of its faces; with more than three faces it can rest in several places, joined by short
      // ridges (the top of a pyramid that is longer than it is wide). Those resting places (X) are found from the faces; each
      // edge's path starts at one of them. Rim points — two sharp edges running on round a bend — are left to the mitre joint below.
      const near = (p, q) => Math.hypot(p[0] - q[0], p[1] - q[1], p[2] - q[2]) < 1e-6 * (r + Math.hypot(p[0], p[1], p[2])) + 1e-9, corners = [];
      // One corner worked out from a set of faces N (a convex corner: every face a wall) and the edges rs that run into it.
      // → { v, pv, N, Xs, rays, square } with nothing changed yet, or null when it cannot be worked out this way.
      const clipIn = (e, din, planes) => { let clip = -Infinity; for (const ng of planes) { if (same(ng, e.n1) || same(ng, e.n2)) continue; const den = dot(ng, din); if (den < -1e-6) clip = Math.max(clip, (-r - dot(ng, e.off)) / den); } return clip; };
      const cornerOf = (v, N, rs) => {
        const pv = P(v), Xs = [];
        const rest = (a, b, c) => { // the point r inside three faces (measured from the corner) — kept if it is inside every other face of the corner too
          const bc = cross(b, c), det = dot(a, bc); if (Math.abs(det) < 1e-9) return; const ca = cross(c, a), ab = cross(a, b), x = [-r * (bc[0] + ca[0] + ab[0]) / det, -r * (bc[1] + ca[1] + ab[1]) / det, -r * (bc[2] + ca[2] + ab[2]) / det];
          if (N.some((n) => dot(n, x) > -r + 1e-6 * r)) return; const p = add(pv, x, 1); if (!Xs.some((q) => near(q.p, p))) Xs.push({ p, ends: [], feet: N.filter((n) => dot(n, x) > -r - 1e-6 * r) });
        };
        if (N.length <= 20) { for (let i = 0; i < N.length; i++) for (let j = i + 1; j < N.length; j++) for (let k = j + 1; k < N.length; k++) rest(N[i], N[j], N[k]); } // every three faces
        else for (const e of rs) for (const n of N) if (!same(n, e.n1) && !same(n, e.n2)) rest(e.n1, e.n2, n); // many faces (the tip of a cone): the two faces of each edge with every third
        if (!Xs.length) return null;
        const rays = [];
        for (const e of rs) {
          prep(e); const k = e.a === v ? 0 : 1, din = k ? [-e.d[0], -e.d[1], -e.d[2]] : e.d, clip = clipIn(e, din, N); if (clip === -Infinity) return null;
          const X = Xs.find((q) => near(q.p, add(add(pv, e.off, 1), din, clip))), room = e.len - Math.max(clip, 0) - (e.is && e.end[1 - k].t > 0 ? e.end[1 - k].t : 0); if (!X || (!e.is && !(room > 1e-6 * e.len))) return null;
          rays.push({ e, k, din, clip, X, own: true, more: Math.min(Math.max(0.06 * r, 0.02), 0.4 * Math.max(room, 0)) }); // more: how far past the start of its path a gentle edge is kept whole by the corner's keep piece
        }
        return { v, pv, N, Xs, rays, square: false };
      };
      const settle = (cn) => { // the edges' ends now start at the corner's resting places
        for (const q of cn.rays) if (q.e.is && q.own) { const en = q.e.end[q.k]; en.kind = "corner"; en.t = q.clip; en.c = q.X.p; en.corner = true; q.X.ends.push(en); }
        corners.push(cn);
      };
      for (let v = 0; v < nv; v++) {
        const rs = raysAt[v], sh = atVert[v]; if (rs.length < 3) continue;
        const N = []; for (const t of vt[v]) if (!N.some((q) => same(q, tn[t]))) N.push(tn[t]); if (N.length < 3 || N.length > 160) continue;
        if (inward[v]) {
          if (plain) continue;
          // A point with one or two shallow inward folds (under 10°) between its faces, everything else outward — the low-poly
          // rounded box where a grid line crosses a ridge. The part there is two (or four) outward corners side by side that share
          // all faces but the folded ones: for each fold, one corner has the face on this side of it, the other the face beyond.
          // Each is worked out as an outward corner; an edge that lies in several belongs to the one that lets its ball roll furthest.
          // (Rounding only. A flat cut is left to the plain joint further down, as before.)
          const folds = caveAt[v]; if (chamfer || odd[v] || joint[v] || folds.length < 1 || folds.length > 2 || !folds.every((c) => dot(c.n1, c.n2) > 0.9848) || !sh.length) continue;
          const drops = folds.length === 1 ? [[folds[0].n2], [folds[0].n1]] : [[folds[0].n1, folds[1].n1], [folds[0].n1, folds[1].n2], [folds[0].n2, folds[1].n1], [folds[0].n2, folds[1].n2]];
          const cones = drops.map((drop) => { const gone = (n) => drop.some((d) => same(n, d)), Nk = N.filter((n) => !gone(n)), rk = rs.filter((e) => !gone(e.n1) && !gone(e.n2)); return Nk.length >= 3 && rk.length >= 2 ? cornerOf(v, Nk, rk) : null; });
          if (cones.some((cn) => !cn) || !sh.every((e) => cones.some((cn) => cn.rays.some((x) => x.e === e)))) continue;
          for (const e of sh) { const q = cones.map((cn) => cn.rays.find((x) => x.e === e)).filter(Boolean), best = q.reduce((m, x) => (x.clip < m.clip ? x : m), q[0]); for (const x of q) x.own = x === best; }
          // Each of these corners can also have an edge that is not an edge of the part: where a face folded in beside a ridge
          // takes the place of the ridge's own face (the fold starts at this point and runs off at a slant, so close to the
          // point it lies nearer the ridge than the rounding reaches). The ball rolls along that hidden edge too, a little
          // shallower than along the ridge itself — its path is kept as well, for a short way.
          for (const cn of cones) { cn.hidden = []; const Nk = cn.N, around = []; // the faces at the far ends of the edges that leave this point: the hidden path stops where its ball first touches one of them
            for (const e of rs) { const w = e.a === v ? e.b : e.a, pw = P(w); for (const t of vt[w]) if (!around.some((q) => same(q.n, tn[t]) && Math.abs(dot(q.n, sub(pw, q.p))) < 1e-6) && wallAt(w, tn[t])) around.push({ n: tn[t], p: pw }); }
            for (let i = 0; i < Nk.length; i++) for (let j = i + 1; j < Nk.length; j++) { const cs = dot(Nk[i], Nk[j]); if (cs > cosSharp || cs < -0.9995) continue;
              let u = unit(cross(Nk[i], Nk[j])); for (const sg of [1, -1]) { const din = [u[0] * sg, u[1] * sg, u[2] * sg]; if (Nk.some((n) => dot(n, din) > 1e-6)) continue; // not an edge of this corner in that direction
                if (rs.some((e) => dot(dinAt(e, v), din) > 1 - 1e-9)) continue; // a real edge: it has its own pieces
                let n1 = Nk[i], n2 = Nk[j]; if (dot(cross(n1, din), n2) > 0) { n1 = Nk[j]; n2 = Nk[i]; } const phi = Math.acos(clamp(cs, -1, 1)), reach = r * Math.tan(phi / 2), pe = { n1, n2, d: din, cs, phi, reach, off: add(add([0, 0, 0], unit(cross(n1, din)), reach), n1, -r) }, clip = clipIn(pe, din, Nk);
                if (!(clip > -4 * r)) continue; const c0 = add(add(cn.pv, pe.off, 1), din, clip); let far = 3 * r;
                for (const q of around) { const den = dot(q.n, din); if (den > 1e-6) far = Math.min(far, (-r - dot(q.n, sub(c0, q.p))) / den); }
                if (far > 0.05 * r) cn.hidden.push({ pe, c0, c1: add(c0, din, far) }); } } }
          for (const cn of cones) settle(cn);
          continue;
        }
        if (!sh.length) { let pointed = false; for (let i = 0; i < N.length && !pointed; i++) for (let j = i + 1; j < N.length; j++) if (dot(N[i], N[j]) < cosSharp) { pointed = true; break; } if (!pointed) continue; } // a point on a smoothly curved surface is not a corner
        if (sh.length === 2 && N.length === 3 && [sh[0].n1, sh[0].n2].some((x) => same(x, sh[1].n1) || same(x, sh[1].n2)) && Math.abs(dot(sh[0].d, sh[1].d)) >= cosSharp) continue; // a rim that bends gently here: mitre joint (a sharper bend is a corner — a mitre there would itself be a sharp edge)
        const cn = cornerOf(v, N, rs); if (!cn) continue;
        // square: three faces at right angles, every edge sharp (the corner of a box) — the commonest corner, and the one where the
        // edges' own pieces already fit together exactly, so it needs no pieces of its own
        cn.square = N.length === 3 && cn.rays.length === 3 && cn.rays.every((q) => q.e.is) && Math.abs(dot(N[0], N[1])) < 1e-6 && Math.abs(dot(N[1], N[2])) < 1e-6 && Math.abs(dot(N[0], N[2])) < 1e-6;
        settle(cn); if (cn.square) for (const q of cn.rays) q.e.end[q.k].square = true;
      }
      if (!sharp.length && !corners.length) throw new Error("This part has no sharp outward edges to round.");
      for (const e of sharp) if (e.end[0].t + e.end[1].t > e.len * (1 - 1e-6)) throw new Error("That " + word + " is too big for the small details of this part: one of its sharp edges is only " + (Math.round(e.len * 100) / 100) + " mm long, and an edge needs to be about twice the " + word + " or longer. Try a smaller one.");
      { // How finely each edge's arc is drawn (1, 2 or 3 times the plain steps). The points lie ON the circle, so an inscribed polygon takes off a
        // little too much: per edge r² × length × turn × (step / fineness)² / 12 cubic millimetres (3 % of what a box's right-angle edge takes off at
        // radius 1 with the plain step). Each edge gets the fewest times that brings its own error under 0.002 mm (length × turn × step² / 12 / fineness²) — decided by the edge alone, so a
        // part and the same part cut in pieces round alike — and a part with many arc steps in all (a gear) is held to 2 or 1 so that its triangles
        // stay within the limit.
        let k0 = 0; for (const e of sharp) k0 += chamfer ? 1 : Math.max(1, Math.round(e.phi / step));
        const top = chamfer ? 1 : k0 <= 800 ? 3 : k0 <= 1300 ? 2 : 1; arcFine = 1;
        for (const e of sharp) { e.fine = top === 1 ? 1 : clamp(Math.ceil(Math.sqrt((e.len * e.phi * step * step) / (12 * 0.002))), 1, top); arcFine = Math.max(arcFine, e.fine); }
      }
      let work = 0.085 * nt; for (const cn of corners) work += chamfer ? (cn.square ? 1.5 : 2.5) : cn.square ? Math.max(2, 0.015 * segs * segs - 1) : 4 + 0.02 * segs * segs;
      for (const e of sharp) work += 0.9 + 0.2 * (chamfer ? 1 : Math.max(1, Math.round(e.phi / step)));
      if (work > ROUND_MAX_WORK) throw Object.assign(new Error("This part is too much to round in one go: " + sharp.length + " sharp edges and " + corners.length + " corners at this " + word + " is about " + (Math.ceil((work / ROUND_MAX_WORK) * 10) / 10) + " times what can be done without the page freezing. " + (chamfer ? "Split the part into pieces (Tools → Split) and do them one at a time, or use a simpler part." : "A smaller radius or the Flat cut style needs less work; or split the part into pieces (Tools → Split) and round them one at a time.")), { overWork: !plain });
      // The pieces are built and the cut is made — and if the result is not one clean closed solid (now and then two surfaces
      // meet at an unlucky spot), it is done again with the pieces' spare margins a little different. The rounding itself is the
      // same every time; only how far the pieces overlap each other changes. Fixed values, so every device gets the same answer.
      // (solids: the pieces that are material — a closed hollow inside a part is a shell of its own, but not a piece)
      const shells0 = (() => { const t = tidy({ pos: new Float32Array(og.pos), idx: new Uint32Array(triOf(og)) }); return components(t).map((tris) => { const ix = new Uint32Array(tris.length * 3); tris.forEach((k, i) => { ix[i * 3] = t.idx[k * 3]; ix[i * 3 + 1] = t.idx[k * 3 + 1]; ix[i * 3 + 2] = t.idx[k * 3 + 2]; }); return volumeOf({ pos: t.pos, idx: ix }); }); })();
      const pieces = shells0.length, solids = shells0.filter((x) => x > 0).length, again = (why) => Object.assign(new Error(why), { again: true });
      // The finished part must be the same KIND of solid as before: no point where the surface touches itself that was not there
      // already, and the same number of holes through it (same Euler number). The edge check alone cannot see either.
      const tidy0 = tidy({ pos: new Float32Array(og.pos), idx: new Uint32Array(triOf(og)) }), before = Object.assign(pinchStats(tidy0), { seam: edgeStats(tidy0).nonManifold }), sound = (g) => { if (!isClean(g)) return false; const s = pinchStats(g); return s.pinched <= before.pinched && s.euler === before.euler; };
      let fitted = null;
      const fits = () => {
        if (fitted !== null) return fitted; const t = tidy({ pos: new Float32Array(og.pos), idx: new Uint32Array(triOf(og)) }), shells = components(t).map((tris) => { const ix = new Uint32Array(tris.length * 3); tris.forEach((k, i) => { ix[i * 3] = t.idx[k * 3]; ix[i * 3 + 1] = t.idx[k * 3 + 1]; ix[i * 3 + 2] = t.idx[k * 3 + 2]; }); return { T: triTree(t.pos, ix), sign: volumeOf({ pos: t.pos, idx: ix }) < 0 ? -1 : 1 }; });
        // A point is in the material when it is inside more outer shells than hollows: shell by shell, because where two pieces of one
        // part run into each other a point inside both must still count — and a hollow (a shell facing inwards) is not material.
        const within = (p) => { let k = 0; for (const sh of shells) if (inside(sh.T, p)) k += sh.sign; return k > 0; }; let out = 0, all = 0; // (piece by piece: where two pieces of one part run into each other, a point inside both would count as outside)
        for (const e of sharp) { const c0 = e.end[0].c, c1 = e.end[1].c, b = unit(add(e.n1, e.n2, 1));
          for (const s of [0.1, 0.5, 0.9]) { const c = [c0[0] + (c1[0] - c0[0]) * s, c0[1] + (c1[1] - c0[1]) * s, c0[2] + (c1[2] - c0[2]) * s]; for (const u of [e.n1, e.n2, b]) { all++; if (!within(add(c, u, -0.98 * r))) out++; } } }
        return (fitted = out <= 0.002 * all); // (two in a thousand: a point that lands exactly on the surface can be counted either way)
      };
      const attempt = (jig, dense) => {
        for (const e of sharp) for (const en of e.end) { en.sEnd = en.wEnd = en.partner = undefined; }
        // ---- 3. where edges meet: two edges running on round a bend share one slanted end (a mitre joint, like a picture frame);
        //         at a corner the keep pieces share the surface of the ball resting there. Shared points make neighbours fit exactly.
        const ring = (e, c) => { // the cross-section of the keep piece around c: the arc between the two touching lines (flat cut: just its two ends), then two points a little beyond the middle, so the piece is thicker than the wedge it protects
          const pts = [], k = chamfer ? 1 : arcSteps(e), sp = Math.sin(e.phi), m = (chamfer ? 0.05 : 0.3) * r * jig;
          for (let i = 0; i <= k; i++) { const s = i / k, w1 = Math.sin((1 - s) * e.phi) / sp, w2 = Math.sin(s * e.phi) / sp; pts.push(add(c, [e.n1[0] * w1 + e.n2[0] * w2, e.n1[1] * w1 + e.n2[1] * w2, e.n1[2] * w1 + e.n2[2] * w2], r)); }
          pts.push(add(c, unit(cross(e.n1, e.d)), m), add(c, unit(cross(e.d, e.n2)), m)); return pts;
        };
        const out = r * 0.25 * jig, pad = Math.max(0.02 * r, 0.012) * jig;
        const kite = (e, base, flush) => { const c0 = add(base, e.off, 1); return [flush ? base : add(base, unit(add(e.n1, e.n2, 1)), out), add(c0, e.n1, r), add(c0, e.n2, r), c0]; }; // an edge's cross-section out to the two touching lines and in to the middle of the ball; its first point is a little outside the edge, or (flush) on it
        // points closer together than a fifth of a thousandth of a millimetre count as one: twin points make the wrapping (convex hull) unreliable
        const apart = (pts) => { // (a point is looked up in its own cell of a 0.0002 mm grid and in the cells around it, so two twins either side of a cell wall are still found)
          const cells = new Map(), o = [], G = 5e3, off = 8388608; // (cells are named by numbers — x and y packed into one, z inside it — far cheaper than naming them with text)
          for (const q of pts) {
            const x = Math.round(q[0] * G), y = Math.round(q[1] * G), z = Math.round(q[2] * G); let twin = false;
            for (let a = -1; a <= 1 && !twin; a++) for (let b = -1; b <= 1 && !twin; b++) { const col = cells.get((x + a + off) * 16777216 + (y + b + off)); if (!col) continue; for (let c = -1; c <= 1; c++) { const at = col.get(z + c); if (at && Math.abs(at[0] - q[0]) < 2e-4 && Math.abs(at[1] - q[1]) < 2e-4 && Math.abs(at[2] - q[2]) < 2e-4) { twin = true; break; } } }
            if (!twin) { const k = (x + off) * 16777216 + (y + off); let col = cells.get(k); if (!col) cells.set(k, col = new Map()); col.set(z, q); o.push(q); }
          }
          return o;
        };
        const endsAt = Array.from({ length: nv }, () => []);
        for (const e of sharp) for (const en of e.end) { en.ring = ring(e, en.c); if (!en.corner && !en.joint) endsAt[en.v].push(en); }
        const dirs = chamfer ? [] : ballDirs(Math.round((segs * segs) / 2)), gap = Math.sin(step / 2);
        const sparse = arcFine > 1 ? ballDirs(Math.round((segs * segs) / 4)) : [], shows = (u, ends) => { for (const en of ends) if (-dot(u, en.din) < gap) return false; return true; }; // is direction u on the part of the ball between these edges' ends?
        // Between a rim drawn finer than the corner's ball and the ball's sparse interior, the points of the ball are graded: the
        // spacing grows from the rim's own step to the interior's with the distance from the rim (every point on the sphere, and
        // each at least 0.8 of the local spacing from all the others), so that no long thin triangle fans from the rim.
        const lean = segs >= 24 && !dense ? sparse : dirs; // (the ball's own surface, away from the rims, needs fewer points on a bigger ball; a small ball is already coarse and keeps them all — and a part where that leaves the result unclean is done again with them all)
        const fineDirs = arcFine > 1 && !chamfer ? ballDirs(Math.round((arcFine * arcFine * segs * segs) / 2)) : [];
        const graded = (c, ends, feet) => {
          const rim = []; for (const en of ends) for (const q of en.ring) { const d = sub(q, c), l = Math.hypot(d[0], d[1], d[2]); if (Math.abs(l - r) < 1e-6 * r) rim.push([d[0] / l, d[1] / l, d[2] / l]); } for (const n of feet) rim.push(n);
          const near = (u) => { let m = -1; for (const q of rim) { const k = dot(u, q); if (k > m) m = k; } return Math.acos(clamp(m, -1, 1)); }, fine = step / (ends.length ? Math.max(1, ...ends.map((en) => en.e.fine || arcFine)) : arcFine);
          const placed = rim.slice(), keep = []; for (const u of lean) if (shows(u, ends) && near(u) >= 0.6 * step) { keep.push(u); placed.push(u); }
          const cand = []; for (const u of fineDirs) if (shows(u, ends)) { const d = near(u); if (d < step) cand.push([d, u]); } cand.sort((a, b) => a[0] - b[0]);
          for (const [d, u] of cand) { const lim = Math.cos(0.8 * clamp(d, fine, step)); let ok = true; for (const q of placed) if (dot(u, q) > lim) { ok = false; break; } if (ok) { keep.push(u); placed.push(u); } }
          return keep;
        };
        const ballAt = (c, ends, feet, use) => { // the points of the ball resting at c: the ends of the edges' arcs, where it touches the faces, and its surface between the edges
          const pts = []; for (const en of ends) for (const q of en.ring) pts.push(q); for (const n of feet) pts.push(add(c, n, r));
          for (const u of use || dirs.filter((d) => shows(d, ends))) pts.push(add(c, u, r));
          for (const en of ends) en.sEnd = pts.filter((q) => -dot(sub(q, c), en.din) >= -1e-9 * r); return pts;
        };
        for (const list of endsAt) {
          // A rim that bends gently at a point where its two edges have no face in common, or do not quite meet in one place (a
          // rim running over the facets of a ball, at a point where the hole's own facets change too): each edge would end square
          // at the point and leave a little unrounded spike between the two ends. Joined in a mitre through the point itself.
          if (list.length === 2 && list[0].kind === "flat" && list[1].kind === "flat" && !near(list[0].c, list[1].c)) { const [a, b] = list, nm = sub(a.din, b.din), nl = Math.hypot(nm[0], nm[1], nm[2]), straight = -dot(a.din, b.din);
            if (straight > cosSharp && straight < 1 - 1e-9 && nl > 1e-3) { const n = [nm[0] / nl, nm[1] / nl, nm[2] / nl], onto = (q, en) => add(q, en.din, -dot(sub(q, en.pv), n) / dot(en.din, n));
              // (Two edges of different sharpness are rounded to different depths; the joint steps from one to the other on this
              // plane, where a rolled ball would blend them over about a radius: up to the difference of the two depths too deep
              // on the sharper side — 0.09 × radius between the 58° and 72° ridges of the library's rounded box.)
              for (const en of list) { en.sEnd = en.ring.map((q) => onto(q, en)); en.wEnd = kite(en.e, en.pv).map((q) => onto(q, en)); } a.partner = b; b.partner = a; continue; } }
          const left = list.slice();
          while (left.length) {
            const first = left.shift(), grp = [first]; for (let i = left.length - 1; i >= 0; i--) if (near(left[i].c, first.c)) grp.push(left.splice(i, 1)[0]);
            const a = grp[0], b = grp[1], shares = grp.length === 2 && [a.e.n1, a.e.n2].some((x) => same(x, b.e.n1) || same(x, b.e.n2));
            const nm = shares ? sub(a.din, b.din) : null, nl = nm ? Math.hypot(nm[0], nm[1], nm[2]) : 0;
            if (shares && nl > 1e-3) { // a mitre joint: both pieces of both edges end on the plane half-way between the two edges
              const n = [nm[0] / nl, nm[1] / nl, nm[2] / nl], slide = (q, en) => -dot(sub(q, a.c), n) / dot(en.din, n), pts = [], wpts = [];
              for (const en of grp) {
                for (const q of en.ring) {
                  const s = slide(q, en);
                  // Round an inward bend (the rim of a hole, the inside of an L) the path's far side must not reach past the ball
                  // that rests in the bend — a pointed joint there would shield a nearby edge from its own rounding.
                  if (s < -1e-12 && en.kind === "reach") { const u = sub(q, en.c), w = add(u, n, -dot(u, n)), l = Math.hypot(w[0], w[1], w[2]); pts.push(l > 1e-12 ? add(a.c, w, Math.hypot(u[0], u[1], u[2]) / l) : a.c); } else pts.push(add(q, en.din, s));
                }
                for (const q of kite(en.e, en.pv)) wpts.push(add(q, en.din, slide(q, en)));
              }
              a.partner = b; b.partner = a; for (const en of grp) { en.sEnd = pts; en.wEnd = wpts; }
            } else if (grp.every((en) => en.kind === "corner")) ballAt(a.c, grp, []); // edges ending together where the corner could not be worked out exactly
          }
        }
        for (const cn of corners) { for (const X of cn.Xs) X.pts = ballAt(X.p, X.ends, X.feet, arcFine > 1 ? (cn.square ? sparse.filter((d) => shows(d, X.ends)) : !X.ends.length ? (lean === dirs ? graded(X.p, X.ends, X.feet) : lean.filter((d) => shows(d, X.ends))) : X.ends.some((en) => (en.e.fine || arcFine) > 1) ? graded(X.p, X.ends, X.feet) : undefined) : undefined); if (cn.square && arcFine > 1) for (const q of cn.rays) q.e.end[q.k].sEnd = q.e.end[q.k].ring.slice(); } // (the corner of a box: each edge's keep piece ends square on the plane of its arc, and the corner's own piece — whose rim is those arcs' points — closes it)
        // the inside corners of 2a: the wedge of each edge ends exactly on the plane that cuts its rounding off, and its keep piece
        // runs on a little way into the material behind that plane
        const Wx = [], toPlane = (q, en, n) => add(q, en.din, dot(n, sub(en.pv, q)) / dot(n, en.din));
        for (let v = 0; v < nv; v++) {
          const J = joint[v]; if (!J || J.rim) continue; const ends = atVert[v].map((e) => e.end[e.a === v ? 0 : 1]);
          if (J.G) { const en = ends[0]; en.wEnd = kite(en.e, en.pv).map((q) => toPlane(q, en, J.G)); en.sEnd = en.ring.map((q) => add(toPlane(q, en, J.G), en.din, -3 * pad)); continue; }
          // two edges: what both wedges share is one more wedge of its own (the two edges' wedges, run on past the point, crossed)
          const ext = Math.max(...ends.map((en) => Math.max(en.e.reach, r))) + out, cr = cross(ends[0].din, ends[1].din), L = (3 * ext) / Math.hypot(cr[0], cr[1], cr[2]) + ext;
          const [p1, p2] = ends.map((en) => keep(ENGINE.Manifold.hull(apart(kite(en.e, add(en.pv, en.din, L)).concat(kite(en.e, add(en.pv, en.din, -L))))))), X = keep(p1.intersect(p2)), xm = X.getMesh(), xn = xm.numProp || 3;
          Wx.push(X);
          for (const en of ends) { let far = 0, near0 = 0; for (let i = 0; i < xm.vertProperties.length; i += xn) { const along = dot(sub([xm.vertProperties[i], xm.vertProperties[i + 1], xm.vertProperties[i + 2]], en.pv), en.din); far = Math.max(far, -along); near0 = Math.max(near0, along); }
            // (that shared wedge reaches a little way back along each edge: the edge has to be at least that long, or the wedge would run on into whatever comes next)
            // … and its keep piece runs on past the point by `far`, alongside the other edge: that one has to be long enough too.
            const o = en.e.end[en.e.end[0] === en ? 1 : 0], mate = ends[ends[0] === en ? 1 : 0].e; if (near0 > en.e.len - Math.max(o.t, 0) + 1e-6 || far > mate.len + 1e-6) throw new Error("That " + word + " is too big for the small details of this part: one of its sharp edges is only " + (Math.round(Math.min(en.e.len, mate.len) * 100) / 100) + " mm long, and an edge needs to be about twice the " + word + " or longer. Try a smaller one.");
            en.wEnd = kite(en.e, en.pv).map((q) => toPlane(q, en, J.walls.get(en.e))); en.sEnd = en.ring.map((q) => add(q, en.din, -far - 3 * pad)); }
        }
        // ---- 4. the convex pieces — two for every edge, two for every corner — and the cut
        const Ws = [], Ss = [], Cs = [], mid = (pts) => { const c = [0, 0, 0]; for (const q of pts) { c[0] += q[0] / pts.length; c[1] += q[1] / pts.length; c[2] += q[2] / pts.length; } return c; };
        for (const e of sharp) for (const en of e.end) {
          // wedge: at an end it stops where the ball's path stops (at a corner worked out exactly: a touch before, inside the corner's
          // own wedge, which takes over there) — or, at a corner that was not, just past the corner of the part when that is open air
          en.wPts = en.wEnd || kite(e, add(en.pv, en.din, en.square ? -pad : en.corner ? en.t - pad : en.kind === "corner" ? (inward[en.v] ? 0 : -pad) : en.t));
          en.sPts = en.sEnd || en.ring.map((q) => add(q, en.din, -pad)); // a little longer than the corner piece, so their ends never lie on each other
          // At a corner the other edges' wedges reach in behind this edge's path, so an edge that ends in a corner gets the whole
          // round rod as its keep piece, from end to end — not just the slim part behind the arc that is enough for a rim. (The
          // hidden side of the rod only: its front is the arc, or the flat cut.)
          if (en.kind === "corner" && !en.partner) { const o = e.end[e.end[0] === en ? 1 : 0], e2 = unit(add(e.n2, e.n1, -e.cs)), back = Math.PI * 2 - e.phi, kb = Math.max(2, Math.ceil(back / Math.max(step, Math.PI / 6))), full = [], rod = chamfer ? 0.7 * r : r; // (flat cut: a thinner rod, so that on a wall only twice the cut thick it cannot reach the cut on the wall's other side)
            for (let i = 1; i < kb; i++) { const b = e.phi + (back * i) / kb, u = add(add([0, 0, 0], e.n1, rod * Math.cos(b)), e2, rod * Math.sin(b)); full.push(add(en.c, u, 1), add(o.c, u, 1)); }
            en.sPts = en.sPts.concat(full); }
        }
        // At a mitre joint each piece also reaches a little way INTO its neighbour (a point on the neighbour's centre line), so the
        // two overlap properly instead of only touching on the joint's plane — touching pieces can leave a hair-thin gap between them.
        const into = (pts, far) => { const from = mid(pts), to = mid(far), v = sub(to, from), l = Math.hypot(v[0], v[1], v[2]); return l > 1e-9 ? add(from, v, (Math.min(0.3 * r, 0.3 * l) * jig) / l) : from; };
        for (const e of sharp) {
          const wp = [], spt = [];
          for (let k = 0; k < 2; k++) {
            const en = e.end[k]; for (const q of en.wPts) wp.push(q); for (const q of en.sPts) spt.push(q);
            if (en.partner) { const pe = en.partner, far = pe.e.end[pe.e.end[0] === pe ? 1 : 0]; wp.push(into(pe.wPts, far.wPts)); spt.push(into([pe.c], [far.c])); } // (the keep piece reaches in along the neighbour's centre line itself: anywhere else could shield a little of the neighbour's rounding)
          }
          Ws.push(keep(ENGINE.Manifold.hull(apart(wp)))); Ss.push(keep(ENGINE.Manifold.hull(apart(spt))));
          // A shallow crease's rounding fades out to nothing over half a radius at each end (ending square would leave a step): a
          // little cone of its own there, from the end of the full rounding to the point of the part.
          if (e.soft) for (const en of e.end) { Ws.push(keep(ENGINE.Manifold.hull(apart(en.wPts.concat([add(en.pv, unit(add(e.n1, e.n2, 1)), out)]))))); Ss.push(keep(ENGINE.Manifold.hull(apart(en.sPts.concat([en.pv]))))); }
        }
        // A corner's own two pieces. Wedge: the tip of the part, exactly as far along every edge as the place where that edge's
        // path begins — the part of the corner that is nearer to the ball's resting places than to any edge's path, so it holds
        // no flat face that has to stay. Keep: the ball in its resting places (rolled along the ridges between them when there
        // are several) — and, along a gentle edge (which is not being rounded), the edge itself for a little way, so the cut
        // ends exactly where that edge takes over.
        for (const cn of corners) {
          if (cn.hidden) for (const h of cn.hidden) { const pts = apart(ring(h.pe, h.c0).concat(ring(h.pe, h.c1))); if (pts.length >= 4) Cs.push(keep(ENGINE.Manifold.hull(pts))); }
          if (cn.square) { if (arcFine > 1) { const sp0 = []; for (const X of cn.Xs) { for (const q of X.pts) sp0.push(q); sp0.push(X.p); } Cs.push(keep(ENGINE.Manifold.hull(apart(sp0)))); } continue; }
          const xm = mid(cn.Xs.map((X) => X.p)), up = unit(sub(cn.pv, xm)), wp = [add(cn.pv, up, out)], spt = [];
          for (const X of cn.Xs) { for (const q of X.pts) spt.push(q); spt.push(X.p); }
          for (const q of cn.rays) {
            let a0 = q.clip;
            if (!q.e.is) { // a gentle edge is kept from where it comes out from under the rounding of the sharp edges beside it (it starts off inside their reach) — if it does at all
              a0 = Math.max(a0, 0); for (const s2 of cn.rays) if (s2.e.is && [s2.e.n1, s2.e.n2].some((x) => same(x, q.e.n1) || same(x, q.e.n2))) { const cr = cross(q.din, s2.din), sn = Math.hypot(cr[0], cr[1], cr[2]); a0 = Math.max(a0, sn > 1e-6 ? s2.e.reach / sn : Infinity); }
              if (!(a0 + q.more < 0.9 * q.e.len)) continue;
              for (const a of [a0, a0 + q.more]) for (const p of kite(q.e, add(cn.pv, q.din, a), true)) spt.push(p);
            }
            q.a0 = a0; for (const p of kite(q.e, add(cn.pv, q.din, a0))) wp.push(p);
          }
          Ws.push(keep(ENGINE.Manifold.hull(apart(wp)))); Cs.push(keep(ENGINE.Manifold.hull(apart(spt))));
          // The wedge is wrapped as one convex piece, and the true tip is not always convex: where it is not, the wrapping also
          // takes in a little of the flat face beside the tip, which has to stay. So each face of the corner gets a shield: the
          // slab under it, as thick as the radius, over the part of that face the ball rests under (from the resting places
          // along the edges' paths to just past the wedge).
          for (const F of cn.N) {
            const on = cn.Xs.filter((X) => X.feet.includes(F)), sp = []; if (!on.length) continue; for (const X of on) sp.push(X.p, add(X.p, F, r));
            for (const q of cn.rays) { const nF = same(q.e.n1, F) ? q.e.n1 : same(q.e.n2, F) ? q.e.n2 : null; if (!nF || q.a0 === undefined) continue; const b0 = add(cn.pv, q.e.off, 1); let far = q.a0; for (const X of on) far = Math.max(far, dot(sub(X.p, b0), q.din)); const c0 = add(b0, q.din, far + q.more); sp.push(c0, add(c0, nF, r)); }
            const pts = apart(sp); if (pts.length >= 4) Cs.push(keep(ENGINE.Manifold.hull(pts)));
          }
        }
        for (const X of Wx) Ws.push(X);
        const W = keep(ENGINE.Manifold.union(Ws)), Se = Ss.length ? keep(ENGINE.Manifold.union(Ss)) : null;
        // The ball has to fit: along each edge's path, the far side of the ball (opposite each face it touches, and opposite the
        // edge) has to be inside the part. (How much of the keep pieces sticks out of the part does not tell: on the rim of a
        // hole through a ball they stand a little proud of the curve and nothing is wrong.) (Checked against Manifold's shrink-then-grow: the rounded bead is within 0.001 mm of it.)
        // (always looked at since 16 Dec 2026: a plate with a countersunk hole whose lip is 1 mm thick, and a pipe with a 3 mm wall,
        // were rounded with a 1 mm and a 2 mm radius although the ball is twice that across — the kept pieces hardly stuck out there)
        if (!fits()) throw new Error("That " + word + " is too big for the thin parts of this shape: a ball that size does not fit inside its thinnest wall. Try a smaller one.");
        const S = Cs.length ? keep(ENGINE.Manifold.union(Se ? [Se, ...Cs] : Cs)) : Se, K = keep(W.subtract(S)), R = keep(A.subtract(K));
        if (!fine(R) || R.isEmpty()) throw again("empty");
        if (R.numTri() > ROUND_MAX_OUT) throw new Error("Rounding these edges would make the part too detailed (over " + ROUND_MAX_OUT + " triangles). Use a smaller part of the model or a simpler one.");
        const m = R.getMesh(), mp = m.numProp || 3, n = m.vertProperties.length / mp, pos = new Float32Array(n * 3); for (let i = 0; i < n; i++) { pos[i * 3] = m.vertProperties[i * mp]; pos[i * 3 + 1] = m.vertProperties[i * mp + 1]; pos[i * 3 + 2] = m.vertProperties[i * mp + 2]; }
        for (let i = 0; i < pos.length; i++) if (!Number.isFinite(pos[i])) throw again("empty");
        // tidy up: points a hair apart (under three thousandths of a millimetre) become one, needles and folds go — and if that joining
        // itself ever spoils the surface, the result is used as it came
        // (if joining at three thousandths spoils the surface, a finer joining is tried before giving up on it; then the slivers go)
        const raw = tidy({ pos, idx: new Uint32Array(m.triVerts) }); let res = null;
        for (const tol of [3e-3, 1e-3, 3e-4]) { const j = unspeck(unfold(unneedle(tidy(weldPoints(raw, tol))))); if (sound(j)) { res = j; break; } }
        if (!res) res = unspeck(unfold(unneedle(raw)));
        const slim = unsliver(res), v0 = Math.abs(volumeOf(og)); if (slim !== res && sound(slim) && Math.abs(volumeOf(slim) - volumeOf(res)) <= 1e-4 * v0 + 1e-6 && components(slim).length === components(res).length) res = slim;
        const v1 = volumeOf(res);
        if (!sound(res) || !(v1 > 0) || v1 > v0 * (1 + 1e-6) + 1e-6) throw again("unclean");
        // A slanted round rim is the one joint here that is not worked out exactly, so its result is also weighed: what was taken
        // away has to be about what the edges' own roundings come to (the tests' good cases: 0.92 to 1.11 times; 0.85 to 1.15 is let through).
        if (slantRim) { let est = 0; for (const e of sharp) est += Math.max(0, e.len - e.end[0].t - e.end[1].t) * (chamfer ? 0.5 * r * r * Math.sin(e.phi) : r * r * (Math.tan(e.phi / 2) - e.phi / 2)); if (!(v0 - v1 > 0.85 * est && v0 - v1 < 1.15 * est)) throw again("unclean"); }
        if (components(res).length > pieces) throw again("pieces");
        res.nested = !!og.nested; res.edges = sharp.length; res.corners = corners.length; res.segments = segs; res.work = Math.round(work); return res;
      };
      let why = "";
      for (const [jig, dense] of (arcFine > 1 ? [[1, false], [1, true], [0.8, true], [1.25, true]] : [[1, true], [0.8, true], [1.25, true]])) { try { return attempt(jig, dense); } catch (err) { if (!err.again) throw err; why = why || err.message; } }
      if (slantRim) throw new Error("The edges of this part could not be rounded cleanly: one of its sharp rims runs across the facets of a rounded inside surface at a slant (a round hole or hollow that is not square to the face it opens in), and the pieces of the " + (chamfer ? "cut" : "rounding") + " did not join up there.");
      if (why === "pieces") throw new Error("That " + word + " is too big: it would cut this part into separate pieces. Try a smaller one.");
      if (before.pinched || before.seam) throw new Error("This part touches itself " + (before.seam ? "along an edge" : before.pinched === 1 ? "at a point" : "at " + before.pinched + " points") + " — two bits of it meet only " + (before.seam ? "along a line there, like two blocks edge to edge" : "in a single point there, like two blocks corner to corner") + " — and its edges cannot be rounded cleanly there. Move the pieces apart or push them properly into each other and join them (Tools → Combine) first.");
      if (solids > 1) throw new Error("This part is made of " + solids + " separate pieces, and its edges could not be rounded cleanly — pieces that run into each other cannot be. Join them first (Tools → Combine), or split the part into its pieces (Tools → Split) and round them one at a time.");
      throw new Error("The edges of this part could not be rounded cleanly with a " + r + " mm " + word + ": the result would not be one closed solid. A slightly different " + word + " (a little bigger or a little smaller) often works.");
    } finally { for (const m of made) { try { m.delete(); } catch (e) { /* already freed */ } } }
  }

  // ------------------------------------------------------------------ shape library
  /**
   * One closed solid from a flat grid of cells pushed out along z (from z0 to z1). xs / ys are the grid lines, lit(i, j) says whether
   * cell i (along x), j (along y) is filled. Neighbouring cells share their corner points and no wall is made between two filled
   * cells, so the result is a single clean surface (every edge shared by exactly two triangles) as long as no two filled cells
   * touch only at a corner.
   */
  function gridSolid(xs, ys, lit, z0, z1) {
    const nx = xs.length - 1, ny = ys.length - 1, pos = [], idx = [], ids = new Map();
    const on = (i, j) => i >= 0 && j >= 0 && i < nx && j < ny && !!lit(i, j);
    const v = (i, j, k) => { const key = (i * (ny + 1) + j) * 2 + k; let id = ids.get(key); if (id === undefined) { id = pos.length / 3; ids.set(key, id); pos.push(xs[i], ys[j], k ? z1 : z0); } return id; };
    const quad = (a, b, c, d) => { idx.push(a, b, c, a, c, d); };
    for (let i = 0; i < nx; i++) for (let j = 0; j < ny; j++) {
      if (!on(i, j)) continue;
      quad(v(i, j, 1), v(i + 1, j, 1), v(i + 1, j + 1, 1), v(i, j + 1, 1)); // front (+z)
      quad(v(i, j, 0), v(i, j + 1, 0), v(i + 1, j + 1, 0), v(i + 1, j, 0)); // back (−z)
      if (!on(i + 1, j)) quad(v(i + 1, j, 0), v(i + 1, j + 1, 0), v(i + 1, j + 1, 1), v(i + 1, j, 1)); // +x wall
      if (!on(i - 1, j)) quad(v(i, j, 0), v(i, j, 1), v(i, j + 1, 1), v(i, j + 1, 0)); // −x wall
      if (!on(i, j + 1)) quad(v(i, j + 1, 0), v(i, j + 1, 1), v(i + 1, j + 1, 1), v(i + 1, j + 1, 0)); // +y wall
      if (!on(i, j - 1)) quad(v(i, j, 0), v(i + 1, j, 0), v(i + 1, j, 1), v(i, j, 1)); // −y wall
    }
    return { pos: new Float32Array(pos), idx: new Uint32Array(idx) };
  }
  /** A solid whose outline is a function of the angle: r(θ) outside, optional rIn(θ) hole, height h, centred, y up. */
  function polarSolid(rOut, rIn, h, N) {
    const pos = [], idx = [], hh = h / 2, hole = typeof rIn === "function";
    const ring = (f, y) => { const s = pos.length / 3; for (let i = 0; i < N; i++) { const a = (i / N) * Math.PI * 2, r = f(a); pos.push(r * Math.cos(a), y, r * Math.sin(a)); } return s; };
    const ot = ring(rOut, hh), ob = ring(rOut, -hh);
    for (let i = 0; i < N; i++) { const j = (i + 1) % N; idx.push(ob + i, ob + j, ot + j, ob + i, ot + j, ot + i); }
    if (hole) {
      const it = ring(rIn, hh), ib = ring(rIn, -hh);
      for (let i = 0; i < N; i++) { const j = (i + 1) % N; idx.push(ib + i, it + i, it + j, ib + i, it + j, ib + j); idx.push(ot + i, ot + j, it + j, ot + i, it + j, it + i); idx.push(ob + i, ib + i, ib + j, ob + i, ib + j, ob + j); }
    } else {
      const ct = pos.length / 3; pos.push(0, hh, 0); const cb = ct + 1; pos.push(0, -hh, 0);
      for (let i = 0; i < N; i++) { const j = (i + 1) % N; idx.push(ct, ot + i, ot + j); idx.push(cb, ob + j, ob + i); } // same way round as the walls (they used to disagree: walls in, caps out)
    }
    return oriented({ pos: new Float32Array(pos), idx: new Uint32Array(idx) }); // every face outwards
  }
  function gearGeom(teeth, R, h, bore) {
    teeth = Math.round(clamp(teeth, 6, 80)); const root = R * (1 - clamp(2.25 * (R * 2 / teeth) / (R * 2), 0.08, 0.3)), N = teeth * 8;
    const rOut = (a) => { const f = ((a / (Math.PI * 2)) * teeth) % 1; return f < 0.18 ? root : f < 0.32 ? root + (R - root) * ((f - 0.18) / 0.14) : f < 0.6 ? R : f < 0.74 ? R - (R - root) * ((f - 0.6) / 0.14) : root; };
    return polarSolid(rOut, bore > 0 ? () => bore : null, h, N);
  }
  function hexGeom(across, h, bore) { const R = across / Math.sqrt(3); const f = (a) => { const t = ((a % (Math.PI / 3)) + Math.PI / 3) % (Math.PI / 3); return (across / 2) / Math.cos(t - Math.PI / 6); }; return polarSolid(f, bore > 0 ? () => bore : null, h, 96); }
  function roundedBoxGeom(sx, sy, sz, r, n = 6) {
    r = clamp(r, 0, Math.min(sx, sy, sz) / 2 - 1e-3); const hx = sx / 2 - r, hy = sy / 2 - r, hz = sz / 2 - r;
    const faces = [[0, 1, 2, 1], [0, 1, 2, -1], [1, 2, 0, 1], [1, 2, 0, -1], [2, 0, 1, 1], [2, 0, 1, -1]]; const pos = [], idx = [];
    for (const [u, v, w, sg] of faces) {
      const base = pos.length / 3;
      for (let i = 0; i <= n; i++) for (let j = 0; j <= n; j++) {
        const p = [0, 0, 0]; p[u] = (i / n) * 2 - 1; p[v] = (j / n) * 2 - 1; p[w] = sg;
        const ext = [sx / 2, sy / 2, sz / 2], q = [p[0] * ext[0], p[1] * ext[1], p[2] * ext[2]];
        const c = [clamp(q[0], -hx, hx), clamp(q[1], -hy, hy), clamp(q[2], -hz, hz)], d = unit(sub(q, c));
        pos.push(c[0] + d[0] * r, c[1] + d[1] * r, c[2] + d[2] * r);
      }
      for (let i = 0; i < n; i++) for (let j = 0; j < n; j++) { const a = base + i * (n + 1) + j, b = a + n + 1; const flip = ((u + 1) % 3 === v) === (sg > 0); if (flip) idx.push(a, b, a + 1, a + 1, b, b + 1); else idx.push(a, a + 1, b, a + 1, b + 1, b); }
    }
    const part = C.weld({ pos: new Float32Array(pos), idx: new Uint32Array(idx) }, 1e-4); return { pos: part.pos, idx: part.idx };
  }
  function torusGeom(R, r, seg = 40, tube = 20) {
    const pos = [], idx = [];
    for (let i = 0; i < seg; i++) for (let j = 0; j < tube; j++) { const u = (i / seg) * Math.PI * 2, v = (j / tube) * Math.PI * 2; pos.push((R + r * Math.cos(v)) * Math.cos(u), r * Math.sin(v), (R + r * Math.cos(v)) * Math.sin(u)); }
    for (let i = 0; i < seg; i++) for (let j = 0; j < tube; j++) { const a = i * tube + j, b = ((i + 1) % seg) * tube + j, c = ((i + 1) % seg) * tube + (j + 1) % tube, d = i * tube + (j + 1) % tube; idx.push(a, b, c, a, c, d); }
    return { pos: new Float32Array(pos), idx: new Uint32Array(idx) };
  }
  function pyramidGeom(w, h, d) {
    const hx = w / 2, hz = d / 2, p = [-hx, 0, -hz, hx, 0, -hz, hx, 0, hz, -hx, 0, hz, 0, h, 0];
    return { pos: new Float32Array(p), idx: new Uint32Array([0, 1, 2, 0, 2, 3, 0, 4, 1, 1, 4, 2, 2, 4, 3, 3, 4, 0]) };
  }
  const FONT = { // 5 × 7 pixels, "#" lit
    A: ".###.|#...#|#...#|#####|#...#|#...#|#...#", B: "####.|#...#|#...#|####.|#...#|#...#|####.", C: ".####|#....|#....|#....|#....|#....|.####", D: "####.|#...#|#...#|#...#|#...#|#...#|####.",
    E: "#####|#....|#....|####.|#....|#....|#####", F: "#####|#....|#....|####.|#....|#....|#....", G: ".####|#....|#....|#..##|#...#|#...#|.###.", H: "#...#|#...#|#...#|#####|#...#|#...#|#...#",
    I: "#####|..#..|..#..|..#..|..#..|..#..|#####", J: "..###|...#.|...#.|...#.|...#.|#..#.|.##..", K: "#...#|#..#.|#.#..|##...|#.#..|#..#.|#...#", L: "#....|#....|#....|#....|#....|#....|#####",
    M: "#...#|##.##|#.#.#|#.#.#|#...#|#...#|#...#", N: "#...#|##..#|#.#.#|#..##|#...#|#...#|#...#", O: ".###.|#...#|#...#|#...#|#...#|#...#|.###.", P: "####.|#...#|#...#|####.|#....|#....|#....",
    Q: ".###.|#...#|#...#|#...#|#.#.#|#..#.|.##.#", R: "####.|#...#|#...#|####.|#.#..|#..#.|#...#", S: ".####|#....|#....|.###.|....#|....#|####.", T: "#####|..#..|..#..|..#..|..#..|..#..|..#..",
    U: "#...#|#...#|#...#|#...#|#...#|#...#|.###.", V: "#...#|#...#|#...#|#...#|#...#|.#.#.|..#..", W: "#...#|#...#|#...#|#.#.#|#.#.#|##.##|#...#", X: "#...#|#...#|.#.#.|..#..|.#.#.|#...#|#...#",
    Y: "#...#|#...#|.#.#.|..#..|..#..|..#..|..#..", Z: "#####|....#|...#.|..#..|.#...|#....|#####",
    0: ".###.|#...#|#..##|#.#.#|##..#|#...#|.###.", 1: "..#..|.##..|..#..|..#..|..#..|..#..|.###.", 2: ".###.|#...#|....#|...#.|..#..|.#...|#####", 3: "####.|....#|....#|.###.|....#|....#|####.",
    4: "...#.|..##.|.#.#.|#..#.|#####|...#.|...#.", 5: "#####|#....|####.|....#|....#|#...#|.###.", 6: ".###.|#....|#....|####.|#...#|#...#|.###.", 7: "#####|....#|...#.|..#..|.#...|.#...|.#...",
    8: ".###.|#...#|#...#|.###.|#...#|#...#|.###.", 9: ".###.|#...#|#...#|.####|....#|....#|.###.", "-": ".....|.....|.....|#####|.....|.....|.....", ".": ".....|.....|.....|.....|.....|.##..|.##..",
    "!": "..#..|..#..|..#..|..#..|..#..|.....|..#..", "?": ".###.|#...#|....#|...#.|..#..|.....|..#..", ":": ".....|.##..|.##..|.....|.##..|.##..|.....", "+": ".....|..#..|..#..|#####|..#..|..#..|.....",
    "/": "....#|....#|...#.|..#..|.#...|#....|#....", "&": ".##..|#..#.|#.#..|.#...|#.#.#|#..#.|.##.#", " ": ".....|.....|.....|.....|.....|.....|.....",
  };
  /**
   * Block letters as solids: `height` mm tall letters, `depth` mm thick, lying in the x–y plane (front face towards +z).
   * Each letter is ONE clean solid (see gridSolid). Where two pixels of a letter touch only at a corner (the diagonals of K, X, the
   * rounded corners of O…) a small bridge is added at that corner, so the letter prints in one piece and has no edge shared by
   * four faces. The letters used to be loose overlapping boxes, which the print check rightly rejected.
   */
  function textGeom(text, height, depth) {
    const s = height / 7, solids = [], E = 0.25; let ox = 0; const str = String(text || "").toUpperCase().slice(0, 40);
    for (const ch of str) {
      const g = (FONT[ch] || FONT["?"]).split("|"), px = (c, j) => c >= 0 && c < 5 && j >= 0 && j < 7 && g[6 - j][c] === "#"; // j counts rows from the bottom
      const cutX = new Set([0, 1, 2, 3, 4, 5]), cutY = new Set([0, 1, 2, 3, 4, 5, 6, 7]), bridges = [];
      for (let cx = 1; cx < 5; cx++) for (let cy = 1; cy < 7; cy++) {
        const ll = px(cx - 1, cy - 1), lr = px(cx, cy - 1), ul = px(cx - 1, cy), ur = px(cx, cy);
        if ((ll && ur && !lr && !ul) || (lr && ul && !ll && !ur)) { bridges.push([cx, cy]); cutX.add(cx - E).add(cx + E); cutY.add(cy - E).add(cy + E); }
      }
      const xs = [...cutX].sort((a, b) => a - b), ys = [...cutY].sort((a, b) => a - b);
      const lit = (i, j) => { const mx = (xs[i] + xs[i + 1]) / 2, my = (ys[j] + ys[j + 1]) / 2; if (px(Math.floor(mx), Math.floor(my))) return true; for (const [cx, cy] of bridges) if (Math.abs(mx - cx) < E && Math.abs(my - cy) < E) return true; return false; };
      let any = false; for (let c = 0; c < 5 && !any; c++) for (let j = 0; j < 7; j++) if (px(c, j)) { any = true; break; }
      if (any) solids.push(gridSolid(xs.map((x) => ox + x * s), ys.map((y) => y * s), lit, -depth / 2, depth / 2));
      ox += 6 * s;
    }
    if (!solids.length) throw new Error("Type some text to make letters from.");
    const m = merge(solids), w = Math.max(0, ox - s);
    return xform(m, (x, y, z) => [x - w / 2, y - height / 2, z]);
  }
  // The shapes as they were built before shape version 2 (loose, overlapping boxes). Only an edit list saved before the change
  // gets them — see add_model — so its later steps still meet the pieces they were made for.
  function textGeomV1(text, height, depth) {
    const s = height / 7, boxes = []; let ox = 0; const str = String(text || "").toUpperCase().slice(0, 40);
    for (const ch of str) {
      const g = (FONT[ch] || FONT["?"]).split("|");
      for (let row = 0; row < 7; row++) { let c = 0; while (c < 5) { if (g[row][c] === "#") { let e = c; while (e < 5 && g[row][e] === "#") e++; const w = (e - c) * s; boxes.push(shift(C.boxGeom(w, s, depth), ox + c * s + w / 2, (6 - row) * s + s / 2, 0)); c = e; } else c++; } }
      ox += 6 * s;
    }
    if (!boxes.length) throw new Error("Type some text to make letters from.");
    const m = merge(boxes), w = Math.max(0, ox - s);
    return xform(m, (x, y, z) => [x - w / 2, y - height / 2, z]);
  }
  /** The two shapes a bolt is made of: the hex head and, under it, the round shaft whose top lies on the head's underside. */
  const boltParts = (o) => { const hd = num(o.thickness, 5), L = num(o.length, 25); return [shift(hexGeom(num(o.width, 13), hd, 0), 0, hd / 2, 0), shift(C.cylinderGeom(num(o.radius, 3), num(o.radius, 3), L, 32), 0, -L / 2, 0)]; };
  /**
   * A bolt as ONE solid: head and shaft joined. It used to be the two shapes simply put together, touching on a hidden disc; that
   * passes as closed on its own, but any cut through the joint then came out with doubled edges. The join is always made by the
   * built-in cutter (never by the loaded engine), so a bolt is the same triangles on every device.
   */
  function boltGeom(o) { const [head, shaft] = boltParts(o), one = csgOnce(oriented(head), oriented(shaft), "union"); return isClean(one) ? one : merge([head, shaft]); }
  const boltGeomV1 = (o) => merge(boltParts(o)); // as built before 10 Dec 2026, for edit lists saved without the version mark
  function stairsGeomV1(n, w, d, h) { const g = []; for (let i = 0; i < n; i++) g.push(shift(C.boxGeom(w, (i + 1) * h, d), 0, ((i + 1) * h) / 2, i * d)); return merge(g); }
  /** A staircase as ONE clean solid: step i is (i + 1) × h tall, each step d deep, w wide. (It used to be loose overlapping boxes.) */
  function stairsGeom(n, w, d, h) {
    const us = Array.from({ length: n + 1 }, (_, i) => i * d), vs = Array.from({ length: n + 1 }, (_, j) => j * h);
    const g = gridSolid(us, vs, (i, j) => j <= i, -w / 2, w / 2); // built with the steps along x, then turned so they run along z
    return oriented(xform(g, (x, y, z) => [z, y, x]));
  }
  /**
   * A threaded rod (the shaft of a screw) as ONE closed solid, standing on y = 0 and `length` tall, centred on the y axis.
   * The thread is a right-hand single-start helix with a flat-topped profile: per turn, a quarter of the pitch at the full
   * radius (crest), a quarter sloping down, a quarter at the bottom of the groove (root, radius − depth), a quarter sloping up.
   * How it is meshed: the radius depends only on u = (y / pitch − turn angle) mod 1, so along every helix line it is constant.
   * Each of the N columns (one per angle) carries points exactly where the profile has a corner (every quarter pitch, shifted
   * up by pitch / N from one column to the next) plus one point on each end plane (y = 0 and y = length). Neighbouring columns
   * are stitched together in height order, and each end is closed with a fan from a point on the axis. Every edge therefore
   * belongs to exactly two triangles: the surface is watertight by construction, and the ends are exactly flat.
   * Over the last half pitch at each end the ridge fades down to the groove bottom (a chamfer), so no thin wedge is left where
   * the flat end would cut a ridge.
   */
  function threadGeom(R, P, L, depth) {
    if (!(R > 0)) throw new Error("The thread radius must be more than 0 mm.");
    if (!(P >= 0.2)) throw new Error("The thread pitch (distance from one ridge to the next) must be at least 0.2 mm.");
    if (!(L > 0)) throw new Error("The thread length must be more than 0 mm.");
    if (!(depth > 0)) throw new Error("The thread depth must be more than 0 mm.");
    if (!(depth < R)) throw new Error("The thread depth must be smaller than the radius, or the rod would have no middle left.");
    const N = 4 * Math.round(clamp((2 * Math.PI * R) / 0.6, 24, 96) / 4), K = 4, step = P / K, eps = step * 0.15;
    if (2 * N * (L / step + 2) + 2 * N > 60000) throw new Error("That thread is too fine for its length (it would need over 60,000 triangles). Use a bigger pitch or a shorter length.");
    const prof = (u) => (u < 0.25 ? 0 : u < 0.5 ? (u - 0.25) * 4 : u < 0.75 ? 1 : (1 - u) * 4); // 0 = crest, 1 = root
    const F = Math.min(P / 2, L / 4); // at each end the ridge fades down to the groove bottom over this length (a chamfer, as on a real screw): a ridge cut off by the flat end would leave a knife-thin wedge
    const pos = [], idx = [], cols = [];
    for (let i = 0; i < N; i++) {
      const th = (2 * Math.PI * i) / N, c = Math.cos(th), s = Math.sin(th), off = (P * i) / N, ys = [0];
      for (let k = Math.ceil((eps - off) / step), y = off + k * step; y < L - eps; k++, y = off + k * step) ys.push(y);
      for (let j = 1; j <= 4; j++) ys.push((F * j) / 4, L - (F * j) / 4); // extra points where the ridge fades out
      ys.sort((p, q) => p - q); const keep = [0]; for (const y of ys) if (y - keep[keep.length - 1] > eps && L - y > eps) keep.push(y); keep.push(L);
      cols.push(keep.map((y) => { let u = y / P - i / N; u -= Math.floor(u); const fade = 1 - clamp(Math.min(y, L - y) / F, 0, 1), r = R - depth * Math.max(prof(u), fade), id = pos.length / 3; pos.push(r * c, y, -r * s); return { y, id }; })); // z = −sin: turning one way round the y axis while rising = right-hand thread
    }
    for (let i = 0; i < N; i++) { // stitch column i to column i + 1, always taking the lower next point first
      const A = cols[i], B = cols[(i + 1) % N]; let a = 0, b = 0;
      while (a < A.length - 1 || b < B.length - 1) {
        if (b === B.length - 1 || (a < A.length - 1 && A[a + 1].y <= B[b + 1].y)) { idx.push(A[a].id, A[a + 1].id, B[b].id); a++; }
        else { idx.push(B[b].id, A[a].id, B[b + 1].id); b++; }
      }
    }
    const cb = pos.length / 3; pos.push(0, 0, 0); const ct = cb + 1; pos.push(0, L, 0);
    for (let i = 0; i < N; i++) { const A = cols[i], B = cols[(i + 1) % N]; idx.push(cb, A[0].id, B[0].id); idx.push(ct, B[B.length - 1].id, A[A.length - 1].id); }
    return oriented({ pos: new Float32Array(pos), idx: new Uint32Array(idx) });
  }
  const KINDS = {
    rounded_box: { doc: "box with rounded edges: width,height,depth, radius (corner, default 3)", make: (o) => roundedBoxGeom(num(o.width, 40), num(o.height, 20), num(o.depth, 30), num(o.radius, 3)) },
    gear: { doc: "spur gear: teeth (default 16), radius (outer, default 20), thickness (default 6), bore (centre hole radius, default 3)", make: (o) => gearGeom(num(o.teeth, 16), num(o.radius, 20), num(o.thickness, 6), num(o.bore, 3)) },
    nut: { doc: "hex nut: width (across flats, default 13), thickness (default 6), bore (hole radius, default 3.5)", make: (o) => hexGeom(num(o.width, 13), num(o.thickness, 6), num(o.bore, 3.5)) },
    bolt: { doc: "hex bolt: width (head across flats, default 13), thickness (head, default 5), radius (shaft, default 3), length (shaft, default 25)", make: (o) => boltGeom(o) },
    tube: { doc: "pipe/ring: radius (outer, default 15), bore (inner radius, default 12), height (default 30)", make: (o) => { const R = num(o.radius, 15), r = Math.min(num(o.bore, R * 0.8), R - 0.2); return polarSolid(() => R, () => r, num(o.height, 30), 64); } },
    torus: { doc: "donut: radius (to the middle of the tube, default 20), tube (tube radius, default 5)", make: (o) => torusGeom(num(o.radius, 20), num(o.tube, 5)) },
    pyramid: { doc: "square pyramid: width, depth, height", make: (o) => pyramidGeom(num(o.width, 30), num(o.height, 30), num(o.depth, num(o.width, 30))) },
    star: { doc: "star prism: points (default 5), radius (outer, default 20), inner (default 9), thickness (default 6)", make: (o) => { const n = Math.round(clamp(num(o.points, 5), 3, 24)), R = num(o.radius, 20), r = num(o.inner, R * 0.45); return polarSolid((a) => { const t = ((a / (Math.PI * 2)) * n * 2) % 2; const k = t < 1 ? t : 2 - t; return r + (R - r) * (1 - k); }, null, num(o.thickness, 6), n * 24); } },
    stairs: { doc: "staircase: steps (default 5), width, depth (per step, default 10), height (per step, default 6)", make: (o) => stairsGeom(Math.round(clamp(num(o.steps, 5), 2, 40)), num(o.width, 30), num(o.depth, 10), num(o.height, 6)) },
    text: { doc: "3D letters: text (A–Z, 0–9, - . ! ? : + / &), height (letter height, default 12), depth (thickness, default 3)", make: (o) => textGeom(o.text || "SYOK", num(o.height, 12), num(o.depth, 3)), z: true },
    thread: { doc: "threaded rod / screw shaft: radius (outer, default 4), pitch (distance from one ridge to the next, default 2; under about 1.5 the ridges are thinner than most printers can make), length (default 20), depth (how deep the groove is, default 0.4 × pitch, must be smaller than radius)", make: (o) => { const P = num(o.pitch, 2); return threadGeom(num(o.radius, 4), P, num(o.length, 20), num(o.depth, 0.4 * P)); } },
  };
  /** Bring every solid shape to "sits on y = 0, centred in x and z" so x/y/z in the op places its bottom centre. */
  function groundedGeom(g) { const b = boxOfPos(g.pos); return shift(g, -b.center[0], -b.min[1], -b.center[2]); }

  // ------------------------------------------------------------------ operations
  const reg = (name, spec, fn, targeted) => C.registerOp(name, spec, fn, targeted);
  const copyKeep = (dst, src) => { dst.name = src.name; dst.color = [...src.color]; [dst.metal, dst.rough] = C.finishOf(src); dst.opacity = src.opacity; if (src.anim) dst.anim = src.anim; if (src.emissive && !(src.maps && src.maps.emissive)) dst.emissive = src.emissive; return dst; }; // (a new surface keeps the plain finish; pictures only through C.copyPictures)
  const partFrom = (src, g) => { const p = C.newPart(src.name, g.pos, g.idx, src.color); return copyKeep(p, src); };
  const SHAPES_CUT = ["cylinder", "box", "sphere"];
  function toolGeom(op, target) {
    const b = C.modelBox({ parts: target.parts }); const shape = op.shape || "cylinder", axis = op.axis || "y";
    const through = Math.max(...b.size) * 2 + 20;
    let g;
    if (shape === "box") g = C.boxGeom(num(op.width, 10), num(op.height, 10), num(op.depth, 10));
    else if (shape === "sphere") g = C.sphereGeom(num(op.radius, 5), 20);
    else g = alongAxis(C.cylinderGeom(num(op.radius, 3), num(op.radius, 3), num(op.length, through), 40), axis);
    return shift(g, num(op.x, b.center[0]), num(op.y, b.center[1]), num(op.z, b.center[2]));
  }
  reg("hole", { doc: "Cut a hole or notch into the target part: shape cylinder|box|sphere. cylinder: radius, axis (direction it drills: x|y|z, default y), length (default: right through). box: width,height,depth. sphere: radius. Centre of the cut at x/y/z mm (default: the middle of the part).", args: { shape: "string", radius: "number", width: "number", height: "number", depth: "number", axis: "axis", length: "number", x: "number", y: "number", z: "number" } }, (m, op, t) => {
    const tool = toolGeom(op, t);
    for (const p of t.parts) { const out = csg(p, tool, "subtract"); if (!out.idx.length) throw new Error("That cut would remove all of " + p.name + "."); m.parts[m.parts.indexOf(p)] = partFrom(p, out); }
    return m;
  }, true);
  reg("boolean", { doc: "Combine two parts exactly. The target part is changed using the part named in `with`: mode subtract (target minus with), union (join them into one), intersect (only the overlap). keep_tool:true keeps the `with` part afterwards.", args: { mode: "string!", with: "string!", keep_tool: "boolean" } }, (m, op, t) => {
    const base = t.parts[0], toolP = m.parts.find((p) => p.name.toLowerCase() === String(op.with).toLowerCase()) || m.parts.find((p) => p.name.toLowerCase().includes(String(op.with).toLowerCase())) || m.parts.find((p) => C.sameName(p.name) === C.sameName(op.with)); // last: "base plate" also finds "base_plate" (a GLB file cannot keep the space)
    if (!toolP) throw new Error(`No part called "${op.with}" to combine with.`);
    if (toolP === base) throw new Error("Pick two different parts.");
    const mode = ["subtract", "union", "intersect"].includes(op.mode) ? op.mode : "subtract";
    const out = csg(base, toolP, mode); if (!out.idx.length) throw new Error("The result would be empty.");
    m.parts[m.parts.indexOf(base)] = partFrom(base, out);
    if (!op.keep_tool) m.parts.splice(m.parts.indexOf(toolP), 1);
    return m;
  }, true);
  reg("hollow", { doc: "Make the target part hollow (like a shell) with walls `wall` mm thick, for saving material when 3D printing. drain: radius of a small hole in the bottom to let resin/powder out (optional). Works best on simple, solid shapes.", args: { wall: "number!", drain: "number" } }, (m, op, t) => {
    for (const p of t.parts) {
      const b = boxOfPos(p.pos), w = op.wall; if (!(w > 0)) throw new Error("hollow.wall must be greater than 0");
      const k = b.size.map((s) => (s - 2 * w) / s); if (k.some((v) => !(v > 0.05))) throw new Error("The walls are too thick for this part — use a thinner wall.");
      let inner = xform({ pos: p.pos, idx: triOf(p) }, (x, y, z) => [b.center[0] + (x - b.center[0]) * k[0], b.center[1] + (y - b.center[1]) * k[1], b.center[2] + (z - b.center[2]) * k[2]]);
      let out = csg({ pos: p.pos, idx: triOf(p) }, inner, "subtract");
      if (op.drain > 0) out = csg(out, shift(C.cylinderGeom(op.drain, op.drain, w * 4 + 2, 24), b.center[0], b.min[1], b.center[2]), "subtract");
      m.parts[m.parts.indexOf(p)] = partFrom(p, out);
    }
    return m;
  }, true);
  reg("round_edges", { doc: "Round off the sharp outside edges and corners of the target part with radius `radius` mm, like sanding every edge to the same curve (a fillet). mode chamfer cuts each edge off flat instead (`radius` is then how far from the edge the cut starts). Flat faces, holes and inside corners stay as they are. A part whose outermost points lie on flat faces (a box, a plate, a cylinder) keeps its size exactly; a part that ends in points or sharp ridges (a pyramid, a cone, a star, gear teeth, a hexagon nut across its corners) comes out a little smaller there, because the points are rounded off. It is refused, with the reason, when the radius does not fit: it must be under half the thinnest wall, and every sharp edge must be about twice the radius or longer (small teeth and letters need a small radius); also for parts with very many sharp edges, and for parts whose faces are twisted or dented. min_angle: only edges sharper than this many degrees are rounded (default 33).", args: { radius: "number!", mode: "string", min_angle: "number" } }, (m, op, t) => {
    const mode = op.mode === "chamfer" ? "chamfer" : "round";
    for (const p of t.parts) m.parts[m.parts.indexOf(p)] = partFrom(p, roundOnce({ pos: p.pos, idx: triOf(p) }, op.radius, { mode, min_angle: op.min_angle }));
    return m;
  }, true);
  // Every step is tried out once before it is made (that is how a step that cannot work is refused without touching the model),
  // so the same rounding is asked for twice in a row. The last few answers are kept and handed out as fresh copies, so the wait
  // is not doubled. An answer is only handed out again for exactly the same question: the same engine and settings and the
  // very same points and triangles, compared number by number (a short fingerprint alone can be the same for two different
  // parts — a part and its mirror image, say — and must never decide this).
  const ROUND_KEPT = [], sameNumbers = (a, b) => { if (a.length !== b.length) return false; for (let i = 0; i < a.length; i++) if (a[i] !== b[i] && !(a[i] !== a[i] && b[i] !== b[i])) return false; return true; };
  let roundNested = false; // set by the last rounding that read a piece sitting wholly inside another as a hollow; read (and cleared) by takeRoundNotice
  const ROUND_NESTED_NOTE = "Note: one piece sits wholly inside another, so it was treated as a hollow space inside it. If it should be solid, join the pieces first (Tools → Combine).";
  /** The sentence to add to the success note after a rounding was made (empty when nothing needs saying); clears itself. Call once before the edit to clear, once after to read. */
  function takeRoundNotice() { const n = roundNested; roundNested = false; return n ? ROUND_NESTED_NOTE : ""; }
  function roundOnce(g, radius, o) {
    const ask = [engineName(), radius, o.mode, o.min_angle === undefined ? "" : o.min_angle].join("|"), hit = ROUND_KEPT.find((k) => k.ask === ask && sameNumbers(k.pos, g.pos) && sameNumbers(k.idx, g.idx));
    if (hit) { if (hit.nested) roundNested = true; return { pos: new Float32Array(hit.out.pos), idx: new Uint32Array(hit.out.idx) }; }
    const out = roundEdges(g, radius, o); if (out.nested) roundNested = true; ROUND_KEPT.unshift({ ask, nested: !!out.nested, pos: new Float32Array(g.pos), idx: new Uint32Array(g.idx), out: { pos: new Float32Array(out.pos), idx: new Uint32Array(out.idx) } }); ROUND_KEPT.length = Math.min(ROUND_KEPT.length, 3);
    return { pos: out.pos, idx: out.idx };
  }
  reg("add_model", { doc: "Add a ready-made shape as a new part: kind " + Object.keys(KINDS).join("|") + ". Sizes in mm: " + Object.entries(KINDS).map(([k, v]) => `${k} = ${v.doc}`).join("; ") + ". Its bottom-centre sits at x/y/z (default: on the floor beside the model).", args: { kind: "string!", name: "string", x: "number", y: "number", z: "number", width: "number", height: "number", depth: "number", radius: "number", teeth: "number", thickness: "number", bore: "number", length: "number", tube: "number", points: "number", inner: "number", steps: "number", pitch: "number", text: "string", color: "string" } }, (m, op) => {
    const k = KINDS[op.kind]; if (!k) throw new Error("add_model.kind must be one of: " + Object.keys(KINDS).join(", "));
    // An edit list saved before shape version 2 carries no `v` mark: its text and stairs are built the old way (see textGeomV1).
    const old = !(op.v >= 2), made = old && op.kind === "text" ? textGeomV1(op.text || "SYOK", num(op.height, 12), num(op.depth, 3)) : old && op.kind === "bolt" ? boltGeomV1(op) : old && op.kind === "stairs" ? stairsGeomV1(Math.round(clamp(num(op.steps, 5), 2, 40)), num(op.width, 30), num(op.depth, 10), num(op.height, 6)) : k.make(op);
    const box = C.modelBox(m); const g0 = oriented(groundedGeom(made)), gb = boxOfPos(g0.pos);
    const x = op.x !== undefined ? op.x : box ? box.max[0] + gb.size[0] / 2 + 10 : 0, y = op.y !== undefined ? op.y : box ? box.min[1] : 0, z = op.z !== undefined ? op.z : box ? box.center[2] : 0;
    const col = C.colorOf(op.color) || [0.75, 0.75, 0.78], p = C.newPart(op.name || op.kind.replace("_", " "), shift(g0, x, y, z).pos, g0.idx, col);
    let nm = p.name, n = 1; while (m.parts.some((q) => q.name === nm)) nm = p.name + " " + ++n; p.name = nm; m.parts.push(p); return m;
  }, false);
  const PRESETS = {
    metal: { metal: 1, rough: 0.35 }, chrome: { metal: 1, rough: 0.05, color: "#e8eaf0" }, gold: { metal: 1, rough: 0.25, color: "#d4af37" }, silver: { metal: 1, rough: 0.2, color: "#c0c0c8" },
    copper: { metal: 1, rough: 0.3, color: "#b87333" }, glass: { metal: 0, rough: 0.05, opacity: 0.35, color: "#bfe6ff" }, plastic: { metal: 0, rough: 0.45 }, rubber: { metal: 0, rough: 0.95, color: "#222222" },
    wood: { metal: 0, rough: 0.8, color: "#a0703c" }, matte: { metal: 0, rough: 1 }, ceramic: { metal: 0, rough: 0.15, color: "#f4f1ea" },
  };
  reg("preset", { doc: "Give the target a ready-made material: " + Object.keys(PRESETS).join(", ") + ".", args: { name: "string!" } }, (m, op, t) => {
    const pr = PRESETS[String(op.name).toLowerCase()]; if (!pr) throw new Error("preset.name must be one of: " + Object.keys(PRESETS).join(", "));
    for (const p of t.parts) { C.dropLayer(p, "mr"); p.metal = pr.metal; p.rough = pr.rough; p.opacity = pr.opacity !== undefined ? pr.opacity : 1; if (pr.color) p.color = C.colorOf(pr.color); }
    return m;
  }, true);
  /** Connected pieces of a part (triangles that share corner points). */
  function components(part) {
    const idx = triOf(part), pos = part.pos, ids = new Map(), vid = (i) => { const k = Math.round(pos[i * 3] * 1e3) + "," + Math.round(pos[i * 3 + 1] * 1e3) + "," + Math.round(pos[i * 3 + 2] * 1e3); let v = ids.get(k); if (v === undefined) { v = ids.size; ids.set(k, v); } return v; };
    const nT = idx.length / 3, tv = new Int32Array(idx.length); for (let i = 0; i < idx.length; i++) tv[i] = vid(idx[i]);
    const par = new Int32Array(ids.size).map((_, i) => i), find = (a) => { while (par[a] !== a) { par[a] = par[par[a]]; a = par[a]; } return a; };
    for (let t = 0; t < nT; t++) { const a = find(tv[t * 3]), b = find(tv[t * 3 + 1]), c = find(tv[t * 3 + 2]); par[b] = a; par[find(c)] = a; }
    const groups = new Map(); for (let t = 0; t < nT; t++) { const r = find(tv[t * 3]); (groups.get(r) || groups.set(r, []).get(r)).push(t); }
    return [...groups.values()].sort((a, b) => b.length - a.length);
  }
  /**
   * The same loose pieces in an order that depends only on their shape: biggest first (by the diagonal of the box around it),
   * then left to right, bottom to top, back to front. The order above (most triangles first) depends on how the cutter happened
   * to lay its triangles, so a saved "piece 3" could become another piece when the cutter changes; this one cannot.
   */
  function componentsByShape(part) {
    const idx = triOf(part), r2 = (v) => Math.round(v * 100);
    return components(part).map((tris) => { const mn = [Infinity, Infinity, Infinity], mx = [-Infinity, -Infinity, -Infinity]; for (const t of tris) for (let c = 0; c < 3; c++) { const v = idx[t * 3 + c] * 3; for (let q = 0; q < 3; q++) { const x = part.pos[v + q]; if (x < mn[q]) mn[q] = x; if (x > mx[q]) mx[q] = x; } } return { tris, key: [-r2(Math.hypot(mx[0] - mn[0], mx[1] - mn[1], mx[2] - mn[2])), r2((mn[0] + mx[0]) / 2), r2((mn[1] + mx[1]) / 2), r2((mn[2] + mx[2]) / 2), -tris.length] }; })
      .sort((a, b) => { for (let i = 0; i < a.key.length; i++) if (a.key[i] !== b.key[i]) return a.key[i] - b.key[i]; return 0; }).map((c) => c.tris);
  }
  function subPart(p, tris, name) {
    const idx = triOf(p), map = new Map(), pos = [], nidx = new Uint32Array(tris.length * 3);
    tris.forEach((t, ti) => { for (let c = 0; c < 3; c++) { const v = idx[t * 3 + c]; let j = map.get(v); if (j === undefined) { j = map.size; map.set(v, j); pos.push(p.pos[v * 3], p.pos[v * 3 + 1], p.pos[v * 3 + 2]); } nidx[ti * 3 + c] = j; } });
    const q = C.newPart(name, new Float32Array(pos), nidx, p.color); copyKeep(q, p); q.name = name;
    if (C.hasPictures(p)) { const uv = new Float32Array(map.size * 2); for (const [v, j] of map) { uv[j * 2] = p.uv[v * 2]; uv[j * 2 + 1] = p.uv[v * 2 + 1]; } C.copyPictures(q, p, uv); } // the surface is the same, so its pictures still fit
    return q;
  }
  reg("split_pieces", { doc: "Split the target part into its separate loose pieces (like a single-mesh file made of several objects), each becoming its own part so it can be selected, coloured and moved.", args: { min_triangles: "number" } }, (m, op, t) => {
    const minT = Math.max(1, Math.round(num(op.min_triangles, 4))); let total = 0;
    for (const p of t.parts) {
      const comps = (op.v >= 2 ? componentsByShape(p) : components(p)).filter((c) => c.length >= minT); if (comps.length < 2) continue; // v: lists saved before 10 Dec 2026 keep the order they were saved with
      if (comps.length > 60) throw new Error("That part falls into " + comps.length + " loose pieces — too many to split. Raise min_triangles.");
      const at = m.parts.indexOf(p); m.parts.splice(at, 1, ...comps.map((c, i) => subPart(p, c, `${p.name} piece ${i + 1}`))); total += comps.length;
    }
    if (!total) throw new Error("That part is one single piece — nothing to split. Use split_plane to cut it in two.");
    return m;
  }, true);
  reg("split_plane", { doc: "Cut the target part into two parts at a flat plane across `axis`, `at` mm from the part's minimum end (or at_fraction 0..1). Triangles go to the side their centre is on.", args: { axis: "axis!", at: "number", at_fraction: "number" } }, (m, op, t) => {
    const a = AX[op.axis]; let n = 0;
    for (const p of t.parts) {
      const b = boxOfPos(p.pos), cut = op.at !== undefined ? b.min[a] + op.at : b.min[a] + b.size[a] * clamp(num(op.at_fraction, 0.5), 0, 1);
      const idx = triOf(p), lo = [], hi = [];
      for (let k = 0; k < idx.length; k += 3) { const c = (p.pos[idx[k] * 3 + a] + p.pos[idx[k + 1] * 3 + a] + p.pos[idx[k + 2] * 3 + a]) / 3; (c < cut ? lo : hi).push(k / 3); }
      if (!lo.length || !hi.length) continue;
      const at = m.parts.indexOf(p); m.parts.splice(at, 1, subPart(p, lo, p.name + " A"), subPart(p, hi, p.name + " B")); n++;
    }
    if (!n) throw new Error("The cut plane does not pass through the part.");
    return m;
  }, true);
  // repeated copies: in a row, or round a circle
  /** Turn point v by `rad` around axis a (0 x, 1 y, 2 z) through point c — the same direction as the core's "rotate". */
  function turnAbout(v, a, rad, c) {
    const co = Math.cos(rad), si = Math.sin(rad), x = v[0] - c[0], y = v[1] - c[1], z = v[2] - c[2];
    const r = a === 0 ? [x, y * co - z * si, y * si + z * co] : a === 1 ? [x * co + z * si, y, -x * si + z * co] : [x * co - y * si, x * si + y * co, z];
    return [r[0] + c[0], r[1] + c[1], r[2] + c[2]];
  }
  const PATTERN_MODES = ["line", "circle"], JOIN_BUILTIN_MAX = 8000; // triangles: the most copies the built-in cutter is asked to join one after another (about 10 s on a slow machine)
  /**
   * Joins a list of solids (the original and its copies, all facing outwards) into one.
   * First it works out which of them really meet: two shapes whose boxes overlap may still be clearly apart (neighbours in a
   * ring of gears overlap only at the corners of their boxes), so for such a pair a few directions are tried — the line between
   * their middles, the three axes and the diagonals — and if along one of them every point of one shape lies before every point
   * of the other (with a margin), they cannot touch. That never calls two touching shapes apart; at worst it calls two apart
   * shapes "meeting", which only costs time. Shapes are then grouped: each group holds shapes that meet one another.
   *  - a group of one shape is used as it is; separate groups are simply put together (exactly what a join gives, at once);
   *  - with the cutting engine: each group is joined in ONE batch join (one join after another into a growing result took
   *    seconds per copy);
   *  - with the built-in cutter only: one after another, but only for a group of up to JOIN_BUILTIN_MAX triangles. Past that it
   *    is refused straight away in plain words, instead of freezing the screen for half a minute and then failing.
   */
  const SEP_DIRS = [[1, 0, 0], [0, 1, 0], [0, 0, 1], [1, 1, 0], [1, -1, 0], [1, 0, 1], [1, 0, -1], [0, 1, 1], [0, 1, -1], [1, 1, 1], [1, 1, -1], [1, -1, 1], [-1, 1, 1]].map(unit);
  function separated(a, b, ba, bb) {
    const span = (g, u) => { let lo = Infinity, hi = -Infinity; for (let i = 0; i < g.pos.length; i += 3) { const v = g.pos[i] * u[0] + g.pos[i + 1] * u[1] + g.pos[i + 2] * u[2]; if (v < lo) lo = v; if (v > hi) hi = v; } return [lo, hi]; };
    const c = sub(bb.center, ba.center), dirs = Math.hypot(c[0], c[1], c[2]) > 1e-9 ? [unit(c), ...SEP_DIRS] : SEP_DIRS;
    for (const u of dirs) { const [al, ah] = span(a, u), [bl, bh] = span(b, u); if (ah + 1e-4 < bl || bh + 1e-4 < al) return true; }
    return false;
  }
  function joinAll(list) {
    const n = list.length, boxes = list.map((g) => boxOfPos(g.pos)), boxMeet = (a, b) => [0, 1, 2].every((k) => a.min[k] <= b.max[k] + EPS && b.min[k] <= a.max[k] + EPS);
    const up = list.map((_, i) => i), find = (i) => { while (up[i] !== i) i = up[i] = up[up[i]]; return i; };
    for (let i = 0; i < n; i++) for (let j = i + 1; j < n; j++) if (find(i) !== find(j) && boxMeet(boxes[i], boxes[j]) && !separated(list[i], list[j], boxes[i], boxes[j])) up[find(j)] = find(i);
    const groups = new Map(); list.forEach((g, i) => { const r = find(i); (groups.get(r) || groups.set(r, []).get(r)).push(g); });
    const out = [];
    for (const grp of groups.values()) {
      if (grp.length === 1) { out.push(grp[0]); continue; }
      const total = grp.reduce((s, g) => s + triCount(g), 0);
      if (ENGINE && total <= EXACT_MAX) {
        const r = exactUnionAll(grp); if (r && r.idx.length && isClean(r)) { out.push(r); continue; }
        if (grp.some((g) => !isClean(g))) throw new Error("The copies cannot be joined because the part is not a closed solid (its surface has gaps). Use Print check to find the gaps, or leave “join” off.");
      }
      if (total > JOIN_BUILTIN_MAX) throw new Error(`Joining these overlapping copies is too much work ${ENGINE ? "for the built-in cutter" : "without the cutting engine"} (${total.toLocaleString("en-US")} triangles; the limit is ${JOIN_BUILTIN_MAX.toLocaleString("en-US")}). Use fewer copies, space them so they do not touch, or leave “join” off.`);
      let acc = grp[0]; for (let i = 1; i < grp.length; i++) acc = csg(acc, grp[i], "union"); out.push(acc);
    }
    return out.length === 1 ? out[0] : merge(out);
  }
  reg("pattern", { doc: "Make repeated copies of the target part (one part). count = how many there are in the end, the original included (2 to 100). mode line (default): in a row along axis x|y|z (default x), `spacing` mm from one to the next (default: the part's own length along that axis + 5 mm; negative goes the other way). mode circle: spread evenly around axis x|y|z (default y) that passes through the point x/y/z mm (default: the middle of the whole model), over `angle` degrees in total (default 360 = a full ring). The copies are new parts named \"<name> 2\", \"<name> 3\"… with the same colour and material. join:true joins the original and every copy into ONE part instead.", args: { mode: "string", count: "number!", spacing: "number", axis: "axis", angle: "number", x: "number", y: "number", z: "number", join: "boolean" } }, (m, op, t) => {
    if (t.parts.length !== 1) throw new Error("Repeat works on one part at a time. Pick the part you want to copy first.");
    const p = t.parts[0], n = Math.round(op.count), mode = op.mode || "line", ax = op.axis || (mode === "circle" ? "y" : "x"), a = AX[ax], b = boxOfPos(p.pos), src = { pos: p.pos, idx: triOf(p) };
    if (triCount(p) * n > 500000) throw new Error("That would make too many triangles (over 500,000). Use fewer copies or a simpler part.");
    let place;
    if (mode === "circle") {
      const mb = C.modelBox(m), c = [num(op.x, mb.center[0]), num(op.y, mb.center[1]), num(op.z, mb.center[2])], total = num(op.angle, 360), stepDeg = total >= 360 - 1e-9 ? total / n : total / (n - 1);
      const off = b.center.map((v, k) => (k === a ? 0 : v - c[k])); if (Math.hypot(off[0], off[1], off[2]) < 1e-3) throw new Error("The part sits right on the centre of the circle, so every copy would land in the same place. Give a centre (x, y, z) away from the part, or move the part first.");
      place = (k) => { const rad = (k * stepDeg * Math.PI) / 180; return xform(src, (x, y, z) => turnAbout([x, y, z], a, rad, c)); };
    } else {
      const d = num(op.spacing, b.size[a] + 5), mv = [0, 0, 0];
      place = (k) => { mv[a] = k * d; return shift(src, mv[0], mv[1], mv[2]); };
    }
    const taken = new Set(m.parts.map((q) => q.name)), copies = []; let next = 2;
    for (let k = 1; k < n; k++) {
      const g = place(k); while (taken.has(p.name + " " + next)) next++; const nm = p.name + " " + next; taken.add(nm);
      const q = copyKeep(C.newPart(nm, g.pos, new Uint32Array(g.idx), p.color), p); q.name = nm; C.copyPictures(q, p); copies.push(q);
    }
    const at = m.parts.indexOf(p);
    if (op.join) m.parts[at] = partFrom(p, joinAll([src, ...copies.map((q) => ({ pos: q.pos, idx: q.idx }))].map(oriented)));
    else m.parts.splice(at + 1, 0, ...copies);
    return m;
  }, true);
  // sculpting: strokes are recorded as a list of dabs [x, y, z, radiusMm, strength] so they replay exactly everywhere
  function sculptPart(p, mode, dabs) {
    const idx = triOf(p), pos = p.pos, key = (i) => Math.round(pos[i * 3] * 1e3) + "," + Math.round(pos[i * 3 + 1] * 1e3) + "," + Math.round(pos[i * 3 + 2] * 1e3);
    const gmap = new Map(), gid = new Int32Array(pos.length / 3); const reps = [];
    for (let i = 0; i < gid.length; i++) { const k = key(i); let g = gmap.get(k); if (g === undefined) { g = reps.length; gmap.set(k, g); reps.push([]); } gid[i] = g; reps[g].push(i); }
    const G = reps.length, gp = new Float64Array(G * 3); for (let g = 0; g < G; g++) { const i = reps[g][0]; gp[g * 3] = pos[i * 3]; gp[g * 3 + 1] = pos[i * 3 + 1]; gp[g * 3 + 2] = pos[i * 3 + 2]; }
    const nbr = Array.from({ length: G }, () => new Set());
    for (let k = 0; k < idx.length; k += 3) { const a = gid[idx[k]], b = gid[idx[k + 1]], c = gid[idx[k + 2]]; nbr[a].add(b).add(c); nbr[b].add(a).add(c); nbr[c].add(a).add(b); }
    const normals = () => { const n = new Float64Array(G * 3); for (let k = 0; k < idx.length; k += 3) { const a = gid[idx[k]], b = gid[idx[k + 1]], c = gid[idx[k + 2]]; const e1 = [gp[b * 3] - gp[a * 3], gp[b * 3 + 1] - gp[a * 3 + 1], gp[b * 3 + 2] - gp[a * 3 + 2]], e2 = [gp[c * 3] - gp[a * 3], gp[c * 3 + 1] - gp[a * 3 + 1], gp[c * 3 + 2] - gp[a * 3 + 2]], f = cross(e1, e2); for (const g of [a, b, c]) { n[g * 3] += f[0]; n[g * 3 + 1] += f[1]; n[g * 3 + 2] += f[2]; } } for (let g = 0; g < G; g++) { const l = Math.hypot(n[g * 3], n[g * 3 + 1], n[g * 3 + 2]) || 1; n[g * 3] /= l; n[g * 3 + 1] /= l; n[g * 3 + 2] /= l; } return n; };
    let nrm = normals(), since = 0;
    for (const d of dabs) {
      const [cx, cy, cz, R, S] = d; if (!(R > 0)) continue;
      const hit = []; for (let g = 0; g < G; g++) { const dx = gp[g * 3] - cx, dy = gp[g * 3 + 1] - cy, dz = gp[g * 3 + 2] - cz, dd = dx * dx + dy * dy + dz * dz; if (dd <= R * R) { const t = 1 - Math.sqrt(dd) / R; hit.push([g, t * t * (3 - 2 * t)]); } }
      if (!hit.length) continue;
      if (mode === "smooth") { const np = hit.map(([g, w]) => { let sx = 0, sy = 0, sz = 0, c = 0; for (const q of nbr[g]) { sx += gp[q * 3]; sy += gp[q * 3 + 1]; sz += gp[q * 3 + 2]; c++; } if (!c) return null; const k = clamp(S, 0, 1) * w; return [gp[g * 3] + (sx / c - gp[g * 3]) * k, gp[g * 3 + 1] + (sy / c - gp[g * 3 + 1]) * k, gp[g * 3 + 2] + (sz / c - gp[g * 3 + 2]) * k]; }); hit.forEach(([g], i) => { if (np[i]) { gp[g * 3] = np[i][0]; gp[g * 3 + 1] = np[i][1]; gp[g * 3 + 2] = np[i][2]; } }); }
      else if (mode === "flatten") { let ax = 0, ay = 0, az = 0, px = 0, py = 0, pz = 0; for (const [g, w] of hit) { ax += nrm[g * 3] * w; ay += nrm[g * 3 + 1] * w; az += nrm[g * 3 + 2] * w; px += gp[g * 3] * w; py += gp[g * 3 + 1] * w; pz += gp[g * 3 + 2] * w; } const sw = hit.reduce((s, h) => s + h[1], 0) || 1, nn = unit([ax, ay, az]), c = [px / sw, py / sw, pz / sw]; for (const [g, w] of hit) { const dist = dot(sub([gp[g * 3], gp[g * 3 + 1], gp[g * 3 + 2]], c), nn), k = clamp(S, 0, 1) * w; gp[g * 3] -= nn[0] * dist * k; gp[g * 3 + 1] -= nn[1] * dist * k; gp[g * 3 + 2] -= nn[2] * dist * k; } }
      else { const sgn = mode === "pull" ? -1 : 1; for (const [g, w] of hit) { gp[g * 3] += nrm[g * 3] * S * w * sgn; gp[g * 3 + 1] += nrm[g * 3 + 1] * S * w * sgn; gp[g * 3 + 2] += nrm[g * 3 + 2] * S * w * sgn; } }
      if (++since >= 12) { nrm = normals(); since = 0; }
    }
    for (let g = 0; g < G; g++) for (const i of reps[g]) { pos[i * 3] = gp[g * 3]; pos[i * 3 + 1] = gp[g * 3 + 1]; pos[i * 3 + 2] = gp[g * 3 + 2]; }
  }
  reg("sculpt", { doc: "Brush strokes on the target part. mode push (raise, +strength mm), pull (dent), smooth (strength 0..1), flatten (0..1), inflate. dabs = list of [x, y, z, radius_mm, strength] points on the surface.", args: { mode: "string" } }, (m, op, t) => {
    const mode = ["push", "pull", "smooth", "flatten", "inflate"].includes(op.mode) ? op.mode : "push";
    for (const p of t.parts) { p.pos = new Float32Array(p.pos); sculptPart(p, mode === "inflate" ? "push" : mode, op.dabs); C.dropPictures(p); }
    return m;
  }, true);
  C.EXTRA_CHECK = C.EXTRA_CHECK || {};
  C.EXTRA_CHECK.sculpt = (op) => (!Array.isArray(op.dabs) || !op.dabs.length ? "sculpt needs a list of dabs" : op.dabs.length > 600 ? "too many brush points in one stroke (max 600)" : op.dabs.some((d) => !Array.isArray(d) || d.length < 5 || d.some((v) => typeof v !== "number" || !Number.isFinite(v))) ? "each dab is [x, y, z, radius, strength]" : null);
  C.EXTRA_CHECK.hole = (op) => (op.shape && !SHAPES_CUT.includes(op.shape) ? "hole.shape must be cylinder, box or sphere" : null);
  C.EXTRA_CHECK.add_model = (op) => (op.kind && !KINDS[op.kind] ? "add_model.kind must be one of: " + Object.keys(KINDS).join(", ") : null);
  C.EXTRA_CHECK.preset = (op) => (op.name && !PRESETS[String(op.name).toLowerCase()] ? "preset.name must be one of: " + Object.keys(PRESETS).join(", ") : null);
  C.EXTRA_CHECK.round_edges = (op) => (!(op.radius > 0) ? "round_edges.radius must be greater than 0" : op.mode !== undefined && op.mode !== "round" && op.mode !== "chamfer" ? "round_edges.mode must be round or chamfer" : op.min_angle !== undefined && !(op.min_angle >= 5 && op.min_angle <= 170) ? "round_edges.min_angle must be between 5 and 170 degrees" : null);
  C.EXTRA_CHECK.pattern = (op) => (op.mode !== undefined && !PATTERN_MODES.includes(op.mode) ? "The layout must be a row (line) or a circle (circle)." : !(Number.isInteger(op.count) && op.count >= 2 && op.count <= 100) ? "How many must be a whole number from 2 to 100 (the part you picked counts as one)." : op.spacing === 0 ? "The distance between copies must not be 0, or every copy would sit on top of the original." : op.angle !== undefined && !(op.angle > 0 && op.angle <= 360) ? "The total angle must be more than 0 and at most 360 degrees." : null);
  C.EXTRA_CHECK.hollow = (op) => (op.wall !== undefined && !(op.wall > 0) ? "hollow.wall must be greater than 0" : null);
  // animation: stored on the part, so it replays from the edit list like everything else
  reg("animate", { doc: "Animate the target part: prop move|rotate|scale along axis x|y|z (scale: axis omitted = all axes) from `from` to `to` (move: mm, rotate: degrees, scale: factor) taking `duration` seconds after `start` seconds. loop:true repeats, pingpong:true goes back and forth. trigger auto (plays by itself) or click (plays when the part is tapped).", args: { prop: "string!", axis: "axis", to: "number!", from: "number", start: "number", duration: "number", loop: "boolean", pingpong: "boolean", ease: "string", trigger: "string" } }, (m, op, t) => {
    const prop = ["move", "rotate", "scale"].includes(op.prop) ? op.prop : null; if (!prop) throw new Error("animate.prop must be move, rotate or scale");
    const it = { prop, axis: op.axis || (prop === "scale" ? "all" : "y"), from: num(op.from, prop === "scale" ? 1 : 0), to: op.to, start: Math.max(0, num(op.start, 0)), duration: Math.max(0.05, num(op.duration, 2)), loop: !!op.loop, pingpong: !!op.pingpong, ease: op.ease === "linear" ? "linear" : "ease", trigger: op.trigger === "click" ? "click" : "auto" };
    for (const p of t.parts) p.anim = [...(p.anim || []), it].slice(-12);
    return m;
  }, true);
  reg("clear_animation", { doc: "Remove all animation from the target part.", args: {} }, (m, op, t) => { for (const p of t.parts) delete p.anim; return m; }, true);

  // ------------------------------------------------------------------ animation sampling (used by the viewer and the embed page)
  const ease = (e, k) => (e === "linear" ? k : k * k * (3 - 2 * k));
  /** Offsets of one part at time `t` seconds → { move:[x,y,z] mm, rot:[x,y,z] degrees, scale:[x,y,z] }. `clicked` = seconds since the part was tapped (or null). */
  function animSample(part, t, clicked) {
    const out = { move: [0, 0, 0], rot: [0, 0, 0], scale: [1, 1, 1] };
    for (const a of part.anim || []) {
      let tt = a.trigger === "click" ? (clicked == null ? null : clicked) : t; if (tt === null) { tt = 0; if (a.trigger === "click") { /* idle: rest pose */ } }
      let k = (tt - a.start) / a.duration;
      if (a.trigger === "click" && clicked == null) k = 0;
      if (a.loop) { if (k >= 0) { if (a.pingpong) { const c = k % 2; k = c <= 1 ? c : 2 - c; } else k = k % 1; } } else if (a.pingpong) { k = clamp(k, 0, 2); k = k <= 1 ? k : 2 - k; } else k = clamp(k, 0, 1);
      const v = a.from + (a.to - a.from) * ease(a.ease, clamp(k, 0, 1));
      if (a.prop === "move") out.move[AX[a.axis]] += v; else if (a.prop === "rotate") out.rot[AX[a.axis]] += v;
      else if (a.axis === "all") { out.scale = out.scale.map((s) => s * v); } else out.scale[AX[a.axis]] *= v;
    }
    return out;
  }

  // ------------------------------------------------------------------ print check
  // A tree of boxes over a part's triangles (each box holds the boxes below it, the last ones hold up to 4 triangles), so a ray
  // or a "how close are these two parts" question looks at a few dozen triangles instead of all of them.
  function triTree(pos, idx) {
    const n = idx.length / 3, tb = new Float64Array(n * 6), cen = new Float64Array(n * 3), order = new Uint32Array(n);
    for (let t = 0; t < n; t++) {
      order[t] = t; for (let a = 0; a < 3; a++) { const x = pos[idx[t * 3] * 3 + a], y = pos[idx[t * 3 + 1] * 3 + a], z = pos[idx[t * 3 + 2] * 3 + a]; tb[t * 6 + a] = Math.min(x, y, z); tb[t * 6 + 3 + a] = Math.max(x, y, z); cen[t * 3 + a] = (x + y + z) / 3; }
    }
    const cap = Math.max(1, 2 * n), nb = new Float64Array(cap * 6), left = new Int32Array(cap).fill(-1), start = new Uint32Array(cap), count = new Uint32Array(cap); let nodes = 0;
    const key = (i, ax) => cen[order[i] * 3 + ax];
    const select = (lo, hi, k, ax) => { // quickselect: order[lo..hi) arranged so position k holds the k-th smallest centre along ax
      while (hi - lo > 1) { const pv = key((lo + hi) >> 1, ax); let i = lo, j = hi - 1; while (i <= j) { while (key(i, ax) < pv) i++; while (key(j, ax) > pv) j--; if (i <= j) { const s = order[i]; order[i] = order[j]; order[j] = s; i++; j--; } } if (k <= j) hi = j + 1; else if (k >= i) lo = i; else return; }
    };
    const stack = [[0, n, nodes++]];
    while (stack.length) {
      const [s, e, id] = stack.pop(); const b = id * 6; nb[b] = nb[b + 1] = nb[b + 2] = Infinity; nb[b + 3] = nb[b + 4] = nb[b + 5] = -Infinity;
      const cmin = [Infinity, Infinity, Infinity], cmax = [-Infinity, -Infinity, -Infinity];
      for (let i = s; i < e; i++) { const t = order[i]; for (let a = 0; a < 3; a++) { if (tb[t * 6 + a] < nb[b + a]) nb[b + a] = tb[t * 6 + a]; if (tb[t * 6 + 3 + a] > nb[b + 3 + a]) nb[b + 3 + a] = tb[t * 6 + 3 + a]; const c = cen[t * 3 + a]; if (c < cmin[a]) cmin[a] = c; if (c > cmax[a]) cmax[a] = c; } }
      start[id] = s; count[id] = e - s;
      if (e - s <= 4) continue;
      const ax = cmax[0] - cmin[0] >= cmax[1] - cmin[1] && cmax[0] - cmin[0] >= cmax[2] - cmin[2] ? 0 : cmax[1] - cmin[1] >= cmax[2] - cmin[2] ? 1 : 2, mid = (s + e) >> 1;
      select(s, e, mid, ax); const l = nodes; nodes += 2; left[id] = l; stack.push([s, mid, l], [mid, e, l + 1]);
    }
    const pl = new Float64Array(n * 4); // each triangle's plane: unit normal and offset (for a quick "at least this far apart")
    for (let t = 0; t < n; t++) { const a = idx[t * 3] * 3, b = idx[t * 3 + 1] * 3, c = idx[t * 3 + 2] * 3, ux = pos[b] - pos[a], uy = pos[b + 1] - pos[a + 1], uz = pos[b + 2] - pos[a + 2], vx = pos[c] - pos[a], vy = pos[c + 1] - pos[a + 1], vz = pos[c + 2] - pos[a + 2], nx = uy * vz - uz * vy, ny = uz * vx - ux * vz, nz = ux * vy - uy * vx, l = Math.hypot(nx, ny, nz); if (l > 0) { pl[t * 4] = nx / l; pl[t * 4 + 1] = ny / l; pl[t * 4 + 2] = nz / l; pl[t * 4 + 3] = -(pl[t * 4] * pos[a] + pl[t * 4 + 1] * pos[a + 1] + pl[t * 4 + 2] * pos[a + 2]); } }
    return { pos, idx, n, nb, tb, pl, left, start, count, order };
  }
  const STACK = new Int32Array(256); // the tree is at most ~log2(triangles) deep, so a ray never has more than a few dozen boxes waiting
  /** Where the ray o + t·d first meets a triangle with t > tmin (triangle `skip` left out). → { t, tri } (t = Infinity: no hit). */
  function rayFirst(T, o, d, skip, tmin) {
    const pos = T.pos, idx = T.idx, nb = T.nb, inv = [0, 1, 2].map((a) => 1 / (Math.abs(d[a]) < 1e-30 ? 1e-30 : d[a])), st = STACK; let sp = 0, best = Infinity, tri = -1; st[sp++] = 0;
    while (sp) {
      const id = st[--sp], b = id * 6; let t0 = tmin, t1 = best; WORK.steps++;
      for (let a = 0; a < 3; a++) { let lo = (nb[b + a] - o[a]) * inv[a], hi = (nb[b + 3 + a] - o[a]) * inv[a]; if (lo > hi) { const s = lo; lo = hi; hi = s; } if (lo > t0) t0 = lo; if (hi < t1) t1 = hi; }
      if (t0 > t1 + 1e-9) continue;
      if (T.left[id] >= 0) { st[sp++] = T.left[id]; st[sp++] = T.left[id] + 1; continue; }
      for (let i = T.start[id], e = i + T.count[id]; i < e; i++) { const t = T.order[i]; if (t === skip) continue; const h = rayTri(o, d, pos, idx, t); if (h > tmin && h < best) { best = h; tri = t; } }
    }
    return { t: best, tri };
  }
  /** Möller–Trumbore: distance along the ray to triangle t, or -1. */
  function rayTri(o, d, pos, idx, t) {
    const a = idx[t * 3] * 3, b = idx[t * 3 + 1] * 3, c = idx[t * 3 + 2] * 3;
    const e1x = pos[b] - pos[a], e1y = pos[b + 1] - pos[a + 1], e1z = pos[b + 2] - pos[a + 2], e2x = pos[c] - pos[a], e2y = pos[c + 1] - pos[a + 1], e2z = pos[c + 2] - pos[a + 2];
    const hx = d[1] * e2z - d[2] * e2y, hy = d[2] * e2x - d[0] * e2z, hz = d[0] * e2y - d[1] * e2x, det = e1x * hx + e1y * hy + e1z * hz; if (Math.abs(det) < 1e-14) return -1;
    const f = 1 / det, sx = o[0] - pos[a], sy = o[1] - pos[a + 1], sz = o[2] - pos[a + 2], u = f * (sx * hx + sy * hy + sz * hz); if (u < 0 || u > 1) return -1;
    const qx = sy * e1z - sz * e1y, qy = sz * e1x - sx * e1z, qz = sx * e1y - sy * e1x, v = f * (d[0] * qx + d[1] * qy + d[2] * qz); if (v < 0 || u + v > 1) return -1;
    return f * (e2x * qx + e2y * qy + e2z * qz);
  }
  /** How many times the ray o + t·d (t > 0) crosses the surface. */
  function rayCount(T, o, d) {
    const inv = d.map((v) => 1 / v), st = [0]; let k = 0;
    while (st.length) {
      const id = st.pop(), b = id * 6; let t0 = 0, t1 = Infinity; WORK.steps++;
      for (let a = 0; a < 3; a++) { let lo = (T.nb[b + a] - o[a]) * inv[a], hi = (T.nb[b + 3 + a] - o[a]) * inv[a]; if (lo > hi) { const s = lo; lo = hi; hi = s; } if (lo > t0) t0 = lo; if (hi < t1) t1 = hi; }
      if (t0 > t1) continue;
      if (T.left[id] >= 0) { st.push(T.left[id], T.left[id] + 1); continue; }
      for (let i = T.start[id], e = i + T.count[id]; i < e; i++) if (rayTri(o, d, T.pos, T.idx, T.order[i]) > 0) k++;
    }
    return k;
  }
  // three slanted directions no studio shape lines up with, so a ray does not run exactly along an edge or a face
  const PROBE = [unit([0.5773, 0.6124, 0.5402]), unit([-0.6311, 0.4523, 0.6301]), unit([0.3907, -0.7193, 0.5743])];
  /** Is point p inside the closed surface? Odd number of crossings = inside; two of three slanted rays must agree. */
  function inside(T, p) { const a = rayCount(T, p, PROBE[0]) & 1, b = rayCount(T, p, PROBE[1]) & 1; return a === b ? a === 1 : (rayCount(T, p, PROBE[2]) & 1) === 1; }

  // exact distance between two triangles: 0 when they cross or touch, else the smallest of the corner-to-triangle and edge-to-edge distances
  const sub3 = (a, b) => [a[0] - b[0], a[1] - b[1], a[2] - b[2]];
  function ptTri2(p, a, b, c) { // squared distance from p to triangle abc (closest point by regions)
    const ab = sub3(b, a), ac = sub3(c, a), ap = sub3(p, a), d1 = dot(ab, ap), d2 = dot(ac, ap); let q;
    if (d1 <= 0 && d2 <= 0) q = a;
    else { const bp = sub3(p, b), d3 = dot(ab, bp), d4 = dot(ac, bp);
      if (d3 >= 0 && d4 <= d3) q = b;
      else { const vc = d1 * d4 - d3 * d2;
        if (vc <= 0 && d1 >= 0 && d3 <= 0) { const v = d1 / (d1 - d3); q = [a[0] + v * ab[0], a[1] + v * ab[1], a[2] + v * ab[2]]; }
        else { const cp = sub3(p, c), d5 = dot(ab, cp), d6 = dot(ac, cp);
          if (d6 >= 0 && d5 <= d6) q = c;
          else { const vb = d5 * d2 - d1 * d6;
            if (vb <= 0 && d2 >= 0 && d6 <= 0) { const w = d2 / (d2 - d6); q = [a[0] + w * ac[0], a[1] + w * ac[1], a[2] + w * ac[2]]; }
            else { const va = d3 * d6 - d5 * d4;
              if (va <= 0 && d4 - d3 >= 0 && d5 - d6 >= 0) { const w = (d4 - d3) / (d4 - d3 + (d5 - d6)); q = [b[0] + w * (c[0] - b[0]), b[1] + w * (c[1] - b[1]), b[2] + w * (c[2] - b[2])]; }
              else { const den = 1 / (va + vb + vc), v = vb * den, w = vc * den; q = [a[0] + ab[0] * v + ac[0] * w, a[1] + ab[1] * v + ac[1] * w, a[2] + ab[2] * v + ac[2] * w]; } } } } } }
    const r = sub3(p, q); return dot(r, r);
  }
  function segSeg2(p1, q1, p2, q2) { // squared distance between segments p1q1 and p2q2
    const d1 = sub3(q1, p1), d2 = sub3(q2, p2), r = sub3(p1, p2), a = dot(d1, d1), e = dot(d2, d2), f = dot(d2, r); let s, t;
    if (a <= 1e-18 && e <= 1e-18) { s = t = 0; }
    else if (a <= 1e-18) { s = 0; t = clamp(f / e, 0, 1); }
    else { const c = dot(d1, r); if (e <= 1e-18) { t = 0; s = clamp(-c / a, 0, 1); } else { const b = dot(d1, d2), den = a * e - b * b; s = den > 1e-18 ? clamp((b * f - c * e) / den, 0, 1) : 0; t = (b * s + f) / e; if (t < 0) { t = 0; s = clamp(-c / a, 0, 1); } else if (t > 1) { t = 1; s = clamp((b - c) / a, 0, 1); } } }
    const x = [p1[0] + d1[0] * s - p2[0] - d2[0] * t, p1[1] + d1[1] * s - p2[1] - d2[1] * t, p1[2] + d1[2] * s - p2[2] - d2[2] * t]; return dot(x, x);
  }
  function segCrossesTri(p, q, a, b, c) { // does segment pq pass through triangle abc?
    const d = sub3(q, p), e1 = sub3(b, a), e2 = sub3(c, a), h = cross(d, e2), det = dot(e1, h); if (Math.abs(det) < 1e-14) return false;
    const f = 1 / det, s = sub3(p, a), u = f * dot(s, h); if (u < 0 || u > 1) return false; const qq = cross(s, e1), v = f * dot(d, qq); if (v < 0 || u + v > 1) return false;
    const t = f * dot(e2, qq); return t >= 0 && t <= 1;
  }
  const corner = (T, t, k) => { const i = T.idx[t * 3 + k] * 3; return [T.pos[i], T.pos[i + 1], T.pos[i + 2]]; };
  function triTri(A, s, B, t) {
    const P = [corner(A, s, 0), corner(A, s, 1), corner(A, s, 2)], Q = [corner(B, t, 0), corner(B, t, 1), corner(B, t, 2)];
    for (let i = 0; i < 3; i++) { if (segCrossesTri(P[i], P[(i + 1) % 3], Q[0], Q[1], Q[2]) || segCrossesTri(Q[i], Q[(i + 1) % 3], P[0], P[1], P[2])) return 0; }
    let m = Infinity;
    for (let i = 0; i < 3; i++) { m = Math.min(m, ptTri2(P[i], Q[0], Q[1], Q[2]), ptTri2(Q[i], P[0], P[1], P[2])); for (let j = 0; j < 3; j++) m = Math.min(m, segSeg2(P[i], P[(i + 1) % 3], Q[j], Q[(j + 1) % 3])); }
    return Math.sqrt(m);
  }
  /** A quick lower bound on the distance between triangle s of A and t of B: when all corners of one lie on one side of the other's plane, at least the nearest corner's distance to that plane. */
  function planeGap(A, s, B, t) {
    let g = 0;
    for (const [P, p, Q, q] of [[A, s, B, t], [B, t, A, s]]) {
      const o = p * 4, nx = P.pl[o], ny = P.pl[o + 1], nz = P.pl[o + 2], w = P.pl[o + 3]; if (!nx && !ny && !nz) continue; let lo = Infinity, hi = -Infinity;
      for (let k = 0; k < 3; k++) { const i = Q.idx[q * 3 + k] * 3, d = nx * Q.pos[i] + ny * Q.pos[i + 1] + nz * Q.pos[i + 2] + w; if (d < lo) lo = d; if (d > hi) hi = d; }
      const side = lo > 0 ? lo : hi < 0 ? -hi : 0; if (side > g) g = side;
    }
    return g;
  }
  const boxGap = (a, i, b, j) => { let s = 0; for (let k = 0; k < 3; k++) { const g = Math.max(a[i + k] - b[j + 3 + k], b[j + k] - a[i + 3 + k], 0); s += g * g; } return Math.sqrt(s); };
  // Work done by the part-to-part comparisons, counted in steps (one box pair looked at, one triangle pair measured, one ray
  // through the tree): never the clock, so the same model gives the same answer on every device.
  const WORK = { steps: 0 };
  const TOUCH = 0.05, GAP = 0.5, TINY_OVERLAP = 0.01; // mm, mm, mm³
  const band = (d) => (d <= 1e-9 ? 0 : d <= TOUCH ? 1 : d <= GAP ? 2 : 3);
  /**
   * The smallest distance between the surfaces of two parts (0 = they touch or cross), looking at the nearest box pairs first.
   * Stops as soon as the answer is known to within 0.005 mm, or — when `limit` steps are used up — as soon as it is at least
   * known which side of 0.05 mm and 0.5 mm it falls. → { d (found, an upper bound), lb (lower bound) }.
   */
  function treeDistance(A, B, limit = Infinity, hard = Infinity) {
    let best = Infinity; const hk = [], hi = [], hj = [];
    const push = (k, i, j) => { let n = hk.length; hk.push(k); hi.push(i); hj.push(j); while (n > 0) { const p = (n - 1) >> 1; if (hk[p] <= hk[n]) break; [hk[p], hk[n]] = [hk[n], hk[p]]; [hi[p], hi[n]] = [hi[n], hi[p]]; [hj[p], hj[n]] = [hj[n], hj[p]]; n = p; } };
    const pop = () => { const top = [hk[0], hi[0], hj[0]], k = hk.pop(), i = hi.pop(), j = hj.pop(); if (hk.length) { hk[0] = k; hi[0] = i; hj[0] = j; let n = 0; for (;;) { const l = 2 * n + 1, r = l + 1; let m = n; if (l < hk.length && hk[l] < hk[m]) m = l; if (r < hk.length && hk[r] < hk[m]) m = r; if (m === n) break; [hk[m], hk[n]] = [hk[n], hk[m]]; [hi[m], hi[n]] = [hi[n], hi[m]]; [hj[m], hj[n]] = [hj[n], hj[m]]; n = m; } } return top; };
    const size = (T, n) => { const b = n * 6; return (T.nb[b + 3] - T.nb[b]) + (T.nb[b + 4] - T.nb[b + 1]) + (T.nb[b + 5] - T.nb[b + 2]); };
    push(boxGap(A.nb, 0, B.nb, 0), 0, 0); const start = WORK.steps; let lb = 0;
    while (hk.length) {
      const [g, i, j] = pop(); lb = g; WORK.steps++;
      if (g >= best) return { d: best, lb: best }; // nothing left can be nearer: exact
      if (best > TOUCH && best - g <= 0.005) return { d: best, lb: g }; // within 0.05 mm: keep looking for a place where they cross
      if (WORK.steps - start > limit && band(g) === band(best)) return { d: best, lb: g };
      if (WORK.steps - start > hard) return { d: best, lb: g, unsure: true };
      const la = A.left[i] < 0, lb2 = B.left[j] < 0;
      if (la && lb2) {
        for (let x = A.start[i], xe = x + A.count[i]; x < xe; x++) for (let y = B.start[j], ye = y + B.count[j]; y < ye; y++) {
          if (boxGap(A.tb, A.order[x] * 6, B.tb, B.order[y] * 6) >= best) continue; WORK.steps += 2; if (planeGap(A, A.order[x], B, B.order[y]) >= best) continue; WORK.steps += 10; // measuring two triangles costs about ten box steps
          const d = triTri(A, A.order[x], B, B.order[y]); if (d < best) { best = d; if (best <= 1e-9) return { d: 0, lb: 0 }; }
        }
        continue;
      }
      const kids = !la && (lb2 || size(A, i) >= size(B, j)) ? [[A.left[i], j], [A.left[i] + 1, j]] : [[i, B.left[j]], [i, B.left[j] + 1]];
      for (const [a, b] of kids) { const k = boxGap(A.nb, a * 6, B.nb, b * 6); if (k < best) push(k, a, b); }
    }
    return { d: best, lb: best }; // every pair looked at: exact
  }
  /** Every place the ray o + t·d (t > 0) crosses the surface, nearest first; two triangles meeting at the crossing count once. */
  function rayAll(T, o, d) {
    const inv = d.map((v) => 1 / (Math.abs(v) < 1e-30 ? 1e-30 : v)), st = STACK, out = []; let sp = 0; st[sp++] = 0;
    while (sp) {
      const id = st[--sp], b = id * 6; let t0 = 0, t1 = Infinity; WORK.steps++;
      for (let a = 0; a < 3; a++) { let lo = (T.nb[b + a] - o[a]) * inv[a], hi = (T.nb[b + 3 + a] - o[a]) * inv[a]; if (lo > hi) { const s = lo; lo = hi; hi = s; } if (lo > t0) t0 = lo; if (hi < t1) t1 = hi; }
      if (t0 > t1 + 1e-9) continue;
      if (T.left[id] >= 0) { st[sp++] = T.left[id]; st[sp++] = T.left[id] + 1; continue; }
      for (let i = T.start[id], e = i + T.count[id]; i < e; i++) { const h = rayTri(o, d, T.pos, T.idx, T.order[i]); if (h > 0) out.push(h); }
    }
    out.sort((x, y) => x - y); const u = []; for (const t of out) if (!u.length || t - u[u.length - 1] > 1e-7) u.push(t); return u;
  }
  /**
   * The separate pieces ("shells") a part is made of — a hollow box has two: its outside and the inside of its cavity. Each with
   * one of its corners and its volume (the cavity's counts negative). Worked out once per part, only when needed.
   */
  function shellsOf(T, sign) {
    if (T.shells) return T.shells;
    const pos = T.pos, idx = T.idx, ids = new Map(), vid = (i) => { const k = Math.round(pos[i * 3] * 1e3) + "," + Math.round(pos[i * 3 + 1] * 1e3) + "," + Math.round(pos[i * 3 + 2] * 1e3); let v = ids.get(k); if (v === undefined) { v = ids.size; ids.set(k, v); } return v; };
    const tv = new Int32Array(idx.length); for (let k = 0; k < idx.length; k++) tv[k] = vid(idx[k]);
    const up = new Int32Array(ids.size).map((_, i) => i), root = (x) => { while (up[x] !== x) { up[x] = up[up[x]]; x = up[x]; } return x; };
    for (let k = 0; k < idx.length; k += 3) { const a = root(tv[k]), b = root(tv[k + 1]), c = root(tv[k + 2]); up[b] = a; up[root(c)] = a; }
    const by = new Map();
    for (let t = 0; t < T.n; t++) {
      const r = root(tv[t * 3]); let s = by.get(r); if (!s) { s = { at: corner(T, t, 0), volume: 0 }; by.set(r, s); }
      const a = idx[t * 3] * 3, b = idx[t * 3 + 1] * 3, c = idx[t * 3 + 2] * 3;
      s.volume += (sign * (pos[a] * (pos[b + 1] * pos[c + 2] - pos[b + 2] * pos[c + 1]) - pos[a + 1] * (pos[b] * pos[c + 2] - pos[b + 2] * pos[c]) + pos[a + 2] * (pos[b] * pos[c + 1] - pos[b + 1] * pos[c]))) / 6;
    }
    return (T.shells = [...by.values()]);
  }

  // a small fixed random sequence: the same model always gives the same numbers
  const seeded = (s) => () => { s = (s + 0x6d2b79f5) | 0; let t = Math.imul(s ^ (s >>> 15), 1 | s); t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t; return ((t ^ (t >>> 14)) >>> 0) / 4294967296; };
  const WALL_SAMPLES = 800, WALL_SAMPLES_MAX = 4000, WALL_MAX_TRIS = 600000, CHECK_MAX_TRIS = 800000, CONTACT_MAX_PARTS = 40, PAIR_WORK = 3e6;
  // A wall is material between two surfaces that face away from each other — within 15° of exactly opposite. That takes in a
  // round hole just under a flat face (its nearest flat sides lean a few degrees), a blade or rib that narrows gently, and a tube
  // whose inner sides are turned half a side against the outer ones; all of them are thin walls when thinner than the limit.
  // A wall that narrows to nothing (a sharp edge) is still a thin wall; it is just said in words, never as "0.0 mm".
  // Where the far side leans 15° to 20° away and the material really runs out to nothing (under 0.1 mm somewhere), it is a
  // tapering outer edge (the rim of a low roof or pyramid): still thinner than the limit over a strip 2.3–3 mm wide, so it gets
  // a note rather than nothing, which softens the step at 15°. When it does not run out (a tube whose inner sides are turned
  // against the outer ones leans 15° at most), those readings are thin walls like the rest. Steeper than 20° it is a sturdy
  // edge (a tall pyramid's base edge leans 63°): nothing to say.
  // Seen from outside, two faces in front of each other closer than 0.5 mm are a slot when within 7° of parallel (round shapes
  // made of flat sides are off by up to 5.6°), and a V-shaped notch that closes to a point when 7° to 20° apart.
  const FACING = Math.cos((15 * Math.PI) / 180), PARALLEL = Math.cos((7 * Math.PI) / 180), WEDGE = Math.cos((20 * Math.PI) / 180);
  /**
   * Points spread evenly over the surface (by area). From each, a ray goes straight into the material (against the outward
   * facing) to the far side: where that far side faces the other way, the length is the wall there. A second ray goes straight
   * out, to the next surface of the same part: that is the width of the gap (a groove between two ridges) in front of it.
   * sign: +1 when the part faces outwards, −1 when it is inside-out.
   */
  function wallSamples(T, sign) {
    const pos = T.pos, idx = T.idx, n = T.n, acc = new Float64Array(n + 1), nrm = new Float64Array(n * 3);
    for (let t = 0; t < n; t++) { const a = corner(T, t, 0), b = corner(T, t, 1), c = corner(T, t, 2), cr = cross(sub3(b, a), sub3(c, a)), l = Math.hypot(cr[0], cr[1], cr[2]); acc[t + 1] = acc[t] + l / 2; if (l > 0) for (let k = 0; k < 3; k++) nrm[t * 3 + k] = (-sign * cr[k]) / l; }
    const total = acc[n], rnd = seeded(20261214), walls = [], through = [], gaps = [], tapers = []; let taken = 0; if (!(total > 0)) return null;
    // very detailed models (AI-built figures) get more sample points: thin hair or ankles are a small share of the surface, so 800 points could miss them
    const NS = Math.min(WALL_SAMPLES_MAX, Math.max(WALL_SAMPLES, Math.round(n / 50)));
    for (let i = 0; i < NS; i++) {
      const u = ((i + rnd()) / NS) * total; let lo = 0, hi = n - 1; while (lo < hi) { const m = (lo + hi) >> 1; if (acc[m + 1] < u) lo = m + 1; else hi = m; }
      const t = lo; if (acc[t + 1] - acc[t] <= 0) continue;
      const r1 = Math.sqrt(rnd()), r2 = rnd(), wa = 1 - r1, wb = r1 * (1 - r2), wc = r1 * r2, a = idx[t * 3] * 3, b = idx[t * 3 + 1] * 3, c = idx[t * 3 + 2] * 3;
      const p = [0, 1, 2].map((k) => wa * pos[a + k] + wb * pos[b + k] + wc * pos[c + k]), d = [nrm[t * 3], nrm[t * 3 + 1], nrm[t * 3 + 2]]; taken++;
      const h = rayFirst(T, p, d, t, 1e-3);
      if (Number.isFinite(h.t)) { through.push(h.t); const f = -(nrm[h.tri * 3] * d[0] + nrm[h.tri * 3 + 1] * d[1] + nrm[h.tri * 3 + 2] * d[2]); if (f >= FACING) walls.push(h.t); else if (f >= WEDGE) tapers.push(h.t); }
      const out = [-d[0], -d[1], -d[2]], g = rayFirst(T, p, out, t, 1e-3); // a surface in front that faces back at this one
      const face = Number.isFinite(g.t) ? nrm[g.tri * 3] * out[0] + nrm[g.tri * 3 + 1] * out[1] + nrm[g.tri * 3 + 2] * out[2] : 0;
      if (face > 0 && g.t < GAP) { // a surface of this part close in front, facing back: how thick is the material just behind it (the next ridge)?
        const q = [p[0] + out[0] * g.t, p[1] + out[1] * g.t, p[2] + out[2] * g.t], b = rayFirst(T, q, out, g.tri, 1e-3);
        gaps.push({ w: g.t, face, beyond: b.t });
      }
    }
    if (!through.length) return null;
    const pick = (arr, q) => arr[Math.min(arr.length - 1, Math.floor(q * arr.length))];
    walls.sort((x, y) => x - y); through.sort((x, y) => x - y);
    return { taken, area: total, walls, tapers, median: pick(through, 0.5), gaps };
  }
  /** Is a share of the surface (counted in sample points) big enough to warn about: over 8% of it, or at least 25 mm² (and 5 points)? */
  // Only walls between surfaces that face away from each other count here, so a few samples are already a real thin wall: 3 of
  // them (about 225 mm² on a 100 mm block) are enough to catch a 0.4 × 3 × 60 mm fin.
  const significant = (count, s) => count / s.taken > 0.08 || (count >= 3 && (count / s.taken) * s.area >= 25);
  // Narrow gaps (under 0.5 mm) in front of the surface are only warned about with evidence of what they are, and only above 3% of
  // the surface (no area rule: a crevice where a ball meets a plate, or the inside corners of a star, give up to 4% narrow gaps
  // of every kind, but never either kind below):
  //  · fine ridges — the material just behind the gap (the next ridge) is itself thinner than the minimum wall. A 0.8 mm pitch
  //    thread shows 6.5%, 0.5 mm pitch 9.4%, a 60-tooth gear of radius 10 8.5%; a 1 mm pitch thread 0.5%, a 2 mm one 0%.
  //  · a narrow slot — the two sides face each other (within 15°) and the material behind is thick: a 0.3 mm slot between two
  //    20 mm blocks shows 15%; the crevice of a ball sunk into a plate at most 0.6%.
  const GROOVE_SHARE = 0.03;
  /** Volume two closed parts share: exact with Manifold for a few small pairs, else counted on a 16 × 16 × 16 grid of points. */
  let exactLeft = 0;
  function sharedVolume(A, B) {
    const ta = A.T.n, tb = B.T.n;
    if (ENGINE && exactLeft > 0 && ta + tb <= 20000) { exactLeft--; const r = exactCsg(oriented({ pos: A.part.pos, idx: triOf(A.part) }), oriented({ pos: B.part.pos, idx: triOf(B.part) }), "intersect"); if (r) return { v: Math.abs(volumeOf(r)), exact: true }; }
    const lo = [0, 1, 2].map((k) => Math.max(A.box.min[k], B.box.min[k])), hi = [0, 1, 2].map((k) => Math.min(A.box.max[k], B.box.max[k])), sz = hi.map((v, k) => v - lo[k]);
    if (sz.some((v) => !(v > 1e-6))) return { v: 0, exact: true };
    // one ray along x per grid column and part: odd number of crossings before a point = inside (a ray per column, not per point)
    const G = 16, x0 = Math.min(A.box.min[0], B.box.min[0]) - 1; let hit = 0;
    for (let j = 0; j < G; j++) for (let k = 0; k < G; k++) {
      const y = lo[1] + sz[1] * ((j + 0.5) / G + 1.37e-5), z = lo[2] + sz[2] * ((k + 0.5) / G + 2.91e-5), o = [x0, y, z], ha = rayAll(A.T, o, [1, 0, 0]); if (!ha.length) continue; const hb = rayAll(B.T, o, [1, 0, 0]); if (!hb.length) continue;
      for (let i = 0; i < G; i++) { const x = lo[0] + (sz[0] * (i + 0.5)) / G - x0; let ca = 0, cb = 0; while (ca < ha.length && ha[ca] < x) ca++; while (cb < hb.length && hb[cb] < x) cb++; if (ca & 1 && cb & 1) hit++; }
    }
    return { v: (hit / (G * G * G)) * sz[0] * sz[1] * sz[2], exact: false };
  }
  /** One pair: overlapping · touching (≤ 0.05 mm, nothing shared) · small gap (0.05–0.5 mm) · apart. */
  function pairContact(A, B, left) {
    const c = { a: A.part.name, b: B.part.name, ai: A.i, bi: B.i };
    const { d, lb, unsure } = treeDistance(A.T, B.T, 1e5, left); if (unsure) return null; // out of work before the distance was known
    if (d > 1e-9) { // the surfaces do not meet — but a piece of one part may sit wholly inside the other
      let shared = 0, allA = true, allB = true;
      for (const s of shellsOf(A.T, A.sign)) if (inside(B.T, s.at)) shared += s.volume; else allA = false;
      for (const s of shellsOf(B.T, B.sign)) if (inside(A.T, s.at)) shared += s.volume; else allB = false;
      if (shared > TINY_OVERLAP) return { ...c, kind: "overlapping", distance_mm: 0, overlap_mm3: C.round(shared, 2), ...(allA ? { inside: c.a } : allB ? { inside: c.b } : {}) };
      return { ...c, kind: ["touching", "touching", "small gap", "apart"][band(d)], distance_mm: C.round(d, 3), ...(d - lb > 0.005 ? { at_least: C.round(lb, 3) } : {}) };
    }
    const sv = sharedVolume(A, B);
    return sv.v > TINY_OVERLAP ? { ...c, kind: "overlapping", distance_mm: 0, overlap_mm3: C.round(sv.v, 2), ...(sv.exact ? {} : { estimated: true }) } : { ...c, kind: "touching", distance_mm: 0 };
  }
  /** Smallest distance in mm between the surfaces of two shapes ({ pos, idx }); 0 when they touch or cross. */
  const partDistance = (a, b) => treeDistance(triTree(a.pos, triOf(a)), triTree(b.pos, triOf(b))).d;
  const mm1 = (v) => (Math.round(v * 10) / 10).toFixed(1);
  /** A thickness or width in words: never "0.0 mm" — anything that would round to it is "under 0.1 mm". */
  const mmAbout = (v) => (v < 0.05 ? "under 0.1 mm" : `about ${mm1(v)} mm`);
  const quote = (s) => `“${s}”`;
  /**
   * opts: { bed:[x,y,z] mm (default 220×250×220), minWall: mm (default 0.8) }.
   * → { ok, errors, warnings, issues, parts: [{ name, triangles, volume_mm3, closed, wall }], contacts, contacts_note?, size }.
   * wall = { min, low, median, samples, thin_pct, ridge_pct, slot_pct, edge_pct, notch_pct, runs_out } in mm: low/min are the thinnest wall between facing surfaces (1st
   * percentile / smallest), median the typical thickness; low/min are null when the part has no such walls (a ball, a pyramid).
   */
  function printCheck(model, opts = {}) {
    const bed = opts.bed || [220, 250, 220], minWall = opts.minWall || 0.8, issues = [], parts = [];
    const add = (level, key, text, part) => issues.push({ level, text, part: part || null, key }); // key: a stable machine name for the problem (no measurements in it), so two checks of a changed model can be compared (see editCheck)
    const box = C.modelBox(model);
    if (!box) return { ok: false, issues: [{ level: "error", text: "The model is empty.", part: null, key: "empty" }], parts: [], contacts: [], size: [0, 0, 0] };
    const s = box.size, fits = [s[0], s[2]].sort((a, b) => a - b), bf = [bed[0], bed[2]].sort((a, b) => a - b);
    if (s[1] > bed[1] + 1e-6 || fits[0] > bf[0] + 1e-6 || fits[1] > bf[1] + 1e-6) add("warn", "bed", `Too big for a ${bed[0]} × ${bed[1]} × ${bed[2]} mm print bed (model is ${C.round(s[0])} × ${C.round(s[1])} × ${C.round(s[2])} mm). Scale it down or split it into parts.`);
    if (box.min[1] < -1e-6 || box.min[1] > 1e-3) add("info", "floor", "The model does not sit on the floor (y = 0). Use “Centre on floor” so it prints flat.");
    let budget = CHECK_MAX_TRIS; const solids = [];
    model.parts.forEach((p, i) => {
      const e = edgeStats(p), st = { triangles: triCount(p), closed: e.open === 0 && e.nonManifold === 0 }, vol = volumeOf(p), row = { name: p.name, triangles: st.triangles, volume_mm3: C.round(Math.abs(vol), 1), closed: st.closed, wall: null }; parts.push(row);
      if (e.open) add("error", "open:" + p.name, `“${p.name}” has ${e.open} open edge${e.open === 1 ? "" : "s"} (holes in the surface) — slicers may fail or print gaps.`, p.name);
      if (e.nonManifold) add("error", "nonmanifold:" + p.name, `“${p.name}” has ${e.nonManifold} edge${e.nonManifold === 1 ? "" : "s"} shared by 3+ faces (not a clean solid).`, p.name);
      if (e.degenerate) add("warn", "degenerate:" + p.name, `“${p.name}” has ${e.degenerate} flat zero-area triangle${e.degenerate === 1 ? "" : "s"}.`, p.name);
      if (vol < -1e-6 && !e.open) add("error", "insideout:" + p.name, `“${p.name}” looks inside-out (faces point inwards).`, p.name);
      const pin = !e.open && !e.nonManifold ? pinchStats(p).pinched : 0;
      if (pin) add("warn", "pinch:" + p.name, `“${p.name}” touches itself at ${pin} point${pin === 1 ? "" : "s"}: two bits of its surface meet in a single point there, with nothing joining them. Some slicers leave a weak spot or a gap at such a point.`, p.name);
      if (e.flipped && !e.open && !e.nonManifold) add("warn", "flipped:" + p.name, `“${p.name}” has some faces turned the wrong way round (${e.flipped} edge${e.flipped === 1 ? "" : "s"} where a face points in and its neighbour points out). Most slicers repair this; exporting as 3MF helps.`, p.name);
      if (!(st.triangles > 0) || e.open) { row.wall = { skipped: "not a closed solid" }; return; }
      if (st.triangles > WALL_MAX_TRIS || st.triangles > budget) { row.wall = { skipped: "too detailed" }; return; }
      budget -= st.triangles;
      const sign = vol >= 0 ? 1 : -1, T = triTree(p.pos, triOf(p)), w = wallSamples(T, sign);
      solids.push({ part: p, i, T, sign, box: boxOfPos(p.pos) });
      if (!w) { row.wall = { skipped: "could not be measured" }; return; }
      // 15°–20° readings ("tapers"): do they really run out to an edge? Yes when a real share of them (5%, at least 3) is under
      // 0.1 mm — a wedge's thickness grows evenly from nothing; a stray reading by a corner of a uniform wall does not count.
      const thin = w.walls.filter((v) => v < minWall).length, thinT = w.tapers.filter((v) => v < minWall).length, sharpT = w.tapers.filter((v) => v < 0.1).length, runsOut = sharpT >= Math.max(3, 0.05 * thinT);
      const wallsAll = runsOut && thinT / w.taken <= 0.5 ? w.walls : w.walls.concat(w.tapers).sort((x, y) => x - y); // for the numbers shown (a part that is mostly such an edge is measured by it): tapers that do not run out are walls too
      // gaps whose faces are 7°–20° apart: a V-notch only when it really closes to a point (5% of them under 0.1 mm); a clearance
      // between faceted faces turned against each other (a pin in a bore) stays the same width all round: a slot
      const leaning = w.gaps.filter((g) => g.beyond >= minWall && g.face < PARALLEL && g.face >= WEDGE), closes = leaning.filter((g) => g.w < 0.1).length >= Math.max(3, 0.05 * leaning.length);
      const slotGaps = w.gaps.filter((g) => g.beyond >= minWall && (g.face >= PARALLEL || (!closes && g.face >= WEDGE)));
      w.walls = wallsAll;
      const ridges = w.gaps.filter((g) => g.beyond < minWall).length, slots = slotGaps.length, notches = closes ? leaning.length : 0, edge = thinT, has = w.walls.length > 0 && (significant(thin, w) || thinT / w.taken > 0.5 || w.walls[Math.min(w.walls.length - 1, Math.floor(0.01 * w.taken))] <= w.median + 0.05); // thinnest is never shown above typical: a few long walls on a mostly pointed shape are no "thinnest"
      // low: the 1st percentile of the walls — or, where thin walls are warned about, the typical thickness of those thin walls
      row.wall = { min: has ? C.round(w.walls[0], 1) : null, low: has ? C.round(significant(thin, w) || thinT / w.taken > 0.5 ? w.walls[Math.floor(w.walls.filter((v) => v < minWall).length / 2)] : w.walls[Math.min(w.walls.length - 1, Math.floor(0.01 * w.taken))], 1) : null, median: C.round(w.median, 1), samples: w.taken, thin_pct: Math.round((thin / w.taken) * 100), ridge_pct: Math.round((ridges / w.taken) * 100), slot_pct: Math.round((slots / w.taken) * 100), edge_pct: Math.round((edge / w.taken) * 100), notch_pct: Math.round((notches / w.taken) * 100) };
      if (row.wall.low != null && row.wall.low > row.wall.median) row.wall.low = row.wall.median; // thinnest is never shown above typical
      // how the row should describe a wall that runs out (the same words as the warning or note): "sharp" = narrows to a sharp edge,
      // "pinch" = most of the part is 15°–20° readings that come to almost nothing in places, null = it does not run out
      row.wall.runs_out = significant(thin, w) ? (w.walls.filter((v) => v < minWall)[0] < 0.1 ? "sharp" : null) : thinT / w.taken > 0.5 ? (runsOut ? "pinch" : null) : thinT / w.taken > 0.08 && runsOut ? "sharp" : null;
      const pct = (k) => Math.round((k / w.taken) * 100), shown = (list) => (list[0] < 0.1 ? ", narrowing to a thin, sharp edge" : ` (thinnest ${mmAbout(list[0])})`);
      const tapered = w.tapers.slice().sort((x, y) => x - y);
      if (significant(thin, w)) add("warn", "wall:" + p.name, `“${p.name}” has thin walls (under ${minWall} mm) over about ${thin / w.taken >= 0.01 ? pct(thin) + "% of the surface" : C.round((thin / w.taken) * w.area, 0) + " mm²"}${shown(w.walls)} — they may break or not print.`, p.name);
      // 15°–20° readings: the same level whether or not they run out to an edge (so a tiny change cannot flip it): a warning when
      // they are most of the part (over half its surface), a note over 8%. Only the words differ.
      else if (thinT / w.taken > 0.5) add("warn", "wall:" + p.name, `“${p.name}” has thin walls (under ${minWall} mm) over about ${pct(thinT)}% of the surface${runsOut ? ", narrowing to almost nothing in places" : ` (thinnest ${mmAbout(tapered[0])})`} — they may break or not print.`, p.name); // a wedge and a wall that pinches almost through (a tube turned against itself) both read like this
      else if (thinT / w.taken > 0.08) add("info", "edge:" + p.name, runsOut ? `“${p.name}” has a thin, sharp outer edge that tapers to almost nothing (about ${pct(thinT)}% of its surface is thinner than ${minWall} mm) — the very edge may be fragile or print ragged.` : `“${p.name}” has sloping walls thinner than ${minWall} mm over about ${pct(thinT)}% of its surface (thinnest ${mmAbout(tapered[0])}) — check they are strong enough.`, p.name);
      // V-shaped notches whose sides close to a point: only the bottom of each notch (narrower than 0.5 mm) fills in; the outline stays
      if (notches / w.taken > 0.08) add("info", "notch:" + p.name, `“${p.name}” has sharp, deep notches that close to a point — the bottom of each notch may fill in when printed, so the inside corners come out slightly rounded.`, p.name);
      if (ridges / w.taken > GROOVE_SHARE) add("warn", "detail:" + p.name, `“${p.name}” has very fine detail: ridges thinner than ${minWall} mm with grooves narrower than ${GAP} mm between them, over about ${Math.round((ridges / w.taken) * 100)}% of the surface — they are finer than most printers can make and may come out blurred or not at all.`, p.name);
      if (slots / w.taken > GROOVE_SHARE) add("warn", "slot:" + p.name, `“${p.name}” has a narrow slot: two faces only ${mmAbout(slotGaps.reduce((m, g) => Math.min(m, g.w), Infinity))} apart, over about ${Math.round((slots / w.taken) * 100)}% of the surface — a gap that narrow may close up when printed. Make it at least ${GAP} mm wide if it must stay open.`, p.name);
    });
    // how the parts meet each other
    let contacts = [], contactsNote = null, complete = true, pairsComplete = true;
    if (model.parts.length > 1) {
      if (model.parts.length > CONTACT_MAX_PARTS) { contactsNote = `How parts meet was not checked: more than ${CONTACT_MAX_PARTS} parts.`; complete = false; pairsComplete = false; }
      else {
        if (solids.length < model.parts.length) { contactsNote = "Only parts that are closed solids and not too detailed were compared."; complete = false; }
        const near = []; exactLeft = 8; const start = WORK.steps;
        for (let x = 0; x < solids.length; x++) for (let y = x + 1; y < solids.length; y++) {
          const A = solids[x], B = solids[y]; let g2 = 0; for (let k = 0; k < 3; k++) { const g = Math.max(A.box.min[k] - B.box.max[k], B.box.min[k] - A.box.max[k], 0); g2 += g * g; }
          if (Math.sqrt(g2) > GAP) contacts.push({ a: A.part.name, b: B.part.name, ai: A.i, bi: B.i, kind: "apart", distance_mm: C.round(Math.sqrt(g2), 2), at_least: C.round(Math.sqrt(g2), 2) }); else near.push([A, B]);
        }
        let done = 0; for (const [A, B] of near) { const left = PAIR_WORK - (WORK.steps - start); if (left <= 0) break; const c = pairContact(A, B, left); if (!c) break; contacts.push(c); done++; }
        if (done < near.length) { complete = false; pairsComplete = false; contactsNote = `Not every pair was compared: ${done} of ${near.length} pairs of parts that come close were checked before the check ran out of time (the parts are very detailed or very many overlap).`; }
      }
      const over = contacts.filter((c) => c.kind === "overlapping");
      if (over.length === 1) { const c = over[0]; add("info", c.inside ? "inside:" + [c.a, c.b].sort().join("|") : "overlap", c.inside ? `“${c.inside}” sits completely inside “${c.inside === c.a ? c.b : c.a}”. If they should be one piece, join them with Tools → Combine → Join into one.` : `“${c.a}” and “${c.b}” overlap (they share about ${C.round(c.overlap_mm3, 1)} mm³). Most slicers print this as one piece; if they should be one piece, join them with Tools → Combine → Join into one.`, c.a); }
      else if (over.length > 1) add("info", "overlap", `${over.length} pairs of parts overlap (for example “${over[0].a}” and “${over[0].b}”). Most slicers print overlapping parts as one piece; to make them one piece yourself, join them with Tools → Combine → Join into one.`);
      for (const c of contacts) if (c.kind === "small gap") add("warn", "gap:" + [c.a, c.b].sort().join("|"), `“${c.a}” and “${c.b}” are only ${C.round(c.distance_mm, 2)} mm apart — they may fuse together when printed, or they were meant to touch. Move them together, or at least ${GAP} mm apart.`, c.a);
      // floating: not on the bed (the model's lowest level) and not joined, through touching or overlapping parts, to anything that is
      if (complete) {
        const held = new Set(solids.filter((x) => x.box.min[1] <= box.min[1] + TOUCH).map((x) => x.i)), links = contacts.filter((c) => c.kind === "overlapping" || c.kind === "touching");
        for (let grew = true; grew;) { grew = false; for (const c of links) if (held.has(c.ai) !== held.has(c.bi)) { held.add(c.ai); held.add(c.bi); grew = true; } }
        for (const x of solids) if (!held.has(x.i)) { add("warn", "floating:" + x.part.name, `“${x.part.name}” is floating: it does not reach the bottom of the model and does not touch any part that does. A printer cannot start in mid-air — move it down until it touches, or join it to another part.`, x.part.name); contacts.push({ a: x.part.name, b: null, ai: x.i, bi: null, kind: "floating", distance_mm: C.round(x.box.min[1] - box.min[1], 2) }); }
      }
    }
    const errs = issues.filter((i) => i.level === "error").length, warns = issues.filter((i) => i.level === "warn").length;
    return { ok: errs === 0, errors: errs, warnings: warns, issues, parts, contacts, ...(contactsNote ? { contacts_note: contactsNote } : {}), contacts_complete: complete, pairs_complete: pairsComplete, size: s.map((v) => C.round(v)) };
  }

  // ------------------------------------------------------------------ what a change did to the print check
  /**
   * editCheck(before, after, opts) → { added, fixed, ok, partial } — the problems a change CREATED (and the ones it cured), not the ones the model already had.
   * Each item: { key, level, text, part, parts: [names] } (key as in printCheck's issues). `added` = problems in `after` that `before` did not have;
   * `fixed` = problems `before` had that are gone. Overlaps and "completely inside" are compared pair by pair (one item per pair, with the shared volume).
   * opts: as printCheck (bed, minWall) plus beforeCheck (printCheck(before, same opts) already worked out — saves the slow half) and afterCheck.
   * A part whose name changed (same place in the list, same number of points) is the same part. Problems of a part that is gone are neither added nor fixed.
   * partial = a check did not finish (how parts meet was not compared in full, or a part was too detailed to measure): then nothing is reported as
   * fixed, and an item is only reported as added where both checks really measured that thing. ok = nothing was added (check `partial` too).
   * Pure: no DOM, does not change either model.
   */
  const PAIR_KINDS = new Set(["gap"]), WALL_KINDS = new Set(["wall", "edge", "notch", "detail", "slot"]);
  const FIXED_TEXT = {
    bed: () => "The model now fits on the print bed.", floor: () => "The model now sits on the floor.",
    open: (n) => `“${n[0]}” no longer has open edges.`, nonmanifold: (n) => `“${n[0]}” is now a clean solid (no edge shared by 3+ faces).`,
    degenerate: (n) => `“${n[0]}” no longer has flat zero-area triangles.`, insideout: (n) => `“${n[0]}” is no longer inside-out.`,
    pinch: (n) => `“${n[0]}” no longer touches itself at a single point.`, flipped: (n) => `“${n[0]}” no longer has faces turned the wrong way round.`,
    wall: (n) => `“${n[0]}” no longer has thin walls.`, edge: (n) => `“${n[0]}” no longer has a thin, sharp edge or sloping thin walls.`,
    notch: (n) => `“${n[0]}” no longer has sharp, deep notches.`, detail: (n) => `“${n[0]}” no longer has very fine detail.`,
    slot: (n) => `“${n[0]}” no longer has a narrow slot.`, gap: (n) => `“${n[0]}” and “${n[1]}” are no longer almost touching.`,
    floating: (n) => `“${n[0]}” is no longer floating.`, overlap: (n) => `“${n[0]}” and “${n[1]}” no longer overlap.`, inside: (n) => `“${n[0]}” and “${n[1]}” no longer overlap.`,
  };
  function editCheck(before, after, opts = {}) {
    const bc = opts.beforeCheck || printCheck(before, opts), ac = opts.afterCheck || printCheck(after, opts);
    // same part under another name: same place in the list, same number of points, and neither name is used by the other model
    const bNames = new Set(before.parts.map((p) => p.name)), aNames = new Set(after.parts.map((p) => p.name)), ren = new Map();
    before.parts.forEach((p, i) => { const q = after.parts[i]; if (q && q.name !== p.name && !aNames.has(p.name) && !bNames.has(q.name) && q.pos.length === p.pos.length && !ren.has(p.name)) ren.set(p.name, q.name); });
    const nm = (n) => (ren.has(n) ? ren.get(n) : n), pk = (a, b) => [a, b].sort().join("|");
    const rowsOf = (chk, mapName) => { const m = new Map(); for (const r of chk.parts || []) if (!m.has(mapName(r.name))) m.set(mapName(r.name), r); return m; };
    const bRows = rowsOf(bc, nm), aRows = rowsOf(ac, (n) => n);
    const solid = (r) => !!r && !!r.wall && (!r.wall.skipped || r.wall.skipped === "could not be measured");
    const measured = (r) => !!r && !!r.wall && !r.wall.skipped;
    const unfinished = (rows) => { for (const r of rows.values()) if (r.wall && (r.wall.skipped === "too detailed" || r.wall.skipped === "could not be measured")) return true; return false; };
    const bPairsOk = bc.pairs_complete !== false, aPairsOk = ac.pairs_complete !== false, bAll = bc.contacts_complete !== false, aAll = ac.contacts_complete !== false;
    const partial = !!(bc.contacts_note || ac.contacts_note || unfinished(bRows) || unfinished(aRows));
    // an item of either check, as { key, kind, names (in the after-model's names), level, text, part }
    const items = (chk, mapName) => (chk.issues || []).map((i) => {
      const k = String(i.key || ""), at = k.indexOf(":"), kind = at < 0 ? k : k.slice(0, at), rest = at < 0 ? "" : k.slice(at + 1);
      const names = !rest ? [] : (PAIR_KINDS.has(kind) ? rest.split("|") : [rest]).map(mapName), key = !rest ? k : kind + ":" + (PAIR_KINDS.has(kind) ? pk(names[0], names[1]) : names[0]);
      return { key, kind, names, level: i.level, text: i.text, part: i.part ? mapName(i.part) : names[0] || null };
    }).filter((i) => i.kind !== "overlap" && i.kind !== "inside" && i.kind !== "empty" && i.key);
    const bItems = items(bc, nm), aItems = items(ac, (n) => n);
    const pairsOf = (chk, mapName) => { const m = new Map(); for (const c of chk.contacts || []) if (c.kind === "overlapping" && c.b != null) m.set(pk(mapName(c.a), mapName(c.b)), { c, a: mapName(c.a), b: mapName(c.b) }); return m; };
    const bPairs = pairsOf(bc, nm), aPairs = pairsOf(ac, (n) => n);
    const bKeys = new Set(bItems.map((i) => i.key)), aKeys = new Set(aItems.map((i) => i.key));
    // can this kind of problem for these parts be compared? (was it really looked for in both models?)
    const comparable = (kind, names) => {
      if (kind === "floating") return aAll && bAll; // only looked for when how parts meet was compared in full
      if (kind === "gap" || kind === "pair") return aPairsOk && bPairsOk && names.every((n) => (!bRows.has(n) || solid(bRows.get(n))) && (!aRows.has(n) || solid(aRows.get(n))));
      if (WALL_KINDS.has(kind)) return names.every((n) => (!bRows.has(n) || measured(bRows.get(n))) && (!aRows.has(n) || measured(aRows.get(n))));
      return true;
    };
    const mm3 = (v) => (v < 0.1 ? "a tiny amount" : v < 10 ? `about ${C.round(v, 1)} mm³` : `about ${Math.round(v)} mm³`);
    const added = [], fixed = [];
    if (ac.issues && ac.issues.some((i) => i.key === "empty")) { if (!(bc.issues || []).some((i) => i.key === "empty")) added.push({ key: "empty", level: "error", text: "The model is empty.", part: null, parts: [] }); return { added, fixed, ok: added.length === 0, partial }; }
    if ((bc.issues || []).some((i) => i.key === "empty")) return { added: [], fixed: [], ok: true, partial: true }; // nothing to compare with
    for (const i of aItems) if (!bKeys.has(i.key) && comparable(i.kind, i.names)) {
      let text = i.text;
      if (i.kind === "gap") { const c = (ac.contacts || []).find((x) => x.kind === "small gap" && pk(x.a, x.b) === pk(i.names[0], i.names[1])); text = `“${i.names[0]}” and “${i.names[1]}” are now ${c && c.distance_mm >= 0.05 ? "only " + C.round(c.distance_mm, 2) + " mm apart" : "almost touching"} — they may fuse together when printed, or they were meant to touch. Move them together, or at least ${GAP} mm apart.`; }
      added.push({ key: i.key, level: i.level, text, part: i.part, parts: i.names.slice() });
    }
    for (const [k, p] of aPairs) if (!bPairs.has(k) && comparable("pair", [p.a, p.b])) {
      const c = p.c, inside = c.inside ? [c.inside, c.inside === c.a ? c.b : c.a] : null;
      added.push(inside ? { key: "inside:" + k, level: "info", text: `“${inside[0]}” is now completely inside “${inside[1]}”. If they should be one piece, join them with Tools → Combine → Join into one.`, part: p.a, parts: [p.a, p.b] }
        : { key: "overlap:" + k, level: "info", text: `“${p.a}” now overlaps “${p.b}” by ${mm3(c.overlap_mm3)}. If they should be one piece, join them with Tools → Combine → Join into one.`, part: p.a, parts: [p.a, p.b] });
    }
    if (!partial) {
      for (const i of bItems) if (!aKeys.has(i.key) && i.names.every((n) => aRows.has(n)) && comparable(i.kind, i.names)) fixed.push({ key: i.key, level: i.level, text: (FIXED_TEXT[i.kind] || (() => "A problem is gone."))(i.names), part: i.part, parts: i.names.slice() });
      for (const [k, p] of bPairs) if (!aPairs.has(k) && aRows.has(p.a) && aRows.has(p.b) && comparable("pair", [p.a, p.b])) fixed.push({ key: "overlap:" + k, level: "info", text: FIXED_TEXT.overlap([p.a, p.b]), part: p.a, parts: [p.a, p.b] });
    }
    return { added, fixed, ok: added.length === 0, partial };
  }

  // ------------------------------------------------------------------ exports
  function toPLY(model) {
    let nv = 0, nf = 0; for (const p of model.parts) { nv += p.pos.length / 3; nf += triCount(p); }
    const out = ["ply", "format ascii 1.0", "comment units: millimetres", `element vertex ${nv}`, "property float x", "property float y", "property float z", "property uchar red", "property uchar green", "property uchar blue", `element face ${nf}`, "property list uchar int vertex_indices", "end_header"]; let base = 0;
    for (const p of model.parts) { const c = p.color.map((v) => Math.round(clamp(v, 0, 1) * 255)); for (let i = 0; i < p.pos.length; i += 3) out.push(`${+p.pos[i].toFixed(5)} ${+p.pos[i + 1].toFixed(5)} ${+p.pos[i + 2].toFixed(5)} ${c[0]} ${c[1]} ${c[2]}`); const idx = triOf(p); for (let k = 0; k < idx.length; k += 3) out.push(`3 ${idx[k] + base} ${idx[k + 1] + base} ${idx[k + 2] + base}`); base += p.pos.length / 3; }
    return out.join("\n") + "\n";
  }
  let CRC = null;
  function crc32(u8) { if (!CRC) { CRC = new Uint32Array(256); for (let n = 0; n < 256; n++) { let c = n; for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1; CRC[n] = c >>> 0; } } let c = 0xffffffff; for (let i = 0; i < u8.length; i++) c = CRC[(c ^ u8[i]) & 255] ^ (c >>> 8); return (c ^ 0xffffffff) >>> 0; }
  function zipStore(files) { // files: [{name, data:Uint8Array}] → Uint8Array (no compression)
    const enc = new TextEncoder(), chunks = [], central = []; let off = 0;
    const w16 = (v) => [v & 255, (v >> 8) & 255], w32 = (v) => [v & 255, (v >>> 8) & 255, (v >>> 16) & 255, (v >>> 24) & 255];
    for (const f of files) {
      const name = enc.encode(f.name), crc = crc32(f.data), size = f.data.length;
      const head = Uint8Array.from([0x50, 0x4b, 3, 4, 20, 0, 0, 0, 0, 0, 0, 0, 0, 0, ...w32(crc), ...w32(size), ...w32(size), ...w16(name.length), 0, 0]);
      chunks.push(head, name, f.data);
      central.push(Uint8Array.from([0x50, 0x4b, 1, 2, 20, 0, 20, 0, 0, 0, 0, 0, 0, 0, 0, 0, ...w32(crc), ...w32(size), ...w32(size), ...w16(name.length), 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, ...w32(off)]), name);
      off += head.length + name.length + size;
    }
    let cs = 0; for (const c of central) cs += c.length;
    const end = Uint8Array.from([0x50, 0x4b, 5, 6, 0, 0, 0, 0, ...w16(files.length), ...w16(files.length), ...w32(cs), ...w32(off), 0, 0]);
    const all = [...chunks, ...central, end]; let tot = 0; for (const a of all) tot += a.length; const out = new Uint8Array(tot); let o = 0; for (const a of all) { out.set(a, o); o += a.length; } return out;
  }
  /** 3MF (the modern 3D-printing format): millimetres, one object per part, with its colour. Returns Uint8Array (a zip). */
  function to3MF(model) {
    const hex = (c) => "#" + c.map((v) => Math.round(clamp(v, 0, 1) * 255).toString(16).padStart(2, "0")).join("").toUpperCase() + "FF";
    const esc = (s) => String(s).replace(/[<>&"]/g, (c) => ({ "<": "&lt;", ">": "&gt;", "&": "&amp;", '"': "&quot;" }[c]));
    let res = '<basematerials id="1">' + model.parts.map((p) => `<base name="${esc(p.name)}" displaycolor="${hex(p.color)}"/>`).join("") + "</basematerials>", objs = "", build = "";
    model.parts.forEach((p, i) => {
      const id = i + 2, v = [], t = [], idx = triOf(p);
      for (let k = 0; k < p.pos.length; k += 3) v.push(`<vertex x="${+p.pos[k].toFixed(5)}" y="${+(-p.pos[k + 2]).toFixed(5)}" z="${+p.pos[k + 1].toFixed(5)}"/>`); // 3MF is z-up: (x, y, z) = (x, −z, y)
      for (let k = 0; k < idx.length; k += 3) t.push(`<triangle v1="${idx[k]}" v2="${idx[k + 1]}" v3="${idx[k + 2]}"/>`);
      objs += `<object id="${id}" type="model" name="${esc(p.name)}" pid="1" pindex="${i}"><mesh><vertices>${v.join("")}</vertices><triangles>${t.join("")}</triangles></mesh></object>`; build += `<item objectid="${id}"/>`;
    });
    const xml = `<?xml version="1.0" encoding="UTF-8"?><model unit="millimeter" xml:lang="en-US" xmlns="http://schemas.microsoft.com/3dmanufacturing/core/2015/02"><resources>${res}${objs}</resources><build>${build}</build></model>`;
    const en = new TextEncoder();
    return zipStore([
      { name: "[Content_Types].xml", data: en.encode('<?xml version="1.0" encoding="UTF-8"?><Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Default Extension="model" ContentType="application/vnd.ms-package.3dmanufacturing-3dmodel+xml"/></Types>') },
      { name: "_rels/.rels", data: en.encode('<?xml version="1.0" encoding="UTF-8"?><Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Target="/3D/3dmodel.model" Id="rel0" Type="http://schemas.microsoft.com/3dmanufacturing/2013/01/3dmodel"/></Relationships>') },
      { name: "3D/3dmodel.model", data: en.encode(xml) },
    ]);
  }
  /** A ready Python script for Blender: imports the GLB exported from 3D Studio and sets millimetre units. */
  function blenderScript(fileName) {
    const f = String(fileName || "model.glb").replace(/[^\w.\- ]/g, "_");
    return `# Syok AI 3D Studio → Blender. In Blender: Scripting tab → Open this file → Run Script (▶).\n# Put "${f}" in the same folder as this script, or change the path below.\nimport bpy, os\nfrom math import radians\npath = os.path.join(os.path.dirname(bpy.data.filepath) or os.getcwd(), "${f}")\nbpy.context.scene.unit_settings.system = 'METRIC'\nbpy.context.scene.unit_settings.scale_length = 0.001   # 1 Blender unit = 1 mm\nbpy.context.scene.unit_settings.length_unit = 'MILLIMETERS'\nbpy.ops.import_scene.gltf(filepath=path)\nprint("Imported", path, "- sizes are in millimetres")\n`;
  }
  /** One self-contained web page (three.js from a CDN) that shows the model, spins, plays its animation and runs click-triggered animations. glb: ArrayBuffer. */
  function embedHtml(glbB64, parts, title, extras) {
    const xs = (k) => (extras && typeof extras[k] === "string" ? extras[k].replace(/<\/(script|style)/gi, "<\\/$1") : ""); // optional extra CSS / JS (app/mesh3d-explodedview.js); nothing given → the page is exactly the old one
    const data = JSON.stringify(parts.map((p) => ({ name: p.name, anim: p.anim || [] }))).replace(/</g, "\\u003c");
    const ttl = String(title || "3D model").replace(/[<>&"]/g, "");
    return `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>${ttl}</title><style>html,body{margin:0;height:100%;background:#07050E;overflow:hidden;font-family:system-ui,sans-serif}#v{position:fixed;inset:0;background:radial-gradient(1100px 650px at 50% -8%,rgba(124,58,237,.35),transparent 70%)}#hint{position:fixed;left:12px;bottom:10px;color:#b9b2d8;font-size:12px}${xs("extraCss")}</style></head><body><div id="v"></div><div id="hint">Drag to turn · scroll to zoom · tap parts to animate</div>
<script type="importmap">{"imports":{"three":"https://cdn.jsdelivr.net/npm/three@0.186.1/build/three.module.js","three/addons/":"https://cdn.jsdelivr.net/npm/three@0.186.1/examples/jsm/"}}<\/script>
<script type="module">
import * as THREE from "three";import {OrbitControls} from "three/addons/controls/OrbitControls.js";import {GLTFLoader} from "three/addons/loaders/GLTFLoader.js";import {RoomEnvironment} from "three/addons/environments/RoomEnvironment.js";
const ANIM=${data};const AX={x:0,y:1,z:2};const ease=(e,k)=>e==="linear"?k:k*k*(3-2*k);
function sample(a,t,c){const o={m:[0,0,0],r:[0,0,0],s:[1,1,1]};for(const i of a||[]){let k=(i.trigger==="click"?(c==null?0:c):t);k=(k-i.start)/i.duration;if(i.trigger==="click"&&c==null)k=0;if(i.loop){if(k>=0){if(i.pingpong){const q=k%2;k=q<=1?q:2-q}else k=k%1}}else if(i.pingpong){k=Math.min(2,Math.max(0,k));k=k<=1?k:2-k}else k=Math.min(1,Math.max(0,k));const v=i.from+(i.to-i.from)*ease(i.ease,Math.min(1,Math.max(0,k)));if(i.prop==="move")o.m[AX[i.axis]]+=v;else if(i.prop==="rotate")o.r[AX[i.axis]]+=v;else if(i.axis==="all")o.s=o.s.map(s=>s*v);else o.s[AX[i.axis]]*=v}return o}
const host=document.getElementById("v"),r=new THREE.WebGLRenderer({antialias:true,alpha:true});r.setPixelRatio(Math.min(devicePixelRatio,2));host.appendChild(r.domElement);
const scene=new THREE.Scene(),cam=new THREE.PerspectiveCamera(45,1,.001,1e5),ctl=new OrbitControls(cam,r.domElement);ctl.enableDamping=true;ctl.autoRotate=true;ctl.autoRotateSpeed=1.2;
try{const pm=new THREE.PMREMGenerator(r);scene.environment=pm.fromScene(new RoomEnvironment(),.04).texture;scene.environmentIntensity=.7}catch(e){}scene.add(new THREE.HemisphereLight(0xffffff,0x334455,.3));const d=new THREE.DirectionalLight(0xffffff,.9);d.position.set(2,3,1.5);scene.add(d);
const bin=Uint8Array.from(atob("${glbB64}"),c=>c.charCodeAt(0)).buffer;const meshes=[],click={};
new GLTFLoader().parse(bin,"",g=>{scene.add(g.scene);g.scene.updateMatrixWorld(true);const box=new THREE.Box3().setFromObject(g.scene),c=box.getCenter(new THREE.Vector3()),sz=box.getSize(new THREE.Vector3()).length()||1;
const same=s=>String(s).toLowerCase().replace(/[\\s_]+/g," ").trim();g.scene.traverse(o=>{if(o.isMesh){const nm=(o.userData&&(o.userData.syokName||o.userData.name))||o.name,a=ANIM.find(p=>p.name===nm)||ANIM.find(p=>same(p.name)===same(nm));o.userData.anim=a?a.anim:[];o.userData.base=o.matrix.clone();o.userData.ctr=new THREE.Box3().setFromObject(o).getCenter(new THREE.Vector3());o.matrixAutoUpdate=false;meshes.push(o)}});
cam.position.copy(c).add(new THREE.Vector3(sz*.7,sz*.5,sz*.9));ctl.target.copy(c);cam.near=sz/500;cam.far=sz*50;cam.updateProjectionMatrix();});
function size(){const w=host.clientWidth,h=host.clientHeight;r.setSize(w,h,false);cam.aspect=w/h;cam.updateProjectionMatrix()}addEventListener("resize",size);size();
const ray=new THREE.Raycaster(),mv=new THREE.Vector2();let dn=null;r.domElement.addEventListener("pointerdown",e=>dn=[e.clientX,e.clientY]);
r.domElement.addEventListener("pointerup",e=>{if(!dn||Math.hypot(e.clientX-dn[0],e.clientY-dn[1])>6)return;const b=r.domElement.getBoundingClientRect();mv.set((e.clientX-b.left)/b.width*2-1,-((e.clientY-b.top)/b.height)*2+1);ray.setFromCamera(mv,cam);const h=ray.intersectObjects(meshes,false)[0];if(h)click[h.object.uuid]=performance.now()});
const t0=performance.now(),tmp=new THREE.Matrix4();
(function loop(){requestAnimationFrame(loop);const t=(performance.now()-t0)/1000;for(const m of meshes){const a=m.userData.anim;if(a&&a.length){const ck=click[m.uuid],s=sample(a,t,ck===undefined?null:(performance.now()-ck)/1000),c=m.userData.ctr;const e=new THREE.Euler(s.r[0]*Math.PI/180,s.r[1]*Math.PI/180,s.r[2]*Math.PI/180);tmp.makeTranslation(c.x+s.m[0]/1000,c.y+s.m[1]/1000,c.z+s.m[2]/1000).multiply(new THREE.Matrix4().makeRotationFromEuler(e)).multiply(new THREE.Matrix4().makeScale(s.s[0],s.s[1],s.s[2])).multiply(new THREE.Matrix4().makeTranslation(-c.x,-c.y,-c.z));m.matrix.copy(tmp).multiply(m.userData.base)}else m.matrix.copy(m.userData.base);m.matrixWorldNeedsUpdate=true}ctl.update();r.render(scene,cam)})();${xs("extraJs")}
<\/script></body></html>`;
  }

  const pro = { takeRoundNotice, setEngine, engineName, exactCsg, exactUnionAll, roundEdges, unneedle, unfold, unsliver, unspeck, pinchStats, tidy, weldPoints, componentsByShape, oriented, sculptPart, csg, csgOnce, mergeFlat, textGeomV1, gridSolid, stairsGeom, fromPolys, toPolys, edgeStats, partStats, printCheck, editCheck, partDistance, _probe: { triTree, rayFirst, inside, wallSamples, treeDistance, WORK }, toPLY, to3MF, zipStore, crc32, blenderScript, embedHtml, animSample, components, KINDS, PRESETS, textGeom, gearGeom, threadGeom, roundedBoxGeom, polarSolid, volumeOf, areaOf, merge, shift, boxOfPos };
  if (typeof module !== "undefined" && module.exports) module.exports = pro;
  root.SyokMesh3DPro = Object.assign(root.SyokMesh3DPro || {}, pro);
})(typeof window !== "undefined" ? window : globalThis);
