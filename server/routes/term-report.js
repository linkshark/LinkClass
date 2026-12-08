// 期末五维评价表：按班汇总「评价记录 + 观察 + 考勤 + 评语 + 岗位」
// 五维口径（与 lead 约定）：
//   count = 时间窗内该维度的评价记录条数（category → dimension_mapping 映射）
//   score = 该维度评价分合计 + 该维度观察条数 × 0.5
// 兼容性：后端 ESM，无老内核限制；CSV 按 Excel 习惯 BOM + CRLF + 公式注入防护。
import { Router } from 'express'
import { db } from '../db.js'
import { authMiddleware } from '../middleware/auth.js'
import { calculateLevel } from '../utils/level.js'

const router = Router()

const DIMS = ['moral', 'academic', 'physical', 'aesthetic', 'labor']
const DIM_LABEL = { moral: '品德', academic: '学业', physical: '身心', aesthetic: '审美', labor: '劳动' }
// 导出表头对齐《义务教育质量评价指南》原文，学校综评 Excel 可直接引用
const DIM_HEADER = {
  moral: '品德发展',
  academic: '学业发展',
  physical: '身心发展',
  aesthetic: '审美素养',
  labor: '劳动与社会实践'
}
const DEFAULT_DAYS = 120

function pad2(n) {
  return n < 10 ? '0' + n : String(n)
}

function localDateStr(d) {
  return d.getFullYear() + '-' + pad2(d.getMonth() + 1) + '-' + pad2(d.getDate())
}

