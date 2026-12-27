"""Checks against the real ComfyUI v0.45.5 on a CPU (not part of CI: it needs ComfyUI and PyTorch, about 3 GB).

    python tests/comfy_check/check.py graphs --comfy /path/ComfyUI
        every workflow the service can send is posted to ComfyUI with EMPTY model files: accepted, node_errors {}; and nine
        wrong ones must be refused
    python tests/comfy_check/check.py job --comfy /path/ComfyUI --small-models DIR
        one whole job and one more try through runner.run(): real BiRefNet, real DINOv3 scoring, real mesh export. Only the
        3D network itself is replaced by a stand-in. DIR holds clip_vision/dino_v3_vit_l.safetensors and
        background_removal/birefnet.safetensors.
averaging.py next to this file proves on ComfyUI's own code that several pictures at once are averaged by strength.
ComfyUI needs both node packs in custom_nodes: comfyui-voyager-trellis and a link to comfy_nodes/syok_engine; `job` also needs a
link to tests/comfy_check/syok_stand_in."""
import argparse
import copy
import io
import json
import shutil
import sys
import tempfile
import time
import urllib.error
from pathlib import Path

import numpy as np

ENGINE = Path(__file__).resolve().parents[2]
sys.path[:0] = [str(ENGINE), str(ENGINE / "tests")]
from PIL import Image  # noqa: E402
from syok3d import cost, glb, graphs, jobs, models, runner  # noqa: E402


def empty_models(root, small=None):
    for m in models.FILES:
        p = Path(root) / m["folder"] / m["file"]
        p.parent.mkdir(parents=True, exist_ok=True)
        real = Path(small or "/nowhere") / m["folder"] / m["file"]
        p.symlink_to(real.resolve()) if real.is_file() else p.write_bytes(b"")
    (Path(root) / "loras").mkdir(exist_ok=True)
    (Path(root) / "loras" / "test.safetensors").write_bytes(b"")


def check_graphs(comfy):
    for v in (*graphs.VIEWS, *graphs.DRAWN):
        Image.new("RGBA", (64, 64), (200, 10, 10, 255)).save(comfy.input / f"{v}.png")

    def post(g):
        try:
            return 200, comfy.http("POST", "/prompt", {"prompt": g})
        except urllib.error.HTTPError as e:
            return e.code, json.loads(e.read())
    good = graphs.examples()
    good["tries_with_adapter"] = graphs.tries_graph("photo", {"front": "front.png"}, 4, 7, "job", "test.safetensors", 0.8)
    n = 0
    for name, g in good.items():
        code, r = post(g)
        ok = code == 200 and r["node_errors"] == {}
        n += ok
        print("accepted" if ok else "REFUSED", name, "" if ok else json.dumps(r)[:1500])
    wrong = {}
    for name, base, node, change in (
            ("unknown model file", "tries_photo", "unet", {"unet_name": "nope.safetensors"}), ("no tries", "tries_photo", "empty", {"batch_size": 0}),
            ("resolution 512", "refine_photo_standard", "stage_hr", {"target_resolution": 512}),
            ("unknown LoRA", "views", "draw_fast", {"lora_name": "nope.safetensors"}), ("0 pixels", "views", "draw_empty", {"width": 0}),
            ("strength below 0", "tries_photo_drawn", "weigh_back", {"strength": -1.0}),
            ("wrong kind of link", "refine_photo_standard", "mesh", {"samples": ["dino", 0]})):
        wrong[name] = copy.deepcopy(good[base])
        wrong[name][node]["inputs"].update(change)
    wrong["missing input"] = copy.deepcopy(good["refine_sheet_standard"])
    del wrong["missing input"]["try"]["inputs"]["file"]
    wrong["unknown node"] = copy.deepcopy(good["tries_photo"])
    wrong["unknown node"]["score"]["class_type"] = "NoSuchNode"
    m = 0
    for name, g in wrong.items():
        code, _ = post(g)
        m += code == 400
        print("refused" if code == 400 else "ACCEPTED A WRONG GRAPH", name)
    print(f"{n} of {len(good)} graphs accepted, {m} of {len(wrong)} wrong graphs refused")
    return n == len(good) and m == len(wrong)


