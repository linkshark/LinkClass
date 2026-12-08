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

export interface MicDiagnostics {
  errorName?: string       // 浏览器抛出的真实错误名
  errorMessage?: string    // 原始信息（常用于区分"系统级拒绝"）
  secure: boolean          // 是否 HTTPS/安全上下文
  supported: boolean       // 浏览器是否支持 getUserMedia
  permission: string       // granted / denied / prompt / unknown
  devices: number          // 检测到的音频输入设备数
  reason?: string          // 失败归类：unsupported | insecure | denied | nodevice | busy | constraint | unknown
  detail?: string
}

/** 采集前的环境自检：把"为什么用不了"说清楚，而不是统一报权限被拒 */
export async function checkMicrophoneEnv(): Promise<MicDiagnostics> {
  const secure = typeof window !== 'undefined' &&
    (window.isSecureContext || location.protocol === 'https:' || ['localhost', '127.0.0.1'].includes(location.hostname))
  const nav = navigator as any
  const supported = !!(nav?.mediaDevices?.getUserMedia)
  let permission = 'unknown'
  let devices = 0
  try {
    if (nav?.permissions?.query) {
      const st = await nav.permissions.query({ name: 'microphone' as any })
      permission = st.state || 'unknown'
    }
  } catch { /* 部分浏览器不支持查询麦克风权限 */ }
  try {
    if (nav?.mediaDevices?.enumerateDevices) {
      const list = await nav.mediaDevices.enumerateDevices()
      devices = list.filter((d: any) => d.kind === 'audioinput').length
    }
  } catch { /* 忽略 */ }
  return { secure, supported, permission, devices }
}

