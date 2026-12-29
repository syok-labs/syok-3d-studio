"""The sharp paint: drawings are lined up with the model, used where they fit, and refused where they show something else."""

import numpy as np
import pytest
import torch
from PIL import Image
from syok3d import detail, glb, photo_match, raster
from test_photo_match import CAM, body, model, painted, seen_from

H = 512


def checks(shift=(0, 0), a=(.75, .68, .6), b=(.35, .25, .2)):
    y, x = np.mgrid[:2 * H, :2 * H]
    on = ((((y - shift[0]) // 40 + (x - shift[1]) // 40) % 2) == 0)[..., None]
    return np.where(on, a, b).astype(np.float32)


def disc(shift=(0, 0)):
    y, x = np.mgrid[:2 * H, :2 * H]
    return ((y - H - shift[0]) / 420) ** 2 + ((x - H - shift[1]) / 330) ** 2 < 1


def test_a_drawing_that_lies_beside_the_model_is_moved_onto_it():
    m, off = disc(), (14, -10)
    a, ma = detail._lines(checks() * m[..., None], m, "cpu")
    p = disc(off)
    b, mb = detail._lines(checks(off) * p[..., None], p, "cpu")
    move = detail._line_up(b, mb, a, ma)[0] * detail.HALF
    inside = torch.tensor(m[::2, ::2])
    for d, want in enumerate(off):
        far = (move[d][inside] - want).abs()
        assert float((far < 2).float().mean()) > 0.9, (d, want, float(move[d][inside].median()))


def test_nothing_is_moved_without_a_reason():
    m = disc()
    plain = np.full((2 * H, 2 * H, 3), .5, np.float32) * m[..., None]
    a, ma = detail._lines(plain, m, "cpu")
    assert float(detail._line_up(a, ma, a, ma).abs().max()) < 0.5


def test_another_part_is_refused_and_the_same_part_in_another_light_is_not():
    def half(rgb):
        return torch.tensor(rgb, dtype=torch.float32)[None, :, None, None].expand(1, 3, 64, 64)
    one = torch.ones(1, 1, 64, 64)
    green, sleeve = half([.25, .4, .2]), half([.75, .68, .6])
    assert float(detail._same_part(green, one, sleeve, one).max()) == 0
    assert float(detail._same_part(green, one, half([.32, .47, .27]), one).min()) == 1


def test_a_drawing_keeps_its_pattern_but_takes_the_models_hue():
    ok = np.ones((H, H), bool)
    pic = checks(a=(.40, .45, .60), b=(.16, .18, .26))[::2, ::2]               # a check drawn in blue light
    own = np.full((H, H, 3), [.55, .47, .38], np.float32)                      # the photo said: tan
    out = photo_match._linear(pic) * np.exp(detail._tint(own, pic, ok))
    light, dark = out[10:15, 10:15].reshape(-1, 3).mean(0), out[10:15, 30:35].reshape(-1, 3).mean(0)
    assert light[0] > light[2] * 1.3 and dark[0] > dark[2] * 1.2                # tan, both squares
    assert light.sum() > 3 * dark.sum()                                         # and still a check


def test_a_drawn_side_is_looked_for_where_it_was_asked_for():
    v, f = body()                                                               # from the front and from behind it has the same outline
    data, _ = model(v, f)
    js, blob = glb.read(data)
    grey = np.full((len(f), 3), .5)
    s = photo_match._Scene(js, blob, seen_from(v, f, [0.0, 5.0, 25.0], grey), [0.0, 5.0, 25.0])
    for name, turn in photo_match.TURN.items():
        for front in (0.0, 40.0, 330.0):
            got = photo_match.where_from(s, seen_from(v, f, [front + turn, 5.0, 25.0], grey), name, [front, 5.0, 25.0])
            assert abs((got[0] - front - turn + 180) % 360 - 180) <= 8 and 0 <= got[0] < 360


def striped(v, f, a, b):
    """Stripes across the height, on every triangle."""
    on = (np.floor(v[f].mean(1)[:, 1] / .12) % 2 == 0)[:, None]
    return np.where(on, a, b)


def test_the_back_gets_the_drawings_stripes_and_the_rest_stays_sound(monkeypatch):
    v, f = body(True)
    data, lamp = model(v, f)                                                    # plain brown all over
    cams = {"back": [220.0, 10.0, 30.0], "left": [310.0, 5.0, 30.0], "right": [130.0, 5.0, 30.0]}
    monkeypatch.setattr(photo_match, "where_from", lambda scene, picture, name, front: cams[name])
    rgb = striped(v, f, [.42, .33, .24], [.28, .21, .15])
    drawn = {n: seen_from(v, f, c, rgb) for n, c in cams.items()}
    front = seen_from(v, f, CAM, rgb)
    look = {}
    out, facts = detail.detail(data, front, CAM, drawn, look=look)
    assert facts["done"] and facts["painted"] > 0.2 and [n for n, _ in facts["views"]] == ["photo", "back", "left", "right"] == list(look)
    c = painted(out, f).sum(1)
    n = np.cross(v[f[:, 1]] - v[f[:, 0]], v[f[:, 2]] - v[f[:, 0]])
    n /= np.linalg.norm(n, axis=1, keepdims=True)
    back = raster.view_axes(torch.tensor([220.0]), torch.tensor([10.0]))[2][0].numpy()
    there = (n @ back > .75) & ~(lamp[0] | lamp[1])
    want = rgb.sum(1) > .8
    assert there.sum() > 40 and np.median(c[there & want]) > 1.25 * np.median(c[there & ~want])
    glb.facts(glb.finish(out)[0])
    again, _ = detail.detail(data, front, CAM, drawn)
    assert again == out                                                         # the same input gives the same file


def test_the_models_own_clear_drawing_is_kept_against_another_one():
    m = disc()
    a, ma = detail._lines(checks() * m[..., None], m, "cpu")
    other, mo = detail._lines(checks().transpose(1, 0, 2)[:, ::-1] * .8 * m[..., None] + .1 * (np.mgrid[:2 * H, :2 * H][1] // 25 % 2)[..., None] * m[..., None], m, "cpu")
    smudge, ms = detail._lines(np.full((2 * H, 2 * H, 3), .5, np.float32) * m[..., None], m, "cpu")
    mid = np.s_[0, 0, 180:330, 180:330]
    assert float(detail._trust(a, ma, a, ma)[mid].min()) > .95                  # the same: sharper is welcome
    assert float(detail._trust(a, ma, other, mo)[mid].mean()) < .5              # another drawing: the model keeps its own
    assert float(detail._trust(smudge, ms, a, ma)[mid].mean()) > .9             # nothing clear there: the drawing may fill it


@pytest.mark.parametrize("case", ["only the photo", "a picture of something else"])
def test_when_nothing_can_be_trusted_the_file_stays_as_it_was(case):
    v, f = body(True)
    data, _ = model(v, f)
    front = seen_from(v, f, CAM, np.full((len(f), 3), .4))
    ball = np.zeros((700, 700, 4), np.uint8)
    ball[320:380] = 255                                                         # a flat bar
    out, facts = detail.detail(data, front, CAM, {} if case == "only the photo" else {"back": Image.fromarray(ball, "RGBA")})
    assert out == data and not facts["done"] and [n for n, _ in facts["views"]] == ["photo"]


def flat(rgb, n=128):
    return torch.tensor(rgb, dtype=torch.float32)[None, :, None, None].expand(1, 3, n, n).clone()


def test_two_pictures_that_agree_outvote_the_models_own_mistake():
    refused, bold = np.zeros((3, 4)), np.full((3, 4), .8)
    cream, green = [.8, .75, .65], [.4, .6, .2]
    wide = np.array([[cream, cream, cream, cream], [cream, green, cream, cream], [green, [.2, .3, .6], green, green]])
    bold[1, 2] = .1                                                             # the second picture hardly sees this place
    out = detail._outvoted(refused, bold, wide)
    assert np.allclose(out, [[.8, 0, 0, .8], [.8, 0, .1, .8], [0, 0, 0, 0]])   # third place: only the one that sees it well backs the other
    assert (detail._outvoted(np.full((3, 4), .9), bold, wide) == .9).all()      # never lowers a score


def test_a_strange_hue_is_seen_although_it_is_as_light():
    one = torch.ones(1, 1, 128, 128)
    sleeve, model = flat([.85, .8, .7]), flat([.85, .8, .7])
    model[..., 40:80, 40:80] = torch.tensor([.75, .84, .45])[:, None, None]      # lime on cream
    odd = detail._strange(model, one, sleeve, one)[0, 0]
    assert float(odd[50:70, 50:70].min()) == 1 and float(odd[:, 100:].max()) == 0
    assert float(detail._strange(model * .7, one, model, one).max()) == 0        # the same hues in the shade


def test_a_gap_between_fingers_is_not_painted_on_a_plain_hand_but_stays_at_a_border():
    one = torch.ones(1, 1, 128, 128)
    skin, own, pic = flat([.85, .65, .52]), torch.full((1, 1, 128, 128), .42), torch.full((1, 1, 128, 128), .42)
    pic[..., 62:65, 56:65] = .02                                                # as large as on the real farmer (15-26 pixels)
    gap = detail._gaps(skin, own, one, pic, one)[0, 0]
    assert float(gap[62:65, 56:65].min()) == 1 and float(gap[:50].max()) == 0 and gap.mean() < .05
    border = skin.clone()
    border[..., :64, :] = torch.tensor([.9, .9, .9])[:, None, None]              # white hair above the skin
    border[..., 64:, :] = torch.tensor([.85, .5, .35])[:, None, None]
    assert float(detail._gaps(border, own, one, pic, one).max()) == 0
    planks = torch.full((1, 1, 128, 128), .42)
    planks[..., 4::12, :] = planks[..., 5::12, :] = .02
    assert float(detail._gaps(skin, own, one, planks, one).max()) == 0           # many lines side by side are a drawing
    has = own.clone()
    has[..., 60:68, 48:78] = .02
    assert float(detail._gaps(skin, has, one, pic, one).max()) == 0              # the model has the gap too


def test_a_crack_is_closed_and_a_wide_unpainted_place_is_not():
    x, y = np.meshgrid(np.linspace(-.3, .3, 300), np.linspace(-.3, .3, 300))
    pos = np.stack([x.ravel(), y.ravel(), 0 * x.ravel()], 1).astype(np.float32)
    normal = np.tile(np.float32([0, 0, 1]), (len(pos), 1))
    own, new = np.full((len(pos), 3), .2, np.float32), np.full((len(pos), 3), .6, np.float32)
    crack, wide = np.abs(pos[:, 0]) < .006, pos[:, 0] > .15
    mix = np.where(crack | wide, 0, 1).astype(np.float32)
    new[mix == 0] = 0
    paint, much = detail._cracks(pos, normal, own, new, mix)
    assert much[crack].min() > .9 and np.abs(paint[crack] - .6).max() < .01
    assert much[pos[:, 0] > .2].max() == 0 and (much >= mix).all()
    again = detail._cracks(pos, normal, own, new, mix)
    assert (again[0] == paint).all() and (again[1] == much).all()
    two = np.concatenate([pos, pos - [0, 0, .004]]).astype(np.float32), np.concatenate([normal, -normal])       # a thin cloth, its inside unpainted
    much = detail._cracks(*two, np.tile(own, (2, 1)), np.tile(new, (2, 1)), np.append(mix, 0 * mix))[1]
    assert much[:len(pos)][crack].min() > .9 and much[len(pos):].max() == 0
    few = np.zeros_like(mix)
    few[:5] = 1
    assert detail._cracks(pos, normal, own, new, few)[1] is few                 # hardly anything painted: nothing to take paint from
    none = np.zeros_like(mix)
    assert detail._cracks(pos, normal, own, new, none)[1] is none


def test_one_paint_keeps_one_hue_where_the_model_has_a_rusty_spot():
    ok = np.ones((H, H), bool)
    y, x = np.mgrid[:H, :H]
    pic = np.full((H, H, 3), [.30, .42, .48], np.float32)
    own = pic.copy()
    own[(y - 256) ** 2 + (x - 256) ** 2 < 45 ** 2] = [.45, .28, .20]            # rust on blue cloth
    out = photo_match._linear(pic) * np.exp(detail._tint(own, pic, ok))
    assert out[256, 256, 2] > 1.2 * out[256, 256, 0]                            # still blue


def test_a_bright_carrot_is_painted_when_it_is_known_that_nothing_glows(monkeypatch):
    v, f = body(True)
    data, _ = model(v, f)
    cams = {"back": [220.0, 10.0, 30.0]}
    monkeypatch.setattr(photo_match, "where_from", lambda scene, picture, name, front: cams[name])
    rgb = striped(v, f, [.42, .33, .24], [.28, .21, .15])
    drawn, front = {"back": seen_from(v, f, cams["back"], rgb)}, seen_from(v, f, CAM, rgb)
    monkeypatch.setattr(photo_match, "glowing", lambda rgb, inside: [inside])   # everything looks like a lamp
    assert not detail.detail(data, front, CAM, drawn)[1]["done"]
    assert detail.detail(data, front, CAM, drawn, lamps=False)[1]["done"]
    js, blob = glb.read(data)
    s = photo_match._Scene(js, blob, front, CAM)
    assert not s.change()[1].any() and s.change(False)[1].any()
