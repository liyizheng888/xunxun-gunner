#!/usr/bin/env python3
"""Rasterise output/scene.json (draw commands from the real renderer) to PNG."""
import json
import os
import re
import sys
from PIL import Image, ImageDraw, ImageFont

SCALE = 2
BG = (0, 0, 0)
BASE = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
_SPRITES = {}

CJK_FONT_CANDIDATES = [
    os.environ.get("CJK_FONT"),
    "/System/Library/Fonts/STHeiti Medium.ttc",
    "/System/Library/Fonts/Hiragino Sans GB.ttc",
    "/System/Library/Fonts/Supplemental/Songti.ttc",
]
_FONT_CACHE = {}


def get_font(pixel_size):
    """Return a CJK-capable truetype font at the requested pixel size."""
    if pixel_size in _FONT_CACHE:
        return _FONT_CACHE[pixel_size]
    for path in CJK_FONT_CANDIDATES:
        if not path or not os.path.exists(path):
            continue
        for index in (1, 0, 2):
            try:
                font = ImageFont.truetype(path, pixel_size, index=index)
                _FONT_CACHE[pixel_size] = font
                return font
            except Exception:
                continue
    _FONT_CACHE[pixel_size] = None
    return None


def parse_color(value):
    value = (value or "#000000").strip()
    if value.startswith("#"):
        h = value[1:]
        if len(h) == 3:
            h = "".join(c * 2 for c in h)
        return (int(h[0:2], 16), int(h[2:4], 16), int(h[4:6], 16), 255)
    m = re.match(r"rgba?\(([^)]+)\)", value)
    if m:
        parts = [float(p.strip()) for p in m.group(1).split(",")]
        a = parts[3] if len(parts) > 3 else 1.0
        return (int(parts[0]), int(parts[1]), int(parts[2]), int(a * 255))
    return (64, 255, 94, 255)


def blend(color, alpha):
    r, g, b, a = color
    a = a / 255.0 * alpha
    return (int(r * a), int(g * a), int(b * a))


def get_sprite(sprite_id):
    if sprite_id in _SPRITES:
        return _SPRITES[sprite_id]
    path = os.path.join(BASE, 'assets', 'sprites', f'{sprite_id}.png')
    try:
        _SPRITES[sprite_id] = Image.open(path).convert('RGBA')
    except Exception:
        _SPRITES[sprite_id] = None
    return _SPRITES[sprite_id]


def render_scene(scene, scale=SCALE):
    """Render a recorded draw-command scene to a PIL image."""
    w = scene["width"] * scale
    h = scene["height"] * scale
    img = Image.new("RGB", (w, h), BG)
    draw = ImageDraw.Draw(img)

    for op in scene["ops"]:
        color = None if op["op"] == "image" else blend(parse_color(op["color"]), op.get("alpha", 1))
        if op["op"] == "rect":
            x, y = op["x"] * scale, op["y"] * scale
            draw.rectangle([x, y, x + op["w"] * scale, y + op["h"] * scale], fill=color)
        elif op["op"] == "image":
            spr = get_sprite(op.get("id", ""))
            if spr is not None:
                w = max(1, int(round(op["w"] * scale)))
                h = max(1, int(round(op["h"] * scale)))
                r = spr.resize((w, h), Image.LANCZOS)
                a = float(op.get("alpha", 1))
                if a < 1:
                    r.putalpha(r.getchannel('A').point(lambda v: int(v * a)))
                img.paste(r, (int(round(op["x"] * scale)), int(round(op["y"] * scale))), r)
        elif op["op"] == "text":
            font = get_font(max(8, int(round(op["size"] * scale))))
            if font is not None:
                anchor = {"left": "lm", "center": "mm", "right": "rm"}.get(op.get("align", "left"), "lm")
                draw.text((op["x"] * scale, op["y"] * scale), op["text"], font=font, fill=color, anchor=anchor)
        elif op["op"] == "poly":
            pts = [(p[0] * scale, p[1] * scale) for p in op["pts"]]
            if op["mode"] == "fill":
                draw.polygon(pts, fill=color)
            else:
                width = max(1, int(round(op.get("width", 1) * scale)))
                draw.line(pts + [pts[0]] if op.get("closed", True) else pts, fill=color, width=width, joint="curve")
    return img


def main():
    src = sys.argv[1] if len(sys.argv) > 1 else "output/scene.json"
    dst = sys.argv[2] if len(sys.argv) > 2 else "output/preview.png"
    with open(src, "r", encoding="utf-8") as fh:
        scene = json.load(fh)
    img = render_scene(scene)
    img.save(dst)
    print(f"wrote {dst} ({img.width}x{img.height}, {len(scene['ops'])} ops)")


if __name__ == "__main__":
    main()
