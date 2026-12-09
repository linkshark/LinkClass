<script setup lang="ts">
// 考勤/请假：按班 + 按天给每个学生打状态，右侧看近 30 天统计。
// 交互约定：读取时后端把没有记录的学生默认成 present；改了之后点「保存」才落库。
// 兼容性：只用 ES2017 以内语法与 API，照顾 Chromium 60-80 的老内核（不用新式字符串/数组方法）。
import { computed, onMounted, ref, watch } from 'vue'
import { useAdmin } from '@/admin/useAdmin'
import { useToast } from '@/composables/useToast'

type AttendStatus = 'present' | 'late' | 'leave' | 'absent'

interface AttendanceRow {
  studentId: string
  name: string
  status: AttendStatus
  note: string
}

interface StatusCounts {
  present: number
  late: number
  leave: number
  absent: number
}

interface SummaryStudent {
  id: string
  name: string
  counts: StatusCounts
}

interface AttendanceSummary {
  range: { from: string; to: string }
  byStatus: StatusCounts
  students: SummaryStudent[]
}

const STATUS_META: { key: AttendStatus; label: string }[] = [
  { key: 'present', label: '出勤' },
  { key: 'late', label: '迟到' },
  { key: 'leave', label: '请假' },
  { key: 'absent', label: '缺勤' }
]

const { api, currentClassId, currentClass, loadClasses } = useAdmin()
const toast = useToast()

function pad2(n: number): string {
  return n < 10 ? '0' + n : String(n)
}

function fmtDateObj(d: Date): string {
  return d.getFullYear() + '-' + pad2(d.getMonth() + 1) + '-' + pad2(d.getDate())
}

function todayStr(): string {
  return fmtDateObj(new Date())
}

// 日期字符串加减天数（全程 UTC 计算，避免时区/夏令时把日期算偏；
// 注意不能用本地 getFullYear 格式化 —— 西半球时区会退到前一天）
function shiftDate(dateStr: string, delta: number): string {
  const y = Number(dateStr.slice(0, 4))
  const m = Number(dateStr.slice(5, 7))
  const d = Number(dateStr.slice(8, 10))
  const dt = new Date(Date.UTC(y, m - 1, d) + delta * 86400000)
  return dt.getUTCFullYear() + '-' + pad2(dt.getUTCMonth() + 1) + '-' + pad2(dt.getUTCDate())
}

const date = ref<string>(todayStr())
const rows = ref<AttendanceRow[]>([])
const loading = ref(false)
const saving = ref(false)
const dirty = ref(false)
const summary = ref<AttendanceSummary | null>(null)
const summaryLoading = ref(false)

const className = computed<string>(() => (currentClass.value ? currentClass.value.name : ''))

const counts = computed<StatusCounts>(() => {
  const c: StatusCounts = { present: 0, late: 0, leave: 0, absent: 0 }
  for (const r of rows.value) c[r.status] += 1
  return c
})

const summaryTotal = computed<number>(() => {
  const s = summary.value
  if (!s) return 0
  return s.byStatus.present + s.byStatus.late + s.byStatus.leave + s.byStatus.absent
})

const summaryRange = computed<string>(() => {
  const s = summary.value
  return s ? s.range.from + ' ~ ' + s.range.to : ''
})

// 迟到/请假/缺勤合计最多的几个学生，老师优先处理
const attention = computed(() => {
  const s = summary.value
  if (!s) return []
  return s.students
    .map((x) => ({
      id: x.id,
      name: x.name,
      late: x.counts.late,
      leave: x.counts.leave,
      absent: x.counts.absent,
      bad: x.counts.late + x.counts.leave + x.counts.absent
    }))
    .filter((x) => x.bad > 0)
    .sort((a, b) => b.bad - a.bad)
    .slice(0, 6)
})

async function load() {
  if (!currentClassId.value || !date.value) {
    rows.value = []
    loading.value = false
    return
  }
  loading.value = true
  try {
    const res = await api.get('/attendance/' + currentClassId.value, { params: { date: date.value } })
    const list = (res.data && res.data.records) || []
    rows.value = list.map((r: any) => ({
      studentId: r.studentId,
      name: r.name,
      status: r.status || 'present',
      note: r.note || ''
    }))
    dirty.value = false
  } catch (e: any) {
    console.error('[attendance] 加载失败', e)
    rows.value = []
    toast.error((e && e.response && e.response.data && e.response.data.error) || '考勤加载失败')
  } finally {
    loading.value = false
  }
}

async function loadSummary() {
  if (!currentClassId.value || !date.value) {
    summary.value = null
    return
  }
  summaryLoading.value = true
  try {
    const to = date.value
    const from = shiftDate(to, -29)
    const res = await api.get('/attendance/' + currentClassId.value + '/summary', { params: { from, to } })
    summary.value = res.data
  } catch (e) {
    console.error('[attendance] 统计加载失败', e)
    summary.value = null
  } finally {
    summaryLoading.value = false
  }
}

