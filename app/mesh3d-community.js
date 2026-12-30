/*
 * Syok AI — 🧊 3D Studio: community work inside your own model.
 *   "Edit with words": "add a wooden boat" → the person's AI asks for it (find_shared) → Syok's gallery is searched → the best match is fetched, its
 *   fingerprint checked, placed as ONE undo step (add_shared), and the maker's credit goes with the project from then on.
 * Only a work that really is the thing is placed by itself; anything less is offered as a button. While the gallery is closed nothing here shows,
 * asks or changes anything, and the AI is told nothing about it.
 * The credit: every add_shared step carries { id, name, maker }. A saved project, a shared model and a downloaded GLB keep the list (mesh3d-share.js).
 * window.SyokMesh3DCommunity = { hint, resolve, place, find, uses, ... }
 */
(function (root) {
  "use strict";
  const C = root.SyokMesh3DCore || (typeof require === "function" && typeof module !== "undefined" ? require("./mesh3d-core.js") : null);
  if (!C || !C.registerOp) return;
  const OP = "add_shared", ASK = "find_shared", MAX_PARTS = 64, MAX_TRIS = 1000000, MAX_ASKS = 3, MAX_USES = 20;
  const ID = /^[a-z0-9]{20,40}$/, PICTURE = /^data:image\/(png|jpeg|webp);base64,[A-Za-z0-9+/=]+$/, LAYERS = ["normal", "mr", "emissive", "ao"];
  const clip = (v, n) => (typeof v === "string" ? v : "").replace(/[\p{C}\s]+/gu, " ").trim().slice(0, n).trim();
  /** Who made it, as every step and saved project keeps it. Null when it does not name a work. */
  const from = (x) => (x && typeof x.id === "string" && ID.test(x.id) ? { id: x.id, name: clip(x.name, 80) || "A shared model", maker: clip(x.maker && typeof x.maker === "object" ? x.maker.name : x.maker, 40) || "a maker" } : null);
  const creditLine = (x) => "“" + x.name + "” by " + x.maker + ", CC BY 4.0";

  // ------------------------------------------------------------------ parts <-> text that fits in an edit list
  const bytes = (a) => new Uint8Array(a.buffer, a.byteOffset, a.byteLength);
  function b64(u) { if (typeof Buffer !== "undefined") return Buffer.from(u).toString("base64"); let s = ""; for (let i = 0; i < u.length; i += 0x8000) s += String.fromCharCode.apply(null, u.subarray(i, i + 0x8000)); return btoa(s); }
  function unb64(t) { if (typeof Buffer !== "undefined") return Uint8Array.from(Buffer.from(String(t), "base64")); const s = atob(String(t)), u = new Uint8Array(s.length); for (let i = 0; i < s.length; i++) u[i] = s.charCodeAt(i); return u; }
  function pack(p) {
    const q = { name: p.name, color: C.rgbToHex(p.color), metal: p.metal, rough: p.rough, opacity: p.opacity === undefined ? 1 : p.opacity, pos: b64(bytes(p.pos)), idx: b64(bytes(p.idx || Uint32Array.from({ length: p.pos.length / 3 }, (_, i) => i))) };
    if (C.hasPictures(p) && p.uv.length === (p.pos.length / 3) * 2) {
      q.uv = b64(bytes(p.uv instanceof Float32Array ? p.uv : Float32Array.from(p.uv))); if (p.map) q.map = p.map;
      if (p.maps) { q.maps = {}; for (const k of LAYERS) if (p.maps[k]) q.maps[k] = p.maps[k]; }
    }
    for (const k of ["normalScale", "aoStrength", "mrMean", "emissive"]) if (p[k] !== undefined) q[k] = p[k];
    return q;
  }
  const number = (v) => typeof v === "number" && Number.isFinite(v), numbers = (v, n) => Array.isArray(v) && v.length === n && v.every(number);
  /** One packed part -> a part of the model; throws a sentence when it is not sound. */
  function unpack(q) {
    const bad = (why) => new Error("add_shared: " + why);
    if (!q || typeof q !== "object" || typeof q.name !== "string" || !q.name.trim() || typeof q.pos !== "string" || typeof q.idx !== "string") throw bad("every part needs a name, points and triangles");
    let p, i; try { p = unb64(q.pos); i = unb64(q.idx); } catch { throw bad("a part can not be read"); }
    if (!p.length || p.length % 12 || !i.length || i.length % 12) throw bad("a part is cut off");
    const pos = new Float32Array(p.buffer), idx = new Uint32Array(i.buffer), n = pos.length / 3;
    for (let k = 0; k < pos.length; k++) if (!Number.isFinite(pos[k])) throw bad("a part has a point that is not a number");
    for (let k = 0; k < idx.length; k++) if (idx[k] >= n) throw bad("a part has a triangle that points outside its points");
    const out = C.newPart(q.name.trim().slice(0, 40), pos, idx, (C.hexToRgb(q.color) || [0.75, 0.75, 0.78]).slice());
    for (const k of ["metal", "rough", "opacity"]) if (number(q[k])) out[k] = Math.min(1, Math.max(0, q[k]));
    if (typeof q.uv === "string") {
      const u = unb64(q.uv); if (u.length !== n * 8) throw bad("a picture does not fit its part"); out.uv = new Float32Array(u.buffer);
      if (q.map !== undefined) { if (!PICTURE.test(q.map)) throw bad("a picture can not be read"); out.map = q.map; }
      if (q.maps && typeof q.maps === "object") { const m = {}; for (const k of LAYERS) if (q.maps[k] !== undefined) { if (!PICTURE.test(q.maps[k])) throw bad("a picture can not be read"); m[k] = q.maps[k]; } if (Object.keys(m).length) out.maps = m; }
      for (const k of ["normalScale", "aoStrength"]) if (number(q[k])) out[k] = q[k];
      if (numbers(q.mrMean, 2)) out.mrMean = q.mrMean.slice(); if (numbers(q.emissive, 3)) out.emissive = q.emissive.slice();
    }
    return out;
  }
  const opened = new WeakMap(); // a step's list -> its parts, so that checking, doing and doing again read it once
  function partsOf(list) {
    if (!Array.isArray(list) || !list.length) throw new Error("add_shared.parts must be a list with at least one part");
    let got = opened.get(list); if (got) return got;
    if (list.length > MAX_PARTS) throw new Error("add_shared: too many parts (at most " + MAX_PARTS + ")");
    got = list.map(unpack); if (got.reduce((n, p) => n + p.idx.length / 3, 0) > MAX_TRIS) throw new Error("add_shared: too many triangles");
    opened.set(list, got); return got;
  }
  C.registerOp(OP, { hidden: true, doc: "INTERNAL (written when a shared model is placed, not for AI use; never write it).", args: { from: "object!", parts: "array!", name: "string", x: "number", y: "number", z: "number" } }, (m, op) => {
    const made = partsOf(op.parts).map(C.clonePart), box = C.modelBox({ parts: made }), cur = C.modelBox(m);
    // like every library shape: the bottom centre goes to x / y / z; without them on the floor, beside the model
    const at = [number(op.x) ? op.x : cur ? cur.max[0] + box.size[0] / 2 + Math.max(5, box.size[0] * 0.1) : 0, number(op.y) ? op.y : cur ? cur.min[1] : 0, number(op.z) ? op.z : cur ? cur.center[2] : 0], d = [at[0] - box.center[0], at[1] - box.min[1], at[2] - box.center[2]];
    for (const p of made) {
      for (let i = 0; i < p.pos.length; i += 3) { p.pos[i] += d[0]; p.pos[i + 1] += d[1]; p.pos[i + 2] += d[2]; }
      const base = p.name; let n = 1; while (m.parts.some((q) => C.sameName(q.name) === C.sameName(p.name))) p.name = base.slice(0, 36) + " " + ++n; m.parts.push(p);
    }
    return m;
  }, false);
  C.EXTRA_CHECK[OP] = (op) => { if (!from(op.from)) return "add_shared.from must name the shared model"; try { partsOf(op.parts); } catch (e) { return e.message; } return null; };

  /**
   * The step that places `model` (a shared work that was read). want: { name, height_mm, x, y, z, turn }. scene = the model on screen.
   * Size: the height that was asked for; else its own size when that suits the scene; else half as big as the scene.
   */
  function stepFor(model, card, want, scene) {
    const w = want || {}, who = from(card), box = C.modelBox(model); if (!who || !box) throw new Error("That shared model is empty, so it was not added.");
    if (model.parts.length > MAX_PARTS) throw new Error("“" + who.name + "” has too many parts (" + model.parts.length + ") to add to another model. Open it by itself from the gallery.");
    const own = Math.max(...box.size), cur = scene && C.modelBox(scene), big = cur ? Math.max(...cur.size) : 0; let k = 1;
    if (number(w.height_mm) && w.height_mm > 0 && box.size[1] > 1e-6) k = Math.min(100000, Math.max(0.1, w.height_mm)) / box.size[1];
    else if (big > 0 && own > 0 && (own > big * 2 || own < big * 0.1)) k = (big * 0.5) / own;
    const a = ((number(w.turn) ? w.turn : 0) * Math.PI) / 180, cos = Math.cos(a), sin = Math.sin(a), label = clip(w.name, 30) || who.name.replace(/[^\p{L}\p{M}\p{N} ]+/gu, " ").replace(/ +/g, " ").trim().slice(0, 30).trim() || "shared model", many = model.parts.length > 1;
    const parts = model.parts.map((p, i) => {
      const q = C.clonePart(p); for (let j = 0; j < q.pos.length; j += 3) { const x = (q.pos[j] - box.center[0]) * k, y = (q.pos[j + 1] - box.min[1]) * k, z = (q.pos[j + 2] - box.center[2]) * k; q.pos[j] = x * cos + z * sin; q.pos[j + 1] = y; q.pos[j + 2] = z * cos - x * sin; }
      q.name = many ? (label + " " + (i + 1)).slice(0, 40) : label; return pack(q);
    });
    const op = { op: OP, name: label, from: who, parts }; for (const c of ["x", "y", "z"]) if (number(w[c])) op[c] = w[c];
    // Told only how high ("on the table" often comes as just y): over the middle of the scene, never floating beside it.
    if (cur && number(op.y) && op.y > cur.min[1] + 1e-6) { if (!number(op.x)) op.x = cur.center[0]; if (!number(op.z)) op.z = cur.center[2]; }
    return { op, height: box.size[1] * k, scaled: Math.abs(k - 1) > 1e-6 };
  }
  /** The shared works in a list of steps, each once, in order. */
  const inSteps = (ops) => { const out = new Map(); for (const o of ops || []) if (o && o.op === OP) { const f = from(o.from); if (f && !out.has(f.id)) out.set(f.id, f); } return [...out.values()]; };
  const list = (v) => { const out = new Map(); for (const x of Array.isArray(v) ? v : []) { const f = from(x); if (f && !out.has(f.id)) out.set(f.id, f); } return [...out.values()]; };

  // ------------------------------------------------------------------ what the AI is told, only while the gallery may be used
  const HINT = `
There is also a library of finished 3D models that other people shared. To ADD a thing that is more than a simple shape and that no operation above makes (a boat, a cat, a lamp, a tree), or whenever the user says shared or community, use the operation {"op":"${ASK}","want":"wooden boat","also":["ship","sailing boat"],"name":"boat","height_mm":120,"x":0,"y":0,"z":60}. want = one to four ENGLISH words with the thing itself last; also = up to 4 other English names for the same thing; name = the name its part gets, which later operations may use; height_mm, x, y, z (its bottom centre) and turn (degrees) are optional: give them only when the user says where or how big, or when it must stand on another part (then y = the top of that part). At most ${MAX_ASKS} of them. It only adds; it never replaces the model.`;

  const pure = { OP, ASK, HINT, pack, unpack, stepFor, inSteps, list, from, creditLine, MAX_USES };
  if (typeof module !== "undefined" && module.exports) module.exports = pure;
  if (typeof document === "undefined") { root.SyokMesh3DCommunity = pure; return; }

  // ================================================================== in the page
  const api = () => (root.SyokMesh3D && root.SyokMesh3D.api ? root.SyokMesh3D.api() : null), G = () => root.SyokMesh3DGallery;
  const on = () => !!(G() && G().allowed && G().allowed());
  const st = { offers: null, busy: false }, models = new Map(); // the last few works that were read, so that swapping one back asks for nothing
  const hint = () => (on() ? HINT : "");

  /** The works that fit the words, best first: [{ ...card, match }]. */
  async function find(want, also) {
    const q = clip(want, 60); if (!q || !on()) return [];
    const j = await G().json("/find?q=" + encodeURIComponent(q) + (Array.isArray(also) ? also : []).map((x) => clip(x, 60)).filter(Boolean).slice(0, 4).map((x) => "&or=" + encodeURIComponent(x)).join(""));
    return (Array.isArray(j.items) ? j.items : []).filter((c) => c && ID.test(c.id || ""));
  }
  async function read(card) {
    let m = models.get(card.id); if (m) return m;
    const a = api(), buf = await G().fetchFile(card); m = await a.readFile(new File([buf], "shared.glb", { type: "model/gltf-binary" }));
    if (m.parts.reduce((n, p) => n + (p.idx ? p.idx.length / 3 : p.pos.length / 9), 0) > MAX_TRIS) throw new Error("That shared model has too many triangles to add to another model.");
    models.set(card.id, m); while (models.size > 3) models.delete(models.keys().next().value); return m;
  }
  const count = (id) => { if (G().signedIn()) G().post("/m/" + id + "/use").catch(() => {}); }; // the maker sees "used by"; nothing here waits for it

  /**
   * The AI's answer, with every "find_shared" turned into a finished step. Returns { ops, say, added, missed }: `missed` are sentences about things
   * nobody shared. Steps that needed a missing thing are left out by the normal check that follows.
   */
  async function resolve(parsed, scene, say) {
    if (!parsed || !Array.isArray(parsed.ops)) return parsed;
    parsed.ops = parsed.ops.filter((o) => !o || o.op !== OP); // only this file writes that step: an AI can not make up a work or a maker
    if (!parsed.ops.some((o) => o && o.op === ASK)) return parsed;
    st.offers = null; const ops = [], added = [], missed = []; let offers = null, asked = 0;
    for (const o of parsed.ops) {
      if (!o || o.op !== ASK) { ops.push(o); continue; }
      const want = clip(o.want || o.query || o.name, 60); if (!want || !on()) continue;
      if (++asked > MAX_ASKS) { missed.push("Only " + MAX_ASKS + " shared models can be added at once."); break; }
      say("Looking for “" + want + "” in the community…");
      const got = await find(want, o.also), best = got.find((c) => c.match === "good"), rest = got.filter((c) => c !== best).slice(0, 3), place = { name: o.name, height_mm: o.height_mm, x: o.x, y: o.y, z: o.z, turn: o.turn };
      if (!best) { missed.push("Nobody has shared “" + want + "” yet." + (rest.length ? " The closest are below." : " You can make one: Generate, Start with words.")); if (rest.length && !offers) offers = { want, cards: rest, place, op: null }; continue; }
      say("Fetching “" + clip(best.name, 60) + "” by " + clip(best.maker && best.maker.name, 40) + "…");
      const s = stepFor(await read(best), best, place, scene); ops.push(s.op); added.push(s.op.from);
      if (!offers || !offers.op) offers = rest.some((c) => c.match === "good") ? { want, cards: rest.filter((c) => c.match === "good"), place, op: s.op } : offers;
    }
    st.next = offers; return { ops, say: parsed.say, added, missed };
  }
  /** After the steps were really done: count the use, and show what else there is. */
  function placed(added) { kept(api().S.hist, added || []); for (const f of added || []) count(f.id); st.offers = st.next || null; st.next = null; }
  const thanks = (added) => added.map((f) => "Added " + creditLine(f) + ".").join(" ") + (added.length === 1 ? " Its credit stays with your project." : " Their credits stay with your project.");

  const newest = (h, op) => h.ops[h.ops.length - 1] === op && h.groups[h.groups.length - 1] === 1;
  /** Places one work (a button). `swap` = the step it takes the place of, when that is still the newest one. */
  async function place(card, want, swap) {
    const a = api(); if (!a || !a.S.hist || st.busy || a.S.busy) return false; if (a.refuseInBefore && a.refuseInBefore()) return false;
    const h = a.S.hist, name = clip(card.name, 60); st.busy = true; a.setNote("Fetching “" + name + "”…", ""); paint();
    try {
      const model = await read(card); if (a.S.hist !== h) throw new Error("Another model was opened meanwhile, so nothing was added.");
      const again = !!swap && newest(h, swap); let s;
      if (again) h.undo();
      try { s = stepFor(model, card, want, h.model); h.apply([s.op]); } catch (e) { if (again) h.redo(); throw e; }
      a.S.ai = null; st.offers = null; kept(h, [s.op.from]);
      a.afterEdit(""); count(card.id); a.setNote("✓ " + thanks([s.op.from]) + " Undo takes it back.", "ok"); return true;
    } catch (e) { a.setNote(e.message, "err"); return false; } finally { st.busy = false; paint(); }
  }

  // A work the person says is not in the model any more (they deleted that part): no credit for it. Adding it again brings the credit back.
  const gone = new WeakMap();
  function kept(h, added) { const g = gone.get(h.base); if (g) for (const f of added) g.delete(f.id); }
  function drop(id) { const h = api().S.hist; if (!h) return; if (!gone.has(h.base)) gone.set(h.base, new Set()); gone.get(h.base).add(id); paint(); }
  /** The works inside the project on screen: those it started with (kept by mesh3d-share.js) and those added since. */
  function uses(S) { const h = (S || api().S).hist, Sh = root.SyokMesh3DShare; if (!h) return []; const g = gone.get(h.base); return list([...(Sh && Sh.baseUses ? Sh.baseUses(h.base) : []), ...inSteps(h.ops)]).filter((x) => !g || !g.has(x.id)); }

  // ------------------------------------------------------------------ the small box under "Edit with words"
  function el(tag, props, ...kids) { const n = document.createElement(tag); for (const [k, v] of Object.entries(props || {})) { if (v === undefined || v === null || v === false) continue; if (k === "text") n.textContent = v; else if (k === "click") n.addEventListener("click", v); else n.setAttribute(k, v === true ? "" : v); } for (const c of kids) if (c) n.append(c); return n; }
  const css = `.m3c{display:flex;flex-direction:column;gap:6px;margin-top:8px;font-size:12.5px}.m3c p{margin:0}.m3c .r{display:flex;gap:6px;flex-wrap:wrap}.m3c button{font:inherit;font-size:12px;color:inherit;background:var(--bl-line-2,#4a4a4a);border:0;border-radius:6px;padding:0 0 4px;width:92px;cursor:pointer;overflow:hidden;text-align:left}.m3c button:disabled{opacity:.5;cursor:default}.m3c button:focus-visible{outline:2px solid #c4b5fd;outline-offset:2px}
.m3c button.t{width:auto;padding:4px 10px}.m3c .pic{display:block;width:92px;height:80px;background:#3a3a3a}.m3c .pic img{width:100%;height:100%;object-fit:contain;display:block}.m3c b,.m3c small{display:block;padding:0 6px;white-space:nowrap;overflow:hidden;text-overflow:ellipsis;font-weight:400}.m3c small{opacity:.75}`;
  function thumb(card) { const img = el("img", { alt: "" }), box = el("span", { class: "pic" }, img); G().picture(typeof card.picture === "string" ? card.picture : "", img, box); return box; }
  function choice(card, press, off) { const who = clip(card.maker && card.maker.name, 40); return el("button", { type: "button", "data-shared": card.id, "aria-label": clip(card.name, 60) + " by " + who, disabled: off, click: press }, thumb(card), el("b", { text: clip(card.name, 60) }), el("small", { text: "by " + who })); }
  /** Draws into #m3Shared. mesh3d-pro.js calls it whenever the panel is drawn again. */
  function paint() {
    const at = document.getElementById("m3Shared"), a = api(); if (!at || !a || !a.S.hist) return; at.textContent = "";
    const o = st.offers, inside = uses(a.S); if (!on() || (!o && !inside.length)) return;
    if (!document.getElementById("m3cCss")) document.head.append(el("style", { id: "m3cCss", text: css }));
    const box = el("div", { class: "m3c" });
    if (o) box.append(el("p", { text: o.op && newest(a.S.hist, o.op) ? "Rather another one? Press it to swap." : o.op ? "Others that fit. Press one to add it too." : "Closest to “" + o.want + "”. Press one to add it." }), el("div", { class: "r", id: "m3cOffers" }, ...o.cards.map((c) => choice(c, () => place(c, o.place, o.op), st.busy || a.S.busy))));
    if (inside.length) {
      const text = inside.map(creditLine).join("; ") + ".", copy = el("button", { type: "button", id: "m3cCopy", class: "t", text: "Copy the credits", click: async () => { try { await navigator.clipboard.writeText(text); a.setNote("Credits copied. Paste them where you show or publish your model.", "ok"); } catch { a.setNote("Your browser did not allow copying. The credits: " + text, ""); } } });
      box.append(el("p", { id: "m3cUses", text: "Shared models inside: " + text }), el("div", { class: "r" }, copy));
    }
    at.append(box);
  }
  root.SyokMesh3DCommunity = Object.assign({}, pure, { on, hint, find, resolve, placed, thanks, place, uses, drop, paint, choice, _st: st });
})(typeof window !== "undefined" ? window : globalThis);
