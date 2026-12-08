import express from 'express'
import compression from 'compression'
import cors from 'cors'
import { v4 as uuidv4 } from 'uuid'
import http from 'http'
import { Server as SocketIOServer } from 'socket.io'
import { join, dirname, sep } from 'path'
import { fileURLToPath } from 'url'
import { existsSync } from 'fs'

import { initDb, db } from './db.js'
import { calculateLevel } from './utils/level.js'
import { setIO } from './realtime.js'

// 导入路由
import authRoutes from './routes/auth.js'
import classRoutes from './routes/classes.js'
import studentRoutes from './routes/students.js'
import evaluationRoutes from './routes/evaluations.js'
import ruleRoutes from './routes/rules.js'
import backupRoutes, { restoreBackup } from './routes/backup.js'
import settingsRoutes from './routes/settings.js'
import shareRoutes from './routes/share.js'
import coverageRoutes from './routes/coverage.js'
import adminRoutes from './routes/admin.js'
import attendanceRoutes from './routes/attendance.js'
import commentRoutes from './routes/comments.js'
import termRoutes from './routes/term.js'
import noteRoutes from './routes/notes.js'
import metricRoutes from './routes/metrics.js'
import profileRoutes from './routes/profile.js'
import aiRoutes from './routes/ai.js'
import undoRoutes from './routes/undo.js'
import termReportRoutes from './routes/term-report.js'
import aiToolRoutes from './routes/ai-tools.js'
import roleRoutes from './routes/roles.js'
import rewardRoutes from './routes/rewards.js'
import commRoutes from './routes/comms.js'
import teacherRoutes from './routes/teachers.js'
import noiseRoutes from './routes/noise.js'
import { seedDemoClass } from './seed-demo.js'
import growthReportRoutes from './routes/growth-report.js'
import mailRoutes from './routes/mail.js'
import groupRoutes from './routes/groups.js'
import seatRoutes from './routes/seats.js'
import dutyRoutes from './routes/duty.js'
import { writeAuthMiddleware } from './middleware/auth.js'

const __dirname = dirname(fileURLToPath(import.meta.url))

const app = express()

// 传输压缩：JS/CSS/JSON 走 gzip（实测 bundle 325KB → ~106KB）。
// 图片本身已压缩，跳过（compression 默认会按 content-type 过滤，这里再用阈值兜一层）。
app.use(compression({ threshold: 1024 }))
// 端口支持 PORT 环境变量（生产单端口部署），默认 3002
const PORT = parseInt(process.env.PORT || '3002', 10)

// Middleware
app.disable('x-powered-by')
// 反代后面必须信任本机来源的 X-Forwarded-For：否则 req.ip 永远是 127.0.0.1，
// 全班级共用一个"来源 IP"——一个人输错密码就把所有人锁死（2026-12-05 自测踩到）
app.set('trust proxy', 'loopback')

// CORS 收紧（2026-12-05 code review）：原来 app.use(cors()) 允许任意站点带凭证调用本机 API。
// 本应用的前端与 API 同源，根本不需要跨域；只放行本机/内网开发地址（Vite 3001 等），
// 同源请求不带 Origin 或由浏览器直接放行，不受影响。
app.use(cors({
  origin(origin, cb) {
    if (!origin) return cb(null, true) // 同源请求 / curl / App 内请求
    try {
      const host = new URL(origin).hostname
      if (/^(localhost|127\.0\.0\.1|::1)$/.test(host)) return cb(null, true)
      if (/^(192\.168\.|10\.|172\.(1[6-9]|2\d|3[01])\.)/.test(host)) return cb(null, true)
      return cb(null, false)
    } catch {
      return cb(null, false)
    }
  },
  credentials: true
}))

// 可选请求日志：REQ_LOG=1 时打印每条请求（排障用，默认关闭）
if (process.env.REQ_LOG === '1') {
  app.use((req, res, next) => {
    const t0 = Date.now()
    res.on('finish', () => {
      console.log(`[REQ] ${req.method} ${req.originalUrl} -> ${res.statusCode} ${Date.now() - t0}ms ip=${req.headers['x-real-ip'] || req.ip}`)
    })
    next()
  })
}

