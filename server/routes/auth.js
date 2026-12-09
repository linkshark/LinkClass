import { Router } from 'express'
import { v4 as uuidv4 } from 'uuid'
import { db } from '../db.js'
import { hashPassword, verifyPassword } from '../utils/password.js'
import crypto from 'node:crypto'
import { sendCodeMail, resolveMailConfig, devMode } from '../utils/mailer.js'
import { generateToken, verifyToken } from '../utils/token.js'
import { authMiddleware } from '../middleware/auth.js'

const router = Router()

// ---------------- 邮箱验证码（注册 / 找回密码） ----------------
const CODE_TTL = 10 * 60 * 1000
const CODE_MAX_ATTEMPTS = 5
const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/

function hashCode(email, code) {
  const secret = process.env.TOKEN_SECRET || 'pet-garden-token-secret'
  return crypto.createHash('sha256').update(`${email}|${code}|${secret}`).digest('hex')
}

function genCode() {
  return String(Math.floor(100000 + Math.random() * 900000))
}

// 同一邮箱 5 分钟内最多 1 次、1 小时最多 5 次；同一 IP 1 小时最多 20 次
function codeRateLimited(email, ip) {
  const now = Date.now()
  const recent = db.prepare('SELECT COUNT(*) c FROM email_codes WHERE email = ? AND created_at > ?').get(email, now - 60 * 1000).c
  if (recent > 0) return '验证码刚发过，请 1 分钟后再试'
  const hour = db.prepare('SELECT COUNT(*) c FROM email_codes WHERE email = ? AND created_at > ?').get(email, now - 60 * 60 * 1000).c
  if (hour >= 5) return '这个邮箱今天发得太频繁了，请 1 小时后再试'
  const byIp = codeHits.get(ip) || { count: 0, firstAt: now }
  if (now - byIp.firstAt > 60 * 60 * 1000) { byIp.count = 0; byIp.firstAt = now }
  if (byIp.count >= 20) return '请求太频繁，请稍后再试'
  byIp.count += 1
  codeHits.set(ip, byIp)
  return null
}
const codeHits = new Map()

function saveCode(email, purpose) {
  const code = genCode()
  const now = Date.now()
  db.prepare(`INSERT INTO email_codes (id, email, code_hash, purpose, expires_at, attempts, used, created_at)
              VALUES (?, ?, ?, ?, ?, 0, 0, ?)`)
    .run(require_uuid(), email, hashCode(email, code), purpose, now + CODE_TTL, now)
  // 顺手清理过期码
  try { db.prepare('DELETE FROM email_codes WHERE expires_at < ?').run(now - 24 * 60 * 60 * 1000) } catch { /* 忽略 */ }
  return code
}

function verifyCode(email, purpose, code) {
  const row = db.prepare(`SELECT * FROM email_codes WHERE email = ? AND purpose = ? AND used = 0
                          ORDER BY created_at DESC LIMIT 1`).get(email, purpose)
  if (!row) return { ok: false, error: '请先获取验证码' }
  if (row.expires_at < Date.now()) return { ok: false, error: '验证码已过期，请重新获取' }
  if (row.attempts >= CODE_MAX_ATTEMPTS) return { ok: false, error: '错误次数过多，请重新获取验证码' }
  if (row.code_hash !== hashCode(email, code)) {
    db.prepare('UPDATE email_codes SET attempts = attempts + 1 WHERE id = ?').run(row.id)
    return { ok: false, error: '验证码不正确' }
  }
  db.prepare('UPDATE email_codes SET used = 1 WHERE id = ?').run(row.id)
  return { ok: true }
}

import { randomUUID } from 'node:crypto'
function require_uuid() { return randomUUID() }


// ---------------- 注册（邮箱验证码，默认开放） ----------------
router.post('/register/request-code', async (req, res) => {
  try {
    if (process.env.ALLOW_REGISTER === '0') return res.status(403).json({ error: '本系统暂未开放注册' })
    const email = String(req.body?.email || '').trim().toLowerCase()
    if (!EMAIL_RE.test(email)) return res.status(400).json({ error: '邮箱格式不对' })
    if (db.prepare('SELECT id FROM users WHERE email = ?').get(email)) {
      return res.status(400).json({ error: '这个邮箱已经注册过了，可以直接登录或用「忘记密码」' })
    }
    const limited = codeRateLimited(email, clientIp(req))
    if (limited) return res.status(429).json({ error: limited })
    const code = saveCode(email, 'register')
    const r = await sendCodeMail(email, code, 'register')
    if (!r.sent && !r.dev) return res.status(500).json({ error: '邮件发送失败，请稍后再试' })
    res.json({ success: true, dev: !!r.dev, message: r.dev ? '邮件服务未配置：验证码已写入服务端日志' : '验证码已发送，请查收邮箱' })
  } catch (error) {
    console.error('[AUTH] 注册发码失败:', error.message)
    res.status(500).json({ error: '发送失败' })
  }
})

