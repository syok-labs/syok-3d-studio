"""Every model file the engine may load: where it comes from (a pinned revision), its exact size and sha256, its licence.

Sizes and sha256 are what Hugging Face lists for these revisions (read 27 and 28 Dec 2026). `fetch` refuses a file that differs."""
import hashlib
import json
import re
from pathlib import Path

TURBO = "8e7a565b9d7f931e77b329bf21daf916c1763485"
COMFY_T2 = "430a9d09b2416687018c8fe8edced2ad4858a439"
COMFY_P3 = "18e1dedea2294d98e81a74897e6e760fb268ac07"
COMFY_BR = "884af709e9b795d89dafbf97f29c8d6a2386f5c6"
COMFY_QE = "f68ace85e60b4a02a323e394253731947657b7d2"
COMFY_Q3 = "6676014092425d9eb192d4f2974b5f04d5d6ca02"
COMFY_QI = "1f12b17be14c89b026c51a91d67c32f84bb047bc"
ANGLES = "e3066224ab74263f4a5b6179cd1a3b0a15577e44"
LIGHTNING = "107d238d68b8387e32843d0b4a2e24ceb0d3ad86"


def _m(folder, repo, rev, path, size, sha, licence, sets):
    return {"folder": folder, "file": path.rsplit("/", 1)[-1], "repo_id": repo, "revision": rev, "path": path, "size": size,
            "sha256": sha, "licence": licence, "sets": sets}


FILES = [
    _m("diffusion_models", "voyager-so/TRELLIS.2-Turbo", TURBO, "comfyui/trellis_2_turbo_bf16.safetensors", 10338297744,
       "99b455c4ce8a82e618db51b08a2d6d93a71888fe1fc4567b1925bc523a147a4a", "MIT", ("photo",)),
    _m("vae", "Comfy-Org/TRELLIS.2", COMFY_T2, "vae/trellis_2_shape_vae_bf16.safetensors", 1095844024,
       "de0cb4949a76c59ee5c091a995a69bcc8c51d5aeda939f0c641a50d2a72341f4", "MIT", ("photo", "sheet")),
    _m("vae", "Comfy-Org/TRELLIS.2", COMFY_T2, "vae/trellis_2_texture_vae_bf16.safetensors", 948461364,
       "714e5ebf094a610e12a8e3b5175c18a62f37f6ea4218acb6073644456b73ab0e", "MIT", ("photo", "sheet")),
    _m("clip_vision", "Comfy-Org/TRELLIS.2", COMFY_T2, "clip_vision/dino_v3_vit_l.safetensors", 1212559776,
       "5cb785e458de7c460579082418af81f5c62380c181599344bdc60898c63468ee", "DINOv3 License", ("photo",)),
    _m("background_removal", "Comfy-Org/BiRefNet", COMFY_BR, "background_removal/birefnet.safetensors", 444473596,
       "9ab37426bf4de0567af6b5d21b16151357149139362e6e8992021b8ce356a154", "MIT", ("photo", "sheet")),
    _m("diffusion_models", "Comfy-Org/Pixal3D", COMFY_P3, "diffusion_models/pixal3d_multiview_bf16.safetensors", 10999317704,
       "302d00adb453f089c87ea083ebde2c9087bc259170d17910136ad1d8231f49a3", "MIT", ("sheet",)),
    _m("clip_vision", "Comfy-Org/Pixal3D", COMFY_P3, "clip_vision/dino_v3_L_naf_fp32.safetensors", 1215214176,
       "4ad2ec4e0879a5b5b04cd97325cc37da954a7b6edca5170b86510f17f2b2290f", "DINOv3 License + Apache-2.0", ("sheet",)),
    # The set "understand" (check=full), all Apache-2.0. int8_convrot and not fp8mixed: the same size (20.50 against 20.53 GB), but the
    # fp8 file asks for its layers to be unpacked and multiplied in full precision, while ComfyUI v0.45.5 multiplies int8 as it is
    # (comfy-kitchen, pinned in requirements-gpu.txt). Its weights are rotated before rounding, which keeps the rounding error small.
    _m("diffusion_models", "Comfy-Org/Qwen-Image-Edit", COMFY_QE, "split_files/diffusion_models/qwen_image_edit_2511_int8_convrot.safetensors",
       20499083824, "11b5af5ac601821d73930c84846c9a158e67177356daf927ce1c8d10f3963829", "Apache-2.0", ("understand",)),
    # The same bytes also sit in a HunyuanVideo repository under Tencent's licence (ComfyUI's blueprint links there): take them from here.
    _m("text_encoders", "Comfy-Org/Qwen-Image", COMFY_QI, "split_files/text_encoders/qwen_2.5_vl_7b_fp8_scaled.safetensors",
       9384670680, "cb5636d852a0ea6a9075ab1bef496c0db7aef13c02350571e388aea959c5c0b4", "Apache-2.0", ("understand",)),
    _m("vae", "Comfy-Org/Qwen-Image", COMFY_QI, "split_files/vae/qwen_image_vae.safetensors",
       253806246, "a70580f0213e67967ee9c95f05bb400e8fb08307e017a924bf3441223e023d1f", "Apache-2.0", ("understand",)),
    _m("loras", "fal/Qwen-Image-Edit-2511-Multiple-Angles-LoRA", ANGLES, "qwen-image-edit-2511-multiple-angles-lora.safetensors",
       295140688, "42426ded4e25fd22879d9e198b857556445ef4ca56e8da3246d0345155bb6765", "Apache-2.0", ("understand",)),
    _m("loras", "lightx2v/Qwen-Image-Edit-2511-Lightning", LIGHTNING, "Qwen-Image-Edit-2511-Lightning-4steps-V1.0-bf16.safetensors",
       849608296, "22226e8d05d354bb356627d428809f5afd7819399b077238a2b70a82883a904f", "Apache-2.0", ("understand",)),
    # Names and counts the parts (understand.py), measured against other small models (branch vision-ai-comparison, engine/bench/vision).
    _m("text_encoders", "Comfy-Org/Qwen3-VL", COMFY_Q3, "text_encoders/qwen3vl_8b_int8_convrot.safetensors",
       9350798360, "8bfd0f6e12abf2d2d697ecc888e5e90b0d6741d6708f05799f53afa560452e8f", "Apache-2.0", ("understand",)),
]
# photo = one picture; sheet = front/left/back/right pictures of a character; understand = extra files for check=full (with photo)
SETS = ("photo", "sheet", "understand")
LICENCES = {"MIT", "Apache-2.0", "DINOv3 License", "DINOv3 License + Apache-2.0"}
ADAPTER_NAME = re.compile(r"^[a-z0-9][a-z0-9_-]{0,63}$")
ADAPTER_LICENCES = {"MIT", "Apache-2.0", "CC0-1.0", "own"}


