import { Router } from 'express'
import { db } from '../db.js'
import { authMiddleware, writeAuthMiddleware } from '../middleware/auth.js'
import { calculateLevel, getLevelProgress } from '../utils/level.js'
import { readFileSync } from 'node:fs'

const router = Router()
const DAY = 24 * 60 * 60 * 1000

const CATALOG = (() => {
  try {
    return JSON.parse(readFileSync(new URL('../../assets/pets/catalog.json', import.meta.url), 'utf8'))
  } catch {
    return null
  }
})()
const PET_BY_ID = new Map((CATALOG?.pets || []).map((p) => [p.id, p]))

function isDemo(name) {
  return /^测试/.test(String(name || ''))
}

function ownClass(classId, userId) {
  return db.prepare('SELECT * FROM classes WHERE id = ? AND user_id = ?').get(classId, userId)
}

function stageOf(petType, level) {
  const pet = PET_BY_ID.get(petType)
  if (!pet) return null
  return (pet.stageNames || [])[Math.min(Math.max(level, 1), 8) - 1] || pet.name
}

// ---------------------------------------------------------------------------
// 后台总览：一屏看清"这个班现在怎么样"
// ---------------------------------------------------------------------------
router.get('/overview/:classId', authMiddleware, (req, res) => {
  try {
    const cls = ownClass(req.params.classId, req.userId)
    if (!cls) return res.status(404).json({ error: '班级不存在或无权访问' })

    const now = Date.now()
    const weekStart = now - 7 * DAY
    const prevStart = now - 14 * DAY

    const all = db.prepare('SELECT * FROM students WHERE class_id = ?').all(cls.id)
    const students = all.filter((s) => !isDemo(s.name))

    // 一次聚合：本周 / 上周 / 累计 / 最近记录时间
    const agg = db.prepare(`
      SELECT student_id,
             COUNT(*) AS total_cnt,
             SUM(CASE WHEN timestamp >= ? THEN 1 ELSE 0 END) AS week_cnt,
             SUM(CASE WHEN timestamp >= ? THEN points ELSE 0 END) AS week_pts,
             SUM(CASE WHEN timestamp >= ? AND timestamp < ? THEN points ELSE 0 END) AS prev_pts,
             MAX(timestamp) AS last_ts
      FROM evaluation_records WHERE class_id = ?
      GROUP BY student_id
    `).all(weekStart, weekStart, prevStart, weekStart, cls.id)
    const aggMap = new Map(agg.map((r) => [r.student_id, r]))

    const rows = students.map((s) => {
      const a = aggMap.get(s.id)
      const level = s.pet_type ? calculateLevel(s.pet_exp || 0) : 0
      return {
        id: s.id,
        name: s.name,
        studentNo: s.student_no,
        petType: s.pet_type,
        petName: s.pet_type ? PET_BY_ID.get(s.pet_type)?.name || s.pet_type : null,
        stage: s.pet_type ? stageOf(s.pet_type, level) : null,
        level,
        totalPoints: s.total_points || 0,
        weekPoints: a?.week_pts || 0,
        prevWeekPoints: a?.prev_pts || 0,
        delta: (a?.week_pts || 0) - (a?.prev_pts || 0),
        weekCount: a?.week_cnt || 0,
        totalCount: a?.total_cnt || 0,
        lastAt: a?.last_ts || null,
        daysSince: a?.last_ts ? Math.floor((now - a.last_ts) / DAY) : null
      }
    })

    const seenThisWeek = rows.filter((r) => r.weekCount > 0)
    const weekRecords = rows.reduce((n, r) => n + r.weekCount, 0)
    const weekPoints = rows.reduce((n, r) => n + r.weekPoints, 0)

    // 近 8 周趋势
    const trend = []
    for (let i = 7; i >= 0; i--) {
      const from = now - (i + 1) * 7 * DAY
      const to = now - i * 7 * DAY
      const t = db.prepare(`
        SELECT COUNT(*) AS cnt, COALESCE(SUM(points), 0) AS pts,
               COUNT(DISTINCT student_id) AS covered
        FROM evaluation_records WHERE class_id = ? AND timestamp >= ? AND timestamp < ?
      `).get(cls.id, from, to)
      trend.push({
        label: i === 0 ? '本周' : `${i} 周前`,
        start: from,
        records: t.cnt,
        points: t.pts,
        covered: t.covered
      })
    }

    const categories = db.prepare(`
      SELECT category, COUNT(*) AS cnt, COALESCE(SUM(points), 0) AS pts
      FROM evaluation_records WHERE class_id = ? AND timestamp >= ?
      GROUP BY category ORDER BY cnt DESC
    `).all(cls.id, weekStart)

    const recent = db.prepare(`
      SELECT er.id, er.points, er.reason, er.category, er.timestamp, s.name AS student_name
      FROM evaluation_records er JOIN students s ON er.student_id = s.id
      WHERE er.class_id = ? ORDER BY er.timestamp DESC LIMIT 12
    `).all(cls.id)

    // 宠物系列分布
    const seriesCount = {}
    for (const s of students) {
      if (!s.pet_type) continue
      const pet = PET_BY_ID.get(s.pet_type)
      const key = pet?.series || '其它'
      seriesCount[key] = (seriesCount[key] || 0) + 1
    }

    // 今日考勤（尾部角标用）
    let todayAttendance = null
    try {
      const d = new Date()
      const pad = (n) => String(n).padStart(2, '0')
      const today = `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`
      const agg = db.prepare(
        'SELECT status, COUNT(*) AS cnt FROM attendance_records WHERE class_id = ? AND date = ? GROUP BY status'
      ).all(cls.id, today)
      if (agg.length) {
        todayAttendance = { present: 0, late: 0, leave: 0, absent: 0 }
        for (const r of agg) if (todayAttendance[r.status] !== undefined) todayAttendance[r.status] = r.cnt
        const recorded = todayAttendance.late + todayAttendance.leave + todayAttendance.absent
        // 没有登记的学生按出勤算（老师只记异常，不记"到齐"）
        todayAttendance.present = Math.max(0, rows.length - recorded)
        todayAttendance.total = rows.length
      }
    } catch { todayAttendance = null }

    const graduated = rows.filter((r) => r.level >= 8).length
    const adopted = rows.filter((r) => r.petType).length

    res.json({
      class: { id: cls.id, name: cls.name },
      summary: {
        students: rows.length,
        adopted,
        graduated,
        coveragePct: rows.length ? Math.round((seenThisWeek.length / rows.length) * 100) : 0,
        seenThisWeek: seenThisWeek.length,
        weekRecords,
        weekPoints,
        avgPerStudent: rows.length ? Math.round((weekPoints / rows.length) * 10) / 10 : 0,
        silentThisWeek: rows.length - seenThisWeek.length,
        demoExcluded: all.length - students.length
      },
      trend,
      categories,
      recent,
      todayAttendance,
      series: Object.entries(seriesCount).map(([name, count]) => ({ name, count })).sort((a, b) => b.count - a.count),
      topMovers: [...rows].sort((a, b) => b.delta - a.delta).slice(0, 5).map((r) => ({ name: r.name, delta: r.delta, weekPoints: r.weekPoints })),
      needsAttention: rows
        .filter((r) => r.weekCount === 0)
        .sort((a, b) => (b.daysSince ?? 9999) - (a.daysSince ?? 9999))
        .slice(0, 8)
        .map((r) => ({ id: r.id, name: r.name, daysSince: r.daysSince, level: r.level }))
    })
  } catch (error) {
    console.error('[ADMIN] overview 失败:', error)
    res.status(500).json({ error: '总览数据加载失败' })
  }
})

