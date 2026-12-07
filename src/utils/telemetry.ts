// 使用行为自检（前端埋点）
// 目的：为"日志错误分析"提供依据——JS 报错、慢接口、断线重连、功能使用频次。
// 原则：全部留在自己服务器；批量上报、失败静默；绝不影响课堂使用。
import axios from 'axios'

type EventType = 'error' | 'api_slow' | 'ws' | 'action' | 'perf'

interface UsageEvent {
  type: EventType
  name: string
  value?: string | number | null
  ts: number
}

const BASE = (import.meta as any).env?.BASE_URL || '/pet-garden/'
const ENDPOINT = `${BASE}api/metrics/events`
const FLUSH_MS = 60_000
const MAX_QUEUE = 40

let queue: UsageEvent[] = []
let timer: number | undefined
let enabled = true
let sessionId = ''

function makeSessionId(): string {
  try {
    const saved = sessionStorage.getItem('usage-sid')
    if (saved) return saved
    const sid = 's' + Math.random().toString(36).slice(2, 10) + Date.now().toString(36).slice(-4)
    sessionStorage.setItem('usage-sid', sid)
    return sid
  } catch {
    return 's' + Math.random().toString(36).slice(2, 12)
  }
}

function push(type: EventType, name: string, value?: string | number | null) {
  if (!enabled) return
  queue.push({ type, name: String(name).slice(0, 80), value: value === undefined ? null : String(value).slice(0, 700), ts: Date.now() })
  if (queue.length >= MAX_QUEUE) flush()
}

export function track(type: EventType, name: string, value?: string | number | null) {
  push(type, name, value)
}

export function trackError(name: string, value?: string) {
  push('error', name, value)
}

export function trackPerf(name: string, ms: number) {
  push('perf', name, Math.round(ms))
}

function flush(useBeacon = false) {
  if (!enabled || !queue.length) return
  const batch = queue.slice(0, MAX_QUEUE * 2)
  queue = queue.slice(batch.length)

  const body = JSON.stringify({ sessionId, events: batch })

  // 页面关闭时用 sendBeacon（不会阻塞卸载）
  if (useBeacon && typeof navigator !== 'undefined' && typeof navigator.sendBeacon === 'function') {
    try {
      const blob = new Blob([body], { type: 'application/json' })
      // 带鉴权头的 beacon 不可用，这里退化为普通 POST（token 由 axios 拦截器带）
      navigator.sendBeacon(ENDPOINT, blob)
      return
    } catch {
      /* 落回下面 */
    }
  }

  // 用裸 axios：避免和业务 api 实例的拦截器互相递归
  try {
    const token = localStorage.getItem('token') || 'guest'
    axios.post(ENDPOINT, body, {
      baseURL: '',
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${token}` },
      timeout: 5000
    }).catch(() => { /* 静默 */ })
  } catch {
    /* 静默 */
  }
}

// 只保留最近 N 条错误，避免刷屏
const errorSeen = new Map<string, number>()

export function initTelemetry() {
  sessionId = makeSessionId()

  // ① JS 运行时错误
  window.addEventListener('error', (e) => {
    const msg = e?.message || 'unknown error'
    const src = (e?.filename || '') + ':' + (e?.lineno || 0)
    const key = msg + src
    const seen = (errorSeen.get(key) || 0) + 1
    errorSeen.set(key, seen)
    if (seen <= 3) trackError('js:' + msg.slice(0, 60), src)
  })

  // ② Promise 未捕获
  window.addEventListener('unhandledrejection', (e: any) => {
    const msg = String(e?.reason?.message || e?.reason || 'unhandled rejection')
    trackError('promise:' + msg.slice(0, 60))
  })

  // ③ 页面加载耗时
  try {
    window.setTimeout(() => {
      const nav = performance.getEntriesByType('navigation')[0] as any
      if (nav) {
        trackPerf('dom_ready', nav.domContentLoadedEventEnd || 0)
        trackPerf('load', nav.loadEventEnd || 0)
      }
      const paint = performance.getEntriesByType('paint') || []
      const fcp = paint.find((p: any) => p.name === 'first-contentful-paint')
      if (fcp) trackPerf('fcp', fcp.startTime)
    }, 1200)
  } catch { /* 忽略 */ }

  // ④ 定时批量上报 + 关页兜底
  timer = window.setInterval(() => flush(false), FLUSH_MS)
  window.addEventListener('pagehide', () => flush(true))
  document.addEventListener('visibilitychange', () => {
    if (document.visibilityState === 'hidden') flush(false)
  })

  // 注意：不要在这里塞时间戳当耗时，perf 的 value 必须是"毫秒数"
  track('action', 'app_open')
}

// 给 axios 用的慢请求钩子
export function trackApi(ms: number, method: string, url: string, status?: number) {
  if (ms < 1500) return
  push('api_slow', `${method} ${url}`, `${Math.round(ms)}ms status=${status ?? '-'}`)
}

export function flushNow() {
  flush(false)
}

// 停止定时上报（测试/卸载用）
export function stopTelemetry() {
  if (timer) {
    window.clearInterval(timer)
    timer = undefined
  }
  enabled = false
}
