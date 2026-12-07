// 家校沟通台账（comms）：把每一次微信/电话/面谈/家访/留言都留痕，未闭环的能跟到底。
// 表：comms(id, class_id, student_id, channel, topic, summary, follow_up, next_at, status, created_at, updated_at)
//
// 设计要点：
// 1. student_id 可为空（班级层面的通知/会议也能记）
// 2. status=open 且有 next_at 已过期 → 前端高亮"待跟进未闭环"
// 3. POST /draft 用 AI 生成一段可直接发微信的话；未配置/失败时用模板兜底，绝不让老师空手
import { Router } from 'express'
import { randomUUID } from 'node:crypto'
import { db } from '../db.js'
import { authMiddleware, writeAuthMiddleware } from '../middleware/auth.js'
import { chatCompletion } from '../utils/ai.js'

const router = Router()

const CHANNELS = new Set(['wechat', 'phone', 'meeting', 'visit', 'note'])
const STATUSES = new Set(['open', 'done'])
const KINDS = ['缺席', '迟到', '进步', '约谈']
const MAX_TOPIC = 40
const MAX_TEXT = 1000

function ownClass(classId, userId) {
  return db.prepare('SELECT id, name FROM classes WHERE id = ? AND user_id = ?').get(classId, userId)
}

function cleanText(v) {
  if (typeof v !== 'string') return ''
  return v.replace(/[\u0000-\u001F\u007F]/g, '').trim()
}

function studentInClass(studentId, classId) {
  return db.prepare('SELECT id, name, total_points FROM students WHERE id = ? AND class_id = ?').get(studentId, classId)
}

// 接受毫秒时间戳 / 数字字符串 / 可解析日期字符串；空值返回 null
function parseNextAt(v) {
  if (v === undefined || v === null || v === '') return null
  if (typeof v === 'number' && Number.isFinite(v)) return v
  if (typeof v === 'string') {
    const s = v.trim()
    if (!s) return null
    if (/^\d+$/.test(s)) return Number(s)
    const t = Date.parse(s)
    if (Number.isFinite(t)) return t
  }
  return undefined // 非法
}

function rowToJson(row) {
  return {
    id: row.id,
    studentId: row.student_id || '',
    studentName: row.student_name || '（全班）',
    channel: row.channel,
    topic: row.topic,
    summary: row.summary || '',
    followUp: row.follow_up || '',
    nextAt: row.next_at || null,
    status: row.status,
    createdAt: row.created_at,
    updatedAt: row.updated_at
  }
}

function getItem(id) {
  return db.prepare(`
    SELECT c.*, s.name AS student_name
    FROM comms c LEFT JOIN students s ON s.id = c.student_id
    WHERE c.id = ?
  `).get(id)
}

// GET /api/comms/:classId?status=&studentId=&limit=100
router.get('/:classId', authMiddleware, (req, res) => {
  try {
    const cls = ownClass(req.params.classId, req.userId)
    if (!cls) return res.status(404).json({ error: '班级不存在或无权访问' })

    const where = ['c.class_id = ?']
    const args = [cls.id]

    const status = typeof req.query.status === 'string' ? req.query.status.trim() : ''
    if (status) {
      if (!STATUSES.has(status)) return res.status(400).json({ error: 'status 只能是 open 或 done' })
      where.push('c.status = ?')
      args.push(status)
    }

    const studentId = typeof req.query.studentId === 'string' ? req.query.studentId.trim() : ''
    if (studentId) {
      where.push('c.student_id = ?')
      args.push(studentId)
    }

    const limit = Math.min(200, Math.max(1, Number(req.query.limit) || 100))
    const rows = db.prepare(`
      SELECT c.*, s.name AS student_name
      FROM comms c LEFT JOIN students s ON s.id = c.student_id
      WHERE ${where.join(' AND ')}
      ORDER BY c.created_at DESC
      LIMIT ?
    `).all(...args, limit)

    const now = Date.now()
    const items = rows.map(rowToJson)
    const openCount = items.filter((i) => i.status === 'open').length
    const overdueCount = items.filter((i) => i.status === 'open' && i.nextAt && i.nextAt < now).length
    res.json({ items, total: items.length, openCount, overdueCount })
  } catch (error) {
    console.error('[COMMS] 读取失败:', error)
    res.status(500).json({ error: '沟通记录加载失败' })
  }
})

