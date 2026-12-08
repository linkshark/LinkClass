// @vitest-environment node
// 噪音计的纯逻辑单测：电平换算 / 三档分类（带回差）/ 状态机（持续判定与事件统计）
import { describe, it, expect } from 'vitest'
import { levelFromSamples, classify, smooth, clamp, NoiseStateMachine } from './noiseMeter'

describe('levelFromSamples', () => {
  it('静音（全 0）→ 0', () => {
    expect(levelFromSamples(new Float32Array(64))).toBe(0)
  })

  it('满幅正弦 → 接近 100', () => {
    const buf = new Float32Array(256)
    for (let i = 0; i < buf.length; i++) buf[i] = Math.sin((i / 256) * Math.PI * 2) * 0.99
    expect(levelFromSamples(buf)).toBeGreaterThan(85)
  })

  it('小音量落在 0-100 之间且单调', () => {
    const mk = (amp: number) => {
      const b = new Float32Array(256)
      for (let i = 0; i < b.length; i++) b[i] = Math.sin((i / 256) * Math.PI * 2) * amp
      return levelFromSamples(b)
    }
    const l1 = mk(0.001)
    const l2 = mk(0.01)
    const l3 = mk(0.1)
    expect(l1).toBeLessThanOrEqual(l2)
    expect(l2).toBeLessThanOrEqual(l3)
    expect(l1).toBeGreaterThanOrEqual(0)
    expect(l3).toBeLessThanOrEqual(100)
  })
})

describe('classify 三档与回差', () => {
  it('阈值上下分类正确', () => {
    expect(classify(30, 62)).toBe('quiet')
    expect(classify(50, 62)).toBe('normal')
    expect(classify(70, 62)).toBe('loud')
  })

  it('已在吵闹时，回落到阈值-6 以上仍算 loud（不回弹）', () => {
    expect(classify(58, 62, 'loud')).toBe('loud')
    expect(classify(50, 62, 'loud')).toBe('normal')
    expect(classify(30, 62, 'loud')).toBe('quiet')
  })
})

describe('smooth / clamp', () => {
  it('首次直接取新值，之后按 alpha 平滑', () => {
    expect(smooth(0, 40)).toBe(40)
    expect(smooth(40, 60, 0.5)).toBe(50)
  })
  it('clamp 收边', () => {
    expect(clamp(-5, 0, 100)).toBe(0)
    expect(clamp(120, 0, 100)).toBe(100)
  })
})

describe('NoiseStateMachine', () => {
  it('连续超标超过 sustainMs 才触发 loudStart（咳嗽不会误报）', () => {
    const sm = new NoiseStateMachine({ threshold: 60, sustainMs: 2000, releaseMs: 1500 })
    expect(sm.push(75, 1000)).toBeNull()
    expect(sm.push(75, 2000)).toBeNull()
    const started = sm.push(75, 3200)
    expect(started?.type).toBe('loudStart')
  })

  it('回落后 releaseMs 内不结束，超过才 loudEnd 并带统计', () => {
    const sm = new NoiseStateMachine({ threshold: 60, sustainMs: 500, releaseMs: 1000 })
    sm.push(80, 1000)
    expect(sm.push(80, 1600)?.type).toBe('loudStart')
    sm.push(80, 2000)
    expect(sm.push(40, 2600)).toBeNull()
    const ended = sm.push(40, 3800)
    expect(ended?.type).toBe('loudEnd')
    expect(ended?.event?.maxLevel).toBe(80)
    expect(ended?.event?.samples).toBeGreaterThan(0)
    expect(ended?.event?.threshold).toBe(60)
  })

  it('两次独立吵闹会产生两次事件（安静挑战按次数统计）', () => {
    const sm = new NoiseStateMachine({ threshold: 50, sustainMs: 100, releaseMs: 100 })
    sm.push(70, 1000)
    const a = sm.push(70, 1200)
    expect(a?.type).toBe('loudStart')
    sm.push(20, 1400)
    const aEnd = sm.push(20, 1700)
    expect(aEnd?.type).toBe('loudEnd')

    sm.push(70, 2000)
    const b = sm.push(70, 2200)
    expect(b?.type).toBe('loudStart')
  })

  it('从未超标就不会产生事件', () => {
    const sm = new NoiseStateMachine({ threshold: 80, sustainMs: 100, releaseMs: 100 })
    for (let t = 0; t < 5000; t += 200) expect(sm.push(30, t)).toBeNull()
    expect(sm.getCurrentEvent()).toBeNull()
  })
})
