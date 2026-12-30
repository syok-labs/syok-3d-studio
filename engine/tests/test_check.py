"""The optional steps of check=full, with a stand-in for ComfyUI and for the vision hooks. Whatever goes wrong, a model comes out."""
import numpy as np
import pytest
from PIL import Image

from syok3d import graphs, jobs, models, prep, runner
from test_api import PHOTO, FakeComfy, world  # noqa: F401
from test_prep import scene

FACTS = {"name": "boar", "parts": [{"name": "tail", "count": 1}], "unusual": [], "glows": []}


class Comfy(FakeComfy):
    """Also draws views, writes tries to their own folder with 0-based numbers, and keeps every graph."""

    def __init__(self, work):
        super().__init__(work, tries=())
        self.graphs, self.stopped, self.empty = [], 0, []

    def stop(self):
        self.stopped += 1

    def run(self, g, check=lambda: None):
        self.graphs.append(g)
        if "score" in g:
            place = g["score"]["inputs"]["folder"]
            (self.output / place).mkdir(parents=True, exist_ok=True)
            self.tries = tuple(range(g["empty"]["inputs"]["batch_size"]))
            if place in self.empty or "photo" in self.empty and "drawn_back" not in g:
                raise RuntimeError("SYOK_NO_SHAPE")
        if "draw_unet" in g:
            check()
            if self.on_run:
                self.on_run(g)
            check()
            self.ran.append("draw")
            im = Image.open(self.input / g["draw_from"]["inputs"]["image"])
            assert im.mode == "RGB" and im.size == (prep.OUT, prep.OUT) and im.getpixel((5, 5)) == (211, 211, 211)
            if self.fail and self.fail[0] == "draw":
                raise RuntimeError(self.fail[1])
            pic, m = scene()
            for k, n in g.items():
                if n["class_type"] == "SaveImage":
                    p = self.output / (n["inputs"]["filename_prefix"] + "_00001_.png")
                    (Image.fromarray((m * 255).astype(np.uint8)) if "mask" in k else pic.convert("RGB")).save(p)
            return None
        return super().run(g, check)


class Eyes(runner.Hooks):
    def __init__(self, facts=FACTS, views=lambda v: True, tries=lambda n: True, final=True):
        self.facts, self.views, self.tries, self.final, self.seen = facts, views, tries, final, []

    def understand(self, run):
        if isinstance(self.facts, Exception):
            raise self.facts
        return self.facts

    def check_view(self, run, facts, name, picture):
        assert picture.size == (prep.OUT, prep.OUT) and picture.mode == "RGBA"
        return self.views(name)

    def inspect(self, run, facts, item):
        if "glb" in item:
            return {"ok": self.final, "problems": [] if self.final else ["two tails"]}
        n = item["try"]["try"]
        assert (item["folder"] / f"try_{item['number']}.png").is_file()
        self.seen.append(n)
        ok = self.tries(n)
        return {"ok": ok, "problems": [] if ok else ["two tails"]}


@pytest.fixture
def go(world, tmp_path, monkeypatch):  # noqa: F811
    from syok3d import sides
    # it has its own tests, and is slow without a graphics card
    monkeypatch.setattr(sides, "find", lambda scene, pic, name, front, near=45, check=None: (front, 1.0))
    world.comfy = Comfy(tmp_path / "comfy")

    def start(hooks, clock=None, **options):
        job = jobs.create(world.root, {"photo": PHOTO}, jobs.settings(seed="5", **options))
        state = world.run(job, hooks=hooks, **({"clock": clock} if clock else {}))
        return state, jobs.public(world.root, job, lambda s: 0), job
    start.comfy, start.world = world.comfy, world
    return start


def made(comfy):
    return [g for g in comfy.graphs if "score" in g]