router.post('/register', (req, res) => {
  try {
    if (process.env.ALLOW_REGISTER === '0') return res.status(403).json({ error: '本系统暂未开放注册' })
    const username = String(req.body?.username || '').trim()
    const password = String(req.body?.password || '')
    const email = String(req.body?.email || '').trim().toLowerCase()
    const code = String(req.body?.code || '').trim()
    if (!EMAIL_RE.test(email)) return res.status(400).json({ error: '邮箱格式不对' })
    if (!/^[a-zA-Z0-9_\u4e00-\u9fa5]{3,20}$/.test(username)) {
      return res.status(400).json({ error: '用户名需为 3-20 位字母/数字/下划线/中文' })
    }
    if (password.length < 8) return res.status(400).json({ error: '密码至少 8 位' })
    if (RESERVED.has(username.toLowerCase())) return res.status(400).json({ error: '这个用户名不可用' })
    const verify = verifyCode(email, 'register', code)
    if (!verify.ok) return res.status(400).json({ error: verify.error })
    if (db.prepare('SELECT id FROM users WHERE username = ?').get(username)) {
      return res.status(400).json({ error: '用户名已被占用' })
    }
    if (db.prepare('SELECT id FROM users WHERE email = ?').get(email)) {
      return res.status(400).json({ error: '这个邮箱已经注册过了' })
    }
    const id = require_uuid()
    // 注册即建班：老师注册完立刻有班级可用，不会看到一片空白
    // （事务：用户与班级要么都建好，要么都不建）
    let classId = null
    const now = Date.now()
    const createUserWithClass = db.transaction(() => {
      db.prepare('INSERT INTO users (id, username, password_hash, is_guest, created_at, email, is_admin, email_verified) VALUES (?, ?, ?, 0, ?, ?, 0, 1)')
        .run(id, username, hashPassword(password), now, email)
      classId = require_uuid()
      db.prepare('INSERT INTO classes (id, user_id, name, created_at, updated_at) VALUES (?, ?, ?, ?, ?)')
        .run(classId, id, `${username}的班级`, now, now)
    })
    createUserWithClass()
    try {
      // 契约与 classes.js 一致：{ class: {...} }，客户端 useRealtime 读 e.class
      broadcast('class_added', { class: { id: classId, name: `${username}的班级`, user_id: id, created_at: now, updated_at: now } })
    } catch { /* 实时通道不可用不影响注册 */ }
    const token = generateToken(id)
    res.json({
      success: true,
      token,
      user: { id, username, isGuest: false, email, isAdmin: false },
      classId,
      message: '注册成功，已为你建好一个班级，可以开始导入学生了'
    })
  } catch (error) {
    console.error('[AUTH] 注册失败:', error.message)
    res.status(500).json({ error: '注册失败' })
  }
})

// ---------------- 忘记密码 ----------------
router.post('/forgot/request-code', async (req, res) => {
  try {
    const email = String(req.body?.email || '').trim().toLowerCase()
    if (!EMAIL_RE.test(email)) return res.status(400).json({ error: '邮箱格式不对' })
    const limited = codeRateLimited(email, clientIp(req))
    if (limited) return res.status(429).json({ error: limited })
    const user = db.prepare('SELECT id FROM users WHERE email = ?').get(email)
    if (!user) return res.json({ success: true, message: '如果这个邮箱注册过，验证码会很快发到邮箱' })
    const code = saveCode(email, 'reset')
    const r = await sendCodeMail(email, code, 'reset')
    if (!r.sent && !r.dev) return res.status(500).json({ error: '邮件发送失败，请稍后再试' })
    res.json({ success: true, dev: !!r.dev, message: r.dev ? '邮件服务未配置：验证码已写入服务端日志' : '验证码已发送，请查收邮箱' })
  } catch (error) {
    console.error('[AUTH] 找回发码失败:', error.message)
    res.status(500).json({ error: '发送失败' })
  }
})

router.post('/forgot/reset', (req, res) => {
  try {
    const email = String(req.body?.email || '').trim().toLowerCase()
    const code = String(req.body?.code || '').trim()
    const password = String(req.body?.newPassword || req.body?.password || '')
    if (!EMAIL_RE.test(email)) return res.status(400).json({ error: '邮箱格式不对' })
    if (password.length < 8) return res.status(400).json({ error: '新密码至少 8 位' })
    const user = db.prepare('SELECT id FROM users WHERE email = ?').get(email)
    if (!user) return res.status(400).json({ error: '邮箱或验证码不正确' })
    const verify = verifyCode(email, 'reset', code)
    if (!verify.ok) return res.status(400).json({ error: verify.error })
    db.prepare('UPDATE users SET password_hash = ? WHERE id = ?').run(hashPassword(password), user.id)
    res.json({ success: true, message: '密码已重置，请用新密码登录' })
  } catch (error) {
    console.error('[AUTH] 重置失败:', error.message)
    res.status(500).json({ error: '重置失败' })
  }
})

