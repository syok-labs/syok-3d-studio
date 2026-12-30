"""Which paint is kept: the sharp one, the photo's colours only, or the model's own.

The drawn sides are not always right about a model. Then one paint of the model comes back as several: a red saddle with brown and pink
smears, windows in three blues, a grey face. So every place is compared with the places that had the same paint before. They should still
match each other afterwards, whatever the new colour is: a chair that turns from lime to mustard all over is a correction, not damage.

And on a plain model the new paint is not tried at all: its own smooth paint is clean, and any seam or shifted line of a drawing shows on it.
Seen on 29 plain toys (most of them better as they were) and 4 richly drawn models (a checked shirt, planks, fur, rivets: all better repainted)."""
import io

import numpy as np
import torch
from PIL import Image
from scipy import ndimage
from scipy.spatial import cKDTree

from . import glb, photo_match, raster

SPLIT = 0.64                                 # 17 real models: 0.13-0.54 where the paint helped, 0.73-1.11 where it did harm
SIZE, SOME, LIKE = 1024, 30000, 48
DRAWN = (0.035, 0.13)                        # half of the surface has at least this much fine drawing, and this share has a lot (LOT).
LOT = 0.08                                   # rich: 0.039-0.047 and 0.16-0.32; the nearest plain ones: 0.031 and 0.06, 0.004 and 0.16


def _hue(x):
    x = photo_match._linear(x)
    return np.log((x + 0.02) / ((x * [0.2126, 0.7152, 0.0722]).sum(-1, keepdims=True) + 0.02))


def _paint(data):
    js, blob = glb.read(data)
    prim = glb._only(js)
    at = js["materials"][prim.get("material", 0)]["pbrMetallicRoughness"]["baseColorTexture"]["index"]
    im = Image.open(io.BytesIO(glb.picture(js, blob, js["textures"][at]["source"]))).convert("RGB").resize((SIZE, SIZE), Image.BILINEAR)
    return js, blob, prim, np.asarray(im, np.float32) / 255


def _used(js, blob, prim):
    uv = torch.tensor(np.array(glb.accessor(js, blob, prim["attributes"]["TEXCOORD_0"]), np.float32)) * SIZE
    f = torch.tensor(np.array(glb.accessor(js, blob, prim["indices"])).astype(np.int64)).reshape(-1, 3)
    return (raster.rasterise(uv, torch.zeros(len(uv)), f, SIZE)[0] >= 0).numpy()


def drawing(own):
    """(how much fine drawing the middle place of the surface has, the share of the surface with a lot of it), of the model's own paint."""
    js, blob, prim, a = _paint(own)
    used = _used(js, blob, prim)
    m, y = used.astype(np.float32), (a * [0.2126, 0.7152, 0.0722]).sum(-1)

    def near(x):
        return ndimage.gaussian_filter(x * m, 3) / np.maximum(ndimage.gaussian_filter(m, 3), 1e-3)
    inside = ndimage.binary_erosion(used, iterations=4)                          # not the borders of the unfolded pieces
    inside = inside if inside.sum() > 5000 else used
    if not inside.any():
        return 0.0, 0.0
    light = near(y)[inside]
    v = np.sqrt(np.maximum(near(y * y)[inside] - light ** 2, 0)) / (light + 0.1)
    return round(float(np.median(v)), 4), round(float((v > LOT).mean()), 3)


def split(own, new):
    """How far places of one paint have come apart in hue (log): 0 is not at all. own, new: the same model's GLB with two paints."""
    js, blob, prim, a = _paint(own)
    b = _paint(new)[3]
    used = _used(js, blob, prim)
    a, b = a[used], b[used]
    some = np.random.default_rng(0).permutation(len(a))[:SOME]
    a, was, now = a[some], _hue(a[some]), _hue(b[some])
    if len(a) <= LIKE:
        return 0.0
    _, near = cKDTree(a).query(a, k=LIKE)
    off = [np.abs(x - np.median(x[near], 1)).max(1) for x in (was, now)]
    return round(float(np.percentile(off[1] - off[0], 98)), 3)


def choose(own, painted):
    """painted: {name: GLB}, the best wish first -> (GLB, facts). On a richly drawn model the first one that keeps every paint in one piece,
    else the model's own."""
    facts = {"kept": "own", "split": {}, "drawing": drawing(own)}
    if any(x < least for x, least in zip(facts["drawing"], DRAWN)):
        return own, facts
    for name, data in painted.items():
        facts["split"][name] = split(own, data)
        if facts["split"][name] <= SPLIT:
            facts["kept"] = name
            return data, facts
    return own, facts
