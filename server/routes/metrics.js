import { Router } from 'express'
import { v4 as uuidv4 } from 'uuid'
import { db } from '../db.js'
import { authMiddleware, writeAuthMiddleware } from '../middleware/auth.js'

const router = Router()

const ALLOWED_TYPES = new Set(['error', 'api_slow', 'ws', 'action', 'perf'])
const MAX_BATCH = 100
const MAX_NAME = 80
const MAX_VALUE = 800

function clip(v, n) {
  const s = typeof v === 'string' ? v : JSON.stringify(v ?? null)
  return s ? s.slice(0, n) : null
}

/**
 * 使用行为自检上报：前端把错误/慢请求/断线重连/功能使用批量送上来。
 * 设计原则：只在本地跑，不外发；保留 30 天；失败静默，绝不影响课堂使用。
 */
const eventHits = new Map()
router.post('/events', writeAuthMiddleware, (req, res) => {
  // 简单限流：同一个 IP 每分钟最多 30 批（埋点是前端自动上报，游客页也会发，不能要求教师身份）
  const ip = req.headers['x-real-ip'] || req.ip || 'unknown'
  const now0 = Date.now()
  const rec = eventHits.get(ip)
  if (!rec || now0 - rec.firstAt > 60 * 1000) {
    eventHits.set(ip, { count: 1, firstAt: now0 })
  } else if (rec.count > 30) {
    return res.status(429).json({ error: '上报太频繁' })
  } else {
    rec.count += 1
  }
  try {
    const { sessionId, events } = req.body || {}
    if (!Array.isArray(events) || !events.length) {
      return res.status(400).json({ error: 'events 不能为空' })
    }
    if (events.length > MAX_BATCH) {
      return res.status(400).json({ error: `单次最多 ${MAX_BATCH} 条` })
    }

    const sid = typeof sessionId === 'string' ? sessionId.slice(0, 40) : null
    const ua = clip(req.headers['user-agent'] || '', 200)
    const now = Date.now()

    const insert = db.prepare(
      'INSERT INTO usage_events (id, ts, session_id, type, name, value, ua, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?)'
    )
    let saved = 0
    const run = db.transaction(() => {
      for (const e of events) {
        if (!e || typeof e !== 'object') continue
        const type = String(e.type || '')
        if (!ALLOWED_TYPES.has(type)) continue
        const name = clip(e.name || '', MAX_NAME)
        if (!name) continue
        // 防御：perf 事件必须是毫秒耗时，历史上有客户端把 Date.now() 时间戳当耗时写入，
        // 会把"加载性能"污染成 57 年（2026-12-08 黑盒报告 M-1）
        if (type === 'perf') {
          const num = Number(e.value)
          if (!Number.isFinite(num) || num < 0 || num > 1e8) continue
        }
        const ts = Number(e.ts) > 0 ? Number(e.ts) : now
        insert.run(uuidv4(), ts, sid, type, name, clip(e.value, MAX_VALUE), ua, now)
        saved++
      }
    })
    run()

    res.json({ success: true, saved })
  } catch (error) {
    console.error('[METRICS] 上报失败:', error.message)
    // 上报失败不能影响前端，永远 200
    res.json({ success: false })
  }
})

/**
 * 自检汇总：给后台"系统健康"页用
 */
router.get('/summary', authMiddleware, (req, res) => {
  try {
    const days = Math.min(30, Math.max(1, Number(req.query.days) || 7))
    const since = Date.now() - days * 24 * 60 * 60 * 1000

    const byType = db.prepare(
      'SELECT type, COUNT(*) AS cnt FROM usage_events WHERE ts >= ? GROUP BY type ORDER BY cnt DESC'
    ).all(since)

    const topActions = db.prepare(
      "SELECT name, COUNT(*) AS cnt FROM usage_events WHERE ts >= ? AND type = 'action' GROUP BY name ORDER BY cnt DESC LIMIT 12"
    ).all(since)

    const errors = db.prepare(
      "SELECT ts, name, value, session_id FROM usage_events WHERE ts >= ? AND type = 'error' ORDER BY ts DESC LIMIT 20"
    ).all(since)

    const slowApis = db.prepare(
      "SELECT name, COUNT(*) AS cnt FROM usage_events WHERE ts >= ? AND type = 'api_slow' GROUP BY name ORDER BY cnt DESC LIMIT 10"
    ).all(since)

    const wsEvents = db.prepare(
      "SELECT name, COUNT(*) AS cnt FROM usage_events WHERE ts >= ? AND type = 'ws' GROUP BY name ORDER BY cnt DESC"
    ).all(since)

    // 按天统计活跃会话（用来判断"有没有人在用"）
    const daily = db.prepare(`
      SELECT date(ts/1000, 'unixepoch', 'localtime') AS day,
             COUNT(DISTINCT session_id) AS sessions,
             COUNT(*) AS events
      FROM usage_events WHERE ts >= ? GROUP BY day ORDER BY day DESC LIMIT 14
    `).all(since)

    const perf = db.prepare(
      "SELECT name, AVG(CAST(value AS REAL)) AS avg, MAX(CAST(value AS REAL)) AS max, COUNT(*) AS cnt FROM usage_events WHERE ts >= ? AND type = 'perf' AND CAST(value AS REAL) BETWEEN 0 AND 100000000 GROUP BY name"
    ).all(since)

    res.json({
      days,
      since,
      total: byType.reduce((n, r) => n + r.cnt, 0),
      byType,
      topActions,
      errors,
      slowApis,
      wsEvents,
      daily,
      perf
    })
  } catch (error) {
    console.error('[METRICS] 汇总失败:', error)
    res.status(500).json({ error: '自检汇总失败' })
  }
})

// 清理旧数据（保留最近 N 天，默认 30）
router.post('/purge', writeAuthMiddleware, (req, res) => {
  try {
    const keep = Math.min(365, Math.max(1, Number(req.body?.keepDays) || 30))
    const before = Date.now() - keep * 24 * 60 * 60 * 1000
    const info = db.prepare('DELETE FROM usage_events WHERE ts < ?').run(before)
    res.json({ success: true, removed: info.changes, keepDays: keep })
  } catch (error) {
    res.status(500).json({ error: '清理失败' })
  }
})

export default router
