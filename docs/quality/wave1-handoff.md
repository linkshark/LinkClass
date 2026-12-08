# wave1 精工返工交接单（pet-artist → pet-artist2）

> 写于 2026-12-03 14:30，工作区文件（不 commit）。唯一交接材料，按此执行。
> 门禁：`python3 docs/quality/pet_qc_levels.py`（全量）或单只 `python3 /tmp/qc_one.py <id>`（若不在则内联跑 pet_qc_levels 的 steps/detail 函数）。
> 双门禁：**detail_lv8(raw)≥445 且 step_min≥12**（相邻 7 级最小台阶）。每只交付格式：`<id> detail_lv8=xxx step_min=xx steps=[...] PASS`。
> 交付：8 张覆盖 `public/pets/<id>/lv1-8.png` → git add 成 commit（只 add 你的文件）→ 报数字给 lead。

## 一、wave1 状态总览（14 只）

| 状态 | 宠物 | 读数 |
|---|---|---|
| ✅ 已放行 | jiuweihu | d8crop=866 step_min=12.23（commit 68d94e8） |
| ✅ 已放行 | guang-chaohao | d8raw=593 step_min=12.5（commit 68d94e8） |
| ✅ 已放行 | fenghuang | d8raw=835 step_min=18.0（commit 1958340） |
| 🔧 WIP→✅ | xiezhi（原状态） | d8=462 ✅ / step_min=6.7 ❌（commit 2ec86d3，4 轮迭代，已按此方案修完） |
| ✅ 已放行 | xiezhi（pet-artist2 修复，12-03 15:13） | d8crop=694 d8raw=493 step_min=15.7（commit 3c9283d，见下"xiezhi 修复记录"） |
| ✅ 已放行 | nezha（pet-artist2，12-03 15:50） | d8crop=1594 d8raw=1511 step_min=19.4（commit 7601d07，首轮达标） |
| ✅ 已放行 | guang-huoxing（pet-artist2） | d8crop=588 d8raw=538 step_min=14.5（commit 1588528） |
| ✅ 已放行 | guang-suixing（pet-artist2） | d8crop=515 d8raw=496 step_min=14.7（commit 779034f） |
| ✅ 已放行 | guang-xingguang（pet-artist2） | d8crop=600 d8raw=558 step_min=17.0（commit 8edf05d） |
| ✅ 已放行 | guang-jixie（pet-artist2） | d8crop=591 d8raw=540 step_min=16.3（commit e79dd87） |
| ✅ 已放行 | guang-liangzi（pet-artist2） | d8crop=1218 d8raw=1177 step_min=16.3（commit a7e078c） |
| ⏳ 未开始 | dazi-huoshan, dazi-cainbow, dazi-xingxing, dazi-yaotang | — |

**剩余 11 只优先级**：xiezhi(修) → nezha → 光之巨人×5（jixie/suixing/huoxing/xingguang/liangzi）→ 蛋仔×4（huoshan/cainbow/xingxing/yaotang）

## 二、逐只形态方案（每级特征增量怎么拉开）

### xiezhi 獬豸（国潮/精良）— ✅ 已放行（pet-artist2，commit 3c9283d）
- **修复记录（12-03 15:15）**：前三步建议全部生效 + 补两处——
  1. lv1 深靛蓝蛋壳（84,76,156→42,36,102）+ 粗金槌纹 + 金星（1→2: 9.1→63.3）；
  2. lv3 草原化（绿地+草+小白花，全场唯一地面）+ 体量 0.44 + 去额纹（额纹 lv4 起，2→3: 8.7→46.9 / 3→4: 6.7→51.7）；
  3. lv4 实心金项圈 + 首槌放大 1.7x + 槌击星；
  4. **交接单漏掉的第 4 个弱台阶 6→7=11.2**：lv7 加金袍法官座（大面积高饱和金，6→7: 11.2→16.1）。
  - 终值 steps=[63.3,46.9,51.7,18.7,20.8,16.1,15.7]，d8raw=493（≥445 ✅）/ step_min=15.7（≥12 ✅）。
