"""The sharp paint of the photo and of the drawn sides, on the model itself.

    data, facts = detail(glb_bytes, photo_rgba, camera, {name: drawn_rgba})

photo_match.paint gives the model the pictures' soft colours; the fine drawing (a checked shirt, rivets, a pocket) stays the model's own, and
on a side the photo does not show that is a smudge. The pictures of those sides are sharp. They never lie exactly on the shape though, and a
picture laid on as it is gives every eye, lamp and seam twice. So:
  1. every picture is first moved, a little and place by place, until its lines lie on the model's own lines (_line_up);
  2. where it still tells another story than the model's own clear drawing, the model's own paint stays (_trust);
  3. every place gets its paint from ONE picture, the one that sees it best; two are mixed only along a narrow seam.
  4. the thin cracks that no picture sees (under an eyebrow, around a nose) get the paint next to them (_cracks).
Lamps are left alone (their light is its own step)."""
import time

import numpy as np
import torch
import torch.nn.functional as F
from PIL import Image
from scipy import ndimage
from scipy.spatial import cKDTree

from . import glb, photo_match as pm, raster

SIZE = 2048                                  # pixels of the new paint; a larger picture of the model is kept at its size
REACH = 28                                   # a picture's lines are looked for this far off, in pixels of its 1024 square
HALO = 26                                    # wider light and shade than this (pixels of the 1024 square) is the photo's lamp, not paint
ALONE = 0.07                                 # black around a lone stroke: 0.02-0.05 on real hands, 0.07-0.5 between planks and plates
STRAY = 0.12                                 # one paint's hue may differ this much from place to place (log)
CRACK = 0.035                                # half the width of a crack that is closed; the model is about 1 high
PHOTO = 0.5                                  # the photo is the truth: on the right part it is used also where the model has another drawing
HALF = 2                                     # the search works on every second pixel


def _blur(x, s):
    """Gaussian blur of (N, C, H, W). A wide one is done on a half-size copy: the same to the eye, a fraction of the time."""
    if s >= 4 and min(x.shape[2:]) >= 64:
        return F.interpolate(_blur(F.avg_pool2d(x, 2, ceil_mode=True), s / 2), size=x.shape[2:], mode="bilinear", align_corners=False)
    r = max(1, int(3 * s + 0.5))
    k = torch.exp(-torch.arange(-r, r + 1, device=x.device, dtype=x.dtype) ** 2 / (2 * s * s))
    k = (k / k.sum())[None, None].expand(x.shape[1], 1, -1)
    x = F.conv2d(F.pad(x, (r, r, 0, 0), mode="replicate"), k[:, :, None], groups=x.shape[1])
    return F.conv2d(F.pad(x, (0, 0, r, r), mode="replicate"), k[..., None], groups=x.shape[1])


def _lines(rgb, inside, dev):
    """What is compared: light and two colour differences without their broad part, so that shadow and a different light do not count."""
    x = torch.tensor(np.asarray(rgb, np.float32), device=dev).permute(2, 0, 1)[None]
    m = torch.tensor(np.asarray(inside, np.float32), device=dev)[None, None]
    x = torch.cat([x.mean(1, keepdim=True), x[:, :1] - x[:, 1:2], x[:, 1:2] - x[:, 2:]], 1)
    x = F.avg_pool2d(x * m, HALF) / F.avg_pool2d(m, HALF).clamp_min(1e-3)
    m = (F.avg_pool2d(m, HALF) > 0.99).float()
    soft = _blur(x * m, 12) / _blur(m, 12).clamp_min(1e-3)
    # a fourth channel: the outline. It is the one line that shape and picture always share, also where the model's paint is a smudge
    edge = _blur(F.avg_pool2d(torch.tensor(np.asarray(inside, np.float32), device=dev)[None, None], HALF), 3) - 0.5
    return torch.cat([(x - soft) * m, 0.5 * edge], 1), m


