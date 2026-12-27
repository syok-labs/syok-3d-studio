"""Mesh health: loose pieces, holes, flat (relief-like) backs, watertight or not. numpy + scipy only."""
import numpy as np
from scipy.sparse import coo_matrix
from scipy.sparse.csgraph import connected_components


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
    # Real objects may be built from a few separate big parts. Crumbs are what is wrong: many pieces under 1.5 % each.
    crumbs = by[by < 0.015 * total]
    loose = max(float(crumbs.sum() / total) / 0.06, len(crumbs) / 24) if len(by) else 1.0
    single, many, edges, turned = edge_counts(g, n)
    out = {"triangles": int(len(f)), "pieces": int((by > total * 1e-5).sum()), "loose": round(min(loose, 1.0), 4),
           "holes": single / max(edges, 1), "open_edges": single, "bad_edges": many + turned,
           "watertight": bool(len(g)) and single == 0 and many == 0 and turned == 0, "flat_back": 0.0}
    if view is not None:
        out["flat_back"] = flat_back(t, cross, area, np.asarray(view, np.float64))
    # Limits: 6 % of the surface in crumbs (or 24 crumbs), 3 % open edges or a full flat relief each cost their whole share.
    bad = 0.40 * min(loose, 1) + 0.25 * min(out["holes"] / 0.03, 1) + 0.35 * out["flat_back"]
    out["score"] = float(max(0.0, 1 - bad))
    return out


def flat_back(t, cross, area, view):
    """0 = has a real back, 1 = a cut-out: the side away from the camera is one flat plane AND the model is thin."""
    unit = cross / np.maximum(2 * area, 1e-20)[:, None]
    facing = unit @ view
    d = t.mean(1) @ view
    order = np.argsort(d)
    c = np.cumsum(area[order]) / area.sum()
    lo, hi = d[order][np.searchsorted(c, [0.01, 0.99]).clip(0, len(d) - 1)]
    pts = t.reshape(-1, 3)
    side = pts - np.outer(pts @ view, view)
    width = max(float(np.linalg.norm(side.max(0) - side.min(0))), 1e-9)
    thin = np.clip(1 - (hi - lo) / (0.35 * width), 0, 1)
    away = facing < -0.9
    if not away.any() or thin == 0:
        return 0.0
    bins = np.floor((d[away] - d.min()) / (0.02 * width)).astype(np.int64)
    share = np.bincount(bins, weights=area[away]).max() / max(area[facing < 0].sum(), 1e-20)
    return float(np.clip((share - 0.5) / 0.4, 0, 1) * thin)
