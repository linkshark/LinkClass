// Q-111 回归用例：useRealtime 是单例，socket.on('connect') 只在首次创建连接时注册一次，
// 因此该回调绝不能闭包捕获"首个调用方"的 handlers —— 否则页面（Home.vue）卸载重挂后，
// 弱网重连触发的 onResync 打到已卸载的旧组件，新界面不会重新拉数据。
// 这里用假的 socket.io-client 精确复现「同一条连接上 connect 多次触发」这一现场。
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'

// vi.hoisted：vi.mock 工厂在 import 之前执行，跨层共享状态必须在这里创建（否则 TDZ）
const h = vi.hoisted(() => {
  const listeners = new Map<string, Set<(...args: unknown[]) => void>>()
  const fakeSocket = {
    connected: false,
    on(ev: string, fn: (...args: unknown[]) => void) {
      const set = listeners.get(ev) ?? new Set<(...args: unknown[]) => void>()
      set.add(fn)
      listeners.set(ev, set)
    },
    off(ev: string, fn: (...args: unknown[]) => void) {
      listeners.get(ev)?.delete(fn)
    },
    disconnect() {},
    connect() {},
    emit(ev: string, ...args: unknown[]) {
      listeners.get(ev)?.forEach(fn => fn(...args))
    }
  }
  return { listeners, fakeSocket, ioCalls: { n: 0 } }
})

vi.mock('socket.io-client', () => ({
  io: () => {
    h.ioCalls.n++
    return h.fakeSocket
  }
}))

// 模块级单例状态（socket / boundListeners）跨用例必须重置，才能各自从"首次创建"开始
async function freshModule() {
  vi.resetModules()
  return import('./useRealtime')
}

describe('Q-111 useRealtime 重连回调不得绑定过期 handlers', () => {
  beforeEach(() => {
    vi.useFakeTimers() // 心跳看门狗的 setInterval 不参与断言，冻结避免真实计时器
    h.listeners.clear()
    h.ioCalls.n = 0
  })
  afterEach(() => {
    vi.useRealTimers()
  })

  it('首次连接：调用首个调用方的 onResync（基线行为不回退）', async () => {
    const { useRealtime } = await freshModule()
    const onResync = vi.fn()
    useRealtime({ onResync })
    expect(h.ioCalls.n).toBe(1) // 单例：首次调用创建连接
    h.fakeSocket.emit('connect')
    expect(onResync).toHaveBeenCalledTimes(1)
  })

  it('页面重挂后重连：回调新 handlers，旧闭包不得再被调用（Q-111 核心）', async () => {
    const { useRealtime } = await freshModule()
    const staleResync = vi.fn()
    const freshResync = vi.fn()

    useRealtime({ onResync: staleResync })
    h.fakeSocket.emit('connect')
    expect(staleResync).toHaveBeenCalledTimes(1)

    // Home.vue 卸载重挂：同一单例上再次调用，连接不重建
    useRealtime({ onResync: freshResync })
    expect(h.ioCalls.n).toBe(1)

    // 弱网重连：connect 第二次触发
    h.fakeSocket.emit('connect')
    expect(freshResync).toHaveBeenCalledTimes(1)
    expect(staleResync).toHaveBeenCalledTimes(1) // 旧组件闭包不得再收到回调
  })

  it('disposeRealtime 之后：connect 不再回调已释放的 handlers', async () => {
    const { useRealtime, disposeRealtime } = await freshModule()
    const staleResync = vi.fn()
    useRealtime({ onResync: staleResync })
    h.fakeSocket.emit('connect')
    expect(staleResync).toHaveBeenCalledTimes(1)

    disposeRealtime()
    staleResync.mockClear()
    h.fakeSocket.emit('connect')
    expect(staleResync).not.toHaveBeenCalled()
  })
})
