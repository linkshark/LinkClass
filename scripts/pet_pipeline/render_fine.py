#!/usr/bin/env python3
"""render_fine.py — 精工渲染器（用户打回 v1 模板脸后的返工工具，task 精工返工）

硬标准（docs/quality/pet_qc_levels.py 口径）：
  detail_lv8(raw) ≥ 445、step_min(相邻 7 级最小台阶) ≥ 12
视觉标准（独角兽基准）：
  · 每只独立剪影（先定 3 个特征剪影点再画）
  · 角色占画布 ≥32%（实际目标 bbox 填充 0.45+）
  · 8 阶"看得见长大"：体量 ≥1.6×、每级新增大件、lv6 起带场景氛围
  · 主色 ≥5、渐变高光、毛发纹理

用法:
  python3 render_fine.py jiuweihu            # 渲染单只到 public/pets/<id>/lv1-8.png（覆盖）
  python3 render_fine.py jiuweihu --dry      # 只渲染到 /tmp/fine_<id>/ 预览
  python3 render_fine.py --qc jiuweihu       # 渲染后跑 QC 口径数字
"""
import math
import os
import sys
import numpy as np
from PIL import Image, ImageDraw, ImageFilter

S = 512
REPO = os.path.abspath(os.path.join(os.path.dirname(__file__), "..", ".."))
PUB = os.path.join(REPO, "public", "pets")


# ---------------- 底层工具 ----------------

def hex2rgb(h):
    h = h.lstrip("#")
    return tuple(int(h[i:i+2], 16) for i in (0, 2, 4))


def vgrad(shape_arr, top_rgb, bot_rgb):
    """垂直渐变填充 mask（shape_arr: HxW bool）。"""
    h, w = shape_arr.shape
    if h < 2:
        return np.zeros((h, w, 3), np.uint8)
    t = np.linspace(0, 1, h).reshape(-1, 1)
    top = np.array(top_rgb, np.float32)
    bot = np.array(bot_rgb, np.float32)
    grad = (top + (bot - top) * t).astype(np.uint8)
    return np.broadcast_to(grad, (h, w, 3))[shape_arr]


def paint(mask, top_rgb, bot_rgb, outline_rgb=None, ow=3):
    """把 bool mask 画成渐变 RGBA 层（带描边）。"""
    h, w = mask.shape
    rgb = np.zeros((h, w, 3), np.uint8)
    if mask.any():
        rgb[mask] = vgrad(mask, top_rgb, bot_rgb)
    layer = np.zeros((h, w, 4), np.uint8)
    layer[..., :3] = rgb
    layer[..., 3] = (mask * 255).astype(np.uint8)
    if outline_rgb and mask.any():
        m_img = Image.fromarray((mask * 255).astype(np.uint8))
        od = ImageDraw.Draw(m_img)
        od.bitmap((0, 0), m_img, fill=0)  # noop keep
        dil = m_img.filter(ImageFilter.MaxFilter(ow * 2 + 1))
        dil_a = np.asarray(dil) > 20
        out_mask = dil_a & ~mask
        layer2 = np.zeros((h, w, 4), np.uint8)
        layer2[out_mask] = outline_rgb + (255,)
        layer = np.maximum(layer, layer2)
    return Image.fromarray(layer, "RGBA")


def paste(base, layer, pos=None):
    if pos:
        layer = layer.copy()
    base.alpha_composite(layer, pos or (0, 0))
    return base


def radial_glow(size, cx, cy, r, rgb, a_max=90):
    """柔和径向光晕层。"""
    y, x = np.mgrid[0:size, 0:size]
    d = np.sqrt((x - cx) ** 2 + (y - cy) ** 2)
    a = np.clip(1 - d / r, 0, 1) ** 2 * a_max
    lay = np.zeros((size, size, 4), np.uint8)
    lay[..., :3] = rgb
    lay[..., 3] = a.astype(np.uint8)
    return Image.fromarray(lay, "RGBA")


def star_poly(cx, cy, r_out, r_in, n=5, rot=-90):
    pts = []
    for i in range(n * 2):
        r = r_out if i % 2 == 0 else r_in
        a = math.radians(rot + i * 180 / n)
        pts.append((cx + r * math.cos(a), cy + r * math.sin(a)))
    return pts


def draw_star(d, cx, cy, r, fill, outline=None, rot=-90):
    d.polygon(star_poly(cx, cy, r, r * 0.45, 5, rot), fill=fill, outline=outline)


def fur_strokes(layer_img, mask, color, n=26, seed=1, side="bottom"):
    """在 mask 边缘画毛刺线条（增加毛发细节/高频）。"""
    import random
    rnd = random.Random(seed)
    h, w = mask.shape
    ys, xs = np.where(mask)
    d = ImageDraw.Draw(layer_img)
    for _ in range(n):
        i = rnd.randint(0, len(xs) - 1)
        x, y = int(xs[i]), int(ys[i])
        # 只在 mask 边缘附近
        if 0 < x < w - 1 and 0 < y < h - 1 and mask[max(0, y - 2):y + 3, max(0, x - 2):x + 3].all():
            continue
        ang = rnd.uniform(0, 2 * math.pi)
        ln = rnd.randint(6, 14)
        d.line([(x, y), (x + ln * math.cos(ang), y + ln * math.sin(ang))], fill=color, width=2)


def ellipse_mask(h, w, cx, cy, rx, ry, rot=0):
    """旋转椭圆 mask。"""
    m = Image.new("L", (w, h), 0)
    ImageDraw.Draw(m).ellipse([cx - rx, cy - ry, cx + rx, cy + ry], fill=255)
    if rot:
        m = m.rotate(rot, resample=Image.NEAREST)
    return np.asarray(m) > 128


def poly_mask(h, w, pts):
    m = Image.new("L", (w, h), 0)
    ImageDraw.Draw(m).polygon(pts, fill=255)
    return np.asarray(m) > 128


def circle_mask(h, w, cx, cy, r):
    return ellipse_mask(h, w, cx, cy, r, r)


def tapered_tail(h, w, x0, y0, angle, length, w0, curve=0.0):
    """锥形弯曲尾巴 mask：从 (x0,y0) 沿 angle 方向，宽度 w0→0，curve 弯曲系数。"""
    pts_top, pts_bot = [], []
    steps = 24
    for i in range(steps + 1):
        t = i / steps
        bend = curve * t * t
        a = angle + bend
        x = x0 + math.cos(a) * length * t
        y = y0 + math.sin(a) * length * t
        wd = w0 * (1 - t * 0.92) * (0.75 + 0.25 * math.sin(t * math.pi))
        px, py = math.sin(a), -math.cos(a)  # 法向
        pts_top.append((x + px * wd / 2, y + py * wd / 2))
        pts_bot.append((x - px * wd / 2, y - py * wd / 2))
    return poly_mask(h, w, pts_top + pts_bot[::-1])


# ---------------- 场景氛围（lv6+） ----------------

