"""Glow from the photo on the model: a body with two painted lamps, one on each side, photographed from its left front."""
import io

import numpy as np
import pytest
import shapes
import torch
from PIL import Image
from syok3d import glb, photo_match, raster, sides
from test_output import plain_glb

CAM = [40.0, 10.0, 30.0]
CELL, SIDE = 6, 1024                          # every triangle has its own small square in the colour picture


def body(one_side_differs=False):
    parts = [(shapes.ball()[0] * [1, 1.2, 1.6], shapes.ball()[1]), shapes.box(np.array([.5, .3, 1.8])), (shapes.ball(.25)[0] + [0, .6, .7], shapes.ball(.25)[1])]
    if one_side_differs:
        parts.append((shapes.box(np.full(3, .35))[0] + [-.45, .1, .4], shapes.box(np.ones(3))[1]))
    v, f = shapes.subdivide(*shapes.join(parts), 1)
    return v, f


def model(v, f):
    """-> GLB with one paint per triangle, and which triangles are lamps."""
    mid = v[f].mean(1)
    lamp = [np.linalg.norm(mid - [s * .42, .12, .4], axis=1) < .13 for s in (1, -1)]
    paint = np.tile([90, 70, 50], (len(f), 1))
    paint[lamp[0] | lamp[1]] = [230, 30, 20]
    per = SIDE // CELL
    assert len(f) <= per * per
    row, col = np.divmod(np.arange(len(f)), per)
    pic = np.zeros((SIDE, SIDE, 3), np.uint8)
    for r, c, p in zip(row, col, paint):
        pic[r * CELL:(r + 1) * CELL, c * CELL:(c + 1) * CELL] = p
    corner = np.array([[.5, .5], [CELL - .5, .5], [.5, CELL - .5]])
    uv = ((np.stack([col, row], -1)[:, None] * CELL + corner) / SIDE).reshape(-1, 2).astype(np.float32)
    js, blob = glb.read(plain_glb(v[f].reshape(-1, 3), np.arange(3 * len(f)).reshape(-1, 3)))
    glb.accessor(js, blob, js["meshes"][0]["primitives"][0]["attributes"]["TEXCOORD_0"])[:] = uv
    o = io.BytesIO()
    Image.fromarray(pic).save(o, "PNG")
    return glb.write(js, glb.with_pictures(js, blob, {0: (o.getvalue(), "image/png")})), lamp


def photo(v, f, lamp, light=(1.0, .8, .25)):
    vt, ft = shapes.tensor(v[f].reshape(-1, 3), np.arange(3 * len(f)).reshape(-1, 3))
    colours = np.tile([.4, .3, .22], (len(f), 1))
    rgb, m = raster.render(vt, ft, *CAM, size=700, colours=torch.tensor(np.repeat(colours, 3, 0), dtype=torch.float32))
    on, _ = raster.render(vt, ft, *CAM, size=700, colours=torch.tensor(np.repeat(np.where(lamp[0][:, None], 1.0, 0.0) * [1, 1, 1], 3, 0), dtype=torch.float32))
    if light:
        rgb[on[..., 0] > .1] = torch.tensor(light)
    return Image.fromarray((torch.cat([rgb, m[..., None].float()], -1).numpy() * 255).astype(np.uint8), "RGBA")


