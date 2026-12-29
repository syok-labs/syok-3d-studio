"""Lamps and eyes that glow in the photo glow on the model, and the model gets the photo's colours. Works on a GLB, the photo's
cut-out and the camera that scoring found.

    data, facts = match(glb_bytes, photo_rgba, camera, glow=True)
    data, facts = paint(glb_bytes, photo_rgba, camera, {name: drawn_rgba})

TRELLIS.2 has no channel for light, so a lamp comes out as flat paint. Whether something in the photo glows or is only bright cannot
be told from pixels alone: the caller says so (glow=True, from the vision step). Anything uncertain leaves the model as it was.

Tried and left out: moving the whole model's colour towards the photo by one factor. On the first real model the median asked for +25 % red, +18 %
green, +7 % blue: lighter, but the red armour got redder than in the photo. A photo's own light cannot be told from paint that way."""
import io

import numpy as np
import torch
import torch.nn.functional as F
from PIL import Image
from scipy import ndimage
from scipy.spatial import cKDTree

from . import glb, raster, scoring

VIEW = 1024                                   # pixels of the photo's square
FIT = 0.85                                    # the outlines must overlap at least this much, or nothing is done


def match(data, photo, camera, glow=False):
    """photo: RGBA picture (alpha = subject). camera: [azimuth, elevation, fov] as in a try's facts, for the model in this file
    (before glb.finish turns it). -> (GLB, what was done). The GLB is the same bytes when nothing was done."""
    if not glow:
        return data, {"fit": None, "glow": None}
    js, blob = glb.read(data)
    scene = _Scene(js, blob, photo, camera)
    facts = {"fit": round(scene.fit, 4), "glow": None}
    spots = scene.spots() if scene.fit >= FIT else []
    light = scene.light(spots) if spots else None
    if light is None:
        return data, facts
    picture, facts["glow"] = light
    return glb.write(js, _add_glow(js, blob, _png(picture))), facts


PAINT = 1024                                  # pixels of the colour correction (it is soft: the paint keeps its own detail)
COVER = 0.5                                   # this much of the outside must be seen in the pictures, or the paint stays as it is
TWIN = 4.0                                    # how much the mirrored photo counts against a drawn side (0.5)


def _linear(x):
    return np.where(x <= .04045, x / 12.92, ((x + .055) / 1.055) ** 2.4)


def _screen(x):
    return np.where(x <= .0031308, x * 12.92, 1.055 * np.clip(x, 0, None) ** (1 / 2.4) - .055)


def _soft(x, m, s):
    """Mean of x around every pixel, weighted with m."""
    w = np.maximum(ndimage.gaussian_filter(m.astype(np.float32), s), 1e-5)
    return np.stack([ndimage.gaussian_filter((m * x[..., c]).astype(np.float32), s) / w for c in range(3)], -1)


def _paints(shown, ok, n=8):
    """The model's own main paints -> for each one, how much every pixel is of that paint (they add up to 1)."""
    flat = ndimage.gaussian_filter(shown, (1, 1, 0))
    some = flat[ok][np.random.default_rng(0).permutation(int(ok.sum()))[:20000]] if ok.any() else np.zeros((1, 3), np.float32)
    mid = some[:1]
    while len(mid) < n:                                                             # the paint least like those already there
        d = cKDTree(mid).query(some)[0]
        if d.max() < 0.08:
            break
        mid = np.concatenate([mid, some[[d.argmax()]]])
    for _ in range(12):
        i = cKDTree(mid).query(some)[1]
        mid = np.stack([some[i == k].mean(0) if (i == k).any() else mid[k] for k in range(len(mid))])
    far = np.stack([((flat - m) ** 2).sum(-1) for m in mid])
    like = np.exp(-(far - far.min(0)) / 0.06 ** 2)
    return (like / like.sum(0)).astype(np.float32)


TURN = {"back": 180.0, "left": 270.0, "right": 90.0, "back_left": 225.0}        # a drawn side is asked for as seen from the photo's own camera
NEAR = 45.0


