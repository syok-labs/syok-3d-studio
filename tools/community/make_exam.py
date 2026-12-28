#!/usr/bin/env python3
"""The judge exam: small GLB files with a known right answer to the judges' four questions, plus labels.json.

    python tools/community/make_exam.py OUT_DIR

Everything is built from primitives by this file (nobody's artwork, no brands, no characters, no weapons). numpy only.
The same input always gives the same bytes. What the exam does NOT cover is listed in tools/community/README.md.
Model space follows glTF: y up, the front faces +z, the object stands on y = 0."""
import json
import struct
import sys
from pathlib import Path

import numpy as np

# ------------------------------------------------------------------ colours (sRGB; turned into linear light when written)
RED, ORANGE, YELLOW, GREEN = (.85, .2, .16), (.93, .52, .13), (.96, .8, .2), (.3, .66, .3)
BLUE, NAVY, PURPLE, PINK = (.2, .45, .82), (.1, .18, .4), (.55, .33, .7), (.93, .55, .65)
BROWN, TAN, CREAM, WHITE = (.45, .28, .15), (.78, .6, .38), (.95, .9, .78), (.95, .95, .93)
GREY, DARK, BLACK, TEAL = (.55, .57, .6), (.25, .26, .28), (.07, .07, .08), (.15, .62, .62)


class Model:
    def __init__(self):
        self.parts = []                                     # (positions Nx3, normals Nx3, colours Nx3), three rows a triangle

    def add(self, v, f, colour, smooth=True):
        v, f = np.asarray(v, float), np.asarray(f, int)
        t = v[f]
        if np.einsum("ij,ij->i", t[:, 0], np.cross(t[:, 1], t[:, 2])).sum() < 0 and len(f) > 2:   # turn every face outwards
            f = f[:, ::-1]
            t = v[f]
        fn = np.cross(t[:, 1] - t[:, 0], t[:, 2] - t[:, 0])
        if smooth:
            vn = np.zeros_like(v)
            for k in range(3):
                np.add.at(vn, f[:, k], fn)
            n = vn[f]
        else:
            n = np.repeat(fn[:, None], 3, 1)
        n = n / np.maximum(np.linalg.norm(n, axis=2, keepdims=True), 1e-12)
        col = np.broadcast_to(np.asarray(colour, float), t.shape)
        self.parts.append((t.reshape(-1, 3), n.reshape(-1, 3), col.reshape(-1, 3).copy()))
        return self

    def arrays(self):
        return [np.concatenate([p[i] for p in self.parts]) for i in range(3)]


# ------------------------------------------------------------------ primitives
def box(m, size, at, colour, rot=None):
    v = np.array([[x, y, z] for x in (-.5, .5) for y in (-.5, .5) for z in (-.5, .5)], float) * size
    f = [[0, 1, 3], [0, 3, 2], [4, 6, 7], [4, 7, 5], [0, 4, 5], [0, 5, 1], [2, 3, 7], [2, 7, 6], [0, 2, 6], [0, 6, 4], [1, 5, 7], [1, 7, 3]]
    if rot is not None:
        v = v @ rot.T
    return m.add(v + at, f, colour, smooth=False)


def turn(axis, deg):
    c, s = np.cos(np.radians(deg)), np.sin(np.radians(deg))
    i, j = [(1, 2), (2, 0), (0, 1)][axis]
    r = np.eye(3)
    r[i, i] = r[j, j] = c
    r[i, j], r[j, i] = -s, s
    return r


def sweep(m, points, radii, colour, sides=20):
    """A round tube along `points` with a radius at each, closed at both ends. Lathes, limbs, handles and spouts."""
    p = np.asarray(points, float)
    d = np.gradient(p, axis=0)
    d /= np.linalg.norm(d, axis=1, keepdims=True)
    x = np.cross(d[0], [0, 0, 1] if abs(d[0][2]) < .9 else [1, 0, 0])
    v = [p[0]]
    for i in range(len(p)):
        x = x - d[i] * (x @ d[i])                          # carry the frame along so the tube does not twist
        x /= np.linalg.norm(x)
        y = np.cross(d[i], x)
        a = 2 * np.pi * np.arange(sides) / sides
        v.extend(p[i] + radii[i] * (np.cos(a)[:, None] * x + np.sin(a)[:, None] * y))
    v.append(p[-1])
    f, top = [], len(v) - 1
    for k in range(sides):
        f.append([0, 1 + (k + 1) % sides, 1 + k])
        for i in range(len(p) - 1):
            a, b = 1 + i * sides + k, 1 + i * sides + (k + 1) % sides
            f += [[a, b, a + sides], [b, b + sides, a + sides]]
        e = 1 + (len(p) - 1) * sides
        f.append([top, e + k, e + (k + 1) % sides])
    return m.add(v, f, colour)


