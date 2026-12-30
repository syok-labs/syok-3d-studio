/*
 * Syok AI — 🧊 3D Studio: "Start with words". One small window for somebody who only wants to say what they want.
 *   words → two free pictures → the person taps one → "Make it 3D" → the model opens in the Studio.
 * Pictures: the person's own Syok address, /v1/media with freeOnly (a paid key is never tried; the page asks first that the address keeps that promise).
 * 3D, free: Microsoft's own TRELLIS.2 page on Hugging Face (MIT) with the person's own free token. It is asked directly, because only its queue
 *   says the place in line and the real reason when it refuses (for example that today's free runs are used up).
 * 3D, own engine: the picture is handed to the Syok 3D engine panel, which shows the most it can cost first. Nothing here can spend.
 * Ready now: while the drawing runs, the community is asked too. Work other people shared that really fits is offered above the pictures: one press
 *   opens it, no making and no waiting. Not while joining a theme (that needs a work of one's own).
 * window.SyokMesh3DWords = { open({ theme }), close() }
 */
(function (root) {
  "use strict";
  const HF_KEY = "syok.hfToken", HOST = "https://microsoft-trellis-2.hf.space", API = HOST + "/gradio_api", MAX = 300, STOPPED = "stopped";
  const clean = (v) => String(v == null ? "" : v).replace(/[\p{C}\s]+/gu, " ").trim().slice(0, MAX);
  /** What the picture maker is told: one whole object on white is what turns into good 3D. */
  const ask = (words, n) => `One single object: ${clean(words).replace(/[.\s]+$/, "")}. ${n ? "Another design of it. " : ""}The whole object is visible, centred, seen slightly from the front left, on a plain white background. Soft even light, no shadow, no text, no other objects. 3D model render.`;
  /** Words in another script are put into English first: the free picture maker reads little else. */
  const foreign = (w) => /[^\p{Script=Latin}\p{Script=Common}\p{Script=Inherited}]/u.test(w);
  /** One line of the Space's event stream -> what it means here. */
  function event(m) {
    if (!m || typeof m !== "object") return null;
    if (m.msg === "estimation") return { wait: Math.max(0, Number(m.rank) || 0) };
    if (m.msg === "process_starts") return { started: true };
    if (m.msg === "process_completed") {
      if (m.success !== false && m.output && Array.isArray(m.output.data)) return { data: m.output.data };
      const why = String((m.output && m.output.error) || "");
      if (/quota|runs limit/i.test(why + (m.title || ""))) return { error: "Your free runs on Hugging Face are used up for now. They come back within a day. Your picture is kept here until you close this page.", code: "quota" };
      return { error: "Microsoft's page could not make this one" + (why ? " (" + why.slice(0, 160) + ")" : "") + ". Try again, or try another picture.", code: "failed" };
    }
    if (m.msg === "unexpected_error" || m.msg === "server_stopped") return { error: "Microsoft's page stopped answering. Try again in a few minutes.", code: "failed" };
    return null;
  }
  const title = (w) => { const s = clean(w).replace(/^(please\s+)?(make|create|build|draw)\s+(me\s+)?/i, "").replace(/^(a|an|the)\s+/i, "").replace(/[.!?]+$/, ""); return s ? (s[0].toUpperCase() + s.slice(1)).slice(0, 60).trim() : "My model"; };
  const pure = { ask, clean, foreign, event, title };
  if (typeof module !== "undefined" && module.exports) module.exports = pure;
  if (typeof document === "undefined") return;

  const api = () => (root.SyokMesh3D && root.SyokMesh3D.api ? root.SyokMesh3D.api() : null);
  const $ = (id) => document.getElementById(id);
  const st = { theme: null, words: "", made: "", pics: [], pick: -1, found: [], busy: "", say: "", bad: false, code: "", done: "", ctl: null, turn: 0 };
  let box = null;
  const css = `.m3w{border:1px solid #3a3a3a;border-radius:14px;background:#242424;color:#e8e8e8;padding:0;width:min(560px,calc(100vw - 20px));max-height:calc(100dvh - 20px);font-size:13px;line-height:1.5}
.m3w::backdrop{background:rgba(0,0,0,.6)}.m3w [hidden]{display:none!important}.m3w .in{padding:16px;display:flex;flex-direction:column;gap:12px}.m3w h2{font-size:16px;margin:0;flex:1;font-weight:650}.m3w p{margin:0}.m3w .top{display:flex;gap:8px;align-items:flex-start}
.m3w .theme{border:1px solid #7C3AED;border-radius:10px;padding:10px 12px;background:#2d2540}.m3w .theme b{font-size:15px;display:block}.m3w .dim{color:#b4b4b4;font-size:12.5px}
.m3w textarea{width:100%;box-sizing:border-box;min-height:64px;resize:vertical;font:inherit;font-size:13.5px;color:inherit;background:#1a1a1a;border:1px solid #4a4a4a;border-radius:10px;padding:8px 10px}
.m3w button,.m3w a.b{font:inherit;min-height:34px;border-radius:9px;border:1px solid #4a4a4a;background:#333;color:inherit;padding:5px 12px;cursor:pointer;text-decoration:none;display:inline-flex;align-items:center;box-sizing:border-box}.m3w button.go,.m3w a.go{background:#7C3AED;border-color:#7C3AED;color:#fff;font-weight:600}.m3w button:disabled{opacity:.5;cursor:default}
.m3w :focus-visible{outline:2px solid #c4b5fd;outline-offset:2px}.m3w .row{display:flex;gap:8px;flex-wrap:wrap;align-items:center}.m3w .pics{display:grid;grid-template-columns:1fr 1fr;gap:10px}
.m3w .pics button{padding:0;overflow:hidden;aspect-ratio:1;border-width:2px;background:#fff;position:relative;display:block}.m3w .pics img{width:100%;height:100%;object-fit:contain;display:block}.m3w .pics button[aria-pressed=true]{border-color:#a78bfa;box-shadow:0 0 0 2px #7C3AED}.m3w .pics span{position:absolute;left:6px;bottom:6px;background:#7C3AED;color:#fff;border-radius:6px;padding:1px 7px;font-size:12px}
.m3w .found{display:flex;gap:8px;flex-wrap:wrap}.m3w .found button{display:block;width:120px;padding:0 0 6px;overflow:hidden;text-align:left}.m3w .found .pic{display:block;height:96px;background:#3a3a3a}.m3w .found img{width:100%;height:100%;object-fit:contain;display:block}.m3w .found b,.m3w .found small{display:block;padding:0 8px;white-space:nowrap;overflow:hidden;text-overflow:ellipsis}
.m3w .way{border:1px solid #3f3f3f;border-radius:10px;padding:10px 12px;display:flex;flex-direction:column;gap:6px;align-items:flex-start}.m3w .err{color:#fda4af}.m3w .ok{color:#86efac}.m3w progress{width:100%;height:6px;accent-color:#7C3AED}.m3w .x{min-width:34px;justify-content:center;padding:0}`;
  function el(tag, props, ...kids) {
    const n = document.createElement(tag);
    for (const [k, v] of Object.entries(props || {})) { if (v === undefined || v === null || v === false) continue; if (k === "text") n.textContent = v; else if (k === "click") n.addEventListener("click", v); else if (k === "class") n.className = v; else n.setAttribute(k, v === true ? "" : v); }
    for (const c of kids) if (c) n.append(c);
    return n;
  }
  const button = (text, click, o) => el("button", Object.assign({ type: "button", text, click }, o));
  const fail = (text, code) => Object.assign(new Error(text), { code: code || "" });
  const signedIn = () => { try { const b = root.SyokStudioBridge; if (b && b.signedIn) return !!b.signedIn(); } catch { /* ok */ } const a = api(); return !!(a && a.App.workerUrl && a.App.workerUrl()); };
  const signInUrl = () => { try { const b = root.SyokStudioBridge; if (b && b.signInUrl) return b.signInUrl(location.pathname + location.search); } catch { /* ok */ } return "/app/"; };
  const token = () => { try { const t = (localStorage.getItem(HF_KEY) || "").trim(); return /^hf_[A-Za-z0-9]{10,}$/.test(t) ? t : ""; } catch { return ""; } };
  const freeOn = () => { const s = root.SyokMesh3DSettings; return !s || !s.freeSpacesOn || s.freeSpacesOn(); };

  /** One step at a time; an error becomes a sentence. A step that was stopped says nothing. */
  async function step(name, say, fn) {
    if (st.busy) return; const my = ++st.turn; st.ctl = new AbortController(); Object.assign(st, { busy: name, say, bad: false, code: "", done: "" }); paint();
    try { await fn(st.ctl.signal, (t) => { if (my === st.turn) { st.say = t; const m = $("m3wMsg"); if (m) m.textContent = t; } }); }
    catch (e) { if (my === st.turn) { const gone = e.name === "AbortError" || e.message === STOPPED; st.say = gone ? (name === "make" ? "Stopped. If it had already started, it may still count as one of today's free runs." : "Stopped.") : e.message; st.bad = !gone; st.code = e.code || ""; } }
    finally { if (my === st.turn) { st.busy = ""; paint(); } }
  }
  const stop = () => { if (st.ctl) st.ctl.abort(); };

  // ---------------------------------------------------------------- words → pictures
  async function own(path, init, signal) {
    const App = api().App, b = root.SyokStudioBridge; if (b && b.ready) await b.ready(); // the address is learned once, shortly after the page opens
    const base = App.workerUrl && App.workerUrl(); if (!base) throw fail("Your own Syok address is not ready yet. Sign out of Syok AI and in again once, then try again.", "signed_out");
    let r; try { r = await fetch(base + path, Object.assign({ signal }, init, { headers: Object.assign({}, App.authHeader ? await App.authHeader() : {}, init && init.body ? { "Content-Type": "application/json" } : {}, (init && init.headers) || {}) })); } catch (e) { if (e.name === "AbortError") throw e; throw fail("No answer. Check your connection and try again."); }
    const j = await r.json().catch(() => ({}));
    if (r.status === 401) throw fail("Your sign-in ran out. Sign in again.", "signed_out");
    if (!r.ok) throw fail(String(j.message || "The picture maker did not answer (" + r.status + "). Try again.").slice(0, 300), r.status === 404 ? "old" : String(j.error || ""));
    return j;
  }
  async function toCanvas(url) {
    let blob; try { blob = await (await fetch(url)).blob(); } catch { throw fail("The picture could not be loaded. Draw again."); }
    let bmp; try { bmp = await createImageBitmap(blob); } catch { throw fail("The picture could not be read. Draw again."); }
    const k = Math.min(1, 1024 / Math.max(bmp.width, bmp.height)), c = document.createElement("canvas"); c.width = Math.max(1, Math.round(bmp.width * k)); c.height = Math.max(1, Math.round(bmp.height * k)); c.getContext("2d").drawImage(bmp, 0, 0, c.width, c.height); bmp.close();
    return { canvas: c, url: c.toDataURL("image/png") };
  }
  let promise = null; // this address keeps the "free only" promise (asked once a visit)
  const draw = () => {
    const words = clean(st.words); if (words.length < 3) { st.say = "Type what you want first. A few words are enough."; st.bad = true; paint(); $("m3wText").focus(); return; }
    return step("draw", "Drawing two pictures… (about 5 seconds)", async (signal, note) => {
      const Com = root.SyokMesh3DCommunity, my = st.turn; st.found = []; // (a slow or silent answer never holds up the pictures)
      const ready = (w) => { if (!st.theme && Com && Com.find) Com.find(w).then((l) => { if (signal.aborted || my !== st.turn) return; const good = l.filter((c) => c.match === "good").slice(0, 3); if (good.length) { st.found = good; paint(); } }).catch(() => {}); };
      ready(words);
      if (!promise) { let j; try { j = await own("/v1/keys/free-only", {}, signal); } catch (e) { throw e.code === "old" ? fail("Your Syok address is still updating (about 4 minutes after a new version). Try again shortly.") : e; } if (!j.pictures) throw fail("Drawing pictures needs a Syok plan or the free trial (Menu, Account, Plan and billing)."); promise = { chat: j.chat === true }; }
      let say = words;
      // Other scripts are put into English by one of the person's FREE AIs only, and only when the address promised that too. Without one, the words go as they are.
      if (promise.chat && foreign(words)) { note("Reading your words…"); try { const t = await own("/v1/chat", { method: "POST", headers: { "X-Syok-Mode": "free", "X-Syok-Ceiling": "free", "X-Syok-Skills": "off" }, body: JSON.stringify({ bare: true, privateChat: true, temperature: 0.2, messages: [{ role: "user", content: "Translate this short description of an object into English. Answer with the English words only, nothing else.\n\n" + words }] }) }, signal); const en = clean(t.text); if (en && !foreign(en)) say = en; } catch (e) { if (e.name === "AbortError") throw e; } note("Drawing two pictures… (about 5 seconds)"); }
      if (foreign(words) && !foreign(say)) ready(say);
      const one = async (n) => toCanvas((await own("/v1/media", { method: "POST", body: JSON.stringify({ kind: "image", freeOnly: true, maker: "builtin", raw: true, aspect: "1:1", prompt: ask(say, n) }) }, signal)).url);
      const got = await Promise.allSettled([one(0), one(1)]), pics = got.filter((x) => x.status === "fulfilled").map((x) => x.value);
      if (signal.aborted) throw fail(STOPPED); if (!pics.length) throw got[0].reason;
      st.pics = pics; st.pick = pics.length === 1 ? 0 : -1; st.made = words; st.say = pics.length === 1 ? "Like it? Make it 3D, or draw again." : "Tap the one you like.";
    });
  };

  // ---------------------------------------------------------------- picture → 3D, free
  async function hf(path, init, signal, t) {
    let r; try { r = await fetch(path[0] === "/" ? API + path : path, Object.assign({ signal, redirect: "error" }, init, { headers: Object.assign({ Authorization: "Bearer " + t }, init && typeof init.body === "string" ? { "Content-Type": "application/json" } : {}) })); } catch (e) { if (e.name === "AbortError") throw e; throw fail("Microsoft's page on Hugging Face did not answer. Try again in a few minutes."); }
    if (r.status === 401 || r.status === 403) throw fail("Hugging Face did not accept your token. Get a new one.", "token");
    if (!r.ok) throw fail("Microsoft's page on Hugging Face is not available right now (" + r.status + "). Try again in a few minutes.");
    return r;
  }
  const readJson = async (r) => { try { return await r.json(); } catch (e) { if (e.name === "AbortError") throw e; throw fail("Microsoft's page on Hugging Face gave an answer that could not be read. Try again in a few minutes."); } };
  /** Runs one of the page's named steps in its queue and follows it to the end. */
  async function queue(fns, name, data, session, signal, t, say) {
    const j = await readJson(await hf("/queue/join", { method: "POST", body: JSON.stringify({ data, fn_index: fns[name], session_hash: session }) }, signal, t));
    const rd = (await hf("/queue/data?session_hash=" + session, {}, signal, t)).body.getReader(), dec = new TextDecoder(); let buf = "";
    try {
      for (;;) {
        const { done, value } = await rd.read().catch((e) => { if (e.name === "AbortError") throw e; return { done: true }; }); if (done) throw fail("The connection was cut. Try again.");
        buf += dec.decode(value, { stream: true }); let i;
        while ((i = buf.indexOf("\n")) >= 0) {
          const ln = buf.slice(0, i).trim(); buf = buf.slice(i + 1); if (!ln.startsWith("data:")) continue;
          let m; try { m = JSON.parse(ln.slice(5)); } catch { continue; } if (m.event_id && j.event_id && m.event_id !== j.event_id) continue;
          const e = event(m); if (!e) continue; if (e.error) throw fail(e.error, e.code); if (e.data) return e.data;
          if (say) say(e.started ? "Making your 3D model… (1 to 3 minutes)" : e.wait ? "Waiting in line: " + e.wait + " before you…" : "Starting…");
        }
      }
    } finally { rd.cancel().catch(() => {}); }
  }
  const file = (path) => ({ path, meta: { _type: "gradio.FileData" } });
  /** The project on screen is saved before a new model takes its place. */
  async function room() {
    const a = api(), Save = root.SyokMesh3DSave; if (!a.S.hist) return true;
    return !!(Save && (await Save.flush())) || root.confirm("What is on screen could not be saved just now. Open the new model anyway and lose the unsaved changes?");
  }
  const free = () => step("make", "Sending your picture…", async (signal, say) => {
    const a = api(), t = token(), p = st.pics[st.pick], name = title(st.made); if (!p) throw fail("Tap a picture first.");
    const fns = {}; for (const d of (await (await hf(HOST + "/config", {}, signal, t)).json().catch(() => ({}))).dependencies || []) if (typeof d.api_name === "string") fns[d.api_name] = d.id;
    if (!(Number.isInteger(fns.preprocess_image) && Number.isInteger(fns.generate_glb))) throw fail("Microsoft's page on Hugging Face is not available right now. Try again in a few minutes.");
    const fd = new FormData(); fd.append("files", await new Promise((ok) => p.canvas.toBlob(ok, "image/png")), "picture.png");
    const up = await readJson(await hf("/upload", { method: "POST", body: fd }, signal, t)), session = "s" + Array.from(crypto.getRandomValues(new Uint8Array(8)), (x) => x.toString(16).padStart(2, "0")).join("");
    say("Cutting the object out…"); const pre = await queue(fns, "preprocess_image", [file(String(up[0]))], session, signal, t);
    if (!pre[0] || !pre[0].path) throw fail("Microsoft's page could not find the object in this picture. Try another picture.");
    const out = await queue(fns, "generate_glb", [file(pre[0].path), crypto.getRandomValues(new Uint32Array(1))[0] % 1e9, "1024", 7.5, 0.7, 12, 5, 7.5, 0.5, 12, 3, 1, 0, 12, 3, 200000, 2048], session, signal, t, say);
    const o = out[0], path = o && (o.path || (o.value && o.value.path)); if (typeof path !== "string") throw fail("Microsoft's page gave no model back. Try again.");
    say("Opening your model…"); const buf = await (await hf("/file=" + path, {}, signal, t)).arrayBuffer();
    if (signal.aborted) throw fail(STOPPED); const ok = await room(); if (signal.aborted) throw fail(STOPPED); if (!ok) { st.say = "Not opened."; return; }
    await a.openFile(new File([buf], "ai-from-photos.glb", { type: "model/gltf-binary" }), { open: false }); // (this file name is how the share window knows that TRELLIS made it)
    a.S.name = name; a.S.view = "edit"; const P = root.SyokMesh3DPro; if (P && P._st) P._st.tab = "edit"; a.render();
    st.done = name; st.say = ""; a.setNote("✓ “" + name + "” is ready. The AI guesses the size: type the real height if it matters.", "ok");
  });
  /** The picture goes to the engine's own panel, which asks for the price and waits for a second press. */
  function engine() {
    const a = api(), p = st.pics[st.pick], P = root.SyokMesh3DPro, E = root.SyokMesh3DEngine; if (!p || st.busy) return;
    if (Object.values(a.S.photos).some((x) => x && !x.words) && !root.confirm("The photo screen already holds photos. Put this picture there instead?")) return;
    a.S.photos = { front: { canvas: p.canvas, url: p.url, cut: false, words: true } }; a.S.extra = {}; if (E && E._st) { E._st.ask = null; E._st.opt.change = ""; E._st.sheet = false; }
    close(); if (P && P._go) P._go("generate"); else { a.S.view = "photos"; a.renderSide(); }
    const go = $("m3enMake"), b = $("m3enBox"); if (b) { const f = b.closest(".bl-fold"), h = f && f.querySelector("h3"); if (h) h.click(); b.scrollIntoView({ block: "center" }); }
    const asks = !!go && !go.disabled; if (asks) go.click();
    a.setNote("Your picture is in. " + (asks ? "The engine now looks up the most it can cost." : "Press “Make 3D with our engine” when it is free again.") + " Nothing is paid until you press Start.", "ok");
  }

  /** A shared work instead of a new one: it opens as the project on screen (the gallery asks first when something is open). */
  const use = (c) => step("open", "Opening “" + clean(c.name).slice(0, 60) + "”…", async () => { const ok = await root.SyokMesh3DGallery.openCard(c); st.say = ""; if (ok) { st.found = []; setTimeout(close, 0); } });
  /** The token has one home: the TRELLIS box of the photo screen, with its three steps. After it is pasted there, this window comes back. */
  function connect() {
    const a = api(), P = root.SyokMesh3DPro; if (st.busy) return; const theme = st.theme; close(); if (P && P._go) P._go("generate"); else { a.S.view = "photos"; a.renderSide(); }
    const key = $("m3Hf"), b = key && key.closest(".box"); if (!key) return; const f = key.closest(".bl-fold"), h = f && f.querySelector("h3"); if (h && !key.offsetParent) h.click();
    b.scrollIntoView({ block: "center" }); key.focus({ preventScroll: true }); a.setNote("Follow the three steps and paste the token here. Then this comes back by itself.", "ok");
    if (key.dataset.words) return; key.dataset.words = "1"; key.addEventListener("change", () => { delete key.dataset.words; if (!token()) return a.setNote("That is not a Hugging Face token. It starts with hf_.", "err"); st.code = ""; open({ theme }); st.say = "Connected. Now press “Make it 3D, free”."; paint(); }, { once: true });
  }

  // ---------------------------------------------------------------- the window
  function close() { if (st.busy) return; if (box) { box.close(); box.remove(); box = null; } }
  function paint() {
    if (!box) return; const was = !document.activeElement || document.activeElement === document.body || document.activeElement === box, t = st.theme, busy = !!st.busy, had = document.activeElement && box.contains(document.activeElement) ? document.activeElement.id : "", share = root.SyokMesh3DShare, may = !!$("m3ShareGallery");
    const inn = el("div", { class: "in" }, el("div", { class: "top" }, el("h2", { id: "m3wTitle", text: st.done ? "✓ Your model is ready" : t ? "Join this week's theme" : "Start with words" }), button("✕", close, { class: "x", id: "m3wClose", "aria-label": "Close", disabled: busy })));
    if (t) inn.append(el("div", { class: "theme", id: "m3wTheme" }, el("b", { text: t.title }), el("span", { text: t.words })));
    if (st.done) {
      inn.append(el("p", { text: "“" + st.done + "” is open in 3D Studio. Turn it round and look at it from all sides." }));
      if (may && share) inn.append(el("p", { class: "dim", text: t ? "To enter the theme, press Share and keep “Enter this week's theme” ticked." : "If you like it, share it with everyone." }));
      inn.append(el("div", { class: "row" }, button("Look at it", close, { class: may ? "" : "go", id: "m3wLook" }), may && share ? button("Share it", () => { close(); share.open(); }, { class: "go", id: "m3wShare" }) : null, button("Make another one", () => { Object.assign(st, { done: "", pics: [], pick: -1, found: [], words: "", made: "", say: "" }); paint(); $("m3wText").focus(); }, { id: "m3wMore" })));
    } else if (!signedIn()) {
      inn.append(el("p", { text: "Sign in first. The pictures are drawn for free in your own account." }), el("div", { class: "row" }, el("a", { class: "b go", id: "m3wSign", href: signInUrl(), text: "Sign in to Syok AI", click: () => { if (t) try { sessionStorage.setItem("syok.communityJob", JSON.stringify({ do: "theme", at: Date.now() })); } catch { /* the theme can be joined again */ } } })));
    } else {
      const text = el("textarea", { id: "m3wText", maxlength: MAX, placeholder: t ? "e.g. a mushroom house for a mouse" : "e.g. a cute cat in a space suit", disabled: busy }); text.value = st.words; text.addEventListener("input", () => { st.words = text.value; });
      text.addEventListener("keydown", (e) => { if (e.key === "Enter" && !e.shiftKey && !e.isComposing) { e.preventDefault(); draw(); } });
      inn.append(el("label", { for: "m3wText", text: "What do you want to make? Say one thing, in your own words." }), text, el("div", { class: "row" }, button(st.pics.length ? "Draw again" : "Draw it", draw, { class: st.pics.length ? "" : "go", id: "m3wDraw", disabled: busy }), el("span", { class: "dim", id: "m3wAbout", text: "Free. Two pictures, about 5 seconds." + (!t && root.SyokMesh3DCommunity && root.SyokMesh3DCommunity.on && root.SyokMesh3DCommunity.on() ? " Syok also looks for ready-made ones in the community." : "") })));
      if (st.found.length && !t) inn.append(el("div", { class: "way", id: "m3wFound" }, el("b", { text: "Ready now. Other people made these:" }), el("div", { class: "found" }, ...st.found.map((c) => root.SyokMesh3DCommunity.choice(c, () => use(c), busy))), el("span", { class: "dim", text: "Press one to open it. It is free, and its maker is credited." })));
      if (st.pics.length) inn.append(el("div", { class: "pics", role: "group", "aria-label": "Pictures" }, ...st.pics.map((p, i) => el("button", { type: "button", id: "m3wPic" + i, "aria-pressed": String(i === st.pick), "aria-label": "Picture " + (i + 1), disabled: busy, click: () => { st.pick = i; st.say = ""; st.bad = false; paint(); const w = $("m3wWays"); if (w) w.scrollIntoView({ block: "nearest" }); } }, el("img", { src: p.url, alt: st.made }), i === st.pick ? el("span", { text: "✓ This one" }) : null))));
      if (st.pick >= 0 && !busy) {
        const tk = token(), on = freeOn(), ways = el("div", { id: "m3wWays", style: "display:flex;flex-direction:column;gap:10px" });
        if (on && tk && st.code !== "token") ways.append(el("div", { class: "way" }, button("Make it 3D, free", free, { class: "go", id: "m3wFree" }), el("span", { class: "dim", text: "Made by Microsoft's TRELLIS.2 on Hugging Face, with your free account. Only a few runs a day. Your picture is sent there." })));
        else if (on) {
          ways.append(el("div", { class: "way" }, el("b", { text: "Free: connect Hugging Face once" }), el("span", { class: "dim", text: "It takes about two minutes and costs nothing. Your picture waits here." }), button("Show me how", connect, { id: "m3wConnect", class: "go" })));
        }
        ways.append(el("div", { class: "way" }, button("Make it with my Syok 3D engine", engine, { id: "m3wEngine", class: on ? "" : "go" }), el("span", { class: "dim", text: "For people who set up our own engine on Modal. You see the highest price first. Nothing is paid until you agree." })));
        inn.append(ways);
      }
    }
    // The status line itself is never replaced, so that a screen reader says each new sentence.
    const m = $("m3wMsg") || el("p", { id: "m3wMsg", role: "status" }), foot = $("m3wFoot") || el("div", { class: "in", id: "m3wFoot", style: "padding-top:0" }, m), more = el("div", { id: "m3wMore2", style: "display:flex;flex-direction:column;gap:12px" });
    if (busy) more.append(el("progress", { "aria-label": "Working" }), el("div", { class: "row" }, button("Stop", stop, { id: "m3wStop" }))); else if (st.code === "signed_out") more.append(el("div", { class: "row" }, el("a", { class: "b", href: signInUrl(), text: "Sign in again" })));
    inn.id = "m3wBody"; const oldBody = $("m3wBody"), oldMore = $("m3wMore2"); if (oldBody) oldBody.replaceWith(inn); else box.append(inn); if (!foot.isConnected) box.append(foot); if (oldMore) oldMore.replaceWith(more); else foot.append(more);
    m.className = st.bad ? "err" : busy ? "" : "ok"; if (m.textContent !== st.say) m.textContent = st.say; foot.hidden = !st.say && !busy;
    if (st.say && (st.bad || busy)) foot.scrollIntoView({ block: "nearest" }); // on a phone the end of the window can be out of sight
    // the pressed button may be gone or resting: the keyboard goes to what comes next
    const next = [had, busy ? "m3wStop" : "", st.done ? "m3wShare" : "", st.done ? "m3wLook" : "", st.pick >= 0 ? "m3wFree" : "m3wPic0", "m3wDraw"], f = (had || was) && next.map((x) => x && $(x)).find((x) => x && !x.disabled && x !== document.body); if (f && document.activeElement !== f) f.focus({ preventScroll: true });
  }
  function open(o) {
    if (!api()) return; const t = o && o.theme && typeof o.theme.title === "string" && o.theme.title ? { title: o.theme.title.slice(0, 80), words: String(o.theme.words || "").slice(0, 240) } : null;
    if (box) { if (!st.busy) { st.theme = t; paint(); } return; }
    if (!$("m3wCss")) document.head.append(el("style", { id: "m3wCss", text: css }));
    st.theme = t; if (st.done) Object.assign(st, { done: "", pics: [], pick: -1, found: [], words: "", made: "" }); st.say = ""; st.bad = false;
    box = el("dialog", { class: "m3w", id: "m3Words", "aria-labelledby": "m3wTitle" }); box.addEventListener("cancel", (e) => { e.preventDefault(); close(); }); box.addEventListener("keydown", (e) => e.stopPropagation()); // the Studio's own shortcuts must not run while typing
    document.body.append(box); box.showModal(); paint(); const x = $("m3wText") || $("m3wSign"); if (x) x.focus();
  }
  root.SyokMesh3DWords = Object.assign({}, pure, { open, close, _st: st });
})(typeof window !== "undefined" ? window : globalThis);
