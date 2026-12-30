"""One GPU run: pictures -> tries -> best try -> finished GLB, through a ComfyUI process on the same machine.

Nothing here imports Modal or ComfyUI. `Comfy` starts and talks to ComfyUI; the tests give run() a stand-in."""
import json
import shutil
import subprocess
import sys
import time
import urllib.error
import urllib.request
from pathlib import Path

import numpy as np
from PIL import Image

from . import glb, graphs, jobs, models, prep


class Stop(Exception):
    """The run must end now: too long, or the job was deleted. str() is shown to the person."""


class Late(Exception):
    """An optional step ran into the time kept for the model itself."""


PAIRED = {w + s for w in ("wheel", "tire", "tyre", "arm", "eye", "ear", "wing", "paw") for s in ("", "s")}       # parts of which there is never an odd number

class Hooks:
    """What the vision step can add. These defaults do nothing, and the run is then exactly version 1. Every hook may raise: the run
    goes on without it and says so. `run` is a Run: run.comfy (graphs go through run.comfy.run(graph, run.check)), run.check,
    run.left() = seconds left, run.d = the job's folder, run.src / run.dst = this job's folders in ComfyUI's input and output."""

    def understand(self, run):
        """The photo (run.d / 'view_front.png') -> {"name", "parts", "unusual", "glows"}. None or {}: draw nothing, check nothing."""
        return None

    def check_view(self, run, facts, name, picture):
        """May this drawn view (RGBA picture; name as in graphs.DRAWN) be used?"""
        return True

    def inspect(self, run, facts, item):
        """item: {"try": the row of scores, "folder": where ComfyUI's scoring node wrote this try's files, "number": its number there},
        or {"glb": bytes} for the finished model. -> {"ok": bool, "problems": [plain sentences], ...} or None = no opinion."""
        return None


class Run:
    def __init__(self, comfy, check, left, d, src, dst):
        self.comfy, self.check, self.left, self.d, self.src, self.dst = comfy, check, left, d, src, dst


# Seconds that must be left. RESERVE: the tries and the finishing (the first paid run needed 94 s for everything). The others are
# estimates, not measured: an optional step is not started without its own time on top of the reserve, and is cut off at the reserve.
RESERVE = 200
NEEDS = {"understand": 40, "draw": 120}
FINISH = 120                                  # what a finished model may take when a second round of tries is considered


