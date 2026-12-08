// 管理员配置发件邮箱（SMTP）+ 测试发送；仅 is_admin 可访问
import { Router } from 'express'
import { authMiddleware, writeAuthMiddleware } from '../middleware/auth.js'
import { SMTP_PRESETS, publicMailConfig, saveMailConfig, clearMailConfig, sendTestMail, resolveMailConfig } from '../utils/mailer.js'

const router = Router()

function requireAdmin(req, res) {
  if (req.isAdmin) return true
  res.status(403).json({ error: '仅管理员可访问' })
  return false
}

router.get('/presets', authMiddleware, (req, res) => {
  if (!requireAdmin(req, res)) return
  res.json({ presets: SMTP_PRESETS })
})

router.get('/config', authMiddleware, (req, res) => {
  if (!requireAdmin(req, res)) return
  res.json(publicMailConfig())
})

router.put('/config', writeAuthMiddleware, (req, res) => {
  if (!requireAdmin(req, res)) return
  try {
    const b = req.body || {}
    if (b.host !== undefined && String(b.host).length > 120) return res.status(400).json({ error: '服务器地址太长' })
    if (b.port !== undefined && (Number(b.port) < 1 || Number(b.port) > 65535)) return res.status(400).json({ error: '端口不合法' })
    saveMailConfig({
      host: b.host,
      port: b.port,
      secure: b.secure === undefined ? undefined : (b.secure ? '1' : '0'),
      user: b.user,
      pass: b.pass,
      from: b.from,
      fromName: b.fromName
    })
    res.json({ success: true, config: publicMailConfig() })
  } catch (e) {
    console.error('[MAIL] 保存失败:', e.message)
    res.status(500).json({ error: '保存失败' })
  }
})

router.post('/test', writeAuthMiddleware, async (req, res) => {
  if (!requireAdmin(req, res)) return
  const to = String(req.body?.to || resolveMailConfig().from || '')
  if (!to) return res.status(400).json({ error: '请填写收件邮箱' })
  const r = await sendTestMail(to)
  res.json(r)
})

router.delete('/config', writeAuthMiddleware, (req, res) => {
  if (!requireAdmin(req, res)) return
  clearMailConfig()
  res.json({ success: true, config: publicMailConfig() })
})

export default router
