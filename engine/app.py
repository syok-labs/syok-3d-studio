"""Syok 3D engine (based on Microsoft TRELLIS.2) on the person's own Modal account.

    modal deploy app.py                                # from this folder (engine/); builds the image, free of GPU time
    modal run app.py::fetch                            # once: the single-photo model files, about 14 GB (CPU only)
    modal run app.py::fetch --sets photo,sheet         # + the character-sheet files, about 26 GB in all
    modal run app.py::fetch --sets understand          # + the files for check=full, about 41 GB more
    modal run app.py::health                           # free: which files are there
    modal run app.py::make --photo chair.png --out chair.glb       # PAID: one model (add --tries 1 for the cheapest)

Settings, read where `modal deploy` runs:
    SYOK_3D_GPU            L40S (default, 48 GB). A10 (24 GB) is cheaper but NOT tested: it may run out of memory.
    SYOK_3D_MAX_SECONDS    hard limit of GPU seconds for one run (default 600)
    SYOK_3D_MAX_MACHINES   GPU machines at once (default 1)
    SYOK_3D_IDLE_SECONDS   seconds a machine waits for the next job before it switches off (default 60; it is billed)
"""
import json
import os
import shutil
import sys
import time
from pathlib import Path

import modal

HERE = Path(__file__).resolve().parent
OPT = "/opt/syok/engine"
sys.path.insert(0, OPT if Path(OPT).is_dir() else str(HERE))
from syok3d import cost  # noqa: E402

COMFYUI = ("https://github.com/Comfy-Org/ComfyUI.git", "03d670becbc2b198c19a150d436eeea2b853e2a0")                 # v0.45.5
EXPORTER = ("https://github.com/voyager-so/comfyui-voyager-trellis.git", "777b5b0ce3d7ca2027578e5c3d67761721c46159")  # 0.1.0, MIT
COMFY, MODELS, JOBS = "/opt/ComfyUI", "/models", "/jobs"

GPU = os.environ.get("SYOK_3D_GPU", "L40S")
CORES, MEMORY_GIB, MEMORY_MAX_GIB = 4.0, 32, 80      # a character sheet needs far more RAM than one photo (see README, "Memory")
MAX_SECONDS = int(os.environ.get("SYOK_3D_MAX_SECONDS", "600"))
MACHINES = int(os.environ.get("SYOK_3D_MAX_MACHINES", "1"))
IDLE = int(os.environ.get("SYOK_3D_IDLE_SECONDS", "60"))
if not 60 <= MAX_SECONDS <= 3600 or not 1 <= MACHINES <= 4 or not 2 <= IDLE <= 300:
    raise SystemExit("SYOK_3D_MAX_SECONDS must be 60-3600, SYOK_3D_MAX_MACHINES 1-4 and SYOK_3D_IDLE_SECONDS 2-300.")
BOOT = 180                                           # seconds allowed for starting a machine in the "at most" number (not measured yet)
GRACE = 60                                           # Modal ends the call this long after our own limit, whatever happens
cost.per_second(GPU)                                 # an unknown GPU name stops here, before anything is built
SETTINGS = {k: str(v) for k, v in (("SYOK_3D_GPU", GPU), ("SYOK_3D_MAX_SECONDS", MAX_SECONDS), ("SYOK_3D_MAX_MACHINES", MACHINES),
                                   ("SYOK_3D_IDLE_SECONDS", IDLE))}

app = modal.App("syok-3d-engine")
models_volume = modal.Volume.from_name("syok-3d-models", create_if_missing=True)
jobs_volume = modal.Volume.from_name("syok-3d-jobs", create_if_missing=True)


def _clone(repo, into):
    return f"git clone -q {repo[0]} {into} && cd {into} && git checkout -q {repo[1]} && rm -rf .git"


