#!/usr/bin/env python3
"""build_catalog.py — 扫描素材目录，合并上游宠物，生成 catalog.json / preview-data.js / pets.ts。

用法:
  python3 build_catalog.py                # 生成 assets/pets/catalog.json + preview-data.js + assets/pets/pets.ts
  python3 build_catalog.py --copy-public  # 额外把新素材 stage{i}.png 复制到 public/pets/{id}/lv{i}.png
  python3 build_catalog.py --check-only   # 只做校验，不写文件

数据来源:
  1) 上游仓库 src/data/pets.ts 里的 PET_TYPES（以仓库内文件为准）
  2) scripts/pet_pipeline/seed/new_pets_v2.json（7 大系列新图鉴设计，task-15）
  3) scripts/pet_pipeline/chains.py（每只 8 级命名进化链）
  4) assets/pets/images/{id}/stage{1..8}.png（实际素材，用于校验 + 来源标记 .source）

输出 schema 与上游 PetType 兼容: {id, name, category, image, levelImages}，
扩展字段（series/rarity/stageNames/lore/source/festival/batch/stagesDone）附加在同一条目里，
上游代码不识别时会被自然忽略。
"""
import json
import os
import re
import shutil
import sys
from datetime import datetime

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
import chains  # noqa: E402

REPO = os.path.abspath(os.path.join(os.path.dirname(__file__), "..", ".."))
SEED = os.path.join(os.path.dirname(__file__), "seed", "new_pets_v2.json")
IMG_ROOT = os.path.join(REPO, "assets", "pets", "images")
CATALOG_OUT = os.path.join(REPO, "assets", "pets", "catalog.json")
PREVIEW_DATA = os.path.join(os.path.dirname(__file__), "preview-data.js")
PETS_TS_OUT = os.path.join(REPO, "assets", "pets", "pets.ts")
UPSTREAM_TS = os.path.join(REPO, "src", "data", "pets.ts")

# 7 大系列（task-15，用户拍板）
SERIES_META = {
    "蛋仔星球": {"emoji": "🥚", "default": True, "desc": "默认系列：圆滚滚蛋形角色，颜色/装扮区分，男女通吃，与蛋→进化机制天然契合。"},
    "光之巨人": {"emoji": "⚡", "default": False, "desc": "致敬光之巨人的原创系列：胶囊→少年光之战士→巨人形态，命名『光之巨人·X』，致敬不复刻。"},
    "恐龙战队": {"emoji": "🦖", "default": False, "desc": "蛋→幼龙→暴龙，进化链最顺。"},
    "萌兽系": {"emoji": "🐯", "default": False, "desc": "柴犬/卡皮巴拉/熊猫/柯尔鸭/猫，基本盘。"},
    "国潮神兽": {"emoji": "🐉", "default": False, "desc": "青龙/朱雀/麒麟/貔貅/年兽/哪吒/白泽，国产差异化。"},
    "仙子魔法": {"emoji": "🧚", "default": False, "desc": "女孩向：数量与酷炫度与男孩向系列相当。"},
    "节日限定": {"emoji": "🎊", "default": False, "desc": "舞狮/玉兔/花灯等，老师按学期开关。"},
}
SERIES_ORDER = ["蛋仔星球", "光之巨人", "恐龙战队", "萌兽系", "国潮神兽", "仙子魔法", "节日限定"]

# 系列 -> 上游 category（'normal' | 'mythical'），保持上游字段兼容
SERIES_TO_CATEGORY = {
    "蛋仔星球": "normal", "萌兽系": "normal", "恐龙战队": "normal", "节日限定": "normal",
    "光之巨人": "mythical", "国潮神兽": "mythical", "仙子魔法": "mythical",
}

# 8 级阈值建议（task-16 进化节奏用；stage1→2 = 25 分，支持『第一天全班破壳』）
LEVEL_THRESHOLDS = [25, 40, 60, 80, 110, 150, 200]  # 每级所需增量，累计 665