// CSV 单元格：公式注入防护（= + - @ TAB CR 开头前置单引号）+ 引号转义
function csvCell(value) {
  let v = value === null || value === undefined ? '' : String(value)
  if (/^[=+\-@\t\r]/.test(v)) v = "'" + v
  return '"' + v.replace(/"/g, '""') + '"'
}

// 归属校验：班级必须属于当前账号
function loadOwnedClass(req, res) {
  const cls = db.prepare('SELECT id, name, user_id FROM classes WHERE id = ?').get(req.params.classId)
  if (!cls) {
    res.status(404).json({ error: '班级不存在' })
    return null
  }
  if (cls.user_id !== req.userId) {
    res.status(403).json({ error: '无权访问此班级' })
    return null
  }
  return cls
}

function normalizeDays(raw) {
  const n = parseInt(raw, 10)
  if (!Number.isFinite(n)) return DEFAULT_DAYS
  return Math.min(3650, Math.max(1, n))
}

// 汇总数据（JSON 与 CSV 共用，避免两套口径漂移）
function buildReport(cls, days) {
  const now = Date.now()
  const from = now - days * 86400000
  const fromDate = localDateStr(new Date(from))
  const today = localDateStr(new Date(now))

  const students = db.prepare('SELECT * FROM students WHERE class_id = ? ORDER BY name').all(cls.id)

  // category → dimension
  const mapping = {}
  for (const row of db.prepare('SELECT category, dimension FROM dimension_mapping').all()) {
    mapping[row.category] = row.dimension
  }

  // 时间窗内评价记录：按学生 + 分类聚合
  const evalAgg = db.prepare(`
    SELECT student_id, category, COUNT(*) AS cnt, COALESCE(SUM(points), 0) AS pts
    FROM evaluation_records
    WHERE class_id = ? AND timestamp >= ?
    GROUP BY student_id, category
  `).all(cls.id, from)

  // 时间窗内观察：按学生 + 维度聚合
  const obsAgg = db.prepare(`
    SELECT student_id, dimension, COUNT(*) AS cnt
    FROM observations
    WHERE class_id = ? AND created_at >= ?
    GROUP BY student_id, dimension
  `).all(cls.id, from)

  // 考勤：按学生 + 状态聚合（只统计已记录的状态；未记录视为正常出勤不计入）
  const attAgg = db.prepare(`
    SELECT student_id, status, COUNT(*) AS cnt
    FROM attendance_records
    WHERE class_id = ? AND date >= ? AND date <= ?
    GROUP BY student_id, status
  `).all(cls.id, fromDate, today)

  // 最近一条期末评语
  const comments = {}
  for (const row of db.prepare(`
    SELECT student_id, content FROM comment_records
    WHERE class_id = ? ORDER BY created_at DESC
  `).all(cls.id)) {
    if (!comments[row.student_id]) comments[row.student_id] = row.content
  }

  // 在任班委岗位
  const positions = {}
  for (const row of db.prepare(`
    SELECT student_id, position FROM student_positions
    WHERE class_id = ?
      AND (end_date IS NULL OR end_date = '' OR end_date >= ?)
    ORDER BY created_at ASC
  `).all(cls.id, today)) {
    if (!positions[row.student_id]) positions[row.student_id] = []
    positions[row.student_id].push(row.position)
  }

  const perStudentDims = {}
  const perStudentAtt = {}
  const ensure = (store, id) => {
    if (!store[id]) store[id] = {}
    return store[id]
  }

  for (const r of evalAgg) {
    const dim = mapping[r.category]
    if (!dim || DIMS.indexOf(dim) < 0) continue // 未映射分类不计入五维（总分仍算进 points）
    const bucket = ensure(perStudentDims, r.student_id)
    if (!bucket[dim]) bucket[dim] = { count: 0, score: 0 }
    bucket[dim].count += Number(r.cnt) || 0
    bucket[dim].score += Number(r.pts) || 0
  }
  for (const r of obsAgg) {
    if (DIMS.indexOf(r.dimension) < 0) continue
    const bucket = ensure(perStudentDims, r.student_id)
    if (!bucket[r.dimension]) bucket[r.dimension] = { count: 0, score: 0 }
    // 观察计数 × 0.5 作为五维表现分（老师的一次观察≈半分激励）
    bucket[r.dimension].score += (Number(r.cnt) || 0) * 0.5
  }
  for (const r of attAgg) {
    const bucket = ensure(perStudentAtt, r.student_id)
    bucket[r.status] = (bucket[r.status] || 0) + (Number(r.cnt) || 0)
  }

  const list = students.map((s) => {
    const rawDims = perStudentDims[s.id] || {}
    const dims = {}
    for (const dim of DIMS) {
      const item = rawDims[dim] || { count: 0, score: 0 }
      dims[dim] = { count: item.count, score: Math.round(item.score * 10) / 10 }
    }
    const att = perStudentAtt[s.id] || {}
    const studentPositions = positions[s.id] || []
    return {
      id: s.id,
      name: s.name,
      points: Number(s.total_points) || 0,
      level: calculateLevel(Math.max(0, Number(s.total_points) || 0)),
      dims,
      attendance: {
        present: att.present || 0,
        late: att.late || 0,
        leave: att.leave || 0,
        absent: att.absent || 0
      },
      comment: comments[s.id] || '',
      positions: studentPositions
    }
  })

  return {
    className: cls.name,
    generatedAt: new Date(now).toISOString(),
    days,
    range: { from: fromDate, to: today },
    students: list
  }
}

// GET /api/term-report/:classId?days=120
router.get('/:classId', authMiddleware, (req, res) => {
  try {
    const cls = loadOwnedClass(req, res)
    if (!cls) return
    res.json(buildReport(cls, normalizeDays(req.query.days)))
  } catch (error) {
    console.error('[TERM-REPORT] 生成失败:', error)
    res.status(500).json({ error: '生成期末评价表失败' })
  }
})

// GET /api/term-report/:classId/export.csv
router.get('/:classId/export.csv', authMiddleware, (req, res) => {
  try {
    const cls = loadOwnedClass(req, res)
    if (!cls) return
    const report = buildReport(cls, normalizeDays(req.query.days))
    const head = ['姓名', '学号', '总积分']
      .concat(DIMS.map((d) => DIM_HEADER[d]))
      .concat(['迟到', '请假', '缺勤', '期末评语', '班委岗位'])
      .map(csvCell)

    // 学号来自 students 表（report 里未带出，单独取一次按 id 对齐）
    const noMap = {}
    for (const row of db.prepare('SELECT id, student_no FROM students WHERE class_id = ?').all(cls.id)) {
      noMap[row.id] = row.student_no || ''
    }

    const lines = [head.join(',')]
    for (const s of report.students) {
      const row = [s.name, noMap[s.id] || '', s.points]
        .concat(DIMS.map((d) => s.dims[d].count))
        .concat([s.attendance.late, s.attendance.leave, s.attendance.absent, s.comment, s.positions.join('、')])
      lines.push(row.map(csvCell).join(','))
    }

    res.setHeader('Content-Type', 'text/csv; charset=utf-8')
    res.setHeader(
      'Content-Disposition',
      `attachment; filename="term-report.csv"; filename*=UTF-8''${encodeURIComponent(`期末五维评价表-${cls.name || cls.id}.csv`)}`
    )
    res.send('\uFEFF' + lines.join('\r\n'))
  } catch (error) {
    console.error('[TERM-REPORT] 导出失败:', error)
    res.status(500).json({ error: '导出失败' })
  }
})

export default router
