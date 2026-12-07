// 奖励兑换商城（rewards）：老师配置奖励，学生用积分兑换。
// 表：rewards / redemptions / evaluation_records / students
//
// 关键约定（与评价域一致）：
// 1. 扣分必须写一条负数 evaluation_records（reason=`兑换：奖励名`，category='其他'），
//    并同步 students.total_points 与 pet_exp（不低于 0）；撤销则写一条正数回补
// 2. 扣分 + 记兑换 + 扣库存必须在同一事务里，避免"扣了分没记录"或"超卖"
// 3. stock = -1 表示不限量；enabled=0 时不可兑换
import { Router } from 'express'
import { randomUUID } from 'node:crypto'
import { db } from '../db.js'
import { authMiddleware, writeAuthMiddleware } from '../middleware/auth.js'
import { calculateLevel } from '../utils/level.js'

const router = Router()

const MAX_NAME_LEN = 30
const MAX_DESC_LEN = 200
const MAX_ICON_LEN = 8
const MAX_COST = 10000
const REVOKABLE = new Set(['pending', 'done'])

function ownClass(classId, userId) {
  return db.prepare('SELECT id, name FROM classes WHERE id = ? AND user_id = ?').get(classId, userId)
}

function cleanText(v) {
  if (typeof v !== 'string') return ''
  return v.replace(/[\u0000-\u001F\u007F]/g, '').trim()
}

function toInt(v) {
  if (typeof v === 'number' && Number.isInteger(v)) return v
  if (typeof v === 'string' && /^-?\d+$/.test(v.trim())) return Number(v.trim())
  return null
}

function rewardToJson(row) {
  return {
    id: row.id,
    name: row.name,
    cost: row.cost,
    stock: row.stock === null ? -1 : row.stock,
    enabled: !!row.enabled,
    description: row.description || '',
    icon: row.icon || '🎁',
    redeemedCount: row.redeemed_count || 0
  }
}

function getReward(id) {
  return db.prepare(`
    SELECT r.*,
           (SELECT COUNT(*) FROM redemptions x
             WHERE x.reward_id = r.id AND x.status != 'revoked') AS redeemed_count
    FROM rewards r WHERE r.id = ?
  `).get(id)
}

function redemptionToJson(row) {
  return {
    id: row.id,
    studentId: row.student_id,
    studentName: row.student_name || '（已删除学生）',
    rewardId: row.reward_id,
    rewardName: row.reward_name || '（已删除奖励）',
    rewardIcon: row.reward_icon || '🎁',
    cost: row.cost,
    status: row.status,
    note: row.note || '',
    createdAt: row.created_at
  }
}

// 学生积分变动后同步经验/等级：经验 = max(0, 累计积分)，有宠物时同步等级
function syncStudentPoints(studentId) {
  const s = db.prepare('SELECT * FROM students WHERE id = ?').get(studentId)
  if (!s) return 0
  const exp = Math.max(0, s.total_points || 0)
  if (s.pet_type) {
    db.prepare('UPDATE students SET pet_exp = ?, pet_level = ? WHERE id = ?')
      .run(exp, calculateLevel(exp), studentId)
  } else {
    db.prepare('UPDATE students SET pet_exp = ? WHERE id = ?').run(exp, studentId)
  }
  return s.total_points || 0
}

// GET /api/rewards/:classId —— 奖励列表 + 学生积分（前端兑换时选学生）
router.get('/:classId', authMiddleware, (req, res) => {
  try {
    const cls = ownClass(req.params.classId, req.userId)
    if (!cls) return res.status(404).json({ error: '班级不存在或无权访问' })

    const rows = db.prepare(`
      SELECT r.*,
             (SELECT COUNT(*) FROM redemptions x
               WHERE x.reward_id = r.id AND x.status != 'revoked') AS redeemed_count
      FROM rewards r WHERE r.class_id = ?
      ORDER BY r.created_at ASC, r.id ASC
    `).all(cls.id)
    const students = db.prepare(
      'SELECT id, name, total_points FROM students WHERE class_id = ? ORDER BY student_no IS NULL, student_no ASC, name ASC'
    ).all(cls.id).map((s) => ({ id: s.id, name: s.name, totalPoints: s.total_points || 0 }))

    res.json({ rewards: rows.map(rewardToJson), students })
  } catch (error) {
    console.error('[REWARDS] 读取失败:', error)
    res.status(500).json({ error: '奖励列表加载失败' })
  }
})

