import { Router } from 'express'
import { db } from '../db.js'
import { authMiddleware } from '../middleware/auth.js'
import { calculateLevel } from '../utils/level.js'

const router = Router()

const DAY = 24 * 60 * 60 * 1000

// 是否演示/测试账号（与光荣榜同口径）
function isDemo(name) {
  return /^测试/.test(String(name || ''))
}

/**
 * 班级覆盖度体检
 * 目的：回答"这套激励系统到底照到了多少孩子"——比分数和排名更重要的问题。
 * 口径：本周 = 最近 7 天；只统计真实学生（排除测试账号）。
 */
router.get('/:classId', authMiddleware, (req, res) => {
  try {
    const classId = req.params.classId
    const days = Math.min(60, Math.max(1, Number(req.query.days) || 7))
    const now = Date.now()
    const since = now - days * DAY

    const cls = db.prepare('SELECT id, name FROM classes WHERE id = ? AND user_id = ?').get(classId, req.userId)
    if (!cls) return res.status(404).json({ error: '班级不存在或无权访问' })

    const allStudents = db.prepare('SELECT id, name, pet_type, pet_level, pet_exp, total_points FROM students WHERE class_id = ?').all(classId)
    const students = allStudents.filter((s) => !isDemo(s.name))

    // 一次性把所有人的记录聚合出来，避免 N+1 查询
    const agg = db.prepare(`
      SELECT student_id,
             COUNT(*) AS cnt,
             SUM(points) AS sum_points,
             MAX(timestamp) AS last_ts,
             SUM(CASE WHEN timestamp >= ? THEN 1 ELSE 0 END) AS week_cnt,
             SUM(CASE WHEN timestamp >= ? THEN points ELSE 0 END) AS week_points
      FROM evaluation_records
      WHERE class_id = ?
      GROUP BY student_id
    `).all(since, since, classId)
    const byId = new Map(agg.map((r) => [r.student_id, r]))

    const rows = students.map((s) => {
      const a = byId.get(s.id)
      const lastTs = a?.last_ts || 0
      return {
        id: s.id,
        name: s.name,
        petType: s.pet_type,
        level: s.pet_type ? calculateLevel(s.pet_exp || 0) : 0,
        totalPoints: s.total_points || 0,
        weekCount: a?.week_cnt || 0,
        weekPoints: a?.week_points || 0,
        totalCount: a?.cnt || 0,
        lastAt: lastTs || null,
        daysSince: lastTs ? Math.floor((now - lastTs) / DAY) : null
      }
    })

    const recordedThisWeek = rows.filter((r) => r.weekCount > 0)
    const neverRecorded = rows.filter((r) => r.totalCount === 0)
    const silentThisWeek = rows.filter((r) => r.weekCount === 0)

    // 记录集中度：按记录条数排序，前 10%（至少 1 人）占了多少条
    const weekTotal = rows.reduce((n, r) => n + r.weekCount, 0)
    const sorted = [...rows].sort((a, b) => b.weekCount - a.weekCount)
    const topN = Math.max(1, Math.round(rows.length * 0.1))
    const topShare = weekTotal > 0
      ? Math.round((sorted.slice(0, topN).reduce((n, r) => n + r.weekCount, 0) / weekTotal) * 100)
      : 0

    const byCategory = db.prepare(`
      SELECT category, COUNT(*) AS cnt, SUM(points) AS pts
      FROM evaluation_records WHERE class_id = ? AND timestamp >= ?
      GROUP BY category ORDER BY cnt DESC
    `).all(classId, since)

    res.json({
      classId,
      className: cls.name,
      days,
      range: { start: since, end: now },
      summary: {
        students: rows.length,
        recordedThisWeek: recordedThisWeek.length,
        coveragePct: rows.length ? Math.round((recordedThisWeek.length / rows.length) * 100) : 0,
        neverRecorded: neverRecorded.length,
        silentThisWeek: silentThisWeek.length,
        weekRecords: weekTotal,
        top10Share: topShare,
        demoExcluded: allStudents.length - students.length
      },
      neverRecorded: neverRecorded.map((r) => ({ id: r.id, name: r.name, level: r.level })),
      silentThisWeek: silentThisWeek
        .map((r) => ({ id: r.id, name: r.name, level: r.level, daysSince: r.daysSince }))
        .sort((a, b) => (b.daysSince ?? 9999) - (a.daysSince ?? 9999)),
      byCategory
    })
  } catch (error) {
    console.error('[COVERAGE] 统计失败:', error)
    res.status(500).json({ error: '覆盖度统计失败' })
  }
})

export default router