// POST /api/comms/draft —— AI 写通知（未配置或失败时模板兜底）
// 注意：必须放在 POST '/' 之前，避免把 'draft' 当成 id 处理
router.post('/draft', writeAuthMiddleware, async (req, res) => {
  try {
    const body = req.body || {}
    const classId = typeof body.classId === 'string' ? body.classId : ''
    const studentId = typeof body.studentId === 'string' ? body.studentId : ''
    const kind = typeof body.kind === 'string' ? body.kind : ''
    if (!classId || !studentId) return res.status(400).json({ error: '缺少 classId 或 studentId' })
    if (KINDS.indexOf(kind) < 0) {
      return res.status(400).json({ error: '通知类型只能是：' + KINDS.join(' / ') })
    }

    const cls = ownClass(classId, req.userId)
    if (!cls) return res.status(404).json({ error: '班级不存在或无权访问' })
    const stu = studentInClass(studentId, cls.id)
    if (!stu) return res.status(404).json({ error: '学生不存在或不属于该班级' })

    const facts = buildFacts(cls, stu, kind)
    const template = templateDraft(stu, kind, facts)

    // 未配置 AI 时直接走模板，省掉一次必然失败的网络请求
    const system = '你是一位经验丰富的中国小学班主任，正在用微信给一位家长发一条简短通知。' +
      '硬性要求：1) 100 字以内；2) 只陈述客观事实与下一步安排，不评价孩子性格、不贴标签；' +
      '3) 不提及任何其他学生的姓名或信息；4) 语气温和、专业、有分寸；5) 只输出通知正文，' +
      '不要标题、不要引号、不要解释。'
    const user = `请根据以下事实写一条微信通知：\n${facts}\n\n` +
      `类型：${kind === '约谈' ? '约家长沟通' : kind}\n学生：${stu.name}\n班级：${cls.name}`

    const ai = await chatCompletion({ system, user, temperature: 0.5, maxTokens: 300, timeoutMs: 12000 })
    if (ai && ai.ok) {
      const text = polishDraft(ai.content)
      if (text) return res.json({ text, source: 'ai', kind })
    }

    res.json({ text: template, source: 'template', kind })
  } catch (error) {
    console.error('[COMMS] 生成通知失败:', error)
    res.status(500).json({ error: '生成通知失败，请稍后重试' })
  }
})

// POST /api/comms —— 记一次沟通
router.post('/', writeAuthMiddleware, (req, res) => {
  try {
    const body = req.body || {}
    const classId = typeof body.classId === 'string' ? body.classId : ''
    if (!classId) return res.status(400).json({ error: '缺少 classId' })
    const cls = ownClass(classId, req.userId)
    if (!cls) return res.status(404).json({ error: '班级不存在或无权访问' })

    const channel = typeof body.channel === 'string' ? body.channel.trim() : ''
    if (!CHANNELS.has(channel)) {
      return res.status(400).json({ error: '渠道只能是 wechat / phone / meeting / visit / note' })
    }

    let studentId = null
    if (body.studentId !== undefined && body.studentId !== null && body.studentId !== '') {
      const stu = studentInClass(body.studentId, cls.id)
      if (!stu) return res.status(400).json({ error: '学生不存在或不属于该班级' })
      studentId = stu.id
    }

    const topic = cleanText(body.topic)
    if (!topic) return res.status(400).json({ error: '沟通主题不能为空' })
    if (topic.length > MAX_TOPIC) return res.status(400).json({ error: `沟通主题最多 ${MAX_TOPIC} 个字` })

    const summary = cleanText(body.summary)
    if (summary.length > MAX_TEXT) return res.status(400).json({ error: `沟通摘要最多 ${MAX_TEXT} 个字` })
    const followUp = cleanText(body.followUp)
    if (followUp.length > MAX_TEXT) return res.status(400).json({ error: `跟进计划最多 ${MAX_TEXT} 个字` })

    const nextAt = parseNextAt(body.nextAt)
    if (nextAt === undefined) return res.status(400).json({ error: '下次跟进时间格式不正确' })

    let status = 'open'
    if (body.status !== undefined && body.status !== null && body.status !== '') {
      if (!STATUSES.has(String(body.status))) return res.status(400).json({ error: 'status 只能是 open 或 done' })
      status = String(body.status)
    }

    const id = randomUUID()
    const now = Date.now()
    db.prepare(`
      INSERT INTO comms (id, class_id, student_id, channel, topic, summary, follow_up, next_at, status, created_at, updated_at)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    `).run(id, cls.id, studentId, channel, topic, summary, followUp, nextAt, status, now, now)

    res.json({ success: true, item: rowToJson(getItem(id)) })
  } catch (error) {
    console.error('[COMMS] 新建失败:', error)
    res.status(500).json({ error: '保存沟通记录失败' })
  }
})

