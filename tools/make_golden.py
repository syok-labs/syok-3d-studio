#!/usr/bin/env python3
"""Make test/golden.json: reference meshes from GOOGLE'S OWN Python code.

    python3 make_golden.py gnm_head.npz <semantic_sampler_dir> <out_golden.json>

Needs `pip install -e` of https://github.com/google/GNM (repo root) so that
`from gnm.shape import gnm_numpy` works.

For every case we run Google's GNM twice:
  ref_orig  - the original float32 weights                 (truth)
  ref_deq   - the same weights after the browser rounding  (what the JS file holds)
The JS test must match ref_deq very tightly (it checks the port) and must stay within a
stated distance of ref_orig (it checks the rounding). Vertices are sampled every STEP-th.
"""
import json
import sys

import numpy as np
from gnm.shape import gnm_numpy

STEP = 13


def dequantise(z):
    d = dict(z)
    I = z["vertex_identity_basis"].shape[0]
    V = z["template_vertex_positions"].shape[0]
    ib = z["vertex_identity_basis"].reshape(I, V * 3)
    scale = (np.abs(ib).max(1) / 127.0).astype(np.float32)
    scale[scale == 0] = 1.0
    q = np.clip(np.round(ib / scale[:, None]), -127, 127).astype(np.int8)
    d["vertex_identity_basis"] = (q.astype(np.float32) * scale[:, None]).reshape(I, V, 3)
    d["expression_basis"] = z["expression_basis"].astype(np.float16).astype(np.float32)
    d["pose_correctives_regressor"] = z["pose_correctives_regressor"].astype(np.float16).astype(np.float32)
    return d


def mlp(path):
    z = np.load(path, allow_pickle=False)
    layers = [(z[f"kernel_{i}"].astype(np.float32), z[f"bias_{i}"].astype(np.float32), str(a)) for i, a in enumerate(z["activations"])]

    def predict(x):
        x = np.asarray(x, np.float32)
        for k, b, a in layers:
            x = x @ k + b
            if a == "relu":
                x = np.maximum(x, 0)
        return x

    return predict, int(z["latent_dim"]), int(z["condition_dim"])


def main(npz, sampler_dir, out_path):
    z = dict(np.load(npz, allow_pickle=False))
    g0 = gnm_numpy.GNM._from_model_data(z)
    g1 = gnm_numpy.GNM._from_model_data(dequantise(z))
    dec_i, ld, cdi = mlp(f"{sampler_dir}/identity_decoder_model.npz")
    dec_e, _, cde = mlp(f"{sampler_dir}/expression_decoder_model.npz")
    rng = np.random.default_rng(20261222)
    I, E, J = 253, 383, 4

    # decoder cases (exact inputs stored)
    dec_cases = []
    for _ in range(3):
        zz = rng.normal(size=ld).astype(np.float32)
        cond = np.zeros(cdi, np.float32)
        w = rng.random(2); w /= w.sum(); cond[:2] = w
        w = rng.random(4); w /= w.sum(); cond[2:] = w
        dec_cases.append({"kind": "identity", "z": zz.tolist(), "cond": cond.tolist(), "out": dec_i(np.concatenate([zz, cond])).tolist()})
    for _ in range(3):
        zz = rng.normal(size=ld).astype(np.float32)
        cond = np.zeros(cde, np.float32)
        pick = rng.choice(cde, size=2, replace=False)
        cond[pick] = [0.6, 0.4]
        dec_cases.append({"kind": "expression", "z": zz.tolist(), "cond": cond.tolist(), "out": dec_e(np.concatenate([zz, cond])).tolist()})

    def mesh_case(name, identity, expression, rotations, translation):
        v0 = g0(identity, expression, rotations, translation)
        v1 = g1(identity, expression, rotations, translation)
        n1 = g1.compute_vertex_normals(v1)
        sel = np.arange(0, v1.shape[0], STEP)
        return {
            "name": name,
            "identity": np.asarray(identity, np.float32).tolist(),
            "expression": np.asarray(expression, np.float32).tolist(),
            "rotations": np.asarray(rotations, np.float32).tolist(),
            "translation": np.asarray(translation, np.float32).tolist(),
            "step": STEP,
            "ref_deq": v1[sel].round(7).tolist(),
            "ref_orig": v0[sel].round(7).tolist(),
            "normals_deq": n1[sel].round(6).tolist(),
            "full_bbox_deq": [v1.min(0).round(6).tolist(), v1.max(0).round(6).tolist()],
        }

    cases = []
    cases.append(mesh_case("neutral", np.zeros(I), np.zeros(E), np.zeros((J, 3)), np.zeros(3)))
    ex = np.zeros(E); ex[[5, 40, 120]] = [2.0, -1.5, 3.0]
    cases.append(mesh_case("mixed", rng.normal(size=I) * 0.7, ex, rng.uniform(-1, 1, (J, 3)) * 0.2, [0.01, -0.02, 0.03]))
    # sampled identity + sampled expression (what the app will mostly produce)
    zi = rng.normal(size=ld).astype(np.float32)
    ci = np.array([0, 1, 0, 1, 0, 0], np.float32)
    ide = dec_i(np.concatenate([zi, ci]))
    ze = rng.normal(size=ld).astype(np.float32)
    ce = np.zeros(cde, np.float32); ce[5] = 1
    exs = dec_e(np.concatenate([ze, ce]))
    cases.append(mesh_case("sampled", ide, exs, np.array([[0.3, 0.1, -0.05], [0.4, -0.3, 0.1], [0.2, 0.2, 0], [-0.1, 0.2, 0]]), [0, 0, 0]))
    ex2 = np.zeros(E); sel = rng.choice(E, 25, replace=False); ex2[sel] = rng.normal(size=25) * 2
    cases.append(mesh_case("extreme", rng.normal(size=I) * 2.0, ex2, rng.uniform(-1, 1, (J, 3)), [0.1, 0.05, -0.1]))

    out = {"description": "Reference output of google/GNM (Python) for the JS port; see tools/make_golden.py", "decoders": dec_cases, "cases": cases}
    with open(out_path, "w") as f:
        json.dump(out, f, separators=(",", ":"))
    print("wrote", out_path)


if __name__ == "__main__":
    if len(sys.argv) != 4:
        sys.exit(__doc__)
    main(*sys.argv[1:])