def scene_night(img, seed=7, moon=(408, 96, 44), stars_n=14, tint=(124, 92, 200), tint_a=34):
    """夜空场景：柔光圆底 + 月亮 + 星 + 雾。"""
    import random
    rnd = random.Random(seed)
    img.alpha_composite(radial_glow(S, S // 2, S // 2 - 20, 250, tint, tint_a))
    d = ImageDraw.Draw(img)
    mx, my, mr = moon
    d.ellipse([mx - mr, my - mr, mx + mr, my + mr], fill="#FFF6D8")
    d.ellipse([mx - mr + 10, my - mr - 6, mx + mr + 14, my + mr - 8], fill=(255, 246, 216, 120))
    # 月牙缺口
    d.ellipse([mx - mr + 16, my - mr - 14, mx + mr - 4, my + mr - 26], fill=(232, 216, 248, 255))
    for _ in range(stars_n):
        x = rnd.randint(30, S - 30)
        y = rnd.randint(30, int(S * 0.55))
        r = rnd.randint(3, 8)
        if rnd.random() < 0.4:
            draw_star(d, x, y, r, "#FFE082")
        else:
            d.ellipse([x - r // 2, y - r // 2, x + r // 2, y + r // 2], fill="#FFF3C4")
    # 地面雾
    for _ in range(3):
        x = rnd.randint(60, S - 60)
        img.alpha_composite(radial_glow(S, x, S - 60, rnd.randint(60, 110), (230, 225, 255), 40))


def ground_shadow(img, cx, cy, rx, a=70):
    lay = radial_glow(S, cx, cy, rx, (90, 70, 120), a)
    # 压扁成椭圆
    lay = lay.resize((int(S * 1.0), S))
    lay2 = Image.new("RGBA", (S, S), (0, 0, 0, 0))
    y0 = int(cy - rx * 0.28)
    lay2.alpha_composite(lay.crop((0, int(cy - rx * 1.2), S, int(cy + rx * 0.3))), (0, y0))
    img.alpha_composite(lay2)


# ---------------- 九尾狐 jiuweihu ----------------

FOX_W = (255, 250, 246)
FOX_W2 = (244, 236, 228)
PINK = (244, 184, 196)
PINK2 = (233, 156, 176)
LINE = (120, 100, 110)
AMBER = (122, 84, 40)
GOLD = (255, 214, 106)


def fox_head(img, cx, cy, r, detail=1):
    """狐狸头：大耳+粉内耳+杏仁眼+白吻。r 控制尺寸。"""
    # 耳（剪影点 1）
    for fx in (-1, 1):
        ear = poly_mask(S, S, [(cx + fx * r * 0.32, cy - r * 0.42),
                               (cx + fx * r * 0.78, cy - r * 1.42),
                               (cx + fx * r * 0.92, cy - r * 0.30)])
        img.alpha_composite(paint(ear, (252, 248, 244), FOX_W2, LINE, 3))
        inner = poly_mask(S, S, [(cx + fx * r * 0.44, cy - r * 0.5),
                                 (cx + fx * r * 0.74, cy - r * 1.18),
                                 (cx + fx * r * 0.8, cy - r * 0.44)])
        img.alpha_composite(paint(inner, PINK, PINK2, None, 0))
    # 头
    head = circle_mask(S, S, cx, cy, r)
    img.alpha_composite(paint(head, (255, 253, 249), (242, 229, 217), (96, 78, 90), 4))
    # 颊毛
    for fx in (-1, 1):
        cheek = poly_mask(S, S, [(cx + fx * r * 0.5, cy + r * 0.18),
                                 (cx + fx * r * 1.18, cy + r * 0.42),
                                 (cx + fx * r * 0.55, cy + r * 0.78)])
        img.alpha_composite(paint(cheek, (255, 253, 249), (242, 229, 217), (104, 86, 96), 2))
    # 白吻
    muzzle = ellipse_mask(S, S, cx, cy + r * 0.42, r * 0.42, r * 0.3)
    img.alpha_composite(paint(muzzle, (255, 255, 255), (250, 244, 238), None, 0))
    d = ImageDraw.Draw(img)
    # 眼（杏仁，琥珀色，剪影点：眼型）
    for fx in (-1, 1):
        ex, ey = cx + fx * r * 0.42, cy + r * 0.02
        d.ellipse([ex - r * 0.17, ey - r * 0.2, ex + r * 0.17, ey + r * 0.2], fill=AMBER)
        d.ellipse([ex - r * 0.17, ey - r * 0.2, ex + r * 0.17, ey + r * 0.2], outline=LINE, width=2)
        d.ellipse([ex + r * 0.02, ey - r * 0.16, ex + r * 0.13, ey - r * 0.02], fill="#FFFFFF")
        d.ellipse([ex - r * 0.13, ey + r * 0.04, ex - r * 0.06, ey + r * 0.1], fill="#FFFFFF")
        d.arc([ex - r * 0.2, ey - r * 0.24, ex + r * 0.2, ey + r * 0.16], start=200, end=340, fill=LINE, width=3)
    # 鼻+嘴
    ny = cy + r * 0.34
    d.polygon([(cx - r * 0.07, ny), (cx + r * 0.07, ny), (cx, ny + r * 0.08)], fill=LINE)
    d.arc([cx - r * 0.16, ny + r * 0.02, cx, ny + r * 0.2], start=10, end=170, fill=LINE, width=2)
    d.arc([cx, ny + r * 0.02, cx + r * 0.16, ny + r * 0.2], start=10, end=170, fill=LINE, width=2)
    # 腮红
    for fx in (-1, 1):
        d.ellipse([cx + fx * r * 0.62 - r * 0.12, cy + r * 0.24, cx + fx * r * 0.62 + r * 0.12, cy + r * 0.4],
                  fill=(255, 190, 200, 110))
    if detail >= 2:
        # 额心月牙
        d.arc([cx - r * 0.12, cy - r * 0.5, cx + r * 0.12, cy - r * 0.26], start=0, end=180, fill=GOLD, width=3)


def fox_body(img, cx, cy, w, h, detail=1):
    """坐姿身体+前爪。"""
    body = ellipse_mask(S, S, cx, cy, w, h)
    img.alpha_composite(paint(body, (255, 253, 250), FOX_W2, LINE, 3))
    # 胸毛
    chest = ellipse_mask(S, S, cx, cy + h * 0.15, w * 0.5, h * 0.5)
    img.alpha_composite(paint(chest, (255, 255, 255), (248, 240, 232), None, 0))
    d = ImageDraw.Draw(img)
    # 前爪
    for fx in (-1, 1):
        d.ellipse([cx + fx * w * 0.3 - w * 0.16, cy + h * 0.72, cx + fx * w * 0.3 + w * 0.16, cy + h * 0.95],
                  fill=(255, 253, 250), outline=LINE, width=3)
    if detail >= 2:
        fur_strokes(img, body, (235, 226, 216), n=20, seed=3)


def tail_fan(img, cx, cy, n, length=150, w0=46, seed=11, ang_center=270, ang_spread=None,
             col_body=(250, 243, 232), col_body2=(238, 226, 210), col_tip=(250, 212, 220),
             col_tip2=(243, 194, 208), tip_from=0.78, out_col=(168, 148, 152)):
    """通用蓬毛尾巴扇：n 条圆链沿扇形展开，尾尖染色。"""
    import random
    rnd = random.Random(seed)
    if ang_spread is None:
        ang_spread = 55 + n * 12
    for i in range(n):
        t = (i - (n - 1) / 2) / max(n - 1, 1)
        a0 = math.radians(ang_center + t * ang_spread + rnd.uniform(-4, 4))
        bend = math.radians(14 * t)
        x0, y0 = cx + (i - (n - 1) / 2) * 10, cy - 6
        L = length * (0.8 + 0.2 * (1 - abs(t)))
        steps = 22
        for s_ in range(steps + 1):
            tt = s_ / steps
            a = a0 + bend * tt
            x = x0 + math.cos(a) * L * tt
            y = y0 + math.sin(a) * L * tt
            r = w0 * (1 - tt * 0.78) * (0.7 + 0.3 * math.sin(tt * math.pi))
            r = max(r, 3)
            tipzone = tt > tip_from
            col = col_tip if tipzone else col_body
            col2 = col_tip2 if tipzone else col_body2
            m = circle_mask(S, S, int(x), int(y), int(r))
            layer = paint(m, col, col2, None, 0)
            if s_ == 0:
                chain = layer
            else:
                chain = Image.alpha_composite(chain, layer)
        ca = np.asarray(chain)
        am = ca[..., 3] > 40
        am_img = Image.fromarray((am * 255).astype(np.uint8))
        dil = am_img.filter(ImageFilter.MaxFilter(3))
        outline = (np.asarray(dil) > 128) & ~am
        ol = np.zeros((S, S, 4), np.uint8)
        ol[outline] = (out_col[0], out_col[1], out_col[2], 235)
        img.alpha_composite(chain)
        img.alpha_composite(Image.fromarray(ol, "RGBA"))
        chain_img = Image.fromarray(ca, "RGBA")
        fur_strokes(chain_img, am, col_body2, n=14, seed=seed * 7 + i)
        img.alpha_composite(chain_img)


def fox_tails(img, cx, cy, n, length=150, w0=46, seed=11):
    """九尾狐尾巴（调用通用 tail_fan）。"""
    tail_fan(img, cx, cy, n, length=length, w0=w0, seed=seed, ang_center=270)


def moon_crown(img, cx, cy, r):
    d = ImageDraw.Draw(img)
    d.arc([cx - r * 0.3, cy - r * 0.85, cx + r * 0.3, cy - r * 0.25], start=0, end=180, fill=GOLD, width=5)
    draw_star(d, cx, cy - r * 0.78, r * 0.12, "#FFD54F", "#C9A227")


def render_jiuweihu(lv, out):
    img = Image.new("RGBA", (S, S), (0, 0, 0, 0))
    d = ImageDraw.Draw(img)
    if lv == 1:
        # 月影之种：靛蓝蛋 + 月纹
        img.alpha_composite(radial_glow(S, S // 2, 200, 190, (120, 90, 190), 60))
        egg = ellipse_mask(S, S, 256, 268, 86, 108)
        img.alpha_composite(paint(egg, (122, 110, 190), (74, 66, 140), (46, 40, 96), 4))
        d = ImageDraw.Draw(img)
        d.arc([216, 210, 296, 290], start=30, end=150, fill="#FFF6D8", width=6)
        draw_star(d, 292, 240, 10, "#FFE082")
        draw_star(d, 210, 300, 7, "#FFE082")
        d.ellipse([196, 268, 236, 292], fill=(255, 246, 216, 200))
        d.ellipse([276, 276, 316, 300], fill=(255, 246, 216, 200))
        ground_shadow(img, 256, 408, 120, 60)
    elif lv == 2:
        # 芽灵：裂纹蛋 + 狐头探头
        ground_shadow(img, 256, 408, 130, 60)
        egg = ellipse_mask(S, S, 256, 290, 92, 112)
        img.alpha_composite(paint(egg, (122, 110, 190), (74, 66, 140), (46, 40, 96), 4))
        d = ImageDraw.Draw(img)
        d.line([(200, 240), (224, 262), (210, 284), (238, 300)], fill=(46, 40, 96), width=4)
        d.line([(310, 250), (288, 272), (304, 296)], fill=(46, 40, 96), width=4)
        head_r = 52
        hx, hy = 258, 168
        # 耳+头（简化版探头）
        for fx in (-1, 1):
            ear = poly_mask(S, S, [(hx + fx * head_r * 0.32, hy - head_r * 0.42),
                                   (hx + fx * head_r * 0.78, hy - head_r * 1.42),
                                   (hx + fx * head_r * 0.92, hy - head_r * 0.30)])
            img.alpha_composite(paint(ear, (252, 248, 244), FOX_W2, LINE, 3))
            inner = poly_mask(S, S, [(hx + fx * head_r * 0.44, hy - head_r * 0.5),
                                     (hx + fx * head_r * 0.74, hy - head_r * 1.18),
                                     (hx + fx * head_r * 0.8, hy - head_r * 0.44)])
            img.alpha_composite(paint(inner, PINK, PINK2, None, 0))
        head = circle_mask(S, S, hx, hy, head_r)
        img.alpha_composite(paint(head, (255, 253, 249), (242, 229, 217), (96, 78, 90), 4))
        d = ImageDraw.Draw(img)
        for fx in (-1, 1):
            d.ellipse([hx + fx * head_r * 0.42 - 9, hy - 8, hx + fx * head_r * 0.42 + 9, hy + 10], fill=AMBER)
            d.ellipse([hx + fx * head_r * 0.42 + 1, hy - 5, hx + fx * head_r * 0.42 + 6, hy], fill="#FFFFFF")
        d.polygon([(hx - 5, hy + head_r * 0.3), (hx + 5, hy + head_r * 0.3), (hx, hy + head_r * 0.38)], fill=LINE)
        draw_star(d, 330, 120, 9, "#FFE082")
    else:
        # lv3-8 成长链：1→3→5→7→8→9 尾 + 每级独立大件/背景
        n_tails = {3: 1, 4: 3, 5: 5, 6: 7, 7: 8, 8: 9}[lv]
        scale = {3: 0.52, 4: 0.80, 5: 0.92, 6: 1.08, 7: 1.22, 8: 1.34}[lv]
        cx, cy_body = 256, 330 - int(14 * (scale - 0.62) * 8)
        head_r = int(58 * scale)
        body_w, body_h = int(52 * scale), int(62 * scale)
        d = None
        # ---- 每级独立背景（相邻级感知差的主要来源）----
        if lv == 4:  # 淡紫晕
            img.alpha_composite(radial_glow(S, 256, 250, 190, (168, 142, 214), 72))
        if lv == 5:  # 暖金气韵（预览光环）
            img.alpha_composite(radial_glow(S, 256, 240, 200, (255, 226, 150), 40))
        if lv >= 6:  # 夜空
            scene_night(img, seed=lv, moon=(404, 92, int(34 + 12 * (lv - 6) * 4)), stars_n=14 + lv * 3,
                        tint=(124, 92, 200) if lv == 6 else (150, 110, 220), tint_a=58)
        if lv >= 7:  # 金色气韵
            img.alpha_composite(radial_glow(S, 256, cy_body - head_r * 0.4, int(230 * scale), (255, 214, 110), 52))
        if lv >= 8:  # 极光带
            aur = Image.new("RGBA", (S, S), (0, 0, 0, 0))
            ad = ImageDraw.Draw(aur)
            for i in range(3):
                ad.arc([40, 380 - i * 14, 472, 470 - i * 14], start=20, end=160, fill=(160, 230, 200, 90 - i * 20), width=10 - i * 2)
            aur = aur.filter(ImageFilter.GaussianBlur(4))
            img.alpha_composite(aur)
            d = ImageDraw.Draw(img)
        ground_shadow(img, 256, 452, int(150 * scale), 50 if lv >= 6 else 75)
        # 尾巴（身后，先画）
        fox_tails(img, 256, cy_body + body_h * 0.35, n_tails, length=int(125 * scale + 30), w0=int(44 * scale + 10), seed=lv)
        # 身体（暖白+阴影）
        body = ellipse_mask(S, S, 256, cy_body + body_h * 0.75, body_w, body_h)
        img.alpha_composite(paint(body, (255, 252, 247), (238, 224, 210), (96, 78, 90), 4))
        chest = ellipse_mask(S, S, 256, cy_body + body_h * 0.9, body_w * 0.55, body_h * 0.42)
        img.alpha_composite(paint(chest, (255, 255, 252), (246, 238, 228), None, 0))
        d = ImageDraw.Draw(img)
        for fx in (-1, 1):
            d.ellipse([256 + fx * body_w * 0.3 - body_w * 0.16, cy_body + body_h * 1.42,
                       256 + fx * body_w * 0.3 + body_w * 0.16, cy_body + body_h * 1.66],
                      fill=(255, 252, 247), outline=(104, 86, 96), width=3)
        # 胸月牙纹（lv4+ 签名）
        if lv >= 4:
            d.arc([256 - body_w * 0.28, cy_body + body_h * 0.62, 256 + body_w * 0.28, cy_body + body_h * 1.02],
                  start=0, end=180, fill=GOLD, width=4)
        # 头
        head_cy = cy_body - head_r * 0.72
        fox_head(img, 256, head_cy, head_r, detail=lv >= 4)
        d = ImageDraw.Draw(img)
        # ---- 每级大件升级 ----
        if lv >= 4:  # 月亮发饰 + 额印 + 金项圈
            moon_crown(img, 256, head_cy, head_r)
            d.ellipse([256 - body_w * 0.55, cy_body - body_h * 0.18, 256 + body_w * 0.55, cy_body + body_h * 0.28],
                      outline=(255, 179, 0, 255), width=int(5 * scale))
            d.arc([256 - 13 * scale, head_cy - head_r * 0.46, 256 + 13 * scale, head_cy - head_r * 0.14],
                  start=0, end=180, fill="#E53935", width=5)
        if lv >= 5:  # 金链月坠
            d.arc([256 - body_w * 0.5, cy_body + body_h * 0.35, 256 + body_w * 0.5, cy_body + body_h * 1.0],
                  start=0, end=180, fill=(255, 196, 60, 255), width=5)
            d.ellipse([256 - 10 * scale, cy_body + body_h * 0.82, 256 + 10 * scale, cy_body + body_h * 0.82 + 20 * scale],
                      fill="#FFD54F", outline="#C9A227")
            import random as _r
            _rnd = _r.Random(5)
            for _ in range(6):
                draw_star(d, 256 + _rnd.randint(-int(150 * scale), int(150 * scale)),
                          _rnd.randint(int(head_cy - head_r * 1.4), int(cy_body + body_h)), 4 + _rnd.randint(0, 4), "#FFE082")
        if lv >= 6:  # 红金披帛（大件高饱和）
            sash = poly_mask(S, S, [(256 - body_w * 1.5, cy_body + body_h * 0.2),
                                    (256 - body_w * 0.9, cy_body + body_h * 0.55),
                                    (256 + body_w * 0.9, cy_body + body_h * 1.35),
                                    (256 + body_w * 1.5, cy_body + body_h * 1.0),
                                    (256 + body_w * 1.2, cy_body + body_h * 0.9),
                                    (256 - body_w * 1.2, cy_body + body_h * 0.35)])
            img.alpha_composite(paint(sash, (255, 92, 92), (200, 40, 40), (150, 25, 25), 2))
            d = ImageDraw.Draw(img)
            d.arc([256 - int(100 * scale), 424, 256 + int(100 * scale), 480], start=10, end=170, fill=(226, 218, 250, 255), width=7)
        if lv >= 7:  # 金色圆环（头后，加大）+ 金瓣星尘
            d.ellipse([256 - int(175 * scale), head_cy - head_r - 26, 256 + int(175 * scale), head_cy - head_r + 14],
                      outline=(255, 200, 90, 240), width=9)
            import random as _r2
            _r2 = _r2.Random(77)
            for _ in range(10):
                ang = _r2.uniform(0, 2 * math.pi)
                rr = _r2.randint(int(120 * scale), int(190 * scale))
                x, y = 256 + int(rr * math.cos(ang)), int(cy_body) + int(rr * math.sin(ang) * 0.8)
                d.polygon([(x, y - 7), (x + 5, y), (x, y + 7), (x - 5, y)], fill=(255, 214, 106))
        if lv >= 8:  # 双星+星尘
            draw_star(d, 110, 140, 15, "#FFE082", "#C9A227")
            draw_star(d, 408, 190, 13, "#FFE082", "#C9A227")
            draw_star(d, 256, 84, 10, "#FFF3C4")
            fur_strokes(img, circle_mask(S, S, 256, head_cy, head_r), (238, 228, 218), n=16, seed=99)
    img.save(out)
    return out


# ---------------- 光之巨人·超新星 guang-chaohao ----------------

GOLD = (255, 200, 60)
GOLD2 = (255, 160, 40)
SILVER = (250, 250, 252)
SILVER2 = (228, 226, 232)
RED = (255, 80, 60)
RED2 = (220, 50, 40)
CORE = (255, 220, 90)


def hero_body(img, cx, cy, s, crest, core_glow, armor, reds, wings, halo, seed=3):
    """人型光之巨人 chibi。s=整体缩放；crest 头冠 0-2；core_glow 核心亮度 0-2；
    armor 金纹 0-2；reds 红纹 0-2；wings 光翼 0-1；halo 光环 0-1。"""
    head_r = int(44 * s)
    head_cy = cy - int(96 * s)
    # ---- 光翼（身后）----
    if wings:
        for fx in (-1, 1):
            wing = poly_mask(S, S, [(cx + fx * head_r * 0.6, head_cy + head_r),
                                    (cx + fx * int(150 * s), head_cy - int(60 * s)),
                                    (cx + fx * int(120 * s), head_cy + int(70 * s)),
                                    (cx + fx * head_r * 0.5, head_cy + head_r * 1.5)])
            wlay = paint(wing, (255, 240, 190), (255, 214, 106), (230, 170, 60), 2)
            wlay = wlay.filter(ImageFilter.GaussianBlur(1))
            img.alpha_composite(wlay)
    # ---- 光环（头后）----
    if halo:
        d = ImageDraw.Draw(img)
        d.ellipse([cx - int(120 * s), head_cy - head_r - 14, cx + int(120 * s), head_cy - head_r + 10],
                  outline=(255, 200, 90, 240), width=8)
    # ---- 腿 ----
    for fx in (-1, 1):
        leg = ellipse_mask(S, S, cx + fx * int(20 * s), cy + int(52 * s), int(15 * s), int(34 * s))
        img.alpha_composite(paint(leg, SILVER, SILVER2, (120, 116, 128), 3))
        boot = ellipse_mask(S, S, cx + fx * int(20 * s), cy + int(86 * s), int(17 * s), int(11 * s))
        if armor:
            img.alpha_composite(paint(boot, (255, 214, 90), (255, 170, 50), (215, 145, 40), 2))
        else:
            img.alpha_composite(paint(boot, (250, 248, 244), (232, 228, 220), (120, 116, 128), 2))
        if reds:
            rb = ellipse_mask(S, S, cx + fx * int(20 * s), cy + int(78 * s), int(15 * s), int(6 * s))
            img.alpha_composite(paint(rb, RED, RED2, None, 0))
    # ---- 躯干（宽肩收腰）----
    torso = poly_mask(S, S, [(cx - int(40 * s), head_cy + head_r * 0.5),
                             (cx + int(40 * s), head_cy + head_r * 0.5),
                             (cx + int(34 * s), cy + int(20 * s)),
                             (cx - int(34 * s), cy + int(20 * s))])
    # 肩部圆
    for fx in (-1, 1):
        sh = circle_mask(S, S, cx + fx * int(38 * s), head_cy + int(52 * s), int(16 * s))
        img.alpha_composite(paint(sh, SILVER, SILVER2, (120, 116, 128), 3))
        if armor:
            sh_a = circle_mask(S, S, cx + fx * int(38 * s), head_cy + int(52 * s), int(16 * s))
            img.alpha_composite(paint(sh_a, GOLD, GOLD2, (200, 140, 40), 2))
    img.alpha_composite(paint(torso, SILVER, SILVER2, (120, 116, 128), 3))
    d = ImageDraw.Draw(img)
    # 胸甲金纹
    if armor:
        chest = poly_mask(S, S, [(cx - int(32 * s), head_cy + int(48 * s)),
                                 (cx + int(32 * s), head_cy + int(48 * s)),
                                 (cx + int(26 * s), cy + int(16 * s)),
                                 (cx - int(26 * s), cy + int(16 * s))])
        cl = paint(chest, (255, 236, 180), (255, 200, 110), (220, 150, 50), 2)
        img.alpha_composite(cl)
        if armor > 1:
            for fx in (-1, 1):
                band = ellipse_mask(S, S, cx + fx * int(40 * s), cy - int(20 * s), int(9 * s), int(26 * s), rot=fx * 12)
                img.alpha_composite(paint(band, GOLD, GOLD2, (200, 140, 40), 2))
    # 红纹
    if reds:
        for fx in (-1, 1):
            band = ellipse_mask(S, S, cx + fx * int(42 * s), head_cy + int(56 * s), int(8 * s), int(22 * s), rot=fx * 10)
            img.alpha_composite(paint(band, RED, RED2, (180, 40, 30), 2))
        stripe = ellipse_mask(S, S, cx, cy + int(10 * s), int(16 * s), int(6 * s))
        img.alpha_composite(paint(stripe, RED, RED2, None, 0))
    # 手臂
    for fx in (-1, 1):
        arm = ellipse_mask(S, S, cx + fx * int(48 * s), head_cy + int(74 * s), int(11 * s), int(30 * s), rot=fx * 8)
        img.alpha_composite(paint(arm, SILVER, SILVER2, (120, 116, 128), 3))
        if armor:
            wf = ellipse_mask(S, S, cx + fx * int(49 * s), head_cy + int(92 * s), int(11 * s), int(7 * s))
            img.alpha_composite(paint(wf, (255, 214, 90), (255, 170, 50), (215, 145, 40), 2))
        if reds:
            hb = ellipse_mask(S, S, cx + fx * int(50 * s), head_cy + int(96 * s), int(10 * s), int(10 * s))
            img.alpha_composite(paint(hb, RED, RED2, None, 0))
    # ---- 头 ----
    head = circle_mask(S, S, cx, head_cy, head_r)
    img.alpha_composite(paint(head, (255, 255, 255), (238, 236, 242), (110, 106, 120), 3))
    d = ImageDraw.Draw(img)
    # 头冠（剪影点 1）
    if crest:
        ch = int(30 * crest * s)
        fin = poly_mask(S, S, [(cx - int(14 * s), head_cy - head_r * 0.6),
                               (cx, head_cy - head_r - ch),
                               (cx + int(14 * s), head_cy - head_r * 0.6)])
        img.alpha_composite(paint(fin, GOLD if crest > 1 else (255, 240, 200), GOLD2 if crest > 1 else (240, 220, 170),
                                  (210, 150, 50), 2))
        if crest > 1:
            img.alpha_composite(radial_glow(S, cx, head_cy - head_r - ch // 2, ch, (255, 214, 106), 80))
    # 眼（银色眼缝——光之巨人特征）
    for fx in (-1, 1):
        ex = cx + fx * head_r * 0.45
        ey = head_cy
        d.ellipse([ex - head_r * 0.22, ey - head_r * 0.1, ex + head_r * 0.22, ey + head_r * 0.14], fill="#FFF9C4")
        d.ellipse([ex - head_r * 0.22, ey - head_r * 0.1, ex + head_r * 0.22, ey + head_r * 0.14], outline=(110, 106, 120), width=2)
        d.ellipse([ex + head_r * 0.02, ey - head_r * 0.06, ex + head_r * 0.12, ey + head_r * 0.02], fill=(255, 255, 255))
    # 嘴
    d.arc([cx - head_r * 0.16, head_cy + head_r * 0.3, cx + head_r * 0.16, head_cy + head_r * 0.52], start=20, end=160, fill=(110, 106, 120), width=3)
    # ---- 胸口核心（剪影点 2）----
    core_r = int(15 * s * (1 + 0.25 * core_glow))
    d.ellipse([cx - core_r, cy - int(34 * s) - core_r, cx + core_r, cy - int(34 * s) + core_r],
              fill=(255, 244, 200) if core_glow else (250, 246, 236), outline=(150, 140, 120), width=3)
    if core_glow:
        img.alpha_composite(radial_glow(S, cx, cy - int(34 * s), core_r * 3, (255, 214, 90), 60 + 40 * core_glow))
        d = ImageDraw.Draw(img)
        draw_star(d, cx, cy - int(34 * s), core_r * 0.8, GOLD if core_glow > 1 else (255, 230, 140), (220, 150, 40))


def scene_space(img, seed=9, burst=False, tint=(90, 70, 160)):
    """星空场景（光之巨人系 lv6+）。"""
    import random
    rnd = random.Random(seed)
    img.alpha_composite(radial_glow(S, 256, 240, 250, tint, 46))
    d = ImageDraw.Draw(img)
    for _ in range(26):
        x, y = rnd.randint(20, S - 20), rnd.randint(20, S - 20)
        r = rnd.randint(2, 6)
        if rnd.random() < 0.35:
            draw_star(d, x, y, r + 2, "#FFE082")
        else:
            d.ellipse([x - r // 2, y - r // 2, x + r // 2, y + r // 2], fill="#FFF3C4")
    # 小行星
    for _ in range(3):
        x, y = rnd.randint(60, S - 60), rnd.randint(60, S - 100)
        d.ellipse([x - 8, y - 5, x + 8, y + 5], fill=(180, 170, 210, 200))
    if burst:
        img.alpha_composite(radial_glow(S, 256, 200, 230, (255, 190, 80), 70))
        d = ImageDraw.Draw(img)
        for i in range(16):
            ang = i * math.pi / 8 + 0.2
            d.line([(256 + 150 * math.cos(ang), 200 + 150 * math.sin(ang)),
                    (256 + 240 * math.cos(ang), 200 + 240 * math.sin(ang))],
                   fill=(255, 200, 90, 140), width=6)


def render_guang_chaohao(lv, out):
    img = Image.new("RGBA", (S, S), (0, 0, 0, 0))
    d = ImageDraw.Draw(img)
    if lv == 1:
        # 超新星胶囊
        img.alpha_composite(radial_glow(S, 256, 260, 150, (120, 90, 200), 45))
        cap = ellipse_mask(S, S, 256, 268, 52, 74)
        img.alpha_composite(paint(cap, (240, 238, 248), (190, 186, 208), (120, 116, 140), 4))
        glass = ellipse_mask(S, S, 256, 250, 40, 30)
        img.alpha_composite(paint(glass, (255, 240, 200), (255, 214, 106), (230, 170, 60), 2))
        d = ImageDraw.Draw(img)
        draw_star(d, 256, 250, 16, "#FFD54F", "#C9A227")
        d.ellipse([216, 296, 296, 340], outline=(255, 214, 106, 200), width=4)
        ground_shadow(img, 256, 372, 90, 60)
    elif lv == 2:
        # 光之种：光滴+微核
        img.alpha_composite(radial_glow(S, 256, 250, 210, (170, 130, 240), 110))
        drop = poly_mask(S, S, [(256, 120), (322, 260), (256, 360), (190, 260)])
        img.alpha_composite(paint(drop, (255, 236, 200), (255, 130, 50), (220, 90, 30), 4))
        d = ImageDraw.Draw(img)
        d.ellipse([236, 240, 276, 280], fill="#FFF9C4", outline=(230, 170, 60), width=3)
        draw_star(d, 256, 260, 9, "#FFD54F")
        for ang in (0.6, 2.2, 3.8, 5.4, 1.4, 4.6):
            x, y = 256 + 150 * math.cos(ang), 250 + 130 * math.sin(ang)
            draw_star(d, x, y, 8, "#FFE082")
        ground_shadow(img, 256, 380, 100, 60)
    else:
        scale = {3: 0.78, 4: 0.96, 5: 1.12, 6: 1.28, 7: 1.40, 8: 1.52}[lv]
        crest = {3: 1, 4: 2, 5: 2, 6: 2, 7: 2, 8: 2}[lv]
        core_glow = {3: 0, 4: 1, 5: 1, 6: 1, 7: 2, 8: 2}[lv]
        armor = {3: 0, 4: 1, 5: 2, 6: 2, 7: 2, 8: 2}[lv]
        reds = {3: 0, 4: 0, 5: 0, 6: 1, 7: 2, 8: 2}[lv]
        wings = {3: 0, 4: 0, 5: 0, 6: 0, 7: 1, 8: 1}[lv]
        halo = {3: 0, 4: 0, 5: 0, 6: 0, 7: 1, 8: 1}[lv]
        if lv >= 6:
            scene_space(img, seed=lv, burst=lv == 8)
        elif lv == 5:
            img.alpha_composite(radial_glow(S, 256, 250, 230, (255, 200, 110), 75))
        elif lv == 4:
            img.alpha_composite(radial_glow(S, 256, 250, 230, (120, 150, 255), 100))
        elif lv == 3:
            img.alpha_composite(radial_glow(S, 256, 260, 210, (150, 225, 205), 75))
        ground_shadow(img, 256, 452, int(140 * scale), 50 if lv >= 6 else 75)
        hcy = 330 - int(16 * (scale - 0.62) * 8)
        if lv >= 5:  # 金披风（身后大件）
            cape = poly_mask(S, S, [(256 - int(46 * scale), hcy - int(96 * scale) + int(44 * scale)),
                                    (256 + int(46 * scale), hcy - int(96 * scale) + int(44 * scale)),
                                    (256 + int(88 * scale), hcy + int(70 * scale)),
                                    (256, hcy + int(40 * scale)),
                                    (256 - int(88 * scale), hcy + int(70 * scale))])
            cl = paint(cape, (255, 220, 120), (255, 170, 50), (215, 145, 40), 3)
            img.alpha_composite(cl)
        hero_body(img, 256, hcy, scale,
                  crest, core_glow, armor, reds, wings, halo, seed=lv)
        d = ImageDraw.Draw(img)
        if lv == 8:  # 头顶星冠+双星
            draw_star(d, 130, 110, 15, "#FFE082", "#C9A227")
            draw_star(d, 400, 150, 13, "#FFE082", "#C9A227")
    img.save(out)
    return out


# ---------------- 凤凰 fenghuang ----------------

PH_RED = (255, 96, 64)
PH_RED2 = (224, 52, 32)
PH_ORG = (255, 143, 60)
PH_GOLD = (255, 200, 60)


def scene_flame(img, seed=4, a=50):
    """火焰场景：暖橙光 + 火星 + 升腾火纹。"""
    import random
    rnd = random.Random(seed)
    img.alpha_composite(radial_glow(S, 256, 300, 250, (255, 120, 50), a))
    img.alpha_composite(radial_glow(S, 256, 200, 180, (255, 190, 90), a // 2))
    d = ImageDraw.Draw(img)
    for _ in range(18):
        x, y = rnd.randint(40, S - 40), rnd.randint(200, S - 40)
        r = rnd.randint(2, 5)
        d.ellipse([x - r, y - r, x + r, y + r], fill=(255, 214, 106, 220))
    for _ in range(5):
        x = rnd.randint(60, S - 60)
        y = rnd.randint(260, 380)
        d.arc([x - 14, y, x + 14, y + 40], start=0, end=180,
              fill=(255, 160, 60, 160), width=3)


def scene_sunrise(img, seed=8):
    """日出场景：大日轮 + 光芒。"""
    import random
    rnd = random.Random(seed)
    img.alpha_composite(radial_glow(S, 256, 230, 260, (255, 160, 60), 60))
    d = ImageDraw.Draw(img)
    d.ellipse([256 - 130, 230 - 130, 256 + 130, 230 + 130], fill=(255, 214, 106, 200))
    d.ellipse([256 - 100, 230 - 100, 256 + 100, 230 + 100], fill=(255, 240, 180, 230))
    for i in range(20):
        ang = i * math.pi / 10
        d.line([(256 + 150 * math.cos(ang), 230 + 150 * math.sin(ang)),
                (256 + 230 * math.cos(ang), 230 + 230 * math.sin(ang))], fill=(255, 200, 90, 150), width=5)
    for _ in range(14):
        x, y = rnd.randint(30, S - 30), rnd.randint(30, S - 30)
        draw_star(d, x, y, rnd.randint(4, 8), "#FFE082")


def render_fenghuang(lv, out):
    img = Image.new("RGBA", (S, S), (0, 0, 0, 0))
    d = ImageDraw.Draw(img)
    if lv == 1:
        # 日羽蛋
        img.alpha_composite(radial_glow(S, 256, 250, 170, (255, 150, 60), 70))
        egg = ellipse_mask(S, S, 256, 268, 84, 106)
        img.alpha_composite(paint(egg, (255, 138, 90), (224, 52, 32), (170, 40, 25), 4))
        d = ImageDraw.Draw(img)
        # 羽毛纹
        for ang in (200, 245, 290):
            x, y = 256 + 40 * math.cos(math.radians(ang)), 268 + 55 * math.sin(math.radians(ang))
            d.arc([x - 14, y - 18, x + 14, y + 10], start=180, end=360, fill=(255, 200, 60, 230), width=5)
        d.ellipse([226, 236, 286, 268], fill=(255, 214, 106, 120))
        draw_star(d, 320, 210, 9, "#FFE082")
        ground_shadow(img, 256, 396, 110, 70)
    elif lv == 2:
        # 凤凰神婴：裂蛋+雏鸟探头
        img.alpha_composite(radial_glow(S, 256, 250, 190, (255, 150, 60), 85))
        egg = ellipse_mask(S, S, 256, 292, 90, 110)
        img.alpha_composite(paint(egg, (255, 138, 90), (224, 52, 32), (170, 40, 25), 4))
        d = ImageDraw.Draw(img)
        d.line([(200, 244), (226, 266), (212, 288), (240, 304)], fill=(170, 40, 25), width=4)
        d.line([(312, 252), (290, 274), (306, 296)], fill=(170, 40, 25), width=4)
        # 雏鸟头
        hx, hy, hr = 256, 156, 46
        head = circle_mask(S, S, hx, hy, hr)
        img.alpha_composite(paint(head, (255, 160, 110), (232, 72, 40), (170, 40, 25), 3))
        d = ImageDraw.Draw(img)
        # 小喙
        d.polygon([(hx + hr * 0.7, hy - 4), (hx + hr * 1.15, hy + 4), (hx + hr * 0.7, hy + 12)], fill="#FFB300", outline="#E65100")
        for fx in (-1, 1):
            d.ellipse([hx + fx * hr * 0.4 - 8, hy - 6, hx + fx * hr * 0.4 + 8, hy + 10], fill="#4E342E")
            d.ellipse([hx + fx * hr * 0.4 + 1, hy - 4, hx + fx * hr * 0.4 + 5, hy], fill="#FFFFFF")
        # 头顶绒羽
        d.polygon([(hx - 12, hy - hr * 0.8), (hx, hy - hr * 1.3), (hx + 12, hy - hr * 0.8)], fill="#FFD54F", outline="#E65100")
        draw_star(d, 330, 110, 8, "#FFE082")
        ground_shadow(img, 256, 400, 120, 70)
    else:
        n_plumes = {3: 2, 4: 4, 5: 6, 6: 7, 7: 8, 8: 9}[lv]
        scale = {3: 0.66, 4: 0.80, 5: 0.94, 6: 1.10, 7: 1.24, 8: 1.38}[lv]
        cx, cy = 256, 320 - int(12 * (scale - 0.66) * 8)
        # ---- 场景（每级不同）----
        if lv >= 6:
            scene_flame(img, seed=lv, a=60 if lv == 6 else 80)
        if lv >= 8:
            scene_sunrise(img, seed=8)
        elif lv == 5:
            img.alpha_composite(radial_glow(S, 256, 250, 210, (255, 170, 80), 55))
        elif lv == 4:
            img.alpha_composite(radial_glow(S, 256, 260, 200, (255, 130, 60), 45))
        elif lv == 3:
            img.alpha_composite(radial_glow(S, 256, 270, 190, (255, 200, 140), 35))
        ground_shadow(img, 256, 456, int(140 * scale), 50 if lv >= 6 else 75)
        # ---- 流羽尾（身后，数量=成长标志）----
        tail_fan(img, cx, cy + int(30 * scale), n_plumes,
                 length=int(130 * scale + 20), w0=int(26 * scale + 6), seed=lv,
                 ang_center=90, ang_spread=60 + n_plumes * 10,
                 col_body=PH_ORG, col_body2=PH_RED, col_tip=PH_GOLD, col_tip2=(255, 170, 60),
                 tip_from=0.75, out_col=(200, 60, 30))
        # ---- 翅膀（lv5 折翼→lv6 展开）----
        if lv >= 6:
            for fx in (-1, 1):
                wing = poly_mask(S, S, [(cx + fx * int(30 * scale), cy - int(50 * scale)),
                                        (cx + fx * int(130 * scale), cy - int(100 * scale)),
                                        (cx + fx * int(120 * scale), cy + int(10 * scale)),
                                        (cx + fx * int(26 * scale), cy + int(30 * scale))])
                wl = paint(wing, (255, 150, 90), (224, 60, 30), (180, 45, 25), 3)
                img.alpha_composite(wl)
                d2 = ImageDraw.Draw(wl)
                for i in range(3):
                    d2.line([(cx + fx * int(60 * scale), cy - int(60 * scale + i * 30 * scale)),
                             (cx + fx * int(100 * scale), cy - int(40 * scale + i * 24 * scale))],
                            fill=(255, 200, 60, 200), width=3)
                img.alpha_composite(wl)
        # ---- 身体 ----
        body = ellipse_mask(S, S, cx, cy, int(46 * scale), int(52 * scale))
        img.alpha_composite(paint(body, (255, 150, 100), (228, 70, 38), (170, 40, 25), 4))
        belly = ellipse_mask(S, S, cx, cy + int(14 * scale), int(28 * scale), int(32 * scale))
        img.alpha_composite(paint(belly, (255, 214, 150), (255, 180, 100), None, 0))
        d = ImageDraw.Draw(img)
        # 腿
        for fx in (-1, 1):
            d.line([(cx + fx * int(16 * scale), cy + int(48 * scale)), (cx + fx * int(16 * scale), cy + int(78 * scale))], fill="#E65100", width=int(5 * scale))
            d.ellipse([cx + fx * int(16 * scale) - int(8 * scale), cy + int(78 * scale), cx + fx * int(16 * scale) + int(8 * scale), cy + int(88 * scale)], fill="#FFB300")
        # ---- 颈+头（细颈小鸟头，剪影点 3）----
        neck = poly_mask(S, S, [(cx - int(10 * scale), cy - int(40 * scale)),
                                (cx + int(10 * scale), cy - int(40 * scale)),
                                (cx + int(8 * scale), cy - int(86 * scale)),
                                (cx - int(8 * scale), cy - int(86 * scale))])
        img.alpha_composite(paint(neck, (255, 150, 100), (232, 80, 44), (170, 40, 25), 2))
        head_r = int(30 * scale)
        hx, hy = cx, cy - int(96 * scale)
        head = circle_mask(S, S, hx, hy, head_r)
        img.alpha_composite(paint(head, (255, 160, 110), (232, 72, 40), (170, 40, 25), 3))
        d = ImageDraw.Draw(img)
        # 喙
        d.polygon([(hx + head_r * 0.75, hy - head_r * 0.15), (hx + head_r * 1.3, hy + head_r * 0.08), (hx + head_r * 0.75, hy + head_r * 0.32)],
                  fill="#FFB300", outline="#E65100")
        # 眼
        d.ellipse([hx + head_r * 0.1, hy - head_r * 0.28, hx + head_r * 0.55, hy + head_r * 0.12], fill="#4E342E")
        d.ellipse([hx + head_r * 0.32, hy - head_r * 0.2, hx + head_r * 0.46, hy - head_r * 0.02], fill="#FFFFFF")
        # 焰冠（剪影点 1，lv4+ 变金色火苗）
        for i, off in enumerate((-1, 0, 1)):
            fh = int((16 + 10 * (lv >= 4)) * scale)
            d.polygon([(hx + off * head_r * 0.4 - 5 * scale, hy - head_r * 0.75),
                       (hx + off * head_r * 0.4 + (6 * i) * scale, hy - head_r * 0.75 - fh),
                       (hx + off * head_r * 0.4 + 5 * scale, hy - head_r * 0.75)],
                      fill=PH_GOLD if lv >= 4 else PH_ORG, outline=(220, 140, 40) if lv >= 4 else None)
        # 每级大件
        if lv >= 5:  # 金项圈
            d.arc([cx - int(20 * scale), cy - int(46 * scale), cx + int(20 * scale), cy - int(26 * scale)],
                  start=0, end=180, fill=PH_GOLD, width=int(5 * scale))
            d.ellipse([cx - 5, cy - int(30 * scale), cx + 5, cy - int(30 * scale) + 10], fill=PH_GOLD)
        if lv >= 7:  # 光环
            d.ellipse([hx - int(56 * scale), hy - head_r - 16, hx + int(56 * scale), hy - head_r + 8],
                      outline=(255, 200, 90, 240), width=7)
        if lv >= 8:  # 光翼+星冠
            draw_star(d, hx, hy - head_r - 26 * scale, 12 * scale, "#FFE082", "#C9A227")
            img.alpha_composite(radial_glow(S, hx, hy, int(90 * scale), (255, 220, 120), 60))
    img.save(out)
    return out


# ---------------- 獬豸 xiezhi ----------------

XZ_WHITE = (255, 253, 250)
XZ_CREAM = (238, 230, 222)
XZ_DARK = (52, 48, 58)
XZ_HORN = (255, 200, 60)
XZ_WOOD = (150, 100, 60)


def gavel(img, x, y, s, rot=0):
    """法槌（手柄+槌头）。"""
    d = ImageDraw.Draw(img)
    d.line([(x, y), (x + 14 * s, y + 34 * s)], fill=XZ_WOOD, width=int(5 * s))
    head = ellipse_mask(S, S, x + 18 * s, y + 40 * s, int(14 * s), int(11 * s))
    img.alpha_composite(paint(head, (170, 116, 70), (120, 78, 44), (90, 58, 34), 2))
    d.ellipse([x + 18 * s - 5 * s, y + 40 * s - 30 * s, x + 18 * s + 5 * s, y + 40 * s - 22 * s],
              fill=XZ_HORN, outline=(200, 140, 40))


def scene_justice(img, seed=6, a=40, tint=(110, 120, 200)):
    """公正场景：靛蓝/金底 + 金色天平。"""
    import random
    rnd = random.Random(seed)
    img.alpha_composite(radial_glow(S, 256, 240, 250, tint, a))
    d = ImageDraw.Draw(img)
    # 天平（背景小图，左上）
    tx, ty = 96, 110
    d.line([(tx, ty - 30), (tx, ty + 34)], fill=(255, 214, 106, 200), width=4)
    d.line([(tx - 26, ty - 18), (tx + 26, ty - 18)], fill=(255, 214, 106, 200), width=4)
    for fx in (-1, 1):
        d.line([(tx + fx * 26, ty - 18), (tx + fx * 26, ty + 2)], fill=(255, 214, 106, 160), width=2)
        d.arc([tx + fx * 26 - 12, ty + 2, tx + fx * 26 + 12, ty + 22], start=0, end=180, fill=(255, 214, 106, 200), width=3)
    for _ in range(12):
        x, y = rnd.randint(30, S - 30), rnd.randint(30, 260)
        draw_star(d, x, y, rnd.randint(3, 7), (255, 224, 130, 180))


def xiezhi_head(img, cx, cy, r, horn=0, detail=1, brow=True):
    """獬豸头：羊耳+黑额纹+可选独角。brow=False 时素头（lv3 专用，额纹 lv4 起）。"""
    # 羊耳（剪影点 2）
    for fx in (-1, 1):
        ear = poly_mask(S, S, [(cx + fx * r * 0.5, cy - r * 0.6),
                               (cx + fx * r * 1.15, cy - r * 0.95),
                               (cx + fx * r * 0.85, cy - r * 0.1)])
        img.alpha_composite(paint(ear, XZ_WHITE, XZ_CREAM, (90, 84, 96), 3))
    head = circle_mask(S, S, cx, cy, r)
    img.alpha_composite(paint(head, (255, 253, 250), XZ_CREAM, (90, 84, 96), 4))
    d = ImageDraw.Draw(img)
    # 额纹（剪影点：黑纹）
    if brow:
        d.arc([cx - r * 0.3, cy - r * 0.55, cx + r * 0.3, cy - r * 0.15], start=0, end=180, fill=XZ_DARK, width=4)
        d.line([(cx, cy - r * 0.55), (cx, cy - r * 0.75)], fill=XZ_DARK, width=4)
    # 眼
    for fx in (-1, 1):
        d.ellipse([cx + fx * r * 0.42 - r * 0.14, cy - r * 0.1, cx + fx * r * 0.42 + r * 0.14, cy + r * 0.16], fill="#3A3240")
        d.ellipse([cx + fx * r * 0.42 + 2, cy - r * 0.05, cx + fx * r * 0.42 + 7, cy + 2], fill="#FFFFFF")
    # 鼻嘴
    d.ellipse([cx - r * 0.1, cy + r * 0.24, cx + r * 0.1, cy + r * 0.38], fill="#8A7F92")
    d.arc([cx - r * 0.16, cy + r * 0.3, cx, cy + r * 0.5], start=20, end=160, fill=(90, 84, 96), width=3)
    d.arc([cx, cy + r * 0.3, cx + r * 0.16, cy + r * 0.5], start=20, end=160, fill=(90, 84, 96), width=3)
    # 腮红
    for fx in (-1, 1):
        d.ellipse([cx + fx * r * 0.62 - r * 0.1, cy + r * 0.18, cx + fx * r * 0.62 + r * 0.1, cy + r * 0.32], fill=(255, 190, 200, 100))
    # 独角（剪影点 1）
    if horn:
        horn_h = int(r * 0.9 * horn)
        hn = poly_mask(S, S, [(cx - r * 0.14, cy - r * 0.78), (cx + r * 0.1, cy - r * 0.78 - horn_h * 0.55),
                              (cx + r * 0.3, cy - r * 0.78 - horn_h), (cx + r * 0.14, cy - r * 0.8 - horn_h * 0.5)])
        img.alpha_composite(paint(hn, XZ_HORN, (255, 160, 40), (200, 140, 40), 2))
        d = ImageDraw.Draw(img)


def render_xiezhi(lv, out):
    img = Image.new("RGBA", (S, S), (0, 0, 0, 0))
    d = ImageDraw.Draw(img)
    if lv == 1:
        # 法槌蛋（深靛蓝壳——与 lv2 白蛋+金底拉开双维度：壳色+底色）
        img.alpha_composite(radial_glow(S, 256, 250, 175, (96, 104, 188), 110))
        egg = ellipse_mask(S, S, 256, 268, 84, 106)
        img.alpha_composite(paint(egg, (84, 76, 156), (42, 36, 102), (26, 22, 70), 5))
        d = ImageDraw.Draw(img)
        d.arc([208, 216, 304, 316], start=30, end=150, fill=(255, 214, 106, 255), width=10)
        d.line([(224, 304), (258, 266)], fill=(255, 214, 106), width=9)
        d.ellipse([244, 246, 280, 274], fill=(255, 214, 106), outline=(200, 140, 40), width=3)
        draw_star(d, 256, 210, 8, "#FFE082")
        ground_shadow(img, 256, 396, 110, 60)
    elif lv == 2:
        # 神婴：裂蛋+露头（金底加强——与 lv3 青底拉开 2→3）
        img.alpha_composite(radial_glow(S, 256, 250, 200, (255, 190, 90), 125))
        draw_star(d, 130, 120, 10, "#FFE082", "#C9A227")
        draw_star(d, 390, 150, 8, "#FFE082", "#C9A227")
        egg = ellipse_mask(S, S, 256, 292, 90, 110)
        img.alpha_composite(paint(egg, XZ_WHITE, XZ_CREAM, (90, 84, 96), 4))
        d = ImageDraw.Draw(img)
        d.line([(200, 244), (226, 266), (212, 288)], fill=(90, 84, 96), width=4)
        d.line([(312, 252), (290, 274), (306, 296)], fill=(90, 84, 96), width=4)
        xiezhi_head(img, 256, 148, 58, horn=0.8)
        d = ImageDraw.Draw(img)
        d.polygon([(256 - 8, 148 - 58 - 14), (256 - 34, 148 - 58 - 34), (256 - 4, 148 - 58 - 2)], fill="#42A5F5", outline="#1565C0")
        d.polygon([(256 + 8, 148 - 58 - 14), (256 + 34, 148 - 58 - 34), (256 + 4, 148 - 58 - 2)], fill="#42A5F5", outline="#1565C0")
        d.ellipse([256 - 6, 148 - 58 - 20, 256 + 6, 148 - 58 - 4], fill="#42A5F5", outline="#1565C0")
        ground_shadow(img, 256, 400, 120, 60)
    else:
        scale = {3: 0.44, 4: 0.88, 5: 0.94, 6: 1.10, 7: 1.24, 8: 1.36}[lv]
        cx, cy = 256, 330 - int(12 * (scale - 0.50) * 8)
        # 场景
        if lv == 6:
            scene_justice(img, seed=lv, a=60)
        if lv == 7:
            scene_justice(img, seed=lv, a=80, tint=(200, 170, 80))
            img.alpha_composite(radial_glow(S, 256, 240, 220, (255, 214, 110), 50))
        if lv == 8:
            scene_justice(img, seed=lv, a=100, tint=(230, 190, 90))
            img.alpha_composite(radial_glow(S, 256, 240, 240, (255, 220, 120), 70))
        elif lv == 5:
            img.alpha_composite(radial_glow(S, 256, 250, 210, (255, 210, 130), 50))
        elif lv == 4:
            img.alpha_composite(radial_glow(S, 256, 260, 210, (178, 112, 245), 130))
        elif lv == 3:
            # 草原（2→3/3→4 结构增量：全场唯一有地面的阶段，小羊立在草地上）
            img.alpha_composite(radial_glow(S, 256, 270, 190, (90, 205, 195), 120))
            meadow = poly_mask(S, S, [(0, 402), (120, 374), (256, 366), (392, 374), (512, 402), (512, 512), (0, 512)])
            img.alpha_composite(paint(meadow, (150, 220, 140), (86, 170, 90), None, 0))
            d = ImageDraw.Draw(img)
            import random as _mr
            _mrr = _mr.Random(33)
            for _ in range(16):
                gx = _mrr.randint(20, 492)
                gy = _mrr.randint(384, 478)
                d.line([(gx, gy), (gx + _mrr.randint(-4, 4), gy - _mrr.randint(8, 16))], fill=(70, 150, 80, 255), width=3)
            for _ in range(3):  # 小白花
                gx, gy = _mrr.randint(60, 452), _mrr.randint(392, 448)
                for fx2 in (-1, 1):
                    d.ellipse([gx + fx2 * 5 - 3, gy - 3, gx + fx2 * 5 + 3, gy + 3], fill="#FFFFFF")
                    d.ellipse([gx - 3, gy + fx2 * 5 - 3, gx + 3, gy + fx2 * 5 + 3], fill="#FFFFFF")
                d.ellipse([gx - 2, gy - 2, gx + 2, gy + 2], fill="#FFD54F")
        ground_shadow(img, 256, 456, int(130 * scale), 50 if lv >= 6 else 75)
        head_r = int(52 * scale)
        head_cy = cy - int(16 * scale)
        if lv >= 7:  # 金袍（法官袍，体后——6→7 主增量，大面积高饱和金）
            robe = poly_mask(S, S, [(cx - int(30 * scale), head_cy + int(18 * scale)),
                                    (cx + int(30 * scale), head_cy + int(18 * scale)),
                                    (cx + int(85 * scale), cy + int(100 * scale)),
                                    (cx - int(85 * scale), cy + int(100 * scale))])
            img.alpha_composite(paint(robe, (255, 214, 106), (255, 170, 50), (200, 140, 40), 3))
            d = ImageDraw.Draw(img)
        # 身体
        body = ellipse_mask(S, S, cx, cy + int(30 * scale), int(56 * scale), int(58 * scale))
        img.alpha_composite(paint(body, (255, 253, 250), XZ_CREAM, (90, 84, 96), 4))
        d = ImageDraw.Draw(img)
        # 黑纹（身体侧斑）
        for fx in (-1, 1):
            d.ellipse([cx + fx * int(40 * scale) - int(10 * scale), cy + int(16 * scale),
                       cx + fx * int(40 * scale) + int(10 * scale), cy + int(30 * scale)], fill=(XZ_DARK + (230,)))
        # 前腿
        for fx in (-1, 1):
            d.ellipse([cx + fx * int(24 * scale) - int(12 * scale), cy + int(74 * scale),
                       cx + fx * int(24 * scale) + int(12 * scale), cy + int(92 * scale)],
                      fill=(255, 253, 250), outline=(90, 84, 96))
        # 头
        head_r = int(52 * scale)
        head_cy = cy - int(16 * scale)
        xiezhi_head(img, cx, head_cy, head_r, horn={3: 0, 4: 1.0, 5: 1.2, 6: 1.4, 7: 1.5, 8: 1.6}[lv],
                    detail=lv, brow=(lv >= 4))
        d = ImageDraw.Draw(img)
        # 每级大件
        if lv >= 4:  # 金项圈（3→4 高饱和大件，实心金带）+ 法槌
            band = ellipse_mask(S, S, cx, head_cy + int(40 * scale), int(32 * scale), int(12 * scale))
            img.alpha_composite(paint(band, (255, 214, 106), (255, 170, 50), (200, 140, 40), 3))
            d = ImageDraw.Draw(img)
            d.ellipse([cx - 6 * scale, head_cy + int(36 * scale), cx + 6 * scale, head_cy + int(44 * scale)],
                      fill=XZ_HORN, outline=(200, 140, 40))
            # lv4 首次持槌：加大法槌（3→4 结构增量）+ 槌击星火
            gavel(img, cx + int(52 * scale), head_cy + int(20 * scale), scale * (1.7 if lv == 4 else 1.0))
            if lv == 4:
                draw_star(d, cx + int(78 * scale), head_cy - int(4 * scale), 9, "#FFE082", "#C9A227")
                draw_star(d, cx + int(94 * scale), head_cy + int(30 * scale), 7, "#FFE082", "#C9A227")
        if lv >= 5:  # 法官绶带
            sash = poly_mask(S, S, [(cx - int(56 * scale), cy - int(6 * scale)),
                                    (cx + int(56 * scale), cy + int(26 * scale)),
                                    (cx + int(56 * scale), cy + int(44 * scale)),
                                    (cx - int(56 * scale), cy + int(12 * scale))])
            img.alpha_composite(paint(sash, (255, 80, 60), (200, 40, 30), (160, 30, 25), 2))
            d = ImageDraw.Draw(img)
            d.ellipse([cx - 6 * scale, cy + int(18 * scale), cx + 6 * scale, cy + int(18 * scale) + 12 * scale],
                      fill=XZ_HORN, outline=(200, 140, 40))
        if lv >= 6:  # 金鳞肩饰
            for fx in (-1, 1):
                d.ellipse([cx + fx * int(44 * scale) - int(12 * scale), head_cy + int(30 * scale),
                           cx + fx * int(44 * scale) + int(12 * scale), head_cy + int(46 * scale)],
                          fill=XZ_HORN, outline=(200, 140, 40))
            d = ImageDraw.Draw(img)
        if lv >= 7:  # 光环
            d.ellipse([cx - int(80 * scale), head_cy - head_r - 18, cx + int(80 * scale), head_cy - head_r + 6],
                      outline=(255, 200, 90, 240), width=8)
        if lv >= 8:  # 冠+光柱+星环
            for i in range(8):
                ang = math.pi + i * math.pi / 7
                sx, sy = cx + int(120 * scale * math.cos(ang)), head_cy - head_r + int(60 * scale * math.sin(ang))
                draw_star(d, sx, sy, int(7 * scale), "#FFE082", "#C9A227")
            draw_star(d, cx, head_cy - head_r - int(46 * scale), int(18 * scale), "#FFE082", "#C9A227")
            col = Image.new("RGBA", (S, S), (0, 0, 0, 0))
            cd = ImageDraw.Draw(col)
            cd.polygon([(cx - int(44 * scale), 0), (cx + int(44 * scale), 0),
                        (cx + int(84 * scale), head_cy), (cx - int(84 * scale), head_cy)], fill=(255, 224, 130, 120))
            img.alpha_composite(col.filter(ImageFilter.GaussianBlur(6)))
    img.save(out)
    return out


# ---------------- 哪吒 nezha ----------------

NZ_SKIN = (255, 225, 200)
NZ_SKIN2 = (250, 205, 175)
NZ_RED = (235, 70, 55)
NZ_RED2 = (195, 45, 35)
NZ_HAIR = (70, 50, 48)
NZ_GOLD = (255, 205, 60)
NZ_GOLD2 = (255, 160, 40)
NZ_FIRE = (255, 130, 50)


def windfire_wheel(img, wx, wy, r, ignited=0, seed=1):
    """风火轮：金轮环+火焰（0=未燃金轮 / 1=燃火苗 / 2=全燃+光晕）。"""
    import random
    rnd = random.Random(seed)
    d = ImageDraw.Draw(img)
    d.ellipse([wx - r, wy - int(r * 0.72), wx + r, wy + int(r * 0.72)], outline=NZ_GOLD, width=max(3, int(r * 0.18)))
    d.ellipse([wx - int(r * 0.55), wy - int(r * 0.4), wx + int(r * 0.55), wy + int(r * 0.4)], outline=(255, 235, 170), width=2)
    d.line([(wx - int(r * 0.55), wy), (wx + int(r * 0.55), wy)], fill=(255, 235, 170), width=2)
    if ignited >= 1:
        n = 5 if ignited == 2 else 3
        for i in range(n):
            x = wx + rnd.randint(-int(r * 0.85), int(r * 0.85))
            fl = rnd.randint(8, 14) if ignited == 2 else rnd.randint(5, 8)
            d.arc([x - 4, wy + int(r * 0.5), x + 4, wy + int(r * 0.5) + fl], start=0, end=180, fill=NZ_FIRE, width=3)
        if ignited == 2:
            w2 = max(int(r * 4), 40)
            lay = radial_glow(w2, w2 // 2, w2 // 2, int(r * 1.3), (255, 120, 40), 85)
            img.alpha_composite(lay, (int(wx - w2 / 2), int(wy + r * 0.3 - w2 / 2)))


def qiankun_ring(img, wx, wy, r, glow=0):
    """乾坤圈：金环，glow>0 加金晕。"""
    if glow:
        img.alpha_composite(radial_glow(S, int(wx), int(wy), int(r * 2.4), (255, 200, 80), 55 + 25 * glow))
    d = ImageDraw.Draw(img)
    d.ellipse([wx - r, wy - r, wx + r, wy + r], outline=NZ_GOLD, width=max(4, int(r * 0.3)))
    d.ellipse([wx - int(r * 0.72), wy - int(r * 0.72), wx + int(r * 0.72), wy + int(r * 0.72)], outline=(255, 240, 180), width=2)


def nezha_ribbon(img, cx, cy, s):
    """红绫：斜肩带 + 两侧飞舞大绫（lv4+ 大件，红金面积全身 1/3）。"""
    band = tapered_tail(S, S, cx - int(30 * s), cy - int(44 * s), math.radians(28), int(74 * s), int(15 * s), curve=0.15)
    img.alpha_composite(paint(band, NZ_RED, NZ_RED2, (150, 40, 30), 2))
    for fx, a0 in ((-1, 118), (1, 62)):
        for da, ln, w in ((-12, 1.0, 1.0), (10, 0.8, 0.75)):
            tail = tapered_tail(S, S, cx + fx * int(24 * s), cy - int(30 * s),
                                math.radians(a0 + da), int(95 * s * ln), int(20 * s * w), curve=fx * 0.45)
            img.alpha_composite(paint(tail, NZ_RED, NZ_RED2, (150, 40, 30), 2))


def nezha_head(img, cx, cy, r, ribbons=1, crown=0):
    """哪吒头：双丸子头+红发带（剪影点 1）+红额头印+圆眼。crown=火苗冠(lv8)。"""
    d = ImageDraw.Draw(img)
    # 双丸子（剪影点 1）
    for fx in (-1, 1):
        bx, by = int(cx + fx * r * 0.75), int(cy - r * 0.95)
        br = int(r * 0.36)
        bun = circle_mask(S, S, bx, by, br)
        img.alpha_composite(paint(bun, (104, 74, 66), (58, 42, 40), (42, 30, 28), 2))
        d = ImageDraw.Draw(img)
        # 红绫尾（每丸子 2 条，ribbons 控制长度）
        if ribbons:
            lns = int(r * (0.9 + 0.35 * ribbons))
            angs = (130, 100) if fx < 0 else (50, 80)
            for k, a0 in enumerate(angs):
                tail = tapered_tail(S, S, bx, by + br // 2, math.radians(a0 + k * 6),
                                    int(lns * (1 - 0.25 * k)), int(r * 0.16), curve=fx * 0.5)
                img.alpha_composite(paint(tail, NZ_RED, NZ_RED2, None, 0))
                d = ImageDraw.Draw(img)
    # 头
    head = circle_mask(S, S, cx, cy, r)
    img.alpha_composite(paint(head, NZ_SKIN, NZ_SKIN2, (150, 110, 90), 3))
    d = ImageDraw.Draw(img)
    # 发帽
    d.pieslice([cx - r * 0.96, cy - r * 0.96, cx + r * 0.96, cy + r * 0.96], start=200, end=340, fill=NZ_HAIR)
    # 红发带
    d.rectangle([cx - r * 0.9, cy - r * 0.52, cx + r * 0.9, cy - r * 0.30], fill=NZ_RED, outline=(150, 40, 30))
    # 额印（红点）
    d.ellipse([cx - r * 0.08, cy - r * 0.22, cx + r * 0.08, cy - r * 0.06], fill=(230, 60, 50))
    # 眼（圆大眼）
    for fx in (-1, 1):
        ex, ey = cx + fx * r * 0.38, cy + r * 0.08
        d.ellipse([ex - r * 0.16, ey - r * 0.2, ex + r * 0.16, ey + r * 0.2], fill=(60, 40, 40))
        d.ellipse([ex + r * 0.03, ey - r * 0.14, ex + r * 0.12, ey - r * 0.04], fill="#FFFFFF")
    # 嘴（红唇小笑）
    d.ellipse([cx - r * 0.12, cy + r * 0.34, cx + r * 0.12, cy + r * 0.5], fill=(200, 80, 66))
    # 腮红
    for fx in (-1, 1):
        d.ellipse([cx + fx * r * 0.6 - r * 0.14, cy + r * 0.16, cx + fx * r * 0.6 + r * 0.14, cy + r * 0.32],
                  fill=(255, 160, 150, 120))
    # 火苗冠（lv8）
    if crown:
        for i, off in enumerate((-2, -1, 0, 1, 2)):
            fh = int(r * (0.42 if i != 2 else 0.62))
            x = cx + off * r * 0.4
            flame = poly_mask(S, S, [(x - r * 0.13, cy - r * 0.85),
                                     (x + (3 - abs(i)) * 2, cy - r * 0.85 - fh),
                                     (x + r * 0.13, cy - r * 0.85)])
            img.alpha_composite(paint(flame, NZ_GOLD if i == 2 else NZ_FIRE, NZ_GOLD2, (220, 120, 40), 2))
        d = ImageDraw.Draw(img)


def nezha_body(img, cx, cy, s, armor=0):
    """哪吒身：更圆胖人型（肤色+红短裤金腰带+红鞋）。armor=1 金甲小背心。"""
    d = ImageDraw.Draw(img)
    # 腿（短粗）
    for fx in (-1, 1):
        leg = ellipse_mask(S, S, cx + fx * int(15 * s), cy + int(52 * s), int(11 * s), int(18 * s))
        img.alpha_composite(paint(leg, NZ_SKIN, NZ_SKIN2, (150, 110, 90), 3))
    # 红鞋
    for fx in (-1, 1):
        foot = ellipse_mask(S, S, cx + fx * int(15 * s), cy + int(74 * s), int(13 * s), int(8 * s))
        img.alpha_composite(paint(foot, NZ_RED, NZ_RED2, (150, 40, 30), 2))
    # 红短裤
    shorts = poly_mask(S, S, [(cx - int(32 * s), cy + int(26 * s)), (cx + int(32 * s), cy + int(26 * s)),
                              (cx + int(20 * s), cy + int(46 * s)), (cx - int(20 * s), cy + int(46 * s))])
    img.alpha_composite(paint(shorts, NZ_RED, NZ_RED2, (150, 40, 30), 2))
    d = ImageDraw.Draw(img)
    d.rectangle([cx - int(32 * s), cy + int(22 * s), cx + int(32 * s), cy + int(28 * s)], fill=NZ_GOLD, outline=(200, 140, 40))
    # 躯干（圆胖）
    torso = ellipse_mask(S, S, cx, cy + int(4 * s), int(34 * s), int(30 * s))
    img.alpha_composite(paint(torso, NZ_SKIN, NZ_SKIN2, (150, 110, 90), 3))
    belly = ellipse_mask(S, S, cx, cy + int(8 * s), int(20 * s), int(17 * s))
    img.alpha_composite(paint(belly, (255, 235, 215), (252, 215, 190), None, 0))
    # 手臂+红腕绫
    for fx in (-1, 1):
        arm = ellipse_mask(S, S, cx + fx * int(40 * s), cy + int(2 * s), int(9 * s), int(22 * s), rot=fx * 12)
        img.alpha_composite(paint(arm, NZ_SKIN, NZ_SKIN2, (150, 110, 90), 3))
        wb = ellipse_mask(S, S, cx + fx * int(43 * s), cy + int(16 * s), int(8 * s), int(5 * s))
        img.alpha_composite(paint(wb, NZ_RED, NZ_RED2, None, 0))
    if armor:
        # 金甲小背心（lv7）
        vest = poly_mask(S, S, [(cx - int(34 * s), cy - int(22 * s)), (cx + int(34 * s), cy - int(22 * s)),
                                (cx + int(30 * s), cy + int(22 * s)), (cx - int(30 * s), cy + int(22 * s))])
        img.alpha_composite(paint(vest, (255, 224, 130), (255, 175, 55), (200, 140, 40), 3))
        d = ImageDraw.Draw(img)
        d.line([(cx - int(18 * s), cy - int(22 * s)), (cx, cy + int(18 * s))], fill=NZ_GOLD, width=3)
        d.line([(cx + int(18 * s), cy - int(22 * s)), (cx, cy + int(18 * s))], fill=NZ_GOLD, width=3)
        for fx in (-1, 1):
            sp = circle_mask(S, S, cx + fx * int(36 * s), cy - int(20 * s), int(12 * s))
            img.alpha_composite(paint(sp, (255, 224, 130), (255, 175, 55), (200, 140, 40), 2))
            d = ImageDraw.Draw(img)


def render_nezha(lv, out):
    img = Image.new("RGBA", (S, S), (0, 0, 0, 0))
    d = ImageDraw.Draw(img)
    if lv == 1:
        # 风火蛋：红金蛋+车轮纹（深红底）
        img.alpha_composite(radial_glow(S, 256, 250, 185, (200, 70, 60), 105))
        egg = ellipse_mask(S, S, 256, 268, 82, 104)
        img.alpha_composite(paint(egg, (245, 110, 70), (185, 55, 40), (140, 35, 28), 5))
        d = ImageDraw.Draw(img)
        d.ellipse([216, 234, 296, 302], outline=NZ_GOLD, width=6)
        d.ellipse([234, 250, 278, 286], outline=NZ_GOLD, width=3)
        d.line([(216, 268), (296, 268)], fill=NZ_GOLD, width=3)
        d.line([(256, 234), (256, 302)], fill=NZ_GOLD, width=3)
        draw_star(d, 330, 190, 9, "#FFE082")
        draw_star(d, 160, 230, 7, "#FFE082")
        ground_shadow(img, 256, 398, 110, 60)
    elif lv == 2:
        # 神婴：裂蛋+双丸子头探头（橙金底）
        img.alpha_composite(radial_glow(S, 256, 250, 200, (255, 170, 70), 125))
        draw_star(d, 120, 110, 9, "#FFE082", "#C9A227")
        draw_star(d, 400, 140, 7, "#FFE082", "#C9A227")
        egg = ellipse_mask(S, S, 256, 292, 88, 108)
        img.alpha_composite(paint(egg, (245, 110, 70), (185, 55, 40), (140, 35, 28), 5))
        d = ImageDraw.Draw(img)
        d.line([(202, 246), (228, 268), (214, 290), (242, 306)], fill=(140, 35, 28), width=4)
        d.line([(310, 254), (288, 276), (304, 298)], fill=(140, 35, 28), width=4)
        nezha_head(img, 256, 148, 54, ribbons=1)
        ground_shadow(img, 256, 400, 120, 60)
    else:
        scale = {3: 0.66, 4: 0.82, 5: 0.95, 6: 1.10, 7: 1.24, 8: 1.38}[lv]
        cx = 256
        cy = 320 - int(12 * (scale - 0.66) * 8)
        # ---- 场景（底色逐段换色相：青绿→紫→金→火橙→深火红）----
        if lv >= 6:
            scene_flame(img, seed=lv, a=70 if lv == 6 else 95)
        if lv >= 7:
            img.alpha_composite(radial_glow(S, 256, 240, 250, (185, 45, 35), 90))
        elif lv == 5:
            img.alpha_composite(radial_glow(S, 256, 250, 220, (255, 190, 80), 115))
        elif lv == 4:
            img.alpha_composite(radial_glow(S, 256, 250, 220, (150, 110, 235), 115))
        elif lv == 3:
            img.alpha_composite(radial_glow(S, 256, 260, 220, (90, 205, 185), 115))
        if lv >= 8:  # 满火焰：光芒射线
            d = ImageDraw.Draw(img)
            for i in range(16):
                ang = i * math.pi / 8 + 0.1
                d.line([(cx + 130 * math.cos(ang), 250 + 130 * math.sin(ang)),
                        (cx + 245 * math.cos(ang), 250 + 245 * math.sin(ang))], fill=(255, 190, 90, 150), width=5)
            d = ImageDraw.Draw(img)
        # ---- 风火轮（剪影点 3：悬浮脚下）----
        ignited = {3: 0, 4: 0, 5: 2, 6: 2, 7: 2, 8: 2}[lv]
        for fx in (-1, 1):
            wx = cx + fx * int(30 * scale)
            wy = cy + int(104 * scale)
            windfire_wheel(img, wx, wy, int(24 * scale), ignited=ignited, seed=lv * 2 + fx)
        ground_shadow(img, cx, 470, int(120 * scale), 50 if lv >= 6 else 70)
        # ---- 红绫（剪影点 2，lv4+ 大件，体后）----
        if lv >= 4:
            nezha_ribbon(img, cx, cy, scale)
        # ---- 身体+头 ----
        armor = {3: 0, 4: 0, 5: 0, 6: 0, 7: 1, 8: 1}[lv]
        nezha_body(img, cx, cy, scale, armor=armor)
        head_r = int(40 * scale)
        head_cy = cy - int(70 * scale)
        nezha_head(img, cx, head_cy, head_r, ribbons={3: 1, 4: 2, 5: 2, 6: 2, 7: 2, 8: 2}[lv], crown=(lv >= 8))
        d = ImageDraw.Draw(img)
        # ---- 乾坤圈（lv4+；lv8 换三圈轨道）----
        if lv >= 4 and lv < 8:
            qiankun_ring(img, cx + int(64 * scale), cy + int(6 * scale), int(20 * scale), glow=(lv >= 5))
        if lv >= 6:  # 火轮加速环
            for fx in (-1, 1):
                wx = cx + fx * int(30 * scale)
                wy = cy + int(104 * scale)
                d.ellipse([wx - int(34 * scale), wy - int(30 * scale), wx + int(34 * scale), wy + int(30 * scale)],
                          outline=(255, 150, 60, 220), width=5)
        if lv >= 7:  # 三重火环
            for i in range(3):
                rr = int((78 + 18 * i) * scale)
                cc = cy - int(10 * scale)
                for k in range(3):
                    d.arc([cx - rr, cc - rr, cx + rr, cc + rr], start=k * 120 + i * 20, end=k * 120 + 80 + i * 20,
                          fill=(255, 130, 50, 230), width=6)
        if lv >= 8:  # 三乾坤圈轨道
            for ox, oy, rr in ((-int(80 * scale), -int(20 * scale), int(22 * scale)),
                               (int(80 * scale), -int(20 * scale), int(22 * scale)),
                               (0, -int(126 * scale), int(18 * scale))):
                qiankun_ring(img, cx + ox, cy + oy, rr, glow=1)
    img.save(out)
    return out


# ---------------- 光之巨人×5（参数化：hero_body2 + emblem + 专属件） ----------------


def solid_disc(img, cx, cy, r, rgb, a):
    """实色背景圆盘（v1 风格底盘，alpha 均匀，外缘由叠加的 glow 柔化）。"""
    m = circle_mask(S, S, cx, cy, r)
    lay = np.zeros((S, S, 4), np.uint8)
    lay[..., :3] = rgb
    lay[..., 3] = np.where(m, a, 0)
    img.alpha_composite(Image.fromarray(lay, "RGBA"))


def draw_emblem(d, cx, cy, r, kind, col, outline=None):
    """emblem 9 种（胸口核心位/彩蛋位）：star/arrow/bolt/swirl/cloud/ring/square/core/burst。"""
    if kind == "star":
        draw_star(d, cx, cy, r, col, outline)
    elif kind == "arrow":
        d.polygon([(cx, cy - r), (cx + r * 0.8, cy + r * 0.5), (cx + r * 0.3, cy + r * 0.2),
                   (cx + r * 0.3, cy + r), (cx - r * 0.3, cy + r), (cx - r * 0.3, cy + r * 0.2),
                   (cx - r * 0.8, cy + r * 0.5)], fill=col, outline=outline)
    elif kind == "bolt":
        d.polygon([(cx + r * 0.2, cy - r), (cx - r * 0.45, cy + r * 0.15), (cx - r * 0.05, cy + r * 0.15),
                   (cx - r * 0.25, cy + r), (cx + r * 0.45, cy - r * 0.1), (cx + r * 0.05, cy - r * 0.1)],
                  fill=col, outline=outline)
    elif kind == "swirl":
        for rr, a0, a1 in ((r * 0.9, 30, 200), (r * 0.55, 200, 360), (r * 0.25, 360, 500)):
            d.arc([cx - rr, cy - rr, cx + rr, cy + rr], start=a0, end=a1, fill=col, width=max(2, int(r * 0.22)))
    elif kind == "cloud":
        for ox, oy, rr in ((-r * 0.5, r * 0.1, r * 0.55), (0, -r * 0.25, r * 0.7), (r * 0.55, r * 0.15, r * 0.5)):
            d.ellipse([cx + ox - rr, cy + oy - rr, cx + ox + rr, cy + oy + rr], fill=col, outline=outline)
    elif kind == "ring":
        d.ellipse([cx - r, cy - r, cx + r, cy + r], outline=col, width=max(3, int(r * 0.4)))
    elif kind == "square":
        d.polygon([(cx, cy - r), (cx + r, cy), (cx, cy + r), (cx - r, cy)], fill=col, outline=outline)
    elif kind == "core":
        d.ellipse([cx - r, cy - r, cx + r, cy + r], outline=col, width=max(3, int(r * 0.3)))
        d.ellipse([cx - r * 0.4, cy - r * 0.4, cx + r * 0.4, cy + r * 0.4], fill=col, outline=outline)
    elif kind == "burst":
        for i in range(8):
            a = i * math.pi / 4
            d.line([(cx + r * 0.35 * math.cos(a), cy + r * 0.35 * math.sin(a)),
                    (cx + r * math.cos(a), cy + r * math.sin(a))], fill=col, width=max(2, int(r * 0.25)))


def hero_body2(img, cx, cy, s, crest, core_glow, armor, reds, wings, halo, pal):
    """hero_body 参数化配色版（几何与 guang-chaohao 完全一致，双门禁已验证）。
    pal 键: body/body2/line/armor1/armor2/armor_line/chest1/chest2/acc1/acc2/acc_line/core_glow。
    胸口核心不画星（由调用方 draw_emblem 画专属 emblem）。"""
    head_r = int(44 * s)
    head_cy = cy - int(96 * s)
    body, body2, line = pal['body'], pal['body2'], pal['line']
    gold, gold2, gold_line = pal['armor1'], pal['armor2'], pal['armor_line']
    acc, acc2, acc_line = pal['acc1'], pal['acc2'], pal['acc_line']
    # 光翼（身后）
    if wings:
        for fx in (-1, 1):
            wing = poly_mask(S, S, [(cx + fx * head_r * 0.6, head_cy + head_r),
                                    (cx + fx * int(150 * s), head_cy - int(60 * s)),
                                    (cx + fx * int(120 * s), head_cy + int(70 * s)),
                                    (cx + fx * head_r * 0.5, head_cy + head_r * 1.5)])
            wlay = paint(wing, (255, 240, 190), (255, 214, 106), (230, 170, 60), 2)
            wlay = wlay.filter(ImageFilter.GaussianBlur(1))
            img.alpha_composite(wlay)
    # 光环（头后）
    if halo:
        d = ImageDraw.Draw(img)
        d.ellipse([cx - int(120 * s), head_cy - head_r - 14, cx + int(120 * s), head_cy - head_r + 10],
                  outline=(255, 200, 90, 240), width=8)
    # 腿+靴
    for fx in (-1, 1):
        leg = ellipse_mask(S, S, cx + fx * int(20 * s), cy + int(52 * s), int(15 * s), int(34 * s))
        img.alpha_composite(paint(leg, body, body2, line, 3))
        boot = ellipse_mask(S, S, cx + fx * int(20 * s), cy + int(86 * s), int(17 * s), int(11 * s))
        if armor:
            img.alpha_composite(paint(boot, gold, gold2, gold_line, 2))
        else:
            img.alpha_composite(paint(boot, body, body2, line, 2))
        if reds:
            rb = ellipse_mask(S, S, cx + fx * int(20 * s), cy + int(78 * s), int(15 * s), int(6 * s))
            img.alpha_composite(paint(rb, acc, acc2, None, 0))
    # 躯干（宽肩收腰）+肩甲
    torso = poly_mask(S, S, [(cx - int(40 * s), head_cy + head_r * 0.5),
                             (cx + int(40 * s), head_cy + head_r * 0.5),
                             (cx + int(34 * s), cy + int(20 * s)),
                             (cx - int(34 * s), cy + int(20 * s))])
    for fx in (-1, 1):
        sh = circle_mask(S, S, cx + fx * int(38 * s), head_cy + int(52 * s), int(16 * s))
        img.alpha_composite(paint(sh, body, body2, line, 3))
        if armor:
            sh_a = circle_mask(S, S, cx + fx * int(38 * s), head_cy + int(52 * s), int(16 * s))
            img.alpha_composite(paint(sh_a, gold, gold2, gold_line, 2))
    img.alpha_composite(paint(torso, body, body2, line, 3))
    d = ImageDraw.Draw(img)
    # 胸甲金纹
    if armor:
        chest = poly_mask(S, S, [(cx - int(32 * s), head_cy + int(48 * s)),
                                 (cx + int(32 * s), head_cy + int(48 * s)),
                                 (cx + int(26 * s), cy + int(16 * s)),
                                 (cx - int(26 * s), cy + int(16 * s))])
        img.alpha_composite(paint(chest, pal['chest1'], pal['chest2'], gold_line, 2))
        if armor > 1:
            for fx in (-1, 1):
                band = ellipse_mask(S, S, cx + fx * int(40 * s), cy - int(20 * s), int(9 * s), int(26 * s), rot=fx * 12)
                img.alpha_composite(paint(band, gold, gold2, gold_line, 2))
    # 点缀纹（acc 色）
    if reds:
        for fx in (-1, 1):
            band = ellipse_mask(S, S, cx + fx * int(42 * s), head_cy + int(56 * s), int(8 * s), int(22 * s), rot=fx * 10)
            img.alpha_composite(paint(band, acc, acc2, acc_line, 2))
        stripe = ellipse_mask(S, S, cx, cy + int(10 * s), int(16 * s), int(6 * s))
        img.alpha_composite(paint(stripe, acc, acc2, None, 0))
    # 手臂
    for fx in (-1, 1):
        arm = ellipse_mask(S, S, cx + fx * int(48 * s), head_cy + int(74 * s), int(11 * s), int(30 * s), rot=fx * 8)
        img.alpha_composite(paint(arm, body, body2, line, 3))
        if armor:
            wf = ellipse_mask(S, S, cx + fx * int(49 * s), head_cy + int(92 * s), int(11 * s), int(7 * s))
            img.alpha_composite(paint(wf, gold, gold2, gold_line, 2))
        if reds:
            hb = ellipse_mask(S, S, cx + fx * int(50 * s), head_cy + int(96 * s), int(10 * s), int(10 * s))
            img.alpha_composite(paint(hb, acc, acc2, None, 0))
    # 头
    head = circle_mask(S, S, cx, head_cy, head_r)
    img.alpha_composite(paint(head, (255, 255, 255), (238, 236, 242), line, 3))
    d = ImageDraw.Draw(img)
    # 头冠（剪影点 1）
    if crest:
        ch = int(30 * crest * s)
        fin = poly_mask(S, S, [(cx - int(14 * s), head_cy - head_r * 0.6),
                               (cx, head_cy - head_r - ch),
                               (cx + int(14 * s), head_cy - head_r * 0.6)])
        img.alpha_composite(paint(fin, gold if crest > 1 else (255, 240, 200), gold2 if crest > 1 else (240, 220, 170),
                                  (210, 150, 50), 2))
        if crest > 1:
            img.alpha_composite(radial_glow(S, cx, head_cy - head_r - ch // 2, ch, (255, 214, 106), 80))
    # 银眼缝（光之巨人特征）
    for fx in (-1, 1):
        ex = cx + fx * head_r * 0.45
        ey = head_cy
        d.ellipse([ex - head_r * 0.22, ey - head_r * 0.1, ex + head_r * 0.22, ey + head_r * 0.14], fill="#FFF9C4")
        d.ellipse([ex - head_r * 0.22, ey - head_r * 0.1, ex + head_r * 0.22, ey + head_r * 0.14], outline=line, width=2)
        d.ellipse([ex + head_r * 0.02, ey - head_r * 0.06, ex + head_r * 0.12, ey + head_r * 0.02], fill=(255, 255, 255))
    d.arc([cx - head_r * 0.16, head_cy + head_r * 0.3, cx + head_r * 0.16, head_cy + head_r * 0.52], start=20, end=160, fill=line, width=3)
    # 胸口核心（剪影点 2）—— 不画星，emblem 由调用方补
    core_r = int(15 * s * (1 + 0.25 * core_glow))
    d.ellipse([cx - core_r, cy - int(34 * s) - core_r, cx + core_r, cy - int(34 * s) + core_r],
              fill=(255, 244, 200) if core_glow else (250, 246, 236), outline=(150, 140, 120), width=3)
    if core_glow:
        img.alpha_composite(radial_glow(S, cx, cy - int(34 * s), core_r * 3, pal['core_glow'], 60 + 40 * core_glow))
        d = ImageDraw.Draw(img)


GUANG_CFG = {
    "guang-huoxing": dict(body=(232, 236, 239), body2=(203, 208, 215), line=(120, 124, 132),
                          core=(255, 82, 82), acc=(255, 82, 82), acc2=(220, 50, 45), acc_line=(190, 40, 35),
                          emblem="star", scene_tint=(150, 70, 80)),
    "guang-suixing": dict(body=(220, 235, 242), body2=(188, 210, 226), line=(110, 128, 142),
                          core=(41, 182, 246), acc=(66, 165, 245), acc2=(40, 120, 200), acc_line=(30, 100, 170),
                          emblem="arrow", scene_tint=(60, 110, 175), trail=True,
                          discs=dict(lv2=dict(r=190, col=(150, 110, 235), a=130),
                                     lv3=dict(r=185, col=(60, 190, 170), a=130),
                                     lv4=dict(r=190, col=(130, 90, 240), a=130),
                                     lv5=dict(r=190, col=(255, 180, 60), a=120))),
    "guang-xingguang": dict(body=(245, 246, 248), body2=(223, 225, 231), line=(130, 132, 140),
                            core=(255, 215, 64), acc=(255, 193, 7), acc2=(255, 160, 20), acc_line=(220, 140, 10),
                            emblem="core", scene_tint=(120, 110, 175), small=0.92,
                            small3=0.88, streak=True,
                            discs=dict(lv2=dict(r=190, col=(150, 110, 235), a=130),
                                       lv3=dict(r=185, col=(60, 190, 170), a=130),
                                       lv4=dict(r=190, col=(130, 90, 240), a=130),
                                       lv5=dict(r=190, col=(255, 180, 60), a=120))),
    "guang-jixie": dict(body=(184, 196, 208), body2=(156, 170, 186), line=(100, 112, 126),
                        core=(255, 109, 0), acc=(255, 109, 0), acc2=(230, 80, 0), acc_line=(200, 70, 0),
                        emblem="square", scene_tint=(90, 110, 140), rivets=True),
    "guang-liangzi": dict(body=(228, 220, 245), body2=(203, 190, 232), line=(120, 108, 150),
                          core=(101, 31, 255), acc=(126, 87, 255), acc2=(90, 40, 220), acc_line=(80, 30, 190),
                          emblem="swirl", scene_tint=(110, 70, 185), ghost=True,
                          small3=0.9, aura=True, orbit=True,
                          discs=dict(lv2=dict(r=190, col=(150, 110, 235), a=130),
                                     lv3=dict(r=185, col=(60, 190, 170), a=130))),
}


def render_guang(pid, lv, out):
    """光之巨人系通用渲染：chaohao 已验证的 8 级几何 + 每只 3 色参 + emblem + 专属件。"""
    cfg = GUANG_CFG[pid]
    pal = dict(body=cfg['body'], body2=cfg['body2'], line=cfg['line'],
               armor1=GOLD, armor2=GOLD2, armor_line=(200, 140, 40),
               chest1=(255, 236, 180), chest2=(255, 200, 110),
               acc1=cfg['acc'], acc2=cfg['acc2'], acc_line=cfg['acc_line'],
               core_glow=cfg['core'])
    img = Image.new("RGBA", (S, S), (0, 0, 0, 0))
    d = ImageDraw.Draw(img)
    if lv == 1:
        # 胶囊（换色+emblem 核心）
        img.alpha_composite(radial_glow(S, 256, 260, 150, cfg['scene_tint'], 50))
        cap = ellipse_mask(S, S, 256, 268, 52, 74)
        img.alpha_composite(paint(cap, (240, 238, 248), (190, 186, 208), (120, 116, 140), 4))
        glass = ellipse_mask(S, S, 256, 250, 40, 30)
        img.alpha_composite(paint(glass, (255, 240, 200), cfg['acc'], (230, 170, 60), 2))
        d = ImageDraw.Draw(img)
        draw_emblem(d, 256, 250, 14, cfg['emblem'], cfg['core'])
        d.ellipse([216, 296, 296, 340], outline=(255, 214, 106, 200), width=4)
        ground_shadow(img, 256, 372, 90, 60)
    elif lv == 2:
        # 光滴（换色+emblem 核心）
        img.alpha_composite(radial_glow(S, 256, 250, 210, (170, 130, 240), 110))
        drop = poly_mask(S, S, [(256, 120), (322, 260), (256, 360), (190, 260)])
        img.alpha_composite(paint(drop, (255, 236, 200), cfg['acc'], cfg['acc_line'], 4))
        d = ImageDraw.Draw(img)
        d.ellipse([236, 240, 276, 280], fill="#FFF9C4", outline=cfg['acc_line'], width=3)
        draw_emblem(d, 256, 260, 10, cfg['emblem'], cfg['core'])
        for ang in (0.6, 2.2, 3.8, 5.4, 1.4, 4.6):
            x, y = 256 + 150 * math.cos(ang), 250 + 130 * math.sin(ang)
            draw_star(d, x, y, 8, "#FFE082")
        ground_shadow(img, 256, 380, 100, 60)
    else:
        base_scale = {3: 0.78, 4: 0.96, 5: 1.12, 6: 1.28, 7: 1.40, 8: 1.52}[lv]
        scale = base_scale * cfg.get('small', 1.0) * (cfg.get('small3', 1.0) if lv == 3 else 1.0)
        crest = {3: 1, 4: 2, 5: 2, 6: 2, 7: 2, 8: 2}[lv]
        core_glow = {3: 0, 4: 1, 5: 1, 6: 1, 7: 2, 8: 2}[lv]
        armor = {3: 0, 4: 1, 5: 2, 6: 2, 7: 2, 8: 2}[lv]
        reds = {3: 0, 4: 0, 5: 0, 6: 1, 7: 2, 8: 2}[lv]
        wings = {3: 0, 4: 0, 5: 0, 6: 0, 7: 1, 8: 1}[lv]
        halo = {3: 0, 4: 0, 5: 0, 6: 0, 7: 1, 8: 1}[lv]
        # 场景底色沿用 chaohao 验证过的（lv3 青绿 / lv4 紫 / lv5 金 / lv6+ 星空换 tint）
        if lv >= 6:
            scene_space(img, seed=lv, burst=lv == 8, tint=cfg['scene_tint'])
        elif lv == 5:
            img.alpha_composite(radial_glow(S, 256, 250, 230, (255, 200, 110), 75))
        elif lv == 4:
            img.alpha_composite(radial_glow(S, 256, 250, 230, (120, 150, 255), 100))
        elif lv == 3:
            img.alpha_composite(radial_glow(S, 256, 260, 210, (150, 225, 205), 75))
        disc = cfg.get('discs', {}).get(f'lv{lv}')  # 浅色角色款：实色底盘拉开相邻底色（bg 预算的主杠杆）
        if disc:
            solid_disc(img, 256, 250, disc['r'], disc['col'], disc['a'])
        if cfg.get('trail') and lv >= 4:  # suixing：斜向尾迹光带（每级位移 18px，避免抵消相邻底色差）
            y0 = 330 - (lv - 4) * 18
            band = poly_mask(S, S, [(0, y0), (512, y0 - 240), (512, y0 - 176), (0, y0 + 64)])
            blay = paint(band, (130, 205, 255), (80, 150, 240), None, 0)
            ba = np.array(blay)  # copy：asarray 对 PIL 返回只读视图
            ba[..., 3] = (ba[..., 3].astype(np.float32) * 0.3).astype(np.uint8)
            img.alpha_composite(Image.fromarray(ba, "RGBA"))
        ground_shadow(img, 256, 452, int(140 * scale), 50 if lv >= 6 else 75)
        hcy = 330 - int(16 * (scale - 0.62) * 8)
        if cfg.get('aura') and lv >= 4:  # liangzi：量子场晕（身份件，lv4+）
            img.alpha_composite(radial_glow(S, 256, hcy - int(20 * scale), int(150 * scale), (101, 31, 255), 45))
        # 角色在临时层构建（liangzi 需要半透明+重影）
        char = Image.new("RGBA", (S, S), (0, 0, 0, 0))
        if lv >= 5:  # 金披风（身后大件）
            cape = poly_mask(S, S, [(256 - int(46 * scale), hcy - int(96 * scale) + int(44 * scale)),
                                    (256 + int(46 * scale), hcy - int(96 * scale) + int(44 * scale)),
                                    (256 + int(88 * scale), hcy + int(70 * scale)),
                                    (256, hcy + int(40 * scale)),
                                    (256 - int(88 * scale), hcy + int(70 * scale))])
            char.alpha_composite(paint(cape, (255, 220, 120), (255, 170, 50), (215, 145, 40), 3))
        hero_body2(char, 256, hcy, scale, crest, core_glow, armor, reds, wings, halo, pal)
        # 胸口 emblem（身份标志）
        dch = ImageDraw.Draw(char)
        core_r = int(15 * scale * (1 + 0.25 * core_glow))
        draw_emblem(dch, 256, hcy - int(34 * scale), int(core_r * 0.85), cfg['emblem'], cfg['core'])
        if cfg.get('streak') and lv == 3:  # xingguang：lv3 专属速度线（身份件）
            ss = ImageDraw.Draw(img)
            for i, (yy, ln) in enumerate(((hcy - int(30 * scale), 70), (hcy - int(10 * scale), 96), (hcy + int(12 * scale), 64))):
                ss.line([(256 - int(90 * scale) - ln, yy), (256 - int(90 * scale), yy)],
                        fill=(255, 240, 160, 235), width=7 - i)
            ss = ImageDraw.Draw(img)
        if cfg.get('rivets') and armor:  # jixie：机甲铆钉点阵 2×3
            for row in range(3):
                for col in range(2):
                    xx = 256 - int(8 * scale) + col * int(16 * scale)
                    yy = hcy - int(24 * scale) + row * int(13 * scale)
                    dch.ellipse([xx - 3, yy - 3, xx + 3, yy + 3], fill=(255, 170, 60), outline=(180, 100, 20))
        if cfg.get('ghost') and lv >= 8:  # liangzi：量子重影（终形显现，保 d8 细节）
            ca = np.asarray(char).copy()
            ghost_arr = ca.copy()
            ghost_arr[..., 3] = (ca[..., 3].astype(np.float32) * 0.25).astype(np.uint8)
            img.alpha_composite(Image.fromarray(ghost_arr, "RGBA"), (7, 5))
            main_arr = ca.copy()
            main_arr[..., 3] = (main_arr[..., 3].astype(np.float32) * 0.95).astype(np.uint8)
            img.alpha_composite(Image.fromarray(main_arr, "RGBA"))
        else:
            img.alpha_composite(char)
        d = ImageDraw.Draw(img)
        if cfg.get('orbit') and lv == 8:  # liangzi：量子轨道环
            ccy = hcy - int(20 * scale)
            for rr, wdt in ((int(150 * scale), 6), (int(188 * scale), 4)):
                d.ellipse([256 - rr, ccy - rr, 256 + rr, ccy + rr], outline=(140, 90, 255, 235), width=wdt)
            d = ImageDraw.Draw(img)
        if lv == 8:  # 头顶双星
            draw_star(d, 130, 110, 15, "#FFE082", "#C9A227")
            draw_star(d, 400, 150, 13, "#FFE082", "#C9A227")
    img.save(out)
    return out


# ---------------- 蛋仔星球×4（圆滚滚蛋形角色，v1 模板脸打回后重做） ----------------


def scene_rainbow(img, seed=5):
    """彩虹场景：多道弧光+糖果光粒。"""
    import random
    rnd = random.Random(seed)
    img.alpha_composite(radial_glow(S, 256, 250, 250, (200, 160, 240), 50))
    d = ImageDraw.Draw(img)
    cols = [(255, 120, 100), (255, 190, 80), (120, 220, 120), (110, 170, 255), (190, 130, 255)]
    for i, col in enumerate(cols):
        r = 215 - i * 9
        d.arc([256 - r, 430 - r, 256 + r, 430 + r], start=180, end=360, fill=col + (170,), width=8)
    for _ in range(16):
        x, y = rnd.randint(30, 482), rnd.randint(40, 300)
        d.ellipse([x - 3, y - 3, x + 3, y + 3], fill=(255, 230, 150, 200))


def scene_candy(img, seed=11):
    """糖果场景：粉紫柔光+糖粒+糖雾。"""
    import random
    rnd = random.Random(seed)
    img.alpha_composite(radial_glow(S, 256, 260, 250, (235, 150, 200), 60))
    d = ImageDraw.Draw(img)
    cols = [(255, 130, 170), (240, 200, 120), (180, 140, 240), (140, 210, 240)]
    for _ in range(18):
        x, y = rnd.randint(24, 488), rnd.randint(30, 470)
        c = cols[rnd.randint(0, 3)]
        d.ellipse([x - 4, y - 4, x + 4, y + 4], fill=c + (200,))
    for _ in range(4):
        img.alpha_composite(radial_glow(S, rnd.randint(80, 432), rnd.randint(360, 460), 90, (255, 220, 240), 45))


DAZI_CFG = {
    "dazi-huoshan": dict(body=(255, 176, 128), body2=(236, 128, 88), belly=(255, 224, 190),
                         line=(170, 84, 52), deco="flame", pattern="flame", expr="fierce",
                         scene="flame", deep=(190, 50, 35),
                         # 返工(lead 12-04)：4 底盘改冷烟蓝，与 lv3 暖橙拉满色相对比（修 3→4=9.2）
                         disc={1: (220, 80, 60), 2: (255, 150, 90), 3: (255, 190, 110),
                                4: (110, 150, 220), 5: (240, 90, 50)}),
    "dazi-cainbow": dict(body=(250, 246, 238), body2=(236, 228, 216), belly=(255, 255, 250),
                         line=(150, 140, 130), deco="rainbow", pattern="stripe", expr="stareyes",
                         scene="rainbow", deep=(200, 140, 230),
                         # 返工(lead 12-04)：1 改天蓝 2 改暖黄（原两张淡紫几乎同色，1→2=5.3）
                         disc={1: (120, 200, 230), 2: (250, 205, 130), 3: (190, 225, 190),
                                4: (255, 160, 170), 5: (170, 140, 240)}),
    "dazi-xingxing": dict(body=(176, 196, 240), body2=(140, 165, 220), belly=(220, 228, 250),
                          line=(90, 100, 150), deco="antenna", pattern="stars", expr="sleepy",
                          scene="night", deep=(70, 60, 160),
                          # 返工(lead 12-04)：1 近黑深空 2 午夜青（原两张深紫，1→2=5.7/2→3=6.5）
                          disc={1: (40, 45, 110), 2: (40, 120, 150), 3: (100, 130, 200),
                                 4: (130, 100, 190), 5: (200, 170, 90)}),
    "dazi-yaotang": dict(body=(248, 190, 210), body2=(235, 150, 185), belly=(255, 225, 238),
                         line=(170, 90, 130), deco="berry", pattern="berry", expr="puff",
                         scene="candy", deep=(225, 90, 150),
                         # 返工(lead 12-04)：1 薄荷 2 柠檬（原两张粉几乎同色，1→2=5.3/2→3=8.2）
                         disc={1: (150, 230, 200), 2: (250, 230, 140), 3: (225, 150, 200),
                                4: (240, 130, 180), 5: (225, 100, 150)}),
}


def dazi_deco(img, cx, top_y, s, kind, n, seed=1):
    """头顶剪影（成长链）：flame=火苗 1→3 / rainbow=彩虹莫西干弧 1→3 / antenna=星天线 1→3 / berry=莓果发夹 1→3。"""
    d = ImageDraw.Draw(img)
    if kind == "flame":
        offs = [0] if n == 1 else ([-1, 1] if n == 2 else [-1.3, 0, 1.3])
        for k, off in enumerate(offs):
            x = cx + off * 26 * s
            h = int((38 if off == 0 else 28) * s * (1.2 if n == 1 else 1.0))
            flame = poly_mask(S, S, [(x - 11 * s, top_y + 6 * s), (x + 3, top_y - h), (x + 11 * s, top_y + 6 * s)])
            img.alpha_composite(paint(flame, (255, 190, 80), (255, 110, 40), (220, 90, 30), 2))
    elif kind == "rainbow":
        cols = [(255, 110, 90), (255, 190, 70), (120, 200, 255)]
        for i in range(min(n, 3)):
            r = int((30 - 9 * i) * s)
            d.arc([cx - r, top_y - r + 6 * s, cx + r, top_y + 6 * s], start=180, end=360,
                  fill=cols[i], width=max(4, int(7 * s)))
    elif kind == "antenna":
        offs = [0] if n == 1 else ([-1, 1] if n == 2 else [-1.4, 0, 1.4])
        for off in offs:
            x0 = cx + off * 24 * s
            x1 = cx + off * 32 * s
            d.line([(x0, top_y + 6 * s), (x1, top_y - 24 * s)], fill=(90, 100, 150), width=max(2, int(3 * s)))
            draw_star(d, int(x1), int(top_y - 30 * s), int(8 * s), "#FFE082", "#C9A227")
    elif kind == "berry":
        offs = [0] if n == 1 else ([-1, 1] if n == 2 else [-1.3, 0, 1.3])
        for off in offs:
            x = cx + off * 26 * s
            y = top_y - 6 * s
            br = int(11 * s)
            d.ellipse([x - br, y - br, x + br, y + br], fill=(200, 60, 110), outline=(140, 40, 80))
            d.ellipse([x - br // 3, y - br // 2, x + br // 4, y - br // 4], fill=(255, 180, 210))
            d.polygon([(x, y - br), (x + 8 * s, y - br - 9 * s), (x + 3 * s, y - br + 2)], fill=(120, 190, 100))


def dazi_pattern(img, cx, cy, s, kind, n):
    """肚皮纹样成长：flame=火焰纹 1→5 / stripe=彩虹条 1→6 / stars=星斑 1→8 / berry=籽点+果酱 1→5。"""
    d = ImageDraw.Draw(img)
    if kind == "flame":
        pos = [(-16, 4), (10, 8), (0, 18), (-8, 28), (14, 22)]
        for i in range(min(n, 5)):
            x, y = cx + pos[i][0] * s, cy + pos[i][1] * s
            d.arc([x - 6 * s, y, x + 6 * s, y + 12 * s], start=0, end=180, fill=(255, 120, 50), width=max(2, int(3 * s)))
    elif kind == "stripe":
        cols = [(255, 110, 90), (255, 190, 70), (120, 200, 255), (120, 220, 140), (190, 130, 255), (255, 150, 200)]
        pos = [(-14, 6), (12, 10), (-6, 20), (16, 26), (-18, 30), (2, 36)]
        for i in range(min(n, 6)):
            x, y = cx + pos[i][0] * s, cy + pos[i][1] * s
            d.rounded_rectangle([x - 7 * s, y - 3 * s, x + 7 * s, y + 3 * s], radius=3, fill=cols[i])
    elif kind == "stars":
        pos = [(0, 8), (-16, 16), (14, 20), (-8, 28), (18, 34), (-20, 40), (4, 44), (10, 4)]
        for i in range(min(n, 8)):
            x, y = cx + pos[i][0] * s, cy + pos[i][1] * s
            draw_star(d, int(x), int(y), max(3, int(4 * s)), "#FFE082")
    elif kind == "berry":
        pos = [(-12, 8), (10, 14), (-4, 24), (16, 30), (-16, 36)]
        for i in range(min(n, 5)):
            x, y = cx + pos[i][0] * s, cy + pos[i][1] * s
            d.ellipse([x - 3, y - 3, x + 3, y + 3], fill=(120, 50, 90))
            d.ellipse([x - 1, y - 2, x + 1, y], fill=(255, 220, 235))


def dazi_face(img, cx, cy, s, expr, line):
    """蛋仔脸（表情四款不同，破模板脸）：fierce=坚定眉+咧嘴 / stareyes=星星眼 / sleepy=困困眼 / puff=鼓腮。"""
    d = ImageDraw.Draw(img)
    fx_l, fx_r = cx - int(16 * s), cx + int(16 * s)
    ey = cy - int(16 * s)
    er = int(7 * s)
    if expr == "sleepy":
        for x in (fx_l, fx_r):
            d.chord([x - er, ey - er, x + er, ey + er], start=180, end=360, fill=(70, 55, 70))
            d.line([(x - er - 2, ey + 2), (x + er + 2, ey + 2)], fill=line, width=2)
    else:
        for x in (fx_l, fx_r):
            d.ellipse([x - er, ey - er, x + er, ey + er], fill=(70, 55, 70))
            d.ellipse([x + int(2 * s), ey - int(4 * s), x + int(6 * s), ey], fill="#FFFFFF")
    if expr == "fierce":
        d.line([(fx_l - int(8 * s), ey - int(15 * s)), (fx_l + int(8 * s), ey - int(10 * s))], fill=line, width=max(2, int(3 * s)))
        d.line([(fx_r + int(8 * s), ey - int(15 * s)), (fx_r - int(8 * s), ey - int(10 * s))], fill=line, width=max(2, int(3 * s)))
    elif expr == "stareyes":
        draw_star(d, fx_l, ey, int(4 * s), "#FFE082")
        draw_star(d, fx_r, ey, int(4 * s), "#FFE082")
    my = cy + int(4 * s)
    if expr == "fierce":
        d.chord([cx - int(10 * s), my - int(2 * s), cx + int(10 * s), my + int(12 * s)], start=0, end=180, fill=(160, 50, 40))
        d.line([(cx - int(7 * s), my + int(3 * s)), (cx + int(7 * s), my + int(3 * s))], fill="#FFFFFF", width=2)
    elif expr == "puff":
        d.ellipse([cx - int(4 * s), my, cx + int(4 * s), my + int(9 * s)], fill=(160, 50, 40))
    else:
        d.arc([cx - int(8 * s), my - int(6 * s), cx + int(8 * s), my + int(6 * s)], start=20, end=160,
              fill=(140, 60, 60), width=max(2, int(3 * s)))
    blush_r = int((12 if expr == "puff" else 8) * s)
    for x in (cx - int(30 * s), cx + int(30 * s)):
        d.ellipse([x - blush_r, ey + int(8 * s), x + blush_r, ey + int(8 * s) + int(blush_r * 1.2)],
                  fill=(255, 150, 160, 130))
    if expr == "puff":  # 腮边果酱滴
        for sg in (-1, 1):
            x = cx + sg * int(9 * s)
            d.ellipse([x - 3, my + 2, x + 3, my + 11], fill=(140, 60, 120))


def dazi_body(img, cx, cy, s, cfg, deco_lv, pattern_lv):
    """圆滚滚蛋仔：蛋体+脚丫+肚皮纹+脸+头顶剪影。"""
    body = ellipse_mask(S, S, cx, cy, int(55 * s), int(65 * s))
    img.alpha_composite(paint(body, cfg['body'], cfg['body2'], cfg['line'], 4))
    belly = ellipse_mask(S, S, cx, cy + int(18 * s), int(36 * s), int(38 * s))
    img.alpha_composite(paint(belly, cfg['belly'], cfg['belly'], None, 0))
    for fx in (-1, 1):
        foot = ellipse_mask(S, S, cx + fx * int(22 * s), cy + int(62 * s), int(13 * s), int(9 * s))
        img.alpha_composite(paint(foot, cfg['body2'], cfg['body2'], cfg['line'], 2))
    dazi_pattern(img, cx, cy, s, cfg['pattern'], pattern_lv)
    dazi_face(img, cx, cy, s, cfg['expr'], cfg['line'])
    dazi_deco(img, cx, cy - int(63 * s), s, cfg['deco'], deco_lv)


def render_dazi(pid, lv, out):
    cfg = DAZI_CFG[pid]
    img = Image.new("RGBA", (S, S), (0, 0, 0, 0))
    d = ImageDraw.Draw(img)
    if lv == 1:
        # 蛋（专属纹预览）
        col = cfg['disc'][1]
        img.alpha_composite(radial_glow(S, 256, 250, 210, col, 60))
        solid_disc(img, 256, 260, 175, col, 120)
        egg = ellipse_mask(S, S, 256, 268, 80, 100)
        img.alpha_composite(paint(egg, cfg['body'], cfg['body2'], cfg['line'], 4))
        dazi_pattern(img, 256, 246, 0.9, cfg['pattern'], 2)
        dazi_deco(img, 256, 178, 0.5, cfg['deco'], 1)
        ground_shadow(img, 256, 396, 110, 60)
    elif lv == 2:
        # 裂蛋+探头（头顶造型 1/3 规模）
        col = cfg['disc'][2]
        img.alpha_composite(radial_glow(S, 256, 250, 220, col, 60))
        solid_disc(img, 256, 255, 185, col, 125)
        egg = ellipse_mask(S, S, 256, 292, 88, 108)
        img.alpha_composite(paint(egg, cfg['body'], cfg['body2'], cfg['line'], 4))
        d = ImageDraw.Draw(img)
        d.line([(202, 246), (228, 268), (214, 290)], fill=cfg['line'], width=4)
        d.line([(310, 254), (288, 276), (304, 298)], fill=cfg['line'], width=4)
        dazi_face(img, 256, 208, 0.8, cfg['expr'], cfg['line'])
        dazi_deco(img, 256, 162, 0.5, cfg['deco'], 1)
        ground_shadow(img, 256, 400, 120, 60)
    else:
        scale = {3: 0.70, 4: 0.84, 5: 0.96, 6: 1.10, 7: 1.22, 8: 1.36}[lv]
        cx = 256
        cy = 330 - int(10 * (scale - 0.66) * 8)
        # ---- 场景：lv3-5 实色底盘逐段换色相 / lv6+ 专属场景 ----
        if lv >= 6:
            if cfg['scene'] == "flame":
                scene_flame(img, seed=lv, a=60 if lv == 6 else 85)
            elif cfg['scene'] == "night":
                scene_night(img, seed=lv, tint=(90, 80, 190), tint_a=55)
            elif cfg['scene'] == "rainbow":
                scene_rainbow(img, seed=lv)
            elif cfg['scene'] == "candy":
                scene_candy(img, seed=lv)
            if lv >= 7:
                img.alpha_composite(radial_glow(S, 256, 250, 250, cfg['deep'], 80))
        else:
            col = cfg['disc'][lv]
            img.alpha_composite(radial_glow(S, 256, 250, 220, col, 60))
            solid_disc(img, 256, 250, 190, col, 120)
        ground_shadow(img, cx, 470, int(120 * scale), 50 if lv >= 6 else 70)
        deco_lv = {3: 1, 4: 2, 5: 3, 6: 3, 7: 3, 8: 3}[lv]
        pattern_lv = {3: 1, 4: 2, 5: 3, 6: 4, 7: 5, 8: 6}[lv]
        dazi_body(img, cx, cy, scale, cfg, deco_lv, pattern_lv)
        d = ImageDraw.Draw(img)
        # ---- 返工(lead 12-04)：弱台阶大件补强 ----
        if lv == 4 and cfg['deco'] == "flame":
            # huoshan：胸口火珠项圈（修 3→4=9.2 大件增量）
            for fx in range(-2, 3):
                bx = cx + fx * int(26 * scale)
                by = cy + int(58 * scale) - (10 if fx % 2 == 0 else 0)
                br = int(8 * scale)
                d.ellipse([bx - br, by - br, bx + br, by + br], fill=(255, 150, 60, 235), outline=(210, 80, 25))
        if lv == 5 and cfg['deco'] == "berry":
            # yaotang：双棒棒糖（修 4→5 大件增量，第二轮加大）
            for side in (-1, 1):
                lx = cx + side * int(150 * scale)
                ly = cy - int(10 * scale)
                lr = int((52 if side < 0 else 34) * scale)
                d.line([(lx, ly), (lx, cy + int(120 * scale))], fill=(255, 255, 255, 230), width=int(7 * scale))
                for k in range(3):
                    d.ellipse([lx - lr + k * 8, ly - lr + k * 8, lx + lr - k * 8, ly + lr - k * 8], outline=[(255, 120, 160), (255, 200, 120), (150, 220, 180)][k] + (235,), width=int(7 * scale))
        if lv == 7 and cfg['deco'] == "berry":
            # yaotang：樱桃头饰+大莓果项链+双糖果柱（修 6→7，第三轮）
            for side in (-1, 1):
                px_ = cx + side * int(180 * scale)
                d.line([(px_, cy - int(120 * scale)), (px_, cy + int(130 * scale))], fill=(255, 255, 255, 235), width=int(18 * scale))
                for seg in range(7):
                    y0 = cy - int(120 * scale) + seg * int(36 * scale)
                    d.arc([px_ - int(16 * scale), y0, px_ + int(16 * scale), y0 + int(28 * scale)], start=0, end=180, fill=(240, 70, 110, 240), width=int(9 * scale))
            top_y = cy - int(63 * scale)
            d.line([(cx - 8, top_y - 2), (cx + 20, top_y - 36)], fill=(120, 90, 60, 230), width=5)
            for chx, chy, br in [(cx - 14, top_y + 4, 18), (cx + 30, top_y - 32, 15)]:
                d.ellipse([chx - br, chy - br, chx + br, chy + br], fill=(215, 40, 80, 240), outline=(140, 30, 60))
                d.ellipse([chx - br // 3, chy - br // 2, chx, chy - br // 4], fill=(255, 170, 200))
            d.line([(cx - 6, top_y - 4), (cx + 14, top_y - 30)], fill=(120, 90, 60, 230), width=4)
            for chx, chy, br in [(cx - 12, top_y + 2, 13), (cx + 22, top_y - 26, 11)]:
                d.ellipse([chx - br, chy - br, chx + br, chy + br], fill=(215, 40, 80, 240), outline=(140, 30, 60))
                d.ellipse([chx - br // 3, chy - br // 2, chx, chy - br // 4], fill=(255, 170, 200))
            for fx in range(-3, 4):
                bx = cx + fx * int(24 * scale)
                by = cy + int(58 * scale) - (9 if fx % 2 == 0 else 0)
                br = int(10 * scale)
                d.ellipse([bx - br, by - br, bx + br, by + br], fill=(200, 60, 110), outline=(140, 40, 80))
        # ---- lv7 中件 / lv8 终极大件（按头顶剪影分支）----
        if lv >= 7:
            if cfg['deco'] == "flame":  # 火翼
                for fx in (-1, 1):
                    wing = poly_mask(S, S, [(cx + fx * int(40 * scale), cy - int(20 * scale)),
                                            (cx + fx * int(120 * scale), cy - int(60 * scale)),
                                            (cx + fx * int(100 * scale), cy + int(20 * scale)),
                                            (cx + fx * int(38 * scale), cy + int(24 * scale))])
                    img.alpha_composite(paint(wing, (255, 170, 70), (255, 90, 30), (210, 80, 25), 2))
                d = ImageDraw.Draw(img)
            elif cfg['deco'] == "rainbow":  # 棱镜光环（局部弧）
                for i, col2 in enumerate([(255, 110, 90), (255, 190, 70), (120, 200, 255)]):
                    rr = int((110 + 12 * i) * scale)
                    d.arc([cx - rr, cy - rr, cx + rr, cy + rr], start=300, end=120, fill=col2 + (200,), width=6)
            elif cfg['deco'] == "antenna":  # 星座弧（返工：+大弯月，修 6→7）
                img.alpha_composite(radial_glow(S, 256, cy - int(90 * scale), int(150 * scale), (255, 224, 130), 45))
                # 大弯月（左上，硬边大件）
                mx_, my_, mr_ = int(120 * scale), int(120 * scale), int(52 * scale)
                d.ellipse([mx_ - mr_, my_ - mr_, mx_ + mr_, my_ + mr_], fill=(255, 240, 180, 235))
                d.ellipse([mx_ - mr_ + int(24 * scale), my_ - mr_ - int(10 * scale), mx_ + mr_ + int(24 * scale), my_ + mr_ - int(10 * scale)], fill=(30, 34, 80, 255))
                rr = int(150 * scale)
                d.ellipse([cx - rr, cy - rr, cx + rr, cy - rr + int(60 * scale)], outline=(255, 214, 100, 220), width=5)
                pts = [(cx - 140 * scale, cy - 80 * scale), (cx - 90 * scale, cy - 130 * scale),
                       (cx, cy - 150 * scale), (cx + 90 * scale, cy - 130 * scale), (cx + 140 * scale, cy - 80 * scale)]
                for i in range(len(pts) - 1):
                    d.line([pts[i], pts[i + 1]], fill=(255, 224, 130, 220), width=3)
                for (x, y) in pts:
                    draw_star(d, int(x), int(y), int(10 * scale), "#FFE082")
            elif cfg['deco'] == "berry":  # 糖雾
                img.alpha_composite(radial_glow(S, 256, cy + 60, 200, (255, 210, 235), 70))
                d = ImageDraw.Draw(img)
        if lv >= 8:
            if cfg['deco'] == "flame":  # 烈焰环
                rr = int(150 * scale)
                d.ellipse([cx - rr, cy - rr, cx + rr, cy + rr], outline=(255, 170, 60, 235), width=9)
            elif cfg['deco'] == "rainbow":  # 全彩虹光环+棱镜
                for i, col2 in enumerate([(255, 110, 90), (255, 190, 70), (120, 200, 255), (120, 220, 140)]):
                    rr = int((140 + 10 * i) * scale)
                    d.ellipse([cx - rr, cy - rr, cx + rr, cy + rr], outline=col2 + (210,), width=5)
                d.polygon([(140, 150), (205, 150), (172, 96)], fill=(230, 230, 255, 210), outline=(180, 180, 230))
                for i in range(3):
                    d.line([(205, 150 - i * 12), (250, 150 - i * 12)], fill=(255, 220, 130, 200), width=4)
            elif cfg['deco'] == "antenna":  # 星座冠（返工：+双星环+流星，修 7→8）
                img.alpha_composite(radial_glow(S, 256, cy - int(80 * scale), int(200 * scale), (255, 224, 130), 45))
                # 流星三道（右上，硬边斜线+星头）
                for k, (ox, oy) in enumerate([(300, 90), (340, 140), (270, 170)]):
                    sx = int((ox - 60) * scale + cx - 256)
                    sy = int(oy * scale)
                    d.line([(sx, sy), (sx + int(90 * scale), sy - int(50 * scale))], fill=(255, 240, 180, 230), width=4)
                    draw_star(d, sx, sy, int(9 * scale), "#FFF3C4")
                for rw, wd, al in [(165, 6, 235), (135, 4, 210)]:
                    rr = int(rw * scale)
                    d.ellipse([cx - rr, cy - rr, cx + rr, cy + rr], outline=(255, 214, 100, al), width=wd)
                import math as _math
                for k in range(8):
                    ang = _math.pi / 8 + k * _math.pi / 4
                    sx = int(cx + int(165 * scale) * _math.cos(ang))
                    sy = int(cy + int(165 * scale) * _math.sin(ang))
                    draw_star(d, sx, sy, int(8 * scale), "#FFE082", "#C9A227")
                top_y = cy - int(63 * scale)
                cpts = [(cx - 60 * scale, top_y - 10), (cx - 30 * scale, top_y - 42), (cx, top_y - 58),
                        (cx + 30 * scale, top_y - 42), (cx + 60 * scale, top_y - 10)]
                for i in range(len(cpts) - 1):
                    d.line([cpts[i], cpts[i + 1]], fill=(255, 224, 130, 235), width=4)
                for (x, y) in cpts:
                    draw_star(d, int(x), int(y), int(9 * scale), "#FFE082", "#C9A227")
                for i in range(len(cpts) - 1):
                    mx = (cpts[i][0] + cpts[i + 1][0]) // 2
                    my = (cpts[i][1] + cpts[i + 1][1]) // 2
                    draw_star(d, int(mx), int(my), int(6 * scale), "#FFF3C4")
            elif cfg['deco'] == "berry":  # 莓果皇冠（返工：+双糖环+撒糖粒，修 7→8）
                img.alpha_composite(radial_glow(S, 256, cy, int(200 * scale), (255, 210, 235), 50))
                import random as _rnd
                _r2 = _rnd.Random(42)
                for rw, wd, col in [(160, 10, (250, 170, 210, 240)), (125, 6, (255, 210, 130, 225))]:
                    rr = int(rw * scale)
                    d.ellipse([cx - rr, cy - rr + int(40 * scale), cx + rr, cy + rr + int(40 * scale)], outline=col, width=wd)
                for _k in range(14):
                    ang = _r2.random() * 6.283
                    rr = int(160 * scale)
                    sx = int(cx + rr * _r2.random() - rr / 2)
                    sy = int(cy + int(160 * scale) * _r2.random() - int(120 * scale))
                    br = int(4 * scale)
                    d.ellipse([sx - br, sy - br, sx + br, sy + br], fill=[(255, 120, 160), (140, 220, 180), (255, 210, 120)][_k % 3] + (230,))
                top_y = cy - int(63 * scale)
                d.line([(cx - 52 * scale, top_y - 2), (cx + 52 * scale, top_y - 2)], fill=(255, 200, 80), width=5)
                for off in (-2, -1, 0, 1, 2):
                    x = cx + off * 24 * scale
                    y = top_y - 16 * scale - (10 if off == 0 else 0) * scale
                    br = int(9 * scale)
                    d.ellipse([x - br, y - br, x + br, y + br], fill=(200, 60, 110), outline=(140, 40, 80))
                    d.ellipse([x - br // 3, y - br // 2, x + br // 4, y - br // 4], fill=(255, 180, 210))
    img.save(out)
    return out




# =============================================================================
# 恐龙战队 / 仙子魔法 补量渲染器（2026-12-04 lead）
# 设计纪律（吸取 dazi 返工教训）：
#   · 每级一张"独立底色圆盘"，相邻级色相必须明显跳变——这是 step_min 的主要来源；
#   · 大件一律硬边（多边形/粗描边/星形），不用叠加 soft glow（会压低 detail 指标）；
#   · 每级只加 1~2 个醒目大件，保证"一眼看出长大了"。
# =============================================================================
DINO_CFG = {
    "long-sanjiao": dict(body=(120, 176, 128), body2=(86, 140, 98), belly=(214, 236, 198),
                         line=(52, 92, 62), accent=(255, 178, 74), horn=(248, 240, 214),
                         scene="jungle", emoji="tri",
                         disc={1: (150, 210, 170), 2: (250, 190, 140), 3: (140, 180, 240),
                               4: (245, 150, 175), 5: (255, 214, 120), 6: (120, 200, 200),
                               7: (250, 170, 120), 8: (255, 232, 150)}),
    "long-yanchi": dict(body=(126, 150, 210), body2=(92, 112, 176), belly=(214, 224, 248),
                        line=(56, 70, 120), accent=(255, 214, 96), horn=(240, 244, 255),
                        scene="sky", emoji="wing",
                        disc={1: (196, 210, 250), 2: (255, 196, 150), 3: (170, 230, 200),
                              4: (240, 160, 190), 5: (255, 226, 140), 6: (150, 190, 240),
                              7: (218, 172, 250), 8: (255, 240, 172)}),
}

def dino_body(img, cx, cy, s, pal, spikes=0, plates=0, horns=0, wings=0, club=0, seed=3):
    """侧面四足小恐龙：身体+肚皮+头+眼+四腿+尾巴（+背刺/甲板/角/翼/尾锤）"""
    d = ImageDraw.Draw(img)
    # 尾巴（先画，压在身体后面）
    tail = tapered_tail(S, S, cx - int(78 * s), cy + int(6 * s), 196, int(120 * s), int(30 * s), curve=0.35)
    img.alpha_composite(paint(tail, pal['body'], pal['body2'], pal['line'], 4))
    if club:
        d = ImageDraw.Draw(img)
        tx = cx - int(168 * s); ty = cy + int(48 * s); tr = int(26 * s)
        d.ellipse([tx - tr, ty - tr, tx + tr, ty + tr], fill=pal['accent'], outline=pal['line'], width=4)
        for k in range(4):
            ang = -40 + k * 30
            draw_star(d, int(tx + tr * 0.9 * math.cos(math.radians(ang))), int(ty + tr * 0.9 * math.sin(math.radians(ang))), int(7 * s), pal['horn'], pal['line'])
    # 四腿
    for lx, ly in [(-46, 56), (-16, 62), (18, 62), (46, 54)]:
        leg = ellipse_mask(S, S, cx + int(lx * s), cy + int(ly * s), int(15 * s), int(24 * s))
        img.alpha_composite(paint(leg, pal['body'], pal['body2'], pal['line'], 4))
    # 躯干
    body = ellipse_mask(S, S, cx, cy, int(88 * s), int(64 * s))
    img.alpha_composite(paint(body, pal['body'], pal['body2'], pal['line'], 5))
    belly = ellipse_mask(S, S, cx + int(6 * s), cy + int(20 * s), int(56 * s), int(34 * s))
    img.alpha_composite(paint(belly, pal['belly'], pal['belly'], pal['line'], 2))
    # 背刺
    d = ImageDraw.Draw(img)
    for k in range(spikes):
        sx = cx - int(50 * s) + k * int(38 * s)
        sy = cy - int(54 * s)
        h = int((22 + k * 3) * s)
        d.polygon([(sx - int(15 * s), sy + int(10 * s)), (sx - int(6 * s), sy - int(h * 0.72)),
                   (sx, sy - h), (sx + int(6 * s), sy - int(h * 0.72)), (sx + int(15 * s), sy + int(10 * s))],
                  fill=pal['accent'], outline=pal['line'], width=max(2, int(3 * s)))
    # 甲板
    if plates:
        d = ImageDraw.Draw(img)
        for k in range(plates):
            px = cx - int(58 * s) + k * int(30 * s)
            py = cy - int(30 * s)
            d.polygon([(px - int(20 * s), py + int(16 * s)), (px - int(10 * s), py - int(12 * s)),
                       (px + int(10 * s), py - int(12 * s)), (px + int(20 * s), py + int(16 * s))],
                      fill=pal['accent'], outline=pal['line'])
    # 头（大一号、更圆，向 chibi 看齐）
    hx, hy = cx + int(76 * s), cy - int(44 * s)
    neck = ellipse_mask(S, S, cx + int(56 * s), cy - int(22 * s), int(30 * s), int(42 * s))
    img.alpha_composite(paint(neck, pal['body'], pal['body2'], pal['line'], 5))
    head = ellipse_mask(S, S, hx, hy, int(46 * s), int(42 * s))
    img.alpha_composite(paint(head, tuple(min(255, c + 16) for c in pal['body']), pal['body2'], pal['line'], 6))
    snout = ellipse_mask(S, S, hx + int(34 * s), hy + int(12 * s), int(26 * s), int(18 * s))
    img.alpha_composite(paint(snout, pal['belly'], pal['belly'], pal['line'], 4))
    d = ImageDraw.Draw(img)
    # 大眼 + 高光 + 腮红（精致感主要来自这三样）
    ex, ey = hx + int(10 * s), hy - int(8 * s)
    d.ellipse([ex - int(12 * s), ey - int(13 * s), ex + int(12 * s), ey + int(13 * s)], fill=(38, 34, 46))
    d.ellipse([ex - int(6 * s), ey - int(7 * s), ex + int(2 * s), ey + int(1 * s)], fill=(255, 255, 255))
    d.ellipse([ex + int(3 * s), ey + int(4 * s), ex + int(8 * s), ey + int(9 * s)], fill=(255, 255, 255, 200))
    blush = ellipse_mask(S, S, hx - int(18 * s), hy + int(16 * s), int(12 * s), int(8 * s))
    img.alpha_composite(paint(blush, (255, 150, 160), (250, 130, 145), None, 0))
    d = ImageDraw.Draw(img)
    d.arc([hx + int(6 * s), hy + int(4 * s), hx + int(28 * s), hy + int(22 * s)], start=20, end=150, fill=pal['line'], width=3)
    # 鼻孔
    d.ellipse([hx + int(46 * s), hy + int(6 * s), hx + int(52 * s), hy + int(12 * s)], fill=pal['line'])
    # 角
    for k in range(horns):
        bx = hx + int((6 - k * 10) * s)
        d.polygon([(bx - int(7 * s), hy - int(26 * s)), (bx + int(2 * s), hy - int(52 * s)), (bx + int(9 * s), hy - int(24 * s))],
                  fill=pal['horn'], outline=pal['line'])
    # 翼
    if wings:
        for side in (-1, 1):
            # 双瓣翼膜：外瓣大、内瓣小，比单个三角更像翅膀
            outer = [(cx + int(8 * s * side), cy - int(30 * s)),
                     (cx + int(104 * s * side), cy - int(118 * s)),
                     (cx + int(156 * s * side), cy - int(26 * s)),
                     (cx + int(70 * s * side), cy - int(4 * s))]
            img.alpha_composite(paint(poly_mask(S, S, outer), pal['accent'], pal['body2'], pal['line'], 4))
            inner = [(cx + int(14 * s * side), cy - int(18 * s)),
                     (cx + int(64 * s * side), cy - int(74 * s)),
                     (cx + int(96 * s * side), cy + int(6 * s)),
                     (cx + int(40 * s * side), cy + int(16 * s))]
            img.alpha_composite(paint(poly_mask(S, S, inner), pal['belly'], pal['body2'], pal['line'], 3))
    return img


def render_dino(pid, lv, out):
    pal = DINO_CFG[pid]
    img = Image.new("RGBA", (S, S), (0, 0, 0, 0))
    d = ImageDraw.Draw(img)
    col = pal['disc'][lv]
    if lv == 1:
        img.alpha_composite(radial_glow(S, 256, 250, 210, col, 55))
        solid_disc(img, 256, 262, 178, col, 130)
        egg = ellipse_mask(S, S, 256, 268, 82, 102)
        img.alpha_composite(paint(egg, pal['body'], pal['body2'], pal['line'], 4))
        d = ImageDraw.Draw(img)
        # 蛋壳斑纹（圆斑比横条更像蛋，也更耐看）
        for (bx, by, br_) in [(214, 236, 13), (296, 250, 11), (232, 300, 9), (286, 316, 12), (256, 208, 8)]:
            d.ellipse([bx - br_, by - br_, bx + br_, by + br_], fill=pal['accent'], outline=pal['line'], width=2)
        # 一道细裂纹 + 顶上小尖
        d.line([(238, 196), (250, 214), (240, 230), (252, 244)], fill=pal['line'], width=4)
        d.polygon([(256 - 12, 176), (256, 156), (256 + 12, 176)], fill=pal['accent'], outline=pal['line'])
        ground_shadow(img, 256, 392, 108, 58)
    elif lv == 2:
        img.alpha_composite(radial_glow(S, 256, 250, 215, col, 55))
        solid_disc(img, 256, 255, 182, col, 128)
        # 小恐龙探头：先画身体（缩到 0.5），再用破壳盖住下半身
        dino_body(img, 240, 300, 0.52, pal, spikes=2, plates=0, horns=0, wings=0, club=0, seed=lv)
        d = ImageDraw.Draw(img)
        shell_pts = [(158, 392), (168, 330), (196, 348), (214, 318), (240, 344), (268, 314),
                     (292, 346), (316, 320), (340, 348), (352, 392)]
        shell = poly_mask(S, S, shell_pts)
        img.alpha_composite(paint(shell, pal['body'], pal['body2'], pal['line'], 5))
        d = ImageDraw.Draw(img)
        for k in range(3):
            yy = 344 + k * 18
            d.arc([180, yy, 340, yy + 26], start=200, end=340, fill=pal['accent'], width=4)
        ground_shadow(img, 256, 430, 112, 52)
    else:
        if lv >= 6:
            # 场景光晕（不用 scene_night：那颗月亮是给狐狸/九尾狐定制的，强行传 0 会崩）
            if pal['scene'] == "jungle":
                img.alpha_composite(radial_glow(S, 256, 240, 265, (120, 205, 150), 55))
            else:
                img.alpha_composite(radial_glow(S, 256, 240, 265, (150, 185, 250), 55))
                d0 = ImageDraw.Draw(img)
                for k in range(9):
                    draw_star(d0, 70 + (k * 47) % 372, 70 + (k * 71) % 120, 6, (255, 250, 220))
        img.alpha_composite(radial_glow(S, 256, 250, 225, col, 55))
        solid_disc(img, 256, 262, 178, col, 128 if lv < 6 else 70)
        s = {3: 0.84, 4: 0.98, 5: 1.12, 6: 1.26, 7: 1.40, 8: 1.54}[lv]
        cx, cy = 236, 320 - int(10 * (s - 0.62) * 6)
        ground_shadow(img, cx - 10, 462, int(120 * s), 60)
        spikes = {3: 3, 4: 4, 5: 5, 6: 5, 7: 6, 8: 7}[lv]
        plates = {3: 0, 4: 0, 5: 0, 6: 4, 7: 5, 8: 6}[lv]
        horns = {3: 0, 4: 1, 5: 2, 6: 2, 7: 3, 8: 3}[lv]
        wings = 1 if lv >= 7 else 0
        club = 1 if lv >= 5 else 0
        dino_body(img, cx, cy, s, pal, spikes=spikes, plates=plates, horns=horns, wings=wings, club=club, seed=lv)
        d = ImageDraw.Draw(img)
        if lv >= 6:
            rr = int(178 * s)
            d.ellipse([cx - rr, cy - rr, cx + rr, cy + rr], outline=pal['accent'] + (215,), width=6)
        if lv >= 8:
            for k in range(12):
                ang = k * 30
                x1 = cx + int(196 * math.cos(math.radians(ang)))
                y1 = cy + int(196 * math.sin(math.radians(ang)))
                x2 = cx + int(226 * math.cos(math.radians(ang)))
                y2 = cy + int(226 * math.sin(math.radians(ang)))
                d.line([(x1, y1), (x2, y2)], fill=pal['accent'] + (230,), width=7)
            top_y = cy - int(96 * s)
            d.polygon([(cx - 44, top_y), (cx - 26, top_y - 34), (cx - 6, top_y - 12),
                       (cx + 14, top_y - 40), (cx + 34, top_y - 10), (cx + 48, top_y)],
                      fill=pal['accent'], outline=pal['line'])
            draw_star(d, cx, top_y - 44, 12, (255, 255, 255), pal['line'])
        if lv == 7:
            draw_star(d, cx - int(120 * s), cy - int(120 * s), 14, (255, 255, 255), pal['line'])
            draw_star(d, cx + int(40 * s), cy - int(150 * s), 10, (255, 244, 190), pal['line'])
    img.save(out)
    return out


XIAN_CFG = {
    "huaxianzi": dict(body=(255, 214, 228), body2=(246, 170, 196), line=(150, 80, 108),
                      petal=(255, 140, 170), leaf=(140, 210, 150), accent=(255, 236, 168),
                      disc={1: (255, 225, 235), 2: (200, 240, 205), 3: (195, 215, 250),
                            4: (252, 215, 150), 5: (215, 180, 245), 6: (64, 112, 146),
                            7: (255, 170, 190), 8: (250, 215, 120)}),
    "jiguang": dict(body=(206, 232, 255), body2=(150, 190, 240), line=(70, 100, 150),
                    petal=(160, 240, 220), leaf=(140, 200, 230), accent=(196, 255, 236),
                    disc={1: (215, 240, 255), 2: (170, 225, 190), 3: (250, 190, 245),
                          4: (250, 215, 150), 5: (95, 155, 215), 6: (255, 190, 215),
                          7: (92, 68, 168), 8: (255, 228, 128)}),
}

def xian_body(img, cx, cy, s, pal, wings=1, wand=0, crown=0, halo=0, dress=0, sparkles=0):
    d = ImageDraw.Draw(img)
    # 翅膀（先画在身后）
    if wings >= 1:
        for side in (-1, 1):
            wpx = [(cx + int(8 * s * side), cy - int(28 * s)),
                   (cx + int(78 * s * side), cy - int(86 * s)),
                   (cx + int(104 * s * side), cy - int(20 * s)),
                   (cx + int(40 * s * side), cy + int(6 * s))]
            wm = poly_mask(S, S, wpx)
            img.alpha_composite(paint(wm, (255, 255, 255), pal['petal'], pal['line'], 3))
    if wings >= 2:
        for side in (-1, 1):
            wpx = [(cx + int(6 * s * side), cy + int(4 * s)),
                   (cx + int(86 * s * side), cy - int(10 * s)),
                   (cx + int(96 * s * side), cy + int(56 * s)),
                   (cx + int(30 * s * side), cy + int(40 * s))]
            wm = poly_mask(S, S, wpx)
            img.alpha_composite(paint(wm, pal['petal'], pal['body2'], pal['line'], 3))
    # 裙/身体
    dress_h = int((58 if not dress else 88) * s)
    skirt = poly_mask(S, S, [(cx - int(26 * s), cy), (cx + int(26 * s), cy),
                             (cx + int(54 * s), cy + dress_h), (cx - int(54 * s), cy + dress_h)])
    img.alpha_composite(paint(skirt, pal['body'], pal['body2'], pal['line'], 4))
    d = ImageDraw.Draw(img)
    # 裙摆荷叶边：三层弧线，细节密度主要来源
    for k in range(3):
        yy = cy + int(dress_h * (0.42 + 0.2 * k))
        half = int((30 + 8 * k) * s)
        d.arc([cx - half, yy - int(16 * s), cx + half, yy + int(16 * s)], start=0, end=180,
              fill=pal['petal'] + (235,), width=max(2, int(3 * s)))
    # 裙上小花点
    for k in range(6):
        px = cx - int(34 * s) + (k % 3) * int(34 * s)
        py = cy + int(dress_h * (0.3 + 0.18 * (k // 3)))
        d.ellipse([px - int(5 * s), py - int(5 * s), px + int(5 * s), py + int(5 * s)],
                  fill=pal['accent'], outline=pal['line'])
    # 头
    head = circle_mask(S, S, cx, cy - int(28 * s), int(38 * s))
    img.alpha_composite(paint(head, (255, 238, 226), (250, 216, 200), pal['line'], 3))
    d = ImageDraw.Draw(img)
    d.ellipse([cx - int(18 * s), cy - int(40 * s), cx - int(4 * s), cy - int(24 * s)], fill=(60, 48, 60))
    d.ellipse([cx + int(4 * s), cy - int(40 * s), cx + int(18 * s), cy - int(24 * s)], fill=(60, 48, 60))
    d.ellipse([cx - int(14 * s), cy - int(36 * s), cx - int(9 * s), cy - int(31 * s)], fill=(255, 255, 255))
    d.ellipse([cx + int(8 * s), cy - int(36 * s), cx + int(13 * s), cy - int(31 * s)], fill=(255, 255, 255))
    d.arc([cx - int(8 * s), cy - int(18 * s), cx + int(8 * s), cy - int(8 * s)], start=10, end=170, fill=pal['line'], width=3)
    # 头发/花冠
    hair = ellipse_mask(S, S, cx, cy - int(52 * s), int(42 * s), int(30 * s))
    img.alpha_composite(paint(hair, pal['petal'], pal['petal'], pal['line'], 3))
    if crown:
        for k in range(5):
            px = cx - int(32 * s) + k * int(16 * s)
            py = cy - int(74 * s)
            d.polygon([(px - int(9 * s), py), (px, py - int(20 * s)), (px + int(9 * s), py)],
                      fill=pal['accent'], outline=pal['line'])
    if wand:
        wx0, wy0 = cx + int(54 * s), cy + int(10 * s)
        d.line([(wx0, wy0), (wx0 + int(18 * s), wy0 - int(78 * s))], fill=(255, 246, 210), width=int(6 * s))
        draw_star(d, wx0 + int(20 * s), wy0 - int(88 * s), int(20 * s), pal['accent'], pal['line'])
    if halo:
        rr = int(50 * s)
        d.ellipse([cx - rr, cy - int(92 * s) - int(rr * 0.24), cx + rr, cy - int(92 * s) + int(rr * 0.24)],
                  outline=pal['accent'], width=6)
    if sparkles:
        import random as _r
        rr = _r.Random(7)
        for _k in range(sparkles):
            sx = cx + int((rr.random() - 0.5) * 300 * s)
            sy = cy - int(120 * s) + int(rr.random() * 260 * s)
            draw_star(d, sx, sy, int(6 * s), (255, 255, 255), pal['line'])
    return img


def _rot_ellipse_pts(cx, cy, rx, ry, rot_deg, n=26):
    """绕自身中心旋转的椭圆点集（ellipse_mask 的 rot 是绕画布中心转的，不能用来摆花瓣）"""
    a = math.radians(rot_deg)
    ca, sa = math.cos(a), math.sin(a)
    pts = []
    for k in range(n):
        t = 2 * math.pi * k / n
        x = rx * math.cos(t); y = ry * math.sin(t)
        pts.append((cx + x * ca - y * sa, cy + x * sa + y * ca))
    return pts


def render_xian(pid, lv, out):
    pal = XIAN_CFG[pid]
    img = Image.new("RGBA", (S, S), (0, 0, 0, 0))
    col = pal['disc'][lv]

    if lv == 1:
        img.alpha_composite(radial_glow(S, 256, 250, 210, col, 60))
        solid_disc(img, 256, 262, 172, col, 135)
        bud = ellipse_mask(S, S, 256, 286, 76, 92)
        img.alpha_composite(paint(bud, pal['body'], pal['body2'], pal['line'], 5))
        for k in range(6):
            ang = -90 + k * 60
            px = 256 + int(88 * math.cos(math.radians(ang)))
            py = 286 + int(104 * math.sin(math.radians(ang)))
            pm = poly_mask(S, S, _rot_ellipse_pts(px, py, 24, 15, ang + 90))
            img.alpha_composite(paint(pm, pal['petal'], pal['body'], pal['line'], 4))
        d = ImageDraw.Draw(img)
        d.ellipse([236, 268, 276, 308], fill=pal['accent'], outline=pal['line'], width=3)
        ground_shadow(img, 256, 396, 100, 58)
        img.save(out); return out

    if lv == 2:
        img.alpha_composite(radial_glow(S, 256, 250, 215, col, 60))
        solid_disc(img, 256, 258, 176, col, 132)
        d = ImageDraw.Draw(img)
        d.line([(256, 336), (256, 222)], fill=pal['line'], width=9)
        for side in (-1, 1):
            lm = poly_mask(S, S, _rot_ellipse_pts(256 + side * 54, 268, 44, 21, side * 22))
            img.alpha_composite(paint(lm, pal['leaf'], pal['body2'], pal['line'], 4))
        head = circle_mask(S, S, 256, 196, 52)
        img.alpha_composite(paint(head, (255, 238, 226), (250, 216, 200), pal['line'], 4))
        d = ImageDraw.Draw(img)
        d.ellipse([236, 188, 250, 204], fill=(60, 48, 60)); d.ellipse([262, 188, 276, 204], fill=(60, 48, 60))
        d.ellipse([241, 192, 246, 198], fill=(255, 255, 255)); d.ellipse([267, 192, 272, 198], fill=(255, 255, 255))
        d.arc([242, 208, 270, 224], start=10, end=170, fill=pal['line'], width=4)
        for k in range(8):
            ang = k * 45 + 22
            px = 256 + int(104 * math.cos(math.radians(ang)))
            py = 200 + int(96 * math.sin(math.radians(ang)))
            pm = poly_mask(S, S, _rot_ellipse_pts(px, py, 20, 12, ang + 90))
            img.alpha_composite(paint(pm, pal['petal'], pal['body'], pal['line'], 3))
        ground_shadow(img, 256, 404, 108, 56)
        img.save(out); return out

    # ---- lv3+：花瓣曼陀罗（结构性大件）+ 中央小人 ----
    img.alpha_composite(radial_glow(S, 256, 256, 230, col, 55))
    solid_disc(img, 256, 262, 178, col, 130 if lv < 6 else 82)

    # ---- 花精灵：花瓣从"脸"周围放射 + 叶片茎干，整体是一株会开花的宠物 ----
    face_y = 268
    n_petals = {3: 6, 4: 8, 5: 10, 6: 12, 7: 14, 8: 16}[lv]
    pr = int(74 + 6 * lv)
    for i in range(n_petals):
        ang = i * (360.0 / n_petals) + lv * 9
        rad = math.radians(ang)
        px = int(256 + (pr * 0.86) * math.cos(rad))
        py = int(face_y + (pr * 0.86) * math.sin(rad))
        pm = poly_mask(S, S, _rot_ellipse_pts(px, py, int(34 + lv * 2), int(20 + lv), ang + 90))
        img.alpha_composite(paint(pm, pal['petal'], pal['body'], pal['line'], 4))
    if lv >= 6:
        # lv6 起：花心外一圈硬边光点（结构性大件，同时拉开 5→6 台阶）
        for _i in range(10):
            _a = _i * 36 + 18
            _rad = math.radians(_a)
            _px = int(256 + (pr * 1.22) * math.cos(_rad))
            _py = int(face_y + (pr * 1.22) * math.sin(_rad))
            _d = ImageDraw.Draw(img)
            _br = int(7 + lv)
            _d.ellipse([_px - _br, _py - _br, _px + _br, _py + _br], fill=pal['accent'], outline=pal['line'], width=2)
        n_in2 = {6: 8, 7: 10, 8: 12}[lv]
        for i in range(n_in2):
            ang = i * (360.0 / n_in2) + 22
            rad = math.radians(ang)
            px = int(256 + int(pr * 0.52) * math.cos(rad))
            py = int(face_y + int(pr * 0.52) * math.sin(rad))
            pm = poly_mask(S, S, _rot_ellipse_pts(px, py, int(22 + lv), int(13 + lv // 2), ang + 90))
            img.alpha_composite(paint(pm, pal['accent'], pal['petal'], pal['line'], 3))

    s_ = {3: 0.96, 4: 1.04, 5: 1.12, 6: 1.20, 7: 1.28, 8: 1.38}[lv]
    cx, cy = 256, face_y

    # 茎 + 叶（身体）
    d = ImageDraw.Draw(img)
    d.line([(cx, cy + int(40 * s_)), (cx, 430)], fill=pal['leaf'], width=int(14 * s_))
    for side in (-1, 1):
        lm = poly_mask(S, S, _rot_ellipse_pts(cx + side * int(52 * s_), 372, int(48 * s_), int(22 * s_), side * 26))
        img.alpha_composite(paint(lm, pal['leaf'], pal['body2'], pal['line'], 4))
    # 脸（花心）
    fc = circle_mask(S, S, cx, cy, int(56 * s_))
    img.alpha_composite(paint(fc, (255, 244, 232), (250, 224, 206), pal['line'], 5))
    d = ImageDraw.Draw(img)
    ex = int(20 * s_)
    d.ellipse([cx - ex - int(10 * s_), cy - int(12 * s_), cx - ex + int(10 * s_), cy + int(12 * s_)], fill=(56, 44, 58))
    d.ellipse([cx + ex - int(10 * s_), cy - int(12 * s_), cx + ex + int(10 * s_), cy + int(12 * s_)], fill=(56, 44, 58))
    d.ellipse([cx - ex - int(6 * s_), cy - int(9 * s_), cx - ex + int(1 * s_), cy - int(1 * s_)], fill=(255, 255, 255))
    d.ellipse([cx + ex - int(6 * s_), cy - int(9 * s_), cx + ex + int(1 * s_), cy - int(1 * s_)], fill=(255, 255, 255))
    d.arc([cx - int(12 * s_), cy + int(8 * s_), cx + int(12 * s_), cy + int(26 * s_)], start=15, end=165, fill=pal['line'], width=3)
    for side in (-1, 1):
        bl = ellipse_mask(S, S, cx + side * int(40 * s_), cy + int(20 * s_), int(13 * s_), int(9 * s_))
        img.alpha_composite(paint(bl, (255, 160, 175), (252, 140, 158), None, 0))
    d = ImageDraw.Draw(img)

    if lv >= 4:  # 花冠上的一颗星
        draw_star(d, cx, cy - int(78 * s_), int(15 * s_), pal['accent'], pal['line'])
    if lv >= 5:  # 叶片花冠
        for k in range(5):
            px = cx - int(34 * s_) + k * int(17 * s_)
            py = cy - int(66 * s_)
            pm = poly_mask(S, S, _rot_ellipse_pts(px, py, int(11 * s_), int(7 * s_), k * 30))
            img.alpha_composite(paint(pm, pal['accent'], pal['petal'], pal['line'], 3))
        d = ImageDraw.Draw(img)
    if lv >= 7:  # 光环 + 弯月
        rr = int(52 * s_)
        d.ellipse([cx - rr, cy - int(118 * s_) - int(rr * 0.26), cx + rr, cy - int(118 * s_) + int(rr * 0.26)],
                  outline=pal['accent'], width=6)
        mx2, my2, mr2 = cx + int(126 * s_), cy - int(104 * s_), int(30 * s_)
        d.ellipse([mx2 - mr2, my2 - mr2, mx2 + mr2, my2 + mr2], fill=pal['accent'], outline=pal['line'], width=3)
        d.ellipse([mx2 - mr2 + int(15 * s_), my2 - mr2 - int(6 * s_), mx2 + mr2 + int(15 * s_), my2 + mr2 - int(6 * s_)],
                  fill=pal['disc'][lv], outline=pal['line'], width=2)
        for k in range(5):
            sx = cx - int((150 - k * 30) * s_); sy = cy + int((86 - k * 26) * s_)
            draw_star(d, sx, sy, int((13 - k) * s_), pal['accent'], pal['line'])
    if lv >= 8:  # 极光弧带 + 放射星环
        for k, cc in enumerate([(160, 250, 226), (206, 196, 255), (255, 224, 176)]):
            yy = 132 + k * 32
            d.arc([46, yy - 44, 466, yy + 92], start=200, end=340, fill=cc, width=13)
        rr = int(168 * s_)
        for k in range(14):
            ang = k * (360.0 / 14)
            x1 = cx + int(rr * math.cos(math.radians(ang))); y1 = cy + int(rr * math.sin(math.radians(ang)))
            x2 = cx + int((rr + 26) * math.cos(math.radians(ang))); y2 = cy + int((rr + 26) * math.sin(math.radians(ang)))
            d.line([(x1, y1), (x2, y2)], fill=pal['accent'], width=7)

    ground_shadow(img, cx, 468, int(96 * s_), 54)
    img.save(out)
    return out



# =============================================================================
# 光之巨人 2.0（2026-12-04 lead 重画）
# 旧版三个毛病：人物只占画布 1/4（空得慌）、lv6-8 的翼/光环画出画布被裁、
# 六只只换配色看不出区别。这版：大头 chibi 撑满画面、所有大件限制在安全半径内、
# 每只给不同的头冠/胸章/披风形状，靠剪影本身区分。
# =============================================================================
HERO_CFG = {
    "guang-chaohao": dict(suit=(246, 248, 252), suit2=(214, 222, 234), line=(96, 104, 126),
                          core=(255, 196, 92), accent=(252, 206, 118), cape=(255, 214, 132),
                          crest="spike", emblem="star", reds=(226, 74, 74),
                          disc={1: (44, 48, 70), 2: (72, 70, 122), 3: (58, 96, 142),
                                4: (96, 72, 150), 5: (132, 92, 84), 6: (48, 82, 118),
                                7: (86, 66, 132), 8: (250, 214, 126)}),
    "guang-huoxing": dict(suit=(248, 240, 236), suit2=(220, 202, 196), line=(104, 84, 84),
                          core=(240, 96, 72), accent=(248, 140, 96), cape=(240, 120, 88),
                          crest="horn", emblem="flame", reds=(206, 52, 48),
                          disc={1: (60, 40, 44), 2: (124, 68, 62), 3: (146, 84, 66),
                                4: (168, 96, 60), 5: (120, 60, 70), 6: (86, 48, 52),
                                7: (150, 74, 58), 8: (252, 176, 122)}),
    "guang-suixing": dict(suit=(236, 244, 252), suit2=(198, 214, 236), line=(88, 104, 132),
                          core=(120, 226, 236), accent=(160, 236, 244), cape=(132, 210, 240),
                          crest="sweep", emblem="arrow", reds=(96, 150, 226),
                          disc={1: (36, 52, 76), 2: (48, 86, 120), 3: (52, 112, 138),
                                4: (64, 92, 148), 5: (40, 118, 128), 6: (34, 62, 100),
                                7: (52, 104, 156), 8: (168, 238, 252)}),
    "guang-xingguang": dict(suit=(252, 250, 240), suit2=(232, 224, 200), line=(110, 104, 88),
                            core=(255, 232, 140), accent=(255, 244, 186), cape=(255, 236, 158),
                            crest="halo", emblem="core", reds=(214, 178, 92),
                            disc={1: (60, 58, 44), 2: (104, 98, 62), 3: (128, 120, 72),
                                  4: (150, 132, 72), 5: (108, 96, 60), 6: (72, 68, 48),
                                  7: (140, 126, 74), 8: (255, 242, 176)}),
    "guang-jixie": dict(suit=(206, 216, 226), suit2=(160, 174, 192), line=(70, 82, 100),
                        core=(250, 146, 60), accent=(232, 168, 96), cape=(96, 132, 168),
                        crest="blade", emblem="square", reds=(90, 120, 150),
                        disc={1: (44, 50, 58), 2: (62, 74, 88), 3: (74, 88, 104),
                              4: (92, 98, 108), 5: (70, 86, 104), 6: (52, 62, 76),
                              7: (86, 96, 112), 8: (198, 220, 242)}),
    "guang-liangzi": dict(suit=(240, 236, 252), suit2=(204, 196, 240), line=(92, 84, 132),
                          core=(186, 140, 255), accent=(214, 176, 255), cape=(166, 132, 240),
                          crest="ring", emblem="swirl", reds=(140, 104, 214),
                          disc={1: (44, 38, 70), 2: (74, 58, 118), 3: (86, 70, 148),
                                4: (102, 66, 160), 5: (78, 58, 128), 6: (56, 44, 96),
                                7: (96, 74, 156), 8: (206, 182, 255)}),
}


def hero_head(img, cx, cy, r, pal, crest="spike", halo=0, crown=0):
    d = ImageDraw.Draw(img)
    # 头（大头 chibi，占身高 1/3）
    head = circle_mask(S, S, cx, cy, r)
    img.alpha_composite(paint(head, pal['suit'], pal['suit2'], pal['line'], 6))
    d = ImageDraw.Draw(img)
    # 面罩（光之巨人标志：眼部亮带）
    visor = ellipse_mask(S, S, cx, cy - int(r * 0.10), int(r * 0.74), int(r * 0.30))
    img.alpha_composite(paint(visor, (255, 255, 255), pal['core'], pal['line'], 3))
    d = ImageDraw.Draw(img)
    # 大眼 + 高光
    for sx in (-1, 1):
        ex = cx + sx * int(r * 0.34)
        ey = cy - int(r * 0.10)
        d.ellipse([ex - int(r * 0.15), ey - int(r * 0.19), ex + int(r * 0.15), ey + int(r * 0.19)],
                  fill=(40, 44, 62))
        d.ellipse([ex - int(r * 0.10), ey - int(r * 0.14), ex - int(r * 0.02), ey - int(r * 0.04)],
                  fill=(255, 255, 255))
    # 腮红
    for sx in (-1, 1):
        bl = ellipse_mask(S, S, cx + sx * int(r * 0.62), cy + int(r * 0.30), int(r * 0.18), int(r * 0.12))
        img.alpha_composite(paint(bl, (255, 158, 168), (252, 136, 150), None, 0))
    d = ImageDraw.Draw(img)
    d.arc([cx - int(r * 0.16), cy + int(r * 0.16), cx + int(r * 0.16), cy + int(r * 0.44)],
          start=15, end=165, fill=pal['line'], width=3)

    # ---- 头冠：六只各一种，靠剪影区分 ----
    top = cy - r
    if crest == "spike":
        d.polygon([(cx - int(r * 0.30), top + int(r * 0.10)), (cx, top - int(r * 0.95)),
                   (cx + int(r * 0.30), top + int(r * 0.10))], fill=pal['core'], outline=pal['line'], width=3)
        d.polygon([(cx - int(r * 0.14), top), (cx, top - int(r * 0.55)), (cx + int(r * 0.14), top)],
                  fill=(255, 255, 255), outline=pal['line'], width=2)
    elif crest == "horn":
        for sx in (-1, 1):
            d.polygon([(cx + sx * int(r * 0.62) - int(r * 0.14), top + int(r * 0.34)),
                       (cx + sx * int(r * 0.92), top - int(r * 0.52)),
                       (cx + sx * int(r * 0.30), top + int(r * 0.30))],
                      fill=pal['core'], outline=pal['line'], width=3)
        d.polygon([(cx - int(r * 0.10), top), (cx, top - int(r * 0.34)), (cx + int(r * 0.10), top)],
                  fill=(255, 255, 255), outline=pal['line'], width=2)
    elif crest == "sweep":
        d.polygon([(cx - int(r * 0.92), top + int(r * 0.30)), (cx + int(r * 0.24), top - int(r * 0.42)),
                   (cx + int(r * 0.16), top + int(r * 0.10)), (cx - int(r * 0.30), top + int(r * 0.56))],
                  fill=pal['core'], outline=pal['line'], width=3)
        d.line([(cx - int(r * 0.70), top + int(r * 0.36)), (cx + int(r * 0.10), top - int(r * 0.20))],
               fill=(255, 255, 255), width=4)
    elif crest == "halo":
        rr = int(r * 0.62)
        d.ellipse([cx - rr, top - int(r * 0.52), cx + rr, top - int(r * 0.14)],
                  outline=pal['core'], width=int(r * 0.16))
        d.polygon([(cx - int(r * 0.12), top + int(r * 0.06)), (cx, top - int(r * 0.30)),
                   (cx + int(r * 0.12), top + int(r * 0.06))], fill=(255, 255, 255), outline=pal['line'], width=2)
    elif crest == "blade":
        for k, off in enumerate((-0.42, 0.0, 0.42)):
            d.polygon([(cx + int(off * r) - int(r * 0.12), top + int(r * 0.16)),
                       (cx + int(off * r), top - int(r * (0.86 if k == 1 else 0.58))),
                       (cx + int(off * r) + int(r * 0.12), top + int(r * 0.16))],
                      fill=pal['core'], outline=pal['line'], width=3)
    elif crest == "ring":
        rr = int(r * 0.40)
        d.ellipse([cx - rr, top - int(r * 0.90), cx + rr, top - int(r * 0.10)],
                  outline=pal['core'], width=int(r * 0.15))
        d.ellipse([cx - int(r * 0.10), top - int(r * 0.62), cx + int(r * 0.10), top - int(r * 0.42)],
                  fill=(255, 255, 255), outline=pal['line'], width=2)
    if crown:
        for k in range(5):
            px = cx - int(r * 0.62) + k * int(r * 0.31)
            d.polygon([(px - int(r * 0.10), top - int(r * 0.42)), (px, top - int(r * 0.74)),
                       (px + int(r * 0.10), top - int(r * 0.42))],
                      fill=pal['accent'], outline=pal['line'], width=2)
    if halo:
        rr = int(r * 1.05)
        d.ellipse([cx - rr, top - int(r * 0.62) - int(rr * 0.22), cx + rr, top - int(r * 0.62) + int(rr * 0.22)],
                  outline=(255, 255, 255), width=5)


def hero_body3(img, cx, cy, h, pal, armor=0, cape=0, wings=0, reds=0, emblem="star"):
    """大头 chibi 躯干：宽肩、短腿、胸核、装甲、披风、翼（全部限制在安全半径内）"""
    d = ImageDraw.Draw(img)
    shoulder = int(h * 0.42)
    # 披风（最后面）
    if cape:
        bottom = min(cy + int(h * 0.92), 462)   # 不许冲出画布（512）
        cpts = [(cx - shoulder, cy - int(h * 0.06)), (cx + shoulder, cy - int(h * 0.06)),
                (cx + int(shoulder * 1.42), bottom - 24), (cx, bottom),
                (cx - int(shoulder * 1.42), bottom - 24)]
        img.alpha_composite(paint(poly_mask(S, S, cpts), pal['cape'], pal['suit2'], pal['line'], 5))
        d = ImageDraw.Draw(img)
    # 翼（限制在 x ∈ [cx-210, cx+210]）
    if wings:
        # 安全半径：画布 512，中心 cx=256 → 横向最多伸出 210；纵向不许越过 y=14
        for side in (-1, 1):
            for sx, sy, span_x, span_y in [(0.30, -0.26, 196, -118), (0.34, 0.06, 206, 62)]:
                tip_x = cx + side * min(span_x, 208)
                tip_y = cy + span_y
                wpts = [(cx + side * int(shoulder * sx), cy + int(h * sy)),
                        (tip_x, tip_y),
                        (tip_x, tip_y + 74),
                        (cx + side * int(shoulder * (sx + 0.12)), cy + int(h * (sy + 0.24)))]
                img.alpha_composite(paint(poly_mask(S, S, wpts), pal['accent'], pal['cape'], pal['line'], 4))
                # 翼上纹路（细节 + 不像一块纯色板）
                d0 = ImageDraw.Draw(img)
                for t in (0.35, 0.6, 0.85):
                    px = int(cx + side * (int(shoulder * sx) + (min(span_x, 208) - int(shoulder * sx)) * t))
                    py = int(cy + int(h * sy) + (tip_y - cy - int(h * sy)) * t)
                    d0.line([(px, py), (px, py + int(48 * (1 - t * 0.4)))], fill=pal['line'], width=3)
        d = ImageDraw.Draw(img)
    # 躯干
    tpts = [(cx - shoulder, cy - int(h * 0.10)), (cx + shoulder, cy - int(h * 0.10)),
            (cx + int(shoulder * 0.74), cy + int(h * 0.56)), (cx - int(shoulder * 0.74), cy + int(h * 0.56))]
    img.alpha_composite(paint(poly_mask(S, S, tpts), pal['suit'], pal['suit2'], pal['line'], 6))
    d = ImageDraw.Draw(img)
    # 腿 + 靴
    for sx in (-1, 1):
        lx = cx + sx * int(h * 0.16)
        leg = ellipse_mask(S, S, lx, cy + int(h * 0.66), int(h * 0.10), int(h * 0.15))
        img.alpha_composite(paint(leg, pal['suit'], pal['suit2'], pal['line'], 5))
        boot = ellipse_mask(S, S, lx, cy + int(h * 0.80), int(h * 0.13), int(h * 0.07))
        img.alpha_composite(paint(boot, pal['accent'] if armor else pal['suit2'], pal['accent'] if armor else pal['suit2'], pal['line'], 4))
    # 手臂
    for sx in (-1, 1):
        ax = cx + sx * int(h * 0.44)
        arm = ellipse_mask(S, S, ax, cy + int(h * 0.20), int(h * 0.10), int(h * 0.22), rot=0)
        img.alpha_composite(paint(arm, pal['suit'], pal['suit2'], pal['line'], 5))
        if armor:
            pad = poly_mask(S, S, [(cx + sx * int(h * 0.30), cy - int(h * 0.10)),
                                   (cx + sx * int(h * 0.62), cy - int(h * 0.16)),
                                   (cx + sx * int(h * 0.60), cy + int(h * 0.16)),
                                   (cx + sx * int(h * 0.30), cy + int(h * 0.06))])
            img.alpha_composite(paint(pad, pal['accent'], pal['core'], pal['line'], 4))
    d = ImageDraw.Draw(img)
    # 胸核
    cr = int(h * 0.15)
    d.ellipse([cx - cr, cy + int(h * 0.10) - cr, cx + cr, cy + int(h * 0.10) + cr],
              fill=pal['core'], outline=pal['line'], width=4)
    d.ellipse([cx - int(cr * 0.55), cy + int(h * 0.10) - int(cr * 0.55), cx + int(cr * 0.55), cy + int(h * 0.10) + int(cr * 0.55)],
              fill=(255, 255, 255))
    if armor:
        rr = int(cr * 1.7)
        d.ellipse([cx - rr, cy + int(h * 0.10) - rr, cx + rr, cy + int(h * 0.10) + rr],
                  outline=pal['accent'], width=5)
    # 腰线/红纹
    if reds:
        d.line([(cx - int(shoulder * 0.66), cy + int(h * 0.40)), (cx, cy + int(h * 0.46)),
                (cx + int(shoulder * 0.66), cy + int(h * 0.40))], fill=pal['reds'], width=7)
        for sx in (-1, 1):
            d.line([(cx + sx * int(shoulder * 0.30), cy + int(h * 0.18)),
                    (cx + sx * int(shoulder * 0.62), cy + int(h * 0.34))], fill=pal['reds'], width=5)
    # 胸章
    er = int(h * 0.10)
    ex, ey = cx, cy + int(h * 0.10) - int(cr * 2.4)
    if emblem == "star":
        draw_star(d, ex, ey, er, (255, 255, 255), pal['line'])
    elif emblem == "flame":
        d.polygon([(ex - er, ey + er), (ex, ey - er), (ex + er, ey + er)], fill=(255, 244, 210), outline=pal['line'])
    elif emblem == "arrow":
        d.polygon([(ex - er, ey - er // 2), (ex + er, ey), (ex - er, ey + er // 2)], fill=(255, 255, 255), outline=pal['line'])
    elif emblem == "core":
        d.ellipse([ex - er, ey - er, ex + er, ey + er], fill=(255, 255, 255), outline=pal['line'], width=2)
    elif emblem == "square":
        d.rectangle([ex - er, ey - er, ex + er, ey + er], fill=(255, 255, 255), outline=pal['line'], width=2)
    elif emblem == "swirl":
        d.arc([ex - er, ey - er, ex + er, ey + er], start=20, end=320, fill=(255, 255, 255), width=5)
    return img


def render_hero3(pid, lv, out):
    pal = HERO_CFG[pid]
    img = Image.new("RGBA", (S, S), (0, 0, 0, 0))
    d = ImageDraw.Draw(img)
    col = pal['disc'][lv]
    solid_disc(img, 256, 258, 196, col, 235)
    if lv >= 6:
        for k in range(14):
            draw_star(d, 40 + (k * 53) % 432, 36 + (k * 79) % 300, 5, (255, 255, 255))
    if lv >= 8:
        # 爆发形态：粗光柱 + 双环 + 八星（亮底上用深色描边，保证肉眼可见）
        for k in range(16):
            ang = k * 22.5
            d.line([(256 + int(150 * math.cos(math.radians(ang))), 258 + int(150 * math.sin(math.radians(ang)))),
                    (256 + int(232 * math.cos(math.radians(ang))), 258 + int(232 * math.sin(math.radians(ang))))],
                   fill=pal['line'], width=10)
        for rr, wd in ((206, 8), (232, 5)):
            d.ellipse([256 - rr, 258 - rr, 256 + rr, 258 + rr], outline=pal['line'], width=wd)
        for k in range(8):
            ang = k * 45 + 22
            draw_star(d, 256 + int(214 * math.cos(math.radians(ang))),
                      258 + int(214 * math.sin(math.radians(ang))), 13, (255, 255, 255), pal['line'])

    if lv == 1:
        # 胶囊（小，缩在中央偏下）
        cap = ellipse_mask(S, S, 256, 268, 62, 88)
        img.alpha_composite(paint(cap, pal['suit'], pal['suit2'], pal['line'], 6))
        d = ImageDraw.Draw(img)
        d.ellipse([256 - 26, 268 - 26, 256 + 26, 268 + 26], fill=pal['core'], outline=pal['line'], width=4)
        d.ellipse([256 - 12, 268 - 12, 256 + 12, 268 + 12], fill=(255, 255, 255))
        ground_shadow(img, 256, 396, 86, 60)
    elif lv == 2:
        # 光滴（带脸的小光球）
        drop = poly_mask(S, S, [(256, 150), (330, 260), (256, 348), (182, 260)])
        img.alpha_composite(paint(drop, pal['accent'], pal['core'], pal['line'], 6))
        d = ImageDraw.Draw(img)
        for sx in (-1, 1):
            d.ellipse([256 + sx * 30 - 12, 240, 256 + sx * 30 + 12, 268], fill=(50, 52, 70))
            d.ellipse([256 + sx * 30 - 8, 244, 256 + sx * 30 - 1, 252], fill=(255, 255, 255))
        d.arc([236, 278, 276, 302], start=15, end=165, fill=pal['line'], width=4)
        ground_shadow(img, 256, 380, 92, 55)
    else:
        # 布局：从"冠尖贴 y=16"反推身体位置，保证整只（冠+头+身+靴）永远在画布内。
        # 总高 ≈ 1.92h，故 h 上限 250；冠/光环/靴各留余量。
        h = {3: 196, 4: 208, 5: 220, 6: 232, 7: 242, 8: 250}[lv]
        head_r = int(h * 0.30)
        body_cy = 16 + int(h * 1.05)
        head_cy = body_cy - int(h * 0.46)
        # 阴影也是个 glow，半径给大了会一路糊到画布底边（视觉上像被裁）；收到 h*0.34 并上移
        ground_shadow(img, 256, min(body_cy + int(h * 0.60), 398), int(h * 0.30), 60)
        # 翼/披风在身后
        hero_body3(img, 256, body_cy, h, pal,
                   armor=1 if lv >= 4 else 0,
                   cape=1 if lv >= 5 else 0,
                   wings=1 if lv >= 7 else 0,
                   reds=1 if lv >= 6 else 0,
                   emblem=pal['emblem'])
        hero_head(img, 256, head_cy, head_r, pal,
                  crest=pal['crest'],
                  halo=1 if lv >= 7 else 0,
                  crown=1 if lv >= 8 else 0)
        if lv >= 6:
            d = ImageDraw.Draw(img)
            rr = int(h * 0.62)
            d.ellipse([256 - rr, body_cy - rr, 256 + rr, body_cy + rr], outline=pal['accent'], width=5)
        if lv >= 8:
            for k in range(6):
                sx = 256 + int(h * 0.72 * math.cos(math.radians(k * 60 + 30)))
                sy = body_cy + int(h * 0.72 * math.sin(math.radians(k * 60 + 30)))
                draw_star(d, sx, sy, 12, (255, 255, 255), pal['line'])
    img.save(out)
    return out




# =============================================================================
# 光之巨人 3.0 —— 机甲风（2026-12-04 lead 重做）
# 用户两次反馈：①"太丑"（萌娃不像光之巨人）② lv8"样式撑坏了"（翼/环/射线全叠在一起）。
# 这版规则：
#   · 造型=机甲：棱角头盔+单条面罩光带+天线鳍+方形肩甲+分段四肢+胸核+背包推进器；
#   · 分层顺序=背景环/射线 → 翼片/披风 → 身体 → 头部 → 少量前景光点（不压脸）；
#   · lv8 的爆发放到"背景层"，人物保持干净，绝不糊成一团；
#   · 所有元素限制在安全半径内（画布 512，余量 ≥6px），横纵都过 bbox 检测。
# =============================================================================
MECH_CFG = {
    "guang-chaohao": dict(armor=(248, 250, 255), armor2=(206, 214, 230), line=(72, 80, 104),
                          eye=(120, 226, 250), core=(255, 196, 92), accent=(250, 206, 116),
                          metal=(160, 172, 196), crest="fin", wing=(252, 214, 132),
                          disc={1: (26, 30, 46), 2: (38, 44, 74), 3: (44, 60, 92),
                                4: (58, 52, 104), 5: (76, 58, 92), 6: (34, 52, 78),
                                7: (62, 50, 96), 8: (236, 208, 138)}),
    "guang-huoxing": dict(armor=(250, 242, 238), armor2=(212, 194, 190), line=(92, 68, 66),
                          eye=(255, 150, 110), core=(240, 96, 72), accent=(248, 148, 100),
                          metal=(176, 150, 146), crest="blade", wing=(244, 132, 96),
                          disc={1: (34, 24, 26), 2: (56, 34, 34), 3: (84, 46, 40),
                                4: (112, 56, 42), 5: (78, 40, 44), 6: (52, 30, 34),
                                7: (104, 52, 42), 8: (240, 168, 118)}),
    "guang-suixing": dict(armor=(230, 242, 252), armor2=(184, 204, 226), line=(60, 80, 108),
                          eye=(140, 240, 250), core=(112, 220, 236), accent=(150, 232, 244),
                          metal=(140, 162, 190), crest="sweep", wing=(132, 212, 240),
                          disc={1: (22, 32, 44), 2: (28, 48, 66), 3: (32, 66, 84),
                                4: (40, 62, 96), 5: (26, 74, 82), 6: (24, 42, 62),
                                7: (34, 66, 98), 8: (170, 232, 246)}),
    "guang-xingguang": dict(armor=(254, 250, 236), armor2=(226, 216, 190), line=(96, 88, 68),
                            eye=(255, 236, 150), core=(255, 228, 132), accent=(255, 242, 180),
                            metal=(198, 186, 152), crest="halo", wing=(255, 236, 160),
                            disc={1: (30, 28, 20), 2: (52, 48, 30), 3: (74, 68, 38),
                                  4: (98, 84, 42), 5: (66, 58, 34), 6: (44, 40, 26),
                                  7: (88, 78, 42), 8: (252, 238, 172)}),
    "guang-jixie": dict(armor=(190, 202, 214), armor2=(136, 150, 168), line=(44, 54, 68),
                        eye=(255, 138, 60), core=(250, 146, 60), accent=(226, 158, 86),
                        metal=(110, 122, 138), crest="blade", wing=(92, 118, 148),
                        disc={1: (22, 26, 32), 2: (34, 42, 50), 3: (44, 56, 66),
                              4: (56, 66, 78), 5: (40, 50, 62), 6: (30, 36, 46),
                              7: (50, 60, 72), 8: (196, 218, 236)}),
    "guang-liangzi": dict(armor=(236, 230, 252), armor2=(188, 178, 226), line=(68, 58, 100),
                          eye=(206, 170, 255), core=(176, 128, 255), accent=(214, 178, 255),
                          metal=(150, 138, 190), crest="ring", wing=(170, 138, 240),
                          disc={1: (28, 24, 44), 2: (42, 34, 66), 3: (54, 44, 88),
                                4: (66, 48, 104), 5: (48, 38, 78), 6: (34, 28, 58),
                                7: (60, 48, 94), 8: (206, 186, 250)}),
}




def bevel_edge(d, pts, light=(255, 255, 255), dark=None, width=3):
    """倒角高光：沿多边形左上边画亮线、右下边画暗线 —— 64px 下也能读出金属感"""
    n = len(pts)
    for i in range(n):
        x0, y0 = pts[i]
        x1, y1 = pts[(i + 1) % n]
        going_down = (y1 - y0) > 0
        if not going_down:
            d.line([(x0, y0), (x1, y1)], fill=light, width=width)
        elif dark is not None:
            d.line([(x0, y0), (x1, y1)], fill=dark, width=width)


def rivets(d, pts, color, n=3, r=3):
    """沿多边形某条边打铆钉"""
    for i in range(len(pts) - 1):
        (x0, y0), (x1, y1) = pts[i], pts[i + 1]
        for k in range(n):
            t = (k + 1) / (n + 1)
            d.ellipse([x0 + (x1 - x0) * t - r, y0 + (y1 - y0) * t - r,
                       x0 + (x1 - x0) * t + r, y0 + (y1 - y0) * t + r], fill=color)


def hazard_stripes(img, x0, y0, x1, y1, c1, c2, step=9):
    """黄黑警示条（硬核机甲常见标识）"""
    lay = Image.new("RGBA", (S, S), (0, 0, 0, 0))
    d = ImageDraw.Draw(lay)
    w = x1 - x0
    k = -int((y1 - y0))
    while k < w + (y1 - y0):
        d.line([(x0 + k, y0), (x0 + k + (y1 - y0), y1)], fill=c1, width=step)
        k += step * 2
    mask = Image.new("L", (S, S), 0)
    ImageDraw.Draw(mask).rectangle([x0, y0, x1, y1], fill=255)
    lay.putalpha(Image.composite(lay.split()[3], Image.new("L", (S, S), 0), mask))
    img.alpha_composite(lay)


def shoulder_cannon(img, cx, cy, s, pal, big=0):
    """肩炮：底座 + 炮管 + 炮口，朝外侧上方（限制在画布内）"""
    d = ImageDraw.Draw(img)
    w = int((16 + big * 6) * s)
    hgt = int((22 + big * 10) * s)
    base = [(cx - w, cy), (cx + w, cy), (cx + int(w * 0.8), cy - hgt), (cx - int(w * 0.8), cy - hgt)]
    img.alpha_composite(paint(poly_mask(S, S, base), pal['metal'], pal['armor2'], pal['line'], 4))
    d = ImageDraw.Draw(img)
    bevel_edge(d, base, (255, 255, 255, 220), pal['line'], 3)
    bw = int((7 + big * 2) * s)
    bx = cx
    by = cy - hgt
    d.rounded_rectangle([bx - bw, by - int((18 + big * 10) * s), bx + bw, by], radius=4,
                        fill=pal['armor2'], outline=pal['line'], width=3)
    d.rectangle([bx - int(bw * 0.7), by - int((22 + big * 12) * s), bx + int(bw * 0.7), by - int((18 + big * 10) * s)],
                fill=pal['core'], outline=pal['line'], width=2)


def arm_blade(img, cx, cy, s, pal, side=1):
    """臂刃：从护腕伸出的棱角长刃"""
    d = ImageDraw.Draw(img)
    pts = [(cx, cy), (cx + side * int(58 * s), cy - int(26 * s)),
           (cx + side * int(86 * s), cy - int(8 * s)), (cx + side * int(52 * s), cy + int(12 * s))]
    img.alpha_composite(paint(poly_mask(S, S, pts), pal['armor'], pal['metal'], pal['line'], 4))
    d = ImageDraw.Draw(img)
    bevel_edge(d, pts, (255, 255, 255, 235), pal['line'], 3)
    d.line([(cx + side * int(12 * s), cy - int(2 * s)), (cx + side * int(78 * s), cy - int(14 * s))],
           fill=pal['core'], width=max(2, int(3 * s)))


def mech_head(img, cx, cy, r, pal, crest="fin", halo=0, crown=0):
    """棱角头盔：方下巴 + 单条面罩光带 + 天线鳍 + 侧散热口"""
    d = ImageDraw.Draw(img)
    # 头盔主体（八边形，比圆更有机械感）
    pts = [(cx - int(r * 0.86), cy - int(r * 0.34)), (cx - int(r * 0.52), cy - int(r * 0.86)),
           (cx + int(r * 0.52), cy - int(r * 0.86)), (cx + int(r * 0.86), cy - int(r * 0.34)),
           (cx + int(r * 0.72), cy + int(r * 0.62)), (cx, cy + int(r * 0.94)),
           (cx - int(r * 0.72), cy + int(r * 0.62))]
    img.alpha_composite(paint(poly_mask(S, S, pts), pal['armor'], pal['armor2'], pal['line'], 6))
    d = ImageDraw.Draw(img)
    # 面罩（深色内凹 + 发光眼）
    vpts = [(cx - int(r * 0.66), cy - int(r * 0.20)), (cx + int(r * 0.66), cy - int(r * 0.20)),
            (cx + int(r * 0.54), cy + int(r * 0.30)), (cx - int(r * 0.54), cy + int(r * 0.30))]
    img.alpha_composite(paint(poly_mask(S, S, vpts), (36, 42, 58), (24, 28, 40), pal['line'], 3))
    d = ImageDraw.Draw(img)
    for sx in (-1, 1):
        ex = cx + sx * int(r * 0.30)
        d.polygon([(ex - int(r * 0.20), cy + int(r * 0.02)), (ex + int(r * 0.20), cy - int(r * 0.06)),
                   (ex + int(r * 0.16), cy + int(r * 0.14)), (ex - int(r * 0.16), cy + int(r * 0.18))],
                  fill=pal['eye'], outline=pal['line'], width=2)
    # 下巴护甲 + 散热口
    jaw = [(cx - int(r * 0.40), cy + int(r * 0.34)), (cx + int(r * 0.40), cy + int(r * 0.34)),
           (cx + int(r * 0.26), cy + int(r * 0.66)), (cx - int(r * 0.26), cy + int(r * 0.66))]
    img.alpha_composite(paint(poly_mask(S, S, jaw), pal['metal'], pal['armor2'], pal['line'], 3))
    d = ImageDraw.Draw(img)
    for k in range(3):
        d.line([(cx - int(r * 0.20) + k * int(r * 0.20), cy + int(r * 0.42)),
                (cx - int(r * 0.20) + k * int(r * 0.20), cy + int(r * 0.60))], fill=pal['line'], width=3)
    # 侧散热口
    for sx in (-1, 1):
        for k in range(3):
            x0 = cx + sx * int(r * 0.74)
            y0 = cy - int(r * 0.22) + k * int(r * 0.18)
            d.line([(x0, y0), (x0 + sx * int(r * 0.12), y0 - int(r * 0.06))], fill=pal['line'], width=4)

    top = cy - int(r * 0.86)
    # ---- 六种头冠（机甲感：鳍片/刃/环，不用尖角帽）----
    if crest == "fin":
        d.polygon([(cx - int(r * 0.42), top + int(r * 0.18)), (cx, top - int(r * 0.78)),
                   (cx + int(r * 0.10), top + int(r * 0.02))], fill=pal['accent'], outline=pal['line'], width=3)
    elif crest == "blade":
        for k, off in enumerate((-0.44, 0.0, 0.44)):
            d.polygon([(cx + int(off * r) - int(r * 0.11), top + int(r * 0.12)),
                       (cx + int(off * r) + int(r * 0.16), top - int(r * (0.62 if k == 1 else 0.40))),
                       (cx + int(off * r) + int(r * 0.20), top + int(r * 0.12))],
                      fill=pal['accent'], outline=pal['line'], width=3)
    elif crest == "sweep":
        d.polygon([(cx - int(r * 0.86), top + int(r * 0.44)), (cx + int(r * 0.42), top - int(r * 0.30)),
                   (cx + int(r * 0.30), top + int(r * 0.08)), (cx - int(r * 0.60), top + int(r * 0.60))],
                  fill=pal['accent'], outline=pal['line'], width=3)
    elif crest == "halo":
        rr = int(r * 0.52)
        d.ellipse([cx - rr, top - int(r * 0.34), cx + rr, top + int(r * 0.06)],
                  outline=pal['accent'], width=int(r * 0.14))
    elif crest == "ring":
        rr = int(r * 0.34)
        d.ellipse([cx - rr, top - int(r * 0.80), cx + rr, top - int(r * 0.10)],
                  outline=pal['accent'], width=int(r * 0.13))
    elif crest == "tri":
        d.polygon([(cx - int(r * 0.50), top + int(r * 0.20)), (cx, top - int(r * 0.66)),
                   (cx + int(r * 0.50), top + int(r * 0.20))], fill=pal['accent'], outline=pal['line'], width=3)
    if crown:
        for k in range(3):
            px = cx - int(r * 0.46) + k * int(r * 0.46)
            d.polygon([(px - int(r * 0.12), top - int(r * 0.10)), (px, top - int(r * 0.46)),
                       (px + int(r * 0.12), top - int(r * 0.10))],
                      fill=pal['accent'], outline=pal['line'], width=2)
    if halo:
        rr = int(r * 1.02)
        d.ellipse([cx - rr, top - int(r * 0.20) - int(rr * 0.18), cx + rr, top - int(r * 0.20) + int(rr * 0.18)],
                  outline=pal['core'], width=5)


def mech_body(img, cx, cy, h, pal, level):
    d = ImageDraw.Draw(img)
    shoulder = int(h * 0.34)
    hip = int(h * 0.24)

    # ---- 背部推进器（lv5+，藏在身后，只在两侧露出口）----
    if level >= 5:
        for sx in (-1, 1):
            px = cx + sx * int(h * 0.30)
            d.rounded_rectangle([px - 14, cy - int(h * 0.16), px + 14, cy + int(h * 0.22)],
                                radius=6, fill=pal['metal'], outline=pal['line'], width=4)
            d.polygon([(px - 10, cy + int(h * 0.22)), (px + 10, cy + int(h * 0.22)),
                       (px + 7, cy + int(h * 0.34)), (px - 7, cy + int(h * 0.34))],
                      fill=pal['line'])
            if level >= 7:  # 推进火焰
                d.polygon([(px - 8, cy + int(h * 0.34)), (px + 8, cy + int(h * 0.34)),
                           (px, cy + int(h * 0.52))], fill=pal['core'], outline=pal['line'], width=2)

    # ---- 躯干（上宽下窄的装甲板）----
    tpts = [(cx - shoulder, cy - int(h * 0.12)), (cx + shoulder, cy - int(h * 0.12)),
            (cx + int(hip * 1.1), cy + int(h * 0.44)), (cx - int(hip * 1.1), cy + int(h * 0.44))]
    img.alpha_composite(paint(poly_mask(S, S, tpts), pal['armor'], pal['armor2'], pal['line'], 6))
    d = ImageDraw.Draw(img)
    bevel_edge(d, tpts, (255, 255, 255, 230), pal['line'], 4)
    rivets(d, [(cx - shoulder + 12, cy - int(h * 0.09)), (cx + shoulder - 12, cy - int(h * 0.09)),
               (cx + int(hip * 1.0), cy + int(h * 0.40))], pal['metal'], n=2, r=max(2, int(h * 0.012)))
    # 胸甲分割线 + 腰甲
    d.line([(cx - int(shoulder * 0.72), cy + int(h * 0.10)), (cx + int(shoulder * 0.72), cy + int(h * 0.10))],
           fill=pal['line'], width=3)
    waist = [(cx - int(hip * 1.16), cy + int(h * 0.34)), (cx + int(hip * 1.16), cy + int(h * 0.34)),
             (cx + int(hip * 0.92), cy + int(h * 0.52)), (cx - int(hip * 0.92), cy + int(h * 0.52))]
    img.alpha_composite(paint(poly_mask(S, S, waist), pal['metal'], pal['armor2'], pal['line'], 4))
    d = ImageDraw.Draw(img)

    # ---- 胸口散热格栅（lv4+，硬核细节）----
    if level >= 4:
        for k in range(3):
            yy = cy + int(h * 0.20) + k * int(h * 0.035)
            d.line([(cx + int(shoulder * 0.34), yy), (cx + int(shoulder * 0.86), yy)], fill=pal['line'], width=3)
            d.line([(cx - int(shoulder * 0.86), yy), (cx - int(shoulder * 0.34), yy)], fill=pal['line'], width=3)
        d = ImageDraw.Draw(img)

    # ---- 胸核（六边形能量炉）----
    cr = int(h * 0.13)
    cyy = cy + int(h * 0.02)
    hexpts = [(cx, cyy - cr), (cx + int(cr * 0.87), cyy - int(cr * 0.5)), (cx + int(cr * 0.87), cyy + int(cr * 0.5)),
              (cx, cyy + cr), (cx - int(cr * 0.87), cyy + int(cr * 0.5)), (cx - int(cr * 0.87), cyy - int(cr * 0.5))]
    img.alpha_composite(paint(poly_mask(S, S, hexpts), pal['core'], pal['core'], pal['line'], 4))
    d = ImageDraw.Draw(img)
    d.ellipse([cx - int(cr * 0.42), cyy - int(cr * 0.42), cx + int(cr * 0.42), cyy + int(cr * 0.42)],
              fill=(255, 255, 255), outline=pal['line'], width=2)

    # ---- 肩甲（方形，越高级越大越厚）----
    pad_w = int(h * (0.19 if level < 4 else 0.26))
    pad_h = int(h * (0.15 if level < 4 else 0.21))
    for sx in (-1, 1):
        px = cx + sx * (shoulder + int(pad_w * 0.26))
        py0 = cy - int(h * 0.13)
        # 外层大甲片（切角，硬核感）
        ppts = [(px - pad_w, py0 - pad_h // 2), (px + pad_w, py0 - pad_h // 2),
                (px + int(pad_w * 0.94), py0 + int(pad_h * 0.9)), (px + int(pad_w * 0.52), py0 + pad_h),
                (px - int(pad_w * 0.52), py0 + pad_h), (px - int(pad_w * 0.94), py0 + int(pad_h * 0.9))]
        img.alpha_composite(paint(poly_mask(S, S, ppts), pal['accent'], pal['metal'], pal['line'], 6))
        d = ImageDraw.Draw(img)
        bevel_edge(d, ppts, (255, 255, 255, 235), pal['line'], 4)
        rivets(d, ppts[0:2], pal['line'], n=3, r=max(2, int(h * 0.010)))
        # 内层副甲片
        ip = [(px - int(pad_w * 0.62), py0 + int(pad_h * 0.10)), (px + int(pad_w * 0.62), py0 + int(pad_h * 0.10)),
              (px + int(pad_w * 0.46), py0 + int(pad_h * 0.92)), (px - int(pad_w * 0.46), py0 + int(pad_h * 0.92))]
        img.alpha_composite(paint(poly_mask(S, S, ip), pal['armor'], pal['armor2'], pal['line'], 3))
        d = ImageDraw.Draw(img)
        if level >= 6:
            hazard_stripes(img, int(px - pad_w * 0.66), int(py0 + pad_h * 0.02),
                           int(px + pad_w * 0.66), int(py0 + pad_h * 0.30),
                           pal['accent'], pal['line'], step=max(4, int(h * 0.028)))
            d = ImageDraw.Draw(img)

    # ---- 手臂（两段 + 关节球）----
    for sx in (-1, 1):
        ax = cx + sx * int(shoulder * 1.12)
        upper = [(ax - int(h * 0.075), cy - int(h * 0.04)), (ax + int(h * 0.075), cy - int(h * 0.04)),
                 (ax + int(h * 0.065), cy + int(h * 0.20)), (ax - int(h * 0.065), cy + int(h * 0.20))]
        img.alpha_composite(paint(poly_mask(S, S, upper), pal['armor'], pal['armor2'], pal['line'], 4))
        d = ImageDraw.Draw(img)
        d.ellipse([ax - int(h * 0.055), cy + int(h * 0.18), ax + int(h * 0.055), cy + int(h * 0.30)],
                  fill=pal['metal'], outline=pal['line'], width=3)
        lower = [(ax - int(h * 0.062), cy + int(h * 0.28)), (ax + int(h * 0.062), cy + int(h * 0.28)),
                 (ax + int(h * 0.072), cy + int(h * 0.48)), (ax - int(h * 0.072), cy + int(h * 0.48))]
        img.alpha_composite(paint(poly_mask(S, S, lower), pal['armor'], pal['armor2'], pal['line'], 4))
        d = ImageDraw.Draw(img)
        d.rounded_rectangle([ax - int(h * 0.070), cy + int(h * 0.46), ax + int(h * 0.070), cy + int(h * 0.56)],
                            radius=4, fill=pal['accent'], outline=pal['line'], width=3)

    # ---- 腿（大腿 + 膝甲 + 小腿 + 战靴）----
    for sx in (-1, 1):
        lx = cx + sx * int(hip * 0.62)
        thigh = [(lx - int(h * 0.085), cy + int(h * 0.48)), (lx + int(h * 0.085), cy + int(h * 0.48)),
                 (lx + int(h * 0.078), cy + int(h * 0.66)), (lx - int(h * 0.078), cy + int(h * 0.66))]
        img.alpha_composite(paint(poly_mask(S, S, thigh), pal['armor'], pal['armor2'], pal['line'], 4))
        d = ImageDraw.Draw(img)
        d.ellipse([lx - int(h * 0.070), cy + int(h * 0.62), lx + int(h * 0.070), cy + int(h * 0.74)],
                  fill=pal['metal'], outline=pal['line'], width=3)
        kp = [(lx - int(h * 0.075), cy + int(h * 0.62)), (lx + int(h * 0.075), cy + int(h * 0.62)),
              (lx + int(h * 0.050), cy + int(h * 0.72)), (lx - int(h * 0.050), cy + int(h * 0.72))]
        img.alpha_composite(paint(poly_mask(S, S, kp), pal['accent'], pal['metal'], pal['line'], 3))
        d = ImageDraw.Draw(img)
        shin = [(lx - int(h * 0.075), cy + int(h * 0.72)), (lx + int(h * 0.075), cy + int(h * 0.72)),
                (lx + int(h * 0.082), cy + int(h * 0.88)), (lx - int(h * 0.082), cy + int(h * 0.88))]
        img.alpha_composite(paint(poly_mask(S, S, shin), pal['armor'], pal['armor2'], pal['line'], 4))
        d = ImageDraw.Draw(img)
        boot = [(lx - int(h * 0.095), cy + int(h * 0.86)), (lx + int(h * 0.095), cy + int(h * 0.86)),
                (lx + int(h * 0.105), cy + int(h * 0.97)), (lx - int(h * 0.105), cy + int(h * 0.97))]
        img.alpha_composite(paint(poly_mask(S, S, boot), pal['accent'], pal['metal'], pal['line'], 4))
        d = ImageDraw.Draw(img)

    # ---- 武装（硬核：肩炮 lv5+ / 臂刃 lv7+ / lv8 双炮加大）----
    if level >= 5:
        cw = shoulder + int(h * 0.16)
        big = 1 if level >= 8 else 0
        shoulder_cannon(img, cx + cw, cy - int(h * 0.20), h / 220.0, pal, big=big)
        shoulder_cannon(img, cx - cw, cy - int(h * 0.20), h / 220.0, pal, big=big)
        d = ImageDraw.Draw(img)
    if level >= 7:
        arm_blade(img, cx - int(shoulder * 1.12), cy + int(h * 0.40), h / 220.0, pal, side=-1)
        d = ImageDraw.Draw(img)
    if level >= 8:
        arm_blade(img, cx + int(shoulder * 1.12), cy + int(h * 0.40), h / 220.0, pal, side=1)
        d = ImageDraw.Draw(img)

    # ---- 翼片（机甲推进翼，lv6+；对称、棱角、限制在安全半径）----
    if level >= 6:
        for sx in (-1, 1):
            base_x = cx + sx * int(shoulder * 1.02)
            base_y = cy - int(h * 0.06)
            # 翼尖不许出画布（右边留 16px 余量），按 base_x 动态夹紧
            span = min(int(h * 0.62), 176, 496 - base_x)
            wing = [(base_x, base_y),
                    (base_x + sx * span, base_y - int(h * 0.26)),
                    (base_x + sx * span, base_y - int(h * 0.02)),
                    (base_x + sx * int(span * 0.55), base_y + int(h * 0.14))]
            img.alpha_composite(paint(poly_mask(S, S, wing), pal['wing'], pal['metal'], pal['line'], 5))
            d = ImageDraw.Draw(img)
            # 翼面格栅
            for k in range(3):
                t = 0.28 + k * 0.22
                d.line([(base_x + sx * int(span * t), base_y - int(h * 0.20 * (1 - t * 0.5))),
                        (base_x + sx * int(span * t), base_y + int(h * 0.10))], fill=pal['line'], width=3)
    return img


def render_mech(pid, lv, out):
    pal = MECH_CFG[pid]
    img = Image.new("RGBA", (S, S), (0, 0, 0, 0))
    d = ImageDraw.Draw(img)
    col = pal['disc'][lv]
    solid_disc(img, 256, 256, 194, col, 240)

    # ---- 背景层（先画，绝不压人）：lv6+ 能量环 / lv8 爆发 ----
    if lv >= 6:
        rr = 176
        d.ellipse([256 - rr, 256 - rr, 256 + rr, 256 + rr], outline=pal['accent'], width=4)
    if lv >= 8:
        for k in range(20):
            ang = k * 18
            d.line([(256 + int(198 * math.cos(math.radians(ang))), 256 + int(198 * math.sin(math.radians(ang)))),
                    (256 + int(228 * math.cos(math.radians(ang))), 256 + int(228 * math.sin(math.radians(ang))))],
                   fill=pal['line'], width=8)
        d.ellipse([256 - 232, 256 - 232, 256 + 232, 256 + 232], outline=pal['line'], width=4)

    if lv == 1:
        cap = poly_mask(S, S, [(256 - 44, 300), (256 - 52, 244), (256 - 30, 196), (256 + 30, 196),
                               (256 + 52, 244), (256 + 44, 300), (256 + 26, 328), (256 - 26, 328)])
        img.alpha_composite(paint(cap, pal['armor'], pal['armor2'], pal['line'], 6))
        d = ImageDraw.Draw(img)
        d.rounded_rectangle([256 - 20, 244, 256 + 20, 292], radius=6, fill=pal['core'], outline=pal['line'], width=4)
        for k in range(3):
            d.line([(256 - 34 + k * 34, 210), (256 - 34 + k * 34, 230)], fill=pal['line'], width=3)
        ground_shadow(img, 256, 386, 74, 58)
    elif lv == 2:
        core = [(256, 190), (256 + 58, 250), (256 + 40, 318), (256 - 40, 318), (256 - 58, 250)]
        img.alpha_composite(paint(poly_mask(S, S, core), pal['armor'], pal['armor2'], pal['line'], 6))
        d = ImageDraw.Draw(img)
        d.ellipse([256 - 30, 230, 256 + 30, 290], fill=pal['core'], outline=pal['line'], width=4)
        d.ellipse([256 - 12, 248, 256 + 12, 272], fill=(255, 255, 255))
        d.line([(256, 190), (256, 158)], fill=pal['line'], width=5)
        d.ellipse([256 - 7, 146, 256 + 7, 160], fill=pal['eye'], outline=pal['line'], width=2)
        ground_shadow(img, 256, 372, 78, 56)
    else:
        # 布局同 2.0：从冠尖反推，保证不出画布；h 随等级长
        h = {3: 196, 4: 208, 5: 220, 6: 232, 7: 242, 8: 250}[lv]
        head_r = int(h * 0.29)
        # 机甲身比 2.0 更长（腿到 body_cy+0.97h、冠尖到 body_cy-0.90h）：
        # 令 B 取上下约束的中点，总高≈1.87h ≤ 480，h=250 时上下各留 ~20px。
        body_cy = 254 - int(h * 0.03)
        head_cy = body_cy - int(h * 0.44)
        ground_shadow(img, 256, min(body_cy + int(h * 0.60), 398), int(h * 0.30), 58)
        mech_body(img, 256, body_cy, h, pal, lv)
        mech_head(img, 256, head_cy, head_r, pal,
                  crest=pal['crest'], halo=1 if lv >= 7 else 0, crown=1 if lv >= 8 else 0)
        d = ImageDraw.Draw(img)
        if lv >= 8:
            # 前景只放少量能量点，避开面部区域
            for k in range(8):
                ang = k * 45 + 22
                px = 256 + int(186 * math.cos(math.radians(ang)))
                py = 256 + int(186 * math.sin(math.radians(ang)))
                if py < head_cy + head_r:  # 不压脸
                    continue
                draw_star(d, px, py, 9, (255, 255, 255), pal['line'])
    img.save(out)
    return out




# =============================================================================
# 凤凰 / 獬豸 / 哪吒 —— 2.0 重做（2026-12-05 lead 画质复盘）
# 旧版问题：主体只有画布 1/4、线条细碎看不清、配色发闷。这版统一用"厚描边+大色块+撑满画面"，
# 与机甲/蛋仔/萌兽站在同一画质线上。
# =============================================================================

def _disc(img, lv, cols):
    solid_disc(img, 256, 256, 186, cols[lv], 240)


def _big_head(img, cx, cy, r, top, bot, line, ow=6, eyes=True, blush=True):
    head = circle_mask(S, S, cx, cy, r)
    img.alpha_composite(paint(head, top, bot, line, ow))
    d = ImageDraw.Draw(img)
    if eyes:
        for sx in (-1, 1):
            ex = cx + sx * int(r * 0.36)
            d.ellipse([ex - int(r * 0.20), cy - int(r * 0.24), ex + int(r * 0.20), cy + int(r * 0.16)], fill=(40, 34, 48))
            d.ellipse([ex - int(r * 0.13), cy - int(r * 0.18), ex - int(r * 0.02), cy - int(r * 0.06)], fill=(255, 255, 255))
    if blush:
        for sx in (-1, 1):
            bl = ellipse_mask(S, S, cx + sx * int(r * 0.66), cy + int(r * 0.26), int(r * 0.20), int(r * 0.13))
            img.alpha_composite(paint(bl, (255, 150, 160), (250, 128, 145), None, 0))
    d = ImageDraw.Draw(img)
    d.arc([cx - int(r * 0.18), cy + int(r * 0.06), cx + int(r * 0.18), cy + int(r * 0.40)],
          start=15, end=165, fill=line, width=3)
    return img


def render_fenghuang2(lv, out):
    """凤凰：圆身大鸟 + 三层翼 + 三根尾羽 + 羽冠，逐级加羽/加金"""
    PAL = dict(body=(255, 168, 86), body2=(238, 116, 62), line=(150, 64, 42),
               plume=(255, 206, 120), gold=(255, 214, 110), flame=(255, 120, 60),
               disc={1: (44, 30, 34), 2: (96, 52, 44), 3: (128, 68, 46), 4: (150, 88, 50),
                     5: (120, 60, 56), 6: (86, 44, 50), 7: (140, 74, 50), 8: (250, 210, 140)})
    img = Image.new("RGBA", (S, S), (0, 0, 0, 0))
    d = ImageDraw.Draw(img)
    _disc(img, lv, PAL['disc'])

    if lv == 1:  # 蛋
        egg = ellipse_mask(S, S, 256, 262, 84, 104)
        img.alpha_composite(paint(egg, PAL['body'], PAL['body2'], PAL['line'], 6))
        d = ImageDraw.Draw(img)
        for k in range(4):
            d.arc([196, 208 + k * 30, 316, 250 + k * 30], start=200, end=340, fill=PAL['plume'], width=7)
        draw_star(d, 256, 186, 13, PAL['gold'], PAL['line'])
        ground_shadow(img, 256, 356, 78, 54)
    elif lv == 2:  # 雏鸟探头
        _big_head(img, 256, 226, 62, PAL['plume'], PAL['body'], PAL['line'], 6)
        body = ellipse_mask(S, S, 256, 320, 74, 62)
        img.alpha_composite(paint(body, PAL['body'], PAL['body2'], PAL['line'], 6))
        d = ImageDraw.Draw(img)
        d.polygon([(256 - 10, 232), (256 + 14, 240), (256 - 10, 250)], fill=PAL['gold'], outline=PAL['line'])
        for sx in (-1, 1):
            d.polygon([(256 + sx * 26, 176), (256 + sx * 40, 140), (256 + sx * 50, 178)],
                      fill=PAL['plume'], outline=PAL['line'])
        ground_shadow(img, 256, 360, 78, 52)
    else:
        # 用绝对尺寸（不乘 h）：旧版按 h 比例算，实测主体只占画面 9%，看着像贴纸。
        f = {3: 0.74, 4: 0.82, 5: 0.90, 6: 0.98, 7: 1.06, 8: 1.14}[lv]
        cx = 256
        head_r = int(78 * f)
        body_rx = int(96 * f)
        body_ry = int(88 * f)
        head_cy = int(196 + (1 - f) * 60)
        body_cy = head_cy + head_r + int(body_ry * 0.42)

        # 尾羽（身后）
        n_plume = {3: 3, 4: 3, 5: 5, 6: 5, 7: 7, 8: 9}[lv]
        for i in range(n_plume):
            t = (i - (n_plume - 1) / 2) / max(1, (n_plume - 1) / 2)
            ex = cx + int(t * 96 * f)
            ey = body_cy + int(body_ry * 1.35) - int(abs(t) * 26 * f)
            pts = [(cx - int(16 * f), body_cy + int(body_ry * 0.55)),
                   (cx + int(16 * f), body_cy + int(body_ry * 0.55)),
                   (ex + int(22 * f), ey + int(10 * f)),
                   (ex, ey - int(30 * f)),
                   (ex - int(22 * f), ey + int(10 * f))]
            img.alpha_composite(paint(poly_mask(S, S, pts), PAL['plume'], PAL['body2'], PAL['line'], 5))
            d = ImageDraw.Draw(img)
            d.line([(cx, body_cy + int(body_ry * 0.5)), (ex, ey)], fill=PAL['line'], width=3)

        # 翅膀（lv3 起一对，lv7 起双层）
        layers = 1 if lv < 7 else 2
        for k in range(layers):
            spread = 0.86 + k * 0.30
            for side in (-1, 1):
                tip_x = cx + side * min(int(200 * spread), 208)
                wpts = [(cx + side * int(30 * f), body_cy - int(body_ry * 0.45)),
                        (tip_x, body_cy - int(body_ry * (1.75 + k * 0.35))),
                        (cx + side * int(170 * spread), body_cy + int(body_ry * 0.30)),
                        (cx + side * int(34 * f), body_cy + int(body_ry * 0.35))]
                img.alpha_composite(paint(poly_mask(S, S, wpts), PAL['plume'], PAL['body'], PAL['line'], 5))
                d = ImageDraw.Draw(img)
                for t in (0.35, 0.62, 0.86):
                    x0 = cx + side * int(30 * f) + int((tip_x - cx - side * int(30 * f)) * t)
                    y0 = body_cy - int(body_ry * (0.45 + 1.2 * t))
                    d.line([(x0, y0), (x0, y0 + int(body_ry * 0.55))], fill=PAL['line'], width=3)

        # 身体
        body = ellipse_mask(S, S, cx, body_cy, body_rx, body_ry)
        img.alpha_composite(paint(body, PAL['body'], PAL['body2'], PAL['line'], 6))
        belly = ellipse_mask(S, S, cx, body_cy + int(body_ry * 0.28), int(body_rx * 0.58), int(body_ry * 0.55))
        img.alpha_composite(paint(belly, (255, 240, 220), (255, 228, 200), PAL['line'], 3))

        # 头
        _big_head(img, cx, head_cy, head_r, PAL['plume'], PAL['body'], PAL['line'], 6)
        d = ImageDraw.Draw(img)
        d.polygon([(cx - int(head_r * 0.14), head_cy + int(head_r * 0.06)),
                   (cx + int(head_r * 0.40), head_cy + int(head_r * 0.22)),
                   (cx - int(head_r * 0.14), head_cy + int(head_r * 0.34))],
                  fill=PAL['gold'], outline=PAL['line'], width=3)
        # 羽冠
        n_crest = 3 if lv < 6 else 5
        for i in range(n_crest):
            off = (i - (n_crest - 1) / 2) * 20
            d.polygon([(cx + int(off) - 9, head_cy - int(head_r * 0.72)),
                       (cx + int(off), head_cy - int(head_r * 1.28)),
                       (cx + int(off) + 9, head_cy - int(head_r * 0.72))],
                      fill=PAL['gold'], outline=PAL['line'], width=3)
        if lv >= 6:
            rr = int(body_ry * 1.55)
            d.ellipse([cx - rr, body_cy - rr, cx + rr, body_cy + rr], outline=PAL['gold'], width=5)
        if lv >= 7:
            for k in range(8):
                ang = k * 45 + 22
                draw_star(d, cx + int(min(body_ry * 1.85, 200) * math.cos(math.radians(ang))),
                          body_cy + int(min(body_ry * 1.85, 200) * math.sin(math.radians(ang))), 8, PAL['gold'], PAL['line'])
        if lv >= 8:
            for k in range(12):
                ang = k * 30
                c0 = math.cos(math.radians(ang)); s0 = math.sin(math.radians(ang))
                x1 = cx + int(min(body_ry * 2.0, 206) * c0); y1 = body_cy + int(min(body_ry * 2.0, 206) * s0)
                x2 = cx + int(min(body_ry * 2.3, 232) * c0); y2 = body_cy + int(min(body_ry * 2.3, 232) * s0)
                if 8 < x1 < 504 and 8 < x2 < 504 and 8 < y1 < 504 and 8 < y2 < 504:
                    d.line([(x1, y1), (x2, y2)], fill=PAL['line'], width=7)
        ground_shadow(img, 256, min(body_cy + int(body_ry * 1.05), 378), int(body_rx * 0.62), 56)
    img.save(out)
    return out


def render_xiezhi2(lv, out):
    """獬豸：白色独角法兽，角/鬃毛/法袍/法槌逐级登场"""
    PAL = dict(body=(252, 250, 246), body2=(226, 220, 232), line=(96, 88, 116),
               horn=(255, 214, 110), mane=(214, 200, 240), robe=(186, 92, 108),
               gold=(255, 208, 104),
               disc={1: (46, 42, 66), 2: (92, 74, 108), 3: (108, 96, 140), 4: (128, 104, 120),
                     5: (96, 88, 132), 6: (74, 66, 108), 7: (116, 96, 136), 8: (250, 238, 190)})
    img = Image.new("RGBA", (S, S), (0, 0, 0, 0))
    d = ImageDraw.Draw(img)
    _disc(img, lv, PAL['disc'])

    if lv == 1:
        egg = ellipse_mask(S, S, 256, 262, 82, 104)
        img.alpha_composite(paint(egg, PAL['body'], PAL['body2'], PAL['line'], 6))
        d = ImageDraw.Draw(img)
        draw_star(d, 256, 232, 18, PAL['gold'], PAL['line'])
        for k in range(3):
            d.arc([204, 270 + k * 22, 308, 300 + k * 22], start=200, end=340, fill=PAL['mane'], width=6)
        ground_shadow(img, 256, 386, 90, 58)
    elif lv == 2:
        body = ellipse_mask(S, S, 256, 310, 78, 70)
        img.alpha_composite(paint(body, PAL['body'], PAL['body2'], PAL['line'], 6))
        _big_head(img, 256, 222, 66, PAL['body'], PAL['body2'], PAL['line'], 6)
        d = ImageDraw.Draw(img)
        d.polygon([(256 - 10, 168), (256 + 2, 128), (256 + 12, 170)], fill=PAL['horn'], outline=PAL['line'], width=3)
        ground_shadow(img, 256, 392, 92, 56)
    else:
        h = {3: 204, 4: 220, 5: 236, 6: 248, 7: 258, 8: 268}[lv]
        cx, cy = 256, 250 - int(h * 0.14)
        # 鬃毛（身后）
        if lv >= 4:
            n = 6 if lv < 7 else 9
            for i in range(n):
                ang = -170 + i * (160 / max(1, n - 1))
                mx = cx + int(h * 0.34 * math.cos(math.radians(ang)))
                my = cy + int(h * 0.10) + int(h * 0.30 * math.sin(math.radians(ang)))
                mm = poly_mask(S, S, _rot_ellipse_pts(mx, my, int(h * 0.13), int(h * 0.07), ang + 90))
                img.alpha_composite(paint(mm, PAL['mane'], PAL['body2'], PAL['line'], 4))
            d = ImageDraw.Draw(img)
        # 身体
        body = ellipse_mask(S, S, cx, cy + int(h * 0.26), int(h * 0.28), int(h * 0.30))
        img.alpha_composite(paint(body, PAL['body'], PAL['body2'], PAL['line'], 6))
        # 法袍（lv5+）
        if lv >= 5:
            robe = [(cx - int(h * 0.30), cy + int(h * 0.16)), (cx + int(h * 0.30), cy + int(h * 0.16)),
                    (cx + int(h * 0.34), cy + int(h * 0.56)), (cx - int(h * 0.34), cy + int(h * 0.56))]
            img.alpha_composite(paint(poly_mask(S, S, robe), PAL['robe'], (150, 60, 78), PAL['line'], 5))
            d = ImageDraw.Draw(img)
            d.line([(cx, cy + int(h * 0.18)), (cx, cy + int(h * 0.54))], fill=PAL['gold'], width=5)
        # 腿
        for sx in (-1, 1):
            leg = ellipse_mask(S, S, cx + sx * int(h * 0.12), cy + int(h * 0.50), int(h * 0.08), int(h * 0.14))
            img.alpha_composite(paint(leg, PAL['body'], PAL['body2'], PAL['line'], 4))
        # 头
        _big_head(img, cx, cy - int(h * 0.14), int(h * 0.24), PAL['body'], PAL['body2'], PAL['line'], 6)
        d = ImageDraw.Draw(img)
        # 独角
        horn_h = int(h * (0.24 + 0.025 * lv))
        d.polygon([(cx - 16, cy - int(h * 0.33)), (cx + 2, cy - int(h * 0.33) - horn_h), (cx + 20, cy - int(h * 0.31))],
                  fill=PAL['horn'], outline=PAL['line'], width=5)
        d.line([(cx + 2, cy - int(h * 0.36)), (cx + 2, cy - int(h * 0.33) - horn_h + 8)], fill=(255, 245, 210), width=4)
        # 法槌（lv5+）
        if lv >= 5:
            gx, gy = cx + int(h * 0.46), cy + int(h * 0.02)
            d.line([(gx, gy), (gx, gy + int(h * 0.26))], fill=PAL['line'], width=max(4, int(h * 0.03)))
            d.rounded_rectangle([gx - int(h * 0.09), gy - int(h * 0.07), gx + int(h * 0.09), gy + int(h * 0.05)],
                                radius=4, fill=PAL['gold'], outline=PAL['line'], width=4)
        # 金冠（lv8）
        if lv >= 8:
            d.polygon([(cx - int(h * 0.20), cy - int(h * 0.34)), (cx - int(h * 0.12), cy - int(h * 0.48)),
                       (cx, cy - int(h * 0.36)), (cx + int(h * 0.12), cy - int(h * 0.48)),
                       (cx + int(h * 0.20), cy - int(h * 0.34))], fill=PAL['gold'], outline=PAL['line'], width=3)
        if lv >= 6:
            rr = int(h * 0.60)
            d.ellipse([cx - rr, cy - rr, cx + rr, cy + rr], outline=PAL['gold'], width=5)
        ground_shadow(img, 256, min(cy + int(h * 0.60), 470), int(h * 0.26), 58)
    img.save(out)
    return out


def render_nezha2(lv, out):
    """哪吒：双丸子头 + 红绫 + 风火轮，逐级加甲/加火"""
    PAL = dict(skin=(255, 226, 204), skin2=(248, 206, 186), line=(120, 62, 58),
               red=(226, 74, 74), red2=(188, 48, 52), gold=(255, 206, 104),
               fire=(255, 150, 60), wheel=(255, 190, 90),
               disc={1: (52, 34, 36), 2: (96, 50, 44), 3: (120, 62, 50), 4: (140, 74, 56),
                     5: (110, 54, 52), 6: (84, 42, 44), 7: (146, 86, 58), 8: (252, 214, 140)})
    img = Image.new("RGBA", (S, S), (0, 0, 0, 0))
    d = ImageDraw.Draw(img)
    _disc(img, lv, PAL['disc'])

    if lv == 1:
        egg = ellipse_mask(S, S, 256, 262, 86, 102)
        img.alpha_composite(paint(egg, (255, 210, 150), (240, 150, 90), PAL['line'], 6))
        d = ImageDraw.Draw(img)
        d.ellipse([256 - 26, 262 - 26, 256 + 26, 262 + 26], fill=PAL['red'], outline=PAL['line'], width=4)
        for k in range(4):
            ang = k * 90 + 45
            d.line([(256, 262), (256 + int(52 * math.cos(math.radians(ang))), 262 + int(52 * math.sin(math.radians(ang))))],
                   fill=PAL['gold'], width=6)
        ground_shadow(img, 256, 384, 90, 58)
    elif lv == 2:
        body = ellipse_mask(S, S, 256, 314, 72, 62)
        img.alpha_composite(paint(body, PAL['red'], PAL['red2'], PAL['line'], 6))
        _big_head(img, 256, 230, 64, PAL['skin'], PAL['skin2'], PAL['line'], 6)
        d = ImageDraw.Draw(img)
        for sx in (-1, 1):
            d.ellipse([256 + sx * 52 - 22, 176, 256 + sx * 52 + 22, 220], fill=PAL['red2'], outline=PAL['line'], width=3)
        ground_shadow(img, 256, 392, 90, 56)
    else:
        h = {3: 206, 4: 220, 5: 234, 6: 246, 7: 256, 8: 266}[lv]
        cx = 256
        top_y = 250 - int(h * 0.46)
        # 风火轮（脚下，lv3+）
        wheel_r = int(h * 0.15)
        wy = top_y + int(h * 0.86)
        for sx in (-1, 1):
            wx = cx + sx * int(h * 0.20)
            d.ellipse([wx - wheel_r, wy - wheel_r, wx + wheel_r, wy + wheel_r], fill=PAL['wheel'], outline=PAL['line'], width=5)
            for k in range(4):
                ang = k * 90 + (18 if lv >= 5 else 0)
                d.line([(wx + int(wheel_r * 0.9 * math.cos(math.radians(ang))), wy + int(wheel_r * 0.9 * math.sin(math.radians(ang)))),
                        (wx - int(wheel_r * 0.9 * math.cos(math.radians(ang))), wy - int(wheel_r * 0.9 * math.sin(math.radians(ang))))],
                       fill=PAL['line'], width=4)
            if lv >= 5:  # 火苗
                for k in range(3):
                    fx = wx + (k - 1) * int(wheel_r * 0.6)
                    d.polygon([(fx - 7, wy + wheel_r), (fx, wy + wheel_r + int(h * 0.10)), (fx + 7, wy + wheel_r)],
                              fill=PAL['fire'], outline=PAL['line'], width=2)
        # 身体（红色肚兜）
        body = [(cx - int(h * 0.20), top_y + int(h * 0.34)), (cx + int(h * 0.20), top_y + int(h * 0.34)),
                (cx + int(h * 0.24), top_y + int(h * 0.76)), (cx - int(h * 0.24), top_y + int(h * 0.76))]
        img.alpha_composite(paint(poly_mask(S, S, body), PAL['red'], PAL['red2'], PAL['line'], 5))
        # 腿/手臂
        d = ImageDraw.Draw(img)
        for sx in (-1, 1):
            d.line([(cx + sx * int(h * 0.10), top_y + int(h * 0.74)), (cx + sx * int(h * 0.12), top_y + int(h * 0.84))],
                   fill=PAL['skin2'], width=max(6, int(h * 0.06)))
            d.line([(cx + sx * int(h * 0.20), top_y + int(h * 0.42)), (cx + sx * int(h * 0.30), top_y + int(h * 0.60))],
                   fill=PAL['skin2'], width=max(6, int(h * 0.055)))
        # 头
        _big_head(img, cx, top_y + int(h * 0.18), int(h * 0.20), PAL['skin'], PAL['skin2'], PAL['line'], 6)
        d = ImageDraw.Draw(img)
        # 双丸子
        for sx in (-1, 1):
            bx = cx + sx * int(h * 0.16)
            by = top_y + int(h * 0.02)
            br = int(h * 0.075)
            d.ellipse([bx - br, by - br, bx + br, by + br], fill=PAL['red2'], outline=PAL['line'], width=4)
        # 混天绫（lv4+，飘带）
        if lv >= 4:
            for k in range(2):
                y0 = top_y + int(h * (0.36 + k * 0.10))
                d.line([(cx - int(h * 0.26), y0), (cx - int(h * 0.52), y0 + int(h * 0.16)),
                        (cx - int(h * 0.40), y0 + int(h * 0.34))], fill=PAL['red'], width=max(6, int(h * 0.05)), joint="curve")
                d.line([(cx + int(h * 0.26), y0), (cx + int(h * 0.52), y0 + int(h * 0.16)),
                        (cx + int(h * 0.40), y0 + int(h * 0.34))], fill=PAL['red'], width=max(6, int(h * 0.05)), joint="curve")
        # 火尖枪（lv6+）
        if lv >= 6:
            sx0 = cx + int(h * 0.38)
            d.line([(sx0, top_y + int(h * 0.10)), (sx0 + int(h * 0.06), top_y + int(h * 0.92))], fill=PAL['gold'], width=6)
            d.polygon([(sx0 - 10, top_y + int(h * 0.12)), (sx0 + int(h * 0.03), top_y - int(h * 0.04)),
                       (sx0 + 16, top_y + int(h * 0.12))], fill=PAL['fire'], outline=PAL['line'], width=3)
        # 金甲（lv7+）
        if lv >= 7:
            d.rounded_rectangle([cx - int(h * 0.22), top_y + int(h * 0.40), cx + int(h * 0.22), top_y + int(h * 0.56)],
                                radius=6, fill=PAL['gold'], outline=PAL['line'], width=4)
        # 三头身光环（lv8）
        if lv >= 8:
            rr = int(h * 0.54)
            d.ellipse([cx - rr, top_y + int(h * 0.18) - rr, cx + rr, top_y + int(h * 0.18) + rr],
                      outline=PAL['gold'], width=6)
            for k in range(8):
                ang = k * 45
                d.line([(cx + int((rr + 8) * math.cos(math.radians(ang))), top_y + int(h * 0.18) + int((rr + 8) * math.sin(math.radians(ang)))),
                        (cx + int((rr + 26) * math.cos(math.radians(ang))), top_y + int(h * 0.18) + int((rr + 26) * math.sin(math.radians(ang))))],
                       fill=PAL['fire'], width=6)
        ground_shadow(img, 256, min(wy + int(h * 0.18), 486), int(h * 0.26), 58)
    img.save(out)
    return out


RENDERERS = {"fenghuang": render_fenghuang2, "xiezhi": render_xiezhi2, "nezha": render_nezha2, "guang-chaohao": lambda lv, out: render_mech("guang-chaohao", lv, out), "guang-huoxing": lambda lv, out: render_mech("guang-huoxing", lv, out), "guang-suixing": lambda lv, out: render_mech("guang-suixing", lv, out), "guang-xingguang": lambda lv, out: render_mech("guang-xingguang", lv, out), "guang-jixie": lambda lv, out: render_mech("guang-jixie", lv, out), "guang-liangzi": lambda lv, out: render_mech("guang-liangzi", lv, out), "long-sanjiao": lambda lv, out: render_dino("long-sanjiao", lv, out), "long-yanchi": lambda lv, out: render_dino("long-yanchi", lv, out), "huaxianzi": lambda lv, out: render_xian("huaxianzi", lv, out), "jiguang": lambda lv, out: render_xian("jiguang", lv, out), "jiuweihu": render_jiuweihu,
            "dazi-huoshan": lambda lv, out: render_dazi("dazi-huoshan", lv, out), "dazi-cainbow": lambda lv, out: render_dazi("dazi-cainbow", lv, out), "dazi-xingxing": lambda lv, out: render_dazi("dazi-xingxing", lv, out), "dazi-yaotang": lambda lv, out: render_dazi("dazi-yaotang", lv, out)}


def main():
    args = [a for a in sys.argv[1:] if not a.startswith("--")]
    dry = "--dry" in sys.argv
    ids = args if args else list(RENDERERS)
    for pid in ids:
        fn = RENDERERS[pid]
        outdir = f"/tmp/fine_{pid}" if dry else os.path.join(PUB, pid)
        os.makedirs(outdir, exist_ok=True)
        for lv in range(1, 9):
            fn(lv, os.path.join(outdir, f"lv{lv}.png"))
        print(f"[ok] {pid} 8 stages -> {outdir}")


if __name__ == "__main__":
    main()
