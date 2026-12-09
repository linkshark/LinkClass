import { describe, it, expect } from 'vitest'
import { 
  calculateLevel, 
  getLevelProgress, 
  getPetType, 
  getPetLevelImage,
  PET_TYPES,
  LEVEL_CONFIG
} from './pets'

describe('pets 数据和基础函数', () => {
  it('应该有正确数量的宠物类型', () => {
    expect(PET_TYPES.length).toBeGreaterThan(0)
    // 至少有普通和神兽两个类别
    const categories = new Set(PET_TYPES.map(p => p.category))
    expect(categories.has('normal')).toBe(true)
    expect(categories.has('mythical')).toBe(true)
  })

  it('每个宠物应该有有效的 ID 和名称', () => {
    for (const pet of PET_TYPES) {
      expect(pet.id).toBeTruthy()
      expect(pet.name).toBeTruthy()
      expect(typeof pet.id).toBe('string')
      expect(typeof pet.name).toBe('string')
    }
  })

  it('等级配置应该有 7 个级别（2-8级所需经验）', () => {
    expect(LEVEL_CONFIG).toHaveLength(7)
    // 每级所需经验应该递增
    for (let i = 1; i < LEVEL_CONFIG.length; i++) {
      expect(LEVEL_CONFIG[i]).toBeGreaterThanOrEqual(LEVEL_CONFIG[i - 1])
    }
  })
})

describe('calculateLevel', () => {
  it('0 经验应该是 1 级', () => {
    expect(calculateLevel(0)).toBe(1)
  })

  it('负数经验应该是 1 级', () => {
    expect(calculateLevel(-10)).toBe(1)
  })

  it('各级边界正确（按 catalog 阈值推导）', () => {
    let total = 0
    for (let i = 0; i < LEVEL_CONFIG.length; i++) {
      total += LEVEL_CONFIG[i]
      expect(calculateLevel(total)).toBe(i + 2)
      expect(calculateLevel(total - 1)).toBe(i + 1)
    }
  })

  it('破壳（1→2）阈值应为 catalog 首级增量', () => {
    expect(calculateLevel(LEVEL_CONFIG[0])).toBe(2)
    expect(calculateLevel(LEVEL_CONFIG[0] - 1)).toBe(1)
  })

  it('满级应该是 8 级', () => {
    const maxExp = LEVEL_CONFIG.reduce((sum, req) => sum + req, 0)
    expect(calculateLevel(maxExp)).toBe(8)
    expect(calculateLevel(maxExp + 1000)).toBe(8) // 超出也应该封顶
  })
})

describe('getLevelProgress', () => {
  it('0 经验应该返回正确的进度', () => {
    const progress = getLevelProgress(0)
    expect(progress.current).toBe(0)
    expect(progress.required).toBe(LEVEL_CONFIG[0])
    expect(progress.percentage).toBe(0)
    expect(progress.isMaxLevel).toBe(false)
  })

  it('当前级进度按 catalog 阈值计算', () => {
    // 破壳后进入 2 级：current = exp - 首级增量
    const progress = getLevelProgress(LEVEL_CONFIG[0] + 10)
    expect(progress.current).toBe(10)
    expect(progress.required).toBe(LEVEL_CONFIG[1])
    expect(progress.isMaxLevel).toBe(false)
  })

  it('满级应该显示 isMaxLevel=true', () => {
    const maxExp = LEVEL_CONFIG.reduce((sum, req) => sum + req, 0)
    const progress = getLevelProgress(maxExp)
    expect(progress.isMaxLevel).toBe(true)
    expect(progress.percentage).toBe(100)
  })

  it('满级后继续增加经验应该保持满级状态', () => {
    const maxExp = LEVEL_CONFIG.reduce((sum, req) => sum + req, 0)
    const progress = getLevelProgress(maxExp + 500)
    expect(progress.isMaxLevel).toBe(true)
    expect(progress.current).toBe(maxExp + 500)
  })

  it('负数经验应该返回 0 进度', () => {
    const progress = getLevelProgress(-10)
    expect(progress.current).toBe(0)
    expect(progress.percentage).toBe(0)
  })
})

describe('getPetType', () => {
  it('应该能找到存在的宠物', () => {
    const pet = getPetType('corgi')
    expect(pet).toBeDefined()
    expect(pet?.name).toBe('柯基')
    expect(pet?.category).toBe('normal')
  })

  it('不存在的宠物应该返回 undefined', () => {
    const pet = getPetType('non-existent-pet')
    expect(pet).toBeUndefined()
  })
})

describe('getPetLevelImage', () => {
  it('应该返回正确等级的图片路径', () => {
    const image = getPetLevelImage('corgi', 1)
    expect(image).toBe('/pet-garden/pets/corgi/lv1.png')
  })

  it('等级超出范围应该返回边界值图片', () => {
    const image0 = getPetLevelImage('corgi', 0)
    const image1 = getPetLevelImage('corgi', 1)
    expect(image0).toBe(image1) // 0 级应该返回 1 级图片

    const image9 = getPetLevelImage('corgi', 9)
    const image8 = getPetLevelImage('corgi', 8)
    expect(image9).toBe(image8) // 9 级应该返回 8 级图片
  })

  it('不存在的宠物应该返回空字符串', () => {
    const image = getPetLevelImage('non-existent', 1)
    expect(image).toBe('')
  })
})