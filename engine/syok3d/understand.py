"""The gatekeeper: a vision model (Qwen3-VL-8B, inside the same ComfyUI) says what the photo shows, and every try is checked against it.

How parts are counted was chosen by measurement (branch vision-ai-comparison, engine/bench/vision, 28 Dec 2026), on right and wrong chairs, cars, mugs and the
first real model, a boar with a second tail:
  * "How many tails?"                      misses the second tail and miscounts legs;
  * "Draw a box around every wheel"        right for all seven chairs, cars and mugs when the best single view counts;
  * two tails close together get ONE box:  so a part that must be there once is taken off the model and asked for again.
A second find only counts when there is a gap between it and the place where the first one was taken off (the stump of a snout looks
like a snout again, but it touches the cut), and when it was already inside the first box from two sides, or three sides agree on
one place for it. Big parts are not taken
off: they are not lumped together, and a chair without its seat is in pieces, one of which the model calls a seat.
And one thing can only be one part: pointed ears also got boxes as horns, a spout as a handle."""
import json
import re

import numpy as np
import torch
from PIL import Image

from . import glb, prep, raster
from .runner import Hooks

VISION = "qwen3vl_8b_int8_convrot.safetensors"
MOST_PARTS, MOST_COUNT = 5, 8                 # parts that are checked; more than 8 of something (rivets, spokes) is not counted
SIZE = 512
APART = 0.01                                  # of the picture's side: a twin has a gap to the place of the first one, a stump touches it
SMALL = 0.3                                   # of the picture's side: only parts smaller than this are taken off

FACTS = '''Look at this photo of one object that will be rebuilt in 3D. Answer with JSON only:
{"name": short name, "parts": [{"name": singular part name, "count": how many the WHOLE object has, including ones hidden from this side}], "unusual": [things in the photo that differ from a normal one of its kind], "glows": [parts that give off light]}
List 4 to 8 clearly separate, countable outer parts (for example legs, ears, tail, wheels, wings, handles). Use what the photo shows; for hidden parts use what such an object normally has.'''
BOXES = ('Locate every {part} of this {name} in the picture. Each separate {part} gets its own box. If there is none, answer []. '
         'JSON only: [{{"bbox_2d": [x1, y1, x2, y2], "label": "{part}"}}]')


# ---------------------------------------------------------------- answers -> facts and boxes

def word(x, most=40):
    """A short plain name from the model's answer (it goes back into questions and to the person)."""
    return " ".join(re.sub(r"[^\w' -]", " ", str(x)).split())[:most].strip() if isinstance(x, str) else ""


def read_facts(text):
    """The answer to FACTS -> {"name", "parts", "unusual", "glows"}, or None when it is not usable. "glows" is None
    when the answer did not say: that is not the same as [], nothing glows."""
    a, b = text.find("{"), text.rfind("}")
    try:
        d = json.loads(text[a:b + 1])
    except ValueError:
        return None
    if not isinstance(d, dict) or not word(d.get("name")):
        return None
    parts = {}
    for p in d.get("parts") if isinstance(d.get("parts"), list) else []:
        name, n = (word(p.get("name")).lower(), p.get("count")) if isinstance(p, dict) else ("", 0)
        if name and isinstance(n, int) and not isinstance(n, bool) and 1 <= n <= 99 and name not in parts:
            parts[name] = n
    some = {k: [w for w in (word(x, 80) for x in d.get(k) if isinstance(x, str)) if w and w.lower() not in ("none", "no", "n a")][:8]
            if isinstance(d.get(k), list) else None for k in ("unusual", "glows")}
    some["unusual"] = some["unusual"] or []
    return {"name": word(d["name"]), "parts": [{"name": k, "count": n} for k, n in list(parts.items())[:8]], **some}


