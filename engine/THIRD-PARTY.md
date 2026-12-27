# Third-party parts of the Syok 3D engine

Name shown to people: **Syok 3D engine (based on Microsoft TRELLIS.2)**. Built with DINOv3. Not made or endorsed by Microsoft, Meta, Tencent, Voyager or Comfy Org.

Nothing below is stored in this repository. The person's own Modal account downloads each part from its publisher, at the fixed revision in `syok3d/models.py` and `app.py`. The licence texts were read at the source on 27 December 2026, those of the set `understand` on 28 December 2026 (as stated on each model page).

## Model files

| File | From | Licence | What it asks of you |
|---|---|---|---|
| `trellis_2_turbo_bf16` (10.3 GB) | voyager-so/TRELLIS.2-Turbo, made from microsoft/TRELLIS.2-4B; its 1024 stage includes zjwfufu/SMD-TRELLIS.2 | MIT (Voyager and Microsoft notices) | Keep both notices when you pass the file on. |
| `trellis_2_shape_vae_bf16`, `trellis_2_texture_vae_bf16` (2.0 GB) | Comfy-Org/TRELLIS.2, repackaged from Microsoft | MIT | Keep the notice. |
| `dino_v3_vit_l` (1.2 GB) | Comfy-Org/TRELLIS.2, repackaged from Meta's DINOv3 | **DINOv3 License** (not MIT) | See below. |
| `birefnet` (0.4 GB) | Comfy-Org/BiRefNet, from ZhengPeng7/BiRefNet | MIT | Keep the notice. |
| `pixal3d_multiview_bf16` (11.0 GB, character sheets only) | Comfy-Org/Pixal3D, from TencentARC/Pixal3D | MIT (its NOTICE lists TRELLIS.2, Direct3D-S2 and MoGe code as MIT, dinov2 as Apache-2.0) | Keep the notice. **Open question, see below.** |
| `dino_v3_L_naf_fp32` (1.2 GB, character sheets only) | Comfy-Org/Pixal3D: DINOv3 plus valeoai/NAF | DINOv3 License + Apache-2.0 | Both sets of terms. |
| `qwen_image_edit_2511_int8_convrot` (20.5 GB, set `understand`) | Comfy-Org/Qwen-Image-Edit, repackaged from Qwen/Qwen-Image-Edit-2511 | Apache-2.0 | Keep the licence and notices. |
| `qwen_2.5_vl_7b_fp8_scaled` (9.4 GB, set `understand`) | Comfy-Org/Qwen-Image, repackaged from Qwen/Qwen2.5-VL-7B-Instruct | Apache-2.0 | Same. The identical file also sits in a HunyuanVideo repository under Tencent's licence: we do not take it from there. |
| `qwen3vl_8b_int8_convrot` (9.4 GB, set `understand`) | Comfy-Org/Qwen3-VL, repackaged from Qwen/Qwen3-VL-8B-Instruct | Apache-2.0 | Same. |
| `qwen_image_vae` (0.25 GB, set `understand`) | Comfy-Org/Qwen-Image | Apache-2.0 | Same. |
| `qwen-image-edit-2511-multiple-angles-lora` (0.3 GB, set `understand`) | fal/Qwen-Image-Edit-2511-Multiple-Angles-LoRA | Apache-2.0 | Same. |
| `Qwen-Image-Edit-2511-Lightning-4steps-V1.0-bf16` (0.85 GB, set `understand`) | lightx2v/Qwen-Image-Edit-2511-Lightning | Apache-2.0 | Same. |

**DINOv3 License (Meta, 19 August 2025).** Commercial use is allowed. You must pass the licence on with the weights, follow trade-control laws, not reverse engineer the materials, and not use them for military or warfare purposes, nuclear applications, espionage, or guns and illegal weapons. By using the file you accept that agreement. Text: <https://github.com/facebookresearch/dinov3/blob/main/LICENSE.md>.

**Open question about Pixal3D and the EU.** The licence file is plain MIT with no territory limit. But the publisher's model page carries the setting `extra_gated_eu_disallowed: true`, which is Hugging Face's switch for keeping EU users out of a gated download. The page is not gated today and the Comfy-Org copy does not have the setting. The licence is what grants the rights, but get this cleared before offering character sheets to people in the EU. This is why those files are a separate, optional download. The single-photo engine does not use them.

## Programs

| Part | Version | Licence | How it is used |
|---|---|---|---|
| ComfyUI | v0.45.5 (`03d670b`) | GPL-3.0 | A separate, unmodified program on the person's own machine, spoken to over HTTP. Our three small nodes (`comfy_nodes/`) are loaded by it. If you ever hand out a ready-made image containing ComfyUI, the GPL's terms apply to that image. |
| comfyui-voyager-trellis | 0.1.0 (`777b5b0`) | MIT | The `fast` exporter. Its vendored part ports two routines from CuMesh (MIT, (c) 2025 Jianfeng Xiang). |
| warp-lang, opencv-python-headless | pinned | Apache-2.0 | Used by that exporter. |
| meshoptimizer, xatlas | pinned | MIT | Used by that exporter. |
| PyTorch, numpy, scipy, Pillow, safetensors, FastAPI, Modal client | pinned | BSD / Apache-2.0 / MIT-style | PyTorch's GPU wheels bring NVIDIA's CUDA libraries under NVIDIA's own terms. |
| trimesh | benchmark only | MIT | Reads other engines' GLB files. |

## Never allowed

The image build stops if one of these gets in (`syok3d/guard.py`, tested in `tests/test_guard.py`): nvdiffrast, nvdiffrec, cuBVH and CuMesh (which ships cuBVH), o-voxel, kaolin, insightface, MoGe weights (CC BY-NC-SA; ComfyUI's stock Pixal3D single-view template uses them), RMBG, rembg, Hunyuan3D weights, ultralytics (AGPL). Workflows, node packs and model files are checked against allow lists, so anything new is refused until its licence has been read.

The renderer, the scoring, the picture cleaning and the GLB finishing in `syok3d/` were written for this repository (MIT, see the repository's `LICENSE`).