- 已实现：白色羊型 chibi、黑额纹（lv4 起）、金独角、法槌、红绶带、金鳞肩饰、天平场景、光环、光柱。
- ~~**卡点**：低段 1→2(9.1)/2→3(8.7)/3→4(6.7) 三台阶 <12。已试无效：lv2 蓝发带、lv3 强青底、lv4 深紫底。~~
- **下一步（commit 2ec86d3 里的建议）**：
  1. lv1 蛋壳改**深靛蓝壳**（现在白壳太接近 lv2）+ 蛋壳上画金色法槌纹更粗；
  2. lv3 体量再缩（0.62→0.50）且**去掉额纹**（额纹 lv4 起）→ 3→4 的额纹+角+槌就是大件增量；
  3. lv4 加**金项圈**（脖子一圈金色，大件高饱和）；
  4. 若还差：lv2 场景从金底换**玫红底**（与 lv1 靛/lv3 青都拉开色相）。

### nezha 哪吒（国潮/史诗）— 未开始
- 剪影三特征点：① 双丸子头+红发带 ② 红绫飘带（飞舞大绫）③ 风火轮（悬浮脚下）。
- 人型 chibi（参考 hero_body 的腿/躯干结构，但更圆胖、肤色 (255,225,200)）。
- 8 级增量：lv1 风火蛋（红金蛋+车轮纹）→ lv2 神婴（裂蛋+双小丸子头探头）→ lv3 小哪吒（素体+**双风火轮悬浮**起步，青绿底）→ lv4 **+红绫飘带**（绕肩飞舞大件）+手持乾坤圈（金圈）（紫底）→ lv5 风火轮**火苗点燃**（橙火粒子，金底）→ lv6 **火焰场景**（复用 scene_flame）+火轮加速环 → lv7 **+金甲小背心**+三圈火环 → lv8 **三乾坤圈**+火冠+满火焰场景。
- 拉开技巧：lv3→lv4 的红绫是最大增量（全身 1/3 面积红金）；每级底色 青绿→紫→金→火橙→深火红 逐段换色相。

### 光之巨人×5 — 未开始（**最省事的 5 只**）
- **直接复用 guang-chaohao 的 hero_body 渲染器**（render_fine.py 里已有），只参数化：
  - `hero_body(img, cx, cy, scale, crest, core_glow, armor, reds, wings, halo)` 的 8 级增量已验证过双门禁（capsule→seed→素体→金甲→披风→红纹+星空→光翼光环→爆发）。
  - 每只差异 = **3 个色参数**（身体银色调 / 核心色 / 点缀色）+ **emblem 形状**（draw_emblem 9 种：star/arrow/bolt/swirl/cloud/ring/square/core/burst）+ 场景色调。
  - 各只配色建议：
    | id | 身体 | 核心 | 点缀 | emblem | 备注 |
    |---|---|---|---|---|---|
    | guang-huoxing | 银 #E8ECEF | 红 #FF5252 | 红纹 | star | 基准款（chaohao 的红色版） |
    | guang-suixing | 银蓝 #DCEBF2 | 青 #29B6F6 | 蓝 | arrow | 尾迹光带（加一道斜光带） |
    | guang-xingguang | 白 #F5F6F8 | 黄 #FFD740 | 金 | core | 体型小一号（scale×0.92，"小小的但飞快"设定） |
    | guang-jixie | 钢蓝 #B8C4D0 | 橙 #FF6D00 | 橙 | square | 机甲：身体加铆钉点阵（小圆点 2×3 排） |
    | guang-liangzi | 紫 #E4DCF5 | 紫 #651FFF | 紫 | swirl | 量子：身体 60% 半透明+重影（同角色偏移 6px 画一遍 alpha 120） |
  - 8 级场景底色沿用 chaohao 验证过的：lv3 青绿 / lv4 紫 / lv5 金 / lv6+ 星空（scene_space，换 tint 色相）。
  - 每只照抄 render_guang_chaohao 的 lv1 胶囊/lv2 光滴（换色+换 emblem 核心图案），改色即可，预计 20-40 分钟/只含 QC。

