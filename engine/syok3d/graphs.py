"""The ComfyUI workflows, built in code (API format, the body of POST /prompt).

Up to five graphs per job, all in one ComfyUI process so that the models are loaded once:
    mask_graph     background removal -> a black/white mask per picture
    views_graph    the sides the photo does not show, drawn by Qwen-Image-Edit-2511, and a mask of each (check=full only)
    change_graph   Remix: the picture changed as one sentence says, and its mask (only when a change was asked for)
    tries_graph    N structures and 512 previews in one batch -> scored, previews and one small state file per try
    refine_graph   one try's state file -> 1024 or 1536 shape -> texture -> GLB
Sampler settings: single photo = the model card of voyager-so/TRELLIS.2-Turbo (structure 12 steps CFG 7.5 with the guidance
chain, both shape stages 4 steps CFG 1, texture 12 steps CFG 1). Character sheet = ComfyUI's template for Pixal3D multi-view
(12 / 20 / 12 / 12 steps), whose shape stages are not distilled and so take longer."""

VIEWS = ("front", "left", "back", "right")
SHAPE_VAE, TEX_VAE = "trellis_2_shape_vae_bf16.safetensors", "trellis_2_texture_vae_bf16.safetensors"
KIND = {
    "photo": {"unet": "trellis_2_turbo_bf16.safetensors", "dino": "dino_v3_vit_l.safetensors",
              "shape": {"steps": 4, "cfg": 1.0, "chain": None}, "hr": {"steps": 4, "cfg": 1.0, "scheduler": "simple"}},
    "sheet": {"unet": "pixal3d_multiview_bf16.safetensors", "dino": "dino_v3_L_naf_fp32.safetensors",
              "shape": {"steps": 20, "cfg": 7.5, "chain": (0.769, 0.5)}, "hr": {"steps": 12, "cfg": 7.5, "scheduler": "simple"}},
}
# detail -> shape resolution, exporter. "fast" = the Voyager exporter (no normal or occlusion map); the others = ComfyUI's own chain.
DETAIL = {"fast": {"resolution": 1024, "export": "fast"}, "standard": {"resolution": 1024, "export": "full"},
          "high": {"resolution": 1536, "export": "full"}}
SEED_MAX = 2 ** 31 - 1

# The hidden sides. Prompt format of the angles LoRA's card: "<sks> [azimuth] [elevation] [distance]", nothing else.
DRAW = {"unet": "qwen_image_edit_2511_int8_convrot.safetensors", "text": "qwen_2.5_vl_7b_fp8_scaled.safetensors",
        "vae": "qwen_image_vae.safetensors", "angles": "qwen-image-edit-2511-multiple-angles-lora.safetensors",
        "fast": "Qwen-Image-Edit-2511-Lightning-4steps-V1.0-bf16.safetensors"}
DRAWN = {"back": "<sks> back view eye-level shot medium shot", "left": "<sks> left side view eye-level shot medium shot",
         "right": "<sks> right side view eye-level shot medium shot", "back_left": "<sks> back-left quarter view eye-level shot medium shot"}
# Said after the person's own sentence. Without the last one the edit model writes nonsense letters on signs and lids.
CHANGE = ("Keep everything else, the camera angle and the plain light grey background as they are. Show one whole object, nothing cut off. "
          "No writing, letters or logos.")
DRAWN_STRENGTH = 0.25                         # against 1.0 for the photo: four drawn views together weigh as much as it, never more


class Graph(dict):
    def add(self, key, kind, **inputs):
        self[key] = {"class_type": kind, "inputs": inputs, "_meta": {"title": key}}
        return [key, 0]


def mask_graph(files, prefix):
    """files: {view: file name in ComfyUI's input folder}. Saves <prefix>_<view>_00001_.png per picture."""
    g = Graph()
    g.add("bg", "LoadBackgroundRemovalModel", bg_removal_name="birefnet.safetensors")
    for v, name in files.items():
        g.add(f"in_{v}", "LoadImage", image=name)
        g.add(f"cut_{v}", "RemoveBackground", bg_removal_model=["bg", 0], image=[f"in_{v}", 0])
        g.add(f"pic_{v}", "MaskToImage", mask=[f"cut_{v}", 0])
        g.add(f"out_{v}", "SaveImage", images=[f"pic_{v}", 0], filename_prefix=f"{prefix}_{v}")
    return g


