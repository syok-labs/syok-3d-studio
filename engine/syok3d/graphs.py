"""The ComfyUI workflows, built in code (API format, the body of POST /prompt).

Three graphs per job, all in one ComfyUI process so that the models are loaded once:
    mask_graph     background removal -> a black/white mask per picture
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


def _loaders(g, kind, files, adapter, strength):
    """Loaders and conditioning. Same node names and inputs in both graphs, so ComfyUI keeps the loaded models between them."""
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
    return model


def _chain(g, name, model, start, rescale):
    """No guidance over the last part of the sampling + CFG rescale: how the original pipelines run these stages."""
    g.add(f"{name}_off", "CFGOverride", model=model, cfg=1.0, start_percent=start, end_percent=1.0)
    return g.add(f"{name}_rescale", "RescaleCFG", model=[f"{name}_off", 0], multiplier=rescale)


def _sample(g, name, model, seed, steps, cfg, scheduler, cond, latent):
    return g.add(name, "KSampler", model=model, seed=int(seed), steps=steps, cfg=cfg, sampler_name="euler", scheduler=scheduler,
                 positive=[cond, 0], negative=[cond, 1], latent_image=latent, denoise=1.0)


def _shape_model(g, kind, model):
    chain = KIND[kind]["shape"]["chain"]
    return _chain(g, "guide_shape", model, *chain) if chain else model


def _check(kind, files):
    if kind not in KIND:
        raise ValueError(f"Unknown kind: {kind}")
    if kind == "photo" and set(files) != {"front"}:
        raise ValueError("One photo needs exactly one picture.")
    if kind == "sheet" and ("front" not in files or len(files) < 2 or set(files) - set(VIEWS)):
        raise ValueError("A character sheet needs a front picture and at least one of left, back and right.")


def tries_graph(kind, files, tries, seed, prefix, adapter=None, strength=1.0):
    """files: {view: prepared picture (RGB on black, alpha = subject)}; results go to <output>/<prefix>/."""
    _check(kind, files)
    if not 1 <= int(tries) <= 8:
        raise ValueError("tries must be 1 to 8.")
    g = Graph()
    model = _loaders(g, kind, files, adapter, strength)
    ss = _chain(g, "guide_structure", model, 0.667, 0.7)
    ss = g.add("structure_shift", "ModelSamplingSD3", model=ss, shift=5.0)
    g.add("empty", "EmptyTrellis2LatentStructure", batch_size=int(tries))
    _sample(g, "structure", ss, seed, 12, 7.5, "normal", "cond", ["empty", 0])
    g.add("voxels", "VaeDecodeStructureTrellis2", samples=["structure", 0], vae=["shape_vae", 0], resolution="32")
    g.add("keep", "SyokKeepTries", voxel=["voxels", 0])
    g.add("stage_512", "Trellis2ShapeStage", positive=["cond", 0], negative=["cond", 1], voxel=["keep", 0])
    s = KIND[kind]["shape"]
    _sample(g, "shape_512", _shape_model(g, kind, model), seed, s["steps"], s["cfg"], "normal", "stage_512", ["stage_512", 2])
    g.add("mesh_512", "VaeDecodeShapeTrellis", samples=["shape_512", 0], vae=["shape_vae", 0])
    g.add("score", "SyokScoreTries", mesh=["mesh_512", 0], shape_latent=["shape_512", 0], kept=["keep", 1],
          clip_vision=["dino", 0], folder=prefix, **{v: [f"view_{v}", 0] for v in files},
          **{f"{v}_mask": [f"view_{v}", 1] for v in files})
    return g


def refine_graph(kind, files, state, seed, prefix, detail="standard", triangles=200000, texture=2048, watertight=False,
                 adapter=None, strength=1.0):
    """state: the try's file, relative to ComfyUI's output folder. The GLB is saved as <prefix>_00001_.glb."""
    _check(kind, files)
    if detail not in DETAIL:
        raise ValueError(f"Unknown detail: {detail}")
    d, k = DETAIL[detail], KIND[kind]
    if watertight and d["export"] == "fast":
        raise ValueError("Watertight needs detail standard or high.")
    g = Graph()
    model = _loaders(g, kind, files, adapter, strength)
    g.add("tex_vae", "VAELoader", vae_name=TEX_VAE)
    g.add("try", "SyokLoadTry", file=state)
    g.add("stage_hr", "Trellis2UpsampleStage", positive=["cond", 0], negative=["cond", 1], shape_latent=["try", 0],
          vae=["shape_vae", 0], target_resolution=d["resolution"])
    _sample(g, "shape_hr", _shape_model(g, kind, model), seed, k["hr"]["steps"], k["hr"]["cfg"], k["hr"]["scheduler"], "stage_hr", ["stage_hr", 2])
    g.add("mesh", "VaeDecodeShapeTrellis", samples=["shape_hr", 0], vae=["shape_vae", 0])
    g.add("stage_tex", "Trellis2TextureStage", positive=["stage_hr", 0], negative=["stage_hr", 1], shape_latent=["shape_hr", 0])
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
    return out
