/*
 * Syok AI — 🧊 3D Studio: automatic UV unwrap and texture painting (menu Tools → "🎨 UV unwrap and paint…").
 *
 * What it does
 *   uv_unwrap  {target:{part}, margin, size, test}   Cuts the part into flat "charts" and lays them out in one square picture (the atlas),
 *                                                    so a texture can be painted on it. Seams are made by copying the vertices along the cut.
 *   uv_paint   {target:{part}, dabs, fill, checker, clear}
 *                                                    Brush strokes as a list of dabs [u, v, radiusUV, r, g, b, a, softness?, erase?] in picture
 *                                                    space (0..1), so undo / redo / saved versions replay them exactly. "fill" paints the whole
 *                                                    picture in one colour, "checker" shows a test picture, "clear" removes all paint.
 *
 * The method (own work, from textbook ideas; no third-party code was read or copied)
 *   1. Triangles that share an edge (vertices compared by position, 0.001 mm) are grown into charts, biggest triangle first,
 *      while a new triangle's normal stays within 35° of the chart's average normal and within 50° of the seed triangle's normal.
 *   2. Every chart is checked: no triangle may lean more than 75° away from the chart's average normal and no two flattened triangles may overlap.
 *      A chart that fails is cut again with tighter angles. Tiny charts are merged into a neighbour when the result still passes.
 *   3. Each chart is flattened by projecting it onto the plane with its average normal (orthographic, so lengths along the plane are exact;
 *      only the lean of the surface shortens things: a triangle that leans by θ is drawn cos θ times as big). The flat chart is turned to
 *      the angle that gives the smallest bounding rectangle.
 *   4. The rectangles are packed with the "MaxRects" free-rectangle method (best short side fit, may turn 90°). One scale for all charts
 *      (same texture sharpness everywhere), found by bisection as the biggest that fits inside 0..1 with the margin around each chart.
 *   5. Triangle order and winding are kept; vertices are copied per chart (the seams).
 *
 * Limits (honest)
 *   - The flattening is a plane projection, not a stretch-minimising unfold: a strongly curved chart is stretched up to about 1/cos(50°)=1.56×
 *     at its edges (reported as "stretch"). A tube or a very wavy part ends up in several charts, so it has more seams.
 *   - Paint is not blended across seams and the texture is not dilated: look closely and a hair line of the base colour may show at a seam.
 *   - The brush size is in picture space, so it looks bigger where the chart is stretched.
 *   - The painted picture lives inside the model (a PNG data URL per paint step); a long painting session makes history and saved files bigger.
 *   - Editing the shape afterwards (sculpt, colour…) removes uv and texture, as those steps always did, because moved vertices no longer match the picture.
 */
