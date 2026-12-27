"""Three small nodes for ComfyUI: keep the tries that have a structure, score them against the photo, load one again.

They run inside ComfyUI (a separate GPL-3.0 program, used unmodified) and hold no model code: the judging is syok3d.scoring."""
import json
import os
import sys

import torch
from safetensors.torch import load_file, save_file

_ENGINE = os.path.dirname(os.path.dirname(os.path.dirname(os.path.realpath(__file__))))
if _ENGINE not in sys.path:
    sys.path.insert(0, _ENGINE)

VIEWS = ("front", "left", "back", "right")
MAX_VOXELS = 16000            # of 32 x 32 x 32. A nearly full block is a failed structure and would fill the GPU's memory.


def _inside(root, name):
    """A path below `root`, or an error: file names come from the workflow."""
    root = os.path.realpath(root)
    p = os.path.realpath(os.path.join(root, name))
    if os.path.commonpath([root, p]) != root or p == root:
        raise ValueError("Bad file name.")
    return p


class KeepTries:
    """Drops empty and nearly full structures (one empty try makes ComfyUI refuse the whole batch)."""
    CATEGORY, FUNCTION = "Syok 3D engine", "run"
    RETURN_TYPES, RETURN_NAMES = ("VOXEL", "STRING"), ("voxel", "kept")

    @classmethod
    def INPUT_TYPES(cls):
        return {"required": {"voxel": ("VOXEL",)}}

    def run(self, voxel):
        from comfy_api.latest import Types
        n = voxel.data.flatten(1).sum(1).long().tolist()
        keep = [i for i, c in enumerate(n) if 0 < c <= MAX_VOXELS]
        if not keep:
            raise RuntimeError("SYOK_NO_SHAPE: none of the tries found a shape in this picture.")
        return Types.VOXEL(voxel.data[keep]), json.dumps({"kept": keep, "voxels": n})


class ScoreTries:
    """Scores every try, saves its preview (try_<n>.png), its state (try_<n>.safetensors), its rough mesh for the inspector
    (mesh_<n>.npz) and scores.json in output/<folder>."""
    CATEGORY, FUNCTION, OUTPUT_NODE = "Syok 3D engine", "run", True
    RETURN_TYPES, RETURN_NAMES = ("STRING",), ("scores",)

    @classmethod
    def INPUT_TYPES(cls):
        views = {v: ("IMAGE",) for v in VIEWS[1:]}
        views.update({f"{v}_mask": ("MASK",) for v in VIEWS[1:]})
        return {"required": {"mesh": ("MESH",), "shape_latent": ("LATENT",), "kept": ("STRING", {"forceInput": True}),
                             "clip_vision": ("CLIP_VISION",), "front": ("IMAGE",), "front_mask": ("MASK",),
                             "folder": ("STRING", {"default": "job"})},
                "optional": views}

    def run(self, mesh, shape_latent, kept, clip_vision, folder, **views):
        import comfy.model_management as mm
        import folder_paths
        import numpy as np
        from comfy_extras.nodes_save_3d import get_mesh_batch_item
        from PIL import Image
        from syok3d import raster, scoring
        out = _inside(folder_paths.get_output_directory(), folder)
        os.makedirs(out, exist_ok=True)
        dev = mm.get_torch_device()
        info = json.loads(kept)
        # ComfyUI's mask is 1 where the picture is see-through
        photos = {v: scoring.Photo(views[v][0, ..., :3].float().to(dev), 1 - views[f"{v}_mask"][0].float().to(dev))
                  for v in VIEWS if views.get(v) is not None}
        encoder = dino(clip_vision)
        rows = []
        for j, n in enumerate(info["kept"]):
            v, f, *_ = get_mesh_batch_item(mesh, j)
            v, f = v.to(dev).float(), f.to(dev).long()
            r = scoring.judge(v, f, photos, encoder)
            r["try"] = n
            rows.append(r)
            shot, m = raster.render(v, f, *(r["camera"] or (30, 15, 35)), size=512)
            rgba = torch.cat([shot, m[..., None].float()], -1)
            Image.fromarray((rgba.cpu().numpy() * 255 + 0.5).astype(np.uint8), "RGBA").save(os.path.join(out, f"try_{n}.png"))
            np.savez(os.path.join(out, f"mesh_{n}.npz"), v=v.cpu().numpy(), f=f.cpu().numpy().astype(np.int32))
            save_state(one_latent(shape_latent, j), os.path.join(out, f"try_{n}.safetensors"))
        order = scoring.rank(rows)
        info["tries"] = [rows[i] for i in order]
        info["best"] = rows[order[0]]["try"]
        text = json.dumps(info)
        with open(os.path.join(out, "scores.json"), "w") as fh:
            fh.write(text)
        return {"ui": {"text": [text]}, "result": (text,)}