// ---------------------------------------------------------------------------
// 学生管理列表（含每人本周/累计数据，支持搜索与排序）
// ---------------------------------------------------------------------------
router.get('/students/:classId', authMiddleware, (req, res) => {
  try {
    const cls = ownClass(req.params.classId, req.userId)
    if (!cls) return res.status(404).json({ error: '班级不存在或无权访问' })

    const q = String(req.query.q || '').trim()
    const now = Date.now()
    const weekStart = now - 7 * DAY

    const all = db.prepare('SELECT * FROM students WHERE class_id = ?').all(cls.id)
    const agg = db.prepare(`
      SELECT student_id,
             COUNT(*) AS total_cnt,
             SUM(CASE WHEN timestamp >= ? THEN 1 ELSE 0 END) AS week_cnt,
             SUM(CASE WHEN timestamp >= ? THEN points ELSE 0 END) AS week_pts,
             MAX(timestamp) AS last_ts
      FROM evaluation_records WHERE class_id = ? GROUP BY student_id
    `).all(weekStart, weekStart, cls.id)
    const aggMap = new Map(agg.map((r) => [r.student_id, r]))

    let rows = all.map((s) => {
      const a = aggMap.get(s.id)
      const level = s.pet_type ? calculateLevel(s.pet_exp || 0) : 0
      const progress = s.pet_type ? getLevelProgress(s.pet_exp || 0) : null
      return {
        id: s.id,
        name: s.name,
        studentNo: s.student_no,
        petType: s.pet_type,
        petName: s.pet_type ? PET_BY_ID.get(s.pet_type)?.name || s.pet_type : null,
        stage: s.pet_type ? stageOf(s.pet_type, level) : null,
        level,
        exp: s.pet_exp || 0,
        progressPct: progress ? Math.round(progress.percentage) : 0,
        totalPoints: s.total_points || 0,
        weekPoints: a?.week_pts || 0,
        weekCount: a?.week_cnt || 0,
        totalCount: a?.total_cnt || 0,
        lastAt: a?.last_ts || null,
        daysSince: a?.last_ts ? Math.floor((now - a.last_ts) / DAY) : null,
        isDemo: isDemo(s.name)
      }
    })

    if (q) {
      rows = rows.filter((r) => String(r.name).includes(q) || String(r.studentNo || '').includes(q))
    }

    res.json({ class: { id: cls.id, name: cls.name }, total: rows.length, students: rows })
  } catch (error) {
    console.error('[ADMIN] students 失败:', error)
    res.status(500).json({ error: '学生列表加载失败' })
  }
})


