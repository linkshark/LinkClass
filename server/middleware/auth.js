import { verifyToken } from '../utils/token.js'
import { db } from '../db.js'

// 解析 token，返回 { userId } 或 null
// 前端默认游客模式发送 'guest' 标记，映射到数据库中的 guest 用户
function resolveToken(token) {
  if (!token) return null

  if (token === 'guest') {
    const guest = db.prepare('SELECT id FROM users WHERE username = ?').get('guest')
    return guest ? { userId: guest.id } : null
  }

  return verifyToken(token)
}

const WRITE_METHODS = new Set(['POST', 'PUT', 'PATCH', 'DELETE'])

// 管理员作用域：管理员登录后可操作任意班级。
// 做法是把 req.userId 重写为目标班级的 owner，这样所有既有归属校验（cls.user_id === req.userId）无需改动。
// 同时保留 req.actualUserId 记录真实操作人，写日志时用得上。
function applyAdminScope(req) {
  if (!req.isAdmin) return
  const pick = (v) => (typeof v === 'string' && v ? v : null)
  const classId = pick(req.params && req.params.classId) || pick(req.query && req.query.classId) || pick(req.body && req.body.classId)
  if (classId) {
    const c = db.prepare('SELECT user_id FROM classes WHERE id = ?').get(classId)
    if (c) { req.userId = c.user_id; return }
  }
  const id = pick(req.params && req.params.id) || pick(req.params && req.params.studentId) || pick(req.body && req.body.studentId)
  if (id) {
    const c = db.prepare('SELECT user_id FROM classes WHERE id = ?').get(id)
    if (c) { req.userId = c.user_id; return }
    const s = db.prepare('SELECT c.user_id FROM students s JOIN classes c ON s.class_id = c.id WHERE s.id = ?').get(id)
    if (s) { req.userId = s.user_id; return }
  }
}

function isAdminUser(userId) {
  try {
    const row = db.prepare('SELECT is_admin FROM users WHERE id = ?').get(userId)
    return !!(row && row.is_admin)
  } catch {
    return false
  }
}


// 写操作鉴权：游客（'guest' 标记 token）只读，写操作 403（前端弹教师密码框，task-18）
// 教师密码登录（POST /api/auth/teacher）后前端换发 HMAC token，写操作放行
export function writeAuthMiddleware(req, res, next) {
  const token = req.headers.authorization?.replace('Bearer ', '')
  if (WRITE_METHODS.has(req.method) && token === 'guest') {
    return res.status(403).json({ error: 'guest_readonly', message: '游客模式只读，请输入教师密码后操作' })
  }
  const payload = resolveToken(token)

  if (!payload) {
    return res.status(401).json({ error: '未登录或登录已过期' })
  }

  // 只读协作者：能看能导出，不能改
  if (payload.role === 'viewer' && WRITE_METHODS.has(req.method)) {
    return res.status(403).json({ error: 'viewer_readonly', message: '协作账号为只读权限' })
  }
  req.userId = payload.userId
  req.actorId = payload.actorId || payload.userId
  req.role = payload.role || 'owner'
  req.actualUserId = req.userId
  req.isAdmin = isAdminUser(req.userId)
  applyAdminScope(req)
  next()
}

export function authMiddleware(req, res, next) {
  const token = req.headers.authorization?.replace('Bearer ', '')
  const payload = resolveToken(token)

  if (!payload) {
    return res.status(401).json({ error: '未登录或登录已过期' })
  }

  req.userId = payload.userId
  req.actorId = payload.actorId || payload.userId
  req.role = payload.role || 'owner'
  req.actualUserId = req.userId
  req.isAdmin = isAdminUser(req.userId)
  applyAdminScope(req)
  next()
}

export function optionalAuthMiddleware(req, res, next) {
  const token = req.headers.authorization?.replace('Bearer ', '')
  const payload = resolveToken(token)

  if (payload) {
    req.userId = payload.userId
  }

  next()
}
