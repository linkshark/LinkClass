import { writeFileSync } from 'node:fs'
import { dirname, join, basename } from 'node:path'
import { Router } from 'express'
import { v4 as uuidv4 } from 'uuid'
import { db } from '../db.js'
import { authMiddleware, writeAuthMiddleware } from '../middleware/auth.js'
import { broadcast } from '../realtime.js'
import { deleteClassCascade } from '../utils/cleanup.js'
import { recordUndo } from '../utils/undo.js'

const router = Router()

// 获取班级列表（只返回当前用户的班级）
router.get('/', authMiddleware, (req, res) => {
  // 管理员：返回所有班级，并带所有者信息（前端在选择器里显示「班级（老师）」）。
  // 普通用户：只返回自己的班级（原行为不变）。
  if (req.isAdmin) {
    const rows = db.prepare(`
      SELECT c.*, u.username AS owner_name, u.email AS owner_email
      FROM classes c LEFT JOIN users u ON c.user_id = u.id
      ORDER BY c.created_at DESC
    `).all()
    const mine = req.actualUserId || req.userId
    return res.json({
      classes: rows.map((r) => ({
        ...r,
        ownerName: r.owner_name || '未知',
        ownerEmail: r.owner_email || null,
        isMine: r.user_id === mine
      })),
      adminView: true
    })
  }
  const classes = db.prepare('SELECT * FROM classes WHERE user_id = ? ORDER BY created_at DESC').all(req.userId)
  res.json({ classes })
})

// 创建班级（关联当前用户）
const cleanClassName = (v) => (typeof v === 'string' ? v.replace(/[\u0000-\u001F\u007F]/g, '').trim().slice(0, 30) : '')

router.post('/', writeAuthMiddleware, (req, res) => {
  let { name } = req.body
  name = cleanClassName(name)
  if (!name) {
    return res.status(400).json({ error: '班级名称不能为空（1-30 个字）' })
  }
  // 防重名（同一用户下）
  const dup = db.prepare('SELECT id FROM classes WHERE user_id = ? AND name = ?').get(req.userId, name.trim())
  if (dup) {
    return res.status(400).json({ error: '已存在同名班级' })
  }
  const id = uuidv4()
  const now = Date.now()

  db.prepare('INSERT INTO classes (id, user_id, name, created_at, updated_at) VALUES (?, ?, ?, ?, ?)')
    .run(id, req.userId, name.trim(), now, now)

  // 实时广播：班级创建
  broadcast('class_added', { class: { id, name: name.trim(), created_at: now, updated_at: now } })

  res.json({ id, user_id: req.userId, name: name.trim(), created_at: now, updated_at: now })
})

// 更新班级
router.put('/:id', writeAuthMiddleware, (req, res) => {
  // 注意：这里必须用 let —— 原来是 const 却又 name = name.trim()，赋值给常量会抛 TypeError，
  // 表现就是"重命名班级"永远 500（2026-12-06 回归测试抓到）
  let { name } = req.body
  const classInfo = db.prepare('SELECT user_id FROM classes WHERE id = ?').get(req.params.id)

  if (!classInfo) {
    return res.status(404).json({ error: '班级不存在' })
  }
  if (classInfo.user_id !== req.userId) {
    return res.status(403).json({ error: '无权修改' })
  }
  if (typeof name !== 'string' || !name.trim()) {
    return res.status(400).json({ error: '班级名不能为空' })
  }
  name = name.trim()
  if (name.length > 30) {
    return res.status(400).json({ error: '班级名最多 30 个字' })
  }
  const dup = db.prepare('SELECT id FROM classes WHERE user_id = ? AND name = ? AND id != ?').get(req.userId, name, req.params.id)
  if (dup) {
    return res.status(400).json({ error: '已存在同名班级' })
  }

  const now = Date.now()
  db.prepare('UPDATE classes SET name = ?, updated_at = ? WHERE id = ?').run(name, now, req.params.id)

  // 实时广播：班级重命名
  broadcast('class_updated', { classId: req.params.id, name })

  res.json({ success: true })
})

