#!/usr/bin/env python3
"""render_chibi.py — 占位 chibi 渲染器（PIL，统一风格，透明底 512×512）。

先支持蛋仔星球（默认系列）：圆滚滚蛋形角色，颜色/装扮区分。
每阶段体型递增 + 装饰升级（围巾→星发夹→船长帽→悬浮光环→光芒冠冕），
对应 catalog stageNames 叙事。后续系列在此文件内扩展 draw_xxx。

用法:
  python3 render_chibi.py            # 渲染 batch1 全部（蛋仔星球 8 只 × 8 阶段）
  python3 render_chibi.py dazi-mochi # 只渲染指定 id
"""
import os
import random
import sys
import math
from PIL import Image, ImageDraw, ImageFilter

HERE = os.path.dirname(os.path.abspath(__file__))
IMG_ROOT = os.path.abspath(os.path.join(HERE, "..", "..", "assets", "pets", "images"))
S = 512
CX, CY = 256, 288  # 角色中心

# 蛋仔星球角色配色: id -> (body, outline, belly, deco 主题色)
EGG_PETS = {
    "dazi-mochi":     dict(body="#FFC9D4", out="#D97C93", belly="#FFEAF0", theme="#FF8FB1", name="软软"),
    "dazi-bingfeng":  dict(body="#BFE3F2", out="#6FA8C7", belly="#E8F7FD", theme="#5BC8F5", name="冰冰"),
    "dazi-huoshan":   dict(body="#FFB56B", out="#D97B2E", belly="#FFE3C2", theme="#FF7043", name="火火"),
    "dazi-cainbow":   dict(body="#F8BBD0", out="#C48B9F", belly="#FFF3E0", theme="#7E57C2", name="彩虹"),
    "dazi-xingxing":  dict(body="#7986CB", out="#4A56A5", belly="#C5CAE9", theme="#FFD54F", name="星星"),
    "dazi-qingji":    dict(body="#B9E4C7", out="#6FAF84", belly="#E8F8EE", theme="#4CAF50", name="薄荷"),
    "dazi-ningmeng":  dict(body="#FFF08A", out="#D4BC4A", belly="#FFFBE0", theme="#FBC02D", name="柠檬"),
    "dazi-paopao":    dict(body="#F4B9E8", out="#C58BC0", belly="#FDE7F7", theme="#FF6FB5", name="泡泡"),
    "dazi-yaotang":   dict(body="#FF9E9E", out="#D96B6B", belly="#FFD9D9", theme="#E53935", name="莓莓"),
    "dazi-haishen":   dict(body="#82C4E8", out="#4E8FB5", belly="#D6EEFA", theme="#29B6F6", name="海洋"),
    "dazi-jinxing":   dict(body="#FFE082", out="#C9A227", belly="#FFF8DC", theme="#FFC107", name="金星"),
    "dazi-yinyue":    dict(body="#CE93D8", out="#9C6BAE", belly="#F3E5F5", theme="#8E24AA", name="音符"),
}
BATCH1 = ["dazi-mochi", "dazi-bingfeng", "dazi-huoshan", "dazi-cainbow",
          "dazi-xingxing", "dazi-qingji", "dazi-ningmeng", "dazi-paopao"]


