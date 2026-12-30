"""Which paint is kept: the sharp one, the photo's colours only, or the model's own.

The drawn sides are not always right about a model. Then one paint of the model comes back as several: a red saddle with brown and pink
smears, windows in three blues, a grey face. So every place is compared with the places that had the same paint before. They should still
match each other afterwards, whatever the new colour is: a chair that turns from lime to mustard all over is a correction, not damage."""
import io

import numpy as np
import torch
from PIL import Image
from scipy.spatial import cKDTree

from . import glb, photo_match, raster

SPLIT = 0.64                                 # 17 real models: 0.13-0.54 where the paint helped, 0.73-1.11 where it did harm
SIZE, SOME, LIKE = 1024, 30000, 48


def _hue(x):
    x = photo_match._linear(x)
    return np.log((x + 0.02) / ((x * [0.2126, 0.7152, 0.0722]).sum(-1, keepdims=True) + 0.02))


def _paint(data):
    js, blob = glb.read(data)
    prim = glb._only(js)
    at = js["materials"][prim.get("material", 0)]["pbrMetallicRoughness"]["baseColorTexture"]["index"]
    im = Image.open(io.BytesIO(glb.picture(js, blob, js["textures"][at]["source"]))).convert("RGB").resize((SIZE, SIZE), Image.BILINEAR)
    return js, blob, prim, np.asarray(im, np.float32) / 255


def split(own, new):
    """How far places of one paint have come apart in hue (log): 0 is not at all. own, new: the same model's GLB with two paints."""
    js, blob, prim, a = _paint(own)
    b = _paint(new)[3]
    uv = torch.tensor(np.array(glb.accessor(js, blob, prim["attributes"]["TEXCOORD_0"]), np.float32)) * SIZE
    f = torch.tensor(np.array(glb.accessor(js, blob, prim["indices"])).astype(np.int64)).reshape(-1, 3)
    used = (raster.rasterise(uv, torch.zeros(len(uv)), f, SIZE)[0] >= 0).numpy()
    a, b = a[used], b[used]
    some = np.random.default_rng(0).permutation(len(a))[:SOME]
    a, was, now = a[some], _hue(a[some]), _hue(b[some])
    if len(a) <= LIKE:
        return 0.0
    _, near = cKDTree(a).query(a, k=LIKE)
    off = [np.abs(x - np.median(x[near], 1)).max(1) for x in (was, now)]
    return round(float(np.percentile(off[1] - off[0], 98)), 3)


def choose(own, painted):
    """painted: {name: GLB}, the best wish first -> (GLB, facts). The first one that keeps every paint in one piece, else the model's own."""
    facts = {"kept": "own", "split": {}}
    for name, data in painted.items():
        facts["split"][name] = split(own, data)
        if facts["split"][name] <= SPLIT:
            facts["kept"] = name
            return data, facts
    return own, facts