class Comfy:
    def __init__(self, folder, models_dir, work="/tmp/comfy", port=8188, extra=()):
        self.folder, self.models, self.port, self.extra = folder, models_dir, port, list(extra)
        self.input, self.output, self.temp = (Path(work) / n for n in ("in", "out", "temp"))
        self.log = Path(work) / "comfy.log"
        self.proc = None

    def http(self, method, path, body=None, timeout=30):
        data = None if body is None else json.dumps(body).encode()
        req = urllib.request.Request(f"http://127.0.0.1:{self.port}{path}", data, {"Content-Type": "application/json"}, method=method)
        with urllib.request.urlopen(req, timeout=timeout) as r:
            return json.loads(r.read() or b"null")

    def start(self, check=lambda: None):
        """Start ComfyUI unless it is already up (a warm machine keeps it, with its models loaded)."""
        if self.proc and self.proc.poll() is None:
            return
        for p in (self.input, self.output, self.temp):
            p.mkdir(parents=True, exist_ok=True)
        with open(self.log, "w") as log:
            self.proc = subprocess.Popen(
                [sys.executable, "main.py", "--listen", "127.0.0.1", "--port", str(self.port), "--disable-auto-launch",
                 "--disable-metadata", "--offline", "--models-directory", str(self.models), "--input-directory", str(self.input),
                 "--output-directory", str(self.output), "--temp-directory", str(self.temp), *self.extra],
                cwd=self.folder, stdout=log, stderr=subprocess.STDOUT)
        while True:
            check()
            if self.proc.poll() is not None:
                raise RuntimeError("ComfyUI stopped at start:\n" + self.tail())
            try:
                self.http("GET", "/system_stats", timeout=5)
                return
            except (urllib.error.URLError, OSError):
                time.sleep(0.5)

    def tail(self, n=3000):
        return self.log.read_text(errors="replace")[-n:] if self.log.exists() else ""

    def run(self, graph, check=lambda: None, pause=1.0):
        """Send a graph and wait for it. check() may raise Stop: then the GPU work is stopped, not just abandoned."""
        try:
            pid = self.http("POST", "/prompt", {"prompt": graph})["prompt_id"]
        except urllib.error.HTTPError as e:
            raise RuntimeError("ComfyUI refused the workflow: " + e.read().decode(errors="replace")[:3000]) from None
        try:
            while True:
                check()
                if self.proc.poll() is not None:
                    code = self.proc.returncode
                    raise RuntimeError(f"ComfyUI {'was killed: out of memory' if code == -9 else f'stopped with code {code}'}.\n" + self.tail())
                try:
                    h = (self.http("GET", f"/history/{pid}") or {}).get(pid)
                except (urllib.error.URLError, OSError):    # busy or just killed: the next round looks at the process
                    time.sleep(pause)
                    continue
                if h:
                    s = h.get("status", {})
                    if s.get("status_str") == "success":
                        return h
                    raise RuntimeError("ComfyUI error: " + error_text(s))
                time.sleep(pause)
        except Stop:
            self.stop()
            raise

    def stop(self):
        if self.proc and self.proc.poll() is None:
            self.proc.terminate()
            try:
                self.proc.wait(timeout=10)
            except subprocess.TimeoutExpired:
                self.proc.kill()
        self.proc = None


def error_text(status):
    for name, d in reversed(status.get("messages", [])):
        if name == "execution_error":
            return f"{d.get('node_type')}: {d.get('exception_message', '')}"[:1500]
    return "unknown error"


PLAIN = "The model could not be made. Try again, or use a clearer photo. (GPU time used so far is on your Modal bill.)"


def explain(e):
    """An error for the person: our own messages as they are, everything else without internals."""
    text = str(e)
    if isinstance(e, (Stop, prep.PictureError, jobs.JobError)):
        return text
    if "SYOK_NO_SHAPE" in text:
        return "No shape was found in this picture. Use a photo with one clear object on a plain background."
    if "out of memory" in text.lower() or "OutOfMemory" in text:
        return "The GPU machine ran out of memory. Use fewer tries or a lower detail."
    return PLAIN


