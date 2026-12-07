// 班级记事（工作留痕）：班会 / 家访 / 安全教育 / 活动 / 其它
// 表 class_notes(id, class_id, type, title, content, date TEXT 'YYYY-MM-DD', created_at INTEGER)
// 所有读写都做班级归属校验（ownClass / noteWithOwner），与 admin.js 的 ownClass 写法一致。
import { Router } from 'express'
import { randomUUID } from 'node:crypto'
import { db } from '../db.js'
import { authMiddleware, writeAuthMiddleware } from '../middleware/auth.js'

const router = Router()

// 与前端 chips 保持一致
const TYPES = ['班会', '家访', '安全教育', '活动', '其它']
const MAX_TITLE = 60
const MAX_CONTENT = 5000
const MAX_ROWS = 500

function ownClass(classId, userId) {
  return db.prepare('SELECT * FROM classes WHERE id = ? AND user_id = ?').get(classId, userId)
}

// 记事 + 所属班级归属一起取，用于 PUT / DELETE 校验
function noteWithOwner(noteId) {
  return db.prepare(`
    SELECT n.*, c.user_id FROM class_notes n JOIN classes c ON c.id = n.class_id WHERE n.id = ?
  `).get(noteId)
}

function toApi(row) {
  return {
    id: row.id,
    type: row.type,
    title: row.title,
    content: row.content || '',
    date: row.date,
    createdAt: row.created_at || null
  }
}

function pad2(n) {
  return n < 10 ? '0' + n : String(n)
}

// 本地时区的今天，避免 toISOString() 的 UTC 偏移
function today() {
  const d = new Date()
  return `${d.getFullYear()}-${pad2(d.getMonth() + 1)}-${pad2(d.getDate())}`
}

// 严格校验 YYYY-MM-DD（含 2 月 30 日这类非法日期）
function cleanDate(v) {
  if (typeof v !== 'string') return null
  const s = v.trim()
  if (!/^\d{4}-\d{2}-\d{2}$/.test(s)) return null
  const [y, m, d] = s.split('-').map(Number)
  const dt = new Date(y, m - 1, d)
  if (dt.getFullYear() !== y || dt.getMonth() !== m - 1 || dt.getDate() !== d) return null
  return s
}

function cleanType(v, fallback) {
  const s = typeof v === 'string' ? v.trim() : ''
  if (!s && fallback !== undefined) return fallback
  return TYPES.indexOf(s) >= 0 ? s : null
}

// LIKE 通配符转义：先把 \ % _ 各自转义，再配合 ESCAPE '\'
function likeValue(q) {
  return '%' + String(q).replace(/[\\%_]/g, (m) => '\\' + m) + '%'
}

// ---------------------------------------------------------------------------
// GET /api/notes/:classId?type=&q=&from=&to=
// 按 date 倒序；q 模糊搜 title/content
// ---------------------------------------------------------------------------
router.get('/:classId', authMiddleware, (req, res) => {
  try {
    const cls = ownClass(req.params.classId, req.userId)
    if (!cls) return res.status(404).json({ error: '班级不存在或无权访问' })

    const where = ['class_id = ?']
    const params = [cls.id]

    const type = typeof req.query.type === 'string' ? req.query.type.trim() : ''
    if (type && type !== '全部') {
      if (TYPES.indexOf(type) < 0) return res.status(400).json({ error: '类型不正确' })
      where.push('type = ?')
      params.push(type)
    }

    const q = typeof req.query.q === 'string' ? req.query.q.trim() : ''
    if (q) {
      const like = likeValue(q)
      where.push("(title LIKE ? ESCAPE '\\' OR content LIKE ? ESCAPE '\\')")
      params.push(like, like)
    }

    if (typeof req.query.from === 'string' && req.query.from.trim()) {
      const from = cleanDate(req.query.from)
      if (!from) return res.status(400).json({ error: '起始日期格式应为 YYYY-MM-DD' })
      where.push('date >= ?')
      params.push(from)
    }

    if (typeof req.query.to === 'string' && req.query.to.trim()) {
      const to = cleanDate(req.query.to)
      if (!to) return res.status(400).json({ error: '结束日期格式应为 YYYY-MM-DD' })
      where.push('date <= ?')
      params.push(to)
    }

    const rows = db.prepare(`
      SELECT * FROM class_notes
      WHERE ${where.join(' AND ')}
      ORDER BY date DESC, created_at DESC, id DESC
      LIMIT ?
    `).all(...params, MAX_ROWS)

    res.json({ notes: rows.map(toApi) })
  } catch (error) {
    console.error('[NOTES] 列表失败:', error)
    res.status(500).json({ error: '记事加载失败' })
  }
})

