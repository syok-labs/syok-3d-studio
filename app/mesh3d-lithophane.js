/*
 * Syok AI — 🧊 3D Studio: "🖼 Lithophane (photo to 3D print)…" under the Add menu.
 * Written for this studio, MIT licence. Clean-room: no code from other products.
 *
 * A lithophane is a thin plate whose thickness follows a picture: bright parts are thin (light shines through), dark parts are thick.
 * Lit from behind it shows the picture. This file turns a picture into one closed, watertight solid you can print.
 *
 *   refuseImage(rgba, w, h)        why a picture cannot be used (plain words) or null
 *   settingsProblem(opts)          why the settings cannot be used (plain words) or null; withDefaults(opts) fills the blanks
 *   gridSize(w, h, detail)         how many grid points across and up
 *   greyGrid(rgba, w, h, nx, ny)   luminance → brightness 0..1 per grid point, by AREA AVERAGING (every source pixel counts, none skipped)
 *   thicknessGrid(grey, opts)      brightness → millimetres of plastic (bright = thin), with invert and gamma
 *   buildMeshFor(thick, nx, ny, heightMm, opts) the solid: top height-field, flat bottom, side walls, optional frame, flat or curved (cylinder)
 *   analyse(pos, idx)              independent checks: open edges, edges shared wrongly, duplicate points, volume, area
 *   makeLithophane(rgba,w,h,opts)  all of the above → { pos, idx, stats }
 *   op lithophane_apply            data-carrying op (the finished geometry as base64): ONE undo step, replays with no recalculation
 *
 * Picture → pure arrays: the pure part needs only a plain RGBA array (Uint8ClampedArray, width, height), so tests run in Node.
 * Units are millimetres, y up. The picture stands upright: width along x, height along y, thickness along z (flat back at z = 0).
 * Honest limits (also shown to the user): very large pictures are downsized; a lithophane needs white light behind it and a
 * light-coloured print material; the picture is used on this computer only, nothing is uploaded; pictures over 30 megapixels are refused.
 */
