"""Which side of the model a picture shows, when the outline alone does not say it: a round lamp with dots."""
import io

import numpy as np
import pytest
import shapes
from PIL import Image
from syok3d import glb, photo_match, sides
from test_photo_match import CELL, SIDE, body, model, seen_from

DOTS = [(0, 15), (75, 10), (300, 20), (150, 25), (215, 5)]                     # azimuth, height


def lamp():
    v, f = shapes.subdivide(*shapes.ball(), 2)
    v = v * [1, .8, 1]
    return v, f


def dotted(v, f, dots=DOTS):
    mid = v[f].mean(1)
    mid = mid / np.linalg.norm(mid, axis=1, keepdims=True)
    rgb = np.tile([.85, .8, .7], (len(f), 1))
    for az, up in dots:
        a, e = np.radians(az), np.radians(up)
        rgb[mid @ [np.sin(a) * np.cos(e), np.sin(e), np.cos(a) * np.cos(e)] > .95] = [.8, .1, .1]
    return rgb


def painted_model(v, f, rgb):
    data, _ = model(v, f)
    per = SIDE // CELL
    row, col = np.divmod(np.arange(len(f)), per)
    pic = np.zeros((SIDE, SIDE, 3), np.uint8)
    for r, c, p in zip(row, col, rgb):
        pic[r * CELL:(r + 1) * CELL, c * CELL:(c + 1) * CELL] = p * 255
    o = io.BytesIO()
    Image.fromarray(pic).save(o, "PNG")
    js, blob = glb.read(data)
    return glb.write(js, glb.with_pictures(js, blob, {0: (o.getvalue(), "image/png")}))


def turn(a, b):
    return abs((a - b + 180) % 360 - 180)


@pytest.fixture(scope="module")
def round_lamp():
    v, f = lamp()
    rgb = dotted(v, f)
    data = painted_model(v, f, rgb)
    js, blob = glb.read(data)
    front = seen_from(v, f, [0.0, 5.0, 25.0], rgb)
    return v, f, rgb, data, photo_match._Scene(js, blob, front, [170.0, 5.0, 25.0]), front


def test_the_photo_of_a_round_thing_is_put_where_its_dots_are(round_lamp):
    v, f, rgb, data, scene, front = round_lamp
    assert scene.fit > .95                                                      # by its outline 170 degrees off looks perfect
    cam, like = sides.find(scene, front, "photo", [170.0, 5.0, 25.0], 30.0)
    assert turn(cam[0], 0) < 8 and like > .5


def test_a_drawing_goes_to_the_side_it_shows_and_not_to_the_one_it_was_asked_for(round_lamp):
    v, f, rgb, data, scene, _ = round_lamp
    left = seen_from(v, f, [270.0, 5.0, 25.0], rgb)
    for asked in ("left", "right"):
        cam, like = sides.find(scene, left, asked, [0.0, 5.0, 25.0])
        assert turn(cam[0], 270) < 8 and like > sides.ALIKE


def test_a_drawing_of_something_else_is_not_used(round_lamp):
    v, f, rgb, data, scene, front = round_lamp
    y, x = np.mgrid[:900, :900]
    a = np.asarray(seen_from(v, f, [90.0, 5.0, 25.0], rgb)).copy()
    h, w = a.shape[:2]
    a[..., :3] = np.where(((np.mgrid[:h, :w][0] + np.mgrid[:h, :w][1]) // 22 % 2)[..., None], [70, 60, 40], [220, 210, 180])      # slanting stripes
    other = Image.fromarray(a, "RGBA")
    assert sides.find(scene, other, "right", [0.0, 5.0, 25.0])[0] is None
    out, facts = photo_match.paint(data, front, [0.0, 5.0, 25.0], {"right": other})
    assert facts["elsewhere"] == ["right"] and "right" not in facts["cameras"] and out == data


def test_without_any_drawing_the_outline_decides_as_before(monkeypatch):
    v, f = body(True)
    grey = np.full((len(f), 3), .5)
    data = painted_model(v, f, grey)
    js, blob = glb.read(data)
    pic = seen_from(v, f, [220.0, 5.0, 25.0], grey)
    s = photo_match._Scene(js, blob, pic, [220.0, 5.0, 25.0])
    monkeypatch.setattr(photo_match, "where_from", lambda scene, picture, name, front: [name, front])
    assert sides.find(s, pic, "back", [40.0, 5.0, 25.0]) == (["back", [40.0, 5.0, 25.0]], None)
    assert sides.find(s, pic, "photo", [220.0, 5.0, 25.0]) == ([220.0, 5.0, 25.0], None)


def test_a_run_that_is_out_of_time_can_stop_the_search(round_lamp):
    v, f, rgb, data, scene, front = round_lamp

    def late():
        raise TimeoutError
    with pytest.raises(TimeoutError):
        photo_match.paint(data, front, [0.0, 5.0, 25.0], {"back": front}, check=late)
