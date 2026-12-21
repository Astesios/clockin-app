#!/usr/bin/env python3
"""Generate clockin-app PWA icons (1024 -> 512/192/180)."""
from __future__ import annotations

import math
from pathlib import Path

import numpy as np
from PIL import Image, ImageDraw

ROOT = Path(__file__).resolve().parent.parent
OUT = ROOT / "icons"


def build_background(size: int) -> Image.Image:
    y, x = np.mgrid[0:size, 0:size].astype(np.float32) / (size - 1)
    t = np.clip(0.56 * x + 0.44 * y, 0, 1)
    top = np.array([48, 52, 61], dtype=np.float32)     # graphite
    bottom = np.array([13, 15, 20], dtype=np.float32)  # obsidian
    bg = top[None, None, :] * (1 - t[..., None]) + bottom[None, None, :] * t[..., None]

    def glow(cx: float, cy: float, radius: float, color: tuple[int, int, int], strength: float) -> None:
        nonlocal bg
        d = np.sqrt((x - cx) ** 2 + (y - cy) ** 2) / radius
        a = np.clip(1 - d, 0, 1) ** 2 * strength
        c = np.array(color, dtype=np.float32)
        bg = bg * (1 - a[..., None]) + c[None, None, :] * a[..., None]

    glow(0.84, 0.12, 0.62, (242, 115, 59), 0.72)    # orange focus glow
    glow(0.08, 0.88, 0.58, (96, 165, 250), 0.3)      # cobalt counter-glow
    glow(0.88, 0.92, 0.44, (45, 212, 191), 0.15)     # teal spark
    return Image.fromarray(np.clip(bg, 0, 255).astype(np.uint8), "RGB")


def draw_icon(size: int = 1024) -> Image.Image:
    ss = 2
    S = size * ss
    img = build_background(size).resize((S, S), Image.BICUBIC).convert("RGBA")
    d = ImageDraw.Draw(img)

    def L(value: float) -> int:
        return int(round(value * ss))

    cx = cy = 512
    ring_r = 252
    ring_w = 38
    cream = (236, 234, 226, 242)
    orange = (242, 115, 59, 255)
    muted_cream = (236, 234, 226, 150)

    # cream clock ring
    bbox = [L(cx - ring_r), L(cy - ring_r), L(cx + ring_r), L(cy + ring_r)]
    d.ellipse(bbox, outline=cream, width=L(ring_w))

    # orange progress arc: 12 o'clock -> 4 o'clock (120 degrees), wrapped in PIL
    arc_bbox = [L(cx - ring_r), L(cy - ring_r), L(cx + ring_r), L(cy + ring_r)]
    d.arc(arc_bbox, start=270, end=30, fill=orange, width=L(ring_w))
    # round caps for the arc endpoints
    for angle in (270, 30):
        rad = math.radians(angle)
        px = cx + ring_r * math.cos(rad)
        py = cy + ring_r * math.sin(rad)
        r = ring_w / 2
        d.ellipse([L(px - r), L(py - r), L(px + r), L(py + r)], fill=orange)

    # small index ticks at 3/6/9/12 (inside the ring)
    for angle in (0, 90, 180, 270):
        rad = math.radians(angle)
        x1 = cx + (ring_r - 64) * math.cos(rad)
        y1 = cy + (ring_r - 64) * math.sin(rad)
        x2 = cx + (ring_r - 34) * math.cos(rad)
        y2 = cy + (ring_r - 34) * math.sin(rad)
        d.line([L(x1), L(y1), L(x2), L(y2)], fill=muted_cream, width=L(8))

    # clock hands at 8:30
    def hand(length: float, angle_from_12_deg: float, width: float, color: tuple[int, int, int, int]) -> None:
        rad = math.radians(angle_from_12_deg)
        ex = cx + length * math.sin(rad)
        ey = cy - length * math.cos(rad)
        d.line([L(cx), L(cy), L(ex), L(ey)], fill=color, width=L(width))
        r = width / 2
        d.ellipse([L(ex - r), L(ey - r), L(ex + r), L(ey + r)], fill=color)
        d.ellipse([L(cx - r), L(cy - r), L(cx + r), L(cy + r)], fill=color)

    hand(128, 8.5 * 30, 30, cream)   # hour hand
    hand(176, 30 * 6, 22, cream)     # minute hand at 6
    d.ellipse([L(cx - 20), L(cy - 20), L(cx + 20), L(cy + 20)], fill=orange)

    return img.resize((size, size), Image.LANCZOS)


def main() -> None:
    OUT.mkdir(exist_ok=True)
    icon = draw_icon(1024)
    for name, size in {
        "icon-512.png": 512,
        "icon-192.png": 192,
        "apple-touch-icon.png": 180,
        "icon-maskable-512.png": 512,
    }.items():
        icon.resize((size, size), Image.LANCZOS).save(OUT / name, "PNG", optimize=True)
        print("wrote", OUT / name)


if __name__ == "__main__":
    main()