def test_half_of_the_tries_get_the_accepted_drawn_views(go):
    state, s, job = go(Eyes(views=lambda v: v != "left"), tries="5")
    assert state == "done" and go.comfy.ran == ["mask", "draw", "tries", "tries", "refine"] and s["warnings"] == []
    a, b = made(go.comfy)
    assert a["empty"]["inputs"]["batch_size"] == 3 and b["empty"]["inputs"]["batch_size"] == 2 and "with_back" not in a
    assert {k for k in b if k.startswith("cond_")} == {"cond_back", "cond_right", "cond_back_left"}
    assert a["structure"]["inputs"]["seed"] == 5 != b["structure"]["inputs"]["seed"]
    assert sorted(t["try"] for t in s["tries"]) == [0, 1, 2, 3, 4] and s["inspector"]["drawn"] == ["back", "back_left", "right"]
    assert s["inspector"]["facts"] == FACTS and s["inspector"]["finished"] == {str(s["best"]): {"ok": True, "problems": [], "doubts": []}}


def test_a_refused_view_is_kept_to_look_at_and_every_step_has_its_time(go):
    state, s, job = go(Eyes(views=lambda v: v != "left"), tries="4")
    d = jobs.folder(go.world.root, job)
    assert s["inspector"]["refused"] == ["left"] and (d / "refused_left.png").is_file() and not (d / "drawn_left.png").exists()
    names = [n for n, _ in s["times"]]
    assert names[0] == "Starting the engine" and "Checking the tries from all sides" in names and names[-1] == "A last look at the finished model"
    assert [t for _, t in s["times"]] == sorted(t for _, t in s["times"])


def test_a_rejected_try_never_wins_and_the_winner_keeps_its_views_and_seed(go):
    state, s, job = go(Eyes(tries=lambda n: n == 3), tries="4")
    assert state == "done" and s["best"] == 3 and s["tries"][0]["try"] == 3 and s["warnings"] == []
    fin = go.comfy.graphs[-1]
    assert "with_right" in fin and fin["shape_hr"]["inputs"]["seed"] == made(go.comfy)[1]["structure"]["inputs"]["seed"]
    jobs.start_refine(go.world.root, job, 0)                                           # a later order for another try: made as that try was
    assert go.world.run(job) == "done" and "with_right" not in go.comfy.graphs[-1]
    jobs.start_refine(go.world.root, job, 2)
    assert go.world.run(job) == "done" and "with_right" in go.comfy.graphs[-1] and go.comfy.ran[-3:] == ["refine"] * 3


def test_all_rejected_gives_one_more_round_and_then_an_honest_answer(go):
    state, s, _ = go(Eyes(tries=lambda n: n == 6), tries="4")
    assert state == "done" and s["best"] == 6 and len(s["tries"]) == 8 and s["inspector"]["rounds"] == 2 and s["warnings"] == []
    assert len({g["structure"]["inputs"]["seed"] for g in made(go.comfy)}) == 4
    state, s, _ = go(Eyes(tries=lambda n: False, final=False), tries="4")
    assert state == "done" and s["inspector"]["rounds"] == 2 and len(s["tries"]) == 8
    assert len(s["warnings"]) == 1 and "No try passed" in s["warnings"][0] and "two tails" in s["warnings"][0]


def test_one_try_that_cannot_be_looked_at_does_not_end_the_check(go):
    class Trips(Eyes):
        def inspect(self, run, facts, item):
            if "try" in item and not self.seen:
                self.seen.append(-1)
                raise RuntimeError("no mesh")
            v = super().inspect(run, facts, item)
            return {**v, "problems": None, "doubts": "x"}
    state, s, _ = go(Trips(), tries="4")
    assert state == "done" and len(s["inspector"]["tries"]) == 1 and [w for w in s["warnings"] if "Checking try" in w and "did not work" in w]


def test_no_time_no_second_round(go):
    now = [0.0]
    go.comfy.on_run = lambda g: now.__setitem__(0, now[0] + (170 if "score" in g else 1))
    state, s, _ = go(Eyes(tries=lambda n: False), clock=lambda: now[0], tries="4")
    assert state == "done" and s["inspector"]["rounds"] == 1 and any("second round" in w for w in s["warnings"])


def test_a_late_start_skips_the_optional_steps(go):
    now = [0.0]
    go.comfy.on_run = lambda g: now.__setitem__(0, now[0] + 300)
    state, s, _ = go(Eyes(), clock=lambda: now[0], tries="2")
    assert "draw" not in go.comfy.ran and "too little time" in s["warnings"][0]