def lit(data, f):
    """Which triangles glow, and their colour."""
    js, blob = glb.read(data)
    pic = np.asarray(Image.open(io.BytesIO(glb.picture(js, blob, js["textures"][js["materials"][0]["emissiveTexture"]["index"]]["source"])))).astype(int)
    row, col = np.divmod(np.arange(len(f)), SIDE // CELL)
    c = pic[row * CELL + 2, col * CELL + 2]
    return c.max(1) > 80, c


def test_the_lamp_glows_in_the_photos_colour_on_both_sides():
    v, f = body()
    data, lamp = model(v, f)
    out, facts = photo_match.match(data, photo(v, f, lamp), CAM, glow=True)
    assert facts["glow"] == {"spots": 1, "mirrored": 1} and facts["fit"] > .95
    on, colour = lit(out, f)
    for side in lamp:
        assert on[side].mean() > .7                                          # triangles at the rim may stay dark
        assert np.abs(np.median(colour[side & on], 0) - [255, 204, 64]).max() < 25
    assert on[~(lamp[0] | lamp[1])].mean() < .01
    done, facts = glb.finish(out)
    assert facts["maps"]["glow"] == [SIDE, SIDE] and glb.read(done)[0]["materials"][0]["emissiveFactor"] == [1, 1, 1]


def test_no_copy_on_the_other_side_when_that_side_is_different():
    v, f = body(one_side_differs=True)
    data, lamp = model(v, f)
    out, facts = photo_match.match(data, photo(v, f, lamp), CAM, glow=True)
    assert facts["glow"] == {"spots": 1, "mirrored": 0} and not (lit(out, f)[0] & lamp[1]).any()


@pytest.mark.parametrize("case", ["not asked", "nothing glows", "painted, not bright", "another object"])
def test_otherwise_the_file_stays_as_it_was(case):
    v, f = body()
    data, lamp = model(v, f)
    pic = photo(v, f, lamp, None if case == "nothing glows" else (.6, .1, .1) if case.startswith("painted") else (1.0, .8, .25))
    if case == "another object":
        pic = photo(v * [3, .5, .5], f, lamp)
    out, facts = photo_match.match(data, pic, CAM, glow=case != "not asked")
    assert out == data and facts["glow"] is None


def test_a_shiny_edge_is_not_a_light():
    rgb = np.full((256, 256, 3), .3, np.float32)
    inside = np.ones((256, 256), bool)
    rgb[100:110, 60:120] = [.95, .93, .9]                                       # white highlight: bright, not vivid
    assert photo_match.glowing(rgb, inside) == []
    rgb[180:200, 180:200] = [1, .7, .2]
    assert len(photo_match.glowing(rgb, inside)) == 1


def seen_from(v, f, cam, rgb):
    """The model photographed from `cam` with every triangle painted `rgb` (n, 3)."""
    vt, ft = shapes.tensor(v[f].reshape(-1, 3), np.arange(3 * len(f)).reshape(-1, 3))
    pic, m = raster.render(vt, ft, *cam, size=700, colours=torch.tensor(np.repeat(rgb, 3, 0), dtype=torch.float32))
    return Image.fromarray((torch.cat([pic, m[..., None].float()], -1).numpy() * 255).astype(np.uint8), "RGBA")


def test_the_model_gets_the_pictures_colours_only_when_they_cover_it(monkeypatch):
    v, f = body(True)
    data, lamp = model(v, f)
    red = np.tile([.55, .2, .1], (len(f), 1))                               # the pictures are redder than the paint (90, 70, 50)
    cams = {"back": [220.0, 10.0, 30.0], "left": [130.0, 5.0, 30.0], "right": [310.0, 5.0, 30.0]}
    drawn = {n: seen_from(v, f, c, red) for n, c in cams.items()}
    front = seen_from(v, f, CAM, red)
    where = iter(cams.values())
    monkeypatch.setattr(sides, "find", lambda scene, pic, name, front, near=45, check=None: (front if name == "photo" else next(where), 1.0))      # it has its own test
    out, facts = photo_match.paint(data, front, CAM, drawn)
    assert facts["done"] and facts["seen"] > 0.5 and [n for n, _ in facts["views"]] == ["photo", "back", "left", "right"]

    def ratio(x):
        js, blob = glb.read(x)
        pic = np.asarray(Image.open(io.BytesIO(glb.picture(js, blob, js["textures"][js["materials"][0]["pbrMetallicRoughness"]["baseColorTexture"]["index"]]["source"]))).convert("RGB")).astype(float)
        row, col = np.divmod(np.arange(len(f)), SIDE // CELL)
        c = pic[row * CELL + 2, col * CELL + 2][~(lamp[0] | lamp[1])]
        return np.median(c[:, 0] / c[:, 1])
    assert ratio(data) < 1.4 and ratio(out) > 2.0                           # 90/70 = 1.3 became clearly red (.55/.2 = 2.75)
    glb.facts(glb.finish(out)[0])                                           # still a sound file
    alone, facts = photo_match.paint(data, front, CAM, {})
    assert alone == data and not facts["done"]                              # one photo shows too little: nothing is guessed


def painted(data, f):
    """The colour of every triangle in the file, (n, 3) in 0..255."""
    js, blob = glb.read(data)
    pic = np.asarray(Image.open(io.BytesIO(glb.picture(js, blob, js["textures"][js["materials"][0]["pbrMetallicRoughness"]["baseColorTexture"]["index"]]["source"]))).convert("RGB").resize((SIDE, SIDE), Image.BOX)).astype(float)
    row, col = np.divmod(np.arange(len(f)), SIDE // CELL)
    return pic[row * CELL + 2, col * CELL + 2]


def test_the_far_side_takes_the_photos_colour_not_the_shadow_of_a_drawn_picture(monkeypatch):
    v, f = body()                                                           # the same on both sides
    data, lamp = model(v, f)
    warm, blue = np.tile([.5, .4, .3], (len(f), 1)), np.tile([.25, .3, .5], (len(f), 1))
    cams = {"back": [220.0, 10.0, 30.0], "right": [310.0, 5.0, 30.0]}       # a wagon's cloth: tan in the photo, blue shadow in the drawings
    drawn = {n: seen_from(v, f, c, blue) for n, c in cams.items()}
    where = iter(cams.values())
    monkeypatch.setattr(sides, "find", lambda scene, pic, name, front, near=45, check=None: (front if name == "photo" else next(where), 1.0))      # it has its own test
    out, facts = photo_match.paint(data, seen_from(v, f, CAM, warm), CAM, drawn)
    assert facts["done"] and facts["mirrored"] > 0.1
    c, mid = painted(out, f), v[f].mean(1)
    n = np.cross(v[f[:, 1]] - v[f[:, 0]], v[f[:, 2]] - v[f[:, 0]])
    n /= np.linalg.norm(n, axis=1, keepdims=True)
    far = (n[:, 0] < -.8) & (mid[:, 0] < -.35) & ~(lamp[0] | lamp[1])       # the side that the photo does not show, but its twin it does
    assert far.sum() > 20 and np.median(c[far, 0] / c[far, 2]) > 1.2        # tan (.5/.3), not blue (.25/.5)
    behind = n[:, 2] < -.8                                                  # no twin in the photo: the drawing is all there is
    assert np.median(c[behind, 0] / c[behind, 2]) < 0.8


def test_one_paints_correction_does_not_bleed_into_the_next():
    shown = np.full((1024, 1024, 3), [.3, .3, .35], np.float32)             # cloth, with a dark hoop across it
    shown[:, 500:540] = [.25, .15, .1]
    pic = np.full_like(shown, [.4, .35, .25])                               # the photo's cloth is tan, its hoop lies 6 pixels to the side
    pic[:, 506:546] = [.25, .15, .1]
    s = object.__new__(photo_match._Scene)
    s.rgb, s.inside, s._shown = pic, np.ones(pic.shape[:2], bool), lambda: (shown, np.ones(pic.shape[:2], bool))
    change, ok = s.change()
    hue = change[512, :, 0] - change[512, :, 2]                             # red against blue
    assert abs(hue[470:498] - hue[200]).max() < 0.05 and abs(hue[545:570] - hue[200]).max() < 0.05
    assert ok[512].mean() > 0.95


def test_the_inside_of_a_hollow_thing_does_not_count_as_unseen(monkeypatch):
    v, f = body(True)
    inner = (shapes.ball(.2)[0] - [0, .1, .2], shapes.ball(.2)[1])          # a body inside the body: no picture can show it
    data, lamp = model(*shapes.join([(v, f)] + [inner] * 3))
    f2 = shapes.join([(v, f)] + [inner] * 3)[1]
    js, blob = glb.read(data)
    s = photo_match._Scene(js, blob, seen_from(v, f, CAM, np.tile([.4, .3, .2], (len(f), 1))), CAM)
    mid, turn = s.p[s.f].mean(1), torch.nn.functional.normalize(torch.cross(s.p[s.f[:, 1]] - s.p[s.f[:, 0]], s.p[s.f[:, 2]] - s.p[s.f[:, 0]], dim=1), dim=1)
    seen = s.outside(mid, turn)
    assert not seen[len(f):].any() and seen[:len(f)].mean() > 0.5 and len(seen) == len(f2)
