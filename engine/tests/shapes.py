"""Random synthetic objects, photos of them, and good and bad copies: the ground truth for the scoring tests.

Two families of objects that share no code path for the layout, so that weights set on one are tested on the other:
"things" (stacked and attached blocks, balls, cones, tubes) and "figures" (creature-like bodies with limbs).
Seeds below 1000 are for calibration, seeds from 5000 are for the test."""
import numpy as np
import torch

CALIBRATION, HELD_OUT = 0, 5000


def box(size):
    v = np.array([[x, y, z] for x in (-.5, .5) for y in (-.5, .5) for z in (-.5, .5)], float) * size
    f = [[0, 1, 3], [0, 3, 2], [4, 6, 7], [4, 7, 5], [0, 4, 5], [0, 5, 1], [2, 3, 7], [2, 7, 6], [0, 2, 6], [0, 6, 4], [1, 5, 7], [1, 7, 3]]
    return subdivide(v, np.array(f), 2)


def subdivide(v, f, n):
    for _ in range(n):
        m = {}
        out, pts = [], list(map(tuple, v))
        for a, b, c in f:
            mid = []
            for i, j in ((a, b), (b, c), (c, a)):
                k = (min(i, j), max(i, j))
                if k not in m:
                    m[k] = len(pts)
                    pts.append(tuple((np.array(pts[i]) + np.array(pts[j])) / 2))
                mid.append(m[k])
            out += [[a, mid[0], mid[2]], [mid[0], b, mid[1]], [mid[2], mid[1], c], mid]
        v, f = np.array(pts), np.array(out)
    return v, f


def lathe(profile, n=20):
    """Closed surface of revolution about y; profile = [(radius, y), ...] bottom to top (ends are closed)."""
    v, f = [[0, profile[0][1], 0]], []
    for r, y in profile:
        for k in range(n):
            a = 2 * np.pi * k / n
            v.append([r * np.cos(a), y, r * np.sin(a)])
    v.append([0, profile[-1][1], 0])
    top = len(v) - 1
    for k in range(n):
        f.append([0, 1 + k, 1 + (k + 1) % n])
        for i in range(len(profile) - 1):
            a, b = 1 + i * n + k, 1 + i * n + (k + 1) % n
            f += [[a, a + n, b], [b, a + n, b + n]]
        e = 1 + (len(profile) - 1) * n
        f.append([top, e + (k + 1) % n, e + k])
    return np.array(v, float), np.array(f)


def ball(r=.5, n=20):
    a = np.linspace(-np.pi / 2, np.pi / 2, 12)[1:-1]
    return lathe([(r * np.cos(x), r * np.sin(x)) for x in a], n)


def turn(axis, deg):
    c, s = np.cos(np.radians(deg)), np.sin(np.radians(deg))
    i, j = [(1, 2), (2, 0), (0, 1)][axis]
    m = np.eye(3)
    m[i, i] = m[j, j] = c
    m[i, j], m[j, i] = -s, s
    return m


def limb(a, b, r0, r1):
    a, b = np.array(a, float), np.array(b, float)
    d = b - a
    ln = np.linalg.norm(d)
    v, f = lathe([(r0 * .6, -r0 * .5), (r0, 0), (r1, ln), (r1 * .6, ln + r1 * .5)], 12)
    y = d / ln
    x = np.cross(y, [0.3, 0.1, 0.9])
    x /= np.linalg.norm(x)
    return v @ np.stack([x, y, np.cross(x, y)]) + a, f


def things(r):
    parts = []
    base = r.uniform(.5, 1.2, 3)
    parts.append(box(base) if r.random() < .6 else tuple([ball()[0] * base, ball()[1]]))
    for _ in range(r.integers(2, 6)):
        s = r.uniform(.15, .7, 3)
        k = r.integers(4)
        v, f = [box(s), (ball()[0] * s, ball()[1]), lathe([(s[0] / 2, 0), (s[0] * r.uniform(.05, .5), s[1])]),
                lathe([(s[0] / 2, 0), (s[0] / 2, s[1])])][k]
        d = r.normal(size=3)
        d /= np.abs(d).max()
        v = v @ turn(int(r.integers(3)), r.uniform(0, 90)).T + d * base * .55
        parts.append((v, f))
    return parts


def figures(r):
    h, w = r.uniform(.5, .9), r.uniform(.22, .4)
    b = ball()
    parts = [(b[0] * [w * 2, h, w * r.uniform(1.1, 1.8)] + [0, .8, 0], b[1])]
    head = r.uniform(.3, .55)
    parts.append((b[0] * head + [0, .8 + h / 2 + head * .35, r.uniform(0, .15)], b[1]))
    lift, spread = r.uniform(-.5, .6), r.uniform(.35, .8)
    for s in (-1, 1):
        up = lift if s < 0 else lift + r.uniform(-.5, .5)
        parts.append(limb([s * w * .8, .95, 0], [s * (w + spread), .95 + up, r.uniform(-.1, .35)], .1, .07))
        parts.append(limb([s * w * .5, .55, 0], [s * w * r.uniform(.5, 1.2), 0, r.uniform(-.1, .15)], .13, .1))
    if r.random() < .7:
        parts.append(limb([0, .65, -w * .6], [r.uniform(-.4, .4), r.uniform(.3, 1), -w - r.uniform(.3, .7)], .09, .04))
    if r.random() < .7:
        c = lathe([(r.uniform(.15, .3), 0), (.02, r.uniform(.2, .5))])
        parts.append((c[0] + [0, .8 + h / 2 + head * .75, 0], c[1]))
    if r.random() < .5:
        x = box(np.array([w * 1.6, h * .8, .25]))
        parts.append((x[0] + [0, .85, -w * .9], x[1]))
    return parts


