# 第四轮优化（体验）· 规格

## 侦察结论
1. **新用户注册后 classes=[]** → 大屏/后台全空，各页面提示"先去系统设置建班"，老师要自己找路（最大痛点）
2. **空态文案不统一**：有的说「班级设置」、有的「学生管理」、有的「系统设置」；且没有直达按钮
3. **游客 → 注册后身份切换**未验证；401 时静默 logout 会让人以为"数据丢了"
4. 慢接口：`GET /students/classes/:id/students`（`SELECT *` 全字段）、`POST /mail/test`（正常，SMTP 耗时）

## 交付物
1. **注册即建班**（Lead）：注册成功后自动创建「我的班级」，老师登录就有班可用
2. **空态统一 + 一键直达**（Agent A）：全后台空态文案统一为"还没有班级 / 还没有学生"，各配一个主按钮直达正确页面
3. **身份切换与错误提示**（Agent B）：游客→注册/登录后清理旧状态并刷新数据；401 不再静默退出，给出中文提示
4. **监督**（Agent C）：只读把关

## 文件归属（防冲突）
- Lead：`server/routes/auth.js`（注册建班）、`src/components/AuthModal.vue` 的提交后处理
- Agent A：仅 `src/admin/AdminDashboard.vue`、`AdminAttendance.vue`、`AdminComments.vue`、`AdminComms.vue`、`AdminDuty.vue`、`AdminGroups.vue`、`AdminNoise.vue`、`AdminNotes.vue` 的空态块
- Agent B：仅 `src/composables/useAuth.ts`、`src/App.vue`（如需全局提示）
- 监督：只读

## 验收
- 新账号注册 → 直接有 1 个班，可立即导入学生
- 各页面空态：文案一致、都有主按钮、点击到正确页面
- 游客加分后注册/登录 → 数据刷新为本人班级，不残留演示数据视角
- 全量：vitest、tsc、build、gate 通过
