<script setup lang="ts">
// 趋势折线图：手写 SVG（增值评价用，逐周积分变化）
import { computed } from 'vue'

interface TrendPoint {
  label: string
  value: number
}

const props = withDefaults(defineProps<{
  points: TrendPoint[]
  unit?: string
}>(), {
  unit: '分'
})

const W = 340
const H = 170
const PAD_L = 30
const PAD_R = 12
const PAD_T = 16
const PAD_B = 24
const innerW = W - PAD_L - PAD_R
const innerH = H - PAD_T - PAD_B

const uid = 'trend-' + Math.random().toString(36).slice(2, 7)

const list = computed<TrendPoint[]>(() => {
  return (props.points || []).map((p) => ({
    label: String(p.label || ''),
    value: isFinite(Number(p.value)) ? Number(p.value) : 0
  }))
})

const n = computed(() => list.value.length)

const domain = computed(() => {
  const vals = list.value.map((p) => p.value)
  let min = Math.min(0, Math.min.apply(null, vals.concat([0])))
  let max = Math.max(0, Math.max.apply(null, vals.concat([0])))
  if (min === max) max = min + 1
  const span = max - min
  min -= span * 0.12
  max += span * 0.12
  return { min, max }
})

function xOf(i: number): number {
  if (n.value <= 1) return PAD_L + innerW / 2
  return PAD_L + (innerW * i) / (n.value - 1)
}

function yOf(v: number): number {
  const d = domain.value
  return PAD_T + innerH * (1 - (v - d.min) / (d.max - d.min))
}

const linePoints = computed(() =>
  list.value.map((p, i) => xOf(i).toFixed(1) + ',' + yOf(p.value).toFixed(1)).join(' ')
)

const areaPath = computed(() => {
  const l = list.value
  if (!l.length) return ''
  const base = yOf(0)
  let d = 'M ' + xOf(0).toFixed(1) + ' ' + base.toFixed(1)
  for (let i = 0; i < l.length; i++) {
    d += ' L ' + xOf(i).toFixed(1) + ' ' + yOf(l[i].value).toFixed(1)
  }
  d += ' L ' + xOf(l.length - 1).toFixed(1) + ' ' + base.toFixed(1) + ' Z'
  return d
})

// 网格线数值（3 条，含 0 基线单独画）
const gridLines = computed(() => {
  const d = domain.value
  const out: { y: number; text: string }[] = []
  for (let i = 1; i <= 3; i++) {
    const v = d.min + ((d.max - d.min) * i) / 4
    out.push({ y: yOf(v), text: String(Math.round(v)) })
  }
  return out
})

// X 轴标签抽稀：点数多时隔一个显示
const showLabel = computed(() => {
  const step = n.value <= 8 ? 1 : Math.ceil(n.value / 8)
  return (i: number) => i % step === 0 || i === n.value - 1
})

const last = computed(() => (list.value.length ? list.value[list.value.length - 1] : null))
</script>

<template>
  <div class="w-full">
    <div v-if="!n" class="h-[150px] rounded-xl border border-dashed border-slate-200 flex items-center justify-center text-xs text-slate-400">
      暂无趋势数据（攒够记录后自动呈现）
    </div>

    <svg v-else :viewBox="`0 0 ${W} ${H}`" class="w-full" role="img" aria-label="积分趋势图">
      <defs>
        <linearGradient :id="uid" x1="0" y1="0" x2="0" y2="1">
          <stop offset="0%" stop-color="#6366f1" stop-opacity="0.28" />
          <stop offset="100%" stop-color="#6366f1" stop-opacity="0.02" />
        </linearGradient>
      </defs>

      <!-- 网格 -->
      <g v-for="(g, i) in gridLines" :key="'g-' + i">
        <line :x1="PAD_L" :y1="g.y" :x2="W - PAD_R" :y2="g.y" stroke="#f1f5f9" stroke-width="1" />
        <text :x="PAD_L - 6" :y="g.y + 3" text-anchor="end" font-size="9" fill="#cbd5e1">{{ g.text }}</text>
      </g>

      <!-- 0 基线 -->
      <line
        :x1="PAD_L"
        :y1="yOf(0)"
        :x2="W - PAD_R"
        :y2="yOf(0)"
        stroke="#e2e8f0"
        stroke-width="1"
        stroke-dasharray="3 3"
      />

      <!-- 面积 + 折线 -->
      <path :d="areaPath" :fill="`url(#${uid})`" />
      <polyline :points="linePoints" fill="none" stroke="#6366f1" stroke-width="2" stroke-linejoin="round" stroke-linecap="round" />

      <!-- 数据点 -->
      <circle
        v-for="(p, i) in list"
        :key="'d-' + i"
        :cx="xOf(i)"
        :cy="yOf(p.value)"
        r="2.6"
        fill="#fff"
        stroke="#4f46e5"
        stroke-width="1.6"
      />

      <!-- X 轴标签 -->
      <text
        v-for="(p, i) in list"
        :key="'x-' + i"
        v-show="showLabel(i)"
        :x="xOf(i)"
        :y="H - 8"
        text-anchor="middle"
        font-size="9"
        fill="#94a3b8"
      >{{ p.label }}</text>

      <!-- 最后一个点数值 -->
      <text
        v-if="last"
        :x="Math.min(xOf(n - 1), W - PAD_R - 2)"
        :y="Math.max(12, yOf(last.value) - 8)"
        text-anchor="end"
        font-size="10"
        font-weight="600"
        fill="#4f46e5"
        stroke="#ffffff"
        stroke-width="3"
        paint-order="stroke"
      >{{ last.value > 0 ? '+' : '' }}{{ last.value }}{{ unit }}</text>
    </svg>
  </div>
</template>