// PUT /api/comms/:id —— 编辑/标记闭环
router.put('/:id', writeAuthMiddleware, (req, res) => {
  try {
    const row = db.prepare('SELECT * FROM comms WHERE id = ?').get(req.params.id)
    if (!row) return res.status(404).json({ error: '沟通记录不存在' })
    const cls = ownClass(row.class_id, req.userId)
    if (!cls) return res.status(404).json({ error: '班级不存在或无权访问' })

    const body = req.body || {}
    const fields = []

    if (body.studentId !== undefined) {
      if (body.studentId === null || body.studentId === '') {
        fields.push(['student_id', null])
      } else {
        const stu = studentInClass(body.studentId, cls.id)
        if (!stu) return res.status(400).json({ error: '学生不存在或不属于该班级' })
        fields.push(['student_id', stu.id])
      }
    }

    if (body.channel !== undefined) {
      const channel = typeof body.channel === 'string' ? body.channel.trim() : ''
      if (!CHANNELS.has(channel)) {
        return res.status(400).json({ error: '渠道只能是 wechat / phone / meeting / visit / note' })
      }
      fields.push(['channel', channel])
    }

    if (body.topic !== undefined) {
      const topic = cleanText(body.topic)
      if (!topic) return res.status(400).json({ error: '沟通主题不能为空' })
      if (topic.length > MAX_TOPIC) return res.status(400).json({ error: `沟通主题最多 ${MAX_TOPIC} 个字` })
      fields.push(['topic', topic])
    }

    if (body.summary !== undefined) {
      const summary = cleanText(body.summary)
      if (summary.length > MAX_TEXT) return res.status(400).json({ error: `沟通摘要最多 ${MAX_TEXT} 个字` })
      fields.push(['summary', summary])
    }

    if (body.followUp !== undefined) {
      const followUp = cleanText(body.followUp)
      if (followUp.length > MAX_TEXT) return res.status(400).json({ error: `跟进计划最多 ${MAX_TEXT} 个字` })
      fields.push(['follow_up', followUp])
    }

    if (body.nextAt !== undefined) {
      const nextAt = parseNextAt(body.nextAt)
      if (nextAt === undefined) return res.status(400).json({ error: '下次跟进时间格式不正确' })
      fields.push(['next_at', nextAt])
    }

    if (body.status !== undefined) {
      if (!STATUSES.has(String(body.status))) return res.status(400).json({ error: 'status 只能是 open 或 done' })
      fields.push(['status', String(body.status)])
    }

    if (!fields.length) return res.status(400).json({ error: '没有需要修改的内容' })
    fields.push(['updated_at', Date.now()])

    const sets = fields.map((f) => `${f[0]} = ?`).join(', ')
    db.prepare(`UPDATE comms SET ${sets} WHERE id = ?`).run(...fields.map((f) => f[1]), row.id)

    res.json({ success: true, item: rowToJson(getItem(row.id)) })
  } catch (error) {
    console.error('[COMMS] 更新失败:', error)
    res.status(500).json({ error: '更新沟通记录失败' })
  }
})

// DELETE /api/comms/:id
router.delete('/:id', writeAuthMiddleware, (req, res) => {
  try {
    const row = db.prepare('SELECT * FROM comms WHERE id = ?').get(req.params.id)
    if (!row) return res.status(404).json({ error: '沟通记录不存在' })
    const cls = ownClass(row.class_id, req.userId)
    if (!cls) return res.status(404).json({ error: '班级不存在或无权访问' })

    db.prepare('DELETE FROM comms WHERE id = ?').run(row.id)
    res.json({ success: true, id: row.id })
  } catch (error) {
    console.error('[COMMS] 删除失败:', error)
    res.status(500).json({ error: '删除沟通记录失败' })
  }
})

// ---------------------------------------------------------------------------
// AI 草稿的事实清单 + 模板兜底
// 安全边界：只传"今天/近期发生了什么"的客观事实，不带家长联系方式、性格评价
// ---------------------------------------------------------------------------
function pad2(n) {
  return n < 10 ? '0' + n : '' + n
}

function dateLabel(dateStr) {
  if (!dateStr || typeof dateStr !== 'string' || dateStr.length < 10) return ''
  const m = Number(dateStr.slice(5, 7))
  const d = Number(dateStr.slice(8, 10))
  if (!m || !d) return ''
  return `${m}月${d}日`
}

