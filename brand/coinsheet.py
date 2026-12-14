"""Build the hero "paper": a dense sheet of gold and silver coins engraved with US stock tickers
and crypto symbols. Blank coins come from local FLUX renders (raw/blank_gold.png, raw/blank_silver.png);
the engraving is drawn here, so every ticker is spelled right. Company logos are deliberately not used
(trademarks, implied affiliation): stocks get their ticker, crypto gets the freely used ₿ / Ξ-style marks.

python3 brand/coinsheet.py  ->  brand/raw/paper3.png  (picked up by process.py as the paper texture)
"""
import math
import os
import random

import numpy as np
from PIL import Image, ImageDraw, ImageFilter, ImageFont

HERE = os.path.dirname(__file__)
RAW = os.path.join(HERE, "raw")
W, H = 3200, 1800
rng = random.Random(7)

COPPER = "/System/Library/Fonts/Supplemental/Copperplate.ttc"
GEORGIA = "/System/Library/Fonts/Supplemental/Georgia Bold.ttf"

STOCKS = [("NVDA", "NASDAQ"), ("TSLA", "NASDAQ"), ("AAPL", "NASDAQ"), ("AMZN", "NASDAQ"), ("MSFT", "NASDAQ"),
          ("META", "NASDAQ"), ("GOOGL", "NASDAQ"), ("SPY", "NYSE ARCA"), ("JPM", "NYSE"), ("COIN", "NASDAQ")]
CRYPTO = [("BTC", "BITCOIN"), ("ETH", "ETHER"), ("BTC", "BITCOIN"), ("HYPE", "HYPERLIQUID"), ("USDG", "STABLECOIN")]


def load_coin(name):
    a = np.asarray(Image.open(os.path.join(RAW, name)).convert("RGB")).astype(np.float32)
    lum = a.mean(axis=2)
    ys, xs = np.where(lum > 40)
    cx, cy = (xs.min() + xs.max()) / 2, (ys.min() + ys.max()) / 2
    r = max(xs.max() - xs.min(), ys.max() - ys.min()) / 2 - 3
    box = (int(cx - r), int(cy - r), int(cx + r), int(cy + r))
    img = Image.fromarray(a.astype(np.uint8)).crop(box)
    s = img.size[0]
    yy, xx = np.mgrid[0:s, 0:s]
    d = np.hypot(xx - s / 2, yy - s / 2)
    alpha = np.clip((s / 2 - 1 - d) / 2, 0, 1)
    return img, alpha


def font(path, size, index=0):
    try:
        return ImageFont.truetype(path, size, index=index)
    except OSError:
        return ImageFont.truetype(GEORGIA, size)


def arc_text(draw, text, cx, cy, radius, size, start_deg, fnt):
    """Text along the top of a circle, letters rotated to follow it."""
    chars = list(text)
    widths = [fnt.getlength(c) for c in chars]
    total = sum(widths) + size * 0.25 * (len(chars) - 1)
    ang = math.radians(start_deg) - total / radius / 2
    for c, w in zip(chars, widths):
        a = ang + w / radius / 2
        x, y = cx + radius * math.sin(a), cy - radius * math.cos(a)
        tile = Image.new("L", (size * 2, size * 2), 0)
        ImageDraw.Draw(tile).text((size, size), c, font=fnt, fill=255, anchor="mm")
        tile = tile.rotate(-math.degrees(a), resample=Image.BICUBIC)
        draw._image.paste(255, (int(x - size), int(y - size)), tile)
        ang += (w + size * 0.25) / radius


def btc_mark(d, cx, cy, s):
    f = font(GEORGIA, int(s * 1.25))
    d.text((cx, cy), "B", font=f, fill=255, anchor="mm")
    bw, bh = s * 0.07, s * 0.2
    for dx in (-s * 0.12, s * 0.1):
        d.rectangle([cx + dx - bw / 2, cy - s * 0.62 - bh / 2, cx + dx + bw / 2, cy - s * 0.62 + bh / 2], fill=255)
        d.rectangle([cx + dx - bw / 2, cy + s * 0.62 - bh / 2, cx + dx + bw / 2, cy + s * 0.62 + bh / 2], fill=255)


def eth_mark(d, cx, cy, s):
    t, m, b, w = cy - s * 0.75, cy + s * 0.12, cy + s * 0.78, s * 0.48
    d.polygon([(cx, t), (cx + w, m - s * 0.05), (cx, m + s * 0.18), (cx - w, m - s * 0.05)], fill=255)
    d.polygon([(cx, m + s * 0.32), (cx + w, m + s * 0.08), (cx, b), (cx - w, m + s * 0.08)], fill=255)
    d.line([(cx - w, m - s * 0.05), (cx, m - s * 0.22), (cx + w, m - s * 0.05)], fill=0, width=max(2, int(s * 0.05)))


