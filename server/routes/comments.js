// 评语库：评语模板管理 + 数据驱动的评语生成 + 已保存评语
// 表 comment_templates / comment_records 由 db.js 维护，本文件不改 DDL。
// 所有接口都做登录校验 + 班级归属校验（ownClass，写法与 admin.js 一致）。
import { Router } from 'express'
import { randomUUID } from 'node:crypto'
import { readFileSync } from 'node:fs'
import { db } from '../db.js'
import { authMiddleware, writeAuthMiddleware } from '../middleware/auth.js'
import { calculateLevel } from '../utils/level.js'

const router = Router()

const DAY = 24 * 60 * 60 * 1000
const CATEGORIES = ['学习', '行为', '性格', '综合']
const PERIODS = ['期末', '学期', '自定义']
const MAX_TEMPLATE = 200
const MAX_CONTENT = 1000
const MIN_COMMENT = 120
const MAX_COMMENT = 200
const MAX_RECORDS = 500

// 宠物图鉴：只用来取宠物名与阶段名（与 admin.js 相同来源）
const CATALOG = (() => {
  try {
    return JSON.parse(readFileSync(new URL('../../assets/pets/catalog.json', import.meta.url), 'utf8'))
  } catch {
    return null
  }
})()
const PET_BY_ID = new Map(((CATALOG && CATALOG.pets) || []).map((p) => [p.id, p]))

// 生成评语在没有任何模板时使用的兜底句（保证 120 字下限）
const DEFAULT_SENTENCES = [
  '你是一个懂事、有礼貌的孩子。',
  '课堂上要更大胆地表达自己的想法。',
  '希望你把这份认真一直保持下去。',
  '老师期待看到你更多的闪光点。',
  '继续加油，你会越来越棒。',
  '遇到困难时，记得主动向老师和同学求助。',
  '愿你带着好奇心，去发现学习里的乐趣。',
  '老师愿意陪你一起慢慢进步。'
]

function ownClass(classId, userId) {
  return db.prepare('SELECT * FROM classes WHERE id = ? AND user_id = ?').get(classId, userId)
}

function stageOf(petType, level) {
  const pet = PET_BY_ID.get(petType)
  if (!pet) return null
  return (pet.stageNames || [])[Math.min(Math.max(level, 1), 8) - 1] || pet.name || null
}