def test_a_slow_drawing_is_cut_off_and_the_model_still_comes(go):
    now = [0.0]
    go.comfy.on_run = lambda g: now.__setitem__(0, now[0] + (405 if "draw_unet" in g else 20))
    state, s, _ = go(Eyes(), clock=lambda: now[0], tries="4")
    assert state == "done" and go.comfy.stopped == 1 and go.comfy.ran == ["mask", "tries", "refine"]
    assert "Drawing the hidden sides took too long" in s["warnings"][0] and len(s["tries"]) == 4


@pytest.mark.parametrize("facts,says", [(ValueError("x"), "did not work"), ("a boar", "no usable answer"), ({}, None), (None, None)])
def test_no_facts_means_version_1(go, facts, says):
    state, s, _ = go(Eyes(facts))
    assert state == "done" and go.comfy.ran == ["mask", "tries", "refine"] and s["inspector"] is None
    assert [says in w for w in s["warnings"]] == ([True] if says else [])
    assert made(go.comfy)[0] == graphs.tries_graph("photo", {"front": f"{s['job']}/view_front.png"}, 4, 5, s["job"])


def test_check_off_or_missing_files_or_no_hooks_is_version_1(go, monkeypatch):
    for hooks, options in ((Eyes(), {"check": "off"}), (None, {})):
        state, s, _ = go(hooks, **options)
        assert state == "done" and s["inspector"] is None and s["warnings"] == []
    monkeypatch.setattr(models, "missing", lambda _, which: ["x"] if which == "understand" else [])
    state, s, _ = go(Eyes())
    assert state == "done" and s["inspector"] is None and "draw" not in go.comfy.ran


@pytest.mark.parametrize("break_it", ["draw", "views", "inspect", "second half", "first half"])
def test_every_failure_falls_back_with_a_warning(go, break_it):
    eyes = Eyes()
    if break_it == "draw":
        go.comfy.fail = ("draw", "CUDA out of memory")
    elif break_it == "views":
        eyes.views = lambda v: False
    elif break_it == "inspect":
        eyes.tries = lambda n: 1 / 0
    elif break_it == "first half":
        go.comfy.empty = ["photo"]
    else:
        go.comfy.empty = [None]
        real = go.comfy.run

        def run(g, check=lambda: None):
            if "with_back" in g and "score" in g:
                raise RuntimeError("out of memory")
            return real(g, check)
        go.comfy.run = run
    state, s, _ = go(eyes, tries="4")
    assert state == "done" and s["warnings"] and s["models"]
    assert len(s["tries"]) == (2 if "half" in break_it else 4)


def test_the_finished_model_gets_a_last_look(go):
    state, s, _ = go(Eyes(final=False))
    assert state == "done" and "may have a mistake: two tails" in s["warnings"][0]


def test_deleting_the_job_stops_even_an_optional_step(go):
    now = [0.0]

    def later(g):
        now[0] += 10
        if "draw_unet" in g:
            for d in list(go.world.root.iterdir()):
                jobs.delete(go.world.root, d.name)
    go.comfy.on_run = later
    job = jobs.create(go.world.root, {"photo": PHOTO}, jobs.settings())
    assert go.world.run(job, hooks=Eyes(), clock=lambda: now[0]) == "deleted" and go.comfy.ran == ["mask"]


def test_glow_is_asked_for_only_when_the_photo_glows(go, monkeypatch):
    from syok3d import photo_match
    asked = []

    def match(data, photo, camera, glow):
        asked.append((photo.mode, camera, glow))
        return data, {"glow": {"spots": 1, "mirrored": 0}}
    monkeypatch.setattr(photo_match, "match", match)
    go(Eyes())
    assert asked == []
    _, s, _ = go(Eyes({**FACTS, "glows": ["eyes"]}))
    assert asked == [("RGBA", [0, 0, 30], True)] and s["inspector"]["glow"]["spots"] == 1
    monkeypatch.setattr(photo_match, "match", lambda *a, **k: 1 / 0)
    state, s, _ = go(Eyes({**FACTS, "glows": ["eyes"]}))
    assert state == "done" and "lamps glow did not work" in s["warnings"][0]


