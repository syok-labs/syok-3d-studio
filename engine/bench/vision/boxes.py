"""One object, two ways of asking per view: all part counts at once, and a box around every part."""
import sys
from ask import *
from bench_objects import OBJ, A
m, mode = sys.argv[1:3]
name, part, want, real = OBJ[m]
others = {"boar figure": ["tail", "leg", "ear"], "chair": ["leg", "backrest"], "toy car": ["wheel"], "mug": ["handle"]}[name]


def boxes(o):
    return [[int(float(x)) for x in b] for b in re.findall(r"\[\s*([\d.]+)\s*,\s*([\d.]+)\s*,\s*([\d.]+)\s*,\s*([\d.]+)\s*\]", o)]


def apart(b):
    """Boxes that are not the same box twice."""
    keep = []
    for x in b:
        def iou(y):
            w, h = min(x[2], y[2]) - max(x[0], y[0]), min(x[3], y[3]) - max(x[1], y[1])
            i = max(0, w) * max(0, h)
            return i / max(1, (x[2] - x[0]) * (x[3] - x[1]) + (y[2] - y[0]) * (y[3] - y[1]) - i)
        if all(iou(y) < 0.5 for y in keep):
            keep.append(x)
    return keep


counts, found, secs = {p: [] for p in others}, [], []
for a in A:
    p = f"v/{m}_{mode}_{a}.jpg"
    shape = ", ".join(f'"{o}": number' for o in others)
    o, t = ask([p], f"One view of a 3D model of a {name}. For each part, count only the ones you can really see in this picture; look everywhere, high and low. JSON only: {{{shape}}}", 80)
    for k in others:
        n = re.search(rf'"{k}"\s*:\s*(\d+)', o)
        counts[k].append(int(n[1]) if n else None)
    b, u = ask([p], f'Locate every {part} of this {name} in the picture. Each separate {part} gets its own box. JSON only: [{{"bbox_2d": [x1, y1, x2, y2], "label": "{part}"}}]', 300)
    found.append(apart(boxes(b)))
    secs += [t, u]
print("RESULT", json.dumps(dict(obj=m, mode=mode, part=part, normal=want, real=real, counts=counts, boxes=[len(b) for b in found], where=found, sec=sum(secs))), flush=True)
