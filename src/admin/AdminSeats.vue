<script setup lang="ts">
// 座位表：行×列布局 + 三种自动排座 + 点座位交换 + 保存
// 接口见 docs/upgrade-2026-12-banwu.md 域 2
import { ref, computed, onMounted, watch } from 'vue'
import { useAdmin } from '@/admin/useAdmin'
import { useToast } from '@/composables/useToast'

interface Seat {
  index: number
  studentId: string | null
}

interface SeatStudent {
  id: string
  name: string
  totalPoints: number
  weekPoints: number
}

const { api, currentClassId, loadClasses } = useAdmin()
const toast = useToast()

const loading = ref(true)
const errorMsg = ref('')
const busy = ref(false)
const dirty = ref(false)

const rows = ref(5)
const cols = ref(8)
const seats = ref<Seat[]>([])
const students = ref<SeatStudent[]>([])
const selectedIndex = ref<number | null>(null)

async function load() {
  if (!currentClassId.value) {
    loading.value = false
    return
  }
  loading.value = true
  errorMsg.value = ''
  try {
    const res = await api.get(`/seats/${currentClassId.value}`)
    applyPayload(res.data || {}, true)
    // 学生积分用于座位上的展示
    try {
      const stuRes = await api.get(`/admin/students/${currentClassId.value}`)
      const list = (stuRes.data && stuRes.data.students) || []
      students.value = list.map((s: any) => ({
        id: s.id,
        name: s.name || '未命名',
        totalPoints: Number(s.totalPoints) || 0,
        weekPoints: Number(s.weekPoints) || 0
      }))
    } catch (e) {
      console.error('学生名单加载失败:', e)
      students.value = []
    }
  } catch (e) {
    console.error(e)
    errorMsg.value = '座位表加载失败，请稍后重试'
  } finally {
    loading.value = false
  }
}

onMounted(async () => {
  try {
    await loadClasses()
  } catch (e) {
    console.error('班级加载失败:', e)
  }
  await load()
})
watch(currentClassId, load)

// 把接口返回的 {rows,cols,seats} 铺成定长数组（空座位补 null）
function applyPayload(data: any, reset: boolean) {
  const r = Number(data.rows) || rows.value || 5
  const c = Number(data.cols) || cols.value || 8
  rows.value = r
  cols.value = c
  const total = r * c
  const byIndex: { [k: string]: string } = {}
  const list = data.seats || []
  for (let i = 0; i < list.length; i++) {
    const s = list[i]
    if (s && typeof s.index === 'number' && s.studentId) byIndex[String(s.index)] = String(s.studentId)
  }
  const next: Seat[] = []
  for (let i = 0; i < total; i++) {
    next.push({ index: i, studentId: byIndex[String(i)] || null })
  }
  seats.value = next
  if (reset) dirty.value = false
  if (selectedIndex.value !== null && selectedIndex.value >= total) selectedIndex.value = null
}

const studentMap = computed(() => {
  const m: { [k: string]: SeatStudent } = {}
  for (const s of students.value) m[s.id] = s
  return m
})

function seatStudent(i: number): SeatStudent | null {
  const seat = seats.value[i]
  if (!seat || !seat.studentId) return null
  return studentMap.value[seat.studentId] || { id: seat.studentId, name: '未知学生', totalPoints: 0, weekPoints: 0 }
}

function seatNo(i: number): number {
  return i
}

// 行/列变化：按行优先保留原有分配
function onLayoutChange() {
  const total = rows.value * cols.value
  const next: Seat[] = []
  for (let i = 0; i < total; i++) {
    const old = seats.value[i]
    next.push({ index: i, studentId: old ? old.studentId : null })
  }
  seats.value = next
  selectedIndex.value = null
  dirty.value = true
}

// 点座位：第一次选中，第二次交换两个座位（含空座）
function onSeatClick(i: number) {
  if (selectedIndex.value === null) {
    selectedIndex.value = i
    return
  }
  if (selectedIndex.value === i) {
    selectedIndex.value = null
    return
  }
  swapSeats(selectedIndex.value, i)
  selectedIndex.value = null
}

function swapSeats(a: number, b: number) {
  const sa = seats.value[a]
  const sb = seats.value[b]
  if (!sa || !sb) return
  if (sa.studentId === null && sb.studentId === null) return
  const t = sa.studentId
  sa.studentId = sb.studentId
  sb.studentId = t
  dirty.value = true
}

