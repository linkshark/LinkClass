// 撤销中心（回收站）：操作日志列表 / 一键撤销 / 删除日志
// 兼容性：后端 Node ESM，无前端兼容负担；所有还原动作走事务，失败整体回滚。
import { Router } from 'express'
import { v4 as uuidv4 } from 'uuid'
import { db } from '../db.js'
import { authMiddleware, writeAuthMiddleware } from '../middleware/auth.js'
import { calculateLevel } from '../utils/level.js'
import { safeParse } from '../utils/undo.js'
import { broadcast } from '../realtime.js'

const router = Router()

const DEFAULT_LIMIT = 50
const MAX_LIMIT = 200

// 只插入表中真实存在的列：跨版本恢复备份/历史日志时不因新增列缺失而 500
function insertRowFiltered(table, row) {
  const cols = db.prepare(`PRAGMA table_info(${table})`).all().map((c) => c.name)
  const keys = Object.keys(row).filter((k) => cols.indexOf(k) >= 0 && row[k] !== undefined)
  if (!keys.length) throw new Error('empty insert')
  const sql = `INSERT INTO ${table} (${keys.join(', ')}) VALUES (${keys.map(() => '?').join(', ')})`
  db.prepare(sql).run(...keys.map((k) => row[k]))
}

function nameOf(obj, key) {
  if (!obj || typeof obj !== 'object') return ''
  const v = obj[key]
  return typeof v === 'string' ? v : ''
}

function actionLabel(action) {
  return ({ create: '新建', update: '修改', delete: '删除', clear: '清空', score: '加扣分', import: '导入', restore: '恢复' })[action] || action || '操作'
}

function entityLabel(entity) {
  return ({ student: '学生', class: '班级', evaluation: '评价', observation: '观察', comms: '沟通', reward: '奖励', position: '岗位' })[entity] || entity || '记录'
}

// 中文摘要（列表直接展示，前端不必再拼）
export function buildSummary(action, entity, before, after) {
  const b = before || {}
  const a = after || {}
  const studentName = nameOf(a, 'studentName') || nameOf(b, 'studentName') || nameOf(a, 'name') || nameOf(b, 'name')

  if (entity === 'student') {
    if (action === 'create') return `新建学生 ${studentName || '（未知）'}`
    if (action === 'update') return `修改学生 ${studentName || '（未知）'}`
    if (action === 'delete') return `删除学生 ${studentName || '（未知）'}`
  }
  if (entity === 'evaluation') {
    const pts = Number(a.points != null ? a.points : b.points) || 0
    const sign = pts > 0 ? '加分' : pts < 0 ? '扣分' : '评价'
    const val = (pts > 0 ? '+' : '') + pts
    if (action === 'create') return `${sign} ${studentName || '（未知）'} ${val}`
    if (action === 'delete') return `撤回评价 ${studentName || '（未知）'} ${val}`
  }
  if (entity === 'class') {
    const cls = b.class || a.class || b
    const className = nameOf(cls, 'name') || '（未知班级）'
    const count = Number(b.studentCount != null ? b.studentCount : a.studentCount) || 0
    if (action === 'delete') return `删除班级 ${className}（${count} 名学生）`
    if (action === 'clear') return `清空班级学生 ${className}（${count} 名）`
    if (action === 'create') return `新建班级 ${className}`
    if (action === 'update') return `修改班级 ${className}`
  }
  return `${actionLabel(action)}${entityLabel(entity)}`
}

function rowToItem(row) {
  const before = safeParse(row.before_json)
  const after = safeParse(row.after_json)
  return {
    id: row.id,
    action: row.action,
    entity: row.entity,
    entityId: row.entity_id,
    summary: buildSummary(row.action, row.entity, before, after),
    createdAt: Number(row.created_at) || 0,
    undone: Number(row.undone) === 1
  }
}

// 校验日志归属：能拿到班级就核班级所有者；班级已被删则退化为核日志 user_id
function assertOwnership(log, req) {
  let cls = null
  if (log.class_id) {
    cls = db.prepare('SELECT id, user_id FROM classes WHERE id = ?').get(log.class_id)
  }
  if (cls) {
    return cls.user_id === req.userId
  }
  if (log.class_id && log.user_id) {
    return log.user_id === req.userId
  }
  return !!log.user_id && log.user_id === req.userId
}

// 学生写操作后：广播列表变化
function broadcastStudentsChanged(classId) {
  if (classId) broadcast('students_changed', { classId, reason: 'undo' })
}

function loadStudent(studentId) {
  return db.prepare('SELECT * FROM students WHERE id = ?').get(studentId)
}