// 本地日期 YYYY-MM-DD（attendance_records.date 是本地日，不能用 toISOString）
function localDate(ts) {
  const d = new Date(ts)
  const p = (n) => (n < 10 ? '0' + n : String(n))
  return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())}`
}

function charLen(s) {
  return Array.from(String(s || '')).length
}

// 句末标点统一，模板里没写标点时补一个句号
function endSentence(s) {
  const t = String(s || '').trim()
  if (!t) return ''
  return /[。！？；，、,.!?;]$/.test(t) ? t : t + '。'
}

function signed(n) {
  return n > 0 ? '+' + n : String(n)
}

// 把评语压到 120-200 字：超长按句子边界截断，不够用内置句补足
function clampComment(text) {
  let chars = Array.from(String(text || ''))
  if (chars.length > MAX_COMMENT) {
    let cut = 0
    for (let i = 0; i < chars.length && i + 1 <= MAX_COMMENT; i++) {
      if ('。！？；'.indexOf(chars[i]) >= 0) cut = i + 1
    }
    chars = cut >= MIN_COMMENT ? chars.slice(0, cut) : chars.slice(0, MAX_COMMENT - 1)
    if (chars[chars.length - 1] !== '。') chars.push('。')
  }
  if (chars.length < MIN_COMMENT) {
    let joined = chars.join('')
    for (const extra of DEFAULT_SENTENCES) {
      if (chars.length >= MIN_COMMENT) break
      if (joined.indexOf(extra) >= 0) continue // 避免兜底句重复
      if (chars.length + charLen(extra) > MAX_COMMENT) break
      chars = chars.concat(Array.from(extra))
      joined += extra
    }
  }
  return chars.join('')
}

function shuffle(arr) {
  const out = arr.slice()
  for (let i = out.length - 1; i > 0; i--) {
    const j = Math.floor(Math.random() * (i + 1))
    const t = out[i]
    out[i] = out[j]
    out[j] = t
  }
  return out
}

// ---------------------------------------------------------------------------
// 模板
// ---------------------------------------------------------------------------
router.get('/templates/:classId', authMiddleware, (req, res) => {
  try {
    const cls = ownClass(req.params.classId, req.userId)
    if (!cls) return res.status(404).json({ error: '班级不存在或无权访问' })

    const rows = db.prepare(`
      SELECT id, category, content FROM comment_templates
      WHERE class_id = ? ORDER BY created_at ASC, id ASC
    `).all(cls.id)

    res.json({
      templates: rows.map((r) => ({ id: r.id, category: r.category, content: r.content }))
    })
  } catch (e) {
    console.error('[comments/templates GET]', e)
    res.status(500).json({ error: '模板加载失败' })
  }
})

router.post('/templates', writeAuthMiddleware, (req, res) => {
  try {
    const { classId, category, content } = req.body || {}
    if (!classId) return res.status(400).json({ error: '缺少 classId' })
    const cls = ownClass(classId, req.userId)
    if (!cls) return res.status(404).json({ error: '班级不存在或无权访问' })
    if (CATEGORIES.indexOf(category) < 0) return res.status(400).json({ error: '模板分类不合法' })

    const text = String(content || '').trim()
    if (!text) return res.status(400).json({ error: '模板内容不能为空' })
    if (charLen(text) > MAX_TEMPLATE) return res.status(400).json({ error: `模板内容不能超过 ${MAX_TEMPLATE} 字` })

    const row = { id: randomUUID(), class_id: cls.id, category, content: text, created_at: Date.now() }
    db.prepare(`
      INSERT INTO comment_templates (id, class_id, category, content, created_at)
      VALUES (?, ?, ?, ?, ?)
    `).run(row.id, row.class_id, row.category, row.content, row.created_at)

    res.status(201).json({ template: { id: row.id, category: row.category, content: row.content } })
  } catch (e) {
    console.error('[comments/templates POST]', e)
    res.status(500).json({ error: '模板保存失败' })
  }
})

router.delete('/templates/:id', writeAuthMiddleware, (req, res) => {
  try {
    const row = db.prepare('SELECT * FROM comment_templates WHERE id = ?').get(req.params.id)
    if (!row) return res.status(404).json({ error: '模板不存在' })
    const cls = ownClass(row.class_id, req.userId)
    if (!cls) return res.status(404).json({ error: '模板不存在或无权访问' })

    db.prepare('DELETE FROM comment_templates WHERE id = ?').run(row.id)
    res.json({ ok: true })
  } catch (e) {
    console.error('[comments/templates DELETE]', e)
    res.status(500).json({ error: '模板删除失败' })
  }
})

// ---------------------------------------------------------------------------
// 生成评语：纯数据 + 模板拼装，不调用 AI
// ---------------------------------------------------------------------------
router.post('/generate', authMiddleware, (req, res) => {
  try {
    const { classId, studentId, period } = req.body || {}
    if (!classId) return res.status(400).json({ error: '缺少 classId' })
    const cls = ownClass(classId, req.userId)
    if (!cls) return res.status(404).json({ error: '班级不存在或无权访问' })
    if (!studentId) return res.status(400).json({ error: '缺少 studentId' })

    const student = db.prepare('SELECT * FROM students WHERE id = ? AND class_id = ?').get(studentId, cls.id)
    if (!student) return res.status(404).json({ error: '学生不存在或不属于该班' })
    if (period && PERIODS.indexOf(period) < 0) return res.status(400).json({ error: 'period 不合法' })
    const usePeriod = period || '期末'
    const periodLabel = usePeriod === '期末' ? '本学期期末' : usePeriod === '学期' ? '本学期' : '本阶段'

    const now = Date.now()
    const weekStart = now - 7 * DAY
    const prevStart = now - 14 * DAY

    // 本周 / 上周评价记录
    const week = db.prepare(`
      SELECT COUNT(*) AS cnt, COALESCE(SUM(points), 0) AS pts
      FROM evaluation_records
      WHERE class_id = ? AND student_id = ? AND timestamp >= ?
    `).get(cls.id, student.id, weekStart)
    const prev = db.prepare(`
      SELECT COALESCE(SUM(points), 0) AS pts
      FROM evaluation_records
      WHERE class_id = ? AND student_id = ? AND timestamp >= ? AND timestamp < ?
    `).get(cls.id, student.id, prevStart, weekStart)

    const weekCount = week.cnt || 0
    const weekPoints = week.pts || 0
    const prevWeekPoints = prev.pts || 0
    const delta = weekPoints - prevWeekPoints

    // 近 30 天出勤：表存在且该生有记录才统计，否则跳过
    let attendance = null
    const hasAttendance = !!db.prepare(
      "SELECT name FROM sqlite_master WHERE type = 'table' AND name = 'attendance_records'"
    ).get()
    if (hasAttendance) {
      const from = localDate(now - 29 * DAY)
      const rows = db.prepare(`
        SELECT status, COUNT(*) AS cnt FROM attendance_records
        WHERE class_id = ? AND student_id = ? AND date >= ?
        GROUP BY status
      `).all(cls.id, student.id, from)
      const by = {}
      for (const r of rows) by[r.status] = r.cnt
      const total = rows.reduce((n, r) => n + r.cnt, 0)
      if (total > 0) {
        attendance = {
          present: by.present || 0,
          late: by.late || 0,
          leave: by.leave || 0,
          absent: by.absent || 0,
          total
        }
      }
    }

    const hasPet = !!student.pet_type
    const level = hasPet ? calculateLevel(student.pet_exp || 0) : 1
    const petName = hasPet ? (PET_BY_ID.get(student.pet_type) || {}).name || student.pet_type : null
    const stage = hasPet ? stageOf(student.pet_type, level) : null
    const totalPoints = student.total_points || 0

    // 数据句
    const baseLines = []
    if (hasPet) {
      baseLines.push(`${student.name}同学累计获得 ${totalPoints} 积分，宠物已成长到 Lv.${level}${stage ? '，现在是' + stage : ''}。`)
    } else {
      baseLines.push(`${student.name}同学累计获得 ${totalPoints} 积分。`)
    }
    if (weekCount > 0) {
      baseLines.push(`近一周有 ${weekCount} 条评价记录、${signed(weekPoints)} 分。`)
    } else {
      baseLines.push('近一周暂时没有新的评价记录。')
    }
    if (delta > 0) baseLines.push(`比前一周多 ${delta} 分，进步看得见。`)
    else if (delta < 0) baseLines.push(`比前一周少 ${-delta} 分，还有提升空间。`)
    else if (weekCount > 0) baseLines.push('与前一周基本持平。')

    if (attendance) {
      const attended = attendance.present + attendance.late
      let line = `近 30 天出勤 ${attended} 天`
      if (attendance.late > 0) line += `，其中迟到 ${attendance.late} 次`
      if (attendance.absent > 0) line += `，缺勤 ${attendance.absent} 天`
      baseLines.push(line + '。')
    }

    // 随机取 2-3 条本班模板；不足按实际数量，0 条时用内置句
    const tplRows = db.prepare(
      'SELECT id, category, content FROM comment_templates WHERE class_id = ?'
    ).all(cls.id)
    const picked = shuffle(tplRows)
    let want = 0
    if (tplRows.length >= 3) want = Math.random() < 0.5 ? 2 : 3
    else want = tplRows.length
    const pickedRows = picked.slice(0, want)
    const tplLines = pickedRows.map((r) => endSentence(r.content)).filter((s) => s)

    // 数据句 + 模板句拼装（模板内容为空/异常时用内置句兜底）
    let baseSections = baseLines.concat(tplLines)
    let content = clampComment(baseSections.join(''))
    if (!tplLines.length) {
      const fallbackLine = DEFAULT_SENTENCES[Math.floor(Math.random() * DEFAULT_SENTENCES.length)]
      baseSections = baseLines.concat([fallbackLine])
      content = clampComment(baseSections.join(''))
    }

    res.json({
      content,
      sections: {
        base: baseSections,
        stats: {
          period: usePeriod,
          totalPoints,
          level,
          petType: student.pet_type || null,
          petName,
          stage,
          weekCount,
          weekPoints,
          prevWeekPoints,
          delta,
          attendance,
          templateIds: pickedRows.map((r) => r.id)
        }
      }
    })
  } catch (e) {
    console.error('[comments/generate]', e)
    res.status(500).json({ error: '评语生成失败' })
  }
})

// ---------------------------------------------------------------------------
// 已保存评语
// ---------------------------------------------------------------------------
router.get('/records/:classId', authMiddleware, (req, res) => {
  try {
    const cls = ownClass(req.params.classId, req.userId)
    if (!cls) return res.status(404).json({ error: '班级不存在或无权访问' })

    const studentId = typeof req.query.studentId === 'string' ? req.query.studentId.trim() : ''
    if (studentId) {
      const student = db.prepare('SELECT id FROM students WHERE id = ? AND class_id = ?').get(studentId, cls.id)
      if (!student) return res.status(404).json({ error: '学生不存在或不属于该班' })
    }

    const sql = `
      SELECT cr.id, cr.student_id, cr.period, cr.content, cr.created_at, s.name AS student_name
      FROM comment_records cr JOIN students s ON s.id = cr.student_id
      WHERE cr.class_id = ?${studentId ? ' AND cr.student_id = ?' : ''}
      ORDER BY cr.created_at DESC, cr.id DESC LIMIT ?
    `
    const rows = studentId
      ? db.prepare(sql).all(cls.id, studentId, MAX_RECORDS)
      : db.prepare(sql).all(cls.id, MAX_RECORDS)

    res.json({
      records: rows.map((r) => ({
        id: r.id,
        studentId: r.student_id,
        studentName: r.student_name,
        period: r.period,
        content: r.content,
        createdAt: r.created_at || null
      }))
    })
  } catch (e) {
    console.error('[comments/records GET]', e)
    res.status(500).json({ error: '评语记录加载失败' })
  }
})

router.post('/records', writeAuthMiddleware, (req, res) => {
  try {
    const { classId, studentId, period, content } = req.body || {}
    if (!classId) return res.status(400).json({ error: '缺少 classId' })
    const cls = ownClass(classId, req.userId)
    if (!cls) return res.status(404).json({ error: '班级不存在或无权访问' })
    if (!studentId) return res.status(400).json({ error: '缺少 studentId' })

    const student = db.prepare('SELECT * FROM students WHERE id = ? AND class_id = ?').get(studentId, cls.id)
    if (!student) return res.status(404).json({ error: '学生不存在或不属于该班' })
    if (PERIODS.indexOf(period) < 0) return res.status(400).json({ error: 'period 不合法' })

    const text = String(content || '').trim()
    if (!text) return res.status(400).json({ error: '评语内容不能为空' })
    if (charLen(text) > MAX_CONTENT) return res.status(400).json({ error: `评语不能超过 ${MAX_CONTENT} 字` })

    const row = {
      id: randomUUID(),
      class_id: cls.id,
      student_id: student.id,
      period,
      content: text,
      created_at: Date.now()
    }
    db.prepare(`
      INSERT INTO comment_records (id, class_id, student_id, period, content, created_at)
      VALUES (?, ?, ?, ?, ?, ?)
    `).run(row.id, row.class_id, row.student_id, row.period, row.content, row.created_at)

    res.status(201).json({
      record: {
        id: row.id,
        studentId: row.student_id,
        studentName: student.name,
        period: row.period,
        content: row.content,
        createdAt: row.created_at
      }
    })
  } catch (e) {
    console.error('[comments/records POST]', e)
    res.status(500).json({ error: '评语保存失败' })
  }
})

export default router
