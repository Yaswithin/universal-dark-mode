from PIL import Image, ImageDraw
import os
OUT = os.path.join(os.path.dirname(__file__), '..', 'extension', 'icons')
os.makedirs(OUT, exist_ok=True)

def draw(size, variant):
    S = size * 8                                  # supersample for smooth edges
    im = Image.new('RGBA', (S, S), (0, 0, 0, 0))
    d = ImageDraw.Draw(im)
    if variant == 'on':
        bg, bg2, moon, star = (20, 26, 43), (31, 40, 66), (110, 168, 254), (232, 236, 246)
    else:
        bg, bg2, moon, star = (58, 62, 72), (72, 77, 89), (150, 156, 168), (190, 195, 205)
    r = int(S * 0.22)
    d.rounded_rectangle([0, 0, S - 1, S - 1], radius=r, fill=bg)
    # subtle top-light layer
    layer = Image.new('RGBA', (S, S), (0, 0, 0, 0))
    ld = ImageDraw.Draw(layer)
    ld.rounded_rectangle([0, 0, S - 1, int(S * 0.55)], radius=r, fill=bg2 + (150,))
    mask = Image.new('L', (S, S), 0)
    ImageDraw.Draw(mask).rounded_rectangle([0, 0, S - 1, S - 1], radius=r, fill=255)
    im = Image.composite(Image.alpha_composite(im, layer), im, mask)
    d = ImageDraw.Draw(im)
    # crescent = big disc minus offset disc
    cx, cy, R = S * 0.47, S * 0.52, S * 0.29
    cres = Image.new('L', (S, S), 0)
    cd = ImageDraw.Draw(cres)
    cd.ellipse([cx - R, cy - R, cx + R, cy + R], fill=255)
    cd.ellipse([cx - R + S * 0.17, cy - R - S * 0.09, cx + R + S * 0.17, cy + R - S * 0.09], fill=0)
    solid = Image.new('RGBA', (S, S), moon + (255,))
    im.paste(solid, (0, 0), cres)
    d = ImageDraw.Draw(im)
    s = S * 0.045
    for (sx, sy, k) in ((0.74, 0.30, 1.0), (0.80, 0.50, 0.65)):
        x, y, rr = S * sx, S * sy, s * k * 1.6
        d.ellipse([x - rr, y - rr, x + rr, y + rr], fill=star)
    return im.resize((size, size), Image.LANCZOS)

for size in (16, 32, 48, 128):
    draw(size, 'on').save(os.path.join(OUT, f'icon-{size}.png'))
    draw(size, 'off').save(os.path.join(OUT, f'off-{size}.png'))
print('icons written')