// GET /api/rewards/:classId/redemptions?limit=50 —— 兑换流水
router.get('/:classId/redemptions', authMiddleware, (req, res) => {
  try {
    const cls = ownClass(req.params.classId, req.userId)
    if (!cls) return res.status(404).json({ error: '班级不存在或无权访问' })

    const limit = Math.min(200, Math.max(1, Number(req.query.limit) || 50))
    const rows = db.prepare(`
      SELECT x.*, s.name AS student_name, r.name AS reward_name, r.icon AS reward_icon
      FROM redemptions x
      LEFT JOIN students s ON s.id = x.student_id
      LEFT JOIN rewards r ON r.id = x.reward_id
      WHERE x.class_id = ?
      ORDER BY x.created_at DESC
      LIMIT ?
    `).all(cls.id, limit)
    const total = db.prepare('SELECT COUNT(*) AS c FROM redemptions WHERE class_id = ?').get(cls.id).c
    res.json({ items: rows.map(redemptionToJson), total })
  } catch (error) {
    console.error('[REWARDS] 兑换记录读取失败:', error)
    res.status(500).json({ error: '兑换记录加载失败' })
  }
})

// POST /api/rewards —— 新建奖励
router.post('/', writeAuthMiddleware, (req, res) => {
  try {
    const body = req.body || {}
    const classId = typeof body.classId === 'string' ? body.classId : ''
    if (!classId) return res.status(400).json({ error: '缺少 classId' })
    const cls = ownClass(classId, req.userId)
    if (!cls) return res.status(404).json({ error: '班级不存在或无权访问' })

    const name = cleanText(body.name)
    if (!name) return res.status(400).json({ error: '奖励名称不能为空' })
    if (name.length > MAX_NAME_LEN) return res.status(400).json({ error: `奖励名称最多 ${MAX_NAME_LEN} 个字` })

    const cost = toInt(body.cost)
    if (cost === null || cost < 1 || cost > MAX_COST) {
      return res.status(400).json({ error: `兑换价格必须是 1-${MAX_COST} 的整数` })
    }

    let stock = -1
    if (body.stock !== undefined && body.stock !== null && body.stock !== '') {
      const v = toInt(body.stock)
      if (v === null || v < -1 || v > 99999) return res.status(400).json({ error: '库存必须是 -1（不限）或 0-99999 的整数' })
      stock = v
    }

    const description = cleanText(body.description)
    if (description.length > MAX_DESC_LEN) {
      return res.status(400).json({ error: `奖励说明最多 ${MAX_DESC_LEN} 个字` })
    }
    const icon = cleanText(body.icon).slice(0, MAX_ICON_LEN) || '🎁'

    const dup = db.prepare('SELECT id FROM rewards WHERE class_id = ? AND name = ?').get(cls.id, name)
    if (dup) return res.status(400).json({ error: '已经有同名奖励了' })

    const id = randomUUID()
    db.prepare(`
      INSERT INTO rewards (id, class_id, name, cost, stock, enabled, description, icon, created_at)
      VALUES (?, ?, ?, ?, ?, 1, ?, ?, ?)
    `).run(id, cls.id, name, cost, stock, description, icon, Date.now())

    res.json({ success: true, reward: rewardToJson(getReward(id)) })
  } catch (error) {
    console.error('[REWARDS] 新建失败:', error)
    res.status(500).json({ error: '新建奖励失败' })
  }
})

