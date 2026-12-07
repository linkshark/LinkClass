// 班委与职责（roles）：一个学生可多岗，同一岗位允许多人（如多个小组长）。
// 表：student_positions(id, class_id, student_id, position, duty, start_date, end_date, created_at)
// 设计要点：
// 1. 岗位只是标签 + 职责说明，不涉及积分；任职/卸任都直接落库，历史可查
// 2. position 必填且 ≤20 字，duty ≤100 字；日期统一存 YYYY-MM-DD 字符串
// 3. 所有读写都做班级归属校验，写入只接受本班学生
import { Router } from 'express'
import { randomUUID } from 'node:crypto'
import { db } from '../db.js'
import { authMiddleware, writeAuthMiddleware } from '../middleware/auth.js'

const router = Router()

const MAX_POSITION_LEN = 20
const MAX_DUTY_LEN = 100

// 内置 12 个岗位预设：老师任命时可直接点选，也可自定义
const PRESETS = [
  { position: '班长', duty: '统筹班级日常事务，协助老师传达通知' },
  { position: '副班长', duty: '协助班长，负责出勤与纪律的日常提醒' },
  { position: '学习委员', duty: '收发作业，记录课堂与作业完成情况' },
  { position: '纪律委员', duty: '维护课堂与课间纪律，提醒轻声慢步' },
  { position: '劳动委员', duty: '安排值日，检查卫生与劳动工具整理' },
  { position: '体育委员', duty: '组织集合与课间操，清点体育器材' },
  { position: '文艺委员', duty: '组织班级文艺活动与节目排练' },
  { position: '生活委员', duty: '照看班级饮水、午餐与日常用品' },
  { position: '卫生委员', duty: '检查个人卫生与教室通风' },
  { position: '图书管理员', duty: '整理图书角，登记借还书' },
  { position: '小组长', duty: '带领本组完成课堂任务与值日' },
  { position: '电教委员', duty: '管理班级电脑、投影与开关机' }
]

function ownClass(classId, userId) {
  return db.prepare('SELECT id, name FROM classes WHERE id = ? AND user_id = ?').get(classId, userId)
}

function pad2(n) {
  return n < 10 ? '0' + n : '' + n
}

function todayStr() {
  const d = new Date()
  return `${d.getFullYear()}-${pad2(d.getMonth() + 1)}-${pad2(d.getDate())}`
}

// 严格校验 YYYY-MM-DD；空值返回 null（表示不填）
function isDateStr(v) {
  if (typeof v !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(v)) return false
  const y = Number(v.slice(0, 4))
  const m = Number(v.slice(5, 7))
  const d = Number(v.slice(8, 10))
  if (y < 1970 || y > 9999 || m < 1 || m > 12 || d < 1 || d > 31) return false
  const dt = new Date(Date.UTC(y, m - 1, d))
  return dt.getUTCFullYear() === y && dt.getUTCMonth() === m - 1 && dt.getUTCDate() === d
}

// 文本清洗：去掉控制字符并 trim；超长由调用方决定是拒绝还是截断
function cleanText(v) {
  if (typeof v !== 'string') return ''
  return v.replace(/[\u0000-\u001F\u007F]/g, '').trim()
}

function studentInClass(studentId, classId) {
  return db.prepare('SELECT id, name FROM students WHERE id = ? AND class_id = ?').get(studentId, classId)
}

function rowToJson(row) {
  return {
    id: row.id,
    studentId: row.student_id,
    studentName: row.student_name || '（已删除学生）',
    position: row.position,
    duty: row.duty || '',
    startDate: row.start_date || '',
    endDate: row.end_date || ''
  }
}

function listPositions(classId) {
  const rows = db.prepare(`
    SELECT p.id, p.student_id, s.name AS student_name, p.position, p.duty, p.start_date, p.end_date
    FROM student_positions p
    LEFT JOIN students s ON s.id = p.student_id
    WHERE p.class_id = ?
    ORDER BY p.created_at ASC, p.id ASC
  `).all(classId)
  return rows.map(rowToJson)
}

function getPosition(id) {
  return db.prepare(`
    SELECT p.id, p.class_id, p.student_id, s.name AS student_name, p.position, p.duty, p.start_date, p.end_date
    FROM student_positions p
    LEFT JOIN students s ON s.id = p.student_id
    WHERE p.id = ?
  `).get(id)
}

// GET /api/roles/presets —— 岗位预设（无班级上下文，登录即可）
router.get('/presets', authMiddleware, (req, res) => {
  res.json({ presets: PRESETS })
})

// GET /api/roles/:classId —— 本班任职列表 + 可切换班级
router.get('/:classId', authMiddleware, (req, res) => {
  try {
    const cls = ownClass(req.params.classId, req.userId)
    if (!cls) return res.status(404).json({ error: '班级不存在或无权访问' })

    const classes = db.prepare('SELECT id, name FROM classes WHERE user_id = ? ORDER BY created_at ASC').all(req.userId)
    res.json({ positions: listPositions(cls.id), classes })
  } catch (error) {
    console.error('[ROLES] 读取失败:', error)
    res.status(500).json({ error: '班委名单加载失败' })
  }
})