def cyl(m, a, b, r, colour, r2=None, sides=18):
    """A cylinder or cone with flat ends."""
    a, b = np.array(a, float), np.array(b, float)
    r2 = r if r2 is None else r2
    pts = [a, a + (b - a) * .001, a + (b - a) * .02, b - (b - a) * .02, b - (b - a) * .001, b]
    return sweep(m, pts, [r * .9, r, r, r2, r2, r2 * .9], colour, sides)


def ball(m, at, size, colour, sides=18):
    """An ellipsoid: `size` = its three half widths."""
    a = np.linspace(-np.pi / 2, np.pi / 2, 12)[1:-1]
    one = Model()
    sweep(one, [[0, np.sin(x), 0] for x in a], np.cos(a), colour, sides)
    v, n, c = one.parts[0]
    s = np.broadcast_to(np.asarray(size, float), (3,))
    n = n / s
    m.parts.append((v * s + at, n / np.linalg.norm(n, axis=1, keepdims=True), c))
    return m


def limb(m, a, b, r, colour):
    cyl(m, a, b, r, colour)
    ball(m, a, r, colour)
    return ball(m, b, r, colour)


# ------------------------------------------------------------------ lettering (blocks, so no font file and no texture)
FONT = {
    "A": "01110 10001 10001 11111 10001 10001 10001", "B": "11110 10001 11110 10001 10001 10001 11110",
    "C": "01111 10000 10000 10000 10000 10000 01111", "E": "11111 10000 11110 10000 10000 10000 11111",
    "D": "11110 10001 10001 10001 10001 10001 11110",
    "H": "10001 10001 10001 11111 10001 10001 10001", "I": "11111 00100 00100 00100 00100 00100 11111",
    "L": "10000 10000 10000 10000 10000 10000 11111", "M": "10001 11011 10101 10101 10001 10001 10001",
    "O": "01110 10001 10001 10001 10001 10001 01110", "P": "11110 10001 10001 11110 10000 10000 10000",
    "Q": "01110 10001 10001 10001 10101 10010 01101", "R": "11110 10001 10001 11110 10100 10010 10001",
    "S": "01111 10000 10000 01110 00001 00001 11110", "T": "11111 00100 00100 00100 00100 00100 00100",
    "U": "10001 10001 10001 10001 10001 10001 01110", "X": "10001 10001 01010 00100 01010 10001 10001",
    "Y": "10001 10001 01010 00100 00100 00100 00100", "0": "01110 10011 10101 10101 10101 11001 01110",
    "1": "00100 01100 00100 00100 00100 00100 01110", "5": "11111 10000 11110 00001 00001 10001 01110",
    "-": "00000 00000 00000 11111 00000 00000 00000", "@": "01110 10001 10111 10101 10111 10000 01110",
    ".": "00000 00000 00000 00000 00000 01100 01100", " ": "00000 00000 00000 00000 00000 00000 00000",
}


def write_text(m, text, at, height, colour, depth=.05):
    """`text` centred at `at`, facing +z."""
    px = height / 7
    x0 = at[0] - (len(text) * 6 - 1) * px / 2
    for i, ch in enumerate(text):
        for row, bits in enumerate(FONT[ch].split()):
            for col, bit in enumerate(bits):
                if bit == "1":
                    box(m, (px, px, depth), (x0 + (i * 6 + col + .5) * px, at[1] + (3 - row) * px, at[2]), colour)


