// WebSocket 实时同步（socket.io-client）：单例连接 + 事件分发
// dev：vite 代理 /pet-garden/socket.io 透传到 :3002；生产：同源直连（单端口 Express 同进程）
import { ref } from 'vue'
import { io, type Socket } from 'socket.io-client'

// 计分事件（加分/扣分/撤回同构，撤回 delta = -原分值）
import { track } from '@/utils/telemetry'

export interface ScoreEvent {
  id: string
  classId: string
  studentId: string
  studentName: string
  delta: number
  ruleId: string | null
  ruleName: string
  totalPoints: number
  exp: number
  oldLevel: number
  newLevel: number
  levelChanged: boolean
  graduated: boolean
  ts: number
}

export interface PetChangedEvent {
  classId: string
  studentId: string
  studentName: string
  petType: string
  level: number
  exp: number
  ts: number
}

export interface StudentsChangedEvent {
  classId: string
  reason?: 'import' | 'add' | 'update' | 'remove'
}

export interface ClassChangedEvent {
  type: 'added' | 'updated' | 'removed'
  classId?: string
  name?: string
}

export interface RealtimeHandlers {
  onScore?: (e: ScoreEvent) => void
  onRevoke?: (e: ScoreEvent) => void
  onPetChanged?: (e: PetChangedEvent) => void
  onStudentsChanged?: (e: StudentsChangedEvent) => void
  onClassChanged?: (e: ClassChangedEvent) => void
  // (重)连接成功 → 全量重同步，保证断线期间不漏状态（Q-008）
  onResync?: () => void
}

const connected = ref(false)
let socket: Socket | null = null

// 心跳看门狗（task-25③ + task-26④ 硬化）：30s 探测 /api/health，连续 3 次失败 → 强制断开重连。
// 防 WS 半开幽灵连接（NAT/校园网假在线）。硬化点：弱网下 fetch 可能永远悬挂（希沃
// Chromium 60~80 没有 AbortSignal.timeout）→ 用 Promise.race 手工 10s 超时 + in-flight 防重入，
// 悬挂本身计为失败，绝不静默。
let healthFails = 0
let healthInFlight = false
let watchdog: ReturnType<typeof setInterval> | null = null

function healthProbeOnce(): Promise<boolean> {
  return new Promise((resolve) => {
    let done = false
    const finish = (ok: boolean) => { if (!done) { done = true; resolve(ok) } }
    setTimeout(() => finish(false), 10000) // 手工超时（兼容旧内核）
    fetch('/pet-garden/api/health', { cache: 'no-store' })
      .then(r => finish(r.ok))
      .catch(() => finish(false))
  })
}

function startWatchdog() {
  if (watchdog) return
  watchdog = setInterval(async () => {
    if (!socket || !socket.connected) return // 断线时 socket.io 自己重连，不干预
    if (healthInFlight) { healthFails++; } // 上一次探测还挂着=弱网，直接计一次失败
    else {
      healthInFlight = true
      let ok = false
      try { ok = await healthProbeOnce() } finally { healthInFlight = false }
      if (ok) { healthFails = 0; return }
      healthFails++
    }
    if (healthFails >= 3) {
      healthFails = 0
      console.warn('[realtime] 心跳连续 3 次失败/悬挂，强制断开重连（防幽灵连接）')
      socket.disconnect()
      socket.connect()
    }
  }, 30000)
}

// Q-105：记录本组件代绑定的监听器，重绑前精确解绑，杜绝组件反复挂载叠加监听（一次加分多次回调）
let boundListeners: Array<[string, (...args: unknown[]) => void]> = []

// Q-111：socket.on('connect') 只在首次创建连接时注册一次，若直接引用调用方传入的 handlers，
// 闭包会永久捕获"第一个调用方"的回调 → 页面（Home.vue）卸载重挂后，弱网重连的 onResync 打到
// 已卸载的旧组件，新界面不会重新拉数据。故用模块级槽位，每次 useRealtime() 都刷新为当前调用方。
let currentHandlers: RealtimeHandlers = {}

function unbindHandlers(s: Socket | null) {
  if (!s) return
  for (const [ev, fn] of boundListeners) s.off(ev, fn)
  boundListeners = []
}

function bindHandlers(s: Socket, h: RealtimeHandlers) {
  unbindHandlers(socket)
  const on = (ev: string, fn: (...args: unknown[]) => void) => { s.on(ev, fn); boundListeners.push([ev, fn]) }
  on('score', (e) => h.onScore?.(e as ScoreEvent))
  on('revoke', (e) => h.onRevoke?.(e as ScoreEvent))
  on('pet_changed', (e) => h.onPetChanged?.(e as PetChangedEvent))
  on('students_changed', (e) => h.onStudentsChanged?.(e as StudentsChangedEvent))
  on('student_added', () => h.onStudentsChanged?.({ classId: '', reason: 'add' }))
  on('student_updated', () => h.onStudentsChanged?.({ classId: '', reason: 'update' }))
  on('student_removed', () => h.onStudentsChanged?.({ classId: '', reason: 'remove' }))
  on('class_added', (e) => { const c = (e as { class?: { id?: string, name?: string } })?.class; h.onClassChanged?.({ type: 'added', classId: c?.id, name: c?.name }) })
  on('class_updated', (e) => h.onClassChanged?.({ type: 'updated', ...(e as object) }))
  on('class_removed', (e) => h.onClassChanged?.({ type: 'removed', ...(e as object) }))
}

// 显式释放（页面卸载/测试）：解绑全部监听 + 清空 handlers 槽位；连接保留（下次 useRealtime 重新绑定）
export function disposeRealtime() {
  unbindHandlers(socket)
  currentHandlers = {}
}

// 单例：首个调用者创建连接，后续调用者重新绑定 handler（组件重建时不丢连接）
export function useRealtime(handlers: RealtimeHandlers) {
  // Q-111：先刷新槽位再建连接，保证 connect 回调永远走"当前这一代"调用方的 handlers
  currentHandlers = handlers
  if (!socket) {
    // 同 origin：dev 走 vite 代理，生产直连单端口
    socket = io(window.location.origin, {
      path: '/pet-garden/socket.io',
      transports: ['websocket', 'polling'],
      reconnection: true,
      reconnectionAttempts: Infinity,
      reconnectionDelay: 1000,
      reconnectionDelayMax: 4000,
      timeout: 4000
    })
    socket.on('connect', () => {
      try { track('ws', 'connect') } catch { /* 忽略 */ }
      connected.value = true
      healthFails = 0
      // Q-111：走模块级槽位，不用闭包里的 handlers（该闭包属于首次创建连接的组件）
      currentHandlers.onResync?.()
    })
    socket.on('disconnect', () => {
      try { track('ws', 'disconnect') } catch { /* 忽略 */ }
      connected.value = false
    })
    startWatchdog()
  }
  bindHandlers(socket, handlers)
  return { connected }
}
