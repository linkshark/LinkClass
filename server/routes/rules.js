import { Router } from 'express'
import { v4 as uuidv4 } from 'uuid'
import { db } from '../db.js'
import { authMiddleware, writeAuthMiddleware } from '../middleware/auth.js'

const router = Router()

// 规则分两类：
//   · 内置规则（is_custom = 0，user_id 为 NULL）——所有人可见，不可删
//   · 自定义规则（is_custom = 1）——只有创建者能看到、能删
// 2026-12-07 安全整改：原来规则表全局共享，任何登录用户都能读/删别人的规则。
const MAX_POINTS = 50 // 单条规则分值上限（-50 ~ 50）
const MAX_NAME = 20

function cleanText(v) {
  return typeof v === 'string' ? v.trim() : ''
}

// 获取规则列表（需登录；游客 token 也可以读，单账号隔离）
router.get('/', authMiddleware, (req, res) => {
  const rules = db.prepare(`
    SELECT * FROM evaluation_rules
    WHERE user_id IS NULL OR user_id = ?
    ORDER BY category, points DESC
  `).all(req.userId)
  res.json({ rules })
})

// 添加自定义规则
router.post('/', writeAuthMiddleware, (req, res) => {
  const name = cleanText(req.body?.name)
  const category = cleanText(req.body?.category) || '其他'
  const points = Number(req.body?.points)

  if (!name) return res.status(400).json({ error: '规则名不能为空' })
  if (name.length > MAX_NAME) return res.status(400).json({ error: `规则名最多 ${MAX_NAME} 个字` })
  if (!Number.isInteger(points) || points === 0 || Math.abs(points) > MAX_POINTS) {
    return res.status(400).json({ error: `分值必须是 -${MAX_POINTS}~${MAX_POINTS} 的非零整数` })
  }

  const id = uuidv4()
  const now = Date.now()
  db.prepare('INSERT INTO evaluation_rules (id, name, points, category, is_custom, created_at, user_id) VALUES (?, ?, ?, ?, 1, ?, ?)')
    .run(id, name, points, category, now, req.userId)
  res.json({ id, name, points, category, is_custom: 1, created_at: now, user_id: req.userId })
})

// 删除自定义规则（只能删自己的；内置规则不可删）
router.delete('/:id', writeAuthMiddleware, (req, res) => {
  const rule = db.prepare('SELECT id, is_custom, user_id FROM evaluation_rules WHERE id = ?').get(req.params.id)
  if (!rule) return res.status(404).json({ error: '规则不存在' })
  if (!rule.is_custom || rule.user_id !== req.userId) {
    return res.status(403).json({ error: '只能删除自己创建的自定义规则' })
  }
  db.prepare('DELETE FROM evaluation_rules WHERE id = ? AND user_id = ?').run(req.params.id, req.userId)
  res.json({ success: true })
})

export default router
