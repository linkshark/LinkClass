# API 参考

所有接口前缀 **`/pet-garden/api`**（开发环境也可以是 `/api`，两者都挂载）。

- 鉴权：`Authorization: Bearer <token>`。token 由 `/auth/teacher` 或 `/auth/login` 颁发。
- 游客 token（`guest`）只能读；写操作返回 `403 guest_readonly`。
- 错误统一 `{ "error": "中文说明" }`，状态码 400/401/403/404/413/429/500。
- 未命中的接口返回 JSON `404`，不会回退成 HTML。

## 认证

| 方法 | 路径 | 说明 |
|---|---|---|
| POST | `/auth/teacher` | 教师密码换 token（失败 10 分钟内 8 次即 429） |
| POST | `/auth/login` | 用户名密码登录（IP 20 次/10 分钟、账号 8 次/10 分钟） |
| POST | `/auth/register` | 自助注册（默认关闭，`ALLOW_REGISTER=1` 才可用） |
| GET | `/auth/me` | 当前账号 |

## 班级

| 方法 | 路径 | 说明 |
|---|---|---|
| GET | `/classes` | 班级列表 |
| POST | `/classes` | 新建（名称 1-30 字，重名 400） |
| PUT | `/classes/:id` | 重命名 |
| DELETE | `/classes/:id` | 删除（级联清理学生/记录/宠物/徽章/分享链接/班务数据） |
| DELETE | `/classes/:id/students` | 清空本班学生（保留班级；服务端先落快照） |

## 学生

| 方法 | 路径 | 说明 |
|---|---|---|
| GET | `/students/classes/:classId/students` | 班级学生列表 |
| POST | `/students` | 添加学生（姓名 1-20 字） |
| POST | `/students/import` | 批量导入（单次 ≤200，姓名去重，返回 imported/skipped） |
| PUT | `/students/:id` | 改名/学号 |
| DELETE | `/students/:id` | 删除并级联 |
| PUT | `/students/:id/pet` | 领养/更换宠物（只接受 catalog 内 id，等级与经验重置） |

## 评价

| 方法 | 路径 | 说明 |
|---|---|---|
| GET | `/evaluations` | 分页查询（`page`、`pageSize` 1-100，自动 clamp） |
| POST | `/evaluations` | 加分/扣分（分值非零整数且 \|分值\|≤100，reason/category 必填） |
| DELETE | `/evaluations/:id` | 撤回单条（积分与经验同步回滚） |
| DELETE | `/evaluations/latest` | 撤回最新一条（可带 `studentId`） |
| GET | `/evaluations/export` | 导出 CSV（BOM + CRLF + 公式注入防护） |

## 规则

| 方法 | 路径 | 说明 |
|---|---|---|
| GET | `/rules` | 内置规则 + 自己的自定义规则 |
| POST | `/rules` | 新建自定义规则（名称 ≤20，分值 -50~50） |
| DELETE | `/rules/:id` | 只能删自己创建的；内置规则 403 |

## 班务

| 方法 | 路径 | 说明 |
|---|---|---|
| GET/POST/PUT/DELETE | `/groups`、`/groups/:id` | 小组 CRUD |
| POST | `/groups/:classId/auto` | 按学号顺位均分 N 组（事务） |
| GET/PUT | `/seats/:classId` | 座位布局（默认 5×8） |
| POST | `/seats/:classId/auto` | 自动排座：`random` / `byName` / `byScore` |
| GET/PUT | `/duty/:classId` | 值日方案与今日值日（按小组轮换） |
| GET/PUT | `/attendance/:classId` | 按日考勤（默认全出勤；四状态） |
| GET | `/attendance/:classId/summary` | 区间考勤汇总 |
| GET/POST/DELETE | `/comments/templates` | 评语模板 |
| POST | `/comments/generate` | 按数据+模板拼装评语（不调用 AI） |
| GET/POST | `/comments/records` | 已保存评语 |
| POST | `/term/:classId/archive` | 学期归档快照 |
| GET | `/term/:classId` | 归档列表 |
| GET/DELETE | `/term/archive/:id` | 归档详情 / 删除 |
| POST | `/term/:classId/reset` | 新学期重置（积分与经验清零，名单与历史保留） |
| GET/POST/PUT/DELETE | `/notes`、`/notes/:classId` | 班级记事（类型/关键词/日期筛选） |

## 教师后台聚合

| 方法 | 路径 | 说明 |
|---|---|---|
| GET | `/admin/overview/:classId` | 总览：KPI、8 周趋势、分类、进步榜、待关注、最近评价、今日考勤 |
| GET | `/admin/students/:classId` | 学生管理表数据（含本周分/等级/最近记录） |
| GET | `/admin/report/:classId` | 班级周报（`weeks` 1-12） |
| POST | `/admin/evaluate-batch` | 批量加减分（事务，任一失败整体回滚） |
| GET | `/coverage/:classId` | 覆盖度体检（本周未被记录名单） |

## 分享与报告

| 方法 | 路径 | 说明 |
|---|---|---|
| POST | `/share/student/:studentId` | 生成家长周报链接（7 天，重新生成会失效旧链接） |
| GET | `/share/:token` | 家长只读报告（公开；410 表示已撤销/过期） |
| DELETE | `/share/:token` | 撤销 |
| GET | `/share/honor/:classId` | 光荣榜（本周之星 / 进步之星 / 毕业） |

## 学生档案（全息视图）

| 方法 | 路径 | 说明 |
|---|---|---|
| GET/PUT | `/profile/:studentId` | 档案读写（字段白名单 + 完整度 + 关系卡） |
| GET | `/students/:studentId/timeline` | 事件流（eval/attend/comment/note/badge/obs，UNION ALL + 分页） |
| GET/POST | `/students/:studentId/observations` | 教师观察（五维 + 积极/中性/需关注） |
| DELETE | `/observations/:id` | 删除观察 |
| GET | `/students/:studentId/dimensions` | 五维相对值（百分位，缺数据 hasData=false） |
| GET/PUT | `/dimensions/mapping` | 评价类别 → 五维映射 |
| GET | `/warnings/class/:classId` | 关注预警（缺勤/下滑/未被看见/维度缺口，已降噪） |
| POST | `/students/:studentId/ai/profile` | 生成画像（未配置 AI 时走本地可解释版） |
| POST | `/students/:studentId/ai/confirm` | 确认存档（写 ai_reports 留痕） |
| POST | `/students/:studentId/ai/suggestions` | 因材施教建议（规则生成） |
| POST | `/ai/suggestions/:id/accept` | 采纳（写入一条观察） |

## 系统

| 方法 | 路径 | 说明 |
|---|---|---|
| GET | `/health` | 健康检查 |
| GET | `/backup` | 导出 JSON 备份 |
| POST | `/restore` | 从备份恢复（先落快照，事务内覆盖） |
| POST | `/metrics/events` | 前端自检上报（错误/慢请求/断线/功能使用，批量 ≤100） |
| GET | `/metrics/summary` | 自检汇总（`days` 1-30） |
| POST | `/metrics/purge` | 清理旧自检数据 |
