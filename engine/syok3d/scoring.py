"""Which try looks most like the photo? Our own judge, used for the tries and for the benchmark.

score = silhouette overlap (best over a coarse-to-fine camera search) + picture similarity (features of an image
encoder, DINOv3 in the engine) + mesh health. Everything is measured in the same way for every candidate of one photo.

    photo = Photo(rgb, mask)                       # float 0..1 (H, W, 3) and (H, W), any size
    result = judge(v, f, {"front": photo}, encoder)      # encoder: pictures (B, 512, 512, 3) -> features (B, T, C), or None
"""
from dataclasses import dataclass

import numpy as np
import torch
import torch.nn.functional as F

from . import meshcheck, raster

# Weights and scales. Set on the calibration shapes only (tests/shapes.py, CALIBRATION seeds); the published win rates are
# measured on other seeds and other shape families.
W_OUTLINE, W_PICTURE, W_HEALTH = 0.60, 0.25, 0.15
COARSE, FINE, FINAL = 48, 96, 224          # pixels of the three searches
SHEET_AZIMUTH = {"front": 0.0, "left": 90.0, "back": 180.0, "right": 270.0}
SHEET_FOV = 20.0
PICTURE = 512


@dataclass
class Photo:
    rgb: torch.Tensor
    mask: torch.Tensor
    seen: torch.Tensor = None                 # the encoder's features of this photo, kept for the next candidate

    def square(self, size, fill=0.9):
        """The subject cut to its box, centred in a square, longer side = fill * size -> rgb on black, soft mask."""
        m = self.mask.float()
        ys, xs = torch.nonzero(m > 0.5, as_tuple=True)
        if ys.numel() == 0:
            raise ValueError("The photo has no subject.")
        y0, y1, x0, x1 = int(ys.min()), int(ys.max()) + 1, int(xs.min()), int(xs.max()) + 1
        side = max(y1 - y0, x1 - x0)
        h, w = max(1, round((y1 - y0) * fill * size / side)), max(1, round((x1 - x0) * fill * size / side))
        cut = torch.cat([self.rgb[y0:y1, x0:x1].float() * m[y0:y1, x0:x1, None], m[y0:y1, x0:x1, None]], -1)
        cut = F.interpolate(cut.permute(2, 0, 1)[None], (h, w), mode="bilinear", antialias=True, align_corners=False)[0]
        out = torch.zeros(4, size, size, device=cut.device)
        t, l = (size - h) // 2, (size - w) // 2
        out[:, t:t + h, l:l + w] = cut
        return out[:3].permute(1, 2, 0).clamp(0, 1), out[3].clamp(0, 1)


def overlap(a, b):
    """Intersection over union of bool masks (..., H, W)."""
    i = (a & b).flatten(-2).sum(-1).float()
    return i / (a | b).flatten(-2).sum(-1).clamp_min(1)


class _Views:
    """Silhouettes of one candidate from many cameras at once, drawn from points on its surface."""

    def __init__(self, v, f, seed=0):
        n = raster.normalise(v.float())
        self.v, self.f = n, f.long()
        pts, _ = raster.sample_surface(n, self.f, 24000, seed)
        self.pts = pts

    def masks(self, cams, size, points, batch=128):
        out = []
        for c in cams.split(batch):
            xy, _ = raster.project(self.pts[:points], c[:, 0], c[:, 1], c[:, 2])
            out.append(raster.splat_masks(raster.fit_square(xy, size), size))
        return torch.cat(out)

    def exact(self, cam, size):
        xy, z = raster.project(self.v, cam[0:1], cam[1:2], cam[2:3])
        fid, _ = raster.rasterise(raster.fit_square(xy, size)[0], z[0], self.f, size)
        return fid >= 0


def _grid(az, el, fov, dev):
    g = torch.cartesian_prod(torch.tensor(az, dtype=torch.float32), torch.tensor(el, dtype=torch.float32),
                             torch.tensor(fov, dtype=torch.float32))
    return g.reshape(-1, 3).to(dev)


def _apart(cams, scores, keep, gap=25.0):
    """The best cameras that are at least `gap` degrees of azimuth (or elevation) apart."""
    chosen = []
    for i in torch.argsort(scores, descending=True).tolist():
        c = cams[i]
        far = all(abs((float(c[0] - o[0]) + 180) % 360 - 180) > gap or abs(float(c[1] - o[1])) > gap for o in chosen)
        if far:
            chosen.append(c)
        if len(chosen) == keep:
            break
    return torch.stack(chosen)


def find_cameras(views, photo, keep=4):
    """Coarse to fine: every 10 degrees around at 7 heights, then three rounds of smaller steps on the best few."""
    dev = views.v.device
    small, fine = photo.square(COARSE)[1] > 0.5, photo.square(FINE)[1] > 0.5
    cams = _grid(range(0, 360, 10), (-20, -5, 8, 20, 35, 52, 72), (35,), dev)
    s = overlap(views.masks(cams, COARSE, 5000), small)
    best = _apart(cams, s, keep)
    for step, fovs in ((5.0, (0, 20, 45)), (2.5, (-10, 0, 10)), (1.25, (-6, 0, 6))):
        d = _grid((-step, 0, step), (-step, 0, step), (0,), dev)
        tries = (best[:, None] + d[None]).reshape(-1, 3)
        if step == 5.0:
            more = torch.cat([tries[:, :2].repeat_interleave(3, 0), torch.tensor(fovs, dtype=torch.float32, device=dev)
                              .repeat(tries.shape[0])[:, None]], 1)
        else:
            more = tries.repeat_interleave(3, 0)
            more[:, 2] = (more[:, 2] + torch.tensor(fovs, dtype=torch.float32, device=dev).repeat(tries.shape[0])).clamp(0, 70)
        more[:, 1] = more[:, 1].clamp(-35, 88)
        s = overlap(views.masks(more, FINE, 24000), fine).view(best.shape[0], -1)
        best = more.view(best.shape[0], -1, 3)[torch.arange(best.shape[0], device=dev), s.argmax(1)]
    return best


