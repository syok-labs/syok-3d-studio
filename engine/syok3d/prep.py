"""Clean input: read a picture safely, find the subject, crop and centre it, and warn about photos that will not work well."""
import io

import numpy as np
from PIL import Image, ImageOps, UnidentifiedImageError
from scipy import ndimage

MAX_BYTES = 20 * 1024 * 1024
MAX_PIXELS = 40_000_000
MIN_SIDE = 128
WORK = 2048                                   # longest side kept
OUT = 1024                                    # what the image encoder is given
FORMATS = ("PNG", "JPEG", "WEBP")
PAD = {"photo": 1.0, "sheet": 1.1}            # TRELLIS.2 wants the subject edge to edge, Pixal3D wants a 1.1 margin


class PictureError(ValueError):
    """A problem with a picture that the person can fix."""


def read_picture(data, name="photo"):
    """Bytes -> RGBA picture, upright, metadata gone. The type is decided by the content, never by the file name."""
    if not data:
        raise PictureError(f"The {name} picture is empty.")
    if len(data) > MAX_BYTES:
        raise PictureError(f"The {name} picture is larger than {MAX_BYTES // 2 ** 20} MB.")
    try:
        im = Image.open(io.BytesIO(data), formats=FORMATS)
        if im.width * im.height > MAX_PIXELS:
            raise PictureError(f"The {name} picture has more than {MAX_PIXELS // 10 ** 6} million pixels.")
        if min(im.size) < MIN_SIDE:
            raise PictureError(f"The {name} picture is too small: at least {MIN_SIDE} x {MIN_SIDE} pixels.")
        im.seek(0)
        im.load()
        im = ImageOps.exif_transpose(im).convert("RGBA")
    except PictureError:
        raise
    except (UnidentifiedImageError, OSError, SyntaxError, ValueError, Image.DecompressionBombError):
        raise PictureError(f"The {name} picture could not be read. Use a PNG, JPG or WebP file.") from None
    if max(im.size) > WORK:
        im.thumbnail((WORK, WORK), Image.LANCZOS)
    return Image.fromarray(np.asarray(im))                        # a fresh image: no metadata, colour profile or comments


def own_mask(im):
    """The picture's own transparency as a mask, when it really cuts out a subject; otherwise None."""
    a = np.asarray(im)[..., 3].astype(np.float32) / 255
    clear = float((a < 0.05).mean())
    return a if 0.02 < clear < 0.995 else None


def clean_mask(mask):
    """Drop specks -> (mask, how many separate big things there are)."""
    solid = mask > 0.5
    lab, n = ndimage.label(solid, np.ones((3, 3)))
    if n == 0:
        return mask * 0, 0
    size = np.bincount(lab.ravel())[1:]
    big = size >= 0.02 * size.max()
    near = ndimage.binary_dilation(np.r_[False, big][lab], iterations=3)
    # touching in the photo or not, two things of a similar size are usually two objects
    return np.where(near, mask, 0).astype(np.float32), int((size >= 0.25 * size.max()).sum())


def box(mask):
    ys, xs = np.nonzero(mask > 0.5)
    return int(ys.min()), int(ys.max()) + 1, int(xs.min()), int(xs.max()) + 1


def sharpness(rgb, mask):
    """How crisp the subject is: the 95th percentile of the edge strength inside it at a fixed size, over its contrast."""
    y0, y1, x0, x1 = box(mask)
    cut = Image.fromarray((rgb[y0:y1, x0:x1].mean(-1) * 255).astype(np.uint8))
    k = 512 / max(cut.size)
    g = np.asarray(cut.resize((max(8, round(cut.width * k)), max(8, round(cut.height * k))), Image.LANCZOS), np.float32) / 255
    m = np.asarray(Image.fromarray(((mask[y0:y1, x0:x1] > 0.5) * 255).astype(np.uint8)).resize(g.shape[::-1])) > 127
    m = ndimage.binary_erosion(m, iterations=6)
    if m.sum() < 400:
        return None
    lap = np.abs(ndimage.laplace(ndimage.gaussian_filter(g, 0.7)))
    spread = float(np.percentile(g[m], 97) - np.percentile(g[m], 3))
    return None if spread < 0.06 else float(np.percentile(lap[m], 95)) / spread


BLUR_LIMIT = 0.035                            # 60 sharp example pictures: 0.106 or more; blurred by 3 of 512 pixels: 0.031 or less


