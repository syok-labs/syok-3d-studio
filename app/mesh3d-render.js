/*
 * Syok AI 3D Studio — ✨ High-quality render (Export menu).
 *
 * What it is, honestly: a progressive "many passes, then average" still renderer built on three.js. It is NOT a physically exact
 * path tracer. Each pass draws the same picture once, with a slightly different
 *   - camera sub-pixel offset (Halton sequence)      -> smooth, anti-aliased edges
 *   - position of the key light inside a small disk  -> soft shadows with a real penumbra (an "area light")
 *   - direction of a second shadow-casting sky light picked cosine-weighted over the upper hemisphere
 *                                                    -> contact shadows / ambient occlusion by accumulation
 * and the passes are added up in a floating-point buffer; the picture on screen is the running average, so it sharpens as passes
 * arrive. At the end ACES tone mapping and the chosen exposure are applied and the picture can be saved as a PNG.
 * There is no light bouncing between objects and no glass refraction. Metal parts reflect a plain studio room (three.js RoomEnvironment), not one another.
 *
 * Pure helpers (seeded random numbers, samplers, presets, accumulation maths) work in Node; the browser part is below.
 * Clean-room: written from general rendering textbooks; no code from any other renderer.
 */
(function (root) {
  "use strict";

  // ------------------------------------------------------------------ pure helpers
  /** Seeded pseudo random numbers in [0,1): the same seed always gives the same list. */
  function mulberry32(seed) {
    let a = (seed >>> 0) || 1;
    return function () {
      a = (a + 0x6d2b79f5) >>> 0; let t = a;
      t = Math.imul(t ^ (t >>> 15), t | 1); t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
      return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
    };
  }
  /** Halton low-discrepancy sequence: the index-th number (index >= 1) in the given prime base. */
  function halton(index, base) {
    let f = 1, r = 0, i = index;
    while (i > 0) { f /= base; r += f * (i % base); i = Math.floor(i / base); }
    return r;
  }
  /** Cosine-weighted direction on the upper (+y) hemisphere from two numbers in [0,1): density cos(theta) / pi. */
  function cosineHemisphere(u1, u2) {
    const r = Math.sqrt(u1), phi = 2 * Math.PI * u2;
    return [r * Math.cos(phi), Math.sqrt(Math.max(0, 1 - u1)), r * Math.sin(phi)];
  }
  /** Uniform point inside the unit disk (what an area light's surface looks like head-on). */
  function diskSample(u1, u2) {
    const r = Math.sqrt(u1), phi = 2 * Math.PI * u2;
    return [r * Math.cos(phi), r * Math.sin(phi)];
  }
  /** The alphas of a d-dimensional Kronecker (golden-ratio generalisation) sequence: even coverage for any number of points. */
  function kroneckerAlphas(d) {
    let x = 2; for (let i = 0; i < 60; i++) x = Math.pow(1 + x, 1 / (d + 1)); // root of x^(d+1) = x + 1
    const a = []; for (let j = 1; j <= d; j++) a.push((1 / Math.pow(x, j)) % 1); return a;
  }
  const K4 = kroneckerAlphas(4);
  const frac = (v) => v - Math.floor(v);

  const QUALITY = { draft: 16, good: 64, best: 256 };
  const PRESETS = {
    hd: { w: 1920, h: 1080, label: "Full HD 1920 × 1080" },
    uhd: { w: 3840, h: 2160, label: "4K 3840 × 2160 (slow)" },
    square: { w: 2048, h: 2048, label: "Square 2048 × 2048" },
  };
  const SOFT = { sharp: 0.012, soft: 0.1, verysoft: 0.26 }; // tangent of the key light's angular radius
  // Lights are given as multiples of "a white surface facing the light"; the code multiplies by pi for three.js.
  const ENVS = {
    studio: { name: "Studio softbox", bg: ["#d5d8e2", "#7b8097"], key: "#fff3e4", keyI: 1.55, elev: 52, sky: ["#eaf0ff", "#b9bed2"], skyI: 0.38, hemiI: 0.5, keyShadow: 0.55 },
    outdoor: { name: "Outdoor sky", bg: ["#7fb0ee", "#e8f2fb"], key: "#fff0d2", keyI: 1.9, elev: 58, sky: ["#7fb0ff", "#e3edf8"], skyI: 0.5, hemiI: 0.6, keyShadow: 0.65 },
    sunset: { name: "Sunset", bg: ["#2a2860", "#ff9a5c"], key: "#ff9a55", keyI: 1.8, elev: 16, sky: ["#5a5aa8", "#ff9a70"], skyI: 0.3, hemiI: 0.3, keyShadow: 0.6 },
    dark: { name: "Dark", bg: ["#0b0916", "#04030a"], key: "#cfd8ff", keyI: 1.3, elev: 36, sky: ["#232346", "#12121f"], skyI: 0.1, hemiI: 0.1, keyShadow: 0.5 },
  };
  const DEFAULTS = { quality: "good", passes: 0, size: "hd", env: "studio", material: "real", softness: "soft", exposure: 0, tone: "aces", ground: true, transparent: false, ao: true, lightAngle: 40, seed: 1, shadowSize: 2048 };

  function normalizeSettings(s) {
    s = Object.assign({}, DEFAULTS, s || {});
    const out = {};
    out.quality = QUALITY[s.quality] ? s.quality : DEFAULTS.quality;
    out.passes = Number.isFinite(+s.passes) && +s.passes >= 1 ? Math.min(2048, Math.floor(+s.passes)) : QUALITY[out.quality];
    if (s.size && typeof s.size === "object" && s.size.w > 0 && s.size.h > 0) out.size = { w: Math.min(8192, Math.round(s.size.w)), h: Math.min(8192, Math.round(s.size.h)) };
    else { const p = PRESETS[s.size] || PRESETS[DEFAULTS.size]; out.size = { w: p.w, h: p.h }; }
    out.env = ENVS[s.env] ? s.env : DEFAULTS.env;
    out.material = s.material === "clay" ? "clay" : "real";
    out.softness = SOFT[s.softness] != null ? s.softness : DEFAULTS.softness;
    out.exposure = Math.max(-3, Math.min(3, Number.isFinite(+s.exposure) ? +s.exposure : 0));
    out.tone = s.tone === "off" ? "off" : "aces";
    out.ground = s.ground !== false; out.transparent = !!s.transparent; out.ao = s.ao !== false;
    out.lightAngle = ((Number.isFinite(+s.lightAngle) ? +s.lightAngle : DEFAULTS.lightAngle) % 360 + 360) % 360;
    out.seed = (Number.isFinite(+s.seed) ? Math.floor(+s.seed) : 1) >>> 0 || 1;
    out.shadowSize = [512, 1024, 2048, 4096].includes(+s.shadowSize) ? +s.shadowSize : 2048;
    return out;
  }
  /** Shrink a size (keeping its shape) so neither side is over max. */
  function clampSize(w, h, max) { const k = Math.min(1, max / Math.max(w, h)); return { w: Math.max(1, Math.round(w * k)), h: Math.max(1, Math.round(h * k)), scaled: k < 1 }; }
  /** New vertical field of view (degrees) so a view made for oldAspect still shows everything at newAspect (the narrower side is kept). */
  function fitFov(fovDeg, oldAspect, newAspect) {
    if (newAspect >= oldAspect) return fovDeg;
    const rad = Math.PI / 180, hf = 2 * Math.atan(Math.tan(fovDeg * rad / 2) * oldAspect);
    return (2 * Math.atan(Math.tan(hf / 2) / newAspect)) / rad;
  }
  /**
   * What pass number `i` (from 0) does. The same seed and settings always give the same numbers.
   * px,py: camera sub-pixel offset in pixels (Halton 2,3, randomly shifted) · disk: point in the key light's disk
   * · sky: cosine-weighted hemisphere direction for the sky light (a 4-D Kronecker sequence, so disk and sky never line up).
   */
  function passPlan(seed, i) {
    const r = mulberry32((seed >>> 0) ^ 0x9e3779b9), sh = [r(), r(), r(), r(), r(), r()];
    const px = frac(halton(i + 1, 2) + sh[0]) - 0.5, py = frac(halton(i + 1, 3) + sh[1]) - 0.5;
    const k = (j) => frac(sh[2 + j] + (i + 1) * K4[j]);
    return { px, py, disk: diskSample(k(0), k(1)), sky: cosineHemisphere(k(2), k(3)) };
  }
  /** Tilt a unit direction by (dx,dy) in the disk, scaled by tanR (tangent of the light's angular radius); returns a unit vector. */
  function jitterDirection(dir, dx, dy, tanR) {
    const up = Math.abs(dir[1]) > 0.99 ? [1, 0, 0] : [0, 1, 0];
    let e1 = [dir[1] * up[2] - dir[2] * up[1], dir[2] * up[0] - dir[0] * up[2], dir[0] * up[1] - dir[1] * up[0]];
    const l1 = Math.hypot(e1[0], e1[1], e1[2]); e1 = e1.map((v) => v / l1);
    const e2 = [dir[1] * e1[2] - dir[2] * e1[1], dir[2] * e1[0] - dir[0] * e1[2], dir[0] * e1[1] - dir[1] * e1[0]];
    const v = [0, 1, 2].map((a) => dir[a] + (e1[a] * dx + e2[a] * dy) * tanR), l = Math.hypot(v[0], v[1], v[2]);
    return v.map((x) => x / l);
  }
  function lightDirection(azimuthDeg, elevationDeg) {
    const az = azimuthDeg * Math.PI / 180, el = elevationDeg * Math.PI / 180;
    return [Math.cos(el) * Math.sin(az), Math.sin(el), Math.cos(el) * Math.cos(az)];
  }
  /** Running average: the mean of the first n values after adding value number n+1. Equals the plain average. */
  function runningAverage(prevAvg, n, value) { return prevAvg + (value - prevAvg) / (n + 1); }
  /** CPU twin of the accumulation buffer (used by the tests): sums values, answers with the average. */
  class Accumulator {
    constructor(len) { this.sum = new Float64Array(len); this.n = 0; }
    add(values) { for (let i = 0; i < this.sum.length; i++) this.sum[i] += values[i]; this.n++; }
    average() { const o = new Float64Array(this.sum.length); if (this.n) for (let i = 0; i < o.length; i++) o[i] = this.sum[i] / this.n; return o; }
  }
  /** ACES filmic tone curve (Narkowicz fit) on one linear value, result 0..1. */
  function acesTone(x) { x = Math.max(0, x); return Math.min(1, Math.max(0, (x * (2.51 * x + 0.03)) / (x * (2.43 * x + 0.59) + 0.14))); }
  function toSrgb(x) { x = Math.min(1, Math.max(0, x)); return x <= 0.0031308 ? 12.92 * x : 1.055 * Math.pow(x, 1 / 2.4) - 0.055; }
  const exposureScale = (ev) => Math.pow(2, ev);

  const Pure = { mulberry32, halton, cosineHemisphere, diskSample, kroneckerAlphas, QUALITY, PRESETS, SOFT, ENVS, DEFAULTS, normalizeSettings, clampSize, fitFov, passPlan, jitterDirection, lightDirection, runningAverage, Accumulator, acesTone, toSrgb, exposureScale };
  if (typeof module !== "undefined" && module.exports) module.exports = Pure;
  if (typeof window === "undefined") return;

  // ------------------------------------------------------------------ browser: the renderer
  const nextFrame = () => new Promise((r) => requestAnimationFrame(() => r()));

  const VERT = "void main(){ gl_Position = vec4(position.xy, 0.0, 1.0); }";
  const FRAG_ADD = "uniform sampler2D tPass; uniform vec2 uRes; void main(){ gl_FragColor = texture2D(tPass, gl_FragCoord.xy / uRes); }";
  const FRAG_SHOW = [
    "uniform sampler2D tAcc; uniform vec2 uRes; uniform float uScale; uniform float uExposure; uniform float uAces; uniform float uTransparent;",
    "vec3 aces(vec3 x){ return clamp((x * (2.51 * x + 0.03)) / (x * (2.43 * x + 0.59) + 0.14), 0.0, 1.0); }",
    "vec3 srgb(vec3 c){ return mix(c * 12.92, 1.055 * pow(c, vec3(1.0 / 2.4)) - 0.055, step(0.0031308, c)); }",
    "void main(){ vec4 s = texture2D(tAcc, gl_FragCoord.xy / uRes) * uScale; float a = clamp(s.a, 0.0, 1.0);",
    "  vec3 c = uTransparent > 0.5 ? (a > 0.0001 ? s.rgb / a : vec3(0.0)) : s.rgb; c *= uExposure; c = uAces > 0.5 ? aces(c) : clamp(c, 0.0, 1.0);",
    "  c = srgb(c); float d = (fract(sin(dot(gl_FragCoord.xy, vec2(12.9898, 78.233))) * 43758.5453) - 0.5) / 255.0; // fixed dither, so the same picture always gives the same pixels",
    "  gl_FragColor = vec4(clamp(c + d, 0.0, 1.0), uTransparent > 0.5 ? a : 1.0); }",
  ].join("\n");

  function gradientTexture(t, top, bottom) {
    const c = document.createElement("canvas"); c.width = 4; c.height = 256; const g = c.getContext("2d"), gr = g.createLinearGradient(0, 0, 0, 256);
    gr.addColorStop(0, top); gr.addColorStop(1, bottom); g.fillStyle = gr; g.fillRect(0, 0, 4, 256);
    const tex = new t.CanvasTexture(c); tex.colorSpace = t.SRGBColorSpace; return tex;
  }

  /**
   * Make a render session. meshes: three.js meshes of the model (their geometry, materials and world matrix are used; nothing in
   * the live 3D view is touched). camera: the view to render from. Returns { canvas, step(), run(opts), blob(), pixels(), dispose(), ... }.
   */
  function createSession(t, meshes, srcCamera, settingsIn) {
    const st = normalizeSettings(settingsIn), env = ENVS[st.env];
    const canvas = document.createElement("canvas");
    const renderer = new t.WebGLRenderer({ canvas, antialias: false, alpha: true, premultipliedAlpha: false, preserveDrawingBuffer: true, powerPreference: "high-performance" });
    const gl = renderer.getContext(), ext = renderer.extensions;
    if (!renderer.capabilities.isWebGL2 || !(ext.has("EXT_color_buffer_float") || ext.has("EXT_color_buffer_half_float"))) { renderer.dispose(); throw new Error("This browser or graphics card cannot draw in high quality (it has no floating-point drawing). Try a recent Chrome, Edge or Firefox."); }
    const maxSide = Math.min(renderer.capabilities.maxTextureSize || 4096, gl.getParameter(gl.MAX_RENDERBUFFER_SIZE) || 4096, 8192);
    const sz = clampSize(st.size.w, st.size.h, maxSide), W = sz.w, H = sz.h;
    renderer.setPixelRatio(1); renderer.setSize(W, H, false);
    renderer.shadowMap.enabled = true; renderer.shadowMap.type = t.PCFShadowMap;
    const accType = ext.has("EXT_color_buffer_float") && ext.has("EXT_float_blend") ? t.FloatType : t.HalfFloatType;
    const mkRT = (type) => new t.WebGLRenderTarget(W, H, { type, format: t.RGBAFormat, depthBuffer: true, minFilter: t.NearestFilter, magFilter: t.NearestFilter });
    const Maps = root.SyokMesh3DMaps; let room; // what metal parts reflect: a plain studio room, made for this renderer only when a part needs it
    const roomTex = () => (room === undefined ? (room = Maps && Maps.roomTexture ? Maps.roomTexture(t, renderer) : null) : room);
    const passRT = mkRT(t.HalfFloatType), accRT = mkRT(accType);

    // the model, copied into a private scene (geometry is shared, materials are copies)
    const scene = new t.Scene(); const copies = [], box = new t.Box3(), tmp = new t.Box3();
    for (const src of meshes) {
      src.updateWorldMatrix(true, false);
      let mat;
      if (st.material === "clay") mat = new t.MeshStandardMaterial({ color: 0xb8b8c0, roughness: 0.85, metalness: 0, side: t.DoubleSide });
      else {
        const real = src.userData.real || src.material, glow = real.userData.glow; mat = real.clone(); // (the full material, also when the 3D view shows only one layer; the selection light is left out, a real glow stays)
        if (mat.emissive) { if (glow) { mat.emissive.setRGB(glow[0], glow[1], glow[2]); mat.emissiveIntensity = 1; } else { mat.emissive.setRGB(0, 0, 0); mat.emissiveIntensity = 0; mat.emissiveMap = null; } }
        if (mat.isMeshStandardMaterial) { mat.envMap = null; if ((mat.metalnessMap || mat.metalness >= 0.5) && roomTex()) { mat.envMap = roomTex(); mat.envMapIntensity = 1.2 * env.hemiI; } }
      }
      const m = new t.Mesh(src.geometry, mat); m.matrixAutoUpdate = false; m.matrix.copy(src.matrixWorld); m.castShadow = true; m.receiveShadow = true; scene.add(m); copies.push(m);
      if (!src.geometry.boundingBox) src.geometry.computeBoundingBox(); tmp.copy(src.geometry.boundingBox).applyMatrix4(src.matrixWorld); box.union(tmp);
    }
    if (box.isEmpty()) { renderer.dispose(); throw new Error("There is nothing to render yet. Add or open a model first."); }
    scene.updateMatrixWorld(true);
    const center = box.getCenter(new t.Vector3()), R = Math.max(box.getSize(new t.Vector3()).length() / 2, 1e-3);

    // camera: the live view's, with the shape of the picture asked for
    const cam = srcCamera.clone(); const oldAspect = srcCamera.aspect || 1, aspect = W / H;
    cam.fov = fitFov(srcCamera.fov, oldAspect, aspect); cam.aspect = aspect;
    const dist = cam.position.distanceTo(center); cam.near = Math.max(dist - 3 * R, R / 100); cam.far = dist + R * 40; cam.updateProjectionMatrix();

    // ground that only shows shadows
    let ground = null;
    if (st.ground) { ground = new t.Mesh(new t.PlaneGeometry(R * 14, R * 14), new t.ShadowMaterial({ color: 0x000000, opacity: 1 })); ground.rotation.x = -Math.PI / 2; ground.position.set(center.x, box.min.y - R * 0.0005, center.z); ground.receiveShadow = true; scene.add(ground); }
    scene.background = st.transparent ? null : gradientTexture(t, env.bg[0], env.bg[1]);

    // lights (re-aimed every pass)
    const PI = Math.PI, key = new t.DirectionalLight(new t.Color(env.key), env.keyI * PI), sky = new t.DirectionalLight(0xffffff, env.skyI * PI), hemi = new t.HemisphereLight(new t.Color(env.sky[0]), new t.Color(env.sky[1]), env.hemiI * PI);
    const setShadow = (l, intensity) => { l.castShadow = true; const sh = l.shadow, c = sh.camera; sh.mapSize.set(st.shadowSize, st.shadowSize); c.left = c.bottom = -R * 1.15; c.right = c.top = R * 1.15; c.near = R * 0.5; c.far = R * 20; c.updateProjectionMatrix(); sh.bias = -0.0004; sh.normalBias = R * 0.004; sh.intensity = intensity; };
    setShadow(key, env.keyShadow); if (st.ao) setShadow(sky, 0.55);
    key.target.position.copy(center); sky.target.position.copy(center); scene.add(key, key.target, sky, sky.target, hemi);
    const keyDir = lightDirection(st.lightAngle, env.elev), tanR = SOFT[st.softness];
    const skyTop = new t.Color(env.sky[0]), skyHor = new t.Color(env.sky[1]), skyCol = new t.Color();

    // accumulate + show
    const quadGeo = new t.PlaneGeometry(2, 2), quadScene = new t.Scene(), quadCam = new t.OrthographicCamera(-1, 1, 1, -1, 0, 1);
    const addMat = new t.ShaderMaterial({ uniforms: { tPass: { value: passRT.texture }, uRes: { value: new t.Vector2(W, H) } }, vertexShader: VERT, fragmentShader: FRAG_ADD, depthTest: false, depthWrite: false, blending: t.CustomBlending, blendEquation: t.AddEquation, blendSrc: t.OneFactor, blendDst: t.OneFactor, blendEquationAlpha: t.AddEquation, blendSrcAlpha: t.OneFactor, blendDstAlpha: t.OneFactor });
    const showMat = new t.ShaderMaterial({ uniforms: { tAcc: { value: accRT.texture }, uRes: { value: new t.Vector2(W, H) }, uScale: { value: 1 }, uExposure: { value: exposureScale(st.exposure) }, uAces: { value: st.tone === "aces" ? 1 : 0 }, uTransparent: { value: st.transparent ? 1 : 0 } }, vertexShader: VERT, fragmentShader: FRAG_SHOW, depthTest: false, depthWrite: false, blending: t.NoBlending });
    const quad = new t.Mesh(quadGeo, addMat); quad.frustumCulled = false; quadScene.add(quad);
    renderer.setRenderTarget(accRT); renderer.setClearColor(0x000000, 0); renderer.clear(); renderer.setRenderTarget(null);

    const S = { canvas, width: W, height: H, scaledDown: sz.scaled, settings: st, passes: 0, total: st.passes, cancelled: false, disposed: false, accuracy: accType === t.FloatType ? "32-bit" : "16-bit" };
    S.present = function () {
      showMat.uniforms.uScale.value = S.passes ? 1 / S.passes : 0; quad.material = showMat; renderer.setRenderTarget(null); renderer.setClearColor(0x000000, 0); renderer.clear(); renderer.render(quadScene, quadCam);
    };
    S.step = function () {
      if (S.disposed) return;
      const p = passPlan(st.seed, S.passes);
      const kd = jitterDirection(keyDir, p.disk[0], p.disk[1], tanR); key.position.set(center.x + kd[0] * R * 6, center.y + kd[1] * R * 6, center.z + kd[2] * R * 6);
      const sd = p.sky, sy = Math.max(sd[1], 0.03), sl = Math.hypot(sd[0], sy, sd[2]); sky.position.set(center.x + sd[0] / sl * R * 6, center.y + sy / sl * R * 6, center.z + sd[2] / sl * R * 6);
      skyCol.copy(skyHor).lerp(skyTop, Math.min(1, sy)); sky.color.copy(skyCol);
      cam.setViewOffset(W, H, p.px, p.py, W, H);
      renderer.setRenderTarget(passRT); renderer.setClearColor(0x000000, 0); renderer.clear(); renderer.render(scene, cam);
      quad.material = addMat; renderer.setRenderTarget(accRT); renderer.autoClear = false; renderer.render(quadScene, quadCam); renderer.autoClear = true; renderer.setRenderTarget(null);
      S.passes++; S.present();
    };
    /** Do the passes, one per animation frame, so the page stays usable. opts: onProgress({pass,total,msPerPass}), cancel {cancelled}, yieldFrame(). */
    S.run = async function (opts) {
      opts = opts || {}; const wait = opts.yieldFrame || nextFrame; let spent = 0;
      while (S.passes < S.total && !S.disposed) {
        if (opts.cancel && opts.cancel.cancelled) { S.cancelled = true; break; }
        const t0 = performance.now(); S.step(); spent += performance.now() - t0;
        if (opts.onProgress) opts.onProgress({ pass: S.passes, total: S.total, msPerPass: spent / S.passes });
        await wait();
      }
      return S;
    };
    S.blob = () => new Promise((res, rej) => { S.present(); canvas.toBlob((b) => (b ? res(b) : rej(new Error("The browser could not make the PNG."))), "image/png"); });
    S.pixels = () => { S.present(); const c = document.createElement("canvas"); c.width = W; c.height = H; const g = c.getContext("2d", { willReadFrequently: true }); g.drawImage(canvas, 0, 0); return g.getImageData(0, 0, W, H); };
    S.dispose = function () {
      if (S.disposed) return; S.disposed = true;
      copies.forEach((m) => { if (m.material) m.material.dispose(); }); if (ground) { ground.geometry.dispose(); ground.material.dispose(); }
      if (scene.background && scene.background.dispose) scene.background.dispose(); quadGeo.dispose(); addMat.dispose(); showMat.dispose(); passRT.dispose(); accRT.dispose(); if (room) room.dispose();
      renderer.dispose(); renderer.forceContextLoss();
    };
    return S;
  }

  // ------------------------------------------------------------------ browser: the dialog
  const CSS = `.m3hq-ov{position:fixed;inset:0;z-index:100000;display:grid;place-items:center;padding:12px;background:rgba(7,5,14,.82);backdrop-filter:blur(6px)}
.m3hq{width:min(860px,100%);max-height:96vh;overflow:auto;padding:14px;border-radius:20px;border:1px solid rgba(168,85,247,.5);background:#120e21;color:#ece8f7;box-shadow:0 0 40px rgba(124,58,237,.45);font:13px/1.4 system-ui,sans-serif}
.m3hq h3{margin:0 0 4px;font-size:15px}.m3hq p{margin:0 0 8px;font-size:13px;color:#b7afcf}
.m3hq-grid{display:grid;grid-template-columns:repeat(auto-fit,minmax(200px,1fr));gap:8px 12px;margin:8px 0}
.m3hq label{display:flex;flex-direction:column;gap:3px;font-size:12.5px;color:#cfc7e6}.m3hq label.row{flex-direction:row;align-items:center;gap:6px}
.m3hq select,.m3hq input[type=range]{font:13px system-ui;color:#ece8f7;background:#07050E;border:1px solid #3a2f63;border-radius:8px;padding:4px 6px}.m3hq input[type=range]{padding:0}
.m3hq-row{display:flex;flex-wrap:wrap;gap:8px;margin-top:8px;align-items:center}
.m3hq button{font:13px system-ui;padding:6px 12px;border-radius:10px;border:1px solid #3a2f63;background:#1b1535;color:#ece8f7;cursor:pointer}.m3hq button.go{border:0;background:linear-gradient(135deg,#7C3AED,#6366F1);color:#fff}.m3hq button:disabled{opacity:.4;cursor:default}
.m3hq button:focus-visible,.m3hq select:focus-visible,.m3hq input:focus-visible{outline:2px solid #a78bfa;outline-offset:1px}
.m3hq-bar{height:8px;border-radius:6px;background:#07050E;border:1px solid #3a2f63;overflow:hidden;flex:1;min-width:140px}.m3hq-bar>i{display:block;height:100%;width:0;background:linear-gradient(90deg,#7C3AED,#6366F1)}
.m3hq-prev{margin-top:8px;border-radius:12px;overflow:hidden;border:1px solid #3a2f63;background:repeating-conic-gradient(#2a2347 0 25%,#1b1535 0 50%) 0 0/16px 16px;display:none;text-align:center}.m3hq-prev canvas{max-width:100%;max-height:44vh;display:block;margin:0 auto}
.m3hq .m3hq-s{font-size:12.5px;color:#b7afcf}.m3hq .m3hq-err{color:#fda4af}`;

  function el(tag, attrs, kids) { const e = document.createElement(tag); for (const k in attrs || {}) { if (k === "text") e.textContent = attrs[k]; else if (k === "class") e.className = attrs[k]; else e.setAttribute(k, attrs[k]); } (kids || []).forEach((c) => e.appendChild(c)); return e; }
  const safeName = (a) => String((a && a.S && (a.S.name || a.S.fileName)) || "model").replace(/\.[a-z0-9]+$/i, "").replace(/[^\w\-]+/g, "_").replace(/^_+|_+$/g, "").slice(0, 40) || "model";
  function saveBlob(blob, name) { const u = URL.createObjectURL(blob), a = document.createElement("a"); a.href = u; a.download = name; document.body.appendChild(a); a.click(); a.remove(); setTimeout(() => URL.revokeObjectURL(u), 4000); }

  /** Open the dialog. overrides lets a test (or a future preset) pre-set settings, e.g. { size: { w: 320, h: 240 }, passes: 4 }. */
  function openDialog(api, ctx, overrides) {
    const a = (ctx && ctx.needModel && ctx.needModel()) || null; if (ctx && ctx.needModel && !a) return null;
    const A = a || api; if (document.getElementById("m3hq-ov")) return null;
    if (!document.getElementById("m3hq-css")) { const s = el("style", { id: "m3hq-css" }); s.textContent = CSS; document.head.appendChild(s); }
    const base = Object.assign({}, overrides || {});
    const sel = (id, label, opts, val) => { const s = el("select", { id }); opts.forEach(([v, t]) => { const o = el("option", { value: v, text: t }); if (String(v) === String(val)) o.selected = true; s.appendChild(o); }); return [el("label", { for: id }, [el("span", { text: label }), s]), s]; };
    const [lQ, qS] = sel("m3hqQ", "Quality (more passes = smoother, slower)", [["draft", "Draft · 16 passes"], ["good", "Good · 64 passes"], ["best", "Best · 256 passes"]], base.quality || "good");
    const sizeOpts = Object.keys(PRESETS).map((k) => [k, PRESETS[k].label]); if (base.size && typeof base.size === "object") sizeOpts.unshift(["custom", `Custom ${base.size.w} × ${base.size.h}`]);
    const [lZ, zS] = sel("m3hqZ", "Picture size", sizeOpts, typeof base.size === "object" ? "custom" : base.size || "hd");
    const [lE, eS] = sel("m3hqE", "Lighting", Object.keys(ENVS).map((k) => [k, ENVS[k].name]), base.env || "studio");
    const [lM, mS] = sel("m3hqM", "Material", [["real", "Real materials (your colours and pictures)"], ["clay", "Clay (plain grey, shows shape only)"]], base.material || "real");
    const [lS, sS] = sel("m3hqS", "Shadow edges", [["sharp", "Sharp"], ["soft", "Soft"], ["verysoft", "Very soft"]], base.softness || "soft");
    const [lT, tS] = sel("m3hqT", "Tone mapping", [["aces", "ACES filmic (natural highlights)"], ["off", "Off (plain)"]], base.tone || "aces");
    const exp = el("input", { id: "m3hqX", type: "range", min: "-2", max: "2", step: "0.25", value: String(base.exposure || 0) }), expV = el("span", { class: "m3hq-s", text: "0 EV" });
    const lX = el("label", { for: "m3hqX" }, [el("span", { text: "Brightness (exposure)" }), el("span", {}, [exp, expV])]);
    const ang = el("input", { id: "m3hqA", type: "range", min: "0", max: "355", step: "5", value: String(base.lightAngle != null ? base.lightAngle : 40) }), angV = el("span", { class: "m3hq-s", text: "" });
    const lA = el("label", { for: "m3hqA" }, [el("span", { text: "Light direction (turn the main light around the model)" }), el("span", {}, [ang, angV])]);
    const cb = (id, text, on) => { const i = el("input", { id, type: "checkbox" }); i.checked = !!on; return [el("label", { class: "row", for: id }, [i, el("span", { text })]), i]; };
    const [lG, gC] = cb("m3hqG", "Ground shadow", base.ground !== false), [lTr, trC] = cb("m3hqTr", "Transparent background (PNG with see-through background)", !!base.transparent), [lO, oC] = cb("m3hqO", "Contact shadows (ambient occlusion)", base.ao !== false);
    exp.addEventListener("input", () => { expV.textContent = (+exp.value > 0 ? "+" : "") + exp.value + " EV"; }); exp.dispatchEvent(new Event("input"));
    ang.addEventListener("input", () => { angV.textContent = " " + ang.value + "°"; }); ang.dispatchEvent(new Event("input"));
    const go = el("button", { type: "button", class: "go", text: "Start render" }), cancel = el("button", { type: "button", text: "Cancel", disabled: "" }), save = el("button", { type: "button", text: "Save PNG", disabled: "" }), close = el("button", { type: "button", text: "Close" });
    const bar = el("i"), barW = el("div", { class: "m3hq-bar", role: "progressbar", "aria-label": "Render progress", "aria-valuemin": "0", "aria-valuemax": "100", "aria-valuenow": "0" }, [bar]), status = el("span", { class: "m3hq-s", role: "status", text: "Ready." });
    const prev = el("div", { class: "m3hq-prev" });
    const dlg = el("div", { class: "m3hq", role: "dialog", "aria-modal": "true", "aria-label": "High-quality render" }, [
      el("h3", { text: "✨ High-quality render" }),
      el("p", { text: "Draws your model many times and averages the passes, so edges are smooth and shadows are soft. The picture sharpens while it works. This is a fast approximation, not a physically exact path tracer: metal reflects a plain studio room, but there are no mirror images of other objects, no glass and no light bouncing between objects." }),
      el("div", { class: "m3hq-grid" }, [lQ, lZ, lE, lM, lS, lT, lX, lA]), el("div", { class: "m3hq-grid" }, [lG, lO, lTr]),
      el("div", { class: "m3hq-row" }, [go, cancel, save, close]), el("div", { class: "m3hq-row" }, [barW, status]), prev,
    ]);
    const ov = el("div", { class: "m3hq-ov", id: "m3hq-ov" }, [dlg]); document.body.appendChild(ov);

    let session = null, cancelObj = null, running = false;
    const note = (txt, kind) => { status.textContent = txt; status.className = "m3hq-s" + (kind === "err" ? " m3hq-err" : ""); if (A.setNote) A.setNote(txt, kind || ""); };
    function closeAll() { if (cancelObj) cancelObj.cancelled = true; if (session) { session.dispose(); session = null; } document.removeEventListener("keydown", onKey, true); ov.remove(); }
    function onKey(e) { if (e.key === "Escape") { e.stopPropagation(); e.preventDefault(); closeAll(); } }
    document.addEventListener("keydown", onKey, true);
    close.addEventListener("click", closeAll); ov.addEventListener("mousedown", (e) => { if (e.target === ov) closeAll(); });
    cancel.addEventListener("click", () => { if (cancelObj) cancelObj.cancelled = true; });
    save.addEventListener("click", async () => { if (!session) return; try { saveBlob(await session.blob(), safeName(A) + "-hq.png"); note(`Saved ${session.width} × ${session.height} PNG (${session.passes} passes).`, "ok"); } catch (e) { note(e.message || String(e), "err"); } });
    go.addEventListener("click", async () => {
      if (running) return; running = true; go.disabled = true; cancel.disabled = false; save.disabled = true; [qS, zS, eS, mS, sS, tS, exp, ang, gC, trC, oC].forEach((c) => { c.disabled = true; });
      if (session) { session.dispose(); session = null; } prev.innerHTML = ""; prev.style.display = "none"; bar.style.width = "0"; cancelObj = { cancelled: false };
      try {
        const T = await A.three(); if (root.SyokMesh3DMaps && root.SyokMesh3DMaps.loadRoom) await root.SyokMesh3DMaps.loadRoom(); const V = A.V; if (!V || !V.camera || !V.meshes || !V.meshes.length) throw new Error("Open a model first.");
        const settings = Object.assign({}, base, { quality: qS.value, size: zS.value === "custom" ? base.size : zS.value, env: eS.value, material: mS.value, softness: sS.value, tone: tS.value, exposure: +exp.value, lightAngle: +ang.value, ground: gC.checked, transparent: trC.checked, ao: oC.checked });
        if (settings.passes == null || !(base.passes > 0)) delete settings.passes;
        session = createSession(T, V.meshes, V.camera, settings); prev.appendChild(session.canvas); prev.style.display = "block";
        note(`Rendering ${session.width} × ${session.height}${session.scaledDown ? " (made smaller to fit this graphics card)" : ""}…`);
        await session.run({ cancel: cancelObj, onProgress: (p) => { const left = Math.max(0, (p.total - p.pass) * p.msPerPass / 1000); bar.style.width = (100 * p.pass / p.total).toFixed(1) + "%"; barW.setAttribute("aria-valuenow", String(Math.round(100 * p.pass / p.total))); status.className = "m3hq-s"; status.textContent = `Pass ${p.pass} of ${p.total}` + (p.pass < p.total ? ` · about ${left < 90 ? Math.ceil(left) + " s" : Math.ceil(left / 60) + " min"} left` : ""); } });
        if (session.passes > 0) save.disabled = false;
        note(session.cancelled ? `Stopped after ${session.passes} of ${session.total} passes. You can still save what is drawn.` : `Done: ${session.passes} passes (${session.accuracy} sums). Press Save PNG.`, "ok");
      } catch (e) { note(e.message || String(e), "err"); if (session && !session.passes) { session.dispose(); session = null; prev.innerHTML = ""; prev.style.display = "none"; } }
      running = false; cancel.disabled = true; go.disabled = false; go.textContent = "Render again"; [qS, zS, eS, mS, sS, tS, exp, ang, gC, trC, oC].forEach((c) => { c.disabled = false; });
    });
    go.focus();
    return { close: closeAll, el: ov, go, cancel, save, session: () => session };
  }

  const API = Object.assign({ createSession, open: openDialog }, Pure);
  root.SyokMesh3DRender = API;
  const Ext = root.SyokMesh3DExt;
  if (Ext && Ext.add) Ext.add({ id: "hq-render", menu: "Export", label: "✨ High-quality render…", run(api, ctx) { openDialog(api, ctx); } });
})(typeof window !== "undefined" ? window : globalThis);
