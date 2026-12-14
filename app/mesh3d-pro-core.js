/*
 * Syok AI — 🧊 3D Studio "Pro" core (pure maths, no browser, no three.js): runs the same in Node for tests.
 * Adds new edit operations to the base core (SyokMesh3DCore.registerOp) so they work from words, from buttons, in undo/redo,
 * in saved versions and in shared Team models:
 *   hole · boolean · hollow · add_model (shape library + text) · preset · split_pieces · split_plane · sculpt · animate · clear_animation
 * plus pure helpers: printCheck, partStats, toPLY, to3MF, blenderScript, animSample, embedHtml.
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
  /** The cut done by Manifold. Returns { pos, idx }, or null when Manifold will not take these shapes (not closed solids) or fails in any way. */
  function exactCsg(oa, ob, mode) {
    const made = [], fine = (m) => !m.status || String(m.status()) === "NoError";
    try {
      // Manifold wants every point once. The studio's own shapes repeat points along seams (a tube's seam differs in the last
      // decimal), so points are joined first: exactly equal ones, and only if that is not enough, ones a hair apart.
      const solid = (g) => { for (const tol of [0, 1e-5, 1e-3]) { try { const w = weldPoints(g, tol); if (!w.idx.length) continue; const m = new ENGINE.Manifold(new ENGINE.Mesh({ numProp: 3, vertProperties: w.pos, triVerts: w.idx })); made.push(m); if (fine(m)) return m; } catch (e) { /* not a closed solid at this setting: try the next */ } } return null; };
      const A = solid(oa); if (!A) return null; const B = solid(ob); if (!B) return null;
      const R = mode === "union" ? A.add(B) : mode === "intersect" ? A.intersect(B) : A.subtract(B); made.push(R); if (!fine(R)) return null;
      const m = R.getMesh(), np = m.numProp || 3, nv = m.vertProperties.length / np, pos = new Float32Array(nv * 3); for (let i = 0; i < nv; i++) { pos[i * 3] = m.vertProperties[i * np]; pos[i * 3 + 1] = m.vertProperties[i * np + 1]; pos[i * 3 + 2] = m.vertProperties[i * np + 2]; }
      for (let i = 0; i < pos.length; i++) if (!Number.isFinite(pos[i])) return null;
      return tidy({ pos, idx: new Uint32Array(m.triVerts) });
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
    const idx = triOf(part), pos = part.pos, ids = new Map(), vid = (i) => { const k = Math.round(pos[i * 3] * 1e3) + "," + Math.round(pos[i * 3 + 1] * 1e3) + "," + Math.round(pos[i * 3 + 2] * 1e3); let v = ids.get(k); if (v === undefined) { v = ids.size; ids.set(k, v); } return v; };
    const cnt = new Map(), dir = new Map(); let degenerate = 0;
    for (let k = 0; k < idx.length; k += 3) {
      const t = [vid(idx[k]), vid(idx[k + 1]), vid(idx[k + 2])];
      if (t[0] === t[1] || t[1] === t[2] || t[0] === t[2]) { degenerate++; continue; }
      for (let e = 0; e < 3; e++) { const a = t[e], b = t[(e + 1) % 3]; const key = a < b ? a * 4194304 + b : b * 4194304 + a; cnt.set(key, (cnt.get(key) || 0) + 1); dir.set(key, (dir.get(key) || 0) + (a < b ? 1 : -1)); }
    }
    // flipped: an edge whose two triangles run along it the same way round — one of them faces the wrong way (inside-out next to right-way-out)
    let open = 0, nonManifold = 0, flipped = 0; for (const [key, v] of cnt) { if (v === 1) open++; else if (v > 2) nonManifold++; else if (dir.get(key) !== 0) flipped++; }
    return { open, nonManifold, degenerate, flipped, verts: ids.size, edges: cnt.size };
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
  function partStats(part) { const b = boxOfPos(part.pos), e = edgeStats(part); return { triangles: triCount(part), size: b.size, volume_mm3: Math.abs(volumeOf(part)), area_mm2: areaOf(part), closed: e.open === 0 && e.nonManifold === 0, open_edges: e.open }; }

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
  };
  /** Bring every solid shape to "sits on y = 0, centred in x and z" so x/y/z in the op places its bottom centre. */
  function groundedGeom(g) { const b = boxOfPos(g.pos); return shift(g, -b.center[0], -b.min[1], -b.center[2]); }

  // ------------------------------------------------------------------ operations
  const reg = (name, spec, fn, targeted) => C.registerOp(name, spec, fn, targeted);
  const copyKeep = (dst, src) => { dst.name = src.name; dst.color = [...src.color]; dst.metal = src.metal; dst.rough = src.rough; dst.opacity = src.opacity; if (src.anim) dst.anim = src.anim; return dst; };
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
  reg("add_model", { doc: "Add a ready-made shape as a new part: kind " + Object.keys(KINDS).join("|") + ". Sizes in mm: " + Object.entries(KINDS).map(([k, v]) => `${k} = ${v.doc}`).join("; ") + ". Its bottom-centre sits at x/y/z (default: on the floor beside the model).", args: { kind: "string!", name: "string", x: "number", y: "number", z: "number", width: "number", height: "number", depth: "number", radius: "number", teeth: "number", thickness: "number", bore: "number", length: "number", tube: "number", points: "number", inner: "number", steps: "number", text: "string", color: "string" } }, (m, op) => {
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
    for (const p of t.parts) { p.metal = pr.metal; p.rough = pr.rough; p.opacity = pr.opacity !== undefined ? pr.opacity : 1; if (pr.color) p.color = C.colorOf(pr.color); }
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
    const q = C.newPart(name, new Float32Array(pos), nidx, p.color); return copyKeep(q, p), q.name = name, q;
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
    for (const p of t.parts) { p.pos = new Float32Array(p.pos); sculptPart(p, mode === "inflate" ? "push" : mode, op.dabs); delete p.uv; delete p.map; }
    return m;
  }, true);
  C.EXTRA_CHECK = C.EXTRA_CHECK || {};
  C.EXTRA_CHECK.sculpt = (op) => (!Array.isArray(op.dabs) || !op.dabs.length ? "sculpt needs a list of dabs" : op.dabs.length > 600 ? "too many brush points in one stroke (max 600)" : op.dabs.some((d) => !Array.isArray(d) || d.length < 5 || d.some((v) => typeof v !== "number" || !Number.isFinite(v))) ? "each dab is [x, y, z, radius, strength]" : null);
  C.EXTRA_CHECK.hole = (op) => (op.shape && !SHAPES_CUT.includes(op.shape) ? "hole.shape must be cylinder, box or sphere" : null);
  C.EXTRA_CHECK.add_model = (op) => (op.kind && !KINDS[op.kind] ? "add_model.kind must be one of: " + Object.keys(KINDS).join(", ") : null);
  C.EXTRA_CHECK.preset = (op) => (op.name && !PRESETS[String(op.name).toLowerCase()] ? "preset.name must be one of: " + Object.keys(PRESETS).join(", ") : null);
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
  function rayHit(o, d, tris, pos, skip) { let best = Infinity; for (let k = 0; k < tris.length; k += 3) { if (k === skip) continue; const a = tris[k] * 3, b = tris[k + 1] * 3, c = tris[k + 2] * 3; const e1 = [pos[b] - pos[a], pos[b + 1] - pos[a + 1], pos[b + 2] - pos[a + 2]], e2 = [pos[c] - pos[a], pos[c + 1] - pos[a + 1], pos[c + 2] - pos[a + 2]]; const h = cross(d, e2), det = dot(e1, h); if (Math.abs(det) < 1e-12) continue; const f = 1 / det, s = [o[0] - pos[a], o[1] - pos[a + 1], o[2] - pos[a + 2]], u = f * dot(s, h); if (u < 0 || u > 1) continue; const q = cross(s, e1), v = f * dot(d, q); if (v < 0 || u + v > 1) continue; const tt = f * dot(e2, q); if (tt > 0.01 && tt < best) best = tt; } return best; }
  /** opts: { bed:[x,y,z] mm (default 220×250×220), minWall: mm (default 0.8) }. */
  function printCheck(model, opts = {}) {
    const bed = opts.bed || [220, 250, 220], minWall = opts.minWall || 0.8, issues = [], parts = [];
    const add = (level, text, part) => issues.push({ level, text, part: part || null });
    const box = C.modelBox(model);
    if (!box) return { ok: false, issues: [{ level: "error", text: "The model is empty.", part: null }], parts: [], size: [0, 0, 0] };
    const s = box.size, fits = [s[0], s[2]].sort((a, b) => a - b), bf = [bed[0], bed[2]].sort((a, b) => a - b);
    if (s[1] > bed[1] + 1e-6 || fits[0] > bf[0] + 1e-6 || fits[1] > bf[1] + 1e-6) add("warn", `Too big for a ${bed[0]} × ${bed[1]} × ${bed[2]} mm print bed (model is ${C.round(s[0])} × ${C.round(s[1])} × ${C.round(s[2])} mm). Scale it down or split it into parts.`);
    if (box.min[1] < -1e-6 || box.min[1] > 1e-3) add("info", "The model does not sit on the floor (y = 0). Use “Centre on floor” so it prints flat.");
    for (const p of model.parts) {
      const st = partStats(p), e = edgeStats(p), vol = volumeOf(p); parts.push({ name: p.name, triangles: st.triangles, volume_mm3: C.round(Math.abs(vol), 1), closed: st.closed });
      if (e.open) add("error", `“${p.name}” has ${e.open} open edge${e.open === 1 ? "" : "s"} (holes in the surface) — slicers may fail or print gaps.`, p.name);
      if (e.nonManifold) add("error", `“${p.name}” has ${e.nonManifold} edge${e.nonManifold === 1 ? "" : "s"} shared by 3+ faces (not a clean solid).`, p.name);
      if (e.degenerate) add("warn", `“${p.name}” has ${e.degenerate} flat zero-area triangle${e.degenerate === 1 ? "" : "s"}.`, p.name);
      if (vol < -1e-6 && !e.open) add("error", `“${p.name}” looks inside-out (faces point inwards).`, p.name);
      if (e.flipped && !e.open && !e.nonManifold) add("warn", `“${p.name}” has some faces turned the wrong way round (${e.flipped} edge${e.flipped === 1 ? "" : "s"} where a face points in and its neighbour points out). Most slicers repair this; exporting as 3MF helps.`, p.name);
      if (st.triangles > 0 && st.triangles <= 5000 && !e.open) {
        const idx = triOf(p), pos = p.pos, n = idx.length / 3, step = Math.max(1, Math.floor(n / 150)); let thin = 0, tested = 0;
        for (let t = 0; t < n; t += step) { const k = t * 3, a = idx[k] * 3, b = idx[k + 1] * 3, c = idx[k + 2] * 3; const nn = unit(cross([pos[b] - pos[a], pos[b + 1] - pos[a + 1], pos[b + 2] - pos[a + 2]], [pos[c] - pos[a], pos[c + 1] - pos[a + 1], pos[c + 2] - pos[a + 2]])); const o = [(pos[a] + pos[b] + pos[c]) / 3, (pos[a + 1] + pos[b + 1] + pos[c + 1]) / 3, (pos[a + 2] + pos[b + 2] + pos[c + 2]) / 3]; const d = vol >= 0 ? [-nn[0], -nn[1], -nn[2]] : nn; const h = rayHit(o, d, idx, pos, k); tested++; if (h < minWall) thin++; }
        if (tested && thin / tested > 0.08) add("warn", `“${p.name}” has thin walls (under ${minWall} mm) in about ${Math.round((thin / tested) * 100)}% of the surface — they may break or not print.`, p.name);
      }
    }
    const errs = issues.filter((i) => i.level === "error").length, warns = issues.filter((i) => i.level === "warn").length;
    return { ok: errs === 0, errors: errs, warnings: warns, issues, parts, size: s.map((v) => C.round(v)) };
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
  function embedHtml(glbB64, parts, title) {
    const data = JSON.stringify(parts.map((p) => ({ name: p.name, anim: p.anim || [] }))).replace(/</g, "\\u003c");
    const ttl = String(title || "3D model").replace(/[<>&"]/g, "");
    return `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>${ttl}</title><style>html,body{margin:0;height:100%;background:#07050E;overflow:hidden;font-family:system-ui,sans-serif}#v{position:fixed;inset:0;background:radial-gradient(1100px 650px at 50% -8%,rgba(124,58,237,.35),transparent 70%)}#hint{position:fixed;left:12px;bottom:10px;color:#b9b2d8;font-size:12px}</style></head><body><div id="v"></div><div id="hint">Drag to turn · scroll to zoom · tap parts to animate</div>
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
(function loop(){requestAnimationFrame(loop);const t=(performance.now()-t0)/1000;for(const m of meshes){const a=m.userData.anim;if(a&&a.length){const ck=click[m.uuid],s=sample(a,t,ck===undefined?null:(performance.now()-ck)/1000),c=m.userData.ctr;const e=new THREE.Euler(s.r[0]*Math.PI/180,s.r[1]*Math.PI/180,s.r[2]*Math.PI/180);tmp.makeTranslation(c.x+s.m[0]/1000,c.y+s.m[1]/1000,c.z+s.m[2]/1000).multiply(new THREE.Matrix4().makeRotationFromEuler(e)).multiply(new THREE.Matrix4().makeScale(s.s[0],s.s[1],s.s[2])).multiply(new THREE.Matrix4().makeTranslation(-c.x,-c.y,-c.z));m.matrix.copy(tmp).multiply(m.userData.base)}else m.matrix.copy(m.userData.base);m.matrixWorldNeedsUpdate=true}ctl.update();r.render(scene,cam)})();
<\/script></body></html>`;
  }

  const pro = { setEngine, engineName, exactCsg, tidy, weldPoints, componentsByShape, oriented, sculptPart, csg, csgOnce, mergeFlat, textGeomV1, gridSolid, stairsGeom, fromPolys, toPolys, edgeStats, partStats, printCheck, toPLY, to3MF, zipStore, crc32, blenderScript, embedHtml, animSample, components, KINDS, PRESETS, textGeom, gearGeom, roundedBoxGeom, polarSolid, volumeOf, areaOf, merge, shift, boxOfPos };
  if (typeof module !== "undefined" && module.exports) module.exports = pro;
  root.SyokMesh3DPro = Object.assign(root.SyokMesh3DPro || {}, pro);
})(typeof window !== "undefined" ? window : globalThis);