def views_graph(front_file, prompts, seed, prefix):
    """Draws the hidden sides of the object. front_file: the photo's cut-out on plain light grey (prep.on_grey), square; the edit
    model keeps that background, so the background removal cuts the new pictures cleanly too. prompts: {name: text}, see DRAWN.
    Saves <prefix>_<name>_00001_.png and its mask <prefix>_mask_<name>_00001_.png.

    Nodes and shift: ComfyUI's blueprint "Image Edit (Qwen 2511)". 4 steps at CFG 1: the Lightning LoRA. At CFG 1 ComfyUI does not
    compute the negative, so the positive stands in for it; the drawing starts from pure noise, so an empty latent does the job
    of the blueprint's encoded picture. The blueprint's "reference method" nodes are not needed: Comfy-Org's file carries the setting."""
    if not prompts:
        raise ValueError("No view to draw.")
    return _draw_graph(front_file, prompts, seed, prefix, DRAW["angles"])


def change_graph(front_file, words, seed, prefix):
    """Remix: the object changed as the person's sentence says, seen from the same place. Same model and picture as views_graph, but
    without the angles LoRA, which only knows its own few words. Saves <prefix>_changed_... and its mask."""
    return _draw_graph(front_file, {"changed": f"{words.strip().rstrip('.')}. {CHANGE}"}, seed, prefix, None)


def _draw_graph(front_file, prompts, seed, prefix, angles):
    g = Graph()
    model = g.add("draw_unet", "UNETLoader", unet_name=DRAW["unet"], weight_dtype="default")
    if angles:
        model = g.add("draw_angles", "LoraLoaderModelOnly", model=model, lora_name=angles, strength_model=0.9)
    model = g.add("draw_fast", "LoraLoaderModelOnly", model=model, lora_name=DRAW["fast"], strength_model=1.0)
    model = g.add("draw_shift", "ModelSamplingAuraFlow", model=model, shift=3.1)
    model = g.add("draw_norm", "CFGNorm", model=model, strength=1.0)
    g.add("draw_text", "CLIPLoader", clip_name=DRAW["text"], type="qwen_image", device="default")
    g.add("draw_vae", "VAELoader", vae_name=DRAW["vae"])
    g.add("bg", "LoadBackgroundRemovalModel", bg_removal_name="birefnet.safetensors")
    g.add("draw_from", "LoadImage", image=front_file)
    g.add("draw_empty", "EmptySD3LatentImage", width=1024, height=1024, batch_size=1)
    for v, text in prompts.items():
        g.add(f"say_{v}", "TextEncodeQwenImageEditPlus", clip=["draw_text", 0], prompt=text, vae=["draw_vae", 0], image1=["draw_from", 0])
        g.add(f"draw_{v}", "KSampler", model=model, seed=int(seed), steps=4, cfg=1.0, sampler_name="euler", scheduler="simple",
              positive=[f"say_{v}", 0], negative=[f"say_{v}", 0], latent_image=["draw_empty", 0], denoise=1.0)
        g.add(f"pic_{v}", "VAEDecode", samples=[f"draw_{v}", 0], vae=["draw_vae", 0])
        g.add(f"out_{v}", "SaveImage", images=[f"pic_{v}", 0], filename_prefix=f"{prefix}_{v}")
        g.add(f"cut_{v}", "RemoveBackground", bg_removal_model=["bg", 0], image=[f"pic_{v}", 0])
        g.add(f"mask_{v}", "MaskToImage", mask=[f"cut_{v}", 0])
        g.add(f"out_mask_{v}", "SaveImage", images=[f"mask_{v}", 0], filename_prefix=f"{prefix}_mask_{v}")
    return g