// 基础安全响应头（不引第三方依赖）
app.use((req, res, next) => {
  res.setHeader('X-Content-Type-Options', 'nosniff')
  res.setHeader('X-Frame-Options', 'SAMEORIGIN')
  res.setHeader('Referrer-Policy', 'no-referrer')
  res.setHeader('Permissions-Policy', 'camera=(), microphone=(), geolocation=()')
  // HSTS：本站只走 HTTPS（9443/443），告诉浏览器以后别再降级
  res.setHeader('Strict-Transport-Security', 'max-age=31536000')
  // CSP：脚本/请求只允许同源；样式允许内联（Vue 动态 :style 需要）；图片允许 data:
  res.setHeader(
    'Content-Security-Policy',
    "default-src 'self'; script-src 'self'; style-src 'self' 'unsafe-inline'; img-src 'self' data: blob:; font-src 'self' data:; connect-src 'self' ws: wss:; media-src 'self' blob:; object-src 'none'; base-uri 'self'; form-action 'self'; frame-ancestors 'self'"
  )
  next()
})

app.use(express.json({ limit: '2mb' }))

// 初始化数据库
initDb()

// 创建默认游客用户
const guestUser = db.prepare('SELECT id FROM users WHERE username = ?').get('guest')
if (!guestUser) {
  const guestId = uuidv4()
  db.prepare('INSERT INTO users (id, username, password_hash, is_guest, created_at) VALUES (?, ?, ?, ?, ?)')
    .run(guestId, 'guest', '', 1, Date.now())
  console.log('✅ 创建默认游客用户')
}

// 迁移现有班级到游客用户
const classesWithoutUser = db.prepare('SELECT id FROM classes WHERE user_id IS NULL').all()
if (classesWithoutUser.length > 0) {
  const guest = db.prepare('SELECT id FROM users WHERE username = ?').get('guest')
  if (guest) {
    db.prepare('UPDATE classes SET user_id = ? WHERE user_id IS NULL').run(guest.id)
    console.log(`✅ 迁移 ${classesWithoutUser.length} 个班级到游客用户`)
  }
}

// 初始化默认评价规则
const rulesCount = db.prepare('SELECT COUNT(*) as count FROM evaluation_rules').get()
if (rulesCount && rulesCount.count === 0) {
  initDefaultRules()
}

// 初始化等级配置
const levelConfig = db.prepare("SELECT value FROM settings WHERE key = 'levelConfig'").get()
if (!levelConfig) {
  db.prepare("INSERT INTO settings (key, value) VALUES ('levelConfig', ?)")
    .run(JSON.stringify([40, 60, 80, 100, 120, 140, 160]))
}

// 注册路由
// 双挂载：dev 下 vite 代理会去掉 /pet-garden 前缀（打 /api），生产单端口下前端直接请求 /pet-garden/api
const apiRouter = express.Router()
apiRouter.use('/auth', authRoutes)
apiRouter.use('/classes', classRoutes)
apiRouter.use('/students', studentRoutes)
apiRouter.use('/evaluations', evaluationRoutes)
apiRouter.use('/rules', ruleRoutes)
apiRouter.use('/backup', backupRoutes)
apiRouter.post('/restore', writeAuthMiddleware, restoreBackup)  // 前端 api.post('/restore') 的实际落点
apiRouter.use('/settings', settingsRoutes)
apiRouter.use('/share', shareRoutes)   // 家长只读周报（token）+ 光荣榜
apiRouter.use('/coverage', coverageRoutes)   // 班级覆盖度体检（关注学生清单）
apiRouter.use('/admin', adminRoutes)         // 教师后台：总览/学生管理/班级报表
apiRouter.use('/attendance', attendanceRoutes)   // 考勤/请假
apiRouter.use('/comments', commentRoutes)        // 评语库与生成
apiRouter.use('/term', termRoutes)               // 学期归档
apiRouter.use('/notes', noteRoutes)              // 班级记事/工作留痕
apiRouter.use('/metrics', metricRoutes)          // 使用行为自检（错误/慢请求/功能使用）
// 学生档案域：路由内部自带 /profile /students /dimensions /warnings /ai 前缀，
// 直接挂到 api 根下，URL 与设计契约一致（/api/profile/:id、/api/students/:id/timeline …）
apiRouter.use('/ai', aiRoutes)                 // AI 服务配置/连通性测试
apiRouter.use('/undo', undoRoutes)             // 撤销中心 / 回收站
apiRouter.use('/term-report', termReportRoutes) // 期末五维评价表导出
apiRouter.use('/ai-tools', aiToolRoutes)       // AI 速记 / 批量评语 / 班级问答
apiRouter.use('/roles', roleRoutes)            // 班委与职责
apiRouter.use('/rewards', rewardRoutes)        // 奖励兑换
apiRouter.use('/comms', commRoutes)            // 家校沟通台账
apiRouter.use('/teachers', teacherRoutes)      // 多教师协同（协作者子账号）
apiRouter.use('/noise', noiseRoutes)           // 班级噪音管理（只测音量，不录音）
apiRouter.use('/growth-report', growthReportRoutes) // 学生成长报告（A4 打印）
apiRouter.use('/mail', mailRoutes)             // 管理员：发件邮箱（SMTP）配置与测试
apiRouter.use('/', profileRoutes)
apiRouter.use('/groups', groupRoutes)        // 班务层：小组（成员 + 本周积分聚合）
apiRouter.use('/seats', seatRoutes)          // 班务层：座位表（一表一班）
apiRouter.use('/duty', dutyRoutes)           // 班务层：值日轮换方案