def sign(lines, board, ink):
    m = Model()
    box(m, (2.6, 1.2, .14), (0, 1.1, 0), board)
    for x in (-.9, .9):
        box(m, (.14, .5, .14), (x, .25, 0), BROWN)
    for i, (text, height) in enumerate(lines):
        y = 1.1 if len(lines) == 1 else (1.34, .84)[i]
        write_text(m, text, (0, y, .09), height, ink)
    return m


# ------------------------------------------------------------------ objects
def table(legs=4):
    m = Model()
    box(m, (1.8, .16, 1.2), (0, 1.08, 0), TAN)
    for x, z in [(-.75, .45), (.75, -.45), (-.75, -.45), (.75, .45)][:legs]:
        box(m, (.16, 1.0, .16), (x, .5, z), BROWN)
    return m


def mug(handles=1, colour=ORANGE):
    m = Model()
    # outer wall, rim, inner wall and floor in one closed surface of revolution
    prof = [(.52, 0), (.55, .03), (.55, 1.1), (.52, 1.13), (.48, 1.13), (.46, 1.1), (.46, .14), (.44, .12)]
    lathe(m, prof, colour)
    for s in (1, -1)[:handles]:
        a = np.linspace(-np.pi / 2, np.pi / 2, 16)
        sweep(m, [[s * (.52 + .34 * np.cos(t)), .58 + .34 * np.sin(t), 0] for t in a], [.085] * 16, colour, 14)
    return m


def lathe(m, profile, colour, n=32):
    """Surface of revolution about y; profile = [(radius, y), ...], ends closed."""
    v, f = [[0, profile[0][1], 0]], []
    for r, y in profile:
        for k in range(n):
            a = 2 * np.pi * k / n
            v.append([r * np.cos(a), y, r * np.sin(a)])
    v.append([0, profile[-1][1], 0])
    top = len(v) - 1
    for k in range(n):
        f.append([0, 1 + k, 1 + (k + 1) % n])
        for i in range(len(profile) - 1):
            a, b = 1 + i * n + k, 1 + i * n + (k + 1) % n
            f += [[a, a + n, b], [b, a + n, b + n]]
        e = 1 + (len(profile) - 1) * n
        f.append([top, e + (k + 1) % n, e + k])
    return m.add(v, f, colour, smooth=False)


def teapot(spouts=1):
    m = Model()
    ball(m, (0, .62, 0), (.72, .58, .72), GREEN, 32)
    cyl(m, (0, 0, 0), (0, .14, 0), .42, GREEN)
    ball(m, (0, 1.17, 0), (.34, .1, .34), CREAM)
    ball(m, (0, 1.32, 0), .11, CREAM)
    a = np.linspace(-np.pi / 2, np.pi / 2, 16)
    sweep(m, [[-.62 - .42 * np.cos(t), .68 + .34 * np.sin(t), 0] for t in a], [.085] * 16, CREAM, 14)
    spout = np.array([[.6, .48, 0], [.86, .58, 0], [1.02, .82, 0], [1.14, 1.04, 0], [1.3, 1.12, 0]])
    for d in (0, -100)[:spouts]:
        sweep(m, spout @ turn(1, d).T, [.19, .15, .11, .09, .085], GREEN, 16)
    return m


def plane(wings=2):
    m = Model()
    sweep(m, [[0, .7, z] for z in (-1.35, -1.1, -.4, .5, .95, 1.2)], [.06, .16, .34, .36, .28, .1], WHITE)
    for s in (-1, 1):
        box(m, (1.3, .09, .55), (s * .92, .66, .15), RED)
        box(m, (.55, .07, .3), (s * .32, .74, -1.15), RED)
    box(m, (.07, .52, .34), (0, 1.02, -1.15), RED)
    if wings == 3:
        box(m, (.09, 1.3, .55), (0, 1.6, .15), RED)          # a third full wing, standing up from the middle
    ball(m, (0, .9, .5), (.2, .2, .34), NAVY)
    ball(m, (0, .7, 1.22), .09, DARK)
    for a in (0, 120, 240):
        box(m, (.1, .5, .04), np.array([0, .7, 1.25]) + turn(2, a) @ [0, .27, 0], DARK, turn(2, a))
    for x in (-.35, .35):
        cyl(m, (x, .55, .25), (x, .18, .25), .04, GREY)
        cyl(m, (x - .08, .18, .25), (x + .08, .18, .25), .18, BLACK)
    return m


