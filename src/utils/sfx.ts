// 8-bit 风格音效合成（WebAudio，零素材）：加分/扣分/升级庆祝
// 懒创建 AudioContext（浏览器要求用户手势后解锁；首次发声前自动 resume）

let ctx: AudioContext | null = null

function getCtx(): AudioContext | null {
  if (typeof window === 'undefined') return null
  if (!ctx) {
    const AC = window.AudioContext || (window as unknown as { webkitAudioContext?: typeof AudioContext }).webkitAudioContext
    if (!AC) return null
    ctx = new AC()
  }
  if (ctx.state === 'suspended') {
    ctx.resume().catch(() => { /* 静默失败，音效非关键路径 */ })
  }
  return ctx
}

// 任意交互后调用一次，解锁音频（浏览器自动播放策略）
export function unlockAudio() {
  getCtx()
}

// 方形波音符序列（8-bit 感）
function playNotes(notes: Array<[freq: number, start: number, dur: number]>, volume = 0.08, type: OscillatorType = 'square') {
  const ac = getCtx()
  if (!ac) return
  const t0 = ac.currentTime
  for (const [freq, start, dur] of notes) {
    const osc = ac.createOscillator()
    const gain = ac.createGain()
    osc.type = type
    osc.frequency.value = freq
    gain.gain.setValueAtTime(0, t0 + start)
    gain.gain.linearRampToValueAtTime(volume, t0 + start + 0.01)
    gain.gain.exponentialRampToValueAtTime(0.001, t0 + start + dur)
    osc.connect(gain).connect(ac.destination)
    osc.start(t0 + start)
    osc.stop(t0 + start + dur + 0.05)
  }
}

// 加分：短促上扬双音（C5→G5）
export function playScoreUp() {
  playNotes([[523.25, 0, 0.08], [783.99, 0.08, 0.12]], 0.07)
}

// 扣分：短促下行双音（G4→E4），更闷
export function playScoreDown() {
  playNotes([[392.0, 0, 0.09], [329.63, 0.09, 0.13]], 0.05, 'triangle')
}

// 升级庆祝：上行琶音 C5-E5-G5-C6 + 收尾长音
export function playLevelUp() {
  playNotes([
    [523.25, 0, 0.1],
    [659.25, 0.1, 0.1],
    [783.99, 0.2, 0.1],
    [1046.5, 0.3, 0.22],
    [1046.5, 0.52, 0.3]
  ], 0.09)
}

// 毕业（满级）：升级琶音 + 更高音收尾
export function playGraduated() {
  playNotes([
    [523.25, 0, 0.1],
    [659.25, 0.1, 0.1],
    [783.99, 0.2, 0.1],
    [1046.5, 0.3, 0.15],
    [1318.5, 0.45, 0.35]
  ], 0.1)
}
