#!/usr/bin/env python3
"""rembg_corner_clean.py — [task-7 补充] 四角泛洪清理 rembg 残留的背景碎片（白/浅/影）。

对 public/pets/*/lv*.png：从每个不透明角出发，泛洪移除与该角颜色相近
（ΔRGB<45）或偏白（RGB>235）的连通像素。描边包围的身体不会被误删。幂等。
"""
import glob
import os
import sys
from collections import deque
from PIL import Image

REPO = os.path.abspath(os.path.join(os.path.dirname(__file__), "..", ".."))
TOL = 45
WHITE = 235


def _remove_ok(px, x, y, cr, cg, cb):
    r, g, b, a = px[x, y]
    if a <= 10:
        return False
    if r > WHITE and g > WHITE and b > WHITE:
        return True
    return abs(r - cr) < TOL and abs(g - cg) < TOL and abs(b - cb) < TOL


def clean(path):
    im = Image.open(path).convert("RGBA")
    px = im.load()
    w, h = im.size
    seen = [[False] * w for _ in range(h)]
    changed = 0
    # 四角 20×20 块内的不透明像素做种子：覆盖贴角残留碎片，不误伤画面中心的角色
    seeds = []
    R = 20
    for cx, cy in [(0, 0), (w-R, 0), (0, h-R), (w-R, h-R)]:
        for x in range(cx, min(cx+R, w)):
            for y in range(cy, min(cy+R, h)):
                seeds.append((x, y))
    for sx, sy in seeds:
        if px[sx, sy][3] < 10 or seen[sy][sx]:
            continue
        cr, cg, cb, _ = px[sx, sy]
        q = deque([(sx, sy)])
        seen[sy][sx] = True
        while q:
            x, y = q.popleft()
            if _remove_ok(px, x, y, cr, cg, cb):
                r, g, b, a = px[x, y]
                px[x, y] = (r, g, b, 0)
                changed += 1
                for nx, ny in ((x+1, y), (x-1, y), (x, y+1), (x, y-1)):
                    if 0 <= nx < w and 0 <= ny < h and not seen[ny][nx] and px[nx, ny][3] > 10:
                        seen[ny][nx] = True
                        q.append((nx, ny))
    if changed:
        im.save(path)
    return changed
    if changed:
        im.save(path)
    return changed


def main():
    files = sorted(glob.glob(os.path.join(REPO, "public", "pets", "*", "lv*.png")))
    total = 0
    touched = 0
    for f in files:
        c = clean(f)
        total += c
        if c:
            touched += 1
    print(f"cleaned {touched}/{len(files)} files, {total} px removed")


if __name__ == "__main__":
    main()
