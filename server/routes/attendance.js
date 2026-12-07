// 考勤/请假（班务层）：按班 + 按天记录每个学生的出勤状态。
// 表：attendance_records(id, class_id, student_id, date, status, note, created_at, updated_at)
//      UNIQUE(class_id, student_id, date)
// status: present(出勤) / late(迟到) / leave(请假) / absent(缺勤)
//
// 设计要点：
// 1. 读取时返回"全班每个学生"——没有记录的学生默认 present（老师不用每天逐个点出勤）
// 2. 写入用 ON CONFLICT(class_id, student_id, date) 幂等 upsert，一天可反复保存
// 3. 只接受本班学生，status 白名单校验，非法值直接 400（不做静默纠正）
import { Router } from 'express'
import { randomUUID } from 'node:crypto'
import { db } from '../db.js'
import { authMiddleware, writeAuthMiddleware } from '../middleware/auth.js'

const router = Router()

const STATUSES = ['present', 'late', 'leave', 'absent']
const STATUS_SET = new Set(STATUSES)
const DAY = 24 * 60 * 60 * 1000
const MAX_NOTE = 200
const MAX_RECORDS = 1000

function ownClass(classId, userId) {
  return db.prepare('SELECT * FROM classes WHERE id = ? AND user_id = ?').get(classId, userId)
}

function pad2(n) {
  return n < 10 ? '0' + n : '' + n
}

// 本地日（服务器时区）的 YYYY-MM-DD，避免 toISOString() 的 UTC 偏移
function todayStr() {
  const d = new Date()
  return `${d.getFullYear()}-${pad2(d.getMonth() + 1)}-${pad2(d.getDate())}`
}

// 严格校验 YYYY-MM-DD（含 2 月 30 日这类假日期）
function isDateStr(v) {
  if (typeof v !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(v)) return false
  const y = Number(v.slice(0, 4))
  const m = Number(v.slice(5, 7))
  const d = Number(v.slice(8, 10))
  if (y < 1970 || y > 9999 || m < 1 || m > 12 || d < 1 || d > 31) return false
  const dt = new Date(Date.UTC(y, m - 1, d))
  return dt.getUTCFullYear() === y && dt.getUTCMonth() === m - 1 && dt.getUTCDate() === d
}

// ISO 日期字符串加减天数（UTC 计算，不受夏令时影响）
function addDays(dateStr, delta) {
  const y = Number(dateStr.slice(0, 4))
  const m = Number(dateStr.slice(5, 7))
  const d = Number(dateStr.slice(8, 10))
  const dt = new Date(Date.UTC(y, m - 1, d) + delta * DAY)
  return `${dt.getUTCFullYear()}-${pad2(dt.getUTCMonth() + 1)}-${pad2(dt.getUTCDate())}`
}

function classStudents(classId) {
  return db.prepare(`
    SELECT id, name FROM students
    WHERE class_id = ?
    ORDER BY student_no IS NULL, student_no ASC, name ASC
  `).all(classId)
}

function emptyCounts() {
  return { present: 0, late: 0, leave: 0, absent: 0 }
}

// ---------------------------------------------------------------------------
// GET /api/attendance/:classId?date=YYYY-MM-DD
// 返回全班每个学生 + 当天状态（无记录默认 present）
// ---------------------------------------------------------------------------
router.get('/:classId', authMiddleware, (req, res) => {
  try {
    const cls = ownClass(req.params.classId, req.userId)
    if (!cls) return res.status(404).json({ error: '班级不存在或无权访问' })

    const date = req.query.date === undefined ? todayStr() : String(req.query.date)
    if (!isDateStr(date)) {
      return res.status(400).json({ error: '日期格式应为 YYYY-MM-DD' })
    }

    const students = classStudents(cls.id)
    const saved = db.prepare(`
      SELECT student_id, status, note FROM attendance_records
      WHERE class_id = ? AND date = ?
    `).all(cls.id, date)
    const byStudent = new Map(saved.map((r) => [r.student_id, r]))

    const records = students.map((s) => {
      const r = byStudent.get(s.id)
      // 历史脏数据（status 不在白名单）按 present 兜底，避免前端按钮全部不亮
      const status = r && STATUS_SET.has(r.status) ? r.status : 'present'
      return {
        studentId: s.id,
        name: s.name,
        status,
        note: (r && r.note) || ''
      }
    })

    res.json({ date, records })
  } catch (error) {
    console.error('[ATTENDANCE] 加载失败:', error)
    res.status(500).json({ error: '考勤加载失败' })
  }
})

