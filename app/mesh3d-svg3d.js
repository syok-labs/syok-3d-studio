/*
 * Syok AI — 🧊 3D Studio: "🔷 SVG to 3D (logo or shape)…" under Add. Turns the filled shapes of an .svg picture into one solid 3D part.
 * Written for this studio, MIT licence. Clean-room: the SVG reader, the curve flattening, the outline clean-up and the triangulation below are
 * our own code (no third-party library, nothing copied from other products). Everything runs on this computer; nothing is fetched or sent.
 *
 *   parseSvg(text)            own small tag reader (the text is NEVER put into the page, never given to DOMParser) → shapes as curves + a list of what is ignored
 *   flattenDoc(doc, opts)     curves → straight-edged outlines in millimetres (error at most the tolerance), size set from the width you ask for
 *   resolveRings(rings, rule) outlines that cross or overlap → clean outlines with the fill rule (nonzero / evenodd) applied; outer ones turn counter-clockwise, holes clockwise
 *   buildSolid(...)           outlines → ONE closed solid (top, bottom, walls; holes kept; optional base plate), every edge shared by exactly two triangles
 *   svgTo3D(text, opts)       the whole job → { pos, idx, stats, outline }, or throws Error("plain words")
 *   op svg3d_add              data-carrying op (the finished geometry as base64): undo, redo, saved versions replay it without the SVG
 *
 * Supported: path (M L H V C S Q T A Z, upper and lower case), rect (with rx / ry), circle, ellipse, polygon, polyline (closed as a fill), transform
 * (translate, scale, rotate, matrix, skewX, skewY) on elements and groups, fill-rule, fill and fill-rule given as attributes or in style="…", viewBox.
 * Only FILLS are made. Ignored, and listed to the user: strokes, gradients' colours, text, images, filters, clip paths, masks, scripts, style sheets,
 * links (<use>, href) and anything that points outside the file. Nothing is ever opened. Units are millimetres, y up, the front of the logo faces +z.
 */
