"""Generate PWA / desktop / mobile launcher icons for F/X PROTOCOL."""
from pathlib import Path
from PIL import Image, ImageDraw, ImageFont

OUT = Path(__file__).resolve().parents[1] / "app" / "icons"
OUT.mkdir(parents=True, exist_ok=True)

FONT_CANDIDATES = [
    "C:/Windows/Fonts/consolab.ttf",
    "C:/Windows/Fonts/arialbd.ttf",
    "C:/Windows/Fonts/segoeuib.ttf",
]


def font(size):
    for p in FONT_CANDIDATES:
        if Path(p).exists():
            return ImageFont.truetype(p, size)
    return ImageFont.load_default()


def build(size):
    s = 8  # supersampling
    S = size * s
    img = Image.new("RGBA", (S, S), (0, 0, 0, 0))
    d = ImageDraw.Draw(img)
    radius = int(S * 0.2)
    d.rounded_rectangle([0, 0, S - 1, S - 1], radius=radius, fill=(13, 19, 30, 255))
    d.rounded_rectangle(
        [int(S * .045), int(S * .045), S - int(S * .045) - 1, S - int(S * .045) - 1],
        radius=int(S * .16), outline=(36, 49, 70, 255), width=max(1, int(S * .012))
    )
    # subtle top glow
    for i in range(int(S * .3)):
        a = int(18 * (1 - i / (S * .3)))
        d.line([(0, i), (S, i)], fill=(77, 156, 255, a))

    f_main = font(int(S * .38))
    f_sub = font(int(S * .085))
    txt = "F/X"
    box = d.textbbox((0, 0), txt, font=f_main)
    tw, th = box[2] - box[0], box[3] - box[1]
    d.text(((S - tw) / 2 - box[0], (S - th) / 2 - box[1] - S * .045),
           txt, font=f_main, fill=(242, 181, 68, 255))
    sub = "PROTOCOL"
    b2 = d.textbbox((0, 0), sub, font=f_sub)
    w2 = b2[2] - b2[0]
    d.text(((S - w2) / 2 - b2[0], S * .76), sub, font=f_sub, fill=(132, 148, 171, 255))
    # gold underline
    d.rounded_rectangle(
        [int(S * .33), int(S * .70), int(S * .67), int(S * .70) + max(1, int(S * .012))],
        radius=int(S * .006), fill=(242, 181, 68, 255)
    )
    return img.resize((size, size), Image.LANCZOS)


for n in (192, 512):
    build(n).save(OUT / f"icon-{n}.png")
# maskable variant: extra padding so Android safe zone never crops the mark
mask = Image.new("RGBA", (512, 512), (13, 19, 30, 255))
inner = build(384)
mask.paste(inner, (64, 64), inner)
mask.save(OUT / "icon-maskable-512.png")
# Windows / Electron .ico
build(256).save(OUT / "fx.ico", sizes=[(16, 16), (32, 32), (48, 48), (64, 64), (128, 128), (256, 256)])
print("icons ->", OUT)
