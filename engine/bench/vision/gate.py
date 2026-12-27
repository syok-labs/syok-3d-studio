"""The engine's own inspector (syok3d.understand.inspect) with the real vision model, on shapes whose right answer is known.
    python gate.py SHAPE        SHAPES says what the photo's facts would be and whether the shape is right"""
import json
import sys
import time
from pathlib import Path

import numpy as np
import torch

HERE = Path(__file__).resolve().parent
sys.path[:0] = [str(HERE.parents[1]), str(HERE)]
from ask import ask as one  # noqa: E402
from syok3d import understand  # noqa: E402

BOAR = {"leg": 4, "ear": 2, "tail": 1, "snout": 1, "eye": 2}
SHAPES = {"model": ("mech pig", BOAR, False), "one": ("mech pig", BOAR, True), "mug1": ("mug", {"handle": 1}, True), "mug2": ("mug", {"handle": 1}, False),
          "chair4": ("chair", {"leg": 4, "backrest": 1, "seat": 1}, True), "chair5": ("chair", {"leg": 4, "backrest": 1, "seat": 1}, False),
          "chair3": ("chair", {"leg": 4, "backrest": 1, "seat": 1}, None),
          **{f"dog{n}": ("dog", {"leg": 4, "ear": 2, "tail": 1, "snout": 1}, n == 1) for n in (1, 2)},
          **{f"unicorn{n}": ("unicorn", {"leg": 4, "ear": 2, "horn": 1, "tail": 1}, n == 1) for n in (1, 2)},
          **{f"table{n}": ("table", {"leg": 4, "table top": 1}, n == 4) for n in (4, 5)},
          **{f"teapot{n}": ("teapot", {"spout": 1, "handle": 1, "lid": 1}, n == 1) for n in (1, 2)},
          **{f"bird{n}": ("bird", {"head": 1, "beak": 1, "wing": 2, "leg": 2}, n == 1) for n in (1, 2)},
          **{f"plane{n}": ("toy airplane", {"wing": 2, "cockpit": 1}, n == 2) for n in (2, 3)},
          "car4": ("toy car", {"wheel": 4, "cabin": 1}, True), "car5": ("toy car", {"wheel": 4, "cabin": 1}, False)}


def ask(questions, length=220):
    out = []
    for picture, text in questions:
        picture.save("/tmp/q.png")
        said, sec = one(["/tmp/q.png"], text, length, 1024)
        print("   ", sec, "s", " ".join(said.split())[:700], flush=True)
        out.append(said)
    return out


if __name__ == "__main__":
    which = sys.argv[1]
    name, parts, right = SHAPES[which]
    with np.load(HERE / "shapes" / f"{which}.npz") as z:
        shape = understand.Shape(torch.tensor(z["v"].astype(np.float32)), torch.tensor(z["f"].astype(np.int64)))
    began = time.time()
    got = understand.inspect(shape, {"name": name, "parts": [{"name": k, "count": n} for k, n in parts.items()], "unusual": [], "glows": []}, ask)
    good = got["ok"] is right if right is not None else bool(got["doubts"]) or not got["ok"]
    print("RESULT", json.dumps({"shape": which, "right": right, "as it should be": good, **got, "minutes": round((time.time() - began) / 60)}))
