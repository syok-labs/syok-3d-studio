"""Clean output: read a GLB, put it the right way round and at a sensible size, check it, write it. numpy and Pillow.

glTF rules used: metres, y up, the front faces +z. The model stands on y = 0, centred over the origin."""
import io
import json
import struct

import numpy as np
from PIL import Image

from . import NAME, meshcheck

KINDS = {5120: np.int8, 5121: np.uint8, 5122: np.int16, 5123: np.uint16, 5125: np.uint32, 5126: np.float32}
WIDTH = {"SCALAR": 1, "VEC2": 2, "VEC3": 3, "VEC4": 4}
PICTURE_LIMIT = 4_400_000                     # bytes. The studio shrinks a picture of more than 6,000,000 characters (4.5 MB as base64)
DEFAULT_MM = 100.0                            # longest side when no height is given: a desk-size print


def read(data):
    if len(data) < 20 or data[:4] != b"glTF":
        raise ValueError("Not a GLB file.")
    version, total = struct.unpack("<II", data[4:12])
    if version != 2 or total > len(data):
        raise ValueError("The GLB is damaged or not version 2.")
    off, js, blob = 12, None, b""
    while off + 8 <= total:
        n, kind = struct.unpack("<II", data[off:off + 8])
        part = data[off + 8:off + 8 + n]
        if len(part) != n:
            raise ValueError("The GLB is cut short.")
        if kind == 0x4E4F534A:
            js = json.loads(part)
        elif kind == 0x004E4942 and not blob:
            blob = part
        off += 8 + n
    if js is None:
        raise ValueError("The GLB has no scene.")
    return js, bytearray(blob)


def write(js, blob):
    blob = bytes(blob) + b"\0" * (-len(blob) % 4)
    js["buffers"] = [{"byteLength": len(blob)}]
    j = json.dumps(js, separators=(",", ":")).encode()
    j += b" " * (-len(j) % 4)
    return b"".join([struct.pack("<4sII", b"glTF", 2, 28 + len(j) + len(blob)), struct.pack("<II", len(j), 0x4E4F534A), j,
                     struct.pack("<II", len(blob), 0x004E4942), blob])


def accessor(js, blob, i):
    """A writable view of a tightly packed accessor."""
    a = js["accessors"][i]
    v = js["bufferViews"][a["bufferView"]]
    t, w = np.dtype(KINDS[a["componentType"]]), WIDTH[a["type"]]
    if v.get("byteStride", t.itemsize * w) != t.itemsize * w or "sparse" in a:
        raise ValueError("Unexpected GLB layout.")
    out = np.frombuffer(blob, t, a["count"] * w, v.get("byteOffset", 0) + a.get("byteOffset", 0))
    return out.reshape(-1, w) if w > 1 else out


def _only(js):
    prims = [p for m in js.get("meshes", []) for p in m["primitives"]]
    if len(prims) != 1 or any(k in n for n in js.get("nodes", []) for k in ("matrix", "scale", "rotation", "translation", "skin")):
        raise ValueError("Expected one plain mesh.")
    return prims[0]


def picture(js, blob, i):
    """The bytes of picture i."""
    v = js["bufferViews"][js["images"][i]["bufferView"]]
    o = v.get("byteOffset", 0)
    return bytes(blob[o:o + v["byteLength"]])


def with_pictures(js, blob, new):
    """The binary part again with other bytes for some pictures: new = {picture number: (bytes, mime type)}. Changes js."""
    swap = {}
    for i, (data, mime) in new.items():
        swap[js["images"][i]["bufferView"]] = data
        js["images"][i]["mimeType"] = mime
    out, at = [], 0
    for n, v in enumerate(js["bufferViews"]):
        o = v.get("byteOffset", 0)
        part = swap.get(n, bytes(blob[o:o + v["byteLength"]]))
        v["byteOffset"], v["byteLength"] = at, len(part)
        out.append(part + b"\0" * (-len(part) % 4))
        at += len(out[-1])
    return bytearray(b"".join(out))


def jpeg(im, limit=PICTURE_LIMIT, qualities=(95, 92, 90)):
    """High quality, full colour resolution (4:4:4), the best quality that fits the limit (or the last one)."""
    for q in qualities:
        o = io.BytesIO()
        try:
            im.convert("RGB").save(o, "JPEG", quality=q, subsampling=0, optimize=True)
        except OSError:  # thousands of leaves: the packed way needs the whole picture in one buffer, which Pillow makes too small for it
            o = io.BytesIO()
            im.convert("RGB").save(o, "JPEG", quality=q, subsampling=0)
        if o.tell() <= limit:
            break
    return o.getvalue()


def lighter(js, blob):
    """Colour and metal/roughness/occlusion pictures as JPEG when that is smaller. The normal map stays an exact PNG, packed tighter
    when it is over the limit; only if that is not enough does it become a JPEG too (better ours than the studio's)."""
    normal = {js["textures"][m["normalTexture"]["index"]]["source"] for m in js.get("materials", []) if "normalTexture" in m}
    new = {}
    for i in range(len(js.get("images", []))):
        old = picture(js, blob, i)
        im = Image.open(io.BytesIO(old))
        if im.format != "PNG" or im.mode not in ("RGB", "L", "RGBA") or (im.mode == "RGBA" and im.getextrema()[3][0] < 255):
            continue
        data, mime = old, "image/png"
        if i in normal:
            if len(old) > PICTURE_LIMIT and max(im.size) <= 2048:
                o = io.BytesIO()
                im.convert("RGB").save(o, "PNG", compress_level=9)
                data = min(old, o.getvalue(), key=len)
                if len(data) > PICTURE_LIMIT:
                    data, mime = jpeg(im, qualities=(97, 95, 92)), "image/jpeg"
        else:
            data, mime = jpeg(im), "image/jpeg"
        if len(data) < len(old):
            new[i] = (data, mime)
    return with_pictures(js, blob, new) if new else blob


