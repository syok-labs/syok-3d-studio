"""Test only: takes the place of the neural network in a ComfyUI on a CPU, so that everything around it really runs.
Never copied into the image (the licence guard refuses node packs it does not know)."""
import os
import sys

import numpy as np
import torch

TESTS = os.path.dirname(os.path.dirname(os.path.dirname(os.path.realpath(__file__))))
sys.path[:0] = [TESTS, os.path.dirname(TESTS)]


def _unit(v):
    v = np.asarray(v, float)
    return (v - (v.max(0) + v.min(0)) / 2) / np.ptp(v, axis=0).max() * 0.9


def _tries(seed):
    import shapes
    c = shapes.case("figures", seed, 3)
    return c, [(_unit(v), f) for v, f, _ in c["candidates"]]


class FakeTries:
    CATEGORY, FUNCTION, RETURN_TYPES = "test", "run", ("MESH", "LATENT", "STRING")

    @classmethod
    def INPUT_TYPES(cls):
        return {"required": {"seed": ("INT", {"default": 1, "max": 2 ** 31})}}

    def run(self, seed):
        import json
        from comfy_extras.nodes_mesh_postprocess import pack_variable_mesh_batch
        _, cands = _tries(seed)
        mesh = pack_variable_mesh_batch([torch.tensor(v, dtype=torch.float32) for v, _ in cands], [torch.tensor(f).int() for _, f in cands])
        counts = [5, 9, 7]                              # try j's points all carry the number j, so a mix-up shows
        coords = torch.cat([torch.tensor([[j, j, i, j] for i in range(n)]) for j, n in enumerate(counts)]).int()
        samples = torch.stack([torch.full((32, 9, 1), float(j)) for j in range(3)])
        lat = {"samples": samples, "coords": coords, "coord_counts": torch.tensor(counts), "coord_resolution": 32, "type": "trellis2", "model_frame": "z_up"}
        return mesh, lat, json.dumps({"kept": [0, 2, 3], "voxels": [900, 0, 800, 700]})


class FakeShape:
    CATEGORY, FUNCTION, RETURN_TYPES = "test", "run", ("MESH", "VOXEL")

    @classmethod
    def INPUT_TYPES(cls):
        return {"required": {"latent": ("LATENT",), "seed": ("INT", {"default": 1, "max": 2 ** 31})}}

    def run(self, latent, seed):
        from comfy_api.latest import Types
        from syok3d import raster
        j = int(latent["samples"][0, 0, 0, 0])
        assert latent["coords"].shape[0] == [5, 9, 7][j] and int(latent["coord_counts"][0]) == [5, 9, 7][j], "wrong try loaded"
        assert (latent["coords"][:, 1] == j).all() and (latent["coords"][:, 0] == 0).all() and latent["coord_resolution"] == 32
        v, f = _tries(seed)[1][j]
        v, f, res = torch.tensor(v, dtype=torch.float32), torch.tensor(f).long(), 256
        p, _ = raster.sample_surface(v, f, 600000)
        c = torch.unique(((p + 0.5) * res).long().clamp(0, res - 1), dim=0)
        rgb = torch.stack([c[:, 1] / res, torch.full((len(c),), 0.3), 1 - c[:, 1] / res], 1)
        feats = torch.cat([rgb, torch.full((len(c), 1), 0.25), torch.full((len(c), 1), 0.6), torch.ones(len(c), 1)], 1)
        coords = torch.cat([torch.zeros(len(c), 1).long(), c], 1).int()
        return Types.MESH(vertices=v[None], faces=f[None].int()), Types.VOXEL(coords, feats, res)


NODE_CLASS_MAPPINGS = {"FakeTries": FakeTries, "FakeShape": FakeShape}
