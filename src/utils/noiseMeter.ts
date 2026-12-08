// 课堂噪音计（2026-12-08）
// 隐私边界：只用 Web Audio 分析麦克风的实时音量，**不录音、不上传、不留存波形**；
// 上传服务器的只有"一段时间内的音量数值"。不做学生级识别，不做自动加分。
//
// 这个文件里的纯函数（levelFromSamples / classify / NoiseStateMachine）不依赖浏览器 API，
// 可以直接单测；真正取麦克风的采集器在文件下半部分。

export type NoiseState = 'quiet' | 'normal' | 'loud'

export interface NoiseConfig {
  threshold: number // 0-100，超过视为吵闹
  sustainMs: number // 连续超过多久才判定"真的吵"（防咳嗽/关门）
  releaseMs: number // 回落到正常多久算结束
}

export interface LoudEvent {
  startedAt: number
  endedAt: number
  maxLevel: number
  sumLevel: number
  samples: number
  threshold: number
}

/** 把时域采样（-1..1）转成 0-100 的显示值。-60dBFS→0，-10dBFS→100。 */
export function levelFromSamples(samples: Float32Array | number[]): number {
  if (!samples || samples.length === 0) return 0
  let sum = 0
  for (let i = 0; i < samples.length; i++) sum += samples[i] * samples[i]
  const rms = Math.sqrt(sum / samples.length)
  if (!Number.isFinite(rms) || rms <= 0) return 0
  const db = 20 * Math.log10(rms) // dBFS，通常 -90..0
  const level = ((db + 60) / 50) * 100
  return clamp(Math.round(level), 0, 100)
}

export function clamp(v: number, min: number, max: number): number {
  return Math.min(max, Math.max(min, v))
}

/** 指数平滑：让指针不抖（alpha 越小越平滑） */
export function smooth(prev: number, next: number, alpha = 0.25): number {
  return prev <= 0 ? next : prev * (1 - alpha) + next * alpha
}

/** 三档分类，带一点回差避免在阈值上跳动 */
export function classify(level: number, threshold: number, prev?: NoiseState): NoiseState {
  const t = clamp(threshold, 1, 99)
  if (prev === 'loud') {
    // 已经在吵：要降到阈值-6 以下才回到 normal
    if (level >= t - 6) return 'loud'
    if (level >= t - 22) return 'normal'
    return 'quiet'
  }
  if (level >= t) return 'loud'
  if (level >= t - 22) return 'normal'
  return 'quiet'
}

/**
 * 噪音状态机：把连续的音量样本变成"吵闹事件"。
 * - 连续超过阈值 sustainMs 才 emit('loudStart')
 * - 回落到阈值-6 以下持续 releaseMs 才 emit('loudEnd', event)
 * - 事件里带最大/平均音量，供后台记录与统计
 */
export class NoiseStateMachine {
  private cfg: NoiseConfig
  private level = 0
  private state: NoiseState = 'quiet'
  private overSince = 0
  private underSince = 0
  private current: LoudEvent | null = null

  constructor(cfg: NoiseConfig) {
    this.cfg = cfg
  }

  setConfig(cfg: Partial<NoiseConfig>) {
    this.cfg = { ...this.cfg, ...cfg }
  }

  getState(): NoiseState {
    return this.state
  }

  getCurrentEvent(): LoudEvent | null {
    return this.current ? { ...this.current } : null
  }

