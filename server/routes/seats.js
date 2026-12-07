import { Router } from 'express'
import { randomUUID } from 'node:crypto'
import { db } from '../db.js'
import { authMiddleware, writeAuthMiddleware } from '../middleware/auth.js'

// 座位表（Seats）域：一个班一份布局，seats_json 存 [{index, studentId}]
// index = row * cols + col（0 基，行优先）
const router = Router()
const DEFAULT_ROWS = 5
const DEFAULT_COLS = 8
const MAX_ROWS = 20
const MAX_COLS = 20

function ownClass(classId, userId) {
  return db.prepare('SELECT * FROM classes WHERE id = ? AND user_id = ?').get(classId, userId)
}

function parseSeats(raw) {
  if (!raw) return []
  try {
    const v = JSON.parse(raw)
    if (!Array.isArray(v)) return []
    return v
      .filter((s) => s && Number.isInteger(s.index))
      .map((s) => ({ index: s.index, studentId: typeof s.studentId === 'string' ? s.studentId : null }))
  } catch {
    return []
  }
}

function readLayout(classId) {
  const row = db.prepare('SELECT * FROM seat_layouts WHERE class_id = ?').get(classId)
  if (!row) return { rows: DEFAULT_ROWS, cols: DEFAULT_COLS, seats: [] }
  return {
    rows: Number(row.rows) || DEFAULT_ROWS,
    cols: Number(row.cols) || DEFAULT_COLS,
    seats: parseSeats(row.seats_json),
    updatedAt: row.updated_at || null
  }
}

// 事务 upsert：class_id 上有 UNIQUE 约束，靠 ON CONFLICT 幂等
const saveLayout = db.transaction((classId, rows, cols, seats) => {
  const now = Date.now()
  db.prepare(`
    INSERT INTO seat_layouts (id, class_id, rows, cols, seats_json, updated_at)
    VALUES (?, ?, ?, ?, ?, ?)
    ON CONFLICT(class_id) DO UPDATE SET
      rows = excluded.rows,
      cols = excluded.cols,
      seats_json = excluded.seats_json,
      updated_at = excluded.updated_at
  `).run(randomUUID(), classId, rows, cols, JSON.stringify(seats), now)
  return now
})

function parseDim(v, max) {
  if (v === undefined || v === null || v === '') return null
  const n = Number(v)
  if (!Number.isInteger(n) || n < 1 || n > max) return NaN
  return n
}

// 校验座位数组：index 在容量内、不重复；studentId 必须属于本班
function validateSeats(seats, rows, cols, classId) {
  if (!Array.isArray(seats)) return { error: 'seats 必须是数组' }
  const capacity = rows * cols
  const validStudents = new Set(db.prepare('SELECT id FROM students WHERE class_id = ?').all(classId).map((r) => r.id))
  const usedIndex = new Set()
  const usedStudent = new Set()
  const out = []
  for (const item of seats) {
    if (!item || typeof item !== 'object') return { error: '座位项格式不正确' }
    const idx = Number(item.index)
    if (!Number.isInteger(idx) || idx < 0 || idx >= capacity) {
      return { error: `座位号 ${item.index} 超出 ${rows}×${cols} 范围` }
    }
    if (usedIndex.has(idx)) return { error: `座位号 ${idx} 重复` }
    usedIndex.add(idx)
    let sid = item.studentId
    if (sid === undefined || sid === '') sid = null
    if (sid !== null) {
      if (typeof sid !== 'string' || !validStudents.has(sid)) {
        return { error: '座位里有不属于本班的学生' }
      }
      if (usedStudent.has(sid)) return { error: '同一学生不能占两个座位' }
      usedStudent.add(sid)
    }
    out.push({ index: idx, studentId: sid })
  }
  out.sort((a, b) => a.index - b.index)
  return { seats: out }
}

// GET /api/seats/:classId —— 无记录时返回默认 5×8 空布局
router.get('/:classId', authMiddleware, (req, res) => {
  try {
    const cls = ownClass(req.params.classId, req.userId)
    if (!cls) return res.status(404).json({ error: '班级不存在或无权访问' })
    const layout = readLayout(cls.id)
    res.json({ rows: layout.rows, cols: layout.cols, seats: layout.seats, updatedAt: layout.updatedAt || null })
  } catch (error) {
    console.error('[SEATS] 读取失败:', error)
    res.status(500).json({ error: '座位表加载失败' })
  }
})