def _loaders(g, kind, files, adapter, strength, drawn=None):
    """Loaders and conditioning -> model, positive. Same node names and inputs in both graphs, so ComfyUI keeps the loaded models
    between them.

    drawn: {name: (file, strength)}, more pictures of the same object. Each becomes one more conditioning entry; ComfyUI's sampler
    then averages the network's answers for all entries at every step, weighted by strength (comfy/samplers.py, calc_cond_batch).
    Proven for all three stages in tests/comfy_check/averaging.py. The negative needs no copies: it is all zeros."""
    k = KIND[kind]
    g.add("dino", "CLIPVisionLoader", clip_name=k["dino"])
    model = g.add("unet", "UNETLoader", unet_name=k["unet"], weight_dtype="default")
    if adapter:
        model = g.add("adapter", "LoraLoaderModelOnly", model=model, lora_name=adapter, strength_model=float(strength))
    g.add("shape_vae", "VAELoader", vae_name=SHAPE_VAE)
    for v, name in files.items():
        g.add(f"view_{v}", "LoadImage", image=name)
    if kind == "photo":
        g.add("cond", "Trellis2Conditioning", clip_vision_model=["dino", 0], image=["view_front", 0])
    else:
        g.add("cond", "Pixal3DMultiViewConditioning", clip_vision_model=["dino", 0], fov=20.0,
              **{v: [f"view_{v}", 0] for v in files})
    positive = ["cond", 0]
    for v, (name, weight) in (drawn or {}).items():
        g.add(f"drawn_{v}", "LoadImage", image=name)
        g.add(f"cond_{v}", "Trellis2Conditioning", clip_vision_model=["dino", 0], image=[f"drawn_{v}", 0])
        g.add(f"weigh_{v}", "ConditioningSetAreaStrength", conditioning=[f"cond_{v}", 0], strength=float(weight))
        positive = g.add(f"with_{v}", "ConditioningCombine", conditioning_1=positive, conditioning_2=[f"weigh_{v}", 0])
    return model, positive


def _chain(g, name, model, start, rescale):
    """No guidance over the last part of the sampling + CFG rescale: how the original pipelines run these stages."""
    g.add(f"{name}_off", "CFGOverride", model=model, cfg=1.0, start_percent=start, end_percent=1.0)
    return g.add(f"{name}_rescale", "RescaleCFG", model=[f"{name}_off", 0], multiplier=rescale)


def _sample(g, name, model, seed, steps, cfg, scheduler, cond, latent, positive=None):
    return g.add(name, "KSampler", model=model, seed=int(seed), steps=steps, cfg=cfg, sampler_name="euler", scheduler=scheduler,
                 positive=positive or [cond, 0], negative=[cond, 1], latent_image=latent, denoise=1.0)


def _shape_model(g, kind, model):
    chain = KIND[kind]["shape"]["chain"]
    return _chain(g, "guide_shape", model, *chain) if chain else model


def _check(kind, files, drawn=None):
    if kind not in KIND:
        raise ValueError(f"Unknown kind: {kind}")
    if drawn and (kind != "photo" or not all(0 < w <= 10 for _, w in drawn.values())):
        raise ValueError("Drawn views go with one photo, each with a strength above 0.")
    if kind == "photo" and set(files) != {"front"}:
        raise ValueError("One photo needs exactly one picture.")
    if kind == "sheet" and ("front" not in files or len(files) < 2 or set(files) - set(VIEWS)):
        raise ValueError("A character sheet needs a front picture and at least one of left, back and right.")


def ask_graph(vision, questions, length):
    """questions: [(file in ComfyUI's input folder, text)] -> answers in the history as answer_<number>. The vision model always
    takes the most likely word (no chance involved), so the same picture gets the same answer."""
    if not questions:
        raise ValueError("No question.")
    g, seen = Graph(), {}
    g.add("eyes", "CLIPLoader", clip_name=vision, type="stable_diffusion", device="default")
    for i, (name, text) in enumerate(questions):
        if name not in seen:
            seen[name] = g.add(f"look_{len(seen)}", "LoadImage", image=name)
        g.add(f"ask_{i}", "TextGenerateV2", clip=["eyes", 0], prompt=text, max_length=int(length), sampling_mode="off", thinking=False,
              **{"images.image1": seen[name]})
        g.add(f"answer_{i}", "PreviewAny", source=[f"ask_{i}", 0])
    return g


