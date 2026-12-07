import { describe, it, expect } from 'vitest'

// 等级逻辑单测：直接测 server/utils/level.js（数据驱动读 catalog 阈值）
// 当前 catalog 阈值 [25,40,60,80,110,150,200]（增量），累计边界 [25,65,125,205,315,465,665]
import { calculateLevel, getLevelProgress, LEVEL_CONFIG } from './utils/level.js'

const CUMULATIVE = []
LEVEL_CONFIG.forEach((v, i) => CUMULATIVE[i] = (CUMULATIVE[i - 1] || 0) + v)

describe('后端等级计算（catalog 数据驱动）', () => {
  it('阈值应来自 catalog（首级 25，非上游 40）', () => {
    expect(LEVEL_CONFIG[0]).toBe(25)
    expect(LEVEL_CONFIG).toHaveLength(7)
  })

  it('各级边界正确', () => {
    const testCases = [
      { exp: 0, level: 1 },
      { exp: CUMULATIVE[0] - 1, level: 1 },
      { exp: CUMULATIVE[0], level: 2 },
      { exp: CUMULATIVE[1] - 1, level: 2 },
      { exp: CUMULATIVE[1], level: 3 },
      { exp: CUMULATIVE[2], level: 4 },
      { exp: CUMULATIVE[3], level: 5 },
      { exp: CUMULATIVE[4], level: 6 },
      { exp: CUMULATIVE[5], level: 7 },
      { exp: CUMULATIVE[6], level: 8 },
      { exp: CUMULATIVE[6] + 335, level: 8 }
    ]
    for (const { exp, level } of testCases) {
      expect(calculateLevel(exp), `exp=${exp}`).toBe(level)
    }
  })

  it('进度百分比正确', () => {
    const p = getLevelProgress(LEVEL_CONFIG[0] + 10)
    expect(p.level).toBe(2)
    expect(p.current).toBe(10)
    const max = getLevelProgress(9999)
    expect(max.isMaxLevel).toBe(true)
    expect(max.percentage).toBe(100)
  })
})
