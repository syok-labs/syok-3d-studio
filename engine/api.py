"""The HTTP face of the engine (FastAPI, no Modal import, so it can be tested with TestClient). app.web() puts it behind
Modal's proxy token: a call without the token never reaches this code.

    GET    /health                     state of the model files, limits, choices
    POST   /setup?set=photo|sheet|understand  download the missing model files (CPU only)
    POST   /jobs                       multipart: photo, or front + left/back/right; tries, detail, triangles, texture, seed,
                                       height_mm, watertight, adapter, adapter_strength, change (a sentence: the object is
                                       changed so before it is made) -> {"job"}; starts the PAID run
    GET    /jobs/{id}                  state, step, progress, tries with scores, seconds, estimated US$
    GET    /jobs/{id}/preview/{n}.png  picture of try n
    GET    /jobs/{id}/model.glb        the finished model (?try=n for another finished try)
    POST   /jobs/{id}/refine           {"try": n} -> finishes another try (PAID, much shorter)
    DELETE /jobs/{id}                  deletes the job; a run in progress is stopped within seconds
Errors are always {"error": "plain sentence"}."""
from fastapi import FastAPI, File, Form, Request, UploadFile
from fastapi.exceptions import RequestValidationError
from fastapi.responses import FileResponse, JSONResponse

from syok3d import NAME, VERSION, graphs, jobs, models, prep

FIELDS = ("photo", *graphs.VIEWS)
MAX_BODY = 4 * prep.MAX_BYTES + 2 ** 20
NO_STORE = {"Cache-Control": "no-store", "X-Content-Type-Options": "nosniff"}


class BodyLimit:
    """Refuse a too large (or endless) request before it is read to disk."""

    def __init__(self, app, limit):
        self.app, self.limit = app, limit

    async def __call__(self, scope, receive, send):
        if scope["type"] == "http" and scope["method"] in ("POST", "PUT", "PATCH"):
            size = dict(scope["headers"]).get(b"content-length", b"")
            if not size.isdigit():
                return await JSONResponse({"error": "The request needs a Content-Length."}, 411)(scope, receive, send)
            if int(size) > self.limit:
                return await JSONResponse({"error": "The pictures are too large (20 MB each)."}, 413)(scope, receive, send)
        return await self.app(scope, receive, send)


