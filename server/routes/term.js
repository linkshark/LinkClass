// 学期归档：快照保存 / 列表 / 详情 / 删除 / 新学期重置
// 表结构（lead 已建，勿改）：term_archives(id PK, class_id, name, snapshot_json TEXT, created_at INTEGER)
import { Router } from 'express'
import { randomUUID } from 'node:crypto'
import { db } from '../db.js'
import { authMiddleware, writeAuthMiddleware } from '../middleware/auth.js'

const router = Router()
const DAY = 24 * 60 * 60 * 1000

function ownClass(classId, userId) {
  return db.prepare('SELECT * FROM classes WHERE id = ? AND user_id = ?').get(classId, userId)
}

// 归档归属：archive -> class -> user
function ownArchive(archiveId, userId) {
  return db.prepare(`
    SELECT a.* FROM term_archives a
    JOIN classes c ON c.id = a.class_id
    WHERE a.id = ? AND c.user_id = ?
  `).get(archiveId, userId)
}

function pad2(n) {
  return n < 10 ? '0' + n : String(n)
}

function defaultName(cls, now) {
  const d = new Date(now)
  return `${cls.name || '班级'} 学期归档 ${d.getFullYear()}-${pad2(d.getMonth() + 1)}-${pad2(d.getDate())} ${pad2(d.getHours())}:${pad2(d.getMinutes())}`
}

// 生成快照：班级名 + 学生数组（含评价条数与本周积分）+ 出勤汇总（有数据才带）
function buildSnapshot(cls, now) {
  const students = db.prepare(`
    SELECT id, name, student_no, total_points, pet_type, pet_level, pet_exp
    FROM students WHERE class_id = ?
    ORDER BY total_points DESC, name ASC
  `).all(cls.id)

  // 滚动 7 天，与 admin 概览的“本周”口径一致
  const weekStart = now - 7 * DAY
  const agg = db.prepare(`
    SELECT student_id,
           COUNT(*) AS total_cnt,
           SUM(CASE WHEN timestamp >= ? THEN points ELSE 0 END) AS week_pts
    FROM evaluation_records WHERE class_id = ?
    GROUP BY student_id
  `).all(weekStart, cls.id)
  const aggMap = new Map(agg.map((r) => [r.student_id, r]))

  const studentList = students.map((s) => {
    const a = aggMap.get(s.id)
    return {
      id: s.id,
      name: s.name,
      studentNo: s.student_no || '',
      total_points: Number(s.total_points) || 0,
      pet_type: s.pet_type || null,
      pet_level: Number(s.pet_level) || 1,
      pet_exp: Number(s.pet_exp) || 0,
      evaluationCount: a ? Number(a.total_cnt) || 0 : 0,
      weekPoints: a ? Number(a.week_pts) || 0 : 0
    }
  })

  // 出勤汇总：表里有本班数据才写入快照
  let attendance = null
  const attRows = db.prepare(`
    SELECT status, COUNT(*) AS cnt, MIN(date) AS first_date, MAX(date) AS last_date
    FROM attendance_records WHERE class_id = ? GROUP BY status
  `).all(cls.id)
  if (attRows.length) {
    const summary = { present: 0, late: 0, leave: 0, absent: 0, total: 0, firstDate: '', lastDate: '' }
    for (const r of attRows) {
      const n = Number(r.cnt) || 0
      summary.total += n
      if (Object.prototype.hasOwnProperty.call(summary, r.status)) summary[r.status] = n
      if (r.first_date && (!summary.firstDate || r.first_date < summary.firstDate)) summary.firstDate = r.first_date
      if (r.last_date && r.last_date > summary.lastDate) summary.lastDate = r.last_date
    }
    attendance = summary
  }

  return {
    version: 1,
    classId: cls.id,
    className: cls.name || '',
    archivedAt: now,
    studentCount: studentList.length,
    students: studentList,
    attendance
  }
}

// POST /api/term/:classId/archive —— 生成并保存快照
router.post('/:classId/archive', writeAuthMiddleware, (req, res) => {
  try {
    const cls = ownClass(req.params.classId, req.userId)
    if (!cls) return res.status(404).json({ error: '班级不存在或无权访问' })

    const now = Date.now()
    const rawName = String((req.body && req.body.name) || '').trim()
    const name = (rawName || defaultName(cls, now)).slice(0, 80)
    const snapshot = buildSnapshot(cls, now)
    const id = randomUUID()

    db.prepare('INSERT INTO term_archives (id, class_id, name, snapshot_json, created_at) VALUES (?, ?, ?, ?, ?)')
      .run(id, cls.id, name, JSON.stringify(snapshot), now)

    res.json({ id, name, studentCount: snapshot.studentCount, createdAt: now })
  } catch (e) {
    console.error('Term archive error:', e)
    res.status(500).json({ error: '归档失败，请稍后重试' })
  }
})

