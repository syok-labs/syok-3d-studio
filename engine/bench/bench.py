"""Compare engines fairly: the same pictures in, every engine's GLB files scored by the same code (CPU, no internet).

    results/
      pictures/<name>.png                 the pictures every engine was given
      truth/<name>.glb                    optional: the true shape, for the shape score
      engines/<engine>/<name>.glb         what each engine made (syok, tripo, meshy, hyper3d, ...)
    python bench/bench.py results [--out results/scores.json] [--comfy /path/ComfyUI --dino dino_v3_vit_l.safetensors]

Scores, all 0..1 and higher is better:
    outline   overlap of the silhouette with the picture's, at the best camera found
    picture   likeness of the shaded shape to the picture (edges, or DINOv3 features when --comfy and --dino are given)
    colour    likeness of the textured model's colours to the picture's
    health    no crumbs, holes or flat back
    shape     only with truth: F-score of points within 2 % of the object's size, after the best quarter turn and small fit
Rules that keep it fair: a missing or unreadable file scores 0 and stays in the average; every engine gets the same pictures;
the engine names are not used by the scoring; differences come with a 95 % interval (paired bootstrap over the pictures) and count
only when the interval leaves out zero. Take the engines' files as they come: do not pick the best of several downloads for one
engine only. Read each service's terms before you publish a comparison."""
import argparse
import json
import sys
from pathlib import Path

import numpy as np
import torch
import torch.nn.functional as F
from PIL import Image
from scipy.spatial import cKDTree

ENGINE = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(ENGINE))
from syok3d import prep, raster, scoring  # noqa: E402

PARTS = ("outline", "picture", "colour", "health", "shape")


def load(path):
    """Any engine's GLB -> vertices, faces, UVs + picture or vertex colours. All parts joined, node transforms applied."""
    import trimesh
    scene = trimesh.load(path, file_type="glb", force="scene", process=False)
    v, f, col, n = [], [], [], 0
    for g in scene.dump():
        if not isinstance(g, trimesh.Trimesh) or len(g.faces) == 0:
            continue
        v.append(np.asarray(g.vertices, np.float32))
        f.append(np.asarray(g.faces, np.int64) + n)
        col.append(colours(g))
        n += len(g.vertices)
    if not v:
        raise ValueError("no triangles")
    return (torch.tensor(np.concatenate(v)), torch.tensor(np.concatenate(f))), torch.tensor(np.concatenate(col), dtype=torch.float32)


def colours(g):
    """One colour per vertex, read from the texture at the vertex (enough for a 32 x 32 colour comparison)."""
    n = len(g.vertices)
    vis = g.visual
    mat = getattr(vis, "material", None)
    tex = getattr(mat, "baseColorTexture", None)
    factor = getattr(mat, "baseColorFactor", None)
    base = np.ones(3) if factor is None else np.asarray(factor, float)[:3] / (255 if np.max(factor) > 1 else 1)
    uv = getattr(vis, "uv", None)
    if tex is not None and uv is not None and len(uv) == n:
        a = np.asarray(tex.convert("RGB"), np.float32) / 255
        u = np.mod(np.asarray(uv), 1.0)                          # trimesh gives v upwards
        y = ((1 - u[:, 1]) * a.shape[0]).astype(int).clip(0, a.shape[0] - 1)
        return a[y, (u[:, 0] * a.shape[1]).astype(int).clip(0, a.shape[1] - 1)] * base
    if getattr(vis, "kind", None) == "vertex":
        return np.asarray(vis.vertex_colors, np.float32)[:, :3] / 255
    return np.tile(base, (n, 1))


def colour_score(v, f, col, cam, photo):
    """Mean colour difference on a 32 x 32 grid where both show the object. Overall brightness is matched first: engines are
    not told how the picture was lit."""
    shot, m = raster.render(v, f, *cam, size=256, colours=col)
    rgb, soft = photo.square(256)
    w = (F.adaptive_avg_pool2d((m.float() * (soft > .5))[None, None], 32)[0, 0] > .5)
    if w.sum() < 8:
        return 0.0
    a, b = (F.adaptive_avg_pool2d(x.permute(2, 0, 1)[None], 32)[0][:, w] for x in (shot, rgb))
    a = a * (b.mean() / a.mean().clamp_min(1e-3))
    return float((1 - (a - b).abs().mean() / 0.35).clamp(0, 1))


def shape_score(v, f, tv, tf, near=0.02, n=8000):
    """F-score after trying the four quarter turns and settling size and place with a few closest-point rounds."""
    q, _ = raster.sample_surface(raster.normalise(tv), tf, n, 1)
    q = q.numpy()
    p0, _ = raster.sample_surface(raster.normalise(v), f, n, 2)
    tree, size, best = cKDTree(q), np.ptp(q, axis=0).max(), 0.0
    for turn in range(4):
        c, s = [(1, 0), (0, 1), (-1, 0), (0, -1)][turn]
        p = p0.numpy() @ np.array([[c, 0, s], [0, 1, 0], [-s, 0, c]], float).T
        for _ in range(12):                                      # scale and shift only: a wrong direction must cost points
            d, i = tree.query(p)
            keep = d <= np.quantile(d, .8)
            a, b = p[keep], q[i[keep]]
            am, bm = a.mean(0), b.mean(0)
            k = np.clip(((a - am) * (b - bm)).sum() / max(((a - am) ** 2).sum(), 1e-9), .8, 1.25)
            p = (p - am) * k + bm
        pr, rc = (tree.query(p)[0] < near * size).mean(), (cKDTree(p).query(q)[0] < near * size).mean()
        best = max(best, 2 * pr * rc / max(pr + rc, 1e-9))
    return float(best)


