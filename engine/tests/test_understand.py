"""The gatekeeper on shapes whose right answer is known. The vision model is a stand-in that really looks at the drawn pictures'
geometry: it answers with the boxes of the parts that are still on the model, and lumps parts together when told to."""
import json

import numpy as np
import pytest
import torch
from PIL import Image

from syok3d import raster, understand as u


def ball(centre, r, n=24):
    t, p = np.meshgrid(np.linspace(0, np.pi, n), np.linspace(0, 2 * np.pi, n))
    v = np.stack([np.sin(t) * np.cos(p), np.cos(t), np.sin(t) * np.sin(p)], -1).reshape(-1, 3) * r + centre
    i = np.arange(n * n).reshape(n, n)[:-1, :-1].ravel()
    return v, np.concatenate([np.stack([i, i + 1, i + n], 1), np.stack([i + 1, i + n + 1, i + n], 1)])


def body(*knobs):
    """A big ball with small balls on it -> Shape and the points of every knob."""
    vs, fs, own, at = [], [], [], 0
    for c, r in [((0, 0, 0), 1.0), *knobs]:
        v, f = ball(np.array(c, float), r)
        vs.append(v), fs.append(f + at), own.append(np.arange(at, at + len(v)))
        at += len(v)
    return u.Shape(torch.tensor(np.concatenate(vs)).float(), torch.tensor(np.concatenate(fs))), own[1:]


def answer(boxes):
    return "```json\n" + json.dumps([{"bbox_2d": [round(x * 1000) for x in b], "label": "x"} for b in boxes]) + "\n```"


class Eyes:
    """Knows the shape: which knob is visible from where, and draws one box around knobs that are close when lump=True."""

    def __init__(self, shape, knobs, lump=False, stump=False, wrong=None):
        self.shape, self.knobs, self.lump, self.stump, self.wrong, self.calls = shape, knobs, lump, stump, wrong, []
        self.keep, picture = {}, shape.picture

        def watched(side, gone=None, turn=0, size=u.SIZE):
            im = picture(side, gone, turn, size)
            self.keep[id(im)] = (im, side, gone, turn)
            return im
        shape.picture = watched

    def __call__(self, questions, length=0):
        self.calls.append(len(questions))
        return [self.one(*self.keep[id(im)][1:]) for im, _ in questions]

    def one(self, side, gone, turn):
        xy, z, _ = self.shape.place(side, turn)
        out = []
        for k in self.knobs:
            left = k if gone is None else k[~gone[k].numpy()]
            if len(left) < 0.3 * len(k):
                if self.stump:                              # the cut looks like the part again
                    left = k
                else:
                    continue
            if float(z[left].mean()) < float(z.mean()) + 0.2:
                out.append([*xy[left].amin(0).tolist(), *xy[left].amax(0).tolist()])
        if self.lump and len(out) > 1:
            out = [[min(b[0] for b in out), min(b[1] for b in out), max(b[2] for b in out), max(b[3] for b in out)]]
        if self.wrong and (side, turn) == self.wrong:
            out += [[0.0, 0.0, 0.1, 0.1]]
        return answer(out)


def facts(part, n):
    return {"name": "thing", "parts": [{"name": part, "count": n}], "unusual": [], "glows": []}


TAIL = ((0, 0.3, -1.1), 0.18)
TWIN = ((0.1, -0.35, -1.1), 0.12)


def test_one_tail_is_clean():
    s, k = body(TAIL)
    r = u.inspect(s, facts("tail", 1), Eyes(s, k))
    assert r == {"ok": True, "problems": [], "doubts": [], "counts": {"tail": 1}}


def test_a_second_tail_is_found_when_both_got_boxes():
    s, k = body(TAIL, TWIN)
    r = u.inspect(s, facts("tail", 1), Eyes(s, k))
    assert not r["ok"] and r["counts"] == {"tail": 2} and "2 x tail" in r["problems"][0]


def test_a_lumped_second_tail_is_found_by_taking_the_first_one_off():
    s, k = body(TAIL, TWIN)

    class Lumps(Eyes):                                      # from most sides only the upper one is seen, from two sides both in one box
        def one(self, side, gone, turn):
            self.lump = True
            if gone is None and side not in ("090", "270"):
                self.knobs, all_ = self.knobs[:1], self.knobs
                try:
                    return super().one(side, gone, turn)
                finally:
                    self.knobs = all_
            return super().one(side, gone, turn)
    r = u.inspect(s, facts("tail", 1), Lumps(s, k))
    assert not r["ok"] and r["problems"] == ["it has a second tail"] and r["counts"] == {"tail": 2}