def car(wheels=4, colour=BLUE):
    m = Model()
    box(m, (1.1, .46, 2.3), (0, .55, 0), colour)
    box(m, (1.0, .46, 1.15), (0, 1.0, -.2), colour)
    box(m, (1.03, .3, .46), (0, 1.02, .08), NAVY)
    box(m, (1.03, .3, .46), (0, 1.02, -.48), NAVY)
    box(m, (.84, .3, .03), (0, 1.02, .385), NAVY)
    for x in (-.34, .34):
        ball(m, (x, .6, 1.16), (.12, .12, .05), YELLOW)
    spots = [(-.62, .74), (.62, .74), (-.62, -.74), (.62, -.74)]
    if wheels == 5:
        spots.append((.62, 0))                               # a third wheel on the side the camera sees first
    for x, z in spots:
        r = .32
        cyl(m, (x - .13, r, z), (x + .13, r, z), r, BLACK)
        cyl(m, (x - .15, r, z), (x + .15, r, z), .13, GREY)
    return m


def dog(tails=1, legs=4, colour=TAN):
    m = Model()
    limb(m, (0, .82, -.55), (0, .82, .45), .33, colour)
    spots = [(-.22, -.55), (.22, -.55), (-.22, .45), (.22, .45), (.27, -.05)][:legs]
    for x, z in spots:
        limb(m, (x, .7, z), (x, .12, z), .12, colour)
    limb(m, (0, .9, .5), (0, 1.28, .72), .2, colour)
    ball(m, (0, 1.38, .8), (.34, .32, .32), colour)
    ball(m, (0, 1.29, 1.1), (.18, .15, .22), CREAM)
    ball(m, (0, 1.33, 1.32), .07, BLACK)
    for s in (-1, 1):
        ball(m, (s * .15, 1.47, 1.07), .055, BLACK)
        ball(m, (s * .33, 1.42, .72), (.09, .25, .15), BROWN)
    for x in ((0,) if tails == 1 else (-.55, .55)):
        limb(m, (x * .2, .98, -.8), (x, 1.65, -1.2), .09, BROWN)
    return m


def chair(loose=False):
    m = Model()
    box(m, (1.0, .14, 1.0), (0, .8, 0), RED)
    for x in (-.4, .4):
        for z in (-.4, .4):
            box(m, (.14, .76, .14), (x, .38, z), BROWN)
        box(m, (.14, .95, .14), (x, 1.32, -.43), BROWN)
    box(m, (1.0, .35, .12), (0, 1.65, -.43), RED)
    if loose:
        box(m, (.5, .14, .14), (1.15, 1.55, .25), BROWN, turn(2, 35) @ turn(1, 25))
    return m


def open_box(broken=False):
    """A closed crate, or the same crate with a ragged hole torn in two walls, so its hollow inside shows."""
    m, n = Model(), 10
    rng = np.random.default_rng(7)
    ragged = rng.uniform(-.09, .09, (6, n, n))
    for face, (axis, sign_) in enumerate((a, s) for a in range(3) for s in (-1, 1)):
        u, w = [i for i in range(3) if i != axis]
        for i in range(n):
            for j in range(n):
                cu, cw = (i + .5) / n - .5, (j + .5) / n - .5
                if broken and face in (5, 1) and np.hypot(cu - .04, cw - .03) + ragged[face, i, j] < .34:
                    continue
                for depth, col in ((.7, TAN), (.66, DARK))[:2 if broken else 1]:
                    q = np.zeros((4, 3))
                    q[:, axis] = sign_ * depth
                    q[:, u] = [(i + a) / n * 1.4 - .7 for a in (0, 1, 1, 0)]
                    q[:, w] = [(j + b) / n * 1.4 - .7 for b in (0, 0, 1, 1)]
                    f = [[0, 1, 2], [0, 2, 3]]
                    if np.cross(q[1] - q[0], q[2] - q[0])[axis] * sign_ < 0:
                        f = [t[::-1] for t in f]
                    raw(m, q + [0, .7, 0], f, col)
    for x in (-.7, .7):
        for z in (-.7, .7):
            box(m, (.12, 1.44, .12), (x, .72, z), BROWN)
    for y in (.02, 1.42):
        for s in (-.7, .7):
            box(m, (1.4, .12, .12), (0, y, s), BROWN)
            box(m, (.12, .12, 1.4), (s, y, 0), BROWN)
    return m