// 清空班级学生（保留班级本身）：给"开学把演示名单换成本班真实名单"用
// 安全设计：先落一份服务器快照，再在一个事务里清干净，老师点错了也能救回来
router.delete('/:id/students', writeAuthMiddleware, (req, res) => {
  try {
    const cls = db.prepare('SELECT id, name, user_id FROM classes WHERE id = ?').get(req.params.id)
    if (!cls) return res.status(404).json({ error: '班级不存在' })
    if (cls.user_id !== req.userId) return res.status(403).json({ error: '无权修改' })

    const stu = db.prepare('SELECT * FROM students WHERE class_id = ?').all(cls.id)
    if (!stu.length) return res.json({ success: true, cleared: 0, snapshot: null })

    // ① 快照（只存本班数据，方便按需找回）
    const DATA_DIR = process.env.DB_PATH ? dirname(process.env.DB_PATH) : join(process.cwd(), 'server')
    const stamp = new Date().toISOString().replace(/[:.]/g, '-')
    const snapshotPath = join(DATA_DIR, `pre-clear-${stamp}.json`)
    try {
      const snapshot = {
        reason: 'clear-class-students',
        class: cls,
        students: stu,
        records: db.prepare('SELECT * FROM evaluation_records WHERE class_id = ?').all(cls.id),
        badges: db.prepare(`SELECT b.* FROM badges b JOIN students s ON b.student_id = s.id WHERE s.class_id = ?`).all(cls.id)
      }
      writeFileSync(snapshotPath, JSON.stringify(snapshot))
    } catch (error) {
      console.error('[CLEAR] 快照写入失败，已中止:', error)
      return res.status(500).json({ error: '无法写入清空前快照，为避免不可恢复已中止' })
    }

    // ② 事务清理（顺序照顾 FK：share_links → badges → records → students）
    // 撤销中心：清点要在清理前取，否则记录已被事务删空
    const undoRecords = db.prepare('SELECT * FROM evaluation_records WHERE class_id = ?').all(cls.id)
    const run = db.transaction(() => {
      db.prepare('DELETE FROM share_links WHERE class_id = ?').run(cls.id)
      db.prepare('DELETE FROM share_links WHERE student_id IN (SELECT id FROM students WHERE class_id = ?)').run(cls.id)
      db.prepare('DELETE FROM badges WHERE student_id IN (SELECT id FROM students WHERE class_id = ?)').run(cls.id)
      db.prepare('DELETE FROM evaluation_records WHERE class_id = ?').run(cls.id)
      db.prepare('DELETE FROM students WHERE class_id = ?').run(cls.id)
    })
    run()

    // 撤销中心：清空可整体回退（before 存学生整行快照）
    recordUndo({ classId: cls.id, userId: req.userId, actor: req.actorId, action: 'clear', entity: 'class', entityId: cls.id, before: { classId: cls.id, className: cls.name, studentCount: stu.length, students: stu, records: undoRecords } })

    broadcast('students_changed', { classId: cls.id, reason: 'clear' })
    res.json({ success: true, cleared: stu.length, snapshot: basename(snapshotPath) })
  } catch (error) {
    console.error('[CLEAR] 清空失败:', error)
    res.status(500).json({ error: '清空失败' })
  }
})

// 删除班级
// 游客的演示班级禁止删除（可随意加分/记录，但不能把演示环境弄没）
function isGuestUser(userId) {
  try {
    const u = db.prepare('SELECT is_guest FROM users WHERE id = ?').get(userId)
    return !!(u && u.is_guest)
  } catch { return false }
}

router.delete('/:id', writeAuthMiddleware, (req, res) => {
  if (isGuestUser(req.actualUserId || req.userId)) {
    return res.status(403).json({ error: 'guest_is_demo', message: '演示班级不能删除；想体验真实使用请注册账号' })
  }
  const classInfo = db.prepare('SELECT user_id FROM classes WHERE id = ?').get(req.params.id)

  if (!classInfo) {
    return res.status(404).json({ error: '班级不存在' })
  }
  if (classInfo.user_id !== req.userId) {
    return res.status(403).json({ error: '无权删除' })
  }

  // 服务端二次确认：必须回传班级名，防误点/脚本误删（前端 UI 确认只是第一道）
  const cls = db.prepare('SELECT name FROM classes WHERE id = ?').get(req.params.id)
  const confirmName = String((req.body && req.body.confirm) || req.query.confirm || '').trim()
  if (!confirmName) {
    return res.status(400).json({ error: '删除班级需要二次确认：请回传 confirm=班级名', requiresConfirm: true, className: cls ? cls.name : '' })
  }
  if (confirmName !== String(cls && cls.name)) {
    return res.status(400).json({ error: '班级名不匹配，已取消删除', requiresConfirm: true })
  }

  // 撤销中心：级联删除前先取快照（班级行 + 学生整行 + 评价记录），删完再写日志。
  // 注意顺序：cleanup.js 的 deleteClassCascade 里有 DELETE FROM undo_log WHERE class_id = ?，
  // 若先写日志会被级联一并清掉，回收站里就永远救不回被删的班。
  const undoClassRow = db.prepare('SELECT * FROM classes WHERE id = ?').get(req.params.id)
  const undoStudents = db.prepare('SELECT * FROM students WHERE class_id = ?').all(req.params.id)
  const undoRecords = db.prepare('SELECT * FROM evaluation_records WHERE class_id = ?').all(req.params.id)

  // 事务级联：badges → evaluation_records → students → classes（task-17）
  deleteClassCascade(req.params.id)

  recordUndo({ classId: req.params.id, userId: req.userId, actor: req.actorId, action: 'delete', entity: 'class', entityId: req.params.id, before: { class: undoClassRow, studentCount: undoStudents.length, students: undoStudents, records: undoRecords } })

  // 实时广播：班级删除
  broadcast('class_removed', { classId: req.params.id })

  res.json({ success: true })
})

export default router
