import { Router } from 'express'
import { randomBytes } from 'node:crypto'
import { db } from '../db.js'
import { authMiddleware, writeAuthMiddleware } from '../middleware/auth.js'
import { calculateLevel, getLevelProgress } from '../utils/level.js'

const router = Router()

// 周报/光荣榜的时间口径：以"最近 7 天"为本周（不依赖教务周历，老师随时点开都有数）
const DAY = 24 * 60 * 60 * 1000

import { readFileSync } from 'node:fs'
const CATALOG = (() => {
  try {
    return JSON.parse(readFileSync(new URL('../../assets/pets/catalog.json', import.meta.url), 'utf8'))
  } catch {
    return null
  }
})()

const PET_BY_ID = new Map((CATALOG?.pets || []).map((p) => [p.id, p]))

function petInfo(petType, level) {
  if (!petType) return null
  const pet = PET_BY_ID.get(petType)
  if (!pet) return { id: petType, name: petType, stage: '', rarity: '', level }
  const stages = pet.stageNames || []
  return {
    id: petType,
    name: pet.name,
    stage: stages[Math.min(Math.max(level, 1), 8) - 1] || pet.name,
    nextStage: level < 8 ? stages[Math.min(level, 7)] || '' : '',
    rarity: pet.rarity || '',
    series: pet.series || '',
    level
  }
}

// 演示/测试账号（姓名以"测试"开头）默认不进光荣榜、不进班级均值，
// 否则"测试乙 200 分"会一直霸榜，老师看到的榜单是假的
function isDemo(name) {
  return /^测试/.test(String(name || ''))
}

function rangePts(rows) {
  return rows.reduce((n, r) => n + (r.points || 0), 0)
}

function byCategory(rows) {
  const out = {}
  for (const r of rows) {
    const k = r.category || '其他'
    out[k] = (out[k] || 0) + (r.points || 0)
  }
  return out
}

