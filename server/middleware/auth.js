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
