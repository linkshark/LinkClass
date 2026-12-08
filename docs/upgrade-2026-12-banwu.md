# 班级管理软件升华方案 v1（2026-12-07）

## 一、调研结论（对标）

| 参考 | 关键做法 | 我们借鉴什么 |
|---|---|---|
| [Classroom Seating & Behaviour OS](https://github.com/hermesagent/classroom-seating-behaviour-os-for-schools) | 拖拽座位表、从座位图直接记录行为、打印报表 | 座位视图直接可操作（点座位加分） |
| [班主任工作台](https://apps.apple.com/cn/app/%E6%88%91%E4%B8%8D%E6%83%B3%E5%BD%93%E7%8F%AD%E4%B8%BB%E4%BB%BB-%E7%8F%AD%E4%B8%BB%E4%BB%BB%E5%B7%A5%E4%BD%9C%E5%8F%B0/id6802565793) | 智能排座（学号/男女间隔/避开相邻）、整体平移、教师/学生视角；值日分组轮换+组内岗位+一键均分 | 一键自动排座、值日轮换表、今日值日 |
| [班级星册](https://apps.apple.com/cn/app/%E7%8F%AD%E7%BA%A7%E6%98%9F%E5%86%8C-%E6%95%99%E5%B8%88%E5%B7%A5%E4%BD%9C%E5%8F%B0/id6760284406) | 分组、班委、值日、座位、考勤、任务 | 小组作为一等公民 |
| [Vidra](https://github.com/openvidra/Vidra) / [Bahar](https://github.com/AliAsgharPZ/school-management-system) | 班级-分组-课程-考勤的数据模型分层 | 分组/座位作为独立域，不塞进学生表 |
| [echair](https://gitdiagram.com/pichyyynews/echair.md) | 座位 + 实时积分同屏 | 教室大屏三视图切换 |

**判断**：现在的系统只有「激励层」（积分+宠物）。真正让它成为班级管理软件的，是补上**班务层**：小组、座位、值日。

## 二、本轮范围（50 分钟并行交付）

### 域 1：小组（Groups）
- 数据：`groups(id, class_id, name, color, created_at)`、`group_members(group_id, student_id)`
- API：
  - `GET /api/groups/:classId` → `{ groups:[{id,name,color,members:[{id,name,weekPoints,totalPoints}],weekPoints,memberCount,petType}] }`
  - `POST /api/groups` `{classId,name,color?}` → 建组
  - `PUT /api/groups/:id` `{name?,color?,memberIds?}` → 改组名/成员
  - `DELETE /api/groups/:id`
  - `POST /api/groups/:classId/auto` `{count}` → 全班均分到 N 组（清空旧组）
- 规则：小组积分 = 成员本周记录之和（实时聚合，不落表）

### 域 2：座位表（Seats）
- 数据：`seat_layouts(id, class_id, rows, cols, seats_json, updated_at)`（一个班一份）
- API：
  - `GET /api/seats/:classId` → `{rows,cols,seats:[{index,studentId}]}`
  - `PUT /api/seats/:classId` `{rows,cols,seats}` → 保存
  - `POST /api/seats/:classId/auto` `{mode:'random'|'byName'|'byScore'}` → 自动排座

### 域 3：值日（Duty）
- 数据：`duty_plans(id, class_id, groups_json, start_date, rotate_days)`（按小组轮换）
- API：
  - `GET /api/duty/:classId` → `{plan:{groups:[{groupId,duty}],startDate,rotateDays}, today:{groupId,duty,members:[]}}`
  - `PUT /api/duty/:classId` `{groups,startDate,rotateDays}` → 保存方案

### 前端
- 后台（Agent B）：`/admin/groups`、`/admin/seats`、`/admin/duty` 三页 + 侧栏入口
- 教室（Agent C）：大屏三视图切换「卡片 / 座位 / 小组」；座位视图点座位可加分；小组视图显示小组积分榜
- 后端（Agent A）：以上三个域 + 挂载 + 校验 + 事务
- 监督（Agent D）：tsc/vitest/build + 契约一致性 + 交互一致性复核

## 三、约束（必须遵守）
1. 只新增，不改现有表结构；新表用 `CREATE TABLE IF NOT EXISTS`。
2. 所有接口要 `authMiddleware`，并校验 `class_id` 属于 `req.userId`。
3. 白板 Chromium 60-80：不得用 `replaceAll`、`structuredClone`、`AbortSignal.timeout`、`Array.at`。
4. 文件归属严格分离，避免并发冲突：
   - A 只碰 `server/**`
   - B 只碰 `src/admin/**` + `src/router/index.ts`
   - C 只碰 `src/pages/Home.vue` + `src/components/**`
   - D 只读，不改代码
5. 不 commit，改完留在工作区，由 lead 统一集成与提交。

## 四、验收
- `npx vue-tsc --noEmit` 0 错、`npx vitest run` 通过、`npm run build` 绿
- 三个域的接口可用（隔离容器实测）
- 后台三页可打开、教室三视图可切换
- 部署走蓝绿，零停机