def tries_graph(kind, files, tries, seed, prefix, adapter=None, strength=1.0, drawn=None):
    """files: {view: prepared picture (RGB on black, alpha = subject)}; results go to <output>/<prefix>/. drawn: see _loaders.
    The scoring always compares with the photo only."""
    _check(kind, files, drawn)
    if not 1 <= int(tries) <= 8:
        raise ValueError("tries must be 1 to 8.")
    g = Graph()
    model, positive = _loaders(g, kind, files, adapter, strength, drawn)
    ss = _chain(g, "guide_structure", model, 0.667, 0.7)
    ss = g.add("structure_shift", "ModelSamplingSD3", model=ss, shift=5.0)
    g.add("empty", "EmptyTrellis2LatentStructure", batch_size=int(tries))
    _sample(g, "structure", ss, seed, 12, 7.5, "normal", "cond", ["empty", 0], positive)
    g.add("voxels", "VaeDecodeStructureTrellis2", samples=["structure", 0], vae=["shape_vae", 0], resolution="32")
    g.add("keep", "SyokKeepTries", voxel=["voxels", 0])
    g.add("stage_512", "Trellis2ShapeStage", positive=positive, negative=["cond", 1], voxel=["keep", 0])
    s = KIND[kind]["shape"]
    _sample(g, "shape_512", _shape_model(g, kind, model), seed, s["steps"], s["cfg"], "normal", "stage_512", ["stage_512", 2])
    g.add("mesh_512", "VaeDecodeShapeTrellis", samples=["shape_512", 0], vae=["shape_vae", 0])
    g.add("score", "SyokScoreTries", mesh=["mesh_512", 0], shape_latent=["shape_512", 0], kept=["keep", 1],
          clip_vision=["dino", 0], folder=prefix, **{v: [f"view_{v}", 0] for v in files},
          **{f"{v}_mask": [f"view_{v}", 1] for v in files})
    return g


def refine_graph(kind, files, state, seed, prefix, detail="standard", triangles=200000, texture=2048, watertight=False,
                 adapter=None, strength=1.0, drawn=None):
    """state: the try's file, relative to ComfyUI's output folder. The GLB is saved as <prefix>_00001_.glb. drawn: the same views
    the try was made with."""
    _check(kind, files, drawn)
    if detail not in DETAIL:
        raise ValueError(f"Unknown detail: {detail}")
    d, k = DETAIL[detail], KIND[kind]
    if watertight and d["export"] == "fast":
        raise ValueError("Watertight needs detail standard or high.")
    g = Graph()
    model, positive = _loaders(g, kind, files, adapter, strength, drawn)
    g.add("tex_vae", "VAELoader", vae_name=TEX_VAE)
    g.add("try", "SyokLoadTry", file=state)
    g.add("stage_hr", "Trellis2UpsampleStage", positive=positive, negative=["cond", 1], shape_latent=["try", 0],
          vae=["shape_vae", 0], target_resolution=d["resolution"])
    _sample(g, "shape_hr", _shape_model(g, kind, model), seed, k["hr"]["steps"], k["hr"]["cfg"], k["hr"]["scheduler"], "stage_hr", ["stage_hr", 2])
    g.add("mesh", "VaeDecodeShapeTrellis", samples=["shape_hr", 0], vae=["shape_vae", 0])
    # The paint comes from the photo alone: on the first real run the average over five pictures made it dark and washed out. (The stage
    # sets everything it needs itself.) The drawn sides colour the model afterwards: photo_match.paint.
    g.add("stage_tex", "Trellis2TextureStage", positive=["cond", 0] if drawn else ["stage_hr", 0], negative=["stage_hr", 1], shape_latent=["shape_hr", 0])
    _sample(g, "texture", model, (int(seed) + 1) % SEED_MAX, 12, 1.0, "normal", "stage_tex", ["stage_tex", 2])
    g.add("colours", "VaeDecodeTextureTrellis", samples=["texture", 0], vae=["tex_vae", 0], shape_subdivides=["mesh", 1])
    if d["export"] == "fast":
        g.add("save", "VoyagerFastExport", mesh=["mesh", 0], voxel_colors=["colours", 0], mode="full", target_tris=int(triangles),
              tex_size=int(texture), backend="voyager", filename_prefix=prefix)
        return g
    export_nodes(g, ["mesh", 0], ["colours", 0], prefix, triangles, texture, watertight)
    return g


