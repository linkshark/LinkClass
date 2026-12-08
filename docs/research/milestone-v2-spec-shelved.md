# 里程碑 v2.0「全面版」规格（milestone/1204 分支）

> 目标：12-04 晚发布。一套可以在教室白板长期用的完整系统——大屏样式、触控交互、功能闭环、API 驱动。
> 本分支在独立 worktree 开发；master 保持 07:05 早班冻结基线，晚班发布前 merge master（带蛋仔 4 最终稿+wave1 全量图）。

## 红线（违反即打回）
1. 希沃白板 Chromium 60-80：**禁** AbortSignal.timeout / replaceAll / .at() / structuredClone / 顶层 await / 可选链之外的新语法（可选链/空值合并可以）。异步超时一律 Promise.race + setTimeout。
2. 前端 base 保持 `/pet-garden/`（生产）；**所有 URL 构造改为相对 Vite base**（axios baseURL = `${import.meta.env.BASE_URL}api`；socket.io 路径读 env `VITE_SOCKET_PATH`，默认 `/pet-garden/socket.io`）——这是预览环境的基础。
3. 后端单端口 3002；socket.io path 支持 env `SOCKET_PATH` 覆盖（默认 `/pet-garden/socket.io`，不改默认值=生产零影响）。
4. 现有 DB 只增不改（不加列、不删数据）；40 个真实学生+8 只在持宠物必须全量可用。
5. UI 全中文；注释中文（AGENTS.md）。
6. 每完成一个功能块就 commit（feature 粒度），带测试的带测试。

## 一、前端样式（大屏教室投影标准：5 米可读）
- 基线字号 ≥16px；40 人学生卡片网格一屏排下（5×8），卡片=姓名+分数+宠物图+等级徽标
- 沿用现有 Tailwind 主题（primary #FF9F43 / secondary #26DE81 / danger / warning），圆角卡片+柔和阴影，间距统一
- 宠物展示统一走 PetImage（已有等级缩放+idle 动画）；加分时宠物弹跳 + 浮动 +N 动画
- 毕业（lv8）卡片：🎓 徽章 + 金色描边
- 空态/加载态/错误态：骨架屏 + 友好提示（不用 alert）
- 顶栏：班级名+日期 | [加分][排行榜][换宠物][动态] 四个大按钮（触控目标 ≥48px）

## 二、交互（触控优先，80% 操作一步完成）
- **加分**：点学生卡片 → 底部弹层：该生已有规则 chips（分类+分值一键加）+ 自定义分值 + [撤销最近一次]（DELETE /api/evaluations/latest）→ 确认后卡片 +N 浮动 + WS 实时刷新，无整页 reload
- **换宠物**：弹窗内系列 tabs（全部/萌兽系/国潮神兽/仙子魔法/恐龙战队/节日限定/光之巨人/蛋仔星球）+ 稀有度筛选；每卡显示进化链预览（lv1+lv8 缩略）+ 稀有度角标；选中后确认（提示"更换后等级从 Lv.1 开始，积分保留"）
- **排行榜**：顶栏切换 → top10 榜（🥇🥈🥉+分数），点榜单学生高亮对应卡片
- **学生详情**：点卡片（长按或图标）→ 侧滑面板：分类积分饼/条、最近 5 条评价、宠物进度条（距下一级还需 N 分）、操作：加分/换宠/重置宠物
- **进化感**：宠物详情内展示 8 级进化链横向缩略图，当前级高亮+呼吸灯，下一级灰显+进度条

## 三、后端 API（只增不改，契约进测试）
- `GET /api/pets/catalog` — 返回 catalog.json 全量（含每只 8 级进化阶段名 stages[8]，见下）
- `GET /api/leaderboard?limit=10` — 按总积分 topN：{id,name,total,pet_id,pet_level}
- `GET /api/students/:id/summary` — 一次返回：总积分、分类汇总、最近 5 条评价、宠物 id/level/exp/下一阈值
- Q-107：`/api/backup` 支持按 class 过滤（多班准备，默认全量兼容旧调用）
- 所有新 API：try/catch、`{error}` 格式、正确状态码（AGENTS.md 风格）

## 四、功能闭环
- **今日动态流**：[动态] 页/面板：今天全部评价（谁+几分+规则+时间），WS 实时追加，倒序
- **catalog 38→51**（merge master 后执行）：新增 13 只入目录——fenghuang/xiezhi/nezha/guang-chaohao/光之巨人 5（jixie/suixing/huoxing/xingguang/liangzi）/蛋仔 4（huoshan/cainbow/xingxing/yaotang）；schema 照现有条目；series/rarity 按交接单
- **进化阶段名**（用户原始需求：每只有命名进化链）：新增 13 只必须在 catalog 里带 `stages: [8 个名字]`（参考各 commit 的设计说明命名，如 nezha：风火蛋→裂蛋神婴→小哪吒→红绫哪吒→…→三头圣婴）；存量 38 只 P2 补（先给通用系列名兜底显示）
- 多班架构只做准备（API 带 class 维度），不做多班 UI

## 优先级（今晚 22:00 前交付口径）
- **P0（必须）**：二.加分/换宠物/排行榜/学生详情 + 三.三个新 API + 一.样式基线 + 预览环境可跑通
- **P1（尽量）**：今日动态流 + 进化链展示（新 13 只）+ catalog 51
- **P2（有余力）**：Q-107 + 存量 38 只 stages 回补 + 毕业徽章动画
- 22:00 前没做完 P1/P2 就如实报缺口，不带半成品糊弄

## 预览环境（staging，deployer2 执行，core5 配合）
- 独立构建：`vite build --base=/pet-garden-preview/`（生产 base 不动）
- 独立容器 classanimal-preview @ 127.0.0.1:3004，独立 DB 卷（从生产 /data/pet-garden.db 拷贝一份，玩坏了不心疼）
- 临时 nginx location `/pet-garden-preview/` → 3004（挂 9143 现有 server，不加新端口不动 iKuai）
- 访问：https://pet.19960311.xyz:9443/pet-garden-preview/（公司可直开）
- 明晚正式发布后拆除（docker rm + 删临时 conf + reload）

## Definition of Done
1. vue-tsc 0 错 / vitest 全绿（新增 API+组件测试）/ npm run build 绿
2. Chromium 60-80 红线 grep 自查 0 命中（新 API 列表见红线 1）
3. 预览环境全流程手工走查通过：加分→WS→宠物变化→排行榜→换宠（含进化链预览）→撤销→动态流
4. quality3 复审 diff+API 契约+走查（07:05 GO 序列之后、12-04 晚发布之前）
5. 分支 commit 按 feature 粒度整理，merge master 无冲突（冲突以 master 的宠物图为准）
