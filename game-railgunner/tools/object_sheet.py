#!/usr/bin/env python3
"""Compose the object legend sheet: a clean game frame + numbered legend.

Reads output/scene-objects.json (real renderer output) and writes
output/objects.png. Works without a canvas; uses the same CJK font as the
other preview tools.
"""

import json
import os
import sys

from PIL import Image, ImageDraw

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
from render_preview import SCALE, get_font, parse_color, render_scene  # noqa: E402

GREEN = (64, 255, 94)
GREEN_DIM = (64, 255, 94)
BLACK = (0, 0, 0)

LEGEND = [
    ("无人机", "drone", "血量 1 · 10 分", "菱形 + 中心点，空中目标，需要抬头去找。"),
    ("装甲机", "armor", "血量 3 · 25 分", "方形 + 血条，轻拍（双倍伤害）两下解决更快。"),
    ("油桶", "barrel", "血量 1 · 30 分", "圆形 + 十字，打爆会连锁引爆附近 2 个单位内的目标。"),
    ("路障", "blocker", "血量 2 · 15 分", "三角 + 叉号，不拆就会撞掉 1 格护盾。"),
    ("补给", "pickup", "不可射击 · +50 分 / 护盾 +1", "圆圈 + 加号，必须歪头对准（侧移）才吃得到。"),
]
NUMBER_WORDS = ["①", "②", "③", "④", "⑤"]


def dim(color, factor):
    return tuple(int(c * factor) for c in color)


def main():
    src = os.path.join("output", "scene-objects.json")
    dst = os.path.join("output", "objects.png")
    with open(src, "r", encoding="utf-8") as fh:
        scene = json.load(fh)

    full = render_scene(scene)
    crop_top, crop_bottom = 60, 640
    frame = full.crop((0, crop_top, full.width, crop_bottom))
    W = frame.width
    legend_top = frame.height
    legend_h = 470
    H = legend_top + legend_h
    img = Image.new("RGB", (W, H), BLACK)
    img.paste(frame, (0, 0))
    d = ImageDraw.Draw(img)

    # ---- title block
    d.text((44, legend_top + 26), "游戏物体图鉴", font=get_font(34), fill=GREEN, anchor="lm")
    d.text((44, legend_top + 66), "全部为纯矢量绘制：单绿显示下靠「形状 + 描边 + 透明度」区分", font=get_font(15), fill=dim(GREEN, 0.55), anchor="lm")

    # ---- numbered pointers on the frame
    meta = scene.get("meta", {})
    focal = meta.get("focal") or (352 / 2) / 0.5206
    z = meta.get("z", 9)
    radii = {"drone": 0.42, "armor": 0.5, "barrel": 0.5, "blocker": 0.62, "pickup": 0.46}
    for i, obj in enumerate(meta.get("objects", [])):
        sx = (240 + obj["x"] * focal / z) * SCALE
        sy = (176 - obj["y"] * focal / z) * SCALE - crop_top
        r = radii.get(obj["kind"], 0.5) * focal / z * SCALE
        bx, by = sx, sy - r - 26
        d.line([(bx, by + 12), (bx, sy - r - 4)], fill=dim(GREEN, 0.6), width=2)
        d.ellipse([bx - 15, by - 15, bx + 15, by + 15], fill=BLACK, outline=GREEN, width=2)
        d.text((bx, by), NUMBER_WORDS[i], font=get_font(20), fill=GREEN, anchor="mm")

    # ---- legend rows
    row_y = legend_top + 100
    for i, (name, slug, stats, desc) in enumerate(LEGEND):
        y = row_y + i * 66
        d.ellipse([44, y - 14, 74, y + 16], outline=GREEN, width=2)
        d.text((59, y + 1), NUMBER_WORDS[i], font=get_font(17), fill=GREEN, anchor="mm")
        d.text((92, y - 8), f"{name}", font=get_font(19), fill=GREEN, anchor="lm")
        d.text((92 + 4 * 19 + 20, y - 8), f"{slug}", font=get_font(13), fill=dim(GREEN, 0.45), anchor="lm")
        d.text((92, y + 20), stats, font=get_font(13), fill=dim(GREEN, 0.75), anchor="lm")
        d.text((330, y - 2), desc, font=get_font(15), fill=dim(GREEN, 0.85), anchor="lm")

    # ---- footer notes
    fy = H - 54
    d.text((44, fy), "UI 不是物体：中心准星、锁定角标、目标方框都是界面提示；城市楼群 / 轨道 / 灯柱 / 速度线是场景。",
           font=get_font(12), fill=dim(GREEN, 0.5), anchor="lm")

    img.save(dst)
    print(f"wrote {dst} ({W}x{H})")


if __name__ == "__main__":
    main()
