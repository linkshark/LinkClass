import { Router } from 'express'
import { randomUUID } from 'node:crypto'
import { db } from '../db.js'
import { authMiddleware, writeAuthMiddleware } from '../middleware/auth.js'

// 小组（Groups）域：班务层一等公民。
// 小组积分不落表，实时用成员本周评价记录聚合（本周 = 最近 7 天）。
const router = Router()
const DAY = 24 * 60 * 60 * 1000
const MAX_GROUPS = 20
const MAX_NAME = 20
const GROUP_COLORS = ['#FF9F43', '#26DE81', '#45AAF2', '#FC5C65', '#A55EEA', '#FD9644', '#2BCBBA', '#778CA3']

function ownClass(classId, userId) {
  return db.prepare('SELECT * FROM classes WHERE id = ? AND user_id = ?').get(classId, userId)
}

// 组 + 所属班级的归属一起取，用于 PUT/DELETE 校验
function groupWithOwner(groupId) {
  return db.prepare(`
    SELECT g.*, c.user_id FROM groups g JOIN classes c ON c.id = g.class_id WHERE g.id = ?
  `).get(groupId)
}

function classStudentIds(classId) {
  return new Set(db.prepare('SELECT id FROM students WHERE class_id = ?').all(classId).map((r) => r.id))
}

function cleanName(v) {
  if (typeof v !== 'string') return null
  const s = v.trim()
  if (!s || s.length > MAX_NAME) return null
  return s
}

function cleanColor(v) {
  if (v == null || v === '') return null
  if (typeof v !== 'string') return null
  return v.trim().slice(0, 20) || null
}

// 一次聚合查出全部小组 + 成员 + 本周积分（禁止 N+1）
function loadGroups(classId) {
  const weekStart = Date.now() - 7 * DAY
  const groups = db.prepare('SELECT * FROM groups WHERE class_id = ? ORDER BY created_at ASC, name ASC').all(classId)
  if (!groups.length) return []

  const rows = db.prepare(`
    SELECT gm.group_id, s.id AS student_id, s.name, s.total_points, s.pet_type,
           COALESCE(w.week_pts, 0) AS week_pts
    FROM group_members gm
    JOIN groups g ON g.id = gm.group_id
    JOIN students s ON s.id = gm.student_id
    LEFT JOIN (
      SELECT student_id, SUM(points) AS week_pts
      FROM evaluation_records
      WHERE class_id = ? AND timestamp >= ?
      GROUP BY student_id
    ) w ON w.student_id = gm.student_id
    WHERE g.class_id = ?
    ORDER BY s.student_no IS NULL, s.student_no ASC, s.name ASC
  `).all(classId, weekStart, classId)

  const byGroup = new Map(groups.map((g) => [g.id, []]))
  for (const r of rows) {
    const arr = byGroup.get(r.group_id)
    if (!arr) continue
    arr.push({
      id: r.student_id,
      name: r.name,
      weekPoints: r.week_pts || 0,
      totalPoints: r.total_points || 0,
      _petType: r.pet_type || null
    })
  }

  return groups.map((g) => {
    const members = byGroup.get(g.id) || []
    // 小组宠物：取组内出现最多的成员宠物（并列取先出现的），前端小组卡片用
    const counts = new Map()
    for (const m of members) {
      if (!m._petType) continue
      counts.set(m._petType, (counts.get(m._petType) || 0) + 1)
    }
    let petType = null
    let best = 0
    for (const [k, v] of counts) {
      if (v > best) {
        best = v
        petType = k
      }
    }
    return {
      id: g.id,
      name: g.name,
      color: g.color || null,
      members: members.map((m) => ({
        id: m.id,
        name: m.name,
        weekPoints: m.weekPoints,
        totalPoints: m.totalPoints
      })),
      weekPoints: members.reduce((n, m) => n + m.weekPoints, 0),
      memberCount: members.length,
      petType,
      createdAt: g.created_at
    }
  })
}

// GET /api/groups/:classId —— 分组列表（含本周积分 / 成员）
router.get('/:classId', authMiddleware, (req, res) => {
  try {
    const cls = ownClass(req.params.classId, req.userId)
    if (!cls) return res.status(404).json({ error: '班级不存在或无权访问' })
    res.json({ groups: loadGroups(cls.id) })
  } catch (error) {
    console.error('[GROUPS] 列表失败:', error)
    res.status(500).json({ error: '小组列表加载失败' })
  }
})

// POST /api/groups —— 新建小组
router.post('/', writeAuthMiddleware, (req, res) => {
  try {
    const { classId, name, color } = req.body || {}
    if (!classId || typeof classId !== 'string') return res.status(400).json({ error: '缺少班级' })
    const cls = ownClass(classId, req.userId)
    if (!cls) return res.status(404).json({ error: '班级不存在或无权访问' })

    const cleanN = cleanName(name)
    if (!cleanN) return res.status(400).json({ error: `小组名不能为空且不超过 ${MAX_NAME} 个字` })

    const dup = db.prepare('SELECT id FROM groups WHERE class_id = ? AND name = ?').get(cls.id, cleanN)
    if (dup) return res.status(400).json({ error: '同班级已存在同名小组' })

    const count = db.prepare('SELECT COUNT(*) AS n FROM groups WHERE class_id = ?').get(cls.id).n
    if (count >= MAX_GROUPS) return res.status(400).json({ error: `一个班最多 ${MAX_GROUPS} 个小组` })

    const id = randomUUID()
    const now = Date.now()
    db.prepare('INSERT INTO groups (id, class_id, name, color, created_at) VALUES (?, ?, ?, ?, ?)')
      .run(id, cls.id, cleanN, cleanColor(color), now)

    res.json({ id, classId: cls.id, name: cleanN, color: cleanColor(color), createdAt: now })
  } catch (error) {
    console.error('[GROUPS] 新建失败:', error)
    res.status(500).json({ error: '新建小组失败' })
  }
})