def design(size, kind, ticker, sub):
    """Return a float mask (0..1) of the engraving for a coin of `size` px."""
    m = Image.new("L", (size, size), 0)
    d = ImageDraw.Draw(m)
    c = size / 2
    ring = size * 0.40
    d.ellipse([c - ring, c - ring, c + ring, c + ring], outline=255, width=max(2, size // 110))
    small = font(COPPER, int(size * 0.07), 1)
    arc_text(d, sub, c, c, size * 0.335, int(size * 0.07), 0, small)
    stars = "*  *  *"
    d.text((c, c + size * 0.33), stars, font=small, fill=255, anchor="mm")
    if ticker == "BTC":
        btc_mark(d, c, c - size * 0.02, size * 0.28)
    elif ticker == "ETH":
        eth_mark(d, c, c - size * 0.02, size * 0.3)
    else:
        n = len(ticker)
        f = font(COPPER, int(size * (0.25 if n <= 3 else 0.2 if n == 4 else 0.165)), 2)
        d.text((c, c - size * 0.01), ticker, font=f, fill=255, anchor="mm")
        d.line([(c - size * 0.16, c + size * 0.13), (c + size * 0.16, c + size * 0.13)], fill=255, width=max(2, size // 140))
    rot = rng.uniform(-28, 28)
    m = m.rotate(rot, resample=Image.BICUBIC)
    return np.asarray(m).astype(np.float32) / 255


def engrave(coin_rgb, mask):
    """Raised relief: height from the blurred mask, lit from the top left like the FLUX coins."""
    h = np.asarray(Image.fromarray((mask * 255).astype(np.uint8)).filter(ImageFilter.GaussianBlur(max(1.2, mask.shape[0] / 260)))).astype(np.float32) / 255
    gy, gx = np.gradient(h)
    k = mask.shape[0] / 9
    shade = (-gx * -0.7 + -gy * -0.7) * k        # light from top left
    out = coin_rgb * (1 + np.clip(shade, -0.55, 0.55)[..., None])
    out = out * (1 - 0.10 * h[..., None]) + 18 * h[..., None]   # relief catches a little more light
    return np.clip(out, 0, 255)


def main():
    gold, ga = load_coin("blank_gold.png")
    if os.path.exists(os.path.join(RAW, "blank_silver.png")):
        silver, sa = load_coin("blank_silver.png")
    else:  # fallback: desaturate the gold blank into silver
        g = np.asarray(gold).astype(np.float32)
        l = g.mean(axis=2, keepdims=True)
        silver, sa = Image.fromarray(np.clip(l * np.array([0.98, 1.0, 1.05]) * 1.05, 0, 255).astype(np.uint8)), ga
    # dark felt background
    bg = np.zeros((H, W, 3), np.float32) + np.array([16, 34, 26], np.float32)
    bg += np.random.default_rng(1).normal(0, 4, (H, W, 1))
    canvas = Image.fromarray(np.clip(bg, 0, 255).astype(np.uint8)).convert("RGBA")

    pts = []
    step = 205
    for row in range(-1, H // int(step * 0.86) + 2):
        for col in range(-1, W // step + 2):
            x = col * step + (step / 2 if row % 2 else 0) + rng.uniform(-40, 40)
            y = row * step * 0.86 + rng.uniform(-40, 40)
            pts.append((x, y))
    rng.shuffle(pts)

    for i, (x, y) in enumerate(pts):
        is_crypto = rng.random() < 0.38
        ticker, sub = rng.choice(CRYPTO if is_crypto else STOCKS)
        base, alpha = (silver, sa) if (is_crypto and rng.random() < 0.7) or (not is_crypto and rng.random() < 0.15) else (gold, ga)
        size = int(rng.uniform(220, 300))
        rgb = np.asarray(base.resize((size, size), Image.LANCZOS)).astype(np.float32)
        a = np.asarray(Image.fromarray((alpha * 255).astype(np.uint8)).resize((size, size), Image.LANCZOS)).astype(np.float32) / 255
        rgb = engrave(rgb, design(size, "c" if is_crypto else "s", ticker, sub))
        if base is gold:
            rgb = rgb * np.array([1.10, 0.98, 0.72]) * 1.04  # warmer, richer gold
        rgb *= rng.uniform(0.86, 1.06)            # tarnish variation
        coin = Image.fromarray(np.dstack([np.clip(rgb, 0, 255), a * 255]).astype(np.uint8), "RGBA")
        shadow = Image.new("RGBA", coin.size, (0, 0, 0, 0))
        shadow.putalpha(Image.fromarray((a * 150).astype(np.uint8)).filter(ImageFilter.GaussianBlur(9)))
        px, py = int(x - size / 2), int(y - size / 2)
        canvas.paste(Image.new("RGBA", coin.size, (0, 0, 0, 255)), (px + 8, py + 12), shadow)
        canvas.paste(coin, (px, py), coin)
    canvas.convert("RGB").save(os.path.join(RAW, "paper3.png"))
    print("wrote", os.path.join(RAW, "paper3.png"), len(pts), "coins")


if __name__ == "__main__":
    main()
