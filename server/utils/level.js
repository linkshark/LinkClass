// 等级配置：数据驱动读 pet-artist 图鉴 catalog 的 levelThresholds（task-16）
// 每级所需积分增量（stage1→2 最快，支持第一天全班破壳；后期逐级变慢）
// catalog 缺失时回退上游旧值
import { readFileSync } from 'fs'
import { join, dirname } from 'path'
import { fileURLToPath } from 'url'

const __dirname = dirname(fileURLToPath(import.meta.url))
const CATALOG_PATH = join(__dirname, '../../assets/pets/catalog.json')

const FALLBACK_LEVEL_CONFIG = [40, 60, 80, 100, 120, 140, 160]

let LEVEL_CONFIG = FALLBACK_LEVEL_CONFIG
try {
  const catalog = JSON.parse(readFileSync(CATALOG_PATH, 'utf-8'))
  if (Array.isArray(catalog.levelThresholds) && catalog.levelThresholds.length === 7) {
    LEVEL_CONFIG = catalog.levelThresholds
  } else {
    console.warn('[LEVEL-FALLBACK] catalog.json 缺 levelThresholds 或长度≠7，回退旧阈值')
  }
} catch {
  // Q-106：静默降级曾让线上整体慢一级且无人察觉——现在必须吵
  console.warn('[LEVEL-FALLBACK] 读不到 catalog.json，等级阈值回退旧值；运行时镜像缺 assets/pets/catalog.json？')
}

// 计算等级
export function calculateLevel(exp) {
  let level = 1
  let total = 0
  for (const required of LEVEL_CONFIG) {
    total += required
    if (exp >= total) {
      level++
    } else {
      break
    }
  }
  return Math.min(level, 8)
}

// 获取等级进度
export function getLevelProgress(exp) {
  const level = calculateLevel(exp)
  let prevTotal = 0
  for (let i = 0; i < level - 1; i++) {
    prevTotal += LEVEL_CONFIG[i]
  }
  const currentLevelExp = exp - prevTotal
  const required = LEVEL_CONFIG[level - 1] || 0
  const isMaxLevel = level >= 8

  return {
    level,
    current: currentLevelExp,
    required: isMaxLevel ? currentLevelExp : required,
    percentage: isMaxLevel ? 100 : Math.min(100, (currentLevelExp / required) * 100),
    isMaxLevel
  }
}

export { LEVEL_CONFIG }
