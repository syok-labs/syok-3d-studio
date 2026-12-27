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


def run(root, job, comfy, models_dir, limit=600, commit=lambda: None, reload=lambda: None, clock=time.monotonic, call=None):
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

    def step(text, progress):
        jobs.update(root, job, state="running", step=text, progress=progress, seconds=before + clock() - began)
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
        files = {v: f"{job}/view_{v}.png" for v in views}
        for v in views:
            shutil.copyfile(d / f"view_{v}.png", src / f"view_{v}.png")
        if meta["want"] is None:
            step(f"Making {o['tries']} tries", 0.20)
            comfy.run(graphs.tries_graph(kind, files, o["tries"], o["seed"], job, lora, o["adapter_strength"]), check)
            scores = json.loads((dst / "scores.json").read_text())
            for t in scores["tries"]:
                for ext in ("png", "safetensors"):
                    shutil.copyfile(dst / f"try_{t['try']}.{ext}", d / f"try_{t['try']}.{ext}")
            meta = jobs.update(root, job, tries=scores["tries"], best=scores["best"])
            if len(scores["tries"]) < o["tries"]:
                gone = o["tries"] - len(scores["tries"])
                meta = jobs.update(root, job, warnings=meta["warnings"] + [f"{gone} of {o['tries']} tries came out empty and were dropped."])
            pick = scores["best"]
        else:
            pick = meta["want"]
            shutil.copyfile(d / f"try_{pick}.safetensors", dst / f"try_{pick}.safetensors")
        step(f"Finishing try {pick + 1}", 0.55)
        for old in dst.glob("model_*.glb"):
            old.unlink()
        comfy.run(graphs.refine_graph(kind, files, f"{job}/try_{pick}.safetensors", o["seed"], f"{job}/model", o["detail"], o["triangles"],
                                      o["texture"], o["watertight"], lora, o["adapter_strength"]), check)
        made = sorted(dst.glob("model_*.glb"))
        if not made:
            raise RuntimeError("ComfyUI finished without a GLB.")
        step("Checking the file", 0.95)
        t = next(t for t in meta["tries"] if t["try"] == pick)
        data, facts = glb.finish(made[-1].read_bytes(), t["turn"], o["height_mm"])
        (d / f"model_{pick}.glb.tmp").write_bytes(data)
        (d / f"model_{pick}.glb.tmp").replace(d / f"model_{pick}.glb")
        facts["turned"] = t["turn"]
        notes = list(meta["warnings"])
        if o["watertight"] and not facts["watertight"]:
            notes.append(f"The model of try {pick + 1} is not fully closed ({facts['open_edges']} open and {facts['bad_edges']} bad edges). "
                         "Run Make printable in the studio before printing.")
        jobs.update(root, job, state="done", step="Done", progress=1.0, want=None, warnings=notes, error=None,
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
