/*
 * Syok AI — 🧊 3D Studio: "🧱 Texture lab (maps from a picture)…" under the Tools menu.
 * Written for this studio, MIT licence. Clean-room: plain maths only, no code from other products, no libraries.
 *
 * From ONE picture it makes four small pictures that game engines and render programs use as material maps, and it checks whether the
 * picture tiles without a visible seam:
 *
 *   height map     luminance (0.2126 R + 0.7152 G + 0.0722 B, transparent counts as white) → optional box blur → contrast around 0.5 → optional invert
 *   normal map     3×3 Sobel on the height map → tangent-space normal, encoded byte = round((n × 0.5 + 0.5) × 255); flat = (128, 128, 255)
 *                  strength s: n = normalize(−s·gx, ±s·gy, 1) with gx, gy = Sobel / 8 (height change per pixel, height 0..1); +x = right.
 *                  OpenGL style: green = "up" (picture row index goes DOWN, so green = +s·gy). DirectX style: green flipped.
 *   roughness map  local contrast = standard deviation of the height in a (2r+1)² window; t = min(1, std / 0.25); roughness = min + (max − min) · t
 *   AO-like map    "cavity" shading, cheap: ao = 1 − min(1, k · max(0, mean(window) − height)); points lower than their surroundings get darker
 *   seamless check mean absolute difference (0..255, RGB) between the left and right edge columns and between the top and bottom edge rows,
 *                  next to the typical difference between two NEIGHBOURING pixels (a picture that tiles has an edge difference of that size)
 *   make seamless  offset by half + cross-fade (see makeSeamless). It is a repair for photos and noise, not magic: it can show a soft ghost.
 *
 * Exposed for tests: refuseImage, settingsProblem, withDefaults, luminance, boxMean, heightMap, normalMap, roughnessMap, aoMap, edgeDiff,
 * makeSeamless, tilePreview, makeAll. Units: pixels. Pictures are RGBA arrays (Uint8ClampedArray / Uint8Array), row 0 = top.
 * Honest limits (also shown in the dialog): big pictures are downsized to 2048 px on the long side; pictures over 30 megapixels and files over
 * 100 MB are refused before they are opened; everything stays on this computer; "Use on this part" puts the normal,
 * roughness or shading map on the part that is selected (it must have a UV map) as one step you can undo (mesh3d-maps.js). The height map is download-only.
 */
