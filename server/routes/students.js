import { readFileSync } from 'node:fs'
import { Router } from 'express'
import { v4 as uuidv4 } from 'uuid'
import { db } from '../db.js'
import { authMiddleware, writeAuthMiddleware } from '../middleware/auth.js'
import { calculateLevel } from '../utils/level.js'
import { deleteStudentCascade } from '../utils/cleanup.js'
import { recordUndo } from '../utils/undo.js'
import { broadcast } from '../realtime.js'

const router = Router()

// 宠物白名单（来自 assets/pets/catalog.json）：防止任意字符串入库造成脏数据/裂图
const PET_IDS = (() => {
  try {
    const catalog = JSON.parse(readFileSync(new URL('../../assets/pets/catalog.json', import.meta.url), 'utf8'))
    return new Set((catalog.pets || []).map((p) => p.id))
  } catch {
    return new Set()
  }
})()

const MAX_NAME = 20
const MAX_STUDENT_NO = 20
const MAX_IMPORT = 200

// 姓名/学号清洗：去控制字符、去首尾空白、限长
function cleanName(v) {
  if (typeof v !== 'string') return ''
  return v.replace(/[\u0000-\u001F\u007F]/g, '').trim().slice(0, MAX_NAME)
}
function cleanNo(v) {
  if (typeof v !== 'string') return ''
  return v.replace(/[\u0000-\u001F\u007F]/g, '').trim().slice(0, MAX_STUDENT_NO)
}

// 验证班级归属的中间件
function verifyClassOwnership(req, res, next) {
  const classId = req.params.classId || req.body.classId
  if (!classId) {
    return res.status(400).json({ error: '缺少班级ID' })
  }
  const cls = db.prepare('SELECT * FROM classes WHERE id = ?').get(classId)
  if (!cls) {
    return res.status(404).json({ error: '班级不存在' })
  }
  if (cls.user_id !== req.userId) {
    return res.status(403).json({ error: '无权访问此班级' })
  }
  req.classId = classId
  next()
}

// 获取班级学生列表
router.get('/classes/:classId/students', authMiddleware, verifyClassOwnership, (req, res) => {
  const students = db.prepare('SELECT * FROM students WHERE class_id = ? ORDER BY name').all(req.params.classId)
  res.json({ students })
})

// 添加学生
router.post('/', writeAuthMiddleware, (req, res) => {
  const { classId, name, studentNo } = req.body

  // 验证班级归属
  const cls = db.prepare('SELECT * FROM classes WHERE id = ?').get(classId)
  if (!cls) {
    return res.status(404).json({ error: '班级不存在' })
  }
  if (cls.user_id !== req.userId) {
    return res.status(403).json({ error: '无权访问此班级' })
  }

  const rawName = typeof name === 'string' ? name.replace(/[\u0000-\u001F\u007F]/g, '').trim() : ''
  if (!rawName) {
    return res.status(400).json({ error: '学生姓名不能为空（1-20 个字）' })
  }
  if (rawName.length > MAX_NAME) {
    return res.status(400).json({ error: `学生姓名最多 ${MAX_NAME} 个字` })
  }
  const cleanStudentName = rawName
  const cleanStudentNo = cleanNo(studentNo)

  const id = uuidv4()
  const now = Date.now()
  db.prepare('INSERT INTO students (id, class_id, name, student_no, total_points, pet_level, pet_exp, created_at) VALUES (?, ?, ?, ?, 0, 1, 0, ?)')
    .run(id, classId, cleanStudentName, cleanStudentNo || null, now)

  // 撤销中心：记录操作日志（内部吞异常，不影响建学生）
  recordUndo({ classId, userId: req.userId, actor: req.actorId, action: 'create', entity: 'student', entityId: id, after: { id, name: cleanStudentName, student_no: cleanStudentNo || null } })

  // 实时广播：新学生加入
  broadcast('student_added', {
    classId,
    student: { id, class_id: classId, name: cleanStudentName, student_no: cleanStudentNo || null, total_points: 0, pet_type: null, pet_level: 1, pet_exp: 0, created_at: now }
  })

  res.json({ id, class_id: classId, name: cleanStudentName, student_no: cleanStudentNo || null, total_points: 0, pet_level: 1, pet_exp: 0, created_at: now })
})

// 更新学生
router.put('/:id', writeAuthMiddleware, (req, res) => {
  // 姓名是展示主键：空名/超长会让列表、座位、周报出现空行，必须在入口拦住
  if (req.body && req.body.name !== undefined) {
    const raw = typeof req.body.name === 'string' ? req.body.name.replace(/[\u0000-\u001F\u007F]/g, '').trim() : ''
    if (!raw) return res.status(400).json({ error: '学生姓名不能为空' })
    if (raw.length > MAX_NAME) return res.status(400).json({ error: `学生姓名最多 ${MAX_NAME} 个字` })
    req.body.name = raw
  }
  const { name, studentNo } = req.body

  // 验证学生归属
  const student = db.prepare(`
    SELECT s.* FROM students s
    JOIN classes c ON s.class_id = c.id
    WHERE s.id = ? AND c.user_id = ?
  `).get(req.params.id, req.userId)

  if (!student) {
    return res.status(404).json({ error: '学生不存在或无权访问' })
  }

  db.prepare('UPDATE students SET name = ?, student_no = ? WHERE id = ?').run(name, studentNo || null, req.params.id)

  // 实时广播：学生信息更新
  const updated = db.prepare('SELECT * FROM students WHERE id = ?').get(req.params.id)
  // 撤销中心：改名/改学号可回退到 before 整行
  recordUndo({ classId: updated.class_id, userId: req.userId, actor: req.actorId, action: 'update', entity: 'student', entityId: req.params.id, before: student, after: updated })
  broadcast('student_updated', { classId: updated.class_id, student: updated })

  res.json({ success: true })
})