def run(root, job, comfy, models_dir, limit=600, commit=lambda: None, reload=lambda: None, clock=time.monotonic, call=None, hooks=None):
    """The whole paid run of one job (or of one more try when job.json's `want` is set). Never raises for a failed job: the
    error is written to the job. -> the job's state.

    call: an id that stays the same when Modal moves an interrupted run to another machine. Only that run may start over, and
    the seconds it already used count towards its limit."""
    began = clock()
    try:
        meta = jobs.load(root, job)
    except jobs.JobError:
        return "deleted"
    moved = meta["state"] == "running" and call is not None and meta.get("call") == call
    if meta["state"] != "queued" and not moved:
        return meta["state"]                                # a repeated call must not pay twice
    before, seen, kept = meta["seconds"], [clock()], [clock()]
    began_at = meta.get("run_from", before) if moved else before
    allowed = limit - (before - began_at)
    jobs.update(root, job, call=call, run_from=began_at)

    times = []

    def step(text, progress):
        times.append((text, clock() - began))
        print(f"{times[-1][1]:7.1f} s  {text}", flush=True)
        jobs.update(root, job, state="running", step=text, progress=progress, seconds=before + clock() - began,
                    times=[[a, round(b, 1)] for a, b in times])
        commit()

    def check():
        if clock() - began > allowed:
            raise Stop(f"Stopped at the cost limit of {limit} GPU seconds for one run. Use fewer tries or a lower detail.")
        if clock() - seen[0] > 5:                           # deleted by the person? then stop paying
            seen[0] = clock()
            reload()
            try:
                jobs.folder(root, job)
            except jobs.JobError as e:
                raise Stop(str(e)) from None                # Stop, so that ComfyUI is stopped too
            if clock() - kept[0] > 20:                      # a run that Modal moves to another machine must not forget what it used
                kept[0] = clock()
                jobs.update(root, job, seconds=before + clock() - began)
                commit()

    try:
        o, kind, views = meta["options"], meta["kind"], meta["views"]
        lack = models.missing(models_dir, kind)
        if lack:
            raise jobs.JobError("Model files are missing: " + ", ".join(lack) + ". Run the fetch step for the " + kind + " set.")
        if o.get("change") and meta["want"] is None and models.missing(models_dir, "understand"):
            raise jobs.JobError("Changing a model in words needs the checking and drawing files. Run the fetch step for the understand set.")
        lora = models.adapter(models_dir, o["adapter"]) if o["adapter"] else None
        d = jobs.folder(root, job)
        step("Starting the engine", 0.02)
        comfy.start(check)
        src, dst = comfy.input / job, comfy.output / job
        for p in (src, dst):
            p.mkdir(parents=True, exist_ok=True)
        if meta["want"] is None:
            step("Cleaning the picture", 0.10)
            clean(d, job, views, kind, comfy, check, lambda w: jobs.update(root, job, warnings=w))
            if o.get("change"):
                step("Changing it as you asked", 0.11)
                change(d, job, comfy, check, o)
        files = {v: f"{job}/view_{v}.png" for v in views}
        for v in views:
            shutil.copyfile(d / f"view_{v}.png", src / f"view_{v}.png")
        work = Run(comfy, check, lambda: allowed - (clock() - began), d, src, dst)
        extra = Extra(work, hooks, o, kind, models_dir, step)
        if meta["want"] is None:
            drawn = extra.prepare()
            rows = make_tries(work, extra, kind, files, o, job, lora, drawn, step)
            pick, notes = extra.choose(rows)
            made_all = len(rows) - extra.wanted
            if made_all < 0:
                extra.notes.append(f"{-made_all} of {extra.wanted} tries came out empty and were dropped.")
            meta = jobs.update(root, job, tries=rows, best=pick, inspector=extra.report,
                               warnings=jobs.load(root, job)["warnings"] + extra.notes + notes)
            extra.notes = []
        else:
            pick = meta["want"]
            extra.report = meta.get("inspector")
        t = next(t for t in meta["tries"] if t["try"] == pick)
        shutil.copyfile(d / f"try_{pick}.safetensors", dst / f"try_{pick}.safetensors")
        used = with_drawn(work, job, t.get("drawn", []))
        step(f"Finishing try {pick + 1}", 0.55)
        for old in dst.glob("model_*.glb"):
            old.unlink()
        comfy.run(graphs.refine_graph(kind, files, f"{job}/try_{pick}.safetensors", t.get("seed", o["seed"]), f"{job}/model", o["detail"],
                                      o["triangles"], o["texture"], o["watertight"], lora, o["adapter_strength"], used), check)
        made = sorted(dst.glob("model_*.glb"))
        if not made:
            raise RuntimeError("ComfyUI finished without a GLB.")
        step("Checking the file", 0.95)
        data, facts = glb.finish(extra.colour(extra.shine(made[-1].read_bytes(), t), t), t["turn"], o["height_mm"])
        extra.last_look(data, pick)
        (d / f"model_{pick}.glb.tmp").write_bytes(data)
        (d / f"model_{pick}.glb.tmp").replace(d / f"model_{pick}.glb")
        facts["turned"] = t["turn"]
        notes = list(meta["warnings"]) + extra.notes
        if o["watertight"] and not facts["watertight"]:
            notes.append(f"The model of try {pick + 1} is not fully closed ({facts['open_edges']} open and {facts['bad_edges']} bad edges). "
                         "Run Make printable in the studio before printing.")
        jobs.update(root, job, state="done", step="Done", progress=1.0, inspector=extra.report, want=None, warnings=notes, error=None,
                    models={**meta["models"], str(pick): facts}, seconds=before + clock() - began)
        state = "done"
    except Exception as e:
        print("RUN FAILED:", type(e).__name__, str(e)[:3000], flush=True)
        try:
            jobs.update(root, job, state="error", step="Stopped", want=None, error=explain(e), seconds=before + clock() - began)
            state = "error"
        except jobs.JobError:
            state = "deleted"
    finally:
        for p in (comfy.input / job, comfy.output / job):
            shutil.rmtree(p, ignore_errors=True)
    commit()
    return state


