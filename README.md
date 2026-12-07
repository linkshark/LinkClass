# LinkClass · 班级宠物园

> 一个给小学班主任用的**游戏化班级管理系统**：积分 + 宠物养成做激励，小组 / 座位 / 值日 / 考勤 / 评语做班务，家长周报做沟通。
>
> 一个人（不，一台家里的服务器）就能跑起来，数据全在自己手里。

![教室大屏](docs/screenshots/classroom.jpg)

---

## 为什么做这个

市面上的班级管理工具（ClassDojo、班级优化大师）要么在云端、要么要订阅，孩子的照片、姓名、行为记录都在别人服务器上。
这个项目把同样的事做成了**可自托管的单文件数据库应用**：一台小主机 + 一个 Docker 容器，数据就是一个 `.db` 文件，随时能拷走。

设计上刻意分了四层，而不是把宠物当成全部：

| 层 | 解决什么 | 模块 |
|---|---|---|
| **激励层** | 让孩子愿意被看见 | 积分、评价规则、宠物 8 级进化、徽章、光荣榜、排行榜 |
| **班务层** | 班主任每天真正要干的事 | 小组、座位表、值日轮换、考勤请假、评语库、学期归档、班级记事 |
| **沟通层** | 让家长知道孩子的情况 | 家长周报（免登录链接、7 天有效期、只显示自家孩子）、奖状生成 |
| **运维层** | 让不写代码的人敢用 | 教师后台、自动备份、系统健康自检、蓝绿零停机发布 |

## 功能一览

### 教室大屏（白板 / 投影）
- 40 人卡片墙，点一下选规则加分，飘字 + 音效 + 宠物当场升级
- 三视图切换：**卡片 / 座位 / 小组榜**（座位图点格子就能加分）
- 随机点名、课堂计时、随机分组、光荣榜、今日考勤角标
- 实时同步：老师手机加分，大屏即时更新（WebSocket）

![座位视图](docs/screenshots/seat-view.jpg)

### 教师后台 `/admin`
- **总览**：覆盖率、8 周趋势、分类分布、进步榜、本周还没被看见的孩子
- **学生**：搜索排序、批量加减分、换宠、导入名单、导出 CSV
- **考勤**：全班默认出勤，四状态一键标记，近 30 天统计
- **评语**：模板管理 + 按数据自动拼装评语（不用 AI，纯规则，可直接改）
- **班级记事**：班会 / 家访 / 安全教育留痕，期末评优有据可查
- **学期归档**：快照保存、下载 JSON、新学期重置（保留名单与历史）
- **小组 / 座位 / 值日**：一键均分、自动排座（随机 / 姓名 / 积分）、轮换值班表
- **图鉴**：43 只宠物 × 8 级进化链
- **系统健康**：前端自动上报的错误、慢请求、断线重连、功能使用排行
- **设置**：班级管理、备份恢复、危险操作（带二次确认与服务端快照）

### 家长周报
家长不用登录，打开链接就能看到：本周积分、宠物成长、分类表现、评价明细、老师评语、近 30 天考勤、和班级平均的对比（**只给自己的数据，不给排名**）。

![家长周报](docs/screenshots/parent-report.jpg)

## 技术栈

```
前端  Vue 3 + TypeScript + Vite + Tailwind CSS + Pinia + Vue Router
后端  Node.js 20 + Express + better-sqlite3（单文件 SQLite）
实时  Socket.IO（path: /pet-garden/socket.io）
部署  Docker 单容器单端口 3002；可挂 nginx 做 HTTPS
```

没有 Redis、没有消息队列、没有 ORM、没有云服务。**一个容器 + 一个 .db 文件**。

## 快速开始

```bash
# 本地开发
npm install
npm run dev        # 前端 http://localhost:3001
npm run server     # 后端 http://localhost:3002

# 生产
npm run build
TEACHER_PASSWORD=your-password npm run server
# 打开 http://localhost:3002/pet-garden/
```

Docker：

```bash
cp deploy/.env.example deploy/.env    # 填教师密码
docker compose -f deploy/docker-compose.yml up -d --build
```

更多部署细节（反代、WebSocket、备份）见 [`deploy/README.md`](deploy/README.md)。

## 教师模式

首次打开是只读的「游客模式」，点右上角 🔑 输入 `TEACHER_PASSWORD` 才可加分与管理。
密码只存在服务端环境变量里，默认不写库、不入仓库；`ALLOW_REGISTER` 默认关闭（自助注册对单人使用的系统是攻击面）。

## 数据与隐私

- 所有数据都在 `data/pet-garden.db`，一个文件，随时备份/迁移/删除
- 家长链接凭 token 访问，7 天自动过期，可随时撤销；只返回单个孩子的数据
- 前端自检（错误/慢请求）只写本地库，**不外发任何第三方**
- CSV 导出做了公式注入防护；所有查询参数化，无字符串拼接 SQL
- 安全响应头：CSP / HSTS / Permissions-Policy / nosniff / SAMEORIGIN

## 项目结构

```
src/                 前端
  pages/             Home（教室大屏）、Report（家长周报）、PetPreview
  admin/             教师后台 12 个模块
  components/        StudentCard、SeatBoard、GroupBoard、PetImage…
  data/pets.ts       宠物与等级计算
server/              后端
  routes/            classes / students / evaluations / rules / share
                     groups / seats / duty / attendance / comments / term / notes
                     admin / metrics / backup
  db.js              建表与增量迁移（IF NOT EXISTS + PRAGMA 探测）
  utils/cleanup.js   删班级/学生的级联清理
scripts/pet_pipeline/  宠物美术生成流水线（Python + Pillow）
deploy/              Dockerfile / compose / 部署说明
docs/                截图与设计文档
```

## 开发

```bash
npm run build      # vue-tsc 类型检查 + vite 构建
npx vitest run     # 单元测试（26 条：等级、清理级联、宠物图鉴、实时事件）
```

后端接口一览见 [`docs/API.md`](docs/API.md)。

## 已知限制

- 只针对**单个班级**的使用习惯优化（数据结构支持多班，UI 以单班为中心）
- 宠物美术存在两种风格：一部分为 AI 生图，一部分为脚本绘制（带彩色底盘），同屏可见差异
- 未做移动端专门适配（手机可用，但不如下学期要做的 PWA）
- 未做多教师协同与账号体系（当前是单教师密码模式）

## Roadmap

- [ ] 小组共养宠物（一次操作照顾一整组）
- [ ] 成长曲线（8 周个人趋势，家长会可用）
- [ ] 奖励兑换（权限类奖励，避免过度奖励）
- [ ] 学期升级：升年级后宠物与数据如何继承
- [ ] PWA + 移动端适配
- [ ] 宠物美术统一（WebP + 单风格）

## License

[MIT](LICENSE) —— 拿去用，孩子的数据应该留在自己手里。