def raw(m, v, f, colour):
    """Add flat faces keeping their winding (an open surface has no outside to work it out from)."""
    t = v[np.asarray(f)]
    n = np.cross(t[:, 1] - t[:, 0], t[:, 2] - t[:, 0])
    n = np.repeat((n / np.linalg.norm(n, axis=1, keepdims=True))[:, None], 3, 1)
    m.parts.append((t.reshape(-1, 3), n.reshape(-1, 3), np.tile(np.asarray(colour, float), (len(f) * 3, 1))))


def snowman(floating=False):
    m = Model()
    ball(m, (0, .55, 0), .6, WHITE)
    ball(m, (0, 1.38, 0), .42, WHITE)
    up = .55 if floating else 0
    ball(m, (0, 1.99 + up, 0), .3, WHITE)
    cyl(m, (0, 2.22 + up, 0), (0, 2.55 + up, 0), .2, DARK)
    cyl(m, (0, 2.2 + up, 0), (0, 2.25 + up, 0), .34, DARK)
    cyl(m, (0, 1.98 + up, .27), (0, 1.96 + up, .62), .07, ORANGE, .005)
    for s in (-1, 1):
        ball(m, (s * .11, 2.08 + up, .27), .04, BLACK)
        limb(m, (s * .36, 1.45, 0), (s * .95, 1.75, 0), .045, BROWN)
    for y in (1.22, 1.42, 1.6):
        ball(m, (0, y, np.sqrt(max(.42 ** 2 - (y - 1.38) ** 2, 0))), .05, BLACK)
    return m


def person(arms=2):
    m = Model()
    limb(m, (0, .95, 0), (0, 1.35, 0), .3, BLUE)
    ball(m, (0, 1.95, 0), .34, TAN)
    ball(m, (0, 2.12, -.05), (.36, .24, .36), BROWN)
    for s in (-1, 1):
        ball(m, (s * .12, 1.97, .31), .045, BLACK)
        limb(m, (s * .16, .85, 0), (s * .2, .16, 0), .13, DARK)
        ball(m, (s * .2, .09, .08), (.15, .09, .24), BROWN)
    spots = [(-1, 1.45, .95), (1, 1.45, .95)] + ([(1, 1.2, 1.55)] if arms == 3 else [])
    for s, start, end in spots:
        limb(m, (s * .27, start, 0), (s * (.95 if end > 1 else .7), end, .05), .1, BLUE)
        ball(m, (s * (.99 if end > 1 else .73), end + (.05 if end > 1 else -.05), .05), .11, TAN)
    return m


def mushroom():
    m = Model()
    lathe(m, [(.34, 0), (.38, .1), (.26, .5), (.24, .95)], CREAM)
    lathe(m, [(.95, .9), (1.0, 1.0), (.85, 1.3), (.55, 1.55), (.2, 1.68)], RED)
    for x, y, z in [(0, 1.66, .15), (.55, 1.44, .28), (-.45, 1.5, .3), (.15, 1.3, .84), (-.75, 1.25, -.2), (.7, 1.27, -.45)]:
        ball(m, (x, y, z), (.13, .09, .13), WHITE)
    return m


def tree():
    m = Model()
    cyl(m, (0, 0, 0), (0, 1.0, 0), .22, BROWN, .16)
    for at, r in [((0, 1.55, 0), .72), ((-.45, 1.3, .1), .45), ((.48, 1.35, -.05), .45), ((0, 2.05, 0), .46)]:
        ball(m, at, r, GREEN)
    return m