class LoadTry:
    """One saved try -> the shape latent that ComfyUI's upsample node continues from."""
    CATEGORY, FUNCTION = "Syok 3D engine", "run"
    RETURN_TYPES, RETURN_NAMES = ("LATENT",), ("shape_latent",)

    @classmethod
    def INPUT_TYPES(cls):
        return {"required": {"file": ("STRING", {"default": "job/try_0.safetensors"})}}

    @classmethod
    def IS_CHANGED(cls, file):
        import folder_paths
        return os.path.getmtime(_inside(folder_paths.get_output_directory(), file))

    def run(self, file):
        import folder_paths
        return (load_state(_inside(folder_paths.get_output_directory(), file)),)


def dino(clip_vision):
    """The engine's DINOv3 as an encoder for scoring: pictures (B, 512, 512, 3) in 0..1 -> tokens (B, T, C)."""
    import comfy.model_management as mm

    def encode(pictures):
        mm.load_model_gpu(clip_vision.patcher)
        dev = clip_vision.load_device
        x = pictures.to(dev).permute(0, 3, 1, 2).float()
        mean = torch.tensor(clip_vision.image_mean, device=dev).view(1, 3, 1, 1)
        std = torch.tensor(clip_vision.image_std, device=dev).view(1, 3, 1, 1)
        with torch.no_grad():
            return torch.cat([clip_vision.model((p[None] - mean) / std, skip_norm_elementwise=True)[0].float() for p in x]).to(pictures.device)
    return encode


def one_latent(lat, j):
    """Try j of a batched sparse latent: samples [B, C, T, 1], coords [N, 4] (first column = try), coord_counts [B]."""
    mine = lat["coords"][:, 0].long() == j
    coords = lat["coords"][mine].clone()
    coords[:, 0] = 0
    count = int(lat["coord_counts"][j])
    if count != coords.shape[0]:
        raise ValueError("The try's points do not match its count.")
    return {**lat, "samples": lat["samples"][j:j + 1, :, :count].clone(), "coords": coords, "coord_counts": torch.tensor([count])}


def save_state(lat, path):
    keep = {k: lat[k].detach().cpu().contiguous() for k in ("samples", "coords", "coord_counts")}
    save_file(keep, path, {"coord_resolution": str(int(lat["coord_resolution"])), "model_frame": str(lat.get("model_frame", "z_up"))})


def load_state(path):
    from safetensors import safe_open
    with safe_open(path, "pt") as fh:
        meta = fh.metadata()
    return {**load_file(path), "coord_resolution": int(meta["coord_resolution"]), "model_frame": meta["model_frame"], "type": "trellis2"}


NODE_CLASS_MAPPINGS = {"SyokKeepTries": KeepTries, "SyokScoreTries": ScoreTries, "SyokLoadTry": LoadTry}
NODE_DISPLAY_NAME_MAPPINGS = {"SyokKeepTries": "Syok: keep good tries", "SyokScoreTries": "Syok: score tries",
                              "SyokLoadTry": "Syok: load one try"}
