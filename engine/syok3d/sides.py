"""Which side of the model does a picture show? The outline alone does not say it: a chest looks the same from the front left and from the back
right, a round lamp the same from everywhere. And the image model sometimes draws another side than the one it was asked for. So the drawing
decides: the lines of the picture must lie on the lines of the model's own paint.

    camera, how_alike = find(scene, picture, asked, near)          # camera None: it fits nowhere, do not use it

Measured on four real models: 0.19 to 0.44 for a side in its right place, 0.03 to 0.17 for a side in a wrong one."""
import copy

import numpy as np
import torch
import torch.nn.functional as F

from . import detail, photo_match as pm, raster, scoring

ALIKE = 0.18                                 # less than this: the picture shows something else
PLAIN = 1.5e-4                               # a model with less drawing than this on it says nothing; then the outline decides alone
SLACK = 0.06                                 # an outline this much worse than the best one is still looked at
ELSEWHERE = 0.10                             # another side than the one asked for must fit this much better


def seen_from(scene, cam):
    """The same model and picture from another camera."""
    s = copy.copy(scene)
    s.__dict__.pop("frame", None)
    s.cam = torch.as_tensor(cam, device=scene.dev, dtype=torch.float32)
    s.xy, s.z = s._project(s.p)
    s.fid, s.w = raster.rasterise(s.xy, s.z, s.f, pm.VIEW)
    return s


def with_picture(scene, picture):
    s = copy.copy(scene)
    a = torch.tensor(np.asarray(picture.convert("RGBA"), np.float32) / 255, device=scene.dev)
    s.photo = scoring.Photo(a[..., :3], a[..., 3])
    rgb, soft = s.photo.square(pm.VIEW)
    s.rgb, s.inside = rgb.cpu().numpy(), soft.cpu().numpy() > 0.9
    return s


def alike(s):
    """(how alike the drawing of the picture and of the model are, how much drawing the model has there)."""
    a, ma = detail._lines(*s._shown(), s.dev)
    b, mb = detail._lines(s.rgb, s.inside, s.dev)
    move = detail._line_up(b, mb, a, ma)
    best, much, _ = detail._alike(a[:, :3], ma, detail._moved(b, move)[:, :3], (detail._moved(mb, move) > 0.95).float(), 12)
    w = ma * much
    return float((best * w).sum() / w.sum().clamp_min(1e-9)), float(w.sum() / ma.sum().clamp_min(1.0))


def _quarter(rgb, inside, dev):
    """The lines of a 512 picture on 128 pixels."""
    x = torch.as_tensor(rgb, device=dev, dtype=torch.float32).permute(2, 0, 1)[None]
    m = torch.as_tensor(inside, device=dev, dtype=torch.float32)[None, None]
    x = torch.cat([x.mean(1, keepdim=True), x[:, :1] - x[:, 1:2], x[:, 1:2] - x[:, 2:]], 1)
    x, m = F.avg_pool2d(x * m, 4) / F.avg_pool2d(m, 4).clamp_min(1e-3), (F.avg_pool2d(m, 4) > 0.9).float()
    return (x - detail._blur(x * m, 3.0) / detail._blur(m, 3.0).clamp_min(1e-3)) * m, m


def rough(s, cams, check=lambda: None):
    """The same for many cameras, quick: small pictures, the best of a few shifts."""
    n = pm.VIEW // 2
    pic = torch.as_tensor(np.array(s.base.resize((1024, 1024))), device=s.dev).float().permute(2, 0, 1)[None] / 255
    b, mb = _quarter(s.photo.square(n)[0], s.photo.square(n)[1] > 0.9, s.dev)
    out = []
    for cam in cams:
        check()
        q = copy.copy(s)
        q.__dict__.pop("frame", None)
        q.cam = torch.as_tensor(cam, device=s.dev, dtype=torch.float32)
        xy, z = q._project(s.p)
        fid, w = raster.rasterise(xy / 2, z, s.f, n)
        hit = fid >= 0
        at = (s.uv[s.f[fid[hit]]] * w[hit][..., None]).sum(1)
        shown = torch.zeros(n, n, 3, device=s.dev)
        shown[hit] = F.grid_sample(pic, (at * 2 - 1)[None, None], align_corners=False, padding_mode="border")[0, :, 0].T
        a, ma = _quarter(shown, hit, s.dev)
        best = torch.full_like(ma, -1.0)
        for dy in (-4, -2, 0, 2, 4):
            for dx in (-4, -2, 0, 2, 4):
                like, much, _ = detail._alike(a, ma, detail._shift(b, dy, dx), detail._shift(mb, dy, dx), 6)
                best = torch.maximum(best, like)
        v = ma * much
        out.append(float((best * v).sum() / v.sum().clamp_min(1e-9)))
    return out


