import crypto from 'crypto'

const TOKEN_SECRET = 'pet-garden-token-secret'
const DAY = 24 * 60 * 60 * 1000

// 令牌格式（向后兼容）：
//   老格式 userId:ts:sig
//   新格式 userId:ts:actorId:role:sig   —— 子账号登录时，userId 仍是主账号（这样所有归属校验不用改），
//          actorId 记录实际操作人用于审计，role=viewer 时中间件拒绝写操作
export function generateToken(userId, actorId = '', role = '') {
  const timestamp = Date.now()
  const actor = actorId || ''
  const r = role || ''
  const data = actor || r ? `${userId}:${timestamp}:${actor}:${r}` : `${userId}:${timestamp}`
  const signature = crypto.createHmac('sha256', TOKEN_SECRET).update(data).digest('hex')
  if (!actor && !r) return `${userId}:${timestamp}:${signature}`
  return `${userId}:${timestamp}:${actor}:${r}:${signature}`
}

export function verifyToken(token) {
  if (!token) return null

  const parts = token.split(':')
  let userId, timestamp, signature, actor = '', role = ''

  if (parts.length === 3) {
    ;[userId, timestamp, signature] = parts
  } else if (parts.length === 5) {
    ;[userId, timestamp, actor, role, signature] = parts
  } else {
    return null
  }

  const data = actor || role ? `${userId}:${timestamp}:${actor}:${role}` : `${userId}:${timestamp}`
  const expectedSignature = crypto.createHmac('sha256', TOKEN_SECRET).update(data).digest('hex')

  if (signature !== expectedSignature) return null

  const tokenAge = Date.now() - parseInt(timestamp, 10)
  if (!(tokenAge >= 0) || tokenAge > 30 * DAY) return null

  return { userId, actorId: actor || null, role: role || null }
}
