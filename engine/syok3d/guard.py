"""Licence guard: the build fails when something with a non-commercial or unwanted licence gets in.

    python -m syok3d.guard --comfy /opt/ComfyUI --site          # in the image build: installed packages + node packs
Three checks: installed packages and stray binaries, node packs, workflow graphs and model files. Graphs, node packs and
model files are checked against ALLOW lists (anything new is refused until somebody has read its licence)."""
import argparse
import importlib.metadata
import re
import sys
import sysconfig
from pathlib import Path

from . import models

# Never allowed, whatever pulls it in.  (name pattern -> why)
FORBIDDEN_PACKAGES = {
    r"nvdiffrast": "NVIDIA non-commercial licence", r"nvdiffrec.*": "NVIDIA non-commercial licence",
    r"cubvh": "NVIDIA non-commercial code", r"cumesh": "ships cuBVH (NVIDIA non-commercial)",
    r"o-voxel": "ships code built on nvdiffrast", r"insightface": "models for non-commercial research only",
    r"hy3dgen|hunyuan3d.*": "Tencent community licence", r"rembg": "downloads models with mixed licences",
    r"moge": "weights are CC BY-NC-SA", r"kaolin": "parts are non-commercial", r"ultralytics": "AGPL-3.0",
}
FORBIDDEN_BINARIES = re.compile(r"(cubvh|nvdiffrast)", re.I)
FORBIDDEN_WEIGHTS = re.compile(r"(moge|rmbg|hunyuan[-_]?3d|hy3d|insightface|buffalo_|antelope|inswapper|nvdiff)", re.I)
NODE_PACKS = {"syok_engine", "comfyui-voyager-trellis"}
NODES = {
    "LoadImage", "SaveImage", "MaskToImage", "CLIPVisionLoader", "UNETLoader", "VAELoader", "LoraLoaderModelOnly", "KSampler",
    "CFGOverride", "RescaleCFG", "ModelSamplingSD3", "LoadBackgroundRemovalModel", "RemoveBackground", "Trellis2Conditioning",
    "Pixal3DMultiViewConditioning", "EmptyTrellis2LatentStructure", "VaeDecodeStructureTrellis2", "Trellis2ShapeStage",
    "Trellis2UpsampleStage", "Trellis2TextureStage", "VaeDecodeShapeTrellis", "VaeDecodeTextureTrellis", "RemeshMesh",
    "DecimateMesh", "MeshSmoothNormals", "UnwrapMesh", "BakeTextureFromVoxel", "BakeNormalMapFromMesh", "BakeAmbientOcclusion",
    "ApplyTextureToMesh", "SaveGLB", "VoyagerFastExport", "SyokKeepTries", "SyokScoreTries", "SyokLoadTry",
    "ConditioningSetAreaStrength", "ConditioningCombine", "ModelSamplingAuraFlow", "CFGNorm", "CLIPLoader", "EmptySD3LatentImage",
    "TextEncodeQwenImageEditPlus", "VAEDecode", "TextGenerateV2", "PreviewAny",
}
MODEL_INPUTS = ("unet_name", "vae_name", "clip_name", "bg_removal_name")


def check_packages(names=None):
    names = [d.metadata["Name"] or "" for d in importlib.metadata.distributions()] if names is None else names
    bad = []
    for n in names:
        key = re.sub(r"[-_.]+", "-", n).lower()
        bad += [f"package {n}: {why}" for pat, why in FORBIDDEN_PACKAGES.items() if re.fullmatch(pat, key)]
    return bad


def check_binaries(site):
    return [f"file {p.name}: non-commercial code" for p in Path(site).rglob("*") if FORBIDDEN_BINARIES.search(p.name)]


def check_packs(comfy):
    d = Path(comfy) / "custom_nodes"
    return [f"node pack {p.name}: not on the allow list" for p in sorted(d.iterdir())
            if p.is_dir() and p.name != "__pycache__" and p.name not in NODE_PACKS]


def check_graph(graph):
    """A workflow may only use nodes on the allow list and model files from models.FILES (or a checked adapter)."""
    known = {m["file"] for m in models.FILES}
    bad = []
    for i, n in graph.items():
        if n["class_type"] not in NODES:
            bad.append(f"node {i}: {n['class_type']} is not on the allow list")
        for k in MODEL_INPUTS:
            if k in n["inputs"] and n["inputs"][k] not in known:
                bad.append(f"node {i}: model file {n['inputs'][k]} is not on the allow list")
        lora = n["inputs"].get("lora_name")
        if lora is not None and lora not in known and not models.ADAPTER_NAME.match(str(lora).removesuffix(".safetensors")):
            bad.append(f"node {i}: LoRA {lora} is neither on the allow list nor an adapter of our own")
        for v in n["inputs"].values():
            if isinstance(v, str) and FORBIDDEN_WEIGHTS.search(v):
                bad.append(f"node {i}: {v} is a forbidden model")
    return bad


def check_models_folder(root):
    known = {f"{m['folder']}/{m['file']}" for m in models.FILES}
    bad = []
    for p in Path(root).rglob("*"):
        if p.suffix.lower() not in (".safetensors", ".pt", ".pth", ".ckpt", ".bin", ".onnx", ".gguf"):
            continue
        rel = p.relative_to(root).as_posix()
        if rel.startswith(".partial-"):                    # left by a download that died; ComfyUI is never pointed there
            continue
        if rel in known:
            continue
        if rel.startswith("loras/"):
            try:
                models.adapter(root, p.stem)
                continue
            except ValueError as e:
                bad.append(str(e))
                continue
        bad.append(f"model file {rel}: not on the allow list")
    return bad


def main(argv=None):
    a = argparse.ArgumentParser()
    a.add_argument("--comfy")
    a.add_argument("--models")
    a.add_argument("--site", action="store_true", help="also search the installed packages' files")
    a = a.parse_args(argv)
    from . import graphs
    bad = check_packages()
    for name, g in graphs.examples().items():
        bad += [f"{name}: {b}" for b in check_graph(g)]
    if a.site:
        bad += check_binaries(sysconfig.get_paths()["purelib"])
    if a.comfy:
        bad += check_packs(a.comfy)
    if a.models:
        bad += check_models_folder(a.models)
    for b in bad:
        print("LICENCE GUARD:", b)
    print("licence guard:", "FAILED" if bad else "ok")
    return 1 if bad else 0


if __name__ == "__main__":
    sys.exit(main())
