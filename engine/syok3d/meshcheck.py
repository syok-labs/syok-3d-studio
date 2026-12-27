"""Mesh health: loose pieces, holes, flat (relief-like) backs, watertight or not. numpy + scipy only.

The tries are judged on the network's raw mesh, before the exporter makes one clean solid of it. TRELLIS.2 builds that mesh cell by
cell: 4 to 5 % open edges, 1.2 to 1.5 million doubled edges and specks of dust are NORMAL there and gone in the finished file (first
real run, tests/test_health.py). So edges are only counted and reported. The score looks at what survives the clean-up: loose chunks
of a real size, openings wide enough to look inside, and flat backs."""
import numpy as np
from scipy import ndimage
from scipy.sparse import coo_matrix
from scipy.sparse.csgraph import connected_components


DUST = 0.0002                                 # share of the surface


def weld(v, f, tol=1e-6):
    """Merge vertices at the same place (UV seams split them) -> faces that index places, and how many places."""
    v = np.asarray(v, np.float64)
    f = np.asarray(f, np.int64).reshape(-1, 3)
    size = float(np.ptp(v, axis=0).max()) if len(v) else 1.0
    q = np.round((v - v.min(0)) / max(size * tol, 1e-12)).astype(np.int64)      # 0 .. 1/tol, so three fit in 63 bits
    _, inv = np.unique((q[:, 0] << 42) | (q[:, 1] << 21) | q[:, 2], return_inverse=True)
    g = inv.reshape(-1)[f]
    keep = (g[:, 0] != g[:, 1]) & (g[:, 1] != g[:, 2]) & (g[:, 0] != g[:, 2])
    return g[keep], int(inv.max()) + 1 if len(v) else 0, keep


def edge_counts(g, n):
    """-> (edges used by one triangle = holes, edges used by three or more, all edges, edges turned the wrong way)."""
    a = np.concatenate([g[:, 0], g[:, 1], g[:, 2]])
    b = np.concatenate([g[:, 1], g[:, 2], g[:, 0]])
    key = np.minimum(a, b) * n + np.maximum(a, b)
    way = np.where(a < b, 1, -1)
    _, inv, cnt = np.unique(key, return_inverse=True, return_counts=True)
    turn = np.bincount(inv.reshape(-1), weights=way)
    return int((cnt == 1).sum()), int((cnt > 2).sum()), len(cnt), int(((cnt == 2) & (turn != 0)).sum())


def health(v, f, view=None):
    """Numbers and one 0..1 score (1 = clean). `view`: unit vector from the model to the photo's camera; with it, a model
    that is only a thin relief with a flat back is marked down."""
    v, f = np.asarray(v, np.float64), np.asarray(f, np.int64).reshape(-1, 3)
    if len(f) == 0:
        return {"score": 0.0, "pieces": 0, "loose": 1.0, "holes": 1.0, "flat_back": 0.0, "watertight": False,
                "open_edges": 0, "bad_edges": 0, "triangles": 0}
    g, n, keep = weld(v, f)
    t = v[f[keep]]
    cross = np.cross(t[:, 1] - t[:, 0], t[:, 2] - t[:, 0])
    area = np.linalg.norm(cross, axis=1) / 2
    total = max(area.sum(), 1e-20)
    links = coo_matrix((np.ones(2 * len(g), np.int8), (np.r_[g[:, 0], g[:, 1]], np.r_[g[:, 1], g[:, 2]])), shape=(n, n))
    _, lab = connected_components(links, directed=False)
    by = np.bincount(lab[g[:, 0]], weights=area)
    by = by[by > 0]
    # Real objects may be built from a few separate big parts. Chunks are what is wrong: pieces under 1.5 % of the surface each.
    # Under 0.02 % it is dust, which the exporter drops.
    chunks = by[(by < 0.015 * total) & (by >= DUST * total)]
    loose = max(float(chunks.sum() / total) / 0.06, len(chunks) / 24)
    single, many, edges, turned = edge_counts(g, n)
    out = {"triangles": int(len(f)), "pieces": int((by > total * 1e-5).sum()), "chunks": len(chunks), "loose": round(min(loose, 1.0), 4),
           "holes": round((openings(t, area, 64) + openings(t, area, 32)) / 2, 4) if single else 0.0, "open_edges": single, "bad_edges": many + turned,
           "watertight": bool(len(g)) and single == 0 and many == 0 and turned == 0, "flat_back": 0.0}
    if view is not None:
        out["flat_back"] = flat_back(t, cross, area, np.asarray(view, np.float64))
    # Full marks lost: 6 % of the surface in chunks (or 24 of them), half of the surface open to the inside, a full flat relief.
    out["score"] = float((1 - 0.6 * min(loose, 1)) * (1 - 0.6 * min(out["holes"] / 0.5, 1)) * (1 - 0.6 * out["flat_back"]))
    return out


