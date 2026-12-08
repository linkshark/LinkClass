// 级联删除（事务）：foreign_keys=1 下按 badges → evaluation_records → students → classes 顺序
// 独立成模块便于单测（server/utils/cleanup.test.js）
import { db } from '../db.js'

// 删除学生：先清徽章/评价记录，再删学生
export const deleteStudentCascade = db.transaction((studentId) => {
  // 家长分享链接也引用 student_id，必须在删学生前清掉（否则 FK 约束直接 500）
  db.prepare('DELETE FROM share_links WHERE student_id = ?').run(studentId)
  db.prepare('DELETE FROM attendance_records WHERE student_id = ?').run(studentId)
  db.prepare('DELETE FROM comment_records WHERE student_id = ?').run(studentId)
  db.prepare('DELETE FROM student_profiles WHERE student_id = ?').run(studentId)
  db.prepare('DELETE FROM observations WHERE student_id = ?').run(studentId)
  db.prepare('DELETE FROM ai_reports WHERE student_id = ?').run(studentId)
  db.prepare('DELETE FROM comms WHERE student_id = ?').run(studentId)
  db.prepare('DELETE FROM redemptions WHERE student_id = ?').run(studentId)
  db.prepare('DELETE FROM student_positions WHERE student_id = ?').run(studentId)
  // 班务层：小组关系行引用 student_id，删学生前必须清（否则 FK 500）
  db.prepare('DELETE FROM group_members WHERE student_id = ?').run(studentId)
  db.prepare('DELETE FROM badges WHERE student_id = ?').run(studentId)
  db.prepare('DELETE FROM evaluation_records WHERE student_id = ?').run(studentId)
  db.prepare('DELETE FROM students WHERE id = ?').run(studentId)
})

// 删除班级：清班级内学生的徽章/评价记录 → 学生 → 班级
export const deleteClassCascade = db.transaction((classId) => {
  db.prepare('DELETE FROM share_links WHERE class_id = ?').run(classId)
  db.prepare('DELETE FROM attendance_records WHERE class_id = ?').run(classId)
  db.prepare('DELETE FROM comment_templates WHERE class_id = ?').run(classId)
  db.prepare('DELETE FROM comment_records WHERE class_id = ?').run(classId)
  db.prepare('DELETE FROM term_archives WHERE class_id = ?').run(classId)
  db.prepare('DELETE FROM class_notes WHERE class_id = ?').run(classId)
  db.prepare('DELETE FROM student_profiles WHERE student_id IN (SELECT id FROM students WHERE class_id = ?)').run(classId)
  db.prepare('DELETE FROM observations WHERE class_id = ?').run(classId)
  db.prepare('DELETE FROM ai_reports WHERE class_id = ?').run(classId)
  db.prepare('DELETE FROM undo_log WHERE class_id = ?').run(classId)
  db.prepare('DELETE FROM comms WHERE class_id = ?').run(classId)
  db.prepare('DELETE FROM redemptions WHERE class_id = ?').run(classId)
  db.prepare('DELETE FROM rewards WHERE class_id = ?').run(classId)
  db.prepare('DELETE FROM student_positions WHERE class_id = ?').run(classId)
  db.prepare('DELETE FROM ai_jobs WHERE class_id = ?').run(classId)
  db.prepare('DELETE FROM noise_events WHERE class_id = ?').run(classId)
  db.prepare('DELETE FROM quiet_challenges WHERE class_id = ?').run(classId)
  db.prepare('DELETE FROM class_achievements WHERE class_id = ?').run(classId)
  db.prepare('DELETE FROM share_links WHERE student_id IN (SELECT id FROM students WHERE class_id = ?)').run(classId)
  db.prepare('DELETE FROM badges WHERE student_id IN (SELECT id FROM students WHERE class_id = ?)').run(classId)
  db.prepare('DELETE FROM evaluation_records WHERE class_id = ?').run(classId)

  // 班务层三张新表（小组 / 座位 / 值日）：都带 class_id 外键，
  // 也要在学生之前清掉 group_members（它同时引用 students(id)）
  db.prepare('DELETE FROM group_members WHERE student_id IN (SELECT id FROM students WHERE class_id = ?)').run(classId)
  db.prepare('DELETE FROM group_members WHERE group_id IN (SELECT id FROM groups WHERE class_id = ?)').run(classId)
  db.prepare('DELETE FROM groups WHERE class_id = ?').run(classId)
  db.prepare('DELETE FROM seat_layouts WHERE class_id = ?').run(classId)
  db.prepare('DELETE FROM duty_plans WHERE class_id = ?').run(classId)

  db.prepare('DELETE FROM students WHERE class_id = ?').run(classId)
  db.prepare('DELETE FROM classes WHERE id = ?').run(classId)
})