class StandIn(runner.Comfy):
    """The same graphs with the network's outputs swapped for the stand-in's, and a coarser grid (a CPU is slow)."""
    shape_seed = 5003

    def run(self, graph, check=lambda: None, pause=0.5):
        g = copy.deepcopy(graph)
        if "score" in g:
            g["fake"] = {"class_type": "FakeTries", "inputs": {"seed": self.shape_seed}}
            g["score"]["inputs"].update(mesh=["fake", 0], shape_latent=["fake", 1], kept=["fake", 2])
        if "solid" in g:
            g["fake"] = {"class_type": "FakeShape", "inputs": {"latent": ["try", 0], "seed": self.shape_seed}}
            for n in g.values():
                n["inputs"] = {k: ["fake", 0] if v == ["mesh", 0] else ["fake", 1] if v == ["colours", 0] else v for k, v in n["inputs"].items()}
            g["solid"]["inputs"]["resolution"] = 160
            g["ao"]["inputs"].update(resolution=256, samples=16)
        began = time.time()
        out = super().run(g, check, pause)
        print(f"   {'tries' if 'score' in g else 'refine' if 'solid' in g else 'mask'} graph: {time.time() - began:.0f} s on this CPU")
        return out


def check_job(comfy, folder, keep, cut_out):
    import shapes
    c = shapes.case("figures", comfy.shape_seed, 3)
    rgb, m = c["rgb"].numpy(), c["mask"].numpy()[..., None]
    y, x = np.mgrid[0:rgb.shape[0], 0:rgb.shape[1]] / rgb.shape[0]
    wall = np.stack([0.75 + 0.1 * y, 0.78 - 0.1 * x, 0.72 + 0.05 * x], -1)
    photo = Image.fromarray(((rgb * m + wall * (1 - m)) * 255).clip(0, 255).astype(np.uint8)).resize((900, 900), Image.LANCZOS)
    buf = io.BytesIO()
    if cut_out:
        photo.putalpha(Image.fromarray((m[..., 0] * 255).astype(np.uint8)).resize(photo.size))
    photo.save(buf, "PNG" if cut_out else "JPEG")
    root = Path(folder) / "jobs"
    root.mkdir()
    jid = jobs.create(root, {"photo": buf.getvalue()}, jobs.settings(tries="4", triangles="6000", texture="1024", watertight="yes", height_mm="120", seed="7"))
    models.missing = lambda *_: []                     # the big files are empty on purpose here
    state = runner.run(root, jid, comfy, comfy.models, limit=3000)
    st = jobs.public(root, jid, lambda s: cost.usd(s, "L40S"))
    print(json.dumps({k: st[k] for k in ("state", "error", "warnings", "best", "models", "seconds")}, indent=1))
    for t in st["tries"]:
        print("  try", t["try"], {k: t[k] for k in ("score", "outline", "picture", "health")})
    if state != "done":
        print(comfy.tail(6000))
        return False
    right = [0, 2, 3][c["good"]]
    print("right try:", right, "chosen:", st["best"], "kinds:", c["kinds"])
    f = st["models"][str(st["best"])]
    other = next(t["try"] for t in st["tries"] if t["try"] != st["best"])
    jobs.start_refine(root, jid, other)
    second = runner.run(root, jid, comfy, comfy.models, limit=3000)
    st2 = jobs.public(root, jid, lambda s: 0)
    print("second try", other, second, st2["models"].get(str(other)), st2["error"])
    if keep:
        shutil.copytree(root / jid, keep, dirs_exist_ok=True)
    js, _ = glb.read((root / jid / f"model_{st['best']}.glb").read_bytes())
    print("asset", js["asset"], "materials", js["materials"])
    return (st["best"] == right and f["watertight"] and set(f["maps"]) == {"colour", "metal_rough", "normal", "occlusion"} and abs(f["size_mm"][1] - 120) < 0.1
            and second == "done" and "prompt" not in json.dumps(js))


def main():
    a = argparse.ArgumentParser()
    a.add_argument("what", choices=("graphs", "job"))
    a.add_argument("--comfy", required=True)
    a.add_argument("--small-models")
    a.add_argument("--keep", help="copy the job folder here")
    a.add_argument("--cut-out", action="store_true", help="give the photo its own transparency: skips BiRefNet, which needs about 4 GB of memory")
    a.add_argument("--port", type=int, default=8291)
    a = a.parse_args()
    with tempfile.TemporaryDirectory() as t:
        empty_models(f"{t}/models", a.small_models)
        comfy = StandIn(a.comfy, f"{t}/models", work=f"{t}/work", port=a.port, extra=["--cpu"])
        try:
            comfy.start()
            ok = check_graphs(comfy) if a.what == "graphs" else check_job(comfy, t, a.keep, a.cut_out)
        finally:
            comfy.stop()
    print("OK" if ok else "FAILED")
    return 0 if ok else 1


if __name__ == "__main__":
    sys.exit(main())
