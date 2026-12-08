# docs/status-pets.md — 宠物图鉴与素材管线状态

> owner: pet-artist · 更新: 2026-12-03 02:35 · 任务: task-4 / task-7 / task-15

## 0. 总览（TL;DR）

| 项 | 状态 |
|---|---|
| catalog.json v2.0（126 只 = 上游 26 + 新设计 100，7 大系列） | ✅ 定稿 |
| 每只 8 级**命名进化链**（task-15 核心要求） | ✅ 126×8 全量，无重名 |
| 进化阈值 levelThresholds=[25,40,60,80,110,150,200]（第一天全班破壳） | ✅ 在 catalog 里，core-dev/task-16 读它 |
| 首批素材：蛋仔星球 8 只 × 8 阶段（默认系列） | ✅ 已落地（占位 chibi 渲染器，透明底 512×512），已同步 public/pets/ |
| batch2 跨系列旗舰 8 只 × 8 阶段（滚滚/霸王龙/光之巨人·火星/麒麟/星龙/小舞狮/玉兔/哪吒） | ✅ 已落地（占位），已同步 public/pets/ |
| 上游 208 张白底 → 透明底（task-7, P1） | ✅ 完成：rembg 迁移 208/208 + 角部碎片清理 3 张，全量四角 alpha 校验 PASS |
| preview.html（系列筛选+稀有度+等级滑条+进化链 modal+深链） | ✅ 截图验证通过 |
| style-guide.md / collection-plan.md v2 / prompts/ | ✅ |
| 蛋仔星球全系列 12 只 × 8 阶段（默认系列） | ✅ 完成 |
| 光之巨人全系列 12 只 × 8 阶段 | ✅ 完成（emblem 胸口核心 9 种造型, 目检 3 张通过） |
| 恐龙战队全系列 12 只 × 8 阶段 | ✅ 完成（男孩向 2/3） |
| 国潮神兽全系列 15 只素材 | ✅ 完成（自研 12 + 旗舰 3；男孩向 3/3 全部出完） |
| 仙子魔法全系列 15 只素材 | ✅ 完成（女孩向，数量/酷炫度对齐男孩向） |

## 1. 素材现状（占位 vs 自研 vs 上游）

- **上游 26 只**（public/pets/）：FLUX.1-dev 生成（上游自带，质量尚可、Q 版 chibi），**208 张已 rembg 迁移透明底**（原白底备份在 `public/pets/_backup_white/`，git 可回滚）。应用引用零改动（覆盖原路径）。
- **占位 8 只**（assets/pets/images/，`source=placeholder`）：蛋仔星球 batch1——dazi-mochi 软软蛋 / dazi-bingfeng 冰冰蛋 / dazi-huoshan 火火蛋 / dazi-cainbow 彩虹蛋 / dazi-xingxing 星星蛋 / dazi-qingji 薄荷蛋 / dazi-ningmeng 柠檬蛋 / dazi-paopao 泡泡蛋，各 8 阶段，PIL 程序化 chibi 渲染（render_chibi.py），风格 100% 统一、透明底达标。
- **AI 自研**：0 只（本机图像生成配额当日耗尽，见 §4 升级路径）。
- preview 页角标区分：`上游` / `占位` / `AI` / `规划中`。

## 2. core-dev 适配说明（catalog v2 → 前端）

catalog.json 与上游 `src/data/pets.ts` 的 `PetType` **结构兼容**（id/name/category/image/levelImages 原样保留），扩展字段直接消费：

| 字段 | 用途 |
|---|---|
| `series` + 顶层 `series`（meta：emoji/default/desc） | 前端按 7 系列分组筛选；**蛋仔星球是默认系列**（领养页/大屏首选展示，meta.default=true） |
| `stageNames[0..7]` | 每只专属命名进化链：宠物卡显示当前阶段名 `stageNames[level-1]`，升级动效播新阶段名 |
| `levelThresholds`（顶层数组） | task-16 进化节奏数据驱动，**不要硬编码**；stage1→2=25 分 |
| `rarity`（普通/精良/史诗/传说） | 稀有度徽章 + 未来抽卡权重 60/25/12/3 |
| `festival {name,term,month}` | 节日限定按学期开关（仅 8 只节日宠物有值） |
| `stagesDone` | 素材完成度（0-8），未出图的系列先隐藏或显示"敬请期待" |
| `source` | upstream/placeholder/ai/planned |