function reloadAll() {
  load()
  loadSummary()
}

onMounted(async () => {
  await loadClasses()
  await load()
  await loadSummary()
})

watch(currentClassId, reloadAll)
watch(date, reloadAll)

function setStatus(row: AttendanceRow, status: AttendStatus) {
  if (row.status === status) return
  row.status = status
  dirty.value = true
}

function markAllPresent() {
  if (!rows.value.length) return
  for (const r of rows.value) r.status = 'present'
  dirty.value = true
  toast.info('已标记全班出勤，点「保存」生效')
}

function touch() {
  dirty.value = true
}

async function save() {
  if (!currentClassId.value || !rows.value.length || saving.value) return
  if (!date.value) {
    toast.error('请先选择日期')
    return
  }
  saving.value = true
  try {
    const records = rows.value.map((r) => ({
      studentId: r.studentId,
      status: r.status,
      note: r.note.trim() || null
    }))
    await api.put('/attendance/' + currentClassId.value, { date: date.value, records })
    dirty.value = false
    const c = counts.value
    toast.success(
      '已保存 ' + date.value + '：出勤 ' + c.present + ' / 迟到 ' + c.late + ' / 请假 ' + c.leave + ' / 缺勤 ' + c.absent
    )
    await loadSummary()
  } catch (e: any) {
    toast.error((e && e.response && e.response.data && e.response.data.error) || '保存失败')
  } finally {
    saving.value = false
  }
}

function statusClass(row: AttendanceRow, key: AttendStatus): string {
  if (row.status !== key) return 'bg-slate-50 text-slate-500 hover:bg-slate-100'
  if (key === 'present') return 'bg-emerald-500 text-white shadow-sm'
  if (key === 'late') return 'bg-amber-500 text-white shadow-sm'
  if (key === 'leave') return 'bg-sky-500 text-white shadow-sm'
  return 'bg-rose-500 text-white shadow-sm'
}

function barClass(key: AttendStatus): string {
  if (key === 'present') return 'bg-emerald-400'
  if (key === 'late') return 'bg-amber-400'
  if (key === 'leave') return 'bg-sky-400'
  return 'bg-rose-400'
}

function barWidth(key: AttendStatus): string {
  const total = summaryTotal.value
  if (!total) return '0%'
  const s = summary.value
  if (!s) return '0%'
  return Math.round((s.byStatus[key] / total) * 100) + '%'
}

function statusCount(key: AttendStatus): number {
  const s = summary.value
  return s ? s.byStatus[key] : 0
}
</script>

