"""Renderer, mesh checks, GLB finishing and cost."""
import json

import numpy as np
import pytest
import shapes
import torch
from syok3d import cost, glb, meshcheck, raster


def plain_glb(v, f, uv=True, extras=None, png=(8, 8)):
    """A small GLB like the exporters write."""
    import io

    from PIL import Image
    v, f = np.asarray(v, np.float32), np.asarray(f, np.uint32)
    n = raster.vertex_normals(torch.tensor(v), torch.tensor(f.astype(np.int64))).numpy()
    parts, views, acc = [], [], []

    def add(a, kind, typ):
        b = a if isinstance(a, bytes) else a.tobytes()
        views.append({"buffer": 0, "byteOffset": sum(map(len, parts)), "byteLength": len(b)})
        parts.append(b + b"\0" * (-len(b) % 4))
        if kind:
            acc.append({"bufferView": len(views) - 1, "componentType": kind, "count": len(a), "type": typ})
        return len(acc) - 1
    att = {"POSITION": add(v, 5126, "VEC3"), "NORMAL": add(n.astype(np.float32), 5126, "VEC3")}
    js = {"asset": {"version": "2.0", **(extras or {})}, "scene": 0, "scenes": [{"nodes": [0]}], "nodes": [{"mesh": 0}]}
    mat = {}
    if uv:
        att["TEXCOORD_0"] = add(np.random.default_rng(0).random((len(v), 2), np.float32), 5126, "VEC2")
        b = io.BytesIO()
        Image.new("RGB", png, (10, 200, 30)).save(b, "PNG")
        add(b.getvalue(), None, None)
        js.update(images=[{"bufferView": len(views) - 1, "mimeType": "image/png"}], textures=[{"source": 0}])
        mat = {"pbrMetallicRoughness": {"baseColorTexture": {"index": 0}}}
    idx = add(f.reshape(-1), 5125, "SCALAR")
    js.update(meshes=[{"primitives": [{"attributes": att, "indices": idx, "material": 0}]}], materials=[mat], bufferViews=views, accessors=acc)
    return glb.write(js, b"".join(parts))


CONE = shapes.lathe([(.5, 0), (.05, 2)])


def test_silhouette_of_a_ball_is_a_disc():
    v, f = shapes.tensor(*shapes.ball(1, 48))
    _, m = raster.render(v, f, 33, 20, 0, size=200)
    assert abs(float(m.float().mean()) - np.pi / 4 * 0.81) < 0.01             # a disc of 0.9 of the width


def test_the_nearest_surface_wins_and_left_is_left():
    a, b = shapes.box(np.ones(3)), shapes.box(np.ones(3) * .4)
    v = np.concatenate([a[0], b[0] + [0, 0, 1]])                               # a small red box in front (+z) of a big blue one
    f = np.concatenate([a[1], b[1] + len(a[0])])
    col = torch.tensor([[0., 0, 1]] * len(a[0]) + [[1., 0, 0]] * len(b[0]))
    front, _ = raster.render(*shapes.tensor(v, f), 0, 0, 0, size=101, colours=col)
    back, _ = raster.render(*shapes.tensor(v, f), 180, 0, 0, size=101, colours=col)
    assert front[50, 50, 0] > .3 > front[50, 50, 2] and back[50, 50, 2] > .3 > back[50, 50, 0]
    side, m = raster.render(*shapes.tensor(v, f), 90, 0, 0, size=101, colours=col)      # from the model's left the front is on the image's left
    xs = torch.nonzero(m[50])
    assert side[50, int(xs[0]) + 3, 0] > .3 and side[50, int(xs[-1]) - 3, 2] > .3


def test_fast_and_exact_silhouettes_agree():
    from syok3d.scoring import _Views, overlap
    for s in range(4):
        v, f = shapes.join(shapes.make("figures", s)[0])
        w = _Views(*shapes.tensor(v, f))
        cam = torch.tensor([[40., 15., 35.]])
        assert float(overlap(w.masks(cam, 96, 24000)[0], w.exact(cam[0], 96))) > 0.93


def test_health_numbers():
    v, f = CONE
    h = meshcheck.health(v, f)
    assert h["watertight"] and h["pieces"] == 1 and h["score"] == 1.0
    h = meshcheck.health(v, f[5:])
    assert not h["watertight"] and h["open_edges"] > 0 and h["score"] < 1
    soup = meshcheck.health(v[f].reshape(-1, 3), np.arange(len(f) * 3).reshape(-1, 3))      # split points, same places
    assert soup["watertight"]
    flipped = f.copy()
    flipped[3] = flipped[3][::-1]
    assert not meshcheck.health(v, flipped)["watertight"]
    assert meshcheck.health(np.zeros((0, 3)), np.zeros((0, 3)))["score"] == 0


def test_a_relief_with_a_flat_back_is_marked_down_but_a_box_is_not():
    view = np.array([0., 0, 1])
    flat = meshcheck.health(*shapes.box(np.array([1, 1, .06])), view)
    cube = meshcheck.health(*shapes.box(np.ones(3)), view)
    assert flat["flat_back"] > .6 and cube["flat_back"] == 0 and flat["score"] < cube["score"]


