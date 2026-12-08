// 学生档案 / 观察速记 / 五维雷达 / 时间线 / 关注预警 / AI 画像
// 挂载点：/api/profile（见 server/index.js）
// 安全约束：所有接口都做 req.userId 的班级归属校验，跨账号一律 404；
//           AI 默认不联网，未配置 AI_API_KEY/AI_BASE_URL 时走本地事实引用式画像。
import { Router } from 'express'
import { randomUUID } from 'node:crypto'
import { readFileSync } from 'node:fs'
import { db } from '../db.js'
import { authMiddleware, writeAuthMiddleware } from '../middleware/auth.js'
import { broadcast } from '../realtime.js'
import { calculateLevel, getLevelProgress } from '../utils/level.js'
import { resolveAIConfig, chatCompletion } from '../utils/ai.js'

const router = Router()
const DAY = 24 * 60 * 60 * 1000

// 五维（政策口径）
const DIMS = ['moral', 'academic', 'physical', 'aesthetic', 'labor']
const DIM_NAMES = {
  moral: '品德',
  academic: '学业',
  physical: '身心',
  aesthetic: '审美',
  labor: '劳动'
}

// 完整度红绿灯：绿 6 + 黄 3（health/psych 只存开关，不计入完整度）
const GREEN_FIELDS = ['gender', 'nickname', 'strengths', 'interests', 'seat_note', 'notes']
const YELLOW_FIELDS = ['birth_date', 'family_note', 'parent_contact']

const TIMELINE_ICONS = {
  eval: 'star',
  attend: 'clock',
  comment: 'comment',
  note: 'note',
  badge: 'award',
  obs: 'eye'
}
const TIMELINE_KINDS = ['eval', 'attend', 'comment', 'note', 'badge', 'obs']

// 宠物图鉴：badge 事件需要宠物中文名
const CATALOG = (() => {
  try {
    return JSON.parse(readFileSync(new URL('../../assets/pets/catalog.json', import.meta.url), 'utf8'))
  } catch {
    return null
  }
})()
const PET_BY_ID = new Map((CATALOG?.pets || []).map((p) => [p.id, p]))
const petName = (petType) => {
  if (!petType) return '毕业徽章'
  const pet = PET_BY_ID.get(petType)
  return (pet && pet.name) || String(petType)
}

// ---------------------------------------------------------------------------
// 通用小工具
// ---------------------------------------------------------------------------

// 班级归属：与 admin.js 的 ownClass 同口径
function ownClass(classId, userId) {
  return db.prepare('SELECT * FROM classes WHERE id = ? AND user_id = ?').get(classId, userId)
}

// 学生归属：一次 JOIN 拿到学生 + 班级名，跨账号返回 undefined → 404
function ownStudent(studentId, userId) {
  return db.prepare(`
    SELECT s.*, c.name AS class_name
    FROM students s JOIN classes c ON c.id = s.class_id
    WHERE s.id = ? AND c.user_id = ?
  `).get(studentId, userId)
}

function clampInt(v, def, min, max) {
  const n = Number(v)
  if (!Number.isFinite(n)) return def
  return Math.min(max, Math.max(min, Math.floor(n)))
}

function truncate(s, max) {
  const str = s == null ? '' : String(s)
  return str.length > max ? str.slice(0, max) : str
}

function likeEscape(s) {
  return String(s).replace(/[\\%_]/g, (m) => `\\${m}`)
}

