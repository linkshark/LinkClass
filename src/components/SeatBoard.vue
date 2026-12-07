<script setup lang="ts">
// 座位视图（task：教室大屏三视图之「座位」）
// 纯展示组件：布局/座位/学生全部由 Home.vue 传入，自己不发请求。
// 点座位 → emit('pick')，由父级复用现有 openDetailPanel 加分，不新写加分逻辑。
import { computed } from 'vue'

interface Student {
  id: string
  class_id: string
  name: string
  student_no: string | null
  total_points: number
  pet_type: string | null
  pet_level: number
  pet_exp: number
}

interface SeatItem {
  index: number
  studentId: string | null
}

const props = defineProps<{
  rows: number
  cols: number
  seats: SeatItem[]
  students: Student[]
  loading?: boolean
  error?: string
}>()

const emit = defineEmits<{
  (e: 'pick', payload: SeatItem): void
  (e: 'refresh'): void
}>()

// 学生按 id 建索引：座位数最多几十个，查找 O(1)，避免模板里反复 find
const studentMap = computed(() => {
  const map: Record<string, Student> = {}
  for (const s of props.students) map[s.id] = s
  return map
})

// 按 index 补全网格：后端只存有意义的座位，空位前端补出来
const grid = computed<SeatItem[]>(() => {
  const total = Math.max(0, (props.rows || 0) * (props.cols || 0))
  const byIndex: Record<number, SeatItem> = {}
  for (const s of props.seats) byIndex[s.index] = s
  const out: SeatItem[] = []
  for (let i = 0; i < total; i++) {
    const found = byIndex[i]
    out.push(found ? { index: i, studentId: found.studentId } : { index: i, studentId: null })
  }
  return out
})

const isEmptyLayout = computed(() => !props.rows || !props.cols || grid.value.length === 0)

function studentOf(seat: SeatItem): Student | null {
  if (!seat.studentId) return null
  return studentMap.value[seat.studentId] || null
}

function onSeatClick(seat: SeatItem) {
  if (!seat.studentId) return
  emit('pick', seat)
}
</script>

<template>
  <div class="rounded-3xl bg-white/80 backdrop-blur p-4 shadow-lg border border-orange-100">
    <!-- 标题条 -->
    <div class="flex flex-wrap items-center justify-between gap-2 mb-3 px-1">
      <h3 class="text-lg font-bold text-gray-800 flex items-center gap-2">
        <span class="text-2xl">🪑</span> 座位表
        <span v-if="!isEmptyLayout" class="text-sm font-normal text-gray-500">共 {{ rows }}×{{ cols }} 座 · 点座位可直接加分</span>
      </h3>
      <button
        @click="emit('refresh')"
        class="px-3 py-1.5 rounded-lg text-sm bg-white hover:bg-orange-50 shadow-sm border border-orange-100 font-medium text-gray-600"
        title="重新拉取座位布局"
      >
        🔄 刷新
      </button>
    </div>

    <!-- 加载中 -->
    <div v-if="loading" class="py-16 text-center text-gray-400">
      <div class="text-5xl mb-3 animate-bounce">🪑</div>
      <div class="text-base font-medium">座位表加载中…</div>
    </div>

    <!-- 拉取失败 -->
    <div v-else-if="error" class="py-16 text-center">
      <div class="text-5xl mb-3">😵</div>
      <div class="text-base font-bold text-gray-600 mb-1">{{ error }}</div>
      <div class="text-sm text-gray-400 mb-4">可能是网络波动，点下面重试</div>
      <button @click="emit('refresh')" class="bg-gradient-to-r from-orange-400 to-pink-500 text-white px-6 py-2.5 rounded-2xl font-bold hover:shadow-lg transition-all">
        重试
      </button>
    </div>

    <!-- 没有座位布局 -->
    <div v-else-if="isEmptyLayout" class="py-16 text-center">
      <div class="text-6xl mb-4 animate-float">🪑</div>
      <div class="text-xl font-bold text-gray-700 mb-2">还没有座位表</div>
      <p class="text-gray-500 mb-6">去后台排一下座位，教室大屏就能直接点座位加分了。</p>
      <router-link
        to="/admin/seats"
        class="inline-block bg-gradient-to-r from-orange-400 to-pink-500 text-white px-8 py-3 rounded-2xl font-bold text-lg hover:shadow-lg hover:scale-105 transition-all"
      >
        ⚙️ 去后台排座位
      </router-link>
    </div>

    <!-- 座位网格 -->
    <div v-else class="overflow-auto">
      <!-- 一个学生都没排上时给老师明确指引，别让大屏显示一片"空" -->
      <div v-if="!loading && !seats.some(s2 => s2.studentId)" class="mb-3 rounded-xl bg-amber-50 text-amber-700 text-sm px-4 py-2.5 flex items-center gap-2">
        <span>🪑</span>
        <span class="flex-1">这个班还没排座位，现在是空白座位表。</span>
        <router-link to="/admin/seats" class="font-bold underline">去后台排座位 →</router-link>
      </div>
      <!-- 讲台 -->
      <div class="mx-auto mb-4 w-1/2 max-w-md rounded-xl bg-gradient-to-r from-amber-200 to-orange-200 text-center py-1.5 text-sm font-bold text-amber-800 tracking-widest">
        讲 台
      </div>
      <div
        class="grid gap-2.5 min-w-full"
        :style="{ gridTemplateColumns: 'repeat(' + cols + ', minmax(0, 1fr))' }"
      >
        <button
          v-for="seat in grid"
          :key="seat.index"
          @click="onSeatClick(seat)"
          class="rounded-2xl px-1.5 py-2.5 min-h-[86px] flex flex-col items-center justify-center transition-all border-2 text-center"
          :class="
            studentOf(seat)
              ? 'bg-gradient-to-br from-orange-50 to-pink-50 border-orange-200 hover:from-orange-100 hover:to-pink-100 hover:scale-[1.03] hover:shadow-lg cursor-pointer'
              : 'bg-gray-50/70 border-dashed border-gray-200 cursor-default'
          "
          :title="studentOf(seat) ? studentOf(seat)!.name + ' · 点击加分' : '空座位'"
        >
          <template v-if="studentOf(seat)">
            <span class="text-base font-bold text-gray-800 leading-tight break-all">{{ studentOf(seat)!.name }}</span>
            <span class="mt-1 text-sm font-black text-orange-500 tabular-nums">⭐ {{ studentOf(seat)!.total_points }}</span>
          </template>
          <span v-else-if="seat.studentId" class="text-sm text-amber-400 font-medium" title="这个座位上的学生已不在班里">?</span>
          <span v-else class="text-sm text-gray-300 font-medium">空</span>
        </button>
      </div>
    </div>
  </div>
</template>
