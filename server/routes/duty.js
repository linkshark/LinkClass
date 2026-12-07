import { Router } from 'express'
import { randomUUID } from 'node:crypto'
import { db } from '../db.js'
import { authMiddleware, writeAuthMiddleware } from '../middleware/auth.js'

// 值日（Duty）域：按小组轮换。
// 当前组序号 = floor((now - startDate) / (rotateDays * 1天)) % groups.length
const router = Router()
const DAY = 24 * 60 * 60 * 1000
const MAX_DUTY_LEN = 30
const MAX_ROTATE_DAYS = 365
const MAX_GROUPS = 20

function ownClass(classId, userId) {
  return db.prepare('SELECT * FROM classes WHERE id = ? AND user_id = ?').get(classId, userId)
}

function startOfDay(ts) {
  const d = new Date(ts)
  d.setHours(0, 0, 0, 0)
  return d.getTime()
}

// startDate 兼容：毫秒数 / 'YYYY-MM-DD' / 任何 Date.parse 能识别的字符串
function normalizeStartDate(v) {
  if (v === undefined || v === null || v === '') return startOfDay(Date.now())
  if (typeof v === 'number' && Number.isFinite(v)) return startOfDay(v)
  if (typeof v === 'string') {
    const s = v.trim()
    const m = /^(\d{4})-(\d{1,2})-(\d{1,2})/.exec(s)
    if (m) {
      const d = new Date(Number(m[1]), Number(m[2]) - 1, Number(m[3]))
      if (!Number.isNaN(d.getTime())) return d.getTime()
    }
    const t = Date.parse(s)
    if (Number.isFinite(t)) return startOfDay(t)
  }
  return null
}

function parseGroupsJson(raw) {
  if (!raw) return []
  try {
    const v = JSON.parse(raw)
    if (!Array.isArray(v)) return []
    return v
      .filter((g) => g && typeof g.groupId === 'string')
      .map((g) => ({ groupId: g.groupId, duty: typeof g.duty === 'string' ? g.duty : '' }))
  } catch {
    return []
  }
}

function readPlan(classId) {
  const row = db.prepare('SELECT * FROM duty_plans WHERE class_id = ?').get(classId)
  if (!row) {
    return { groups: [], startDate: startOfDay(Date.now()), rotateDays: 1, updatedAt: null, exists: false }
  }
  return {
    groups: parseGroupsJson(row.groups_json),
    startDate: Number(row.start_date) || startOfDay(Date.now()),
    rotateDays: Number(row.rotate_days) || 1,
    updatedAt: row.updated_at || null,
    exists: true
  }
}

function groupMembersOf(groupId) {
  return db.prepare(`
    SELECT s.id, s.name FROM group_members gm
    JOIN students s ON s.id = gm.student_id
    WHERE gm.group_id = ?
    ORDER BY s.student_no IS NULL, s.student_no ASC, s.name ASC
  `).all(groupId)
}

// 今日值日：plan + 当前轮到的组
function computeToday(plan, now) {
  const groups = plan.groups || []
  if (!groups.length) return null
  const rotate = Math.max(1, Number(plan.rotateDays) || 1)
  const start = Number(plan.startDate) || now
  const elapsed = now - start
  let slot = elapsed < 0 ? 0 : Math.floor(elapsed / (rotate * DAY))
  const idx = ((slot % groups.length) + groups.length) % groups.length
  const cur = groups[idx] || {}
  const groupId = cur.groupId || null
  const groupRow = groupId ? db.prepare('SELECT id, name FROM groups WHERE id = ?').get(groupId) : null
  return {
    groupId,
    groupName: groupRow ? groupRow.name : null,
    duty: typeof cur.duty === 'string' ? cur.duty : '',
    members: groupId ? groupMembersOf(groupId) : [],
    index: idx
  }
}

function planResponse(plan, now) {
  return {
    plan: {
      groups: plan.groups,
      startDate: plan.startDate,
      rotateDays: plan.rotateDays
    },
    today: computeToday(plan, now),
    exists: !!plan.exists
  }
}

// GET /api/duty/:classId —— 值日方案 + 今日值日
router.get('/:classId', authMiddleware, (req, res) => {
  try {
    const cls = ownClass(req.params.classId, req.userId)
    if (!cls) return res.status(404).json({ error: '班级不存在或无权访问' })
    const plan = readPlan(cls.id)
    res.json(Object.assign(planResponse(plan, Date.now()), { classId: cls.id }))
  } catch (error) {
    console.error('[DUTY] 读取失败:', error)
    res.status(500).json({ error: '值日方案加载失败' })
  }
})

// PUT /api/duty/:classId —— 保存方案
router.put('/:classId', writeAuthMiddleware, (req, res) => {
  try {
    const cls = ownClass(req.params.classId, req.userId)
    if (!cls) return res.status(404).json({ error: '班级不存在或无权访问' })

    const body = req.body || {}
    if (body.groups === undefined || !Array.isArray(body.groups)) {
      return res.status(400).json({ error: 'groups 必须是数组' })
    }
    if (body.groups.length > MAX_GROUPS) {
      return res.status(400).json({ error: `值日方案最多 ${MAX_GROUPS} 个组` })
    }

    // 校验 groupId 归属本班，duty 长度限制
    const validGroups = new Set(db.prepare('SELECT id FROM groups WHERE class_id = ?').all(cls.id).map((r) => r.id))
    const seen = new Set()
    const groups = []
    for (const g of body.groups) {
      if (!g || typeof g !== 'object') return res.status(400).json({ error: '值日项格式不正确' })
      const groupId = typeof g.groupId === 'string' ? g.groupId : ''
      if (!groupId || !validGroups.has(groupId)) {
        return res.status(400).json({ error: '值日项里有不属于本班的小组' })
      }
      if (seen.has(groupId)) return res.status(400).json({ error: '同一小组重复出现在值日方案里' })
      seen.add(groupId)
      const duty = typeof g.duty === 'string' ? g.duty.trim() : ''
      if (duty.length > MAX_DUTY_LEN) return res.status(400).json({ error: `值日内容最多 ${MAX_DUTY_LEN} 个字` })
      groups.push({ groupId, duty })
    }

    const startDate = normalizeStartDate(body.startDate)
    if (startDate === null) return res.status(400).json({ error: 'startDate 格式不正确' })

    let rotateDays = body.rotateDays === undefined || body.rotateDays === null || body.rotateDays === ''
      ? 1
      : Number(body.rotateDays)
    if (!Number.isInteger(rotateDays) || rotateDays < 1 || rotateDays > MAX_ROTATE_DAYS) {
      return res.status(400).json({ error: `轮换天数必须是 1-${MAX_ROTATE_DAYS} 的整数` })
    }

    const now = Date.now()
    const save = db.transaction(() => {
      db.prepare(`
        INSERT INTO duty_plans (id, class_id, groups_json, start_date, rotate_days, updated_at)
        VALUES (?, ?, ?, ?, ?, ?)
        ON CONFLICT(class_id) DO UPDATE SET
          groups_json = excluded.groups_json,
          start_date = excluded.start_date,
          rotate_days = excluded.rotate_days,
          updated_at = excluded.updated_at
      `).run(randomUUID(), cls.id, JSON.stringify(groups), startDate, rotateDays, now)
    })
    save()

    const plan = readPlan(cls.id)
    res.json(Object.assign({ success: true }, planResponse(plan, now), { classId: cls.id }))
  } catch (error) {
    console.error('[DUTY] 保存失败:', error)
    res.status(500).json({ error: '值日方案保存失败' })
  }
})

export default router