def find(scene, picture, name, front, near=45.0, check=lambda: None):
    """name: the side it was meant to show, seen from the photo's camera `front` ("photo": the photo itself); near: how far off it may be
    without a reason; check: may raise to stop."""
    asked = float(front[0]) + pm.TURN.get(name, 0.0)
    s = with_picture(scene, picture)
    views = scoring._Views(s.p, s.f)
    small, fine = (s.photo.square(n)[1] > 0.5 for n in (scoring.COARSE, scoring.FINE))
    turns = [asked + 7.5 * k for k in range(-24, 24)]
    up, wide = (-8.0, 2.0, 12.0, 24.0), (8.0, 25.0, 42.0)
    cams = scoring._grid(turns, up, wide, s.dev)
    fit = scoring.overlap(views.masks(cams, scoring.COARSE, 6000), small)
    order = torch.argsort(fit, descending=True, stable=True)
    first = {}                                                                  # the best lens for every direction and height
    for i in order.tolist():
        first.setdefault((round(float(cams[i, 0]) - asked, 1), float(cams[i, 1])), i)
    top = float(fit.max())
    off = {d: i for d, i in first.items() if float(fit[i]) > top - (2 * SLACK if abs(d[0]) <= near else SLACK)}
    quick = dict(zip(off, rough(s, [cams[i] for i in off.values()], check)))
    few = []
    for d in sorted(quick, key=lambda d: -quick[d] - (0.05 if abs(d[0]) <= near else 0)):
        if all(abs((d[0] - e[0] + 180) % 360 - 180) >= 20 for e in few):
            few.append(d)
        if len(few) == 4:
            break
    if not any(abs(d[0]) <= near for d in few):                                 # the side that was asked for always gets its chance
        few += sorted((d for d in quick if abs(d[0]) <= near), key=lambda d: -quick[d])[:1]
    found = []
    for d in few:
        check()
        c = cams[off[d]][None]
        for step in (5.0, 2.0):
            k = torch.cartesian_prod(*[torch.tensor([-1.0, 0.0, 1.0], device=s.dev)] * 3) * torch.tensor([step, step, 2 * step], device=s.dev)
            c = c + k
            c[:, 2] = c[:, 2].clamp(0, 70)
            far = (c[:, :2] - cams[off[d]][:2]).abs().sum(1)                    # a round outline says nothing: it must gain something to turn
            c = c[(scoring.overlap(views.masks(c, scoring.FINE, 24000), fine) - 0.003 * far).argmax()][None]
        like, much = alike(seen_from(s, c[0]))
        found.append((like - (0 if abs(d[0]) <= near else ELSEWHERE), like, much, [round(float(c[0, 0]) % 360, 2), round(float(c[0, 1]), 2), round(float(c[0, 2]), 2)]))
    _, like, much, cam = max(found)
    if max(f[2] for f in found) < PLAIN:
        return (list(front) if name == "photo" else pm.where_from(scene, picture, name, front)), None
    for turn, tip in ((5.0, 4.0), (2.5, 2.0)):                                  # the drawing knows the direction better than the outline
        more = [[(cam[0] + t) % 360, cam[1] + u, cam[2]] for t, u in ((-turn, 0), (turn, 0), (0, -tip), (0, tip))]
        now = rough(s, [cam, *more], check)
        if max(now) > now[0]:
            best = more[int(np.argmax(now[1:]))]
            new = alike(seen_from(s, best))[0]
            if new > like:
                like, cam = new, best
    return (cam if like >= ALIKE else None), round(like, 3)