def test_the_stump_of_a_part_is_not_a_second_part():
    s, k = body(((0, 0, 1.0), 0.4))
    assert u.inspect(s, facts("snout", 1), Eyes(s, k, stump=True))["ok"]


@pytest.mark.parametrize("sides, twin", [(("045", "315"), False), (tuple(raster.SIDES), True)])
def test_another_one_outside_the_first_box_needs_three_sides_that_agree(sides, twin):
    s, k = body(TAIL, ((0, 0.9, 0.5), 0.15))

    class Late(Eyes):                                       # names only one of them; the other one once the first is gone
        def one(self, side, gone, turn):
            self.knobs = k[:1] if gone is None or side not in sides else k
            return super().one(side, gone, turn)
    assert u.inspect(s, facts("tail", 1), Late(s, k))["ok"] is not twin


def test_big_parts_stay_on():
    s, k = body(((0, 0, 1.0), 0.8))
    e = Eyes(s, k)
    assert u.inspect(s, facts("cabin", 1), e)["ok"] and e.calls == [10]


def test_a_box_too_many_from_one_side_only_is_the_eyes_mistake():
    s, k = body(TAIL)
    e = Eyes(s, k, wrong=("135", 0))
    r = u.inspect(s, facts("tail", 1), e)
    assert r["ok"] and r["counts"] == {"tail": 1} and e.calls[1] == 1


def test_five_wheels_and_three_wheels():
    ring = [((np.sin(a), -0.6, np.cos(a)), 0.2) for a in np.arange(5) * 2 * np.pi / 5]
    see_all = lambda s, k: type("All", (Eyes,), {"one": lambda self, side, gone, turn: answer(  # noqa: E731
        [[*self.shape.place(side, turn)[0][x].amin(0).tolist(), *self.shape.place(side, turn)[0][x].amax(0).tolist()] for x in self.knobs])})(s, k)
    s, k = body(*ring)
    r = u.inspect(s, facts("wheel", 4), see_all(s, k))
    assert not r["ok"] and "5 x wheel" in r["problems"][0] and "should have 4 x" not in r["problems"][0]
    s, k = body(*ring[:3])
    r = u.inspect(s, facts("wheel", 4), see_all(s, k))
    assert r["ok"] and r["doubts"] == ["only 3 of 4 x wheel could be seen"]


def test_one_thing_is_only_one_part():
    ears, horn, horn2 = [((-.5, .9, .5), .2), ((.5, .9, .5), .2)], ((0, 1.0, .6), .15), ((0, .6, 1.0), .15)

    def look(*knobs):
        s, k = body(*knobs)

        class Both(Eyes):                                   # pointed ears are called ears AND horns
            def __call__(self, questions, length=0):
                self.calls.append(len(questions))
                out = []
                for im, text in questions:
                    self.knobs = k[:2] if "every ear" in text else k
                    out.append(self.one(*self.keep[id(im)][1:]))
                return out
        f = {"name": "unicorn", "parts": [{"name": "ear", "count": 2}, {"name": "horn", "count": 1}], "unusual": [], "glows": []}
        return u.inspect(s, f, Both(s, k))
    assert look(*ears, horn)["problems"] == []
    r = look(*ears, horn, horn2)
    assert not r["ok"] and "horn" in r["problems"][0] and r["counts"]["ear"] == 2


def test_a_second_horn_is_not_excused_as_a_piece_of_the_head():
    s, k = body(((0, .9, .5), .45), ((-.12, 1.4, .6), .09), ((.14, 1.35, .7), .09))

    class Head(Eyes):
        def __call__(self, questions, length=0):
            self.calls.append(len(questions))
            out = []
            for im, text in questions:
                self.knobs, self.lump = ([np.concatenate(k)], True) if "every head" in text else (k[1:], False)
                out.append(self.one(*self.keep[id(im)][1:]))
            return out
    f = {"name": "unicorn", "parts": [{"name": "head", "count": 1}, {"name": "horn", "count": 1}], "unusual": [], "glows": []}
    r = u.inspect(s, f, Head(s, k))
    assert not r["ok"] and "2 x horn" in r["problems"][0]