def where_from(scene, picture, name, front):
    """The camera a drawn picture was drawn from, or None. `front` is the photo's. An outline alone does not say it: seen from the back left
    and from the front left, a man with a basket has nearly the same one. So only cameras near the side that was asked for are tried."""
    a = torch.tensor(np.asarray(picture.convert("RGBA"), np.float32) / 255, device=scene.dev)
    want = scoring.Photo(a[..., :3], a[..., 3])
    views = scoring._Views(scene.p, scene.f)
    small, exact = want.square(scoring.COARSE)[1] > 0.5, want.square(scoring.FINAL)[1] > 0.5
    mid = float(front[0]) + TURN.get(name, 180.0)
    cams = scoring._grid(np.arange(mid - NEAR, mid + NEAR + 1, 7.5).tolist(), (-8.0, 2.0, 12.0, 24.0), (8.0, 25.0, 42.0), scene.dev)
    few = scoring._apart(cams, scoring.overlap(views.masks(cams, scoring.COARSE, 6000), small), 4, 12.0)
    fine = want.square(scoring.FINE)[1] > 0.5
    for step in (5.0, 2.0):                                                     # every one of the best few is brought to its own best place first
        near = torch.cartesian_prod(*[torch.tensor([-1.0, 0.0, 1.0], device=scene.dev)] * 3) * torch.tensor([step, step, 2 * step], device=scene.dev)
        cams = (few[:, None] + near[None]).reshape(-1, 3)
        cams[:, 0], cams[:, 2] = cams[:, 0].clamp(mid - NEAR, mid + NEAR), cams[:, 2].clamp(0, 70)
        like = scoring.overlap(views.masks(cams, scoring.FINE, 24000), fine).reshape(len(few), -1)
        few = cams.reshape(len(few), -1, 3)[torch.arange(len(few), device=scene.dev), like.argmax(1)]
    best = max(few, key=lambda c: float(scoring.overlap(views.exact(c, scoring.FINAL), exact)))
    return [round(float(best[0]) % 360, 2), round(float(best[1]), 2), round(float(best[2]), 2)]