def test_colours_are_matched_only_with_drawn_sides_and_a_failure_keeps_the_model(go, monkeypatch):
    from syok3d import detail, photo_match
    asked, fine, lit = [], [], []

    def paint(data, photo, camera, drawn, lamps, check):
        asked.append(sorted(drawn))
        lit.append(lamps)
        return data, {"done": True, "seen": 0.6, "views": [], "cameras": {"back": [180, 0, 30]}}
    from syok3d import keep
    monkeypatch.setattr(keep, "drawing", lambda own: (1.0, 1.0))                # a richly drawn model
    monkeypatch.setattr(photo_match, "paint", paint)
    monkeypatch.setattr(detail, "detail", lambda data, photo, camera, drawn, cameras, check, lamps: (lit.append(lamps), fine.append((sorted(drawn), cameras)), (data, {"done": True}))[2])
    _, s, _ = go(Eyes(views=lambda v: v != "left"), tries="4")
    assert asked == [["back", "back_left", "right"]] and s["inspector"]["paint"]["done"]
    assert fine == [(["back", "back_left", "right"], {"back": [180, 0, 30]})] and s["inspector"]["fine"]["done"]      # with the cameras already found
    assert lit == [bool(s["inspector"]["facts"]["glows"])] * 2                 # nothing glows: a bright thing is not kept out as a lamp
    assert s["inspector"]["paint"]["kept"] == "sharp" and s["warnings"] == []
    with monkeypatch.context() as m:
        m.setattr(keep, "split", lambda own, new: 1.0)                         # the new paint did harm: the model's own is kept
        _, s, _ = go(Eyes(), tries="4")
        assert s["inspector"]["paint"]["kept"] == "own" and s["warnings"] == [] and asked.pop()
        m.setattr(keep, "split", lambda own, new: 1 / 0)
        state, s, _ = go(Eyes(), tries="4")
        assert state == "done" and "kept" not in s["inspector"]["paint"] and any("own" in w for w in s["warnings"]) and asked.pop()
    _, s, _ = go(Eyes(views=lambda v: False), tries="4")
    assert len(asked) == 1
    monkeypatch.setattr(detail, "detail", lambda *a, **k: 1 / 0)
    state, s, _ = go(Eyes(), tries="4")
    assert state == "done" and s["inspector"]["paint"]["done"] and "fine" not in s["inspector"] and any("hidden sides sharply" in w for w in s["warnings"])
    monkeypatch.setattr(photo_match, "paint", lambda *a, **k: 1 / 0)
    state, s, _ = go(Eyes(), tries="4")
    assert state == "done" and any("colours" in w for w in s["warnings"])


def test_a_change_in_words_is_drawn_first_and_everything_after_it_uses_the_new_picture(go):
    looked = []

    class Looks(Eyes):
        def understand(self, run):
            looked.append(np.asarray(Image.open(run.d / "view_front.png")).copy())
            return self.facts
    before = []
    go.comfy.on_run = lambda g: before.append(g["draw_from"]["inputs"]["image"]) if "draw_unet" in g else None
    state, s, job = go(Looks(), tries="2", change="  make it a blue\n robot wolf. ")
    assert state == "done" and go.comfy.ran[:3] == ["mask", "draw", "draw"] and s["options"]["change"] == "make it a blue robot wolf."
    first = next(g for g in go.comfy.graphs if "draw_unet" in g)
    assert first["say_changed"]["inputs"]["prompt"].startswith("make it a blue robot wolf. Keep everything else") and "draw_angles" not in first
    assert before[0].endswith("before.png") and before[1].endswith("grey.png")                 # the hidden sides are drawn from the changed picture
    d = jobs.folder(go.world.root, job)
    assert (d / "changed.png").is_file() and (np.asarray(Image.open(d / "view_front.png")) == looked[0]).all()
    assert [n for n, _ in s["times"]][1:4] == ["Cleaning the picture", "Changing it as you asked", "Looking at the photo"]
    jobs.start_refine(go.world.root, job, next(t["try"] for t in s["tries"] if not t["model"]))
    n = len(go.comfy.graphs)
    assert go.world.run(job) == "done" and not any("draw_unet" in g for g in go.comfy.graphs[n:])   # another try: the change is not drawn (or paid) again


