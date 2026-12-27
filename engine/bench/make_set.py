"""Draws the fixed test pictures: 12 objects made by code (nobody's artwork, no licence questions), each with its true shape.

    python bench/make_set.py --out testset [--only 3]
-> testset/pictures/<name>.png (what every engine is given) and testset/truth/<name>.glb (only for scoring).
The seeds are fixed, so everybody gets the same pictures. Do not train on them."""
import argparse
import sys
from pathlib import Path

import numpy as np
import torch
from PIL import Image

ENGINE = Path(__file__).resolve().parents[1]
sys.path[:0] = [str(ENGINE), str(ENGINE / "tests")]
import shapes  # noqa: E402
from syok3d import glb  # noqa: E402

SET = [("figures" if i % 2 else "things", 9000 + i) for i in range(12)]


def truth_glb(v, f):
    v, f = np.asarray(v, np.float32), np.asarray(f, np.uint32)
    js = {"asset": {"version": "2.0"}, "scene": 0, "scenes": [{"nodes": [0]}], "nodes": [{"mesh": 0}],
          "meshes": [{"primitives": [{"attributes": {"POSITION": 0}, "indices": 1}]}],
          "bufferViews": [{"buffer": 0, "byteLength": v.nbytes}, {"buffer": 0, "byteOffset": v.nbytes, "byteLength": f.nbytes}],
          "accessors": [{"bufferView": 0, "componentType": 5126, "count": len(v), "type": "VEC3", "min": v.min(0).tolist(), "max": v.max(0).tolist()},
                        {"bufferView": 1, "componentType": 5125, "count": f.size, "type": "SCALAR"}]}
    return glb.write(js, v.tobytes() + f.tobytes())


def main():
    a = argparse.ArgumentParser()
    a.add_argument("--out", required=True)
    a.add_argument("--only", type=int, default=len(SET))
    a = a.parse_args()
    for d in ("pictures", "truth"):
        (Path(a.out) / d).mkdir(parents=True, exist_ok=True)
    for family, seed in SET[:a.only]:
        parts, r = shapes.make(family, seed)
        rgb, m, _ = shapes.photograph(parts, r, 1024)
        wall = torch.tensor([.93, .93, .91])
        pic = rgb * m[..., None] + wall * (1 - m[..., None])
        name = f"{family}-{seed}"
        Image.fromarray((pic.numpy() * 255).astype(np.uint8)).save(Path(a.out) / "pictures" / f"{name}.png")
        (Path(a.out) / "truth" / f"{name}.glb").write_bytes(truth_glb(*shapes.join(parts)))
        print(name)


if __name__ == "__main__":
    main()