def paint(data, photo, camera, drawn, lamps=True, check=lambda: None):
    """The colours of the photo and of the drawn sides on the model's own paint -> (GLB, facts). Every picture is laid over the model
    from its own camera; where they overlap, the paint is multiplied so that its soft colour becomes the picture's: hue closely
    (7 pixels), brightness only in broad areas (40 pixels), so that small shadows of the photo are not painted on. The paint's own detail
    stays. The photo is the truth: where the model has the same part on its other side, with the same paint, that part gets the photo's
    correction too, before any drawn picture is asked (a drawn far side lies in blue shadow, and the shadow became the cloth's colour).
    Parts that no picture shows get the correction of the nearest similar paint, drawn halfway to the average one. With the
    photo alone nothing is done, and a drawing that shows no side of this model is not used (sides.py). On the first real model that guess put a green patch on the side nobody saw."""
    js, blob = glb.read(data)
    facts = {"views": [], "seen": 0.0, "mirrored": 0.0, "done": False, "cameras": {}, "alike": {}, "elsewhere": []}
    from . import sides
    first = None
    s = _Scene(js, blob, photo, camera)                                             # a round lamp has the same outline from everywhere
    found, like = sides.find(s, photo, "photo", camera, 30.0, check)
    if found and like is not None and like > sides.alike(s)[0] + 0.02:
        camera = found
    for name, picture in {"photo": photo, **drawn}.items():
        if name == "photo":
            cam, weight = camera, 1.0
        else:                                                                       # where was this one drawn from?
            cam, weight = sides.find(first, picture, name, camera, check=check), 0.5
            cam, facts["alike"][name] = cam
        if cam is None:                                                             # it shows no side of this model
            facts["elsewhere"].append(name)
            continue
        facts["cameras"][name] = [round(float(c), 3) for c in cam]
        s = _Scene(js, blob, picture, cam)
        if first is None:
            first = s
            fid, w = raster.rasterise(s.uv * PAINT, torch.zeros(len(s.uv), device=s.dev), s.f, PAINT)
            used = fid >= 0
            tri = s.f[fid[used]]
            pos = (s.p[tri] * w[used][..., None]).sum(1)
            normal = F.normalize((raster.vertex_normals(s.p, s.f)[tri] * w[used][..., None]).sum(1), dim=1)
            used = used.cpu().numpy()
            own = np.asarray(s.base.resize((PAINT, PAINT)), np.float32)[used] / 255
            total, seen = np.zeros_like(own), np.zeros(len(own), np.float32)
        if s.fit < FIT:
            continue
        change, ok = s.change(lamps)

        def add(much, x, y):
            nonlocal total, seen
            total, seen = total + change[y, x] * much[:, None], seen + much
        much, x, y = s.shows(pos, normal, ok)
        add(weight * much, x, y)
        facts["views"].append([name, round(s.fit, 3)])
        if name == "photo":
            mirror = _Mirror(s.p, s.f)
            there, x, y = s.shows(mirror.of(pos), mirror.turn(normal), ok, 0.05)
            alike = np.exp(-(np.abs(s._shown()[0][y, x] - own).max(1) / 0.15) ** 2)        # the same part has the same paint
            twin = np.where(seen > 0.05, 0, there * alike * mirror.on(pos, normal))
            add(TWIN * twin, x, y)
            facts["mirrored"] = round(float((twin > 0.05).mean()), 3)
    known = seen > 0.05
    outside = first.outside(pos, normal)                                            # the inside of a wagon is in no picture of anything
    facts["seen"] = round(float(known[outside].mean()), 3) if outside.any() else 0.0
    if facts["seen"] < COVER or len(facts["views"]) < 2:
        return data, facts
    total[known] /= seen[known][:, None]
    if not known.all():
        like = np.concatenate([pos.cpu().numpy() * 2.5, own * 4], 1)
        some = np.random.default_rng(0).permutation(np.nonzero(known)[0])[:60000]
        d, i = cKDTree(like[some]).query(like[~known], k=min(16, len(some)))
        d, i = d.reshape(len(d), -1), i.reshape(len(i), -1)
        near = 1 / (d + 0.05) ** 2
        total[~known] = 0.5 * np.median(total[known], 0) + 0.5 * (total[some][i] * near[..., None]).sum(1) / near.sum(1)[:, None]
    full = np.zeros((PAINT, PAINT, 3), np.float32)
    full[used] = total
    full = full[tuple(ndimage.distance_transform_edt(~used, return_distances=False, return_indices=True))]        # past the seams too
    base = np.asarray(first.base, np.float32) / 255
    size = first.base.size
    gain = np.stack([np.asarray(Image.fromarray(full[..., c]).resize(size, Image.BILINEAR)) for c in range(3)], -1)
    out = Image.fromarray((_screen((_linear(base) * np.exp(gain)).clip(0, 1)).clip(0, 1) * 255 + 0.5).astype(np.uint8))
    facts["done"] = True
    return glb.write(js, glb.with_pictures(js, blob, {first.base_index: (_png(out), "image/png")})), facts


def _png(im):
    o = io.BytesIO()
    im.save(o, "PNG", compress_level=4)
    return o.getvalue()


def _add_glow(js, blob, png):
    js["bufferViews"].append({"buffer": 0, "byteOffset": len(blob), "byteLength": len(png)})
    js["images"].append({"bufferView": len(js["bufferViews"]) - 1, "mimeType": "image/png"})
    base = js["textures"][js["materials"][0]["pbrMetallicRoughness"]["baseColorTexture"]["index"]]
    js["textures"].append({**base, "source": len(js["images"]) - 1})
    js["materials"][0].update(emissiveTexture={"index": len(js["textures"]) - 1, "texCoord": 0}, emissiveFactor=[1.0, 1.0, 1.0])
    return bytearray(blob) + png + b"\0" * (-len(png) % 4)


def _around(values, inside, size):
    """Mean of `values` in a window, counting only the subject's pixels."""
    n = ndimage.uniform_filter(inside.astype(np.float32), size)
    s = ndimage.uniform_filter(np.where(inside, values, 0).astype(np.float32), size)
    return s / np.maximum(n, 1e-4)


