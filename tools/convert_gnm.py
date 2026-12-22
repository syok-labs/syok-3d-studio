#!/usr/bin/env python3
"""Convert Google's GNM Head weights (gnm_head.npz, v4.0) into browser files.

One-off tool. It is NOT run in the browser or on a server. Usage:

    python3 convert_gnm.py gnm_head.npz <semantic_sampler_dir> <out_dir>

Inputs
  gnm_head.npz          https://huggingface.co/google/gnm-v4  (v4_0/gnm_head.npz,
                        sha256 89bfb586614cf9baf7afbbe552877d6e96ea9d1877117fb8d01ebca0b0a2fc44)
  semantic_sampler_dir  gnm/shape/data/semantic_sampler of https://github.com/google/GNM
                        (identity_decoder_model.npz, expression_decoder_model.npz)

Outputs (all little-endian)
  gnm-head.json            manifest: sizes, names, byte offsets, quantisation scales
  gnm-head-core.bin        template, joints, skinning weights, triangles, part ids
  gnm-head-identity.bin    identity basis, int8, one scale per component (in manifest)
  gnm-head-expression.bin  expression basis, SPARSE: uint16 vertex ids, then float16 xyz
  gnm-head-pose.bin        pose-corrective regressor, float16
  gnm-head-sampler.bin     the two decoder networks (float32)

Accuracy choices (measured against the original float32 weights, see test/):
  identity   int8 per component      sampled identities: RMS 0.025 mm, max 0.20 mm
  expression float16, zeros dropped  sampled expressions: RMS 0.0004 mm, max 0.013 mm
  pose       float16
Units are metres. Rotation frame is world-aligned, as in Google's default loader.
"""
import hashlib
import json
import os
import sys

import numpy as np

PARTS = ["skin", "left_eye", "right_eye", "upper_teeth_and_gums", "lower_teeth_and_gums", "tongue"]
EXPECTED_SHA256 = "89bfb586614cf9baf7afbbe552877d6e96ea9d1877117fb8d01ebca0b0a2fc44"


def sha256(path):
    h = hashlib.sha256()
    with open(path, "rb") as f:
        for chunk in iter(lambda: f.read(1 << 20), b""):
            h.update(chunk)
    return h.hexdigest()


class Blob:
    """Append-only byte buffer that records (offset, length) per named section."""

    def __init__(self):
        self.parts, self.size, self.sections = [], 0, {}

    def add(self, name, arr, dtype):
        a = np.ascontiguousarray(arr, dtype=np.dtype(dtype).newbyteorder("<"))
        pad = (-self.size) % 4
        if pad:
            self.parts.append(b"\0" * pad)
            self.size += pad
        raw = a.tobytes()
        self.sections[name] = {"offset": self.size, "bytes": len(raw), "dtype": np.dtype(dtype).name, "shape": list(a.shape)}
        self.parts.append(raw)
        self.size += len(raw)

    def write(self, path):
        with open(path, "wb") as f:
            for p in self.parts:
                f.write(p)


