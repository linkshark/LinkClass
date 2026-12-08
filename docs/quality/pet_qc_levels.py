#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""pet_qc_levels.py — 补齐 pet_qc.py 缺的两个口径（quality2，12-03 夜）

背景（为什么需要这个文件）：
  口径被写成「detail_lv8≥445 / 无感台阶≥12」，但 docs/quality/pet_qc.py 里
    · detail = 8 个等级的【平均值】，且是【alpha bbox 裁剪后】再算 → 全体 126 只最低 671.9，
      所以 "≥445" 对它恒真（126/126 通过），分数线形同不存在；
    · 台阶只有 lv1↔lv8 一个端点差（evo），**没有相邻等级台阶** → "无感台阶" 根本算不出来。
  结论：那两条分数线不是这个工具算出来的，也无法用它复核。本文件把缺的口径补上：
    detail_lv8_crop / detail_lv8_raw（看 445 到底对应哪个口径）
    step_min / step_mean（相邻等级台阶，1..7 共 7 步）—— "无感台阶" 的正确算法
  只读，不改任何素材；输出 /tmp/pet_levels.pkl。
"""
import os, pickle, sys
import numpy as np
from PIL import Image

PETS = os.environ.get('PETS_DIR', '/Users/shark/develop/ClassAnimal/public/pets')
ALPHA_T = 20


def _load(id_, lv):
    p = f'{PETS}/{id_}/lv{lv}.png'
    if not os.path.exists(p):
        return None
    return np.asarray(Image.open(p).convert('RGBA')).astype(np.float32)


def _lap_var(gray):
    lap = (4 * gray[1:-1, 1:-1] - gray[:-2, 1:-1] - gray[2:, 1:-1]
           - gray[1:-1, :-2] - gray[1:-1, 2:])
    return float(lap.var())


def detail_lv8_crop(a):
    """lv8 精细度：alpha bbox 裁剪 → 白底合成 → 128 归一（与 pet_qc.py 同口径，只是不平均 8 级）"""
    al = a[..., 3]; mask = al > ALPHA_T
    if mask.sum() < 100:
        return 0.0
    ys, xs = np.where(mask)
    box = a[int(ys.min()):ys.max() + 1, int(xs.min()):xs.max() + 1]
    rgb = box[..., :3] * (box[..., 3:4] / 255) + 255 * (1 - box[..., 3:4] / 255)
    small = np.array(Image.fromarray(rgb.astype('uint8')).resize((128, 128))).astype(np.float32)
    return _lap_var(small.mean(-1))


def detail_lv8_raw(a):
    """lv8 精细度：不裁剪，整张 512 画布直接算（留白会把方差压低 → 数量级在几百，怀疑 445 是这个口径）"""
    rgb = a[..., :3] * (a[..., 3:4] / 255) + 255 * (1 - a[..., 3:4] / 255)
    small = np.array(Image.fromarray(rgb.astype('uint8')).resize((128, 128))).astype(np.float32)
    return _lap_var(small.mean(-1))


def steps(id_):
    """相邻等级台阶 lv_n → lv_n+1（alpha 裁剪 → 96 归一 → 平均绝对差）= “无感台阶” 的正确口径"""
    out = []
    for n in range(1, 8):
        a, b = _load(id_, n), _load(id_, n + 1)
        if a is None or b is None:
            return None

        def crop(x):
            al = x[..., 3]; m = al > ALPHA_T
            if m.sum() < 100:
                m = np.ones_like(al, dtype=bool); m[0, 0] = True
            ys, xs = np.where(m)
            c = x[int(ys.min()):ys.max() + 1, int(xs.min()):xs.max() + 1]
            r = np.array(Image.fromarray(c.astype('uint8')).resize((96, 96))).astype(np.float32)
            return r[..., :3] * (r[..., 3:4] / 255) + 255 * (1 - r[..., 3:4] / 255)
        out.append(float(np.abs(crop(a) - crop(b)).mean()))
    return out


def main():
    ids = sorted(d for d in os.listdir(PETS) if not d.startswith('_') and os.path.isdir(f'{PETS}/{d}'))
    rows = {}
    for i in ids:
        a8 = _load(i, 8)
        if a8 is None:
            rows[i] = dict(broken=True); continue
        st = steps(i)
        rows[i] = dict(broken=False,
                       d8crop=detail_lv8_crop(a8),
                       d8raw=detail_lv8_raw(a8),
                       step_min=(min(st) if st else None),
                       step_mean=(float(np.mean(st)) if st else None),
                       steps=st)
    pickle.dump(rows, open('/tmp/pet_levels.pkl', 'wb'))

    ok = [r for r in rows.values() if not r['broken']]
    for key in ('d8crop', 'd8raw'):
        v = np.array([r[key] for r in ok])
        print(f'{key:<7} 分位 10/25/50/75/90:', *np.percentile(v, [10, 25, 50, 75, 90]).round(0),
              ' min %.0f max %.0f' % (v.min(), v.max()))
    sm = np.array([r['step_min'] for r in ok if r['step_min'] is not None])
    print('step_min 分位 10/25/50/75/90:', *np.percentile(sm, [10, 25, 50, 75, 90]).round(1),
          ' min %.1f' % sm.min())
    for th in (445,):
        for key in ('d8crop', 'd8raw'):
            print(f'  分数线 {key}>={th} → 通过 {sum(1 for r in ok if r[key] >= th)}/{len(ok)}')
    for th in (12,):
        print(f'  分数线 step_min>={th} → 通过 {sum(1 for r in ok if (r["step_min"] or 0) >= th)}/{len(ok)}')
    return rows


if __name__ == '__main__':
    main()