def shadow(d, w=90, a=34):
    d.ellipse([CX-w, 452-w//6, CX+w, 452+w//6], fill=(80, 60, 40, a))


def egg_body(d, scale, C, w=98, h=122):
    """蛋形身体 + 肚皮 + 脚。"""
    cx, cy = CX, CY - 10*scale
    # 脚（小短蹄）
    for fx in (-1, 1):
        d.ellipse([cx+fx*w*0.45-16, cy+h*0.78-10, cx+fx*w*0.45+16, cy+h*0.78+18],
                  fill=C["out"], outline=None)
    # 蛋身
    d.ellipse([cx-w, cy-h, cx+w, cy+h], fill=C["body"], outline=C["out"], width=max(4, int(6*scale)))
    # 肚皮
    bw, bh = w*0.52, h*0.5
    d.ellipse([cx-bw, cy+h*0.08-bh*0.55, cx+bw, cy+h*0.08+bh*0.9], fill=C["belly"])
    return cx, cy, w, h


def face(d, cx, cy, w, h, C, closed=False, smile=True):
    ex, ey = w*0.42, -h*0.12
    for fx in (-1, 1):
        x, y = cx+fx*ex, cy+ey
        if closed:
            d.arc([x-14, y-6, x+14, y+10], start=20, end=160, fill=C["out"], width=5)
        else:
            d.ellipse([x-13, y-15, x+13, y+15], fill="#2B2B2B")
            d.ellipse([x+2, y-11, x+11, y-2], fill="#FFFFFF")
            d.ellipse([x-9, y+4, x-4, y+9], fill="#FFFFFF", )
    if smile:
        d.arc([cx-14, cy+h*0.02, cx+14, cy+h*0.16], start=10, end=170, fill=C["out"], width=5)
    for fx in (-1, 1):
        d.ellipse([cx+fx*ex-20-14, cy+ey+18, cx+fx*ex-20+14, cy+ey+38], fill=(255, 140, 160, 90))


def aura(d, cy, r, color, a=60):
    d.ellipse([CX-r, cy-r, CX+r, cy+r], outline=color + hex(a)[2:] if isinstance(color, str) else color, width=10)


def rays(img, cy, color, n=14, r0=150, r1=250, a=70):
    ov = Image.new("RGBA", (S, S), (0, 0, 0, 0))
    d = ImageDraw.Draw(ov)
    for i in range(n):
        ang = i * 2*math.pi/n + 0.2
        x0, y0 = CX + r0*math.cos(ang), cy + r0*math.sin(ang)
        x1, y1 = CX + r1*math.cos(ang), cy + r1*math.sin(ang)
        d.line([x0, y0, x1, y1], fill=color, width=16)
    ov = ov.filter(ImageFilter.GaussianBlur(6))
    img.alpha_composite(ov)


def sparkles(d, cy, color, n, seed=7, r0=170, r1=235):
    rnd = random.Random(seed)
    for _ in range(n):
        ang = rnd.uniform(0, 2*math.pi)
        r = rnd.uniform(r0, r1)
        x, y = CX + r*math.cos(ang), cy + r*math.sin(ang)
        s = rnd.randint(5, 10)
        d.polygon([(x, y-s), (x+s*0.3, y-s*0.3), (x+s, y), (x+s*0.3, y+s*0.3),
                   (x, y+s), (x-s*0.3, y+s*0.3), (x-s, y), (x-s*0.3, y-s*0.3)], fill=color)


def crown(d, x, y, s, color="#FFD54F", out="#C9A227"):
    pts = [(x-28*s, y), (x-28*s, y-18*s), (x-14*s, y-8*s), (x, y-26*s), (x+14*s, y-8*s), (x+28*s, y-18*s), (x+28*s, y)]
    d.polygon(pts, fill=color, outline=out)
    d.ellipse([x-4*s, y-22*s, x+4*s, y-14*s], fill="#EF5350")


def scarf(d, cx, cy, w, h, color):
    d.pieslice([cx-w-6, cy+h*0.42, cx+w+6, cy+h*0.95], start=10, end=170, fill=color)
    d.polygon([(cx-10, cy+h*0.68), (cx+14, cy+h*0.68), (cx+4, cy+h*0.95)], fill=color)
    d.ellipse([cx+w*0.55, cy+h*0.62, cx+w*0.85, cy+h*0.95], fill=color, outline="#FFFFFF66")


def leaf(d, cx, y, color="#66BB6A"):
    d.ellipse([cx-8, y-26, cx+30, y+2], fill=color)
    d.line([cx-4, y-16, cx+22, y-14], fill="#3E8E41", width=3)
    d.line([cx-4, y-22, cx-4, y-6], fill="#3E8E41", width=4)


def hat(d, cx, y, color="#3F51B5"):
    d.rectangle([cx-40, y-14, cx+40, y+8], fill=color)
    d.polygon([(cx-40, y-14), (cx, y-40), (cx+40, y-14)], fill=color)
    d.ellipse([cx-8, y-30, cx+8, y-14], fill="#FFD54F")


def star_clip(d, x, y, s, color="#FFD54F", out="#C9A227"):
    pts = []
    for i in range(10):
        ang = -math.pi/2 + i*math.pi/5
        r = s if i % 2 == 0 else s*0.45
        pts.append((x + r*math.cos(ang), y + r*math.sin(ang)))
    d.polygon(pts, fill=color, outline=out)


def egg_deco(d, cx, cy, w, h, color, pattern="dots"):
    """蛋面花纹（s1/s2 用）。"""
    rnd = random.Random(3)
    n = 6
    for _ in range(n):
        ang = rnd.uniform(0, 2*math.pi)
        r = rnd.uniform(0.15, 0.6)
        x = cx + w*r*math.cos(ang)*0.8
        y = cy + h*r*math.sin(ang)*0.8
        if pattern == "dots":
            d.ellipse([x-7, y-7, x+7, y+7], fill=color + "AA")
        elif pattern == "star":
            star_clip(d, x, y, 11, color, color)
        elif pattern == "wave":
            d.arc([x-12, y-10, x+12, y+10], start=180, end=360, fill=color, width=5)
        elif pattern == "note":
            d.ellipse([x-6, y+2, x+6, y+12], fill=color)
            d.line([x+5, y+4, x+5, y-14], fill=color, width=4)


def render_egg(pid, stage, out_dir):
    C = EGG_PETS[pid]
    img = Image.new("RGBA", (S, S), (0, 0, 0, 0))
    d = ImageDraw.Draw(img)
    theme = C["theme"]
    cy = CY - 10

    if stage == 1:
        # 蛋（闭眼睡脸）
        shadow(d, w=70, a=30)
        egg_body(d, 0.85, C, w=88, h=110)
        egg_deco(d, CX, CY-10, 88, 110, theme, pattern={"dazi-cainbow": "star", "dazi-xingxing": "star",
                                                         "dazi-huoshan": "wave", "dazi-paopao": "dots",
                                                         "dazi-bingfeng": "wave", "dazi-yinyue": "note"}.get(pid, "dots"))
        face(d, CX, CY-10, 88, 110, C, closed=True, smile=False)
        d.text((CX+95, CY-120), "z", fill=C["out"])
        d.text((CX+112, CY-140), "z", fill=C["out"])
    elif stage == 2:
        # 萌芽：裂纹蛋 + 头顶小芽
        shadow(d, w=78, a=32)
        egg_body(d, 0.88, C, w=90, h=112)
        # 裂纹
        d.line([(CX-60, CY-60), (CX-40, CY-38), (CX-52, CY-20), (CX-30, CY-2)], fill=C["out"], width=4)
        d.line([(CX+58, CY-48), (CX+40, CY-30), (CX+54, CY-10)], fill=C["out"], width=4)
        leaf(d, CX-6, CY-118)
        face(d, CX, CY-10, 90, 112, C, closed=False)
    elif stage <= 8:
        scale = {3: 0.62, 4: 0.72, 5: 0.82, 6: 0.92, 7: 1.0, 8: 1.05}[stage]
        float_y = 26 if stage >= 7 else 0
        cy2 = cy - float_y
        shadow(d, w=int(95*scale), a=34 if stage < 7 else 22)
        # 光效层
        if stage >= 8:
            rays(img, cy2, theme, n=16, r0=150, r1=255, a=80)
            d = ImageDraw.Draw(img)
            sparkles(d, cy2, "#FFFFFF", 8, seed=stage, r0=165, r1=240)
        if stage == 7:
            aura(d, cy2, 165, "#FFE082", a=80)
            d = ImageDraw.Draw(img)
        cx, cyb, w, h = CX, cy2 - 10*scale, 98*scale, 122*scale
        d.ellipse([cx-w, cyb-h, cx+w, cyb+h], fill=C["body"], outline=C["out"], width=max(4, int(6*scale)))
        bw, bh = w*0.52, h*0.5
        d.ellipse([cx-bw, cyb+h*0.08-bh*0.55, cx+bw, cyb+h*0.08+bh*0.9], fill=C["belly"])
        # 脚
        for fx in (-1, 1):
            d.ellipse([cx+fx*w*0.45-16*scale, cyb+h*0.78-10*scale, cx+fx*w*0.45+16*scale, cyb+h*0.78+18*scale],
                      fill=C["out"])
        face(d, cx, cyb, w, h, C, closed=False)
        # 装饰升级
        if stage == 4:
            scarf(d, cx, cyb, w, h, theme)
        if stage >= 5:
            star_clip(d, cx+w*0.55, cyb-h*0.72, 13*scale, "#FFD54F")
            if stage >= 6:
                aura(d, cyb, int(150*scale), "#FFE082", a=50)
            if stage >= 7:
                for fx in (-1, 1):  # 小翅膀
                    d.polygon([(cx+fx*w*0.8, cyb-20), (cx+fx*(w*1.5), cyb-60), (cx+fx*w*1.35, cyb+30)],
                              fill="#FFFFFF", outline=theme)
            if stage >= 8:
                crown(d, cx, cyb-h-14, 1.0*scale)
                sparkles(d, cyb, "#FFD54F", 6, seed=99, r0=140, r1=200)
        # 彩虹蛋专属：s5 起头顶小彩虹
        if pid == "dazi-cainbow" and stage >= 5:
            for rc, rr in (("#FF7043", 0), ("#FFD54F", 5), ("#4FC3F7", 10)):
                d.arc([cx-26+0, cyb-h*0.78-rr*2-16, cx+26, cyb-h*0.78-rr*2+8], start=180, end=360, fill=rc, width=5)

    os.makedirs(out_dir, exist_ok=True)
    img.save(os.path.join(out_dir, f"stage{stage}.png"))


def main():
    only = sys.argv[1] if len(sys.argv) > 1 else None
    pets = [only] if only else BATCH1
    for pid in pets:
        out_dir = os.path.join(IMG_ROOT, pid)
        os.makedirs(out_dir, exist_ok=True)
        for st in range(1, 9):
            render_egg(pid, st, out_dir)
        open(os.path.join(out_dir, ".source"), "w").write("placeholder")
        print(f"[ok] {pid} 8 stages -> {out_dir}")


# ============ batch2 旗舰（跨系列）：通用 chibi 身体渲染 ============

BODY_PETS = {
    "gungun":       dict(body="#F5F2EA", out="#4A4A4A", belly="#FFFFFF", theme="#7CB342", ears="panda"),
    "long-baolong": dict(body="#C98A4B", out="#8A5A2B", belly="#F2DDB8", theme="#FF7043", ears="horn_small"),
    "guang-huoxing":dict(body="#CFD8DC", out="#78909C", belly="#FFFFFF", theme="#FF5252", ears="crest", emblem="star"),
    "qilin":        dict(body="#F5E6C8", out="#C9A227", belly="#FFF8DC", theme="#FFD54F", ears="deer_horn"),
    "xinglong":     dict(body="#5C6BC0", out="#3949AB", belly="#9FA8DA", theme="#FFD54F", ears="wing_dragon"),
    "xiaowushi":    dict(body="#D64541", out="#A93226", belly="#F8E8D0", theme="#FFD54F", ears="lion"),
    "yutu":         dict(body="#FDFDFB", out="#B8A8A0", belly="#FFFFFF", theme="#FFD54F", ears="long"),
    "nezha":        dict(body="#FFD9C0", out="#D08A60", belly="#FFF0E0", theme="#E53935", ears="buns"),
    # ---- batch3b 光之巨人（致敬不复刻：胶囊→少年→巨人）----
    "guang-suixing":  dict(body="#C5E5F0", out="#7FA8C0", belly="#FFFFFF", theme="#29B6F6", ears="crest", emblem="arrow"),
    "guang-ying":     dict(body="#C8F0E0", out="#7BB89B", belly="#FFFFFF", theme="#00E676", ears="crest", emblem="swirl"),
    "guang-xingguang":dict(body="#F0F2F5", out="#9AA5B1", belly="#FFFFFF", theme="#FFD740", ears="crest", emblem="core"),
    "guang-xinghe":   dict(body="#B8C4E8", out="#7583B8", belly="#DDE3F5", theme="#7E57C2", ears="crest", emblem="swirl"),
    "guang-liangzi":  dict(body="#D4C4F0", out="#9B7BC8", belly="#EDE4FA", theme="#651FFF", ears="crest", emblem="core"),
    "guang-xingyun":  dict(body="#F8D0E0", out="#C890A8", belly="#FDE8F2", theme="#F06292", ears="crest", emblem="cloud"),
    "guang-yinying":  dict(body="#5A6470", out="#2E3640", belly="#8A94A0", theme="#FFD54F", ears="crest", emblem="ring"),
    "guang-chaohao":  dict(body="#FFE082", out="#C9A227", belly="#FFF8DC", theme="#FF8F00", ears="crest", emblem="burst"),
    "guang-jixie":    dict(body="#A8B8C8", out="#6E8090", belly="#D5DEE8", theme="#FF6D00", ears="crest", emblem="square"),
    "guang-leijun":   dict(body="#FFF3B0", out="#C8B040", belly="#FFFBE0", theme="#F9A825", ears="crest", emblem="bolt"),
    "guang-cailong":  dict(body="#D8C4F0", out="#A088C8", belly="#EDE4FA", theme="#FF4081", ears="wing_dragon", emblem="star"),
    # ---- batch3c 恐龙战队（蛋→幼龙→暴龙）----
    "long-sanjiao":   dict(body="#FFAB91", out="#C96A4B", belly="#FFE3D0", theme="#FF7043", ears="frill"),
    "long-yanchi":    dict(body="#CE93D8", out="#8E5BA8", belly="#F0DFF5", theme="#BA68C8", ears="crest_wing"),
    "long-jiajia":    dict(body="#A5D6A7", out="#5E9E60", belly="#DFF0DF", theme="#7CB342", ears="round", body_feat="plates_round"),
    "long-changjing": dict(body="#80CBC4", out="#4E9E94", belly="#D8F0EC", theme="#26A69A", ears="round_small", body_feat="tall_neck"),
    "long-ji":        dict(body="#FFCC80", out="#C9973F", belly="#FFEBC8", theme="#FFA726", ears="round", body_feat="sail"),
    "long-zuichuan":  dict(body="#F48FB1", out="#C05A85", belly="#FBDCE8", theme="#EC407A", ears="tube"),
    "long-xiaotong":  dict(body="#C5E1A5", out="#8FA860", belly="#EAF4D8", theme="#9CCC65", ears="round_small", body_feat="small"),
    "long-erjiao":    dict(body="#DCE775", out="#A3B03A", belly="#F2F7D0", theme="#AFB42B", ears="double_fold"),
    "long-jian":      dict(body="#B0BEC5", out="#78909C", belly="#DDE6EA", theme="#607D8B", ears="round", body_feat="plates_rect"),
    "long-cui":       dict(body="#7986CB", out="#4A56A5", belly="#C5CAE9", theme="#5C6BC0", ears="crest_wing", body_feat="small"),
    "long-lie":       dict(body="#FFE0B2", out="#C9973F", belly="#FFF3DC", theme="#FFB74D", ears="round_small"),
    # ---- batch5 国潮神兽（国产差异化）----
    "jinkan":     dict(body="#F2C94C", out="#B8860B", belly="#FFF3D0", theme="#FFD700", ears="round_small"),
    "longma":     dict(body="#F5E6C8", out="#C9A227", belly="#FFF8DC", theme="#FF8F00", ears="horn_small"),
    "bifang":     dict(body="#FF7043", out="#C63F17", belly="#FFD9C8", theme="#FFD54F", ears="crest"),
    "chongming":  dict(body="#FFB300", out="#C98A00", belly="#FFF0C8", theme="#FF6F00", ears="crest"),
    "tingshe":    dict(body="#66BB6A", out="#388E3C", belly="#DFF0DF", theme="#26A69A", ears="horn_small"),
    "xiezhi":     dict(body="#ECEFF1", out="#90A4AE", belly="#FFFFFF", theme="#5C6BC0", ears="horn_small"),
    "baize":      dict(body="#F5F5F5", out="#B0BEC5", belly="#FFFFFF", theme="#42A5F5", ears="round"),
    "jiuselulu":  dict(body="#FFF3E0", out="#E0A96D", belly="#FFFBF0", theme="#FF7043", ears="deer_horn"),
    "xuanwu":     dict(body="#7CB342", out="#558B2F", belly="#C5E1A5", theme="#33691E", ears="round"),
    "yinglong":   dict(body="#4DB6AC", out="#00897B", belly="#B2DFDB", theme="#01579B", ears="wing_dragon"),
    "fenghuang":  dict(body="#FF8A65", out="#D84315", belly="#FFE0B2", theme="#FFD54F", ears="crest"),
    "jinku":      dict(body="#FFD54F", out="#C9A227", belly="#FFF8DC", theme="#FF8F00", ears="crest"),
    "nianshou":   dict(body="#A64B35", out="#7A3223", belly="#F2D8B0", theme="#FFD54F", ears="horn_small"),
    # ---- batch6 仙子魔法（女孩向）----
    "mogu":          dict(body="#FFCDD2", out="#E57385", belly="#FFF0F2", theme="#EF5350", ears="mushroom"),
    "paopaolong":    dict(body="#B2EBF2", out="#4DB6AC", belly="#E0F7FA", theme="#26C6DA", ears="wing_dragon"),
    "xingxingyu":    dict(body="#FFF9C4", out="#F9A825", belly="#FFFDE7", theme="#FFD740", ears="fins"),
    "xiaoyling":     dict(body="#F5F5F5", out="#BDBDBD", belly="#FFFFFF", theme="#90A4AE", ears="none", body_feat="ghost"),
    "huaxianzi":     dict(body="#F8BBD0", out="#E57FA5", belly="#FDE7F0", theme="#EC407A", ears="flower"),
    "yunyang":       dict(body="#FFFFFF", out="#C5CDD8", belly="#F5F8FC", theme="#90CAF9", ears="wool"),
    "caihongshuimu": dict(body="#E1BEE7", out="#AB7FC4", belly="#F3E5F5", theme="#CE93D8", ears="none", body_feat="jelly"),
    "jiguang":       dict(body="#B9F6CA", out="#4CAF50", belly="#E8F5E9", theme="#00E676", ears="crest"),
    "tangguolu":     dict(body="#FCE4EC", out="#D98CA8", belly="#FFF5F8", theme="#F48FB1", ears="lollipop"),
    "jiuweihu":      dict(body="#FFFFFF", out="#D4A5A5", belly="#FDF6F6", theme="#F48FB1", ears="fox"),
    "yunzhong":      dict(body="#B0BEC5", out="#78909C", belly="#ECEFF1", theme="#64B5F6", ears="round_small", body_feat="cloud_puff"),
    "tianyuanhe":    dict(body="#B3E5FC", out="#4FA8D8", belly="#E1F5FE", theme="#29B6F6", ears="none", body_feat="jelly"),
    "yuexiongmeng":  dict(body="#EDE7F6", out="#9575CD", belly="#F6F2FD", theme="#B39DDB", ears="round"),
    "xingjiuxue":    dict(body="#E1F5FE", out="#81D4FA", belly="#F4FBFF", theme="#4FC3F7", ears="crystal"),
    # ---- batch7 萌兽系（基本盘）----
    "kabi":        dict(body="#B98A5E", out="#8A6240", belly="#D9BC9A", theme="#66BB6A", ears="round_small"),
    "huansong":    dict(body="#9E9E9E", out="#6D6D6D", belly="#D6D6D6", theme="#5D4037", ears="round"),
    "tuntun":      dict(body="#D7CCC8", out="#A1887F", belly="#FFF3E0", theme="#FF8A65", ears="round_small"),
    "shutai":      dict(body="#A1887F", out="#795548", belly="#D7CCC8", theme="#8D6E63", ears="round_small"),
    "songshu":     dict(body="#FF8A65", out="#D84315", belly="#FFD9C8", theme="#FF5722", ears="pointy"),
    "cidi":        dict(body="#BCAAA4", out="#8D6E63", belly="#EFEBE9", theme="#FFB74D", ears="round_small", body_feat="plates_round"),
    "rongyan":     dict(body="#F8BBD0", out="#E57FA5", belly="#FDE7F0", theme="#F06292", ears="gills"),
    "huyong":      dict(body="#D7CCC8", out="#A1887F", belly="#FFF8E1", theme="#8D6E63", ears="round_small"),
    "kaola":       dict(body="#BDBDBD", out="#8D8D8D", belly="#EEEEEE", theme="#757575", ears="round"),
    "pengqie":     dict(body="#546E7A", out="#2E3B42", belly="#FFFFFF", theme="#FFB74D", ears="none"),
    "biandelong":  dict(body="#A5D6A7", out="#5E9E60", belly="#DFF0DF", theme="#66BB6A", ears="round"),
    "shulan":      dict(body="#BCAAA4", out="#8D6E63", belly="#EFEBE9", theme="#795548", ears="round_small"),
    "yangtuo":     dict(body="#EFEBE9", out="#B8AFA9", belly="#FFFFFF", theme="#FFB74D", ears="round_small", body_feat="tall_neck"),
    "yaya":        dict(body="#FFEE58", out="#F9A825", belly="#FFF9C4", theme="#FF8F00", ears="none"),
    "longmao":     dict(body="#CFD8DC", out="#90A4AE", belly="#ECEFF1", theme="#B0BEC5", ears="round"),
    "haima":       dict(body="#FFB74D", out="#EF8C1A", belly="#FFE0B2", theme="#FFA726", ears="round_small"),
    "shuimu":      dict(body="#F8BBD0", out="#E57FA5", belly="#FDE7F0", theme="#F48FB1", ears="none", body_feat="jelly"),
    "huolieniao":  dict(body="#F48FB1", out="#E05A7E", belly="#FDE7EF", theme="#EC407A", ears="round_small", body_feat="tall_neck"),
    "kongque":     dict(body="#4DB6AC", out="#00897B", belly="#B2DFDB", theme="#26C6DA", ears="crest"),
    "maotouying":  dict(body="#A1887F", out="#795548", belly="#D7CCC8", theme="#FFB74D", ears="round"),
    "haiyun":      dict(body="#78909C", out="#4E646E", belly="#CFD8DC", theme="#90A4AE", ears="round_small"),
    "beijihu":     dict(body="#F5F5F5", out="#BDBDBD", belly="#FFFFFF", theme="#ECEFF1", ears="pointy"),
    "xuebao":      dict(body="#CFD8DC", out="#90A4AE", belly="#ECEFF1", theme="#B0BEC5", ears="round"),
    "xiaozhu":     dict(body="#A1887F", out="#795548", belly="#D7CCC8", theme="#FFB300", ears="round"),
    "xiaomian":    dict(body="#FFFFFF", out="#C5CDD8", belly="#F5F8FC", theme="#F48FB1", ears="wool"),
    # ---- batch8 节日限定 ----
    "huadengtutu": dict(body="#FDFDFB", out="#B8A8A0", belly="#FFFFFF", theme="#E53935", ears="long"),
    "xiaolongzhou":dict(body="#80CBC4", out="#2E8B7A", belly="#D8F0EC", theme="#C62828", ears="horn_small"),
    "lingdangtu":  dict(body="#FDFDFB", out="#B8A8A0", belly="#FFFFFF", theme="#E53935", ears="long"),
    "jinli":       dict(body="#FF8A65", out="#D84315", belly="#FFD54F", theme="#FFB300", ears="fins"),
    "muma":        dict(body="#F8BBD0", out="#E57FA5", belly="#FDE7F0", theme="#EC407A", ears="pointy"),
    "tangshou":    dict(body="#F48FB1", out="#D96A92", belly="#FDE0EB", theme="#FFD54F", ears="lollipop"),
}
BATCH2 = [k for k in ("gungun", "long-baolong", "guang-huoxing", "qilin", "xinglong", "xiaowushi", "yutu", "nezha")]
BATCH3_GUANG = ["guang-suixing", "guang-ying", "guang-xingguang", "guang-xinghe", "guang-liangzi",
                "guang-xingyun", "guang-yinying", "guang-chaohao", "guang-jixie", "guang-leijun", "guang-cailong"]
BATCH3_DINO = ["long-sanjiao", "long-yanchi", "long-jiajia", "long-changjing", "long-ji",
               "long-zuichuan", "long-xiaotong", "long-erjiao", "long-jian", "long-cui", "long-lie"]
BATCH5_GUOCHAO = ["jinkan", "longma", "bifang", "chongming", "tingshe", "xiezhi",
                  "baize", "jiuselulu", "xuanwu", "yinglong", "fenghuang", "jinku"]
BATCH6_XIAN = ["mogu", "paopaolong", "xingxingyu", "xiaoyling", "huaxianzi", "yunyang",
               "caihongshuimu", "jiguang", "tangguolu", "jiuweihu", "yunzhong",
               "tianyuanhe", "yuexiongmeng", "xingjiuxue"]
BATCH7_MENG = ["kabi", "huansong", "tuntun", "shutai", "songshu", "cidi", "rongyan", "huyong",
               "kaola", "pengqie", "biandelong", "shulan", "yangtuo", "yaya", "longmao", "haima",
               "shuimu", "huolieniao", "kongque", "maotouying", "haiyun", "beijihu", "xuebao",
               "xiaozhu", "xiaomian"]
BATCH8_JIERI = ["huadengtutu", "xiaolongzhou", "lingdangtu", "jinli", "muma", "tangshou"]


def draw_ears(d, etype, cx, hy, r, C):
    """头部装饰：按类型画在头顶 (cx, hy-头半径)。"""
    t = C["theme"]
    if etype == "panda":
        for fx in (-1, 1):
            d.ellipse([cx+fx*r*0.75-r*0.42, hy-r*0.95, cx+fx*r*0.75+r*0.42, hy-r*0.95+r*0.84], fill="#3A3A3A")
    elif etype == "horn_small":
        for fx in (-1, 1):
            d.polygon([(cx+fx*r*0.55, hy-r*0.75), (cx+fx*r*0.75, hy-r*1.25), (cx+fx*r*0.95, hy-r*0.6)], fill="#E0B060", outline=C["out"])
    elif etype == "crest":
        d.polygon([(cx-r*0.2, hy-r*0.8), (cx, hy-r*1.5), (cx+r*0.2, hy-r*0.8)], fill=t, outline=C["out"])
        d.ellipse([cx-r*0.12, hy-r*1.45, cx+r*0.12, hy-r*1.15], fill="#FFEB99")
    elif etype == "deer_horn":
        d.polygon([(cx-r*0.08, hy-r*0.75), (cx, hy-r*1.7), (cx+r*0.08, hy-r*0.75)], fill=t, outline=C["out"])
        for fx in (-1, 1):  # 鹿耳
            d.ellipse([cx+fx*r*0.7-r*0.35, hy-r*1.05, cx+fx*r*0.7+r*0.35, hy-r*1.05+r*0.62], fill=C["body"], outline=C["out"])
    elif etype == "wing_dragon":
        for fx in (-1, 1):  # 小龙角
            d.polygon([(cx+fx*r*0.5, hy-r*0.8), (cx+fx*r*0.7, hy-r*1.3), (cx+fx*r*0.85, hy-r*0.7)], fill="#B39DDB", outline=C["out"])
        star_clip(d, cx, hy-r*1.3, 12, t)
    elif etype == "lion":
        for fx in (-1, 1):  # 舞狮绒球耳
            d.ellipse([cx+fx*r*0.85-r*0.38, hy-r*1.0, cx+fx*r*0.85+r*0.38, hy-r*1.0+r*0.76], fill=t, outline="#C9A227")
        d.ellipse([cx-r*0.25, hy-r*1.15, cx+r*0.25, hy-r*0.65], fill=t, outline="#C9A227")  # 额顶绒球
    elif etype == "long":
        for fx in (-1, 1):
            d.ellipse([cx+fx*r*0.45-r*0.18, hy-r*1.9, cx+fx*r*0.45+r*0.18, hy-r*0.55], fill=C["body"], outline=C["out"])
            d.ellipse([cx+fx*r*0.45-r*0.08, hy-r*1.7, cx+fx*r*0.45+r*0.08, hy-r*0.75], fill="#F5B8C4")
    elif etype == "buns":
        for fx in (-1, 1):
            d.ellipse([cx+fx*r*0.55-r*0.32, hy-r*1.05, cx+fx*r*0.55+r*0.32, hy-r*1.05+r*0.64], fill="#4A3A30")
        d.polygon([(cx-r*0.5, hy-r*0.95), (cx, hy-r*1.25), (cx+r*0.5, hy-r*0.95)], fill="#4A3A30")
    elif etype == "frill":  # 三角龙头盾
        d.pieslice([cx-r*0.95, hy-r*1.5, cx+r*0.95, hy+r*0.1], start=180, end=360, fill=C["body"], outline=C["out"], width=4)
        for fx in (-1, 1):
            d.polygon([(cx+fx*r*0.62, hy-r*0.72), (cx+fx*r*0.74, hy-r*1.18), (cx+fx*r*0.88, hy-r*0.66)], fill="#E0B060", outline=C["out"])
        d.polygon([(cx-r*0.1, hy-r*0.98), (cx, hy-r*1.42), (cx+r*0.1, hy-r*0.98)], fill="#E0B060", outline=C["out"])
    elif etype == "crest_wing":  # 翼龙头冠
        d.polygon([(cx-r*0.12, hy-r*0.75), (cx-r*0.5, hy-r*1.5), (cx+r*0.1, hy-r*0.85)], fill=t, outline=C["out"])
        for fx in (-1, 1):
            d.polygon([(cx+fx*r*0.72, hy-r*0.28), (cx+fx*r*1.35, hy-r*0.55), (cx+fx*r*0.95, hy+r*0.18)], fill=C["belly"], outline=C["out"])
    elif etype == "tube":  # 冠龙头管
        d.ellipse([cx-r*0.32, hy-r*1.75, cx+r*0.32, hy-r*0.6], fill=C["body"], outline=C["out"], width=4)
        d.ellipse([cx-r*0.18, hy-r*1.62, cx+r*0.18, hy-r*1.0], fill=t)
    elif etype == "double_fold":  # 双角龙褶
        for fx in (-1, 1):
            d.polygon([(cx+fx*r*0.28, hy-r*0.8), (cx+fx*r*0.5, hy-r*1.35), (cx+fx*r*0.72, hy-r*0.72)], fill=t, outline=C["out"])
    elif etype == "round":
        for fx in (-1, 1):
            d.ellipse([cx+fx*r*0.62-r*0.3, hy-r*0.95, cx+fx*r*0.62+r*0.3, hy-r*0.95+r*0.6], fill=C["body"], outline=C["out"])
    elif etype == "round_small":
        for fx in (-1, 1):
            d.ellipse([cx+fx*r*0.55-r*0.18, hy-r*0.85, cx+fx*r*0.55+r*0.18, hy-r*0.85+r*0.36], fill=C["body"], outline=C["out"])
    elif etype == "none":
        pass
    elif etype == "mushroom":  # 蘑菇伞帽
        d.pieslice([cx-r*0.85, hy-r*1.5, cx+r*0.85, hy-r*0.3], start=180, end=360, fill=C["theme"], outline=C["out"], width=4)
        for px_, py_, pr in ((-0.45, -1.05, 0.11), (0.0, -1.28, 0.13), (0.42, -1.0, 0.10), (0.2, -0.85, 0.07)):
            d.ellipse([cx+r*px_-r*pr, hy+r*py_-r*pr, cx+r*px_+r*pr, hy+r*py_+r*pr], fill="#FFFFFF")
    elif etype == "fins":  # 鱼鳍
        for fx in (-1, 1):
            d.polygon([(cx+fx*r*0.7, hy-r*0.5), (cx+fx*r*1.25, hy-r*0.85), (cx+fx*r*1.0, hy-r*0.05)], fill=C["theme"], outline=C["out"])
        d.polygon([(cx-r*0.18, hy-r*0.9), (cx, hy-r*1.4), (cx+r*0.18, hy-r*0.9)], fill=C["theme"], outline=C["out"])
    elif etype == "flower":  # 花瓣冠
        for ang in (-0.6, 0.0, 0.6):
            x, y = cx + r*0.7*math.sin(ang), hy - r*1.15 + r*0.18*(1-abs(ang)/0.6)
            d.ellipse([x-r*0.16, y-r*0.2, x+r*0.16, y+r*0.2], fill="#F48FB1", outline="#E91E63")
        d.ellipse([cx-r*0.08, hy-r*1.3, cx+r*0.08, hy-r*1.14], fill="#FFEB3B", outline="#F9A825")
    elif etype == "wool":  # 卷毛
        for fx, fy in ((-0.55, -0.95), (0.0, -1.15), (0.55, -0.95), (-0.8, -0.55), (0.8, -0.55)):
            d.ellipse([cx+r*fx-r*0.22, hy+r*fy-r*0.22, cx+r*fx+r*0.22, hy+r*fy+r*0.22], fill=C["body"], outline=C["out"])
    elif etype == "fox":  # 狐耳
        for fx in (-1, 1):
            d.polygon([(cx+fx*r*0.35, hy-r*0.75), (cx+fx*r*0.75, hy-r*1.45), (cx+fx*r*0.95, hy-r*0.6)], fill=C["body"], outline=C["out"])
            d.polygon([(cx+fx*r*0.48, hy-r*0.85), (cx+fx*r*0.72, hy-r*1.2), (cx+fx*r*0.82, hy-r*0.75)], fill="#F8BBD0")
    elif etype == "lollipop":  # 棒棒糖角
        for fx in (-1, 1):
            d.line([(cx+fx*r*0.3, hy-r*0.85), (cx+fx*r*0.5, hy-r*1.45)], fill=C["out"], width=5)
            for dx, dy, c in ((0, 0, "#F06292"), (0.05, -0.04, "#FFFFFF")):
                d.ellipse([cx+fx*r*0.5-r*0.14+dx*r, hy-r*1.45-r*0.14+dy*r, cx+fx*r*0.5+r*0.14+dx*r, hy-r*1.45+r*0.14+dy*r], fill=c)
    elif etype == "crystal":  # 水晶角
        for fx in (-1, 1):
            d.polygon([(cx+fx*r*0.4, hy-r*0.8), (cx+fx*r*0.55, hy-r*1.5), (cx+fx*r*0.7, hy-r*0.85)], fill="#E1F5FE", outline="#4FC3F7")
        d.polygon([(cx-r*0.1, hy-r*0.85), (cx, hy-r*1.55), (cx+r*0.1, hy-r*0.85)], fill="#B3E5FC", outline="#29B6F6")
    elif etype == "pointy":  # 尖耳（猫/狐/松鼠）
        for fx in (-1, 1):
            d.polygon([(cx+fx*r*0.35, hy-r*0.7), (cx+fx*r*0.6, hy-r*1.5), (cx+fx*r*0.9, hy-r*0.65)], fill=C["body"], outline=C["out"])
    elif etype == "gills":  # 蝾螈鳃
        for fx in (-1, 1):
            for i, (ox, oy) in enumerate(((0.85, -0.55), (1.0, -0.15), (0.85, 0.25))):
                d.ellipse([cx+fx*r*ox-r*0.14, hy+r*oy-r*0.14, cx+fx*r*ox+r*0.14, hy+r*oy+r*0.14], fill=C["theme"], outline=C["out"])


def body_feat_deco(pid, d, feat, cx, body_cy, body_w, body_h, scale):
    """恐龙身体特征：帆/甲片（画在肩部两侧，避免被大头遮住）。"""
    C = BODY_PETS[pid]
    if feat == "sail":
        d.polygon([(cx-body_w*1.02, body_cy-body_h*0.35), (cx, body_cy-body_h*4.0), (cx+body_w*1.02, body_cy-body_h*0.35)],
                  fill=C["theme"], outline=C["out"], width=3)
    elif feat == "plates_round":
        for dx in (-1.0, -0.6, 0.6, 1.0):
            d.ellipse([cx+dx*body_w*0.62-14*scale, body_cy-body_h*0.55-14*scale,
                       cx+dx*body_w*0.62+14*scale, body_cy-body_h*0.55+14*scale], fill=C["theme"], outline=C["out"])
    elif feat == "plates_rect":
        for dx in (-1.0, -0.6, 0.6, 1.0):
            d.polygon([(cx+dx*body_w*0.62-12*scale, body_cy-body_h*0.45),
                       (cx+dx*body_w*0.62, body_cy-body_h*0.55-26*scale),
                       (cx+dx*body_w*0.62+12*scale, body_cy-body_h*0.45)], fill=C["theme"], outline=C["out"])
    elif feat in ("ghost", "jelly"):  # 波浪底（幽灵/水母触手）
        n = 5
        for i in range(n):
            x0 = cx - body_w + (2*body_w)*(i/n)
            x1 = cx - body_w + (2*body_w)*((i+1)/n)
            d.pieslice([x0, body_cy+body_h*0.3, x1, body_cy+body_h*1.1], start=0, end=180, fill=C["body"], outline=C["out"])
        d.rectangle([cx-body_w, body_cy+body_h*0.55, cx+body_w, body_cy+body_h*0.8], fill=C["body"])
    elif feat == "cloud_puff":  # 云鲸：底部云朵
        for dx in (-0.8, -0.4, 0.0, 0.4, 0.8):
            d.ellipse([cx+dx*body_w-16*scale, body_cy+body_h*0.5, cx+dx*body_w+16*scale, body_cy+body_h*0.5+32*scale], fill=C["belly"], outline=C["out"])


def panda_patches(d, cx, cy, r):
    for fx in (-1, 1):
        d.ellipse([cx+fx*r*0.38-r*0.22, cy-r*0.06, cx+fx*r*0.38+r*0.22, cy+r*0.3], fill="#3A3A3A")


def draw_emblem(d, cx, cy, s, shape, color, out):
    """光之巨人胸口能量核心徽记（s4+）。"""
    if shape == "star":
        star_clip(d, cx, cy, 13*s, color, out)
    elif shape == "arrow":
        d.polygon([(cx, cy-12*s), (cx+8*s, cy+6*s), (cx+2*s, cy+2*s), (cx+2*s, cy+12*s),
                   (cx-2*s, cy+12*s), (cx-2*s, cy+2*s), (cx-8*s, cy+6*s)], fill=color, outline=out)
    elif shape == "bolt":
        d.polygon([(cx+2*s, cy-13*s), (cx-7*s, cy+2*s), (cx-1*s, cy+2*s), (cx-4*s, cy+13*s),
                   (cx+7*s, cy-3*s), (cx+1*s, cy-3*s)], fill=color, outline=out)
    elif shape == "ring":
        d.ellipse([cx-11*s, cy-11*s, cx+11*s, cy+11*s], outline=color, width=5)
        d.ellipse([cx-4*s, cy-4*s, cx+4*s, cy+4*s], fill=color)
    elif shape == "core":
        d.ellipse([cx-9*s, cy-9*s, cx+9*s, cy+9*s], fill=color, outline=out)
        d.ellipse([cx-3*s, cy-4*s, cx+1*s, cy+0*s], fill="#FFFFFF")
    elif shape == "swirl":
        d.ellipse([cx-9*s, cy-9*s, cx+9*s, cy+9*s], outline=color, width=4)
        for ang in (0.5, 2.7, 4.9):
            d.ellipse([cx+6*s*math.cos(ang)-2*s, cy+6*s*math.sin(ang)-2*s,
                       cx+6*s*math.cos(ang)+2*s, cy+6*s*math.sin(ang)+2*s], fill=color)
    elif shape == "cloud":
        for dx in (-6, 0, 6):
            d.ellipse([cx+dx*s-5*s, cy-4*s, cx+dx*s+5*s, cy+5*s], fill=color)
    elif shape == "square":
        d.rounded_rectangle([cx-8*s, cy-8*s, cx+8*s, cy+8*s], radius=4*s, fill=color, outline=out)
        d.ellipse([cx-2*s, cy-2*s, cx+2*s, cy+2*s], fill="#FFFFFF")
    elif shape == "burst":
        star_clip(d, cx, cy, 12*s, color, out)
        for ang in (0, math.pi/2, math.pi, 3*math.pi/2):
            x0, y0 = cx+14*s*math.cos(ang), cy+14*s*math.sin(ang)
            x1, y1 = cx+19*s*math.cos(ang), cy+19*s*math.sin(ang)
            d.line([(x0, y0), (x1, y1)], fill=color, width=3)


def special_deco(pid, d, cx, cyb, w, h, scale, stage):
    """宠物专属道具（s4+）。"""
    C = BODY_PETS[pid]
    t = C["theme"]
    if pid == "gungun" and stage >= 4:  # 竹笋
        d.polygon([(cx+w*0.55, cyb+h*0.3), (cx+w*0.75, cyb-h*0.1), (cx+w*0.95, cyb+h*0.3)], fill="#7CB342", outline="#558B2F")
    if pid == "guang-huoxing" and stage >= 4:  # 胸口星徽
        star_clip(d, cx, cyb+h*0.35, 12*scale, "#FF5252", "#B71C1C")
    if pid == "yutu" and stage >= 4:  # 月饼
        d.ellipse([cx+w*0.5, cyb+h*0.25, cx+w*0.85, cyb+h*0.6], fill="#F2C879", outline="#C9973F")
        d.line([(cx+w*0.55, cyb+h*0.42), (cx+w*0.8, cyb+h*0.42)], fill="#C9973F", width=2)
    if pid == "nezha" and stage >= 4:  # 风火轮
        for fx in (-1, 1):
            d.ellipse([cx+fx*w*0.9-w*0.18, cyb+h*0.7, cx+fx*w*0.9+w*0.18, cyb+h*0.7+w*0.36], fill="#FF7043", outline="#D84315")
            d.ellipse([cx+fx*w*0.9-w*0.07, cyb+h*0.7+w*0.14, cx+fx*w*0.9+w*0.07, cyb+h*0.7+w*0.32], fill="#FFEB99")
    if pid == "xiaowushi" and stage >= 4:  # 小红鼓
        d.ellipse([cx-w*0.9, cyb+h*0.2, cx-w*0.55, cyb+h*0.55], fill="#C62828", outline="#8E1B18")
        d.rectangle([cx-w*0.83, cyb+h*0.3, cx-w*0.62, cyb+h*0.45], fill="#FFD54F")
    # ---- 国潮神兽 ----
    if pid == "jinkan" and stage >= 4:  # 铜钱
        d.ellipse([cx-w*0.22, cyb+1.42*w, cx+w*0.22, cyb+1.42*w+w*0.44], fill="#FFD700", outline="#B8860B")
        d.rectangle([cx-w*0.07, cyb+1.42*w+w*0.15, cx+w*0.07, cyb+1.42*w+w*0.29], fill="#B8860B")
    if pid == "xuanwu" and stage >= 4:  # 龟甲纹
        d.arc([cx-w*0.8, cyb+1.0*w, cx+w*0.8, cyb+1.9*w], start=20, end=160, fill="#33691E", width=4)
        d.arc([cx-w*0.5, cyb+1.1*w, cx+w*0.5, cyb+1.75*w], start=30, end=150, fill="#558B2F", width=3)
    if pid == "fenghuang" and stage >= 4:  # 流羽尾
        for fx, ln in ((-1, 0.95), (1, 0.95), (0, 1.15)):
            d.polygon([(cx+fx*w*0.45, cyb+w*0.8), (cx+fx*w*0.62, cyb+w*(0.8+ln)),
                       (cx+fx*w*0.18, cyb+w*(0.7+ln*0.8))], fill="#FF5722", outline="#D84315")
        for fx in (-1, 1):
            d.ellipse([cx+fx*w*0.62-5, cyb+w*(0.8+0.95)-5, cx+fx*w*0.62+5, cyb+w*(0.8+0.95)+5], fill="#FFD54F")
    if pid == "jinku" and stage >= 4:  # 太阳光环
        d.ellipse([cx-1.22*w, cyb-1.22*w, cx+1.22*w, cyb+1.22*w], outline="#FFB300", width=3)
        for ang in range(0, 360, 45):
            import math as _m
            x0 = cx + 1.22*w*_m.cos(_m.radians(ang)); y0 = cyb + 1.22*w*_m.sin(_m.radians(ang))
            x1 = cx + 1.38*w*_m.cos(_m.radians(ang)); y1 = cyb + 1.38*w*_m.sin(_m.radians(ang))
            d.line([(x0, y0), (x1, y1)], fill="#FFB300", width=3)
    if pid == "baize" and stage >= 4:  # 三尾
        for fx in (-0.75, 0, 0.75):
            d.ellipse([cx+fx*w-w*0.2, cyb+1.45*w, cx+fx*w+w*0.2, cyb+1.45*w+w*0.4], fill="#FFFFFF", outline="#B0BEC5")
    # ---- 仙子魔法 ----
    if pid == "jiuweihu" and stage >= 4:  # 九尾（可见 3 尾）
        for fx in (-1.0, 0.0, 1.0):
            d.pieslice([cx+fx*w*0.7-w*0.28, cyb+1.1*w, cx+fx*w*0.7+w*0.28, cyb+1.1*w+w*0.56], start=90, end=270, fill="#FFFFFF", outline="#D4A5A5")
            d.ellipse([cx+fx*w*0.7-6, cyb+1.1*w+w*0.4, cx+fx*w*0.7+6, cyb+1.1*w+w*0.52], fill="#F8BBD0")
    if pid == "yuexiongmeng" and stage >= 4:  # 月牙
        d.pieslice([cx+w*0.7, cyb-w*0.9, cx+w*1.3, cyb-w*0.3], start=30, end=330, fill="#FFD54F", outline="#C9A227")
    if pid == "paopaolong" and stage >= 4:  # 泡泡
        for bx, by, br in ((1.0, -0.7, 0.14), (1.25, -1.05, 0.1), (0.85, -1.25, 0.08)):
            d.ellipse([cx+w*bx-w*br, cyb+w*by-w*br, cx+w*bx+w*br, cyb+w*by+w*br], outline="#26C6DA", width=3)
    if pid == "xingjiuxue" and stage >= 4:  # 雪花
        sx, sy = cx, cyb-w*1.35
        for ang in range(0, 360, 60):
            d.line([(sx, sy), (sx+w*0.22*math.cos(math.radians(ang)), sy+w*0.22*math.sin(math.radians(ang)))], fill="#4FC3F7", width=3)
    if pid == "xingxingyu" and stage >= 4:  # 肚皮星纹
        star_clip(d, cx, cyb+1.55*w, 10*scale, "#FFD740", "#F9A825")
    if pid == "huaxianzi" and stage >= 4:  # 落花瓣
        for px_, py_ in ((-1.0, -0.3), (1.1, 0.2), (-0.9, 0.9)):
            d.ellipse([cx+w*px_-5, cyb+w*py_-7, cx+w*px_+5, cyb+w*py_+7], fill="#F48FB1")
    if pid == "yunyang" and stage >= 4:  # 棉花糖
        d.ellipse([cx+w*0.75, cyb+1.3*w, cx+w*1.15, cyb+1.3*w+w*0.4], fill="#FCE4EC", outline="#D98CA8")
        d.line([(cx+w*0.95, cyb+1.3*w), (cx+w*0.95, cyb+1.3*w-w*0.25)], fill="#B0BEC5", width=3)
    if pid == "tianyuanhe" and stage >= 4:  # 星光
        star_clip(d, cx+w*1.0, cyb-w*0.5, 10*scale, "#29B6F6", "#0277BD")
        star_clip(d, cx-w*1.05, cyb+0.6*w, 8*scale, "#4FC3F7", "#0277BD")
    if pid == "caihongshuimu" and stage >= 4:  # 头顶彩虹
        for rc, rr in (("#F06292", 0), ("#FFD54F", 5), ("#4FC3F7", 10)):
            d.arc([cx-20, cyb-w*1.1-rr*2-12, cx+20, cyb-w*1.1-rr*2+10], start=180, end=360, fill=rc, width=4)
    if pid == "mogu" and stage >= 4:  # 孢子光点
        for px_, py_ in ((-1.05, -0.5), (1.0, -0.8), (0.9, 0.6)):
            d.ellipse([cx+w*px_-4, cyb+w*py_-4, cx+w*px_+4, cyb+w*py_+4], fill="#AED581")
    if pid == "jiguang" and stage >= 4:  # 光带
        d.arc([cx-w*1.3, cyb+0.2*w, cx+w*0.3, cyb+1.3*w], start=100, end=250, fill="#00E676", width=5)
    # ---- 萌兽系 ----
    if pid == "kabi" and stage >= 4:  # 叶子
        leaf(d, cx, cyb-w*1.05)
    if pid == "huansong" and stage >= 4:  # 面罩
        for fx in (-1, 1):
            d.ellipse([cx+fx*w*0.42-w*0.26, cyb-w*0.24, cx+fx*w*0.42+w*0.26, cyb+w*0.1], fill="#4E342E")
    if pid == "songshu" and stage >= 4:  # 大尾巴
        d.ellipse([cx+w*0.5, cyb+0.6*w, cx+w*1.6, cyb+1.7*w], fill=C["theme"], outline=C["out"])
        d.ellipse([cx+w*0.8, cyb+0.85*w, cx+w*1.35, cyb+1.45*w], fill="#FFD9C8")
    if pid == "shutai" and stage >= 4:  # 小石头
        d.ellipse([cx+w*0.55, cyb+1.35*w, cx+w*1.0, cyb+1.35*w+w*0.45], fill="#B0BEC5", outline="#78909C")
    if pid == "kaola" and stage >= 4:  # 大鼻子
        d.ellipse([cx-w*0.1, cyb+w*0.18, cx+w*0.1, cyb+w*0.4], fill="#424242")
    if pid == "pengqie" and stage >= 4:  # 橙色喙+翅膀
        d.ellipse([cx-w*0.14, cyb+w*0.1, cx+w*0.14, cyb+w*0.34], fill="#FFB74D", outline="#EF8C1A")
        for fx in (-1, 1):
            d.ellipse([cx+fx*w*0.95-w*0.18, cyb+0.9*w, cx+fx*w*0.95+w*0.18, cyb+1.5*w], fill="#37474F")
    if pid == "yaya" and stage >= 4:  # 鸭嘴
        d.ellipse([cx-w*0.2, cyb+w*0.12, cx+w*0.2, cyb+w*0.4], fill="#FF8F00", outline="#EF6C00")
    if pid == "biandelong" and stage >= 4:  # 卷尾
        d.arc([cx+w*0.5, cyb+0.8*w, cx+w*1.3, cyb+1.6*w], start=0, end=270, fill=C["theme"], width=8)
    if pid == "shulan" and stage >= 4:  # 树枝
        d.rectangle([cx-w*1.3, cyb+1.1*w, cx+w*1.3, cyb+1.1*w+w*0.16], fill="#8D6E63", outline="#5D4037")
    if pid == "kongque" and stage >= 4:  # 尾屏
        d.pieslice([cx-w*1.4, cyb+0.3*w, cx+w*1.4, cyb+2.1*w], start=0, end=180, fill=C["theme"], outline=C["out"])
        for dx in (-1.0, -0.5, 0.0, 0.5, 1.0):
            d.ellipse([cx+dx*w*1.1-w*0.09, cyb+1.05*w, cx+dx*w*1.1+w*0.09, cyb+1.05*w+w*0.18], fill="#01579B")
    if pid == "maotouying" and stage >= 4:  # 羽簇
        for fx in (-1, 1):
            d.ellipse([cx+fx*w*0.9-w*0.16, cyb-w*0.5, cx+fx*w*0.9+w*0.16, cyb-w*0.18], fill=C["theme"])
    if pid == "haiyun" and stage >= 4:  # 背鳍+鼻管
        d.polygon([(cx-w*0.5, cyb+w*0.75), (cx, cyb+w*1.3), (cx+w*0.5, cyb+w*0.75)], fill=C["body"], outline=C["out"])
    if pid == "xuebao" and stage >= 4:  # 斑点
        for px_, py_ in ((-0.5, -0.3), (0.4, -0.45), (-0.35, 1.2), (0.5, 1.1), (0.0, -0.55)):
            d.ellipse([cx+w*px_-4, cyb+w*py_-4, cx+w*px_+4, cyb+w*py_+4], fill="#78909C")
    if pid == "xiaozhu" and stage >= 4:  # 蜂蜜罐
        d.rounded_rectangle([cx+w*0.5, cyb+1.25*w, cx+w*1.05, cyb+1.25*w+w*0.5], radius=8, fill="#FFB300", outline="#FF8F00")
        d.rectangle([cx+w*0.5, cyb+1.25*w, cx+w*1.05, cyb+1.25*w+w*0.1], fill="#8D6E63")
    if pid == "nianshou" and stage >= 4:  # 红帽子
        d.polygon([(cx-w*0.45, cyb-w*0.92), (cx, cyb-w*1.5), (cx+w*0.45, cyb-w*0.92)], fill="#D32F2F", outline="#8E1B18")
        d.ellipse([cx-8, cyb-w*1.55, cx+8, cyb-w*1.39], fill="#FFD54F")
    # ---- 节日限定 ----
    if pid == "huadengtutu" and stage >= 4:  # 小灯笼
        d.rounded_rectangle([cx+w*0.7, cyb+0.4*w, cx+w*1.15, cyb+1.1*w], radius=10, fill="#E53935", outline="#B71C1C")
        d.line([(cx+w*0.92, cyb+0.4*w), (cx+w*0.92, cyb+0.25*w)], fill="#C9A227", width=3)
        d.rectangle([cx+w*0.8, cyb+1.1*w, cx+w*1.04, cyb+1.1*w+w*0.08], fill="#FFD54F")
    if pid == "xiaolongzhou" and stage >= 4:  # 船桨
        d.line([(cx+w*0.8, cyb+0.6*w), (cx+w*1.3, cyb+1.3*w)], fill="#8D6E63", width=5)
        d.ellipse([cx+w*1.2, cyb+1.2*w, cx+w*1.5, cyb+1.45*w], fill="#A1887F", outline="#6D4C41")
        d.arc([cx-w*1.2, cyb+1.3*w, cx+w*1.2, cyb+1.9*w], start=0, end=180, fill="#4FC3F7", width=4)
    if pid == "lingdangtu" and stage >= 4:  # 围巾+铃铛
        d.pieslice([cx-w-6, cyb+w*0.55, cx+w+6, cyb+w*1.05], start=10, end=170, fill="#E53935")
        d.ellipse([cx+w*0.55, cyb-w*0.95, cx+w*0.95, cyb-w*0.55], fill="#FFD54F", outline="#C9A227")
        d.line([(cx+w*0.75, cyb-w*0.95), (cx+w*0.75, cyb-w*0.55)], fill="#C9A227", width=2)
    if pid == "jinli" and stage >= 4:  # 鳞片纹+福字头
        for px_, py_ in ((-0.4, 0.2), (0.3, 0.1), (-0.1, 0.5)):
            d.arc([cx+w*px_-8, cyb+w*py_-8, cx+w*px_+8, cyb+w*py_+8], start=0, end=360, fill="#FFB300", width=3)
    if pid == "muma" and stage >= 4:  # 尾花
        for ang in range(0, 360, 72):
            x, y = cx+w*0.95+w*0.16*math.cos(math.radians(ang)), cyb+1.3*w+w*0.16*math.sin(math.radians(ang))
            d.ellipse([x-6, y-8, x+6, y+8], fill="#F48FB1", outline="#E91E63")
        d.ellipse([cx+w*0.95-4, cyb+1.3*w-4, cx+w*0.95+4, cyb+1.3*w+4], fill="#FFEB3B")
    if pid == "tangshou" and stage >= 4:  # 螺旋糖纹
        d.arc([cx-w*0.5, cyb+0.9*w, cx+w*0.2, cyb+1.6*w], start=0, end=300, fill="#FFFFFF", width=4)
        star_clip(d, cx-w*0.95, cyb+1.1*w, 9*scale, "#FFD54F", "#C9A227")


def render_body_pet(pid, stage, out_dir):
    C = BODY_PETS[pid]
    img = Image.new("RGBA", (S, S), (0, 0, 0, 0))
    d = ImageDraw.Draw(img)
    theme = C["theme"]

    if stage == 1:
        shadow(d, w=70, a=30)
        d.ellipse([CX-88, CY-120, CX+88, CY+100], fill=C["body"], outline=C["out"], width=5)
        d.ellipse([CX-46, CY-12, CX+46, CY+92], fill=C["belly"])
        egg_deco(d, CX, CY-10, 88, 110, theme, pattern={"gungun": "dots", "long-baolong": "wave",
                                                         "guang-huoxing": "star", "qilin": "star",
                                                         "xinglong": "star", "xiaowushi": "dots",
                                                         "yutu": "wave", "nezha": "dots"}.get(pid, "dots"))
        face(d, CX, CY-10, 88, 110, C, closed=True, smile=False)
        d.text((CX+95, CY-120), "z", fill=C["out"])
    elif stage == 2:
        shadow(d, w=78, a=32)
        d.ellipse([CX-90, CY-112, CX+90, CY+104], fill=C["body"], outline=C["out"], width=5)
        d.line([(CX-58, CY-56), (CX-38, CY-34), (CX-50, CY-16), (CX-28, CY-2)], fill=C["out"], width=4)
        d.line([(CX+56, CY-44), (CX+38, CY-26), (CX+52, CY-6)], fill=C["out"], width=4)
        # 探头
        hx, hy, hr = CX+8, CY-128, 46
        d.ellipse([hx-hr, hy-hr, hx+hr, hy+hr], fill=C["body"], outline=C["out"], width=5)
        draw_ears(d, C["ears"], hx, hy, hr, C)
        if pid == "gungun":
            for fx in (-1, 1):
                d.ellipse([hx+fx*hr*0.4-hr*0.2, hy-hr*0.05, hx+fx*hr*0.4+hr*0.2, hy+hr*0.22], fill="#3A3A3A")
        face(d, hx, hy, hr*1.3, hr*1.3, C, closed=False)
    else:
        scale = {3: 0.62, 4: 0.72, 5: 0.82, 6: 0.92, 7: 1.0, 8: 1.05}[stage]
        feat = C.get("body_feat")
        if feat == "small":
            scale *= 0.85
        float_y = 26 if stage >= 7 else 0
        shadow(d, w=int(95*scale), a=34 if stage < 7 else 22)
        if stage >= 8:
            rays(img, CY-float_y-30, theme, n=16, r0=150, r1=255, a=80)
            d = ImageDraw.Draw(img)
            sparkles(d, CY-float_y-30, "#FFFFFF", 8, seed=stage, r0=165, r1=240)
        if stage == 7:
            aura(d, CY-float_y-30, 165, "#FFE082", a=80)
            d = ImageDraw.Draw(img)
        # 身体（小）+ 头（大）
        cx = CX
        head_r = 68*scale
        body_w, body_h = 66*scale, 50*scale
        if feat == "tall_neck":
            body_h *= 1.45
        body_cy = CY - 10*scale + 70*scale - float_y
        head_cy = body_cy - body_h*0.8 - head_r*0.72
        d.ellipse([cx-body_w, body_cy-body_h, cx+body_w, body_cy+body_h], fill=C["body"], outline=C["out"], width=max(4, int(6*scale)))
        if feat in ("sail", "plates_round", "plates_rect", "ghost", "jelly", "cloud_puff"):
            body_feat_deco(pid, d, feat, cx, body_cy, body_w, body_h, scale)
        d.ellipse([cx-head_r, head_cy-head_r, cx+head_r, head_cy+head_r], fill=C["body"], outline=C["out"], width=max(4, int(6*scale)))
        if pid == "gungun":
            panda_patches(d, cx, head_cy, head_r)
        draw_ears(d, C["ears"], cx, head_cy, head_r, C)
        face(d, cx, head_cy, head_r, head_r, C, closed=False)
        # 手臂/脚
        if feat not in ("ghost", "jelly", "cloud_puff"):
            for fx in (-1, 1):
                d.ellipse([cx+fx*body_w*0.75-14*scale, body_cy+body_h*0.5-10*scale, cx+fx*body_w*0.75+14*scale, body_cy+body_h*0.5+14*scale], fill=C["out"])
        # 装饰升级
        if stage >= 4:
            special_deco(pid, d, cx, head_cy, head_r, head_r, scale, stage)
            if C.get("emblem"):
                draw_emblem(d, cx, body_cy + body_h*0.22, scale, C["emblem"], C["theme"], C["out"])
        if stage >= 5:
            star_clip(d, cx+head_r*0.6, head_cy-head_r*0.75, 12*scale, "#FFD54F")
        if stage >= 6:
            aura(d, head_cy, int(130*scale), "#FFE082", a=50)
        if stage >= 7:
            for fx in (-1, 1):
                d.polygon([(cx+fx*head_r*0.9, head_cy-10), (cx+fx*(head_r*1.6), head_cy-46), (cx+fx*head_r*1.4, head_cy+26)],
                          fill="#FFFFFF", outline=theme)
        if stage >= 8:
            crown(d, cx, head_cy-head_r-16, 0.9*scale)

    os.makedirs(out_dir, exist_ok=True)
    img.save(os.path.join(out_dir, f"stage{stage}.png"))


if __name__ == "__main__":
    def _render_batch(pids):
        for pid in pids:
            out_dir = os.path.join(IMG_ROOT, pid)
            for st in range(1, 9):
                render_body_pet(pid, st, out_dir)
            open(os.path.join(out_dir, ".source"), "w").write("placeholder")
            print(f"[ok] {pid} 8 stages -> {out_dir}")

    if len(sys.argv) > 1 and sys.argv[1] == "--batch2":
        _render_batch(BATCH2)
    elif len(sys.argv) > 1 and sys.argv[1] == "--batch3b":
        _render_batch(BATCH3_GUANG)
    elif len(sys.argv) > 1 and sys.argv[1] == "--batch3c":
        _render_batch(BATCH3_DINO)
    elif len(sys.argv) > 1 and sys.argv[1] == "--batch5":
        _render_batch(BATCH5_GUOCHAO)
    elif len(sys.argv) > 1 and sys.argv[1] == "--batch6":
        _render_batch(BATCH6_XIAN)
    elif len(sys.argv) > 1 and sys.argv[1] == "--batch7":
        _render_batch(BATCH7_MENG)
    elif len(sys.argv) > 1 and sys.argv[1] == "--batch8":
        _render_batch(BATCH8_JIERI)
    elif len(sys.argv) > 1 and sys.argv[1] in BODY_PETS:
        pid = sys.argv[1]
        out_dir = os.path.join(IMG_ROOT, pid)
        for st in range(1, 9):
            render_body_pet(pid, st, out_dir)
        open(os.path.join(out_dir, ".source"), "w").write("placeholder")
        print(f"[ok] {pid}")
    else:
        main()