# 上游 26 种的系列 / 稀有度 / 一句话设定（基线数据，可改）
UPSTREAM_META = {
    "west-highland":  ("萌兽系", "精良", "卷毛小绅士，出门自带蓬蓬头。"),
    "bichon":         ("萌兽系", "精良", "棉花糖成精，舔一口全是甜。"),
    "border-collie":  ("萌兽系", "精良", "智商天花板，作业本永远它先翻到。"),
    "shiba":          ("萌兽系", "普通", "微笑天使，拆家时也是微笑。"),
    "golden-retriever": ("萌兽系", "普通", "接球接作业两不误，尾巴是节拍器。"),
    "samoyed":        ("萌兽系", "精良", "笑容雪白雪白，冬天不暖手但暖心。"),
    "husky":          ("萌兽系", "普通", "一开口全班安静，因为它开始二了。"),
    "tabby-cat":      ("萌兽系", "普通", "条纹是它的花纹，瞌睡是它的特长。"),
    "persian-cat":    ("萌兽系", "普通", "贵族气质，趴着就是全班最贵。"),
    "ragdoll-cat":    ("萌兽系", "精良", "一抱就软的布偶，抱走作业都心甘情愿。"),
    "orange-cat":     ("萌兽系", "普通", "十只橘猫九只胖，剩下那只还在长。"),
    "lop-rabbit":     ("萌兽系", "精良", "耳朵垂下来，烦恼也跟着垂下来。"),
    "angora-rabbit":  ("萌兽系", "普通", "毛多到自带围巾，秋天不用加衣。"),
    "hamster":        ("萌兽系", "普通", "腮帮子永远鼓鼓，装得下整个课间。"),
    "winter-hamster": ("萌兽系", "普通", "白毛小仓鼠，冬天是它的旺季。"),
    "call-duck":      ("萌兽系", "普通", "柯尔鸭嘎嘎叫，排队永远站第一。"),
    "alpaca":         ("萌兽系", "精良", "脖子长长的温柔，打嗝时全是星星。"),
    "red-panda":      ("萌兽系", "精良", "尾巴一圈一圈，开心一圈加一圈。"),
    "corgi":          ("萌兽系", "精良", "小短腿大能量，冲刺像一坨飞饼。"),
    "white-tiger":    ("国潮神兽", "史诗", "雪岭白虎，一声吼，全班坐正。"),
    "unicorn":        ("仙子魔法", "史诗", "独角兽走过，错题本自动变干净。"),
    "azure-dragon":   ("国潮神兽", "史诗", "东方青龙，云里来雨里去，考试加油靠它。"),
    "vermilion-bird": ("国潮神兽", "史诗", "南方朱雀，翅膀一扇，作业全做完。"),
    "succulent-spirit": ("仙子魔法", "普通", "多肉精灵，胖嘟嘟的很安心，浇水就是投喂。"),
    "pixiu":          ("国潮神兽", "史诗", "貔貅只进不出，零花钱安全感拉满。"),
    "suanni":         ("国潮神兽", "史诗", "狻猊爱静坐，比值日生还守纪律。"),
}

RARITY_ORDER = ["普通", "精良", "史诗", "传说"]


def parse_upstream_pets():
    """上游 26 只宠物。优先从仓库内 src/data/pets.ts 解析；
    pets.ts 被 core-dev 重构为 import catalog.json（无硬编码条目）后，
    回退到静态基线表（来自上游 baseline commit，以仓库 git 历史为准）。"""
    entries = []
    if os.path.exists(UPSTREAM_TS):
        src = open(UPSTREAM_TS, encoding="utf-8").read()
        entries = re.findall(
            r"\{\s*id:\s*'([^']+)'\s*,\s*name:\s*'([^']+)'\s*,\s*category:\s*'([^']+)'",
            src,
        )
    if len(entries) < 20:
        entries = [
            ("west-highland", "西高地", "normal"), ("bichon", "比熊", "normal"),
            ("border-collie", "边牧", "normal"), ("shiba", "柴犬", "normal"),
            ("golden-retriever", "金毛", "normal"), ("samoyed", "萨摩耶", "normal"),
            ("husky", "哈士奇", "normal"), ("tabby-cat", "虎斑猫", "normal"),
            ("persian-cat", "波斯猫", "normal"), ("ragdoll-cat", "布偶猫", "normal"),
            ("orange-cat", "橘猫", "normal"), ("lop-rabbit", "垂耳兔", "normal"),
            ("angora-rabbit", "安哥拉兔", "normal"), ("hamster", "仓鼠", "normal"),
            ("winter-hamster", "银狐仓鼠", "normal"), ("call-duck", "柯尔鸭", "normal"),
            ("alpaca", "羊驼", "normal"), ("red-panda", "小熊猫", "normal"),
            ("corgi", "柯基", "normal"), ("white-tiger", "白虎", "mythical"),
            ("unicorn", "独角兽", "mythical"), ("azure-dragon", "青龙", "mythical"),
            ("vermilion-bird", "朱雀", "mythical"), ("succulent-spirit", "多肉精灵", "mythical"),
            ("pixiu", "貔貅", "mythical"), ("suanni", "狻猊", "mythical"),
        ]
    out = []
    for pid, name, cat in entries:
        meta = UPSTREAM_META.get(pid, ("萌兽系", "普通", ""))
        out.append({
            "id": pid, "name": name, "category": cat,
            "series": meta[0], "rarity": meta[1], "lore": meta[2],
        })
    return out