const emptyCount = computed(() => {
  let n = 0
  for (const s of seats.value) if (!s.studentId) n++
  return n
})

// 选中座位「换到空座」
function moveToEmpty() {
  const from = selectedIndex.value
  if (from === null) return
  const seat = seats.value[from]
  if (!seat || !seat.studentId) {
    toast.error('这个座位本来就是空的')
    return
  }
  for (let i = 0; i < seats.value.length; i++) {
    if (i !== from && !seats.value[i].studentId) {
      swapSeats(from, i)
      selectedIndex.value = null
      toast.success(`已换到座号 ${seatNo(i)}`)
      return
    }
  }
  toast.error('没有空座位了')
}

// 取消选中座位上的学生
function clearSeat() {
  const i = selectedIndex.value
  if (i === null) return
  const seat = seats.value[i]
  if (!seat || !seat.studentId) return
  seat.studentId = null
  selectedIndex.value = null
  dirty.value = true
}

const MODES = [
  { key: 'random', label: '随机' },
  { key: 'byName', label: '按姓名' },
  { key: 'byScore', label: '按积分' }
] as const

async function autoArrange(mode: 'random' | 'byName' | 'byScore') {
  if (!currentClassId.value) return
  busy.value = true
  try {
    const res = await api.post(`/seats/${currentClassId.value}/auto`, { mode, rows: rows.value, cols: cols.value })
    const data = res.data || {}
    if (data && data.seats && data.seats.length) {
      applyPayload(data, false)
      dirty.value = true
      toast.success('已自动排座，别忘了点「保存」')
    } else {
      // 后端直接落库时回读
      await load()
      toast.success('已自动排座')
    }
    selectedIndex.value = null
  } catch (e: any) {
    toast.error(e?.response?.data?.error || '自动排座失败')
  } finally {
    busy.value = false
  }
}

async function save() {
  if (!currentClassId.value) return
  busy.value = true
  try {
    const payload = seats.value.map((s) => ({ index: s.index, studentId: s.studentId }))
    await api.put(`/seats/${currentClassId.value}`, { rows: rows.value, cols: cols.value, seats: payload })
    dirty.value = false
    toast.success('座位表已保存')
  } catch (e: any) {
    toast.error(e?.response?.data?.error || '保存失败')
  } finally {
    busy.value = false
  }
}

const cells = computed(() => seats.value)

function gridStyle(): { [k: string]: string } {
  return { gridTemplateColumns: `repeat(${cols.value}, minmax(0, 1fr))` }
}
</script>