@pytest.mark.parametrize("turn,axis", [(0, 2), (90, 0), (180, 2), (270, 0)])
def test_finish_turns_scales_and_stands_the_model_on_the_floor(turn, axis):
    v, f = CONE
    v = v.copy()
    v[:, 2] += np.where(v[:, 1] > 1, .4, 0)                                  # leans to +z
    out, facts = glb.finish(plain_glb(v + 3, f, extras={"extras": {"prompt": "secret workflow"}}), turn, height_mm=250)
    assert facts["size_mm"][1] == 250 and facts["watertight"] and facts["triangles"] == len(f)
    js, blob = glb.read(out)
    p = glb.accessor(js, blob, 0)
    assert abs(p[:, 1].min()) < 1e-6 and np.allclose((p.max(0) + p.min(0))[[0, 2]], 0, atol=1e-5)
    lean = p[p[:, 1] > .2].mean(0) - p[p[:, 1] < .05].mean(0)
    want = np.array({0: [0, 0, 1], 90: [1, 0, 0], 180: [0, 0, -1], 270: [-1, 0, 0]}[turn])
    assert np.argmax(np.abs(lean[[0, 2]])) == axis // 2 and lean @ want > 0
    assert b"secret" not in out and js["asset"]["generator"].startswith("Syok 3D engine")
    n = glb.accessor(js, blob, 1)
    t = p[glb.accessor(js, blob, js["meshes"][0]["primitives"][0]["indices"]).reshape(-1, 3)]
    face = np.cross(t[:, 1] - t[:, 0], t[:, 2] - t[:, 0])
    corner = n[glb.accessor(js, blob, js["meshes"][0]["primitives"][0]["indices"]).reshape(-1, 3)].mean(1)
    assert ((face * corner).sum(1) > 0).mean() > .95                         # normals turned with the points


def test_default_size_and_maps():
    _, facts = glb.finish(plain_glb(*CONE, png=(64, 32)))
    assert max(facts["size_mm"]) == glb.DEFAULT_MM and facts["maps"] == {"colour": [64, 32]}