(function (root) {
  "use strict";
  const LIMITS = { MAX_PIXELS: 30e6, MAX_FILE_BYTES: 100 * 1048576, MIN_SIDE: 4, WORK_MAX_SIDE: 2048, CONTRAST_MIN: 0.1, CONTRAST_MAX: 5, BLUR_MAX: 32, STRENGTH_MIN: 0.1, STRENGTH_MAX: 50, ROUGH_RADIUS_MAX: 32, AO_RADIUS_MAX: 64, AO_STRENGTH_MIN: 0.1, AO_STRENGTH_MAX: 20, BLEND_MIN: 1, BLEND_MAX: 40 };
  const DEFAULTS = { contrast: 1, blur: 0, invert: false, strength: 4, directx: false, wrap: false, roughMin: 0.3, roughMax: 1, roughRadius: 4, ao: true, aoRadius: 8, aoStrength: 4, blendPct: 20 };
  const REF_STD = 0.25;
  const isNum = (v) => typeof v === "number" && Number.isFinite(v);
  const isInt = (v) => Number.isInteger(v);
  const clamp01 = (v) => (v < 0 ? 0 : v > 1 ? 1 : v);
  const fmt = (n) => Math.round(n).toLocaleString("en-US");

  // ---------------------------------------------------------------- refusing bad input, in plain words
  /** Why a picture cannot be used, or null. `rgba` may be undefined when only the size is known (header check before decoding). */
  function refuseImage(rgba, w, h) {
    if (!isInt(w) || !isInt(h) || w < 1 || h < 1) return "The picture has no size.";
    if (w * h > LIMITS.MAX_PIXELS) return "This picture is " + (w * h / 1e6).toFixed(1) + " megapixels. Pictures over 30 megapixels are refused; make it smaller first.";
    if (w < LIMITS.MIN_SIDE || h < LIMITS.MIN_SIDE) return "The picture is only " + w + " × " + h + " pixels. The texture lab needs at least " + LIMITS.MIN_SIDE + " × " + LIMITS.MIN_SIDE + " pixels.";
    if (rgba !== undefined && (!rgba || typeof rgba.length !== "number" || rgba.length !== w * h * 4)) return "The picture data does not match its size.";
    return null;
  }
  function withDefaults(o) { const r = Object.assign({}, DEFAULTS); if (o) for (const k of Object.keys(DEFAULTS)) if (o[k] !== undefined) r[k] = o[k]; return r; }
  /** Settings that cannot be used (plain words), or null. */
  function settingsProblem(o) {
    const s = withDefaults(o), L = LIMITS;
    for (const k of ["contrast", "blur", "strength", "roughMin", "roughMax", "roughRadius", "aoRadius", "aoStrength", "blendPct"]) if (!isNum(s[k])) return "The setting “" + k + "” is not a number.";
    for (const k of ["invert", "directx", "wrap", "ao"]) if (typeof s[k] !== "boolean") return "The setting “" + k + "” must be on or off.";
    if (s.contrast < L.CONTRAST_MIN || s.contrast > L.CONTRAST_MAX) return "Contrast must be from " + L.CONTRAST_MIN + " to " + L.CONTRAST_MAX + ".";
    if (!isInt(s.blur) || s.blur < 0 || s.blur > L.BLUR_MAX) return "Blur must be a whole number of pixels from 0 to " + L.BLUR_MAX + " (0 = none).";
    if (s.strength < L.STRENGTH_MIN || s.strength > L.STRENGTH_MAX) return "Normal strength must be from " + L.STRENGTH_MIN + " to " + L.STRENGTH_MAX + ".";
    if (s.roughMin < 0 || s.roughMin > 1 || s.roughMax < 0 || s.roughMax > 1) return "Roughness minimum and maximum must be from 0 to 1.";
    if (s.roughMin > s.roughMax) return "The roughness minimum must not be bigger than the maximum.";
    if (!isInt(s.roughRadius) || s.roughRadius < 1 || s.roughRadius > L.ROUGH_RADIUS_MAX) return "The roughness window radius must be a whole number from 1 to " + L.ROUGH_RADIUS_MAX + " pixels.";
    if (!isInt(s.aoRadius) || s.aoRadius < 1 || s.aoRadius > L.AO_RADIUS_MAX) return "The shading radius must be a whole number from 1 to " + L.AO_RADIUS_MAX + " pixels.";
    if (s.aoStrength < L.AO_STRENGTH_MIN || s.aoStrength > L.AO_STRENGTH_MAX) return "The shading strength must be from " + L.AO_STRENGTH_MIN + " to " + L.AO_STRENGTH_MAX + ".";
    if (s.blendPct < L.BLEND_MIN || s.blendPct > L.BLEND_MAX) return "The blend width must be from " + L.BLEND_MIN + " to " + L.BLEND_MAX + " percent of the picture.";
    return null;
  }

  // ---------------------------------------------------------------- the maps
  /** Brightness 0..1 per pixel (Float64), row 0 = top. Transparent pixels count as white. */
  function luminance(rgba, w, h) {
    const bad = refuseImage(rgba, w, h); if (bad) throw new Error(bad);
    const out = new Float64Array(w * h);
    for (let i = 0, o = 0; i < out.length; i++, o += 4) { const a = rgba[o + 3] / 255, r = rgba[o] * a + 255 * (1 - a), g = rgba[o + 1] * a + 255 * (1 - a), b = rgba[o + 2] * a + 255 * (1 - a); out[i] = (0.2126 * r + 0.7152 * g + 0.0722 * b) / 255; }
    return out;
  }
  const edgeIndex = (i, n, wrap) => (wrap ? ((i % n) + n) % n : i < 0 ? 0 : i >= n ? n - 1 : i);
  /** Box mean over a (2r+1) × (2r+1) window; outside the picture the edge pixel repeats (wrap = false) or the picture repeats (wrap = true). r = 0 returns a copy. */
  function boxMean(src, w, h, r, wrap) {
    if (!(r >= 1)) return Float64Array.from(src);
    const win = 2 * r + 1, tmp = new Float64Array(w * h), out = new Float64Array(w * h), P = new Float64Array(Math.max(w, h) + 2 * r + 1);
    for (let y = 0; y < h; y++) {
      P[0] = 0; for (let i = 0; i < w + 2 * r; i++) P[i + 1] = P[i] + src[y * w + edgeIndex(i - r, w, wrap)];
      for (let x = 0; x < w; x++) tmp[y * w + x] = (P[x + win] - P[x]) / win;
    }
    for (let x = 0; x < w; x++) {
      P[0] = 0; for (let i = 0; i < h + 2 * r; i++) P[i + 1] = P[i] + tmp[edgeIndex(i - r, h, wrap) * w + x];
      for (let y = 0; y < h; y++) out[y * w + x] = (P[y + win] - P[y]) / win;
    }
    return out;
  }
  /** Height map (Float64, 0..1): luminance → blur → (v − 0.5) × contrast + 0.5 clamped → invert. */
  function heightMap(rgba, w, h, o) {
    const s = withDefaults(o), why = settingsProblem(s); if (why) throw new Error(why);
    let v = luminance(rgba, w, h); if (s.blur > 0) v = boxMean(v, w, h, s.blur, s.wrap);
    for (let i = 0; i < v.length; i++) { let x = clamp01((v[i] - 0.5) * s.contrast + 0.5); if (s.invert) x = 1 - x; v[i] = x; }
    return v;
  }
  /** Normal map as RGBA bytes (alpha 255). See the header for the exact rule. */
  function normalMap(height, w, h, o) {
    const s = withDefaults(o), why = settingsProblem(s); if (why) throw new Error(why);
    if (!height || height.length !== w * h || w < 1 || h < 1) throw new Error("The height map does not match its size.");
    const out = new Uint8ClampedArray(w * h * 4), wrap = s.wrap, k = s.strength, flip = s.directx ? -1 : 1;
    for (let y = 0; y < h; y++) {
      const ym = edgeIndex(y - 1, h, wrap) * w, y0 = y * w, yp = edgeIndex(y + 1, h, wrap) * w;
      for (let x = 0; x < w; x++) {
        const xm = edgeIndex(x - 1, w, wrap), xp = edgeIndex(x + 1, w, wrap);
        const gx = ((height[ym + xp] + 2 * height[y0 + xp] + height[yp + xp]) - (height[ym + xm] + 2 * height[y0 + xm] + height[yp + xm])) / 8;
        const gy = ((height[yp + xm] + 2 * height[yp + x] + height[yp + xp]) - (height[ym + xm] + 2 * height[ym + x] + height[ym + xp])) / 8;
        let nx = -k * gx, ny = flip * k * gy, nz = 1; const len = Math.sqrt(nx * nx + ny * ny + nz * nz); nx /= len; ny /= len; nz /= len;
        const o4 = (y * w + x) * 4; out[o4] = Math.round((nx * 0.5 + 0.5) * 255); out[o4 + 1] = Math.round((ny * 0.5 + 0.5) * 255); out[o4 + 2] = Math.round((nz * 0.5 + 0.5) * 255); out[o4 + 3] = 255;
      }
    }
    return out;
  }
  /** Roughness map as 0..1 floats: local standard deviation of the height in the window → min..max. */
  function roughnessMap(height, w, h, o) {
    const s = withDefaults(o), why = settingsProblem(s); if (why) throw new Error(why);
    const sq = new Float64Array(height.length); for (let i = 0; i < sq.length; i++) sq[i] = height[i] * height[i];
    const m = boxMean(height, w, h, s.roughRadius, s.wrap), m2 = boxMean(sq, w, h, s.roughRadius, s.wrap), out = new Float64Array(height.length);
    for (let i = 0; i < out.length; i++) { const sd = Math.sqrt(Math.max(0, m2[i] - m[i] * m[i])); out[i] = s.roughMin + (s.roughMax - s.roughMin) * Math.min(1, sd / REF_STD); }
    return out;
  }
  /** AO-like (cavity) map as 0..1 floats: 1 = open, darker = lower than the surroundings. */
  function aoMap(height, w, h, o) {
    const s = withDefaults(o), why = settingsProblem(s); if (why) throw new Error(why);
    const m = boxMean(height, w, h, s.aoRadius, s.wrap), out = new Float64Array(height.length);
    for (let i = 0; i < out.length; i++) out[i] = 1 - Math.min(1, s.aoStrength * Math.max(0, m[i] - height[i]));
    return out;
  }
  /** Float 0..1 → grey RGBA bytes. */
  function greyRGBA(v, w, h) { const out = new Uint8ClampedArray(w * h * 4); for (let i = 0; i < v.length; i++) { const b = Math.round(clamp01(v[i]) * 255); out[i * 4] = out[i * 4 + 1] = out[i * 4 + 2] = b; out[i * 4 + 3] = 255; } return out; }

  // ---------------------------------------------------------------- seamless check and repair
  /** Mean absolute difference (0..255, RGB average) between left/right edge columns and top/bottom edge rows, plus the typical difference between neighbouring pixels. */
  function edgeDiff(rgba, w, h) {
    const bad = refuseImage(rgba, w, h); if (bad) throw new Error(bad);
    let lr = 0, tb = 0, nxs = 0, nys = 0;
    for (let y = 0; y < h; y++) { const a = y * w * 4, b = (y * w + w - 1) * 4; for (let c = 0; c < 3; c++) lr += Math.abs(rgba[a + c] - rgba[b + c]); }
    for (let x = 0; x < w; x++) { const a = x * 4, b = ((h - 1) * w + x) * 4; for (let c = 0; c < 3; c++) tb += Math.abs(rgba[a + c] - rgba[b + c]); }
    for (let y = 0; y < h; y++) for (let x = 0; x < w - 1; x++) { const a = (y * w + x) * 4; for (let c = 0; c < 3; c++) nxs += Math.abs(rgba[a + c] - rgba[a + 4 + c]); }
    for (let y = 0; y < h - 1; y++) for (let x = 0; x < w; x++) { const a = (y * w + x) * 4; for (let c = 0; c < 3; c++) nys += Math.abs(rgba[a + c] - rgba[a + w * 4 + c]); }
    const neighbourX = nxs / (3 * h * (w - 1)), neighbourY = nys / (3 * w * (h - 1));
    return { leftRight: lr / (3 * h), topBottom: tb / (3 * w), neighbourX, neighbourY, neighbour: (neighbourX + neighbourY) / 2 };
  }
  const smooth = (t) => { t = clamp01(t); return t * t * (3 - 2 * t); };
  /** One axis of the repair, along x. out(x,y) = a(x) · P(x,y) + (1 − a(x)) · P((x + ⌊w/2⌋) mod w, y), a(x) = smoothstep(min(x, w−1−x) / B). */
  function seamX(src, w, h, B) {
    const out = new Float64Array(src.length), sx = Math.floor(w / 2);
    for (let x = 0; x < w; x++) {
      const a = smooth(Math.min(x, w - 1 - x) / B), xs = (x + sx) % w;
      for (let y = 0; y < h; y++) for (let c = 0; c < 4; c++) out[(y * w + x) * 4 + c] = a * src[(y * w + x) * 4 + c] + (1 - a) * src[(y * w + xs) * 4 + c];
    }
    return out;
  }
  function seamY(src, w, h, B) {
    const out = new Float64Array(src.length), sy = Math.floor(h / 2);
    for (let y = 0; y < h; y++) {
      const a = smooth(Math.min(y, h - 1 - y) / B), ys = (y + sy) % h;
      for (let x = 0; x < w; x++) for (let c = 0; c < 4; c++) out[(y * w + x) * 4 + c] = a * src[(y * w + x) * 4 + c] + (1 - a) * src[(ys * w + x) * 4 + c];
    }
    return out;
  }
  /**
   * Make a picture tile. Method (documented, own): for each axis in turn (x, then y), blend the picture P with a copy of itself shifted by half
   * its size (the shifted copy S has no seam at its own edges, because its edge pixels were neighbours in P, but has a seam in its middle).
   * result = a · P + (1 − a) · S, where a = 0 exactly on the two edge lines (so the result there IS S and tiles perfectly), rising smoothly
   * (smoothstep) to 1 over B = blendPct % of the size, and a = 1 around the middle (so the seam of S is replaced by P, which is smooth there).
   * The cross-fade zone mixes two different parts of the picture, so a soft ghost can show there; a smaller width shows less ghost but a
   * harder transition. The horizontal step keeps the left/right fit when the vertical step follows, because both columns get the same weights.
   */
  function makeSeamless(rgba, w, h, o) {
    const s = withDefaults(o), bad = refuseImage(rgba, w, h); if (bad) throw new Error(bad);
    if (!isNum(s.blendPct) || s.blendPct < LIMITS.BLEND_MIN || s.blendPct > LIMITS.BLEND_MAX) throw new Error("The blend width must be from " + LIMITS.BLEND_MIN + " to " + LIMITS.BLEND_MAX + " percent of the picture.");
    const Bx = Math.max(1, Math.round((s.blendPct / 100) * w)), By = Math.max(1, Math.round((s.blendPct / 100) * h));
    const f = seamY(seamX(Float64Array.from(rgba), w, h, Bx), w, h, By), out = new Uint8ClampedArray(rgba.length);
    for (let i = 0; i < out.length; i++) out[i] = Math.round(f[i]);
    return out;
  }
  /** 2 × 2 copies of the picture side by side (RGBA, size 2w × 2h). */
  function tilePreview(rgba, w, h) {
    const W = 2 * w, out = new Uint8ClampedArray(W * 2 * h * 4);
    for (let y = 0; y < 2 * h; y++) for (let x = 0; x < W; x++) { const a = ((y % h) * w + (x % w)) * 4, b = (y * W + x) * 4; out[b] = rgba[a]; out[b + 1] = rgba[a + 1]; out[b + 2] = rgba[a + 2]; out[b + 3] = rgba[a + 3]; }
    return out;
  }
  const stat = (v) => { let mn = Infinity, mx = -Infinity, sum = 0; for (let i = 0; i < v.length; i++) { const x = v[i]; if (x < mn) mn = x; if (x > mx) mx = x; sum += x; } return { min: mn, max: mx, mean: sum / v.length }; };
  /** Everything: { height (Float64), heightRGBA, normalRGBA, roughRGBA, aoRGBA|null, stats } or throws Error("plain words"). */
  function makeAll(rgba, w, h, o) {
    const bad = refuseImage(rgba, w, h); if (bad) throw new Error(bad);
    const s = withDefaults(o), why = settingsProblem(s); if (why) throw new Error(why);
    const height = heightMap(rgba, w, h, s), normalRGBA = normalMap(height, w, h, s), rough = roughnessMap(height, w, h, s), ao = s.ao ? aoMap(height, w, h, s) : null;
    let nzSum = 0, nzMin = 255; for (let i = 0; i < w * h; i++) { const z = normalRGBA[i * 4 + 2]; nzSum += z; if (z < nzMin) nzMin = z; }
    const hs = stat(height), rs = stat(rough);
    const stats = {
      w, h, height: hs, rough: rs, ao: ao ? stat(ao) : null,
      normal: { meanBlue: nzSum / (w * h), minBlue: nzMin, maxTiltDeg: Math.acos(Math.max(0, Math.min(1, (nzMin / 255 * 2 - 1)))) * 180 / Math.PI },
      edges: edgeDiff(rgba, w, h),
    };
    return { height, heightRGBA: greyRGBA(height, w, h), normalRGBA, roughRGBA: greyRGBA(rough, w, h), aoRGBA: ao ? greyRGBA(ao, w, h) : null, stats };
  }

  // ---------------------------------------------------------------- the dialog (browser only)
  if (typeof window !== "undefined" && window.SyokMesh3DExt) {
    const BASE = "color:#E5E1F5;font-family:system-ui,sans-serif;font-size:13px;line-height:1.4;";
    const el = (tag, style, text) => { const e = document.createElement(tag); e.style.cssText = BASE + (style || ""); if (text !== undefined) e.textContent = text; return e; };
    const btn = (label, primary) => { const b = el("button", "padding:5px 12px;border-radius:7px;border:1px solid #3a3358;cursor:pointer;" + (primary ? "background:linear-gradient(135deg,#7C3AED,#6366F1);border-color:transparent;color:#fff;" : "background:#14101F;"), label); b.type = "button"; return b; };
    const inputCss = "background:#14101F;border:1px solid #3a3358;border-radius:6px;padding:3px 6px;";

    /** Picture file → { rgba, w, h } in the browser. Size and header are checked BEFORE the picture is decoded; the long side is capped at 2048 px. */
    async function decodeFile(file) {
      if (!file) throw new Error("No picture was chosen.");
      if (!/^image\//.test(file.type || "") && !/\.(png|jpe?g|webp|gif|bmp)$/i.test(file.name || "")) throw new Error("That does not look like a picture. Use a PNG, JPEG, WebP, GIF or BMP file.");
      if (file.size > LIMITS.MAX_FILE_BYTES) throw new Error("This file is " + (file.size / 1048576).toFixed(0) + " MB. Picture files over " + (LIMITS.MAX_FILE_BYTES / 1048576) + " MB are refused; save a smaller copy first.");
      const Lp = root.SyokMesh3DLithophane; if (!Lp || !Lp.peekFile) throw new Error("The size check is not available, so the picture was not opened.");
      const d = await Lp.peekFile(file); if (!d) throw new Error(Lp.NO_SIZE);
      const why0 = refuseImage(undefined, d.w, d.h); if (why0) throw new Error(why0);
      let bmp; try { bmp = await createImageBitmap(file); } catch (e) { throw new Error("This picture could not be read. Try saving it again as PNG or JPEG."); }
      const w0 = bmp.width, h0 = bmp.height, why = refuseImage(undefined, w0, h0); if (why) { if (bmp.close) bmp.close(); throw new Error(why); }
      let w = w0, h = h0, src = bmp; const CAP = LIMITS.WORK_MAX_SIDE;
      if (Math.max(w, h) > CAP) {
        const k = CAP / Math.max(w, h), tw = Math.max(LIMITS.MIN_SIDE, Math.round(w * k)), th = Math.max(LIMITS.MIN_SIDE, Math.round(h * k));
        while (w > tw * 2 || h > th * 2) { const nw = Math.max(tw, Math.ceil(w / 2)), nh = Math.max(th, Math.ceil(h / 2)), c = document.createElement("canvas"); c.width = nw; c.height = nh; const g = c.getContext("2d"); g.imageSmoothingQuality = "high"; g.drawImage(src, 0, 0, nw, nh); src = c; w = nw; h = nh; }
        const c = document.createElement("canvas"); c.width = tw; c.height = th; const g = c.getContext("2d"); g.imageSmoothingQuality = "high"; g.drawImage(src, 0, 0, tw, th); src = c; w = tw; h = th;
      }
      const c = document.createElement("canvas"); c.width = w; c.height = h; const g = c.getContext("2d", { willReadFrequently: true }); g.drawImage(src, 0, 0, w, h); if (bmp.close) bmp.close();
      return { rgba: g.getImageData(0, 0, w, h).data, w, h, origW: w0, origH: h0, downsized: w !== w0 || h !== h0 };
    }
    const toCanvas = (rgba, w, h) => { const c = document.createElement("canvas"); c.width = w; c.height = h; c.getContext("2d").putImageData(new ImageData(new Uint8ClampedArray(rgba.buffer.slice(rgba.byteOffset, rgba.byteOffset + rgba.byteLength)), w, h), 0, 0); return c; };

    function openDialog(api, ctx) {
      if (document.getElementById("texDlg")) return;
      const back = el("div", "position:fixed;inset:0;z-index:10000;background:rgba(7,5,14,.72);display:flex;align-items:center;justify-content:center;"); back.id = "texDlg";
      const box = el("div", "background:#07050E;border:1px solid #2b2446;border-radius:12px;padding:14px 16px;width:min(640px,96vw);max-height:92vh;overflow:auto;box-shadow:0 12px 40px rgba(0,0,0,.6);"); box.setAttribute("role", "dialog"); box.setAttribute("aria-label", "Texture lab");
      box.appendChild(el("div", "font-size:15px;font-weight:600;margin-bottom:4px;", "🧱 Texture lab (maps from a picture)"));
      box.appendChild(el("div", "color:#a79fc7;margin-bottom:8px;", "Makes a height map, a normal map, a roughness map and a shading (AO-like) map from one picture, and checks whether the picture tiles. Your picture stays on this computer."));
      const pick = el("div", "display:flex;gap:8px;align-items:center;margin-bottom:4px;flex-wrap:wrap;"), file = el("input", inputCss + "max-width:260px;"); file.type = "file"; file.accept = "image/png,image/jpeg,image/webp,image/gif,image/bmp"; file.id = "texFile"; file.setAttribute("aria-label", "Choose a picture");
      pick.append(file, el("span", "color:#a79fc7;font-size:12px;", "or paste a picture (Ctrl+V)")); box.appendChild(pick);
      const picInfo = el("div", "color:#a79fc7;font-size:12px;margin-bottom:6px;min-height:16px;", "No picture yet."); picInfo.id = "texPicInfo"; box.appendChild(picInfo);
      const grid = el("div", "display:grid;grid-template-columns:auto 1fr;gap:5px 10px;align-items:center;margin:6px 0;"); box.appendChild(grid);
      const field = (label, id, make) => { const l = el("label", "", label); l.htmlFor = id; const i = make(); i.id = id; grid.append(l, i); return i; };
      const num = (id, label, v, min, max, step) => field(label, id, () => { const i = el("input", inputCss + "width:90px;"); i.type = "number"; i.value = v; i.min = min; i.max = max; i.step = step; return i; });
      const chk = (id, label, v) => field(label, id, () => { const i = el("input", ""); i.type = "checkbox"; i.checked = v; return i; });
      const cIn = num("texContrast", "Height contrast:", DEFAULTS.contrast, LIMITS.CONTRAST_MIN, LIMITS.CONTRAST_MAX, 0.1), blIn = num("texBlur", "Height blur (pixels, 0 = none):", DEFAULTS.blur, 0, LIMITS.BLUR_MAX, 1), invIn = chk("texInvert", "Invert height (swap bright and dark):", false);
      const stIn = num("texStrength", "Normal strength:", DEFAULTS.strength, LIMITS.STRENGTH_MIN, LIMITS.STRENGTH_MAX, 0.5);
      const gIn = field("Normal green channel:", "texGreen", () => { const s2 = el("select", inputCss); for (const [v, t2] of [["gl", "OpenGL (green = up)"], ["dx", "DirectX (green = down)"]]) { const o = document.createElement("option"); o.value = v; o.textContent = t2; s2.appendChild(o); } return s2; });
      const rnIn = num("texRoughMin", "Roughness minimum (0 to 1):", DEFAULTS.roughMin, 0, 1, 0.05), rxIn = num("texRoughMax", "Roughness maximum (0 to 1):", DEFAULTS.roughMax, 0, 1, 0.05), rrIn = num("texRoughRadius", "Roughness window radius (pixels):", DEFAULTS.roughRadius, 1, LIMITS.ROUGH_RADIUS_MAX, 1);
      const aoIn = chk("texAo", "Make the shading (AO-like) map:", true), arIn = num("texAoRadius", "Shading radius (pixels):", DEFAULTS.aoRadius, 1, LIMITS.AO_RADIUS_MAX, 1), asIn = num("texAoStrength", "Shading strength:", DEFAULTS.aoStrength, LIMITS.AO_STRENGTH_MIN, LIMITS.AO_STRENGTH_MAX, 0.5);
      const wrIn = chk("texWrap", "Picture is a tiling texture (wrap the edges):", false);
      const bpIn = num("texBlend", "Seamless blend width (% of the picture):", DEFAULTS.blendPct, LIMITS.BLEND_MIN, LIMITS.BLEND_MAX, 1);
      const msg = el("div", "margin:6px 0;min-height:18px;white-space:pre-wrap;"); msg.id = "texMsg"; box.appendChild(msg);
      const cards = el("div", "display:grid;grid-template-columns:repeat(auto-fill,minmax(180px,1fr));gap:8px;margin:6px 0;"); cards.id = "texCards"; box.appendChild(cards);
      const mk = (key, title) => { const c = el("div", "border:1px solid #2b2446;border-radius:8px;padding:6px;display:none;"), t2 = el("div", "font-weight:600;", title), cv = el("canvas", "display:block;margin:4px 0;border-radius:4px;max-width:100%;max-height:150px;"), cap = el("div", "color:#a79fc7;font-size:12px;min-height:30px;"), dl = btn("Download PNG"), use = key === "height" ? null : btn("Use on this part"); cv.id = "texPrev-" + key; cap.id = "texCap-" + key; dl.id = "texDl-" + key; dl.setAttribute("aria-label", "Download " + title + " as PNG"); c.append(t2, cv, cap, dl); if (use) { use.id = "texUse-" + key; use.style.marginTop = "4px"; use.setAttribute("aria-label", "Use the " + title.toLowerCase() + " on the selected part"); c.appendChild(use); } cards.appendChild(c); return { c, cv, cap, dl, use }; };
      const cardsBy = { height: mk("height", "Height map"), normal: mk("normal", "Normal map"), rough: mk("rough", "Roughness map"), ao: mk("ao", "Shading (AO-like) map") };
      const seam = el("div", "border:1px solid #2b2446;border-radius:8px;padding:8px;margin:6px 0;display:none;"); seam.id = "texSeam";
      seam.appendChild(el("div", "font-weight:600;", "Does it tile?"));
      const seamNum = el("div", "margin:3px 0;white-space:pre-wrap;"); seamNum.id = "texSeamNums"; seam.appendChild(seamNum);
      const tileRow = el("div", "display:flex;gap:8px;align-items:center;flex-wrap:wrap;margin:4px 0;"), tileSel = el("select", inputCss); tileSel.id = "texTileSel"; tileSel.setAttribute("aria-label", "What to show tiled");
      for (const [v, t2] of [["pic", "Tiled preview: the picture"], ["height", "Tiled preview: height map"], ["normal", "Tiled preview: normal map"], ["rough", "Tiled preview: roughness map"]]) { const o = document.createElement("option"); o.value = v; o.textContent = t2; tileSel.appendChild(o); }
      const mkSeam = btn("Make seamless", true), undoSeam = btn("Use the original picture"); mkSeam.id = "texMakeSeamless"; undoSeam.id = "texUseOriginal"; undoSeam.style.display = "none"; tileRow.append(tileSel, mkSeam, undoSeam); seam.appendChild(tileRow);
      const tileCv = el("canvas", "display:block;border:1px solid #2b2446;border-radius:4px;max-width:100%;"); tileCv.id = "texTile"; seam.appendChild(tileCv); box.appendChild(seam);
      box.appendChild(el("div", "color:#a79fc7;font-size:12px;margin-top:6px;", "Use on this part puts a map on the part you selected, as one step you can undo; the part needs a UV map, which decides where the picture lands and how big it is. A DirectX normal map is turned to OpenGL green for that. The height map is download-only: the studio does not push the surface out. Every map is also a PNG for your game engine or render program. Make seamless: the picture is shifted by half and cross-faded with itself, so a soft ghost can appear in the blend zone."));
      box.appendChild(el("div", "color:#a79fc7;font-size:12px;margin-top:4px;", "Limits: the picture is used on this computer only, nothing is uploaded. Pictures are downsized to 2048 pixels on the long side; pictures over 30 megapixels are refused (checked before the picture is opened), and so are files over 100 MB. The normal map is made from brightness, so it shows what the picture looks like, not true depth."));
      const btns = el("div", "display:flex;gap:8px;justify-content:flex-end;margin-top:10px;"), close = btn("Close"); close.id = "texClose"; btns.appendChild(close); box.appendChild(btns);
      back.appendChild(box); document.body.appendChild(back);

      let img = null, work = null, orig = null, result = null, closed = false, timer = 0, seamNote = "", seamBefore = null;
      const err = (t2) => { msg.style.color = "#fca5a5"; msg.textContent = t2; }, info = (t2) => { msg.style.color = "#E5E1F5"; msg.textContent = t2; };
      const read = () => ({ contrast: +cIn.value, blur: +blIn.value, invert: invIn.checked, strength: +stIn.value, directx: gIn.value === "dx", wrap: wrIn.checked, roughMin: +rnIn.value, roughMax: +rxIn.value, roughRadius: +rrIn.value, ao: aoIn.checked, aoRadius: +arIn.value, aoStrength: +asIn.value, blendPct: +bpIn.value });
      const shut = () => { closed = true; clearTimeout(timer); document.removeEventListener("keydown", onKey, true); document.removeEventListener("paste", onPaste, true); back.remove(); };
      const onKey = (e) => { if (e.key === "Escape") { e.stopPropagation(); shut(); } };
      document.addEventListener("keydown", onKey, true); close.addEventListener("click", shut); back.addEventListener("mousedown", (e) => { if (e.target === back) shut(); });
      const show = (card, rgba, w, h, caption) => { card.c.style.display = ""; card.cv.width = w; card.cv.height = h; card.cv.getContext("2d").putImageData(new ImageData(new Uint8ClampedArray(rgba), w, h), 0, 0); card.cap.textContent = caption; };
      const f2 = (v) => v.toFixed(2);
      const drawTile = () => {
        if (!work || !result) return; const w = work.w, h = work.h, which = tileSel.value, src = which === "pic" ? work.rgba : which === "height" ? result.heightRGBA : which === "normal" ? result.normalRGBA : result.roughRGBA;
        const full = toCanvas(src, w, h), k = Math.min(1, 200 / Math.max(w, h)), pw = Math.max(1, Math.round(w * k)), ph = Math.max(1, Math.round(h * k)); tileCv.width = 2 * pw; tileCv.height = 2 * ph; const g = tileCv.getContext("2d"); g.imageSmoothingQuality = "high";
        for (let ty = 0; ty < 2; ty++) for (let tx = 0; tx < 2; tx++) g.drawImage(full, tx * pw, ty * ph, pw, ph);
      };
      const render = () => {
        if (!work) return; const s = read(), why = settingsProblem(s); if (why) { err(why); return; }
        info("Working on this computer…");
        timer = setTimeout(() => {
          if (closed) return;
          try {
            const r = makeAll(work.rgba, work.w, work.h, s); r.directx = s.directx; result = r; const st = r.stats, w = work.w, h = work.h;
            show(cardsBy.height, r.heightRGBA, w, h, "Brightness " + f2(st.height.min) + " to " + f2(st.height.max) + ", mean " + f2(st.height.mean) + ".");
            show(cardsBy.normal, r.normalRGBA, w, h, "Mean blue " + st.normal.meanBlue.toFixed(1) + " of 255 (flat = 255). Steepest tilt " + st.normal.maxTiltDeg.toFixed(1) + "°. " + (s.directx ? "DirectX" : "OpenGL") + " green.");
            show(cardsBy.rough, r.roughRGBA, w, h, "Roughness " + f2(st.rough.min) + " to " + f2(st.rough.max) + ", mean " + f2(st.rough.mean) + ".");
            if (r.aoRGBA) show(cardsBy.ao, r.aoRGBA, w, h, "Shading " + f2(st.ao.min) + " to " + f2(st.ao.max) + ", mean " + f2(st.ao.mean) + " (1 = open)."); else cardsBy.ao.c.style.display = "none";
            const e = st.edges; seam.style.display = "";
            seamNum.textContent = "Left/right edge difference: " + e.leftRight.toFixed(2) + " of 255. Top/bottom edge difference: " + e.topBottom.toFixed(2) + " of 255. Typical difference between neighbouring pixels: " + e.neighbour.toFixed(2) + " (a picture that tiles has edge differences of about that size)." + (seamNote ? "\n" + seamNote : "");
            drawTile();
            info("Picture " + fmt(w) + " × " + fmt(h) + " pixels" + (img && img.downsized ? " (downsized from " + fmt(img.origW) + " × " + fmt(img.origH) + ")" : "") + ". Maps are ready; each has a Download PNG button.");
          } catch (e) { err("Could not make the maps: " + e.message); }
        }, 30);
      };
      const later = () => { clearTimeout(timer); if (work) { info("Settings changed…"); timer = setTimeout(render, 250); } };
      for (const e of [cIn, blIn, invIn, stIn, gIn, rnIn, rxIn, rrIn, aoIn, arIn, asIn, wrIn]) { e.addEventListener("input", later); e.addEventListener("change", later); }
      tileSel.addEventListener("change", drawTile);
      const load = async (f) => {
        try { info("Reading the picture…"); const d = await decodeFile(f); if (closed) return; img = d; orig = d.rgba; work = { rgba: d.rgba, w: d.w, h: d.h }; seamNote = ""; undoSeam.style.display = "none"; picInfo.textContent = (f.name || "pasted picture") + " — " + fmt(d.origW) + " × " + fmt(d.origH) + " pixels" + (d.downsized ? " (downsized to " + d.w + " × " + d.h + ")" : "") + "."; render(); }
        catch (e) { img = null; work = null; result = null; for (const k of Object.keys(cardsBy)) cardsBy[k].c.style.display = "none"; seam.style.display = "none"; picInfo.textContent = "No picture yet."; err(e.message); }
      };
      file.addEventListener("change", () => { if (file.files && file.files[0]) load(file.files[0]); });
      const onPaste = (e) => { const items = (e.clipboardData && e.clipboardData.files) || []; for (const f of items) if (/^image\//.test(f.type)) { e.preventDefault(); load(f); return; } };
      document.addEventListener("paste", onPaste, true);
      mkSeam.addEventListener("click", () => {
        if (!work) { err("Choose a picture first."); return; }
        try {
          const s = read(), why = settingsProblem(s); if (why) { err(why); return; }
          const before = edgeDiff(work.rgba, work.w, work.h), fixed = makeSeamless(work.rgba, work.w, work.h, s), after = edgeDiff(fixed, work.w, work.h);
          work = { rgba: fixed, w: work.w, h: work.h }; seamBefore = before; undoSeam.style.display = "";
          seamNote = "Made seamless (blend " + s.blendPct + "%): left/right " + before.leftRight.toFixed(2) + " → " + after.leftRight.toFixed(2) + ", top/bottom " + before.topBottom.toFixed(2) + " → " + after.topBottom.toFixed(2) + ".";
          render();
        } catch (e) { err("Could not make it seamless: " + e.message); }
      });
      undoSeam.addEventListener("click", () => { if (!img) return; work = { rgba: orig, w: img.w, h: img.h }; seamNote = ""; undoSeam.style.display = "none"; render(); });
      // Download PNG: only on a click, encoded by the browser's canvas.toBlob.
      const dlOf = (key) => () => {
        if (!result || !work) return; const w = work.w, h = work.h, rgba = key === "height" ? result.heightRGBA : key === "normal" ? result.normalRGBA : key === "rough" ? result.roughRGBA : result.aoRGBA; if (!rgba) return;
        toCanvas(rgba, w, h).toBlob((b) => {
          if (!b) { err("The PNG could not be made."); return; }
          const u = URL.createObjectURL(b), a = document.createElement("a"); a.href = u; a.download = "texture-" + key + ".png"; document.body.appendChild(a); a.click(); a.remove(); setTimeout(() => URL.revokeObjectURL(u), 4000);
          info("Downloaded texture-" + key + ".png (" + w + " × " + h + " pixels).");
        }, "image/png");
      };
      for (const k of Object.keys(cardsBy)) cardsBy[k].dl.addEventListener("click", dlOf(k));
      const useOf = (key) => async () => {
        if (!result || !work) return; const a = ctx.needModel && ctx.needModel(); if (!a || !a.S.hist) { err("Open or make a model first, then select the part this map is for."); return; }
        const parts = a.S.hist.model.parts, name = a.S.selected || (parts.length === 1 ? parts[0].name : ""); if (!name) { err("Select the part this map is for first: close this window, tap the part, and open the Texture lab again."); return; }
        const M = root.SyokMesh3DMaps; if (!M || !M.useOnPart || !ctx.run) { err("The layer tools are not loaded. Reload the page."); return; }
        const src = { rgba: key === "normal" ? result.normalRGBA : key === "rough" ? result.roughRGBA : result.aoRGBA, w: work.w, h: work.h }; if (!src.rgba) return;
        info("Putting the map on “" + name + "”…"); const why = await M.useOnPart(a, ctx.run, name, key === "normal" ? (result.directx ? "normaldx" : "normal") : key, src); if (closed) return;
        if (why) err(why); else info("On “" + name + "” now. Undo (Ctrl+Z) takes it off; the Look tab lists the part's layers.");
      };
      for (const k of Object.keys(cardsBy)) if (cardsBy[k].use) cardsBy[k].use.addEventListener("click", useOf(k));
    }
    window.SyokMesh3DExt.add({ id: "texture-lab", menu: "Tools", label: "🧱 Texture lab (maps from a picture)…", run: openDialog });
  }

  const api = { refuseImage, settingsProblem, withDefaults, luminance, boxMean, heightMap, normalMap, roughnessMap, aoMap, greyRGBA, edgeDiff, makeSeamless, tilePreview, makeAll, LIMITS, DEFAULTS };
  if (typeof module !== "undefined" && module.exports) module.exports = api;
  root.SyokMesh3DTextureLab = Object.assign(root.SyokMesh3DTextureLab || {}, api);
})(typeof window !== "undefined" ? window : globalThis);