def test_a_spout_the_model_forgot_to_name_is_still_no_handle():
    s, k = body(((1.0, 0, 0), .2), ((-1.0, .1, 0), .2))

    class Forgets(Eyes):                                    # calls both a handle, and from below names no spout
        def __call__(self, questions, length=0):
            self.calls.append(len(questions))
            out = []
            for im, text in questions:
                _, side, gone, turn = self.keep[id(im)]
                spout = "every spout" in text
                self.knobs = k[1:] if spout else k
                out.append("[]" if spout and "below" in side else self.one(side, gone, turn))
            return out
    f = {"name": "teapot", "parts": [{"name": "spout", "count": 1}, {"name": "handle", "count": 1}], "unusual": [], "glows": []}
    assert u.inspect(s, f, Forgets(s, k))["problems"] == []


def test_uncountable_parts_and_no_parts_are_left_alone():
    s, k = body(TAIL)
    e = Eyes(s, k)
    assert u.inspect(s, facts("rivet", 40), e)["ok"] and e.calls == []


@pytest.mark.parametrize("text", ["", "no", "{", "[1]", '{"parts": []}', '{"name": 3}', '{"name": "  "}', "{'name': 'x'}"])
def test_useless_answers_are_no_facts(text):
    assert u.read_facts(text) is None


def test_facts_are_cleaned():
    f = u.read_facts('Sure:\n```json\n{"name": "Mech <b>pig</b>", "parts": [{"name": "Leg", "count": 4}, {"name": "leg", "count": 3}, {"name": "tail", "count": true},'
                     ' {"name": "eye", "count": "2"}, {"name": "ear {x}", "count": 2}, 7], "unusual": "x", "glows": ["eyes", 3, "none"]}\n```')
    assert f == {"name": "Mech b pig b", "parts": [{"name": "leg", "count": 4}, {"name": "ear x", "count": 2}], "unusual": [], "glows": ["eyes"]}
    for said, want in (("", None), (', "glows": "no"', None), (', "glows": []', []), (', "glows": ["none"]', [])):
        assert u.read_facts('{"name": "pig"' + said + "}")["glows"] == want      # not said is not the same as nothing glows


def test_boxes_are_read_and_the_same_place_counts_once():
    assert u.read_boxes("[]") == [] and u.read_boxes("none [1, 2]") == []
    b = u.read_boxes('[{"bbox_2d": [100, 100, 300, 300]}, {"bbox_2d": [105, 100, 300, 310]}, {"bbox_2d": [500, 500, 1200, 900]}, {"bbox_2d": [9,9,9,9]}]')
    assert b == [[0.1, 0.1, 0.3, 0.3], [0.5, 0.5, 1.0, 0.9]]


class FakeRun:
    def __init__(self, tmp_path, say):
        self.d, self.src, self.asked, self.check = tmp_path, tmp_path / "job", [], lambda: None
        self.src.mkdir()
        Image.new("RGBA", (64, 64), (90, 40, 20, 255)).save(self.d / "view_front.png")
        self.comfy, self.say = self, say

    def run(self, graph, check):
        texts = {k[4:]: n["inputs"]["prompt"] for k, n in graph.items() if k.startswith("ask_")}
        for n in graph.values():
            if n["class_type"] == "LoadImage":
                assert (self.d / n["inputs"]["image"]).is_file()
        self.asked += texts.values()
        return {"outputs": {f"answer_{i}": {"text": [self.say(t)]} for i, t in texts.items()}}


def test_what_the_photo_shows_wins(tmp_path):
    two = answer([[.1, .1, .3, .3], [.6, .1, .8, .3]])
    say = lambda t: '{"name": "dragon", "parts": [{"name": "rivet", "count": 30}, {"name": "tail", "count": 1}, {"name": "head", "count": 1}], "glows": ["eye"]}' \
        if t == u.FACTS else two if "head" in t else "[]"  # noqa: E731
    run = FakeRun(tmp_path, say)
    f = u.Gatekeeper().understand(run)
    assert [(p["name"], p["count"]) for p in f["parts"]] == [("head", 2), ("tail", 1), ("rivet", 30)] and f["glows"] == ["eye"]
    assert u.Gatekeeper().check_view(run, f, "back", Image.new("RGBA", (64, 64))) is True
    f["parts"][0]["count"] = 1
    assert u.Gatekeeper().check_view(run, f, "back", Image.new("RGBA", (64, 64))) is False


def test_a_try_and_a_finished_file_are_both_read(tmp_path):
    s, _ = body(TAIL)
    np.savez(tmp_path / "mesh_3.npz", v=s.v.numpy(), f=s.f.numpy().astype(np.int32))
    t = u.load_shape({"folder": tmp_path, "number": 3})
    assert torch.allclose(t.v, s.v) and torch.equal(t.f, s.f)
    assert t.picture("000").size == (u.SIZE, u.SIZE) and set(raster.SIDES) >= {"000", "180", "210_below"}
