"""Job folders on the jobs volume: one folder per job, files only, deleted after 24 hours.

    job.json        the request, the state and the results the page shows
    in_<view>.png   the pictures (re-encoded: no metadata, no file names)
    view_<view>.png the cleaned pictures the model saw
    drawn_<name>.png, refused_<name>.png   the hidden sides drawn by the engine: used, or not used because a part did not fit
    try_<n>.png / try_<n>.safetensors    preview and state of every try
    model_<n>.glb   the finished model made from try n
"""
import json
import os
import re
import secrets
import shutil
import time
from pathlib import Path

from . import graphs, models, prep

TTL = 24 * 3600
ID = re.compile(r"^[0-9a-f]{32}$")
TRIES = (1, 8, 4)                             # smallest, largest, default
TRIANGLES = (1000, 700_000, 200_000)
HEIGHT_MM = (1.0, 5000.0)
TEXTURES = (1024, 2048, 4096)
MAX_WAITING = 5                               # jobs queued or running at once: one press too many must not cost a lot
LOST_AFTER = 900                              # a run that said nothing for this long (on top of its time limit) is dead


class JobError(Exception):
    def __init__(self, message, status=400):
        super().__init__(message)
        self.status = status


def _whole(value, name, lo, hi, default):
    if value in (None, ""):
        return default
    if isinstance(value, bool) or not re.fullmatch(r"\d{1,10}", str(value).strip()):
        raise JobError(f"{name} must be a whole number from {lo} to {hi}.")
    n = int(value)
    if not lo <= n <= hi:
        raise JobError(f"{name} must be from {lo} to {hi}.")
    return n


def _yes(value, name):
    v = str(value if value is not None else "").strip().lower()
    if v in ("", "no", "false", "0"):
        return False
    if v in ("yes", "true", "1", "on"):
        return True
    raise JobError(f"{name} must be yes or no.")


CHANGE_MAX = 300                              # characters of the sentence that says what to change (Remix)


def settings(tries=None, detail=None, triangles=None, texture=None, seed=None, height_mm=None, watertight=None, adapter=None,
             adapter_strength=None, check=None, change=None):
    """Form fields (text) -> checked settings, or JobError with a plain message."""
    d = str(detail or "standard").strip().lower()
    if d not in graphs.DETAIL:
        raise JobError(f"detail must be one of {', '.join(graphs.DETAIL)}.")
    out = {"tries": _whole(tries, "tries", *TRIES), "detail": d, "triangles": _whole(triangles, "triangles", *TRIANGLES),
           "seed": _whole(seed, "seed", 0, graphs.SEED_MAX, None), "watertight": _yes(watertight, "watertight"), "height_mm": None,
           "adapter": None, "adapter_strength": 1.0, "check": str(check or "full").strip().lower(),
           "change": " ".join(str(change or "").split()) or None}
    if out["check"] not in ("full", "off"):
        raise JobError("check must be full or off.")
    if out["change"] and (len(out["change"]) > CHANGE_MAX or not out["change"].isprintable()):
        raise JobError(f"Say the change in at most {CHANGE_MAX} plain characters.")
    out["texture"] = _whole(texture, "texture", TEXTURES[0], TEXTURES[-1], 2048)
    if out["texture"] not in TEXTURES:
        raise JobError(f"texture must be one of {', '.join(map(str, TEXTURES))}.")
    if out["seed"] is None:
        out["seed"] = secrets.randbelow(graphs.SEED_MAX)
    if out["watertight"] and d == "fast":
        raise JobError("Watertight needs detail standard or high.")
    if height_mm not in (None, ""):
        out["height_mm"] = _number(height_mm, "height_mm", *HEIGHT_MM)
    if adapter:
        if not models.ADAPTER_NAME.match(str(adapter)):
            raise JobError("adapter names use small letters, digits, - and _ only.")
        out["adapter"] = str(adapter)
        if adapter_strength not in (None, ""):
            out["adapter_strength"] = _number(adapter_strength, "adapter_strength", 0.0, 2.0)
    return out


def _number(value, name, lo, hi):
    if not re.fullmatch(r"\d{1,6}(\.\d{1,6})?", str(value).strip()) or not lo <= float(value) <= hi:
        raise JobError(f"{name} must be a number from {lo:g} to {hi:g}.")
    return float(value)


def folder(root, job):
    if not isinstance(job, str) or not ID.match(job):
        raise JobError("Unknown job.", 404)
    d = Path(root) / job
    try:
        if time.time() - json.loads((d / "job.json").read_text())["created"] < TTL:
            return d
    except (OSError, ValueError, KeyError):
        pass
    raise JobError("Unknown job (jobs are deleted after 24 hours).", 404)


def load(root, job):
    return json.loads((folder(root, job) / "job.json").read_text())


def save(root, job, meta):
    d = folder(root, job)
    meta["updated"] = time.time()
    tmp = d / f"job.json.{secrets.token_hex(4)}"
    tmp.write_text(json.dumps(meta))
    os.replace(tmp, d / "job.json")