(function (root) {
  "use strict";
  const C = root.SyokMesh3DCore || (typeof require !== "undefined" ? (function () { try { return require("./mesh3d-core.js"); } catch (e) { return null; } })() : null);
  const OP = "lithophane_apply";
  const LIMITS = { MAX_PIXELS: 30e6, MAX_FILE_BYTES: 100 * 1048576, DETAIL_MIN: 100, DETAIL_MAX: 500, WIDTH_MIN: 10, WIDTH_MAX: 400, THIN_MIN: 0.2, THICK_MAX: 20, BORDER_MAX: 50, GAMMA_MIN: 0.3, GAMMA_MAX: 3, MAX_ASPECT: 10, MAX_ARC_DEG: 330, MAX_POINTS_IN_OP: 700000, MAX_TRIS_IN_OP: 1500000, FRAME_EXTRA_MM: 0.4 };
  const DEFAULTS = { widthMm: 100, thinMm: 0.8, thickMm: 3.2, detail: 300, borderMm: 0, gamma: 1, invert: false, shape: "flat", radiusMm: 60 };
  const isNum = (v) => typeof v === "number" && Number.isFinite(v);
  const fmt = (n) => Math.round(n).toLocaleString("en-US");

  // ---------------------------------------------------------------- base64 for typed arrays (same idea as the other data-carrying ops)
  function toB64(u8) {
    if (typeof Buffer !== "undefined") return Buffer.from(u8.buffer, u8.byteOffset, u8.byteLength).toString("base64");
    let s = ""; for (let i = 0; i < u8.length; i += 0x8000) s += String.fromCharCode.apply(null, u8.subarray(i, i + 0x8000)); return btoa(s);
  }
  function fromB64(str) {
    if (typeof str !== "string" || /[^A-Za-z0-9+/=]/.test(str)) throw new Error("lithophane_apply: a data field is not valid base64.");
    if (typeof Buffer !== "undefined") { const b = Buffer.from(str, "base64"); return new Uint8Array(b.buffer.slice(b.byteOffset, b.byteOffset + b.byteLength)); }
    const s = atob(str), u = new Uint8Array(s.length); for (let i = 0; i < s.length; i++) u[i] = s.charCodeAt(i); return u;
  }
  const enc = (a) => toB64(new Uint8Array(a.buffer.slice(a.byteOffset, a.byteOffset + a.byteLength)));
  const decF32 = (s) => { const u = fromB64(s); if (u.length % 4) throw new Error("lithophane_apply: bad data length."); return new Float32Array(u.buffer, u.byteOffset, u.length / 4); };
  const decU32 = (s) => { const u = fromB64(s); if (u.length % 4) throw new Error("lithophane_apply: bad data length."); return new Uint32Array(u.buffer, u.byteOffset, u.length / 4); };

  // ---------------------------------------------------------------- refusing bad input, in plain words
  /** Pictures that cannot be used. `rgba` may be omitted when only the size is known. */
  function refuseImage(rgba, w, h) {
    if (!Number.isInteger(w) || !Number.isInteger(h) || w < 1 || h < 1) return "The picture has no size.";
    if (w * h > LIMITS.MAX_PIXELS) return "This picture is " + (w * h / 1e6).toFixed(1) + " megapixels. Pictures over 30 megapixels are refused; make it smaller first.";
    if (w < 2 || h < 2) return "The picture is only " + w + " × " + h + " pixels. A lithophane needs at least 2 × 2 pixels (a real photo is much better).";
    if (Math.max(w, h) / Math.min(w, h) > LIMITS.MAX_ASPECT) return "The picture is too long and thin (more than " + LIMITS.MAX_ASPECT + " to 1). Crop it first.";
    if (rgba !== undefined && (!rgba || typeof rgba.length !== "number" || rgba.length !== w * h * 4)) return "The picture data does not match its size.";
    return null;
  }
  function withDefaults(o) { const r = Object.assign({}, DEFAULTS); if (o) for (const k of Object.keys(DEFAULTS)) if (o[k] !== undefined) r[k] = o[k]; return r; }
  /** Settings that cannot be used (plain words), or null. */
  function settingsProblem(o) {
    const s = withDefaults(o), L = LIMITS;
    for (const k of ["widthMm", "thinMm", "thickMm", "detail", "borderMm", "gamma", "radiusMm"]) if (!isNum(s[k])) return "The setting “" + k + "” is not a number.";
    if (s.widthMm < L.WIDTH_MIN || s.widthMm > L.WIDTH_MAX) return "Width must be between " + L.WIDTH_MIN + " and " + L.WIDTH_MAX + " mm.";
    if (s.thinMm < L.THIN_MIN) return "The thinnest part must be at least " + L.THIN_MIN + " mm (thinner cannot be printed).";
    if (s.thickMm > L.THICK_MAX) return "The thickest part must be at most " + L.THICK_MAX + " mm.";
    if (s.thickMm < s.thinMm + 0.1) return "The thickest part must be at least 0.1 mm thicker than the thinnest part.";
    if (!Number.isInteger(s.detail) || s.detail < L.DETAIL_MIN || s.detail > L.DETAIL_MAX) return "Detail must be a whole number from " + L.DETAIL_MIN + " to " + L.DETAIL_MAX + ".";
    if (s.borderMm < 0 || s.borderMm > L.BORDER_MAX) return "The frame width must be from 0 to " + L.BORDER_MAX + " mm (0 = no frame).";
    if (s.gamma < L.GAMMA_MIN || s.gamma > L.GAMMA_MAX) return "The contrast curve (gamma) must be from " + L.GAMMA_MIN + " to " + L.GAMMA_MAX + ".";
    if (typeof s.invert !== "boolean") return "“Invert” must be on or off.";
    if (s.shape !== "flat" && s.shape !== "curved") return "The shape must be flat or curved.";
    if (s.shape === "curved") {
      const total = s.widthMm + 2 * s.borderMm;
      if (!(s.radiusMm >= 5)) return "The curve radius must be at least 5 mm.";
      if (total / s.radiusMm > (L.MAX_ARC_DEG * Math.PI) / 180) return "That curve would wrap more than " + L.MAX_ARC_DEG + "° around. Use a radius of at least " + (total / ((L.MAX_ARC_DEG * Math.PI) / 180)).toFixed(1) + " mm for this width.";
    }
    return null;
  }

  // ---------------------------------------------------------------- picture → grid of brightness
  /** Grid points across (nx) and up (ny). `detail` points along the longer side (never more than the picture has pixels). */
  function gridSize(w, h, detail) {
    const long = Math.max(2, Math.min(detail, Math.max(w, h)));
    let nx, ny;
    if (w >= h) { nx = long; ny = Math.max(2, Math.round(((nx - 1) * h) / w) + 1); } else { ny = long; nx = Math.max(2, Math.round(((ny - 1) * w) / h) + 1); }
    return { nx, ny };
  }
  /**
   * Brightness (0 = black, 1 = white) at nx × ny grid points, row 0 = the BOTTOM of the picture.
   * Luminance weights 0.2126 / 0.7152 / 0.0722; transparent pixels count as white. Each grid point averages the whole box of source
   * pixels around it (fractions of pixels at the box edges count fractionally): every source pixel contributes, none is skipped.
   */
  function greyGrid(rgba, w, h, nx, ny) {
    const bad = refuseImage(rgba, w, h); if (bad) throw new Error(bad);
    const tmp = new Float64Array(h * nx), P = new Float64Array(w + 1), pw = w / (nx - 1);
    const F = (p, x, n) => { if (x >= n) return p[n]; const k = Math.floor(x); return p[k] + (x - k) * (p[k + 1] - p[k]); };
    for (let y = 0; y < h; y++) {
      let acc = 0; P[0] = 0;
      for (let x = 0; x < w; x++) {
        const o = (y * w + x) * 4, a = rgba[o + 3] / 255, r = rgba[o] * a + 255 * (1 - a), g = rgba[o + 1] * a + 255 * (1 - a), b = rgba[o + 2] * a + 255 * (1 - a);
        acc += (0.2126 * r + 0.7152 * g + 0.0722 * b) / 255; P[x + 1] = acc;
      }
      for (let i = 0; i < nx; i++) { const x0 = Math.max(0, (i - 0.5) * pw), x1 = Math.min(w, (i + 0.5) * pw); tmp[y * nx + i] = (F(P, x1, w) - F(P, x0, w)) / (x1 - x0); }
    }
    const out = new Float32Array(nx * ny), Q = new Float64Array(h + 1), ph = h / (ny - 1);
    for (let i = 0; i < nx; i++) {
      Q[0] = 0; for (let y = 0; y < h; y++) Q[y + 1] = Q[y] + tmp[y * nx + i];
      for (let j = 0; j < ny; j++) { const yc = (ny - 1 - j) * ph, y0 = Math.max(0, yc - 0.5 * ph), y1 = Math.min(h, yc + 0.5 * ph); out[j * nx + i] = Math.min(1, Math.max(0, (F(Q, y1, h) - F(Q, y0, h)) / (y1 - y0))); }
    }
    return out;
  }
  /** Brightness → thickness in mm. Invert first, then gamma (b^gamma), then white = thinnest, black = thickest. */
  function thicknessGrid(grey, o) {
    const s = withDefaults(o), out = new Float32Array(grey.length), span = s.thickMm - s.thinMm;
    for (let k = 0; k < grey.length; k++) { let b = s.invert ? 1 - grey[k] : grey[k]; b = Math.pow(Math.min(1, Math.max(0, b)), s.gamma); out[k] = s.thickMm - span * b; }
    return out;
  }

  // ---------------------------------------------------------------- the solid
  const subset = (n, k) => { const r = []; for (let i = 0; i < n - 1; i += k) r.push(i); r.push(n - 1); return r; };
  /**
   * thick: nx × ny thicknesses of the PICTURE (row 0 = bottom); heightMm = the picture's height. opts: widthMm, borderMm, shape, radiusMm (+ thinMm/thickMm for the frame).
   * Layout: x centred on 0 (picture + frame), y from 0 up, thickness along +z (flat) or outwards (curved: the flat back is the INNER face,
   * radius radiusMm, which keeps its area = width × height; the picture wraps around the y axis).
   * Order of triangles: top surface, then bottom, then side walls (meta.counts). Every edge is used by exactly two triangles, running
   * opposite ways; no two points share a place.
   */
  function buildMeshFor(thick, nx, ny, heightMm, o) {
    const s = withDefaults(o), W = s.widthMm, Hp = heightMm, b = s.borderMm, curved = s.shape === "curved", R = s.radiusMm;
    if (thick.length !== nx * ny || nx < 2 || ny < 2) throw new Error("buildMesh: the thickness grid does not match its size.");
    const px = W / (nx - 1), py = Hp / (ny - 1), tF = s.thickMm + LIMITS.FRAME_EXTRA_MM;
    // lines of the grid: the picture's own lines plus (when there is a frame) one or two extra lines on each side
    const axis = (n, pitch, len) => {
      const pic = []; for (let i = 0; i < n; i++) pic.push(i * pitch);
      if (!(b > 0)) return { v: pic, lo: 0, hi: 0, off: 0 };
      const lo = b > 1.5 * pitch ? [-b, -pitch] : [-b], hi = b > 1.5 * pitch ? [len + pitch, len + b] : [len + b];
      return { v: lo.concat(pic, hi), lo: lo.length, hi: hi.length, off: lo.length };
    };
    const ax = axis(nx, px, W), ay = axis(ny, py, Hp), xsRaw = ax.v, ysRaw = ay.v, NX = xsRaw.length, NY = ysRaw.length;
    const x0 = xsRaw[0], Wt = xsRaw[NX - 1] - x0, y0 = ysRaw[0];
    const xs = xsRaw.map((v) => v - x0 - Wt / 2), ys = ysRaw.map((v) => v - y0); // x centred on 0, y from 0
    const T = new Float32Array(NX * NY);
    for (let j = 0; j < NY; j++) for (let i = 0; i < NX; i++) { const pi = i - ax.off, pj = j - ay.off; T[j * NX + i] = pi >= 0 && pi < nx && pj >= 0 && pj < ny ? thick[pj * nx + pi] : tF; }
    const place = (x, y, t, out, o3) => { if (curved) { const th = x / R, r = R + t; out[o3] = r * Math.sin(th); out[o3 + 1] = y; out[o3 + 2] = r * Math.cos(th) - R; } else { out[o3] = x; out[o3 + 1] = y; out[o3 + 2] = t; } };
    // bottom grid: a coarse subset of the lines (the flat back needs few points; the curved back needs enough to follow the curve)
    const pitch = Math.max(px, py), kStraight = Math.max(1, Math.round(6 / pitch)), kx = curved ? Math.max(1, Math.min(kStraight, Math.floor((0.02 * R) / px))) : kStraight, ky = kStraight;
    const cb = subset(NX, kx), rb = subset(NY, ky), NXb = cb.length, NYb = rb.length, nTop = NX * NY, nPts = nTop + NXb * NYb;
    const pos = new Float32Array(nPts * 3);
    for (let j = 0; j < NY; j++) for (let i = 0; i < NX; i++) place(xs[i], ys[j], T[j * NX + i], pos, (j * NX + i) * 3);
    for (let j = 0; j < NYb; j++) for (let i = 0; i < NXb; i++) place(xs[cb[i]], ys[rb[j]], 0, pos, (nTop + j * NXb + i) * 3);
    const topCells = (NX - 1) * (NY - 1), botCells = (NXb - 1) * (NYb - 1);
    const tri = []; const push = (a, b2, c) => { tri.push(a, b2, c); };
    for (let j = 0; j < NY - 1; j++) for (let i = 0; i < NX - 1; i++) { const a = j * NX + i, b2 = a + 1, c = a + NX + 1, d = a + NX; push(a, b2, c); push(a, c, d); }
    const nT = tri.length / 3;
    for (let j = 0; j < NYb - 1; j++) for (let i = 0; i < NXb - 1; i++) { const a = nTop + j * NXb + i, b2 = a + 1, c = a + NXb + 1, d = a + NXb; push(a, c, b2); push(a, d, c); }
    const nB = tri.length / 3 - nT;
    // side walls: walk the edge of the top surface and of the bottom in the same (counter-clockwise) direction and join them with a strip
    const sides = [
      { t: Array.from({ length: NX }, (_, i) => i), tc: xs.slice(), b: Array.from({ length: NXb }, (_, i) => nTop + i), bc: cb.map((i) => xs[i]) },
      { t: Array.from({ length: NY }, (_, j) => j * NX + NX - 1), tc: ys.slice(), b: Array.from({ length: NYb }, (_, j) => nTop + j * NXb + NXb - 1), bc: rb.map((j) => ys[j]) },
      { t: Array.from({ length: NX }, (_, k) => (NY - 1) * NX + NX - 1 - k), tc: xs.slice().reverse(), b: Array.from({ length: NXb }, (_, k) => nTop + (NYb - 1) * NXb + NXb - 1 - k), bc: cb.map((i) => xs[i]).reverse() },
      { t: Array.from({ length: NY }, (_, k) => (NY - 1 - k) * NX), tc: ys.slice().reverse(), b: Array.from({ length: NYb }, (_, k) => nTop + (NYb - 1 - k) * NXb), bc: rb.map((j) => ys[j]).reverse() },
    ];
    for (const sd of sides) {
      const tn = sd.t.length, bn = sd.b.length, c0 = sd.tc[0], c1 = sd.tc[tn - 1], tp = sd.tc.map((v) => (v - c0) / (c1 - c0)), bp = sd.bc.map((v) => (v - c0) / (c1 - c0));
      let i = 0, j = 0;
      while (i < tn - 1 || j < bn - 1) {
        if (j === bn - 1 || (i < tn - 1 && tp[i + 1] <= bp[j + 1])) { push(sd.t[i + 1], sd.t[i], sd.b[j]); i++; } else { push(sd.t[i], sd.b[j], sd.b[j + 1]); j++; }
      }
    }
    const idx = Uint32Array.from(tri);
    return { pos, idx, meta: { NX, NY, NXb, NYb, topCells, botCells, counts: { top: nT, bottom: nB, walls: idx.length / 3 - nT - nB }, totalWidthMm: Wt, totalHeightMm: ys[NY - 1], pitchXMm: px, pitchYMm: py, frameThicknessMm: b > 0 ? tF : 0 } };
  }

  // ---------------------------------------------------------------- independent checks of a finished mesh
  /** Counts edges (each must be used twice, once each way), duplicate points, volume (mm³), surface area (mm²). */
  function analyse(pos, idx, range) {
    const nv = pos.length / 3, nt = idx.length / 3, edges = new Map(); let badIndex = 0, degenerate = 0, vol = 0, area = 0;
    const from = range ? range[0] : 0, to = range ? range[1] : nt;
    for (let t = 0; t < nt; t++) {
      const a = idx[t * 3], b = idx[t * 3 + 1], c = idx[t * 3 + 2];
      if (!(a < nv && b < nv && c < nv)) { badIndex++; continue; }
      if (a === b || b === c || a === c) degenerate++;
      const A = a * 3, B = b * 3, Cc = c * 3;
      const ux = pos[B] - pos[A], uy = pos[B + 1] - pos[A + 1], uz = pos[B + 2] - pos[A + 2], vx = pos[Cc] - pos[A], vy = pos[Cc + 1] - pos[A + 1], vz = pos[Cc + 2] - pos[A + 2];
      const nx2 = uy * vz - uz * vy, ny2 = uz * vx - ux * vz, nz2 = ux * vy - uy * vx;
      if (t >= from && t < to) area += Math.hypot(nx2, ny2, nz2) / 2;
      vol += (pos[A] * (pos[B + 1] * pos[Cc + 2] - pos[B + 2] * pos[Cc + 1]) - pos[A + 1] * (pos[B] * pos[Cc + 2] - pos[B + 2] * pos[Cc]) + pos[A + 2] * (pos[B] * pos[Cc + 1] - pos[B + 1] * pos[Cc])) / 6;
      const e = [a, b, b, c, c, a];
      for (let k = 0; k < 6; k += 2) { const p = e[k], q = e[k + 1], lo = p < q ? p : q, hi = p < q ? q : p, key = lo * 4294967296 + hi, v = edges.get(key) || 0; edges.set(key, v + (p < q ? 1 : 65536)); }
    }
    let open = 0, nonManifold = 0, sameWay = 0;
    for (const v of edges.values()) { const f = v & 65535, r = v >>> 16; if (f + r === 1) open++; else if (f + r > 2) nonManifold++; else if (f === 2 || r === 2) sameWay++; }
    const seen = new Set(); let duplicates = 0;
    for (let i = 0; i < nv; i++) { const k = pos[i * 3] + "," + pos[i * 3 + 1] + "," + pos[i * 3 + 2]; if (seen.has(k)) duplicates++; else seen.add(k); }
    return { points: nv, triangles: nt, edges: edges.size, openEdges: open, nonManifoldEdges: nonManifold, sameWayEdges: sameWay, badIndex, degenerate, duplicatePoints: duplicates, volumeMm3: vol, areaMm2: area, watertight: edges.size > 0 && open === 0 && nonManifold === 0 && sameWay === 0 && badIndex === 0 && degenerate === 0 && duplicates === 0 && vol > 0 };
  }

  // ---------------------------------------------------------------- the whole job
  /** rgba (Uint8ClampedArray / Uint8Array, RGBA), w, h, opts → { pos, idx, thick, nx, ny, stats } or throws Error("plain words"). */
  function makeLithophane(rgba, w, h, opts) {
    const bad = refuseImage(rgba, w, h); if (bad) throw new Error(bad);
    const why = settingsProblem(opts); if (why) throw new Error(why);
    const s = withDefaults(opts), { nx, ny } = gridSize(w, h, s.detail), grey = greyGrid(rgba, w, h, nx, ny), thick = thicknessGrid(grey, s);
    const heightMm = (s.widthMm * h) / w, m = buildMeshFor(thick, nx, ny, heightMm, s), a = analyse(m.pos, m.idx);
    let tmin = Infinity, tmax = -Infinity; for (let k = 0; k < thick.length; k++) { if (thick[k] < tmin) tmin = thick[k]; if (thick[k] > tmax) tmax = thick[k]; }
    let zmin = Infinity, zmax = -Infinity, xmin = Infinity, xmax = -Infinity; for (let i = 0; i < m.pos.length; i += 3) { const x = m.pos[i], z = m.pos[i + 2]; if (x < xmin) xmin = x; if (x > xmax) xmax = x; if (z < zmin) zmin = z; if (z > zmax) zmax = z; }
    const notes = [];
    if (nx < s.detail && Math.max(w, h) < s.detail) notes.push("The picture is only " + w + " × " + h + " pixels, so the detail was lowered to " + Math.max(nx, ny) + " points.");
    if (m.meta.pitchXMm < 0.2) notes.push("The points are closer than 0.2 mm, which is finer than most printers can print; lower the detail or make it bigger.");
    const stats = {
      imageW: w, imageH: h, gridX: nx, gridY: ny, widthMm: m.meta.totalWidthMm, heightMm: m.meta.totalHeightMm, pictureWidthMm: s.widthMm, pictureHeightMm: heightMm,
      boxMm: [xmax - xmin, m.meta.totalHeightMm, zmax - zmin], thinnestMm: tmin, thickestMm: tmax, frameThicknessMm: m.meta.frameThicknessMm,
      triangles: a.triangles, points: a.points, volumeMm3: a.volumeMm3, backAreaMm2: analyse(m.pos, m.idx, [m.meta.counts.top, m.meta.counts.top + m.meta.counts.bottom]).areaMm2,
      watertight: a.watertight, check: a, counts: m.meta.counts, pitchMm: m.meta.pitchXMm, notes,
    };
    return { pos: m.pos, idx: m.idx, thick, nx, ny, stats, meta: m.meta };
  }

  // ---------------------------------------------------------------- the replayable op
  function applyData(op) {
    const pos = decF32(op.pos), idx = decU32(op.idx), nv = pos.length / 3;
    if (pos.length < 9 || pos.length % 3) throw new Error("lithophane_apply: bad point data.");
    if (idx.length < 3 || idx.length % 3) throw new Error("lithophane_apply: bad triangle data.");
    if (nv > LIMITS.MAX_POINTS_IN_OP || idx.length / 3 > LIMITS.MAX_TRIS_IN_OP) throw new Error("lithophane_apply: the data is too big.");
    for (let i = 0; i < pos.length; i++) if (!Number.isFinite(pos[i])) throw new Error("lithophane_apply: a point is not a number.");
    for (let i = 0; i < idx.length; i++) if (!(idx[i] < nv)) throw new Error("lithophane_apply: a triangle uses a point that does not exist.");
    return { pos, idx };
  }
  if (C && C.registerOp) {
    C.registerOp(OP, { doc: "INTERNAL (written by the Lithophane tool, not for AI use): adds a new part from precomputed points and triangles, moved by x, y, z millimetres.", args: { pos: "string!", idx: "string!", name: "string", x: "number", y: "number", z: "number" } }, (m, op) => {
      const r = applyData(op), pos = Float32Array.from(r.pos), dx = isNum(op.x) ? op.x : 0, dy = isNum(op.y) ? op.y : 0, dz = isNum(op.z) ? op.z : 0;
      for (let i = 0; i < pos.length; i += 3) { pos[i] += dx; pos[i + 1] += dy; pos[i + 2] += dz; }
      let name = String(op.name || "Lithophane").trim().slice(0, 40) || "Lithophane";
      if (m.parts.some((p) => p.name === name)) name += " " + (m.parts.length + 1);
      m.parts.push(C.newPart(name, pos, Uint32Array.from(r.idx), [0.96, 0.95, 0.9]));
      return m;
    });
  }
  /** The finished result → the lithophane_apply operation (placement x, y, z in millimetres). */
  function encodeOp(result, name, at) { return { op: OP, name: name || "Lithophane", pos: enc(result.pos), idx: enc(result.idx), x: at && at.x || 0, y: at && at.y || 0, z: at && at.z || 0 }; }

  // ---------------------------------------------------------------- the dialog (browser only)
  if (typeof window !== "undefined" && window.SyokMesh3DExt) {
    const BASE = "color:#E5E1F5;font-family:system-ui,sans-serif;font-size:13px;line-height:1.4;";
    const el = (tag, style, text) => { const e = document.createElement(tag); e.style.cssText = BASE + (style || ""); if (text !== undefined) e.textContent = text; return e; };
    const btn = (label, primary) => { const b = el("button", "padding:5px 12px;border-radius:7px;border:1px solid #3a3358;cursor:pointer;" + (primary ? "background:linear-gradient(135deg,#7C3AED,#6366F1);border-color:transparent;color:#fff;" : "background:#14101F;"), label); b.type = "button"; return b; };
    const inputCss = "background:#14101F;border:1px solid #3a3358;border-radius:6px;padding:3px 6px;";

    /** Picture file → { rgba, w, h, downsized } in the browser. Over 30 megapixels is refused; a large one is halved step by step (area averaged by the browser). */
    async function decodeFile(file) {
      if (!file) throw new Error("No picture was chosen.");
      if (!/^image\//.test(file.type || "") && !/\.(png|jpe?g|webp|gif|bmp)$/i.test(file.name || "")) throw new Error("That does not look like a picture. Use a PNG, JPEG, WebP, GIF or BMP file.");
      if (file.size > LIMITS.MAX_FILE_BYTES) throw new Error("This file is " + (file.size / 1048576).toFixed(0) + " MB. Picture files over " + (LIMITS.MAX_FILE_BYTES / 1048576) + " MB are refused; save a smaller copy first.");
      const d = await peekFile(file); if (!d) throw new Error(NO_SIZE);
      const why0 = refuseImage(undefined, d.w, d.h); if (why0) throw new Error(why0);
      let bmp; try { bmp = await createImageBitmap(file); } catch (e) { throw new Error("This picture could not be read. Try saving it again as PNG or JPEG."); }
      const w0 = bmp.width, h0 = bmp.height, why = refuseImage(undefined, w0, h0); if (why) { if (bmp.close) bmp.close(); throw new Error(why); }
      let w = w0, h = h0, src = bmp; const CAP = 3000;
      if (Math.max(w, h) > CAP) {
        const k = CAP / Math.max(w, h), tw = Math.max(2, Math.round(w * k)), th = Math.max(2, Math.round(h * k));
        while (w > tw * 2 || h > th * 2) { const nw = Math.max(tw, Math.ceil(w / 2)), nh = Math.max(th, Math.ceil(h / 2)), c = document.createElement("canvas"); c.width = nw; c.height = nh; const g = c.getContext("2d"); g.imageSmoothingQuality = "high"; g.drawImage(src, 0, 0, nw, nh); if (src !== bmp && src.close) src.close(); src = c; w = nw; h = nh; }
        const c = document.createElement("canvas"); c.width = tw; c.height = th; const g = c.getContext("2d"); g.imageSmoothingQuality = "high"; g.drawImage(src, 0, 0, tw, th); src = c; w = tw; h = th;
      }
      const c = document.createElement("canvas"); c.width = w; c.height = h; const g = c.getContext("2d", { willReadFrequently: true }); g.drawImage(src, 0, 0, w, h); if (bmp.close) bmp.close();
      return { rgba: g.getImageData(0, 0, w, h).data, w, h, origW: w0, origH: h0, downsized: w !== w0 || h !== h0 };
    }

    function openDialog(api, ctx) {
      const a = ctx.needModel(); if (!a) return;
      if (document.getElementById("lithoDlg")) return;
      const back = el("div", "position:fixed;inset:0;z-index:10000;background:rgba(7,5,14,.72);display:flex;align-items:center;justify-content:center;"); back.id = "lithoDlg";
      const box = el("div", "background:#07050E;border:1px solid #2b2446;border-radius:12px;padding:14px 16px;width:min(500px,94vw);max-height:92vh;overflow:auto;box-shadow:0 12px 40px rgba(0,0,0,.6);"); box.setAttribute("role", "dialog"); box.setAttribute("aria-label", "Lithophane");
      box.appendChild(el("div", "font-size:15px;font-weight:600;margin-bottom:4px;", "🖼 Lithophane (photo to 3D print)"));
      box.appendChild(el("div", "color:#a79fc7;margin-bottom:8px;", "Turns a picture into a thin plate whose thickness follows the picture: bright parts thin, dark parts thick. Held in front of a light it shows the picture. You see the numbers first and can undo it."));
      const pick = el("div", "display:flex;gap:8px;align-items:center;margin-bottom:4px;flex-wrap:wrap;"), file = el("input", inputCss + "max-width:260px;"); file.type = "file"; file.accept = "image/png,image/jpeg,image/webp,image/gif,image/bmp"; file.id = "lithoFile"; file.setAttribute("aria-label", "Choose a picture");
      pick.append(file, el("span", "color:#a79fc7;font-size:12px;", "or paste a picture (Ctrl+V)")); box.appendChild(pick);
      const picInfo = el("div", "color:#a79fc7;font-size:12px;margin-bottom:6px;min-height:16px;", "No picture yet."); picInfo.id = "lithoPicInfo"; box.appendChild(picInfo);
      const grid = el("div", "display:grid;grid-template-columns:auto 1fr;gap:5px 10px;align-items:center;margin:6px 0;"); box.appendChild(grid);
      const field = (label, id, make) => { const l = el("label", "", label); l.htmlFor = id; const i = make(); i.id = id; grid.append(l, i); return i; };
      const num = (id, label, v, min, max, step) => field(label, id, () => { const i = el("input", inputCss + "width:90px;"); i.type = "number"; i.value = v; i.min = min; i.max = max; i.step = step; return i; });
      const wIn = num("lithoW", "Width (mm):", DEFAULTS.widthMm, LIMITS.WIDTH_MIN, LIMITS.WIDTH_MAX, 1), minIn = num("lithoMin", "Thinnest (mm, brightest):", DEFAULTS.thinMm, LIMITS.THIN_MIN, LIMITS.THICK_MAX, 0.1), maxIn = num("lithoMax", "Thickest (mm, darkest):", DEFAULTS.thickMm, 0.3, LIMITS.THICK_MAX, 0.1);
      const dWrap = el("div", "display:flex;gap:6px;align-items:center;"), dIn = el("input", "width:150px;"); dIn.type = "range"; dIn.min = LIMITS.DETAIL_MIN; dIn.max = LIMITS.DETAIL_MAX; dIn.step = 10; dIn.value = DEFAULTS.detail; dIn.id = "lithoDetail"; const dLab = el("span", "font-size:12px;color:#a79fc7;", String(DEFAULTS.detail)); dIn.addEventListener("input", () => { dLab.textContent = dIn.value; }); dWrap.append(dIn, dLab); const dl = el("label", "", "Detail (points on the long side):"); dl.htmlFor = "lithoDetail"; grid.append(dl, dWrap);
      const bIn = num("lithoBorder", "Frame width (mm, 0 = none):", DEFAULTS.borderMm, 0, LIMITS.BORDER_MAX, 0.5);
      const gWrap = el("div", "display:flex;gap:6px;align-items:center;"), gIn = el("input", "width:150px;"); gIn.type = "range"; gIn.min = 0.4; gIn.max = 2.5; gIn.step = 0.05; gIn.value = 1; gIn.id = "lithoGamma"; const gLab = el("span", "font-size:12px;color:#a79fc7;", "1.00"); gIn.addEventListener("input", () => { gLab.textContent = (+gIn.value).toFixed(2); }); gWrap.append(gIn, gLab); const gl = el("label", "", "Contrast curve (gamma):"); gl.htmlFor = "lithoGamma"; grid.append(gl, gWrap);
      const invIn = field("Invert (swap bright and dark):", "lithoInvert", () => { const i = el("input", ""); i.type = "checkbox"; return i; });
      const shIn = field("Shape:", "lithoShape", () => { const s2 = el("select", inputCss); for (const [v, t2] of [["flat", "Flat plate"], ["curved", "Gently curved (cylinder)"]]) { const o = document.createElement("option"); o.value = v; o.textContent = t2; s2.appendChild(o); } return s2; });
      const rIn = num("lithoRadius", "Curve radius (mm, inside face):", DEFAULTS.radiusMm, 5, 1000, 1);
      const syncShape = () => { rIn.disabled = shIn.value !== "curved"; rIn.style.opacity = rIn.disabled ? 0.45 : 1; }; syncShape();
      box.appendChild(el("div", "color:#a79fc7;font-size:12px;margin:2px 0 6px;", "The height follows the picture. A frame is added around the picture and is " + LIMITS.FRAME_EXTRA_MM + " mm thicker than the thickest part."));
      const pv = el("canvas", "display:none;border:1px solid #2b2446;border-radius:6px;margin:6px 0;image-rendering:pixelated;max-width:150px;max-height:150px;"); pv.id = "lithoPreview"; box.appendChild(pv);
      const msg = el("div", "margin:6px 0;min-height:18px;white-space:pre-wrap;"); msg.id = "lithoMsg"; box.appendChild(msg);
      box.appendChild(el("div", "color:#a79fc7;font-size:12px;margin-top:4px;", "Limits: pictures are used on this computer only, nothing is uploaded. Very large pictures are downsized, and pictures over 30 megapixels are refused (checked before the picture is opened), and so are files over 100 MB. A lithophane needs white light behind it and a light-coloured print material (white or cream)."));
      const btns = el("div", "display:flex;gap:8px;justify-content:flex-end;margin-top:10px;"), go = btn("Calculate", true), apply = btn("Use this result", true), close = btn("Close"); go.id = "lithoGo"; apply.id = "lithoApply"; close.id = "lithoClose"; apply.style.display = "none"; btns.append(close, apply, go); box.appendChild(btns);
      back.appendChild(box); document.body.appendChild(back);
      let img = null, result = null, closed = false, busy = false;
      const err = (t2) => { msg.style.color = "#fca5a5"; msg.textContent = t2; }, info = (t2) => { msg.style.color = "#E5E1F5"; msg.textContent = t2; };
      const read = () => ({ widthMm: +wIn.value, thinMm: +minIn.value, thickMm: +maxIn.value, detail: +dIn.value, borderMm: +bIn.value, gamma: +gIn.value, invert: invIn.checked, shape: shIn.value, radiusMm: +rIn.value });
      const stale = () => { if (result) { result = null; apply.style.display = "none"; info("Settings changed. Press Calculate to see the new numbers."); } };
      for (const e of [wIn, minIn, maxIn, dIn, bIn, gIn, invIn, shIn, rIn]) { e.addEventListener("input", stale); e.addEventListener("change", () => { syncShape(); stale(); }); }
      const shut = () => { closed = true; document.removeEventListener("keydown", onKey, true); document.removeEventListener("paste", onPaste, true); back.remove(); };
      const onKey = (e) => { if (e.key === "Escape") { e.stopPropagation(); shut(); } };
      document.addEventListener("keydown", onKey, true); close.addEventListener("click", shut); back.addEventListener("mousedown", (e) => { if (e.target === back) shut(); });
      const describe = (s) => {
        const L = ["Size: " + s.widthMm.toFixed(1) + " × " + s.heightMm.toFixed(1) + " mm" + (s.boxMm[2] > 0 ? ", " + s.boxMm[2].toFixed(2) + " mm deep" : "") + (s.pictureWidthMm !== s.widthMm ? " (picture " + s.pictureWidthMm.toFixed(1) + " × " + s.pictureHeightMm.toFixed(1) + " mm plus the frame)" : "") + ".",
          "Triangles: " + fmt(s.triangles) + " (" + fmt(s.points) + " points, grid " + s.gridX + " × " + s.gridY + ").",
          "Thinnest: " + s.thinnestMm.toFixed(2) + " mm. Thickest: " + s.thickestMm.toFixed(2) + " mm" + (s.frameThicknessMm ? ". Frame: " + s.frameThicknessMm.toFixed(2) + " mm" : "") + ".",
          "Volume: " + (s.volumeMm3 / 1000).toFixed(2) + " cm³ (" + fmt(s.volumeMm3) + " mm³).",
          "Watertight: " + (s.watertight ? "yes (every edge is shared by exactly two triangles, no gaps)." : "NO, do not print this. Please report it.")];
        for (const n of s.notes) L.push(n);
        if (img && img.downsized) L.push("The picture was " + fmt(img.origW) + " × " + fmt(img.origH) + " pixels and was downsized to " + img.w + " × " + img.h + " first.");
        return L.join("\n");
      };
      const drawPreview = (r, s) => {
        pv.style.display = "block"; pv.width = r.nx; pv.height = r.ny; const g = pv.getContext("2d"), id = g.createImageData(r.nx, r.ny), span = (s.thickMm - s.thinMm) || 1;
        for (let j = 0; j < r.ny; j++) for (let i = 0; i < r.nx; i++) { const v = Math.round(255 * (1 - (r.thick[(r.ny - 1 - j) * r.nx + i] - s.thinMm) / span)), o = (j * r.nx + i) * 4; id.data[o] = id.data[o + 1] = id.data[o + 2] = Math.max(0, Math.min(255, v)); id.data[o + 3] = 255; }
        g.putImageData(id, 0, 0);
      };
      const calc = () => {
        if (!img) { err("Choose a picture first."); return; } if (busy) return;
        const s = read(), why = settingsProblem(s); if (why) { err(why); return; }
        busy = true; result = null; apply.style.display = "none"; info("Working on this computer…");
        setTimeout(() => {
          try { const r = makeLithophane(img.rgba, img.w, img.h, s); if (closed) return; result = r; result.settings = s; info(describe(r.stats)); drawPreview(r, s); apply.style.display = r.stats.watertight ? "" : "none"; }
          catch (e) { err("Could not make it: " + e.message); } finally { busy = false; }
        }, 30);
      };
      go.addEventListener("click", calc);
      const load = async (f) => {
        try { info("Reading the picture…"); img = await decodeFile(f); if (closed) return; picInfo.textContent = (f.name || "pasted picture") + " — " + fmt(img.origW) + " × " + fmt(img.origH) + " pixels" + (img.downsized ? " (downsized to " + img.w + " × " + img.h + ")" : "") + "."; calc(); }
        catch (e) { img = null; result = null; apply.style.display = "none"; picInfo.textContent = "No picture yet."; err(e.message); }
      };
      file.addEventListener("change", () => { if (file.files && file.files[0]) load(file.files[0]); });
      const onPaste = (e) => { const items = (e.clipboardData && e.clipboardData.files) || []; for (const f of items) if (/^image\//.test(f.type)) { e.preventDefault(); load(f); return; } };
      document.addEventListener("paste", onPaste, true);
      apply.addEventListener("click", () => {
        if (!result || busy) return;
        try {
          const model = a.S.hist && a.S.hist.model, b = model && C.modelBox(model), W = result.stats.widthMm;
          const at = { x: b ? b.max[0] + W / 2 + 10 : 0, y: b ? b.min[1] : 0, z: b ? b.center[2] : 0 };
          const ok = ctx.run([encodeOp(result, "Lithophane", at)], "Added a lithophane (" + result.stats.widthMm.toFixed(0) + " × " + result.stats.heightMm.toFixed(0) + " mm, " + fmt(result.stats.triangles) + " triangles).");
          if (!ok) { err("Nothing was added. The reason is shown in the message bar above; fix it and press the button again."); return; }
          apply.style.display = "none"; result = null; info("Done. Use Undo (Ctrl+Z) to take it away again.");
        } catch (e) { err("Could not add it: " + e.message); }
      });
    }
    window.SyokMesh3DExt.add({ id: "lithophane", menu: "Add", label: "🖼 Lithophane (photo to 3D print)…", run: openDialog });
  }

  /** The size a picture file says it has, WITHOUT decoding it: the first 512 KB, then the whole file (a JPEG can carry a lot of camera data first). null if it says none. */
  async function peekFile(file) {
    const at = async (b) => peekSize(new Uint8Array(await b.arrayBuffer())), ok = (d) => !!d && d.w > 0 && d.h > 0;
    let d = await at(file.slice(0, 524288)); if (!ok(d) && file.size > 524288) d = await at(file);
    return ok(d) ? d : null;
  }
  const NO_SIZE = "This picture could not be read: it does not say how big it is, so it was not opened. Use a PNG, JPEG, WebP, GIF or BMP file.";
  /** Reads the width and height written in the first bytes of a PNG, JPEG, GIF, BMP or WebP file, WITHOUT decoding it (null if not found). */
  function peekSize(b) {
    const u = (i) => b[i], le16 = (i) => b[i] | (b[i + 1] << 8), be16 = (i) => (b[i] << 8) | b[i + 1], be32 = (i) => ((b[i] << 24) | (b[i + 1] << 16) | (b[i + 2] << 8) | b[i + 3]) >>> 0, le32 = (i) => (b[i] | (b[i + 1] << 8) | (b[i + 2] << 16) | (b[i + 3] << 24)) >>> 0, tag = (i, s) => { for (let k = 0; k < s.length; k++) if (b[i + k] !== s.charCodeAt(k)) return false; return true; };
    if (b.length >= 24 && u(0) === 0x89 && tag(1, "PNG")) return { w: be32(16), h: be32(20) };
    if (b.length >= 10 && (tag(0, "GIF87a") || tag(0, "GIF89a"))) return { w: le16(6), h: le16(8) };
    if (b.length >= 26 && tag(0, "BM")) return { w: le32(18), h: Math.abs(le32(22) | 0) };
    if (b.length >= 30 && tag(0, "RIFF") && tag(8, "WEBP")) {
      if (tag(12, "VP8X")) return { w: 1 + (b[24] | (b[25] << 8) | (b[26] << 16)), h: 1 + (b[27] | (b[28] << 8) | (b[29] << 16)) };
      if (tag(12, "VP8L")) { const v = le32(21); return { w: (v & 0x3fff) + 1, h: ((v >>> 14) & 0x3fff) + 1 }; }
      if (tag(12, "VP8 ")) return { w: le16(26) & 0x3fff, h: le16(28) & 0x3fff };
      return null;
    }
    if (b.length >= 4 && u(0) === 0xff && u(1) === 0xd8) {
      let i = 2;
      while (i + 9 < b.length) {
        if (u(i) !== 0xff) { i++; continue; } const m = u(i + 1); if (m === 0xff) { i++; continue; }
        if (m === 0xd8 || m === 0x01 || (m >= 0xd0 && m <= 0xd7)) { i += 2; continue; }
        if ((m >= 0xc0 && m <= 0xcf) && m !== 0xc4 && m !== 0xc8 && m !== 0xcc) return { w: be16(i + 7), h: be16(i + 5) };
        i += 2 + be16(i + 2);
      }
    }
    return null;
  }

  const api = { peekSize, peekFile, NO_SIZE, refuseImage, settingsProblem, withDefaults, gridSize, greyGrid, thicknessGrid, buildMeshFor, analyse, makeLithophane, applyData, encodeOp, LIMITS, DEFAULTS, OP };
  if (typeof module !== "undefined" && module.exports) module.exports = api;
  root.SyokMesh3DLithophane = Object.assign(root.SyokMesh3DLithophane || {}, api);
})(typeof window !== "undefined" ? window : globalThis);
