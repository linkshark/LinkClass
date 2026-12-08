import { Router } from 'express'
import { randomUUID } from 'node:crypto'
import { db } from '../db.js'
import { authMiddleware, writeAuthMiddleware } from '../middleware/auth.js'
import { broadcast } from '../realtime.js'

const router = Router()

// 班级噪音管理（2026-12-08）
// 边界写死：只接收"音量数值 + 时间"，不接收任何音频；不做学生级标签；不自动加分。
// 数据用途：老师看到"今天吵了几次/什么时段吵"，以及给安静挑战留个记录。

const DEFAULT_SETTINGS = {
  enabled: true,
  threshold: 62,      // 0-100，超过即视为吵闹
  sustainSec: 4,      // 连续超过多少秒才记一次（防咳嗽/关门误判）
  chime: true,        // 超标时大屏是否响提示音
  autoRecord: true,   // 是否自动记录事件
  scaleMax: 100
}

function ownClass(classId, userId) {
  return db.prepare('SELECT id, name FROM classes WHERE id = ? AND user_id = ?').get(classId, userId)
}

function readSettings() {
  try {
    const row = db.prepare('SELECT value FROM settings WHERE key = ?').get('noise_settings')
    if (!row) return { ...DEFAULT_SETTINGS }
    const parsed = JSON.parse(row.value)
    return { ...DEFAULT_SETTINGS, ...parsed }
  } catch {
    return { ...DEFAULT_SETTINGS }
  }
}

function writeSettings(patch) {
  const base = readSettings()
  // 只覆盖请求里真正带了的字段：否则「只改阈值」会把提示音/自动记录一起关掉
  const next = { ...base }
  for (const k of Object.keys(patch)) {
    if (patch[k] !== undefined && patch[k] !== null) next[k] = patch[k]
  }
  // 夹紧取值范围，避免前端传坏值导致大屏永远红
  next.threshold = Math.min(95, Math.max(20, Math.round(Number(next.threshold) || DEFAULT_SETTINGS.threshold)))
  next.sustainSec = Math.min(30, Math.max(1, Math.round(Number(next.sustainSec) || DEFAULT_SETTINGS.sustainSec)))
  next.enabled = !!next.enabled
  next.chime = !!next.chime
  next.autoRecord = !!next.autoRecord
  db.prepare('INSERT INTO settings (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value')
    .run('noise_settings', JSON.stringify(next))
  return next
}

// 读设置（大屏与后台共用）
router.get('/settings/:classId', authMiddleware, (req, res) => {
  const cls = ownClass(req.params.classId, req.userId)
  if (!cls) return res.status(404).json({ error: '班级不存在或无权访问' })
  res.json({ settings: readSettings() })
})

// 改设置（阈值/持续秒数/提示音/自动记录）
router.put('/settings/:classId', writeAuthMiddleware, (req, res) => {
  try {
    const cls = ownClass(req.params.classId, req.userId)
    if (!cls) return res.status(404).json({ error: '班级不存在或无权访问' })
    const body = req.body || {}
    const next = writeSettings({
      enabled: body.enabled,
      threshold: body.threshold,
      sustainSec: body.sustainSec,
      chime: body.chime,
      autoRecord: body.autoRecord
    })
    res.json({ success: true, settings: next })
  } catch (error) {
    console.error('[NOISE] 设置保存失败:', error.message)
    res.status(500).json({ error: '保存失败' })
  }
})

// 记录一次噪音事件（由前端在"持续超标"结束时调用）
router.post('/events', writeAuthMiddleware, (req, res) => {
  try {
    const { classId, startedAt, endedAt, maxLevel, avgLevel, threshold, source, note } = req.body || {}
    if (!classId) return res.status(400).json({ error: '缺少 classId' })
    const cls = ownClass(classId, req.userId)
    if (!cls) return res.status(404).json({ error: '班级不存在或无权访问' })

    const start = Number(startedAt) || Date.now()
    const end = Number(endedAt) || Date.now()
    const duration = Math.max(0, end - start)
    if (duration > 3 * 60 * 60 * 1000) return res.status(400).json({ error: '单次噪音时长异常' })

    const clamp = (v) => Math.min(100, Math.max(0, Math.round(Number(v) || 0)))
    const id = randomUUID()
    const now = Date.now()
    const row = {
      id,
      classId,
      startedAt: start,
      endedAt: end,
      durationMs: duration,
      maxLevel: clamp(maxLevel),
      avgLevel: clamp(avgLevel),
      threshold: clamp(threshold),
      source: ['screen', 'admin', 'challenge'].includes(source) ? source : 'screen',
      note: typeof note === 'string' ? note.slice(0, 100) : null,
      createdAt: now
    }
    db.prepare(`
      INSERT INTO noise_events (id, class_id, started_at, ended_at, duration_ms, max_level, avg_level, threshold, source, note, created_at)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    `).run(row.id, row.classId, row.startedAt, row.endedAt, row.durationMs, row.maxLevel, row.avgLevel, row.threshold, row.source, row.note, row.createdAt)

    broadcast('noise_event', { classId, event: row })
    res.json({ success: true, event: row })
  } catch (error) {
    console.error('[NOISE] 事件记录失败:', error.message)
    res.status(500).json({ error: '记录失败' })
  }
})