def look(im, mask, name="photo"):
    """Warnings in plain words for one picture."""
    h, w = mask.shape
    name = "photo" if name == "photo" else f"{name} picture"
    m, things = clean_mask(mask)
    if not (m > 0.5).any() or (m > 0.5).mean() < 0.002:
        raise PictureError(f"No clear subject was found in the {name}. Use a photo with one object on a plain background.")
    y0, y1, x0, x1 = box(m)
    warn = []
    solid = m > 0.5
    edge = max(2, round(0.004 * max(h, w)))
    for side, line, n in (("top", solid[:edge], w), ("bottom", solid[-edge:], w), ("left", solid[:, :edge], h), ("right", solid[:, -edge:], h)):
        touch = line.any(0 if side in ("top", "bottom") else 1).sum() / n
        if touch > 0.04:
            warn.append(f"The subject looks cut off at the {side} edge of the {name}. The missing part will be made up.")
    if things > 1:
        warn.append(f"The {name} seems to show {things} separate things. The engine makes one object: crop to one for the best result.")
    if max(y1 - y0, x1 - x0) < 256:
        warn.append(f"The subject in the {name} is small ({max(y1 - y0, x1 - x0)} pixels). A closer photo gives more detail.")
    s = sharpness(np.asarray(im)[..., :3] / 255.0, m)
    if s is not None and s < BLUR_LIMIT:
        warn.append(f"The {name} looks blurry. A sharper photo gives a better model.")
    return m, warn


def place(im, mask, scale, pad):
    """Subject centred on black in an OUT x OUT picture; `scale` = pixels of the source per output frame before padding."""
    rgb = np.asarray(im)[..., :3].astype(np.float32) / 255
    y0, y1, x0, x1 = box(mask)
    side = scale * pad
    cy, cx = (y0 + y1) / 2, (x0 + x1) / 2
    a = np.dstack([rgb * mask[..., None], mask])
    img = [Image.fromarray(a[..., k].astype(np.float32), "F").transform(
        (OUT, OUT), Image.EXTENT, (cx - side / 2, cy - side / 2, cx + side / 2, cy + side / 2), Image.BICUBIC) if side < OUT else
        _shrink(a[..., k], cy, cx, side) for k in range(4)]
    out = np.clip(np.stack([np.asarray(i) for i in img], -1), 0, 1)
    return Image.fromarray((out * 255 + 0.5).astype(np.uint8), "RGBA")


def on_grey(im, grey=211, fill=0.8):
    """A prepared picture (subject on black, alpha = subject) -> the subject on plain light grey with air around it: what the edit
    model gets. It keeps the background, so what it draws can be cut out as easily."""
    n = round(OUT * fill)
    a = np.asarray(im.convert("RGBA").resize((n, n), Image.LANCZOS), np.float32)
    out = np.full((OUT, OUT, 3), float(grey), np.float32)
    o = (OUT - n) // 2
    out[o:o + n, o:o + n] = a[..., :3] + grey * (1 - a[..., 3:] / 255)               # the colours are already multiplied by alpha
    return Image.fromarray(out.clip(0, 255).astype(np.uint8))


def _shrink(ch, cy, cx, side):
    """Crop with a black border, then a filtered resize (a plain transform would alias when making a picture smaller)."""
    n = int(round(side))
    y, x = int(round(cy - side / 2)), int(round(cx - side / 2))
    canvas = np.zeros((n, n), np.float32)
    ys, xs = max(0, y), max(0, x)
    ye, xe = min(ch.shape[0], y + n), min(ch.shape[1], x + n)
    canvas[ys - y:ye - y, xs - x:xe - x] = ch[ys:ye, xs:xe]
    return Image.fromarray(canvas, "F").resize((OUT, OUT), Image.LANCZOS)


def prepare(kind, pictures, masks):
    """pictures/masks: {view: RGBA picture / float mask} -> ({view: prepared RGBA picture}, warnings).

    In a sheet every view must show the subject at ONE scale. Views may come from separate files, so they are matched by
    the height of the subject, which is the same from the front, back and sides."""
    clean, warn = {}, []
    for v, im in pictures.items():
        clean[v], w = look(im, masks[v], v if kind == "sheet" else "photo")
        warn += w
    boxes = {v: box(m) for v, m in clean.items()}
    if kind == "photo":
        y0, y1, x0, x1 = boxes["front"]
        return {"front": place(pictures["front"], clean["front"], max(y1 - y0, x1 - x0), PAD[kind])}, warn
    shape = {v: (b[3] - b[2]) / (b[1] - b[0]) for v, b in boxes.items()}         # width over height
    widest = max(1.0, max(shape.values()))
    for a, b in (("front", "back"), ("left", "right")):
        if a in shape and b in shape and abs(shape[a] - shape[b]) > 0.15 * max(shape[a], shape[b]):
            warn.append(f"The {a} and {b} pictures have different outlines. Use the same pose in every view.")
    return {v: place(pictures[v], clean[v], (boxes[v][1] - boxes[v][0]) * widest, PAD[kind]) for v in pictures}, warn
