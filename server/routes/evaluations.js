import { Router } from 'express'
import { v4 as uuidv4 } from 'uuid'
import { db } from '../db.js'
import { authMiddleware, writeAuthMiddleware } from '../middleware/auth.js'
import { calculateLevel } from '../utils/level.js'
import { recordUndo } from '../utils/undo.js'
import { broadcast } from '../realtime.js'

const router = Router()
const MAX_POINTS = 100   // 单次评价分值上限（-100 ~ 100）

// 添加评价
router.post('/', writeAuthMiddleware, (req, res) => {
  const { classId, studentId, points, reason, category, ruleId } = req.body

  // 入参校验（2026-12-07 安全整改：整数、上限、必填文本）
  if (!classId || !studentId) {
    return res.status(400).json({ error: '缺少 classId 或 studentId' })
  }
  if (typeof points !== 'number' || !Number.isInteger(points) || points === 0 || Math.abs(points) > MAX_POINTS) {
    return res.status(400).json({ error: `points 必须是 -${MAX_POINTS}~${MAX_POINTS} 的非零整数` })
  }
  const cleanReason = typeof reason === 'string' ? reason.trim() : ''
  const cleanCategory = typeof category === 'string' ? category.trim() : ''
  if (!cleanReason) return res.status(400).json({ error: 'reason 不能为空' })
  if (cleanReason.length > 60) return res.status(400).json({ error: 'reason 最多 60 个字' })
  if (!cleanCategory) return res.status(400).json({ error: 'category 不能为空' })
  if (cleanCategory.length > 10) return res.status(400).json({ error: 'category 最多 10 个字' })

  // 验证班级归属
  const cls = db.prepare('SELECT * FROM classes WHERE id = ?').get(classId)
  if (!cls || cls.user_id !== req.userId) {
    return res.status(403).json({ error: '无权访问此班级' })
  }

  // 验证学生存在且属于该班级
  const studentExists = db.prepare('SELECT id FROM students WHERE id = ? AND class_id = ?').get(studentId, classId)
  if (!studentExists) {
    return res.status(404).json({ error: '学生不存在或不属于该班级' })
  }

  const id = uuidv4()
  const now = Date.now()

  // 事务：记录、总积分、经验/等级、徽章必须同生共死。
  // 原先分成 3~4 条独立写，进程中途退出会让"有记录但没加分"或"升级了但没发徽章"永久不一致。
  let student = null
  let oldLevel = 1
  let newExp = 0
  let newLevel = 1
  let graduated = false

  const writeScore = db.transaction(() => {
    db.prepare('INSERT INTO evaluation_records (id, class_id, student_id, points, reason, category, timestamp) VALUES (?, ?, ?, ?, ?, ?, ?)')
      .run(id, classId, studentId, points, cleanReason, cleanCategory, now)

    db.prepare('UPDATE students SET total_points = total_points + ? WHERE id = ?').run(points, studentId)

    student = db.prepare('SELECT * FROM students WHERE id = ?').get(studentId)
    oldLevel = student.pet_level
    newExp = student.pet_exp
    newLevel = student.pet_level

    if (student) {
      // 设计约定：宠物经验 = 累计积分（不小于 0）
      // 注意：无宠物学生也要同步，否则领养时经验为 0、等级错乱（2026-12-07 QA 发现）
      newExp = Math.max(0, student.total_points)
      newLevel = calculateLevel(newExp)

      if (student.pet_type && newLevel === 8 && student.pet_level < 8) {
        db.prepare('INSERT INTO badges (id, student_id, pet_type, earned_at) VALUES (?, ?, ?, ?)')
          .run(uuidv4(), studentId, student.pet_type, now)
        graduated = true
      }

      db.prepare('UPDATE students SET pet_exp = ?, pet_level = ? WHERE id = ?').run(newExp, newLevel, studentId)
    }
  })
  writeScore()

  // 撤销中心：加分/扣分记录（after 存记录 id 与分值，撤销时据此回滚积分/经验）
  recordUndo({ classId, userId: req.userId, actor: req.actorId, action: 'create', entity: 'evaluation', entityId: id, after: { id, studentId, studentName: student?.name || '', points, reason: cleanReason, category: cleanCategory, totalPointsAfter: student?.total_points ?? 0 } })

  // 实时广播（大屏/教师端所有窗口同步动效）
  broadcast('score', {
    id,
    classId,
    studentId,
    studentName: student?.name || '',
    delta: points,
    ruleId: ruleId || null,
    ruleName: cleanReason,
    totalPoints: student?.total_points ?? 0,
    exp: newExp,
    oldLevel,
    newLevel,
    levelChanged: newLevel !== oldLevel,
    graduated,
    ts: now
  })

  res.json({
    id,
    timestamp: now,
    petLevel: newLevel,
    petExp: newExp,
    levelUp: newLevel > oldLevel,
    levelDown: newLevel < oldLevel,
    graduated
  })
})

