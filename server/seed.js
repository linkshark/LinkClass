// 种子数据脚本：初始化 1 个班级 + 40 名学生（幂等，可重复运行）
// 用法：node server/seed.js  （先确保数据库可访问，无需服务器运行）
import { v4 as uuidv4 } from 'uuid'
import { initDb, db } from './db.js'

// 二年级 1 班测试花名册（40 人）
const CLASS_NAME = '二年级1班'
const STUDENT_NAMES = [
  '张伟', '李娜', '王芳', '刘洋', '陈静', '杨帆', '赵磊', '黄敏', '周强', '吴丽',
  '徐涛', '孙悦', '马丽', '朱军', '胡斌', '郭燕', '何平', '高翔', '林悦', '罗成',
  '郑爽', '梁宇', '谢婷', '宋佳', '唐磊', '韩雪', '冯军', '董洁', '萧然', '程琳',
  '曹阳', '袁芳', '邓超', '许晴', '傅雷', '沈洁', '曾光', '彭雪', '吕洋', '苏晴'
]

initDb()

// 确保 guest 用户存在（与 index.js 启动逻辑一致）
const guest = db.prepare('SELECT id FROM users WHERE username = ?').get('guest')
if (!guest) {
  db.prepare('INSERT INTO users (id, username, password_hash, is_guest, created_at) VALUES (?, ?, ?, ?, ?)')
    .run(uuidv4(), 'guest', '', 1, Date.now())
  console.log('✅ 创建默认游客用户')
}
const guestId = db.prepare('SELECT id FROM users WHERE username = ?').get('guest').id

// 找或建班级
let cls = db.prepare('SELECT * FROM classes WHERE name = ? AND user_id = ?').get(CLASS_NAME, guestId)
if (!cls) {
  const now = Date.now()
  cls = { id: uuidv4(), name: CLASS_NAME, user_id: guestId, created_at: now, updated_at: now }
  db.prepare('INSERT INTO classes (id, user_id, name, created_at, updated_at) VALUES (?, ?, ?, ?, ?)')
    .run(cls.id, guestId, cls.name, now, now)
  console.log(`✅ 创建班级：${cls.name}`)
} else {
  console.log(`ℹ️ 班级已存在：${cls.name}（${cls.id}）`)
}

// 找或补学生（按名字去重，可重复运行）
const existing = db.prepare('SELECT name, COUNT(*) AS c FROM students WHERE class_id = ? GROUP BY name').all(cls.id)
const haveNames = new Set(existing.map(r => r.name))
const toAdd = STUDENT_NAMES.filter(n => !haveNames.has(n))
if (toAdd.length === 0) {
  console.log(`ℹ️ 学生已足量：${existing.length} 人，跳过导入`)
} else {
  const insert = db.prepare('INSERT INTO students (id, class_id, name, student_no, total_points, pet_type, pet_level, pet_exp, created_at) VALUES (?, ?, ?, ?, 0, NULL, 1, 0, ?)')
  const seed = db.transaction(() => {
    toAdd.forEach((name, i) => {
      insert.run(uuidv4(), cls.id, name, String(i + 1).padStart(2, '0'), Date.now())
    })
  })
  seed()
  console.log(`✅ 导入 ${toAdd.length} 名学生`)
}

const total = db.prepare('SELECT COUNT(*) AS c FROM students WHERE class_id = ?').get(cls.id).c
console.log(`🎉 完成：班级「${CLASS_NAME}」现有 ${total} 名学生`)
db.close()