export async function startMicrophoneSampler(
  onLevel: (level: number) => void,
  intervalMs = 120
): Promise<SamplerHandle> {
  const nav = navigator as any
  if (!nav?.mediaDevices?.getUserMedia) {
    throw new Error('这个浏览器不支持麦克风采集，请用 Chrome/Edge 打开')
  }
  const secureOk = window.isSecureContext || location.protocol === 'https:' ||
    ['localhost', '127.0.0.1'].includes(location.hostname)
  if (!secureOk) {
    const err = new Error('当前页面不是 HTTPS，浏览器会直接禁用麦克风')
    ;(err as any).name = 'InsecureContextError'
    throw err
  }

  // 权限弹窗被忽略时 getUserMedia 会一直挂着，老师会以为按钮坏了 → 15 秒超时给提示
  const requestMic = (constraints: any): Promise<MediaStream> =>
    Promise.race([
      nav.mediaDevices.getUserMedia(constraints),
      new Promise<MediaStream>((_resolve, reject) => {
        setTimeout(() => {
          const err = new Error('等待麦克风授权超时')
          ;(err as any).name = 'MicTimeoutError'
          reject(err)
        }, 15000)
      })
    ])

  // 不同浏览器/设备对约束支持不一：先按"关掉降噪"请求，失败再用最简约束重试
  let stream: MediaStream
  try {
    stream = await requestMic({
      audio: { echoCancellation: false, noiseSuppression: false, autoGainControl: false }
    })
  } catch (e: any) {
    if (e && (e.name === 'OverconstrainedError' || e.name === 'TypeError' || e.name === 'NotSupportedError')) {
      stream = await requestMic({ audio: true })
    } else {
      throw e
    }
  }

  const Ctx = (window as any).AudioContext || (window as any).webkitAudioContext
  if (!Ctx) {
    stream.getTracks().forEach((t) => t.stop())
    const err = new Error('浏览器不支持音频分析（缺 AudioContext）')
    ;(err as any).name = 'NoAudioContextError'
    throw err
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


/** 把麦克风失败翻译成"能照着做"的中文步骤，并给出排查信息 */
export function explainMicError(err: any, diag: MicDiagnostics): { message: string; steps: string[]; code: string } {
  const name = String((err && err.name) || '')
  const detail = String((err && err.message) || '')
  const systemDenied = /system|os|denied by/i.test(detail)

  if (!diag.supported) {
    return {
      code: 'unsupported',
      message: '这个浏览器不支持麦克风采集',
      steps: ['换成 Chrome 或 Edge 打开本页', '希沃一体机请用系统自带的 Chrome，别用内嵌浏览器', '先用「演示」模式照常上课']
    }
  }
  if (!diag.secure) {
    return {
      code: 'insecure',
      message: '当前不是 HTTPS 地址，浏览器会直接禁用麦克风',
      steps: ['把地址改成 https:// 开头（本系统 9443 端口是 HTTPS）', '证书提示"不安全"时点"高级 → 继续访问"']
    }
  }
  if (name === 'MicTimeoutError') {
    return {
      code: 'timeout',
      message: '等了 15 秒没等到授权结果',
      steps: ['看浏览器顶部有没有"允许使用麦克风"的弹窗，点允许再试', '弹窗被关掉了：点地址栏 🔒 → 麦克风 → 允许 → 刷新页面']
    }
  }
  if (name === 'NotReadableError' || name === 'TrackStartError') {
    return {
      code: 'busy',
      message: '麦克风被别的程序占用了',
      steps: ['关掉希沃录播、腾讯会议、微信语音等正在用麦克风的软件', '再回来点「重试」']
    }
  }
  if (name === 'NotFoundError' || name === 'DevicesNotFoundError') {
    return {
      code: 'nodevice',
      message: '浏览器没找到可用的麦克风',
      steps: ['确认白板/电脑接了麦克风或摄像头（多数摄像头自带麦）', '在系统声音设置里确认输入设备不是"无"', '插好后点「重试」']
    }
  }
  if (name === 'NotAllowedError' || name === 'PermissionDeniedError' || name === 'SecurityError') {
    // 站点权限显示已允许，但浏览器仍拒绝 → 基本可以确定是系统级权限（Windows/希沃/安全软件）
    if (systemDenied || diag.permission !== 'denied') {
      return {
        code: 'system_denied',
        message: '浏览器站点权限是允许的，但系统层面把麦克风关掉了',
        steps: [
          'Windows：设置 → 隐私和安全性 → 麦克风 → 打开「麦克风访问」和「允许桌面应用访问麦克风」',
          '希沃一体机：系统设置 → 权限管理 → 麦克风 → 允许浏览器使用',
          '装了安全软件（360/火绒等）的，检查"麦克风保护/隐私保护"有没有拦截浏览器',
          '改完重启浏览器，再点「重试」'
        ]
      }
    }
    return {
      code: 'denied',
      message: '这个站点被设为"阻止麦克风"',
      steps: [
        '点地址栏左边的 🔒 或 ⓘ 图标',
        '把「麦克风」从"阻止"改成"允许"',
        '刷新页面（F5），再点「开始检测」',
        '找不到麦克风选项：Chrome 设置 → 隐私和安全 → 网站设置 → 麦克风 → 允许本机地址'
      ]
    }
  }
  if (name === 'OverconstrainedError' || name === 'ConstraintNotSatisfiedError') {
    return {
      code: 'constraint',
      message: '设备不支持当前的音频参数',
      steps: ['点「重试」会自动用最简参数再试一次', '仍失败就换一台有麦克风的设备']
    }
  }
  return {
    code: 'unknown',
    message: detail || (err && err.message) || '无法启动麦克风',
    steps: ['点「重试」再试一次', '确认系统里麦克风没被静音', '换 Chrome/Edge 打开']
  }
}

/** 一行排查摘要，方便老师截图发过来 */
export function describeMicEnv(d: MicDiagnostics): string {
  const yn = (v: boolean) => (v ? '✓' : '✗')
  const base = `HTTPS ${yn(d.secure)} · 浏览器支持 ${yn(d.supported)} · 站点权限 ${d.permission} · 输入设备 ${d.devices} 个`
  return d.errorName ? `${base} · 错误 ${d.errorName}` : base
}