def main(npz_path, sampler_dir, out_dir):
    digest = sha256(npz_path)
    if digest != EXPECTED_SHA256:
        sys.exit(f"gnm_head.npz sha256 mismatch: {digest}")
    os.makedirs(out_dir, exist_ok=True)
    z = np.load(npz_path, allow_pickle=False)
    V = z["template_vertex_positions"].shape[0]
    J = z["template_joint_positions"].shape[0]
    I = z["vertex_identity_basis"].shape[0]
    E = z["expression_basis"].shape[0]
    assert (V, J, I, E) == (17821, 4, 253, 383), (V, J, I, E)
    assert V < 65536
    assert str(z["version"]) == "4.0" and str(z["variant"]) == "head"

    # part id per vertex (skin, eyes, teeth, tongue)
    gnames = [str(n) for n in z["vertex_group_names"]]
    groups = np.stack([z["vertex_groups"][gnames.index(p)] for p in PARTS])  # (6, V)
    part = groups.argmax(0).astype(np.uint8)
    assert (groups.max(0) > 0.5).all(), "some vertex belongs to no part"
    assert (groups.sum(0) < 1.0 + 1e-4).all()

    core = Blob()
    core.add("template", z["template_vertex_positions"], "float32")
    core.add("jointTemplate", z["template_joint_positions"], "float32")
    core.add("jointIdentity", z["joint_identity_basis"], "float32")  # (I, J, 3)
    core.add("skinning", z["skinning_weights"], "float32")  # (J, V)
    core.add("parents", z["joint_parent_indices"], "int32")
    core.add("triangles", z["triangles"], "uint16")
    core.add("part", part, "uint8")
    core.write(os.path.join(out_dir, "gnm-head-core.bin"))

    # identity: int8 per component with its own scale
    ib = z["vertex_identity_basis"].reshape(I, V * 3)
    scale = np.abs(ib).max(1) / 127.0
    scale[scale == 0] = 1.0
    scale = scale.astype(np.float32)
    q = np.clip(np.round(ib / scale[:, None]), -127, 127).astype(np.int8)
    ident = Blob()
    ident.add("identity", q, "int8")
    ident.write(os.path.join(out_dir, "gnm-head-identity.bin"))

    # expression: sparse per component
    eb = z["expression_basis"].reshape(E, V, 3)
    nnz, idx_all, val_all = [], [], []
    for c in range(E):
        nz = np.nonzero(np.abs(eb[c]).sum(1) > 0)[0]
        nnz.append(int(len(nz)))
        idx_all.append(nz.astype(np.uint16))
        val_all.append(eb[c][nz].astype(np.float16))
    expr = Blob()
    expr.add("indices", np.concatenate(idx_all), "uint16")
    expr.add("values", np.concatenate(val_all).reshape(-1), "float16")
    expr.write(os.path.join(out_dir, "gnm-head-expression.bin"))

    pose = Blob()
    pose.add("regressor", z["pose_correctives_regressor"], "float16")  # (36, V*3)
    pose.write(os.path.join(out_dir, "gnm-head-pose.bin"))

    # sampler decoders (float32, exact)
    samp = Blob()
    sampler_manifest = {}
    for kind in ("identity", "expression"):
        d = np.load(os.path.join(sampler_dir, f"{kind}_decoder_model.npz"), allow_pickle=False)
        acts = [str(a) for a in d["activations"]]
        layers = []
        for i, act in enumerate(acts):
            samp.add(f"{kind}.kernel{i}", d[f"kernel_{i}"].astype(np.float32), "float32")
            samp.add(f"{kind}.bias{i}", d[f"bias_{i}"].astype(np.float32), "float32")
            layers.append({"kernel": f"{kind}.kernel{i}", "bias": f"{kind}.bias{i}", "activation": act})
        sampler_manifest[kind] = {"latentDim": int(d["latent_dim"]), "conditionDim": int(d["condition_dim"]), "layers": layers}
    samp.write(os.path.join(out_dir, "gnm-head-sampler.bin"))

    manifest = {
        "format": "syok-gnm-head/1",
        "model": "GNM Head",
        "version": "4.0",
        "units": "metres",
        "rotationFrame": "world_aligned",
        "sourceSha256": digest,
        "numVertices": V,
        "numJoints": J,
        "identityDim": I,
        "expressionDim": E,
        "numTriangles": int(z["triangles"].shape[0]),
        "parts": PARTS,
        "jointNames": [str(n) for n in z["joint_names"]],
        "identityNames": [str(n) for n in z["identity_names"]],
        "expressionNames": [str(n) for n in z["expression_names"]],
        "identityScale": [float(s) for s in scale],
        "expressionNnz": nnz,
        "files": {
            "core": {"name": "gnm-head-core.bin", "sections": core.sections},
            "identity": {"name": "gnm-head-identity.bin", "sections": ident.sections},
            "expression": {"name": "gnm-head-expression.bin", "sections": expr.sections},
            "pose": {"name": "gnm-head-pose.bin", "sections": pose.sections},
            "sampler": {"name": "gnm-head-sampler.bin", "sections": samp.sections},
        },
        "sampler": sampler_manifest,
        "samplerLabels": {
            "gender": ["female", "male"],
            "ethnicity": ["middle_eastern", "asian", "white", "black"],
            "expression": [
                "surprise", "disgust", "suck", "compress_face", "stretch_face", "happy", "squint",
                "platysma", "blow", "funneler", "smile_wide", "corners_down", "pucker", "wink_left",
                "wink_right", "mouth_left", "mouth_right", "lips_roll_in", "snarl", "tongue_center",
            ],
        },
        "license": "Apache-2.0 (Google LLC). See LICENSE-GNM and NOTICE.md next to this folder.",
    }
    with open(os.path.join(out_dir, "gnm-head.json"), "w") as f:
        json.dump(manifest, f, separators=(",", ":"))
    for fn in sorted(os.listdir(out_dir)):
        print(f"{fn:28s} {os.path.getsize(os.path.join(out_dir, fn)):>12,d} bytes")


if __name__ == "__main__":
    if len(sys.argv) != 4:
        sys.exit(__doc__)
    main(*sys.argv[1:])
