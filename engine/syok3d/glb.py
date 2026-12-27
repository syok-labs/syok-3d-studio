"""Clean output: read a GLB, put it the right way round and at a sensible size, check it, write it. numpy only.

glTF rules used: metres, y up, the front faces +z. The model stands on y = 0, centred over the origin."""
import json
import struct

import numpy as np

from . import NAME, meshcheck

KINDS = {5120: np.int8, 5121: np.uint8, 5122: np.int16, 5123: np.uint16, 5125: np.uint32, 5126: np.float32}
WIDTH = {"SCALAR": 1, "VEC2": 2, "VEC3": 3, "VEC4": 4}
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
    out = write(js, blob)
    return out, facts(out)


def _picture_size(b):
    if b[:8] == b"\x89PNG\r\n\x1a\n":
        return list(struct.unpack(">II", b[16:24]))
    return None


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
            "normal": mat.get("normalTexture"), "occlusion": mat.get("occlusionTexture")}
    maps = {}
    for k, t in slot.items():
        if t is not None:
            v = js["bufferViews"][js["images"][js["textures"][t["index"]]["source"]]["bufferView"]]
            o = v.get("byteOffset", 0)
            maps[k] = _picture_size(bytes(blob[o:o + v["byteLength"]]))
    if maps and "TEXCOORD_0" not in att:
        raise ValueError("The GLB has textures but no UVs.")
    g, n, _ = meshcheck.weld(pos, f)
    single, many, _, turned = meshcheck.edge_counts(g, n) if len(g) else (0, 0, 0, 0)
    t = pos[f].astype(np.float64)
    volume = float(np.einsum("ij,ij->i", t[:, 0], np.cross(t[:, 1], t[:, 2])).sum() / 6)
    return {"triangles": int(len(f)), "vertices": int(len(pos)), "size_mm": [round(float(x) * 1000, 2) for x in np.ptp(pos, axis=0)],
            "maps": maps, "watertight": bool(len(g)) and single + many + turned == 0 and volume > 0, "open_edges": single,
            "bad_edges": many + turned, "bytes": len(data)}