// ---------------------------------------------------------------------------
// 管理员视图：所有用户与其班级（仅 is_admin）
// ---------------------------------------------------------------------------
function requireAdmin(req, res) {
  if (req.isAdmin) return true
  res.status(403).json({ error: '仅管理员可访问' })
  return false
}

router.get('/users', authMiddleware, (req, res) => {
  if (!requireAdmin(req, res)) return
  try {
    const rows = db.prepare(`
      SELECT u.id, u.username, u.email, u.is_admin, u.email_verified, u.created_at,
             (SELECT COUNT(*) FROM classes c WHERE c.user_id = u.id) AS class_count,
             (SELECT COUNT(*) FROM students s JOIN classes c2 ON s.class_id = c2.id WHERE c2.user_id = u.id) AS student_count
      FROM users u WHERE u.is_guest = 0 ORDER BY u.is_admin DESC, u.created_at
    `).all()
    res.json({
      users: rows.map((r) => ({
        id: r.id,
        username: r.username,
        email: r.email,
        isAdmin: !!r.is_admin,
        emailVerified: !!r.email_verified,
        createdAt: r.created_at,
        classCount: r.class_count,
        studentCount: r.student_count
      }))
    })
  } catch (error) {
    console.error('[ADMIN] 用户列表失败:', error.message)
    res.status(500).json({ error: '加载失败' })
  }
})

router.get('/all-classes', authMiddleware, (req, res) => {
  if (!requireAdmin(req, res)) return
  try {
    const rows = db.prepare(`
      SELECT c.id, c.name, c.user_id, c.created_at,
             u.username AS owner_name, u.email AS owner_email,
             (SELECT COUNT(*) FROM students s WHERE s.class_id = c.id) AS student_count,
             (SELECT COALESCE(SUM(er.points), 0) FROM evaluation_records er WHERE er.class_id = c.id) AS total_points
      FROM classes c LEFT JOIN users u ON c.user_id = u.id
      ORDER BY c.created_at DESC
    `).all()
    res.json({
      classes: rows.map((r) => ({
        id: r.id,
        name: r.name,
        ownerId: r.user_id,
        ownerName: r.owner_name || '未知',
        ownerEmail: r.owner_email || null,
        studentCount: r.student_count,
        totalPoints: r.total_points,
        createdAt: r.created_at
      }))
    })
  } catch (error) {
    console.error('[ADMIN] 全班级列表失败:', error.message)
    res.status(500).json({ error: '加载失败' })
  }
})

export default router