// POST /api/rewards/redemptions/:id/revoke —— 撤销兑换并退回积分（只能撤销一次）
router.post('/redemptions/:id/revoke', writeAuthMiddleware, (req, res) => {
  try {
    const row = db.prepare(`
      SELECT x.*, r.name AS reward_name
      FROM redemptions x LEFT JOIN rewards r ON r.id = x.reward_id
      WHERE x.id = ?
    `).get(req.params.id)
    if (!row) return res.status(404).json({ error: '兑换记录不存在' })
    const cls = ownClass(row.class_id, req.userId)
    if (!cls) return res.status(404).json({ error: '班级不存在或无权访问' })
    if (!REVOKABLE.has(row.status)) return res.status(400).json({ error: '这条兑换已经撤销过了' })

    const now = Date.now()
    const result = db.transaction(() => {
      // 双重保险：只有还没撤销的才更新，避免并发重复回补
      const changed = db.prepare(
        `UPDATE redemptions SET status = 'revoked' WHERE id = ? AND status IN ('pending','done')`
      ).run(row.id)
      if (changed.changes !== 1) return { error: '这条兑换已经撤销过了' }

      const reason = `撤销兑换：${row.reward_name || '奖励'}`
      db.prepare(`
        INSERT INTO evaluation_records (id, class_id, student_id, points, reason, category, timestamp)
        VALUES (?, ?, ?, ?, ?, '其他', ?)
      `).run(randomUUID(), row.class_id, row.student_id, row.cost, reason, now)

      db.prepare('UPDATE students SET total_points = total_points + ? WHERE id = ?')
        .run(row.cost, row.student_id)
      const remainingPoints = syncStudentPoints(row.student_id)

      // 有库存上限的奖励，撤销时把库存还回去
      if (row.reward_id) {
        db.prepare('UPDATE rewards SET stock = stock + 1 WHERE id = ? AND stock >= 0').run(row.reward_id)
      }

      return { ok: true, remainingPoints }
    })()

    if (result.error) return res.status(400).json({ error: result.error })
    res.json({ success: true, remainingPoints: result.remainingPoints })
  } catch (error) {
    console.error('[REWARDS] 撤销失败:', error)
    res.status(500).json({ error: '撤销失败，请稍后重试' })
  }
})

// POST /api/rewards/:id/redeem —— 学生兑换（事务：扣分 + 记录 + 扣库存）
router.post('/:id/redeem', writeAuthMiddleware, (req, res) => {
  try {
    const body = req.body || {}
    const studentId = typeof body.studentId === 'string' ? body.studentId : ''
    if (!studentId) return res.status(400).json({ error: '缺少 studentId' })

    const reward = db.prepare('SELECT * FROM rewards WHERE id = ?').get(req.params.id)
    if (!reward) return res.status(404).json({ error: '奖励不存在' })
    const cls = ownClass(reward.class_id, req.userId)
    if (!cls) return res.status(404).json({ error: '班级不存在或无权访问' })

    const now = Date.now()
    const result = db.transaction(() => {
      // 事务内重新读，避免并发兑换导致积分/库存穿透
      const freshReward = db.prepare('SELECT * FROM rewards WHERE id = ?').get(reward.id)
      if (!freshReward || !freshReward.enabled) return { error: '这个奖励已下架，暂时不能兑换' }
      if (freshReward.stock >= 0 && freshReward.stock <= 0) return { error: '这个奖励已经被兑完了' }

      const student = db.prepare('SELECT * FROM students WHERE id = ? AND class_id = ?').get(studentId, cls.id)
      if (!student) return { error: '学生不存在或不属于该班级' }
      if ((student.total_points || 0) < freshReward.cost) {
        return { error: `积分不够：需要 ${freshReward.cost} 分，当前只有 ${student.total_points || 0} 分` }
      }

      const redemptionId = randomUUID()
      db.prepare(`
        INSERT INTO redemptions (id, class_id, student_id, reward_id, cost, status, note, created_at)
        VALUES (?, ?, ?, ?, ?, 'pending', ?, ?)
      `).run(redemptionId, cls.id, student.id, freshReward.id, freshReward.cost, '', now)

      const reason = `兑换：${freshReward.name}`
      db.prepare(`
        INSERT INTO evaluation_records (id, class_id, student_id, points, reason, category, timestamp)
        VALUES (?, ?, ?, ?, ?, '其他', ?)
      `).run(randomUUID(), cls.id, student.id, -freshReward.cost, reason, now)

      db.prepare('UPDATE students SET total_points = total_points - ? WHERE id = ?')
        .run(freshReward.cost, student.id)
      const remainingPoints = syncStudentPoints(student.id)

      if (freshReward.stock >= 0) {
        db.prepare('UPDATE rewards SET stock = stock - 1 WHERE id = ? AND stock > 0').run(freshReward.id)
      }

      return { ok: true, redemptionId, remainingPoints, cost: freshReward.cost }
    })()

    if (result.error) return res.status(400).json({ error: result.error })

    const redemption = db.prepare(`
      SELECT x.*, s.name AS student_name, r.name AS reward_name, r.icon AS reward_icon
      FROM redemptions x
      LEFT JOIN students s ON s.id = x.student_id
      LEFT JOIN rewards r ON r.id = x.reward_id
      WHERE x.id = ?
    `).get(result.redemptionId)

    res.json({
      success: true,
      redemption: redemptionToJson(redemption),
      remainingPoints: result.remainingPoints
    })
  } catch (error) {
    console.error('[REWARDS] 兑换失败:', error)
    res.status(500).json({ error: '兑换失败，请稍后重试' })
  }
})

