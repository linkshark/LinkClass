# core-dev 状态文件（ClassAnimal）

> deployer / quality 对齐进度的唯一窗口。每次里程碑更新本文件。
> 最后更新：2026-12-03 04:45（6 项快修 + auth 重构完成）

## 当前状态

**task-6 骨架 fork 与本地跑通：完成**（commit d80aec5 + 5e26957）
**task-1 WebSocket 实时同步与大屏动效：✅ 就绪待部署**（本提交，见下方 task-1 清单）
**M1 前 6 项快修（task-17/18/20/21/22/24）：✅ 完成**（本 commit；03:58 watcher 已随 WIP 上 M3，commit 落定后基线干净）

## 代码与运行方式

### 本地 dev
```bash
npm install              # 根目录（esbuild/fsevents/vue-demi install-scripts 已 allow）
cd server && npm install # better-sqlite3@12（Node 24 兼容）
npm run start            # 前端 vite :3001（base=/pet-garden/）+ 后端 Express :3002
```
- 浏览器 dev 地址：**http://localhost:3001/pet-garden/**
- 后端 API：http://localhost:3002/api/...（游客模式自动登录，token='guest'）

### 生产单端口（deployer 已上线 20:37 快照）
```bash
npm run build            # vue-tsc + vite → dist/
PORT=3002 DB_PATH=/data/pet-garden.db node server/index.js
```
- Express 同进程提供：静态 dist/（挂 /pet-garden/，含 pets/ 图片）+ SPA fallback + API（/api 和 /pet-garden/api 双挂载）+ 后续 WS
- 端口/路径环境变量：`PORT`（默认 3002）、`DB_PATH`（默认 server/pet-garden.db，目录不存在会自动创建）
- 线上：https://pet.19960311.xyz/pet-garden/（deployer task-3 验证通过）

### 测试数据（seed）
```bash
node server/seed.js      # 幂等：班级「二年级1班」+ 40 名学生
```
当前 dev DB 状态：1 个班级「二年级1班」40 人（曹阳已领养柴犬 +1 分，其余未领养 0 分）。

## 已做（相对上游 b143197）

| 改动 | 文件 | 说明 |
|---|---|---|
| 补 settings 表 | server/db.js | 上游 initDb 漏建 settings 表 → 启动即崩（no such table: settings） |
| guest token 映射 | server/middleware/auth.js | 前端默认发 `Bearer guest`，上游 verifyToken 不认 → 全 401；现映射到 db 中 guest 用户 |
| better-sqlite3@12 | server/package.json | v9 在 Node 24 编译失败，升 v12（有 prebuild） |
| 学生列表路径修复 | src/pages/Home.vue | 前端调 /classes/:id/students，后端实际在 /students/classes/:classId/students → 404 显示 0 人 |
| dev 缓存头移除 | vite.config.ts | 上游 server.headers 给 dev 模块加 immutable 1 年缓存 → 源码改动不生效、HMR token 过期 |
| vite watcher 忽略 | vite.config.ts | 忽略 deploy/ docs/ assets/ scripts/ 变更，防队友文件触发整页 reload |
| PORT 环境变量 | server/index.js | `process.env.PORT || 3002` |
| DB_PATH 环境变量 | server/db.js | 部署挂 /data 卷；目录不存在自动 mkdir |
| 生产静态托管 | server/index.js | dist 存在时：/pet-garden 静态 + 根 302 + SPA fallback（排除 /socket.io） |
| API 双挂载 | server/index.js | /api 与 /pet-garden/api 同时可用（dev vite 剥前缀 / 生产直连） |
| 班级菜单不关闭 | src/pages/Home.vue | 新建/重命名/删除后下拉菜单残留（showClassMenu 未置 false） |
| 种子脚本 | server/seed.js | 40 名测试学生，幂等可重跑 |

## 6 项快修 + Auth 重构（本 commit）

| task | 修复 | 验证 |
|---|---|---|
| 17 删班/删生 500 | server/utils/cleanup.js 事务级联 badges→records→students→classes；学生删除补 badges | 带徽章学生 + 带记录班级删除均 200，残留 0（脚本实测） |
| 18 guest 写权限 | writeAuthMiddleware：guest token 写操作 403{guest_readonly}；POST /api/auth/teacher（默认 teacher123，TEACHER_PASSWORD 可配）发 HMAC token；前端 403 拦截弹教师密码框（AuthModal teacher 模式）+ 顶栏 👀 游客角标 | guest 建班 403 / 教师 token 建班 200（curl 实测；生产 02:58 已验） |
| 20 建班 modal 不关 | 成功后关 modal + 清空 + 切换新班 + isCreatingClass 防重入；服务端同名班 400 | 重名 400（curl 实测）；连点防重入=按钮 disabled |
| 21 导入示例误导 | 示例改真实换行 pre（可复制）+ 解析预览"将导入 N 人"（parseImportText 共用） | vue-tsc 通过；预览 computed 已接模板 |
| 22 无效 studentId 500 | POST /evaluations 前置校验（400 缺参 / 404 学生不存在或跨班）；全局 JSON 错误中间件（不再吐 HTML） | 无效 id 404 JSON（curl 实测） |
| 24 导出 UI 屏蔽 | 学生菜单恢复：📊 导出评价(Excel CSV，服务端 BOM+CRLF+RFC5987 中文文件名)、💾 导出 JSON、📥 导入 JSON | CSV 实测：BOM + 表头 + 数据行 200 |