// 列表（后台用）
router.get('/events/:classId', authMiddleware, (req, res) => {
  try {
    const cls = ownClass(req.params.classId, req.userId)
    if (!cls) return res.status(404).json({ error: '班级不存在或无权访问' })
    const limit = Math.min(200, Math.max(1, parseInt(req.query.limit, 10) || 50))
    const rows = db.prepare(`
      SELECT id, started_at, ended_at, duration_ms, max_level, avg_level, threshold, source, note
      FROM noise_events WHERE class_id = ? ORDER BY started_at DESC LIMIT ?
    `).all(cls.id, limit)
    res.json({
      items: rows.map((r) => ({
        id: r.id,
        startedAt: r.started_at,
        endedAt: r.ended_at,
        durationMs: r.duration_ms,
        maxLevel: r.max_level,
        avgLevel: r.avg_level,
        threshold: r.threshold,
        source: r.source,
        note: r.note
      })),
      total: db.prepare('SELECT COUNT(*) c FROM noise_events WHERE class_id = ?').get(cls.id).c
    })
  } catch (error) {
    res.status(500).json({ error: '加载失败' })
  }
})

// 今日 / 近 7 天统计
router.get('/summary/:classId', authMiddleware, (req, res) => {
  try {
    const cls = ownClass(req.params.classId, req.userId)
    if (!cls) return res.status(404).json({ error: '班级不存在或无权访问' })

    const now = new Date()
    const pad = (n) => String(n).padStart(2, '0')
    const todayStart = new Date(now.getFullYear(), now.getMonth(), now.getDate()).getTime()
    const weekStart = todayStart - 6 * 24 * 60 * 60 * 1000

    const today = db.prepare(`
      SELECT COUNT(*) AS count, COALESCE(SUM(duration_ms), 0) AS duration, COALESCE(MAX(max_level), 0) AS peak
      FROM noise_events WHERE class_id = ? AND started_at >= ?
    `).get(cls.id, todayStart)

    const week = db.prepare(`
      SELECT COUNT(*) AS count, COALESCE(SUM(duration_ms), 0) AS duration, COALESCE(MAX(max_level), 0) AS peak
      FROM noise_events WHERE class_id = ? AND started_at >= ?
    `).get(cls.id, weekStart)

    // 按小时分布（今日），给老师看"哪节课最吵"
    const byHour = db.prepare(`
      SELECT CAST(strftime('%H', started_at / 1000, 'unixepoch', 'localtime') AS INTEGER) AS hour,
             COUNT(*) AS count, COALESCE(SUM(duration_ms), 0) AS duration
      FROM noise_events WHERE class_id = ? AND started_at >= ?
      GROUP BY hour ORDER BY hour
    `).all(cls.id, todayStart)

    const challenges = db.prepare(`
      SELECT id, started_at, ended_at, target_seconds, over_count, max_level, status
      FROM quiet_challenges WHERE class_id = ? ORDER BY started_at DESC LIMIT 10
    `).all(cls.id)

    res.json({
      today: { count: today.count, durationMs: today.duration, peak: today.peak },
      week: { count: week.count, durationMs: week.duration, peak: week.peak },
      byHour: byHour.map((r) => ({ hour: r.hour, count: r.count, durationMs: r.duration })),
      challenges: challenges.map((c) => ({
        id: c.id,
        startedAt: c.started_at,
        endedAt: c.ended_at,
        targetSeconds: c.target_seconds,
        overCount: c.over_count,
        maxLevel: c.max_level,
        status: c.status
      })),
      settings: readSettings()
    })
  } catch (error) {
    console.error('[NOISE] 汇总失败:', error.message)
    res.status(500).json({ error: '统计失败' })
  }
})

