"""Our own small software renderer (PyTorch only; the CPU or any GPU PyTorch runs on).

It draws what the engine needs to judge a try: silhouettes, shaded previews and textured views. Written for this
repository: no nvdiffrast, nvdiffrec or cuBVH code.

Frame: glTF (y up, the model's front faces +z). A camera is (azimuth, elevation, fov) in degrees: azimuth 0 looks at the
front from +z, azimuth 90 stands at +x (the model's own left side), elevation is the height above the horizon.
fov 0 = orthographic.
"""
import math

import torch
import torch.nn.functional as F


def view_axes(az, el):
    """az, el: (C,) degrees -> right, up, back (C, 3) unit vectors; the camera stands along `back`."""
    a, e = torch.deg2rad(az), torch.deg2rad(el)
    back = torch.stack([torch.sin(a) * torch.cos(e), torch.sin(e), torch.cos(a) * torch.cos(e)], -1)
    right = torch.stack([torch.cos(a), torch.zeros_like(a), -torch.sin(a)], -1)
    return right, torch.cross(back, right, dim=-1), back


def normalise(v):
    """Centre on the bounding box and scale so that the farthest vertex is at distance 1."""
    mid = (v.amax(0) + v.amin(0)) / 2
    p = v - mid
    r = p.norm(dim=1).amax().clamp_min(1e-9)
    return p / r


def project(p, az, el, fov):
    """p (N, 3) from normalise(), cameras (C,) -> xy (C, N, 2) with y DOWN, depth (C, N) (smaller = nearer)."""
    right, up, back = view_axes(az, el)
    x, y, z = p @ right.T, p @ up.T, p @ back.T                  # (N, C)
    half = torch.deg2rad(fov.clamp_min(0)) / 2
    dist = torch.where(fov > 0.5, 1.0 / torch.sin(half.clamp_min(1e-3)), torch.full_like(fov, 1e4))
    depth = dist - z
    w = dist / depth.clamp_min(1e-3)
    return torch.stack([(x * w).T, -(y * w).T], -1), depth.T


def fit_square(xy, size, fill=0.9):
    """Scale and shift every camera's points (C, N, 2) so their box is centred and its longer side is fill * size."""
    lo, hi = xy.amin(1, keepdim=True), xy.amax(1, keepdim=True)
    s = fill * size / (hi - lo).amax(-1, keepdim=True).clamp_min(1e-9)
    return (xy - (lo + hi) / 2) * s + size / 2


def splat_masks(xy, size, fine=2, close=1):
    """Silhouettes of dense point sets: xy (C, N, 2) in pixels -> (C, size, size) bool. Drawn `fine` times larger, pin holes
    closed, then a pixel counts when half of it is covered (as in rasterise(), where its centre must be covered)."""
    c, n = xy.shape[0], size * fine
    ix = (xy[..., 0] * fine).long().clamp(0, n - 1)
    iy = (xy[..., 1] * fine).long().clamp(0, n - 1)
    flat = torch.zeros(c, n * n, device=xy.device)
    flat.scatter_(1, iy * n + ix, 1.0)
    m = flat.view(c, 1, n, n)
    k = 2 * close + 1
    m = F.max_pool2d(m, k, 1, close)
    m = -F.max_pool2d(F.pad(-m, (close,) * 4, value=0.0), k, 1)
    return F.avg_pool2d(m, fine)[:, 0] >= 0.5


def sample_surface(v, f, n, seed=0):
    """n points spread evenly over the surface -> (points, unit normals)."""
    g = torch.Generator().manual_seed(seed)
    t = v[f.long()]
    nrm = torch.cross(t[:, 1] - t[:, 0], t[:, 2] - t[:, 0], dim=1)
    area = nrm.norm(dim=1)
    cum = torch.cumsum(area.double(), 0)
    u = torch.rand(n, 3, generator=g, dtype=torch.float64).to(v.device)
    i = torch.searchsorted(cum, u[:, 0].contiguous() * cum[-1]).clamp_max(f.shape[0] - 1)
    a = torch.sqrt(u[:, 1:2]).float()
    b = u[:, 2:3].float()
    p = (1 - a) * t[i, 0] + a * (1 - b) * t[i, 1] + a * b * t[i, 2]
    return p, nrm[i] / area[i][:, None].clamp_min(1e-20)