def _code(img):
    """Our own code, copied into the image (copy=True: the build steps after it use it)."""
    return (img.add_local_dir(HERE / "syok3d", f"{OPT}/syok3d", copy=True, ignore=["__pycache__"])
            .add_local_file(HERE / "api.py", f"{OPT}/api.py", copy=True)
            .add_local_dir(HERE / "comfy_nodes", f"{OPT}/comfy_nodes", copy=True, ignore=["**/__pycache__"]))


image = _code(
    modal.Image.debian_slim(python_version="3.12")
    # clang: Modal's Python was built with it, so pip calls clang++ for the one package that has no ready-made file (meshoptimizer)
    .apt_install("git", "libgl1", "libglib2.0-0", "clang")
    .add_local_file(HERE / "requirements-gpu.txt", "/tmp/requirements-gpu.txt", copy=True)
    .run_commands(_clone(COMFYUI, COMFY), _clone(EXPORTER, f"{COMFY}/custom_nodes/comfyui-voyager-trellis"))
    # Exact versions of everything ComfyUI and the exporter ask for: the set the tests ran with.
    .run_commands("pip install -r /tmp/requirements-gpu.txt", f"pip install -r {COMFY}/requirements.txt -c /tmp/requirements-gpu.txt",
                  f"pip install -r {COMFY}/custom_nodes/comfyui-voyager-trellis/requirements.txt -c /tmp/requirements-gpu.txt")
).run_commands(
    f"ln -s {OPT}/comfy_nodes/syok_engine {COMFY}/custom_nodes/syok_engine",
    # Fail the free CPU build, not a paid GPU run: a node pack that does not load, or anything with a forbidden licence.
    f"cd {COMFY} && (python main.py --cpu --quick-test-for-ci > /tmp/quick.log 2>&1; r=$?; tail -40 /tmp/quick.log; exit $r)",
    "! grep -q 'IMPORT FAILED' /tmp/quick.log",
    f"cd {OPT} && python -m syok3d.guard --site --comfy {COMFY}",
).env({**SETTINGS, "PYTHONPATH": OPT})

light = _code(modal.Image.debian_slim(python_version="3.12").pip_install(
    "numpy==2.5.5", "scipy==1.18.1", "pillow==13.0.0", "fastapi==0.168.5", "python-multipart==0.0.37", "huggingface_hub==2.8.0")
).env({**SETTINGS, "PYTHONPATH": OPT})


def usd(seconds):
    return cost.usd(seconds, GPU, CORES, MEMORY_GIB)


def most():
    """The dearest one run can be: Modal's own time limit, an allowance for starting the machine (Modal bills that too, before our
    clock runs), the wait before it goes off, and all the memory allowed."""
    return cost.usd(BOOT + MAX_SECONDS + GRACE + IDLE, GPU, CORES, MEMORY_MAX_GIB)


def flag(which):
    return Path(MODELS) / f".fetching-{which}"


def files_state(which):
    from syok3d import models
    if not models.missing(MODELS, which):
        return "ready"
    f = flag(which)
    # a download that died leaves its flag behind: after its own time limit it no longer counts
    return "downloading" if f.is_file() and time.time() - f.stat().st_mtime < FETCH_LIMIT else "missing"


FETCH_LIMIT = 2 * 3600
_comfy = None


@app.function(image=image, gpu=GPU, cpu=CORES, memory=(MEMORY_GIB * 1024, MEMORY_MAX_GIB * 1024), volumes={MODELS: models_volume, JOBS: jobs_volume},
              timeout=MAX_SECONDS + GRACE, max_containers=MACHINES, scaledown_window=IDLE, retries=0)