def read_boxes(text):
    """The answer to BOXES -> [[x1, y1, x2, y2]] in 0..1, the same place never twice."""
    keep = []
    for m in re.finditer(r"\[\s*([\d.]+)\s*,\s*([\d.]+)\s*,\s*([\d.]+)\s*,\s*([\d.]+)\s*\]", text):
        try:
            b = [min(max(float(x) / 1000, 0), 1) for x in m.groups()]
        except ValueError:
            continue
        if b[2] - b[0] > 0.004 and b[3] - b[1] > 0.004 and not any(_same(b, k) for k in keep):
            keep.append(b)
    return keep


def _area(b):
    return max(0, b[2] - b[0]) * max(0, b[3] - b[1])


def _same(a, b):
    return _shared(a, b) > 0.5 * max(1e-9, _area(a) + _area(b) - _shared(a, b))


def _in(xy, b, slack=0.01):
    return (xy[:, 0] > b[0] - slack) & (xy[:, 0] < b[2] + slack) & (xy[:, 1] > b[1] - slack) & (xy[:, 1] < b[3] + slack)


def _gap(a, b):
    """The empty space between two boxes; below 0 when they touch."""
    return max(a[0] - b[2], b[0] - a[2], a[1] - b[3], b[1] - a[3])


def _longest(b):
    return max(b[2] - b[0], b[3] - b[1])


def _shared(a, b):
    return _area([max(a[0], b[0]), max(a[1], b[1]), min(a[2], b[2]), min(a[3], b[3])])


# ---------------------------------------------------------------- pictures of a model

class Shape:
    """A model that parts can be taken off; every picture keeps the frame of the whole model."""

    def __init__(self, v, f):
        self.v, self.f = raster.normalise(v.float()), f.long()

    def place(self, side, turn=0):
        """Every point -> its place (0..1) and depth in the picture from `side`, turned a little when `turn` is set."""
        a, e = raster.SIDES[side]
        c = [torch.tensor([float(x)], device=self.v.device) for x in (a + turn, e, 30)]
        xy, z = raster.project(self.v, *c)
        return raster.fit_square(xy, 1.0)[0], z[0], c

    def picture(self, side, gone=None, turn=0, size=SIZE):
        xy, z, c = self.place(side, turn)
        f = self.f if gone is None else self.f[~gone[self.f].any(1)]
        fid, w = raster.rasterise(xy * size, z, f, size)
        hit = fid >= 0
        out = torch.full((size, size), 0.95, device=self.v.device)
        if hit.any():
            n = raster.vertex_normals(self.v, f)
            n = torch.nn.functional.normalize((n[f[fid[hit]]] * w[hit][..., None]).sum(1), dim=1)
            right, up, back = (x[0] for x in raster.view_axes(c[0], c[1]))
            key = torch.nn.functional.normalize(0.45 * right + 0.65 * up + 0.8 * back, dim=0)
            out[hit] = (0.82 * (0.30 + 0.62 * (n @ key).clamp_min(0) + 0.12 * (n @ back).abs())).clamp(0, 1)
        return Image.fromarray((out.cpu().numpy() * 255 + 0.5).astype(np.uint8)).convert("RGB")

    def inside(self, seen, share=0.75):
        """The points of the part that {side: [boxes]} show: inside a box from this share of the sides, two at least. One side in
        four may always be wrong."""
        votes = torch.zeros(len(self.v), device=self.v.device)
        for side, boxes in seen.items():
            xy, hit = self.place(side)[0], torch.zeros(len(self.v), dtype=torch.bool, device=self.v.device)
            for b in boxes:
                hit |= _in(xy, b)
            votes += hit
        return votes >= max(2, min(int(np.ceil(share * len(seen))), len(seen) - 1))

    def around(self, points, side, turn=0):
        """The box of these points in the picture from `side`."""
        xy = self.place(side, turn)[0][points]
        return [*xy.amin(0).tolist(), *xy.amax(0).tolist()]