<template>
  <div class="space-y-4">
    <!-- 顶部工具栏 -->
    <div class="bg-white rounded-2xl p-4 shadow-sm flex flex-wrap items-center gap-3">
      <div class="flex items-center gap-2">
        <span class="text-sm text-slate-500">日期</span>
        <input
          v-model="date"
          type="date"
          class="border border-slate-200 rounded-lg px-3 py-2 text-sm text-slate-700 focus:outline-none focus:border-indigo-300"
        />
      </div>
      <button
        type="button"
        @click="markAllPresent"
        :disabled="!rows.length || saving"
        class="px-3 py-2 rounded-lg text-sm border border-indigo-200 text-indigo-600 hover:bg-indigo-50 disabled:opacity-40"
      >
        全班出勤
      </button>
      <div v-if="rows.length" class="text-xs text-slate-400">
        出勤 {{ counts.present }} · 迟到 {{ counts.late }} · 请假 {{ counts.leave }} · 缺勤 {{ counts.absent }}
      </div>
      <div class="ml-auto flex items-center gap-2">
        <span v-if="dirty" class="text-xs text-amber-600">未保存</span>
        <button
          type="button"
          @click="save"
          :disabled="saving || !rows.length"
          class="px-4 py-2 rounded-lg text-sm bg-indigo-500 text-white hover:bg-indigo-600 disabled:opacity-40"
        >
          {{ saving ? '保存中…' : '保存' }}
        </button>
      </div>
    </div>

    <!-- 空态：还没有班级 -->
    <div v-if="!currentClassId" class="bg-white rounded-2xl p-8 text-center shadow-sm">
      <div class="text-4xl mb-2">📚</div>
      <h3 class="text-base font-bold text-slate-800">还没有班级</h3>
      <p class="mt-1 text-sm text-slate-500">先建一个班级，就能导入学生名单开始用了。</p>
      <div class="mt-4 flex flex-wrap items-center justify-center">
        <router-link to="/admin/settings" class="m-1 bg-indigo-500 text-white px-4 py-2 rounded-xl text-sm hover:bg-indigo-600">去建班级</router-link>
        <router-link to="/" class="m-1 bg-slate-100 text-slate-600 px-4 py-2 rounded-xl text-sm hover:bg-slate-200">去大屏</router-link>
      </div>
    </div>

    <div v-else class="grid gap-4 lg:grid-cols-3 items-start">
      <!-- 学生名单 -->
      <div class="lg:col-span-2 bg-white rounded-2xl shadow-sm overflow-hidden">
        <div v-if="loading" class="py-16 text-center text-slate-400 text-sm">加载中…</div>
        <div v-else-if="!rows.length" class="p-8 text-center">
          <div class="text-4xl mb-2">👥</div>
          <h3 class="text-base font-bold text-slate-800">这个班还没有学生</h3>
          <p class="mt-1 text-sm text-slate-500">把名单导进来（支持 Excel 另存 CSV），或者一个个添加。</p>
          <div class="mt-4 flex flex-wrap items-center justify-center">
            <router-link to="/admin/import" class="m-1 bg-indigo-500 text-white px-4 py-2 rounded-xl text-sm hover:bg-indigo-600">导入名单</router-link>
            <router-link to="/admin/students" class="m-1 bg-slate-100 text-slate-600 px-4 py-2 rounded-xl text-sm hover:bg-slate-200">手动添加</router-link>
          </div>
        </div>
        <template v-else>
          <div class="px-4 py-3 border-b border-slate-50 flex items-center justify-between">
            <div class="text-sm font-medium text-slate-700">{{ className || '当前班级' }} · {{ date }}</div>
            <div class="text-xs text-slate-400">{{ rows.length }} 人</div>
          </div>
          <div
            v-for="row in rows"
            :key="row.studentId"
            class="flex flex-wrap items-center gap-2 px-4 py-2.5 border-b border-slate-50 last:border-0 hover:bg-slate-50/60"
          >
            <div class="w-24 shrink-0 text-sm text-slate-800 font-medium truncate" :title="row.name">{{ row.name }}</div>
            <div class="flex gap-1">
              <button
                v-for="st in STATUS_META"
                :key="st.key"
                type="button"
                @click="setStatus(row, st.key)"
                class="px-2.5 py-1 rounded-lg text-xs transition-colors"
                :class="statusClass(row, st.key)"
              >
                {{ st.label }}
              </button>
            </div>
            <input
              v-model="row.note"
              @input="touch"
              maxlength="200"
              placeholder="备注（可选）"
              class="ml-auto w-36 sm:w-44 border border-slate-100 bg-slate-50/60 rounded-lg px-2 py-1 text-xs text-slate-600 focus:outline-none focus:border-indigo-300"
            />
          </div>
        </template>
      </div>

      <!-- 近 30 天统计 -->
      <div class="bg-white rounded-2xl shadow-sm p-4">
        <div class="flex items-baseline justify-between mb-3">
          <h3 class="text-sm font-medium text-slate-700">近 30 天统计</h3>
          <span class="text-[11px] text-slate-400">{{ summaryRange }}</span>
        </div>

        <div v-if="summaryLoading" class="py-8 text-center text-xs text-slate-400">加载中…</div>
        <div v-else-if="!summary || summaryTotal === 0" class="py-8 text-center text-xs text-slate-400 leading-6">
          近 30 天还没有考勤记录。<br />保存一次考勤后这里就有数了。
          <button
            v-if="rows.length"
            type="button"
            @click="markAllPresent"
            :disabled="saving"
            class="mt-3 bg-indigo-500 text-white px-4 py-2 rounded-xl text-sm disabled:opacity-40"
          >一键全班出勤</button>
        </div>
        <template v-else>
          <div class="space-y-2.5">
            <div v-for="st in STATUS_META" :key="st.key">
              <div class="flex justify-between text-xs text-slate-500 mb-1">
                <span>{{ st.label }}</span>
                <span class="tabular-nums">{{ statusCount(st.key) }}</span>
              </div>
              <div class="h-2 bg-slate-100 rounded-full overflow-hidden">
                <div class="h-full rounded-full" :class="barClass(st.key)" :style="{ width: barWidth(st.key) }"></div>
              </div>
            </div>
          </div>

          <div v-if="attention.length" class="mt-4 pt-3 border-t border-slate-50">
            <div class="text-xs text-slate-500 mb-2">需关注（迟到 / 请假 / 缺勤）</div>
            <div class="space-y-1.5">
              <div v-for="a in attention" :key="a.id" class="flex items-center gap-1.5 text-xs">
                <span class="text-slate-700 truncate max-w-[5.5rem]" :title="a.name">{{ a.name }}</span>
                <span v-if="a.late" class="px-1 rounded bg-amber-50 text-amber-600">迟到 {{ a.late }}</span>
                <span v-if="a.leave" class="px-1 rounded bg-sky-50 text-sky-600">请假 {{ a.leave }}</span>
                <span v-if="a.absent" class="px-1 rounded bg-rose-50 text-rose-600">缺勤 {{ a.absent }}</span>
              </div>
            </div>
          </div>
        </template>
      </div>
    </div>
  </div>
</template>