def glowing(rgb, inside):
    """Pixels that look like a light: very bright AND much brighter and more saturated than what is around them. -> labels, count.
    Shiny edges are bright but not more saturated; painted parts are saturated but not that bright; both are refused."""
    size = rgb.shape[0]
    top, low = rgb.max(-1), rgb.min(-1)
    vivid = top - low
    wide = max(3, round(0.14 * size))
    calm = inside & (top < 0.62)                                                # the surroundings without the lights themselves
    if calm.sum() < 0.3 * inside.sum():                                         # a bright object: nothing stands out
        return []
    near = ndimage.uniform_filter(calm.astype(np.float32), wide) > 0.05
    b, s = (np.where(near, _around(x, calm, wide), np.median(x[calm])) for x in (top, vivid))
    seed = inside & (top > 0.85) & (vivid > 0.40) & (top > 2.0 * b) & (vivid > 2.0 * s)
    grow = inside & (top > 0.62) & (top > 1.6 * b) & ((vivid > 1.5 * s) | (low > 0.6))          # the rim, and a white-hot centre
    grow = ndimage.binary_fill_holes(grow | seed)
    lab, n = ndimage.label(grow, np.ones((3, 3)))
    keep = []
    for i in range(1, n + 1):
        spot = lab == i
        area = spot.sum() / inside.sum()
        if 5e-5 < area < 0.05 and (seed & spot).sum() > 0.25 * spot.sum():
            keep.append(spot)
    return keep