def test_a_change_works_without_the_vision_check_and_a_failed_one_ends_the_run_before_the_costly_part(go):
    state, s, _ = go(None, tries="1", check="off", change="make it green")
    assert state == "done" and go.comfy.ran == ["mask", "draw", "tries", "refine"]
    go.comfy.ran.clear()
    go.comfy.fail = ("draw", "node broke")
    state, s, _ = go(Eyes(), tries="4", change="make it green")
    assert state == "error" and s["error"] == runner.NO_CHANGE and go.comfy.ran == ["mask", "draw"]


@pytest.mark.parametrize("text", ["x" * 301, "bad \x00 sign"])
def test_a_change_must_be_a_short_plain_sentence(text):
    with pytest.raises(jobs.JobError):
        jobs.settings(change=text)


def test_no_change_asked_means_no_change_made(go):
    assert jobs.settings(change="  ")["change"] is None and jobs.settings()["change"] is None
    with pytest.raises(jobs.JobError, match="one picture"):
        jobs.create(go.world.root, {"front": PHOTO, "back": PHOTO}, jobs.settings(change="blue"))


def wheels(n, seen, also=()):
    return {"name": "tractor", "parts": [{"name": "wheel", "count": n, "seen": seen}], "unusual": [], "glows": []}


class Counts(Eyes):
    """Every try has this many wheels."""

    def __init__(self, facts, have, more=()):
        super().__init__(facts)
        self.have, self.more = have, list(more)

    def inspect(self, run, facts, item):
        n = facts["parts"][0]["count"]
        if "try" in item:
            self.seen.append(item["try"]["try"])
        have = self.have(item["try"]["try"]) if "try" in item else self.have(0)
        said = ([f"it has {have} x {facts['parts'][0]['name']}, but should have {n}"] if have > n else []) + self.more
        return {"ok": not said, "problems": said, "doubts": []}


def test_a_wheel_that_the_photo_hides_is_counted_once_two_tries_agree(go):
    eyes = Counts(wheels(3, 3), lambda n: 4)
    state, s, _ = go(eyes, tries="4")
    assert state == "done" and s["warnings"] == [] and len(eyes.seen) == 2 and s["inspector"]["rounds"] == 1       # no needless looks, no second round
    assert s["inspector"]["facts"]["parts"][0]["count"] == 4 and all(v["ok"] for v in s["inspector"]["tries"].values())
    assert all(v["ok"] for v in s["inspector"]["finished"].values())


@pytest.mark.parametrize("facts, have, more", [
    (wheels(4, 4), lambda n: 5, ()),                                            # an even number needs no fifth one
    (wheels(3, 2), lambda n: 4, ()),                                            # the photo already hid one of the three
    (wheels(3, 3), lambda n: 5, ()),                                            # two more is not one hidden
    (wheels(3, 3), lambda n: 4 + n, ()),                                        # the tries do not agree
    ({"name": "stool", "parts": [{"name": "leg", "count": 3, "seen": 3}], "unusual": [], "glows": []}, lambda n: 4, ()),       # a stool may have three legs
    (wheels(1, 1), lambda n: 2, ()),                                            # a second head is a mistake
])
def test_other_wrong_numbers_stay_wrong(go, facts, have, more):
    state, s, _ = go(Counts(facts, have, more), tries="4")
    assert state == "done" and s["inspector"]["facts"]["parts"][0]["count"] == facts["parts"][0]["count"]
    assert any("No try passed" in w for w in s["warnings"])


def test_another_mistake_is_not_forgiven_with_the_wheel(go):
    state, s, _ = go(Counts(wheels(3, 3), lambda n: 4, ["it has a second hood"]), tries="4")
    assert not any(v["ok"] for v in s["inspector"]["tries"].values()) and any("second hood" in w for w in s["warnings"])
