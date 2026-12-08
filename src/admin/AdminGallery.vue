<script setup lang="ts">
// 后台版图鉴：按系列分组、点开看 8 级进化链（老师备课时用）
import { ref, computed } from 'vue'
import { PET_TYPES, getPetLevelImage, getStageName } from '@/data/pets'

const SERIES_ORDER = ['萌兽系', '国潮神兽', '仙子魔法', '恐龙战队', '蛋仔星球', '光之巨人', '节日限定']
const groups = computed(() => {
  const map = new Map<string, any[]>()
  for (const p of PET_TYPES as any[]) {
    const key = p.series || '其它'
    if (!map.has(key)) map.set(key, [])
    map.get(key)!.push(p)
  }
  return [...map.keys()]
    .sort((a, b) => (SERIES_ORDER.indexOf(a) + 1 || 99) - (SERIES_ORDER.indexOf(b) + 1 || 99))
    .map((name) => ({ name, pets: map.get(name)! }))
})

const detail = ref<any>(null)
const activeSeries = ref('')

const shownGroups = computed(() =>
  activeSeries.value ? groups.value.filter((g) => g.name === activeSeries.value) : groups.value
)
</script>

<template>
  <div class="space-y-4">
    <div class="bg-white rounded-2xl p-4 shadow-sm flex flex-wrap gap-1.5">
      <button @click="activeSeries = ''" class="px-3 py-1.5 rounded-lg text-xs"
              :class="!activeSeries ? 'bg-indigo-500 text-white' : 'bg-slate-100 text-slate-600'">全部</button>
      <button v-for="g in groups" :key="g.name" @click="activeSeries = g.name"
              class="px-3 py-1.5 rounded-lg text-xs"
              :class="activeSeries === g.name ? 'bg-indigo-500 text-white' : 'bg-slate-100 text-slate-600'">
        {{ g.name }} <span class="opacity-60">{{ g.pets.length }}</span>
      </button>
    </div>

    <div v-for="g in shownGroups" :key="g.name" class="bg-white rounded-2xl p-4 shadow-sm">
      <h2 class="font-bold mb-3">{{ g.name }} <span class="text-xs text-slate-400 font-normal">{{ g.pets.length }} 只</span></h2>
      <div class="grid grid-cols-4 sm:grid-cols-6 lg:grid-cols-8 gap-2">
        <button v-for="p in g.pets" :key="p.id" @click="detail = p"
                class="rounded-xl border border-slate-100 p-2 hover:border-indigo-300 text-center">
          <img :src="getPetLevelImage(p.id, 1)" class="w-full aspect-square object-contain" alt="" loading="lazy" decoding="async" />
          <div class="text-xs text-slate-700 truncate">{{ p.name }}</div>
          <div class="text-[10px] text-slate-400">{{ (p as any).rarity }}</div>
        </button>
      </div>
    </div>

    <!-- 进化链 -->
    <div v-if="detail" class="fixed inset-0 bg-black/40 z-50 flex items-center justify-center p-4" @click.self="detail = null">
      <div class="bg-white rounded-2xl p-5 w-full max-w-3xl max-h-[88vh] overflow-auto">
        <div class="flex items-center justify-between mb-3">
          <h3 class="font-bold text-lg">{{ detail.name }} <span class="text-xs text-slate-400 font-normal">{{ (detail as any).series }} · {{ (detail as any).rarity }}</span></h3>
          <button @click="detail = null" class="text-slate-400 text-xl">×</button>
        </div>
        <div class="grid grid-cols-4 sm:grid-cols-8 gap-2">
          <div v-for="lv in 8" :key="lv" class="rounded-xl bg-slate-50 p-2 text-center">
            <img :src="getPetLevelImage(detail.id, lv)" class="w-full aspect-square object-contain" alt="" loading="lazy" decoding="async" />
            <div class="text-[11px] font-medium text-slate-700 truncate">{{ getStageName(detail.id, lv) }}</div>
            <div class="text-[10px] text-slate-400">Lv.{{ lv }}</div>
          </div>
        </div>
        <p v-if="detail.lore" class="text-xs text-slate-400 mt-3">{{ detail.lore }}</p>
      </div>
    </div>
  </div>
</template>