class Extra:
    """The optional steps of check=full: understand, draw, inspect, glow. Each may fail or be skipped; the model is made anyway."""

    def __init__(self, run, hooks, options, kind, models_dir, step):
        self.run, self.hooks, self.step, self.o = run, hooks, step, options
        self.facts, self.notes, self.report, self.wanted = {}, [], None, options["tries"]
        self.on = hooks is not None and options.get("check", "off") == "full" and kind == "photo" and not models.missing(models_dir, "understand")

    def attempt(self, what, call, reserve):
        """call(check) with a clock of its own -> (its answer, True), or (None, False) and a warning. A stopped or deleted job still stops."""
        run, real = self.run, self.run.check

        def check():
            real()
            if run.left() < reserve:
                raise Late()
        run.check = check
        try:
            return call(check), True
        except (Stop, jobs.JobError):
            raise
        except Exception as e:
            print("STEP SKIPPED:", what, type(e).__name__, str(e)[:1500], flush=True)
            late = isinstance(e, Late)
            self.notes.append(f"{what} {'took too long' if late else 'did not work'} this time. The model was made without it.")
            if late:
                run.comfy.stop()                            # the GPU work itself, not only our waiting
            run.comfy.start(real)                           # does nothing when ComfyUI is still up
            return None, False
        finally:
            run.check = real

    def time_for(self, what, name):
        if self.run.left() >= RESERVE + NEEDS[what]:
            return True
        self.notes.append(f"{name} was skipped: too little time was left for this run.")
        return False

    def prepare(self):
        """Steps 1 and 2 -> {name: strength} of the drawn views that may be used."""
        if not self.on or not self.time_for("understand", "Looking at the photo"):
            return {}
        self.step("Looking at the photo", 0.12)
        facts, ok = self.attempt("Looking at the photo", lambda _: self.hooks.understand(self.run), RESERVE)
        if ok and facts and not isinstance(facts, dict):
            self.notes.append("Looking at the photo gave no usable answer. The model was made without it.")
            facts = None
        if not facts:
            return {}
        self.facts, self.report = facts, {"facts": facts, "drawn": [], "refused": [], "rounds": 0, "tries": {}, "finished": {}}
        if self.o["tries"] < 2 or not self.time_for("draw", "Drawing the hidden sides"):         # one try is made from the photo alone
            return {}
        self.step("Drawing the hidden sides", 0.15)
        drawn, _ = self.attempt("Drawing the hidden sides", self._draw, RESERVE)
        self.report["drawn"] = sorted(drawn or {})
        return drawn or {}

    def _draw(self, check):
        run, job = self.run, self.run.src.name
        prep.on_grey(Image.open(run.d / "view_front.png")).save(run.src / "grey.png", compress_level=1)
        run.comfy.run(graphs.views_graph(f"{job}/grey.png", graphs.DRAWN, self.o["seed"], f"{job}/drawn"), check)
        good = {}
        for v in graphs.DRAWN:
            pic = Image.open(sorted(run.dst.glob(f"drawn_{v}_0*.png"))[-1]).convert("RGBA")
            m = Image.open(sorted(run.dst.glob(f"drawn_mask_{v}_0*.png"))[-1]).convert("L").resize(pic.size)
            try:
                done, _ = prep.prepare("photo", {"front": pic}, {"front": np.asarray(m, np.float32) / 255})
            except prep.PictureError:                       # nothing was drawn
                continue
            fits = self.hooks.check_view(run, self.facts, v, done["front"])
            done["front"].save(run.d / f"{'drawn' if fits else 'refused'}_{v}.png", compress_level=1)
            if fits:
                good[v] = graphs.DRAWN_STRENGTH
            else:
                self.report["refused"].append(v)
        if not good:
            self.notes.append("None of the drawn hidden sides fitted the photo, so none was used.")
        return good

    def inspect(self, rows, places):
        """Step 4: the best-scoring try first, until one is clean (every look costs GPU time) -> was at least one not rejected?"""
        if not self.facts:
            return True
        self.report["rounds"] += 1
        self.step("Checking the tries from all sides", 0.30 + 0.15 * self.report["rounds"])
        failed = 0
        for t in sorted(rows, key=lambda t: (-t["score"], t["try"])):
            self.recount()
            if self.run.left() < FINISH or failed == 2 or any(self.rank(t) == 0 for t in rows):
                break
            v, ok = self.attempt(f"Checking try {t['try'] + 1}", lambda _, t=t: tidy(self.hooks.inspect(self.run, self.facts, {"try": t, **places[t["try"]]})), FINISH)
            failed += not ok
            if v:
                self.report["tries"][str(t["try"])] = v
                if v["ok"] and not v["doubts"]:
                    break
        self.recount()
        return any(self.passed(t) for t in rows)

    def recount(self):
        """A photo of a tractor shows three of its wheels, and three was taken for the right number. When the photo shows every one that
        was counted, the number is odd, the part comes in pairs, and every try looked at has exactly one more, then the photo hid one: the
        tries are right. Legs are left out: a stool may have three."""
        looked = [v for v in self.report["tries"].values() if not v["ok"]]
        if len(looked) < 2 or len(looked) < len(self.report["tries"]):
            return
        for p in self.facts["parts"]:
            n, name = p["count"], p["name"]
            said = f"it has {n + 1} x {name}, but should have {n}"
            if n >= 3 and n % 2 and PAIRED & set(name.lower().split()) and p.get("seen") == n and all(said in v["problems"] for v in looked):
                p["count"] = n + 1
                for v in looked:
                    v["problems"].remove(said)
                    v["ok"] = not v["problems"]

    def verdict(self, t):
        return (self.report or {}).get("tries", {}).get(str(t["try"]), {"ok": True})

    def passed(self, t):
        return self.verdict(t)["ok"]

    def rank(self, t):
        """0 clean, 1 something could not be found, 2 not looked at, 3 rejected."""
        if str(t["try"]) not in (self.report or {}).get("tries", {}):
            return 2
        return 3 if not self.passed(t) else 1 if self.verdict(t).get("doubts") else 0

    def choose(self, rows):
        """Sorts rows: clean tries first, rejected ones last, then by score -> (number of the best, warnings)."""
        rows.sort(key=lambda t: (self.rank(t), -t["score"], t["try"]))
        best = rows[0]
        if self.passed(best):
            doubts = self.verdict(best).get("doubts")
            return best["try"], ["Look at this model closely: " + "; ".join(doubts) + "."] if doubts else []
        said = self.report["tries"][str(best["try"])]["problems"]
        return best["try"], ["No try passed the check. This is the best one, but look at it closely" + (": " + "; ".join(said) if said else ".")]

    def shine(self, data, t):
        """Lamps that glow in the photo glow on the model."""
        glows = ((self.report or {}).get("facts") or {}).get("glows")
        if not glows or not t.get("camera") or self.run.left() < 60:
            return data
        from . import photo_match                           # needs PyTorch: only on the GPU machine

        def go(_):
            return photo_match.match(data, Image.open(self.run.d / "view_front.png"), t["camera"], glow=True)
        out, ok = self.attempt("Making the lamps glow", go, 30)
        if ok:
            self.report["glow"] = out[1]["glow"]
        return out[0] if ok else data

    def lamps(self):
        """May something in the photo glow? False only when the look at the photo said that nothing does."""
        facts = (self.report or {}).get("facts") or {}
        return facts.get("glows") != []

    def colour(self, data, t):
        """The colours of the photo and the drawn sides on the finished model."""
        names = (self.report or {}).get("drawn") or []
        if not self.on or not names or not t.get("camera") or self.run.left() < 60:
            return data
        try:
            (self.run.d / "unpainted.glb").write_bytes(data)
        except OSError:
            pass                                            # only for trying out changes of the paint
        from . import photo_match

        def go(check):
            return photo_match.paint(data, Image.open(self.run.d / "view_front.png"), t["camera"],
                                     {v: Image.open(self.run.d / f"drawn_{v}.png") for v in names}, lamps=self.lamps(), check=check)
        out, ok = self.attempt("Matching the colours to the photo", go, 30)
        if not ok:
            return data
        self.report["paint"] = out[1]
        if not out[1]["done"]:
            return data
        from . import keep
        sharp = self.fine(out[0], t, names)
        best, ok = self.attempt("Comparing the new paint with the model's own", lambda _: keep.choose(data, {"sharp": sharp, "colours": out[0]}), 20)
        if not ok:
            return sharp
        out[1].update(best[1])
        return best[0]

    def fine(self, data, t, names):
        """The sharp paint of the photo and the drawn sides, once the colours are right."""
        found = self.report["paint"]
        if not found["done"] or self.run.left() < 60:
            return data
        from . import detail

        def go(check):
            return detail.detail(data, Image.open(self.run.d / "view_front.png"), t["camera"],
                                 {v: Image.open(self.run.d / f"drawn_{v}.png") for v in names}, found["cameras"], check=check, lamps=self.lamps())
        out, ok = self.attempt("Painting the hidden sides sharply", go, 30)
        if ok:
            self.report["fine"] = out[1]
        return out[0] if ok else data

    def last_look(self, data, pick):
        """Step 5: the finished model once more."""
        if not self.report or not self.on or self.run.left() < 30:
            return
        self.step("A last look at the finished model", 0.97)
        v, _ = self.attempt("The last look at the finished model",
                            lambda _: tidy(self.hooks.inspect(self.run, self.report["facts"], {"glb": data})), 10)
        if v:
            self.report["finished"][str(pick)] = v
            if not v["ok"] and self.passed({"try": pick}):
                self.notes.append(f"The finished model of try {pick + 1} may have a mistake: " + "; ".join(v["problems"]))