// PUT /api/rewards/:id —— 改名/改价/上下架/库存
router.put('/:id', writeAuthMiddleware, (req, res) => {
  try {
    const row = db.prepare('SELECT * FROM rewards WHERE id = ?').get(req.params.id)
    if (!row) return res.status(404).json({ error: '奖励不存在' })
    const cls = ownClass(row.class_id, req.userId)
    if (!cls) return res.status(404).json({ error: '班级不存在或无权访问' })

    const body = req.body || {}
    const fields = []

    if (body.name !== undefined) {
      const name = cleanText(body.name)
      if (!name) return res.status(400).json({ error: '奖励名称不能为空' })
      if (name.length > MAX_NAME_LEN) return res.status(400).json({ error: `奖励名称最多 ${MAX_NAME_LEN} 个字` })
      const dup = db.prepare('SELECT id FROM rewards WHERE class_id = ? AND name = ? AND id != ?')
        .get(cls.id, name, row.id)
      if (dup) return res.status(400).json({ error: '已经有同名奖励了' })
      fields.push(['name', name])
    }

    if (body.cost !== undefined) {
      const cost = toInt(body.cost)
      if (cost === null || cost < 1 || cost > MAX_COST) {
        return res.status(400).json({ error: `兑换价格必须是 1-${MAX_COST} 的整数` })
      }
      fields.push(['cost', cost])
    }

    if (body.stock !== undefined) {
      const stock = toInt(body.stock)
      if (stock === null || stock < -1 || stock > 99999) {
        return res.status(400).json({ error: '库存必须是 -1（不限）或 0-99999 的整数' })
      }
      fields.push(['stock', stock])
    }

    if (body.enabled !== undefined) {
      const enabled = body.enabled === true || body.enabled === 1 || body.enabled === '1' ? 1 : 0
      fields.push(['enabled', enabled])
    }

    if (body.description !== undefined) {
      const description = cleanText(body.description)
      if (description.length > MAX_DESC_LEN) {
        return res.status(400).json({ error: `奖励说明最多 ${MAX_DESC_LEN} 个字` })
      }
      fields.push(['description', description])
    }

    if (body.icon !== undefined) {
      fields.push(['icon', cleanText(body.icon).slice(0, MAX_ICON_LEN) || '🎁'])
    }

    if (!fields.length) return res.status(400).json({ error: '没有需要修改的内容' })
    const sets = fields.map((f) => `${f[0]} = ?`).join(', ')
    db.prepare(`UPDATE rewards SET ${sets} WHERE id = ?`).run(...fields.map((f) => f[1]), row.id)

    res.json({ success: true, reward: rewardToJson(getReward(row.id)) })
  } catch (error) {
    console.error('[REWARDS] 更新失败:', error)
    res.status(500).json({ error: '更新奖励失败' })
  }
})

// DELETE /api/rewards/:id —— 删除奖励（兑换流水保留，历史仍可查）
router.delete('/:id', writeAuthMiddleware, (req, res) => {
  try {
    const row = db.prepare('SELECT * FROM rewards WHERE id = ?').get(req.params.id)
    if (!row) return res.status(404).json({ error: '奖励不存在' })
    const cls = ownClass(row.class_id, req.userId)
    if (!cls) return res.status(404).json({ error: '班级不存在或无权访问' })

    db.prepare('DELETE FROM rewards WHERE id = ?').run(row.id)
    res.json({ success: true, id: row.id })
  } catch (error) {
    console.error('[REWARDS] 删除失败:', error)
    res.status(500).json({ error: '删除奖励失败' })
  }
})

export default router