def load_shape(item):
    """What the runner gives inspect(): a try (its rough mesh, written by ComfyUI's scoring node) or the finished GLB."""
    dev = torch.device("cuda" if torch.cuda.is_available() else "cpu")
    if "glb" in item:
        js, blob = glb.read(item["glb"])
        prim = glb._only(js)
        v, f = glb.accessor(js, blob, prim["attributes"]["POSITION"]), glb.accessor(js, blob, prim["indices"])
        return Shape(torch.tensor(np.array(v, np.float32), device=dev), torch.tensor(np.array(f).astype(np.int64), device=dev).reshape(-1, 3))
    with np.load(item["folder"] / f"mesh_{item['number']}.npz") as z:
        return Shape(torch.tensor(z["v"], device=dev), torch.tensor(z["f"].astype(np.int64), device=dev))


# ---------------------------------------------------------------- the inspection

def count(n, part):
    return f"{n} {part}" if n == 1 else f"{n} x {part}"


def inspect(shape, facts, ask, thorough=True):
    """ask([(picture, text)]) -> [answer]. -> {"ok", "problems" (too many of something: reject), "doubts" (something was not found: may
    just be hidden), "counts" {part: most seen from one side}}."""
    parts = [(p["name"], p["count"]) for p in facts["parts"] if p["count"] <= MOST_COUNT][:MOST_PARTS]
    names = [p for p, _ in parts]
    say = {p: BOXES.format(part=p, name=facts["name"]) for p in names}
    pictures = {s: shape.picture(s) for s in raster.SIDES}
    answers = iter(ask([(pictures[s], say[p]) for p in names for s in raster.SIDES]) if parts else [])
    found = {p: {s: read_boxes(next(answers)) for s in raster.SIDES} for p in names}
    counts = {p: max(len(b) for b in found[p].values()) for p in names}
    problems, doubts = [], []

    # Where each part sits on the model: known from the sides that showed the right number, and so in every picture.
    spot = {}
    for p, n in parts:
        seen = {s: b for s, b in found[p].items() if len(b) == n}
        if len(seen) >= 2:
            spot[p] = shape.inside(seen, 0.5)

    def is_other(p, b, boxes, side, turn=0):
        """Is this box, meant for p, really another part: one that got the same box, or one known to sit there?"""
        for q in names:
            if q != p and any(_same(b, o) for o in boxes[q]):
                return True
            if q != p and q in spot:
                xy = shape.place(side, turn)[0][spot[q]]
                here, about = _in(xy, b, 0), _in(xy, b, 0.4 * _longest(b))          # on its own there, not a piece of a bigger part:
                xy = xy[here]                                                       # a horn on a head is not "the head"
                if len(xy) and len(xy) > 0.75 * int(about.sum()) and _same(b, [*xy.amin(0).tolist(), *xy.amax(0).tolist()]):
                    return True
        return False

    def extra(p, boxes, n, side, turn=0):
        """How many of p are in these boxes ({part: boxes}, one picture) when one thing can only be one part: past the right number, a
        pointed ear that also got a box as an ear is no horn."""
        sure = [b for b in boxes[p] if not is_other(p, b, boxes, side, turn)]
        return len(sure) if len(sure) > n else min(n, len(boxes[p]))

    # Too many in one view: look again from the same side, turned a little and larger. Only what is seen twice counts.
    seen_in = {s: {q: found[q][s] for q in names} for s in raster.SIDES}
    many = {p: {s: extra(p, seen_in[s], n, s) for s in raster.SIDES} for p, n in parts}
    again = {p: [s for s in sorted(many[p], key=lambda s: -many[p][s])[:3] if many[p][s] > n] for p, n in parts}
    sides = sorted({s for v in again.values() for s in v})
    closer = {s: shape.picture(s, turn=10, size=768) for s in sides}
    answers = iter(ask([(closer[s], say[q]) for s in sides for q in names]) if sides else [])
    second = {s: {q: read_boxes(next(answers)) for q in names} for s in sides}
    twice = {}
    for p, n in parts:
        both = max([min(many[p][s], extra(p, second[s], n, s, 10)) for s in again[p]], default=0)
        if both > n:
            twice[p] = both
    for p, n in parts:
        if p in twice:
            counts[p] = twice[p]
            problems.append(f"it has {count(twice[p], p)}, but should have {n}")
        elif counts[p] > n:
            counts[p] = n                                   # seen once only: a mistake of the vision model
        elif counts[p] < n:
            doubts.append(f"only {counts[p]} of {count(n, p)} could be seen" if counts[p] else f"no {p} could be seen")

    # One is right: take it off, and look for another one that shared its box.
    if thorough:
        off, first = {}, {}
        for p, n in parts:
            first[p] = {s: b[0] for s, b in found[p].items() if len(b) == 1}
            if n == 1 and p not in twice and len(first[p]) >= 2:
                gone = shape.inside({s: [b] for s, b in first[p].items()})
                if gone.any() and np.median([_longest(shape.around(gone, s)) for s in raster.SIDES]) < SMALL:
                    off[p] = gone
        answers = iter(ask([(shape.picture(s, off[p]), say[p]) for p in off for s in raster.SIDES]) if off else [])
        for p, gone in off.items():
            new, shared = {}, 0                             # sides with a find that stands clear of the cut; how many shared a box
            for s in raster.SIDES:
                old = shape.around(gone, s)
                clear = [b for b in read_boxes(next(answers)) if _gap(b, old) > APART and not is_other(p, b, seen_in[s], s)]
                if clear:
                    new[s] = clear[:1]
                    shared += s in first[p] and any(_shared(b, first[p][s]) > 0.7 * _area(b) for b in clear)
            one_place = len(new) >= 3 and int((shape.inside(new) & ~gone).sum()) >= 12
            if shared >= 2 or one_place:
                counts[p] = 2
                problems.append(f"it has a second {p}")
    return {"ok": not problems, "problems": problems, "doubts": doubts, "counts": counts}


