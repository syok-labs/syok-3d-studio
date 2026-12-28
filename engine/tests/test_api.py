"""The API with TestClient, and whole runs with a stand-in for ComfyUI."""
import io
import json
import time
from pathlib import Path

import numpy as np
import pytest
from fastapi.testclient import TestClient
from PIL import Image

import api
import shapes
from syok3d import cost, jobs, models, runner
from test_output import plain_glb
from test_prep import png, scene

LIMIT = 600


class FakeComfy:
    """Answers the three graphs the way ComfyUI and our nodes do."""

    def __init__(self, work, fail=None, tries=(0, 1, 3)):
        self.input, self.output = Path(work) / "in", Path(work) / "out"
        self.fail, self.tries, self.ran, self.on_run = fail, tries, [], None

    def start(self, check=lambda: None):
        check()

    def run(self, g, check=lambda: None):
        check()
        if self.on_run:
            self.on_run(g)
        check()
        kind = "tries" if "score" in g else "refine" if "save" in g else "mask"
        self.ran.append(kind)
        if self.fail and self.fail[0] == kind:
            raise RuntimeError(self.fail[1])
        for n in g.values():
            if n["class_type"] == "LoadImage":
                assert (self.input / n["inputs"]["image"]).is_file()
        if kind == "mask":
            for k, n in g.items():
                if n["class_type"] == "SaveImage":
                    p = self.output / (n["inputs"]["filename_prefix"] + "_00001_.png")
                    Image.fromarray((scene()[1] * 255).astype(np.uint8)).save(p)
        elif kind == "tries":
            d = self.output / g["score"]["inputs"]["folder"]
            rows = [{"try": t, "score": .9 - .1 * i, "outline": .9, "picture": .5, "health": 1.0, "checks": {"pieces": 1}, "camera": [0, 0, 30],
                     "turn": 90, "turn_sure": True} for i, t in enumerate(reversed(self.tries))]
            for t in self.tries:
                Image.new("RGBA", (8, 8)).save(d / f"try_{t}.png")
                (d / f"try_{t}.safetensors").write_bytes(b"state%d" % t)
            (d / "scores.json").write_text(json.dumps({"tries": rows, "best": rows[0]["try"]}))
        else:
            assert (self.output / g["try"]["inputs"]["file"]).is_file()
            (self.output / (g["save"]["inputs"]["filename_prefix"] + "_00001_.glb")).write_bytes(plain_glb(*shapes.lathe([(.5, 0), (.1, 1)])))


@pytest.fixture
def world(tmp_path, monkeypatch):
    root = tmp_path / "jobs"
    root.mkdir()
    (tmp_path / "models").mkdir()
    monkeypatch.setattr(models, "missing", lambda *_: [])

    class W:
        started, fetched, state = [], [], {"photo": "ready", "sheet": "missing", "understand": "missing"}
        spawn_error = False
    w = W()
    w.started, w.fetched, w.state = [], [], dict(W.state)
    w.root, w.models, w.comfy = root, tmp_path / "models", FakeComfy(tmp_path / "comfy")

    def spawn(job):
        if w.spawn_error:
            raise RuntimeError("no")
        w.started.append(job)
    w.client = TestClient(api.build(root, w.models, spawn, w.fetched.append, w.state.get, lambda s: cost.usd(s, "L40S"), 0.56, LIMIT, "L40S"))
    w.run = lambda job, **k: runner.run(root, job, w.comfy, w.models, LIMIT, **k)
    return w


PHOTO = png(scene()[0].convert("RGB"), "JPEG")


def post(w, files=None, **data):
    return w.client.post("/jobs", files={"photo": ("x.jpg", PHOTO)} if files is None else files, data=data)


def test_health_and_setup(world):
    h = world.client.get("/health").json()
    assert h["models"] == {"photo": "ready", "sheet": "missing", "understand": "missing"} and h["limits"]["usd_per_run_at_most"] == 0.56
    assert "TRELLIS.2" in h["name"]
    assert world.client.post("/setup?set=photo").json()["models"] == "ready" and world.fetched == []
    assert world.client.post("/setup?set=sheet").json()["models"] == "downloading" and world.fetched == ["sheet"]
    assert world.client.post("/setup?set=all").status_code == 400