class _Scene:
    def __init__(self, js, blob, photo, camera):
        prim = glb._only(js)
        att = prim["attributes"]
        self.dev = dev = torch.device("cuda" if torch.cuda.is_available() else "cpu")
        self.p = raster.normalise(torch.tensor(np.array(glb.accessor(js, blob, att["POSITION"])), device=dev).float())
        self.f = torch.tensor(np.array(glb.accessor(js, blob, prim["indices"])).astype(np.int64), device=dev).reshape(-1, 3)
        self.uv = torch.tensor(np.array(glb.accessor(js, blob, att["TEXCOORD_0"])), device=dev).float()
        tex = js["materials"][prim.get("material", 0)]["pbrMetallicRoughness"]["baseColorTexture"]["index"]
        self.base_index = js["textures"][tex]["source"]
        self.base = Image.open(io.BytesIO(glb.picture(js, blob, self.base_index))).convert("RGB")
        a = torch.tensor(np.asarray(photo.convert("RGBA"), np.float32) / 255, device=dev)
        self.photo = scoring.Photo(a[..., :3], a[..., 3])
        self.cam, self.fit = self._closer(camera)
        rgb, soft = self.photo.square(VIEW)
        self.rgb, self.inside = rgb.cpu().numpy(), soft.cpu().numpy() > 0.9
        self.xy, self.z = self._project(self.p)
        self.fid, self.w = raster.rasterise(self.xy, self.z, self.f, VIEW)

    def _closer(self, camera):
        """The camera was found on the rough mesh: a few small steps to the best one for this mesh."""
        views = scoring._Views(self.p, self.f)
        small, exact = self.photo.square(scoring.FINE)[1] > 0.5, self.photo.square(scoring.FINAL)[1] > 0.5
        best = torch.tensor([camera], device=self.dev, dtype=torch.float32)
        for step in (2.5, 1.25, 0.6):
            d = torch.cartesian_prod(*[torch.tensor([-1.0, 0.0, 1.0], device=self.dev)] * 3) * torch.tensor([step, step, 3 * step], device=self.dev)
            c = best + d
            c[:, 2] = c[:, 2].clamp(0, 70)
            best = c[scoring.overlap(views.masks(c, scoring.FINE, 24000), small).argmax()][None]
        return best[0], float(scoring.overlap(views.exact(best[0], scoring.FINAL), exact))

    def _project(self, p):
        """Points -> pixel of the photo's square and depth. The scale and shift come from the whole model, for any points."""
        cam = self.cam[:, None]
        if not hasattr(self, "frame"):
            xy, _ = raster.project(self.p, *cam)
            lo, hi = xy[0].amin(0), xy[0].amax(0)
            self.frame = ((lo + hi) / 2, 0.9 * VIEW / (hi - lo).amax())
        xy, z = raster.project(p, *cam)
        return (xy[0] - self.frame[0]) * self.frame[1] + VIEW / 2, z[0]

    def _front(self):
        """Depth of the nearest surface per pixel, forgiving at edges."""
        z = torch.where(self.fid >= 0, (self.z[self.f[self.fid.clamp_min(0)]] * self.w).sum(-1), torch.full_like(self.w[..., 0], -1e9))
        return F.max_pool2d(z[None, None], 3, 1, 1)[0, 0]

    def shows(self, p, normal, ok, slack=0.02):
        """How well the picture shows each point (facing squared, 0 = not at all), and at which pixel."""
        xy, z = self._project(p)
        facing = normal @ raster.view_axes(self.cam[0:1], self.cam[1:2])[2][0]
        x, y = xy.long().unbind(1)
        inside = (x >= 0) & (y >= 0) & (x < VIEW) & (y < VIEW)
        x, y = x.clamp(0, VIEW - 1), y.clamp(0, VIEW - 1)
        there = inside & (z <= self._front()[y, x] + slack) & (facing > 0.25)
        x, y = x.cpu().numpy(), y.cpu().numpy()
        return (facing.clamp_min(0) ** 2).cpu().numpy() * (there.cpu().numpy() & ok[y, x]), x, y

    def outside(self, p, normal):
        """Which points can be seen at all from any of the inspector's sides."""
        seen = np.zeros(len(p), bool)
        for az, el in raster.SIDES.values():
            other = object.__new__(_Scene)
            other.p, other.f, other.dev = self.p, self.f, self.dev
            other.cam = torch.tensor([az, el, 0.0], device=self.dev)
            xy, other.z = other._project(self.p)
            other.fid, other.w = raster.rasterise(xy, other.z, self.f, VIEW)
            seen |= other.shows(p, normal, np.ones((VIEW, VIEW), bool))[0] > 0
        return seen

    def _shown(self):
        """The model's own paint, unlit, from the photo's camera -> (VIEW, VIEW, 3) in 0..1 and where the model is."""
        hit = self.fid >= 0
        q = (self.uv[self.f[self.fid[hit]]] * self.w[hit][..., None]).sum(1)
        pic = torch.tensor(np.asarray(self.base), device=self.dev).float() / 255
        out = torch.zeros(VIEW, VIEW, 3, device=self.dev)
        out[hit] = F.grid_sample(pic.permute(2, 0, 1)[None], (q * 2 - 1)[None, None], align_corners=False, padding_mode="border")[0, :, 0].T
        return out.cpu().numpy(), hit.cpu().numpy()

    def change(self, lamps=True):
        """log(picture / paint), soft, per pixel of the picture's square, and where it may be used. Lamps are left out
        (lamps=False: it is known that there are none)."""
        shown, hit = self._shown()
        ok = hit & self.inside
        for spot in glowing(self.rgb, self.inside) if lamps else []:
            ok &= ~ndimage.binary_dilation(spot, iterations=8)
        want, have = _linear(self.rgb), _linear(shown)

        def light(x):
            return (x * [0.2126, 0.7152, 0.0722]).sum(-1, keepdims=True) + 0.004
        # brightness: one for all paints, or the dark squares of a checked shirt become as light as the white ones
        broad = np.log(light(_soft(want, ok, 40)) / light(_soft(have, ok, 40))).clip(-1.2, 1.2)
        half = [x[::2, ::2] for x in (ndimage.uniform_filter(want, (2, 2, 0)), ndimage.uniform_filter(have, (2, 2, 0)), shown, ok, hit)]
        want, have, shown, sees, hit = half
        out, sure = np.zeros_like(want, np.float32), np.full(sees.shape, 1e-6, np.float32)
        for like in _paints(shown, sees):
            # hue: a paint is judged by its own pixels, away from its edges: photo and model never lie exactly on each other there
            core = ndimage.grey_erosion(np.where(hit, like, 1), 5) * sees
            if core.sum() < 50:
                continue
            a, b = _soft(want, core, 5), _soft(have, core, 5)
            hue = np.log((a + 0.004) / light(a)) - np.log((b + 0.004) / light(b))
            w = like * np.minimum(ndimage.gaussian_filter(core.astype(np.float32), 5) / 0.02, 1)
            out += hue.clip(-1.5, 1.5) * w[..., None]
            sure += w
        out, sure = (x.repeat(2, 0).repeat(2, 1) for x in (out, sure))
        ok &= sure > 0.25                                                          # too thin or too torn to be judged
        return np.where(ok[..., None], out / sure[..., None] + broad, 0).astype(np.float32), ok

    # ---------------------------------------------------------------- glow

    def spots(self):
        """[(spot in the photo, (dy, dx) to the same thing on the model)]. The model's lamp sits a few pixels off: look for the place
        nearby where the model's paint is most like a lamp (bright and vivid against its surroundings)."""
        shown, hit = self._shown()
        like = shown.max(-1) - shown.min(-1) + shown.max(-1)
        like = np.where(hit, like - _around(like, hit, round(0.08 * VIEW)), -1)
        out, reach = [], round(0.025 * VIEW)
        for spot in glowing(self.rgb, self.inside):
            ys, xs = np.nonzero(spot)
            score = {}
            for dy in range(-reach, reach + 1, 2):
                for dx in range(-reach, reach + 1, 2):
                    y, x = (ys + dy).clip(0, VIEW - 1), (xs + dx).clip(0, VIEW - 1)
                    score[dy, dx] = like[y, x].mean() - 0.004 * np.hypot(dy, dx)
            best = max(score, key=score.get)
            if score[best] < 0.15:                                                 # nothing lamp-like there: trust the camera
                best = (0, 0)
            out.append((spot, best))
        return out

    def light(self, spots):
        """The emissive picture and its facts, or None when no spot lands on the model."""
        n = min(self.base.width, 2048)
        fid, w = raster.rasterise(self.uv * n, torch.zeros(len(self.uv), device=self.dev), self.f, n)
        used = fid >= 0
        tri = self.f[fid[used]]
        pos = (self.p[tri] * w[used][..., None]).sum(1)
        normal = F.normalize((raster.vertex_normals(self.p, self.f)[tri] * w[used][..., None]).sum(1), dim=1)
        paint = torch.tensor(np.asarray(self.base.resize((n, n))), device=self.dev)[used].float() / 255
        eye = raster.view_axes(self.cam[0:1], self.cam[1:2])[2][0]
        front = torch.where(self.fid >= 0, (self.z[self.f[self.fid.clamp_min(0)]] * self.w).sum(-1), torch.full_like(self.w[..., 0], -1e9))
        front = F.max_pool2d(front[None, None], 3, 1, 1)[0, 0]                # the nearest surface, forgiving at edges
        glows = torch.zeros(len(pos), 3, device=self.dev)
        mirror, count, twins = None, 0, 0
        for spot, (dy, dx) in spots:
            soft = np.clip(ndimage.gaussian_filter(spot.astype(np.float32), 1.5) * 1.5, 0, 1)
            pic = torch.tensor(np.roll(self.rgb * soft[..., None], (dy, dx), (0, 1)), device=self.dev).float()

            def shine(p, facing, slack=0.02):
                xy, z = self._project(p)
                ok = (facing > 0.05) & (z <= self._at(front[None], xy)[:, 0] + slack)
                return self._at(pic.permute(2, 0, 1), xy) * ok[:, None]
            add = shine(pos, normal @ eye)
            lit = add.amax(1) > 0.3
            if int(lit.sum()) < 12:
                continue
            count += 1
            glows = torch.maximum(glows, add)
            mirror = mirror or _Mirror(self.p, self.f)
            if mirror.same(pos[lit], normal[lit]):
                twin = shine(mirror.of(pos), mirror.turn(normal) @ eye, 0.05)      # the two sides are never exactly alike
                seen = mirror.of(pos[lit])                                    # a twin the photo shows without light stays dark
                xy, z = self._project(seen)
                shows = (mirror.turn(normal[lit]) @ eye > 0.3) & (z <= self._at(front[None], xy)[:, 0] + 0.02)
                other = twin.amax(1) > 0.3
                if float(shows.float().mean()) < 0.3 and int(other.sum()) >= 12 and \
                        float((paint[lit].median(0).values - paint[other].median(0).values).abs().max()) < 0.2:      # painted alike: the same part
                    twins += 1
                    glows = torch.maximum(glows, twin)
        if not count:
            return None
        out = np.zeros((n, n, 3), np.float32)
        on = used.cpu().numpy()
        out[on] = glows.cpu().numpy()
        near = ndimage.distance_transform_edt(~on, return_distances=False, return_indices=True)
        out = out[near[0], near[1]] * (ndimage.distance_transform_cdt(~on) <= 4)[..., None]     # past the edge of each patch: no dark seams
        return Image.fromarray((out * 255 + 0.5).clip(0, 255).astype(np.uint8)), {"spots": count, "mirrored": twins}

    def _at(self, pic, xy):
        """Picture (C, VIEW, VIEW) read at pixel places (N, 2) -> (N, C)."""
        return F.grid_sample(pic[None], (xy / VIEW * 2 - 1)[None, None], align_corners=False, padding_mode="zeros")[0, :, 0].T