def check_pet_images(pid):
    """检查 assets/pets/images/{pid}/ 的阶段齐全性，返回 (done, missing, invalid)。"""
    d = os.path.join(IMG_ROOT, pid)
    if not os.path.isdir(d):
        return 0, [f"stage{i}" for i in range(1, 9)], []
    done, invalid = 0, []
    from PIL import Image
    for i in range(1, 9):
        f = os.path.join(d, f"stage{i}.png")
        if os.path.exists(f):
            done += 1
            try:
                im = Image.open(f)
                if im.size != (512, 512):
                    invalid.append(f"stage{i}(size{im.size[0]}x{im.size[1]})")
            except Exception:
                invalid.append(f"stage{i}(broken)")
    try:
        for f in os.listdir(d):
            if not re.fullmatch(r"stage[1-8]\.png", f) and f not in (".source", "_reference.png"):
                invalid.append(f)
    except OSError:
        pass
    return done, [f"stage{i}" for i in range(1, 9) if not os.path.exists(os.path.join(d, f"stage{i}.png"))], invalid


def source_of(pid):
    m = os.path.join(IMG_ROOT, pid, ".source")
    if os.path.exists(m):
        return open(m).read().strip() or "placeholder"
    return "placeholder"


def build_pets():
    upstream = parse_upstream_pets()
    seed = json.load(open(SEED, encoding="utf-8"))
    new_ids = {p["id"] for p in seed}
    if {p["id"] for p in upstream} & new_ids:
        print("[warn] id 与上游冲突: %s" % ({p["id"] for p in upstream} & new_ids))

    pets = []
    for p in upstream:
        pets.append({
            "id": p["id"], "name": p["name"], "category": p["category"],
            "image": f"/pet-garden/pets/{p['id']}/lv1.png",
            "levelImages": {str(i): f"/pet-garden/pets/{p['id']}/lv{i}.png" for i in range(1, 9)},
            "series": p["series"], "rarity": p["rarity"],
            "stageNames": chains.get_chain(p["id"], p["series"], p["name"]),
            "lore": p["lore"], "source": "upstream", "festival": None, "batch": 0,
        })

    for p in seed:
        series = p["series"]
        done, missing, invalid = check_pet_images(p["id"])
        has_dir = os.path.isdir(os.path.join(IMG_ROOT, p["id"]))
        pets.append({
            "id": p["id"], "name": p["name"],
            "category": SERIES_TO_CATEGORY[series],
            "image": f"/pet-garden/pets/{p['id']}/lv1.png",
            "levelImages": {str(i): f"/pet-garden/pets/{p['id']}/lv{i}.png" for i in range(1, 9)},
            "series": series, "rarity": p["rarity"],
            "stageNames": chains.get_chain(p["id"], series, p["name"]),
            "lore": p["lore"],
            "source": source_of(p["id"]) if has_dir else "planned",
            "festival": p.get("festival"), "batch": p.get("batch", 9),
            "stagesDone": done if has_dir else 0,
            "_missing": missing, "_invalid": invalid,
        })
    return pets


def write_catalog(pets, check_only=False):
    stats = {"total": len(pets)}
    ser, rar = {}, {}
    for p in pets:
        ser[p["series"]] = ser.get(p["series"], 0) + 1
        rar[p["rarity"]] = rar.get(p["rarity"], 0) + 1
    stats["bySeries"] = {k: ser.get(k, 0) for k in SERIES_ORDER}
    stats["byRarity"] = {k: rar.get(k, 0) for k in RARITY_ORDER}
    stats["imagesReady"] = sum(1 for p in pets if p.get("stagesDone", 0) >= 8 or p["source"] == "upstream")
    stats["generatedAt"] = datetime.now().strftime("%Y-%m-%d %H:%M")

    problems = []
    for p in pets:
        if p.get("_invalid"):
            problems.append(f"{p['id']} 素材异常: {p['_invalid']}")
        if p.get("batch") == 1 and p.get("stagesDone", 0) < 8:
            problems.append(f"{p['id']} (batch1) 缺 {p['_missing']}")

    if not check_only:
        for p in pets:
            p.pop("_missing", None); p.pop("_invalid", None)
        os.makedirs(os.path.dirname(CATALOG_OUT), exist_ok=True)
        with open(CATALOG_OUT, "w", encoding="utf-8") as f:
            json.dump({
                "$comment": "ClassAnimal 宠物图鉴（task-15 七大系列版）。pets 数组与上游 PetType 结构兼容（id/name/category/image/levelImages），扩展字段可忽略。levelImages 指向 public/pets/{id}/lv{i}.png。stageNames = 每只专属 8 级命名进化链。",
                "version": "2.0",
                "series": SERIES_META,
                "levelThresholds": LEVEL_THRESHOLDS,
                "levelThresholdsNote": "每级所需积分增量（stage1→2=25，支持第一天全班破壳；task-16 进化节奏数据驱动读取此值）。上游旧值 [40,60,80,100,120,140,160]。",
                "stats": stats,
                "pets": pets,
            }, f, ensure_ascii=False, indent=2)
        write_preview_data(pets)
        write_pets_ts(pets)
        print(f"[ok] catalog -> {CATALOG_OUT}  ({stats['total']} 只)")
        print(f"     bySeries: {stats['bySeries']}")
        print(f"     byRarity: {stats['byRarity']}")
        print(f"[ok] preview-data -> {PREVIEW_DATA}")
        print(f"[ok] pets.ts 片段 -> {PETS_TS_OUT}")
    for x in problems:
        print("[check] " + x)
    if not problems:
        print("[check] 全部通过")
    return stats, problems


