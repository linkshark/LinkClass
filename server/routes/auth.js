import { Router } from 'express'
import { v4 as uuidv4 } from 'uuid'
import { db } from '../db.js'
import { hashPassword, verifyPassword } from '../utils/password.js'
import { generateToken, verifyToken } from '../utils/token.js'
import { authMiddleware } from '../middleware/auth.js'

const router = Router()

// 注册（2026-12-07 安全整改）：
//   · 默认关闭自助注册（真实部署只有教师一个人用，开放注册=给攻击者开门）
//   · 需要时设 ALLOW_REGISTER=1 打开，同时限流 + 保留字
router.post('/register', (req, res) => {
  if (process.env.ALLOW_REGISTER !== '1') {
    return res.status(403).json({ error: '本系统未开放自助注册' })
  }
  const ip = clientIp(req)
  if (rateBlocked('reg:' + ip, 5, 60 * 60 * 1000)) {
    return res.status(429).json({ error: '注册太频繁，请稍后再试' })
  }
  rateHit('reg:' + ip, 60 * 60 * 1000)

  const { username, password } = req.body

  if (!username || !password) {
    return res.status(400).json({ error: '用户名和密码不能为空' })
  }
  if (RESERVED.has(String(username).toLowerCase())) {
    return res.status(400).json({ error: '这个用户名不可用' })
  }

  if (username.length < 3 || username.length > 20) {
    return res.status(400).json({ error: '用户名长度3-20字符' })
  }

  if (password.length < 6) {
    return res.status(400).json({ error: '密码至少6位' })
  }

  // 检查用户名是否已存在
  const existingUser = db.prepare('SELECT id FROM users WHERE username = ?').get(username)
  if (existingUser) {
    return res.status(400).json({ error: '用户名已存在' })
  }

  const userId = uuidv4()
  const passwordHash = hashPassword(password)

  db.prepare('INSERT INTO users (id, username, password_hash, is_guest, created_at) VALUES (?, ?, ?, ?, ?)')
    .run(userId, username, passwordHash, 0, Date.now())

  const token = generateToken(userId)
  res.json({
    success: true,
    token,
    user: { id: userId, username, isGuest: false }
  })
})

// 登录（2026-12-07 安全整改：IP + 账号双维度限流，防撞库）
router.post('/login', (req, res) => {
  const ip = clientIp(req)
  const uname = typeof req.body?.username === 'string' ? req.body.username : ''
  if (rateBlocked('login:ip:' + ip, 20, 10 * 60 * 1000) || rateBlocked('login:u:' + uname, 8, 10 * 60 * 1000)) {
    return res.status(429).json({ error: '登录尝试太频繁，请 10 分钟后再试' })
  }
  rateHit('login:ip:' + ip, 10 * 60 * 1000)
  rateHit('login:u:' + uname, 10 * 60 * 1000)

  const { username, password } = req.body

  if (!username || !password) {
    return res.status(400).json({ error: '用户名和密码不能为空' })
  }

  const user = db.prepare('SELECT id, username, password_hash, is_guest FROM users WHERE username = ?').get(username)

  if (!user) {
    // 子账号（协作者）：登录后映射到主账号，令牌里带上操作人与角色
    const sub = db.prepare('SELECT * FROM sub_accounts WHERE username = ?').get(username)
    if (!sub || !verifyPassword(password, sub.password_hash)) {
      return res.status(401).json({ error: '用户名或密码错误' })
    }
    const token = generateToken(sub.parent_user_id, sub.id, sub.role || 'editor')
    return res.json({
      success: true,
      token,
      user: { id: sub.parent_user_id, username: sub.username, isGuest: false, actorName: sub.display_name || sub.username, role: sub.role || 'editor' }
    })
  }

  if (!verifyPassword(password, user.password_hash)) {
    return res.status(401).json({ error: '用户名或密码错误' })
  }

  const token = generateToken(user.id)
  res.json({
    success: true,
    token,
    user: { id: user.id, username: user.username, isGuest: !!user.is_guest }
  })
})