class _Mirror:
    """The model's own mirror plane: upright, best of small turns and shifts around the middle."""

    def __init__(self, p, f):
        pts, normals = raster.sample_surface(p, f, 100000)
        pts, self.normals = pts.cpu().numpy(), normals.cpu().numpy()
        self.dev = p.device
        self.tree = cKDTree(pts)
        some = pts[:3000]
        best = (1e9, 0.0, 0.0)
        for turns, shifts in ((np.arange(-90, 90, 10), np.linspace(-0.08, 0.08, 5)), (np.arange(-6, 7, 3), np.linspace(-0.03, 0.03, 5)),
                              (np.arange(-1.5, 1.6, 0.75), np.linspace(-0.01, 0.01, 5))):
            _, t0, s0 = best
            for t in turns + t0:
                n = np.array([np.cos(np.radians(t)), 0, np.sin(np.radians(t))])
                for s in shifts + s0:
                    q = some - 2 * np.outer(some @ n - s, n)
                    d = np.median(self.tree.query(q)[0])                       # the median: a raised leg does not matter
                    if d < best[0]:
                        best = (d, t, s)
        self.n = torch.tensor([np.cos(np.radians(best[1])), 0, np.sin(np.radians(best[1]))], dtype=torch.float32, device=self.dev)
        self.shift = best[2]
        self.pts = pts

    def of(self, p):
        return p - 2 * ((p @ self.n) - self.shift)[:, None] * self.n

    def turn(self, n):
        return n - 2 * (n @ self.n)[:, None] * self.n

    def on(self, p, normal):
        """Per point: is there surface, facing the same way, where its mirror image lies?"""
        q, n = self.of(p).cpu().numpy(), self.turn(normal).cpu().numpy()
        far, i = self.tree.query(q)
        off = np.abs(((q - self.pts[i]) * self.normals[i]).sum(1))
        return (far < 0.04) & (off < 0.02) & ((n * self.normals[i]).sum(1) > 0.5)

    def same(self, p, normal):
        """Is the surface around these points there on the other side too, within 1 % of the model's radius? Measured
        to the flat piece of surface at the nearest sample, so the gaps between samples do not count."""
        size = float(p.amax(0).sub(p.amin(0)).amax())
        around = self.pts[self.tree.query_ball_point(p.mean(0).cpu().numpy(), max(1.5 * size, 0.06))]
        q = self.of(torch.tensor(np.concatenate([p[:2000].cpu().numpy(), around]), dtype=torch.float32, device=self.dev)).cpu().numpy()
        far, i = self.tree.query(q)
        d = np.where(far < 0.03, np.abs(((q - self.pts[i]) * self.normals[i]).sum(1)), 1.0)
        away = abs(float(p.mean(0) @ self.n) - self.shift)
        return bool(np.quantile(d, 0.9) < 0.01 and away > 0.02)
