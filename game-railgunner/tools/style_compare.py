#!/usr/bin/env python3
"""Compose the flat-vs-wireframe comparison sheet from real renderer frames."""

import os
import sys

from PIL import Image, ImageDraw

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
from render_preview import SCALE, get_font  # noqa: E402

GREEN = (64, 255, 94)
BG = (0, 0, 0)


def dim(f):
    return tuple(int(c * f) for c in GREEN)


def label(d, x, y, text, size=15, factor=0.85):
    d.text((x, y), text, font=get_font(size), fill=dim(factor), anchor="lm")


def main():
    files = {
        "play_flat": "output/play-flat.png",
        "play_wire": "output/play-wire.png",
        "obj_flat": "output/obj-flat.png",
        "obj_wire": "output/obj-wire.png",
    }
    imgs = {k: Image.open(v) for k, v in files.items()}

    W = 1920
    cell_h = 704
    header = 96
    row_bar = 40
    footer = 120
    H = header + row_bar + cell_h + row_bar + cell_h + footer
    img = Image.new("RGB", (W, H), BG)
    d = ImageDraw.Draw(img)

    d.text((44, 34), "同一场景 · 同一渲染器 · 只换物体画法", font=get_font(30), fill=GREEN, anchor="lm")
    d.text((44, 74), "左列：现在的 2D 图标　　右列：3D 低多边形线框（近处线框 / 远处自动回退图标）",
           font=get_font(15), fill=dim(0.6), anchor="lm")

    def row(y, flat, wire, title):
        d.text((24, y + 20), title, font=get_font(15), fill=dim(0.9), anchor="lm")
        d.text((480, y + 20), "当前：2D 图标", font=get_font(14), fill=dim(0.5), anchor="mm")
        d.text((1440, y + 20), "方案：3D 线框", font=get_font(14), fill=dim(0.5), anchor="mm")
        img.paste(flat, (0, y + row_bar))
        img.paste(wire, (960, y + row_bar))
        d.line([(960, y), (960, y + row_bar + cell_h)], fill=dim(0.2), width=2)

    y = header
    row(y, imgs["play_flat"], imgs["play_wire"], "实战画面")
    y += row_bar + cell_h
    row(y, imgs["obj_flat"], imgs["obj_wire"], "物体近看（无人机 / 装甲 / 油桶 / 路障 / 补给）")

    fy = H - 96
    d.text((44, fy), "结论：线框能读出体积、朝向和旋转，但远处 / 拥挤时会变线噪声，所以配了距离 LOD 和近处加粗。",
           font=get_font(14), fill=dim(0.55), anchor="lm")
    d.text((44, fy + 28), "命中判定与游戏逻辑完全不变，只切 lib/config.js 的 RENDER_STYLE：'wire' / 'flat'。",
           font=get_font(14), fill=dim(0.55), anchor="lm")
    d.text((44, fy + 56), "注意：3DoF 只有旋转、没有位移视差；线框提升的是“体积感”，不等于“真实感”。",
           font=get_font(14), fill=dim(0.55), anchor="lm")

    img.save("output/style-compare.png")
    print(f"wrote output/style-compare.png ({W}x{H})")


if __name__ == "__main__":
    main()
