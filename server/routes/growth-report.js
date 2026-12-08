// 学生成长报告（一页纸 / A4 可打印）数据源
// 口径对齐 term-report.js：
//   五维 count = 窗口内该维度评价条数（category → dimension_mapping 映射）
//   五维 score = 该维度评价分合计 + 该维度观察条数 × 0.5
//   未映射分类不计入五维（但仍算进总积分/趋势/分类亮点）
// 兼容性：后端 ESM；所有查询参数化，单学生一次拼装，无 N+1。
import { Router } from 'express'
import { readFileSync } from 'node:fs'
import { db } from '../db.js'
import { authMiddleware } from '../middleware/auth.js'
import { calculateLevel } from '../utils/level.js'

const router = Router()

const DAY = 24 * 60 * 60 * 1000
const WEEK = 7 * DAY
const DIMS = ['moral', 'academic', 'physical', 'aesthetic', 'labor']
const DEFAULT_DAYS = 120
const TREND_WEEKS = 8

// 宠物图鉴：id → 名称 / 命名进化阶段（stageNames）
const CATALOG = (() => {
  try {
    return JSON.parse(readFileSync(new URL('../../assets/pets/catalog.json', import.meta.url), 'utf8'))
  } catch {
    return null
  }
})()
const PET_BY_ID = new Map(((CATALOG && CATALOG.pets) || []).map((p) => [p.id, p]))

function pad2(n) {
  return n < 10 ? '0' + n : String(n)
}

function localDateStr(d) {
  return d.getFullYear() + '-' + pad2(d.getMonth() + 1) + '-' + pad2(d.getDate())
}

// 周一为一周起点（本地时区，毫秒）
function weekStartTs(ts) {
  const d = new Date(ts)
  d.setHours(0, 0, 0, 0)
  const offset = (d.getDay() + 6) % 7
  d.setDate(d.getDate() - offset)
  return d.getTime()
}

function normalizeDays(raw) {
  const n = parseInt(raw, 10)
  if (!Number.isFinite(n)) return DEFAULT_DAYS
  return Math.min(3650, Math.max(1, n))
}

// 演示/测试学生：字段标记优先，历史数据按姓名兜底（与 admin.js/share.js 一致）
function isDemoStudent(s) {
  return !!Number(s.is_demo) || /^测试/.test(String(s.name || ''))
}

function stageOf(petType, level) {
  const pet = PET_BY_ID.get(petType)
  if (!pet) return null
  const stages = pet.stageNames || []
  return stages[Math.min(Math.max(level, 1), 8) - 1] || pet.name || null
}

// 学生 + 班级归属：跨账号一律 404（不泄露"这个学生存在"）
function loadOwnedStudent(req) {
  const row = db.prepare(`
    SELECT s.id, s.class_id, s.name, s.student_no, s.total_points, s.pet_type, s.pet_level, s.pet_exp, s.is_demo,
           c.name AS class_name, c.user_id AS class_user_id
    FROM students s
    JOIN classes c ON c.id = s.class_id
    WHERE s.id = ?
  `).get(req.params.studentId)
  if (!row || row.class_user_id !== req.userId) return null
  return row
}