def _alike(a, ma, b, mb, s):
    """How alike two line pictures are around every pixel (-1..1), over windows of s pixels, and how much
    drawing `a` has there, and how much of the window `a` fills."""
    m = torch.maximum(ma, mb)
    n = _blur(m, s).clamp_min(1e-3)
    ab, aa, bb = (_blur((u * v * m).sum(1, keepdim=True), s) / n for u, v in ((a, b), (a, a), (b, b)))
    return ab / ((aa + 2e-4) * (bb + 2e-4)).sqrt(), aa, _blur(ma, s)


def _shift(x, dy, dx):
    return torch.roll(x, (dy, dx), (2, 3))


def _moved(x, move):
    """`x` read at every place plus its move (dy, dx)."""
    h, w = x.shape[2:]
    ys, xs = torch.meshgrid(torch.arange(h, device=x.device), torch.arange(w, device=x.device), indexing="ij")
    g = (torch.stack([ys, xs])[None] + move).flip(1).permute(0, 2, 3, 1)
    return F.grid_sample(x, (g * 2 + 1) / torch.tensor([w, h], device=x.device) - 1, align_corners=False, padding_mode="zeros")


def _search(pic, mp, own, mo, move, reach, step, win, calm):
    """One round: the best small step from `move`, over windows of `win` pixels; places without drawing follow their neighbours (`calm`)."""
    a, ma = _moved(pic, move), (_moved(mp, move) > 0.95).float()
    best, score, much = torch.zeros_like(move), torch.full_like(ma, -9.0), None
    for dy in range(-reach, reach + 1, step):
        for dx in range(-reach, reach + 1, step):
            like, much, share = _alike(own, mo, _shift(a, -dy, -dx), _shift(ma, -dy, -dx), win)
            like = like * share.clamp(0, 1) - 0.004 * (dy * dy + dx * dx) ** 0.5            # nothing to go by: stay
            better = like > score
            score = torch.where(better, like, score)
            best = torch.where(better, torch.tensor([dy, dx], device=pic.device, dtype=torch.float32)[None, :, None, None], best)
    sure = (score - 0.25).clamp_min(0) ** 2 * (much / (much + 4e-4)) * mo + 1e-5
    return move + _blur(best * sure, calm) / _blur(sure, calm)