// 日期字符串（本地日）→ 用于 attendance_records.date 的字典序比较
function localDateStr(ts) {
  const d = new Date(ts)
  const p = (n) => String(n).padStart(2, '0')
  return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())}`
}

// from/to 解析：支持毫秒数与 YYYY-MM-DD；非法返回 NaN
function parseRangeTs(v, isEnd) {
  if (v === undefined || v === null || v === '') return null
  if (typeof v === 'number' && Number.isFinite(v)) return v
  const s = String(v).trim()
  if (!s) return null
  if (/^\d{10,16}$/.test(s)) return Number(s)
  const m = /^(\d{4})-(\d{1,2})-(\d{1,2})$/.exec(s)
  if (m) {
    const d = new Date(Number(m[1]), Number(m[2]) - 1, Number(m[3]))
    if (Number.isNaN(d.getTime())) return NaN
    if (isEnd) {
      d.setHours(23, 59, 59, 999)
    }
    return d.getTime()
  }
  const t = Date.parse(s)
  return Number.isFinite(t) ? t : NaN
}

function profileCamel(row) {
  if (!row) return null
  return {
    id: row.id,
    studentId: row.student_id,
    gender: row.gender ?? null,
    birthDate: row.birth_date ?? null,
    nickname: row.nickname ?? null,
    strengths: row.strengths ?? null,
    interests: row.interests ?? null,
    seatNote: row.seat_note ?? null,
    familyNote: row.family_note ?? null,
    healthFlag: Number(row.health_flag) ? 1 : 0,
    psychFlag: Number(row.psych_flag) ? 1 : 0,
    parentContact: row.parent_contact ?? null,
    notes: row.notes ?? null,
    // 老师手填的画像基础字段（AI 只作参考，不得据此扩展推测）
    personality: row.personality ?? null,
    oneLiner: row.one_liner ?? null,
    updatedAt: row.updated_at ?? null
  }
}

const isFilled = (v) => v !== null && v !== undefined && String(v).trim() !== ''

// ---------------------------------------------------------------------------
// 五维统计（一次 SQL 取全班聚合，避免 N+1）
// ---------------------------------------------------------------------------

/**
 * 返回 { days, dimensions:{dim:{score,count,hasData}}, mapping:[...] }
 * raw = Σ(evaluation_records.points × category 映射权重) + Σ(observations 条数 × 0.5)
 * score = 该生 raw 在全班同维度 raw 分布中的百分位（0-100，向上取整）
 */
function computeDimensions(studentId, classId, days) {
  const since = Date.now() - days * DAY

  // 全班评价聚合（category → dimension 映射）
  const evalAgg = db.prepare(`
    SELECT er.student_id AS sid, dm.dimension AS dim,
           SUM(er.points * COALESCE(dm.weight, 1)) AS raw,
           COUNT(*) AS cnt
    FROM evaluation_records er
    JOIN dimension_mapping dm ON dm.category = er.category
    WHERE er.class_id = ? AND er.timestamp >= ?
    GROUP BY er.student_id, dm.dimension
  `).all(classId, since)

  // 全班观察聚合（每维每条 +0.5）
  const obsAgg = db.prepare(`
    SELECT student_id AS sid, dimension AS dim,
           COUNT(*) * 0.5 AS raw,
           COUNT(*) AS cnt
    FROM observations
    WHERE class_id = ? AND created_at >= ?
    GROUP BY student_id, dimension
  `).all(classId, since)

  // 全班学生（排除演示学生，避免假数据污染分布）
  const classStudentIds = db.prepare(
    'SELECT id FROM students WHERE class_id = ? AND COALESCE(is_demo, 0) = 0'
  ).all(classId).map((r) => r.id)

  // dim → sid → { raw, cnt }
  const byDim = new Map(DIMS.map((d) => [d, new Map()]))
  const add = (row) => {
    const m = byDim.get(row.dim)
    if (!m) return
    const cur = m.get(row.sid) || { raw: 0, cnt: 0 }
    cur.raw += Number(row.raw) || 0
    cur.cnt += Number(row.cnt) || 0
    m.set(row.sid, cur)
  }
  for (const r of evalAgg) add(r)
  for (const r of obsAgg) add(r)

  const dimensions = {}
  for (const dim of DIMS) {
    const m = byDim.get(dim)
    const own = m.get(studentId) || { raw: 0, cnt: 0 }
    if (own.cnt < 2) {
      dimensions[dim] = { score: 0, count: own.cnt, hasData: false }
      continue
    }
    // 百分位：全班同维度 raw 中 <= 本生 raw 的占比
    let le = 0
    for (const sid of classStudentIds) {
      const raw = (m.get(sid) || { raw: 0 }).raw
      if (raw <= own.raw + 1e-9) le++
    }
    const n = classStudentIds.length
    const score = n > 0 ? Math.min(100, Math.max(0, Math.ceil((le / n) * 100))) : 0
    dimensions[dim] = { score, count: own.cnt, hasData: true }
  }

  const mapping = db.prepare(
    'SELECT category, dimension, weight FROM dimension_mapping ORDER BY category'
  ).all().map((r) => ({ category: r.category, dimension: r.dimension, weight: r.weight ?? 1 }))

  return { days, dimensions, mapping }
}

function dimensionsSummaryText(dimensions) {
  const withData = DIMS.filter((d) => dimensions[d].count > 0)
  if (!withData.length) return '五个维度均暂无记录'
  return withData.map((d) => `${DIM_NAMES[d]} ${dimensions[d].count} 条`).join('、')
}

function weakDimsOf(dimensions) {
  return DIMS.filter((d) => !dimensions[d].hasData || dimensions[d].count < 2)
}

// ---------------------------------------------------------------------------
// 1. GET /:studentId —— 档案全景（档案 + 学生 + 统计 + 完整度 + 关联）
// ---------------------------------------------------------------------------
router.get('/profile/:studentId', authMiddleware, (req, res) => {
  try {
    const student = ownStudent(req.params.studentId, req.userId)
    if (!student) return res.status(404).json({ error: '学生不存在或无权访问' })

    const now = Date.now()
    const weekStart = now - 7 * DAY
    const row = db.prepare('SELECT * FROM student_profiles WHERE student_id = ?').get(student.id)
    const profile = profileCamel(row)

    const petExp = Number(student.pet_exp) || 0
    const agg = db.prepare(`
      SELECT
        (SELECT COUNT(*) FROM evaluation_records WHERE student_id = ?) AS records,
        (SELECT COALESCE(SUM(points), 0) FROM evaluation_records WHERE student_id = ? AND timestamp >= ?) AS week_points,
        (SELECT COUNT(*) FROM observations WHERE student_id = ?) AS observations,
        (SELECT COUNT(*) FROM badges WHERE student_id = ?) AS badges
    `).get(student.id, student.id, weekStart, student.id, student.id)

    const stats = {
      records: agg?.records || 0,
      weekPoints: agg?.week_points || 0,
      observations: agg?.observations || 0,
      badges: agg?.badges || 0,
      level: calculateLevel(petExp),
      progressPct: Math.round(getLevelProgress(petExp).percentage)
    }

    // 完整度：绿 6 + 黄 3
    const filledCount = (fields) => fields.reduce((n, f) => n + (isFilled(row?.[f]) ? 1 : 0), 0)
    const greenFilled = filledCount(GREEN_FIELDS)
    const yellowFilled = filledCount(YELLOW_FIELDS)
    const filled = greenFilled + yellowFilled
    const total = GREEN_FIELDS.length + YELLOW_FIELDS.length
    const completeness = {
      filled,
      total,
      pct: Math.round((filled / total) * 100),
      green: { filled: greenFilled, total: GREEN_FIELDS.length },
      yellow: { filled: yellowFilled, total: YELLOW_FIELDS.length }
    }

    // 关联：小组 / 座位 / 值日 / 家长分享链接
    const groups = db.prepare(`
      SELECT g.id, g.name, g.color
      FROM group_members gm JOIN groups g ON g.id = gm.group_id
      WHERE gm.student_id = ?
      ORDER BY g.created_at ASC, g.name ASC
    `).all(student.id).map((g) => ({ id: g.id, name: g.name, color: g.color ?? null }))

    const relations = {
      groups,
      seat: seatOf(student.class_id, student.id),
      duty: dutyOf(student.class_id, student.id),
      shareLink: shareLinkOf(student.id, now)
    }

    res.json({
      profile,
      student: {
        id: student.id,
        name: student.name,
        studentNo: student.student_no ?? null,
        classId: student.class_id,
        className: student.class_name ?? null,
        totalPoints: student.total_points || 0,
        petType: student.pet_type ?? null,
        petLevel: student.pet_level ?? 1,
        petExp,
        isDemo: Number(student.is_demo) ? 1 : 0
      },
      stats,
      completeness,
      relations
    })
  } catch (error) {
    console.error('[PROFILE] 档案读取失败:', error.message)
    res.status(500).json({ error: '档案加载失败' })
  }
})

function seatOf(classId, studentId) {
  const layout = db.prepare('SELECT rows, cols, seats_json FROM seat_layouts WHERE class_id = ?').get(classId)
  if (!layout?.seats_json) return null
  let seats = []
  try {
    const v = JSON.parse(layout.seats_json)
    if (Array.isArray(v)) seats = v
  } catch {
    return null
  }
  const hit = seats.find((s) => s && s.studentId === studentId && Number.isInteger(s.index))
  if (!hit) return null
  const cols = Number(layout.cols) || 8
  return { index: hit.index, row: Math.floor(hit.index / cols), col: hit.index % cols }
}

function dutyOf(classId, studentId) {
  const plan = db.prepare('SELECT groups_json, start_date, rotate_days FROM duty_plans WHERE class_id = ?').get(classId)
  if (!plan?.groups_json) return []
  let groups = []
  try {
    const v = JSON.parse(plan.groups_json)
    if (Array.isArray(v)) groups = v.filter((g) => g && typeof g.groupId === 'string')
  } catch {
    return []
  }
  if (!groups.length) return []

  const rotateDays = Math.max(1, Number(plan.rotate_days) || 1)
  const start = Number(plan.start_date) || Date.now()
  const elapsed = Date.now() - start
  const slot = elapsed < 0 ? 0 : Math.floor(elapsed / (rotateDays * DAY))
  const cur = groups[((slot % groups.length) + groups.length) % groups.length]
  if (!cur || typeof cur.duty !== 'string' || !cur.duty) return []

  const member = db.prepare('SELECT 1 AS ok FROM group_members WHERE group_id = ? AND student_id = ?')
    .get(cur.groupId, studentId)
  if (!member) return []
  const g = db.prepare('SELECT name FROM groups WHERE id = ?').get(cur.groupId)
  return [{ duty: cur.duty, groupName: g?.name || null }]
}

function shareLinkOf(studentId, now) {
  const row = db.prepare(`
    SELECT expires_at, revoked FROM share_links
    WHERE student_id = ? ORDER BY created_at DESC LIMIT 1
  `).get(studentId)
  if (!row) return null
  return {
    active: !Number(row.revoked) && Number(row.expires_at) > now,
    expiresAt: Number(row.expires_at) || null
  }
}

// ---------------------------------------------------------------------------
// 2. PUT /:studentId —— 档案 upsert（字段白名单 + 长度/格式校验）
// ---------------------------------------------------------------------------
const TEXT_LIMITS = {
  nickname: 20,
  strengths: 300,
  interests: 300,
  seatNote: 200,
  familyNote: 500,
  parentContact: 60,
  notes: 1000,
  // 老师手填、AI 可参考的基础画像（2026-12-07）：性格特点 / 一句话点评
  personality: 200,
  oneLiner: 60
}

// 校验单个字符串字段：非法返回 { bad:true }，合法返回 { value }
function checkText(v, max) {
  if (v === null) return { value: null }
  if (typeof v !== 'string') return { bad: true }
  const s = v.trim()
  if (!s) return { value: null }
  if (s.length > max) return { bad: true }
  return { value: s }
}

function checkBirthDate(v) {
  if (v === null || v === '') return { value: null }
  if (typeof v !== 'string') return { bad: true }
  const s = v.trim()
  if (!s) return { value: null }
  const m = /^(\d{4})-(\d{1,2})-(\d{1,2})$/.exec(s)
  if (!m) return { bad: true }
  const y = Number(m[1])
  const mo = Number(m[2])
  const d = Number(m[3])
  const dt = new Date(y, mo - 1, d)
  if (dt.getFullYear() !== y || dt.getMonth() !== mo - 1 || dt.getDate() !== d) return { bad: true }
  if (y < 1900 || dt.getTime() > Date.now()) return { bad: true }
  return { value: `${y}-${String(mo).padStart(2, '0')}-${String(d).padStart(2, '0')}` }
}

router.put('/profile/:studentId', writeAuthMiddleware, (req, res) => {
  try {
    const student = ownStudent(req.params.studentId, req.userId)
    if (!student) return res.status(404).json({ error: '学生不存在或无权访问' })

    const body = req.body || {}
    const patch = {}

    if (Object.prototype.hasOwnProperty.call(body, 'gender')) {
      const v = body.gender
      if (v === null || v === '') {
        patch.gender = null
      } else if (v === 'M' || v === 'F') {
        patch.gender = v
      } else {
        return res.status(400).json({ error: '性别只能是 M 或 F' })
      }
    }

    if (Object.prototype.hasOwnProperty.call(body, 'birthDate')) {
      const r = checkBirthDate(body.birthDate)
      if (r.bad) return res.status(400).json({ error: '出生日期格式不正确（YYYY-MM-DD）' })
      patch.birth_date = r.value
    }

    for (const [key, max] of Object.entries(TEXT_LIMITS)) {
      if (!Object.prototype.hasOwnProperty.call(body, key)) continue
      const r = checkText(body[key], max)
      if (r.bad) return res.status(400).json({ error: `${key} 必须是不超过 ${max} 字的文本` })
      patch[key.replace(/[A-Z]/g, (m) => `_${m.toLowerCase()}`)] = r.value
    }

    for (const [key, col] of [['healthFlag', 'health_flag'], ['psychFlag', 'psych_flag']]) {
      if (!Object.prototype.hasOwnProperty.call(body, key)) continue
      const v = body[key]
      if (v === 1 || v === 0 || v === true || v === false) {
        patch[col] = v === true || v === 1 ? 1 : 0
      } else {
        return res.status(400).json({ error: `${key} 只能是 0 或 1` })
      }
    }

    const existing = db.prepare('SELECT * FROM student_profiles WHERE student_id = ?').get(student.id)
    const merged = {
      gender: existing?.gender ?? null,
      birth_date: existing?.birth_date ?? null,
      nickname: existing?.nickname ?? null,
      strengths: existing?.strengths ?? null,
      interests: existing?.interests ?? null,
      seat_note: existing?.seat_note ?? null,
      family_note: existing?.family_note ?? null,
      health_flag: Number(existing?.health_flag) ? 1 : 0,
      psych_flag: Number(existing?.psych_flag) ? 1 : 0,
      parent_contact: existing?.parent_contact ?? null,
      notes: existing?.notes ?? null,
      personality: existing?.personality ?? null,
      one_liner: existing?.one_liner ?? null,
      ...patch
    }

    const now = Date.now()
    db.prepare(`
      INSERT INTO student_profiles
        (id, student_id, gender, birth_date, nickname, strengths, interests, seat_note,
         family_note, health_flag, psych_flag, parent_contact, notes, personality, one_liner, updated_at)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
      ON CONFLICT(student_id) DO UPDATE SET
        gender = excluded.gender,
        birth_date = excluded.birth_date,
        nickname = excluded.nickname,
        strengths = excluded.strengths,
        interests = excluded.interests,
        seat_note = excluded.seat_note,
        family_note = excluded.family_note,
        health_flag = excluded.health_flag,
        psych_flag = excluded.psych_flag,
        parent_contact = excluded.parent_contact,
        notes = excluded.notes,
        personality = excluded.personality,
        one_liner = excluded.one_liner,
        updated_at = excluded.updated_at
    `).run(
      existing?.id || randomUUID(), student.id, merged.gender, merged.birth_date, merged.nickname,
      merged.strengths, merged.interests, merged.seat_note, merged.family_note,
      merged.health_flag, merged.psych_flag, merged.parent_contact, merged.notes,
      merged.personality, merged.one_liner, now
    )

    const saved = db.prepare('SELECT * FROM student_profiles WHERE student_id = ?').get(student.id)
    res.json({ success: true, profile: profileCamel(saved) })
  } catch (error) {
    console.error('[PROFILE] 档案保存失败:', error.message)
    res.status(500).json({ error: '档案保存失败' })
  }
})

// ---------------------------------------------------------------------------
// 3. GET /students/:studentId/timeline —— 统一时间线（SQL 层 UNION ALL + 分页）
// ---------------------------------------------------------------------------
function buildTimelineQuery(student, kinds, from, to, valence) {
  const branches = []
  const params = []

  const range = (col) => {
    let sql = ''
    if (from !== null) {
      sql += ` AND ${col} >= ?`
    }
    if (to !== null) {
      sql += ` AND ${col} <= ?`
    }
    return sql
  }
  const rangeParams = () => {
    const p = []
    if (from !== null) p.push(from)
    if (to !== null) p.push(to)
    return p
  }

  if (kinds.has('eval')) {
    branches.push(`
      SELECT er.id AS id, er.timestamp AS ts, 'eval' AS kind,
             er.reason AS title,
             printf('%+d %s', er.points, er.category) AS detail,
             CASE WHEN er.points > 0 THEN 1 WHEN er.points < 0 THEN -1 ELSE 0 END AS valence,
             dm.dimension AS dimension, er.points AS points, NULL AS pet_type
      FROM evaluation_records er
      LEFT JOIN dimension_mapping dm ON dm.category = er.category
      WHERE er.student_id = ?${range('er.timestamp')}
    `)
    params.push(student.id, ...rangeParams())
  }

  if (kinds.has('attend')) {
    branches.push(`
      SELECT a.id AS id,
             COALESCE(a.created_at, CAST(strftime('%s', a.date) AS INTEGER) * 1000) AS ts,
             'attend' AS kind,
             CASE a.status WHEN 'late' THEN '迟到' WHEN 'leave' THEN '请假'
                           WHEN 'absent' THEN '缺勤' ELSE a.status END AS title,
             COALESCE(a.note, '') AS detail,
             CASE WHEN a.status = 'absent' THEN -1 ELSE 0 END AS valence,
             NULL AS dimension, NULL AS points, NULL AS pet_type
      FROM attendance_records a
      WHERE a.student_id = ? AND a.status <> 'present'
        ${from !== null ? ' AND COALESCE(a.created_at, CAST(strftime(\'%s\', a.date) AS INTEGER) * 1000) >= ?' : ''}
        ${to !== null ? ' AND COALESCE(a.created_at, CAST(strftime(\'%s\', a.date) AS INTEGER) * 1000) <= ?' : ''}
    `)
    params.push(student.id, ...rangeParams())
  }

  if (kinds.has('comment')) {
    branches.push(`
      SELECT cm.id AS id, cm.created_at AS ts, 'comment' AS kind,
             '评语·' || cm.period AS title,
             substr(cm.content, 1, 80) AS detail,
             0 AS valence, NULL AS dimension, NULL AS points, NULL AS pet_type
      FROM comment_records cm
      WHERE cm.student_id = ?${range('cm.created_at')}
    `)
    params.push(student.id, ...rangeParams())
  }

  if (kinds.has('note')) {
    const like = `%${likeEscape(student.name)}%`
    branches.push(`
      SELECT n.id AS id,
             COALESCE(n.created_at, CAST(strftime('%s', n.date) AS INTEGER) * 1000) AS ts,
             'note' AS kind, n.type AS title, n.title AS detail,
             0 AS valence, NULL AS dimension, NULL AS points, NULL AS pet_type
      FROM class_notes n
      WHERE n.class_id = ?
        AND (n.title LIKE ? ESCAPE '\\' OR COALESCE(n.content, '') LIKE ? ESCAPE '\\')
        ${from !== null ? ' AND COALESCE(n.created_at, CAST(strftime(\'%s\', n.date) AS INTEGER) * 1000) >= ?' : ''}
        ${to !== null ? ' AND COALESCE(n.created_at, CAST(strftime(\'%s\', n.date) AS INTEGER) * 1000) <= ?' : ''}
    `)
    params.push(student.class_id, like, like, ...rangeParams())
  }

  if (kinds.has('badge')) {
    branches.push(`
      SELECT b.id AS id, b.earned_at AS ts, 'badge' AS kind,
             '获得毕业徽章' AS title, b.pet_type AS detail,
             1 AS valence, NULL AS dimension, NULL AS points, b.pet_type AS pet_type
      FROM badges b
      WHERE b.student_id = ?${range('b.earned_at')}
    `)
    params.push(student.id, ...rangeParams())
  }

  if (kinds.has('obs')) {
    branches.push(`
      SELECT o.id AS id, o.created_at AS ts, 'obs' AS kind,
             COALESCE(NULLIF(o.tag, ''), CASE o.dimension
               WHEN 'moral' THEN '品德' WHEN 'academic' THEN '学习'
               WHEN 'physical' THEN '身心' WHEN 'aesthetic' THEN '审美'
               WHEN 'labor' THEN '劳动' ELSE o.dimension END) AS title,
             substr(o.content, 1, 120) AS detail,
             o.valence AS valence, o.dimension AS dimension, NULL AS points, NULL AS pet_type
      FROM observations o
      WHERE o.student_id = ?${range('o.created_at')}
    `)
    params.push(student.id, ...rangeParams())
  }

  const union = branches.join('\nUNION ALL\n')
  let outerWhere = ' WHERE 1 = 1'
  const outerParams = []
  if (valence !== null) {
    outerWhere += ' AND valence = ?'
    outerParams.push(valence)
  }
  return { union, outerWhere, params: [...params, ...outerParams] }
}

router.get('/students/:studentId/timeline', authMiddleware, (req, res) => {
  try {
    const student = ownStudent(req.params.studentId, req.userId)
    if (!student) return res.status(404).json({ error: '学生不存在或无权访问' })

    const kindsRaw = String(req.query.kinds || '').trim()
    let kinds = new Set(TIMELINE_KINDS)
    if (kindsRaw) {
      const wanted = kindsRaw.split(',').map((s) => s.trim()).filter(Boolean)
      const valid = wanted.filter((k) => TIMELINE_KINDS.includes(k))
      if (valid.length) kinds = new Set(valid)
    }

    const from = parseRangeTs(req.query.from, false)
    const to = parseRangeTs(req.query.to, true)
    if (Number.isNaN(from) || Number.isNaN(to)) {
      return res.status(400).json({ error: '时间范围格式不正确' })
    }

    let valence = null
    if (req.query.valence !== undefined && String(req.query.valence).trim() !== '') {
      const v = Number(req.query.valence)
      if (![1, 0, -1].includes(v)) return res.status(400).json({ error: 'valence 只能是 1、0 或 -1' })
      valence = v
    }

    const page = clampInt(req.query.page, 1, 1, 100000)
    const pageSize = clampInt(req.query.pageSize, 30, 1, 100)
    const offset = (page - 1) * pageSize

    const { union, outerWhere, params } = buildTimelineQuery(student, kinds, from, to, valence)

    const total = db.prepare(`SELECT COUNT(*) AS c FROM (${union})${outerWhere}`).get(...params)?.c || 0
    const rows = db.prepare(
      `SELECT * FROM (${union})${outerWhere} ORDER BY ts DESC, id DESC LIMIT ? OFFSET ?`
    ).all(...params, pageSize, offset)

    const items = rows.map((r) => ({
      id: r.id,
      ts: r.ts ?? null,
      kind: r.kind,
      icon: TIMELINE_ICONS[r.kind] || 'dot',
      title: truncate(r.title, 80),
      detail: r.kind === 'badge' ? truncate(petName(r.pet_type), 120) : truncate(r.detail, 120),
      valence: Number(r.valence) || 0,
      dimension: r.dimension ?? null
    }))

    res.json({
      items,
      total,
      page,
      pageSize,
      hasMore: page * pageSize < total
    })
  } catch (error) {
    console.error('[PROFILE] 时间线读取失败:', error.message)
    res.status(500).json({ error: '时间线加载失败' })
  }
})

// ---------------------------------------------------------------------------
// 4/5. 观察速记：新增 + 分页列表
// ---------------------------------------------------------------------------
const VALENCES = [1, 0, -1]
const OBS_SOURCES = ['teacher', 'screen', 'suggestion']

function obsCamel(row) {
  return {
    id: row.id,
    studentId: row.student_id,
    classId: row.class_id,
    dimension: row.dimension,
    tag: row.tag ?? null,
    content: row.content,
    valence: Number(row.valence) || 0,
    source: row.source || 'teacher',
    createdAt: row.created_at ?? null
  }
}

router.post('/students/:studentId/observations', writeAuthMiddleware, (req, res) => {
  try {
    const student = ownStudent(req.params.studentId, req.userId)
    if (!student) return res.status(404).json({ error: '学生不存在或无权访问' })

    const body = req.body || {}
    const dimension = typeof body.dimension === 'string' ? body.dimension.trim() : ''
    if (!DIMS.includes(dimension)) return res.status(400).json({ error: '维度必须是品德/学业/身心/审美/劳动之一' })

    if (typeof body.content !== 'string') return res.status(400).json({ error: '观察内容不能为空' })
    const content = body.content.trim()
    if (!content) return res.status(400).json({ error: '观察内容不能为空' })
    if (content.length > 200) return res.status(400).json({ error: '观察内容最多 200 字' })

    const valence = body.valence === undefined || body.valence === null ? 0 : Number(body.valence)
    if (!VALENCES.includes(valence)) return res.status(400).json({ error: 'valence 只能是 1、0 或 -1' })

    let source = 'teacher'
    if (body.source !== undefined && body.source !== null && body.source !== '') {
      if (typeof body.source !== 'string' || !OBS_SOURCES.includes(body.source.trim())) {
        return res.status(400).json({ error: 'source 只能是 teacher 或 screen' })
      }
      source = body.source.trim()
    }

    let tag = null
    if (body.tag !== undefined && body.tag !== null && body.tag !== '') {
      if (typeof body.tag !== 'string') return res.status(400).json({ error: '标签格式不正确' })
      tag = truncate(body.tag.trim(), 30) || null
    }

    const id = randomUUID()
    const now = Date.now()
    db.prepare(`
      INSERT INTO observations (id, student_id, class_id, dimension, tag, content, valence, source, created_at)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
    `).run(id, student.id, student.class_id, dimension, tag, content, valence, source, now)

    const row = db.prepare('SELECT * FROM observations WHERE id = ?').get(id)
    const observation = obsCamel(row)
    broadcast('observation_added', { classId: student.class_id, studentId: student.id, observation })
    res.json({ success: true, observation })
  } catch (error) {
    console.error('[PROFILE] 观察保存失败:', error.message)
    res.status(500).json({ error: '观察保存失败' })
  }
})

router.get('/students/:studentId/observations', authMiddleware, (req, res) => {
  try {
    const student = ownStudent(req.params.studentId, req.userId)
    if (!student) return res.status(404).json({ error: '学生不存在或无权访问' })

    const page = clampInt(req.query.page, 1, 1, 100000)
    const pageSize = clampInt(req.query.pageSize, 20, 1, 100)
    const offset = (page - 1) * pageSize

    const total = db.prepare('SELECT COUNT(*) AS c FROM observations WHERE student_id = ?')
      .get(student.id)?.c || 0
    const rows = db.prepare(`
      SELECT * FROM observations WHERE student_id = ?
      ORDER BY created_at DESC, id DESC LIMIT ? OFFSET ?
    `).all(student.id, pageSize, offset)

    res.json({
      items: rows.map(obsCamel),
      total,
      page,
      pageSize,
      hasMore: page * pageSize < total
    })
  } catch (error) {
    console.error('[PROFILE] 观察列表读取失败:', error.message)
    res.status(500).json({ error: '观察列表加载失败' })
  }
})

// ---------------------------------------------------------------------------
// 6. DELETE /observations/:id
// ---------------------------------------------------------------------------
router.delete('/observations/:id', writeAuthMiddleware, (req, res) => {
  try {
    const row = db.prepare(`
      SELECT o.* FROM observations o
      JOIN classes c ON c.id = o.class_id
      WHERE o.id = ? AND c.user_id = ?
    `).get(req.params.id, req.userId)
    if (!row) return res.status(404).json({ error: '观察记录不存在或无权访问' })

    db.prepare('DELETE FROM observations WHERE id = ?').run(row.id)
    broadcast('observation_removed', { classId: row.class_id, studentId: row.student_id, id: row.id })
    res.json({ success: true })
  } catch (error) {
    console.error('[PROFILE] 观察删除失败:', error.message)
    res.status(500).json({ error: '观察删除失败' })
  }
})

// ---------------------------------------------------------------------------
// 7. GET /students/:studentId/dimensions —— 五维雷达
// ---------------------------------------------------------------------------
router.get('/students/:studentId/dimensions', authMiddleware, (req, res) => {
  try {
    const student = ownStudent(req.params.studentId, req.userId)
    if (!student) return res.status(404).json({ error: '学生不存在或无权访问' })

    const days = clampInt(req.query.days, 90, 1, 365)
    const { dimensions, mapping } = computeDimensions(student.id, student.class_id, days)
    res.json({
      days,
      dimensions,
      mapping: mapping.map((m) => ({ category: m.category, dimension: m.dimension }))
    })
  } catch (error) {
    console.error('[PROFILE] 五维统计失败:', error.message)
    res.status(500).json({ error: '五维统计失败' })
  }
})

// ---------------------------------------------------------------------------
// 8/9. 维度映射表
// ---------------------------------------------------------------------------
router.get('/dimensions/mapping', authMiddleware, (req, res) => {
  try {
    const mapping = db.prepare(
      'SELECT category, dimension, weight FROM dimension_mapping ORDER BY category'
    ).all().map((r) => ({ category: r.category, dimension: r.dimension, weight: r.weight ?? 1 }))
    res.json({ mapping })
  } catch (error) {
    console.error('[PROFILE] 映射读取失败:', error.message)
    res.status(500).json({ error: '维度映射加载失败' })
  }
})

router.put('/dimensions/mapping', writeAuthMiddleware, (req, res) => {
  try {
    const body = req.body || {}
    if (!Array.isArray(body.mapping)) return res.status(400).json({ error: 'mapping 必须是数组' })
    if (body.mapping.length === 0) return res.status(400).json({ error: 'mapping 不能为空' })
    if (body.mapping.length > 100) return res.status(400).json({ error: 'mapping 条目过多' })

    const rows = []
    const seen = new Set()
    for (const item of body.mapping) {
      if (!item || typeof item !== 'object') return res.status(400).json({ error: '映射项格式不正确' })
      const category = typeof item.category === 'string' ? item.category.trim() : ''
      if (!category) return res.status(400).json({ error: '映射项缺少 category' })
      if (category.length > 20) return res.status(400).json({ error: 'category 最多 20 字' })
      if (!DIMS.includes(item.dimension)) {
        return res.status(400).json({ error: 'dimension 必须是品德/学业/身心/审美/劳动之一' })
      }
      let weight = 1
      if (item.weight !== undefined && item.weight !== null && item.weight !== '') {
        weight = Number(item.weight)
        if (!Number.isInteger(weight) || weight < 1 || weight > 10) {
          return res.status(400).json({ error: 'weight 必须是 1-10 的整数' })
        }
      }
      if (seen.has(category)) return res.status(400).json({ error: `category 重复：${category}` })
      seen.add(category)
      rows.push({ category, dimension: item.dimension, weight })
    }

    const upsert = db.transaction((list) => {
      const stmt = db.prepare(`
        INSERT INTO dimension_mapping (category, dimension, weight) VALUES (?, ?, ?)
        ON CONFLICT(category) DO UPDATE SET dimension = excluded.dimension, weight = excluded.weight
      `)
      for (const r of list) stmt.run(r.category, r.dimension, r.weight)
    })
    upsert(rows)

    const mapping = db.prepare(
      'SELECT category, dimension, weight FROM dimension_mapping ORDER BY category'
    ).all().map((r) => ({ category: r.category, dimension: r.dimension, weight: r.weight ?? 1 }))
    res.json({ success: true, mapping })
  } catch (error) {
    console.error('[PROFILE] 映射保存失败:', error.message)
    res.status(500).json({ error: '维度映射保存失败' })
  }
})

// ---------------------------------------------------------------------------
// 10. GET /warnings/class/:classId —— 关注预警（一次聚合，不按学生查库）
// ---------------------------------------------------------------------------
router.get('/warnings/class/:classId', authMiddleware, (req, res) => {
  try {
    const cls = ownClass(req.params.classId, req.userId)
    if (!cls) return res.status(404).json({ error: '班级不存在或无权访问' })

    const now = Date.now()
    const d7 = now - 7 * DAY
    const d14 = now - 14 * DAY
    const d21 = now - 21 * DAY
    const d30 = now - 30 * DAY

    const students = db.prepare(`
      SELECT id, name FROM students WHERE class_id = ? AND COALESCE(is_demo, 0) = 0
    `).all(cls.id)

    const attAgg = db.prepare(`
      SELECT student_id,
             SUM(CASE WHEN status = 'absent' AND date >= ? THEN 1 ELSE 0 END) AS absent7,
             SUM(CASE WHEN status = 'late' AND date >= ? THEN 1 ELSE 0 END) AS late30,
             COUNT(*) AS cnt
      FROM attendance_records WHERE class_id = ? GROUP BY student_id
    `).all(localDateStr(d7), localDateStr(d30), cls.id)
    const attMap = new Map(attAgg.map((r) => [r.student_id, r]))

    const evalAgg = db.prepare(`
      SELECT student_id,
             MAX(timestamp) AS last_ts,
             SUM(CASE WHEN timestamp >= ? THEN points ELSE 0 END) AS w0,
             SUM(CASE WHEN timestamp >= ? AND timestamp < ? THEN points ELSE 0 END) AS w1,
             SUM(CASE WHEN timestamp >= ? AND timestamp < ? THEN points ELSE 0 END) AS w2
      FROM evaluation_records WHERE class_id = ? GROUP BY student_id
    `).all(d7, d14, d7, d21, d14, cls.id)
    const evalMap = new Map(evalAgg.map((r) => [r.student_id, r]))

    // 近 30 天各维记录数（评价映射 + 观察）
    const dimAgg = db.prepare(`
      SELECT sid, dim, COUNT(*) AS cnt FROM (
        SELECT er.student_id AS sid, dm.dimension AS dim
        FROM evaluation_records er
        JOIN dimension_mapping dm ON dm.category = er.category
        WHERE er.class_id = ? AND er.timestamp >= ?
        UNION ALL
        SELECT o.student_id AS sid, o.dimension AS dim
        FROM observations o
        WHERE o.class_id = ? AND o.created_at >= ?
      ) GROUP BY sid, dim
    `).all(cls.id, d30, cls.id, d30)
    const dimMap = new Map()
    for (const r of dimAgg) {
      if (!dimMap.has(r.sid)) dimMap.set(r.sid, new Map())
      dimMap.get(r.sid).set(r.dim, r.cnt)
    }

    const warnings = []
    for (const s of students) {
      const att = attMap.get(s.id) || {}
      const ev = evalMap.get(s.id) || {}

      // absent_3d：近 7 天缺勤 ≥3 → high
      if ((att.absent7 || 0) >= 3) {
        warnings.push({
          studentId: s.id,
          name: s.name,
          code: 'absent_3d',
          level: 'high',
          message: `近 7 天缺勤 ${att.absent7} 次，建议尽快与家长沟通`,
          evidence: `近 7 天缺勤 ${att.absent7} 次`
        })
      }

      // late_month：近 30 天迟到 ≥3 → mid
      if ((att.late30 || 0) >= 3) {
        warnings.push({
          studentId: s.id,
          name: s.name,
          code: 'late_month',
          level: 'mid',
          message: `近 30 天迟到 ${att.late30} 次，可以尝试一起制定到校小目标`,
          evidence: `近 30 天迟到 ${att.late30} 次`
        })
      }

      // points_down_3w：连续 3 周周积分严格递减 → mid
      if (ev.last_ts && (ev.w2 || 0) > (ev.w1 || 0) && (ev.w1 || 0) > (ev.w0 || 0)) {
        warnings.push({
          studentId: s.id,
          name: s.name,
          code: 'points_down_3w',
          level: 'mid',
          message: `周积分连续三周下降（${ev.w2}→${ev.w1}→${ev.w0}），可以尝试单独聊一聊`,
          evidence: `三周周积分 ${ev.w2} / ${ev.w1} / ${ev.w0}`
        })
      }

      // unseen_2w：近 14 天无评价记录 → mid
      if (!ev.last_ts || ev.last_ts < d14) {
        const days = ev.last_ts ? Math.floor((now - ev.last_ts) / DAY) : null
        warnings.push({
          studentId: s.id,
          name: s.name,
          code: 'unseen_2w',
          level: 'mid',
          message: '近 14 天没有评价记录，建议补一次具体肯定',
          evidence: days === null ? '从未有评价记录' : `最后一条评价在 ${days} 天前`
        })
      }

      // dimension_missing：近 30 天某维度记录 <2 → mid（列出缺失维度）
      // 降噪：如果这个维度在全班普遍都没记录（班级层面采集缺口），不算个人问题
      const counts = dimMap.get(s.id) || new Map()
      const missing = DIMS.filter((d) => {
        if ((counts.get(d) || 0) >= 2) return false
        const covered = students.filter((st) => ((dimMap.get(st.id) || new Map()).get(d) || 0) >= 2).length
        return students.length > 0 && covered / students.length >= 0.3
      })
      if (missing.length) {
        const detail = missing.map((d) => `${DIM_NAMES[d]}（${counts.get(d) || 0} 条）`).join('、')
        warnings.push({
          studentId: s.id,
          name: s.name,
          code: 'dimension_missing',
          level: 'mid',
          message: `${missing.map((d) => DIM_NAMES[d]).join('、')}维度近 30 天记录不足，建议补充一次观察`,
          evidence: `近 30 天记录不足的维度：${detail}`
        })
      }
    }

    warnings.sort((a, b) => {
      const rank = (x) => (x === 'high' ? 0 : 1)
      return rank(a.level) - rank(b.level) || a.name.localeCompare(b.name, 'zh')
    })

    // 只把最需要处理的给到老师：high 优先，最多 12 条
    res.json({ warnings: warnings.slice(0, 12), total: warnings.length })
  } catch (error) {
    console.error('[PROFILE] 预警计算失败:', error.message)
    res.status(500).json({ error: '关注预警计算失败' })
  }
})

// ---------------------------------------------------------------------------
// 11. AI 画像（默认不联网）+ 建议（纯规则）
// ---------------------------------------------------------------------------
const AI_TIMEOUT = 15000
const AI_SYSTEM_PROMPT = [
  '你是小学班主任的写作助手，只负责把系统已记录的事实整理成画像。',
  '硬性规则：',
  '1) 只能引用用户给出的事实，不得推测学生的性格、家庭情况、健康状况；',
  '2) 禁止与其他学生比较，禁止排名、贴标签；',
  '3) 描述弱项时统一使用"可以尝试"的措辞；',
  '4) 每一句话末尾都必须用 [n] 标注所引用事实的编号；',
  '5) 不编造不存在的事实，不输出与事实无关的内容；',
  '6) 不使用"积极""出色""优秀"等总结性评价词和程度副词夸张，只陈述记录里的事实（如"有 3 条课堂发言记录"），评价性措辞留给老师自己写；',
  '7) 可以引用老师填写的性格/点评，但不得据此推测其它性格或家庭情况。'
].join('\n')

function aiConfigured() {
  // 环境变量或后台「系统设置 → AI」里配置都算可用
  return resolveAIConfig().configured
}

// 收集事实（供本地画像与远端 prompt 共用；绝不包含家庭/健康/心理/生日等敏感字段）
// 注意：personality / one_liner 是老师手填内容，只作为"引用素材"，不得据此推测其它性格
export function collectFacts(student, profile) {
  const now = Date.now()
  const d30 = now - 30 * DAY
  const facts = []
  const push = (text) => {
    facts.push({ n: facts.length + 1, text })
    return facts.length
  }

  const evalAgg = db.prepare(`
    SELECT COUNT(*) AS cnt, COALESCE(SUM(points), 0) AS pts
    FROM evaluation_records WHERE student_id = ? AND timestamp >= ?
  `).get(student.id, d30)
  const obsCnt = db.prepare(
    'SELECT COUNT(*) AS c FROM observations WHERE student_id = ? AND created_at >= ?'
  ).get(student.id, d30)?.c || 0

  const n1 = push(`近 30 天有 ${evalAgg.cnt || 0} 条评价记录，累计积分 ${evalAgg.pts || 0} 分；另有观察记录 ${obsCnt} 条`)

  const dimInfo = computeDimensions(student.id, student.class_id, 30)
  const dimsWithData = DIMS.filter((d) => dimInfo.dimensions[d].count > 0)
  const n2 = push(
    dimsWithData.length
      ? `五维记录分布：${dimsWithData.map((d) => `${DIM_NAMES[d]} ${dimInfo.dimensions[d].count} 条`).join('、')}`
      : '五维记录分布：五个维度近 30 天均无记录'
  )

  const strong = dimsWithData
    .filter((d) => dimInfo.dimensions[d].count >= 2)
    .sort((a, b) => dimInfo.dimensions[b].count - dimInfo.dimensions[a].count)
    .slice(0, 2)
  const weak = weakDimsOf(dimInfo.dimensions)
  const strongNames = strong.map((d) => DIM_NAMES[d]).join('、')
  const weakNames = weak.map((d) => DIM_NAMES[d]).join('、')
  const n3 = push(
    strong.length
      ? `记录相对较多的是${strongNames}；记录较少、可以尝试补充的是${weakNames || '无'}`
      : `目前${weakNames || '各维度'}的记录都还不足 2 条，可以先各安排一次小任务`
  )

  let n4 = null
  const interests = String(profile?.interests || '').trim()
  const strengths = String(profile?.strengths || '').trim()
  if (interests || strengths) {
    n4 = push(
      `档案记录：${interests ? `兴趣「${truncate(interests, 30)}」` : ''}` +
      `${interests && strengths ? '，' : ''}${strengths ? `优势「${truncate(strengths, 30)}」` : ''}`
    )
  }

  // 老师手填的性格特点 / 一句话点评：有值才进事实清单，AI 只能引用、不能扩展推断
  const personalityText = String(profile?.personality || '').trim()
  const nPersonality = personalityText
    ? push(`性格特点（老师填写）：${truncate(personalityText, 120)}`)
    : null
  const oneLinerText = String(profile?.one_liner || '').trim()
  const nOneLiner = oneLinerText
    ? push(`老师一句话点评：${truncate(oneLinerText, 60)}`)
    : null

  const lastEval = db.prepare(`
    SELECT reason, points, category FROM evaluation_records
    WHERE student_id = ? ORDER BY timestamp DESC LIMIT 1
  `).get(student.id)
  const nLastEval = lastEval
    ? push(`最近一条评价：「${truncate(lastEval.reason, 30)}」（${lastEval.points > 0 ? '+' : ''}${lastEval.points} 分，${lastEval.category}）`)
    : null

  const lastObs = db.prepare(`
    SELECT tag, content, valence, dimension FROM observations
    WHERE student_id = ? ORDER BY created_at DESC LIMIT 1
  `).get(student.id)
  const nLastObs = lastObs
    ? push(
      `最近一条观察${lastObs.valence < 0 ? '（需关注）' : lastObs.valence > 0 ? '（积极）' : ''}：` +
      `「${truncate(lastObs.content, 40)}」，维度：${DIM_NAMES[lastObs.dimension] || lastObs.dimension}`
    )
    : null

  return { facts, n1, n2, n3, n4, nPersonality, nOneLiner, nLastEval, nLastObs, dimInfo, dimsWithData, strong, weak, strongNames, weakNames, evalAgg, obsCnt, lastEval, lastObs, personalityText, oneLinerText }
}

function capLength(text, min = 120, max = 200) {
  let out = String(text || '').trim()
  const filler = [
    '以上内容全部来自系统留痕，可以作为本周沟通的起点[1]。',
    '建议每周固定记录一次具体行为，避免只写"表现良好"[1]。',
    '如果需要更细的观察，可以从一次课堂任务开始[1]。'
  ]
  for (const f of filler) {
    if (out.length >= min) break
    out += f
  }
  if (out.length > max) {
    const cut = out.slice(0, max)
    const idx = Math.max(cut.lastIndexOf('。'), cut.lastIndexOf('！'), cut.lastIndexOf('；'))
    out = idx >= min ? cut.slice(0, idx + 1) : cut
  }
  return out
}

// 本地画像：事实引用式，120-200 字
function buildLocalProfile(ctx) {
  const { evalAgg, obsCnt, dimsWithData, n1, n2, n3, n4, nLastObs, nLastEval, strongNames, weakNames } = ctx
  const sentences = []
  sentences.push(`近 30 天该生有 ${evalAgg.cnt || 0} 条评价记录、累计 ${evalAgg.pts || 0} 分，另有观察 ${obsCnt} 条[${n1}]。`)
  sentences.push(
    dimsWithData.length
      ? `五维记录中${dimsWithData.map((d) => `${DIM_NAMES[d]} ${ctx.dimInfo.dimensions[d].count} 条`).join('、')}[${n2}]。`
      : `五维记录目前都还没有留痕[${n2}]。`
  )
  sentences.push(
    strongNames
      ? `记录相对较多的是${strongNames}${weakNames
        ? `，${weakNames}可以用"可以尝试"的方式安排一次小任务`
        : '，各维度分布比较均衡'}[${n3}]。`
      : `目前${weakNames || '各维度'}的记录都还不足 2 条，可以尝试各安排一次小任务[${n3}]。`
  )
  if (n4) {
    sentences.push(`档案中记录的${ctx.profileInterestsText}，可以尝试放进日常活动里[${n4}]。`)
  }
  if (nLastEval) {
    sentences.push(`最近一条评价为「${truncate(ctx.lastEval.reason, 24)}」[${nLastEval}]。`)
  }
  if (nLastObs) {
    sentences.push(`最近一条观察是「${truncate(ctx.lastObs.content, 36)}」，可作为后续跟进依据[${nLastObs}]。`)
  }
  // 老师手填的性格/点评：只做引用，不外推
  if (ctx.nPersonality) {
    sentences.push(`老师记录的性格特点是「${truncate(ctx.personalityText, 24)}」[${ctx.nPersonality}]。`)
  }
  if (ctx.nOneLiner) {
    sentences.push(`老师的一句话点评是「${truncate(ctx.oneLinerText, 24)}」[${ctx.nOneLiner}]。`)
  }
  sentences.push(`整体看该生状态平稳，建议继续保持每周一次的具体记录[${n1}]。`)
  return capLength(sentences.join(''))
}

function profileInterestsText(profile) {
  const parts = []
  const interests = String(profile?.interests || '').trim()
  const strengths = String(profile?.strengths || '').trim()
  if (interests) parts.push(`兴趣「${truncate(interests, 20)}」`)
  if (strengths) parts.push(`优势「${truncate(strengths, 20)}」`)
  return parts.join('与')
}

async function callRemoteAI(ctx, student) {
  const conf = resolveAIConfig()
  const name = String(student.name || '')
  const anonymize = (s) => (name ? String(s).split(name).join('S01') : String(s))
  const factLines = ctx.facts.map((f) => `[${f.n}] ${anonymize(f.text)}`).join('\n')

  const result = await chatCompletion({
    cfg: conf,
    temperature: 0.4,
    maxTokens: 1600,
    system: AI_SYSTEM_PROMPT,
    user: `学生编号：S01\n\n可用事实：\n${factLines}\n\n请基于以上事实写一段 120-200 字的学生画像。
