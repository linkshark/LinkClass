#!/usr/bin/env python3
"""rembg_migrate.py — [task-7] 上游 public/pets/ 208 张白底图批量转透明底。

- 覆盖原路径（应用引用零改动），原图备份到 public/pets/_backup_white/（可 git 回滚）。
- 已透明（corner alpha=0）的文件自动跳过，支持断点续跑。
- 验收：迁移后抽检 20 张角像素 alpha=0、尺寸仍 512×512。

用法:
  python3 rembg_migrate.py           # 全量
  python3 rembg_migrate.py --check   # 只检查当前透明底状态
  python3 rembg_migrate.py --limit N # 只处理前 N 张（测试）
"""
import os
import sys
import shutil
import time
from PIL import Image

REPO = os.path.abspath(os.path.join(os.path.dirname(__file__), "..", ".."))
PETS_DIR = os.path.join(REPO, "public", "pets")
BACKUP_DIR = os.path.join(PETS_DIR, "_backup_white")


def is_transparent(path):
    try:
        im = Image.open(path)
        if im.mode not in ("RGBA", "LA"):
            if im.mode == "P" and "transparency" in im.info:
                im = im.convert("RGBA")
            else:
                return False
        if im.mode == "P":
            im = im.convert("RGBA")
        a = im.getpixel((3, 3))[3]
        return a == 0
    except Exception:
        return False


def migrate_one(path, sess):
    from rembg import remove
    im = Image.open(path).convert("RGB")
    out = remove(im, session=sess)
    out = out.convert("RGBA")
    # 保持 512×512
    if out.size != (512, 512):
        out = out.resize((512, 512), Image.LANCZOS)
    out.save(path)
    return out.getpixel((3, 3))[3]


def main():
    args = sys.argv[1:]
    files = []
    for pid in sorted(os.listdir(PETS_DIR)):
        d = os.path.join(PETS_DIR, pid)
        if not os.path.isdir(d) or pid.startswith("_"):
            continue
        for i in range(1, 9):
            f = os.path.join(d, f"lv{i}.png")
            if os.path.exists(f):
                files.append(f)
    print(f"total upstream images: {len(files)}")

    if "--check" in args:
        bad = [f for f in files if not is_transparent(f)]
        print(f"not transparent: {len(bad)}/{len(files)}")
        for f in bad[:20]:
            print("  ", os.path.relpath(f, REPO))
        return

    todo = [f for f in files if not is_transparent(f)]
    if "--limit" in args:
        n = int(args[args.index("--limit") + 1])
        todo = todo[:n]
    print(f"to migrate: {len(todo)}")
    if not todo:
        print("nothing to do (all transparent)")
        return

    os.makedirs(BACKUP_DIR, exist_ok=True)
    from rembg import new_session
    sess = new_session("u2net")
    t0 = time.time()
    ok, fail = 0, 0
    for i, f in enumerate(todo):
        rel = os.path.relpath(f, PETS_DIR).replace("/", "__")
        bp = os.path.join(BACKUP_DIR, rel)
        if not os.path.exists(bp):
            shutil.copy2(f, bp)
        try:
            a = migrate_one(f, sess)
            if a == 0:
                ok += 1
            else:
                fail += 1
                print(f"  [warn] corner alpha={a}: {f}")
        except Exception as e:
            fail += 1
            print(f"  [fail] {f}: {type(e).__name__} {str(e)[:120]}")
        if (i + 1) % 20 == 0:
            print(f"  progress {i+1}/{len(todo)} ({time.time()-t0:.0f}s)")
    print(f"done: ok={ok} fail={fail} in {time.time()-t0:.0f}s")
    print(f"backup: {BACKUP_DIR} ({len(os.listdir(BACKUP_DIR))} files)")


if __name__ == "__main__":
    main()
