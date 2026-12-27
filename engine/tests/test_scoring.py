"""The right try must win. Random objects, photos and faults (shapes.py); seeds and one object family never used for the weights.

SYOK_CASES=200 pytest tests/test_scoring.py -s      a longer measurement; prints the rates"""
import collections
import os

import shapes
import torch
from syok3d import scoring

CASES = int(os.environ.get("SYOK_CASES", "6"))


def play(family, start, n):
    won, lost, front = 0, collections.Counter(), []
    for seed in range(start, start + n):
        c = shapes.case(family, seed)
        photo = {"front": scoring.Photo(c["rgb"], c["mask"])}
        res = [scoring.judge(*shapes.tensor(v, f), photo) for v, f, _ in c["candidates"]]
        best = scoring.rank(res)[0]
        won += best == c["good"]
        if best != c["good"]:
            lost[str(c["kinds"][best])] += 1
        r, q = res[c["good"]], c["candidates"][c["good"]][2]
        if r["turn_sure"]:                                  # true answer: undo the object's own turn, then turn the photo's side to the front
            front.append(r["turn"] == (-q - 90 * scoring.quadrant(c["cam"][0])) % 360)
    print(f"\n{family}: the right try won {won} of {n} (guessing: {n / 4:.0f}); lost to {dict(lost)}; "
          f"front side right in {sum(front)} of {len(front)} sure answers")
    return won / n, front


def test_the_right_try_wins_on_unseen_objects():
    a, _ = play("things", shapes.HELD_OUT, CASES)
    b, _ = play("figures", shapes.HELD_OUT, CASES)
    assert a >= 0.75 and b >= 0.75                          # guessing gives 0.25


def test_a_sheet_beats_a_single_photo_for_faults_at_the_back():
    from syok3d import raster
    parts, r = shapes.make("figures", 5001)
    v, f = shapes.join(parts)
    vt, ft = shapes.tensor(v, f)
    photos = {}
    for name, az in scoring.SHEET_AZIMUTH.items():
        rgb, m = raster.render(vt, ft, az, 0, scoring.SHEET_FOV, size=300)
        photos[name] = scoring.Photo(rgb, m.float())
    good = scoring.judge(vt, ft, photos)
    turned = scoring.judge(vt @ torch.tensor(shapes.turn(1, 90), dtype=torch.float32).T, ft, photos)
    assert good["outline"] > .97 and good["turn"] == 0 and good["score"] > turned["score"] + .1


def test_empty_and_broken_meshes_score_zero():
    c = shapes.case("things", 5002)
    p = {"front": scoring.Photo(c["rgb"], c["mask"])}
    v, f = shapes.tensor(*c["candidates"][0][:2])
    assert scoring.judge(v, f[:0], p)["score"] == 0
    v[0] = float("nan")
    assert scoring.judge(v, f, p)["score"] == 0


def test_rank_is_stable():
    assert scoring.rank([{"score": .2}, {"score": .9}, {"score": .9}, {"score": .1}]) == [1, 2, 0, 3]