// 获取评价记录列表
router.get('/', authMiddleware, (req, res) => {
  const { classId, studentId } = req.query
  // 分页 clamp：非法/超大/负数一律兜底，避免 500 与一次拉全表
  const pageNum = Math.max(1, parseInt(req.query.page, 10) || 1)
  const sizeNum = Math.min(100, Math.max(1, parseInt(req.query.pageSize, 10) || 20))
  const page = pageNum
  const pageSize = sizeNum
  const offset = (page - 1) * pageSize

  let countQuery = 'SELECT COUNT(*) as total FROM evaluation_records er JOIN classes c ON er.class_id = c.id'
  let query = 'SELECT er.*, s.name as student_name FROM evaluation_records er JOIN students s ON er.student_id = s.id JOIN classes c ON er.class_id = c.id'
  const params = []
  const countParams = []

  // 始终添加用户过滤
  params.push(req.userId)
  countParams.push(req.userId)

  // 支持按班级或学生筛选
  const conditions = ['c.user_id = ?']
  if (classId) {
    conditions.push('er.class_id = ?')
    params.push(classId)
    countParams.push(classId)
  }
  if (studentId) {
    conditions.push('er.student_id = ?')
    params.push(studentId)
    countParams.push(studentId)
  }

  query += ' WHERE ' + conditions.join(' AND ')
  countQuery += ' WHERE ' + conditions.join(' AND ')

  // Get total count
  const totalResult = db.prepare(countQuery).get(...countParams)
  const total = totalResult?.total || 0

  // Get paginated records
  query += ' ORDER BY er.timestamp DESC LIMIT ? OFFSET ?'
  params.push(Number(pageSize), offset)

  const records = db.prepare(query).all(...params)
  res.json({
    records,
    total,
    page: Number(page),
    pageSize: Number(pageSize),
    totalPages: Math.ceil(total / Number(pageSize))
  })
})

// 撤回评价后统一重算：total_points 回退 → exp 按绝对值重算（与计分路径同构，Q-004 修复）
// 返回广播所需的学生快照
const applyRevokeTx = db.transaction((record, recordId) => {
  const now = Date.now()
  const before = db.prepare('SELECT * FROM students WHERE id = ?').get(record.student_id)

  db.prepare('UPDATE students SET total_points = total_points - ? WHERE id = ?')
    .run(record.points, record.student_id)

  const updated = db.prepare('SELECT * FROM students WHERE id = ?').get(record.student_id)
  const newExp = Math.max(0, updated.total_points)
  const newLevel = calculateLevel(newExp)
  const oldLevel = before?.pet_level ?? newLevel

  db.prepare('UPDATE students SET pet_exp = ?, pet_level = ? WHERE id = ?')
    .run(newExp, newLevel, record.student_id)

  db.prepare('DELETE FROM evaluation_records WHERE id = ?').run(recordId)

  return {
    studentName: updated.name,
    oldLevel,
    newLevel,
    totalPoints: updated.total_points,
    exp: newExp,
    ts: now
  }
})

// 撤销同样必须原子：扣分、回写经验等级、删记录三件事不能只做一半
function applyRevoke(record, recordId) {
  return applyRevokeTx(record, recordId)
}