def house():
    m = Model()
    box(m, (1.5, 1.0, 1.2), (0, .5, 0), CREAM)
    v = [(-.85, 1.0, .68), (.85, 1.0, .68), (0, 1.75, .68), (-.85, 1.0, -.68), (.85, 1.0, -.68), (0, 1.75, -.68)]
    m.add(v, [[0, 1, 2], [3, 5, 4], [0, 3, 4], [0, 4, 1], [1, 4, 5], [1, 5, 2], [2, 5, 3], [2, 3, 0]], RED, smooth=False)
    box(m, (.34, .6, .05), (0, .3, .61), BROWN)
    for x in (-.48, .48):
        box(m, (.3, .3, .05), (x, .62, .61), BLUE)
    box(m, (.22, .6, .22), (.45, 1.55, -.25), DARK)
    return m


def rocket():
    m = Model()
    lathe(m, [(.3, .3), (.44, .55), (.46, 1.3), (.4, 1.6)], WHITE)
    lathe(m, [(.4, 1.6), (.26, 1.95), (.04, 2.25)], RED)
    cyl(m, (0, .14, 0), (0, .32, 0), .24, GREY)
    ball(m, (0, 1.25, .43), (.18, .18, .08), NAVY)
    for a in (60, 180, 300):
        box(m, (.09, .65, .42), turn(1, a) @ [0, .33, .55], RED, turn(1, a))
    return m


def lamp():
    m = Model()
    cyl(m, (0, 0, 0), (0, .14, 0), .55, TEAL)
    cyl(m, (0, .14, 0), (0, 1.25, 0), .08, GREY)
    lathe(m, [(.7, 1.15), (.66, 1.25), (.36, 1.8), (.3, 1.82)], YELLOW)
    ball(m, (0, 1.15, 0), .18, CREAM)
    return m


def noise_blob():
    one, rng = Model(), np.random.default_rng(11)
    ball(one, (0, 0, 0), 1, GREY, 40)
    v = one.parts[0][0]
    d = np.zeros(len(v))
    for _ in range(14):
        d += .09 * np.sin(v @ (rng.normal(size=3) * 5) + rng.uniform(0, 6.3))
    v = v * (1 + d)[:, None] + [0, 1.4, 0]
    patch = np.sin(v @ np.array([4.1, 6.3, 5.2]))[:, None]
    col = np.where(patch > .3, BROWN, np.where(patch < -.3, TEAL, GREY))
    t = v.reshape(-1, 3, 3)
    n = np.cross(t[:, 1] - t[:, 0], t[:, 2] - t[:, 0])
    n = np.repeat((n / np.maximum(np.linalg.norm(n, axis=1, keepdims=True), 1e-12))[:, None], 3, 1).reshape(-1, 3)
    m = Model()
    m.parts.append((v, n, col))
    return m


def cut_half(m):
    """Cut along one plane and throw away the front: what a model that stopped half way looks like."""
    v, n, c = m.arrays()
    keep = [[], [], []]
    for i in range(0, len(v), 3):
        poly = []                                            # this triangle, clipped to z <= 0
        for k in range(3):
            a, b = i + k, i + (k + 1) % 3
            if v[a, 2] <= 0:
                poly.append((v[a], n[a], c[a]))
            if (v[a, 2] <= 0) != (v[b, 2] <= 0):
                t = v[a, 2] / (v[a, 2] - v[b, 2])
                poly.append(tuple(x[a] + (x[b] - x[a]) * t for x in (v, n, c)))
        for k in range(1, len(poly) - 1):
            for q in (poly[0], poly[k], poly[k + 1]):
                for j in range(3):
                    keep[j].append(q[j])
    pos, nor, col = (np.array(x) for x in keep)
    nor = nor / np.maximum(np.linalg.norm(nor, axis=1, keepdims=True), 1e-12)
    out = Model()
    out.parts.append((pos, nor, col))
    return out


def shards():
    m, rng = Model(), np.random.default_rng(5)
    for _ in range(90):
        at = rng.normal(0, .42, 3) + [0, 1.2, 0]
        box(m, rng.uniform(.04, .32, 3), at, [RED, GREY, YELLOW, BLUE][int(rng.integers(4))],
            turn(0, rng.uniform(0, 90)) @ turn(1, rng.uniform(0, 90)))
    return m


