// 宠物数据：数据驱动自 pet-artist 图鉴 catalog（task-15/16）
// assets/pets/catalog.json：126 只 × 7 系列 × 8 阶段命名进化链 + 等级阈值
// 旧结构（26 只硬编码）已移除；catalog 的 pets 与上游 PetType 结构兼容，扩展字段向前兼容
import catalog from '../../assets/pets/catalog.json'

export interface PetType {
  id: string
  name: string
  category: 'normal' | 'mythical'
  image: string
  // 等级图片路径，key为等级(1-8)，value为图片路径
  levelImages?: Record<number, string>
  // 图鉴扩展字段（task-15 系列化）
  series?: string
  rarity?: string
  stageNames?: string[]
  lore?: string
  festival?: { name: string; term: string; month: number } | boolean
}

export interface SeriesInfo {
  name: string
  emoji: string
  isDefault?: boolean
  desc?: string
  pets: PetType[]
}

const rawCatalog = catalog as unknown as {
  levelThresholds?: number[]
  series?: Record<string, { emoji: string; default?: boolean; desc?: string }>
  pets: PetType[]
}

// catalog 的 levelImages key 是字符串（"1".."8"），归一化为数字 key
export const PET_TYPES: PetType[] = (rawCatalog.pets || []).map((p) => ({
  ...p,
  levelImages: p.levelImages
    ? Object.fromEntries(Object.entries(p.levelImages).map(([k, v]) => [Number(k), v]))
    : undefined
}))

// 等级阈值（每级所需积分增量）：数据驱动读 catalog，兜底上游旧值
export const LEVEL_CONFIG: number[] =
  Array.isArray(rawCatalog.levelThresholds) && rawCatalog.levelThresholds.length === 7
    ? rawCatalog.levelThresholds
    : [40, 60, 80, 100, 120, 140, 160]

// 系列列表（默认系列排第一，保持 catalog 其余顺序）
export const SERIES_LIST: SeriesInfo[] = (() => {
  const map = rawCatalog.series || {}
  const build = (name: string): SeriesInfo => ({
    name,
    emoji: map[name]?.emoji || '🐾',
    isDefault: !!map[name]?.default,
    desc: map[name]?.desc,
    pets: PET_TYPES.filter((p) => p.series === name)
  })
  const names = Object.keys(map)
  return [...names.filter((n) => map[n]?.default), ...names.filter((n) => !map[n]?.default)].map(build)
})()

// 获取宠物信息
export function getPetType(id: string): PetType | undefined {
  return PET_TYPES.find(p => p.id === id)
}

// 获取宠物命名进化阶段（如「西高地勇士」），无命名时回退宠物名
export function getStageName(petId: string, level: number): string {
  const pet = getPetType(petId)
  if (!pet) return ''
  const validLevel = Math.max(1, Math.min(8, level))
  return pet.stageNames?.[validLevel - 1] || pet.name
}

// 获取宠物指定等级的图片
export function getPetLevelImage(petId: string, level: number): string {
  const pet = getPetType(petId)
  if (!pet) return ''

  // 确保等级在 1-8 范围内
  const validLevel = Math.max(1, Math.min(8, level))

  // 优先使用等级图片，如果没有则使用默认图片
  return pet.levelImages?.[validLevel] || pet.image || ''
}

// 获取宠物等级1的图片（用于选择列表展示）
export function getPetLevel1Image(petId: string): string {
  return getPetLevelImage(petId, 1)
}

// 计算等级
export function calculateLevel(exp: number): number {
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

// 获取当前等级进度
export function getLevelProgress(exp: number): { current: number; required: number; percentage: number; isMaxLevel: boolean } {
  if (!exp || exp <= 0) {
    return { current: 0, required: LEVEL_CONFIG[0], percentage: 0, isMaxLevel: false }
  }

  let total = 0
  for (let i = 0; i < LEVEL_CONFIG.length; i++) {
    const levelTotal = total + LEVEL_CONFIG[i]
    if (exp < levelTotal) {
      const current = exp - total
      return {
        current,
        required: LEVEL_CONFIG[i],
        percentage: Math.round((current / LEVEL_CONFIG[i]) * 100),
        isMaxLevel: false
      }
    }
    total = levelTotal
  }

  // Max level reached - 显示总积分/满级所需总积分
  const maxExp = LEVEL_CONFIG.reduce((sum, req) => sum + req, 0)
  return {
    current: exp,
    required: maxExp,
    percentage: 100,
    isMaxLevel: true
  }
}