// CSV 单元格转义：防 Excel 公式注入（= + - @ TAB CR 开头会被当成公式执行）
function csvCell(value) {
  let v = value === null || value === undefined ? '' : String(value)
  if (/^[=+\-@\t\r]/.test(v)) v = "'" + v
  return '"' + v.replace(/"/g, '""') + '"'
}

// 导出评价记录 CSV（Excel 直接打开：BOM 防中文乱码，CRLF 行尾，字段加引号）
router.get('/export', authMiddleware, (req, res) => {
  const { classId } = req.query
  if (!classId) {
    return res.status(400).json({ error: 'classId required' })
  }
  const cls = db.prepare('SELECT * FROM classes WHERE id = ?').get(classId)
  if (!cls || cls.user_id !== req.userId) {
    return res.status(403).json({ error: '无权访问此班级' })
  }

  const rows = db.prepare(`
    SELECT er.timestamp, s.name AS student_name, er.category, er.reason, er.points
    FROM evaluation_records er
    JOIN students s ON er.student_id = s.id
    WHERE er.class_id = ?
    ORDER BY er.timestamp
  `).all(classId)

  const esc = (v) => csvCell(v)
  const fmtTime = (ts) => {
    const d = new Date(ts)
    const p = (n) => String(n).padStart(2, '0')
    return `${d.getFullYear()}/${p(d.getMonth() + 1)}/${p(d.getDate())} ${p(d.getHours())}:${p(d.getMinutes())}`
  }
  const lines = [
    ['时间', '学生', '分类', '规则', '加减分'].map(esc).join(',')
  ]
  for (const r of rows) {
    lines.push([fmtTime(r.timestamp), esc(r.student_name), esc(r.category), esc(r.reason), esc(r.points)].join(','))
  }

  // 文件名：ASCII 兜底 + RFC 5987 中文文件名（浏览器优先用 filename*）
  res.setHeader('Content-Type', 'text/csv; charset=utf-8')
  res.setHeader('Content-Disposition', `attachment; filename="evaluations.csv"; filename*=UTF-8''${encodeURIComponent(`评价记录-${cls.name || classId}.csv`)}`)
  res.send('\uFEFF' + lines.join('\r\n'))
})

// 撤回最新评价（可选 studentId：指定学生最新一条，缺省=全班最新一条，兼容旧语义）
router.delete('/latest', writeAuthMiddleware, (req, res) => {
  const { classId, studentId } = req.query
  if (!classId) {
    return res.status(400).json({ error: 'classId required' })
  }

  // 验证班级归属
  const cls = db.prepare('SELECT * FROM classes WHERE id = ?').get(classId)
  if (!cls || cls.user_id !== req.userId) {
    return res.status(403).json({ error: '无权访问此班级' })
  }

  // Get latest record（支持按学生定位，双教师并发不撤错人，task-14）
  const record = studentId
    ? db.prepare('SELECT * FROM evaluation_records WHERE class_id = ? AND student_id = ? ORDER BY timestamp DESC LIMIT 1').get(classId, studentId)
    : db.prepare('SELECT * FROM evaluation_records WHERE class_id = ? ORDER BY timestamp DESC LIMIT 1').get(classId)
  if (!record) {
    return res.status(404).json({ error: 'No record found' })
  }

  const result = applyRevoke(record, record.id)

  // 撤销中心：撤回评价留完整记录快照（可以从回收站恢复）
  recordUndo({ classId, userId: req.userId, actor: req.actorId, action: 'delete', entity: 'evaluation', entityId: record.id, before: { ...record, studentName: result.studentName } })

  // 实时广播（大屏定向动效）
  broadcast('revoke', {
    recordId: record.id,
    classId,
    studentId: record.student_id,
    studentName: result.studentName,
    delta: -record.points,
    ruleId: null,
    ruleName: record.reason,
    totalPoints: result.totalPoints,
    exp: result.exp,
    oldLevel: result.oldLevel,
    newLevel: result.newLevel,
    levelChanged: result.newLevel !== result.oldLevel,
    graduated: false,
    ts: result.ts
  })

  res.json({ success: true, undone: record })
})

// 删除指定评价记录
router.delete('/:id', writeAuthMiddleware, (req, res) => {
  const { id } = req.params

  // Get record
  const record = db.prepare(`
    SELECT er.* FROM evaluation_records er
    JOIN classes c ON er.class_id = c.id
    WHERE er.id = ? AND c.user_id = ?
  `).get(id, req.userId)

  if (!record) {
    return res.status(404).json({ error: 'Record not found' })
  }

  const result = applyRevoke(record, id)

  // 撤销中心：删除评价留完整记录快照
  recordUndo({ classId: record.class_id, userId: req.userId, actor: req.actorId, action: 'delete', entity: 'evaluation', entityId: record.id, before: { ...record, studentName: result.studentName } })

  // 实时广播
  broadcast('revoke', {
    recordId: id,
    classId: record.class_id,
    studentId: record.student_id,
    studentName: result.studentName,
    delta: -record.points,
    ruleId: null,
    ruleName: record.reason,
    totalPoints: result.totalPoints,
    exp: result.exp,
    oldLevel: result.oldLevel,
    newLevel: result.newLevel,
    levelChanged: result.newLevel !== result.oldLevel,
    graduated: false,
    ts: result.ts
  })

  res.json({ success: true, undone: record })
})

export default router