- **零改动加载**：`assets/pets/pets.ts`（build_catalog 生成）可直接替换 src/data/pets.ts 的 PET_TYPES 数组；图片统一走 `public/pets/{id}/lv{1..8}.png`（新素材用 `build_catalog.py --copy-public` 同步）。
- 上游 26 只的 series/stageNames 也已补全（萌兽系 19 / 国潮神兽 5 / 仙子魔法 2），catalog 里可直接查。

## 3. task-7 迁移范围与验收

- 范围：`public/pets/{26 id}/lv{1..8}.png` 共 208 张，白底无 alpha → rembg(u2net) 抠图 → 透明底 RGBA，**覆盖原路径**（PetImage rounded-full 圆形裁切下不再有白圆盘）。
- 备份：`public/pets/_backup_white/`（208 张原图，建议 gitignore；git 历史也有基线可回滚）。
- 角部残留：rembg_migrate 后 3 张（bichon lv4 / ragdoll-cat lv5 / unicorn lv6）四角有浅色碎片，`rembg_corner_clean.py` 四角块泛洪清理后 **全量 208 张四角 alpha 校验 PASS**。
- 验收（quality 用）：`python3 scripts/pet_pipeline/rembg_migrate.py --check` 输出 `not transparent: 0/208`；混合展示截图见 `docs/pets/preview-*.png`。

## 4. AI 升级路径（占位 → 自研）

本机可用端点探测（2026-12-02/03 实测）：
- Gemini 免费 key（记忆库）：key 有效，但 **image 模型当日免费配额耗尽（429, limit:0）**——配额日级恢复，明天可重试。
- ~/.zshrc AI_KEY：OpenAI 格式，实测仅走 OpenRouter **LLM** 端点（12 模型，无图像模型）。
- 10.30.17.24:8007 new-api：LLM only。

管线已就绪（`generate.py` 待写最终版 / prompts/ 模板齐）：
1. Gemini 配额恢复 → `generate.py --backend gemini-direct --pets dazi-mochi,...`（nano-banana，基准立绘参考链，见 style-guide §3）。
2. 或充值 SiliconFlow/OpenRouter → 同命令换 `--backend openrouter --model google/gemini-2.5-flash-image`（~$0.003/张，100 张全量 <¥20）。
3. 传说/史诗用 gemini-3-pro-image（$0.000002/token），普通/精良用 2.5-flash-image。
4. 替换后重跑 `build_catalog.py`，.source 标 ai，preview 角标自动变 AI。

## 5. 文件清单

```
assets/pets/catalog.json          # v2.0 图鉴（126 只，7 系列，命名链，阈值）
assets/pets/pets.ts               # 生成物：可直接替换上游 PET_TYPES
assets/pets/images/{id}/stage{1..8}.png + .source   # 自研/占位素材
scripts/pet_pipeline/
  build_catalog.py                # 生成 catalog/pets.ts/preview-data（校验 8 阶段齐全）
  chains.py                       # 命名进化链（系列模板+手撰）
  render_chibi.py                 # 占位 chibi 渲染器（蛋仔星球已支持，其余系列扩展中）
  rembg_migrate.py                # task-7 上游白底→透明底迁移（已完成）
  rembg_corner_clean.py           # task-7 补充：四角碎片泛洪清理（已完成）
  preview.html + preview-data.js  # 审阅页（深链 ?series=&lv=&pet=）
  prompts/{style,stage-rules,README}  # AI 生成提示词模板
  seed/new_pets_v2.json           # 100 只新设计数据源
docs/pets/{style-guide,collection-plan}.md + docs/pets/preview-{all,danzi,modal-chain}.png（验收截图）
```

## 6. 待办 / 风险

- [x] 男孩向系列素材：光之巨人 12/恐龙 12/国潮 15 全齐
- [x] 女孩向：仙子魔法 15/15 完成
- [x] 萌兽系 24/24 完成（含上游 19 只 = 全 43 只素材齐）
- [x] 节日限定 8/8 + 年兽补漏 → **126/126 素材全部齐全**（2026-12-03 09:15）
- [ ] M4: AI 配额恢复后占位→自研替换（默认系列蛋仔优先）
- [ ] AI 配额恢复后蛋仔星球占位 → 自研替换（默认系列必须最先换）
- [ ] 上游 26 只命名链为模板生成（可接受，M4 后逐只精修旗舰）
- 风险：占位与上游 FLUX 图风格接近但线条更简，同屏混排 quality 若一票否决 → AI 替换蛋仔星球即可解决（其余系列出图后自然趋同）。