// 健康检查（公开）
apiRouter.get('/health', (req, res) => {
  res.json({ status: 'ok', timestamp: Date.now() })
})

app.use('/api', apiRouter)
app.use('/pet-garden/api', apiRouter)

// 未命中的 API 路径必须返回 JSON 404，不能被下面的 SPA 回退吞成 200 HTML
// （2026-12-07 黑盒测试 M-1：/api/students、/api/groups 等都返回了 index.html）
const api404 = (req, res) => res.status(404).json({ error: '接口不存在', path: req.originalUrl })
app.use('/api', api404)
app.use('/pet-garden/api', api404)

// 生产模式：npm run build 后托管前端构建产物（dev 下 dist 不存在则跳过，走 vite :3001）
const DIST_DIR = join(__dirname, '../dist')
if (existsSync(DIST_DIR)) {
  // 静态资源（dist/ 内已含 pets/ 图片，base=/pet-garden/ 与前端请求路径一致）
  app.use('/pet-garden', express.static(DIST_DIR, {
    etag: true,
    // 之前是 express 默认的 max-age=0：白板每次刷新都要重下 2MB 宠物图。
    // 现在按内容类型分开：带 hash 的 assets 永久缓存；宠物图 7 天；index.html 不缓存。
    setHeaders(res, filePath) {
      if (filePath.endsWith('index.html')) {
        res.setHeader('Cache-Control', 'no-cache')
      } else if (filePath.includes(`${sep}assets${sep}`)) {
        res.setHeader('Cache-Control', 'public, max-age=31536000, immutable')
      } else if (filePath.includes(`${sep}pets${sep}`)) {
        res.setHeader('Cache-Control', 'public, max-age=604800')
      } else {
        res.setHeader('Cache-Control', 'public, max-age=3600')
      }
    }
  }))
  // 根路径重定向
  app.get('/', (req, res) => res.redirect('/pet-garden/'))
  // SPA 回退：非 /api、非 socket.io 的 /pet-garden/ 路由一律回 index.html
  app.get('/pet-garden/*', (req, res) => {
    if (req.path.includes('/socket.io')) {
      return res.status(404).end()
    }
    res.sendFile(join(DIST_DIR, 'index.html'))
  })
  console.log(`📦 生产模式：托管 ${DIST_DIR}`)
}

