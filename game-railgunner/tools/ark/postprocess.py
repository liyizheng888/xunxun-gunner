#!/usr/bin/env python3
"""Turn Ark raw art into AIUI-ready mono-green sprites.

  python3 tools/ark/postprocess.py [--raw assets/ark-raw] [--out assets/sprites]
                                    [--tint 40ff5e] [--threshold 12]
Reads tools/ark/manifest.json for target sizes; writes RGBA PNG + contact sheet.
"""
import argparse, json, os
from PIL import Image, ImageDraw

ROOT = os.path.abspath(os.path.join(os.path.dirname(__file__), '..', '..'))
STYLE_TINT = (64, 255, 94)


def hex_rgb(s):
    return tuple(int(s[i:i + 2], 16) for i in (0, 2, 4))


def green_sprite(path, out_size, tint, threshold):
    im = Image.open(path).convert('RGB')
    r, g, b = im.split()
    lum = g
    lut = [0 if v < threshold else min(255, int(((v - threshold) / max(1, 255 - threshold)) ** 0.85 * 255)) for v in range(256)]
    alpha = lum.point(lut)
    bbox = alpha.getbbox()
    if bbox:
        pad = int(max(bbox[2] - bbox[0], bbox[3] - bbox[1]) * 0.06)
        box = (max(0, bbox[0] - pad), max(0, bbox[1] - pad),
               min(im.width, bbox[2] + pad), min(im.height, bbox[3] + pad))
        alpha = alpha.crop(box)
    sprite = Image.new('RGBA', alpha.size, (*tint, 0))
    sprite.putalpha(alpha)
    w, h = sprite.size
    scale = min(1.0, out_size / max(w, h))  # never upscale AI output
    if scale >= 1.0:
        return sprite
    return sprite.resize((max(1, int(w * scale)), max(1, int(h * scale))), Image.LANCZOS)


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument('--raw', default=os.path.join(ROOT, 'assets/ark-raw'))
    ap.add_argument('--out', default=os.path.join(ROOT, 'assets/sprites'))
    ap.add_argument('--tint', default='40ff5e')
    ap.add_argument('--threshold', type=int, default=12)
    args = ap.parse_args()
    tint = hex_rgb(args.tint)
    manifest = json.load(open(os.path.join(ROOT, 'tools/ark/manifest.json')))
    os.makedirs(args.out, exist_ok=True)
    produced = []
    for asset in manifest['assets']:
        src = None
        for ext in ('jpeg', 'jpg', 'png'):
            p = os.path.join(args.raw, f"{asset['id']}.{ext}")
            if os.path.exists(p):
                src = p
                break
        if not src:
            continue
        if asset.get('kind') == 'scene':
            # panoramas keep their native width (runtime slices them by yaw)
            sprite = green_sprite(src, asset.get('outSize', 2048), tint, args.threshold)
        else:
            sprite = green_sprite(src, asset.get('outSize', 128), tint, args.threshold)
        dst = os.path.join(args.out, f"{asset['id']}.png")
        sprite.save(dst)
        produced.append((asset['kind'], asset['id'], sprite.size))
        print(f"{asset['kind']:7s} {asset['id']:24s} -> {sprite.size[0]}x{sprite.size[1]}  {os.path.getsize(dst)//1024}KB")
    if produced:
        cell = 140
        cols = min(6, len(produced))
        rows = (len(produced) + cols - 1) // cols
        sheet = Image.new('RGBA', (cols * cell, rows * cell), (0, 0, 0, 255))
        d = ImageDraw.Draw(sheet)
        for i, (kind, aid, size) in enumerate(produced):
            sp = Image.open(os.path.join(args.out, f'{aid}.png'))
            s = min(1.0, (cell - 20) / max(sp.size))
            sp = sp.resize((int(sp.width * s), int(sp.height * s)), Image.LANCZOS)
            x = (i % cols) * cell + (cell - sp.width) // 2
            y = (i // cols) * cell + (cell - sp.height) // 2 - 6
            sheet.alpha_composite(sp, (x, y))
            d.text(((i % cols) * cell + 6, (i // cols) * cell + cell - 16), aid[:18], fill=(64, 255, 94, 255))
        sheet.convert('RGB').save(os.path.join(args.out, 'contact.png'))
        print('contact sheet ->', os.path.join(args.out, 'contact.png'))
    print(f'{len(produced)} sprites written to {args.out}')


if __name__ == '__main__':
    main()
