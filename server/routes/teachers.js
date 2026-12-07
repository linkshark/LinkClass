import { Router } from 'express'
import { v4 as uuidv4 } from 'uuid'
import { db } from '../db.js'
import { authMiddleware, writeAuthMiddleware } from '../middleware/auth.js'
import { hashPassword } from '../utils/password.js'

const router = Router()

// 多教师协同：主账号可以给同一批班级添加"协作者"子账号
//  - editor：可加分、可记录（适合副班/搭档）
//  - viewer：只读（适合科任老师看情况）
// 子账号登录后映射到主账号数据，操作日志里记录实际操作人。

function isOwner(req, res) {
  if (req.role && req.role !== 'owner') {
    res.status(403).json({ error: '只有主账号可以管理协作者' })
    return false
  }
  return true
}

router.get('/', authMiddleware, (req, res) => {
  try {
    const rows = db.prepare(
      'SELECT id, username, display_name, role, created_at FROM sub_accounts WHERE parent_user_id = ? ORDER BY created_at'
    ).all(req.userId)
    res.json({
      teachers: rows.map((r) => ({
        id: r.id,
        username: r.username,
        displayName: r.display_name || r.username,
        role: r.role || 'editor',
        createdAt: r.created_at
      }))
    })
  } catch (error) {
    console.error('[TEACHERS] 列表失败:', error.message)
    res.status(500).json({ error: '加载协作者失败' })
  }
})

router.post('/', writeAuthMiddleware, (req, res) => {
  if (!isOwner(req, res)) return
  try {
    const username = String(req.body?.username || '').trim()
    const password = String(req.body?.password || '')
    const displayName = String(req.body?.displayName || '').trim().slice(0, 20)
    const role = req.body?.role === 'viewer' ? 'viewer' : 'editor'

    if (!/^[a-zA-Z0-9_]{3,20}$/.test(username)) {
      return res.status(400).json({ error: '账号需为 3-20 位字母数字下划线' })
    }
    if (password.length < 6) {
      return res.status(400).json({ error: '密码至少 6 位' })
    }
    const taken = db.prepare('SELECT id FROM users WHERE username = ?').get(username) ||
      db.prepare('SELECT id FROM sub_accounts WHERE username = ?').get(username)
    if (taken) return res.status(400).json({ error: '这个账号名已被占用' })

    // 子账号不能叫保留字（与主账号规则一致）
    const RESERVED = ['admin', 'root', 'system', 'teacher', 'guest', 'classanimal', 'petgarden']
    if (RESERVED.includes(username.toLowerCase())) {
      return res.status(400).json({ error: '这个账号名不可用' })
    }

    const id = uuidv4()
    db.prepare(
      'INSERT INTO sub_accounts (id, parent_user_id, username, password_hash, display_name, role, created_at) VALUES (?, ?, ?, ?, ?, ?, ?)'
    ).run(id, req.userId, username, hashPassword(password), displayName || username, role, Date.now())

    res.json({ success: true, teacher: { id, username, displayName: displayName || username, role } })
  } catch (error) {
    console.error('[TEACHERS] 创建失败:', error.message)
    res.status(500).json({ error: '创建协作者失败' })
  }
})

router.put('/:id', writeAuthMiddleware, (req, res) => {
  if (!isOwner(req, res)) return
  try {
    const row = db.prepare('SELECT * FROM sub_accounts WHERE id = ? AND parent_user_id = ?').get(req.params.id, req.userId)
    if (!row) return res.status(404).json({ error: '协作者不存在' })

    const displayName = req.body?.displayName !== undefined ? String(req.body.displayName).trim().slice(0, 20) : row.display_name
    const role = req.body?.role === 'viewer' ? 'viewer' : (req.body?.role === 'editor' ? 'editor' : row.role)
    const password = typeof req.body?.password === 'string' ? req.body.password : ''

    if (password && password.length < 6) return res.status(400).json({ error: '密码至少 6 位' })

    if (password) {
      db.prepare('UPDATE sub_accounts SET display_name = ?, role = ?, password_hash = ? WHERE id = ?')
        .run(displayName, role, hashPassword(password), row.id)
    } else {
      db.prepare('UPDATE sub_accounts SET display_name = ?, role = ? WHERE id = ?').run(displayName, role, row.id)
    }
    res.json({ success: true })
  } catch (error) {
    console.error('[TEACHERS] 更新失败:', error.message)
    res.status(500).json({ error: '更新失败' })
  }
})

router.delete('/:id', writeAuthMiddleware, (req, res) => {
  if (!isOwner(req, res)) return
  try {
    const info = db.prepare('DELETE FROM sub_accounts WHERE id = ? AND parent_user_id = ?').run(req.params.id, req.userId)
    if (!info.changes) return res.status(404).json({ error: '协作者不存在' })
    res.json({ success: true })
  } catch (error) {
    res.status(500).json({ error: '删除失败' })
  }
})

export default router