// 初始化默认评价规则
function initDefaultRules() {
  const defaultRules = [
    // 学习类 - 加分
    { name: '作业完成优秀', points: 1, category: '学习' },
    { name: '平时测验满分', points: 3, category: '学习' },
    { name: '平时测验达优秀', points: 2, category: '学习' },
    { name: '默写全对', points: 1, category: '学习' },
    { name: '订正态度认真', points: 1, category: '学习' },
    { name: '优秀作业,值得表扬', points: 1, category: '学习' },
    { name: '近期学习状态进步', points: 1, category: '学习' },
    { name: '被老师点名表扬', points: 1, category: '学习' },
    { name: '单元测验显著进步', points: 2, category: '学习' },
    // 学习类 - 扣分
    { name: '不交作业', points: -1, category: '学习' },
    { name: '未完成作业', points: -2, category: '学习' },
    { name: '作业潦草', points: -1, category: '学习' },
    { name: '订正不认真', points: -2, category: '学习' },
    { name: '抄袭作业', points: -5, category: '学习' },
    { name: '考试作弊', points: -5, category: '学习' },
    { name: '学习显著退步', points: -2, category: '学习' },
    // 行为类 - 加分
    { name: '早读认真专注', points: 1, category: '行为' },
    { name: '课前准备充分', points: 1, category: '行为' },
    { name: '眼保健操全程认真', points: 1, category: '行为' },
    { name: '升旗仪式安静整齐', points: 1, category: '行为' },
    { name: '守纪表现优秀(被表扬)', points: 2, category: '行为' },
    { name: '主动帮助同学', points: 2, category: '行为' },
    { name: '拾金不昧(一般物品)', points: 2, category: '行为' },
    { name: '拾金不昧(贵重物品)', points: 5, category: '行为' },
    { name: '主动帮助生病同学', points: 3, category: '行为' },
    { name: '主动调解同学矛盾、化解冲突', points: 3, category: '行为' },
    { name: '做好人好事被学校提出表扬', points: 3, category: '行为' },
    { name: '积极参与校内外志愿服务', points: 3, category: '行为' },
    { name: '犯错主动认错,积极协商', points: 1, category: '行为' },
    // 行为类 - 扣分
    { name: '无故迟到或早退', points: -1, category: '行为' },
    { name: '未佩戴红领巾,不穿校服', points: -1, category: '行为' },
    { name: '私自旷课或课间操', points: -3, category: '行为' },
    { name: '上课讲话、开小差', points: -1, category: '行为' },
    { name: '扰乱课堂', points: -3, category: '行为' },
    { name: '课间追逐打闹', points: -3, category: '行为' },
    { name: '追逐打闹(酿成事故)', points: -3, category: '行为' },
    { name: '中午自习说话、随意走动', points: -1, category: '行为' },
    { name: '私自带玩具或零食或危险物品', points: -3, category: '行为' },
    { name: '排队时说话或小动作不停,被点名', points: -1, category: '行为' },
    { name: '传播脏话或不良歌谣', points: -5, category: '行为' },
    { name: '撒谎、隐瞒真实情况', points: -2, category: '行为' },
    { name: '说脏话,骂人,起绰号', points: -2, category: '行为' },
    { name: '欺负、推搡、伤害同学', points: -10, category: '行为' },
    { name: '挑拨离间、拉帮结派', points: -3, category: '行为' },
    { name: '不尊重同学、孤立他人', points: -3, category: '行为' },
    { name: '为私欲包庇犯错者', points: -3, category: '行为' },
    { name: '恶意举报、诬陷他人', points: -3, category: '行为' },
    { name: '破坏校园设施', points: -5, category: '行为' },
    // 健康类 - 加分
    { name: '认真完成包干区值日', points: 1, category: '健康' },
    { name: '主动为班级擦黑板', points: 1, category: '健康' },
    { name: '主动整理讲台', points: 1, category: '健康' },
    { name: '主动整理黑板粉笔槽', points: 1, category: '健康' },
    { name: '主动倒垃圾并套垃圾袋', points: 2, category: '健康' },
    { name: '座位整洁无涂画,桌椅干净', points: 1, category: '健康' },
    { name: '座位周围无垃圾', points: 1, category: '健康' },
    // 健康类 - 扣分
    { name: '打扫包干区时间玩耍,不认真', points: -2, category: '健康' },
    { name: '个人座位卫生不合格', points: -1, category: '健康' },
    { name: '校园内乱扔垃圾', points: -1, category: '健康' },
    { name: '桌洞脏乱、物品杂乱', points: -1, category: '健康' },
    { name: '破坏卫生、乱涂乱画', points: -2, category: '健康' },
    { name: '浪费粮食', points: -2, category: '健康' },
    { name: '破坏班级绿植、把玩绿植', points: -3, category: '健康' },
    // 其他类 - 加分
    { name: '主动整理图书、摆放整齐', points: 2, category: '其他' },
    { name: '主动帮同学更换桌椅', points: 2, category: '其他' },
    { name: '主动承担班级任务', points: 2, category: '其他' },
    { name: '积极参加班级墙面布置', points: 2, category: '其他' },
    { name: '积极参加班级或学校活动', points: 1, category: '其他' },
    { name: '活动中表现优秀', points: 2, category: '其他' },
    { name: '代表班级参赛', points: 3, category: '其他' },
    { name: '校级比赛:一等奖', points: 5, category: '其他' },
    { name: '校级比赛:二等奖', points: 4, category: '其他' },
    { name: '校级比赛:三等奖', points: 3, category: '其他' },
    { name: '区级及以上:一等奖', points: 8, category: '其他' },
    { name: '区级及以上:二等奖', points: 6, category: '其他' },
    { name: '区级及以上:三等奖', points: 4, category: '其他' },
    { name: '联欢会或文艺汇演积极参与', points: 2, category: '其他' },
    { name: '为班级争得荣誉', points: 5, category: '其他' },
    { name: '小组全周无违纪、全员交作业', points: 2, category: '其他' },
    // 其他类 - 扣分
    { name: '损坏公物、乱刻乱画', points: -1, category: '其他' },
    { name: '浪费水电、屡教不改', points: -1, category: '其他' },
    { name: '故意玩弄损坏公共电器', points: -3, category: '其他' },
    { name: '故意损坏卫生工具', points: -2, category: '其他' },
    { name: '扣分严重/打架/作弊/严重违纪', points: -8, category: '其他' },
  ]

  const insertRule = db.prepare('INSERT INTO evaluation_rules (id, name, points, category, is_custom, created_at) VALUES (?, ?, ?, ?, 0, ?)')
  const now = Date.now()
  for (const rule of defaultRules) {
    insertRule.run(uuidv4(), rule.name, rule.points, rule.category, now)
  }
  console.log(`✅ 初始化 ${defaultRules.length} 条默认评价规则`)
}