<template>
  <div class="space-y-4">
    <!-- 工具栏 -->
    <div class="bg-white rounded-2xl p-4 shadow-sm space-y-3">
      <div class="flex flex-wrap items-center gap-2">
        <span class="text-sm text-slate-600">行</span>
        <select v-model.number="rows" @change="onLayoutChange"
                class="border border-slate-200 rounded-lg px-2 py-2 text-sm bg-white">
          <option v-for="n in [1, 2, 3, 4, 5, 6, 7, 8, 9, 10]" :key="n" :value="n">{{ n }}</option>
        </select>
        <span class="text-slate-300">×</span>
        <span class="text-sm text-slate-600">列</span>
        <select v-model.number="cols" @change="onLayoutChange"
                class="border border-slate-200 rounded-lg px-2 py-2 text-sm bg-white">
          <option v-for="n in [4, 5, 6, 7, 8, 9, 10, 11, 12]" :key="n" :value="n">{{ n }}</option>
        </select>
        <span class="text-xs text-slate-400">{{ rows * cols }} 个座位 · 空 {{ emptyCount }}</span>

        <div class="ml-auto flex flex-wrap items-center gap-1.5">
          <span class="text-xs text-slate-400">自动排座</span>
          <button
            v-for="m in MODES"
            :key="m.key"
            @click="autoArrange(m.key)"
            :disabled="busy || !currentClassId"
            class="px-3 py-2 rounded-lg text-sm border border-slate-200 text-slate-600 disabled:opacity-40"
          >{{ m.label }}</button>
          <button
            @click="save"
            :disabled="busy || !currentClassId"
            class="px-3 py-2 rounded-lg text-sm bg-indigo-500 text-white disabled:opacity-40"
          >保存</button>
        </div>
      </div>

      <div class="flex flex-wrap items-center gap-x-3 gap-y-1 text-xs text-slate-400">
        <span>座号按「行 × 列数 + 列」编号（行优先，从 0 开始）。</span>
        <span>点第一个座位选中，再点另一个座位交换；选中后可用下方按钮换到空座或取消学生。</span>
        <span v-if="dirty" class="text-amber-600">● 有未保存的改动</span>
      </div>
    </div>

    <!-- 选中操作条 -->
    <div v-if="selectedIndex !== null" class="bg-white rounded-2xl px-4 py-3 shadow-sm flex flex-wrap items-center gap-2">
      <span class="text-sm text-slate-600">
        已选中座号 <span class="font-bold text-indigo-600">{{ seatNo(selectedIndex) }}</span>
        <template v-if="seatStudent(selectedIndex)"> · {{ seatStudent(selectedIndex)?.name }}</template>
        <template v-else> · 空座</template>
      </span>
      <div class="ml-auto flex gap-2">
        <button @click="moveToEmpty" class="px-3 py-1.5 rounded-lg text-xs border border-slate-200 text-slate-600">换到空座</button>
        <button @click="clearSeat" class="px-3 py-1.5 rounded-lg text-xs bg-rose-50 text-rose-500">取消学生</button>
        <button @click="selectedIndex = null" class="px-3 py-1.5 rounded-lg text-xs bg-slate-100 text-slate-500">取消选中</button>
      </div>
    </div>

    <!-- 空班提示 -->
    <div v-if="!currentClassId" class="bg-white rounded-2xl p-8 text-center shadow-sm">
      <div class="text-4xl mb-2">📚</div>
      <h3 class="text-base font-bold text-slate-800">还没有班级</h3>
      <p class="mt-1 text-sm text-slate-500">先建一个班级，就能导入学生名单开始用了。</p>
      <div class="mt-4 flex flex-wrap items-center justify-center">
        <router-link to="/admin/settings" class="m-1 bg-indigo-500 text-white px-4 py-2 rounded-xl text-sm hover:bg-indigo-600">去建班级</router-link>
        <router-link to="/" class="m-1 bg-slate-100 text-slate-600 px-4 py-2 rounded-xl text-sm hover:bg-slate-200">去大屏</router-link>
      </div>
    </div>

    <!-- 错误 -->
    <div v-else-if="errorMsg" class="bg-white rounded-2xl p-6 shadow-sm text-center">
      <p class="text-rose-500 text-sm mb-3">{{ errorMsg }}</p>
      <button @click="load" class="px-4 py-2 rounded-lg text-sm bg-indigo-500 text-white">重试</button>
    </div>

    <!-- 加载 -->
    <div v-else-if="loading" class="bg-white rounded-2xl shadow-sm text-center text-slate-400 py-16">加载中…</div>

    <!-- 座位网格 -->
    <div v-else class="bg-white rounded-2xl shadow-sm p-4 overflow-auto">
      <div v-if="!cells.length" class="text-center text-slate-400 py-16 text-sm">还没有座位布局</div>
      <div v-else class="grid gap-2 min-w-[480px]" :style="gridStyle()">
        <div
          v-for="(cell, i) in cells"
          :key="cell.index"
          @click="onSeatClick(i)"
          class="relative rounded-xl border p-2 min-h-[64px] cursor-pointer transition-colors select-none"
          :class="[
            seatStudent(i)
              ? 'bg-indigo-50/60 border-indigo-100 hover:border-indigo-300'
              : 'bg-slate-50 border-dashed border-slate-200 hover:border-indigo-200',
            selectedIndex === i ? 'ring-2 ring-indigo-400 border-indigo-400' : ''
          ]"
        >
          <span class="absolute top-1 left-1.5 text-[10px] text-slate-300 tabular-nums">{{ seatNo(i) }}</span>
          <div v-if="seatStudent(i)" class="pt-3 text-center">
            <div class="text-sm font-medium text-slate-800 truncate">{{ seatStudent(i)?.name }}</div>
            <div class="text-[11px] tabular-nums"
                 :class="(seatStudent(i)?.totalPoints || 0) > 0 ? 'text-emerald-600' : 'text-slate-400'">
              {{ seatStudent(i)?.totalPoints }} 分
            </div>
          </div>
          <div v-else class="pt-3 text-center text-xs text-slate-300">空</div>
        </div>
      </div>
    </div>
  </div>
</template>
