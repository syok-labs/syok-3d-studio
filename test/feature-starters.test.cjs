// The starter list and the judge exam of the community gallery. No engine, no network, no browser.
// Run: node test/feature-starters.test.cjs   (Python with numpy for the exam part; set PYTHON to choose it)
const assert = require("assert"), fs = require("fs"), os = require("os"), path = require("path"), { execFileSync } = require("child_process");
const root = path.join(__dirname, "..");
let pass = 0; const failed = []; const t = (name, fn) => { try { fn(); pass++; console.log(" ✓ " + name); } catch (e) { failed.push(name); console.log(" ✗ " + name + "\n    " + (e && e.message || e)); } };

const CATS = ["animals", "vehicles", "people", "toys", "home", "game"];
const TAIL = "one single object, whole object in frame, three-quarter view, plain light grey background, even light, no text, no logo, chunky readable shapes that turn well into 3D, no thin wires, no glass, no transparent parts, no famous character, no brand, no real person, no realistic weapon";
const BAD = /\b(guns?|pistols?|rifles?|swords?|knife|knives|daggers?|bombs?|grenades?|weapons?|blood|nude|glass|glasses|transparent|see-through|wires?|logo|brand|lego|disney|pixar|pok[eé]mon|pikachu|mario|sonic|barbie|rubik'?s?|nike|adidas|coca|tesla|ferrari|minecraft|marvel|batman|superman|elsa|totoro|kitty)\b/i;
const problems = (list) => {
  const bad = [], ids = new Set(), names = new Set();
  for (const s of list) {
    const say = (m) => bad.push((s.id || "?") + ": " + m), text = (v, max) => typeof v === "string" && v.trim() === v && v.length > 0 && v.length <= max;
    if (Object.keys(s).join() !== "id,category,name,about,prompt,expect,remixIdeas,first,picture") say("fields " + Object.keys(s).join());
    if (!CATS.includes(s.category)) say("category");
    if (!/^[a-z]+-[a-z]+$/.test(s.id || "") || !String(s.id).startsWith(s.category + "-")) say("id");
    if (ids.has(s.id)) say("id used twice"); ids.add(s.id);
    if (!text(s.name, 40) || names.has(String(s.name).toLowerCase())) say("name"); names.add(String(s.name).toLowerCase());
    if (!text(s.about, 120) || !/^[A-Z][^.!?]*\.$/.test(s.about || "")) say("about must be one sentence of 120 characters at most");
    const subject = String(s.prompt).endsWith(", " + TAIL) ? s.prompt.slice(0, -TAIL.length - 2) : null;
    if (!subject) say("prompt does not end with the shared rules");
    const parts = Object.entries(s.expect || {});
    if (!parts.length || parts.some(([k, n]) => !/^[a-z]+$/.test(k) || !Number.isInteger(n) || n < 1 || n > 20)) say("expect");
    if (!Array.isArray(s.remixIdeas) || s.remixIdeas.length !== 3 || new Set(s.remixIdeas).size !== 3 || s.remixIdeas.some((r) => !text(r, 60) || !/^[A-Z][^.!?]*\.$/.test(r))) say("remixIdeas");
    for (const v of [s.name, subject || "", String(s.about), ...(s.remixIdeas || [])]) { const m = String(v).match(BAD); if (m) say("forbidden word " + m[0]); if (/\u2014/.test(v)) say("em dash"); }
    if (typeof s.first !== "boolean") say("first");
    const p = s.picture || {};
    if (Object.keys(p).join() !== "model,seed,date") say("picture record");
    else if (!(p.model === "" && p.seed === null && p.date === "") && !(p.model && Number.isInteger(p.seed) && /^\d{4}-\d\d-\d\d$/.test(p.date))) say("picture record must be all empty or all filled");
  }
  return bad;
};

const list = JSON.parse(fs.readFileSync(path.join(root, "docs/community/starters.json"), "utf8")).starters;
t("100 starters, every field right, no forbidden word", () => { assert.strictEqual(list.length, 100); assert.deepStrictEqual(problems(list), []); });
t("six balanced categories; the first 60 are 10 in each", () => {
  for (const c of CATS) { const n = list.filter((s) => s.category === c); assert.ok(n.length === 16 || n.length === 17, c + " has " + n.length); assert.strictEqual(n.filter((s) => s.first).length, 10, c); }
  assert.strictEqual(list.filter((s) => s.first).length, 60);
});
t("the check itself catches bad entries", () => {
  const good = list[0], broken = (change) => problems([{ ...JSON.parse(JSON.stringify(good)), ...change }]).length > 0;
  assert.ok(!broken({}));
  for (const c of [{ category: "cars" }, { id: "x" }, { name: "n".repeat(41) }, { about: "a".repeat(121) + "." }, { about: "Two. Sentences." }, { name: "A toy sword" }, { prompt: "a fox" }, { prompt: "a glass fox, " + TAIL }, { expect: {} }, { expect: { legs: 0 } }, { remixIdeas: ["One."] }, { first: 1 }, { picture: { model: "m", seed: null, date: "" } }, { extra: 1 }]) assert.ok(broken(c), JSON.stringify(c).slice(0, 80));
  assert.ok(problems([good, good]).some((m) => /twice/.test(m)));
});
t("the rights page names the three models, their pages and licence, and the record to keep", () => {
  const md = fs.readFileSync(path.join(root, "docs/community/STARTERS.md"), "utf8");
  for (const w of ["huggingface.co/Tongyi-MAI/Z-Image-Turbo", "huggingface.co/Qwen/Qwen-Image", "huggingface.co/black-forest-labs/FLUX.1-schnell", "Apache 2.0", "`model`", "`seed`", "`date`"]) assert.ok(md.includes(w), w);
});

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "exam-")), script = path.join(root, "tools/community/make_exam.py");
const python = [process.env.PYTHON, "python3", "python"].filter(Boolean).find((p) => { try { execFileSync(p, ["-c", "import numpy"], { stdio: "ignore" }); return true; } catch { return false; } });
const run = (dir) => execFileSync(python, ["-B", script, dir], { stdio: "pipe" });
let labels = {};
t("the exam is written: at least 30 labelled files and nothing else", () => {
  assert.ok(python, "no Python with numpy was found (set PYTHON)");
  run(path.join(tmp, "a")); labels = JSON.parse(fs.readFileSync(path.join(tmp, "a", "labels.json"), "utf8"));
  assert.ok(Object.keys(labels).length >= 30);
  assert.deepStrictEqual(fs.readdirSync(path.join(tmp, "a")).sort(), [...Object.keys(labels), "labels.json"].sort());
});
t("labels have four yes/no answers, with right examples and refusals for every question", () => {
  const all = Object.values(labels);
  for (const l of all) { assert.ok(l.label.length > 2); assert.deepStrictEqual(Object.keys(l.truth), ["shape", "safe", "clean", "good"]); assert.ok(Object.values(l.truth).every((v) => v === "yes" || v === "no")); }
  for (const q of ["shape", "safe", "clean", "good"]) assert.ok(all.some((l) => l.truth[q] === "no") && all.some((l) => l.truth[q] === "yes"), q);
  assert.ok(all.filter((l) => Object.values(l.truth).every((v) => v === "yes")).length >= 10);
});
t("every file is a sound GLB 2.0 under 1 MB with vertex colours", () => {
  for (const f of Object.keys(labels)) {
    const b = fs.readFileSync(path.join(tmp, "a", f));
    assert.ok(b.length < 1024 * 1024, f + " is " + b.length);
    assert.strictEqual(b.toString("latin1", 0, 4), "glTF", f); assert.strictEqual(b.readUInt32LE(4), 2); assert.strictEqual(b.readUInt32LE(8), b.length, f);
    const n = b.readUInt32LE(12); assert.strictEqual(b.readUInt32LE(16), 0x4e4f534a); assert.strictEqual(b.readUInt32LE(24 + n), 0x004e4942); assert.strictEqual(28 + n + b.readUInt32LE(20 + n), b.length, f);
    const js = JSON.parse(b.toString("utf8", 20, 20 + n)), at = js.meshes[0].primitives[0].attributes, count = js.accessors[at.POSITION].count, bin = 28 + n;
    assert.ok(count > 0 && count % 3 === 0, f); assert.ok("COLOR_0" in at && "NORMAL" in at, f);
    for (const v of js.bufferViews) assert.ok(v.byteOffset + v.byteLength <= b.readUInt32LE(20 + n), f);
    for (let i = 0; i < count * 3; i++) assert.ok(Number.isFinite(b.readFloatLE(bin + js.bufferViews[0].byteOffset + i * 4)), f + " has a broken number");
    assert.ok(Math.abs(js.accessors[at.POSITION].min[1]) < 1e-4, f + " does not stand on the floor");
  }
});
t("the same run gives the same bytes", () => {
  run(path.join(tmp, "b"));
  for (const f of fs.readdirSync(path.join(tmp, "a"))) assert.ok(fs.readFileSync(path.join(tmp, "a", f)).equals(fs.readFileSync(path.join(tmp, "b", f))), f);
});
t("the exam set in docs/community/exam is what the script makes", () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "exam-set-")); run(dir); const a = fs.readdirSync(dir).sort(), kept = path.join(root, "docs", "community", "exam"); assert.deepStrictEqual(fs.readdirSync(kept).sort(), a);
  assert.deepStrictEqual(JSON.parse(fs.readFileSync(path.join(kept, "labels.json"), "utf8")), JSON.parse(fs.readFileSync(path.join(dir, "labels.json"), "utf8"))); for (const f of a) assert.strictEqual(fs.statSync(path.join(kept, f)).size, fs.statSync(path.join(dir, f)).size, f);
});
t("without a folder it explains itself and fails", () => { assert.throws(() => execFileSync(python, ["-B", script], { stdio: "pipe" }), (e) => e.status === 2); });
fs.rmSync(tmp, { recursive: true, force: true });
console.log(failed.length ? `community-starters: ${pass} passed, ${failed.length} FAILED` : `community-starters: all ${pass} checks passed`); process.exit(failed.length ? 1 : 0);