def _mend_normals(normals, pos, index):
    """Makes every normal unit length, in place. One without a direction (zero or not a number: the exporter writes those where
    triangles have no area) gets the direction of the faces around it, or straight up when they have none either."""
    size = np.linalg.norm(normals, axis=1)
    good = np.isfinite(size) & (size > 1e-6)
    normals[good] /= size[good, None]
    if good.all():
        return
    f = index.reshape(-1, 3).astype(np.int64)
    f = f[(~good)[f].any(1)]
    t = pos[f].astype(np.float64)
    face = np.cross(t[:, 1] - t[:, 0], t[:, 2] - t[:, 0])
    total = np.zeros((len(pos), 3))
    for k in range(3):
        np.add.at(total, f[:, k], face)
    long = np.linalg.norm(total, axis=1)
    flat = ~(long > 1e-30)
    total[flat], long[flat] = (0, 1, 0), 1
    normals[~good] = (total / long[:, None])[~good]


def finish(data, turn=0, height_mm=None, note=None):
    """The exporter's GLB -> the delivered GLB and its facts. turn: 0/90/180/270 degrees about y."""
    if turn % 90:
        raise ValueError("Only quarter turns.")
    js, blob = read(data)
    prim = _only(js)
    att = prim["attributes"]
    pos = accessor(js, blob, att["POSITION"])
    c, s = {0: (1, 0), 90: (0, 1), 180: (-1, 0), 270: (0, -1)}[turn % 360]
    spin = np.array([[c, 0, s], [0, 1, 0], [-s, 0, c]], np.float32)
    for k in ("POSITION", "NORMAL", "TANGENT"):
        if k in att:
            a = accessor(js, blob, att[k])
            a[:, :3] = a[:, :3] @ spin.T
    if "NORMAL" in att:
        _mend_normals(accessor(js, blob, att["NORMAL"]), pos, accessor(js, blob, prim["indices"]))
    lo, hi = pos.min(0), pos.max(0)
    size = hi - lo
    if not np.isfinite(size).all() or size.max() <= 0:
        raise ValueError("The model is empty.")
    scale = (height_mm / 1000 / size[1]) if height_mm else (DEFAULT_MM / 1000 / size.max())
    if not np.isfinite(scale):
        raise ValueError("The model is flat: its height cannot be set.")
    pos[:] = (pos - [(lo[0] + hi[0]) / 2, lo[1], (lo[2] + hi[2]) / 2]) * scale
    acc = js["accessors"][att["POSITION"]]
    acc["min"], acc["max"] = [float(x) for x in pos.min(0)], [float(x) for x in pos.max(0)]
    js["asset"] = {"version": "2.0", "generator": NAME}              # also drops the workflow text some exporters embed
    if note:
        js["asset"]["extras"] = {"note": note}
    for n in js["nodes"]:
        n["name"] = "model"
    js.pop("extras", None)
    del pos                                                          # it still points into the old binary part
    out = write(js, lighter(js, blob))
    return out, facts(out)


def _picture_size(b):
    return list(Image.open(io.BytesIO(b), formats=("PNG", "JPEG")).size)


def facts(data):
    """Read the file back and check it: raises when it is not a sound GLB."""
    js, blob = read(data)
    for v in js["bufferViews"]:
        if v.get("byteOffset", 0) + v["byteLength"] > len(blob):
            raise ValueError("The GLB points outside its data.")
    prim = _only(js)
    att = prim["attributes"]
    pos = accessor(js, blob, att["POSITION"])
    f = accessor(js, blob, prim["indices"]).astype(np.int64)
    if len(f) == 0 or len(f) % 3 or f.max() >= len(pos) or not np.isfinite(pos).all():
        raise ValueError("The GLB has broken triangles.")
    for k in att:
        if js["accessors"][att[k]]["count"] != len(pos):
            raise ValueError(f"The GLB's {k} list has the wrong length.")
    if "NORMAL" in att:
        n = np.linalg.norm(accessor(js, blob, att["NORMAL"]), axis=1)
        if (np.abs(n - 1) > 0.01).mean() > 0.001:
            raise ValueError("The GLB's normals are not unit length.")
    f = f.reshape(-1, 3)
    mat = js.get("materials", [{}])[prim.get("material", 0)]
    pbr = mat.get("pbrMetallicRoughness", {})
    slot = {"colour": pbr.get("baseColorTexture"), "metal_rough": pbr.get("metallicRoughnessTexture"),
            "normal": mat.get("normalTexture"), "occlusion": mat.get("occlusionTexture"), "glow": mat.get("emissiveTexture")}
    maps = {}
    for k, t in slot.items():
        if t is not None:
            maps[k] = _picture_size(picture(js, blob, js["textures"][t["index"]]["source"]))
    if maps and "TEXCOORD_0" not in att:
        raise ValueError("The GLB has textures but no UVs.")
    g, n, _ = meshcheck.weld(pos, f)
    single, many, _, turned = meshcheck.edge_counts(g, n) if len(g) else (0, 0, 0, 0)
    t = pos[f].astype(np.float64)
    volume = float(np.einsum("ij,ij->i", t[:, 0], np.cross(t[:, 1], t[:, 2])).sum() / 6)
    return {"triangles": int(len(f)), "vertices": int(len(pos)), "size_mm": [round(float(x) * 1000, 2) for x in np.ptp(pos, axis=0)],
            "maps": maps, "watertight": bool(len(g)) and single + many + turned == 0 and volume > 0, "open_edges": single,
            "bad_edges": many + turned, "bytes": len(data)}