def test_a_whole_job_then_another_try(world):
    r = post(world, tries="4", height_mm="180", seed="5")
    assert r.status_code == 202
    job = r.json()["job"]
    assert world.started == [job] and len(job) == 32 and r.json()["seed"] == 5
    assert world.client.get(f"/jobs/{job}").json()["state"] == "queued"
    assert world.client.get(f"/jobs/{job}/model.glb").status_code == 409
    assert world.run(job) == "done" and world.comfy.ran == ["mask", "tries", "refine"]
    s = world.client.get(f"/jobs/{job}").json()
    assert s["state"] == "done" and s["best"] == 3 and [t["try"] for t in s["tries"]] == [3, 1, 0] and s["progress"] == 1
    assert "1 of 4 tries came out empty" in s["warnings"][-1] and s["usd_estimate"] >= 0
    assert s["models"]["3"]["size_mm"][1] == 180 and s["models"]["3"]["turned"] == 90
    g = world.client.get(f"/jobs/{job}/model.glb")
    assert g.content[:4] == b"glTF" and g.headers["content-type"] == "model/gltf-binary"
    assert world.client.get(f"/jobs/{job}/preview/1.png").content[:4] == b"\x89PNG"
    assert world.client.get(f"/jobs/{job}/preview/2.png").status_code == 409
    assert world.run(job) == "done" and len(world.comfy.ran) == 3                    # a repeated call does not pay twice

    ref = lambda b: world.client.post(f"/jobs/{job}/refine", json=b)
    assert ref({"try": 3}).status_code == 409 and ref({"try": 2}).status_code == 404
    for bad in ({}, {"try": "1"}, {"try": True}, {"try": 1.5}, {"try": 1, "x": 1}, [1]):
        assert ref(bad).status_code == 400
    assert world.started == [job]
    assert ref({"try": 1}).status_code == 202 and world.started == [job, job]
    assert ref({"try": 0}).status_code == 409                                       # still running
    before = world.client.get(f"/jobs/{job}").json()["seconds"]
    assert world.run(job) == "done" and world.comfy.ran[3:] == ["refine"]
    s = world.client.get(f"/jobs/{job}").json()
    assert set(s["models"]) == {"3", "1"} and s["best"] == 3 and s["seconds"] >= before
    assert world.client.get(f"/jobs/{job}/model.glb?try=1").status_code == 200
    assert world.client.get(f"/jobs/{job}/model.glb?try=0").status_code == 409
    assert world.client.delete(f"/jobs/{job}").json() == {"deleted": True}
    assert world.client.get(f"/jobs/{job}").status_code == 404 and list(world.root.iterdir()) == []


def test_a_sheet(world):
    pic = {v: (f"{v}.png", PHOTO) for v in ("front", "left", "back", "right")}
    assert post(world, pic).status_code == 409                                       # its model files are missing: said before anything is stored
    assert list(world.root.iterdir()) == []
    world.state["sheet"] = "ready"
    job = post(world, pic).json()["job"]
    assert world.run(job) == "done"
    assert jobs.load(world.root, job)["views"] == ["front", "left", "back", "right"]


@pytest.mark.parametrize("fields", [
    {"tries": "0"}, {"tries": "9"}, {"tries": "two"}, {"tries": "-1"}, {"tries": "4.0"}, {"detail": "ultra"}, {"triangles": "999"},
    {"triangles": "700001"}, {"texture": "3000"}, {"texture": "8192"}, {"seed": "-5"}, {"seed": "99999999999"}, {"height_mm": "0"}, {"height_mm": "nan"},
    {"height_mm": "1e3"}, {"height_mm": "6000"}, {"watertight": "maybe"}, {"watertight": "yes", "detail": "fast"}, {"adapter": "../x"},
    {"adapter": "not-there"}, {"adapter": "x", "adapter_strength": "9"}, {"check": "half"}])