(function (root) {
  "use strict";
  const C = root.SyokMesh3DCore || (typeof require !== "undefined" ? (() => { try { return require("./mesh3d-core.js"); } catch { return null; } })() : null);

  // ====================================================================== pure maths (runs in Node)
  const COS_AVG = Math.cos((35 * Math.PI) / 180), COS_SEED = Math.cos((50 * Math.PI) / 180), COS_LEAN = Math.cos((75 * Math.PI) / 180);
  const clamp = (v, a, b) => (v < a ? a : v > b ? b : v);

  /** Welded vertex id per vertex (vertices at the same place, to 0.001 mm, share an id). */
  function weldIds(pos) {
    const n = pos.length / 3, ids = new Int32Array(n), map = new Map(); let c = 0;
    for (let i = 0; i < n; i++) {
      const k = Math.round(pos[i * 3] * 1e3) + "," + Math.round(pos[i * 3 + 1] * 1e3) + "," + Math.round(pos[i * 3 + 2] * 1e3);
      let g = map.get(k); if (g === undefined) { g = c++; map.set(k, g); } ids[i] = g;
    }
    return { ids, count: c };
  }

  /** Do two flat triangles (6 numbers each: x0 y0 x1 y1 x2 y2) overlap with real area? Touching along an edge or at a point is not overlap. */
  function trisOverlap(a, b, eps) {
    eps = eps === undefined ? 1e-9 : eps;
    for (const T of [a, b]) {
      for (let i = 0; i < 3; i++) {
        const j = (i + 1) % 3, ex = T[j * 2] - T[i * 2], ey = T[j * 2 + 1] - T[i * 2 + 1], L = Math.hypot(ex, ey); if (L < 1e-300) continue;
        const nx = -ey / L, ny = ex / L; let amin = Infinity, amax = -Infinity, bmin = Infinity, bmax = -Infinity;
        for (let k = 0; k < 3; k++) { const pa = a[k * 2] * nx + a[k * 2 + 1] * ny, pb = b[k * 2] * nx + b[k * 2 + 1] * ny; if (pa < amin) amin = pa; if (pa > amax) amax = pa; if (pb < bmin) bmin = pb; if (pb > bmax) bmax = pb; }
        if (amax <= bmin + eps || bmax <= amin + eps) return false;
      }
    }
    return true;
  }
  /** Does any pair of the flat triangles (array of 6-number arrays) overlap? Uses a grid so a few thousand triangles are quick. */
  function anyOverlap(tris, eps) {
    const n = tris.length; if (n < 2) return false;
    let x0 = Infinity, y0 = Infinity, x1 = -Infinity, y1 = -Infinity; const bb = new Array(n);
    for (let i = 0; i < n; i++) { const t = tris[i]; const b = [Math.min(t[0], t[2], t[4]), Math.min(t[1], t[3], t[5]), Math.max(t[0], t[2], t[4]), Math.max(t[1], t[3], t[5])]; bb[i] = b; x0 = Math.min(x0, b[0]); y0 = Math.min(y0, b[1]); x1 = Math.max(x1, b[2]); y1 = Math.max(y1, b[3]); }
    if (eps === undefined) eps = 1e-9 * Math.max(x1 - x0, y1 - y0, 1e-9);
    const G = clamp(Math.ceil(Math.sqrt(n)), 1, 64), sx = (x1 - x0) / G || 1, sy = (y1 - y0) / G || 1;
    const cx = (v) => clamp(Math.floor((v - x0) / sx), 0, G - 1), cy = (v) => clamp(Math.floor((v - y0) / sy), 0, G - 1);
    const cells = new Map(), rng = new Array(n);
    for (let i = 0; i < n; i++) { const b = bb[i], r = [cx(b[0]), cy(b[1]), cx(b[2]), cy(b[3])]; rng[i] = r; for (let y = r[1]; y <= r[3]; y++) for (let x = r[0]; x <= r[2]; x++) { const k = y * G + x; let l = cells.get(k); if (!l) cells.set(k, (l = [])); l.push(i); } }
    for (const [k, l] of cells) {
      const gx = k % G, gy = (k - gx) / G;
      for (let a = 0; a < l.length; a++) for (let b = a + 1; b < l.length; b++) {
        const i = l[a], j = l[b];
        if (Math.max(rng[i][0], rng[j][0]) !== gx || Math.max(rng[i][1], rng[j][1]) !== gy) continue; // tested in the first shared cell only
        if (bb[i][2] <= bb[j][0] + eps || bb[j][2] <= bb[i][0] + eps || bb[i][3] <= bb[j][1] + eps || bb[j][3] <= bb[i][1] + eps) continue;
        if (trisOverlap(tris[i], tris[j], eps)) return true;
      }
    }
    return false;
  }

  /**
   * Packs rectangles {w, h} (any unit) into the square 0..1 with the biggest common scale. Each rectangle gets `margin` of free space around
   * it (half on each side, so neighbours are at least `margin` apart). Free-rectangle "MaxRects" packing, best short side fit, 90° turns allowed.
   * Returns { scale, margin (effective), places: [{x, y, rot, w, h}] } where (x, y) is the corner of the rectangle itself and w, h are its size
   * in 0..1 after scaling and turning; or null when nothing fits.
   */
  function packRects(rects, margin, opts) {
    opts = opts || {}; const allowRot = opts.rotate !== false, n = rects.length;
    const order = rects.map((r, i) => i).sort((a, b) => Math.max(rects[b].w, rects[b].h) - Math.max(rects[a].w, rects[a].h) || rects[b].w * rects[b].h - rects[a].w * rects[a].h || a - b);
    const tryPack = (s, m) => {
      let free = [{ x: 0, y: 0, w: 1, h: 1 }]; const out = new Array(n);
      for (const i of order) {
        const rw = rects[i].w * s + m, rh = rects[i].h * s + m; let best = null;
        for (const f of free) for (let rot = 0; rot < (allowRot ? 2 : 1); rot++) {
          const ww = rot ? rh : rw, hh = rot ? rw : rh; if (ww > f.w + 1e-12 || hh > f.h + 1e-12) continue;
          const sh = Math.min(f.w - ww, f.h - hh), lg = Math.max(f.w - ww, f.h - hh);
          if (!best || sh < best.sh - 1e-12 || (Math.abs(sh - best.sh) <= 1e-12 && lg < best.lg - 1e-12)) best = { f, rot, ww, hh, sh, lg };
        }
        if (!best) return null;
        const px = best.f.x, py = best.f.y, P = { x: px, y: py, w: best.ww, h: best.hh };
        out[i] = { x: px + m / 2, y: py + m / 2, rot: best.rot, w: (best.rot ? rects[i].h : rects[i].w) * s, h: (best.rot ? rects[i].w : rects[i].h) * s };
        const nf = [];
        for (const f of free) {
          if (P.x >= f.x + f.w - 1e-12 || P.x + P.w <= f.x + 1e-12 || P.y >= f.y + f.h - 1e-12 || P.y + P.h <= f.y + 1e-12) { nf.push(f); continue; }
          if (P.x > f.x + 1e-12) nf.push({ x: f.x, y: f.y, w: P.x - f.x, h: f.h });
          if (P.x + P.w < f.x + f.w - 1e-12) nf.push({ x: P.x + P.w, y: f.y, w: f.x + f.w - (P.x + P.w), h: f.h });
          if (P.y > f.y + 1e-12) nf.push({ x: f.x, y: f.y, w: f.w, h: P.y - f.y });
          if (P.y + P.h < f.y + f.h - 1e-12) nf.push({ x: f.x, y: P.y + P.h, w: f.w, h: f.y + f.h - (P.y + P.h) });
        }
        free = nf.filter((a, ia) => !nf.some((b, ib) => ib !== ia && a.x >= b.x - 1e-12 && a.y >= b.y - 1e-12 && a.x + a.w <= b.x + b.w + 1e-12 && a.y + a.h <= b.y + b.h + 1e-12 && (ib < ia || a.x !== b.x || a.y !== b.y || a.w !== b.w || a.h !== b.h)));
      }
      return out;
    };
    if (!n) return { scale: 0, margin: margin || 0, places: [] };
    for (let m = Math.max(0, margin || 0), tries = 0; tries < 8; tries++, m /= 2) {
      let hi = 1 / Math.max(1e-12, Math.max(...rects.map((r) => Math.min(r.w, r.h || 1e-12)), 1e-12)); // a rectangle's short side must fit
      let lo = 0, best = null;
      if (!tryPack(1e-12, m)) continue;
      for (let it = 0; it < 44; it++) { const mid = (lo + hi) / 2, r = tryPack(mid, m); if (r) { lo = mid; best = r; } else hi = mid; }
      if (!best) best = tryPack(lo, m);
      if (best) return { scale: lo, margin: m, places: best };
    }
    return null;
  }

  const v3 = { dot: (a, b) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2], cross: (a, b) => [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]], len: (a) => Math.hypot(a[0], a[1], a[2]) };
  const unit = (a) => { const l = v3.len(a); return l > 1e-300 ? [a[0] / l, a[1] / l, a[2] / l] : [0, 1, 0]; };

  /**
   * Automatic unwrap. pos: Float32Array xyz (mm), idx: Uint32Array triangles (or null = every 3 vertices). opts: margin (fraction of the atlas, 0.02),
   * angle (35), seedAngle (50), size (texture pixels, only used for the texel report, 1024).
   * Returns { pos, idx, uv, report }. Triangle i of the result is triangle i of the input (same order, same winding).
   */
  function unwrap(pos, idx, opts) {
    opts = opts || {};
    const margin0 = clamp(opts.margin === undefined ? 0.02 : opts.margin, 0, 0.2), size = opts.size || 1024;
    const cosA = Math.cos(((opts.angle || 35) * Math.PI) / 180), cosS = Math.cos(((opts.seedAngle || 50) * Math.PI) / 180);
    const nv = pos.length / 3; if (!idx) { idx = new Uint32Array(nv); for (let i = 0; i < nv; i++) idx[i] = i; }
    const T = idx.length / 3; if (!T) return { pos: new Float32Array(0), idx: new Uint32Array(0), uv: new Float32Array(0), report: emptyReport() };
    const W = weldIds(pos), wid = W.ids;
    const nrm = new Float64Array(T * 3), area = new Float64Array(T), valid = new Uint8Array(T); let area3 = 0;
    for (let t = 0; t < T; t++) {
      const a = idx[t * 3], b = idx[t * 3 + 1], c = idx[t * 3 + 2];
      const e1 = [pos[b * 3] - pos[a * 3], pos[b * 3 + 1] - pos[a * 3 + 1], pos[b * 3 + 2] - pos[a * 3 + 2]], e2 = [pos[c * 3] - pos[a * 3], pos[c * 3 + 1] - pos[a * 3 + 1], pos[c * 3 + 2] - pos[a * 3 + 2]];
      const n = v3.cross(e1, e2), l = v3.len(n); area[t] = l / 2; area3 += l / 2;
      if (l > 1e-9 && wid[a] !== wid[b] && wid[b] !== wid[c] && wid[a] !== wid[c]) { valid[t] = 1; nrm[t * 3] = n[0] / l; nrm[t * 3 + 1] = n[1] / l; nrm[t * 3 + 2] = n[2] / l; }
    }
    // neighbours across shared edges
    const adj = Array.from({ length: T }, () => []), edges = new Map(), WN = W.count + 1;
    for (let t = 0; t < T; t++) for (let k = 0; k < 3; k++) {
      const a = wid[idx[t * 3 + k]], b = wid[idx[t * 3 + (k + 1) % 3]]; if (a === b) continue;
      const key = a < b ? a * WN + b : b * WN + a, l = edges.get(key); if (l) { for (const u of l) if (u !== t) { adj[t].push(u); adj[u].push(t); } l.push(t); } else edges.set(key, [t]);
    }
    const nOf = (t) => [nrm[t * 3], nrm[t * 3 + 1], nrm[t * 3 + 2]];
    const sumNormal = (list) => { const s = [0, 0, 0]; for (const t of list) { if (!valid[t]) continue; s[0] += nrm[t * 3] * area[t]; s[1] += nrm[t * 3 + 1] * area[t]; s[2] += nrm[t * 3 + 2] * area[t]; } return s; };

    // ---- 1. grow charts
    function cluster(list, cA, cS) {
      const state = new Uint8Array(T), order = list.filter((t) => valid[t]).sort((a, b) => area[b] - area[a] || a - b), charts = [];
      for (const t of order) state[t] = 1;
      for (const seed of order) {
        if (state[seed] !== 1) continue; state[seed] = 2;
        const ch = [seed], q = [seed], sn = nOf(seed), sum = [sn[0] * area[seed], sn[1] * area[seed], sn[2] * area[seed]];
        for (let qi = 0; qi < q.length; qi++) for (const u of adj[q[qi]]) {
          if (state[u] !== 1) continue;
          const avg = unit(sum), nu = nOf(u);
          if (v3.dot(nu, avg) >= cA && v3.dot(nu, sn) >= cS) { state[u] = 2; ch.push(u); q.push(u); sum[0] += nu[0] * area[u]; sum[1] += nu[1] * area[u]; sum[2] += nu[2] * area[u]; }
        }
        charts.push(ch);
      }
      return charts;
    }
    // ---- flattening (also used to check a chart)
    const planeOf = (list) => {
      const N = unit(sumNormal(list)); let ax = 0; const m = [Math.abs(N[0]), Math.abs(N[1]), Math.abs(N[2])]; if (m[1] < m[ax]) ax = 1; if (m[2] < m[ax]) ax = 2;
      const ref = [0, 0, 0]; ref[ax] = 1; const d = v3.dot(ref, N), e1 = unit([ref[0] - N[0] * d, ref[1] - N[1] * d, ref[2] - N[2] * d]), e2 = v3.cross(N, e1);
      return { N, e1, e2 };
    };
    const flatTris = (list, P) => list.filter((t) => valid[t]).map((t) => { const o = new Array(6); for (let k = 0; k < 3; k++) { const v = idx[t * 3 + k]; const p = [pos[v * 3], pos[v * 3 + 1], pos[v * 3 + 2]]; o[k * 2] = v3.dot(p, P.e1); o[k * 2 + 1] = v3.dot(p, P.e2); } return o; });
    let fallbacks = 0;
    const chartOK = (list) => { const P = planeOf(list); for (const t of list) if (valid[t] && v3.dot(nOf(t), P.N) < COS_LEAN) return false; return !anyOverlap(flatTris(list, P)); };
    function settle(list, angDeg, seedDeg) {
      if (chartOK(list)) return [list];
      if (angDeg <= 4) { fallbacks++; return [list]; }
      const k = 0.6, sub = cluster(list, Math.cos((angDeg * k * Math.PI) / 180), Math.cos((seedDeg * k * Math.PI) / 180)), out = [];
      for (const s of sub) for (const r of settle(s, angDeg * k, seedDeg * k)) out.push(r);
      return out;
    }
    let charts = [];
    for (const c of cluster(Array.from({ length: T }, (_, i) => i), cosA, cosS)) for (const r of settle(c, opts.angle || 35, opts.seedAngle || 50)) charts.push(r);
    // ---- merge tiny charts into a neighbour (when the merged chart still passes the check)
    const chartOf = new Int32Array(T).fill(-1);
    const reindex = () => { chartOf.fill(-1); charts.forEach((c, i) => { for (const t of c) chartOf[t] = i; }); };
    reindex();
    const cArea = (c) => c.reduce((s, t) => s + area[t], 0), tiny = 0.03 * area3;
    for (let pass = 0; pass < 6; pass++) {
      let merged = false;
      const ord = charts.map((c, i) => i).filter((i) => charts[i] && cArea(charts[i]) < tiny).sort((a, b) => cArea(charts[a]) - cArea(charts[b]) || a - b);
      for (const i of ord) {
        const c = charts[i]; if (!c) continue;
        const na = unit(sumNormal(c)), nb = new Map();
        for (const t of c) for (const u of adj[t]) { const j = chartOf[u]; if (j !== i && j >= 0 && charts[j]) nb.set(j, true); }
        const cand = [...nb.keys()].map((j) => ({ j, d: v3.dot(na, unit(sumNormal(charts[j]))) })).filter((x) => x.d >= Math.cos((60 * Math.PI) / 180)).sort((a, b) => b.d - a.d || a.j - b.j);
        for (const x of cand) { const m = charts[x.j].concat(c); if (chartOK(m)) { charts[x.j] = m; charts[i] = null; for (const t of c) chartOf[t] = x.j; merged = true; break; } }
      }
      charts = charts.filter(Boolean); reindex(); if (!merged) break;
    }
    // ---- degenerate triangles ride along with a neighbour's chart
    const loose = []; for (let t = 0; t < T; t++) if (chartOf[t] < 0) loose.push(t);
    for (let pass = 0; pass < 8 && loose.length; pass++) { const rest = []; for (const t of loose) { const u = adj[t].find((q) => chartOf[q] >= 0); if (u !== undefined) { chartOf[t] = chartOf[u]; charts[chartOf[u]].push(t); } else rest.push(t); } loose.length = 0; loose.push(...rest); }
    if (loose.length) { charts.push(loose.slice()); for (const t of loose) chartOf[t] = charts.length - 1; }
    // deterministic order: biggest first, then lowest first triangle
    charts = charts.map((c) => c.slice().sort((a, b) => a - b)).sort((a, b) => cArea(b) - cArea(a) || a[0] - b[0]); reindex();

    // ---- 3. flatten each chart; turn it to the tightest rectangle
    const flat = charts.map((list) => {
      const P = planeOf(list), local = new Map(); const pts = [];
      for (const t of list) for (let k = 0; k < 3; k++) { const v = idx[t * 3 + k], g = wid[v]; if (local.has(g)) continue; const p = [pos[v * 3], pos[v * 3 + 1], pos[v * 3 + 2]]; local.set(g, pts.length); pts.push([v3.dot(p, P.e1), v3.dot(p, P.e2)]); }
      const bboxAt = (ang) => { const c = Math.cos(ang), s = Math.sin(ang); let x0 = Infinity, y0 = Infinity, x1 = -Infinity, y1 = -Infinity; for (const p of pts) { const x = p[0] * c - p[1] * s, y = p[0] * s + p[1] * c; if (x < x0) x0 = x; if (x > x1) x1 = x; if (y < y0) y0 = y; if (y > y1) y1 = y; } return { x0, y0, w: x1 - x0, h: y1 - y0 }; };
      let bestA = 0, bestB = bboxAt(0);
      for (let d = 5; d < 90; d += 5) { const b = bboxAt((d * Math.PI) / 180); if (b.w * b.h < bestB.w * bestB.h * (1 - 1e-9)) { bestB = b; bestA = (d * Math.PI) / 180; } }
      for (const dd of [-2.5, 2.5, -1.25, 1.25, -0.6, 0.6]) { const a = bestA + (dd * Math.PI) / 180, b = bboxAt(a); if (b.w * b.h < bestB.w * bestB.h * (1 - 1e-9)) { bestB = b; bestA = a; } }
      const c = Math.cos(bestA), s = Math.sin(bestA), xy = pts.map((p) => [p[0] * c - p[1] * s - bestB.x0, p[0] * s + p[1] * c - bestB.y0]);
      return { list, local, xy, w: Math.max(bestB.w, 1e-6), h: Math.max(bestB.h, 1e-6) };
    });

    // ---- 4. pack
    const pk = packRects(flat.map((f) => ({ w: f.w, h: f.h })), margin0);
    if (!pk) throw new Error("The charts could not be packed. Try a smaller margin.");
    const S = pk.scale;

    // ---- 5. build output vertices (one per chart and welded vertex) and uv
    const vmap = new Map(), outPos = [], outUv = [], outIdx = new Uint32Array(idx.length), vertChart = [];
    let seamEdges = 0;
    flat.forEach((f, ci) => {
      const pl = pk.places[ci];
      for (const t of f.list) for (let k = 0; k < 3; k++) {
        const v = idx[t * 3 + k], g = wid[v], key = ci * WN + g; let o = vmap.get(key);
        if (o === undefined) {
          o = outPos.length / 3; vmap.set(key, o); outPos.push(pos[v * 3], pos[v * 3 + 1], pos[v * 3 + 2]); vertChart.push(ci);
          const q = f.xy[f.local.get(g)]; let x, y; if (pl.rot) { x = f.h - q[1]; y = q[0]; } else { x = q[0]; y = q[1]; }
          outUv.push(clamp(pl.x + x * S, 0, 1), clamp(pl.y + y * S, 0, 1));
        }
        outIdx[t * 3 + k] = o;
      }
    });
    for (const [, l] of edges) { if (l.length >= 2) { const c0 = chartOf[l[0]]; if (l.some((t) => chartOf[t] !== c0)) seamEdges++; } }
    const oPos = Float32Array.from(outPos), oUv = Float32Array.from(outUv);

    // ---- report: packing efficiency and stretch
    let uvArea = 0; const ratio = [], aw = [];
    const triUv = (t) => { const a = outIdx[t * 3] * 2, b = outIdx[t * 3 + 1] * 2, c = outIdx[t * 3 + 2] * 2; return Math.abs((oUv[b] - oUv[a]) * (oUv[c + 1] - oUv[a + 1]) - (oUv[c] - oUv[a]) * (oUv[b + 1] - oUv[a + 1])) / 2; };
    for (let t = 0; t < T; t++) { const ua = triUv(t); uvArea += ua; }
    const g = uvArea > 0 ? area3 / uvArea : 1;
    for (let t = 0; t < T; t++) { if (!valid[t]) continue; const ua = triUv(t); if (ua <= 0) { ratio.push(Infinity); continue; } const r = area[t] / ua / g; ratio.push(Math.max(r, 1 / r)); aw.push(area[t]); }
    ratio.sort((a, b) => a - b);
    const pct = (q) => (ratio.length ? ratio[Math.min(ratio.length - 1, Math.floor(q * ratio.length))] : 1), worstN = Math.max(1, Math.ceil(ratio.length * 0.01));
    const finite = ratio.filter(Number.isFinite);
    const report = {
      charts: charts.length, triangles: T, vertsIn: nv, vertsWelded: W.count, vertsOut: outPos.length / 3, seamVertsAdded: outPos.length / 3 - W.count, seams: seamEdges,
      efficiency: Math.round(uvArea * 1000) / 10, margin: pk.margin, uvPerMm: S, texelsPerMm: Math.round(S * size * 100) / 100,
      stretch: { mean: finite.length ? finite.reduce((s, v) => s + v, 0) / finite.length : 1, p99: pct(0.99), worst1PercentMean: ratio.slice(ratio.length - worstN).reduce((s, v) => s + v, 0) / worstN, max: ratio.length ? ratio[ratio.length - 1] : 1 },
      overlapFallbacks: fallbacks, chartOf: Int32Array.from(chartOf),
    };
    return { pos: oPos, idx: outIdx, uv: oUv, report };
  }
  function emptyReport() { return { charts: 0, triangles: 0, vertsIn: 0, vertsWelded: 0, vertsOut: 0, seamVertsAdded: 0, seams: 0, efficiency: 0, margin: 0, uvPerMm: 0, texelsPerMm: 0, stretch: { mean: 1, p99: 1, worst1PercentMean: 1, max: 1 }, overlapFallbacks: 0, chartOf: new Int32Array(0) }; }

  /** (u, v) of a point inside a triangle: uvTri = [[u0,v0],[u1,v1],[u2,v2]] (or 6 flat numbers), bary = [b0, b1, b2]. */
  function uvOfHit(uvTri, bary) {
    const t = Array.isArray(uvTri[0]) ? uvTri : [[uvTri[0], uvTri[1]], [uvTri[2], uvTri[3]], [uvTri[4], uvTri[5]]];
    return [t[0][0] * bary[0] + t[1][0] * bary[1] + t[2][0] * bary[2], t[0][1] * bary[0] + t[1][1] * bary[1] + t[2][1] * bary[2]];
  }
  /** Barycentric coordinates of point p (3D) in triangle a, b, c (3D, p taken to lie on its plane). */
  function baryOf(p, a, b, c) {
    const v0 = [b[0] - a[0], b[1] - a[1], b[2] - a[2]], v1 = [c[0] - a[0], c[1] - a[1], c[2] - a[2]], v2 = [p[0] - a[0], p[1] - a[1], p[2] - a[2]];
    const d00 = v3.dot(v0, v0), d01 = v3.dot(v0, v1), d11 = v3.dot(v1, v1), d20 = v3.dot(v2, v0), d21 = v3.dot(v2, v1), den = d00 * d11 - d01 * d01;
    if (Math.abs(den) < 1e-300) return [1, 0, 0];
    const bv = (d11 * d20 - d01 * d21) / den, bw = (d00 * d21 - d01 * d20) / den; return [1 - bv - bw, bv, bw];
  }

  // ---------------------------------------------------------------- dabs: [u, v, radiusUV, r, g, b, a, softness = 0.5, erase = 0]
  const MAX_DABS = 2000, MAX_CHUNKS = 400, MAX_TOTAL = 40000;
  function checkDabs(dabs) {
    if (!Array.isArray(dabs)) return "dabs must be a list";
    if (dabs.length > MAX_DABS) return `too many brush points in one stroke (max ${MAX_DABS})`;
    for (const d of dabs) {
      if (!Array.isArray(d) || d.length < 7 || d.length > 9 || d.some((v) => typeof v !== "number" || !Number.isFinite(v))) return "each dab is [u, v, radius, r, g, b, a] (and optionally softness, erase)";
      if (d[0] < 0 || d[0] > 1 || d[1] < 0 || d[1] > 1) return "a brush point is outside the texture picture (u and v must be 0..1)";
      if (!(d[2] > 0 && d[2] <= 1)) return "brush radius must be above 0 and at most 1";
      for (let k = 3; k < 7; k++) if (d[k] < 0 || d[k] > 1) return "colour and opacity values must be 0..1";
      if (d.length > 7 && (d[7] < 0 || d[7] > 1)) return "softness must be 0..1";
    }
    return null;
  }
  const dabsInside = (dabs) => checkDabs(dabs) === null;

  // ---------------------------------------------------------------- software raster (the same numbers in every browser and in Node)
  const hexToRgb = (h) => { const m = /^#?([0-9a-f]{6})$/i.exec(String(h || "")); if (!m) return [0.75, 0.75, 0.78]; const n = parseInt(m[1], 16); return [(n >> 16) / 255, ((n >> 8) & 255) / 255, (n & 255) / 255]; };
  const rgbHex = (c) => "#" + c.map((v) => Math.round(clamp(v, 0, 1) * 255).toString(16).padStart(2, "0")).join("");
  const newLayer = (size) => new Float32Array(size * size * 4); // premultiplied RGBA, 0..1
  /** Draws one dab into the layer; returns the changed pixel box [x0, y0, x1, y1] (inclusive) or null. */
  function stampDab(layer, size, d) {
    const cx = d[0] * size, cy = d[1] * size, rp = d[2] * size, a = d[6], hard = 1 - clamp(d.length > 7 ? d[7] : 0.5, 0, 1), erase = d.length > 8 && d[8] ? 1 : 0;
    const x0 = Math.max(0, Math.floor(cx - rp)), x1 = Math.min(size - 1, Math.ceil(cx + rp)), y0 = Math.max(0, Math.floor(cy - rp)), y1 = Math.min(size - 1, Math.ceil(cy + rp)); let hit = false;
    for (let y = y0; y <= y1; y++) for (let x = x0; x <= x1; x++) {
      const dx = (x + 0.5 - cx) / rp, dy = (y + 0.5 - cy) / rp, d2 = dx * dx + dy * dy; if (d2 >= 1) continue;
      const dist = Math.sqrt(d2); let w = 1; if (dist > hard) { const t = (1 - dist) / (1 - hard); w = t * t * (3 - 2 * t); }
      const al = a * w; if (al <= 0) continue; const k = 1 - al, i = (y * size + x) * 4; hit = true;
      if (erase) { layer[i] *= k; layer[i + 1] *= k; layer[i + 2] *= k; layer[i + 3] *= k; } else { layer[i] = layer[i] * k + d[3] * al; layer[i + 1] = layer[i + 1] * k + d[4] * al; layer[i + 2] = layer[i + 2] * k + d[5] * al; layer[i + 3] = layer[i + 3] * k + al; }
    }
    return hit ? [x0, y0, x1, y1] : null;
  }
  /** Base picture colour at pixel (x, y): { kind: "color", hex } or { kind: "checker" } (a 16×16 test grid whose dark squares change colour with u and v). */
  function baseAt(base, x, y, size, out) {
    if (!base || base.kind !== "checker") { const c = base && base.rgb ? base.rgb : hexToRgb(base && base.hex); out[0] = c[0]; out[1] = c[1]; out[2] = c[2]; return; }
    const u = (x + 0.5) / size, v = (y + 0.5) / size, cx = Math.floor(u * 16), cy = Math.floor(v * 16);
    if ((cx + cy) & 1) { out[0] = out[1] = out[2] = 0.93; } else { out[0] = 0.2 + 0.55 * (cx / 15); out[1] = 0.2 + 0.55 * (cy / 15); out[2] = 0.45; }
  }
  /** Layer over base → 8-bit RGBA in `out` (size*size*4), only the box [x0..x1] × [y0..y1] (default: everything). */
  function composite(layer, base, size, out, box) {
    const x0 = box ? box[0] : 0, y0 = box ? box[1] : 0, x1 = box ? box[2] : size - 1, y1 = box ? box[3] : size - 1, c = [0, 0, 0], flatBase = !base || base.kind !== "checker"; if (flatBase) baseAt(base, 0, 0, size, c);
    for (let y = y0; y <= y1; y++) for (let x = x0; x <= x1; x++) {
      const i = (y * size + x) * 4, la = layer[i + 3]; if (!flatBase) baseAt(base, x, y, size, c);
      out[i] = Math.round(clamp(layer[i] + c[0] * (1 - la), 0, 1) * 255); out[i + 1] = Math.round(clamp(layer[i + 1] + c[1] * (1 - la), 0, 1) * 255); out[i + 2] = Math.round(clamp(layer[i + 2] + c[2] * (1 - la), 0, 1) * 255); out[i + 3] = 255;
    }
  }
  /** The painted picture as raw RGBA pixels (size*size*4). Pure, no canvas: used by tests and as the single source of the picture. */
  function rasterize(dabs, size, base) { const L = newLayer(size), out = new Uint8ClampedArray(size * size * 4); for (const d of dabs) stampDab(L, size, d); composite(L, base, size, out); return out; }
  const hasCanvas = () => typeof document !== "undefined" && typeof document.createElement === "function";
  function pixelsToUrl(px, size) { if (!hasCanvas()) return null; const cv = document.createElement("canvas"); cv.width = cv.height = size; cv.getContext("2d").putImageData(new ImageData(px, size, size), 0, 0); return cv.toDataURL("image/png"); }
  /** The picture for p.map (a PNG data URL, drawn with flipY = false so row 0 is v = 0). Needs a browser canvas; returns null in Node. */
  function bakeTexture(dabs, size, base) { return hasCanvas() ? pixelsToUrl(rasterize(dabs, size, base), size) : null; }

  // ---------------------------------------------------------------- paint state per part: p.paint = { size, base, chunks: [dabs[], ...] }
  const flatDabs = (chunks) => { const o = []; for (const c of chunks) for (const d of c) o.push(d); return o; };
  const totalDabs = (chunks) => chunks.reduce((n, c) => n + c.length, 0);
  const CACHE = new WeakMap(), RECENT = []; // paint layers of the newest steps, so one more stroke costs one stamp, not a repaint of everything
  function layerFor(chunks, size) { // a private copy of the layer for these chunks
    const hit = CACHE.get(chunks); if (hit && hit.size === size) return Float32Array.from(hit.layer);
    const L = newLayer(size); for (const c of chunks) for (const d of c) stampDab(L, size, d); return L;
  }
  function remember(chunks, size, layer) { CACHE.set(chunks, { size, layer }); RECENT.push(chunks); const keep = size > 1024 ? 1 : 3; while (RECENT.length > keep) CACHE.delete(RECENT.shift()); }

  // ====================================================================== model operations (Node and browser)
  const OP_UNWRAP = "uv_unwrap", OP_PAINT = "uv_paint";
  const BAKE = { fn: null }; // (lets the repair tools redraw the test picture after they replace the UV map)
  if (C && C.registerOp) {
    const SIZES = [256, 512, 1024, 2048], pickSize = (v) => SIZES.reduce((b, s) => (Math.abs(s - (v || 1024)) < Math.abs(b - (v || 1024)) ? s : b), 1024);
    const bake = (p, ps) => { // writes the picture into p.map (browser); in Node there is no canvas, so the model keeps the recipe (p.paint) only
      const L = layerFor(ps.chunks, ps.size); remember(ps.chunks, ps.size, L);
      if (!hasCanvas()) { delete p.map; return; }
      const out = new Uint8ClampedArray(ps.size * ps.size * 4); composite(L, ps.base, ps.size, out); p.map = pixelsToUrl(out, ps.size);
    };
    BAKE.fn = bake;
    const goodUv = (p) => p.uv && p.uv.length === (p.pos.length / 3) * 2;
    C.registerOp(OP_UNWRAP, { doc: "Automatic UV unwrap of the target part: cuts it into flat charts packed into one square picture (seams copy vertices). margin = space between charts as a fraction of the picture (default 0.02), size = texture pixels 256/512/1024/2048, test = true shows a checker test picture.", args: { margin: "number", size: "number", test: "boolean" } }, (m, op, t) => {
      for (const p of t.parts) {
        const size = pickSize(op.size), r = unwrap(p.pos, p.idx, { margin: op.margin === undefined ? 0.02 : op.margin, size });
        p.pos = r.pos; p.idx = r.idx; C.dropPictures(p); p.uv = r.uv;
        const { chartOf, ...info } = r.report; p.uvInfo = info;
        p.paint = { size, base: op.test ? { kind: "checker" } : { kind: "color", hex: rgbHex(p.color) }, chunks: [] };
        if (op.test) bake(p, p.paint);
      }
      return m;
    }, true);
    C.registerOp(OP_PAINT, { doc: "Paint on the unwrapped target part. dabs = list of [u, v, radiusUV, r, g, b, a, softness?, erase?] (all 0..1, at most 2000). fill = colour (whole picture, removes earlier paint), checker = true shows the test picture, clear = true removes all paint.", args: { fill: "string", checker: "boolean", clear: "boolean" } }, (m, op, t) => {
      for (const p of t.parts) {
        if (!goodUv(p)) throw new Error(`"${p.name}" has no UV map yet — use UV unwrap first.`);
        const old = p.paint || { size: 1024, base: { kind: "color", hex: rgbHex(p.color) }, chunks: [] };
        let base = old.base, chunks = old.chunks;
        if (op.checker) base = { kind: "checker" };
        if (op.fill) { base = { kind: "color", hex: rgbHex(C.colorOf(op.fill) || [0.75, 0.75, 0.78]) }; chunks = []; }
        if (op.clear) chunks = [];
        if (Array.isArray(op.dabs) && op.dabs.length) chunks = chunks.concat([op.dabs.map((d) => d.slice())]);
        else if (chunks === old.chunks) chunks = chunks.slice(); // new identity, same content
        p.paint = { size: old.size, base, chunks };
        bake(p, p.paint);
      }
      return m;
    }, true);
    C.EXTRA_CHECK = C.EXTRA_CHECK || {};
    C.EXTRA_CHECK[OP_UNWRAP] = (op, model) => {
      if (op.margin !== undefined && !(op.margin >= 0 && op.margin <= 0.2)) return "uv_unwrap.margin must be 0 to 0.2 (a fraction of the picture)";
      if (op.size !== undefined && !(op.size >= 64 && op.size <= 4096)) return "uv_unwrap.size must be a texture size in pixels (256, 512, 1024 or 2048)";
      return null;
    };
    C.EXTRA_CHECK[OP_PAINT] = (op, model) => {
      if (op.fill !== undefined && !C.colorOf(op.fill)) return `unknown colour "${op.fill}" — use hex like #ff0000`;
      if (op.dabs === undefined && !op.fill && !op.checker && !op.clear) return "uv_paint needs dabs, fill, checker or clear";
      if (op.dabs !== undefined) { const e = checkDabs(op.dabs); if (e) return e; if (!op.dabs.length && !op.fill && !op.checker && !op.clear) return "uv_paint needs at least one dab"; }
      if (model) { try { for (const p of C.resolveTarget(model, op.target).parts) { if (!goodUv(p)) return `"${p.name}" has no UV map yet — use UV unwrap first.`; const have = p.paint ? p.paint.chunks : []; if (op.dabs && (have.length >= MAX_CHUNKS || totalDabs(have) + op.dabs.length > MAX_TOTAL)) return "this texture has too many brush strokes — use Fill or Clear paint first"; } } catch (e) { return e.message; } }
      return null;
    };
  }

  // ====================================================================== browser: panel and painting
  const exported = { bakePart: (p, ps) => { if (BAKE.fn) BAKE.fn(p, ps); }, unwrap, packRects, uvOfHit, baryOf, dabsInside, checkDabs, trisOverlap, anyOverlap, weldIds, stampDab, composite, rasterize, bakeTexture, newLayer, baseAt, hexToRgb, rgbHex, MAX_DABS };
  if (typeof module !== "undefined" && module.exports) module.exports = exported;
  root.SyokMesh3DUv = exported;

  if (typeof window !== "undefined" && typeof document !== "undefined" && root.SyokMesh3DExt) {
    const PAINT = { on: false, color: "#7C3AED", size: 30, soft: 50, opacity: 100, erase: false, stroke: null, live: null };
    let panel = null, timer = 0, ctxRef = null, apiRef = null;
    const radiusUv = () => 0.004 + (PAINT.size / 100) * 0.12;
    const A = () => apiRef;
    const partNow = () => { const a = A(); return a && a.S.hist && a.S.selected ? a.S.hist.model.parts.find((p) => p.name === a.S.selected) || null : null; };

    function pick(e) { // → { part, u, v, mesh } or null
      const a = A(); if (!a || !a.V || !a.V.renderer || !a.V.camera || !a.T) return null; const t = a.T(); if (!t) return null;
      const el = a.V.renderer.domElement, rect = el.getBoundingClientRect(), ndc = new t.Vector2(((e.clientX - rect.left) / rect.width) * 2 - 1, -((e.clientY - rect.top) / rect.height) * 2 + 1);
      const rc = new t.Raycaster(); rc.setFromCamera(ndc, a.V.camera); const hit = rc.intersectObjects(a.V.meshes, false)[0]; if (!hit || !hit.face) return null;
      const g = hit.object.geometry, uvA = g.getAttribute("uv"), pA = g.getAttribute("position"); if (!uvA) return null;
      const lp = hit.object.worldToLocal(hit.point.clone()), P = (i) => [pA.getX(i), pA.getY(i), pA.getZ(i)], f = hit.face;
      const b = baryOf([lp.x, lp.y, lp.z], P(f.a), P(f.b), P(f.c)), uv = uvOfHit([[uvA.getX(f.a), uvA.getY(f.a)], [uvA.getX(f.b), uvA.getY(f.b)], [uvA.getX(f.c), uvA.getY(f.c)]], b);
      return { part: hit.object.userData.part, u: clamp(uv[0], 0, 1), v: clamp(uv[1], 0, 1), mesh: hit.object };
    }
    function liveBegin(hit) {
      const a = A(), p = a.S.hist.model.parts.find((q) => q.name === hit.part); if (!p || !p.uv) return false;
      const ps = p.paint || { size: 1024, base: { kind: "color", hex: rgbHex(p.color) }, chunks: [] }, size = ps.size, cv = document.createElement("canvas"); cv.width = cv.height = size;
      const L = layerFor(ps.chunks, size), px = new Uint8ClampedArray(size * size * 4); composite(L, ps.base, size, px); const img = new ImageData(px, size, size), cx = cv.getContext("2d"); cx.putImageData(img, 0, 0);
      const t = a.T(), tex = new t.CanvasTexture(cv); tex.colorSpace = t.SRGBColorSpace; tex.flipY = false;
      hit.mesh.material.map = tex; hit.mesh.material.color.set(0xffffff); hit.mesh.material.needsUpdate = true;
      PAINT.live = { part: hit.part, size, base: ps.base, L, px, img, cx, tex, mesh: hit.mesh }; return true;
    }
    function dab(u, v) {
      const lv = PAINT.live, c = hexToRgb(PAINT.color), d = [Math.round(u * 1e5) / 1e5, Math.round(v * 1e5) / 1e5, Math.round(radiusUv() * 1e5) / 1e5, Math.round(c[0] * 1e3) / 1e3, Math.round(c[1] * 1e3) / 1e3, Math.round(c[2] * 1e3) / 1e3, Math.round(clamp(PAINT.opacity / 100, 0.01, 1) * 1e3) / 1e3, PAINT.soft / 100, PAINT.erase ? 1 : 0];
      PAINT.stroke.dabs.push(d); PAINT.stroke.last = [u, v];
      const box = stampDab(lv.L, lv.size, d); if (!box) return;
      composite(lv.L, lv.base, lv.size, lv.px, box); lv.cx.putImageData(lv.img, 0, 0, box[0], box[1], box[2] - box[0] + 1, box[3] - box[1] + 1); lv.tex.needsUpdate = true; A().V.dirty = true;
    }
    function commit() {
      const s = PAINT.stroke; PAINT.stroke = null; const lv = PAINT.live; PAINT.live = null; if (lv && lv.tex) lv.tex.dispose();
      if (!s || !s.dabs.length) return;
      ctxRef.run([{ op: OP_PAINT, target: { part: s.part }, dabs: s.dabs }], "Painted a stroke on " + s.part + ".");
    }
    function onDown(e) {
      if (!PAINT.on || e.button !== 0 || !A() || !A().S.hist) return; const hit = pick(e); if (!hit) return;
      const p = A().S.hist.model.parts.find((q) => q.name === hit.part); if (!p || !p.uv) { A().setNote("This part has no UV map yet. Press “Unwrap” in the paint panel first.", "err"); e.stopImmediatePropagation(); return; }
      e.stopImmediatePropagation(); e.preventDefault(); try { e.target.setPointerCapture(e.pointerId); } catch { /* fine */ }
      if (A().V.controls) A().V.controls.enabled = false;
      if (!liveBegin(hit)) return; PAINT.stroke = { part: hit.part, dabs: [], last: null }; dab(hit.u, hit.v);
    }
    function onMove(e) {
      const s = PAINT.stroke; if (!s) return; e.stopImmediatePropagation(); const hit = pick(e); if (!hit || hit.part !== s.part) { s.last = null; return; }
      const r = radiusUv(), l = s.last;
      if (l && Math.hypot(hit.u - l[0], hit.v - l[1]) < r * 6) { // same chart: fill in the gap so a fast stroke is smooth; a jump across a seam is not joined
        const dist = Math.hypot(hit.u - l[0], hit.v - l[1]), step = r * 0.3, n = Math.floor(dist / step);
        for (let i = 1; i <= n; i++) { dab(l[0] + ((hit.u - l[0]) * i) / n, l[1] + ((hit.v - l[1]) * i) / n); if (s.dabs.length >= MAX_DABS) break; }
      } else if (!l || Math.hypot(hit.u - l[0], hit.v - l[1]) >= r * 0.3) dab(hit.u, hit.v);
      if (s.dabs.length >= MAX_DABS - 40) { const part = s.part; commit(); const h2 = pick(e); if (h2 && h2.part === part && liveBegin(h2)) { PAINT.stroke = { part, dabs: [], last: null }; dab(h2.u, h2.v); } }
    }
    function onUp(e) { if (!PAINT.stroke) return; e.stopImmediatePropagation(); if (A().V.controls) A().V.controls.enabled = true; commit(); }
    function swallowClick(e) { if (PAINT.on && (PAINT.stroke || pick(e))) e.stopImmediatePropagation(); }
    function install(a) {
      const el = a.V.renderer && a.V.renderer.domElement; if (!el || el.dataset.syokUv) return; el.dataset.syokUv = "1";
      el.addEventListener("pointerdown", onDown, true); el.addEventListener("pointermove", onMove, true); el.addEventListener("pointerup", onUp, true); el.addEventListener("pointercancel", onUp, true); el.addEventListener("click", swallowClick, true);
    }

    const CSS = `.syokuv{position:fixed;right:14px;bottom:14px;z-index:9999;width:300px;max-height:86vh;overflow:auto;background:#0e0a1c;color:#e9e6f5;border:1px solid #3b2f6b;border-radius:12px;box-shadow:0 10px 40px #000a;font:13px/1.4 system-ui,sans-serif;padding:10px 12px}
.syokuv,.syokuv *{font-size:13px!important}.syokuv h3{font-size:13.5px!important}
.syokuv h3{margin:0 0 6px;display:flex;justify-content:space-between;align-items:center}.syokuv h4{margin:10px 0 4px;color:#b9a9ff}
.syokuv label{display:flex;align-items:center;gap:6px;margin:3px 0}.syokuv label span{flex:0 0 88px}.syokuv input[type=range]{flex:1;min-width:0}
.syokuv select,.syokuv input[type=color]{background:#07050E;color:#e9e6f5;border:1px solid #3b2f6b;border-radius:6px}
.syokuv button{background:linear-gradient(135deg,#7C3AED,#6366F1);color:#fff;border:0;border-radius:8px;padding:5px 10px;cursor:pointer;margin:2px 3px 2px 0}.syokuv button.alt{background:#241b45}.syokuv button.on{outline:2px solid #fff}
.syokuv .note{color:#a9a3c4;margin:4px 0}.syokuv canvas{width:100%;height:auto;background:#07050E;border:1px solid #2a2150;border-radius:6px;display:block;margin-top:4px}`;
    function drawPreview(cv, p) {
      const c = cv.getContext("2d"), W = cv.width; c.fillStyle = "#07050E"; c.fillRect(0, 0, W, W);
      if (!p || !p.uv || !p.idx) return; c.strokeStyle = "#8b7bff"; c.lineWidth = 1; c.beginPath();
      for (let t = 0; t < p.idx.length; t += 3) { const q = [0, 1, 2].map((k) => [p.uv[p.idx[t + k] * 2] * W, p.uv[p.idx[t + k] * 2 + 1] * W]); c.moveTo(q[0][0], q[0][1]); c.lineTo(q[1][0], q[1][1]); c.lineTo(q[2][0], q[2][1]); c.closePath(); }
      c.stroke();
    }
    function refresh() {
      if (!panel) return; const p = partNow(), q = (s) => panel.querySelector(s), info = q("#uvInfo"), nm = q("#uvPart");
      nm.textContent = p ? p.name : "(tap a part in the 3D view)";
      if (p && p.uvInfo && p.uv) { const r = p.uvInfo; info.textContent = `${r.charts} charts · ${r.seams} seam edges · packing ${r.efficiency}% · stretch: average ${r.stretch.mean.toFixed(2)}×, worst 1% ${r.stretch.p99.toFixed(2)}×, max ${r.stretch.max.toFixed(2)}× (1× = perfect) · ${r.texelsPerMm} pixels per mm`; }
      else info.textContent = p && p.uv ? "This part has a UV map (not made here)." : "Not unwrapped yet.";
      drawPreview(q("#uvPrev"), p); const bt = q("#uvMode"); bt.textContent = PAINT.on ? "🖌 Painting is ON — click to stop" : "🖌 Start painting on the model"; bt.classList.toggle("on", PAINT.on);
    }
    function close() { PAINT.on = false; clearInterval(timer); if (panel) panel.remove(); panel = null; document.removeEventListener("keydown", onKey, true); if (A() && A().V && A().V.controls) A().V.controls.enabled = true; }
    function onKey(e) { if (e.key === "Escape") { e.stopPropagation(); close(); } }
    function open(a, ctx) {
      apiRef = a; ctxRef = ctx; if (panel) { refresh(); return; } install(a);
      if (!document.getElementById("syokuvCss")) { const st = document.createElement("style"); st.id = "syokuvCss"; st.textContent = CSS; document.head.appendChild(st); }
      panel = document.createElement("div"); panel.className = "syokuv"; panel.setAttribute("role", "dialog"); panel.setAttribute("aria-label", "UV unwrap and paint");
      panel.innerHTML = `<h3>🎨 UV unwrap and paint <button class="alt" id="uvClose" title="Close (Esc)">✕</button></h3>
<p class="note">Part: <b id="uvPart"></b></p>
<h4>1 · Unwrap</h4>
<p class="note">Flattens the part's surface into a square picture so you can paint on it.</p>
<label><span>Gap</span><select id="uvMargin"><option value="0.01">small</option><option value="0.02" selected>normal</option><option value="0.04">large</option></select></label>
<label><span>Picture size</span><select id="uvSize"><option>512</option><option selected>1024</option><option>2048</option></select></label>
<button type="button" id="uvGo">Unwrap this part</button><p class="note" id="uvInfo"></p><canvas id="uvPrev" width="256" height="256" aria-label="Layout of the flattened pieces"></canvas>
<h4>2 · Paint</h4>
<button type="button" id="uvMode">🖌 Start painting on the model</button>
<label><span>Colour</span><input type="color" id="uvCol" value="${PAINT.color}"></label>
<label><span>Brush size</span><input type="range" id="uvSz" min="1" max="100" value="${PAINT.size}"></label>
<label><span>Softness</span><input type="range" id="uvSoft" min="0" max="100" value="${PAINT.soft}"></label>
<label><span>Opacity</span><input type="range" id="uvOp" min="1" max="100" value="${PAINT.opacity}"></label>
<label><span>Eraser</span><input type="checkbox" id="uvEr"></label>
<div><button type="button" class="alt" id="uvFill">Fill everything with this colour</button><button type="button" class="alt" id="uvChk">Show test grid</button><button type="button" class="alt" id="uvClr">Remove all paint</button></div>
<p class="note">While painting is on, dragging on the model paints instead of turning the view. Undo (Ctrl+Z) takes back one stroke. Editing the shape afterwards (sculpt, colour) removes the texture.</p>`;
      document.body.appendChild(panel); const q = (s) => panel.querySelector(s);
      q("#uvClose").onclick = close;
      q("#uvGo").onclick = () => { const b = ctxRef.needSel("Tap the part you want to unwrap in the 3D view first."); if (!b) return; ctxRef.run([{ op: OP_UNWRAP, target: ctxRef.tgt(), margin: Number(q("#uvMargin").value), size: Number(q("#uvSize").value), test: true }], "Unwrapped " + b.S.selected + " (test grid shown)."); refresh(); };
      q("#uvMode").onclick = () => { const b = ctxRef.needSel("Tap the part you want to paint in the 3D view first."); if (!b) return; PAINT.on = !PAINT.on; install(b); refresh(); };
      q("#uvCol").oninput = (e) => { PAINT.color = e.target.value; }; q("#uvSz").oninput = (e) => { PAINT.size = +e.target.value; }; q("#uvSoft").oninput = (e) => { PAINT.soft = +e.target.value; }; q("#uvOp").oninput = (e) => { PAINT.opacity = +e.target.value; }; q("#uvEr").onchange = (e) => { PAINT.erase = e.target.checked; };
      const need = () => { const b = ctxRef.needSel("Tap a part in the 3D view first."); const p = partNow(); if (b && p && !p.uv) { b.setNote("Unwrap this part first (step 1).", "err"); return null; } return b && p ? b : null; };
      q("#uvFill").onclick = () => { if (need()) { ctxRef.run([{ op: OP_PAINT, target: ctxRef.tgt(), fill: PAINT.color }], "Filled the picture with one colour."); refresh(); } };
      q("#uvChk").onclick = () => { if (need()) { ctxRef.run([{ op: OP_PAINT, target: ctxRef.tgt(), checker: true }], "Showing the test grid."); refresh(); } };
      q("#uvClr").onclick = () => { if (need()) { ctxRef.run([{ op: OP_PAINT, target: ctxRef.tgt(), clear: true }], "Removed all paint."); refresh(); } };
      document.addEventListener("keydown", onKey, true); timer = setInterval(refresh, 700); refresh();
    }
    root.SyokMesh3DExt.add({ id: "uv-paint", menu: "Tools", label: "🎨 UV unwrap and paint…", run(api, ctx) { open(api, ctx); } });
    exported._ui = { open, close, PAINT };
  }
})(typeof window !== "undefined" ? window : globalThis);
