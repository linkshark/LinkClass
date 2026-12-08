<script setup lang="ts">
// 学生成长报告：A4 一页纸，面向家长会/期末发给家长，浏览器直接打印或另存 PDF
// 路由：/admin/students/:studentId/report（由 lead 在 router 注册）
// 兼容基线：Chromium 60-80——不用 replaceAll / structuredClone / AbortSignal / Array.at / 可选链赋值
import { ref, computed, onMounted } from 'vue'
import { useRoute, useRouter } from 'vue-router'
import { useAdmin } from '@/admin/useAdmin'
import { getPetLevelImage } from '@/data/pets'

const route = useRoute()
const router = useRouter()
const { api } = useAdmin()

const studentId = computed(() => String((route.params && route.params.studentId) || ''))

// ---------------- 类型 ----------------
interface GrowthDim {
  count: number
  score: number
  obsCount?: number
  hasData?: boolean
}

interface GrowthTrend {
  label: string
  weekStart: number
  points: number
}

interface GrowthObservation {
  ts: number
  dimension: string
  valence: number
  content: string
}

interface GrowthComment {
  period: string
  content: string
  createdAt: number
}

interface GrowthStudent {
  id: string
  name: string
  studentNo: string
  className: string
  totalPoints: number
  level: number
  petType: string | null
  petName: string | null
  stage: string | null
  isDemo: boolean
}

interface GrowthReport {
  student: GrowthStudent
  range: { from: string; to: string; days: number }
  dims: Record<string, GrowthDim>
  trend: GrowthTrend[]
  attendance: { present: number; late: number; leave: number; absent: number }
  observations: GrowthObservation[]
  latestComment: GrowthComment | null
  positions: string[]
  classAvgPoints: number
  highlights: { topCategory: string | null; topCategoryPoints: number }
}

// ---------------- 状态 ----------------
const report = ref<GrowthReport | null>(null)
const loading = ref(true)
const error = ref('')
const notFound = ref(false)
const generatedAt = ref('')

// ---------------- 五维定义 ----------------
const DIM_META = [
  { key: 'moral', label: '品德', color: '#6366f1', bar: 'bg-indigo-400' },
  { key: 'academic', label: '学业', color: '#8b5cf6', bar: 'bg-violet-400' },
  { key: 'physical', label: '身心', color: '#06b6d4', bar: 'bg-cyan-400' },
  { key: 'aesthetic', label: '审美', color: '#f59e0b', bar: 'bg-amber-400' },
  { key: 'labor', label: '劳动', color: '#10b981', bar: 'bg-emerald-400' }
]

function dimLabel(key: string): string {
  for (const m of DIM_META) {
    if (m.key === key) return m.label
  }
  return key || '其他'
}

function pad2(n: number): string {
  return n < 10 ? '0' + n : String(n)
}

function fmtDateTime(ts: number): string {
  if (!ts) return '—'
  const d = new Date(ts)
  return d.getFullYear() + '-' + pad2(d.getMonth() + 1) + '-' + pad2(d.getDate()) + ' ' + pad2(d.getHours()) + ':' + pad2(d.getMinutes())
}

function nowText(): string {
  const d = new Date()
  return d.getFullYear() + '-' + pad2(d.getMonth() + 1) + '-' + pad2(d.getDate()) + ' ' + pad2(d.getHours()) + ':' + pad2(d.getMinutes())
}

function errMsg(e: any, fallback: string): string {
  if (e && e.response && e.response.data && e.response.data.error) return String(e.response.data.error)
  if (e && e.message) return String(e.message)
  return fallback
}

// 异步超时：Promise.race（不用 AbortSignal，兼容老 Chromium）
function withTimeout<T>(p: Promise<T>, ms: number, label: string): Promise<T> {
  return Promise.race([
    p,
    new Promise<T>((_resolve, reject) => {
      setTimeout(function () {
        reject(new Error(label + '超时，请重试'))
      }, ms)
    })
  ])
}