function buildFacts(cls, stu, kind) {
  const lines = [`学生姓名：${stu.name}`, `班级：${cls.name}`, `当前累计积分：${stu.total_points || 0} 分`]
  const today = new Date()
  lines.push(`今天日期：${today.getFullYear()}-${pad2(today.getMonth() + 1)}-${pad2(today.getDate())}`)

  if (kind === '缺席') {
    const row = db.prepare(`
      SELECT date, status, note FROM attendance_records
      WHERE class_id = ? AND student_id = ? AND status IN ('absent','leave')
      ORDER BY date DESC LIMIT 1
    `).get(cls.id, stu.id)
    if (row) {
      const label = row.status === 'leave' ? '请假' : '缺勤'
      lines.push(`最近一次${label}：${dateLabel(row.date) || row.date}`)
      if (row.note) lines.push(`备注：${row.note}`)
    } else {
      lines.push('考勤记录里暂无缺勤/请假记录；老师想确认孩子今天未到校的原因')
    }
  } else if (kind === '迟到') {
    const row = db.prepare(`
      SELECT date, note FROM attendance_records
      WHERE class_id = ? AND student_id = ? AND status = 'late'
      ORDER BY date DESC LIMIT 1
    `).get(cls.id, stu.id)
    if (row) {
      lines.push(`最近一次迟到：${dateLabel(row.date) || row.date}`)
      if (row.note) lines.push(`备注：${row.note}`)
    } else {
      lines.push('考勤记录里暂无迟到记录；老师想了解孩子今天到校偏晚的情况')
    }
  } else if (kind === '进步') {
    const since = Date.now() - 14 * 24 * 60 * 60 * 1000
    const agg = db.prepare(`
      SELECT COUNT(*) AS cnt, SUM(points) AS pts FROM evaluation_records
      WHERE class_id = ? AND student_id = ? AND timestamp >= ? AND points > 0
        AND reason NOT LIKE '兑换：%' AND reason NOT LIKE '撤销兑换：%'
    `).get(cls.id, stu.id, since)
    const last = db.prepare(`
      SELECT reason, timestamp FROM evaluation_records
      WHERE class_id = ? AND student_id = ? AND points > 0
        AND reason NOT LIKE '兑换：%' AND reason NOT LIKE '撤销兑换：%'
      ORDER BY timestamp DESC LIMIT 1
    `).get(cls.id, stu.id)
    if (agg && agg.cnt > 0) {
      lines.push(`近两周获得 ${agg.cnt} 次肯定、共 ${agg.pts || 0} 分`)
      if (last) lines.push(`最近一次被肯定的事由：${last.reason}`)
    } else {
      lines.push('近两周系统里没有加分记录；老师观察到孩子在课堂参与/作业上的一处具体进步')
    }
  } else {
    // 约谈
    const last = db.prepare(`
      SELECT date, status FROM attendance_records
      WHERE class_id = ? AND student_id = ? AND status != 'present'
      ORDER BY date DESC LIMIT 1
    `).get(cls.id, stu.id)
    if (last) {
      const label = last.status === 'leave' ? '请假' : last.status === 'late' ? '迟到' : '缺勤'
      lines.push(`最近一次考勤异常：${label}（${dateLabel(last.date) || last.date}）`)
    }
    lines.push('老师希望约一个方便的时间，和家长当面沟通孩子近期在校表现')
  }

  return lines.join('\n')
}

function templateDraft(stu, kind, facts) {
  const name = stu.name
  if (kind === '缺席') {
    return `${name}家长您好，${name}今天没有到校，也没有收到请假信息，想跟您确认一下孩子的情况。方便时回个消息，谢谢。`
  }
  if (kind === '迟到') {
    return `${name}家长您好，${name}今天到校比平时晚了一些，想了解一下路上是否顺利。我们一起帮孩子把到校时间稳住。`
  }
  if (kind === '进步') {
    let detail = ''
    const m = /最近一次被肯定的事由：(.+)/.exec(facts)
    if (m && m[1]) detail = `在「${m[1]}」上`
    return `${name}家长您好，${name}最近${detail || '课堂表现'}有明显进步，想跟您分享这个好消息，也请家里继续鼓励。`
  }
  return `${name}家长您好，想约您聊聊${name}近期在校的情况，大约十分钟。您看这两天哪个时间方便？`
}

// 清理 AI 输出：去掉引号/标题/多余空行，并按 100 字上限收口
function polishDraft(raw) {
  let s = String(raw || '').trim()
  if (!s) return ''
  s = s.replace(/^["'“”‘’]+|["'“”‘’]+$/g, '')
  s = s.replace(/^(微信通知|通知|回复)[:：]\s*/g, '')
  s = s.replace(/\s*\n+\s*/g, ' ')
  s = s.replace(/\s{2,}/g, ' ')
  if (s.length > 100) {
    const cut = s.slice(0, 100)
    const idx = Math.max(cut.lastIndexOf('。'), cut.lastIndexOf('！'), cut.lastIndexOf('？'))
    s = idx >= 40 ? cut.slice(0, idx + 1) : cut + '…'
  }
  return s
}

export default router
