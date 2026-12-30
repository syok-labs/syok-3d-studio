"""The choice between the new paint and the model's own."""
import io

import numpy as np
import shapes
from PIL import Image
from syok3d import glb, keep
from test_output import plain_glb


def painted(picture):
    v, f = shapes.ball()
    js, blob = glb.read(plain_glb(v, f))
    uv = glb.accessor(js, blob, js["meshes"][0]["primitives"][0]["attributes"]["TEXCOORD_0"])
    uv[:] = v[:, :2] - v[:, :2].min(0)
    uv /= uv.max()
    o = io.BytesIO()
    Image.fromarray(picture.astype(np.uint8)).save(o, "PNG")
    return glb.write(js, glb.with_pictures(js, blob, {0: (o.getvalue(), "image/png")}))


def picture(red=(190, 30, 30), cream=(225, 200, 160)):
    """A red half and a cream half, with a little grain."""
    p = np.empty((256, 256, 3))
    p[:, :128], p[:, 128:] = red, cream
    return (p + np.random.default_rng(1).integers(-4, 5, (256, 256, 1))).clip(0, 255)


def test_a_new_colour_all_over_is_a_correction():
    own = painted(picture())
    assert keep.split(own, own) == 0
    assert keep.split(own, painted(picture(red=(200, 120, 20), cream=(240, 240, 235)))) < 0.2      # each paint turned as a whole


def test_one_paint_that_became_several_is_damage():
    p = picture()
    p[60:140, 30:90] = (120, 110, 40)                       # a green brown smear on the red half
    own = painted(picture())
    assert keep.split(own, painted(p)) > keep.SPLIT


def checked():
    """A shirt: squares all over, on the red half and on the cream half."""
    p = picture()
    y, x = np.mgrid[:256, :256] // 6
    return (p * np.where((x + y) % 2, 1, 0.35)[..., None]).clip(0, 255)


def test_a_plain_model_keeps_its_own_paint():
    own, new = painted(picture()), painted(picture(red=(200, 60, 20)))
    data, facts = keep.choose(own, {"sharp": new, "colours": new})
    assert data is own and facts["kept"] == "own" and facts["split"] == {} and facts["drawing"][1] < keep.DRAWN[1]
    own = painted(checked())
    assert all(x >= least for x, least in zip(keep.drawing(own), keep.DRAWN))
    data, facts = keep.choose(own, {"sharp": own, "colours": new})
    assert facts["kept"] == "sharp"


def test_the_first_paint_that_holds_together_is_kept(monkeypatch):
    monkeypatch.setattr(keep, "drawing", lambda own: (1.0, 1.0))
    bad = picture()
    bad[60:140, 30:90] = (120, 110, 40)
    own, bad, good = painted(picture()), painted(bad), painted(picture(red=(200, 60, 20)))
    assert keep.choose(own, {"sharp": good, "colours": bad})[0] is good
    data, facts = keep.choose(own, {"sharp": bad, "colours": good})
    assert data is good and facts["kept"] == "colours" and facts["split"]["sharp"] > keep.SPLIT >= facts["split"]["colours"]
    data, facts = keep.choose(own, {"sharp": bad, "colours": bad})
    assert data is own and facts["kept"] == "own"
