# -*- coding: utf-8 -*-
"""
生成 PWA 图标（仅用标准库，不需要 Pillow）。
运行：python3 tools/make_icons.py
输出：public/icons/icon-192.png, icon-512.png, icon-maskable-512.png, public/apple-touch-icon.png, public/favicon.svg
"""
import pathlib
import struct
import zlib

ROOT = pathlib.Path(__file__).resolve().parents[1]
PUBLIC = ROOT / "public"
ICONS = PUBLIC / "icons"
ICONS.mkdir(parents=True, exist_ok=True)

BG = (0xF6, 0xF2, 0xEA)        # 暖白背景
FG = (0x2B, 0x25, 0x1F)        # 暖黑
UP = (0xC9, 0x3B, 0x2E)        # 止盈红
DOWN = (0x2F, 0x8A, 0x5B)      # 止损绿


def rounded_rect(x, y, w, h, r, px, py):
    if r <= x <= w - r and 0 <= py <= h:
        return True
    if 0 <= px <= w and r <= y <= h - r:
        return True
    for cx, cy in ((r, r), (w - r, r), (r, h - r), (w - r, h - r)):
        if (px - cx) ** 2 + (y - cy) ** 2 <= r * r:
            return True
    return False


def make_png(size, path, maskable=False):
    scale = size / 512
    inset = int(64 * scale) if maskable else 0
    w = size - inset * 2
    r = int(96 * scale)
    rows = []
    for y in range(size):
        row = bytearray([0])  # filter type 0
        for x in range(size):
            color = (0, 0, 0, 0)
            px, py = x - inset, y - inset
            if rounded_rect(px, py, w, w, r, px, py):
                color = BG
                # 三根柱：红 / 黑 / 绿，表示涨跌与盈亏
                bars = [
                    (int(120 * scale), int(220 * scale), int(40 * scale), UP),
                    (int(200 * scale), int(160 * scale), int(56 * scale), FG),
                    (int(296 * scale), int(120 * scale), int(48 * scale), DOWN),
                ]
                for bx, by, bw, bc in bars:
                    if bx <= px <= bx + bw and by <= py <= 448 * scale and (inset * 0 + 0) == 0:
                        color = bc
            row += bytes(color)
        rows.append(bytes(row))
    raw = b"".join(rows)

    def chunk(tag, data):
        c = struct.pack(">I", len(data)) + tag + data
        return c + struct.pack(">I", zlib.crc32(tag + data) & 0xFFFFFFFF)

    png = b"\x89PNG\r\n\x1a\n"
    png += chunk(b"IHDR", struct.pack(">IIBBBBB", size, size, 8, 6, 0, 0, 0))
    png += chunk(b"IDAT", zlib.compress(raw, 9))
    png += chunk(b"IEND", b"")
    path.write_bytes(png)
    print("wrote", path)


def make_svg(path):
    svg = """<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 512 512">
  <rect width="512" height="512" rx="96" fill="#f6f2ea"/>
  <rect x="120" y="220" width="40" height="228" fill="#c93b2e"/>
  <rect x="200" y="160" width="56" height="288" fill="#2b251f"/>
  <rect x="296" y="120" width="48" height="328" fill="#2f8a5b"/>
</svg>
"""
    path.write_text(svg, encoding="utf-8")
    print("wrote", path)


if __name__ == "__main__":
    make_png(192, ICONS / "icon-192.png")
    make_png(512, ICONS / "icon-512.png")
    make_png(512, ICONS / "icon-maskable-512.png", maskable=True)
    make_png(180, PUBLIC / "apple-touch-icon.png")
    make_svg(PUBLIC / "favicon.svg")