(function (root) {
  "use strict";
  const C = root.SyokMesh3DCore || (typeof require !== "undefined" ? (function () { try { return require("./mesh3d-core.js"); } catch (e) { return null; } })() : null);
  const OP = "svg3d_add";
  const LIMITS = { MAX_BYTES: 2 * 1024 * 1024, MAX_POINTS: 200000, MAX_ELEMENTS: 50000, MAX_COORD: 1e7, MAX_DEPTH: 64, MAX_SIZE_MM: 2000, MAX_TRIS: 900000, MIN_WIDTH_MM: 1, MAX_WIDTH_MM: 1000, MIN_TOL_MM: 0.005, MAX_TOL_MM: 5 };
  const GRID = 1e-4; // millimetres: all outlines are snapped to this lattice, so edges can be compared exactly
  const DEFAULTS = { widthMm: 60, depthMm: 3, tolMm: 0.05, base: false, baseThicknessMm: 1.5, baseMarginMm: 3, mirror: false };
  const fail = (msg) => { throw new Error(msg); };
  const tooBig = () => fail("This SVG has numbers that are too large to use (more than " + LIMITS.MAX_COORD.toLocaleString("en-US") + " units from the origin). Nothing was made.");
  const fmt = (n) => Math.round(n).toLocaleString("en-US");

  // ================================================================ 1. reading the SVG text
  const byteLength = (s) => (typeof Buffer !== "undefined" ? Buffer.byteLength(s, "utf8") : new TextEncoder().encode(s).length);
  const mulM = (a, b) => [a[0] * b[0] + a[2] * b[1], a[1] * b[0] + a[3] * b[1], a[0] * b[2] + a[2] * b[3], a[1] * b[2] + a[3] * b[3], a[0] * b[4] + a[2] * b[5] + a[4], a[1] * b[4] + a[3] * b[5] + a[5]];
  const ID = [1, 0, 0, 1, 0, 0];
  const UNITS = { px: 1, mm: 96 / 25.4, cm: 96 / 2.54, in: 96, pt: 96 / 72, pc: 16, q: 96 / 101.6 };
  const LEN = /^\s*([+-]?(?:\d*\.\d+|\d+\.?)(?:[eE][+-]?\d+)?)\s*([a-zA-Z%]*)\s*$/;
  /** A length like "10", "2.5mm", "1e2" → user units; null when it cannot be read (percent, em, nonsense). */
  function length(s) { if (s === undefined || s === null) return null; const m = LEN.exec(String(s)); if (!m) return null; const u = m[2].toLowerCase(); if (u && !(u in UNITS)) return null; const v = parseFloat(m[1]) * (u ? UNITS[u] : 1); if (Math.abs(v) === Infinity) tooBig(); return Number.isFinite(v) ? v : null; }
  const decode = (s) => s.replace(/&(#x[0-9a-fA-F]+|#\d+|amp|lt|gt|quot|apos);/g, (m, e) => { if (e === "amp") return "&"; if (e === "lt") return "<"; if (e === "gt") return ">"; if (e === "quot") return '"'; if (e === "apos") return "'"; const cp = e[1] === "x" ? parseInt(e.slice(2), 16) : parseInt(e.slice(1), 10); return cp > 0 && cp < 0x110000 ? String.fromCodePoint(cp) : ""; });
  /** Splits the text into open / close tag events. Comments, CDATA, processing instructions and DOCTYPE are skipped (custom entities are noticed, never expanded). */
  function* tagEvents(text, notes) {
    const n = text.length; let i = 0;
    while (i < n) {
      const lt = text.indexOf("<", i); if (lt < 0) return; i = lt;
      if (text.startsWith("<!--", i)) { const e = text.indexOf("-->", i + 4); if (e < 0) return; i = e + 3; continue; }
      if (text.startsWith("<![CDATA[", i)) { const e = text.indexOf("]]>", i + 9); if (e < 0) return; i = e + 3; continue; }
      if (text.startsWith("<?", i)) { const e = text.indexOf("?>", i + 2); if (e < 0) return; i = e + 2; continue; }
      if (text.startsWith("<!", i)) { // DOCTYPE, maybe with an internal [ … ] part
        let j = i + 2, depth = 0, q = null; for (; j < n; j++) { const c = text[j]; if (q) { if (c === q) q = null; } else if (c === '"' || c === "'") q = c; else if (c === "[") depth++; else if (c === "]") depth--; else if (c === ">" && depth <= 0) break; }
        if (/<!ENTITY/i.test(text.slice(i, j))) notes("custom entity definitions (never expanded)"); i = j + 1; continue;
      }
      let j = i + 1, q = null; for (; j < n; j++) { const c = text[j]; if (q) { if (c === q) q = null; } else if (c === '"' || c === "'") q = c; else if (c === ">") break; }
      if (j >= n) return;
      let body = text.slice(i + 1, j); i = j + 1;
      if (body[0] === "/") { yield { type: "close", name: body.slice(1).trim().toLowerCase().replace(/^[a-z0-9_.-]+:/, "") }; continue; }
      const self = body.endsWith("/"); if (self) body = body.slice(0, -1);
      const m = /^\s*([^\s/>]+)/.exec(body); if (!m) continue;
      const attrs = {}, re = /([^\s=/"'<>]+)(?:\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s"'>]+)))?/g; re.lastIndex = m[0].length; let a;
      while ((a = re.exec(body))) { const k = a[1].toLowerCase().replace(/^xlink:/, ""); attrs[k] = decode(a[2] !== undefined ? a[2] : a[3] !== undefined ? a[3] : a[4] !== undefined ? a[4] : ""); }
      yield { type: "open", name: m[1].toLowerCase().replace(/^[a-z0-9_.-]+:/, ""), attrs, self };
    }
  }
  function parseTransform(s) {
    if (!s || !String(s).trim()) return { m: ID, bad: false };
    let m = ID, bad = false, any = false; const re = /([a-zA-Z]+)\s*\(([^)]*)\)/g; let r, used = 0;
    while ((r = re.exec(s))) {
      any = true; used += r[0].length; const a = r[2].trim().split(/[\s,]+/).filter((x) => x !== "").map(Number); if (a.some((v) => !Number.isFinite(v))) { bad = true; continue; }
      const f = r[1]; let t = null;
      if (f === "translate" && a.length >= 1 && a.length <= 2) t = [1, 0, 0, 1, a[0], a[1] || 0];
      else if (f === "scale" && a.length >= 1 && a.length <= 2) t = [a[0], 0, 0, a.length > 1 ? a[1] : a[0], 0, 0];
      else if (f === "rotate" && (a.length === 1 || a.length === 3)) { const g = (a[0] * Math.PI) / 180, c = Math.cos(g), sn = Math.sin(g); t = [c, sn, -sn, c, 0, 0]; if (a.length === 3) t = mulM(mulM([1, 0, 0, 1, a[1], a[2]], t), [1, 0, 0, 1, -a[1], -a[2]]); }
      else if (f === "matrix" && a.length === 6) t = a;
      else if (f === "skewX" && a.length === 1) t = [1, 0, Math.tan((a[0] * Math.PI) / 180), 1, 0, 0];
      else if (f === "skewY" && a.length === 1) t = [1, Math.tan((a[0] * Math.PI) / 180), 0, 1, 0, 0];
      if (t) m = mulM(m, t); else bad = true;
    }
    if (!any || s.replace(re, "").replace(/[\s,]/g, "") !== "") bad = true;
    return { m, bad };
  }
  const parseStyle = (s) => { const o = {}; if (s) for (const part of String(s).split(";")) { const k = part.indexOf(":"); if (k > 0) o[part.slice(0, k).trim().toLowerCase()] = part.slice(k + 1).trim(); } return o; };
  const NUM = /[+-]?(?:\d*\.\d+|\d+\.?)(?:[eE][+-]?\d+)?/y;
  const numbers = (s) => { const out = []; if (!s) return out; NUM.lastIndex = 0; let i = 0; const n = s.length; for (;;) { while (i < n && /[\s,]/.test(s[i])) i++; if (i >= n) break; NUM.lastIndex = i; const m = NUM.exec(s); if (!m) return null; const v = parseFloat(m[0]); if (Math.abs(v) === Infinity) tooBig(); out.push(v); i = NUM.lastIndex; } return out; };

  /** SVG arc → cubic curves (the standard centre-point conversion, written out here). */
  function arcToCubics(x1, y1, rx, ry, phiDeg, fa, fs, x2, y2, out) {
    if (x1 === x2 && y1 === y2) return; rx = Math.abs(rx); ry = Math.abs(ry); if (!(rx > 0) || !(ry > 0)) { out.push(["L", x2, y2]); return; }
    const phi = (phiDeg * Math.PI) / 180, cs = Math.cos(phi), sn = Math.sin(phi), dx = (x1 - x2) / 2, dy = (y1 - y2) / 2, x1p = cs * dx + sn * dy, y1p = -sn * dx + cs * dy;
    const lam = (x1p * x1p) / (rx * rx) + (y1p * y1p) / (ry * ry); if (lam > 1) { const s = Math.sqrt(lam); rx *= s; ry *= s; }
    const num = rx * rx * ry * ry - rx * rx * y1p * y1p - ry * ry * x1p * x1p, den = rx * rx * y1p * y1p + ry * ry * x1p * x1p, co = (fa === fs ? -1 : 1) * Math.sqrt(Math.max(0, num / den));
    const cxp = (co * rx * y1p) / ry, cyp = (-co * ry * x1p) / rx, cx = cs * cxp - sn * cyp + (x1 + x2) / 2, cy = sn * cxp + cs * cyp + (y1 + y2) / 2;
    const ang = (ux, uy, vx, vy) => { const a = Math.atan2(ux * vy - uy * vx, ux * vx + uy * vy); return a; };
    const ux = (x1p - cxp) / rx, uy = (y1p - cyp) / ry, vx = (-x1p - cxp) / rx, vy = (-y1p - cyp) / ry; const th1 = ang(1, 0, ux, uy); let dth = ang(ux, uy, vx, vy);
    if (!fs && dth > 0) dth -= 2 * Math.PI; else if (fs && dth < 0) dth += 2 * Math.PI;
    const nseg = Math.max(1, Math.ceil(Math.abs(dth) / (Math.PI / 2) - 1e-9)), d = dth / nseg, k = (4 / 3) * Math.tan(d / 4);
    const P = (a) => [cx + rx * Math.cos(a) * cs - ry * Math.sin(a) * sn, cy + rx * Math.cos(a) * sn + ry * Math.sin(a) * cs], D = (a) => [-rx * Math.sin(a) * cs - ry * Math.cos(a) * sn, -rx * Math.sin(a) * sn + ry * Math.cos(a) * cs];
    for (let i = 0; i < nseg; i++) {
      const a1 = th1 + i * d, a2 = a1 + d, p1 = P(a1), p2 = i === nseg - 1 ? [x2, y2] : P(a2), d1 = D(a1), d2 = D(a2);
      out.push(["C", p1[0] + k * d1[0], p1[1] + k * d1[1], p2[0] - k * d2[0], p2[1] - k * d2[1], p2[0], p2[1]]);
    }
  }
  /** Path data text → subpaths { x, y, segs: [["L", x, y] | ["C", x1, y1, x2, y2, x, y]] } in the element's own units. Stops quietly at the first error (like a browser). */
  function pathToSubpaths(d, flag) {
    const subs = []; let cur = null, x = 0, y = 0, sx = 0, sy = 0, cmd = null, prev = "", qx = 0, qy = 0, cx2 = 0, cy2 = 0, i = 0; const n = d.length;
    const ws = () => { while (i < n) { const c = d.charCodeAt(i); if (c === 32 || c === 44 || c === 9 || c === 10 || c === 13 || c === 12) i++; else break; } };
    const num = () => { ws(); NUM.lastIndex = i; const m = NUM.exec(d); if (!m) return NaN; i = NUM.lastIndex; const v = parseFloat(m[0]); if (Math.abs(v) === Infinity) tooBig(); return v; };
    const flagv = () => { ws(); const c = d[i]; if (c === "0" || c === "1") { i++; return c === "1" ? 1 : 0; } return NaN; };
    const begin = () => { cur = { x, y, segs: [] }; subs.push(cur); };
    const ARGS = { m: 2, l: 2, t: 2, h: 1, v: 1, c: 6, s: 4, q: 4, a: 7 };
    for (;;) {
      ws(); if (i >= n) break; const ch = d[i];
      if (/[a-zA-Z]/.test(ch)) { cmd = ch; i++; } else if (cmd === null || cmd === "Z" || cmd === "z") { flag("path data errors"); break; }
      const lc = cmd.toLowerCase(), rel = cmd === lc;
      if (lc === "z") { if (cur) { x = sx; y = sy; cur = null; } prev = "z"; continue; }
      if (cmd === null || !(lc in ARGS)) { flag("path data errors"); break; }
      if (subs.length === 0 && lc !== "m") { flag("path data errors"); break; }
      const a = []; let ok = true; for (let k = 0; k < ARGS[lc]; k++) { const v = lc === "a" && (k === 3 || k === 4) ? flagv() : num(); if (!Number.isFinite(v)) { ok = false; break; } a.push(v); }
      if (!ok) { flag("path data errors"); break; }
      const ox = rel ? x : 0, oy = rel ? y : 0;
      if (lc === "m") { x = ox + a[0]; y = oy + a[1]; sx = x; sy = y; begin(); cmd = rel ? "l" : "L"; prev = "m"; continue; }
      if (!cur) begin();
      if (lc === "l") { x = ox + a[0]; y = oy + a[1]; cur.segs.push(["L", x, y]); }
      else if (lc === "h") { x = ox + a[0]; cur.segs.push(["L", x, y]); }
      else if (lc === "v") { y = oy + a[0]; cur.segs.push(["L", x, y]); }
      else if (lc === "c") { cur.segs.push(["C", ox + a[0], oy + a[1], ox + a[2], oy + a[3], ox + a[4], oy + a[5]]); cx2 = ox + a[2]; cy2 = oy + a[3]; x = ox + a[4]; y = oy + a[5]; }
      else if (lc === "s") { const c1x = prev === "c" || prev === "s" ? 2 * x - cx2 : x, c1y = prev === "c" || prev === "s" ? 2 * y - cy2 : y; cur.segs.push(["C", c1x, c1y, ox + a[0], oy + a[1], ox + a[2], oy + a[3]]); cx2 = ox + a[0]; cy2 = oy + a[1]; x = ox + a[2]; y = oy + a[3]; }
      else if (lc === "q" || lc === "t") {
        let q1x, q1y, ex, ey; if (lc === "q") { q1x = ox + a[0]; q1y = oy + a[1]; ex = ox + a[2]; ey = oy + a[3]; } else { q1x = prev === "q" || prev === "t" ? 2 * x - qx : x; q1y = prev === "q" || prev === "t" ? 2 * y - qy : y; ex = ox + a[0]; ey = oy + a[1]; }
        cur.segs.push(["C", x + (2 / 3) * (q1x - x), y + (2 / 3) * (q1y - y), ex + (2 / 3) * (q1x - ex), ey + (2 / 3) * (q1y - ey), ex, ey]); qx = q1x; qy = q1y; x = ex; y = ey;
      } else if (lc === "a") { const ex = ox + a[5], ey = oy + a[6]; arcToCubics(x, y, a[0], a[1], a[2], a[3], a[4], ex, ey, cur.segs); x = ex; y = ey; }
      prev = lc;
    }
    return subs.filter((s) => s.segs.length > 0);
  }
  const KAPPA = 0.5522847498307936;
  function ellipseSub(cx, cy, rx, ry) { const k = KAPPA; return { x: cx + rx, y: cy, segs: [["C", cx + rx, cy + k * ry, cx + k * rx, cy + ry, cx, cy + ry], ["C", cx - k * rx, cy + ry, cx - rx, cy + k * ry, cx - rx, cy], ["C", cx - rx, cy - k * ry, cx - k * rx, cy - ry, cx, cy - ry], ["C", cx + k * rx, cy - ry, cx + rx, cy - k * ry, cx + rx, cy]] }; }
  function rectSub(x, y, w, h, rx, ry) {
    if (!(rx > 0) && !(ry > 0)) return { x, y, segs: [["L", x + w, y], ["L", x + w, y + h], ["L", x, y + h]] };
    rx = Math.min(rx > 0 ? rx : ry, w / 2); ry = Math.min(ry > 0 ? ry : rx, h / 2); const k = KAPPA, s = { x: x + rx, y, segs: [] };
    s.segs.push(["L", x + w - rx, y], ["C", x + w - rx + k * rx, y, x + w, y + ry - k * ry, x + w, y + ry], ["L", x + w, y + h - ry], ["C", x + w, y + h - ry + k * ry, x + w - rx + k * rx, y + h, x + w - rx, y + h], ["L", x + rx, y + h], ["C", x + rx - k * rx, y + h, x, y + h - ry + k * ry, x, y + h - ry], ["L", x, y + ry], ["C", x, y + ry - k * ry, x + rx - k * rx, y, x + rx, y]);
    return s;
  }
  const mapPt = (m, x, y) => [m[0] * x + m[2] * y + m[4], m[1] * x + m[3] * y + m[5]];
  function transformSub(s, m) { const p = mapPt(m, s.x, s.y); return { x: p[0], y: p[1], segs: s.segs.map((g) => { const o = [g[0]]; for (let i = 1; i < g.length; i += 2) { const q = mapPt(m, g[i], g[i + 1]); o.push(q[0], q[1]); } return o; }) }; }
  const SKIP_QUIET = new Set(["defs", "title", "desc", "metadata", "symbol", "marker", "switch", "animate", "animatetransform", "animatemotion", "set", "namedview", "sodipodi:namedview"]);
  const SKIP_LISTED = { script: "script (never run)", image: "image (never loaded)", use: "use / link (never followed)", text: "text (turn it into outlines first)", tspan: "text (turn it into outlines first)", textpath: "text (turn it into outlines first)", lineargradient: "gradient definition (colours ignored)", radialgradient: "gradient definition (colours ignored)", clippath: "clip path (ignored)", mask: "mask (ignored)", filter: "filter (ignored)", pattern: "pattern (ignored)", style: "style sheet (CSS is not applied: shapes that rely on classes are filled black)", foreignobject: "embedded page content (never shown)", video: "video (never loaded)", audio: "audio (never loaded)", iframe: "frame (never loaded)", a: null };

  /**
   * Reads SVG text. Returns { shapes: [{ rule, subs }], ignored: ["text × 2", …], elements, viewBox } with all curves already in the picture's own units
   * (all transforms applied). Throws Error("plain words") for input that is too big, not an SVG, or has absurd numbers. Nothing is fetched or run.
   */
  function parseSvg(text) {
    if (typeof text !== "string") fail("Paste the SVG text or choose an .svg file first.");
    if (byteLength(text) > LIMITS.MAX_BYTES) fail("This SVG is bigger than 2 MB (" + (byteLength(text) / 1048576).toFixed(1) + " MB), which is the limit. Simplify it in a vector editor and try again.");
    if (!text.trim()) fail("Paste the SVG text or choose an .svg file first.");
    const ig = new Map(), note = (k, c) => ig.set(k, (ig.get(k) || 0) + (c || 1));
    const shapes = []; let elements = 0, viewBox = null, sawSvg = false, depth = 0;
    const stack = [{ name: "#root", st: { fill: "black", rule: "nonzero", m: ID, ext: false }, skip: false }];
    const check = (v) => { if (!Number.isFinite(v) || Math.abs(v) > LIMITS.MAX_COORD) tooBig(); };
    for (const ev of tagEvents(text, (k) => note(k))) {
      const top = stack[stack.length - 1];
      if (ev.type === "close") { if (stack.length > 1 && stack[stack.length - 1].name === ev.name) { stack.pop(); depth--; } else { for (let k = stack.length - 1; k > 0; k--) if (stack[k].name === ev.name) { stack.length = k; depth = k - 1; break; } } continue; }
      const { name, attrs } = ev;
      if (top.skip) { if (!ev.self) { stack.push({ name, st: top.st, skip: true }); depth++; } continue; } // inside something that is not drawn: nothing in it counts
      if (++elements > LIMITS.MAX_ELEMENTS) fail("This SVG has more than " + fmt(LIMITS.MAX_ELEMENTS) + " elements, which is the limit.");
      if (depth > LIMITS.MAX_DEPTH) fail("This SVG is nested more than " + LIMITS.MAX_DEPTH + " levels deep, which is the limit.");
      for (const k of Object.keys(attrs)) if (k.startsWith("on")) note("event handlers such as onload (never run)");
      if ((attrs.href !== undefined && !/^\s*#/.test(attrs.href)) || /url\(\s*['"]?\s*(?!#)/i.test(attrs.fill || "") ) { if (name !== "use" && name !== "image") note("external reference (never fetched)"); }
      let listed = Object.prototype.hasOwnProperty.call(SKIP_LISTED, name) ? SKIP_LISTED[name] : undefined;
      if (SKIP_QUIET.has(name) || listed !== undefined && listed !== null) { if (listed) note(listed); if (!ev.self) { stack.push({ name, st: top.st, skip: true }); depth++; } continue; }
      const style = parseStyle(attrs.style), get = (k) => (style[k] !== undefined ? style[k] : attrs[k]);
      const p = top.st, st = { fill: p.fill, rule: p.rule, m: p.m, ext: p.ext };
      let f = get("fill"); if (f !== undefined && f.toLowerCase() !== "inherit") st.fill = f.trim();
      const rl = get("fill-rule"); if (rl !== undefined && rl !== "inherit") st.rule = rl.trim().toLowerCase() === "evenodd" ? "evenodd" : "nonzero";
      const hidden = String(get("display") || "").trim() === "none" || /^(hidden|collapse)$/.test(String(get("visibility") || "").trim()) || (get("opacity") !== undefined && parseFloat(get("opacity")) === 0);
      const tr = parseTransform(attrs.transform); if (tr.bad) note("transform not understood (ignored)"); st.m = mulM(p.m, tr.m);
      for (const a of ["clip-path", "mask", "filter"]) if (get(a) && get(a) !== "none") note(a === "clip-path" ? "clip path (ignored)" : a === "mask" ? "mask (ignored)" : "filter (ignored)");
      if (name === "svg") {
        if (!sawSvg) sawSvg = true;
        const vb = numbers(attrs.viewbox || ""), W = length(attrs.width), H = length(attrs.height), nested = stack.length > 1;
        if (vb && vb.length === 4 && vb[2] > 0 && vb[3] > 0) {
          if (!nested) viewBox = vb.slice();
          const w = W !== null && W > 0 ? W : vb[2], h = H !== null && H > 0 ? H : vb[3], par = String(attrs.preserveaspectratio || "xMidYMid meet").trim().split(/\s+/);
          let sx = w / vb[2], sy = h / vb[3], tx = 0, ty = 0;
          if (par[0] !== "none") { const s = par[1] === "slice" ? Math.max(sx, sy) : Math.min(sx, sy), al = par[0] || "xMidYMid"; sx = s; sy = s; tx = /xMin/.test(al) ? 0 : /xMax/.test(al) ? w - vb[2] * s : (w - vb[2] * s) / 2; ty = /YMin/.test(al) ? 0 : /YMax/.test(al) ? h - vb[3] * s : (h - vb[3] * s) / 2; }
          const ox = nested ? length(attrs.x) || 0 : 0, oy = nested ? length(attrs.y) || 0 : 0;
          st.m = mulM(st.m, [sx, 0, 0, sy, ox + tx - vb[0] * sx, oy + ty - vb[1] * sy]);
        } else if (nested) st.m = mulM(st.m, [1, 0, 0, 1, length(attrs.x) || 0, length(attrs.y) || 0]);
      }
      const container = name === "svg" || name === "g" || name === "a";
      const shapeNames = { path: 1, rect: 1, circle: 1, ellipse: 1, polygon: 1, polyline: 1, line: 1 };
      if (!container && !shapeNames[name]) { note("unknown element <" + name.replace(/[^a-z0-9:_-]/g, "").slice(0, 24) + "> (ignored)"); if (!ev.self) { stack.push({ name, st, skip: true }); depth++; } continue; }
      if (container) { if (hidden) { if (!ev.self) { stack.push({ name, st, skip: true }); depth++; } note("hidden elements (not made)"); } else if (!ev.self) { stack.push({ name, st, skip: false }); depth++; } continue; }
      // ---- a drawn shape
      if (!ev.self) { stack.push({ name, st, skip: false }); depth++; } // its (ignored) children, if any, are closed again by the next close tag
      if (hidden) { note("hidden elements (not made)"); continue; }
      const strokeV = get("stroke"), hasStroke = strokeV !== undefined && strokeV.trim().toLowerCase() !== "none" && strokeV.trim() !== "";
      const fl = String(st.fill || "black").trim().toLowerCase(); let filled = !(fl === "none" || fl === "transparent" || fl === "" || (get("fill-opacity") !== undefined && parseFloat(get("fill-opacity")) === 0));
      if (name === "line") { note("line (has no area; strokes are not made solid)"); continue; }
      if (!filled) { note(hasStroke ? "stroke-only shapes (an outline with no fill has no area)" : "shapes with no fill (not made)"); continue; }
      if (hasStroke) note("strokes (only fills are made)");
      if (/^url\(/.test(fl)) note("gradient or pattern fill (shape kept as a plain solid)");
      let subs = [];
      if (name === "path") subs = pathToSubpaths(attrs.d || "", (k) => note(k));
      else if (name === "rect") { const w = length(attrs.width), h = length(attrs.height); if (w > 0 && h > 0) subs = [rectSub(length(attrs.x) || 0, length(attrs.y) || 0, w, h, length(attrs.rx) || 0, length(attrs.ry) || 0)]; }
      else if (name === "circle") { const r = length(attrs.r); if (r > 0) subs = [ellipseSub(length(attrs.cx) || 0, length(attrs.cy) || 0, r, r)]; }
      else if (name === "ellipse") { const rx = length(attrs.rx), ry = length(attrs.ry); if (rx > 0 && ry > 0) subs = [ellipseSub(length(attrs.cx) || 0, length(attrs.cy) || 0, rx, ry)]; }
      else { const v = numbers(attrs.points || ""); if (v && v.length >= 6) { const segs = []; for (let k = 2; k + 1 < v.length; k += 2) segs.push(["L", v[k], v[k + 1]]); subs = [{ x: v[0], y: v[1], segs }]; } }
      if (!subs.length) continue;
      subs = subs.map((s) => transformSub(s, st.m));
      for (const s of subs) { check(s.x); check(s.y); for (const g of s.segs) for (let k = 1; k < g.length; k++) check(g[k]); }
      shapes.push({ rule: st.rule, subs });
    }
    if (!sawSvg) fail("This does not look like an SVG file (no <svg> tag found).");
    if (!shapes.length) fail("No filled shapes were found in this SVG, so there is nothing to make." + (ig.size ? " Ignored: " + [...ig].map(([k, c]) => k + " × " + c).join("; ") + "." : ""));
    return { shapes, ignored: [...ig].map(([k, c]) => k + " × " + c), ignoredMap: Object.fromEntries(ig), elements, viewBox };
  }

  // ================================================================ 2. curves → straight outlines
  /** Flattens every shape in the picture's own units. The cubic error bound |B''| ≤ 6·dd gives n = ceil(sqrt(0.75·dd / tol)) steps for an error of at most tol. */
  function flattenUser(doc, tol, maxPts, nCap) {
    const out = []; let pts = 0;
    const need = (k) => { pts += k; if (pts > maxPts) fail("This SVG makes more than " + fmt(LIMITS.MAX_POINTS) + " path points after the curves are flattened (the limit). Try a larger tolerance, or simplify the SVG."); };
    for (const sh of doc.shapes) {
      const rings = [];
      for (const s of sh.subs) {
        const r = [s.x, s.y]; need(1); let x0 = s.x, y0 = s.y;
        for (const g of s.segs) {
          if (g[0] === "L") { need(1); r.push(g[1], g[2]); x0 = g[1]; y0 = g[2]; continue; }
          const dd = Math.max(Math.hypot(x0 - 2 * g[1] + g[3], y0 - 2 * g[2] + g[4]), Math.hypot(g[1] - 2 * g[3] + g[5], g[2] - 2 * g[4] + g[6]));
          let n = Math.max(1, Math.ceil(Math.sqrt((0.75 * dd) / tol))); if (nCap) n = Math.min(n, nCap); need(n);
          for (let k = 1; k <= n; k++) { const t = k / n, u = 1 - t, a = u * u * u, b = 3 * u * u * t, c = 3 * u * t * t, d = t * t * t; r.push(a * x0 + b * g[1] + c * g[3] + d * g[5], a * y0 + b * g[2] + c * g[4] + d * g[6]); }
          x0 = g[5]; y0 = g[6];
        }
        if (r.length >= 8 && r[0] === r[r.length - 2] && r[1] === r[r.length - 1]) { r.length -= 2; }
        if (r.length >= 6) rings.push(Float64Array.from(r));
      }
      if (rings.length) out.push({ rule: sh.rule, rings });
    }
    return { shapes: out, points: pts };
  }
  const boxOf = (shapes) => { let x0 = Infinity, y0 = Infinity, x1 = -Infinity, y1 = -Infinity; for (const s of shapes) for (const r of s.rings) for (let i = 0; i < r.length; i += 2) { if (r[i] < x0) x0 = r[i]; if (r[i] > x1) x1 = r[i]; if (r[i + 1] < y0) y0 = r[i + 1]; if (r[i + 1] > y1) y1 = r[i + 1]; } return { x0, y0, x1, y1 }; };
  function checkOpts(o) {
    const r = Object.assign({}, DEFAULTS, o || {}), num = (k) => Number(r[k]);
    if (!(num("widthMm") >= LIMITS.MIN_WIDTH_MM && num("widthMm") <= LIMITS.MAX_WIDTH_MM)) fail("The width must be between " + LIMITS.MIN_WIDTH_MM + " and " + LIMITS.MAX_WIDTH_MM + " mm.");
    if (!(num("depthMm") >= 0.1 && num("depthMm") <= 1000)) fail("The extrusion depth must be between 0.1 and 1,000 mm.");
    if (!(num("tolMm") >= LIMITS.MIN_TOL_MM && num("tolMm") <= LIMITS.MAX_TOL_MM)) fail("The tolerance must be between " + LIMITS.MIN_TOL_MM + " and " + LIMITS.MAX_TOL_MM + " mm.");
    if (r.base) { if (!(num("baseThicknessMm") >= 0.2 && num("baseThicknessMm") <= 100)) fail("The base plate thickness must be between 0.2 and 100 mm."); if (!(num("baseMarginMm") >= 0.5 && num("baseMarginMm") <= 100)) fail("The base plate margin must be between 0.5 and 100 mm."); }
    for (const k of ["widthMm", "depthMm", "tolMm", "baseThicknessMm", "baseMarginMm"]) r[k] = num(k); r.base = !!r.base; r.mirror = !!r.mirror; return r;
  }
  /** Picture units → millimetres (x right, y UP, mirrored left-right when asked). Returns { rings per shape in mm, width, height, points }. */
  function flattenDoc(doc, opts) {
    const o = checkOpts(opts), c0 = (function () { let x0 = Infinity, y0 = Infinity, x1 = -Infinity, y1 = -Infinity; for (const s of doc.shapes) for (const sb of s.subs) { const t = [sb.x, sb.y]; for (const g of sb.segs) for (let k = 1; k < g.length; k++) t.push(g[k]); for (let i = 0; i < t.length; i += 2) { if (t[i] < x0) x0 = t[i]; if (t[i] > x1) x1 = t[i]; if (t[i + 1] < y0) y0 = t[i + 1]; if (t[i + 1] > y1) y1 = t[i + 1]; } } return { x0, y0, x1, y1 }; })();
    const diag = Math.hypot(c0.x1 - c0.x0, c0.y1 - c0.y0); if (!(diag > 0)) fail("The shapes in this SVG have no size.");
    const coarse = boxOf(flattenUser(doc, diag / 400, Infinity, 12).shapes), cw = coarse.x1 - coarse.x0;
    if (!(cw > 0)) fail("The shapes in this SVG have no width (they are only a line).");
    let s = o.widthMm / cw;
    const fin = flattenUser(doc, o.tolMm / s, LIMITS.MAX_POINTS), b = boxOf(fin.shapes), W = b.x1 - b.x0, H = b.y1 - b.y0;
    if (!(W > 0)) fail("The shapes in this SVG have no width (they are only a line).");
    s = o.widthMm / W; if (H * s > LIMITS.MAX_SIZE_MM) fail("At a width of " + o.widthMm + " mm this drawing would be " + fmt(H * s) + " mm tall; the limit is " + fmt(LIMITS.MAX_SIZE_MM) + " mm. Use a smaller width.");
    const mx = o.mirror ? -1 : 1, cx = (b.x0 + b.x1) / 2, shapes = fin.shapes.map((sh) => ({ rule: sh.rule, rings: sh.rings.map((r) => { const q = new Float64Array(r.length); for (let i = 0; i < r.length; i += 2) { q[i] = (r[i] - cx) * s * mx; q[i + 1] = (b.y1 - r[i + 1]) * s; } return q; }) }));
    return { shapes, widthMm: o.widthMm, heightMm: H * s, points: fin.points, scale: s };
  }

  // ================================================================ 3. outline clean-up: crossings, overlaps, fill rule
  const OFF = 33554432, SPAN = 67108864; // lattice coordinates stay within ±2^25
  const cross = (ax, ay, bx, by, cx, cy) => (bx - ax) * (cy - ay) - (by - ay) * (cx - ax);
  const area2 = (r) => { let a = 0; for (let i = 0, n = r.length / 2; i < n; i++) { const j = (i + 1) % n; a += r[i * 2] * r[j * 2 + 1] - r[j * 2] * r[i * 2 + 1]; } return a; };
  /**
   * rings: flat integer lattice outlines [x0, y0, x1, y1, …] that may cross, touch, overlap or repeat. rule "nonzero" | "evenodd".
   * → flat integer outlines of exactly the filled region: filled side on the LEFT (outer outlines counter-clockwise, holes clockwise), no crossings,
   * collinear points removed. The method: cut every edge where it meets another edge or a point, merge edges that coincide, work out the winding number
   * on one side of every edge, keep the edges where "filled" changes, and join them up again.
   */
  function resolveRings(rings, rule) {
    const vmap = new Map(), VX = [], VY = [];
    const vid = (x, y) => { const k = (x + OFF) * SPAN + (y + OFF); let v = vmap.get(k); if (v === undefined) { v = VX.length; vmap.set(k, v); VX.push(x); VY.push(y); } return v; };
    let A = [], B = [];
    for (const r of rings) { const n = r.length / 2; for (let i = 0; i < n; i++) { const j = (i + 1) % n, a = vid(r[i * 2], r[i * 2 + 1]), b = vid(r[j * 2], r[j * 2 + 1]); if (a !== b) { A.push(a); B.push(b); } } }
    // ---- cut edges where they cross or touch
    const onSeg = (p, a, b) => { // is point p (an existing point, not a or b) on the segment a-b (within half a lattice step)?
      const ax = VX[a], ay = VY[a], bx = VX[b], by = VY[b], px = VX[p], py = VY[p], dx = bx - ax, dy = by - ay, l2 = dx * dx + dy * dy, dot = (px - ax) * dx + (py - ay) * dy;
      if (dot <= 0 || dot >= l2) return false; const cr = dx * (py - ay) - dy * (px - ax); return cr * cr <= 0.25 * l2;
    };
    for (let pass = 0; pass < 4; pass++) {
      const E = A.length; if (!E) break; let x0 = Infinity, y0 = Infinity, x1 = -Infinity, y1 = -Infinity, sum = 0; const bx0 = new Float64Array(E), by0 = new Float64Array(E), bx1 = new Float64Array(E), by1 = new Float64Array(E);
      for (let i = 0; i < E; i++) { const ax = VX[A[i]], ay = VY[A[i]], bx = VX[B[i]], by = VY[B[i]]; bx0[i] = Math.min(ax, bx); bx1[i] = Math.max(ax, bx); by0[i] = Math.min(ay, by); by1[i] = Math.max(ay, by); if (bx0[i] < x0) x0 = bx0[i]; if (bx1[i] > x1) x1 = bx1[i]; if (by0[i] < y0) y0 = by0[i]; if (by1[i] > y1) y1 = by1[i]; sum += Math.hypot(bx - ax, by - ay); }
      const cs = Math.max(8, sum / E * 1.5, Math.sqrt(((x1 - x0 + 1) * (y1 - y0 + 1)) / E)), grid = new Map(); let ins = 0;
      for (let i = 0; i < E; i++) for (let cx = Math.floor((bx0[i] - x0) / cs), ex = Math.floor((bx1[i] - x0) / cs); cx <= ex; cx++) for (let cy = Math.floor((by0[i] - y0) / cs), ey = Math.floor((by1[i] - y0) / cs); cy <= ey; cy++) { const k = cx * 1048576 + cy; let l = grid.get(k); if (!l) grid.set(k, (l = [])); l.push(i); if (++ins > 30000000) fail("This outline is too complex to clean up (too many edges overlap each other)."); }
      const extra = new Map(); const add = (i, v) => { let l = extra.get(i); if (!l) extra.set(i, (l = [])); l.push(v); };
      for (const [k, l] of grid) {
        const cx = Math.floor(k / 1048576), cy = k - cx * 1048576;
        for (let p = 0; p < l.length; p++) for (let q = p + 1; q < l.length; q++) {
          const i = l[p], j = l[q]; if (bx0[i] > bx1[j] || bx0[j] > bx1[i] || by0[i] > by1[j] || by0[j] > by1[i]) continue;
          if (Math.floor((Math.max(bx0[i], bx0[j]) - x0) / cs) !== cx || Math.floor((Math.max(by0[i], by0[j]) - y0) / cs) !== cy) continue; // each pair once
          const a = A[i], b = B[i], c = A[j], d = B[j]; let touched = false;
          if (c !== a && c !== b && onSeg(c, a, b)) { add(i, c); touched = true; } if (d !== a && d !== b && onSeg(d, a, b)) { add(i, d); touched = true; }
          if (a !== c && a !== d && onSeg(a, c, d)) { add(j, a); touched = true; } if (b !== c && b !== d && onSeg(b, c, d)) { add(j, b); touched = true; }
          if (touched || a === c || a === d || b === c || b === d) continue;
          const ax = VX[a], ay = VY[a], bx = VX[b], by = VY[b], cx2 = VX[c], cy2 = VY[c], dx = VX[d], dy = VY[d];
          const d1 = cross(ax, ay, bx, by, cx2, cy2), d2 = cross(ax, ay, bx, by, dx, dy), d3 = cross(cx2, cy2, dx, dy, ax, ay), d4 = cross(cx2, cy2, dx, dy, bx, by);
          if (((d1 > 0 && d2 < 0) || (d1 < 0 && d2 > 0)) && ((d3 > 0 && d4 < 0) || (d3 < 0 && d4 > 0))) { const t = d3 / (d3 - d4), v = vid(Math.round(ax + t * (bx - ax)), Math.round(ay + t * (by - ay))); add(i, v); add(j, v); }
        }
      }
      if (!extra.size) break;
      const NA = [], NB = []; let changed = false;
      for (let i = 0; i < E; i++) {
        const a = A[i], b = B[i], l = extra.get(i);
        if (!l) { NA.push(a); NB.push(b); continue; }
        const dx = VX[b] - VX[a], dy = VY[b] - VY[a], seen = new Set([a, b]), pts = []; for (const v of l) if (!seen.has(v)) { seen.add(v); pts.push([(VX[v] - VX[a]) * dx + (VY[v] - VY[a]) * dy, v]); }
        pts.sort((u, w) => u[0] - w[0]); let last = a; for (const [, v] of pts) { if (v !== last) { NA.push(last); NB.push(v); last = v; changed = true; } } if (last !== b) { NA.push(last); NB.push(b); }
      }
      A = NA; B = NB; if (!changed) break;
    }
    // ---- merge coinciding edges: net direction and weight
    const nV = VX.length, em = new Map();
    for (let i = 0; i < A.length; i++) { const a = A[i], b = B[i]; if (a === b) continue; const lo = Math.min(a, b), hi = Math.max(a, b), k = lo * nV + hi; em.set(k, (em.get(k) || 0) + (a < b ? 1 : -1)); }
    const EA = [], EB = [], ED = [];
    for (const [k, w] of em) { if (w === 0) continue; const hi = k % nV, lo = (k - hi) / nV; if (w > 0) { EA.push(lo); EB.push(hi); ED.push(w); } else { EA.push(hi); EB.push(lo); ED.push(-w); } }
    const E = EA.length; if (!E) return [];
    // ---- winding number just left of every edge (a ray to the left from the edge's middle, using the other edges)
    let ymin = Infinity, ymax = -Infinity; for (let i = 0; i < nV; i++) { if (VY[i] < ymin) ymin = VY[i]; if (VY[i] > ymax) ymax = VY[i]; }
    const nRows = Math.max(1, Math.min(4096, Math.ceil(Math.sqrt(E)))), rowH = (ymax - ymin + 1) / nRows, rows = Array.from({ length: nRows }, () => []);
    const row = (y) => Math.min(nRows - 1, Math.max(0, Math.floor((y - ymin) / rowH)));
    for (let i = 0; i < E; i++) { const ya = VY[EA[i]], yb = VY[EB[i]]; for (let r = row(Math.min(ya, yb)), re = row(Math.max(ya, yb)); r <= re; r++) rows[r].push(i); }
    const filled = rule === "evenodd" ? (w) => (w & 1) !== 0 : (w) => w !== 0, keepA = [], keepB = [];
    for (let e = 0; e < E; e++) {
      const xa = VX[EA[e]], ya = VY[EA[e]], xb = VX[EB[e]], yb = VY[EB[e]], xq = (xa + xb) / 2, yq = (ya + yb) / 2; let W = 0;
      for (const f of rows[row(yq)]) {
        if (f === e) continue; const ya2 = VY[EA[f]], yb2 = VY[EB[f]]; if ((ya2 <= yq) === (yb2 <= yq)) continue;
        const xa2 = VX[EA[f]], xb2 = VX[EB[f]], x = xa2 + ((yq - ya2) * (xb2 - xa2)) / (yb2 - ya2); if (x < xq) W += ya2 > yb2 ? ED[f] : -ED[f];
      }
      const leftSide = yb > ya || (yb === ya && xb > xa), wl = leftSide ? W : W + ED[e], wr = wl - ED[e], fl = filled(wl), fr = filled(wr);
      if (fl === fr) continue; if (fl) { keepA.push(EA[e]); keepB.push(EB[e]); } else { keepA.push(EB[e]); keepB.push(EA[e]); }
    }
    // ---- join the kept edges into outlines (at a shared point, turn so that every outline stays one piece of the filled region)
    const KE = keepA.length, outs = new Map(); for (let i = 0; i < KE; i++) { let l = outs.get(keepA[i]); if (!l) outs.set(keepA[i], (l = [])); l.push(i); }
    const used = new Uint8Array(KE), result = [], TAU = Math.PI * 2;
    for (let s = 0; s < KE; s++) {
      if (used[s]) continue; used[s] = 1; const ring = [keepA[s]]; let cur = s, guard = 0;
      for (;;) {
        const v = keepB[cur], cand = (outs.get(v) || []).filter((k) => !used[k] || k === s); if (!cand.length) break;
        let best = cand[0]; if (cand.length > 1) { const u = keepA[cur], back = Math.atan2(VY[u] - VY[v], VX[u] - VX[v]); let bd = Infinity; for (const k of cand) { const w = keepB[k], th = Math.atan2(VY[w] - VY[v], VX[w] - VX[v]); let df = (back - th) % TAU; if (df < 0) df += TAU; if (df === 0) df = TAU; if (df < bd) { bd = df; best = k; } } }
        if (best === s) break; used[best] = 1; ring.push(v); cur = best; if (++guard > KE + 2) break;
      }
      if (keepB[cur] !== ring[0] && ring.length < 3) continue; result.push(ring);
    }
    // ---- drop points that lie on a straight line between their neighbours (only where no other outline uses the point)
    const occ = new Map(); for (const r of result) for (const v of r) occ.set(v, (occ.get(v) || 0) + 1);
    const out = [];
    for (let ring of result) {
      for (let again = true; again && ring.length > 3;) { again = false; const keep = []; const n = ring.length; for (let i = 0; i < n; i++) { const p = ring[(i + n - 1) % n], v = ring[i], q = ring[(i + 1) % n]; if (occ.get(v) === 1 && cross(VX[p], VY[p], VX[v], VY[v], VX[q], VY[q]) === 0 && (VX[v] - VX[p]) * (VX[q] - VX[v]) + (VY[v] - VY[p]) * (VY[q] - VY[v]) > 0) { again = true; occ.set(v, 0); continue; } keep.push(v); } if (keep.length < 3) { ring = keep; break; } ring = keep; }
      if (ring.length < 3) continue; const flat = new Array(ring.length * 2); for (let i = 0; i < ring.length; i++) { flat[i * 2] = VX[ring[i]]; flat[i * 2 + 1] = VY[ring[i]]; }
      if (area2(flat) !== 0) out.push(flat);
    }
    return out;
  }

  // ================================================================ 4. triangles for a flat region with holes
  function newRegistry() { const map = new Map(), X = [], Y = []; return { X, Y, id(x, y) { const k = (x + OFF) * SPAN + (y + OFF); let v = map.get(k); if (v === undefined) { v = X.length; map.set(k, v); X.push(x); Y.push(y); } return v; }, fresh(x, y) { X.push(x); Y.push(y); return X.length - 1; } }; }
  /** An outline with its point numbers. A point that two outlines (or two visits of one outline) share gets its OWN number in each, so the solid stays manifold where shapes only touch at a corner. */
  function makeRing(reg, flat, pinch) { const n = flat.length / 2, ids = new Array(n); for (let i = 0; i < n; i++) { const x = flat[i * 2], y = flat[i * 2 + 1]; ids[i] = pinch && pinch.has((x + OFF) * SPAN + (y + OFF)) ? reg.fresh(x, y) : reg.id(x, y); } return { flat, ids }; }
  const pinchSet = (rings) => { const c = new Map(), out = new Set(); for (const r of rings) for (let i = 0; i < r.length; i += 2) { const k = (r[i] + OFF) * SPAN + (r[i + 1] + OFF); const n = (c.get(k) || 0) + 1; c.set(k, n); if (n > 1) out.add(k); } return out; };
  const reverseRing = (r) => { const n = r.ids.length, flat = new Array(n * 2), ids = new Array(n); for (let i = 0; i < n; i++) { const j = n - 1 - i; ids[i] = r.ids[j]; flat[i * 2] = r.flat[j * 2]; flat[i * 2 + 1] = r.flat[j * 2 + 1]; } return { flat, ids }; };
  const pipDoubled = (X, Y, poly, px2, py2) => { let c = false; for (let i = 0, j = poly.length - 1; i < poly.length; j = i++) { const yi = Y[poly[i]] * 2, yj = Y[poly[j]] * 2; if ((yi > py2) !== (yj > py2) && px2 < ((X[poly[j]] * 2 - X[poly[i]] * 2) * (py2 - yi)) / (yj - yi) + X[poly[i]] * 2) c = !c; } return c; };
  /** Joins every hole to the outline with a "bridge" so that one flat list of points remains (a bridge's two ends appear twice). */
  function bridgeHoles(reg, outer, holes) {
    const X = reg.X, Y = reg.Y; let P = outer.slice();
    const segHit = (m, c, p, q) => { // does the closed segment m-c meet the edge p-q anywhere except at a shared end?
      const mx = X[m], my = Y[m], cx = X[c], cy = Y[c], px = X[p], py = Y[p], qx = X[q], qy = Y[q];
      if ((px === mx && py === my) || (px === cx && py === cy) || (qx === mx && qy === my) || (qx === cx && qy === cy)) return false;
      const o1 = Math.sign(cross(mx, my, cx, cy, px, py)), o2 = Math.sign(cross(mx, my, cx, cy, qx, qy)), o3 = Math.sign(cross(px, py, qx, qy, mx, my)), o4 = Math.sign(cross(px, py, qx, qy, cx, cy));
      return o1 * o2 <= 0 && o3 * o4 <= 0;
    };
    // is the direction from corner c towards m inside the solid at c? (p = point before c, q = point after c; the solid is on the LEFT of the outline)
    const inCone = (p, c, q, m) => { const cc = cross(X[p], Y[p], X[c], Y[c], X[q], Y[q]), a = cross(X[p], Y[p], X[c], Y[c], X[m], Y[m]), b = cross(X[c], Y[c], X[q], Y[q], X[m], Y[m]); return cc > 0 ? a > 0 && b > 0 : !(a <= 0 && b <= 0); };
    const order = holes.map((h) => { let m = 0; for (let i = 1; i < h.length; i++) if (X[h[i]] < X[h[m]] || (X[h[i]] === X[h[m]] && Y[h[i]] < Y[h[m]])) m = i; return { h, m }; }).sort((a, b) => X[a.h[a.m]] - X[b.h[b.m]]);
    for (let oi = 0; oi < order.length; oi++) {
      const { h, m } = order[oi], later = order.slice(oi + 1).map((q) => q.h), M = h[m], cand = P.map((v, i) => i).sort((a, b) => Math.hypot(X[P[a]] - X[M], Y[P[a]] - Y[M]) - Math.hypot(X[P[b]] - X[M], Y[P[b]] - Y[M])); let pick = -1;
      const hm = h[(m + h.length - 1) % h.length], hn = h[(m + 1) % h.length];
      for (let t = 0; t < cand.length && t < 400; t++) {
        const ci = cand[t], c = P[ci]; let ok = inCone(P[(ci + P.length - 1) % P.length], c, P[(ci + 1) % P.length], M) && inCone(hm, M, hn, c);
        for (let i = 0; i < P.length && ok; i++) if (segHit(M, c, P[i], P[(i + 1) % P.length])) ok = false;
        for (let i = 0; i < h.length && ok; i++) if (segHit(M, c, h[i], h[(i + 1) % h.length])) ok = false;
        for (let k = 0; k < later.length && ok; k++) { const g = later[k]; for (let i = 0; i < g.length && ok; i++) if (segHit(M, c, g[i], g[(i + 1) % g.length])) ok = false; } // a bridge must not cut through a hole that has not been joined yet
        if (!ok) continue; const mx2 = X[M] + X[c], my2 = Y[M] + Y[c]; if (!pipDoubled(X, Y, P, mx2, my2) || pipDoubled(X, Y, h, mx2, my2)) continue; pick = ci; break;
      }
      if (pick < 0) pick = cand[0]; // no clear view found: take the nearest (the final check will report it)
      const ring = []; for (let k = 0; k <= h.length; k++) ring.push(h[(m + k) % h.length]);
      P = P.slice(0, pick + 1).concat(ring, P.slice(pick));
    }
    return P;
  }
  /** Ear clipping on one flat list of points (counter-clockwise, may repeat points). Points are never dropped, so the outline's own edges stay edges of the triangles. */
  function earClip(reg, poly) {
    const X = reg.X, Y = reg.Y, n = poly.length, tris = [], prev = new Int32Array(n), next = new Int32Array(n), v = poly; let fails = 0;
    for (let i = 0; i < n; i++) { prev[i] = (i + n - 1) % n; next[i] = (i + 1) % n; }
    const orient = (i) => cross(X[v[prev[i]]], Y[v[prev[i]]], X[v[i]], Y[v[i]], X[v[next[i]]], Y[v[next[i]]]);
    // the corners that are not clearly convex ("bad") live in a grid, so an ear only has to look at the ones near it
    let gx0 = Infinity, gy0 = Infinity, gx1 = -Infinity, gy1 = -Infinity; for (let i = 0; i < n; i++) { const x = X[v[i]], y = Y[v[i]]; if (x < gx0) gx0 = x; if (x > gx1) gx1 = x; if (y < gy0) gy0 = y; if (y > gy1) gy1 = y; }
    const cell = Math.max(1, Math.sqrt(((gx1 - gx0 + 1) * (gy1 - gy0 + 1)) / Math.max(1, n)) * 2), cells = new Map(), cellOf = new Int32Array(n).fill(-1);
    const ck = (x, y) => Math.floor((x - gx0) / cell) * 1048576 + Math.floor((y - gy0) / cell);
    const mark = (i, isBad) => { if (isBad) { if (cellOf[i] === -1) { const k = ck(X[v[i]], Y[v[i]]); let l = cells.get(k); if (!l) cells.set(k, (l = new Set())); l.add(i); cellOf[i] = k; } } else if (cellOf[i] !== -1) { const l = cells.get(cellOf[i]); if (l) { l.delete(i); if (!l.size) cells.delete(cellOf[i]); } cellOf[i] = -1; } };
    for (let i = 0; i < n; i++) if (orient(i) <= 0) mark(i, true);
    const isEar = (i) => {
      if (orient(i) <= 0) return false; const a = v[prev[i]], b = v[i], c = v[next[i]], ax = X[a], ay = Y[a], bx = X[b], by = Y[b], cx = X[c], cy = Y[c];
      const lx = Math.floor((Math.min(ax, bx, cx) - gx0) / cell), hx = Math.floor((Math.max(ax, bx, cx) - gx0) / cell), ly = Math.floor((Math.min(ay, by, cy) - gy0) / cell), hy = Math.floor((Math.max(ay, by, cy) - gy0) / cell);
      for (let gx = lx; gx <= hx; gx++) for (let gy = ly; gy <= hy; gy++) {
        const l = cells.get(gx * 1048576 + gy); if (!l) continue;
        for (const k of l) { if (k === prev[i] || k === i || k === next[i]) continue; const p = v[k], px = X[p], py = Y[p]; if ((px === ax && py === ay) || (px === bx && py === by) || (px === cx && py === cy)) continue; if (cross(ax, ay, bx, by, px, py) >= 0 && cross(bx, by, cx, cy, px, py) >= 0 && cross(cx, cy, ax, ay, px, py) >= 0) return false; }
      }
      return true;
    };
    let left = n, i = 0, since = 0;
    const clip = (k) => { tris.push([v[prev[k]], v[k], v[next[k]]]); const p = prev[k], q = next[k]; next[p] = q; prev[q] = p; left--; mark(k, false); for (const t of [p, q]) mark(t, orient(t) <= 0); i = q; since = 0; };
    while (left > 3) {
      if (isEar(i)) { clip(i); continue; } i = next[i]; if (++since > left) {
        let pick = -1; for (let k = i, c = 0; c < left; c++, k = next[k]) if (orient(k) > 0) { pick = k; break; } // no clean ear: take any convex corner
        if (pick < 0) for (let k = i, c = 0; c < left; c++, k = next[k]) if (orient(k) === 0) { pick = k; break; } // a flat corner: a zero-area triangle keeps the edges matched
        fails++; if (pick < 0) break; clip(pick);
      }
    }
    if (left === 3) tris.push([v[prev[i]], v[i], v[next[i]]]);
    return { tris, fails };
  }
  /** rings (from makeRing: flat lattice outlines, filled on the left) → triangles of the filled region; outer outlines get their holes. Returns { tris, fails, outers, holes }. */
  function triangulateRegion(reg, rings) {
    const outers = [], holes = [];
    for (const r of rings) { const a = area2(r.flat), o = { flat: r.flat, a: Math.abs(a), ids: r.ids, holes: [] }; (a > 0 ? outers : holes).push(o); }
    outers.sort((p, q) => p.a - q.a);
    for (const h of holes) {
      const fx = h.flat, mx2 = fx[0] + fx[2], my2 = fx[1] + fx[3];
      for (const o of outers) if (o.a > h.a && pipDoubled(reg.X, reg.Y, o.ids, mx2, my2)) { o.holes.push(h.ids); break; }
    }
    const tris = []; let fails = 0;
    for (const o of outers) { const poly = o.holes.length ? bridgeHoles(reg, o.ids, o.holes) : o.ids, r = earClip(reg, poly); fails += r.fails; for (const t of r.tris) tris.push(t); }
    return { tris, fails, outers: outers.length, holes: holes.length };
  }

  // ================================================================ 5. the solid
  /** Facts about a triangle mesh, measured from the triangles alone. */
  function meshStats(pos, idx) {
    const nt = idx.length / 3, edges = new Map(); let vol = 0, degenerate = 0, bad = 0;
    for (let t = 0; t < nt; t++) {
      const a = idx[t * 3], b = idx[t * 3 + 1], c = idx[t * 3 + 2]; if (a === b || b === c || c === a) { bad++; continue; }
      for (const [p, q] of [[a, b], [b, c], [c, a]]) { const k = p * 4294967296 + q; edges.set(k, (edges.get(k) || 0) + 1); }
      const ax = pos[a * 3], ay = pos[a * 3 + 1], az = pos[a * 3 + 2], bx = pos[b * 3], by = pos[b * 3 + 1], bz = pos[b * 3 + 2], cx = pos[c * 3], cy = pos[c * 3 + 1], cz = pos[c * 3 + 2];
      vol += (ax * (by * cz - bz * cy) - ay * (bx * cz - bz * cx) + az * (bx * cy - by * cx)) / 6; if (Math.abs((bx - ax) * (cy - ay) - (by - ay) * (cx - ax)) + Math.abs((by - ay) * (cz - az) - (bz - az) * (cy - ay)) + Math.abs((bz - az) * (cx - ax) - (bx - ax) * (cz - az)) === 0) degenerate++;
    }
    let open = 0, nonManifold = 0, sameWay = 0; const seen = new Set();
    for (const [k, c] of edges) { const q = k % 4294967296, p = (k - q) / 4294967296, rk = q * 4294967296 + p, r = edges.get(rk) || 0; if (c === 1 && r === 1) continue; if (c + r > 2) { nonManifold++; continue; } if (c === 2) sameWay++; else if (r === 0) open++; }
    void seen; return { triangles: nt, edges: edges.size, openEdges: open, nonManifoldEdges: nonManifold, sameWayEdges: sameWay, badTriangles: bad, zeroAreaTriangles: degenerate, volume: vol, closed: nt > 0 && bad === 0 && open === 0 && nonManifold === 0 && sameWay === 0, outward: vol > 0 };
  }
  /**
   * fl = result of flattenDoc. Builds the solid: x centred, y from 0 (bottom of the drawing) up, z from 0 (back) to depth (front, +z).
   * → { pos, idx, stats, outline (rings in mm for a preview) }
   */
  function buildSolid(fl, o) {
    o = checkOpts(o); const reg = newRegistry(), ig = GRID;
    const lat = (r) => { const a = []; let px = null, py = null; for (let i = 0; i < r.length; i += 2) { const x = Math.round(r[i] / ig), y = Math.round(r[i + 1] / ig); if (!(Math.abs(x) < OFF / 2 && Math.abs(y) < OFF / 2)) fail("The drawing is too large to build."); if (x !== px || y !== py) a.push(x, y); px = x; py = y; } if (a.length >= 4 && a[0] === a[a.length - 2] && a[1] === a[a.length - 1]) a.length -= 2; return a.length >= 6 ? a : null; };
    const parts = []; for (const sh of fl.shapes) { const rings = sh.rings.map(lat).filter(Boolean); if (rings.length) { const r = resolveRings(rings, sh.rule); if (r.length) parts.push(r); } }
    if (!parts.length) fail("Nothing solid is left after cleaning the outlines (the shapes may be too thin or too small at this width and tolerance).");
    const all = parts.length === 1 ? parts[0] : resolveRings([].concat(...parts), "nonzero"); if (!all.length) fail("Nothing solid is left after cleaning the outlines.");
    let x0 = Infinity, y0 = Infinity, x1 = -Infinity, y1 = -Infinity; for (const r of all) for (let i = 0; i < r.length; i += 2) { if (r[i] < x0) x0 = r[i]; if (r[i] > x1) x1 = r[i]; if (r[i + 1] < y0) y0 = r[i + 1]; if (r[i + 1] > y1) y1 = r[i + 1]; }
    const levels = o.base ? [0, o.baseThicknessMm, o.baseThicknessMm + o.depthMm] : [0, o.depthMm], pool = new Map(), pos = [], idx = [];
    const vtx = (id, lv) => { const k = id * 4 + lv; let v = pool.get(k); if (v === undefined) { v = pos.length / 3; pool.set(k, v); pos.push(reg.X[id] * ig, reg.Y[id] * ig, levels[lv]); } return v; };
    const cap = (tris, lv, up) => { for (const t of tris) { if (up) idx.push(vtx(t[0], lv), vtx(t[1], lv), vtx(t[2], lv)); else idx.push(vtx(t[0], lv), vtx(t[2], lv), vtx(t[1], lv)); } };
    const walls = (rings, l0, l1) => { for (const r of rings) { const m = r.ids, n = m.length; for (let i = 0; i < n; i++) { const p = m[i], q = m[(i + 1) % n]; idx.push(vtx(p, l0), vtx(q, l0), vtx(q, l1), vtx(p, l0), vtx(q, l1), vtx(p, l1)); } } };
    const pinch = pinchSet(all), fr = all.map((r) => makeRing(reg, r, pinch)), foot = triangulateRegion(reg, fr), top = levels.length - 1; let fails = foot.fails; const notes = [];
    if (!o.base) { cap(foot.tris, 0, false); cap(foot.tris, top, true); walls(fr, 0, top); }
    else {
      let mg = Math.round(o.baseMarginMm / ig); const rx0 = x0 - mg, ry0 = y0 - mg, rx1 = x1 + mg, ry1 = y1 + mg, rect = [rx0, ry0, rx1, ry0, rx1, ry1, rx0, ry1];
      const rr = makeRing(reg, rect), plate = triangulateRegion(reg, [rr, ...fr.map(reverseRing)]); fails += plate.fails; const slab = triangulateRegion(reg, [rr]);
      cap(slab.tris, 0, false); walls([rr], 0, 1); cap(plate.tris, 1, true); walls(fr, 1, 2); cap(foot.tris, 2, true);
    }
    const P = Float32Array.from(pos), I = Uint32Array.from(idx);
    if (I.length / 3 > LIMITS.MAX_TRIS) fail("The result would have " + fmt(I.length / 3) + " triangles; the limit is " + fmt(LIMITS.MAX_TRIS) + ". Use a larger tolerance or a simpler SVG.");
    const ms = meshStats(P, I);
    // centre x on 0 (the lattice is centred already for one shape; make it exact)
    const shiftX = -((x0 + x1) / 2) * ig, shiftY = -y0 * ig; for (let i = 0; i < P.length; i += 3) { P[i] += shiftX; P[i + 1] += shiftY; }
    let area = 0; for (const r of all) area += area2(r); area = (area / 2) * ig * ig;
    const outline = all.map((r) => { const q = new Float64Array(r.length); for (let i = 0; i < r.length; i += 2) { q[i] = r[i] * ig + shiftX; q[i + 1] = r[i + 1] * ig + shiftY; } return q; });
    return { pos: P, idx: I, outline, stats: { widthMm: (x1 - x0) * ig, heightMm: (y1 - y0) * ig, depthMm: levels[top], baseWidthMm: o.base ? (x1 - x0) * ig + 2 * o.baseMarginMm : null, baseHeightMm: o.base ? (y1 - y0) * ig + 2 * o.baseMarginMm : null, triangles: I.length / 3, vertices: P.length / 3, watertight: ms.closed && fails === 0, outward: ms.outward, openEdges: ms.openEdges, nonManifoldEdges: ms.nonManifoldEdges, sameWayEdges: ms.sameWayEdges, zeroAreaTriangles: ms.zeroAreaTriangles, shapes: foot.outers, holes: foot.holes, areaMm2: area, volumeMm3: ms.volume, earFailures: fails, base: o.base, notes } };
  }
  /** The whole job: SVG text + options → solid. Throws Error("plain words"). */
  function svgTo3D(text, opts) {
    const o = checkOpts(opts), doc = parseSvg(text), fl = flattenDoc(doc, o), r = buildSolid(fl, o);
    r.stats.points = fl.points; r.stats.ignored = doc.ignored; r.stats.elements = doc.elements; r.stats.viewBox = doc.viewBox; r.stats.tolMm = o.tolMm;
    return r;
  }

  // ================================================================ 6. the replayable op
  function toB64(u8) { if (typeof Buffer !== "undefined") return Buffer.from(u8.buffer, u8.byteOffset, u8.byteLength).toString("base64"); let s = ""; for (let i = 0; i < u8.length; i += 0x8000) s += String.fromCharCode.apply(null, u8.subarray(i, i + 0x8000)); return btoa(s); }
  function fromB64(str) { if (typeof str !== "string" || /[^A-Za-z0-9+/=]/.test(str)) throw new Error("svg3d_add: a data field is not valid base64."); if (typeof Buffer !== "undefined") { const b = Buffer.from(str, "base64"); return new Uint8Array(b.buffer.slice(b.byteOffset, b.byteOffset + b.byteLength)); } const s = atob(str), u = new Uint8Array(s.length); for (let i = 0; i < s.length; i++) u[i] = s.charCodeAt(i); return u; }
  const encode = (a) => toB64(new Uint8Array(a.buffer.slice(a.byteOffset, a.byteOffset + a.byteLength)));
  /** The finished solid → the fields of an svg3d_add operation. */
  function encodeResult(r, name) { return { op: OP, name: name || "SVG shape", pos: encode(r.pos), idx: encode(r.idx), nverts: r.pos.length / 3, ntris: r.idx.length / 3 }; }
  function decodeData(op) {
    const pu = fromB64(op.pos), iu = fromB64(op.idx); if (pu.length % 12) throw new Error("svg3d_add: bad point data."); if (iu.length % 12) throw new Error("svg3d_add: bad triangle data.");
    const pos = new Float32Array(pu.buffer, pu.byteOffset, pu.length / 4), idx = new Uint32Array(iu.buffer, iu.byteOffset, iu.length / 4), nv = pos.length / 3;
    if (nv < 4 || idx.length < 12) throw new Error("svg3d_add: the shape is empty."); if (nv !== op.nverts || idx.length / 3 !== op.ntris) throw new Error("svg3d_add: the counts do not match the data.");
    if (nv > 2000000 || idx.length / 3 > LIMITS.MAX_TRIS) throw new Error("svg3d_add: the data is too big.");
    for (let i = 0; i < pos.length; i++) if (!Number.isFinite(pos[i])) throw new Error("svg3d_add: a point is not a number.");
    for (let i = 0; i < idx.length; i++) if (!(idx[i] < nv)) throw new Error("svg3d_add: a triangle uses a point that does not exist.");
    return { pos, idx };
  }
  if (C && C.registerOp) {
    C.registerOp(OP, { doc: "INTERNAL (written by the SVG to 3D tool, not for AI use): adds a finished solid made from an SVG picture as a new part (points and triangles as base64), standing on the floor beside the model unless x / y / z are given.", args: { pos: "string!", idx: "string!", nverts: "number!", ntris: "number!", name: "string", x: "number", y: "number", z: "number" } }, (m, op) => {
      const d = decodeData(op), pos = Float32Array.from(d.pos), idx = Uint32Array.from(d.idx), part = C.newPart(String(op.name || "SVG shape").slice(0, 60), pos, idx, [0.75, 0.75, 0.78]), box = C.partBox ? C.partBox(part) : null, cur = C.modelBox(m);
      const sz = box.size, x = op.x !== undefined ? op.x : cur ? cur.max[0] + sz[0] / 2 + 10 : 0, y = op.y !== undefined ? op.y : cur ? cur.min[1] : 0, z = op.z !== undefined ? op.z : cur ? cur.center[2] : 0;
      const dx = x - box.center[0], dy = y - box.min[1], dz = z - box.center[2]; for (let i = 0; i < pos.length; i += 3) { pos[i] += dx; pos[i + 1] += dy; pos[i + 2] += dz; }
      let nm = part.name, k = 1; while (m.parts.some((q) => q.name === nm)) nm = part.name + " " + ++k; part.name = nm; m.parts.push(part); return m;
    }, false);
    C.EXTRA_CHECK = C.EXTRA_CHECK || {}; C.EXTRA_CHECK[OP] = (op) => { try { decodeData(op); } catch (e) { return e.message; } return null; };
  }

  // ================================================================ 7. the dialog (browser only)
  if (typeof window !== "undefined" && window.SyokMesh3DExt) {
    const css = "font:13px/1.45 system-ui,sans-serif;color:#E5E1F5;";
    const el = (tag, style, text) => { const e = document.createElement(tag); if (style) e.style.cssText = style; if (text !== undefined) e.textContent = text; return e; };
    const btn = (label, primary) => { const b = el("button", "padding:5px 12px;border-radius:7px;border:1px solid #3a3358;font:inherit;cursor:pointer;color:#fff;" + (primary ? "background:linear-gradient(135deg,#7C3AED,#6366F1);border-color:transparent;" : "background:#14101F;"), label); b.type = "button"; return b; };
    const inputCss = "width:78px;background:#14101F;color:#E5E1F5;border:1px solid #3a3358;border-radius:6px;padding:3px 6px;font:inherit;";
    function openDialog(api, ctx) {
      const a = ctx.needModel(); if (!a) return; if (document.getElementById("m3svDlg")) return;
      const back = el("div", "position:fixed;inset:0;z-index:10000;background:rgba(7,5,14,.72);display:flex;align-items:center;justify-content:center;"); back.id = "m3svDlg";
      const box = el("div", css + "background:#07050E;border:1px solid #2b2446;border-radius:12px;padding:14px 16px;width:min(520px,94vw);max-height:92vh;overflow:auto;box-shadow:0 12px 40px rgba(0,0,0,.6);"); box.setAttribute("role", "dialog"); box.setAttribute("aria-label", "SVG to 3D");
      box.appendChild(el("div", "font-size:15px;font-weight:600;margin-bottom:4px;", "🔷 SVG to 3D (logo or shape)"));
      box.appendChild(el("div", "color:#a79fc7;margin-bottom:8px;", "Turns the filled shapes of an SVG picture into one solid 3D part. It runs on this computer; nothing is sent anywhere. Only fills are made: outlines (strokes), text, images, gradients' colours and filters are skipped, and you are told what was skipped. Limits: SVG up to 2 MB, up to 200,000 points after curves are flattened."));
      const pick = el("div", "display:flex;gap:8px;align-items:center;margin-bottom:6px;"), file = el("input"); file.type = "file"; file.accept = ".svg,image/svg+xml"; file.hidden = true; file.id = "m3svFile";
      const open = btn("Choose .svg file…"); pick.append(open, file, el("span", "color:#a79fc7;", "or paste the SVG text here:")); box.appendChild(pick);
      const ta = el("textarea", "width:100%;box-sizing:border-box;height:96px;background:#14101F;color:#E5E1F5;border:1px solid #3a3358;border-radius:6px;padding:6px;font:12px/1.35 ui-monospace,monospace;resize:vertical;"); ta.id = "m3svText"; ta.placeholder = "<svg viewBox=\"0 0 100 100\" …>"; ta.spellcheck = false; box.appendChild(ta);
      const grid = el("div", "display:grid;grid-template-columns:repeat(2,minmax(0,1fr));gap:6px 14px;margin:8px 0;"); box.appendChild(grid);
      const field = (id, label, val, step) => { const r = el("label", "display:flex;align-items:center;justify-content:space-between;gap:6px;"), i = el("input", inputCss); i.type = "number"; i.id = id; i.value = val; i.step = step || "any"; r.append(el("span", "", label), i); grid.appendChild(r); return i; };
      const fW = field("m3svW", "Width (mm)", DEFAULTS.widthMm), fD = field("m3svD", "Depth (mm)", DEFAULTS.depthMm), fT = field("m3svT", "Curve tolerance (mm)", DEFAULTS.tolMm);
      const chk = (id, label) => { const r = el("label", "display:flex;align-items:center;gap:6px;"), i = el("input"); i.type = "checkbox"; i.id = id; r.append(i, el("span", "", label)); grid.appendChild(r); return i; };
      const fM = chk("m3svMirror", "Mirror (flip for stamps)"), fB = chk("m3svBase", "Add a base plate"), fBT = field("m3svBT", "Plate thickness (mm)", DEFAULTS.baseThicknessMm), fBM = field("m3svBM", "Plate margin (mm)", DEFAULTS.baseMarginMm);
      const cv = el("canvas", "display:none;width:100%;height:110px;background:#0d0a18;border:1px solid #2b2446;border-radius:6px;margin:4px 0;"); cv.width = 480; cv.height = 110; box.appendChild(cv);
      const msg = el("div", "margin:6px 0;min-height:18px;white-space:pre-wrap;"); msg.id = "m3svMsg"; box.appendChild(msg);
      const btns = el("div", "display:flex;gap:8px;justify-content:flex-end;margin-top:8px;"), go = btn("Make 3D preview", true), use = btn("Use this result", true), close = btn("Close"); use.style.display = "none"; btns.append(close, use, go); box.appendChild(btns);
      back.appendChild(box); document.body.appendChild(back);
      let result = null, closed = false;
      const shut = () => { closed = true; document.removeEventListener("keydown", onKey, true); back.remove(); };
      const onKey = (e) => { if (e.key === "Escape") { e.stopPropagation(); shut(); } };
      document.addEventListener("keydown", onKey, true); close.addEventListener("click", shut); back.addEventListener("mousedown", (e) => { if (e.target === back) shut(); });
      const say = (t, bad) => { msg.style.color = bad ? "#fca5a5" : "#E5E1F5"; msg.textContent = t; };
      open.addEventListener("click", () => file.click());
      file.addEventListener("change", () => { const f = file.files && file.files[0]; file.value = ""; if (!f) return; if (f.size > LIMITS.MAX_BYTES) { say("That file is " + (f.size / 1048576).toFixed(1) + " MB; the limit is 2 MB. Nothing was read.", true); return; } const rd = new FileReader(); rd.onload = () => { ta.value = String(rd.result || ""); result = null; use.style.display = "none"; say("Loaded " + f.name.replace(/[^\w. -]/g, "").slice(0, 60) + ". Press “Make 3D preview”."); }; rd.onerror = () => say("That file could not be read.", true); rd.readAsText(f); });
      ta.addEventListener("input", () => { result = null; use.style.display = "none"; });
      const draw = (r) => {
        const g = cv.getContext("2d"), W = cv.width, H = cv.height; g.clearRect(0, 0, W, H); const w = r.stats.widthMm, h = r.stats.heightMm, s = Math.min((W - 16) / w, (H - 16) / h); g.fillStyle = "#8b7cf6"; g.beginPath();
        for (const ring of r.outline) { for (let i = 0; i < ring.length; i += 2) { const x = W / 2 + (ring[i]) * s, y = H - 8 - ring[i + 1] * s - (H - 16 - h * s) / 2; if (i === 0) g.moveTo(x, y); else g.lineTo(x, y); } g.closePath(); }
        g.fill("evenodd"); cv.style.display = "block";
      };
      const describe = (r) => {
        const s = r.stats, L = ["Size: " + (s.base ? s.baseWidthMm : s.widthMm).toFixed(1) + " × " + (s.base ? s.baseHeightMm : s.heightMm).toFixed(1) + " × " + s.depthMm.toFixed(1) + " mm" + (s.base ? " (including the base plate)" : "") + ".", "Triangles: " + fmt(s.triangles) + " (from " + fmt(s.points) + " flattened path points).", "Watertight (closed solid): " + (s.watertight ? "yes" : "NO — " + fmt(s.openEdges + s.nonManifoldEdges + s.sameWayEdges) + " edges are not shared by exactly two triangles; check it with Tools ▸ Print check before printing") + ".", "Separate shapes: " + fmt(s.shapes) + ", holes kept: " + fmt(s.holes) + "."];
        L.push(s.ignored.length ? "Ignored: " + s.ignored.join("; ") + "." : "Nothing was ignored."); if (s.notes && s.notes.length) L.push(s.notes.join(" ")); return L.join("\n");
      };
      go.addEventListener("click", () => {
        result = null; use.style.display = "none"; cv.style.display = "none"; say("Working…");
        setTimeout(() => {
          if (closed) return;
          try {
            const r = svgTo3D(ta.value, { widthMm: fW.value, depthMm: fD.value, tolMm: fT.value, mirror: fM.checked, base: fB.checked, baseThicknessMm: fBT.value, baseMarginMm: fBM.value });
            result = r; say(describe(r), !r.stats.watertight); draw(r); use.style.display = r.stats.watertight ? "" : "none"; go.textContent = "Update preview";
          } catch (err) { say("Could not make a 3D shape: " + err.message, true); }
        }, 20);
      });
      use.addEventListener("click", () => {
        if (!result) return;
        try {
          const rs = result.stats, op = encodeResult(result, "SVG shape");
          const ok = ctx.run([op], "Added an SVG shape (" + (rs.base ? rs.baseWidthMm : rs.widthMm).toFixed(1) + " × " + (rs.base ? rs.baseHeightMm : rs.heightMm).toFixed(1) + " × " + rs.depthMm.toFixed(1) + " mm" + (rs.base ? ", including the base plate" : "") + ", " + fmt(rs.triangles) + " triangles).");
          if (!ok) { say("Nothing was added. The reason is shown in the message bar above; fix it and press the button again.", true); return; }
          use.style.display = "none"; result = null; say("Done. The shape was added as a new part. Use Undo (Ctrl+Z) to remove it.");
        } catch (err) { say("Could not add it: " + err.message, true); }
      });
    }
    window.SyokMesh3DExt.add({ id: "svg-3d", menu: "Add", label: "🔷 SVG to 3D (logo or shape)…", run: openDialog });
  }

  const api = { parseSvg, flattenDoc, flattenUser, resolveRings, triangulateRegion, bridgeHoles, earClip, newRegistry, makeRing, pinchSet, meshStats, buildSolid, svgTo3D, encodeResult, decodeData, pathToSubpaths, parseTransform, arcToCubics, LIMITS, DEFAULTS, OP, GRID };
  if (typeof module !== "undefined" && module.exports) module.exports = api;
  root.SyokMesh3DSvg = Object.assign(root.SyokMesh3DSvg || {}, api);
})(typeof window !== "undefined" ? window : globalThis);