def export_nodes(g, mesh, colours, prefix, triangles, texture, watertight, grid=768):
    """ComfyUI's own export chain: one clean solid -> fewer triangles -> UVs -> colour, metal/rough, normal and occlusion maps."""
    # `fill` = the price of closing an opening: 20 closes only cracks (the template's value), 5 also closes larger openings.
    g.add("solid", "RemeshMesh", mesh=mesh, resolution=grid, sign_mode="solid",
          **{"sign_mode.fill": 5.0 if watertight else 20.0, "sign_mode.qef": False}, band=1.0, project_back=0.0, fix_poles=False,
          smooth_iters=20, drop_small_components=0.03 if watertight else 0.01, precluster_max_verts=20_000_000)
    g.add("fewer", "DecimateMesh", mesh=["solid", 0], target_face_count=int(triangles), placement_mode="midpoint")
    g.add("smooth", "MeshSmoothNormals", mesh=["fewer", 0], crease_angle=180.0)
    g.add("uv", "UnwrapMesh", mesh=["smooth", 0], segmenter="pec", resolution=int(texture), padding=2, weld_distance=0.0)
    g.add("bake", "BakeTextureFromVoxel", mesh=["uv", 0], voxel_colors=colours, texture_size=int(texture), reference_mesh=mesh)
    g.add("normal", "BakeNormalMapFromMesh", low_poly=["uv", 0], high_poly=["solid", 0], resolution=int(texture), cage_distance=0.05,
          ignore_backfaces=True)
    g.add("ao", "BakeAmbientOcclusion", low_poly=["uv", 0], high_poly=["solid", 0], resolution=1024, samples=64, max_distance=0.7,
          strength=1.0, bias=0.01)
    g.add("dress", "ApplyTextureToMesh", mesh=["uv", 0], base_color=["bake", 0], metallic=["bake", 1], roughness=["bake", 2],
          occlusion=["ao", 0], normal_map=["normal", 0])
    g.add("save", "SaveGLB", mesh=["dress", 0], filename_prefix=prefix)


def examples():
    """Every kind of graph the service can send: checked by the licence guard, the tests and the ComfyUI validation."""
    one, four = {"front": "front.png"}, {v: f"{v}.png" for v in VIEWS}
    out = {"mask_photo": mask_graph(one, "job/mask"), "mask_sheet": mask_graph(four, "job/mask")}
    for kind, files in (("photo", one), ("sheet", four)):
        out[f"tries_{kind}"] = tries_graph(kind, files, 4, 7, "job")
        for detail in DETAIL:
            out[f"refine_{kind}_{detail}"] = refine_graph(kind, files, "job/try_0.safetensors", 7, "job/model", detail)
        out[f"refine_{kind}_watertight"] = refine_graph(kind, files, "job/try_0.safetensors", 7, "job/model", watertight=True)
    drawn = {v: (f"{v}.png", DRAWN_STRENGTH) for v in DRAWN}
    out["ask"] = ask_graph("qwen3vl_8b_int8_convrot.safetensors", [("front.png", "What is this?"), ("front.png", "Where?"), ("back.png", "Where?")], 50)
    out["views"] = views_graph("front.png", DRAWN, 7, "job/drawn")
    out["change"] = change_graph("front.png", "Make it blue", 7, "job/new")
    out["tries_photo_drawn"] = tries_graph("photo", one, 2, 7, "job", drawn=drawn)
    for detail in DETAIL:
        out[f"refine_photo_{detail}_drawn"] = refine_graph("photo", one, "job/try_0.safetensors", 7, "job/model", detail, drawn=drawn)
    return out