// ---------------------------------------------------------------------------
// GET /api/attendance/:classId/summary?from=YYYY-MM-DD&to=YYYY-MM-DD
// 区间统计：各状态总次数 + 每个学生各状态次数；默认最近 30 天（含今天）
// ---------------------------------------------------------------------------
router.get('/:classId/summary', authMiddleware, (req, res) => {
  try {
    const cls = ownClass(req.params.classId, req.userId)
    if (!cls) return res.status(404).json({ error: '班级不存在或无权访问' })

    const to = req.query.to === undefined ? todayStr() : String(req.query.to)
    const from = req.query.from === undefined ? addDays(to, -29) : String(req.query.from)
    if (!isDateStr(from) || !isDateStr(to)) {
      return res.status(400).json({ error: '日期格式应为 YYYY-MM-DD' })
    }
    if (from > to) return res.status(400).json({ error: '开始日期不能晚于结束日期' })

    const students = classStudents(cls.id)
    const rows = db.prepare(`
      SELECT student_id, status, COUNT(*) AS cnt
      FROM attendance_records
      WHERE class_id = ? AND date >= ? AND date <= ?
      GROUP BY student_id, status
    `).all(cls.id, from, to)

    const byStudent = new Map()
    const byStatus = emptyCounts()
    for (const r of rows) {
      if (!STATUS_SET.has(r.status)) continue
      byStatus[r.status] += r.cnt
      let c = byStudent.get(r.student_id)
      if (!c) {
        c = emptyCounts()
        byStudent.set(r.student_id, c)
      }
      c[r.status] += r.cnt
    }

    res.json({
      range: { from, to },
      byStatus,
      students: students.map((s) => ({
        id: s.id,
        name: s.name,
        counts: byStudent.get(s.id) || emptyCounts()
      }))
    })
  } catch (error) {
    console.error('[ATTENDANCE] 统计失败:', error)
    res.status(500).json({ error: '考勤统计失败' })
  }
})

// ---------------------------------------------------------------------------
// PUT /api/attendance/:classId  body { date, records: [{ studentId, status, note }] }
// 事务内 upsert；只接受本班学生；非法 status → 400
// ---------------------------------------------------------------------------
router.put('/:classId', writeAuthMiddleware, (req, res) => {
  try {
    const cls = ownClass(req.params.classId, req.userId)
    if (!cls) return res.status(404).json({ error: '班级不存在或无权访问' })

    const body = req.body || {}
    const date = body.date
    if (!isDateStr(date)) {
      return res.status(400).json({ error: '日期格式应为 YYYY-MM-DD' })
    }

    const list = body.records
    if (!Array.isArray(list)) {
      return res.status(400).json({ error: 'records 必须是数组' })
    }
    if (list.length > MAX_RECORDS) {
      return res.status(400).json({ error: `单次最多保存 ${MAX_RECORDS} 条记录` })
    }

    const ownedIds = new Set(db.prepare('SELECT id FROM students WHERE class_id = ?').all(cls.id).map((r) => r.id))

    // 同一学生重复出现时后一条生效（前端正常不会出现，防御一下）
    const picked = new Map()
    for (const raw of list) {
      if (!raw || typeof raw !== 'object') {
        return res.status(400).json({ error: 'records 每项必须是对象' })
      }
      const studentId = raw.studentId
      if (typeof studentId !== 'string' || !ownedIds.has(studentId)) {
        return res.status(400).json({ error: '存在不属于本班的学生' })
      }
      const status = raw.status
      if (typeof status !== 'string' || !STATUS_SET.has(status)) {
        return res.status(400).json({ error: `非法考勤状态：${String(status)}` })
      }
      let note = null
      if (raw.note !== undefined && raw.note !== null) {
        if (typeof raw.note !== 'string') {
          return res.status(400).json({ error: '备注必须是文本' })
        }
        note = raw.note.trim().slice(0, MAX_NOTE) || null
      }
      picked.set(studentId, { studentId, status, note })
    }

    const items = Array.from(picked.values())
    const now = Date.now()
    const upsert = db.prepare(`
      INSERT INTO attendance_records (id, class_id, student_id, date, status, note, created_at, updated_at)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?)
      ON CONFLICT(class_id, student_id, date)
      DO UPDATE SET status = excluded.status, note = excluded.note, updated_at = excluded.updated_at
    `)

    // better-sqlite3 事务：任一条抛错整体回滚
    const saveAll = db.transaction((rows) => {
      for (const r of rows) {
        upsert.run(randomUUID(), cls.id, r.studentId, date, r.status, r.note, now, now)
      }
    })
    saveAll(items)

    res.json({ ok: true, date, saved: items.length })
  } catch (error) {
    console.error('[ATTENDANCE] 保存失败:', error)
    res.status(500).json({ error: '考勤保存失败' })
  }
})

export default router