def openings(t, area, n, points=400_000):
    """Share of the surface (0..1) that is a thin skin around a space one can look into through an opening: a shell with a hole.

    On a grid of n cells the outside is flooded; cracks narrower than a cell let nothing through (n = 64: 1.6 % of the size,
    n = 32: 3 %; health() takes both, so an opening between the two counts half). A solid keeps
    its inside dry. In a shell with a hole the inside gets wet, but it is still hidden: from there the surface is in the way in at
    least 80 % of the 26 directions. Skin next to such a space, with nothing dry behind it, counts. Which way the triangles face does
    not matter, because the raw meshes are not consistent in that. A cup with walls thinner than 3 cells is taken for a shell, unless
    its mesh is closed (then this is not called)."""
    rng = np.random.default_rng(0)
    cum = np.cumsum(area)
    i = np.searchsorted(cum, rng.random(points) * cum[-1]).clip(0, len(t) - 1)
    a, b = np.sqrt(rng.random((points, 1))), rng.random((points, 1))
    p = np.concatenate([(1 - a) * t[i, 0] + a * (1 - b) * t[i, 1] + a * b * t[i, 2], t.mean(1)])
    lo = p.min(0)
    cell = np.floor((p - lo) / max(float(np.ptp(p, axis=0).max()), 1e-12) * (n - 1e-3)).astype(np.int64) + 1
    wall = np.zeros((n + 2,) * 3, bool)
    wall[tuple(cell.T)] = True
    lab, _ = ndimage.label(~wall)                                           # through faces only, so a diagonal step is closed
    wet = lab == lab[0, 0, 0]
    dry = ~wall & ~wet
    seen = np.zeros(wall.shape, np.int8)
    for d in np.ndindex(3, 3, 3):
        d = np.array(d) - 1
        if d.any():
            seen += _blocked(wall, d)
    hidden = wet & (seen >= 21)                                             # 21 of 26 directions
    near = ndimage.generate_binary_structure(3, 3)
    skin = wall & ndimage.binary_dilation(hidden, near) & ~ndimage.binary_dilation(dry, near, iterations=2)
    return float(skin.sum() / max(wall.sum(), 1))


def _blocked(wall, d):
    """For every cell: is there a wall somewhere in direction d?"""
    ax = int(np.nonzero(d)[0][0])
    w = np.moveaxis(wall, ax, 0)
    side = np.delete(d, ax)
    out = np.zeros_like(w)
    order = range(len(w) - 2, -1, -1) if d[ax] > 0 else range(1, len(w))
    for k in order:
        ahead = w[k + d[ax]] | out[k + d[ax]]
        for x, s in enumerate(side):
            if s:
                ahead = np.roll(ahead, -s, x)
                ahead[(slice(None),) * x + (-1 if s > 0 else 0,)] = False
        out[k] = ahead
    return np.moveaxis(out, 0, ax)


def flat_back(t, cross, area, view):
    """0 = has a real back, 1 = a cut-out: the side away from the camera is one flat plane AND the model is thin. The side is told by
    its depth and not by which way its triangles face, because raw meshes mix that up."""
    facing = np.abs(cross @ view) / np.maximum(2 * area, 1e-20)
    d = t.mean(1) @ view
    order = np.argsort(d)
    c = np.cumsum(area[order]) / area.sum()
    lo, hi = d[order][np.searchsorted(c, [0.01, 0.99]).clip(0, len(d) - 1)]
    pts = t.reshape(-1, 3)
    side = pts - np.outer(pts @ view, view)
    width = max(float(np.linalg.norm(side.max(0) - side.min(0))), 1e-9)
    thin = np.clip(1 - (hi - lo) / (0.35 * width), 0, 1)
    away = (facing > 0.9) & (d < (lo + hi) / 2)
    if not away.any() or thin == 0:
        return 0.0
    bins = np.floor((d[away] - d.min()) / (0.02 * width)).astype(np.int64)
    share = np.bincount(bins, weights=area[away]).max() / max((area * facing).sum() / 2, 1e-20)      # half of all projected area = the silhouette
    return float(np.clip((share - 0.5) / 0.4, 0, 1) * thin)