def noisy(size, seed):
    """A picture with the grain of a real texture (mostly light and dark, little colour noise): PNG packs it badly."""
    from PIL import Image
    r = np.random.default_rng(seed)
    big = np.asarray(Image.fromarray(r.integers(40, 200, (size // 16, size // 16, 3), np.uint8)).resize((size, size), Image.BICUBIC)).astype(float)
    return Image.fromarray((big + r.normal(0, 6, (size, size, 1)) + r.normal(0, 1, (size, size, 3))).clip(0, 255).astype(np.uint8))


def dressed(size=512):
    """A GLB with colour, metal/roughness/occlusion (one picture for both) and normal map, as ComfyUI writes it."""
    import io
    js, blob = glb.read(plain_glb(*CONE))
    pics = [noisy(size, k) for k in range(3)]
    for im in pics[1:]:
        js["bufferViews"].append({"buffer": 0, "byteOffset": 0, "byteLength": 0})
        js["images"].append({"bufferView": len(js["bufferViews"]) - 1, "mimeType": "image/png"})
        js["textures"].append({"source": len(js["images"]) - 1})
    js["materials"][0]["pbrMetallicRoughness"]["metallicRoughnessTexture"] = {"index": 1}
    js["materials"][0].update(occlusionTexture={"index": 1}, normalTexture={"index": 2})
    new = {}
    for k, im in enumerate(pics):
        o = io.BytesIO()
        im.save(o, "PNG", compress_level=1)
        new[k] = (o.getvalue(), "image/png")
    return glb.write(js, glb.with_pictures(js, blob, new)), pics


def opened(data, i):
    import io

    from PIL import Image
    js, blob = glb.read(data)
    return Image.open(io.BytesIO(glb.picture(js, blob, i))), js["images"][i]["mimeType"]


def test_pictures_get_lighter_and_the_normal_map_stays_exact():
    data, pics = dressed()
    out, facts = glb.finish(data)
    assert len(out) < .6 * len(data) and facts["maps"] == {k: [512, 512] for k in ("colour", "metal_rough", "normal", "occlusion")}
    for k in (0, 1):
        im, mime = opened(out, k)
        assert im.format == "JPEG" and mime == "image/jpeg" and im.layer[0][1:3] == im.layer[1][1:3] == (1, 1)      # 4:4:4
        e = np.abs(np.asarray(im).astype(int) - np.asarray(pics[k]).astype(int))
        assert e.mean() < 2 and e.max() < 30
    im, mime = opened(out, 2)
    assert im.format == "PNG" and mime == "image/png" and (np.asarray(im) == np.asarray(pics[2])).all()
    assert glb.finish(out)[0] == glb.finish(glb.finish(out)[0])[0]                     # a second pass does not squeeze again


@pytest.mark.parametrize("side", [256, 2048])
def test_a_picture_full_of_detail_is_still_written(side):
    """A tree with thousands of leaves (run 53302119434): Pillow's packed JPEG needs more room than it takes for itself and gives up."""
    import io

    from PIL import Image
    rough = np.random.default_rng(1).integers(0, 256, (side, side, 3), dtype=np.uint8)
    with pytest.raises(OSError):  # when this stops failing, Pillow is repaired and the second way in glb.jpeg can go
        Image.fromarray(rough).save(io.BytesIO(), "JPEG", quality=95, subsampling=0, optimize=True)
    data = glb.jpeg(Image.fromarray(rough), limit=10 ** 9)
    back = np.asarray(Image.open(io.BytesIO(data)).convert("RGB")).astype(int)
    assert back.shape == rough.shape
    assert np.abs(back - rough).mean() < 6  # the best quality is kept: nothing washed out


def test_an_ordinary_picture_is_still_packed():
    """The plain way is only the second choice, so files do not get bigger."""
    import io

    from PIL import Image
    y, x = np.mgrid[0:512, 0:512]
    im = Image.fromarray(np.stack([x // 2, y // 2, (x + y) // 4], -1).astype(np.uint8))
    packed = io.BytesIO()
    im.save(packed, "JPEG", quality=95, subsampling=0, optimize=True)
    assert glb.jpeg(im) == packed.getvalue()


def test_an_oversized_normal_map_is_packed_tighter_then_made_a_jpeg(monkeypatch):
    data, pics = dressed()
    tight = len(opened(data, 2)[0].tobytes())
    import io
    o = io.BytesIO()
    pics[2].save(o, "PNG", compress_level=9)
    monkeypatch.setattr(glb, "PICTURE_LIMIT", o.tell())
    im, _ = opened(glb.finish(data)[0], 2)
    assert im.format == "PNG" and (np.asarray(im) == np.asarray(pics[2])).all()
    monkeypatch.setattr(glb, "PICTURE_LIMIT", o.tell() - 1)
    assert opened(glb.finish(data)[0], 2)[0].format == "JPEG" and tight > o.tell()


def test_a_see_through_colour_picture_stays_png():
    import io

    from PIL import Image
    data, pics = dressed(64)
    js, blob = glb.read(data)
    im = pics[0].convert("RGBA")
    im.putalpha(Image.linear_gradient("L").resize(im.size))
    o = io.BytesIO()
    im.save(o, "PNG")
    out = glb.finish(glb.write(js, glb.with_pictures(js, blob, {0: (o.getvalue(), "image/png")})))[0]
    assert opened(out, 0)[0].mode == "RGBA"


def test_broken_files_are_refused():
    good = plain_glb(*CONE)
    js, blob = glb.read(good)
    bad_index = bytearray(blob)
    v = js["bufferViews"][js["accessors"][js["meshes"][0]["primitives"][0]["indices"]]["bufferView"]]
    bad_index[v["byteOffset"]:v["byteOffset"] + 4] = b"\xff\xff\xff\x7f"
    two = json.loads(json.dumps(js))
    two["meshes"] *= 2
    for data in (b"", b"hello" * 10, good[:-40], glb.write(dict(js), bad_index), glb.write(two, blob)):
        with pytest.raises(ValueError):
            glb.finish(data)


def test_cost():
    assert cost.usd(600, "L40S") == pytest.approx(600 * (0.000553 + 4 * 0.0000131 + 32 * 0.00000222), abs=1e-5)
    with pytest.raises(ValueError):
        cost.usd(1, "H9000")


def test_a_few_normals_without_a_direction_do_not_throw_a_paid_model_away():
    """A van was refused after five minutes of GPU time: the exporter had left some normals at zero."""
    v, f = shapes.ball()
    sound = plain_glb(v, f)
    js, blob = glb.read(sound)
    i = js["meshes"][0]["primitives"][0]["attributes"]["NORMAL"]
    n = glb.accessor(js, blob, i)
    right = n / np.linalg.norm(n, axis=1, keepdims=True)
    hurt = np.arange(0, len(n), 5)
    n[hurt[::3]], n[hurt[1::3]], n[hurt[2::3]] = 0, np.nan, right[hurt[2::3]] * .3
    broken = glb.write(js, blob)
    with pytest.raises(ValueError, match="unit length"):
        glb.facts(broken)                                   # the check itself stays as strict as it was
    for turn, spin in ((0, [1, 1, 1]), (180, [-1, 1, -1])):
        out, _ = glb.finish(broken, turn)
        js2, blob2 = glb.read(out)
        got = glb.accessor(js2, blob2, js2["meshes"][0]["primitives"][0]["attributes"]["NORMAL"])
        assert np.abs(np.linalg.norm(got, axis=1) - 1).max() < 1e-5
        assert ((got * spin) * right).sum(1).min() > .8     # and they point where they should


def test_a_normal_with_no_face_around_it_points_up():
    v = np.array([[0, 0, 0], [1, 0, 0], [0, 1, 0], [.5, .5, 0]], np.float32)
    n = np.zeros((4, 3), np.float32)
    glb._mend_normals(n, v, np.array([0, 1, 2, 3, 3, 3], np.uint32))
    assert np.allclose(n, [[0, 0, 1]] * 3 + [[0, 1, 0]])
