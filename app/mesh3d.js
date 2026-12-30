/*
 * Syok AI — 🧊 3D Studio: open a 3D file (GLB/glTF, OBJ, STL, PLY), edit it with plain words, measure it in millimetres,
 * download it (GLB/STL/OBJ), share it with the Team room (teammates open, edit and save new versions), and make a model
 * from photos (exact silhouette carving on this device, or Microsoft TRELLIS on Hugging Face with the user's own token).
 *
 * How a prompt becomes an edit: the user's own AI (through Syok's normal /v1/chat routing) turns the sentence into a short
 * JSON list of operations (see mesh3d-core.js); plain code applies them. The AI never touches the mesh, so edits are exact,
 * instant, reversible (undo/redo) and identical on every device. Rendering uses three.js (MIT) loaded from jsdelivr on
 * first use; nothing is uploaded anywhere unless the user presses Share.
 */
(function () {
  "use strict";
  const C = window.SyokMesh3DCore;
  if (!C) return;
  const $ = (id) => document.getElementById(id);
  const esc = (s) => String(s ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
  const THREE_VER = "0.186.1";
  const THREE_BASE = `https://cdn.jsdelivr.net/npm/three@${THREE_VER}`;
  const HF_KEY = "syok.hfToken";
  /** Advanced settings (mesh3d-settings.js): may a free Hugging Face call run, and on which Space? Without that file everything behaves as before. */
  const hfTool = (tool) => { const A = window.SyokMesh3DSettings; return A && A.hfTool ? A.hfTool(tool) : { allowed: true, space: tool === "hunyuan" ? "tencent-hunyuan3d-2mv.hf.space" : "", custom: "" }; };
  const HF_OFF = "Free Spaces are turned off (Settings → Advanced settings). Turn them on there, or add your own Space, to use this.";
  const SHEET = "sheet-mesh";
  // The Pro engine (holes, shape library, new menus…) loads after this file; everything below works without it too.
  (function loadPro() { const files = ["mesh3d-pro-core.js", "mesh3d-gnm-core.js", "mesh3d-ext.js", "mesh3d-maps.js", "mesh3d-printready.js", "mesh3d-editmode.js", "mesh3d-rig.js", "mesh3d-reduce.js", "mesh3d-autoremesh.js", "mesh3d-splitpins.js", "mesh3d-gamepack.js", "mesh3d-lithophane.js", "mesh3d-svg3d.js", "mesh3d-printcost.js", "mesh3d-multicolor3mf.js", "mesh3d-explodedview.js", "mesh3d-restyle.js", "mesh3d-texturelab.js", "mesh3d-glbcompress.js", "mesh3d-agenttools.js", "mesh3d-normalbake.js", "mesh3d-usdz.js", "mesh3d-fbx.js", "mesh3d-uv.js", "mesh3d-repair.js", "mesh3d-xatlas.js", "mesh3d-unirig.js", "mesh3d-motion.js", "mesh3d-render.js", "mesh3d-settings.js", "mesh3d-engine.js", "mesh3d-words.js", "mesh3d-community.js", "mesh3d-pro.js", "mesh3d-gnm.js", "mesh3d-astra.js", "mesh3d-save.js", "mesh3d-gallery.js", "mesh3d-share.js", "mesh3d-review.js"]; let i = 0; const next = () => { if (i >= files.length) return; const s = document.createElement("script"); s.src = "/app/" + files[i++]; s.onload = next; s.onerror = next; document.head.appendChild(s); }; next(); })();
  const MAX_SHARE_BYTES = 12 * 1024 * 1024;
  let App = {};
  let T = null; // three.js namespace + addons, loaded on first use
  const S = { hist: null, name: "", fileName: "", selected: null, busy: false, note: "", noteKind: "", log: [], shared: null, baseVersion: 0, photos: {}, extra: {}, hfBusy: false, view: "edit", source: null, lastReply: "", ai: null };
  const MESH_EXT = /\.(glb|gltf|obj|stl|ply)$/i;
  const setNote = (text, kind) => { S.note = text || ""; S.noteKind = kind || ""; const el = $("m3Msg"); if (el) { el.textContent = S.note; el.className = "note" + (kind ? " " + kind : ""); } };

  // ---------------------------------------------------------------- three.js (lazy)
  async function three() {
    if (T) return T;
    const [three, { OrbitControls }, { GLTFLoader }, { PLYLoader }, { GLTFExporter }] = await Promise.all([
      import("three"), import("three/addons/controls/OrbitControls.js"), import("three/addons/loaders/GLTFLoader.js"), import("three/addons/loaders/PLYLoader.js"), import("three/addons/exporters/GLTFExporter.js"),
    ]);
    T = { ...three, OrbitControls, GLTFLoader, PLYLoader, GLTFExporter };
    return T;
  }

  // ---------------------------------------------------------------- loading files → core model (mm)
  async function readFile(file) {
    const name = file.name || "model";
    const ext = (name.match(MESH_EXT) || [""])[0].toLowerCase();
    if (!ext) throw new Error("Please choose a 3D file: .glb, .gltf, .obj, .stl or .ply.");
    if (file.size > 80 * 1024 * 1024) throw new Error("That file is over 80 MB — too big for the browser. Try a lighter export.");
    const buf = await file.arrayBuffer();
    let model;
    if (ext === ".obj") model = C.parseOBJ(new TextDecoder().decode(buf));
    else if (ext === ".stl") { model = C.parseSTL(buf); model.parts = model.parts.map((p) => C.weld(p)); }
    else {
      const t = await three();
      if (ext === ".ply") { const g = new t.PLYLoader().parse(buf); model = fromGeometries([{ geom: g, name: "model", color: null }]); }
      else {
        const gltf = await new Promise((res, rej) => new t.GLTFLoader().parse(buf, "", res, rej));
        const list = []; gltf.scene.updateMatrixWorld(true);
        gltf.scene.traverse((o) => { if (o.isMesh && o.geometry) { const g = o.geometry.clone().applyMatrix4(o.matrixWorld); const mat = Array.isArray(o.material) ? o.material[0] : o.material; list.push({ geom: g, name: trueName(o) || o.name || (mat && mat.name) || "", color: mat && mat.color ? [mat.color.r, mat.color.g, mat.color.b] : null, metal: mat && typeof mat.metalness === "number" ? mat.metalness : 0.1, rough: mat && typeof mat.roughness === "number" ? mat.roughness : 0.6, opacity: mat && mat.transparent ? mat.opacity : 1, mat }); } });
        const Maps = window.SyokMesh3DMaps, reader = Maps && Maps.fromGltf ? Maps.fromGltf(gltf) : null; // the pictures: colour, bump, roughness + metal, glow, shade (mesh3d-maps.js)
        if (reader) { for (const it of list) it.pics = await reader.read(it.mat, it.geom, it.name); reader.done(); }
        model = fromGeometries(list); if (reader && reader.notes.length) model.notes = reader.notes;
        // AI models can arrive with millions of triangles: a File marked with .syokSimplify is lightened on load (the picture-less ones only)
        if (file.syokSimplify) for (const p of model.parts) if (p.idx && !p.uv && p.idx.length / 3 > file.syokSimplify) { const g = C.simplify({ pos: p.pos, idx: p.idx }, file.syokSimplify); p.pos = g.pos; p.idx = g.idx; }
        for (const p of model.parts) for (let i = 0; i < p.pos.length; i++) p.pos[i] *= 1000; // glTF is in metres → mm
        if (window.SyokMesh3DMotion) window.SyokMesh3DMotion.readBack(buf, model); // our own files: skeleton, pose and movements come back
      }
    }
    if (!model.parts.length || !model.parts.some((p) => p.pos.length)) throw new Error("No 3D shape was found in that file.");
    const total = model.parts.reduce((n, p) => n + p.pos.length / 3, 0);
    if (total > 2_000_000) throw new Error("That model has over 2 million points — too heavy to edit here. Export a lighter version (e.g. decimated) and try again.");
    model.parts.forEach((p, i) => { if (!p.name) p.name = "part " + (i + 1); });
    // same names twice → number them, so "the lid" is never ambiguous
    const seen = new Map(); for (const p of model.parts) { const k = p.name.toLowerCase(); const n = (seen.get(k) || 0) + 1; seen.set(k, n); if (n > 1) p.name = p.name + " " + n; }
    return model;
  }
  /** The part's real name. three.js turns spaces in names into underscores when it loads a GLB, so our own GLB files carry the exact name beside it (see toGlb). */
  function trueName(o) { const n = o && o.userData && o.userData.syokName; return typeof n === "string" ? n.trim().slice(0, 200) : ""; } // not cut to 40: a saved edit must find the part by the whole name it was saved under
  function fromGeometries(list) {
    const parts = [];
    for (const it of list) {
      const g = it.geom; const pa = g.getAttribute("position"); if (!pa) continue;
      const pos = new Float32Array(pa.array.length); pos.set(pa.array);
      const idx = g.index ? new Uint32Array(g.index.array) : null;
      let color = it.color;
      if (!color) { const ca = g.getAttribute("color"); if (ca && ca.count) { let r = 0, gg = 0, b = 0; const n = Math.min(ca.count, 2000); for (let i = 0; i < n; i++) { r += ca.getX(i); gg += ca.getY(i); b += ca.getZ(i); } color = [r / n, gg / n, b / n]; } }
      const p = C.newPart(it.name, pos, idx, color || undefined); if (it.metal !== undefined) { p.metal = it.metal; p.rough = it.rough; p.opacity = it.opacity; }
      if (it.pics) Object.assign(p, it.pics);
      parts.push(p);
    }
    return { parts };
  }

  // ---------------------------------------------------------------- the viewer
  const V = { renderer: null, scene: null, camera: null, controls: null, group: null, meshes: [], raf: 0, host: null, grid: null, dirty: true, framed: false };
  async function ensureViewer() {
    const t = await three();
    const host = $("m3View"); if (!host) return;
    if (V.renderer && V.host === host) return;
    const renderer = new t.WebGLRenderer({ antialias: true, alpha: true, preserveDrawingBuffer: true });
    renderer.setPixelRatio(Math.min(window.devicePixelRatio || 1, 2));
    host.querySelectorAll("canvas").forEach((c) => c.remove()); host.insertBefore(renderer.domElement, host.firstChild);
    const scene = new t.Scene();
    const camera = new t.PerspectiveCamera(45, 1, 0.1, 100000);
    camera.position.set(180, 140, 220);
    const controls = new t.OrbitControls(camera, renderer.domElement); controls.enableDamping = true; controls.dampingFactor = 0.12;
    scene.add(new t.HemisphereLight(0xffffff, 0x334455, 1.1));
    // The lamps turn with the camera, so the back of a model is lit as well as its front (it used to lie in shadow and look badly painted).
    const key = new t.DirectionalLight(0xffffff, 1.6), fill = new t.DirectionalLight(0xffffff, 0.5); scene.add(key); scene.add(fill);
    scene.onBeforeRender = (r, sc, cam) => { const q = cam.quaternion; key.position.set(200, 300, 150).applyQuaternion(q); fill.position.set(-200, 100, -150).applyQuaternion(q); const b = key.userData.back = (key.userData.back || new t.Vector3()).set(0, 0, 1).applyQuaternion(q); if (scene.environmentRotation) scene.environmentRotation.y = Math.atan2(b.x, b.z); key.updateMatrixWorld(); fill.updateMatrixWorld(); };
    const group = new t.Group(); scene.add(group);
    Object.assign(V, { renderer, scene, camera, controls, group, host, meshes: [], framed: false });
    const ro = new ResizeObserver(() => sizeViewer()); ro.observe(host); V.ro = ro; sizeViewer();
    renderer.domElement.addEventListener("pointerdown", (e) => { V.down = [e.clientX, e.clientY]; });
    renderer.domElement.addEventListener("pointerup", (e) => { if (!V.down || Math.hypot(e.clientX - V.down[0], e.clientY - V.down[1]) > 6) return; pickAt(e); });
    // Nothing is drawn while 3D Studio is closed or hidden (it used to redraw about 50 times a second for ever, draining the battery).
    const shown = () => { const h = V.host; return !!(h && h.isConnected && h.clientWidth > 0 && getComputedStyle(h).visibility !== "hidden"); };
    const loop = () => { V.raf = requestAnimationFrame(loop); if (!V.renderer || document.hidden || !shown()) return; controls.update(); if (window.SyokMesh3DPro && window.SyokMesh3DPro.frame) window.SyokMesh3DPro.frame(api()); renderer.render(scene, camera); if (V.spent && V.spent.length) { V.spent.forEach((m) => m.dispose()); V.spent = null; } };
    if (!V.raf) loop();
  }
  function sizeViewer() { if (!V.renderer || !V.host) return; const w = V.host.clientWidth || 300, h = V.host.clientHeight || 300; V.renderer.setSize(w, h, false); V.camera.aspect = w / h; V.camera.updateProjectionMatrix(); }
  function rebuildScene(model, frame) {
    if (!V.group) return;
    if (showingBefore()) model = S.ai.before; // Before is shown: the scene is drawn from the earlier model, whoever asks for a redraw
    const t = T;
    // The old materials go only after the new ones have been drawn once: three.js throws a graphics program away with its last material, and
    // building it again for every edit cost a stutter each time (many seconds on a slow graphics card).
    const old = []; for (const m of V.meshes) { V.group.remove(m); m.geometry.dispose(); old.push(m.material); if (m.userData.real && m.userData.real !== m.material) old.push(m.userData.real); }
    if (V.spent && V.spent.length) old.forEach((m) => m.dispose()); else V.spent = old; // (not drawn since the last edit: these never had a program)
    V.meshes = [];
    if (V.grid) { V.scene.remove(V.grid); V.grid = null; }
    const box = C.modelBox(model);
    for (const p of model.parts) {
      const g = new t.BufferGeometry();
      g.setAttribute("position", new t.BufferAttribute(p.pos, 3));
      if (p.idx) g.setIndex(new t.BufferAttribute(p.idx, 1));
      const Maps = window.SyokMesh3DMaps; if (p.maps && p.maps.normal && Maps) g.setAttribute("normal", new t.BufferAttribute(Maps.seamNormals(p.pos, p.idx), 3)); else g.computeVertexNormals();
      const sel = !showingBefore() && S.selected === p.name;
      const mat = new t.MeshStandardMaterial({ color: new t.Color(p.color[0], p.color[1], p.color[2]), metalness: p.metal, roughness: p.rough, transparent: p.opacity < 1, opacity: p.opacity, side: t.DoubleSide, emissive: new t.Color(sel ? 0x2a4bff : 0x000000), emissiveIntensity: sel ? 0.35 : 0 });
      if (p.uv && p.uv.length === p.pos.length / 3 * 2) g.setAttribute("uv", new t.BufferAttribute(p.uv, 2));
      const mesh = new t.Mesh(g, mat); mesh.userData.part = p.name; V.group.add(mesh); V.meshes.push(mesh);
      if (window.SyokMesh3DPro && window.SyokMesh3DPro.decorate) window.SyokMesh3DPro.decorate(t, mat, mesh, p, api());
    }
    if (box) {
      const span = Math.max(box.size[0], box.size[2], 10) * 2.2;
      const step = span > 1000 ? 100 : span > 200 ? 10 : 1;
      const grid = new t.GridHelper(Math.ceil(span / step) * step, Math.ceil(span / step), 0x8899aa, 0xccd3dd);
      grid.position.y = box.min[1]; grid.material.opacity = 0.35; grid.material.transparent = true; V.scene.add(grid); V.grid = grid;
      if (frame || !V.framed) frameModel(box);
    }
    if (window.SyokMesh3DPro && window.SyokMesh3DPro.afterScene) window.SyokMesh3DPro.afterScene(api());
  }
  function frameModel(box) {
    const t = T; const c = new t.Vector3(...box.center); const r = Math.max(...box.size, 1);
    V.controls.target.copy(c); V.camera.position.set(c.x + r * 1.3, c.y + r * 0.9, c.z + r * 1.6); V.camera.near = r / 200; V.camera.far = r * 100; V.camera.updateProjectionMatrix(); V.controls.update(); V.framed = true;
  }
  function pickAt(e) {
    if (!V.renderer || !S.hist) return;
    if (showingBefore()) return; // Before is read-only: a tap on the view picks nothing and never changes the real model's selection
    if (window.SyokMesh3DPro && window.SyokMesh3DPro.pick && window.SyokMesh3DPro.pick(e, api())) return;
    const t = T; const rect = V.renderer.domElement.getBoundingClientRect();
    const m = new t.Vector2(((e.clientX - rect.left) / rect.width) * 2 - 1, -((e.clientY - rect.top) / rect.height) * 2 + 1);
    const rc = new t.Raycaster(); rc.setFromCamera(m, V.camera);
    const hit = rc.intersectObjects(V.meshes, false)[0];
    S.selected = hit && S.selected !== hit.object.userData.part ? hit.object.userData.part : null;
    rebuildScene(S.hist.model, false); renderSide(); paintHud();
  }
  // the line on the 3D view ("size · selected: X"): one place builds it, and everything that changes the selection without a full render() repaints it
  function hudText() { if (showingBefore()) return "Showing before the AI change · " + C.sizeLine(S.ai.before); return C.sizeLine(S.hist.model) + (S.selected ? ` · selected: ${S.selected}` : " · tap a part to select it") + (window.SyokMesh3DPro && window.SyokMesh3DPro.viewNote ? window.SyokMesh3DPro.viewNote() : ""); }
  function paintHud() { const hud = S.hist && $("m3View") && $("m3View").querySelector(".m3-hud"); if (hud) hud.textContent = hudText(); }

  // ---------------------------------------------------------------- the sheet UI
  // Signed in, the app shell (html.sx-on, app/shell.css) sets the body to 14px/21px and p, li, label, button, input, .note, .btn,
  // h3 and h4 to 14px. Inside 3D Studio the owner's rule is: normal text at most 13.5px. Each 3D Studio style sheet adds its own sizes
  // back with C.sxText(); this base covers the text that has no size of its own: it takes the compact look's sizes again (body
  // 13.5px/1.45, buttons 12.5px, boxes 13px, notes 12.5px, headings 13.5px), the look 3D Studio was drawn for. Scoped to the 3D Studio
  // sheet and its AR window; app/shell.css itself is not changed.
  const SX_BASE = [
    "html.sx-on:not(#m3sx) #m3Root,html.sx-on:not(#m3sx) .m3p-modal{font-size:13.5px;line-height:1.45}",
    "html.sx-on body :where(#m3Root,.m3p-modal) :is(p,li,label,td,th,button,summary){font-size:inherit;line-height:inherit}",
    "html.sx-on body :where(#m3Root,.m3p-modal) :is(input,select,textarea){font-size:13px}",
    "html.sx-on body :where(#m3Root,.m3p-modal) :is(.btn,.chip-btn){font-size:12.5px}",
    "html.sx-on body :where(#m3Root,.m3p-modal) .note{font-size:12.5px;line-height:inherit}",
    "html.sx-on body :where(#m3Root,.m3p-modal) :is(.item,.seg){font-size:13px;line-height:inherit}",
    "html.sx-on body :where(#m3Root,.m3p-modal) :is(h3,h4){font-size:13.5px!important;line-height:1.45!important}"].join("\n");
  function css() {
    if ($("m3Css")) return;
    const st = document.createElement("style"); st.id = "m3Css";
    st.textContent = `
#m3Root{display:flex;flex-direction:column;gap:8px;min-height:0}
.m3-wrap{display:flex;gap:10px;min-height:0;flex:1}
.m3-view{flex:1;min-width:0;min-height:320px;height:min(62vh,560px);border-radius:14px;background:radial-gradient(ellipse at 50% 30%,color-mix(in srgb,var(--panel) 70%,#8fb3ff 30%),var(--panel));position:relative;overflow:hidden;border:1px solid color-mix(in srgb,var(--icon) 18%,transparent)}
.m3-view canvas{display:block;width:100%!important;height:100%!important;touch-action:none}
.m3-hud{position:absolute;left:8px;top:8px;font-size:12px;background:color-mix(in srgb,var(--panel) 85%,transparent);padding:4px 8px;border-radius:8px;pointer-events:none;max-width:70%}
.m3-empty{position:absolute;inset:0;display:flex;align-items:center;justify-content:center;text-align:center;padding:20px;font-size:13px;opacity:.85}
.m3-side{width:300px;flex:none;display:flex;flex-direction:column;gap:8px;min-height:0;overflow:auto}
.m3-parts{max-height:150px;overflow:auto;font-size:12.5px}
.m3-part{display:flex;gap:6px;align-items:center;padding:4px 6px;border-radius:7px;cursor:pointer}
.m3-part:hover{background:color-mix(in srgb,var(--icon) 10%,transparent)}
.m3-part.on{background:var(--grad);color:#fff}
.m3-sw{width:12px;height:12px;border-radius:3px;border:1px solid rgba(0,0,0,.25);flex:none}
.m3-prompt{display:flex;gap:6px;align-items:flex-end}
.m3-prompt textarea{flex:1;min-height:40px;max-height:110px;resize:vertical}
.m3-log{font-size:12px;max-height:150px;overflow:auto;display:flex;flex-direction:column;gap:3px}
.m3-log .u{opacity:.8}.m3-log .a{padding:3px 6px;border-radius:6px;background:color-mix(in srgb,var(--icon) 8%,transparent)}
.m3-row{display:flex;gap:6px;flex-wrap:wrap;align-items:center}
.m3-row .btn{margin-top:0}
.m3-chip{font-size:11.5px;padding:2px 7px;border-radius:999px;background:color-mix(in srgb,var(--icon) 12%,transparent)}
.m3-ai{display:flex;flex-direction:column;gap:6px;padding:8px;border-radius:12px;border:1px solid color-mix(in srgb,#8b5cf6 55%,transparent);background:color-mix(in srgb,#8b5cf6 10%,transparent);font-size:12px;line-height:1.4}
.m3-ai-h{font-size:12px;font-weight:600}
.m3-ai-seg{display:inline-flex;align-self:flex-start;border:1px solid color-mix(in srgb,var(--icon) 30%,transparent);border-radius:999px;overflow:hidden}
.m3-ai-seg button,.m3-ai-b{font:inherit;font-size:12px;line-height:1.2;padding:4px 10px;margin:0;border:0;background:transparent;color:inherit;cursor:pointer}
.m3-ai-b{border:1px solid color-mix(in srgb,var(--icon) 30%,transparent);border-radius:8px}
.m3-ai-seg button[aria-pressed="true"]{background:#7c3aed;color:#fff}
.m3-ai-seg button:focus-visible,.m3-ai-b:focus-visible,.m3-ai-item:focus-visible{outline:2px solid #a78bfa;outline-offset:1px}
.m3-ai-chk{font-size:12px}
.m3-ai-item{display:block;width:100%;text-align:left;font:inherit;font-size:12px;line-height:1.35;margin:2px 0 0;padding:3px 6px;border:1px solid transparent;border-radius:6px;background:color-mix(in srgb,var(--icon) 8%,transparent);color:inherit;cursor:pointer}
.m3-ai-item:hover{border-color:#a78bfa}
.m3-ai-more{font:inherit;font-size:12px;background:none;border:0;padding:2px 0;color:#a78bfa;text-decoration:underline;cursor:pointer}
.m3-before .m3-side>*:not(.m3-ai){opacity:.55}
.m3-photos{display:grid;grid-template-columns:repeat(3,1fr);gap:6px}
.m3-slot{aspect-ratio:1;border:1px dashed color-mix(in srgb,var(--icon) 40%,transparent);border-radius:10px;display:flex;flex-direction:column;align-items:center;justify-content:center;font-size:12px;cursor:pointer;position:relative;overflow:hidden;background:repeating-conic-gradient(color-mix(in srgb,var(--icon) 8%,transparent) 0 25%,transparent 0 50%) 0 0/16px 16px}
.m3-slot img{position:absolute;inset:0;width:100%;height:100%;object-fit:contain}
.m3-slot b{position:absolute;left:4px;top:3px;font-size:11px;background:color-mix(in srgb,var(--panel) 85%,transparent);padding:1px 5px;border-radius:5px}
.m3-slot .x{position:absolute;right:3px;top:2px;font-size:12px;background:color-mix(in srgb,var(--panel) 85%,transparent);border-radius:5px;padding:0 4px}
.m3-ver{font-size:12px;display:flex;justify-content:space-between;gap:6px;padding:3px 0;border-bottom:1px solid color-mix(in srgb,var(--icon) 12%,transparent)}
@media (max-width:900px){.m3-wrap{flex-direction:column}.m3-side{width:auto}.m3-view{height:46vh;min-height:260px}.m3-parts{max-height:110px}}
`;
    st.textContent += (C.sxText ? "\n" + C.sxText(st.textContent) : "") + "\n" + SX_BASE;
    document.head.appendChild(st);
  }
  function render() {
    const r = $("m3Root"); if (!r) return;
    css();
    if (!r.dataset.built) {
      r.dataset.built = "1";
      r.innerHTML = (window.SyokMesh3DPro && window.SyokMesh3DPro.layout && window.SyokMesh3DPro.layout()) || `
<div class="m3-row">
  <button class="btn small" type="button" id="m3Open">📂 Open 3D file</button>
  <button class="btn secondary small" type="button" id="m3PhotosBtn">📷 Photos → 3D</button>
  <button class="btn secondary small" type="button" id="m3SharedBtn">👥 Team models</button>
  <button class="btn secondary small" type="button" id="m3GalleryBtn" hidden>Gallery</button>
  <span class="m3-chip" id="m3Name" hidden></span>
  <input type="file" id="m3File" accept=".glb,.gltf,.obj,.stl,.ply,image/*" hidden>
</div>
<p class="note" id="m3Msg"></p>
<div class="m3-wrap">
  <div class="m3-view" id="m3View"></div>
  <div class="m3-side" id="m3Side"></div>
</div>`;
      $("m3Open").addEventListener("click", () => $("m3File").click());
      $("m3File").addEventListener("change", (e) => { const f = e.target.files && e.target.files[0]; e.target.value = ""; if (f) openAny(f).catch((err) => setNote(err.message, "err")); });
      $("m3PhotosBtn").addEventListener("click", () => { S.view = S.view === "photos" ? "edit" : "photos"; renderSide(); });
      $("m3SharedBtn").addEventListener("click", () => { S.view = S.view === "shared" ? "edit" : "shared"; renderSide(); if (S.view === "shared") loadShared(); });
      // While "Before" is shown the model is read-only: any click outside the AI change bar and the 3D view (which has its own view buttons and picks nothing) goes back to After and is not used.
      r.addEventListener("click", (e) => { if (!showingBefore() || !e.target.closest) return; if (e.target.closest("#m3AiBar, #m3View")) return; e.stopPropagation(); e.preventDefault(); refuseInBefore(); }, true);
      const view = $("m3View");
      view.addEventListener("dragover", (e) => { e.preventDefault(); });
      view.addEventListener("drop", (e) => { e.preventDefault(); const f = [...(e.dataTransfer?.files || [])][0]; if (f) openAny(f).catch((err) => setNote(err.message, "err")); });
      if (window.SyokMesh3DPro && window.SyokMesh3DPro.afterBuild) window.SyokMesh3DPro.afterBuild(api());
    }
    const nm = $("m3Name"); nm.hidden = !S.name; nm.textContent = S.name + (S.shared ? ` · v${S.shared.version}` : "");
    const view = $("m3View");
    let empty = view.querySelector(".m3-empty");
    if (!S.hist) { if (!empty) { empty = document.createElement("div"); empty.className = "m3-empty"; empty.innerHTML = "Drop a 3D file here (GLB, OBJ, STL, PLY), press <b>&nbsp;Open 3D file&nbsp;</b>, or make one from photos."; view.appendChild(empty); } }
    else if (empty) empty.remove();
    let hud = view.querySelector(".m3-hud");
    if (S.hist) { if (!hud) { hud = document.createElement("div"); hud.className = "m3-hud"; view.appendChild(hud); } hud.textContent = hudText(); }
    else if (hud) hud.remove();
    renderSide();
    if (S.hist) ensureViewer().then(() => rebuildScene(S.hist.model, false)).catch((e) => setNote("The 3D viewer could not start: " + e.message, "err"));
  }
  function renderSide() {
    const side = $("m3Side"); if (!side) return;
    { const root = $("m3Root"); if (root) root.classList.toggle("m3-before", showingBefore()); }
    if (window.SyokMesh3DPro && window.SyokMesh3DPro.renderSide && window.SyokMesh3DPro.renderSide(side, api())) return;
    if (S.view === "photos") return renderPhotos(side);
    if (S.view === "shared") return renderShared(side);
    const m = S.hist ? S.hist.model : null;
    let h = "";
    if (m) {
      h += `<div class="box"><h3>Parts <span class="m3-chip">${m.parts.length}</span></h3><div class="m3-parts">` + m.parts.map((p) => { const b = C.partBox(p); return `<div class="m3-part${S.selected === p.name ? " on" : ""}" data-part="${esc(p.name)}"><span class="m3-sw" style="background:${C.rgbToHex(p.color)}"></span><span style="flex:1;overflow:hidden;text-overflow:ellipsis;white-space:nowrap">${esc(p.name)}</span><span style="opacity:.75">${b ? b.size.map((v) => C.round(v, 0)).join("×") : ""}</span></div>`; }).join("") + `</div></div>`;
    }
    h += `<div class="box"><h3>Edit with words</h3>
<div class="m3-prompt"><textarea id="m3Prompt" placeholder="${m ? "e.g. make it 150 mm tall · lengthen the handle by 20 mm · colour the top red" : "Open a file first"}" ${m ? "" : "disabled"}></textarea><button class="btn small" type="button" id="m3Go" ${m ? "" : "disabled"}>Apply</button></div>
<div class="m3-log" id="m3Log">${S.log.map((l) => `<div class="${l.role === "u" ? "u" : "a"}">${l.role === "u" ? "🗣 " : ""}${esc(l.text)}</div>`).join("")}</div>
<div class="m3-row" style="margin-top:6px"><button class="btn secondary small" type="button" id="m3Undo" ${S.hist && S.hist.ops.length ? "" : "disabled"}>↶ Undo</button><button class="btn secondary small" type="button" id="m3Redo" ${S.hist && S.hist.undone.length ? "" : "disabled"}>↷ Redo</button><button class="btn secondary small" type="button" id="m3Reset" ${S.hist && S.hist.ops.length ? "" : "disabled"}>Reset</button><span class="m3-chip" title="Edits so far">${S.hist ? S.hist.ops.length : 0} edits</span></div>
<p class="note" style="margin-top:6px">Sizes are exact millimetres. If the file came in the wrong size, say e.g. “the total height is 120 mm”.</p><div id="m3Shared"></div></div>`;
    h += aiBarHtml();
    h += `<div class="box"><h3>Save & share</h3><div class="m3-row">
<button class="btn small" type="button" id="m3Glb" ${m ? "" : "disabled"}>⬇ GLB</button><button class="btn small" type="button" id="m3Stl" ${m ? "" : "disabled"}>⬇ STL (3D print)</button><button class="btn secondary small" type="button" id="m3Obj" ${m ? "" : "disabled"}>⬇ OBJ</button></div>
<div class="m3-row" style="margin-top:6px"><button class="btn secondary small" type="button" id="m3Share" ${m ? "" : "disabled"}>${S.shared ? "💾 Save new version to team" : "👥 Share with team"}</button>${S.shared ? `<span class="m3-chip">shared · v${S.shared.version}</span>` : ""}</div>
<p class="note" style="margin-top:6px">${S.shared ? "Teammates in your Team room can open this model, edit it and save versions. Each version keeps the full edit list." : "Sharing puts the file in your Team room (the owner’s own Cloudflare). Everyone in the room can open and edit it."}</p></div>`;
    side.innerHTML = h;
    side.querySelectorAll("[data-part]").forEach((el) => el.addEventListener("click", () => { S.selected = S.selected === el.dataset.part ? null : el.dataset.part; rebuildScene(S.hist.model, false); render(); }));
    $("m3Go")?.addEventListener("click", () => runPrompt().catch((e) => setNote(e.message, "err")));
    $("m3Prompt")?.addEventListener("keydown", (e) => { if (e.key === "Enter" && !e.shiftKey) { e.preventDefault(); runPrompt().catch((err) => setNote(err.message, "err")); } });
    bindAi(side); if (window.SyokMesh3DCommunity && window.SyokMesh3DCommunity.paint) window.SyokMesh3DCommunity.paint();
    $("m3Undo")?.addEventListener("click", () => { if (refuseInBefore()) return; afterEdit(undoStep()); });
    $("m3Redo")?.addEventListener("click", () => { if (refuseInBefore()) return; afterEdit(redoStep()); });
    $("m3Reset")?.addEventListener("click", () => { if (refuseInBefore()) return; S.hist.reset(); S.log.push({ role: "a", text: "Back to the original file." }); afterEdit(""); });
    $("m3Glb")?.addEventListener("click", () => download("glb").catch((e) => setNote(e.message, "err")));
    $("m3Stl")?.addEventListener("click", () => download("stl").catch((e) => setNote(e.message, "err")));
    $("m3Obj")?.addEventListener("click", () => download("obj").catch((e) => setNote(e.message, "err")));
    $("m3Share")?.addEventListener("click", () => share().catch((e) => setNote(e.message, "err")));
    const log = $("m3Log"); if (log) log.scrollTop = log.scrollHeight;
  }
  // ---------------------------------------------------------------- the "AI change" bar: Keep / Undo, Before | After, and what the change did to the print check
  // S.ai = { hist, before, after, size, parts: [n before, n after], dims: [text before, text after], showing: "after" | "before", check }
  // It is only valid while the model in the history is still the one that AI request made; any other edit, Undo/Redo, reset, new file or project drops it.
  const aiMarks = new WeakMap(); // model made by an AI request → how many edits that request had (so Undo can say "the AI change")
  const boxText = (m) => { const b = C.modelBox(m); return b ? b.size.map((v) => C.round(v)).join(" × ") : "empty"; };
  function aiLive() { const a = S.ai; if (a && S.hist === a.hist && S.hist.model === a.after && !S.hist.undone.length) return a; S.ai = null; return null; }
  function showingBefore() { const a = aiLive(); return !!a && a.showing === "before"; }
  /** Before is on screen: nothing may change the real model. Goes back to After and says so; true = the caller must stop. */
  function refuseInBefore() {
    if (!showingBefore()) return false;
    const ta = $("m3Prompt"), typed = ta ? ta.value : ""; // (the side panel is drawn again: what was typed is kept)
    setAiView("after"); { const t2 = $("m3Prompt"); if (t2 && typed) t2.value = typed; } setNote("That was not done — the view was showing the model from before the AI change. It is back on After now; press it again.", "err"); return true;
  }
  function undoStep() { const lg = S.hist.lastGroup(), ai = !!lg && aiMarks.get(S.hist.model) === lg.size; S.hist.undo(); return ai ? `Undid the AI change (${lg.size} edit${lg.size === 1 ? "" : "s"}).` : "Undone."; }
  function redoStep() { S.hist.redo(); const lg = S.hist.lastGroup(); return lg && aiMarks.get(S.hist.model) === lg.size ? `Redid the AI change (${lg.size} edit${lg.size === 1 ? "" : "s"}).` : "Redone."; }
  function aiBarHtml() {
    const ai = aiLive(); if (!ai) return "";
    const n = ai.size, sizeTxt = ai.dims[0] === ai.dims[1] ? `Size ${ai.dims[1]} mm (same)` : `Size ${ai.dims[0]} → ${ai.dims[1]} mm`;
    const partsTxt = ai.parts[0] !== ai.parts[1] ? ` · ${ai.parts[0]} → ${ai.parts[1]} part${ai.parts[1] === 1 ? "" : "s"}` : "";
    const b = ai.showing === "before";
    return `<div class="m3-ai" id="m3AiBar" role="group" aria-label="AI change"><div class="m3-ai-h" id="m3AiHead">AI made ${n} change${n === 1 ? "" : "s"}. ${sizeTxt}${partsTxt}</div>
<div class="m3-ai-seg" role="group" aria-label="Show the model before or after the AI change"><button type="button" id="m3AiBefore" aria-pressed="${b}" title="Look at the model as it was before the AI change (view only — nothing is edited)">Before</button><button type="button" id="m3AiAfter" aria-pressed="${!b}" title="Look at the model as it is now">After</button></div>
<div class="m3-row"><button type="button" class="m3-ai-b" id="m3AiUndo" title="Take back everything the AI just did, in one step">Undo AI change</button><button type="button" class="m3-ai-b" id="m3AiKeep" title="Keep the AI change and close this bar">Keep</button></div>
${aiCheckHtml(ai)}</div>`;
  }
  function aiCheckHtml(ai) {
    const c = ai.check; if (!c) return "";
    const E = (x) => esc(x); let h = '<div class="m3-ai-chk" id="m3AiChk" aria-live="polite">';
    if (c.state === "pending") return h + "Checking…</div>";
    if (c.state === "err") return h + "Could not check this change.</div>";
    const part = c.partial ? " (not everything could be checked)" : "";
    if (!c.added.length) h += "✓ No new problems" + E(part);
    else {
      h += `⚠ ${c.added.length} new problem${c.added.length === 1 ? "" : "s"}:` + E(part);
      c.added.slice(0, 3).forEach((it, i) => { const names = (it.parts && it.parts.length ? it.parts : it.part ? [it.part] : []); h += `<button type="button" class="m3-ai-item" data-ai-item="${i}" ${names.length ? `title="Select ${E(names[0])}"` : ""}>${E(it.text)}</button>`; });
      if (c.added.length > 3) h += `<button type="button" class="m3-ai-more" id="m3AiMore" title="Open the Print check tab">+ ${c.added.length - 3} more</button>`;
    }
    if (c.fixed && c.fixed.length) { const t = c.fixed[0].text; if (t.length <= 90) h += `<div>Also fixed: ${E(t)}${c.fixed.length > 1 ? ` (+${c.fixed.length - 1} more)` : ""}</div>`; }
    return h + "</div>";
  }
  function setAiView(which) {
    const ai = aiLive(); if (!ai) return; ai.showing = which;
    if (S.hist) rebuildScene(S.hist.model, false); paintHud(); renderSide();
  }
  function bindAi(side) {
    const ai = aiLive(); if (!ai || !side) return;
    const on = (id, f) => $(id)?.addEventListener("click", f);
    on("m3AiBefore", () => { setAiView("before"); $("m3AiBefore")?.focus(); });
    on("m3AiAfter", () => { setAiView("after"); $("m3AiAfter")?.focus(); });
    on("m3AiKeep", () => { const wasBefore = showingBefore(); S.ai = null; if (wasBefore) rebuildScene(S.hist.model, false); paintHud(); renderSide(); /* Keep while Before is shown: the picture and the line on the view go back to the real model */ const t = $("m3Prompt"); if (t) t.focus(); });
    on("m3AiUndo", () => {
      if (S.busy) return; ai.showing = "after"; const note = undoStep(); afterEdit(note); setNote(note, "ok");
    });
    side.querySelectorAll("[data-ai-item]").forEach((el) => el.addEventListener("click", () => {
      const it = ai.check && ai.check.added[+el.dataset.aiItem], name = it && ((it.parts && it.parts[0]) || it.part);
      if (!name || !S.hist.model.parts.some((p) => p.name === name)) return;
      ai.showing = "after"; S.selected = name; rebuildScene(S.hist.model, false); render();
    }));
    on("m3AiMore", () => { ai.showing = "after"; const P = window.SyokMesh3DPro; if (P && P._go) { rebuildScene(S.hist.model, false); paintHud(); P._go("check"); } });
  }
  /** Runs the print check on what the AI change did, after the screen has been drawn (never blocks the click). */
  async function aiCheck(ai) {
    const P = window.SyokMesh3DPro; if (!P || !P.editCheck) return;
    ai.check = { state: "pending" }; renderSide();
    await new Promise((res) => { let gone = false; const go = () => { if (!gone) { gone = true; res(); } }; requestAnimationFrame(() => setTimeout(go, 20)); setTimeout(() => { if (document.hidden) go(); }, 200); setTimeout(go, 1500); });
    if (S.ai !== ai) return;
    try {
      const info = P.checkInfo ? P.checkInfo(ai.before) : {}, opts = {}; if (info.bed) opts.bed = info.bed; if (info.check) opts.beforeCheck = info.check;
      const r = P.editCheck(ai.before, ai.after, opts); ai.check = { state: "done", added: r.added || [], fixed: r.fixed || [], partial: !!r.partial, ok: !!r.ok };
    } catch (e) { ai.check = { state: "err" }; }
    if (S.ai === ai) renderSide();
  }
  function afterEdit(say) { S.ai = null; if (say) S.log.push({ role: "a", text: say }); S.selected = S.hist.model.parts.some((p) => p.name === S.selected) ? S.selected : null; rebuildScene(S.hist.model, false); render(); }

  /** Waits until the Pro screen's cutting engine has arrived (or has given up); returns at once when there is no Pro screen. */
  const cuttingEngine = () => (window.SyokMesh3DPro && window.SyokMesh3DPro.engine ? window.SyokMesh3DPro.engine() : Promise.resolve(false));
  const isCut = (op) => !!op && (op.op === "hole" || op.op === "boolean" || op.op === "hollow" || op.op === "round_edges" || (op.op === "pattern" && op.join === true)); // the steps made by the cutting engine (a joined pattern is a join: it waits for the engine too)
  /** What went differently when the saved edits were replayed (S.replay), in words. */
  function replayNote() {
    const r = S.replay; if (!r) return ""; const bits = [];
    if (r.left) bits.push(`${r.left} of its ${r.of} saved edits could not be replayed and ${r.left === 1 ? "was" : "were"} left out (${r.why})`);
    if (r.renumbered) bits.push("it was cut and then split into pieces before 10 Dec 2026, so the pieces may be numbered differently now — check which piece each later edit landed on");
    if (r.rerounded) bits.push("its rounded edges were made with an earlier version of Round edges and have been worked out again, so they may differ slightly from before");
    return bits.join("; ");
  }
  /** Where the model came from whose picture is used as the front photo ("Use the model on screen"), or null. */
  const snapped = () => (S.photos && S.photos.front && S.photos.front.snap) || null;
  async function openFile(file, opts = {}) {
    setNote("Opening " + (file.name || "file") + "…", "");
    const model = await readFile(file);
    if (!opts.sheet) { S.alt = null; S.sheetId = null; }
    S.hist = C.makeHistory(model); S.name = (file.name || "model").replace(MESH_EXT, ""); S.fileName = file.name || "model.glb"; S.selected = null; S.log = []; S.shared = opts.shared || null; S.view = "edit"; S.source = file; S.origin = opts.origin || (opts.snap && opts.snap.origin) || null; /* the gallery model this was remixed from never follows to another file */ if (opts.snap && window.SyokMesh3DShare) window.SyokMesh3DShare.made(S, opts.snap); paintAlt();
    if (window.SyokMesh3DShare && window.SyokMesh3DShare.learnUses) window.SyokMesh3DShare.learnUses(S).then(() => { const M = window.SyokMesh3DCommunity; if (M && M.paint) M.paint(); }).catch(() => {}); // what the file says about itself: also the shared models inside it
    V.framed = false;
    setNote(`Opened: ${model.parts.length} part${model.parts.length === 1 ? "" : "s"}, ${C.sizeLine(model)}. ${model.parts.length === 1 ? "One part only — name regions like “the top 30%”, or tap to select." : "Tap a part, or name it in your prompt."}${model.notes ? " Note: " + model.notes.slice(0, 3).join(" ") + (model.notes.length > 3 ? ` (and ${model.notes.length - 3} more)` : "") : ""}`, "ok");
    // Saved edits are replayed one at a time, and one that no longer applies is left out — it used to throw every edit away.
    S.replay = null;
    if (opts.ops && opts.ops.length) {
      // Saved cuts are replayed with the same engine they are made with. If another file was opened while waiting for it,
      // this one's edits must not land on that one.
      const mine = S.hist; if (opts.ops.some(isCut)) await cuttingEngine(); if (S.hist !== mine) return false;
      let left = 0, why = "", cut = false, renumbered = false, rerounded = false;
      for (const op of opts.ops) {
        // A list saved before 10 Dec 2026 (no version mark) that cuts a part and THEN splits it into pieces: the cutter has changed
        // since, and the old numbering went by triangle counts, so "piece 1" and "piece 2" may have swapped. That cannot be
        // repaired from here — it is said out loud instead.
        if (op && (op.op === "hole" || op.op === "boolean" || op.op === "hollow")) cut = true; else if (op && op.op === "split_pieces" && !(op.v >= 2) && cut) renumbered = true;
        // A rounding saved before 15 Dec 2026 (no version mark): made again with today's method, which can give slightly different triangles. Said, not hidden.
        const oldRound = !!op && op.op === "round_edges" && !(op.v >= C.ROUND_VERSION);
        try { S.hist.apply([op]); if (oldRound) rerounded = true; } catch (e) { left++; if (!why) why = e.message; }
      }
      if (left || renumbered || rerounded) { S.replay = { left, of: opts.ops.length, why, renumbered, rerounded }; setNote(left || renumbered ? replayNote() : "Note: " + replayNote() + ".", left || renumbered ? "err" : "ok"); } // (rounded edges worked out again is something to know, not something that went wrong)
    }
    render();
    if (opts.open !== false) App.openSheet && App.openSheet(SHEET);
  }

  // ---------------------------------------------------------------- prompt → operations (the user's own AI)
  async function runPrompt() {
    const ta = $("m3Prompt"); const text = (ta && ta.value || "").trim();
    if (!text || !S.hist || S.busy) return;
    if (refuseInBefore()) return; // the text stays in the box
    S.ai = null; S.busy = true; ta.value = ""; S.log.push({ role: "u", text }); renderSide(); setNote("Thinking… (a free AI can take up to a minute)", "");
    try {
      let roundNote = "", aiNew = null; const Com = window.SyokMesh3DCommunity, sys = C.systemPrompt(S.hist.model, S.selected) + (Com && Com.hint ? Com.hint() : "");
      // "add a wooden boat": things other people shared are fetched and become ordinary steps before anything is checked (mesh3d-community.js)
      let shared = null; const withShared = async (r) => { if (!Com || !Com.resolve) return r; shared = null; const h = S.hist, x = await Com.resolve(r, h.model, (t) => setNote(t, "")); if (S.hist !== h) throw new Error("Another model was opened meanwhile, so this edit was not made. Please ask again."); if (x && x.added) shared = x; return x; };
      let reply = await ask([{ role: "system", content: sys }, { role: "user", content: text }]);
      let parsed = await withShared(C.parseReply(reply));
      // Checking a cut means making it: wait for the engine that will make it for real before checking (a joined pattern checked
      // on the built-in cutter while the engine was still loading was refused as "too detailed").
      const engineFirst = async (r) => { if (!(r && Array.isArray(r.ops) && r.ops.some(isCut))) return; const h = S.hist; await cuttingEngine(); if (S.hist !== h) throw new Error("The model was changed while the cutting engine was loading, so this edit was not made. Please ask again.");
        // (rounding edges can take a second or two, during which the page cannot draw: say so and let that reach the screen first.
        // A visible tab always waits for its frame, however late it comes on a slow computer; only a tab in the background,
        // which draws no frames, is started by a timer.)
        if (r.ops.some((op) => op && op.op === "round_edges")) { setNote("Working… rounding the edges. This can take a few seconds.", ""); await new Promise((res) => { let gone = false; const go = () => { if (!gone) { gone = true; res(); } }, fallback = () => { if (gone) return; if (document.hidden) go(); else setTimeout(fallback, 200); }; requestAnimationFrame(() => setTimeout(go, 20)); setTimeout(fallback, 200); }); if (S.hist !== h) throw new Error("The model was changed just as the rounding was starting, so this edit was not made. Please ask again."); }
      };
      await engineFirst(parsed);
      let errs = parsed ? C.validateOps(parsed.ops, S.hist.model) : ["reply was not JSON"];
      if (errs.length && shared && shared.missed.length) { parsed.ops = []; errs = []; } // the rest needed the thing nobody shared: say that, and change nothing
      if (errs.length) { // one retry with the exact problems
        reply = await ask([{ role: "system", content: sys }, { role: "user", content: text }, { role: "assistant", content: reply }, { role: "user", content: "That JSON was not valid: " + errs.join("; ") + ". Reply again with ONLY the corrected JSON object." }]);
        parsed = await withShared(C.parseReply(reply)); await engineFirst(parsed); errs = parsed ? C.validateOps(parsed.ops, S.hist.model) : ["reply was not JSON"];
      }
      if (!parsed) throw new Error("The AI did not answer with an edit list (it said: “" + String(reply).replace(/\s+/g, " ").slice(0, 140) + "…”). Try simpler words, e.g. “make it 20% bigger”.");
      if (errs.length) throw new Error("Could not do that: " + errs[0].replace(/^#\d+: /, ""));
      if (parsed.ops.length) { const mine = S.hist; if (parsed.ops.some(isCut)) await cuttingEngine(); if (S.hist !== mine) throw new Error("The model was changed while the cutting engine was loading, so this edit was not made. Please ask again."); const P0 = window.SyokMesh3DPro; if (P0 && P0.takeRoundNotice) P0.takeRoundNotice(); const bm = S.hist.model; aiNew = { before: bm, size: parsed.ops.length, parts: bm.parts.length, dims: boxText(bm) }; S.hist.applyGroup(C.stampNew(parsed.ops)); aiMarks.set(S.hist.model, parsed.ops.length); roundNote = P0 && P0.takeRoundNotice && parsed.ops.some((o) => o && o.op === "round_edges") ? P0.takeRoundNotice() : ""; }
      if (shared) { const some = parsed.ops.length > 0; Com.placed(some ? shared.added : []); parsed.say = [some && parsed.say, some && shared.added.length && Com.thanks(shared.added), ...shared.missed].filter(Boolean).join(" ") || parsed.say; }
      S.log.push({ role: "a", text: (parsed.say || (parsed.ops.length ? "Done." : "No change.")) + (parsed.ops.length ? ` (${parsed.ops.length} edit${parsed.ops.length === 1 ? "" : "s"})` : "") });
      setNote(parsed.ops.length ? "✓ Applied — " + C.sizeLine(S.hist.model) + (roundNote ? ". " + roundNote : "") + (shared && shared.added.length ? ". " + Com.thanks(shared.added) : "") : shared && shared.missed.length ? shared.missed.join(" ") : "", parsed.ops.length ? "ok" : "");
      afterEdit("");
      if (aiNew) { const m = S.hist.model; S.ai = { hist: S.hist, before: aiNew.before, after: m, size: aiNew.size, parts: [aiNew.parts, m.parts.length], dims: [aiNew.dims, boxText(m)], showing: "after", check: null }; }
    } finally { S.busy = false; renderSide(); }
    if (S.ai && S.hist && S.ai.after === S.hist.model) aiCheck(S.ai);
  }
  async function ask(messages) {
    const ctl = new AbortController(); const timer = setTimeout(() => ctl.abort(), 150_000);
    try {
      const r = await App.api("/v1/chat", { method: "POST", signal: ctl.signal, body: JSON.stringify({ bare: true, privateChat: true, temperature: 0, messages }) });
      if (!r || typeof r.text !== "string" || !r.text.trim()) throw new Error("The AI gave an empty reply. Check your providers and try again.");
      return r.text;
    } finally { clearTimeout(timer); }
  }

  // ---------------------------------------------------------------- download
  async function toGlb(model, forSave) {
    if (window.SyokMesh3DPro && window.SyokMesh3DPro.glb) return window.SyokMesh3DPro.glb(api(), model, forSave); // the Pro packer keeps the pictures (the autosave uses this too)
    const t = await three(); const scene = new t.Scene();
    for (const p of model.parts) {
      const g = new t.BufferGeometry(); const pos = new Float32Array(p.pos.length); for (let i = 0; i < pos.length; i++) pos[i] = p.pos[i] / 1000; // mm → metres (glTF)
      g.setAttribute("position", new t.BufferAttribute(pos, 3)); if (p.idx) g.setIndex(new t.BufferAttribute(p.idx, 1)); g.computeVertexNormals();
      const mesh = new t.Mesh(g, new t.MeshStandardMaterial({ color: new t.Color(p.color[0], p.color[1], p.color[2]), metalness: p.metal, roughness: p.rough, transparent: p.opacity < 1, opacity: p.opacity })); mesh.name = p.name; mesh.userData.syokName = p.name; scene.add(mesh); // the exact name travels in the file (GLB "extras"): three.js changes spaces in `name` to underscores on loading
    }
    const out = await new Promise((res, rej) => new t.GLTFExporter().parse(scene, res, rej, { binary: true }));
    const glb = out instanceof ArrayBuffer ? out : new TextEncoder().encode(JSON.stringify(out)).buffer; return window.SyokMesh3DMotion ? window.SyokMesh3DMotion.keepRig(glb, model) : glb; // a character keeps its skeleton, pose and movements (mesh3d-motion.js)
  }
  async function download(kind) {
    if (refuseInBefore()) return;
    const m = S.hist.model; let blob, name = (S.name || "model").replace(/[^\w.-]+/g, "_");
    if (kind === "glb") blob = new Blob([await toGlb(m)], { type: "model/gltf-binary" });
    else if (kind === "stl") blob = new Blob([C.toSTL(m)], { type: "model/stl" });
    else blob = new Blob([C.toOBJ(m)], { type: "text/plain" });
    const a = document.createElement("a"); a.href = URL.createObjectURL(blob); a.download = `${name}.${kind}`; document.body.appendChild(a); a.click(); a.remove(); setTimeout(() => URL.revokeObjectURL(a.href), 4000);
    setNote(`Downloaded ${name}.${kind} (${kind === "stl" ? "millimetres, ready for a slicer" : kind === "glb" ? "metres, as glTF expects" : "millimetres"}).`, "ok");
  }

  // ---------------------------------------------------------------- team sharing (models live in the owner's Team room)
  const room = () => (window.SyokTeam && window.SyokTeam.room ? window.SyokTeam.room() : null);
  /** The team room, connected. It is asked only when something here needs it (the start screen's list, the Team tab, Share, a shared model's link). */
  async function needRoom() {
    const r = room(); if (r && !r.ready() && r.connect) await r.connect().catch(() => undefined);
    if (!r || !r.ready()) throw new Error("You are not connected to a team yet. Open Syok → Studio → Team first (create your team space, or join one with the invite), then come back here.");
    return r;
  }
  const b64 = (buf) => { const u = new Uint8Array(buf); let s = ""; for (let i = 0; i < u.length; i += 0x8000) s += String.fromCharCode.apply(null, u.subarray(i, i + 0x8000)); return btoa(s); };
  const unb64 = (s) => { const bin = atob(s); const u = new Uint8Array(bin.length); for (let i = 0; i < u.length; i++) u[i] = bin.charCodeAt(i); return u.buffer; };
  async function share() {
    const r = await needRoom(); if (!S.hist) return;
    if (refuseInBefore()) return;
    // A placed community model holds its whole shape, far more than the room's list of edits may hold: then the model goes as it is on screen.
    const heavy = S.hist.ops.some((o) => o && o.op === "add_shared"), mine = S.hist;
    if (S.shared && heavy) { if (!confirm("A model from the community is placed in this one, so it can not be saved as a new version. Share it with the team as a new model instead?")) { setNote("Not saved.", ""); return; } }
    else if (S.shared) { // a new version = the op log on the same base file (tiny)
      // Opened with edits left out? Then what is on screen is not the whole saved version, and saving it would drop those edits from the newest version for everyone.
      if (S.replay && S.replay.left && !confirm(`${S.replay.left} saved edit${S.replay.left === 1 ? "" : "s"} of this model could not be replayed when it was opened and ${S.replay.left === 1 ? "is" : "are"} not in what you see. A new version saved now will not contain ${S.replay.left === 1 ? "it" : "them"} (older versions keep ${S.replay.left === 1 ? "it" : "them"}). Save anyway?`)) { setNote("Not saved.", ""); return; }
      const note = prompt("What changed in this version? (optional)", "") ?? "";
      const res = await r.call("POST", `/models/${S.shared.id}/versions`, { ops: S.hist.ops, note, baseVersion: S.shared.version });
      if (res.status === 409) { setNote("Someone saved a newer version first. Open it from 👥 Team models, then redo your change.", "err"); return; }
      if (res.status !== 200) throw new Error((res.body && res.body.message) || "Could not save.");
      S.shared = { id: S.shared.id, version: res.body.version.v }; setNote(`✓ Saved version ${res.body.version.v} to the team.`, "ok"); render(); return;
    }
    setNote("Packing the file…", "");
    // The file that goes to the team must be the one the edit list starts from. S.source is that file only for a model opened
    // from a file; a project started in the studio (New project, Astra) has no file, so its starting model is packed as a GLB.
    const fromFile = !heavy && !!(S.source && S.source.arrayBuffer && MESH_EXT.test(S.source.name || ""));
    const packGlb = window.SyokMesh3DPro && window.SyokMesh3DPro.glb ? (m) => window.SyokMesh3DPro.glb(api(), m) : toGlb; // the Pro packer keeps picture textures
    const bytes = fromFile ? await S.source.arrayBuffer() : await packGlb(heavy ? mine.model : S.hist.base);
    if (bytes.byteLength > MAX_SHARE_BYTES) throw new Error("That file is over 12 MB — too big to share in the room. Export a lighter GLB first.");
    const fname = fromFile ? S.source.name : (S.name || "model").replace(/[^\w .()\-]/g, "_") + ".glb";
    const mime = /\.obj$/i.test(fname) ? "text/plain" : /\.stl$/i.test(fname) ? "model/stl" : /\.ply$/i.test(fname) ? "application/x-ply" : "model/gltf-binary";
    const data = b64(bytes); const CH = 100_000; const chunks = Math.ceil(data.length / CH);
    const c = await r.call("POST", "/models", { name: S.name, file: fname, mime, size: bytes.byteLength, chunks });
    if (c.status !== 200) throw new Error((c.body && c.body.message) || "Could not start the upload.");
    const id = c.body.model.id;
    for (let i = 0; i < chunks; i++) { setNote(`Uploading… ${Math.round(((i + 1) / chunks) * 100)}%`, ""); const u = await r.call("PUT", `/models/${id}/chunk/${i}`, { b64: data.slice(i * CH, (i + 1) * CH) }); if (u.status !== 200) throw new Error((u.body && u.body.message) || "Upload failed."); }
    const done = await r.call("POST", `/models/${id}/commit`, { ops: heavy ? [] : S.hist.ops });
    if (done.status !== 200) throw new Error((done.body && done.body.message) || "Could not finish the upload.");
    if (heavy && S.hist === mine) { // from here on, later versions build on the file the team has
      const Sh = window.SyokMesh3DShare, was = Sh && Sh.info(S), now = mine.ops.length; S.hist = C.makeHistory(mine.model); S.ai = null;
      if (was) Sh.restored(S, { source: was.engine, ask: was.ask, origin: was.origin, uses: was.uses }); if (now) S.log.push({ role: "a", text: "Shared with the team as one model. Undo starts from here." });
    }
    S.shared = { id, version: done.body.model.versions.length };
    try { await r.call("POST", "/chat", { text: `🧊 Shared a 3D model: “${S.name}” — open it in 3D Studio: #3d:${id}` }); } catch { /* chat is a courtesy */ }
    setNote(`✓ Shared with the team as “${S.name}”.`, "ok"); render();
  }
  async function loadShared() {
    const side = $("m3Side"); try { const r = await needRoom(); const res = await r.call("GET", "/models"); S.sharedList = res.status === 200 ? res.body.models : []; S.sharedErr = res.status === 200 ? "" : (res.body && res.body.message) || "Could not load."; } catch (e) { S.sharedList = []; S.sharedErr = e.message; }
    if (side && S.view === "shared") renderShared(side);
  }
  function renderShared(side) {
    const list = S.sharedList;
    side.innerHTML = `<div class="box"><h3>👥 Team models</h3>${S.sharedErr ? `<p class="note err">${esc(S.sharedErr)}</p>` : ""}${list === undefined ? `<p class="note">Loading…</p>` : list.length ? list.map((m) => `<div class="m3-ver"><span><b>${esc(m.name)}</b><br><span style="opacity:.75">${esc(m.file)} · ${(m.size / 1024).toFixed(0)} KB · v${m.versions} · by ${esc(m.createdBy)}</span></span><span><button class="btn small" type="button" data-open="${esc(m.id)}">Open</button> ${m.canDelete ? `<button class="btn secondary small" type="button" data-del="${esc(m.id)}" title="Delete">🗑</button>` : ""}</span></div>`).join("") : `<p class="note">No shared models yet. Open a file and press “Share with team”.</p>`}
<div class="m3-row" style="margin-top:8px"><button class="btn secondary small" type="button" id="m3Back">← Back</button><button class="btn secondary small" type="button" id="m3Refresh">Refresh</button></div></div>`;
    $("m3Back").addEventListener("click", () => { S.view = "edit"; renderSide(); });
    $("m3Refresh").addEventListener("click", () => { S.sharedList = undefined; renderShared(side); loadShared(); });
    side.querySelectorAll("[data-open]").forEach((b) => b.addEventListener("click", () => openShared(b.dataset.open).catch((e) => setNote(e.message, "err"))));
    side.querySelectorAll("[data-del]").forEach((b) => b.addEventListener("click", async () => { if (!confirm("Delete this shared model for everyone?")) return; const r = await needRoom(); await r.call("DELETE", `/models/${b.dataset.del}`); if (S.shared && S.shared.id === b.dataset.del) S.shared = null; loadShared(); }));
  }
  async function openShared(id, version) {
    const r = await needRoom(); setNote("Downloading from the team room…", "");
    const meta = await r.call("GET", `/models/${id}`); if (meta.status !== 200) throw new Error((meta.body && meta.body.message) || "No such model.");
    const m = meta.body.model; let data = "";
    for (let i = 0; i < m.chunks; i++) { const c = await r.call("GET", `/models/${id}/chunk/${i}`); if (c.status !== 200) throw new Error("Download failed."); data += c.body.b64; setNote(`Downloading… ${Math.round(((i + 1) / m.chunks) * 100)}%`, ""); }
    const ver = m.versions[(version ? version : m.versions.length) - 1] || { v: 0, ops: [] };
    const file = new File([unb64(data)], m.file, { type: m.mime });
    if ((await openFile(file, { shared: { id, version: ver.v }, ops: ver.ops })) === false) return; // another file was opened meanwhile
    S.name = m.name; S.versions = m.versions; render();
    // (edits left out, or pieces that may be numbered differently, are a warning; rounded edges worked out again is only something to know)
    if (S.replay && (S.replay.left || S.replay.renumbered)) setNote(`Opened “${m.name}” v${ver.v}, but ${replayNote()}. The version stored in the Team room is unchanged.`, "err");
    else if (S.replay) setNote(`Opened “${m.name}” v${ver.v}. Note: ${replayNote()}. The version stored in the Team room is unchanged.`, "ok");
    else setNote(`Opened “${m.name}” v${ver.v}${ver.note ? " — " + ver.note : ""} (${m.versions.length} version${m.versions.length === 1 ? "" : "s"}).`, "ok");
  }

  // ---------------------------------------------------------------- photos → 3D
  const VIEWS = ["front", "back", "left", "right", "top", "bottom"];
  function renderPhotos(side) {
    const hf = (() => { try { return localStorage.getItem(HF_KEY) || ""; } catch { return ""; } })();
    side.innerHTML = `<div class="box"><h3>📷 Photos → 3D</h3>
<p class="note" style="margin:0 0 6px">Add photos of the object. Front + one side is the minimum; all six views give the best shape. Plain background helps.</p>
<div class="m3-photos">${VIEWS.map((v) => { const p = S.photos[v]; return `<div class="m3-slot" data-slot="${v}"><b>${v}</b>${p ? `<img src="${p.url}" alt=""><span class="x" data-x="${v}">✕</span>` : "<span>+ add</span>"}</div>`; }).join("")}</div>
<input type="file" id="m3Photo" accept="image/*" hidden>
<div class="m3-row" style="margin-top:8px"><button class="btn secondary small" type="button" id="m3Cut" ${Object.keys(S.photos).length ? "" : "disabled"}>✂️ Remove backgrounds</button><span class="m3-chip">${Object.values(S.photos).filter((p) => p.cut).length}/${Object.keys(S.photos).length} cut out</span></div>
</div>
<div class="box"><h3>Exact shape (on this device, free)</h3>
<p class="note" style="margin:0 0 6px">Carves the shape from the silhouettes, so proportions match the photos exactly. Type one real measurement:</p>
<div class="m3-row"><label style="margin:0">Height <input type="number" id="m3Hmm" value="${S.hmm || 100}" min="1" step="0.1" style="width:90px"> mm</label><button class="btn small" type="button" id="m3Hull" ${Object.keys(S.photos).length ? "" : "disabled"}>Build shape</button></div>
</div>
<div class="box"><h3>AI shape (Microsoft TRELLIS, free on Hugging Face)</h3>
<p class="note" style="margin:0 0 6px">Needs a free Hugging Face token. It stays in this browser only, and it also runs the free Hunyuan3D step for character sheets.</p>
<ol class="note" style="margin:0 0 6px;padding-left:18px"><li>Press <b>Get my free token</b> (opens Hugging Face; sign in or sign up, it is free).</li><li>Press <b>Create new token</b>, choose <b>Read</b>, name it anything, then <b>Create token</b>.</li><li>Press <b>Copy</b>, come back here and paste it in the box, then press Tab.</li></ol>
<div class="m3-row" style="margin-bottom:6px"><a class="btn small" id="m3HfGet" href="https://huggingface.co/settings/tokens" target="_blank" rel="noopener noreferrer" style="text-decoration:none">Get my free token</a></div>
<div class="m3-row"><input type="password" id="m3Hf" placeholder="hf_…" value="${esc(hf)}" style="flex:1;min-width:120px" autocomplete="off"><button class="btn small" type="button" id="m3Gen" ${Object.keys(S.photos).length && !S.hfBusy ? "" : "disabled"}>${S.hfBusy ? "Working…" : "Make 3D with AI"}</button></div>
<p class="note" id="m3GenMsg" style="margin-top:6px">${esc(S.genMsg || "")}</p>
</div>
<div class="box"><h3>AI shape (Tencent Hunyuan 3D)</h3>
<p class="note" style="margin:0 0 6px">Makes a textured model from a short description, or from your first photo when the box is empty. It uses the free credits of your own Tencent Cloud account (<a href="#" id="m3TcSetup">connect it here</a>). Fast ≈ 1–2 minutes; Better quality can take several.</p>
<div class="m3-row"><input id="m3TcPrompt" maxlength="200" placeholder="e.g. a small wooden chair (optional)" value="${esc(S.tcPrompt || "")}" style="flex:1;min-width:140px" autocomplete="off"><select id="m3TcMode"><option value="rapid"${S.tcMode === "pro" ? "" : " selected"}>Fast</option><option value="pro"${S.tcMode === "pro" ? " selected" : ""}>Better quality</option></select><button class="btn small" type="button" id="m3TcGen" ${S.tcBusy ? "disabled" : ""}>${S.tcBusy ? "Working…" : "Make 3D with Tencent"}</button></div>
<p class="note" id="m3TcMsg" style="margin-top:6px">${esc(S.tcMsg || "")}</p>
</div>
<div class="m3-row"><button class="btn secondary small" type="button" id="m3Back">← Back to editing</button></div>`;
    side.querySelectorAll("[data-slot]").forEach((el) => el.addEventListener("click", (e) => { if (e.target.dataset.x) { delete S.photos[e.target.dataset.x]; renderPhotos(side); return; } S.slot = el.dataset.slot; $("m3Photo").click(); }));
    $("m3Photo").addEventListener("change", async (e) => { const f = e.target.files && e.target.files[0]; e.target.value = ""; if (!f || !S.slot) return; try { await takePicture(f, { slot: S.slot }); } catch (err) { setNote(err.message, "err"); } if (S.view === "photos") renderPhotos(side); });
    $("m3Cut").addEventListener("click", () => cutAll().catch((e) => setNote(e.message, "err")));
    $("m3Hull").addEventListener("click", () => buildHull().catch((e) => setNote(e.message, "err")));
    $("m3Hf").addEventListener("change", (e) => { try { localStorage.setItem(HF_KEY, e.target.value.trim()); } catch { /* ok */ } });
    $("m3Gen").addEventListener("click", () => generateAI().catch((e) => { S.genMsg = e.message; S.hfBusy = false; renderPhotos(side); }));
    $("m3TcPrompt").addEventListener("input", (e) => { S.tcPrompt = e.target.value; });
    $("m3TcMode").addEventListener("change", (e) => { S.tcMode = e.target.value; });
    $("m3TcSetup").addEventListener("click", (e) => { e.preventDefault(); if (window.SyokTencent) window.SyokTencent.open(); });
    $("m3TcGen").addEventListener("click", () => generateTencent().catch((e) => { S.tcBusy = false; S.tcMsg = e.message; renderPhotos(side); }));
    $("m3Back").addEventListener("click", () => { S.view = "edit"; renderSide(); });
    if (window.SyokMesh3DPro && window.SyokMesh3DPro.afterPhotos) window.SyokMesh3DPro.afterPhotos(side, api());
  }
  function loadPhoto(file) {
    return new Promise((res, rej) => { const url = URL.createObjectURL(file); const img = new Image(); img.onload = () => { const max = 768; const k = Math.min(1, max / Math.max(img.naturalWidth, img.naturalHeight)); const c = document.createElement("canvas"); c.width = Math.round(img.naturalWidth * k); c.height = Math.round(img.naturalHeight * k); c.getContext("2d").drawImage(img, 0, 0, c.width, c.height); URL.revokeObjectURL(url); res({ canvas: c, url: c.toDataURL("image/png"), cut: false }); }; img.onerror = () => { URL.revokeObjectURL(url); rej(new Error("Could not open that picture (save it as JPG or PNG).")); }; img.src = url; });
  }
  let cutPipe = null;
  async function cutAll() {
    if (!App.loadTjs) throw new Error("Background removal is not available in this build.");
    const side = $("m3Side"); S.genMsg = ""; setNote("✂️ Cutting out… (first time: downloading the 115 MB BiRefNet model to this device)", "");
    const tjs = await App.loadTjs();
    if (!cutPipe) { try { cutPipe = await tjs.pipeline("background-removal", "onnx-community/BiRefNet_lite-ONNX", { dtype: "fp16", device: navigator.gpu ? "webgpu" : "wasm" }); } catch { cutPipe = await tjs.pipeline("background-removal", "onnx-community/BiRefNet_lite-ONNX", { dtype: "fp32", device: "wasm" }); } }
    for (const [v, p] of Object.entries(S.photos)) {
      if (p.cut) continue;
      const out = await cutPipe(p.url); const img = Array.isArray(out) ? out[0] : out; // RawImage RGBA
      const c = document.createElement("canvas"); c.width = img.width; c.height = img.height;
      const ctx = c.getContext("2d"); const id = ctx.createImageData(img.width, img.height);
      if (img.channels === 4) id.data.set(img.data); else { for (let i = 0, j = 0; i < img.width * img.height; i++, j += img.channels) { id.data[i * 4] = img.data[j]; id.data[i * 4 + 1] = img.data[j + 1]; id.data[i * 4 + 2] = img.data[j + 2]; id.data[i * 4 + 3] = 255; } }
      ctx.putImageData(id, 0, 0);
      S.photos[v] = { canvas: c, url: c.toDataURL("image/png"), cut: true };
      if (side) renderPhotos(side);
    }
    setNote("✓ Backgrounds removed.", "ok");
  }
  /** The silhouette of a photo, best source first: (1) the mask stored with it (a sheet piece's true outline from splitSheet);
   *  (2) the picture's own transparency (a cut-out, or a PNG saved without background); (3) colour against the corner pixel (plain-background photos). */
  function alphaOf(p) {
    if (p.mask && p.mask.alpha && p.mask.w > 0 && p.mask.h > 0) return { w: p.mask.w, h: p.mask.h, alpha: p.mask.alpha };
    const c = p.canvas, ctx = c.getContext("2d"), d = ctx.getImageData(0, 0, c.width, c.height).data; const a = new Uint8Array(c.width * c.height);
    let clear = 0; for (let i = 0; i < a.length; i++) if (d[i * 4 + 3] < 128) clear++;
    if (p.cut || clear > a.length * 0.005) { for (let i = 0; i < a.length; i++) a[i] = d[i * 4 + 3]; }
    else { // no cut-out yet: treat near-white / near-uniform border colour as background
      const bg = [d[0], d[1], d[2]]; for (let i = 0; i < a.length; i++) { const dr = d[i * 4] - bg[0], dg = d[i * 4 + 1] - bg[1], db = d[i * 4 + 2] - bg[2]; a[i] = Math.sqrt(dr * dr + dg * dg + db * db) > 40 ? 255 : 0; } }
    return { w: c.width, h: c.height, alpha: a };
  }
  // ---------------------------------------------------------------- Pictures: one door (takePicture) for every way a picture comes in
  // A character / turnaround SHEET (several views of one object side by side on a plain background) is recognised, split, carved
  // and loaded at once, with no question asked. A single ordinary photo goes to the front photo slot, as before.
  const IMG_EXT = /\.(png|jpe?g|webp|gif|bmp|avif)$/i, SHEET_MAX = 2048, PIC_MAX = 768;
  const isImage = (f) => !!f && (/^image\//.test(f.type || "") || IMG_EXT.test(f.name || ""));
  const openAny = (f) => (isImage(f) ? takePicture(f) : openFile(f));
  const allPics = () => [...Object.entries(S.photos), ...Object.entries(S.extra || {})];
  async function decodePicture(file) {
    let bmp = null;
    try { if (window.createImageBitmap) bmp = await createImageBitmap(file); } catch { bmp = null; }
    if (!bmp) bmp = await new Promise((res, rej) => { const url = URL.createObjectURL(file), img = new Image(); img.onload = () => { URL.revokeObjectURL(url); res(img); }; img.onerror = () => { URL.revokeObjectURL(url); rej(new Error("Could not open that picture (save it as JPG or PNG).")); }; img.src = url; });
    const bw = bmp.width || bmp.naturalWidth, bh = bmp.height || bmp.naturalHeight; if (!(bw > 0 && bh > 0)) throw new Error("Could not open that picture (save it as JPG or PNG).");
    const k = Math.min(1, SHEET_MAX / Math.max(bw, bh)), w = Math.max(1, Math.round(bw * k)), h = Math.max(1, Math.round(bh * k));
    const canvas = document.createElement("canvas"); canvas.width = w; canvas.height = h; const ctx = canvas.getContext("2d", { willReadFrequently: true }); ctx.drawImage(bmp, 0, 0, w, h); if (bmp.close) bmp.close();
    const id = ctx.getImageData(0, 0, w, h);
    return { w, h, data: id.data, ctx };
  }
  /** One piece of a sheet as a cut-out picture: its own colours, alpha from the piece's mask, long side at most 768 px. */
  function pieceCanvas(img, pc) {
    const src = img.ctx.getImageData(pc.x, pc.y, pc.w, pc.h), d = src.data, a = pc.alpha;
    for (let i = 0; i < pc.w * pc.h; i++) { const on = a[i] > 127; d[i * 4 + 3] = on ? 255 : 0; if (!on) { d[i * 4] = d[i * 4 + 1] = d[i * 4 + 2] = 255; } }
    const full = document.createElement("canvas"); full.width = pc.w; full.height = pc.h; full.getContext("2d").putImageData(src, 0, 0);
    const k = Math.min(1, PIC_MAX / Math.max(pc.w, pc.h)); if (k === 1) return full;
    const c = document.createElement("canvas"); c.width = Math.max(1, Math.round(pc.w * k)); c.height = Math.max(1, Math.round(pc.h * k)); const x = c.getContext("2d"); x.imageSmoothingQuality = "high"; x.drawImage(full, 0, 0, c.width, c.height); return c;
  }
  async function takePicture(file, opts = {}) {
    if (!isImage(file)) throw new Error("That is not a picture.");
    const t0 = Date.now();
    setNote("Looking at the picture…", "");
    const img = await decodePicture(file);
    let sheet = null; try { sheet = C.splitSheet({ w: img.w, h: img.h, data: img.data }); } catch { sheet = null; }
    if (!sheet || !sheet.pieces || sheet.pieces.length < 2) {
      // an ordinary photo: exactly what a photo slot always did; anywhere else it goes to the front slot and the Photos panel opens
      const slot = opts.slot || "front";
      S.photos[slot] = await loadPhoto(file); S.extra = {}; // the angled pictures of an earlier sheet no longer belong to this set
      if (!opts.slot) { S.view = "photos"; renderSide(); setNote(`Picture added to the ${slot} photo slot. Add a side view too (all six views give the best shape), then press “Build shape”.`, "ok"); }
      return { sheet: false };
    }
    return sheetFlow(img, sheet, t0);
  }
  const plural = (n, w) => `${n} ${w}${n === 1 ? "" : "s"}`;
  async function sheetFlow(img, sheet, t0) {
    const pieces = sheet.pieces, guesses = C.guessViews(pieces), hv = C.hullViews(pieces, guesses) || {};
    // the pieces the carve needs get their slot first; every other piece takes its own view's slot if free, else it is kept as an extra picture
    const order = [hv.front, hv.side, hv.top].filter((i) => i != null).concat(pieces.map((_, i) => i).filter((i) => ![hv.front, hv.side, hv.top].includes(i)));
    const photos = {}, extra = {}, slotOf = {}; let na = 0;
    for (const i of order) { const v = guesses[i].view, p = { canvas: pieceCanvas(img, pieces[i]), cut: true, mask: { w: pieces[i].w, h: pieces[i].h, alpha: pieces[i].alpha } }; p.url = p.canvas.toDataURL("image/png"); if (VIEWS.includes(v) && !photos[v]) { photos[v] = p; slotOf[i] = v; } else { extra["angle" + ++na] = p; slotOf[i] = "angle"; } }
    S.photos = photos; S.extra = extra; if (S.view === "photos") renderSide();
    const names = VIEWS.filter((v) => photos[v]), n = pieces.length;
    const found = `Found a sheet with ${plural(n, "view")} (${names.join(", ")}${na ? (names.length ? " + " : "") + na + " angled" : ""}).`;
    if (hv.front == null) { S.view = "photos"; renderSide(); setNote(`${found} I could not tell which one is the front, so nothing was built. The pieces are in the photo slots: move them to the right slots and press “Build shape”.`, "err"); return { sheet: true, built: false }; }
    const hmm = Number(($("m3Hmm") || {}).value) || S.hmm || 100; S.hmm = hmm;
    const used0 = [hv.front, hv.side, hv.top].filter((i) => i != null).map((i) => slotOf[i]);
    const views = used0.map((v) => ({ view: v, ...alphaOf(photos[v]) }));
    setNote(found + " Building the shape…", "");
    const model = await carve(views, hmm), used = model._used || used0;
    const carvedFile = new File([C.toSTL(model)], "from-sheet.stl", { type: "model/stl" });
    const id = S.sheetId = Math.random().toString(36).slice(2); S.alt = null;
    await openFile(carvedFile, { open: false, sheet: true }); S.sheetId = id; S.name = "from sheet"; S.view = "edit"; render();
    const secs = Math.max(1, Math.round((Date.now() - t0) / 1000));
    const base = `${found} Built the shape from ${used.length === 1 ? used[0] : used.slice(0, -1).join(", ") + " and " + used[used.length - 1]} — ${secs} s. The size is a guess (${hmm} mm tall): type the real height, e.g. “the height is 120 mm”.`;
    S.sheetBase = base; setNote(base, "ok");
    const hist = S.hist; autoAi(id, hist, allPics()).catch(() => {});
    return { sheet: true, built: true, id };
  }
  const lsGet = (k) => { try { return localStorage.getItem(k) || ""; } catch { return ""; } };
  /** After the quick carve: if an AI 3D builder is connected, send the pictures to the best one (the FREE Hunyuan multi-view first when several views and a Hugging Face token are saved, else Tripo, else Tencent, else TRELLIS) and swap its model in. */
  async function autoAi(id, hist, pics) {
    if (!(App.workerUrl && App.workerUrl())) return;
    const Pro = window.SyokMesh3DPro, say = (m) => { if (S.sheetId === id && S.hist === hist) setNote(S.sheetBase + " " + m, ""); };
    let label = "", run = null;
    if (/^hf_/.test(lsGet(HF_KEY).trim()) && hyViews(pics) && hfTool("hunyuan").allowed) { label = "Hunyuan3D multi-view"; run = () => generateHunyuanMV({ token: lsGet(HF_KEY), pics, say }); }
    else if (Pro && Pro.sheetTripo && /^tsk_[\w-]{10,}$/.test(lsGet("syok.tripoKey"))) { label = "Tripo"; run = () => Pro.sheetTripo(api(), pics, say); }
    else if (window.SyokTencent && window.SyokTencent.hasAccount && await window.SyokTencent.hasAccount().catch(() => false)) { label = "Tencent Hunyuan 3D"; run = () => generateTencent({ auto: true, pics, say }); }
    else if (/^hf_/.test(lsGet(HF_KEY).trim()) && hfTool("trellis").allowed) { label = "TRELLIS"; run = () => generateAI({ auto: true, token: lsGet(HF_KEY), pics, say }); }
    if (!run) return;
    if (S.sheetId !== id) return;
    say(`Sending the pictures to ${label} for a textured model… your carved shape stays here meanwhile.`);
    let out = null;
    try { out = await run(); }
    catch (e) {
      S.hfBusy = false; S.tcBusy = false;
      // Hunyuan multi-view and TRELLIS both use the same free Hugging Face token: if the first cannot finish, try the other before giving up.
      if (label === "Hunyuan3D multi-view" && S.sheetId === id && hfTool("trellis").allowed) {
        say(`Hunyuan could not finish (${e.message}). Trying TRELLIS instead…`); label = "TRELLIS";
        try { out = await generateAI({ auto: true, token: lsGet(HF_KEY), pics, say }); } catch (e2) { S.hfBusy = false; if (S.sheetId === id) setNote(`${S.sheetBase} Hunyuan and TRELLIS could not finish (${e2.message}) — the carved shape stays.`, "err"); return; }
      } else { if (S.sheetId === id) setNote(`${S.sheetBase} ${label} could not finish (${e.message}) — the carved shape stays.`, "err"); return; }
    }
    S.hfBusy = false; S.tcBusy = false;
    if (S.sheetId !== id) return; // another file was opened meanwhile
    if (S.hist !== hist || hist.ops.length) { setNote(`${S.sheetBase} ${label} finished, but you had already changed the carved shape, so it was left as it is.`, "ok"); return; }
    const carved = { file: S.source, name: S.name };
    await openFile(out.file, { open: false, sheet: true }); S.sheetId = id; S.name = out.name; S.view = "edit"; render();
    S.alt = { ...carved, label: "Use the carved shape" }; S.altBack = { file: out.file, name: out.name }; paintAlt();
    setNote(`✓ ${label} model ready and loaded in place of the carved shape${out.mnote || ""}. AI guesses the shape, not the size — type the real height (e.g. “the height is 120 mm”).`, "ok");
  }
  /** The one small button that swaps between the carved shape and the AI model of the same sheet. */
  function paintAlt() {
    let bar = $("m3SheetBar"); const msg = $("m3Msg");
    if (!S.alt) { if (bar) bar.hidden = true; return; }
    if (!bar) { if (!msg) return; bar = document.createElement("div"); bar.id = "m3SheetBar"; bar.style.cssText = "margin:0 0 6px"; msg.after(bar); }
    bar.hidden = false; bar.innerHTML = `<button type="button" class="btn secondary small" id="m3Alt" style="font-size:12px">${esc(S.alt.label)}</button>`;
    $("m3Alt").addEventListener("click", async () => {
      const a = S.alt, back = S.altBack || { file: S.source, name: S.name }, id = S.sheetId; if (!a) return;
      const was = { file: S.source, name: S.name };
      await openFile(a.file, { open: false, sheet: true }); S.sheetId = id; S.name = a.name; S.view = "edit"; render();
      S.altBack = was; S.alt = { file: was.file, name: was.name, label: a.label === "Use the carved shape" ? "Use the AI model again" : "Use the carved shape" }; paintAlt();
      setNote(a.label === "Use the carved shape" ? "Showing the carved shape. The AI model is one click away." : "Showing the AI model again.", "ok");
    });
  }
  // pasting a picture (Ctrl+V) while 3D Studio is on screen
  if (!window.__m3PasteBound) { window.__m3PasteBound = true; document.addEventListener("paste", (e) => {
    const root = $("m3Root"); if (!root || !root.isConnected || !root.checkVisibility || !root.checkVisibility({ visibilityProperty: true })) return;
    const t = e.target; if (t && (/^(INPUT|TEXTAREA|SELECT)$/.test(t.tagName) || t.isContentEditable)) return;
    const f = [...(e.clipboardData?.files || [])].find(isImage) || [...(e.clipboardData?.items || [])].filter((i) => i.kind === "file" && /^image\//.test(i.type)).map((i) => i.getAsFile()).find(Boolean);
    if (f) { e.preventDefault(); takePicture(f).catch((err) => setNote(err.message, "err")); }
  }); }

  async function buildHull() {
    const hmm = Number($("m3Hmm").value) || 100; S.hmm = hmm;
    const views = Object.entries(S.photos).map(([view, p]) => ({ view, ...alphaOf(p) }));
    if (!views.some((v) => v.view === "front" || v.view === "back")) throw new Error("Add at least the front (or back) photo.");
    const model = await carve(views, hmm);
    const file = new File([C.toSTL(model)], "from-photos.stl", { type: "model/stl" });
    await openFile(file, { open: false, snap: snapped() }); S.name = "from photos"; S.view = "edit"; render();
    setNote(`✓ Shape built from ${views.length} photo${views.length === 1 ? "" : "s"}: ${C.sizeLine(model)}. Fine-tune it with words, or download the STL.`, "ok");
  }
  /** How much of a top (or bottom) picture's outline, stretched over the box, lies inside the plan outline of the carve made from the other views (0..1, "contain"), and the plain overlap ("iou"). The front and side carve is an upper bound for the plan, so a true plan view of the same object sits (almost) wholly inside it (an oval top inside a rounded-square plan scores about 1) and is not tiny next to it. */
  function planOverlap(plan, tv, size) {
    const m = C.visualHull(plan.map((v) => ({ ...v })), size, 40), W = 60, H = 60, g = new Uint8Array(W * H);
    for (const part of m.parts) for (let t = 0; t < part.idx.length; t += 3) {
      const P = [0, 1, 2].map((k) => { const i = part.idx[t + k] * 3; return [(part.pos[i] + size.x / 2) / size.x * W, (part.pos[i + 2] + size.z / 2) / size.z * H]; });
      const x0 = Math.max(0, Math.floor(Math.min(P[0][0], P[1][0], P[2][0]))), x1 = Math.min(W - 1, Math.ceil(Math.max(P[0][0], P[1][0], P[2][0]))), y0 = Math.max(0, Math.floor(Math.min(P[0][1], P[1][1], P[2][1]))), y1 = Math.min(H - 1, Math.ceil(Math.max(P[0][1], P[1][1], P[2][1])));
      for (let y = y0; y <= y1; y++) for (let x = x0; x <= x1; x++) { const [a, b, c] = P, d = (b[1] - c[1]) * (a[0] - c[0]) + (c[0] - b[0]) * (a[1] - c[1]); if (Math.abs(d) < 1e-9) continue; const l1 = ((b[1] - c[1]) * (x + 0.5 - c[0]) + (c[0] - b[0]) * (y + 0.5 - c[1])) / d, l2 = ((c[1] - a[1]) * (x + 0.5 - c[0]) + (a[0] - c[0]) * (y + 0.5 - c[1])) / d; if (l1 >= -0.001 && l2 >= -0.001 && 1 - l1 - l2 >= -0.001) g[y * W + x] = 1; }
    }
    const mb = C.maskBox(tv.alpha, tv.w, tv.h); if (!mb) return { contain: 0, iou: 0 }; let i = 0, u = 0, pl = 0;
    for (let y = 0; y < H; y++) for (let x = 0; x < W; x++) { const px = Math.min(tv.w - 1, Math.floor(mb.x0 + (x + 0.5) / W * mb.w)), py = Math.min(tv.h - 1, Math.floor(mb.y0 + (y + 0.5) / H * mb.h)), on = tv.alpha[py * tv.w + px] > 127; if (on && g[y * W + x]) i++; if (on) u++; if (g[y * W + x]) pl++; }
    return { contain: u ? i / u : 0, iou: u + pl - i ? i / (u + pl - i) : 0 };
  }
  /** The silhouette carve: views = [{view, w, h, alpha}], hmm = the real height. Returns the carved model. */
  async function carve(views, hmm) {
    views = views.slice();
    const boxes = {}; for (const v of views) { const mb = C.maskBox(v.alpha, v.w, v.h); if (!mb) throw new Error(`The ${v.view} photo looks empty after cut-out.`); boxes[v.view] = mb; }
    // proportions from the silhouettes: height from front/side, width from front/top, depth from side/top
    const f = boxes.front || boxes.back, s = boxes.left || boxes.right, t = boxes.top || boxes.bottom;
    const pxPerMm = f.h / hmm; const x = f.w / pxPerMm; let z = s ? (s.w / s.h) * hmm : t ? (t.h / t.w) * x : x * 0.6;
    setNote("Carving the shape… (a few seconds)", "");
    await new Promise((r) => setTimeout(r, 30));
    // The carve stretches every picture over the box it implies (width from the front, depth from the side), so a slightly foreshortened top view is fitted automatically.
    // A top/bottom view is only left out if, once fitted, its outline does not even resemble the plan outline of the front-and-side carve (it is not a plan view of this object).
    const plan = views.filter((v) => v.view !== "top" && v.view !== "bottom"), tv = views.find((v) => v.view === "top" || v.view === "bottom");
    if (tv && plan.length >= 2) { const ov = planOverlap(plan, tv, { x, y: hmm, z }); S.planOverlap = ov.contain; S.planIou = ov.iou; if (ov.contain < 0.8 || ov.iou < 0.5) views = plan; } else S.planOverlap = null;
    // Round cross-sections: the front gives each height slice its width and the side its depth; the slice is filled with a superellipse inside that rectangle
    // (not the whole rectangle, which makes every carve a box with creases). How round: from the sheet's 45° pictures when there are any (a box fits n = 10, a ball n = 2); else 2.5.
    const hasF = views.some((v) => v.view === "front" || v.view === "back"), hasS = views.some((v) => v.view === "left" || v.view === "right"); let sec = null;
    if (hasF && hasS) { const angles = Object.values(S.extra || {}).map((p) => alphaOf(p)); const fit = C.fitSection(views.map((v) => ({ ...v })), { x, y: hmm, z }, angles); sec = fit.n; S.sectionN = fit.n; S.sectionIou = fit.iou; } else { S.sectionN = null; S.sectionIou = null; }
    const model = C.visualHull(views, { x, y: hmm, z }, 128, sec ? { section: sec } : {}); model._used = views.map((v) => v.view);
    for (const part of model.parts) C.taubin(part); // iron out the voxel staircase; the outline and size stay
    { const b = C.modelBox(model); if (b.size[1] > 0 && Math.abs(b.size[1] / hmm - 1) > 1e-4) { const k = hmm / b.size[1], y0 = b.min[1]; for (const part of model.parts) for (let i = 0; i < part.pos.length; i += 3) { part.pos[i] *= k; part.pos[i + 1] = y0 + (part.pos[i + 1] - y0) * k; part.pos[i + 2] *= k; } } } // the smoothing of the outline trims the very tips a little: bring the height back to exactly what was typed
    return model;
  }
  async function generateAI(opts = {}) {
    const auto = !!opts.auto; if (!hfTool("trellis").allowed) throw new Error(HF_OFF);
    const token = (auto ? opts.token : $("m3Hf").value || "").trim(); if (!/^hf_/.test(token)) throw new Error("Paste your Hugging Face token first (it starts with hf_).");
    try { localStorage.setItem(HF_KEY, token); } catch { /* ok */ }
    const side = $("m3Side"); const say = (m) => { S.genMsg = m; if (auto) opts.say(m); else renderPhotos(side); }; S.hfBusy = true; say("Uploading photos…");
    const base = App.workerUrl && App.workerUrl(); if (!base) throw new Error("Your personal Worker is not ready yet — sign out and in once, then try again.");
    const hf = async (path, init = {}) => fetch(base + "/v1/mesh/hf/" + path, { ...init, headers: { ...(App.authHeader ? await App.authHeader() : {}), ...(init.body && !(init.body instanceof FormData) ? { "Content-Type": "application/json" } : {}), "x-hf-token": token, ...(hfTool("trellis").custom ? { "x-hf-space": hfTool("trellis").custom } : {}) } });
    const entries = auto ? opts.pics : allPics();
    const files = [];
    for (const [v, p] of entries) { const blob = await new Promise((res) => p.canvas.toBlob(res, "image/png")); const fd = new FormData(); fd.append("files", blob, v + ".png"); const r = await hf("upload", { method: "POST", body: fd }); const j = await r.json(); if (!r.ok || !Array.isArray(j)) throw new Error("Upload to Hugging Face failed (" + r.status + "). Check the token."); files.push({ path: j[0], orig_name: v + ".png", mime_type: "image/png", size: blob.size, meta: { _type: "gradio.FileData" } }); }
    const call = async (fn, data) => {
      // Do NOT send a session_hash: on the TRELLIS Space (Gradio 5) that makes the result stream answer "404: Session not found" (proved live 24 Dec, same cause as Hunyuan).
      const r = await hf("call/" + fn, { method: "POST", body: JSON.stringify({ data }) }); const j = await r.json().catch(() => ({}));
      if (!r.ok || !j.event_id) throw new Error(`Hugging Face refused ${fn} (${r.status}): ${j.detail || j.message || "try again in a minute"}`);
      const s = await hf(`call/${fn}/${j.event_id}`); const txt = await s.text();
      const lines = txt.split("\n"); let ev = "", out = null;
      for (const ln of lines) { if (ln.startsWith("event:")) ev = ln.slice(6).trim(); else if (ln.startsWith("data:")) { const d = ln.slice(5).trim(); if (ev === "complete") { out = JSON.parse(d); } else if (ev === "error") throw new Error("Hugging Face error: " + (d && d !== "null" ? d.slice(0, 200) : "the Space is busy or out of free GPU time — try again later")); } }
      if (!out) throw new Error("No result from Hugging Face (" + fn + ").");
      return out;
    };
    await call("start_session", []);
    say("Preparing photos (background removal on the Space)…");
    let single = null, multi = [];
    if (files.length === 1) { single = (await call("preprocess_image", [files[0]]))[0]; }
    else { const g = await call("preprocess_images", [files.map((f) => ({ image: f, caption: null }))]); multi = g[0].map((x) => ({ image: x.image || x, caption: null })); }
    say("Generating the model (1–3 min; a queue on the free GPU adds waiting)…");
    const out = await call("generate_and_extract_glb", [single, multi, Math.floor(Math.random() * 1e6), 7.5, 12, 3.0, 12, "multidiffusion", 0.95, 1024]);
    const glb = out[2] || out[1]; const p = glb && (glb.path || glb.url || glb);
    if (!p) throw new Error("The Space returned no GLB.");
    say("Downloading the model…");
    const r = await hf("file=" + (typeof p === "string" && p.startsWith("http") ? new URL(p).pathname.replace(/^\/gradio_api\/file=/, "") : p));
    if (!r.ok) throw new Error("Could not download the GLB (" + r.status + ").");
    const buf = await r.arrayBuffer();
    S.hfBusy = false; S.genMsg = "";
    if (auto) return { file: new File([buf], "ai-from-photos.glb", { type: "model/gltf-binary" }), name: "AI from photos" };
    await openFile(new File([buf], "ai-from-photos.glb", { type: "model/gltf-binary" }), { open: false, snap: snapped() }); S.name = "AI from photos"; S.view = "edit"; render();
    setNote("✓ AI model ready. Type the real height (e.g. “the height is 120 mm”) so measurements are exact — AI guesses the shape, not the size.", "ok");
  }

  /** Tencent's Hunyuan3D-2mv on Hugging Face (free GPU time on the user's own token): builds the SHAPE from several views at once (front plus
   *  back / left / right), so it can show hollows (visor, face opening) that a silhouette carve cannot. Runs only from the automatic sheet step.
   *  It is a Gradio 4 Space, so the Worker is told to use the root paths (X-HF-Api: legacy). The result is lightened to about 200 000 triangles. */
  const HY_SPACE = "tencent-hunyuan3d-2mv.hf.space", HY_FACES = 200000;
  const hyViews = (pics) => { const get = (n) => (pics.find(([v]) => v === n) || [])[1]; const m = { front: get("front"), back: get("back"), left: get("left"), right: get("right") }; return m.front && (m.back || m.left || m.right) ? m : null; };
  async function generateHunyuanMV(opts) {
    if (!hfTool("hunyuan").allowed) throw new Error(HF_OFF);
    const token = String(opts.token || "").trim(); if (!/^hf_/.test(token)) throw new Error("Paste your Hugging Face token first (it starts with hf_).");
    const views = hyViews(opts.pics); if (!views) throw new Error("Hunyuan needs the front view and at least one more.");
    const base = App.workerUrl && App.workerUrl(); if (!base) throw new Error("Your personal Worker is not ready yet — sign out and in once, then try again.");
    const say = opts.say || (() => {});
    const hf = async (path, init = {}) => fetch(base + "/v1/mesh/hf/" + path, { ...init, headers: { ...(App.authHeader ? await App.authHeader() : {}), ...(init.body && !(init.body instanceof FormData) ? { "Content-Type": "application/json" } : {}), "x-hf-token": token, "x-hf-space": hfTool("hunyuan").space, "x-hf-api": "legacy" } });
    say("Uploading the views…");
    const up = {};
    for (const [v, p] of Object.entries(views)) {
      if (!p) { up[v] = null; continue; }
      const blob = await new Promise((res) => p.canvas.toBlob(res, "image/png")); const fd = new FormData(); fd.append("files", blob, v + ".png");
      const r = await hf("upload", { method: "POST", body: fd }); const j = await r.json().catch(() => null);
      if (!r.ok || !Array.isArray(j) || !j[0]) throw new Error("Upload to Hugging Face failed (" + r.status + "). Check the token.");
      up[v] = { path: j[0], orig_name: v + ".png", mime_type: "image/png", size: blob.size, meta: { _type: "gradio.FileData" } };
    }
    say("Building the shape from " + Object.keys(up).filter((v) => up[v]).join(", ") + " (the free GPU can queue; about a minute)…");
    // order = the Space's own: caption, image, front, back, left, right, steps, guidance, seed, octree resolution, remove background, chunks, random seed
    const data = [null, null, up.front, up.back, up.left, up.right, 30, 5, 1234, 256, true, 8000, false];
    // Do NOT send a session_hash here: this Gradio 4 Space then answers the result stream with "404: Session not found" (proved live 22 Dec).
    const r = await hf("call/shape_generation", { method: "POST", body: JSON.stringify({ data }) }); const j = await r.json().catch(() => ({}));
    if (!r.ok || !j.event_id) throw new Error(`Hugging Face refused the call (${r.status}): ${j.detail || j.message || "try again in a minute"}`);
    const txt = await (await hf("call/shape_generation/" + j.event_id)).text();
    let ev = "", out = null;
    for (const ln of txt.split("\n")) { if (ln.startsWith("event:")) ev = ln.slice(6).trim(); else if (ln.startsWith("data:")) { const d = ln.slice(5).trim(); if (ev === "complete") out = JSON.parse(d); else if (ev === "error") throw new Error("Hugging Face error: " + (d && d !== "null" ? d.slice(0, 200) : "the free GPU quota is used up for now — try again later")); } }
    if (!out) throw new Error("No result from Hugging Face.");
    let f = out[0]; if (f && typeof f === "object" && f.value !== undefined) f = f.value;
    const p = f && (f.path || f.url || f); if (!p || typeof p !== "string") throw new Error("The Space returned no shape.");
    say("Downloading the shape…");
    const fp = p.startsWith("http") ? new URL(p).pathname.replace(/^\/(gradio_api\/)?file=/, "") : p;
    const dl = await hf("file=" + fp, { method: "GET" }); if (!dl.ok) throw new Error("Could not download the shape (" + dl.status + ").");
    const file = new File([await dl.arrayBuffer()], "hunyuan3d-multiview.glb", { type: "model/gltf-binary" }); file.syokSimplify = HY_FACES;
    return { file, name: "Hunyuan3D multi-view", mnote: " (shape only, no colours; built from " + Object.keys(up).filter((v) => up[v]).join(", ") + ")" };
  }

  /** Tencent Hunyuan 3D with the user's OWN Tencent account (through their Worker: /v1/tencent/3d). */
  async function generateTencent(opts = {}) {
    const auto = !!opts.auto;
    const base = App.workerUrl && App.workerUrl(); if (!base) throw new Error("Your personal Worker is not ready yet — sign out and in once, then try again.");
    const side = $("m3Side"); const say = (m) => { S.tcMsg = m; if (auto) opts.say(m); else renderPhotos(side); };
    const tc = async (path, init = {}) => {
      const r = await fetch(base + "/v1/tencent/" + path, { ...init, headers: { ...(App.authHeader ? await App.authHeader() : {}), ...(init.body ? { "Content-Type": "application/json" } : {}) } });
      return r;
    };
    const jsonOf = async (r) => { const j = await r.json().catch(() => ({})); if (!r.ok) { const e = new Error(j.message || ("Tencent step failed (" + r.status + ").")); e.code = j.error; throw e; } return j; };
    const prompt = auto ? "" : ($("m3TcPrompt").value || "").trim(); if (!auto) S.tcPrompt = prompt;
    const mode = auto ? "rapid" : $("m3TcMode").value === "pro" ? "pro" : "rapid"; if (!auto) S.tcMode = mode;
    let imageBase64 = "";
    if (!prompt) {
      const p = auto ? opts.pics.find(([n]) => n === "front")?.[1] || opts.pics[0]?.[1] : S.photos.front || Object.values(S.photos)[0];
      if (!p) throw new Error("Type a short description, or add a photo first.");
      imageBase64 = p.canvas.toDataURL("image/png").split(",")[1];
    }
    S.tcBusy = true; say("Checking your Tencent account…");
    const st = await jsonOf(await tc("status")).catch((e) => { throw new Error(e.code === "not_found" ? "Your personal Worker is still updating (about 4 minutes after a new version). Sign in again and retry." : e.message); });
    if (!st.account) { if (window.SyokTencent && !auto) window.SyokTencent.open(); throw new Error("Connect your Tencent Cloud account first (the setup page just opened)."); }
    say("Sending to Tencent…");
    const sub = await jsonOf(await tc("3d", { method: "POST", body: JSON.stringify(imageBase64 ? { mode, imageBase64 } : { mode, prompt }) }));
    const t0 = Date.now();
    let files = null;
    for (;;) {
      await new Promise((res) => setTimeout(res, 4000));
      if (Date.now() - t0 > 12 * 60 * 1000) throw new Error("Tencent is taking longer than 12 minutes. Try again later (the free plan can queue).");
      const q = await jsonOf(await tc("3d/" + encodeURIComponent(sub.jobId) + "?mode=" + mode));
      if (q.status === "fail") throw new Error(q.error || "Tencent could not make this model.");
      if (q.status === "done") { files = q.files || []; break; }
      S.tcMsg = (q.status === "run" ? "Tencent is building your model…" : "Waiting in Tencent's queue…") + " (" + Math.round((Date.now() - t0) / 1000) + " s)"; if (auto) opts.say(S.tcMsg); else { const m = $("m3TcMsg"); if (m) m.textContent = S.tcMsg; }
    }
    const pick = files.find((f) => f.type === "GLB") || files.find((f) => f.type === "OBJ" && !/\.zip(\?|$)/i.test(f.url)) || files.find((f) => f.type === "STL");
    if (!pick) throw new Error("Tencent finished, but sent a format 3D Studio can't open yet (" + (files.map((f) => f.type).join(", ") || "none") + ").");
    say("Downloading the model…");
    const r = await tc("3d/file?u=" + encodeURIComponent(pick.url));
    if (!r.ok) throw new Error((await r.json().catch(() => ({}))).message || "Could not download the model (" + r.status + ").");
    const buf = await r.arrayBuffer();
    S.tcBusy = false; S.tcMsg = "";
    const ext = pick.type.toLowerCase();
    if (auto) return { file: new File([buf], "tencent-hunyuan." + ext, { type: ext === "glb" ? "model/gltf-binary" : "application/octet-stream" }), name: "Tencent Hunyuan 3D" };
    await openFile(new File([buf], "tencent-hunyuan." + ext, { type: ext === "glb" ? "model/gltf-binary" : "application/octet-stream" }), { open: false, snap: snapped() }); S.name = "Tencent Hunyuan 3D"; S.view = "edit"; render();
    setNote("✓ Tencent model ready. AI guesses the shape, not the size — type the real height (e.g. “the height is 120 mm”) so measurements are exact.", "ok");
  }

  // ---------------------------------------------------------------- Playground hooks
  const JOB = /\b(3d (model|file|print|object|shape)|\.(glb|gltf|obj|stl|ply)\b|edit (my|the|this) (3d|model|mesh)|(make|turn) .* (into|to) (a )?3d)\b/i;
  function looksLikeMeshJob(text) { return JOB.test(String(text || "")); }
  function chatIntro() { return "🧊 **3D Studio** opened. Drop in a GLB / OBJ / STL / PLY file (or photos), then type what to change — e.g. “make it 150 mm tall”, “lengthen the handle by 20 mm”, “colour the top red”. Sizes are exact millimetres; download as GLB or STL, or share it with your Team room."; }

  const api = () => ({ S, V, C, App, T: () => T, three, toGlb, setNote, render, renderSide, renderPhotos, renderShared, loadShared, rebuildScene, paintHud, frameModel, afterEdit, showingBefore, refuseInBefore, undoStep, redoStep, aiBarHtml, bindAi, openFile, download, share, runPrompt, readFile, esc, $ });
  window.SyokMesh3D = {
    api,
    init(bridge) { App = bridge || {}; },
    onOpen() { render(); S.sharedList = undefined; },
    openFile: (f) => openAny(f),
    takePicture: (f) => takePicture(f),
    openShared: (id) => { App.openSheet && App.openSheet(SHEET); render(); return openShared(id); },
    isMeshFile: (name) => MESH_EXT.test(String(name || "")),
    looksLikeMeshJob, chatIntro,
    _state: () => S,
  };
})();