def write_preview_data(pets):
    """preview.html 用：图片路径相对 scripts/pet_pipeline/。"""
    rows = []
    for p in pets:
        pid = p["id"]
        if p["source"] == "upstream":
            abs_base = os.path.join(REPO, "public", "pets", pid)
            rel_base = "../../public/pets/" + pid
            pre = "lv"
        else:
            abs_base = os.path.join(IMG_ROOT, pid)
            rel_base = "../../assets/pets/images/" + pid
            pre = "stage"
        files = [os.path.exists(os.path.join(abs_base, f"{pre}{i}.png")) for i in range(1, 9)]
        rows.append({
            "id": pid, "name": p["name"], "series": p["series"], "rarity": p["rarity"],
            "lore": p["lore"], "source": p["source"], "stageNames": p["stageNames"],
            "festival": p.get("festival"),
            "stagesDone": sum(1 for ok in files if ok),
            "img": [f"{rel_base}/{pre}{i}.png" if ok else None for i, ok in enumerate(files, 1)],
        })
    with open(PREVIEW_DATA, "w", encoding="utf-8") as f:
        f.write("// 由 build_catalog.py 生成，勿手改\nwindow.PET_PREVIEW = ")
        json.dump(rows, f, ensure_ascii=False)
        f.write(";\n")


def write_pets_ts(pets):
    """生成可直接替换 src/data/pets.ts 中 PET_TYPES 的 TypeScript 片段（零改动加载）。"""
    lines = ["// 由 scripts/pet_pipeline/build_catalog.py 生成 —— 与 assets/pets/catalog.json 同步",
             "// 用法: 把本文件内容放进 src/data/pets.ts 替换 PET_TYPES 数组（或 import 后展开），零代码改动。",
             "export const PET_TYPES = ["]
    for p in pets:
        li = ", ".join(f'{i}:"/pet-garden/pets/{p["id"]}/lv{i}.png"' for i in range(1, 9))
        chain = " → ".join(p["stageNames"])
        lines.append(
            f'  // {p["name"]} [{p["series"]}/{p["rarity"]}] {chain}\n'
            + "  { id: '" + p["id"] + "', name: '" + p["name"] + "', category: '" + p["category"] + "', "
            + "image: '/pet-garden/pets/" + p["id"] + "/lv1.png', levelImages: { " + li + " } },")
    lines.append("] as const;")
    with open(PETS_TS_OUT, "w", encoding="utf-8") as f:
        f.write("\n".join(lines) + "\n")


def copy_public(pets):
    """把新素材 stage{i}.png 复制为 public/pets/{id}/lv{i}.png（应用直接可服务）。"""
    n = 0
    for p in pets:
        if p["source"] == "upstream":
            continue
        src_dir = os.path.join(IMG_ROOT, p["id"])
        if not os.path.isdir(src_dir):
            continue
        dst_dir = os.path.join(REPO, "public", "pets", p["id"])
        os.makedirs(dst_dir, exist_ok=True)
        for i in range(1, 9):
            s = os.path.join(src_dir, f"stage{i}.png")
            if os.path.exists(s):
                shutil.copy2(s, os.path.join(dst_dir, f"lv{i}.png"))
                n += 1
    print(f"[ok] 已同步 {n} 张到 public/pets/")
    return n


if __name__ == "__main__":
    args = sys.argv[1:]
    pets = build_pets()
    write_catalog(pets, check_only="--check-only" in args)
    if "--copy-public" in args:
        pets2 = build_pets()
        for p in pets2:
            p.pop("_missing", None); p.pop("_invalid", None)
        copy_public(pets2)
