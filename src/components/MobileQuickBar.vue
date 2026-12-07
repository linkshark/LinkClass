<script setup lang="ts">
// 手机端底部快捷加分条：最近 8 名学生 + 搜索 + 一屏 +1 / +2
// 只负责展示与选择，真正的加分/详情走 Home.vue 现有函数（quickAdd / openDetailPanel）。
// 兼容：Chromium 60-80 —— 不用 replaceAll / structuredClone / AbortSignal / Array.at。
import { ref, computed, watch } from 'vue'

interface QuickStudent {
  id: string
  name: string
  total_points: number
  student_no?: string | null
}

const props = defineProps<{
  recent: QuickStudent[]
  all: QuickStudent[]
}>()

const emit = defineEmits<{
  (e: 'pick', student: QuickStudent): void
  (e: 'quick', payload: { student: QuickStudent; points: number }): void
}>()

const keyword = ref('')
const selectedId = ref('')

const list = computed<QuickStudent[]>(() => {
  const key = keyword.value.trim()
  if (!key) return props.recent.slice(0, 8)
  return props.all.filter((s) => s.name.indexOf(key) >= 0 || String(s.student_no || '').indexOf(key) >= 0).slice(0, 8)
})

const selected = computed<QuickStudent | null>(() => {
  const hit = list.value.find((s) => s.id === selectedId.value)
  if (hit) return hit
  return list.value.length ? list.value[0] : null
})

// 列表变化（搜索/最近变化）时保持选中项落在可见范围内
watch(list, () => {
  if (selected.value) selectedId.value = selected.value.id
})

function selectStudent(stu: QuickStudent) {
  selectedId.value = stu.id
  emit('pick', stu)
}

function quick(points: number) {
  if (!selected.value) return
  emit('quick', { student: selected.value, points })
}
</script>

<template>
  <div
    class="fixed bottom-0 left-0 right-0 z-40 bg-white/95 backdrop-blur border-t border-gray-200 shadow-[0_-6px_24px_rgba(0,0,0,0.10)] px-3 pt-2"
    style="padding-bottom: calc(0.5rem + env(safe-area-inset-bottom))"
  >
    <!-- 搜索 -->
    <div class="flex items-center gap-2">
      <input
        v-model="keyword"
        type="text"
        placeholder="🔍 搜索学生，直接加分"
        class="flex-1 min-w-0 border border-gray-200 rounded-xl px-3 py-2 text-sm bg-gray-50 focus:outline-none focus:ring-2 focus:ring-orange-300"
      />
      <button
        v-if="selected"
        type="button"
        class="shrink-0 px-3 py-2 rounded-xl text-sm font-medium bg-gray-100 text-gray-600 active:scale-95 transition-transform"
        @click="selectStudent(selected)"
      >
        详情
      </button>
    </div>

    <!-- 最近 8 名（横向滚动） -->
    <div class="mt-2 flex gap-1.5 overflow-x-auto pb-1 -mx-1 px-1" style="scrollbar-width: none">
      <button
        v-for="stu in list"
        :key="stu.id"
        type="button"
        class="shrink-0 flex flex-col items-center justify-center min-w-[64px] h-14 rounded-xl border px-2 transition-all active:scale-95"
        :class="selected && selected.id === stu.id
          ? 'bg-gradient-to-b from-orange-400 to-rose-500 text-white border-transparent shadow-md'
          : 'bg-white text-gray-700 border-gray-200'"
        @click="selectStudent(stu)"
      >
        <span class="text-[13px] font-bold leading-tight max-w-[60px] truncate">{{ stu.name }}</span>
        <span class="text-[11px] leading-tight mt-0.5" :class="selected && selected.id === stu.id ? 'text-white/90' : 'text-orange-500'">⭐{{ stu.total_points }}</span>
      </button>
      <div v-if="!list.length" class="shrink-0 h-14 flex items-center text-xs text-gray-400 px-2">没有匹配的学生</div>
    </div>

    <!-- 一屏加分：+1 / +2 -->
    <div class="mt-1 flex items-stretch gap-2 pb-1">
      <button
        type="button"
        class="flex-1 h-12 rounded-2xl font-black text-lg text-white shadow-md transition-transform active:scale-95"
        :class="selected ? 'bg-gradient-to-r from-green-400 to-emerald-500' : 'bg-gray-300'"
        :disabled="!selected"
        @click="quick(1)"
      >
        +1
      </button>
      <button
        type="button"
        class="flex-1 h-12 rounded-2xl font-black text-lg text-white shadow-md transition-transform active:scale-95"
        :class="selected ? 'bg-gradient-to-r from-orange-400 to-rose-500' : 'bg-gray-300'"
        :disabled="!selected"
        @click="quick(2)"
      >
        +2
      </button>
    </div>
  </div>
</template>