def join(parts):
    v, f, n = [], [], 0
    for a, b in parts:
        v.append(a)
        f.append(np.asarray(b) + n)
        n += len(a)
    return np.concatenate(v), np.concatenate(f)


def make(family, seed):
    r = np.random.default_rng(seed)
    return {"things": things, "figures": figures}[family](r), r


def wobble(v, r, amount):
    """A smooth, low-frequency change of shape."""
    out = v.copy()
    size = np.ptp(v, axis=0).max()
    for _ in range(4):
        k, ph, d = r.normal(size=3) * 4 / size, r.uniform(0, 6.3), r.normal(size=3)
        out += amount * size / 4 * np.sin(v @ k + ph)[:, None] * d
    return out


BAD = ("stretched", "moved_part", "missing_part", "extra_part", "lumpy", "other_object", "flat_relief", "shards", "holes")


def candidate(kind, parts, r, family="things", view=None):
    """One try. "good" is the object with small errors; every other kind has one clear fault on top of the same errors."""
    parts = [(p[0].copy(), p[1].copy()) for p in parts]
    size = np.ptp(join(parts)[0], axis=0).max()
    big = [i for i in range(1, len(parts))]
    if kind == "moved_part":
        i = r.choice(big)
        d = r.normal(size=3)
        parts[i] = (parts[i][0] + d / np.linalg.norm(d) * size * r.uniform(.18, .35), parts[i][1])
    elif kind == "missing_part":
        parts.pop(int(r.choice(big)))
    elif kind == "extra_part":
        b = box(np.full(3, size * r.uniform(.15, .3)))
        d = r.normal(size=3)
        parts.append((b[0] + parts[0][0].mean(0) + d / np.linalg.norm(d) * size * .5, b[1]))
    elif kind == "other_object":
        parts, _ = make(family, int(r.integers(10 ** 6, 10 ** 7)))
    v, f = join(parts)
    v = wobble(v, r, .012)
    if kind == "stretched":
        s = np.ones(3)
        s[r.integers(3)] = r.choice([.65, 1.45])
        v = v * s
    elif kind == "lumpy":
        v = wobble(v, r, .09)
    elif kind == "flat_relief":
        d = np.asarray(view)
        x = v @ d
        v = v - np.outer(np.where(x > np.median(x), (x - np.median(x)) * .85, x - np.median(x)), d)
    elif kind == "shards":
        for _ in range(12):
            b = box(r.uniform(.02, .06, 3) * size)
            c = v[r.integers(len(v))] + r.normal(size=3) * size * .05
            f = np.concatenate([f, b[1] + len(v)])
            v = np.concatenate([v, b[0] + c])
    elif kind == "holes":
        c = v[r.integers(len(v))]
        far = np.linalg.norm(v[f].mean(1) - c, axis=1)
        f = f[far > np.quantile(far, .12)]
    q = r.choice([0, 0, 0, 90, 180, 270])                         # the model's own front is not always the photo's
    return v @ turn(1, q).T, f, int(q)


def tensor(v, f):
    return torch.tensor(np.asarray(v), dtype=torch.float32), torch.tensor(np.asarray(f), dtype=torch.long)


def photograph(parts, r, size=320):
    """A coloured, lit photo of the object from a random camera -> (rgb, mask, camera)."""
    from syok3d import raster
    v, f = join(parts)
    col = np.concatenate([np.repeat(r.uniform(.1, 1, (1, 3)), len(p[0]), 0) for p in parts])
    cam = (float(r.uniform(-60, 60)), float(r.uniform(-5, 35)), float(r.uniform(15, 50)))
    vt, ft = tensor(v, f)
    rgb, m = raster.render(vt, ft, *cam, size=size, colours=torch.tensor(col, dtype=torch.float32))
    gain = torch.tensor(r.uniform(.6, 1.15, 3), dtype=torch.float32)
    rgb = (rgb * gain + torch.tensor(r.normal(0, .02, (size, size, 3)), dtype=torch.float32)).clamp(0, 1)
    return rgb, m.float(), cam


def view_vector(cam):
    from syok3d import raster
    return raster.view_axes(torch.tensor([cam[0]]), torch.tensor([cam[1]]))[2][0].numpy()


def case(family, seed, tries=4):
    """One test case: a photo and `tries` candidates of which exactly one (index `good`) is right."""
    parts, r = make(family, seed)
    rgb, mask, cam = photograph(parts, r)
    good = int(r.integers(tries))
    kinds = list(r.choice(BAD, tries, replace=False))
    kinds[good] = "good"
    cands = [candidate(k, parts, r, family, view_vector(cam)) for k in kinds]
    return {"rgb": rgb, "mask": mask, "cam": cam, "good": good, "kinds": kinds, "candidates": cands}