// 单个学生的周报数据（只读、不含排名，避免二年级孩子被贴标签）
function buildStudentReport(student, now = Date.now()) {
  const weekStart = now - 7 * DAY
  const prevStart = now - 14 * DAY

  const weekRows = db.prepare(
    `SELECT points, reason, category, timestamp FROM evaluation_records
     WHERE student_id = ? AND timestamp >= ? ORDER BY timestamp DESC`
  ).all(student.id, weekStart)

  const prevRows = db.prepare(
    `SELECT points, reason, category, timestamp FROM evaluation_records
     WHERE student_id = ? AND timestamp >= ? AND timestamp < ?`
  ).all(student.id, prevStart, weekStart)

  // 本周等级变化：用"当前经验 - 本周加分"反推周初经验，再算周初等级
  const gained = rangePts(weekRows)
  const expNow = student.pet_exp || 0
  const expBefore = Math.max(0, expNow - Math.max(0, gained))
  const levelNow = student.pet_type ? calculateLevel(expNow) : 0
  const levelBefore = student.pet_type ? Math.max(1, calculateLevel(expBefore)) : 0

  // 班级平均（只给对比值，不给名次）
  const classmates = db.prepare('SELECT id, name FROM students WHERE class_id = ?').all(student.class_id)
    .filter((c) => !isDemo(c.name))
  let classWeekSum = 0
  for (const c of classmates) {
    classWeekSum += rangePts(
      db.prepare('SELECT points FROM evaluation_records WHERE student_id = ? AND timestamp >= ?').all(c.id, weekStart)
    )
  }
  const classAvg = classmates.length ? Math.round((classWeekSum / classmates.length) * 10) / 10 : 0

  const progress = getLevelProgress(expNow)

  // 最近一条老师评语（班主任写好的期末/学期评语，家长页直接展示）
  let latestComment = null
  try {
    latestComment = db.prepare(
      'SELECT period, content, created_at FROM comment_records WHERE student_id = ? ORDER BY created_at DESC LIMIT 1'
    ).get(student.id) || null
  } catch { latestComment = null }

  // 近 30 天考勤摘要（没记录就给 null，家长页不显示）
  let attendance = null
  try {
    const from = new Date(now - 30 * DAY).toISOString().slice(0, 10)
    const agg = db.prepare(
      `SELECT status, COUNT(*) AS cnt FROM attendance_records WHERE student_id = ? AND date >= ? GROUP BY status`
    ).all(student.id, from)
    if (agg.length) {
      attendance = { present: 0, late: 0, leave: 0, absent: 0 }
      for (const r of agg) if (attendance[r.status] !== undefined) attendance[r.status] = r.cnt
      attendance.total = agg.reduce((n, r) => n + r.cnt, 0)
    }
  } catch { attendance = null }

  // 成长档案（家长侧只放绿灯字段 + 积极观察 + 五维相对值，不含任何敏感信息）
  let growth = null
  try {
    const profile = db.prepare(
      'SELECT nickname, strengths, interests, seat_note FROM student_profiles WHERE student_id = ?'
    ).get(student.id)
    const obs = db.prepare(`
      SELECT created_at AS ts, dimension, valence, content FROM observations
      WHERE student_id = ? AND valence >= 0 ORDER BY created_at DESC LIMIT 5
    `).all(student.id)

    // 五维：近 90 天，按 category→dimension 映射聚合，用全班分布算百分位（不排名）
    const mapping = db.prepare('SELECT category, dimension FROM dimension_mapping').all()
    const dimOf = new Map(mapping.map((m) => [m.category, m.dimension]))
    const DIMS = ['moral', 'academic', 'physical', 'aesthetic', 'labor']
    const since = now - 90 * DAY
    const evalAgg = db.prepare(
      'SELECT student_id, category, SUM(points) AS pts FROM evaluation_records WHERE class_id = ? AND timestamp >= ? GROUP BY student_id, category'
    ).all(student.class_id, since)
    const obsAgg = db.prepare(
      'SELECT student_id, dimension, COUNT(*) AS cnt FROM observations WHERE class_id = ? AND created_at >= ? GROUP BY student_id, dimension'
    ).all(student.class_id, since)

    const raw = new Map() // `${sid}|${dim}` -> value
    const addRaw = (sid, dim, v) => {
      const k = sid + '|' + dim
      raw.set(k, (raw.get(k) || 0) + v)
    }
    for (const r of evalAgg) {
      const d = dimOf.get(r.category)
      if (!d) continue
      addRaw(r.student_id, d, r.pts)
    }
    for (const r of obsAgg) addRaw(r.student_id, r.dimension, r.cnt * 0.5)

    const dimensions = {}
    for (const d of DIMS) {
      const all = [...raw.entries()].filter(([k]) => k.endsWith('|' + d)).map(([, v]) => v)
      const mine = raw.get(student.id + '|' + d) || 0
      const count = obsAgg.filter((r) => r.student_id === student.id && r.dimension === d)
        .reduce((n, r) => n + r.cnt, 0)
      if (!all.length || all.length < 3) {
        dimensions[d] = { score: 0, hasData: false }
        continue
      }
      const below = all.filter((v) => v < mine).length
      dimensions[d] = { score: Math.round((below / all.length) * 100), hasData: true }
    }

    const hasAny =
      (profile && (profile.nickname || profile.strengths || profile.interests)) ||
      obs.length ||
      Object.values(dimensions).some((x) => x.hasData)

    if (hasAny) {
      growth = {
        nickname: profile?.nickname || null,
        strengths: profile?.strengths || null,
        interests: profile?.interests || null,
        seatNote: profile?.seat_note || null,
        observations: obs,
        dimensions
      }
    }
  } catch {
    growth = null
  }

  return {
    student: { id: student.id, name: student.name, totalPoints: student.total_points || 0 },
    range: { start: weekStart, end: now },
    weekPoints: gained,
    prevWeekPoints: rangePts(prevRows),
    recordCount: weekRows.length,
    byCategory: byCategory(weekRows),
    records: weekRows.slice(0, 30).map((r) => ({
      points: r.points, reason: r.reason, category: r.category, timestamp: r.timestamp
    })),
    pet: student.pet_type
      ? {
          ...petInfo(student.pet_type, levelNow),
          levelNow,
          levelBefore,
          levelUp: levelNow > levelBefore,
          exp: expNow,
          progress: { current: progress.current, required: progress.required, percentage: Math.round(progress.percentage) }
        }
      : null,
    classAvg,
    latestComment,
    attendance,
    growth,
    // 一句话点评：按本周表现自动拼装（老师可改）
    note: buildNote(gained, prevRows.length ? rangePts(prevRows) : null, levelNow > levelBefore, weekRows)
  }
}

