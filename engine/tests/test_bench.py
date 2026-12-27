import sys
from pathlib import Path

import numpy as np
import shapes

sys.path.insert(0, str(Path(__file__).resolve().parents[1] / "bench"))
import bench  # noqa: E402
import make_set  # noqa: E402


def test_the_better_engine_wins_and_a_missing_file_counts_as_zero(tmp_path, monkeypatch):
    monkeypatch.setattr(sys, "argv", ["x", "--out", str(tmp_path), "--only", "2"])
    make_set.main()
    for e in ("good", "bad", "lazy"):
        (tmp_path / "engines" / e).mkdir(parents=True)
    for family, seed in make_set.SET[:2]:
        name, (parts, r) = f"{family}-{seed}", shapes.make(family, seed)
        for e, kind in (("good", "good"), ("bad", "stretched")):
            v, f, _ = shapes.candidate(kind, parts, np.random.default_rng(1), family)
            (tmp_path / "engines" / e / f"{name}.glb").write_bytes(make_set.truth_glb(v * 7 + 3, f))      # size and place must not matter
    (tmp_path / "engines" / "lazy" / f"{name}.glb").write_bytes(b"glTF broken")
    out = bench.run(tmp_path)
    assert bench.table(out) == ["good", "bad", "lazy"]
    g, b, z = (out["engines"][e][name] for e in ("good", "bad", "lazy"))
    assert g["shape"] > .9 > b["shape"] + .1 and g["outline"] > b["outline"]
    assert z["score"] == 0 and "error" in z and all("error" in r for r in out["engines"]["lazy"].values())


def test_interval():
    d, lo, hi = bench.interval([.5, .6, .7, .8], [.4, .5, .6, .7])
    assert abs(d - .1) < 1e-9 and lo > 0 and abs(hi - .1) < 1e-9
    assert bench.interval([.1, .9], [.9, .1])[1] < 0