// 登录（2026-12-07 安全整改：IP + 账号双维度限流，防撞库）
router.post('/login', (req, res) => {
  // 统一登录：admin + 教师密码也能从普通登录框进入（等价于管理员入口）
  try {
    const uname = String((req.body && req.body.username) || '').trim().toLowerCase()
    const pwd = String((req.body && req.body.password) || '')
    const teacherPwd = process.env.TEACHER_PASSWORD
    if (uname === 'admin' && teacherPwd && pwd === teacherPwd) {
      let admin = db.prepare("SELECT * FROM users WHERE username = 'admin'").get()
      if (!admin) {
        const id = require_uuid()
        db.prepare("INSERT INTO users (id, username, password_hash, is_guest, created_at, is_admin) VALUES (?, 'admin', ?, 0, ?, 1)")
          .run(id, hashPassword(teacherPwd), Date.now())
        admin = db.prepare('SELECT * FROM users WHERE id = ?').get(id)
      } else {
        db.prepare('UPDATE users SET password_hash = ?, is_admin = 1 WHERE id = ?').run(hashPassword(teacherPwd), admin.id)
      }
      const token = generateToken(admin.id)
      return res.json({ success: true, token, user: { id: admin.id, username: 'admin', isGuest: false, isAdmin: true, email: admin.email || null } })
    }
  } catch (e) {
    console.error('[AUTH] 管理员登录失败:', e.message)
  }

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
    user: { id: user.id, username: user.username, isGuest: !!user.is_guest, email: user.email || null, isAdmin: !!user.is_admin }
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

  // 教师密码 = 管理员入口：自动创建/复用 is_admin=1 的 admin 账号
  let admin = db.prepare("SELECT * FROM users WHERE username = 'admin'").get()
  if (!admin) {
    const id = require_uuid()
    db.prepare("INSERT INTO users (id, username, password_hash, is_guest, created_at, is_admin) VALUES (?, 'admin', ?, 0, ?, 1)")
      .run(id, hashPassword(require_uuid()), Date.now())
    admin = db.prepare('SELECT * FROM users WHERE id = ?').get(id)
  } else if (!admin.is_admin) {
    db.prepare('UPDATE users SET is_admin = 1 WHERE id = ?').run(admin.id)
  }
  // 统一登录：管理员也能用「用户名 admin + 教师密码」从普通登录框进来
  try {
    db.prepare('UPDATE users SET password_hash = ? WHERE id = ?').run(hashPassword(expected), admin.id)
  } catch { /* 忽略 */ }

  // 历史数据归属迁移：老师此前一直用教师密码登录（映射到 guest），班级挂在 guest 名下。
  // 改成管理员账号后，把这些班级一次性判给管理员（仅当管理员还没有自己的班级时执行，幂等）。
  try {
    const guest = db.prepare("SELECT id FROM users WHERE username = 'guest'").get()
    if (guest && guest.id !== admin.id) {
      const adminOwn = db.prepare('SELECT COUNT(*) c FROM classes WHERE user_id = ?').get(admin.id).c
      const guestOwn = db.prepare('SELECT COUNT(*) c FROM classes WHERE user_id = ?').get(guest.id).c
      if (adminOwn === 0 && guestOwn > 0) {
        const moved = db.prepare('UPDATE classes SET user_id = ? WHERE user_id = ?').run(admin.id, guest.id)
        console.log(`[AUTH] 历史班级归属迁移：guest → admin，共 ${moved.changes} 个班级`)
      }
    }
  } catch (e) {
    console.error('[AUTH] 班级归属迁移失败（不影响登录）:', e.message)
  }

  const token = generateToken(admin.id)
  res.json({
    success: true,
    token,
    user: { id: admin.id, username: '管理员', isGuest: false, isAdmin: true, email: admin.email || null }
  })
})

// 获取当前用户信息
router.get('/me', authMiddleware, (req, res) => {
  const user = db.prepare('SELECT id, username, is_guest, email, is_admin FROM users WHERE id = ?').get(req.userId)
  if (!user) {
    return res.status(404).json({ error: '用户不存在' })
  }
  res.json({
    user: {
      id: user.id,
      username: user.username,
      isGuest: !!user.is_guest,
      email: user.email || null,
      isAdmin: !!user.is_admin
    }
  })
})

export default router
