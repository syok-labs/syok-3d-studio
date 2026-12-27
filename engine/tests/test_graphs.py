import pytest
from syok3d import graphs, guard, models

ONE = {"front": "a.png"}
FOUR = {v: f"{v}.png" for v in graphs.VIEWS}


def links_ok(g):
    for i, n in g.items():
        for k, v in n["inputs"].items():
            if isinstance(v, list):
                assert v[0] in g, f"{i}.{k} points at nothing"


def test_every_example_is_joined_up_and_allowed():
    ex = graphs.examples()
    assert len(ex) == 12
    for name, g in ex.items():
        links_ok(g)
        assert guard.check_graph(g) == [], name


def test_turbo_settings_for_a_photo():
    g = graphs.tries_graph("photo", ONE, 4, 9, "job")
    k = lambda n: tuple(g[n]["inputs"][x] for x in ("steps", "cfg", "seed"))
    assert k("structure") == (12, 7.5, 9) and k("shape_512") == (4, 1.0, 9)
    assert g["structure_shift"]["inputs"]["shift"] == 5.0 and g["guide_structure_off"]["inputs"]["start_percent"] == 0.667
    assert g["empty"]["inputs"]["batch_size"] == 4
    r = graphs.refine_graph("photo", ONE, "job/try_2.safetensors", 9, "job/model")
    assert r["shape_hr"]["inputs"]["steps"] == 4 and r["texture"]["inputs"]["steps"] == 12 and r["texture"]["inputs"]["cfg"] == 1.0
    assert r["try"]["inputs"]["file"] == "job/try_2.safetensors"


def test_sheet_uses_the_multiview_model_with_a_fixed_fov():
    g = graphs.tries_graph("sheet", FOUR, 2, 1, "job")
    c = g["cond"]
    assert c["class_type"] == "Pixal3DMultiViewConditioning" and c["inputs"]["fov"] == 20.0
    assert {v: c["inputs"][v] for v in FOUR} == {v: [f"view_{v}", 0] for v in FOUR}
    assert g["unet"]["inputs"]["unet_name"].startswith("pixal3d_multiview") and "naf" in g["dino"]["inputs"]["clip_name"]
    assert g["shape_512"]["inputs"]["steps"] == 20 and g["shape_512"]["inputs"]["model"] == ["guide_shape_rescale", 0]


def test_loaders_are_the_same_in_both_graphs_so_models_stay_loaded():
    for kind, files in (("photo", ONE), ("sheet", FOUR)):
        a = graphs.tries_graph(kind, files, 4, 1, "job", "x.safetensors", 0.5)
        b = graphs.refine_graph(kind, files, "job/try_0.safetensors", 1, "job/model", adapter="x.safetensors", strength=0.5)
        for n in ("dino", "unet", "adapter", "shape_vae", "cond", *[f"view_{v}" for v in files]):
            assert a[n] == b[n]


def test_adapter_changes_every_sampler():
    a = graphs.refine_graph("photo", ONE, "s", 1, "p", adapter="mine.safetensors", strength=0.7)
    assert a["adapter"]["inputs"]["lora_name"] == "mine.safetensors" and a["adapter"]["inputs"]["strength_model"] == 0.7
    assert a["shape_hr"]["inputs"]["model"] == ["adapter", 0] and a["texture"]["inputs"]["model"] == ["adapter", 0]


@pytest.mark.parametrize("detail,res", [("fast", 1024), ("standard", 1024), ("high", 1536)])
def test_detail(detail, res):
    g = graphs.refine_graph("photo", ONE, "s", 1, "p", detail, 1234, 4096)
    assert g["stage_hr"]["inputs"]["target_resolution"] == res
    if detail == "fast":
        assert g["save"]["class_type"] == "VoyagerFastExport" and g["save"]["inputs"]["backend"] == "voyager"
    else:
        assert g["fewer"]["inputs"]["target_face_count"] == 1234 and g["bake"]["inputs"]["texture_size"] == 4096
        assert g["dress"]["inputs"]["normal_map"] == ["normal", 0] and g["dress"]["inputs"]["occlusion"] == ["ao", 0]


def test_watertight_closes_more():
    a, b = (graphs.refine_graph("photo", ONE, "s", 1, "p", watertight=w)["solid"]["inputs"] for w in (False, True))
    assert a["sign_mode"] == b["sign_mode"] == "solid" and b["sign_mode.fill"] < a["sign_mode.fill"]


@pytest.mark.parametrize("call", [
    lambda: graphs.tries_graph("photo", FOUR, 4, 1, "p"), lambda: graphs.tries_graph("sheet", ONE, 4, 1, "p"),
    lambda: graphs.tries_graph("sheet", {"left": "a", "back": "b"}, 4, 1, "p"), lambda: graphs.tries_graph("photo", ONE, 9, 1, "p"),
    lambda: graphs.tries_graph("photo", ONE, 0, 1, "p"), lambda: graphs.tries_graph("video", ONE, 1, 1, "p"),
    lambda: graphs.refine_graph("photo", ONE, "s", 1, "p", "ultra"), lambda: graphs.refine_graph("photo", ONE, "s", 1, "p", "fast", watertight=True)])
def test_wrong_requests_are_refused(call):
    with pytest.raises(ValueError):
        call()


def test_catalogue():
    assert len({m["sha256"] for m in models.FILES}) == len(models.FILES) == 7
    for m in models.FILES:
        assert m["licence"] in models.LICENCES and len(m["revision"]) == 40 and len(m["sha256"]) == 64
    used = {g[n]["inputs"][k] for g in graphs.examples().values() for n in g for k in guard.MODEL_INPUTS if k in g[n]["inputs"]}
    assert used == {m["file"] for m in models.FILES}
    assert round(sum(m["size"] for m in models.wanted(["photo"])) / 1e9, 1) == 14.0
    assert round(sum(m["size"] for m in models.wanted(["photo", "sheet"])) / 1e9, 1) == 26.3
