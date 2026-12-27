"""Several pictures at once: does ComfyUI really average TRELLIS.2's answers, weighted by strength, in all three stages?

    python tests/comfy_check/averaging.py /path/ComfyUI            # CPU, under a minute, about 1 GB

Real ComfyUI v0.45.5 code throughout: its Trellis2 network (made tiny, random weights), its sampler, its conditioning and stage nodes.
The wiring is the engine's own: the nodes between the pictures and the samplers are taken from graphs.tries_graph / refine_graph and run
one by one. Three tries of different sizes are sampled in one batch, as in a real job. The expected result comes from a sampling loop
written here that asks the network about ONE picture at a time and averages by hand. Not covered: the guidance chain and the time shift
of the structure stage (they work on the averaged answer), the real weights, and a GPU."""
import json
import sys
from pathlib import Path

ENGINE = Path(__file__).resolve().parents[2]
COMFY = str(Path(sys.argv.pop(1)).resolve())
sys.argv[1:] = ["--cpu"]
sys.path[:0] = [COMFY, str(ENGINE)]
import torch  # noqa: E402

import comfy.options  # noqa: E402

comfy.options.enable_args_parsing()
import comfy.model_patcher  # noqa: E402
import comfy.samplers  # noqa: E402
import comfy.supported_models  # noqa: E402
import nodes  # noqa: E402
from comfy_api.latest import Types  # noqa: E402
from comfy_extras import nodes_trellis2  # noqa: E402
from syok3d import graphs  # noqa: E402

TRIES, STEPS, WIDTH = 3, 3, 32
DRAWN = {"back": ("back.png", 0.5), "left": ("left.png", 0.25)}
WEIGHTS = {"front": 1.0, "back": 0.5, "left": 0.25}


def tiny_model():
    """ComfyUI's own Trellis2 with 2 thin blocks and features of 32 numbers, random weights. The layers that read the picture get
    larger ones, so that another picture really changes the answer: otherwise this test could not see a missing one."""
    torch.manual_seed(1)
    conf = comfy.supported_models.Trellis2({"image_model": "trellis2", "resolution": 64, "init_txt_model": True, "txt_only": False, "num_blocks": 2,
                                            "model_channels": 48, "cond_channels": WIDTH, "num_heads": 2})
    conf.set_inference_dtype(torch.float32, None)
    conf.unet_config["num_heads"] = 2
    model = conf.get_model({}, "", device="cpu")
    for name, p in model.named_parameters():
        torch.nn.init.normal_(p, std=3.0 if "cross_attn.to_out" in name or "cross_attn.to_kv" in name else 0.05 if "odulation" in name else 0.3)
    return comfy.model_patcher.ModelPatcher(model, torch.device("cpu"), torch.device("cpu"))


def picture(name):
    """What Trellis2Conditioning returns for one picture, with random features in place of DINOv3's."""
    g = torch.Generator().manual_seed(sum(map(ord, name)))
    a, b = torch.randn(1, 21, WIDTH, generator=g), torch.randn(1, 37, WIDTH, generator=g)
    return [[a, {"embeds": b}]], [[torch.zeros_like(a), {"embeds": torch.zeros_like(b)}]]


def wire(g, seeds):
    """Run the graph's conditioning nodes for real -> value(link)."""
    done = dict(seeds)

    def value(link):
        key, slot = link
        if key not in done:
            n = g[key]
            x = {k: value(v) if isinstance(v, list) else v for k, v in n["inputs"].items() if k not in ("clip_vision_model", "image", "vae")}
            kind = n["class_type"]
            if kind == "Trellis2Conditioning":
                done[key] = picture(key)
            elif kind == "ConditioningSetAreaStrength":
                done[key] = nodes.ConditioningSetAreaStrength().append(**x)
            elif kind == "ConditioningCombine":
                done[key] = nodes.ConditioningCombine().combine(**x)
            elif kind == "Trellis2ShapeStage":
                done[key] = nodes_trellis2.Trellis2ShapeStage.execute(**x).result
            elif kind == "Trellis2TextureStage":
                done[key] = nodes_trellis2.Trellis2TextureStage.execute(**x).result
            elif kind == "Trellis2UpsampleStage":                        # the real node needs the 1 GB decoder: only finding the points is replaced
                c, n_ = done["points"]
                more = {"trellis2_generation_mode": "shape_generation", "trellis2_coords": c, "trellis2_coord_counts": n_}
                done[key] = (nodes_trellis2._conditioning_set_extras(x["positive"], more), nodes_trellis2._conditioning_set_extras(x["negative"], more),
                             {"samples": torch.zeros(1, 32, len(c), 1), "coords": c, "coord_counts": n_, "coord_resolution": 64, "type": "trellis2",
                              "model_frame": "z_up"})
            elif kind == "KSampler":
                done[key] = nodes.common_ksampler(done["model"], x["seed"], STEPS, x["cfg"], "euler", x["scheduler"], x["positive"], x["negative"],
                                                  x["latent_image"])
            else:
                raise AssertionError(f"unexpected node {kind}")
        return done[key][slot]
    return value


