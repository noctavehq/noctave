"""Hero "paper": a newspaper closing-prices page set from real closes (brand/data/closes.json).

python3 brand/newspaper.py  ->  brand/raw/paper4.png
"""
import datetime as dt
import json
import os
import random

import numpy as np
from PIL import Image, ImageDraw, ImageFilter, ImageFont

HERE = os.path.dirname(__file__)
W, H = 3200, 1500
PAPER = (238, 232, 216)
INK = (28, 26, 23)
SUP = "/System/Library/Fonts/Supplemental/"
f_reg = ImageFont.truetype(SUP + "Times New Roman.ttf", 25)
f_bold = ImageFont.truetype(SUP + "Times New Roman Bold.ttf", 25)
f_small = ImageFont.truetype(SUP + "Times New Roman.ttf", 21)
f_letter = ImageFont.truetype(SUP + "Times New Roman Bold.ttf", 30)
f_mast = ImageFont.truetype(SUP + "Didot.ttc", 120, index=0)
f_date = ImageFont.truetype(SUP + "Times New Roman Italic.ttf", 28)

data = json.load(open(os.path.join(HERE, "data", "closes.json")))
day = dt.datetime.fromtimestamp(next(iter(data.values()))["ts"], dt.timezone.utc).strftime("%A, %B %-d, %Y")
syms = sorted(data)

img = Image.new("RGB", (W, H), PAPER)
d = ImageDraw.Draw(img)
M = 72

# masthead
d.line([(M, 58), (W - M, 58)], fill=INK, width=5)
d.line([(M, 68), (W - M, 68)], fill=INK, width=1)
d.text((W / 2, 150), "Closing Prices", font=f_mast, fill=INK, anchor="mm")
d.line([(M, 228), (W - M, 228)], fill=INK, width=1)
d.text((M, 252), "New York Stock Exchange and Nasdaq, composite transactions", font=f_date, fill=INK, anchor="lm")
d.text((W - M, 252), f"{day}, 4:00 p.m. Eastern", font=f_date, fill=INK, anchor="rm")
d.line([(M, 276), (W - M, 276)], fill=INK, width=3)

# columns
COLS, GAP = 6, 34
cw = (W - 2 * M - GAP * (COLS - 1)) / COLS
top, rowh = 300, 30.2
rows = int((H - 60 - top - 34) // rowh)

entries, last = [], None
for s in syms:
    L = s[0]
    if L != last:
        entries.append(("L", L)); last = L
    entries.append(("S", s))


def spark(x, y, w, h, vals):
    lo, hi = min(vals), max(vals)
    span = (hi - lo) or 1
    pts = [(x + i * w / (len(vals) - 1), y + h - (v - lo) / span * h) for i, v in enumerate(vals)]
    d.line(pts, fill=INK, width=2)


i = 0
for c in range(COLS):
    x0 = M + c * (cw + GAP)
    if c:
        d.line([(x0 - GAP / 2, top - 6), (x0 - GAP / 2, H - 64)], fill=INK, width=1)
    # column heads
    d.text((x0, top + 8), "Stock", font=f_small, fill=INK, anchor="lm")
    d.text((x0 + cw * 0.56, top + 8), "Close", font=f_small, fill=INK, anchor="rm")
    d.text((x0 + cw * 0.78, top + 8), "Chg", font=f_small, fill=INK, anchor="rm")
    d.text((x0 + cw, top + 8), "5 days", font=f_small, fill=INK, anchor="rm")
    d.line([(x0, top + 24), (x0 + cw, top + 24)], fill=INK, width=1)
    y = top + 34
    for _ in range(rows):
        if i >= len(entries):
            break
        kind, v = entries[i]; i += 1
        cy = y + rowh / 2
        if kind == "L":
            d.text((x0, cy + 2), v, font=f_letter, fill=INK, anchor="lm")
            d.line([(x0 + 30, cy + 2), (x0 + cw, cy + 2)], fill=INK, width=1)
        else:
            q = data[v]
            chg = q["close"] - q["prev"]
            d.text((x0, cy), v.replace("-", "."), font=f_bold, fill=INK, anchor="lm")
            d.text((x0 + cw * 0.56, cy), f"{q['close']:,.2f}", font=f_reg, fill=INK, anchor="rm")
            sign = "+" if chg >= 0 else "−"
            d.text((x0 + cw * 0.78, cy), f"{sign}{abs(chg):.2f}", font=f_reg, fill=INK, anchor="rm")
            spark(x0 + cw * 0.84, cy - 8, cw * 0.16, 15, q["week"])
        y += rowh

d.line([(M, H - 54), (W - M, H - 54)], fill=INK, width=1)
d.text((W / 2, H - 34), "Prices are the last regular-session trade. The weekend begins here.", font=f_date, fill=INK, anchor="mm")

# print feel: ink spread, paper grain, uneven tone, a soft fold
a = np.asarray(img.filter(ImageFilter.GaussianBlur(0.45))).astype(np.float32)
rng = np.random.default_rng(3)
grain = rng.normal(0, 5, (H, W, 1))
blot = np.asarray(Image.fromarray((rng.random((18, 32)) * 255).astype(np.uint8)).resize((W, H), Image.BICUBIC)).astype(np.float32)[..., None] / 255
a = a + grain - 10 * (blot - 0.5)
xx = np.arange(W)[None, :, None]
a *= 1 - 0.05 * np.exp(-((xx - W * 0.5) / 18) ** 2)       # centre fold
a = a * (1 - 0.06 * ((np.abs(xx - W / 2) / (W / 2)) ** 3))  # edges slightly darker
Image.fromarray(np.clip(a, 0, 255).astype(np.uint8)).save(os.path.join(HERE, "raw", "paper4.png"))
print("wrote raw/paper4.png", len(syms), "symbols,", day)