// 教师密码登录限流：同一来源 10 分钟内最多失败 5 次（内存计数，重启清零）
// 内网也挡一下——密码是孩子教室里公开可看到的，不设限流等于把写权限打开
const LOGIN_WINDOW = 10 * 60 * 1000
const LOGIN_MAX_FAILS = 8   // 8 次：既挡暴力破解，又不至于课堂上误锁老师
const loginFails = new Map() // key = ip → { count, firstAt }

function clientIp(req) {
  const xrip = req.headers['x-real-ip']
  return (typeof xrip === 'string' && xrip) ? xrip : (req.ip || req.socket?.remoteAddress || 'unknown')
}

function rateBlocked(key, limit, windowMs) {
  const rec = counters.get(key)
  if (!rec) return false
  if (Date.now() - rec.firstAt > windowMs) {
    counters.delete(key)
    return false
  }
  return rec.count >= limit
}

function rateHit(key, windowMs) {
  const rec = counters.get(key)
  if (!rec || Date.now() - rec.firstAt > windowMs) {
    counters.set(key, { count: 1, firstAt: Date.now() })
  } else {
    rec.count += 1
  }
}

// 通用计数器（注册/登录/分享 token 探测共用）
const counters = new Map()

// 保留用户名：避免与系统账号/角色冲突
const RESERVED = new Set(['admin', 'administrator', 'root', 'system', 'teacher', 'guest', 'classanimal', 'petgarden'])

function loginBlocked(ip) {
  return rateBlocked(ip, LOGIN_MAX_FAILS, LOGIN_WINDOW)
}

function recordLoginFail(ip) {
  rateHit(ip, LOGIN_WINDOW)
}

// 教师密码登录（大屏教师模式：进入共享班级数据的写身份）
// 密码只能来自 TEACHER_PASSWORD 环境变量（部署侧 deploy/.env 提供）。
// 刻意不设默认值：缺失时直接 503，绝不用弱默认密码把线上敞开。
// 返回的 HMAC token 与注册/登录同机制（30 天有效），userId 指向共享 guest 数据
router.post('/teacher', (req, res) => {
  const expected = process.env.TEACHER_PASSWORD
  if (!expected) {
    console.error('[AUTH] TEACHER_PASSWORD 未配置：教师登录不可用（检查 deploy/.env）')
    return res.status(503).json({ error: '服务未配置教师密码，请联系管理员' })
  }
  // 取真实来源：nginx 会写 X-Real-IP；直连时退回 socket 地址。
  // 只信本机反代来的值（其他来源伪造 header 也没用，因为反代会覆盖）。
  const xrip = req.headers['x-real-ip']
  const ip = (typeof xrip === 'string' && xrip) ? xrip : (req.ip || req.socket?.remoteAddress || 'unknown')
  if (loginBlocked(ip)) {
    return res.status(429).json({ error: '尝试太频繁，请 10 分钟后再试' })
  }
  const { password } = req.body
  if (!password || password !== expected) {
    recordLoginFail(ip)
    return res.status(401).json({ error: '教师密码不正确' })
  }
  loginFails.delete(ip)

  const guest = db.prepare('SELECT id FROM users WHERE username = ?').get('guest')
  if (!guest) {
    return res.status(500).json({ error: 'guest 用户不存在，请重启服务' })
  }

  const token = generateToken(guest.id)
  res.json({
    success: true,
    token,
    user: { id: guest.id, username: '老师', isGuest: false }
  })
})

// 获取当前用户信息
router.get('/me', authMiddleware, (req, res) => {
  const user = db.prepare('SELECT id, username, is_guest FROM users WHERE id = ?').get(req.userId)
  if (!user) {
    return res.status(404).json({ error: '用户不存在' })
  }
  res.json({
    user: {
      id: user.id,
      username: user.username,
      isGuest: !!user.is_guest
    }
  })
})

export default router
