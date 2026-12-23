/*
 * Syok AI — 🧊 3D Studio: ⚙️ Advanced settings (Settings menu → Advanced settings…).
 *
 * For advanced users. It lets a person
 *   1. turn the FREE community Hugging Face Spaces off (Hunyuan3D multi-view, TRELLIS), or point each of them at their OWN Space,
 *   2. save the address (with a port) and token of their own cloud GPU or server (Modal, RunPod, Beam or any other address) and test it.
 * API and MCP connections are NOT duplicated here: the main app already has them (Workspace → Connectors) and keeps their keys
 * encrypted on the user's own Worker, so this page only points there.
 *
 * Nothing is applied until the person ticks "I understand the risks…" and presses Apply (the box is cleared again after every Apply).
 * Everything is saved in THIS browser only (localStorage). The token is kept under its own key and is never shown again, never put in
 * an address, and only ever sent to the address the person typed (by the Test button). The rest of the app asks this file:
 *   SyokMesh3DSettings.hfTool("hunyuan" | "trellis") → { allowed, space, custom }
 * Pure rules are exported with module.exports so Node tests run them without a browser.
 */
(function (root) {
  "use strict";
  const KEY = "syok.m3.adv", SKEY = "syok.m3.advToken";
  // The same rule the person's own Worker applies to X-HF-Space (src/customer-worker-entry.ts): name.hf.space only.
  const SPACE_RE = /^[a-z0-9-]+\.hf\.space$/;
  const DEFAULT_SPACES = { hunyuan: "tencent-hunyuan3d-2mv.hf.space", trellis: "trellis-community-trellis.hf.space" };
  // UniRig has NO shared Space (a rig needs a GPU the person pays for), so it works only with the person's own Space.
  const TOOLS = Object.keys(DEFAULT_SPACES).concat(["unirig"]);
  // Host rules were checked against the project code: Modal web endpoints end in .modal.run, RunPod serverless is api.runpod.ai/v2/<id>.
  // Beam's address format is not in the code, so Beam accepts any https address (a wrong one is caught by the Test button).
  const PROVIDERS = {
    none: { label: "Not used", host: null, hint: "" },
    modal: { label: "Modal", host: /(^|\.)modal\.run$/i, hint: "https://your-name--app-name.modal.run" },
    runpod: { label: "RunPod", host: /^api\.runpod\.ai$/i, hint: "https://api.runpod.ai/v2/your-endpoint-id" },
    beam: { label: "Beam", host: null, hint: "https://your-endpoint.example" },
    other: { label: "Another server (any address and port)", host: null, hint: "https://my-server.example.com:8443 or http://localhost:8000" },
  };
  const ACK_TEXT = "I understand the risks, including that cloud GPU use can spend my credits or tokens, and I am willing to bear the consequences.";
  const OFF_MSG = "Free Spaces are turned off (Settings → Advanced settings). Turn them on there, or add your own Space, to use this.";

  const isLocalHost = (h) => /^(localhost|127\.0\.0\.1|\[::1\])$/.test(h) || /\.localhost$/.test(h);

  /** A Space name the person typed or pasted ("https://name.hf.space/" works too). "" = none, null = not a valid name. */
  function normalizeSpace(v) {
    let s = String(v == null ? "" : v).trim().toLowerCase(); if (!s) return "";
    s = s.replace(/^https:\/\//, "").replace(/[/?#].*$/, "");
    return SPACE_RE.test(s) ? s : null;
  }

  /** An address (with an optional port). Returns { ok, url } or { ok:false, error }. Keys never belong in an address, so user names, passwords and ?query parts are refused. */
  function parseEndpoint(v, provider) {
    const P = PROVIDERS[provider] || PROVIDERS.other, raw = String(v == null ? "" : v).trim();
    if (!raw) return { ok: true, url: "" };
    let u; try { u = new URL(raw); } catch { return { ok: false, error: "That is not a web address. Start with https://, for example " + (P.hint || "https://my-server.example.com:8443") + "." }; }
    if (u.protocol !== "https:" && !(u.protocol === "http:" && isLocalHost(u.hostname))) return { ok: false, error: "Use https://. Plain http:// is only allowed for localhost on your own computer." };
    if (u.username || u.password) return { ok: false, error: "Do not put a user name or password in the address. Use the token box instead." };
    if (u.search) return { ok: false, error: "Leave out everything after “?” in the address. Keys inside addresses can leak; use the token box." };
    if (P.host && !P.host.test(u.hostname)) return { ok: false, error: "That does not look like a " + P.label + " address (expected something like " + P.hint + "). If it is right, choose “Another server”." };
    return { ok: true, url: u.origin + u.pathname.replace(/\/+$/, "") };
  }

  const clean = (o) => {
    const s = o && typeof o === "object" ? o : {};
    const sp = {}; for (const t of TOOLS) { const n = normalizeSpace(s.spaces && s.spaces[t]); sp[t] = n || ""; }
    const prov = s.gpu && PROVIDERS[s.gpu.provider] ? s.gpu.provider : "none";
    const ep = prov === "none" ? { ok: true, url: "" } : parseEndpoint(s.gpu && s.gpu.url, prov);
    return { freeSpaces: s.freeSpaces !== false, autoRepair: s.autoRepair !== false, spaces: sp, gpu: { provider: ep.ok && ep.url ? prov : "none", url: ep.ok ? ep.url : "" }, acceptedAt: typeof s.acceptedAt === "string" ? s.acceptedAt.slice(0, 40) : "" };
  };
  const defaults = () => clean({});

  /** Check what the person typed. { ok, errors: { field: message }, value } — value is the cleaned settings to save. */
  function validate(input) {
    const errors = {}, i = input && typeof input === "object" ? input : {};
    const sp = {}; for (const t of TOOLS) { const raw = i.spaces && i.spaces[t], n = normalizeSpace(raw); if (n === null) errors["space-" + t] = "Type the Space as name.hf.space (for example my-name-my-space.hf.space)."; sp[t] = n || ""; }
    const provider = i.gpu && PROVIDERS[i.gpu.provider] ? i.gpu.provider : "none";
    let url = "";
    if (provider !== "none") {
      const ep = parseEndpoint(i.gpu && i.gpu.url, provider);
      if (!ep.ok) errors.url = ep.error; else if (!ep.url) errors.url = "Add the address of your " + PROVIDERS[provider].label + " server, or choose “Not used”."; else url = ep.url;
    }
    const tok = i.token == null ? "" : String(i.token).trim();
    if (tok && (/\s/.test(tok) || tok.length < 8 || tok.length > 512)) errors.token = "A token has no spaces and is 8–512 characters long.";
    return { ok: !Object.keys(errors).length, errors, value: { freeSpaces: i.freeSpaces !== false, autoRepair: i.autoRepair !== false, spaces: sp, gpu: { provider, url }, acceptedAt: "" } };
  }

  /** Try the saved address from the browser. fetchImpl is injected so tests run without a network. Never throws; never echoes the token. */
  async function testEndpoint(url, token, fetchImpl, timeoutMs) {
    if (!url) return { ok: false, message: "Save an address first." };
    const ctl = typeof AbortController !== "undefined" ? new AbortController() : null, timer = ctl ? setTimeout(() => ctl.abort(), timeoutMs || 8000) : null;
    try {
      const r = await fetchImpl(url, { method: "GET", headers: token ? { Authorization: "Bearer " + token } : {}, credentials: "omit", redirect: "error", signal: ctl ? ctl.signal : undefined });
      const st = r.status;
      if (st >= 200 && st < 300) return { ok: true, status: st, message: "It answered (" + st + "). The address works." };
      if (st === 401 || st === 403) return { ok: false, status: st, message: "It answered, but refused the token (" + st + "). Check the token." };
      if (st === 404) return { ok: true, status: st, message: "It answered (404 = no page at exactly this address). The server is reachable; many APIs only answer on their own paths." };
      if (st >= 500) return { ok: false, status: st, message: "The server answered with an error (" + st + "). It may still be starting; try again in a minute." };
      return { ok: false, status: st, message: "It answered with " + st + "." };
    } catch (e) {
      if (e && e.name === "AbortError") return { ok: false, message: "No answer in " + Math.round((timeoutMs || 8000) / 1000) + " seconds. A sleeping GPU server can need a minute to wake up; try again." };
      return { ok: false, message: "The browser got no answer. Either the address is wrong, the server is asleep, or it does not allow calls from web pages (CORS). The browser does not say which." };
    } finally { if (timer) clearTimeout(timer); }
  }

  /** A settings store over any storage with getItem/setItem/removeItem. The page uses localStorage; tests pass a fake. */
  function create(storage) {
    const mem = {}, st = storage || { getItem: (k) => (k in mem ? mem[k] : null), setItem: (k, v) => { mem[k] = String(v); }, removeItem: (k) => { delete mem[k]; } };
    const rd = (k) => { try { return st.getItem(k); } catch { return null; } };
    const wr = (k, v) => { try { if (v == null || v === "") st.removeItem(k); else st.setItem(k, v); return true; } catch { return false; } };
    const load = () => { let o = null; try { o = JSON.parse(rd(KEY) || "null"); } catch { o = null; } return clean(o); };
    const S = {
      KEY, SKEY, ACK_TEXT, OFF_MSG, PROVIDERS, DEFAULT_SPACES,
      /** The saved settings (never the token): { freeSpaces, spaces, gpu: { provider, url, hasToken }, acceptedAt }. */
      get() { const c = load(); return { freeSpaces: c.freeSpaces, autoRepair: c.autoRepair, spaces: c.spaces, gpu: { provider: c.gpu.provider, url: c.gpu.url, hasToken: !!rd(SKEY) && c.gpu.provider !== "none" }, acceptedAt: c.acceptedAt }; },
      freeSpacesOn() { return load().freeSpaces; },
      /** What a Hugging Face call should do: allowed (free Spaces on, or the person set their own Space), which Space, and whether it is the person's own. */
      hfTool(tool) {
        if (!TOOLS.includes(tool)) return { allowed: false, space: "", custom: "" };
        const c = load(), own = c.spaces[tool];
        if (tool === "unirig") return { allowed: !!own, space: own, custom: own };
        return { allowed: c.freeSpaces || !!own, space: own || DEFAULT_SPACES[tool], custom: own };
      },
      /** The saved GPU/server token, for the code that calls that address (and the Test button). Never shown on screen. */
      secret() { return c0() ? rd(SKEY) || "" : ""; },
      /** Save. Needs the ticked risk box (opts.ack === true). opts.token: a new token; "" or missing keeps the saved one; opts.clearToken removes it. */
      apply(input, opts) {
        const o = opts || {};
        if (o.ack !== true) return { ok: false, errors: { ack: "Tick the box “I understand the risks…” first." } };
        const v = validate(Object.assign({}, input, { token: o.token }));
        if (!v.ok) return { ok: false, errors: v.errors };
        const value = Object.assign({}, v.value, { acceptedAt: new Date().toISOString() });
        if (!wr(KEY, JSON.stringify(value))) return { ok: false, errors: { save: "This browser would not save the settings (private mode or storage full)." } };
        if (value.gpu.provider === "none" || o.clearToken) wr(SKEY, ""); else if (o.token && String(o.token).trim()) wr(SKEY, String(o.token).trim());
        return { ok: true, settings: S.get() };
      },
      /** Back to the safe defaults: free Spaces on, nothing custom, no token. Needs no tick (it removes risk, never adds it). */
      reset() { wr(KEY, ""); wr(SKEY, ""); return S.get(); },
      test(fetchImpl, timeoutMs) { const g = S.get().gpu; return testEndpoint(g.url, rd(SKEY) || "", fetchImpl || (typeof fetch === "function" ? fetch.bind(root) : null), timeoutMs); },
    };
    const c0 = () => load().gpu.provider !== "none";
    return S;
  }

  const Pure = { KEY, SKEY, SPACE_RE, DEFAULT_SPACES, PROVIDERS, ACK_TEXT, OFF_MSG, normalizeSpace, parseEndpoint, validate, clean, defaults, testEndpoint, create };
  if (typeof module !== "undefined" && module.exports) module.exports = Pure;
  if (typeof window === "undefined") return;

  // ------------------------------------------------------------------ browser: the dialog
  let ls = null; try { ls = window.localStorage; ls.getItem(KEY); } catch { ls = null; }
  const Store = (window.SyokMesh3DSettings = create(ls));

  const CSS = `.m3as-ov{position:fixed;inset:0;z-index:100000;display:grid;place-items:center;padding:12px;background:rgba(7,5,14,.82);backdrop-filter:blur(6px)}
.m3as{width:min(720px,100%);max-height:96vh;overflow:auto;padding:14px;border-radius:20px;border:1px solid rgba(168,85,247,.5);background:#120e21;color:#ece8f7;box-shadow:0 0 40px rgba(124,58,237,.45);font:13px/1.4 system-ui,sans-serif}
.m3as h3{margin:0 0 4px;font-size:15px}.m3as h4{margin:12px 0 4px;font-size:13px}.m3as p{margin:0 0 6px;font-size:13px;color:#b7afcf}
.m3as .warn{border:1px solid #b45309;background:rgba(180,83,9,.15);border-radius:10px;padding:8px;color:#fcd9a8}
.m3as .sec{border:1px solid #3a2f63;border-radius:12px;padding:8px 10px;margin-top:10px;background:#0e0a1c}
.m3as label{display:flex;flex-direction:column;gap:3px;font-size:12.5px;color:#cfc7e6;margin-top:6px}.m3as label.row{flex-direction:row;align-items:flex-start;gap:6px}
.m3as input[type=text],.m3as input[type=password],.m3as select{font:13px system-ui;color:#ece8f7;background:#07050E;border:1px solid #3a2f63;border-radius:8px;padding:5px 7px}
.m3as .err{color:#fda4af;font-size:12.5px}.m3as .ok{color:#86efac}.m3as .s{font-size:12.5px;color:#b7afcf}
.m3as .btns{display:flex;flex-wrap:wrap;gap:8px;margin-top:10px;align-items:center}
.m3as button{font:13px system-ui;padding:6px 12px;border-radius:10px;border:1px solid #3a2f63;background:#1b1535;color:#ece8f7;cursor:pointer}.m3as button.go{border:0;background:linear-gradient(135deg,#7C3AED,#6366F1);color:#fff}.m3as button:disabled{opacity:.4;cursor:default}
.m3as button:focus-visible,.m3as select:focus-visible,.m3as input:focus-visible{outline:2px solid #a78bfa;outline-offset:1px}`;

  function el(tag, attrs, kids) { const e = document.createElement(tag); for (const k in attrs || {}) { if (k === "text") e.textContent = attrs[k]; else if (k === "class") e.className = attrs[k]; else e.setAttribute(k, attrs[k]); } (kids || []).forEach((c) => e.appendChild(c)); return e; }

  function openDialog(api) {
    if (document.getElementById("m3as-ov")) return null;
    if (!document.getElementById("m3as-css")) { const s = el("style", { id: "m3as-css" }); s.textContent = CSS; document.head.appendChild(s); }
    const cur = Store.get();
    const field = (id, label, input, help) => { const l = el("label", { for: id }, [el("span", { text: label }), input]); if (help) l.appendChild(el("span", { class: "s", text: help })); const e = el("span", { class: "err", id: id + "-err", role: "alert" }); l.appendChild(e); return l; };
    const free = el("input", { id: "m3as-free", type: "checkbox" }); free.checked = cur.freeSpaces;
    const auto = el("input", { id: "m3as-auto", type: "checkbox" }); auto.checked = cur.autoRepair;
    const spH = el("input", { id: "m3as-sp-hunyuan", type: "text", placeholder: "name.hf.space (optional)", autocomplete: "off", spellcheck: "false", value: cur.spaces.hunyuan });
    const spU = el("input", { id: "m3as-sp-unirig", type: "text", placeholder: "name.hf.space (optional)", autocomplete: "off", spellcheck: "false", value: cur.spaces.unirig });
    const spT = el("input", { id: "m3as-sp-trellis", type: "text", placeholder: "name.hf.space (optional)", autocomplete: "off", spellcheck: "false", value: cur.spaces.trellis });
    const prov = el("select", { id: "m3as-prov" }); Object.keys(PROVIDERS).forEach((k) => { const o = el("option", { value: k, text: PROVIDERS[k].label }); if (k === cur.gpu.provider) o.selected = true; prov.appendChild(o); });
    const url = el("input", { id: "m3as-url", type: "text", autocomplete: "off", spellcheck: "false", value: cur.gpu.url });
    const tok = el("input", { id: "m3as-tok", type: "password", autocomplete: "off", spellcheck: "false", placeholder: cur.gpu.hasToken ? "Saved. Type a new one only to replace it." : "token (optional)" });
    const tokClear = el("button", { type: "button", id: "m3as-tokclear", text: "Remove saved token" }), test = el("button", { type: "button", id: "m3as-test", text: "Test the saved address" });
    const ack = el("input", { id: "m3as-ack", type: "checkbox" });
    const apply = el("button", { type: "button", id: "m3as-apply", class: "go", text: "Apply", disabled: "" }), reset = el("button", { type: "button", id: "m3as-reset", text: "Reset to safe defaults" }), close = el("button", { type: "button", id: "m3as-close", text: "Close" });
    const status = el("span", { class: "s", id: "m3as-status", role: "status", text: "Nothing has been changed yet." });
    const hint = () => { url.placeholder = PROVIDERS[prov.value].hint || ""; url.disabled = tok.disabled = test.disabled = tokClear.disabled = prov.value === "none"; };
    const dlg = el("div", { class: "m3as", role: "dialog", "aria-modal": "true", "aria-label": "Advanced settings" }, [
      el("h3", { text: "⚙️ Advanced settings" }),
      el("p", { class: "warn", text: "For advanced users. These switches change where your models and pictures are sent, and some of them use your own credits or tokens. Nothing changes until you tick the box at the bottom and press Apply." }),
      el("div", { class: "sec" }, [
        el("h4", { text: "Automatic repair" }),
        el("label", { class: "row", for: "m3as-auto" }, [auto, el("span", { text: "Let the checker call free repair tools on this computer (for example a better texture layout) and keep the result only if the numbers improve" })]),
        el("p", { class: "s", text: "Each repair is a normal step you can undo. Nothing is ever sent out by this switch; tools that use a Space or a cloud GPU always ask first." }),
      ]),
      el("div", { class: "sec" }, [
        el("h4", { text: "Free Hugging Face Spaces" }),
        el("label", { class: "row", for: "m3as-free" }, [free, el("span", { text: "Use the free community Spaces (Hunyuan3D multi-view and TRELLIS) for photos → 3D" })]),
        el("p", { class: "s", text: "They are shared, can be busy, and your pictures go to a server you do not control. Turn this off to stop that; photos → 3D then uses Tripo or Tencent if you connected them, otherwise only the carve on this device. Your own Space (below) still works when this is off. Spaces still need your Hugging Face token." }),
        field("m3as-sp-hunyuan", "My own Space for Hunyuan3D multi-view", spH), field("m3as-sp-trellis", "My own Space for TRELLIS", spT), field("m3as-sp-unirig", "My own Space for UniRig rigging (Tools → Rig with UniRig)", spU),
      ]),
      el("div", { class: "sec" }, [
        el("h4", { text: "Cloud GPU or my own server" }),
        el("p", { class: "s", text: "Modal, RunPod and Beam bill your own account. Set a spending limit in their dashboard first. The address may include a port (for example :8443). It is saved in this browser only; the repair mini-apps will use it, and the Test button below checks that it answers." }),
        field("m3as-prov", "Where it runs", prov), field("m3as-url", "Address (with port if needed)", url), field("m3as-tok", "Token (sent only to that address, as “Authorization: Bearer”)", tok),
        el("div", { class: "btns" }, [test, tokClear]),
      ]),
      el("div", { class: "sec" }, [
        el("h4", { text: "API and MCP" }),
        el("p", { class: "s", text: "Connect a web API or an MCP server in the main Syok app under Workspace → Connectors. Their keys are stored encrypted on your own Worker, so they are not repeated here." }),
      ]),
      el("div", { class: "sec" }, [
        el("label", { class: "row", for: "m3as-ack" }, [ack, el("span", { text: ACK_TEXT })]),
        el("span", { class: "err", id: "m3as-ack-err", role: "alert" }),
        el("div", { class: "btns" }, [apply, reset, close]),
        el("div", { class: "btns" }, [status]),
      ]),
    ]);
    const ov = el("div", { class: "m3as-ov", id: "m3as-ov" }, [dlg]); document.body.appendChild(ov);

    const say = (t, kind) => { status.textContent = t; status.className = kind === "err" ? "err" : kind === "ok" ? "ok" : "s"; if (api && api.setNote) api.setNote(t, kind || ""); };
    const showErrors = (errs) => { ["space-hunyuan", "space-trellis", "space-unirig", "url", "token", "ack"].forEach((k) => { const id = k === "space-hunyuan" ? "m3as-sp-hunyuan" : k === "space-trellis" ? "m3as-sp-trellis" : k === "space-unirig" ? "m3as-sp-unirig" : k === "url" ? "m3as-url" : k === "token" ? "m3as-tok" : "m3as-ack"; const e = document.getElementById(id + "-err"); if (e) e.textContent = (errs && errs[k]) || ""; }); };
    function closeAll() { document.removeEventListener("keydown", onKey, true); ov.remove(); }
    function onKey(e) { if (e.key === "Escape") { e.stopPropagation(); e.preventDefault(); closeAll(); } }
    document.addEventListener("keydown", onKey, true);
    close.addEventListener("click", closeAll); ov.addEventListener("mousedown", (e) => { if (e.target === ov) closeAll(); });
    prov.addEventListener("change", hint); hint();
    ack.addEventListener("change", () => { apply.disabled = !ack.checked; });
    const collect = () => ({ freeSpaces: free.checked, autoRepair: auto.checked, spaces: { hunyuan: spH.value, trellis: spT.value, unirig: spU.value }, gpu: { provider: prov.value, url: url.value } });
    apply.addEventListener("click", () => {
      showErrors({});
      const r = Store.apply(collect(), { ack: ack.checked, token: tok.value });
      if (!r.ok) { showErrors(r.errors); say(r.errors.save || "Not applied. Fix the red messages first.", "err"); return; }
      const s = r.settings; tok.value = ""; tok.placeholder = s.gpu.hasToken ? "Saved. Type a new one only to replace it." : "token (optional)"; ack.checked = false; apply.disabled = true;
      say("Applied. Free Spaces are " + (s.freeSpaces ? "on" : "OFF") + "; auto-repair " + (s.autoRepair ? "on" : "OFF") + (s.spaces.hunyuan || s.spaces.trellis || s.spaces.unirig ? "; your own Space is used where you set one" : "") + (s.gpu.provider !== "none" ? "; " + PROVIDERS[s.gpu.provider].label + " address saved" + (s.gpu.hasToken ? " with a token" : "") : "") + ". Tick the box again for the next change.", "ok");
    });
    reset.addEventListener("click", () => { const s = Store.reset(); free.checked = s.freeSpaces; auto.checked = s.autoRepair; spH.value = spT.value = spU.value = url.value = tok.value = ""; prov.value = "none"; tok.placeholder = "token (optional)"; hint(); showErrors({}); ack.checked = false; apply.disabled = true; say("Back to the safe defaults: free Spaces on, nothing custom, no token saved.", "ok"); });
    tokClear.addEventListener("click", () => { const g = Store.get().gpu; Store.apply({ freeSpaces: Store.get().freeSpaces, autoRepair: Store.get().autoRepair, spaces: Store.get().spaces, gpu: { provider: g.provider, url: g.url } }, { ack: true, clearToken: true }); tok.placeholder = "token (optional)"; say("The saved token was removed.", "ok"); });
    test.addEventListener("click", async () => { test.disabled = true; say("Testing…"); const r = await Store.test(); say(r.message, r.ok ? "ok" : "err"); test.disabled = prov.value === "none"; });
    free.focus();
    return { close: closeAll };
  }

  const Ext = root.SyokMesh3DExt;
  if (Ext && Ext.add) Ext.add({ id: "advanced-settings", menu: "Settings", label: "⚙️ Advanced settings…", run(api) { openDialog(api); } });
  Store.openDialog = openDialog;
})(typeof window !== "undefined" ? window : globalThis);
