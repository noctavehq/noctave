"""X avatar: brass bank emblem with crisp vector edges on full-bleed vault-navy leather.
Texture and emboss inside the emblem come from brand/raw/icon_src.jpg; the outline is vector."""
import sys
import numpy as np
from PIL import Image, ImageDraw, ImageFilter

N = int(sys.argv[1]) if len(sys.argv) > 1 else 2048
src = Image.open("brand/raw/icon_src.jpg").convert("L")
CX, CY, HALF = 368, 345, 250          # emblem centre and half-span in source px
K = 0.8 * N / (2 * HALF)               # source px -> output px
T = lambda x, y: ((x - (CX - HALF)) * K + 0.1 * N, (y - (CY - HALF)) * K + 0.1 * N)

# source luminance resampled into output space
inv = (1 / K, 0, (CX - HALF) - 0.1 * N / K, 0, 1 / K, (CY - HALF) - 0.1 * N / K)
lum = np.asarray(src.transform((N, N), Image.AFFINE, inv, resample=Image.BICUBIC)).astype(np.float32) / 255
lum = np.asarray(Image.fromarray((lum * 255).astype(np.uint8)).filter(ImageFilter.MedianFilter(3))).astype(np.float32) / 255

def gradmap(l, stops):
    xs = [s[0] for s in stops]; cols = np.array([s[1] for s in stops], np.float32)
    return np.stack([np.interp(l, xs, cols[:, c]) for c in range(3)], -1)

# emblem outline, drawn at 4x output resolution and shrunk 1.5 source px so no bevel line leaks
S = 4; inset = 1.5
def poly(pts): return [(T(x, y)[0] * S, T(x, y)[1] * S) for x, y in pts]
def rect(x0, y0, x1, y1): return poly([(x0 + inset, y0 + inset), (x1 - inset, y0 + inset), (x1 - inset, y1 - inset), (x0 + inset, y1 - inset)])
m = Image.new("L", (N * S, N * S), 0); d = ImageDraw.Draw(m)
d.polygon(poly([(368, 188 + inset * 1.8), (516 - inset * 2.2, 277 - inset), (220 + inset * 2.2, 277 - inset)]), fill=255)
d.polygon(rect(239, 287, 497, 305), fill=255)
for x0, x1 in ((253, 301), (343, 393), (433, 483)):
    d.polygon(rect(x0, 308, x1, 320), fill=255)
    d.polygon(rect(x0 + 5, 318, x1 - 5, 438), fill=255)
    d.polygon(rect(x0, 434, x1, 447), fill=255)
d.polygon(rect(232, 449, 504, 476), fill=255)
d.polygon(rect(219, 477, 518, 502), fill=255)
mask = m.resize((N, N), Image.LANCZOS)
a = np.asarray(mask).astype(np.float32) / 255

# brass material from the source emboss, stretched over the emblem's own range
inside = lum[a > .9]
lo, hi = np.percentile(inside, 2), np.percentile(inside, 99.5)
l = np.clip((lum - lo) / (hi - lo), 0, 1)
brass = gradmap(l, [(0, (70, 50, 22)), (.3, (128, 97, 54)), (.6, (184, 150, 98)), (.85, (220, 192, 138)), (1, (246, 230, 190))])
# bevel: darker rim just inside the edge, lighter on the upper-left faces
er = np.asarray(mask.filter(ImageFilter.MinFilter(max(3, round(7 * N / 1024) | 1))).filter(ImageFilter.GaussianBlur(2.5 * N / 1024))).astype(np.float32) / 255
brass *= (0.72 + 0.28 * er)[..., None]
hl = np.asarray(mask.filter(ImageFilter.GaussianBlur(3 * N / 1024)).transform((N, N), Image.AFFINE, (1, 0, 2 * N / 1024, 0, 1, 2 * N / 1024))).astype(np.float32) / 255
brass += (np.clip(a - hl, 0, 1) * 70)[..., None]

# full-bleed navy leather
rng = np.random.default_rng(7)
grain = rng.normal(0, 1, (N, N)).astype(np.float32)
grain = np.asarray(Image.fromarray((grain * 18 + 128).clip(0, 255).astype(np.uint8)).filter(ImageFilter.GaussianBlur(.7 * N / 1024))).astype(np.float32) - 128
yy, xx = np.mgrid[0:N, 0:N] / N
glow = 1.0 + .35 * np.exp(-(((xx - .62) ** 2 + (yy - .3) ** 2) / .12)) - .45 * np.clip(np.hypot(xx - .5, yy - .5) - .25, 0, 1)
base = np.array([13, 21, 38], np.float32)
bg = base * glow[..., None] + grain[..., None] * .5
# soft drop shadow under the emblem
sh = np.asarray(mask.transform((N, N), Image.AFFINE, (1, 0, 0, 0, 1, -10 * N / 1024)).filter(ImageFilter.GaussianBlur(14 * N / 1024))).astype(np.float32) / 255
bg *= (1 - .65 * sh)[..., None]

out = bg * (1 - a[..., None]) + brass * a[..., None]
img = Image.fromarray(out.clip(0, 255).astype(np.uint8))
img.save(f"brand/x/noctave-icon-{N}.png")
img.resize((400, 400), Image.LANCZOS).save("brand/x/noctave-x-avatar-400.png")
pv = img.resize((400, 400), Image.LANCZOS).convert("RGBA")
cm = Image.new("L", (400, 400), 0); ImageDraw.Draw(cm).ellipse((0, 0, 399, 399), fill=255)
o = Image.new("RGBA", (400, 400), (0, 0, 0, 0)); o.paste(pv, (0, 0), cm); o.save("brand/x/_preview-circle.png")

# transparent emblem (background removed), cropped tight
rgba = np.dstack([brass.clip(0, 255), a * 255]).astype(np.uint8)
em = Image.fromarray(rgba, "RGBA"); em = em.crop(em.getbbox())
em.save(f"brand/x/noctave-emblem-{N}.png")
print("ok", img.size, em.size)