class Gatekeeper(Hooks):
    def __init__(self):
        self.asked = 0

    def asker(self, run):
        """ask([(picture, text)]) -> [answer], all in one ComfyUI workflow, so that the vision model is loaded once."""
        from . import graphs

        def ask(questions, length=220):
            self.asked += 1
            names, files = {}, []
            for picture, text in questions:                 # the same picture is saved and read once
                if id(picture) not in names:
                    names[id(picture)] = f"ask_{self.asked}_{len(names)}.png"
                    picture.save(run.src / names[id(picture)], compress_level=1)
                files.append((f"{run.src.name}/{names[id(picture)]}", text))
            said = run.comfy.run(graphs.ask_graph(VISION, files, length), run.check)["outputs"]
            return [said[f"answer_{i}"]["text"][0] for i in range(len(files))]
        return ask

    def understand(self, run):
        photo = prep.on_grey(Image.open(run.d / "view_front.png"))
        ask = self.asker(run)
        facts = read_facts(ask([(photo, FACTS)], 500)[0])
        if facts:                                           # what the photo shows wins: a dragon with two heads keeps both
            parts = facts["parts"]
            shown = ask([(photo, BOXES.format(part=p["name"], name=facts["name"])) for p in parts]) if parts else []
            for p, text in zip(parts, shown):
                p["count"], p["seen"] = max(p["count"], len(read_boxes(text))), len(read_boxes(text))
            parts.sort(key=lambda p: (p["count"] > MOST_COUNT, not p["seen"]))      # what can be checked best comes first
        return facts

    def check_view(self, run, facts, name, picture):
        """A drawn side with too many of something must not teach the 3D model a mistake."""
        parts = [p for p in facts["parts"] if p["count"] <= MOST_COUNT][:MOST_PARTS]
        view = prep.on_grey(picture)
        said = self.asker(run)([(view, BOXES.format(part=p["name"], name=facts["name"])) for p in parts]) if parts else []
        return all(len(read_boxes(t)) <= p["count"] for p, t in zip(parts, said))

    def inspect(self, run, facts, item):
        return inspect(load_shape(item), facts, self.asker(run), thorough="glb" not in item)