// PUT /api/seats/:classId —— 保存布局
router.put('/:classId', writeAuthMiddleware, (req, res) => {
  try {
    const cls = ownClass(req.params.classId, req.userId)
    if (!cls) return res.status(404).json({ error: '班级不存在或无权访问' })

    const body = req.body || {}
    const rowsIn = parseDim(body.rows, MAX_ROWS)
    const colsIn = parseDim(body.cols, MAX_COLS)
    if (Number.isNaN(rowsIn)) return res.status(400).json({ error: `行数必须是 1-${MAX_ROWS} 的整数` })
    if (Number.isNaN(colsIn)) return res.status(400).json({ error: `列数必须是 1-${MAX_COLS} 的整数` })

    const current = readLayout(cls.id)
    const rows = rowsIn || current.rows || DEFAULT_ROWS
    const cols = colsIn || current.cols || DEFAULT_COLS

    if (body.seats !== undefined && !Array.isArray(body.seats)) {
      return res.status(400).json({ error: 'seats 必须是数组' })
    }
    const checked = validateSeats(body.seats || [], rows, cols, cls.id)
    if (checked.error) return res.status(400).json({ error: checked.error })

    const updatedAt = saveLayout(cls.id, rows, cols, checked.seats)
    res.json({ rows, cols, seats: checked.seats, updatedAt })
  } catch (error) {
    console.error('[SEATS] 保存失败:', error)
    res.status(500).json({ error: '座位表保存失败' })
  }
})

// POST /api/seats/:classId/auto —— 自动排座（random / byName / byScore）
router.post('/:classId/auto', writeAuthMiddleware, (req, res) => {
  try {
    const cls = ownClass(req.params.classId, req.userId)
    if (!cls) return res.status(404).json({ error: '班级不存在或无权访问' })

    const body = req.body || {}
    const mode = body.mode || 'random'
    if (!['random', 'byName', 'byScore'].includes(mode)) {
      return res.status(400).json({ error: 'mode 只能是 random / byName / byScore' })
    }

    const rowsIn = parseDim(body.rows, MAX_ROWS)
    const colsIn = parseDim(body.cols, MAX_COLS)
    if (Number.isNaN(rowsIn)) return res.status(400).json({ error: `行数必须是 1-${MAX_ROWS} 的整数` })
    if (Number.isNaN(colsIn)) return res.status(400).json({ error: `列数必须是 1-${MAX_COLS} 的整数` })

    const current = readLayout(cls.id)
    const rows = rowsIn || current.rows || DEFAULT_ROWS
    const cols = colsIn || current.cols || DEFAULT_COLS
    const capacity = rows * cols

    let students = db.prepare('SELECT id, name, student_no, total_points FROM students WHERE class_id = ?').all(cls.id)
    if (!students.length) return res.status(400).json({ error: '班里还没有学生，无法排座' })
    if (students.length > capacity) {
      return res.status(400).json({ error: `座位不足：学生 ${students.length} 人，座位 ${capacity} 个` })
    }

    if (mode === 'byName') {
      // 按姓名（中文拼音序），空姓名排后
      students = students.slice().sort((a, b) => {
        const na = String(a.name || '')
        const nb = String(b.name || '')
        if (!na && nb) return 1
        if (na && !nb) return -1
        return na.localeCompare(nb, 'zh-Hans-CN') || String(a.student_no || '').localeCompare(String(b.student_no || ''))
      })
    } else if (mode === 'byScore') {
      // 积分高的优先坐前排（降序）
      students = students.slice().sort((a, b) => {
        const d = (Number(b.total_points) || 0) - (Number(a.total_points) || 0)
        return d !== 0 ? d : String(a.name || '').localeCompare(String(b.name || ''), 'zh-Hans-CN')
      })
    } else {
      // Fisher-Yates 洗牌
      students = students.slice()
      for (let i = students.length - 1; i > 0; i--) {
        const j = Math.floor(Math.random() * (i + 1))
        const t = students[i]
        students[i] = students[j]
        students[j] = t
      }
    }

    // index = row * cols + col，行优先填充
    const seats = students.map((s, i) => ({ index: i, studentId: s.id }))
    const updatedAt = saveLayout(cls.id, rows, cols, seats)
    res.json({ rows, cols, seats, updatedAt, mode })
  } catch (error) {
    console.error('[SEATS] 自动排座失败:', error)
    res.status(500).json({ error: '自动排座失败' })
  }
})

export default router