// ---------------- 加载 ----------------
async function load(): Promise<void> {
  if (!studentId.value) {
    notFound.value = true
    error.value = '缺少学生参数'
    loading.value = false
    return
  }
  loading.value = true
  error.value = ''
  notFound.value = false
  const days = Number(route.query && route.query.days) > 0 ? Number(route.query.days) : 120
  try {
    const res = await withTimeout(api.get('/growth-report/' + studentId.value, { params: { days: days } }), 15000, '成长报告加载')
    report.value = (res && res.data) || null
    generatedAt.value = nowText()
  } catch (e) {
    const err: any = e
    const status = err && err.response ? err.response.status : 0
    if (status === 404) {
      notFound.value = true
      error.value = '学生不存在'
    } else {
      error.value = errMsg(err, '成长报告加载失败')
    }
  } finally {
    loading.value = false
  }
}

// ---------------- 展示数据 ----------------
const stu = computed<GrowthStudent | null>(() => (report.value ? report.value.student : null))
const studentName = computed(() => (stu.value && stu.value.name) || '学生')
const studentNo = computed(() => {
  if (!stu.value) return '—'
  return stu.value.studentNo || '—'
})
const className = computed(() => (stu.value && stu.value.className) || '—')
const petImg = computed(() => {
  if (!stu.value || !stu.value.petType) return ''
  return getPetLevelImage(stu.value.petType, stu.value.level || 1)
})
const petText = computed(() => {
  if (!stu.value || !stu.value.petType) return '暂未领养宠物'
  const stage = stu.value.stage || stu.value.petName || ''
  return 'Lv.' + (stu.value.level || 1) + ' ' + stage
})
const positionsText = computed(() => {
  if (!report.value) return '—'
  const list = report.value.positions || []
  return list.length ? list.join('、') : '暂无班委岗位'
})
const rangeText = computed(() => {
  if (!report.value) return ''
  return report.value.range.from + ' 至 ' + report.value.range.to + '（近 ' + report.value.range.days + ' 天）'
})
const isDemo = computed(() => !!(stu.value && stu.value.isDemo))

interface DimRow {
  key: string
  label: string
  color: string
  bar: string
  count: number
  score: number
  hasData: boolean
  pct: number
  text: string
}

const dimRows = computed<DimRow[]>(() => {
  const dims = (report.value && report.value.dims) || {}
  let maxScore = 1
  for (const m of DIM_META) {
    const d = dims[m.key]
    const s = d ? Number(d.score) || 0 : 0
    if (s > maxScore) maxScore = s
  }
  return DIM_META.map((m) => {
    const d = dims[m.key] || { count: 0, score: 0 }
    const count = Number(d.count) || 0
    const obsCount = Number(d.obsCount) || 0
    const score = Number(d.score) || 0
    const hasData = d.hasData === undefined || d.hasData === null ? count > 0 || score !== 0 : !!d.hasData
    const pct = hasData ? Math.max(4, Math.min(100, Math.round((score / maxScore) * 100))) : 0
    let text = '记录较少'
    if (hasData) {
      const parts: string[] = []
      if (count > 0) parts.push('评价 ' + count + ' 条')
      if (obsCount > 0) parts.push('观察 ' + obsCount + ' 条')
      text = parts.join(' · ') + '，表现分 ' + score
    }
    return { key: m.key, label: m.label, color: m.color, bar: m.bar, count: count, score: score, hasData: hasData, pct: pct, text: text }
  })
})

const hasAnyDim = computed(() => {
  for (const row of dimRows.value) {
    if (row.hasData) return true
  }
  return false
})

// ---- 趋势（手写 SVG，不引图表库）----
interface TrendDot {
  x: number
  y: number
  v: number
  label: string
  isMax: boolean
  isMin: boolean
}

interface TrendGeo {
  line: string
  area: string
  dots: TrendDot[]
  gridY: number[]
  maxV: number
  allZero: boolean
  maxLabel: string
  minLabel: string
}

const W = 620
const H = 150
const PAD_L = 30
const PAD_R = 18
const PAD_T = 14
const PAD_B = 26

