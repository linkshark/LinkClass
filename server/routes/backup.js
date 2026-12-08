import fs from 'node:fs'
import path from 'node:path'
import { Router } from 'express'
import { db } from '../db.js'
import { authMiddleware, writeAuthMiddleware } from '../middleware/auth.js'

const router = Router()

// 快照落盘目录：与数据库同目录（线上即 /data），便于运维直接取用
const DATA_DIR = process.env.DB_PATH ? path.dirname(process.env.DB_PATH) : path.join(process.cwd(), 'server')


// 导出备份
router.get('/', authMiddleware, (req, res) => {
  const backup = {
    version: '1.0.0',
    exportedAt: new Date().toISOString(),
    classes: db.prepare('SELECT * FROM classes WHERE user_id = ?').all(req.userId),
    students: db.prepare(`
      SELECT s.* FROM students s
      JOIN classes c ON s.class_id = c.id
      WHERE c.user_id = ?
    `).all(req.userId),
    rules: db.prepare('SELECT * FROM evaluation_rules').all(),
    records: db.prepare(`
      SELECT er.* FROM evaluation_records er
      JOIN classes c ON er.class_id = c.id
      WHERE c.user_id = ?
    `).all(req.userId),
    badges: db.prepare(`
      SELECT b.* FROM badges b
      JOIN students s ON b.student_id = s.id
      JOIN classes c ON s.class_id = c.id
      WHERE c.user_id = ?
    `).all(req.userId),
    settings: db.prepare('SELECT * FROM settings').all()
  }
  res.setHeader('Content-Disposition', `attachment; filename="pet-garden-backup-${Date.now()}.json"`)
  res.json(backup)
})

// 导入备份（破坏性覆盖：只覆盖当前账号下的班级/学生/记录，其它账号不受影响）
// 2026-12-04 加固三件事，保证"点错了也能救回来"：
//   ① 覆盖前自动在服务器落一份快照 /data/pre-restore-<ts>.json（单独文件，不走 DB）；
//   ② 整个覆盖过程放进一个 SQLite 事务，中途任何一条失败全部回滚，不会留下半个班；
//   ③ 入参逐个校验：未知宠物 id（已被下架的）降级为未领养、等级/经验夹到合法区间、
//      学生若指向不存在的班级直接拒绝——宁可不导，也不制造坏引用。
const KNOWN_PETS = (() => {
  try {
    const catalog = JSON.parse(fs.readFileSync(new URL('../../assets/pets/catalog.json', import.meta.url), 'utf8'))
    return new Set((catalog.pets || []).map((p) => p.id))
  } catch (error) {
    console.warn('[RESTORE] 读不到 catalog，未知宠物一律降级为未领养:', error.message)
    return new Set()
  }
})()

function normalizeLevel(value) {
  const n = Number(value)
  if (!Number.isFinite(n)) return 1
  return Math.min(8, Math.max(1, Math.round(n)))
}

function normalizeExp(value, level) {
  const n = Number(value)
  if (!Number.isFinite(n) || n < 0) return 0
  // 已毕业（Lv.8）保留经验；否则夹到峰值 1100 以内，避免一条坏数据把等级算飞
  return level >= 8 ? Math.round(n) : Math.min(Math.round(n), 1100)
}