def _line_up(pic, mp, own, mo):
    """For every (half) pixel of the model's view: where in the picture its paint is, as (dy, dx) in half pixels. Wide steps on a small copy
    first, then finer ones."""
    small = [F.avg_pool2d(x, 2) for x in (pic, mp, own, mo)]
    small[1], small[3] = (small[1] > 0.9).float(), (small[3] > 0.9).float()
    move = _search(*small, torch.zeros(1, 2, *small[0].shape[2:], device=pic.device), REACH // HALF // 2, 1, 7, 12)
    move = F.interpolate(move, size=pic.shape[2:], mode="bilinear", align_corners=False) * 2
    for reach, step, win, calm in ((4, 2, 8, 12), (2, 1, 5, 8)):
        move = _search(pic, mp, own, mo, move, reach, step, win, calm)
    return move


def _trust(own, mo, pic, mp):
    own, pic = own[:, :3], pic[:, :3]
    return _agree(own, mo, pic, mp)


def _same_part(a, ma, b, mb, piece=None):
    """0..1 per half pixel: is the picture's broad colour (b) one that the model (a) has at that place or close by? Where one part stands in
    front of another, a picture that lies a little off puts a sleeve's colour on the cabbage next to it. With `piece` (a number per smooth
    piece of the shape) a colour may also be found further off, but on the same piece only."""
    a, b = (_blur(x * m, 3.5) / _blur(m, 3.5).clamp_min(1e-3) for x, m in ((a, ma), (b, mb)))
    ma = (ma > 0.5).float()
    off = torch.full_like(ma, 9.0)
    for dy in (-5, 0, 5):
        for dx in (-5, 0, 5):
            off = torch.minimum(off, (_shift(a, dy, dx) - b).abs().amax(1, keepdim=True) + 9 * (1 - _shift(ma, dy, dx)))
    if piece is not None:
        for far in (12, 24):
            for dy, dx in ((-far, 0), (far, 0), (0, -far), (0, far), (-far, -far), (-far, far), (far, -far), (far, far)):
                other = ((_shift(piece, dy, dx) != piece) | (piece == 0)).float()
                off = torch.minimum(off, (_shift(a, dy, dx) - b).abs().amax(1, keepdim=True) + 9 * (1 - _shift(ma, dy, dx)) + 9 * other)
    return ((0.30 - off) / 0.10).clamp(0, 1)


def _strange(a, ma, b, mb):
    """0..1 per half pixel: has the model (a) a hue there that the picture (b) does not have there or close by? Lime on a cream sleeve is
    nearly as light as the sleeve, so brightness is left out."""
    a, b = (_blur(x * m, 3.5) / _blur(m, 3.5).clamp_min(1e-3) for x, m in ((a, ma), (b, mb)))
    a, b, mb = a - a.mean(1, keepdim=True), b - b.mean(1, keepdim=True), (mb > 0.5).float()
    off = torch.full_like(mb, 9.0)
    for dy in (-5, 0, 5):
        for dx in (-5, 0, 5):
            off = torch.minimum(off, (a - _shift(b, dy, dx)).abs().amax(1, keepdim=True) + 9 * (1 - _shift(mb, dy, dx)))
    return ((off - 0.07) / 0.05).clamp(0, 1) * (off < 5)


def _gaps(shown, own, mo, pic, mp):
    """Pixels (half size) where the picture has a black gap, between two fingers say, and the model has nothing dark there or close by:
    on a hand made in one piece such a gap is a black stroke. Only where the model has one hue all around (skin; the shade
    between hair and hat is no such gap), and only a stroke that stands alone (the lines between planks are a drawing). shown: the model's paint; own, pic: brightness, linear."""
    def around(x, m, s):
        return _blur(x * m, s) / _blur(m, s).clamp_min(1e-3)
    ours = own * mo + 9 * (1 - mo)
    darkest = -F.max_pool2d(-ours, 13, 1, 6)
    black = (pic < 0.05) & (pic < 0.35 * around(pic, mp, 12)) & (mp > 0.5)
    gap = black & (_blur(black.float(), 12) < ALONE) & (darkest > 2.5 * pic + 0.01) & (darkest > 0.4 * around(own, mo, 12)) & (mo > 0.5)
    hue = shown - shown.mean(1, keepdim=True)
    spread = (around(hue * hue, mo, 8) - around(hue, mo, 8) ** 2).clamp_min(0).sqrt().amax(1, keepdim=True)
    return F.max_pool2d((gap & (spread < 0.032)).float(), 7, 1, 3)


def _tint(own, pic, ok):
    """log factor (H, W, 3) that gives every paint of the picture the hue the model already has there. The photo settled the colours
    (photo_match.paint); a drawn far side lies in blue light, and its canvas came back blue. Hue only, broad, one paint at a time: a check
    pattern or a seam is not touched."""
    a, b = pm._linear(own), pm._linear(pic)

    def hue(x):
        return np.log((x + 0.004) / ((x * [0.2126, 0.7152, 0.0722]).sum(-1, keepdims=True) + 0.004))
    out = np.zeros_like(own, np.float32)
    for like in pm._paints(pic, ok):
        core = like * ok
        if core.sum() < 50:
            continue
        far = pm._soft(a, core, 60), pm._soft(b, core, 60)
        near = pm._soft(a, core, 20), pm._soft(b, core, 20)
        much = np.minimum(ndimage.gaussian_filter(core.astype(np.float32), 20) / 0.05, 1)[..., None]
        turn = much * (hue(near[0]) - hue(near[1])) + (1 - much) * (hue(far[0]) - hue(far[1]))
        most = np.median(turn[core > 0.5], 0) if (core > 0.5).any() else 0           # one paint has one hue: a rusty spot on blue cloth
        out += like[..., None] * (most + (turn - most).clip(-STRAY, STRAY)).clip(-0.8, 0.8)              # is the model's mistake
    return out.astype(np.float32)


def _agree(own, mo, pic, mp):
    """0..1 per half pixel: may the picture's drawing replace the model's own? Yes where both show the same thing, and yes where the
    model shows nothing clear. No where the model has a clear drawing and the picture another one."""
    like, much, _ = _alike(own, mo, pic, mp, 7)
    _, theirs, _ = _alike(pic, mp, own, mo, 7)
    clear = (much / (theirs + 1e-4)).clamp(0, 2)                          # a smudge has less drawing than the sharp picture
    same = ((like - 0.25) / 0.3).clamp(0, 1)
    smudge = ((0.55 - clear) / 0.25).clamp(0, 1)
    return torch.maximum(same, smudge)


def detail(data, photo, camera, drawn, cameras=None, look=None, check=lambda: None, lamps=True):
    """lamps: False when it is known that nothing in the photo glows; a bright carrot is then not taken for a lamp.
    check: called before every picture; it may raise to stop (the caller keeps the model it had)."""
    began = time.monotonic()
    js, blob = glb.read(data)
    facts = {"views": [], "painted": 0.0, "done": False}
    first, views = None, []
    for name, picture in {"photo": photo, **drawn}.items():
        if name == "photo":
            cam, weight = (cameras or {}).get(name) or camera, 1.5
        else:
            cam, weight = (cameras.get(name) if cameras else pm.where_from(first, picture, name, camera)), 1.0      # not in the list: refused
        if cam is None:
            continue
        s = pm._Scene(js, blob, picture, cam)
        first = first or s
        if s.fit >= pm.FIT:
            views.append((name, s, weight))
            facts["views"].append([name, round(s.fit, 3)])
    if len(views) < 2:
        return data, facts
    dev = first.dev
    n = max(SIZE, first.base.width)
    fid, w = raster.rasterise(first.uv * n, torch.zeros(len(first.uv), device=dev), first.f, n)
    used = fid >= 0
    tri = first.f[fid[used]]
    pos = (first.p[tri] * w[used][..., None]).sum(1)
    normal = F.normalize((raster.vertex_normals(first.p, first.f)[tri] * w[used][..., None]).sum(1), dim=1)
    used = used.cpu().numpy()
    base = np.asarray(first.base.resize((n, n), Image.LANCZOS) if first.base.size != (n, n) else first.base, np.float32) / 255
    own = pm._linear(base[used])
    colour, score, wide, bold, known = [], [], [], [], np.zeros(len(pos), np.float32)
    for name, s, weight in views:
        check()
        shown, hit = s._shown()
        a, ma = _lines(shown, hit, dev)
        b, mb = _lines(s.rgb, s.inside, dev)
        move = _line_up(b, mb, a, ma)
        good = _trust(a, ma, _moved(b, move), (_moved(mb, move) > 0.95).float())
        full = F.interpolate(move, scale_factor=HALF, mode="bilinear", align_corners=False)[0] * HALF
        good = F.interpolate(_blur(good, 3), scale_factor=HALF, mode="bilinear", align_corners=False)[0, 0].cpu().numpy()
        # the pictures' own shadows and highlights stay out: only what is finer than HALO pixels comes from them
        lum = torch.tensor([0.2126, 0.7152, 0.0722], device=dev)[None, :, None, None]
        def broad(rgb, m):
            x = F.avg_pool2d((torch.tensor(pm._linear(rgb).astype(np.float32), device=dev).permute(2, 0, 1)[None] * lum).sum(1, keepdim=True), HALF)
            return x * m
        pb, pm_ = _moved(broad(s.rgb, mb), move), _moved(mb, move) * ma
        oa = broad(shown, ma) * (pm_ > 0.5)
        pb = pb * (pm_ > 0.5)
        ratio = ((_blur(oa, HALO / HALF) + 1e-4) / (_blur(pb, HALO / HALF) + 1e-4)).clamp(0.25, 4)
        mine, theirs = (F.avg_pool2d(torch.tensor(np.asarray(q, np.float32), device=dev).permute(2, 0, 1)[None], HALF) for q in (shown, s.rgb))
        theirs, tint = _moved(theirs, move), torch.zeros(1, 3, *ratio.shape[2:], device=dev)
        if name != "photo":
            there = ((ma > 0.5) & (_moved(mb, move) > 0.95))[0, 0].cpu().numpy()
            t = _tint(mine[0].permute(1, 2, 0).cpu().numpy(), theirs[0].permute(1, 2, 0).cpu().numpy(), there)
            tint = torch.tensor(t, device=dev).permute(2, 0, 1)[None]
        theirs = (theirs * (ratio * tint.exp()) ** (1 / 2.4)).clamp(0, 1)               # compared as it would be painted (on screen values)
        z = torch.where(s.fid >= 0, (s.z[s.f[s.fid.clamp_min(0)]] * s.w).sum(-1), torch.full_like(s.w[..., 0], 9.0)).cpu().numpy()
        step = (ndimage.maximum_filter(z, 7) - ndimage.minimum_filter(z, 7)) > 0.08       # at the shape's own edges two parts lie side by side
        piece = ndimage.label(hit & ~ndimage.binary_dilation(step, iterations=2))[0]
        piece = torch.tensor(piece[::HALF, ::HALF].astype(np.float32), device=dev)[None, None]
        there = _moved(mb, move)
        wears = _same_part(mine, ma, theirs, there, piece)
        # a colour on the model that the picture does not have there, while the picture's is one of that piece's own: the model's mistake
        stray = wears * _strange(mine, ma, theirs, there) * (piece > 0)
        part, wrong = (F.interpolate(_blur(q, 2), scale_factor=HALF, mode="bilinear", align_corners=False)[0, 0].cpu().numpy() for q in (wears, stray))
        good = np.maximum(good, wrong)
        calm = np.clip(ndimage.distance_transform_edt(~step) / 10, 0, 1)
        lamp = np.zeros_like(step)
        for spot in (pm.glowing(s.rgb, s.inside) + pm.glowing(shown, hit) if lamps else []):
            lamp |= ndimage.binary_dilation(spot, iterations=14)
        sees, x, y = s.shows(pos, normal, s.inside)
        if name == "photo":
            may = np.maximum(good[y, x], PHOTO)
            # what the photo shows, the model's paint already knows. Only where the two agree: a sleeve with a leaf's green on it is a mistake
            known = np.clip((np.sqrt(sees) - 0.3) / 0.25, 0, 1) * good[y, x] * part[y, x]
        else:
            may = np.maximum(good[y, x], 1 - known)
        dark = _gaps(mine, broad(shown, 1), ma, _moved(broad(s.rgb, 1), move) * ratio, (_moved(mb, move) > 0.95).float())
        dark = F.interpolate(_blur(dark, 1), scale_factor=HALF, mode="bilinear", align_corners=False)[0, 0].cpu().numpy()
        calm = calm * (1 - dark.clip(0, 1))
        fits = np.where(lamp, 0, calm * part)
        xy, _ = s._project(pos)
        place = xy.T.flip(0) + torch.stack([F.grid_sample(full[None, i:i + 1], (xy / pm.VIEW * 2 - 1)[None, None], align_corners=False)[0, 0, 0] for i in (0, 1)])
        rgb = torch.tensor(pm._linear(s.rgb).astype(np.float32), device=dev).permute(2, 0, 1)
        col = F.grid_sample(rgb[None], (place.flip(0).T / pm.VIEW * 2 - 1)[None, None], align_corners=False)[0, :, 0].T
        col = (col * F.grid_sample(ratio, (xy / pm.VIEW * 2 - 1)[None, None], align_corners=False)[0, 0, 0][:, None])
        col = (col * F.grid_sample(tint, (xy / pm.VIEW * 2 - 1)[None, None], align_corners=False)[0, :, 0].T.exp()).cpu().numpy()
        px, py = place[1].long().clamp(0, pm.VIEW - 1).cpu().numpy(), place[0].long().clamp(0, pm.VIEW - 1).cpu().numpy()
        core = ndimage.binary_erosion(s.inside, iterations=3)
        colour.append(col)
        soft = _blur(theirs * ma, 3.5) / _blur(ma, 3.5).clamp_min(1e-3)
        wide.append(F.grid_sample(soft, (xy / pm.VIEW * 2 - 1)[None, None], align_corners=False)[0, :, 0].T.cpu().numpy())
        bold.append(weight * np.sqrt(sees) * np.where(lamp, 0, calm)[y, x] * core[py, px])
        score.append(weight * np.sqrt(sees) * fits[y, x] * may * core[py, px])
        if look is not None:
            look[name] = {"shown": shown, "picture": s.rgb, "trust": good, "move": full.cpu().numpy(), "fits": fits}
    # one picture for each place: the best score, with the scores first made even over the paint so that the choice does not flicker
    score = _outvoted(np.stack(score), np.stack(bold), np.stack(wide))
    even = np.stack([_even(v, used, n) for v in score])
    power = np.where(score > 0.05, even, 0) ** 12
    share = power / np.maximum(power.sum(0), 1e-12)
    mix = np.clip((np.where(score > 0.05, even, 0).max(0) - 0.35) / 0.12, 0, 1)
    new = sum(c * v[:, None] for c, v in zip(colour, share))
    # the picture's drawing with the model's own broad brightness: a drawn side lies in its own shadow
    facts["painted"] = round(float((mix > 0.5).mean()), 3)
    if facts["painted"] < 0.02:
        return data, facts
    check()
    new, mix = _cracks(pos.cpu().numpy(), normal.cpu().numpy(), own, new, mix)
    out = np.zeros((n, n, 3), np.float32)
    out[used] = own * (1 - mix[:, None]) + new * mix[:, None]
    out = out[tuple(ndimage.distance_transform_edt(~used, return_distances=False, return_indices=True))]
    im = Image.fromarray((pm._screen(out.clip(0, 1)).clip(0, 1) * 255 + 0.5).astype(np.uint8))
    facts["done"], facts["seconds"] = True, round(time.monotonic() - began, 1)
    return glb.write(js, glb.with_pictures(js, blob, {first.base_index: (pm._png(im), "image/png")})), facts


def _outvoted(score, bold, wide):
    """Two pictures that show the same broad colour at a place are right, also where the model has another one: a leaf's green on a sleeve,
    earth on a trouser leg. `bold`: the score a picture would have if the model were not asked."""
    out = score.copy()
    for i in range(len(score)):
        for j in range(len(score)):
            if i != j:
                same = np.clip((0.16 - np.abs(wide[i] - wide[j]).max(1)) / 0.06, 0, 1)
                out[i] = np.maximum(out[i], bold[i] * same * np.clip((bold[j] - 0.2) / 0.2, 0, 1))
    return out


def _cracks(pos, normal, own, new, mix):
    """Unpainted places with paint all around them, close by and facing about the same way -> (paint, how much of it). A wide unpainted
    place stays the model's own, right up to its edge."""
    bare, done = np.nonzero(mix < 0.5)[0], np.nonzero(mix > 0.9)[0]
    if not len(bare) or len(done) < 12:
        return new, mix
    at = np.concatenate([pos, 0.03 * normal], 1)                                # so the two sides of a thin cloth are far apart
    some = np.random.default_rng(0).permutation(len(pos))[:60000]                # is it a crack? how much is painted around it
    full, all_ = (cKDTree(at[q]).query_ball_point(at[bare], CRACK, return_length=True) if len(q) else np.zeros(len(bare))
                  for q in (some[mix[some] > 0.5], some))
    much = np.clip((full / np.maximum(all_, 1) - 0.35) / 0.2, 0, 1) * (all_ >= 6)
    bare, much = bare[much > 0], much[much > 0]
    if not len(bare):
        return new, mix
    d, i = cKDTree(at[done]).query(at[bare], k=12)
    w = 1 / (d + 0.002) ** 2 * np.exp(-(np.abs(pm._screen(own[done][i]) - pm._screen(own[bare])[:, None]).max(-1) / 0.25) ** 2) + 1e-9
    new, mix = new.copy(), mix.copy()
    fill = (new[done][i] * w[..., None]).sum(1) / w.sum(1)[:, None]
    old = mix[bare][:, None]
    now = np.maximum(old, much[:, None])
    new[bare] = (new[bare] * old + fill * (now - old)) / np.maximum(now, 1e-6)
    mix[bare] = now[:, 0]
    return new, mix


def _even(v, used, n, s=3):
    full = np.zeros((n, n), np.float32)
    full[used] = v
    return (ndimage.gaussian_filter(full, s) / np.maximum(ndimage.gaussian_filter(used.astype(np.float32), s), 1e-4))[used]