def gpu_run(job: str):
    """The PAID step. ComfyUI stays up between jobs on a warm machine, so the models are loaded once."""
    global _comfy
    from syok3d import runner, understand
    if _comfy is None:
        models_volume.reload()
        _comfy = runner.Comfy(COMFY, MODELS)
    jobs_volume.reload()

    def reload():
        try:
            jobs_volume.reload()
        except Exception as e:              # a file is open right now: the next check, 5 s later, sees the change
            print("jobs volume not reloaded:", e)

    return runner.run(JOBS, job, _comfy, MODELS, MAX_SECONDS, jobs_volume.commit, reload,
                      call=modal.current_function_call_id(), hooks=understand.Gatekeeper())


@app.function(image=light, volumes={MODELS: models_volume}, cpu=4, memory=4096, timeout=FETCH_LIMIT, max_containers=1)
def fetch_models(which: str):
    """Download one set from its pinned revisions; size and sha256 are checked before a file is put in place. CPU only."""
    from huggingface_hub import hf_hub_download
    from syok3d import guard, models
    todo = models.wanted([which])
    models_volume.reload()
    flag(which).write_text("")
    models_volume.commit()
    got, tmp = [], Path(MODELS) / f".partial-{which}"
    try:
        for m in todo:
            dest = Path(MODELS) / m["folder"] / m["file"]
            if dest.is_file() and dest.stat().st_size == m["size"]:
                got.append(f"{m['folder']}/{m['file']}: already there")
                continue
            p = Path(hf_hub_download(m["repo_id"], m["path"], revision=m["revision"], local_dir=str(tmp)))
            models.verify(p, m)
            dest.parent.mkdir(parents=True, exist_ok=True)
            os.replace(p, dest)
            models_volume.commit()
            got.append(f"{m['folder']}/{m['file']}: {m['size'] / 1e9:.2f} GB, sha256 ok, licence {m['licence']}")
        shutil.rmtree(tmp, ignore_errors=True)
        bad = guard.check_models_folder(MODELS)
        if bad:
            raise RuntimeError("Licence guard: " + "; ".join(bad))
    finally:
        flag(which).unlink(missing_ok=True)
        models_volume.commit()
    return got


@app.function(image=light, volumes={MODELS: models_volume}, cpu=1, timeout=300)
def report():
    from syok3d import models
    models_volume.reload()
    return {"app": "syok-3d-engine", "gpu": GPU, "models": {s: files_state(s) for s in models.SETS},
            "missing": {s: models.missing(MODELS, s) for s in models.SETS}, "adapters": models.adapters(MODELS),
            "usd_per_gpu_second": round(cost.per_second(GPU, CORES, MEMORY_GIB), 7), "usd_per_run_at_most": most()}


@app.function(image=light, volumes={JOBS: jobs_volume}, schedule=modal.Period(hours=1), timeout=300)
def sweep_old_jobs():
    from syok3d import jobs
    jobs_volume.reload()
    n = jobs.sweep(JOBS)
    jobs_volume.commit()
    return n


@app.function(image=light, volumes={MODELS: models_volume, JOBS: jobs_volume}, cpu=1, memory=1024, timeout=300, max_containers=1)
@modal.concurrent(max_inputs=8)
@modal.asgi_app(requires_proxy_auth=True)
def web():
    import api

    def reload():
        for v in (jobs_volume, models_volume):
            try:
                v.reload()
            except Exception as e:          # a download of a finished model is being sent: the files already seen stay valid
                print("volume not reloaded:", e)

    return api.build(JOBS, MODELS, gpu_run.spawn, fetch_models.spawn, files_state, usd, most(), MAX_SECONDS, GPU, reload, jobs_volume.commit)


@app.function(image=light, volumes={JOBS: jobs_volume}, cpu=1, timeout=300)
def new_job(pictures: dict, options: dict):
    from syok3d import jobs
    jobs_volume.reload()
    job = jobs.create(JOBS, pictures, jobs.settings(**options), MAX_SECONDS)
    jobs_volume.commit()
    return job


@app.function(image=light, volumes={JOBS: jobs_volume}, cpu=1, timeout=300)
def read_job(job: str, name: str = ""):
    from syok3d import jobs
    jobs_volume.reload()
    return jobs.file(JOBS, job, name).read_bytes() if name else jobs.public(JOBS, job, usd, MAX_SECONDS)


