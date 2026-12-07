import { Router } from 'express'
import { authMiddleware, writeAuthMiddleware } from '../middleware/auth.js'
import {
  PRESETS,
  publicAIConfig,
  saveAIConfig,
  clearAIConfig,
  testConnection,
  resolveAIConfig
} from '../utils/ai.js'

const router = Router()

// 可选服务商清单（含免费额度说明），前台展示用
router.get('/presets', authMiddleware, (req, res) => {
  res.json({ presets: PRESETS })
})

// 当前配置（key 永远脱敏）
router.get('/config', authMiddleware, (req, res) => {
  res.json(publicAIConfig())
})

// 保存配置。支持只测不存（?dryRun=1 + body 里带 apiKey/baseUrl/model）
router.put('/config', writeAuthMiddleware, (req, res) => {
  try {
    const { baseUrl, apiKey, model, provider } = req.body || {}
    if (baseUrl !== undefined && typeof baseUrl !== 'string') {
      return res.status(400).json({ error: 'baseUrl 必须是字符串' })
    }
    if (baseUrl && !/^https?:\/\//i.test(String(baseUrl).trim())) {
      return res.status(400).json({ error: 'baseUrl 需要以 http:// 或 https:// 开头' })
    }
    if (model !== undefined && String(model).length > 120) {
      return res.status(400).json({ error: '模型名太长' })
    }
    if (apiKey !== undefined && String(apiKey).length > 400) {
      return res.status(400).json({ error: 'API Key 太长，确认是不是贴错了' })
    }
    saveAIConfig({ baseUrl, apiKey, model, provider })
    res.json({ success: true, config: publicAIConfig() })
  } catch (error) {
    console.error('[AI] 保存配置失败:', error.message)
    res.status(500).json({ error: '保存失败' })
  }
})

// 连通性测试：默认用已保存配置；body 里可传临时配置（先测再存）
router.post('/test', writeAuthMiddleware, async (req, res) => {
  try {
    const body = req.body || {}
    const saved = resolveAIConfig()
    const cfg = {
      configured: true,
      baseUrl: String(body.baseUrl || saved.baseUrl || '').replace(/\/+$/, ''),
      apiKey: String(body.apiKey || saved.apiKey || ''),
      model: String(body.model || saved.model || ''),
      provider: 'test'
    }
    if (!cfg.baseUrl || !cfg.apiKey || !cfg.model) {
      return res.status(400).json({ error: '请先填 baseUrl、API Key 和模型名再测试' })
    }
    // 带降级：主模型拥堵（智谱 1305/429）时自动试一次备用模型，并如实告知
    const fallbackModel = String(body.fallbackModel || saved.fallbackModel || (saved.provider === 'zhipu' ? 'glm-4-flash' : ''))
    const result = await testConnection({ ...cfg, fallbackModel })
    if (!result.ok) {
      return res.status(200).json({
        ok: false,
        error: result.error,
        reason: result.reason,
        latencyMs: result.latencyMs || 0
      })
    }
    res.json({
      ok: true,
      latencyMs: result.latencyMs,
      model: result.model,
      fallbackFrom: result.fallbackFrom || null,
      notice: result.notice || null,
      reply: String(result.content || '').slice(0, 40)
    })
  } catch (error) {
    console.error('[AI] 测试连接失败:', error.message)
    res.status(500).json({ error: '测试失败' })
  }
})

// 清空配置（回到本地可解释画像）
router.delete('/config', writeAuthMiddleware, (req, res) => {
  try {
    clearAIConfig()
    res.json({ success: true, config: publicAIConfig() })
  } catch (error) {
    res.status(500).json({ error: '清空失败' })
  }
})

export default router