  /** 喂一个平滑后的音量值；返回本次需要上报的动作（如果有） */
  push(level: number, ts = Date.now()): { type: 'loudStart' | 'loudEnd'; event?: LoudEvent } | null {
    this.level = clamp(Math.round(level), 0, 100)
    const prevState = this.state
    this.state = classify(this.level, this.cfg.threshold, prevState)

    const overThreshold = this.level >= this.cfg.threshold

    if (overThreshold) {
      this.underSince = 0
      if (!this.overSince) this.overSince = ts
      const sustained = ts - this.overSince >= this.cfg.sustainMs
      if (sustained && !this.current) {
        this.current = {
          startedAt: this.overSince,
          endedAt: ts,
          maxLevel: this.level,
          sumLevel: this.level,
          samples: 1,
          threshold: this.cfg.threshold
        }
        return { type: 'loudStart' }
      }
      if (this.current) {
        this.current.endedAt = ts
        this.current.maxLevel = Math.max(this.current.maxLevel, this.level)
        this.current.sumLevel += this.level
        this.current.samples += 1
      }
      return null
    }

    // 低于阈值
    this.overSince = 0
    if (this.current) {
      if (!this.underSince) this.underSince = ts
      this.current.endedAt = ts
      this.current.maxLevel = Math.max(this.current.maxLevel, this.level)
      this.current.sumLevel += this.level
      this.current.samples += 1
      if (ts - this.underSince >= this.cfg.releaseMs) {
        const done = this.current
        this.current = null
        this.underSince = 0
        return { type: 'loudEnd', event: done }
      }
    }
    return null
  }

  /** 界面刷新用：当前平滑后的档位 */
  snapshot() {
    return {
      level: this.level,
      state: this.state,
      sinceMs: this.overSince ? Date.now() - this.overSince : 0
    }
  }
}

/** 麦克风采集器：只在浏览器里用；拒授权会抛错，由界面给中文引导 */
export interface SamplerHandle {
  stop: () => void
  getLevel: () => number
}

export async function startMicrophoneSampler(
  onLevel: (level: number) => void,
  intervalMs = 120
): Promise<SamplerHandle> {
  const nav = navigator as any
  if (!nav?.mediaDevices?.getUserMedia) {
    throw new Error('这个浏览器不支持麦克风采集，请用 Chrome/Edge 打开')
  }
  const stream: MediaStream = await nav.mediaDevices.getUserMedia({
    audio: { echoCancellation: false, noiseSuppression: false, autoGainControl: false }
  })
  const Ctx = (window as any).AudioContext || (window as any).webkitAudioContext
  if (!Ctx) {
    stream.getTracks().forEach((t) => t.stop())
    throw new Error('浏览器不支持音频分析')
  }
  const ctx = new Ctx()
  const source = ctx.createMediaStreamSource(stream)
  const analyser = ctx.createAnalyser()
  analyser.fftSize = 1024
  analyser.smoothingTimeConstant = 0.6
  source.connect(analyser)
  const buf = new Float32Array(analyser.fftSize)
  let smoothed = 0

  const timer = window.setInterval(() => {
    analyser.getFloatTimeDomainData(buf)
    const raw = levelFromSamples(buf)
    smoothed = smooth(smoothed, raw, 0.3)
    onLevel(smoothed)
  }, intervalMs)

  return {
    stop() {
      window.clearInterval(timer)
      try { source.disconnect() } catch { /* 忽略 */ }
      try { ctx.close() } catch { /* 忽略 */ }
      stream.getTracks().forEach((t) => t.stop())
    },
    getLevel: () => smoothed
  }
}

/** 提示音：只用振荡器合成一个短"叮"，不播放任何录音 */
export function playChime(volume = 0.15) {
  try {
    const Ctx = (window as any).AudioContext || (window as any).webkitAudioContext
    if (!Ctx) return
    const ctx = new Ctx()
    const osc = ctx.createOscillator()
    const gain = ctx.createGain()
    osc.type = 'sine'
    osc.frequency.value = 880
    gain.gain.value = volume
    osc.connect(gain)
    gain.connect(ctx.destination)
    osc.start()
    gain.gain.exponentialRampToValueAtTime(0.001, ctx.currentTime + 0.35)
    osc.stop(ctx.currentTime + 0.36)
    window.setTimeout(() => { try { ctx.close() } catch { /* 忽略 */ } }, 600)
  } catch { /* 静默 */ }
}
