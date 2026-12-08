// 演示班级种子数据（2026-12-08）
// 目的：游客进来就能看到/操作一个"像真的"班级，而不是空系统。
// 规则：只在 guest 用户名下、且 guest 还没有任何班级时执行一次；不影响真实用户数据。
import { randomUUID } from 'node:crypto'
import { db } from './db.js'
import { calculateLevel } from './utils/level.js'

const NAMES = [
  '王子墨', '李梓涵', '张一诺', '刘思远', '陈雨桐', '杨浩然', '赵欣怡', '黄子轩',
  '周可欣', '吴泽宇', '徐若曦', '孙嘉懿', '马晨曦', '朱一鸣', '胡诗涵', '郭博文',
  '何雨泽', '高梓萱', '林书瑶', '罗天佑', '郑子涵', '梁思琪', '谢明轩', '宋佳怡',
  '唐一航', '许欣妍', '韩子睿', '冯语彤', '邓浩宇', '曹梦琪', '彭俊熙', '曾乐怡',
  '萧子谦', '田悦然', '董家豪', '袁雨萌', '潘子涵', '蒋思彤', '蔡文博', '余诗琪'
]
// 只用素材库里真实存在的宠物 id（之前的 guang-zhan-shi/dango-egg 是旧名，会导致图片裂开）
const PETS = [
  'shiba', 'corgi', 'unicorn', 'alpaca', 'long-sanjiao', 'fenghuang',
  'xiezhi', 'angora-rabbit', 'husky', 'samoyed'
]
const REASONS = [
  ['课堂积极发言', 2, '学习'], ['作业完成优秀', 3, '学习'], ['帮助同学', 2, '行为'],
  ['主动打扫卫生', 2, '健康'], ['美术作品展示', 2, '文艺'], ['坚持运动', 2, '健康'],
  ['迟到', -1, '行为'], ['未完成作业', -2, '学习']
]
const OBS = [
  ['moral', '主动帮同桌捡起掉落的文具', 1], ['academic', '数学课上主动讲了自己的解法', 1],
  ['physical', '课间跳绳比上周多跳了 20 个', 1], ['aesthetic', '美术课的作品被贴在展示栏', 1],
  ['labor', '值日时把黑板擦得很干净', 1], ['moral', '小组活动时不太愿意参与', -1]
]

function uuid() {
  return randomUUID()
}