def wanted(sets):
    bad = [s for s in sets if s not in SETS]
    if bad:
        raise ValueError(f"Unknown model set: {bad[0]}. Choose from {', '.join(SETS)}.")
    return [m for m in FILES if set(m["sets"]) & set(sets)]


def missing(root, which):
    """Files of one set that are not on the volume with their exact size (free and quick; the sha256 is checked by fetch)."""
    return [m["file"] for m in wanted([which]) if not _there(Path(root) / m["folder"] / m["file"], m["size"])]


def _there(p, size):
    return p.is_file() and p.stat().st_size == size


def sha256_of(path):
    h = hashlib.sha256()
    with open(path, "rb") as fh:
        for block in iter(lambda: fh.read(1 << 22), b""):
            h.update(block)
    return h.hexdigest()


def verify(path, m):
    """Size first (instant), then sha256. A wrong file is deleted so that it can never be loaded."""
    path = Path(path)
    size = path.stat().st_size
    if size != m["size"]:
        path.unlink()
        raise ValueError(f"{m['file']}: {size} bytes, expected {m['size']}. The file was deleted.")
    got = sha256_of(path)
    if got != m["sha256"]:
        path.unlink()
        raise ValueError(f"{m['file']}: the sha256 does not match the pinned one. The file was deleted.")


def adapter(root, name):
    """A LoRA adapter of our own on the models volume: loras/<name>.safetensors plus loras/<name>.json, which must say what it
    was trained from. {"licence": "own", "data": "...", "sha256": "..."} -> the file name for ComfyUI."""
    if not isinstance(name, str) or not ADAPTER_NAME.match(name):
        raise ValueError("Adapter names use small letters, digits, - and _ only.")
    d = Path(root) / "loras"
    f, card = d / f"{name}.safetensors", d / f"{name}.json"
    if not f.is_file() or not card.is_file():
        raise ValueError(f"There is no adapter called {name} on the models volume (it needs {name}.safetensors and {name}.json).")
    info = json.loads(card.read_text())
    if info.get("licence") not in ADAPTER_LICENCES or not str(info.get("data", "")).strip():
        raise ValueError(f"{name}.json must name an allowed licence ({', '.join(sorted(ADAPTER_LICENCES))}) and the training data.")
    return f.name


def adapters(root):
    out = []
    for p in sorted((Path(root) / "loras").glob("*.safetensors")):
        try:
            adapter(root, p.stem)
            out.append(p.stem)
        except ValueError:
            pass
    return out