// PUT /api/groups/:id —— 改组名 / 颜色 / 成员
router.put('/:id', writeAuthMiddleware, (req, res) => {
  try {
    const g = groupWithOwner(req.params.id)
    if (!g || g.user_id !== req.userId) return res.status(404).json({ error: '小组不存在或无权访问' })

    const body = req.body || {}
    let name = g.name
    let color = g.color

    if (body.name !== undefined) {
      const cleanN = cleanName(body.name)
      if (!cleanN) return res.status(400).json({ error: `小组名不能为空且不超过 ${MAX_NAME} 个字` })
      const dup = db.prepare('SELECT id FROM groups WHERE class_id = ? AND name = ? AND id <> ?').get(g.class_id, cleanN, g.id)
      if (dup) return res.status(400).json({ error: '同班级已存在同名小组' })
      name = cleanN
    }
    if (body.color !== undefined) {
      if (body.color !== null && typeof body.color !== 'string') return res.status(400).json({ error: '颜色格式不正确' })
      color = cleanColor(body.color)
    }

    let memberIds = null
    if (body.memberIds !== undefined) {
      if (!Array.isArray(body.memberIds)) return res.status(400).json({ error: 'memberIds 必须是数组' })
      const valid = classStudentIds(g.class_id)
      const seen = new Set()
      memberIds = []
      for (const sid of body.memberIds) {
        if (typeof sid !== 'string' || !valid.has(sid)) {
          return res.status(400).json({ error: '成员里有不属于本班的学生' })
        }
        if (seen.has(sid)) continue
        seen.add(sid)
        memberIds.push(sid)
      }
    }

    const run = db.transaction(() => {
      db.prepare('UPDATE groups SET name = ?, color = ? WHERE id = ?').run(name, color, g.id)
      if (memberIds) {
        db.prepare('DELETE FROM group_members WHERE group_id = ?').run(g.id)
        const ins = db.prepare('INSERT OR IGNORE INTO group_members (group_id, student_id) VALUES (?, ?)')
        for (const sid of memberIds) ins.run(g.id, sid)
      }
    })
    run()

    const updated = loadGroups(g.class_id).find((x) => x.id === g.id) || null
    res.json({ success: true, group: updated })
  } catch (error) {
    console.error('[GROUPS] 更新失败:', error)
    res.status(500).json({ error: '更新小组失败' })
  }
})

// DELETE /api/groups/:id —— 删组（连带清成员关系）
router.delete('/:id', writeAuthMiddleware, (req, res) => {
  try {
    const g = groupWithOwner(req.params.id)
    if (!g || g.user_id !== req.userId) return res.status(404).json({ error: '小组不存在或无权访问' })

    const run = db.transaction(() => {
      db.prepare('DELETE FROM group_members WHERE group_id = ?').run(g.id)
      db.prepare('DELETE FROM groups WHERE id = ?').run(g.id)
    })
    run()
    res.json({ success: true, id: g.id })
  } catch (error) {
    console.error('[GROUPS] 删除失败:', error)
    res.status(500).json({ error: '删除小组失败' })
  }
})

// POST /api/groups/:classId/auto —— 清空旧组，按学生顺序均分到 count 组
router.post('/:classId/auto', writeAuthMiddleware, (req, res) => {
  try {
    const cls = ownClass(req.params.classId, req.userId)
    if (!cls) return res.status(404).json({ error: '班级不存在或无权访问' })

    const count = Number((req.body || {}).count)
    if (!Number.isInteger(count) || count < 1) return res.status(400).json({ error: '分组数必须是正整数' })
    if (count > MAX_GROUPS) return res.status(400).json({ error: `一个班最多 ${MAX_GROUPS} 个小组` })

    // 学生顺序：学号优先（空学号排后），再按姓名
    const students = db.prepare(`
      SELECT id FROM students WHERE class_id = ?
      ORDER BY student_no IS NULL, student_no ASC, name ASC, created_at ASC
    `).all(cls.id)
    if (!students.length) return res.status(400).json({ error: '班里还没有学生，无法自动分组' })
    if (count > students.length) return res.status(400).json({ error: `学生只有 ${students.length} 人，分组数不能超过人数` })

    const now = Date.now()
    const base = Math.floor(students.length / count)
    const extra = students.length % count

    const run = db.transaction(() => {
      db.prepare('DELETE FROM group_members WHERE group_id IN (SELECT id FROM groups WHERE class_id = ?)').run(cls.id)
      db.prepare('DELETE FROM groups WHERE class_id = ?').run(cls.id)
      const insG = db.prepare('INSERT INTO groups (id, class_id, name, color, created_at) VALUES (?, ?, ?, ?, ?)')
      const insM = db.prepare('INSERT OR IGNORE INTO group_members (group_id, student_id) VALUES (?, ?)')
      let cursor = 0
      for (let i = 0; i < count; i++) {
        const size = base + (i < extra ? 1 : 0)
        const gid = randomUUID()
        insG.run(gid, cls.id, `第${i + 1}组`, GROUP_COLORS[i % GROUP_COLORS.length], now + i)
        for (let j = 0; j < size; j++) insM.run(gid, students[cursor + j].id)
        cursor += size
      }
    })
    run()

    const groups = loadGroups(cls.id)
    res.json({ success: true, count: groups.length, groups })
  } catch (error) {
    console.error('[GROUPS] 自动分组失败:', error)
    res.status(500).json({ error: '自动分组失败' })
  }
})

export default router