### 蛋仔星球×4 — 未开始（注意：v1 蛋仔被用户打回"模板脸"，必须每只剪影/脸/纹都不同）
- 共性：圆蛋体（v1 的蛋身可复用）+ 脚丫；**差异在头顶造型 + 肚皮纹样 + 表情 + 专属场景**：
  | id | 头顶剪影 | 肚皮纹 | 表情 | lv6+ 场景 | lv8 大件 |
  |---|---|---|---|---|---|
  | dazi-huoshan | 小火苗冠（1→3 根火苗） | 火焰纹 1→5 处 | 坚定眉+咧嘴 | 火焰场景(scene_flame) | 烈焰环+火翼 |
  | dazi-cainbow | 彩虹莫西干（1→3 道弧） | 条纹 1→6 色 | 星星眼(眨眼星形高光) | 彩虹场景(多道弧光) | 全彩虹光环+棱镜 |
  | dazi-xingxing | 星天线（1 根→3 根带星） | 星斑 1→8 颗 | 困困眼(半睁+眨眼) | 夜空(scene_night 换色相) | 星座冠(连线的星) |
  | dazi-yaotang | 莓果发夹（1→3 颗） | 籽点+果酱滴 1→5 | 鼓腮(腮红加大+腮边果酱) | 糖果场景(粉紫+糖粒) | 莓果皇冠+糖雾 |
- 8 级增量套路（与已放行三只同构）：lv1 蛋（专属纹）→ lv2 裂蛋+探头（头顶造型 1/3 规模）→ lv3 小蛋仔（头顶造型完整+素纹）→ lv4 **+专属大件**（火苗冠变大/彩虹弧加一道/星天线加一根/莓果加一颗+场景底色换）→ lv5 纹样翻倍+背景升级 → lv6 场景出现 → lv7 光环/翼/雾 → lv8 终极大件+满场景。
- 拉开技巧：4 只的场景色相必须互不重复（橙火/彩虹/夜紫/粉糖），每级底色再逐段微调。

## 三、渲染器工具清单（render_fine.py，直接 import 用）

| 工具 | 用途 | 已用于 |
|---|---|---|
| `paint(mask, top, bottom, outline, ow)` | 垂直渐变填色+描边（基础件） | 全部 |
| `tail_fan(img,cx,cy,n,length,w0,ang_center,ang_spread,col_*,tip_from)` | 圆链蓬毛扇（毛尾/尾羽） | jiuweihu/fenghuang |
| `radial_glow(size,cx,cy,r,rgb,a)` | 柔和光晕/背景底 | 全部 |
| `scene_night / scene_flame / scene_sunrise / scene_space / scene_justice` | 5 种 lv6+ 场景 | 各系列 |
| `draw_star / star_poly` | 星星 | 全部 |
| `fur_strokes` | 毛发线条（高频细节） | 狐/鲸 |
| `ellipse_mask/circle_mask/poly_mask` | mask 构造 | 全部 |
| `hero_body(img,cx,cy,s,crest,core_glow,armor,reds,wings,halo)` | 光之巨人人型 | guang-chaohao |
| `ground_shadow` | 地面影 | 全部 |

## 四、踩坑记录（别再踩）

1. **96px 归一化是尺度不变的**：单纯放大角色对台阶贡献≈0。台阶靠 **每级独立底色（色相要拉开）+ 每级新增大件（面积≥角色 10%、高饱和）**。这是已放行三只共同验证的配方。
2. **白角色画白底对比度太低**：身体用奶油色 (250,243,232) 系、描边加深，不要纯白。
3. 圆链（steps=22 的圆序列）画蓬毛/尾巴，比 polygon 曲线平滑得多；尾尖染色用 `tip_from` 参数。
4. `d.arc` 的 bbox 四个坐标必须 x1>x0 且 y1>y0（fenghuang 曾挂这里）。
5. `special_deco` 里引用宠物配色要 `C = BODY_PETS[pid]`（NameError 坑）。
6. 场景函数里 `rnd.randint` 做 arc bbox 上下界可能交叉，用 `y=rnd; y+固定高`。
7. detail_lv8 被大面积同色光晕/场景会压低（xiezhi 462→加星环拉回）；场景底色别过亮过均一。
8. 渲染后必跑 QC 再看图；数字达标后目检 3 张（lv4/lv5/lv8）确认没画崩再 commit。

## 五、其他

- 上游 208 张透明化（task-7）已完成并 commit，不用再碰 public/pets/ 旧目录（除 wave1 覆盖）。
- catalog 字段/上架由 lead 按 QC 分数放行，你只管产图+数字。
- 掉线前把当前状态 commit 并注明断点（学 xiezhi 的 2ec86d3 写法：状态/卡点/下一步三条）。