def build(root, models_dir, spawn, fetch, state, usd, most, limit=600, gpu="", before_read=lambda: None, after_write=lambda: None):
    """spawn(job) starts the GPU run, fetch(set) the download, state(set) -> "ready" | "downloading" | "missing",
    usd(seconds) -> the estimate, most = the dearest one run can be (US$)."""
    app = FastAPI(title=NAME, docs_url=None, redoc_url=None, openapi_url=None)
    app.add_middleware(BodyLimit, limit=MAX_BODY)

    @app.exception_handler(jobs.JobError)
    async def _known(request, e):
        return JSONResponse({"error": str(e)}, e.status, NO_STORE)

    @app.exception_handler(RequestValidationError)
    async def _form(request, e):
        return JSONResponse({"error": "The form could not be read. Check the field names and types."}, 400, NO_STORE)

    def ready(kind):
        s = state(kind)
        if s == "ready":
            return
        name = {"photo": "single photo", "sheet": "character sheet"}.get(kind, "checking and drawing")
        if s == "downloading":
            raise jobs.JobError(f"The {name} model files are still downloading. Try again in a few minutes.", 409)
        raise jobs.JobError(f"The {name} model files are not on your Modal account yet. Run the setup step for them first.", 409)

    def launch(job):
        after_write()
        try:
            spawn(job)
        except Exception:
            jobs.update(root, job, state="error", step="Stopped", want=None, error="The run could not start on your Modal account. Try again.")
            after_write()
            raise jobs.JobError("The run could not start on your Modal account. Try again.", 502) from None

    @app.get("/health")
    def health():
        before_read()
        return {"ok": True, "app": "syok-3d-engine", "name": NAME, "version": VERSION, "models": {s: state(s) for s in models.SETS},
                "gpu": gpu, "adapters": models.adapters(models_dir),
                "limits": {"picture_mb": prep.MAX_BYTES // 2 ** 20, "tries": list(jobs.TRIES), "triangles": list(jobs.TRIANGLES),
                           "height_mm": list(jobs.HEIGHT_MM), "keep_hours": jobs.TTL // 3600, "gpu_seconds_per_run": limit,
                           "usd_per_run_at_most": most, "change": jobs.CHANGE_MAX},
                "detail": list(graphs.DETAIL), "texture": list(jobs.TEXTURES), "views": list(graphs.VIEWS)}

    @app.post("/setup")
    def setup(set: str = "photo"):
        if set not in models.SETS:
            raise jobs.JobError(f"set must be one of {', '.join(models.SETS)}.")
        before_read()
        s = state(set)
        if s == "missing":
            fetch(set)
            s = "downloading"
        return {"set": set, "models": s}

    @app.post("/jobs")
    def make(photo: UploadFile = File(None), front: UploadFile = File(None), left: UploadFile = File(None),
             back: UploadFile = File(None), right: UploadFile = File(None), tries: str = Form(None), detail: str = Form(None),
             triangles: str = Form(None), texture: str = Form(None), seed: str = Form(None), height_mm: str = Form(None),
             watertight: str = Form(None), adapter: str = Form(None), adapter_strength: str = Form(None), check: str = Form(None),
             change: str = Form(None)):
        # everything is checked before anything is stored, and stored before anything is paid for
        options = jobs.settings(tries, detail, triangles, texture, seed, height_mm, watertight, adapter, adapter_strength, check, change)
        sent = {k: u for k, u in zip(FIELDS, (photo, front, left, back, right)) if u is not None and (u.filename or u.size)}
        if not sent:
            raise jobs.JobError("Send a picture as photo, or a character sheet as front, left, back and right.")
        pictures = {k: u.file.read(prep.MAX_BYTES + 1) for k, u in sent.items()}
        before_read()
        ready("photo" if set(pictures) == {"photo"} else "sheet")
        if options["change"]:
            ready("understand")                             # the drawing model comes with this set
        if options["adapter"]:
            try:
                models.adapter(models_dir, options["adapter"])
            except ValueError as e:
                raise jobs.JobError(str(e)) from None
        job = jobs.create(root, pictures, options, limit)
        launch(job)
        return JSONResponse({"job": job, "state": "queued", "seed": options["seed"], "usd_at_most": most}, 202, NO_STORE)

    @app.get("/jobs/{job}")
    def status(job: str):
        before_read()
        return JSONResponse(jobs.public(root, job, usd, limit), headers=NO_STORE)

    def number(text):
        if not text.isascii() or not text.isdigit() or len(text) > 2:
            raise jobs.JobError("There is no such try in this job.", 404)
        return int(text)

    @app.get("/jobs/{job}/preview/{n}.png")
    def preview(job: str, n: str):
        before_read()
        return FileResponse(jobs.file(root, job, f"try_{number(n)}.png"), media_type="image/png", headers=NO_STORE)

    @app.get("/jobs/{job}/model.glb")
    def model(job: str, request: Request):
        before_read()
        meta, asked = jobs.load(root, job), request.query_params.get("try")
        n = number(asked) if asked is not None else meta["best"]
        if n is None or str(n) not in meta["models"]:
            raise jobs.JobError("The model is not ready yet.", 409)
        return FileResponse(jobs.file(root, job, f"model_{n}.glb"), media_type="model/gltf-binary", filename=f"syok-3d-{job[:8]}-{n + 1}.glb",
                            headers=NO_STORE)

    @app.post("/jobs/{job}/refine")
    async def refine(job: str, request: Request):
        try:
            body = await request.json()
        except ValueError:
            body = None
        if not isinstance(body, dict) or set(body) != {"try"}:
            raise jobs.JobError("Send JSON like {\"try\": 2}.")
        before_read()
        ready(jobs.load(root, job)["kind"])
        jobs.start_refine(root, job, body["try"], limit)
        launch(job)
        return JSONResponse({"job": job, "state": "queued", "try": body["try"]}, 202, NO_STORE)

    @app.delete("/jobs/{job}")
    def delete(job: str):
        before_read()
        jobs.delete(root, job)
        after_write()
        return {"deleted": True}

    return app
