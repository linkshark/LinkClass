// 邮件发送（2026-12-08）
// 用途：注册验证码、找回密码。走用户自己的邮箱 SMTP（如 Outlook / QQ / 163）。
// 安全：SMTP 密码只存在服务端 settings 表，接口永远不回传；日志里不打印密码。
import nodemailer from 'nodemailer'
import { db } from '../db.js'

const KEYS = {
  host: 'smtp_host',
  port: 'smtp_port',
  secure: 'smtp_secure',
  user: 'smtp_user',
  pass: 'smtp_pass',
  from: 'smtp_from',
  fromName: 'smtp_from_name'
}

/** 常见邮箱服务商的参数预设，前端点一下就填好 */
export const SMTP_PRESETS = [
  {
    id: 'outlook',
    name: 'Outlook / Microsoft 365',
    host: 'smtp-mail.outlook.com',
    port: 587,
    secure: false,
    note: 'Outlook 需要「应用密码」：account.microsoft.com → 安全 → 高级安全选项 → 创建应用密码（开了两步验证才有）',
    signup: 'https://account.microsoft.com/security'
  },
  {
    id: 'qq',
    name: 'QQ 邮箱',
    host: 'smtp.qq.com',
    port: 587,
    secure: false,
    note: 'QQ 邮箱：设置 → 账户 → 开启 SMTP 服务 → 生成授权码，用授权码当密码',
    signup: 'https://mail.qq.com/'
  },
  {
    id: '163',
    name: '网易 163 / 126',
    host: 'smtp.163.com',
    port: 465,
    secure: true,
    note: '163：设置 → POP3/SMTP/IMAP → 开启服务 → 获取授权码',
    signup: 'https://mail.163.com/'
  },
  {
    id: 'gmail',
    name: 'Gmail',
    host: 'smtp.gmail.com',
    port: 587,
    secure: false,
    note: 'Gmail 需要应用专用密码（需先开启两步验证）；国内网络可能连不上',
    signup: 'https://myaccount.google.com/apppasswords'
  }
]

function read(key) {
  try {
    const row = db.prepare('SELECT value FROM settings WHERE key = ?').get(key)
    return row ? String(row.value) : ''
  } catch {
    return ''
  }
}

function write(key, value) {
  db.prepare('INSERT INTO settings (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value').run(key, value)
}

export function resolveMailConfig() {
  const host = read(KEYS.host).trim()
  const user = read(KEYS.user).trim()
  const pass = read(KEYS.pass).trim()
  const from = read(KEYS.from).trim() || user
  return {
    host,
    port: Number(read(KEYS.port)) || 587,
    secure: read(KEYS.secure) === '1',
    user,
    pass,
    from,
    fromName: read(KEYS.fromName).trim() || '班级管理平台',
    configured: !!(host && user && pass && from)
  }
}

/** 给前端的安全视图：不返回密码 */
export function publicMailConfig() {
  const cfg = resolveMailConfig()
  return {
    configured: cfg.configured,
    host: cfg.host,
    port: cfg.port,
    secure: cfg.secure,
    user: cfg.user,
    from: cfg.from,
    fromName: cfg.fromName,
    passMasked: cfg.pass ? '****' + cfg.pass.slice(-4) : '',
    editable: true
  }
}

export function saveMailConfig(patch) {
  const map = {
    host: KEYS.host,
    port: KEYS.port,
    secure: KEYS.secure,
    user: KEYS.user,
    pass: KEYS.pass,
    from: KEYS.from,
    fromName: KEYS.fromName
  }
  for (const k of Object.keys(map)) {
    const v = patch[k]
    if (v === undefined || v === null) continue
    if (k === 'pass' && String(v).trim() === '') continue // 空密码表示不修改
    write(map[k], String(v))
  }
  return resolveMailConfig()
}

export function clearMailConfig() {
  for (const k of Object.values(KEYS)) {
    try { db.prepare('DELETE FROM settings WHERE key = ?').run(k) } catch { /* 忽略 */ }
  }
}

let transporter = null
let transporterFor = ''

