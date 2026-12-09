// @vitest-environment node
// 注册即建班 单测（2026-12-08 优化轮）
// 覆盖：注册成功后同一事务内建好班级、返回 classId、邮箱唯一、验证码校验、密码长度
import { describe, it, expect, beforeAll, afterAll } from 'vitest'
import { unlinkSync } from 'node:fs'
import crypto from 'node:crypto'
import express from 'express'

const TMP_DB = `/tmp/classanimal-register-test-${Date.now()}.db`
process.env.DB_PATH = TMP_DB
// 邮件不真发：未配置 SMTP 时 mailer 进入开发模式，验证码打到日志
delete process.env.SMTP_HOST
process.env.EMAIL_DEV_MODE = '1'

const { initDb, db } = await import('./db.js')
const { default: authRouter } = await import('./routes/auth.js')
const { generateToken } = await import('./utils/token.js')

let server = null
let base = ''

async function api(path, { method = 'GET', token = null, body } = {}) {
  const headers = {}
  if (token) headers.Authorization = `Bearer ${token}`
  if (body !== undefined) headers['Content-Type'] = 'application/json'
  const res = await fetch(`${base}${path}`, {
    method,
    headers,
    body: body === undefined ? undefined : JSON.stringify(body)
  })
  let json = null
  try { json = await res.json() } catch { json = null }
  return { status: res.status, body: json }
}

/** 直接从库里取最近一条验证码的哈希对应的明文是拿不到的，
 *  但开发模式会把明文打到 console；测试里改从 email_codes 表读 code_hash 反查太绕，
 *  所以这里用"临时替换哈希"的方式：插入一条已知明文的码。 */
function insertKnownCode(email, purpose, code) {
  const secret = process.env.TOKEN_SECRET || 'pet-garden-token-secret'
  const hash = crypto.createHash('sha256').update(`${email}|${code}|${secret}`).digest('hex')
  const now = Date.now()
  db.prepare(`INSERT INTO email_codes (id, email, code_hash, purpose, expires_at, attempts, used, created_at)
              VALUES (?, ?, ?, ?, ?, 0, 0, ?)`)
    .run(`code-${now}-${Math.random()}`, email, hash, purpose, now + 10 * 60 * 1000, now)
}

beforeAll(async () => {
  initDb()
  const app = express()
  app.use(express.json())
  app.use('/api/auth', authRouter)
  await new Promise((resolve) => {
    server = app.listen(0, '127.0.0.1', () => {
      base = `http://127.0.0.1:${server.address().port}/api/auth`
      resolve()
    })
  })
})

afterAll(() => {
  if (server) server.close()
  try { db.close() } catch { /* 忽略 */ }
  try { unlinkSync(TMP_DB) } catch { /* 忽略 */ }
})

describe('注册即建班', () => {
  it('注册成功后自动创建「XX的班级」并返回 classId', async () => {
    const email = 'teacher-a@example.com'
    insertKnownCode(email, 'register', '123456')
    const res = await api('/register', {
      method: 'POST',
      body: { username: '张老师', password: 'pass12345', email, code: '123456' }
    })
    expect(res.status).toBe(200)
    expect(res.body.success).toBe(true)
    expect(res.body.token).toBeTruthy()
    expect(res.body.classId).toBeTruthy()

    // 库里确实有 1 个班，且属于该用户
    const cls = db.prepare('SELECT id, name, user_id FROM classes WHERE id = ?').get(res.body.classId)
    expect(cls).toBeTruthy()
    expect(cls.name).toBe('张老师的班级')
    expect(cls.user_id).toBe(res.body.user.id)

    const count = db.prepare('SELECT COUNT(*) c FROM classes WHERE user_id = ?').get(res.body.user.id).c
    expect(count).toBe(1)
  })

  it('新账号拿到 token 后能直接读到自己刚建的班', async () => {
    const email = 'teacher-b@example.com'
    insertKnownCode(email, 'register', '234567')
    const reg = await api('/register', {
      method: 'POST',
      body: { username: '李老师', password: 'pass12345', email, code: '234567' }
    })
    expect(reg.status).toBe(200)
    // 用返回的 token 反查用户 id（/me）
    const me = await api('/me', { token: reg.body.token })
    expect(me.status).toBe(200)
    expect(me.body.user.isGuest).toBe(false)
    const cls = db.prepare('SELECT COUNT(*) c FROM classes WHERE user_id = ?').get(me.body.user.id).c
    expect(cls).toBe(1)
  })

  it('同一邮箱不能注册两次', async () => {
    const email = 'dup@example.com'
    insertKnownCode(email, 'register', '345678')
    const first = await api('/register', {
      method: 'POST',
      body: { username: '王老师', password: 'pass12345', email, code: '345678' }
    })
    expect(first.status).toBe(200)

    insertKnownCode(email, 'register', '456789')
    const second = await api('/register', {
      method: 'POST',
      body: { username: '另一个王老师', password: 'pass12345', email, code: '456789' }
    })
    expect(second.status).toBe(400)
    expect(second.body.error).toContain('邮箱')
  })

  it('验证码错误不能注册', async () => {
    const email = 'badcode@example.com'
    insertKnownCode(email, 'register', '111111')
    const res = await api('/register', {
      method: 'POST',
      body: { username: '赵老师', password: 'pass12345', email, code: '999999' }
    })
    expect(res.status).toBe(400)
    expect(res.body.error).toContain('验证码')
    // 没建出用户
    expect(db.prepare('SELECT COUNT(*) c FROM users WHERE email = ?').get(email).c).toBe(0)
  })

  it('密码少于 8 位被拒，且不建班', async () => {
    const email = 'short@example.com'
    insertKnownCode(email, 'register', '222222')
    const before = db.prepare('SELECT COUNT(*) c FROM classes').get().c
    const res = await api('/register', {
      method: 'POST',
      body: { username: '孙老师', password: '123', email, code: '222222' }
    })
    expect(res.status).toBe(400)
    expect(res.body.error).toContain('8')
    expect(db.prepare('SELECT COUNT(*) c FROM classes').get().c).toBe(before)
  })

  it('保留用户名（admin/guest）不可注册', async () => {
    const email = 'reserved@example.com'
    insertKnownCode(email, 'register', '333333')
    const res = await api('/register', {
      method: 'POST',
      body: { username: 'admin', password: 'pass12345', email, code: '333333' }
    })
    expect(res.status).toBe(400)
  })
})