def score_file(path, photo, truth, encoder):
    """One GLB -> its scores. Anything that cannot be read scores 0."""
    row = dict.fromkeys(PARTS[:4] + (("shape",) if truth else ()), 0.0)
    try:
        (v, f), col = load(path)
        r = scoring.judge(v, f, {"front": photo}, encoder)
        row.update(outline=r["outline"], picture=r["picture"], health=r["health"], colour=colour_score(v, f, col, r["camera"], photo))
        if truth:
            (tv, tf), _ = load(truth)
            row["shape"] = shape_score(v, f, tv, tf)
        row["triangles"] = int(len(f))
    except Exception as e:                                       # a broken file is a result, not a reason to stop
        row["error"] = f"{type(e).__name__}: {e}"[:200]
    row["score"] = float(np.mean([row[k] for k in PARTS if k in row]))
    return row


def interval(a, b, rounds=10000, seed=0):
    """95 % interval of the mean difference a - b over the same pictures."""
    d = np.asarray(a, float) - np.asarray(b, float)
    r = np.random.default_rng(seed)
    m = d[r.integers(0, len(d), (rounds, len(d)))].mean(1)
    return float(d.mean()), float(np.quantile(m, .025)), float(np.quantile(m, .975))


def read_photo(path):
    im = prep.read_picture(Path(path).read_bytes(), Path(path).name)
    mask = prep.own_mask(im)
    a = np.asarray(im)[..., :3].astype(np.float32) / 255
    if mask is None:                                             # plain wall: what differs from the picture's border
        edge = np.concatenate([a[:4].reshape(-1, 3), a[-4:].reshape(-1, 3), a[:, :4].reshape(-1, 3), a[:, -4:].reshape(-1, 3)])
        if edge.std(0).max() > 0.04:
            raise SystemExit(f"{path}: give the picture a transparent background or a plain wall, so that the outline is known.")
        mask = (np.abs(a - np.median(edge, 0)).max(-1) > 0.05).astype(np.float32)
    mask, _ = prep.clean_mask(mask)
    return scoring.Photo(torch.tensor(a), torch.tensor(mask, dtype=torch.float32))


def dino_encoder(comfy, weights):
    """The engine's DINOv3 through a local ComfyUI, on the CPU."""
    argv, sys.argv = sys.argv, sys.argv[:1]
    sys.path.insert(0, comfy)
    import comfy.cli_args
    sys.argv = argv
    comfy.cli_args.args.cpu = True
    import comfy.clip_vision
    sys.path.insert(0, str(ENGINE / "comfy_nodes"))
    import syok_engine
    return syok_engine.dino(comfy.clip_vision.load(weights))


def run(folder, encoder=None):
    folder = Path(folder)
    names = sorted(p.stem for p in (folder / "pictures").glob("*.png"))
    engines = sorted(p.name for p in (folder / "engines").iterdir() if p.is_dir())
    if not names or not engines:
        raise SystemExit("Nothing to compare: put pictures in pictures/ and GLB files in engines/<engine>/.")
    out = {"pictures": names, "engines": {e: {} for e in engines}, "features": "dinov3" if encoder else "edges"}
    for n in names:
        photo = read_photo(folder / "pictures" / f"{n}.png")
        truth = folder / "truth" / f"{n}.glb"
        for e in engines:
            out["engines"][e][n] = score_file(folder / "engines" / e / f"{n}.glb", photo, truth if truth.is_file() else None, encoder)
    return out


def table(out):
    names, engines = out["pictures"], out["engines"]
    mean = {e: {k: float(np.mean([r.get(k, 0) for r in rows.values()])) for k in ("score", *PARTS)} for e, rows in engines.items()}
    order = sorted(engines, key=lambda e: -mean[e]["score"])
    cols = [k for k in ("score", *PARTS) if any(k in r for r in engines[order[0]].values())]
    print(f"{len(names)} pictures; features: {out['features']}\n" + "engine".ljust(16) + "".join(c.rjust(9) for c in cols) + "   failed")
    for e in order:
        print(e.ljust(16) + "".join(f"{mean[e][c]:9.3f}" for c in cols) + f"{sum('error' in r for r in engines[e].values()):9d}")
    a = order[0]
    for b in order[1:]:
        d, lo, hi = interval(*[[engines[e][n]["score"] for n in names] for e in (a, b)])
        print(f"{a} - {b}: {d:+.3f} [{lo:+.3f}, {hi:+.3f}] " + ("clear" if lo > 0 else "no clear difference"))
    return order


def main():
    a = argparse.ArgumentParser()
    a.add_argument("folder")
    a.add_argument("--out")
    a.add_argument("--comfy")
    a.add_argument("--dino")
    a = a.parse_args()
    out = run(a.folder, dino_encoder(a.comfy, a.dino) if a.comfy and a.dino else None)
    table(out)
    if a.out:
        Path(a.out).write_text(json.dumps(out, indent=1))


if __name__ == "__main__":
    main()