// 事务内：把学生分值回退（与 evaluations 撤回路径同构），只写库，不广播
function adjustStudentPoints(studentId, delta) {
  db.prepare('UPDATE students SET total_points = total_points + ? WHERE id = ?').run(delta, studentId)
  const updated = loadStudent(studentId)
  if (!updated) return null
  // 设计约定：宠物经验 = 累计积分（不小于 0）
  const newExp = Math.max(0, updated.total_points)
  const newLevel = calculateLevel(newExp)
  const oldLevel = updated.pet_level
  db.prepare('UPDATE students SET pet_exp = ?, pet_level = ? WHERE id = ?').run(newExp, newLevel, studentId)
  return { updated, oldLevel, newLevel, newExp }
}

// 列表：GET /api/undo?classId=&limit=50
router.get('/', authMiddleware, (req, res) => {
  try {
    const classId = typeof req.query.classId === 'string' ? req.query.classId : ''
    const limit = Math.min(MAX_LIMIT, Math.max(1, parseInt(req.query.limit, 10) || DEFAULT_LIMIT))
    const offset = Math.max(0, parseInt(req.query.offset, 10) || 0)

    let where = 'WHERE 1=1'
    const params = []
    const countParams = []

    if (classId) {
      const cls = db.prepare('SELECT id, user_id FROM classes WHERE id = ?').get(classId)
      if (!cls) return res.status(404).json({ error: '班级不存在' })
      if (cls.user_id !== req.userId) return res.status(403).json({ error: '无权访问此班级' })
      where += ' AND class_id = ?'
      params.push(classId)
      countParams.push(classId)
    } else {
      where += ' AND user_id = ?'
      params.push(req.userId)
      countParams.push(req.userId)
    }

    const total = (db.prepare(`SELECT COUNT(*) AS total FROM undo_log ${where}`).get(...countParams) || {}).total || 0
    const rows = db.prepare(`SELECT * FROM undo_log ${where} ORDER BY created_at DESC LIMIT ? OFFSET ?`)
      .all(...params, limit, offset)

    res.json({ items: rows.map(rowToItem), total })
  } catch (error) {
    console.error('[UNDO] 列表加载失败:', error)
    res.status(500).json({ error: '加载操作日志失败' })
  }
})

