"""Build bank-lore assets from the FLUX renders in raw/."""
import numpy as np
from PIL import Image, ImageFilter
R = "brand/raw/"; A = "assets/"

def sharp(im, scale=1.5):
    im = im.resize((int(im.width * scale), int(im.height * scale)), Image.LANCZOS)
    return im.filter(ImageFilter.UnsharpMask(radius=2, percent=80, threshold=2))

def save(im, name, w, q=86):
    if im.width > w:
        im = im.resize((w, round(im.height * w / im.width)), Image.LANCZOS)
    im.save(A + name, "WEBP", quality=q, method=6)
    print(name, im.size)

def degreen(im):
    """Turn green banker's-lamp shades into brass (palette has no green)."""
    a = np.asarray(im.convert("HSV")).astype(np.int16)
    h, s = a[..., 0], a[..., 1]
    m = (h > 55) & (h < 120) & (s > 60)
    a[..., 0] = np.where(m, 28, h)
    return Image.fromarray(a.astype(np.uint8), "HSV").convert("RGB")

f = Image.open(R + "bank_facade.png").convert("RGB")
w, h = f.size
cw = int(h * 0.8)  # 4:5 portrait, centred on the portico
save(sharp(f.crop(((w - cw) // 2, 0, (w + cw) // 2, h))), "b-facade.webp", 1300)
hall = degreen(Image.open(R + "bank_hall.png").convert("RGB"))
save(sharp(hall), "b-hall.webp", 2000)
save(sharp(Image.open(R + "bank_vault.png").convert("RGB")), "b-vault.webp", 2000)
save(sharp(f), "b-street.webp", 2000)
save(sharp(Image.open(R + "nightsky.png").convert("RGB")), "b-sky.webp", 2000)