function buildNote(gained, prev, levelUp, rows) {
  const parts = []
  if (gained > 0 && prev !== null && gained > prev) parts.push('本周比上周更主动')
  else if (gained > 0) parts.push('本周继续保持好状态')
  else if (gained === 0) parts.push('本周暂未记录加分，下周一起加油')
  if (levelUp) parts.push('宠物成功升级')
  const cats = byCategory(rows)
  const top = Object.entries(cats).sort((a, b) => b[1] - a[1])[0]
  if (top && top[1] > 0) parts.push(`在「${top[0]}」方面表现突出`)
  if (rows.length >= 8) parts.push('课堂参与非常积极')
  return parts.join('，') + '。'
}

// ---- 创建分享链接（教师）----
router.post('/student/:studentId', writeAuthMiddleware, (req, res) => {
  try {
    // 归属校验：学生必须属于当前登录教师的某个班（否则任何登录用户都能给别人的学生生成链接）
    const student = db.prepare(`
      SELECT s.* FROM students s JOIN classes c ON s.class_id = c.id
      WHERE s.id = ? AND c.user_id = ?
    `).get(req.params.studentId, req.userId)
    if (!student) return res.status(404).json({ error: '学生不存在或无权访问' })

    const days = Math.min(30, Math.max(1, Number(req.body?.days) || 7))
    const token = randomBytes(18).toString('base64url')
    const now = Date.now()

    // 顺手清掉已过期的历史链接（表只增不减会慢慢变脏）
    db.prepare('DELETE FROM share_links WHERE expires_at < ? AND revoked = 1').run(now)

    // 同一学生只保留一个有效链接，避免家长拿到一堆失效链接
    db.prepare('UPDATE share_links SET revoked = 1 WHERE student_id = ? AND revoked = 0').run(student.id)
    db.prepare(
      'INSERT INTO share_links (token, student_id, class_id, created_at, expires_at, revoked) VALUES (?, ?, ?, ?, ?, 0)'
    ).run(token, student.id, student.class_id, now, now + days * DAY)

    res.json({ token, expiresAt: now + days * DAY, days, path: `/r/${token}` })
  } catch (error) {
    console.error('[SHARE] 创建失败:', error)
    res.status(500).json({ error: '创建分享链接失败' })
  }
})

// ---- 撤销（教师）----
router.delete('/:token', writeAuthMiddleware, (req, res) => {
  // 只能撤销自己班学生的链接
  const info = db.prepare(`
    UPDATE share_links SET revoked = 1
    WHERE token = ?
      AND student_id IN (SELECT s.id FROM students s JOIN classes c ON s.class_id = c.id WHERE c.user_id = ?)
  `).run(req.params.token, req.userId)
  res.json({ success: true, changed: info.changes })
})

// 分享链接的暴力枚举防护：同 IP 10 分钟最多 300 次（正常家长远用不到）
const shareHits = new Map()
function tooManyHits(ip) {
  const now = Date.now()
  const rec = shareHits.get(ip)
  if (!rec || now - rec.firstAt > 10 * 60 * 1000) {
    shareHits.set(ip, { count: 1, firstAt: now })
    return false
  }
  rec.count += 1
  return rec.count > 300
}