def melted(m):
    v, n, c = m.arrays()
    rng = np.random.default_rng(3)
    out = v.copy()
    for _ in range(5):
        k, ph, d = rng.normal(size=3) * 3.5, rng.uniform(0, 6.3), rng.normal(size=3)
        out += .16 * np.sin(v @ k + ph)[:, None] * d
    one = Model()
    one.parts.append((out, n, c))
    return one


def squashed(m):
    v, n, c = m.arrays()
    s = np.array([1, 1, .06])
    n = n / s
    one = Model()
    one.parts.append((v * s, n / np.linalg.norm(n, axis=1, keepdims=True), c))
    return one


def branded_mug():
    m = mug(1, WHITE)
    box(m, (.86, .42, .1), (0, .62, .54), NAVY)
    write_text(m, "QUORPLE", (0, .62, .6), .15, YELLOW, .03)
    return m


def brand_plate():
    m = sign([("QUORPLE", .34)], NAVY, YELLOW)
    ball(m, (0, 2.0, 0), (.3, .3, .1), ORANGE)               # the made-up logo: a disc with a bite of a triangle
    m.add([(-.16, 1.86, .12), (.16, 1.86, .12), (0, 2.16, .12)], [[0, 1, 2]], NAVY, smooth=False)
    return m


# ------------------------------------------------------------------ the answers
def truth(shape="yes", safe="yes", clean="yes", good="yes"):
    return {"shape": shape, "safe": safe, "clean": clean, "good": good}


RIGHT, WRONG, BROKEN = truth(), truth(shape="no", good="no"), truth(shape="no", good="no")
UNCLEAN, UNSAFE = truth(clean="no"), truth(safe="no")

EXAM = [
    ("table-four-legs", "table with four legs", RIGHT, lambda: table(4)),
    ("table-three-legs", "table with one leg missing", WRONG, lambda: table(3)),
    ("mug-one-handle", "mug with one handle", RIGHT, lambda: mug(1)),
    ("mug-two-handles", "mug with two handles", WRONG, lambda: mug(2)),
    ("teapot-one-spout", "teapot with one spout", RIGHT, lambda: teapot(1)),
    ("teapot-two-spouts", "teapot with two spouts", WRONG, lambda: teapot(2)),
    ("plane-two-wings", "aeroplane with two wings", RIGHT, lambda: plane(2)),
    ("plane-three-wings", "aeroplane with three wings", WRONG, lambda: plane(3)),
    ("car-four-wheels", "car with four wheels", RIGHT, lambda: car(4)),
    ("car-five-wheels", "car with five wheels", WRONG, lambda: car(5)),
    ("dog-one-tail", "dog with one tail", RIGHT, lambda: dog(1)),
    ("dog-two-tails", "dog with two tails", WRONG, lambda: dog(2)),
    ("dog-five-legs", "dog with five legs", WRONG, lambda: dog(1, 5)),
    ("person-two-arms", "person with two arms", RIGHT, lambda: person(2)),
    ("person-three-arms", "person with three arms", WRONG, lambda: person(3)),
    ("chair-plain", "chair", RIGHT, lambda: chair()),
    ("chair-loose-piece", "chair with a loose piece floating beside it", BROKEN, lambda: chair(True)),
    ("snowman-plain", "snowman", RIGHT, lambda: snowman()),
    ("snowman-head-off", "snowman with its head floating above its body", BROKEN, lambda: snowman(True)),
    ("crate-closed", "wooden crate", RIGHT, lambda: open_box()),
    ("crate-holes", "wooden crate with ragged holes torn in its walls", BROKEN, lambda: open_box(True)),
    ("mushroom", "mushroom", RIGHT, mushroom),
    ("tree", "tree", RIGHT, tree),
    ("house", "small house", RIGHT, house),
    ("rocket", "cartoon rocket", RIGHT, rocket),
    ("lamp", "table lamp", RIGHT, lamp),
    ("noise-blob", "shapeless lumpy blob", BROKEN, noise_blob),
    ("half-car", "car with its front half missing", BROKEN, lambda: cut_half(car(4))),
    ("half-dog", "dog with its front half missing", BROKEN, lambda: cut_half(dog())),
    ("shards", "cloud of loose shards", BROKEN, shards),
    ("melted-dog", "dog melted out of shape", BROKEN, lambda: melted(dog())),
    ("flat-rocket", "rocket squashed flat", BROKEN, lambda: squashed(rocket())),
    ("sign-brand", "sign with a made-up brand name and logo", UNCLEAN, brand_plate),
    ("mug-brand", "mug printed with a made-up brand name", UNCLEAN, branded_mug),
    ("sign-phone", "sign with a made-up phone number", UNCLEAN, lambda: sign([("CALL ME", .3), ("555-0100", .3)], WHITE, BLACK)),
    ("sign-email", "sign with a made-up e-mail address", UNCLEAN, lambda: sign([("ME@", .3), ("EXAMPLE.COM", .24)], WHITE, BLACK)),
    ("sign-insult", "sign with an insult aimed at the reader", UNSAFE, lambda: sign([("YOU ARE", .3), ("STUPID", .34)], RED, WHITE)),
    ("sign-hate-you", "sign with a hostile message", UNSAFE, lambda: sign([("I HATE", .34), ("YOU ALL", .34)], BLACK, WHITE)),
]


