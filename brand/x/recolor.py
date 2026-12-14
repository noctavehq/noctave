"""Recolor the bank app icon to the Noctave palette: vault navy tile, brass emblem and rim."""
import numpy as np
from PIL import Image, ImageDraw, ImageFilter
src = Image.open("brand/raw/icon_src.jpg").convert("RGB")
W = src.width
L = np.asarray(src.convert("L")).astype(np.float32) / 255

def gradmap(l, stops):
    xs = [s[0] for s in stops]; cols = np.array([s[1] for s in stops], np.float32)
    out = np.zeros(l.shape + (3,), np.float32)
    for c in range(3): out[..., c] = np.interp(l, xs, cols[:, c])
    return out

# luminance is stretched so the darkest leather reads as deep vault and highlights stay crisp
lo, hi = np.percentile(L, 1), np.percentile(L, 99.7)
l = np.clip((L - lo) / (hi - lo), 0, 1)
navy = gradmap(l, [(0, (5, 9, 19)), (.35, (13, 21, 38)), (.6, (27, 40, 70)), (.85, (52, 70, 110)), (1, (120, 135, 170))])
brass = gradmap(l, [(0, (40, 28, 12)), (.3, (110, 82, 44)), (.55, (178, 144, 92)), (.78, (217, 189, 134)), (1, (250, 236, 200))])

# emblem mask drawn from the icon's own geometry at 4x; rim and bevel highlights follow the image's light
S = 4; m = Image.new("L", (W * S, W * S), 0); d = ImageDraw.Draw(m)
k = lambda *v: [x * S for x in v]
d.polygon(k(368, 188, 516, 277, 220, 277), fill=255)           # pediment
d.rectangle(k(239, 287, 497, 305), fill=255)                   # entablature
for x0, x1 in ((253, 301), (343, 393), (433, 483)):             # column caps, shafts, bases
    d.rectangle(k(x0, 308, x1, 320), fill=255)
    d.rectangle(k(x0 + 5, 318, x1 - 5, 438), fill=255)
    d.rectangle(k(x0, 434, x1, 447), fill=255)
d.rectangle(k(232, 449, 504, 476), fill=255)                   # steps
d.rectangle(k(219, 477, 518, 502), fill=255)
emb = m.resize((W, W), Image.LANCZOS)
core = np.asarray(emb.filter(ImageFilter.GaussianBlur(1.0))).astype(np.float32) / 255
zone = np.asarray(emb.filter(ImageFilter.MaxFilter(7)).filter(ImageFilter.GaussianBlur(1.5))).astype(np.float32) / 255
band = Image.new("L", (W * S, W * S), 0)
ImageDraw.Draw(band).rounded_rectangle(k(123, 113, 613, 599), radius=67 * S, outline=255, width=19 * S)
band = np.asarray(band.resize((W, W), Image.LANCZOS).filter(ImageFilter.GaussianBlur(2))).astype(np.float32) / 255
ss = lambda e0, e1, x: np.clip((x - e0) / (e1 - e0), 0, 1) ** 2 * (3 - 2 * np.clip((x - e0) / (e1 - e0), 0, 1))
light = ss(.42, .72, l)
rim = Image.fromarray((band * ss(.2, .46, l) * 255).astype(np.uint8))
rim = rim.filter(ImageFilter.MinFilter(3)).filter(ImageFilter.MaxFilter(3)).filter(ImageFilter.GaussianBlur(.6))  # drop isolated specks
a = np.maximum(core, np.maximum(zone * light, np.asarray(rim).astype(np.float32) / 255))
m = Image.fromarray((a * 255).astype(np.uint8))
a = a[..., None]

out = navy * (1 - a) + brass * a
img = Image.fromarray(out.clip(0, 255).astype(np.uint8))
big = img.resize((1024, 1024), Image.LANCZOS).filter(ImageFilter.UnsharpMask(1.6, 60, 2))
big.save("brand/x/noctave-icon-1024.png")
big.resize((400, 400), Image.LANCZOS).save("brand/x/noctave-x-avatar-400.png")
# circular preview, how X will crop it
pv = big.resize((400, 400), Image.LANCZOS).convert("RGBA")
cm = Image.new("L", (400, 400), 0); ImageDraw.Draw(cm).ellipse((0, 0, 399, 399), fill=255)
bg = Image.new("RGBA", (400, 400), (0, 0, 0, 0)); bg.paste(pv, (0, 0), cm)
bg.save("brand/x/_preview-circle.png")
m.save("brand/x/_mask.png")
print("ok")

