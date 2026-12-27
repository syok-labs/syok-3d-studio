"""Mesh health on raw network output: normal raw meshes score high, really broken ones low."""
import numpy as np
import pytest
import shapes
from syok3d import meshcheck

# The four tries of the first real run (a mechanical boar, 512 stage, 28 Dec 2026). All four were fine models; the old score gave each 0.35.
REAL = [{"triangles": 4267728, "pieces": 46, "holes": 0.04359774955811072, "open_edges": 277142, "bad_edges": 1165995},
        {"triangles": 5476766, "pieces": 15, "holes": 0.04365204718535699, "open_edges": 353621, "bad_edges": 1437687},
        {"triangles": 5676338, "pieces": 17, "holes": 0.03992166224331257, "open_edges": 337708, "bad_edges": 1470160},
        {"triangles": 5282132, "pieces": 38, "holes": 0.04904536403979802, "open_edges": 384801, "bad_edges": 1382673}]


def fine(seed):
    """A creature with small triangles, as one closed mesh per part."""
    v, f = shapes.join(shapes.make("figures", seed)[0])
    while len(f) < 100_000:
        v, f = split(v, f)
    return v, f


def split(v, f):
    """Every triangle into four (points on shared edges come twice; the check welds them)."""
    k, m = len(f), [(v[f[:, i]] + v[f[:, (i + 1) % 3]]) / 2 for i in range(3)]
    a, b, c = (len(v) + np.arange(k) + i * k for i in range(3))
    return np.concatenate([v, *m]), np.concatenate([np.c_[f[:, 0], a, c], np.c_[a, f[:, 1], b], np.c_[c, b, f[:, 2]], np.c_[a, b, c]])


def raw(v, f, seed=0):
    """Make a clean mesh as untidy as TRELLIS.2's raw ones: cells missing, flaps that double an edge, triangles facing either way, dust."""
    r = np.random.default_rng(seed)
    size = np.ptp(v, axis=0).max()
    f = f[r.random(len(f)) > .02]
    d = f[r.random(len(f)) < .22]
    v, f = np.concatenate([v, v[d].mean(1)]), np.concatenate([f, np.c_[d[:, 0], d[:, 1], len(v) + np.arange(len(d))]])
    turn = r.random(len(f)) < .3
    f[turn] = f[turn][:, ::-1]
    for _ in range(50):
        p = v[r.integers(len(v))] + r.normal(size=3) * size * .01 + r.normal(size=(4, 3)) * size * .003
        f = np.concatenate([f, np.array([[0, 1, 2], [0, 1, 3], [1, 2, 3]]) + len(v)])
        v = np.concatenate([v, p])
    return v, f


@pytest.mark.parametrize("seed", range(6))
def test_a_normal_raw_mesh_scores_high_and_a_broken_one_low(seed):
    v, f = fine(seed)
    a, b = raw(v, f)
    h = meshcheck.health(a, b)
    g, n, _ = meshcheck.weld(a, b)
    single, many, edges, turned = meshcheck.edge_counts(g, n)
    # the test mesh is at least as untidy as the worst real one
    assert single / edges > max(x["holes"] for x in REAL)
    assert (many + turned) / edges > max(x["bad_edges"] * x["holes"] / x["open_edges"] for x in REAL)
    assert h["pieces"] > max(x["pieces"] for x in REAL)
    assert h["score"] > .9 and h["loose"] < .1 and h["holes"] < .05

    size = np.ptp(v, axis=0).max()
    body = np.linalg.norm(v[f].mean(1) - (v.max(0) + v.min(0)) / 2, axis=1)
    big_hole = f[body > np.quantile(body, .15)]                                       # the 15 % of the surface nearest the middle is gone
    r = np.random.default_rng(seed)
    cubes = [(shapes.box(np.full(3, size * .06))[0] + v[r.integers(len(v))] + r.normal(size=3) * size * .3, shapes.box(np.ones(3))[1]) for _ in range(20)]
    for name, bad in (("a big hole", (v, big_hole)), ("20 loose chunks", shapes.join([(v, f), *cubes]))):
        s = meshcheck.health(*raw(*bad))
        assert s["score"] < .75 and s["score"] < h["score"] - .2, (name, s)


def test_a_raw_relief_with_a_flat_back_scores_low():
    v, f = shapes.box(np.array([1, 1, .06]))
    s = meshcheck.health(*raw(*split(*split(v, f))), np.array([0., 0, 1]))
    assert s["flat_back"] > .5 and s["score"] < .75


def test_an_open_shell_is_seen_whichever_way_its_triangles_face_and_a_thick_cup_is_not():
    v, f = shapes.lathe([(.5, 0), (.5, .33), (.5, .66), (.5, 1)], 48)
    shell = f[(f != len(v) - 1).all(1)]                                                # a tin without its lid
    v2, f2 = shapes.subdivide(v, shell, 2)
    turned = f2.copy()
    turned[::2] = turned[::2][:, ::-1]
    deep = shapes.subdivide(*shapes.lathe([(.18, 0), (.5, .5), (.5, .9), (.15, 1)], 48), 3)
    neck = deep[1][deep[0][deep[1]].mean(1)[:, 1] < .999]                              # a vase with a narrow mouth, one thin skin
    for x in (neck, neck[:, ::-1]):
        assert meshcheck.health(deep[0], x)["score"] < .5
    rings = [(.5, y) for y in np.linspace(0, 1, 13)] + [(.38, y) for y in np.linspace(1, .15, 11)]
    cv, cf = split(*split(*split(*shapes.lathe(rings, 48))))                          # walls of 12 % of the width, small triangles
    assert meshcheck.health(*raw(cv, cf))["holes"] < .1
    a, b = meshcheck.health(v2, turned)["holes"], meshcheck.health(v2, f2)["holes"]
    assert b > .9 and abs(a - b) < .01                                                 # the sample points differ a little


def test_blocked_looks_in_the_right_direction():
    w = np.zeros((6, 6, 6), bool)
    w[2, 3, 4] = True
    for d in ((1, 0, 0), (-1, 0, 0), (0, 1, 0), (0, 0, -1), (1, 1, 1), (1, -1, 0), (0, -1, 1)):
        out = meshcheck._blocked(w, np.array(d))
        want = np.zeros_like(w)
        for k in range(1, 6):
            p = np.array([2, 3, 4]) - k * np.array(d)
            if (p >= 0).all() and (p < 6).all():
                want[tuple(p)] = True
        assert (out == want).all(), d