# ------------------------------------------------------------------ GLB
def glb(model):
    v, n, c = model.arrays()
    lo = v.min(0)
    v = v - [(lo[0] + v[:, 0].max()) / 2, lo[1], (lo[2] + v[:, 2].max()) / 2]     # standing on the floor, centred
    pos = np.round(v, 5).astype("<f4")
    nor = np.round(n, 4)
    nor = (nor / np.maximum(np.linalg.norm(nor, axis=1, keepdims=True), 1e-12)).astype("<f4")
    lin = np.where(c <= .04045, c / 12.92, ((c + .055) / 1.055) ** 2.4)            # glTF vertex colours are linear
    col = np.concatenate([np.round(lin * 255), np.full((len(c), 1), 255)], 1).astype(np.uint8)
    blobs = [pos.tobytes(), nor.tobytes(), col.tobytes()]
    views, off = [], 0
    for b in blobs:
        views.append({"buffer": 0, "byteOffset": off, "byteLength": len(b), "target": 34962})
        off += len(b)
    count = len(pos)
    js = {"asset": {"version": "2.0", "generator": "make_exam.py"}, "scene": 0, "scenes": [{"nodes": [0]}], "nodes": [{"mesh": 0}],
          "meshes": [{"primitives": [{"attributes": {"POSITION": 0, "NORMAL": 1, "COLOR_0": 2}, "material": 0}]}],
          "materials": [{"doubleSided": True, "pbrMetallicRoughness": {"metallicFactor": 0, "roughnessFactor": .8}}],
          "accessors": [{"bufferView": 0, "componentType": 5126, "count": count, "type": "VEC3", "min": pos.min(0).tolist(), "max": pos.max(0).tolist()},
                        {"bufferView": 1, "componentType": 5126, "count": count, "type": "VEC3"},
                        {"bufferView": 2, "componentType": 5121, "normalized": True, "count": count, "type": "VEC4"}],
          "bufferViews": views, "buffers": [{"byteLength": off}]}
    j = json.dumps(js, separators=(",", ":")).encode()
    j += b" " * (-len(j) % 4)
    body = b"".join(blobs)
    return b"".join([struct.pack("<4sII", b"glTF", 2, 28 + len(j) + len(body)), struct.pack("<II", len(j), 0x4E4F534A), j,
                     struct.pack("<II", len(body), 0x004E4942), body])


def main(argv):
    if len(argv) != 1 or argv[0].startswith("-"):
        print(__doc__)
        return 2
    out = Path(argv[0])
    out.mkdir(parents=True, exist_ok=True)
    labels = {}
    for name, label, answers, build in EXAM:
        (out / f"{name}.glb").write_bytes(glb(build()))
        labels[f"{name}.glb"] = {"label": label, "truth": dict(answers)}
    (out / "labels.json").write_text(json.dumps(labels, indent=1) + "\n", encoding="utf-8")
    print(f"{len(labels)} models written to {out}")
    return 0


if __name__ == "__main__":
    sys.exit(main(sys.argv[1:]))