@app.function(image=light, volumes={JOBS: jobs_volume}, cpu=1, timeout=300)
def queue_try(job: str, number: int):
    from syok3d import jobs
    jobs_volume.reload()
    jobs.start_refine(JOBS, job, number, MAX_SECONDS)
    jobs_volume.commit()


# ---------------------------------------------------------------- commands for a terminal or a GitHub workflow

@app.local_entrypoint()
def fetch(sets: str = "photo"):
    from syok3d import models
    chosen = [s.strip() for s in sets.split(",") if s.strip()]
    models.wanted(chosen)
    for s in chosen:
        print("\n".join(fetch_models.remote(s)))


@app.local_entrypoint()
def health():
    print(json.dumps(report.remote(), indent=1))


def _save(job, out):
    st = read_job.remote(job)
    print(json.dumps(st, indent=1))
    folder = Path(out).resolve().parent
    seen = st.get("inspector") or {}
    for name in ["changed.png"] * bool(st["state"] == "done" and st["options"].get("change")) + [f"drawn_{v}.png" for v in seen.get("drawn", [])] + [f"refused_{v}.png" for v in seen.get("refused", [])]:
        (folder / f"{Path(out).stem}-{name}").write_bytes(read_job.remote(job, name))
    for t in st["tries"]:
        (folder / f"{Path(out).stem}-try{t['try'] + 1}.png").write_bytes(read_job.remote(job, f"try_{t['try']}.png"))
    if st["state"] != "done":
        raise SystemExit(st["error"] or "The run did not finish.")
    try:                                                    # the model before the photo's paint: a change of the paint step can be tried on it for free
        (folder / f"{Path(out).stem}-unpainted.glb").write_bytes(read_job.remote(job, "unpainted.glb"))
    except Exception:
        print("(no unpainted model was kept)")
    return st


@app.local_entrypoint()
def make(photo: str = "", front: str = "", left: str = "", back: str = "", right: str = "", out: str = "model.glb", tries: int = 4,
         detail: str = "standard", triangles: int = 200000, texture: int = 2048, seed: int = -1, height_mm: float = 0.0, watertight: bool = False,
         check: str = "full", change: str = ""):
    """PAID. One picture (--photo) or a character sheet (--front --left --back --right) -> a GLB and a picture of every try.
    --change "make it a blue robot wolf": the object in the picture is changed so first (Remix)."""
    sent = {k: Path(p).read_bytes() for k, p in (("photo", photo), ("front", front), ("left", left), ("back", back), ("right", right)) if p}
    options = {"tries": str(tries), "detail": detail, "triangles": str(triangles), "texture": str(texture), "seed": str(seed) if seed >= 0 else "",
               "height_mm": f"{height_mm:.3f}" if height_mm else "", "watertight": "yes" if watertight else "", "check": check,
               "change": change}
    job = new_job.remote(sent, options)
    print("JOB ID:", job)
    began = time.time()
    gpu_run.remote(job)
    st = _save(job, out)
    Path(out).write_bytes(read_job.remote(job, f"model_{st['best']}.glb"))
    print(f"Saved {out}. {time.time() - began:.0f} s in all, {st['seconds']} GPU seconds, about US${st['usd_estimate']:.4f} "
          f"+ up to US${usd(IDLE):.4f} while the machine waits before it switches off.")


@app.local_entrypoint()
def refine(job: str, number: int, out: str = "model.glb"):
    """PAID, shorter: finish another try of a job made in the last 24 hours. --number as printed on the try's picture (1, 2, ...)."""
    queue_try.remote(job, number - 1)
    gpu_run.remote(job)
    _save(job, out)
    Path(out).write_bytes(read_job.remote(job, f"model_{number - 1}.glb"))
    print("Saved", out)