// ---------------------------------------------------------------------------
// POST /api/notes —— 新建记录（title 必填，date 缺省今天）
// ---------------------------------------------------------------------------
router.post('/', writeAuthMiddleware, (req, res) => {
  try {
    const body = req.body || {}
    const classId = typeof body.classId === 'string' ? body.classId.trim() : ''
    if (!classId) return res.status(400).json({ error: '缺少班级' })

    const cls = ownClass(classId, req.userId)
    if (!cls) return res.status(404).json({ error: '班级不存在或无权访问' })

    const title = typeof body.title === 'string' ? body.title.trim() : ''
    if (!title) return res.status(400).json({ error: '标题不能为空' })
    if (title.length > MAX_TITLE) return res.status(400).json({ error: `标题不超过 ${MAX_TITLE} 个字` })

    const type = cleanType(body.type, '其它')
    if (!type) return res.status(400).json({ error: '类型不正确' })

    const content = typeof body.content === 'string' ? body.content.slice(0, MAX_CONTENT) : ''
    const date = body.date === undefined || body.date === null || body.date === '' ? today() : cleanDate(body.date)
    if (!date) return res.status(400).json({ error: '日期格式应为 YYYY-MM-DD' })

    const id = randomUUID()
    const now = Date.now()
    db.prepare('INSERT INTO class_notes (id, class_id, type, title, content, date, created_at) VALUES (?, ?, ?, ?, ?, ?, ?)')
      .run(id, cls.id, type, title, content, date, now)

    const row = db.prepare('SELECT * FROM class_notes WHERE id = ?').get(id)
    res.json({ success: true, note: toApi(row) })
  } catch (error) {
    console.error('[NOTES] 新建失败:', error)
    res.status(500).json({ error: '新建记录失败' })
  }
})

// ---------------------------------------------------------------------------
// PUT /api/notes/:id —— 局部更新（只改传进来的字段）
// ---------------------------------------------------------------------------
router.put('/:id', writeAuthMiddleware, (req, res) => {
  try {
    const n = noteWithOwner(req.params.id)
    if (!n || n.user_id !== req.userId) return res.status(404).json({ error: '记录不存在或无权访问' })

    const body = req.body || {}
    let type = n.type
    let title = n.title
    let content = n.content || ''
    let date = n.date

    if (body.type !== undefined) {
      const t = cleanType(body.type)
      if (!t) return res.status(400).json({ error: '类型不正确' })
      type = t
    }

    if (body.title !== undefined) {
      const s = typeof body.title === 'string' ? body.title.trim() : ''
      if (!s) return res.status(400).json({ error: '标题不能为空' })
      if (s.length > MAX_TITLE) return res.status(400).json({ error: `标题不超过 ${MAX_TITLE} 个字` })
      title = s
    }

    if (body.content !== undefined) {
      if (body.content !== null && typeof body.content !== 'string') {
        return res.status(400).json({ error: '正文格式不正确' })
      }
      content = (body.content || '').slice(0, MAX_CONTENT)
    }

    if (body.date !== undefined) {
      const d = cleanDate(body.date)
      if (!d) return res.status(400).json({ error: '日期格式应为 YYYY-MM-DD' })
      date = d
    }

    db.prepare('UPDATE class_notes SET type = ?, title = ?, content = ?, date = ? WHERE id = ?')
      .run(type, title, content, date, n.id)

    const row = db.prepare('SELECT * FROM class_notes WHERE id = ?').get(n.id)
    res.json({ success: true, note: toApi(row) })
  } catch (error) {
    console.error('[NOTES] 更新失败:', error)
    res.status(500).json({ error: '更新记录失败' })
  }
})

// ---------------------------------------------------------------------------
// DELETE /api/notes/:id
// ---------------------------------------------------------------------------
router.delete('/:id', writeAuthMiddleware, (req, res) => {
  try {
    const n = noteWithOwner(req.params.id)
    if (!n || n.user_id !== req.userId) return res.status(404).json({ error: '记录不存在或无权访问' })

    db.prepare('DELETE FROM class_notes WHERE id = ?').run(n.id)
    res.json({ success: true, id: n.id })
  } catch (error) {
    console.error('[NOTES] 删除失败:', error)
    res.status(500).json({ error: '删除记录失败' })
  }
})

export default router