const trendGeo = computed<TrendGeo>(() => {
  const list = (report.value && report.value.trend) || []
  const n = list.length
  const innerW = W - PAD_L - PAD_R
  const innerH = H - PAD_T - PAD_B
  if (!n) {
    return { line: '', area: '', dots: [], gridY: [], maxV: 0, allZero: true, maxLabel: '—', minLabel: '—' }
  }
  let max = 0
  let min = 0
  let allZero = true
  for (const t of list) {
    const v = Number(t.points) || 0
    if (v > max) max = v
    if (v < min) min = v
    if (v !== 0) allZero = false
  }
  if (max === 0) max = 1
  let maxIdx = 0
  let minIdx = 0
  for (let i = 0; i < n; i++) {
    const v = Number(list[i].points) || 0
    if (v > (Number(list[maxIdx].points) || 0)) maxIdx = i
    if (v < (Number(list[minIdx].points) || 0)) minIdx = i
  }
  const step = n > 1 ? innerW / (n - 1) : 0
  const dots: TrendDot[] = []
  for (let i = 0; i < n; i++) {
    const v = Number(list[i].points) || 0
    const x = Math.round((PAD_L + step * i) * 10) / 10
    const y = Math.round((PAD_T + innerH * (1 - v / max)) * 10) / 10
    dots.push({ x: x, y: y, v: v, label: list[i].label, isMax: i === maxIdx, isMin: i === minIdx && n > 1 })
  }
  let line = ''
  for (let i = 0; i < dots.length; i++) {
    line += (i === 0 ? 'M' : 'L') + dots[i].x + ',' + dots[i].y + ' '
  }
  const area = line + 'L' + dots[dots.length - 1].x + ',' + (PAD_T + innerH) + ' L' + dots[0].x + ',' + (PAD_T + innerH) + ' Z'
  const gridY: number[] = []
  for (let g = 0; g <= 2; g++) {
    gridY.push(Math.round((PAD_T + (innerH / 2) * g) * 10) / 10)
  }
  const maxV = Number(list[maxIdx].points) || 0
  const minV = Number(list[minIdx].points) || 0
  return {
    line: line,
    area: area,
    dots: dots,
    gridY: gridY,
    maxV: max,
    allZero: allZero,
    maxLabel: list[maxIdx].label + ' 最高 ' + (maxV > 0 ? '+' : '') + maxV,
    minLabel: list[minIdx].label + ' 最低 ' + minV
  }
})

const trendSummary = computed(() => {
  const list = (report.value && report.value.trend) || []
  let total = 0
  for (const t of list) total += Number(t.points) || 0
  return total
})

// ---- 观察 / 评语 / 出勤 ----
const observations = computed<GrowthObservation[]>(() => {
  const list = (report.value && report.value.observations) || []
  return list.slice(0, 6)
})

const VALENCE_TEXT: Record<string, string> = { '1': '积极', '0': '中性', '-1': '需关注' }

function valenceText(v: number): string {
  return VALENCE_TEXT[String(v)] || '中性'
}

function obsClass(v: number): string {
  if (v === -1) return 'border-amber-300 bg-amber-50'
  if (v === 1) return 'border-slate-200 bg-white'
  return 'border-slate-200 bg-slate-50'
}

const comment = computed<GrowthComment | null>(() => (report.value ? report.value.latestComment : null))

const attendance = computed(() => {
  const a = (report.value && report.value.attendance) || { present: 0, late: 0, leave: 0, absent: 0 }
  return [
    { label: '出勤', value: a.present || 0, tone: 'text-emerald-600' },
    { label: '迟到', value: a.late || 0, tone: 'text-amber-600' },
    { label: '请假', value: a.leave || 0, tone: 'text-sky-600' },
    { label: '缺勤', value: a.absent || 0, tone: 'text-rose-600' }
  ]
})

const classAvgPoints = computed(() => (report.value ? Number(report.value.classAvgPoints) || 0 : 0))
const avgDiff = computed(() => {
  const own = stu.value ? Number(stu.value.totalPoints) || 0 : 0
  const diff = Math.round((own - classAvgPoints.value) * 10) / 10
  return diff
})
const avgDiffText = computed(() => {
  const d = avgDiff.value
  if (d > 0) return '高于班级人均 ' + d + ' 分'
  if (d < 0) return '低于班级人均 ' + Math.abs(d) + ' 分'
  return '与班级人均持平'
})