export function restoreBackup(req, res) {
  const { classes, students, rules, records, badges, version } = req.body || {}

  if (!Array.isArray(classes) || !Array.isArray(students)) {
    return res.status(400).json({ error: '备份文件格式不对：缺少 classes / students 数组' })
  }
  if (classes.length === 0) {
    return res.status(400).json({ error: '备份里没有任何班级，拒绝导入（会清空现有数据）' })
  }

  const classIds = new Set(classes.map((c) => c && c.id).filter(Boolean))
  const badStudents = students.filter((s) => !s || !s.id || !classIds.has(s.class_id))
  if (badStudents.length > 0) {
    return res.status(400).json({
      error: `有 ${badStudents.length} 名学生找不到所属班级（class_id 不匹配），为避免坏数据已中止；请确认导入的是本系统的完整备份`
    })
  }

  // ① 覆盖前快照（仅当前账号的数据，落成独立文件，运维可直接 cp 回来）
  const stamp = new Date().toISOString().replace(/[:.]/g, '-')
  const snapshotPath = path.join(DATA_DIR, `pre-restore-${stamp}.json`)
  try {
    const snapshot = {
      version: version || '1.0.0',
      exportedAt: new Date().toISOString(),
      reason: 'restore-auto-snapshot',
      classes: db.prepare('SELECT * FROM classes WHERE user_id = ?').all(req.userId),
      students: db.prepare(`SELECT s.* FROM students s JOIN classes c ON s.class_id = c.id WHERE c.user_id = ?`).all(req.userId),
      records: db.prepare(`SELECT er.* FROM evaluation_records er JOIN classes c ON er.class_id = c.id WHERE c.user_id = ?`).all(req.userId),
      badges: db.prepare(`SELECT b.* FROM badges b JOIN students s ON b.student_id = s.id JOIN classes c ON s.class_id = c.id WHERE c.user_id = ?`).all(req.userId)
    }
    fs.writeFileSync(snapshotPath, JSON.stringify(snapshot))
  } catch (error) {
    // 快照失败就不许覆盖——这是最后一道保险
    console.error('[RESTORE] 快照写入失败，已中止导入:', error)
    return res.status(500).json({ error: '服务器无法写入导入前快照，为避免不可恢复已中止（请检查 /data 空间）' })
  }

  let stats = { classes: 0, students: 0, records: 0, petsDowngraded: 0 }
  try {
    const run = db.transaction(() => {
      // ② 事务内先清后插：只清当前账号的数据
      // 注意 FK 已开启，必须先清所有引用 students/classes 的子表（班务/档案/沟通/兑换/岗位/埋点日志等），
      // 否则只要班里用过小组/观察/档案，导入就会 FOREIGN KEY constraint failed（2026-12-07 QA 发现）
      const ownClasses = '(SELECT id FROM classes WHERE user_id = ?)'
      const ownStudents = '(SELECT s.id FROM students s JOIN classes c ON s.class_id = c.id WHERE c.user_id = ?)'
      const del = (sql) => db.prepare(sql).run(req.userId)
      del(`DELETE FROM share_links WHERE class_id IN ${ownClasses}`)
      del(`DELETE FROM share_links WHERE student_id IN ${ownStudents}`)
      del(`DELETE FROM group_members WHERE group_id IN (SELECT id FROM groups WHERE class_id IN ${ownClasses})`)
      del(`DELETE FROM groups WHERE class_id IN ${ownClasses}`)
      del(`DELETE FROM seat_layouts WHERE class_id IN ${ownClasses}`)
      del(`DELETE FROM duty_plans WHERE class_id IN ${ownClasses}`)
      del(`DELETE FROM attendance_records WHERE class_id IN ${ownClasses}`)
      del(`DELETE FROM comment_templates WHERE class_id IN ${ownClasses}`)
      del(`DELETE FROM comment_records WHERE class_id IN ${ownClasses}`)
      del(`DELETE FROM term_archives WHERE class_id IN ${ownClasses}`)
      del(`DELETE FROM class_notes WHERE class_id IN ${ownClasses}`)
      del(`DELETE FROM observations WHERE class_id IN ${ownClasses}`)
      del(`DELETE FROM student_profiles WHERE student_id IN ${ownStudents}`)
      del(`DELETE FROM ai_reports WHERE class_id IN ${ownClasses}`)
      del(`DELETE FROM ai_jobs WHERE class_id IN ${ownClasses}`)
      del(`DELETE FROM comms WHERE class_id IN ${ownClasses}`)
      del(`DELETE FROM redemptions WHERE class_id IN ${ownClasses}`)
      del(`DELETE FROM rewards WHERE class_id IN ${ownClasses}`)
      del(`DELETE FROM student_positions WHERE class_id IN ${ownClasses}`)
      del(`DELETE FROM undo_log WHERE class_id IN ${ownClasses}`)
      del(`DELETE FROM noise_events WHERE class_id IN ${ownClasses}`)
      del(`DELETE FROM quiet_challenges WHERE class_id IN ${ownClasses}`)
      del(`DELETE FROM class_achievements WHERE class_id IN ${ownClasses}`)
      del(`DELETE FROM evaluation_records WHERE class_id IN ${ownClasses}`)
      del(`DELETE FROM badges WHERE student_id IN ${ownStudents}`)
      del(`DELETE FROM students WHERE class_id IN ${ownClasses}`)
      del(`DELETE FROM classes WHERE user_id = ?`)

      const insertClass = db.prepare('INSERT INTO classes (id, user_id, name, created_at, updated_at) VALUES (?, ?, ?, ?, ?)')
      for (const c of classes) {
        insertClass.run(c.id, req.userId, c.name || '未命名班级', c.created_at || Date.now(), c.updated_at || Date.now())
        stats.classes++
      }

      const insertStudent = db.prepare('INSERT INTO students (id, class_id, name, student_no, total_points, pet_type, pet_level, pet_exp, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)')
      for (const s of students) {
        // ③ 未知宠物（已下架的）降级为未领养，而不是留一个指向不存在素材的坏引用
        let petType = s.pet_type || null
        if (petType && KNOWN_PETS.size > 0 && !KNOWN_PETS.has(petType)) {
          petType = null
          stats.petsDowngraded++
        }
        const level = petType ? normalizeLevel(s.pet_level) : 1
        const exp = petType ? normalizeExp(s.pet_exp, level) : 0
        insertStudent.run(
          s.id, s.class_id, s.name, s.student_no || null, Number(s.total_points) || 0,
          petType, level, exp, s.created_at || Date.now()
        )
        stats.students++
      }

      if (Array.isArray(rules)) {
        const insertRule = db.prepare('INSERT OR IGNORE INTO evaluation_rules (id, name, points, category, is_custom, created_at) VALUES (?, ?, ?, ?, ?, ?)')
        for (const r of rules) {
          if (!r || !r.is_custom) continue
          insertRule.run(r.id, r.name, Number(r.points) || 0, r.category || '其他', 1, r.created_at || Date.now())
        }
      }

      if (Array.isArray(records)) {
        const insertRecord = db.prepare('INSERT INTO evaluation_records (id, class_id, student_id, points, reason, category, timestamp) VALUES (?, ?, ?, ?, ?, ?, ?)')
        const studentIds = new Set(students.map((s) => s.id))
        for (const r of records) {
          // 记录必须挂在本班学生上，否则外键/统计会出错
          if (!r || !studentIds.has(r.student_id) || !classIds.has(r.class_id)) continue
          insertRecord.run(r.id, r.class_id, r.student_id, Number(r.points) || 0, r.reason || '', r.category || '其他', r.timestamp || Date.now())
          stats.records++
        }
      }

      if (Array.isArray(badges)) {
        const insertBadge = db.prepare('INSERT INTO badges (id, student_id, pet_type, earned_at) VALUES (?, ?, ?, ?)')
        const studentIds = new Set(students.map((s) => s.id))
        for (const b of badges) {
          if (!b || !studentIds.has(b.student_id)) continue
          insertBadge.run(b.id, b.student_id, b.pet_type, b.earned_at || Date.now())
        }
      }
    })
    run()
  } catch (error) {
    console.error('[RESTORE] 导入失败，事务已回滚:', error)
    return res.status(500).json({ error: `导入失败已回滚：${error.message}` })
  }

  console.log('[RESTORE] 导入完成', JSON.stringify(stats), '快照:', snapshotPath)
  res.json({
    success: true,
    message: `导入成功：${stats.classes} 个班级 / ${stats.students} 名学生 / ${stats.records} 条评价`,
    stats,
    snapshot: path.basename(snapshotPath)
  })
}

// 两个入口都通：POST /api/backup（老调用）与 POST /api/restore（前端在用；此前 index.js 从未
// 挂载过这个路径，"导入"一直 404 —— 这才是当初屏蔽它的真正原因，2026-12-04 修）
router.post('/', writeAuthMiddleware, restoreBackup)

export default router
