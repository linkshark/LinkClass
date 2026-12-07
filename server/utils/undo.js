// 操作日志（撤销中心）写入工具
// 设计原则：日志只是旁路记录，任何失败都不能影响主业务写入。
// 因此这里全部 try/catch 吞掉异常，只打 warn。
import { v4 as uuidv4 } from 'uuid'
import { db } from '../db.js'

// 把任意值安全序列化成 JSON 字符串（循环引用/不可序列化一律降级为 null）
function safeJson(value) {
  if (value === undefined || value === null) return null
  try {
    return JSON.stringify(value)
  } catch {
    return null
  }
}

function safeParse(text) {
  if (!text) return null
  try {
    return JSON.parse(text)
  } catch {
    return null
  }
}

/**
 * 记录一条可撤销的操作日志
 * @param {object} opts
 * @param {string} [opts.classId] 班级 id（可为空，如全局操作）
 * @param {string} [opts.userId] 账号 id（归属校验用）
 * @param {string} [opts.actor] 实际操作人（子账号场景记录真实老师）
 * @param {string} opts.action create|update|delete|clear|score|import|restore
 * @param {string} opts.entity student|class|evaluation|observation|comms|reward|position
 * @param {string} [opts.entityId] 实体 id
 * @param {*} [opts.before] 操作前快照
 * @param {*} [opts.after] 操作后快照
 * @returns {string|null} 日志 id（成功）或 null（失败/被吞）
 */
export function recordUndo({ classId, userId, actor, action, entity, entityId, before, after } = {}) {
  try {
    if (!action || !entity) return null
    const id = uuidv4()
    db.prepare(`
      INSERT INTO undo_log (id, class_id, user_id, actor, action, entity, entity_id, before_json, after_json, created_at, undone)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 0)
    `).run(
      id,
      classId || null,
      userId || null,
      actor || null,
      action,
      entity,
      entityId || null,
      safeJson(before),
      safeJson(after),
      Date.now()
    )
    return id
  } catch (error) {
    // 绝不外抛：日志失败不能把已经成功的加分/建学生拖成 500
    console.warn('[UNDO] 记录操作日志失败（已忽略）:', error && error.message ? error.message : error)
    return null
  }
}

export { safeParse }