function getTransport(cfg) {
  const sig = [cfg.host, cfg.port, cfg.secure, cfg.user, cfg.pass].join('|')
  if (transporter && transporterFor === sig) return transporter
  transporter = nodemailer.createTransport({
    host: cfg.host,
    port: cfg.port,
    secure: cfg.secure,
    auth: { user: cfg.user, pass: cfg.pass },
    connectionTimeout: 12000,
    greetingTimeout: 12000,
    socketTimeout: 20000
  })
  transporterFor = sig
  return transporter
}

export function devMode() {
  return process.env.EMAIL_DEV_MODE === '1' || !resolveMailConfig().configured
}

/**
 * 发验证码。未配置 SMTP 时进入开发模式：只写日志、不真发（并返回 dev 标记供本地测试）。
 * 生产环境即使未配置也不抛错，交给上层决定是否提示"邮件服务未配置"。
 */
export async function sendCodeMail(email, code, purpose) {
  const cfg = resolveMailConfig()
  const label = purpose === 'reset' ? '找回密码' : '注册验证'
  const subject = `【班级管理平台】${label}验证码：${code}`
  const text = [
    `你正在${label}，验证码：${code}`,
    '验证码 10 分钟内有效，请勿转发给他人。',
    '如果不是你本人操作，请忽略这封邮件。'
  ].join('\n')
  const html = `
    <div style="font-family:-apple-system,'PingFang SC',sans-serif;max-width:520px">
      <h2 style="margin:0 0 12px">${label}验证码</h2>
      <p style="font-size:32px;letter-spacing:6px;font-weight:800;color:#4f46e5;margin:16px 0">${code}</p>
      <p style="color:#666">10 分钟内有效。如果不是你本人操作，请忽略这封邮件。</p>
    </div>`

  if (!cfg.configured) {
    console.log(`[MAIL] 未配置 SMTP，验证码（开发模式）：${email} → ${code}`)
    return { sent: false, dev: true, reason: 'not_configured' }
  }

  const tx = getTransport(cfg)
  await tx.sendMail({
    from: `"${cfg.fromName}" <${cfg.from}>`,
    to: email,
    subject,
    text,
    html
  })
  return { sent: true, dev: false }
}

/** 设置页的"发一封测试邮件" */
export async function sendTestMail(to) {
  const cfg = resolveMailConfig()
  if (!cfg.configured) {
    return { ok: false, error: '还没配置 SMTP（服务器地址 / 账号 / 密码 / 发件人）' }
  }
  const tx = getTransport(cfg)
  const started = Date.now()
  try {
    await tx.verify()
    await tx.sendMail({
      from: `"${cfg.fromName}" <${cfg.from}>`,
      to,
      subject: '【班级管理平台】测试邮件',
      text: '如果你收到这封邮件，说明发件邮箱配置成功。',
      html: '<p>如果你收到这封邮件，说明<strong>发件邮箱配置成功</strong>。</p>'
    })
    return { ok: true, latencyMs: Date.now() - started, from: cfg.from }
  } catch (error) {
    return { ok: false, error: explainSmtpError(error), detail: String(error && error.message || '') }
  }
}

/** 把 SMTP 错误翻译成可操作的提示 */
export function explainSmtpError(error) {
  const msg = String((error && error.message) || '')
  const code = String((error && error.code) || '')
  if (/EAUTH|Authentication|535|Invalid login/i.test(msg + code)) {
    return '账号或密码不对：Outlook/QQ/163 需要「应用密码/授权码」，不是登录密码'
  }
  if (/ETIMEDOUT|ECONNECTION|ESOCKET|timeout/i.test(msg + code)) {
    return '连不上邮件服务器：检查地址/端口，或当前网络封了该端口（国内可换 465 加密端口）'
  }
  if (/EDNS|ENOTFOUND/i.test(msg + code)) {
    return '邮件服务器地址写错了（域名解析不到）'
  }
  if (/certificate|self.signed/i.test(msg)) {
    return '证书校验失败：可能是公司网络代理拦截'
  }
  return msg || '发送失败'
}
