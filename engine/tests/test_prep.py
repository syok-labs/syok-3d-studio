import io

import numpy as np
import pytest
from PIL import Image, ImageFilter
from syok3d import prep


def png(im, fmt="PNG", **kw):
    b = io.BytesIO()
    im.save(b, fmt, **kw)
    return b.getvalue()


def scene(size=(800, 600), box=(300, 100, 500, 500)):
    """A checked block on a white wall, and its mask."""
    w, h = size
    y, x = np.mgrid[0:h, 0:w]
    inside = (x >= box[0]) & (x < box[2]) & (y >= box[1]) & (y < box[3])
    check = (((x // 20 + y // 20) % 2) * 140 + 60).astype(np.uint8)
    a = np.full((h, w, 3), 245, np.uint8)
    a[inside] = np.stack([check, check // 2, 255 - check], -1)[inside]
    return Image.fromarray(a).convert("RGBA"), inside.astype(np.float32)


def test_a_clean_photo_is_cropped_and_centred_without_warnings():
    im, m = scene()
    out, warn = prep.prepare("photo", {"front": im}, {"front": m})
    a = np.asarray(out["front"])
    ys, xs = np.nonzero(a[..., 3] > 127)
    assert warn == [] and a.shape == (1024, 1024, 4)
    assert abs(ys.min()) < 4 and abs(ys.max() - 1023) < 4 and abs((xs.min() + xs.max()) / 2 - 511.5) < 3 and abs(np.ptp(xs) - 512) < 6
    assert a[500, 20, :3].max() == 0                          # black outside the subject


def test_warnings_for_blur_cut_off_and_two_objects():
    im, m = scene()
    soft = im.convert("RGB").filter(ImageFilter.GaussianBlur(9)).convert("RGBA")
    assert any("blurry" in w for w in prep.look(soft, m)[1]) and not any("blurry" in w for w in prep.look(im, m)[1])
    im, m = scene(box=(300, 200, 500, 600))
    assert [w for w in prep.look(im, m)[1] if "cut off at the bottom" in w]
    im, m = scene(box=(100, 100, 300, 500))
    m[150:450, 500:700] = 1
    assert [w for w in prep.look(im, m)[1] if "2 separate things" in w]
    im, m = scene(box=(300, 200, 400, 300))
    assert [w for w in prep.look(im, m)[1] if "small" in w]


def test_specks_do_not_move_the_crop_and_no_subject_is_an_error():
    im, m = scene()
    m[5:8, 5:8] = 1
    clean, n = prep.clean_mask(m)
    assert n == 1 and prep.box(clean) == (100, 500, 300, 500)
    with pytest.raises(prep.PictureError):
        prep.look(im, m * 0)


def test_a_sheet_keeps_one_scale():
    a, ma = scene(box=(300, 100, 500, 500))                    # 400 high, 200 wide
    b, mb = scene((400, 300), (150, 50, 200, 250))              # the side view from a smaller file: 200 high, 50 wide
    out, warn = prep.prepare("sheet", {"front": a, "left": b}, {"front": ma, "left": mb})
    h = [np.ptp(np.nonzero(np.asarray(out[v])[..., 3] > 127)[0]) for v in ("front", "left")]
    assert abs(h[0] - 1024 / 1.1) < 6 and abs(h[0] - h[1]) < 6
    _, warn = prep.prepare("sheet", {"front": a, "back": b}, {"front": ma, "back": mb})
    assert any("different outlines" in w for w in warn)


def test_own_transparency_is_used_only_when_it_cuts_something_out():
    im, m = scene()
    assert prep.own_mask(im) is None
    a = np.asarray(im).copy()
    a[..., 3] = m * 255
    assert np.allclose(prep.own_mask(Image.fromarray(a)), m)


def test_pictures_are_read_by_content_upright_and_without_metadata():
    im = Image.new("RGB", (300, 200), (200, 30, 30))
    ex = Image.Exif()
    ex[0x0112], ex[0x010E] = 6, "home address"
    got = prep.read_picture(png(im, "JPEG", exif=ex))
    assert got.size == (200, 300) and got.mode == "RGBA" and not got.info and not got.getexif()
    assert prep.read_picture(png(im, "WEBP")).size == (300, 200)
    big = prep.read_picture(png(Image.new("RGB", (5000, 2500))))
    assert big.size == (2048, 1024)


@pytest.mark.parametrize("data", [b"", b"not a picture", b"\x89PNG\r\n\x1a\n" + b"\0" * 50, b"<svg xmlns='http://www.w3.org/2000/svg'/>",
                                  png(Image.new("RGB", (300, 300)), "GIF"), png(Image.new("RGB", (300, 300)), "BMP"),
                                  png(Image.new("RGB", (100, 300))), png(Image.new("1", (9000, 9000))), b"\0" * (prep.MAX_BYTES + 1),
                                  png(Image.effect_noise((300, 300), 90))[:5000]])
def test_bad_pictures_are_refused(data):
    with pytest.raises(prep.PictureError):
        prep.read_picture(data)


def test_the_cut_out_on_grey_keeps_its_colours_and_has_air_around_it():
    pic, m = scene()
    done, _ = prep.prepare("photo", {"front": pic}, {"front": m})
    g = np.asarray(prep.on_grey(done["front"])).astype(int)
    assert g.shape == (prep.OUT, prep.OUT, 3) and (g[:90] == 211).all() and (g[:, -90:] == 211).all()
    a = np.asarray(done["front"]).astype(int)
    c, k = prep.OUT // 2, 100                                                   # the same patch of the subject, at 80 % of its size
    assert (a[c - k:c + k, c - k:c + k, 3] == 255).all()
    assert np.abs(g[c - 80:c + 80, c - 80:c + 80].mean((0, 1)) - a[c - k:c + k, c - k:c + k, :3].mean((0, 1))).max() < 2
