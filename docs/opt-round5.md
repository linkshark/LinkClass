# 第五轮：落实 codex 分支建议文档

来源：`docs/next-classroom-iteration.md`（分支 fix/attendance-pet-build）

## 已由合并完成
- ✅ .gitignore 误伤 src/data/（全新 clone 构建失败）
- ✅ 考勤文案「全班都到齐了」→「全勤 / 未记录迟到、请假或缺勤」
- ✅ flaky test：缺勤预警用例写死日期 → 改相对日期

## 本轮要做（建议文档的 4 项）

### 1. 稳住构建和数据（Lead）
- 新增 `.github/workflows/ci.yml`：`npm ci` → `vue-tsc` → `vitest run` → `build`（只做构建与测试，不部署）
- 备份恢复演练：用临时 SQLite 跑一遍 backup → 改数据 → restore → 校验班级/积分/考勤能读回（写成 vitest 用例）

### 2. 缩短上课操作（Agent A）
- 教师登录后恢复上次使用的**正式班级**（已有 admin-class-id；需确保演示班不被记住）
- 演示班加醒目标记：班级下拉与顶栏显示「演示」徽章，避免老师以为自己进错班
- 手机端把「今日工作台」和「课堂加分」放在显眼位置（沿用已有 +1/+2 快捷操作）

### 3. 把点错后的补救放近（Agent B）
- 加分反馈显示**学生 + 原因 + 分值**，就地提供「撤回」（复用 DELETE /evaluations/:id）
- 搜索无结果补一行提示（含"没有找到「xxx」"）
- 桌面学生卡支持键盘打开（Enter/Space，tabindex + role）

### 4. 家校周报跑通（Lead）
- 验证单学生周报：生成 → 打开 → 检查分享范围/有效期 → 撤销后旧链接失效

## 文件归属
- Lead：`.github/workflows/ci.yml`（新建）、`server/backup-restore.test.js`（新建）
- Agent A：`src/pages/Home.vue`（仅班级选择与移动端入口相关块）、`src/admin/AdminShell.vue`（仅班级下拉徽章）
- Agent B：`src/pages/Home.vue`（仅加分反馈/搜索/学生卡交互块）、`src/components/StudentCard.vue`
- **注意**：A 与 B 都要改 Home.vue，必须严格分区，不得改动对方区域；改前先 grep 定位自己的块

## 验收
- 全新 clone 能 build（CI 配置正确）
- 备份恢复用例通过
- 老师手机打开：一眼看到当前班级（含演示标记）、两三步内加分
- 点错人能在原页面撤回，刷新后余额与历史一致