def test_bad_fields_store_and_start_nothing(world, fields):
    r = post(world, **fields)
    assert r.status_code == 400 and r.json()["error"] and world.started == [] and list(world.root.iterdir()) == []


def test_bad_pictures_store_and_start_nothing(world):
    world.state["sheet"] = "ready"
    P = ("a.png", PHOTO)
    for files in ({"photo": ("a.png", b"hello")}, {"photo": ("a.exe", b"MZ" + b"\0" * 500)}, {"photo": ("a.svg", b"<svg/>")}, {"left": P, "back": P},
                  {"front": P}, {"photo": P, "front": P}, {"other": P}, {"photo": ("", b"")}, {"photo": ("big.png", b"\0" * (20 * 2 ** 20 + 1))}):
        assert post(world, files).status_code == 400, files.keys()
    assert world.client.post("/jobs", data={"photo": "text"}).status_code == 400
    assert world.started == [] and list(world.root.iterdir()) == []


def test_huge_or_endless_bodies_are_refused_unread(world):
    assert world.client.post("/jobs", content=b"x", headers={"content-length": str(10 ** 9)}).status_code == 413
    assert world.client.post("/jobs", content=iter([b"x"])).status_code == 411


@pytest.mark.parametrize("job", ["x", "..", "0" * 31, "g" * 32, "0" * 32, "%2e%2e%2fmodels", "A" * 32])
def test_unknown_jobs(world, job):
    for m, p in (("GET", ""), ("GET", "/model.glb"), ("GET", "/preview/0.png"), ("DELETE", "")):
        assert world.client.request(m, f"/jobs/{job}{p}").status_code in (404, 405)
    assert world.client.post(f"/jobs/{job}/refine", json={"try": 0}).status_code == 404


def test_not_too_many_jobs_wait_at_once(world):
    for _ in range(jobs.MAX_WAITING):
        assert post(world).status_code == 202
    assert post(world).status_code == 429 and len(world.started) == jobs.MAX_WAITING


def test_start_failure_is_told(world):
    world.spawn_error = True
    assert post(world).status_code == 502
    job = next(world.root.iterdir()).name
    assert world.client.get(f"/jobs/{job}").json()["state"] == "error"


@pytest.mark.parametrize("stage,text,says", [("tries", "x SYOK_NO_SHAPE y", "No shape was found"), ("refine", "CUDA out of memory", "ran out of memory"),
                                             ("mask", "Traceback /opt/secret/path", "could not be made")])
def test_errors_are_plain(world, stage, text, says):
    job = post(world).json()["job"]
    world.comfy.fail = (stage, text)
    assert world.run(job) == "error"
    s = world.client.get(f"/jobs/{job}").json()
    assert says in s["error"] and "/opt" not in s["error"] and s["state"] == "error"
    if stage == "refine":                                                            # the tries are not lost: another press finishes one
        world.comfy.fail = None
        assert world.client.post(f"/jobs/{job}/refine", json={"try": 3}).status_code == 202 and world.run(job) == "done"


def test_the_cost_limit_stops_a_run(world):
    job = post(world).json()["job"]
    now = [0.0]
    world.comfy.on_run = lambda g: now.__setitem__(0, now[0] + 400)
    assert world.run(job, clock=lambda: now[0]) == "error"
    s = world.client.get(f"/jobs/{job}").json()
    assert "cost limit of 600" in s["error"] and s["seconds"] == 800 and world.comfy.ran == ["mask"]
    assert s["usd_estimate"] == pytest.approx(800 * 0.0006764, abs=1e-4)


def test_only_the_same_interrupted_run_may_start_over(world):
    job = post(world).json()["job"]
    now = [0.0]

    def die(g):
        now[0] += 250
        if "score" in g and len(world.comfy.ran) < 2:
            raise SystemExit                                                         # the machine is taken away
    world.comfy.on_run = die
    with pytest.raises(SystemExit):
        world.run(job, clock=lambda: now[0], call="fc-1")
    assert jobs.load(world.root, job)["state"] == "running"
    assert world.run(job, call="fc-2") == "running" and world.run(job) == "running" and len(world.comfy.ran) == 1
    assert world.run(job, clock=lambda: now[0], call="fc-1") == "error"               # 250 s used before + 2 x 250 s > 600 s
    assert "cost limit" in world.client.get(f"/jobs/{job}").json()["error"]