// 删除学生
router.delete('/:id', writeAuthMiddleware, (req, res) => {
  // 验证学生归属
  const student = db.prepare(`
    SELECT s.* FROM students s
    JOIN classes c ON s.class_id = c.id
    WHERE s.id = ? AND c.user_id = ?
  `).get(req.params.id, req.userId)

  if (!student) {
    return res.status(404).json({ error: '学生不存在或无权访问' })
  }

  // 撤销中心：删除前留整行快照（事务外记录，日志失败不影响删除）
  recordUndo({ classId: student.class_id, userId: req.userId, actor: req.actorId, action: 'delete', entity: 'student', entityId: student.id, before: student })

  // 事务级联：badges → evaluation_records → students（task-17：已毕业学生带徽章删除不再 500）
  deleteStudentCascade(req.params.id)

  // 实时广播：学生移除
  broadcast('student_removed', {
    classId: student.class_id,
    studentId: req.params.id,
    studentName: student.name
  })

  res.json({ success: true })
})

// 批量导入学生
router.post('/import', writeAuthMiddleware, (req, res) => {
  const { classId, students } = req.body
  if (!classId || !students || !Array.isArray(students)) {
    return res.status(400).json({ error: 'Invalid input' })
  }
  if (students.length > MAX_IMPORT) {
    return res.status(400).json({ error: `一次最多导入 ${MAX_IMPORT} 名学生` })
  }

  // 验证班级归属
  const cls = db.prepare('SELECT * FROM classes WHERE id = ?').get(classId)
  if (!cls) {
    return res.status(404).json({ error: '班级不存在' })
  }
  if (cls.user_id !== req.userId) {
    return res.status(403).json({ error: '无权访问此班级' })
  }

  const now = Date.now()
  const insertStmt = db.prepare('INSERT INTO students (id, class_id, name, student_no, total_points, pet_level, pet_exp, created_at) VALUES (?, ?, ?, ?, 0, 1, 0, ?)')
  // 事务 + 去重：老师连点两次"导入"不该产生两批同名孩子（2026-12-05 code review）
  const existing = new Set(
    db.prepare('SELECT name FROM students WHERE class_id = ?').all(classId).map((r) => r.name)
  )
  let imported = 0
  let skipped = 0

  const runImport = db.transaction(() => {
    for (const student of students) {
      const name = cleanName(student?.name)
      if (!name) continue
      if (existing.has(name)) { skipped++; continue }
      insertStmt.run(uuidv4(), classId, name, cleanNo(student.studentNo) || null, now)
      existing.add(name)
      imported++
    }
  })
  runImport()

  // 实时广播：批量导入完成（客户端全量刷新学生列表）
  if (imported > 0) {
    broadcast('students_changed', { classId, reason: 'import' })
  }

  res.json({ success: true, imported, skipped })
})

// 更新学生宠物
router.put('/:id/pet', writeAuthMiddleware, (req, res) => {
  const { petType } = req.body
  const now = Date.now()

  // 白名单：只接受 catalog 里存在的宠物 id（2026-12-07 安全整改）
  if (typeof petType !== 'string' || !PET_IDS.has(petType)) {
    return res.status(400).json({ error: '无效的宠物类型' })
  }

  // 验证学生归属
  const student = db.prepare(`
    SELECT s.* FROM students s
    JOIN classes c ON s.class_id = c.id
    WHERE s.id = ? AND c.user_id = ?
  `).get(req.params.id, req.userId)

  if (!student) {
    return res.status(404).json({ error: '学生不存在或无权访问' })
  }

  // If student already has a pet, create a badge for it if level is 8
  if (student.pet_type && student.pet_level >= 8) {
    const badgeId = uuidv4()
    db.prepare('INSERT INTO badges (id, student_id, pet_type, earned_at) VALUES (?, ?, ?, ?)')
      .run(badgeId, req.params.id, student.pet_type, now)
  }

  // Update pet type and reset level/exp
  db.prepare('UPDATE students SET pet_type = ?, pet_level = 1, pet_exp = 0 WHERE id = ?')
    .run(petType, req.params.id)

  // 实时广播：宠物更换（等级/经验重置）
  broadcast('pet_changed', {
    classId: student.class_id,
    studentId: req.params.id,
    studentName: student.name,
    petType,
    level: 1,
    exp: 0,
    ts: now
  })

  res.json({ success: true })
})

export default router