function buildReport(student, days) {
  const now = Date.now()
  const since = now - days * DAY
  const fromDate = localDateStr(new Date(since))
  const today = localDateStr(new Date(now))
  const classId = student.class_id
  const studentId = student.id

  // ---- 五维（评价 + 观察，仅窗口内）----
  const mapping = {}
  for (const row of db.prepare('SELECT category, dimension FROM dimension_mapping').all()) {
    mapping[row.category] = row.dimension
  }

  const evalByCat = db.prepare(`
    SELECT category, COUNT(*) AS cnt, COALESCE(SUM(points), 0) AS pts
    FROM evaluation_records
    WHERE student_id = ? AND class_id = ? AND timestamp >= ?
    GROUP BY category
  `).all(studentId, classId, since)

  const obsByDim = db.prepare(`
    SELECT dimension, COUNT(*) AS cnt
    FROM observations
    WHERE student_id = ? AND class_id = ? AND created_at >= ?
    GROUP BY dimension
  `).all(studentId, classId, since)

  const dimBag = {}
  for (const dim of DIMS) dimBag[dim] = { count: 0, obsCount: 0, score: 0 }

  for (const row of evalByCat) {
    const dim = mapping[row.category]
    if (!dim || DIMS.indexOf(dim) < 0) continue
    dimBag[dim].count += Number(row.cnt) || 0
    dimBag[dim].score += Number(row.pts) || 0
  }
  for (const row of obsByDim) {
    if (DIMS.indexOf(row.dimension) < 0) continue
    const cnt = Number(row.cnt) || 0
    dimBag[row.dimension].obsCount += cnt
    // 老师的一次观察 ≈ 半分激励（与 term-report 同口径）
    dimBag[row.dimension].score += cnt * 0.5
  }

  const dims = {}
  for (const dim of DIMS) {
    const v = dimBag[dim]
    dims[dim] = {
      count: v.count,
      score: Math.round(v.score * 10) / 10,
      obsCount: v.obsCount,
      hasData: v.count > 0 || v.obsCount > 0
    }
  }

  // ---- 近 8 周趋势（周一起点，无记录周补 0）----
  const trendStart = weekStartTs(now) - (TREND_WEEKS - 1) * WEEK
  const trendRows = db.prepare(`
    SELECT timestamp, points FROM evaluation_records
    WHERE student_id = ? AND class_id = ? AND timestamp >= ?
  `).all(studentId, classId, trendStart)

  const buckets = []
  for (let i = 0; i < TREND_WEEKS; i++) {
    buckets.push({ label: '第' + (i + 1) + '周', weekStart: trendStart + i * WEEK, points: 0 })
  }
  for (const row of trendRows) {
    const idx = Math.floor((Number(row.timestamp) - trendStart) / WEEK)
    if (idx >= 0 && idx < TREND_WEEKS) {
      buckets[idx].points += Number(row.points) || 0
    }
  }

  // ---- 考勤（窗口内已记录的状态；未记录视为正常出勤，不计入）----
  const attRows = db.prepare(`
    SELECT status, COUNT(*) AS cnt
    FROM attendance_records
    WHERE student_id = ? AND class_id = ? AND date >= ? AND date <= ?
    GROUP BY status
  `).all(studentId, classId, fromDate, today)
  const attendance = { present: 0, late: 0, leave: 0, absent: 0 }
  for (const row of attRows) {
    if (Object.prototype.hasOwnProperty.call(attendance, row.status)) {
      attendance[row.status] = Number(row.cnt) || 0
    }
  }

  // ---- 最近 6 条观察（不按窗口截断：报告要有内容可读）----
  const observations = db.prepare(`
    SELECT created_at, dimension, valence, content
    FROM observations
    WHERE student_id = ? AND class_id = ?
    ORDER BY created_at DESC
    LIMIT 6
  `).all(studentId, classId).map((row) => ({
    ts: Number(row.created_at) || 0,
    dimension: row.dimension,
    valence: Number(row.valence) || 0,
    content: String(row.content || '')
  }))

  // ---- 最近一条老师评语 ----
  const commentRow = db.prepare(`
    SELECT period, content, created_at
    FROM comment_records
    WHERE student_id = ? AND class_id = ?
    ORDER BY created_at DESC
    LIMIT 1
  `).get(studentId, classId)

  // ---- 在任班委岗位（多岗位按创建顺序拼）----
  const positions = db.prepare(`
    SELECT position FROM student_positions
    WHERE student_id = ? AND class_id = ?
      AND (end_date IS NULL OR end_date = '' OR end_date >= ?)
    ORDER BY created_at ASC
  `).all(studentId, classId, today).map((row) => row.position).filter(Boolean)

  // ---- 全班人均（同班非 demo 学生同期积分，一条 SQL）----
  const avgRow = db.prepare(`
    SELECT
      (SELECT COALESCE(SUM(er.points), 0)
         FROM evaluation_records er
         JOIN students s2 ON s2.id = er.student_id
        WHERE er.class_id = ? AND er.timestamp >= ?
          AND COALESCE(s2.is_demo, 0) = 0 AND s2.name NOT LIKE '测试%') AS total_pts,
      (SELECT COUNT(*) FROM students s3
        WHERE s3.class_id = ? AND COALESCE(s3.is_demo, 0) = 0 AND s3.name NOT LIKE '测试%') AS cnt
  `).get(classId, since, classId)
  const avgCount = Number(avgRow && avgRow.cnt) || 0
  const classAvgPoints = avgCount > 0
    ? Math.round(((Number(avgRow.total_pts) || 0) / avgCount) * 10) / 10
    : 0

  // ---- 同期最多的分类（亮点）----
  const topCat = db.prepare(`
    SELECT category, COALESCE(SUM(points), 0) AS pts, COUNT(*) AS cnt
    FROM evaluation_records
    WHERE student_id = ? AND class_id = ? AND timestamp >= ?
    GROUP BY category
    HAVING pts > 0
    ORDER BY pts DESC, cnt DESC
    LIMIT 1
  `).get(studentId, classId, since)

  const totalPoints = Number(student.total_points) || 0
  const petExp = Number(student.pet_exp) || 0
  const hasPet = !!student.pet_type
  const level = calculateLevel(Math.max(0, hasPet ? petExp : totalPoints))
  const pet = hasPet ? PET_BY_ID.get(student.pet_type) : null

  return {
    student: {
      id: student.id,
      name: student.name,
      studentNo: student.student_no || '',
      className: student.class_name || '',
      totalPoints,
      level,
      petType: student.pet_type || null,
      petName: hasPet ? (pet && pet.name) || student.pet_type : null,
      stage: hasPet ? stageOf(student.pet_type, level) : null,
      isDemo: isDemoStudent(student)
    },
    range: { from: fromDate, to: today, days },
    dims,
    trend: buckets,
    attendance,
    observations,
    latestComment: commentRow
      ? {
          period: commentRow.period || '',
          content: String(commentRow.content || ''),
          createdAt: Number(commentRow.created_at) || 0
        }
      : null,
    positions,
    classAvgPoints,
    highlights: {
      topCategory: (topCat && topCat.category) || null,
      topCategoryPoints: topCat ? Number(topCat.pts) || 0 : 0
    }
  }
}

// GET /api/growth-report/:studentId?days=120
router.get('/:studentId', authMiddleware, (req, res) => {
  try {
    const student = loadOwnedStudent(req)
    if (!student) return res.status(404).json({ error: '学生不存在' })
    const days = normalizeDays(req.query.days)
    res.json(buildReport(student, days))
  } catch (error) {
    console.error('[GROWTH-REPORT] 生成失败:', error)
    res.status(500).json({ error: '生成成长报告失败' })
  }
})

export default router
