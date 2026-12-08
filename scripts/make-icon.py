#!/usr/bin/env python3
"""Genera le icone di Raptor (serve Pillow): l'impronta del raptor a due dita,
che forma una spunta, in pixel bianchi su fondo scuro.

Regola dei pixel: le icone stanno su una griglia di 32 (il disegno è largo 25),
ogni pixel lascia 1/8 di spazio verso il successivo.

Scrive backend/public/icons/* e le icone Android (adaptive, monocromatica,
notifica). Uso: python3 scripts/make-icon.py"""
import os
from PIL import Image, ImageDraw

HERE = os.path.dirname(os.path.abspath(__file__))
ROOT = os.path.dirname(HERE)
WEB = os.path.join(ROOT, "backend", "public", "icons")
RES = os.path.join(ROOT, "android", "app", "src", "main", "res")

BG = "#15191F"
INK = "#F0F0F5"

# X = pixel acceso. Dito corto a sinistra, dito lungo a destra, tallone in basso,
# un artiglio staccato in punta a ogni dito.
FOOT = """
........................X
......................XX.
.....................XXX.
....................XXX..
X..................XXXX..
XX..................XXX..
XXX..................X...
XXX...............XX.....
XXXX.............XXX.....
XXX.............XXXX.....
...............XXXXX.....
...X..........XXXXX......
..XXX.........XXXXX......
..XXXX.......XXXXX.......
..XXXX.......XXXX........
...XXXX.....XXXXX........
...XXXX....XXXXX.........
...XXXXX...XXXX..........
....XXXX..XXXXX..........
.....XXXX.XXXX...........
.....XXXXXXXXX...........
.....XXXXXXXX............
.....XXXXXXXX............
.....XXXXXXXX............
......XXXXXX.............
......XXXXXX.............
.......XXXXX.............
........XX...............
"""
ROWS = FOOT.strip("\n").split("\n")
W, H = len(ROWS[0]), len(ROWS)
CELLS = [(x, y) for y, r in enumerate(ROWS) for x, c in enumerate(r) if c == "X"]
GAP = 1 / 8


def path(size, ox, oy):
    """Un rettangolo per pixel, lato `size`, con lo spazio tra un pixel e l'altro."""
    s = size * (1 - GAP)
    return "".join("M%s %sh%sv%sh-%sz" % (fmt(ox + x * size), fmt(oy + y * size), fmt(s), fmt(s), fmt(s))
                   for x, y in CELLS)


def fmt(v):
    return ("%.3f" % v).rstrip("0").rstrip(".")


def png(S, box, rounded, transparent=False, color=INK):
    """Icona quadrata S×S: il disegno occupa `box` del lato."""
    k = 4
    img = Image.new("RGBA", (S * k, S * k), (0, 0, 0, 0))
    d = ImageDraw.Draw(img)
    if not transparent:
        if rounded:
            d.rounded_rectangle((0, 0, S * k - 1, S * k - 1), radius=S * k * 0.22, fill=BG)
        else:
            d.rectangle((0, 0, S * k, S * k), fill=BG)
    cell = S * k * box / max(W, H)
    ox, oy = (S * k - W * cell) / 2, (S * k - H * cell) / 2
    for x, y in CELLS:
        d.rectangle((ox + x * cell, oy + y * cell, ox + (x + 1 - GAP) * cell, oy + (y + 1 - GAP) * cell), fill=color)
    return img.resize((S, S), Image.LANCZOS)


def svg():
    S, box = 512, 0.66
    cell = S * box / max(W, H)
    ox, oy = (S - W * cell) / 2, (S - H * cell) / 2
    return ('<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 512 512">'
            '<rect width="512" height="512" rx="112" fill="%s"/>'
            '<path d="%s" fill="%s"/></svg>\n' % (BG.lower(), path(cell, ox, oy), INK.lower()))


def mark():
    """Solo la sagoma, senza fondo: il segno nell'header desktop la usa come
    maschera e la colora coi token di AUROR, così segue il tema."""
    return ('<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 %s %s">'
            '<path d="%s"/></svg>\n' % (W, H, path(1, 0, 0)))


def vector(dp, viewport, box, color):
    """Vector drawable Android: il disegno occupa `box` del viewport, centrato."""
    cell = viewport * box / max(W, H)
    ox, oy = (viewport - W * cell) / 2, (viewport - H * cell) / 2
    return ('<vector xmlns:android="http://schemas.android.com/apk/res/android"\n'
            '    android:width="%sdp" android:height="%sdp" android:viewportWidth="%s" android:viewportHeight="%s">\n'
            '    <!-- Generato da scripts/make-icon.py -->\n'
            '    <path android:fillColor="%s"\n        android:pathData="%s" />\n'
            '</vector>\n' % (dp, dp, viewport, viewport, color, path(cell, ox, oy)))


def write(p, text):
    with open(p, "w") as f:
        f.write(text)


if __name__ == "__main__":
    os.makedirs(WEB, exist_ok=True)
    write(os.path.join(WEB, "icon.svg"), svg())
    write(os.path.join(WEB, "mark.svg"), mark())
    png(512, 0.66, True).save(os.path.join(WEB, "icon-512.png"))
    png(192, 0.66, True).save(os.path.join(WEB, "icon-192.png"))
    # maskable: il disegno deve stare nel cerchio centrale (80%)
    png(512, 0.52, False).save(os.path.join(WEB, "icon-maskable-512.png"))
    # badge delle notifiche: solo la sagoma, il sistema la colora
    png(96, 0.86, False, transparent=True, color="#FFFFFF").save(os.path.join(WEB, "badge.png"))
    # Android adaptive: 108dp, zona sicura 66dp
    write(os.path.join(RES, "drawable", "ic_launcher_foreground.xml"), vector(108, 108, 0.54, "#FFF0F0F5"))
    write(os.path.join(RES, "drawable", "ic_launcher_monochrome.xml"), vector(108, 108, 0.54, "#FFFFFFFF"))
    write(os.path.join(RES, "drawable", "ic_stat.xml"), vector(24, 24, 0.92, "#FFFFFFFF"))
    print("ok")
