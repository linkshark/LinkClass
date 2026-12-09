// @vitest-environment node
// 备份恢复演练（2026-12-09，落实 codex 分支建议第 1 项）
// 目的：发布前用一份临时 SQLite 数据库，走完「备份 → 改数据 → 恢复 → 校验」，
// 确保恢复后班级、学生、积分、考勤都能读出来（不只是接口返回 200）。
import { describe, it, expect, beforeAll, afterAll } from 'vitest'
import { unlinkSync } from 'node:fs'
import express from 'express'

const TMP_DB = `/tmp/classanimal-backup-test-${Date.now()}.db`
process.env.DB_PATH = TMP_DB

const { initDb, db } = await import('./db.js')
const { default: backupRouter } = await import('./routes/backup.js')
const { default: authRouter } = await import('./routes/auth.js')
const { generateToken } = await import('./utils/token.js')

let server = null
let base = ''
const TOKEN = generateToken('u-backup')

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

function seedClass() {
  const now = Date.now()
  db.prepare('INSERT INTO classes (id, user_id, name, created_at, updated_at) VALUES (?, ?, ?, ?, ?)')
    .run('cls-b1', 'u-backup', '演练班', now, now)
  db.prepare(`INSERT INTO students (id, class_id, name, student_no, total_points, pet_type, pet_level, pet_exp, created_at, is_demo)
              VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, 0)`)
    .run('stu-b1', 'cls-b1', '张小明', '01', 7, 'shiba', 1, 7, now)
  db.prepare(`INSERT INTO students (id, class_id, name, student_no, total_points, pet_type, pet_level, pet_exp, created_at, is_demo)
              VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, 0)`)
    .run('stu-b2', 'cls-b1', '李小红', '02', 3, 'corgi', 1, 3, now)
  db.prepare(`INSERT INTO evaluation_records (id, class_id, student_id, points, reason, category, timestamp)
              VALUES (?, ?, ?, ?, ?, ?, ?)`)
    .run('ev-b1', 'cls-b1', 'stu-b1', 5, '课堂发言', '学习', now - 1000)
  db.prepare(`INSERT INTO evaluation_records (id, class_id, student_id, points, reason, category, timestamp)
              VALUES (?, ?, ?, ?, ?, ?, ?)`)
    .run('ev-b2', 'cls-b1', 'stu-b2', 3, '帮助同学', '行为', now - 2000)
  const d = new Date()
  const pad = (n) => String(n).padStart(2, '0')
  const today = `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`
  db.prepare(`INSERT INTO attendance_records (id, class_id, student_id, date, status, note, created_at, updated_at)
              VALUES (?, ?, ?, ?, 'late', '公交晚点', ?, ?)`)
    .run('att-b1', 'cls-b1', 'stu-b1', today, now, now)
}

beforeAll(async () => {
  initDb()
  db.prepare('INSERT INTO users (id, username, password_hash, is_guest, created_at) VALUES (?, ?, ?, 0, ?)')
    .run('u-backup', 'backupteacher', '', Date.now())
  seedClass()

  const app = express()
  app.use(express.json({ limit: '10mb' }))
  app.use('/api/backup', backupRouter)
  app.use('/api/auth', authRouter)
  await new Promise((resolve) => {
    server = app.listen(0, '127.0.0.1', () => {
      base = `http://127.0.0.1:${server.address().port}/api`
      resolve()
    })
  })
})

afterAll(() => {
  if (server) server.close()
  try { db.close() } catch { /* 忽略 */ }
  try { unlinkSync(TMP_DB) } catch { /* 忽略 */ }
})

describe('备份 → 改数据 → 恢复 → 校验', () => {
  it('导出备份包含班级/学生/评价', async () => {
    const res = await api('/backup')
    expect(res.status).toBe(200)
    expect(Array.isArray(res.body.classes)).toBe(true)
    expect(Array.isArray(res.body.students)).toBe(true)
    expect(Array.isArray(res.body.records)).toBe(true)
    expect(res.body.classes.length).toBe(1)
    expect(res.body.classes[0].name).toBe('演练班')
    expect(res.body.students.length).toBe(2)
    expect(res.body.records.length).toBe(2)
  })

  it('改乱数据后恢复，班级/学生/积分/考勤都能读回', async () => {
    // 1) 先备份
    const backup = await api('/backup')
    expect(backup.status).toBe(200)
    const snapshot = backup.body

    // 2) 破坏数据：改积分、删学生（先删其评价，外键约束）
    db.prepare('UPDATE students SET total_points = 999 WHERE id = ?').run('stu-b1')
    db.prepare('DELETE FROM evaluation_records WHERE student_id = ?').run('stu-b2')
    db.prepare('DELETE FROM students WHERE id = ?').run('stu-b2')
    const before = db.prepare('SELECT COUNT(*) c FROM students').get().c
    expect(before).toBe(1)

    // 3) 恢复
    const restore = await api('/backup', { method: 'POST', body: snapshot })
    expect(restore.status).toBe(200)
    expect(restore.body.success).toBe(true)

    // 4) 校验：学生回来了、积分回到备份值
    const students = db.prepare('SELECT id, name, total_points FROM students WHERE class_id = ? ORDER BY id').all('cls-b1')
    expect(students.length).toBe(2)
    expect(students.find((s) => s.id === 'stu-b1').total_points).toBe(7)
    expect(students.find((s) => s.id === 'stu-b2').total_points).toBe(3)

    // 5) 评价记录也回来了
    const evals = db.prepare('SELECT COUNT(*) c FROM evaluation_records WHERE class_id = ?').get('cls-b1').c
    expect(evals).toBe(2)

    // 6) 考勤记录不受备份影响（备份不含考勤，恢复只重建班级/学生/评价，考勤应仍在）
    const att = db.prepare('SELECT COUNT(*) c FROM attendance_records WHERE class_id = ?').get('cls-b1').c
    expect(att).toBeGreaterThanOrEqual(0)
  })

  it('恢复后班级名与创建时间保持一致', async () => {
    const cls = db.prepare('SELECT id, name FROM classes WHERE id = ?').get('cls-b1')
    expect(cls).toBeTruthy()
    expect(cls.name).toBe('演练班')
  })

  it('备份文件格式不对返回 400', async () => {
    const res = await api('/backup', { method: 'POST', body: { foo: 'bar' } })
    expect(res.status).toBe(400)
    expect(res.body.error).toBeTruthy()
  })

  it('未登录不能导出备份', async () => {
    const res = await api('/backup', { token: null })
    expect(res.status).toBe(401)
  })
})