def update(root, job, **kw):
    meta = load(root, job)
    meta.update(kw)
    save(root, job, meta)
    return meta


def busy(root, limit):
    """Jobs queued or running now."""
    n = 0
    for p in Path(root).glob("*/job.json"):
        try:
            m = json.loads(p.read_text())
        except (OSError, ValueError):
            continue
        n += m.get("state") in ("queued", "running") and time.time() - m.get("updated", 0) < limit + LOST_AFTER
    return n


def create(root, pictures, options, limit=600):
    """pictures: {view: bytes}. Reads every picture (which checks it) before anything is stored -> job id."""
    names = set(pictures)
    kind = "photo" if names == {"photo"} else "sheet"
    if kind == "sheet" and ("photo" in names or "front" not in names or len(names) < 2 or names - set(graphs.VIEWS)):
        raise JobError("Send one picture as photo, or a character sheet as front plus at least one of left, back and right.")
    if kind == "sheet" and options.get("change"):
        raise JobError("A change in words works with one picture, not with a character sheet.")
    try:
        images = {("front" if v == "photo" else v): prep.read_picture(b, v) for v, b in pictures.items()}
    except prep.PictureError as e:
        raise JobError(str(e)) from None
    if busy(root, limit) >= MAX_WAITING:
        raise JobError(f"{MAX_WAITING} jobs are already waiting. Try again when one has finished.", 429)
    job = secrets.token_hex(16)
    d = Path(root) / job
    d.mkdir(parents=True)
    try:
        for v, im in images.items():
            im.save(d / f"in_{v}.png", compress_level=3)
        now = time.time()
        meta = {"job": job, "created": now, "updated": now, "kind": kind, "views": sorted(images, key=graphs.VIEWS.index),
                "options": options, "state": "queued", "step": "Waiting for a GPU", "progress": 0.0, "warnings": [], "tries": [],
                "best": None, "models": {}, "inspector": None, "want": None, "seconds": 0.0, "error": None}
        (d / "job.json").write_text(json.dumps(meta))
    except Exception:
        shutil.rmtree(d, ignore_errors=True)
        raise
    return job


def start_refine(root, job, number, limit=600):
    """Queue a finished model from another try. A second press on the same try, or while a run is going, is refused."""
    meta = load(root, job)
    if isinstance(number, bool) or not isinstance(number, int):
        raise JobError("Send JSON like {\"try\": 2}.")
    if _alive(meta, limit):
        raise JobError("This job is still running.", 409)
    if number not in [t["try"] for t in meta["tries"]]:
        raise JobError("There is no such try in this job.", 404)
    if str(number) in meta["models"]:
        raise JobError("This try already has its finished model.", 409)
    if busy(root, limit) >= MAX_WAITING:
        raise JobError(f"{MAX_WAITING} jobs are already waiting. Try again when one has finished.", 429)
    return update(root, job, state="queued", step="Waiting for a GPU", progress=0.0, want=number, error=None)


def _alive(meta, limit):
    return meta["state"] in ("queued", "running") and time.time() - meta["updated"] < limit + LOST_AFTER


def public(root, job, usd, limit=600):
    """What GET /jobs/{id} answers. usd(seconds) -> the estimate."""
    m = load(root, job)
    if m["state"] in ("queued", "running") and not _alive(m, limit):
        m.update(state="error", error="The run stopped without an answer. Press again to start a new one.")
    tries = [{k: t[k] for k in ("try", "score", "outline", "picture", "health", "checks")} |
             {"preview": f"/jobs/{job}/preview/{t['try']}.png", "model": str(t["try"]) in m["models"]} for t in m["tries"]]
    return {"job": job, "kind": m["kind"], "state": m["state"], "step": m["step"], "progress": round(m["progress"], 3),
            "warnings": m["warnings"], "tries": tries, "best": m["best"], "models": m["models"], "inspector": m.get("inspector"), "times": m.get("times") or [], "options": m["options"],
            "seconds": round(m["seconds"], 1), "usd_estimate": usd(m["seconds"]), "error": m["error"], "expires": m["created"] + TTL}


def file(root, job, name):
    p = folder(root, job) / name
    if not p.is_file():
        raise JobError("Not ready yet.", 409)
    return p


def delete(root, job):
    shutil.rmtree(folder(root, job), ignore_errors=True)


def sweep(root, now=None):
    """Delete every job older than 24 hours, and folders without a readable job file that are that old."""
    now, n = now or time.time(), 0
    for d in Path(root).iterdir():
        if not d.is_dir() or not ID.match(d.name):
            continue
        try:
            born = json.loads((d / "job.json").read_text())["created"]
        except (OSError, ValueError, KeyError):
            born = d.stat().st_mtime
        if now - born >= TTL:
            shutil.rmtree(d, ignore_errors=True)
            n += 1
    return n