// ---------------------------------------------------------------------------
// 班级周报（给家长会用）：最近 N 周汇总，班主任一页纸讲清班里情况
// ---------------------------------------------------------------------------
router.get('/report/:classId', authMiddleware, (req, res) => {
  try {
    const cls = ownClass(req.params.classId, req.userId)
    if (!cls) return res.status(404).json({ error: '班级不存在或无权访问' })

    const weeks = Math.min(12, Math.max(1, Number(req.query.weeks) || 4))
    const now = Date.now()
    const all = db.prepare('SELECT * FROM students WHERE class_id = ?').all(cls.id)
    const students = all.filter((s) => !isDemo(s.name))
    const total = students.length

    const out = []
    for (let i = weeks - 1; i >= 0; i--) {
      const from = now - (i + 1) * 7 * DAY
      const to = now - i * 7 * DAY
      const agg = db.prepare(`
        SELECT COUNT(*) AS cnt,
               COALESCE(SUM(points), 0) AS pts,
               COUNT(DISTINCT student_id) AS covered,
               SUM(CASE WHEN points < 0 THEN 1 ELSE 0 END) AS neg_cnt
        FROM evaluation_records WHERE class_id = ? AND timestamp >= ? AND timestamp < ?
      `).get(cls.id, from, to)
      const cats = db.prepare(`
        SELECT category, COUNT(*) AS cnt FROM evaluation_records
        WHERE class_id = ? AND timestamp >= ? AND timestamp < ?
        GROUP BY category ORDER BY cnt DESC LIMIT 4
      `).all(cls.id, from, to)
      out.push({
        start: from,
        end: to,
        label: i === 0 ? '本周' : `${i} 周前`,
        records: agg.cnt,
        points: agg.pts,
        covered: agg.covered,
        coveragePct: total ? Math.round((agg.covered / total) * 100) : 0,
        negativeCount: agg.neg_cnt,
        categories: cats
      })
    }

    res.json({
      class: { id: cls.id, name: cls.name },
      students: total,
      weeks: out
    })
  } catch (error) {
    console.error('[ADMIN] report 失败:', error)
    res.status(500).json({ error: '班级周报生成失败' })
  }
})

// ---------------------------------------------------------------------------
// 批量评价：勾选多人一次加分（事务内逐条，任一条失败整体回滚）
// ---------------------------------------------------------------------------
router.post('/evaluate-batch', writeAuthMiddleware, (req, res) => {
  try {
    const { classId, studentIds, points, reason, category } = req.body || {}
    if (!classId || !Array.isArray(studentIds) || !studentIds.length) {
      return res.status(400).json({ error: '缺少班级或学生列表' })
    }
    // 与单条评价同口径：非零整数、|分值|≤100、理由与类别必填
    if (typeof points !== 'number' || !Number.isInteger(points) || points === 0 || Math.abs(points) > 100) {
      return res.status(400).json({ error: 'points 必须是 -100~100 的非零整数' })
    }
    const cleanReason = typeof reason === 'string' ? reason.trim() : ''
    const cleanCategory = typeof category === 'string' ? category.trim() : ''
    if (!cleanReason) return res.status(400).json({ error: 'reason 不能为空' })
    if (cleanReason.length > 60) return res.status(400).json({ error: 'reason 最多 60 个字' })
    if (!cleanCategory) return res.status(400).json({ error: 'category 不能为空' })
    const cls = ownClass(classId, req.userId)
    if (!cls) return res.status(404).json({ error: '班级不存在或无权访问' })

    const valid = new Set(db.prepare('SELECT id FROM students WHERE class_id = ?').all(classId).map((r) => r.id))
    const targets = studentIds.filter((id) => valid.has(id))
    if (!targets.length) return res.status(400).json({ error: '没有有效的学生' })

    const now = Date.now()
    let changed = 0
    const run = db.transaction(() => {
      for (const sid of targets) {
        db.prepare('INSERT INTO evaluation_records (id, class_id, student_id, points, reason, category, timestamp) VALUES (?, ?, ?, ?, ?, ?, ?)')
          .run(require_uuid(), classId, sid, points, cleanReason, cleanCategory, now)
        db.prepare('UPDATE students SET total_points = total_points + ? WHERE id = ?').run(points, sid)
        const s = db.prepare('SELECT total_points, pet_type, pet_level FROM students WHERE id = ?').get(sid)
        if (s) {
          const exp = Math.max(0, s.total_points)
          const lvl = calculateLevel(exp)
          db.prepare('UPDATE students SET pet_exp = ?, pet_level = ? WHERE id = ?').run(exp, lvl, sid)
        }
        changed++
      }
    })
    run()

    res.json({ success: true, changed, points, reason })
  } catch (error) {
    console.error('[ADMIN] 批量评价失败:', error)
    res.status(500).json({ error: '批量评价失败' })
  }
})

// uuid 小工具（避免再引依赖）
import { randomUUID } from 'node:crypto'
function require_uuid() {
  return randomUUID()
}