const topCategoryText = computed(() => {
  if (!report.value || !report.value.highlights || !report.value.highlights.topCategory) return '暂无亮点分类'
  return report.value.highlights.topCategory + '（' + (report.value.highlights.topCategoryPoints || 0) + ' 分）'
})

const showPlaceholderNote = computed(() => !hasAnyDim.value)

// ---------------- 操作 ----------------
function backToProfile(): void {
  router.push('/admin/students/' + studentId.value)
}

function doPrint(): void {
  window.print()
}

onMounted(load)
</script>

<template>
  <div class="gr-root">
    <!-- 顶部工具条：打印时隐藏 -->
    <div class="no-print mb-4 flex flex-wrap items-center gap-2">
      <button class="px-3 py-1.5 rounded-lg border border-slate-300 bg-white text-sm text-slate-700 hover:bg-slate-50" @click="backToProfile">
        ← 返回档案
      </button>
      <button
        class="px-4 py-1.5 rounded-lg bg-indigo-600 text-white text-sm font-medium hover:bg-indigo-700 disabled:opacity-50"
        :disabled="loading || notFound"
        @click="doPrint"
      >
        🖨 打印 / 另存 PDF
      </button>
      <span class="text-xs text-slate-400">A4 一页纸，打印时自动隐藏导航与按钮</span>
    </div>

    <!-- 加载中 -->
    <div v-if="loading" class="py-16 text-center text-slate-400 text-sm">正在生成成长报告…</div>

    <!-- 错误 / 404 -->
    <div v-else-if="error" class="bg-white rounded-2xl border border-slate-200 p-10 text-center" :class="notFound ? 'max-w-md mx-auto' : ''">
      <div class="text-4xl mb-3">{{ notFound ? '🔍' : '⚠️' }}</div>
      <div class="font-bold text-slate-800 mb-1">{{ error }}</div>
      <p class="text-sm text-slate-500 mb-4">{{ notFound ? '这个学生可能已被删除，或不属于当前班级。' : '请稍后重试，或返回学生档案查看其它数据。' }}</p>
      <button class="px-4 py-2 rounded-lg bg-slate-100 text-slate-700 text-sm hover:bg-slate-200" @click="load">重试</button>
    </div>

    <!-- A4 报告单 -->
    <div v-else-if="report" class="gr-sheet mx-auto w-full max-w-[210mm] bg-white text-slate-800 shadow-sm rounded-xl border border-slate-200 px-[10mm] py-[8mm]">
      <!-- 页眉 -->
      <div class="gr-block flex items-start justify-between border-b-2 border-slate-800 pb-2">
        <div>
          <div class="text-[10pt] text-slate-500 tracking-wide">{{ className }}</div>
          <h1 class="text-[19pt] font-black leading-tight mt-0.5">学生成长报告</h1>
          <div class="text-[8.5pt] text-slate-500 mt-0.5">统计区间：{{ rangeText }}</div>
        </div>
        <div class="text-right">
          <div v-if="petImg" class="inline-flex items-center justify-center w-[64px] h-[64px] rounded-full bg-slate-50 border border-slate-200">
            <img :src="petImg" :alt="petText" class="w-[54px] h-[54px] object-contain" />
          </div>
          <div class="text-[8pt] text-slate-500 mt-1 max-w-[120px] leading-snug">{{ petText }}</div>
        </div>
      </div>

      <!-- 基本信息 -->
      <div class="gr-block mt-3 grid grid-cols-5 gap-2 text-[9pt]">
        <div>
          <div class="text-slate-400 text-[7.5pt]">姓名</div>
          <div class="font-bold text-[11pt]">{{ studentName }}</div>
        </div>
        <div>
          <div class="text-slate-400 text-[7.5pt]">学号</div>
          <div class="font-semibold">{{ studentNo }}</div>
        </div>
        <div>
          <div class="text-slate-400 text-[7.5pt]">总积分</div>
          <div class="font-semibold">{{ stu ? stu.totalPoints : 0 }}</div>
        </div>
        <div>
          <div class="text-slate-400 text-[7.5pt]">宠物形态</div>
          <div class="font-semibold">{{ petText }}</div>
        </div>
        <div>
          <div class="text-slate-400 text-[7.5pt]">班委岗位</div>
          <div class="font-semibold">{{ positionsText }}</div>
        </div>
      </div>

      <!-- 五维 -->
      <div class="gr-block mt-4">
        <div class="flex items-baseline justify-between">
          <h2 class="text-[11pt] font-bold">五维表现</h2>
          <span class="text-[8pt] text-slate-400">评价分 + 观察激励（每条观察 +0.5）</span>
        </div>
        <div class="mt-1.5 space-y-1.5">
          <div v-for="row in dimRows" :key="row.key" class="flex items-center gap-2">
            <div class="w-[34px] text-[9pt] font-medium shrink-0">{{ row.label }}</div>
            <div class="flex-1 h-[7px] rounded-full bg-slate-100 overflow-hidden">
              <div v-if="row.hasData" class="h-[7px] rounded-full" :class="row.bar" :style="{ width: row.pct + '%' }"></div>
            </div>
            <div class="w-[100px] text-[8pt] shrink-0" :class="row.hasData ? 'text-slate-600' : 'text-slate-300'">{{ row.text }}</div>
          </div>
        </div>
        <div v-if="showPlaceholderNote" class="mt-1 text-[8pt] text-amber-600">五个维度记录都较少，建议老师在日常中多记录观察。</div>
      </div>

      <!-- 近 8 周趋势 -->
      <div class="gr-block mt-4">
        <div class="flex items-baseline justify-between">
          <h2 class="text-[11pt] font-bold">近 8 周积分趋势</h2>
          <span class="text-[8pt] text-slate-400">
            8 周合计 <span class="font-semibold text-slate-600">{{ trendSummary > 0 ? '+' : '' }}{{ trendSummary }}</span> 分
            <template v-if="trendGeo.allZero">（近 8 周暂无积分记录）</template>
          </span>
        </div>
        <div class="mt-1 border border-slate-200 rounded-lg overflow-hidden bg-slate-50/40">
          <svg :viewBox="'0 0 ' + W + ' ' + H" width="100%" height="150" preserveAspectRatio="none" class="block">
            <!-- 网格线 -->
            <line v-for="(gy, gi) in trendGeo.gridY" :key="'g' + gi" :x1="PAD_L" :x2="W - PAD_R" :y1="gy" :y2="gy" stroke="#e2e8f0" stroke-width="1" />
            <text x="4" :y="PAD_T + 4" font-size="9" fill="#94a3b8">{{ Math.round(trendGeo.maxV) }}</text>
            <text x="4" :y="H - PAD_B + 4" font-size="9" fill="#94a3b8">0</text>
            <!-- 面积 + 折线 -->
            <path :d="trendGeo.area" fill="#c7d2fe" fill-opacity="0.45" stroke="none" />
            <path :d="trendGeo.line" fill="none" stroke="#4f46e5" stroke-width="2" stroke-linejoin="round" stroke-linecap="round" />
            <!-- 数据点：最高 / 最低描边标注 -->
            <g v-for="(d, di) in trendGeo.dots" :key="'d' + di">
              <circle
                :cx="d.x"
                :cy="d.y"
                :r="d.isMax || d.isMin ? 4.5 : 2.6"
                :fill="d.isMax ? '#4f46e5' : d.isMin ? '#f59e0b' : '#a5b4fc'"
                :stroke="d.isMax || d.isMin ? '#fff' : 'none'"
                stroke-width="1.5"
              />
              <text
                v-if="d.isMax || d.isMin"
                :x="d.x"
                :y="d.y - 8"
                font-size="9"
                :text-anchor="di === 0 ? 'start' : di === trendGeo.dots.length - 1 ? 'end' : 'middle'"
                :fill="d.isMax ? '#4338ca' : '#b45309'"
              >{{ d.v > 0 ? '+' : '' }}{{ d.v }}</text>
              <text :x="d.x" :y="H - 8" font-size="8.5" fill="#94a3b8" text-anchor="middle">{{ d.label }}</text>
            </g>
          </svg>
        </div>
        <div class="mt-1 flex flex-wrap gap-x-4 text-[8pt] text-slate-500">
          <span>🔵 {{ trendGeo.maxLabel }}</span>
          <span>🟠 {{ trendGeo.minLabel }}</span>
          <span v-if="report.highlights && report.highlights.topCategory">同期亮点：{{ topCategoryText }}</span>
        </div>
      </div>

      <!-- 关键观察 -->
      <div class="gr-block mt-4">
        <h2 class="text-[11pt] font-bold">关键观察 <span class="text-[8pt] font-normal text-slate-400">（最近 {{ observations.length }} 条，黄色为需关注）</span></h2>
        <div v-if="observations.length" class="mt-1.5 space-y-1">
          <div
            v-for="(o, oi) in observations"
            :key="'o' + oi"
            class="flex items-start gap-2 border rounded-md px-2 py-1 text-[8.5pt] leading-snug"
            :class="obsClass(o.valence)"
          >
            <span class="text-slate-400 shrink-0 w-[74px]">{{ fmtDateTime(o.ts) }}</span>
            <span class="shrink-0 px-1 rounded bg-white border border-slate-200 text-slate-600">{{ dimLabel(o.dimension) }}</span>
            <span v-if="o.valence === -1" class="shrink-0 font-semibold text-amber-700">{{ valenceText(o.valence) }}</span>
            <span class="flex-1 text-slate-700">{{ o.content }}</span>
          </div>
        </div>
        <div v-else class="mt-1 text-[8.5pt] text-slate-400">暂无观察记录，可在学生档案中随手记一条。</div>
      </div>

      <!-- 老师评语 -->
      <div class="gr-block mt-4">
        <h2 class="text-[11pt] font-bold">老师评语</h2>
        <div v-if="comment" class="mt-1 border-l-2 border-indigo-300 bg-slate-50 rounded-r-md px-3 py-1.5">
          <div class="text-[7.5pt] text-slate-400">{{ comment.period }} · {{ fmtDateTime(comment.createdAt) }}</div>
          <p class="text-[9pt] leading-relaxed text-slate-700 mt-0.5">{{ comment.content }}</p>
        </div>
        <div v-else class="mt-1 border border-dashed border-slate-300 rounded-md px-3 py-2 text-[8.5pt] text-slate-400">
          暂无评语。可在「评语库」按五维数据生成一条，再回到本页打印。
        </div>
      </div>

      <!-- 底部：出勤 / 班级人均 / 生成时间 -->
      <div class="gr-block mt-4 border-t border-slate-300 pt-2">
        <div class="flex flex-wrap items-center gap-x-5 gap-y-1 text-[8.5pt]">
          <span class="font-semibold text-slate-600">出勤统计</span>
          <span v-for="a in attendance" :key="a.label" :class="a.tone">{{ a.label }} {{ a.value }}</span>
          <span class="text-slate-300">|</span>
          <span class="text-slate-600">班级人均 {{ classAvgPoints }} 分</span>
          <span :class="avgDiff >= 0 ? 'text-emerald-600' : 'text-rose-600'">{{ avgDiffText }}</span>
          <span v-if="isDemo" class="px-1.5 rounded bg-slate-200 text-slate-600">演示数据</span>
        </div>
        <div class="mt-1 flex flex-wrap items-center justify-between gap-2 text-[7.5pt] text-slate-400">
          <span>本报告由班级管理平台生成，仅用于家校沟通。</span>
          <span>生成时间：{{ generatedAt }}</span>
        </div>
      </div>
    </div>
  </div>
</template>

<style>
/* 打印：只留 A4 内容区（隐藏后台侧边栏 / 顶栏 / 工具条），去阴影圆角，块级内容不跨页 */
@media print {
  @page {
    size: A4 portrait;
    margin: 8mm;
  }
  html,
  body {
    background: #fff !important;
  }
  aside,
  header,
  nav,
  .no-print {
    display: none !important;
  }
  main {
    padding: 0 !important;
  }
  .gr-sheet {
    box-shadow: none !important;
    border: 0 !important;
    border-radius: 0 !important;
    max-width: none !important;
    width: auto !important;
    margin: 0 !important;
    padding: 0 !important;
    font-size: 12pt;
    color: #111 !important;
  }
  .gr-block {
    break-inside: avoid;
    page-break-inside: avoid;
  }
}
</style>
