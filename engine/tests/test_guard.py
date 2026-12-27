"""The build must fail when a forbidden licence gets in."""
import json

import pytest
from syok3d import graphs, guard, models


def test_this_environment_is_clean():
    assert guard.check_packages() == []


@pytest.mark.parametrize("name", ["nvdiffrast", "NVDiffRast", "nvdiffrec_render", "cubvh", "cumesh", "o_voxel", "insightface", "moge", "MoGe",
                                  "hy3dgen", "rembg", "kaolin", "ultralytics"])
def test_forbidden_packages(name):
    assert guard.check_packages(["numpy", name])


def test_ordinary_packages_pass():
    assert guard.check_packages(["numpy", "warp-lang", "meshoptimizer", "xatlas", "torch", "opencv-python-headless", "mogenerator"]) == []


def test_pinned_requirements_are_clean():
    from pathlib import Path
    lines = (Path(guard.__file__).parents[1] / "requirements-gpu.txt").read_text().splitlines()
    names = [x.split("==")[0] for x in lines if x and x[0] != "#"]
    assert len(names) > 50 and all("==" in x for x in lines if x and x[0] != "#")
    assert guard.check_packages(names) == []


def test_a_graph_with_moge_or_an_unknown_node_or_model_fails():
    g = graphs.examples()["tries_photo"]
    g["m"] = {"class_type": "MoGeGeometryToFOV", "inputs": {}}
    assert "MoGeGeometryToFOV" in guard.check_graph(g)[0]
    for field, name in (("unet_name", "hunyuan3d_v2.safetensors"), ("clip_name", "moge_2_vitl.safetensors"), ("bg_removal_name", "rmbg_2.safetensors"),
                        ("bg_removal_name", "lucida.safetensors")):
        g = graphs.examples()["mask_photo"]
        g["bg"]["inputs"][field] = name
        assert guard.check_graph(g), name


def test_a_graph_with_an_unknown_lora_fails():
    g = graphs.examples()["views"]
    assert guard.check_graph(g) == []
    for name in ("Some-Other-Lora-V2.safetensors", "../x.safetensors", "hunyuan3d-x.safetensors"):
        g["draw_fast"]["inputs"]["lora_name"] = name
        assert guard.check_graph(g), name


def test_node_packs(tmp_path):
    (tmp_path / "custom_nodes" / "syok_engine").mkdir(parents=True)
    (tmp_path / "custom_nodes" / "comfyui-voyager-trellis").mkdir()
    (tmp_path / "custom_nodes" / "websocket_image_save.py").write_text("")
    assert guard.check_packs(tmp_path) == []
    (tmp_path / "custom_nodes" / "ComfyUI-Hunyuan3DWrapper").mkdir()
    assert guard.check_packs(tmp_path)


def test_stray_binaries(tmp_path):
    (tmp_path / "x").mkdir()
    (tmp_path / "x" / "_cubvh.cpython-312-x86_64-linux-gnu.so").write_bytes(b"")
    assert guard.check_binaries(tmp_path)


def test_models_folder(tmp_path):
    m = models.FILES[0]
    (tmp_path / m["folder"]).mkdir()
    (tmp_path / m["folder"] / m["file"]).write_bytes(b"x")
    assert guard.check_models_folder(tmp_path) == []
    (tmp_path / "geometry_estimation").mkdir()
    (tmp_path / "geometry_estimation" / "moge_2_vitl_normal_fp16.safetensors").write_bytes(b"x")
    assert len(guard.check_models_folder(tmp_path)) == 1


def test_main_fails_with_code_1(tmp_path, capsys):
    (tmp_path / "vae").mkdir()
    (tmp_path / "vae" / "other.safetensors").write_bytes(b"x")
    assert guard.main(["--models", str(tmp_path)]) == 1 and "FAILED" in capsys.readouterr().out
    assert guard.main([]) == 0


def test_adapters_need_a_card(tmp_path):
    d = tmp_path / "loras"
    d.mkdir()
    (d / "mine.safetensors").write_bytes(b"x")
    with pytest.raises(ValueError):
        models.adapter(tmp_path, "mine")
    (d / "mine.json").write_text(json.dumps({"licence": "CC-BY-NC-4.0", "data": "x"}))
    with pytest.raises(ValueError):
        models.adapter(tmp_path, "mine")
    assert guard.check_models_folder(tmp_path) and models.adapters(tmp_path) == []
    (d / "mine.json").write_text(json.dumps({"licence": "own", "data": "412 CC0 models"}))
    assert models.adapter(tmp_path, "mine") == "mine.safetensors" and models.adapters(tmp_path) == ["mine"]
    for bad in ("../mine", "Mine", "", "a/b", None):
        with pytest.raises(ValueError):
            models.adapter(tmp_path, bad)


def test_a_wrong_download_is_deleted(tmp_path):
    import hashlib
    good = {"file": "f", "size": 3, "sha256": hashlib.sha256(b"abc").hexdigest()}
    p = tmp_path / "f"
    p.write_bytes(b"abc")
    models.verify(p, good)
    for wrong in (b"abd", b"abcd"):
        p.write_bytes(wrong)
        with pytest.raises(ValueError):
            models.verify(p, good)
        assert not p.exists()