// ---- 家长只读视图（公开，凭 token）----
router.get('/:token', (req, res) => {
  const ip = req.headers['x-real-ip'] || req.ip || 'unknown'
  if (tooManyHits(ip)) return res.status(429).json({ error: '请求太频繁' })
  try {
    const link = db.prepare('SELECT * FROM share_links WHERE token = ?').get(req.params.token)
    if (!link) return res.status(404).json({ error: '链接不存在或已失效' })
    if (link.revoked) return res.status(410).json({ error: '该链接已被老师撤销' })
    if (link.expires_at < Date.now()) return res.status(410).json({ error: '该链接已过期，请向老师索取新的' })

    const student = db.prepare('SELECT * FROM students WHERE id = ?').get(link.student_id)
    if (!student) return res.status(404).json({ error: '学生已不在班级中' })

    // 只返回必要字段，绝不带 student_no / 其它同学信息
    res.json({
      report: buildStudentReport(student),
      expiresAt: link.expires_at
    })
  } catch (error) {
    console.error('[SHARE] 读取失败:', error)
    res.status(500).json({ error: '读取失败' })
  }
})

// ---- 光荣榜（教师）：本周积分 / 本周进步 / 宠物毕业 ----
router.get('/honor/:classId', authMiddleware, (req, res) => {
  try {
    const classId = req.params.classId
    // 归属校验（原先只验证登录，任何账号都能读别人班级的光荣榜）
    const cls = db.prepare('SELECT id FROM classes WHERE id = ? AND user_id = ?').get(classId, req.userId)
    if (!cls) return res.status(404).json({ error: '班级不存在或无权访问' })
    const now = Date.now()
    const weekStart = now - 7 * DAY
    const prevStart = now - 14 * DAY
    const allStudents = db.prepare('SELECT * FROM students WHERE class_id = ?').all(classId)
    const demoCount = allStudents.filter((s) => isDemo(s.name)).length
    const students = allStudents.filter((s) => !isDemo(s.name))

    // 一次聚合取全员的本周/上周积分（原来是每人 2 条查询，40 人 = 80 次往返）
    const aggRows = db.prepare(`
      SELECT student_id,
             SUM(CASE WHEN timestamp >= ? THEN points ELSE 0 END) AS week_pts,
             SUM(CASE WHEN timestamp >= ? AND timestamp < ? THEN points ELSE 0 END) AS prev_pts
      FROM evaluation_records WHERE class_id = ?
      GROUP BY student_id
    `).all(weekStart, prevStart, weekStart, classId)
    const aggMap = new Map(aggRows.map((r) => [r.student_id, r]))

    const rows = students.map((s) => {
      const a = aggMap.get(s.id)
      const week = a?.week_pts || 0
      const prev = a?.prev_pts || 0
      const level = s.pet_type ? calculateLevel(s.pet_exp || 0) : 0
      return {
        id: s.id,
        name: s.name,
        petType: s.pet_type,
        petName: s.pet_type ? (PET_BY_ID.get(s.pet_type)?.name || s.pet_type) : null,
        level,
        totalPoints: s.total_points || 0,
        weekPoints: week,
        prevWeekPoints: prev,
        delta: week - prev
      }
    })

    const top3 = (list) => list.filter((r) => r.value > 0).slice(0, 3)
      .map((r) => ({ id: r.id, name: r.name, value: r.value, petName: r.petName }))

    res.json({
      weekStart,
      weekEnd: now,
      topPoints: top3([...rows].sort((a, b) => b.weekPoints - a.weekPoints).map((r) => ({ ...r, value: r.weekPoints }))),
      topProgress: top3([...rows]
        .filter((r) => r.prevWeekPoints > 0 && r.delta > 0)   // 上周没记录的不算"进步"，避免与积分榜重复
        .sort((a, b) => b.delta - a.delta)
        .map((r) => ({ ...r, value: r.delta }))),
      graduates: rows.filter((r) => r.level >= 8).map((r) => ({ id: r.id, name: r.name, petName: r.petName })),
      demoExcluded: demoCount,
      allRows: rows.sort((a, b) => b.weekPoints - a.weekPoints)
    })
  } catch (error) {
    console.error('[HONOR] 计算失败:', error)
    res.status(500).json({ error: '光荣榜计算失败' })
  }
})

export default router