def tidy(v):
    """A verdict in the shape the rest relies on, or None when the inspector had no opinion."""
    if not isinstance(v, dict) or "ok" not in v:
        return None
    return {**v, "ok": bool(v["ok"]), **{k: [str(x) for x in v[k]] if isinstance(v.get(k), (list, tuple)) else [] for k in ("problems", "doubts")}}


def with_drawn(run, job, names):
    """The drawn views of a try, put where ComfyUI reads them -> the `drawn` argument of the graphs."""
    for v in names:
        shutil.copyfile(run.d / f"drawn_{v}.png", run.src / f"drawn_{v}.png")
    return {v: (f"{job}/drawn_{v}.png", graphs.DRAWN_STRENGTH) for v in names}


def make_tries(run, extra, kind, files, o, job, lora, drawn, step):
    """Step 3: half of the tries from the photo alone, half with the drawn views; when the inspector rejects all of them, one more
    round with other seeds, if there is time -> the rows of scores, with files try_<number> in the job's folder."""
    rows, group, first = [], 0, 0
    names = sorted(drawn)
    for turn in (0, 1):
        halves = [(o["tries"] - o["tries"] // 2, []), (o["tries"] // 2, names)] if names else [(o["tries"], [])]
        step(f"Making {o['tries']} {'more ' if turn else ''}tries", 0.20 + 0.15 * turn)
        began, new, places, trouble = run.left(), [], {}, None
        for n, use in halves:
            seed = (o["seed"] + 1000 * group) % graphs.SEED_MAX
            place = job if group == 0 else f"{job}/group_{group}"
            out = run.dst if group == 0 else run.dst / f"group_{group}"

            def go(check, n=n, use=use, seed=seed, place=place):
                run.comfy.run(graphs.tries_graph(kind, files, n, seed, place, lora, o["adapter_strength"], with_drawn(run, job, use)), check)
            if turn or use:                                 # the first tries from the photo are the job itself; the others are extra
                _, ok = extra.attempt("Making tries " + ("with the drawn sides" if use else "a second time"), go, FINISH)
            else:
                ok = True
                try:
                    go(run.check)
                except RuntimeError as e:
                    if not names or "SYOK_NO_SHAPE" not in str(e):
                        raise
                    trouble, ok = e, False
            for t in json.loads((out / "scores.json").read_text())["tries"] if ok else []:
                number = first + t["try"]
                for ext in ("png", "safetensors"):
                    shutil.copyfile(out / f"try_{t['try']}.{ext}", run.d / f"try_{number}.{ext}")
                places[number] = {"folder": out, "number": t["try"]}
                new.append({**t, "try": number, "seed": seed, "drawn": use})
            group, first = group + 1, first + n
        if not rows and not new:
            raise trouble or RuntimeError("SYOK_NO_SHAPE: none of the tries found a shape in this picture.")
        rows += new
        if turn:
            extra.wanted += o["tries"]
        if not new or extra.inspect(new, places) or turn:
            break
        if run.left() < 1.2 * (began - run.left()) + FINISH:
            extra.notes.append("All tries were rejected and too little time was left for a second round.")
            break
    return rows


NO_CHANGE = "Your change could not be drawn, so no model was made. Say it in other words, or try again."


def change(d, job, comfy, check, options):
    """Remix: view_front.png becomes the changed object; everything after this step takes it for the photo. When the change cannot be
    drawn the run ends here: a copy of the old model is not what was asked for, and it would cost as much as the new one."""
    prep.on_grey(Image.open(d / "view_front.png")).save(comfy.input / job / "before.png", compress_level=1)
    try:
        comfy.run(graphs.change_graph(f"{job}/before.png", options["change"], options["seed"], f"{job}/new"), check)
        pic, m = (Image.open(sorted((comfy.output / job).glob(f"new_{x}_0*.png"))[-1]) for x in ("changed", "mask_changed"))
        done, _ = prep.prepare("photo", {"front": pic.convert("RGBA")}, {"front": np.asarray(m.convert("L").resize(pic.size), np.float32) / 255})
    except (Stop, jobs.JobError):
        raise
    except Exception as e:
        print("NO CHANGE:", type(e).__name__, str(e)[:1500], flush=True)
        raise Stop(NO_CHANGE) from None
    pic.convert("RGB").save(d / "changed.png", compress_level=3)
    done["front"].save(d / "view_front.png", compress_level=1)


def clean(d, job, views, kind, comfy, check, warned):
    """in_<view>.png -> view_<view>.png. Pictures that already have a transparent background keep their own cut-out."""
    pictures = {v: Image.open(d / f"in_{v}.png").convert("RGBA") for v in views}
    masks = {v: prep.own_mask(im) for v, im in pictures.items()}
    todo = [v for v in views if masks[v] is None]
    if todo:
        for v in todo:
            pictures[v].convert("RGB").save(comfy.input / job / f"in_{v}.png", compress_level=1)
        comfy.run(graphs.mask_graph({v: f"{job}/in_{v}.png" for v in todo}, f"{job}/mask"), check)
        for v in todo:
            m = Image.open(sorted((comfy.output / job).glob(f"mask_{v}_*.png"))[-1]).convert("L").resize(pictures[v].size)
            masks[v] = np.asarray(m, np.float32) / 255
    done, warnings = prep.prepare(kind, pictures, masks)
    for v, im in done.items():
        im.save(d / f"view_{v}.png", compress_level=1)
    warned(warnings)