// 一键撤销：POST /api/undo/:id/revert
router.post('/:id/revert', writeAuthMiddleware, (req, res) => {
  try {
    const log = db.prepare('SELECT * FROM undo_log WHERE id = ?').get(req.params.id)
    if (!log) return res.status(404).json({ error: '操作记录不存在' })
    if (Number(log.undone) === 1) return res.status(400).json({ error: '这条操作已经撤销过了' })
    if (!assertOwnership(log, req)) return res.status(403).json({ error: '无权撤销此操作' })

    const before = safeParse(log.before_json)
    const after = safeParse(log.after_json)
    const key = `${log.action}/${log.entity}`

    let summary = ''
    let result = null

    if (key === 'delete/student') {
      if (!before || !before.id) throw new Error('缺少学生快照')
      const cls = db.prepare('SELECT id, name, user_id FROM classes WHERE id = ?').get(before.class_id || log.class_id)
      if (!cls) return res.status(400).json({ error: '原班级已不存在，无法恢复学生' })
      if (cls.user_id !== req.userId) return res.status(403).json({ error: '无权恢复此学生' })
      const exists = db.prepare('SELECT id FROM students WHERE id = ?').get(before.id)
      if (exists) return res.status(400).json({ error: '该学生已存在，无需恢复' })
      db.transaction(() => {
        insertRowFiltered('students', before)
      })()
      summary = `已恢复学生 ${before.name || ''}`.trim()
      broadcastStudentsChanged(before.class_id || log.class_id)

    } else if (key === 'update/student') {
      if (!before || !before.id) throw new Error('缺少学生快照')
      const student = loadStudent(before.id)
      if (!student) return res.status(400).json({ error: '学生不存在或已被删除' })
      db.transaction(() => {
        db.prepare('UPDATE students SET name = ?, student_no = ? WHERE id = ?')
          .run(before.name, before.student_no != null ? before.student_no : null, before.id)
      })()
      summary = `已恢复学生 ${before.name || ''} 的信息`.trim()
      broadcastStudentsChanged(student.class_id)

    } else if (key === 'create/evaluation') {
      if (!after || !after.id) throw new Error('缺少评价快照')
      const record = db.prepare('SELECT * FROM evaluation_records WHERE id = ?').get(after.id)
      if (!record) return res.status(400).json({ error: '评价记录不存在或已被删除' })
      db.transaction(() => {
        db.prepare('DELETE FROM evaluation_records WHERE id = ?').run(record.id)
        result = adjustStudentPoints(record.student_id, -record.points)
      })()
      summary = `已撤销评价 ${record.reason || ''}`.trim()
      broadcast('revoke', {
        recordId: record.id,
        classId: record.class_id,
        studentId: record.student_id,
        studentName: result && result.updated ? result.updated.name : '',
        delta: -record.points,
        ruleName: record.reason,
        totalPoints: result && result.updated ? result.updated.total_points : 0,
        exp: result ? result.newExp : 0,
        oldLevel: result ? result.oldLevel : 1,
        newLevel: result ? result.newLevel : 1,
        levelChanged: !!result && result.newLevel !== result.oldLevel,
        graduated: false,
        ts: Date.now()
      })

    } else if (key === 'delete/evaluation') {
      if (!before || !before.id) throw new Error('缺少评价快照')
      const exists = db.prepare('SELECT id FROM evaluation_records WHERE id = ?').get(before.id)
      if (exists) return res.status(400).json({ error: '该评价记录已存在，无需恢复' })
      const student = loadStudent(before.student_id)
      if (!student) return res.status(400).json({ error: '学生不存在或已被删除' })
      db.transaction(() => {
        insertRowFiltered('evaluation_records', before)
        result = adjustStudentPoints(before.student_id, Number(before.points) || 0)
      })()
      summary = `已恢复评价 ${before.reason || ''}`.trim()
      broadcast('score', {
        classId: before.class_id,
        studentId: before.student_id,
        studentName: result && result.updated ? result.updated.name : (before.studentName || ''),
        delta: Number(before.points) || 0,
        ruleName: before.reason,
        totalPoints: result && result.updated ? result.updated.total_points : 0,
        exp: result ? result.newExp : 0,
        oldLevel: result ? result.oldLevel : 1,
        newLevel: result ? result.newLevel : 1,
        levelChanged: !!result && result.newLevel !== result.oldLevel,
        graduated: false,
        ts: Date.now()
      })

    } else if (key === 'delete/class') {
      const cls = before && before.class
      if (!cls || !cls.id) throw new Error('缺少班级快照')
      const exists = db.prepare('SELECT id FROM classes WHERE id = ?').get(cls.id)
      if (exists) return res.status(400).json({ error: '该班级已存在，无需恢复' })
      const students = Array.isArray(before.students) ? before.students : []
      const records = Array.isArray(before.records) ? before.records : []
      db.transaction(() => {
        insertRowFiltered('classes', cls)
        for (const s of students) insertRowFiltered('students', s)
        for (const record of records) {
          if (!db.prepare('SELECT id FROM evaluation_records WHERE id = ?').get(record.id)) {
            insertRowFiltered('evaluation_records', record)
          }
        }
      })()
      summary = `已恢复班级 ${cls.name || ''}（${students.length} 名学生）`.trim()
      broadcast('class_added', { class: { id: cls.id, name: cls.name, created_at: cls.created_at, updated_at: cls.updated_at } })
      broadcastStudentsChanged(cls.id)

    } else if (key === 'clear/class') {
      const students = before && Array.isArray(before.students) ? before.students : []
      if (!students.length) return res.status(400).json({ error: '没有可恢复的学生快照' })
      const classId = (before && before.classId) || log.class_id
      const cls = db.prepare('SELECT id, user_id FROM classes WHERE id = ?').get(classId)
      if (!cls) return res.status(400).json({ error: '原班级已不存在，无法恢复学生' })
      if (cls.user_id !== req.userId) return res.status(403).json({ error: '无权恢复此班级' })
      const records = Array.isArray(before.records) ? before.records : []
      let restored = 0
      db.transaction(() => {
        for (const s of students) {
          const exists = db.prepare('SELECT id FROM students WHERE id = ?').get(s.id)
          if (exists) continue
          insertRowFiltered('students', s)
          restored++
        }
        // 学生回来了，配套的评价记录也一并还原（否则"有积分没记录"）
        for (const record of records) {
          if (!db.prepare('SELECT id FROM evaluation_records WHERE id = ?').get(record.id)) {
            insertRowFiltered('evaluation_records', record)
          }
        }
      })()
      summary = `已恢复 ${restored} 名学生`
      broadcastStudentsChanged(classId)

    } else {
      return res.status(400).json({ error: '这类操作暂不支持一键撤销' })
    }

    db.prepare('UPDATE undo_log SET undone = 1 WHERE id = ?').run(log.id)
    res.json({ success: true, id: log.id, summary })
  } catch (error) {
    console.error('[UNDO] 撤销失败:', error)
    res.status(500).json({ error: '撤销失败，数据已回滚' })
  }
})

// 删除日志：DELETE /api/undo/:id
router.delete('/:id', writeAuthMiddleware, (req, res) => {
  try {
    const log = db.prepare('SELECT * FROM undo_log WHERE id = ?').get(req.params.id)
    if (!log) return res.status(404).json({ error: '操作记录不存在' })
    if (!assertOwnership(log, req)) return res.status(403).json({ error: '无权删除此记录' })
    db.prepare('DELETE FROM undo_log WHERE id = ?').run(log.id)
    res.json({ success: true })
  } catch (error) {
    console.error('[UNDO] 删除日志失败:', error)
    res.status(500).json({ error: '删除失败' })
  }
})

export default router