export function seedDemoClass() {
  try {
    const guest = db.prepare("SELECT id FROM users WHERE username = 'guest'").get()
    if (!guest) return { seeded: false, reason: 'no-guest' }
    const existing = db.prepare('SELECT COUNT(*) c FROM classes WHERE user_id = ?').get(guest.id).c
    if (existing > 0) return { seeded: false, reason: 'already-has-class' }

    const now = Date.now()
    const DAY = 24 * 60 * 60 * 1000
    const classId = uuid()
    const className = '二年级(3)班 · 演示'

    const run = db.transaction(() => {
      db.prepare('INSERT INTO classes (id, user_id, name, created_at, updated_at) VALUES (?, ?, ?, ?, ?)')
        .run(classId, guest.id, className, now, now)

      const insertStudent = db.prepare(`
        INSERT INTO students (id, class_id, name, student_no, total_points, pet_type, pet_level, pet_exp, created_at, is_demo)
        VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, 0)
      `)
      const insertEval = db.prepare(`
        INSERT INTO evaluation_records (id, class_id, student_id, points, reason, category, timestamp)
        VALUES (?, ?, ?, ?, ?, ?, ?)
      `)
      const studentIds = []
      for (let i = 0; i < NAMES.length; i++) {
        const sid = uuid()
        studentIds.push(sid)
        const pet = PETS[i % PETS.length]
        // 先建学生（评价有 student_id 外键，必须后插）
        insertStudent.run(sid, classId, NAMES[i], String(i + 1).padStart(2, '0'), 0, pet, 1, 0, now - (30 - i % 20) * DAY)
        // 再补历史评价（4-10 条，跨最近 6 周）
        const count = 4 + (i % 7)
        for (let k = 0; k < count; k++) {
          const [reason, pts, cat] = REASONS[(i + k) % REASONS.length]
          const ts = now - (k * 3 + (i % 5)) * DAY - (i % 12) * 3600 * 1000
          insertEval.run(uuid(), classId, sid, pts, reason, cat, ts)
        }
      }

      // 评价写入后再统一次 total_points（上面 insertStudent 用的是 exp，二者一致）
      db.prepare(`
        UPDATE students SET total_points = (
          SELECT COALESCE(SUM(points), 0) FROM evaluation_records WHERE student_id = students.id
        ) WHERE class_id = ?
      `).run(classId)
      db.prepare(`
        UPDATE students SET pet_exp = MAX(0, total_points), pet_level = 1 WHERE class_id = ?
      `).run(classId)
      // 等级按经验重算（SQLite 没有 calculateLevel，逐行更新）
      for (const row of db.prepare('SELECT id, pet_exp FROM students WHERE class_id = ?').all(classId)) {
        db.prepare('UPDATE students SET pet_level = ? WHERE id = ?').run(calculateLevel(row.pet_exp), row.id)
      }

      // 今天的考勤：2 人请假、1 人迟到
      const today = new Date()
      const pad = (n) => String(n).padStart(2, '0')
      const dateStr = `${today.getFullYear()}-${pad(today.getMonth() + 1)}-${pad(today.getDate())}`
      const insertAtt = db.prepare(`
        INSERT OR REPLACE INTO attendance_records (id, class_id, student_id, date, status, note, created_at, updated_at)
        VALUES (?, ?, ?, ?, ?, ?, ?, ?)
      `)
      insertAtt.run(uuid(), classId, studentIds[1], dateStr, 'leave', '感冒请假', now, now)
      insertAtt.run(uuid(), classId, studentIds[5], dateStr, 'leave', '家里有事', now, now)
      insertAtt.run(uuid(), classId, studentIds[8], dateStr, 'late', '公交晚点', now, now)

      // 观察记录
      const insertObs = db.prepare(`
        INSERT INTO observations (id, student_id, class_id, dimension, tag, content, valence, source, created_at)
        VALUES (?, ?, ?, ?, ?, ?, ?, 'teacher', ?)
      `)
      for (let i = 0; i < 12; i++) {
        const [dim, content, valence] = OBS[i % OBS.length]
        insertObs.run(uuid(), studentIds[i], classId, dim, null, content, valence, now - i * 3600 * 1000)
      }

      // 档案
      const insertProfile = db.prepare(`
        INSERT INTO student_profiles (id, student_id, nickname, strengths, interests, personality, one_liner, seat_note, updated_at)
        VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
      `)
      const PROFILE = [
        ['小墨', '表达清晰', '阅读、下棋', '开朗，愿意主动帮忙', '班级里的小管家', '第 1 排 2 座'],
        ['涵涵', '做事细心', '画画', '安静，专注力强', '细节控', '第 2 排 1 座'],
        ['诺诺', '有责任心', '跳绳、篮球', '活泼，精力旺盛', '运动小达人', '第 3 排 4 座']
      ]
      for (let i = 0; i < PROFILE.length; i++) {
        const [nick, strength, interest, personality, oneLiner, seat] = PROFILE[i]
        insertProfile.run(uuid(), studentIds[i], nick, strength, interest, personality, oneLiner, seat, now)
      }

      // 评语
      const insertComment = db.prepare(`
        INSERT INTO comment_records (id, class_id, student_id, period, content, created_at)
        VALUES (?, ?, ?, '期末', ?, ?)
      `)
      insertComment.run(uuid(), classId, studentIds[0],
        '子墨本学期课堂参与积极，作业完成质量稳步提升，和同学相处融洽。希望下学期更主动表达自己的想法。', now)
      insertComment.run(uuid(), classId, studentIds[1],
        '梓涵做事细心，美术作品常常被展示。可以尝试在小组讨论中多发言，让更多同学听到你的想法。', now)

      // 班级记事
      const insertNote = db.prepare(`
        INSERT INTO class_notes (id, class_id, type, title, content, date, created_at)
        VALUES (?, ?, ?, ?, ?, ?, ?)
      `)
      insertNote.run(uuid(), classId, '班会', '开学第一课：安全与规则', '一起制定了班级公约，明确课间安全和值日安排。', dateStr, now)
      insertNote.run(uuid(), classId, '家访', '走访王子墨家', '了解在家阅读习惯，家长希望多给孩子表达机会。', dateStr, now)

      // 小组 / 座位 / 值日
      const groups = []
      for (let g = 0; g < 5; g++) {
        const gid = uuid()
        groups.push(gid)
        db.prepare('INSERT INTO groups (id, class_id, name, color, created_at) VALUES (?, ?, ?, ?, ?)')
          .run(gid, classId, `第${g + 1}组`, ['#FF9F43', '#26DE81', '#45AAF2', '#A55EEA', '#FD9644'][g], now)
      }
      const insertMember = db.prepare('INSERT OR IGNORE INTO group_members (group_id, student_id) VALUES (?, ?)')
      studentIds.forEach((sid, i) => insertMember.run(groups[i % 5], sid))

      const seats = studentIds.map((sid, i) => ({ index: i, studentId: sid }))
      db.prepare('INSERT INTO seat_layouts (id, class_id, rows, cols, seats_json, updated_at) VALUES (?, ?, ?, ?, ?, ?)')
        .run(uuid(), classId, 5, 8, JSON.stringify(seats), now)
      db.prepare('INSERT INTO duty_plans (id, class_id, groups_json, start_date, rotate_days, updated_at) VALUES (?, ?, ?, ?, ?, ?)')
        .run(uuid(), classId, JSON.stringify([
          { groupId: groups[0], duty: '扫地' },
          { groupId: groups[1], duty: '擦黑板' },
          { groupId: groups[2], duty: '倒垃圾' },
          { groupId: groups[3], duty: '整理讲台' },
          { groupId: groups[4], duty: '关灯锁门' }
        ]), now, 1, now)

      // 班委
      const positions = [
        ['班长', '带队整队、收发通知'], ['学习委员', '收发作业、登记完成情况'],
        ['劳动委员', '检查值日、保持教室整洁'], ['体育委员', '带队做操、器材管理'],
        ['文艺委员', '组织课前一支歌']
      ]
      const insertPos = db.prepare(`
        INSERT INTO student_positions (id, class_id, student_id, position, duty, start_date, created_at)
        VALUES (?, ?, ?, ?, ?, ?, ?)
      `)
      positions.forEach((p, i) => insertPos.run(uuid(), classId, studentIds[i + 2], p[0], p[1], dateStr, now))

      // 奖励
      const rewards = [
        ['换座位一周', 20, 3, '🎫'], ['当一天领读员', 15, 5, '📣'], ['免作业券', 30, 2, '📝'],
        ['和老师共进午餐', 50, 1, '🍱'], ['挑一首课间歌', 10, -1, '🎵']
      ]
      const insertReward = db.prepare(`
        INSERT INTO rewards (id, class_id, name, cost, stock, enabled, description, icon, created_at)
        VALUES (?, ?, ?, ?, ?, 1, '', ?, ?)
      `)
      rewards.forEach((r) => insertReward.run(uuid(), classId, r[0], r[1], r[2], r[3], now))

      // 沟通台账
      const insertComms = db.prepare(`
        INSERT INTO comms (id, class_id, student_id, channel, topic, summary, follow_up, next_at, status, created_at, updated_at)
        VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
      `)
      insertComms.run(uuid(), classId, studentIds[1], 'wechat', '近期表现', '和家长沟通课堂参与度，家长愿意配合鼓励。', '一周后回访', now + 3 * DAY, 'open', now, now)
      insertComms.run(uuid(), classId, studentIds[8], 'phone', '迟到沟通', '公交晚点导致迟到，家长已知晓。', null, null, 'done', now, now)

      // 噪音事件 + 安静挑战 + 班级荣誉
      const insertNoise = db.prepare(`
        INSERT INTO noise_events (id, class_id, started_at, ended_at, duration_ms, max_level, avg_level, threshold, source, note, created_at)
        VALUES (?, ?, ?, ?, ?, ?, ?, ?, 'screen', null, ?)
      `)
      insertNoise.run(uuid(), classId, now - 2 * 3600 * 1000, now - 2 * 3600 * 1000 + 42000, 42000, 74, 68, 62, now)
      insertNoise.run(uuid(), classId, now - 5 * 3600 * 1000, now - 5 * 3600 * 1000 + 18000, 18000, 70, 66, 62, now)
      db.prepare('INSERT INTO quiet_challenges (id, class_id, started_at, ended_at, target_seconds, over_count, max_level, status, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)')
        .run(uuid(), classId, now - DAY, now - DAY + 300000, 300, 1, 71, 'done', now)
      db.prepare('INSERT INTO class_achievements (id, class_id, kind, title, note, achieved_at, created_at) VALUES (?, ?, ?, ?, ?, ?, ?)')
        .run(uuid(), classId, 'quiet', '安静小达人', '5 分钟安静挑战达成', now - DAY, now)

      // 学期归档
      db.prepare('INSERT INTO term_archives (id, class_id, name, snapshot_json, created_at) VALUES (?, ?, ?, ?, ?)')
        .run(uuid(), classId, '2026 秋季学期（演示）', JSON.stringify({ demo: true, students: studentIds.length }), now - 7 * DAY)
    })

    run()
    console.log(`[SEED] 已创建演示班级「${className}」（${NAMES.length} 名学生，可直接操作）`)
    return { seeded: true, classId, className, students: NAMES.length }
  } catch (error) {
    console.error('[SEED] 演示数据创建失败:', error.message)
    return { seeded: false, reason: error.message }
  }
}