// POST /api/roles —— 任命（同一学生可多岗，同一岗位可多人）
router.post('/', writeAuthMiddleware, (req, res) => {
  try {
    const body = req.body || {}
    const classId = typeof body.classId === 'string' ? body.classId : ''
    const studentId = typeof body.studentId === 'string' ? body.studentId : ''
    if (!classId || !studentId) return res.status(400).json({ error: '缺少 classId 或 studentId' })

    const cls = ownClass(classId, req.userId)
    if (!cls) return res.status(404).json({ error: '班级不存在或无权访问' })
    const stu = studentInClass(studentId, cls.id)
    if (!stu) return res.status(404).json({ error: '学生不存在或不属于该班级' })

    const position = cleanText(body.position)
    if (!position) return res.status(400).json({ error: '岗位名称不能为空' })
    if (position.length > MAX_POSITION_LEN) {
      return res.status(400).json({ error: `岗位名称最多 ${MAX_POSITION_LEN} 个字` })
    }
    const duty = cleanText(body.duty)
    if (duty.length > MAX_DUTY_LEN) {
      return res.status(400).json({ error: `职责说明最多 ${MAX_DUTY_LEN} 个字` })
    }

    let startDate = todayStr()
    if (body.startDate !== undefined && body.startDate !== null && body.startDate !== '') {
      if (!isDateStr(body.startDate)) return res.status(400).json({ error: '任职日期格式应为 YYYY-MM-DD' })
      startDate = body.startDate
    }
    let endDate = null
    if (body.endDate !== undefined && body.endDate !== null && body.endDate !== '') {
      if (!isDateStr(body.endDate)) return res.status(400).json({ error: '卸任日期格式应为 YYYY-MM-DD' })
      endDate = body.endDate
      if (endDate < startDate) return res.status(400).json({ error: '卸任日期不能早于任职日期' })
    }

    const dup = db.prepare(
      'SELECT id FROM student_positions WHERE class_id = ? AND student_id = ? AND position = ?'
    ).get(cls.id, stu.id, position)
    if (dup) return res.status(400).json({ error: '这名学生已经在这个岗位上了' })

    const id = randomUUID()
    const now = Date.now()
    db.prepare(`
      INSERT INTO student_positions (id, class_id, student_id, position, duty, start_date, end_date, created_at)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?)
    `).run(id, cls.id, stu.id, position, duty, startDate, endDate, now)

    const row = getPosition(id)
    res.json({ success: true, position: rowToJson(row) })
  } catch (error) {
    console.error('[ROLES] 任命失败:', error)
    res.status(500).json({ error: '任命失败，请稍后重试' })
  }
})

// PUT /api/roles/:id —— 调整岗位/职责/日期/学生
router.put('/:id', writeAuthMiddleware, (req, res) => {
  try {
    const row = getPosition(req.params.id)
    if (!row) return res.status(404).json({ error: '任职记录不存在' })
    const cls = ownClass(row.class_id, req.userId)
    if (!cls) return res.status(404).json({ error: '班级不存在或无权访问' })

    const body = req.body || {}
    const fields = []

    if (body.studentId !== undefined) {
      const studentId = typeof body.studentId === 'string' ? body.studentId : ''
      const stu = studentId ? studentInClass(studentId, cls.id) : null
      if (!stu) return res.status(400).json({ error: '学生不存在或不属于该班级' })
      fields.push(['student_id', stu.id])
    }

    if (body.position !== undefined) {
      const position = cleanText(body.position)
      if (!position) return res.status(400).json({ error: '岗位名称不能为空' })
      if (position.length > MAX_POSITION_LEN) {
        return res.status(400).json({ error: `岗位名称最多 ${MAX_POSITION_LEN} 个字` })
      }
      fields.push(['position', position])
    }

    if (body.duty !== undefined) {
      const duty = cleanText(body.duty)
      if (duty.length > MAX_DUTY_LEN) {
        return res.status(400).json({ error: `职责说明最多 ${MAX_DUTY_LEN} 个字` })
      }
      fields.push(['duty', duty])
    }

    if (body.startDate !== undefined) {
      if (body.startDate === null || body.startDate === '') {
        fields.push(['start_date', null])
      } else {
        if (!isDateStr(body.startDate)) return res.status(400).json({ error: '任职日期格式应为 YYYY-MM-DD' })
        fields.push(['start_date', body.startDate])
      }
    }

    if (body.endDate !== undefined) {
      if (body.endDate === null || body.endDate === '') {
        fields.push(['end_date', null])
      } else {
        if (!isDateStr(body.endDate)) return res.status(400).json({ error: '卸任日期格式应为 YYYY-MM-DD' })
        fields.push(['end_date', body.endDate])
      }
    }

    if (!fields.length) return res.status(400).json({ error: '没有需要修改的内容' })

    const sets = fields.map((f) => `${f[0]} = ?`).join(', ')
    const values = fields.map((f) => f[1])
    db.prepare(`UPDATE student_positions SET ${sets} WHERE id = ?`).run(...values, row.id)

    res.json({ success: true, position: rowToJson(getPosition(row.id)) })
  } catch (error) {
    console.error('[ROLES] 更新失败:', error)
    res.status(500).json({ error: '更新失败，请稍后重试' })
  }
})

// DELETE /api/roles/:id —— 卸任
router.delete('/:id', writeAuthMiddleware, (req, res) => {
  try {
    const row = getPosition(req.params.id)
    if (!row) return res.status(404).json({ error: '任职记录不存在' })
    const cls = ownClass(row.class_id, req.userId)
    if (!cls) return res.status(404).json({ error: '班级不存在或无权访问' })

    db.prepare('DELETE FROM student_positions WHERE id = ?').run(row.id)
    res.json({ success: true, id: row.id })
  } catch (error) {
    console.error('[ROLES] 卸任失败:', error)
    res.status(500).json({ error: '卸任失败，请稍后重试' })
  }
})

export default router