// 安静挑战：开始 / 结束 / 取消
router.post('/challenge/:classId/start', writeAuthMiddleware, (req, res) => {
  try {
    const cls = ownClass(req.params.classId, req.userId)
    if (!cls) return res.status(404).json({ error: '班级不存在或无权访问' })
    const target = Math.min(1800, Math.max(30, Math.round(Number(req.body?.targetSeconds) || 300)))
    const id = randomUUID()
    db.prepare(`
      INSERT INTO quiet_challenges (id, class_id, started_at, target_seconds, status, created_at)
      VALUES (?, ?, ?, ?, 'running', ?)
    `).run(id, cls.id, Date.now(), target, Date.now())
    res.json({ success: true, challenge: { id, targetSeconds: target, startedAt: Date.now() } })
  } catch (error) {
    res.status(500).json({ error: '开始失败' })
  }
})

router.post('/challenge/:id/finish', writeAuthMiddleware, (req, res) => {
  try {
    const ch = db.prepare('SELECT * FROM quiet_challenges WHERE id = ?').get(req.params.id)
    if (!ch) return res.status(404).json({ error: '挑战不存在' })
    const cls = ownClass(ch.class_id, req.userId)
    if (!cls) return res.status(403).json({ error: '无权操作' })
    const over = Math.max(0, Math.min(999, Math.round(Number(req.body?.overCount) || 0)))
    const maxLevel = Math.min(100, Math.max(0, Math.round(Number(req.body?.maxLevel) || 0)))
    const status = req.body?.cancelled ? 'cancelled' : 'done'
    db.prepare('UPDATE quiet_challenges SET ended_at = ?, over_count = ?, max_level = ?, status = ? WHERE id = ?')
      .run(Date.now(), over, maxLevel, status, ch.id)
    res.json({ success: true, challenge: { id: ch.id, overCount: over, maxLevel, status } })
  } catch (error) {
    res.status(500).json({ error: '结束失败' })
  }
})


// ---------------- 班级荣誉（安静挑战达成等，老师确认后记录） ----------------
const ACH_TITLES = {
  quiet: '安静小达人',
  honor: '班级荣誉',
  activity: '活动之星'
}

router.get('/achievements/:classId', authMiddleware, (req, res) => {
  try {
    const cls = ownClass(req.params.classId, req.userId)
    if (!cls) return res.status(404).json({ error: '班级不存在或无权访问' })
    const rows = db.prepare(`
      SELECT id, kind, title, note, achieved_at FROM class_achievements
      WHERE class_id = ? ORDER BY achieved_at DESC LIMIT 50
    `).all(cls.id)
    res.json({
      items: rows.map((r) => ({ id: r.id, kind: r.kind, title: r.title, note: r.note, achievedAt: r.achieved_at }))
    })
  } catch (error) {
    res.status(500).json({ error: '加载失败' })
  }
})

router.post('/achievements', writeAuthMiddleware, (req, res) => {
  try {
    const body = req.body || {}
    const classId = typeof body.classId === 'string' ? body.classId : ''
    if (!classId) return res.status(400).json({ error: '缺少 classId' })
    const cls = ownClass(classId, req.userId)
    if (!cls) return res.status(404).json({ error: '班级不存在或无权访问' })
    const kind = ['honor', 'quiet', 'activity'].includes(body.kind) ? body.kind : 'honor'
    const title = String(body.title || ACH_TITLES[kind] || '班级荣誉').trim().slice(0, 30)
    if (!title) return res.status(400).json({ error: '荣誉名称不能为空' })
    const note = typeof body.note === 'string' ? body.note.trim().slice(0, 200) : null
    const id = randomUUID()
    const now = Date.now()
    db.prepare(`
      INSERT INTO class_achievements (id, class_id, kind, title, note, achieved_at, created_at)
      VALUES (?, ?, ?, ?, ?, ?, ?)
    `).run(id, cls.id, kind, title, note, now, now)
    broadcast('class_achievement', { classId: cls.id, achievement: { id, kind, title, note, achievedAt: now } })
    res.json({ success: true, achievement: { id, kind, title, note, achievedAt: now } })
  } catch (error) {
    console.error('[NOISE] 荣誉记录失败:', error.message)
    res.status(500).json({ error: '记录失败' })
  }
})

router.delete('/achievements/:id', writeAuthMiddleware, (req, res) => {
  try {
    const row = db.prepare('SELECT class_id FROM class_achievements WHERE id = ?').get(req.params.id)
    if (!row) return res.status(404).json({ error: '记录不存在' })
    const cls = ownClass(row.class_id, req.userId)
    if (!cls) return res.status(403).json({ error: '无权删除' })
    db.prepare('DELETE FROM class_achievements WHERE id = ?').run(req.params.id)
    res.json({ success: true })
  } catch (error) {
    res.status(500).json({ error: '删除失败' })
  }
})

export default router
