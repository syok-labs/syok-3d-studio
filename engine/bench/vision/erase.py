"""Find a part from every side, take it off the model, ask again: is there still one? And a closer look at the place."""
import sys
import numpy as np
import torch
import raster
from ask import *
m, name, part = sys.argv[1:4]
z = np.load(f"shapes/{m}.npz")
v, f = raster.normalise(torch.tensor(z["v"].astype(np.float32))), torch.tensor(z["f"]).long()
SIZE = 512


def boxes(o):
    b = [[float(x) / 1000 for x in b] for b in re.findall(r"\[\s*([\d.]+)\s*,\s*([\d.]+)\s*,\s*([\d.]+)\s*,\s*([\d.]+)\s*\]", o)]
    return [x for x in b if x[2] > x[0] and x[3] > x[1]]


def where(p, frame, k):
    """Points -> places in picture k (0..1), with the frame of the whole model."""
    a, e = raster.SIDES[k]
    c = [torch.tensor([float(x)]) for x in (a, e, 30)]
    xy = raster.project(p, *c)[0][0]
    all_ = raster.project(frame, *c)[0][0]
    lo, hi = all_.amin(0), all_.amax(0)
    return (xy - (lo + hi) / 2) * (0.9 / (hi - lo).amax()) + 0.5


def shot(v, f, k, frame, size=SIZE, crop=None):
    a, e = raster.SIDES[k]
    c = [torch.tensor([float(x)]) for x in (a, e, 30)]
    z = raster.project(v, *c)[1][0]
    q = where(v, frame, k)
    if crop:
        q = (q - torch.tensor(crop[:2])) / crop[2]
    fid, w = raster.rasterise(q * size, z, f, size)
    hit = fid >= 0
    img = torch.full((size, size, 3), 0.95)
    tri, ww = f[fid[hit]], w[hit][..., None]
    n = torch.nn.functional.normalize((raster.vertex_normals(v, f)[tri] * ww).sum(1), dim=1)
    right, up, back = (x[0] for x in raster.view_axes(c[0], c[1]))
    key = torch.nn.functional.normalize(0.45 * right + 0.65 * up + 0.8 * back, dim=0)
    img[hit] = (0.82 * (0.30 + 0.62 * (n @ key).clamp_min(0) + 0.12 * (n @ back).abs()))[:, None].clamp(0, 1).expand(-1, 3)
    return Image.fromarray((img.numpy() * 255 + 0.5).astype("uint8"))


def find(v, f, frame, tag, crops=None):
    out, sec = {}, 0
    for k in raster.SIDES if crops is None else crops:
        shot(v, f, k, frame, crop=None if crops is None else crops[k]).save("/tmp/p.png")
        o, t = ask(["/tmp/p.png"], f'Locate every {part} of this {name} in the picture. Each separate {part} gets its own box. If there is none, answer []. JSON only: [{{"bbox_2d": [x1, y1, x2, y2], "label": "{part}"}}]', 200)
        out[k], sec = boxes(o), sec + t
    print("RESULT", json.dumps(dict(obj=m, part=part, step=tag, n=[len(b) for b in out.values()], sec=sec, boxes={k: [[round(x * 512) for x in y] for y in b] for k, b in out.items()})), flush=True)
    return out


frame = v
for turn in range(3):
    got = find(v, f, frame, f"whole {turn}")
    seen = {k: b for k, b in got.items() if b}
    if len(seen) < 2:
        break
    votes = torch.zeros(len(v))
    for k, b in seen.items():
        q = where(v, frame, k)
        x = b[0]
        votes += ((q[:, 0] > x[0] - .01) & (q[:, 0] < x[2] + .01) & (q[:, 1] > x[1] - .01) & (q[:, 1] < x[3] + .01)).float()
    need = max(2, len(seen) - max(1, len(seen) // 4))
    off = votes >= need
    print("RESULT", json.dumps(dict(obj=m, step=f"erase {turn}", views=len(seen), need=need, points=int(off.sum()), of=len(v))), flush=True)
    if not off.any() or off.float().mean() > 0.5:
        break
    if turn == 0:
        p = v[off]
        crops = {}
        for k in seen:
            q = where(p, frame, k)
            lo, hi = q.amin(0), q.amax(0)
            s = float((hi - lo).amax()) * 2.6
            crops[k] = [float((lo[0] + hi[0]) / 2 - s / 2), float((lo[1] + hi[1]) / 2 - s / 2), s]
        find(v, f, frame, "close", crops)
    f = f[~off[f].any(1)]