def by_hand(patcher, positive, negative, latent, seed, cfg, scheduler, equal=False):
    """Euler over ComfyUI's own noise and step sizes, one network call per picture, the average taken here."""
    import comfy.sample
    model, x0 = patcher.model, latent["samples"]
    noise = comfy.sample.prepare_noise(x0, seed)
    sig = comfy.samplers.calculate_sigmas(model.model_sampling, scheduler, STEPS)
    x = model.model_sampling.noise_scaling(sig[0], noise, torch.zeros_like(noise))

    def ask(entry, x, s):
        extra = {k: v for k, v in entry[1].items() if k.startswith("trellis2_")}
        reps = x.shape[0]
        return model.apply_model(x, s.expand(reps), c_crossattn=entry[0].repeat(reps, 1, 1), embeds=entry[1]["embeds"].repeat(reps, 1, 1),
                                 transformer_options={"cond_or_uncond": [0]}, **extra)
    with torch.no_grad():
        for a, b in zip(sig[:-1], sig[1:]):
            w = [1.0 if equal else e[1].get("strength", 1.0) for e in positive]
            d = sum(k * ask(e, x, a) for k, e in zip(w, positive)) / sum(w)
            if cfg != 1.0:
                u = ask(negative[0], x, a)
                d = u + cfg * (d - u)
            x = x + (x - d) / a * (b - a)
    return model.process_latent_out(model.model_sampling.inverse_noise_scaling(sig[-1], x)) if hasattr(model, "process_latent_out") else x


def close(a, b):
    return float((a - b).abs().max() / b.abs().max())


def main():
    patcher = tiny_model()
    calls = []
    real = patcher.model.apply_model
    patcher.model.apply_model = lambda x, *a, **k: (calls.append(x.shape[0]), real(x, *a, **k))[1]
    block = torch.zeros(TRIES, 32, 32, 32)
    for j, n in enumerate((11, 29, 17)):                                  # tries of different sizes
        block[j].view(-1)[torch.randperm(32 ** 3, generator=torch.Generator().manual_seed(j))[:n]] = 1
    hr = torch.unique(torch.randint(0, 64, (40, 3), generator=torch.Generator().manual_seed(9)), dim=0)
    seeds = {"model": patcher, "keep": (Types.VOXEL(block), ""), "empty": nodes_trellis2.EmptyTrellis2LatentStructure.execute(TRIES).result,
             "points": (torch.cat([torch.zeros(len(hr), 1).long(), hr], 1).int(), torch.tensor([len(hr)])), "try": ({"samples": None},)}
    one = {"front": "front.png"}
    many = {**graphs.refine_graph("photo", one, "s", 7, "p", drawn=DRAWN), **graphs.tries_graph("photo", one, TRIES, 7, "p", drawn=DRAWN)}
    single = {**graphs.refine_graph("photo", one, "s", 7, "p"), **graphs.tries_graph("photo", one, TRIES, 7, "p")}
    for g in (many, single):
        g.pop("keep"), g.pop("empty"), g.pop("try")
        for n in g.values():
            if n["class_type"] == "KSampler":
                n["inputs"].pop("model"), n["inputs"].pop("denoise"), n["inputs"].pop("steps"), n["inputs"].pop("sampler_name")
                n["inputs"]["seed"] = int(n["inputs"]["seed"])
    ok = True
    for together in (True, False):                                        # all pictures in one network call, then one by one (a full GPU)
        comfy.model_patcher.ModelPatcher.get_free_memory = lambda *_: 10 ** 15 if together else 0
        patcher.model.current_patcher = patcher
        a, b = wire(many, seeds), wire(single, seeds)
        for stage in ("structure", "shape_512", "shape_hr", "texture"):
            i = many[stage]["inputs"]
            pos, neg, lat = [a(i[k]) for k in ("positive", "negative", "latent_image")]
            assert len(pos) == 3 and len(neg) == 1 and [e[1].get("strength", 1.0) for e in pos] == list(WEIGHTS.values())
            calls.clear()
            got = a([stage, 0])["samples"]
            sizes = sorted(set(calls))
            want = by_hand(patcher, pos, neg, lat, i["seed"], i["cfg"], i["scheduler"])
            equal = by_hand(patcher, pos, neg, lat, i["seed"], i["cfg"], i["scheduler"], equal=True)
            alone = b([stage, 0])["samples"]
            j = single[stage]["inputs"]
            alone_want = by_hand(patcher, b(j["positive"]), b(j["negative"]), b(j["latent_image"]), j["seed"], j["cfg"], j["scheduler"])
            row = {"stage": stage, "cfg": i["cfg"], "points per try": lat.get("coord_counts", torch.tensor([16 ** 3])).tolist(), "network batch": sizes,
                   "error against the average by hand": f"{close(got, want):.1e}", "if strengths were ignored": f"{close(equal, want):.1e}",
                   "if the extra pictures were ignored": f"{close(alone, want):.1e}", "one picture, error": f"{close(alone, alone_want):.1e}"}
            good = close(got, want) < 2e-4 and close(alone, alone_want) < 2e-4 and min(close(equal, want), close(alone, want)) > 5e-3
            ok &= good
            print("ok  " if good else "BAD ", json.dumps(row), flush=True)
    print("OK" if ok else "FAILED")
    return 0 if ok else 1


if __name__ == "__main__":
    sys.exit(main())
