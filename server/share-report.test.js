// @vitest-environment node
// 家校周报全流程（2026-12-09，落实 codex 分支建议第 4 项）
// 覆盖：生成分享链接 → 家长端免登录打开 → 敏感内容不外泄 → 撤销后旧链接失效
import { describe, it, expect, beforeAll, afterAll } from 'vitest'
import { unlinkSync } from 'node:fs'
import express from 'express'

const TMP_DB = `/tmp/classanimal-share-test-${Date.now()}.db`
process.env.DB_PATH = TMP_DB

const { initDb, db } = await import('./db.js')
const { default: shareRouter } = await import('./routes/share.js')
const { generateToken } = await import('./utils/token.js')

let server = null
let base = ''
const TOKEN = generateToken('u-share')

async function api(path, { method = 'GET', body, token = TOKEN } = {}) {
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

beforeAll(async () => {
  initDb()
  const now = Date.now()
  db.prepare('INSERT INTO users (id, username, password_hash, is_guest, created_at) VALUES (?, ?, ?, 0, ?)')
    .run('u-share', 'shareteacher', '', now)
  db.prepare('INSERT INTO classes (id, user_id, name, created_at, updated_at) VALUES (?, ?, ?, ?, ?)')
    .run('cls-s1', 'u-share', '周报班', now, now)
  db.prepare(`INSERT INTO students (id, class_id, name, student_no, total_points, pet_type, pet_level, pet_exp, created_at, is_demo)
              VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, 0)`)
    .run('stu-s1', 'cls-s1', '周报生', '01', 9, 'shiba', 1, 9, now)
  db.prepare(`INSERT INTO evaluation_records (id, class_id, student_id, points, reason, category, timestamp)
              VALUES (?, ?, ?, ?, ?, ?, ?)`)
    .run('ev-s1', 'cls-s1', 'stu-s1', 2, '课堂发言', '学习', now - 1000)
  // 观察记录：属于教师端信息，不应出现在家长周报里
  db.prepare(`INSERT INTO observations (id, student_id, class_id, dimension, tag, content, valence, source, created_at)
              VALUES (?, ?, ?, ?, NULL, ?, 1, 'teacher', ?)`)
    .run('obs-s1', 'stu-s1', 'cls-s1', 'moral', '教师私下观察内容', now - 2000)

  const app = express()
  app.use(express.json())
  app.use('/api/share', shareRouter)
  await new Promise((resolve) => {
    server = app.listen(0, '127.0.0.1', () => {
      base = `http://127.0.0.1:${server.address().port}/api/share`
      resolve()
    })
  })
})

afterAll(() => {
  if (server) server.close()
  try { db.close() } catch { /* 忽略 */ }
  try { unlinkSync(TMP_DB) } catch { /* 忽略 */ }
})

describe('家校周报全流程', () => {
  it('生成分享链接：返回 token / 有效期 / 路径', async () => {
    const res = await api('/student/stu-s1', { method: 'POST', body: { days: 7 } })
    expect(res.status).toBe(200)
    expect(res.body.token).toBeTruthy()
    expect(res.body.days).toBe(7)
    expect(res.body.expiresAt).toBeGreaterThan(Date.now())
    expect(res.body.path).toContain('/r/')
  })

  it('家长端免登录可打开，且能看到学生与本周记录', async () => {
    const created = await api('/student/stu-s1', { method: 'POST', body: { days: 7 } })
    const token = created.body.token
    const res = await api('/' + token, { token: null }) // 不带登录态
    expect(res.status).toBe(200)
    expect(res.body.report.student.name).toBe('周报生')
    expect(Array.isArray(res.body.report.records)).toBe(true)
    expect(res.body.report.recordCount).toBeGreaterThanOrEqual(1)
  })

  it('敏感内容不外泄：负面观察 / 预警 / AI 结论都不出现', async () => {
    // 再加一条"需关注"的负面观察：设计上绝不进周报
    db.prepare(`INSERT INTO observations (id, student_id, class_id, dimension, tag, content, valence, source, created_at)
                VALUES (?, ?, ?, ?, NULL, ?, -1, 'teacher', ?)`)
      .run('obs-neg', 'stu-s1', 'cls-s1', 'moral', '家里有变故情绪低落', Date.now())

    const created = await api('/student/stu-s1', { method: 'POST', body: { days: 7 } })
    const res = await api('/' + created.body.token, { token: null })
    const blob = JSON.stringify(res.body)
    // 负面观察不得出现
    expect(blob).not.toContain('家里有变故情绪低落')
    expect(blob).not.toContain('预警')
    expect(blob).not.toContain('五维')
    expect(blob).not.toContain('AI 画像')
    // 正面观察按设计会出现（老师写正面观察时界面有提示）
    expect(blob).toContain('教师私下观察内容')
  })

  it('撤销后旧链接失效（410），且不能再打开', async () => {
    const created = await api('/student/stu-s1', { method: 'POST', body: { days: 7 } })
    const token = created.body.token
    expect((await api('/' + token, { token: null })).status).toBe(200)

    const revoke = await api('/' + token, { method: 'DELETE' })
    expect(revoke.status).toBe(200)
    expect(revoke.body.success).toBe(true)

    const after = await api('/' + token, { token: null })
    expect(after.status).toBe(410)
  })

  it('不存在的 token 返回 404', async () => {
    const res = await api('/not-a-real-token', { token: null })
    expect(res.status).toBe(404)
  })
})