def similarity(a, b, weight):
    """Mean cosine similarity of two token grids (T, C), counted where the subject is."""
    c = F.cosine_similarity(a.float(), b.float(), dim=-1)
    return float((c * weight).sum() / weight.sum().clamp_min(1e-6))


def grid_weight(mask, tokens):
    """How much of each patch the subject covers, for a square token grid (the leading non-patch tokens are cut off)."""
    n = int(tokens ** 0.5)
    return F.adaptive_avg_pool2d(mask.float()[None, None], n)[0, 0].reshape(-1), n * n


def edges_encoder(pictures):
    """A tiny stand-in when no encoder is given: brightness and edge directions on a 32 x 32 grid, contrast-normalised."""
    g = pictures.float().mean(-1)[:, None]
    kx = torch.tensor([[1.0, 0, -1], [2, 0, -2], [1, 0, -1]], device=g.device)[None, None] / 4
    gx, gy = F.conv2d(g, kx, padding=1), F.conv2d(g, kx.transpose(2, 3), padding=1)
    mag, ang = (gx ** 2 + gy ** 2).sqrt(), torch.atan2(gy, gx)
    bins = [mag * torch.cos(ang - k * np.pi / 4).clamp_min(0) ** 2 for k in range(8)]
    x = F.adaptive_avg_pool2d(torch.cat(bins + [g * 0.3], 1), 32)
    return x.flatten(2).transpose(1, 2) + 1e-4


def judge(v, f, photos, encoder=None, health_view=True, seed=0):
    """Score one candidate against its photo (or the four pictures of a character sheet). Use one encoder per Photo."""
    if f.shape[0] == 0 or not bool(torch.isfinite(v).all()):
        return {"score": 0.0, "outline": 0.0, "picture": 0.0, "health": 0.0, "camera": None, "turn": 0, "turn_sure": False,
                "checks": meshcheck.health(np.zeros((0, 3)), np.zeros((0, 3)))}
    enc = encoder or edges_encoder
    views = _Views(v, f, seed)
    dev = views.v.device
    normals = raster.vertex_normals(views.v, views.f)
    sheet = len(photos) > 1
    parts = []
    for name, photo in photos.items():
        rgb, soft = photo.square(PICTURE)
        want = photo.square(FINAL)[1] > 0.5
        # The four sheet cameras are known. A single photo may be taken from anywhere, so its camera is searched.
        cams = torch.tensor([[SHEET_AZIMUTH[name], 0.0, SHEET_FOV]], device=dev) if sheet else find_cameras(views, photo)
        outline = torch.stack([overlap(views.exact(c, FINAL), want) for c in cams])
        shots = [raster.render(views.v, views.f, *c.tolist(), size=PICTURE, normals=normals)[0] for c in cams]
        if photo.seen is None:
            photo.seen = enc(rgb.to(dev)[None])
        feats = torch.cat([photo.seen, enc(torch.stack(shots))])
        w, n = grid_weight(soft.to(dev), feats.shape[1])
        feats = feats[:, -n:]
        # Shape only: the photo's own light and colour are not in the grey renders, so the average feature is removed.
        feats = feats - (feats * w[None, :, None]).sum(1, keepdim=True) / w.sum()
        look = torch.tensor([similarity(feats[0], x, w) for x in feats[1:]], device=dev)
        both = W_OUTLINE * outline + W_PICTURE * look
        i = int(both.argmax())
        parts.append({"cams": cams, "outline": outline, "look": look, "both": both, "best": i})
    first = parts[0]
    cam = first["cams"][first["best"]]
    back = raster.view_axes(cam[0:1], cam[1:2])[2][0].cpu().numpy() if health_view else None
    checks = meshcheck.health(views.v.cpu().numpy(), views.f.cpu().numpy(), back)
    outline = float(np.mean([float(p["outline"][p["best"]]) for p in parts]))
    look = float(np.mean([float(p["look"][p["best"]]) for p in parts]))
    turn, sure = (0, False) if sheet else front_turn(first["cams"], first["both"], first["best"])
    return {"score": round(W_OUTLINE * outline + W_PICTURE * look + W_HEALTH * checks["score"], 5),
            "outline": round(outline, 4), "picture": round(look, 4), "health": round(checks["score"], 4), "checks": checks,
            "camera": [round(float(x), 2) for x in cam], "turn": turn, "turn_sure": sure}


def quadrant(az):
    """Which side of the model the photo shows: 0 front, 1 its left, 2 back, 3 its right. A photo is often taken at an angle,
    so up to 65 degrees off still counts as the front: a model that already faces the right way must not be turned."""
    a = (float(az) + 180) % 360 - 180
    if abs(a) <= 65:
        return 0
    return 2 if abs(a) > 135 else (1 if a > 0 else 3)


def front_turn(cams, both, best, margin=0.03):
    """The side the photo shows becomes the front and faces +z. -> (quarter turn in degrees about y, sure?). Not sure (another side fits
    about as well) = no turn: the model's own front is kept."""
    q = quadrant(cams[best, 0])
    rest = [float(b) for c, b in zip(cams, both) if quadrant(c[0]) != q]
    sure = not rest or float(both[best]) - max(rest) >= margin
    return ((-90 * q) % 360 if sure else 0), bool(sure)


def rank(results):
    """Indexes from best to worst (a stable order: ties keep the first try first)."""
    return sorted(range(len(results)), key=lambda i: (-results[i]["score"], i))
