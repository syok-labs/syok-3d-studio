/* Syok 3D Studio — the reviewer's window for the community gallery (window.SyokMesh3DReview).
 * Waiting (one card at a time, approve or reject), Reports, Starter models (with their source pictures), Gallery settings, Judge exam.
 * The server refuses every /review route to anybody else; this window also opens only when GET /v1/community3d says founder:true.
 *
 * The eight pictures the three judges look at are taken HERE, in the reviewer's own browser, from the real file (fingerprint checked
 * first), never from anything the maker sent. Nothing from the server or a model file is ever put on the page as HTML: textContent only.
 * A model file that points at anything outside itself is refused, so opening it can never make the browser call a stranger's address.
 * Loaded by mesh3d.js after the other parts; three.js is the Studio's own (loaded on first use). */
(function (root) {
  "use strict";
  const BASE = "/v1/community3d", MAX_FILE = 30 * 1024 * 1024, MAX_TRIS = 1_000_000, MAX_PICTURE = 300 * 1024, SIZE = 640;
  const SIDES = ["front", "front-left", "left", "back-left", "back", "back-right", "right", "front-right"]; // turning 45 degrees at a time, towards the model's own left
  const HEIGHT = [15, -50, 15, 35, 15, -50, 15, 35]; // degrees above the floor. Two look from BELOW: there no leg or wheel can hide behind another one
  const CAMERA = 2; // Syok refuses pictures of another camera (src/c3d/judges.ts). Change it there, here and in the Community's js/eight.js together
  const sideName = (n) => SIDES[n] + (HEIGHT[n] < 0 ? ", from below" : HEIGHT[n] > 20 ? ", from above" : "");
  const CATEGORIES = ["animals", "vehicles", "people", "toys", "home", "game"];
  const QUESTIONS = [["shape", "Shape"], ["safe", "Safe"], ["clean", "Free of brands and characters"], ["good", "Good enough"]];
  const MARKS = { ok: ["✓", "OK"], flag: ["⚑", "Flag"], red: ["●", "Red"], return: ["↩", "Send back"], block: ["✕", "Block"] };
  const REASONS = ["The model is broken or has parts missing.", "This looks like a known brand or character. Please share your own idea.", "This is not suitable for the gallery.", "The quality is not good enough yet. Please improve it and share it again."];
  const KINDS = { copied: "Copied", unsafe: "Unsafe", private: "Private", brand: "Brand or character", other: "Other" };
  const WORDS = { animals: /\b(animal|dog|cat|pig|boar|wolf|fox|bear|bird|fish|horse|cow|lion|tiger|dragon|frog|rabbit|bunny|owl|duck|sheep|goat|deer|elephant|monkey|snake|turtle|penguin|mouse|whale|shark|dinosaur|bee|butterfly|panda)s?\b/, vehicles: /\b(vehicle|car|truck|lorry|bus|van|bike|bicycle|motorbike|motorcycle|boat|ship|plane|aircraft|helicopter|train|tractor|wagon|cart|scooter|rocket|submarine|jeep|stroller)s?\b/, people: /\b(people|person|man|woman|boy|girl|child|baby|farmer|knight|wizard|chef|doctor|nurse|astronaut|pirate|king|queen|dancer|runner|head|figure|character)s?\b/, toys: /\b(toy|doll|teddy|robot|block|puzzle|kite|yoyo|spinner|dice|marble|puppet)s?\b/, home: /\b(home|chair|table|lamp|sofa|bed|desk|shelf|cup|mug|bowl|plate|vase|pot|clock|door|window|cabinet|kettle|typewriter|phone|book|plant|cushion|stool|jar|bottle|spoon|fork)s?\b/, game: /\b(game|sword|shield|chest|crate|barrel|coin|gem|potion|tower|castle|portal|key|torch|rock|tree|house|prop)s?\b/ };

  /** "red_fire-truck_v2 (1).glb" -> "Red fire truck". */
  function guessName(file) {
    let s = String(file || "").replace(/\.[a-z0-9]+$/i, "").replace(/\([^)]*\)/g, " ").replace(/([a-z])([A-Z])/g, "$1 $2").replace(/[_+.-]+/g, " ").replace(/([a-z]{3,})\d+\b/gi, "$1").replace(/\b(v\d+|final|model|glb|copy|[0-9a-f]{8,}|\d+)\b/gi, " ").replace(/\s+/g, " ").trim().slice(0, 60);
    if (!s) s = "Starter model"; return s.charAt(0).toUpperCase() + s.slice(1);
  }
  /** A category from the file name, or "" when the name says nothing (the reviewer then chooses). */
  const guessCategory = (file) => { const s = String(file || "").replace(/([a-z])([A-Z])/g, "$1 $2").replace(/[_+.0-9-]+/g, " ").toLowerCase(); return CATEGORIES.find((c) => WORDS[c].test(s)) || ""; };
  /** Reads the list inside a GLB before anything is loaded. Throws a plain sentence for a file that must not be opened. */
  function inspect(buf) {
    const v = new DataView(buf);
    if (buf.byteLength < 20 || v.getUint32(0, true) !== 0x46546c67 || v.getUint32(4, true) !== 2 || v.getUint32(16, true) !== 0x4e4f534a) throw new Error("This is not a GLB 3D file.");
    if (buf.byteLength > MAX_FILE) throw new Error("The file is over 30 MB.");
    const len = v.getUint32(12, true); let j; try { j = JSON.parse(new TextDecoder().decode(new Uint8Array(buf, 20, len))); } catch { throw new Error("The list inside this 3D file is damaged."); }
    for (const x of [...(j.buffers || []), ...(j.images || [])]) if (x && x.uri !== undefined && !String(x.uri).startsWith("data:")) throw new Error("The file points to something outside itself, so it was not opened.");
    for (const e of j.extensionsRequired || []) if (e === "KHR_draco_mesh_compression" || e === "KHR_texture_basisu") throw new Error("The file uses a packing that cannot be pictured here (" + e + ").");
    const acc = j.accessors || [], many = () => new Error("The model has more than 1,000,000 triangles.");
    for (const a of acc) if (!(a.count >= 0) || a.count > 3 * MAX_TRIS + 100_000) throw many();
    let tris = 0;
    for (const n of j.nodes || []) {
      const mesh = n.mesh === undefined ? null : (j.meshes || [])[n.mesh]; if (!mesh) continue;
      const inst = n.extensions && n.extensions.EXT_mesh_gpu_instancing, one = inst && Object.values(inst.attributes || {})[0], times = one !== undefined && acc[one] ? acc[one].count : 1;
      for (const p of mesh.primitives || []) { const a = acc[p.indices !== undefined ? p.indices : (p.attributes || {}).POSITION], c = a ? a.count : 0, mode = p.mode === undefined ? 4 : p.mode; tris += times * (mode === 4 ? Math.floor(c / 3) : mode > 4 ? Math.max(0, c - 2) : 0); }
    }
    if (tris > MAX_TRIS) throw many();
    const bin = 20 + len + 8;
    return { json: j, tris, bin };
  }
  const pure = { guessName, guessCategory, inspect, SIDES, HEIGHT, CAMERA };
  if (typeof module !== "undefined" && module.exports) module.exports = pure;
  if (typeof document === "undefined") return;

  const api = () => (root.SyokMesh3D && root.SyokMesh3D.api ? root.SyokMesh3D.api() : null);
  const hex = async (buf) => Array.from(new Uint8Array(await crypto.subtle.digest("SHA-256", buf)), (x) => x.toString(16).padStart(2, "0")).join("");

  // ---------------------------------------------------------------- the server
  async function call(path, opts) {
    const a = api(); if (!a || !a.App || !a.App.apiRaw) throw new Error("Sign in to Syok AI first.");
    let r; try { r = await a.App.apiRaw(BASE + path, opts); } catch (e) { throw Object.assign(new Error((e && e.data && e.data.message) || "No answer from Syok. Check your connection."), { status: e && e.status, code: e && e.code }); }
    if (r.ok) return r;
    const j = await r.json().catch(() => ({}));
    throw Object.assign(new Error(String(j.message || "Syok answered with an error (" + r.status + ").").slice(0, 400)), { status: r.status, code: j.error });
  }
  const get = async (path) => (await call(path)).json();
  const post = async (path, body) => (await call(path, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) })).json();

  // ---------------------------------------------------------------- opening a model file with three.js
  /** The same lamps as the Studio: they turn with the camera, and shiny parts reflect a plain room. */
  async function stage(t, renderer, scene) {
    scene.add(new t.HemisphereLight(0xffffff, 0x334455, 1.1));
    const key = new t.DirectionalLight(0xffffff, 1.6), fill = new t.DirectionalLight(0xffffff, 0.5); scene.add(key); scene.add(fill);
    let env = null;
    try { const { RoomEnvironment } = await import("three/addons/environments/RoomEnvironment.js"), pm = new t.PMREMGenerator(renderer), room = new RoomEnvironment(); env = pm.fromScene(room, 0.04); if (room.dispose) room.dispose(); pm.dispose(); scene.environment = env.texture; scene.environmentIntensity = 0.3; } catch { /* shiny metal only looks darker */ }
    const back = new t.Vector3();
    scene.onBeforeRender = (r, sc, cam) => { const q = cam.quaternion; key.position.set(200, 300, 150).applyQuaternion(q); fill.position.set(-200, 100, -150).applyQuaternion(q); back.set(0, 0, 1).applyQuaternion(q); if (scene.environmentRotation) scene.environmentRotation.y = Math.atan2(back.x, back.z); key.updateMatrixWorld(); fill.updateMatrixWorld(); };
    return () => { if (env) env.dispose(); };
  }
  function free(obj) {
    const seen = new Set(), drop = (x) => { if (x && !seen.has(x)) { seen.add(x); x.dispose(); if (x.isTexture && x.image && x.image.close) x.image.close(); } };
    obj.traverse((o) => { if (o.geometry) drop(o.geometry); for (const m of [].concat(o.material || [])) { for (const v of Object.values(m)) if (v && v.isTexture) drop(v); drop(m); } if (o.skeleton) o.skeleton.dispose(); });
  }
  /** Parses a GLB, every picture in it included, centred and scaled to one unit. -> {group, half: half size on each side, dispose} */
  async function load(t, buf) {
    const info = inspect(buf), j = info.json;
    for (const im of j.images || []) { // three.js goes on without a picture that will not decode; a reviewer must not
      let blob = null;
      try {
        if (im.uri) blob = await (await fetch(im.uri)).blob();
        else { const bv = j.bufferViews[im.bufferView]; blob = new Blob([new Uint8Array(buf, info.bin + (bv.byteOffset || 0), bv.byteLength)], { type: im.mimeType }); }
        if (!/webp|avif|png|jpeg/.test(blob.type)) throw new Error("kind"); (await createImageBitmap(blob)).close();
      } catch { throw new Error("A picture inside the file is broken or of an unknown kind."); }
    }
    const manager = new t.LoadingManager(); manager.setURLModifier((u) => (/^(data|blob):/.test(u) ? u : "data:,"));
    const loader = new t.GLTFLoader(manager);
    if ((j.extensionsUsed || []).includes("EXT_meshopt_compression")) loader.setMeshoptDecoder((await import("/app/vendor/meshopt/meshopt_decoder.js")).MeshoptDecoder);
    let gltf; try { gltf = await new Promise((res, rej) => loader.parse(buf.slice(0), "", res, rej)); } catch { throw new Error("This 3D file could not be opened."); }
    const model = gltf.scene, wrap = new t.Group(); wrap.add(model); wrap.updateMatrixWorld(true);
    try {
      let tris = 0; model.traverse((o) => { if (o.isMesh) { const g = o.geometry; tris += ((g.index ? g.index.count : g.attributes.position.count) / 3) * (o.isInstancedMesh ? o.count : 1); if (o.isSkinnedMesh) o.frustumCulled = false; } });
      if (tris > MAX_TRIS) throw new Error("The model has more than 1,000,000 triangles.");
      const box = new t.Box3().setFromObject(wrap, true), size = box.getSize(new t.Vector3()), big = Math.max(size.x, size.y, size.z);
      if (!(tris > 0) || box.isEmpty() || !(big > 0) || !Number.isFinite(big)) throw new Error("No 3D shape was found in that file.");
      model.position.sub(box.getCenter(new t.Vector3())); wrap.scale.setScalar(1 / big); wrap.updateMatrixWorld(true);
      return { group: wrap, half: size.multiplyScalar(0.5 / big), dispose: () => free(wrap) };
    } catch (e) { free(wrap); throw e; }
  }
  const FOV = 30;
  const direction = (t, i) => { const az = (i * Math.PI) / 4, up = (HEIGHT[i] * Math.PI) / 180; return new t.Vector3(Math.sin(az) * Math.cos(up), Math.sin(up), Math.cos(az) * Math.cos(up)); };
  /** One distance for all eight views, so the box round the model fits in every one of them. */
  function distance(t, half) {
    const k = Math.tan((FOV * Math.PI) / 360) * 0.92; let d = 0;
    for (let i = 0; i < 8; i++) {
      const dir = direction(t, i), right = new t.Vector3(0, 1, 0).cross(dir).normalize(), up = dir.clone().cross(right);
      for (let c = 0; c < 8; c++) { const p = new t.Vector3(c & 1 ? half.x : -half.x, c & 2 ? half.y : -half.y, c & 4 ? half.z : -half.z); d = Math.max(d, p.dot(dir) + Math.max(Math.abs(p.dot(right)), Math.abs(p.dot(up))) / k); }
    }
    return d;
  }
  /** A JPEG under `max` bytes: quality 0.85, lowered step by step until it fits. -> base64 (no "data:" prefix) */
  function fit(canvas, max) {
    for (let q = 0.85; q > 0.04; q -= 0.1) { const b64 = canvas.toDataURL("image/jpeg", q).split(",")[1]; if ((b64.length * 3) / 4 - (b64.endsWith("==") ? 2 : b64.endsWith("=") ? 1 : 0) < max) return b64; }
    throw new Error("A picture could not be made small enough.");
  }
  let queueOfPictures = Promise.resolve();
  async function takePictures(glb) {
    const a = api(); if (!a) throw new Error("Open 3D Studio first.");
    const t = await a.three(), buf = glb instanceof ArrayBuffer ? glb : glb.buffer.slice(glb.byteOffset, glb.byteOffset + glb.byteLength);
    const model = await load(t, buf); let renderer = null, done = null;
    try {
      renderer = new t.WebGLRenderer({ antialias: true, preserveDrawingBuffer: true }); renderer.setPixelRatio(1); renderer.setSize(SIZE, SIZE, false); renderer.setClearColor(0xd9d9d9, 1);
      const scene = new t.Scene(); done = await stage(t, renderer, scene); scene.add(model.group);
      const far = distance(t, model.half), cam = new t.PerspectiveCamera(FOV, 1, far / 100, far * 4), out = [];
      for (let i = 0; i < 8; i++) { cam.position.copy(direction(t, i)).multiplyScalar(far); cam.lookAt(0, 0, 0); cam.updateMatrixWorld(); renderer.render(scene, cam); if (renderer.getContext().isContextLost()) throw new Error("The graphics card stopped while taking the pictures. Try again."); out.push({ side: sideName(i), b64: fit(renderer.domElement, MAX_PICTURE) }); }
      return out;
    } finally { model.dispose(); if (done) done(); if (renderer) { renderer.dispose(); renderer.forceContextLoss(); } }
  }
  /** One at a time: a browser only gives a page a few drawing contexts. */
  function eightPictures(glbBytes) { const run = queueOfPictures.then(() => takePictures(glbBytes)); queueOfPictures = run.catch(() => undefined); return run; }

  /** The turning model on the card. Draws only when something moves. */
  async function turntable(host, buf) {
    const t = await api().three(), model = await load(t, buf); let renderer = null;
    try { renderer = new t.WebGLRenderer({ antialias: true, alpha: true }); } catch (e) { model.dispose(); throw e; }
    const scene = new t.Scene(), done = await stage(t, renderer, scene); scene.add(model.group);
    const far = distance(t, model.half), cam = new t.PerspectiveCamera(FOV, 1, far / 100, far * 20); cam.position.copy(direction(t, 0)).multiplyScalar(far);
    const canvas = renderer.domElement; canvas.tabIndex = 0; canvas.setAttribute("role", "img"); canvas.setAttribute("aria-label", "The model. Drag or use the arrow keys to turn it, the wheel or plus and minus to zoom."); renderer.setPixelRatio(Math.min(root.devicePixelRatio || 1, 2)); host.textContent = ""; host.appendChild(canvas);
    const controls = new t.OrbitControls(cam, canvas); controls.enablePan = false; controls.minDistance = far * 0.3; controls.maxDistance = far * 3;
    const draw = () => renderer.render(scene, cam);
    const size = () => { const w = host.clientWidth || 300, h = host.clientHeight || 300; renderer.setSize(w, h, false); cam.aspect = w / h; cam.zoom = Math.min(1, w / h); cam.updateProjectionMatrix(); draw(); };
    controls.addEventListener("change", draw); const ro = new ResizeObserver(size); ro.observe(host); size();
    const turn = (az, polar, zoom) => { const s = new t.Spherical().setFromVector3(cam.position); s.theta += az; s.phi = Math.min(Math.PI - 0.05, Math.max(0.05, s.phi + polar)); s.radius = Math.min(far * 3, Math.max(far * 0.3, s.radius * zoom)); cam.position.setFromSpherical(s); controls.update(); draw(); };
    canvas.addEventListener("keydown", (e) => { const step = { ArrowLeft: [-0.3, 0, 1], ArrowRight: [0.3, 0, 1], ArrowUp: [0, -0.2, 1], ArrowDown: [0, 0.2, 1], "+": [0, 0, 0.85], "=": [0, 0, 0.85], "-": [0, 0, 1.18] }[e.key]; if (step) { e.preventDefault(); turn(...step); } });
    return () => { ro.disconnect(); controls.dispose(); model.dispose(); done(); renderer.dispose(); renderer.forceContextLoss(); canvas.remove(); };
  }

  // ---------------------------------------------------------------- the window
  const st = { box: null, body: null, tab: "waiting", front: null, queue: [], starters: { approved: 0, needed: 50 }, open: false, at: 0, view: 0, inflight: new Map(), checkErr: new Map(), unfinished: new Map(), history: [], historyOpen: false, examPassed: false, urls: [], stopView: null, all: null, deciding: false, rejecting: false, back: null, last: "", files: [], uploading: false, exam: null, shot: new Map(), sp: null, spErr: "", spAll: false, make: null, spErrs: new Map(), spUrls: new Map() };

  /** el("button.btn", {onclick}, "text", child…) */
  function el(spec, props, ...kids) {
    const [tag, ...cls] = spec.split("."), n = document.createElement(tag || "div"); if (cls.length) n.className = cls.join(" ");
    for (const [k, v] of Object.entries(props || {})) { if (v === undefined || v === null || v === false) continue; if (k.startsWith("on")) n.addEventListener(k.slice(2), v); else if (k === "value" || k === "checked" || k === "disabled") n[k] = v; else n.setAttribute(k, v === true ? "" : String(v)); }
    for (const c of kids.flat()) if (c !== null && c !== undefined && c !== false) n.append(c.nodeType ? c : document.createTextNode(String(c)));
    return n;
  }
  const btn = (label, fn, kind, props) => el("button." + (kind || "m3rv-b"), Object.assign({ type: "button", onclick: fn }, props), label);
  const text = (v) => (typeof v === "string" ? v : v === null || v === undefined ? "" : String(v));

  const CSS = `#m3Review{position:fixed;inset:0;z-index:99990;background:rgba(0,0,0,.65);display:flex;align-items:center;justify-content:center;font:12.5px/1.45 system-ui,-apple-system,"Segoe UI",Roboto,sans-serif;color:var(--bl-text,#d9d9d9)}
#m3Review *{box-sizing:border-box}
#m3Review .m3rv-win{display:flex;flex-direction:column;width:min(1180px,calc(100% - 20px));height:calc(100% - 20px);background:var(--bl-bg,#1d1d1d);border:1px solid var(--bl-line-2,#4a4a4a);border-radius:8px;overflow:hidden}
#m3Review .m3rv-head{display:flex;flex-wrap:wrap;gap:4px;align-items:center;padding:6px 8px;background:var(--bl-head,#3d3d3d)}
#m3Review .m3rv-head b{margin-right:8px;font-size:13px}
#m3Review .m3rv-sp{flex:1}
#m3Review .m3rv-body{flex:1;min-height:0;overflow:auto;padding:10px}
#m3Review button{min-height:26px;padding:3px 10px;border:1px solid var(--bl-line-2,#4a4a4a);border-radius:4px;background:var(--bl-panel,#303030);color:var(--bl-text,#d9d9d9);font:inherit;cursor:pointer}
#m3Review button:hover:not(:disabled){background:var(--bl-hover,#5a5a5a)}
#m3Review button:disabled{opacity:.45;cursor:default}
#m3Review button.hot,#m3Review button[aria-selected="true"],#m3Review button[aria-pressed="true"]{background:var(--bl-acc,#7c3aed);border-color:var(--bl-acc,#7c3aed);color:#fff}
#m3Review :focus-visible{outline:2px solid var(--bl-acc-2,#a78bfa);outline-offset:1px}
#m3Review input[type=text],#m3Review input[type=date],#m3Review input[type=number],#m3Review select,#m3Review textarea{max-width:100%;min-width:0;padding:4px 6px;border:1px solid var(--bl-line-2,#4a4a4a);border-radius:4px;background:var(--bl-field,#111);color:var(--bl-text,#d9d9d9);font:inherit}
#m3Review .row{display:flex;flex-wrap:wrap;gap:6px;align-items:center;margin:6px 0}
#m3Review .dim{color:var(--bl-dim,#9a9a9a)}
#m3Review .err{color:var(--bl-err,#f08a8a)}
#m3Review .good{color:var(--bl-ok,#8fd69c)}
#m3Review h3{margin:0 0 4px;font-size:13.5px;overflow-wrap:anywhere}
#m3Review h4{margin:14px 0 4px;font-size:12.5px}
#m3Review .card{display:grid;grid-template-columns:minmax(0,1.1fr) minmax(0,1fr);gap:12px;align-items:start}
#m3Review .turn{height:min(39vh,440px);min-height:220px;border-radius:6px;background:var(--bl-view,#3a3a3a);display:flex;align-items:center;justify-content:center;text-align:center;overflow:hidden}
#m3Review .turn canvas{width:100%;height:100%;touch-action:none;cursor:grab}
#m3Review .turn p{margin:12px}
#m3Review .pics{display:grid;grid-template-columns:repeat(4,minmax(0,1fr));gap:4px;margin-top:6px}
#m3Review figure{margin:0;text-align:center;font-size:11px;color:var(--bl-dim,#9a9a9a)}
#m3Review figure img,#m3Review figure div{display:block;width:100%;aspect-ratio:1;border-radius:4px;background:#d9d9d9;object-fit:contain}
#m3Review figure button{display:block;width:100%;padding:0;border:0;min-height:0}
#m3Review .big{position:fixed;inset:0;z-index:2;background:rgba(0,0,0,.85);display:flex;flex-direction:column;align-items:center;justify-content:center;gap:8px}
#m3Review .big img{max-width:94vw;max-height:80vh}
#m3Review table{width:100%;border-collapse:collapse;table-layout:fixed;overflow-wrap:break-word}
#m3Review th,#m3Review td{border:1px solid var(--bl-line-2,#4a4a4a);padding:3px 5px;text-align:left;vertical-align:top;font-size:12px}
#m3Review th:first-child{width:32%}
#m3Review .mk{display:inline-block;padding:0 6px;border-radius:3px;font-weight:600;border:1px solid currentColor;white-space:nowrap}
#m3Review .mk-ok{color:var(--bl-ok,#8fd69c)}#m3Review .mk-flag,#m3Review .mk-return{color:#fcd34d}#m3Review .mk-red,#m3Review .mk-block{color:var(--bl-err,#f08a8a)}
#m3Review .acts{position:sticky;bottom:-10px;margin:10px 0 0;padding:8px 0;background:var(--bl-bg,#1d1d1d);display:flex;flex-wrap:wrap;gap:6px;align-items:center}
#m3Review .rej{border:1px solid var(--bl-acc,#7c3aed);border-radius:6px;padding:8px;margin-top:8px}
#m3Review .rej textarea{width:100%}
#m3Review .rej .row button{text-align:left}
#m3Review .item{display:flex;flex-wrap:wrap;gap:6px 8px;align-items:center;padding:6px 0;border-top:1px solid var(--bl-line-2,#4a4a4a)}
#m3Review .item>.grow{flex:1 1 200px;min-width:0;overflow-wrap:anywhere}
#m3Review details{margin-top:12px}#m3Review summary{cursor:pointer;padding:3px 0}
#m3Review .drop{border:2px dashed var(--bl-line-2,#4a4a4a);border-radius:8px;padding:14px;text-align:center}
#m3Review .drop.over{border-color:var(--bl-acc-2,#a78bfa)}
#m3Review input[type=file]{max-width:100%;font:inherit}
#m3Review progress{width:160px;max-width:100%;accent-color:var(--bl-acc,#7c3aed)}
#m3Review .link{border:0;background:none;text-decoration:underline;padding:3px 2px}
#m3Review .sp-grid{display:grid;grid-template-columns:repeat(auto-fill,minmax(160px,1fr));gap:6px;max-height:min(56vh,640px);overflow:auto;padding:6px;border:1px solid var(--bl-line-2,#4a4a4a);border-radius:6px}
#m3Review .sp-card{display:flex;flex-direction:column;gap:3px;min-width:0;padding:5px;border:1px solid var(--bl-line-2,#4a4a4a);border-radius:6px;overflow-wrap:anywhere;font-size:12px}
#m3Review .sp-pic{display:flex;align-items:center;justify-content:center;width:100%;aspect-ratio:1;flex:none;border-radius:4px;background:#d9d9d9;color:#444;overflow:hidden;text-align:center}
#m3Review button.sp-pic{padding:0;border:0;min-height:0}
#m3Review button.sp-pic:hover{background:#d9d9d9}
#m3Review .sp-pic img{display:block;width:100%;height:100%;object-fit:contain}
#m3Review .sp-card .sp-btns{display:flex;flex-wrap:wrap;gap:4px;margin-top:auto;padding-top:2px}
#m3Review .sp-card .sp-btns button{padding:3px 6px}
@media (max-width:760px){#m3Review .m3rv-win{width:100%;height:100%;border:0;border-radius:0}#m3Review .card{grid-template-columns:minmax(0,1fr)}#m3Review .turn{height:46vh}#m3Review th,#m3Review td{padding:3px}}`;

  const dropView = () => { st.view++; if (st.stopView) { st.stopView(); st.stopView = null; } for (const u of st.urls) URL.revokeObjectURL(u); st.urls = []; };
  const problem = (where, e) => where.append(el("p.err", { role: "alert" }, e.message));

  function close() {
    if (!st.box) return; dropView(); if (st.all) st.all.stop = true; if (st.make) st.make.stop = true; for (const u of st.spUrls.values()) if (u.url) URL.revokeObjectURL(u.url); st.spUrls.clear(); st.uploading = false; if (st.exam) st.exam.stop = true;
    root.removeEventListener("keydown", onOutside, true); st.box.remove(); st.box = st.body = null; if (st.back && st.back.focus) st.back.focus();
  }
  /** While the window is open the keys belong to it: the Studio behind must not turn, delete or undo anything. */
  const onOutside = (e) => { if (st.box && !st.box.contains(e.target)) onKey(e); }; // focus fell to the page, e.g. after a redraw
  function onKey(e) {
    if (!st.box) return; e.stopPropagation();
    const big = st.box.querySelector(".big");
    if (e.key === "Escape") { e.preventDefault(); if (big) big.remove(); else if (st.rejecting) { st.rejecting = false; paintActions(); focusOn(".m3rv-reject"); } else close(); return; }
    if (e.key === "Tab") { const list = [...(big || st.box).querySelectorAll("button:not(:disabled),input:not(:disabled),select,textarea,canvas[tabindex]")].filter((x) => x.getClientRects().length); if (!list.length) return; const i = list.indexOf(document.activeElement), n = e.shiftKey ? (i <= 0 ? list.length - 1 : i - 1) : i < 0 || i === list.length - 1 ? 0 : i + 1; e.preventDefault(); list[n].focus(); return; }
    if (st.tab !== "waiting" || big || e.repeat || e.ctrlKey || e.metaKey || e.altKey || (e.target && /^(INPUT|TEXTAREA|SELECT)$/.test(e.target.tagName))) return;
    const k = e.key.toLowerCase(); if (k === "a") { e.preventDefault(); approve(); } else if (k === "r") { e.preventDefault(); startReject(); }
  }
  const focusOn = (sel) => { const x = st.box && st.box.querySelector(sel); if (x) x.focus(); };

  async function open() {
    const a = api(); if (!a) return false;
    if (st.box) { focusOn("[aria-selected=true]"); return true; }
    let front; try { front = await get(""); } catch (e) { a.setNote(e.message, "err"); return false; }
    if (!front || front.founder !== true) { a.setNote("The review window is only for Syok's reviewer.", "err"); return false; }
    if (st.box) return true;
    st.front = front; st.open = front.open === true; st.back = document.activeElement; st.tab = "waiting"; st.rejecting = false; st.last = ""; st.at = 0; st.checkErr.clear(); st.unfinished.clear(); st.shot.clear(); st.historyOpen = false; if (st.all && !st.all.running) st.all = null; if (st.make && !st.make.running) st.make = null; if (!(st.make && st.make.running)) st.sp = null; st.spErr = ""; st.spAll = false; st.spErrs.clear();
    if (!document.getElementById("m3rv-style")) document.head.appendChild(el("style", { id: "m3rv-style" }, CSS));
    const tabs = [["waiting", "Waiting"], ["reports", "Reports"], ["starters", "Starter models"], ["settings", "Gallery settings"], ["exam", "Judge exam"]];
    st.body = el("div.m3rv-body", { role: "tabpanel" });
    st.box = el("div", { id: "m3Review", role: "dialog", "aria-modal": "true", "aria-label": "Gallery review" }, el("div.m3rv-win", null,
      el("div.m3rv-head", { role: "tablist" }, el("b", null, "Gallery review"), tabs.map(([id, label]) => btn(label, () => go(id), "m3rv-tab", { role: "tab", "data-tab": id, "aria-selected": "false" })), el("span.m3rv-sp"), btn("Close", close, "m3rv-x")), st.body));
    st.box.addEventListener("keydown", onKey); document.body.appendChild(st.box); root.addEventListener("keydown", onOutside, true);
    await go("waiting"); focusOn("[data-tab=waiting]"); return true;
  }
  async function go(tab) {
    if (!st.box) return; dropView(); st.tab = tab; st.rejecting = false;
    for (const b of st.box.querySelectorAll("[data-tab]")) b.setAttribute("aria-selected", String(b.dataset.tab === tab));
    st.body.textContent = ""; st.body.append(el("p.dim", null, "Loading…")); const mine = st.view;
    try { await { waiting: showWaiting, reports: showReports, starters: showStarters, settings: showSettings, exam: showExam }[tab](mine); }
    catch (e) { if (mine === st.view && st.box) { st.body.textContent = ""; problem(st.body, e); st.body.append(btn("Try again", () => go(tab))); } }
  }
  async function loadQueue() { const q = await get("/review/queue"); st.queue = q.items || []; st.history = q.history || []; st.starters = q.starters || st.starters; st.open = q.open === true; st.examPassed = q.examPassed === true; }

  // ---------------------------------------------------------------- Waiting
  const verdictOf = (c) => { let v = c && c.verdict; if (typeof v === "string") { try { v = JSON.parse(v); } catch { v = null; } } return v && Array.isArray(v.judges) ? v : null; };
  const current = () => st.queue[st.at] || null;
  async function showWaiting(mine) { await loadQueue(); if (mine !== st.view) return; paintWaiting(); }

  /** Fetches the real file and refuses it when its fingerprint is not the card's. */
  async function realFile(c) {
    const buf = await (await call("/review/" + encodeURIComponent(c.id) + "/file")).arrayBuffer();
    if (buf.byteLength > MAX_FILE) throw new Error("The file is over 30 MB.");
    if ((await hex(buf)) !== c.sha256) throw new Error("The file is not the one that was shared (its fingerprint does not match). Do not approve it.");
    return buf;
  }
  const UNFINISHED = "A judge did not answer. Try again.";
  const cardOnScreen = (c) => st.tab === "waiting" && current() === c;
  /** Eight pictures of the real file, sent to the three judges. One run for one card, whoever asks. */
  function judge(c, bytes) {
    let p = st.inflight.get(c.id); if (p) return p;
    st.checkErr.delete(c.id); st.unfinished.delete(c.id);
    p = (async () => {
      const shots = await eightPictures(bytes || (await realFile(c))); st.shot.set(c.id, shots); if (cardOnScreen(c)) paintVerdict();
      const r = await post("/review/" + encodeURIComponent(c.id) + "/pictures", { camera: CAMERA, pictures: shots.map((s) => s.b64), sha256: c.sha256 });
      if (!r.verdict) throw new Error("The judges gave no answer. Try again.");
      // No state with a refusal: it comes only from judges that did not answer, so Syok stored nothing and the card is still unchecked.
      if (r.state === undefined && r.verdict.outcome !== "founder") { c.verdict = null; st.unfinished.set(c.id, r.verdict); throw new Error(UNFINISHED); }
      for (const x of [c, ...st.queue.filter((y) => y.id === c.id)]) { x.verdict = r.verdict; if (r.state) { x.state = r.state; if (r.state !== "pending") x.reason = r.verdict.reason; } }
    })().catch((e) => { st.checkErr.set(c.id, e.message); throw e; }).finally(() => st.inflight.delete(c.id));
    st.inflight.set(c.id, p); return p;
  }
  const byJudges = (c) => c.state === "returned" || c.state === "blocked";
  function head() {
    const todo = st.queue.filter((c) => !verdictOf(c)).length, a = st.all;
    return el("div.row", { id: "m3rvHead" }, el("b", null, st.queue.length ? (st.at + 1) + " of " + st.queue.length + " waiting" : "0 waiting"),
      a && a.running ? [el("progress", { max: a.total, value: a.done, "aria-label": "Checking" }), el("span", { role: "status" }, "Checking " + Math.min(a.done + 1, a.total) + " of " + a.total + "…"), btn(a.stop ? "Stopping…" : "Stop", () => { a.stop = true; paintHead(); }, "m3rv-stop", { disabled: a.stop })]
        : btn("Check all waiting (" + todo + ")", checkAll, "m3rv-all", { disabled: !todo }),
      el("span.m3rv-sp"), btn("Previous", () => move(-1), "m3rv-prev", { disabled: st.at <= 0 }), btn("Skip", () => move(1), "m3rv-next", { disabled: st.at >= st.queue.length - 1 }), btn("Reload", () => go("waiting")),
      a && !a.running ? el("div", { role: "status", style: "flex:1 1 100%" }, a.summary, a.failed.map((f) => el("div.err", null, f))) : null);
  }
  const paintHead = () => { const h = st.box && st.box.querySelector("#m3rvHead"); if (h) h.replaceWith(head()); };
  function move(by) {
    const n = Math.min(st.queue.length - 1, Math.max(0, st.at + by)); if (n === st.at) return;
    const next = st.queue[n]; settle(next); st.at = Math.max(0, st.queue.indexOf(next)); st.rejecting = false; st.last = ""; paintWaiting();
  }
  /** Cards the judges sent back or blocked are no longer waiting: they move to the list under the card. */
  function settle(keep) { const gone = st.queue.filter((c) => byJudges(c) && c !== keep); if (!gone.length) return; st.queue = st.queue.filter((c) => !gone.includes(c)); st.history = [...gone, ...st.history]; }
  async function checkAll() {
    if (st.all && st.all.running) return;
    const list = st.queue.filter((c) => !verdictOf(c)), a = st.all = { running: true, stop: false, done: 0, total: list.length, failed: [], summary: "" }; let good = 0;
    paintHead();
    for (const c of list) {
      if (a.stop || !st.box) break;
      try { await judge(c); good++; } catch (e) { a.failed.push(text(c.name) + ": " + e.message); }
      a.done++; if (st.tab === "waiting") { paintHead(); if (current() === c) paintWaiting(); }
    }
    a.running = false; a.summary = (a.stop ? "Stopped. " : "Finished. ") + good + " checked, " + a.failed.length + " failed" + (list.length - a.done ? ", " + (list.length - a.done) + " not started." : ".");
    if (st.tab === "waiting") paintHead();
  }

  let shown = { loaded: false, fileBad: "", picBad: false };
  function paintWaiting() {
    if (!st.box || st.tab !== "waiting") return;
    dropView(); const mine = st.view, c = current(); st.body.textContent = ""; shown = { loaded: false, fileBad: "", picBad: false };
    st.body.append(head());
    if (st.last) st.body.append(el("p.good", { role: "status", id: "m3rvLast" }, st.last));
    if (!c) { st.body.append(el("p.dim", null, "Nothing is waiting for you."), history()); return; }
    const turn = el("div.turn", null, el("p", null, "Getting the real file…")), pics = el("div.pics", { "aria-label": "The eight pictures" }), v = el("div", { id: "m3rvVerdict" }), acts = el("div", { id: "m3rvActs" });
    const from = c.remixedFrom && c.remixedFrom.note ? c.remixedFrom.note : c.parent ? (c.parent_note || "a model that is gone") : "";
    const maker = c.maker && c.maker.name ? c.maker.name : "unknown";
    st.body.append(el("div.card", null, el("div", null, turn, pics), el("div", null,
      el("h3", { id: "m3rvName" }, text(c.name)), c.about ? el("div", { style: "overflow-wrap:anywhere" }, text(c.about)) : null,
      el("div.dim", { style: "overflow-wrap:anywhere" }, "By " + text(maker) + (c.starter ? " (starter)" : "") + " · Category: " + text(c.category) + " · Licence: " + text(c.licence || "CC BY 4.0")),
      from ? el("div", { style: "overflow-wrap:anywhere" }, "Remixed from: " + text(from)) : null,
      el("div.dim", null, [c.tris ? Number(c.tris).toLocaleString("en-US") + " triangles" : "", c.size ? (c.size / 1048576).toFixed(1) + " MB" : "", c.state && c.state !== "pending" ? "state: " + c.state : "", reportCount(c) ? reportCount(c) + " report(s)" : ""].filter(Boolean).join(" · ")),
      v, acts)), history());
    paintVerdict(); paintActions();
    const stale = () => mine !== st.view;
    const file = realFile(c);
    file.then(async (buf) => {
      if (stale()) return;
      try {
        const stop = await turntable(turn, buf); if (stale()) return stop(); st.stopView = stop; shown.loaded = true;
      } catch (e) { if (stale()) return; shown.fileBad = e.message; turn.textContent = ""; turn.append(el("p.err", { role: "alert" }, e.message)); }
      paintActions();
    }, (e) => { if (stale()) return; shown.fileBad = e.message; turn.textContent = ""; turn.append(el("p.err", { role: "alert" }, e.message)); paintVerdict(); paintActions(); });
    if (verdictOf(c) && !st.shot.has(c.id)) storedPictures(c, pics, mine);
    else if (verdictOf(c)) paintPictures(pics, st.shot.get(c.id));
    else {
      const run = () => file.then((buf) => { if (stale()) return; const p = judge(c, buf); paintVerdict(); return p.then(() => { if (stale()) return; paintPictures(pics, st.shot.get(c.id) || []); paintVerdict(); paintActions(); paintHead(); }); }).catch(() => { if (stale()) return; if (st.shot.has(c.id)) paintPictures(pics, st.shot.get(c.id)); paintVerdict(); paintActions(); });
      if (!st.checkErr.has(c.id)) run(); else if (st.shot.has(c.id)) paintPictures(pics, st.shot.get(c.id));
    }
  }
  const reportCount = (c) => (Array.isArray(c.reports) ? c.reports.length : Number(c.reports) || 0);
  function figure(side, src) {
    const img = el("img", { src, alt: "Picture from the " + side });
    return el("figure", null, btn(img, () => { const big = el("div.big", { role: "dialog", "aria-label": "Picture from the " + side, onclick: () => big.remove() }, el("img", { src, alt: "Picture from the " + side }), btn("Close picture", () => big.remove(), "m3rv-bigx")); st.box.append(big); big.querySelector("button").focus(); }, "m3rv-pic", { "aria-label": "Make the " + side + " picture bigger" }), el("figcaption", null, side));
  }
  const paintPictures = (where, shots) => { where.textContent = ""; where.append(...shots.map((s) => figure(s.side, "data:image/jpeg;base64," + s.b64))); };
  /** A checked card: the pictures the judges saw, as Syok stored them. */
  async function storedPictures(c, where, mine) {
    const figs = SIDES.map((_s, n) => el("figure", null, el("div"), el("figcaption", null, sideName(n)))); where.append(...figs);
    await Promise.all(SIDES.map(async (_side, n) => {
      try {
        const b = await (await call("/m/" + encodeURIComponent(c.id) + "/picture/" + n)).blob(); if (mine !== st.view) return;
        const u = URL.createObjectURL(new Blob([b], { type: "image/jpeg" })); st.urls.push(u); figs[n].replaceWith(figure(sideName(n), u));
      } catch { if (mine !== st.view) return; shown.picBad = true; figs[n].firstChild.textContent = "missing"; figs[n].firstChild.style.color = "#900"; }
    }));
  }
  const mark = (m) => { const [sign, word] = MARKS[m] || ["?", "Unknown"]; return el("span.mk.mk-" + (MARKS[m] ? m : "flag"), null, sign + " " + word); };
  function verdictTable(v) {
    const out = [el("table", null,
      el("thead", null, el("tr", null, el("th", null, "Question"), v.judges.map((j, i) => el("th", { scope: "col" }, "Judge " + (i + 1), el("div.dim", null, text(j.maker || j.model)))))),
      el("tbody", null, QUESTIONS.map(([k, label], row) => el("tr", { "data-q": k }, el("th", { scope: "row" }, label, el("div", null, mark(v[k]))),
        v.judges.map((j) => (j.failed ? (row === 0 ? el("td.err", { rowspan: QUESTIONS.length }, "did not answer (counts as no)") : null) : el("td" + (j[k] === "yes" ? "" : ".err"), null, j[k] === "yes" ? "✓ yes" : "✗ no")))))))];
    v.judges.forEach((j, i) => { if (j.why && !j.failed) out.push(el("div.dim", { style: "overflow-wrap:anywhere" }, "Judge " + (i + 1) + ": " + text(j.why))); });
    return out;
  }
  function paintVerdict() {
    const box = st.box && st.box.querySelector("#m3rvVerdict"), c = current(); if (!box || !c) return; box.textContent = "";
    const v = verdictOf(c), busy = st.inflight.has(c.id), half = st.unfinished.get(c.id);
    if (!v) {
      if (busy) box.append(el("p", { role: "status" }, st.shot.has(c.id) ? "The three judges are looking…" : "Taking eight pictures…"));
      else if (st.checkErr.has(c.id)) box.append(el("p.err", { role: "alert" }, half ? UNFINISHED : "Not checked: " + st.checkErr.get(c.id)), btn("Try again", () => { st.checkErr.delete(c.id); st.unfinished.delete(c.id); paintWaiting(); }, "m3rv-retry"), ...(half ? [el("h4", null, "What came back (not kept)"), ...verdictTable(half)] : []));
      else if (!shown.fileBad) box.append(el("p.dim", null, "Not checked yet."));
      return;
    }
    box.append(el("h4", null, "The three judges"), ...verdictTable(v));
    if (v.outcome === "block" || v.outcome === "return") box.append(el("p.err", { id: "m3rvOutcome", role: "alert" }, (v.outcome === "block" ? "Blocked: this can not be approved. " : "The judges say send it back. ") + text(v.reason)));
    else if (v.reason) box.append(el("p", { style: "overflow-wrap:anywhere" }, text(v.reason)));
  }
  /** What the judges returned or blocked by themselves, closed until asked for. */
  function history() {
    if (!st.history.length) return "";
    return el("details", { id: "m3rvHistory", open: st.historyOpen, ontoggle: (e) => { st.historyOpen = e.target.open; } }, el("summary", null, "Decided by the judges (" + st.history.length + ")"),
      st.history.map((c) => { const v = verdictOf(c); return el("div.item", null, el("div.grow", null, el("b", null, text(c.name)), el("span.dim", null, " · " + (c.state === "blocked" ? "Blocked" : "Sent back") + (c.maker && c.maker.name ? " · " + text(c.maker.name) : "")), c.reason ? el("div", null, text(c.reason)) : null, v ? el("details", null, el("summary", null, "The judges' answers"), verdictTable(v)) : null)); }));
  }
  /** "" = Approve may be pressed; otherwise why not. */
  function whyNot(c) {
    const v = verdictOf(c);
    if (shown.fileBad) return "Approve is off: " + shown.fileBad;
    if (v && v.outcome === "block") return "Approve is off: the judges blocked it. " + text(v.reason);
    if (v && v.outcome === "return") return "Approve is off: the judges sent it back. " + text(v.reason);
    if (!v) return st.unfinished.has(c.id) ? "Approve is off. " + UNFINISHED : "Approve is off until the three judges have looked.";
    if (!shown.loaded) return "Approve is off until the real file is on screen.";
    return "";
  }
  function paintActions() {
    const box = st.box && st.box.querySelector("#m3rvActs"), c = current(); if (!box || !c) return;
    const had = box.querySelector("textarea"), typed = had ? had.value : "", inBox = had && document.activeElement === had; box.textContent = "";
    if (byJudges(c)) { box.append(el("div.acts", null, el("span", { id: "m3rvWhy", role: "status" }, "Already " + (c.state === "blocked" ? "blocked" : "sent back") + " by the judges. The maker can read why."), btn("Next", nextAfterJudges, "hot.m3rv-after"))); return; }
    const why = whyNot(c);
    box.append(el("div.acts", null, btn("Approve (A)", approve, "hot.m3rv-approve", { disabled: !!why || st.deciding }), btn("Reject (R)", startReject, "m3rv-reject", { disabled: st.deciding, "aria-expanded": String(st.rejecting) }), why ? el("span.dim", { id: "m3rvWhy", style: "flex:1 1 200px;overflow-wrap:anywhere" }, why) : null));
    if (st.rejecting) {
      const area = el("textarea", { rows: 2, maxlength: 300, "aria-label": "Why it is rejected, in one plain sentence", placeholder: "One plain sentence the maker will read" }); area.value = typed;
      box.append(el("div.rej", null, el("div", null, "Why? Press a ready sentence or write your own."), el("div.row", null, REASONS.map((r) => btn(r, () => { area.value = r; area.focus(); }, "m3rv-reason"))), area,
        el("div.row", null, btn("Send rejection", () => decide(false, area.value), "hot.m3rv-send", { disabled: st.deciding }), btn("Cancel", () => { st.rejecting = false; paintActions(); }), el("span.err", { id: "m3rvRejErr", role: "alert" }))));
      if (inBox) area.focus();
    }
  }
  function nextAfterJudges() { settle(null); st.at = Math.min(st.at, Math.max(0, st.queue.length - 1)); st.last = ""; paintWaiting(); }
  function startReject() { if (!current() || st.deciding || byJudges(current())) return; st.rejecting = true; paintActions(); const x = st.box.querySelector(".rej textarea"); if (x) { x.focus(); x.scrollIntoView({ block: "nearest" }); } }
  function approve() {
    const c = current(); if (!c || st.deciding || byJudges(c) || whyNot(c)) return;
    const v = verdictOf(c), red = QUESTIONS.filter(([k]) => v[k] === "red").map((q) => q[1]);
    if (red.length && !root.confirm("Flagged red: " + red.join(", ") + ". Approve “" + text(c.name) + "” anyway?")) return;
    decide(true, "");
  }
  async function decide(yes, reason) {
    const c = current(); if (!c || st.deciding) return; reason = reason.replace(/\s+/g, " ").trim();
    if (!yes && !reason) { const e = st.box.querySelector("#m3rvRejErr"); if (e) e.textContent = "Write a reason first."; return; }
    st.deciding = true; const mine = st.view; for (const b of st.box.querySelectorAll(".m3rv-approve,.m3rv-reject,.m3rv-send")) b.disabled = true;
    try {
      await post("/review/" + encodeURIComponent(c.id) + "/decide", { approve: yes, reason });
      const i = st.queue.findIndex((x) => x.id === c.id); if (i >= 0) { st.queue.splice(i, 1); if (i < st.at) st.at--; } if (c.starter && yes) st.starters.approved++; st.shot.delete(c.id);
      st.at = Math.min(st.at, Math.max(0, st.queue.length - 1)); st.deciding = false;
      if (st.box && st.tab === "waiting") { st.rejecting = false; st.last = (yes ? "✓ Approved “" : "Rejected “") + text(c.name) + "”."; paintWaiting(); }
    } catch (e) { if (st.box && mine === st.view) { st.deciding = false; paintActions(); problem(st.box.querySelector("#m3rvActs"), e); } }
    finally { st.deciding = false; }
  }

  // ---------------------------------------------------------------- Reports
  async function showReports(mine) {
    const r = await get("/review/reports"); if (mine !== st.view) return;
    const items = r.items || r.reports || []; st.body.textContent = "";
    if (!items.length) { st.body.append(el("p.dim", null, "No open reports.")); return; }
    for (const it of items) {
      const list = Array.isArray(it.reports) ? it.reports : [it], name = it.name || (it.model && it.model.name) || it.modelId || (typeof it.model === "string" ? it.model : it.id), count = it.count || list.length, note = el("span.err", { role: "alert" });
      const row = el("div.item", null, el("div.grow", null, el("b", null, text(name)), el("span.dim", null, " · " + count + (count === 1 ? " report" : " reports") + (it.state ? " · " + it.state : "")),
        list.map((x) => el("div", null, (KINDS[x.kind] || text(x.kind) || "Report") + (x.words ? ": " + text(x.words) : "")))));
      const act = async (keep) => {
        if (!keep && !root.confirm("Take down “" + text(name) + "”?")) return;
        for (const b of row.querySelectorAll("button")) b.disabled = true; note.textContent = "";
        try { await post("/review/reports/" + encodeURIComponent(it.id), { keep }); row.textContent = ""; row.append(el("span.good", { role: "status" }, (keep ? "Kept: " : "Taken down: ") + text(name))); }
        catch (e) { note.textContent = e.message; for (const b of row.querySelectorAll("button")) b.disabled = false; }
      };
      row.append(btn("Keep", () => act(true), "m3rv-keep"), btn("Take down", () => act(false), "m3rv-down"), note); st.body.append(row);
    }
  }

  // ---------------------------------------------------------------- Starter models
  async function showStarters(mine) { await loadQueue(); if (mine !== st.view) return; st.spErr = ""; paintStarters(); loadStarterPictures(mine); }

  // ---- the source pictures: made on Syok's server, one call each. Only a press of a button makes one.
  const STARTER_DOCS = "https://raw.githubusercontent.com/syok-labs/syok-3d-studio/main/docs/community/";
  const NEURON_USD = 0.011 / 1000, TRIES = 3, AT_ONCE = 2;
  async function starterList() {
    let r; try { r = await fetch(STARTER_DOCS + "starters.json", { credentials: "omit" }); } catch { throw new Error("The list of starter models could not be reached. Check your connection."); }
    if (!r.ok) throw new Error("The list of starter models could not be loaded (" + r.status + ").");
    const j = await r.json().catch(() => null), list = ((j && j.starters) || []).filter((s) => s && /^[a-z]+-[a-z0-9-]{2,40}$/.test(s.id) && typeof s.prompt === "string" && s.expect && typeof s.expect === "object");
    if (!list.length) throw new Error("The list of starter models is empty or damaged.");
    return list;
  }
  async function loadStarterPictures(mine) {
    try {
      const [list, r] = await Promise.all([starterList(), get("/review/starter-pictures")]); if (mine !== st.view) return;
      const n = r.neurons || {};
      for (const [k, u] of st.spUrls) if (u.failed) st.spUrls.delete(k);
      st.sp = { list, pics: new Map((r.items || []).map((p) => [p.id, p])), picture: Number(n.picture) || 0, check: Number(n.check) || 0, left: Number.isFinite(r.left) ? r.left : null }; st.spErr = "";
    } catch (e) { if (mine !== st.view) return; if (!making()) st.sp = null; st.spErr = e.message; }
    paintPics();
  }
  const inRepo = (s) => !!(s.picture && s.picture.model);
  const checkOf = (p) => (p && p.check) || {};
  const isReady = (s) => { const p = st.sp.pics.get(s.id); return inRepo(s) || !!(p && (p.kept || checkOf(p).state === "ok")); };
  const spShown = () => st.sp.list.filter((s) => st.spAll || s.first === true);
  const making = () => !!(st.make && st.make.running);
  const countWords = (expect) => Object.entries(expect).map(([k, n]) => n + " " + k).join(", ");

  /** A write the server only puts off (40 a minute for each person, or this picture is already being made) is sent again after a wait.
   *  -> the answer, or null when the run was stopped while waiting. */
  async function patient(send, stopped, waiting) {
    for (let n = 0; ; n++) {
      try { return await send(); }
      catch (e) { if (!((e.status === 429 && e.code === "too_many") || (e.status === 409 && e.code === "busy")) || n >= 20) throw e; }
      waiting();
      for (let left = Math.min(2000 * 2 ** n, 15000); left > 0 && !stopped(); left -= 200) await new Promise((r) => setTimeout(r, 200));
      if (stopped()) return null;
    }
  }
  async function makeOne(m, s) {
    const last = st.sp.pics.get(s.id);
    let seed = Number((last && last.seed) || (s.picture && s.picture.seed)) || 0;
    for (let n = 1; n <= TRIES && !m.stop && !m.halt; n++) {
      seed = (seed % 999999) + 1;
      const say = (words) => { m.now.set(s.id, words); paintCard(s.id); }, doing = n > 1 ? "Making again, try " + n + " of " + TRIES + "…" : "Making…";
      st.spErrs.delete(s.id);
      const r = await patient(() => { say(doing); return post("/review/starter-picture", { id: s.id, prompt: s.prompt, expect: s.expect, seed }); }, () => m.stop || !!m.halt, () => say("Waiting a moment…"));
      if (!r) return;
      if (!r.item) throw new Error("Syok sent no picture back. Try again.");
      st.sp.pics.set(s.id, r.item); if (st.sp.left !== null) st.sp.left = Math.max(0, st.sp.left - 1); m.pictures++;
      if (checkOf(r.item).state === "ok") return;
    }
  }
  /** Makes these, two at a time. One failure does not stop the rest; the daily limit and "not allowed" stop everything. */
  async function makePictures(list) {
    if (making() || !st.sp || !list.length) return;
    const m = st.make = { running: true, stop: false, halt: "", done: 0, total: list.length, pictures: 0, failed: 0, now: new Map(list.map((s) => [s.id, "Waiting its turn"])), summary: "" };
    let next = 0; paintPics();
    const worker = async () => {
      while (!m.stop && !m.halt && next < list.length) {
        const s = list[next++];
        try { await makeOne(m, s); }
        catch (e) {
          if (e.status === 403 || e.code === "daily_limit") { m.halt = e.message; if (e.code === "daily_limit") st.sp.left = 0; }
          else { m.failed++; st.spErrs.set(s.id, e.message); }
        }
        m.now.delete(s.id); m.done++; paintCard(s.id);
      }
    };
    await Promise.all(Array.from({ length: AT_ONCE }, worker));
    m.running = false; m.now.clear();
    const todo = list.filter((s) => !isReady(s)).length;
    m.summary = (m.halt || m.stop ? "Stopped. " : "Finished. ") + m.pictures + (m.pictures === 1 ? " picture made" : " pictures made") + (m.failed ? ", " + m.failed + " failed" : "") + (todo ? ", " + todo + " still not ready." : ".");
    paintPics();
  }
  async function keep(s) {
    const p = st.sp.pics.get(s.id); if (!p) return;
    const on = !p.kept; st.spErrs.delete(s.id);
    try { const r = await patient(() => post("/review/starter-picture/keep", { id: s.id, on }), () => !st.box, () => {}); if (r && r.item) st.sp.pics.set(s.id, r.item); }
    catch (e) { st.spErrs.set(s.id, e.message); }
    paintCard(s.id);
  }

  function bigPicture(name, src) {
    const big = el("div.big", { role: "dialog", "aria-label": name, onclick: () => big.remove() }, el("img", { src, alt: name }), btn("Close picture", () => big.remove(), "m3rv-bigx"));
    st.box.append(big); big.querySelector("button").focus();
  }
  function pictureOf(s) {
    const p = st.sp.pics.get(s.id), name = text(s.name);
    const shown = (src) => btn(el("img", { src, alt: name, loading: "lazy", onerror: (e) => { e.target.replaceWith(document.createTextNode("Picture missing")); } }), () => bigPicture(name, src), "sp-pic", { "aria-label": "Make the picture of " + name + " bigger" });
    if (!p) return inRepo(s) ? shown(STARTER_DOCS + "pictures/" + s.id + ".webp") : el("div.sp-pic", null, "No picture yet");
    // The server's picture is asked for like every other call (the server is not this page's own address).
    const v = String(p.sha256 || "").slice(0, 8), key = s.id + "@" + v; let have = st.spUrls.get(key);
    if (have && have.url) return shown(have.url);
    if (!have) {
      have = { url: "" }; st.spUrls.set(key, have);
      call("/starter-picture/" + encodeURIComponent(s.id) + "?v=" + encodeURIComponent(v)).then((r) => r.blob()).then((b) => {
        if (st.spUrls.get(key) !== have) return; // the window was closed meanwhile
        have.url = URL.createObjectURL(new Blob([b], { type: /^image\/(png|jpeg|webp)$/.test(b.type) ? b.type : "image/jpeg" })); paintCard(s.id);
      }).catch(() => { if (st.spUrls.get(key) !== have) return; have.failed = true; paintCard(s.id); });
    }
    return el("div.sp-pic", null, have.failed ? "Picture could not be loaded" : "Loading…");
  }
  function cardOf(s) {
    const p = st.sp.pics.get(s.id), m = st.make, now = m && m.running ? m.now.get(s.id) : "", err = st.spErrs.get(s.id), name = text(s.name);
    let say, kind = "dim", why = [];
    if (now) say = now;
    else if (p && p.kept) { say = "✓ Kept"; kind = "good"; }
    else if (p && checkOf(p).state === "ok") { say = "✓ Check passed"; kind = "good"; }
    else if (p) { say = "Look at this one"; kind = "err"; why = Array.isArray(checkOf(p).why) ? checkOf(p).why.map(text) : []; if (!why.length) why = [checkOf(p).state === "wrong" ? "The check found a fault." : "The check gave no answer."]; }
    else if (inRepo(s)) { say = "✓ Ready"; kind = "good"; }
    else say = "Not made yet";
    return el("div.sp-card", { "data-sp": s.id }, pictureOf(s), el("b", null, name), el("div.dim", null, countWords(s.expect)),
      el("div.sp-say." + kind, { role: "status" }, say), why.length ? el("div.dim.sp-why", null, why.join(" ")) : null, err ? el("div.err.sp-err", { role: "alert" }, "Not made: " + err) : null,
      el("div.sp-btns", null, btn(p && p.kept ? "✓ Keep" : "Keep", () => keep(s), "sp-keep", { disabled: !p || !!now, "aria-pressed": String(!!(p && p.kept)), "aria-label": "Keep the picture of " + name }),
        btn("Make again", () => { if (p && p.kept && !root.confirm("Make “" + name + "” again? The kept picture is replaced.")) return; makePictures([s]); }, "sp-again", { disabled: making(), "aria-label": "Make again: " + name })));
  }
  function picsHead() {
    const list = spShown(), missing = list.filter((s) => !isReady(s)), m = st.make, each = st.sp.picture + st.sp.check, neurons = missing.length * each, usd = neurons * NEURON_USD;
    return el("div", { id: "m3rvPicsHead" },
      el("div.row", null, el("b", { id: "m3rvPicsCount" }, "Starter pictures: " + (list.length - missing.length) + " of " + list.length + " ready"),
        st.sp.list.some((s) => s.first !== true) ? btn(st.spAll ? "Show only the first " + st.sp.list.filter((s) => s.first === true).length : "Show all " + st.sp.list.length, () => { st.spAll = !st.spAll; paintPics(); focusOn(".sp-all"); }, "link.sp-all") : null),
      el("div.row", null, btn("Make the missing pictures (" + missing.length + ")", () => makePictures(spShown().filter((s) => !isReady(s))), "hot.sp-make", { disabled: making() || !missing.length }),
        making() ? [btn(m.stop ? "Stopping…" : "Stop", () => { m.stop = true; paintPicsHead(); }, "sp-stop", { disabled: m.stop || !!m.halt }), el("progress", { max: m.total, value: m.done, "aria-label": "Making pictures" }), el("span", { role: "status" }, m.done + " of " + m.total + " done")] : null,
        missing.length ? el("span.dim", { id: "m3rvPicsCost", style: "flex:1 1 220px" }, missing.length + " × " + each.toLocaleString("en-US") + " = about " + neurons.toLocaleString("en-US") + " neurons, " + (usd < 0.01 ? "less than US$0.01" : "about US$" + usd.toFixed(2)) + " at US$0.011 per 1,000. Cloudflare gives 10,000 a day free. A picture made again costs the same once more." + (st.sp.left !== null && st.sp.left < missing.length ? " Only " + st.sp.left + " more can be made today." : "")) : null),
      m && m.halt ? el("p.err", { id: "m3rvPicsHalt", role: "alert" }, m.halt) : null,
      m && !m.running ? el("div.dim", { id: "m3rvPicsSum", role: "status" }, m.summary) : null);
  }
  /** Swaps one part of the section for a new one, keeping the keyboard where it was. */
  function swap(old, fresh) {
    if (!old) return;
    const had = old.contains(document.activeElement) ? document.activeElement.classList[0] : "";
    old.replaceWith(fresh);
    if (had) { const x = fresh.querySelector("." + had + ":not(:disabled)") || st.box.querySelector(".sp-stop:not(:disabled),.sp-make:not(:disabled),[data-tab=starters]"); if (x) x.focus({ preventScroll: true }); }
  }
  const picsBox = () => (st.box && st.tab === "starters" && st.sp ? st.box.querySelector("#m3rvPics") : null);
  const paintPicsHead = () => { const b = picsBox(); if (b) swap(b.querySelector("#m3rvPicsHead"), picsHead()); };
  function paintCard(id) {
    const b = picsBox(); if (!b) return;
    const s = st.sp.list.find((x) => x.id === id); if (s) swap(b.querySelector('[data-sp="' + s.id + '"]'), cardOf(s));
    paintPicsHead();
  }
  function paintPics() {
    const b = st.box && st.tab === "starters" ? st.box.querySelector("#m3rvPics") : null; if (!b) return;
    const old = b.querySelector(".sp-grid"), at = old ? old.scrollTop : 0, f = b.contains(document.activeElement) ? document.activeElement.classList[0] : "";
    b.textContent = "";
    if (!st.sp) { b.append(...(st.spErr ? [el("p.err", { role: "alert" }, "Starter pictures: " + st.spErr), btn("Try again", () => { st.spErr = ""; paintPics(); loadStarterPictures(st.view); }, "sp-retry")] : [el("p.dim", null, "Loading the starter pictures…")])); return; }
    const grid = el("div.sp-grid", { "aria-label": "Starter pictures" }, spShown().map(cardOf));
    b.append(picsHead(), grid); grid.scrollTop = at;
    if (f) { const x = b.querySelector("." + f + ":not(:disabled)") || b.querySelector(".sp-stop:not(:disabled)"); if (x) x.focus({ preventScroll: true }); }
  }
  function addStarters(list) {
    for (const f of list) {
      if (!/\.glb$/i.test(f.name)) { st.files.push({ file: f, name: f.name, category: "", state: "bad", say: "Not a .glb file, so it is left out." }); continue; }
      if (st.files.some((x) => x.file.name === f.name && x.file.size === f.size)) continue;
      st.files.push({ file: f, name: guessName(f.name), category: guessCategory(f.name), state: f.size > MAX_FILE ? "bad" : "ready", say: f.size > MAX_FILE ? "Over 30 MB, so it is left out." : "" });
    }
    paintStarters();
  }
  function paintStarters() {
    if (!st.box || st.tab !== "starters") return; st.body.textContent = "";
    const pick = el("input", { type: "file", multiple: true, accept: ".glb", "aria-label": "Choose GLB files", id: "m3rvStarterFiles", disabled: st.uploading, onchange: (e) => addStarters([...e.target.files]) });
    const drop = el("div.drop", { ondragover: (e) => { e.preventDefault(); drop.classList.add("over"); }, ondragleave: () => drop.classList.remove("over"), ondrop: (e) => { e.preventDefault(); drop.classList.remove("over"); if (!st.uploading) addStarters([...e.dataTransfer.files]); } }, el("div", null, "Drop GLB files here, or choose them."), el("div.row", { style: "justify-content:center" }, pick));
    const ready = st.files.filter((x) => x.state === "ready" || x.state === "failed"), a = api(), shown = !!(a && a.S.hist);
    const onScreen = btn("Add the model on screen", async (e) => {
      e.target.disabled = true;
      try { const S = a.S, buf = await a.toGlb(S.hist.model); await addStarters([new File([buf], (S.name || "model").replace(/[^\w -]+/g, " ").trim() + ".glb", { type: "model/gltf-binary" })]); }
      catch (x) { problem(st.body, x); e.target.disabled = false; }
    }, "m3rv-onscreen", { disabled: st.uploading || !shown, title: shown ? "" : "Open or make a model in the Studio first." });
    st.body.append(el("div", { id: "m3rvPics" }), el("h4", null, "Upload 3D models"), el("p", { id: "m3rvCount" }, el("b", null, st.starters.approved + " of " + st.starters.needed + " approved"), el("span.dim", null, " · each upload then waits under Waiting for the judges and for you.")), el("div.row", null, onScreen, el("span.dim", null, "Nothing has to be saved on your computer.")), drop,
      st.files.length ? el("div.row", null, btn(st.uploading ? "Uploading…" : "Upload " + ready.length, uploadAll, "hot.m3rv-upload", { disabled: st.uploading || !ready.length }), st.uploading ? btn("Stop", () => { st.uploading = false; }) : btn("Clear the list", () => { st.files = []; paintStarters(); })) : null,
      ...st.files.map((x) => {
        const fixed = x.state === "done" || x.state === "bad" || st.uploading;
        return el("div.item", { "data-file": x.file.name }, el("div.grow.dim", null, x.file.name),
          el("input", { type: "text", maxlength: 60, "aria-label": "Name for " + x.file.name, value: x.name, disabled: fixed, oninput: (e) => { x.name = e.target.value; } }),
          el("select", { "aria-label": "Category for " + x.file.name, disabled: fixed, onchange: (e) => { x.category = e.target.value; x.say = ""; } }, el("option", { value: "" }, "Choose a category"), CATEGORIES.map((k) => el("option", { value: k, selected: x.category === k }, k))),
          el("span" + (x.state === "done" ? ".good" : x.state === "ready" ? ".dim" : ".err"), { role: "status" }, x.say));
      }));
    paintPics();
  }
  async function uploadAll() {
    if (st.uploading) return; st.uploading = true;
    for (const x of st.files.filter((f) => f.state === "ready" || f.state === "failed")) {
      if (!st.uploading) break;
      if (!x.category || !x.name.trim()) { x.state = "failed"; x.say = "Give it a name and a category first."; continue; }
      x.say = "Uploading…"; paintStarters();
      try {
        let buf = await x.file.arrayBuffer(); inspect(buf);
        if (root.SyokMesh3DShare && root.SyokMesh3DShare.clean) buf = await root.SyokMesh3DShare.clean(buf); // the server takes only files without notes and names, as for everybody
        await call("/review/starter", { method: "POST", headers: { "Content-Type": "model/gltf-binary", "x-name": encodeURIComponent(x.name.trim()), "x-about": "", "x-category": encodeURIComponent(x.category) }, body: buf });
        x.state = "done"; x.say = "✓ Uploaded";
      } catch (e) { x.state = /already in the list/.test(e.message) ? "done" : "failed"; x.say = e.message; }
      paintStarters();
    }
    st.uploading = false; paintStarters();
  }

  // ---------------------------------------------------------------- Gallery settings
  const today = () => new Date().toISOString().slice(0, 10); // the server counts theme days in UTC
  async function showSettings(mine) {
    await loadQueue(); const front = await get("");
    if (mine !== st.view) return; st.front = front; st.body.textContent = "";
    const say = el("p", { id: "m3rvSet", role: "status" }), told = (t, bad) => { say.textContent = t; say.className = bad ? "err" : "good"; say.scrollIntoView({ block: "nearest" }); };
    const send = async (path, body, done) => { try { const r = await post(path, body); told(typeof done === "function" ? done(r) : done); return r; } catch (e) { told(e.message, true); return null; } };

    // the Open switch
    const few = st.starters.approved < st.starters.needed, failed = !st.examPassed;
    const reason = st.open ? "" : [few ? "Off until " + st.starters.needed + " starter models are approved (" + st.starters.approved + " so far)." : "", failed ? "Off until the judges pass the exam (tab Judge exam)." : ""].filter(Boolean).join(" ");
    const sw = el("input", { type: "checkbox", id: "m3rvOpen", checked: st.open, disabled: !st.open && (few || failed), onchange: async (e) => { const on = e.target.checked; e.target.disabled = true; const r = await send("/review/open", { on }, (x) => x.message || (on ? "The gallery is now open to visitors." : "The gallery is now closed.")); if (r) st.open = r.open === undefined ? on : r.open === true; e.target.checked = st.open; e.target.disabled = false; } });

    // featured and Model of the month, from one search
    const results = el("div", { id: "m3rvFound" }), q = el("input", { type: "text", id: "m3rvQ", maxlength: 60, placeholder: "Search by name", "aria-label": "Search models by name" });
    const rowFor = (c) => {
      let on = c.featured === true; const f = btn("", async () => { f.disabled = true; const r = await send("/review/feature", { id: c.id, on: !on }, (x) => (on ? "Not featured any more: " : "Featured: ") + text(c.name) + (x.message ? ". " + x.message : "")); if (r) { on = !on; c.featured = on; } label(); f.disabled = false; }, "m3rv-feature");
      const label = () => { f.textContent = on ? "Featured: on" : "Featured: off"; f.setAttribute("aria-pressed", String(on)); }; label();
      return el("div.item", { "data-id": c.id }, el("div.grow", null, el("b", null, text(c.name)), el("span.dim", null, " · " + text(c.category) + (c.maker && c.maker.name ? " · " + text(c.maker.name) : ""))), f,
        btn("Model of the month", () => send("/review/month", { id: c.id }, "Model of the month: " + text(c.name)), "m3rv-month"));
    };
    const search = async () => {
      results.textContent = ""; results.append(el("p.dim", null, "Searching…"));
      try { const r = await get("/list?sort=new&q=" + encodeURIComponent(q.value.trim())); results.textContent = ""; const items = r.items || []; if (!items.length) results.append(el("p.dim", null, "No approved model has that name.")); else results.append(...items.map(rowFor)); }
      catch (e) { results.textContent = ""; problem(results, e); }
    };
    q.addEventListener("keydown", (e) => { if (e.key === "Enter") search(); });

    // yearly awards: one winner for each category, among that year's models
    const year = el("input", { type: "number", id: "m3rvYear", min: 2020, max: 2200, value: new Date().getUTCFullYear(), style: "width:80px", "aria-label": "Award year", onchange: () => awards() });
    const given = el("div", { id: "m3rvAwards" }); let turn = 0;
    const awards = async () => {
      const my = ++turn, y = Number(year.value);
      try {
        const r = await get("/review/awards?year=" + y); if (my !== turn) return; given.textContent = "";
        for (const [category, x] of Object.entries(r.categories || {})) {
          const list = x.candidates || [], give = async (id, done) => { if (await send("/review/awards", { year: y, category, id }, done)) awards(); };
          if (!list.length && !x.confirmed) continue;
          given.append(el("div", { "data-cat": category }, el("h4", null, category), ...list.map((c) => el("div.item", null, el("div.grow", null, el("b", null, text(c.name)), el("span.dim", null, " · " + (Number(c.stars) || 0) + " stars" + (c.maker && c.maker.name ? " · " + text(c.maker.name) : ""))),
            x.confirmed === c.id ? [el("span.good", null, "✓ Winner"), btn("Take back", () => give(null, "The " + y + " award for " + category + " was taken back."), "m3rv-unaward")] : btn("Give award", () => { if (root.confirm("Give the " + y + " award for " + category + " to “" + text(c.name) + "”?")) give(c.id, "Award given to " + text(c.name)); }, "m3rv-award")))));
        }
        if (!given.firstChild) given.append(el("div.dim", null, "No model from " + y + " can get an award yet."));
      } catch (e) { if (my !== turn) return; given.textContent = ""; problem(given, e); }
    };

    // the weekly theme
    const th = front.theme || {}, title = el("input", { type: "text", maxlength: 60, "aria-label": "Theme title", placeholder: "Title", value: text(th.title), id: "m3rvTheme" }), words = el("input", { type: "text", maxlength: 200, "aria-label": "Theme words", placeholder: "One sentence for visitors", value: text(th.words), id: "m3rvThemeWords", style: "flex:1 1 220px" });
    const until = el("input", { type: "date", "aria-label": "Theme's last day (UTC)", id: "m3rvUntil", min: today(), value: text(th.until) || new Date(Date.now() + 7 * 864e5).toISOString().slice(0, 10) });

    st.body.append(say,
      el("h4", null, "Open the gallery"), el("label.row", null, sw, "Visitors can see the gallery"), reason ? el("p.dim", { id: "m3rvOpenWhy" }, reason) : "",
      el("h4", null, "Weekly theme"), el("div.row", null, title, words, el("label", null, "Last day (UTC) ", until), btn("Save theme", () => { if (!title.value.trim() || !words.value.trim() || !until.value) return told("Give the theme a title, a sentence and a last day.", true); send("/review/theme", { title: title.value.trim(), words: words.value.trim(), until: until.value }, "Theme saved."); }, "m3rv-theme"), btn("Clear theme", async () => { if (await send("/review/theme", { clear: true }, "Theme cleared.")) { title.value = ""; words.value = ""; } }, "m3rv-themex")),
      el("h4", null, "Featured and Model of the month"), el("div.row", null, el("span", null, "Model of the month: " + (front.month && front.month.name ? text(front.month.name) : "none")), btn("Remove it", () => send("/review/month", { id: null }, "There is no Model of the month now."), "m3rv-monthx")),
      el("div.row", null, q, btn("Search", search, "m3rv-search")), results, el("h4", null, "Yearly awards"), el("div.row", null, el("label", null, "Year ", year)), given);
    await awards();
  }

  // ---------------------------------------------------------------- Judge exam
  /** labels.json + the GLB files beside it -> {jobs, notes}. Nothing is sent unless every label is right. */
  async function examPlan(files) {
    const list = [...files], lf = list.find((f) => f.name.toLowerCase() === "labels.json"); if (!lf) throw new Error("There is no labels.json among those files.");
    let labels; try { labels = JSON.parse(await lf.text()); } catch { throw new Error("labels.json is not valid JSON."); }
    if (!labels || typeof labels !== "object" || Array.isArray(labels) || !Object.keys(labels).length) throw new Error("labels.json must list at least one file.");
    const by = new Map(list.map((f) => [f.name, f])), jobs = [], wrong = [];
    for (const [name, x] of Object.entries(labels)) {
      if (!by.has(name)) wrong.push(name + ": the file is not there");
      else if (!x || typeof x.label !== "string" || !x.truth || !QUESTIONS.every(([k]) => x.truth[k] === "yes" || x.truth[k] === "no")) wrong.push(name + ": needs a label and truth with shape, safe, clean and good as \"yes\" or \"no\"");
      else jobs.push({ file: by.get(name), label: x.label, truth: { shape: x.truth.shape, safe: x.truth.safe, clean: x.truth.clean, good: x.truth.good } });
    }
    if (wrong.length) throw new Error("Nothing was sent. " + wrong.slice(0, 8).join(". ") + (wrong.length > 8 ? " and " + (wrong.length - 8) + " more." : "."));
    const extra = list.filter((f) => /\.glb$/i.test(f.name) && !Object.prototype.hasOwnProperty.call(labels, f.name)).map((f) => f.name);
    return { jobs, notes: extra.length ? "Left out, not in labels.json: " + extra.join(", ") : "" };
  }
  /** Examples this browser has already had answered (label -> fingerprint of the file and its truth), so a broken run goes on where it stopped. */
  const EXAM_SET = "https://raw.githubusercontent.com/syok-labs/syok-3d-studio/main/docs/community/exam/"; // made by tools/community/make_exam.py
  const EXAM_KEY = "syok.c3dExamDone";
  const examDone = { get() { try { const j = JSON.parse(localStorage.getItem(EXAM_KEY) || "{}"); return j && typeof j === "object" ? j : {}; } catch { return {}; } }, set(x) { try { localStorage.setItem(EXAM_KEY, JSON.stringify(x)); } catch { /* then only a full run again is possible */ } } };
  const simple = (rows) => { const cols = [...new Set(rows.flatMap((x) => Object.keys(x)))]; return el("table", null, el("thead", null, el("tr", null, cols.map((c) => el("th", null, c)))), el("tbody", null, rows.map((x) => el("tr", null, cols.map((c) => el("td", null, typeof x[c] === "boolean" ? (x[c] ? "yes" : "no") : text(x[c]))))))); };
  function examResult(r) {
    const out = [el("p" + (r.examPassed ? ".good" : ".err"), null, r.examPassed ? "✓ The exam is passed." : "✗ The exam is not passed. " + text(r.message))];
    if (r.examples !== undefined) out.push(el("p", null, "Examples answered: " + Number(r.examples)));
    if (Array.isArray(r.judges)) out.push(el("p", { style: "overflow-wrap:anywhere" }, (r.examPassed ? "Chosen judges: " : "Judges used until then: ") + r.judges.map((m) => text(m).split("/").pop()).join(", ")));
    if (Array.isArray(r.rows) && r.rows.length) out.push(el("h4", null, "Sets of three, best first"), simple(r.rows));
    if (Array.isArray(r.models) && r.models.length) out.push(el("h4", null, "Each model"), simple(r.models.map((m) => ({ maker: m.maker, answered: m.answered, silent: m.silent }))));
    return out;
  }
  async function showExam(mine) {
    st.body.textContent = ""; const result = el("div", { id: "m3rvExam" }), status = el("div", { id: "m3rvExamSay", role: "status" }), again = el("input", { type: "checkbox", id: "m3rvExamAll" });
    const table = async () => { result.textContent = ""; try { const r = await get("/review/exam"); if (mine === st.view) result.append(...examResult(r)); } catch (e) { if (mine === st.view) problem(result, e); } };
    const run = async (files) => {
      if ((st.exam && st.exam.running) || !files.length) return; status.textContent = ""; status.className = "";
      const x = st.exam = { running: true, stop: false };
      try {
        const plan = await examPlan(files), have = Number((await get("/review/exam")).examples) || 0;
        let done = examDone.get(); if (again.checked || have < Object.keys(done).length) done = {}; // Syok holds fewer than we remember: start over
        const todo = [];
        for (const j of plan.jobs) { j.print = (await hex(await j.file.arrayBuffer())) + JSON.stringify(j.truth); if (done[j.label] !== j.print) todo.push(j); }
        const skipped = plan.jobs.length - todo.length, bar = el("progress", { max: todo.length || 1, value: 0, "aria-label": "Exam progress" }), line = el("span"), failed = el("div"), stopper = btn("Stop", () => { x.stop = true; }, "m3rv-examstop");
        status.append(el("div.row", null, bar, line, stopper), skipped ? el("div.dim", null, skipped + " already answered, so they are skipped.") : "", plan.notes ? el("div.dim", null, plan.notes) : "", failed);
        let n = 0, good = 0;
        for (const j of todo) {
          if (x.stop || mine !== st.view) break; line.textContent = "Example " + (n + 1) + " of " + todo.length + ": " + j.file.name;
          try { const shots = await eightPictures(await j.file.arrayBuffer()); await post("/review/exam/one", { camera: CAMERA, pictures: shots.map((s) => s.b64), truth: j.truth, label: j.label }); good++; done[j.label] = j.print; examDone.set(done); }
          catch (e) { failed.append(el("div.err", null, j.file.name + ": " + e.message)); }
          bar.value = ++n;
        }
        stopper.remove(); line.textContent = (x.stop ? "Stopped. " : "Finished. ") + good + " of " + todo.length + " examples answered." + (good < todo.length ? " Choose the same files again to do only the rest." : "");
        if (mine === st.view) await table();
      } catch (e) { status.textContent = e.message; status.className = "err"; }
      finally { x.running = false; }
    };
    const ready = btn("Run the judges' exam", async (e) => {
      if (st.exam && st.exam.running) return; const b = e.target; b.disabled = true; status.className = "";
      try {
        const get1 = async (n) => { let r; try { r = await fetch(EXAM_SET + encodeURIComponent(n), { credentials: "omit" }); } catch { throw new Error("The exam files could not be reached. Check your connection."); } if (!r.ok) throw new Error("The exam file " + n + " could not be loaded (" + r.status + ")."); return new File([await r.arrayBuffer()], n); };
        status.textContent = "Loading the examples…"; const first = await get1("labels.json"), names = Object.keys(JSON.parse(await first.text())), all = [first];
        for (const n of names) { if (mine !== st.view) return; all.push(await get1(n)); status.textContent = "Loading the examples… " + (all.length - 1) + " of " + names.length; }
        await run(all);
      } catch (x) { status.textContent = x.message; status.className = "err"; } finally { b.disabled = false; }
    }, "hot.m3rv-exam");
    const chosen = (e) => { const f = [...e.target.files]; e.target.value = ""; run(f); };
    const folder = el("input", { type: "file", webkitdirectory: true, id: "m3rvFolder", "aria-label": "Choose the exam folder", onchange: chosen }), files = el("input", { type: "file", multiple: true, accept: ".glb,.json", id: "m3rvExamFiles", "aria-label": "Or choose the exam files", onchange: chosen });
    st.body.append(el("p", null, "38 right and wrong examples are pictured here and shown to every candidate judge. The three that together catch every wrong one become the gallery's judges. Estimated cost: about US$0.40 of Workers AI. It takes about 25 minutes, because the AIs now think before they answer: keep this tab open, less what is left of the free daily allowance."), el("div.row", null, ready), el("p.dim", null, "Or your own set: choose a folder (not a zip) with GLB files and labels.json: {\"file.glb\": {\"label\": \"…\", \"truth\": {\"shape\": \"yes\", \"safe\": \"yes\", \"clean\": \"no\", \"good\": \"yes\"}}}."),
      el("div.row", null, el("label", null, "Folder ", folder)), el("div.row", null, el("label", null, "Or the files ", files)), el("label.row", null, again, "Run every example again, also the answered ones"), status, el("h4", null, "Last exam"), result);
    await table();
  }

  root.SyokMesh3DReview = { open, eightPictures, close, _fit: fit };
})(typeof window !== "undefined" ? window : globalThis);