// 错误处理
process.on('uncaughtException', (err) => {
  console.error('Uncaught Exception:', err)
})

process.on('unhandledRejection', (reason, promise) => {
  console.error('Unhandled Rejection at:', promise, 'reason:', reason)
})

// 全局错误处理：未捕获异常返回 JSON（而非 Express 默认 HTML 错误页）
app.use((err, req, res, next) => {
  // 请求体不是合法 JSON：给可读的 400，不把解析器原文吐回去（黑盒测试 L-1）
  if (err && (err.type === 'entity.parse.failed' || err instanceof SyntaxError)) {
    console.warn('[WARN] JSON 解析失败', req.method, req.originalUrl)
    if (res.headersSent) return next(err)
    return res.status(400).json({ error: '请求体不是合法 JSON' })
  }
  if (err && err.type === 'entity.too.large') {
    if (res.headersSent) return next(err)
    return res.status(413).json({ error: '请求体过大' })
  }
  // 结构化日志：便于 docker logs 里 grep [ERROR] 做错误分析
  console.error('[ERROR]', JSON.stringify({
    method: req.method,
    path: req.originalUrl,
    message: err && err.message,
    stack: err && err.stack ? String(err.stack).split('\n').slice(0, 4).join(' | ') : undefined,
    ts: Date.now()
  }))
  if (res.headersSent) {
    return next(err)
  }
  res.status(err.status || 500).json({ error: err.expose ? err.message : '服务器内部错误' })
})

// 启动服务器（单进程同时提供 静态 + API + WebSocket）
const server = http.createServer(app)

// WebSocket 实时同步：挂同一 http server（生产单端口；dev 由 vite 代理 /pet-garden/socket.io 透传）
// path 带 base 前缀，前端与 nginx 反代（deployer 已配 Upgrade/3600s）均按此路径
const io = new SocketIOServer(server, {
  path: '/pet-garden/socket.io',
  cors: { origin: true, credentials: true },
  pingInterval: 25000,
  pingTimeout: 60000
})
setIO(io)

// 游客演示班级：只在 guest 还没有任何班级时创建一次（失败不影响启动）
try {
  const seeded = seedDemoClass()
  if (seeded.seeded) console.log(`[SEED] 演示班级就绪：${seeded.className}（${seeded.students} 人）`)
} catch (e) {
  console.error('[SEED] 演示数据初始化失败:', e.message)
}

server.listen(PORT, () => {
  console.log(`🚀 Server running on http://localhost:${PORT}`)
  console.log(`📡 WebSocket on /pet-garden/socket.io`)
  console.log(`📅 ${new Date().toLocaleString()}`)
})

// 优雅关闭（task-25）：先 io.close() 断开全部 WS → server.close() → 5s 兜底强退
// 修复幽灵进程：原实现只 server.close()，半开 WS 长连接（NAT/校园网）会让旧进程
// 长期持有"假在线"客户端，客户端不重连、事件收不到（quality 实测 3.5h 残留）
let shuttingDown = false
function shutdown(signal) {
  if (shuttingDown) return
  shuttingDown = true
  console.log(`${signal} received, shutting down gracefully`)
  const fallback = setTimeout(() => {
    console.error('优雅关闭超时（5s），强制退出')
    process.exit(1)
  }, 5000)
  fallback.unref()
  io.close(() => {
    server.close(() => {
      db.close()
      console.log('Server closed')
      process.exit(0)
    })
  })
}

process.on('SIGTERM', () => shutdown('SIGTERM'))

process.on('SIGINT', () => shutdown('SIGINT'))