def rasterise(xy, depth, faces, size, budget=1 << 24):
    """One camera. xy (N, 2) pixels, depth (N,), faces (M, 3) -> face id (size, size) (-1 = nothing) and the
    barycentric weights (size, size, 3). Triangles are grouped by how many pixels their box covers and every group is
    tested against a stencil of that size; the nearest triangle owns the pixel."""
    dev = xy.device
    f = faces.long()
    t, z = xy[f], depth[f]
    lo = torch.floor(t.amin(1) - 0.5).clamp(0, size - 1).long()
    hi = torch.ceil(t.amax(1) - 0.5).clamp(0, size - 1).long()
    a, b, c = t.unbind(1)
    area = (b[:, 0] - a[:, 0]) * (c[:, 1] - a[:, 1]) - (b[:, 1] - a[:, 1]) * (c[:, 0] - a[:, 0])
    ok = area.abs() > 1e-9
    span = (hi - lo).amax(1) + 1
    zbuf = torch.full((size * size,), float("inf"), device=dev)
    owner = torch.full((size * size,), -1, dtype=torch.long, device=dev)

    # Each barycentric weight is a plane over the picture: w = base + gx * x + gy * y.
    inv = 1.0 / torch.where(ok, area, torch.ones_like(area))
    gx0, gy0 = (b[:, 1] - c[:, 1]) * inv, (c[:, 0] - b[:, 0]) * inv
    gx1, gy1 = (c[:, 1] - a[:, 1]) * inv, (a[:, 0] - c[:, 0]) * inv
    # measured from the corner c, where both are 0: exact enough in 32 bits for long thin triangles
    k, done = 2, 0
    while done < size:
        ids = torch.nonzero(ok & (span > done) & (span <= k)).squeeze(1)
        off = torch.arange(k, device=dev)
        oy, ox = [o.reshape(-1) for o in torch.meshgrid(off, off, indexing="ij")]
        for part in ids.split(max(1, budget // (k * k))) if ids.numel() else ():
            x0, y0 = lo[part, 0], lo[part, 1]
            fx, fy = (x0 + 0.5 - c[part, 0])[:, None] + ox, (y0 + 0.5 - c[part, 1])[:, None] + oy
            w0 = gx0[part, None] * fx + gy0[part, None] * fy
            w1 = gx1[part, None] * fx + gy1[part, None] * fy
            inside = (torch.minimum(w0, w1) >= -1e-6) & (w0 + w1 <= 1 + 1e-6)
            inside &= (ox < size - x0[:, None]) & (oy < size - y0[:, None])
            row, col = torch.nonzero(inside, as_tuple=True)
            pix = (y0[row] + oy[col]) * size + x0[row] + ox[col]
            u, v, zz = w0[row, col], w1[row, col], z[part[row]]
            d = u * zz[:, 0] + v * zz[:, 1] + (1 - u - v) * zz[:, 2]
            zbuf.scatter_reduce_(0, pix, d, "amin")
            win = d <= zbuf[pix]
            owner[pix[win]] = part[row[win]]
        done, k = k, k + max(1, k // 2)
    bary = torch.zeros(size * size, 3, device=dev)
    hit = torch.nonzero(owner >= 0).squeeze(1)
    if hit.numel():
        o = owner[hit]
        fx = (hit % size).float() + 0.5 - c[o, 0]
        fy = torch.div(hit, size, rounding_mode="floor").float() + 0.5 - c[o, 1]
        w0, w1 = gx0[o] * fx + gy0[o] * fy, gx1[o] * fx + gy1[o] * fy
        w = torch.stack([w0, w1, 1 - w0 - w1], -1).clamp_min(0)
        bary[hit] = w / w.sum(1, keepdim=True).clamp_min(1e-12)
    return owner.view(size, size), bary.view(size, size, 3)


def vertex_normals(v, f):
    f = f.long()
    n = torch.cross(v[f[:, 1]] - v[f[:, 0]], v[f[:, 2]] - v[f[:, 0]], dim=1)
    out = torch.zeros_like(v)
    for k in range(3):
        out.index_add_(0, f[:, k], n)
    return F.normalize(out, dim=1, eps=1e-20)


def render(v, f, az, el, fov, size=512, uv=None, picture=None, colours=None, background=0.0, normals=None):
    """One shaded picture (size, size, 3) in 0..1 and its mask. Flat light grey unless a texture (uv + picture, HxWx3) or
    per-vertex colours are given."""
    dev = v.device
    p = normalise(v.float())
    cam = [torch.tensor([float(x)], device=dev) for x in (az, el, fov)]
    xy, depth = project(p, *cam)
    fid, w = rasterise(fit_square(xy, size)[0], depth[0], f, size)
    mask = fid >= 0
    img = torch.full((size, size, 3), float(background), device=dev)
    if not mask.any():
        return img, mask
    tri, ww = f.long()[fid[mask]], w[mask][..., None]
    n = vertex_normals(v.float(), f) if normals is None else normals
    n = F.normalize((n[tri] * ww).sum(1), dim=1, eps=1e-12)
    right, up, back = (a[0] for a in view_axes(cam[0], cam[1]))
    key = F.normalize(0.45 * right + 0.65 * up + 0.8 * back, dim=0)
    shade = 0.30 + 0.62 * (n @ key).clamp_min(0) + 0.12 * (n @ back).abs()
    base = torch.full((tri.shape[0], 3), 0.82, device=dev)
    if uv is not None and picture is not None:
        q = (uv[tri] * ww).sum(1)
        q = (q - torch.floor(q)) * 2 - 1
        base = F.grid_sample(picture.permute(2, 0, 1)[None].float(), q[None, None], mode="bilinear",
                             padding_mode="border", align_corners=False)[0, :, 0].T
    elif colours is not None:
        base = (colours[tri][..., :3] * ww).sum(1)
    img[mask] = (base * shade[:, None]).clamp(0, 1)
    return img, mask


# What the inspector looks at: all the way round from slightly above, and twice from below. name -> (azimuth, elevation)
SIDES = {**{f"{a:03d}": (a, 12) for a in range(0, 360, 45)}, "030_below": (30, -35), "210_below": (210, -35)}


def sides(v, f, size=512, uv=None, picture=None):
    """{name: picture (size, size, 3) uint8 on light grey} of a model from every side in SIDES; the same light from everywhere."""
    n = vertex_normals(v.float(), f)
    return {k: (render(v, f, a, e, 30, size, uv, picture, background=0.95, normals=n)[0].cpu().numpy() * 255 + 0.5).astype("uint8")
            for k, (a, e) in SIDES.items()}