其他：onResync 补 loadStudents()（quality 确认的断线重连缺口）；删除班级失败补 toast。

## task-1 交付清单（上一 commit c278f01）

**后端**
- socket.io 4.8.4 挂同一 http server，path=/pet-garden/socket.io（生产单端口 + nginx Upgrade 已配，dev 走 vite 代理透传）
- server/realtime.js 广播模块；路由变更即广播：
  - score：{studentId, studentName, delta, ruleId, ruleName, totalPoints, exp, oldLevel, newLevel, levelChanged, graduated, ts}
  - revoke：同构（delta = -原分值）
  - pet_changed / student_added / student_updated / student_removed / students_changed
  - class_added / class_updated / class_removed
- 顺带完成 task-10（撤回 exp/total 失步）：撤回统一按 total 绝对值重算 exp + 等级，处理降级
- 顺带完成 task-14 后端（撤回支持 ?studentId= 定位，缺省全班最新兼容旧语义）

**前端**
- src/composables/useRealtime.ts：socket.io-client 单例，(重)连接自动全量重同步（Q-008）
- src/components/StudentCard.vue：按学生粒度卡片组件（task-8），单次加分只重渲该卡；卡内 FX（飘字 +N/−N + 粒子 + 升级闪光，transform/opacity only）
- src/utils/sfx.ts：WebAudio 8-bit 音效（加分/扣分/升级/毕业），首次手势解锁
- Home.vue 接线：WS 事件驱动（score/revoke/pet_changed/students_changed/class_changed），移除旧轮询式 loadStudents 刷新；顶栏「📡 连接中…」断连指示
- 修复 main 分支 out-in  Transition 在快速连续切换时卡死（去掉 out-in）
- 修复加载 mask 在窗口被遮挡（rAF 暂停）时 Transition leave 卡 DOM：mask 改用纯 v-if

**验证记录（2026-12-03 00:45-01:25 本地）**
- ✅ 生产路径握手：curl :3002/pet-garden/socket.io/?EIO=4&transport=polling → 0{"sid":...}
- ✅ dev 路径握手：curl :3001（vite 代理 ws:true）→ 0{"sid":...}
- ✅ node socket.io-client 端到端：connect → score 事件（完整 payload）→ revoke 事件，按序到达
- ✅ 双窗口实测：教师 tab 给曹阳 +3（39→42 破 Lv.2 门槛）→ 大屏 tab 秒级更新 ⭐42 + 柴犬 Lv.2 进化立绘 + 等级徽章（截图 1920×907）
- ✅ 升级庆祝过场双窗触发（大屏+教师端同时播，WS 驱动）；卡片粒子动效截图可见
- ⏳ 断线重连浏览器截图：协议层已验（socket.io 自动重连 + onResync 全量重拉），浏览器证据随快修轮补
- 当前 DB 状态：二年级1班 40 人（曹阳 柴犬 Lv.2 45 分；张伟 0 分含测试记录）+ quality 的 QA WS 验证班（测试用）

## 未做 / 进行中

- **task-16（WS 后）**：全员 idle 动画（transform/opacity only）、进化过场（白光闪→抖动→剪影→现形 + 音效）、阈值数据驱动读 catalog
- **task-2**：希沃大屏响应式断点（3/5/6/7/8/10 列）、触控 ≥60px、教师模式密码、全屏模式、空态/加载态/断连提示
- **适配 task-15**：pets 数据结构加 series + 命名进化链后，领养页按系列分组、卡片显示命名阶段（pet-artist 交付后）
- 遗留小项：导入对话框 placeholder 示例误导（一行一个学生才对）；撤回暂为"全班最新一条"（task-14 Phase 2 修）

## 已知问题 / 注意

1. **pets.ts 仍是硬编码数组**（src/data/pets.ts）：26 种 × 8 级图片路径按 `/pet-garden/pets/{id}/lv{N}.png` 生成。pet-artist 的 catalog.json 投放后我会改成 JSON 驱动（预留，等 task-15 结构定型一起做，避免返工）。
2. 上游 208 张宠物图白底无 alpha（quality Q-001 → pet-artist task-7 迁移）。
3. dev 下 vite HMR ws 曾因缓存头失效已修复；HMR 现在正常。
4. 生产 SPA fallback 已排除 /socket.io 路径（deployer 确认保持）。
5. 认证强度（固定 salt/硬编码 secret）= task-11，Phase 2 前修，当前班级场景可接受。