要求：
1) 每句话末尾用真实编号标注引用，例如 [1] 或 [2]，不要写 [n]；
2) 可以引用老师填写的性格/点评（事实里标注了"老师填写"的条目），但不得据此推测其它性格、家庭、健康；
3) 不与其他同学比较、不排名；
4) 描述弱项时用"可以尝试"的措辞。`
  })

  if (!result.ok) {
    const err = new Error(result.error || 'AI 调用失败')
    err.aiReason = result.reason
    throw err
  }

  // 把脱敏编号映射回真名；顺手清理模型偶尔写出的字面量 [n]
  let text = String(result.content || '')
  text = text.replace(/\[n\]/gi, '')
  if (name) text = text.split('S01').join(name)

  return {
    content: capLength(text.trim(), 120, 600),
    model: result.model,
    notice: result.notice || null,
    fallbackFrom: result.fallbackFrom || null,
    facts: ctx.facts
  }
}

router.post('/students/:studentId/ai/profile', writeAuthMiddleware, async (req, res) => {
  try {
    const student = ownStudent(req.params.studentId, req.userId)
    if (!student) return res.status(404).json({ error: '学生不存在或无权访问' })

    const profile = db.prepare('SELECT * FROM student_profiles WHERE student_id = ?').get(student.id)
    const ctx = collectFacts(student, profile)
    ctx.profileInterestsText = profileInterestsText(profile)

    const configured = aiConfigured()
    if (!configured) {
      const content = buildLocalProfile(ctx)
      return res.json({ content, facts: ctx.facts, model: 'local', configured: false })
    }

    try {
      const remote = await callRemoteAI(ctx, student)
      return res.json({ content: remote.content, facts: ctx.facts, model: remote.model, configured: true })
    } catch (aiError) {
      console.warn('[PROFILE] AI 调用失败，回退本地画像:', aiError.message)
      const content = buildLocalProfile(ctx)
      return res.json({
        content,
        facts: ctx.facts,
        model: 'local',
        configured: true,
        fallback: true
      })
    }
  } catch (error) {
    console.error('[PROFILE] AI 画像生成失败:', error.message)
    res.status(500).json({ error: '画像生成失败' })
  }
})

router.post('/students/:studentId/ai/confirm', writeAuthMiddleware, (req, res) => {
  try {
    const student = ownStudent(req.params.studentId, req.userId)
    if (!student) return res.status(404).json({ error: '学生不存在或无权访问' })

    const body = req.body || {}
    if (typeof body.content !== 'string' || !body.content.trim()) {
      return res.status(400).json({ error: '画像内容不能为空' })
    }
    const content = body.content.trim()
    if (content.length > 5000) return res.status(400).json({ error: '画像内容过长' })

    let factsJson = null
    if (body.facts !== undefined && body.facts !== null) {
      try {
        factsJson = truncate(JSON.stringify(body.facts), 20000)
      } catch {
        return res.status(400).json({ error: 'facts 格式不正确' })
      }
    }
    const model = typeof body.model === 'string' ? truncate(body.model.trim(), 60) : 'local'

    const id = randomUUID()
    db.prepare(`
      INSERT INTO ai_reports (id, student_id, class_id, kind, content, facts_json, model, created_at)
      VALUES (?, ?, ?, 'profile', ?, ?, ?, ?)
    `).run(id, student.id, student.class_id, content, factsJson, model, Date.now())

    res.json({ success: true, id })
  } catch (error) {
    console.error('[PROFILE] 画像留痕失败:', error.message)
    res.status(500).json({ error: '画像保存失败' })
  }
})

const DIM_ACTIONS = {
  moral: '安排一次「帮助同桌」的小任务，当天口头肯定一次并记录',
  academic: '在课堂上给孩子一次能答对的问题，随后记录一条评价',
  physical: '大课间邀请孩子带一次热身，完成后记录一条观察',
  aesthetic: '在美术或音乐课留一个小展示机会，拍照留痕',
  labor: '分配一项固定值日（如整理讲台），连续一周记录'
}

function buildSuggestions(student, profile, dimInfo) {
  const suggestions = []
  const usedDims = new Set()
  const interests = String(profile?.interests || '').trim()
  const strengths = String(profile?.strengths || '').trim()
  const basis = interests
    ? `结合档案兴趣「${truncate(interests, 20)}」，`
    : strengths
      ? `结合档案优势「${truncate(strengths, 20)}」，`
      : ''

  const weak = weakDimsOf(dimInfo.dimensions)
  for (const dim of weak.slice(0, 2)) {
    const st = dimInfo.dimensions[dim]
    suggestions.push({
      id: `sug_${student.id}_${dim}`,
      title: `${DIM_NAMES[dim]}维度：先留一条具体记录`,
      action: `${basis}${DIM_ACTIONS[dim]}`,
      dimension: dim,
      evidence: st.count > 0
        ? `近 30 天该维度仅 ${st.count} 条记录（不足 2 条）`
        : '近 30 天该维度没有任何记录'
    })
    usedDims.add(dim)
  }

  // 近期需关注观察 → 跟进建议
  const attention = db.prepare(`
    SELECT dimension, content FROM observations
    WHERE student_id = ? AND valence = -1 AND created_at >= ?
    ORDER BY created_at DESC LIMIT 1
  `).get(student.id, Date.now() - 30 * DAY)
  if (attention && !usedDims.has(attention.dimension)) {
    suggestions.push({
      id: `sug_${student.id}_${attention.dimension}`,
      title: `${DIM_NAMES[attention.dimension] || '近期'}：跟进一次需要关注的观察`,
      action: `围绕「${truncate(attention.content, 40)}」设计一次具体任务，一周后回看变化`,
      dimension: attention.dimension,
      evidence: `近 30 天有一条需关注观察：${truncate(attention.content, 30)}`
    })
    usedDims.add(attention.dimension)
  }

  // 不足 2 条时用记录最少的维度补齐（弱项优先），保证至少 2 条
  while (suggestions.length < 2) {
    const pool = DIMS
      .filter((d) => !usedDims.has(d))
      .sort((a, b) => dimInfo.dimensions[a].count - dimInfo.dimensions[b].count)
    const dim = pool[0]
    if (!dim) break
    suggestions.push({
      id: `sug_${student.id}_${dim}`,
      title: `${DIM_NAMES[dim]}维度：每周一次稳定留痕`,
      action: `${basis}${DIM_ACTIONS[dim]}`,
      dimension: dim,
      evidence: `近 30 天该维度 ${dimInfo.dimensions[dim].count} 条记录`
    })
    usedDims.add(dim)
  }

  return suggestions.slice(0, 3)
}

router.post('/students/:studentId/ai/suggestions', writeAuthMiddleware, (req, res) => {
  try {
    const student = ownStudent(req.params.studentId, req.userId)
    if (!student) return res.status(404).json({ error: '学生不存在或无权访问' })

    const profile = db.prepare('SELECT * FROM student_profiles WHERE student_id = ?').get(student.id)
    const dimInfo = computeDimensions(student.id, student.class_id, 30)
    res.json({ suggestions: buildSuggestions(student, profile, dimInfo) })
  } catch (error) {
    console.error('[PROFILE] 建议生成失败:', error.message)
    res.status(500).json({ error: '建议生成失败' })
  }
})

// 建议 id 形如 sug_<studentId>_<dimension>（稳定 hash），解析出学生与维度
function parseSuggestionId(id) {
  const raw = String(id || '')
  if (!raw.startsWith('sug_')) return null
  const rest = raw.slice(4)
  for (const dim of DIMS) {
    if (rest.endsWith(`_${dim}`)) {
      const studentId = rest.slice(0, -(dim.length + 1))
      if (studentId) return { studentId, dimension: dim }
    }
  }
  return null
}

router.post('/ai/suggestions/:id/accept', writeAuthMiddleware, (req, res) => {
  try {
    const parsed = parseSuggestionId(req.params.id)
    if (!parsed) return res.status(400).json({ error: '建议标识不正确' })

    const student = ownStudent(parsed.studentId, req.userId)
    if (!student) return res.status(404).json({ error: '学生不存在或无权访问' })

    const body = req.body || {}
    // 维度以建议 ID 为准（防止前端传错把跟进记到别的维度），body 仅在 ID 解析不出时兜底
    const dimension = parsed.dimension && DIMS.includes(parsed.dimension)
      ? parsed.dimension
      : (DIMS.includes(body.dimension) ? body.dimension : '')
    if (!DIMS.includes(dimension)) {
      return res.status(400).json({ error: '维度必须是品德/学业/身心/审美/劳动之一' })
    }
    // 兼容前端只传空 body 的采纳：用维度兜底文案，不让老师因为少个字段就采纳失败
    const rawContent = typeof body.content === 'string' && body.content.trim()
      ? body.content.trim()
      : `跟进：在${DIM_NAMES[dimension]}方面安排一次具体记录`
    const content = rawContent
    if (content.length > 200) return res.status(400).json({ error: '建议内容最多 200 字' })

    const tag = typeof body.dimensionName === 'string' && body.dimensionName.trim()
      ? truncate(body.dimensionName.trim(), 30)
      : DIM_NAMES[dimension]

    const id = randomUUID()
    const now = Date.now()
    db.prepare(`
      INSERT INTO observations (id, student_id, class_id, dimension, tag, content, valence, source, created_at)
      VALUES (?, ?, ?, ?, ?, ?, 0, 'suggestion', ?)
    `).run(id, student.id, student.class_id, dimension, tag, content, now)

    const row = db.prepare('SELECT * FROM observations WHERE id = ?').get(id)
    const observation = obsCamel(row)
    broadcast('observation_added', { classId: student.class_id, studentId: student.id, observation })
    res.json({ success: true, observation })
  } catch (error) {
    console.error('[PROFILE] 采纳建议失败:', error.message)
    res.status(500).json({ error: '采纳建议失败' })
  }
})

router.post('/ai/suggestions/:id/dismiss', writeAuthMiddleware, (req, res) => {
  try {
    const parsed = parseSuggestionId(req.params.id)
    if (!parsed) return res.status(400).json({ error: '建议标识不正确' })

    const student = ownStudent(parsed.studentId, req.userId)
    if (!student) return res.status(404).json({ error: '学生不存在或无权访问' })

    // 规则建议不落库，忽略即无状态变更（幂等）
    res.json({ success: true })
  } catch (error) {
    console.error('[PROFILE] 忽略建议失败:', error.message)
    res.status(500).json({ error: '忽略建议失败' })
  }
})

export default router
