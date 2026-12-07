import { describe, it, expect, beforeAll, afterAll } from 'vitest'
import { unlinkSync } from 'fs'

// 级联删除单测（task-17 验收：带记录/带徽章的班级与学生删除）
// 用独立临时 DB（DB_PATH 须在 db.js 模块加载前设置 → 顶层 await import）
const TMP_DB = `/tmp/classanimal-cleanup-test-${Date.now()}.db`
process.env.DB_PATH = TMP_DB

const { initDb, db } = await import('./db.js')
const { deleteClassCascade, deleteStudentCascade } = await import('./utils/cleanup.js')

beforeAll(() => {
  initDb()
  const now = Date.now()
  db.prepare('INSERT INTO users (id, username, password_hash, is_guest, created_at) VALUES (?, ?, ?, 0, ?)').run('u1', 'tester', '', now)
  db.prepare('INSERT INTO classes (id, user_id, name, created_at, updated_at) VALUES (?, ?, ?, ?, ?)').run('c1', 'u1', '测试班', now, now)
  db.prepare('INSERT INTO students (id, class_id, name, total_points, pet_type, pet_level, pet_exp, created_at) VALUES (?, ?, ?, ?, ?, 1, 0, ?)').run('s1', 'c1', '带徽章生', 100, 'shiba', now)
  db.prepare('INSERT INTO students (id, class_id, name, total_points, pet_type, pet_level, pet_exp, created_at) VALUES (?, ?, ?, ?, ?, 1, 0, ?)').run('s2', 'c1', '普通生', 5, null, now)
  // 评价记录 + 毕业徽章（FK 依赖）
  db.prepare('INSERT INTO evaluation_records (id, class_id, student_id, points, reason, category, timestamp) VALUES (?, ?, ?, 3, ?, ?, ?)').run('r1', 'c1', 's1', '测试', '学习', now)
  db.prepare('INSERT INTO badges (id, student_id, pet_type, earned_at) VALUES (?, ?, ?, ?)').run('b1', 's1', 'shiba', now)
  // 家长分享链接同样带 FK：漏了就会在删学生/删班级时炸 FOREIGN KEY（2026-12-05 实测踩到）
  db.prepare('INSERT INTO share_links (token, student_id, class_id, created_at, expires_at, revoked) VALUES (?, ?, ?, ?, ?, 0)').run('tok_test', 's1', 'c1', now, now + 86400000)
  // 班务层三张新表：删班/删生必须一并清掉（2026-12-07 班务层 v1）
  db.prepare('INSERT INTO groups (id, class_id, name, color, created_at) VALUES (?, ?, ?, ?, ?)').run('g1', 'c1', '第1组', '#FF9F43', now)
  db.prepare('INSERT INTO group_members (group_id, student_id) VALUES (?, ?)').run('g1', 's1')
  db.prepare('INSERT INTO seat_layouts (id, class_id, rows, cols, seats_json, updated_at) VALUES (?, ?, 2, 2, ?, ?)').run('seat1', 'c1', '[]', now)
  db.prepare('INSERT INTO duty_plans (id, class_id, groups_json, start_date, rotate_days, updated_at) VALUES (?, ?, ?, ?, 1, ?)').run('duty1', 'c1', '[]', now, now)
  // 班务层 v2 五张表：删班/删生必须一并清掉
  db.prepare('INSERT INTO attendance_records (id, class_id, student_id, date, status, note, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?)').run('att1', 'c1', 's1', '2026-12-07', 'late', null, now, now)
  db.prepare('INSERT INTO comment_templates (id, class_id, category, content, created_at) VALUES (?, ?, ?, ?, ?)').run('tpl1', 'c1', '学习', 'x', now)
  db.prepare('INSERT INTO comment_records (id, class_id, student_id, period, content, created_at) VALUES (?, ?, ?, ?, ?, ?)').run('cmt1', 'c1', 's1', '期末', 'y', now)
  db.prepare('INSERT INTO term_archives (id, class_id, name, snapshot_json, created_at) VALUES (?, ?, ?, ?, ?)').run('term1', 'c1', '2026秋', '{}', now)
  db.prepare('INSERT INTO class_notes (id, class_id, type, title, content, date, created_at) VALUES (?, ?, ?, ?, ?, ?, ?)').run('note1', 'c1', '班会', 't', 'c', '2026-12-07', now)
})

afterAll(() => {
  db.close()
  try { unlinkSync(TMP_DB) } catch { /* ignore */ }
})

describe('级联删除', () => {
  it('删除带徽章+记录的学生不报 FK 错误且清干净', () => {
    expect(() => deleteStudentCascade('s1')).not.toThrow()
    expect(db.prepare('SELECT COUNT(*) c FROM students WHERE id = ?').get('s1').c).toBe(0)
    expect(db.prepare('SELECT COUNT(*) c FROM badges WHERE student_id = ?').get('s1').c).toBe(0)
    expect(db.prepare('SELECT COUNT(*) c FROM evaluation_records WHERE student_id = ?').get('s1').c).toBe(0)
    expect(db.prepare('SELECT COUNT(*) c FROM share_links WHERE student_id = ?').get('s1').c).toBe(0)
    expect(db.prepare('SELECT COUNT(*) c FROM group_members WHERE student_id = ?').get('s1').c).toBe(0)
    expect(db.prepare('SELECT COUNT(*) c FROM attendance_records WHERE student_id = ?').get('s1').c).toBe(0)
    expect(db.prepare('SELECT COUNT(*) c FROM comment_records WHERE student_id = ?').get('s1').c).toBe(0)
  })

  it('删除带学生的班级事务级联清干净', () => {
    expect(() => deleteClassCascade('c1')).not.toThrow()
    expect(db.prepare('SELECT COUNT(*) c FROM classes WHERE id = ?').get('c1').c).toBe(0)
    expect(db.prepare('SELECT COUNT(*) c FROM students WHERE class_id = ?').get('c1').c).toBe(0)
    expect(db.prepare('SELECT COUNT(*) c FROM groups WHERE class_id = ?').get('c1').c).toBe(0)
    expect(db.prepare('SELECT COUNT(*) c FROM group_members').get().c).toBe(0)
    expect(db.prepare('SELECT COUNT(*) c FROM seat_layouts WHERE class_id = ?').get('c1').c).toBe(0)
    expect(db.prepare('SELECT COUNT(*) c FROM duty_plans WHERE class_id = ?').get('c1').c).toBe(0)
    expect(db.prepare('SELECT COUNT(*) c FROM attendance_records WHERE class_id = ?').get('c1').c).toBe(0)
    expect(db.prepare('SELECT COUNT(*) c FROM comment_templates WHERE class_id = ?').get('c1').c).toBe(0)
    expect(db.prepare('SELECT COUNT(*) c FROM comment_records WHERE class_id = ?').get('c1').c).toBe(0)
    expect(db.prepare('SELECT COUNT(*) c FROM term_archives WHERE class_id = ?').get('c1').c).toBe(0)
    expect(db.prepare('SELECT COUNT(*) c FROM class_notes WHERE class_id = ?').get('c1').c).toBe(0)
    expect(db.prepare('SELECT COUNT(*) c FROM evaluation_records WHERE class_id = ?').get('c1').c).toBe(0)
    expect(db.prepare('SELECT COUNT(*) c FROM badges').get().c).toBe(0)
  })
})
