#!/usr/bin/env python3
"""PNG delle schermate -> WebP in docs/img, più il mockup (PC con il telefono
davanti) in chiaro e in scuro per il README e la guida.
Uso: python3 docs/screenshots/converti.py <cartella con png/>"""
import os, sys
from PIL import Image, ImageDraw, ImageFilter

SRC = os.path.join(sys.argv[1], "png")
IMG = os.path.join(os.path.dirname(os.path.abspath(__file__)), "..", "img")


def save(im, name, width=None):
    if width and im.width > width:
        im = im.resize((width, round(im.height * width / im.width)), Image.LANCZOS)
    im.convert("RGB").save(os.path.join(IMG, name + ".webp"), "WEBP", quality=82, method=6)


def rounded(im, r):
    m = Image.new("L", im.size, 0)
    ImageDraw.Draw(m).rounded_rectangle((0, 0, im.width - 1, im.height - 1), r, fill=255)
    out = im.convert("RGBA"); out.putalpha(m)
    return out


def mockup(pc_name, tel_name, out, bg):
    pc = Image.open(os.path.join(SRC, pc_name + ".png")).convert("RGB")
    tel = Image.open(os.path.join(SRC, tel_name + ".png")).convert("RGB")
    tel = tel.resize((300, round(tel.height * 300 / tel.width)), Image.LANCZOS)
    tel = tel.crop((0, 0, tel.width, min(tel.height, 640)))
    W, H = pc.width + 160, pc.height + 140
    canvas = Image.new("RGBA", (W, H), bg)
    def drop(img, x, y, r):
        sh = Image.new("RGBA", (img.width + 80, img.height + 80), (0, 0, 0, 0))
        ImageDraw.Draw(sh).rounded_rectangle((40, 50, img.width + 40, img.height + 50), r, fill=(0, 0, 0, 70))
        canvas.alpha_composite(sh.filter(ImageFilter.GaussianBlur(18)), (x - 40, y - 40))
        canvas.alpha_composite(rounded(img, r), (x, y))
    drop(pc, 40, 40, 14)
    # Telefono: cornice scura con gli angoli tondi
    frame = Image.new("RGB", (tel.width + 24, tel.height + 24), (20, 22, 26))
    frame.paste(rounded(tel, 26), (12, 12), rounded(tel, 26))
    drop(frame, W - frame.width - 30, H - frame.height - 20, 36)
    save(canvas, out)


os.makedirs(IMG, exist_ok=True)
for f in sorted(os.listdir(SRC)):
    name = f[:-4]
    im = Image.open(os.path.join(SRC, f))
    save(im, name, 620 if name.startswith("telefono") else 1360)
mockup("oggi", "telefono-oggi", "mockup-chiaro", (236, 238, 242, 255))
mockup("oggi-scuro", "telefono-oggi-scuro", "mockup-scuro", (24, 26, 31, 255))
print("immagini in", os.path.normpath(IMG))