def test_deleting_a_job_stops_its_run(world):
    job = post(world).json()["job"]
    now = [0.0]

    def later(g):
        now[0] += 10
        if "score" in g:
            world.client.delete(f"/jobs/{job}")
    world.comfy.on_run = later
    assert world.run(job, clock=lambda: now[0]) == "deleted" and world.comfy.ran == ["mask"] and list(world.root.iterdir()) == []


def test_a_silent_run_counts_as_lost(world):
    job = post(world).json()["job"]
    m = jobs.load(world.root, job)
    m["updated"] -= LIMIT + jobs.LOST_AFTER + 1
    (world.root / job / "job.json").write_text(json.dumps(m))
    assert world.client.get(f"/jobs/{job}").json()["state"] == "error" and jobs.busy(world.root, LIMIT) == 0


def test_files_go_after_24_hours(world):
    a, b = post(world).json()["job"], post(world).json()["job"]
    m = jobs.load(world.root, a)
    m["created"] -= jobs.TTL + 1
    (world.root / a / "job.json").write_text(json.dumps(m))
    (world.root / "keep.txt").write_text("not a job")
    assert world.client.get(f"/jobs/{a}").status_code == 404                         # gone for the person even before the sweep
    assert jobs.sweep(world.root) == 1 and (world.root / b).is_dir() and (world.root / "keep.txt").exists()
    assert jobs.sweep(world.root, time.time() + jobs.TTL + 5) == 1


def test_stored_pictures_keep_no_metadata_or_names(world):
    ex = Image.Exif()
    ex[0x010E] = "home address"
    im = scene()[0].convert("RGB")
    job = post(world, {"photo": ("my-secret-name.jpg", png(im, "JPEG", exif=ex))}).json()["job"]
    for p in (world.root / job).iterdir():
        assert b"home address" not in p.read_bytes() and b"my-secret" not in p.read_bytes()


def test_a_long_step_keeps_its_seconds_and_a_delete_stops_the_gpu_work(world, monkeypatch):
    """One long step: the seconds are on file while it still runs (a run moved to another machine must not forget them), and a
    delete reaches ComfyUI as Stop, the one signal that makes it stop working."""
    job = post(world).json()["job"]
    now, got = [0.0], {}

    def one_long_step(graph, check, *a, **k):
        for _ in range(5):
            now[0] += 10
            check()
        got["seconds"] = world.client.get(f"/jobs/{job}").json()["seconds"]
        world.client.delete(f"/jobs/{job}")
        now[0] += 10
        with pytest.raises(runner.Stop) as e:
            check()
        raise e.value
    monkeypatch.setattr(world.comfy, "run", one_long_step)
    assert world.run(job, clock=lambda: now[0]) == "deleted"
    assert got["seconds"] >= 30


def test_a_change_needs_the_drawing_files_before_anything_is_paid():
    calls = []
    states = {"photo": "ready", "sheet": "missing", "understand": "missing"}
    import tempfile
    root = Path(tempfile.mkdtemp())
    app = api.build(root, root, calls.append, lambda s: None, lambda s: states[s], lambda s: 0, 0.71)
    c = TestClient(app)
    assert c.get("/health").json()["limits"]["change"] == jobs.CHANGE_MAX                 # the panel asks this before it offers Remix
    r = c.post("/jobs", files={"photo": ("a.png", PHOTO)}, data={"change": "make it blue"})
    assert r.status_code == 409 and "checking and drawing" in r.json()["error"] and not calls
    states["understand"] = "ready"
    r = c.post("/jobs", files={"photo": ("a.png", PHOTO)}, data={"change": "make it blue"})
    assert r.status_code == 202 and jobs.load(root, r.json()["job"])["options"]["change"] == "make it blue" and len(calls) == 1
