"""Turn brand/raw renders into web assets in ../assets (Closing Prices concept)."""
import os
import sys
import numpy as np
from PIL import Image

RAW = os.path.join(os.path.dirname(__file__), "raw")
OUT = os.path.join(os.path.dirname(__file__), "..", "assets")
os.makedirs(OUT, exist_ok=True)
PAINTING = sys.argv[1] if len(sys.argv) > 1 else "nocturne_a"   # pick the best nocturne


def open_rgb(n):
    p = os.path.join(RAW, n + ".png")
    return Image.open(p).convert("RGB") if os.path.exists(p) else None


def save(img, name, w, q=86):
    if img.width > w:
        img = img.resize((w, round(img.height * w / img.width)), Image.LANCZOS)
    img.save(os.path.join(OUT, name), "WEBP", quality=q, method=6)


paper = open_rgb("paper4")
save(paper, "paper.webp", 3200, 88)
save(paper, "paper-sm.webp", 640, 70)

painting = open_rgb(PAINTING)
if painting:
    from PIL import ImageFilter
    big = painting if painting.width >= 2560 else painting.resize((painting.width * 2, painting.height * 2), Image.LANCZOS)
    big = big.filter(ImageFilter.UnsharpMask(radius=2.2, percent=90, threshold=2))
    save(big, "painting.webp", 3072, 90)
    w, h = painting.size  # 5:4 crop for the feature card, centred
    cw = int(h * 5 / 4)
    save(painting.crop(((w - cw) // 2, 0, (w + cw) // 2, h)), "card.webp", 1400)

sky = open_rgb("nightsky")
if sky:
    save(sky, "nightsky.webp", 2048)

moon = open_rgb("moon")
if moon:
    a = np.asarray(moon).astype(np.float32)
    lum = a.max(axis=2)
    alpha = np.clip((lum - 18) / 50, 0, 1)
    ys, xs = np.where(alpha > .05)
    pad = 24
    box = (max(0, xs.min() - pad), max(0, ys.min() - pad), xs.max() + pad, ys.max() + pad)
    side = max(box[2] - box[0], box[3] - box[1])
    cx, cy = (box[0] + box[2]) // 2, (box[1] + box[3]) // 2
    sq = (cx - side // 2, cy - side // 2, cx + side // 2, cy + side // 2)
    rgba = Image.fromarray(np.dstack([a, alpha * 255]).astype(np.uint8), "RGBA").crop(sq).resize((640, 640), Image.LANCZOS)
    rgba.save(os.path.join(OUT, "moon.webp"), "WEBP", quality=90, method=6)

for f in sorted(os.listdir(OUT)):
    print(f"{f:16s} {os.path.getsize(os.path.join(OUT, f)) // 1024} KB")