// GET /api/term/archive/:id —— 归档详情（含快照）；放在 /:classId 之前，语义更清晰
router.get('/archive/:id', authMiddleware, (req, res) => {
  try {
    const row = ownArchive(req.params.id, req.userId)
    if (!row) return res.status(404).json({ error: '归档不存在或无权访问' })

    let snapshot = null
    try {
      snapshot = JSON.parse(row.snapshot_json)
    } catch (e) {
      console.error('Term archive snapshot parse error:', e)
      return res.status(500).json({ error: '归档数据损坏，无法解析' })
    }

    res.json({ archive: { id: row.id, name: row.name, createdAt: row.created_at, snapshot } })
  } catch (e) {
    console.error('Term archive detail error:', e)
    res.status(500).json({ error: '读取归档失败' })
  }
})

// GET /api/term/:classId —— 归档列表（不返回大 JSON）
router.get('/:classId', authMiddleware, (req, res) => {
  try {
    const cls = ownClass(req.params.classId, req.userId)
    if (!cls) return res.status(404).json({ error: '班级不存在或无权访问' })

    const rows = db.prepare(`
      SELECT id, name, snapshot_json, created_at
      FROM term_archives WHERE class_id = ?
      ORDER BY created_at DESC
    `).all(cls.id)

    const archives = rows.map((r) => {
      let studentCount = 0
      try {
        const snap = JSON.parse(r.snapshot_json)
        studentCount = Array.isArray(snap && snap.students) ? snap.students.length : Number(snap && snap.studentCount) || 0
      } catch (e) {
        studentCount = 0
      }
      return { id: r.id, name: r.name, createdAt: r.created_at, studentCount }
    })

    res.json({ archives })
  } catch (e) {
    console.error('Term archive list error:', e)
    res.status(500).json({ error: '读取归档列表失败' })
  }
})

// DELETE /api/term/archive/:id
router.delete('/archive/:id', writeAuthMiddleware, (req, res) => {
  try {
    const row = ownArchive(req.params.id, req.userId)
    if (!row) return res.status(404).json({ error: '归档不存在或无权访问' })
    db.prepare('DELETE FROM term_archives WHERE id = ?').run(row.id)
    res.json({ success: true })
  } catch (e) {
    console.error('Term archive delete error:', e)
    res.status(500).json({ error: '删除归档失败' })
  }
})

// POST /api/term/:classId/reset —— 新学期重置（事务）
router.post('/:classId/reset', writeAuthMiddleware, (req, res) => {
  try {
    const cls = ownClass(req.params.classId, req.userId)
    if (!cls) return res.status(404).json({ error: '班级不存在或无权访问' })

    const archiveFirst = !!(req.body && req.body.archiveFirst)

    const run = db.transaction(() => {
      let archived = false
      if (archiveFirst) {
        const now = Date.now()
        const snapshot = buildSnapshot(cls, now)
        db.prepare('INSERT INTO term_archives (id, class_id, name, snapshot_json, created_at) VALUES (?, ?, ?, ?, ?)')
          .run(randomUUID(), cls.id, `重置前自动归档 ${formatStamp(now)}`, JSON.stringify(snapshot), now)
        archived = true
      }
      // 宠物不收回：pet_type 保留；评价记录不删，历史留在 evaluation_records
      const info = db.prepare(`
        UPDATE students SET total_points = 0, pet_exp = 0, pet_level = 1 WHERE class_id = ?
      `).run(cls.id)
      return { archived, resetStudents: info.changes }
    })

    const result = run()
    res.json({ success: true, archived: result.archived, resetStudents: result.resetStudents })
  } catch (e) {
    console.error('Term reset error:', e)
    res.status(500).json({ error: '重置失败，请稍后重试' })
  }
})

function formatStamp(ts) {
  const d = new Date(ts)
  return `${d.getFullYear()}-${pad2(d.getMonth() + 1)}-${pad2(d.getDate())} ${pad2(d.getHours())}:${pad2(d.getMinutes())}`
}

export default router
