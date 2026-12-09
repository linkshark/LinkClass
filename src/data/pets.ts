import catalog from '../../assets/pets/catalog.json'

interface PetType {
  id: string
  name: string
  category: string
  image: string
  levelImages: Partial<Record<number, string>>
  series: string
  rarity: string
  stageNames: string[]
  lore: string
}

interface SeriesMetadata {
  emoji: string
  default: boolean
  desc: string
}

export const PET_TYPES: PetType[] = catalog.pets

// 课堂卡片会频繁读取宠物信息，按编号预建索引以复用查找结果。
const petsById = new Map(PET_TYPES.map(pet => [pet.id, pet]))
const petsBySeries = new Map<string, PetType[]>()
for (const pet of PET_TYPES) {
  const group = petsBySeries.get(pet.series)
  if (group) {
    group.push(pet)
  } else {
    petsBySeries.set(pet.series, [pet])
  }
}

const seriesMetadata: Partial<Record<string, SeriesMetadata>> = catalog.series
export const SERIES_LIST = Array.from(petsBySeries, ([name, pets]) => ({
  name,
  pets,
  emoji: seriesMetadata[name]?.emoji ?? '',
  desc: seriesMetadata[name]?.desc ?? '',
  isDefault: seriesMetadata[name]?.default ?? false
})).sort((left, right) => Number(right.isDefault) - Number(left.isDefault))

// 前后端都读取同一份目录的升级所需积分。前端累计阈值用于列表和详情的实时进度。
let totalRequired = 0
const levelThresholds = catalog.levelThresholds.map(required => {
  totalRequired += required
  return totalRequired
})
const maxLevel = levelThresholds.length + 1

function clampLevel(level: number): number {
  return Math.min(maxLevel, Math.max(1, Math.trunc(level) || 1))
}

export function getPetType(petId: string | null | undefined): PetType | undefined {
  return petsById.get(petId ?? '')
}

export function getPetLevelImage(petId: string, level: number): string {
  const pet = getPetType(petId)
  return pet?.levelImages[clampLevel(level)] ?? pet?.image ?? ''
}

export function getPetLevel1Image(petId: string): string {
  return getPetLevelImage(petId, 1)
}

export function getStageName(petId: string | null | undefined, level: number): string {
  const pet = getPetType(petId)
  return pet?.stageNames[clampLevel(level) - 1] ?? pet?.name ?? petId ?? ''
}

export function calculateLevel(exp: number): number {
  const nextLevel = levelThresholds.findIndex(threshold => (exp || 0) < threshold)
  return nextLevel === -1 ? maxLevel : nextLevel + 1
}

export function getLevelProgress(exp: number) {
  const score = Math.max(0, exp || 0)
  const level = calculateLevel(score)
  if (level === maxLevel) {
    return { current: score, required: totalRequired, percentage: 100, isMaxLevel: true }
  }

  const current = score - (levelThresholds[level - 2] ?? 0)
  const required = catalog.levelThresholds[level - 1]
  return { current, required, percentage: Math.round(current / required * 100), isMaxLevel: false }
}
